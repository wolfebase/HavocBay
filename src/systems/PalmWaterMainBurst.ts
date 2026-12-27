import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';

// The fun is: push your luck - every second the jet runs the pot grows, but the flood line creeps
// west toward the street at x = 492, so you bank early or lose it all. One merged coral front
// (pipe mouth + kerb rail), one growing jet, one creeping flood sheet, one pulsing front lamp.
// Jet Bank: pay PAY.petty for a 150 s burst, tap to bank while the jet runs; after the flood
// (90 s) a bank costs 10 s and 25 heat. 6 banks pay PAY.job; walking away banks what was built.
const CX = 504.5, CZ = -100;
const NEAR = 300;
const DURATION = 150; // seconds a burst runs
const FLOOD_T = 90; // jet stops / flood reaches the street at this many seconds
const BANKS_GOAL = 6;
const STREET_X = 492;
const PIPE_X = 503.4; // east edge of the flood sheet, at the pipe mouth

const _q = new THREE.Quaternion();
const _up = new THREE.Vector3(0, 1, 0);
const _dir = new THREE.Vector3();

function tint(geo: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex);
  const n = geo.attributes.position.count;
  const arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  geo.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return geo;
}

export class PalmWaterMainBurst implements System {
  static anchor = { x: CX, z: CZ, r: 40 };
  private group = new THREE.Group();
  private runProps: THREE.Object3D[] = [];
  private ring!: ReturnType<typeof inst.add>;
  private flood!: ReturnType<typeof inst.add>;
  private frontGeo: THREE.BufferGeometry | null = null;
  private front: THREE.Mesh | null = null;
  private lampMat = mats.unique({ color: 0xffe9a8, emissive: 0xffb02a, emissiveIntensity: 1.4, roughness: 0.4 });
  private lamp!: THREE.Mesh;
  private jetMat = mats.uniqueBasic({ color: 0x6ec8ff, transparent: true, opacity: 0.75, depthWrite: false, side: THREE.DoubleSide });
  private jet!: THREE.Mesh;
  private car: Vehicle | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#35c8ff', size: 9, job: true };
  private disposed = false;
  private active = false;
  private remain = 0;
  private elapsed = 0;
  private tickAcc = 0;
  private pot = 0;
  private banks = 0;
  private bankCd = 0;
  private lastBankNote = '';

  constructor(private game: Game) {
    (game as any).palmWaterMainBurst = this;
    this.group.name = 'palm-water-main-burst';
    this.game.gfx.scene.add(this.group);
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.end(false); });

    // At rest: only the BURST neon and one 3 m ring (scale 1.5 = 3 m across). Everything else is run-only.
    props.add(this.group, 'neon', { x: CX, y: 4.2, z: CZ, rotY: -Math.PI / 2, text: 'BURST', color: 0x35c8ff });
    this.ring = inst.add('ring', { x: CX, y: 0.05, z: CZ, scale: 1.5, color: 0x35c8ff, owner: this.group });
    this.flood = inst.add('disc', { x: PIPE_X, y: 0.04, z: CZ, scale: 1, color: 0x35c8ff, owner: this.group });
    this.flood.setVisible(false);

    this.runProps.push(props.add(this.group, 'lamp', { x: 508, z: CZ - 6, color: 0xffe9a8 }));
    this.runProps.push(props.add(this.group, 'floodlight', { x: 502.6, z: CZ + 6, color: 0x35c8ff }));
    this.runProps.push(props.add(this.group, 'barrier', { x: 503.5, z: CZ - 6.5, rotY: Math.PI / 2, color: 0xff5a3a }));
    this.runProps.push(props.add(this.group, 'crates', { x: 508, z: CZ + 5, rotY: -0.3, color: 0xff8a3a }));
    this.runProps.push(props.add(this.group, 'cones', { x: 504, z: CZ - 4.5, rotY: Math.PI / 2, color: 0xff5a3a }));
    for (const p of this.runProps) p.visible = false;

    this.buildFront();
    this.lamp = new THREE.Mesh(new THREE.BoxGeometry(0.55, 0.28, 0.3), this.lampMat);
    this.lamp.position.set(CX - 1.2, 2.15, CZ);
    this.lamp.visible = false;
    this.group.add(this.lamp);

    this.jet = new THREE.Mesh(new THREE.CylinderGeometry(0.16, 0.55, 1, 10, 1, true), this.jetMat);
    this.jet.visible = false;
    this.jet.castShadow = false;
    this.group.add(this.jet);

    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#9fdcff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.hud.style.display = 'none';
    game.hud.region('bc').appendChild(this.hud);
  }

  private buildFront() {
    const parts: THREE.BufferGeometry[] = [];
    const push = (g: THREE.BufferGeometry, hex: number) => { parts.push(tint(g.toNonIndexed(), hex)); };
    push(new THREE.BoxGeometry(3.4, 0.35, 3.4).translate(CX, 0.18, CZ), 0x6d7278); // concrete foot
    push(new THREE.BoxGeometry(2.3, 1.7, 2.3).translate(CX - 0.3, 1.2, CZ), 0xff5a3a); // coral burst hood
    push(new THREE.BoxGeometry(2.5, 0.22, 2.5).translate(CX - 0.3, 2.12, CZ), 0x2fd8c8); // turquoise trim
    push(new THREE.CylinderGeometry(0.28, 0.28, 1.5, 10).translate(CX - 0.3, 1.1, CZ), 0x8fa4ae); // riser
    push(new THREE.CylinderGeometry(0.48, 0.48, 1.8, 12).rotateZ(Math.PI / 2).translate(CX - 1.7, 0.95, CZ), 0x54626c); // pipe mouth
    push(new THREE.TorusGeometry(0.5, 0.09, 8, 16).rotateY(Math.PI / 2).translate(CX - 2.6, 0.95, CZ), 0x2fd8c8); // mouth rim
    push(new THREE.CircleGeometry(0.46, 14).rotateY(-Math.PI / 2).translate(CX - 2.59, 0.95, CZ), 0x1a2a34); // dark mouth
    push(new THREE.CylinderGeometry(0.26, 0.3, 1.2, 10).rotateZ(0.9).translate(CX + 0.9, 1.2, CZ + 0.4), 0xa83a2e); // snapped stub
    push(new THREE.TorusGeometry(0.34, 0.06, 8, 14).rotateX(Math.PI / 2).translate(CX + 0.7, 1.5, CZ - 0.7), 0xc23a2a); // valve wheel
    // Kerb rail on the pavement at x = 502.2 (never in the lanes): posts + two coral bars.
    for (const dz of [-3.2, 0, 3.2]) push(new THREE.BoxGeometry(0.14, 1.05, 0.14).translate(502.2, 0.53, CZ + dz), 0x54626c);
    push(new THREE.BoxGeometry(0.14, 0.14, 6.8).translate(502.2, 1.06, CZ), 0xff5a3a);
    push(new THREE.BoxGeometry(0.12, 0.12, 6.8).translate(502.2, 0.55, CZ), 0xff8a5a);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.frontGeo = geo;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.55, metalness: 0.55 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    mesh.visible = false;
    this.front = mesh;
    this.group.add(mesh);
  }

  busy() { return this.active; }

  start() { this.begin(false); }
  stop() { this.end(false); }
  cancel() { this.end(false); }
  abort() { this.end(false); }

  private begin(chargeIt: boolean) {
    if (this.disposed || this.active) return;
    if (chargeIt && !charge(this.game, PAY.petty, 'jet bank burst')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars to burst the main`);
      return;
    }
    this.active = true;
    this.remain = DURATION;
    this.elapsed = 0;
    this.tickAcc = 0;
    this.pot = 0;
    this.banks = 0;
    this.bankCd = 0;
    if (this.front) this.front.visible = true;
    this.lamp.visible = true;
    this.jet.visible = true;
    this.flood.setVisible(true);
    for (const p of this.runProps) p.visible = true;
    this.spawnCar();
    this.game.hud.toast('JET BANK BURST!', `Pot grows - flood hits the street in ${FLOOD_T}s`);
    (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
  }

  private spawnCar() {
    const kind = 'sedan' in VEHICLE_SPECS ? 'sedan' : 'sports';
    try {
      this.car = this.game.spawnVehicle(kind, new THREE.Vector3(503.5, 0.9, CZ - 11), Math.PI / 2, 0xff5a3a);
      this.car.input.handbrake = true;
    } catch { this.car = null; }
  }

  private dropCar() {
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) {
      try { this.game.removeVehicle(this.car); } catch { /* already gone */ }
    }
    this.car = null;
  }

  private end(success: boolean) {
    if (!this.active) return;
    this.active = false;
    this.pot = 0;
    if (this.front) this.front.visible = false;
    this.lamp.visible = false;
    this.jet.visible = false;
    this.flood.setVisible(false);
    for (const p of this.runProps) p.visible = false;
    this.dropCar();
    if (!success) this.game.hud.toast('STREET FLOODED', 'The pot was lost with the water');
    this.setHud('');
  }

  private payPot(reason: string) {
    const amt = Math.floor(this.pot);
    if (amt > 0) this.game.bus.emit('cash', { amount: amt, reason });
    return amt;
  }

  private bank() {
    if (!this.active || this.bankCd > 0 || this.pot < 10) return;
    const flooded = this.elapsed >= FLOOD_T;
    const amt = this.payPot(flooded ? 'jet bank after flood' : 'jet bank');
    this.banks++;
    this.pot = 0;
    this.bankCd = 3;
    if (flooded) {
      this.remain -= 10;
      try { this.game.wanted.addHeat(25); } catch { /* wanted optional */ }
      this.game.hud.toast('BANKED AFTER FLOOD', `+${amt} dollars - 10 s and 25 heat`);
    } else {
      this.game.hud.toast(`BANKED ${this.banks}/${BANKS_GOAL}`, `+${amt} dollars - jet still running`);
    }
    (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/drop_002.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
    if (this.banks >= BANKS_GOAL) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'six jet banks' });
      this.game.hud.toast('BURST BANKED!', `6 banks - +${PAY.job} dollars bonus`);
      this.active = false;
      if (this.front) this.front.visible = false;
      this.lamp.visible = false;
      this.jet.visible = false;
      this.flood.setVisible(false);
      for (const p of this.runProps) p.visible = false;
      this.dropCar();
      this.setHud('');
      return;
    }
    if (this.remain <= 0) this.end(false);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    if (this.disposed) return;
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    if (dx * dx + dz * dz >= NEAR * NEAR) { this.group.visible = false; this.setHud(''); return; }
    this.group.visible = true;
    const p = this.game.player.position;
    const pDist2 = (p.x - CX) ** 2 + (p.z - CZ) ** 2;
    const onFoot = !this.game.dead && !this.game.player.vehicle;

    if (!this.active) {
      if (onFoot && pDist2 < 36) {
        (this.game as any).interact?.offer({
          id: 'palm-jet-bank', x: CX, y: 1, z: CZ, r: 4.5, priority: 5,
          label: `Start Jet Bank - ${PAY.petty} dollars, ${DURATION}s, 6 banks pays ${PAY.job}`,
          act: () => this.begin(true),
        });
        this.setHud(`JET BANK - ${PAY.petty} dollars to burst the main`);
      } else this.setHud('');
      return;
    }

    this.elapsed += d;
    this.remain -= d;
    this.bankCd = Math.max(0, this.bankCd - d);
    if (this.remain <= 0) { this.end(false); return; }
    // Walking away early banks what the jet built (a few seconds' grace at the start).
    if (this.elapsed > 3 && pDist2 > 22 * 22) {
      const amt = this.payPot('jet bank walked away');
      this.game.hud.toast('WALKED AWAY', amt > 0 ? `Banked +${amt} dollars` : 'Left before the pot grew');
      this.active = false;
      if (this.front) this.front.visible = false;
      this.lamp.visible = false;
      this.jet.visible = false;
      this.flood.setVisible(false);
      for (const prop of this.runProps) prop.visible = false;
      this.dropCar();
      this.setHud('');
      return;
    }

    // Pot grows once a second; each tier is worth more than the last.
    this.tickAcc += d;
    if (this.tickAcc >= 1) {
      this.tickAcc -= 1;
      this.pot += 5 + Math.floor(this.elapsed / 5) * 3;
    }

    // Flood line creeps from the pipe toward the street, easing in fast at the end.
    const fp = Math.min(1, Math.max(0, this.elapsed / FLOOD_T));
    const floodX = PIPE_X - (PIPE_X - STREET_X) * fp * fp * (3 - 2 * fp);
    const width = Math.max(1.5, PIPE_X - floodX);
    this.flood.setTRS((PIPE_X + floodX) / 2, 0.04, CZ, width, 1, 6);
    this.flood.setColor(fp > 0.85 ? 0xff6a4a : 0x35c8ff);

    // Jet grows while it runs, fades as the flood takes the street.
    const flooded = fp >= 1;
    if (!flooded) {
      const fade = Math.min(1, (FLOOD_T - this.elapsed) / 3);
      const len = (3 + Math.min(8, this.elapsed * 0.11)) * fade;
      const sweep = Math.sin(this.elapsed * 0.9) * 0.32;
      _dir.set(-Math.cos(sweep) * 0.97, 0.34, Math.sin(sweep) * 0.97).normalize();
      _q.setFromUnitVectors(_up, _dir);
      this.jet.position.set(CX - 1.6 + _dir.x * len * 0.5, 0.95 + _dir.y * len * 0.5, CZ + _dir.z * len * 0.5);
      this.jet.quaternion.copy(_q);
      this.jet.scale.set(0.8 + len * 0.06, len, 0.8 + len * 0.06);
      this.jet.visible = len > 0.2;
      this.jetMat.opacity = 0.6 + 0.15 * Math.sin(this.elapsed * 7);
    } else this.jet.visible = false;

    this.lampMat.emissiveIntensity = 1.3 + Math.sin(this.elapsed * 6) * 0.9;

    this.game.frameBlips.push(this.blip);
    if (pDist2 < 900) {
      this.setHud(flooded
        ? `FLOODED - bank ${Math.floor(this.pot)} dollars now: -10 s, +25 heat`
        : `JET BANK ${Math.floor(this.pot)} dollars - ${this.banks}/${BANKS_GOAL} banks - flood in ${Math.ceil(FLOOD_T - this.elapsed)}s`);
    } else this.setHud('');

    if (onFoot && pDist2 < 36) {
      const label = this.pot < 10 ? `Jet Bank - pot ${Math.floor(this.pot)} dollars (wait a second)`
        : flooded ? `Bank after flood - ${Math.floor(this.pot)} dollars, -10 s and +25 heat`
        : `Bank jet - ${Math.floor(this.pot)} dollars (${this.banks}/${BANKS_GOAL})`;
      (this.game as any).interact?.offer({
        id: 'palm-jet-bank', x: CX, y: 1, z: CZ, r: 4.5, priority: 6,
        label, act: () => this.bank(),
      });
    }
  }

  debug() {
    return { active: this.active, visible: this.group.visible, pot: Math.floor(this.pot), banks: this.banks, remain: Math.max(0, Math.ceil(this.remain)) };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.dropCar();
    this.game.gfx.scene.remove(this.group);
    this.frontGeo?.dispose();
    if (this.jet) this.jet.geometry.dispose();
    if (this.lamp) this.lamp.geometry.dispose();
    this.jetMat.dispose();
    this.lampMat.dispose();
    this.ring?.remove();
    this.flood?.remove();
    this.hud?.remove();
    delete (this.game as any).palmWaterMainBurst;
  }
}

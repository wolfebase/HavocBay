/**
 * Palm Flats Power Station (468, -527): stucco front with a coral turbine
 * house, brass load gantry and a neon POWER sign. The turbine is the clock:
 * its wheel turns for 3.4 s, then stops for 1.4 s. The Turn Lift shift
 * (120 s) starts at the gantry; holding 1 s lifts a load for PAY.petty only
 * if the wheel is turning when the hold completes - a stopped lift locks
 * the gantry for 10 s. Six lifts bank PAY.job. One parked car at the kerb,
 * one operator ped, six PropKit props, one ring.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from '../systems/Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import type { Vehicle } from '../entities/Vehicle';

const CX = 468, CZ = -527;
const GX = CX, GZ = CZ + 10; // gantry / offer point, south of the front
const TURN_S = 3.4, STOP_S = 1.4, SHIFT_LEN = 120, NEED = 6, LOCK_S = 10;
const STUCCO = 0xd8cfba, CORAL = 0xe8644a, TEAL = 0x1a8a9a, BRASS = 0xd9a83a,
  STEEL = 0x6a747e, DARK = 0x2a3038, CREAM = 0xe8e6e0, GLASS = 0x9fd8e8, SAND = 0xd8c49a;

function paint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex); const n = g.attributes.position.count;
  const a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3)); return g;
}
function bx(w: number, h: number, d: number, x: number, y: number, z: number, hex: number): THREE.BufferGeometry {
  return paint(new THREE.BoxGeometry(w, h, d).translate(x, y, z), hex);
}

export class RoomPowerStation implements System {
  static anchor = { x: CX, z: CZ, r: 60 };
  private group = new THREE.Group();
  private ring: InstHandle;
  private hud: HTMLDivElement; private lastHud = '';
  private geos: THREE.BufferGeometry[] = [];
  private glowMat = mats.unique({ color: 0x113833, emissive: 0x2fe0c8, emissiveIntensity: 0.3 });
  private vcMat = mats.std({ vertexColors: true, roughness: 0.55, metalness: 0.35 });
  private wheel!: THREE.Mesh; private load!: THREE.Mesh; private lamp!: THREE.Mesh;
  private op: CharacterModel | null = null; private car: Vehicle | null = null;
  private blip: Blip = { x: GX, z: GZ, color: '#2fe0c8', size: 8 };
  private cycleT = 0; private angle = 0; private turning = true; private lastGlow = -1;
  private shifting = false; private left = 0; private lifts = 0; private lock = 0; private pulse = 0;
  private visible = false; private disposed = false;

  constructor(private game: Game) {
    (game as any).powerStation = this;
    this.group.name = 'powerstation-front';
    this.game.gfx.scene.add(this.group);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.build();
    this.ring = inst.add('ring', { x: GX, y: 0.05, z: GZ, scale: 2.8, color: 0x2fe0c8, owner: this.group });
    this.op = new CharacterModel(MODELS.man);
    this.op.applyLook(randomLook('worker', false, () => 0.41));
    this.op.object.position.set(CX + 5, 0, GZ - 0.4); this.op.object.rotation.y = 0;
    this.group.add(this.op.object);
    this.op.whenReady.then(() => this.op?.play('idle', 0)).catch(() => {});
    try {
      this.car = this.game.spawnVehicle('sedan', new THREE.Vector3(485.5, 0.9, CZ), Math.PI / 2, 0xe8644a);
      this.car.input.handbrake = true;
    } catch { this.car = null; }
  }

  busy() { return this.shifting; }
  debug() { return { active: this.shifting, visible: this.visible, turning: this.turning, lifts: this.lifts, left: Math.ceil(this.left) }; }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }
  private merged(parts: THREE.BufferGeometry[], mat: THREE.Material, name: string): THREE.Mesh {
    const geo = mergeGeometries(parts, false)!; this.geos.push(geo);
    const m = new THREE.Mesh(geo, mat); m.name = name; m.castShadow = false; m.receiveShadow = true;
    m.matrixAutoUpdate = false; m.updateMatrix(); this.group.add(m); return m;
  }
  private build() {
    const Z0 = CZ - 7, Z1 = CZ + 7, X0 = CX - 12, X1 = CX + 12;
    const parts: THREE.BufferGeometry[] = [];
    // Stucco hall: body, side walls, roof slab, teal parapet, sand apron.
    parts.push(bx(24, 5.2, 14, CX, 2.6, CZ, STUCCO));
    parts.push(bx(24.6, 0.25, 14.6, CX, 5.3, CZ, DARK));
    parts.push(bx(24.6, 0.45, 0.25, CX, 5.35, Z1 + 0.15, TEAL));
    parts.push(bx(0.25, 0.45, 14.6, X0 - 0.15, 5.35, CZ, TEAL));
    parts.push(bx(0.25, 0.45, 14.6, X1 + 0.15, 5.35, CZ, TEAL));
    parts.push(bx(30, 0.12, 10, CX, 0.06, Z1 + 4.5, SAND));
    // South face: door, window strips, and the coral turbine house.
    parts.push(bx(2.4, 2.6, 0.18, CX - 8, 1.3, Z1 + 0.05, TEAL));
    parts.push(bx(3.0, 0.3, 0.2, CX - 8, 2.75, Z1 + 0.05, BRASS));
    for (const x of [CX - 4.5, CX + 4.5, CX + 8]) parts.push(bx(2.6, 1.3, 0.12, x, 2.6, Z1 + 0.05, GLASS));
    parts.push(bx(13, 3.4, 2.4, CX, 2.4, Z1 + 1.0, CORAL));
    parts.push(bx(13.6, 0.3, 2.8, CX, 4.25, Z1 + 1.0, TEAL));
    parts.push(bx(13.6, 0.3, 2.8, CX, 0.2, Z1 + 1.0, DARK));
    parts.push(bx(8, 2.6, 0.2, CX, 2.4, Z1 + 2.15, DARK)); // wheel recess
    parts.push(bx(9, 0.35, 0.2, CX, 4.05, Z1 + 2.2, BRASS));
    this.merged(parts, this.vcMat, 'power-station-front');
    // Brass load gantry: posts, beam, hoist, hanging load.
    const g: THREE.BufferGeometry[] = [];
    for (const x of [GX - 8, GX + 8]) g.push(bx(0.5, 6.2, 0.5, x, 3.1, GZ, BRASS), bx(1.4, 0.4, 1.4, x, 0.2, GZ, DARK));
    g.push(bx(17, 0.55, 0.55, GX, 6.0, GZ, BRASS), bx(17, 0.18, 0.18, GX, 5.65, GZ, STEEL));
    g.push(bx(0.7, 0.7, 0.7, GX, 5.45, GZ, DARK));
    this.merged(g, this.vcMat, 'power-gantry');
    const loadGeo = mergeGeometries([bx(1.1, 1.1, 1.1, 0, 0, 0, CORAL), bx(1.16, 0.18, 1.16, 0, 0.62, 0, BRASS)], false)!;
    this.geos.push(loadGeo);
    this.load = new THREE.Mesh(loadGeo, this.vcMat); this.load.position.set(GX, 3.2, GZ);
    this.load.name = 'power-load'; this.group.add(this.load);
    // Turbine wheel: six blades on the glow material, in the south recess.
    const wp: THREE.BufferGeometry[] = [new THREE.CylinderGeometry(0.35, 0.35, 0.18, 14).rotateX(Math.PI / 2)];
    for (let i = 0; i < 6; i++) {
      const blade = new THREE.BoxGeometry(0.24, 1.7, 0.12).translate(0, 0.95, 0);
      blade.rotateZ((i * Math.PI) / 3); wp.push(blade);
    }
    wp.push(new THREE.TorusGeometry(1.9, 0.09, 8, 28));
    const wheelGeo = mergeGeometries(wp.map((p) => p.toNonIndexed()), false)!; this.geos.push(wheelGeo);
    this.wheel = new THREE.Mesh(wheelGeo, this.glowMat);
    this.wheel.position.set(CX, 2.4, Z1 + 2.35); this.wheel.name = 'power-turbine-wheel';
    this.group.add(this.wheel);
    const lampGeo = new THREE.SphereGeometry(0.22, 10, 8); this.geos.push(lampGeo);
    this.lamp = new THREE.Mesh(lampGeo, this.glowMat);
    this.lamp.position.set(GX, 4.95, GZ); this.lamp.name = 'power-load-lamp'; this.group.add(this.lamp);
    // Six PropKit props, on the front apron, clear of the lanes.
    props.add(this.group, 'neon', { x: CX - 8, y: 4.6, z: Z1 + 0.25, text: 'POWER', color: 0x2fe0c8 });
    props.add(this.group, 'lamp', { x: CX - 13, z: Z1 + 2 });
    props.add(this.group, 'desk', { x: CX + 6, z: GZ + 0.4, rotY: 0, text: 'POWER DESK', color: TEAL });
    props.add(this.group, 'stall', { x: CX - 6, z: GZ + 0.4, rotY: 0, text: 'TURBINE', color: CORAL });
    props.add(this.group, 'floodlight', { x: CX + 13, z: Z1 + 2, rotY: Math.PI });
    props.add(this.group, 'crates', { x: CX - 11, z: Z1 + 2.5, rotY: 0.3 });
  }

  private startShift() {
    if (this.shifting) return;
    this.shifting = true; this.left = SHIFT_LEN; this.lifts = 0; this.lock = 0;
    this.game.bus.emit('toast', { big: 'TURN LIFT SHIFT', small: `Hold 1 s on the turn - ${PAY.petty} dollars a load, 6 pays ${PAY.job} dollars` });
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5 });
  }
  private endShift(done: boolean) {
    if (!this.shifting) return;
    this.shifting = false; this.setHud('');
    if (done) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'power station turn lift shift' });
      this.game.bus.emit('toast', { big: 'SHIFT BANKED', small: `6 lifts + ${PAY.job} dollars bonus` });
    } else this.game.bus.emit('toast', { big: 'SHIFT OVER', small: `${this.lifts}/6 lifts kept` });
  }
  private attemptLift() {
    if (!this.shifting || this.lock > 0) return;
    if (this.turning) {
      this.lifts++; this.pulse = 1;
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'power station turn lift' });
      this.game.bus.emit('toast', { big: `LOAD LIFTED ${this.lifts}/6`, small: `On the turn - +${PAY.petty} dollars` });
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5 });
      if (this.lifts >= NEED) this.endShift(true);
    } else {
      this.lock = LOCK_S;
      this.game.bus.emit('toast', { big: 'STOPPED - LIFT LOCKED', small: 'The wheel was stopped - 10 s lockout' });
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5 });
    }
  }
  private offer(id: string, x: number, z: number, r: number, label: string, act: () => void, hold = 0) {
    (this.game as any).interact?.offer({ id, x, y: 1, z, r, priority: 3, label, act, ...(hold > 0 ? { hold } : {}) });
  }
  private dist(x: number, z: number) { const p = this.game.player.position; return Math.hypot(p.x - x, p.z - z); }

  update(dt: number) {
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const camDist = Math.hypot(cam.x - CX, cam.z - CZ);
    this.visible = camDist <= 300;
    this.group.visible = this.visible;
    if (!this.visible) { this.setHud(''); return; }
    this.cycleT += d;
    this.turning = (this.cycleT % (TURN_S + STOP_S)) < TURN_S;
    if (this.turning) this.angle += d * 6;
    this.wheel.rotation.z = this.angle;
    const glow = this.turning ? 2.2 : 0.25;
    if (Math.abs(glow - this.lastGlow) > 0.01) { this.lastGlow = glow; this.glowMat.emissiveIntensity = glow; }
    this.pulse = Math.max(0, this.pulse - d * 1.4);
    this.load.position.y = 3.2 + this.pulse * 0.9;
    if (camDist < 120 && this.op) { this.op.object.visible = true; this.op.update(d); } else if (this.op) this.op.object.visible = false;
    if (this.shifting) this.game.frameBlips.push(this.blip);
    const nearGantry = !this.game.player.vehicle && !this.game.dead && this.dist(GX, GZ) < 3.5;
    if (this.shifting) {
      this.left -= d; this.lock = Math.max(0, this.lock - d);
      if (this.left <= 0) { this.endShift(false); return; }
      if (nearGantry) this.offer('power-turn-lift', GX, GZ, 3.5,
        this.lock > 0 ? `Lift locked - ${Math.ceil(this.lock)} s` : `Hold - lift a load - ${PAY.petty} dollars`, () => this.attemptLift(), this.lock > 0 ? 0 : 1);
      this.setHud(this.lock > 0 ? `STOPPED - LIFT LOCKED ${Math.ceil(this.lock)}s - ${this.lifts}/6` :
        this.turning ? `TURNS NOW - LIFT ${this.lifts}/6 - ${Math.ceil(this.left)}s` : `STOPPED - WAIT FOR THE TURN - ${this.lifts}/6`);
      return;
    }
    this.setHud('');
    if (nearGantry) this.offer('power-shift', GX, GZ, 3.5, `Turn lift shift - ${PAY.petty} dollars a load`, () => this.startShift());
  }

  dispose() {
    this.disposed = true; this.shifting = false;
    this.game.gfx.scene.remove(this.group);
    for (const g of this.geos) g.dispose();
    this.glowMat.dispose(); this.ring.remove(); this.hud?.remove();
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) { try { this.game.removeVehicle(this.car); } catch { /* already gone */ } }
    this.car = null; this.op = null;
    delete (this.game as any).powerStation;
  }
}

/**
 * S4024 Midline Water Main - the float is the valve.
 * A steel water front on the south pavement of street z=82 (centre -205, 93).
 * The float in the tank rises and falls on an 8 s cycle; a crate only fills
 * clean while the float is past its mark. Start a 120 s fill for PAY.petty:
 * tap to fill on the rise, a low-float fill costs 10 s. 6 clean fills pay
 * PAY.job. Rain lifts the float a touch, so storm days are easier.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { mats } from '../render/Mats';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';

const CX = -205, CZ = 93;
const TANK_X = -201.5, TANK_Z = 93.5;
const FILL_X = -203.5, FILL_Z = 94;
const MARK = 0.65, PERIOD = 8, FILL_S = 120, NEED = 6, LOW_COST = 10;
const NEAR = 300;
const _m = new THREE.Matrix4();

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count;
  const c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
function part(parts: THREE.BufferGeometry[], g: THREE.BufferGeometry, hex: number, x: number, y: number, z: number, rz = 0, ry = 0, rx = 0): THREE.BufferGeometry {
  if (rx) g.rotateX(rx);
  if (ry) g.rotateY(ry);
  if (rz) g.rotateZ(rz);
  g.translate(x, y, z);
  parts.push(tint(g, hex));
  return g;
}

export class MidlineWaterMain implements System {
  static anchor = { x: CX, z: CZ, r: 60 };

  private group = new THREE.Group();
  // At most 4 materials: merged vertex-colour steel, one unique lamp glow,
  // one tank-water basic. PropKit / SharedInst share their own.
  private standingMat = mats.std({ vertexColors: true, roughness: 0.5, metalness: 0.6 });
  private glow = mats.unique({ color: 0x2a1a00, emissive: 0xffb020, emissiveIntensity: 1, roughness: 0.4 });
  private waterMat = mats.uniqueBasic({ color: 0x2fb8e6, transparent: true, opacity: 0.8, depthWrite: false });
  private water!: THREE.Mesh;
  private floatBall!: THREE.Mesh;
  private lampOrb!: THREE.Mesh;
  private ring!: InstHandle;
  private parked: Vehicle | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ffb020', size: 9 };
  private active = false;
  private elapsed = 0;
  private clean = 0;
  private level = 0;
  private lastLevel = -1;
  private lastRing = -1;
  private lastRingColor = -1;
  private lastGlow = -1;
  private lastGroupVis = -1;
  private myGeos: THREE.BufferGeometry[] = [];
  private disposed = false;

  constructor(private game: Game) {
    (game as any).midlineWaterMain = this;
    this.group.name = 'midline-water-main';
    this.game.gfx.scene.add(this.group);
    // Six PropKit props, all on the pavement (z >= 91), none in the lanes.
    props.add(this.group, 'neon', { x: CX, y: 3.7, z: 92.4, rotY: Math.PI, text: 'FLOAT', color: 0xffb020 });
    props.add(this.group, 'lamp', { x: -211, z: 100.5, color: 0xffb020 });
    props.add(this.group, 'floodlight', { x: -199, z: 100.5, rotY: Math.PI, color: 0x2fb8e6 });
    props.add(this.group, 'crates', { x: -203, z: 100.3, rotY: 0.2, color: 0xb0783a });
    props.add(this.group, 'barrier', { x: -209.5, z: 91.6, rotY: Math.PI / 2, color: 0xff8830 });
    props.add(this.group, 'cones', { x: -199, z: 91.6, rotY: Math.PI / 2, color: 0xff8830 });
    this.buildFront();
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 2.2, color: 0xffb020, owner: this.group });
    this.spawnParkedCar();
    if (this.game.hud?.region) {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      this.game.hud.region('bc').appendChild(this.hud);
    }
    try {
      const phone = (this.game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'midline-water-main', name: 'FLOAT FILL', glyph: 'F', bg: '#8a5a00',
        rows: () => [
          { t: this.active ? 'Fill running' : 'Float fill', s: this.active ? `Clean fills ${this.clean}/${NEED} - fill on the rise` : `Fill costs ${PAY.petty} dollars, pays ${PAY.job}`, c: '#ffd98a' },
          { t: 'Start a fill', s: `${PAY.petty} dollars, ${FILL_S}s`, act: () => this.start() },
        ],
      });
    } catch { /* phone optional */ }
  }

  busy(): boolean { return this.active; }

  debug() {
    return { active: this.active, visible: this.group.visible, clean: this.clean, needed: NEED, level: Math.round(this.level * 100) / 100, pastMark: this.level >= MARK, busy: this.busy() };
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private spawnParkedCar() {
    try {
      const kind = 'sedan' in VEHICLE_SPECS ? 'sedan' : 'van';
      this.parked = this.game.spawnVehicle(kind, new THREE.Vector3(-202, 0.9, 90.0), Math.PI / 2, 0xd8a020);
      this.parked.input.handbrake = true;
    } catch { this.parked = null; }
  }

  private buildFront() {
    // One merged mesh: steel water front, float tank, pipe, gauge and mark.
    const parts: THREE.BufferGeometry[] = [];
    // Base slab and front panel facing the street.
    part(parts, new THREE.BoxGeometry(8.4, 0.16, 3.6).toNonIndexed(), 0x6a6e72, CX, 0.08, 94.2);
    part(parts, new THREE.BoxGeometry(7.6, 2.4, 0.25).toNonIndexed(), 0x3f4a52, CX, 1.3, 92.85);
    part(parts, new THREE.BoxGeometry(7.9, 0.22, 0.5).toNonIndexed(), 0x9aa2a8, CX, 2.6, 92.85);
    part(parts, new THREE.BoxGeometry(7.9, 0.18, 0.5).toNonIndexed(), 0x2a2f33, CX, 0.32, 92.85);
    for (const dx of [-3.6, -1.2, 1.2, 3.6]) {
      part(parts, new THREE.BoxGeometry(0.16, 2.3, 0.16).toNonIndexed(), 0xd8a020, CX + dx, 1.3, 92.72);
      part(parts, new THREE.BoxGeometry(0.3, 0.3, 0.1).toNonIndexed(), 0x2fb8e6, CX + dx, 1.9, 92.7);
    }
    // Pipe along the front, riser to the tank, valve wheel.
    part(parts, new THREE.CylinderGeometry(0.22, 0.22, 7.4, 12).rotateZ(Math.PI / 2).toNonIndexed(), 0x8a9298, CX, 0.55, 93.6);
    part(parts, new THREE.CylinderGeometry(0.22, 0.22, 2.6, 12).toNonIndexed(), 0x8a9298, TANK_X + 1.1, 1.5, 93.6);
    part(parts, new THREE.CylinderGeometry(0.3, 0.3, 0.35, 12).rotateX(Math.PI / 2).toNonIndexed(), 0xd8a020, TANK_X + 1.1, 2.8, 93.6);
    part(parts, new THREE.TorusGeometry(0.42, 0.06, 8, 18).toNonIndexed(), 0xd8822a, CX - 2.6, 1.15, 92.7);
    // Tank: legs, glass barrel (dark steel banding), rim, top cap.
    for (const dx of [-0.8, 0.8]) for (const dz of [-0.8, 0.8])
      part(parts, new THREE.BoxGeometry(0.16, 0.5, 0.16).toNonIndexed(), 0x3a3f45, TANK_X + dx, 0.25, TANK_Z + dz);
    part(parts, new THREE.CylinderGeometry(1.05, 1.05, 2.1, 18).toNonIndexed(), 0x5a6a72, TANK_X, 1.55, TANK_Z);
    part(parts, new THREE.CylinderGeometry(1.12, 1.12, 0.16, 18).toNonIndexed(), 0x9aa2a8, TANK_X, 2.66, TANK_Z);
    part(parts, new THREE.CylinderGeometry(1.12, 1.12, 0.16, 18).toNonIndexed(), 0x9aa2a8, TANK_X, 0.55, TANK_Z);
    part(parts, new THREE.CylinderGeometry(0.5, 0.62, 0.3, 12).toNonIndexed(), 0xd8a020, TANK_X, 2.85, TANK_Z);
    part(parts, new THREE.CylinderGeometry(0.09, 0.09, 2.2, 8).toNonIndexed(), 0xd8a020, TANK_X + 1.35, 1.5, TANK_Z + 0.9);
    // Gauge post and the red mark line the float must pass.
    part(parts, new THREE.BoxGeometry(0.14, 2.4, 0.14).toNonIndexed(), 0x3a3f45, FILL_X, 1.2, 92.6);
    part(parts, new THREE.BoxGeometry(0.5, 0.1, 0.1).toNonIndexed(), 0xff4433, FILL_X, 1.55, 92.55);
    part(parts, new THREE.BoxGeometry(0.5, 0.06, 0.1).toNonIndexed(), 0xffffff, FILL_X, 1.45, 92.55);
    // Lamp pole over the front.
    part(parts, new THREE.CylinderGeometry(0.07, 0.09, 3.4, 8).toNonIndexed(), 0x3a3f45, -208.6, 1.7, 92.9);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      this.myGeos.push(geo);
      const mesh = new THREE.Mesh(geo, this.standingMat);
      mesh.castShadow = false; mesh.receiveShadow = true; mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    // Moving water surface inside the tank (y follows the float level).
    const wGeo = new THREE.CircleGeometry(0.98, 20).rotateX(-Math.PI / 2);
    this.myGeos.push(wGeo);
    this.water = new THREE.Mesh(wGeo, this.waterMat);
    this.water.position.set(TANK_X, 0.7, TANK_Z); this.water.renderOrder = 2;
    this.water.matrixAutoUpdate = false; this.water.updateMatrix();
    this.group.add(this.water);
    // The float itself: an amber ball riding the water.
    const fGeo = new THREE.SphereGeometry(0.34, 14, 10);
    this.myGeos.push(fGeo);
    const fTint = tint(fGeo.clone(), 0xffb020);
    this.myGeos.push(fTint);
    this.floatBall = new THREE.Mesh(fTint, this.standingMat);
    this.floatBall.position.set(TANK_X, 0.9, TANK_Z); this.floatBall.castShadow = false;
    this.floatBall.matrixAutoUpdate = false; this.floatBall.updateMatrix();
    this.group.add(this.floatBall);
    // Lamp orb on the pole, pulsing on the one unique emissive material.
    const oGeo = new THREE.SphereGeometry(0.2, 12, 8);
    this.myGeos.push(oGeo);
    this.lampOrb = new THREE.Mesh(oGeo, this.glow);
    this.lampOrb.position.set(-208.6, 3.5, 92.9); this.lampOrb.matrixAutoUpdate = false; this.lampOrb.updateMatrix();
    this.group.add(this.lampOrb);
  }

  /** Float level 0..1 on its own 8 s cycle; rain lifts it a little. */
  private floatLevel(): number {
    const ph = ((this.game.time % PERIOD) + PERIOD) % PERIOD;
    let v = 0.5 + 0.5 * Math.sin((ph / PERIOD) * Math.PI * 2 - Math.PI / 2);
    if ((this.game as any).weather?.raining === true) v = Math.min(1, v + 0.05);
    return v;
  }

  start() {
    if (this.active || this.disposed) return;
    if (!charge(this.game, PAY.petty, 'float fill')) { this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars needed`); return; }
    this.active = true; this.elapsed = 0; this.clean = 0;
    this.game.bus.emit('mission', { kind: 'start', id: 'midline-water-main', text: 'Float fill - fill only while the float is past its mark' });
    this.game.hud.toast('FLOAT FILL STARTED', `Fill on the rise - ${NEED} clean fills pay ${PAY.job} dollars`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.6, position: new THREE.Vector3(FILL_X, 1, FILL_Z) }); } catch { /* optional */ }
  }

  stop() { if (this.active) this.end(false); }

  private end(done: boolean) {
    if (!this.active) return;
    this.active = false;
    this.setHud('');
    this.game.bus.emit('mission', { kind: done ? 'pass' : 'fail', id: 'midline-water-main', text: done ? 'Float fill paid' : 'Fill ran out of time' });
  }

  private doFill() {
    if (!this.active || this.disposed) return;
    if (this.level >= MARK) {
      this.clean++;
      this.game.hud.toast('CRATE FILLED', `${this.clean}/${NEED} clean fills - float was past its mark`);
      try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/splash_001.ogg', { volume: 0.5, position: new THREE.Vector3(FILL_X, 1, FILL_Z) }); } catch { /* optional */ }
      if (this.clean >= NEED) {
        this.game.bus.emit('cash', { amount: PAY.job, reason: 'float fill' });
        this.game.hud.toast('FLOAT FILL BANKED', `+${PAY.job} dollars - ${NEED} clean fills`);
        this.end(true);
      }
    } else {
      this.elapsed += LOW_COST;
      this.game.hud.toast('FLOAT LOW', `-${LOW_COST}s - wait for the float to rise`);
      try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.4, position: new THREE.Vector3(FILL_X, 1, FILL_Z) }); } catch { /* optional */ }
    }
  }

  update(dt: number) {
    if (this.disposed) return;
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    if ((cam.x - CX) ** 2 + (cam.z - CZ) ** 2 > NEAR * NEAR) {
      if (this.lastGroupVis !== 0) { this.group.visible = false; this.lastGroupVis = 0; }
      this.setHud(''); return;
    }
    if (this.lastGroupVis !== 1) { this.group.visible = true; this.lastGroupVis = 1; }
    // Float, water and lamp breathe on the same level.
    this.level = this.floatLevel();
    const waterY = 0.55 + this.level * 1.8;
    if (Math.abs(waterY - this.lastLevel) > 0.004) {
      this.water.position.y = waterY; this.water.updateMatrix();
      this.floatBall.position.y = waterY + 0.22 + Math.sin(this.game.time * 3) * 0.03; this.floatBall.updateMatrix();
      this.lastLevel = waterY;
    }
    const glowV = 0.6 + this.level * 1.8 + Math.sin(this.game.time * 4) * 0.25;
    if (Math.abs(glowV - this.lastGlow) > 0.05) { this.glow.emissiveIntensity = glowV; this.lastGlow = glowV; }
    const ringScale = 1.9 + this.level * 0.7; // stays under 3 m
    if (Math.abs(ringScale - this.lastRing) > 0.05) { this.ring.set(CX, 0.06, CZ, ringScale); this.lastRing = ringScale; }
    const ringColor = this.level >= MARK ? 0x3cdc5a : 0xffb020;
    if (ringColor !== this.lastRingColor) { this.ring.setColor(ringColor); this.lastRingColor = ringColor; }

    const p = this.game.player.position;
    const nearFill = !this.game.player.vehicle && !this.game.dead && (p.x - FILL_X) ** 2 + (p.z - FILL_Z) ** 2 < 36;
    if (!this.active) {
      if (nearFill) {
        (this.game as any).interact?.offer({
          id: 'midline-water-main-float', x: FILL_X, y: 1, z: FILL_Z, r: 6, priority: 8,
          label: `Start float fill - ${PAY.petty} dollars, ${NEED} clean fills pay ${PAY.job} dollars`,
          act: () => this.start(),
        });
        this.setHud(this.level >= MARK ? 'Float is past its mark - start a fill' : 'Wait for the float to rise past its mark');
      } else this.setHud('');
      return;
    }
    this.elapsed += d;
    const left = Math.max(0, FILL_S - this.elapsed);
    if (nearFill) {
      (this.game as any).interact?.offer({
        id: 'midline-water-main-fill', x: FILL_X, y: 1, z: FILL_Z, r: 6, priority: 8,
        label: this.level >= MARK ? `Fill crate - float is up! ${this.clean}/${NEED}` : `Fill crate - float low, -${LOW_COST}s`,
        act: () => this.doFill(),
      });
    }
    this.game.frameBlips.push(this.blip);
    this.setHud(this.level >= MARK
      ? `FLOAT UP ${this.clean}/${NEED} - fill now! ${Math.ceil(left)}s`
      : `FLOAT LOW ${this.clean}/${NEED} - wait for the rise - ${Math.ceil(left)}s`);
    if (this.elapsed >= FILL_S) { this.end(false); this.game.hud.toast('FILL TIME UP', `${this.clean}/${NEED} clean fills - not banked`); }
  }

  dispose() {
    this.disposed = true; this.active = false;
    if (this.parked && !this.parked.destroyed && this.game.player.vehicle !== this.parked) this.game.removeVehicle(this.parked);
    this.parked = null;
    this.ring?.remove();
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    this.glow.dispose(); this.waterMat.dispose();
    this.hud?.remove();
    delete (this.game as any).midlineWaterMain;
  }
}

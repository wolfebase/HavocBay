/**
 * S3310 - Wind Farm, now the turbines lean into the wind.
 * Three instanced turbines on coral bases at (-392, -216), ground y 0.
 * The lean is the gate: each turbine leans toward the live wind
 * (game.weather.wind) for 5-7 s, then stands upright for 1.5-3 s.
 * The Lean Service at the yard gate costs PAY.petty and runs 120 s:
 * service a turbine only while it leans for a clean service; servicing
 * against the lean costs 10 s and does not count. 5 clean services
 * pay PAY.job. Blades, hub tips and the yard lamp lean on one unique
 * emissive material. Six PropKit props only: neon WIND, lamp, floodlight,
 * sign, crates, cones. Updates skip out past 600 m.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';

const CX = -392, CZ = -216;
const HUB_H = 26, SHIFT_SECONDS = 120, NEAR = 600, CLEAN_GOAL = 5;
const GATE_X = CX - 7;
const CORAL = 0xff6a5a, WHITE = 0xf4f6f8, DARK = 0x2e3238, STEEL = 0x8d939b;

interface Turbine { x: number; z: number; yaw: number; gy: number; leanT: number; leaning: boolean; leanAmt: number; spin: number; serviced: boolean; dirtyT: number; }

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.attributes.position.count;
  const c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
function part(list: THREE.BufferGeometry[], g: THREE.BufferGeometry, hex: number, x: number, y: number, z: number, ry = 0) {
  g.rotateY(ry); g.translate(x, y, z); list.push(tint(g.toNonIndexed(), hex));
}
function box(list: THREE.BufferGeometry[], w: number, h: number, d: number, x: number, y: number, z: number, hex: number, ry = 0) {
  part(list, new THREE.BoxGeometry(w, h, d), hex, x, y, z, ry);
}
function cyl(list: THREE.BufferGeometry[], rt: number, rb: number, h: number, x: number, y: number, z: number, hex: number, seg = 10, rx = 0) {
  const g = new THREE.CylinderGeometry(rt, rb, h, seg); if (rx) g.rotateX(rx); g.translate(x, y, z);
  list.push(tint(g.toNonIndexed(), hex));
}
function merged(list: THREE.BufferGeometry[]): THREE.BufferGeometry | null {
  const geo = mergeGeometries(list, false);
  list.forEach((g) => g.dispose());
  return geo;
}

const _pos = new THREE.Vector3();
const _q = new THREE.Quaternion();
const _qYaw = new THREE.Quaternion();
const _qSpin = new THREE.Quaternion();
const _qLean = new THREE.Quaternion();
const _axis = new THREE.Vector3();
const _m = new THREE.Matrix4();
const _c = new THREE.Color();
const _yAxis = new THREE.Vector3(0, 1, 0);
const _zAxis = new THREE.Vector3(0, 0, 1);
const _up = new THREE.Vector3();
const _off = new THREE.Vector3();
const _one = new THREE.Vector3(1, 1, 1);

export class WindFarmTurbineShift implements System {
  static anchor = { x: CX, z: CZ, r: 70 };
  private group = new THREE.Group();
  private turbines: Turbine[] = [
    { x: -398, z: -228, yaw: -1.1, gy: 0, leanT: 6, leaning: true, leanAmt: 0, spin: 0, serviced: false, dirtyT: 0 },
    { x: -390, z: -214, yaw: -0.9, gy: 0, leanT: 1.4, leaning: false, leanAmt: 0, spin: 1.2, serviced: false, dirtyT: 0 },
    { x: -380, z: -228, yaw: -1.25, gy: 0, leanT: 3.0, leaning: false, leanAmt: 0, spin: 2.4, serviced: false, dirtyT: 0 },
  ];
  private towers!: THREE.InstancedMesh;
  private rotors!: THREE.InstancedMesh;
  private tips!: THREE.InstancedMesh;
  private lampPivot = new THREE.Group();
  private glow = mats.unique({ color: 0x101820, emissive: 0x35e0ff, emissiveIntensity: 1.2, roughness: 0.4 });
  private rings!: InstBatch;
  private blip: Blip = { x: CX, z: CZ, color: '#7ad8ff', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private timeLeft = 0;
  private clean = 0;
  private dirty = 0;
  private wins = 0;
  private partsCool = 0;
  private windSpeed = 6;
  private windDirX = 1;
  private windDirZ = 0.4;

  constructor(private game: Game) {
    (game as any).windFarmTurbineShift = this;
    this.group.name = 'wind-farm-turbine-shift';
    this.game.gfx.scene.add(this.group);
    for (const t of this.turbines) { try { const y = this.game.city.heightAt(t.x, t.z); if (Number.isFinite(y)) t.gy = y; } catch { /* flat y 0 */ } }
    this.buildStatics();
    this.buildInstanced();
    this.buildLamp();
    this.buildProps();
    this.rings = inst.batch('ring', 3, { owner: this.group, base: new THREE.Matrix4().makeScale(2.2, 2.2, 2.2), color: 0x7ad8ff });
    this.rings.visible = false;
    for (let i = 0; i < 3; i++) {
      _m.makeTranslation(this.turbines[i].x + 4, this.turbines[i].gy + 0.06, this.turbines[i].z + 4);
      this.rings.setMatrixAt(i, _m);
    }
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#bfe9ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.endShift(false, 'You went down mid-shift'); });
    try {
      const phone = (this.game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'turbine-shift', name: 'TURBINE SHIFT', glyph: 'W', bg: '#14506e',
        rows: () => [
          { t: 'Wind Farm', s: this.active ? `${this.clean}/${CLEAN_GOAL} clean - ${Math.ceil(this.timeLeft)}s left, service only while leaning` : `Lean Service ${PAY.petty} dollars - 5 clean pays ${PAY.job} dollars`, c: '#7ad8ff' },
          { t: 'Start the Lean Service', s: this.active ? 'Shift live' : `120 s, ${PAY.petty} dollars entry`, act: () => this.startShift() },
          { t: 'Buy spare parts', s: `${PAY.petty} dollars`, act: () => this.buyParts() },
        ],
      });
    } catch { /* phone optional */ }
  }

  private ground(x: number, z: number) { try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* flat */ } return 0; }

  private buildStatics() {
    const p: THREE.BufferGeometry[] = [];
    // Control hut at the show centre and the yard gate to its west.
    box(p, 6, 3.2, 4.5, CX, this.ground(CX, CZ) + 1.6, CZ, 0xd9d2c2);
    box(p, 6.6, 0.25, 5.1, CX, this.ground(CX, CZ) + 3.35, CZ, CORAL);
    box(p, 1.4, 2.2, 0.15, CX, this.ground(CX, CZ) + 1.1, CZ - 2.3, DARK);
    box(p, 5, 0.25, 5, CX, this.ground(CX, CZ) + 0.12, CZ + 6, 0x8d867c);
    // Gate posts and beam; the neon WIND sign hangs over it.
    const gy = this.ground(GATE_X, CZ);
    box(p, 0.5, 4.6, 0.5, GATE_X, gy + 2.3, CZ - 3.2, STEEL);
    box(p, 0.5, 4.6, 0.5, GATE_X, gy + 2.3, CZ + 3.2, STEEL);
    box(p, 0.4, 0.5, 7.4, GATE_X, gy + 4.7, CZ, CORAL);
    // One work pad per turbine, clear of the driving lanes.
    for (const t of this.turbines) {
      box(p, 5, 0.25, 5, t.x + 4, t.gy + 0.12, t.z + 4, 0x8d867c);
      box(p, 3, 0.9, 3, t.x + 4, t.gy + 0.45, t.z + 4, STEEL);
      box(p, 0.2, 2.4, 0.2, t.x + 5.4, t.gy + 1.2, t.z + 2.6, 0xf2b705);
    }
    const geo = merged(p);
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.55, metalness: 0.3 }));
    mesh.name = 'wind-farm-statics'; mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
  }

  private buildInstanced() {
    // Tower: coral base, white tapered shaft, nacelle and coral trim - one geometry, 3 instances.
    const parts: THREE.BufferGeometry[] = [];
    cyl(parts, 3.2, 3.7, 1.2, 0, 0.6, 0, CORAL, 12);
    cyl(parts, 1.0, 2.0, HUB_H - 2, 0, 1.2 + (HUB_H - 2) / 2, 0, WHITE, 12);
    box(parts, 2.4, 2.2, 6.0, 0, HUB_H + 0.3, 0, WHITE);
    box(parts, 2.5, 0.6, 6.2, 0, HUB_H - 0.8, 0, CORAL);
    cyl(parts, 0.9, 0.9, 1.8, 0, HUB_H + 0.3, 0, DARK, 10, Math.PI / 2);
    const towerGeo = merged(parts);
    if (towerGeo) {
      this.towers = new THREE.InstancedMesh(towerGeo, mats.std({ vertexColors: true, roughness: 0.55, metalness: 0.3 }), 3);
      this.towers.name = 'wind-farm-towers'; this.towers.castShadow = false; this.towers.receiveShadow = true; this.towers.frustumCulled = false;
      this.group.add(this.towers);
    }
    // Rotor: three white blades and a dark hub - one geometry, 3 instances.
    const blades: THREE.BufferGeometry[] = [];
    for (let k = 0; k < 3; k++) {
      const b = new THREE.BoxGeometry(0.55, 10.5, 0.14).translate(0, 5.4, 0);
      b.rotateZ(k * Math.PI * 2 / 3);
      blades.push(tint(b.toNonIndexed(), k === 2 ? 0xd8dee6 : WHITE));
    }
    const hub = new THREE.CylinderGeometry(0.6, 0.75, 0.9, 10); hub.rotateX(Math.PI / 2);
    blades.push(tint(hub.toNonIndexed(), DARK));
    const rotorGeo = merged(blades);
    if (rotorGeo) {
      this.rotors = new THREE.InstancedMesh(rotorGeo, mats.std({ vertexColors: true, roughness: 0.55, metalness: 0.3 }), 3);
      this.rotors.name = 'wind-farm-rotors'; this.rotors.castShadow = false; this.rotors.frustumCulled = false;
      this.group.add(this.rotors);
    }
    // Glowing hub tips on the one unique emissive material (shared with the yard lamp).
    const tipGeo = new THREE.SphereGeometry(0.35, 10, 8);
    this.tips = new THREE.InstancedMesh(tipGeo, this.glow, 3);
    this.tips.name = 'wind-farm-tips'; this.tips.castShadow = false; this.tips.frustumCulled = false;
    this.group.add(this.tips);
  }

  private buildLamp() {
    // Yard lamp on a leaning pivot: pole plus head on the unique emissive material.
    this.lampPivot.position.set(GATE_X - 1.5, this.ground(GATE_X - 1.5, CZ - 4.5), CZ - 4.5);
    const poleGeo = tint(new THREE.CylinderGeometry(0.07, 0.1, 3.8, 8).toNonIndexed(), STEEL);
    const pole = new THREE.Mesh(poleGeo, mats.std({ vertexColors: true, roughness: 0.55, metalness: 0.3 }));
    pole.position.y = 1.9; pole.castShadow = false;
    const head = new THREE.Mesh(new THREE.SphereGeometry(0.28, 10, 8), this.glow);
    head.position.y = 3.9; head.castShadow = false;
    this.lampPivot.add(pole, head);
    this.group.add(this.lampPivot);
  }

  private buildProps() {
    props.add(this.group, 'neon', { x: GATE_X, y: 4.2, z: CZ, rotY: -Math.PI / 2, text: 'WIND', color: 0x35e0ff });
    props.add(this.group, 'lamp', { x: CX - 5, z: CZ + 7 });
    props.add(this.group, 'floodlight', { x: CX + 8, z: CZ - 8, rotY: 0.5 });
    props.add(this.group, 'sign', { x: CX - 5, z: CZ + 10, rotY: Math.PI / 2, text: 'LEAN\nSERVICE', color: 0x35e0ff });
    props.add(this.group, 'crates', { x: CX + 10, z: CZ + 9, rotY: -0.3 });
    props.add(this.group, 'cones', { x: CX + 6, z: CZ - 11, rotY: Math.PI / 2 });
  }

  private readWind() {
    const w = (this.game as any).weather;
    const v = w?.wind;
    if (v && typeof v.x === 'number' && typeof v.z === 'number' && Number.isFinite(v.x) && Number.isFinite(v.z)) {
      const len = Math.hypot(v.x, v.z);
      if (len > 0.01) { this.windSpeed = Math.min(16, len); this.windDirX = v.x / len; this.windDirZ = v.z / len; return; }
    }
    const cw = w?.cur?.wind;
    if (typeof cw === 'number' && Number.isFinite(cw)) { this.windSpeed = 2 + cw * 10; this.windDirX = 1; this.windDirZ = 0.4; }
  }

  private sound(path: string, vol: number) { try { (this.game as any).audio?.play(path, { volume: vol }); } catch { /* optional */ } }

  private startShift() {
    if (this.disposed || this.active || this.game.dead || this.game.player.vehicle) return;
    const p = this.game.player.position;
    if (Math.hypot(p.x - GATE_X, p.z - CZ) > 8) { this.game.hud.toast('LEAN SERVICE', 'Go to the yard gate first'); return; }
    if (!charge(this.game, PAY.petty, 'wind farm lean service')) { this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars entry needed`); return; }
    this.active = true; this.timeLeft = SHIFT_SECONDS; this.clean = 0; this.dirty = 0;
    this.turbines[0].leaning = true; this.turbines[0].leanT = 6;
    this.turbines[1].leaning = false; this.turbines[1].leanT = 1.4;
    this.turbines[2].leaning = false; this.turbines[2].leanT = 3.0;
    for (const t of this.turbines) { t.serviced = false; t.dirtyT = 0; }
    this.game.bus.emit('mission', { kind: 'start', id: 'wind-farm-lean-service', text: `Service 5 turbines while they lean - ${PAY.job} dollars` });
    this.game.hud.toast('LEAN SERVICE', `120 s - service only while a turbine leans - 5 clean pays ${PAY.job} dollars`);
    this.sound('/assets/audio/kenney-interface-sounds/bong_001.ogg', 0.5);
    this.refreshRings();
  }

  private buyParts() {
    if (this.disposed || this.partsCool > 0) return;
    if (!charge(this.game, PAY.petty, 'wind farm spare parts')) { this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars for spare parts`); return; }
    this.partsCool = 5;
    this.game.hud.toast('SPARE PARTS', `Stocked for the yard - -${PAY.petty} dollars`);
    this.sound('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', 0.4);
  }

  private service(i: number) {
    if (!this.active || this.disposed) return;
    const t = this.turbines[i];
    if (t.leaning && !t.serviced) {
      t.serviced = true; this.clean++;
      this.game.hud.toast(`CLEAN SERVICE ${this.clean}/${CLEAN_GOAL}`, `Turbine ${i + 1} caught the lean`);
      this.sound('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', 0.5);
      if (this.clean >= CLEAN_GOAL) this.endShift(true, `5 clean services - +${PAY.job} dollars`);
    } else if (!t.leaning) {
      this.dirty++; t.dirtyT = 1.2;
      this.timeLeft = Math.max(0, this.timeLeft - 10);
      this.game.hud.toast('AGAINST THE LEAN!', `Turbine ${i + 1} is upright - -10 s`);
      this.sound('/assets/audio/kenney-interface-sounds/error_004.ogg', 0.5);
    }
    this.refreshRings();
  }

  private endShift(ok: boolean, why: string) {
    if (!this.active) return;
    this.active = false;
    this.rings.visible = false;
    this.setHud('');
    if (ok) {
      this.wins++;
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'wind farm lean service: 5 clean services' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'wind-farm-lean-service', text: why });
      this.game.hud.toast('SHIFT BANKED!', why);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'wind-farm-lean-service', text: why });
      this.game.hud.toast('SHIFT OVER', `${why} - ${this.clean}/${CLEAN_GOAL} clean, ${this.dirty} against the lean`);
    }
  }

  private refreshRings() {
    this.rings.visible = this.active;
    for (let i = 0; i < 3; i++) {
      const t = this.turbines[i];
      _c.setHex(t.dirtyT > 0 ? 0xff4444 : t.serviced ? 0x3cdc5a : t.leaning ? 0xffd23f : 0x2e6f9e);
      this.rings.setColorAt(i, _c);
    }
  }

  update(dt: number) {
    if (this.disposed || dt <= 0) return;
    const d = Math.min(dt, 0.05);
    if (this.partsCool > 0) this.partsCool -= d;
    const cam = this.game.gfx.camera.position;
    if (Math.hypot(cam.x - CX, cam.z - CZ) > NEAR) {
      this.group.visible = false;
      if (this.active) { this.timeLeft -= dt; if (this.timeLeft <= 0) this.endShift(false, 'Out of time'); }
      return;
    }
    this.group.visible = true;
    this.readWind();
    // Lean cycles: each turbine leans every few seconds, then stands up.
    for (const t of this.turbines) {
      t.leanT -= d;
      if (t.leanT <= 0) {
        t.leaning = !t.leaning;
        t.leanT = t.leaning ? 5 + Math.random() * 2 : 1.5 + Math.random() * 1.5;
        if (!t.leaning) t.serviced = false;
      }
      if (t.dirtyT > 0) t.dirtyT -= d;
      const target = t.leaning ? 1 : 0;
      t.leanAmt += THREE.MathUtils.clamp(target - t.leanAmt, -d * 2.5, d * 2.5);
      t.spin += d * (0.35 + this.windSpeed * 0.22 + (t.leaning ? 1.4 : 0));
    }
    // One lean quaternion toward the wind, reused for towers, rotors, tips and the yard lamp.
    _axis.set(this.windDirZ, 0, -this.windDirX);
    const lampLean = 0.05 + Math.min(0.12, this.windSpeed * 0.008);
    _qLean.setFromAxisAngle(_axis, lampLean);
    this.lampPivot.quaternion.copy(_qLean);
    this.glow.emissiveIntensity = 1.1 + Math.min(0.9, this.windSpeed * 0.06) + Math.sin(this.game.time * 4) * 0.25;
    // Instanced towers, rotors and hub tips, all leaning with the wind.
    if (this.towers && this.rotors && this.tips) {
      for (let i = 0; i < 3; i++) {
        const t = this.turbines[i];
        _qLean.setFromAxisAngle(_axis, t.leanAmt * 0.07 * (0.6 + 0.4 * Math.min(1, this.windSpeed / 12)));
        _qYaw.setFromAxisAngle(_yAxis, t.yaw);
        _qSpin.setFromAxisAngle(_zAxis, t.spin);
        _q.copy(_qLean).multiply(_qYaw).multiply(_qSpin);
        _up.set(0, HUB_H + 0.3, 0).applyQuaternion(_qLean);
        _pos.set(t.x + _up.x, t.gy + _up.y, t.z + _up.z);
        _m.compose(_pos, _q, _one);
        this.rotors.setMatrixAt(i, _m);
        _pos.set(t.x, t.gy, t.z);
        _m.compose(_pos, _qLean, _one);
        this.towers.setMatrixAt(i, _m);
        // Hub tip sits just in front of the hub, leaning with it but not spinning.
        _q.copy(_qLean).multiply(_qYaw);
        _off.set(0, HUB_H + 0.3, 1.1).applyQuaternion(_q);
        _pos.set(t.x + _off.x, t.gy + _off.y, t.z + _off.z);
        _m.compose(_pos, _q, _one);
        this.tips.setMatrixAt(i, _m);
      }
      this.towers.instanceMatrix.needsUpdate = true;
      this.rotors.instanceMatrix.needsUpdate = true;
      this.tips.instanceMatrix.needsUpdate = true;
    }
    const p = this.game.player.position;
    if (!this.active) {
      this.blip.x = GATE_X; this.blip.z = CZ; this.blip.color = '#7ad8ff'; this.blip.size = 8;
      this.game.frameBlips.push(this.blip);
      if (!this.game.dead && !this.game.player.vehicle) {
        if ((p.x - GATE_X) ** 2 + (p.z - CZ) ** 2 < 64) {
          (this.game as any).interact?.offer({
            id: 'wind-farm-lean-start', x: GATE_X, y: 1, z: CZ, r: 7, priority: 4,
            label: `Lean Service - ${PAY.petty} dollars, 120 s, 5 clean pays ${PAY.job} dollars`,
            act: () => this.startShift(),
          });
          this.setHud(`WIND FARM - Lean Service ${PAY.petty} dollars, 5 clean pays ${PAY.job} dollars - shifts banked ${this.wins}`);
        } else if ((p.x - (CX + 10)) ** 2 + (p.z - (CZ + 9)) ** 2 < 25) {
          (this.game as any).interact?.offer({
            id: 'wind-farm-parts', x: CX + 10, y: 1, z: CZ + 9, r: 5, priority: 3,
            label: `Buy spare parts - ${PAY.petty} dollars`,
            act: () => this.buyParts(),
          });
          this.setHud(`SPARE PARTS - ${PAY.petty} dollars`);
        } else this.setHud('');
      } else this.setHud('');
      return;
    }
    this.timeLeft -= d;
    if (this.timeLeft <= 0) { this.endShift(false, 'Out of time'); return; }
    this.refreshRings();
    let nearestLean = -1, nearestDist = 1e9;
    for (let i = 0; i < 3; i++) {
      const t = this.turbines[i];
      if (!t.leaning) continue;
      const dist = (p.x - (t.x + 4)) ** 2 + (p.z - (t.z + 4)) ** 2;
      if (dist < nearestDist) { nearestDist = dist; nearestLean = i; }
    }
    if (nearestLean >= 0) { this.blip.x = this.turbines[nearestLean].x + 4; this.blip.z = this.turbines[nearestLean].z + 4; this.blip.color = '#ffd23f'; }
    else { this.blip.x = GATE_X; this.blip.z = CZ; this.blip.color = '#7ad8ff'; }
    this.game.frameBlips.push(this.blip);
    if (!this.game.dead && !this.game.player.vehicle) {
      for (let i = 0; i < 3; i++) {
        const t = this.turbines[i];
        if ((p.x - (t.x + 4)) ** 2 + (p.z - (t.z + 4)) ** 2 < 12.25) {
          (this.game as any).interact?.offer({
            id: `wind-farm-service-${i}`, x: t.x + 4, y: 1.3, z: t.z + 4, r: 3.5, priority: 5,
            label: t.serviced ? `Turbine ${i + 1} serviced - wait for the next lean` : t.leaning ? `Service Turbine ${i + 1} - LEANING! ${this.clean}/${CLEAN_GOAL}` : `Service Turbine ${i + 1} - upright, -10 s`,
            act: () => this.service(i),
          });
        }
      }
    }
    const secs = Math.max(0, Math.ceil(this.timeLeft));
    this.setHud(`LEAN ${this.clean}/${CLEAN_GOAL} clean - ${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')} left${nearestLean >= 0 ? ` - Turbine ${nearestLean + 1} leaning` : ' - wait for a lean'}`);
  }

  busy(): boolean { return this.active; }

  debug() {
    return {
      active: this.active, visible: this.group.visible, clean: this.clean, dirty: this.dirty,
      timeLeft: Math.max(0, Math.round(this.timeLeft * 10) / 10), wins: this.wins,
      wind: +this.windSpeed.toFixed(1), leaning: this.turbines.map((t) => t.leaning),
      x: CX, z: CZ,
    };
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    try { this.rings?.dispose(); } catch { /* already gone */ }
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => {
      const m = o as THREE.InstancedMesh | THREE.Mesh;
      if ((m as THREE.InstancedMesh).isInstancedMesh || (m as THREE.Mesh).isMesh) m.geometry.dispose();
    });
    this.glow.dispose();
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).windFarmTurbineShift;
  }
}

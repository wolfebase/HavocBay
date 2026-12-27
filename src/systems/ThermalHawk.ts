// clearing: 48
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge, takeUpTo } from '../core/Wallet';

/**
 * Thermal Hawk - a hawk on the hill ridge. The thermal is a column, not a
 * point: follow the rising column (the ground ring + beam), not the hawk
 * circling it. Climb while it is hot, dive for the rings before it cools.
 * W climbs, S dives, A/D turn. Rings flown hot bank PAY.petty; all 4 pay
 * PAY.job, all 4 with no cold dive pay PAY.score. NEW: Column Ride - a full
 * circle ridden inside the column pays double (80 dollars); a circle ridden
 * outside costs 10 s. On phones, tap the circle offer instead of turning.
 * Open 11:00-17:00, 4 minutes, PAY.petty entry.
 */
const CX = 562, CZ = -1482, NEAR = 300, DURATION = 240, ENTRY = PAY.petty;
const PX = CX + 7, PZ = CZ + 3; // ridge lookout post
const COL_R = 14, HOT = 0.5, COLD = 0.4, CIRCLE_PAY = PAY.petty * 2;
const RINGS = [
  { a: 0.4, h: 18 }, { a: 1.9, h: 30 }, { a: 3.5, h: 42 }, { a: 5.0, h: 54 },
];
const _m = new THREE.Matrix4(), _q = new THREE.Quaternion(), _v = new THREE.Vector3(), _s = new THREE.Vector3(), _c = new THREE.Color(), _p = new THREE.Vector3();
const _e = new THREE.Euler();
const _up = new THREE.Vector3(0, 1, 0);
const clamp = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);

export function thermalHeat(t: number): number {
  const c = ((t % 24) + 24) % 24;
  if (c < 16) return 1;
  if (c < 20) return 1 - ((c - 16) / 4) * 0.85; // cooling: 1 -> 0.15
  return 0.15;
}

export class ThermalHawk implements System {
  static anchor = { x: CX, z: -1482, r: 90 };
  private group = new THREE.Group();
  private glider = new THREE.Group();
  private beam!: InstHandle;
  private groundRing!: InstHandle;
  private rings!: InstBatch;
  private blip: Blip = { x: CX, z: CZ, color: '#ffb02e', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private ownGeos: THREE.BufferGeometry[] = [];
  private lampMat = mats.unique({ color: 0x221100, emissive: 0xffb02e, emissiveIntensity: 1 });
  private hawk = new THREE.Group();
  private wingL!: THREE.Mesh;
  private wingR!: THREE.Mesh;
  private sock = new THREE.Group();
  private sockYaw = 0;
  private disposed = false;
  private active = false;
  private visible = false;
  private gy = 78.1;
  private timeLeft = DURATION;
  private gx = CX - 6; private gy2 = 0; private gz = CZ + 2; private yaw = 0.6; private vy = 0;
  private got: boolean[] = RINGS.map(() => false);
  private hadCold = false; private coldCd = 0; private lastBand = -1; private wins = 0;
  private turnAccum = 0; private inSamples = 0; private inCount = 0;
  private circlesIn = 0; private circlesOut = 0; private circleCd = 0;
  private hawkA = 0;

  constructor(private game: Game) {
    (game as any).thermalHawk = this;
    this.group.name = 'thermal-hawk';
    this.glider.name = 'thermal-hawk-glider';
    this.game.gfx.scene.add(this.group, this.glider);
    try { const y = this.game.city.heightAt(CX, CZ); if (Number.isFinite(y)) this.gy = y; } catch { /* 78.1 fallback */ }
    this.gy2 = this.gy + 0.5;
    this.build();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.stop(false); });
  }

  private ground = (x: number, z: number): number => {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* fallback */ }
    return this.gy;
  };

  private effHeat(): number {
    const h = thermalHeat(this.game.time);
    return (this.game as any).weather?.raining === true ? h * 0.5 : h;
  }

  /** Tint a geometry with one flat colour, transformed, for a merged vertex-colour mesh. */
  private addPart(list: THREE.BufferGeometry[], geo: THREE.BufferGeometry, hex: number, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0, sx = 1, sy = 1, sz = 1) {
    const g = geo.toNonIndexed();
    const n = g.attributes.position.count;
    const col = new Float32Array(n * 3);
    _c.setHex(hex);
    for (let i = 0; i < n; i++) { col[i * 3] = _c.r; col[i * 3 + 1] = _c.g; col[i * 3 + 2] = _c.b; }
    g.setAttribute('color', new THREE.BufferAttribute(col, 3));
    _q.setFromEuler(_e.set(rx, ry, rz));
    _m.compose(_v.set(x, y, z), _q, _s.set(sx, sy, sz));
    g.applyMatrix4(_m);
    list.push(g);
  }

  private merged(list: THREE.BufferGeometry[], mat: THREE.Material, parent: THREE.Object3D): THREE.Mesh | null {
    const geo = mergeGeometries(list, false);
    list.forEach((g) => g.dispose());
    if (!geo) return null;
    this.ownGeos.push(geo);
    const mesh = new THREE.Mesh(geo, mat);
    mesh.castShadow = false; mesh.receiveShadow = true;
    parent.add(mesh);
    return mesh;
  }

  private build() {
    const g = (x: number, z: number) => this.ground(x, z);
    // Exactly 6 PropKit props, all on the ground beside the column.
    props.add(this.group, 'stall', { x: CX - 8, y: g(CX - 8, CZ + 6), z: CZ + 6, rotY: Math.PI, text: 'THERMAL HAWK', color: 0xff8a2a });
    props.add(this.group, 'desk', { x: CX - 4.5, y: g(CX - 4.5, CZ + 8.5), z: CZ + 8.5, rotY: Math.PI - 0.4, text: 'LAUNCH' });
    props.add(this.group, 'neon', { x: CX - 8, y: g(CX - 8, CZ + 6) + 3.1, z: CZ + 4.3, rotY: Math.PI, text: 'THERMAL', color: 0xffa02a });
    props.add(this.group, 'sign', { x: CX + 10, y: g(CX + 10, CZ + 8), z: CZ + 8, rotY: Math.PI, text: 'RIDE THE\nCOLUMN', color: 0x3f8f4a });
    props.add(this.group, 'lamp', { x: CX - 11, y: g(CX - 11, CZ - 4), z: CZ - 4, rotY: 0.3 });
    props.add(this.group, 'floodlight', { x: CX + 11, y: g(CX + 11, CZ - 8), z: CZ - 8, rotY: -0.5 });
    this.buildLookout();
    this.buildHawk();
    this.beam = inst.add('beam', { x: CX, y: this.gy, z: CZ, sx: 9, sy: 68, sz: 9, color: 0xffa02a, owner: this.group });
    this.groundRing = inst.add('ring', { x: CX, y: this.gy + 0.12, z: CZ, scale: 13, color: 0xffa02a, owner: this.group });
    this.rings = inst.batch('hoop', RINGS.length, { owner: this.group, base: new THREE.Matrix4().makeScale(3.4, 3.4, 3.4), color: 0xffd23f });
    this.refreshRings(this.effHeat());
    this.buildGlider();
    this.parkGlider();
  }

  private buildLookout() {
    const py = this.ground(PX, PZ);
    const list: THREE.BufferGeometry[] = [];
    const stone = 0x8d8a80, wood = 0x6b4a2e, darkWood = 0x3b2a1c, gold = 0xd9a441, cream = 0xe8dcc0, green = 0x3f8f4a, brown = 0x7a4a26;
    // Stone foot + four legs + platform + rails + roof.
    this.addPart(list, new THREE.BoxGeometry(3.4, 0.5, 3.4), stone, PX, py + 0.25, PZ);
    for (const [lx, lz] of [[-1.3, -1.3], [1.3, -1.3], [-1.3, 1.3], [1.3, 1.3]] as const)
      this.addPart(list, new THREE.BoxGeometry(0.24, 4.5, 0.24), darkWood, PX + lx, py + 2.7, PZ + lz);
    this.addPart(list, new THREE.BoxGeometry(3.6, 0.24, 3.6), wood, PX, py + 4.8, PZ);
    for (const [rx, rz, ry] of [[0, -1.7, 0], [0, 1.7, 0], [-1.7, 0, Math.PI / 2], [1.7, 0, Math.PI / 2]] as const) {
      this.addPart(list, new THREE.BoxGeometry(3.6, 0.1, 0.1), darkWood, PX + rx, py + 5.6, PZ + rz, 0, ry, 0);
      this.addPart(list, new THREE.BoxGeometry(3.6, 0.45, 0.06), cream, PX + rx, py + 5.25, PZ + rz, 0, ry, 0);
    }
    this.addPart(list, new THREE.BoxGeometry(0.16, 1.5, 0.16), darkWood, PX - 1.6, py + 6.15, PZ - 1.6);
    this.addPart(list, new THREE.BoxGeometry(0.16, 1.5, 0.16), darkWood, PX + 1.6, py + 6.15, PZ - 1.6);
    this.addPart(list, new THREE.BoxGeometry(0.16, 1.5, 0.16), darkWood, PX - 1.6, py + 6.15, PZ + 1.6);
    this.addPart(list, new THREE.BoxGeometry(0.16, 1.5, 0.16), darkWood, PX + 1.6, py + 6.15, PZ + 1.6);
    this.addPart(list, new THREE.ConeGeometry(3.1, 1.5, 4), gold, PX, py + 7.6, PZ, 0, Math.PI / 4, 0);
    this.addPart(list, new THREE.BoxGeometry(0.3, 0.5, 0.3), darkWood, PX, py + 8.5, PZ);
    // Steps down the south face.
    for (let i = 0; i < 4; i++) this.addPart(list, new THREE.BoxGeometry(1.2, 0.24, 0.7), stone, PX, py + 4.2 - i * 1.05, PZ + 2.1 + i * 0.55);
    // Perched hawk on a perch at the platform corner.
    const hx = PX - 1.2, hz = PZ - 1.2, hy = py + 5.05;
    this.addPart(list, new THREE.CylinderGeometry(0.07, 0.09, 0.5, 6), darkWood, hx, hy + 0.25, hz);
    this.addPart(list, new THREE.SphereGeometry(0.34, 10, 8), brown, hx, hy + 0.85, hz, 0, 0, 0, 1, 1.25, 1);
    this.addPart(list, new THREE.SphereGeometry(0.2, 8, 7), brown, hx, hy + 1.15, hz - 0.28);
    this.addPart(list, new THREE.ConeGeometry(0.08, 0.28, 6), 0xd9a441, hx, hy + 1.13, hz - 0.52, Math.PI / 2, 0, 0);
    this.addPart(list, new THREE.BoxGeometry(0.08, 0.5, 0.3), 0x4a3a28, hx, hy + 0.62, hz + 0.35, -0.4, 0, 0);
    this.addPart(list, new THREE.BoxGeometry(0.55, 0.07, 0.34), green, hx - 0.3, hy + 0.88, hz, 0, 0, 0.35);
    this.addPart(list, new THREE.BoxGeometry(0.55, 0.07, 0.34), green, hx + 0.3, hy + 0.88, hz, 0, 0, -0.35);
    // Windsock pole (the sock itself pivots separately).
    this.addPart(list, new THREE.CylinderGeometry(0.06, 0.06, 5.6, 6), darkWood, PX - 2.8, py + 2.8, PZ - 2.2);
    const post = this.merged(list, mats.std({ vertexColors: true, roughness: 0.8 }), this.group);
    if (post) { post.matrixAutoUpdate = false; post.updateMatrix(); }
    // Lamp orb on the roof peak: the one unique emissive material.
    const lamp = new THREE.Mesh(new THREE.SphereGeometry(0.22, 10, 8), this.lampMat);
    lamp.position.set(PX, py + 8.35, PZ);
    this.group.add(lamp);
    this.ownGeos.push(lamp.geometry);
    // Windsock: pole top pivot, cone sock points downwind.
    this.sock.position.set(PX - 2.8, py + 5.6, PZ - 2.2);
    const sockList: THREE.BufferGeometry[] = [];
    this.addPart(sockList, new THREE.ConeGeometry(0.34, 1.3, 8), 0xff6a2a, 0, 0, 0, 0, 0, -Math.PI / 2);
    const sockBody = this.merged(sockList, mats.std({ vertexColors: true, roughness: 0.8 }), this.sock);
    if (sockBody) sockBody.position.x = 0.65;
    this.group.add(this.sock);
  }

  private buildHawk() {
    const mat = mats.std({ vertexColors: true, roughness: 0.8 });
    const body: THREE.BufferGeometry[] = [];
    this.addPart(body, new THREE.SphereGeometry(0.38, 10, 8), 0x7a4a26, 0, 0, 0, 0, 0, 0, 1, 1.1, 1.5);
    this.addPart(body, new THREE.SphereGeometry(0.22, 8, 7), 0x5a3418, 0, 0.16, -0.55);
    this.addPart(body, new THREE.ConeGeometry(0.08, 0.3, 6), 0xd9a441, 0, 0.14, -0.88, Math.PI / 2, 0, 0);
    this.addPart(body, new THREE.BoxGeometry(0.1, 0.05, 0.5), 0x4a3a28, 0, 0.05, 0.65, 0.3, 0, 0);
    this.merged(body, mat, this.hawk);
    const wingGeo = new THREE.BoxGeometry(1.7, 0.06, 0.55);
    const wl: THREE.BufferGeometry[] = []; this.addPart(wl, wingGeo, 0x8a5a30, -0.85, 0, 0);
    const wr: THREE.BufferGeometry[] = []; this.addPart(wr, wingGeo, 0x8a5a30, 0.85, 0, 0);
    this.wingL = this.merged(wl, mat, this.hawk) ?? new THREE.Mesh(wingGeo, mat);
    this.wingR = this.merged(wr, mat, this.hawk) ?? new THREE.Mesh(wingGeo, mat);
    if (!this.wingL.parent) this.hawk.add(this.wingL); // wing offset is baked in its geometry
    if (!this.wingR.parent) this.hawk.add(this.wingR);
    this.group.add(this.hawk);
  }

  private buildGlider() {
    const list: THREE.BufferGeometry[] = [];
    const cloth = 0xf2e6c8, orange = 0xff8a2a, dark = 0x2b2b30;
    this.addPart(list, new THREE.BoxGeometry(7.6, 0.12, 1.7), cloth, 0, 0.35, 0);
    this.addPart(list, new THREE.BoxGeometry(7.9, 0.06, 0.35), orange, 0, 0.35, 0.72);
    this.addPart(list, new THREE.BoxGeometry(7.9, 0.06, 0.35), orange, 0, 0.35, -0.72);
    this.addPart(list, new THREE.BoxGeometry(2.6, 0.1, 1.1), cloth, 0, 0.3, 1.5);
    this.addPart(list, new THREE.BoxGeometry(0.1, 0.7, 1.3), orange, 0, 0.65, -1.9);
    this.addPart(list, new THREE.BoxGeometry(1.8, 0.08, 0.9), cloth, 0, 0.55, -1.9);
    this.addPart(list, new THREE.CylinderGeometry(0.28, 0.16, 3.6, 8), orange, 0, 0.15, -0.3, Math.PI / 2, 0, 0);
    this.addPart(list, new THREE.SphereGeometry(0.34, 10, 8), dark, 0, 0.42, 0.55);
    this.addPart(list, new THREE.BoxGeometry(0.5, 0.5, 0.4), dark, 0, 0.25, 0.15);
    this.addPart(list, new THREE.BoxGeometry(0.7, 0.1, 0.6), dark, 0, -0.25, 0.3);
    this.merged(list, mats.std({ vertexColors: true, roughness: 0.7 }), this.glider);
  }

  private parkGlider() {
    this.gx = CX - 6; this.gz = CZ + 2; this.gy2 = this.gy + 0.5; this.yaw = Math.atan2(CX - this.gx, CZ - this.gz); this.vy = 0;
    this.glider.position.set(this.gx, this.gy2, this.gz);
    this.glider.rotation.set(0, this.yaw, 0);
  }

  private refreshRings(heat: number) {
    const band = heat >= HOT ? 0 : heat >= COLD ? 1 : 2;
    for (let i = 0; i < RINGS.length; i++) {
      const r = RINGS[i], x = CX + Math.sin(r.a) * 11, z = CZ + Math.cos(r.a) * 11;
      _q.setFromAxisAngle(_up, -r.a);
      _m.compose(_v.set(x, this.gy + r.h, z), _q, _s.set(1, 1, 1));
      this.rings.setMatrixAt(i, _m);
      this.rings.setColorAt(i, _c.setHex(this.got[i] ? 0x3cdc5a : band === 0 ? 0xffd23f : band === 1 ? 0xff9a3c : 0x8aa3bd));
    }
    this.lastBand = band;
  }

  private inHours(): boolean { const h = this.game.gfx.timeOfDay; return h >= 11 && h < 17; }

  start() {
    if (this.active || this.disposed) return;
    if (!this.inHours()) { this.game.hud.toast('THERMAL HAWK CLOSED', 'Open 11:00-17:00', 3); return; }
    if (!charge(this.game, ENTRY, 'thermal hawk entry')) { this.game.hud.toast('NOT ENOUGH CASH', `${ENTRY} dollars entry needed`, 3); return; }
    this.active = true; this.timeLeft = DURATION;
    this.got = RINGS.map(() => false); this.hadCold = false; this.coldCd = 0;
    this.turnAccum = 0; this.inSamples = 0; this.inCount = 0; this.circlesIn = 0; this.circlesOut = 0; this.circleCd = 0;
    this.gx = CX - 6; this.gz = CZ + 2; this.gy2 = this.gy + 4; this.yaw = Math.atan2(CX - this.gx, CZ - this.gz); this.vy = 2;
    this.game.player.body.setEnabled(false);
    (this.game as any).flying = { mesh: this.glider, root: this.glider };
    this.game.bus.emit('mission', { kind: 'start', id: 'thermal-hawk', text: 'Ride the thermal - 4 rings before it cools' });
    this.game.hud.toast('THERMAL HAWK', 'W climbs, S dives, A/D turn - climb the hot column, circle it for double', 5);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: _p.set(CX, this.gy + 2, CZ) });
    this.refreshRings(this.effHeat());
  }

  stop(success: boolean) {
    if (!this.active) return;
    this.active = false;
    this.game.player.body.setEnabled(true);
    const p = this.game.player;
    p.body.setTranslation({ x: CX - 8, y: this.gy + 0.9, z: CZ + 6 }, true);
    p.position.set(CX - 8, this.gy + 0.9, CZ + 6); p.velocity.set(0, 0, 0); p.mesh.visible = true;
    if ((this.game as any).flying?.mesh === this.glider) (this.game as any).flying = null;
    this.parkGlider();
    this.setHud('');
    this.game.bus.emit('mission', { kind: success ? 'pass' : 'fail', id: 'thermal-hawk' });
    if (!success) this.game.hud.toast('HAWK DOWN', `Rings ${this.got.filter(Boolean).length}/4 in ${DURATION / 60} minutes`, 3);
  }

  private finish() {
    const pay = this.hadCold ? PAY.job : PAY.score;
    this.wins++;
    this.game.bus.emit('cash', { amount: pay, reason: 'thermal hawk - all 4 rings' });
    this.game.hud.toast(this.hadCold ? 'ALL 4 RINGS!' : 'PERFECT RIDE!', `+${pay} dollars${this.hadCold ? ' - a cold dive cost the clean bonus' : ' - no cold dives'}`, 5);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.7, position: _p.set(CX, this.gy + 20, CZ) });
    this.stop(true);
  }

  /** A completed circle: inside the column pays double, outside costs 10 s. */
  private completeCircle(inside: boolean) {
    this.circleCd = 8;
    if (inside) {
      this.circlesIn++;
      this.game.bus.emit('cash', { amount: CIRCLE_PAY, reason: 'thermal hawk column circle' });
      this.game.hud.toast('COLUMN CIRCLE!', `+${CIRCLE_PAY} dollars - double, you rode the column`, 3);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.6, position: _p.set(this.gx, this.gy2, this.gz) });
    } else {
      this.circlesOut++; this.timeLeft = Math.max(0, this.timeLeft - 10);
      this.game.hud.toast('WIDE CIRCLE!', '-10 seconds - ride inside the column ring', 3);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.6, position: _p.set(this.gx, this.gy2, this.gz) });
    }
  }

  /** Phone tap version of a circle: judged by where the glider is right now. */
  private tapCircle() {
    if (!this.active || this.circleCd > 0 || this.disposed) return;
    const inside = (this.gx - CX) ** 2 + (this.gz - CZ) ** 2 < COL_R * COL_R && this.gy2 > this.gy + 5;
    this.completeCircle(inside);
  }

  fixedUpdate(dt: number) {
    if (!this.active || this.disposed) return;
    const d = Math.min(dt, 0.05);
    this.timeLeft -= d; this.coldCd = Math.max(0, this.coldCd - d); this.circleCd = Math.max(0, this.circleCd - d);
    if (this.timeLeft <= 0) { this.timeLeft = 0; this.stop(false); return; }
    if (this.game.input.pressed('KeyF')) { this.stop(false); return; }
    const heat = this.effHeat();
    const turn = clamp(this.game.input.axis('KeyA', 'KeyD') + this.game.input.axis('ArrowLeft', 'ArrowRight'), -1, 1);
    const turnRate = turn * 1.55 * d;
    this.yaw += turnRate;
    const dx = this.gx - CX, dz = this.gz - CZ;
    const inThermal = dx * dx + dz * dz < COL_R * COL_R;
    // Column Ride: accumulate a full turn, sampling how much of it stayed inside.
    if (turn !== 0) {
      this.turnAccum += turnRate; this.inSamples++;
      if (inThermal && this.gy2 > this.gy + 5) this.inCount++;
      if (Math.abs(this.turnAccum) >= Math.PI * 2) {
        this.completeCircle(this.inSamples > 0 && this.inCount / this.inSamples >= 0.6);
        this.turnAccum = 0; this.inSamples = 0; this.inCount = 0;
      }
    } else if (this.turnAccum !== 0) {
      this.turnAccum *= Math.max(0, 1 - 0.8 * d); // a straight run forgets half a circle
      if (Math.abs(this.turnAccum) < 0.05) { this.turnAccum = 0; this.inSamples = 0; this.inCount = 0; }
    }
    const climb = this.game.input.axis('KeyS', 'KeyW');
    let target = inThermal ? heat * 8 - 4 : -4;
    if (climb > 0) target = 8 + (inThermal ? heat * 8 : 0);
    else if (climb < 0) target = -12;
    this.vy += (target - this.vy) * Math.min(1, 5 * d);
    this.gx += Math.sin(this.yaw) * 17 * d;
    this.gz += Math.cos(this.yaw) * 17 * d;
    this.gy2 += this.vy * d;
    const rr = Math.hypot(dx, dz);
    if (rr > 60) { const k = 60 / rr; this.gx = CX + dx * k; this.gz = CZ + dz * k; }
    if (this.gy2 > this.gy + 80) { this.gy2 = this.gy + 80; this.vy = Math.min(0, this.vy); }
    if (this.gy2 <= this.gy + 1.4) { this.stop(false); return; }
    if (inThermal && this.vy < -7 && heat < COLD && this.coldCd <= 0) {
      this.coldCd = 6; this.hadCold = true;
      takeUpTo(this.game, PAY.petty, 'cold thermal dive');
      this.game.hud.toast('COLD COLUMN!', `-${PAY.petty} dollars - wait for the heat to return`, 3);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.6, position: _p.set(this.gx, this.gy2, this.gz) });
    }
    for (let i = 0; i < RINGS.length; i++) {
      if (this.got[i]) continue;
      const r = RINGS[i], x = CX + Math.sin(r.a) * 11, z = CZ + Math.cos(r.a) * 11;
      const dy = this.gy2 - (this.gy + r.h);
      if (dy * dy + (x - this.gx) ** 2 + (z - this.gz) ** 2 < 18) {
        this.got[i] = true;
        if (heat >= HOT) {
          this.game.bus.emit('cash', { amount: PAY.petty, reason: 'thermal hawk ring' });
          this.game.hud.toast(`RING ${this.got.filter(Boolean).length}/4`, `+${PAY.petty} dollars - flown hot`, 3);
        } else {
          this.hadCold = true;
          this.game.hud.toast('RING IN COLD AIR', 'No bank - the column had cooled', 3);
        }
        (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.6, position: _p.set(x, this.gy + r.h, z) });
        this.refreshRings(heat);
        if (this.got.every(Boolean)) { this.finish(); return; }
      }
    }
  }

  private pinPlayer() {
    const p = this.game.player;
    p.body.setTranslation({ x: this.gx, y: this.gy2, z: this.gz }, false);
    p.position.set(this.gx, this.gy2, this.gz); p.velocity.set(0, 0, 0);
    p.moveSpeed = 0; p.facing = this.yaw; p.mesh.visible = false;
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    if (dx * dx + dz * dz > 500 * 500 && !this.active) { this.visible = false; this.group.visible = false; this.glider.visible = false; this.setHud(''); return; }
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.visible = near || this.active;
    this.group.visible = this.visible;
    this.glider.visible = this.visible;
    if (!this.visible) { this.setHud(''); return; }
    const heat = this.effHeat();
    const band = heat >= HOT ? 0 : heat >= COLD ? 1 : 2;
    if (band !== this.lastBand) {
      this.refreshRings(heat);
      this.beam.setColor(band === 0 ? 0xffa02a : band === 1 ? 0xff7a3c : 0x5a7fa8);
      this.groundRing.setColor(band === 0 ? 0xffa02a : band === 1 ? 0xff7a3c : 0x5a7fa8);
    }
    // The lookout lamp pulses on its one unique emissive material.
    this.lampMat.emissiveIntensity = 1.1 + Math.sin(this.game.time * 3) * 0.7 + (this.active ? 0.4 : 0);
    // The hawk rides the rising column: circles it, faster when hot.
    this.hawkA += dt * (0.55 + heat * 0.45);
    const hy = this.gy + 22 + Math.sin(this.game.time * 0.7) * 3;
    this.hawk.position.set(CX + Math.sin(this.hawkA) * 11, hy, CZ + Math.cos(this.hawkA) * 11);
    this.hawk.rotation.y = this.hawkA + Math.PI;
    const flap = Math.sin(this.game.time * 8) * 0.45;
    this.wingL.rotation.z = flap; this.wingR.rotation.z = -flap;
    // Windsock follows the weather wind, drifting gently when there is none.
    const w = (this.game as any).weather?.wind as THREE.Vector3 | undefined;
    const want = w && Math.hypot(w.x, w.z) > 0.1 ? Math.atan2(w.x, w.z) : Math.sin(this.game.time * 0.4) * 0.6;
    let off = want - this.sockYaw;
    off = Math.atan2(Math.sin(off), Math.cos(off));
    this.sockYaw += off * Math.min(1, 2 * dt);
    this.sock.rotation.y = this.sockYaw;
    if (this.active) {
      this.pinPlayer();
      this.glider.position.set(this.gx, this.gy2, this.gz);
      this.glider.rotation.set(clamp(this.vy * 0.02, -0.25, 0.25), this.yaw, clamp(-this.game.input.axis('KeyA', 'KeyD') * 0.4, -0.4, 0.4));
      this.blip.x = CX; this.blip.z = CZ; this.game.frameBlips.push(this.blip);
      const n = this.got.filter(Boolean).length;
      this.setHud(`THERMAL HAWK ${n}/4 rings - ${Math.ceil(this.timeLeft)}s - ${band === 0 ? 'HOT - circle the column' : band === 1 ? 'cooling - dive now' : 'COLD - hold altitude'}`);
      if (this.circleCd <= 0) {
        (this.game as any).interact?.offer({
          id: 'thermal-hawk-circle', x: CX, y: this.gy + 20, z: CZ, r: 30, priority: 2, vehicleOk: true,
          label: 'Bank a column circle - inside pays double, outside costs 10s',
          act: () => this.tapCircle(),
        });
      }
      return;
    }
    if (!this.inHours()) { this.setHud(''); return; }
    this.glider.rotation.set(Math.sin(this.game.time * 1.1) * 0.03, this.yaw, Math.cos(this.game.time * 1.3) * 0.03);
    this.game.frameBlips.push(this.blip);
    const p = this.game.player;
    if (!p.vehicle && !(this.game as any).flying && !this.game.dead
      && (p.position.x - (CX - 8)) ** 2 + (p.position.z - (CZ + 6)) ** 2 < 36) {
      (this.game as any).interact?.offer({
        id: 'thermal-hawk-start', x: CX - 8, y: this.gy + 1, z: CZ + 6, r: 6, priority: 3,
        label: `Fly Thermal Hawk - ${ENTRY} dollars entry, 4 rings, ${PAY.score} dollars clean`,
        act: () => this.start(),
      });
    }
    this.setHud('');
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  busy(): boolean { return this.active; }

  debug() {
    return { active: this.active, visible: this.group.visible, rings: this.got.filter(Boolean).length, timeLeft: Math.max(0, Math.round(this.timeLeft)), heat: Math.round(this.effHeat() * 100) / 100, hadCold: this.hadCold, wins: this.wins, open: this.inHours(), x: CX, z: CZ, gliderY: Math.round(this.gy2 * 10) / 10, circlesIn: this.circlesIn, circlesOut: this.circlesOut };
  }

  dispose() {
    this.disposed = true;
    if (this.active) this.stop(false);
    this.setHud('');
    this.game.gfx.scene.remove(this.group, this.glider);
    for (const g of this.ownGeos) g.dispose();
    this.beam.remove(); this.groundRing.remove(); this.rings.dispose();
    this.lampMat.dispose();
    this.hud?.remove();
    delete (this.game as any).thermalHawk;
  }
}

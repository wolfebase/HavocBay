/**
 * S118 — The North Ridge Ski Lodge. A 20 x 12 m timber lodge at (1080, -880)
 * on the north ridge, ground sampled from city.heightAt, with a 120 m groomed
 * run from (1080, -820) to (1080, -940), 6 flagged slalom poles, a ski rack,
 * a rope tow and a wood stove. Press E at the rack (10 dollars) to ski the run
 * (W for speed, A/D to steer): thread all 6 poles for 150-350 dollars, double
 * under 40 s, pole hit costs the rental. E at the stove: hot toddy, 8 dollars,
 * +20 HP. E at the rope tow: 5-minute tow shift, hold E 2 s at each of 6
 * skiers, 120-250 dollars. 08:00-19:00; lodge lamps and floodlit run at dusk.
 * Lodge + run one merged mesh, skiers and poles one InstancedMesh each.
 */
import * as THREE from 'three';
import { dressPeople, type Crowd } from '../render/PeopleKit';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { mats } from '../render/Mats';

const LX = 1080, LZ = -880;
const TOP_Z = -820, BOT_Z = -940, RUN_LEN = 120;
const RACK = { x: 1072, z: -889 };
const STOVE = { x: 1074, z: -882 };
const TOW_HUT = { x: 1090, z: -826 };
const OPEN_FROM = 8, OPEN_TO = 19;
const POLE_OFF = [-3.2, 2.8, -2.6, 3.4, -3.0, 2.4];
const SHIRTS = [0xd94f2b, 0x2b6fd9, 0x2fa84f, 0xf2b705, 0xff7a1a, 0x26c6d9, 0xb04fd9, 0xe8e4da];

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count;
  const c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
const flat = (g: THREE.BufferGeometry) => { const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n; };
function part(g: THREE.BufferGeometry, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0, hex = 0xffffff) {
  g.rotateX(rx); g.rotateY(ry); g.rotateZ(rz); g.translate(x, y, z);
  return tint(flat(g), hex);
}

export class SkiLodge implements System {
  private group = new THREE.Group();
  private skiers!: THREE.InstancedMesh;
  private folk: Crowd | null = null; // real people, see docs/COOKBOOK.md R25
  private poles!: THREE.InstancedMesh;
  private lamp!: THREE.PointLight;
  private flood!: THREE.PointLight;
  private hint: HTMLDivElement;
  private hud: HTMLDivElement;
  private lastHint = ''; private lastHud = ''; private hudT = 0;
  private wasVisible = false; private announced = false;
  private stoveCd = 0;
  private riding = false; private rideT = 0; private prog = 0; private lat = 0; private speed = 0;
  private poleIdx = 0; private threaded = 0; private missed = 0;
  private skiProg = new Float32Array(8); private skiPhase = new Float32Array(8);
  private towActive = false; private towIdx = 0; private towHold = 0; private towT = 0;
  private mat = new THREE.Matrix4(); private quat = new THREE.Quaternion();
  private euler = new THREE.Euler(); private pos = new THREE.Vector3(); private scl = new THREE.Vector3();
  private tmp = new THREE.Color();

  constructor(private game: Game) {
    (game as any).skiLodge = this;
    for (let i = 0; i < 8; i++) { this.skiProg[i] = i * 0.13; this.skiPhase[i] = i * 1.31; }
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#dff1ff;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'position:fixed;left:50%;bottom:132px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:20px;font-weight:700;letter-spacing:2px;color:#fff;background:rgba(10,14,26,.72);border:2px solid #9fd8ff;border-radius:10px;padding:8px 16px;pointer-events:none;opacity:0;z-index:30;text-align:center;white-space:pre';
    (document.getElementById('ui') ?? document.body).appendChild(this.hud);
    this.buildKit();
    this.buildPeople();
    this.buildPoles();
    this.lamp = new THREE.PointLight(0xffc87a, 0, 30, 1.6);
    this.lamp.position.set(LX, this.ground(LX, LZ) + 3, LZ);
    this.group.add(this.lamp);
    this.flood = new THREE.PointLight(0xcfe8ff, 0, 60, 1.5);
    this.flood.position.set(LX + 8, this.ground(LX, TOP_Z) + 6, (TOP_Z + BOT_Z) / 2);
    this.group.add(this.flood);
    this.group.visible = false;
    game.gfx.scene.add(this.group);
  }

  debug() {
    return {
      active: this.riding || this.towActive, visible: this.group.visible, skiers: 8,
      riding: this.riding, threaded: this.threaded, poles: 6,
      x: this.riding ? +this.runX().toFixed(1) : 0, z: this.riding ? +this.runZ().toFixed(1) : 0,
      open: this.open(), tow: this.towActive ? this.towIdx : -1,
    };
  }

  private ground(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* flat fallback */ }
    return 0;
  }
  private open(): boolean { const t = this.game.gfx.timeOfDay; return t >= OPEN_FROM && t < OPEN_TO; }
  private runX(): number { return LX + this.lat; }
  private runZ(): number { return TOP_Z - this.prog * RUN_LEN; }

  private buildKit() {
    const parts: THREE.BufferGeometry[] = [];
    const gy = this.ground(LX, LZ), log = 0x7a5230, logD = 0x5a3a22, snow = 0xeef6ff;
    // Groomed run: 12 snow slabs following the ground, blue groom lines at edges.
    for (let i = 0; i < 12; i++) {
      const z0 = TOP_Z - (i / 12) * RUN_LEN, z1 = TOP_Z - ((i + 1) / 12) * RUN_LEN;
      const y0 = this.ground(LX, z0) + 0.12, y1 = this.ground(LX, z1) + 0.12;
      parts.push(part(new THREE.BoxGeometry(12, 0.14, RUN_LEN / 12 + 1), LX, (y0 + y1) / 2, (z0 + z1) / 2, Math.atan2(y1 - y0, RUN_LEN / 12), 0, 0, snow));
      parts.push(part(new THREE.BoxGeometry(0.35, 0.16, RUN_LEN / 12 + 1), LX - 5.6, (y0 + y1) / 2 + 0.02, (z0 + z1) / 2, Math.atan2(y1 - y0, RUN_LEN / 12), 0, 0, 0x9fc8e8));
      parts.push(part(new THREE.BoxGeometry(0.35, 0.16, RUN_LEN / 12 + 1), LX + 5.6, (y0 + y1) / 2 + 0.02, (z0 + z1) / 2, Math.atan2(y1 - y0, RUN_LEN / 12), 0, 0, 0x9fc8e8));
    }
    // Start / finish banners.
    for (const z of [TOP_Z, BOT_Z]) {
      const y = this.ground(LX, z);
      for (const sx of [-6, 6]) parts.push(part(new THREE.CylinderGeometry(0.09, 0.11, 3.4, 6), LX + sx, y + 1.7, z, 0, 0, 0, 0x333845));
      parts.push(part(new THREE.BoxGeometry(12.4, 0.8, 0.18), LX, y + 3.1, z, 0, 0, 0, z === TOP_Z ? 0xffd76a : 0x2fa84f));
    }
    // Lodge floor, walls (north wall split for the door at x 1078-1082), roof.
    parts.push(part(new THREE.BoxGeometry(20, 0.4, 12), LX, gy - 0.2, LZ, 0, 0, 0, 0x6a6f7a));
    parts.push(part(new THREE.BoxGeometry(20, 3.2, 0.35), LX, gy + 1.6, LZ + 6, 0, 0, 0, log));
    parts.push(part(new THREE.BoxGeometry(0.35, 3.2, 12), LX - 10, gy + 1.6, LZ, 0, 0, 0, logD));
    parts.push(part(new THREE.BoxGeometry(0.35, 3.2, 12), LX + 10, gy + 1.6, LZ, 0, 0, 0, logD));
    parts.push(part(new THREE.BoxGeometry(8, 3.2, 0.35), LX - 6, gy + 1.6, LZ - 6, 0, 0, 0, log));
    parts.push(part(new THREE.BoxGeometry(8, 3.2, 0.35), LX + 6, gy + 1.6, LZ - 6, 0, 0, 0, log));
    parts.push(part(new THREE.BoxGeometry(4, 0.9, 0.35), LX, gy + 2.75, LZ - 6, 0, 0, 0, logD));
    parts.push(part(new THREE.BoxGeometry(22, 0.25, 7.4), LX, gy + 3.9, LZ - 3.1, 0.62, 0, 0, 0x8a4a3a));
    parts.push(part(new THREE.BoxGeometry(22, 0.25, 7.4), LX, gy + 3.9, LZ + 3.1, -0.62, 0, 0, 0x8a4a3a));
    parts.push(part(new THREE.BoxGeometry(20.6, 0.2, 12.6), LX, gy + 3.35, LZ, 0, 0, 0, 0x5a3a22));
    // Windows (warm), stone chimney, door leaf, stove, bunks, table, rack skis.
    for (const wx of [LX - 7, LX - 3.5, LX + 3.5, LX + 7]) {
      parts.push(part(new THREE.BoxGeometry(2, 1.4, 0.12), wx, gy + 1.9, LZ - 5.8, 0, 0, 0, 0xffd9a0));
      parts.push(part(new THREE.BoxGeometry(2, 1.4, 0.12), wx, gy + 1.9, LZ + 5.8, 0, 0, 0, 0xffd9a0));
    }
    parts.push(part(new THREE.BoxGeometry(1.2, 4.2, 1.2), LX + 6, gy + 4.4, LZ + 2, 0, 0, 0, 0x8d8d92));
    parts.push(part(new THREE.BoxGeometry(1.5, 0.3, 1.5), LX, gy + 1.15, LZ - 5.82, 0, 0, 0, 0x5a4632));
    parts.push(part(new THREE.BoxGeometry(0.9, 1.1, 0.9), STOVE.x, gy + 0.55, STOVE.z, 0, 0, 0, 0x2b2b30));
    parts.push(part(new THREE.CylinderGeometry(0.12, 0.12, 2.2, 7), STOVE.x, gy + 1.8, STOVE.z, 0, 0, 0, 0x6a6f7a));
    parts.push(part(new THREE.BoxGeometry(1.2, 0.4, 1.2), STOVE.x, gy + 1.3, STOVE.z, 0, 0, 0, 0xff9a3d));
    for (let i = 0; i < 3; i++) {
      parts.push(part(new THREE.BoxGeometry(2, 0.4, 0.9), LX - 8.5, gy + 0.7 + i * 0.9, LZ + 4, 0, 0, 0, 0x3a6a9a));
      parts.push(part(new THREE.BoxGeometry(0.12, 1.2, 0.12), LX - 9.4, gy + 0.6 + i * 0.9, LZ + 4, 0, 0, 0, logD));
    }
    parts.push(part(new THREE.BoxGeometry(2.6, 0.12, 1.4), LX + 3, gy + 1.0, LZ + 3.5, 0, 0, 0, 0x7a5230));
    for (const lx of [LX + 2, LX + 4]) parts.push(part(new THREE.BoxGeometry(0.12, 1.0, 0.12), lx, gy + 0.5, LZ + 3.5, 0, 0, 0, logD));
    // Ski rack outside the door + leaning skis.
    parts.push(part(new THREE.BoxGeometry(2.6, 0.9, 0.6), RACK.x, gy + 0.45, RACK.z, 0, 0, 0, logD));
    for (let i = 0; i < 4; i++) parts.push(part(new THREE.BoxGeometry(0.16, 2.2, 0.08), RACK.x - 1.0 + i * 0.6, gy + 1.4, RACK.z, 0, 0, -0.22, [0xe23b2e, 0x2456d6, 0xf2b705, 0x2fa84f][i]));
    // Rope-tow towers + hut at the top of the run.
    for (const z of [TOP_Z, BOT_Z]) {
      const y = this.ground(LX + 8, z);
      parts.push(part(new THREE.CylinderGeometry(0.14, 0.18, 5.5, 7), LX + 8, y + 2.75, z, 0, 0, 0, 0x333845));
      parts.push(part(new THREE.BoxGeometry(0.7, 0.5, 0.7), LX + 8, y + 5.6, z, 0, 0, 0, 0xffd76a));
    }
    parts.push(part(new THREE.BoxGeometry(3.2, 2.4, 2.6), TOW_HUT.x, this.ground(TOW_HUT.x, TOW_HUT.z) + 1.2, TOW_HUT.z, 0, 0, 0, 0xd8d2c4));
    parts.push(part(new THREE.BoxGeometry(3.8, 0.25, 3.2), TOW_HUT.x, this.ground(TOW_HUT.x, TOW_HUT.z) + 2.6, TOW_HUT.z, 0, 0, 0, 0xc8322a));
    // Floodlight poles along the run.
    for (const z of [TOP_Z - 20, TOP_Z - 60, BOT_Z + 20, BOT_Z + 60]) {
      const y = this.ground(LX - 8, z);
      parts.push(part(new THREE.CylinderGeometry(0.1, 0.13, 7, 6), LX - 8, y + 3.5, z, 0, 0, 0, 0x333845));
      parts.push(part(new THREE.BoxGeometry(0.9, 0.3, 0.3), LX - 8, y + 7.2, z, 0, 0, 0, 0xfff2c0));
    }
    const kit = new THREE.Mesh(mergeGeometries(parts, false)!, mats.std({ vertexColors: true, roughness: 0.85, metalness: 0.15, side: THREE.DoubleSide }));
    kit.name = 'ski-lodge-kit';
    this.group.add(kit);
  }

  private personGeometry(): THREE.BufferGeometry {
    const parts: THREE.BufferGeometry[] = [];
    parts.push(part(new THREE.BoxGeometry(0.44, 0.66, 0.28), 0, 1.08, 0, 0, 0, 0, 0xffffff));
    parts.push(part(new THREE.SphereGeometry(0.16, 10, 8), 0, 1.58, 0, 0, 0, 0, 0xc98f6b));
    parts.push(part(new THREE.BoxGeometry(0.11, 0.52, 0.11), -0.29, 1.08, 0, 0, 0, 0, 0x2b3a55));
    parts.push(part(new THREE.BoxGeometry(0.11, 0.52, 0.11), 0.29, 1.08, 0, 0, 0, 0, 0x2b3a55));
    parts.push(part(new THREE.BoxGeometry(0.12, 0.58, 0.12), -0.14, 0.44, 0, 0, 0, 0, 0x222222));
    parts.push(part(new THREE.BoxGeometry(0.12, 0.58, 0.12), 0.14, 0.44, 0, 0, 0, 0, 0x222222));
    return mergeGeometries(parts, false)!;
  }

  private buildPeople() {
    this.skiers = new THREE.InstancedMesh(this.personGeometry(), mats.std({ vertexColors: true, roughness: 0.85 }), 8);
    this.skiers.name = 'ski-lodge-people';
    this.skiers.frustumCulled = false;
    this.skiers.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    for (let i = 0; i < 8; i++) { this.tmp.setHex(SHIRTS[i]); this.skiers.setColorAt(i, this.tmp); }
    if (this.skiers.instanceColor) this.skiers.instanceColor.needsUpdate = true;
    this.group.add(this.skiers);
    this.folk = dressPeople(this.skiers, 'casual', { trial: true, owner: this.skiers, still: () => true, act: 'stand', look: () => ({ bag: null, skirt: undefined, dress: false }) });
  }

  private buildPoles() {
    const parts: THREE.BufferGeometry[] = [];
    parts.push(part(new THREE.CylinderGeometry(0.06, 0.07, 1.7, 7), 0, 0.85, 0, 0, 0, 0, 0xe8e8ec));
    parts.push(part(new THREE.BoxGeometry(0.9, 0.55, 0.06), 0.45, 1.45, 0, 0, 0, 0, 0xff3333));
    const geo = mergeGeometries(parts, false)!;
    this.poles = new THREE.InstancedMesh(geo, mats.std({ vertexColors: true, roughness: 0.7 }), POLE_OFF.length);
    this.poles.name = 'ski-slalom-poles';
    this.poles.frustumCulled = false;
    for (let i = 0; i < POLE_OFF.length; i++) {
      const z = TOP_Z - ((i + 1) / (POLE_OFF.length + 1)) * RUN_LEN;
      this.euler.set(0, i % 2 ? Math.PI : 0, 0);
      this.quat.setFromEuler(this.euler);
      this.pos.set(LX + POLE_OFF[i], this.ground(LX + POLE_OFF[i], z), z);
      this.scl.set(1, 1, 1);
      this.mat.compose(this.pos, this.quat, this.scl);
      this.poles.setMatrixAt(i, this.mat);
      this.tmp.setHex(i % 2 ? 0x2456d6 : 0xe23b2e);
      this.poles.setColorAt(i, this.tmp);
    }
    this.poles.instanceMatrix.needsUpdate = true;
    if (this.poles.instanceColor) this.poles.instanceColor.needsUpdate = true;
    this.group.add(this.poles);
  }

  private setHint(text: string) {
    if (text === this.lastHint) return;
    this.lastHint = text;
    this.hint.textContent = text;
    this.hint.style.opacity = text ? '1' : '0';
  }
  private setHud(text: string, show: boolean) {
    if (show && text !== this.lastHud) { this.lastHud = text; this.hud.textContent = text; }
    this.hud.style.opacity = show ? '1' : '0';
  }

  private startRide() {
    const g = this.game, p = g.player;
    if (p.cash < 10) { g.bus.emit('toast', { big: 'NEED 10 DOLLARS', small: 'Ski rental costs 10 dollars' }); return; }
    g.bus.emit('cash', { amount: -10, reason: 'Ski rental' });
    this.riding = true; this.rideT = 0; this.prog = 0; this.lat = 0; this.speed = 0;
    this.poleIdx = 0; this.threaded = 0; this.missed = 0;
    p.frozen = true; p.velocity.set(0, 0, 0);
    p.teleport(new THREE.Vector3(LX, this.ground(LX, TOP_Z) + 0.2, TOP_Z - 2));
    p.facing = Math.PI;
    g.bus.emit('toast', { big: 'SKI THE RUN!', small: 'Hold W for speed, A/D to steer, thread all 6 poles. Under 40 s pays double' });
  }

  stop() {
    if (this.riding) this.endRide(0, 'RUN STOPPED', 'Back at the rack');
    if (this.towActive) { this.towActive = false; this.towHold = 0; }
    this.setHint('');
    this.hud.textContent = ''; this.lastHud = ''; this.hud.style.opacity = '0'; this.hudT = 0;
  }

  private endRide(pay: number, big: string, small: string) {
    const g = this.game, p = g.player;
    this.riding = false;
    p.frozen = false; p.velocity.set(0, 0, 0);
    p.teleport(new THREE.Vector3(RACK.x, this.ground(RACK.x, RACK.z) + 0.1, RACK.z));
    p.facing = 0;
    this.hud.style.opacity = '0';
    if (pay > 0) g.bus.emit('cash', { amount: pay, reason: 'Ski run' });
    g.bus.emit('toast', { big, small: small + (pay > 0 ? ` +${pay} dollars` : '') });
  }

  private updateRide(dt: number) {
    const g = this.game, inp = g.input, p = g.player;
    if (p.vehicle || p.health <= 0 || g.dead) { this.endRide(0, 'RUN OVER', 'Back to the lodge'); return; }
    this.rideT += dt;
    if (this.rideT > 600) { this.endRide(0, 'RENTAL EXPIRED', 'Back at the rack'); return; }
    const prevProg = this.prog;
    this.lat = THREE.MathUtils.clamp(this.lat - inp.axis('KeyA', 'KeyD') * 8 * dt, -5.4, 5.4);
    this.speed += ((inp.down('KeyW') ? 16 : 6.5) - this.speed) * Math.min(1, 1.7 * dt);
    this.prog += (this.speed * dt) / RUN_LEN;
    // Slalom gates: evaluate each pole once, when the run passes its station.
    while (this.poleIdx < POLE_OFF.length) {
      const station = (this.poleIdx + 1) / (POLE_OFF.length + 1);
      if (prevProg < station && this.prog >= station) {
        const dx = Math.abs(this.lat - POLE_OFF[this.poleIdx]);
        if (dx < 1.0) { this.endRide(0, 'POLE HIT!', 'Rental lost — back at the rack'); return; }
        if (dx <= 2.6) { this.threaded++; g.bus.emit('toast', { big: `GATE ${this.threaded}/6`, small: 'Clean through — keep it rolling' }); }
        else { this.missed++; g.bus.emit('toast', { big: 'GATE MISSED', small: `${this.threaded}/6 threaded` }); }
        this.poleIdx++;
      } else break;
    }
    const x = this.runX(), z = this.runZ();
    p.teleport(new THREE.Vector3(x, this.ground(x, z) + 0.35, z));
    p.facing = Math.PI;
    if (this.prog >= 1) {
      if (this.threaded < POLE_OFF.length) { this.endRide(0, 'RUN DONE', `${this.threaded}/6 gates threaded — no prize`); return; }
      let pay = Math.round(THREE.MathUtils.clamp(350 - this.rideT * 5, 150, 350));
      if (this.rideT < 40) pay *= 2;
      this.endRide(pay, this.rideT < 40 ? 'SUB-40 RUN!' : 'RUN CLEAN!', `${this.rideT.toFixed(1)} s, all 6 gates`);
      return;
    }
    this.hudT -= dt;
    if (this.hudT <= 0) {
      this.hudT = 0.1;
      this.setHud(`SKI RUN  ${Math.round(this.prog * 100)}%  ·  ${this.speed.toFixed(1)} m/s  ·  ${this.rideT.toFixed(1)} s\nGates ${this.threaded}/${POLE_OFF.length}${this.missed ? ` · missed ${this.missed}` : ''}  ·  Hold W · A/D steer`, true);
    }
  }

  private towTarget(i: number): { x: number; z: number } {
    return { x: LX + 8, z: TOP_Z - 12 - i * 20 };
  }

  private startTow() {
    this.towActive = true; this.towIdx = 0; this.towHold = 0; this.towT = 300;
    this.game.bus.emit('toast', { big: 'TOW SHIFT', small: 'Carry 6 skiers up the tow line — hold E for 2 s at each' });
  }

  private updateTow(dt: number) {
    const g = this.game, p = g.player;
    if (p.vehicle || p.health <= 0 || g.dead) { this.towActive = false; this.hud.style.opacity = '0'; return; }
    this.towT -= dt;
    if (this.towT <= 0) { this.towActive = false; this.hud.style.opacity = '0'; g.bus.emit('toast', { big: 'SHIFT OVER', small: 'Tow shift timed out' }); return; }
    const t = this.towTarget(this.towIdx);
    const d = Math.hypot(p.position.x - t.x, p.position.z - t.z);
    if (d < 3.5 && g.input.down('KeyE')) this.towHold += dt;
    else if (d > 4.5) this.towHold = 0;
    if (this.towHold >= 2) {
      this.towHold = 0; this.towIdx++;
      if (this.towIdx >= 6) {
        this.towActive = false; this.hud.style.opacity = '0';
        const pay = Math.round(120 + Math.max(0, this.towT / 300) * 130);
        g.bus.emit('cash', { amount: pay, reason: 'Rope tow shift' });
        g.bus.emit('toast', { big: 'TOW SHIFT DONE!', small: `All 6 skiers up +${pay} dollars` });
      } else g.bus.emit('toast', { big: `SKIER UP ${this.towIdx}/6`, small: 'Next skier further down the tow line' });
      return;
    }
    this.hudT -= dt;
    if (this.hudT <= 0) {
      this.hudT = 0.1;
      this.setHud(`TOW SHIFT  ${this.towIdx}/6  ·  ${Math.ceil(this.towT)} s left\n${d < 3.5 ? `Hold E — ${this.towHold.toFixed(1)} / 2.0 s` : `Reach the marked skier (${Math.round(d)} m)`}`, true);
    }
  }

  private updatePeople(t: number, dt: number) {
    const tod = this.game.gfx.timeOfDay;
    const onRun = tod >= 9 && tod < 12 || tod >= 17 && tod < 19;
    for (let i = 0; i < 8; i++) {
      let x: number, z: number, yaw: number;
      if (i < 2 || !onRun) {
        // Lodge hands / midday crowd: lounge inside and around the lodge.
        x = LX - 8 + (i % 4) * 4.5 + (i > 5 ? 1.3 : 0);
        z = LZ + (i % 2 ? 3.2 : -3.4);
        yaw = (i === 2 || i === 3 ? Math.PI / 2 : i > 5 ? -Math.PI / 2 : 0) + Math.sin(t * 0.3 + this.skiPhase[i]) * 0.15; // 2 + 6 and 3 + 7 talk to each other
        if (i < 2) { x = LX + 7 + i * 2; z = LZ - 8.5; yaw = Math.PI; }
      } else {
        this.skiProg[i] = (this.skiProg[i] + 0.045 * dt) % 1;
        const lat = Math.sin(t * 0.35 + this.skiPhase[i] * 2) * 3.4;
        x = LX + lat;
        z = TOP_Z - this.skiProg[i] * RUN_LEN;
        yaw = Math.PI + Math.sin(t * 0.5 + this.skiPhase[i]) * 0.15;
      }
      this.folk?.act(i, i > 1 && onRun ? 'ready' : i < 2 || i > 3 && i < 6 ? 'stand' : 'talk');
      this.euler.set(0, yaw, 0);
      this.quat.setFromEuler(this.euler);
      this.pos.set(x, this.ground(x, z), z);
      this.scl.set(1, 1, 1);
      this.mat.compose(this.pos, this.quat, this.scl);
      this.skiers.setMatrixAt(i, this.mat);
    }
    this.skiers.instanceMatrix.needsUpdate = true;
  }

  update(dt: number) {
    if (dt <= 0) return;
    const g = this.game, p = g.player.position;
    const near = Math.hypot(p.x - LX, p.z - LZ) <= 600;
    if (this.wasVisible !== near) { this.wasVisible = near; this.group.visible = near; if (!near) this.setHint(''); }
    if (near && !this.announced) { this.announced = true; g.bus.emit('toast', { big: 'NORTH RIDGE SKI LODGE', small: 'Ski the 120 m run, work the rope tow, hot toddy at the stove' }); }
    this.lamp.intensity = g.gfx.night * 90;
    this.flood.intensity = g.gfx.night * 160;
    if (near && g.frameBlips) {
      g.frameBlips.push({ x: RACK.x, z: RACK.z, color: '#9fd8ff', size: 1.4 }, { x: TOW_HUT.x, z: TOW_HUT.z, color: '#ffd76a', size: 1.2 });
    }
    if (near) this.updatePeople(g.time, dt);
    if (this.riding) { this.updateRide(dt); if (this.riding) return; }
    if (this.towActive) { this.updateTow(dt); return; }
    this.stoveCd = Math.max(0, this.stoveCd - dt);
    if (!near || g.player.vehicle || g.dead) { this.setHint(''); return; }
    const dRack = Math.hypot(p.x - RACK.x, p.z - RACK.z);
    const dStove = Math.hypot(p.x - STOVE.x, p.z - STOVE.z);
    const dTow = Math.hypot(p.x - TOW_HUT.x, p.z - TOW_HUT.z);
    if (dRack < 3.5) {
      this.setHint(this.open() ? 'E — Ski rental (10 dollars, 120 m run)' : 'SKI LODGE CLOSED (08:00-19:00)');
      if (g.input.pressed('KeyE') && this.open()) this.startRide();
    } else if (dStove < 3.5) {
      this.setHint(this.stoveCd > 0 ? `Stove — cooling off (${Math.ceil(this.stoveCd)} s)` : 'E — Hot toddy (8 dollars, +20 HP)');
      if (g.input.pressed('KeyE') && this.stoveCd <= 0) {
        if (g.player.cash >= 8) {
          g.bus.emit('cash', { amount: -8, reason: 'Hot toddy' });
          g.player.health = Math.min(100, g.player.health + 20);
          this.stoveCd = 30;
          g.bus.emit('toast', { big: 'HOT TODDY', small: 'Warm, spiced, +20 HP' });
        } else g.bus.emit('toast', { big: 'NEED 8 DOLLARS', small: 'Hot toddy costs 8 dollars' });
      }
    } else if (dTow < 3.5) {
      this.setHint(this.open() ? 'E — Rope tow shift (5 min, 6 skiers)' : 'TOW OFF (08:00-19:00)');
      if (g.input.pressed('KeyE') && this.open()) this.startTow();
    } else this.setHint('');
  }
}

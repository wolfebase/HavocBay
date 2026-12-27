/**
 * S345 — The Beaver Dam. A living beaver colony in the north marsh
 * (x 935–1045, z -720 to -600, east of the Bayline Ring): 14 beavers in 3 families around 2 stick
 * lodges and a timber dam, plus a ranger and 4 visitors. One InstancedMesh
 * for the beavers, one merged dam/lodge/reed kit, one InstancedMesh for
 * people. Feed a beaver (5 dollars) and it follows for 2 minutes; press E
 * again and it fetches a stick for 10 dollars. A lost kit appears every
 * ~20 real minutes (hold E 3 s to guide it home for 75 dollars). Press E
 * at the dam for a 5-minute dam-crew shift: visit 6 marked sticks in
 * order, hold E 2 s each, for 120–250 dollars. Daytime/dusk only.
 * No per-frame allocations; all work skipped beyond 600 m.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { mats } from '../render/Mats';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { ROADS, sampleCurve } from './RuralLayout';

const N = 14;
const CX = 990, CZ = -660, MAX_DIST = 600;
const START = 6, END = 20;
const FEED_COST = 5, FETCH_PAY = 10, KIT_PAY = 75;
const FOLLOW_SECS = 120, HOLD_SECS = 3, KIT_EVERY = 1200, SHIFT_SECS = 300;
// Colony sits east of the Bayline Ring (RuralLayout ROADS): the dam row runs
// x 954..1026 at z -690, 20.2 m clear of the Ring's paved edge (half 9.5 m)
// and 29.2 m clear of the Quarry Track. Lodges/feed ground clear every road.
const LODGE_A: [number, number] = [955, -672];
const LODGE_B: [number, number] = [1020, -620];
const FEED_GROUND: [number, number] = [985, -650];
const DAM: [number, number] = [990, -690];
const STICK_DROP: [number, number] = [982, -655];
const SHIFT_STICKS: [number, number][] = [
  [962, -690], [974, -691], [986, -689], [998, -691], [1010, -690], [1022, -691],
];
const COATS = [0x8a6242, 0x7a5236, 0x9c7448, 0x6e4c30, 0xa67c52, 0x82603e];

function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count, c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
const flat = (g: THREE.BufferGeometry) => { const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n; };
const P = (g: THREE.BufferGeometry, x: number, y: number, z: number) => { g.translate(x, y, z); return g; };

function beaverGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const body = new THREE.SphereGeometry(1, 12, 9); body.scale(0.34, 0.28, 0.62); parts.push(tint(flat(P(body, 0, 0.3, 0)), 0xffffff));
  const head = new THREE.SphereGeometry(0.24, 10, 8); parts.push(tint(flat(P(head, 0, 0.52, 0.52)), 0xf0d8b8));
  const snout = new THREE.BoxGeometry(0.22, 0.14, 0.2); parts.push(tint(flat(P(snout, 0, 0.46, 0.76)), 0xd8b490));
  const nose = new THREE.BoxGeometry(0.12, 0.07, 0.06); parts.push(tint(flat(P(nose, 0, 0.5, 0.87)), 0x222222));
  for (const s of [-1, 1]) {
    const ear = new THREE.ConeGeometry(0.07, 0.12, 6); parts.push(tint(flat(P(ear, s * 0.15, 0.74, 0.48)), 0x8a6242));
    const eye = new THREE.SphereGeometry(0.035, 6, 5); parts.push(tint(flat(P(eye, s * 0.13, 0.6, 0.68)), 0x141414));
    const leg = new THREE.BoxGeometry(0.12, 0.16, 0.22); parts.push(tint(flat(P(leg, s * 0.2, 0.08, 0.28)), 0x6e4c30));
  }
  const tail = new THREE.BoxGeometry(0.42, 0.05, 0.55); tail.rotateX(0.25); parts.push(tint(flat(P(tail, 0, 0.18, -0.62)), 0x3d2b1c));
  return mergeGeometries(parts, false)!;
}

function personGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const legs = new THREE.BoxGeometry(0.34, 0.75, 0.24); parts.push(tint(flat(P(legs, 0, 0.38, 0)), 0x2c3e50));
  const torso = new THREE.BoxGeometry(0.46, 0.62, 0.28); parts.push(tint(flat(P(torso, 0, 1.06, 0)), 0xffffff));
  const head = new THREE.SphereGeometry(0.16, 9, 7); parts.push(tint(flat(P(head, 0, 1.58, 0)), 0xe8c39a));
  const cap = new THREE.CylinderGeometry(0.17, 0.18, 0.1, 9); parts.push(tint(flat(P(cap, 0, 1.72, 0)), 0xd94f30));
  return mergeGeometries(parts, false)!;
}

export class Beavers implements System {
  static anchor = { x: CX, z: CZ, r: 90 };
  readonly position = new THREE.Vector3(CX, 0, CZ);
  private mesh!: THREE.InstancedMesh;
  private people!: THREE.InstancedMesh;
  private peopleModels: CharacterModel[] = [];
  private kit!: THREE.Mesh;
  private hint: HTMLDivElement;
  private x = new Float32Array(N); private z = new Float32Array(N);
  private yaw = new Float32Array(N); private phase = new Float32Array(N);
  private scale = new Float32Array(N); private family = new Uint8Array(N);
  private state = new Uint8Array(N); // 0 idle, 1 move, 2 slap, 3 gnaw, 4 follow, 5 fetch, 6 lost kit, 7 fetchBack
  private timer = new Float32Array(N); private tx = new Float32Array(N); private tz = new Float32Array(N);
  private px = new Float32Array(5); private pz = new Float32Array(5);
  private pyaw = new Float32Array(5); private ptx = new Float32Array(5); private ptz = new Float32Array(5); private ptimer = new Float32Array(5);
  private fed = -1; private fedUntil = 0; private fedCount = 0; private fetches = 0;
  private kitNext = 90; private kitHold = 0; private kitActive = -1; private kitsSaved = 0;
  private shiftOn = false; private shiftStep = 0; private shiftHold = 0; private shiftT = 0; private shiftPay = 0; private shifts = 0;
  private wasActive = false; private announced = false;
  private mat = new THREE.Matrix4(); private quat = new THREE.Quaternion(); private euler = new THREE.Euler();
  private pos = new THREE.Vector3(); private scl = new THREE.Vector3(); private tmp = new THREE.Color();

  constructor(private game: Game) {
    (game as any).beavers = this;
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffe9c8;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    const rng = mulberry32(345345);
    this.mesh = new THREE.InstancedMesh(beaverGeometry(), mats.std({ vertexColors: true, roughness: 0.85 }), N);
    this.mesh.name = 'beaver-colony'; this.mesh.frustumCulled = false; this.mesh.visible = false;
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    for (let i = 0; i < N; i++) {
      this.family[i] = i < 5 ? 0 : i < 10 ? 1 : 2;
      const h = this.homeOf(i);
      this.x[i] = h[0] + (rng() - 0.5) * 6; this.z[i] = h[1] + (rng() - 0.5) * 6;
      this.yaw[i] = rng() * Math.PI * 2; this.phase[i] = rng() * Math.PI * 2;
      this.scale[i] = i >= 12 ? 0.55 + rng() * 0.1 : 0.9 + rng() * 0.2;
      this.timer[i] = rng() * 3;
      this.tmp.setHex(COATS[Math.floor(rng() * COATS.length)]);
      this.mesh.setColorAt(i, this.tmp);
    }
    if (this.mesh.instanceColor) this.mesh.instanceColor.needsUpdate = true;
    game.gfx.scene.add(this.mesh);
    const pcols = [0xd94f30, 0x2e7d5b, 0x3a6ea5, 0xe0a832, 0x7a4a8a];
    this.people = new THREE.InstancedMesh(personGeometry(), mats.std({ vertexColors: true, roughness: 0.9 }), 5);
    this.people.name = 'beaver-marsh-people'; this.people.frustumCulled = false; this.people.visible = false;
    this.people.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    for (let i = 0; i < 5; i++) {
      this.px[i] = 965 + i * 12; this.pz[i] = -665 + (i % 2) * 8;
      this.ptx[i] = this.px[i]; this.ptz[i] = this.pz[i]; this.ptimer[i] = rng() * 4;
      this.tmp.setHex(pcols[i]); this.people.setColorAt(i, this.tmp);
    }
    if (this.people.instanceColor) this.people.instanceColor.needsUpdate = true;
    this.people.visible = false;
    game.gfx.scene.add(this.people);
    for (let i = 0; i < 5; i++) {
      let seed = (i + 1) * 2654435761;
      const m = new CharacterModel(MODELS[i % 2 ? 'woman' : 'man']);
      const look = randomLook('casual', i % 2 === 1, () => { seed = (seed * 9301 + 49297) % 233280; return seed / 233280; });
      look.top = pcols[i]; look.hat = 'cap'; look.hatColor = pcols[i]; look.jacket = null;
      m.applyLook(look);
      m.object.position.set(this.px[i], this.groundY(this.px[i], this.pz[i]) + 0.02, this.pz[i]);
      m.object.visible = false;
      game.gfx.scene.add(m.object);
      this.peopleModels.push(m);
    }
    this.buildKit();
  }

  private homeOf(i: number): [number, number] {
    if (this.family[i] === 0) return LODGE_A;
    if (this.family[i] === 1) return LODGE_B;
    return FEED_GROUND;
  }
  private groundY(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* flat */ }
    return 0;
  }
  private waterY(x: number, z: number): number | null {
    try { const y = this.game.city.waterLevel(x, z); if (y !== null && Number.isFinite(y)) return y; } catch { /* dry */ }
    return null;
  }
  private surfaceY(x: number, z: number): number {
    const wy = this.waterY(x, z), gy = this.groundY(x, z);
    return wy !== null && wy > gy ? wy + 0.02 : gy + 0.02;
  }
  private buildKit() {
    const parts: THREE.BufferGeometry[] = [];
    const gy = (x: number, z: number) => this.groundY(x, z);
    // Road check from the shared road data (RuralLayout.ROADS, sampled once):
    // true when (x,z) is within the paved half-width + 1.5 m of a road centreline.
    const segs: { x1: number; z1: number; x2: number; z2: number; half: number }[] = [];
    for (const road of ROADS) {
      const pts = sampleCurve(road.pts, 4);
      for (let i = 0; i < pts.length - 1; i++) segs.push({ x1: pts[i][0], z1: pts[i][1], x2: pts[i + 1][0], z2: pts[i + 1][1], half: road.half });
    }
    const onRoad = (x: number, z: number): boolean => {
      for (const s of segs) {
        const dx = s.x2 - s.x1, dz = s.z2 - s.z1, l2 = dx * dx + dz * dz;
        let t = l2 > 0 ? ((x - s.x1) * dx + (z - s.z1) * dz) / l2 : 0;
        t = t < 0 ? 0 : t > 1 ? 1 : t;
        if (Math.hypot(x - (s.x1 + dx * t), z - (s.z1 + dz * t)) < s.half + 1.5) return true;
      }
      return false;
    };
    // Timber dam: logs + mud across the canal line.
    for (let i = 0; i < 13; i++) {
      const x = DAM[0] - 36 + i * 6, y = gy(x, DAM[1]), rot = (i % 3 - 1) * 0.12;
      const log = new THREE.CylinderGeometry(0.22, 0.22, 3.4, 7); log.rotateZ(Math.PI / 2); log.rotateY(rot);
      parts.push(tint(flat(P(log, x, y + 0.45, DAM[1] + (i % 2 ? 0.5 : -0.5))), i % 2 ? 0x8a6242 : 0x6e4c30));
      const mud = new THREE.SphereGeometry(1.1, 8, 6); mud.scale(1.4, 0.4, 0.9);
      parts.push(tint(flat(P(mud, x + 3, y + 0.25, DAM[1])), 0x5a4632));
    }
    // Two stick lodges: dome of sticks + entrance hole + bank.
    for (const [lx, lz] of [LODGE_A, LODGE_B]) {
      const y = gy(lx, lz);
      const bank = new THREE.CylinderGeometry(3.4, 4.2, 1.1, 12); parts.push(tint(flat(P(bank, lx, y + 0.35, lz)), 0x6b5a42));
      const dome = new THREE.SphereGeometry(2.4, 10, 7, 0, Math.PI * 2, 0, Math.PI / 2); dome.scale(1, 0.85, 1);
      parts.push(tint(flat(P(dome, lx, y + 0.8, lz)), 0x8a6242));
      const door = new THREE.CylinderGeometry(0.55, 0.55, 0.9, 9); door.rotateX(Math.PI / 2);
      parts.push(tint(flat(P(door, lx, y + 0.55, lz + 2.3)), 0x1a120c));
      for (let k = 0; k < 6; k++) {
        const a = (k / 6) * Math.PI * 2;
        const stick = new THREE.CylinderGeometry(0.09, 0.09, 3.2, 5);
        stick.rotateZ(Math.PI / 3.2); stick.rotateY(a);
        parts.push(tint(flat(P(stick, lx + Math.cos(a) * 2.1, y + 1.9, lz + Math.sin(a) * 2.1)), 0x9c7448));
      }
    }
    // Feeding log pile, dropped-stick marker, bark crates, reed tufts.
    for (let i = 0; i < 5; i++) {
      const log = new THREE.CylinderGeometry(0.2, 0.2, 2.6, 7); log.rotateZ(Math.PI / 2);
      parts.push(tint(flat(P(log, FEED_GROUND[0] - 2, gy(FEED_GROUND[0], FEED_GROUND[1]) + 0.3 + i * 0.22, FEED_GROUND[1] - 4 + i * 0.5)), 0x8a6242));
    }
    const dropStick = new THREE.CylinderGeometry(0.12, 0.12, 1.4, 6); dropStick.rotateZ(Math.PI / 2);
    parts.push(tint(flat(P(dropStick, STICK_DROP[0], gy(STICK_DROP[0], STICK_DROP[1]) + 0.25, STICK_DROP[1])), 0xd8b490));
    const crate = new THREE.BoxGeometry(1.1, 0.7, 0.8); parts.push(tint(flat(P(crate, 968, gy(968, -664) + 0.35, -664)), 0x9a7a4a));
    const rng = mulberry32(99);
    let placed = 0;
    for (let attempt = 0; attempt < 60 && placed < 26; attempt++) {
      const x = 935 + rng() * 110, z = -715 + rng() * 110;
      // Skip a reed/grass pair whose place (or its tuft offset) is on a road.
      if (onRoad(x, z) || onRoad(x + 0.6, z + 0.4)) continue;
      const reed = new THREE.ConeGeometry(0.35, 1.8 + rng() * 1.2, 6);
      parts.push(tint(flat(P(reed, x, gy(x, z) + 0.8, z)), 0x5a7a3a));
      const grass = new THREE.ConeGeometry(0.5, 0.7, 6);
      parts.push(tint(flat(P(grass, x + 0.6, gy(x, z) + 0.3, z + 0.4)), 0x6b8a44));
      placed++;
    }
    this.kit = new THREE.Mesh(mergeGeometries(parts, false)!, mats.std({ vertexColors: true, roughness: 0.95 }));
    this.kit.name = 'beaver-dam-kit'; this.kit.frustumCulled = false; this.kit.visible = false;
    this.game.gfx.scene.add(this.kit);
  }

  debug() {
    return {
      active: this.wasActive, visible: this.mesh.visible, beavers: N, families: 3,
      fed: this.fed >= 0 && this.game.time < this.fedUntil, fedIndex: this.fed,
      fedCount: this.fedCount, fetches: this.fetches, kit: this.kitActive,
      kitsSaved: this.kitsSaved, shift: this.shiftOn, shiftStep: this.shiftStep,
      tod: +this.game.gfx.timeOfDay.toFixed(2),
    };
  }

  private place(i: number, pitch: number, roll: number, yOff: number) {
    this.euler.set(pitch, this.yaw[i], roll, 'YXZ');
    this.quat.setFromEuler(this.euler);
    this.pos.set(this.x[i], this.surfaceY(this.x[i], this.z[i]) + yOff, this.z[i]);
    this.scl.setScalar(this.scale[i]);
    this.mat.compose(this.pos, this.quat, this.scl);
    this.mesh.setMatrixAt(i, this.mat);
  }
  private steer(i: number, dt: number, speed: number): boolean {
    const dx = this.tx[i] - this.x[i], dz = this.tz[i] - this.z[i], d = Math.hypot(dx, dz);
    if (d < 0.4) return true;
    const step = Math.min(d, speed * dt);
    this.x[i] += (dx / d) * step; this.z[i] += (dz / d) * step;
    const want = Math.atan2(dx, dz);
    this.yaw[i] += Math.atan2(Math.sin(want - this.yaw[i]), Math.cos(want - this.yaw[i])) * Math.min(1, 6 * dt);
    return false;
  }
  private pickTarget(i: number) {
    const r = Math.random();
    if (r < 0.4) { const h = this.homeOf(i); this.tx[i] = h[0] + (Math.random() - 0.5) * 5; this.tz[i] = h[1] + (Math.random() - 0.5) * 5; this.state[i] = 1; }
    else if (r < 0.62) { this.state[i] = 3; this.timer[i] = 0; }
    else if (r < 0.8) { this.state[i] = 2; this.timer[i] = 0; }
    else { this.tx[i] = CX + (Math.random() - 0.5) * 110; this.tz[i] = CZ + (Math.random() - 0.5) * 95; this.state[i] = 1; }
  }
  private spawnKit() {
    const kit = Math.random() < 0.5 ? 12 : 13;
    if (this.state[kit] === 6) return;
    this.x[kit] = CX + (Math.random() - 0.5) * 80; this.z[kit] = CZ + (Math.random() - 0.5) * 70;
    this.tx[kit] = this.x[kit]; this.tz[kit] = this.z[kit];
    this.state[kit] = 6; this.timer[kit] = 0; this.kitActive = kit; this.kitHold = 0;
    this.game.bus.emit('toast', { big: 'LOST KIT!', small: 'A baby beaver is separated - hold E near it to guide it home' });
  }

  update(dt: number) {
    if (dt <= 0) return;
    const g = this.game, p = g.player.position, t = g.time;
    const dist = Math.hypot(p.x - CX, p.z - CZ);
    const show = dist <= MAX_DIST;
    this.mesh.visible = this.kit.visible = show;
    for (const m of this.peopleModels) m.object.visible = show;
    if (!show) { this.wasActive = false; this.hint.style.opacity = '0'; return; }
    this.wasActive = true;
    const day = g.gfx.timeOfDay >= START && g.gfx.timeOfDay < END;
    if (!this.announced) { this.announced = true; g.bus.emit('toast', { big: 'BEAVER DAM', small: 'Press E near a beaver to feed it bark for 5 dollars' }); }
    if (this.fed >= 0 && t >= this.fedUntil) this.fed = -1;
    // Lost-kit schedule (~20 real minutes).
    if (this.kitActive < 0 && day) { this.kitNext -= dt; if (this.kitNext <= 0) { this.kitNext = KIT_EVERY + Math.random() * 120; this.spawnKit(); } }
    if (this.kitActive >= 0) {
      const i = this.kitActive;
      g.frameBlips.push({ x: this.x[i], z: this.z[i], color: '#ffd23e', size: 2 });
      if (!g.player.vehicle && Math.hypot(p.x - this.x[i], p.z - this.z[i]) < 3.5 && g.input.down('KeyE')) {
        this.kitHold += dt;
        if (this.kitHold >= HOLD_SECS) {
          this.kitActive = -1; this.kitHold = 0; this.kitsSaved++;
          const h = this.homeOf(i); this.tx[i] = h[0]; this.tz[i] = h[1]; this.state[i] = 1;
          g.bus.emit('cash', { amount: KIT_PAY, reason: 'guided beaver kit home' });
          g.bus.emit('toast', { big: 'KIT HOME SAFE', small: `+${KIT_PAY} dollars - the family takes it back` });
        }
      } else this.kitHold = Math.max(0, this.kitHold - dt * 2);
    }
    // Dam-crew shift: 6 marked sticks in order, hold E 2 s each.
    if (this.shiftOn) {
      this.shiftT -= dt;
      if (this.shiftT <= 0) { this.shiftOn = false; g.bus.emit('toast', { big: 'SHIFT OVER', small: 'The dam crew packs up - no pay this time' }); }
      else {
        const s = SHIFT_STICKS[this.shiftStep];
        g.frameBlips.push({ x: s[0], z: s[1], color: '#7be495', size: 2 });
        if (!g.player.vehicle && Math.hypot(p.x - s[0], p.z - s[1]) < 2.5 && g.input.down('KeyE')) {
          this.shiftHold += dt;
          if (this.shiftHold >= 2) {
            this.shiftHold = 0; this.shiftStep++;
            if (this.shiftStep >= SHIFT_STICKS.length) {
              this.shiftOn = false; this.shifts++;
              const pay = 120 + Math.floor(Math.random() * 131);
              g.bus.emit('cash', { amount: pay, reason: 'beaver dam crew shift' });
              g.bus.emit('toast', { big: 'DAM SECURED', small: `+${pay} dollars - the colony thanks you` });
            }
          }
        } else this.shiftHold = Math.max(0, this.shiftHold - dt * 2);
      }
    }
    // E interactions.
    let near = -1, nd = 4;
    if (!g.player.vehicle && day) for (let i = 0; i < N; i++) {
      if (i === this.fed || this.state[i] === 6) continue;
      const d = Math.hypot(p.x - this.x[i], p.z - this.z[i]);
      if (d < nd) { nd = d; near = i; }
    }
    let action = '';
    if (this.shiftOn) action = `HOLD E at stick ${this.shiftStep + 1}/6 · ${this.shiftHold.toFixed(1)}/2s`;
    else if (this.kitActive >= 0 && Math.hypot(p.x - this.x[this.kitActive], p.z - this.z[this.kitActive]) < 3.5 && !g.player.vehicle)
      action = `HOLD E — Guide the kit home · ${this.kitHold.toFixed(1)}/${HOLD_SECS}s`;
    else if (this.fed >= 0 && this.state[this.fed] === 4 && Math.hypot(p.x - this.x[this.fed], p.z - this.z[this.fed]) < 5 && !g.player.vehicle)
      action = 'E — Send your beaver to fetch a stick for 10 dollars';
    else if (Math.hypot(p.x - DAM[0], p.z - DAM[1]) < 4 && !g.player.vehicle && day)
      action = 'E — Start a dam-crew shift (5 min)';
    else if (near >= 0) action = `E — Feed the beaver bark · ${FEED_COST} dollars`;
    this.hint.textContent = action; this.hint.style.opacity = action ? '1' : '0';
    if (g.input.pressed('KeyE') && !g.player.vehicle && day) {
      if (this.fed >= 0 && this.state[this.fed] === 4 && Math.hypot(p.x - this.x[this.fed], p.z - this.z[this.fed]) < 5) {
        this.state[this.fed] = 5; this.timer[this.fed] = 0; this.tx[this.fed] = STICK_DROP[0]; this.tz[this.fed] = STICK_DROP[1];
      } else if (near >= 0) {
        if (g.player.cash < FEED_COST) g.bus.emit('toast', { big: 'NO BARK', small: `Feeding a beaver costs ${FEED_COST} dollars` });
        else {
          g.bus.emit('cash', { amount: -FEED_COST, reason: 'beaver bark' });
          this.fed = near; this.fedUntil = t + FOLLOW_SECS; this.fedCount++; this.state[near] = 4; this.timer[near] = 0;
          g.bus.emit('toast', { big: 'FED!', small: 'The beaver settles beside you for 2 minutes — press E again to fetch' });
        }
      } else if (!this.shiftOn && Math.hypot(p.x - DAM[0], p.z - DAM[1]) < 4) {
        this.shiftOn = true; this.shiftStep = 0; this.shiftHold = 0; this.shiftT = SHIFT_SECS;
        this.shiftPay = 120 + Math.floor(Math.random() * 131);
        g.bus.emit('toast', { big: 'DAM CREW', small: 'Visit the 6 marked sticks in order - hold E 2 s at each' });
      }
    }
    // Beavers.
    for (let i = 0; i < N; i++) {
      const st = this.state[i];
      if (st === 4) {
        if (i !== this.fed || t >= this.fedUntil) { this.state[i] = 0; this.timer[i] = 1; this.place(i, 0, 0, 0); continue; }
        this.tx[i] = p.x - Math.sin(g.player.facing) * 3.5; this.tz[i] = p.z - Math.cos(g.player.facing) * 3.5;
        if (Math.hypot(this.tx[i] - this.x[i], this.tz[i] - this.z[i]) > 0.5) this.steer(i, dt, 2.6);
        this.place(i, Math.sin(t * 4 + this.phase[i]) * 0.06, Math.sin(t * 2 + this.phase[i]) * 0.05, 0);
        continue;
      }
      if (st === 5) { // fetch: run to the dropped stick, pause, head back
        if (this.steer(i, dt, 3.4)) { this.timer[i] += dt; this.place(i, 0.15, Math.sin(t * 5 + this.phase[i]) * 0.1, 0); if (this.timer[i] > 0.6) { this.state[i] = 7; this.timer[i] = 0; } }
        else this.place(i, Math.abs(Math.sin(t * 6 + this.phase[i])) * 0.12, 0, 0.04);
        continue;
      }
      if (st === 7) { // fetch back to the player, pay on arrival
        this.tx[i] = p.x; this.tz[i] = p.z;
        if (this.steer(i, dt, 3.4)) {
          this.fetches++; g.bus.emit('cash', { amount: FETCH_PAY, reason: 'beaver stick fetch' });
          g.bus.emit('toast', { big: 'STICK DELIVERED', small: `+${FETCH_PAY} dollars - what a worker` });
          this.state[i] = 4; this.timer[i] = 0; this.place(i, 0, 0, 0);
        } else this.place(i, Math.abs(Math.sin(t * 6 + this.phase[i])) * 0.12, 0, 0.04);
        continue;
      }
      if (st === 6) { // lost kit: stays put, occasional shuffle
        this.timer[i] -= dt;
        if (this.timer[i] <= 0) { this.timer[i] = 2 + Math.random() * 3; this.tx[i] = this.x[i] + (Math.random() - 0.5) * 2; this.tz[i] = this.z[i] + (Math.random() - 0.5) * 2; }
        if (Math.hypot(this.tx[i] - this.x[i], this.tz[i] - this.z[i]) > 0.3) this.steer(i, dt, 0.8);
        this.place(i, Math.sin(t * 3 + this.phase[i]) * 0.12, 0, 0);
        continue;
      }
      if (st === 0) {
        this.timer[i] -= dt;
        if (this.timer[i] <= 0 && day) this.pickTarget(i);
        else if (this.timer[i] <= 0) { this.timer[i] = 5 + Math.random() * 6; }
        this.place(i, Math.sin(t * 1.4 + this.phase[i]) * 0.05, Math.sin(t * 0.8 + this.phase[i]) * 0.06, 0);
        continue;
      }
      if (st === 1) {
        if (this.steer(i, dt, day ? 1.5 : 0.9)) { this.state[i] = 0; this.timer[i] = day ? 2 + Math.random() * 5 : 6 + Math.random() * 6; }
        else this.place(i, Math.abs(Math.sin(t * 5 + this.phase[i])) * 0.1, 0, 0.03);
        continue;
      }
      if (st === 2) { // tail-slap: slap the tail up, head down
        this.timer[i] += dt;
        const k = Math.min(1, this.timer[i] / 1.2);
        this.place(i, 0, Math.sin(Math.PI * k) * 0.25, 0);
        if (k >= 1) { this.state[i] = 0; this.timer[i] = 3 + Math.random() * 4; }
        continue;
      }
      // st === 3: gnawing a stick in place
      this.timer[i] += dt;
      this.place(i, Math.sin(t * 6 + this.phase[i]) * 0.08, 0, 0);
      if (this.timer[i] > 2.5 + (this.phase[i] % 2)) { this.state[i] = 0; this.timer[i] = 2 + Math.random() * 4; }
    }
    this.mesh.instanceMatrix.needsUpdate = true;
    // People: ranger + visitors stroll between lodge, feed ground and dam.
    const spots: [number, number][] = [LODGE_A, LODGE_B, FEED_GROUND, DAM];
    for (let i = 0; i < 5; i++) {
      this.ptimer[i] -= dt;
      if (this.ptimer[i] <= 0) {
        const s = spots[Math.floor(Math.random() * spots.length)];
        this.ptx[i] = s[0] + (Math.random() - 0.5) * 8; this.ptz[i] = s[1] + (Math.random() - 0.5) * 8;
        this.ptimer[i] = 4 + Math.random() * 5;
      }
      const dx = this.ptx[i] - this.px[i], dz = this.ptz[i] - this.pz[i], d = Math.hypot(dx, dz);
      let moving = false;
      if (d > 0.4) {
        const step = Math.min(d, 1.1 * dt);
        this.px[i] += (dx / d) * step; this.pz[i] += (dz / d) * step;
        const want = Math.atan2(dx, dz);
        this.pyaw[i] += Math.atan2(Math.sin(want - this.pyaw[i]), Math.cos(want - this.pyaw[i])) * Math.min(1, 5 * dt);
        moving = true;
      }
      const m = this.peopleModels[i];
      m.object.position.set(this.px[i], this.groundY(this.px[i], this.pz[i]) + 0.02, this.pz[i]);
      m.object.rotation.y = this.pyaw[i];
      const cam = g.gfx.camera.position;
      if ((cam.x - this.px[i]) ** 2 + (cam.z - this.pz[i]) ** 2 < 14400) { m.locomote(moving ? 1.1 : 0); m.update(dt); }
    }
    this.position.set(this.fed >= 0 ? this.x[this.fed] : CX, this.groundY(CX, CZ) + 1, this.fed >= 0 ? this.z[this.fed] : CZ);
  }
}

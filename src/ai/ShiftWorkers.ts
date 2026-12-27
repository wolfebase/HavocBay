/**
 * S485 — Shift workers: the city has a timetable. 24 named workers in 5
 * crews (Rust Docks dockworkers 06:00-14:00, Meridian office cleaners
 * 19:00-05:00, laundromat staff 07:00-15:00, bakery staff 04:00-09:00,
 * tram drivers 05:00-23:00 at the z=-82 stations) walk cached L-shaped
 * sidewalk routes between a home corner and their real venue door, then
 * stop and pace the door front for the shift. One InstancedMesh for the
 * people plus one for their tool props, no per-frame allocation. Press E
 * near a worker on shift to ask about the shift: a projected bubble gives
 * one of 12 original lines, a first greeting offers a 30 dollar tip jar
 * (once per worker per in-game day) and a second greeting pays a
 * 10 dollar favour instead. Workers remember the player for the day.
 * debug() for the on-air test.
 */
import { PLAT_Z, STATION_X } from '../systems/TramLine';
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { dressPeople, type Crowd } from '../render/PeopleKit';

const MAX_DIST = 600;
const TIP = 30;
const FAVOUR = 10;

interface GroupDef {
  label: string; count: number; start: number; end: number; color: number; tool: number;
  doorX: number; doorZ: number; outX: number; outZ: number; homeX: number; homeZ: number;
}
const GROUPS: GroupDef[] = [
  { label: 'dock', count: 6, start: 6, end: 14, color: 0xff8c2a, tool: 0xffd76a, doorX: -369, doorZ: 33, outX: 0, outZ: -1, homeX: -398, homeZ: 11.5 },
  { label: 'cleaner', count: 4, start: 19, end: 5, color: 0x2ec4b6, tool: 0xd8f4f0, doorX: 41, doorZ: 49, outX: 0, outZ: 1, homeX: 41, homeZ: 59.5 },
  { label: 'laundry', count: 6, start: 7, end: 15, color: 0xb07fe8, tool: 0xffffff, doorX: -142, doorZ: 93, outX: 0, outZ: -1, homeX: -142, homeZ: 70.5 },
  { label: 'bakery', count: 4, start: 4, end: 9, color: 0xe8c87a, tool: 0x9a6a34, doorX: 82, doorZ: -213, outX: 0, outZ: -1, homeX: 82, homeZ: -224.5 },
  { label: 'tram', count: 4, start: 5, end: 23, color: 0x39c2ff, tool: 0x223344, doorX: STATION_X[0], doorZ: PLAT_Z, outX: 0, outZ: -1, homeX: STATION_X[0], homeZ: PLAT_Z },
];
const NAMES = ['Mara', 'Theo', 'Priya', 'Gus', 'Lena', 'Omar', 'Rosa', 'Kit', 'Nadia', 'Felix', 'Iris', 'Bruno',
  'Sana', 'Eddie', 'Milo', 'Tara', 'Hugo', 'Bea', 'Ravi', 'Cleo', 'Dante', 'Wren', 'Amos', 'Juno'];
const LINES = [
  'Shift starts sharp. No heroics before coffee.',
  'Same route every day. The city remembers my boots.',
  'I only talk shop when the kettle is on.',
  'Busy hour is the hour I like best.',
  'Rain or shine, the timetable does not care.',
  'Tip jar is honest. So am I, mostly.',
  'I have seen this street change crews three times.',
  'If the bell rings, I am already on my way.',
  'Tools out, head down, home by dark.',
  'The night shift has its own weather.',
  'One more round and I am clocking off clean.',
  'Ask me again after the break - I am counting on it.',
];

interface Worker {
  name: string; group: string; start: number; end: number; offset: number;
  homeX: number; homeZ: number; doorX: number; doorZ: number; outX: number; outZ: number;
  x: number; z: number; yaw: number; phase: number; speed: number;
  state: number; // 0 off, 1 commuting in, 2 on shift, 3 commuting out
  path: { x: number; z: number }[]; pi: number; wait: number;
  toDoor: { x: number; z: number }[]; fromDoor: { x: number; z: number }[];
  greetCount: number; tipped: boolean; favourPaid: boolean; bob: number;
}

function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function paint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex);
  const n = g.getAttribute('position').count;
  const a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
function box(w: number, h: number, d: number, x: number, y: number, z: number, hex: number): THREE.BufferGeometry {
  return paint(new THREE.BoxGeometry(w, h, d).translate(x, y, z), hex);
}
function personGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [
    box(0.42, 0.62, 0.24, 0, 1.05, 0, 0xffffff),
    paint(new THREE.SphereGeometry(0.13, 10, 8).translate(0, 1.55, 0), 0xe8b88a),
    paint(new THREE.SphereGeometry(0.135, 10, 6, 0, Math.PI * 2, 0, 1.4).translate(0, 1.58, 0), 0x3a2a1a),
  ];
  for (const s of [-1, 1]) {
    parts.push(box(0.15, 0.74, 0.17, s * 0.11, 0.37, 0, 0x2a3a55));
    parts.push(box(0.11, 0.55, 0.13, s * 0.29, 1.05, 0, 0xdddddd));
    parts.push(box(0.14, 0.07, 0.26, s * 0.11, 0.035, 0.04, 0x222222));
  }
  return mergeGeometries(parts, false)!;
}
function toolGeometry(): THREE.BufferGeometry {
  // handle + head, held at the side; instance colour = group tool colour
  return mergeGeometries([
    box(0.07, 0.5, 0.07, 0, 0.95, 0, 0xffffff),
    box(0.22, 0.12, 0.12, 0, 1.22, 0, 0x666666),
  ], false)!;
}

export class ShiftWorkers implements System {
  private folk: Crowd | null = null; // real people (PeopleKit) in place of the boxes
  private mesh!: THREE.InstancedMesh;
  private tools!: THREE.InstancedMesh;
  private workers: Worker[] = [];
  private bubble: HTMLDivElement;
  private bubbleT = 0;
  private prevTod = -1;
  private acts: Array<() => void> = [];
  private _m = new THREE.Matrix4();
  private _q = new THREE.Quaternion();
  private _e = new THREE.Euler();
  private _p = new THREE.Vector3();
  private _s = new THREE.Vector3();
  private _c = new THREE.Color();
  private _v = new THREE.Vector3();

  constructor(private game: Game) {
    (game as any).shiftWorkers = this;
    this.bubble = document.createElement('div');
    this.bubble.style.cssText = 'position:fixed;left:0;top:0;transform:translate(-50%,-100%);background:rgba(255,250,230,.96);' +
      'border:1.5px solid #b8860b;border-radius:12px;padding:5px 11px;font-family:Rajdhani,sans-serif;font-size:17px;font-weight:700;' +
      'color:#2a1f08;pointer-events:none;opacity:0;z-index:31;max-width:340px;text-align:center;box-shadow:0 4px 14px rgba(0,0,0,.35)';
    (document.getElementById('ui') ?? document.body).appendChild(this.bubble);

    const rng = mulberry32(485485);
    let idx = 0;
    for (const g of GROUPS) {
      for (let k = 0; k < g.count; k++, idx++) {
        const doorX = g.label === 'tram' ? STATION_X[k] : g.doorX;
        const homeX = g.label === 'tram' ? doorX + (doorX > Math.round(doorX / 82) * 82 ? 9 : -9) /* away from the side street */ : g.homeX + (k - (g.count - 1) / 2) * 7 + (rng() - 0.5) * 2;
        const homeZ = g.label === 'tram' ? g.homeZ : g.homeZ + (k % 2 ? 1.2 : -1.2);
        const toDoor = homeX === doorX ? [{ x: doorX, z: homeZ }] : [{ x: doorX, z: homeZ }, { x: doorX, z: g.doorZ }];
        const w: Worker = {
          name: NAMES[idx], group: g.label, start: g.start, end: g.end, offset: rng() * 0.3,
          homeX, homeZ, doorX, doorZ: g.doorZ, outX: g.outX, outZ: g.outZ,
          x: homeX, z: homeZ, yaw: Math.atan2(g.outX, g.outZ), phase: rng() * 6.28,
          speed: 1.25 + rng() * 0.35, state: 0, path: toDoor, pi: 0, wait: rng() * 4,
          toDoor, fromDoor: [...toDoor].reverse(), greetCount: 0, tipped: false, favourPaid: false, bob: rng() * 6.28,
        };
        this.workers.push(w);
        this.acts.push(() => this.greet(w));
      }
    }
    const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.85, metalness: 0.02 });
    this.mesh = new THREE.InstancedMesh(personGeometry(), mat, this.workers.length);
    this.mesh.name = 'shift-workers'; this.mesh.frustumCulled = false; this.mesh.visible = false;
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.tools = new THREE.InstancedMesh(toolGeometry(), new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.6, metalness: 0.3 }), this.workers.length);
    this.tools.name = 'shift-worker-tools'; this.tools.frustumCulled = false; this.tools.visible = false;
    this.tools.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    let wi = 0;
    for (const g of GROUPS) for (let k = 0; k < g.count; k++, wi++) {
      this.mesh.setColorAt(wi, this._c.setHex(g.color));
      this.tools.setColorAt(wi, this._c.setHex(g.tool));
      this.write(wi, false);
    }
    if (this.mesh.instanceColor) this.mesh.instanceColor.needsUpdate = true;
    if (this.tools.instanceColor) this.tools.instanceColor.needsUpdate = true;
    game.gfx.scene.add(this.mesh, this.tools);
    this.folk = dressPeople(this.mesh, 'worker', { owner: this.mesh, look: (i) => { let k = i; for (const g of GROUPS) { if (k < g.count) return { top: g.color }; k -= g.count; } return {}; } });
  }

  private inWindow(w: Worker, tod: number): boolean {
    const s = w.start + w.offset;
    const e = w.end + w.offset;
    // Wrapped shifts (e.g. cleaners 19:00-05:00): [s, 24) union [0, e).
    if (w.end <= w.start) return tod >= s || tod < e;
    return tod >= s && tod < e;
  }
  private yAt(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* flat fallback */ }
    return 0.18;
  }
  private step(w: Worker, dt: number, speed: number): boolean {
    if (w.pi >= w.path.length) return true;
    const t = w.path[w.pi];
    const dx = t.x - w.x, dz = t.z - w.z, d = Math.hypot(dx, dz);
    if (d < 0.8) { w.pi++; return w.pi >= w.path.length; }
    w.yaw = Math.atan2(dx, dz);
    const s = Math.min(d, speed * dt);
    w.x += (dx / d) * s; w.z += (dz / d) * s; w.bob += dt * 9;
    return false;
  }
  private greet(w: Worker) {
    this.bubbleOwner = this.workers.indexOf(w);
    const first = w.greetCount === 0;
    const second = w.greetCount === 1;
    w.greetCount++;
    const line = LINES[(NAMES.indexOf(w.name) * 3 + w.greetCount) % LINES.length];
    this.bubble.textContent = `${w.name}: ${line}`;
    this.bubbleT = 3.5;
    if (first && !w.tipped) {
      if (this.game.player.cash >= TIP) {
        w.tipped = true;
        this.game.bus.emit('cash', { amount: -TIP, reason: `${w.name} tip jar` });
        this.game.bus.emit('toast', { big: 'TIP JAR', small: `${w.name} (${w.group}) thanks you - 30 dollars in the jar` });
      } else {
        this.game.bus.emit('toast', { big: 'TIP JAR', small: `${w.name} would take 30 dollars - you are short` });
      }
    } else if (second && !w.favourPaid) {
      w.favourPaid = true;
      this.game.bus.emit('cash', { amount: FAVOUR, reason: `${w.name} favour` });
      this.game.bus.emit('toast', { big: 'A FAVOUR BACK', small: `${w.name} slips you 10 dollars` });
    }
  }
  private write(i: number, show: boolean) {
    const w = this.workers[i];
    if (!show) {
      this._s.set(0, 0, 0); this._p.set(0, -10, 0); this._q.identity();
      this._m.compose(this._p, this._q, this._s);
      this.mesh.setMatrixAt(i, this._m); this.tools.setMatrixAt(i, this._m);
      return;
    }
    const moving = w.state === 1 || w.state === 3 || (w.state === 2 && w.wait <= 0 && Math.hypot(w.path[0].x - w.x, w.path[0].z - w.z) > 0.4);
    const bobY = moving ? Math.abs(Math.sin(w.bob)) * 0.045 : Math.sin(this.game.time * 1.6 + w.phase) * 0.015;
    const pitch = moving ? Math.abs(Math.sin(w.bob)) * 0.05 : 0;
    this._e.set(pitch, w.yaw, 0, 'YXZ'); this._q.setFromEuler(this._e);
    this._p.set(w.x, this.yAt(w.x, w.z) + bobY, w.z); this._s.set(1, 1, 1);
    this._m.compose(this._p, this._q, this._s);
    this.mesh.setMatrixAt(i, this._m);
    // tool held on the worker's right side
    const rx = Math.cos(w.yaw) * 0.36, rz = -Math.sin(w.yaw) * 0.36;
    this._e.set(0, w.yaw, 0); this._q.setFromEuler(this._e);
    this._p.set(w.x + rx, this.yAt(w.x, w.z) + bobY, w.z + rz);
    this._m.compose(this._p, this._q, this._s);
    this.tools.setMatrixAt(i, this._m);
  }
  update(dt: number) {
    if (dt <= 0) return;
    const tod = this.game.gfx.timeOfDay;
    if (this.prevTod >= 20 && tod < 4) {
      for (const w of this.workers) { w.greetCount = 0; w.tipped = false; w.favourPaid = false; }
    }
    this.prevTod = tod;
    const p = this.game.player.position;
    let anyNear = false;
    for (let i = 0; i < this.workers.length; i++) {
      const w = this.workers[i];
      const inWin = this.inWindow(w, tod);
      if (w.state === 0 && inWin) { w.state = 1; w.path = w.toDoor; w.pi = 0; }
      else if (w.state !== 3 && !inWin && w.state !== 0) { w.state = 3; w.path = w.fromDoor; w.pi = 0; }
      if (w.state !== 0 && Math.hypot(w.x - p.x, w.z - p.z) <= MAX_DIST) anyNear = true;
    }
    this.mesh.visible = this.tools.visible = anyNear;
    if (!anyNear) { if (this.bubbleT > 0) { this.bubbleT = 0; this.bubble.style.opacity = '0'; } return; }
    let nearIdx = -1, nearD = 3.5;
    for (let i = 0; i < this.workers.length; i++) {
      const w = this.workers[i];
      if (w.state === 0) { this.write(i, false); continue; }
      if (Math.hypot(w.x - p.x, w.z - p.z) > MAX_DIST) { this.write(i, false); continue; }
      if (w.state === 1 || w.state === 3) {
        if (this.step(w, dt, w.speed)) { w.state = w.state === 1 ? 2 : 0; w.wait = 2 + (i % 4); }
      } else { // on shift: pace the door front, then idle facing the venue
        w.wait -= dt;
        if (w.wait <= 0) {
          w.path = [{ x: w.doorX + w.outX * 1.6 + Math.sin(w.phase * 7 + this.game.time * 0.05) * 1.8, z: w.doorZ + w.outZ * 1.6 }];
          w.pi = 0; w.wait = 4 + (i % 5) * 1.5;
        }
        if (w.pi < w.path.length) {
          if (!this.step(w, dt, 0.8) && w.pi < w.path.length) { /* pacing */ }
          else if (w.pi >= w.path.length) w.yaw = Math.atan2(-w.outX, -w.outZ);
        }
      }
      const d = Math.hypot(w.x - p.x, w.z - p.z);
      if (d < nearD && !this.game.player.vehicle) { nearD = d; nearIdx = i; }
      this.write(i, true);
    }
    this.mesh.instanceMatrix.needsUpdate = true;
    this.tools.instanceMatrix.needsUpdate = true;
    if (nearIdx >= 0) {
      const w = this.workers[nearIdx];
      const inter = (this.game as any).interact;
      if (inter && typeof inter.offer === 'function') {
        inter.offer({
          id: 'shift-worker-' + nearIdx, x: w.x, y: this.yAt(w.x, w.z) + 1, z: w.z, r: 3.5, priority: 3,
          label: w.tipped ? `Ask ${w.name} about the shift` : `Ask ${w.name} about the shift - tip 30 dollars`,
          act: this.acts[nearIdx],
        });
      }
    }
    if (this.bubbleT > 0) {
      this.bubbleT -= dt;
      const w = this.workers[this.bubbleOwner];
      if (w && this.bubbleT > 0) {
        this._v.set(w.x, this.yAt(w.x, w.z) + 2.3, w.z).project(this.game.gfx.camera);
        if (this._v.z < 1) {
          this.bubble.style.left = ((this._v.x * 0.5 + 0.5) * window.innerWidth) + 'px';
          this.bubble.style.top = ((-this._v.y * 0.5 + 0.5) * window.innerHeight) + 'px';
          this.bubble.style.opacity = '1';
        } else this.bubble.style.opacity = '0';
      } else this.bubble.style.opacity = '0';
    }
  }
  private bubbleOwner = 0;
  debug() {
    const p = this.game.player.position;
    let visible = 0, onShift = 0, active = 0;
    for (const w of this.workers) {
      if (w.state !== 0) active++;
      if (w.state === 2) onShift++;
      if (w.state !== 0 && Math.hypot(w.x - p.x, w.z - p.z) <= MAX_DIST) visible++;
    }
    return { active: active > 0, visible: visible > 0, workers: visible, onShift, hour: +this.game.gfx.timeOfDay.toFixed(2) };
  }
}

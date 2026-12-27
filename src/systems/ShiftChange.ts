/**
 * S167 — Shift-change crowds. Six departure waves (office 17:30, school 07:30,
 * hospital 18:30, post depot 12:00, fish market 17:30, gelateria 12:00) stream
 * 20 instanced workers out of real interior doors (interiorSpots(), with
 * coordinate fallbacks for the office / hospital) in 3 staggered groups, walk
 * them to the nearest bus / tram queue point, hold them 20 s with phones and
 * luggage, then thin them out as they board. Rain raises umbrellas, dusk
 * raises hi-vis vests. Press E at a marked crossing during a wave to direct
 * traffic for 3 minutes: 6 safe crossings pays out. Greetings only when the
 * player is wanted-free. Director ticks at 1 Hz; 60-slot pool, 3 draws.
 */
import { PLAT_Z, STATION_X } from './TramLine';
import * as THREE from 'three';
import { mats } from '../render/Mats';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { interiorSpots } from '../world/Interiors';
import { Assets } from '../render/Assets';
import { dressPeople, type Crowd } from '../render/PeopleKit';

const PITCH = 82;
const POOL = 60;
const PER_WAVE = 20;
const WAIT_S = 20;
const SHIFT_LEN = 180;
const NEED = 6;

interface Source {
  key: string; label: string; time: number; shirt: number;
  x: number; z: number; nx: number; nz: number; greet: string; groupCount: number;
}
interface Worker {
  on: boolean; group: number; x: number; z: number; yaw: number; phase: number;
  state: 'idle' | 'exit' | 'walk' | 'wait' | 'board';
  path: { x: number; z: number }[]; pi: number; waitT: number; boardT: number; bob: number;
}
const SOURCES: Source[] = [
  { key: 'office', label: 'OFFICE', time: 17.5, shirt: 0x3a6ab0, x: 41, z: 41, nx: 0, nz: 1, greet: 'Clocking out! See you tomorrow.', groupCount: 0 },
  { key: 'school', label: 'SCHOOL', time: 7.5, shirt: 0x7a4a9a, x: -41, z: 123, nx: 0, nz: -1, greet: 'Home time! Mind the crossing.', groupCount: 0 },
  { key: 'hospital', label: 'HOSPITAL', time: 18.5, shirt: 0xd8e8e8, x: -101, z: 145, nx: 0, nz: -1, greet: 'End of a long shift. Take care.', groupCount: 0 },
  { key: 'postdepot', label: 'POST DEPOT', time: 12.0, shirt: 0x2f8a3a, x: 41, z: -123, nx: 0, nz: -1, greet: 'Parcels out, home time!', groupCount: 0 },
  { key: 'fishmarket', label: 'FISH MARKET', time: 17.5, shirt: 0xc86a2a, x: -287, z: 33, nx: 0, nz: -1, greet: 'Fresh catch, then home!', groupCount: 0 },
  { key: 'gelateria', label: 'GELATERIA', time: 12.0, shirt: 0xff9ac8, x: 123, z: 197, nx: 0, nz: -1, greet: 'One last scoop, then off!', groupCount: 0 },
];
const CROSSINGS = [
  { x: 0, z: 0, axis: 'x' }, { x: 82, z: -82, axis: 'z' },
  { x: -82, z: 82, axis: 'x' }, { x: 164, z: 0, axis: 'z' },
];
const GREETS = ['Rush hour again!', 'Mind the kerb!', 'Home sweet home.', 'Good evening!'];

function paint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex);
  const n = g.attributes.position.count;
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
function umbrellaGeometry(): THREE.BufferGeometry {
  const canopy = paint(new THREE.ConeGeometry(0.62, 0.32, 10).translate(0, 2.12, 0), 0xffffff);
  const shaft = box(0.04, 0.85, 0.04, 0.12, 1.65, 0, 0x333333);
  return mergeGeometries([canopy, shaft], false)!;
}
function mulberry(seed: number) {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export class ShiftChange implements System {
  private folk: Crowd | null = null; // real people (PeopleKit) in place of the boxes
  private mesh: THREE.InstancedMesh;
  private umb: THREE.InstancedMesh;
  private vests: THREE.InstancedMesh;
  private bags: THREE.InstancedMesh;
  private workers: Worker[] = [];
  private hint: HTMLDivElement;
  private prevTod = -1;
  private tickAcc = 1;
  private fired = new Set<string>();
  private wave: Source | null = null;
  private pendingSrc: Source | null = null;
  private waveLeft = 0;
  private nextIdx = 0;
  private greetT = 0;
  private umbrellaLoaded = false;
  private signGroup = new THREE.Group();
  private shift: { crossing: number; left: number; crossings: number; facing: number; gate: number; awayT: number } | null = null;
  private _m = new THREE.Matrix4();
  private _q = new THREE.Quaternion();
  private _e = new THREE.Euler();
  private _p = new THREE.Vector3();
  private _s = new THREE.Vector3(1, 1, 1);
  private _c = new THREE.Color();
  private _rng = mulberry(167167);

  constructor(private game: Game) {
    (game as any).shiftChange = this;
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffe9c8;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center;white-space:pre-line';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    const mat = mats.std({vertexColors: true, roughness: 0.85 });
    this.mesh = new THREE.InstancedMesh(personGeometry(), mat, POOL);
    this.mesh.name = 'shift-change-people'; this.mesh.frustumCulled = false;
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.mesh.castShadow = true;
    this.umb = new THREE.InstancedMesh(umbrellaGeometry(), mats.std({vertexColors: true, roughness: 0.6, side: THREE.DoubleSide }), POOL);
    this.umb.name = 'shift-change-umbrellas'; this.umb.frustumCulled = false;
    this.umb.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.vests = new THREE.InstancedMesh(box(0.46, 0.5, 0.28, 0, 1.08, 0, 0xd8ff3a), mats.std({vertexColors: true, roughness: 0.7 }), POOL);
    this.vests.name = 'shift-change-vests'; this.vests.frustumCulled = false;
    this.vests.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.bags = new THREE.InstancedMesh(box(0.4, 0.3, 0.18, 0, 0.28, 0, 0x8a5a2a), mats.std({vertexColors: true, roughness: 0.8 }), POOL);
    this.bags.name = 'shift-change-luggage'; this.bags.frustumCulled = false;
    this.bags.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    for (let i = 0; i < POOL; i++) {
      this.workers.push({ on: false, group: 0, x: 0, z: 0, yaw: 0, phase: this._rng() * 6.28, state: 'idle', path: [], pi: 0, waitT: 0, boardT: 0, bob: 0 });
      this._s.set(0, 0, 0); this._m.compose(this._p.set(0, -10, 0), this._q.identity(), this._s);
      this.mesh.setMatrixAt(i, this._m); this.umb.setMatrixAt(i, this._m); this.vests.setMatrixAt(i, this._m); this.bags.setMatrixAt(i, this._m);
      this.mesh.setColorAt(i, this._c.setHex(0x888888));
    }
    this.buildSigns();
    this.game.gfx.scene.add(this.mesh, this.umb, this.vests, this.bags, this.signGroup);
    this.folk = dressPeople(this.mesh, 'worker', { owner: this.mesh, also: [this.vests] });
    this.resolveSources();
    // CC0 umbrella GLB (procedural fallback above if it fails / is missing).
    Assets.clone('assets/models/shiftchange/umbrella.glb').then(() => { this.umbrellaLoaded = true; }).catch(() => { /* procedural umbrellas */ });
  }

  private resolveSources() {
    try {
      for (const s of interiorSpots()) {
        const src = SOURCES.find((d) => d.key === s.id || d.key === s.id.replace('-', ''));
        if (src && s.door[2] !== 0) {
          src.x = s.door[0]; src.z = s.door[2];
          src.nx = s.doorOut[0]; src.nz = s.doorOut[1];
          if (src.nx === 0 && src.nz === 0) { src.nx = 0; src.nz = -1; }
        }
      }
    } catch { /* fallbacks stand */ }
  }

  private buildSigns() {
    const parts: THREE.BufferGeometry[] = [];
    for (const c of CROSSINGS) {
      parts.push(box(0.12, 2.4, 0.12, c.x + 11.5, 1.2, c.z + 11.5, 0x4a4a52));
      parts.push(box(1.1, 0.7, 0.08, c.x + 11.5, 2.55, c.z + 11.5, 0xffc93c));
      parts.push(box(0.9, 0.14, 0.02, c.x + 11.5, 2.62, c.z + 11.44, 0x222222));
      parts.push(box(0.9, 0.14, 0.02, c.x + 11.5, 2.4, c.z + 11.44, 0x222222));
      const beacon = paint(new THREE.SphereGeometry(0.12, 8, 6).translate(c.x + 11.5, 2.95, c.z + 11.5), 0xff8030);
      parts.push(beacon);
    }
    const m = new THREE.Mesh(mergeGeometries(parts, false)!, mats.std({vertexColors: true, roughness: 0.7, emissive: 0x201000 }));
    m.name = 'shift-change-crossing-signs'; m.castShadow = true;
    this.signGroup.add(m);
  }

  private yAt(x: number, z: number) { try { return this.game.city.heightAt(x, z) + 0.18; } catch { return 0.18; } }

  /** Nearest bus / tram queue point: tram platforms, else a sidewalk corner by the nearest crossing. */
  private queuePoint(x: number, z: number): { x: number; z: number } {
    let best = { x: x + 11, z: z + 11 }; let bd = 1e9;
    for (const tx of STATION_X) {
      const d = Math.hypot(tx - x, PLAT_Z - z);
      if (d < bd) { bd = d; best = { x: tx + 3, z: PLAT_Z }; }
    }
    const cx = Math.round(x / PITCH) * PITCH, cz = Math.round(z / PITCH) * PITCH;
    for (const ox of [-11, 11]) for (const oz of [-11, 11]) {
      const d = Math.hypot(cx + ox - x, cz + oz - z);
      if (d < bd) { bd = d; best = { x: cx + ox, z: cz + oz }; }
    }
    return best;
  }

  private route(w: Worker, tx: number, tz: number) {
    const rx = Math.round(w.x / PITCH) * PITCH + 11 * (w.x > Math.round(w.x / PITCH) * PITCH ? 1 : -1);
    const pts: { x: number; z: number }[] = [];
    if (Math.abs(rx - w.x) > 2) pts.push({ x: rx, z: w.z });
    if (Math.abs(tz - w.z) > 2) pts.push({ x: rx, z: tz });
    pts.push({ x: tx, z: tz });
    w.path = pts; w.pi = 0;
  }

  /** Start a wave for a source (cheat-callable). 20 workers in 3 staggered groups. */
  startWave(key?: string) {
    const src = SOURCES.find((s) => s.key === key) ?? SOURCES[Math.floor(Math.random() * SOURCES.length)];
    const p = this.game.player.position;
    if (Math.hypot(p.x - src.x, p.z - src.z) > 600) return false;
    src.groupCount = 1; this.wave = src; this.waveLeft = 300;
    this.game.bus.emit('toast', { big: `SHIFT CHANGE — ${src.label}`, small: 'Workers streaming to the bus stops' });
    this.spawnGroup(src, 0);
    return true;
  }

  private spawnGroup(src: Source, group: number) {
    const sizes = [7, 7, 6];
    for (let n = 0; n < sizes[group]; n++) {
      const w = this.workers[this.nextIdx]; this.nextIdx = (this.nextIdx + 1) % POOL;
      const side = (n % 2 === 0 ? -1 : 1) * (1 + (n % 3) * 0.8);
      w.on = true; w.group = group; w.state = 'exit';
      w.x = src.x + src.nx * 1.2; w.z = src.z + src.nz * 1.2;
      w.yaw = Math.atan2(src.nx, src.nz); w.bob = 0;
      const dest = this.queuePoint(src.x + src.nx * 12, src.z + src.nz * 12);
      w.path = [{ x: src.x + src.nx * 7 + side * 0.6, z: src.z + src.nz * 7 }, { x: src.x + src.nx * 12 + side, z: src.z + src.nz * 12 }];
      w.pi = 0;
      (w as any)._dest = dest;
      this.mesh.setColorAt(this.workers.indexOf(w), this._c.setHex(src.shirt));
    }
    if (this.mesh.instanceColor) this.mesh.instanceColor.needsUpdate = true;
  }

  private director() {
    const tod = this.game.gfx.timeOfDay;
    if (this.prevTod >= 0 && tod < this.prevTod) this.fired.clear();
    for (const src of SOURCES) {
      if (this.fired.has(src.key)) continue;
      if (this.prevTod >= 0 && this.prevTod < src.time && tod >= src.time) {
        this.fired.add(src.key);
        if (!this.wave) this.startWave(src.key); else this.pendingSrc = src;
      }
    }
    this.prevTod = tod;
  }

  private step(w: Worker, dt: number, speed: number) {
    if (w.pi >= w.path.length) return;
    const t = w.path[w.pi];
    const dx = t.x - w.x, dz = t.z - w.z, d = Math.hypot(dx, dz);
    if (d < 1.1) { w.pi++; return; }
    w.yaw = Math.atan2(dx, dz);
    const s = Math.min(d, speed * dt);
    w.x += (dx / d) * s; w.z += (dz / d) * s; w.bob += dt * 9;
  }

  private updateWorkers(dt: number) {
    const p = this.game.player.position;
    const rain = this.game.gfx.wx.rain > 0.35;
    const dusk = this.game.gfx.timeOfDay >= 17 && this.game.gfx.timeOfDay < 19.5;
    let active = 0;
    for (let i = 0; i < POOL; i++) {
      const w = this.workers[i];
      if (!w.on) { this.write(i, 0, false, false, false); continue; }
      active++;
      if (w.state === 'exit') {
        this.step(w, dt, 1.5);
        if (w.pi >= w.path.length) { w.state = 'walk'; const dest = (w as any)._dest as { x: number; z: number }; this.route(w, dest.x, dest.z); }
      } else if (w.state === 'walk') {
        this.step(w, dt, 1.35);
        if (w.pi >= w.path.length) { w.state = 'wait'; w.waitT = WAIT_S + (i % 5); }
      } else if (w.state === 'wait') {
        w.waitT -= dt; w.yaw += Math.sin(this.game.time * 0.7 + w.phase) * 0.004;
        if (w.waitT <= 0) { w.state = 'board'; w.boardT = 0; }
      } else if (w.state === 'board') {
        w.boardT += dt;
        if (w.boardT > 2) { w.on = false; w.state = 'idle'; }
      }
      const near = Math.hypot(w.x - p.x, w.z - p.z) < 600;
      this.write(i, near ? 1 : 0, rain, dusk, w.state === 'wait' || w.state === 'walk');
    }
    return active;
  }

  private write(i: number, sc: number, rain: boolean, dusk: boolean, carry: boolean) {
    const w = this.workers[i];
    const bob = w.state === 'wait' ? Math.sin(this.game.time * 1.6 + w.phase) * 0.02 : Math.abs(Math.sin(w.bob)) * 0.04;
    const shrink = w.state === 'board' ? Math.max(0, 1 - w.boardT / 2) : 1;
    const s = sc * shrink;
    this._e.set(0, w.yaw, 0); this._q.setFromEuler(this._e);
    this._p.set(w.x, this.yAt(w.x, w.z) + bob, w.z); this._s.set(s, s, s);
    this._m.compose(this._p, this._q, this._s); this.mesh.setMatrixAt(i, this._m);
    // umbrella (rain): tilted canopy above the owner
    const us = rain && s > 0.01 ? s : 0;
    this._p.set(w.x, this.yAt(w.x, w.z) + bob, w.z); this._s.set(us, us, us);
    this._m.compose(this._p, this._q, this._s); this.umb.setMatrixAt(i, this._m);
    const vs = dusk && s > 0.01 ? s : 0;
    this._p.set(w.x, this.yAt(w.x, w.z) + bob, w.z); this._s.set(vs, vs, vs);
    this._m.compose(this._p, this._q, this._s); this.vests.setMatrixAt(i, this._m);
    // luggage beside the owner while walking / waiting
    const bs = carry && s > 0.01 ? s : 0;
    this._e.set(0, w.yaw, 0); this._q.setFromEuler(this._e);
    this._p.set(w.x + Math.cos(w.yaw) * 0.55, this.yAt(w.x, w.z), w.z - Math.sin(w.yaw) * 0.55);
    this._s.set(bs, bs, bs);
    this._m.compose(this._p, this._q, this._s); this.bags.setMatrixAt(i, this._m);
  }

  private greet(dt: number) {
    this.greetT -= dt;
    if (this.greetT > 0 || this.game.wanted.level > 0 || this.game.player.vehicle) return;
    const p = this.game.player.position;
    for (const w of this.workers) {
      if (!w.on || w.state !== 'wait') continue;
      if (Math.hypot(w.x - p.x, w.z - p.z) < 4) {
        this.greetT = 6;
        const src = SOURCES.find((s) => Math.hypot(s.x - w.x, s.z - w.z) < 200);
        this.game.bus.emit('bark', { text: src ? src.greet : GREETS[Math.floor(Math.random() * GREETS.length)], position: this._p.set(w.x, 1.6, w.z), kind: 'greet' });
        return;
      }
    }
  }

  private nearCrossing(): number {
    const p = this.game.player.position;
    if (this.game.player.vehicle) return -1;
    for (let i = 0; i < CROSSINGS.length; i++) if (Math.hypot(p.x - CROSSINGS[i].x, p.z - CROSSINGS[i].z) < 4) return i;
    return -1;
  }

  private updateShift(dt: number) {
    const p = this.game.player.position;
    if (!this.shift) {
      const idx = this.wave ? this.nearCrossing() : -1;
      if (idx >= 0) (this.game as any).interact?.line?.('Direct the traffic here');
      if (idx >= 0 && this.game.input.pressed('KeyE')) {
        this.shift = { crossing: idx, left: SHIFT_LEN, crossings: 0, facing: this.game.player.facing, gate: 0, awayT: 0 };
        this.game.bus.emit('toast', { big: 'TRAFFIC DIRECTOR', small: 'A/D to face traffic - 6 safe crossings to earn' });
      }
      return;
    }
    const sh = this.shift;
    sh.left -= dt;
    if (this.game.input.down('KeyA')) sh.facing += 2.4 * dt;
    if (this.game.input.down('KeyD')) sh.facing -= 2.4 * dt;
    const c = CROSSINGS[sh.crossing];
    const dist = Math.hypot(p.x - c.x, p.z - c.z);
    if (dist > 7) { sh.awayT += dt; if (sh.awayT > 4) { this.shift = null; this.hint.style.opacity = '0'; return; } }
    else sh.awayT = 0;
    sh.gate -= dt;
    if (sh.gate <= 0 && dist < 4.5) {
      sh.gate = 6;
      // facing must align with the crossing's road axis (x or z road through it)
      const align = Math.abs(Math.sin(sh.facing)) > 0.6 ? 'x' : 'z';
      const nearCar = this.game.vehicles.some((v) => !v.destroyed && Math.hypot(v.position.x - c.x, v.position.z - c.z) < 6);
      if (align === c.axis && !nearCar) {
        sh.crossings++;
        this.game.bus.emit('toast', { big: `SAFE CROSSING ${sh.crossings}/${NEED}`, small: 'Pedestrians wave you through' });
        if (sh.crossings >= NEED) {
          const pay = 120 + Math.round(Math.random() * 130);
          this.game.bus.emit('cash', { amount: pay, reason: 'Shift-change traffic directing' });
          this.game.bus.emit('toast', { big: 'SHIFT COMPLETE', small: `+${pay} dollars` });
          this.shift = null; this.hint.style.opacity = '0';
          return;
        }
      }
    }
    this.hint.style.opacity = '1';
    this.hint.textContent = `TRAFFIC DIRECTOR - ${sh.crossings}/${NEED} crossings\n${Math.max(0, Math.ceil(sh.left))}s left - A/D to face traffic`;
    if (sh.left <= 0) { this.shift = null; this.hint.style.opacity = '0'; }
  }

  update(dt: number) {
    const tod = this.game.gfx.timeOfDay;
    // stagger the 3 groups: new group every 4 s while the wave is young
    if (this.wave) {
      this.waveLeft -= dt;
      const elapsed = 300 - this.waveLeft;
      const wantGroups = elapsed < 4 ? 1 : elapsed < 8 ? 2 : 3;
      if (wantGroups > this.wave.groupCount) {
        this.wave.groupCount = wantGroups;
        this.spawnGroup(this.wave, wantGroups - 1);
      }
      if (this.waveLeft <= 0) this.wave = null;
    }
    const active = this.updateWorkers(dt);
    if (!this.wave && active === 0 && this.pendingSrc) { const p = this.pendingSrc; this.pendingSrc = null; this.startWave(p.key); }
    // 1 Hz director
    this.tickAcc -= dt;
    if (this.tickAcc <= 0) { this.tickAcc = 1; this.director(); }
    this.updateShift(dt);
    if (!this.shift && this.hint.style.opacity === '1') this.hint.style.opacity = '0';
    this.greet(dt);
    this.mesh.instanceMatrix.needsUpdate = true;
    this.umb.instanceMatrix.needsUpdate = true;
    this.vests.instanceMatrix.needsUpdate = true;
    this.bags.instanceMatrix.needsUpdate = true;
    // blip the active wave's door for the minimap
    if (this.wave) this.game.frameBlips.push({ x: this.wave.x, z: this.wave.z, color: '#ffd76a' });
    void tod;
  }

  debug() {
    const p = this.game.player.position;
    let visible = 0;
    for (const w of this.workers) if (w.on && Math.hypot(w.x - p.x, w.z - p.z) < 600) visible++;
    return {
      active: visible > 0 || !!this.shift,
      visible: visible > 0,
      wave: this.wave ? this.wave.label : null,
      workers: visible,
      directing: this.shift ? { left: Math.max(0, Math.ceil(this.shift.left)), crossings: this.shift.crossings } : null,
      umbrellas: this.game.gfx.wx.rain > 0.35 ? visible : 0,
      umbrellaLoaded: this.umbrellaLoaded,
      hour: +this.game.gfx.timeOfDay.toFixed(2),
    };
  }
}

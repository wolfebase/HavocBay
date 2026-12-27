/**
 * S306 - The City at dawn. 05:00-09:00 the city wakes in waves: 120 dawn peds
 * in 6 archetypes (bakery queue, market porter, school-run parent + child,
 * cleaner, bus driver, dog walker) walk home-block -> destination routes,
 * 6 instanced delivery vans unload at shop doors, and 8 market stalls open
 * along z = 0. Builds on CrowdSchedule / DailyLife without replacing them:
 * no new ped system, no spawned vehicles, one InstancedMesh per kind.
 * DO: bakery bun at (-41, 0), a 4-minute porter shift from a marked delivery
 * door, and a school-run parent's 10-minute job-site hint. Director ticks at
 * 1 Hz; only peds within 600 m of the player step. debug() for the on-air test.
 */
import * as THREE from 'three';
import { mats } from '../render/Mats';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { dressPeople, type Crowd } from '../render/PeopleKit';

const WIN_START = 5, WIN_END = 9, MAX_DIST = 600, PITCH = 82;
const BAKERY = { x: -41, z: 0 };
const SCHOOL = { x: -41, z: 115 };
const DOORS: { x: number; z: number; name: string }[] = [
  { x: -41, z: 33, name: 'Pelican Pantry' }, { x: 41, z: 33, name: 'Starlite Diner' },
  { x: -164, z: 33, name: 'Produce Terminal' }, { x: 123, z: 33, name: 'Ink and Fade' },
  { x: -287, z: 33, name: 'Tidewater Fish Market' }, { x: 205, z: 33, name: 'Velvet Moth' },
];
const ZONES: { x: number; z: number }[] = [
  { x: -41, z: 0 }, { x: -123, z: 41 }, { x: 164, z: 41 }, { x: -41, z: 115 },
  { x: 0, z: 0 }, { x: 82, z: -41 },
];
const ARCH_NAMES = ['bakery queue', 'market porter', 'school run', 'cleaner', 'bus driver', 'dog walker'];
const ARCH_COLORS = [0xd9a866, 0x3f8a4a, 0xe05a3a, 0x4a9aa8, 0x2f5fd0, 0x8a5fd0];
const ARCH_SPEED = [1.15, 1.55, 1.25, 1.0, 1.4, 1.05];
const STALL_X = [-164, -117, -70, -23, 24, 71, 118, 165];

function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function flat(g: THREE.BufferGeometry): THREE.BufferGeometry {
  const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n;
}
function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count, c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3)); return g;
}
function personGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const body = new THREE.BoxGeometry(0.42, 0.62, 0.24); body.translate(0, 1.05, 0); parts.push(tint(flat(body), 0xffffff));
  const head = new THREE.SphereGeometry(0.13, 10, 8); head.translate(0, 1.55, 0); parts.push(tint(flat(head), 0xe8b88a));
  const hair = new THREE.SphereGeometry(0.135, 10, 6, 0, Math.PI * 2, 0, 1.4); hair.translate(0, 1.58, 0); parts.push(tint(flat(hair), 0x3a2a1a));
  for (const s of [-1, 1]) {
    const leg = new THREE.BoxGeometry(0.15, 0.74, 0.17); leg.translate(s * 0.11, 0.37, 0); parts.push(tint(flat(leg), 0x2a3a55));
    const arm = new THREE.BoxGeometry(0.11, 0.55, 0.13); arm.translate(s * 0.29, 1.05, 0); parts.push(tint(flat(arm), 0xdddddd));
  }
  return mergeGeometries(parts, false)!;
}
function vanGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const cargo = new THREE.BoxGeometry(1.9, 1.7, 3.4); cargo.translate(0, 1.35, -0.55); parts.push(tint(flat(cargo), 0xffffff));
  const cab = new THREE.BoxGeometry(1.8, 1.0, 1.2); cab.translate(0, 1.05, 1.55); parts.push(tint(flat(cab), 0x22262c));
  const crate = new THREE.BoxGeometry(0.7, 0.5, 0.7); crate.translate(0, 0.45, -2.6); parts.push(tint(flat(crate), 0xd9a866));
  for (const sx of [-0.85, 0.85]) for (const sz of [-1.4, 1.4]) {
    const w = new THREE.CylinderGeometry(0.36, 0.36, 0.24, 10); w.rotateZ(Math.PI / 2); w.translate(sx, 0.36, sz);
    parts.push(tint(flat(w), 0x14161a));
  }
  return mergeGeometries(parts, false)!;
}
function stallGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const counter = new THREE.BoxGeometry(3.4, 0.9, 1.1); counter.translate(0, 0.45, 0); parts.push(tint(flat(counter), 0x8a5a2a));
  const canopy = new THREE.BoxGeometry(3.8, 0.12, 1.6); canopy.translate(0, 2.15, 0); parts.push(tint(flat(canopy), 0xff5a4a));
  for (const sx of [-1.7, 1.7]) { const post = new THREE.BoxGeometry(0.1, 2.15, 0.1); post.translate(sx, 1.07, -0.7); parts.push(tint(flat(post), 0x4a3a2a)); }
  for (let i = 0; i < 4; i++) {
    const basket = new THREE.BoxGeometry(0.6, 0.35, 0.6); basket.translate(-1.2 + i * 0.8, 1.05, 0.1); parts.push(tint(flat(basket), [0xffd76a, 0x7ad67a, 0xff9a6a, 0x7ac8ff][i]));
  }
  return mergeGeometries(parts, false)!;
}

interface Ped {
  arch: number; child: boolean; zone: number; homeX: number; homeZ: number;
  destX: number; destZ: number; x: number; z: number; yaw: number; phase: number;
  state: 'home' | 'out' | 'dwell' | 'back'; path: { x: number; z: number }[]; pi: number;
  startAt: number; dwellUntil: number; bob: number;
}
interface Van { door: number; state: 'parked' | 'leave'; timer: number; x: number; z: number; yaw: number; }
interface Shift { tasks: { x: number; z: number; name: string }[]; ti: number; until: number; hold: number; }

export class MorningCity implements System {
  private folk: Crowd | null = null; // real people (PeopleKit) in place of the boxes
  private peds: Ped[] = [];
  private vans: Van[] = [];
  private pedMesh!: THREE.InstancedMesh;
  private pedModels: CharacterModel[] = [];
  private vanMesh!: THREE.InstancedMesh;
  private stallMesh!: THREE.InstancedMesh;
  private crateMesh!: THREE.InstancedMesh;
  private hint: HTMLDivElement;
  private tickT = 0;
  private wasWindow = false;
  private shift: Shift | null = null;
  private bunCd = 0;
  private parentCd = 0;
  private hintUntil = 0;
  private hintX = 0;
  private hintZ = 0;
  private hintName = '';
  private _m = new THREE.Matrix4(); private _q = new THREE.Quaternion();
  private _e = new THREE.Euler(); private _p = new THREE.Vector3(); private _s = new THREE.Vector3();
  private _c = new THREE.Color();

  constructor(private game: Game) {
    (game as any).morningCity = this;
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffe9c8;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center;white-space:pre-line';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    const rng = mulberry32(306306);
    this.buildPeds(rng);
    const pedGeo = personGeometry();
    this.pedMesh = new THREE.InstancedMesh(pedGeo, mats.std({ vertexColors: true, roughness: 0.85 }), this.peds.length);
    this.pedMesh.name = 'morning-peds'; this.pedMesh.frustumCulled = false;
    this.pedMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    for (let i = 0; i < this.peds.length; i++) {
      this.pedMesh.setColorAt(i, this._c.setHex(ARCH_COLORS[this.peds[i].arch]));
      this._m.makeScale(0, 0, 0); this.pedMesh.setMatrixAt(i, this._m);
    }
    if (this.pedMesh.instanceColor) this.pedMesh.instanceColor.needsUpdate = true;
    const vanGeo = vanGeometry();
    this.vanMesh = new THREE.InstancedMesh(vanGeo, mats.std({ vertexColors: true, roughness: 0.5, metalness: 0.3 }), 6);
    this.vanMesh.name = 'morning-vans'; this.vanMesh.frustumCulled = false;
    this.vanMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    for (let i = 0; i < 6; i++) {
      this.vans.push({ door: i, state: 'parked', timer: 18 + i * 3, x: DOORS[i].x, z: DOORS[i].z - 11, yaw: Math.PI });
      this.vanMesh.setColorAt(i, this._c.setHex([0xf2f7fb, 0xffd76a, 0x7ad6ff, 0xff9a6a, 0x9ad67a, 0xc8a8ff][i]));
      this._m.makeScale(0, 0, 0); this.vanMesh.setMatrixAt(i, this._m);
    }
    if (this.vanMesh.instanceColor) this.vanMesh.instanceColor.needsUpdate = true;
    this.stallMesh = new THREE.InstancedMesh(stallGeometry(), mats.std({ vertexColors: true, roughness: 0.8 }), 8);
    this.stallMesh.name = 'morning-stalls'; this.stallMesh.frustumCulled = false;
    this.stallMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    for (let i = 0; i < 8; i++) { this._m.makeScale(0, 0, 0); this.stallMesh.setMatrixAt(i, this._m); }
    const crateGeo = new THREE.BoxGeometry(0.7, 0.5, 0.7); crateGeo.translate(0, 0.25, 0);
    this.crateMesh = new THREE.InstancedMesh(crateGeo, mats.std({ roughness: 0.9 }), 6);
    this.crateMesh.name = 'morning-crates'; this.crateMesh.frustumCulled = false;
    this.crateMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    for (let i = 0; i < 6; i++) {
      this.crateMesh.setColorAt(i, this._c.setHex([0xeaf6ff, 0xd9a866, 0xff7ac8, 0x7ad67a, 0xffd76a, 0x7ac8ff][i]));
      this._m.makeScale(0, 0, 0); this.crateMesh.setMatrixAt(i, this._m);
    }
    if (this.crateMesh.instanceColor) this.crateMesh.instanceColor.needsUpdate = true;
    const g = this.game.gfx.scene;
    g.add(this.pedMesh); g.add(this.vanMesh); g.add(this.stallMesh); g.add(this.crateMesh);
    this.folk = dressPeople(this.pedMesh, 'casual', { owner: g });
    for (let i = 0; i < 12; i++) {
      let seed = (i + 1) * 7919;
      const m = new CharacterModel(MODELS[i % 2 ? 'woman' : 'man']);
      const look = randomLook(i === 0 ? 'business' : 'casual', i % 2 === 1, () => { seed = (seed * 9301 + 49297) % 233280; return seed / 233280; });
      look.top = ARCH_COLORS[this.peds[i].arch]; look.jacket = null;
      m.applyLook(look);
      m.object.visible = false;
      g.add(m.object);
      this.pedModels.push(m);
    }
  }

  private destFor(arch: number, rng: () => number): { x: number; z: number } {
    const j = () => (rng() - 0.5) * 6;
    switch (arch) {
      case 0: return { x: BAKERY.x + j(), z: BAKERY.z - 8 - rng() * 4 };
      case 1: return { x: STALL_X[(rng() * 8) | 0] + j(), z: -8 - rng() * 3 };
      case 2: return { x: SCHOOL.x + j(), z: SCHOOL.z - 9 - rng() * 3 };
      case 3: return { x: DOORS[(rng() * 6) | 0].x + j(), z: DOORS[(rng() * 6) | 0].z - 12 };
      case 4: return { x: [-82, 82, 164][(rng() * 3) | 0] + j(), z: (rng() < 0.5 ? 0 : 41) - 9 };
      default: return { x: [-41, 41, -123, 123][(rng() * 4) | 0] + j() * 3, z: [41, -41, 41, 41][(rng() * 4) | 0] + j() * 3 };
    }
  }

  private buildPeds(rng: () => number) {
    for (let i = 0; i < 120; i++) {
      const arch = i % 6;
      const zone = arch === 2 ? 3 : arch === 0 || arch === 1 ? 0 : (i % ZONES.length);
      const hx = ZONES[zone].x + (rng() - 0.5) * 90;
      const hz = ZONES[zone].z + (rng() - 0.5) * 90;
      const d = this.destFor(arch, rng);
      this.peds.push({
        arch, child: arch === 2 && i % 2 === 1, zone,
        homeX: Math.max(-460, Math.min(460, hx)), homeZ: Math.max(-460, Math.min(460, hz)),
        destX: d.x, destZ: d.z, x: hx, z: hz, yaw: rng() * 6.28, phase: rng() * 6.28,
        state: 'home', path: [], pi: 0, startAt: 5 + (i % 20) * 0.18 + rng() * 0.1,
        dwellUntil: 0, bob: rng() * 6,
      });
    }
  }

  private routeTo(p: Ped, toX: number, toZ: number) {
    const rx = Math.round(p.x / PITCH) * PITCH + 3.2;
    const pts: { x: number; z: number }[] = [];
    if (Math.abs(rx - p.x) > 1.5) pts.push({ x: rx, z: p.z });
    if (Math.abs(toZ - p.z) > 1.5) pts.push({ x: rx, z: toZ });
    pts.push({ x: toX, z: toZ });
    p.path = pts; p.pi = 0;
  }

  private stepPed(p: Ped, dt: number) {
    if (p.pi >= p.path.length) return;
    const t = p.path[p.pi];
    const dx = t.x - p.x, dz = t.z - p.z, d = Math.hypot(dx, dz);
    if (d < 1.2) { p.pi++; return; }
    p.yaw = Math.atan2(dx, dz);
    const s = Math.min(d, ARCH_SPEED[p.arch] * dt);
    p.x += (dx / d) * s; p.z += (dz / d) * s; p.bob += dt * 9;
  }

  private yAt(x: number, z: number) { try { return this.game.city.heightAt(x, z) + 0.18; } catch { return 0.18; } }

  private nearDoor(): number {
    const p = this.game.player.position;
    if (this.game.player.vehicle) return -1;
    for (let i = 0; i < DOORS.length; i++) if (Math.hypot(p.x - DOORS[i].x, p.z - DOORS[i].z) < 4) return i;
    return -1;
  }

  private startShift(from: number) {
    const tasks: Shift['tasks'] = [];
    for (let k = 1; k <= 5; k++) {
      const d = DOORS[(from + k) % DOORS.length];
      tasks.push({ x: d.x + (k % 2 ? 3 : -3), z: d.z + 3, name: d.name });
    }
    this.shift = { tasks, ti: 0, until: this.game.time + 240, hold: 0 };
    this.game.bus.emit('toast', { big: 'PORTER SHIFT STARTED', small: '5 parcels, 4 minutes - hold E at each door' });
  }

  update(dt: number) {
    const tod = this.game.gfx.timeOfDay;
    const inWin = tod >= WIN_START && tod < WIN_END;
    const p = this.game.player.position;
    this.tickT -= dt;
    if (this.tickT <= 0) {
      this.tickT = 1;
      if (inWin && !this.wasWindow) {
        this.game.bus.emit('toast', { big: 'CITY WAKES UP', small: 'Shift change, school run and morning market' });
        for (const ped of this.peds) if (ped.state === 'home') ped.startAt = tod + (ped.bob % 2.4);
      }
      this.wasWindow = inWin;
    }
    if (inWin) {
      for (const ped of this.peds) {
        const zn = ZONES[ped.zone];
        if (Math.hypot(zn.x - p.x, zn.z - p.z) > MAX_DIST) continue;
        if (ped.state === 'home' && tod >= ped.startAt) { ped.state = 'out'; this.routeTo(ped, ped.destX, ped.destZ); }
        else if (ped.state === 'dwell' && this.game.time >= ped.dwellUntil) {
          if (ped.x === ped.destX) { ped.state = 'back'; this.routeTo(ped, ped.homeX, ped.homeZ); }
          else { ped.state = 'home'; ped.startAt = tod + 0.4 + Math.random() * 0.6; }
        }
        if (ped.state === 'out' || ped.state === 'back') {
          this.stepPed(ped, dt);
          if (ped.pi >= ped.path.length) {
            ped.dwellUntil = this.game.time + 25 + Math.random() * 50;
            ped.state = 'dwell';
          }
        }
      }
      for (const v of this.vans) {
        if (v.state === 'parked') {
          v.timer -= dt;
          if (v.timer <= 0) { v.state = 'leave'; v.timer = 4; }
        } else {
          v.timer -= dt; v.z -= 3.2 * dt;
          if (v.timer <= 0) {
            v.door = (v.door + 1) % DOORS.length;
            v.x = DOORS[v.door].x; v.z = DOORS[v.door].z - 11; v.state = 'parked'; v.timer = 18 + Math.random() * 12;
          }
        }
      }
    }
    this.writeMeshes(inWin, p.x, p.z, tod, dt);
    this.handleInteractions(dt);
    if (this.shift) this.handleShift(dt);
    if (this.game.time < this.hintUntil) {
      this.game.frameBlips.push({ x: this.hintX, z: this.hintZ, color: '#7ad6ff', size: 12 });
    }
  }

  private writeMeshes(inWin: boolean, px: number, pz: number, tod: number, dt: number) {
    const cam = this.game.gfx.camera.position;
    for (let i = 0; i < this.peds.length; i++) {
      const ped = this.peds[i];
      const zn = ZONES[ped.zone];
      const show = inWin && Math.hypot(zn.x - px, zn.z - pz) <= MAX_DIST && (ped.state !== 'home' || tod >= ped.startAt);
      const model = this.pedModels[i];
      if (model) {
        model.object.visible = show;
        if (show) {
          model.object.position.set(ped.x, this.yAt(ped.x, ped.z), ped.z);
          model.object.rotation.y = ped.yaw;
          if ((cam.x - ped.x) ** 2 + (cam.z - ped.z) ** 2 < 14400) { model.locomote(ped.state === 'out' || ped.state === 'back' ? ARCH_SPEED[ped.arch] : 0); model.update(dt); }
        }
        this._m.makeScale(0, 0, 0);
        this.pedMesh.setMatrixAt(i, this._m);
        continue;
      }
      const sc = show ? (ped.child ? 0.72 : 1) : 0;
      this._e.set(0, ped.yaw, 0); this._q.setFromEuler(this._e);
      const bob = show && (ped.state === 'out' || ped.state === 'back') ? Math.abs(Math.sin(ped.bob)) * 0.04 : 0;
      this._s.set(sc, sc, sc);
      this._m.compose(this._p.set(ped.x, this.yAt(ped.x, ped.z) + bob, ped.z), this._q, this._s);
      this.pedMesh.setMatrixAt(i, this._m);
    }
    this.pedMesh.instanceMatrix.needsUpdate = true;
    for (let i = 0; i < 6; i++) {
      const v = this.vans[i];
      const show = inWin && Math.hypot(v.x - px, v.z - pz) <= MAX_DIST;
      this._e.set(0, v.yaw, 0); this._q.setFromEuler(this._e);
      const sc = show ? 1 : 0;
      this._s.set(sc, sc, sc);
      this._m.compose(this._p.set(v.x, 0.18, v.z), this._q, this._s);
      this.vanMesh.setMatrixAt(i, this._m);
      this._m.compose(this._p.set(v.x + 1.6, 0.18, v.z + 3.4), this._q, this._s);
      this.crateMesh.setMatrixAt(i, this._m);
    }
    this.vanMesh.instanceMatrix.needsUpdate = true;
    this.crateMesh.instanceMatrix.needsUpdate = true;
    for (let i = 0; i < 8; i++) {
      const open = inWin ? Math.max(0, Math.min(1, (tod - (5.3 + i * 0.35)) * 12)) : 0;
      this._e.set(0, 0, 0); this._q.setFromEuler(this._e);
      this._s.set(open, open, open);
      this._m.compose(this._p.set(STALL_X[i], 0.18, -11.5), this._q, this._s);
      this.stallMesh.setMatrixAt(i, this._m);
    }
    this.stallMesh.instanceMatrix.needsUpdate = true;
  }

  private handleInteractions(dt: number) {
    const p = this.game.player.position;
    let text = '';
    if (!this.game.player.vehicle && inWindow(this.game.gfx.timeOfDay)) {
      if (Math.hypot(p.x - BAKERY.x, p.z - BAKERY.z) < 4) {
        text = 'E - Morning bun (5 dollars, +15 HP)';
        if (this.game.input.pressed('KeyE')) {
          if (this.game.time < this.bunCd) this.game.bus.emit('toast', { big: 'BUNS SOLD OUT', small: 'Back in 30 seconds' });
          else if (this.game.player.cash < 5) this.game.bus.emit('toast', { big: 'NOT ENOUGH CASH', small: 'A bun costs 5 dollars' });
          else {
            this.game.bus.emit('cash', { amount: -5, reason: 'morning bun' });
            this.game.player.health = Math.min(100, this.game.player.health + 15);
            this.bunCd = this.game.time + 30;
            this.game.bus.emit('toast', { big: 'FRESH BUN', small: '+15 HP' });
          }
        }
      } else if (!this.shift && this.nearDoor() >= 0) {
        text = 'E - Porter shift: 5 parcels, 4 minutes';
        if (this.game.input.pressed('KeyE')) this.startShift(this.nearDoor());
      } else if (this.game.time >= this.parentCd) {
        for (const ped of this.peds) {
          if (ped.arch !== 2 || ped.child || ped.state !== 'out') continue;
          if (Math.hypot(ped.x - p.x, ped.z - p.z) < 5) {
            text = 'E - Ask the parent for a job-site hint';
            if (this.game.input.pressed('KeyE')) {
              const sites: { x: number; z: number; name: string }[] = [
                ...DOORS, { x: SCHOOL.x, z: SCHOOL.z, name: 'Bayline School' }, { x: BAKERY.x, z: BAKERY.z, name: 'Bakery Queue' },
              ];
              const s = sites[(Math.random() * sites.length) | 0];
              this.hintX = s.x; this.hintZ = s.z; this.hintName = s.name;
              this.hintUntil = this.game.time + 600; this.parentCd = this.game.time + 120;
              this.game.bus.emit('toast', { big: 'MORNING HINT', small: `${s.name} is hiring - blip for 10 minutes` });
            }
            break;
          }
        }
      }
    }
    if (!this.shift) {
      this.hint.textContent = text;
      this.hint.style.opacity = text ? '1' : '0';
    }
  }

  private handleShift(dt: number) {
    const s = this.shift!; const p = this.game.player.position;
    if (this.game.time > s.until) {
      this.shift = null; this.hint.style.opacity = '0';
      this.game.bus.emit('toast', { big: 'PORTER SHIFT FAILED', small: `Time up - ${s.ti}/5 parcels` });
      return;
    }
    const t = s.tasks[s.ti];
    this.game.frameBlips.push({ x: t.x, z: t.z, color: '#ffd76a', size: 10 });
    const near = Math.hypot(p.x - t.x, p.z - t.z) < 3.2 && !this.game.player.vehicle;
    if (near) {
      if (this.game.input.down('KeyE')) {
        s.hold += dt;
        if (s.hold >= 2) {
          s.hold = 0; s.ti++;
          this.game.bus.emit('toast', { big: `PARCEL ${s.ti}/5`, small: t.name });
          if (s.ti >= s.tasks.length) {
            const pay = 140 + Math.floor(Math.random() * 111);
            this.shift = null;
            this.game.bus.emit('cash', { amount: pay, reason: 'porter shift' });
            this.game.bus.emit('toast', { big: 'PORTER SHIFT DONE', small: `+${pay} dollars` });
          }
        }
      } else s.hold = 0;
      this.hint.textContent = `PARCEL ${s.ti + 1} of 5 - ${t.name} - hold E... ${Math.round(s.hold * 50)}%`;
    } else {
      s.hold = 0;
      this.hint.textContent = `PORTER - parcel ${s.ti + 1}/5, ${t.name}, ${Math.max(0, Math.ceil(s.until - this.game.time))}s left`;
    }
    this.hint.style.opacity = '1';
  }

  debug() {
    const tod = this.game.gfx.timeOfDay;
    const p = this.game.player.position;
    let moving = 0;
    for (const ped of this.peds) if (ped.state === 'out' || ped.state === 'back') moving++;
    let visible = false;
    for (const zn of ZONES) if (Math.hypot(zn.x - p.x, zn.z - p.z) <= MAX_DIST) visible = true;
    return {
      active: tod >= WIN_START && tod < WIN_END, visible: visible && (tod >= WIN_START && tod < WIN_END),
      dawnPeds: this.peds.length, moving, deliveries: this.shift ? this.shift.ti : this.vans.length,
      vans: this.vans.length, stalls: 8, shift: !!this.shift, hint: this.game.time < this.hintUntil ? this.hintName : '',
      hour: +tod.toFixed(2),
    };
  }
}

function inWindow(h: number) { return h >= WIN_START && h < WIN_END; }

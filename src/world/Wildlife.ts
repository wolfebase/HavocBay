/**
 * S54 — Outskirts wildlife: deer, foxes and herons. 12 deer in 3 herds
 * east of the city (x 850-1400, z -1000..-300), 6 foxes stalking through
 * the grass and 8 herons wading at the Havoc Reservoir and the Central
 * Park lake. One InstancedMesh per species (3 draw calls), low-poly
 * merged geometry, ground from city.heightAt. Daytime/dusk only
 * (06:00-20:00); at night the herds bed down and the meshes hide.
 * Press E near a deer with 5 dollars to feed it (it settles beside you
 * for 2 minutes). An injured, limping deer appears every 20 real minutes
 * (red blip): hold E for 3 s to bandage it for 150 dollars. Deer lift
 * their heads at noise and dart away from fast vehicles within 8 m.
 * CC0 GLB attempts go through Assets.clone(); procedural animals are the
 * always-present fallback, so a failed load changes nothing.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { Assets } from '../render/Assets';
import { dress } from '../render/AnimalKit';

const START = 6, END = 20, MAX_DIST = 600;
const FEED_COST = 5, FED_SECS = 120, BANDAGE_SECS = 3, BANDAGE_PAY = 150, INJURED_EVERY = 1200;
const N_DEER = 12, N_FOX = 6, N_HERON = 8;

const HERDS: [number, number][] = [[1100, -520], [960, -700], [1240, -860]];
const FOX_HOMES: [number, number][] = [[980, -560], [1120, -640], [1020, -800], [1300, -700], [900, -420], [1180, -420]];
// [x, z, pondX, pondZ] — 4 reservoir shore points, 4 park-lake shore points
const HERON_SPOTS: [number, number, number, number][] = [
  [446, -1080, 250, -1080], [54, -1080, 250, -1080], [250, -962, 250, -1080], [250, -1198, 250, -1080],
  [-142, -164, -164, -164], [-186, -164, -164, -164], [-164, -142, -164, -164], [-164, -186, -164, -164],
];
const DEER_COATS = [0xc9a06a, 0xb98d55, 0xd4b183, 0x9a7a4f, 0xe0c49a];
const FOX_COATS = [0xd96a2e, 0xc75a28, 0xe8823f, 0xb8542a];
const HERON_COATS = [0xf2f2ee, 0xe8e8e2, 0xd8d8d2, 0xcfd6d4];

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
function part(parts: THREE.BufferGeometry[], g: THREE.BufferGeometry, hex: number) { parts.push(tint(flat(g), hex)); }

function deerGeometry(): THREE.BufferGeometry {
  const p: THREE.BufferGeometry[] = [];
  const body = new THREE.SphereGeometry(0.42, 12, 9); body.scale(0.85, 0.9, 1.6); body.translate(0, 0.95, 0); part(p, body, 0xffffff);
  const chest = new THREE.SphereGeometry(0.34, 10, 8); chest.scale(0.9, 1, 1.1); chest.translate(0, 0.9, 0.45); part(p, chest, 0xf0e6d0);
  const neck = new THREE.CylinderGeometry(0.11, 0.15, 0.55, 8); neck.rotateX(-0.55); neck.translate(0, 1.25, 0.52); part(p, neck, 0xf5ecda);
  const head = new THREE.BoxGeometry(0.22, 0.26, 0.42); head.translate(0, 1.48, 0.78); part(p, head, 0xe8dcc2);
  const muzzle = new THREE.BoxGeometry(0.14, 0.12, 0.16); muzzle.translate(0, 1.42, 0.98); part(p, muzzle, 0xd8c8a8);
  for (const s of [-1, 1]) {
    const ear = new THREE.ConeGeometry(0.07, 0.18, 6); ear.rotateZ(s * 1.2); ear.translate(s * 0.15, 1.58, 0.7); part(p, ear, 0xf0e6d0);
    for (const zz of [0.42, -0.42]) {
      const leg = new THREE.CylinderGeometry(0.05, 0.04, 0.78, 7); leg.translate(s * 0.2, 0.39, zz); part(p, leg, 0xf5ecda);
      const hoof = new THREE.BoxGeometry(0.09, 0.08, 0.13); hoof.translate(s * 0.2, 0.04, zz + 0.02); part(p, hoof, 0x3a2e22);
    }
    for (const zz of [0.34, -0.22]) {
      const tine = new THREE.CylinderGeometry(0.018, 0.024, 0.34, 5); tine.rotateZ(s * 0.45); tine.rotateX(-0.3); tine.translate(s * 0.12, 1.78, 0.62 + zz * 0.2); part(p, tine, 0x6a5238);
    }
  }
  const tail = new THREE.ConeGeometry(0.09, 0.28, 7); tail.rotateX(2.4); tail.translate(0, 1.1, -0.72); part(p, tail, 0xf2e9d4);
  return mergeGeometries(p, false)!;
}
function foxGeometry(): THREE.BufferGeometry {
  const p: THREE.BufferGeometry[] = [];
  const body = new THREE.SphereGeometry(0.24, 10, 8); body.scale(0.85, 0.85, 1.5); body.translate(0, 0.42, 0); part(p, body, 0xffffff);
  const head = new THREE.SphereGeometry(0.14, 10, 8); head.translate(0, 0.58, 0.38); part(p, head, 0xf5f0ea);
  const snout = new THREE.ConeGeometry(0.08, 0.3, 8); snout.rotateX(Math.PI / 2); snout.translate(0, 0.54, 0.6); part(p, snout, 0xe8ded2);
  for (const s of [-1, 1]) {
    const ear = new THREE.ConeGeometry(0.06, 0.16, 6); ear.translate(s * 0.09, 0.76, 0.34); part(p, ear, 0xffffff);
    const tip = new THREE.ConeGeometry(0.05, 0.08, 6); tip.translate(s * 0.09, 0.85, 0.34); part(p, tip, 0x222222);
    for (const zz of [0.14, -0.14]) { const leg = new THREE.CylinderGeometry(0.035, 0.03, 0.34, 6); leg.translate(s * 0.13, 0.17, zz); part(p, leg, 0xe8ded2); }
  }
  const tail = new THREE.CylinderGeometry(0.07, 0.13, 0.55, 8); tail.rotateX(1.1); tail.translate(0, 0.48, -0.48); part(p, tail, 0xffffff);
  const tailTip = new THREE.SphereGeometry(0.12, 8, 6); tailTip.translate(0, 0.62, -0.68); part(p, tailTip, 0xffffff);
  return mergeGeometries(p, false)!;
}
function heronGeometry(): THREE.BufferGeometry {
  const p: THREE.BufferGeometry[] = [];
  for (const s of [-1, 1]) { const leg = new THREE.CylinderGeometry(0.03, 0.025, 0.85, 6); leg.translate(s * 0.09, 0.43, 0); part(p, leg, 0x8a8078); }
  const body = new THREE.SphereGeometry(0.3, 11, 8); body.scale(0.85, 1.05, 1.45); body.translate(0, 1.05, 0); part(p, body, 0xffffff);
  const neck1 = new THREE.CylinderGeometry(0.05, 0.07, 0.5, 7); neck1.rotateX(-0.5); neck1.translate(0, 1.35, 0.32); part(p, neck1, 0xf4f4f0);
  const neck2 = new THREE.CylinderGeometry(0.04, 0.05, 0.45, 7); neck2.rotateX(0.55); neck2.translate(0, 1.58, 0.5); part(p, neck2, 0xf4f4f0);
  const head = new THREE.BoxGeometry(0.12, 0.12, 0.22); head.translate(0, 1.8, 0.58); part(p, head, 0xffffff);
  const beak = new THREE.ConeGeometry(0.045, 0.42, 7); beak.rotateX(Math.PI / 2); beak.translate(0, 1.79, 0.88); part(p, beak, 0xe8a820);
  for (const s of [-1, 1]) { const wing = new THREE.BoxGeometry(0.06, 0.3, 0.6); wing.translate(s * 0.24, 1.12, -0.05); part(p, wing, 0xecece6); }
  return mergeGeometries(p, false)!;
}

export class Wildlife implements System {
  readonly position = new THREE.Vector3(1100, 20, -520);
  private deer!: THREE.InstancedMesh; private foxes!: THREE.InstancedMesh; private herons!: THREE.InstancedMesh;
  private hint: HTMLDivElement;
  private dx = new Float32Array(N_DEER); private dz = new Float32Array(N_DEER);
  private dhx = new Float32Array(N_DEER); private dhz = new Float32Array(N_DEER);
  private dyaw = new Float32Array(N_DEER); private dphase = new Float32Array(N_DEER);
  private dtx = new Float32Array(N_DEER); private dtz = new Float32Array(N_DEER);
  private dwait = new Float32Array(N_DEER); private dspeed = new Float32Array(N_DEER);
  private dmode = new Uint8Array(N_DEER); // 0 idle/graze, 1 move, 2 flee
  private dalert = new Float32Array(N_DEER);
  private fx = new Float32Array(N_FOX); private fz = new Float32Array(N_FOX);
  private fhx = new Float32Array(N_FOX); private fhz = new Float32Array(N_FOX);
  private fyaw = new Float32Array(N_FOX); private fphase = new Float32Array(N_FOX);
  private ftx = new Float32Array(N_FOX); private ftz = new Float32Array(N_FOX);
  private fwait = new Float32Array(N_FOX); private fspeed = new Float32Array(N_FOX);
  private fmode = new Uint8Array(N_FOX); // 0 wander, 1 stalk, 2 dart, 3 pause
  private hx = new Float32Array(N_HERON); private hz = new Float32Array(N_HERON);
  private hyaw = new Float32Array(N_HERON); private hphase = new Float32Array(N_HERON);
  private htx = new Float32Array(N_HERON); private htz = new Float32Array(N_HERON);
  private hwait = new Float32Array(N_HERON); private hmode = new Uint8Array(N_HERON);
  private fed = -1; private fedUntil = 0; private injured = -1; private injuredNext = 0; private hold = 0;
  private loaded = 0; private announced = false; private deerVisible = false;
  private mat = new THREE.Matrix4(); private quat = new THREE.Quaternion();
  private euler = new THREE.Euler(); private pos = new THREE.Vector3(); private scl = new THREE.Vector3();
  private tmp = new THREE.Color();

  constructor(private game: Game) {
    (game as any).wildlife = this;
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffe9c8;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    void Promise.allSettled([
      Assets.clone('assets/models/wildlife/deer.glb'),
      Assets.clone('assets/models/wildlife/fox.glb'),
      Assets.clone('assets/models/wildlife/heron.glb'),
    ]).then((rs) => { this.loaded = rs.filter((r) => r.status === 'fulfilled').length; });
    this.injuredNext = game.time + INJURED_EVERY;
    const rng = mulberry32(55454);
    const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.9, metalness: 0.01 });
    this.deer = new THREE.InstancedMesh(deerGeometry(), mat, N_DEER);
    this.deer.name = 'wildlife-deer'; this.deer.frustumCulled = false; this.deer.visible = false;
    this.deer.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    for (let i = 0; i < N_DEER; i++) {
      const [hx, hz] = HERDS[i % HERDS.length];
      const a = rng() * Math.PI * 2, r = 3 + rng() * 14;
      this.dhx[i] = hx; this.dhz[i] = hz;
      this.dx[i] = hx + Math.cos(a) * r; this.dz[i] = hz + Math.sin(a) * r;
      this.dtx[i] = this.dx[i]; this.dtz[i] = this.dz[i];
      this.dyaw[i] = rng() * Math.PI * 2; this.dphase[i] = rng() * Math.PI * 2;
      this.dwait[i] = rng() * 4; this.dspeed[i] = 1.2;
      this.tmp.setHex(DEER_COATS[i % DEER_COATS.length]); this.deer.setColorAt(i, this.tmp);
    }
    if (this.deer.instanceColor) this.deer.instanceColor.needsUpdate = true;
    game.gfx.scene.add(this.deer);
    dress(this.deer, 'deer', { trial: true, owner: this.deer, only: (i) => i % 4 !== 0 }); dress(this.deer, 'stag', { trial: true, owner: this.deer, only: (i) => i % 4 === 0 });
    this.foxes = new THREE.InstancedMesh(foxGeometry(), mat, N_FOX);
    this.foxes.name = 'wildlife-foxes'; this.foxes.frustumCulled = false; this.foxes.visible = false;
    this.foxes.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    for (let i = 0; i < N_FOX; i++) {
      const [hx, hz] = FOX_HOMES[i];
      this.fhx[i] = hx; this.fhz[i] = hz; this.fx[i] = hx + (rng() - 0.5) * 10; this.fz[i] = hz + (rng() - 0.5) * 10;
      this.ftx[i] = this.fx[i]; this.ftz[i] = this.fz[i];
      this.fyaw[i] = rng() * Math.PI * 2; this.fphase[i] = rng() * Math.PI * 2; this.fwait[i] = rng() * 5;
      this.tmp.setHex(FOX_COATS[i % FOX_COATS.length]); this.foxes.setColorAt(i, this.tmp);
    }
    if (this.foxes.instanceColor) this.foxes.instanceColor.needsUpdate = true;
    game.gfx.scene.add(this.foxes);
    dress(this.foxes, 'fox', { trial: true, owner: this.foxes, scale: 1.15 });
    this.herons = new THREE.InstancedMesh(heronGeometry(), mat, N_HERON);
    this.herons.name = 'wildlife-herons'; this.herons.frustumCulled = false; this.herons.visible = false;
    this.herons.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    for (let i = 0; i < N_HERON; i++) {
      this.hx[i] = HERON_SPOTS[i][0]; this.hz[i] = HERON_SPOTS[i][1];
      this.htx[i] = this.hx[i]; this.htz[i] = this.hz[i];
      this.hyaw[i] = rng() * Math.PI * 2; this.hphase[i] = rng() * Math.PI * 2; this.hwait[i] = rng() * 4;
      this.tmp.setHex(HERON_COATS[i % HERON_COATS.length]); this.herons.setColorAt(i, this.tmp);
    }
    if (this.herons.instanceColor) this.herons.instanceColor.needsUpdate = true;
    game.gfx.scene.add(this.herons);
    game.bus.on('impact', (e) => {
      for (let i = 0; i < N_DEER; i++) if (Math.hypot(this.dx[i] - e.point.x, this.dz[i] - e.point.z) < 40) this.dalert[i] = 3;
    });
  }

  debug() {
    return {
      active: this.deerVisible, visible: this.deer.visible,
      deer: N_DEER, foxes: N_FOX, herons: N_HERON,
      fed: this.fed >= 0 && this.game.time < this.fedUntil, injured: this.injured,
      loaded: this.loaded, tod: +this.game.gfx.timeOfDay.toFixed(2),
    };
  }

  private ground(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* flat fallback */ }
    return 0.2;
  }
  private waterY(x: number, z: number): number {
    try { const y = this.game.city.waterLevel(x, z); if (y !== null && Number.isFinite(y)) return y; } catch { /* dry */ }
    return this.ground(x, z);
  }
  private isWater(x: number, z: number): boolean { try { return this.game.city.isWater(x, z); } catch { return false; } }
  private nearHome(x: number, z: number, homes: [number, number][], d: number) {
    for (const h of homes) if (Math.hypot(x - h[0], z - h[1]) <= d) return true;
    return false;
  }
  private place(mesh: THREE.InstancedMesh, i: number, x: number, z: number, yaw: number, pitch: number, roll: number, y: number, s: number) {
    this.euler.set(pitch, yaw, roll, 'YXZ'); this.quat.setFromEuler(this.euler);
    this.pos.set(x, y, z); this.scl.set(s, s, s);
    this.mat.compose(this.pos, this.quat, this.scl); mesh.setMatrixAt(i, this.mat);
  }
  private steer(i: number, xs: Float32Array, zs: Float32Array, yaws: Float32Array, tx: number, tz: number, speed: number, dt: number) {
    const dx = tx - xs[i], dz = tz - zs[i], d = Math.hypot(dx, dz) || 1;
    const step = Math.min(d, speed * dt);
    xs[i] += (dx / d) * step; zs[i] += (dz / d) * step;
    const want = Math.atan2(dx, dz);
    let dy = want - yaws[i]; dy = Math.atan2(Math.sin(dy), Math.cos(dy));
    yaws[i] += dy * Math.min(1, 7 * dt);
    return d - step;
  }
  private pick(x: number, z: number, hx: number, hz: number, r: number): [number, number] {
    for (let k = 0; k < 5; k++) {
      const a = Math.random() * Math.PI * 2, rr = Math.random() * r;
      const nx = hx + Math.cos(a) * rr, nz = hz + Math.sin(a) * rr;
      if (!this.isWater(nx, nz)) return [nx, nz];
    }
    return [x, z];
  }

  private updateDeer(dt: number, t: number, px: number, pz: number) {
    for (let i = 0; i < N_DEER; i++) {
      const isFed = i === this.fed && t < this.fedUntil;
      const hurt = i === this.injured;
      if (isFed) {
        const f = this.game.player.facing;
        const tx = px - Math.sin(f) * 3, tz = pz - Math.cos(f) * 3;
        const left = this.steer(i, this.dx, this.dz, this.dyaw, tx, tz, 5, dt);
        this.place(this.deer, i, this.dx[i], this.dz[i], this.dyaw[i], left > 0.4 ? Math.abs(Math.sin(t * 7 + this.dphase[i])) * 0.05 : 0, Math.sin(t * 6 + this.dphase[i]) * 0.05, this.ground(this.dx[i], this.dz[i]), 1);
        continue;
      }
      if (t >= this.fedUntil && i === this.fed) this.fed = -1;
      // fast vehicle within 8 m -> dart away; alert lifts the head
      let flee = false;
      for (const v of this.game.vehicles) {
        if (!v.destroyed && Math.abs(v.speed) > 8 && Math.hypot(v.position.x - this.dx[i], v.position.z - this.dz[i]) < 8) { flee = true; break; }
      }
      if (flee && !hurt) {
        const a = Math.atan2(this.dz[i] - pz, this.dx[i] - px) + (Math.random() - 0.5) * 1.2;
        this.dtx[i] = this.dx[i] + Math.cos(a) * 26; this.dtz[i] = this.dz[i] + Math.sin(a) * 26;
        this.dmode[i] = 2; this.dspeed[i] = 6.5; this.dwait[i] = 0;
      }
      if (this.dalert[i] > 0) { this.dalert[i] -= dt; this.dmode[i] = 0; this.dwait[i] = Math.max(this.dwait[i], 1); }
      if (this.dmode[i] === 0) {
        this.dwait[i] -= dt;
        const graze = Math.sin(t * 1.6 + this.dphase[i]) > 0.6 && this.dalert[i] <= 0;
        this.place(this.deer, i, this.dx[i], this.dz[i], this.dyaw[i], graze ? 0.5 : 0, Math.sin(t * 1.1 + this.dphase[i] * 2) * 0.04, this.ground(this.dx[i], this.dz[i]), 1);
        if (this.dwait[i] <= 0) {
          const [nx, nz] = this.pick(this.dx[i], this.dz[i], this.dhx[i], this.dhz[i], hurt ? 6 : 18);
          this.dtx[i] = nx; this.dtz[i] = nz; this.dmode[i] = 1; this.dspeed[i] = hurt ? 0.7 : 1.3;
        }
        continue;
      }
      const left = this.steer(i, this.dx, this.dz, this.dyaw, this.dtx[i], this.dtz[i], this.dspeed[i], dt);
      const limp = hurt ? Math.abs(Math.sin(t * 7 + this.dphase[i])) * 0.14 : 0;
      this.place(this.deer, i, this.dx[i], this.dz[i], this.dyaw[i], Math.abs(Math.sin(t * 7 + this.dphase[i])) * 0.05, limp, this.ground(this.dx[i], this.dz[i]), 1);
      if (left < 0.6) {
        this.dmode[i] = 0;
        this.dwait[i] = hurt ? 3 + Math.random() * 5 : 2 + Math.random() * 6;
      }
    }
    this.deer.instanceMatrix.needsUpdate = true;
  }

  private updateFoxes(dt: number, t: number, px: number, pz: number) {
    for (let i = 0; i < N_FOX; i++) {
      if (this.fmode[i] === 3) {
        this.fwait[i] -= dt;
        this.place(this.foxes, i, this.fx[i], this.fz[i], this.fyaw[i], Math.sin(t * 2 + this.fphase[i]) > 0.9 ? -0.3 : 0, 0, this.ground(this.fx[i], this.fz[i]), 1);
        if (this.fwait[i] <= 0) this.fmode[i] = 0;
        continue;
      }
      if (this.fmode[i] === 0) {
        this.fwait[i] -= dt;
        if (Math.hypot(px - this.fx[i], pz - this.fz[i]) < 4) {
          const a = Math.atan2(this.fz[i] - pz, this.fx[i] - px);
          this.ftx[i] = this.fx[i] + Math.cos(a) * 18; this.ftz[i] = this.fz[i] + Math.sin(a) * 18;
          this.fmode[i] = 2; this.fspeed[i] = 7;
        } else if (this.fwait[i] <= 0) {
          if (Math.random() < 0.55) { // stalk: creep toward a prey point, circling
            const [nx, nz] = this.pick(this.fx[i], this.fz[i], this.fhx[i], this.fhz[i], 24);
            this.ftx[i] = nx; this.ftz[i] = nz; this.fmode[i] = 1; this.fspeed[i] = 1.1;
          } else {
            const [nx, nz] = this.pick(this.fx[i], this.fz[i], this.fhx[i], this.fhz[i], 14);
            this.ftx[i] = nx; this.ftz[i] = nz; this.fmode[i] = 1; this.fspeed[i] = 2.2;
          }
        } else {
          this.place(this.foxes, i, this.fx[i], this.fz[i], this.fyaw[i], Math.sin(t * 1.8 + this.fphase[i]) > 0.93 ? -0.35 : 0, 0, this.ground(this.fx[i], this.fz[i]), 1);
          continue;
        }
      }
      let speed = this.fspeed[i];
      if (this.fmode[i] === 1) { // stalk: orbit the prey point, then dart
        const a = t * 0.7 + this.fphase[i];
        this.ftx[i] = this.ftx[i] + Math.cos(a) * 0.02; this.ftz[i] = this.ftz[i] + Math.sin(a) * 0.02;
        speed = 1.1;
        if (Math.hypot(this.fx[i] - this.ftx[i], this.fz[i] - this.ftz[i]) < 4) { this.fmode[i] = 2; this.fspeed[i] = 7.5; }
      }
      const left = this.steer(i, this.fx, this.fz, this.fyaw, this.ftx[i], this.ftz[i], speed, dt);
      this.place(this.foxes, i, this.fx[i], this.fz[i], this.fyaw[i], Math.abs(Math.sin(t * 9 + this.fphase[i])) * 0.06, 0, this.ground(this.fx[i], this.fz[i]), 1);
      if (left < 0.6) {
        this.fmode[i] = 3; this.fwait[i] = 2 + Math.random() * 5;
        if (this.fmode[i] === 2 || speed > 5) this.fwait[i] = 1.5;
      }
    }
    this.foxes.instanceMatrix.needsUpdate = true;
  }

  private updateHerons(dt: number, t: number) {
    for (let i = 0; i < N_HERON; i++) {
      const home = HERON_SPOTS[i];
      if (this.hmode[i] === 1) { // dip
        this.hwait[i] -= dt;
        this.place(this.herons, i, this.hx[i], this.hz[i], this.hyaw[i], -0.45, 0, this.waterY(this.hx[i], this.hz[i]) + 0.1, 1);
        if (this.hwait[i] <= 0) { this.hmode[i] = 0; this.hwait[i] = 4 + Math.random() * 8; }
        continue;
      }
      if (this.hmode[i] === 2) { // preen
        this.hwait[i] -= dt;
        this.place(this.herons, i, this.hx[i], this.hz[i], this.hyaw[i], 0, Math.sin(t * 3 + this.hphase[i]) * 0.18, this.waterY(this.hx[i], this.hz[i]) + 0.1, 1);
        if (this.hwait[i] <= 0) { this.hmode[i] = 0; this.hwait[i] = 3 + Math.random() * 6; }
        continue;
      }
      this.hwait[i] -= dt;
      const left = this.steer(i, this.hx, this.hz, this.hyaw, this.htx[i], this.htz[i], 0.55, dt);
      const hop = left > 0.3 ? Math.abs(Math.sin(t * 4 + this.hphase[i])) * 0.05 : 0;
      this.place(this.herons, i, this.hx[i], this.hz[i], this.hyaw[i], 0, Math.sin(t * 0.9 + this.hphase[i]) * 0.03, this.waterY(this.hx[i], this.hz[i]) + 0.1 + hop, 1);
      if (left < 0.5) {
        const r = Math.random();
        if (r < 0.4) { this.hmode[i] = 1; this.hwait[i] = 1.4; }
        else if (r < 0.6) { this.hmode[i] = 2; this.hwait[i] = 2.5; }
        else {
          const a = Math.random() * Math.PI * 2, rr = 3 + Math.random() * 10;
          this.htx[i] = home[0] + Math.cos(a) * rr; this.htz[i] = home[1] + Math.sin(a) * rr;
          this.hwait[i] = 2 + Math.random() * 4;
        }
      }
    }
    this.herons.instanceMatrix.needsUpdate = true;
  }

  update(dt: number) {
    if (dt <= 0) return;
    const tod = this.game.gfx.timeOfDay, t = this.game.time, p = this.game.player.position;
    if (tod < START || tod >= END) {
      this.deer.visible = this.foxes.visible = this.herons.visible = false;
      this.deerVisible = false; this.hint.style.opacity = '0';
      return;
    }
    const deerNear = this.nearHome(p.x, p.z, HERDS, MAX_DIST) || (this.fed >= 0 && t < this.fedUntil);
    const foxNear = this.nearHome(p.x, p.z, FOX_HOMES, MAX_DIST);
    const heronNear = HERON_SPOTS.some((s) => Math.hypot(p.x - s[2], p.z - s[3]) <= MAX_DIST);
    this.deer.visible = deerNear; this.foxes.visible = foxNear; this.herons.visible = heronNear;
    this.deerVisible = deerNear || foxNear || heronNear;
    if (!this.deerVisible) { this.hint.style.opacity = '0'; return; }
    if (!this.announced) {
      this.announced = true;
      this.game.bus.emit('toast', { big: 'OUTSKIRTS WILDLIFE', small: 'Deer graze east of the city — press E with 5 dollars to feed one' });
    }
    // injured deer spawns every 20 real minutes
    if (this.injured < 0 && t >= this.injuredNext) {
      let pick = -1;
      for (let k = 0; k < 6 && pick < 0; k++) {
        const c = Math.floor(Math.random() * N_DEER);
        if (c !== this.fed) pick = c;
      }
      if (pick >= 0) {
        this.injured = pick;
        if (Math.hypot(p.x - this.dx[pick], p.z - this.dz[pick]) <= MAX_DIST)
          this.game.bus.emit('toast', { big: 'INJURED DEER', small: 'A limping deer needs help — hold E beside it (red blip)' });
      }
      this.injuredNext = t + INJURED_EVERY;
    }
    if (deerNear) this.updateDeer(dt, t, p.x, p.z);
    if (foxNear) this.updateFoxes(dt, t, p.x, p.z);
    if (heronNear) this.updateHerons(dt, t);
    if (this.injured >= 0) this.game.frameBlips.push({ x: this.dx[this.injured], z: this.dz[this.injured], color: '#ff5040', size: 2 });
    // bandage (hold E) takes priority over feeding
    let action = '';
    let nearInjured = this.injured >= 0 && !this.game.player.vehicle && Math.hypot(p.x - this.dx[this.injured], p.z - this.dz[this.injured]) < 4.5;
    if (nearInjured) {
      if (this.game.input.down('KeyE')) {
        this.hold += dt;
        action = `BANDAGING... ${Math.min(3, this.hold).toFixed(1)} / ${BANDAGE_SECS}s — hold E`;
        if (this.hold >= BANDAGE_SECS) {
          this.game.bus.emit('cash', { amount: BANDAGE_PAY, reason: 'bandaged injured deer' });
          this.game.bus.emit('toast', { big: 'DEER SAVED', small: `Bandaged and limping away. +${BANDAGE_PAY} dollars` });
          this.injured = -1; this.hold = 0; this.injuredNext = t + INJURED_EVERY;
        }
      } else { this.hold = Math.max(0, this.hold - dt * 2); action = `Hold E to bandage the injured deer · +${BANDAGE_PAY} dollars`; }
    } else {
      this.hold = 0;
      let nearDeer = -1, nd = 4;
      if (!this.game.player.vehicle) for (let i = 0; i < N_DEER; i++) {
        if (i === this.fed || i === this.injured) continue;
        const d = Math.hypot(p.x - this.dx[i], p.z - this.dz[i]);
        if (d < nd) { nd = d; nearDeer = i; }
      }
      if (nearDeer >= 0) action = `E — Feed the deer · ${FEED_COST} dollars`;
      else if (this.fed >= 0 && t < this.fedUntil) action = 'The fed deer settles beside you';
      if (nearDeer >= 0 && this.game.input.pressed('KeyE')) {
        if (this.game.player.cash < FEED_COST) this.game.bus.emit('toast', { big: 'WILD SNACKS', small: `Feeding a deer costs ${FEED_COST} dollars` });
        else {
          this.fed = nearDeer; this.fedUntil = t + FED_SECS;
          this.game.bus.emit('cash', { amount: -FEED_COST, reason: 'deer feed' });
          this.game.bus.emit('toast', { big: 'FRIENDLY DEER', small: 'It stays beside you for 2 minutes' });
        }
      }
    }
    this.hint.textContent = action;
    this.hint.style.opacity = action ? '1' : '0';
    let ni = -1, nd = Infinity;
    for (let i = 0; i < N_DEER; i++) { const d = Math.hypot(p.x - this.dx[i], p.z - this.dz[i]); if (d < nd) { nd = d; ni = i; } }
    if (ni >= 0) this.position.set(this.dx[ni], this.ground(this.dx[ni], this.dz[ni]), this.dz[ni]);
    else this.position.set(p.x, p.y, p.z);
  }
}

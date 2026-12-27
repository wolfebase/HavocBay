import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import * as LY from '../world/Layout';
import { LAKE } from '../world/Parks';

/** Ambient wildlife, 2 draw calls in total: pigeons on plazas / parks (scatter when the player or a car comes within 8 m)
 *  and seagulls circling the beach and pier. Everything lives in two InstancedMeshes, positions are plain typed arrays. */
const NP = 48, NG = 24, SCARE2 = 64;
const rnd = (a: number, b: number) => a + Math.random() * (b - a);

function tint(g: THREE.BufferGeometry, c: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count, col = new THREE.Color(c), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = col.r; a[i * 3 + 1] = col.g; a[i * 3 + 2] = col.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
const flat = (g: THREE.BufferGeometry) => { const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n; };

function pigeonGeo(): THREE.BufferGeometry {
  const body = new THREE.SphereGeometry(0.09, 8, 6); body.scale(1, 0.85, 1.6); body.translate(0, 0.13, 0);
  const head = new THREE.SphereGeometry(0.045, 6, 5); head.translate(0, 0.2, 0.13);
  const tail = new THREE.BoxGeometry(0.07, 0.015, 0.1); tail.translate(0, 0.14, -0.17);
  const legs = new THREE.BoxGeometry(0.05, 0.07, 0.02); legs.translate(0, 0.035, 0);
  return mergeGeometries([tint(flat(body), 0x8d909b), tint(flat(head), 0x4f5a72), tint(flat(tail), 0x5b5e68), tint(flat(legs), 0xc58a8a)])!;
}
function gullGeo(): THREE.BufferGeometry {
  const body = new THREE.SphereGeometry(0.11, 8, 6); body.scale(1, 0.8, 2.6); body.translate(0, 0, 0);
  const head = new THREE.SphereGeometry(0.06, 6, 5); head.translate(0, 0.03, 0.3);
  const wing = (s: number) => {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array([0, 0, 0.18, 0, 0, -0.14, s * 0.95, 0.16, -0.08, 0, 0, 0.18, s * 0.95, 0.16, -0.08, s * 0.98, 0.16, 0.06]), 3));
    g.computeVertexNormals();
    return g;
  };
  const tip = (s: number) => {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array([s * 0.7, 0.12, -0.1, s * 0.96, 0.16, -0.08, s * 0.7, 0.12, 0.05, s * 0.96, 0.16, -0.08, s * 0.98, 0.16, 0.06, s * 0.7, 0.12, 0.05]), 3));
    g.computeVertexNormals();
    return g;
  };
  const tail = new THREE.BoxGeometry(0.1, 0.01, 0.14); tail.translate(0, 0, -0.34);
  return mergeGeometries([tint(flat(body), 0xf4f4f2), tint(flat(head), 0xf4f4f2), tint(wing(1), 0xe9eaec), tint(wing(-1), 0xe9eaec), tint(tip(1), 0x35373d), tint(tip(-1), 0x35373d), tint(flat(tail), 0xdfe0e2)])!;
}

export class Animals implements System {
  private pigeons: THREE.InstancedMesh;
  private gulls: THREE.InstancedMesh;
  // pigeons: ground x,y,z + state (0 ground, 1 flying, 2 hidden)
  private px = new Float32Array(NP); private py = new Float32Array(NP); private pz = new Float32Array(NP);
  private pst = new Uint8Array(NP); private pt = new Float32Array(NP); private pT = new Float32Array(NP);
  private ph = new Float32Array(NP); private pdx = new Float32Array(NP); private pdz = new Float32Array(NP);
  private pph = new Float32Array(NP); private pgy = new Float32Array(NP);
  private flock: { x: number; z: number; ok: boolean }[] = [];
  // gulls
  private gc: { x: number; z: number }[] = [];
  private gci = new Uint8Array(NG); private gr = new Float32Array(NG); private ga = new Float32Array(NG); private gw = new Float32Array(NG);
  private gth = new Float32Array(NG); private gph = new Float32Array(NG);
  private t = 0;
  private slow = 0;
  private m = new THREE.Matrix4(); private q = new THREE.Quaternion(); private e = new THREE.Euler(0, 0, 0, 'YXZ');
  private pos = new THREE.Vector3(); private sc = new THREE.Vector3(1, 1, 1);

  constructor(private game: Game) {
    const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.9, side: THREE.DoubleSide });
    this.pigeons = new THREE.InstancedMesh(pigeonGeo(), mat, NP);
    this.gulls = new THREE.InstancedMesh(gullGeo(), mat, NG);
    for (const im of [this.pigeons, this.gulls]) { im.frustumCulled = false; im.castShadow = false; im.receiveShadow = false; im.instanceMatrix.setUsage(THREE.DynamicDrawUsage); game.gfx.scene.add(im); }
    for (let i = 0; i < NP / 8; i++) this.flock.push({ x: 0, z: 0, ok: false });
    for (let i = 0; i < NP; i++) { this.pst[i] = 2; this.pph[i] = Math.random() * 6.28; }
    // gull orbit centres along the shore and over the pier head
    for (const x of [-330, -180, -40, 90, 230, 360]) this.gc.push({ x, z: LY.shoreZ(x) + rnd(-10, 30) });
    this.gc.push({ x: LY.PIER.x, z: LY.PIER.z1 - 20 });
    for (let i = 0; i < NG; i++) {
      this.gci[i] = i % this.gc.length;
      this.gr[i] = rnd(10, 38); this.ga[i] = rnd(14, 34); this.gw[i] = (Math.random() < 0.5 ? -1 : 1) * rnd(6, 9) / this.gr[i];
      this.gth[i] = Math.random() * 6.28; this.gph[i] = Math.random() * 6.28;
    }
    (game as any).animals = this;
  }

  update(dt: number) {
    const g = this.game;
    if (!g.started) return;
    this.t += dt;
    const h = g.gfx.timeOfDay, pp = g.player.position;
    this.updatePigeons(dt, pp, h >= 5.5 && h < 20.5 && g.gfx.wx.rain < 0.6);
    this.updateGulls(dt, pp, h >= 6 && h < 20 && g.gfx.wx.rain < 0.8);
  }

  // ------------------------------------------------------------------ pigeons
  private pickFlock(i: number, pp: THREE.Vector3) {
    const city = this.game.city, f = this.flock[i];
    const list = city.parks.filter((k) => Math.hypot(k.x - pp.x, k.z - pp.z) < 150);
    f.ok = false;
    if (!list.length) return;
    for (let n = 0; n < 6; n++) {
      const k = list[(Math.random() * list.length) | 0], x = k.x + rnd(-20, 20), z = k.z + rnd(-20, 20);
      if (city.isWater(x, z) || Math.hypot(x - LAKE.x, z - LAKE.z) < LAKE.r + 2) continue;
      const d = Math.hypot(x - pp.x, z - pp.z);
      if (d < 20) continue;
      f.x = x; f.z = z; f.ok = true;
      return;
    }
  }

  private updatePigeons(dt: number, pp: THREE.Vector3, active: boolean) {
    const g = this.game, city = g.city;
    this.slow -= dt;
    const relocate = this.slow <= 0;
    if (relocate) this.slow = 1.5;
    const vs = g.vehicles;
    for (let i = 0; i < NP; i++) {
      const fi = i >> 3, f = this.flock[fi];
      if (relocate && i % 8 === 0 && (!f.ok || Math.hypot(f.x - pp.x, f.z - pp.z) > 160 || !active)) { if (active) this.pickFlock(fi, pp); else f.ok = false; }
      let st = this.pst[i];
      if (st === 2) {
        if (active && f.ok && relocate) {
          this.px[i] = f.x + rnd(-3.5, 3.5); this.pz[i] = f.z + rnd(-3.5, 3.5);
          this.pgy[i] = Math.max(city.heightAt(this.px[i], this.pz[i]), 0.1); this.py[i] = this.pgy[i];
          this.pst[i] = 0; this.ph[i] = Math.random() * 6.28; this.pdx[i] = 0; this.pdz[i] = 0;
          st = 0;
        } else { this.hide(this.pigeons, i); continue; }
      } else if ((!f.ok && relocate && st === 0) || (!active && st === 0 && relocate)) { this.pst[i] = 2; this.hide(this.pigeons, i); continue; }

      const dx = this.px[i] - pp.x, dz = this.pz[i] - pp.z, d2 = dx * dx + dz * dz;
      if (st === 0) {
        let tx = 0, tz = 0, hit = d2 < SCARE2 && Math.abs(this.py[i] - pp.y) < 4;
        if (hit) { tx = dx; tz = dz; }
        else if (d2 < 2500) for (const v of vs) {
          if (v.destroyed || Math.abs(v.speed) < 2) continue;
          const vp = v.position, vx = this.px[i] - vp.x, vz = this.pz[i] - vp.z;
          if (vx * vx + vz * vz < SCARE2) { hit = true; tx = vx; tz = vz; break; }
        }
        if (hit) {
          // takeoff: up and away, lands 8-20 m off
          const a = Math.atan2(tx, tz) + rnd(-0.9, 0.9), sp = rnd(5, 8), T = rnd(2.2, 4.2);
          this.pst[i] = 1; this.pt[i] = 0; this.pT[i] = T; this.ph[i] = a; this.pdx[i] = Math.sin(a) * sp; this.pdz[i] = Math.cos(a) * sp;
        } else {
          // peck / strut
          this.pt[i] -= dt;
          if (this.pt[i] <= 0) {
            this.pt[i] = rnd(0.6, 2.5);
            const mv = Math.random() < 0.5;
            const a = Math.random() * 6.28;
            this.pdx[i] = mv ? Math.sin(a) * 0.35 : 0; this.pdz[i] = mv ? Math.cos(a) * 0.35 : 0;
            if (mv) this.ph[i] = a;
          }
          const nx = this.px[i] + this.pdx[i] * dt, nz = this.pz[i] + this.pdz[i] * dt;
          if (Math.hypot(nx - f.x, nz - f.z) < 7 || !f.ok) { this.px[i] = nx; this.pz[i] = nz; }
        }
      } else if (st === 1) {
        this.pt[i] += dt;
        const k = this.pt[i] / this.pT[i];
        this.px[i] += this.pdx[i] * dt; this.pz[i] += this.pdz[i] * dt;
        this.py[i] = this.pgy[i] + 7 * Math.sin(Math.PI * Math.min(1, k)) * (1 - 0.3 * k) + 0.2;
        if (k >= 1 && !city.isWater(this.px[i], this.pz[i])) {
          this.pgy[i] = Math.max(city.heightAt(this.px[i], this.pz[i]), 0.1); this.py[i] = this.pgy[i];
          this.pst[i] = 0; this.pt[i] = 0; this.pdx[i] = 0; this.pdz[i] = 0;
        } else if (k >= 1) this.pT[i] += 1.2;
      }
      // pose
      const fly = this.pst[i] === 1;
      const peck = !fly && this.pdx[i] === 0 ? 0.7 * Math.max(0, Math.sin(this.t * 9 + this.pph[i])) : 0;
      const flap = fly ? 1 + 0.25 * Math.sin(this.t * 38 + this.pph[i]) : 1;
      this.e.set(fly ? -0.45 : peck, this.ph[i], 0);
      this.q.setFromEuler(this.e);
      this.sc.set(fly ? 1.6 : 1, flap, fly ? 1.2 : 1);
      this.pos.set(this.px[i], this.py[i], this.pz[i]);
      this.m.compose(this.pos, this.q, this.sc);
      this.pigeons.setMatrixAt(i, this.m);
    }
    this.pigeons.instanceMatrix.needsUpdate = true;
  }

  private hide(im: THREE.InstancedMesh, i: number) {
    this.m.makeScale(0, 0, 0);
    im.setMatrixAt(i, this.m);
    im.instanceMatrix.needsUpdate = true;
  }

  // ------------------------------------------------------------------ gulls
  private updateGulls(dt: number, pp: THREE.Vector3, active: boolean) {
    let near = false;
    if (active && pp.z > 250) for (const c of this.gc) if (Math.hypot(c.x - pp.x, c.z - pp.z) < 320) { near = true; break; }
    this.gulls.visible = near;
    if (!near) return;
    for (let i = 0; i < NG; i++) {
      const c = this.gc[this.gci[i]];
      this.gth[i] += this.gw[i] * dt;
      const th = this.gth[i], r = this.gr[i], sgn = Math.sign(this.gw[i]);
      const x = c.x + Math.cos(th) * r, z = c.z + Math.sin(th) * r;
      const y = this.ga[i] + Math.sin(this.t * 0.6 + this.gph[i]) * 2.2;
      // tangent heading (model faces +Z), banked into the turn
      const hx = -Math.sin(th) * sgn, hz = Math.cos(th) * sgn;
      this.e.set(Math.sin(this.t * 0.8 + this.gph[i]) * 0.08, Math.atan2(hx, hz), -sgn * 0.45);
      this.q.setFromEuler(this.e);
      this.pos.set(x, y, z);
      this.sc.set(1, 1, 1);
      this.m.compose(this.pos, this.q, this.sc);
      this.gulls.setMatrixAt(i, this.m);
    }
    this.gulls.instanceMatrix.needsUpdate = true;
  }
}

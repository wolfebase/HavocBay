import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import { groundAt } from '../ai/Cover';
import { mats } from '../render/Mats';
import { TURBINES, MOUNT, LAKE, DAM, FARMSTEADS, ROADS, sampleCurve } from './RuralLayout';

/** The country at night (S1401): one THREE.Points draw for every farm window, street lamp,
 *  turbine blinker, camp fire and boat lamp outside the city, plus one InstancedMesh draw
 *  for slow cars creeping the Bayline Ring. Heights come from groundAt (raycast, falls back
 *  to city.heightAt). Off by day: the whole group hides when gfx.night drops. */

const WARM = 0xffc36a, WARM2 = 0xff9a3c, COOL = 0xcfe4ff, RED = 0xff2a22, GREEN = 0x3dff7a, FIRE = 0xff7a2a;
const CAMPFIRE = { x: DAM.x + DAM.w / 2 + 14, z: DAM.z }; // dam-east pad, by the reservoir
const CARS = 5;
const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _e = new THREE.Euler();
const _v = new THREE.Vector3();
const _s = new THREE.Vector3(1, 1, 1);

interface Light { x: number; y: number; z: number; color: number; kind: number; phase: number; size: number; }

function rng(seed: number) {
  let s = seed >>> 0;
  return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
}

export class CountryLights implements System {
  static anchor = { x: 700, z: -600, r: 1300 };
  private group = new THREE.Group();
  private points!: THREE.Points;
  private pointMat!: THREE.ShaderMaterial;
  private cars!: THREE.InstancedMesh;
  private disposed = false;
  private night = false;
  private shown = false;
  private lastUTime = -1;
  private lastUNight = -1;
  private lastUScale = -1;
  private clusters: { x: number; z: number }[] = [];
  private lightXZ: number[] = [];
  private fireCd = 0;
  private blip: Blip = { x: CAMPFIRE.x, z: CAMPFIRE.z, color: '#ff7a2a', size: 9 };
  private path: [number, number][] = []; // Bayline Ring, resampled
  private carSeg: number[] = [];
  private carT: number[] = [];
  private carSpeed: number[] = [];
  private carDir: number[] = [];

  constructor(private game: Game) {
    (game as any).countryLights = this;
    this.group.name = 'country-lights';
    this.group.visible = false;
    game.gfx.scene.add(this.group);
    const rand = rng(1401);
    const lights: Light[] = [];
    const add = (x: number, z: number, dy: number, color: number, kind: number, size = 3.2) => {
      const y = this.ground(x, z) + dy;
      if (Number.isFinite(y)) lights.push({ x, y, z, color, kind, phase: rand(), size });
    };
    // Sandpiper village: houses with warm windows around the green + lamps along the lane.
    for (let i = 0; i < 14; i++) {
      const x = 1010 + rand() * 220, z = 228 + rand() * 64;
      const n = 2 + Math.floor(rand() * 3);
      for (let w = 0; w < n; w++) add(x + (rand() - 0.5) * 7, z + (rand() - 0.5) * 5, 1.4 + rand() * 1.2, rand() < 0.7 ? WARM : WARM2, 0, 2.6);
    }
    for (let x = 972; x <= 1225; x += 38) add(x + (rand() - 0.5) * 6, 260 + (rand() < 0.5 ? -7 : 7), 4.2, COOL, 3, 3.6);
    // Farmsteads + Harrow yard: windows, barn light, silo lamp.
    for (const f of FARMSTEADS) {
      for (let w = 0; w < 4; w++) add(f.x + (rand() - 0.5) * 10, f.z + (rand() - 0.5) * 8, 1.6 + rand() * 1.4, WARM, 0, 3);
      add(f.x + 6, f.z - 4, 3.4, WARM2, 0, 3.4);
    }
    for (let w = 0; w < 5; w++) add(1040 + (rand() - 0.5) * 18, -150 + (rand() - 0.5) * 12, 2 + rand() * 1.5, WARM, 0, 3);
    add(1056, -164, 16.5, COOL, 3, 2.6); add(1056, -170, 16.5, COOL, 3, 2.6);
    for (let i = 0; i < 8; i++) {
      const x = 1020 + rand() * 480, z = -400 + rand() * 800;
      for (let w = 0; w < 3; w++) add(x + (rand() - 0.5) * 8, z + (rand() - 0.5) * 6, 1.5 + rand(), WARM, 0, 2.6);
    }
    // Gullwing Fuel + Starlite Diner: warm windows, cool canopy lights.
    for (let w = 0; w < 6; w++) add(1040 + (rand() - 0.5) * 20, 140 + (rand() - 0.5) * 12, 2 + rand(), w % 2 ? COOL : WARM2, 0, 3.2);
    add(1040, 132, 4.6, COOL, 3, 3.6); add(1060, 132, 4.6, COOL, 3, 3.6);
    // Wind turbines: red aviation blinkers + a nacelle lamp each.
    for (const [x, z] of TURBINES) {
      add(x, z, 73.5, RED, 1, 4.2);
      add(x + 3, z, 46, WARM, 0, 2.6);
    }
    // Mount Havoc kiosk + radio mast.
    add(MOUNT.x - 16, MOUNT.z - 14, 2.2, WARM, 0, 3.2);
    add(MOUNT.x - 16, MOUNT.z - 14, 2.6, WARM2, 0, 2.6);
    add(MOUNT.x + 20, MOUNT.z + 16, 62.5, RED, 5, 4);
    // Quarry plant floodlights.
    add(1220, -885, 14.5, COOL, 3, 4); add(1180, -945, 14.5, COOL, 3, 4); add(1280, -945, 14.5, COOL, 3, 4);
    // Camp fire + tents on the dam-east pad, dam crest lamp.
    add(CAMPFIRE.x, CAMPFIRE.z, 0.7, FIRE, 2, 5);
    add(CAMPFIRE.x + 5, CAMPFIRE.z + 4, 1.6, WARM, 0, 2.8);
    add(CAMPFIRE.x - 5, CAMPFIRE.z + 5, 1.6, WARM, 0, 2.8);
    add(DAM.x, DAM.z, 4.2, COOL, 3, 3.6);
    // Reservoir boats + ring buoys (water level 28).
    for (const [bx, bz] of [[200, -1080], [280, -1110], [335, -1048], [235, -1062]] as [number, number][]) {
      const wl = this.water(bx, bz);
      if (wl !== null) lights.push({ x: bx, y: wl + 1.1, z: bz, color: WARM, kind: 4, phase: rand(), size: 3.4 });
    }
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2;
      lights.push({ x: LAKE.x + Math.cos(a) * LAKE.rx * 0.92, y: LAKE.level + 0.5, z: LAKE.z + Math.sin(a) * LAKE.rz * 0.92, color: i % 2 ? GREEN : RED, kind: 1, phase: i / 8, size: 3 });
    }
    // Boats with lamps in the bay (west sea).
    for (const [bx, bz] of [[-1150, -200], [-1250, 100], [-1000, 400], [-1350, -450]] as [number, number][]) {
      const wl = this.water(bx, bz);
      if (wl !== null) lights.push({ x: bx, y: wl + 1.3, z: bz, color: WARM, kind: 4, phase: rand(), size: 3.6 });
    }
    // Lighthouse keeper cottage.
    add(1276, 770, 2.2, WARM, 0, 3); add(1278, 768, 2.4, WARM2, 0, 2.8);
    // Street lamps every ~55 m along the Bayline Ring, both sides alternating.
    const ring = ROADS.find((r) => r.name === 'Bayline Ring');
    if (ring) {
      this.path = sampleCurve(ring.pts, 55);
      for (let i = 0; i < this.path.length - 1; i++) {
        const [ax, az] = this.path[i], [bx, bz] = this.path[i + 1];
        const len = Math.hypot(bx - ax, bz - az); if (len < 1) continue;
        const side = i % 2 ? 11 : -11;
        add((ax + bx) / 2 - ((bz - az) / len) * side, (az + bz) / 2 + ((bx - ax) / len) * side, 4.4, COOL, 3, 3.4);
      }
    }
    this.buildPoints(lights);
    this.buildCars(rand);
  }

  private ground(x: number, z: number): number {
    try {
      const base = this.game.city.heightAt(x, z);
      return groundAt(this.game, x, z, base);
    } catch { try { return this.game.city.heightAt(x, z); } catch { return 0; } }
  }

  private water(x: number, z: number): number | null {
    try { return this.game.city.waterLevel(x, z); } catch { return null; }
  }

  private buildPoints(lights: Light[]) {
    // Cluster lit points into 200 m buckets (mean position) so update() can
    // sleep cheaply: one scan of clusters, not of every light, per frame.
    const buckets = new Map<string, { sx: number; sz: number; n: number }>();
    this.lightXZ = new Array<number>(lights.length * 2);
    lights.forEach((l, i) => {
      this.lightXZ[i * 2] = l.x; this.lightXZ[i * 2 + 1] = l.z;
      const key = Math.floor(l.x / 200) + ',' + Math.floor(l.z / 200);
      let b = buckets.get(key);
      if (!b) { b = { sx: 0, sz: 0, n: 0 }; buckets.set(key, b); }
      b.sx += l.x; b.sz += l.z; b.n++;
    });
    this.clusters = [];
    for (const b of buckets.values()) this.clusters.push({ x: b.sx / b.n, z: b.sz / b.n });
    const n = lights.length;
    const pos = new Float32Array(n * 3), col = new Float32Array(n * 3), ph = new Float32Array(n), kd = new Float32Array(n), sz = new Float32Array(n);
    const c = new THREE.Color();
    lights.forEach((l, i) => {
      pos[i * 3] = l.x; pos[i * 3 + 1] = l.y; pos[i * 3 + 2] = l.z;
      c.setHex(l.color); col[i * 3] = c.r; col[i * 3 + 1] = c.g; col[i * 3 + 2] = c.b;
      ph[i] = l.phase; kd[i] = l.kind; sz[i] = l.size;
    });
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
    geo.setAttribute('aPhase', new THREE.BufferAttribute(ph, 1));
    geo.setAttribute('aKind', new THREE.BufferAttribute(kd, 1));
    geo.setAttribute('aSize', new THREE.BufferAttribute(sz, 1));
    this.pointMat = new THREE.ShaderMaterial({
      transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
      uniforms: { uTime: { value: 0 }, uNight: { value: 0 }, uScale: { value: 280 } },
      vertexShader: `
        attribute vec3 color; attribute float aPhase; attribute float aKind; attribute float aSize;
        uniform float uTime; uniform float uNight; uniform float uScale;
        varying vec3 vCol; varying float vA;
        void main() {
          vec4 mv = modelViewMatrix * vec4(position, 1.0);
          float d = max(-mv.z, 1.0);
          gl_PointSize = clamp(aSize * uScale / d, 2.0, 30.0);
          float p = aPhase * 6.28318;
          float b = 1.0;
          if (aKind < 0.5) b = 0.85 + 0.15 * sin(uTime * 0.7 + p);
          else if (aKind < 1.5) b = 0.04 + 1.5 * pow(max(0.0, sin(uTime * 2.6 + p)), 8.0);
          else if (aKind < 2.5) b = 0.55 + 0.3 * sin(uTime * 11.0 + p) + 0.15 * sin(uTime * 23.0 + p * 2.0);
          else if (aKind < 3.5) b = 1.0;
          else if (aKind < 4.5) b = 0.9 + 0.1 * sin(uTime * 0.9 + p);
          else b = 0.04 + 1.5 * pow(max(0.0, sin(uTime * 1.5 + p)), 8.0);
          vCol = color * (1.35 * b);
          vA = clamp(b, 0.0, 1.0) * uNight;
          gl_Position = projectionMatrix * mv;
        }`,
      fragmentShader: `
        varying vec3 vCol; varying float vA;
        void main() {
          vec2 q = gl_PointCoord - 0.5;
          float a = smoothstep(0.5, 0.12, length(q)) * vA;
          if (a < 0.01) discard;
          gl_FragColor = vec4(vCol, a);
        }`,
    });
    this.points = new THREE.Points(geo, this.pointMat);
    this.points.frustumCulled = false;
    this.points.name = 'country-lights-points';
    this.group.add(this.points);
  }

  private buildCars(rand: () => number) {
    const geo = new THREE.SphereGeometry(0.38, 8, 6);
    this.cars = new THREE.InstancedMesh(geo, mats.basic({ color: 0xffffff }), CARS * 2);
    this.cars.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.cars.frustumCulled = false;
    this.cars.name = 'country-lights-cars';
    const head = new THREE.Color(0xfff2c8), tail = new THREE.Color(0xff3020);
    for (let i = 0; i < CARS; i++) {
      this.carSeg.push(Math.floor(rand() * Math.max(1, this.path.length - 1)));
      this.carT.push(rand());
      this.carSpeed.push(9 + rand() * 5);
      this.carDir.push(rand() < 0.5 ? 1 : -1);
      this.cars.setColorAt(i * 2, head);
      this.cars.setColorAt(i * 2 + 1, tail);
    }
    if (this.cars.instanceColor) this.cars.instanceColor.needsUpdate = true;
    this.group.add(this.cars);
  }

  private nearLitCluster(cam: { x: number; z: number }): boolean {
    let min2 = Infinity;
    for (let i = 0; i < this.clusters.length; i++) {
      const dx = cam.x - this.clusters[i].x, dz = cam.z - this.clusters[i].z;
      const d2 = dx * dx + dz * dz;
      if (d2 < min2) min2 = d2;
      if (min2 <= 600 * 600) return true;
    }
    // Ambiguous band only (a cluster centre is at most ~141 m from its lights):
    // never hide anything within 60 m of the camera, even if that cluster's
    // mean happens to sit just past 600 m.
    if (min2 > 760 * 760) return false;
    for (let i = 0; i < this.lightXZ.length; i += 2) {
      const dx = cam.x - this.lightXZ[i], dz = cam.z - this.lightXZ[i + 1];
      if (dx * dx + dz * dz <= 60 * 60) return true;
    }
    return false;
  }

  update(dt: number) {
    if (this.disposed) return;
    this.night = this.game.gfx.night > 0.03;
    if (!this.night || !this.nearLitCluster(this.game.gfx.camera.position)) {
      if (this.shown) {
        this.shown = false;
        this.group.visible = false;
        this.setCarMatrices(0);
        if (this.cars) this.cars.instanceMatrix.needsUpdate = true;
      }
      return;
    }
    if (!this.shown) { this.shown = true; this.group.visible = true; }
    const t = this.game.time;
    if (t !== this.lastUTime) { this.lastUTime = t; this.pointMat.uniforms.uTime.value = t; }
    const n = this.game.gfx.night;
    if (n !== this.lastUNight) { this.lastUNight = n; this.pointMat.uniforms.uNight.value = n; }
    const sc = 280 * this.game.gfx.renderer.getPixelRatio();
    if (sc !== this.lastUScale) { this.lastUScale = sc; this.pointMat.uniforms.uScale.value = sc; }
    this.stepCars(dt);
    this.cars.instanceMatrix.needsUpdate = true;
    this.fireCd -= dt;
    const p = this.game.player.position;
    const pd = Math.hypot(p.x - CAMPFIRE.x, p.z - CAMPFIRE.z);
    if (pd < 400) this.game.frameBlips.push(this.blip);
    if (!this.game.dead && !this.game.player.vehicle && pd < 7 && this.fireCd <= 0) {
      (this.game as any).interact?.offer({
        id: 'country-campfire', x: CAMPFIRE.x, y: 1, z: CAMPFIRE.z, r: 7, priority: 3,
        label: 'Warm up by the campfire - +10 HP',
        act: () => {
          this.game.player.health = Math.min(100, this.game.player.health + 10);
          this.fireCd = 60;
          this.game.hud.toast('WARMED UP', '+10 HP - the reservoir shore is quiet tonight');
        },
      });
    }
  }

  private setCarMatrices(_t: number) {
    if (!this.cars) return;
    for (let i = 0; i < CARS * 2; i++) _m.makeScale(0, 0, 0).setPosition(0, -100, 0), this.cars.setMatrixAt(i, _m);
  }

  private stepCars(dt: number) {
    if (this.path.length < 2) return;
    for (let i = 0; i < CARS; i++) {
      this.carT[i] += (this.carDir[i] * this.carSpeed[i] * dt) / 55;
      if (this.carT[i] >= 1) { this.carT[i] -= 1; this.carSeg[i] = (this.carSeg[i] + 1) % (this.path.length - 1); }
      if (this.carT[i] < 0) { this.carT[i] += 1; this.carSeg[i] = (this.carSeg[i] - 1 + this.path.length - 1) % (this.path.length - 1); }
      const s = this.path[this.carSeg[i]], e = this.path[this.carSeg[i] + 1];
      const fx = s[0] + (e[0] - s[0]) * this.carT[i], fz = s[1] + (e[1] - s[1]) * this.carT[i];
      const len = Math.hypot(e[0] - s[0], e[1] - s[1]) || 1;
      const dx = ((e[0] - s[0]) / len) * this.carDir[i], dz = ((e[1] - s[1]) / len) * this.carDir[i];
      const y = this.game.city.heightAt(fx, fz) + 0.7;
      _e.set(0, Math.atan2(dx, dz), 0); _q.setFromEuler(_e);
      for (let k = 0; k < 2; k++) {
        const off = k === 0 ? 2.2 : -2.2;
        _v.set(fx + dx * off, y, fz + dz * off);
        _m.compose(_v, _q, _s);
        this.cars.setMatrixAt(i * 2 + k, _m);
      }
    }
  }

  debug() {
    return { active: this.night, visible: this.group.visible, lights: this.points ? this.points.geometry.attributes.position.count : 0, cars: CARS, tod: +this.game.gfx.timeOfDay.toFixed(2) };
  }

  dispose() {
    this.disposed = true;
    this.game.gfx.scene.remove(this.group);
    this.points?.geometry.dispose();
    this.pointMat?.dispose();
    this.cars?.geometry.dispose();
    delete (this.game as any).countryLights;
  }
}

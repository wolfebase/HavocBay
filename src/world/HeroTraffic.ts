/**
 * S151 — Real traffic fleet. 24 visual cars in 8 kinds with the bodies of
 * entities/HeroCars.ts (one vertex-coloured geometry per kind; `?herocars=0`
 * or a failed build uses the old CC0 kit files instead) driving right-hand grid traffic at 8-14 m/s on lane centres
 * 2.2 / 6.4 m from the road centre. Cars yield at crossings, blink
 * indicators on turns, and honk once if the player blocks them for 4 s.
 * Traffic.ts still owns the physics-driven AI fleet; this fleet is a
 * cheap visual layer (8 body draws + 1 wheel draw + 1 light draw, no
 * colliders, matrices updated in fixedUpdate, no per-frame allocation).
 * debug() for the on-air test.
 */
import * as THREE from 'three';
import { mats } from '../render/Mats';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { City } from '../world/City';
import { Assets } from '../render/Assets';
import { fleetCar, fleetWheel } from '../entities/HeroCars';
import { IS_MOBILE } from '../core/Tier';

const N = 24, PITCH = City.PITCH, EXTENT = City.EXTENT;

interface KindDef { name: string; url: string; len: number; wid: number; hgt: number; paint: number; cabin: number;
  /** set when the kind has a body from HeroCars.ts */ fit?: Omit<NonNullable<ReturnType<typeof fleetCar>>, 'geo'>; hero?: string }
const KINDS: KindDef[] = [
  { name: 'sedan', url: 'assets/vehicles/kenney-car-kit/sedan.glb', len: 4.4, wid: 1.95, hgt: 1.35, paint: 0x26384f, cabin: 0.55, hero: 'sedan' },
  { name: 'sedan-sports', url: 'assets/vehicles/kenney-car-kit/sedan-sports.glb', len: 4.4, wid: 1.9, hgt: 1.15, paint: 0x7d1418, cabin: 0.42, hero: 'sedan-sports' },
  { name: 'suv', url: 'assets/vehicles/kenney-car-kit/suv.glb', len: 4.6, wid: 2.0, hgt: 1.75, paint: 0x34423a, cabin: 0.95, hero: 'suv' },
  { name: 'taxi', url: 'assets/vehicles/kenney-car-kit/taxi.glb', len: 4.5, wid: 1.95, hgt: 1.4, paint: 0xf1c40f, cabin: 0.6, hero: 'taxi' },
  { name: 'race', url: 'assets/vehicles/kenney-car-kit/race.glb', len: 4.3, wid: 1.9, hgt: 0.95, paint: 0xb9bdc3, cabin: 0.3, hero: 'hatchback-sports' },
  { name: 'van', url: 'assets/vehicles/kenney-car-kit/van.glb', len: 5.2, wid: 2.0, hgt: 2.0, paint: 0xdfe1e4, cabin: 1.05, hero: 'van' },
  { name: 'delivery', url: 'assets/vehicles/kenney-car-kit/delivery.glb', len: 6.2, wid: 2.05, hgt: 2.35, paint: 0xe2e3e4, cabin: 1.35, hero: 'delivery' },
  { name: 'bus', url: 'assets/vehicles/rgsdev-low-poly-vehicles/bus.glb', len: 10.6, wid: 2.6, hgt: 3.1, paint: 0x2471a3, cabin: 2.0, hero: 'bus' },
];

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = (g.index ? g.toNonIndexed() : g).attributes.position.count, c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) a.set([c.r, c.g, c.b], i * 3);
  const ng = g.index ? g.toNonIndexed() : g; ng.deleteAttribute('uv'); ng.setAttribute('color', new THREE.BufferAttribute(a, 3)); return ng;
}
function box(sx: number, sy: number, sz: number, x: number, y: number, z: number, hex: number): THREE.BufferGeometry {
  const g = new THREE.BoxGeometry(sx, sy, sz); g.translate(x, y, z); return tint(g, hex);
}
function carGeo(k: KindDef): THREE.BufferGeometry {
  const L = k.len, W = k.wid, parts: THREE.BufferGeometry[] = [];
  parts.push(box(W, 0.55, L, 0, 0.55, 0, k.paint));
  parts.push(box(W * 0.88, k.cabin, L * 0.52, 0, 0.82 + k.cabin / 2, -L * 0.06, 0x1c2733));
  parts.push(box(W * 0.9, 0.12, L * 0.55, 0, 0.82 + k.cabin + 0.06, -L * 0.06, k.paint));
  parts.push(box(W * 0.96, 0.14, 0.35, 0, 0.38, L / 2 + 0.08, 0x222222));
  parts.push(box(W * 0.96, 0.14, 0.35, 0, 0.38, -L / 2 - 0.08, 0x222222));
  for (const s of [-1, 1]) {
    parts.push(box(0.38, 0.14, 0.06, s * W * 0.32, 0.62, L / 2 + 0.03, 0xfff2b0));
    parts.push(box(0.38, 0.14, 0.06, s * W * 0.32, 0.62, -L / 2 - 0.03, 0xff2a2a));
  }
  if (k.name === 'race') parts.push(box(W * 0.9, 0.08, 0.4, 0, 0.95, -L / 2 + 0.2, 0x222222));
  if (k.name === 'taxi') parts.push(box(0.7, 0.18, 0.35, 0, 1.5, -L * 0.05, 0x222222));
  if (k.name === 'bus') for (let i = 0; i < 5; i++) parts.push(box(0.06, 0.7, 1.1, W / 2 + 0.02, 1.7, -L / 2 + 1.3 + i * 1.9, 0x9fc8e8));
  return mergeGeometries(parts, false)!;
}

interface Turn { t: number; dur: number; x0: number; z0: number; x1: number; z1: number; y0: number; y1: number; ind: number; cross: number; wasHoriz: boolean }
interface Car {
  kind: number; horiz: boolean; dir: 1 | -1; line: number; along: number; lane: number;
  speed: number; cruise: number; turn: Turn | null; blockT: number; honked: boolean; phase: number;
}

export class HeroTraffic implements System {
  private cars: Car[] = [];
  private meshes: THREE.InstancedMesh[] = [];
  private wheels!: THREE.InstancedMesh;
  private lights!: THREE.InstancedMesh;
  private loaded = 0; private honks = 0; private visible = true;
  private _m = new THREE.Matrix4(); private _q = new THREE.Quaternion();
  private _e = new THREE.Euler(); private _v = new THREE.Vector3(); private _s = new THREE.Vector3(1, 1, 1);
  private _c = new THREE.Color();
  private _local = new THREE.Matrix4(); private _spin = new THREE.Matrix4(); private _wm = new THREE.Matrix4();

  constructor(private game: Game) {
    (game as any).heroTraffic = this;
    for (let i = 0; i < N; i++) {
      const c = this.makeCar(i % KINDS.length);
      c.along = THREE.MathUtils.clamp(c.along, -EXTENT + 30, EXTENT - 30);
      this.cars.push(c);
    }
    const mat = mats.std({ vertexColors: true, roughness: 0.55, metalness: 0.25 });
    const paintMat = mats.std({ vertexColors: true, roughness: 0.34, metalness: 0.2 });
    KINDS.forEach((k, ki) => {
      const idx = this.cars.map((c, i) => (c.kind === ki ? i : -1)).filter((i) => i >= 0);
      let body: THREE.BufferGeometry | null = null;
      try { const f = fleetCar(k.hero!, k.paint); if (f) { const { geo, ...fit } = f; body = geo; k.fit = fit; k.len = f.len; k.wid = f.wid; this.loaded++; } } catch (e) { console.error('[heroTraffic] ' + k.name, e); }
      const m = new THREE.InstancedMesh(body ?? carGeo(k), body ? paintMat : mat, Math.max(1, idx.length));
      m.name = 'hero-' + k.name; m.frustumCulled = false; m.castShadow = true; m.receiveShadow = true;
      m.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      this.meshes.push(m); this.game.gfx.scene.add(m);
    });
    let wg: THREE.BufferGeometry | null = null;
    if (KINDS.some((k) => k.fit)) try { wg = fleetWheel(IS_MOBILE ? 1 : 0); } catch (e) { console.error('[heroTraffic] wheel', e); }
    this.wheels = new THREE.InstancedMesh(wg ?? new THREE.CylinderGeometry(0.36, 0.36, 0.3, 12).rotateZ(Math.PI / 2), wg ? mats.std({ vertexColors: true, roughness: 0.6, metalness: 0.2 }) : mats.std({ color: 0x14161a, roughness: 0.9 }), N * 4);
    this.wheels.name = 'hero-wheels'; this.wheels.frustumCulled = false; this.wheels.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.game.gfx.scene.add(this.wheels);
    const lg = new THREE.BoxGeometry(0.3, 0.09, 0.06);
    this.lights = new THREE.InstancedMesh(lg, mats.basic({ vertexColors: false }), N * 5);
    this.lights.name = 'hero-lights'; this.lights.frustumCulled = false; this.lights.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.game.gfx.scene.add(this.lights);
    void this.loadAll();
  }

  debug() {
    return { active: true, visible: this.visible, cars: N, kinds: KINDS.length, loaded: this.loaded, honks: this.honks,
      turning: this.cars.filter((c) => c.turn).length, tod: +this.game.gfx.timeOfDay.toFixed(2), night: +this.game.gfx.night.toFixed(2) };
  }

  private makeCar(kind: number): Car {
    const horiz = Math.random() < 0.5, dir = (Math.random() < 0.5 ? 1 : -1) as 1 | -1;
    const line = (Math.floor(Math.random() * (2 * 6 + 1)) - 6) * PITCH;
    const heavy = kind >= 6;
    return { kind, horiz, dir, line, along: (Math.random() * 2 - 1) * (EXTENT - 40), lane: Math.random() < 0.5 ? 2.2 : 6.4,
      speed: 9, cruise: heavy ? 8 + Math.random() * 2 : 8 + Math.random() * 6, turn: null, blockT: 0, honked: false, phase: Math.random() * 6 };
  }

  private posOf(c: Car): [number, number] {
    if (c.horiz) return [c.along, c.line + c.dir * c.lane];
    return [c.line - c.dir * c.lane, c.along];
  }
  private yawOf(c: Car): number { return c.horiz ? (c.dir > 0 ? Math.PI / 2 : -Math.PI / 2) : c.dir > 0 ? 0 : Math.PI; }
  private nextCrossing(c: Car): number {
    return c.dir > 0 ? Math.ceil((c.along + 2) / PITCH) * PITCH : Math.floor((c.along - 2) / PITCH) * PITCH;
  }

  private startTurn(c: Car) {
    const cross = this.nextCrossing(c), roll = Math.random();
    if (roll < 0.4) return; // straight through
    const right = roll < 0.7;
    const [sx, sz] = this.posOf({ ...c, along: cross - c.dir * 4.5 });
    const newHoriz = !c.horiz;
    const newDir: 1 | -1 = c.horiz ? (right ? c.dir : (-c.dir as 1 | -1)) : (right ? (-c.dir as 1 | -1) : c.dir);
    const endAlong = cross + newDir * 4.5;
    const ex = newHoriz ? endAlong : cross - newDir * c.lane;
    const ez = newHoriz ? cross + newDir * c.lane : endAlong;
    c.turn = { t: 0, dur: 1.1, x0: sx, z0: sz, x1: ex, z1: ez, y0: this.yawOf(c), y1: newHoriz ? (newDir > 0 ? Math.PI / 2 : -Math.PI / 2) : newDir > 0 ? 0 : Math.PI, ind: right ? -1 : 1, cross, wasHoriz: c.horiz };
  }

  private desiredSpeed(c: Car, dt: number): number {
    let want = c.cruise;
    const cross = this.nextCrossing(c), dCross = Math.abs(cross - c.along);
    if (!c.turn && dCross < 11) {
      // yield to a perpendicular car closer to (or already at) the crossing
      for (const o of this.cars) {
        if (o === c || o.horiz === c.horiz) continue;
        if (Math.abs(o.along - c.line) < 13 && Math.abs(o.along - c.line) < dCross + 5) { want = 0; break; }
      }
    }
    // car ahead in the same lane
    const [x, z] = this.posOf(c);
    for (const o of this.cars) {
      if (o === c || o.horiz !== c.horiz || o.line !== c.line || o.dir !== c.dir || Math.abs(o.lane - c.lane) > 0.1) continue;
      const gap = o.along - c.along; if (c.dir < 0) { const g = -gap; if (g > 0 && g < KINDS[c.kind].len + 3) want = Math.min(want, o.speed); continue; }
      if (gap > 0 && gap < KINDS[c.kind].len + 3) want = Math.min(want, o.speed);
    }
    const pv = this.game.player.vehicle;
    if (pv && Math.hypot(pv.position.x - x, pv.position.z - z) < 9) {
      const fx = Math.sin(this.yawOf(c)), fz = Math.cos(this.yawOf(c));
      if ((pv.position.x - x) * fx + (pv.position.z - z) * fz > 0) want = 0;
    }
    void dt; return want;
  }

  private respawn(c: Car) {
    const fresh = this.makeCar(c.kind);
    const p = this.game.player.position;
    fresh.along = THREE.MathUtils.clamp((fresh.horiz ? p.x : p.z) + (Math.random() * 2 - 1) * 260, -EXTENT + 30, EXTENT - 30);
    const [x, z] = this.posOf(fresh);
    if (this.game.city.isWater(x, z) || this.cars.some((o) => o !== c && Math.hypot(this.posOf(o)[0] - x, this.posOf(o)[1] - z) < 14)) {
      fresh.along = THREE.MathUtils.clamp(fresh.along + PITCH, -EXTENT + 30, EXTENT - 30);
    }
    Object.assign(c, fresh);
  }

  fixedUpdate(dt: number) {
    const p = this.game.player.position, night = this.game.gfx.night > 0.25;
    let anyVisible = false;
    KINDS.forEach((_, ki) => { const m = this.meshes[ki]; if (m) m.visible = true; });
    this.wheels.visible = true; this.lights.visible = true;
    for (let i = 0; i < N; i++) {
      const c = this.cars[i], k = KINDS[c.kind];
      if (Math.hypot(this.posOf(c)[0] - p.x, this.posOf(c)[1] - p.z) > 450) this.respawn(c);
      if (c.turn) {
        c.turn.t += dt;
        const t = Math.min(1, c.turn.t / c.turn.dur), s = t * t * (3 - 2 * t);
        const x = c.turn.x0 + (c.turn.x1 - c.turn.x0) * s, z = c.turn.z0 + (c.turn.z1 - c.turn.z0) * s;
        const yaw = c.turn.y0 + (c.turn.y1 - c.turn.y0) * s;
        c.speed = Math.max(2.5, c.speed * (1 - dt * 1.5));
        this.place(i, x, z, yaw, c, night, t);
        if (t >= 1) {
          const turn = c.turn; c.horiz = !turn.wasHoriz; c.line = turn.cross;
          c.along = c.horiz ? turn.x1 : turn.z1;
          c.dir = (c.along > turn.cross ? 1 : -1) as 1 | -1; c.turn = null;
        }
      } else {
        const want = this.desiredSpeed(c, dt);
        c.speed += THREE.MathUtils.clamp(want - c.speed, -14 * dt, 4.5 * dt);
        if (c.speed < 0.05) c.speed = 0;
        c.along += c.dir * c.speed * dt;
        if (Math.abs(c.along) > EXTENT - 6) { c.dir = (c.dir > 0 ? -1 : 1) as 1 | -1; c.along = Math.sign(c.along) * (EXTENT - 6); }
        const cross = this.nextCrossing(c);
        if (Math.abs(c.along - cross) < 3 && c.speed > 1) this.startTurn(c);
        const [x, z] = this.posOf(c);
        this.place(i, x, z, this.yawOf(c), c, night, 0);
        // honk if blocked by the player for over 4 s
        if (c.speed < 0.5 && want > 2 && Math.hypot(x - p.x, z - p.z) < 28) {
          c.blockT += dt;
          if (c.blockT > 4 && !c.honked) {
            c.honked = true; this.honks++;
            this.game.bus.emit('horn', { position: new THREE.Vector3(x, 1, z) });
            this.game.bus.emit('toast', { big: 'HONK!', small: 'Move over — a hero driver is stuck behind you' });
          }
        } else if (c.speed > 2) { c.blockT = 0; c.honked = false; }
      }
    }
    for (const m of this.meshes) if (m) m.instanceMatrix.needsUpdate = true;
    this.wheels.instanceMatrix.needsUpdate = true; this.lights.instanceMatrix.needsUpdate = true;
    this.visible = anyVisible || N > 0;
  }

  private place(i: number, x: number, z: number, yaw: number, c: Car, night: boolean, turnT: number) {
    const k = KINDS[c.kind], slot = this.slotOf(i);
    this._e.set(0, yaw, 0); this._q.setFromEuler(this._e);
    this._m.compose(this._v.set(x, 0.015, z), this._q, this._s);
    if ((this.game as any).camClear?.over(x, k.hgt / 2, z, yaw, k.wid / 2, k.hgt / 2, k.len / 2)) this._m.scale(this._v.setScalar(0)); // never in front of the player's own car
    this.meshes[c.kind].setMatrixAt(slot, this._m);
    const f = k.fit, spin = this.game.time * c.speed * 2.8 + c.phase, R = f ? f.wheelR : 0.36, wx = f ? f.wheelX : k.wid / 2 - 0.12, zf = f ? f.zf : k.len / 2 - 0.85, zr = f ? f.zr : -zf, sc = R / 0.36;
    for (let w = 0; w < 4; w++) { // front left, front right, back left, back right; the rim faces +x, so the right side (-x) is turned round
      const left = (w & 1) === 0;
      this._local.makeTranslation(left ? wx : -wx, R, w < 2 ? zf : zr);
      if (w < 2 && c.turn) this._local.multiply(this._spin.makeRotationY((c.turn.ind > 0 ? 0.35 : -0.35) * Math.sin(Math.PI * turnT)));
      this._wm.copy(this._m).multiply(this._local).multiply(this._spin.makeRotationX(spin / sc));
      if (!left) this._wm.multiply(this._spin.makeRotationY(Math.PI));
      this.wheels.setMatrixAt(i * 4 + w, sc === 1 ? this._wm : this._wm.multiply(this._spin.makeScale(sc, sc, sc)));
    }
    // lights: head, head, tail, tail, indicator
    const hy = f ? f.headY : 0.62, ly = f ? f.tailY : 0.62, fz = k.len / 2 + (f ? -0.09 : 0.05), bz = -k.len / 2 + (f ? 0.08 : -0.05), lx = k.wid * (f ? 0.36 : 0.32), stop = night || c.speed < 1 || !!c.turn;
    const setLight = (idx: number, lx2: number, y2: number, z2: number, hex: number, on: boolean) => {
      this._local.makeTranslation(lx2, y2, z2);
      this._wm.copy(this._m).multiply(this._local);
      if (!on) this._wm.multiply(this._spin.makeScale(0.001, 0.001, 0.001));
      this.lights.setMatrixAt(i * 5 + idx, this._wm);
      this.lights.setColorAt(i * 5 + idx, this._c.setHex(hex));
    };
    setLight(0, -lx, hy, fz, 0xfff2b0, night);
    setLight(1, lx, hy, fz, 0xfff2b0, night);
    setLight(2, -lx, ly, bz, 0xff2020, stop);
    setLight(3, lx, ly, bz, 0xff2020, stop);
    const blink = c.turn && Math.sin(this.game.time * 9) > 0;
    setLight(4, c.turn ? (c.turn.ind > 0 ? k.wid / 2 + 0.05 : -k.wid / 2 - 0.05) : 0, 0.7, 0, 0xffaa00, !!blink);
  }

  private slotOf(i: number): number {
    let s = 0; for (let j = 0; j < i; j++) if (this.cars[j].kind === this.cars[i].kind) s++; return s;
  }

  private async loadAll() {
    for (let ki = 0; ki < KINDS.length; ki++) {
      if (KINDS[ki].fit) continue;
      try {
        const { scene } = await Assets.clone(KINDS[ki].url);
        const geo = this.mergeGlb(scene, KINDS[ki]);
        if (!geo) continue;
        const old = this.meshes[ki].geometry; this.meshes[ki].geometry = geo; old.dispose();
        this.loaded++;
      } catch { /* procedural fallback stays */ }
    }
  }

  private mergeGlb(root: THREE.Object3D, k: KindDef): THREE.BufferGeometry | null {
    root.updateMatrixWorld(true);
    const bbox = new THREE.Box3().setFromObject(root), size = bbox.getSize(new THREE.Vector3()), centre = bbox.getCenter(new THREE.Vector3());
    if (size.lengthSq() === 0 || size.z < 0.1) return null;
    const scale = k.len / size.z;
    const norm = new THREE.Matrix4().makeTranslation(-centre.x * scale, -bbox.min.y * scale, -centre.z * scale)
      .premultiply(new THREE.Matrix4().makeScale(scale, scale, scale));
    const parts: THREE.BufferGeometry[] = [];
    root.traverse((o) => {
      const mesh = o as THREE.Mesh; if (!mesh.isMesh || /wheel/i.test(mesh.name)) return;
      let g = mesh.geometry.clone(); g.applyMatrix4(mesh.matrixWorld); g.applyMatrix4(norm);
      if (g.index) g = g.toNonIndexed();
      const mat = (Array.isArray(mesh.material) ? mesh.material[0] : mesh.material) as THREE.MeshStandardMaterial | undefined;
      const sampler = this.sampler(mat?.map ?? null, mat?.color ?? new THREE.Color(0xffffff));
      if (!g.attributes.uv) g.setAttribute('uv', new THREE.Float32BufferAttribute(new Float32Array(g.attributes.position.count * 2), 2));
      const pos = g.attributes.position, uv = g.attributes.uv, n = pos.count, arr = new Float32Array(n * 3), col = new THREE.Color();
      for (let q = 0; q < n; q++) { sampler(uv.getX(q), uv.getY(q), col); arr.set([col.r, col.g, col.b], q * 3); }
      g.setAttribute('color', new THREE.BufferAttribute(arr, 3)); g.deleteAttribute('normal');
      parts.push(g);
    });
    if (!parts.length) return null;
    const geo = mergeGeometries(parts, false);
    if (!geo) return null;
    geo.computeVertexNormals();
    return geo;
  }

  private sampler(tex: THREE.Texture | null, fallback: THREE.Color) {
    let img: ImageData | null = null, w = 0, h = 0;
    if (tex?.image) {
      try {
        const cv = document.createElement('canvas');
        const src = tex.image as HTMLImageElement;
        w = src.naturalWidth || (tex.image as any).width; h = src.naturalHeight || (tex.image as any).height;
        if (w && h) { cv.width = w; cv.height = h; const ctx = cv.getContext('2d')!; ctx.drawImage(tex.image as CanvasImageSource, 0, 0); img = ctx.getImageData(0, 0, w, h); }
      } catch { img = null; }
    }
    return (u: number, v: number, out: THREE.Color) => {
      if (!img) { out.copy(fallback); return; }
      const px = Math.min(w - 1, Math.max(0, Math.floor(((u % 1 + 1) % 1) * w)));
      const py = Math.min(h - 1, Math.max(0, Math.floor(((v % 1) + 1) % 1 * h)));
      const o = (py * w + px) * 4; out.setRGB(img.data[o] / 255, img.data[o + 1] / 255, img.data[o + 2] / 255, THREE.SRGBColorSpace); // picture bytes are display colours: read as linear they came out pastel
    };
  }
}

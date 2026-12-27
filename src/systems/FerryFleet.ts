/**
 * S47 — Harbour ferries and the fishing fleet. Two ferries (procedural
 * BoatModel hulls, upgraded with Kenney Watercraft GLBs when they load)
 * shuttle between the carnival pier and Puerto Fortuna (stops: world/FerryStops) at
 * 8 m/s with 20 s dwells; six fishing boats loop the bay casting nets
 * every 40 s and two tour boats circle the pier. E boards a docked ferry
 * for $5, E charters a moored fishing boat for $25 and a hook-timing
 * minigame (8 fish, marker in the green) earns a pier sale of 100-300.
 * Buoys and net rings are one InstancedMesh each. Far diet is owned here
 * (no separate FarDiet system): beyond 300 m from the camera a boat shows
 * a one-mesh simple hull and takes a flat, bob-free pose, so sailing,
 * dwell and loop timing are untouched; near the camera it restores full
 * detail. A boat never diets while the player is aboard it or within
 * 40 m of the camera, and a far boat is never hidden.
 */
import * as THREE from 'three';
import { mats } from '../render/Mats';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { Assets } from '../render/Assets';
import { FERRY_ROUTE as ROUTE, JETTY, JETTY_LAND, PIER_BERTH as BERTH, PIER_LAND, mustBack, sail } from '../world/FerryStops';
import { buildBoatModel, prep, type BoatStyle } from '../entities/BoatModel';

const PIER: [number, number] = [262, 640];
const FERRY_SPEED = 8, DWELL = 20, MAX_DIST = 600;
/** far diet: simple hull + flat pose only beyond this from the camera; the 40 m guard is implied by it */
const FAR_M = 300, GUARD_M = 40;
const FARE = 5, CHARTER = 25, FISH_GOAL = 8, CHARTER_TIME = 300;
/** boarding reach of the moored charter boats: a few metres along the rail, not half the pier */
const CHARTER_R = 8.5;

interface BoatVis {
  group: THREE.Group; kind: 'ferry' | 'fish' | 'tour'; x: number; z: number; yaw: number;
  hl: number; phase: number; loaded: boolean; simple: THREE.Mesh; far: boolean;
}
interface Ferry extends BoatVis {
  seg: number; dir: 1 | -1; state: 'dwell' | 'sail'; dwellT: number; astern?: boolean;
}
interface Looper extends BoatVis {
  cx: number; cz: number; rx: number; rz: number; ang: number; speed: number;
  moored: boolean; castT: number; casting: number;
}

const _m = new THREE.Matrix4(); const _q = new THREE.Quaternion(); const _e = new THREE.Euler();
const _v = new THREE.Vector3(); const _s = new THREE.Vector3(1, 1, 1);

export class FerryFleet implements System {
  private group = new THREE.Group();
  private ferries: Ferry[] = [];
  private fish: Looper[] = [];
  private tours: Looper[] = [];
  private buoys!: THREE.InstancedMesh;
  private rings!: THREE.InstancedMesh;
  private hint: HTMLDivElement;
  private panel: HTMLDivElement;
  private needle: HTMLDivElement;
  private loaded = 0;
  private riding: Ferry | null = null;
  private rideDeparted = false;
  private charter: Looper | null = null;
  private marker = 0; private markerDir = 1;
  private hookT = CHARTER_TIME; private fishGot = 0;
  private catchFish = 0;
  private visible = false;
  private disposed = false;

  constructor(private game: Game) {
    (game as any).ferries = this;
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#bfe9ff;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center;white-space:pre-line';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    this.panel = document.createElement('div');
    this.panel.style.cssText = 'position:fixed;left:50%;top:120px;transform:translateX(-50%);width:420px;padding:14px 18px;background:rgba(4,24,32,.85);border:1px solid #2fb8c8;border-radius:10px;color:#eaf6ff;font-family:Rajdhani,sans-serif;font-weight:700;letter-spacing:1px;display:none;z-index:31;text-align:center;pointer-events:none';
    this.panel.innerHTML = '<div style="font-size:20px">FISHING CHARTER</div><div id="ff-sub" style="font-size:15px;color:#9fd8e2">Press E when the marker is in the GREEN</div><div style="position:relative;height:22px;margin-top:10px;background:#123;border:1px solid #2fb8c8;border-radius:6px"><div style="position:absolute;left:42%;width:16%;height:100%;background:#2fd65a"></div><div id="ff-needle" style="position:absolute;top:-4px;width:4px;height:30px;background:#ffd45a"></div></div><div id="ff-score" style="margin-top:8px;font-size:16px">FISH 0 / 8</div>';
    (document.getElementById('ui') ?? document.body).appendChild(this.panel);
    this.needle = this.panel.querySelector('#ff-needle') as HTMLDivElement;

    this.buildFerries();
    this.buildFish();
    this.buildTours();
    this.buildBuoys();
    this.buildDockKit();
    this.game.gfx.scene.add(this.group);
    void this.loadGlbs();
  }

  debug() {
    return {
      active: !!this.riding || !!this.charter || this.visible, visible: this.visible,
      ferries: this.ferries.map((f) => ({ x: +f.x.toFixed(1), z: +f.z.toFixed(1), state: f.state, seg: f.seg })),
      fishing: this.fish.length, tours: this.tours.length, loaded: this.loaded,
      riding: !!this.riding, charter: !!this.charter, fish: this.fishGot, catch: this.catchFish,
      farM: FAR_M, guardM: GUARD_M,
      far: { ferries: this.ferries.filter((f) => f.far).length, fish: this.fish.filter((b) => b.far).length, tours: this.tours.filter((b) => b.far).length },
      tod: +this.game.gfx.timeOfDay.toFixed(2),
    };
  }

  // ------------------------------------------------------------------ building
  /** One-mesh far hull: hull block + cabin block, vertex-coloured. Hidden until applyFar switches it on. */
  private makeSimple(len: number, wid: number, hull: number, stripe: number, ferry: boolean): THREE.Mesh {
    const parts: THREE.BufferGeometry[] = [
      prep(new THREE.BoxGeometry(wid, 1.0, len).translate(0, 0.25, 0), new THREE.Color(hull)),
      prep(new THREE.BoxGeometry(wid * (ferry ? 0.82 : 0.6), ferry ? 2.0 : 1.0, len * (ferry ? 0.42 : 0.25)).translate(0, ferry ? 1.7 : 1.25, -len * 0.05), new THREE.Color(stripe)),
    ];
    const geo = mergeGeometries(parts);
    parts.forEach((p) => p.dispose());
    const mesh = new THREE.Mesh(geo ?? new THREE.BoxGeometry(wid, 1.0, len), mats.std({ vertexColors: true, roughness: 0.7 }));
    mesh.visible = false; mesh.frustumCulled = false; mesh.castShadow = false;
    return mesh;
  }

  private makeBoat(kind: BoatVis['kind'], len: number, wid: number, stripe: number): { group: THREE.Group; simple: THREE.Mesh } {
    const style: BoatStyle = kind === 'ferry'
      ? { kind: 'ferry', hull: 0xf2f4f6, stripe, deck: 0x8a8f94, engines: 0 }
      : kind === 'fish'
        ? { kind: 'fish', hull: 0x2a6fa8, stripe: 0xf2f4f6, deck: 0xb4bcc2, engines: 1 }
        : { kind: 'yacht', hull: 0xf2f4f6, stripe, deck: 0xc9b48a, engines: 2 };
    const g = new THREE.Group();
    g.add(buildBoatModel(style, len, wid).group);
    const simple = this.makeSimple(len, wid, style.hull, stripe, kind === 'ferry');
    g.add(simple);
    g.frustumCulled = false;
    return { group: g, simple };
  }

  /** Swap full detail <-> simple hull by camera distance. Never diets the player's boat or anything within GUARD_M. */
  private applyFar(b: BoatVis, camX: number, camZ: number) {
    const dx = b.x - camX, dz = b.z - camZ, d2 = dx * dx + dz * dz;
    const far = (this.riding !== b && this.charter !== b) && d2 >= GUARD_M * GUARD_M && d2 > FAR_M * FAR_M;
    if (far === b.far) return;
    b.far = far;
    b.group.visible = true; // far boats stay visible as simple hulls; nothing is hidden
    b.simple.visible = far;
    for (const child of b.group.children) if (child !== b.simple) child.visible = !far;
  }

  private buildFerries() {
    const defs: [number, number, 1 | -1][] = [[0, BERTH[0], 1], [ROUTE.length - 1, JETTY[0], -1]];
    for (const [seg, , dir] of defs) {
      const [x, z] = ROUTE[seg];
      const next = ROUTE[dir === 1 ? seg + 1 : seg - 1];
      const { group: g, simple } = this.makeBoat('ferry', 19, 6.4, dir === 1 ? 0x1a7a8a : 0xe07b26);
      this.group.add(g);
      this.ferries.push({ group: g, kind: 'ferry', x, z, yaw: Math.atan2(next[0] - x, next[1] - z), hl: 9.5, phase: Math.random() * 6, loaded: false, simple, far: false, seg, dir, state: 'dwell', dwellT: 12 + Math.random() * 8 });
    }
  }

  private buildFish() {
    const loops: [number, number, number, number, number][] = [
      [180, 835, 110, 58, 4.6], [-10, 1010, 90, 55, 5.2], [320, 980, 90, 60, 4.2],
      [-260, 820, 100, 65, 4.8], [80, 1080, 120, 75, 5.0], [-140, 1150, 110, 70, 4.4],
    ];
    loops.forEach(([cx, cz, rx, rz, speed], i) => {
      const { group: g, simple } = this.makeBoat('fish', 7, 3, 0xf2f4f6);
      this.group.add(g);
      this.fish.push({ group: g, kind: 'fish', x: cx + rx, z: cz, yaw: Math.PI / 2, hl: 3.5, phase: i * 1.1, loaded: false, simple, far: false, cx, cz, rx, rz, ang: i * 1.05, speed, moored: false, castT: 8 + i * 6.5, casting: 0 });
    });
    // two moored charter boats along the east rail of the carnival deck
    for (const [x, z, yaw] of [[296, 603, 0.05], [296, 611.5, -0.04]] as [number, number, number][]) {
      const { group: g, simple } = this.makeBoat('fish', 7, 3, 0xffd45a);
      this.group.add(g);
      this.fish.push({ group: g, kind: 'fish', x, z, yaw, hl: 3.5, phase: Math.random() * 6, loaded: false, simple, far: false, cx: x, cz: z, rx: 0, rz: 0, ang: 0, speed: 0, moored: true, castT: 0, casting: 0 });
    }
  }

  private buildTours() {
    for (const [ang, stripe] of [[0.4, 0xff4fd8], [Math.PI + 0.4, 0x3fe07a]] as [number, number][]) {
      const { group: g, simple } = this.makeBoat('tour', 11, 4.4, stripe);
      this.group.add(g);
      this.tours.push({ group: g, kind: 'tour', x: 265 + Math.cos(ang) * 70, z: 780 + Math.sin(ang) * 50, yaw: 0, hl: 5.5, phase: ang, loaded: false, simple, far: false, cx: 265, cz: 780, rx: 70, rz: 50, ang, speed: 5.5, moored: false, castT: 0, casting: 0 });
    }
  }

  private buildBuoys() {
    const geo = new THREE.ConeGeometry(0.35, 0.9, 8);
    const mat = mats.std({ color: 0xffffff, roughness: 0.5 });
    this.buoys = new THREE.InstancedMesh(geo, mat, 48);
    this.buoys.frustumCulled = false; this.buoys.name = 'ferry-fleet-buoys';
    const c = new THREE.Color();
    for (let i = 0; i < 48; i++) this.buoys.setColorAt(i, c.setHex(i % 2 ? 0xd8262c : 0x1f9a4a));
    if (this.buoys.instanceColor) this.buoys.instanceColor.needsUpdate = true;
    this.rings = new THREE.InstancedMesh(new THREE.RingGeometry(2.6, 3.15, 20).rotateX(-Math.PI / 2), mats.basic({ color: 0x9fe8ff, transparent: true, opacity: 0.55, side: THREE.DoubleSide, depthWrite: false }), 6);
    this.rings.frustumCulled = false; this.rings.name = 'ferry-fleet-nets';
    this.group.add(this.buoys, this.rings);
  }

  private buildDockKit() {
    const parts: THREE.BufferGeometry[] = [];
    const box = (w: number, h: number, d: number, x: number, y: number, z: number, hex: number) => {
      const c = new THREE.Color(hex); const g = new THREE.BoxGeometry(w, h, d).translate(x, y, z);
      const n = g.attributes.position.count; const a = new Float32Array(n * 3);
      for (let i = 0; i < n; i++) a.set([c.r, c.g, c.b], i * 3);
      g.setAttribute('color', new THREE.BufferAttribute(a, 3)); parts.push(g);
    };
    // two mooring posts beside the bow at Puerto Fortuna; the decks themselves belong to the pier and the harbour
    for (const s of [-1, 1]) {
      box(0.5, 9, 0.5, JETTY[0] + s * 4.6, -2.7, JETTY[1] + 8, 0x3a3c40);
      box(0.34, 0.34, 0.34, JETTY[0] + s * 4.6, 2.0, JETTY[1] + 8, 0xffd45a);
    }
    const mesh = new THREE.Mesh(mergeGeometries(parts)!, mats.std({ vertexColors: true, roughness: 0.85 }));
    mesh.name = 'ferry-fleet-docks'; mesh.frustumCulled = false;
    this.group.add(mesh);
  }

  // ------------------------------------------------------------------ GLB upgrade
  private async loadGlbs() {
    const jobs: [BoatVis[], string, number][] = [
      [this.ferries, 'assets/vehicles/kenney-watercraft-kit/ship-ocean-liner-small.glb', 19],
      [this.fish, 'assets/vehicles/kenney-watercraft-kit/boat-fishing-small.glb', 7],
      [this.tours, 'assets/vehicles/kenney-watercraft-kit/ship-small.glb', 11],
    ];
    for (const [list, url, target] of jobs) {
      if (this.disposed) return;
      try {
        const { scene } = await Assets.clone(url);
        if (this.disposed) return;
        const geo = this.mergeGlb(scene, target);
        if (!geo) continue;
        const mat = mats.std({ vertexColors: true, roughness: 0.6, metalness: 0.1 });
        for (const b of list) {
          b.group.clear(); // wipes the simple hull too: re-add it under the far flag
          const m = new THREE.Mesh(geo, mat); m.frustumCulled = false; m.castShadow = true;
          m.visible = !b.far;
          b.group.add(m, b.simple); b.simple.visible = b.far; b.loaded = true; this.loaded++;
        }
      } catch { /* procedural hull stays */ }
    }
  }

  private mergeGlb(root: THREE.Object3D, target: number): THREE.BufferGeometry | null {
    root.updateMatrixWorld(true);
    const bbox = new THREE.Box3().setFromObject(root); const size = bbox.getSize(new THREE.Vector3()); const centre = bbox.getCenter(new THREE.Vector3());
    if (size.lengthSq() === 0 || size.y === 0) return null;
    const scale = target / Math.max(size.x, size.z);
    const norm = new THREE.Matrix4().makeTranslation(-centre.x * scale, -bbox.min.y * scale, -centre.z * scale)
      .premultiply(new THREE.Matrix4().makeScale(scale, scale, scale));
    const parts: THREE.BufferGeometry[] = [];
    root.traverse((o) => {
      const mesh = o as THREE.Mesh; if (!mesh.isMesh) return;
      let g = mesh.geometry.clone(); g.applyMatrix4(mesh.matrixWorld); g.applyMatrix4(norm);
      if (g.index) g = g.toNonIndexed();
      if (!g.attributes.uv) g.setAttribute('uv', new THREE.Float32BufferAttribute(new Float32Array(g.attributes.position.count * 2), 2));
      const mat = (Array.isArray(mesh.material) ? mesh.material[0] : mesh.material) as THREE.MeshStandardMaterial | undefined;
      const sampler = this.sampler(mat?.map ?? null, mat?.color ?? new THREE.Color(0xffffff));
      const uv = g.attributes.uv; const n = g.attributes.position.count; const a = new Float32Array(n * 3); const col = new THREE.Color();
      for (let i = 0; i < n; i++) { sampler(uv.getX(i), uv.getY(i), col); a.set([col.r, col.g, col.b], i * 3); }
      g.setAttribute('color', new THREE.BufferAttribute(a, 3));
      parts.push(g);
    });
    if (!parts.length) return null;
    const geo = mergeGeometries(parts); if (!geo) return null;
    const gb = new THREE.Box3().setFromBufferAttribute(geo.attributes.position as THREE.BufferAttribute);
    const gs = gb.getSize(new THREE.Vector3());
    if (gs.x > gs.z) geo.rotateY(Math.PI / 2); // longest axis forward (+Z)
    geo.translate(0, 0.35, 0);
    return geo;
  }

  private sampler(tex: THREE.Texture | null, fallback: THREE.Color) {
    let img: ImageData | null = null; let w = 0, h = 0;
    if (tex?.image) {
      try {
        const cv = document.createElement('canvas');
        w = (tex.image as HTMLImageElement).naturalWidth || (tex.image as any).width; h = (tex.image as HTMLImageElement).naturalHeight || (tex.image as any).height;
        if (w && h) { cv.width = w; cv.height = h; const ctx = cv.getContext('2d')!; ctx.drawImage(tex.image as CanvasImageSource, 0, 0); img = ctx.getImageData(0, 0, w, h); }
      } catch { img = null; }
    }
    return (u: number, v: number, out: THREE.Color) => {
      if (!img) { out.copy(fallback); return; }
      const px = Math.min(w - 1, Math.max(0, Math.floor(((u % 1 + 1) % 1) * w)));
      const py = Math.min(h - 1, Math.max(0, Math.floor(((v % 1) + 1) % 1 * h)));
      const o = (py * w + px) * 4;
      out.setRGB(img.data[o] / 255, img.data[o + 1] / 255, img.data[o + 2] / 255, THREE.SRGBColorSpace); // display colours, and glTF counts v downwards: before, everything came out pastel
    };
  }

  // ------------------------------------------------------------------ helpers
  private waterY(x: number, z: number): number {
    try { const y = this.game.city.waterLevel(x, z); if (y !== null && Number.isFinite(y)) return y; } catch {}
    return -0.6;
  }
  private pose(b: BoatVis, t: number) {
    if (b.far) { // cheap far physics: flat water, no bob, no waterLevel lookup; sailing/loop state still advances
      b.group.position.set(b.x, -0.6, b.z);
      b.group.rotation.set(0, b.yaw, 0);
      return;
    }
    const y = this.waterY(b.x, b.z) + Math.sin(t * 0.9 + b.phase) * 0.14;
    b.group.position.set(b.x, y, b.z);
    b.group.rotation.set(Math.sin(t * 0.7 + b.phase * 1.7) * 0.02, b.yaw, Math.sin(t * 0.8 + b.phase) * 0.025);
  }
  private seatOn(b: BoatVis, side: number) {
    const lx = side * b.hl * 0.28, lz = -b.hl * 0.15;
    const wx = b.x + Math.sin(b.yaw) * lz + Math.cos(b.yaw) * lx;
    const wz = b.z + Math.cos(b.yaw) * lz - Math.sin(b.yaw) * lx;
    this.game.player.teleport(new THREE.Vector3(wx, this.waterY(wx, wz) + 1.6, wz));
    this.game.player.facing = b.yaw;
  }

  // ------------------------------------------------------------------ update
  update(dt: number) {
    if (dt <= 0) return;
    const g = this.game, t = g.time, p = g.player.position;
    const cam = g.gfx.camera.position;
    let nearAny = false;
    for (const f of this.ferries) if (Math.hypot(cam.x - f.x, cam.z - f.z) < MAX_DIST) nearAny = true;
    this.visible = nearAny || !!this.riding || !!this.charter;
    // one far decision per boat, from its own camera distance (never hides anything)
    for (const list of [this.ferries, this.fish, this.tours] as BoatVis[][]) for (const b of list) this.applyFar(b, cam.x, cam.z);
    for (const f of this.ferries) this.updateFerry(f, dt);
    // loopers always advance (far ones on the cheap pose); casting timers pause while far
    for (const b of this.fish) if (!b.moored) this.updateLooper(b, dt);
    for (const b of this.tours) this.updateLooper(b, dt);
    for (const b of this.fish) this.pose(b, t);
    for (const b of this.tours) this.pose(b, t);
    this.updateBuoysRings(t);
    this.updateRiding();
    this.updateCharter(dt);
    this.updateHint();
    if (g.input.pressed('KeyE') && !g.player.vehicle) this.onInteract();
  }

  private updateFerry(f: Ferry, dt: number) {
    if (f.state === 'dwell') {
      f.dwellT -= dt;
      if (f.dwellT <= 0) { f.state = 'sail'; const n = ROUTE[f.seg + f.dir]; f.astern = mustBack(f, n[0], n[1]); } // f.seg is the dock index; next leg is ROUTE[seg + dir]
      else { this.pose(f, this.game.time); return; }
    } else {
      const next = ROUTE[f.seg + f.dir];
      if (sail(f, next[0], next[1], FERRY_SPEED, 0.25, dt, !!f.astern, next === BERTH || next === JETTY)) {
        f.seg = ROUTE.indexOf(next); f.astern = false;
        if (f.dir === 1 && f.seg === ROUTE.length - 1) { f.dir = -1; f.state = 'dwell'; f.dwellT = DWELL; }
        else if (f.dir === -1 && f.seg === 0) { f.dir = 1; f.state = 'dwell'; f.dwellT = DWELL; }
      }
    }
    this.pose(f, this.game.time);
  }

  private updateLooper(b: Looper, dt: number) {
    b.ang += (b.speed * dt) / Math.max(40, Math.hypot(b.rx, b.rz));
    const px = b.cx + Math.cos(b.ang) * b.rx, pz = b.cz + Math.sin(b.ang) * b.rz;
    // derivative of ellipse: dx/dang = -sin*rx, dz/dang = cos*rz
    b.yaw = Math.atan2(-Math.sin(b.ang) * b.rx, Math.cos(b.ang) * b.rz);
    b.x = px; b.z = pz;
    if (b.kind === 'fish' && !b.far) { // casting timers pause far away; the loop itself keeps moving
      if (b.casting > 0) b.casting -= dt;
      else {
        b.castT -= dt;
        if (b.castT <= 0) { b.casting = 6; b.castT = 40; }
      }
    }
  }

  private updateBuoysRings(t: number) {
    let bi = 0, ri = 0;
    for (const b of this.fish) {
      if (!b.casting) continue;
      if (b.far) { // park this boat's ring + buoys, still consuming its slots so near boats keep their indices
        _m.makeScale(0.001, 0.001, 0.001);
        this.rings.setMatrixAt(ri++, _m);
        for (let j = 0; j < 8; j++) this.buoys.setMatrixAt(bi++, _m);
        continue;
      }
      const k = 1 - b.casting / 6;
      const sx = b.x - Math.sin(b.yaw) * (b.hl + 2.5), sz = b.z - Math.cos(b.yaw) * (b.hl + 2.5);
      const scale = 0.4 + k * 1.1;
      _e.set(0, 0, 0); _q.setFromEuler(_e);
      _m.compose(_v.set(sx, this.waterY(sx, sz) + 0.25, sz), _q, _s.set(scale, scale, scale));
      this.rings.setMatrixAt(ri, _m); ri++;
      for (let j = 0; j < 8; j++) {
        const a = (j / 8) * Math.PI * 2 + t * 0.15;
        _m.compose(_v.set(sx + Math.cos(a) * 3.1 * scale, this.waterY(sx, sz) + 0.45, sz + Math.sin(a) * 3.1 * scale), _q, _s.set(1, 1, 1));
        this.buoys.setMatrixAt(bi++, _m);
      }
    }
    for (; ri < 6; ri++) { _m.makeScale(0.001, 0.001, 0.001); this.rings.setMatrixAt(ri, _m); }
    for (; bi < 48; bi++) { _m.makeScale(0.001, 0.001, 0.001); this.buoys.setMatrixAt(bi, _m); }
    this.buoys.instanceMatrix.needsUpdate = true;
    this.rings.instanceMatrix.needsUpdate = true;
  }

  private updateRiding() {
    if (!this.riding) return;
    const f = this.riding;
    if (f.state === 'sail') { this.rideDeparted = true; this.seatOn(f, 1); return; }
    if (!this.rideDeparted) { this.seatOn(f, 1); return; } // boarded, still waiting to cast off
    const dest = f.seg === 0 ? 'the pier' : 'the Fortuna jetty';
    this.game.bus.emit('toast', { big: 'ARRIVED', small: `Docked at ${dest} - you are ashore` });
    this.riding = null; this.rideDeparted = false; this.game.player.frozen = false;
    const l = f.seg === 0 ? PIER_LAND : JETTY_LAND;
    this.game.player.teleport(new THREE.Vector3(l.x, l.y, l.z));
  }

  private updateCharter(dt: number) {
    if (!this.charter) return;
    this.seatOn(this.charter, -1);
    this.hookT -= dt;
    this.marker += this.markerDir * dt * 1.15;
    if (this.marker > 1) { this.marker = 1; this.markerDir = -1; }
    if (this.marker < 0) { this.marker = 0; this.markerDir = 1; }
    this.needle.style.left = `${Math.round(this.marker * 100)}%`;
    const sub = this.panel.querySelector('#ff-sub');
    if (sub) sub.textContent = `HOOK ${Math.ceil(this.hookT)}s  -  E to cast`;
    const sc = this.panel.querySelector('#ff-score');
    if (sc) sc.textContent = `FISH ${this.fishGot} / ${FISH_GOAL}`;
    if (this.fishGot >= FISH_GOAL || this.hookT <= 0) this.endCharter();
  }

  private endCharter() {
    const b = this.charter; if (!b) return;
    this.charter = null; this.game.player.frozen = false;
    this.panel.style.display = 'none';
    if (this.fishGot >= FISH_GOAL) {
      this.catchFish = this.fishGot;
      this.game.bus.emit('toast', { big: 'HOLD FULL', small: `8 fish aboard - sell at the pier for 100-300 dollars` });
    } else {
      this.game.bus.emit('toast', { big: 'CHARTER OVER', small: `Only ${this.fishGot} fish - hold needs ${FISH_GOAL}` });
    }
    this.fishGot = 0; this.hookT = CHARTER_TIME;
    this.game.player.teleport(new THREE.Vector3(289, 2.15, b.z)); // back over the east rail of the carnival deck
  }

  private updateHint() {
    let text = '';
    const p = this.game.player.position;
    if (this.charter) text = 'E - cast the hook (green zone)';
    else if (this.riding) text = 'BAY FERRY - riding';
    else if (this.catchFish > 0 && Math.hypot(p.x - PIER[0], p.z - PIER[1]) < 32) text = 'E - sell the catch at the pier';
    else if (!this.game.player.vehicle) {
      for (const f of this.ferries) if (f.state === 'dwell' && Math.hypot(p.x - f.x, p.z - f.z) < 20) { text = `E - board the ferry ($${FARE})`; break; }
      if (!text) for (const b of this.fish) if (b.moored && Math.hypot(p.x - b.x, p.z - b.z) < CHARTER_R) { text = `E - charter a fishing boat ($${CHARTER})`; break; }
    }
    this.hint.textContent = text;
    this.hint.style.opacity = text ? '1' : '0';
  }

  private onInteract() {
    const g = this.game, p = g.player.position;
    if (this.charter) {
      if (this.marker >= 0.42 && this.marker <= 0.58) {
        this.fishGot++;
        g.bus.emit('toast', { big: 'FISH ON!', small: `${this.fishGot} / ${FISH_GOAL} in the hold` });
        if (this.fishGot >= FISH_GOAL) this.endCharter();
      } else {
        g.shake += 0.03;
        g.bus.emit('toast', { big: 'MISS', small: 'The hook came up empty - watch the green' });
      }
      return;
    }
    if (this.riding) return; // alight happens on docking
    if (this.catchFish > 0 && Math.hypot(p.x - PIER[0], p.z - PIER[1]) < 32) {
      const pay = Math.min(300, 100 + this.catchFish * 25);
      g.bus.emit('cash', { amount: pay, reason: 'fish catch sale' });
      g.bus.emit('toast', { big: 'CATCH SOLD', small: `+${pay} dollars for ${this.catchFish} fish` });
      this.catchFish = 0; return;
    }
    for (const f of this.ferries) {
      if (f.state !== 'dwell' || Math.hypot(p.x - f.x, p.z - f.z) > 20) continue;
      if (g.player.cash < FARE) { g.bus.emit('toast', { big: 'NOT ENOUGH CASH', small: `Ferry fare is $${FARE}` }); return; }
      g.bus.emit('cash', { amount: -FARE, reason: 'ferry fare' });
      this.riding = f; this.rideDeparted = false; g.player.frozen = true;
      g.bus.emit('toast', { big: 'ALL ABOARD', small: f.dir === 1 ? 'Bound for the Fortuna jetty' : 'Bound for the pier' });
      return;
    }
    for (const b of this.fish) {
      if (!b.moored || Math.hypot(p.x - b.x, p.z - b.z) > CHARTER_R) continue;
      if (g.player.cash < CHARTER) { g.bus.emit('toast', { big: 'NOT ENOUGH CASH', small: `Charter is $${CHARTER}` }); return; }
      g.bus.emit('cash', { amount: -CHARTER, reason: 'fishing charter' });
      this.charter = b; this.fishGot = 0; this.hookT = CHARTER_TIME; this.marker = 0.5; this.markerDir = 1;
      g.player.frozen = true;
      this.panel.style.display = 'block';
      g.bus.emit('toast', { big: 'CHARTER STARTED', small: 'Press E when the marker is in the green. 8 fish to fill the hold.' });
      return;
    }
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.hint.remove(); this.panel.remove();
    delete (this.game as any).ferries;
  }
}

/**
 * S278 - The undercity PBR upgrade: grimy brick, algae water and real drain pipes.
 * Re-skins the existing storm sewer from src/world/Sewer.ts (tunnel x 36..210 at
 * z=-369, floor -6, ceiling -2.5, chambers at x 74-90 / 114-132 / 156-172,
 * ladders at x=82 / 164) without rebuilding any tunnel geometry or colliders.
 * Patch planes sit a few centimetres inside the original walls/floor, so the
 * procedural kit stays as the fallback when a texture fails to load.
 * Textures are the already-credited CC0 Poly Haven sets: brick_wall_02 (walls
 * and ceiling), concrete_pavement (floor) and concrete_floor_02 tinted green
 * (algae channel water). World-space UVs, wet-darkening via globalUniforms.uWet
 * and a 60 m distance fade to the procedural look below. 24 instanced drain
 * pipes with valve wheels, algae tufts, 6 blipped sample jars (hold E for 3 s
 * for 40-90 dollars, filled for 20 real minutes) and a drip pool under the
 * three leaking ceiling joints. Portal-culled like the sewer itself.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { Assets } from '../render/Assets';
import { mats } from '../render/Mats';
import { globalUniforms } from '../render/Gfx';
import { baseHook, hook, wetHook } from './Materials';
import type { Game, System } from '../core/Game';

const CZ = -369, FLOOR = -6, CEIL = -2.5, X0 = 36, X1 = 210, HALF = 3.5;
const LADDERS = [82, 164];
const CHAMBERS: { x0: number; x1: number; half: number }[] = [
  { x0: 74, x1: 90, half: 7 }, { x0: 114, x1: 132, half: 8 }, { x0: 156, x1: 172, half: 7 },
];
const SEGMENTS: [number, number][] = [[X0, 74], [90, 114], [132, 156], [172, X1]];
const N_PIPES = 24, N_TUFTS = 36, N_JARS = 6, N_DRIPS = 90;
const SAMPLE_SECS = 3, FILLED_SECS = 20 * 60;

function mulberry(seed: number) {
  let a = seed >>> 0;
  return () => { a |= 0; a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
function paint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex), n = g.attributes.position.count, a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
function tex(name: string, kind: string, srgb: boolean) { return Assets.texture(`assets/textures/${name}/${name}_${kind}_1k.jpg`, { srgb, aniso: 4 }); }
/** Normal-aware world UVs: walls map (x, y), ceiling/floor map (x, z). Requires baseHook first. */
function wallUVHook(scale: number) {
  return (s: THREE.WebGLProgramParametersWithUniforms) => {
    const sc = scale.toFixed(5);
    s.vertexShader = s.vertexShader.replace('#include <project_vertex>', `#include <project_vertex>
      vec2 hbUv = abs(vHbN.y) > 0.6 ? vHbW.xz * ${sc} : vec2(vHbW.x * ${sc}, vHbW.y * ${sc});
      #ifdef USE_MAP
        vMapUv = hbUv;
      #endif
      #ifdef USE_NORMALMAP
        vNormalMapUv = hbUv;
      #endif
      #ifdef USE_ROUGHNESSMAP
        vRoughnessMapUv = hbUv;
      #endif`);
  };
}
function fadeHook() {
  return (s: THREE.WebGLProgramParametersWithUniforms) => {
    s.fragmentShader = s.fragmentShader.replace('#include <map_fragment>', `#include <map_fragment>
      diffuseColor.a *= smoothstep(70.0, 55.0, length(cameraPosition - vHbW)) * 0.96;`);
  };
}
interface PipeSpot { x: number; y: number; z: number; side: number; }
interface Jar { x: number; z: number; }

export class SewerPbr implements System {
  private root = new THREE.Group();
  private patches: THREE.Mesh[] = [];
  private pipes!: THREE.InstancedMesh;
  private tufts!: THREE.InstancedMesh;
  private jars!: THREE.InstancedMesh;
  private drips!: THREE.Points;
  private dripPos!: Float32Array;
  private pipeSpots: PipeSpot[] = [];
  private jarSpots: Jar[] = [];
  private filledUntil = new Float64Array(N_JARS);
  private sampling = -1;
  private holdT = 0;
  private floodActive = false;
  private floodPoll = 0;
  private texturesOk = true;
  private visible = false;
  private blipT = 0;
  private hint = document.createElement('div');
  private _m = new THREE.Matrix4();
  private _q = new THREE.Quaternion();
  private _e = new THREE.Euler();
  private _v = new THREE.Vector3();
  private _s = new THREE.Vector3();
  private _c = new THREE.Color();

  constructor(private game: Game) {
    (game as any).sewerPbr = this;
    this.root.name = 'sewer-pbr';
    this.game.gfx.scene.add(this.root);
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#a8ffc9;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center;white-space:pre-line';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    this.randomiseJars(mulberry(278));
    this.buildPatches();
    this.buildPipes();
    this.buildTufts();
    this.buildJars();
    this.buildDrips();
    fetch('/assets/textures/brick_wall_02/brick_wall_02_diff_1k.jpg').then((r) => { r.body?.cancel(); if (!r.ok) this.texturesOk = false; }).catch(() => { this.texturesOk = false; });
  }

  debug() {
    let samples = 0;
    for (let i = 0; i < N_JARS; i++) if (this.filledUntil[i] > this.game.time) samples++;
    return { active: this.sampling >= 0, visible: this.visible, pipes: N_PIPES, samples, jars: N_JARS, flood: this.floodActive, textures: this.texturesOk };
  }

  private randomiseJars(rng: () => number) {
    this.jarSpots = [];
    for (let i = 0; i < N_JARS; i++) this.jarSpots.push({ x: 48 + i * 27 + rng() * 12, z: CZ + (rng() < 0.5 ? -1.1 : 1.1) });
  }

  private patchMesh(parts: THREE.BufferGeometry[], mat: THREE.Material, name: string) {
    const mesh = new THREE.Mesh(mergeGeometries(parts, false)!, mat);
    mesh.name = name;
    mesh.renderOrder = 2;
    mesh.frustumCulled = false;
    mesh.receiveShadow = true;
    this.root.add(mesh);
    this.patches.push(mesh);
    return mesh;
  }

  private buildPatches() {
    const runs: { x0: number; x1: number; half: number }[] = [
      ...SEGMENTS.map(([x0, x1]) => ({ x0, x1, half: HALF })), ...CHAMBERS,
    ];
    const walls: THREE.BufferGeometry[] = [], floors: THREE.BufferGeometry[] = [];
    for (const r of runs) {
      const cx = (r.x0 + r.x1) / 2, len = r.x1 - r.x0, mid = (FLOOR + CEIL) / 2, h = CEIL - FLOOR;
      // wall skins 6 cm inside the Sewer.ts wall boxes, ceiling skin 6 cm below
      walls.push(paint(new THREE.BoxGeometry(len, h, 0.12).translate(cx, mid, CZ - r.half + 0.06), 0xffffff));
      walls.push(paint(new THREE.BoxGeometry(len, h, 0.12).translate(cx, mid, CZ + r.half - 0.06), 0xffffff));
      walls.push(paint(new THREE.BoxGeometry(len, 0.12, r.half * 2).translate(cx, CEIL - 0.06, CZ), 0xffffff));
      floors.push(paint(new THREE.BoxGeometry(len, 0.05, r.half * 2).translate(cx, FLOOR + 0.025, CZ), 0xffffff));
      // darker channel bed strip under the water
      floors.push(paint(new THREE.BoxGeometry(len, 0.06, 2.6).translate(cx, FLOOR + 0.05, CZ), 0x9aa49e));
    }
    const brick = hook(new THREE.MeshStandardMaterial({
      map: tex('brick_wall_02', 'diff', true), normalMap: tex('brick_wall_02', 'nor_gl', false),
      roughnessMap: tex('brick_wall_02', 'rough', false), vertexColors: true,
      roughness: 1, metalness: 0, transparent: true, depthWrite: false,
      polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
    }), 'sewer-pbr-brick-v1', baseHook, wallUVHook(1 / 3.2), wetHook(1.5), fadeHook());
    const conc = hook(new THREE.MeshStandardMaterial({
      map: tex('concrete_pavement', 'diff', true), normalMap: tex('concrete_pavement', 'nor_gl', false),
      roughnessMap: tex('concrete_pavement', 'rough', false), vertexColors: true,
      roughness: 1, metalness: 0, transparent: true, depthWrite: false,
      polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
    }), 'sewer-pbr-floor-v1', baseHook, wallUVHook(1 / 3.5), wetHook(1.4), fadeHook());
    this.patchMesh(walls, brick, 'sewer-pbr-walls');
    this.patchMesh(floors, conc, 'sewer-pbr-floor');
    // algae water: one long strip, tinted green, glossy when wet
    const water = hook(new THREE.MeshStandardMaterial({
      map: tex('concrete_floor_02', 'diff', true), normalMap: tex('concrete_floor_02', 'nor_gl', false),
      roughnessMap: tex('concrete_floor_02', 'rough', false), color: 0x4d9a6e,
      roughness: 0.15, metalness: 0.05, transparent: true, opacity: 0.88, depthWrite: false,
      polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -3,
    }), 'sewer-pbr-algae-v1', baseHook, wallUVHook(1 / 3), wetHook(1.6), fadeHook());
    const strip = new THREE.PlaneGeometry(X1 - X0, 2.4).rotateX(-Math.PI / 2).translate((X0 + X1) / 2, FLOOR + 0.15, CZ);
    const wm = new THREE.Mesh(paint(strip, 0xffffff), water);
    wm.name = 'sewer-pbr-water';
    wm.renderOrder = 3;
    wm.frustumCulled = false;
    this.root.add(wm);
    this.patches.push(wm);
  }

  private buildPipes() {
    const pipe = paint(new THREE.CylinderGeometry(0.13, 0.13, 2.4, 8).rotateZ(Math.PI / 2), 0xb8b0a0);
    const f1 = paint(new THREE.BoxGeometry(0.14, 0.34, 0.34).translate(-0.9, 0, 0), 0x6a5a44);
    const f2 = paint(new THREE.BoxGeometry(0.14, 0.34, 0.34).translate(0.9, 0, 0), 0x6a5a44);
    const stem = paint(new THREE.CylinderGeometry(0.05, 0.05, 0.3, 6).translate(0, 0.28, 0), 0x777777);
    const wheel = paint(new THREE.TorusGeometry(0.19, 0.045, 6, 12).rotateX(Math.PI / 2).translate(0, 0.46, 0), 0xc23a2a);
    const geo = mergeGeometries([pipe, f1, f2, stem, wheel])!;
    this.pipes = new THREE.InstancedMesh(geo, mats.std({ vertexColors: true, roughness: 0.55, metalness: 0.65 }), N_PIPES);
    this.pipes.name = 'sewer-pbr-pipes';
    this.pipes.frustumCulled = false;
    const rng = mulberry(2781);
    const runs: { x0: number; x1: number; half: number }[] = [
      ...SEGMENTS.map(([x0, x1]) => ({ x0, x1, half: HALF })), ...CHAMBERS,
    ];
    for (let i = 0; i < N_PIPES; i++) {
      const r = runs[i % runs.length];
      const side = i % 2 === 0 ? -1 : 1;
      this.pipeSpots.push({ x: r.x0 + 3 + rng() * (r.x1 - r.x0 - 6), y: -4.4 + rng() * 1.1, z: CZ + side * (r.half - 0.38), side });
    }
    const tints = [0xd8cdb8, 0x9aa0a4, 0x7a8a6a, 0xc0a080];
    this.pipeSpots.forEach((sp, i) => {
      this._m.compose(this._v.set(sp.x, sp.y, sp.z), this._q.identity(), this._s.set(1, 1, 1));
      this.pipes.setMatrixAt(i, this._m);
      this._c.setHex(tints[i % tints.length]);
      this.pipes.setColorAt(i, this._c);
    });
    this.pipes.instanceMatrix.needsUpdate = true;
    if (this.pipes.instanceColor) this.pipes.instanceColor.needsUpdate = true;
    this.root.add(this.pipes);
  }

  private buildTufts() {
    const parts: THREE.BufferGeometry[] = [];
    for (let k = 0; k < 3; k++) {
      const c = new THREE.ConeGeometry(0.09, 0.55, 5);
      c.translate(0, 0.27, 0);
      c.rotateZ((k - 1) * 0.35);
      c.translate((k - 1) * 0.12, 0, (k % 2 ? 0.1 : -0.08));
      parts.push(paint(c, k === 1 ? 0x3f8a4a : 0x2e6e38));
    }
    const geo = mergeGeometries(parts)!;
    this.tufts = new THREE.InstancedMesh(geo, mats.std({ vertexColors: true, roughness: 0.9 }), N_TUFTS);
    this.tufts.name = 'sewer-pbr-algae';
    this.tufts.frustumCulled = false;
    const rng = mulberry(2782);
    for (let i = 0; i < N_TUFTS; i++) {
      const x = X0 + 4 + rng() * (X1 - X0 - 8);
      const z = CZ + (rng() < 0.5 ? -1.35 : 1.35);
      this._e.set(0, rng() * Math.PI, 0);
      this._q.setFromEuler(this._e);
      const sc = 0.7 + rng() * 0.9;
      this._m.compose(this._v.set(x, FLOOR + 0.1, z), this._q, this._s.set(sc, sc, sc));
      this.tufts.setMatrixAt(i, this._m);
    }
    this.tufts.instanceMatrix.needsUpdate = true;
    this.root.add(this.tufts);
  }

  private buildJars() {
    const body = paint(new THREE.CylinderGeometry(0.22, 0.22, 0.5, 10).translate(0, 0.25, 0), 0xbfe8ff);
    const lid = paint(new THREE.CylinderGeometry(0.24, 0.24, 0.1, 10).translate(0, 0.55, 0), 0xc9a227);
    const ring = paint(new THREE.TorusGeometry(0.36, 0.04, 6, 16).rotateX(Math.PI / 2).translate(0, 0.04, 0), 0x7dfc9a);
    const geo = mergeGeometries([body, lid, ring])!;
    this.jars = new THREE.InstancedMesh(geo, mats.std({
      vertexColors: true, roughness: 0.25, metalness: 0.1, emissive: 0x1d5c3a, emissiveIntensity: 0.9,
    }), N_JARS);
    this.jars.name = 'sewer-pbr-jars';
    this.jars.frustumCulled = false;
    this.jars.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.root.add(this.jars);
  }

  private buildDrips() {
    this.dripPos = new Float32Array(N_DRIPS * 3);
    const rng = mulberry(2783);
    for (let i = 0; i < N_DRIPS; i++) {
      const j = i % 3;
      this.dripPos[i * 3] = LADDERS[j < 2 ? j : 0] + (rng() - 0.5) * 1.4 + (j === 2 ? 41 : 0);
      this.dripPos[i * 3 + 1] = CEIL - 0.4 - rng() * (CEIL - FLOOR - 0.5);
      this.dripPos[i * 3 + 2] = CZ + (rng() < 0.5 ? -1.9 : 1.9);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(this.dripPos, 3));
    this.drips = new THREE.Points(g, new THREE.PointsMaterial({ color: 0x9fd8ff, size: 0.1, transparent: true, opacity: 0.85, depthWrite: false }));
    this.drips.name = 'sewer-pbr-drips';
    this.drips.frustumCulled = false;
    this.root.add(this.drips);
  }

  private setHint(text: string) { if (this.hint.textContent !== text) this.hint.textContent = text; this.hint.style.opacity = text ? '1' : '0'; }
  private inside(p: THREE.Vector3) { return p.y < -2 && p.x > X0 - 4 && p.x < X1 + 4 && Math.abs(p.z - CZ) < 9; }

  update(dt: number) {
    if (dt <= 0) return;
    const p = this.game.player.position;
    const cam = this.game.gfx.camera.position;
    const nearLadder = LADDERS.some((lx) => Math.hypot(p.x - lx, p.z - CZ) < 30);
    const nearCam = Math.abs(cam.y - FLOOR) < 4 && cam.x > X0 - 40 && cam.x < X1 + 40 && Math.abs(cam.z - CZ) < 40;
    const want = this.inside(p) || nearCam || nearLadder;
    if (want !== this.visible) { this.visible = want; this.root.visible = want; }
    if (!this.visible) { this.setHint(''); if (this.sampling >= 0) { this.sampling = -1; this.holdT = 0; } return; }
    for (const m of this.patches) m.visible = this.texturesOk;
    this.tufts.visible = this.texturesOk;

    // flash-flood washout: jars re-randomise once per flood episode
    this.floodPoll -= dt;
    if (this.floodPoll <= 0) {
      this.floodPoll = 0.25;
      try { this.floodActive = !!(this.game as any).flashFlood?.debug?.().active; } catch { this.floodActive = false; }
      if (this.floodActive && !this._wasFlood) { this.randomiseJars(mulberry((Math.random() * 1e6) | 0)); this.filledUntil.fill(0); }
      this._wasFlood = this.floodActive;
    }

    // drips fall from the three leaking joints
    for (let i = 0; i < N_DRIPS; i++) {
      let y = this.dripPos[i * 3 + 1] - dt * 1.8;
      if (y < FLOOR + 0.15) y = CEIL - 0.4;
      this.dripPos[i * 3 + 1] = y;
    }
    (this.drips.geometry.attributes.position as THREE.BufferAttribute).needsUpdate = true;

    // jar pulse (dim when filled) + blips
    const t = this.game.time;
    for (let i = 0; i < N_JARS; i++) {
      const done = this.filledUntil[i] > t;
      const sc = done ? 0.8 : 1 + 0.14 * Math.sin(t * 3.2 + i * 1.1);
      this._m.makeScale(sc, sc, sc);
      this._m.setPosition(this.jarSpots[i].x, FLOOR + 0.15, this.jarSpots[i].z);
      this.jars.setMatrixAt(i, this._m);
    }
    this.jars.instanceMatrix.needsUpdate = true;
    this.blipT -= dt;
    if (this.blipT <= 0 && this.inside(p)) {
      this.blipT = 0.5;
      for (let i = 0; i < N_JARS; i++) if (this.filledUntil[i] <= t && Math.hypot(p.x - this.jarSpots[i].x, p.z - this.jarSpots[i].z) < 150) this.game.frameBlips.push({ x: this.jarSpots[i].x, z: this.jarSpots[i].z, color: '#7dfc9a' });
    }

    // sampling: hold E 3 s at a jar, on foot, inside the tunnel
    if (this.sampling >= 0) {
      const jar = this.jarSpots[this.sampling];
      if (!this.inside(p) || this.game.player.vehicle || Math.hypot(p.x - jar.x, p.z - jar.z) > 2.4) { this.sampling = -1; this.holdT = 0; this.setHint(''); return; }
      if (this.game.input.down('KeyE')) this.holdT += dt; else this.holdT = 0;
      this.setHint(`Sampling water ${Math.min(SAMPLE_SECS, this.holdT).toFixed(1)} / ${SAMPLE_SECS.toFixed(1)} s - hold E`);
      if (this.holdT >= SAMPLE_SECS) {
        const i = this.sampling; this.sampling = -1; this.holdT = 0;
        this.filledUntil[i] = t + FILLED_SECS;
        const pay = 40 + Math.floor(Math.random() * 51);
        this.game.bus.emit('cash', { amount: pay, reason: 'sewer water sample' });
        this.game.bus.emit('toast', { big: 'WATER SAMPLE!', small: `Lab pays +${pay} dollars - jar stays filled 20 min` });
        this.setHint('');
      }
      return;
    }
    let hint = '';
    if (this.inside(p) && !this.game.player.vehicle) {
      for (let i = 0; i < N_JARS; i++) {
        if (this.filledUntil[i] > t) continue;
        if (Math.hypot(p.x - this.jarSpots[i].x, p.z - this.jarSpots[i].z) < 2.4) { hint = 'Hold E - take a water sample (3 s, 40-90 dollars)'; if (this.game.input.pressed('KeyE')) { this.sampling = i; this.holdT = 0; } break; }
      }
    }
    this.setHint(hint);
  }
  private _wasFlood = false;
}

/**
 * S362 - Midline Market PBR realism upgrade: the market blocks (centres x 123/205, z -123..123)
 * get re-skinned ground paving (pavement_03) and brick plinths (red_brick_03) on the real
 * city.buildings footprints, world-space UVs, wet-darkening via globalUniforms.uWet and a
 * distance fade beyond 120 m - roads and keep-outs are never touched. Plus 24 striped-canopy
 * market stalls, one instanced crate/barrel kit, 8 hanging banners and a market-keeper shift:
 * hold E at 6 marked crates in order for cash, and buy a 5-dollar parasol snack. Textures are
 * the already-credited on-disk CC0 sets; if they 404 the patch layer hides and the stalls,
 * props and shift still work.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { Assets } from '../render/Assets';
import { globalUniforms } from '../render/Gfx';
import { cityArt } from './CityArt';
import { districtAt } from './Layout';
import { baseHook, hook, wetHook, worldUVHook } from './Materials';
import type { Game, System } from '../core/Game';
import { inst, type InstBatch } from '../render/SharedInst';
import { mats } from '../render/Mats';

const ROAD = 82; // City.PITCH
const BLOCKS: { x0: number; z0: number }[] = [];
for (const rx of [ROAD, 2 * ROAD]) for (const rz of [-2 * ROAD, -ROAD, 0, ROAD]) BLOCKS.push({ x0: rx, z0: rz });
const INSET = 9, SIDE_Y = 0.185, PLINTH_H = 3.0;
const FADE_NEAR = 92, FADE_FAR = 120;
const STALLS = 24, CRATES = 24, BANNERS = 8, SHIFT_SECS = 300, HOLD_SECS = 2;
const COL = { cream: 0xf2e8d0, wood: 0x8a6742, woodD: 0x6b4e30, steel: 0x3c4148, red: 0xc23a2a, teal: 0x1f7a7a, green: 0x3f8f4a, white: 0xe8e2d2 };

function mulberry(seed: number) {
  let a = seed >>> 0;
  return () => { a |= 0; a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
function tex(name: string, kind: string, srgb: boolean) {
  return Assets.texture(`assets/textures/${name}/${name}_${kind}_1k.jpg`, { srgb, aniso: 4 });
}
function fadeHook() {
  return (s: THREE.WebGLProgramParametersWithUniforms) => {
    s.fragmentShader = s.fragmentShader.replace('#include <map_fragment>', `#include <map_fragment>
      diffuseColor.a *= smoothstep(${FADE_FAR.toFixed(1)}, ${FADE_NEAR.toFixed(1)}, length(cameraPosition - vHbW)) * 0.95;`);
  };
}
function paint(g: THREE.BufferGeometry, color: number): THREE.BufferGeometry {
  const c = new THREE.Color(color), n = g.attributes.position.count, col = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { col[i * 3] = c.r; col[i * 3 + 1] = c.g; col[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  return g;
}
function colBox(w: number, h: number, d: number, x: number, y: number, z: number, yaw: number, color: number): THREE.BufferGeometry {
  const g = paint(new THREE.BoxGeometry(w, h, d), color);
  g.applyMatrix4(new THREE.Matrix4().makeRotationY(yaw).setPosition(x, y, z));
  return g;
}
function colCyl(rt: number, rb: number, h: number, x: number, y: number, z: number, color: number, seg = 10): THREE.BufferGeometry {
  const g = paint(new THREE.CylinderGeometry(rt, rb, h, seg), color);
  g.translate(x, y, z);
  return g;
}
export class MidlinePbr implements System {
  // Exactly 4 materials: paverMat + brickMat (textured patches, one merged mesh each),
  // standMat (vertex-colour: all standing parts), signMat (banners + lit facade panels).
  private root = new THREE.Group();
  private paverMat: THREE.Material | null = null;
  private brickMat: THREE.Material | null = null;
  private standMat: THREE.MeshStandardMaterial | null = null;
  private signMat: THREE.MeshBasicMaterial | null = null;
  private props!: THREE.InstancedMesh;
  private banners!: THREE.InstancedMesh;
  private rings!: InstBatch;
  private stallX = 0; private stallZ = 0;
  private parasols: { x: number; z: number }[] = [];
  private crates: { x: number; z: number; wilted: boolean }[] = [];
  private texturesOk = true;
  private visible = false;
  private rootShown = false;
  private disposed = false;
  private ringsInit = false;
  private ringLastShift = false;
  private ringLastNext = -1;
  private lastPulse = -1;
  private shift = false; private shiftLeft = 0; private next = 0; private hold = 0;
  private snackCd = 0; private done = 0;
  private hint = document.createElement('div');
  private scratchM = new THREE.Matrix4();
  private scratchC = new THREE.Color();

  constructor(private game: Game) {
    (game as any).midlinePbr = this;
    this.root.name = 'midline-pbr'; this.root.visible = false;
    game.gfx.scene.add(this.root);
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffe9b0;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    this.buildPatches();
    this.buildStallsAndProps();
    this.buildBanners();
    this.buildRings();
    fetch('/assets/textures/pavement_03/pavement_03_diff_1k.jpg').then((r) => { r.body?.cancel(); if (!r.ok) this.texturesOk = false; })
      .catch(() => { this.texturesOk = false; });
  }

  debug() {
    return { active: this.shift || this.hold > 0, visible: this.visible, patches: (this.paverMat ? 1 : 0) + (this.brickMat ? 1 : 0),
      crates: CRATES, shift: this.shift, next: this.next, done: this.done,
      wet: +globalUniforms.uWet.value.toFixed(2), texturesOk: this.texturesOk };
  }

  private buildPatches() {
    try {
      this.paverMat = hook(new THREE.MeshStandardMaterial({
        map: tex('pavement_03', 'diff', true), normalMap: tex('pavement_03', 'nor_gl', false),
        roughnessMap: tex('pavement_03', 'rough', false), roughness: 1, metalness: 0.02,
        transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
      }), 'midline-paver-v1', baseHook, worldUVHook(1 / 2.2), fadeHook(), wetHook(1.25));
      this.brickMat = hook(new THREE.MeshStandardMaterial({
        map: tex('red_brick_03', 'diff', true), normalMap: tex('red_brick_03', 'nor_gl', false),
        roughnessMap: tex('red_brick_03', 'rough', false), roughness: 0.95, metalness: 0,
        transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
      }), 'midline-brick-v1', baseHook, worldUVHook(1 / 1.6), fadeHook(), wetHook(0.9));
      const pavers: THREE.BufferGeometry[] = [];
      const bricks: THREE.BufferGeometry[] = [];
      for (const b of BLOCKS) {
        const w = ROAD - 2 * INSET, cx = b.x0 + ROAD / 2, cz = b.z0 + ROAD / 2;
        if (districtAt(cx, cz).key !== 'midtown') continue; // block belongs to its centre's district: neon/downtown blocks keep their own pavement
        const g = new THREE.PlaneGeometry(w, w); g.rotateX(-Math.PI / 2); g.translate(cx, SIDE_Y, cz);
        pavers.push(g);
      }
      if (cityArt.sheets) for (const b of this.game.city.buildings) { // the 3 m brick band covered the shopfronts: off (?sheets=1)
        if (b.x < ROAD + INSET || b.x > 2 * ROAD + ROAD - INSET || b.z < -2 * ROAD + INSET || b.z > ROAD + ROAD - INSET) continue;
        // A plinth belongs to the block it touches: judge by that block's centre, not the building's own spot on a border.
        if (districtAt((Math.floor(b.x / ROAD) + 0.5) * ROAD, (Math.floor(b.z / ROAD) + 0.5) * ROAD).key !== 'midtown') continue;
        if (b.w > ROAD - 2 * INSET || b.d > ROAD - 2 * INSET) continue;
        const off = 0.18;
        const mk = (w: number, h: number, x: number, y: number, z: number, yaw: number) => {
          const g = new THREE.PlaneGeometry(w, h); g.rotateY(yaw); g.translate(x, y, z); return g;
        };
        const y = (b.y0 ?? 0) + PLINTH_H / 2;
        bricks.push(mk(b.w + 0.1, PLINTH_H, b.x, y, b.z - b.d / 2 - off, 0));
        bricks.push(mk(b.w + 0.1, PLINTH_H, b.x, y, b.z + b.d / 2 + off, Math.PI));
        bricks.push(mk(b.d + 0.1, PLINTH_H, b.x - b.w / 2 - off, y, b.z, -Math.PI / 2));
        bricks.push(mk(b.d + 0.1, PLINTH_H, b.x + b.w / 2 + off, y, b.z, Math.PI / 2));
      }
      // One mesh per material: the fade hook is per-vertex (vHbW), so chunking only cost draw calls.
      const flush = (parts: THREE.BufferGeometry[], mat: THREE.Material, name: string) => {
        if (!parts.length) return;
        const geo = mergeGeometries(parts); parts.forEach((p) => p.dispose());
        if (!geo) return;
        const mesh = new THREE.Mesh(geo, mat);
        mesh.name = name; mesh.renderOrder = 2; mesh.receiveShadow = true;
        this.root.add(mesh);
      };
      flush(pavers, this.paverMat, 'midline-paver'); flush(bricks, this.brickMat, 'midline-brick');
    } catch { this.texturesOk = false; }
  }

  private buildStallsAndProps() {
    const rng = mulberry(362);
    const parts: THREE.BufferGeometry[] = []; // standing parts: one merged mesh, standMat
    const glowParts: THREE.BufferGeometry[] = []; // lit facade panels: one merged mesh, signMat
    // Facade trim on the sidewalks of streets x=0 and x=164 (11.2 m out: clear of both lanes).
    // Frames / sign boards join the standing batch; lit panels join the glow batch.
    for (const roadX of [0, 164]) for (const side of [-1, 1]) for (let i = 0, z = -156; z <= 156; i++, z += 20) {
      const x = roadX + side * 11.2, fx = side * 0.18, gx = x - fx - side * 0.16;
      parts.push(colBox(0.3, 3.6, 0.18, x - fx, 1.8, z - 1.7, 0, COL.steel));
      parts.push(colBox(0.3, 3.6, 0.18, x - fx, 1.8, z + 1.7, 0, COL.steel));
      parts.push(colBox(0.24, 2.2, 3.4, x, 2.9, z, 0, (i + (roadX ? 1 : 0) + (side > 0 ? 1 : 0)) % 2 === 0 ? COL.teal : COL.red));
      parts.push(colBox(0.34, 0.7, 4.4, x - fx, 4.55, z, 0, COL.woodD));
      parts.push(colBox(0.34, 0.12, 4.4, x - fx, 4.95, z, 0, COL.cream));
      glowParts.push(paint(new THREE.BoxGeometry(0.16, 0.55, 1.3), i % 2 === 0 ? 0xffd23e : 0x35e0ff).translate(gx, 3.35, z));
      glowParts.push(paint(new THREE.BoxGeometry(0.16, 0.55, 1.3), 0xff6a3d).translate(gx, 3.35, z + 0.9));
    }
    const spots: { x: number; z: number; yaw: number }[] = [];
    for (let bi = 0; bi < BLOCKS.length && spots.length < STALLS; bi++) {
      const b = BLOCKS[bi];
      for (let s = 0; s < 3 && spots.length < STALLS; s++) {
        spots.push({ x: b.x0 + 11, z: b.z0 + 14 + s * 26 + (rng() - 0.5) * 3, yaw: Math.PI / 2 });
      }
    }
    for (const s of spots) {
      const fx = Math.sin(s.yaw), fz = Math.cos(s.yaw);
      const px = s.x - fz, pz = s.z + fx;
      const base = SIDE_Y;
      parts.push(colBox(0.12, 1.05, 0.12, s.x - fz, base + 0.52, s.z + fx, s.yaw, COL.woodD));
      parts.push(colBox(0.12, 1.05, 0.12, s.x + fz, base + 0.52, s.z - fx, s.yaw, COL.woodD));
      parts.push(colBox(0.12, 1.05, 0.12, s.x + fx * 2.6 - fz, base + 0.52, s.z + fz * 2.6 + fx, s.yaw, COL.woodD));
      parts.push(colBox(0.12, 1.05, 0.12, s.x - fx * 2.6 - fz, base + 0.52, s.z - fz * 2.6 + fx, s.yaw, COL.woodD));
      parts.push(colBox(3.4, 0.09, 1.2, s.x + fx * 1.3, base + 1.02, s.z + fz * 1.3, s.yaw, COL.wood));
      for (let i = 0; i < 5; i++) {
        const c = i % 2 === 0 ? (spots.indexOf(s) % 2 === 0 ? COL.red : COL.teal) : COL.cream;
        parts.push(colBox(0.66, 0.05, 1.35, s.x + fx * (0.35 + i * 0.66) - fz * 0.0, base + 2.15, s.z + fz * (0.35 + i * 0.66), s.yaw, c));
      }
      parts.push(colBox(1.5, 0.5, 0.8, s.x + fx * 1.3, base + 0.85, s.z + fz * 1.3, s.yaw, COL.cream));
      parts.push(colCyl(0.09, 0.11, 0.5, s.x + fx * 0.9, base + 1.2, s.z + fz * 0.9, COL.red, 8));
      void px; void pz;
    }
    for (let i = 0; i < 8; i++) {
      const s = spots[i * 3 % spots.length];
      const x = s.x + 0.2, z = s.z + 6;
      this.parasols.push({ x, z });
      parts.push(colCyl(0.04, 0.04, 2.1, x, SIDE_Y + 1.05, z, COL.steel, 6));
      parts.push(paint(new THREE.ConeGeometry(1.7, 0.5, 10), i % 2 === 0 ? COL.red : COL.teal).translate(x, SIDE_Y + 2.25, z));
    }
    const geo = mergeGeometries(parts); parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.standMat = mats.std({ vertexColors: true, roughness: 0.8, metalness: 0.05 });
    this.signMat = mats.basic({ vertexColors: true, transparent: true, opacity: 0.92, side: THREE.DoubleSide, depthWrite: false });
    const stalls = new THREE.Mesh(geo, this.standMat);
    stalls.name = 'midline-stalls'; stalls.castShadow = true; stalls.receiveShadow = true;
    this.root.add(stalls);
    if (glowParts.length) {
      const glowGeo = mergeGeometries(glowParts); glowParts.forEach((g) => g.dispose());
      if (glowGeo) {
        const glow = new THREE.Mesh(glowGeo, this.signMat);
        glow.name = 'midline-facade-glow'; glow.renderOrder = 3;
        this.root.add(glow);
      }
    }
    if (spots.length) { this.stallX = spots[0].x; this.stallZ = spots[0].z; }
    const crateGeo = mergeGeometries([
      paint(new THREE.BoxGeometry(0.9, 0.7, 0.9).translate(0, 0.35, 0), COL.wood),
      paint(new THREE.CylinderGeometry(0.34, 0.34, 0.8, 10).translate(1.05, 0.4, 0.2), COL.woodD),
    ])!;
    this.props = new THREE.InstancedMesh(crateGeo, this.standMat!, CRATES);
    this.props.name = 'midline-props'; this.props.castShadow = true;
    const m = new THREE.Matrix4(), q = new THREE.Quaternion(), pos = new THREE.Vector3(), sc = new THREE.Vector3();
    for (let i = 0; i < CRATES; i++) {
      const s = spots[i % spots.length];
      const fx = Math.sin(s.yaw), fz = Math.cos(s.yaw);
      const x = s.x + fx * 1.3 + (rng() - 0.5) * 1.4, z = s.z + fz * 1.3 + (rng() - 0.5) * 1.4;
      this.crates.push({ x, z, wilted: i === 1 });
      pos.set(x, SIDE_Y, z); q.setFromAxisAngle(new THREE.Vector3(0, 1, 0), rng() * 3.14);
      const k = 0.8 + rng() * 0.45; sc.set(k, k, k); m.compose(pos, q, sc);
      this.props.setMatrixAt(i, m);
      this.scratchC.setHex([0xd8b26a, 0xb98a4a, 0x9db36a, 0xc26a4a][i % 4]); this.props.setColorAt(i, this.scratchC);
    }
    this.props.instanceMatrix.needsUpdate = true;
    if (this.props.instanceColor) this.props.instanceColor.needsUpdate = true;
    this.root.add(this.props);
  }

  private buildBanners() {
    const geo = paint(new THREE.PlaneGeometry(5, 1.1), 0xffffff); // white vertex colours: signMat is vertexColors, per-instance colour tints them
    this.banners = new THREE.InstancedMesh(geo, this.signMat!, BANNERS);
    this.banners.name = 'midline-banners'; this.banners.renderOrder = 3; this.banners.frustumCulled = false; this.banners.visible = true;
    const m = new THREE.Matrix4(), q = new THREE.Quaternion(), pos = new THREE.Vector3(), sc = new THREE.Vector3(1, 1, 1);
    for (let i = 0; i < BANNERS; i++) {
      pos.set(118 + i * 12, 3.4, -90 + (i % 4) * 55); q.setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI / 2);
      m.compose(pos, q, sc); this.banners.setMatrixAt(i, m);
      this.scratchC.setHex([0xc23a2a, 0x1f7a7a, 0xffb020, 0x3f8f4a][i % 4]); this.banners.setColorAt(i, this.scratchC);
    }
    this.banners.instanceMatrix.needsUpdate = true;
    if (this.banners.instanceColor) this.banners.instanceColor.needsUpdate = true;
    this.root.add(this.banners);
  }

  private buildRings() {
    // shared ring markers (one draw for every ring in the city)
    this.rings = inst.batch('ring', 6, { owner: this.root, base: new THREE.Matrix4().makeScale(1.65, 1.65, 1.65) });
    this.rings.name = 'midline-shift-rings';
  }

  private refreshRings(time: number) {
    if (this.disposed || !this.rings || !this.crates.length) return;
    const stateChanged = !this.ringsInit || this.ringLastShift !== this.shift || this.ringLastNext !== this.next;
    if (!stateChanged) {
      if (!this.shift) return; // idle rings already placed once: no matrix or colour writes
      const c = this.crates[this.next]; // only the current ring pulses
      if (!c) return;
      const pulse = 1 + Math.sin(time * 4) * 0.08;
      if (Math.abs(pulse - this.lastPulse) < 0.0015) return; // unchanged: no matrix / colour write
      this.lastPulse = pulse;
      this.scratchM.makeScale(pulse, 1, pulse).setPosition(c.x, SIDE_Y + 0.04, c.z);
      this.rings.setMatrixAt(this.next, this.scratchM);
      this.scratchC.setHex(0xffd23e);
      this.rings.setColorAt(this.next, this.scratchC);
      return;
    }
    for (let i = 0; i < 6; i++) {
      const c = this.crates[i]; if (!c) continue;
      const cur = this.shift && i === this.next, done = this.shift && i < this.next;
      const pulse = cur ? 1 + Math.sin(time * 4) * 0.08 : 1;
      this.scratchM.makeScale(pulse, 1, pulse).setPosition(c.x, SIDE_Y + 0.04, c.z);
      this.rings.setMatrixAt(i, this.scratchM);
      this.scratchC.setHex(done ? 0x3cdc5a : cur ? 0xffd23e : this.shift ? 0x4a9ab0 : 0x334455);
      this.rings.setColorAt(i, this.scratchC);
    }
    this.lastPulse = this.shift ? 1 + Math.sin(time * 4) * 0.08 : -1;
    this.ringsInit = true; this.ringLastShift = this.shift; this.ringLastNext = this.next;
  }

  private setHint(text: string) { if (this.hint.textContent !== text) { this.hint.textContent = text; this.hint.style.opacity = text ? '1' : '0'; } }

  private startShift() {
    this.shift = true; this.shiftLeft = SHIFT_SECS; this.next = 0; this.hold = 0;
    this.game.bus.emit('toast', { big: 'MARKET-KEEPER SHIFT', small: 'Visit the 6 marked crates in order - hold E at each' });
  }

  private completeCrate() {
    const wilted = this.crates[this.next].wilted;
    this.next++; this.hold = 0;
    if (this.next >= 6) {
      this.shift = false; this.done++;
      const pay = 120 + Math.floor(Math.random() * 131) + (wilted ? 30 : 0);
      this.game.bus.emit('cash', { amount: pay, reason: 'midline market-keeper shift' });
      this.game.bus.emit('toast', { big: 'SHIFT DONE!', small: `All 6 crates stocked - paid +${pay} dollars` });
    } else {
      this.game.bus.emit('toast', { big: 'CRATE STOCKED', small: `${this.next} of 6${this.crates[this.next].wilted ? ' - next crate is wilted, bonus inside' : ''}` });
    }
  }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    // First line after the camera read: far from the whole feature (x 0..246, z -164..164) do nothing.
    // 300 m is far beyond 60 m, so nothing near the camera is ever hidden by this.
    const nx = Math.max(0, Math.min(246, cam.x)), nz = Math.max(-164, Math.min(164, cam.z));
    if (Math.hypot(cam.x - nx, cam.z - nz) > 300) { if (this.rootShown) { this.root.visible = false; this.rootShown = false; this.visible = false; this.setHint(''); } return; }
    if (dt <= 0) return;
    const p = this.game.player.position;
    if (!this.rootShown) { this.root.visible = true; this.rootShown = true; this.visible = true; }
    this.snackCd = Math.max(0, this.snackCd - dt);
    let hint = '';
    const onFoot = !this.game.player.vehicle;
    if (this.shift) {
      this.shiftLeft -= dt;
      if (this.shiftLeft <= 0) {
        this.shift = false; this.hold = 0;
        this.game.bus.emit('toast', { big: 'SHIFT OVER', small: 'Out of time - start again at the stall' });
      } else if (onFoot) {
        const c = this.crates[this.next];
        const d = Math.hypot(p.x - c.x, p.z - c.z);
        if (d < 2.4) {
          if (this.game.input.down('KeyE')) this.hold += dt; else this.hold = 0;
          hint = `Hold E - crate ${this.next + 1}/6 (${Math.min(HOLD_SECS, this.hold).toFixed(1)} / ${HOLD_SECS.toFixed(1)} s)`;
          if (this.hold >= HOLD_SECS) this.completeCrate();
        } else {
          this.hold = 0;
          if (d < 14) hint = `Crate ${this.next + 1}/6 - hold E inside the gold ring`;
        }
      }
      if (this.shift && onFoot && this.crates[this.next] && Math.hypot(p.x - this.crates[this.next].x, p.z - this.crates[this.next].z) < 150)
        this.game.frameBlips.push({ x: this.crates[this.next].x, z: this.crates[this.next].z, color: '#ffd23e', size: 2 });
    } else if (onFoot) {
      if (Math.hypot(p.x - this.stallX, p.z - this.stallZ) < 3.2) {
        hint = 'E - start market-keeper shift (6 crates)';
        if (this.game.input.pressed('KeyE')) this.startShift();
      } else {
        let nearest = 3;
        for (const pa of this.parasols) { const d = Math.hypot(p.x - pa.x, p.z - pa.z); if (d < nearest) { nearest = d; hint = this.snackCd > 0 ? 'Parasol snack cooling down' : 'E - parasol snack (5 dollars, +10 HP)'; } }
        if (hint && this.game.input.pressed('KeyE') && this.snackCd <= 0) {
          this.snackCd = 30;
          this.game.bus.emit('cash', { amount: -5, reason: 'midline market snack' });
          this.game.player.health = Math.min((this.game.player as any).maxHealth ?? 100, this.game.player.health + 10);
          this.game.bus.emit('toast', { big: 'MARKET SNACK', small: 'Cool shade, warm juice. +10 HP' });
          hint = '';
        }
      }
    }
    this.setHint(hint);
    this.refreshRings(this.game.time);
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.rings?.dispose();
    this.game.gfx.scene.remove(this.root);
    this.root.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.paverMat?.dispose(); this.brickMat?.dispose(); // shared standMat / signMat: never disposed here
    this.paverMat = null; this.brickMat = null;
    this.hint.remove();
    delete (this.game as any).midlinePbr;
  }
}

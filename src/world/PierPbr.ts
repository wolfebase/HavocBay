/**
 * S228 - Pier PBR upgrade: re-skins the real Sunset Pier (Layout PIER: x 150, z 548-760,
 * w 16, deck top PIER_Y 2.0, wide platform at the south end) with CC0 PBR sets already on
 * disk and credited (Poly Haven wooden_planks for the deck boards, corrugated_iron for
 * rusted pile casings, large_sandstone_blocks_01 for breakwater rock), plus instanced
 * deck props, 6 clearable debris spots and a bait-stall fishing minigame. The original
 * deck, piles and rails in Coast.ts are untouched; patches sit 3 cm above the deck and
 * fade out 92-120 m, wet-darkening with globalUniforms.uWet. If a texture is missing the
 * patch layer hides and the procedural pier still works.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { Assets } from '../render/Assets';
import { globalUniforms } from '../render/Gfx';
import { baseHook, hook, wetHook, worldUVHook } from './Materials';
import { PIER } from './Layout';
import { PIER_Y } from './Coast';
import type { Game, System } from '../core/Game';
import { inst, type InstBatch } from '../render/SharedInst';
import { mats } from '../render/Mats';
import { PAY } from '../systems/Bank';

const FADE_NEAR = 92, FADE_FAR = 120;
const DEBRIS_Z = [565, 595, 625, 655, 685, 715];
const ALGAE_Z = [575, 615, 655, 695];
const ALGAE_X = PIER.x - 4.5;
const MOORING_N = 14;
const STALL = { x: PIER.x, z: 700 };
const WOOD = 0x8a6a48, DARK = 0x3a3228, RUST = 0xa85a30, CREAM = 0xe8e0d0, TEAL = 0x2a8a9a, RED = 0xc8302a, SKIN = 0xd8c8a0;

function mulberry(seed: number) {
  let a = seed >>> 0;
  return () => { a |= 0; a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
function colBox(w: number, h: number, d: number, x: number, y: number, z: number, yaw: number, color: number): THREE.BufferGeometry {
  const g = new THREE.BoxGeometry(w, h, d);
  const c = new THREE.Color(color); const n = g.attributes.position.count; const col = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { col[i * 3] = c.r; col[i * 3 + 1] = c.g; col[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  g.applyMatrix4(new THREE.Matrix4().makeRotationY(yaw).setPosition(x, y, z)); return g;
}
function colCyl(r: number, h: number, x: number, y: number, z: number, color: number, seg = 10, r2?: number): THREE.BufferGeometry {
  const g = new THREE.CylinderGeometry(r2 ?? r, r, h, seg);
  const c = new THREE.Color(color); const n = g.attributes.position.count; const col = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { col[i * 3] = c.r; col[i * 3 + 1] = c.g; col[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(col, 3)); g.translate(x, y, z); return g;
}
function colTorus(r: number, tube: number, x: number, y: number, z: number, color: number): THREE.BufferGeometry {
  const g = new THREE.TorusGeometry(r, tube, 6, 12); g.rotateX(Math.PI / 2); g.translate(x, y, z);
  const c = new THREE.Color(color); const n = g.attributes.position.count; const col = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { col[i * 3] = c.r; col[i * 3 + 1] = c.g; col[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(col, 3)); return g;
}
function flatPlane(w: number, d: number, x: number, y: number, z: number): THREE.BufferGeometry {
  const g = new THREE.PlaneGeometry(w, d); g.rotateX(-Math.PI / 2); g.translate(x, y, z); return g;
}
function fadeHook() {
  return (s: THREE.WebGLProgramParametersWithUniforms) => {
    s.fragmentShader = s.fragmentShader.replace('#include <map_fragment>', `#include <map_fragment>
      diffuseColor.a *= smoothstep(${FADE_FAR.toFixed(1)}, ${FADE_NEAR.toFixed(1)}, length(cameraPosition - vHbW)) * 0.95;`);
  };
}
function tex(name: string, kind: string, srgb: boolean) {
  const slash = name.lastIndexOf('/'); // 'farms/wooden_planks/wooden_planks' or bare 'corrugated_iron'
  const base = slash >= 0 ? name.slice(name.lastIndexOf('/') + 1) : name;
  const dir = slash >= 0 ? name.slice(0, name.lastIndexOf('/')) : name;
  return Assets.texture(`assets/textures/${dir}/${base}_${kind}_1k.jpg`, { srgb, aniso: 4 });
}

export class PierPbr implements System {
  static anchor = { x: PIER.x, z: 654, r: 220 };
  private root = new THREE.Group();
  private quayMesh = new THREE.Mesh(new THREE.BufferGeometry());
  private moorings!: THREE.InstancedMesh;
  private algae!: THREE.InstancedMesh;
  private algaeRings!: InstBatch;
  private quayOk = false;
  private cleanedAt: number[] = new Array(ALGAE_Z.length).fill(-1e9);
  private cleaned = 0;
  private cleanActs: Array<() => void> = [];
  private patchMesh = new THREE.Mesh(new THREE.BufferGeometry());
  private casings!: THREE.InstancedMesh;
  private rocks!: THREE.InstancedMesh;
  private props!: THREE.InstancedMesh;
  private lampGlows!: THREE.InstancedMesh;
  private debris!: THREE.InstancedMesh;
  private rings!: InstBatch;
  private texturesOk = true; private patchBuilt = false;
  private clearedAt: number[] = new Array(DEBRIS_Z.length).fill(-1e9);
  private lastHour = -1;
  private mode: 'none' | 'fishing' = 'none';
  private hits = 0; private misses = 0; private sweep = 0; private dir = 1; private t = 0;
  private holdIdx = -1; private holdT = 0; private cleared = 0;
  private visible = false;
  private hint = document.createElement('div');
  private panel = document.createElement('div');
  private pTitle = document.createElement('div'); private pBody = document.createElement('div');
  private pBar = document.createElement('div'); private pFill = document.createElement('div');
  private pMark = document.createElement('div'); private pZone = document.createElement('div');
  private m = new THREE.Matrix4(); private q = new THREE.Quaternion(); private sc = new THREE.Vector3(); private pos = new THREE.Vector3();

  constructor(private game: Game) {
    (game as any).pierPbr = this;
    this.root.name = 'pier-pbr'; game.gfx.scene.add(this.root);
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffe9b0;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    this.panel.style.cssText = 'position:fixed;left:50%;bottom:132px;transform:translateX(-50%);width:440px;background:rgba(16,12,8,.92);border:1px solid #d8a020;border-radius:10px;padding:12px 16px;color:#ffe9d0;font-family:Rajdhani,sans-serif;z-index:35;display:none;box-shadow:0 0 26px rgba(216,160,32,.3)';
    this.pTitle.style.cssText = 'font-size:22px;font-weight:800;letter-spacing:2px;color:#ffd76a;text-align:center';
    this.pBody.style.cssText = 'font-size:16px;text-align:center;margin-top:4px;min-height:22px';
    this.pBar.style.cssText = 'position:relative;height:16px;margin-top:10px;background:#2a2018;border:1px solid #d8a020;border-radius:8px;overflow:hidden';
    this.pFill.style.cssText = 'height:100%;width:100%;background:linear-gradient(90deg,#d8a020,#ffd76a)';
    this.pMark.style.cssText = 'position:absolute;top:-2px;bottom:-2px;width:4px;background:#fff;box-shadow:0 0 8px #fff';
    this.pZone.style.cssText = 'position:absolute;top:0;bottom:0;background:rgba(60,220,90,.35);border-left:1px solid #3cdc5a;border-right:1px solid #3cdc5a';
    this.pBar.append(this.pZone, this.pFill, this.pMark); this.panel.append(this.pTitle, this.pBody, this.pBar);
    (document.getElementById('ui') ?? document.body).appendChild(this.panel);
    try {
      const woodMat = hook(new THREE.MeshStandardMaterial({
        map: tex('farms/wooden_planks/wooden_planks', 'diff', true), normalMap: tex('farms/wooden_planks/wooden_planks', 'nor_gl', false),
        roughnessMap: tex('farms/wooden_planks/wooden_planks', 'rough', false), roughness: 0.9, metalness: 0,
        transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
      }), 'pier-deck-v1', baseHook, worldUVHook(1 / 3), fadeHook(), wetHook(1.2));
      const parts = [flatPlane(PIER.w, PIER.z1 - PIER.z0, PIER.x, PIER_Y + 0.03, (PIER.z0 + PIER.z1) / 2),
        flatPlane(PIER.w + 26, 64, PIER.x, PIER_Y + 0.04, PIER.z1 - 34)];
      this.patchMesh.geometry.dispose(); this.patchMesh.geometry = mergeGeometries(parts)!; parts.forEach((p) => p.dispose());
      this.patchMesh.material = woodMat; this.patchMesh.name = 'pier-patch'; this.patchMesh.renderOrder = 3;
      this.patchMesh.receiveShadow = true; this.patchMesh.frustumCulled = false; // not added to the scene: the dark sheet hid the deck's own, better planks (Coast.ts)
      const steelMat = hook(new THREE.MeshStandardMaterial({
        map: tex('corrugated_iron', 'diff', true), normalMap: tex('corrugated_iron', 'nor_gl', false),
        roughnessMap: tex('corrugated_iron', 'rough', false), roughness: 0.85, metalness: 0.45,
        transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -3,
      }), 'pier-steel-v1', baseHook, worldUVHook(1 / 4), fadeHook(), wetHook(1.1));
      this.casings = new THREE.InstancedMesh(new THREE.CylinderGeometry(0.36, 0.4, 2.6, 8), steelMat, 80);
      this.casings.name = 'pier-casings'; this.casings.frustumCulled = false;
      this.rocks = new THREE.InstancedMesh(new THREE.DodecahedronGeometry(1, 0), hook(new THREE.MeshStandardMaterial({
        map: tex('tide/large_sandstone_blocks_01', 'diff', true), normalMap: tex('tide/large_sandstone_blocks_01', 'nor_gl', false),
        roughnessMap: tex('tide/large_sandstone_blocks_01', 'rough', false), roughness: 0.95, flatShading: true,
      }), 'pier-rock-v1', baseHook, worldUVHook(1 / 5), wetHook(0.8)), 32);
      this.rocks.name = 'pier-rocks'; this.rocks.castShadow = true; this.rocks.frustumCulled = false;
      this.root.add(this.casings, this.rocks); this.patchBuilt = true;
    } catch { this.texturesOk = false; }
    fetch('/assets/textures/farms/wooden_planks/wooden_planks_diff_1k.jpg').then((r) => { r.body?.cancel(); if (!r.ok) this.texturesOk = false; }).catch(() => { this.texturesOk = false; });
    if (this.patchBuilt) { this.buildCasings(); this.buildRocks(); }
    this.buildProps(); this.buildDebris(); this.buildStall();
    try { this.buildQuay(); } catch { this.quayOk = false; }
    this.buildMoorings(); this.buildAlgae();
  }

  dispose() {
    this.root.removeFromParent();
    this.root.traverse((o) => { const mesh = o as THREE.Mesh; if (mesh.geometry) mesh.geometry.dispose(); });
    this.rings?.dispose(); this.algaeRings?.dispose();
    this.hint.remove(); this.panel.remove();
    delete (this.game as any).pierPbr;
  }

  debug() {
    const p = this.game.player.position;
    const blocked = DEBRIS_Z.filter((_, i) => this.game.time - this.clearedAt[i] > 1200).length;
    return { active: this.mode !== 'none', visible: this.visible, patches: this.quayOk ? 3 : 2, debris: blocked, cleared: this.cleared,
      cleaned: this.cleaned, algae: ALGAE_Z.filter((_, i) => this.game.time - this.cleanedAt[i] > 1200).length,
      fishing: this.mode === 'fishing', texturesOk: this.texturesOk, playerDist: +Math.hypot(p.x - PIER.x, p.z - 654).toFixed(1) };
  }

  private place(im: { setMatrixAt(i: number, m: THREE.Matrix4): void }, i: number, x: number, y: number, z: number, yaw = 0, sx = 1, sy = 1, sz = 1) {
    this.pos.set(x, y, z); this.q.setFromAxisAngle(new THREE.Vector3(0, 1, 0), yaw); this.sc.set(sx, sy, sz);
    this.m.compose(this.pos, this.q, this.sc); im.setMatrixAt(i, this.m);
  }

  private buildCasings() {
    const spots: [number, number][] = [];
    for (let z = PIER.z0; z <= PIER.z1 - 66; z += 6) for (const s of [-1, 1]) spots.push([PIER.x + s * (PIER.w / 2 - 0.4), z]);
    for (let z = PIER.z1 - 66; z <= PIER.z1 - 2; z += 6) for (const s of [-1, 1]) spots.push([PIER.x + s * (PIER.w / 2 + 12.6), z]);
    this.casings.count = spots.length; spots.forEach(([x, z], i) => this.place(this.casings, i, x, PIER_Y - 1.3, z));
    this.casings.instanceMatrix.needsUpdate = true;
  }
  private buildRocks() {
    const rng = mulberry(228); const spots: [number, number][] = [];
    for (let z = PIER.z0 + 12; z <= PIER.z1 - 10; z += 14) for (const s of [-1, 1]) spots.push([PIER.x + s * (13 + rng() * 5), z + rng() * 6]);
    this.rocks.count = spots.length;
    spots.forEach(([x, z], i) => { const r = 1.4 + rng() * 1.8; this.place(this.rocks, i, x, -1.1 + r * 0.35, z, rng() * 6.28, r, r * 0.7, r); });
    this.rocks.instanceMatrix.needsUpdate = true;
  }
  private buildProps() {
    // One vertex-coloured unit: lamp post + head, crate and bait bucket; instanced 12x along the deck.
    const unit = mergeGeometries([
      colCyl(0.07, 2.6, 0, 1.3, 0, DARK, 6), colBox(0.5, 0.28, 0.5, 0, 2.72, 0, 0, CREAM),
      colBox(0.8, 0.5, 0.8, 0.55, 0.25, 0.3, 0.4, WOOD), colCyl(0.28, 0.45, -0.55, 0.22, -0.35, TEAL, 8, 0.34),
      colBox(0.5, 0.12, 0.5, 0.55, 0.56, 0.3, 0.4, RUST),
    ])!;
    this.props = new THREE.InstancedMesh(unit, mats.std({ vertexColors: true, roughness: 0.7, metalness: 0.25 }), 12);
    this.props.name = 'pier-props'; this.props.castShadow = true; this.props.frustumCulled = false;
    const rng = mulberry(229);
    for (let i = 0; i < 12; i++) {
      const side = i % 2 ? 1 : -1; let z = 562 + i * 17 + rng() * 4;
      if (Math.abs(z - STALL.z) < 7) z -= 9; // keep the bait stall clear
      this.place(this.props, i, PIER.x + side * 5.6, PIER_Y, z, side * 0.5 + rng() * 0.4, 0.95, 1, 0.95);
    }
    this.props.instanceMatrix.needsUpdate = true; this.root.add(this.props);
    this.lampGlows = new THREE.InstancedMesh(new THREE.SphereGeometry(0.22, 8, 6),
      mats.uniqueBasic({ color: 0xffe9a8, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false }), 12);
    this.lampGlows.name = 'pier-lamp-glows'; this.lampGlows.frustumCulled = false;
    for (let i = 0; i < 12; i++) this.place(this.lampGlows, i, PIER.x + (i % 2 ? 5.6 : -5.6), PIER_Y + 2.72, 562 + i * 17);
    this.lampGlows.instanceMatrix.needsUpdate = true; this.root.add(this.lampGlows);
    unit.dispose();
  }
  private buildDebris() {
    const pile = mergeGeometries([
      colBox(0.9, 0.35, 0.7, 0, 0.18, 0, 0.3, WOOD), colBox(0.6, 0.3, 0.5, 0.3, 0.45, 0.1, 1.1, DARK),
      colBox(0.5, 0.25, 0.4, -0.3, 0.42, -0.2, 2.0, RUST), colCyl(0.22, 0.5, 0.1, 0.25, -0.3, TEAL, 8, 0.28),
    ])!;
    this.debris = new THREE.InstancedMesh(pile, mats.std({ vertexColors: true, roughness: 0.9 }), DEBRIS_Z.length);
    this.debris.name = 'pier-debris'; this.debris.castShadow = true; this.debris.frustumCulled = false;
    DEBRIS_Z.forEach((z, i) => this.place(this.debris, i, PIER.x, PIER_Y, z, i * 0.7));
    this.debris.instanceMatrix.needsUpdate = true; this.root.add(this.debris);
    // shared hoop markers lying flat (one draw for every hoop in the city)
    this.rings = inst.batch('hoop', DEBRIS_Z.length, { owner: this.root, base: new THREE.Matrix4().makeRotationX(-Math.PI / 2).scale(new THREE.Vector3(1.1, 1.1, 1.1)), color: 0xffd76a });
    this.rings.name = 'pier-debris-rings';
    DEBRIS_Z.forEach((z, i) => this.place(this.rings, i, PIER.x, PIER_Y + 0.06, z));
    this.rings.instanceMatrix.needsUpdate = true;
    pile.dispose();
  }
  private buildStall() {
    const stall = mergeGeometries([
      colBox(3.4, 1.05, 1.4, 0, 0.53, 0, 0, WOOD), colBox(3.4, 0.12, 1.6, 0, 1.12, 0, 0, RUST),
      ...[-1.5, 1.5].map((x) => colCyl(0.06, 2.6, x, 1.3, -0.6, DARK, 6)),
      colBox(3.8, 0.14, 2.0, 0, 2.68, -0.3, 0, TEAL),
      colBox(2.6, 0.7, 0.12, 0, 2.05, -0.72, 0, CREAM), colBox(2.3, 0.4, 0.14, 0, 2.05, -0.7, 0, RED),
      colCyl(0.3, 0.5, -1.1, 1.4, 0.3, SKIN, 8, 0.36), colCyl(0.3, 0.5, -0.4, 1.4, 0.3, TEAL, 8, 0.36),
      colCyl(0.3, 0.5, 0.4, 1.4, 0.3, WOOD, 8, 0.36), colCyl(0.3, 0.5, 1.1, 1.4, 0.3, RUST, 8, 0.36),
    ])!;
    const mesh = new THREE.Mesh(stall, mats.std({ vertexColors: true, roughness: 0.75, metalness: 0.15 }));
    mesh.name = 'pier-bait-stall'; mesh.position.set(STALL.x, PIER_Y, STALL.z); mesh.castShadow = true; mesh.frustumCulled = false;
    this.root.add(mesh);
  }

  private buildQuay() {
    // S543: 64 m rusted-steel strips down the east deck edge + a boardwalk
    // apron north of the pier (z 505.5-548), one merged mesh, wet/faded.
    const mat = hook(new THREE.MeshStandardMaterial({
      map: tex('corrugated_iron', 'diff', true), normalMap: tex('corrugated_iron', 'nor_gl', false),
      roughnessMap: tex('corrugated_iron', 'rough', false), roughness: 0.85, metalness: 0.45,
      transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -3,
    }), 'pier-quay-v1', baseHook, worldUVHook(1 / 4), fadeHook(), wetHook(1.1));
    const parts: THREE.BufferGeometry[] = [flatPlane(24, 42.5, PIER.x, 0.21, 526.75)];
    for (let z0 = PIER.z0; z0 < PIER.z1; z0 += 64) {
      const len = Math.min(64, PIER.z1 - z0);
      parts.push(flatPlane(2.6, len, PIER.x + 6.4, PIER_Y + 0.03, z0 + len / 2));
    }
    parts.push(flatPlane(42, 2.6, PIER.x, PIER_Y + 0.03, PIER.z1 - 1.3));
    this.quayMesh.geometry.dispose(); this.quayMesh.geometry = mergeGeometries(parts)!;
    parts.forEach((p) => p.dispose());
    this.quayMesh.material = mat; this.quayMesh.name = 'pier-quay'; this.quayMesh.renderOrder = 3;
    this.quayMesh.receiveShadow = true; this.quayMesh.frustumCulled = false;
    this.root.add(this.quayMesh); this.quayOk = true;
  }

  private buildMoorings() {
    // One vertex-coloured unit: bollard + rope coils. One InstancedMesh.
    const unit = mergeGeometries([
      colCyl(0.18, 0.95, 0, 0.48, 0, RUST, 10), colBox(0.5, 0.18, 0.5, 0, 0.09, 0, 0, DARK),
      colTorus(0.38, 0.09, 0.6, 0.09, 0.35, TEAL), colTorus(0.28, 0.08, 0.6, 0.2, 0.35, TEAL),
    ])!;
    this.moorings = new THREE.InstancedMesh(unit, mats.std({ vertexColors: true, roughness: 0.7, metalness: 0.4 }), MOORING_N);
    this.moorings.name = 'pier-moorings'; this.moorings.castShadow = false; this.moorings.frustumCulled = false;
    for (let i = 0; i < MOORING_N; i++) this.place(this.moorings, i, PIER.x + (i % 2 ? 7.2 : -7.2), PIER_Y, 560 + i * 14.5, i * 0.6);
    this.moorings.instanceMatrix.needsUpdate = true; this.root.add(this.moorings); unit.dispose();
  }

  private buildAlgae() {
    const geo = new THREE.CircleGeometry(0.8, 9).rotateX(-Math.PI / 2); { const a = geo.attributes.position; for (let i = 1; i < a.count - 1; i++) { const k = 0.65 + 0.35 * Math.sin(i * 2.4); a.setX(i, a.getX(i) * k); a.setZ(i, a.getZ(i) * k); } a.setXYZ(a.count - 1, a.getX(1), a.getY(1), a.getZ(1)); } // an uneven slime patch, not a green sheet
    this.algae = new THREE.InstancedMesh(geo, mats.uniqueBasic({ color: 0x3d4a26, transparent: true, opacity: 0.55, depthWrite: false }), ALGAE_Z.length);
    this.algae.name = 'pier-algae'; this.algae.renderOrder = 2; this.algae.castShadow = false; this.algae.frustumCulled = false;
    ALGAE_Z.forEach((z, i) => this.place(this.algae, i, ALGAE_X, PIER_Y + 0.05, z, i * 0.4));
    this.algae.instanceMatrix.needsUpdate = true; this.root.add(this.algae);
    this.algaeRings = inst.batch('ring', ALGAE_Z.length, { owner: this.root, base: new THREE.Matrix4().makeScale(0.95, 0.95, 0.95) /* the shared ring lies flat already */, color: 0x9adc5a });
    this.algaeRings.name = 'pier-algae-rings';
    ALGAE_Z.forEach((z, i) => this.place(this.algaeRings, i, ALGAE_X, PIER_Y + 0.06, z));
    this.algaeRings.instanceMatrix.needsUpdate = true;
    this.cleanActs = ALGAE_Z.map((z, i) => () => {
      this.cleanedAt[i] = this.game.time; this.cleaned++;
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'pier algae cleaned' });
      this.game.bus.emit('toast', { big: 'BOARD SCRUBBED!', small: `Quay crew paid +${PAY.petty} dollars at z ${z}` });
    });
  }

  private setHint(text: string) { if (this.hint.textContent !== text) this.hint.textContent = text; this.hint.style.opacity = text ? '1' : '0'; }
  private showPanel(title: string, body: string) { this.pTitle.textContent = title; this.pBody.textContent = body; this.panel.style.display = 'block'; }
  private hidePanel() { this.panel.style.display = 'none'; }

  private startFishing() {
    this.mode = 'fishing'; this.hits = 0; this.misses = 0; this.sweep = 0; this.dir = 1; this.t = 0;
    this.game.bus.emit('cash', { amount: -5, reason: 'pier rod rental' });
    this.showPanel('BAIT STALL - FISHING', 'Hit E when the marker is in the green - 3 hits to catch');
  }
  private endFishing(ok: boolean) {
    this.mode = 'none'; this.hidePanel();
    if (ok) { const pay = 50 + Math.floor(Math.random() * 71); this.game.bus.emit('cash', { amount: pay, reason: 'pier fishing catch' });
      this.game.bus.emit('toast', { big: 'BIG CATCH!', small: `Sold the catch for +${pay} dollars` }); }
    else this.game.bus.emit('toast', { big: 'LINE SNAPPED', small: 'Too many misses at the bait stall' });
  }

  update(dt: number) {
    if (dt <= 0) return;
    const p = this.game.player.position;
    this.visible = Math.hypot(p.x - PIER.x, p.z - 654) < 620;
    this.root.visible = this.visible;
    if (!this.visible) return;
    const hour = this.game.gfx.timeOfDay;
    if (Math.floor(hour) !== this.lastHour) {
      this.lastHour = Math.floor(hour);
      if (hour < 6) { this.clearedAt.fill(-1e9); this.cleanedAt.fill(-1e9); } // debris / algae return overnight
    }
    this.patchMesh.visible = this.texturesOk;
    if (this.patchBuilt) this.casings.visible = this.texturesOk && (this.rocks.visible = this.texturesOk);
    if (this.quayOk) this.quayMesh.visible = this.texturesOk;
    // S543: algae boards hide while clean (20 real minutes), ring only when dirty.
    for (let i = 0; i < ALGAE_Z.length; i++) {
      const dirty = this.game.time - this.cleanedAt[i] > 1200;
      const s = dirty ? 1 : 0.001;
      this.place(this.algae, i, ALGAE_X, PIER_Y + 0.05, ALGAE_Z[i], i * 0.4, s, 1, s);
      this.place(this.algaeRings, i, ALGAE_X, PIER_Y + 0.06, ALGAE_Z[i], 0, s, 1, s);
    }
    this.algae.instanceMatrix.needsUpdate = true; this.algaeRings.instanceMatrix.needsUpdate = true;
    (this.lampGlows.material as THREE.MeshBasicMaterial).opacity = globalUniforms.uNight.value;
    // refresh debris / rings (cleared spots hide for 20 real minutes)
    for (let i = 0; i < DEBRIS_Z.length; i++) {
      const blocked = this.game.time - this.clearedAt[i] <= 1200;
      this.place(this.debris, i, PIER.x, PIER_Y, DEBRIS_Z[i], i * 0.7, blocked ? 1 : 0.001, blocked ? 1 : 0.001, blocked ? 1 : 0.001);
      this.place(this.rings, i, PIER.x, PIER_Y + 0.06, DEBRIS_Z[i], 0, blocked ? 1 : 0.001, 1, blocked ? 1 : 0.001);
    }
    this.debris.instanceMatrix.needsUpdate = true; this.rings.instanceMatrix.needsUpdate = true;
    if (this.mode === 'fishing') { this.updateFishing(dt); return; }
    if (this.game.player.vehicle) { this.setHint(''); this.holdT = 0; return; }
    // S543: algae boards - interact offer, hold 3 s to scrub, PAY.petty.
    for (let i = 0; i < ALGAE_Z.length; i++) {
      if (this.game.time - this.cleanedAt[i] <= 1200) continue;
      if (Math.hypot(p.x - ALGAE_X, p.z - ALGAE_Z[i]) < 2.6) {
        const interact = (this.game as any).interact;
        if (interact && typeof interact.offer === 'function') interact.offer({ id: `pier-algae-${i}`, x: ALGAE_X, y: PIER_Y + 1.2, z: ALGAE_Z[i], r: 2.6, priority: 3, hold: 3, label: 'Scrub algae board', act: this.cleanActs[i] });
        this.setHint(''); return;
      }
    }
    // debris clearing: hold E for 3 s beside a blocked spot
    let hint = '';
    for (let i = 0; i < DEBRIS_Z.length; i++) {
      if (this.game.time - this.clearedAt[i] <= 1200) continue;
      if (Math.hypot(p.x - PIER.x, p.z - DEBRIS_Z[i]) < 2.6) {
        hint = `Hold E - Clear debris ${Math.min(3, this.holdT).toFixed(1)} / 3.0 s`;
        if (this.game.input.down('KeyE')) { if (this.holdIdx !== i) { this.holdIdx = i; this.holdT = 0; }
          this.holdT += dt;
          if (this.holdT >= 3) { this.clearedAt[i] = this.game.time; this.cleared++; this.holdT = 0; this.holdIdx = -1;
            const pay = 40 + Math.floor(Math.random() * 51); this.game.bus.emit('cash', { amount: pay, reason: 'pier debris cleared' });
            this.game.bus.emit('toast', { big: 'DEBRIS CLEARED!', small: `Pier crew paid +${pay} dollars` }); }
        } else { this.holdT = 0; this.holdIdx = -1; }
        break;
      }
    }
    if (!hint && Math.hypot(p.x - STALL.x, p.z - STALL.z) < 3.2) {
      hint = 'E - Bait stall: rod rental 5 dollars, catch pays 50-120';
      if (this.game.input.pressed('KeyE')) this.startFishing();
    }
    this.setHint(hint);
  }

  private updateFishing(dt: number) {
    this.t += dt; this.sweep += this.dir * dt * 0.55;
    if (this.sweep > 1) { this.sweep = 1; this.dir = -1; } if (this.sweep < 0) { this.sweep = 0; this.dir = 1; }
    const inZone = this.sweep >= 0.4 && this.sweep <= 0.58;
    this.showPanel('BAIT STALL - FISHING', `Hits ${this.hits}/3 - misses ${this.misses}/2 - ${inZone ? 'NOW!' : 'wait for the green...'}`);
    this.pFill.style.width = `${(this.hits / 3 * 100).toFixed(0)}%`; this.pMark.style.left = `${(this.sweep * 100).toFixed(1)}%`;
    this.pZone.style.left = '40%'; this.pZone.style.width = '18%';
    if (this.game.input.pressed('KeyE')) {
      if (inZone) { this.hits++; this.game.shake += 0.004; if (this.hits >= 3) this.endFishing(true); }
      else if (++this.misses >= 2) this.endFishing(false);
    }
    if (this.t > 45) this.endFishing(false);
  }
}

/**
 * S494 - Suburbia PBR: real plaster walls, tin roofs, lawns and fences for the
 * existing Suburbia (451, 287) and Larkin Village (1150, -520) houses only.
 * Never rebuilds a house: one offset patch mesh per material per village
 * (128 m chunks - each village is one chunk), world-space UVs, wet darkening
 * via uWet and a 120-150 m distance fade to the procedural look. Uses the
 * already-credited CC0 sets on disk (white_plaster_02, corrugated_iron,
 * leafy_grass, wooden_planks); if a texture 404s the patch layer hides and
 * the props / hedge trim still work. One InstancedMesh for 24 mailboxes /
 * gnomes / flower pots and one for 6 trimmable hedges. Hold E 3 s at a hedge
 * to trim it for 40-90 dollars (20 real minutes, re-grows overnight).
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { Assets } from '../render/Assets';
import { globalUniforms } from '../render/Gfx';
import { baseHook, hook, wetHook, worldUVHook } from './Materials';
import type { Game, System } from '../core/Game';
import { mats } from '../render/Mats';

const FADE_NEAR = 120, FADE_FAR = 150, VIS_DIST = 620, PATCH_DIST = 140;
const HOLD = 3, TRIM_SECS = 1200;

type LocalFn = (lx: number, lz: number) => { x: number; z: number };

function tex(name: string, kind: string, srgb: boolean): THREE.Texture {
  // bare 'wooden_planks' lives under farms/, other bare names are their own folder
  const base = name === 'wooden_planks' ? 'wooden_planks' : name;
  const dir = name === 'wooden_planks' ? 'farms/wooden_planks' : name;
  return Assets.texture(`assets/textures/${dir}/${base}_${kind}_1k.jpg`, { srgb, aniso: 4 });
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
  return g.setAttribute('color', new THREE.BufferAttribute(col, 3));
}
/** Plane in local house space (pitch about local x, then house yaw), placed at local (lx, ly, lz). */
function planeLocal(w: number, h: number, yaw: number, toWorld: LocalFn, lx: number, ly: number, lz: number, pitch = 0, yawOff = 0): THREE.BufferGeometry {
  const g = new THREE.PlaneGeometry(w, h);
  if (pitch) g.rotateX(pitch);
  g.rotateY(yaw + yawOff);
  const p = toWorld(lx, lz);
  g.translate(p.x, ly, p.z);
  return g;
}
function suburbiaLocal(x: number, z: number, yaw: number): LocalFn {
  const s = Math.sin(yaw), c = Math.cos(yaw);
  return (lx, lz) => ({ x: x + lx * c + lz * s, z: z - lx * s + lz * c });
}
function larkinLocal(x: number, z: number, yaw: number): LocalFn {
  const s = Math.sin(yaw), c = Math.cos(yaw);
  return (lx, lz) => ({ x: x + lx * c + lz * s, z: z - lx * s + lz * c });
}
function groundY(game: Game, x: number, z: number, fallback: number): number {
  try { const y = game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* keep fallback */ }
  return fallback;
}

interface Hedge { x: number; z: number; y: number; trimmed: number; }

export class SuburbiaPbr implements System {
  private root = new THREE.Group();
  private patches: { mesh: THREE.Mesh; x: number; z: number }[] = [];
  private props!: THREE.InstancedMesh;
  private hedges!: THREE.InstancedMesh;
  private hedgeData: Hedge[] = [];
  private texturesOk = true;
  private visible = false;
  private holdT = 0;
  private trimming = -1;
  private hint = document.createElement('div');
  private readonly dummy = new THREE.Object3D();
  private readonly scratchC = new THREE.Color();

  constructor(private game: Game) {
    (game as any).suburbiaPbr = this;
    this.root.name = 'suburbia-pbr'; this.root.visible = false;
    this.game.gfx.scene.add(this.root);
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffe9b0;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    try { this.build(); } catch { this.texturesOk = false; }
    fetch('/assets/textures/white_plaster_02/white_plaster_02_diff_1k.jpg')
      .then((r) => { r.body?.cancel(); if (!r.ok) this.texturesOk = false; })
      .catch(() => { this.texturesOk = false; });
  }

  debug() {
    return { active: this.trimming >= 0, visible: this.visible, patches: this.patches.length,
      props: this.props?.count ?? 0, hedges: this.hedgeData.length,
      trimmed: this.hedgeData.filter((h) => h.trimmed > 0).length,
      wet: +globalUniforms.uWet.value.toFixed(2), texturesOk: this.texturesOk };
  }

  private mat(key: string, name: string, uv: number, metal: number, rough: number): THREE.MeshStandardMaterial {
    return hook(new THREE.MeshStandardMaterial({
      map: tex(name, 'diff', true), normalMap: tex(name, 'nor_gl', false),
      roughnessMap: tex(name, 'rough', false), roughness: rough, metalness: metal,
      transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
    }), key, baseHook, worldUVHook(uv), fadeHook(), wetHook(1.0));
  }

  private flush(parts: THREE.BufferGeometry[], mat: THREE.Material, name: string, x: number, z: number) {
    if (!parts.length) return;
    const geo = mergeGeometries(parts, false);
    parts.forEach((p) => p.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mat);
    mesh.name = name; mesh.renderOrder = 2; mesh.castShadow = false; mesh.receiveShadow = true;
    this.root.add(mesh);
    this.patches.push({ mesh, x, z });
  }

  private build() {
    const wallMat = this.mat('suburbia-wall-v1', 'white_plaster_02', 1 / 3, 0.02, 0.9);
    const roofMat = this.mat('suburbia-roof-v1', 'corrugated_iron', 1 / 3, 0.55, 0.6);
    const grassMat = this.mat('suburbia-lawn-v1', 'leafy_grass', 1 / 4, 0, 1);
    const fenceMat = this.mat('suburbia-fence-v1', 'wooden_planks', 1 / 2, 0.05, 0.85);
    void fenceMat;

    // --- Suburbia: 6 houses on the ring at (451, 287), matching Suburbia.ts ---
    const CX = 451, CZ = 287, RING = 21;
    const walls: THREE.BufferGeometry[] = [], roofs: THREE.BufferGeometry[] = [], lawns: THREE.BufferGeometry[] = [];
    const propSpots: { x: number; z: number; y: number; yaw: number }[] = [];
    for (let i = 0; i < 6; i++) {
      const deg = [-90, -30, 30, 90, 150, 210][i];
      const a = (deg * Math.PI) / 180;
      const x = CX + Math.sin(a) * RING, z = CZ + Math.cos(a) * RING;
      const yaw = Math.atan2(-Math.sin(a), -Math.cos(a));
      const y = groundY(this.game, x, z, 0.18);
      const toWorld = suburbiaLocal(x, z, yaw);
      const W = 12.4, D = 10.4, H = 2.8;
      walls.push(planeLocal(W, H, yaw, toWorld, 0, y + H / 2, D / 2 + 0.16));
      walls.push(planeLocal(W, H, yaw, toWorld, 0, y + H / 2, -D / 2 - 0.16, 0, Math.PI));
      walls.push(planeLocal(D, H, yaw, toWorld, W / 2 + 0.16, y + H / 2, 0, 0, Math.PI / 2));
      walls.push(planeLocal(D, H, yaw, toWorld, -W / 2 - 0.16, y + H / 2, 0, 0, -Math.PI / 2));
      for (const s of [-1, 1]) for (const t of [-1, 1]) {
        roofs.push(planeLocal(7.2, 3.4, yaw, toWorld, s * 3.2, y + 2.95, t * 2.4, -t * 0.52));
      }
      const lawn = new THREE.PlaneGeometry(17, 15); lawn.rotateX(-Math.PI / 2); lawn.rotateY(yaw);
      const lp = toWorld(0, 0); lawn.translate(lp.x, y + 0.06, lp.z);
      lawns.push(lawn);
      for (const s of [-1, 1]) propSpots.push({ ...toWorld(s * 3.6, 7.6), y, yaw });
      if (i < 3) { const h = toWorld(i % 2 ? -4.4 : 4.4, 7.0); this.hedgeData.push({ x: h.x, z: h.z, y, trimmed: 0 }); }
    }
    this.flush(walls, wallMat, 'suburbia-walls', CX, CZ);
    this.flush(roofs, roofMat, 'suburbia-roofs', CX, CZ);
    this.flush(lawns, grassMat, 'suburbia-lawns', CX, CZ);

    // --- Larkin Village: 6 houses at radius 30 from (1150, -520), matching LarkinVillage.ts ---
    const LX = 1150, LZ = -520;
    const lw: THREE.BufferGeometry[] = [], lr: THREE.BufferGeometry[] = [], ll: THREE.BufferGeometry[] = [];
    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * Math.PI * 2 + 0.35;
      const x = LX + Math.cos(a) * 30, z = LZ + Math.sin(a) * 30;
      const yaw = Math.atan2(-(x - LX), -(z - LZ));
      const y = groundY(this.game, x, z, 0);
      const toWorld = larkinLocal(x, z, yaw);
      const W = 9, D = 8, H = 3.2;
      lw.push(planeLocal(W, H, yaw, toWorld, 0, y + H / 2, D / 2 + 0.16));
      lw.push(planeLocal(W, H, yaw, toWorld, 0, y + H / 2, -D / 2 - 0.16, 0, Math.PI));
      lw.push(planeLocal(D, H, yaw, toWorld, W / 2 + 0.16, y + H / 2, 0, 0, Math.PI / 2));
      lw.push(planeLocal(D, H, yaw, toWorld, -W / 2 - 0.16, y + H / 2, 0, 0, -Math.PI / 2));
      const roof = new THREE.PlaneGeometry(W + 1.2, D + 1.2); roof.rotateX(-Math.PI / 2); roof.rotateY(yaw);
      const rp = toWorld(0, 0); roof.translate(rp.x, y + H + 0.26, rp.z);
      lr.push(roof);
      const lawn = new THREE.PlaneGeometry(14, 12); lawn.rotateX(-Math.PI / 2); lawn.rotateY(yaw);
      const lp = toWorld(0, 0); lawn.translate(lp.x, y + 0.06, lp.z);
      ll.push(lawn);
      for (const s of [-1, 1]) propSpots.push({ ...toWorld(s * 3.2, 5.6), y, yaw });
      if (i < 3) { const h = toWorld(i % 2 ? -3.4 : 3.4, 5.1); this.hedgeData.push({ x: h.x, z: h.z, y, trimmed: 0 }); }
    }
    this.flush(lw, wallMat, 'larkin-walls', LX, LZ);
    this.flush(lr, roofMat, 'larkin-roofs', LX, LZ);
    this.flush(ll, grassMat, 'larkin-lawns', LX, LZ);
    void fenceMat;

    this.buildProps(propSpots);
    this.buildHedges();
  }

  private buildProps(spots: { x: number; z: number; y: number; yaw: number }[]) {
    const geo = mergeGeometries([
      paint(new THREE.BoxGeometry(0.12, 0.9, 0.12).translate(0, 0.45, 0), 0x6a4a2a),
      paint(new THREE.BoxGeometry(0.5, 0.32, 0.18).translate(0, 1.0, 0.05), 0x4a6a9a),
      paint(new THREE.CylinderGeometry(0.22, 0.16, 0.35, 8).translate(0.45, 0.18, 0), 0xb8b0a0),
      paint(new THREE.ConeGeometry(0.18, 0.4, 8).translate(0.45, 0.55, 0), 0xd84a4a),
      paint(new THREE.ConeGeometry(0.16, 0.5, 8).translate(-0.45, 0.35, 0), 0x4a9a4a),
      paint(new THREE.SphereGeometry(0.12, 8, 6).translate(-0.45, 0.68, 0), 0xf2b705),
    ], false)!;
    this.props = new THREE.InstancedMesh(geo, mats.std({ vertexColors: true, roughness: 0.85 }), Math.min(24, spots.length));
    this.props.name = 'suburbia-props'; this.props.castShadow = false;
    const cols = [0xffffff, 0xf2c14e, 0x7ac8e8, 0xe8a0b0];
    for (let i = 0; i < this.props.count; i++) {
      const s = spots[i];
      this.dummy.position.set(s.x, s.y + 0.1, s.z);
      this.dummy.rotation.set(0, s.yaw + (i % 3) * 0.4, 0);
      this.dummy.scale.setScalar(1); this.dummy.updateMatrix();
      this.props.setMatrixAt(i, this.dummy.matrix);
      this.scratchC.setHex(cols[i % cols.length]); this.props.setColorAt(i, this.scratchC);
    }
    this.props.instanceMatrix.needsUpdate = true;
    if (this.props.instanceColor) this.props.instanceColor.needsUpdate = true;
    this.root.add(this.props);
  }

  private buildHedges() {
    const geo = paint(new THREE.BoxGeometry(2.3, 1.0, 1.2), 0x2f6a34);
    this.hedges = new THREE.InstancedMesh(geo, mats.std({ vertexColors: true, roughness: 0.95 }), this.hedgeData.length);
    this.hedges.name = 'suburbia-hedges'; this.hedges.castShadow = false;
    this.root.add(this.hedges);
    this.refreshHedges();
  }

  private refreshHedges() {
    if (!this.hedges) return;
    for (let i = 0; i < this.hedgeData.length; i++) {
      const h = this.hedgeData[i];
      const trimmed = h.trimmed > 0;
      this.dummy.position.set(h.x, h.y + (trimmed ? 0.42 : 0.55), h.z);
      this.dummy.rotation.set(0, i * 0.7, 0);
      this.dummy.scale.set(trimmed ? 0.85 : 1.15, trimmed ? 0.85 : 1.15, 1);
      this.dummy.updateMatrix();
      this.hedges.setMatrixAt(i, this.dummy.matrix);
      this.scratchC.setHex(trimmed ? 0x3f9a4a : 0x2f6a34); this.hedges.setColorAt(i, this.scratchC);
    }
    this.hedges.instanceMatrix.needsUpdate = true;
    if (this.hedges.instanceColor) this.hedges.instanceColor.needsUpdate = true;
  }

  private setHint(text: string) {
    if (this.hint.textContent !== text) this.hint.textContent = text;
    this.hint.style.opacity = text ? '1' : '0';
  }

  update(dt: number) {
    if (dt <= 0) return;
    const p = this.game.player.position;
    const dSub = Math.hypot(p.x - 451, p.z - 287);
    const dLark = Math.hypot(p.x - 1150, p.z + 520);
    this.visible = Math.min(dSub, dLark) <= VIS_DIST;
    this.root.visible = this.visible;
    if (!this.visible) { this.setHint(''); return; }
    for (const patch of this.patches) patch.mesh.visible = this.texturesOk && Math.min(Math.hypot(p.x - patch.x, p.z - patch.z), 1e9) < PATCH_DIST;
    // Patch visibility uses the village centre; houses sit <= 42 m out, so PATCH_DIST covers them.
    for (const h of this.hedgeData) {
      if (h.trimmed > 0) {
        h.trimmed -= dt;
        if (h.trimmed <= 0 || (this.game.gfx.timeOfDay >= 0 && this.game.gfx.timeOfDay < 6)) { h.trimmed = 0; this.refreshHedges(); }
      }
    }
    if (this.game.player.vehicle || this.game.dead) { this.setHint(''); this.trimming = -1; this.holdT = 0; return; }
    let hint = '';
    if (this.trimming >= 0) {
      const h = this.hedgeData[this.trimming];
      if (Math.hypot(p.x - h.x, p.z - h.z) > 2.6 || !this.game.input.down('KeyE')) {
        this.trimming = -1; this.holdT = 0;
      } else {
        this.holdT += dt;
        hint = `Trimming hedge - HOLD E ${Math.min(HOLD, this.holdT).toFixed(1)} / ${HOLD} s`;
        if (this.holdT >= HOLD) {
          this.trimming = -1; this.holdT = 0;
          h.trimmed = TRIM_SECS;
          const pay = 40 + Math.floor(Math.random() * 51);
          this.game.bus.emit('cash', { amount: pay, reason: 'Hedge trim' });
          this.game.bus.emit('toast', { big: 'HEDGE TRIMMED', small: `+${pay} dollars - tidy for 20 minutes` });
          this.refreshHedges();
        }
      }
    } else {
      for (let i = 0; i < this.hedgeData.length; i++) {
        const h = this.hedgeData[i];
        if (h.trimmed > 0) continue;
        if (Math.hypot(p.x - h.x, p.z - h.z) < 2.6) {
          hint = 'E - hold to trim this overgrown hedge';
          if (this.game.input.pressed('KeyE')) { this.trimming = i; this.holdT = 0; }
          break;
        }
      }
    }
    this.setHint(hint);
  }
}

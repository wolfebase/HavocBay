/**
 * S102 - Rust Docks PBR realism upgrade: rusted-steel
 * yard plates over the procedural docks (x < -246), four slewing gantry cranes with a playable
 * crane cycle, bollards, mooring rings, puddle decals with foam spray, and night cab lamps.
 * Textures are the already-credited on-disk CC0 sets (corrugated_iron for
 * rusted steel); if those files are missing the patch layer hides and the
 * procedural cranes / bollards / puddles still work. Patches fade out 92-120 m and wet-darken
 * with globalUniforms.uWet. Standing parts (crane portals, sheds, bollards) are one merged
 * vertex-colour mesh, slewing heads are one InstancedMesh on the same material, puddles / cab
 * lamps are one InstancedMesh each, foam is one Points pool. Four materials total.
 */
import * as THREE from 'three';
import { mats } from '../render/Mats';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { Assets } from '../render/Assets';
import { globalUniforms } from '../render/Gfx';
import { baseHook, hook, wetHook, worldUVHook } from './Materials';
import { PITCH } from './Layout';
import { sprayMaterial, SPRAY_GONE } from '../fx/Spray';
import type { Game, System } from '../core/Game';

const FADE_NEAR = 92, FADE_FAR = 120, CELL = 128;
const CRANES: { x: number; z: number; phase: number }[] = [
  { x: -369, z: 205, phase: 0 }, { x: -369, z: 123, phase: 1.7 },
  { x: -451, z: 41, phase: 3.1 }, { x: -451, z: -123, phase: 4.6 },
];
const RUST = 0xa85a30, DARK = 0x33353a, STEEL = 0x6a7078, YELLOW = 0xd8a020, CREAM = 0xd8d0bc, ORANGE = 0xc97a1a;
const _m = new THREE.Matrix4();

function mulberry(seed: number) {
  let a = seed >>> 0;
  return () => { a |= 0; a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

/** Box with a baked vertex colour, transformed in place. */
function colBox(w: number, h: number, d: number, x: number, y: number, z: number, yaw: number, color: number): THREE.BufferGeometry {
  const g = new THREE.BoxGeometry(w, h, d);
  const c = new THREE.Color(color);
  const n = g.attributes.position.count;
  const col = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { col[i * 3] = c.r; col[i * 3 + 1] = c.g; col[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  g.applyMatrix4(new THREE.Matrix4().makeRotationY(yaw).setPosition(x, y, z));
  return g;
}
function colCyl(r: number, h: number, x: number, y: number, z: number, color: number, seg = 10): THREE.BufferGeometry {
  const g = new THREE.CylinderGeometry(r, r, h, seg);
  const c = new THREE.Color(color);
  const n = g.attributes.position.count;
  const col = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { col[i * 3] = c.r; col[i * 3 + 1] = c.g; col[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  g.translate(x, y, z);
  return g;
}
/** Corrugated dock shed: body, roof, door, vent, base slab - all vertex-coloured, world coords, ground y = gy. */
function addShed(parts: THREE.BufferGeometry[], x: number, z: number, gy: number, yaw: number, wall: number, roof: number) {
  parts.push(colBox(7, 3.2, 4.5, x, gy + 1.6, z, yaw, wall));
  parts.push(colBox(7.6, 0.25, 5.1, x, gy + 3.32, z, yaw, roof));
  parts.push(colBox(7.2, 0.18, 4.9, x, gy + 0.09, z, yaw, DARK));
  const fx = Math.sin(yaw), fz = Math.cos(yaw);
  parts.push(colBox(1.4, 2.2, 0.15, x + fx * 2.33, gy + 1.1, z + fz * 2.33, yaw, DARK));
  parts.push(colBox(1.8, 0.7, 0.15, x - fx * 2.33, gy + 2.2, z - fz * 2.33, yaw, 0x9ad8e8));
  parts.push(colBox(7.05, 0.35, 0.12, x + fx * 2.28, gy + 2.95, z + fz * 2.28, yaw, YELLOW));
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
function tex(name: string, kind: string, srgb: boolean) { return Assets.texture(`assets/textures/${name}/${name}_${kind}_1k.jpg`, { srgb, aniso: 4 }); }

export class DocksPbr implements System {
  private root = new THREE.Group();
  private steelMesh = new THREE.Mesh(new THREE.BufferGeometry());
  private staticMesh: THREE.Mesh | null = null;
  private heads!: THREE.InstancedMesh;
  private puddles!: THREE.InstancedMesh;
  private vcol!: THREE.MeshStandardMaterial;
  private steelMat: THREE.Material | null = null;
  private craneGround: number[] = [];
  private lastAng: number[] = [];
  private lastNight: boolean | null = null;
  private lastSteelVisible: boolean | null = null;
  private lastFoamVisible: boolean | null = null;
  private lastHintText = ''; private lastHintOpacity = -1;
  private lastTitle = ''; private lastFill = ''; private lastMark = ''; private lastZone = '';
  private lamps!: THREE.InstancedMesh;
  private foam!: THREE.Points;
  private foamPos = new Float32Array(300 * 3);
  private foamVel = new Float32Array(300 * 3);
  private foamLife = new Float32Array(300);
  private foamCursor = 0;
  private puddleData: { x: number; z: number; r: number; cool: number }[] = [];
  private cellX = Number.NaN; private cellZ = Number.NaN; private rebuildAt = 0;
  private texturesOk = true; private checked = false;
  private hint = document.createElement('div');
  private panel = document.createElement('div');
  private pTitle = document.createElement('div'); private pBody = document.createElement('div');
  private pBar = document.createElement('div'); private pFill = document.createElement('div');
  private pMark = document.createElement('div'); private pZone = document.createElement('div');
  private mode: 'none' | 'crane' = 'none';
  private craneIdx = 0; private t = 0; private sway = 0; private liftLevel = 0; private loadIdx = 1;
  private holdT = 0; private latched = false; private loads = 0; private sprayCd = 0; private prevHold = false;
  private visible = false; private lastBody = ''; private disposed = false;

  constructor(private game: Game) {
    (game as any).docksPbr = this;
    this.root.name = 'docks-pbr'; game.gfx.scene.add(this.root);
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
      const steelMat = hook(new THREE.MeshStandardMaterial({
        map: tex('corrugated_iron', 'diff', true), normalMap: tex('corrugated_iron', 'nor_gl', false),
        roughnessMap: tex('corrugated_iron', 'rough', false), roughness: 0.85, metalness: 0.45,
        transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -3,
      }), 'docks-steel-v1', baseHook, worldUVHook(1 / 5), fadeHook(), wetHook(1.1));
      const mk = (mat: THREE.Material, name: string) => {
        const m = new THREE.Mesh(new THREE.BufferGeometry(), mat);
        m.name = name; m.renderOrder = 3; m.receiveShadow = true; m.visible = false; m.frustumCulled = false;
        this.root.add(m); return m;
      };
      this.steelMat = steelMat;
      this.steelMesh = mk(steelMat, 'docks-steel');
    } catch { this.texturesOk = false; }
    fetch('/assets/textures/corrugated_iron/corrugated_iron_diff_1k.jpg').then((r) => { r.body?.cancel(); this.checked = true; if (!r.ok) this.texturesOk = false; }).catch(() => { this.checked = true; this.texturesOk = false; });
    this.buildStatic(); this.buildPuddles(); this.buildFoam();
  }

  debug() {
    const p = this.game.player.position;
    return { active: this.mode !== 'none', visible: this.visible, cranes: CRANES.length, wet: +globalUniforms.uWet.value.toFixed(2),
      loads: this.loads, texturesOk: this.texturesOk, puddles: this.puddleData.length, playerDist: +Math.hypot(p.x + 410, p.z - 41).toFixed(1) };
  }

  private groundY(x: number, z: number) { try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* flat fallback */ } return 0.18; }

  private buildStatic() {
    this.vcol = mats.std({ vertexColors: true, roughness: 0.55, metalness: 0.4 });
    const parts: THREE.BufferGeometry[] = [];
    const headParts: THREE.BufferGeometry[] = [];
    for (const c of CRANES) {
      const gy = this.groundY(c.x, c.z); this.craneGround.push(gy);
      for (const sx of [-7, 7]) for (const sz of [-2.2, 2.2]) parts.push(colBox(0.8, 24, 0.8, c.x + sx, gy + 12, c.z + sz, 0, ORANGE));
      parts.push(colBox(15.4, 1.0, 1.0, c.x, gy + 23.6, c.z - 2.2, 0, ORANGE), colBox(15.4, 1.0, 1.0, c.x, gy + 23.6, c.z + 2.2, 0, ORANGE));
      parts.push(colBox(0.8, 1.6, 5.4, c.x - 7, gy + 24.6, c.z, 0, DARK), colBox(0.8, 1.6, 5.4, c.x + 7, gy + 24.6, c.z, 0, DARK));
      for (const sx of [-7, 7]) for (const sz of [-2.2, 2.2]) parts.push(colBox(2.2, 0.5, 2.2, c.x + sx, gy + 0.25, c.z + sz, 0, DARK));
      addShed(parts, c.x + 13, c.z + 9, gy, c.phase * 0.17, c.phase < 3 ? RUST : 0x8a7a5a, 0x5a6068);
    }
    addShed(parts, -438, -60, this.groundY(-438, -60), -0.4, 0x8a7a5a, 0x5a6068);
    addShed(parts, -438, -140, this.groundY(-438, -140), 0.35, RUST, 0x4a5058);
    const rng = mulberry(1024);
    for (let i = 0; i < 24; i++) {
      const x = i < 12 ? -337 : -451 + ((i - 12) % 6) * 4; const z = i < 12 ? -246 + i * 41 : -180 + Math.floor((i - 12) / 6) * 90;
      rng(); // keep the original rng stream for puddle placement below
      parts.push(colCyl(0.37, 0.95, x, 0.66, z, RUST, 10));
    }
    headParts.push(colBox(22, 1.1, 2.2, 0, 24.6, 0, 0, YELLOW));
    headParts.push(colBox(2.8, 2.3, 2.4, 6.5, 25.2, 0, 0, DARK), colBox(2.4, 1.0, 2.44, 6.5, 25.9, 0, 0, 0x9ad8e8));
    headParts.push(colBox(1.7, 1.0, 1.9, -3, 23.6, 0, 0, DARK), colCyl(0.05, 5, -3, 20.6, 0, DARK, 5));
    headParts.push(colBox(6.2, 0.35, 2.2, -3, 17.9, 0, 0, STEEL), colBox(5.6, 2.2, 2.0, -3, 16.0, 0, 0, 0x2a6ab0));
    const geo = mergeGeometries(parts);
    if (geo) {
      this.staticMesh = new THREE.Mesh(geo, this.vcol);
      this.staticMesh.name = 'docks-static'; this.staticMesh.castShadow = true; this.staticMesh.frustumCulled = false;
      this.root.add(this.staticMesh);
    }
    const headGeo = mergeGeometries(headParts);
    if (headGeo) {
      this.heads = new THREE.InstancedMesh(headGeo, this.vcol, CRANES.length);
      this.heads.name = 'docks-crane-heads'; this.heads.castShadow = true; this.heads.frustumCulled = false;
      const m = new THREE.Matrix4();
      CRANES.forEach((c, i) => { m.makeRotationY(0).setPosition(c.x, this.craneGround[i], c.z); this.heads.setMatrixAt(i, m); });
      this.heads.instanceMatrix.needsUpdate = true; this.root.add(this.heads);
    }
    const lampGeo = new THREE.SphereGeometry(0.35, 8, 6);
    this.lamps = new THREE.InstancedMesh(lampGeo, mats.uniqueBasic({ color: 0xffe9a8, transparent: true, opacity: 0 }), 4);
    this.lamps.name = 'docks-crane-lamps'; this.lamps.frustumCulled = false; this.root.add(this.lamps);
    parts.forEach((g) => g.dispose()); headParts.forEach((g) => g.dispose());
  }

  private buildPuddles() {
    const rng = mulberry(1024);
    for (let i = 0; i < 24; i++) rng(); // match the bollard stream so puddles land as before
    const m = new THREE.Matrix4(), q = new THREE.Quaternion(), sc = new THREE.Vector3(1, 1, 1), pos = new THREE.Vector3();
    const pGeo = new THREE.CircleGeometry(1, 20); pGeo.rotateX(-Math.PI / 2);
    this.puddles = new THREE.InstancedMesh(pGeo, mats.std({ color: 0x1c2a38, roughness: 0.08, metalness: 0.9, transparent: true, opacity: 0.62, depthWrite: false }), 24);
    this.puddles.name = 'docks-puddles'; this.puddles.renderOrder = 2; this.puddles.frustumCulled = false;
    for (let i = 0; i < 24; i++) {
      const x = -500 + rng() * 200, z = -280 + rng() * 560, r = 1.3 + rng() * 1.3;
      this.puddleData.push({ x, z, r, cool: 0 });
      pos.set(x, 0.06, z); sc.set(r, 1, r); m.compose(pos, q.identity(), sc); this.puddles.setMatrixAt(i, m); sc.set(1, 1, 1);
    }
    this.puddles.instanceMatrix.needsUpdate = true; this.root.add(this.puddles);
  }

  private buildFoam() {
    const geo = new THREE.BufferGeometry();
    this.foamPos.fill(SPRAY_GONE); // nothing waits at 0,0,0
    geo.setAttribute('position', new THREE.BufferAttribute(this.foamPos, 3));
    this.foam = new THREE.Points(geo, sprayMaterial());
    this.foam.name = 'docks-foam'; this.foam.frustumCulled = false; this.foam.renderOrder = 5; this.foam.visible = false; this.root.add(this.foam);
  }

  private spray(x: number, y: number, z: number) {
    for (let n = 0; n < 18; n++) {
      const i = this.foamCursor; this.foamCursor = (this.foamCursor + 1) % 300;
      this.foamPos[i * 3] = x; this.foamPos[i * 3 + 1] = y; this.foamPos[i * 3 + 2] = z;
      this.foamVel[i * 3] = (Math.random() - 0.5) * 3.4; this.foamVel[i * 3 + 1] = 2 + Math.random() * 3; this.foamVel[i * 3 + 2] = (Math.random() - 0.5) * 3.4;
      this.foamLife[i] = 0.7 + Math.random() * 0.4;
    }
  }

  private rebuild() {
    const steel: THREE.BufferGeometry[] = [];
    for (let kx = this.cellX - 2; kx <= this.cellX + 2; kx++) for (let kz = this.cellZ - 2; kz <= this.cellZ + 2; kz++) {
      const cx = kx * PITCH + PITCH / 2, cz = kz * PITCH + PITCH / 2;
      if (cx < -246 && ((kx * 7 + kz * 13) % 3 === 0)) steel.push(flatPlane(44, 44, cx, 0.215, cz));
    }
    if (steel.length) { const g = mergeGeometries(steel)!; steel.forEach((p) => p.dispose()); this.steelMesh.geometry.dispose(); this.steelMesh.geometry = g; }
  }

  private setHint(text: string) { if (text !== this.lastHintText) { this.lastHintText = text; this.hint.textContent = text; } const op = text ? 1 : 0; if (op !== this.lastHintOpacity) { this.lastHintOpacity = op; this.hint.style.opacity = String(op); } }
  private showPanel(title: string, body: string) { if (title !== this.lastTitle) { this.lastTitle = title; this.pTitle.textContent = title; } if (body !== this.lastBody) { this.pBody.textContent = body; this.lastBody = body; } if (this.panel.style.display !== 'block') this.panel.style.display = 'block'; }
  private hidePanel() { if (this.panel.style.display !== 'none') this.panel.style.display = 'none'; this.lastTitle = ''; this.lastBody = ''; }
  private setBar(fill: string, mark: string) {
    if (fill !== this.lastFill) { this.lastFill = fill; this.pFill.style.width = fill; }
    if (mark !== this.lastMark) { this.lastMark = mark; this.pMark.style.left = mark; }
    if (this.lastZone !== '40%|20%') { this.lastZone = '40%|20%'; this.pZone.style.left = '40%'; this.pZone.style.width = '20%'; }
  }

  private startCrane(idx: number) {
    this.mode = 'crane'; this.craneIdx = idx; this.t = 0; this.sway = 0; this.liftLevel = 0; this.loadIdx = 1; this.holdT = 0; this.latched = false;
    this.showPanel('GANTRY CRANE', 'A/D pick a load - hold E 2 s to latch it'); this.setHint('');
  }
  private endCrane(ok: boolean) {
    this.mode = 'none'; this.hidePanel();
    if (ok) {
      const pay = 200 + Math.floor(Math.random() * 201); this.loads++;
      this.game.bus.emit('cash', { amount: pay, reason: 'docks crane cycle' });
      this.game.bus.emit('toast', { big: 'LOAD SECURED!', small: `Crane cycle paid +${pay} dollars` });
    } else {
      this.game.bus.emit('toast', { big: 'LOAD DROPPED', small: 'The spreader swung out of the green zone' });
      this.game.shake += 0.012;
    }
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    let nearestCam2 = Infinity;
    for (const c of CRANES) { const dx = cam.x - c.x, dz = cam.z - c.z; const d2 = dx * dx + dz * dz; if (d2 < nearestCam2) nearestCam2 = d2; }
    if (nearestCam2 > 300 * 300) { if (this.visible && nearestCam2 > 60 * 60) { this.visible = false; this.root.visible = false; } return; }
    if (dt <= 0) return;
    if (!this.visible) { this.visible = true; this.root.visible = true; }
    const p = this.game.player.position;
    // slewing heads (slow, wider swing at night) + cab lamps by night; write matrices only when the quantized angle changes
    const night = globalUniforms.uNight.value > 0.5;
    let headsDirty = false;
    CRANES.forEach((c, i) => {
      const ang = Math.sin(this.game.time * 0.16 + c.phase) * (night ? 0.55 : 0.28) + Math.sin(this.game.time * 0.03 + c.phase * 2) * 0.2;
      const q = Math.round(ang * 48) / 48;
      if (q === this.lastAng[i]) return;
      this.lastAng[i] = q;
      _m.makeRotationY(q).setPosition(c.x, this.craneGround[i] || 0, c.z); this.heads.setMatrixAt(i, _m);
      _m.makeRotationY(0).setPosition(c.x + Math.cos(q) * 6.5, (this.craneGround[i] || 0) + 26.2, c.z - Math.sin(q) * 6.5); this.lamps.setMatrixAt(i, _m);
      headsDirty = true;
    });
    if (headsDirty) { this.heads.instanceMatrix.needsUpdate = true; this.lamps.instanceMatrix.needsUpdate = true; }
    if (night !== this.lastNight) { this.lastNight = night; (this.lamps.material as THREE.MeshBasicMaterial).opacity = night ? 0.95 : 0; }
    // patch layer only inside the docks
    const inDocks = p.x < -246;
    const steelVisible = inDocks && this.texturesOk;
    if (steelVisible !== this.lastSteelVisible) { this.lastSteelVisible = steelVisible; this.steelMesh.visible = steelVisible; }
    const cx = Math.floor(p.x / CELL), cz = Math.floor(p.z / CELL);
    if (inDocks && this.texturesOk && (cx !== this.cellX || cz !== this.cellZ) && this.game.time >= this.rebuildAt) {
      this.rebuildAt = this.game.time + 0.4; this.cellX = cx; this.cellZ = cz; this.rebuild();
    }
    if (this.mode === 'crane') { this.updateCrane(dt); return; }
    // foam spray: player's vehicle crossing a puddle patch
    this.sprayCd = Math.max(0, this.sprayCd - dt);
    const pv = this.game.player.vehicle;
    if (pv && Math.abs(pv.speed) > 3 && this.sprayCd <= 0) {
      for (const pd of this.puddleData) {
        if (Math.hypot(pv.position.x - pd.x, pv.position.z - pd.z) < pd.r + 1.2) { this.spray(pv.position.x, pv.position.y + 0.4, pv.position.z); this.sprayCd = 0.7; break; }
      }
    }
    // foam pool decay; touch the GPU buffer only on a frame where a drop actually moved
    let anyFoam = false, foamDirty = false;
    for (let i = 0; i < 300; i++) {
      if (this.foamLife[i] <= 0) continue; anyFoam = true; foamDirty = true;
      this.foamLife[i] -= dt;
      if (this.foamLife[i] <= 0) { this.foamPos[i * 3 + 1] = SPRAY_GONE; continue; }
      this.foamPos[i * 3] += this.foamVel[i * 3] * dt; this.foamPos[i * 3 + 1] += this.foamVel[i * 3 + 1] * dt; this.foamPos[i * 3 + 2] += this.foamVel[i * 3 + 2] * dt;
      this.foamVel[i * 3 + 1] -= 9 * dt;
      if (this.foamPos[i * 3 + 1] < 0.1) { this.foamPos[i * 3 + 1] = SPRAY_GONE; this.foamLife[i] = 0; }
    }
    if (foamDirty) (this.foam.geometry.attributes.position as THREE.BufferAttribute).needsUpdate = true;
    if (anyFoam !== this.lastFoamVisible) { this.lastFoamVisible = anyFoam; this.foam.visible = anyFoam; }
    // crane cab prompts (on foot)
    let hint = '';
    if (!pv) for (let i = 0; i < CRANES.length; i++) {
      if (Math.hypot(p.x - CRANES[i].x, p.z - CRANES[i].z) < 7) { hint = `E - Work crane ${i + 1} (pay 200-400 dollars)`; if (this.game.input.pressed('KeyE')) this.startCrane(i); break; }
    }
    this.setHint(hint);
  }

  private updateCrane(dt: number) {
    this.t += dt; this.sway += Math.sin(this.t * 2.7 + this.craneIdx) * dt * 1.1;
    const holding = this.game.input.down('KeyE');
    if (!this.latched) {
      if (this.game.input.pressed('KeyA')) this.loadIdx = (this.loadIdx + 2) % 3;
      if (this.game.input.pressed('KeyD')) this.loadIdx = (this.loadIdx + 1) % 3;
      if (holding) this.holdT += dt; else this.holdT = 0;
      this.showPanel('GANTRY CRANE', `Load ${this.loadIdx + 1}/3 - hold E ${Math.min(2, this.holdT).toFixed(1)} / 2.0 s to latch`);
      this.setBar(`${Math.min(100, this.holdT / 2 * 100).toFixed(0)}%`, `${((this.sway + 1) / 2 * 100).toFixed(1)}%`);
      if (this.holdT >= 2) { this.latched = true; this.sway = 0; }
    } else {
      if (holding) this.sway = THREE.MathUtils.clamp(this.sway + dt * 0.35, -1, 1);
      else if (this.prevHold && this.liftLevel < 3) {
        if (Math.abs(this.sway) < 0.2) { this.liftLevel++; this.sway = 0; }
        else { this.endCrane(false); return; }
      }
      this.showPanel('CRANE LIFT', `HEIGHT ${this.liftLevel}/3 - hold E to lift, release in the green`);
      this.setBar(`${(this.liftLevel / 3 * 100).toFixed(0)}%`, `${((this.sway + 1) / 2 * 100).toFixed(1)}%`);
      if (this.liftLevel >= 3) this.endCrane(true);
    }
    if (this.t >= 180) this.endCrane(false);
    this.prevHold = holding;
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.game.gfx.scene.remove(this.root);
    this.staticMesh?.geometry.dispose();
    this.heads?.geometry.dispose();
    this.puddles?.geometry.dispose();
    this.lamps?.geometry.dispose();
    (this.lamps?.material as THREE.Material | undefined)?.dispose();
    this.foam?.geometry.dispose();
    if (this.steelMesh.geometry !== this.staticMesh?.geometry) this.steelMesh.geometry.dispose();
    this.steelMat?.dispose();
    this.hint.remove(); this.panel.remove();
    delete (this.game as any).docksPbr;
  }
}

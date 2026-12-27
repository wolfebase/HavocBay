/**
 * S188 - Outskirts PBR realism upgrade: terrain-following PBR strips on the dirt tracks only (road_damaged_clean, an
 * already-credited Poly Haven CC0 1k set, procedural terrain kept as fallback if it is missing; paved roads keep their painted
 * ribbon from RuralRoads, verges are the terrain itself, see Verge.ts). Patches rebuild around the camera on a 128 m cell, fade out
 * 92-120 m and wet-darken with globalUniforms.uWet. Six storm culverts can be cleared by holding E
 * for 3 s for cash, and driving wet puddles sprays foam from one pooled Points draw.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { Assets } from '../render/Assets';
import { globalUniforms } from '../render/Gfx';
import { baseHook, hook, wetHook, worldUVHook } from './Materials';
import { FARMSTEADS, inRural } from './RuralLayout';
import { props } from '../render/PropKit';
import { inst, type InstHandle } from '../render/SharedInst';
import { addStrip, stripGeometry, type StripBuf } from './Verge';
import { sprayMaterial, SPRAY_GONE } from '../fx/Spray';
import type { Game, System } from '../core/Game';

const FADE_NEAR = 92, FADE_FAR = 120, CELL = 128, REBUILD_R = 150;
const CULVERTS: { x: number; z: number }[] = [
  { x: -900, z: -500 }, { x: -700, z: -700 }, { x: 950, z: -450 },
  { x: 1100, z: -750 }, { x: -1100, z: -900 }, { x: 1300, z: -600 },
];
const CONCRETE = 0x8a8d90, DARK = 0x2e3033, STEEL = 0x5a6068, LEAF = 0x4a5a2a, BROWN = 0x6b4a26;

function mulberry(seed: number) {
  let a = seed >>> 0;
  return () => { a |= 0; a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

function colBox(w: number, h: number, d: number, x: number, y: number, z: number, yaw: number, color: number): THREE.BufferGeometry {
  const g = new THREE.BoxGeometry(w, h, d);
  const c = new THREE.Color(color); const n = g.attributes.position.count;
  const col = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { col[i * 3] = c.r; col[i * 3 + 1] = c.g; col[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  g.applyMatrix4(new THREE.Matrix4().makeRotationY(yaw).setPosition(x, y, z));
  return g;
}
function colCyl(r: number, h: number, x: number, y: number, z: number, color: number, seg = 12, rotZ = 0): THREE.BufferGeometry {
  const g = new THREE.CylinderGeometry(r, r, h, seg);
  if (rotZ) g.rotateZ(rotZ);
  const c = new THREE.Color(color); const n = g.attributes.position.count;
  const col = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { col[i * 3] = c.r; col[i * 3 + 1] = c.g; col[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  g.translate(x, y, z);
  return g;
}
function fadeHook() {
  return (s: THREE.WebGLProgramParametersWithUniforms) => {
    s.fragmentShader = s.fragmentShader.replace('#include <map_fragment>', `#include <map_fragment>
      diffuseColor.a *= smoothstep(${FADE_FAR.toFixed(1)}, ${FADE_NEAR.toFixed(1)}, length(cameraPosition - vHbW)) * 0.95;`);
  };
}
function tex(name: string, kind: string, srgb: boolean) { return Assets.texture(`assets/textures/${name}/${name}_${kind}_1k.jpg`, { srgb, aniso: 4 }); }

interface CulvertState { x: number; z: number; y: number; blocked: boolean; clearUntil: number }

export class RuralPbr implements System {
  private root = new THREE.Group();
  private dirtMesh!: THREE.Mesh;
  private culverts!: THREE.InstancedMesh;
  private debris!: THREE.InstancedMesh;
  private foam!: THREE.Points;
  private foamPos = new Float32Array(300 * 3);
  private foamVel = new Float32Array(300 * 3);
  private foamLife = new Float32Array(300);
  private foamCursor = 0;
  private culvertsState: CulvertState[] = [];
  private puddles: { x: number; z: number; r: number }[] = [];
  private cellX = Number.NaN; private cellZ = Number.NaN; private rebuildAt = 0;
  private texturesOk = true; private patchQuads = 0;
  private hint = document.createElement('div');
  private clearIdx = -1; private holdT = 0;
  private sprayCd = 0; private visible = false; private prevTod = 12;
  private lastHint = '';
  private restRings: InstHandle[] = [];

  constructor(private game: Game) {
    (game as any).ruralPbr = this;
    this.root.name = 'rural-pbr'; this.root.visible = false; game.gfx.scene.add(this.root);
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffe9b0;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    try {
      const mkMat = (name: string, key: string, scale: number, rough: number) => hook(new THREE.MeshStandardMaterial({
        vertexColors: true, // white, alpha = soft outer edges
        map: tex(name, 'diff', true), normalMap: tex(name, 'nor_gl', false), roughnessMap: tex(name, 'rough', false),
        roughness: rough, metalness: 0.03, transparent: true, depthWrite: false,
        polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
      }), key, baseHook, worldUVHook(1 / scale), fadeHook(), wetHook(1.25));
      const mk = (mat: THREE.Material, name: string) => {
        const m = new THREE.Mesh(new THREE.BufferGeometry(), mat);
        m.name = name; m.renderOrder = 3; m.receiveShadow = true; m.frustumCulled = false; m.visible = false;
        this.root.add(m); return m;
      };
      this.dirtMesh = mk(mkMat('road_damaged_clean', 'rural-dirt-v2', 4, 1), 'rural-dirt');
    } catch { this.texturesOk = false; }
    fetch('/assets/textures/road_damaged_clean/road_damaged_clean_diff_1k.jpg').then((r) => { r.body?.cancel(); if (!r.ok) this.texturesOk = false; }).catch(() => { this.texturesOk = false; });
    this.buildCulverts(); this.buildPuddles(); this.buildFoam(); this.buildFarmRests();
    this.prevTod = game.gfx.timeOfDay;
  }

  debug() {
    return { active: this.clearIdx >= 0, visible: this.visible, patches: this.patchQuads,
      wet: +globalUniforms.uWet.value.toFixed(2), culverts: CULVERTS.length,
      blocked: this.culvertsState.filter((c) => c.blocked).length, texturesOk: this.texturesOk,
      clearing: this.clearIdx >= 0 ? this.clearIdx : -1, farmRests: FARMSTEADS.length };
  }

  private groundY(x: number, z: number) { try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* flat fallback */ } return 0; }

  // At rest each farmstead shows exactly one FARM sign + one 2.5 m ring on the
  // road-facing front (local b, toward the access road, 2 m+ clear of the yard
  // fence); the barn/house/shed fronts themselves belong to RuralFarm only.
  private buildFarmRests() {
    for (const f of FARMSTEADS) {
      const cs = Math.cos(f.yaw), sn = Math.sin(f.yaw);
      const P = (a: number, b: number): [number, number] => [f.x + a * cs + b * sn, f.z - a * sn + b * cs];
      const [sx, sz] = P(0, 17.5), [rx, rz] = P(0, 20);
      props.add(this.root, 'sign', { x: sx, y: this.groundY(sx, sz), z: sz, rotY: f.yaw, text: 'FARM', color: 0x8e2e24 });
      this.restRings.push(inst.add('ring', { x: rx, y: this.groundY(rx, rz) + 0.12, z: rz, scale: 2.5, color: 0xffd23f, owner: this.root }));
    }
  }

  dispose() {
    for (const r of this.restRings) r.remove();
    this.restRings.length = 0;
    this.hint.remove();
    this.game.gfx.scene.remove(this.root);
    delete (this.game as any).ruralPbr;
  }

  private buildCulverts() {
    const parts: THREE.BufferGeometry[] = [];
    parts.push(colBox(3.4, 1.6, 0.6, 0, 0.8, -1.6, 0, CONCRETE), colBox(3.4, 1.6, 0.6, 0, 0.8, 1.6, 0, CONCRETE));
    parts.push(colCyl(0.65, 3.6, 0, 0.7, 0, DARK, 12, Math.PI / 2));
    parts.push(colBox(1.2, 0.5, 0.8, -1.1, 1.85, -1.6, 0.4, STEEL), colBox(1.2, 0.5, 0.8, 1.1, 1.85, 1.6, -0.3, STEEL));
    const geo = mergeGeometries(parts)!; parts.forEach((g) => g.dispose());
    const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.8, metalness: 0.25 });
    this.culverts = new THREE.InstancedMesh(geo, mat, CULVERTS.length);
    this.culverts.name = 'rural-culverts'; this.culverts.castShadow = true; this.culverts.frustumCulled = false;
    const dParts: THREE.BufferGeometry[] = [];
    const rng = mulberry(188);
    for (let i = 0; i < 7; i++) dParts.push(colBox(0.9, 0.35, 0.7, -1.4 + rng() * 2.8, 0.2, -1.2 + rng() * 2.4, rng() * 3, i % 3 === 0 ? LEAF : BROWN));
    const dGeo = mergeGeometries(dParts)!; dParts.forEach((g) => g.dispose());
    this.debris = new THREE.InstancedMesh(dGeo, mat, CULVERTS.length);
    this.debris.name = 'rural-culvert-debris'; this.debris.castShadow = true; this.debris.frustumCulled = false;
    const m = new THREE.Matrix4();
    CULVERTS.forEach((c, i) => {
      const y = this.groundY(c.x, c.z); this.culvertsState.push({ x: c.x, z: c.z, y, blocked: true, clearUntil: 0 });
      m.makeRotationY(i * 0.7).setPosition(c.x, y, c.z); this.culverts.setMatrixAt(i, m);
      m.makeRotationY(i * 0.7).setPosition(c.x, y, c.z); this.debris.setMatrixAt(i, m);
    });
    this.culverts.instanceMatrix.needsUpdate = true; this.debris.instanceMatrix.needsUpdate = true;
    this.root.add(this.culverts, this.debris);
  }

  private buildPuddles() {
    const rng = mulberry(1887);
    for (const c of CULVERTS) for (let i = 0; i < 3; i++) this.puddles.push({ x: c.x + (rng() - 0.5) * 46, z: c.z + (rng() - 0.5) * 46, r: 1.4 + rng() * 1.6 });
    try {
      for (const road of this.game.city.rural.roads) {
        for (let i = 0; i < road.pts.length; i += 52) {
          const p = road.pts[i]; if (!inRural(p[0], p[2])) continue;
          const q = road.pts[Math.min(i + 1, road.pts.length - 1)];
          const dx = q[0] - p[0], dz = q[2] - p[2], l = Math.hypot(dx, dz) || 1;
          this.puddles.push({ x: p[0] - (dz / l) * 2.2, z: p[2] + (dx / l) * 2.2, r: 1.3 + rng() * 1.5 });
          if (this.puddles.length >= 42) return;
        }
      }
    } catch { /* no rural roads yet: culvert puddles only */ }
  }

  private buildFoam() {
    const geo = new THREE.BufferGeometry();
    this.foamPos.fill(SPRAY_GONE); // nothing waits at 0,0,0
    geo.setAttribute('position', new THREE.BufferAttribute(this.foamPos, 3));
    this.foam = new THREE.Points(geo, sprayMaterial());
    this.foam.name = 'rural-foam'; this.foam.frustumCulled = false; this.foam.renderOrder = 5; this.foam.visible = false;
    this.root.add(this.foam);
  }

  private spray(x: number, y: number, z: number) {
    for (let n = 0; n < 18; n++) {
      const i = this.foamCursor; this.foamCursor = (this.foamCursor + 1) % 300;
      this.foamPos[i * 3] = x; this.foamPos[i * 3 + 1] = y; this.foamPos[i * 3 + 2] = z;
      this.foamVel[i * 3] = (Math.random() - 0.5) * 3.4; this.foamVel[i * 3 + 1] = 2 + Math.random() * 3; this.foamVel[i * 3 + 2] = (Math.random() - 0.5) * 3.4;
      this.foamLife[i] = 0.7 + Math.random() * 0.4;
    }
  }

  private rebuild(camX: number, camZ: number) {
    const dirt: StripBuf = { pos: [], alpha: [] }, gy = (x: number, z: number) => this.groundY(x, z);
    let quads = 0;
    try {
      for (const road of this.game.city.rural.roads) {
        if (road.kind !== 'dirt') continue;
        const half = Math.max(2.5, road.width / 2);
        for (let i = 0; i + 1 < road.pts.length; i++) {
          const p0 = road.pts[i], p1 = road.pts[i + 1];
          const mx = (p0[0] + p1[0]) / 2, mz = (p0[2] + p1[2]) / 2;
          if (Math.hypot(mx - camX, mz - camZ) > REBUILD_R || !inRural(mx, mz)) continue;
          // paved roads keep the banked, painted asphalt of RuralRoads: a second flat sheet on top of it hid the lane paint and
          // cut through the banking as hard-edged slabs
          quads += addStrip(dirt, road.pts, i, [[-half - 0.5, 0], [-half + 0.6, 1], [0, 1], [half - 0.6, 1], [half + 0.5, 0]], gy);
        }
      }
    } catch { /* rural API not ready: keep previous patches */ }
    const apply = (mesh: THREE.Mesh, buf: StripBuf) => {
      if (!buf.alpha.length) { mesh.visible = false; return; }
      mesh.geometry.dispose(); mesh.geometry = stripGeometry(buf); mesh.visible = this.texturesOk;
    };
    apply(this.dirtMesh, dirt);
    this.patchQuads = quads;
  }

  private setHint(text: string) { if (text !== this.lastHint) { this.lastHint = text; this.hint.textContent = text; this.hint.style.opacity = text ? '1' : '0'; } }

  update(dt: number) {
    if (dt <= 0) return;
    const p = this.game.player.position;
    const cam = this.game.gfx.camera.position;
    const tod = this.game.gfx.timeOfDay;
    if (tod < this.prevTod - 1) { for (const c of this.culvertsState) if (c.clearUntil <= this.game.time) c.blocked = true; this.syncDebris(); }
    this.prevTod = tod;
    let nearCulvert = 1e9;
    for (const c of this.culvertsState) nearCulvert = Math.min(nearCulvert, Math.hypot(p.x - c.x, p.z - c.z));
    const inZone = inRural(cam.x, cam.z) || nearCulvert < 650 || Math.hypot(cam.x - p.x, cam.z - p.z) < 1;
    this.visible = inZone;
    this.root.visible = this.visible;
    if (!this.visible) { this.setHint(''); if (this.clearIdx >= 0) this.clearIdx = -1; return; }
    // patch layer around the camera, rebuilt on cell change
    const cx = Math.floor(cam.x / CELL), cz = Math.floor(cam.z / CELL);
    if (this.texturesOk && (cx !== this.cellX || cz !== this.cellZ) && this.game.time >= this.rebuildAt) {
      this.rebuildAt = this.game.time + 0.4; this.cellX = cx; this.cellZ = cz; this.rebuild(cam.x, cam.z);
    }
    // expiry of cleared culverts
    for (const c of this.culvertsState) if (!c.blocked && this.game.time >= c.clearUntil) { c.blocked = true; this.syncDebris(); }
    // foam spray: player vehicle crossing a puddle while it is wet
    this.sprayCd = Math.max(0, this.sprayCd - dt);
    const pv = this.game.player.vehicle;
    if (pv && Math.abs(pv.speed) > 4 && globalUniforms.uWet.value > 0.3 && this.sprayCd <= 0) {
      for (const pd of this.puddles) {
        if (Math.hypot(pv.position.x - pd.x, pv.position.z - pd.z) < pd.r + 1.2) { this.spray(pv.position.x, pv.position.y + 0.4, pv.position.z); this.sprayCd = 0.7; break; }
      }
    }
    let anyFoam = false;
    for (let i = 0; i < 300; i++) {
      if (this.foamLife[i] <= 0) continue; anyFoam = true;
      this.foamLife[i] -= dt;
      if (this.foamLife[i] <= 0) { this.foamPos[i * 3 + 1] = SPRAY_GONE; continue; }
      this.foamPos[i * 3] += this.foamVel[i * 3] * dt; this.foamPos[i * 3 + 1] += this.foamVel[i * 3 + 1] * dt; this.foamPos[i * 3 + 2] += this.foamVel[i * 3 + 2] * dt;
      this.foamVel[i * 3 + 1] -= 9 * dt;
      if (this.foamPos[i * 3 + 1] < this.groundY(this.foamPos[i * 3], this.foamPos[i * 3 + 2]) + 0.1) { this.foamPos[i * 3 + 1] = SPRAY_GONE; this.foamLife[i] = 0; }
    }
    (this.foam.geometry.attributes.position as THREE.BufferAttribute).needsUpdate = true;
    this.foam.visible = anyFoam;
    // culvert clearing (on foot)
    if (this.clearIdx >= 0) {
      const c = this.culvertsState[this.clearIdx];
      if (pv || Math.hypot(p.x - c.x, p.z - c.z) > 5) { this.clearIdx = -1; this.holdT = 0; }
      else if (this.game.input.down('KeyE')) {
        this.holdT += dt;
        this.setHint(`CLEARING CULVERT - ${Math.min(3, this.holdT).toFixed(1)} / 3.0 s`);
        if (this.holdT >= 3) {
          c.blocked = false; c.clearUntil = this.game.time + 1200; this.syncDebris();
          const pay = 40 + Math.floor(Math.random() * 51);
          this.game.bus.emit('cash', { amount: pay, reason: 'culvert cleared' });
          this.game.bus.emit('toast', { big: 'CULVERT CLEAR!', small: `Storm drain cleared - +${pay} dollars` });
          this.clearIdx = -1; this.holdT = 0;
        }
        return;
      } else { this.holdT = 0; this.setHint('HOLD E - clear the blocked culvert'); }
      return;
    }
    let hint = '';
    if (!pv) for (let i = 0; i < this.culvertsState.length; i++) {
      const c = this.culvertsState[i];
      if (!c.blocked) continue;
      if (Math.hypot(p.x - c.x, p.z - c.z) < 4.5) { hint = 'HOLD E - clear the blocked culvert (40-90 dollars)'; if (this.game.input.pressed('KeyE')) { this.clearIdx = i; this.holdT = 0; } break; }
    }
    this.setHint(hint);
    // minimap blips for blocked culverts near the player
    if (!pv || nearCulvert < 500) for (const c of this.culvertsState) if (c.blocked && Math.hypot(p.x - c.x, p.z - c.z) < 500) this.game.frameBlips.push({ x: c.x, z: c.z, color: '#ff9a3a', size: 1.4 });
  }

  private syncDebris() {
    const m = new THREE.Matrix4();
    this.culvertsState.forEach((c, i) => {
      if (c.blocked) m.makeRotationY(i * 0.7).setPosition(c.x, c.y, c.z);
      else m.makeRotationY(i * 0.7).setPosition(c.x, c.y - 100, c.z);
      this.debris.setMatrixAt(i, m);
    });
    this.debris.instanceMatrix.needsUpdate = true;
  }
}

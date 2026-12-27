/**
 * S225 - Farmsteads PBR upgrade: re-skins the two farmsteads built by RuralFarm.ts
 * (Larkin Farm 1045,-390 and Ochre Hill Farm 1312,420, both yaw -pi/2, verified in
 * RuralLayout.FARMSTEADS) with real CC0 PBR sets - Poly Haven wooden_planks for the
 * board-and-batten walls, corrugated_iron for silo/roof tin, road_damaged_clean for
 * the yard and hay-field ground - all with world-space UVs, wet-darkening from
 * globalUniforms.uWet and a distance fade. Never rebuilds the houses: overlay
 * patches only, and only for the barn and silo fronts: the house and shed keep
 * the RuralFarm look, and RuralFarm's own fence and bales are the only ones. At
 * rest each yard shows one farm sign and one 2.5 m ring at the gate; harvest-row
 * cones appear only while a harvest shift is live. Adds pulsing harvest-row
 * markers, yard lamps at dusk, a 5-minute harvest shift and a
 * once-a-day golden sheaf. Procedural fallback: if the wood set fails to load,
 * the patch meshes hide and the original RuralFarm look stays.
 */
import * as THREE from 'three';
import { mats } from '../render/Mats';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { Assets } from '../render/Assets';
import { globalUniforms } from '../render/Gfx';
import { baseHook, hook, wetHook, worldUVHook } from './Materials';
import { FARMSTEADS } from './RuralLayout';
import { props } from '../render/PropKit';
import { inst, type InstHandle } from '../render/SharedInst';
import type { Game, System } from '../core/Game';

const FADE_NEAR = 120, FADE_FAR = 150;
const ROWS_PER_FARM = 6, MARKERS = FARMSTEADS.length * ROWS_PER_FARM + FARMSTEADS.length;
const SHIFT_TIME = 300, HOLD_TIME = 2, SHEAF_HOLD = 3;

function tex(name: string, kind: string, srgb: boolean) {
  const slash = name.lastIndexOf('/'); // 'farms/wooden_planks/wooden_planks' or bare 'corrugated_iron'
  const base = slash >= 0 ? name.slice(name.lastIndexOf('/') + 1) : name;
  const dir = slash >= 0 ? name.slice(0, name.lastIndexOf('/')) : name;
  return Assets.texture(`assets/textures/${dir}/${base}_${kind}_1k.jpg`, { srgb, aniso: 4 });
}
function fadeHook() {
  return (s: THREE.WebGLProgramParametersWithUniforms) => {
    s.fragmentShader = s.fragmentShader.replace('#include <map_fragment>', `#include <map_fragment>
      diffuseColor.a *= smoothstep(${FADE_FAR.toFixed(1)}, ${FADE_NEAR.toFixed(1)}, length(cameraPosition - vHbW)) * 0.95;`);
  };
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
interface FarmCtx { name: string; x: number; z: number; yaw: number; P: (a: number, b: number) => [number, number] }

export class FarmPbr implements System {
  private root = new THREE.Group();
  private groundMesh!: THREE.Mesh;
  private woodMesh!: THREE.Mesh;
  private tinMesh!: THREE.Mesh;
  private groundMat!: THREE.Material;
  private woodMat!: THREE.Material;
  private tinMat!: THREE.Material;
  private markers!: THREE.InstancedMesh;
  private gateRings: InstHandle[] = [];
  private lamps!: THREE.Points;
  private hint = document.createElement('div');
  private lastHint = '';
  private farms: FarmCtx[] = [];
  private rows: { x: number; y: number; z: number; farm: number }[] = [];
  private sheaves: { x: number; y: number; z: number; taken: boolean }[] = [];
  private shiftFarm = -1; private shiftIdx = 0; private shiftStart = 0;
  private holdT = 0; private sheafHold = 0; private sheafIdx = -1;
  private floodedFirst = false; private harvested = 0; private visible = false;
  private texturesOk = true; private prevTod = 12; private time = 0;

  constructor(private game: Game) {
    (game as any).farmPbr = this;
    this.root.name = 'farm-pbr'; this.root.visible = false;
    game.gfx.scene.add(this.root);
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffe9b0;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    for (const f of FARMSTEADS) {
      const cs = Math.cos(f.yaw), sn = Math.sin(f.yaw);
      this.farms.push({ name: f.name, x: f.x, z: f.z, yaw: f.yaw, P: (a, b) => [f.x + a * cs + b * sn, f.z - a * sn + b * cs] });
    }
    this.buildPatches(); this.buildGateSigns(); this.buildMarkers(); this.buildLamps();
    this.prevTod = game.gfx.timeOfDay;
    fetch('/assets/textures/farms/wooden_planks/wooden_planks_diff_1k.jpg').then((r) => { r.body?.cancel(); if (!r.ok) this.hidePatches(); }).catch(() => this.hidePatches());
  }

  debug() {
    return { active: this.shiftFarm >= 0, visible: this.visible, farms: this.farms.length, harvested: this.harvested,
      shiftRow: this.shiftFarm >= 0 ? this.shiftIdx : -1, sheafTaken: this.sheaves.filter((s) => s.taken).length, texturesOk: this.texturesOk };
  }

  private hidePatches() { this.texturesOk = false; this.groundMesh.visible = false; this.woodMesh.visible = false; this.tinMesh.visible = false; }
  private groundY(x: number, z: number) { try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* pad fallback */ } return 0; }
  private floorY(f: FarmCtx, a: number, b: number, w: number, d: number) {
    let hi = -Infinity;
    for (const [da, db] of [[-w / 2, -d / 2], [w / 2, -d / 2], [-w / 2, d / 2], [w / 2, d / 2]] as const) { const [x, z] = f.P(a + da, b + db); hi = Math.max(hi, this.groundY(x, z)); }
    return hi + 0.2;
  }

  private buildPatches() {
    const groundParts: THREE.BufferGeometry[] = [], woodParts: THREE.BufferGeometry[] = [], tinParts: THREE.BufferGeometry[] = [];
    for (const f of this.farms) {
      // ground patch: yard + hay field, sampled from the terrain every 2 m
      const A0 = -26, A1 = 26, B0 = -34, B1 = 18, na = 26, nb = 26;
      const pos: number[] = [], uv: number[] = [], idx: number[] = [];
      for (let j = 0; j <= nb; j++) for (let i = 0; i <= na; i++) {
        const a = A0 + ((A1 - A0) * i) / na, b = B0 + ((B1 - B0) * j) / nb, [x, z] = f.P(a, b);
        pos.push(x, this.groundY(x, z) + 0.09, z); uv.push(a * 0.25, b * 0.25);
      }
      for (let j = 0; j < nb; j++) for (let i = 0; i < na; i++) { const q = j * (na + 1) + i; idx.push(q, q + 1, q + na + 1, q + 1, q + na + 2, q + na + 1); }
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
      g.setIndex(idx); g.computeVertexNormals();
      if ((g.getAttribute('normal') as THREE.BufferAttribute).getY(0) < 0) { for (let t = 0; t < idx.length; t += 3) { const s = idx[t + 1]; idx[t + 1] = idx[t + 2]; idx[t + 2] = s; } g.setIndex(idx); g.computeVertexNormals(); }
      groundParts.push(g);
      // wall + roof overlay for the barn front only (8,-4,16x12,h6.5): house and shed keep the RuralFarm look
      const buildings: [number, number, number, number, number, number, number][] = [
        [8, -4, 16, 12, 6.5, 4.5, 0xc46a4e],
      ];
      for (const [a, b, w, d, h, roof, tint] of buildings) {
        const fl = this.floorY(f, a, b, w, d), y = fl + h / 2;
        for (const s of [-1, 1]) { const [x, z] = f.P(a, b + s * (d / 2 + 0.05)); woodParts.push(colBox(w + 0.1, h, 0.07, x, y, z, f.yaw, tint)); }
        for (const s of [-1, 1]) { const [x, z] = f.P(a + s * (w / 2 + 0.05), b); woodParts.push(colBox(0.07, h, d, x, y, z, f.yaw, tint)); }
        const [x, z] = f.P(a, b);
        const prism = new THREE.CylinderGeometry(1, 1, 1, 3, 1); prism.rotateZ(Math.PI / 2); prism.rotateX(-Math.PI / 2);
        const pc = new THREE.Color(0xb8bcc0); const pn = prism.attributes.position.count; const pcol = new Float32Array(pn * 3);
        for (let i = 0; i < pn; i++) { pcol[i * 3] = pc.r; pcol[i * 3 + 1] = pc.g; pcol[i * 3 + 2] = pc.b; }
        prism.setAttribute('color', new THREE.BufferAttribute(pcol, 3));
        prism.applyMatrix4(new THREE.Matrix4().makeRotationY(f.yaw).multiply(new THREE.Matrix4().makeScale(w + 1.05, roof / 1.5, (d + 1.15) / 1.732)).setPosition(x, fl + h + roof / 3 + 0.14, z));
        tinParts.push(prism);
      }
      // silo overlay at local (19,-9)
      const [sx, sz] = f.P(19, -9);
      const silo = new THREE.CylinderGeometry(2.62, 2.62, 13.1, 14);
      const sc = new THREE.Color(0xb8bcc0); const sn = silo.attributes.position.count; const scol = new Float32Array(sn * 3);
      for (let i = 0; i < sn; i++) { scol[i * 3] = sc.r; scol[i * 3 + 1] = sc.g; scol[i * 3 + 2] = sc.b; }
      silo.setAttribute('color', new THREE.BufferAttribute(scol, 3));
      silo.translate(sx, this.groundY(sx, sz) + 6.2, sz);
      tinParts.push(silo);
    }
    const mkMat = (diff: string, rough: number, metal: number, key: string, scale: number) => hook(new THREE.MeshStandardMaterial({
      map: tex(diff, 'diff', true), normalMap: tex(diff, 'nor_gl', false), roughnessMap: tex(diff, 'rough', false),
      roughness: rough, metalness: metal, transparent: true, depthWrite: false,
      polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
    }), key, baseHook, worldUVHook(1 / scale), fadeHook(), wetHook(1.15));
    this.groundMat = mkMat('road_damaged_clean', 1, 0.02, 'farm-pbr-ground-v1', 4);
    this.woodMat = hook(new THREE.MeshStandardMaterial({ vertexColors: true, map: tex('farms/wooden_planks/wooden_planks', 'diff', true), normalMap: tex('farms/wooden_planks/wooden_planks', 'nor_gl', false), roughnessMap: tex('farms/wooden_planks/wooden_planks', 'rough', false), roughness: 0.9, metalness: 0 }), 'farm-pbr-wood-v1', baseHook, worldUVHook(1 / 3), wetHook(1));
    this.tinMat = hook(new THREE.MeshStandardMaterial({ vertexColors: true, map: tex('corrugated_iron', 'diff', true), normalMap: tex('corrugated_iron', 'nor_gl', false), roughnessMap: tex('corrugated_iron', 'rough', false), roughness: 0.55, metalness: 0.7, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 }), 'farm-pbr-tin-v1', baseHook, worldUVHook(1 / 3), fadeHook(), wetHook(1.2));
    const groundMat = this.groundMat, woodMat = this.woodMat, tinMat = this.tinMat;
    const mk = (parts: THREE.BufferGeometry[], mat: THREE.Material, name: string, renderOrder: number) => {
      const geo = mergeGeometries(parts)!; parts.forEach((p) => p.dispose());
      const m = new THREE.Mesh(geo, mat); m.name = name; m.receiveShadow = true; m.renderOrder = renderOrder; m.frustumCulled = false;
      this.root.add(m); return m;
    };
    this.groundMesh = mk(groundParts, groundMat, 'farm-pbr-ground', 3);
    this.woodMesh = mk(woodParts, woodMat, 'farm-pbr-walls', 4);
    this.tinMesh = mk(tinParts, tinMat, 'farm-pbr-tin', 4);
  }

  /** One sign and one 2.5 m ring per yard, at the open gate (local b = 17.5, past the fence line at b = 16). */
  private buildGateSigns() {
    for (const f of this.farms) {
      const [rx, rz] = f.P(0, 17.5);
      this.gateRings.push(inst.add('ring', { x: rx, y: this.groundY(rx, rz) + 0.05, z: rz, scale: 2.5, color: 0xffc93a, owner: this.root }));
      const [sx, sz] = f.P(0, 18.8);
      props.add(this.root, 'sign', { x: sx, y: this.groundY(sx, sz), z: sz, rotY: f.yaw, text: f.name.toUpperCase(), color: 0xffc93a });
    }
  }

  private buildMarkers() {
    const geo = new THREE.ConeGeometry(0.38, 1.2, 8);
    const mat = mats.std({ color: 0xffc93a, emissive: 0x8a5f00, emissiveIntensity: 0.9, roughness: 0.6 });
    this.markers = new THREE.InstancedMesh(geo, mat, MARKERS);
    this.markers.name = 'farm-pbr-markers'; this.markers.frustumCulled = false;
    const m = new THREE.Matrix4();
    for (let fi = 0; fi < this.farms.length; fi++) {
      const f = this.farms[fi];
      for (let k = 0; k < ROWS_PER_FARM; k++) {
        const [x, z] = f.P(-18 + k * 7.2, -24); this.rows.push({ x, y: this.groundY(x, z) + 0.6, z, farm: fi });
      }
      const [sx, sz] = f.P(-22 + fi * 40, -31); this.sheaves.push({ x: sx, y: this.groundY(sx, sz) + 0.8, z: sz, taken: false });
    }
    this.syncMarkers(0); this.root.add(this.markers);
  }

  private syncMarkers(t: number) {
    const m = new THREE.Matrix4();
    for (let i = 0; i < this.rows.length; i++) {
      const r = this.rows[i];
      const active = this.shiftFarm === r.farm && this.shiftIdx === this.rows.indexOf(r);
      if (this.shiftFarm < 0) { m.makeScale(0.001, 0.001, 0.001).setPosition(r.x, -100, r.z); } // at rest: no row cones
      else if (active) { const s = 1.35 + Math.sin(t * 6) * 0.2; m.makeScale(s, s, s).setPosition(r.x, r.y + Math.abs(Math.sin(t * 3)) * 0.25, r.z); }
      else m.makeScale(1, 1, 1).setPosition(r.x, r.y, r.z);
      this.markers.setMatrixAt(i, m);
    }
    for (let j = 0; j < this.sheaves.length; j++) {
      const sh = this.sheaves[j];
      if (sh.taken) { m.makeScale(0.001, 0.001, 0.001).setPosition(sh.x, -100, sh.z); }
      else m.makeScale(1.5 + Math.sin(t * 4 + j) * 0.25, 1.5 + Math.sin(t * 4 + j) * 0.25, 1.5 + Math.sin(t * 4 + j) * 0.25).setPosition(sh.x, sh.y, sh.z);
      this.markers.setMatrixAt(this.rows.length + j, m);
    }
    this.markers.instanceMatrix.needsUpdate = true;
  }

  private buildLamps() {
    const pos = new Float32Array(4 * 3);
    this.farms.forEach((f, i) => { const [x, z] = f.P(8, 2.3); pos[i * 3] = x; pos[i * 3 + 1] = this.groundY(x, z) + 5.2; pos[i * 3 + 2] = z; const [x2, z2] = f.P(-10, 12.6); pos[(i + 2) * 3] = x2; pos[(i + 2) * 3 + 1] = this.groundY(x2, z2) + 3; pos[(i + 2) * 3 + 2] = z2; });
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    this.lamps = new THREE.Points(g, new THREE.PointsMaterial({ color: 0xffc97a, size: 5.5, transparent: true, opacity: 0.85, depthWrite: false, blending: THREE.AdditiveBlending, sizeAttenuation: true }));
    this.lamps.name = 'farm-pbr-lamps'; this.lamps.frustumCulled = false; this.lamps.visible = false;
    this.root.add(this.lamps);
  }

  private setHint(text: string) { if (text !== this.lastHint) { this.lastHint = text; this.hint.textContent = text; this.hint.style.opacity = text ? '1' : '0'; } }

  update(dt: number) {
    if (dt <= 0) return;
    this.time += dt;
    const tod = this.game.gfx.timeOfDay;
    if (tod < this.prevTod - 1) for (const s of this.sheaves) s.taken = false;
    this.prevTod = tod;
    const p = this.game.player.position, pv = this.game.player.vehicle;
    const dists = this.farms.map((f) => Math.hypot(p.x - f.x, p.z - f.z));
    this.visible = Math.min(...dists) < 650;
    this.root.visible = this.visible;
    this.lamps.visible = this.visible && (tod >= 18 || tod < 6);
    if (!this.visible) { this.setHint(''); return; }
    if (this.shiftFarm >= 0) this.updateShift(dt, p, pv, tod);
    else this.idleUpdate(dt, p, pv, tod);
    this.syncMarkers(this.time);
  }

  private updateShift(dt: number, p: THREE.Vector3, pv: VehicleLike | null, tod: number) {
    const elapsed = this.game.time - this.shiftStart;
    if (pv || tod < 6 || tod >= 20 || elapsed >= SHIFT_TIME) {
      if (elapsed >= SHIFT_TIME && !pv && tod >= 6 && tod < 20) this.game.bus.emit('toast', { big: 'SHIFT OVER', small: 'The harvest shift ran out of daylight hours.' });
      this.shiftFarm = -1; this.holdT = 0; this.setHint(''); return;
    }
    const row = this.rows[this.shiftFarm * ROWS_PER_FARM + this.shiftIdx];
    const d = Math.hypot(p.x - row.x, p.z - row.z);
    if (d > 6) { this.holdT = 0; this.setHint(`HARVEST ROW ${this.shiftIdx + 1} OF 6 - ${Math.round(SHIFT_TIME - elapsed)} s LEFT`); return; }
    if (this.game.input.down('KeyE')) {
      this.holdT += dt;
      this.setHint(`HARVESTING ROW ${this.shiftIdx + 1} - HOLD E ${Math.min(HOLD_TIME, this.holdT).toFixed(1)} / 2.0 s`);
      if (this.holdT >= HOLD_TIME) {
        this.holdT = 0; this.harvested++;
        if (this.shiftIdx + 1 >= ROWS_PER_FARM) {
          const left = Math.max(0, SHIFT_TIME - elapsed);
          const pay = 150 + Math.round(150 * (left / SHIFT_TIME)) + (this.floodedFirst ? 50 : 0);
          this.shiftFarm = -1;
          this.game.bus.emit('cash', { amount: pay, reason: 'farm harvest shift' });
          this.game.bus.emit('toast', { big: 'HARVEST DONE!', small: `+${pay} dollars${this.floodedFirst ? ' (flooded row bonus)' : ''}` });
        } else this.shiftIdx++;
      }
    } else { this.holdT = 0; this.setHint(`HOLD E TO HARVEST ROW ${this.shiftIdx + 1} OF 6`); }
    this.game.frameBlips.push({ x: row.x, z: row.z, color: '#ffc93a', size: 1.6 });
  }

  private idleUpdate(dt: number, p: THREE.Vector3, pv: VehicleLike | null, tod: number) {
    let hint = '';
    if (!pv && tod >= 6 && tod < 20) {
      for (let fi = 0; fi < this.farms.length; fi++) {
        const f = this.farms[fi]; const [sx, sz] = f.P(-12, -10);
        if (Math.hypot(p.x - sx, p.z - sz) < 4.5) {
          hint = 'PRESS E - HARVEST SHIFT (6 ROWS, 5 MIN)';
          if (this.game.input.pressed('KeyE')) { this.shiftFarm = fi; this.shiftIdx = 0; this.shiftStart = this.game.time; this.holdT = 0; this.floodedFirst = globalUniforms.uWet.value > 0.3; this.setHint(''); }
          break;
        }
      }
    }
    if (!pv && hint === '') {
      for (let si = 0; si < this.sheaves.length; si++) {
        const sh = this.sheaves[si]; if (sh.taken) continue;
        if (Math.hypot(p.x - sh.x, p.z - sh.z) < 4) {
          hint = `HOLD E FOR THE GOLDEN SHEAF - ${Math.min(SHEAF_HOLD, this.sheafHold).toFixed(1)} / 3.0 s`;
          if (this.game.input.down('KeyE')) {
            this.sheafHold += dt;
            if (this.sheafHold >= SHEAF_HOLD) { sh.taken = true; this.sheafHold = 0; this.game.bus.emit('cash', { amount: 100, reason: 'golden sheaf' }); this.game.bus.emit('toast', { big: 'GOLDEN SHEAF!', small: '+100 dollars' }); hint = ''; }
          } else this.sheafHold = 0;
          break;
        }
      }
    }
    this.setHint(hint);
    for (const sh of this.sheaves) if (!sh.taken && Math.hypot(p.x - sh.x, p.z - sh.z) < 500) this.game.frameBlips.push({ x: sh.x, z: sh.z, color: '#ffe066', size: 1.3 });
  }

  dispose() {
    for (const r of this.gateRings) r.remove();
    this.gateRings.length = 0;
    this.game.gfx.scene.remove(this.root);
    // only our own merged patches: PropKit sign geometries are shared and cached
    for (const m of [this.groundMesh, this.woodMesh, this.tinMesh]) if (m) m.geometry.dispose();
    this.groundMat?.dispose(); this.woodMat?.dispose(); this.tinMat?.dispose();
    if (this.lamps) { this.lamps.geometry.dispose(); (this.lamps.material as THREE.Material).dispose(); }
    this.hint.remove();
    delete (this.game as any).farmPbr;
  }
}
type VehicleLike = { position: THREE.Vector3 };

/**
 * S275 - The living bay floor: a realism upgrade for the seabed south of the pier
 * (x 164-420, z 560-900). One merged patch mesh re-skins the floor with CC0
 * Poly Haven sand (coast_sand_01, credited in docs/CREDITS.md; damp_beach_sand /
 * large_sandstone_blocks_01 from the tide set tint the same material through
 * vertex colours), world-space UVs, wet-darkening with globalUniforms.uWet and a
 * distance fade beyond 150 m. Patch vertices are sampled from city.heightAt and
 * clamped below city.waterLevel, so the floor never breaks the water surface.
 * 120 instanced corals, 60 kelp fronds and 8 anemones near the wreck at
 * (320, 780) sway with the current. Survey markers pay for a 3 s hold-E scan
 * while swimming (src/systems/Swimming.ts) or diving in the submersible.
 */
import * as THREE from 'three';
import { mats } from '../render/Mats';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { Assets } from '../render/Assets';
import { globalUniforms } from '../render/Gfx';
import { baseHook, hook, wetHook, worldUVHook } from './Materials';
import { SEA } from './Layout';
import type { Game, System } from '../core/Game';
import { inst, type InstBatch } from '../render/SharedInst';

const X0 = 164, X1 = 420, Z0 = 560, Z1 = 900;
const CHUNK = 128;
const OPEN_H = 8, OPEN_END = 20;
const SCAN_SECS = 3, SURVEY_SECS = 20 * 60;

function mulberry(seed: number) {
  let a = seed >>> 0;
  return () => { a |= 0; a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
function paint(g: THREE.BufferGeometry, r: number, gg: number, b: number): THREE.BufferGeometry {
  const n = g.attributes.position.count, col = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { col[i * 3] = r; col[i * 3 + 1] = gg; col[i * 3 + 2] = b; }
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  return g;
}
function fadeHook() {
  return (s: THREE.WebGLProgramParametersWithUniforms) => {
    s.fragmentShader = s.fragmentShader.replace('#include <map_fragment>', `#include <map_fragment>
      diffuseColor.a *= smoothstep(160.0, 130.0, length(cameraPosition - vHbW)) * 0.95;`);
  };
}
function tex(name: string, kind: string, srgb: boolean) { return Assets.texture(`assets/textures/${name}/${name}_${kind}_1k.jpg`, { srgb, aniso: 4 }); }

const MARKERS: { x: number; z: number }[] = [
  { x: 200, z: 645 }, { x: 262, z: 705 }, { x: 320, z: 780 }, { x: 382, z: 662 }, { x: 214, z: 825 }, { x: 392, z: 862 },
];
const SCHEMES = [0xff7a4d, 0x9b59d0, 0x2ecc71];

interface Spot { x: number; y: number; z: number; yaw: number; scale: number; phase: number; }

export class SeabedPbr implements System {
  private root = new THREE.Group();
  private patches!: THREE.Mesh;
  private corals!: THREE.InstancedMesh;
  private kelp!: THREE.InstancedMesh;
  private anemones!: THREE.InstancedMesh;
  private foam!: THREE.Points;
  private foamMat!: THREE.PointsMaterial;
  private rings!: InstBatch;
  private coralSpots: Spot[] = [];
  private kelpSpots: Spot[] = [];
  private anemoneSpots: Spot[] = [];
  private ringYs: number[] = [];
  private texturesOk = true;
  private visible = false;
  private hint = document.createElement('div');
  private scanIdx = -1;
  private holdT = 0;
  private surveyedUntil = new Float64Array(MARKERS.length);
  private goldenIdx = 0;
  private goldenClaimed = false;
  private lastHour = 12;
  private blipT = 0;
  private _m = new THREE.Matrix4();
  private _q = new THREE.Quaternion();
  private _e = new THREE.Euler();
  private _v = new THREE.Vector3();
  private _s = new THREE.Vector3();

  constructor(private game: Game) {
    (game as any).seabedPbr = this;
    this.root.name = 'seabed-pbr';
    game.gfx.scene.add(this.root);
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#aef3ff;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    this.goldenIdx = (Math.random() * MARKERS.length) | 0;
    this.buildPatches();
    this.buildCorals();
    this.buildKelp();
    this.buildAnemones();
    this.buildFoam();
    this.buildRings();
    fetch('/assets/textures/coast_sand_01/coast_sand_01_diff_1k.jpg').then((r) => { r.body?.cancel(); if (!r.ok) this.texturesOk = false; }).catch(() => { this.texturesOk = false; });
  }

  debug() {
    let surveyed = 0;
    for (let i = 0; i < MARKERS.length; i++) if (this.surveyedUntil[i] > this.game.time) surveyed++;
    return { active: this.scanIdx >= 0, visible: this.visible, corals: this.coralSpots.length, kelp: this.kelpSpots.length,
      anemones: this.anemoneSpots.length, surveyed, markers: MARKERS.length, golden: this.goldenIdx, wet: +globalUniforms.uWet.value.toFixed(2) };
  }

  private groundY(x: number, z: number): number {
    const y = this.game.city.heightAt(x, z);
    const lv = this.game.city.waterLevel(x, z);
    return lv != null ? Math.min(y, lv - 0.3) : y;
  }

  private buildPatches() {
    const parts: THREE.BufferGeometry[] = [];
    for (let cx = 128; cx < X1; cx += CHUNK) {
      for (let cz = 512; cz < Z1; cz += CHUNK) {
        const g = new THREE.PlaneGeometry(CHUNK, CHUNK, 12, 12);
        g.rotateX(-Math.PI / 2);
        const pos = g.attributes.position as THREE.BufferAttribute;
        const col = new Float32Array(pos.count * 3);
        for (let i = 0; i < pos.count; i++) {
          const x = cx + CHUNK / 2 + pos.getX(i), z = cz + CHUNK / 2 + pos.getZ(i); // the tile is centred: without the half tile the floor took the beach's height and covered the sea
          pos.setY(i, Math.min(this.groundY(x, z), SEA - 0.42) + 0.12); // never out of the water
          // rock patches where a slow hash field crosses, sand elsewhere
          const h = Math.sin(x * 0.11 + z * 0.07) * Math.cos(z * 0.09 - x * 0.05);
          const rock = h > 0.35 ? 1 : 0;
          const v = 0.82 + 0.18 * Math.sin(x * 1.7) * Math.cos(z * 1.3);
          col[i * 3] = rock ? 0.42 * v : 1.0 * v;
          col[i * 3 + 1] = rock ? 0.38 * v : 0.93 * v;
          col[i * 3 + 2] = rock ? 0.34 * v : 0.80 * v;
        }
        g.setAttribute('color', new THREE.BufferAttribute(col, 3));
        g.translate(cx + CHUNK / 2, 0, cz + CHUNK / 2);
        parts.push(g);
      }
    }
    const mat = hook(new THREE.MeshStandardMaterial({
      map: tex('coast_sand_01', 'diff', true), normalMap: tex('coast_sand_01', 'nor_gl', false),
      roughnessMap: tex('coast_sand_01', 'rough', false), vertexColors: true,
      roughness: 1, metalness: 0, transparent: true, depthWrite: false, // no polygonOffset: in a flat view it pulls the floor through the sea
    }), 'seabed-pbr-v1', baseHook, worldUVHook(1 / 6), wetHook(1.4), fadeHook());
    this.patches = new THREE.Mesh(mergeGeometries(parts)!, mat);
    this.patches.name = 'seabed-patches';
    this.patches.renderOrder = 2;
    this.patches.frustumCulled = false;
    this.patches.receiveShadow = true;
    this.root.add(this.patches);
  }

  private scatter(count: number, rng: () => number, nearWreck = false): Spot[] {
    const out: Spot[] = [];
    while (out.length < count) {
      const x = nearWreck ? 320 + (rng() - 0.5) * 56 : X0 + 6 + rng() * (X1 - X0 - 12);
      const z = nearWreck ? 780 + (rng() - 0.5) * 44 : Z0 + 10 + rng() * (Z1 - Z0 - 20);
      const y = this.groundY(x, z);
      if (y > SEA - 1.4) continue; // corals and kelp stay under water, never on the sand
      out.push({ x, y, z, yaw: rng() * Math.PI * 2, scale: 0.6 + rng() * 0.9, phase: rng() * Math.PI * 2 });
    }
    return out;
  }

  private buildCorals() {
    const trunk = new THREE.CylinderGeometry(0.09, 0.16, 1.1, 6); trunk.translate(0, 0.55, 0);
    const b1 = new THREE.CylinderGeometry(0.05, 0.09, 0.9, 5); b1.translate(0, 0.45, 0); b1.rotateZ(0.55); b1.translate(0.35, 1.0, 0);
    const b2 = new THREE.CylinderGeometry(0.05, 0.09, 0.9, 5); b2.translate(0, 0.45, 0); b2.rotateZ(-0.55); b2.translate(-0.35, 1.0, 0);
    const b3 = new THREE.CylinderGeometry(0.04, 0.08, 0.8, 5); b3.translate(0, 0.4, 0); b3.rotateX(0.5); b3.translate(0, 1.05, 0.3);
    const base = new THREE.SphereGeometry(0.55, 8, 6); base.scale(1, 0.45, 1); base.translate(0, 0.12, 0);
    const geo = mergeGeometries([paint(trunk, 1, 1, 1), paint(b1, 1, 1, 1), paint(b2, 1, 1, 1), paint(b3, 1, 1, 1), paint(base, 0.7, 0.7, 0.7)])!;
    const mat = mats.std({ vertexColors: true, roughness: 0.85, metalness: 0.02 });
    this.coralSpots = this.scatter(120, mulberry(275));
    this.corals = new THREE.InstancedMesh(geo, mat, this.coralSpots.length);
    this.corals.name = 'seabed-corals';
    this.corals.castShadow = false;
    this.corals.frustumCulled = false;
    const c = new THREE.Color();
    this.coralSpots.forEach((sp, i) => { c.setHex(SCHEMES[i % 3]); c.multiplyScalar(0.75 + 0.4 * Math.sin(sp.phase)); this.corals!.setColorAt(i, c); });
    this.place(this.corals, this.coralSpots, 0);
    this.root.add(this.corals);
  }

  private buildKelp() {
    const g = new THREE.PlaneGeometry(0.42, 2.8, 1, 6);
    g.translate(0, 1.4, 0);
    const geo = paint(g, 0.35, 0.75, 0.4);
    const mat = mats.std({ vertexColors: true, roughness: 0.9, side: THREE.DoubleSide });
    this.kelpSpots = this.scatter(60, mulberry(276));
    this.kelp = new THREE.InstancedMesh(geo, mat, this.kelpSpots.length);
    this.kelp.name = 'seabed-kelp';
    this.kelp.frustumCulled = false;
    this.place(this.kelp, this.kelpSpots, 0);
    this.root.add(this.kelp);
  }

  private buildAnemones() {
    const dome = new THREE.SphereGeometry(0.42, 8, 5, 0, Math.PI * 2, 0, Math.PI / 2); dome.translate(0, 0.1, 0);
    const parts: THREE.BufferGeometry[] = [paint(dome, 1, 0.6, 0.75)];
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2;
      const t = new THREE.CylinderGeometry(0.03, 0.06, 0.5, 4);
      t.translate(0, 0.25, 0); t.rotateZ(0.5); t.translate(Math.cos(a) * 0.3, 0.3, Math.sin(a) * 0.3);
      parts.push(paint(t, 1, 1, 1));
    }
    const geo = mergeGeometries(parts)!;
    const mat = mats.std({ vertexColors: true, roughness: 0.7, emissive: 0x33111d, emissiveIntensity: 0.5 });
    this.anemoneSpots = this.scatter(8, mulberry(277), true);
    this.anemones = new THREE.InstancedMesh(geo, mat, this.anemoneSpots.length);
    this.anemones.name = 'seabed-anemones';
    this.anemones.frustumCulled = false;
    this.place(this.anemones, this.anemoneSpots, 0);
    this.root.add(this.anemones);
  }

  private buildFoam() {
    const pts: number[] = [];
    for (let x = X0; x <= X1; x += 8) {
      for (let z = Z0; z < Z0 + 170; z += 6) {
        if (this.game.city.heightAt(x, z) > -0.6) { pts.push(x, -0.45, z); break; }
      }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(pts), 3));
    this.foamMat = new THREE.PointsMaterial({ color: 0xeafcff, size: 2.4, sizeAttenuation: true, transparent: true, opacity: 0.3, depthWrite: false });
    this.foam = new THREE.Points(g, this.foamMat);
    this.foam.name = 'seabed-foam';
    this.foam.renderOrder = 4;
    this.foam.frustumCulled = false;
    this.root.add(this.foam);
  }

  private buildRings() {
    this.rings = inst.batch('hoopThick', MARKERS.length, { owner: this.root, base: new THREE.Matrix4().makeRotationX(-Math.PI / 2).scale(new THREE.Vector3(1.3, 1.3, 1.3)) });
    this.rings.name = 'seabed-survey-rings';
    this.rings.frustumCulled = false;
    const c = new THREE.Color();
    MARKERS.forEach((mk, i) => {
      this.ringYs.push(this.groundY(mk.x, mk.z) + 0.25);
      this._m.makeTranslation(mk.x, this.ringYs[i], mk.z);
      this.rings.setMatrixAt(i, this._m);
      c.setHex(i === this.goldenIdx ? 0xffe14d : 0x7fd1ff);
      this.rings.setColorAt(i, c);
    });
    this.rings.instanceMatrix.needsUpdate = true;
  }

  private place(mesh: THREE.InstancedMesh, spots: Spot[], t: number, pulse = 1) {
    for (let i = 0; i < spots.length; i++) {
      const sp = spots[i];
      const sway = Math.sin(t * 0.9 + sp.phase) * (mesh === this.kelp ? 0.14 : 0.05);
      this._e.set(sway, sp.yaw, sway * 0.6);
      this._q.setFromEuler(this._e);
      const sc = sp.scale * pulse;
      this._m.compose(this._v.set(sp.x, sp.y, sp.z), this._q, this._s.set(sc, sc, sc));
      mesh.setMatrixAt(i, this._m);
    }
    mesh.instanceMatrix.needsUpdate = true;
  }

  private underwater(): boolean {
    if ((this.game as any).swimming?.swimming) return true;
    try { return !!(this.game as any).submersible?.debug?.().active; } catch { return false; }
  }

  private open(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= OPEN_H && h < OPEN_END;
  }

  private setHint(text: string) { if (this.hint.textContent !== text) this.hint.textContent = text; this.hint.style.opacity = text ? '1' : '0'; }

  update(dt: number) {
    if (dt <= 0) return;
    const p = this.game.player.position;
    const cx = Math.max(X0, Math.min(X1, p.x)), cz = Math.max(Z0, Math.min(Z1, p.z));
    this.visible = Math.hypot(cx - p.x, cz - p.z) < 600;
    this.root.visible = this.visible;
    if (this.patches) this.patches.visible = this.texturesOk;
    if (!this.visible) { this.setHint(''); if (this.scanIdx >= 0) this.scanIdx = -1; return; }
    // new in-game day: re-pick the golden shell
    const hour = Math.floor(this.game.gfx.timeOfDay);
    if (hour < this.lastHour - 12) {
      this.goldenIdx = (Math.random() * MARKERS.length) | 0; this.goldenClaimed = false;
      const c = new THREE.Color();
      MARKERS.forEach((_, i) => { c.setHex(i === this.goldenIdx ? 0xffe14d : 0x7fd1ff); this.rings.setColorAt(i, c); });
      if (this.rings.instanceColor) this.rings.instanceColor.needsUpdate = true;
    }
    this.lastHour = hour;
    this.foamMat.opacity = 0.22 + 0.5 * globalUniforms.uWet.value + 0.08 * Math.sin(this.game.time * 1.4);
    const t = this.game.time;
    this.place(this.corals, this.coralSpots, t);
    this.place(this.kelp, this.kelpSpots, t);
    this.place(this.anemones, this.anemoneSpots, t, 1 + 0.12 * Math.sin(t * 2.2));
    // ring pulse + surveyed dimming
    for (let i = 0; i < MARKERS.length; i++) {
      const done = this.surveyedUntil[i] > t;
      const sc = done ? 0.7 : 1 + 0.12 * Math.sin(t * 3 + i);
      this._m.makeScale(sc, 1, sc);
      this._m.setPosition(MARKERS[i].x, this.ringYs[i], MARKERS[i].z);
      this.rings.setMatrixAt(i, this._m);
    }
    this.rings.instanceMatrix.needsUpdate = true;
    this.blipT -= dt;
    if (this.blipT <= 0) {
      this.blipT = 0.5;
      for (let i = 0; i < MARKERS.length; i++) {
        if (this.surveyedUntil[i] > t) continue;
        if (Math.hypot(p.x - MARKERS[i].x, p.z - MARKERS[i].z) < 150) this.game.frameBlips.push({ x: MARKERS[i].x, z: MARKERS[i].z, color: i === this.goldenIdx ? '#ffd23a' : '#7fd1ff' });
      }
    }
    if (this.scanIdx >= 0) { this.updateScan(dt); return; }
    if (!this.open() || !this.underwater()) { this.setHint(''); return; }
    let hint = '';
    for (let i = 0; i < MARKERS.length; i++) {
      if (this.surveyedUntil[i] > t) continue;
      if (Math.hypot(p.x - MARKERS[i].x, p.z - MARKERS[i].z) < 4) {
        hint = i === this.goldenIdx ? 'Hold E - scan sediment (golden shell nearby!)' : 'Hold E - scan sediment for 3 s';
        if (this.game.input.pressed('KeyE')) { this.scanIdx = i; this.holdT = 0; }
        break;
      }
    }
    this.setHint(hint);
  }

  private updateScan(dt: number) {
    const p = this.game.player.position, mk = MARKERS[this.scanIdx];
    if (!this.underwater() || Math.hypot(p.x - mk.x, p.z - mk.z) > 4.5) { this.scanIdx = -1; this.setHint(''); return; }
    if (this.game.input.down('KeyE')) this.holdT += dt; else this.holdT = 0;
    this.setHint(`Scanning sediment ${Math.min(SCAN_SECS, this.holdT).toFixed(1)} / ${SCAN_SECS.toFixed(1)} s - hold E`);
    if (this.holdT < SCAN_SECS) return;
    const i = this.scanIdx;
    this.scanIdx = -1;
    this.surveyedUntil[i] = this.game.time + SURVEY_SECS;
    if (i === this.goldenIdx && !this.goldenClaimed) {
      this.goldenClaimed = true;
      this.game.bus.emit('cash', { amount: 150, reason: 'golden shell' });
      this.game.bus.emit('toast', { big: 'GOLDEN SHELL!', small: '+150 dollars - a rare find, once a day' });
    } else {
      const pay = 40 + Math.floor(Math.random() * 51);
      this.game.bus.emit('cash', { amount: pay, reason: 'seabed survey' });
      this.game.bus.emit('toast', { big: 'SEDIMENT SCANNED', small: `Sample logged - +${pay} dollars` });
    }
    this.setHint('');
  }
}

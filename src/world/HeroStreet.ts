/**
 * S377 - Hero street furniture. Detailed lamp / signal / hydrant overlays
 * pooled (24 / 16 / 12) around the nearest 120 m of the player. The existing
 * PropBatch instancing, LOD tiers and Destructibles are left untouched: a hero
 * part sits exactly ON its base prop and wraps it (one post, not two: it used to
 * stand 1 m behind, so every street lamp near the player was there twice, and
 * half of the hydrants had no real hydrant). A knocked-over hydrant loses its
 * overlay too. `?herostreet=0` = off.
 * All animation (lamp glow, signal cycle, hydrant-cap blink) runs in shaders
 * from the shared uTime / uNight uniforms; selection is re-picked at most
 * every 0.25 s or after the player moves 8 m. 3 draw calls, no per-frame work.
 */
import * as THREE from 'three';
import { mats } from '../render/Mats';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { globalUniforms } from '../render/Gfx';
import { HALF, PITCH } from './Layout';
import { signalOffset } from './Props';
import { SIGNAL_HEADS } from './PropKit';
import { interiorOcclusion } from './Interiors';

const RADIUS = 120, MAX_LAMP = 24, MAX_SIG = 16, MAX_HYD = 12;
const ON = new URLSearchParams(globalThis.location?.search ?? '').get('herostreet') !== '0';
// Props.ts: a kerb lamp stands 9.5 m from the road centre and its head hangs 2.4 m over the road
const POLE_FROM_ROAD = 9.5, HEAD_FROM_ROAD = 7.1;

interface Spot { x: number; z: number; y: number; yaw: number; axis?: number; off?: number; index?: number; }

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count, c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3)); return g;
}
function box(w: number, h: number, d: number, x: number, y: number, z: number, hex: number): THREE.BufferGeometry {
  const g = new THREE.BoxGeometry(w, h, d); g.translate(x, y, z); return tint(g, hex);
}
function cyl(r0: number, r1: number, h: number, x: number, y: number, z: number, hex: number, seg = 10, open = false): THREE.BufferGeometry {
  const g = new THREE.CylinderGeometry(r0, r1, h, seg, 1, open); g.translate(x, y, z); return tint(g, hex);
}
function merge(parts: THREE.BufferGeometry[]): THREE.BufferGeometry { return mergeGeometries(parts, false)!; }

/** Cast foot, sleeve, collars and a glowing lantern for the city's lamp post (both kinds have their head at (0, 8.16, -2.4)); pole and arm are the post's own. */
function lampGeometry(): THREE.BufferGeometry {
  const iron = 0x3a3e44, dark = 0x22252a, glass = 0xffe9b8;
  const p: THREE.BufferGeometry[] = [
    cyl(0.25, 0.3, 0.14, 0, 0.07, 0, dark, 8), cyl(0.22, 0.24, 0.24, 0, 0.26, 0, iron, 8),
    cyl(0.125, 0.16, 1.5, 0, 1.12, 0, iron, 8), cyl(0.145, 0.145, 0.07, 0, 1.9, 0, dark, 8),
    cyl(0.12, 0.12, 0.07, 0, 6.55, 0, dark, 8),
  ];
  // the lantern goes round the base head: hood, glass panels, finial
  p.push(box(0.54, 0.09, 1.16, 0, 8.36, -2.4, dark), box(0.46, 0.24, 1.08, 0, 8.2, -2.4, glass));
  p.push(box(0.48, 0.05, 1.1, 0, 8.06, -2.4, dark));
  const fin = new THREE.SphereGeometry(0.09, 8, 6); fin.translate(0, 7.99, -2.4); p.push(tint(fin, dark));
  const out = merge(p);
  const count = out.getAttribute('position').count, glow = new Float32Array(count);
  const pos = out.getAttribute('position'), col = out.getAttribute('color'), warm = new THREE.Color(glass);
  for (let i = 0; i < count; i++) if (Math.abs(col.getX(i) - warm.r) < 0.01 && Math.abs(col.getZ(i) - warm.b) < 0.01) glow[i] = 1;
  out.setAttribute('aGlow', new THREE.BufferAttribute(glow, 1));
  return out;
}

/** Mast-arm signal like signalPole plus visor hoods, base flange and a pedestrian head. */
function signalGeometry(): THREE.BufferGeometry {
  const pole = 0x3a3f44, head = 0x1d2024, p: THREE.BufferGeometry[] = [
    cyl(0.26, 0.32, 0.16, 0, 0.08, 0, 0x22252a, 8), cyl(0.13, 0.17, 6.4, 0, 3.2, 0, pole, 8),
    box(0.09, 0.09, 0.09, 0, 6.45, 0, pole),
  ];
  const arm = new THREE.CylinderGeometry(0.07, 0.09, 9.2, 6, 1, true);
  arm.rotateZ(Math.PI / 2); arm.translate(4.6, 6.2, 0); p.push(tint(arm, pole));
  for (const hx of SIGNAL_HEADS) {
    p.push(box(0.48, 1.42, 0.36, hx, 5.05, 0, head), box(0.05, 0.55, 0.05, hx, 6.02, 0, pole));
    p.push(box(0.62, 1.56, 0.05, hx, 5.05, 0.19, 0x101214));
    for (let c = 0; c < 3; c++) p.push(box(0.34, 0.12, 0.3, hx, 5.52 - c * 0.4, -0.22, head)); // visor hoods
  }
  p.push(box(0.4, 1.16, 0.34, 0.35, 3.0, -0.05, head), box(0.56, 1.3, 0.05, 0.35, 3.0, 0.2, 0x101214));
  p.push(box(0.36, 0.9, 0.3, 0, 1.55, 0.3, 0x6a7076), box(0.16, 0.22, 0.09, -0.19, 1.1, 0, 0xd8c020));
  p.push(box(0.12, 0.7, 1.1, 2.0, 5.6, 0, 0x2a6a3a)); // street-name blade
  const body = merge(p);
  const lenses: THREE.BufferGeometry[] = [], lc: number[] = [];
  const lens = (x: number, y: number, z: number, s: number, c: number) => {
    const g = new THREE.CircleGeometry(0.14 * s, 10); g.rotateY(Math.PI); g.translate(x, y, z);
    lenses.push(tint(g, 0x0a0a0a)); lc.push(c);
  };
  for (const hx of SIGNAL_HEADS) for (let c = 0; c < 3; c++) lens(hx, 5.45 - c * 0.4, -0.19, 1, c);
  for (let c = 0; c < 3; c++) lens(0.35, 3.33 - c * 0.33, -0.23, 0.8, c);
  const lg = merge(lenses), out = merge([body, lg]);
  const nb = body.getAttribute('position').count, per = lg.getAttribute('position').count / lc.length;
  const al = new Float32Array(out.getAttribute('position').count).fill(-1);
  for (let i = 0; i < lc.length; i++) al.fill(lc[i], nb + i * per, nb + (i + 1) * per);
  out.setAttribute('aLens', new THREE.BufferAttribute(al, 1));
  out.setAttribute('aSig', new THREE.InstancedBufferAttribute(new Float32Array(MAX_SIG * 2), 2));
  return out;
}

/** Red hydrant, yellow caps (aCap) that pulse at night. */
function hydrantGeometry(): THREE.BufferGeometry {
  const red = 0xc0281c, dark = 0x8a2018, yel = 0xd8b020;
  const p: THREE.BufferGeometry[] = [
    cyl(0.28, 0.32, 0.1, 0, 0.05, 0, dark, 10), cyl(0.19, 0.24, 0.16, 0, 0.16, 0, red, 10),
    cyl(0.155, 0.185, 0.5, 0, 0.5, 0, red, 10), cyl(0.21, 0.21, 0.08, 0, 0.78, 0, red, 10),
  ];
  const dome = new THREE.SphereGeometry(0.17, 10, 6, 0, Math.PI * 2, 0, Math.PI / 2); dome.translate(0, 0.8, 0); p.push(tint(dome, red));
  const nut = new THREE.CylinderGeometry(0.07, 0.07, 0.14, 6); nut.translate(0, 1.0, 0); p.push(tint(nut, yel));
  for (const a of [-Math.PI / 2, Math.PI / 2]) { // side nozzles + caps
    const x = Math.cos(a) * 0.19, z = Math.sin(a) * 0.19;
    const n = new THREE.CylinderGeometry(0.075, 0.075, 0.2, 8); n.rotateZ(Math.PI / 2 - a + Math.PI); n.translate(x, 0.52, z); p.push(tint(n, red));
    const cap = new THREE.CylinderGeometry(0.105, 0.105, 0.1, 8); cap.rotateZ(Math.PI / 2); cap.translate(x * 1.35, 0.52, z * 1.35); p.push(tint(cap, yel));
    const chain = new THREE.BoxGeometry(0.03, 0.28, 0.03); chain.translate(x * 1.15, 0.38, z * 1.15); p.push(tint(chain, dark));
  }
  const front = new THREE.CylinderGeometry(0.09, 0.09, 0.18, 8); front.rotateX(Math.PI / 2); front.translate(0, 0.5, 0.2); p.push(tint(front, red));
  const fcap = new THREE.CylinderGeometry(0.12, 0.12, 0.08, 8); fcap.rotateX(Math.PI / 2); fcap.translate(0, 0.5, 0.28); p.push(tint(fcap, yel));
  const out = merge(p);
  const count = out.getAttribute('position').count, cap = new Float32Array(count), pos = out.getAttribute('position');
  for (let i = 0; i < count; i++) {
    const r = Math.hypot(pos.getX(i), pos.getZ(i));
    if (r > 0.2 && pos.getY(i) > 0.42 && pos.getY(i) < 0.62) cap[i] = 1; // side + front caps (not nozzles: r>0.2)
  }
  out.setAttribute('aCap', new THREE.BufferAttribute(cap, 1));
  return out;
}

export class HeroStreet implements System {
  private lamps!: THREE.InstancedMesh; private signals!: THREE.InstancedMesh; private hydrants!: THREE.InstancedMesh;
  private lampSpots: Spot[] = []; private sigSpots: Spot[] = []; private hydSpots: Spot[] = [];
  private active = false; private shown = false;
  private pickT = 99; private lastX = 1e9; private lastZ = 1e9;
  private mat = new THREE.Matrix4(); private quat = new THREE.Quaternion(); private euler = new THREE.Euler();
  private pos = new THREE.Vector3(); private scl = new THREE.Vector3(1, 1, 1);
  private zero = new THREE.Matrix4().makeScale(0, 0, 0);

  constructor(private game: Game) {
    (game as any).heroStreet = this;
    this.buildSpots();
    const lampMat = mats.unique({ vertexColors: true, roughness: 0.42, metalness: 0.7 });
    lampMat.onBeforeCompile = (s: any) => {
      s.uniforms.uNight = globalUniforms.uNight; s.uniforms.uTime = globalUniforms.uTime;
      s.vertexShader = 'attribute float aGlow;\nvarying float vGlow;\n' + s.vertexShader
        .replace('#include <begin_vertex>', '#include <begin_vertex>\nvGlow = aGlow;');
      s.fragmentShader = 'uniform float uNight; uniform float uTime;\nvarying float vGlow;\n' + s.fragmentShader
        .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
          totalEmissiveRadiance += vec3(1.0, 0.72, 0.38) * vGlow * (1.4 + 0.35 * sin(uTime * 7.0)) * uNight;`);
    };
    const sigMat = mats.unique({ vertexColors: true, roughness: 0.42, metalness: 0.75 });
    sigMat.onBeforeCompile = (s: any) => {
      s.uniforms.uTime = globalUniforms.uTime; s.uniforms.uNight = globalUniforms.uNight;
      s.vertexShader = 'attribute float aLens; attribute vec2 aSig;\nvarying vec3 vSig;\n' + s.vertexShader
        .replace('#include <begin_vertex>', '#include <begin_vertex>\nvSig = vec3(aSig, aLens);');
      s.fragmentShader = 'uniform float uTime; uniform float uNight;\nvarying vec3 vSig;\n' + s.fragmentShader
        .replace('#include <metalnessmap_fragment>', '#include <metalnessmap_fragment>\nif (vSig.z > -0.5) { metalnessFactor = 0.0; roughnessFactor = 0.3; }')
        .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
          if (vSig.z > -0.5) {
            float t = mod(uTime + vSig.y, 26.0);
            float st = vSig.x < 0.5 ? (t < 10.0 ? 2.0 : t < 12.5 ? 1.0 : 0.0) : (t < 13.0 ? 0.0 : t < 23.0 ? 2.0 : t < 25.5 ? 1.0 : 0.0);
            float c = floor(vSig.z + 0.5);
            float on = step(abs(c - st), 0.1);
            vec3 col = c < 0.5 ? vec3(1.0, 0.06, 0.03) : c < 1.5 ? vec3(1.0, 0.5, 0.02) : vec3(0.1, 1.0, 0.45);
            totalEmissiveRadiance += col * (on * (1.6 + 1.4 * uNight) + 0.03);
          }`);
    };
    const hydMat = mats.unique({ vertexColors: true, roughness: 0.55, metalness: 0.3 });
    hydMat.onBeforeCompile = (s: any) => {
      s.uniforms.uTime = globalUniforms.uTime; s.uniforms.uNight = globalUniforms.uNight;
      s.vertexShader = 'attribute float aCap;\nvarying float vCap; varying float vPh;\n' + s.vertexShader
        .replace('#include <begin_vertex>', `#include <begin_vertex>
          vCap = aCap;
          #ifdef USE_INSTANCING
            vPh = fract(sin(dot(instanceMatrix[3].xz, vec2(12.9898, 78.233))) * 43758.5453);
          #else
            vPh = 0.0;
          #endif`);
      s.fragmentShader = 'uniform float uTime; uniform float uNight;\nvarying float vCap; varying float vPh;\n' + s.fragmentShader
        .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
          totalEmissiveRadiance += vec3(1.0, 0.55, 0.1) * vCap * (0.25 + 0.75 * uNight) * (0.35 + 0.65 * pow(max(0.0, sin(uTime * 3.0 + vPh * 6.28)), 3.0));`);
    };
    this.lamps = new THREE.InstancedMesh(lampGeometry(), lampMat, MAX_LAMP);
    this.signals = new THREE.InstancedMesh(signalGeometry(), sigMat, MAX_SIG);
    this.hydrants = new THREE.InstancedMesh(hydrantGeometry(), hydMat, MAX_HYD);
    for (const m of [this.lamps, this.signals, this.hydrants]) {
      m.name = 'hero-street-' + (m === this.lamps ? 'lamps' : m === this.signals ? 'signals' : 'hydrants');
      m.frustumCulled = false; m.castShadow = false; m.visible = false;
      m.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      for (let i = 0; i < m.count; i++) m.setMatrixAt(i, this.zero);
      m.instanceMatrix.needsUpdate = true;
      game.gfx.scene.add(m);
    }
    const aSig = this.signals.geometry.getAttribute('aSig') as THREE.InstancedBufferAttribute;
    if (aSig) aSig.setUsage(THREE.DynamicDrawUsage);
  }

  private ground(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return Math.max(y, 0.18); } catch { /* flat */ }
    return 0.18;
  }

  private buildSpots() {
    // Lamps: from the head (city.lamps) back to the post it belongs to. Only kerb lamps of the street grid: the arm axis is the one
    // whose head hangs HEAD_FROM_ROAD from a road centre (along the block it is 25 or 57 m); lamps of bridges, piers and country roads stay as they are.
    try {
      const near = (v: number) => { const c = Math.round(v / PITCH) * PITCH; return { c, s: Math.sign(v - c), kerb: Math.abs(Math.abs(v - c) - HEAD_FROM_ROAD) < 0.1 }; };
      for (const h of this.game.city.lamps ?? []) {
        if (h.y < 7 || h.y > 10 || Math.abs(h.x) > 520 || Math.abs(h.z) > 520) continue;
        const a = near(h.x), b = near(h.z);
        if (a.kerb === b.kerb) continue;
        this.lampSpots.push(a.kerb ? { x: a.c + a.s * POLE_FROM_ROAD, z: h.z, y: 0.18, yaw: Math.atan2(a.s, 0) } : { x: h.x, z: b.c + b.s * POLE_FROM_ROAD, y: 0.18, yaw: Math.atan2(0, b.s) });
      }
    } catch { /* city not ready: lamps stay empty, signals still work */ }
    // Signals: same corner generation as PropsBuilder.buildSignals.
    const corners: [number, number, number, 'x' | 'z', number, number][] = [
      [-1, -1, 0, 'z', 0, -1], [-1, 1, Math.PI / 2, 'x', -1, 0], [1, 1, Math.PI, 'z', 0, 1], [1, -1, -Math.PI / 2, 'x', 1, 0],
    ];
    for (let ix = -HALF; ix <= HALF; ix++) for (let iz = -HALF; iz <= HALF; iz++) for (const [sx, sz, yaw, axis, di, dj] of corners) {
      if (ix + di < -HALF || ix + di > HALF || iz + dj < -HALF || iz + dj > HALF) continue;
      if (iz === HALF && sz > 0 && ix === -5) continue;
      const x = ix * PITCH + sx * 10.8, z = iz * PITCH + sz * 10.8;
      this.sigSpots.push({ x, z, y: this.ground(x, z), yaw, axis: axis === 'z' ? 0 : 1, off: signalOffset(ix, iz) });
    }
    // Hydrants: the city's own ones
    for (const p of this.game.city.props ?? []) if (p.type === 'hydrant') this.hydSpots.push({ x: p.position.x, z: p.position.z, y: p.position.y, yaw: 0, index: p.index });
  }

  /** false while Destructibles has taken the real hydrant away (knocked over, not back yet) */
  private standing(s: Spot): boolean {
    const at = this.game.city.propBatches?.get('hydrant')?.locate(s.index ?? -1);
    if (!at) return false;
    at.mesh.getMatrixAt(at.index, this.mat);
    return this.mat.elements[5] > 0.01;
  }

  private pick(spots: Spot[], p: THREE.Vector3, max: number): Spot[] {
    const near: { s: Spot; d: number }[] = [];
    for (const s of spots) {
      const dx = s.x - p.x, dz = s.z - p.z, d = dx * dx + dz * dz;
      if (d < RADIUS * RADIUS) near.push({ s, d });
    }
    near.sort((a, b) => a.d - b.d);
    return near.slice(0, max).map((n) => n.s);
  }

  private place(mesh: THREE.InstancedMesh, spots: Spot[]) {
    for (let i = 0; i < mesh.count; i++) {
      const s = spots[i];
      if (!s) { mesh.setMatrixAt(i, this.zero); continue; }
      this.euler.set(0, s.yaw, 0); this.quat.setFromEuler(this.euler);
      this.pos.set(s.x, s.y, s.z); this.mat.compose(this.pos, this.quat, this.scl);
      mesh.setMatrixAt(i, this.mat);
    }
    mesh.instanceMatrix.needsUpdate = true;
    return spots.length;
  }

  fixedUpdate(dt: number) {
    const p = this.game.player.position;
    this.active = ON && Math.abs(p.x) <= 520 && Math.abs(p.z) <= 520 && !interiorOcclusion().inside;
    this.pickT += dt;
    if (!this.active) { this.shown = false; return; }
    if (this.pickT < 0.25 && Math.hypot(p.x - this.lastX, p.z - this.lastZ) < 8) return;
    this.pickT = 0; this.lastX = p.x; this.lastZ = p.z;
    this.place(this.lamps, this.pick(this.lampSpots, p, MAX_LAMP));
    const sigs = this.pick(this.sigSpots, p, MAX_SIG);
    this.place(this.signals, sigs);
    const aSig = this.signals.geometry.getAttribute('aSig') as THREE.InstancedBufferAttribute | undefined;
    if (aSig) {
      for (let i = 0; i < MAX_SIG; i++) { aSig.setXY(i, sigs[i] ? (sigs[i].axis ?? 0) : 0, sigs[i] ? (sigs[i].off ?? 0) : 0); }
      aSig.needsUpdate = true;
    }
    this.place(this.hydrants, this.pick(this.hydSpots, p, MAX_HYD).filter((s) => this.standing(s)));
    this.shown = true;
  }

  update() {
    const show = ON && this.shown && !interiorOcclusion().inside;
    this.lamps.visible = show; this.signals.visible = show; this.hydrants.visible = show;
  }

  debug() {
    const off = (v: number) => Math.abs(Math.abs(v - Math.round(v / PITCH) * PITCH) - POLE_FROM_ROAD) < 0.01;
    let bad = 0;
    for (const s of this.lampSpots) if (off(s.x) === off(s.z)) bad++;
    return { active: this.active, visible: this.lamps.visible, lamps: MAX_LAMP, signals: MAX_SIG, hydrants: MAX_HYD, lampSpots: this.lampSpots.length, hydSpots: this.hydSpots.length, lampBad: bad };
  }
}

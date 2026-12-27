/**
 * S382 - Quay PBR: re-skins the beachfront quay x 82..369, z 620..760 with CC0 Poly Haven
 * cobblestone (stone), sandstone blocks and tarred wooden planks already on disk and credited
 * (world-space UVs, wet-darkening via globalUniforms.uWet, distance fade beyond 92-120 m).
 * One merged terrain-following patch, instanced tarred piles, 24 instanced bollards + rope
 * coils on clear sand, instanced mooring boats with rope lines, and a foam Points pool along
 * the sampled shoreline. DO: press E at a marked bollard for a 5-minute mooring shift -
 * tie 6 boats in order (A/D picks single / double / cleat line, hold E 2 s, a wrong line
 * slips and resets that boat) for 120-250 dollars. Procedural fallbacks stay underneath,
 * so a failed texture load only hides the PBR patch.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { Assets } from '../render/Assets';
import { globalUniforms } from '../render/Gfx';
import { baseHook, hook, wetHook, worldUVHook } from './Materials';
import type { Game, System, Blip } from '../core/Game';
import { inst, type InstBatch } from '../render/SharedInst';
import { mats } from '../render/Mats';

const X0 = 82, X1 = 369, Z0 = 620, Z1 = 760, CX = 225, CZ = 690;
const FADE_NEAR = 92, FADE_FAR = 120;
const BOLLARDS = 24, BOATS = 6, FOAM_N = 420, SHIFT_SECS = 300, HOLD_SECS = 2;
const LINES = ['single', 'double', 'cleat'] as const;
const LIVERIES = [0xd84a30, 0x2a7fa8, 0xe8c832, 0x3fa66a, 0x8a4ac8, 0xe8e0d0];

function mulberry(seed: number) {
  let a = seed >>> 0;
  return () => { a |= 0; a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count, c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3)); return g;
}
function colBox(w: number, h: number, d: number, x: number, y: number, z: number, yaw: number, color: number): THREE.BufferGeometry {
  const g = new THREE.BoxGeometry(w, h, d); tint(g, color);
  g.applyMatrix4(new THREE.Matrix4().makeRotationY(yaw).setPosition(x, y, z)); return g;
}
function colCyl(r: number, h: number, x: number, y: number, z: number, color: number, seg = 10, r2?: number): THREE.BufferGeometry {
  const g = new THREE.CylinderGeometry(r2 ?? r, r, h, seg); tint(g, color);
  g.translate(x, y, z); return g;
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

export class QuayPbr implements System {
  private root = new THREE.Group();
  private patch!: THREE.Mesh;
  private piles!: THREE.InstancedMesh;
  private bollards!: THREE.InstancedMesh;
  private boats!: THREE.InstancedMesh;
  private ropes!: THREE.InstancedMesh;
  private rings!: InstBatch;
  private foam!: THREE.Points;
  private texturesOk = true;
  private shoreZ: number[] = []; // per x step 6, first z where heightAt drops below -0.2
  private bollardX = new Float32Array(BOLLARDS); private bollardZ = new Float32Array(BOLLARDS); private bollardY = new Float32Array(BOLLARDS);
  private boatX = new Float32Array(BOATS); private boatZ = new Float32Array(BOATS); private boatY = new Float32Array(BOATS); private boatPhase = new Float32Array(BOATS);
  private need = new Uint8Array(BOATS); // required line type per boat
  private shift = false; private shiftLeft = 0; private idx = 0; private chosen = 0; private holdT = 0; private moored = 0;
  private wasVisible = false;
  private hint = document.createElement('div');
  private m = new THREE.Matrix4(); private q = new THREE.Quaternion(); private pos = new THREE.Vector3(); private sc = new THREE.Vector3();
  private eur = new THREE.Euler();
  private tmp = new THREE.Color();
  // The whole quay uses four materials: one shared vertex-colour look for every standing
  // part (piles, bollards, boats, ropes, hut), one glow look for the hut sign, the PBR
  // patch material and the foam shader.
  private vcMat = mats.std({ vertexColors: true, roughness: 0.7, metalness: 0.3 });
  private glowMat = mats.basic({ color: 0xffd76a });
  private patchShown = false;
  private ringIdx = -1; // ring currently shown (-1 = all hidden); only rewritten on change
  private ropesMoored = -1; // moored count the rope matrices currently show
  private lastHint = '';
  private blip: Blip = { x: 0, z: 0, color: '#ffd76a', size: 2 };

  constructor(private game: Game) {
    (game as any).quayPbr = this;
    this.root.name = 'quay-pbr'; game.gfx.scene.add(this.root);
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffe9c8;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    this.sampleShore();
    for (let i = 0; i < BOATS; i++) this.need[i] = Math.floor(Math.random() * 3);
    this.buildPatch(); this.buildPiles(); this.buildBollards(); this.buildBoats(); this.buildFoam(); this.buildKit();
    fetch('/assets/textures/harbour/cobblestone_02_diff_1k.jpg').then((r) => { r.body?.cancel(); if (!r.ok) this.texturesOk = false; }).catch(() => { this.texturesOk = false; });
    this.resetBoats();
  }

  debug() {
    const p = this.game.player.position;
    return { active: this.shift, visible: this.wasVisible, bollards: BOLLARDS, boats: BOATS, moored: this.moored,
      shift: this.shift ? this.idx : -1, texturesOk: this.texturesOk, dist: +Math.hypot(p.x - CX, p.z - CZ).toFixed(1) };
  }

  private ground(x: number, z: number): number { try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* flat fallback */ } return 0; }
  private water(x: number, z: number): number { try { const y = this.game.city.waterLevel(x, z); if (y !== null && Number.isFinite(y)) return y; } catch { /* sea fallback */ } return -0.6; }
  private sampleShore() {
    for (let x = X0; x <= X1; x += 6) {
      let sz = Z1;
      for (let z = Z0; z <= Z1; z += 4) if (this.ground(x, z) < -0.2) { sz = z; break; }
      this.shoreZ.push(sz);
    }
    const rng = mulberry(382);
    for (let i = 0; i < BOLLARDS; i++) {
      const x = X0 + 12 + i * ((X1 - X0 - 24) / (BOLLARDS - 1)) + (rng() - 0.5) * 4;
      const zi = Math.min(this.shoreZ.length - 1, Math.max(0, Math.floor((x - X0) / 6)));
      this.bollardX[i] = x; this.bollardZ[i] = this.shoreZ[zi] - 6 - rng() * 4; this.bollardY[i] = this.ground(x, this.bollardZ[i]);
    }
    for (let i = 0; i < BOATS; i++) {
      const x = 110 + i * 48 + rng() * 8;
      const zi = Math.min(this.shoreZ.length - 1, Math.max(0, Math.floor((x - X0) / 6)));
      this.boatX[i] = i === 3 ? 295.5 : i === 5 ? 361 : x + 3; /* 3: out of the ferry berth (262, 640); 5: off the flower barge (350, 630) */ this.boatZ[i] = this.shoreZ[zi] + 14; this.boatY[i] = this.water(this.boatX[i], this.boatZ[i]);
      this.boatPhase[i] = i * 1.31;
    }
  }

  private place(im: { setMatrixAt(i: number, m: THREE.Matrix4): void }, i: number, x: number, y: number, z: number, yaw = 0, sx = 1, sy = 1, sz = 1, pitch = 0, roll = 0) {
    this.pos.set(x, y, z); this.q.setFromEuler(this.eur.set(pitch, yaw, roll, 'YXZ')); this.sc.set(sx, sy, sz);
    this.m.compose(this.pos, this.q, this.sc); im.setMatrixAt(i, this.m);
  }

  private buildPatch() {
    const parts: THREE.BufferGeometry[] = [];
    for (const [cx, w] of [[X0 + 64, 128], [X0 + 192, 128], [X1 - 14.5, 29]]) { // three 128 m-class chunks, one merged mesh
      const g = new THREE.PlaneGeometry(w, Z1 - Z0, Math.max(4, Math.round(w / 8)), 16);
      g.rotateX(-Math.PI / 2); g.translate(cx, 0, (Z0 + Z1) / 2);
      const pa = g.getAttribute('position');
      for (let i = 0; i < pa.count; i++) pa.setY(i, this.ground(pa.getX(i), pa.getZ(i)) + 0.05);
      pa.needsUpdate = true; g.computeVertexNormals(); parts.push(g);
    }
    const geo = mergeGeometries(parts, false); parts.forEach((p) => p.dispose());
    if (!geo) { this.texturesOk = false; this.patch = new THREE.Mesh(new THREE.BufferGeometry(), this.vcMat); }
    else {
      tint(geo, 0x8d887e); // fallback colours, ignored while the PBR material is used
      try {
        this.patch = new THREE.Mesh(geo, hook(new THREE.MeshStandardMaterial({
          map: tex('harbour/cobblestone_02', 'diff', true), normalMap: tex('harbour/cobblestone_02', 'nor_gl', false),
          roughnessMap: tex('harbour/cobblestone_02', 'rough', false), roughness: 0.95, metalness: 0,
          transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
        }), 'quay-pbr-v1', baseHook, worldUVHook(1 / 4), fadeHook(), wetHook(1.2)));
      } catch {
        // procedural fallback: same merged geometry, shared vertex-colour material
        this.patch = new THREE.Mesh(geo, this.vcMat);
        this.texturesOk = false;
      }
    }
    this.patch.name = 'quay-patch'; this.patch.receiveShadow = true; this.patch.renderOrder = 3; this.patch.frustumCulled = false;
    this.root.add(this.patch);
  }

  private buildPiles() {
    const pileGeo = tint(new THREE.CylinderGeometry(0.32, 0.36, 3.8, 8), 0x6a4a30);
    this.piles = new THREE.InstancedMesh(pileGeo, this.vcMat, this.shoreZ.length);
    this.piles.name = 'quay-piles'; this.piles.castShadow = true; this.piles.frustumCulled = false;
    for (let i = 0; i < this.shoreZ.length; i++) {
      const x = X0 + i * 6, z = this.shoreZ[i] + 1;
      this.place(this.piles, i, x, this.water(x, z) + 1.2, z, 0, 1, 1, 1, 0, (i % 2 ? 0.03 : -0.03));
    }
    this.piles.instanceMatrix.needsUpdate = true; this.root.add(this.piles);
  }

  private buildBollards() {
    const unit = mergeGeometries([
      colCyl(0.24, 0.5, 0, 0.25, 0, 0x4a4a4e, 10), colCyl(0.34, 0.22, 0, 0.58, 0, 0x2e2e33, 10, 0.3),
      (() => { const t = new THREE.TorusGeometry(0.3, 0.07, 6, 12); t.rotateX(Math.PI / 2); t.translate(0, 0.72, 0); return tint(t, 0x9a8a62); })(),
      (() => { const t = new THREE.TorusGeometry(0.34, 0.06, 6, 12); t.rotateX(Math.PI / 2); t.translate(0.45, 0.1, 0); return tint(t, 0xc8b880); })(),
      (() => { const t = new THREE.TorusGeometry(0.3, 0.06, 6, 12); t.rotateX(Math.PI / 2); t.translate(0.45, 0.22, 0); return tint(t, 0x9a8a62); })(),
    ], false)!;
    this.bollards = new THREE.InstancedMesh(unit, this.vcMat, BOLLARDS);
    this.bollards.name = 'quay-bollards'; this.bollards.castShadow = true; this.bollards.frustumCulled = false;
    for (let i = 0; i < BOLLARDS; i++) {
      this.place(this.bollards, i, this.bollardX[i], this.bollardY[i], this.bollardZ[i], i * 0.37);
      this.tmp.setHex(i % 3 ? 0xffffff : 0xd84a30); this.bollards.setColorAt(i, this.tmp);
    }
    if (this.bollards.instanceColor) this.bollards.instanceColor.needsUpdate = true;
    this.bollards.instanceMatrix.needsUpdate = true; this.root.add(this.bollards);
    unit.dispose();
    // shared hoop markers lying flat (one draw for every hoop in the city)
    this.rings = inst.batch('hoop', BOATS, { owner: this.root, base: new THREE.Matrix4().makeRotationX(-Math.PI / 2).scale(new THREE.Vector3(1.3, 1.3, 1.3)), color: 0xffd76a });
    this.rings.name = 'quay-rings';
    for (let i = 0; i < BOATS; i++) this.place(this.rings, i, this.bollardX[i * 4], this.bollardY[i * 4] + 0.08, this.bollardZ[i * 4], 0, 0.001, 1, 0.001);
    this.rings.instanceMatrix.needsUpdate = true;
  }

  private buildBoats() {
    const unit = mergeGeometries([
      colBox(4.4, 0.7, 1.7, 0, 0.45, 0, 0, 0xffffff), colBox(4.6, 0.25, 1.9, 0, 0.85, 0, 0, 0x2e2e33),
      colBox(2.0, 0.9, 1.5, -0.6, 1.3, 0, 0, 0xe8e0d0), colBox(1.6, 0.6, 1.55, -0.6, 1.95, 0, 0, 0x2a7fa8),
      colCyl(0.06, 2.4, 1.2, 2.0, 0, 0x6a6a62, 6), colBox(2.6, 0.08, 1.5, 1.2, 3.2, 0, 0, 0xe8e0d0),
    ], false)!;
    this.boats = new THREE.InstancedMesh(unit, this.vcMat, BOATS);
    this.boats.name = 'quay-boats'; this.boats.castShadow = true; this.boats.frustumCulled = false;
    for (let i = 0; i < BOATS; i++) { this.tmp.setHex(LIVERIES[i]); this.boats.setColorAt(i, this.tmp); }
    if (this.boats.instanceColor) this.boats.instanceColor.needsUpdate = true;
    this.root.add(this.boats);
    this.ropes = new THREE.InstancedMesh(tint(new THREE.BoxGeometry(0.07, 0.07, 1), 0xc8b880), this.vcMat, BOATS);
    this.ropes.name = 'quay-ropes'; this.ropes.frustumCulled = false;
    this.root.add(this.ropes);
  }

  private buildFoam() {
    const rng = mulberry(3821);
    const pos = new Float32Array(FOAM_N * 3), seed = new Float32Array(FOAM_N);
    for (let i = 0; i < FOAM_N; i++) {
      const x = X0 + (i / FOAM_N) * (X1 - X0) + rng() * 4;
      const zi = Math.min(this.shoreZ.length - 1, Math.max(0, Math.floor((x - X0) / 6)));
      pos[i * 3] = x; pos[i * 3 + 1] = this.water(x, this.shoreZ[zi]) + 0.06; pos[i * 3 + 2] = this.shoreZ[zi] + 1 + rng() * 5;
      seed[i] = rng();
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('aSeed', new THREE.BufferAttribute(seed, 1));
    this.foam = new THREE.Points(geo, new THREE.ShaderMaterial({
      uniforms: { uTime: globalUniforms.uTime, uWet: globalUniforms.uWet },
      transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
      vertexShader: `attribute float aSeed; uniform float uTime; uniform float uWet; varying float vA;
        void main(){ vec3 p = position;
          float swell = sin(uTime * 1.35 + aSeed * 37.0) * (0.1 + 0.16 * uWet);
          p.y += swell; p.z += sin(uTime * 0.8 + aSeed * 20.0) * 0.3;
          vA = (0.2 + 0.5 * uWet) * (0.55 + 0.45 * sin(uTime * 1.8 + aSeed * 53.0));
          vec4 mv = modelViewMatrix * vec4(p, 1.0);
          gl_PointSize = clamp(340.0 / -mv.z, 2.0, 26.0);
          gl_Position = projectionMatrix * mv; }`,
      fragmentShader: `varying float vA;
        void main(){ vec2 d = gl_PointCoord - 0.5; float a = smoothstep(0.5, 0.12, length(d)) * vA;
          if (a < 0.02) discard; gl_FragColor = vec4(vec3(0.9, 0.97, 1.0), a); }`,
    }));
    this.foam.name = 'quay-foam'; this.foam.frustumCulled = false; this.foam.renderOrder = 5;
    this.root.add(this.foam);
  }

  private buildKit() {
    // Mooring hut + sign + stacked crates / barrels, one merged mesh on clear sand (at x 96 it stood in the sea).
    const hx = 14, hz = 574, gy = this.ground(hx, hz);
    const parts = [
      colBox(4.6, 2.4, 3.4, hx, gy + 1.2, hz, 0.15, 0x9a7a4a), colBox(5.2, 0.22, 4.0, hx, gy + 2.5, hz, 0.15, 0x6a4a30),
      colBox(1.2, 1.9, 0.15, hx - 1.2, gy + 0.95, hz - 1.75, 0, 0x3a3228), colBox(2.6, 0.7, 0.12, hx, gy + 2.2, hz - 1.78, 0, 0xe8e0d0),
      colBox(1.1, 0.9, 1.1, hx + 3.6, gy + 0.45, hz + 1.2, 0.4, 0x7a5c38), colBox(0.9, 0.8, 0.9, hx + 3.4, gy + 1.3, hz + 1.0, 0.2, 0x9a7a4a),
      colCyl(0.45, 1.0, hx - 3.4, gy + 0.5, hz + 1.4, 0x2a7fa8, 10), colCyl(0.45, 1.0, hx - 2.4, gy + 0.5, hz + 1.8, 0xd84a30, 10),
      colCyl(0.06, 3.2, hx + 2.2, gy + 1.6, hz - 2.4, 0x4a4a4e, 6),
    ];
    const kit = new THREE.Mesh(mergeGeometries(parts, false)!, this.vcMat);
    kit.name = 'quay-hut'; kit.castShadow = true; kit.frustumCulled = false; this.root.add(kit);
    const sign = new THREE.Mesh(new THREE.BoxGeometry(1.8, 0.5, 0.1), this.glowMat);
    sign.name = 'quay-hut-sign'; sign.position.set(hx + 2.2, gy + 3.1, hz - 2.4); sign.frustumCulled = false;
    this.root.add(sign);
  }

  private resetBoats() {
    this.moored = 0; this.idx = 0; this.chosen = 0; this.holdT = 0;
    for (let i = 0; i < BOATS; i++) this.place(this.ropes, i, this.boatX[i], -999, this.boatZ[i]);
    this.ropes.instanceMatrix.needsUpdate = true;
  }

  private startShift() {
    this.shift = true; this.shiftLeft = SHIFT_SECS; this.idx = 0; this.chosen = 0; this.holdT = 0; this.resetBoats();
    this.game.bus.emit('toast', { big: 'MOORING SHIFT', small: `Tie 6 boats in order - A/D picks the line, hold E 2 s. ${SHIFT_SECS} s` });
  }
  private finishShift(ok: boolean) {
    this.shift = false; this.holdT = 0;
    if (ok) {
      const pay = 120 + Math.round(130 * Math.max(0, this.shiftLeft) / SHIFT_SECS);
      this.game.bus.emit('cash', { amount: pay, reason: 'quay mooring shift' });
      this.game.bus.emit('toast', { big: 'ALL BOATS MOORED!', small: `+${pay} dollars - the quay is tidy` });
    } else this.game.bus.emit('toast', { big: 'SHIFT EXPIRED', small: 'The boats drifted off - try again at a bollard' });
    this.resetBoats();
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position, cdx = cam.x - CX, cdz = cam.z - CZ;
    if (cdx * cdx + cdz * cdz > 300 * 300) { if (this.wasVisible) { this.wasVisible = false; this.root.visible = false; this.setHint(''); } return; }
    if (dt <= 0) return;
    const g = this.game, p = g.player.position, t = g.time;
    if (!this.wasVisible) { this.wasVisible = true; this.root.visible = true; }
    if (this.texturesOk !== this.patchShown) { this.patchShown = this.texturesOk; if (this.patch) this.patch.visible = this.patchShown; }
    // Boats bob on the swell; moored boats settle and get a rope to their bollard.
    for (let i = 0; i < BOATS; i++) {
      const amp = i < this.moored ? 0.03 : 0.14;
      this.place(this.boats, i, this.boatX[i], this.boatY[i] + Math.sin(t * 1.2 + this.boatPhase[i]) * amp, this.boatZ[i],
        Math.sin(t * 0.4 + this.boatPhase[i]) * 0.06, 1, 1, 1, Math.sin(t * 1.1 + this.boatPhase[i]) * 0.05, Math.cos(t * 0.9 + this.boatPhase[i]) * 0.05);
    }
    this.boats.instanceMatrix.needsUpdate = true;
    if (this.moored !== this.ropesMoored) { // rope matrices only change when a boat is moored / unmoored
      this.ropesMoored = this.moored;
      for (let i = 0; i < this.moored; i++) {
        const bx = this.bollardX[i * 4], bz = this.bollardZ[i * 4], by = this.bollardY[i * 4] + 0.7;
        const dx = this.boatX[i] - bx, dz = this.boatZ[i] - bz, len = Math.hypot(dx, dz) || 1;
        this.place(this.ropes, i, bx + dx / 2, (by + this.boatY[i] + 0.6) / 2, bz + dz / 2, Math.atan2(dx, dz), 1, 1, len);
      }
      this.ropes.instanceMatrix.needsUpdate = true;
    }
    // Rings mark the current boat's bollard (bollard slot i*4) during a shift: hide the old
    // one and pulse only the current one, and only rewrite when the target changes.
    if (this.shift) {
      if (this.ringIdx !== this.idx) {
        if (this.ringIdx >= 0) this.place(this.rings, this.ringIdx, this.bollardX[this.ringIdx * 4], this.bollardY[this.ringIdx * 4] + 0.08, this.bollardZ[this.ringIdx * 4], 0, 0.001, 1, 0.001);
        this.ringIdx = this.idx;
      }
      const s = 1 + Math.sin(t * 4) * 0.12;
      this.place(this.rings, this.idx, this.bollardX[this.idx * 4], this.bollardY[this.idx * 4] + 0.08, this.bollardZ[this.idx * 4], 0, s, 1, s);
      this.rings.instanceMatrix.needsUpdate = true;
    } else if (this.ringIdx >= 0) {
      this.place(this.rings, this.ringIdx, this.bollardX[this.ringIdx * 4], this.bollardY[this.ringIdx * 4] + 0.08, this.bollardZ[this.ringIdx * 4], 0, 0.001, 1, 0.001);
      this.ringIdx = -1; this.rings.instanceMatrix.needsUpdate = true;
    }
    if (g.player.vehicle) { this.setHint(''); return; }
    let hint = '';
    if (this.shift) {
      this.shiftLeft -= dt;
      if (this.shiftLeft <= 0) { this.finishShift(false); hint = ''; }
      else {
        const bi = this.idx * 4, bx = this.bollardX[bi], bz = this.bollardZ[bi];
        this.blip.x = bx; this.blip.z = bz; this.game.frameBlips.push(this.blip);
        const near = Math.hypot(p.x - bx, p.z - bz) < 3.2;
        if (g.input.pressed('KeyA')) this.chosen = (this.chosen + 2) % 3;
        if (g.input.pressed('KeyD')) this.chosen = (this.chosen + 1) % 3;
        if (near) {
          const okLine = this.chosen === this.need[this.idx];
          hint = okLine
            ? `Hold E - tie boat ${this.idx + 1}/6 (${LINES[this.chosen]}) ${Math.min(HOLD_SECS, this.holdT).toFixed(1)}/${HOLD_SECS}s - ${Math.ceil(this.shiftLeft)}s left`
            : `WRONG LINE - A/D to ${LINES[this.need[this.idx]]} for boat ${this.idx + 1}/6 - ${Math.ceil(this.shiftLeft)}s left`;
          if (g.input.down('KeyE') && okLine) {
            this.holdT += dt;
            if (this.holdT >= HOLD_SECS) {
              this.moored = this.idx + 1; this.idx++; this.holdT = 0;
              g.bus.emit('toast', { big: 'BOAT MOORED', small: `${this.moored}/6 - next bollard is lit` });
              if (this.idx >= BOATS) this.finishShift(true);
            }
          } else this.holdT = 0; // slipped / wrong line resets the hold
        } else { this.holdT = 0; hint = `MOORING ${this.moored}/6 - follow the gold marker - A/D: ${LINES[this.chosen]} - ${Math.ceil(this.shiftLeft)}s left`; }
      }
    } else {
      let nearFirst = false;
      for (let i = 0; i < BOLLARDS; i++) if (Math.hypot(p.x - this.bollardX[i], p.z - this.bollardZ[i]) < 3.2) { nearFirst = true; break; }
      if (nearFirst) {
        hint = `E - Mooring shift: tie 6 boats in 5 min, pay 120-250 dollars`;
        if (g.input.pressed('KeyE')) this.startShift();
      }
    }
    this.setHint(hint);
  }

  private setHint(text: string) { if (text === this.lastHint) return; this.lastHint = text; this.hint.textContent = text; this.hint.style.opacity = text ? '1' : '0'; }
}

/**
 * S289 - North Ridge reservoir PBR: re-skins the Havoc Reservoir (located at
 * runtime by scanning city.waterLevel for the level-28 surface, falling back
 * to the RuralLayout LAKE constants) and its Greystone dam. A shader water
 * patch (animated flow, foam fringe at the shore, distance fade past 150 m)
 * sits over the original lake, a terrain-following bank mesh grades rock /
 * sand / grass by height above the water, a PBR sand ring uses the credited
 * damp_beach_sand set, and the dam crest gets a concrete deck plus a timber
 * walkway / spillway gates. 8 instanced buoys (4 gold survey markers) and
 * 12 instanced herons wade the shore. Press E beside a buoy to start a
 * 3-minute survey: hold E for 3 s at each of the 4 gold buoys in order for
 * 120-250 dollars. Boats passing within 12 m of a buoy spray foam from one
 * pooled Points draw. All textures are the already-credited on-disk CC0 sets
 * (damp_beach_sand, large_sandstone_blocks_01, leafy_grass, concrete_pavement
 * - Poly Haven, see docs/CREDITS.md); a failed fetch hides only the textured
 * patches, every procedural mesh still stands. Skipped entirely beyond
 * 600 m. debug() -> { active, visible, buoys, wet } plus survey / centre data.
 */
import * as THREE from 'three';
import { mats } from '../render/Mats';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { Assets } from '../render/Assets';
import { globalUniforms } from '../render/Gfx';
import { onPaved } from './RoadBed';
import { baseHook, hook, nightGroundHook, wetHook, worldUVHook } from './Materials';
import { LAKE, DAM } from './RuralLayout';

const MAX_DIST = 600, FADE_NEAR = 150, FADE_FAR = 260;
const N_BUOYS = 8, N_SURVEY = 4, N_HERONS = 12, N_FOAM = 240;
const SURVEY_T = 180, HOLD_T = 3, PAY_MIN = 120, PAY_SPAN = 130;

function mulberry(seed: number) {
  let a = seed >>> 0;
  return () => { a |= 0; a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
function paint(g: THREE.BufferGeometry, color: number): THREE.BufferGeometry {
  const c = new THREE.Color(color), n = g.attributes.position.count, col = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { col[i * 3] = c.r; col[i * 3 + 1] = c.g; col[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  return g;
}
function box(w: number, h: number, d: number, x: number, y: number, z: number, color: number) {
  const g = new THREE.BoxGeometry(w, h, d); g.translate(x, y, z); return paint(g, color);
}
function tex(name: string, kind: string, srgb: boolean) { return Assets.texture(`assets/textures/${name}/${name}_${kind}_1k.jpg`, { srgb, aniso: 4 }); }

function heronGeometry(): THREE.BufferGeometry {
  const p: THREE.BufferGeometry[] = [];
  const add = (g: THREE.BufferGeometry, hex: number) => { const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); p.push(paint(n, hex)); };
  for (const s of [-1, 1]) { const l = new THREE.CylinderGeometry(0.03, 0.025, 0.85, 6); l.translate(s * 0.09, 0.43, 0); add(l, 0x8a8078); }
  const body = new THREE.SphereGeometry(0.3, 11, 8); body.scale(0.85, 1.05, 1.45); body.translate(0, 1.05, 0); add(body, 0xf4f4f0);
  const n1 = new THREE.CylinderGeometry(0.05, 0.07, 0.5, 7); n1.rotateX(-0.5); n1.translate(0, 1.35, 0.32); add(n1, 0xf4f4f0);
  const n2 = new THREE.CylinderGeometry(0.04, 0.05, 0.45, 7); n2.rotateX(0.55); n2.translate(0, 1.58, 0.5); add(n2, 0xf4f4f0);
  const head = new THREE.BoxGeometry(0.12, 0.12, 0.22); head.translate(0, 1.8, 0.58); add(head, 0xffffff);
  const beak = new THREE.ConeGeometry(0.045, 0.42, 7); beak.rotateX(Math.PI / 2); beak.translate(0, 1.79, 0.88); add(beak, 0xe8a820);
  for (const s of [-1, 1]) { const w = new THREE.BoxGeometry(0.06, 0.3, 0.6); w.translate(s * 0.24, 1.12, -0.05); add(w, 0xecece6); }
  return mergeGeometries(p, false)!;
}

export class ReservoirPbr implements System {
  private root = new THREE.Group();
  private hint = document.createElement('div');
  private cx = LAKE.x; private cz = LAKE.z; private rx = LAKE.rx; private rz = LAKE.rz; private level = LAKE.level;
  private buoys!: THREE.InstancedMesh;
  private herons!: THREE.InstancedMesh;
  private foam!: THREE.Points;
  private sand!: THREE.Mesh;
  private deck!: THREE.Mesh;
  private loaded = 0; private checked = false;
  private surveying = false; private surveyIdx = 0; private surveyLeft = 0; private holdT = 0; private surveyCoolUntil = 0;
  private visible = false; private sprayTimer = 0;
  private bx = new Float32Array(N_BUOYS); private bz = new Float32Array(N_BUOYS); private bphase = new Float32Array(N_BUOYS);
  private hx = new Float32Array(N_HERONS); private hz = new Float32Array(N_HERONS); private hyaw = new Float32Array(N_HERONS); private hphase = new Float32Array(N_HERONS); private hwait = new Float32Array(N_HERONS); private hhome = new Float32Array(N_HERONS * 2);
  private foamPos = new Float32Array(N_FOAM * 3); private foamLife = new Float32Array(N_FOAM); private foamVel = new Float32Array(N_FOAM * 3);
  private mat = new THREE.Matrix4(); private quat = new THREE.Quaternion(); private euler = new THREE.Euler(); private pos = new THREE.Vector3(); private scl = new THREE.Vector3(); private tmp = new THREE.Color();

  constructor(private game: Game) {
    (game as any).reservoir = this;
    this.root.name = 'reservoir-pbr'; game.gfx.scene.add(this.root);
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffe9b0;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    this.scanBasin();
    this.buildWater(); this.buildBanks(); this.buildSand(); this.buildDam(); this.buildBuoys(); this.buildHerons(); this.buildFoam();
    const files = ['damp_beach_sand_diff_1k.jpg', 'large_sandstone_blocks_01_diff_1k.jpg', 'leafy_grass_diff_1k.jpg', 'concrete_pavement_diff_1k.jpg'];
    let done = 0;
    for (const f of files) {
      const path = f.startsWith('damp') || f.startsWith('large') ? `assets/textures/tide/${f}` : `assets/textures/${f.split('_diff')[0]}/${f}`;
      fetch('/' + path).then((r) => { r.body?.cancel(); if (r.ok) this.loaded++; if (++done === files.length) this.checked = true; })
        .catch(() => { if (++done === files.length) this.checked = true; });
    }
  }

  debug() {
    return { active: this.surveying, visible: this.visible, buoys: N_BUOYS, wet: +globalUniforms.uWet.value.toFixed(2),
      herons: N_HERONS, surveyIdx: this.surveying ? this.surveyIdx : -1, loaded: this.checked ? this.loaded : -1,
      centre: { x: Math.round(this.cx), z: Math.round(this.cz) }, radii: { rx: Math.round(this.rx), rz: Math.round(this.rz) }, level: this.level };
  }

  private scanBasin() {
    let n = 0, minX = 1e9, maxX = -1e9, minZ = 1e9, maxZ = -1e9;
    try {
      for (let x = -300; x <= 900; x += 40) for (let z = -1500; z <= -600; z += 40) {
        const w = this.game.city.waterLevel(x, z);
        if (w !== null && Math.abs(w - LAKE.level) < 0.5) { n++; minX = Math.min(minX, x); maxX = Math.max(maxX, x); minZ = Math.min(minZ, z); maxZ = Math.max(maxZ, z); }
      }
    } catch { n = 0; }
    if (n >= 20) { this.cx = (minX + maxX) / 2; this.cz = (minZ + maxZ) / 2; this.rx = Math.max(80, (maxX - minX) / 2 + 20); this.rz = Math.max(60, (maxZ - minZ) / 2 + 20); }
  }
  private ground(x: number, z: number) { try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* flat */ } return this.level + 3; }

  private buildWater() {
    const shape = new THREE.Shape(), N = 72, damLocal = DAM.z - this.cz - 1.5;
    for (let i = 0; i <= N; i++) {
      const a = (i / N) * Math.PI * 2;
      const x = Math.cos(a) * this.rx * 1.12, z = Math.min(damLocal, Math.sin(a) * this.rz * 1.12);
      if (i === 0) shape.moveTo(x, -z); else shape.lineTo(x, -z);
    }
    const geo = new THREE.ShapeGeometry(shape, 1).rotateX(-Math.PI / 2);
    const mat = new THREE.ShaderMaterial({
      uniforms: { uTime: globalUniforms.uTime, uNight: globalUniforms.uNight, uWet: globalUniforms.uWet,
        uCentre: { value: new THREE.Vector3(this.cx, this.level + 0.07, this.cz) }, uRadii: { value: new THREE.Vector2(this.rx * 1.12, this.rz * 1.12) } },
      transparent: true, depthWrite: false,
      vertexShader: 'varying vec3 vW; void main(){ vec4 w = modelMatrix * vec4(position, 1.0); vW = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }',
      fragmentShader: `uniform float uTime, uNight, uWet; uniform vec3 uCentre; uniform vec2 uRadii; varying vec3 vW;
        void main(){
          vec2 e = (vW.xz - uCentre.xz) / uRadii; float r = length(e);
          float flow = sin(vW.x * 0.35 + uTime * 1.3) * 0.5 + sin(vW.z * 0.5 - uTime * 1.7) * 0.5;
          float rip = 0.5 + 0.5 * sin(vW.x * 2.1 + vW.z * 1.3 + uTime * 2.4 + flow);
          vec3 deep = mix(vec3(0.05, 0.22, 0.28), vec3(0.02, 0.08, 0.12), uNight);
          vec3 lite = mix(vec3(0.16, 0.42, 0.48), vec3(0.05, 0.14, 0.18), uNight);
          vec3 col = mix(deep, lite, rip * 0.6 + 0.2);
          float foam = smoothstep(0.82, 1.0, r) * (0.55 + 0.45 * sin(uTime * 2.0 + vW.x * 0.8 + vW.z * 0.6));
          col += vec3(0.9, 0.95, 0.95) * foam * (0.25 + 0.55 * uWet);
          float dist = length(cameraPosition - vW);
          float a = smoothstep(${FADE_FAR.toFixed(1)}, ${FADE_NEAR.toFixed(1)}, dist) * 0.92;
          if (r > 1.02 || a < 0.02) discard;
          gl_FragColor = vec4(col, a);
        }`,
    });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.position.set(this.cx, this.level + 0.07, this.cz); mesh.name = 'reservoir-water-pbr'; mesh.renderOrder = 2; mesh.frustumCulled = false;
    this.root.add(mesh);
  }

  private buildBanks() {
    const step = 5, x0 = this.cx - this.rx - 70, x1 = this.cx + this.rx + 70, z0 = this.cz - this.rz - 70, z1 = Math.min(this.cz + this.rz + 70, DAM.z + 40);
    const nx = Math.ceil((x1 - x0) / step), nz = Math.ceil((z1 - z0) / step);
    const posArr = new Float32Array((nx + 1) * (nz + 1) * 3), colArr = new Float32Array((nx + 1) * (nz + 1) * 3);
    const idx: number[] = [], rng = mulberry(289);
    const c = new THREE.Color();
    for (let j = 0; j <= nz; j++) for (let i = 0; i <= nx; i++) {
      const x = x0 + i * step, z = z0 + j * step, h = this.ground(x, z), k = (j * (nx + 1) + i) * 3;
      posArr[k] = x; posArr[k + 1] = onPaved(x, z, 7.5) ? h - 0.8 : h + 0.12; // dips under the ground along the road: it once buried the asphalt posArr[k + 2] = z;
      const d = h - this.level;
      if (d < 0.7) c.setHex(0x6b5f50); else if (d < 2.2) c.setHex(0xa8906a); else if (d < 5.5) c.setHex(0x5d7a3a);
      else if (rng() < 0.35) c.setHex(0x7a7568); else c.setHex(0x547035);
      colArr[k] = c.r; colArr[k + 1] = c.g; colArr[k + 2] = c.b;
    }
    for (let j = 0; j < nz; j++) for (let i = 0; i < nx; i++) {
      const a = j * (nx + 1) + i, b = a + 1, cc = a + nx + 1, d = cc + 1;
      idx.push(a, cc, b, b, cc, d);
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(posArr, 3));
    geo.setAttribute('color', new THREE.BufferAttribute(colArr, 3));
    geo.setIndex(idx); geo.computeVertexNormals();
    const mat = hook(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 1, metalness: 0 }), 'reservoir-bank-v2', baseHook, wetHook(1.2), nightGroundHook(0.55, 0.65));
    const mesh = new THREE.Mesh(geo, mat);
    mesh.name = 'reservoir-banks'; mesh.receiveShadow = true; mesh.frustumCulled = false;
    this.root.add(mesh);
  }

  private buildSand() {
    const parts: THREE.BufferGeometry[] = [], rng = mulberry(2892);
    for (let i = 0; i < 48; i++) {
      const a = (i / 48) * Math.PI * 2, rIn = 1.0, rOut = 1.13;
      const x1 = this.cx + Math.cos(a) * this.rx * rIn, z1 = this.cz + Math.sin(a) * this.rz * rIn;
      const x2 = this.cx + Math.cos(a + 0.22) * this.rx * rIn, z2 = this.cz + Math.sin(a + 0.22) * this.rz * rIn;
      const x3 = this.cx + Math.cos(a + 0.22) * this.rx * rOut, z3 = this.cz + Math.sin(a + 0.22) * this.rz * rOut;
      const x4 = this.cx + Math.cos(a) * this.rx * rOut, z4 = this.cz + Math.sin(a) * this.rz * rOut;
      if (z3 > DAM.z - 4 || z4 > DAM.z - 4) continue;
      const g = new THREE.BufferGeometry();
      const vs = [[x1, z1], [x2, z2], [x3, z3], [x4, z4]];
      const pa = new Float32Array(4 * 3), uv = new Float32Array(4 * 2);
      vs.forEach((v, k) => { pa[k * 3] = v[0]; pa[k * 3 + 1] = this.ground(v[0], v[1]) + 0.16; pa[k * 3 + 2] = v[1]; uv[k * 2] = v[0] / 6; uv[k * 2 + 1] = v[1] / 6; });
      g.setAttribute('position', new THREE.BufferAttribute(pa, 3)); g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
      g.setIndex([0, 1, 2, 0, 2, 3]); g.computeVertexNormals();
      void rng; parts.push(g);
    }
    if (!parts.length) return;
    const mat = hook(new THREE.MeshStandardMaterial({ map: Assets.texture('assets/textures/tide/damp_beach_sand_diff_1k.jpg', { srgb: true, aniso: 4 }), normalMap: Assets.texture('assets/textures/tide/damp_beach_sand_nor_gl_1k.jpg', { srgb: false, aniso: 4 }), roughnessMap: Assets.texture('assets/textures/tide/damp_beach_sand_rough_1k.jpg', { srgb: false, aniso: 4 }), roughness: 1 }), 'reservoir-sand-v1', baseHook, wetHook(1.4));
    this.sand = new THREE.Mesh(mergeGeometries(parts)!, mat);
    this.sand.name = 'reservoir-sand'; this.sand.receiveShadow = true; this.sand.frustumCulled = false; this.sand.renderOrder = 1;
    this.root.add(this.sand);
  }

  private buildDam() {
    const damZ = DAM.z, crest = this.level + 4, L = DAM.w + 16, deck = new THREE.PlaneGeometry(L, 11); deck.rotateX(-Math.PI / 2);
    const mat = hook(new THREE.MeshStandardMaterial({ map: tex('concrete_pavement', 'diff', true), normalMap: tex('concrete_pavement', 'nor_gl', false), roughnessMap: tex('concrete_pavement', 'rough', false), roughness: 0.95, transparent: true }), 'reservoir-dam-deck-v1', baseHook, worldUVHook(1 / 4), wetHook(1.1));
    this.deck = new THREE.Mesh(deck, mat);
    this.deck.position.set(DAM.x, crest + 0.06, damZ); this.deck.name = 'reservoir-dam-deck'; this.deck.receiveShadow = true; this.deck.frustumCulled = false;
    this.root.add(this.deck);
    const parts: THREE.BufferGeometry[] = [];
    for (let x = -L / 2 + 2; x <= L / 2 - 2; x += 3.9) {
      parts.push(box(3.8, 0.14, 1.15, DAM.x + x, crest + 0.12, damZ, 0x8a6a44));
      for (const s of [-1, 1]) parts.push(box(0.13, 0.95, 0.13, DAM.x + x - 1.9, crest + 0.55, damZ + s * 0.55, 0x6a5230));
    }
    for (let x = -L / 2 + 2; x <= L / 2 - 2; x += 3.9) for (const s of [-1, 1]) parts.push(box(0.09, 0.09, 1.2, DAM.x + x - 1.9, crest + 1.0, damZ + s * 0.55, 0x5a4630));
    for (let k = -2; k <= 2; k++) parts.push(box(1.5, 5.2, 0.35, DAM.x + k * 3.2, crest + 2.6, damZ + 2.2, 0x7a5a36));
    parts.push(box(15, 0.5, 0.5, DAM.x, crest + 5.2, damZ + 2.2, 0x4a3a28));
    for (const s of [-1, 1]) parts.push(box(0.9, 1.1, 0.9, DAM.x + s * (L / 2 - 1), crest + 0.55, damZ, 0x8a3a2a));
    const timber = new THREE.Mesh(mergeGeometries(parts)!, mats.std({ vertexColors: true, roughness: 0.85, metalness: 0.05 }));
    timber.name = 'reservoir-dam-timber'; timber.castShadow = true; timber.frustumCulled = false;
    this.root.add(timber);
  }

  private buildBuoys() {
    const hull = new THREE.CylinderGeometry(0.55, 0.8, 1.0, 10); hull.translate(0, 0.5, 0);
    const top = new THREE.ConeGeometry(0.5, 0.9, 10); top.translate(0, 1.45, 0);
    const stem = new THREE.CylinderGeometry(0.08, 0.08, 0.7, 6); stem.translate(0, 1.15, 0);
    const geo = mergeGeometries([paint(hull, 0xffffff), paint(top, 0xffffff), paint(stem, 0xffffff)])!;
    this.buoys = new THREE.InstancedMesh(geo, mats.std({ vertexColors: true, roughness: 0.55, metalness: 0.2 }), N_BUOYS);
    this.buoys.name = 'reservoir-buoys'; this.buoys.instanceMatrix.setUsage(THREE.DynamicDrawUsage); this.buoys.frustumCulled = false;
    for (let i = 0; i < N_BUOYS; i++) {
      const a = (i / N_BUOYS) * Math.PI * 2 + 0.3;
      this.bx[i] = this.cx + Math.cos(a) * this.rx * 0.88; this.bz[i] = this.cz + Math.sin(a) * this.rz * 0.88;
      this.bphase[i] = a * 3;
      this.tmp.setHex(i < N_SURVEY ? 0xffc93a : 0xd83a2e); this.buoys.setColorAt(i, this.tmp);
    }
    if (this.buoys.instanceColor) this.buoys.instanceColor.needsUpdate = true;
    this.root.add(this.buoys);
  }

  private buildHerons() {
    this.herons = new THREE.InstancedMesh(heronGeometry(), mats.std({ vertexColors: true, roughness: 0.9 }), N_HERONS);
    this.herons.name = 'reservoir-herons'; this.herons.instanceMatrix.setUsage(THREE.DynamicDrawUsage); this.herons.frustumCulled = false;
    const rng = mulberry(28912);
    for (let i = 0; i < N_HERONS; i++) {
      const a = (i / N_HERONS) * Math.PI * 2 + rng() * 0.3;
      let placed = false;
      for (let f = 1.02; f < 1.35 && !placed; f += 0.06) {
        const x = this.cx + Math.cos(a) * this.rx * f, z = this.cz + Math.sin(a) * this.rz * f;
        if (z < DAM.z - 3 && this.ground(x, z) > this.level + 0.15 && this.ground(x, z) < this.level + 1.8) {
          this.hx[i] = x; this.hz[i] = z; this.hhome[i * 2] = x; this.hhome[i * 2 + 1] = z; placed = true;
        }
      }
      if (!placed) { this.hx[i] = this.cx + Math.cos(a) * this.rx * 1.08; this.hz[i] = Math.min(DAM.z - 6, this.cz + Math.sin(a) * this.rz * 1.08); this.hhome[i * 2] = this.hx[i]; this.hhome[i * 2 + 1] = this.hz[i]; }
      this.hyaw[i] = rng() * Math.PI * 2; this.hphase[i] = rng() * Math.PI * 2; this.hwait[i] = rng() * 4;
    }
    this.root.add(this.herons);
  }

  private buildFoam() {
    for (let i = 0; i < N_FOAM; i++) this.foamPos[i * 3 + 1] = -10;
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(this.foamPos, 3));
    this.foam = new THREE.Points(geo, new THREE.PointsMaterial({ color: 0xeaf6ff, size: 1.1, transparent: true, opacity: 0.75, depthWrite: false, sizeAttenuation: true }));
    this.foam.name = 'reservoir-foam'; this.foam.frustumCulled = false; this.foam.renderOrder = 3;
    this.root.add(this.foam);
  }

  private place(i: number, mesh: THREE.InstancedMesh, x: number, y: number, z: number, yaw: number, pitch: number, roll: number, s: number) {
    this.euler.set(pitch, yaw, roll, 'YXZ'); this.quat.setFromEuler(this.euler);
    this.pos.set(x, y, z); this.scl.set(s, s, s); this.mat.compose(this.pos, this.quat, this.scl); mesh.setMatrixAt(i, this.mat);
  }
  private setHint(text: string) { if (this.hint.textContent !== text) this.hint.textContent = text; this.hint.style.opacity = text ? '1' : '0'; }

  update(dt: number) {
    if (dt <= 0) return;
    const p = this.game.player.position;
    this.visible = Math.hypot(p.x - this.cx, p.z - this.cz) < MAX_DIST;
    this.root.visible = this.visible;
    if (this.sand) this.sand.visible = this.loaded > 0 || !this.checked;
    if (this.deck) this.deck.visible = this.loaded > 0 || !this.checked;
    if (!this.visible) { this.setHint(''); this.surveying = false; this.holdT = 0; return; }
    const t = this.game.time;
    for (let i = 0; i < N_BUOYS; i++) this.place(i, this.buoys, this.bx[i], this.level + 0.06 + Math.sin(t * 1.4 + this.bphase[i]) * 0.12, this.bz[i], this.bphase[i], Math.sin(t + this.bphase[i]) * 0.06, Math.sin(t * 0.8 + this.bphase[i]) * 0.08, 1);
    this.buoys.instanceMatrix.needsUpdate = true;
    for (let i = 0; i < N_HERONS; i++) {
      this.hwait[i] -= dt;
      const hx0 = this.hhome[i * 2], hz0 = this.hhome[i * 2 + 1];
      const targetYaw = Math.atan2(this.hx[i] - hx0, this.hz[i] - hz0);
      if (this.hwait[i] <= 0) {
        const a = Math.random() * Math.PI * 2, r = 3 + Math.random() * 7;
        this.hx[i] = hx0 + Math.cos(a) * r; this.hz[i] = hz0 + Math.sin(a) * r;
        this.hwait[i] = 3 + Math.random() * 6;
      }
      let dy = targetYaw - this.hyaw[i]; dy = Math.atan2(Math.sin(dy), Math.cos(dy));
      this.hyaw[i] += dy * Math.min(1, 2 * dt);
      const dip = Math.sin(t * 0.7 + this.hphase[i]) > 0.92 ? -0.45 : 0;
      this.place(i, this.herons, this.hx[i], this.ground(this.hx[i], this.hz[i]), this.hz[i], this.hyaw[i], dip, Math.sin(t * 0.9 + this.hphase[i]) * 0.03, 1);
    }
    this.herons.instanceMatrix.needsUpdate = true;
    this.updateFoam(dt);
    this.updateSurvey(dt, t);
  }

  private updateFoam(dt: number) {
    this.sprayTimer -= dt;
    const boats: any[] = (this.game as any).boats?.boats ?? [];
    if (this.sprayTimer <= 0) {
      this.sprayTimer = 0.08;
      for (const b of boats) {
        if (!b || b.wreck || Math.abs(b.speed ?? 0) < 3) continue;
        for (let i = 0; i < N_BUOYS; i++) if (Math.hypot(b.position.x - this.bx[i], b.position.z - this.bz[i]) < 12) { this.spawnFoam(b.position.x, this.level + 0.3, b.position.z); break; }
      }
    }
    let any = false;
    for (let i = 0; i < N_FOAM; i++) {
      if (this.foamLife[i] <= 0) continue;
      any = true; this.foamLife[i] -= dt;
      this.foamPos[i * 3] += this.foamVel[i * 3] * dt;
      this.foamPos[i * 3 + 1] += this.foamVel[i * 3 + 1] * dt;
      this.foamPos[i * 3 + 2] += this.foamVel[i * 3 + 2] * dt;
      this.foamVel[i * 3 + 1] -= 3 * dt;
      if (this.foamLife[i] <= 0) this.foamPos[i * 3 + 1] = -10;
    }
    if (any) (this.foam.geometry.attributes.position as THREE.BufferAttribute).needsUpdate = true;
    this.foam.visible = any;
  }
  private spawnFoam(x: number, y: number, z: number) {
    for (let i = 0; i < N_FOAM; i++) if (this.foamLife[i] <= 0) {
      this.foamLife[i] = 0.7 + Math.random() * 0.6;
      this.foamPos[i * 3] = x + (Math.random() - 0.5) * 2; this.foamPos[i * 3 + 1] = y; this.foamPos[i * 3 + 2] = z + (Math.random() - 0.5) * 2;
      this.foamVel[i * 3] = (Math.random() - 0.5) * 2.4; this.foamVel[i * 3 + 1] = 1.2 + Math.random() * 1.6; this.foamVel[i * 3 + 2] = (Math.random() - 0.5) * 2.4;
      return;
    }
  }

  private updateSurvey(dt: number, t: number) {
    const p = this.game.player.position;
    if (!this.surveying) {
      if (t < this.surveyCoolUntil) { this.setHint(''); return; }
      let near = -1;
      for (let i = 0; i < N_BUOYS; i++) if (Math.hypot(p.x - this.bx[i], p.z - this.bz[i]) < 7) { near = i; break; }
      if (near < 0) { this.setHint(''); return; }
      this.setHint('E - Start reservoir survey (4 gold buoys, 3 minutes)');
      if (this.game.input.pressed('KeyE')) {
        this.surveying = true; this.surveyIdx = 0; this.surveyLeft = SURVEY_T; this.holdT = 0;
        this.game.bus.emit('toast', { big: 'RESERVOIR SURVEY', small: 'Hold E for 3 s at each gold buoy, in order' });
      }
      return;
    }
    this.surveyLeft -= dt;
    if (this.surveyLeft <= 0) { this.surveying = false; this.surveyCoolUntil = t + 60; this.setHint(''); this.game.bus.emit('toast', { big: 'SURVEY TIMED OUT', small: 'The buoys drift back - try again in a minute' }); return; }
    const tx = this.bx[this.surveyIdx], tz = this.bz[this.surveyIdx];
    this.game.frameBlips.push({ x: tx, z: tz, color: '#ffc93a', size: 2 });
    const near = Math.hypot(p.x - tx, p.z - tz) < 7;
    if (near && this.game.input.down('KeyE')) {
      this.holdT += dt;
      this.setHint(`SURVEY ${this.surveyIdx + 1}/${N_SURVEY} - holding ${Math.min(HOLD_T, this.holdT).toFixed(1)} / ${HOLD_T} s - ${Math.ceil(this.surveyLeft)} s left`);
      if (this.holdT >= HOLD_T) {
        this.holdT = 0; this.surveyIdx++;
        if (this.surveyIdx >= N_SURVEY) {
          const pay = PAY_MIN + Math.floor(Math.random() * PAY_SPAN);
          this.surveying = false; this.surveyCoolUntil = t + 120;
          this.game.bus.emit('cash', { amount: pay, reason: 'reservoir buoy survey' });
          this.game.bus.emit('toast', { big: 'SURVEY COMPLETE!', small: `All 4 buoys sounded - +${pay} dollars` });
          this.setHint('');
        } else this.game.bus.emit('toast', { big: `BUOY ${this.surveyIdx} SOUNDED`, small: `Next gold buoy ${this.surveyIdx + 1} of ${N_SURVEY}` });
      }
    } else {
      this.holdT = Math.max(0, this.holdT - dt * 2);
      this.setHint(`SURVEY ${this.surveyIdx + 1}/${N_SURVEY} - go to the gold buoy and hold E - ${Math.ceil(this.surveyLeft)} s left`);
    }
  }
}

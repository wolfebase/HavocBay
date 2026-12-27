/**
 * S324 - Vegetation PBR. Re-skins the ONE shared material path built by
 * Vegetation.buildVegetation (tree trunks, crowns, palms, cypress, hedges) in
 * place: procedural canvas albedo / roughness / bump maps (bark streaks, leaf
 * speckle, hedge weave), applied once in the constructor, before the first
 * render compiles any shader, so there is no recompile storm and no extra
 * draw call. Per-instance tints, wind sway hooks, uNight darkening and the LOD
 * tiers are all left exactly as they are. A 1 Hz director only retunes
 * roughness / wet darkening from globalUniforms.uWet. Procedural only: no
 * downloads, so a failed fetch can never break the canopy.
 *
 * Six marked planting holes support a 5-minute park-planter shift: press E
 * beside a hole to start, then hold E for 2 s at each hole in order (a wrong
 * hole resets the run); finishing plants a sapling in every hole. Press E
 * beside a planted sapling for a 5 dollar watering can (+10 HP, 30 s cooldown).
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { globalUniforms } from '../render/Gfx';
import type { Game, System } from '../core/Game';
import { inst, type InstBatch } from '../render/SharedInst';
import { mats } from '../render/Mats';

const SHIFT_SECONDS = 300;
const HOLD_SECONDS = 2;
const WATER_COST = 5;
const WATER_HEAL = 10;
const WATER_CD = 30;

const HOLES: { x: number; z: number }[] = [
  { x: -32, z: 32 }, { x: -50, z: 48 }, { x: -32, z: 56 },
  { x: -56, z: 32 }, { x: 32, z: 32 }, { x: 48, z: 48 },
];

const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _e = new THREE.Euler();
const _p = new THREE.Vector3();
const _s = new THREE.Vector3(1, 1, 1);
const _c = new THREE.Color();

function mulberry(seed: number) {
  let a = seed >>> 0;
  return () => { a |= 0; a = (a + 0x6d2b79f5) | 0; let t = a + Math.imul(a ^ (a >>> 15), 1 | a); t = t + Math.imul(t ^ (t >>> 7), 61 | t) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

/** One 256px canvas texture, painted once. Greyscale variant feeds bump/roughness. */
function canvasTex(seed: number, grey: boolean, paint: (g: CanvasRenderingContext2D, r: () => number) => void): THREE.CanvasTexture {
  const cv = document.createElement('canvas');
  cv.width = cv.height = 256;
  const g = cv.getContext('2d')!;
  if (grey) { g.fillStyle = '#808080'; g.fillRect(0, 0, 256, 256); }
  else { g.fillStyle = '#ffffff'; g.fillRect(0, 0, 256, 256); }
  paint(g, mulberry(seed));
  const t = new THREE.CanvasTexture(cv);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.colorSpace = grey ? THREE.NoColorSpace : THREE.SRGBColorSpace;
  t.anisotropy = 4;
  return t;
}

function barkTex(grey: boolean): THREE.CanvasTexture {
  return canvasTex(3241, grey, (g, r) => {
    if (!grey) { g.fillStyle = '#8a6a4c'; g.fillRect(0, 0, 256, 256); }
    for (let i = 0; i < 46; i++) {
      const x = r() * 256, w = 2 + r() * 7;
      g.fillStyle = grey ? `rgba(${40 + r() * 60 | 0},${40 + r() * 60 | 0},${40 + r() * 60 | 0},0.55)` : `rgba(${52 + r() * 40 | 0},${36 + r() * 30 | 0},${20 + r() * 18 | 0},0.55)`;
      g.fillRect(x, 0, w, 256);
      g.fillStyle = grey ? 'rgba(200,200,200,0.35)' : 'rgba(196,164,122,0.35)';
      g.fillRect(x + w, 0, 1.5, 256);
    }
    for (let i = 0; i < 260; i++) { // lichen speckle
      g.fillStyle = grey ? 'rgba(170,170,170,0.25)' : `rgba(${90 + r() * 60 | 0},${110 + r() * 50 | 0},${50 + r() * 30 | 0},0.3)`;
      g.fillRect(r() * 256, r() * 256, 2 + r() * 4, 2 + r() * 4);
    }
  });
}

function canopyTex(grey: boolean): THREE.CanvasTexture {
  return canvasTex(3242, grey, (g, r) => {
    if (!grey) { g.fillStyle = '#ffffff'; g.fillRect(0, 0, 256, 256); }
    for (let i = 0; i < 900; i++) { // leaf blobs: bright tops, dark undersides
      const x = r() * 256, y = r() * 256, rad = 3 + r() * 9;
      const v = 0.45 + r() * 0.55;
      g.fillStyle = grey ? `rgba(${v * 255 | 0},${v * 255 | 0},${v * 255 | 0},0.5)` : `rgba(${(v * 255) | 0},${(v * 255 * 1.06) | 0},${(v * 180) | 0},0.5)`;
      g.beginPath(); g.ellipse(x, y, rad, rad * (0.5 + r() * 0.6), r() * Math.PI, 0, Math.PI * 2); g.fill();
    }
  });
}

function hedgeTex(grey: boolean): THREE.CanvasTexture {
  return canvasTex(3243, grey, (g, r) => {
    if (!grey) { g.fillStyle = '#ffffff'; g.fillRect(0, 0, 256, 256); }
    for (let y = 0; y < 256; y += 8) for (let x = 0; x < 256; x += 8) { // woven rows
      const v = 0.4 + r() * 0.55;
      g.fillStyle = grey ? `rgba(${v * 255 | 0},${v * 255 | 0},${v * 255 | 0},0.55)` : `rgba(${(v * 255) | 0},${(v * 255 * 1.05) | 0},${(v * 170) | 0},0.55)`;
      g.fillRect(x + (y % 16 ? 0 : 4), y, 7, 7);
    }
  });
}

function paint(geo: THREE.BufferGeometry, color: number): THREE.BufferGeometry {
  _c.set(color);
  const n = geo.attributes.position.count;
  const col = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { col[i * 3] = _c.r; col[i * 3 + 1] = _c.g; col[i * 3 + 2] = _c.b; }
  geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
  return geo;
}
function colBox(w: number, h: number, d: number, x: number, y: number, z: number, color: number): THREE.BufferGeometry {
  return paint(new THREE.BoxGeometry(w, h, d), color).translate(x, y, z);
}
function colCyl(rt: number, rb: number, h: number, x: number, y: number, z: number, color: number, seg = 10): THREE.BufferGeometry {
  const g = paint(new THREE.CylinderGeometry(rt, rb, h, seg), color);
  g.translate(x, y, z);
  return g;
}

interface Skin { mat: THREE.MeshStandardMaterial; kind: 'bark' | 'leaf' | 'hedge'; baseRough: number; baseColor: THREE.Color; }

export class VegetationPbr implements System {
  position = new THREE.Vector3(HOLES[0].x, 1, HOLES[0].z);
  private root = new THREE.Group();
  private holes!: THREE.InstancedMesh;
  private rings!: InstBatch;
  private saplings!: THREE.InstancedMesh;
  private splashGeo!: THREE.BufferGeometry;
  private splashPos!: Float32Array;
  private splashVel = new Float32Array(0);
  private splashLife = new Float32Array(0);
  private splash!: THREE.Points;
  private skins: Skin[] = [];
  private tickAcc = 0;
  private visible = false;
  private shiftActive = false;
  private shiftIdx = 0;
  private holdT = 0;
  private holdHole = -1;
  private timeLeft = 0;
  private planted: boolean[] = HOLES.map(() => false);
  private plantedCount = 0;
  private waterCd = 0;
  private hint = document.createElement('div');

  constructor(private game: Game) {
    (game as any).vegetationPbr = this;
    this.root.name = 'vegetation-pbr';
    this.root.visible = false;
    game.gfx.scene.add(this.root);
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#d8ffb0;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    this.skinMaterials();
    this.buildHoles();
    this.buildRings();
    this.buildSaplings();
    this.buildSplash();
    this.refreshSaplings();
  }

  debug() {
    return {
      active: this.shiftActive,
      visible: this.visible,
      skinned: this.skins.length,
      planted: this.plantedCount,
      shift: this.shiftActive ? this.shiftIdx : -1,
      wet: +globalUniforms.uWet.value.toFixed(2),
      hour: this.game.gfx.timeOfDay,
    };
  }

  /** One pre-compile pass over the shared vegetation materials (see header). */
  private skinMaterials() {
    const bark = barkTex(false), barkR = barkTex(true);
    const leaf = canopyTex(false), leafR = canopyTex(true);
    const hedge = hedgeTex(false), hedgeR = hedgeTex(true);
    const seen = new Set<THREE.Material>();
    const apply = (m: THREE.Material | THREE.Material[], kind: Skin['kind']) => {
      if (Array.isArray(m) || seen.has(m) || !(m as THREE.MeshStandardMaterial).isMeshStandardMaterial) return;
      seen.add(m);
      const mat = m as THREE.MeshStandardMaterial;
      const map = kind === 'bark' ? bark : kind === 'hedge' ? hedge : leaf;
      const rough = kind === 'bark' ? barkR : kind === 'hedge' ? hedgeR : leafR;
      if (kind === 'leaf' && mat.map) return; // palm fronds keep their alpha leaf texture
      mat.map = map;
      mat.roughnessMap = rough;
      mat.bumpMap = rough;
      mat.bumpScale = kind === 'bark' ? 0.6 : 0.25;
      mat.roughness = kind === 'bark' ? 0.95 : 0.9;
      if (kind === 'bark') mat.envMapIntensity = 0.7;
      this.skins.push({ mat, kind, baseRough: mat.roughness, baseColor: mat.color.clone() });
    };
    this.game.gfx.scene.traverse((o) => {
      const mesh = o as THREE.InstancedMesh;
      if (!mesh.isInstancedMesh || typeof mesh.name !== 'string') return;
      const nm = mesh.name.replace(/^isle-/, '');
      // mats.own: a shared material (src/render/Mats.ts) gets a private copy first, so the re-skin cannot leak into other features
      if (/(tree-trunks|palm-trunks)/.test(nm)) apply(mats.own(mesh, 'vegetation-pbr'), 'bark');
      else if (/hedges/.test(nm)) apply(mats.own(mesh, 'vegetation-pbr'), 'hedge');
      else if (/(tree-crowns|palm-fronds|cypress)/.test(nm)) apply(mats.own(mesh, 'vegetation-pbr'), 'leaf');
    });
  }

  private groundY(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* flat fallback */ }
    return 0.18;
  }

  private buildHoles() {
    const parts = [
      colCyl(0.85, 0.95, 0.18, 0, 0.09, 0, 0x4a3826, 12), // dark soil pit
      colCyl(1.05, 1.15, 0.1, 0, 0.05, 0, 0x6b5638, 12), // churned rim
      colCyl(0.05, 0.05, 1.1, 0.7, 0.55, -0.4, 0x7a5a34, 6), // stake
      colBox(0.5, 0.28, 0.04, 0.7, 1.18, -0.4, 0xffe9a0), // tag board
      colCyl(0.04, 0.04, 1.6, -0.7, 0.8, 0.3, 0x8a8f96, 6), // watering can pipe
      colCyl(0.16, 0.16, 0.22, -0.7, 0.11, 0.3, 0x2f7fdb, 10),
    ];
    const geo = mergeGeometries(parts)!;
    parts.forEach((g) => g.dispose());
    this.holes = new THREE.InstancedMesh(geo, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.9 }), HOLES.length);
    this.holes.name = 'vegetation-pbr-holes';
    this.holes.castShadow = true;
    this.holes.receiveShadow = true;
    this.holes.frustumCulled = false;
    HOLES.forEach((h, i) => {
      _p.set(h.x, this.groundY(h.x, h.z), h.z);
      _e.set(0, i * 1.1, 0);
      _q.setFromEuler(_e);
      _m.compose(_p, _q, _s);
      this.holes.setMatrixAt(i, _m);
    });
    this.holes.instanceMatrix.needsUpdate = true;
    this.root.add(this.holes);
  }

  private buildRings() {
    // shared ring markers (one draw for every ring in the city)
    this.rings = inst.batch('ring', HOLES.length, { owner: this.root, base: new THREE.Matrix4().makeScale(1.45, 1.45, 1.45), color: 0x9be85a });
    this.rings.name = 'vegetation-pbr-rings';
    this.rings.frustumCulled = false;
    this.rings.renderOrder = 2;
    HOLES.forEach((h, i) => {
      _p.set(h.x, this.groundY(h.x, h.z) + 0.06, h.z);
      _q.identity();
      _m.compose(_p, _q, _s);
      this.rings.setMatrixAt(i, _m);
    });
    this.rings.instanceMatrix.needsUpdate = true;
  }

  private buildSaplings() {
    const trunk = colCyl(0.05, 0.08, 0.9, 0, 0.45, 0, 0x6b4a2e, 6).toNonIndexed(); // indexed cyl + non-indexed icosahedra: mergeGeometries needs uniform indexing
    const geo = mergeGeometries([
      trunk,
      paint(new THREE.IcosahedronGeometry(0.55, 1), 0x4f8a3a).toNonIndexed().translate(0, 1.25, 0),
      paint(new THREE.IcosahedronGeometry(0.36, 1), 0x6fae4e).toNonIndexed().translate(0.3, 1.55, 0.15),
    ])!;
    this.saplings = new THREE.InstancedMesh(geo, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.9 }), HOLES.length);
    this.saplings.name = 'vegetation-pbr-saplings';
    this.saplings.castShadow = true;
    this.saplings.frustumCulled = false;
    this.root.add(this.saplings);
  }

  private refreshSaplings() {
    HOLES.forEach((h, i) => {
      _p.set(h.x, this.groundY(h.x, h.z), h.z);
      _q.identity();
      _s.setScalar(this.planted[i] ? 1 : 0.001);
      _m.compose(_p, _q, _s);
      this.saplings.setMatrixAt(i, _m);
    });
    _s.setScalar(1);
    this.saplings.instanceMatrix.needsUpdate = true;
  }

  private buildSplash() {
    const N = 120;
    this.splashPos = new Float32Array(N * 3);
    this.splashVel = new Float32Array(N * 3);
    this.splashLife = new Float32Array(N);
    for (let i = 0; i < N; i++) { this.splashLife[i] = -1; this.splashPos[i * 3 + 1] = -10; }
    this.splashGeo = new THREE.BufferGeometry();
    this.splashGeo.setAttribute('position', new THREE.BufferAttribute(this.splashPos, 3));
    this.splash = new THREE.Points(this.splashGeo, new THREE.PointsMaterial({ color: 0xaee8ff, size: 0.22, transparent: true, opacity: 0.9, depthWrite: false }));
    this.splash.name = 'vegetation-pbr-splash';
    this.splash.frustumCulled = false;
    this.root.add(this.splash);
  }

  private burstSplash(x: number, y: number, z: number) {
    let spawned = 0;
    for (let i = 0; i < this.splashLife.length && spawned < 36; i++) {
      if (this.splashLife[i] >= 0) continue;
      this.splashLife[i] = 0.7 + Math.random() * 0.4;
      this.splashPos[i * 3] = x + (Math.random() - 0.5) * 1.4;
      this.splashPos[i * 3 + 1] = y + 0.2;
      this.splashPos[i * 3 + 2] = z + (Math.random() - 0.5) * 1.4;
      this.splashVel[i * 3] = (Math.random() - 0.5) * 1.8;
      this.splashVel[i * 3 + 1] = 1.6 + Math.random() * 2.4;
      this.splashVel[i * 3 + 2] = (Math.random() - 0.5) * 1.8;
      spawned++;
    }
  }

  private nearestHole(px: number, pz: number): number {
    let best = -1, bestD = 3.2;
    for (let i = 0; i < HOLES.length; i++) {
      const d = Math.hypot(px - HOLES[i].x, pz - HOLES[i].z);
      if (d < bestD) { bestD = d; best = i; }
    }
    return best;
  }

  private endShift(ok: boolean, pay = 0) {
    if (this.shiftActive && ok) {
      for (let i = 0; i < this.planted.length; i++) if (!this.planted[i]) { this.planted[i] = true; this.plantedCount++; }
      this.refreshSaplings();
      this.game.bus.emit('cash', { amount: pay, reason: 'park-planter shift' });
      this.game.bus.emit('toast', { big: 'GROVE PLANTED!', small: `All 6 saplings in the ground - +${pay} dollars` });
    } else if (this.shiftActive) {
      this.game.bus.emit('toast', { big: 'SHIFT ENDED', small: this.timeLeft <= 0 ? 'Time ran out - the holes stay empty' : 'Planter run reset' });
    }
    this.shiftActive = false;
    this.shiftIdx = 0;
    this.holdT = 0;
    this.holdHole = -1;
    this.timeLeft = 0;
  }

  private director() {
    const wet = globalUniforms.uWet.value;
    for (const sk of this.skins) {
      if (sk.kind === 'bark') {
        sk.mat.roughness = sk.baseRough - wet * 0.18;
        sk.mat.color.copy(sk.baseColor).multiplyScalar(1 - wet * 0.22);
      } else {
        sk.mat.roughness = sk.baseRough - wet * 0.08;
      }
    }
  }

  update(dt: number) {
    if (dt <= 0) return;
    const p = this.game.player.position;
    let nearest = Infinity;
    for (const h of HOLES) nearest = Math.min(nearest, Math.hypot(p.x - h.x, p.z - h.z));
    this.visible = nearest < 600;
    this.root.visible = this.visible;
    if (!this.visible) { this.hint.style.opacity = '0'; this.tickAcc = 0; return; }
    this.tickAcc += dt;
    if (this.tickAcc >= 1) { this.tickAcc = 0; this.director(); }
    if (this.waterCd > 0) this.waterCd -= dt;

    const pulse = 1 + Math.sin(this.game.time * 3.2) * 0.12;
    for (let i = 0; i < HOLES.length; i++) {
      const active = this.shiftActive && i === this.shiftIdx;
      _p.set(HOLES[i].x, this.groundY(HOLES[i].x, HOLES[i].z) + 0.06, HOLES[i].z);
      _q.identity();
      _s.set(active ? pulse : 0.8, 1, active ? pulse : 0.8);
      _m.compose(_p, _q, _s);
      this.rings.setMatrixAt(i, _m);
    }
    _s.setScalar(1);
    this.rings.instanceMatrix.needsUpdate = true;

    let splashAny = false;
    for (let i = 0; i < this.splashLife.length; i++) {
      if (this.splashLife[i] < 0) continue;
      splashAny = true;
      this.splashLife[i] -= dt;
      if (this.splashLife[i] <= 0) { this.splashLife[i] = -1; this.splashPos[i * 3 + 1] = -10; continue; }
      this.splashVel[i * 3 + 1] -= 4 * dt;
      this.splashPos[i * 3] += this.splashVel[i * 3] * dt;
      this.splashPos[i * 3 + 1] += this.splashVel[i * 3 + 1] * dt;
      this.splashPos[i * 3 + 2] += this.splashVel[i * 3 + 2] * dt;
      if (this.splashPos[i * 3 + 1] < 0.15) this.splashPos[i * 3 + 1] = 0.15;
    }
    if (splashAny) this.splashGeo.attributes.position.needsUpdate = true;

    let hint = '';
    const near = this.nearestHole(p.x, p.z);
    if (!this.game.player.vehicle) {
      if (this.shiftActive) {
        this.timeLeft -= dt;
        if (this.timeLeft <= 0) this.endShift(false);
        else {
          const target = HOLES[this.shiftIdx];
          this.game.frameBlips.push({ x: target.x, z: target.z, color: '#9be85a' });
          this.position.set(target.x, this.groundY(target.x, target.z) + 1, target.z);
          if (near >= 0) {
            if (near === this.shiftIdx) {
              hint = `HOLD E - PLANT SAPLING ${this.shiftIdx + 1} / 6  ${Math.min(HOLD_SECONDS, this.holdT).toFixed(1)} / ${HOLD_SECONDS.toFixed(1)} s  (${Math.ceil(this.timeLeft)} s left)`;
              if (this.holdHole === near && this.game.input.down('KeyE')) {
                this.holdT += dt;
                if (this.holdT >= HOLD_SECONDS) {
                  this.burstSplash(HOLES[near].x, this.groundY(HOLES[near].x, HOLES[near].z), HOLES[near].z);
                  this.game.bus.emit('toast', { big: `SAPLING ${near + 1} PLANTED!`, small: `${this.shiftIdx + 1} of 6 in the ground` });
                  this.holdT = 0; this.holdHole = -1; this.shiftIdx++;
                  if (this.shiftIdx >= HOLES.length) this.endShift(true, 120 + Math.floor(Math.random() * 131));
                }
              } else { this.holdT = 0; this.holdHole = near; }
            } else if (near < this.shiftIdx) {
              hint = 'Hole already planted - hold E resets the run!';
              if (this.holdHole === near && this.game.input.down('KeyE')) {
                this.holdT += dt;
                if (this.holdT >= HOLD_SECONDS) { this.endShift(false); hint = ''; }
              } else { this.holdT = 0; this.holdHole = near; }
            } else {
              hint = 'That hole is not next - follow the pulsing green ring';
              this.holdT = 0; this.holdHole = -1;
            }
          } else { this.holdT = 0; this.holdHole = -1; }
        }
      } else if (this.game.input.pressed('KeyE')) {
        if (near >= 0 && this.planted[near] && this.waterCd <= 0) {
          this.waterCd = WATER_CD;
          this.game.bus.emit('cash', { amount: -WATER_COST, reason: 'watering can' });
          this.game.player.health = Math.min(100, this.game.player.health + WATER_HEAL);
          this.burstSplash(HOLES[near].x, this.groundY(HOLES[near].x, HOLES[near].z), HOLES[near].z);
          this.game.bus.emit('toast', { big: 'SAPLING WATERED!', small: `-${WATER_COST} dollars, +${WATER_HEAL} HP` });
        } else if (near >= 0) {
          this.shiftActive = true; this.shiftIdx = 0; this.holdT = 0; this.holdHole = -1;
          this.timeLeft = SHIFT_SECONDS;
          this.game.bus.emit('toast', { big: 'PLANTER SHIFT!', small: 'Plant all 6 holes in order - follow the green ring' });
        } else {
          this.game.bus.emit('toast', { big: 'PLANTING HOLE NEEDED', small: 'Stand beside a marked hole and press E' });
        }
      } else if (near >= 0) {
        hint = this.planted[near]
          ? (this.waterCd > 0 ? `Watering can ready in ${Math.ceil(this.waterCd)} s` : 'E - Watering can (5 dollars, +10 HP)')
          : 'E - Planter shift (6 holes, 5 minutes)';
      }
    }
    if (this.hint.textContent !== hint) this.hint.textContent = hint;
    this.hint.style.opacity = hint ? '1' : '0';
  }
}

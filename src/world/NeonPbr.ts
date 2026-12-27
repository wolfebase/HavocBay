/**
 * S183 / S2681 / S3682 - Neon Strip wet nights on the x = 164 corridor (z -164..246): standing sign
 * poles, glow tubes and sign faces along both sidewalks, 24 neon spill decals under the signs whose
 * brightness follows globalUniforms.uNight and uWet, and puddle discs that grow as the street wets,
 * drawn on the real street (no road sheet: that hides the lane paint). Pressing E beside a spill at
 * night takes a photo flash worth 10 dollars, once per in-game night.
 * Batch: standing parts merge into ONE mesh on one shared vertex-colour material, glow tubes into
 * ONE mesh, sign faces into ONE mesh, spills stay ONE InstancedMesh and puddles ONE InstancedMesh -
 * 4 materials total. update() returns on its first line when the camera is over 300 m from the
 * corridor; visibility and matrix / opacity writes happen only when they change, and nothing is
 * hidden within 60 m of the camera (the far check is 300 m and standing parts are never toggled).
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { globalUniforms } from '../render/Gfx';
import type { Game, System } from '../core/Game';
import { mats } from '../render/Mats';

const CX = 164, Z0 = -164, Z1 = 246, LEN = Z1 - Z0, SPILLS = 24, PUDDLES = 18, POLES = 26;
const NEON = [0xff2d78, 0x22d3ee, 0xb45cff, 0xffb020, 0x4dff88, 0x3d7bff];
// Module scratch for build / wet-bucket relayout only - never allocated in update().
const _lm = new THREE.Matrix4(), _lq = new THREE.Quaternion(), _lp = new THREE.Vector3(), _ls = new THREE.Vector3();
const _col = new THREE.Color();
const _ident = new THREE.Quaternion();

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count;
  _col.setHex(hex);
  const a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = _col.r; a[i * 3 + 1] = _col.g; a[i * 3 + 2] = _col.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}

function mulberry(seed: number) {
  let a = seed >>> 0;
  return () => { a |= 0; a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

function spillTexture(): THREE.Texture {
  const c = document.createElement('canvas'); c.width = 128; c.height = 128;
  const g = c.getContext('2d')!;
  const grad = g.createRadialGradient(64, 64, 4, 64, 64, 64);
  grad.addColorStop(0, 'rgba(255,255,255,1)'); grad.addColorStop(0.35, 'rgba(255,255,255,0.55)');
  grad.addColorStop(0.7, 'rgba(255,255,255,0.16)'); grad.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = grad; g.fillRect(0, 0, 128, 128);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; return t;
}

export class NeonPbr implements System {
  static anchor = { x: CX, z: (Z0 + Z1) / 2, r: 220 };
  private root = new THREE.Group();
  private standingMesh: THREE.Mesh | null = null;
  private glowMesh: THREE.Mesh | null = null;
  private signMesh: THREE.Mesh | null = null;
  private spills: THREE.InstancedMesh | null = null;
  private puddles: THREE.InstancedMesh | null = null;
  // Exactly 4 materials: standing (shared), glow (spill decals share it), sign, puddle.
  private glowMat: THREE.MeshBasicMaterial | null = null;
  private signMat: THREE.MeshBasicMaterial | null = null;
  private puddleMat: THREE.MeshStandardMaterial | null = null;
  private spillTex: THREE.Texture | null = null;
  private spillData: { x: number; z: number }[] = [];
  private puddleData: { x: number; z: number; r: number }[] = [];
  private hint = document.createElement('div');
  private flashEl = document.createElement('div');
  private visible = false;
  private disposed = false;
  private flashT = 0;
  private lastFlashOp = '0';
  private wetBucket = -1;
  private paidDay = -1;
  private day = 0;
  private prevTod = 0;
  private lastDayT = -1e9;
  private nearSpill = -1;
  private lastHint = '\0';
  private lastGlowOp = -1;
  private lastSignOp = -1;
  private lastPuddleOp = -1;

  constructor(private game: Game) {
    (game as any).neonPbr = this;
    this.root.name = 'neon-pbr'; this.root.visible = false;
    game.gfx.scene.add(this.root);
    this.hint.style.cssText = 'font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffd76a;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;text-align:center';
    this.hint.style.display = 'none';
    try { game.hud.region('bc').appendChild(this.hint); } catch { (document.getElementById('ui') ?? document.body).appendChild(this.hint); }
    this.flashEl.style.cssText = 'position:fixed;inset:0;background:#fff;pointer-events:none;opacity:0;z-index:40';
    (document.getElementById('ui') ?? document.body).appendChild(this.flashEl);

    this.buildStanding();
    this.buildSpills();
    this.buildPuddles();
  }

  debug() {
    return {
      active: this.visible && globalUniforms.uNight.value > 0.05,
      visible: this.visible,
      loaded: true,
      spills: SPILLS,
      puddles: PUDDLES,
      wet: +globalUniforms.uWet.value.toFixed(2),
      night: +globalUniforms.uNight.value.toFixed(2),
      paidTonight: this.paidDay === this.day,
      flash: +this.flashT.toFixed(2),
      draws: 5,
    };
  }

  private merged(parts: THREE.BufferGeometry[], material: THREE.Material, name: string, order: number): THREE.Mesh | null {
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return null;
    const mesh = new THREE.Mesh(geo, material);
    mesh.name = name; mesh.renderOrder = order;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.root.add(mesh);
    return mesh;
  }

  private buildStanding() {
    this.glowMat = mats.uniqueBasic({
      map: spillTexture(), vertexColors: true, transparent: true, opacity: 0, depthWrite: false,
      blending: THREE.AdditiveBlending, side: THREE.DoubleSide,
    });
    this.spillTex = this.glowMat.map as THREE.Texture;
    this.signMat = mats.uniqueBasic({ vertexColors: true, transparent: true, opacity: 0, depthWrite: false, side: THREE.DoubleSide });
    const standingMat = mats.std({ vertexColors: true, roughness: 0.7, metalness: 0.35 });
    const standing: THREE.BufferGeometry[] = [], glow: THREE.BufferGeometry[] = [], signs: THREE.BufferGeometry[] = [];
    for (let i = 0; i < POLES; i++) {
      const z = Z0 + 8 + (i * (LEN - 16)) / (POLES - 1);
      const side = i % 2 === 0 ? -1 : 1;
      const x = CX + side * 11.8, hex = NEON[i % NEON.length];
      const base = new THREE.BoxGeometry(0.5, 0.35, 0.5); base.translate(x, 0.175, z); standing.push(tint(base, 0x3a3d42));
      const pole = new THREE.CylinderGeometry(0.09, 0.11, 4.2, 8); pole.translate(x, 2.1, z); standing.push(tint(pole, 0x2e3136));
      const bar = new THREE.BoxGeometry(1.8, 0.12, 0.12); bar.translate(x, 3.9, z); standing.push(tint(bar, 0x5a5e64));
      const back = new THREE.BoxGeometry(2.2, 0.95, 0.08); back.translate(x, 3.35, z); standing.push(tint(back, 0x15171a));
      const railT = new THREE.BoxGeometry(0.12, 0.12, 2.5); railT.translate(x, 3.92, z); standing.push(tint(railT, 0x4a4e54));
      const railB = new THREE.BoxGeometry(0.12, 0.12, 2.5); railB.translate(x, 2.78, z); standing.push(tint(railB, 0x4a4e54));
      const railL = new THREE.BoxGeometry(0.12, 1.28, 0.12); railL.translate(x, 3.35, z - 1.22); standing.push(tint(railL, 0x4a4e54));
      const railR = new THREE.BoxGeometry(0.12, 1.28, 0.12); railR.translate(x, 3.35, z + 1.22); standing.push(tint(railR, 0x4a4e54));
      const face = new THREE.PlaneGeometry(2.0, 0.75);
      face.rotateY(side > 0 ? -Math.PI / 2 : Math.PI / 2);
      face.translate(x - side * 0.06, 3.35, z); signs.push(tint(face, hex));
      const tube = new THREE.BoxGeometry(0.09, 0.09, 2.0); tube.translate(x - side * 0.06, 2.82, z); glow.push(tint(tube, hex));
      const edgeL = new THREE.BoxGeometry(0.09, 0.95, 0.09); edgeL.translate(x - side * 0.06, 3.35, z - 1.05); glow.push(tint(edgeL, hex));
      const edgeR = new THREE.BoxGeometry(0.09, 0.95, 0.09); edgeR.translate(x - side * 0.06, 3.35, z + 1.05); glow.push(tint(edgeR, hex));
      const strip = new THREE.BoxGeometry(0.09, 1.6, 0.09); strip.translate(x - side * 0.12, 1.9, z); glow.push(tint(strip, hex));
    }
    this.standingMesh = this.merged(standing, standingMat, 'neon-standing', 0);
    this.glowMesh = this.merged(glow, this.glowMat, 'neon-glow', 3);
    this.signMesh = this.merged(signs, this.signMat, 'neon-signs', 3);
    if (this.glowMesh) this.glowMesh.visible = false;
    if (this.signMesh) this.signMesh.visible = false;
  }

  private buildSpills() {
    const rng = mulberry(183);
    const geo = new THREE.PlaneGeometry(1, 1); geo.rotateX(-Math.PI / 2);
    const mesh = new THREE.InstancedMesh(geo, this.glowMat!, SPILLS);
    mesh.name = 'neon-spills'; mesh.renderOrder = 4; mesh.frustumCulled = false; mesh.visible = false;
    mesh.instanceMatrix.setUsage(THREE.StaticDrawUsage);
    for (let i = 0; i < SPILLS; i++) {
      const z = Z0 + 8 + (i * (LEN - 16)) / (SPILLS - 1) + (rng() - 0.5) * 6;
      const side = i % 2 === 0 ? -1 : 1;
      const x = CX + side * (11.5 + rng() * 2.5);
      this.spillData.push({ x, z });
      _lq.setFromAxisAngle(_lp.set(0, 1, 0), rng() * 6.28);
      _ls.set(5.5 + rng() * 2, 1, 3.2 + rng() * 1.4);
      _lm.compose(_lp.set(x, 0.19, z), _lq, _ls);
      mesh.setMatrixAt(i, _lm);
      mesh.setColorAt(i, _col.setHex(NEON[i % NEON.length]));
    }
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    this.spills = mesh;
    this.root.add(mesh);
  }

  private buildPuddles() {
    const rng = mulberry(1837);
    this.puddleMat = mats.unique({
      color: 0x24384a, roughness: 0.05, metalness: 0.9, transparent: true, opacity: 0.6, depthWrite: false,
    });
    for (let i = 0; i < PUDDLES; i++) {
      this.puddleData.push({ x: CX - 7 + rng() * 14, z: Z0 + 12 + rng() * (LEN - 24), r: 1.1 + rng() * 1.3 });
    }
    const geo = new THREE.CircleGeometry(1, 20); geo.rotateX(-Math.PI / 2);
    const mesh = new THREE.InstancedMesh(geo, this.puddleMat, PUDDLES);
    mesh.name = 'neon-puddles'; mesh.renderOrder = 2; mesh.frustumCulled = false; mesh.visible = false;
    this.puddles = mesh;
    this.root.add(mesh);
    const wet = globalUniforms.uWet.value;
    this.wetBucket = Math.round(wet * 10);
    this.layoutPuddles(wet);
  }

  // Matrix writes only on a 0.1 wet-bucket change (weather easing), never per frame.
  private layoutPuddles(wet: number) {
    if (!this.puddles) return;
    const k = 0.35 + wet * 0.95;
    for (let i = 0; i < this.puddleData.length; i++) {
      const d = this.puddleData[i];
      _lm.compose(_lp.set(d.x, 0.05, d.z), _ident, _ls.set(d.r * k, 1, d.r * k * 0.7));
      this.puddles.setMatrixAt(i, _lm);
    }
    this.puddles.instanceMatrix.needsUpdate = true;
  }

  private setVis(m: THREE.Object3D | null, v: boolean) {
    if (m && m.visible !== v) m.visible = v;
  }

  private setHint(text: string) {
    if (text === this.lastHint) return;
    this.lastHint = text;
    this.hint.textContent = text;
    this.hint.style.display = text ? '' : 'none';
  }

  private segDist(x: number, z: number) {
    const cz = z < Z0 ? Z0 : z > Z1 ? Z1 : z;
    const dx = x - CX, dz = z - cz;
    return dx * dx + dz * dz;
  }

  update(dt: number) {
    if (this.segDist(this.game.gfx.camera.position.x, this.game.gfx.camera.position.z) > 300 * 300) {
      if (this.visible) { this.visible = false; this.root.visible = false; this.setHint(''); this.nearSpill = -1; this.lastGlowOp = -1; this.lastSignOp = -1; this.lastPuddleOp = -1; }
      return;
    }
    if (this.disposed || dt <= 0) return;
    const tod = this.game.gfx.timeOfDay;
    if (tod < this.prevTod && this.game.time - this.lastDayT > 300) { this.day++; this.lastDayT = this.game.time; }
    this.prevTod = tod;
    if (this.flashT > 0) {
      this.flashT -= dt;
      const op = this.flashT > 0 ? String(Math.max(0, this.flashT / 2)) : '0';
      if (op !== this.lastFlashOp) { this.lastFlashOp = op; this.flashEl.style.opacity = op; }
      if (this.flashT <= 0) this.flashT = 0;
    }
    if (!this.visible) { this.visible = true; this.root.visible = true; }
    if (!this.spills || !this.puddles || !this.glowMat || !this.signMat) { this.setHint(''); this.nearSpill = -1; return; }
    const night = globalUniforms.uNight.value;
    const wet = globalUniforms.uWet.value;
    const showGlow = night > 0.03;
    this.setVis(this.spills, showGlow);
    this.setVis(this.glowMesh, showGlow);
    this.setVis(this.signMesh, showGlow);
    if (showGlow) {
      const pulse = 0.92 + 0.08 * Math.sin(this.game.time * 2.1);
      const glowOp = THREE.MathUtils.clamp(night * (0.5 + 0.5 * wet) * pulse + (this.flashT > 0 ? 0.5 : 0), 0, 1);
      if (Math.abs(glowOp - this.lastGlowOp) > 0.004) { this.lastGlowOp = glowOp; this.glowMat.opacity = glowOp; }
      const signOp = THREE.MathUtils.clamp(night * pulse * 0.95, 0, 1);
      if (Math.abs(signOp - this.lastSignOp) > 0.004) { this.lastSignOp = signOp; this.signMat.opacity = signOp; }
    } else {
      if (this.lastGlowOp !== 0) { this.lastGlowOp = 0; this.glowMat.opacity = 0; }
      if (this.lastSignOp !== 0) { this.lastSignOp = 0; this.signMat.opacity = 0; }
    }
    const showPud = wet > 0.03;
    this.setVis(this.puddles, showPud);
    if (showPud) {
      const bucket = Math.round(wet * 10);
      if (bucket !== this.wetBucket) { this.wetBucket = bucket; this.layoutPuddles(wet); }
      if (this.puddleMat) {
        const opacity = 0.25 + 0.45 * wet;
        if (Math.abs(opacity - this.lastPuddleOp) > 0.02) { this.lastPuddleOp = opacity; this.puddleMat.opacity = opacity; }
      }
    }
    // Photo flash: E beside a spill, at night, once per in-game night (only scan when a spill is reachable).
    const p = this.game.player.position;
    let hint = '';
    if (night > 0.4 && !this.game.player.vehicle && Math.abs(p.x - CX) < 20 && p.z > Z0 - 6 && p.z < Z1 + 6) {
      this.nearSpill = -1;
      let nearest = 4.2;
      for (let i = 0; i < this.spillData.length; i++) {
        const d = Math.hypot(p.x - this.spillData[i].x, p.z - this.spillData[i].z);
        if (d < nearest) { nearest = d; this.nearSpill = i; }
      }
      if (this.nearSpill >= 0) {
        if (this.paidDay === this.day) hint = 'Neon shot already snapped tonight';
        else {
          hint = 'E - Neon photo flash (+10 dollars)';
          if (this.game.input.pressed('KeyE')) {
            this.paidDay = this.day; this.flashT = 2;
            this.game.shake += 0.008;
            this.game.bus.emit('cash', { amount: 10, reason: 'neon street photo' });
            this.game.bus.emit('toast', { big: 'SNAP!', small: 'Neon strip photo sold +10 dollars' });
          }
        }
      }
    }
    this.setHint(hint);
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.root.visible = false;
    this.game.gfx.scene.remove(this.root);
    this.standingMesh?.geometry.dispose();
    this.glowMesh?.geometry.dispose();
    this.signMesh?.geometry.dispose();
    this.spills?.dispose(); this.spills?.geometry.dispose();
    this.puddles?.dispose(); this.puddles?.geometry.dispose();
    this.spillTex?.dispose();
    this.glowMat?.dispose();
    this.signMat?.dispose();
    this.puddleMat?.dispose();
    this.standingMesh = null; this.glowMesh = null; this.signMesh = null;
    this.spills = null; this.puddles = null; this.glowMat = null; this.signMat = null; this.puddleMat = null; this.spillTex = null;
    this.hint.remove();
    this.flashEl.remove();
    delete (this.game as any).neonPbr;
  }
}

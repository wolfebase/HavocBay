/**
 * S346 - Wet-street mirrors: 240 rain puddles over the downtown grid.
 * One merged ShaderMaterial mesh per 128 m chunk (fake planar reflection
 * from a shared 128px sky/lamp canvas, ripple-distorted by uTime/uWet,
 * neon streaks, distance fade beyond 150 m), one merged vertex-colour
 * wet-sheen mesh under all puddles, one InstancedMesh of hop rings and
 * one Points pool for headlight glints. Hold E for 1 s inside the gold
 * ring, 6 rings in order, for cash. Fast vehicles splashing a ring
 * reset it. Idle (hidden) whenever uWet <= 0.4; update() returns on
 * its first line when the camera is over 300 m from every puddle.
 * Materials in this file: 1 shared puddle shader + 1 shared vertex-
 * colour sheen + 1 glow PointsMaterial = 3 (max 4).
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { globalUniforms } from '../render/Gfx';
import { inst, type InstBatch } from '../render/SharedInst';
import { mats } from '../render/Mats';

const COUNT = 240;
const WET_ON = 0.4;
const HOLD_T = 1.0;
const CHUNK = 128;
const CHUNKS = 4; // 4x4 chunks cover |x|,|z| <= 246
const CAM_FAR = 300;
const CHUNK_HIDE = 175; // shader fades 165..150; hide chunks beyond this

function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t ^ 14)) >>> 0) / 4294967296;
  };
}

interface Ring { x: number; z: number; name: string; }

const RINGS: Ring[] = [
  { x: -79.8, z: -41, name: 'Crown Heights' },
  { x: -82.2, z: 41, name: 'Crown Heights' },
  { x: 79.8, z: 41, name: 'Midline' },
  { x: 82.2, z: -41, name: 'Midline' },
  { x: 163.8, z: 82, name: 'Neon Strip' },
  { x: 166.2, z: -82, name: 'Neon Strip' },
];

const NEON = [new THREE.Color(0x22e6ff), new THREE.Color(0xff4fd8), new THREE.Color(0xffd25a), new THREE.Color(0x7dff5a), new THREE.Color(0xff6a3d)];

export class RainMirror implements System {
  private group = new THREE.Group();
  private rings!: InstBatch;
  private glints!: THREE.Points;
  private glintMat!: THREE.PointsMaterial;
  private puddleMat!: THREE.ShaderMaterial;
  private reflTex: THREE.Texture | null = null;
  private chunkMeshes: (THREE.Mesh | null)[] = new Array(CHUNKS * CHUNKS).fill(null);
  private chunkVis: boolean[] = new Array(CHUNKS * CHUNKS).fill(false);
  private chunkMin = new Float32Array(CHUNKS * CHUNKS);
  private px = new Float32Array(COUNT);
  private pz = new Float32Array(COUNT);
  private pr = new Float32Array(COUNT);
  private done = new Uint8Array(RINGS.length);
  private hold = 0;
  private hinted = false;
  private toastCd = 0;
  private lastGroupVisible = false;
  private lastDoneMask = -1;
  private lastNext = -2;
  private lastPulse = -999;
  private lastGlintN = -1;
  private lastGlintOpacity = -1;
  private glintAcc = 1;
  private disposed = false;
  private tmpMat = new THREE.Matrix4();
  private tmpPos = new THREE.Vector3();
  private tmpQuat = new THREE.Quaternion();
  private tmpScale = new THREE.Vector3();
  private tmpColor = new THREE.Color();

  constructor(private game: Game) {
    (game as any).rainMirror = this;
    this.group.name = 'rain-mirror';
    this.group.visible = false;
    game.gfx.scene.add(this.group);

    const rng = mulberry32(3461);
    const chunkParts: THREE.BufferGeometry[][] = Array.from({ length: CHUNKS * CHUNKS }, () => []);
    const sheenParts: THREE.BufferGeometry[] = [];
    for (let i = 0; i < COUNT; i++) {
      const cx = (i % 4 - 2) * 128 + 64, cz = (Math.floor(i / 4) % 4 - 2) * 128 + 64;
      const along = (rng() * 2 - 1) * 56;
      const lane = rng() < 0.5 ? 2.2 : 6.4;
      let x: number, z: number;
      const sign = rng() < 0.5 ? -1 : 1;
      if (rng() < 0.5) { x = Math.round(cx / 82) * 82 + sign * lane; z = cz + along; }
      else { z = Math.round(cz / 82) * 82 + sign * lane; x = cx + along; }
      x = Math.max(-246, Math.min(246, x)); z = Math.max(-246, Math.min(246, z));
      const rx = 2 + rng() * 4, rz = 1.2 + rng() * 2.4, rot = rng() * Math.PI;
      const seed = rng() * 10, kind = rng() * 5;
      this.px[i] = x; this.pz[i] = z; this.pr[i] = Math.max(rx, rz);
      const g = new THREE.CircleGeometry(1, 14).rotateX(-Math.PI / 2);
      const pos = g.attributes.position as THREE.BufferAttribute;
      const uv = g.attributes.uv as THREE.BufferAttribute;
      for (let v = 0; v < pos.count; v++) {
        const lx = pos.getX(v) * rx, lz = pos.getZ(v) * rz;
        pos.setXYZ(v, x + lx * Math.cos(rot) - lz * Math.sin(rot), 0.025, z + lx * Math.sin(rot) + lz * Math.cos(rot));
        uv.setXY(v, pos.getX(v) / 24, pos.getZ(v) / 24);
      }
      const n = pos.count;
      g.setAttribute('aSeed', new THREE.BufferAttribute(new Float32Array(n).fill(seed), 1));
      g.setAttribute('aKind', new THREE.BufferAttribute(new Float32Array(n).fill(kind), 1));
      const ci = Math.min(CHUNKS - 1, Math.max(0, Math.floor((x + 256) / CHUNK))) + CHUNKS * Math.min(CHUNKS - 1, Math.max(0, Math.floor((z + 256) / CHUNK)));
      chunkParts[ci].push(g);
      // Standing wet sheen: one merged vertex-colour mesh under all puddles.
      const s = new THREE.CircleGeometry(1, 14).rotateX(-Math.PI / 2);
      const sp = s.attributes.position as THREE.BufferAttribute;
      for (let v = 0; v < sp.count; v++) {
        const lx = sp.getX(v) * rx * 1.18, lz = sp.getZ(v) * rz * 1.18;
        sp.setXYZ(v, x + lx * Math.cos(rot) - lz * Math.sin(rot), 0.018, z + lx * Math.sin(rot) + lz * Math.cos(rot));
      }
      const tint = NEON[Math.floor(kind) % NEON.length];
      const colArr = new Float32Array(sp.count * 3);
      for (let v = 0; v < sp.count; v++) {
        colArr[v * 3] = 0.08 + tint.r * 0.10; colArr[v * 3 + 1] = 0.10 + tint.g * 0.10; colArr[v * 3 + 2] = 0.14 + tint.b * 0.14;
      }
      s.setAttribute('color', new THREE.BufferAttribute(colArr, 3));
      sheenParts.push(s);
    }
    this.reflTex = this.makeReflectionTexture();
    this.puddleMat = new THREE.ShaderMaterial({
      transparent: true, depthWrite: false,
      uniforms: {
        uRefl: { value: this.reflTex },
        uTime: globalUniforms.uTime, uWet: globalUniforms.uWet,
        uNight: globalUniforms.uNight, uCam: { value: game.gfx.camera.position },
      },
      vertexShader: `
        attribute float aSeed; attribute float aKind;
        varying vec2 vUv; varying float vSeed; varying float vKind; varying vec3 vWorld;
        void main(){ vUv = uv; vSeed = aSeed; vKind = aKind; vec4 w = modelMatrix * vec4(position,1.0); vWorld = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }`,
      fragmentShader: `
        uniform sampler2D uRefl; uniform float uTime, uWet, uNight; uniform vec3 uCam;
        varying vec2 vUv; varying float vSeed; varying float vKind; varying vec3 vWorld;
        void main(){
          vec2 rip = vec2(sin(vWorld.x*1.7 + uTime*2.1 + vSeed), cos(vWorld.z*1.9 + uTime*1.7 + vSeed*1.3)) * 0.06;
          vec3 refl = texture2D(uRefl, vUv + rip).rgb;
          float fres = pow(1.0 - clamp(dot(normalize(vec3(0.0,1.0,0.0)), normalize(uCam - vWorld)), 0.0, 1.0), 2.0);
          vec3 neon = mix(vec3(0.13,0.90,1.0), vec3(1.0,0.31,0.85), step(0.5, fract(vKind*0.37)));
          neon = mix(neon, vec3(1.0,0.82,0.35), step(0.8, fract(vKind*0.53)));
          float streak = pow(0.5 + 0.5*sin(vWorld.x*3.1 + vSeed*4.0 + uTime*0.6), 6.0);
          vec3 col = mix(vec3(0.05,0.07,0.10), refl * (0.7 + fres*0.9), 0.55 + 0.45*uNight);
          col += neon * streak * (0.35 + 0.65*uNight) * uWet;
          float d = distance(uCam.xz, vWorld.xz);
          float alpha = smoothstep(165.0, 150.0, d) * clamp(uWet*1.6, 0.0, 1.0) * 0.88;
          gl_FragColor = vec4(col, alpha);
        }`,
    });
    for (let c = 0; c < chunkParts.length; c++) {
      if (!chunkParts[c].length) continue;
      const merged = mergeGeometries(chunkParts[c], false);
      chunkParts[c].forEach((g) => g.dispose());
      if (!merged) continue;
      const mesh = new THREE.Mesh(merged, this.puddleMat);
      mesh.name = `rain-mirror-puddles-${c}`;
      mesh.frustumCulled = false; mesh.renderOrder = 2; mesh.visible = false;
      this.chunkMeshes[c] = mesh;
      this.group.add(mesh);
    }
    const sheenGeo = mergeGeometries(sheenParts, false);
    sheenParts.forEach((g) => g.dispose());
    if (sheenGeo) {
      const sheen = new THREE.Mesh(sheenGeo, mats.std({ vertexColors: true, transparent: true, opacity: 0.32, roughness: 0.85, metalness: 0.1, depthWrite: false }));
      sheen.name = 'rain-mirror-sheen';
      sheen.frustumCulled = false; sheen.renderOrder = 1;
      this.group.add(sheen);
    }

    this.rings = inst.batch('hoopEmber', RINGS.length, { owner: this.group, base: new THREE.Matrix4().makeRotationX(Math.PI / 2).scale(new THREE.Vector3(1.7, 1.7, 1.7)) });
    this.rings.name = 'rain-mirror-rings';
    this.rings.frustumCulled = false;
    this.rings.instanceMatrix.setUsage(THREE.DynamicDrawUsage);

    const gg = new THREE.BufferGeometry();
    gg.setAttribute('position', new THREE.BufferAttribute(new Float32Array(120 * 3).fill(-999), 3));
    this.glintMat = new THREE.PointsMaterial({ color: 0xffe9a8, size: 1.4, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false, sizeAttenuation: true });
    this.glints = new THREE.Points(gg, this.glintMat);
    this.glints.name = 'rain-mirror-glints';
    this.glints.frustumCulled = false;
    this.group.add(this.glints);
  }

  dispose() {
    this.disposed = true;
    this.rings?.dispose();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.puddleMat?.dispose();
    this.reflTex?.dispose();
    this.glintMat?.dispose();
    this.glints?.geometry.dispose();
    delete (this.game as any).rainMirror;
  }

  private makeReflectionTexture(): THREE.CanvasTexture {
    const c = document.createElement('canvas'); c.width = c.height = 128;
    const g = c.getContext('2d')!;
    const grad = g.createLinearGradient(0, 0, 0, 128);
    grad.addColorStop(0, '#1b2a55'); grad.addColorStop(0.55, '#4a4a6e'); grad.addColorStop(0.8, '#d97a4a'); grad.addColorStop(1, '#2a1a2e');
    g.fillStyle = grad; g.fillRect(0, 0, 128, 128);
    const rng = mulberry32(90210);
    for (let i = 0; i < 26; i++) {
      g.fillStyle = ['#22e6ff', '#ff4fd8', '#ffd25a', '#ffffff'][i % 4];
      g.globalAlpha = 0.5 + rng() * 0.5;
      g.fillRect(Math.floor(rng() * 120), 70 + Math.floor(rng() * 50), 3 + Math.floor(rng() * 8), 2 + Math.floor(rng() * 5));
    }
    g.globalAlpha = 0.85; g.fillStyle = '#fff2c8';
    for (let i = 0; i < 8; i++) g.fillRect(Math.floor(rng() * 124), 20 + Math.floor(rng() * 40), 2, 2);
    const t = new THREE.CanvasTexture(c);
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.colorSpace = THREE.SRGBColorSpace;
    return t;
  }

  // Over 300 m from every puddle: hide once, only where a flag actually changes.
  private hideFar() {
    if (this.lastGroupVisible) { this.lastGroupVisible = false; this.group.visible = false; }
    for (let c = 0; c < this.chunkMeshes.length; c++) {
      const mesh = this.chunkMeshes[c];
      if (mesh && mesh.visible) { mesh.visible = false; this.chunkVis[c] = false; }
    }
  }

  private nextRing(): number { for (let i = 0; i < RINGS.length; i++) if (!this.done[i]) return i; return -1; }

  debug() {
    return {
      active: globalUniforms.uWet.value > WET_ON, visible: this.group.visible,
      puddles: COUNT, hopped: this.done.reduce((a, b) => a + b, 0), target: this.nextRing(),
      wet: +globalUniforms.uWet.value.toFixed(2),
    };
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    // First-line O(1) far check: every puddle sits within |x|,|z| <= 246, so a
    // camera beyond 246 + 300 on either axis is over 300 m from all of them.
    if (Math.abs(cam.x) > 546 || Math.abs(cam.z) > 546) { this.hideFar(); return; }
    let minD2 = Infinity;
    for (let i = 0; i < COUNT; i++) { const dx = cam.x - this.px[i], dz = cam.z - this.pz[i]; const d2 = dx * dx + dz * dz; if (d2 < minD2) minD2 = d2; }
    if (minD2 > CAM_FAR * CAM_FAR) { this.hideFar(); return; }
    if (dt <= 0) return;
    const wet = globalUniforms.uWet.value > WET_ON;
    if (wet !== this.lastGroupVisible) { this.lastGroupVisible = wet; this.group.visible = wet; }
    this.toastCd = Math.max(0, this.toastCd - dt);
    if (!wet) { this.hold = 0; return; }
    // Per-128m-chunk visibility, only on change; a chunk with a puddle
    // within CHUNK_HIDE (175 m) is shown, so nothing within 60 m hides.
    for (let c = 0; c < this.chunkMin.length; c++) this.chunkMin[c] = Infinity;
    for (let i = 0; i < COUNT; i++) {
      const dx = cam.x - this.px[i], dz = cam.z - this.pz[i];
      const c = Math.min(CHUNKS - 1, Math.max(0, Math.floor((this.px[i] + 256) / CHUNK))) + CHUNKS * Math.min(CHUNKS - 1, Math.max(0, Math.floor((this.pz[i] + 256) / CHUNK)));
      if (dx * dx + dz * dz < this.chunkMin[c]) this.chunkMin[c] = dx * dx + dz * dz;
    }
    for (let c = 0; c < this.chunkMeshes.length; c++) {
      const mesh = this.chunkMeshes[c]; if (!mesh) continue;
      const vis = this.chunkMin[c] <= CHUNK_HIDE * CHUNK_HIDE;
      if (vis !== this.chunkVis[c]) { this.chunkVis[c] = vis; mesh.visible = vis; }
    }

    const t = this.game.time;
    const next = this.nextRing();
    let mask = 0; for (let i = 0; i < RINGS.length; i++) if (this.done[i]) mask |= 1 << i;
    const pulse = Math.round(Math.sin(t * 4) * 4);
    if (mask !== this.lastDoneMask || next !== this.lastNext || pulse !== this.lastPulse) {
      this.lastDoneMask = mask; this.lastNext = next; this.lastPulse = pulse;
      const sNext = 1 + (pulse / 4) * 0.08 + 0.08;
      for (let i = 0; i < RINGS.length; i++) {
        const done = !!this.done[i];
        const sc = done ? 0.001 : i === next ? sNext : 1;
        this.tmpPos.set(RINGS[i].x, 0.12, RINGS[i].z);
        this.tmpQuat.identity();
        this.tmpScale.set(sc, sc, sc);
        this.tmpMat.compose(this.tmpPos, this.tmpQuat, this.tmpScale);
        this.rings.setMatrixAt(i, this.tmpMat);
        this.rings.setColorAt(i, this.tmpColor.set(done ? 0x2fae5a : i === next ? 0xffd25a : 0x88aaff));
      }
      this.rings.instanceMatrix.needsUpdate = true;
      if (this.rings.instanceColor) this.rings.instanceColor.needsUpdate = true;
    }

    if (next >= 0 && this.game.frameBlips.length < 200) {
      this.game.frameBlips.push({ x: RINGS[next].x, z: RINGS[next].z, color: '#ffd25a', size: 2 });
    }

    const p = this.game.player.position;
    const inRing = next >= 0 && Math.hypot(p.x - RINGS[next].x, p.z - RINGS[next].z) < 2.2;
    if (inRing && !this.game.player.vehicle && !this.game.dead) {
      if (!this.hinted) { this.hinted = true; this.game.bus.emit('toast', { big: 'PUDDLE RING', small: `Hold E for ${HOLD_T} s - ${RINGS[next].name}` }); }
      (this.game as any).interact?.line?.(`Hop into the ring: ${RINGS[next].name}`, HOLD_T);
      if (this.game.input.down('KeyE')) {
        this.hold += dt;
        if (this.hold >= HOLD_T) {
          this.done[next] = 1; this.hold = 0; this.hinted = false;
          const left = RINGS.length - this.done.reduce((a, b) => a + b, 0);
          if (left === 0) {
            const pay = 100 + Math.floor(Math.random() * 101);
            this.game.bus.emit('cash', { amount: pay, reason: 'Puddle rings hopped' });
            this.game.bus.emit('toast', { big: 'ALL RINGS HOPPED!', small: `+${pay} dollars - wet streets pay` });
            for (let i = 0; i < this.done.length; i++) this.done[i] = 0;
          } else {
            this.game.bus.emit('toast', { big: 'RING HOPPED', small: `${this.done.reduce((a, b) => a + b, 0)}/${RINGS.length} - next ring lit` });
          }
        }
      } else this.hold = 0;
    } else this.hold = 0;

    this.glintAcc += dt;
    if (this.glintAcc >= 0.12) {
      this.glintAcc = 0;
      let glintN = 0;
      const gp = this.glints.geometry.attributes.position as THREE.BufferAttribute;
      for (const v of this.game.vehicles) {
        if (Math.abs(v.speed) < 3) continue;
        const vp = v.position;
        if (Math.hypot(vp.x, vp.z) > 300) continue;
        for (let i = 0; i < COUNT && glintN < 120; i++) {
          const d = Math.hypot(vp.x - this.px[i], vp.z - this.pz[i]);
          if (d < this.pr[i] + 3) {
            gp.setXYZ(glintN++, this.px[i] + Math.sin(t * 5 + i) * this.pr[i] * 0.4, 0.35, this.pz[i] + Math.cos(t * 4.4 + i * 1.7) * this.pr[i] * 0.4);
            if (this.toastCd <= 0 && d < 3.5 && Math.abs(v.speed) > 8) {
              this.toastCd = 2;
              const hit = RINGS.findIndex((r) => Math.hypot(r.x - vp.x, r.z - vp.z) < 3.5);
              if (hit >= 0 && this.done[hit]) {
                this.done[hit] = 0; this.hold = 0;
                this.game.bus.emit('toast', { big: 'SPLASHED!', small: 'A fast car reset a puddle ring' });
              }
            }
          }
        }
      }
      if (glintN !== this.lastGlintN || glintN > 0) {
        for (let i = glintN; i < 120; i++) gp.setXYZ(i, 0, -999, 0);
        gp.needsUpdate = true;
        this.lastGlintN = glintN;
      }
    }
    const op = Math.round((0.35 + 0.35 * Math.sin(t * 6)) * 20) / 20;
    if (op !== this.lastGlintOpacity) { this.lastGlintOpacity = op; this.glintMat.opacity = op; }
  }
}

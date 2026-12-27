/**
 * Bioluminescent jellyfish bloom over the bay at night (19:00-05:30, or a
 * forced 3 min via start()). 84 instanced glowing bells pulse and drift in
 * five tight clusters south of the pier (open water between them, so the
 * pier, ferris wheel and liner still read from the air), trailing Points
 * tentacles; 240 twinkling plankton sparkles shimmer on the same clusters
 * and a luminous tide ring rolls out from the pier every 18 s. On foot near
 * the water, press E to dip a net for glow-plankton (cash, 20 s cooldown)
 * and a burst of light.
 * Four draws, no per-frame allocation, skipped when camera and player are
 * both > 900 m from the bloom.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';

const N_JELLY = 84;
const N_TENT = 420;
const N_PLANK = 240;
const CX = 262, CZ = 730;
// Five readable clusters, none on the pier axis (x=262) or the liner berth.
const CLUSTERS: [number, number][] = [[-88, 38], [-42, 82], [52, 68], [88, -18], [-68, -52]];
const START = 19, END = 5.5, MAX_DIST = 900;
const NET_CD = 20;
const PALETTE = [0x33e0ff, 0x2effc8, 0xff5fd0, 0x9a6bff, 0x4fd8ff, 0xff9a3d];

function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function bellGeometry(): THREE.BufferGeometry {
  const bell = new THREE.SphereGeometry(1, 14, 9, 0, Math.PI * 2, 0, Math.PI * 0.55).scale(1, 0.8, 1);
  const skirt = new THREE.CylinderGeometry(0.9, 1.18, 0.4, 14, 1, true).translate(0, -0.28, 0);
  return mergeGeometries([bell, skirt], false)!;
}

function pointsMaterial(fragExtra: string): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    uniforms: { uTime: { value: 0 }, uFade: { value: 0 } },
    vertexShader: `
      attribute float aPhase; attribute vec3 aCol;
      uniform float uTime; varying vec3 vCol; varying float vTw;
      void main() {
        float tw = 0.3 + 0.7 * pow(0.5 + 0.5 * sin(uTime * 2.1 + aPhase * 6.2831), 3.0);
        vTw = tw; vCol = aCol;
        vec4 mv = modelViewMatrix * vec4(position, 1.0);
        gl_PointSize = clamp((2.0 + 4.0 * tw) * 140.0 / max(1.0, -mv.z), 1.0, 26.0);
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: `
      varying vec3 vCol; varying float vTw; uniform float uFade;
      void main() {
        float d = length(gl_PointCoord - 0.5);
        if (d > 0.5) discard;
        gl_FragColor = vec4(vCol, smoothstep(0.5, 0.08, d) * vTw * uFade);
        ${fragExtra}
      }`,
  });
}

export class Biolume implements System {
  private bells: THREE.InstancedMesh;
  private bellMat: THREE.MeshBasicMaterial;
  private tent: THREE.Points; private tentMat: THREE.ShaderMaterial;
  private plank: THREE.Points; private plankMat: THREE.ShaderMaterial;
  private ring: THREE.Mesh; private ringMat: THREE.MeshBasicMaterial;
  private group = new THREE.Group();
  private hint: HTMLDivElement | null = null;

  private jx = new Float32Array(N_JELLY); private jz = new Float32Array(N_JELLY);
  private jPhase = new Float32Array(N_JELLY); private jSpeed = new Float32Array(N_JELLY);
  private jScale = new Float32Array(N_JELLY); private jWater = new Float32Array(N_JELLY);
  private jCol = new Float32Array(N_JELLY * 3);

  private pPos = new Float32Array(N_TENT * 3); private pVel = new Float32Array(N_TENT * 3);
  private pLife = new Float32Array(N_TENT); private pMax = new Float32Array(N_TENT);
  private pCol = new Float32Array(N_TENT * 3); private pPhase = new Float32Array(N_TENT);
  private tentGeo: THREE.BufferGeometry;
  private tentCursor = 0; private spawnAcc = 0;
  private lifeAttr!: THREE.BufferAttribute; private colAttr!: THREE.BufferAttribute;

  private ringT = 0; private fade = 0; private wasActive = false; private announced = false;
  private netCd = 0; private gathered = 0; private probeCd = 0; private nearWater = false;
  private forcedUntil = -1; private elapsed = 0;
  private mat = new THREE.Matrix4(); private quat = new THREE.Quaternion();
  private euler = new THREE.Euler(); private pos = new THREE.Vector3(); private scl = new THREE.Vector3();
  private tmpCol = new THREE.Color();

  constructor(private game: Game) {
    (game as any).biolume = this;
    const g = game; const rng = mulberry32(77031);
    for (let i = 0; i < N_TENT; i++) { this.pPos[i * 3 + 1] = -999; this.pPhase[i] = rng(); }
    for (let i = 0; i < N_JELLY; i++) {
      const c = CLUSTERS[i % CLUSTERS.length];
      const a = rng() * Math.PI * 2; const r = Math.sqrt(rng()) * 26;
      const x = CX + c[0] + Math.cos(a) * r, z = CZ + c[1] + Math.sin(a) * r * 0.8;
      this.jx[i] = x; this.jz[i] = z;
      this.jPhase[i] = rng() * Math.PI * 2; this.jSpeed[i] = 0.5 + rng() * 0.9;
      this.jScale[i] = 0.55 + rng() * 1.05;
      try { const w = g.city.waterLevel(x, z); this.jWater[i] = (typeof w === 'number' && Number.isFinite(w)) ? w : -0.6; }
      catch { this.jWater[i] = -0.6; }
      this.tmpCol.setHex(PALETTE[i % PALETTE.length]);
      this.jCol[i * 3] = this.tmpCol.r; this.jCol[i * 3 + 1] = this.tmpCol.g; this.jCol[i * 3 + 2] = this.tmpCol.b;
    }

    this.bellMat = new THREE.MeshBasicMaterial({
      transparent: true, opacity: 0.8, blending: THREE.AdditiveBlending,
      depthWrite: false, side: THREE.DoubleSide,
    });
    this.bells = new THREE.InstancedMesh(bellGeometry(), this.bellMat, N_JELLY);
    this.bells.name = 'biolume-bells'; this.bells.frustumCulled = false;
    this.bells.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    for (let i = 0; i < N_JELLY; i++) this.bells.setColorAt(i, this.tmpCol.setRGB(this.jCol[i * 3], this.jCol[i * 3 + 1], this.jCol[i * 3 + 2]));
    if (this.bells.instanceColor) this.bells.instanceColor.needsUpdate = true;

    this.tentGeo = new THREE.BufferGeometry();
    this.tentGeo.setAttribute('position', new THREE.BufferAttribute(this.pPos, 3).setUsage(THREE.DynamicDrawUsage));
    this.tentGeo.setAttribute('aPhase', new THREE.BufferAttribute(this.pPhase, 1));
    this.colAttr = new THREE.BufferAttribute(this.pCol, 3); this.tentGeo.setAttribute('aCol', this.colAttr);
    this.lifeAttr = new THREE.BufferAttribute(this.pLife, 1).setUsage(THREE.DynamicDrawUsage);
    this.tentGeo.setAttribute('aPhase2', this.lifeAttr);
    this.tentMat = pointsMaterial('');
    // tentacle life rides on aPhase2 via the same slot name trick: rebuild shader expectation below
    this.tentMat.vertexShader = `
      attribute float aPhase; attribute float aPhase2; attribute vec3 aCol;
      uniform float uTime; varying vec3 vCol; varying float vTw;
      void main() {
        vTw = clamp(aPhase2, 0.0, 1.0); vCol = aCol;
        vec4 mv = modelViewMatrix * vec4(position, 1.0);
        gl_PointSize = clamp((2.5 + 5.0 * (1.0 - aPhase2)) * 130.0 / max(1.0, -mv.z), 1.0, 24.0);
        gl_Position = projectionMatrix * mv;
      }`;
    this.tentMat.needsUpdate = true;
    this.tent = new THREE.Points(this.tentGeo, this.tentMat);
    this.tent.name = 'biolume-tentacles'; this.tent.frustumCulled = false;

    const plankPos = new Float32Array(N_PLANK * 3); const plankPhase = new Float32Array(N_PLANK);
    const plankCol = new Float32Array(N_PLANK * 3);
    for (let i = 0; i < N_PLANK; i++) {
      const c = CLUSTERS[i % CLUSTERS.length];
      const a = rng() * Math.PI * 2; const r = Math.sqrt(rng()) * 30;
      plankPos[i * 3] = CX + c[0] + Math.cos(a) * r;
      plankPos[i * 3 + 1] = -0.6 + 0.18;
      plankPos[i * 3 + 2] = CZ + c[1] + Math.sin(a) * r * 0.8;
      plankPhase[i] = rng();
      this.tmpCol.setHex(PALETTE[Math.floor(rng() * PALETTE.length)]);
      plankCol[i * 3] = this.tmpCol.r; plankCol[i * 3 + 1] = this.tmpCol.g; plankCol[i * 3 + 2] = this.tmpCol.b;
    }
    const plankGeo = new THREE.BufferGeometry();
    plankGeo.setAttribute('position', new THREE.BufferAttribute(plankPos, 3));
    plankGeo.setAttribute('aPhase', new THREE.BufferAttribute(plankPhase, 1));
    plankGeo.setAttribute('aCol', new THREE.BufferAttribute(plankCol, 3));
    this.plankMat = pointsMaterial('');
    this.plank = new THREE.Points(plankGeo, this.plankMat);
    this.plank.name = 'biolume-plankton'; this.plank.frustumCulled = false;

    this.ringMat = new THREE.MeshBasicMaterial({
      color: 0x66ffff, transparent: true, opacity: 0, blending: THREE.AdditiveBlending,
      depthWrite: false, side: THREE.DoubleSide,
    });
    this.ring = new THREE.Mesh(new THREE.RingGeometry(0.92, 1.0, 56), this.ringMat);
    this.ring.rotation.x = -Math.PI / 2; this.ring.position.set(CX, -0.42, CZ);
    this.ring.name = 'biolume-tide-ring';

    this.ring.visible = false; // a 140 m ring over the whole bay every 18 s: the glowing jellyfish and plankton are enough
    this.group.add(this.bells, this.tent, this.plank, this.ring);
    this.group.visible = false;
    g.gfx.scene.add(this.group);

    const ui = document.getElementById('ui');
    if (ui) {
      const d = document.createElement('div');
      d.id = 'biolume-hint'; d.style.cssText =
        'position:fixed;left:50%;bottom:118px;transform:translateX(-50%);padding:6px 12px;' +
        'font:600 13px system-ui;color:#bffcff;background:rgba(2,30,38,.72);border:1px solid rgba(80,240,255,.55);' +
        'border-radius:8px;display:none;pointer-events:none;z-index:30;letter-spacing:.04em;';
      d.textContent = 'E - DIP NET FOR GLOW-PLANKS';
      ui.appendChild(d); this.hint = d;
    }
  }

  /** Force the bloom on for 3 real minutes (test / cheat friendly). */
  start() { this.forcedUntil = this.game.time + 180; }

  private isNight(): boolean {
    const t = this.game.gfx.timeOfDay;
    return t >= START || t < END || this.game.time < this.forcedUntil;
  }

  private spawnTentacle(j: number) {
    let slot = -1;
    for (let k = 0; k < N_TENT; k++) { this.tentCursor = (this.tentCursor + 1) % N_TENT; if (this.pLife[this.tentCursor] <= 0) { slot = this.tentCursor; break; } }
    if (slot < 0) return;
    const a = this.jPhase[j] + j * 0.37;
    const pulse = (Math.sin(this.jPhase[j] + this.elapsed * 1.6) * 0.5 + 0.5) ** 2;
    const s = this.jScale[j] * (1 + 0.22 * pulse);
    this.pPos[slot * 3] = this.jx[j] + Math.cos(a) * s * 0.55 + Math.sin(this.elapsed * 0.7 + j) * 2.2;
    this.pPos[slot * 3 + 1] = this.jWater[j] + 0.55 + Math.sin(this.jPhase[j] + this.elapsed * 1.6) * 0.25 - 0.3;
    this.pPos[slot * 3 + 2] = this.jz[j] + Math.sin(a) * s * 0.55 + Math.cos(this.elapsed * 0.6 + j * 1.3) * 2.2;
    this.pVel[slot * 3] = Math.sin(this.elapsed * 1.1 + j) * 0.25;
    this.pVel[slot * 3 + 1] = -0.55 - Math.random() * 0.35;
    this.pVel[slot * 3 + 2] = Math.cos(this.elapsed * 1.1 + j) * 0.25;
    this.pLife[slot] = this.pMax[slot] = 0.9 + Math.random() * 0.7;
    this.pCol[slot * 3] = this.jCol[j * 3]; this.pCol[slot * 3 + 1] = this.jCol[j * 3 + 1]; this.pCol[slot * 3 + 2] = this.jCol[j * 3 + 2];
  }

  private spawnBurst(x: number, y: number, z: number) {
    for (let n = 0; n < 42; n++) {
      let slot = -1;
      for (let k = 0; k < N_TENT; k++) { this.tentCursor = (this.tentCursor + 1) % N_TENT; if (this.pLife[this.tentCursor] <= 0) { slot = this.tentCursor; break; } }
      if (slot < 0) return;
      const a = Math.random() * Math.PI * 2; const r = 0.3 + Math.random() * 1.4;
      this.pPos[slot * 3] = x + Math.cos(a) * r; this.pPos[slot * 3 + 1] = y + 0.4; this.pPos[slot * 3 + 2] = z + Math.sin(a) * r;
      this.pVel[slot * 3] = Math.cos(a) * (0.6 + Math.random()); this.pVel[slot * 3 + 1] = 1.2 + Math.random() * 1.4;
      this.pVel[slot * 3 + 2] = Math.sin(a) * (0.6 + Math.random());
      this.pLife[slot] = this.pMax[slot] = 0.7 + Math.random() * 0.5;
      this.tmpCol.setHex(PALETTE[Math.floor(Math.random() * PALETTE.length)]);
      this.pCol[slot * 3] = this.tmpCol.r; this.pCol[slot * 3 + 1] = this.tmpCol.g; this.pCol[slot * 3 + 2] = this.tmpCol.b;
    }
  }

  private probeWater(): boolean {
    const p = this.game.player.position;
    if (Math.hypot(p.x - CX, p.z - CZ) > 260) return false;
    try {
      for (let k = 0; k < 8; k++) {
        const a = (k / 8) * Math.PI * 2;
        if (this.game.city.isWater(p.x + Math.cos(a) * 11, p.z + Math.sin(a) * 11)) return true;
      }
      return this.game.city.isWater(p.x, p.z);
    } catch { return false; }
  }

  update(dt: number) {
    if (dt <= 0) return;
    const g = this.game;
    const cam = g.gfx.camera.position; const p = g.player.position;
    const near = Math.hypot(cam.x - CX, cam.z - CZ) < MAX_DIST || Math.hypot(p.x - CX, p.z - CZ) < MAX_DIST;
    const active = this.isNight() && near;
    this.fade += ((active ? 1 : 0) - this.fade) * Math.min(1, dt * 1.2);
    if (this.fade < 0.02) {
      if (this.group.visible) this.group.visible = false;
      if (this.hint) this.hint.style.display = 'none';
      this.wasActive = false;
      return;
    }
    if (!this.wasActive) {
      this.wasActive = true;
      if (!this.announced) {
        this.announced = true;
        g.bus.emit('toast', { big: 'BIOLUMINESCENT BLOOM', small: 'Jellyfish glow over the bay - dip a net at the waterline for cash' });
      }
    }
    this.group.visible = true;
    this.elapsed += dt;
    if (this.netCd > 0) this.netCd -= dt;
    if (this.probeCd > 0) this.probeCd -= dt; else { this.probeCd = 0.25; this.nearWater = !g.player.vehicle && !g.dead && this.probeWater(); }
    const ready = this.nearWater && this.netCd <= 0;
    if (this.hint) this.hint.style.display = ready ? 'block' : 'none';
    if (ready && g.input.pressed('KeyE')) {
      const gain = 30 + Math.floor(Math.random() * 51);
      this.gathered++; this.netCd = NET_CD;
      this.spawnBurst(p.x, Math.max(p.y, 0), p.z);
      g.bus.emit('cash', { amount: gain, reason: 'glow-plankton net' });
      g.bus.emit('toast', { big: `GLOW-PLANKS +$${gain}`, small: 'The bloom brightens where you dipped' });
      g.shake += 0.008;
    }

    const t = this.elapsed;
    for (let i = 0; i < N_JELLY; i++) {
      const pulse = (Math.sin(this.jPhase[i] + t * 1.6) * 0.5 + 0.5) ** 2;
      this.pos.set(
        this.jx[i] + Math.sin(t * this.jSpeed[i] + this.jPhase[i]) * 2.6,
        this.jWater[i] + 0.55 + Math.sin(this.jPhase[i] + t * 1.6) * 0.25,
        this.jz[i] + Math.cos(t * this.jSpeed[i] * 0.8 + this.jPhase[i] * 1.7) * 2.6);
      const s = this.jScale[i];
      this.scl.set(s * (1 + 0.22 * pulse), s * (1 - 0.18 * pulse), s * (1 + 0.22 * pulse));
      this.euler.set(Math.sin(t * 0.4 + this.jPhase[i]) * 0.08, this.jPhase[i] + t * 0.05, Math.cos(t * 0.33 + this.jPhase[i]) * 0.08);
      this.quat.setFromEuler(this.euler);
      this.mat.compose(this.pos, this.quat, this.scl);
      this.bells.setMatrixAt(i, this.mat);
    }
    this.bells.instanceMatrix.needsUpdate = true;
    this.bellMat.opacity = 0.8 * this.fade;

    this.spawnAcc += dt * 55;
    while (this.spawnAcc >= 1) { this.spawnAcc -= 1; this.spawnTentacle((Math.floor(t * 7) + Math.floor(Math.random() * N_JELLY)) % N_JELLY); }
    for (let i = 0; i < N_TENT; i++) {
      if (this.pLife[i] <= 0) continue;
      this.pLife[i] -= dt;
      this.pPos[i * 3] += this.pVel[i * 3] * dt;
      this.pPos[i * 3 + 1] += this.pVel[i * 3 + 1] * dt;
      this.pPos[i * 3 + 2] += this.pVel[i * 3 + 2] * dt;
      this.pVel[i * 3 + 1] = Math.max(this.pVel[i * 3 + 1], -0.9);
    }
    this.tentGeo.attributes.position.needsUpdate = true;
    this.colAttr.needsUpdate = true;
    const la = this.lifeAttr.array as Float32Array;
    for (let i = 0; i < N_TENT; i++) la[i] = this.pMax[i] > 0 ? Math.max(0, this.pLife[i] / this.pMax[i]) : 0;
    this.lifeAttr.needsUpdate = true;
    (this.tentMat.uniforms.uTime as THREE.IUniform).value = t;
    (this.tentMat.uniforms.uFade as THREE.IUniform).value = this.fade;
    (this.plankMat.uniforms.uTime as THREE.IUniform).value = t;
    (this.plankMat.uniforms.uFade as THREE.IUniform).value = this.fade;

    this.ringT += dt;
    if (this.ringT > 18) this.ringT = 0;
    const rt = this.ringT / 18;
    const rs = 6 + rt * 110;
    this.ring.scale.set(rs, rs, rs);
    this.ringMat.opacity = (1 - rt) * 0.5 * this.fade;
  }

  debug() {
    return {
      active: this.wasActive, visible: this.group.visible,
      jelly: N_JELLY, gathered: this.gathered, near: this.nearWater,
      tod: +this.game.gfx.timeOfDay.toFixed(2), fade: +this.fade.toFixed(2),
    };
  }
}

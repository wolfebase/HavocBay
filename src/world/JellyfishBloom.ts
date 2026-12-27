/**
 * Jellyfish bloom over the bay at 01:00-04:00 in clear weather (or a forced
 * 3 min via start()): 48 instanced glowing jellyfish drift in five tight
 * clusters south of the pier in one ShaderMaterial draw, leaving faint
 * light trails in one Points pool. DO: launch a net from the pier rail and
 * work 3 marked jellyfish in 90 s for PAY.gig; shooting a jellyfish bursts
 * it into a 20 m glow ring. Distinct from Biolume (19:00-05:30, net at the
 * waterline).
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { PAY } from '../systems/Bank';
import { inst, type InstHandle } from '../render/SharedInst';

const N_JELLY = 48;
const N_TRAIL = 160;
const CX = 262, CZ = 700;
// Same five clusters as Biolume: open water between them, pier axis clear.
const CLUSTERS: [number, number][] = [[-88, 38], [-42, 82], [52, 68], [88, -18], [-68, -52]];
const START = 1, END = 4, MAX_DIST = 600;
const SESSION_S = 90, TARGETS = 3, CATCH_HOLD = 2;
const PALETTE = [0x33e0ff, 0x2effc8, 0xff5fd0, 0x9a6bff, 0x4fd8ff, 0xff9a3d, 0x7dff5f];
const RAIL = { x: 262, y: 1.2, z: 618 };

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
  const bell = new THREE.SphereGeometry(1, 14, 9, 0, Math.PI * 2, 0, Math.PI * 0.55).scale(1, 0.8, 1).toNonIndexed();
  const skirt = new THREE.CylinderGeometry(0.9, 1.2, 0.45, 14, 1, true).translate(0, -0.3, 0).toNonIndexed();
  const merged = mergeGeometries([bell, skirt], false);
  return merged ?? bell;
}

export class JellyfishBloom implements System {
  static anchor = { x: CX, z: CZ, r: 180 };
  private group = new THREE.Group();
  private bells!: THREE.InstancedMesh;
  private bellMat!: THREE.ShaderMaterial;
  private trails!: THREE.Points;
  private trailMat!: THREE.ShaderMaterial;
  private trailGeo!: THREE.BufferGeometry;
  private rings: InstHandle[] = [];
  private burstRing!: InstHandle;
  private hud: HTMLDivElement | null = null;
  private hudText = '';

  private bx = new Float32Array(N_JELLY); private bz = new Float32Array(N_JELLY);
  private cx = new Float32Array(N_JELLY); private cy = new Float32Array(N_JELLY); private cz = new Float32Array(N_JELLY);
  private phase = new Float32Array(N_JELLY); private speed = new Float32Array(N_JELLY);
  private scale = new Float32Array(N_JELLY); private water = new Float32Array(N_JELLY);
  private burstCd = new Float32Array(N_JELLY); private col = new Float32Array(N_JELLY * 3);

  private tPos = new Float32Array(N_TRAIL * 3); private tVel = new Float32Array(N_TRAIL * 3);
  private tLife = new Float32Array(N_TRAIL); private tMax = new Float32Array(N_TRAIL);
  private tCol = new Float32Array(N_TRAIL * 3); private tPhase = new Float32Array(N_TRAIL);
  private tCursor = 0; private spawnAcc = 0;

  private targets: number[] = [-1, -1, -1];
  private linger = new Float32Array(TARGETS);
  private sessionLeft = 0; private caught = 0; private bursts = 0;
  private elapsed = 0; private fade = 0; private wasActive = false; private announced = false;
  private forcedUntil = -1; private burstLeft = 0; private burstPos = new THREE.Vector3();

  private mat = new THREE.Matrix4(); private quat = new THREE.Quaternion();
  private euler = new THREE.Euler(); private pos = new THREE.Vector3(); private scl = new THREE.Vector3();
  private tmpCol = new THREE.Color();

  constructor(private game: Game) {
    (game as any).jellyfishBloom = this;
    const g = game; const rng = mulberry32(20261220);
    for (let i = 0; i < N_TRAIL; i++) { this.tPos[i * 3 + 1] = -999; this.tPhase[i] = rng(); }
    for (let i = 0; i < N_JELLY; i++) {
      const c = CLUSTERS[i % CLUSTERS.length];
      const a = rng() * Math.PI * 2; const r = Math.sqrt(rng()) * 26;
      this.bx[i] = CX + c[0] + Math.cos(a) * r; this.bz[i] = CZ + c[1] + Math.sin(a) * r * 0.8;
      this.cx[i] = this.bx[i]; this.cz[i] = this.bz[i];
      this.phase[i] = rng() * Math.PI * 2; this.speed[i] = 0.4 + rng() * 0.9;
      this.scale[i] = 0.7 + rng() * 1.1;
      try { const w = g.city.waterLevel(this.bx[i], this.bz[i]); this.water[i] = typeof w === 'number' && Number.isFinite(w) ? w : -0.6; }
      catch { this.water[i] = -0.6; }
      this.tmpCol.setHex(PALETTE[i % PALETTE.length]);
      this.col[i * 3] = this.tmpCol.r; this.col[i * 3 + 1] = this.tmpCol.g; this.col[i * 3 + 2] = this.tmpCol.b;
    }
    this.buildBells(); this.buildTrails();
    for (let k = 0; k < TARGETS; k++) {
      const h = inst.add('ring', { x: CX, y: 0, z: CZ, scale: 3, color: 0xffd23f, owner: this.group });
      h.setVisible(false); this.rings.push(h);
    }
    this.burstRing = inst.add('ring', { x: CX, y: 0, z: CZ, scale: 20, color: 0x66ffff, owner: this.group });
    this.burstRing.setVisible(false);
    this.group.name = 'jellyfish-bloom'; this.group.visible = false;
    g.gfx.scene.add(this.group);
    try {
      const host = g.hud?.region('tc');
      if (host) {
        const d = document.createElement('div');
        d.style.cssText = 'padding:4px 10px;font:600 13px system-ui;color:#bffcff;background:rgba(2,30,38,.72);border:1px solid rgba(80,240,255,.55);border-radius:8px;display:none;pointer-events:none;letter-spacing:.04em;';
        host.appendChild(d); this.hud = d;
      }
    } catch { /* HUD is optional */ }
    g.bus.on('shot', (e) => { if (e.byPlayer) this.onShot(e.from, e.to); });
  }

  /** Force the bloom on for 3 real minutes (test / cheat friendly). */
  start() { this.forcedUntil = this.game.time + 180; }

  private isWindow(): boolean {
    if (this.game.time < this.forcedUntil) return true;
    const tod = this.game.gfx.timeOfDay;
    if (tod < START || tod >= END) return false;
    const wx: any = (this.game as any).weather;
    const name: string = wx?.name ?? 'clear';
    return (name === 'clear' || name === 'overcast') && (wx?.cur?.rain ?? 0) < 0.25;
  }

  private buildBells() {
    const geo = bellGeometry();
    const phaseAttr = new Float32Array(N_JELLY); const colAttr = new Float32Array(N_JELLY * 3);
    for (let i = 0; i < N_JELLY; i++) { phaseAttr[i] = this.phase[i]; colAttr.set(this.col.subarray(i * 3, i * 3 + 3), i * 3); }
    geo.setAttribute('aPhase', new THREE.InstancedBufferAttribute(phaseAttr, 1));
    geo.setAttribute('aCol', new THREE.InstancedBufferAttribute(colAttr, 3));
    this.bellMat = new THREE.ShaderMaterial({
      transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide, fog: false,
      uniforms: { uTime: { value: 0 }, uFade: { value: 0 } },
      vertexShader: `
        attribute float aPhase; attribute vec3 aCol;
        uniform float uTime; varying vec3 vCol; varying float vRim; varying float vPulse;
        void main() {
          vCol = aCol;
          vPulse = 0.5 + 0.5 * sin(uTime * 1.7 + aPhase);
          vec4 mv = modelViewMatrix * instanceMatrix * vec4(position, 1.0);
          vec3 nrm = normalize(mat3(instanceMatrix) * normal);
          vRim = 1.0 - abs(dot(normalize(nrm), normalize(-mv.xyz / max(1.0, length(mv.xyz)))));
          gl_Position = projectionMatrix * mv;
        }`,
      fragmentShader: `
        uniform float uFade; varying vec3 vCol; varying float vRim; varying float vPulse;
        void main() {
          float a = (0.30 + 0.70 * vRim + 0.25 * vPulse) * uFade;
          if (a < 0.01) discard;
          gl_FragColor = vec4(vCol * (1.2 + 0.6 * vPulse), a);
        }`,
    });
    this.bells = new THREE.InstancedMesh(geo, this.bellMat, N_JELLY);
    this.bells.name = 'jellyfish-bloom-bells'; this.bells.frustumCulled = false;
    this.bells.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.group.add(this.bells);
  }

  private buildTrails() {
    this.trailGeo = new THREE.BufferGeometry();
    this.trailGeo.setAttribute('position', new THREE.BufferAttribute(this.tPos, 3).setUsage(THREE.DynamicDrawUsage));
    this.trailGeo.setAttribute('aPhase', new THREE.BufferAttribute(this.tPhase, 1));
    this.trailGeo.setAttribute('aCol', new THREE.BufferAttribute(this.tCol, 3).setUsage(THREE.DynamicDrawUsage));
    this.trailGeo.setAttribute('aLife', new THREE.BufferAttribute(this.tLife, 1).setUsage(THREE.DynamicDrawUsage));
    this.trailMat = new THREE.ShaderMaterial({
      transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, fog: false,
      uniforms: { uFade: { value: 0 } },
      vertexShader: `
        attribute float aPhase; attribute vec3 aCol; attribute float aLife;
        varying vec3 vCol; varying float vA;
        void main() {
          vCol = aCol; vA = clamp(aLife, 0.0, 1.0);
          vec4 mv = modelViewMatrix * vec4(position, 1.0);
          gl_PointSize = clamp((2.0 + 4.0 * (1.0 - vA)) * 130.0 / max(1.0, -mv.z), 1.0, 22.0);
          gl_Position = projectionMatrix * mv;
        }`,
      fragmentShader: `
        uniform float uFade; varying vec3 vCol; varying float vA;
        void main() {
          float d = length(gl_PointCoord - 0.5);
          if (d > 0.5) discard;
          gl_FragColor = vec4(vCol, smoothstep(0.5, 0.08, d) * vA * uFade);
        }`,
    });
    this.trails = new THREE.Points(this.trailGeo, this.trailMat);
    this.trails.name = 'jellyfish-bloom-trails'; this.trails.frustumCulled = false; this.trails.renderOrder = 4;
    this.group.add(this.trails);
  }

  private respawn(j: number) {
    const c = CLUSTERS[j % CLUSTERS.length];
    const a = Math.random() * Math.PI * 2; const r = Math.sqrt(Math.random()) * 26;
    this.bx[j] = CX + c[0] + Math.cos(a) * r; this.bz[j] = CZ + c[1] + Math.sin(a) * r * 0.8;
    try { const w = this.game.city.waterLevel(this.bx[j], this.bz[j]); this.water[j] = typeof w === 'number' && Number.isFinite(w) ? w : -0.6; }
    catch { this.water[j] = -0.6; }
    this.cx[j] = this.bx[j]; this.cz[j] = this.bz[j];
  }

  private spawnTrail(j: number, burst: boolean) {
    for (let k = 0; k < N_TRAIL; k++) {
      this.tCursor = (this.tCursor + 1) % N_TRAIL;
      if (this.tLife[this.tCursor] <= 0) break;
      if (k === N_TRAIL - 1) return;
    }
    const s = this.tCursor;
    const a = Math.random() * Math.PI * 2; const rr = burst ? Math.random() * 3 : Math.random() * 1.2;
    this.tPos[s * 3] = this.cx[j] + Math.cos(a) * rr;
    this.tPos[s * 3 + 1] = this.cy[j] + (burst ? Math.random() * 1.5 : 0);
    this.tPos[s * 3 + 2] = this.cz[j] + Math.sin(a) * rr;
    this.tVel[s * 3] = (burst ? Math.cos(a) * 3 : Math.cos(a) * 0.4) + Math.sin(this.elapsed + j) * 0.2;
    this.tVel[s * 3 + 1] = burst ? 1.2 + Math.random() * 1.6 : -0.35 - Math.random() * 0.25;
    this.tVel[s * 3 + 2] = (burst ? Math.sin(a) * 3 : Math.sin(a) * 0.4) + Math.cos(this.elapsed + j) * 0.2;
    this.tLife[s] = this.tMax[s] = burst ? 0.8 + Math.random() * 0.7 : 1.2 + Math.random() * 1.1;
    this.tCol[s * 3] = this.col[j * 3]; this.tCol[s * 3 + 1] = this.col[j * 3 + 1]; this.tCol[s * 3 + 2] = this.col[j * 3 + 2];
  }

  private pickTargets() {
    const p = this.game.player.position;
    const order: number[] = [];
    for (let j = 0; j < N_JELLY; j++) if (this.burstCd[j] <= 0) order.push(j);
    order.sort((a, b) => ((this.cx[a] - p.x) ** 2 + (this.cz[a] - p.z) ** 2) - ((this.cx[b] - p.x) ** 2 + (this.cz[b] - p.z) ** 2));
    for (let k = 0; k < TARGETS; k++) { this.targets[k] = order[k] ?? -1; this.linger[k] = 0; }
  }

  private startSession() {
    this.sessionLeft = SESSION_S; this.caught = 0;
    this.pickTargets();
    this.game.bus.emit('toast', { big: 'JELLYFISH NET LAUNCHED', small: `Work ${TARGETS} marked jellyfish in ${SESSION_S} s - hold by each one` });
  }

  private endSession(paid: boolean) {
    if (paid) {
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'jellyfish net' });
      this.game.bus.emit('toast', { big: `BLOOM NET +${PAY.gig} DOLLARS`, small: `${TARGETS} jellyfish gently netted` });
    } else if (this.caught > 0) {
      this.game.bus.emit('toast', { big: 'NET RUN OVER', small: `Only ${this.caught} of ${TARGETS} caught` });
    }
    this.sessionLeft = 0; this.caught = 0;
    for (const h of this.rings) h.setVisible(false);
  }

  private onShot(from: THREE.Vector3, to: THREE.Vector3) {
    if (!this.wasActive || this.burstCd.length === 0) return;
    const ab = { x: to.x - from.x, y: to.y - from.y, z: to.z - from.z };
    const len2 = ab.x * ab.x + ab.y * ab.y + ab.z * ab.z;
    if (len2 < 0.01) return;
    for (let j = 0; j < N_JELLY; j++) {
      if (this.burstCd[j] > 0) continue;
      const t = Math.max(0, Math.min(1, ((this.cx[j] - from.x) * ab.x + (this.cy[j] - from.y) * ab.y + (this.cz[j] - from.z) * ab.z) / len2));
      const dx = from.x + ab.x * t - this.cx[j], dy = from.y + ab.y * t - this.cy[j], dz = from.z + ab.z * t - this.cz[j];
      if (dx * dx + dy * dy + dz * dz < 49) {
        this.burstCd[j] = 20; this.bursts++;
        this.burstPos.set(this.cx[j], Math.max(this.water[j], -0.5) + 0.2, this.cz[j]);
        this.burstLeft = 10;
        for (let n = 0; n < 40; n++) this.spawnTrail(j, true);
        this.tmpCol.setRGB(this.col[j * 3], this.col[j * 3 + 1], this.col[j * 3 + 2]);
        this.burstRing.setColor(this.tmpCol.getHex());
        this.burstRing.set(this.burstPos.x, this.burstPos.y, this.burstPos.z, 20);
        this.burstRing.setVisible(true);
        this.game.shake += 0.01;
        this.game.bus.emit('toast', { big: 'STUNG!', small: 'The jellyfish bursts into a ring of light' });
        this.respawn(j);
        if (this.targets.includes(j)) this.pickTargets();
        break;
      }
    }
  }

  update(dt: number) {
    if (dt <= 0) return;
    const g = this.game;
    const cam = g.gfx.camera.position;
    const near = Math.hypot(cam.x - CX, cam.z - CZ) < MAX_DIST;
    const active = this.isWindow() && near;
    this.fade += ((active ? 1 : 0) - this.fade) * Math.min(1, dt * 1.5);
    if (this.fade < 0.02) {
      if (this.group.visible) this.group.visible = false;
      if (this.hud) { this.hud.style.display = 'none'; this.hudText = ''; }
      if (this.sessionLeft > 0) this.endSession(false);
      this.wasActive = false;
      return;
    }
    if (!this.wasActive) {
      this.wasActive = true;
      if (!this.announced) {
        this.announced = true;
        g.bus.emit('toast', { big: 'JELLYFISH BLOOM', small: 'The bay glows 01:00-04:00 - launch a net from the pier rail' });
      }
    }
    this.group.visible = true;
    this.elapsed += dt;
    for (let j = 0; j < N_JELLY; j++) if (this.burstCd[j] > 0) this.burstCd[j] -= dt;

    // Session timing and offers.
    const inter: any = (g as any).interact;
    const p = g.player.position;
    if (this.sessionLeft > 0) {
      this.sessionLeft -= dt;
      if (this.sessionLeft <= 0) { this.endSession(false); }
      else if (inter) {
        let best = -1, bestD = 1e9;
        for (let k = 0; k < TARGETS; k++) {
          const j = this.targets[k]; if (j < 0) continue;
          const d = Math.hypot(p.x - this.cx[j], p.z - this.cz[j]);
          if (d < 20) this.linger[k] = 0; else { this.linger[k] += dt; if (this.linger[k] > 12) { this.targets[k] = -1; this.linger[k] = 0; } }
          if (d < bestD) { bestD = d; best = k; }
        }
        if (this.targets.includes(-1)) this.pickTargets();
        const k = best >= 0 ? best : 0;
        const j = this.targets[k];
        if (j >= 0 && !g.player.vehicle) {
          const near = Math.hypot(p.x - this.cx[j], p.z - this.cz[j]) < 6;
          inter.offer({ id: 'jellyfish-net', x: this.cx[j], y: Math.max(this.water[j], -0.5) + 0.5, z: this.cz[j], r: 6, priority: 6, hold: near ? CATCH_HOLD : 0,
            label: `Work the net - jellyfish ${this.caught + 1}/${TARGETS} (${Math.ceil(this.sessionLeft)}s)`, act: () => this.catchOne(j) });
        }
        for (let k2 = 0; k2 < TARGETS; k2++) {
          const jj = this.targets[k2];
          if (jj >= 0) { this.rings[k2].set(this.cx[jj], Math.max(this.water[jj], -0.5) + 0.15, this.cz[jj], 2.6 + Math.sin(this.elapsed * 3 + k2) * 0.3); this.rings[k2].setVisible(true); }
          else this.rings[k2].setVisible(false);
        }
      }
    } else if (inter && !g.player.vehicle && Math.hypot(p.x - RAIL.x, p.z - RAIL.z) < 8) {
      inter.offer({ id: 'jellyfish-launch', x: RAIL.x, y: RAIL.y, z: RAIL.z, r: 8, priority: 5, label: 'Launch net - catch 3 jellyfish for 90 s', act: () => this.startSession() });
    }
    if (this.hud) {
      const txt = this.sessionLeft > 0 ? `JELLYFISH NET ${this.caught}/${TARGETS} - ${Math.ceil(this.sessionLeft)}s` : '';
      if (txt !== this.hudText) {
        this.hudText = txt;
        this.hud.style.display = txt ? 'block' : 'none';
        if (txt) this.hud.textContent = txt;
      }
    }

    // Jelly drift + pulse (120 instances, no allocation).
    for (let j = 0; j < N_JELLY; j++) {
      const pulse = (Math.sin(this.phase[j] + this.elapsed * 1.7) * 0.5 + 0.5) ** 2;
      this.cx[j] = this.bx[j] + Math.sin(this.elapsed * this.speed[j] + this.phase[j]) * 2.8;
      this.cz[j] = this.bz[j] + Math.cos(this.elapsed * this.speed[j] * 0.8 + this.phase[j] * 1.7) * 2.8;
      this.cy[j] = this.water[j] + 0.55 + Math.sin(this.phase[j] + this.elapsed * 1.7) * 0.28;
      const s = this.scale[j];
      this.pos.set(this.cx[j], this.cy[j], this.cz[j]);
      this.scl.set(s * (1 + 0.24 * pulse), s * (1 - 0.2 * pulse), s * (1 + 0.24 * pulse));
      this.euler.set(Math.sin(this.elapsed * 0.4 + this.phase[j]) * 0.08, this.phase[j] + this.elapsed * 0.05, Math.cos(this.elapsed * 0.33 + this.phase[j]) * 0.08);
      this.quat.setFromEuler(this.euler);
      this.mat.compose(this.pos, this.quat, this.scl);
      this.bells.setMatrixAt(j, this.mat);
    }
    this.bells.instanceMatrix.needsUpdate = true;
    this.bellMat.uniforms.uTime.value = this.elapsed;
    this.bellMat.uniforms.uFade.value = this.fade;

    // Burst ring fades over 10 s, growing to 20 m.
    if (this.burstLeft > 0) {
      this.burstLeft -= dt;
      const k = 1 - Math.max(0, this.burstLeft) / 10;
      this.burstRing.set(this.burstPos.x, this.burstPos.y, this.burstPos.z, 4 + k * 16);
      if (this.burstLeft <= 0) this.burstRing.setVisible(false);
    }

    // Light trails.
    this.spawnAcc += dt * 28;
    while (this.spawnAcc >= 1) { this.spawnAcc -= 1; this.spawnTrail(Math.floor(Math.random() * N_JELLY), false); }
    for (let i = 0; i < N_TRAIL; i++) {
      if (this.tLife[i] <= 0) continue;
      this.tLife[i] -= dt;
      this.tPos[i * 3] += this.tVel[i * 3] * dt;
      this.tPos[i * 3 + 1] += this.tVel[i * 3 + 1] * dt;
      this.tPos[i * 3 + 2] += this.tVel[i * 3 + 2] * dt;
      const a = this.trailGeo.attributes.aLife.array as Float32Array;
      a[i] = this.tMax[i] > 0 ? Math.max(0, this.tLife[i] / this.tMax[i]) : 0;
      if (this.tLife[i] <= 0) this.tPos[i * 3 + 1] = -999;
    }
    this.trailGeo.attributes.position.needsUpdate = true;
    this.trailGeo.attributes.aCol.needsUpdate = true;
    this.trailGeo.attributes.aLife.needsUpdate = true;
    this.trailMat.uniforms.uFade.value = this.fade;
  }

  private catchOne(j: number) {
    if (this.sessionLeft <= 0 || !this.targets.includes(j)) return;
    this.caught++;
    for (let n = 0; n < 14; n++) this.spawnTrail(j, true);
    g_toast(this.game, `NETTED ${this.caught}/${TARGETS}`, this.caught >= TARGETS ? 'The bloom shivers - haul paid' : 'Gently held - on to the next one');
    this.respawn(j);
    if (this.caught >= TARGETS) this.endSession(true);
    else this.pickTargets();
  }

  debug() {
    return {
      active: this.wasActive, visible: this.group.visible,
      jellyfish: N_JELLY, caught: this.caught, session: this.sessionLeft > 0,
      bursts: this.bursts, tod: +this.game.gfx.timeOfDay.toFixed(2),
    };
  }

  dispose() {
    this.group.visible = false;
    this.game.gfx.scene.remove(this.group);
    this.bells.geometry.dispose(); this.bellMat.dispose();
    this.trailGeo.dispose(); this.trailMat.dispose();
    for (const h of this.rings) h.remove();
    this.burstRing.remove();
    if (this.hud) { this.hud.remove(); this.hud = null; }
    delete (this.game as any).jellyfishBloom;
  }
}

function g_toast(g: Game, big: string, small: string) { g.bus.emit('toast', { big, small }); }

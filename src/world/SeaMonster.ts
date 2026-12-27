/**
 * S154 — The bay squid. Every 25 real minutes (first one shortly after load),
 * daytime 10:00–18:00 and in calm water only, a 45 m squid rises off the beach
 * at (320, -2, 780), surfaces for 90 s with an ink plume, reaches its tentacles
 * toward the shore and sinks again. Photo run from the pier camera post and a
 * harpoon interaction from boats. Mantle one merged mesh, tentacles one
 * InstancedMesh, ink one Points pool — 3 draws plus the camera post.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { mats } from '../render/Mats';

const SQ_X = 320, SQ_Z = 780;
const POST_X = 262, POST_Z = 640;
const START = 10, END = 18, MAX_DIST = 600;
const RISE_T = 10, SURFACE_T = 90, SINK_T = 10, PERIOD = 1500;
const INK_N = 800, TENT_N = 8;
const PHOTO_COST = 10, PHOTO_TIME = 60, PHOTO_SHOTS = 3;

function paint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex);
  const n = g.attributes.position.count;
  const a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}

function mantleGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  // Segmented mantle: fat head at -Z (shore side) tapering to a point at +Z.
  const seg = [[-20, 3.1, 2.6], [-15, 4.6, 3.8], [-9, 5.2, 4.4], [-2, 5.4, 4.5], [5, 4.9, 4.0], [12, 3.8, 3.0], [19, 2.3, 1.8], [25, 0.9, 0.8]];
  for (let i = 0; i < seg.length; i++) {
    const [z, r, len] = seg[i];
    const col = i < 2 ? 0x7a4a8c : i < 5 ? 0x9a5aa8 : 0xb07ab0;
    parts.push(paint(new THREE.SphereGeometry(1, 16, 12).scale(r, r * 0.92, len), col));
    parts.push(paint(new THREE.SphereGeometry(1, 14, 10).scale(r * 0.94, r * 0.5, len * 0.95).translate(0, -r * 0.45, 0), 0xd8c8e0));
  }
  // Dorsal fin ridge along the back.
  for (let i = 0; i < 5; i++) parts.push(paint(new THREE.ConeGeometry(0.7, 2.6 - i * 0.3, 6).translate(0, 4.4 - i * 0.15, -12 + i * 6), 0x6a3a7c));
  // Eyes on the head.
  for (const s of [-1, 1]) parts.push(paint(new THREE.SphereGeometry(0.85, 10, 8).translate(s * 2.2, 1.2, -21.5), 0xffe08a));
  // Siphon tube under the head.
  parts.push(paint(new THREE.CylinderGeometry(0.55, 0.8, 4, 8).rotateX(Math.PI / 2.3).translate(0, -2.2, -20), 0xc8b0d0));
  // Side fins.
  for (const s of [-1, 1]) parts.push(paint(new THREE.ConeGeometry(1.4, 6, 6).scale(0.35, 1, 1).rotateZ(s * 1.05).translate(s * 3.4, -0.4, -16), 0x8a4a9c));
  return mergeGeometries(parts, false)!;
}

function tentacleGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  parts.push(paint(new THREE.CylinderGeometry(0.42, 0.13, 16, 7).translate(0, -8, 0), 0x9a5aa8));
  parts.push(paint(new THREE.SphereGeometry(0.45, 8, 6).translate(0, -15.8, 0), 0x6a3a7c));
  return mergeGeometries(parts, false)!;
}

export class SeaMonster implements System {
  readonly position = new THREE.Vector3(SQ_X, -14, SQ_Z);
  private phase: 'hidden' | 'rise' | 'surface' | 'sink' = 'hidden';
  private phaseT = 0;
  private nextAt = 0;
  private mantle!: THREE.Mesh;
  private tents!: THREE.InstancedMesh;
  private ink!: THREE.Points;
  private inkGeo!: THREE.BufferGeometry;
  private inkPos = new Float32Array(INK_N * 3);
  private inkVel = new Float32Array(INK_N * 3);
  private inkLife = new Float32Array(INK_N);
  private inkMax = new Float32Array(INK_N);
  private inkSize = new Float32Array(INK_N);
  private inkDat = new Float32Array(INK_N * 2);
  private inkFree = new Int32Array(INK_N);
  private inkTop = INK_N;
  private inkAlive = 0;
  private inkAcc = 0;
  private hint: HTMLDivElement;
  private shots = 0;
  private hits = 0;
  private photoT = 0;
  private photoOn = false;
  private aim = 0;
  private shotCd = 0;
  private harpoonCd = 0;
  private harpoons = 0;
  private emerges = 0;
  private mat = new THREE.Matrix4();
  private quat = new THREE.Quaternion();
  private euler = new THREE.Euler();
  private pos = new THREE.Vector3();
  private scl = new THREE.Vector3(1, 1, 1);

  constructor(private game: Game) {
    (game as any).seaMonster = this;
    this.nextAt = game.time + 20;
    for (let i = 0; i < INK_N; i++) { this.inkFree[i] = INK_N - 1 - i; this.inkPos[i * 3 + 1] = -999; }
    const mantleMat = mats.std({ vertexColors: true, roughness: 0.5, metalness: 0.05, flatShading: true });
    this.mantle = new THREE.Mesh(mantleGeometry(), mantleMat);
    this.mantle.name = 'sea-monster-mantle';
    this.mantle.frustumCulled = false;
    this.mantle.visible = false;
    this.mantle.castShadow = false;
    game.gfx.scene.add(this.mantle);
    this.tents = new THREE.InstancedMesh(tentacleGeometry(), mats.std({ vertexColors: true, roughness: 0.55, flatShading: true }), TENT_N);
    this.tents.name = 'sea-monster-tentacles';
    this.tents.frustumCulled = false;
    this.tents.visible = false;
    this.tents.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    for (let i = 0; i < TENT_N; i++) this.tents.setMatrixAt(i, this.mat.makeScale(0.001, 1, 0.001).setPosition(0, -999, 0));
    game.gfx.scene.add(this.tents);
    this.buildInk();
    this.buildPost();
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#e8b0ff;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center;white-space:pre-line';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
  }

  debug() {
    return {
      active: this.phase !== 'hidden', visible: this.mantle.visible, phase: this.phase,
      x: SQ_X, z: SQ_Z, shots: this.shots, hits: this.hits, photo: this.photoOn,
      harpoons: this.harpoons, emerges: this.emerges, ink: this.inkAlive,
      nextIn: this.phase === 'hidden' ? +(this.nextAt - this.game.time).toFixed(1) : 0,
      tod: +this.game.gfx.timeOfDay.toFixed(2),
    };
  }

  /** Force an emergence now (cheat / QA). Returns false outside the day window. */
  start(): boolean {
    const tod = this.game.gfx.timeOfDay;
    if (tod < START || tod >= END) return false;
    this.begin();
    return true;
  }

  private waterY(): number {
    try { const y = this.game.city.waterLevel(SQ_X, SQ_Z); if (y !== null && Number.isFinite(y)) return y; } catch {}
    return -0.6;
  }

  private calm(): boolean {
    const wx = (this.game as any).weather?.cur as { rain?: number; storm?: number } | undefined;
    if (!wx) return true;
    return (wx.rain ?? 0) < 0.3 && (wx.storm ?? 0) < 0.15;
  }

  private begin() {
    this.phase = 'rise'; this.phaseT = 0; this.emerges++;
    this.game.bus.emit('toast', { big: 'SOMETHING HUGE', small: 'A 45 m squid is rising off the beach — camera post at the pier' });
  }

  private buildInk() {
    this.inkGeo = new THREE.BufferGeometry();
    this.inkGeo.setAttribute('position', new THREE.BufferAttribute(this.inkPos, 3).setUsage(THREE.DynamicDrawUsage));
    this.inkGeo.setAttribute('aDat', new THREE.BufferAttribute(this.inkDat, 2).setUsage(THREE.DynamicDrawUsage));
    const mat = new THREE.ShaderMaterial({
      uniforms: { uPR: { value: 1 } },
      vertexShader: `
        attribute vec2 aDat; uniform float uPR; varying float vLife;
        void main(){ vLife = aDat.x;
          vec4 mv = modelViewMatrix * vec4(position, 1.0);
          gl_Position = projectionMatrix * mv;
          gl_PointSize = clamp(aDat.y * uPR * 240.0 / max(1.0, -mv.z), 1.0, 46.0); }`,
      fragmentShader: `
        varying float vLife;
        void main(){
          if (vLife < 0.02) discard;
          float d = length(gl_PointCoord - 0.5) * 2.0;
          float a = smoothstep(1.0, 0.15, d) * 0.75 * (0.35 + 0.65 * vLife);
          gl_FragColor = vec4(vec3(0.05, 0.03, 0.10), a); }`,
      transparent: true, depthWrite: false, fog: false,
    });
    this.ink = new THREE.Points(this.inkGeo, mat);
    this.ink.name = 'sea-monster-ink';
    this.ink.frustumCulled = false;
    this.ink.renderOrder = 7;
    this.ink.visible = false;
    this.game.gfx.scene.add(this.ink);
  }

  private spawnInk(count: number, spread: number, up: number) {
    const wy = this.waterY();
    for (let n = 0; n < count; n++) {
      if (this.inkTop <= 0) return;
      const i = this.inkFree[--this.inkTop];
      const a = Math.random() * Math.PI * 2, r = Math.random() * spread;
      this.inkPos[i * 3] = SQ_X + Math.cos(a) * r;
      this.inkPos[i * 3 + 1] = wy + 0.4 + Math.random() * 0.8;
      this.inkPos[i * 3 + 2] = SQ_Z + Math.sin(a) * r;
      this.inkVel[i * 3] = Math.cos(a) * (1 + Math.random() * 3);
      this.inkVel[i * 3 + 1] = up * (0.5 + Math.random() * 0.9);
      this.inkVel[i * 3 + 2] = Math.sin(a) * (1 + Math.random() * 3) - 1.2;
      this.inkLife[i] = this.inkMax[i] = 1.6 + Math.random() * 2.2;
      this.inkSize[i] = 1.2 + Math.random() * 1.6;
      this.inkDat[i * 2] = 1; this.inkDat[i * 2 + 1] = this.inkSize[i];
    }
  }

  private updateInk(dt: number) {
    let alive = 0;
    for (let i = 0; i < INK_N; i++) {
      if (this.inkLife[i] <= 0) continue;
      this.inkLife[i] -= dt;
      if (this.inkLife[i] <= 0) {
        this.inkPos[i * 3 + 1] = -999; this.inkDat[i * 2] = 0;
        if (this.inkTop < INK_N) this.inkFree[this.inkTop++] = i;
        continue;
      }
      alive++;
      this.inkVel[i * 3 + 1] -= 3.2 * dt;
      const damp = Math.max(0, 1 - 1.1 * dt);
      this.inkVel[i * 3] *= damp; this.inkVel[i * 3 + 1] *= damp; this.inkVel[i * 3 + 2] *= damp;
      this.inkPos[i * 3] += this.inkVel[i * 3] * dt;
      this.inkPos[i * 3 + 1] += this.inkVel[i * 3 + 1] * dt;
      this.inkPos[i * 3 + 2] += this.inkVel[i * 3 + 2] * dt;
      if (this.inkPos[i * 3 + 1] < -0.2) this.inkPos[i * 3 + 1] = -0.2;
      this.inkDat[i * 2] = this.inkLife[i] / this.inkMax[i];
      this.inkDat[i * 2 + 1] = this.inkSize[i];
    }
    this.inkAlive = alive;
    (this.inkGeo.getAttribute('position') as THREE.BufferAttribute).needsUpdate = true;
    (this.inkGeo.getAttribute('aDat') as THREE.BufferAttribute).needsUpdate = true;
    (this.ink.material as THREE.ShaderMaterial).uniforms.uPR.value = this.game.gfx.renderer.getPixelRatio();
    this.ink.visible = alive > 0;
  }

  private buildPost() {
    const parts: THREE.BufferGeometry[] = [];
    const y = 2.0;
    parts.push(paint(new THREE.CylinderGeometry(0.14, 0.18, 2.4, 8).translate(POST_X, y + 1.2, POST_Z), 0x8a6a42));
    parts.push(paint(new THREE.BoxGeometry(1.1, 0.7, 0.6).translate(POST_X, y + 2.7, POST_Z), 0x22262e));
    parts.push(paint(new THREE.BoxGeometry(1.3, 0.8, 0.1).translate(POST_X, y + 3.6, POST_Z), 0xe8b0ff));
    for (const s of [-1, 1]) parts.push(paint(new THREE.CylinderGeometry(0.05, 0.05, 1.4, 6).rotateZ(s * 0.4).translate(s * 0.35, y + 0.7, POST_Z), 0x555a64));
    const mesh = new THREE.Mesh(mergeGeometries(parts, false)!, mats.std({ vertexColors: true, roughness: 0.7, flatShading: true }));
    mesh.name = 'sea-monster-camera-post';
    mesh.position.set(0, 0, 0);
    this.game.gfx.scene.add(mesh);
  }

  private setSquid(y: number, reach: number, t: number) {
    this.position.set(SQ_X, y, SQ_Z);
    this.mantle.position.set(SQ_X, y, SQ_Z);
    this.mantle.rotation.set(Math.sin(t * 0.5) * 0.05, 0, Math.sin(t * 0.4) * 0.04);
    this.mantle.visible = true;
    for (let i = 0; i < TENT_N; i++) {
      const a = (i / TENT_N) * Math.PI * 2;
      const sway = Math.sin(t * 1.3 + i * 1.7) * 0.14;
      const pitch = 0.25 + reach * 0.85 + Math.sin(t * 0.9 + i * 2.1) * 0.08;
      this.euler.set(pitch + sway * 0.4, a, sway, 'YXZ');
      this.quat.setFromEuler(this.euler);
      this.pos.set(SQ_X + Math.sin(a) * 1.6, y + 0.5, SQ_Z - 19 + Math.cos(a) * 1.6);
      this.mat.compose(this.pos, this.quat, this.scl);
      this.tents.setMatrixAt(i, this.mat);
    }
    this.tents.instanceMatrix.needsUpdate = true;
    this.tents.visible = true;
  }

  private endEmergence() {
    this.phase = 'hidden'; this.phaseT = 0;
    this.mantle.visible = false; this.tents.visible = false;
    this.nextAt = this.game.time + PERIOD;
    if (this.photoOn) { this.photoOn = false; this.shots = 0; this.hits = 0; }
  }

  private updatePhoto(dt: number) {
    const g = this.game, p = g.player.position;
    const nearPost = Math.hypot(p.x - POST_X, p.z - POST_Z) < 3.5 && Math.abs(p.y - 2) < 4;
    const canShoot = this.phase !== 'hidden' && !g.player.vehicle && !g.dead;
    if (this.photoOn) {
      this.photoT -= dt; this.shotCd -= dt;
      if (g.input.down('KeyA')) this.aim -= 1.3 * dt;
      if (g.input.down('KeyD')) this.aim += 1.3 * dt;
      if (!nearPost || !canShoot || this.photoT <= 0) {
        if (this.shots >= PHOTO_SHOTS) this.finishPhoto();
        else { this.photoOn = false; this.hint.style.opacity = '0'; }
      }
      if (this.photoOn && nearPost && this.shotCd <= 0 && g.input.pressed('KeyE')) {
        this.shotCd = 0.6; this.shots++;
        const want = Math.atan2(SQ_X - POST_X, SQ_Z - POST_Z);
        let d = Math.atan2(Math.sin(this.aim - want), Math.cos(this.aim - want));
        if (Math.abs(d) < 0.35) {
          this.hits++;
          g.bus.emit('toast', { big: 'IN FRAME!', small: `Shot ${this.shots}/${PHOTO_SHOTS} — the squid is on film` });
          g.bus.emit('splash', { position: new THREE.Vector3(SQ_X, this.waterY() + 1, SQ_Z), speed: 3, kind: 'squid' });
        } else g.bus.emit('toast', { big: 'MISSED IT', small: 'Aim A/D toward the squid before pressing E' });
        if (this.shots >= PHOTO_SHOTS) this.finishPhoto();
      }
      if (this.photoOn) {
        this.hint.textContent = `PHOTO RUN ${Math.ceil(this.photoT)}s — ${this.hits}/${this.shots} in frame\nA/D aim · E capture · aim ${Math.round((this.aim * 180) / Math.PI)} deg`;
        this.hint.style.opacity = '1';
      }
      return;
    }
    if (nearPost && canShoot) {
      this.hint.textContent = `E — Photo run · ${PHOTO_COST} dollars · 60 s · 3 shots, 2 in frame pays`;
      this.hint.style.opacity = '1';
      if (g.input.pressed('KeyE')) {
        if (g.player.cash < PHOTO_COST) g.bus.emit('toast', { big: 'NO CASH', small: `The photo run costs ${PHOTO_COST} dollars` });
        else {
          g.bus.emit('cash', { amount: -PHOTO_COST, reason: 'squid photo run' });
          this.photoOn = true; this.photoT = PHOTO_TIME; this.shots = 0; this.hits = 0;
          this.aim = Math.atan2(SQ_X - POST_X, SQ_Z - POST_Z);
          this.shotCd = 0.3;
          g.bus.emit('toast', { big: 'PHOTO RUN', small: 'A/D to aim, E to capture — 3 shots' });
        }
      }
      return;
    }
    this.hint.style.opacity = '0';
  }

  private finishPhoto() {
    this.photoOn = false; this.shots = 0;
    if (this.hits >= 2) {
      const pay = 150 + Math.floor(Math.random() * 201);
      this.game.bus.emit('cash', { amount: pay, reason: 'squid photo' });
      this.game.bus.emit('toast', { big: 'SQUID ON FILM!', small: `+${pay} dollars — the bay has a new legend` });
    } else this.game.bus.emit('toast', { big: 'OUT OF FRAME', small: 'The squid slips away unphotographed' });
    this.hits = 0;
    this.hint.style.opacity = '0';
  }

  private updateHarpoon() {
    if (this.phase !== 'surface') return;
    this.harpoonCd -= 1 / 60;
    const boat = (this.game as any).boating as { position?: THREE.Vector3; health?: number; damage?: (n: number) => void } | undefined;
    if (!boat?.position) return;
    const d = Math.hypot(boat.position.x - SQ_X, boat.position.z - SQ_Z);
    if (d > 25 || this.harpoonCd > 0 || !this.game.input.pressed('KeyE')) return;
    this.harpoonCd = 3;
    if (d < 20) {
      this.harpoons++;
      this.game.bus.emit('cash', { amount: 300, reason: 'squid harpoon' });
      this.game.bus.emit('toast', { big: 'HARPOON HIT!', small: '+300 dollars — you tagged the beast' });
      if (Math.random() < 0.35) {
        this.game.shake += 0.45;
        boat.damage?.(10);
        this.game.bus.emit('crime', { kind: 'squidStrike', heat: 100, position: boat.position.clone() });
        this.game.bus.emit('toast', { big: 'IT STRUCK BACK!', small: 'The squid hits your boat — 10 hull damage, +1 star' });
        this.spawnInk(60, 6, 7);
      }
    } else this.game.bus.emit('toast', { big: 'HARPOON SPLASH', small: 'Too far — get within 20 m to land it' });
  }

  update(dt: number) {
    if (dt <= 0) return;
    const g = this.game, tod = g.gfx.timeOfDay, t = g.time;
    const p = g.player.position;
    const near = Math.hypot(p.x - SQ_X, p.z - SQ_Z) < MAX_DIST;
    if (this.phase === 'hidden') {
      this.updateInk(dt);
      if (t >= this.nextAt && tod >= START && tod < END && this.calm()) this.begin();
      else if (t >= this.nextAt) this.nextAt = t + 120;
    } else {
      this.phaseT += dt;
      const wy = this.waterY();
      if (this.phase === 'rise') {
        const k = Math.min(1, this.phaseT / RISE_T);
        this.setSquid(wy - 14 + (wy + 2 - (wy - 14)) * (k * k * (3 - 2 * k)), k * 0.4, t);
        if (Math.random() < dt * 4) this.spawnInk(8, 7, 4);
        if (k >= 1) { this.phase = 'surface'; this.phaseT = 0; this.spawnInk(140, 9, 9); }
      } else if (this.phase === 'surface') {
        this.setSquid(wy + 2 + Math.sin(t * 0.8) * 0.5, 0.85 + Math.sin(t * 0.6) * 0.15, t);
        this.inkAcc += dt;
        if (this.inkAcc > 0.22) { this.inkAcc = 0; this.spawnInk(7, 6, 5); }
        const onFoot = !g.player.vehicle && !(g as any).boating;
        if (onFoot && Math.hypot(p.x - SQ_X, p.z - SQ_Z) < 15) {
          this.game.bus.emit('toast', { big: 'IT BACKS OFF', small: 'The squid melts back before you get close' });
          this.phase = 'sink'; this.phaseT = 0;
        } else if (this.phaseT >= SURFACE_T || tod < START || tod >= END) { this.phase = 'sink'; this.phaseT = 0; }
      } else {
        const k = Math.min(1, this.phaseT / SINK_T);
        this.setSquid(wy + 2 - (wy + 2 - (wy - 14)) * (k * k * (3 - 2 * k)), (1 - k) * 0.8, t);
        if (k >= 1) this.endEmergence();
      }
      if (near) g.frameBlips.push({ x: SQ_X, z: SQ_Z, color: '#c07ae8', size: 12 + Math.sin(t * 3) * 3 });
      this.updateInk(dt);
      this.updateHarpoon();
    }
    this.updatePhoto(dt);
  }
}

/**
 * S332 — The low cloud deck: 14 soft cumulus drift at 180–320 m over the grid on
 * a slow wind (src/render/CloudPuffs.ts: one draw, lit by the real sun / sky
 * at every hour, you can fly through them); a soft shadow disc is projected
 * from the real sun direction onto the streets (10 Hz), so cloud shadows
 * visibly sweep the avenues. High clouds belong to the sky (Atmosphere.ts).
 * DO: press E at a weather kiosk (12,-12 / -176,-176 / 260,340) for a 3-minute
 * shadow-chase: stand inside each blipped moving shadow for 2 s, 6 targets
 * pay 150–300 dollars (06:00–19:00). The clouds themselves are always there.
 * Draws: puffs, shadow discs, kiosk kit = 3.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { CloudPuffs } from '../render/CloudPuffs';

const N_CLOUDS = 14;
const KIOSKS: { x: number; z: number }[] = [
  { x: 12, z: -12 }, { x: -176, z: -176 }, { x: 260, z: 340 },
];
const GRID = 492;
const CHASE_SECS = 180;
const HOLD_SECS = 2;
const TARGETS = 6;
const DOMAIN = 950;

function mulberry(seed: number) {
  let a = seed >>> 0;
  return () => { a |= 0; a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = t + Math.imul(t ^ (t >>> 7), 61 | t) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
function paint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex), n = g.getAttribute('position').count, a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
function box(parts: THREE.BufferGeometry[], w: number, h: number, d: number, x: number, y: number, z: number, hex: number, ry = 0) {
  const g = new THREE.BoxGeometry(w, h, d);
  if (ry) g.rotateY(ry);
  g.translate(x, y, z);
  parts.push(paint(g, hex));
}

export class CloudDeck implements System {
  private group = new THREE.Group();
  private puffs!: CloudPuffs;
  private shadows!: THREE.InstancedMesh;
  private shadowMat!: THREE.ShaderMaterial;
  private cx = new Float32Array(N_CLOUDS);
  private cz = new Float32Array(N_CLOUDS);
  private cy = new Float32Array(N_CLOUDS);
  private cr = new Float32Array(N_CLOUDS);
  private cspd = new Float32Array(N_CLOUDS);
  private cang = new Float32Array(N_CLOUDS);
  private cph = new Float32Array(N_CLOUDS);
  private sx = new Float32Array(N_CLOUDS);
  private sz = new Float32Array(N_CLOUDS);
  private windAng = 0.5;
  private windT = 0;
  private shadowT = 0;
  private chasing = false;
  private chaseLeft = 0;
  private chased = 0;
  private targetCloud = -1;
  private targetRetry = 0;
  private holdT = 0;
  private hint: HTMLDivElement;
  private hud: HTMLDivElement;
  private lastHint = '';
  private lastHud = '';
  private wasVisible = false;
  private thin = 1;
  private mat = new THREE.Matrix4();
  private quat = new THREE.Quaternion();
  private euler = new THREE.Euler();
  private pos = new THREE.Vector3();
  private scl = new THREE.Vector3();

  constructor(private game: Game) {
    (game as any).cloudDeck = this;
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#eaf6ff;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center;white-space:pre';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'position:fixed;left:50%;bottom:132px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:20px;font-weight:700;letter-spacing:2px;color:#fff;background:rgba(10,12,20,.72);border:2px solid #7fd4ff;border-radius:10px;padding:8px 16px;pointer-events:none;opacity:0;z-index:30;text-align:center;white-space:pre';
    (document.getElementById('ui') ?? document.body).appendChild(this.hud);
    const rng = mulberry(3321);
    for (let i = 0; i < N_CLOUDS; i++) {
      this.cx[i] = -DOMAIN + rng() * DOMAIN * 2;
      this.cz[i] = -DOMAIN + rng() * DOMAIN * 2;
      this.cy[i] = 180 + rng() * 140;
      this.cr[i] = 18 + rng() * 14;
      this.cspd[i] = 2.2 + rng() * 2.8;
      this.cang[i] = (rng() - 0.5) * 0.35; // per-cloud wind wobble
      this.cph[i] = rng() * Math.PI * 2;
      this.sx[i] = this.cx[i]; this.sz[i] = this.cz[i];
    }
    this.puffs = new CloudPuffs(game.gfx.scene, N_CLOUDS, 3321);
    this.buildShadows();
    this.buildKiosks();
    this.group.visible = false;
    game.gfx.scene.add(this.group);
  }

  debug() {
    return {
      active: this.chasing, visible: this.group.visible,
      clouds: this.group.visible ? N_CLOUDS : 0, chased: this.chased,
      target: this.targetCloud, timeLeft: Math.max(0, Math.round(this.chaseLeft)),
      hour: +this.game.gfx.timeOfDay.toFixed(2),
    };
  }

  private buildShadows() {
    this.shadowMat = new THREE.ShaderMaterial({
      transparent: true, depthWrite: false, depthTest: true,
      uniforms: { uOpacity: { value: 0.32 } },
      vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }',
      fragmentShader: `varying vec2 vUv; uniform float uOpacity;
        void main(){ float d = length(vUv - 0.5) * 2.0;
          float a = smoothstep(0.95, 0.12, d) * uOpacity;
          gl_FragColor = vec4(vec3(0.08, 0.12, 0.18), a); }`,
    });
    const geo = new THREE.CircleGeometry(1, 28);
    geo.rotateX(-Math.PI / 2);
    this.shadows = new THREE.InstancedMesh(geo, this.shadowMat, N_CLOUDS);
    this.shadows.name = 'clouddeck-shadows';
    this.shadows.frustumCulled = false;
    this.shadows.renderOrder = 2;
    this.shadows.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.group.add(this.shadows);
  }

  private kioskY(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* fallback */ }
    return 0.18;
  }

  private buildKiosks() {
    const p: THREE.BufferGeometry[] = [];
    for (const k of KIOSKS) {
      const y = this.kioskY(k.x, k.z);
      box(p, 2.6, 0.18, 1.8, k.x, y + 0.09, k.z, 0x3a6a8a);
      box(p, 2.2, 1.15, 0.14, k.x, y + 0.72, k.z - 0.83, 0xdfeef8);
      box(p, 2.2, 0.32, 0.16, k.x, y + 1.36, k.z - 0.83, 0x7fd4ff);
      box(p, 0.16, 1.15, 1.6, k.x - 1.15, y + 0.58, k.z, 0x8a8f99);
      box(p, 0.16, 1.15, 1.6, k.x + 1.15, y + 0.58, k.z, 0x8a8f99);
      box(p, 3.1, 0.14, 2.3, k.x, y + 1.72, k.z, 0x8a5030);
      box(p, 1.6, 0.7, 0.14, k.x, y + 0.45, k.z + 0.83, 0xffe9b0);
    }
    const kit = new THREE.Mesh(mergeGeometries(p, false)!, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.8, metalness: 0.2 }));
    kit.name = 'clouddeck-kiosks';
    kit.frustumCulled = false;
    this.game.gfx.scene.add(kit);
  }

  private shadowOf(i: number): [number, number] {
    const sd = this.game.gfx.sunDir;
    if (sd.y > 0.12) {
      let ox = (-sd.x / sd.y) * this.cy[i];
      let oz = (-sd.z / sd.y) * this.cy[i];
      const len = Math.hypot(ox, oz);
      if (len > 120) { ox *= 120 / len; oz *= 120 / len; }
      return [this.cx[i] + ox, this.cz[i] + oz];
    }
    return [this.cx[i], this.cz[i]];
  }

  private updatePuffs(dt: number) {
    this.windT += dt;
    if (this.windT >= 25) { this.windT = 0; this.windAng = -0.9 + Math.random() * 1.8; }
    const wx = Math.sin(this.windAng), wz = Math.cos(this.windAng);
    for (let i = 0; i < N_CLOUDS; i++) {
      const a = this.windAng + this.cang[i];
      this.cx[i] += (Math.sin(a) * wx + Math.cos(a) * wz * 0.15) * this.cspd[i] * dt;
      this.cz[i] += (Math.cos(a) * wx - Math.sin(a) * wz * 0.15) * this.cspd[i] * dt;
      if (this.cx[i] > DOMAIN) this.cx[i] = -DOMAIN;
      if (this.cx[i] < -DOMAIN) this.cx[i] = DOMAIN;
      if (this.cz[i] > DOMAIN) this.cz[i] = -DOMAIN;
      if (this.cz[i] < -DOMAIN) this.cz[i] = DOMAIN;
      const bob = Math.sin(this.game.time * 0.11 + this.cph[i]) * 2.5;
      // fade in / out at the wrap edge of the deck, never pop
      const edge = (DOMAIN - Math.max(Math.abs(this.cx[i]), Math.abs(this.cz[i]))) / 160;
      this.puffs.set(i, this.cx[i], this.cy[i] + bob, this.cz[i], this.cr[i] * 1.5, Math.max(0, Math.min(1, edge)) * this.thin);
    }
    this.puffs.update(this.game.gfx);
  }

  private updateShadows() {
    for (let i = 0; i < N_CLOUDS; i++) {
      const [x, z] = this.shadowOf(i);
      this.sx[i] = x; this.sz[i] = z;
      this.euler.set(0, this.cph[i] * 0.4, 0);
      this.quat.setFromEuler(this.euler);
      const r = this.cr[i] * 1.25;
      this.scl.set(r, 1, r);
      this.mat.compose(this.pos.set(x, 0.35, z), this.quat, this.scl);
      this.shadows.setMatrixAt(i, this.mat);
    }
    this.shadows.instanceMatrix.needsUpdate = true;
  }

  private pickTarget() {
    const p = this.game.player.position;
    let best = -1, bestD = Infinity;
    for (let i = 0; i < N_CLOUDS; i++) {
      if (Math.abs(this.sx[i]) > GRID - 20 || Math.abs(this.sz[i]) > GRID - 20) continue;
      const d = Math.hypot(this.sx[i] - p.x, this.sz[i] - p.z);
      if (d < bestD) { bestD = d; best = i; }
    }
    this.targetCloud = best;
    this.holdT = 0;
    if (best < 0) this.targetRetry = 1.5;
  }

  private startChase() {
    this.chasing = true;
    this.chaseLeft = CHASE_SECS;
    this.chased = 0;
    this.updateShadows();
    this.pickTarget();
    this.game.bus.emit('toast', { big: 'SHADOW CHASE!', small: 'Stand inside the blipped shadow for 2 s. 6 shadows, 3 minutes.' });
  }

  private endChase(pay: number, big: string, small: string) {
    this.chasing = false;
    this.chaseLeft = 0;
    this.targetCloud = -1;
    this.holdT = 0;
    this.hud.style.opacity = '0';
    if (pay > 0) this.game.bus.emit('cash', { amount: pay, reason: 'Shadow chase' });
    this.game.bus.emit('toast', { big, small: small + (pay > 0 ? ` +${pay} dollars` : '') });
  }

  private setHint(text: string) {
    if (text === this.lastHint) return;
    this.lastHint = text;
    this.hint.textContent = text;
    this.hint.style.opacity = text ? '1' : '0';
  }
  private setHud(text: string, show: boolean) {
    if (show && text !== this.lastHud) { this.lastHud = text; this.hud.textContent = text; }
    this.hud.style.opacity = show ? '1' : '0';
  }

  update(dt: number) {
    if (dt <= 0) return;
    const g = this.game, p = g.player.position;
    const tod = g.gfx.timeOfDay;
    const day = tod >= 6 && tod < 19;
    let nearKiosk = Infinity;
    for (const k of KIOSKS) nearKiosk = Math.min(nearKiosk, Math.hypot(p.x - k.x, p.z - k.z));
    const show = day && (nearKiosk <= 600 || this.chasing);
    if (this.wasVisible !== show) { this.wasVisible = show; this.group.visible = show; }
    this.thin = 0.92 - 0.35 * g.gfx.dark;
    this.updatePuffs(dt);
    if (show) {
      this.shadowT -= dt;
      if (this.shadowT <= 0) { this.shadowT = 0.1; this.updateShadows(); }
      const lowSun = 1 - Math.max(0, Math.min(1, (g.gfx.night - 0.15) / 0.5));
      this.shadowMat.uniforms.uOpacity.value = 0.12 + 0.24 * lowSun * (day ? 1 : 0.4);
    }
    // Interactions / chase (on foot only).
    if (!this.chasing && day && !g.player.vehicle && !g.dead && nearKiosk < 3.5) {
      this.setHint('E — Shadow-chase (6 shadows, 3 minutes)');
      if (g.input.pressed('KeyE')) this.startChase();
    } else if (!this.chasing) this.setHint('');
    if (!this.chasing) return;
    if (g.player.vehicle || g.dead || g.player.health <= 0) { this.endChase(0, 'CHASE ABORTED', 'Back on foot to chase shadows'); return; }
    this.chaseLeft -= dt;
    if (this.chaseLeft <= 0) { this.endChase(0, 'TIME UP', `${this.chased}/6 shadows caught`); return; }
    if (this.targetCloud < 0) {
      this.targetRetry -= dt;
      this.setHud(`SHADOW CHASE  ${this.chased}/${TARGETS}  ·  ${Math.ceil(this.chaseLeft)} s\nFinding a shadow in the grid...`, true);
      if (this.targetRetry <= 0) this.pickTarget();
      return;
    }
    const i = this.targetCloud;
    if (Math.abs(this.sx[i]) > GRID || Math.abs(this.sz[i]) > GRID) {
      this.holdT = 0;
      this.pickTarget();
      this.game.bus.emit('toast', { big: 'SHADOW SLIPPED OUT', small: 'That cloud left the grid — next shadow!' });
      return;
    }
    if (g.frameBlips.length < 200) g.frameBlips.push({ x: this.sx[i], z: this.sz[i], color: '#ffd23f', size: 2 });
    const inside = Math.hypot(p.x - this.sx[i], p.z - this.sz[i]) < this.cr[i] * 0.8;
    if (inside) this.holdT += dt; else this.holdT = Math.max(0, this.holdT - dt * 2);
    this.setHud(`SHADOW CHASE  ${this.chased}/${TARGETS}  ·  ${Math.ceil(this.chaseLeft)} s\n${inside ? `IN THE SHADE ${this.holdT.toFixed(1)}/${HOLD_SECS} s` : 'Run to the blipped shadow!'}`, true);
    if (this.holdT >= HOLD_SECS) {
      this.chased++;
      if (this.chased >= TARGETS) {
        const pay = Math.min(300, 150 + Math.round(150 * (this.chaseLeft / CHASE_SECS)));
        this.endChase(pay, 'SHADOW CHAMPION!', `All 6 shadows caught with ${Math.ceil(this.chaseLeft)} s to spare`);
      } else {
        this.game.bus.emit('toast', { big: `SHADOW ${this.chased} OF ${TARGETS}!`, small: 'Next shadow is blipped' });
        this.pickTarget();
      }
    }
  }
}

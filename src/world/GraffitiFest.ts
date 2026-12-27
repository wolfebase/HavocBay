/**
 * S3832 - Neon Strip Graffiti Festival, shadow rebuild. One pink mural
 * front on the east pavement of x=164 (z -154..-92, ground y 0): six
 * walls, two scaffolds merged into one mesh, a cyan WALLS neon sign and
 * a real parked car at the kerb. The scaffold shadow is the easel: a
 * dark shade line sweeps the wall and paint only sticks while it
 * crosses a wall - a sunlit coat costs 10 s. One offer for PAY.petty
 * starts a 120 s session; 6 shaded walls pay PAY.job.
 */
import * as THREE from 'three';
import { mats } from '../render/Mats';
import { props } from '../render/PropKit';
import { inst, type InstHandle } from '../render/SharedInst';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import RAPIER from '@dimforge/rapier3d-compat';
import type { Game, System } from '../core/Game';
import { PAY } from '../systems/Bank';
import { charge } from '../core/Wallet';

const CX = 164, CZ = -123;
const WALL_X = 176.5;
const WALL_Z = [-149, -139, -129, -119, -109, -99];
const WALL_N = 6;
const SHADE_HALF = 3; // half-width (m) of the shadow band on a wall
const SHADOW_SPEED = 1.25; // m/s, ping-pong end to end in 40 s
const SESSION_LEN = 120;
const SUNLIT_PENALTY = 10;
const STALL = { x: 175.2, z: -152 };
const CAR = { x: 171.5, z: -88 };
const COLOURS = [0xff3b5c, 0xffa31a, 0x19c8ff, 0xb45cff, 0x35e08a, 0xffd23e];
const COL_HEX = ['#ff3b5c', '#ffa31a', '#19c8ff', '#b45cff', '#35e08a', '#ffd23e'];
const MOTIFS = ['SUN', 'WAVE', 'STAR', 'FISH', 'CROWN', 'SPIRAL'];

function flat(g: THREE.BufferGeometry): THREE.BufferGeometry {
  const n = g.index ? g.toNonIndexed() : g;
  n.deleteAttribute('uv');
  return n;
}
function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex), n = g.getAttribute('position').count, a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
function part(parts: THREE.BufferGeometry[], g: THREE.BufferGeometry, hex: number,
  x: number, y: number, z: number, rx = 0, ry = 0, rz = 0) {
  if (rx) g.rotateX(rx); if (ry) g.rotateY(ry); if (rz) g.rotateZ(rz);
  g.translate(x, y, z);
  parts.push(tint(flat(g), hex));
}

export class GraffitiFest implements System {
  static anchor = { x: CX, z: CZ, r: 75 };
  static spot = [152, 2, -123, 20, 164, 2, -123];
  readonly position = new THREE.Vector3(CX, 3, CZ);
  private group = new THREE.Group();
  private standing!: THREE.Mesh;
  private wallPlane!: THREE.Mesh;
  private glass!: THREE.Mesh;
  private lampHead!: THREE.Mesh;
  private shadowBand!: THREE.Mesh;
  private lampGlow!: THREE.Mesh;
  private glowMat = mats.unique({ color: 0x0a2b33, emissive: 0x19c8ff, emissiveIntensity: 1 });
  private ring!: InstHandle;
  private canvas!: HTMLCanvasElement;
  private ctx!: CanvasRenderingContext2D;
  private tex!: THREE.CanvasTexture;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private visible = false;
  private lastBandZ = NaN;
  private lastLampZ = WALL_Z[0];
  private lastGlowZ = WALL_Z[0];
  private lastGlowVis: boolean | null = null;
  private lastGlowI = NaN;
  private lastLampRot = NaN;
  private lastRingX = NaN;
  private lastRingZ = NaN;
  private lastRingVis: boolean | null = null;
  private disposed = false;
  private running = false;
  private left = 0;
  private painted = 0;
  private paintedFlags = new Array(WALL_N).fill(false);
  private lockUntil = -1e9;
  private shadowZ = WALL_Z[0];
  private shadowDir = 1;
  private lastPainted = 0;
  private wetT = 0;
  private car: import('../entities/Vehicle').Vehicle | null = null;
  private cols: RAPIER.Collider[] = [];
  private blip = { x: CX, z: CZ, color: '#19c8ff', size: 9 };

  constructor(private game: Game) {
    (game as any).graffitiFest = this;
    this.group.name = 'graffiti-fest';
    this.group.visible = false;
    this.game.gfx.scene.add(this.group);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffe9c8;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    try { this.game.hud.region('bc').appendChild(this.hud); } catch { document.body.appendChild(this.hud); }
    this.canvas = document.createElement('canvas'); this.canvas.width = 1024; this.canvas.height = 128;
    this.ctx = this.canvas.getContext('2d')!;
    this.tex = new THREE.CanvasTexture(this.canvas);
    this.tex.colorSpace = THREE.SRGBColorSpace; this.tex.anisotropy = 4;
    for (let i = 0; i < WALL_N; i++) this.drawPanel(i, 'primer');
    this.buildKit();
    this.buildProps();
    this.ring = inst.add('ring', { x: STALL.x, y: 0.06, z: STALL.z, scale: 2.6, color: 0x19c8ff, owner: this.group });
    try {
      const v = this.game.spawnVehicle('sedan', new THREE.Vector3(CAR.x, 0.9, CAR.z), Math.PI / 2, 0xff4d8f);
      v.input.handbrake = true;
      this.car = v;
    } catch { /* mural front still stands */ }
  }

  debug() {
    return {
      active: this.running, visible: this.visible, walls: WALL_N, painted: this.painted,
      left: +Math.max(0, this.left).toFixed(1), shadowZ: +this.shadowZ.toFixed(1),
      shaded: this.shadedWall(), wetLamp: this.wetT > 0, tod: +this.game.gfx.timeOfDay.toFixed(2),
    };
  }

  busy() { return this.running; }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private ringAt(x: number, z: number, vis: boolean) {
    if (vis && (x !== this.lastRingX || z !== this.lastRingZ)) {
      this.lastRingX = x; this.lastRingZ = z;
      this.ring.set(x, 0.06, z, 2.6);
    }
    if (vis !== this.lastRingVis) { this.lastRingVis = vis; this.ring.setVisible(vis); }
  }

  private shade(i: number) { return Math.abs(this.shadowZ - WALL_Z[i]) <= SHADE_HALF; }
  private shadedWall(): number { for (let i = 0; i < WALL_N; i++) if (this.shade(i)) return i; return -1; }

  private startSession() {
    if (this.disposed || this.running) return;
    if (!charge(this.game, PAY.petty, 'graffiti fest shade session')) {
      this.game.bus.emit('toast', { big: 'NOT ENOUGH CASH', small: `A shade session costs ${PAY.petty} dollars` });
      return;
    }
    for (let i = 0; i < WALL_N; i++) { this.paintedFlags[i] = false; this.drawPanel(i, 'primer'); }
    this.running = true; this.left = SESSION_LEN; this.painted = 0; this.lockUntil = -1e9;
    this.game.bus.emit('toast', { big: 'SHADE LINE', small: `120 s - paint a wall only while the shadow crosses it, 6 walls pay ${PAY.job} dollars` });
  }

  private paintWall(wi: number) {
    if (!this.running || this.paintedFlags[wi] || this.game.time < this.lockUntil) return;
    if (!this.shade(wi)) {
      this.lockUntil = this.game.time + SUNLIT_PENALTY;
      this.game.bus.emit('toast', { big: 'SUNLIT COAT', small: `Paint sticks only in the shade - 10 s penalty` });
      return;
    }
    this.paintedFlags[wi] = true; this.painted++;
    this.lastPainted = wi; this.wetT = 3.5;
    this.drawPanel(wi, 'painted');
    this.game.shake = Math.min(this.game.shake + 0.04, 0.1);
    if (this.painted >= WALL_N) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'graffiti fest shaded walls' });
      this.game.bus.emit('toast', { big: 'SHADE LINE BANKED', small: `6 shaded walls - +${PAY.job} dollars` });
      this.running = false;
    } else {
      this.game.bus.emit('toast', { big: `WALL ${wi + 1} PAINTED IN SHADE`, small: `${this.painted}/6 - chase the shadow to the next wall` });
    }
  }

  private endSession(why: string) {
    if (!this.running) return;
    this.running = false;
    this.game.bus.emit('toast', { big: 'SESSION OVER', small: `${why} - ${this.painted}/6 shaded walls` });
  }

  private drawPanel(i: number, mode: 'primer' | 'painted') {
    const ctx = this.ctx, pw = 1024 / WALL_N, x0 = Math.round(i * pw), cx = x0 + pw / 2;
    ctx.fillStyle = mode === 'painted' ? COL_HEX[i] : '#f3d9e2';
    ctx.fillRect(x0, 0, Math.ceil(pw), 128);
    ctx.strokeStyle = 'rgba(90,30,50,.45)'; ctx.lineWidth = 2;
    for (let y = 16; y < 128; y += 16) { ctx.beginPath(); ctx.moveTo(x0, y); ctx.lineTo(x0 + pw, y); ctx.stroke(); }
    ctx.strokeStyle = '#5a2a3a'; ctx.lineWidth = 4; ctx.strokeRect(x0 + 2, 2, pw - 4, 124);
    ctx.textAlign = 'center';
    if (mode === 'painted') {
      ctx.fillStyle = '#fffdf4'; ctx.strokeStyle = '#fffdf4'; const cy = 58;
      if (MOTIFS[i] === 'SUN') {
        ctx.beginPath(); ctx.arc(cx, cy, 28, 0, Math.PI * 2); ctx.fill();
        for (let k = 0; k < 12; k++) { const a = k * Math.PI / 6; ctx.lineWidth = 6; ctx.beginPath(); ctx.moveTo(cx + Math.cos(a) * 34, cy + Math.sin(a) * 34); ctx.lineTo(cx + Math.cos(a) * 52, cy + Math.sin(a) * 52); ctx.stroke(); }
      } else if (MOTIFS[i] === 'WAVE') {
        ctx.lineWidth = 9;
        for (let r = 0; r < 3; r++) { ctx.beginPath(); for (let x = x0 + 14; x <= x0 + pw - 14; x += 4) { const y = 44 + r * 24 + Math.sin(x * 0.09 + r) * 7; x === x0 + 14 ? ctx.moveTo(x, y) : ctx.lineTo(x, y); } ctx.stroke(); }
      } else if (MOTIFS[i] === 'STAR') {
        ctx.beginPath();
        for (let k = 0; k < 10; k++) { const a = -Math.PI / 2 + k * Math.PI / 5, r = k % 2 ? 15 : 38; const x = cx + Math.cos(a) * r, y = cy + Math.sin(a) * r; k ? ctx.lineTo(x, y) : ctx.moveTo(x, y); }
        ctx.closePath(); ctx.fill();
      } else if (MOTIFS[i] === 'FISH') {
        ctx.beginPath(); ctx.ellipse(cx, cy, 48, 24, 0, 0, Math.PI * 2); ctx.fill();
        ctx.beginPath(); ctx.moveTo(cx + 40, cy); ctx.lineTo(cx + 68, cy - 22); ctx.lineTo(cx + 68, cy + 22); ctx.closePath(); ctx.fill();
        ctx.fillStyle = '#222'; ctx.beginPath(); ctx.arc(cx - 32, cy - 6, 4, 0, Math.PI * 2); ctx.fill();
      } else if (MOTIFS[i] === 'CROWN') {
        ctx.beginPath(); ctx.moveTo(x0 + 28, 86); ctx.lineTo(x0 + 28, 42); ctx.lineTo(x0 + 58, 64); ctx.lineTo(cx, 34); ctx.lineTo(x0 + pw - 58, 64); ctx.lineTo(x0 + pw - 28, 42); ctx.lineTo(x0 + pw - 28, 86); ctx.closePath(); ctx.fill();
        ctx.fillRect(x0 + 20, 86, pw - 40, 9);
      } else {
        ctx.lineWidth = 8; ctx.beginPath();
        for (let a = 0; a <= Math.PI * 5; a += 0.15) { const r = 6 + a * 5; const x = cx + Math.cos(a) * r, y = cy + Math.sin(a) * r * 0.8; a ? ctx.lineTo(x, y) : ctx.moveTo(x, y); }
        ctx.stroke();
      }
      ctx.fillStyle = '#1c1c22'; ctx.font = 'bold 18px sans-serif';
      ctx.fillText(`SHADE ${i + 1} · ${MOTIFS[i]}`, cx, 118);
    } else {
      ctx.fillStyle = '#8a4a5a'; ctx.font = 'bold 20px sans-serif';
      ctx.fillText(`WALL ${i + 1}`, cx, 58);
      ctx.font = 'bold 12px sans-serif'; ctx.fillStyle = '#b57a8c';
      ctx.fillText(MOTIFS[i] + ' · PAINT IN SHADE', cx, 84);
    }
    this.tex.needsUpdate = true;
  }

  private buildProps() {
    props.add(this.group, 'neon', { x: 175.6, y: 4.6, z: -123, rotY: -Math.PI / 2, text: 'WALLS', color: 0x19c8ff });
    props.add(this.group, 'floodlight', { x: 175.2, z: -144, rotY: Math.PI / 2 });
    props.add(this.group, 'lamp', { x: 175.2, z: -100 });
    props.add(this.group, 'barrier', { x: 174.6, z: -92, rotY: Math.PI / 2 });
    props.add(this.group, 'stall', { x: STALL.x, z: STALL.z, rotY: -Math.PI / 2, text: 'SHADE LINE', color: 0xff4d8f });
    props.add(this.group, 'cones', { x: 174.4, z: -116, rotY: Math.PI / 2 });
  }

  private buildKit() {
    const mat = mats.std({ vertexColors: true, roughness: 0.85, metalness: 0.05 });
    const parts: THREE.BufferGeometry[] = [];
    // pink mural front: backing wall, trim, posts and a sloped canopy
    part(parts, new THREE.BoxGeometry(0.3, 3.6, 62), 0xff4d8f, WALL_X + 0.35, 1.8, CZ);
    part(parts, new THREE.BoxGeometry(0.5, 0.25, 62.4), 0x5a2a3a, WALL_X + 0.35, 3.62, CZ);
    part(parts, new THREE.BoxGeometry(0.5, 0.2, 62.4), 0x5a2a3a, WALL_X + 0.35, 0.1, CZ);
    for (let z = -154; z <= -92; z += 10.33) {
      part(parts, new THREE.BoxGeometry(0.22, 4.1, 0.22), 0x3a3a42, 174.6, 2.05, z);
      part(parts, new THREE.BoxGeometry(0.22, 0.22, 0.22), 0x19c8ff, 174.6, 4.18, z);
    }
    for (const z of [-154, -92]) part(parts, new THREE.BoxGeometry(4.4, 0.18, 0.24), 0x3a3a42, 176.4, 4.25, z);
    part(parts, new THREE.BoxGeometry(4.6, 0.16, 62.6), 0xff6fa5, 176.4, 4.15, CZ, 0, 0, 0.09);
    part(parts, new THREE.BoxGeometry(4.6, 0.5, 62.6), 0xff3b8f, 176.4, 3.75, CZ, 0, 0, 0.09);
    for (let z = -149; z <= -99; z += 10) part(parts, new THREE.BoxGeometry(0.1, 3.4, 0.12), 0x3a3a42, 176.1, 1.7, z);
    // two scaffolds fold into the same standing mesh: one vertex-colour material, one draw
    for (const z0 of [-139, -109]) {
      for (const dx of [175.0, 176.2]) for (const dz of [-0.7, 0.7])
        part(parts, new THREE.BoxGeometry(0.09, 4.2, 0.09), 0x9aa2b0, dx, 2.1, z0 + dz);
      for (const y of [0.9, 2.0, 3.1, 4.1]) {
        part(parts, new THREE.BoxGeometry(1.3, 0.09, 0.09), 0xb8c0cc, 175.6, y, z0 - 0.7);
        part(parts, new THREE.BoxGeometry(1.3, 0.09, 0.09), 0xb8c0cc, 175.6, y, z0 + 0.7);
        part(parts, new THREE.BoxGeometry(0.09, 0.09, 1.5), 0xb8c0cc, 175.0, y, z0);
        part(parts, new THREE.BoxGeometry(0.09, 0.09, 1.5), 0xb8c0cc, 176.2, y, z0);
      }
      for (const y of [0.9, 2.0, 3.1]) part(parts, new THREE.BoxGeometry(1.3, 0.06, 1.5), 0xc98a4a, 175.6, y, z0);
      part(parts, new THREE.BoxGeometry(1.3, 0.08, 0.08), 0xffd23e, 175.6, 4.25, z0);
    }
    const standingGeo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (standingGeo) {
      this.standing = new THREE.Mesh(standingGeo, mat);
      this.standing.name = 'graffiti-fest-standing'; this.standing.castShadow = false; this.standing.receiveShadow = true;
      this.group.add(this.standing);
    }
    // mural plane and glass
    this.wallPlane = new THREE.Mesh(new THREE.PlaneGeometry(60, 3.2), mats.std({ map: this.tex, roughness: 0.9 }));
    this.wallPlane.position.set(WALL_X - 0.18, 1.7, CZ); this.wallPlane.rotation.y = -Math.PI / 2;
    this.wallPlane.name = 'graffiti-mural';
    this.group.add(this.wallPlane);
    this.glass = new THREE.Mesh(new THREE.PlaneGeometry(60, 3.4), mats.look('glass'));
    this.glass.position.set(176.1, 1.7, CZ); this.glass.rotation.y = -Math.PI / 2;
    this.glass.name = 'graffiti-glass';
    this.group.add(this.glass);
    // wet-paint lamp on a rail, and the shadow band on the wall: one emissive material
    const lampParts: THREE.BufferGeometry[] = [];
    part(lampParts, new THREE.BoxGeometry(0.7, 0.5, 1.1), 0x3a3a42, 0, 0, 0);
    part(lampParts, new THREE.ConeGeometry(0.42, 0.4, 10), 0x3a3a42, 0, -0.42, 0);
    this.lampHead = new THREE.Mesh(mergeGeometries(lampParts, false)!, mat);
    this.lampHead.position.set(175.2, 3.9, this.shadowZ); this.lampHead.castShadow = false;
    this.group.add(this.lampHead);
    this.shadowBand = new THREE.Mesh(new THREE.BoxGeometry(0.06, 3.2, 2 * SHADE_HALF), this.glowMat);
    this.shadowBand.position.set(WALL_X - 0.22, 1.7, this.shadowZ);
    this.shadowBand.name = 'graffiti-shadow-line';
    this.group.add(this.shadowBand);
    this.lampGlow = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.35, 8.6), this.glowMat);
    this.lampGlow.position.set(WALL_X - 0.2, 3.35, this.shadowZ);
    this.lampGlow.visible = false;
    this.group.add(this.lampGlow);
    this.cols.push(this.game.world.createCollider(RAPIER.ColliderDesc.cuboid(0.25, 1.8, 31).setTranslation(WALL_X + 0.35, 1.8, CZ).setFriction(0.9)));
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    if ((cam.x - CX) * (cam.x - CX) + (cam.z - CZ) * (cam.z - CZ) > 300 * 300) { if (this.visible) { this.visible = false; this.group.visible = false; this.setHud(''); } return; }
    if (dt <= 0 || this.disposed) return;
    if (!this.visible) { this.visible = true; this.group.visible = true; }
    // the shade line sweeps end to end, always
    this.shadowZ += this.shadowDir * SHADOW_SPEED * dt;
    if (this.shadowZ > WALL_Z[WALL_N - 1]) { this.shadowZ = WALL_Z[WALL_N - 1]; this.shadowDir = -1; }
    if (this.shadowZ < WALL_Z[0]) { this.shadowZ = WALL_Z[0]; this.shadowDir = 1; }
    if (this.shadowZ !== this.lastBandZ) { this.lastBandZ = this.shadowZ; this.shadowBand.position.z = this.shadowZ; }
    if (this.wetT > 0) this.wetT -= dt;
    const targetZ = this.wetT > 0 ? WALL_Z[this.lastPainted] : this.shadowZ;
    const lampZ = this.lampHead.position.z + (targetZ - this.lampHead.position.z) * Math.min(1, dt * 6);
    if (Math.abs(lampZ - this.lampHead.position.z) > 1e-4) { this.lastLampZ = lampZ; this.lampHead.position.z = lampZ; }
    if (this.lastLampZ !== this.lastGlowZ) { this.lastGlowZ = this.lastLampZ; this.lampGlow.position.z = this.lastLampZ; }
    const glowVis = this.wetT > 0;
    if (glowVis !== this.lastGlowVis) { this.lastGlowVis = glowVis; this.lampGlow.visible = glowVis; }
    const tod = this.game.gfx.timeOfDay;
    const night = tod < 6 || tod >= 20;
    const glowI = this.wetT > 0 ? (night ? 2.4 : 2.0) + Math.sin(this.game.time * 10) * 0.5 : night ? 1.3 : 0.9;
    if (Math.abs(glowI - this.lastGlowI) > 0.01) { this.lastGlowI = glowI; this.glowMat.emissiveIntensity = glowI; }
    const lampRot = Math.sin(this.game.time * 2.2) * 0.08;
    if (lampRot !== this.lastLampRot) { this.lastLampRot = lampRot; this.lampHead.rotation.z = lampRot; }
    this.position.set(this.game.player.position.x, 3, this.game.player.position.z);
    this.game.frameBlips.push(this.blip);
    const p = this.game.player.position;
    if (this.running) {
      this.left -= dt;
      if (this.left <= 0 || this.game.player.vehicle || this.game.dead ||
          (p.x - CX) * (p.x - CX) + (p.z - CZ) * (p.z - CZ) > 1600) {
        this.endSession(this.left <= 0 ? 'TIME UP' : 'SESSION OVER');
        this.setHud('');
        return;
      }
      const shaded = this.shadedWall();
      if (shaded >= 0) this.ringAt(175, WALL_Z[shaded], true); else this.ringAt(175, WALL_Z[0], false);
      if (!this.game.player.vehicle && !this.game.dead) {
        for (let i = 0; i < WALL_N; i++) {
          if (this.paintedFlags[i]) continue;
          const dx = p.x - (WALL_X - 1.5), dz = p.z - WALL_Z[i];
          if (dx * dx + dz * dz > 64) continue;
          const inShade = this.shade(i);
          (this.game as any).interact?.offer({
            id: `graffiti-paint-${i}`, x: WALL_X - 1.5, y: 1.2, z: WALL_Z[i], r: 8, priority: 3, hold: 1,
            label: inShade ? `Paint wall ${i + 1} ${MOTIFS[i]} - IN SHADE, hold` : `Paint wall ${i + 1} ${MOTIFS[i]} - sunlit, hold (10 s)`,
            act: () => this.paintWall(i),
          });
        }
      }
      this.setHud(shaded >= 0 ? `SHADE ${this.painted}/6 - ${Math.ceil(this.left)}s - SHADE ON WALL ${shaded + 1}!` : `SHADE ${this.painted}/6 - ${Math.ceil(this.left)}s`);
    } else {
      this.ringAt(STALL.x, STALL.z, true);
      this.setHud('');
      if (!this.game.player.vehicle && !this.game.dead) {
        const dx = p.x - STALL.x, dz = p.z - STALL.z;
        if (dx * dx + dz * dz < 20.25)
          (this.game as any).interact?.offer({
            id: 'graffiti-start', x: STALL.x, y: 1, z: STALL.z, r: 4.5, priority: 3,
            label: `Shade Line - ${PAY.petty} dollars, 6 shaded walls pay ${PAY.job} dollars`,
            act: () => this.startSession(),
          });
      }
    }
  }

  dispose() {
    this.disposed = true;
    this.hud?.remove();
    this.game.gfx.scene.remove(this.group);
    this.standing?.geometry.dispose();
    this.wallPlane?.geometry.dispose();
    this.glass?.geometry.dispose();
    this.lampHead?.geometry.dispose();
    this.shadowBand?.geometry.dispose();
    this.lampGlow?.geometry.dispose();
    this.glowMat.dispose();
    this.tex.dispose();
    this.ring?.remove();
    for (const c of this.cols) this.game.world.removeCollider(c, false);
    this.cols.length = 0;
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) this.game.removeVehicle(this.car);
    delete (this.game as any).graffitiFest;
  }
}

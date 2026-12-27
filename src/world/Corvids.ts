/**
 * S92 — The Corvid Council. 48 instanced crows in 3 rookeries (a hero roof,
 * Palm Flats palms, the pier): dawn territory flights, midday caching and
 * gossip flights between rookeries, dusk roosting, night hiding. They mob
 * the player while wanted, scatter from fast vehicles, and can be befriended
 * with bread: a friend follows for 2 minutes, caches pickups and returns
 * them for a bonus. One InstancedMesh + one bread mesh. Procedural only.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { keyHint, keyHintCap } from '../ui/KeyHint';
import { INTERIORS } from './Interiors';

const N = 48, PER = 16;
const DAY_START = 6, DAY_END = 19, MAX_DIST = 600;
const BREAD_CD = 20, FOLLOW_SECS = 120, THROW_R = 12, REACH_Y = 14;

interface Rookery { x: number; z: number; y: number; kind: string }

function flat(g: THREE.BufferGeometry): THREE.BufferGeometry {
  const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n;
}
function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count, c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3)); return g;
}
/** Crow, +Z forward. wing parts get aWing 1 so the shader flaps them. */
function crowGeometry(): THREE.BufferGeometry {
  const parts: { g: THREE.BufferGeometry; wing: number }[] = [];
  const add = (g: THREE.BufferGeometry, hex: number, wing = 0) => parts.push({ g: tint(flat(g), hex), wing });
  const body = new THREE.SphereGeometry(0.22, 10, 8); body.scale(0.85, 0.9, 1.5); body.translate(0, 0.28, 0); add(body, 0x15181c);
  const head = new THREE.SphereGeometry(0.13, 10, 8); head.translate(0, 0.42, 0.3); add(head, 0x2a3038);
  const beak = new THREE.ConeGeometry(0.045, 0.22, 6); beak.rotateX(Math.PI / 2); beak.translate(0, 0.4, 0.48); add(beak, 0x1a1208);
  const tail = new THREE.BoxGeometry(0.2, 0.04, 0.42); tail.translate(0, 0.26, -0.42); add(tail, 0x111417);
  for (const s of [-1, 1]) {
    const ear = new THREE.ConeGeometry(0.04, 0.09, 5); ear.translate(s * 0.08, 0.55, 0.28); add(ear, 0x111417);
    const leg = new THREE.CylinderGeometry(0.015, 0.015, 0.24, 5); leg.translate(s * 0.07, 0.12, 0.02); add(leg, 0x1a1208);
    const wing = new THREE.BoxGeometry(0.62, 0.03, 0.34); wing.translate(s * 0.38, 0.38, -0.02); add(wing, 0x1e242a, 1);
    const tip = new THREE.BoxGeometry(0.3, 0.03, 0.26); tip.rotateZ(s * -0.35); tip.translate(s * 0.72, 0.36, -0.08); add(tip, 0x12161a, 1);
  }
  const merged = mergeGeometries(parts.map(p => p.g), false)!;
  const count = merged.getAttribute('position').count, wing = new Float32Array(count);
  let off = 0; for (const p of parts) { const n = p.g.getAttribute('position').count; wing.fill(p.wing, off, off + n); off += n; }
  merged.setAttribute('aWing', new THREE.BufferAttribute(wing, 1));
  return merged;
}

export class Corvids implements System {
  static anchor = { x: 128, z: 186, r: 600 };
  private mesh!: THREE.InstancedMesh;
  private bread!: THREE.Mesh;
  private hint: HTMLDivElement;
  private x = new Float32Array(N); private y = new Float32Array(N); private z = new Float32Array(N);
  private vx = new Float32Array(N); private vy = new Float32Array(N); private vz = new Float32Array(N);
  private yaw = new Float32Array(N); private phase = new Float32Array(N); private timer = new Float32Array(N);
  private home = new Uint8Array(N); private mode = new Uint8Array(N); // 0 perch 1 fly 2 follow 3 mob 4 cache 5 ground
  private tx = new Float32Array(N); private ty = new Float32Array(N); private tz = new Float32Array(N);
  private scatterUntil = new Float32Array(N); private flock = new Uint8Array(N); // 0 own rookery, 1/2 gossip target
  private rooks: Rookery[] = [];
  private befriended = -1; private followUntil = 0; private cacheStage = 0; private cacheCd = 0;
  private breadCd = 0; private breadActive = false; private breadX = 0; private breadY = 0; private breadZ = 0;
  private breadVX = 0; private breadVY = 0; private breadVZ = 0; private cawCd = 0;
  private wasActive = false; private announced = false; private caws = 0; private caches = 0; private breads = 0;
  private mat = new THREE.Matrix4(); private quat = new THREE.Quaternion(); private euler = new THREE.Euler();
  private pos = new THREE.Vector3(); private scl = new THREE.Vector3(); private tmp = new THREE.Color();
  private flapAttr!: THREE.InstancedBufferAttribute; private shader: any = null;
  private matObj: THREE.MeshStandardMaterial;

  constructor(private game: Game) {
    (game as any).corvids = this;
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffe9c8;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    const hero = (game.city.baseJumpRoofs ?? []).find(r => Number.isFinite(r.roofY) && r.roofY > 10);
    this.rooks = [
      { x: hero?.x ?? -41, z: hero?.z ?? -123, y: hero ? hero.roofY + 1.4 : 46, kind: 'roof' },
      { x: 164, z: 41, y: this.ground(164, 41) + 10, kind: 'palms' },
      { x: 262, z: 640, y: this.ground(262, 640) + 7, kind: 'pier' },
    ];
    this.matObj = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.85, metalness: 0.05, side: THREE.DoubleSide });
    const mat = this.matObj;
    mat.onBeforeCompile = (s: any) => {
      this.shader = s;
      s.uniforms.uCTime = { value: 0 };
      s.vertexShader = 'attribute float aWing;\nattribute float aPhase;\nattribute float aFlapAmp;\nuniform float uCTime;\n'
        + s.vertexShader.replace('#include <begin_vertex>',
          '#include <begin_vertex>\nfloat cFlap = sin(uCTime * 14.0 + aPhase * 6.28318) * aFlapAmp;\ntransformed.y += cFlap * 0.9 * aWing;\ntransformed.x *= 1.0 - 0.15 * aWing * (0.5 + 0.5 * cFlap);');
    };
    const geo = crowGeometry();
    const phase = new Float32Array(N), flap = new Float32Array(N);
    for (let i = 0; i < N; i++) { phase[i] = (i * 0.6180339887) % 1; this.home[i] = Math.floor(i / PER); }
    geo.setAttribute('aPhase', new THREE.InstancedBufferAttribute(phase, 1));
    const flapAttrLocal = new THREE.InstancedBufferAttribute(new Float32Array(N), 1);
    geo.setAttribute('aFlapAmp', flapAttrLocal);
    this.flapAttr = flapAttrLocal;
    if (typeof this.flapAttr.setUsage === 'function') this.flapAttr.setUsage(THREE.DynamicDrawUsage);
    this.mesh = new THREE.InstancedMesh(geo, mat, N);
    this.mesh.name = 'corvid-council'; this.mesh.frustumCulled = false; this.mesh.visible = false;
    if (this.mesh.instanceMatrix && typeof this.mesh.instanceMatrix.setUsage === 'function') this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    for (let i = 0; i < N; i++) {
      const r = this.rooks[this.home[i]], k = i % PER, a = (k / PER) * Math.PI * 2 + (i % 5) * 0.3;
      const px = r.x + Math.cos(a) * (r.kind === 'roof' ? 3.5 : 2.2), pz = r.z + Math.sin(a) * (r.kind === 'roof' ? 3.5 : 2.2);
      this.x[i] = px; this.y[i] = r.y + (k % 3) * 0.15; this.z[i] = pz; this.tx[i] = px; this.ty[i] = this.y[i]; this.tz[i] = pz;
      this.yaw[i] = Math.random() * Math.PI * 2; this.phase[i] = Math.random() * Math.PI * 2; this.timer[i] = 3 + Math.random() * 12;
      this.tmp.setHex(i % 4 === 0 ? 0x3a4250 : 0x15181c); this.mesh.setColorAt(i, this.tmp);
    }
    if (this.mesh.instanceColor) this.mesh.instanceColor.needsUpdate = true;
    game.gfx.scene.add(this.mesh);
    this.bread = new THREE.Mesh(new THREE.SphereGeometry(0.12, 8, 6), new THREE.MeshStandardMaterial({ color: 0xd8a86a, roughness: 0.9 }));
    this.bread.scale.set(1.3, 0.7, 1); this.bread.visible = false; game.gfx.scene.add(this.bread);
    game.bus.on('pickup', (e) => {
      if (this.befriended >= 0 && this.game.time < this.followUntil && this.mode[this.befriended] === 2) {
        const i = this.befriended; this.mode[i] = 4; this.cacheStage = 1;
        this.tx[i] = e.position.x; this.ty[i] = Math.max(e.position.y + 0.6, this.ground(e.position.x, e.position.z) + 0.4); this.tz[i] = e.position.z;
      }
    });
  }

  debug() {
    return { active: this.wasActive, visible: this.mesh.visible, crows: N, rookeries: 3,
      befriended: this.befriended >= 0 && this.game.time < this.followUntil,
      befriendedIndex: this.befriended, caches: this.caches, breads: this.breads, caws: this.caws,
      tod: +this.game.gfx.timeOfDay.toFixed(2) };
  }

  private ground(x: number, z: number): number {
    try { const v = this.game.city.heightAt(x, z); if (Number.isFinite(v)) return v; } catch { /* fallback */ }
    return 0.18;
  }
  private setHint(t: string) { this.hint.textContent = t; this.hint.style.opacity = t ? '1' : '0'; }
  private caw() {
    this.caws++; this.cawCd = 3 + Math.random() * 4;
    this.game.bus.emit('bark', { text: ['CAW!', 'CRAA! caw!', 'The council is watching.', 'Shiny!'][this.caws % 4],
      position: this.pos.set(this.game.player.position.x, this.game.player.position.y + 1.5, this.game.player.position.z), kind: 'crow' });
  }
  private zero(i: number) { this.scl.set(0, 0, 0); this.mat.compose(this.pos.set(0, -60, 0), this.quat.identity(), this.scl); this.mesh.setMatrixAt(i, this.mat); }

  private pickPerch(i: number) {
    const r = this.rooks[this.flock[i] === 0 ? this.home[i] : this.flock[i] - 1];
    const a = Math.random() * Math.PI * 2, rad = r.kind === 'roof' ? 3.5 : 2.2;
    this.tx[i] = r.x + Math.cos(a) * rad; this.ty[i] = r.y + (i % 3) * 0.15; this.tz[i] = r.z + Math.sin(a) * rad;
  }
  private befriend(i: number) {
    if (this.game.player.cash < 5) { this.game.bus.emit('toast', { big: 'BREAD STASH', small: 'Befriending a crow costs 5 dollars of bread' }); return; }
    this.befriended = i; this.followUntil = this.game.time + FOLLOW_SECS; this.mode[i] = 2; this.cacheStage = 0; this.cacheCd = 8 + Math.random() * 8;
    this.game.bus.emit('cash', { amount: -5, reason: 'crow bread' });
    this.game.bus.emit('toast', { big: 'CROW FRIEND!', small: 'It follows within 4 m for 2 minutes and caches pickups for you' });
  }
  private throwBread() {
    const p = this.game.player, fx = Math.sin(p.facing), fz = Math.cos(p.facing);
    this.breadActive = true; this.breadCd = BREAD_CD; this.breads++;
    this.breadX = p.position.x + fx * 1.2; this.breadY = p.position.y + 1.4; this.breadZ = p.position.z + fz * 1.2;
    this.breadVX = fx * 10; this.breadVZ = fz * 10; this.breadVY = 6; this.bread.visible = true;
    this.game.bus.emit('toast', { big: 'BREAD TOSSED', small: '3-6 crows will gather and peck' });
  }

  private updateCrow(i: number, dt: number, t: number) {
    const p = this.game.player.position;
    const flying = this.mode[i] === 1 || this.mode[i] === 3 || this.mode[i] === 4 || this.mode[i] === 2;
    if (this.game.time < this.scatterUntil[i]) {
      this.flapAttr.setX(i, 1); this.timer[i] = 0; this.mode[i] = 1; this.pickPerch(i);
      const dx = this.x[i] - p.x, dz = this.z[i] - p.z, d = Math.hypot(dx, dz) || 1;
      this.tx[i] += (dx / d) * 14; this.tz[i] += (dz / d) * 14; this.ty[i] += 6;
    } else if (this.mode[i] === 3) {
      const ang = t * 1.1 + i * 0.55;
      this.tx[i] = p.x + Math.cos(ang) * 7; this.tz[i] = p.z + Math.sin(ang) * 7; this.ty[i] = p.y + 4 + Math.sin(t * 2 + this.phase[i]) * 1.2;
    } else if (this.mode[i] === 2) {
      if (this.cacheCd > 0) this.cacheCd -= dt;
      if (this.cacheStage === 0) {
        const fx = Math.sin(this.game.player.facing), fz = Math.cos(this.game.player.facing);
        this.tx[i] = p.x - fx * 3.5; this.ty[i] = p.y + 2.1 + Math.sin(t * 3 + this.phase[i]) * 0.15; this.tz[i] = p.z - fz * 3.5;
        if (this.cacheCd <= 0 && Math.hypot(p.x - this.x[i], p.z - this.z[i]) < 20) { this.cacheStage = 1; this.cacheCd = 20 + Math.random() * 12; this.tx[i] = p.x + fx * 12; this.tz[i] = p.z + fz * 12; this.ty[i] = this.ground(this.tx[i], this.tz[i]) + 0.4; }
      } else if (this.cacheStage === 1) {
        if (Math.hypot(this.tx[i] - this.x[i], this.tz[i] - this.z[i]) < 0.8) { this.cacheStage = 2; this.timer[i] = 1.2; }
      } else if (this.cacheStage === 2) {
        this.timer[i] -= dt; if (this.timer[i] <= 0) { this.cacheStage = 3; }
      } else {
        const fx = Math.sin(this.game.player.facing), fz = Math.cos(this.game.player.facing);
        this.tx[i] = p.x - fx * 3.5; this.ty[i] = p.y + 2.1; this.tz[i] = p.z - fz * 3.5;
        if (Math.hypot(p.x - this.x[i], p.z - this.z[i]) < 5) { this.cacheStage = 0; this.caches++; this.game.bus.emit('cash', { amount: 5, reason: 'crow cache return' }); this.game.bus.emit('toast', { big: 'CACHED!', small: 'Your crow returns the shiny for +5 dollars' }); }
      }
    } else if (this.mode[i] === 4) {
      if (Math.hypot(this.tx[i] - this.x[i], this.tz[i] - this.z[i]) < 1.2) {
        this.mode[i] = 2; this.cacheStage = 3; this.caches++;
        this.game.bus.emit('cash', { amount: 5, reason: 'crow cache return' });
        this.game.bus.emit('toast', { big: 'CACHED!', small: 'Your crow returns the pickup for +5 dollars' });
      }
    } else if (this.mode[i] === 5) {
      // peck at the bread on the ground
      this.tx[i] = this.breadX + ((i % 5) - 2) * 0.35; this.tz[i] = this.breadZ + ((i % 3) - 1) * 0.35;
      this.ty[i] = this.ground(this.tx[i], this.tz[i]) + 0.55; this.timer[i] -= dt;
      if (this.timer[i] <= 0) { this.mode[i] = 1; this.flock[i] = 0; this.pickPerch(i); }
    } else {
      this.timer[i] -= dt;
      const hour = this.game.gfx.timeOfDay;
      if (this.timer[i] <= 0) {
        if (hour >= DAY_START && hour < 8.5) { this.mode[i] = 1; this.flock[i] = 0; this.tx[i] = this.rooks[this.home[i]].x + Math.cos(t * 0.3 + this.phase[i]) * 15; this.tz[i] = this.rooks[this.home[i]].z + Math.sin(t * 0.3 + this.phase[i]) * 15; this.ty[i] = this.rooks[this.home[i]].y + 6 + Math.sin(t + this.phase[i]) * 2; this.timer[i] = 6 + Math.random() * 5; }
        else if (hour >= 17) { this.mode[i] = 0; this.flock[i] = 0; this.pickPerch(i); this.timer[i] = 8 + Math.random() * 8; }
        else if (Math.random() < 0.3) { this.mode[i] = 1; this.flock[i] = 1 + ((this.home[i] + 1 + Math.floor(Math.random() * 2)) % 3); this.pickPerch(i); this.timer[i] = 14 + Math.random() * 8; }
        else { this.mode[i] = 1; this.flock[i] = 0; this.pickPerch(i); this.timer[i] = 7 + Math.random() * 10; }
      }
    }
    // steer
    const dx = this.tx[i] - this.x[i], dy = this.ty[i] - this.y[i], dz = this.tz[i] - this.z[i];
    const len = Math.hypot(dx, dy, dz) || 1;
    const speed = this.mode[i] === 3 ? 12 : this.mode[i] === 2 ? 11 : 8.5;
    const blend = 1 - Math.exp(-2.6 * dt);
    this.vx[i] += (dx / len * speed - this.vx[i]) * blend; this.vy[i] += (dy / len * speed * 0.75 - this.vy[i]) * blend; this.vz[i] += (dz / len * speed - this.vz[i]) * blend;
    this.x[i] += this.vx[i] * dt; this.y[i] += this.vy[i] * dt; this.z[i] += this.vz[i] * dt;
    const gy = this.ground(this.x[i], this.z[i]);
    if (this.mode[i] !== 0 && this.mode[i] !== 5 && this.y[i] < gy + 1.2) this.y[i] = gy + 1.2;
    if (this.mode[i] === 0 || this.mode[i] === 5) {
      this.x[i] = this.tx[i] + Math.sin(t * 2 + this.phase[i]) * 0.02; this.z[i] = this.tz[i];
      this.y[i] = this.ty[i] + Math.abs(Math.sin(t * 7 + this.phase[i])) * (this.mode[i] === 5 ? 0.12 : 0.03);
      this.yaw[i] += Math.sin(t * 0.7 + this.phase[i]) * 0.4 * dt;
      this.flapAttr.setX(i, 0);
    } else {
      if (Math.hypot(this.vx[i], this.vz[i]) > 0.5) this.yaw[i] = Math.atan2(this.vx[i], this.vz[i]);
      this.flapAttr.setX(i, 1);
      if (len < 1.2 && this.mode[i] !== 3 && this.mode[i] !== 4) { this.mode[i] = 0; this.flock[i] = 0; this.timer[i] = 5 + Math.random() * 10; }
    }
    const pitch = THREE.MathUtils.clamp(-Math.asin(THREE.MathUtils.clamp(this.vy[i] / Math.max(1, Math.hypot(this.vx[i], this.vy[i], this.vz[i])), -1, 1)), -0.6, 0.6);
    this.euler.set(flying ? pitch : 0, this.yaw[i], flying ? Math.sin(t * 3 + this.phase[i]) * 0.08 : 0, 'YXZ');
    this.quat.setFromEuler(this.euler);
    this.pos.set(this.x[i], this.y[i], this.z[i]); this.scl.set(1, 1, 1);
    this.mat.compose(this.pos, this.quat, this.scl); this.mesh.setMatrixAt(i, this.mat);
  }

  /** bread is for crows perching close by (palms, pier: 7 to 10 m up): not in a job, not hunted, not from inside a building */
  private canThrow(p: { x: number; y: number; z: number }, wanted: number): boolean {
    if (this.breadCd > 0 || wanted > 0 || this.befriended >= 0) return false;
    let crow = false;
    for (let i = 0; i < N && !crow; i++) crow = this.mode[i] === 0 && Math.abs(this.y[i] - p.y) < REACH_Y && (p.x - this.x[i]) ** 2 + (p.z - this.z[i]) ** 2 < THROW_R * THROW_R;
    return crow && !this.indoors(p);
  }
  private indoors(p: { x: number; y: number; z: number }): boolean {
    for (const r of INTERIORS) if (p.x > r.min.x && p.x < r.max.x && p.z > r.min.z && p.z < r.max.z && p.y > r.min.y - 1 && p.y < r.max.y + 1) return true;
    return false;
  }

  update(dt: number) {
    if (dt <= 0) return;
    const g = this.game, p = g.player.position, tod = g.gfx.timeOfDay, t = g.time;
    this.breadCd = Math.max(0, this.breadCd - dt); this.cawCd = Math.max(0, this.cawCd - dt);
    const wanted = (g as any).wanted?.level ?? 0;
    if (tod < DAY_START || tod >= DAY_END) {
      if (this.befriended >= 0) { this.befriended = -1; this.setHint(''); }
      for (let i = 0; i < N; i++) { this.mode[i] = 1; this.flock[i] = 0; this.pickPerch(i); }
      this.wasActive = false; this.mesh.visible = false; this.bread.visible = false; this.breadActive = false; this.setHint('');
      return;
    }
    let near = Infinity; for (const r of this.rooks) near = Math.min(near, Math.hypot(p.x - r.x, p.z - r.z));
    if (this.befriended >= 0 && t >= this.followUntil) { const i = this.befriended; this.befriended = -1; this.mode[i] = 1; this.flock[i] = 0; this.pickPerch(i); g.bus.emit('toast', { big: 'THE CROW FLIES HOME', small: 'Feed it again for another 2 minutes' }); }
    if (near > MAX_DIST && this.befriended < 0) { this.wasActive = false; this.mesh.visible = false; this.setHint(''); return; }
    if (!this.wasActive) { this.wasActive = true; if (!this.announced) { this.announced = true; g.bus.emit('toast', { big: 'THE CORVID COUNCIL', small: `${keyHintCap()} near a crow with 5 dollars of bread - or throw bread free` }); } }
    this.mesh.visible = true;
    // fast vehicles scatter the local crows
    for (const v of g.vehicles) {
      if (Math.abs(v.speed) < 8) continue;
      for (let i = 0; i < N; i++) {
        if (t > this.scatterUntil[i] && Math.hypot(v.position.x - this.x[i], v.position.z - this.z[i]) < 8 && Math.abs(v.position.y - this.y[i]) < 8) this.scatterUntil[i] = t + 1.2;
      }
    }
    // wanted: up to 12 nearest crows mob
    let mobbed = 0;
    if (wanted > 0 && !g.player.vehicle) {
      const order = [...Array(N).keys()].sort((a, b) => Math.hypot(p.x - this.x[a], p.z - this.z[a]) - Math.hypot(p.x - this.x[b], p.z - this.z[b]));
      for (const i of order) {
        if (mobbed >= 12 || i === this.befriended) break;
        if (this.mode[i] !== 5) { if (this.mode[i] !== 3) { this.mode[i] = 3; this.flock[i] = 0; } mobbed++; }
      }
      if (mobbed > 0 && this.cawCd <= 0) this.caw();
    } else for (let i = 0; i < N; i++) if (this.mode[i] === 3) { this.mode[i] = 1; this.flock[i] = 0; this.pickPerch(i); }
    if (this.breadActive) {
      this.breadX += this.breadVX * dt; this.breadY += this.breadVY * dt; this.breadZ += this.breadVZ * dt; this.breadVY -= 18 * dt;
      const gy = this.ground(this.breadX, this.breadZ) + 0.12;
      if (this.breadY <= gy) {
        this.breadY = gy; this.breadActive = false;
        const nearIdx = [...Array(N).keys()].filter(i => this.mode[i] !== 5 && i !== this.befriended)
          .sort((a, b) => Math.hypot(this.breadX - this.x[a], this.breadZ - this.z[a]) - Math.hypot(this.breadX - this.x[b], this.breadZ - this.z[b])).slice(0, 3 + Math.floor(Math.random() * 4));
        for (const i of nearIdx) { this.mode[i] = 5; this.timer[i] = 4 + Math.random() * 2; }
      }
      this.bread.position.set(this.breadX, this.breadY, this.breadZ);
    } else this.bread.visible = false;
    for (let i = 0; i < N; i++) if (near > MAX_DIST && i !== this.befriended) this.zero(i); else this.updateCrow(i, dt, t);
    this.mesh.instanceMatrix.needsUpdate = true; this.flapAttr.needsUpdate = true;
    if (this.shader) this.shader.uniforms.uCTime.value = t;
    // E: befriend nearest crow, else throw bread
    let action = ''; let nearCrow = -1, nd = 4.5;
    const free = !g.player.vehicle && !g.dead && p.y > -4 && !(g as any).missions?.run, throwOk = free && this.canThrow(p, wanted);
    if (free) { // no crows in rooms below the street
      for (let i = 0; i < N; i++) if (i !== this.befriended && (this.mode[i] === 0 || this.mode[i] === 5) && Math.hypot(p.x - this.x[i], p.z - this.z[i]) < nd) { nearCrow = i; nd = Math.hypot(p.x - this.x[i], p.z - this.z[i]); }
      if (nearCrow >= 0 && (Math.abs(this.y[nearCrow] - p.y) > REACH_Y || this.indoors(p))) nearCrow = -1; // on a roof far above, or a wall between
      if (this.befriended >= 0 && t < this.followUntil) action = 'Your crow is following you';
      else if (nearCrow >= 0) action = `${keyHint()} - Feed bread to the crow - 5 dollars`;
      else if (throwOk) action = `${keyHint()} - Throw bread (free)`;
    }
    this.setHint(action);
    if (free && g.input.pressed('KeyE')) {
      if (nearCrow >= 0) this.befriend(nearCrow); else if (throwOk) this.throwBread();
    }
  }
}

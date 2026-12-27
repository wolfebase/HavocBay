/**
 * S365 — The Servant Shift. 36 friendly service robots (cleaner, parcel
 * carrier, traffic warden, dance-bot) with a charging depot at (-123,-123).
 * Hour routines: sweep 06-12, parcels 12-18, crossing duty / dancing 18-22,
 * charging 22-06. Delivery runs, a dance-lesson timing bar and a rogue
 * parcel thief. One InstancedMesh + one merged depot kit. Procedural only.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';

const N = 36;
const DEPOT_X = -123, DEPOT_Z = -123;
const MAX_DIST = 600, PITCH = 82;
const KIND_NAMES = ['CLEANER', 'PARCEL', 'WARDEN', 'DANCE'];
const KIND_HEX = [0x37e6a0, 0xff9f2e, 0xffd23e, 0xff4fd8];

function flat(g: THREE.BufferGeometry): THREE.BufferGeometry {
  const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n;
}
function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count, c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3)); return g;
}
function box(parts: THREE.BufferGeometry[], w: number, h: number, d: number, x: number, y: number, z: number, hex: number, ry = 0) {
  const g = new THREE.BoxGeometry(w, h, d); if (ry) g.rotateY(ry); g.translate(x, y, z); parts.push(tint(flat(g), hex));
}

function robotGeometry(): THREE.BufferGeometry {
  const p: THREE.BufferGeometry[] = [];
  box(p, 0.62, 0.16, 0.42, 0, 0.14, 0, 0x8b939e); // base plate
  for (const s of [-1, 1]) { const w = new THREE.CylinderGeometry(0.11, 0.11, 0.08, 10); w.rotateZ(Math.PI / 2); w.translate(s * 0.33, 0.11, 0); p.push(tint(flat(w), 0x23272e)); }
  box(p, 0.52, 0.62, 0.36, 0, 0.52, 0, 0xdfe6ee); // torso
  box(p, 0.54, 0.08, 0.38, 0, 0.72, 0, 0xff9f2e); // accent stripe (instanceColor tints it)
  box(p, 0.42, 0.36, 0.34, 0, 1.02, 0, 0xc7d2dc); // head
  box(p, 0.34, 0.1, 0.02, 0, 1.06, 0.18, 0x46e8ff); // eye visor
  box(p, 0.1, 0.34, 0.1, -0.36, 0.55, 0, 0x9aa6b2); // arms
  box(p, 0.1, 0.34, 0.1, 0.36, 0.55, 0, 0x9aa6b2);
  box(p, 0.34, 0.24, 0.16, 0, 0.55, -0.28, 0xb5792e); // parcel box on back
  box(p, 0.12, 0.12, 0.12, 0.2, 0.84, 0.14, 0x46e8ff); // shoulder lamp
  return mergeGeometries(p, false)!;
}

function depotGeometry(gy: number): THREE.BufferGeometry {
  const p: THREE.BufferGeometry[] = [];
  box(p, 40, 0.18, 40, DEPOT_X, gy + 0.09, DEPOT_Z, 0x5f6a72);
  box(p, 40, 0.06, 40, DEPOT_X, gy + 0.2, DEPOT_Z, 0x3d4a52);
  box(p, 0.4, 4.6, 0.4, DEPOT_X - 16, gy + 2.3, DEPOT_Z - 16, 0x9aa6b2);
  box(p, 0.4, 4.6, 0.4, DEPOT_X + 16, gy + 2.3, DEPOT_Z - 16, 0x9aa6b2);
  box(p, 0.4, 4.6, 0.4, DEPOT_X - 16, gy + 2.3, DEPOT_Z + 16, 0x9aa6b2);
  box(p, 0.4, 4.6, 0.4, DEPOT_X + 16, gy + 2.3, DEPOT_Z + 16, 0x9aa6b2);
  box(p, 34, 0.22, 34, DEPOT_X, gy + 4.7, DEPOT_Z, 0xffd23e); // canopy
  box(p, 5.4, 1.3, 0.24, DEPOT_X, gy + 3.4, DEPOT_Z - 17, 0x18222b); // sign board
  box(p, 4.6, 0.9, 0.1, DEPOT_X, gy + 3.4, DEPOT_Z - 16.85, 0x37e6a0); // sign face
  box(p, 1.2, 1.2, 1.2, DEPOT_X - 14, gy + 0.8, DEPOT_Z + 12, 0x8a6b3f); // crates
  box(p, 1.2, 1.2, 1.2, DEPOT_X - 12.6, gy + 0.8, DEPOT_Z + 12, 0x6e8a4a);
  box(p, 1.0, 1.0, 1.0, DEPOT_X - 13.3, gy + 1.85, DEPOT_Z + 12, 0x8a6b3f);
  box(p, 0.8, 1.6, 0.8, DEPOT_X + 13, gy + 1.0, DEPOT_Z - 12, 0x9aa6b2); // charge pylons
  box(p, 0.8, 1.6, 0.8, DEPOT_X + 13, gy + 1.0, DEPOT_Z + 12, 0x9aa6b2);
  box(p, 0.5, 0.5, 0.5, DEPOT_X + 13, gy + 1.9, DEPOT_Z - 12, 0x46e8ff);
  box(p, 0.5, 0.5, 0.5, DEPOT_X + 13, gy + 1.9, DEPOT_Z + 12, 0x46e8ff);
  box(p, 3.2, 1.0, 1.6, DEPOT_X, gy + 0.5, DEPOT_Z + 15, 0x4a5a66); // bench / desk
  box(p, 0.16, 2.6, 0.16, DEPOT_X - 18, gy + 1.3, DEPOT_Z, 0x6b7681); // fence posts
  box(p, 0.16, 2.6, 0.16, DEPOT_X + 18, gy + 1.3, DEPOT_Z, 0x6b7681);
  box(p, 0.16, 2.6, 0.16, DEPOT_X, gy + 1.3, DEPOT_Z - 18, 0x6b7681);
  box(p, 0.16, 2.6, 0.16, DEPOT_X, gy + 1.3, DEPOT_Z + 18, 0x6b7681);
  box(p, 36, 0.12, 0.12, DEPOT_X, gy + 1.6, DEPOT_Z - 18, 0x8b939e);
  box(p, 36, 0.12, 0.12, DEPOT_X, gy + 1.6, DEPOT_Z + 18, 0x8b939e);
  box(p, 0.12, 0.12, 36, DEPOT_X - 18, gy + 1.6, DEPOT_Z, 0x8b939e);
  box(p, 0.12, 0.12, 36, DEPOT_X + 18, gy + 1.6, DEPOT_Z, 0x8b939e);
  box(p, 0.7, 3.4, 0.7, DEPOT_X + 17, gy + 1.7, DEPOT_Z - 17, 0x9aa6b2); // beacon pole
  box(p, 0.4, 0.4, 0.4, DEPOT_X + 17, gy + 3.6, DEPOT_Z - 17, 0xff4f6d);
  return mergeGeometries(p, false)!;
}

export class RobotFleet implements System {
  private mesh!: THREE.InstancedMesh;
  private depot!: THREE.Mesh;
  private hint: HTMLDivElement;
  private x = new Float32Array(N); private z = new Float32Array(N);
  private yaw = new Float32Array(N); private tx = new Float32Array(N); private tz = new Float32Array(N);
  private charge = new Float32Array(N); private phase = new Float32Array(N); private wait = new Float32Array(N);
  private kind = new Uint8Array(N); private state = new Uint8Array(N); // 0 go 1 pause 2 dance 3 charge
  private hx = new Float32Array(N); private hz = new Float32Array(N); // home charge slot
  private band = -1; private wasActive = false;
  private drops = new Float32Array(24); // x,z pairs
  private rogue = -1; private rogueTimer = 900; private rogueCaught = 0;
  private delRobot = -1; private delStage = 0; private delT = 0; private delFrom = -1; private delTo = -1;
  private lesson = -1; private lessonHits = 0; private lessonT = 0; private lessonPos = 0; private lessonDir = 1; private lessonLo = 0.42; private lessonHi = 0.58;
  private deliveries = 0; private lessons = 0; private active = false; private depotGy = 0.18;
  private mat = new THREE.Matrix4(); private quat = new THREE.Quaternion(); private euler = new THREE.Euler();
  private pos = new THREE.Vector3(); private scl = new THREE.Vector3(); private tmp = new THREE.Color();

  constructor(private game: Game) {
    (game as any).robots = this;
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#d8f6ff;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;text-align:center';
    game.hud.region('bc').appendChild(this.hint);
    try { const v = game.city.heightAt(DEPOT_X, DEPOT_Z); if (Number.isFinite(v)) this.depotGy = v; } catch { /* flat */ }
    for (let i = 0; i < N; i++) {
      this.kind[i] = i % 4; this.charge[i] = 55 + ((i * 37) % 45); this.phase[i] = (i * 0.6180339887) % 1;
      const a = (i / N) * Math.PI * 2, r = 13 + (i % 3) * 3.2;
      this.hx[i] = DEPOT_X + Math.cos(a) * r; this.hz[i] = DEPOT_Z + Math.sin(a) * r;
      this.x[i] = this.hx[i]; this.z[i] = this.hz[i]; this.tx[i] = this.x[i]; this.tz[i] = this.z[i];
      this.yaw[i] = -a; this.wait[i] = (i % 7) * 0.4;
    }
    let d = 0;
    for (let gx = -246; gx <= 246 && d < 24; gx += PITCH) for (let gz = -164; gz <= 246 && d < 24; gz += PITCH) {
      const ox = (gx + 14 + (d % 3) * 2), oz = gz + ((d % 2) ? 14 : -14);
      this.drops[d++] = ox; this.drops[d++] = oz;
    }
    const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.35, metalness: 0.55, emissive: 0x10202a, emissiveIntensity: 0.6 });
    this.mesh = new THREE.InstancedMesh(robotGeometry(), mat, N);
    this.mesh.name = 'robot-fleet'; this.mesh.frustumCulled = false; this.mesh.visible = false;
    if (this.mesh.instanceMatrix.setUsage) this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    for (let i = 0; i < N; i++) { this.tmp.setHex(KIND_HEX[this.kind[i]]); this.mesh.setColorAt(i, this.tmp); }
    if (this.mesh.instanceColor) this.mesh.instanceColor.needsUpdate = true;
    game.gfx.scene.add(this.mesh);
    this.depot = new THREE.Mesh(depotGeometry(this.depotGy), new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.8, metalness: 0.2 }));
    this.depot.name = 'robot-depot'; game.gfx.scene.add(this.depot);
  }

  debug() {
    return { active: this.active, visible: this.mesh.visible, robots: N, rogue: this.rogue >= 0,
      rogueIndex: this.rogue, band: this.band, deliveries: this.deliveries, lessons: this.lessons,
      deliveryStage: this.delStage, lessonHits: this.lessonHits, tod: +this.game.gfx.timeOfDay.toFixed(2) };
  }

  private ground(x: number, z: number): number {
    try { const v = this.game.city.heightAt(x, z); if (Number.isFinite(v)) return v; } catch { /* flat */ }
    return 0.18;
  }
  private setHint(t: string) { this.hint.textContent = t; this.hint.style.opacity = t ? '1' : '0'; }
  private bandOf(h: number): number { return h >= 6 && h < 12 ? 0 : h < 18 ? 1 : h < 22 ? 2 : 3; }
  private assign(i: number, band: number, t: number) {
    const c = this.kind[i];
    if (band === 3 || this.charge[i] < 15) { this.tx[i] = this.hx[i]; this.tz[i] = this.hz[i]; this.state[i] = 0; return; }
    if (band === 0) { // sweep sidewalks around a crossing
      const gx = Math.round((DEPOT_X + (Math.random() - 0.5) * 420) / PITCH) * PITCH;
      const gz = Math.round((DEPOT_Z + (Math.random() - 0.5) * 420) / PITCH) * PITCH;
      if (Math.random() < 0.5) { this.tx[i] = gx + (Math.random() < 0.5 ? 11.5 : -11.5); this.tz[i] = gz + (Math.random() - 0.5) * 30; }
      else { this.tz[i] = gz + (Math.random() < 0.5 ? 11.5 : -11.5); this.tx[i] = gx + (Math.random() - 0.5) * 30; }
      this.state[i] = 0;
    } else if (band === 1) { // parcels between doors
      const k = Math.floor(Math.random() * (this.drops.length / 2));
      this.tx[i] = this.drops[k * 2] + (Math.random() - 0.5) * 4; this.tz[i] = this.drops[k * 2 + 1] + (Math.random() - 0.5) * 4;
      this.state[i] = 0;
    } else if (c === 3) { // dance-bots: plaza circle south of depot
      const a = this.phase[i] * Math.PI * 2 + t * 0.25;
      this.tx[i] = DEPOT_X + Math.cos(a) * 9; this.tz[i] = DEPOT_Z - 22 + Math.sin(a) * 5; this.state[i] = 2;
    } else { // crossing duty
      const gx = Math.round((DEPOT_X + (Math.random() - 0.5) * 420) / PITCH) * PITCH;
      const gz = Math.round((DEPOT_Z + (Math.random() - 0.5) * 420) / PITCH) * PITCH;
      this.tx[i] = gx + (Math.random() < 0.5 ? 11.5 : -11.5); this.tz[i] = gz + (Math.random() < 0.5 ? 11.5 : -11.5);
      this.state[i] = 0;
    }
  }

  fixedUpdate(dt: number) {
    if (dt <= 0) return;
    const g = this.game, p = g.player.position, tod = g.gfx.timeOfDay, band = this.bandOf(tod);
    let near = Math.hypot(p.x - DEPOT_X, p.z - DEPOT_Z);
    for (let i = 0; i < N; i++) { const d = Math.hypot(p.x - this.x[i], p.z - this.z[i]); if (d < near) near = d; }
    this.active = near <= MAX_DIST;
    if (!this.active) { this.mesh.visible = false; return; }
    if (band !== this.band) {
      this.band = band;
      for (let i = 0; i < N; i++) if (i !== this.rogue && i !== this.delRobot) this.assign(i, band, g.time);
    }
    this.mesh.visible = true;
    const t = g.time;
    for (let i = 0; i < N; i++) {
      if (i === this.delRobot) { // escort the player during a delivery run
        const fx = Math.sin(g.player.facing), fz = Math.cos(g.player.facing);
        this.tx[i] = p.x - fx * 3.2; this.tz[i] = p.z - fz * 3.2; this.state[i] = 0;
      } else if (i === this.rogue) {
        this.tx[i] = DEPOT_X + 17; this.tz[i] = DEPOT_Z - 17;
      }
      const dx = this.tx[i] - this.x[i], dz = this.tz[i] - this.z[i], dist = Math.hypot(dx, dz);
      let speed = 0;
      if (this.state[i] === 2) { // dancing: glide toward the plaza spot, bob hard
        if (dist > 0.4) {
          speed = 1.6; const want = Math.atan2(dx, dz); let dYaw = want - this.yaw[i];
          while (dYaw > Math.PI) dYaw -= Math.PI * 2; while (dYaw < -Math.PI) dYaw += Math.PI * 2;
          this.yaw[i] += dYaw * Math.min(1, dt * 6);
          this.x[i] += Math.sin(this.yaw[i]) * Math.min(speed, dist / Math.max(dt, 0.001)) * dt;
          this.z[i] += Math.cos(this.yaw[i]) * Math.min(speed, dist / Math.max(dt, 0.001)) * dt;
        } else this.yaw[i] += dt * 1.4;
      } else if (this.state[i] === 1) {
        this.wait[i] -= dt;
        if (this.wait[i] <= 0) this.assign(i, this.band, t);
        this.yaw[i] += Math.sin(t * 0.6 + this.phase[i] * 6.28) * dt * 0.4; // wardens scan traffic
      } else if (dist > 0.5) {
        speed = i === this.rogue ? 5.5 : this.band === 3 ? 2.4 : this.kind[i] === 1 ? 2.9 : 2.2;
        const want = Math.atan2(dx, dz); let dYaw = want - this.yaw[i];
        while (dYaw > Math.PI) dYaw -= Math.PI * 2; while (dYaw < -Math.PI) dYaw += Math.PI * 2;
        this.yaw[i] += dYaw * Math.min(1, dt * 6);
        const s = Math.min(speed, dist / Math.max(dt, 0.001));
        this.x[i] += Math.sin(this.yaw[i]) * s * dt; this.z[i] += Math.cos(this.yaw[i]) * s * dt;
      }
      if (this.state[i] === 0 && dist <= 0.5) {
        if (this.band === 3 || (i !== this.rogue && this.charge[i] < 15)) this.state[i] = 3;
        else if (this.state[i] !== 2) { this.state[i] = 1; this.wait[i] = 1.2 + this.phase[i] * 3; }
      }
      if (this.state[i] === 3) {
        this.charge[i] = Math.min(100, this.charge[i] + dt * 7);
        if (this.charge[i] >= 99 && this.band !== 3) this.assign(i, this.band, t);
      } else if (speed > 0 || this.state[i] === 2) this.charge[i] = Math.max(0, this.charge[i] - dt * 0.08);
      const bob = this.state[i] === 2 ? Math.abs(Math.sin(t * 6 + this.phase[i] * 6.28)) * 0.16
        : speed > 0 ? Math.abs(Math.sin(t * 9 + this.phase[i] * 6.28)) * 0.04 : 0;
      this.euler.set(0, this.yaw[i], this.state[i] === 2 ? Math.sin(t * 6 + this.phase[i] * 6.28) * 0.12 : 0);
      this.quat.setFromEuler(this.euler);
      this.pos.set(this.x[i], this.ground(this.x[i], this.z[i]) + bob, this.z[i]);
      this.scl.set(1, 1, 1);
      this.mat.compose(this.pos, this.quat, this.scl); this.mesh.setMatrixAt(i, this.mat);
    }
    this.mesh.instanceMatrix.needsUpdate = true;
  }

  private nearest(kind: number, maxD: number): number {
    const p = this.game.player.position; let best = -1, bd = maxD;
    for (let i = 0; i < N; i++) if (this.kind[i] === kind) { const d = Math.hypot(p.x - this.x[i], p.z - this.z[i]); if (d < bd) { bd = d; best = i; } }
    return best;
  }
  private pay(amount: number, reason: string) { this.game.bus.emit('cash', { amount, reason }); }

  private startDelivery(robot: number) {
    if (this.game.player.cash < 10) { this.game.bus.emit('toast', { big: 'PARCEL FEE', small: 'A delivery run costs 10 dollars' }); return; }
    const n = this.drops.length / 2;
    this.delFrom = Math.floor(Math.random() * n); this.delTo = (this.delFrom + 1 + Math.floor(Math.random() * (n - 1))) % n;
    this.delRobot = robot; this.delStage = 0; this.delT = 90; this.deliveries++;
    this.pay(-10, 'robot delivery fee');
    this.game.bus.emit('toast', { big: 'DELIVERY RUN!', small: 'Grab the parcel at the orange blip, then deliver to the green blip' });
  }
  private startLesson(robot: number) {
    if (this.game.player.cash < 5) { this.game.bus.emit('toast', { big: 'DANCE LESSON', small: 'A lesson costs 5 dollars' }); return; }
    this.lesson = robot; this.lessonHits = 0; this.lessonT = 30; this.lessonPos = 0; this.lessonDir = 1;
    this.lessonLo = 0.42; this.lessonHi = 0.58; this.lessons++;
    this.pay(-5, 'robot dance lesson');
    this.game.bus.emit('toast', { big: 'DANCE LESSON!', small: 'Press E when the marker is in the green zone - 6 hits wins 25 dollars' });
  }

  update(dt: number) {
    if (dt <= 0) return;
    const g = this.game, p = g.player.position;
    this.rogueTimer -= dt;
    if (this.rogue < 0 && this.rogueTimer <= 0) {
      let best = -1, bd = 1e9;
      for (let i = 0; i < N; i++) if (this.kind[i] === 1 && i !== this.delRobot) { const d = Math.hypot(p.x - this.x[i], p.z - this.z[i]); if (d < bd) { bd = d; best = i; } }
      if (best >= 0) { this.rogue = best; g.bus.emit('toast', { big: 'ROGUE ROBOT!', small: 'A parcel bot is stealing boxes - catch it within 2 minutes for 100 dollars' }); }
      this.rogueTimer = 900;
    }
    if (this.rogue >= 0) {
      const rx = this.x[this.rogue], rz = this.z[this.rogue];
      if (Math.hypot(p.x - rx, p.z - rz) < 3) {
        this.rogue = -1; this.rogueCaught++; this.pay(100, 'rogue robot caught');
        g.bus.emit('toast', { big: 'ROGUE CAUGHT!', small: '+100 dollars - it stops stealing parcel boxes' });
      } else if (Math.hypot(rx - (DEPOT_X + 17), rz - (DEPOT_Z - 17)) < 2) {
        this.rogue = -1; g.bus.emit('toast', { big: 'ROGUE ESCAPED', small: 'It charged up and ran. Another will surface in 15 minutes' });
      }
      if (this.rogue >= 0 && Math.hypot(p.x - rx, p.z - rz) < 200) g.frameBlips.push({ x: rx, z: rz, color: '#ff4757', size: 2 });
    }
    // delivery run progress
    if (this.delRobot >= 0) {
      this.delT -= dt;
      const target = this.delStage === 0 ? this.delFrom : this.delTo;
      const tx = this.drops[target * 2], tz = this.drops[target * 2 + 1];
      if (!g.player.vehicle && Math.hypot(p.x - tx, p.z - tz) < 3) {
        if (this.delStage === 0) { this.delStage = 1; g.bus.emit('toast', { big: 'PARCEL GRABBED', small: 'Now deliver it to the green blip' }); }
        else {
          const prize = Math.round(60 + 90 * Math.max(0, this.delT) / 90);
          this.pay(prize, 'robot delivery'); this.delRobot = -1; this.delStage = 0;
          g.bus.emit('toast', { big: 'DELIVERED!', small: `+${prize} dollars - nice legs, human` });
        }
      }
      if (this.delT <= 0) { this.delRobot = -1; this.delStage = 0; g.bus.emit('toast', { big: 'DELIVERY TOO LATE', small: 'The parcel robot gave up waiting' }); }
      if (this.delRobot >= 0) g.frameBlips.push({ x: tx, z: tz, color: this.delStage === 0 ? '#ff9f2e' : '#37e6a0', size: 2 });
    }
    // dance lesson timing bar
    if (this.lesson >= 0) {
      this.lessonT -= dt; this.lessonPos += this.lessonDir * dt * 1.15;
      if (this.lessonPos > 1) { this.lessonPos = 2 - this.lessonPos; this.lessonDir = -1; }
      if (this.lessonPos < 0) { this.lessonPos = -this.lessonPos; this.lessonDir = 1; }
      if (this.lessonT <= 0) { this.lesson = -1; g.bus.emit('toast', { big: 'LESSON OVER', small: 'Out of time - the dance-bot keeps its 5 dollars' }); }
      else if (g.input.pressed('KeyE')) {
        if (this.lessonPos >= this.lessonLo && this.lessonPos <= this.lessonHi) {
          this.lessonHits++; this.lessonLo = 0.35 + Math.random() * 0.15; this.lessonHi = this.lessonLo + 0.14;
          if (this.lessonHits >= 6) { this.lesson = -1; this.pay(25, 'dance lesson'); g.bus.emit('toast', { big: 'GROOVE MASTER!', small: '+25 dollars - the plaza applauds' }); }
          else g.bus.emit('toast', { big: `HIT ${this.lessonHits}/6`, small: 'Keep the beat - press E in the green zone' });
        } else g.bus.emit('toast', { big: 'OFF BEAT', small: 'Wait for the green zone' });
      }
    }
    if (Math.hypot(p.x - DEPOT_X, p.z - DEPOT_Z) < 200) g.frameBlips.push({ x: DEPOT_X, z: DEPOT_Z, color: '#37e6a0' });
    if (this.lesson >= 0) {
      this.setHint(`DANCE LESSON ${this.lessonHits}/6  marker ${Math.round(this.lessonPos * 100)}%  green ${Math.round(this.lessonLo * 100)}-${Math.round(this.lessonHi * 100)}%  ${Math.ceil(this.lessonT)}s`);
      return;
    }
    if (!g.player.vehicle && !g.dead && this.active) {
      const parcel = this.delRobot < 0 ? this.nearest(1, 3.5) : -1;
      const dance = this.delRobot < 0 ? this.nearest(3, 3.5) : -1;
      if (parcel >= 0) this.setHint('E - Parcel delivery run - 10 dollars (90 s, two blips)');
      else if (dance >= 0) this.setHint('E - Dance lesson - 5 dollars (6 hits in the green)');
      else if (this.delRobot >= 0) this.setHint(this.delStage === 0 ? `DELIVER: grab parcel at orange blip - ${Math.ceil(this.delT)}s` : `DELIVER: drop parcel at green blip - ${Math.ceil(this.delT)}s`);
      else if (this.rogue >= 0) this.setHint('ROGUE ROBOT on the red blip - catch it within 3 m for 100 dollars');
      else {
        let bi = -1, bd = 12;
        for (let i = 0; i < N; i++) { const d = Math.hypot(p.x - this.x[i], p.z - this.z[i]); if (d < bd) { bd = d; bi = i; } }
        this.setHint(bi >= 0 ? `ROBOT #${bi + 1} ${KIND_NAMES[this.kind[bi]]} - charge ${Math.round(this.charge[bi])}% - ${this.band === 3 ? 'charging at depot' : 'on shift'}` : '');
      }
      if (g.input.pressed('KeyE')) {
        if (parcel >= 0) this.startDelivery(parcel);
        else if (dance >= 0) this.startLesson(dance);
      }
    } else if (this.delRobot >= 0) this.setHint(this.delStage === 0 ? `DELIVER: grab parcel at orange blip - ${Math.ceil(this.delT)}s` : `DELIVER: drop parcel at green blip - ${Math.ceil(this.delT)}s`);
    else this.setHint('');
  }
}

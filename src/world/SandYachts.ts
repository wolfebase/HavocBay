/**
 * S386 — Sand Yacht Racing. A dune-strip course at (561, 446) on the free
 * flat ground east of the city (at 123, 410 it covered two streets): 4 marker poles, a start hut, a windsock and 6
 * instanced sail carts (3 AI racers in 3 liveries, 2 parked, 1 player cart).
 * Press E at the hut for a 15 dollar, 10 minute rental: W/S throttle, A/D
 * steer + trim the sail, hold E for a gust burst that drains stamina. A gust
 * over 20 km/h while bursting (or empty stamina) capsizes you at the last
 * pole. 3 laps in under 3 real minutes pays 150-350 dollars, scaled by time
 * and by beating the best AI lap. Open 08:00-19:00. Kit + carts + poles = 3 draws.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { mats } from '../render/Mats';

const CX = 561, CZ = 446;
const HUT = { x: CX, z: CZ + 28 };
const START = { x: CX, z: CZ - 20, yaw: Math.PI };
const POLES = [
  { x: CX - 40, z: CZ - 20 }, { x: CX + 40, z: CZ - 20 }, { x: CX + 40, z: CZ + 20 }, { x: CX - 40, z: CZ + 20 },
];
const SESSION = 600, RACE_LIMIT = 180, RENT = 15;
const LIVERIES = [0xe23b2e, 0x2456d6, 0xf2b705];

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count;
  const c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
const flat = (g: THREE.BufferGeometry) => { const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n; };
function part(g: THREE.BufferGeometry, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0, hex = 0xffffff) {
  g.rotateX(rx); g.rotateY(ry); g.rotateZ(rz); g.translate(x, y, z);
  return tint(flat(g), hex);
}

export class SandYachts implements System {
  private group = new THREE.Group();
  private carts!: THREE.InstancedMesh;
  private poles!: THREE.InstancedMesh;
  private base = 0.18;
  private hint: HTMLDivElement; private hud: HTMLDivElement;
  private lastHint = ''; private lastHud = ''; private hudT = 0;
  private wasVisible = false; private announced = false;
  private riding = false; private sessionT = 0; private raceT = 0;
  private rx = START.x; private rz = START.z; private yaw = START.yaw; private speed = 0;
  private nextPole = 1; private laps = 0; private lapStart = 0; private bestLap = 0;
  private stamina = 100; private bursting = false; private trim = 0;
  private lastPole = { x: START.x, z: START.z };
  private wind = 12; private gustT = 8; private gustWarned = false;
  private aiX = new Float32Array(3); private aiZ = new Float32Array(3);
  private aiYaw = new Float32Array(3); private aiPole = new Int8Array(3);
  private aiLapT = new Float32Array(3); private aiBest = new Float32Array(3).fill(1e9);
  private mat = new THREE.Matrix4(); private quat = new THREE.Quaternion();
  private euler = new THREE.Euler(); private pos = new THREE.Vector3(); private scl = new THREE.Vector3();
  private tmp = new THREE.Color();

  constructor(private game: Game) {
    (game as any).sandYachts = this;
    try { const y = game.city.heightAt(CX, CZ); if (Number.isFinite(y)) this.base = y; } catch { /* flat fallback */ }
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffe9c8;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'position:fixed;left:50%;bottom:132px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:20px;font-weight:700;letter-spacing:2px;color:#fff;background:rgba(10,12,20,.72);border:2px solid #ffb400;border-radius:10px;padding:8px 16px;pointer-events:none;opacity:0;z-index:30;text-align:center;white-space:pre';
    (document.getElementById('ui') ?? document.body).appendChild(this.hud);
    this.buildKit(); this.buildPoles(); this.buildCarts();
    for (let i = 0; i < 3; i++) {
      this.aiX[i] = POLES[i].x + (i - 1) * 3; this.aiZ[i] = POLES[i].z + 2;
      this.aiPole[i] = (i + 1) % 4; this.aiYaw[i] = Math.PI / 2;
    }
    this.group.visible = false;
    game.gfx.scene.add(this.group);
  }

  debug() {
    return {
      active: this.riding, visible: this.group.visible, carts: 6, laps: this.laps,
      riding: this.riding, lap: this.laps + 1, nextPole: this.nextPole, speed: +this.speed.toFixed(2),
      stamina: Math.round(this.stamina), wind: Math.round(this.wind), bestLap: +this.bestLap.toFixed(1),
      aiBest: Math.min(...this.aiBest) === 1e9 ? 0 : +Math.min(...this.aiBest).toFixed(1),
      open: this.open(), x: +this.rx.toFixed(1), z: +this.rz.toFixed(1),
    };
  }

  private open() { const h = this.game.gfx.timeOfDay; return h >= 8 && h < 19; }

  private buildKit() {
    const b = this.base, parts: THREE.BufferGeometry[] = [];
    parts.push(part(new THREE.BoxGeometry(96, 0.5, 56), CX, b - 0.25, CZ, 0, 0, 0, 0xd9c391));
    parts.push(part(new THREE.BoxGeometry(96, 0.1, 56), CX, b + 0.03, CZ, 0, 0, 0, 0xe8d6a4));
    parts.push(part(new THREE.BoxGeometry(84, 0.06, 44), CX, b + 0.08, CZ, 0, 0, 0, 0xefe0b2));
    for (let i = 0; i < 5; i++) {
      const z = CZ - 20 + i * 10;
      parts.push(part(new THREE.BoxGeometry(84, 0.04, 0.5), CX, b + 0.11, z, 0, 0, 0, 0xf2b705));
      parts.push(part(new THREE.BoxGeometry(0.5, 0.04, 44), CX - 40 + i * 20, b + 0.11, CZ, 0, 0, 0, 0xf2b705));
    }
    for (const [x, z] of [[CX - 47, CZ - 27], [CX + 47, CZ - 27], [CX - 47, CZ + 27], [CX + 47, CZ + 27], [CX - 47, CZ], [CX + 47, CZ]]) {
      parts.push(part(new THREE.SphereGeometry(1.1, 10, 8), x, b + 1.1, z, 0, 0, 0, 0xc9b07a));
      parts.push(part(new THREE.SphereGeometry(0.55, 8, 6), x + 0.7, b + 1.7, z + 0.5, 0, 0, 0, 0xa8905e));
    }
    for (const [x, z] of [[CX - 37, CZ - 24], [CX + 37, CZ - 24], [CX - 37, CZ + 24], [CX + 37, CZ + 24]]) {
      parts.push(part(new THREE.CylinderGeometry(0.09, 0.11, 1.4, 8), x, b + 0.7, z, 0, 0, 0, 0x8a6f3f));
      parts.push(part(new THREE.SphereGeometry(0.22, 8, 6), x, b + 1.45, z, 0, 0, 0, 0x2fa84f));
    }
    for (const sx of [-3, 3]) {
      parts.push(part(new THREE.BoxGeometry(0.14, 2.3, 0.14), HUT.x + sx, b + 1.15, HUT.z, 0, 0, 0, 0x6b4a2a));
      parts.push(part(new THREE.BoxGeometry(0.14, 2.3, 0.14), HUT.x + sx, b + 1.15, HUT.z + 3, 0, 0, 0, 0x6b4a2a));
    }
    parts.push(part(new THREE.BoxGeometry(7.4, 0.18, 4.2), HUT.x, b + 2.4, HUT.z + 1.5, -0.28, 0, 0, 0xc94f2e));
    parts.push(part(new THREE.BoxGeometry(6.6, 0.12, 3.4), HUT.x, b + 2.24, HUT.z + 1.5, -0.28, 0, 0, 0xe8c98a));
    parts.push(part(new THREE.BoxGeometry(6.4, 1.1, 0.12), HUT.x, b + 1.4, HUT.z + 3.05, 0, 0, 0, 0xf2b705));
    parts.push(part(new THREE.BoxGeometry(6.4, 0.5, 0.1), HUT.x, b + 1.55, HUT.z + 3.12, 0, 0, 0, 0x2456d6));
    parts.push(part(new THREE.CylinderGeometry(0.07, 0.09, 4.5, 8), CX - 8, b + 2.25, CZ + 26, 0, 0, 0, 0x555a66));
    parts.push(part(new THREE.CylinderGeometry(0.06, 0.06, 1.6, 8), CX - 7, b + 4.5, CZ + 26, 0, 0, Math.PI / 2.4, 0xff7a1a));
    const mesh = new THREE.Mesh(mergeGeometries(parts, false)!, mats.std({ vertexColors: true, roughness: 0.95 }));
    mesh.name = 'sand-yacht-kit'; mesh.matrixAutoUpdate = false;
    this.group.add(mesh);
  }

  private poleGeometry(): THREE.BufferGeometry {
    const parts: THREE.BufferGeometry[] = [];
    parts.push(part(new THREE.CylinderGeometry(0.09, 0.12, 2.6, 8), 0, 1.3, 0, 0, 0, 0, 0x333845));
    parts.push(part(new THREE.BoxGeometry(2.2, 0.5, 0.08), 0, 2.45, 0, 0, 0, 0, 0xffffff));
    parts.push(part(new THREE.TorusGeometry(0.85, 0.07, 8, 20), 0, 0.85, 0, 0, 0, 0, 0xffffff));
    return mergeGeometries(parts, false)!;
  }

  private buildPoles() {
    this.poles = new THREE.InstancedMesh(this.poleGeometry(), mats.std({ vertexColors: true, emissive: 0xff9500, emissiveIntensity: 0.55, roughness: 0.5 }), POLES.length);
    this.poles.name = 'sand-yacht-poles'; this.poles.frustumCulled = false;
    this.poles.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.refreshPoles(0);
    this.group.add(this.poles);
  }

  private refreshPoles(t: number) {
    for (let i = 0; i < POLES.length; i++) {
      const isNext = this.riding && i === this.nextPole;
      const s = isNext ? 1 + Math.sin(t * 5) * 0.1 : 1;
      this.euler.set(0, Math.PI / 2, 0, 'YXZ'); this.quat.setFromEuler(this.euler);
      this.pos.set(POLES[i].x, this.base, POLES[i].z); this.scl.set(s, s, s);
      this.mat.compose(this.pos, this.quat, this.scl); this.poles.setMatrixAt(i, this.mat);
      this.tmp.setHex(isNext ? 0xffb400 : 0xe23b2e); this.poles.setColorAt(i, this.tmp);
    }
    this.poles.instanceMatrix.needsUpdate = true;
    if (this.poles.instanceColor) this.poles.instanceColor.needsUpdate = true;
  }

  private cartGeometry(): THREE.BufferGeometry {
    const parts: THREE.BufferGeometry[] = [];
    parts.push(part(new THREE.BoxGeometry(1.1, 0.28, 3.2), 0, 0.55, 0, 0, 0, 0, 0xffffff));
    parts.push(part(new THREE.BoxGeometry(0.8, 0.5, 1.2), 0, 0.95, -0.6, 0, 0, 0, 0x2b3a55));
    parts.push(part(new THREE.CylinderGeometry(0.3, 0.3, 0.16, 10), -0.62, 0.3, 1.1, 0, 0, Math.PI / 2, 0x222222));
    parts.push(part(new THREE.CylinderGeometry(0.3, 0.3, 0.16, 10), 0.62, 0.3, 1.1, 0, 0, Math.PI / 2, 0x222222));
    parts.push(part(new THREE.CylinderGeometry(0.3, 0.3, 0.16, 10), -0.62, 0.3, -1.1, 0, 0, Math.PI / 2, 0x222222));
    parts.push(part(new THREE.CylinderGeometry(0.3, 0.3, 0.16, 10), 0.62, 0.3, -1.1, 0, 0, Math.PI / 2, 0x222222));
    parts.push(part(new THREE.CylinderGeometry(0.05, 0.05, 4.2, 7), 0, 2.6, -0.9, -0.12, 0, 0, 0x777d88));
    parts.push(part(new THREE.BoxGeometry(0.06, 2.7, 1.7), 0.1, 2.6, -0.75, 0, 0, 0, 0xffffff));
    parts.push(part(new THREE.SphereGeometry(0.16, 8, 6), 0, 1.35, 0.15, 0, 0, 0, 0xc98f6b));
    return mergeGeometries(parts, false)!;
  }

  private buildCarts() {
    this.carts = new THREE.InstancedMesh(this.cartGeometry(), mats.std({ vertexColors: true, roughness: 0.6, metalness: 0.1 }), 6);
    this.carts.name = 'sand-yachts'; this.carts.frustumCulled = false;
    this.carts.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    for (let i = 0; i < 6; i++) { this.tmp.setHex(LIVERIES[i % 3]); this.carts.setColorAt(i, this.tmp); }
    if (this.carts.instanceColor) this.carts.instanceColor.needsUpdate = true;
    this.group.add(this.carts);
  }

  private setCart(i: number, x: number, z: number, yaw: number, heel = 0) {
    this.euler.set(0, yaw, heel, 'YXZ'); this.quat.setFromEuler(this.euler);
    this.pos.set(x, this.base, z); this.scl.set(1, 1, 1);
    this.mat.compose(this.pos, this.quat, this.scl); this.carts.setMatrixAt(i, this.mat);
  }

  private mount() {
    const g = this.game, p = g.player;
    if (p.cash < RENT) { g.bus.emit('toast', { big: 'NOT ENOUGH CASH', small: `Sand yacht rental is ${RENT} dollars` }); return; }
    g.bus.emit('cash', { amount: -RENT, reason: 'Sand yacht rental' });
    this.riding = true; this.rx = START.x; this.rz = START.z; this.yaw = START.yaw; this.speed = 0;
    this.sessionT = 0; this.raceT = 0; this.nextPole = 1; this.laps = 0; this.lapStart = 0; this.bestLap = 0;
    this.stamina = 100; this.bursting = false; this.trim = 0;
    this.lastPole = { x: START.x, z: START.z };
    p.frozen = true;
    p.teleport(new THREE.Vector3(this.rx, this.base, this.rz));
    p.facing = this.yaw;
    g.bus.emit('toast', { big: 'SAND YACHT', small: 'W/S throttle · A/D steer + trim · hold E for a gust burst · 3 laps, 4 poles' });
  }

  private dismount(reason: string, pay: number, respawnAtStart = false) {
    const g = this.game, p = g.player;
    this.riding = false; this.bursting = false; this.hud.style.opacity = '0';
    p.frozen = false; p.velocity.set(0, 0, 0);
    const tx = respawnAtStart ? START.x : this.rx, tz = respawnAtStart ? START.z : this.rz;
    p.teleport(new THREE.Vector3(tx, this.base, tz)); p.facing = this.yaw;
    if (pay > 0) g.bus.emit('cash', { amount: pay, reason: 'Sand yacht race' });
    g.bus.emit('toast', { big: 'ASHORE', small: reason + (pay > 0 ? ` +${pay} dollars` : '') });
  }

  private capsize() {
    const g = this.game;
    g.shake += 0.05;
    g.bus.emit('toast', { big: 'CAPSIZED!', small: 'Gust burst in strong wind — back to the last pole, lap reset' });
    this.rx = this.lastPole.x; this.rz = this.lastPole.z; this.speed = 0; this.stamina = 40;
    const idx = POLES.findIndex(p => p.x === this.lastPole.x && p.z === this.lastPole.z);
    this.nextPole = idx >= 0 ? (idx + 1) % POLES.length : 1;
    this.lapStart = this.raceT;
  }

  private updateAi(dt: number) {
    for (let i = 0; i < 3; i++) {
      const t = POLES[this.aiPole[i]];
      const dx = t.x - this.aiX[i], dz = t.z - this.aiZ[i], d = Math.hypot(dx, dz);
      const targetYaw = Math.atan2(dx, dz);
      let dy = targetYaw - this.aiYaw[i]; dy = Math.atan2(Math.sin(dy), Math.cos(dy));
      this.aiYaw[i] += THREE.MathUtils.clamp(dy, -2.2 * dt, 2.2 * dt);
      const sp = this.open() ? 9.5 + i * 0.6 : 0;
      this.aiX[i] += Math.sin(this.aiYaw[i]) * sp * dt;
      this.aiZ[i] += Math.cos(this.aiYaw[i]) * sp * dt;
      if (d < 4) {
        if (this.aiPole[i] === 0 && this.raceT > 0 && this.aiLapT[i] > 0) {
          const lap = this.raceT - this.aiLapT[i];
          if (lap > 20 && lap < this.aiBest[i]) this.aiBest[i] = lap;
        }
        if (this.aiPole[i] === 0) this.aiLapT[i] = this.raceT;
        this.aiPole[i] = (this.aiPole[i] + 1) % 4;
      }
    }
  }

  private updateRide(dt: number) {
    const g = this.game, inp = g.input, p = g.player;
    if (p.vehicle || p.health <= 0 || g.dead) { this.dismount('Session over', 0); return; }
    this.sessionT += dt; this.raceT += dt;
    if (this.sessionT >= SESSION) { this.dismount('Rental time is up', 0); return; }
    if (this.raceT > RACE_LIMIT && this.laps < 3) { this.dismount('3 minutes elapsed — no finish', 0, true); return; }
    if (Math.hypot(this.rx - CX, this.rz - CZ) > 52) { this.dismount('You left the course', 0, true); return; }
    this.wind = 11 + Math.sin(g.time * 0.13) * 4 + Math.sin(g.time * 0.041) * 3;
    this.gustT -= dt;
    if (this.gustT <= 0) {
      this.gustT = 14 + Math.random() * 10;
      this.wind = 14 + Math.random() * 13;
      this.gustWarned = this.wind > 20;
      if (this.gustWarned) g.bus.emit('toast', { big: 'STRONG GUST', small: `Wind ${Math.round(this.wind)} km/h — do not burst in this` });
    }
    const steer = inp.axis('KeyA', 'KeyD');
    this.trim += (steer * 0.9 - this.trim) * Math.min(1, 6 * dt);
    this.yaw += steer * 1.7 * dt * (this.speed < 0.5 ? 0.35 : 1) * (this.speed < 0 ? -1 : 1);
    const wantRaw = inp.down('KeyW') ? 13 : inp.down('KeyS') ? -4 : 0;
    const trimBonus = 1 + 0.12 * Math.abs(this.trim);
    this.bursting = inp.down('KeyE') && Math.abs(this.speed) > 2;
    if (this.bursting) this.stamina = Math.max(0, this.stamina - 26 * dt);
    else this.stamina = Math.min(100, this.stamina + 13 * dt);
    const want = wantRaw * trimBonus * (this.bursting ? 1.45 : 1);
    this.speed += (want - this.speed) * Math.min(1, (want !== 0 ? 1.9 : 2.6) * dt);
    if (this.bursting && (this.wind > 20 || this.stamina <= 0)) { this.capsize(); return; }
    if (inp.pressed('KeyE') && Math.abs(this.speed) < 1) { this.dismount('Dismounted', 0); return; }
    this.rx += Math.sin(this.yaw) * this.speed * dt;
    this.rz += Math.cos(this.yaw) * this.speed * dt;
    if (Math.abs(this.speed) > 3) {
      const t = POLES[this.nextPole];
      if (Math.hypot(this.rx - t.x, this.rz - t.z) < 4.2) {
        this.lastPole = { x: t.x, z: t.z };
        if (this.nextPole === 0) {
          const lap = this.raceT - this.lapStart; this.lapStart = this.raceT;
          if (this.bestLap === 0 || lap < this.bestLap) this.bestLap = lap;
          this.laps++;
          if (this.laps >= 3) {
            const aiBest = Math.min(...this.aiBest);
            let pay = this.raceT < 120 ? 350 : this.raceT < 160 ? 250 : 150;
            if (this.bestLap > 0 && aiBest !== 1e9 && this.bestLap <= aiBest) pay += 50;
            this.dismount(`3 laps in ${Math.round(this.raceT)}s · best lap ${Math.round(this.bestLap)}s`, pay);
            return;
          }
          g.bus.emit('toast', { big: `LAP ${this.laps}/3`, small: `Lap time ${Math.round(lap)}s — ${Math.max(0, Math.ceil(RACE_LIMIT - this.raceT))}s left` });
        } else {
          g.bus.emit('toast', { big: `POLE ${this.nextPole + 1}/4`, small: this.nextPole === 3 ? 'Last pole of the lap' : 'Next pole is gold' });
        }
        this.nextPole = (this.nextPole + 1) % POLES.length;
      }
    }
    p.teleport(new THREE.Vector3(this.rx, this.base, this.rz));
    p.facing = this.yaw;
    this.hudT -= dt;
    if (this.hudT <= 0) {
      this.hudT = 0.1;
      const left = Math.max(0, Math.ceil(RACE_LIMIT - this.raceT));
      const line = `LAP ${Math.min(3, this.laps + 1)}/3  ·  ${Math.floor(this.speed)} m/s  ·  ${left}s left\nWIND ${Math.round(this.wind)} km/h  ·  STAMINA ${Math.round(this.stamina)}%${this.bursting ? ' · GUST BURST' : ''}`;
      if (line !== this.lastHud) { this.lastHud = line; this.hud.textContent = line; }
    }
    this.hud.style.opacity = '1';
  }

  update(dt: number) {
    if (dt <= 0) return;
    const g = this.game, p = g.player.position;
    const near = Math.hypot(p.x - CX, p.z - CZ) <= 600;
    if (this.wasVisible !== near) { this.wasVisible = near; this.group.visible = near; if (!near) this.setHint(''); }
    if (near && !this.announced) {
      this.announced = true;
      g.bus.emit('toast', { big: 'SAND YACHT COURSE', small: 'Rent a cart at the hut and race 3 laps against the AI' });
    }
    if (!near && !this.riding) return;
    g.frameBlips.push({ x: HUT.x, z: HUT.z, color: '#ffb400', size: 1.4 });
    if (this.riding) { this.updateRide(dt); }
    else if (this.open()) this.updateAi(dt);
    const t = g.time;
    for (let i = 0; i < 3; i++) {
      if (this.open()) this.setCart(i, this.aiX[i], this.aiZ[i], this.aiYaw[i], Math.sin(t * 2 + i) * 0.04);
      else this.setCart(i, CX - 27 + i * 4, CZ - 20, Math.PI / 2, 0);
    }
    this.setCart(3, CX - 13, CZ + 26, Math.PI / 2, 0);
    this.setCart(4, CX + 13, CZ + 26, -Math.PI / 2, 0);
    if (this.riding) this.setCart(5, this.rx, this.rz, this.yaw, -this.trim * 0.22);
    else this.setCart(5, START.x, START.z, START.yaw, 0);
    this.carts.instanceMatrix.needsUpdate = true;
    this.refreshPoles(t);
    if (!this.riding && near && !g.player.vehicle && !g.dead) {
      const dHut = Math.hypot(p.x - HUT.x, p.z - HUT.z);
      if (!this.open()) this.setHint(dHut < 4 ? 'Closed — yachts run 08:00-19:00' : '');
      else {
        this.setHint(dHut < 4 ? `E — Rent a sand yacht (${RENT} dollars, 3 laps)` : '');
        if (dHut < 4 && g.input.pressed('KeyE')) this.mount();
      }
    } else if (!this.riding) this.setHint('');
  }

  private setHint(text: string) {
    if (text === this.lastHint) return;
    this.lastHint = text;
    this.hint.textContent = text;
    this.hint.style.opacity = text ? '1' : '0';
  }
}

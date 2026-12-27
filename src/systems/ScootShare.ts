/**
 * S91 — The Bayline Scootshare e-scooter fleet. 20 signed docks (6 scooters
 * each) on the grid plus a rental kiosk at the (41, 0) crossing. Press E at a
 * dock to rent for 5 dollars for 15 real minutes: W accelerates, A/D steer
 * with a lean, holding E brakes. Return slow at any dock for 20-40 dollars
 * scaled by distance; a kerb crossing or a traffic near-miss at speed falls
 * the rider and respawns them at the dock with no pay. 8 AI commuters weave
 * block-perimeter loops and pause at corners. Docks + scooters are one merged
 * mesh + one InstancedMesh (plus a night glow Points draw): 3 draws total.
 * debug() for the on-air test.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';

const PITCH = 82, DOCK_X = [-164, -82, 0, 82, 164], DOCK_Z = [-164, -82, 41, 164];
const PER_DOCK = 6, DOCK_COUNT = DOCK_X.length * DOCK_Z.length;
const AI_COUNT = 8, TOTAL = DOCK_COUNT * PER_DOCK + AI_COUNT;
const RENT_COST = 5, RENT_TIME = 900, MAX_SPEED = 9.5, FALL_SPEED = 5.5;
const NEAR = 600, TINTS = [0x35e08a, 0x2ec4ff, 0xffd23e, 0xff8c1a, 0xb45cff, 0xff3e6e];

interface Dock { x: number; z: number; y: number; yaw: number; }
interface Ai { cx: number; cz: number; s: number; speed: number; wait: number; side: number; }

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
function hash(i: number, salt: number): number {
  let h = (i * 2654435761 + salt * 40503) >>> 0;
  h ^= h >>> 13; h = Math.imul(h, 0x85ebca6b); h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}
/** Low-poly e-scooter facing +Z: deck, stem, bars, two wheels, lamp. */
function scooterGeo(): THREE.BufferGeometry {
  const p: THREE.BufferGeometry[] = [];
  part(p, new THREE.BoxGeometry(0.24, 0.05, 1.15), 0xffffff, 0, 0.28, 0);
  part(p, new THREE.BoxGeometry(0.28, 0.07, 0.28), 0x2b2f36, 0, 0.24, -0.45);
  part(p, new THREE.BoxGeometry(0.05, 0.62, 0.05), 0x9aa0aa, 0, 0.6, 0.38, -0.12);
  part(p, new THREE.BoxGeometry(0.52, 0.05, 0.06), 0x2b2f36, 0, 0.92, 0.33);
  part(p, new THREE.CylinderGeometry(0.17, 0.17, 0.08, 12), 0x16181b, 0, 0.17, 0.48, Math.PI / 2);
  part(p, new THREE.CylinderGeometry(0.17, 0.17, 0.08, 12), 0x16181b, 0, 0.17, -0.48, Math.PI / 2);
  part(p, new THREE.SphereGeometry(0.06, 8, 6), 0xffe9a0, 0, 0.82, 0.47);
  return mergeGeometries(p, false)!;
}

export class ScootShare implements System {
  private group = new THREE.Group();
  private scooters!: THREE.InstancedMesh;
  private glows!: THREE.Points;
  private docks: Dock[] = [];
  private ai: Ai[] = [];
  private homeX = new Float32Array(TOTAL); // docked slot / AI start pose
  private homeZ = new Float32Array(TOTAL);
  private homeYaw = new Float32Array(TOTAL);
  private hint: HTMLDivElement;
  private hud: HTMLDivElement;
  private mat = new THREE.Matrix4(); private quat = new THREE.Quaternion();
  private euler = new THREE.Euler(); private pos = new THREE.Vector3();
  private scl = new THREE.Vector3(1, 1, 1); private tmpCol = new THREE.Color();
  private visible = false;
  private riding = false; private rideIdx = -1; private originDock = -1;
  private yaw = 0; private speed = 0; private dist = 0; private left = 0;
  private wasRoad = false; private lastDock = -1; private hudT = 0;
  private lastHint = ''; private lastHud = '';

  constructor(private game: Game) {
    (game as any).scooters = this;
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffe9c8;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center;white-space:nowrap';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'position:fixed;left:50%;top:64px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#fff;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center;white-space:nowrap';
    (document.getElementById('ui') ?? document.body).appendChild(this.hud);
    this.buildDocks();
    this.buildScooters();
    this.buildGlows();
    game.gfx.scene.add(this.group);
    game.bus.on('playerDied', () => { if (this.riding) this.endRide(false, 'You got hurt'); });
  }

  debug() {
    return {
      active: this.riding || this.visible, visible: this.visible, scooters: TOTAL,
      rented: this.riding, rentedIndex: this.rideIdx, distance: Math.round(this.dist),
      remaining: Math.max(0, Math.round(this.left)), docks: DOCK_COUNT,
    };
  }

  private nearestDock(x: number, z: number): number {
    let best = -1, bd = 1e9;
    for (let i = 0; i < this.docks.length; i++) {
      const d = Math.hypot(this.docks[i].x - x, this.docks[i].z - z);
      if (d < bd) { bd = d; best = i; }
    }
    return best;
  }
  private onRoad(x: number, z: number): boolean {
    const rx = Math.abs(((x % PITCH) + PITCH) % PITCH - PITCH / 2);
    const rz = Math.abs(((z % PITCH) + PITCH) % PITCH - PITCH / 2);
    return Math.min(rx, PITCH - rx) < 9 || Math.min(rz, PITCH - rz) < 9;
  }
  private groundY(x: number, z: number) { return this.game.city.heightAt(x, z); }

  private buildDocks() {
    const p: THREE.BufferGeometry[] = [];
    for (let di = 0; di < DOCK_COUNT; di++) {
      const x = DOCK_X[di % DOCK_X.length] + 11.5, z = DOCK_Z[Math.floor(di / DOCK_X.length)] + 11.5;
      const y = this.groundY(x, z);
      this.docks.push({ x, z, y, yaw: Math.PI / 4 });
      part(p, new THREE.BoxGeometry(5.2, 0.08, 3.4), 0x3a4a52, x, y + 0.04, z, 0, Math.PI / 4);
      part(p, new THREE.BoxGeometry(5.4, 0.05, 0.4), 0xffd23e, x, y + 0.09, z - 1.8, 0, Math.PI / 4);
      part(p, new THREE.BoxGeometry(5.4, 0.05, 0.4), 0xffd23e, x, y + 0.09, z + 1.8, 0, Math.PI / 4);
      part(p, new THREE.BoxGeometry(0.09, 2.6, 0.09), 0x9aa0aa, x + 2.4, y + 1.3, z - 1.4);
      part(p, new THREE.BoxGeometry(1.3, 0.75, 0.08), 0x2ec4ff, x + 2.4, y + 2.2, z - 1.4);
      part(p, new THREE.BoxGeometry(1.1, 0.14, 0.1), 0xffffff, x + 2.4, y + 2.32, z - 1.4);
      part(p, new THREE.BoxGeometry(0.7, 0.08, 0.1), 0xffd23e, x + 2.4, y + 2.12, z - 1.4);
      for (const s of [-1, 1]) part(p, new THREE.CylinderGeometry(0.09, 0.11, 0.7, 6), 0xffd23e, x + s * 2.5, y + 0.35, z + 1.5);
    }
    { // rental kiosk on the z = 0 sidewalk at x = 41
      const ky = this.groundY(41, -11.5);
      part(p, new THREE.BoxGeometry(2.4, 2.6, 1.6), 0xff8c1a, 41, ky + 1.3, -11.5);
      part(p, new THREE.BoxGeometry(2.8, 0.18, 2.0), 0x2b2f36, 41, ky + 2.7, -11.5);
      part(p, new THREE.BoxGeometry(2.2, 0.7, 0.1), 0x2ec4ff, 41, ky + 2.1, -10.68);
      part(p, new THREE.BoxGeometry(1.0, 0.45, 0.12), 0xffd23e, 41, ky + 1.45, -10.68);
    }
    const mesh = new THREE.Mesh(mergeGeometries(p, false)!,
      new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.8, metalness: 0.1 }));
    mesh.name = 'scootshare-docks'; mesh.castShadow = true; mesh.receiveShadow = true;
    this.group.add(mesh);
  }

  private buildScooters() {
    this.scooters = new THREE.InstancedMesh(scooterGeo(),
      new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.55, metalness: 0.25 }), TOTAL);
    this.scooters.name = 'scootshare-scooters'; this.scooters.castShadow = true; this.scooters.frustumCulled = false;
    for (let i = 0; i < TOTAL; i++) {
      if (i < DOCK_COUNT * PER_DOCK) {
        const d = this.docks[Math.floor(i / PER_DOCK)], slot = i % PER_DOCK;
        const lx = (slot % 3 - 1) * 1.15, lz = Math.floor(slot / 3) * 1.35 - 0.6;
        this.homeX[i] = d.x + lx * Math.cos(d.yaw) + lz * Math.sin(d.yaw);
        this.homeZ[i] = d.z - lx * Math.sin(d.yaw) + lz * Math.cos(d.yaw);
        this.homeYaw[i] = d.yaw + (slot % 3 - 1) * 0.12;
      } else {
        const a = i - DOCK_COUNT * PER_DOCK;
        const cx = DOCK_X[a % DOCK_X.length] + PITCH / 2, cz = DOCK_Z[a % DOCK_Z.length] + PITCH / 2;
        this.ai.push({ cx, cz, s: a * 37 % 232, speed: 3.2 + hash(a, 5) * 1.2, wait: 0, side: 0 });
        this.homeX[i] = cx; this.homeZ[i] = cz; this.homeYaw[i] = 0;
      }
      this.scooters.setColorAt(i, this.tmpCol.setHex(TINTS[i % TINTS.length]));
    }
    if (this.scooters.instanceColor) this.scooters.instanceColor.needsUpdate = true;
    this.group.add(this.scooters);
  }

  private buildGlows() {
    const pos = new Float32Array(DOCK_COUNT * 3);
    this.docks.forEach((d, i) => { pos[i * 3] = d.x + 2.4; pos[i * 3 + 1] = d.y + 2.35; pos[i * 3 + 2] = d.z - 1.4; });
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    this.glows = new THREE.Points(geo, new THREE.PointsMaterial({
      color: 0x59e8ff, size: 2.4, sizeAttenuation: true, transparent: true, opacity: 0,
      blending: THREE.AdditiveBlending, depthWrite: false }));
    this.glows.name = 'scootshare-glows'; this.glows.frustumCulled = false;
    this.group.add(this.glows);
  }

  private setHint(text: string) {
    if (text === this.lastHint) return;
    this.lastHint = text;
    this.hint.textContent = text;
    this.hint.style.opacity = text ? '1' : '0';
  }

  private rent(idx: number) {
    const g = this.game;
    if (g.player.cash < RENT_COST) { g.bus.emit('toast', { big: 'SCOOTSHARE', small: 'You need 5 dollars to rent' }); return; }
    g.bus.emit('cash', { amount: -RENT_COST, reason: 'ScootShare rental' });
    const free = this.docks[Math.floor(idx / PER_DOCK)];
    this.riding = true; this.rideIdx = idx; this.originDock = Math.floor(idx / PER_DOCK);
    this.yaw = this.homeYaw[idx]; this.speed = 0; this.dist = 0; this.left = RENT_TIME;
    this.wasRoad = this.onRoad(g.player.position.x, g.player.position.z);
    this.lastDock = this.originDock;
    g.player.frozen = true; g.player.mesh.visible = false;
    g.player.teleport(new THREE.Vector3(this.homeX[idx], this.groundY(this.homeX[idx], this.homeZ[idx]), this.homeZ[idx]));
    g.player.facing = this.yaw;
    g.bus.emit('toast', { big: 'SCOOTSHARE — RIDE!', small: 'W ride · A/D steer · hold E brake · return at any dock' });
    this.setHint(''); this.hud.style.opacity = '1';
  }

  private endRide(paid: boolean, reason: string) {
    const g = this.game;
    if (!this.riding) return;
    this.riding = false;
    g.player.frozen = false; g.player.velocity.set(0, 0, 0); g.player.mesh.visible = true;
    this.hud.style.opacity = '0';
    if (paid) {
      const pay = Math.round(Math.min(40, Math.max(20, 20 + this.dist * 0.04)));
      g.bus.emit('cash', { amount: pay, reason: 'ScootShare return' });
      g.bus.emit('toast', { big: 'SCOOTER RETURNED', small: `${pay} dollars for ${Math.round(this.dist)} m ridden` });
    } else if (reason === 'expired') {
      g.bus.emit('cash', { amount: -25, reason: 'ScootShare overdue' });
      g.bus.emit('crime', { kind: 'scooter-theft', heat: 100, position: g.player.position.clone() });
      g.bus.emit('toast', { big: 'OVERTIME!', small: '25 dollars overdue fee and the scooter was recovered' });
    } else {
      g.bus.emit('toast', { big: 'RIDE OVER', small: reason });
    }
    this.rideIdx = -1;
  }

  private fall() {
    const g = this.game;
    g.shake = Math.max(g.shake, 0.18);
    try { g.hurtPlayer(5, 'scooter fall'); } catch { /* hurt path is a nicety */ }
    const d = this.docks[this.originDock];
    g.player.teleport(new THREE.Vector3(d.x, this.groundY(d.x, d.z), d.z));
    g.player.facing = this.yaw;
    this.endRide(false, 'You fell — respawned at the dock, no pay');
  }

  private updateRide(dt: number) {
    const g = this.game, inp = g.input, p = g.player;
    if (g.dead || p.vehicle || p.health <= 0) { this.endRide(false, 'Ride interrupted'); return; }
    this.left -= dt;
    if (this.left <= 0) { this.endRide(false, 'expired'); return; }
    (this.game as any).interact?.line?.('Brake, and park at a dock', 1);
    if (inp.down('KeyE')) this.speed -= 14 * dt;
    if (inp.down('KeyW')) this.speed += 7 * dt;
    if (inp.down('KeyS')) this.speed -= 4 * dt;
    this.speed = Math.max(0, Math.min(MAX_SPEED, this.speed));
    const turn = (inp.down('KeyD') ? 1 : 0) - (inp.down('KeyA') ? 1 : 0);
    if (this.speed > 0.2) this.yaw += turn * 1.9 * dt * Math.min(1, this.speed / 4);
    const nx = p.position.x + Math.sin(this.yaw) * this.speed * dt;
    const nz = p.position.z + Math.cos(this.yaw) * this.speed * dt;
    if (nx > 1500 || nx < -1500 || nz > 1500 || nz < -1500) { this.endRide(false, 'Out of bounds'); return; }
    const nowRoad = this.onRoad(nx, nz);
    if (this.speed > FALL_SPEED && !this.wasRoad && nowRoad) { this.fall(); return; }
    this.wasRoad = nowRoad;
    if (this.speed > FALL_SPEED) {
      for (const v of g.vehicles) {
        if (Math.hypot(v.position.x - nx, v.position.z - nz) < 3.2) { this.fall(); return; }
      }
    }
    this.dist += this.speed * dt;
    p.teleport(new THREE.Vector3(nx, this.groundY(nx, nz), nz));
    p.facing = this.yaw;
    const dk = this.nearestDock(nx, nz);
    if (dk >= 0 && this.speed < 1.5) {
      this.lastDock = dk;
      if (inp.pressed('KeyE')) { this.endRide(true, ''); return; }
    }
    this.hudT -= dt;
    if (this.hudT <= 0) {
      this.hudT = 0.1;
      const txt = `SCOOTSHARE · ${Math.round(this.speed * 3.6)} km/h · ${Math.round(this.dist)} m · ${Math.floor(this.left / 60)}:${String(Math.floor(this.left % 60)).padStart(2, '0')}${this.speed < 1.5 && this.nearestDock(p.position.x, p.position.z) >= 0 ? ' · E RETURN' : ''}`;
      if (txt !== this.lastHud) { this.lastHud = txt; this.hud.textContent = txt; }
    }
  }

  private placeScooter(i: number, x: number, y: number, z: number, yaw: number, lean: number) {
    this.euler.set(0, yaw, lean);
    this.quat.setFromEuler(this.euler);
    this.pos.set(x, y, z);
    this.mat.compose(this.pos, this.quat, this.scl);
    this.scooters.setMatrixAt(i, this.mat);
  }
  private aiPose(a: Ai): [number, number, number] {
    const half = 29, side = 2 * half, per = side * 4;
    const s = ((a.s % per) + per) % per;
    if (s < side) return [a.cx - half + s, a.cz - half, Math.PI / 2];
    if (s < side * 2) return [a.cx + half, a.cz - half + (s - side), 0];
    if (s < side * 3) return [a.cx + half - (s - side * 2), a.cz + half, -Math.PI / 2];
    return [a.cx - half, a.cz + half - (s - side * 3), Math.PI];
  }

  update(dt: number) {
    if (dt <= 0) return;
    const g = this.game, p = g.player.position;
    const nearDock = this.nearestDock(p.x, p.z);
    const near = nearDock >= 0 && Math.hypot(this.docks[nearDock].x - p.x, this.docks[nearDock].z - p.z) < NEAR;
    this.visible = near || this.riding;
    this.group.visible = this.visible;
    if (!this.visible) { this.setHint(''); return; }
    const tod = g.gfx.timeOfDay;
    const night = tod < 6 || tod >= 19;
    (this.glows.material as THREE.PointsMaterial).opacity = night ? 0.85 : 0;
    if (this.riding) {
      this.updateRide(dt);
      if (this.riding) {
        this.placeScooter(this.rideIdx, p.x, this.groundY(p.x, p.z), p.z, this.yaw,
          ((g.input.down('KeyD') ? 1 : 0) - (g.input.down('KeyA') ? 1 : 0)) * -0.3);
      }
    } else if (!g.dead && !g.player.vehicle && g.player.health > 0) {
      const d = nearDock >= 0 ? Math.hypot(this.docks[nearDock].x - p.x, this.docks[nearDock].z - p.z) : 1e9;
      if (d < 4.5) {
        // through the arbiter: the dock at (11.5, 52.5) stands beside the first mission, and a raw E here rented a scooter instead
        const dock = this.docks[nearDock];
        (g as any).interact?.offer({ id: 'scootshare-rent', x: dock.x, y: 1, z: dock.z, r: 4.5, label: 'Rent a scooter - 5 dollars', act: () => {
          const base = nearDock * PER_DOCK;
          for (let s = 0; s < PER_DOCK; s++) if (base + s !== this.rideIdx) { this.rent(base + s); break; }
        } });
      }
      this.setHint('');
    } else this.setHint('');
    for (let i = 0; i < DOCK_COUNT * PER_DOCK; i++) {
      if (i === this.rideIdx) { this.mat.makeScale(0, 0, 0); this.scooters.setMatrixAt(i, this.mat); continue; }
      this.placeScooter(i, this.homeX[i], this.groundY(this.homeX[i], this.homeZ[i]), this.homeZ[i], this.homeYaw[i], 0);
    }
    for (let a = 0; a < this.ai.length; a++) {
      const ai = this.ai[a], i = DOCK_COUNT * PER_DOCK + a;
      if (ai.wait > 0) ai.wait -= dt;
      else {
        const before = Math.floor(ai.s / 58);
        ai.s += ai.speed * dt;
        if (Math.floor(ai.s / 58) !== before) ai.wait = 2;
      }
      const [ax, az, ay] = this.aiPose(ai);
      this.placeScooter(i, ax, this.groundY(ax, az), az, ay, 0);
    }
    this.scooters.instanceMatrix.needsUpdate = true;
  }
}

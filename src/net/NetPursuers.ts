/**
 * S463 [N19] — Shared Pursuits: your chase is everyone's show.
 * While the local player is wanted, the nearest pursuing cop cars (and the police
 * heli) are broadcast at 5 Hz as `{ t:'ev', kind:'cops', ... }`. Other clients
 * render them as cosmetic kinematic proxies — never in game.vehicles, never
 * fixedUpdate, never able to hurt anyone — interpolated over 200 ms and
 * removed 2 s after the owner's updates stop. Zero cost in net 'off' mode:
 * no meshes, no listeners, no timers until a session exists.
 * The sender picks the four nearest live units by squared distance to the
 * player (insertion-sorted into a preallocated scratch buffer, no per-send
 * allocation), rounds positions to 0.1 m and yaws to 0.01 rad, and carries
 * the first flying police heli when one is airborne. Receivers key proxies
 * by owner id + slot, so a slot that disappears from a packet keeps its
 * last pose until the 2 s staleness sweep collects it.
 */
import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import type { Game, System } from '../core/Game';
import { Vehicle } from '../entities/Vehicle';
import { VEH_KINDS } from './protocol';
import { buildHeli, animateHeli, type HeliModel } from '../entities/Aircraft';

const MAX_SEND = 4;
const POOL_MAX = 12;
const SEND_INTERVAL = 0.2;
const INTERP_MS = 200;
const STALE_MS = 2000;
const POLICE_PAINT = 0x2c3e50;

interface NetLike {
  mode?: string;
  localId?: number;
  on?: (t: string, fn: (m: any) => void) => void;
  sendJson?: (o: Record<string, unknown>) => void;
}

interface UnitLike { car?: { kind: string; siren?: boolean; position: THREE.Vector3; yaw: number; body?: { isValid(): boolean } } }

interface Proxy {
  key: string;
  v: Vehicle;
  px: number; py: number; pz: number; pyaw: number; // previous pose
  cx: number; cy: number; cz: number; cyaw: number; // current pose
  siren: boolean;
  recvAt: number;
  lastSeen: number;
  fresh: boolean;
  q: THREE.Quaternion;
}

const r1 = (v: number): number => Math.round(v * 10) / 10;
const r2 = (v: number): number => Math.round(v * 100) / 100;
const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

export class NetPursuers implements System {
  private readonly game: Game;
  private active = false;
  private sendTimer = 0;
  private lastSendAt = -1e9;
  private readonly proxies = new Map<string, Proxy>();
  private readonly dropKeys: string[] = [];
  private readonly sendCars: { car: UnitLike['car'] & object; d2: number }[] = [];
  private readonly tmpPos = { x: 0, y: 0, z: 0 };
  private readonly tmpRot = { x: 0, y: 0, z: 0, w: 1 };
  private readonly qt = new THREE.Quaternion();
  private heli: HeliModel | null = null;
  private heliVisible = false;
  private heliPx = 0; private heliPy = 0; private heliPz = 0; private heliPyaw = 0;
  private heliCx = 0; private heliCy = 0; private heliCz = 0; private heliCyaw = 0;
  private heliRecvAt = -1e9;
  private heliLastSeen = -1e9;

  constructor(game: Game) {
    (game as any).netPursuers = this;
    this.game = game;
    const net = (game as any).net as NetLike | undefined;
    if (!net || net.mode === 'off' || typeof net.on !== 'function') return;
    this.active = true;
    for (let i = 0; i < MAX_SEND; i++) this.sendCars.push({ car: {} as never, d2: 0 });
    net.on('ev', (m: any) => this.onEv(m));
  }

  private net(): NetLike | undefined { return (this.game as any).net as NetLike | undefined; }

  private onEv(m: any): void {
    if (!this.active || !m || m.kind !== 'cops') return;
    const net = this.net();
    if (net && typeof net.localId === 'number' && m.id === net.localId) return; // loopback echoes our own ev
    if (!Array.isArray(m.list) || m.list.length === 0) return;
    const owner = typeof m.id === 'number' ? m.id : 0;
    const now = performance.now();
    let n = 0;
    for (let i = 0; i < m.list.length && n < POOL_MAX; i++) {
      const e = m.list[i];
      if (!Array.isArray(e) || e.length < 6 || !isNum(e[1]) || !isNum(e[2]) || !isNum(e[3]) || !isNum(e[4])) continue;
      this.accept(owner, i, Math.max(0, Math.min(VEH_KINDS.length - 1, Math.round(isNum(e[0]) ? e[0] : VEH_KINDS.indexOf('police')))), e[1], e[2], e[3], e[4], e[5] === 1, now);
      n++;
    }
    if (Array.isArray(m.heli) && m.heli.length >= 4 && isNum(m.heli[0]) && isNum(m.heli[1]) && isNum(m.heli[2]) && isNum(m.heli[3])) {
      this.heliPx = this.heliCx; this.heliPy = this.heliCy; this.heliPz = this.heliCz; this.heliPyaw = this.heliCyaw;
      this.heliCx = m.heli[0]; this.heliCy = m.heli[1]; this.heliCz = m.heli[2]; this.heliCyaw = m.heli[3];
      this.heliRecvAt = now; this.heliLastSeen = now;
      if (!this.heli) {
        try {
          this.heli = buildHeli('police');
          this.heli.group.name = 'net-pursuer-heli';
          this.heli.group.visible = false;
          this.game.gfx.scene.add(this.heli.group);
        } catch { this.heli = null; }
      }
      this.heliVisible = !!this.heli;
    }
  }

  private accept(owner: number, slot: number, kindIdx: number, x: number, y: number, z: number, yaw: number, siren: boolean, now: number): void {
    const key = owner + ':' + slot;
    let p = this.proxies.get(key);
    if (!p) {
      if (this.proxies.size >= POOL_MAX) return;
      const kind = VEH_KINDS[kindIdx] ?? 'police';
      const v3 = new THREE.Vector3(x, y, z);
      try {
        const v = new Vehicle(this.game.world, this.game.gfx.scene, kind, v3, yaw, POLICE_PAINT);
        v.body.setBodyType(RAPIER.RigidBodyType.KinematicPositionBased, true);
        v.driver = 'remote';
        v.mesh.name = 'net-pursuer-car';
        v.mesh.userData.noCull = true;
        v.mesh.userData.netPursuer = key;
        p = { key, v, px: x, py: y, pz: z, pyaw: yaw, cx: x, cy: y, cz: z, cyaw: yaw, siren, recvAt: now, lastSeen: now, fresh: true, q: new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), yaw) };
        this.proxies.set(key, p);
      } catch { return; }
      return;
    }
    p.px = p.cx; p.py = p.cy; p.pz = p.cz; p.pyaw = p.cyaw;
    p.cx = x; p.cy = y; p.cz = z; p.cyaw = yaw; p.siren = siren;
    p.recvAt = now; p.lastSeen = now;
  }

  private removeProxy(p: Proxy): void {
    this.proxies.delete(p.key);
    try { p.v.dispose(this.game.gfx.scene); } catch { /* body already gone */ }
  }

  private drive(p: Proxy, dt: number): void {
    const v = p.v;
    if (!v.body.isValid()) return;
    const a = Math.min(1, Math.max(0, (performance.now() - p.recvAt) / INTERP_MS));
    let dy = p.cyaw - p.pyaw;
    while (dy > Math.PI) dy -= Math.PI * 2;
    while (dy < -Math.PI) dy += Math.PI * 2;
    const x = p.px + (p.cx - p.px) * a;
    const y = p.py + (p.cy - p.py) * a;
    const z = p.pz + (p.cz - p.pz) * a;
    const yaw = p.pyaw + dy * a;
    if (p.fresh) { p.q.setFromAxisAngle(new THREE.Vector3(0, 1, 0), yaw); p.fresh = false; }
    else {
      this.qt.setFromAxisAngle(new THREE.Vector3(0, 1, 0), yaw);
      p.q.slerp(this.qt, Math.min(1, dt * 14));
    }
    this.tmpPos.x = x; this.tmpPos.y = y; this.tmpPos.z = z;
    this.tmpRot.x = p.q.x; this.tmpRot.y = p.q.y; this.tmpRot.z = p.q.z; this.tmpRot.w = p.q.w;
    v.body.setNextKinematicTranslation(this.tmpPos);
    v.body.setNextKinematicRotation(this.tmpRot);
    v.siren = p.siren;
    v.syncMesh();
    v.mesh.position.set(x, y, z);
    v.mesh.quaternion.copy(p.q);
  }

  private send(): void {
    const net = this.net();
    if (!net || typeof net.sendJson !== 'function') return;
    const wanted = (this.game as any).wanted as { level?: number; units?: UnitLike[] } | undefined;
    const units = wanted?.units;
    if (!wanted || (wanted.level ?? 0) <= 0 || !units || units.length === 0) return;
    const pp = this.game.player?.position;
    if (!pp) return;
    // Nearest MAX_SEND units, no allocation: keep a tiny sorted scratch buffer.
    let n = 0;
    for (const u of units) {
      const car = u.car;
      if (!car || !car.body || !car.body.isValid()) continue;
      const dx = car.position.x - pp.x; const dz = car.position.z - pp.z;
      const d2 = dx * dx + dz * dz;
      if (n < MAX_SEND) {
        let j = n;
        while (j > 0 && this.sendCars[j - 1].d2 > d2) { this.sendCars[j] = this.sendCars[j - 1]; j--; }
        this.sendCars[j] = { car: car as never, d2 };
        n++;
      } else if (d2 < this.sendCars[MAX_SEND - 1].d2) {
        let j = MAX_SEND - 1;
        while (j > 0 && this.sendCars[j - 1].d2 > d2) { this.sendCars[j] = this.sendCars[j - 1]; j--; }
        this.sendCars[j] = { car: car as never, d2 };
      }
    }
    if (n === 0) return;
    const list: number[][] = [];
    for (let i = 0; i < n; i++) {
      const car = this.sendCars[i].car as unknown as { kind: string; siren?: boolean; position: THREE.Vector3; yaw: number };
      list.push([Math.max(0, VEH_KINDS.indexOf(car.kind)), r1(car.position.x), r1(car.position.y), r1(car.position.z), r2(car.yaw), car.siren ? 1 : 0]);
    }
    const msg: Record<string, unknown> = { t: 'ev', kind: 'cops', id: net.localId ?? 1, list };
    const helis = ((this.game as any).policeHeli?.helis ?? []) as { pos?: THREE.Vector3; yaw?: number; state?: string }[];
    for (const h of helis) {
      if (h.state === 'fly' && h.pos && isNum(h.yaw)) { msg.heli = [r1(h.pos.x), r1(h.pos.y), r1(h.pos.z), r2(h.yaw)]; break; }
    }
    net.sendJson(msg);
    this.lastSendAt = performance.now();
  }

  update(dt: number): void {
    if (!this.active) return;
    this.sendTimer -= dt;
    if (this.sendTimer <= 0) { this.sendTimer = SEND_INTERVAL; this.send(); }
    // Interpolated proxy cars; drop any owner silent for > 2 s.
    const now = performance.now();
    this.dropKeys.length = 0;
    for (const p of this.proxies.values()) {
      if (now - p.lastSeen > STALE_MS) this.dropKeys.push(p.key);
      else this.drive(p, dt);
    }
    for (const k of this.dropKeys) {
      const p = this.proxies.get(k);
      if (p) this.removeProxy(p);
    }
    // One pooled heli, interpolated the same way as the cars.
    if (this.heli) {
      if (now - this.heliLastSeen > STALE_MS) this.heliVisible = false;
      this.heli.group.visible = this.heliVisible;
      if (this.heliVisible) {
        const a = Math.min(1, Math.max(0, (now - this.heliRecvAt) / INTERP_MS));
        let dy = this.heliCyaw - this.heliPyaw;
        while (dy > Math.PI) dy -= Math.PI * 2;
        while (dy < -Math.PI) dy += Math.PI * 2;
        this.heli.group.position.set(
          this.heliPx + (this.heliCx - this.heliPx) * a,
          this.heliPy + (this.heliCy - this.heliPy) * a,
          this.heliPz + (this.heliCz - this.heliPz) * a,
        );
        this.heli.group.rotation.set(0, this.heliPyaw + dy * a, 0);
        try { animateHeli(this.heli, 1, this.game.time, dt); } catch { /* rotor anim is cosmetic */ }
      }
    }
  }

  debug(): { active: boolean; visible: boolean; sending: boolean; mirrored: number } {
    const mirrored = this.proxies.size + (this.heliVisible ? 1 : 0);
    return {
      active: this.active,
      visible: mirrored > 0,
      sending: this.active && performance.now() - this.lastSendAt < 1000,
      mirrored,
    };
  }
}

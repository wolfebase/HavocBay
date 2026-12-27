/**
 * S455 [N12] — Ride Together: passengers, bumps and honks.
 * Net-only: in `off` mode (the stream page) the constructor returns before any
 * DOM, mesh or bus work, so single-player costs nothing. Active in `loop`/`ws`.
 *
 * Passenger: on foot within 3.5 m of a remote driver, the Interact arbiter
 * offers "Ride with <name>". Accepting sends `{ t:'ev', kind:'ride', target,
 * seat }`; the driver's client shows a 10 s Y/N prompt (auto-accept for
 * friends / party when [N20] exposes one) and replies rideOk / rideNo.
 * Accepted passengers are frozen, hidden and teleported onto the driver's
 * seat every frame (systems run after Player.update, so the hide sticks to
 * the render); F alights 2.5 m to the side. A driver who accepted rides
 * shows their passengers as seated capsules in their own car.
 * Note: Net.ts owns the STATE send loop, so the PASSENGER flag / seat ride
 * in the seat position itself; RemotePlayers already sits a flagged
 * passenger, and this system renders the local driver's view regardless.
 *
 * Bumps: 20 Hz local-frame chassis test against remote drivers; a hit sends
 * `{ t:'bump', target, impulse }` (relative velocity x mass x 0.5). Incoming
 * bumps for the local car are clamped to 12 x spec.mass and shake the camera.
 * Passive players never bump either way.
 *
 * Honk: the local `horn` bus event while driving is forwarded as `ev honk`;
 * remote honks are re-emitted on the bus so AudioExtras plays them locally.
 */
import * as THREE from 'three';
import type { Game, System } from '../core/Game';
import { FLAG } from './protocol';
import type { SampleOut } from './Net';

interface NetLike {
  mode?: string;
  localId?: number;
  players?: Map<number, { id: number; name: string; passive: boolean }>;
  on?: (type: string, fn: (msg: any) => void) => void;
  sendJson?: (o: Record<string, unknown>) => void;
  serverNow?: () => number;
  sample?: (id: number, tMs: number, out: SampleOut) => boolean;
}

interface Passenger { id: number; seat: number; name: string; }
interface Invite { from: number; seat: number; name: string; until: number; }

const SEATS: Record<number, [number, number, number]> = {
  1: [-0.45, 0.55, 0.15],
  2: [0.45, 0.55, -0.75],
  3: [-0.45, 0.55, -0.75],
};
const PAINT = [0xff6fb5, 0x39e6ff, 0xffd166, 0x7CFC9A, 0xc792ff, 0xff9f43];

const num = (v: unknown, fallback = 0): number => {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
};

export class NetRides implements System {
  private readonly game: Game;
  private active = false;

  // Passenger state (this client is riding).
  private riding = false;
  private driverId = 0;
  private seat = 1;
  private lastSeen = 0;
  private hasSeat = false;
  private suppressHonk = false;
  private readonly seatQ = new THREE.Quaternion();
  private readonly seatPos = new THREE.Vector3();
  private readonly tmpV = new THREE.Vector3();
  private readonly tmpQ = new THREE.Quaternion();

  // Driver state (remote players accepted into the local car).
  private readonly passengers: Passenger[] = [];
  private seatMesh: THREE.InstancedMesh | null = null;
  private readonly m4 = new THREE.Matrix4();
  private readonly s3 = new THREE.Vector3(1, 1, 1);
  private readonly col = new THREE.Color();

  // Nearest-driver offer candidate (reused, one act closure for all frames).
  private offerId = 0;
  private offerSeat = 1;

  private invite: Invite | null = null;
  private promptEl: HTMLDivElement | null = null;

  private bumpTimer = 0;
  private readonly bumpCd: { id: number; until: number }[] = [];
  private readonly sample: SampleOut = { x: 0, y: 0, z: 0, yaw: 0, vx: 0, vy: 0, vz: 0, flags: 0, anim: 0, vehKind: 255, seat: 0, qx: 0, qy: 0, qz: 0, qw: 1 };

  private bumpsSent = 0;
  private bumpsApplied = 0;

  constructor(game: Game) {
    (game as any).rides = this;
    this.game = game;
    const net = this.net();
    if (!net || net.mode === 'off' || typeof net.on !== 'function' || typeof net.sendJson !== 'function') return;
    this.active = true;
    net.on('ev', (m: any) => this.onEv(m));
    net.on('bump', (m: any) => this.onBump(m));
    net.on('leave', (m: any) => this.onLeave(m));
    this.game.bus.on('horn', (e: any) => this.forwardHonk(e));
    // Driver view: one instanced capsule per accepted passenger (max 3 seats).
    const mesh = new THREE.InstancedMesh(
      new THREE.CapsuleGeometry(0.32, 0.85, 3, 8),
      new THREE.MeshStandardMaterial({ roughness: 0.7 }),
      3,
    );
    mesh.name = 'net-ride-passengers';
    mesh.frustumCulled = false;
    mesh.count = 0;
    this.game.gfx.scene.add(mesh);
    this.seatMesh = mesh;
  }

  private net(): NetLike | undefined {
    return (this.game as any).net as NetLike | undefined;
  }

  private send(o: Record<string, unknown>): void {
    const net = this.net();
    if (net && typeof net.sendJson === 'function') net.sendJson(o);
  }

  private isLocalPassive(): boolean {
    return !!(this.game as any).passive || !!(this.game as any).pvp?.passive || !!(this.game as any).player?.passive;
  }

  private nameOf(id: number, fallback = 'Someone'): string {
    const r = this.net()?.players?.get(id);
    return r && typeof r.name === 'string' && r.name ? r.name : fallback;
  }

  private freeSeat(driverId: number): number {
    for (const s of [1, 2, 3]) {
      if (!this.passengers.some((p) => p.id === driverId && p.seat === s)) return s;
    }
    return 0;
  }

  private seatWorld(sample: SampleOut, seat: number, out: THREE.Vector3): void {
    const o = SEATS[seat] ?? SEATS[1];
    this.tmpQ.set(sample.qx, sample.qy, sample.qz, sample.qw).normalize();
    out.set(o[0], o[1], o[2]).applyQuaternion(this.tmpQ);
    out.x += sample.x; out.y += sample.y; out.z += sample.z;
  }

  // ---- passenger (request / ride / alight) ----

  private requestRide(): void {
    if (!this.offerId || this.riding) return;
    const net = this.net();
    this.send({ t: 'ev', kind: 'ride', id: net?.localId ?? 1, target: this.offerId, seat: this.offerSeat });
    this.game.hud.toast('RIDE REQUESTED', this.nameOf(this.offerId) + ' — waiting for an answer…');
  }

  private startRiding(driverId: number, seat: number): void {
    const p = this.game.player;
    if (!p || p.vehicle) return;
    this.riding = true;
    this.driverId = driverId;
    this.seat = seat;
    this.hasSeat = false;
    this.lastSeen = performance.now() / 1000;
    p.frozen = true;
    p.velocity.set(0, 0, 0);
    this.game.hud.toast('RIDING WITH ' + this.nameOf(driverId).toUpperCase(), 'Press F to get out');
  }

  private alight(reason?: string): void {
    if (!this.riding) return;
    const p = this.game.player;
    this.riding = false;
    const driverId = this.driverId;
    this.driverId = 0;
    if (p) {
      p.frozen = false;
      p.velocity.set(0, 0, 0);
      if (this.hasSeat) {
        // Step 2.5 m to the car's right (local +X) from the last known seat pose.
        const side = this.tmpV.set(1, 0, 0).applyQuaternion(this.seatQ).multiplyScalar(2.5);
        const x = this.seatPos.x + side.x;
        const z = this.seatPos.z + side.z;
        try { p.body.setTranslation({ x, y: Math.max(this.seatPos.y, 0.3) + 0.89, z }, true); } catch { /* body gone */ }
        p.position.set(x, Math.max(this.seatPos.y, 0.3), z);
      }
      this.hasSeat = false;
      p.mesh.visible = true;
      p.mesh.position.copy(p.position);
    }
    if (reason) this.game.hud.toast(reason, this.nameOf(driverId) + ' — see you around');
  }

  private followDriver(): void {
    const net = this.net();
    const p = this.game.player;
    if (!net || !p) { this.alight('RIDE OVER'); return; }
    if (!net.sample || !net.serverNow || !net.sample(this.driverId, net.serverNow() - 100, this.sample)) {
      if (performance.now() / 1000 - this.lastSeen > 2) this.alight('RIDE OVER');
      return;
    }
    if ((this.sample.flags & FLAG.VEH) === 0) { this.alight('RIDE OVER'); return; }
    this.lastSeen = performance.now() / 1000;
    this.hasSeat = true;
    this.seatQ.set(this.sample.qx, this.sample.qy, this.sample.qz, this.sample.qw).normalize();
    this.seatWorld(this.sample, this.seat, this.seatPos);
    // Player.update already ran this frame, so these values reach the render.
    try { p.body.setTranslation({ x: this.seatPos.x, y: this.seatPos.y + 0.89, z: this.seatPos.z }, true); } catch { /* body gone */ }
    p.position.set(this.seatPos.x, this.seatPos.y, this.seatPos.z);
    p.velocity.set(0, 0, 0);
    p.facing = this.sample.yaw;
    p.mesh.visible = false;
    p.mesh.position.copy(p.position);
  }

  // ---- driver (invites / accepted passengers) ----

  private showPrompt(invite: Invite): void {
    if (!this.promptEl) {
      const el = document.createElement('div');
      el.id = 'hb-ride-prompt';
      el.style.cssText = 'position:fixed;left:50%;bottom:30%;transform:translateX(-50%);padding:10px 18px;border-radius:999px;' +
        'background:rgba(8,13,20,.78);border:1px solid rgba(255,209,102,.6);color:#fff;font:600 18px system-ui,sans-serif;' +
        'z-index:41;pointer-events:none;white-space:nowrap;';
      document.body.appendChild(el);
      this.promptEl = el;
    }
    this.promptEl.textContent = this.inviteText(invite);
    this.promptEl.style.display = 'block';
  }

  private inviteText(invite: Invite): string {
    const left = Math.max(0, Math.ceil(invite.until - performance.now() / 1000));
    return invite.name + ' wants a ride — Y accept / N decline (' + left + 's)';
  }

  private hidePrompt(): void {
    if (this.promptEl) this.promptEl.style.display = 'none';
  }

  private autoAccept(from: number): boolean {
    const social: any = (this.game as any).social;
    if (!social) return false;
    try {
      const has = (c: unknown): boolean => {
        if (!c) return false;
        if (c instanceof Set) return c.has(from);
        if (Array.isArray(c)) return c.includes(from);
        return false;
      };
      if (has(social.friends) || has(social.friendIds) || has(social.party) || has(social.members)) return true;
    } catch { /* no social system yet: always ask */ }
    return false;
  }

  private acceptInvite(invite: Invite): void {
    this.invite = null;
    this.hidePrompt();
    if (this.passengers.some((p) => p.id === invite.from)) return;
    const seat = this.passengers.some((p) => p.seat === invite.seat)
      ? ([1, 2, 3].find((s) => !this.passengers.some((p) => p.seat === s)) ?? invite.seat) : invite.seat;
    this.passengers.push({ id: invite.from, seat, name: invite.name });
    this.send({ t: 'ev', kind: 'rideOk', id: this.net()?.localId ?? 1, target: invite.from, seat });
    this.game.hud.toast(invite.name.toUpperCase() + ' RIDING', 'Seat ' + invite.seat + ' — drive safe');
  }

  private declineInvite(invite: Invite): void {
    this.invite = null;
    this.hidePrompt();
    this.send({ t: 'ev', kind: 'rideNo', id: this.net()?.localId ?? 1, target: invite.from });
  }

  private updatePassengers(dt: number): void {
    const mesh = this.seatMesh;
    const v = this.game.player?.vehicle;
    if (!mesh || !v || !this.passengers.length) {
      if (mesh && mesh.count !== 0) mesh.count = 0;
      return;
    }
    let n = 0;
    for (const pax of this.passengers) {
      if (n >= 3) break;
      const o = SEATS[pax.seat] ?? SEATS[1];
      this.tmpV.set(o[0], o[1], o[2]).applyQuaternion(v.quaternion);
      this.m4.compose(this.tmpV.add(v.position), v.quaternion, this.s3);
      mesh.setMatrixAt(n, this.m4);
      this.col.setHex(PAINT[((pax.id * 2654435761) >>> 0) % PAINT.length]);
      mesh.setColorAt(n, this.col);
      n++;
    }
    if (mesh.count !== n) mesh.count = n;
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    void dt;
  }

  // ---- bumps ----

  private checkBumps(): void {
    const net = this.net();
    const my = this.game.player?.vehicle;
    if (!net || !my || !net.players || this.isLocalPassive()) return;
    const now = performance.now() / 1000;
    for (let i = this.bumpCd.length - 1; i >= 0; i--) if (this.bumpCd[i].until <= now) this.bumpCd.splice(i, 1);
    const rel = this.tmpV;
    for (const r of net.players.values()) {
      if (!net.sample || !net.serverNow || !net.sample(r.id, net.serverNow() - 100, this.sample)) continue;
      if ((this.sample.flags & FLAG.VEH) === 0 || (this.sample.flags & FLAG.PASSENGER) !== 0 || r.passive) continue;
      // Local-frame chassis test: expand the remote car box by 0.6 m.
      rel.set(this.sample.x - my.position.x, 0, this.sample.z - my.position.z).applyQuaternion(this.tmpQ.copy(my.quaternion).invert());
      if (Math.abs(rel.x) > 1.9 || Math.abs(rel.z) > 2.8) continue;
      const rvx = this.sample.vx - my.body.linvel().x;
      const rvz = this.sample.vz - my.body.linvel().z;
      if (Math.hypot(rvx, rvz) <= 4) continue;
      if (this.bumpCd.some((c) => c.id === r.id && c.until > now)) continue;
      this.bumpCd.push({ id: r.id, until: now + 0.5 });
      this.send({ t: 'bump', target: r.id, impulse: [rvx * my.spec.mass * 0.5, 0, rvz * my.spec.mass * 0.5] });
      this.bumpsSent++;
      break; // one bump per 20 Hz tick, nearest hit first in practice
    }
  }

  private onBump(m: any): void {
    if (!this.active || !m || typeof m !== 'object') return;
    const net = this.net();
    if (typeof m.target === 'number' && net?.localId !== undefined && m.target !== net.localId) return;
    const v = this.game.player?.vehicle;
    if (!v || !Array.isArray(m.impulse) || m.impulse.length < 3) return;
    if (this.isLocalPassive()) return;
    const max = 12 * v.spec.mass;
    let ix = num(m.impulse[0]); let iy = num(m.impulse[1]); let iz = num(m.impulse[2]);
    const len = Math.hypot(ix, iy, iz);
    if (len <= 0) return;
    if (len > max) { const k = max / len; ix *= k; iy *= k; iz *= k; }
    try { v.body.applyImpulse({ x: ix, y: iy, z: iz }, true); } catch { return; }
    this.game.shake += 0.15;
    this.bumpsApplied++;
  }

  // ---- honk ----

  private forwardHonk(e: any): void {
    if (this.suppressHonk) { this.suppressHonk = false; return; } // remote honk re-emitted locally, never re-forward it
    if (!this.active || !this.game.player?.vehicle) return;
    const pos = e?.position;
    if (!pos) return;
    // the bus 'horn' event is also every AI car's horn: forward only one at our own car
    const vp = this.game.player.vehicle.position;
    if ((pos.x - vp.x) ** 2 + (pos.z - vp.z) ** 2 > 16) return;
    this.send({ t: 'ev', kind: 'honk', id: this.net()?.localId ?? 1, pos: [pos.x, pos.y, pos.z] });
  }

  private onEv(m: any): void {
    if (!this.active || !m || typeof m.kind !== 'string') return;
    const net = this.net();
    if (typeof m.id === 'number' && net?.localId !== undefined && m.id === net.localId) return; // loopback echo
    if (m.kind === 'ride') {
      if (typeof m.target === 'number' && m.target !== net?.localId) return;
      const seat = SEATS[num(m.seat, 1)] ? num(m.seat, 1) : 1;
      const invite: Invite = { from: num(m.id, -1), seat, name: this.nameOf(num(m.id, -1)), until: performance.now() / 1000 + 10 };
      if (invite.from < 0) return;
      if (this.autoAccept(invite.from)) { this.acceptInvite(invite); return; }
      this.invite = invite;
      this.showPrompt(invite);
    } else if (m.kind === 'rideOk') {
      if (typeof m.target === 'number' && m.target !== net?.localId) return;
      this.startRiding(num(m.id, 0), SEATS[num(m.seat, 1)] ? num(m.seat, 1) : 1);
    } else if (m.kind === 'rideNo') {
      if (typeof m.target === 'number' && m.target !== net?.localId) return;
      this.game.hud.toast('RIDE DECLINED', this.nameOf(num(m.id, 0)) + ' said no — find another driver');
    } else if (m.kind === 'honk') {
      const pos = Array.isArray(m.pos) && m.pos.length >= 3 ? m.pos : null;
      if (pos) { this.suppressHonk = true; this.game.bus.emit('horn', { position: new THREE.Vector3(num(pos[0]), num(pos[1]), num(pos[2])) }); }
    }
  }

  private onLeave(m: any): void {
    if (!this.active) return;
    const id = num(m?.id, -1);
    if (this.riding && id === this.driverId) this.alight('DRIVER GONE');
    for (let i = this.passengers.length - 1; i >= 0; i--) if (this.passengers[i].id === id) this.passengers.splice(i, 1);
    if (this.invite?.from === id) { this.invite = null; this.hidePrompt(); }
  }

  // ---- per-frame ----

  update(dt: number): void {
    if (!this.active) return;
    const p = this.game.player;
    if (!p) return;
    if (this.invite) {
      if (performance.now() / 1000 >= this.invite.until) {
        const invite = this.invite;
        this.invite = null;
        this.hidePrompt();
        this.send({ t: 'ev', kind: 'rideNo', id: this.net()?.localId ?? 1, target: invite.from });
      } else {
        if (this.promptEl) this.promptEl.textContent = this.inviteText(this.invite);
        if (this.game.input.pressed('KeyY')) this.acceptInvite(this.invite);
        else if (this.game.input.pressed('KeyN')) this.declineInvite(this.invite);
      }
    }
    if (this.riding) {
      if (this.game.input.pressed('KeyF')) this.alight('HOPPED OUT');
      else this.followDriver();
      return;
    }
    if (p.vehicle) {
      this.updatePassengers(dt);
      this.bumpTimer -= dt;
      if (this.bumpTimer <= 0) { this.bumpTimer = 0.05; this.checkBumps(); }
      return;
    }
    // On foot: offer a ride from the nearest remote driver within 3.5 m.
    if (this.passengers.length) this.updatePassengers(dt); // zeroes the seat capsules once the local car is gone
    const net = this.net();
    const interact: any = (this.game as any).interact;
    if (!net?.players || !interact || typeof interact.offer !== 'function' || this.isLocalPassive()) return;
    let bestId = 0; let bestSeat = 0; let bestD2 = 3.5 * 3.5;
    for (const r of net.players.values()) {
      if (r.passive || !net.sample || !net.serverNow || !net.sample(r.id, net.serverNow() - 100, this.sample)) continue;
      if ((this.sample.flags & FLAG.VEH) === 0 || (this.sample.flags & FLAG.PASSENGER) !== 0) continue;
      const dx = this.sample.x - p.position.x;
      const dz = this.sample.z - p.position.z;
      const d2 = dx * dx + dz * dz;
      if (d2 > bestD2) continue;
      const seat = this.freeSeat(r.id);
      if (!seat) continue;
      bestId = r.id; bestSeat = seat; bestD2 = d2;
    }
    if (bestId) {
      this.offerId = bestId;
      this.offerSeat = bestSeat;
      interact.offer({
        id: 'ride-' + bestId, x: this.sample.x, y: this.sample.y, z: this.sample.z, r: 3.5,
        label: 'Ride with ' + this.nameOf(bestId), priority: 5, act: () => this.requestRide(),
      });
    }
  }

  debug(): { active: boolean; visible: boolean; riding: boolean; passengers: number; bumpsSent: number; bumpsApplied: number } {
    return {
      active: this.active,
      visible: this.active && (this.riding || this.passengers.length > 0 || !!this.invite),
      riding: this.riding,
      passengers: this.passengers.length,
      bumpsSent: this.bumpsSent,
      bumpsApplied: this.bumpsApplied,
    };
  }
}

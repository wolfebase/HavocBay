/**
 * S432 [N11] — Remote Vehicles: see their cars, hear their sirens.
 * For every remote player whose sampled STATE says "driving" (VEH set, PASSENGER not set) this keeps a
 * kinematic proxy `Vehicle` (docs/MULTIPLAYER.md 5.3). Proxies are NOT in game.vehicles, so traffic AI,
 * car theft (nearestVehicle), Wanted and missions never see them; `driver = 'remote'`; never fixedUpdate.
 * Up to 12 full proxies within 150 m (nearest first); everyone else driving within 1,200 m is one
 * InstancedMesh box. Zero cost in net 'off' mode. No per-frame allocation.
 */
import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import type { Game, System } from '../core/Game';
import { Vehicle } from '../entities/Vehicle';
import { FLAG, VEH_KINDS } from './protocol';
import type { Remote, SampleOut } from './Net';

const FULL_MAX = 12;
const FULL_DIST = 150;
const DROP_DIST = 175; // hysteresis: an existing proxy stays until this far
const IMP_MAX = 48;
const IMP_DIST = 1200;
const PAINT = [0xc0392b, 0x2e86de, 0xf1c40f, 0x27ae60, 0x8e44ad, 0xecf0f1, 0x2c3e50, 0xe67e22, 0x16a085, 0xd35400, 0x7f8c8d, 0xff6fb5];

interface Proxy {
  id: number;
  kindIdx: number;
  v: Vehicle;
  seen: number; // frame stamp
  q: THREE.Quaternion; // displayed rotation (slerped toward the sample)
  fresh: boolean;
}

interface Cand {
  id: number; distSq: number; kindIdx: number; flags: number;
  x: number; y: number; z: number; yaw: number; vx: number; vz: number;
  qx: number; qy: number; qz: number; qw: number;
}

const paintFor = (id: number): number => PAINT[((id * 2654435761) >>> 0) % PAINT.length];

export class RemoteVehicles implements System {
  /** Full kinematic proxies (nearest first); the online quality governor lowers it under load. */
  maxFull = FULL_MAX;
  private readonly game: Game;
  private active = false;
  private readonly proxies = new Map<number, Proxy>();
  private readonly cands: Cand[] = [];
  private impostor: THREE.InstancedMesh | null = null;
  private impCount = 0;
  private frame = 0;
  private readonly sample: SampleOut = { x: 0, y: 0, z: 0, yaw: 0, vx: 0, vy: 0, vz: 0, flags: 0, anim: 0, vehKind: 255, seat: 0, qx: 0, qy: 0, qz: 0, qw: 1 };
  private readonly pos = { x: 0, y: 0, z: 0 };
  private readonly rot = { x: 0, y: 0, z: 0, w: 1 };
  private readonly qt = new THREE.Quaternion();
  private readonly m4 = new THREE.Matrix4();
  private readonly v3 = new THREE.Vector3();
  private readonly s3 = new THREE.Vector3(1, 1, 1);
  private readonly color = new THREE.Color();
  private readonly drop: number[] = [];

  constructor(game: Game) {
    (game as any).remoteVehicles = this;
    this.game = game;
    const net = (game as any).net as { mode?: string; on?: (t: string, fn: (m: any) => void) => void } | undefined;
    if (!net || net.mode === 'off') return;
    this.active = true;
    for (let i = 0; i < 64; i++) this.cands.push({ id: -1, distSq: 0, kindIdx: 0, flags: 0, x: 0, y: 0, z: 0, yaw: 0, vx: 0, vz: 0, qx: 0, qy: 0, qz: 0, qw: 1 });
    const mesh = new THREE.InstancedMesh(new THREE.BoxGeometry(1.9, 1.4, 4.4), new THREE.MeshStandardMaterial({ roughness: 0.55, metalness: 0.2 }), IMP_MAX);
    mesh.name = 'net-remote-vehicle-impostors';
    mesh.frustumCulled = false;
    mesh.count = 0;
    this.color.set(0xbbbbbb);
    for (let i = 0; i < IMP_MAX; i++) mesh.setColorAt(i, this.color);
    game.gfx.scene.add(mesh);
    this.impostor = mesh;
    net.on?.('leave', (m: any) => { if (typeof m?.id === 'number') this.remove(m.id); });
  }

  private remove(id: number): void {
    const p = this.proxies.get(id);
    if (!p) return;
    this.proxies.delete(id);
    try { p.v.dispose(this.game.gfx.scene); } catch { /* body already gone: never block removal */ }
  }

  private create(c: Cand): Proxy | null {
    const kind = VEH_KINDS[c.kindIdx] ?? 'sedan';
    this.v3.set(c.x, c.y, c.z);
    let v: Vehicle;
    try { v = new Vehicle(this.game.world, this.game.gfx.scene, kind, this.v3, c.yaw, paintFor(c.id)); } catch { return null; }
    v.body.setBodyType(RAPIER.RigidBodyType.KinematicPositionBased, true);
    v.driver = 'remote';
    v.mesh.name = 'net-remote-vehicle';
    v.mesh.userData.noCull = true;
    v.mesh.userData.netRemote = c.id;
    const p: Proxy = { id: c.id, kindIdx: c.kindIdx, v, seen: this.frame, q: new THREE.Quaternion(), fresh: true };
    this.proxies.set(c.id, p);
    return p;
  }

  update(dt: number): void {
    if (!this.active) return;
    this.frame++;
    const net = (this.game as any).net as { players?: Map<number, Remote>; sample: (id: number, t: number, o: SampleOut) => boolean; serverNow: () => number } | undefined;
    const players = net?.players;
    const pp = this.game.player?.position;
    const px = pp ? pp.x : 0, pz = pp ? pp.z : 0;
    let n = 0;
    if (net && players && players.size > 0) {
      const t = net.serverNow() - 100;
      for (const r of players.values()) {
        if (n >= this.cands.length) break;
        if (!net.sample(r.id, t, this.sample)) continue;
        const s = this.sample;
        if ((s.flags & FLAG.VEH) === 0 || (s.flags & FLAG.PASSENGER) !== 0 || s.vehKind >= VEH_KINDS.length) continue;
        const dx = s.x - px, dz = s.z - pz;
        const d2 = dx * dx + dz * dz;
        if (d2 > IMP_DIST * IMP_DIST) continue;
        const c = this.cands[n++];
        c.id = r.id; c.distSq = d2; c.kindIdx = s.vehKind; c.flags = s.flags;
        c.x = s.x; c.y = s.y; c.z = s.z; c.yaw = s.yaw; c.vx = s.vx; c.vz = s.vz;
        // The heading must agree with the sent yaw. If the sender wrote a quaternion with w < 0, the receiver's
        // recovered qw >= 0 mirrors the rotation; negating x/y/z restores it (q and -q are the same rotation).
        let qx = s.qx, qy = s.qy, qz = s.qz, qw = s.qw;
        if (this.yawOff(qx, qy, qz, qw, s.yaw)) {
          qx = -qx; qy = -qy; qz = -qz;
          // still wrong (e.g. a sender that only fills yaw): use a pure-yaw rotation
          if (this.yawOff(qx, qy, qz, qw, s.yaw)) { qx = 0; qy = Math.sin(s.yaw / 2); qz = 0; qw = Math.cos(s.yaw / 2); }
        }
        c.qx = qx; c.qy = qy; c.qz = qz; c.qw = qw;
      }
    }
    // nearest first
    for (let i = 1; i < n; i++) {
      const tmp = this.cands[i];
      let j = i - 1;
      while (j >= 0 && this.cands[j].distSq > tmp.distSq) { this.cands[j + 1] = this.cands[j]; j--; }
      this.cands[j + 1] = tmp;
    }
    const k = 1 - Math.exp(-dt * 14);
    let full = 0, imp = 0;
    const mesh = this.impostor;
    for (let i = 0; i < n; i++) {
      const c = this.cands[i];
      let p = this.proxies.get(c.id);
      const lim = p ? DROP_DIST : FULL_DIST;
      if (full < this.maxFull && c.distSq <= lim * lim) {
        if (p && p.kindIdx !== c.kindIdx) { this.remove(c.id); p = undefined; }
        if (!p) p = this.create(c) ?? undefined;
        if (p) {
          full++;
          p.seen = this.frame;
          this.drive(p, c, k);
          continue;
        }
      }
      if (mesh && imp < IMP_MAX) {
        this.color.set(paintFor(c.id));
        mesh.setColorAt(imp, this.color);
        this.qt.set(c.qx, c.qy, c.qz, c.qw);
        this.v3.set(c.x, c.y + 0.2, c.z);
        this.m4.compose(this.v3, this.qt, this.s3);
        mesh.setMatrixAt(imp, this.m4);
        imp++;
      }
    }
    // proxies whose player left the car, left range or left the game
    this.drop.length = 0;
    for (const p of this.proxies.values()) if (p.seen !== this.frame) this.drop.push(p.id);
    for (let i = 0; i < this.drop.length; i++) this.remove(this.drop[i]);
    if (mesh) {
      if (imp !== mesh.count || imp > 0) {
        mesh.count = imp;
        mesh.instanceMatrix.needsUpdate = true;
        if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
      }
    }
    this.impCount = imp;
  }

  /** True when the quaternion's forward heading disagrees with the sent yaw by more than ~35 degrees. */
  private yawOff(qx: number, qy: number, qz: number, qw: number, yaw: number): boolean {
    let d = Math.atan2(2 * (qx * qz + qw * qy), 1 - 2 * (qx * qx + qy * qy)) - yaw;
    while (d > Math.PI) d -= Math.PI * 2;
    while (d < -Math.PI) d += Math.PI * 2;
    return Math.abs(d) > 0.6;
  }

  private drive(p: Proxy, c: Cand, k: number): void {
    const v = p.v;
    if (!v.body.isValid()) return;
    this.qt.set(c.qx, c.qy, c.qz, c.qw).normalize();
    if (p.fresh) { p.q.copy(this.qt); p.fresh = false; }
    else p.q.slerp(this.qt, k);
    this.pos.x = c.x; this.pos.y = c.y; this.pos.z = c.z;
    this.rot.x = p.q.x; this.rot.y = p.q.y; this.rot.z = p.q.z; this.rot.w = p.q.w;
    v.body.setNextKinematicTranslation(this.pos);
    v.body.setNextKinematicRotation(this.rot);
    v.siren = (c.flags & FLAG.SIREN) !== 0;
    v.speed = c.vx * Math.sin(c.yaw) + c.vz * Math.cos(c.yaw);
    v.syncMesh();
    // The body only moves at the next physics step; draw the interpolated pose now so the car is smooth.
    v.mesh.position.set(c.x, c.y, c.z);
    v.mesh.quaternion.copy(p.q);
  }

  debug(): { active: boolean; visible: boolean; proxies: number; impostors: number } {
    return { active: this.active, visible: this.proxies.size > 0 || this.impCount > 0, proxies: this.proxies.size, impostors: this.impCount };
  }
}

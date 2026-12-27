/**
 * S474 [M6] — Shared Spawn: friends start at the same corner. Only in net 'ws' mode.
 * The Start Corner (core/Start.ts) is where single-player starts and the stream's opening shot: open sidewalk.
 * On the FIRST welcome of the page, each player takes slot `localId % 8` in rows of three across the sidewalk (checked
 * clear with a down-ray against the static world), all facing down the street with the camera of the
 * single-player opening shot, so two friends land side by side and see each other at once. "Next to <name>" (picked on the join screen) goes to that player's /api/who position first
 * and then 3 m beside their live position once a snapshot arrives. Reconnects never teleport. `/spawn` = toCorner().
 * Live updates: when UpdateCheck reloads the page it writes localStorage `hb.net.resume` { x, y, z, yaw, camYaw, at,
 * inCar }. If that is < 5 min old the first welcome puts the player back there ON FOOT (beside the car spot when they
 * were driving; clear-spot ray check), and a returning player's join card is skipped. The key is always deleted on read.
 * A later visit starts where the player left (LastPlace.ts) when that is a safe street spot, else at the corner.
 */
import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import type { Game, System } from '../core/Game';
import type { SampleOut } from './Net';
import { START, fromStart } from '../core/Start';
import { openGround, readLastPlace, saveLastPlace } from './LastPlace';

export const SPAWN_CENTRE = { x: START.x, z: START.z } as const;
const SAFE_R = 25;
const RESUME_KEY = 'hb.net.resume';
const RESUME_MAX_MS = 5 * 60_000;

type Resume = { x: number; y: number; z: number; yaw: number; camYaw?: number; at: number; inCar: boolean };

/** Read + delete hb.net.resume; the value only when fresh and sane. */
function takeResume(): Resume | null {
  let raw: string | null = null;
  try { raw = localStorage.getItem(RESUME_KEY); localStorage.removeItem(RESUME_KEY); } catch { return null; }
  if (!raw) return null;
  try {
    const r = JSON.parse(raw);
    const ok = (n: unknown, lim: number): boolean => typeof n === 'number' && Number.isFinite(n) && Math.abs(n) < lim;
    if (!r || !ok(r.x, 1e4) || !ok(r.z, 1e4) || !ok(r.y, 1e3) || !ok(r.at, 1e14)) return null;
    const age = Date.now() - r.at;
    if (age < 0 || age > RESUME_MAX_MS) return null;
    return { x: r.x, y: r.y, z: r.z, yaw: ok(r.yaw, 100) ? r.yaw : 0, camYaw: ok(r.camYaw, 100) ? r.camYaw : undefined, at: r.at, inCar: !!r.inCar };
  } catch { return null; }
}

/** Within the spawn safe zone ([N17] can treat it as no-PvP later). */
export function isSafe(x: number, z: number): boolean {
  const dx = x - SPAWN_CENTRE.x;
  const dz = z - SPAWN_CENTRE.z;
  return dx * dx + dz * dz <= SAFE_R * SAFE_R;
}

export class SharedSpawn implements System {
  private readonly game: Game;
  private readonly active: boolean = false;
  private spawned = false;
  private slot = -1;
  private mode = 'none';
  private nearName = '';
  private nearUntil = 0;
  private resume: Resume | null = null;
  private resumed: { x: number; y: number; z: number } | null = null;
  private resumeResult = 'none'; // none | used | blocked (every spot blocked -> normal spawn)
  private saveT = 5;
  private readonly sample: SampleOut = { x: 0, y: 0, z: 0, yaw: 0, vx: 0, vy: 0, vz: 0, flags: 0, anim: 0, vehKind: 255, seat: 0, qx: 0, qy: 0, qz: 0, qw: 1 };

  constructor(game: Game) {
    (game as any).sharedSpawn = this;
    this.game = game;
    const net = (game as any).net;
    if (!net || net.mode !== 'ws') return;
    this.active = true;
    this.resume = takeResume();
    if (this.resume) this.skipJoinCard();
    const leave = () => { if (this.spawned) saveLastPlace(game); };
    window.addEventListener('pagehide', leave);
    document.addEventListener('visibilitychange', () => { if (document.hidden) leave(); }); // a phone often gets no pagehide
    net.on('welcome', (m: any) => {
      if (!this.spawned) this.onFirstWelcome(Number(m?.id) || 1, m?.returning !== false, m?.lastPlace);
    });
  }

  /** Coming back from an update reload: a returning player (stored name + 18+ tick) goes straight in. Uses
   *  JoinScreen.autoJoin() when it exists, else presses the returning card's JOIN button (only when enabled). */
  private skipJoinCard(): void {
    const js = (this.game as any).joinScreen;
    if (!js?.pending) return;
    try {
      if (typeof js.autoJoin === 'function') { js.autoJoin(); return; }
      if (document.getElementById('hb-join-name')) return; // first-visit form: the player must fill it in
      const b = document.querySelector('#hb-join .hb-join-btn') as HTMLButtonElement | null;
      if (b && !b.disabled) b.click();
    } catch { /* the card stays: one tap */ }
  }

  /** Floor height a player can stand on at x,z (static world, ray down from `top`), or null when blocked (something
   *  above knee height over `ref`, or the ray starts inside geometry) / no floor at all above the ground plane. */
  private standY(x: number, z: number, top: number, ref: number): number | null {
    try {
      const ray = new RAPIER.Ray({ x, y: top, z }, { x: 0, y: -1, z: 0 });
      const hit = this.game.world.castRay(ray, top - ref + 1.5, true, RAPIER.QueryFilterFlags.EXCLUDE_SENSORS, undefined, undefined, undefined, (c) => {
        const b = c.parent();
        return !b || b.isFixed();
      });
      if (!hit) return ref < 1.5 ? 0 : null;
      if (hit.timeOfImpact <= 0.01) return null;
      const y = top - hit.timeOfImpact;
      return y > ref + 1.0 ? null : y;
    } catch { return ref < 1.5 ? 0 : null; }
  }

  /** Back where the player was before the update reload: on foot, beside (never inside) the car when driving. */
  private resumeAt(r: Resume, openOnly = false): boolean {
    const spots: [number, number][] = [];
    if (r.inCar) {
      // the car's right / left side, then behind / ahead, then a ring
      const fx = Math.sin(r.yaw), fz = Math.cos(r.yaw);
      for (const [s, f] of [[2.6, 0], [-2.6, 0], [0, -4], [0, 4], [3.5, -2.5], [-3.5, -2.5]]) spots.push([r.x - fz * s + fx * f, r.z + fx * s + fz * f]);
    } else spots.push([r.x, r.z]);
    for (let k = 0; k < 8; k++) { const a = (k * Math.PI) / 4; spots.push([r.x + Math.cos(a) * 3.5, r.z + Math.sin(a) * 3.5]); }
    const ref = Math.max(0, r.inCar ? r.y - 1.0 : r.y);
    const top = ref + 2.0;
    for (const [x, z] of spots) {
      if (openOnly && !openGround(this.game, x, ref, z)) continue;
      const fy = this.standY(x, z, top, ref);
      if (fy === null) continue;
      const y = Math.max(0.4, fy + 0.4);
      this.place(x, z, x + Math.sin(r.yaw), z + Math.cos(r.yaw), y);
      if (typeof r.camYaw === 'number') this.game.camYaw = r.camYaw;
      this.resumed = { x: +x.toFixed(2), y: +y.toFixed(2), z: +z.toFixed(2) };
      this.mode = 'resume';
      return true;
    }
    return false;
  }

  /** True when nothing static (walls, kerb blocks, props) stands above knee height at x,z. */
  private clear(x: number, z: number): boolean {
    try {
      const ray = new RAPIER.Ray({ x, y: 4, z }, { x: 0, y: -1, z: 0 });
      const hit = this.game.world.castRay(ray, 6, true, RAPIER.QueryFilterFlags.EXCLUDE_SENSORS, undefined, undefined, undefined, (c) => {
        const b = c.parent();
        return !b || b.isFixed();
      });
      if (!hit) return true;
      return 4 - hit.timeOfImpact <= 1.0;
    } catch { return true; }
  }

  private place(x: number, z: number, faceX: number, faceZ: number, y = 0.4): void {
    const g = this.game;
    const p = g.player;
    try { if (p.vehicle) { const v = p.vehicle; p.exit(); g.bus.emit('playerExitVehicle', { vehicle: v }); } } catch { /* stay */ }
    try { (g as any).net?.sendJson?.({ t: 'tp', reason: 'spawn', x, y, z }); } catch { /* offline */ } // declared teleport ([S6])
    p.teleport(new THREE.Vector3(x, y, z));
    p.position.set(x, y, z);
    const dx = faceX - x;
    const dz = faceZ - z;
    if (dx * dx + dz * dz > 0.01) {
      p.facing = Math.atan2(dx, dz);
      g.camYaw = Math.atan2(-dx, -dz);
    }
  }

  private ringSpot(start: number, cx: number, cz: number, r: number): { x: number; z: number; slot: number } {
    for (let k = 0; k < 8; k++) {
      const slot = (start + k) % 8;
      const a = (slot * Math.PI) / 4;
      const x = cx + Math.cos(a) * r;
      const z = cz + Math.sin(a) * r;
      if (this.clear(x, z)) return { x, z, slot };
    }
    return { x: cx + r, z: cz, slot: start % 8 };
  }

  private onFirstWelcome(localId: number, returning: boolean, saved: unknown): void {
    this.spawned = true;
    const r = this.resume;
    this.resume = null;
    if (r && returning) { if (this.resumeAt(r, true)) { this.resumeResult = 'used'; return; } this.resumeResult = 'blocked'; }
    const choice = (this.game as any).joinScreen?.spawnChoice as { mode: string; name?: string; x?: number; z?: number } | undefined;
    if (choice?.mode === 'near' && choice.name) {
      this.mode = 'near';
      this.nearName = choice.name;
      this.nearUntil = performance.now() + 4000;
      const s = this.ringSpot(localId % 8, Number(choice.x) || SPAWN_CENTRE.x, Number(choice.z) || SPAWN_CENTRE.z, 3);
      this.place(s.x, s.z, Number(choice.x) || SPAWN_CENTRE.x, Number(choice.z) || SPAWN_CENTRE.z);
      return;
    }
    const local = returning && choice?.mode === 'last' ? readLastPlace(this.game) : null;
    const remote = returning && choice?.mode === 'last' ? readLastPlace(this.game, saved ?? null) : null;
    const last = remote && (!local || remote.at > local.at) ? remote : local;
    if (last && this.resumeAt(last, true)) { this.mode = 'last'; return; }
    this.toCornerSlot(Math.max(0, localId - 1) % 8);
  }

  /** Slot s's own spot, or its own fallback one row back (7 m further back) when props block it. Every slot has a
   *  distinct fallback, so two players whose row spots are blocked never land on the same point. */
  private cornerSpot(s: number): { x: number; z: number } | null {
    const at = fromStart(-2.2 * Math.floor(s / 3), [0, 1.4, -1.4][s % 3]);
    if (this.clear(at.x, at.z)) return at;
    const back = fromStart(-2.2 * Math.floor(s / 3) - 7, [0, 1.4, -1.4][s % 3]);
    return this.clear(back.x, back.z) ? back : null;
  }

  private toCornerSlot(start: number): void {
    let slot = start % 8;
    let spot: { x: number; z: number } | null = null;
    for (let k = 0; k < 8 && !spot; k++) {
      const s = (start + k) % 8;
      spot = this.cornerSpot(s);
      if (spot) slot = s;
    }
    this.slot = slot;
    this.mode = 'corner';
    const x = spot?.x ?? SPAWN_CENTRE.x;
    const z = spot?.z ?? SPAWN_CENTRE.z;
    this.place(x, z, x + START.fx * 10, z + START.fz * 10); // looking down the street, camera behind
  }

  /** `/spawn`: back to the Start Corner (on foot, no wanted level). Returns a line for the chat panel. */
  toCorner(): string {
    if (!this.active) return 'only online';
    const g = this.game as any;
    if (g.player?.vehicle) return 'get out of the car first';
    if ((g.wanted?.level ?? 0) > 0) return 'lose the cops first';
    if (g.dead) return 'not while wasted';
    this.toCornerSlot(Math.max(0, (g.net?.localId ?? 1) - 1) % 8);
    return 'back at the Start Corner';
  }

  update(dt: number): void {
    if (this.active && this.spawned && (this.saveT -= dt) <= 0) { this.saveT = 5; saveLastPlace(this.game); }
    if (!this.active || this.mode !== 'near' || !this.nearName) return;
    const net = (this.game as any).net;
    if (performance.now() > this.nearUntil) { this.nearName = ''; return; }
    for (const r of net.players.values()) {
      if (r.name !== this.nearName) continue;
      if (!net.sample(r.id, net.serverNow() - 100, this.sample)) return;
      const s = this.ringSpot((net.localId ?? 0) % 8, this.sample.x, this.sample.z, 3);
      this.place(s.x, s.z, this.sample.x, this.sample.z);
      this.nearName = '';
      return;
    }
  }

  debug(): { active: boolean; visible: boolean; slot: number; spawned: boolean; mode: string; resumed: { x: number; y: number; z: number } | null; resume: string } {
    return { active: this.active, visible: false, slot: this.slot, spawned: this.spawned, mode: this.mode, resumed: this.resumed, resume: this.resumeResult };
  }
}

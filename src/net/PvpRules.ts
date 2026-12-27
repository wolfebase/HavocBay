/**
 * S457 [N17] — PvP Rules: passive by default, fair when it isn't.
 *
 * Zero cost in `off` mode (the stream page): no DOM, no bus or net
 * subscriptions until `game.net.mode` is `loop` or `ws`. `game.pvp` is
 * always assigned (NetRides already reads `game.pvp?.passive`), but the
 * rules only run when there are remotes to fight.
 *
 * Passive: ON at first join (saved preference wins afterwards). Turning
 * it OFF needs 15 s outside safe zones; turning it ON needs 30 s with no
 * PvP damage taken and `game.wanted.level === 0`. `/passive` (ChatUI) and
 * the on-screen PASSIVE chip both drive the same state via the shared
 * `online.social` / `passive` profile key. While in a venue safe zone
 * weapons are holstered to fists on entry and the chip shows SAFE ZONE.
 *
 * Hit claims: a local hit that ends within 1.5 m of a remote avatar's
 * sampled chest (100 ms in the past) sends `{ t: 'hit', ... }` — never
 * when either side is passive. `dmg` applies `hurtPlayer`; `hitOk`
 * flashes the hitmarker. A player kill respawns at the nearest hospital
 * point > 200 m from the killer and sends `{ t: 'tp', reason: 'respawn' }`.
 */
import * as THREE from 'three';
import type { Game, System } from '../core/Game';

const NS = 'online.social';
const OFF_SECONDS = 15;
const ON_SECONDS = 30;
const HIT_RANGE = 1.5;
const FLAG_PASSIVE = 128; // protocol.FLAG.PASSIVE

interface NetLike {
  mode?: string;
  online?: boolean;
  localId?: number;
  players?: Map<number, { id: number; name?: string; passive?: boolean }>;
  on?: (type: string, fn: (msg: any) => void) => void;
  sendJson?: (o: Record<string, unknown>) => void;
  serverNow?: () => number;
  sample?: (id: number, tMs: number, out: Record<string, unknown>) => boolean;
}

interface ProfileApi {
  get?: <T>(ns: string, key: string, def: T) => T;
  set?: (ns: string, key: string, value: unknown) => boolean;
  has?: (ns: string, key: string) => boolean;
  subscribe?: (ns: string, fn: (key: string, value: unknown) => void) => () => void;
}

/** Hospital / respawn corners (sidewalk offsets on the 82 m grid). */
const HOSPITALS: ReadonlyArray<readonly [number, number]> = [
  [-70, 94], [94, 94], [-70, -94], [94, -94], [205, -287], [-287, 205],
];

export class PvpRules implements System {
  /** Public: Net reads this for the STATE PASSIVE flag; NetRides reads it too. */
  passive = true;
  private readonly game: Game;
  private active = false;
  private safe = false;
  private wasSafe = false;
  private pending: 'on' | 'off' | null = null;
  private pendingLeft = 0;
  private claims = 0;
  private denied = 0;
  private seq = 0;
  private lastPvPDmgAt = -1e9; // seconds (performance clock)
  private lastKillerId = -1;
  private lastKillerAt = -1e9;
  private lastKillerPos: [number, number, number] | null = null;
  private pendingRespawn = false;
  private wasDead = false;
  private acc = 0;
  private chip: HTMLButtonElement | null = null;
  private chipText = '';
  /** victim id -> claim timestamps (seconds) for the local grief tracker. */
  private readonly grief = new Map<number, number[]>();

  constructor(game: Game) {
    (game as any).pvp = this;
    this.game = game;
    const net = this.net();
    if (!net || net.mode === 'off' || typeof net.on !== 'function' || typeof net.sendJson !== 'function') return;
    // PvP is opt-in for the whole page: without ?pvp nobody gets the chip (it sat on the left thumb-stick zone), no hit
    // claims, no dmg handling, and `passive` stays true, so Net sends the PASSIVE flag and the server rejects any hit.
    if (!new URLSearchParams(location.search).has('pvp')) return;
    this.active = true;
    this.loadPassive();
    this.buildChip();
    // ChatUI's /passive writes the same profile key; mirror it without
    // re-sending (ChatUI already sent the packet for its own toggle).
    const prof = this.profile();
    if (prof && typeof prof.subscribe === 'function') {
      prof.subscribe(NS, (key, value) => {
        if (key !== 'passive' || typeof value !== 'boolean' || value === this.passive) return;
        this.adoptPassive(value);
      });
    }
    net.on('dmg', (m: any) => this.onDmg(m));
    net.on('hitOk', (m: any) => this.onHitOk(m));
    net.on('passive', (m: any) => this.onRemotePassive(m));
    game.bus.on('shot', (e) => this.onShot(e));
    game.bus.on('playerDied', () => {
      if (performance.now() / 1000 - this.lastKillerAt < 5 && this.lastKillerId > 0) this.pendingRespawn = true;
    });
  }

  // ---- passive state -------------------------------------------------------

  private net(): NetLike | undefined { return (this.game as any).net as NetLike | undefined; }
  private profile(): ProfileApi | undefined { return (this.game as any).profile as ProfileApi | undefined; }

  private loadPassive(): void {
    const prof = this.profile();
    if (prof && typeof prof.has === 'function' && typeof prof.get === 'function' && prof.has(NS, 'passive')) {
      this.passive = prof.get<boolean>(NS, 'passive', true) === true;
    } else {
      this.passive = true; // ON at join
      this.persistPassive();
      this.sendPassive(true);
    }
    this.refreshChip();
  }

  private persistPassive(): void {
    try { this.profile()?.set?.(NS, 'passive', this.passive); } catch { /* profile optional */ }
  }

  private sendPassive(on: boolean): void {
    this.net()?.sendJson?.({ t: 'passive', on });
  }

  /** Adopt a passive change made elsewhere (ChatUI /passive). No resend. */
  private adoptPassive(value: boolean): void {
    if (this.pending !== null) return; // a countdown already owns the state
    this.passive = value;
    this.refreshChip();
  }

  /** Public toggle used by the PASSIVE chip (and any future menu button). */
  togglePassive(): void {
    if (!this.active) return;
    if (this.pending !== null) { this.pending = null; this.refreshChip(); return; } // tap again to cancel
    if (this.passive) {
      this.pending = 'off'; this.pendingLeft = OFF_SECONDS;
      this.game.hud?.toast?.('PASSIVE OFF IN 15s', 'stay outside safe zones');
    } else {
      this.pending = 'on'; this.pendingLeft = ON_SECONDS;
      this.game.hud?.toast?.('PASSIVE ON IN 30s', 'no PvP damage, no wanted stars');
    }
    this.refreshChip();
  }

  private finishPending(): void {
    if (this.pending === null) return;
    const target = this.pending === 'on';
    this.pending = null;
    if (target === this.passive) { this.refreshChip(); return; }
    this.passive = target;
    this.persistPassive();
    this.sendPassive(target);
    this.game.hud?.toast?.(target ? 'PASSIVE ON' : 'PASSIVE OFF', target ? 'you cannot be hit by players' : 'PvP is live');
    this.refreshChip();
  }

  private onRemotePassive(m: any): void {
    if (!m || typeof m.id !== 'number' || typeof m.on !== 'boolean') return;
    const r = this.net()?.players?.get(m.id);
    if (r) r.passive = m.on;
  }

  // ---- hit claims ----------------------------------------------------------

  private onShot(e: { from: THREE.Vector3; to: THREE.Vector3; weapon: string; byPlayer: boolean; hit: boolean }): void {
    if (!this.active || !e.byPlayer || !e.hit) return;
    const net = this.net();
    if (!net?.players || typeof net.sample !== 'function' || typeof net.serverNow !== 'function') return;
    if (this.passive) { this.denied++; return; }
    const out: Record<string, unknown> = { x: 0, y: 0, z: 0, yaw: 0, vx: 0, vy: 0, vz: 0, flags: 0, anim: 0, vehKind: 255, seat: 0, qx: 0, qy: 0, qz: 0, qw: 1 };
    const at = net.serverNow() - 100;
    for (const r of net.players.values()) {
      if (r.id === net.localId) continue;
      if (r.passive) continue;
      let ok = false;
      try { ok = net.sample(r.id, at, out); } catch { continue; }
      if (!ok) continue;
      if (((Number(out.flags) || 0) & FLAG_PASSIVE) !== 0) continue; // sampled passive flag
      const cx = Number(out.x) || 0, cy = (Number(out.y) || 0) + 1.1, cz = Number(out.z) || 0;
      const dx = e.to.x - cx, dy = e.to.y - cy, dz = e.to.z - cz;
      if (dx * dx + dy * dy + dz * dz > HIT_RANGE * HIT_RANGE) continue;
      this.seq = (this.seq + 1) & 0xffff;
      net.sendJson?.({
        t: 'hit', target: r.id, weapon: String(e.weapon || 'pistol').slice(0, 16), seq: this.seq,
        from: [e.from.x, e.from.y, e.from.z], to: [e.to.x, e.to.y, e.to.z],
      });
      this.claims++;
      this.trackGrief(r.id);
      return; // one claim per shot
    }
  }

  /** Local grief tracker (server bounty comes with [N18]): 5 claims on one victim in 10 min warns once. */
  private trackGrief(victim: number): void {
    const now = performance.now() / 1000;
    let stamps = this.grief.get(victim);
    if (!stamps) { stamps = []; this.grief.set(victim, stamps); }
    while (stamps.length && now - stamps[0] > 600) stamps.shift();
    stamps.push(now);
    if (stamps.length >= 5) {
      this.grief.delete(victim); // re-arm after the warning
      this.game.hud?.toast?.('GRIEFING WATCH', 'repeated hits on one player - a bounty may follow', 4);
    }
  }

  // ---- incoming damage / confirmations -------------------------------------

  private onDmg(m: any): void {
    if (!this.active || !m) return;
    const amount = Number(m.amount);
    if (!Number.isFinite(amount) || amount <= 0) return;
    this.lastPvPDmgAt = performance.now() / 1000;
    if (typeof m.from === 'number' && m.from > 0) {
      this.lastKillerId = m.from;
      this.lastKillerAt = this.lastPvPDmgAt;
      const net = this.net();
      if (net && typeof net.sample === 'function' && typeof net.serverNow === 'function') {
        const out: Record<string, unknown> = { x: 0, y: 0, z: 0 };
        try { if (net.sample(m.from, net.serverNow() - 100, out)) this.lastKillerPos = [Number(out.x) || 0, Number(out.y) || 0, Number(out.z) || 0]; } catch { /* keep last known */ }
      }
    }
    try { this.game.hurtPlayer(amount, typeof m.weapon === 'string' && m.weapon ? `shot by ${m.weapon}` : 'PvP damage'); } catch { /* player path is a nicety */ }
  }

  private onHitOk(m: any): void {
    if (!this.active) return;
    const hm = (this.game as any).hitmarker;
    if (!hm || typeof hm.flash !== 'function') return;
    const amount = Number(m?.amount);
    try { hm.flash(Number.isFinite(amount) && amount >= 99, false); } catch { /* hitmarker optional */ }
  }

  /** Teleport to the nearest hospital point > 200 m from the killer, once after respawn. */
  private doRespawnTeleport(): void {
    this.pendingRespawn = false;
    const p = this.game.player;
    if (!p || this.game.dead) return;
    let best: readonly [number, number] | null = null;
    let bestD2 = Infinity;
    for (const h of HOSPITALS) {
      if (this.lastKillerPos) {
        const dx = h[0] - this.lastKillerPos[0], dz = h[1] - this.lastKillerPos[2];
        if (dx * dx + dz * dz <= 200 * 200) continue; // too close to the killer
      }
      const dx = h[0] - p.position.x, dz = h[1] - p.position.z;
      if (dx * dx + dz * dz < bestD2) { bestD2 = dx * dx + dz * dz; best = h; }
    }
    if (!best) return;
    try { p.teleport(new THREE.Vector3(best[0], 0.25, best[1])); } catch { return; }
    this.net()?.sendJson?.({ t: 'tp', reason: 'respawn', x: best[0], y: 0.25, z: best[1] });
    this.game.hud?.toast?.('RESPAWNED FAR FROM THE KILLER', 'hospital drop, 200 m clear', 3);
  }

  // ---- chip ----------------------------------------------------------------

  private buildChip(): void {
    const host = document.getElementById('ui') ?? document.body;
    const chip = document.createElement('button');
    chip.type = 'button';
    chip.id = 'hb-pvp-chip';
    chip.style.cssText = 'position:fixed;left:16px;bottom:120px;z-index:36;pointer-events:auto;cursor:pointer;' +
      'padding:7px 12px;border:1px solid #35e0ff;border-radius:999px;background:rgba(4,20,28,.72);color:#c9f6ff;' +
      'font:700 12px/1 system-ui,sans-serif;letter-spacing:1px;box-shadow:0 0 12px rgba(53,224,255,.25);';
    chip.addEventListener('click', () => this.togglePassive());
    host.appendChild(chip);
    this.chip = chip;
    this.refreshChip();
  }

  private refreshChip(): void {
    if (!this.chip) return;
    let text: string;
    if (this.pending === 'off') text = `PVP IN ${Math.ceil(this.pendingLeft)}s`;
    else if (this.pending === 'on') text = `PASSIVE IN ${Math.ceil(this.pendingLeft)}s`;
    else if (this.safe) text = 'SAFE ZONE';
    else text = this.passive ? 'PASSIVE' : 'PVP LIVE';
    if (text === this.chipText) return;
    this.chipText = text;
    this.chip.textContent = text;
    this.chip.style.borderColor = this.passive && this.pending === null ? '#35e0ff' : '#ffb340';
    this.chip.style.color = this.passive && this.pending === null ? '#c9f6ff' : '#ffe9c9';
  }

  // ---- per-frame -----------------------------------------------------------

  update(dt: number): void {
    if (!this.active) return;
    const p = this.game.player;
    if (!p) return;
    // Respawn transition: Lifecycle flips game.dead once the timer expires.
    if (this.wasDead && !this.game.dead && this.pendingRespawn) this.doRespawnTeleport();
    this.wasDead = !!this.game.dead;

    this.acc -= dt;
    if (this.acc > 0) return;
    this.acc = 0.25;

    const venues = (this.game as any).venues as { isSafeZone?: (x: number, y: number, z: number) => boolean } | undefined;
    this.safe = typeof venues?.isSafeZone === 'function' ? venues.isSafeZone(p.position.x, p.position.y, p.position.z) : false;
    if (this.safe && !this.wasSafe) {
      // Holster on entering a venue (edge only, so the player can re-arm inside).
      const w = (this.game as any).weapons as { current?: number } | undefined;
      if (w && typeof w.current === 'number' && w.current !== 0) w.current = 0;
    }
    this.wasSafe = this.safe;

    if (this.pending === 'off') {
      if (this.safe) { this.pendingLeft = OFF_SECONDS; } // must stay out of safe zones
      else {
        this.pendingLeft -= 0.25;
        if (this.pendingLeft <= 0) this.finishPending();
      }
    } else if (this.pending === 'on') {
      const wanted = (this.game as any).wanted as { level?: number } | undefined;
      const quiet = performance.now() / 1000 - this.lastPvPDmgAt >= 30;
      if ((wanted?.level ?? 0) > 0 || !quiet) this.pendingLeft = ON_SECONDS; // reset, do not count down
      else {
        this.pendingLeft -= 0.25;
        if (this.pendingLeft <= 0) this.finishPending();
      }
    }
    this.refreshChip();
  }

  debug(): { active: boolean; visible: boolean; passive: boolean; safe: boolean; claims: number; denied: number } {
    return {
      active: this.active,
      visible: this.active && !!this.chip && this.chip.isConnected,
      passive: this.passive,
      safe: this.safe,
      claims: this.claims,
      denied: this.denied,
    };
  }
}

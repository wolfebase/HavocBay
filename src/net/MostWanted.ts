/**
 * S462 [N18] — Most Wanted. Put a price on four-star heads.
 *
 * When a player's wanted level reaches 4+, a bounty opens on them:
 * PAY.big * (level - 3) dollars, alive for 10 minutes or until their
 * stars drop to 0. A validated kill (the last `shot` ev from a
 * non-passive player, followed by a `died` ev within 2 s) claims it
 * through the wallet with reason `bounty:<id>`. Killing the same
 * player 3 times in 10 minutes instead puts a PAY.heist grief
 * bounty on the killer. Surviving your own bounty pays half.
 *
 * Net-only when online (mode !== 'off'); in 'off' mode the system
 * still tracks a local bounty so the stream shows the banner, but
 * no messages are sent. Zero DOM churn: the panel, banner and
 * countdown chip only re-render when their text changes. Blips go
 * through game.frameBlips (minimap), one per bounty target in
 * range, updated at 4 Hz.
 */
import type { Game, System } from '../core/Game';
import type { Net, SampleOut } from './Net';
import { PAY } from '../systems/Bank';

const BOUNTY_MS = 10 * 60 * 1000;
const GRIEF_WINDOW_MS = 10 * 60 * 1000;
const BLIP_RANGE = 1200;
const CLAIM_WINDOW_S = 2;

interface Bounty {
  id: number;        // target player id (localId for the local bounty)
  name: string;
  amount: number;
  level: number;
  expiresAt: number; // performance.now() based
  local: boolean;    // target is the local player
  grief: boolean;
}

interface KillRecord { killer: number; victim: number; at: number }

export class MostWanted implements System {
  private readonly game: Game;
  private readonly bounties = new Map<number, Bounty>(); // by target id
  private readonly kills: KillRecord[] = [];
  private readonly lastShot = new Map<number, number>(); // victim id -> performance.now() of last shot on them
  private readonly lastShooter = new Map<number, number>(); // victim id -> shooter id
  private readonly sample: SampleOut = { x: 0, y: 0, z: 0, yaw: 0, vx: 0, vy: 0, vz: 0, flags: 0, anim: 0, vehKind: 255, seat: 0, qx: 0, qy: 0, qz: 0, qw: 1 };
  private prevLevel = 0;
  private mine: Bounty | null = null;
  private blipTimer = 0;
  private uiTimer = 0;
  private bannerKey = '';
  private bannerUntil = 0;
  private chipKey = '';
  private panelKey = '';
  private bannerEl: HTMLDivElement | null = null;
  private chipEl: HTMLDivElement | null = null;
  private panelEl: HTMLDivElement | null = null;

  constructor(game: Game) {
    (game as any).mostWanted = this;
    this.game = game;
    this.prevLevel = game.wanted?.level ?? 0;
    game.bus.on('wantedChanged', (e) => this.onWanted(e.level));
    const net = this.net();
    if (net && net.mode !== 'off') {
      net.on('ev', (m: any) => this.onEv(m));
      net.on('bounties', (m: any) => this.onBounties(m));
    }
  }

  private net(): Net | null { return (this.game as any).net as Net | null; }

  private onWanted(level: number): void {
    const rising = level > this.prevLevel;
    this.prevLevel = level;
    if (level >= 4 && rising) {
      const amount = PAY.big * (level - 3);
      this.setLocalBounty(amount, level, false);
      const net = this.net();
      if (net && net.mode !== 'off') {
        net.sendJson({ t: 'ev', kind: 'wanted', id: net.localId, level, name: this.localName() });
      }
    }
    if (level <= 0) this.clearLocalBounty();
  }

  private localName(): string {
    const net = this.net();
    return (net as any)?.name ?? 'You';
  }

  private setLocalBounty(amount: number, level: number, grief: boolean): void {
    const id = this.net()?.localId ?? 1;
    const b: Bounty = { id, name: this.localName(), amount, level, expiresAt: performance.now() + BOUNTY_MS, local: true, grief };
    this.bounties.set(id, b);
    this.mine = b;
    this.game.bus.emit('toast', { big: `YOU HAVE A BOUNTY - ${amount} DOLLARS`, small: 'Survive 10:00 for half the bounty' });
    this.broadcast();
  }

  private clearLocalBounty(): void {
    const id = this.net()?.localId ?? 1;
    this.bounties.delete(id);
    this.mine = null;
    this.broadcast();
  }

  private onEv(m: any): void {
    if (!m || typeof m !== 'object') return;
    if (m.kind === 'wanted' && typeof m.id === 'number' && typeof m.level === 'number' && m.level >= 4) {
      this.addRemoteBounty(m.id, typeof m.name === 'string' ? m.name : `player ${m.id}`, PAY.big * (m.level - 3), m.level, false);
    } else if (m.kind === 'shot' && typeof m.id === 'number' && m.to) {
      // NetCombat forwards shots as {id, from, to}; the victim is nearest
      // remote to `to`. Record shooter + time for claim validation.
      const victim = this.nearestTo(m.to, 6);
      if (victim !== null) { this.lastShooter.set(victim, m.id); this.lastShot.set(victim, performance.now()); }
    } else if (m.kind === 'died' && typeof m.id === 'number') {
      this.onRemoteDied(m.id);
    } else if (m.kind === 'bountyClaim' && typeof m.target === 'number') {
      this.bounties.delete(m.target);
      if (this.mine?.id === m.target) this.mine = null;
      this.broadcast();
    } else if (m.kind === 'grief' && typeof m.id === 'number' && typeof m.amount === 'number') {
      this.addRemoteBounty(m.id, typeof m.name === 'string' ? m.name : `player ${m.id}`, m.amount, 5, true);
    }
  }

  private nearestTo(to: unknown, maxDist: number): number | null {
    const net = this.net(); if (!net) return null;
    const p = to as { x?: number; y?: number; z?: number } | number[];
    const tx = Array.isArray(p) ? p[0] : p.x, tz = Array.isArray(p) ? p[2] : p.z;
    if (typeof tx !== 'number' || typeof tz !== 'number') return null;
    let best: number | null = null, bd = maxDist * maxDist;
    for (const r of net.players.values()) {
      if (!net.sample(r.id, net.serverNow() - 100, this.sample)) continue;
      const d = (this.sample.x - tx) ** 2 + (this.sample.z - tz) ** 2;
      if (d < bd) { bd = d; best = r.id; }
    }
    return best;
  }

  private onRemoteDied(victimId: number): void {
    const shotAt = this.lastShot.get(victimId);
    const shooter = this.lastShooter.get(victimId);
    this.lastShot.delete(victimId); this.lastShooter.delete(victimId);
    if (shotAt === undefined || shooter === undefined) return;
    if (performance.now() - shotAt > CLAIM_WINDOW_S * 1000) return;
    if (shooter === victimId) return;
    const net = this.net();
    if (net) {
      const killer = net.players.get(shooter);
      if (killer?.passive) return;
    }
    const now = performance.now();
    this.kills.push({ killer: shooter, victim: victimId, at: now });
    while (this.kills.length && now - this.kills[0].at > GRIEF_WINDOW_MS) this.kills.shift();
    const bounty = this.bounties.get(victimId);
    if (bounty && !bounty.local) {
      // Local player claims it only if they were the shooter.
      if (net && shooter === net.localId) {
        this.game.bus.emit('cash', { amount: bounty.amount, reason: `bounty:${victimId}` });
        this.game.bus.emit('toast', { big: `BOUNTY CLAIMED +${bounty.amount}`, small: `${bounty.name} is down` });
        net.sendJson({ t: 'ev', kind: 'bountyClaim', target: victimId, by: shooter });
      }
      this.bounties.delete(victimId);
      this.broadcast();
    }
    // Grief: 3 kills of the same victim by the same killer in 10 min.
    const recent = this.kills.filter((k) => k.killer === shooter && k.victim === victimId);
    if (recent.length >= 3) {
      const killerName = net?.players.get(shooter)?.name ?? `player ${shooter}`;
      this.addRemoteBounty(shooter, killerName, PAY.heist, 5, true);
      if (net) net.sendJson({ t: 'ev', kind: 'grief', id: shooter, name: killerName, amount: PAY.heist });
    }
  }

  private onBounties(m: any): void {
    const list: any[] = Array.isArray(m?.list) ? m.list : [];
    this.bounties.clear();
    for (const b of list) {
      if (typeof b?.id !== 'number' || typeof b?.amount !== 'number') continue;
      this.bounties.set(b.id, { id: b.id, name: String(b.name ?? `player ${b.id}`), amount: b.amount, level: b.level ?? 4, expiresAt: performance.now() + (b.ttlMs ?? BOUNTY_MS), local: false, grief: !!b.grief });
    }
    this.mine = this.bounties.get(this.net()?.localId ?? -1) ?? null;
    this.broadcast();
  }

  private addRemoteBounty(id: number, name: string, amount: number, level: number, grief: boolean): void {
    const net = this.net();
    if (net && id === net.localId) return;
    this.bounties.set(id, { id, name, amount, level, expiresAt: performance.now() + BOUNTY_MS, local: false, grief });
    // Banner only when near the target (sample within 1200 m).
    if (net && net.sample(id, net.serverNow() - 100, this.sample)) {
      const p = this.game.player.position;
      const d = Math.hypot(this.sample.x - p.x, this.sample.z - p.z);
      if (d < BLIP_RANGE) this.flashBanner(`**** ${name} - ${amount} DOLLARS - ${Math.round(d)} m`);
    }
    this.broadcast();
  }

  private broadcast(): void {
    const net = this.net();
    if (!net || net.mode === 'off') return;
    net.sendJson({ t: 'bounties', list: [...this.bounties.values()].map((b) => ({ id: b.id, name: b.name, amount: b.amount, level: b.level, grief: b.grief, ttlMs: Math.max(0, b.expiresAt - performance.now()) })) });
  }

  private flashBanner(text: string): void {
    if (!this.bannerEl) {
      this.bannerEl = document.createElement('div');
      this.bannerEl.style.cssText = 'position:fixed;top:64px;left:50%;transform:translateX(-50%);z-index:60;pointer-events:none;background:rgba(20,0,0,.78);color:#ff6b6b;border:1px solid #ff4444;border-radius:6px;padding:8px 16px;font:700 15px system-ui;text-align:center;white-space:nowrap';
      document.body.appendChild(this.bannerEl);
    }
    this.bannerEl.textContent = text;
    this.bannerEl.style.display = '';
    this.bannerKey = text;
    this.bannerUntil = performance.now() + 4000;
  }

  private hideBanner(): void { if (this.bannerEl) this.bannerEl.style.display = 'none'; }

  update(dt: number): void {
    const now = performance.now();
    if (this.bannerEl && now > this.bannerUntil) this.hideBanner();
    // Expire bounties.
    let changed = false;
    for (const [id, b] of this.bounties) {
      if (now >= b.expiresAt) {
        if (b.local) {
          const pay = Math.floor(b.amount / 2);
          this.mine = null;
          this.game.bus.emit('cash', { amount: pay, reason: 'bounty:survived' });
          this.game.bus.emit('toast', { big: `BOUNTY SURVIVED +${pay}`, small: 'Half the bounty is yours' });
        }
        this.bounties.delete(id); changed = true;
      }
    }
    if (changed) this.broadcast();

    // Blips at 4 Hz.
    this.blipTimer -= dt;
    if (this.blipTimer <= 0) {
      this.blipTimer = 0.25;
      const net = this.net();
      if (net && net.mode !== 'off') {
        const p = this.game.player.position;
        for (const b of this.bounties.values()) {
          if (b.local) continue;
          if (!net.sample(b.id, net.serverNow() - 100, this.sample)) continue;
          if (Math.hypot(this.sample.x - p.x, this.sample.z - p.z) < BLIP_RANGE) {
            this.game.frameBlips.push({ x: this.sample.x, z: this.sample.z, color: '#ff2233', size: 1.4 });
          }
        }
      }
    }

    // DOM at 4 Hz, only when text changes.
    this.uiTimer -= dt;
    if (this.uiTimer > 0) return;
    this.uiTimer = 0.25;
    const m = this.mine;
    if (m) {
      const remain = Math.max(0, Math.ceil((m.expiresAt - now) / 1000));
      const mm = Math.floor(remain / 60), ss = String(remain % 60).padStart(2, '0');
      const key = `YOU HAVE A BOUNTY - SURVIVE ${mm}:${ss}`;
      if (key !== this.chipKey) {
        this.chipKey = key;
        if (!this.chipEl) {
          this.chipEl = document.createElement('div');
          this.chipEl.style.cssText = 'position:fixed;top:104px;left:50%;transform:translateX(-50%);z-index:60;pointer-events:none;background:rgba(20,0,0,.78);color:#ffb3b3;border:1px solid #ff4444;border-radius:6px;padding:6px 14px;font:700 14px system-ui;white-space:nowrap';
          document.body.appendChild(this.chipEl);
        }
        this.chipEl.textContent = key;
        this.chipEl.style.display = '';
      }
    } else if (this.chipEl) this.chipEl.style.display = 'none';

    // Hold Tab panel listing bounties (mirrors PlayerMenu's hold).
    const showPanel = this.game.input.down('Tab') && this.bounties.size > 0;
    if (showPanel) {
      const rows = [...this.bounties.values()].sort((a, b) => b.amount - a.amount)
        .map((b) => `${'★'.repeat(Math.min(5, b.level))} ${b.name} - ${b.amount} dollars${b.grief ? ' (grief)' : ''}`).join('\n');
      const key = `MOST WANTED\n${rows}`;
      if (key !== this.panelKey) {
        this.panelKey = key;
        if (!this.panelEl) {
          this.panelEl = document.createElement('div');
          this.panelEl.style.cssText = 'position:fixed;top:56px;right:16px;z-index:60;pointer-events:none;background:rgba(10,10,14,.82);color:#ffd9d9;border:1px solid #ff4444;border-radius:6px;padding:10px 14px;font:700 13px/1.6 system-ui;white-space:pre;text-align:left';
          document.body.appendChild(this.panelEl);
        }
        this.panelEl.textContent = key;
        this.panelEl.style.display = '';
      }
    } else if (this.panelEl) this.panelEl.style.display = 'none';
  }

  debug(): { active: boolean; visible: boolean; bounties: number; mine: number } {
    return { active: true, visible: this.bounties.size > 0 || !!this.mine, bounties: this.bounties.size, mine: this.mine ? this.mine.amount : 0 };
  }
}


import * as THREE from 'three';
import type { Game, System } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';

/** S493 [N30] — loopback echo bots race alongside you in StreetRace.
 *  Loopback-only: every entry point returns immediately unless
 *  `game.net?.mode === 'loop'`, so single-player and the stream (no
 *  `&net=loop`) pay zero and real online play is untouched. No server
 *  messages, no PvP damage: bots are plain AI vehicles driven by the
 *  existing Driver path through `game.traffic.adopt`, checkpointing on
 *  the same route points StreetRace uses. When you finish ahead of a
 *  bot, you get $50 per bot beaten on top of the normal prize. */

interface Pt { x: number; z: number }

interface RivalBot {
  v: Vehicle;
  name: string;
  kind: string;
  color: number;
  cruise: number;
  next: number;
  done: boolean;
  alive: boolean;
  bubbleUntil: number;
  bubbleEl: HTMLDivElement | null;
  tauntIdx: number;
}

const BOTS: { name: string; kind: string; color: number; cruise: number; back: number; side: number }[] = [
  { name: 'NeonMoth', kind: 'sports', color: 0xff2e88, cruise: 21.5, back: 16, side: 3.5 },
  { name: 'Captain_Rust', kind: 'muscle', color: 0x22d3ee, cruise: 20.5, back: 23, side: -3.5 },
  { name: 'SaltyGiulia', kind: 'sedan-sports', color: 0xffc62e, cruise: 19.5, back: 30, side: 3.5 },
];

const TAUNTS_START = [
  'loopback rivals: lights out, hold my coffee!',
  'echo bots on the grid — may the fastest ping win',
  'NeonMoth says: I have never lost a loopback.',
  'Captain_Rust: I just patched my steering. Bring it.',
  'SaltyGiulia: the bay is my home turf, friend.',
];
const TAUNTS_CP = [
  'checkpoint! my rubber-band is showing',
  'still with us? I can smell the lag',
  'nice line — I will cut that corner next',
  'checkpoint down, two more to go',
  'you are brave. brave is not fast, though',
  'my echo is ahead of your echo, apparently',
];
const TAUNTS_AHEAD = [
  'sorry, that was my best lap. really.',
  'I am just enjoying the scenery. yes. scenery.',
  'the bot behind you is not me. I am ahead.',
];

const CP_R = 15;
const BEATEN_PAY = 50;
const BUBBLE_S = 3.5;
export class LoopbackRivals implements System {
  private bots: RivalBot[] = [];
  private prevPhase: string = 'idle';
  private prevNext = 1;
  private raceStartedAt = -1;
  private lastFinishAtSeen = -1;
  private bubblePanel: HTMLDivElement | null = null;
  private tauntCursor = 0;
  private readonly _v = new THREE.Vector3();

  constructor(private game: Game) {
    (game as any).loopbackRivals = this;
  }

  private loop(): boolean {
    const net = (this.game as any).net as { mode?: string } | undefined;
    return !!net && net.mode === 'loop';
  }

  private race(): any {
    return (this.game as any).streetRace as any;
  }

  /** Build the bubble layer lazily, only in loop mode and only when a race runs. */
  private ensureBubbles(): void {
    if (this.bubblePanel) return;
    const style = document.createElement('style');
    style.textContent = [
      '#hb-rivals{position:fixed;inset:0;pointer-events:none;z-index:25;overflow:hidden}',
      '.hb-rival{position:absolute;left:0;top:0;display:none;max-width:240px;padding:6px 10px;',
      'background:#101820;color:#ffe95a;border:1px solid rgba(255,233,90,.7);border-radius:10px;',
      'font:600 14px/1.25 Rajdhani,system-ui,sans-serif;box-shadow:0 2px 10px rgba(0,0,0,.45);text-align:center}',
      '.hb-rival b{display:block;font-size:11px;letter-spacing:.08em;color:#9fd8ff;margin-bottom:1px}',
    ].join('');
    document.head.appendChild(style);
    const panel = document.createElement('div');
    panel.id = 'hb-rivals';
    document.body.appendChild(panel);
    this.bubblePanel = panel;
  }

  private taunt(bot: RivalBot, pool: string[]): void {
    if (!this.bubblePanel) this.ensureBubbles();
    if (!bot.bubbleEl) {
      const el = document.createElement('div');
      el.className = 'hb-rival';
      this.bubblePanel!.appendChild(el);
      bot.bubbleEl = el;
    }
    const text = pool[this.tauntCursor++ % pool.length];
    const bold = document.createElement('b');
    bold.textContent = bot.name.toUpperCase();
    bot.bubbleEl.replaceChildren(bold, document.createTextNode(text));
    bot.bubbleUntil = this.game.time + BUBBLE_S;
    bot.tauntIdx++;
  }

  private spawnBots(route: { points: Pt[] }): void {
    this.cleanupBots();
    this.raceStartedAt = this.game.time;
    const sr = this.race();
    if (sr?.lastFinish) this.lastFinishAtSeen = sr.lastFinish.at ?? -1;
    const start = route.points[0];
    const second = route.points[1];
    if (!second) return;
    const dx = second.x - start.x, dz = second.z - start.z;
    const len = Math.hypot(dx, dz) || 1;
    const yaw = Math.atan2(dx / len, dz / len);
    const px = -dz / len, pz = dx / len; // lateral unit
    for (const def of BOTS) {
      try {
        const pos = new THREE.Vector3(
          start.x - (dx / len) * def.back + px * def.side, 0.9,
          start.z - (dz / len) * def.back + pz * def.side,
        );
        const v = this.game.spawnVehicle(def.kind, pos, yaw, def.color);
        v.input.handbrake = true;
        this.bots.push({
          v, name: def.name, kind: def.kind, color: def.color, cruise: def.cruise,
          next: 1, done: false, alive: true, bubbleUntil: -1, bubbleEl: null, tauntIdx: 0,
        });
      } catch { /* a failed spawn must never break the race */ }
    }
    // One opening taunt from the front bot so the grid reads as alive.
    if (this.bots.length) this.taunt(this.bots[0], TAUNTS_START);
  }

  private launchBots(): void {
    const sr = this.race();
    const route = sr?.route as { points: Pt[] } | null | undefined;
    if (!route) return;
    for (const bot of this.bots) {
      if (!bot.alive || bot.v.destroyed || !this.game.vehicles.includes(bot.v)) { bot.alive = false; continue; }
      try {
        const d = this.game.traffic.adopt(bot.v, 0.9);
        d.cruise = bot.cruise;
        d.lane = 2.2;
        const cp = route.points[bot.next];
        if (cp) d.goal = new THREE.Vector3(cp.x, 0, cp.z);
      } catch { bot.alive = false; }
    }
  }

  private updateBots(route: { points: Pt[] }): void {
    for (const bot of this.bots) {
      if (!bot.alive) continue;
      if (bot.v.destroyed || !this.game.vehicles.includes(bot.v)) { bot.alive = false; continue; }
      if (bot.done) continue;
      const cp = route.points[bot.next];
      if (!cp) { bot.done = true; continue; }
      if (Math.hypot(cp.x - bot.v.position.x, cp.z - bot.v.position.z) < CP_R) {
        if (bot.next >= route.points.length - 1) {
          bot.done = true;
        } else {
          bot.next++;
          const d = this.game.traffic.drivers.get(bot.v);
          const target = route.points[bot.next];
          if (d && target) d.goal = new THREE.Vector3(target.x, 0, target.z);
          // Checkpoint taunt: only the first bot to cross talks, so the
          // layer stays readable; the player gets a blip on each bot.
          if (bot.tauntIdx === 0 || bot.next === route.points.length - 1) this.taunt(bot, TAUNTS_CP);
        }
      }
    }
    const pv = this.game.player.vehicle;
    if (pv) {
      for (const bot of this.bots) {
        if (!bot.alive || bot.v.destroyed) continue;
        const dist = Math.hypot(pv.position.x - bot.v.position.x, pv.position.z - bot.v.position.z);
        if (dist < 300) {
          const hex = `#${bot.color.toString(16).padStart(6, '0')}`;
          this.game.frameBlips.push({ x: bot.v.position.x, z: bot.v.position.z, color: hex, size: 10 });
        }
      }
    }
  }

  private settleRace(): void {
    const sr = this.race();
    const finished = !!sr?.lastFinish && (sr.lastFinish.at ?? -1) > this.lastFinishAtSeen && this.raceStartedAt >= 0;
    if (finished) {
      let beaten = 0;
      for (const bot of this.bots) {
        if (!bot.done) beaten++;
      }
      if (beaten > 0) {
        const pay = beaten * BEATEN_PAY;
        this.game.bus.emit('cash', { amount: pay, reason: 'loopback-rival' });
        const names = this.bots.filter((b) => !b.done).map((b) => b.name).join(', ');
        this.game.hud?.toast(`RIVALS BEATEN +$${pay}`, `${beaten} echo bot${beaten > 1 ? 's' : ''} behind you: ${names}`, 4);
      }
    }
    this.cleanupBots();
  }

  private cleanupBots(): void {
    for (const bot of this.bots) {
      if (bot.bubbleEl) { bot.bubbleEl.style.display = 'none'; bot.bubbleEl = null; }
      if (bot.alive && this.game.vehicles.includes(bot.v)) {
        try { this.game.traffic.release(bot.v); } catch { /* already released */ }
        try { this.game.removeVehicle(bot.v); } catch { /* already gone */ }
      }
    }
    this.bots = [];
  }

  private updateBubbles(): void {
    if (!this.bubblePanel) return;
    const cam = this.game.gfx.camera;
    for (const bot of this.bots) {
      const el = bot.bubbleEl;
      if (!el || !bot.alive) continue;
      if (this.game.time > bot.bubbleUntil || bot.v.destroyed || !this.game.vehicles.includes(bot.v)) {
        el.style.display = 'none';
        continue;
      }
      this._v.copy(bot.v.position); this._v.y += 2.6;
      const dist = this._v.distanceTo(cam.position);
      if (dist > 140) { el.style.display = 'none'; continue; }
      this._v.project(cam);
      if (!Number.isFinite(this._v.x) || this._v.z > 1) { el.style.display = 'none'; continue; }
      el.style.display = 'block';
      el.style.left = `${((this._v.x * 0.5 + 0.5) * window.innerWidth).toFixed(1)}px`;
      el.style.top = `${((-this._v.y * 0.5 + 0.5) * window.innerHeight).toFixed(1)}px`;
    }
  }

  update(dt: number): void {
    void dt;
    if (!this.loop()) { this.prevPhase = 'idle'; return; }
    const sr = this.race();
    if (!sr) return;
    const phase: string = sr.phase ?? 'idle';
    const route = sr.route as { points: Pt[] } | null | undefined;

    if (phase === 'countdown' && this.prevPhase === 'idle' && route && this.bots.length === 0) {
      this.spawnBots(route);
    } else if (phase === 'racing' && this.prevPhase === 'countdown') {
      this.launchBots();
    } else if (phase === 'racing' && route && this.bots.length > 0) {
      const next: number = sr.next ?? 1;
      if (next !== this.prevNext) {
        // Player cleared a checkpoint: answer with one taunt.
        const speaker = this.bots.find((b) => b.alive && !b.done);
        if (speaker) this.taunt(speaker, TAUNTS_CP);
      }
      this.updateBots(route);
    } else if (phase === 'idle' && (this.prevPhase === 'racing' || this.prevPhase === 'countdown') && this.bots.length > 0) {
      this.settleRace();
    }

    this.prevNext = typeof sr.next === 'number' ? sr.next : 1;
    this.prevPhase = phase;
    if ((phase === 'racing' || phase === 'countdown') && this.bots.length > 0) this.updateBubbles();
  }

  debug(): { active: boolean; visible: boolean; rivals: number; racing: boolean; beaten: number } {
    const racing = this.race()?.phase === 'racing';
    const alive = this.bots.filter((b) => b.alive).length;
    return {
      active: this.loop(),
      visible: alive > 0,
      rivals: alive,
      racing,
      beaten: this.bots.length ? this.bots.filter((b) => !b.done).length : 0,
    };
  }
}

import * as THREE from 'three';
import type { Game, System } from '../core/Game';
import { PAY } from './Bank';

// S626 - Witness Bribes. Extends game.witnesses (never rebuilds it): while a
// witness from the last crime is still deciding whether to call it in, walk up
// to within 4 m and either pay them off or intimidate them. The bribe cancels
// the whole crime's pending heat for good; intimidation is free but a coin
// flip - fail and the pending heat doubles. Masked players (S639, when it
// lands) get 25% off. No meshes: the witness phone icons are Witnesses' own.
const RANGE = 4;
const WALK_R = 6;
const WALK_DIST = 18;
const INTIMIDATE_CD = 3;
const MAX_PENDING = 600;

interface WitnessLike {
  ped: { position: THREE.Vector3; alive: boolean; state?: string; mode?: string; tx?: number; tz?: number; speedOv?: number; act?: string; actT?: number; lookYaw?: number | null; clip?: unknown; arrive?: unknown; yaw?: number };
  t: number;
  group: number;
  pending: number;
  district?: string;
}

export class WitnessBribes implements System {
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private nearGroup = -1;
  private nearT = 0;
  private nearX = 0;
  private nearZ = 0;
  private offered = false;
  private bribes = 0;
  private intimidations = 0;
  private fails = 0;
  private cdUntil = new Map<number, number>();
  private disposed = false;

  constructor(private game: Game) {
    (game as any).witnessBribes = this;
    try {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 16px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      this.game.hud.region('bc').appendChild(this.hud);
    } catch {
      this.hud = null;
    }
  }

  debug() {
    return {
      active: this.nearGroup >= 0,
      visible: this.offered,
      witnesses: this.witnessList().length,
      nearGroup: this.nearGroup,
      bribes: this.bribes,
      intimidations: this.intimidations,
      failedIntimidations: this.fails,
      masked: this.masked(),
      price: this.price(),
    };
  }

  private witnessList(): WitnessLike[] {
    const ws = (this.game as any).witnesses;
    const list = ws?.witnesses;
    return Array.isArray(list) ? (list as WitnessLike[]) : [];
  }

  private masked(): boolean {
    const g = this.game as any;
    const wm = g.wardrobeMasks;
    if (wm) {
      if (typeof wm.isMasked === 'function') return !!wm.isMasked();
      if (typeof wm.masked === 'boolean') return wm.masked;
      if (typeof wm.masked === 'function') return !!wm.masked();
      if (typeof wm.wearing === 'boolean') return wm.wearing;
    }
    if (typeof g.player?.masked === 'boolean') return g.player.masked;
    if (typeof g.masked === 'boolean') return g.masked;
    const w = g.wardrobe;
    if (w) {
      const d = w.disguise;
      if (typeof d === 'function') return !!d();
      if (typeof d === 'number') return d > 0;
      if (typeof d === 'boolean') return d;
    }
    return false;
  }

  private price(): number {
    return this.masked() ? Math.round(PAY.petty * 0.75) : PAY.petty;
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private floater(text: string, x: number, y: number, z: number, color: string) {
    const f = (this.game as any).floaters;
    if (f && typeof f.spawn === 'function') {
      const p = new THREE.Vector3(x, y, z);
      try { f.spawn(text, p, color, 1); } catch { /* floaters optional */ }
    }
  }

  private sound(x: number, z: number) {
    const a = (this.game as any).audio;
    if (a && typeof a.play === 'function') {
      try { a.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.45, position: new THREE.Vector3(x, 1.2, z) }); } catch { /* audio optional */ }
    }
  }

  // Send a bought-off / scared-off witness away from the player on foot.
  private walkOff(w: WitnessLike) {
    const ped = w.ped as any;
    if (!ped || ped.alive === false) return;
    const pp = this.game.player.position;
    let dx = ped.position.x - pp.x;
    let dz = ped.position.z - pp.z;
    const d = Math.hypot(dx, dz);
    if (d < 0.01) { dx = 1; dz = 0; } else { dx /= d; dz /= d; }
    const tx = ped.position.x + dx * WALK_DIST;
    const tz = ped.position.z + dz * WALK_DIST;
    const peds = (this.game as any).pedestrians;
    if (peds && typeof peds.goTo === 'function') {
      try {
        peds.goTo(ped, tx, tz, (q: any) => {
          if (q && peds.beh && typeof peds.beh.setAct === 'function') {
            try { peds.beh.setAct(q, 'stand', 3, null); } catch { /* keep walking */ }
          }
        }, 2.2);
        return;
      } catch { /* fall through to manual release */ }
    }
    ped.mode = 'direct'; ped.tx = tx; ped.tz = tz; ped.speedOv = 2.2;
    ped.state = 'walk'; ped.act = 'none'; ped.actT = 0; ped.clip = null;
    ped.arrive = null; ped.yaw = Math.atan2(dx, dz);
  }

  // Remove every witness of this crime group from the live list (in place, so
  // Witnesses' own iteration keeps seeing the same array) and walk them off.
  private silenceGroup(group: number): number {
    const list = this.witnessList();
    let removed = 0;
    for (let i = list.length - 1; i >= 0; i--) {
      if (list[i].group !== group) continue;
      const w = list[i];
      list.splice(i, 1);
      removed++;
      this.walkOff(w);
    }
    return removed;
  }

  private bribe(group: number) {
    if (this.disposed) return;
    const list = this.witnessList();
    let target: WitnessLike | null = null;
    for (const w of list) {
      if (w.group !== group) continue;
      if (!w.ped || w.ped.alive === false || w.t <= 0) continue;
      target = w;
      break;
    }
    if (!target) return; // already called in or gone
    const pp = this.game.player.position;
    const dx = target.ped.position.x - pp.x;
    const dz = target.ped.position.z - pp.z;
    if (dx * dx + dz * dz > WALK_R * WALK_R) return; // walked away mid-offer
    const price = this.price();
    if (this.game.player.cash < price) {
      this.game.hud.toast('SHORT ON CASH', `${price} dollars needed - intimidate them instead`);
      return;
    }
    this.game.bus.emit('cash', { amount: -price, reason: 'witness bribe' });
    const n = this.silenceGroup(group);
    if (n <= 0) return;
    this.bribes++;
    this.nearGroup = -1;
    this.cdUntil.delete(group);
    this.game.hud.toast('WITNESS BOUGHT OFF', `${price} dollars - they walk away, no call made`);
    this.floater('BOUGHT OFF', target.ped.position.x, target.ped.position.y + 2.2, target.ped.position.z, '#ffd23f');
    this.sound(target.ped.position.x, target.ped.position.z);
  }

  private intimidate(group: number) {
    if (this.disposed) return;
    const now = this.game.time;
    if ((this.cdUntil.get(group) ?? 0) > now) return;
    const list = this.witnessList();
    let target: WitnessLike | null = null;
    for (const w of list) {
      if (w.group === group) { target = w; break; }
    }
    if (!target || !target.ped || target.ped.alive === false || target.t <= 0) return;
    const pp = this.game.player.position;
    const dx = target.ped.position.x - pp.x;
    const dz = target.ped.position.z - pp.z;
    if (dx * dx + dz * dz > WALK_R * WALK_R) return;
    if (Math.random() < 0.5) {
      this.silenceGroup(group);
      this.intimidations++;
      this.nearGroup = -1;
      this.cdUntil.delete(group);
      this.game.hud.toast('WITNESS SILENCED', 'They back down and leave - no heat');
      this.floater('SILENCED', target.ped.position.x, target.ped.position.y + 2.2, target.ped.position.z, '#8be28b');
      this.sound(target.ped.position.x, target.ped.position.z);
    } else {
      // Failure: pending heat doubles (capped) and the witness is rattled -
      // they call in sooner. The player may try again after a short pause.
      for (const w of list) if (w.group === group) {
        w.pending = Math.min(MAX_PENDING, w.pending * 2);
        if (w.t > 1.5) w.t = 1.5;
      }
      this.fails++;
      this.cdUntil.set(group, now + INTIMIDATE_CD);
      this.game.hud.toast('INTIMIDATION FAILED', 'They are rattled - pending heat doubled');
      this.floater('HEAT DOUBLED', target.ped.position.x, target.ped.position.y + 2.2, target.ped.position.z, '#ff4455');
    }
  }

  update(dt: number) {
    this.offered = false;
    if (dt <= 0 || this.disposed || this.game.dead) { this.nearGroup = -1; this.setHud(''); return; }
    const player = this.game.player;
    if (!player || player.vehicle) { this.setHud(''); this.nearGroup = -1; return; }
    const list = this.witnessList();
    if (list.length === 0) { this.setHud(''); this.nearGroup = -1; return; }

    // Nearest pending witness within 4 m. One offer per frame (plus the
    // intimidate offer, which the arbiter only surfaces when the bribe
    // cannot be paid - see below).
    let best: WitnessLike | null = null;
    let bestD2 = RANGE * RANGE;
    for (let i = 0; i < list.length; i++) {
      const w = list[i];
      if (!w.ped || w.ped.alive === false || w.t <= 0) continue;
      const dx = w.ped.position.x - player.position.x;
      const dz = w.ped.position.z - player.position.z;
      const d2 = dx * dx + dz * dz;
      if (d2 <= bestD2) { bestD2 = d2; best = w; }
    }
    if (!best) { this.setHud(''); this.nearGroup = -1; return; }

    const group = best.group;
    const price = this.price();
    const poor = player.cash < price;
    const cdLeft = (this.cdUntil.get(group) ?? 0) - this.game.time;
    const canIntimidate = cdLeft <= 0;
    this.nearGroup = group;
    this.nearT = best.t;
    this.nearX = best.ped.position.x;
    this.nearZ = best.ped.position.z;
    this.offered = true;

    const interact = (this.game as any).interact;
    if (interact && typeof interact.offer === 'function') {
      const y = best.ped.position.y + 1.2;
      interact.offer({
        id: 'witness-bribe', x: best.ped.position.x, y, z: best.ped.position.z, r: RANGE, priority: 5,
        label: poor
          ? `Bribe witness - need ${price} dollars`
          : `Bribe witness - ${price} dollars${this.masked() ? ' (masked)' : ''}`,
        act: () => this.bribe(group),
      });
      // Second offer. Normally shadowed by the bribe (higher priority, same
      // spot); when the player cannot pay, it outranks the bribe so the free
      // risky option is actually reachable. The HUD line lists both always.
      interact.offer({
        id: 'witness-intimidate', x: best.ped.position.x, y, z: best.ped.position.z, r: RANGE, priority: poor ? 6 : 4,
        label: canIntimidate ? 'Intimidate witness (free, 50% risk)' : `Intimidate witness (${cdLeft.toFixed(1)}s)`,
        act: () => this.intimidate(group),
      });
    }

    const secs = Math.max(0, best.t).toFixed(1);
    this.setHud(`Witness about to call it in - ${secs}s left - Bribe ${price} dollars or Intimidate (free, 50% risk)`);
  }

  dispose() {
    this.disposed = true;
    this.setHud('');
    this.hud?.remove();
    this.hud = null;
    this.cdUntil.clear();
    delete (this.game as any).witnessBribes;
  }
}

import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import { inst, type InstHandle } from '../render/SharedInst';
import { PITCH, EXTENT, districtAt } from '../world/Layout';

interface PhoneRow { t: string; s?: string; c?: string; dim?: boolean; act?: () => void }
interface Exit { x: number; z: number; name: string; unitDist: number; playerDist: number }

const COST = 25;
const COOLDOWN_S = 60;
const ARRIVE_M = 12;
const MIN_DIST = 150;
const MAX_DIST = 380;
const SEP_M = 90;
const COLOUR = 0x3cdc5a;
const CSS = '#3cdc5a';

/** S1084 Getaway Planner: a phone-wide Pulse OS app (key 'getawayplan'). While wanted level >= 1,
 *  tapping Plan escape for 25 dollars picks 3 road-intersection exits, ranked by distance from the
 *  nearest live wanted unit (safest first), and blips one at a time. Reaching the blipped exit
 *  clears half a star (addHeat(-50)). A 60 s cooldown follows each plan. At level 0 the app
 *  says 'No heat, no plan needed'. No static anchor: loads with the phone everywhere. */
export class GetawayPlanner implements System {
  private group = new THREE.Group();
  private ring!: InstHandle;
  private beam!: InstHandle;
  private disposed = false;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private wasOpen = false;
  private opens = 0;
  private plans = 0;
  private escapes = 0;
  private acc = 0;
  private level = 0;
  private unitCount = 0;
  private nearestUnitDist = 0;
  private onFoot = true;
  private exits: Exit[] = [];
  private activeIdx = -1;
  private cooldownUntil = 0;
  private blip: Blip = { x: 0, z: 0, color: CSS, size: 11 };

  constructor(private game: Game) {
    (game as any).getawayPlanner = this;
    this.group.name = 'getaway-planner';
    this.group.visible = false;
    game.gfx.scene.add(this.group);
    this.ring = inst.add('ring', { x: 0, y: 0.06, z: 0, scale: 3.5, color: COLOUR, owner: this.group });
    this.beam = inst.add('beam', { x: 0, y: 0, z: 0, sx: 1.6, sy: 20, sz: 1.6, color: COLOUR, owner: this.group });
    this.ring.setVisible(false);
    this.beam.setVisible(false);
    try {
      const d = document.createElement('div');
      d.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#9dffa8;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center;display:none';
      game.hud.region('bc').appendChild(d);
      this.hud = d;
    } catch { this.hud = null; }
    const phone = (game as any).phone;
    if (phone && typeof phone.registerApp === 'function') {
      try {
        phone.registerApp({ key: 'getawayplan', name: 'GETAWAY PLANNER', glyph: 'G', bg: '#14532d', rows: () => this.rows() });
      } catch { /* phone app optional */ }
    }
    game.bus.on('playerDied', () => { if (!this.disposed && this.activeIdx >= 0) this.cancelPlan('WIPED OUT', 'The escape route died with you'); });
    this.refresh();
  }

  busy(): boolean { return this.activeIdx >= 0; }

  private wanted(): any { return (this.game as any).wanted; }

  private nearestUnit(pp: THREE.Vector3): { x: number; z: number; dist: number } | null {
    const units: any[] = Array.isArray(this.wanted()?.units) ? this.wanted().units : [];
    let best: { x: number; z: number; dist: number } | null = null;
    for (const u of units) {
      const c = u?.car;
      if (!c || c.destroyed || !c.position) continue;
      const dist = Math.hypot(c.position.x - pp.x, c.position.z - pp.z);
      if (!best || dist < best.dist) best = { x: c.position.x, z: c.position.z, dist };
    }
    return best;
  }

  private refresh() {
    const w = this.wanted();
    this.level = Number(w?.level) || 0;
    this.unitCount = Array.isArray(w?.units) ? w.units.filter((u: any) => u?.car && !u.car.destroyed).length : 0;
    const p = this.game.player;
    this.onFoot = !p?.vehicle;
    const near = p ? this.nearestUnit(p.position) : null;
    this.nearestUnitDist = near ? Math.round(near.dist) : 0;
  }

  private cooldownLeft(): number { return Math.max(0, Math.ceil(this.cooldownUntil - this.game.time)); }

  private pickExits(): Exit[] {
    const pp = this.game.player.position;
    const near = this.nearestUnit(pp);
    const cands: Exit[] = [];
    const k0 = Math.floor((pp.x - MAX_DIST) / PITCH), k1 = Math.ceil((pp.x + MAX_DIST) / PITCH);
    const l0 = Math.floor((pp.z - MAX_DIST) / PITCH), l1 = Math.ceil((pp.z + MAX_DIST) / PITCH);
    for (let k = k0; k <= k1; k++) {
      for (let l = l0; l <= l1; l++) {
        const x = k * PITCH, z = l * PITCH;
        if (Math.abs(x) > EXTENT - 10 || Math.abs(z) > EXTENT - 10) continue;
        const playerDist = Math.hypot(x - pp.x, z - pp.z);
        if (playerDist < MIN_DIST || playerDist > MAX_DIST) continue;
        const unitDist = near ? Math.hypot(x - near.x, z - near.z) : playerDist;
        // Never point into the nearest unit's lap.
        if (near && unitDist < 45) continue;
        let name = 'the bay';
        try { name = districtAt(x, z).name; } catch { /* keep fallback */ }
        cands.push({ x, z, name, unitDist, playerDist });
      }
    }
    // Safest first: furthest from the nearest unit; nearest to the player breaks ties.
    cands.sort((a, b) => b.unitDist - a.unitDist || a.playerDist - b.playerDist);
    const picked: Exit[] = [];
    for (const c of cands) {
      if (picked.length >= 3) break;
      if (picked.some((p) => Math.hypot(p.x - c.x, p.z - c.z) < SEP_M)) continue;
      picked.push(c);
    }
    // Edge of the map: relax spacing rather than offer fewer than 3 exits.
    if (picked.length < 3) for (const c of cands) {
      if (picked.length >= 3) break;
      if (!picked.some((p) => p === c || Math.hypot(p.x - c.x, p.z - c.z) < 30)) picked.push(c);
    }
    return picked;
  }

  private planEscape() {
    if (this.disposed || this.game.dead) return;
    if (this.activeIdx >= 0) { this.game.hud.toast('PLAN ACTIVE', 'Finish the exit you are following first'); return; }
    if (this.level < 1) { this.game.hud.toast('NO HEAT', 'No heat, no plan needed'); return; }
    const left = this.cooldownLeft();
    if (left > 0) { this.game.hud.toast('COOLDOWN', `Next plan in ${left} s`); return; }
    if (this.game.player.cash < COST) { this.game.hud.toast('NOT ENOUGH CASH', `${COST} dollars needed`); return; }
    const exits = this.pickExits();
    if (exits.length < 1) { this.game.hud.toast('NO EXIT FOUND', 'Too boxed in here - move and retry'); return; }
    this.game.bus.emit('cash', { amount: -COST, reason: 'getaway plan' });
    this.exits = exits;
    this.activeIdx = 0;
    this.cooldownUntil = this.game.time + COOLDOWN_S;
    this.plans++;
    this.showExit();
    const e = exits[0];
    this.game.hud.toast('ESCAPE PLANNED', `${exits.length} exits · follow the green blip (${Math.round(e.playerDist)} m)`);
    try { (this.game as any).missions?.bark?.('vex', `Three ways out, ${exits[0].name} is safest. Run.`); } catch { /* missions optional */ }
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/select_001.ogg', { volume: 0.5 }); } catch { /* audio optional */ }
  }

  private showExit() {
    const e = this.exits[this.activeIdx];
    if (!e) { this.group.visible = false; this.ring.setVisible(false); this.beam.setVisible(false); return; }
    this.group.visible = true;
    this.ring.set(e.x, 0.06, e.z, 3.5); this.ring.setColor(COLOUR); this.ring.setVisible(true);
    this.beam.set(e.x, 0, e.z, 1); this.beam.setColor(COLOUR); this.beam.setVisible(true);
    this.blip.x = e.x; this.blip.z = e.z;
  }

  private switchExit(i: number) {
    if (i < 0 || i >= this.exits.length || i === this.activeIdx) return;
    this.activeIdx = i;
    this.showExit();
    const e = this.exits[i];
    this.game.hud.toast('EXIT CHANGED', `${e.name} · ${Math.round(e.playerDist)} m from you`);
  }

  private cancelPlan(big: string, small: string) {
    this.exits = []; this.activeIdx = -1;
    this.group.visible = false; this.ring.setVisible(false); this.beam.setVisible(false);
    this.setHud('');
    this.game.hud.toast(big, small);
  }

  private reachExit() {
    const e = this.exits[this.activeIdx];
    if (!e) return;
    this.escapes++;
    this.exits = []; this.activeIdx = -1;
    this.group.visible = false; this.ring.setVisible(false); this.beam.setVisible(false);
    this.setHud('');
    try { this.wanted()?.addHeat?.(-50); } catch { /* wanted optional */ }
    this.game.bus.emit('mission', { kind: 'pass', id: 'getaway-plan' });
    this.game.hud.toast('CLEAN GETAWAY', 'Half a star gone - the sirens fade behind you');
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5 }); } catch { /* audio optional */ }
  }

  private rows(): PhoneRow[] {
    if (this.disposed) return [{ t: 'Getaway Planner closed', dim: true }];
    const stars = '★'.repeat(Math.max(1, this.level));
    const head: PhoneRow = this.level > 0
      ? { t: `HEAT: ${stars}`, s: `${this.unitCount} unit${this.unitCount === 1 ? '' : 's'} out${this.nearestUnitDist ? ` · nearest ${this.nearestUnitDist} m` : ''} · ${this.onFoot ? 'on foot' : 'in a car'}`, c: '#ff4b3a' }
      : { t: 'All quiet', s: 'No stars, no units on the street', c: '#5dff8a', dim: true };
    if (this.activeIdx >= 0 && this.exits.length) {
      const out: PhoneRow[] = [head, { t: 'ESCAPE PLANNED', s: `Follow the green blip - reaching it drops half a star · ${this.plans} plan${this.plans === 1 ? '' : 's'} made, ${this.escapes} escape${this.escapes === 1 ? '' : 's'} clean`, c: CSS }];
      for (let i = 0; i < this.exits.length; i++) {
        const e = this.exits[i];
        out.push({
          t: `${i === this.activeIdx ? '▶ ' : ''}EXIT ${i + 1} - ${e.name}`,
          s: `${Math.round(e.playerDist)} m from you${this.unitCount ? ` · ${Math.round(e.unitDist)} m from nearest unit` : ''}${i === this.activeIdx ? ' · blipped now' : ' · tap to follow'}`,
          c: i === this.activeIdx ? CSS : '#ffd23f',
          act: () => this.switchExit(i),
        });
      }
      out.push({ t: 'Abandon plan', s: 'Keep the 25 dollars spent, drop the route', act: () => this.cancelPlan('PLAN DROPPED', 'No exit, no half star') });
      return out;
    }
    if (this.level < 1) {
      return [head, { t: 'No heat, no plan needed', s: 'Stars appear here when the sirens start', dim: true }];
    }
    const left = this.cooldownLeft();
    if (left > 0) {
      return [head, { t: 'Plan escape', s: `Cooling down - next plan in ${left} s`, c: '#8a94a8', act: () => this.planEscape() }];
    }
    return [
      head,
      { t: 'Plan escape', s: `${COST} dollars · 3 exits ranked safest first · reach one to drop half a star`, c: CSS, act: () => this.planEscape() },
      { t: `Cash: ${Math.floor(this.game.player.cash)} dollars`, s: `Cooldown ${COOLDOWN_S} s after each plan · ${this.plans} made, ${this.escapes} escapes clean`, dim: true },
    ];
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    if (this.disposed) return;
    const phone = (this.game as any).phone;
    const open = !!phone?.open && phone?.app === 'getawayplan';
    if (open && !this.wasOpen) this.opens++;
    this.wasOpen = open;
    if (this.activeIdx >= 0) {
      this.game.frameBlips.push(this.blip);
      const e = this.exits[this.activeIdx];
      const pp = this.game.player.position;
      if (e && !this.game.dead && Math.hypot(pp.x - e.x, pp.z - e.z) < ARRIVE_M) { this.reachExit(); return; }
      this.acc += dt;
      if (this.acc >= 1) {
        this.acc = 0;
        this.refresh();
        const d = e ? Math.round(Math.hypot(pp.x - e.x, pp.z - e.z)) : 0;
        this.setHud(e ? `EXIT · ${e.name} · ${d} m · reach it to drop half a star` : '');
      }
      return;
    }
    this.setHud('');
    this.acc += dt;
    if (this.acc < 1) return;
    this.acc = 0;
    this.refresh();
  }

  debug() {
    return {
      active: this.activeIdx >= 0 || this.level > 0,
      visible: this.wasOpen || this.activeIdx >= 0,
      level: this.level,
      units: this.unitCount,
      nearestUnitDist: this.nearestUnitDist,
      exits: this.exits.map((e) => [Math.round(e.x), Math.round(e.z)]),
      activeIdx: this.activeIdx,
      cooldownLeft: this.cooldownLeft(),
      plans: this.plans,
      escapes: this.escapes,
      opens: this.opens,
    };
  }

  dispose() {
    this.disposed = true;
    this.exits = []; this.activeIdx = -1;
    try { this.ring.remove(); this.beam.remove(); } catch { /* already gone */ }
    this.game.gfx.scene.remove(this.group);
    this.hud?.remove();
    this.hud = null;
    delete (this.game as any).getawayPlanner;
  }
}

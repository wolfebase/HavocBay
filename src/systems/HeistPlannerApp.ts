import type { Game, System } from '../core/Game';
import type { HeistDef, CrewRole, Approach, CrewOption } from '../missions/HeistPlanner';
import { PAY } from './Bank';

/**
 * S624 [H1] Heist Planner App - crew, cut and approach on your phone.
 *
 * Pulse OS app (key 'heist', name 'HEIST'): reads the live definitions from
 * the HeistPlanner system, which registers on `game.heists` (the backlog
 * calls it `game.heistPlanner`; both are probed). Falls back to a static
 * two-heist table when the planner is not loaded yet.
 *
 * Planning is all taps: pick a heist, cycle the driver / hacker / gunman
 * (cut 8-20%, crew skill 1-5 from the definition, plus the player's own
 * Driving / Stealth / Shooting 0-100 from `game.skills` when present),
 * toggle quiet / loud, then Launch hands the plan to the planner's own
 * launch hook (its `launch(def)`), which starts the finale mission and
 * pays out minus crew cuts. When the planner hook is unavailable the app
 * falls back to `game.missions.play(finale)` if the setups are done,
 * otherwise it only toasts why the job is not ready.
 *
 * Phone tier: no 3D, no DOM of its own - rows are built by the phone only
 * while the app is open, and `update()` only tracks open state.
 */

interface PhoneRow { t: string; s?: string; c?: string; dim?: boolean; act?: () => void }

const ROLES: CrewRole[] = ['driver', 'hacker', 'gunman'];
const ROLE_LABEL: Record<CrewRole, string> = { driver: 'DRIVER', hacker: 'HACKER', gunman: 'GUNMAN' };
const ROLE_SKILL: Record<CrewRole, string> = { driver: 'driving', hacker: 'stealth', gunman: 'shooting' };

function opt(name: string, cut: number, skill: 1 | 2 | 3 | 4 | 5): CrewOption {
  return { name, cut, skill };
}
function crew(driver: CrewOption[], hacker: CrewOption[], gunman: CrewOption[]) {
  return [
    { role: 'driver' as CrewRole, options: driver },
    { role: 'hacker' as CrewRole, options: hacker },
    { role: 'gunman' as CrewRole, options: gunman },
  ];
}

const FALLBACK: HeistDef[] = [
  {
    id: 'dock-ledger', title: 'The Dock Ledger', blurb: 'A ledger off the docks office.',
    setups: ['debt-ferry', 'debt-spin', 'debt-clean-sheets'], finale: 'debt-low-water',
    take: [PAY.big, PAY.heist * 2], approaches: ['quiet', 'loud'],
    crew: crew(
      [opt('Dusty Malone', 8, 2), opt('Petra Voss', 14, 4), opt('Rook Delgado', 20, 5)],
      [opt('Bit by Bit', 8, 2), opt('Sable Quinn', 14, 4), opt('Ghost in the Wire', 20, 5)],
      [opt('Tidewater Tom', 8, 2), opt('Briar Kade', 14, 4), opt('Mara Ironhand', 20, 5)],
    ),
  },
  {
    id: 'halcyon-vault', title: 'The Halcyon Vault', blurb: 'One very fat safe, forty floors of secrets.',
    setups: ['hot-list', 'party-favors', 'bad-medicine', 'quick-exit'], finale: 'big-score',
    take: [PAY.heist * 8, PAY.heist * 18], approaches: ['quiet', 'loud'],
    crew: crew(
      [opt('Dusty Malone', 8, 2), opt('Petra Voss', 14, 4), opt('Rook Delgado', 20, 5)],
      [opt('Bit by Bit', 8, 2), opt('Sable Quinn', 14, 4), opt('Ghost in the Wire', 20, 5)],
      [opt('Tidewater Tom', 8, 2), opt('Briar Kade', 14, 4), opt('Mara Ironhand', 20, 5)],
    ),
  },
];

export class HeistPlannerApp implements System {
  private disposed = false;
  private selectedId = '';
  private picks = new Map<string, Record<CrewRole, number>>(); // heist id -> role -> option index
  private approaches = new Map<string, Approach>();
  private wasInApp = false;
  private opens = 0;
  private launched = 0;
  private lastLaunch = '';

  constructor(private game: Game) {
    (game as any).heistPlannerApp = this;
    const phone = (game as any).phone;
    if (phone && typeof phone.registerApp === 'function') {
      try {
        phone.registerApp({ key: 'heist', name: 'HEIST', glyph: 'H', bg: '#ffd84a', rows: () => this.rows() });
      } catch { /* phone app is optional */ }
    }
  }

  // ------------------------------------------------------------ helpers

  private planner(): any {
    const p = (this.game as any).heists ?? (this.game as any).heistPlanner;
    return p && typeof p.list === 'function' ? p : null;
  }

  private defs(): HeistDef[] {
    const p = this.planner();
    if (p) {
      try {
        const list = p.list() as HeistDef[];
        if (Array.isArray(list) && list.length && list.every((d) => d && d.id && Array.isArray(d.crew) && Array.isArray(d.take))) return list;
      } catch { /* fall through to the static table */ }
    }
    return FALLBACK;
  }

  private missions(): { isDone(id: string): boolean; defs: any[]; play(d: any): void } | null {
    const m = (this.game as any).missions;
    return m && typeof m.isDone === 'function' && Array.isArray(m.defs) && typeof m.play === 'function' ? m : null;
  }

  private doneCount(def: HeistDef): number {
    const m = this.missions();
    if (!m) return 0;
    let n = 0;
    for (const id of def.setups) { try { if (m.isDone(id)) n++; } catch { /* keep counting */ } }
    return n;
  }

  private profGet<T>(ns: string, key: string, def: T): T {
    try {
      const p = (this.game as any).profile;
      return p && typeof p.get === 'function' ? (p.get(ns, key, def) as T) : def;
    } catch { return def; }
  }

  private profSet(ns: string, key: string, value: unknown): void {
    try { (this.game as any).profile?.set?.(ns, key, value); } catch { /* profile optional */ }
  }

  private skillFor(role: CrewRole): number {
    const s = (this.game as any).skills;
    const v = s ? Number((s as any)[ROLE_SKILL[role]]) : NaN;
    return Number.isFinite(v) ? Math.max(0, Math.min(100, Math.floor(v))) : 0;
  }

  private ensurePicks(def: HeistDef): Record<CrewRole, number> {
    let pick = this.picks.get(def.id);
    if (pick) return pick;
    pick = { driver: 0, hacker: 0, gunman: 0 };
    const saved = this.profGet<Record<string, string>>('heists', def.id, {});
    if (saved && typeof saved === 'object') {
      for (const slot of def.crew) {
        const i = slot.options.findIndex((o) => o.name === saved[slot.role]);
        if (i >= 0) pick[slot.role] = i;
      }
    }
    this.picks.set(def.id, pick);
    if (!this.approaches.has(def.id)) {
      const a = this.profGet<string>('heists', def.id + ':approach', 'quiet');
      this.approaches.set(def.id, def.approaches.includes(a as Approach) ? (a as Approach) : (def.approaches[0] ?? 'quiet'));
    }
    return pick;
  }

  private picked(def: HeistDef, role: CrewRole): CrewOption {
    const slot = def.crew.find((s) => s.role === role);
    if (!slot?.options.length) return { name: role, cut: 8, skill: 1 };
    const idx = this.ensurePicks(def)[role] % slot.options.length;
    return slot.options[idx];
  }

  private shareFor(def: HeistDef, take: number): { share: number; cuts: number } {
    let pct = 0;
    for (const role of ROLES) pct += this.picked(def, role).cut;
    const cuts = Math.round((take * pct) / 100);
    return { share: Math.max(0, take - cuts), cuts };
  }

  // ------------------------------------------------------------ planning

  private cycleCrew(def: HeistDef, role: CrewRole): void {
    const slot = def.crew.find((s) => s.role === role);
    if (!slot?.options.length) return;
    const pick = this.ensurePicks(def);
    pick[role] = (pick[role] + 1) % slot.options.length;
    this.persist(def);
    const o = slot.options[pick[role]];
    this.game.hud.toast(`${ROLE_LABEL[role]}: ${o.name}`, `Skill ${o.skill} · cut ${o.cut}%`);
  }

  private toggleApproach(def: HeistDef): void {
    const now: Approach = this.approachFor(def) === 'quiet' ? 'loud' : 'quiet';
    if (def.approaches.includes(now)) this.approaches.set(def.id, now);
    this.persist(def);
    this.game.hud.toast(`APPROACH: ${now.toUpperCase()}`, now === 'quiet' ? 'Ghost in, ghost out' : 'Fast, loud, and wanted');
  }

  private approachFor(def: HeistDef): Approach {
    this.ensurePicks(def);
    const a = this.approaches.get(def.id);
    return def.approaches.includes(a ?? 'quiet') ? (a ?? 'quiet') : (def.approaches[0] ?? 'quiet');
  }

  private persist(def: HeistDef): void {
    const crewRec: Record<string, string> = {};
    const skills: Record<string, number> = {};
    for (const role of ROLES) { const o = this.picked(def, role); crewRec[role] = o.name; skills[role] = o.skill; }
    const approach = this.approachFor(def);
    this.profSet('heists', def.id, { crew: crewRec, skills, approach });
    this.profSet('heists', def.id + ':approach', approach);
    // Keep the planner's own caches in step when it is loaded, so its
    // board and launch see exactly the crew the phone just picked.
    try {
      const p = this.planner();
      if (p?.selections instanceof Map) p.selections.set(def.id, { ...crewRec });
      if (p?.approaches instanceof Map) p.approaches.set(def.id, approach);
    } catch { /* planner caches are a nicety, profile is the source */ }
  }

  private launch(def: HeistDef): void {
    if (this.disposed) return;
    const m = this.missions();
    const done = this.doneCount(def);
    if (m && done < def.setups.length) {
      this.game.hud.toast('NOT READY', `${def.setups.length - done} setup${def.setups.length - done === 1 ? '' : 's'} left for ${def.title}`);
      return;
    }
    this.persist(def);
    const approach = this.approachFor(def);
    const { share, cuts } = this.shareFor(def, def.take[1]);
    const crewNames = ROLES.map((r) => this.picked(def, r).name).join(', ');
    const p = this.planner();
    let started = false;
    if (p && typeof p.launch === 'function') {
      try { p.launch(def); started = true; } catch { started = false; }
      // The planner only starts the finale when the setups are done and
      // the finale exists; confirm through its debug() when available.
      try {
        const d = typeof p.debug === 'function' ? p.debug() : null;
        if (d && d.pending !== def.id) started = false;
      } catch { /* trust the launch call */ }
    }
    if (!started && m) {
      const finale = m.defs.find((d: any) => d && d.id === def.finale);
      if (finale) {
        try { m.play(finale); started = true; } catch { started = false; }
      }
    }
    if (started) {
      this.launched++;
      this.lastLaunch = def.id;
      if (approach === 'loud') { try { this.game.wanted.addHeat(30); } catch { /* wanted optional */ } }
      this.game.bus.emit('mission', { kind: 'objective', id: def.finale, text: `${def.title} - ${approach} approach` });
      this.game.hud.toast('HEIST LAUNCHED', `${approach.toUpperCase()} · crew: ${crewNames} · your share up to ${share.toLocaleString()} dollars (cuts ${cuts.toLocaleString()})`);
    } else {
      this.game.hud.toast('HEIST PLAN SAVED', `${def.title} · ${approach} · ${crewNames} · share up to ${share.toLocaleString()} dollars - finale not ready yet`);
    }
  }

  // ------------------------------------------------------------ phone rows

  private rows(): PhoneRow[] {
    if (this.disposed) return [{ t: 'Heist planner closed', dim: true }];
    const defs = this.defs();
    if (!this.selectedId || !defs.some((d) => d.id === this.selectedId)) this.selectedId = defs[0]?.id ?? '';
    const def = defs.find((d) => d.id === this.selectedId) ?? defs[0];
    if (!def) return [{ t: 'No heists registered', dim: true }];
    const rows: PhoneRow[] = [];
    for (const d of defs) {
      const done = this.doneCount(d);
      rows.push({
        t: `${d.id === def.id ? '▶ ' : ''}${d.title}`,
        s: `${d.id === def.id ? 'SELECTED · ' : ''}take ${d.take[0].toLocaleString()}-${d.take[1].toLocaleString()} dollars · ${done}/${d.setups.length} setups`,
        c: '#ffd84a',
        act: () => { this.selectedId = d.id; this.ensurePicks(d); },
      });
    }
    this.ensurePicks(def);
    rows.push({ t: `PLAN · ${def.title}`, s: def.blurb || 'Pick crew, then launch', c: '#7dff8a', dim: true });
    for (const role of ROLES) {
      const o = this.picked(def, role);
      const you = this.skillFor(role);
      rows.push({
        t: `${ROLE_LABEL[role]}: ${o.name}`,
        s: `skill ${o.skill} · cut ${o.cut}% · your ${ROLE_SKILL[role]} ${you}${you >= 50 ? ' backs them up' : ''} · tap to cycle`,
        c: '#ffd84a',
        act: () => this.cycleCrew(def, role),
      });
    }
    const approach = this.approachFor(def);
    rows.push({
      t: `APPROACH: ${approach.toUpperCase()}`,
      s: approach === 'quiet' ? 'No witnesses, no waves - tap to go loud' : 'Fast and messy, +heat - tap to go quiet',
      c: approach === 'quiet' ? '#7dff8a' : '#ff6b5a',
      act: () => this.toggleApproach(def),
    });
    const hi = this.shareFor(def, def.take[1]);
    const lo = this.shareFor(def, def.take[0]);
    rows.push({
      t: `YOUR CUT: ${hi.share.toLocaleString()} dollars`,
      s: `take ${lo.share.toLocaleString()}-${hi.share.toLocaleString()} dollars after crew cuts (${hi.cuts.toLocaleString()} dollars to the crew at full take)`,
      c: '#7dff8a', dim: true,
    });
    const done = this.doneCount(def);
    const ready = !this.missions() || done === def.setups.length;
    rows.push({
      t: ready ? 'LAUNCH FINALE' : `LAUNCH FINALE · ${done}/${def.setups.length} SETUPS`,
      s: ready ? `${def.finale} · ${approach} approach · ${ROLES.map((r) => this.picked(def, r).name).join(' / ')}` : `Finish ${def.setups.length - done} setup${def.setups.length - done === 1 ? '' : 's'} first`,
      c: ready ? '#58c978' : '#888888', dim: !ready,
      act: () => this.launch(def),
    });
    return rows;
  }

  update(): void {
    if (this.disposed) return;
    const phone = (this.game as any).phone;
    const inApp = !!phone?.open && phone?.app === 'heist';
    if (inApp && !this.wasInApp) this.opens++;
    this.wasInApp = inApp;
  }

  debug() {
    return {
      active: this.wasInApp || this.launched > 0,
      visible: this.wasInApp,
      heists: this.defs().length,
      selected: this.selectedId,
      opens: this.opens,
      launched: this.launched,
      lastLaunch: this.lastLaunch,
    };
  }

  dispose() {
    this.disposed = true;
    delete (this.game as any).heistPlannerApp;
  }
}

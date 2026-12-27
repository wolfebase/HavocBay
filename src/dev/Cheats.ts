import * as THREE from 'three';
import type { Game, System } from '../core/Game';
import { VEHICLE_SPECS } from '../entities/Vehicle';
import { City } from '../world/City';
import { WEAPONS } from '../systems/Weapons';

const HELP = 'cash N · wanted N · clearwanted · spawn <kind> · time H · heal · armor · repair · god · tp x z · night · day · ammo · give <weapon> <rounds> · fire · explode · slowmo · resetstats · reset achievements · hintreset [all] · reset tags · reset traps · reset jumps · reset pins · reset paint · reset loyalty · reset ticker · reset nearstreaks · besthide · photoreset · clear · help / ?';
const HISTORY_KEY = 'havoc-cheats-history';
const POLICE_FIRE_KEY = 'havocbay-police-fire';
const AMMO_PACK: Record<string, number> = { pistol: 150, smg: 400, shotgun: 48, rifle: 300, rpg: 12 };

/** Backquote cheat console (own DOM). Capture-phase key handling keeps typed keys out of game input. */
export class Cheats implements System {
  private root: HTMLDivElement;
  private input: HTMLInputElement;
  private output: HTMLDivElement;
  private open = false;
  private god = false;
  private slowmo = false;
  private history: string[] = [];
  private histIdx = -1;
  private policeFire = true;
  private resetstatsArmedUntil = 0;
  private resetstatsCountdown: HTMLSpanElement | null = null;
  private resetstatsShownSec = -1;
  private resetAchievementsArmedUntil = 0;

  constructor(private game: Game) {
    this.root = document.createElement('div');
    this.root.id = 'cheats';
    this.root.innerHTML = `<div id="cheats-out"></div><div id="cheats-row"><span>&gt;</span><input id="cheats-input" spellcheck="false" autocomplete="off" /></div>`;
    (document.getElementById('ui') ?? document.body).appendChild(this.root);
    const style = document.createElement('style');
    style.textContent = `
      #cheats { position:absolute; top:16px; left:50%; transform:translateX(-50%); width:min(560px,90vw); display:none; z-index:40;
        background:rgba(4,8,12,.88); border:1px solid rgba(255,210,90,.5); border-radius:10px; padding:10px 12px; font-family:ui-monospace,Consolas,monospace; color:#ffe9b0; }
      #cheats.on { display:block; }
      #cheats-out { font-size:13px; line-height:1.55; min-height:20px; white-space:pre-wrap; }
      #cheats-out .err { color:#ff6b6b; }
      #cheats-row { display:flex; gap:8px; border-top:1px solid rgba(255,210,90,.3); padding-top:8px; margin-top:6px; font-size:15px; }
      #cheats-input { flex:1; background:transparent; border:0; outline:0; color:#fff; font:inherit; caret-color:#ffd25a; }
      #cheats-row .reset-countdown { margin-left:auto; padding-left:10px; font-weight:700; white-space:nowrap; color:#ffd25a; }`;
    document.head.appendChild(style);
    this.output = this.root.querySelector('#cheats-out')!;
    this.input = this.root.querySelector('#cheats-input')!;
    this.resetstatsCountdown = document.createElement('span');
    this.resetstatsCountdown.className = 'reset-countdown';
    this.resetstatsCountdown.textContent = '';
    this.root.querySelector('#cheats-row')?.appendChild(this.resetstatsCountdown);
    this.input.addEventListener('blur', () => { if (this.open) this.input.focus(); });
    try { const saved = JSON.parse(localStorage.getItem(HISTORY_KEY) ?? '[]'); if (Array.isArray(saved)) this.history = saved.filter((c): c is string => typeof c === 'string').slice(0, 20); } catch { /* history unavailable */ }
    try { const savedFire = localStorage.getItem(POLICE_FIRE_KEY); if (savedFire === '0' || savedFire === 'false') this.policeFire = false; } catch { /* storage unavailable */ }
    (game as any).policeFire = this.policeFire;
    (game as any).god = false;
    (game as any).slowmo = false;
    window.addEventListener('keydown', (e) => this.onKey(e), true);
  }

  private print(msg: string, err = false) {
    const line = document.createElement('div');
    if (err) line.className = 'err';
    line.textContent = msg;
    this.output.appendChild(line);
    while (this.output.children.length > 6) this.output.firstElementChild!.remove();
  }

  /** Clear the stored district tips, returning the unique keys that were stored. */
  private clearSplashDistricts(): string[] {
    let cleared: string[] = [];
    try {
      const raw = localStorage.getItem('havocbay-splash-districts');
      if (raw) {
        const parsed = JSON.parse(raw) as unknown;
        if (Array.isArray(parsed)) cleared = [...new Set(parsed.filter((k): k is string => typeof k === 'string'))];
      }
    } catch { /* corrupted / unavailable storage: nothing readable to report */ }
    try { localStorage.removeItem('havocbay-splash-districts'); } catch { /* storage unavailable */ }
    return cleared;
  }

  private districtResetText(cleared: string[]): string {
    return cleared.length ? `${cleared.length} district tip${cleared.length === 1 ? '' : 's'} cleared: ${cleared.join(', ')}` : '0 district tips cleared — none stored';
  }

  /** Clear the stored saved-vehicle tips, returning the unique kinds that were stored. */
  private clearSplashVehicles(): string[] {
    let cleared: string[] = [];
    try {
      const raw = localStorage.getItem('havocbay-splash-vehicles');
      if (raw) {
        const parsed = JSON.parse(raw) as unknown;
        if (Array.isArray(parsed)) cleared = [...new Set(parsed.filter((k): k is string => typeof k === 'string'))];
      }
    } catch { /* corrupted / unavailable storage: nothing readable to report */ }
    try { localStorage.removeItem('havocbay-splash-vehicles'); } catch { /* storage unavailable */ }
    return cleared;
  }

  private vehicleResetText(cleared: string[]): string {
    return cleared.length ? `${cleared.length} saved-vehicle tip${cleared.length === 1 ? '' : 's'} cleared: ${cleared.join(', ')}` : '0 saved-vehicle tips cleared — none stored';
  }

  /** L628: reseed the current district tip on the live splash, if it is up. */
  private reseedSplashDistrict(): boolean {
    try { return (this.game as any).splash?.reseedDistrictTip?.() === true; } catch { return false; }
  }

  private setOpen(open: boolean) {
    this.open = open;
    this.root.classList.toggle('on', open);
    if (open) { this.input.value = ''; this.input.focus(); this.print('HAVOC BAY cheats — type "help"'); }
  }

  private onKey(e: KeyboardEvent) {
    if ((this.game as any).net?.online) { if (this.open) this.setOpen(false); return; } // seam (docs/MULTIPLAYER.md 5.6): no cheats online
    if (e.code === 'Backquote') { e.preventDefault(); e.stopPropagation(); this.setOpen(!this.open); return; }
    if (!this.open) return;
    e.preventDefault(); e.stopPropagation();
    if (e.code === 'Escape') { this.setOpen(false); return; }
    if (e.code === 'Enter') {
      const cmd = this.input.value.trim();
      this.input.value = '';
      this.histIdx = -1;
      if (cmd) {
        this.history.unshift(cmd); this.history.length = Math.min(this.history.length, 20);
        try { localStorage.setItem(HISTORY_KEY, JSON.stringify(this.history)); } catch { /* history unavailable */ }
        this.run(cmd);
      }
      return;
    }
    if (e.code === 'Backspace') { this.input.value = this.input.value.slice(0, -1); return; }
    if (e.code === 'ArrowUp') { if (this.histIdx < this.history.length - 1) this.input.value = this.history[++this.histIdx]; return; }
    if (e.code === 'ArrowDown') { if (this.histIdx > 0) this.input.value = this.history[--this.histIdx]; else { this.histIdx = -1; this.input.value = ''; } return; }
    if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) this.input.value += e.key;
  }

  private ahead(dist: number): THREE.Vector3 {
    const p = this.game.player;
    if (p.vehicle) return p.vehicle.position.clone().addScaledVector(p.vehicle.forward(), dist).setY(1);
    return new THREE.Vector3(Math.sin(p.facing), 0, Math.cos(p.facing)).multiplyScalar(dist).add(p.position).setY(1);
  }

  /** Two-press guard for `reset achievements` (mirrors resetstats): returns true only on the confirming press. */
  private armOrConfirmAchievements(): boolean {
    if (Date.now() > this.resetAchievementsArmedUntil) {
      this.resetAchievementsArmedUntil = Date.now() + 5000;
      this.print('reset achievements armed — type reset achievements again within 5 s to confirm');
      this.game.bus.emit('toast', { big: 'ACHIEVEMENT RESET ARMED', small: 'type reset achievements again' });
      return false;
    }
    this.resetAchievementsArmedUntil = 0;
    return true;
  }

  /** Flash the prompt-side countdown while `resetstats` is armed; clear + note it once the window lapses. */
  private updateResetstatsCountdown() {
    const el = this.resetstatsCountdown;
    if (!el) return;
    const now = Date.now();
    if (!this.open || this.resetstatsArmedUntil <= 0) {
      if (el.textContent) el.textContent = '';
      this.resetstatsShownSec = -1;
      return;
    }
    if (now >= this.resetstatsArmedUntil) {
      this.resetstatsArmedUntil = 0;
      this.resetstatsShownSec = -1;
      el.textContent = '';
      this.print('resetstats expired — type resetstats again to arm');
      return;
    }
    const remaining = Math.min(5, Math.max(1, Math.ceil((this.resetstatsArmedUntil - now) / 1000)));
    if (remaining !== this.resetstatsShownSec) {
      this.resetstatsShownSec = remaining;
      el.textContent = `CONFIRM ${remaining}s`;
      el.style.color = remaining <= 2 ? '#ff6b6b' : '#ffd25a';
    }
    el.style.opacity = Math.floor(now / 300) % 2 === 0 ? '1' : '0.35';
  }

  private run(raw: string) {
    const g = this.game;
    const [cmd, ...args] = raw.toLowerCase().split(/\s+/);
    const isResetAchievements = cmd === 'resetachievements' || (cmd === 'reset' && args[0] === 'achievements');
    if (cmd !== 'resetstats') this.resetstatsArmedUntil = 0;
    if (!isResetAchievements) this.resetAchievementsArmedUntil = 0;
    const num = (i: number) => {
      const n = Number(args[i]);
      return Number.isFinite(n) ? n : NaN;
    };
    const toast = (big: string, small = '') => g.bus.emit('toast', { big, small });
    switch (cmd) {
      case 'help':
      case '?': this.print(HELP); break;
      case 'clear': this.output.innerHTML = ''; break;
      case 'fire':
        this.policeFire = !this.policeFire;
        (g as any).policeFire = this.policeFire;
        try { localStorage.setItem(POLICE_FIRE_KEY, this.policeFire ? '1' : '0'); } catch { /* storage unavailable */ }
        this.print(`police fire ${this.policeFire ? 'ON' : 'OFF'}`);
        toast(this.policeFire ? 'POLICE FIRE ON' : 'POLICE FIRE OFF');
        break;
      case 'give': {
        const w = (g as any).weapons;
        if (!w) return this.print('weapons system unavailable', true);
        const spec = WEAPONS.find((x) => x.key === args[0]);
        const n = num(1);
        if (!spec || spec.key === 'fists' || !Number.isFinite(n) || n <= 0) return this.print(`usage: give <${WEAPONS.filter((x) => x.key !== 'fists').map((x) => x.key).join('|')}> <rounds>`, true);
        w.give(spec.key, Math.round(n));
        w.current = WEAPONS.indexOf(spec);
        this.print(`+${Math.round(n)} ${spec.name} reserve`);
        toast('CHEAT', `+${Math.round(n)} ${spec.name}`);
        break;
      }
      case 'cash': {
        const n = num(0);
        if (!Number.isFinite(n)) return this.print('usage: cash <amount>', true);
        g.bus.emit('cash', { amount: Math.round(n), reason: 'cheat' });
        this.print(`+ $${Math.round(n)}`); toast('CHEAT', `+$${Math.round(n)}`);
        break;
      }
      case 'wanted': {
        const n = num(0);
        if (!Number.isFinite(n)) return this.print('usage: wanted <0-5>', true);
        g.wanted.clear();
        if (n > 0) g.wanted.addHeat(Math.min(5, Math.floor(n)) * 100);
        this.print(`wanted: ${Math.max(0, Math.min(5, Math.floor(n)))} stars`);
        break;
      }
      case 'clearwanted': g.wanted.clear(); this.print('wanted cleared'); break;
      case 'spawn': {
        const kind = args[0];
        if (!kind || !(kind in VEHICLE_SPECS)) return this.print(`unknown vehicle "${kind ?? ''}" — try: ${Object.keys(VEHICLE_SPECS).join(' ')}`, true);
        const pos = this.ahead(8).setY(0.9);
        const v = g.spawnVehicle(kind, pos, g.player.vehicle?.yaw ?? g.player.facing);
        v.input.handbrake = true;
        this.print(`spawned ${VEHICLE_SPECS[kind].name}`); toast('CHEAT', `spawned ${VEHICLE_SPECS[kind].name}`);
        break;
      }
      case 'time': {
        const n = num(0);
        if (!Number.isFinite(n)) return this.print('usage: time <hour 0-23>', true);
        g.gfx.timeOfDay = ((n % 24) + 24) % 24;
        this.print(`time: ${Math.floor(g.gfx.timeOfDay)}:${String(Math.floor((g.gfx.timeOfDay % 1) * 60)).padStart(2, '0')}`);
        break;
      }
      case 'heal': g.player.health = 100; this.print('health 100'); break;
      case 'armor': g.player.armor = 100; this.print('armor 100'); break;
      case 'repair': {
        const v = g.player.vehicle;
        if (!v) return this.print('no vehicle to repair', true);
        if (v.destroyed) return this.print('vehicle is destroyed', true);
        v.health = 100; this.print('vehicle repaired'); toast('CHEAT', 'vehicle repaired');
        break;
      }
      case 'god': this.god = !this.god; (g as any).god = this.god; if (this.god) g.player.health = 100; this.print(`god mode ${this.god ? 'ON' : 'OFF'}`); toast(this.god ? 'GOD ON' : 'GOD OFF'); break;
      case 'tp': {
        const x = num(0), z = num(1);
        if (!Number.isFinite(x) || !Number.isFinite(z)) return this.print('usage: tp <x> <z>', true);
        if (g.player.vehicle) g.player.exit();
        const lim = City.EXTENT + City.ROAD / 2;
        g.player.teleport(new THREE.Vector3(THREE.MathUtils.clamp(x, -lim, lim), 0.1, THREE.MathUtils.clamp(z, -lim, lim)));
        this.print(`teleported to ${x}, ${z}`);
        break;
      }
      case 'night': g.gfx.timeOfDay = 0; this.print('night'); break;
      case 'day': g.gfx.timeOfDay = 12; this.print('day'); break;
      case 'ammo': {
        const w = (g as any).weapons;
        if (!w) return this.print('weapons system unavailable', true);
        for (const spec of WEAPONS) if (AMMO_PACK[spec.key]) w.give(spec.key, AMMO_PACK[spec.key]);
        this.print('all ammo refilled'); toast('CHEAT', 'all ammo refilled');
        break;
      }
      case 'explode': g.bus.emit('explosion', { position: this.ahead(12), radius: 9 }); this.print('boom'); break;
      case 'slowmo':
        this.slowmo = !this.slowmo;
        (g as any).slowmo = this.slowmo;
        g.timeScale = this.slowmo ? 0.3 : 1;
        this.print(`slow-mo ${this.slowmo ? 'ON (0.3x)' : 'OFF'}`);
        toast(this.slowmo ? 'SLOW-MO ON' : 'SLOW-MO OFF', this.slowmo ? '0.3x' : '');
        break;
      case 'resetstats': {
        if (Date.now() > this.resetstatsArmedUntil) {
          this.resetstatsArmedUntil = Date.now() + 5000;
          this.resetstatsShownSec = -1;
          this.print('resetstats armed — type resetstats again within 5 s to confirm');
          toast('RESETSTATS ARMED', 'type resetstats again · 5s');
          break;
        }
        this.resetstatsArmedUntil = 0;
        this.resetstatsShownSec = -1;
        const stats = (g as any).stats;
        if (typeof stats?.resetAllTime === 'function') stats.resetAllTime();
        else {
          try {
            localStorage.removeItem('havocbay-stats-alltime');
            localStorage.removeItem('havocbay-stats-lastbest');
            localStorage.removeItem('havocbay-stats-lastbest-history');
            localStorage.setItem('havocbay-stats-first-since-reset', '1');
          } catch { /* storage unavailable */ }
        }
        this.print('all-time stats cleared — session counters keep running');
        toast('ALL-TIME RESET', 'session counters keep running');
        break;
      }
      case 'besthide': {
        const stunts = (g as any).stunts;
        if (typeof stunts?.toggleBestHide === 'function') {
          const hidden = stunts.toggleBestHide();
          this.print(`idle best ${hidden ? 'HIDDEN' : 'SHOWN'}`);
          toast(hidden ? 'BEST HIDDEN' : 'BEST SHOWN', hidden ? 'until next trick' : '');
        } else {
          try { localStorage.setItem('havocbay-stunts-best-hide', '1'); } catch { /* storage unavailable */ }
          this.print('idle best hide saved (no stunt HUD yet)');
        }
        break;
      }
      case 'photoreset': {
        const photo = (g as any).photoMode;
        if (typeof photo?.resetPresetFov === 'function') photo.resetPresetFov();
        else {
          try {
            const p = JSON.parse(localStorage.getItem('havocbay-photo-prefs-v1') ?? 'null') as Record<string, unknown> | null;
            if (p) { delete p.preset; delete p.fov; localStorage.setItem('havocbay-photo-prefs-v1', JSON.stringify(p)); }
          } catch { /* storage unavailable */ }
        }
        this.print('photo preset + FOV cleared — hide/grade/orbit prefs kept');
        toast('PHOTO RESET', 'preset + FOV cleared · hide/grade/orbit kept');
        break;
      }
      case 'hintreset': {
        const hints = (g as any).hints;
        if (args[0] === 'all') {
          if (typeof hints?.replayAll === 'function') hints.replayAll();
          else if (typeof hints?.reset === 'function') hints.reset();
          else { try { localStorage.removeItem('havocbay-hints-seen'); } catch { /* storage unavailable */ } }
          const cleared = this.clearSplashDistricts();
          const vehicles = this.clearSplashVehicles();
          const live = this.reseedSplashDistrict();
          this.print(`hints replay — all built-in tips queued in sequence; ${this.districtResetText(cleared)}; ${this.vehicleResetText(vehicles)}${live ? ' — current district tip showing now' : ' for next boot'}`);
          toast('HINTS REPLAY', `all tutorial tips queued · ${this.districtResetText(cleared)} · ${this.vehicleResetText(vehicles)}${live ? ' · SHOWING NOW' : ' · NEXT BOOT'}`);
        } else if (typeof hints?.stopReplay === 'function' && hints.stopReplay()) {
          this.print('hints replay stopped — remaining queued tips cleared; unshown tips still trigger naturally');
          toast('HINTS REPLAY STOPPED', 'remaining queued tips cleared');
        } else {
          if (typeof hints?.reset === 'function') hints.reset();
          else { try { localStorage.removeItem('havocbay-hints-seen'); } catch { /* storage unavailable */ } }
          const cleared = this.clearSplashDistricts();
          const vehicles = this.clearSplashVehicles();
          const live = this.reseedSplashDistrict();
          this.print(`hints reset — tutorial tips will show again; ${this.districtResetText(cleared)}; ${this.vehicleResetText(vehicles)}${live ? ' — current district tip showing now' : ' for next boot'}`);
          toast('HINTS RESET', `tutorial tips will show again · ${this.districtResetText(cleared)} · ${this.vehicleResetText(vehicles)}${live ? ' · SHOWING NOW' : ' · NEXT BOOT'}`);
        }
        break;
      }
      case 'resetachievements': {
        if (!this.armOrConfirmAchievements()) break;
        const achievements = (g as any).achievements;
        let cleared = 0;
        if (typeof achievements?.reset === 'function') cleared = achievements.reset();
        else { try { localStorage.removeItem('havocbay-achievements-v1'); } catch { /* storage unavailable */ } }
        this.print(`achievements reset — ${cleared} unlocks cleared (incl. allDone meta-flag)`);
        toast('ACHIEVEMENTS RESET', `${cleared} unlocks cleared · allDone cleared`);
        break;
      }
      case 'reset':
      case 'resettags':
      case 'resettraps':
      case 'resetjumps':
      case 'resetpaint':
      case 'resetloyalty':
      case 'resetticker':
      case 'resetnearstreaks':
      case 'resetpins': {
        const target = cmd === 'reset' ? args[0] : cmd === 'resettags' ? 'tags' : cmd === 'resettraps' ? 'traps' : cmd === 'resetpins' ? 'pins' : cmd === 'resetpaint' ? 'paint' : cmd === 'resetloyalty' ? 'loyalty' : cmd === 'resetticker' ? 'ticker' : cmd === 'resetnearstreaks' ? 'nearstreaks' : 'jumps';
        if (target === 'achievements') {
          if (!this.armOrConfirmAchievements()) break;
          const achievements = (g as any).achievements;
          let cleared = 0;
          if (typeof achievements?.reset === 'function') cleared = achievements.reset();
          else { try { localStorage.removeItem('havocbay-achievements-v1'); } catch { /* storage unavailable */ } }
          this.print(`achievements reset — ${cleared} unlocks cleared (incl. allDone meta-flag)`);
          toast('ACHIEVEMENTS RESET', `${cleared} unlocks cleared · allDone cleared`);
          break;
        }
        if (target !== 'tags' && target !== 'traps' && target !== 'jumps' && target !== 'pins' && target !== 'paint' && target !== 'loyalty' && target !== 'ticker' && target !== 'nearstreaks') return this.print('usage: reset tags | reset traps | reset jumps | reset pins | reset paint | reset loyalty | reset ticker | reset nearstreaks | reset achievements', true);
        if (target === 'pins') {
          const daily = (g as any).daily;
          let cleared = 0;
          if (typeof daily?.resetPins === 'function') cleared = daily.resetPins() ?? 0;
          else {
            try { cleared = (JSON.parse(localStorage.getItem('havocbay-daily-pins-v1') ?? '[]') as unknown[]).length; } catch { cleared = 0; }
            try { localStorage.removeItem('havocbay-daily-pins-v1'); } catch { /* storage unavailable */ }
          }
          this.print(`daily pins reset — ${cleared} pinned goal${cleared === 1 ? '' : 's'} cleared`);
          toast('DAILY PINS RESET', `${cleared} PINNED GOAL${cleared === 1 ? '' : 'S'} CLEARED`);
          break;
        }
        if (target === 'nearstreaks') {
          const streetRace = (g as any).streetRace;
          let cleared = 0;
          if (typeof streetRace?.resetNearStreaks === 'function') cleared = streetRace.resetNearStreaks() ?? 0;
          else {
            try { cleared = Object.keys(JSON.parse(localStorage.getItem('havocbay-race-near-streaks') ?? '{}') as Record<string, number>).length; } catch { cleared = 0; }
            try { localStorage.removeItem('havocbay-race-near-streaks'); } catch { /* storage unavailable */ }
          }
          this.print(`near-miss streaks reset — ${cleared} route bests cleared`);
          toast('NEAR STREAKS RESET', `${cleared} ROUTE BESTS CLEARED`);
          break;
        }
        if (target === 'ticker') {
          const ticker = (g as any).ticker;
          const prev = typeof ticker?.resetFilter === 'function' ? ticker.resetFilter() : (() => { try { localStorage.removeItem('havocbay-ticker-filter'); } catch { /* storage unavailable */ } return 'all' as const; })();
          this.print(`ticker filter reset to ALL${prev !== 'all' ? ` (was ${prev})` : ''}`);
          toast('TICKER RESET', 'filter back to ALL');
          break;
        }
        if (target === 'loyalty') {
          const shops = (g as any).shops;
          if (typeof shops?.resetLoyalty === 'function') shops.resetLoyalty();
          else { try { localStorage.removeItem('havocbay-shop-loyalty'); } catch { /* storage unavailable */ } }
          this.print('spray-shop loyalty cleared — price back to $300, visit count reset');
          toast('LOYALTY RESET', 'spray & repair back to $300');
          break;
        }
        if (target === 'paint') {
          const shops = (g as any).shops;
          if (typeof shops?.resetLastPaint === 'function') shops.resetLastPaint();
          else { try { localStorage.removeItem('havocbay-shop-lastpaint'); } catch { /* storage unavailable */ } }
          this.print('last spray-shop paint cleared — first X preview advances from current paint');
          toast('LAST PAINT RESET', 'first X preview advances from current paint');
          break;
        }
        const challenges = (g as any).challenges;
        if (target === 'tags') {
          if (typeof challenges?.resetTags === 'function') challenges.resetTags();
          else { try { localStorage.removeItem('havocbay-tags'); } catch { /* storage unavailable */ } }
          this.print('tags reset — all 30 tags re-shown');
          toast('TAGS RESET', 'all 30 tags re-shown');
        } else if (target === 'traps') {
          let cleared = 0;
          if (typeof challenges?.resetTraps === 'function') cleared = challenges.resetTraps() ?? 0;
          else {
            try { cleared = Object.keys(JSON.parse(localStorage.getItem('havocbay-speedtraps') ?? '{}') as Record<string, number>).length; } catch { cleared = 0; }
            try { localStorage.removeItem('havocbay-speedtraps'); localStorage.removeItem('havocbay-speedtraps-all'); } catch { /* storage unavailable */ }
          }
          this.print(`speed traps reset — ${cleared} gate bests cleared`);
          toast('SPEED TRAPS RESET', `${cleared} GATE BESTS CLEARED`);
        } else {
          const uniqueJumps = (g as any).uniqueJumps;
          if (typeof uniqueJumps?.resetJumps === 'function') uniqueJumps.resetJumps();
          else { try { localStorage.removeItem('havocbay-unique-jumps-v1'); localStorage.removeItem('havocbay-unique-jumps-bests-v1'); localStorage.removeItem('havocbay-unique-jumps-all-v1'); } catch { /* storage unavailable */ } }
          this.print('unique jumps reset — clears and best air times cleared');
          toast('JUMPS RESET', 'all unique jumps and best air times cleared');
        }
        break;
      }
      default: this.print(`unknown command "${cmd}" — type "help"`, true);
    }
  }

  update() {
    this.updateResetstatsCountdown();
    if (this.game.dead) return;
    if (this.god && this.game.player.health < 100) this.game.player.health = 100;
    if (this.slowmo && this.game.timeScale !== 0.3) this.game.timeScale = 0.3;
  }
}

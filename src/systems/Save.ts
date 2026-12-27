import * as THREE from 'three';
import type { Game, System } from '../core/Game';
import { City } from '../world/City';
import { VEHICLE_SPECS } from '../entities/Vehicle';
import { WEAPONS } from './Weapons';

const KEY = 'havocbay-save-v1';
const ACTIVE_KEY = 'havocbay-save-active-slot';
const SAVE_INTERVAL = 20;
const SLOT_COUNT = 3;

/** L208: one accent per slot — gold, teal, pink — used by the picker, toasts and the Stats slot line. */
export const SLOT_ACCENTS = ['#ffd25a', '#2dd4bf', '#f472b6'] as const;
export const SLOT_ACCENT_NAMES = ['GOLD', 'TEAL', 'PINK'] as const;
export const slotAccent = (slot: number): string => SLOT_ACCENTS[clamp(Math.round(slot), 0, SLOT_COUNT - 1)];
export const slotAccentName = (slot: number): string => SLOT_ACCENT_NAMES[clamp(Math.round(slot), 0, SLOT_COUNT - 1)];

/** Station names by `radioStation` index (1..9), mirroring STATIONS order in src/audio/Radio.ts; 0 = off. */
const RADIO_NAMES = ['RADIO OFF', 'LOWTIDE', 'NEON FM', 'FUNKTION', 'COSTA BRISA', 'ISLAND PULSE', 'REDLINE 97', 'AFTERGLOW', 'BACKBEAT 91', 'SMOKE & KEYS'];

const slotKey = (slot: number) => `havocbay-save-v1-slot${slot + 1}`;
const slotIndex = (code: string): number =>
  code === 'Digit1' || code === 'Numpad1' ? 0 : code === 'Digit2' || code === 'Numpad2' ? 1 : code === 'Digit3' || code === 'Numpad3' ? 2 : -1;

interface SaveData {
  v: 1;
  savedAt: number;
  cash: number;
  health: number;
  armor: number;
  position: { x: number; y: number; z: number };
  facing: number;
  timeOfDay: number;
  weapon: number;
  ammo: (number | null)[];
  reserve: (number | null)[];
  stats: { playtime: number; cashEarned: number; deaths: number; saves: number };
  /** Present only when saved while driving a live vehicle; absent on older saves. */
  vehicle?: { kind: string; health: number; color?: number; yaw?: number; position?: { x: number; y: number; z: number }; powerScale?: number } | null;
  wantedHeat?: number;
  /** Wardrobe state (owned outfits / accessories + what is worn); absent on older saves. */
  outfit?: { owned: string[]; outfit: string; head?: string; eyes?: string; face?: string };
  /** Current GPS waypoint ({x,z}); absent when no waypoint was set at save time. */
  waypoint?: { x: number; z: number } | null;
  /** Radio station index (0 = off, 1..9 = stations); absent on older saves. */
  radioStation?: number;
}

const isNum = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n);
const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));

/** Autosave to localStorage every 20 s and on tab hide; restore once after the first frame.
 *  F7 opens the save picker (1/2/3 pick a slot, toast on save); F6 opens the wipe-confirm
 *  picker instead of wiping instantly, so one bad slot never loses the others; F8 opens the
 *  same picker in load mode (1/2/3 restore that slot and make it active, empty slots guard). */
export class Save implements System {
  private timer = 0;
  private loaded = false;
  private loadRetries = 0;
  private playtime = 0;
  private cashEarned = 0;
  private deaths = 0;
  private saves = 0;
  /** Deaths/saves as restored by the current load (0 on a fresh start); deltas from here are "since load". */
  private loadBaseline = { deaths: 0, saves: 0 };
  private activeSlot = 0;
  private mode: 'save' | 'wipe' | 'load' | null = null;
  private picker!: HTMLDivElement;
  private pickerTitle!: HTMLDivElement;
  private pickerLegend!: HTMLDivElement;
  private pickerHint!: HTMLDivElement;
  private slotRows: HTMLDivElement[] = [];
  private flashT = 0;
  /** A hidden-tab autosave succeeded and is waiting to be acknowledged on return (L477). */
  private hiddenSavePending = false;
  private lastReturnFlashAt = 0;

  constructor(private game: Game) {
    (game as any).save = this;
    try { const n = Number(localStorage.getItem(ACTIVE_KEY)); if (Number.isInteger(n)) this.activeSlot = clamp(n, 0, SLOT_COUNT - 1); } catch { /* keep slot 1 */ }
    game.bus.on('cash', (e) => { if (e.amount > 0) this.cashEarned += e.amount; });
    game.bus.on('playerDied', () => { this.deaths++; });
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) {
        if (this.game.started && !(this.game as any).net?.online && this.save()) this.hiddenSavePending = true;
        return;
      }
      // L477: acknowledge the hidden-tab autosave once on return, throttled so
      // rapid hide/show flapping cannot strobe the minimap/Stats flash.
      if (!this.hiddenSavePending) return;
      this.hiddenSavePending = false;
      const now = Date.now();
      if (now - this.lastReturnFlashAt < 3000) return;
      this.lastReturnFlashAt = now;
      this.flashSaved();
    });
    this.buildPicker();
    // Capture-phase: Digit1-3 while the picker is open must not reach Input (Weapons uses 1-6).
    window.addEventListener('keydown', (e) => {
      if (!this.mode || e.repeat) return;
      const slot = slotIndex(e.code);
      if (slot < 0) return;
      e.preventDefault(); e.stopPropagation();
      if (this.mode === 'save') {
        const ok = this.save(slot);
        this.closePicker();
        if (ok) this.game.hud.toast('SAVED', `${slotAccentName(this.activeSlot)} ${this.activeSlotLabel()} NOW ACTIVE · AUTOSAVE WRITES HERE`);
        else this.game.hud.toast('SAVE FAILED', 'storage unavailable');
      } else if (this.mode === 'load') {
        this.closePicker();
        if (!this.loadSlot(slot)) this.game.hud.toast(`${slotAccentName(slot)} SLOT ${slot + 1} EMPTY`, 'no save in that slot');
      } else {
        this.wipe(slot);
        this.closePicker();
      }
    }, true);
  }

  private buildPicker() {
    this.picker = document.createElement('div');
    this.picker.id = 'save-picker';
    this.pickerTitle = document.createElement('div');
    this.pickerTitle.id = 'save-picker-title';
    this.pickerLegend = document.createElement('div');
    this.pickerLegend.id = 'save-picker-legend';
    for (let i = 0; i < SLOT_COUNT; i++) {
      if (i > 0) {
        const sep = document.createElement('span');
        sep.style.opacity = '.5';
        sep.textContent = ' · ';
        this.pickerLegend.append(sep);
      }
      const span = document.createElement('span');
      span.style.color = SLOT_ACCENTS[i];
      span.textContent = `${i + 1} ${SLOT_ACCENT_NAMES[i]}`;
      this.pickerLegend.append(span);
    }
    this.pickerHint = document.createElement('div');
    this.pickerHint.id = 'save-picker-hint';
    this.picker.append(this.pickerTitle, this.pickerLegend);
    for (let i = 0; i < SLOT_COUNT; i++) {
      const row = document.createElement('div');
      row.className = 'save-slot';
      row.tabIndex = 0;
      row.style.setProperty('--accent', slotAccent(i));
      row.addEventListener('click', () => this.activateSlot(i));
      row.addEventListener('keydown', (e) => {
        if (e.code === 'ArrowUp' || e.code === 'ArrowDown') {
          e.preventDefault(); e.stopPropagation();
          const next = e.code === 'ArrowDown' ? Math.min(i + 1, this.slotRows.length - 1) : Math.max(i - 1, 0);
          if (next !== i) this.slotRows[next]?.focus({ preventScroll: true });
          return;
        }
        if (e.repeat || (e.code !== 'Enter' && e.code !== 'Space')) return;
        e.preventDefault(); e.stopPropagation();
        this.activateSlot(i);
      });
      row.addEventListener('mouseenter', () => this.showSlotPreview(i));
      row.addEventListener('mouseleave', () => this.hideSlotPreview());
      row.addEventListener('focus', () => this.showSlotPreview(i));
      row.addEventListener('blur', () => this.hideSlotPreview());
      this.picker.append(row);
      this.slotRows.push(row);
    }
    this.picker.append(this.pickerHint);
    (document.getElementById('ui') ?? document.body).appendChild(this.picker);
    const style = document.createElement('style');
    style.textContent = `
      #save-picker { position:absolute; left:50%; top:38%; transform:translate(-50%,-50%); width:360px; display:none;
        background:rgba(6,10,16,.92); border:1px solid rgba(255,210,90,.55); border-radius:12px; padding:16px 18px;
        color:#ffe9b0; text-shadow:none; pointer-events:auto; z-index:40; }
      #save-picker.on { display:block; }
      #save-picker-title { font-family:'Bebas Neue'; font-size:28px; letter-spacing:3px; margin-bottom:6px; }
      #save-picker-legend { font-size:11px; font-weight:700; letter-spacing:2px; text-align:center; margin-bottom:10px; }
      .save-slot { display:flex; flex-wrap:wrap; justify-content:space-between; gap:4px 12px; padding:8px 10px; border:1px solid rgba(255,210,90,.25);
        border-left:4px solid var(--accent,#ffd25a); border-radius:8px; margin-bottom:8px; font-size:15px; font-weight:700; letter-spacing:1px; cursor:pointer; }
      .save-slot .meta { flex:1 1 55%; }
      .save-slot:hover { background:rgba(255,255,255,.07); }
      .save-slot:focus { outline:2px solid var(--accent,#ffd25a); outline-offset:1px; background:rgba(255,255,255,.07); }
      .save-slot.active { border-color:var(--accent,#ffd25a); box-shadow:0 0 10px var(--accent,#ffd25a); }
      .save-slot .dot { color:var(--accent,#ffd25a); margin-right:6px; }
      .save-slot .meta { opacity:.75; text-align:right; font-variant-numeric:tabular-nums; }
      .save-slot .meta .vital { opacity:1; }
      .save-slot .meta .vital.low { color:#ff5a4e; font-weight:900; }
      .save-slot .meta .vital.mid { color:#ffb020; font-weight:900; }
      #save-picker-hint .vital.low { color:#ff5a4e; font-weight:900; }
      #save-picker-hint .vital.mid { color:#ffb020; font-weight:900; }
      #save-picker-hint { font-size:12px; letter-spacing:2px; opacity:.6; text-align:center; margin-top:2px; }
      #minimap.saved-flash { animation: minimapSaved 1.2s ease-out; }
      @keyframes minimapSaved {
        0% { box-shadow: 0 0 0 0 var(--save-accent, #ffd25a), 0 6px 30px rgba(0,0,0,.6), inset 0 0 18px rgba(0,0,0,.5); }
        35% { box-shadow: 0 0 0 7px var(--save-accent, #ffd25a), 0 0 22px var(--save-accent, #ffd25a), 0 6px 30px rgba(0,0,0,.6), inset 0 0 18px rgba(0,0,0,.5); }
        100% { box-shadow: 0 0 0 0 var(--save-accent, #ffd25a), 0 6px 30px rgba(0,0,0,.6), inset 0 0 18px rgba(0,0,0,.5); } }
      #stats-slot.saved-flash { animation: slotSaved 1.2s ease-out; }
      @keyframes slotSaved {
        0%, 100% { opacity:.85; text-shadow:none; }
        35% { opacity:1; color: var(--save-accent, #ffd25a); text-shadow: 0 0 12px var(--save-accent, #ffd25a), 0 0 4px var(--save-accent, #ffd25a); } }
      #minimap.saved-static { box-shadow: 0 0 0 7px var(--save-accent, #ffd25a), 0 0 22px var(--save-accent, #ffd25a), 0 6px 30px rgba(0,0,0,.6), inset 0 0 18px rgba(0,0,0,.5); }
      #stats-slot.saved-static { opacity:1; color: var(--save-accent, #ffd25a); text-shadow: 0 0 12px var(--save-accent, #ffd25a), 0 0 4px var(--save-accent, #ffd25a); }`;
    document.head.appendChild(style);
  }

  private openPicker(mode: 'save' | 'wipe' | 'load') {
    this.mode = mode;
    this.pickerTitle.textContent = mode === 'save' ? 'SAVE GAME — PRESS 1 · 2 · 3' : mode === 'load' ? 'LOAD GAME — PRESS 1 · 2 · 3' : 'WIPE SAVE — PRESS 1 · 2 · 3 TO CONFIRM';
    this.pickerHint.textContent = mode === 'save' ? 'AUTOSAVE FOLLOWS THE SLOT YOU PICK · ↑/↓ MOVE · ENTER/SPACE ON A ROW · ESC CANCELS' : mode === 'load' ? 'LOADING MAKES THAT SLOT ACTIVE · EMPTY SLOTS DO NOTHING · ↑/↓ MOVE · ENTER/SPACE ON A ROW · ESC CANCELS' : 'ONLY THAT SLOT IS WIPED · ↑/↓ MOVE · ENTER/SPACE ON A ROW · ESC OR F6 CANCELS';
    for (let i = 0; i < SLOT_COUNT && i < this.slotRows.length; i++) {
      const meta = this.readMeta(i);
      this.slotRows[i].classList.toggle('active', i === this.activeSlot);
      this.slotRows[i].innerHTML = '';
      const label = document.createElement('span');
      const dot = document.createElement('span');
      dot.className = 'dot';
      dot.textContent = '●';
      label.append(dot, document.createTextNode(`${meta?.timeOfDay != null ? `${this.timeOfDayIcon(meta.timeOfDay)} ` : ''}[${i + 1}] ${slotAccentName(i).toUpperCase()} SLOT ${i + 1}${i === this.activeSlot ? ' ★' : ''}`));
      const info = document.createElement('span');
      info.className = 'meta';
      if (!meta) {
        info.textContent = 'EMPTY';
      } else {
        info.append(document.createTextNode(`$${meta.cash.toLocaleString()} · ${new Date(meta.savedAt).toLocaleString()}${meta.district ? ` · ${meta.district}` : ''}`));
        if (meta.health != null) this.appendVital(info, 'HP', meta.health);
        if (meta.armor != null) this.appendVital(info, 'ARM', meta.armor);
        info.append(document.createTextNode(`${meta.vehicle ? ` · ${meta.vehicle}` : ''}${meta.vehiclePower != null ? ` · PWR ${meta.vehiclePower}%` : ''}${meta.stars > 0 ? ` · ${'★'.repeat(meta.stars)}` : ''} · ${meta.hasWaypoint ? `GPS SET${meta.waypointDistrict ? ` · ${meta.waypointDistrict}` : ''}` : 'NO GPS'}${meta.radio ? ` · ${meta.radio}` : ''}`));
      }
      this.slotRows[i].append(label, info);
    }
    this.picker.classList.add('on');
    this.slotRows[0]?.focus({ preventScroll: true });
  }

  private closePicker() {
    this.mode = null;
    const active = document.activeElement;
    if (active instanceof HTMLElement && this.slotRows.includes(active as HTMLDivElement)) active.blur();
    this.picker.classList.remove('on');
  }

  /** L595: shared by click, Enter and Space on a focused row. */
  private activateSlot(i: number) {
    if (!this.mode) return;
    if (this.mode === 'save') {
      if (this.save(i)) this.game.hud.toast('SAVED', `${slotAccentName(this.activeSlot)} ${this.activeSlotLabel()} NOW ACTIVE · AUTOSAVE WRITES HERE`);
      else this.game.hud.toast('SAVE FAILED', 'storage unavailable');
    } else if (this.mode === 'load') {
      if (!this.loadSlot(i)) this.game.hud.toast(`${slotAccentName(i)} SLOT ${i + 1} EMPTY`, 'no save in that slot');
    } else this.wipe(i);
    this.closePicker();
  }

  /** L209/L473: flash the minimap edge and (if open) the Stats slot line in the active
   *  slot's accent (gold/teal/pink) — silent autosaves only, so no toast is needed.
   *  Restart the animation even if a previous flash is still running. L475: under
   *  `havocbay-reduce-motion`, hold a static accent ring instead of the pulse. */
  private flashSaved() {
    const accent = slotAccent(this.activeSlot);
    const reduced = (() => { try { const rm = localStorage.getItem('havocbay-reduce-motion'); return !!rm && rm !== '0' && rm !== 'false'; } catch { return false; } })();
    for (const el of [document.getElementById('minimap'), document.getElementById('stats-slot')]) {
      if (!el) continue;
      el.classList.remove('saved-flash', 'saved-static');
      el.style.setProperty('--save-accent', accent);
      if (reduced) { el.classList.add('saved-static'); continue; }
      void el.offsetWidth;
      el.classList.add('saved-flash');
    }
    this.flashT = 1.2;
  }

  private clearFlash() {
    this.flashT = 0;
    for (const el of [document.getElementById('minimap'), document.getElementById('stats-slot')]) {
      el?.classList.remove('saved-flash', 'saved-static');
    }
  }

  /** L206/L469/L470/L478/L480/L482/L484: F8-only hover/focus preview — player health + armor, time of day, saved district, saved vehicle (kind + HP % + PWR %),
   *  and GPS/radio state from readMeta, mirroring the slot row so preview and row agree. L484: prefixed with the same ☀/🌙 icon as the slot row. */
  private showSlotPreview(slot: number) {
    if (this.mode !== 'load') return;
    const meta = this.readMeta(slot);
    if (!meta) { this.pickerHint.textContent = `SLOT ${slot + 1} EMPTY · NO SAVE TO PREVIEW`; return; }
    // L597: vehicle HP is a separate span tinted red/amber like the L483 row vitals.
    this.pickerHint.innerHTML = '';
    this.pickerHint.append(document.createTextNode(
      `${meta.timeOfDay != null ? `${this.timeOfDayIcon(meta.timeOfDay)} ` : ''}SLOT ${slot + 1} PREVIEW · HP ${meta.health != null ? `${Math.round(meta.health)}%` : '?'}${meta.armor != null ? ` · ARM ${Math.round(meta.armor)}%` : ''} · ${meta.timeOfDay != null ? this.formatTimeOfDay(meta.timeOfDay) : '--:--'}${meta.district ? ` · ${meta.district}` : ''} · `));
    if (meta.vehicle) {
      this.pickerHint.append(document.createTextNode(meta.vehicle));
      if (meta.vehicleHealth != null) this.appendVehicleHealth(this.pickerHint, meta.vehicleHealth);
      if (meta.vehiclePower != null) this.pickerHint.append(document.createTextNode(` · PWR ${meta.vehiclePower}%`));
    } else this.pickerHint.append(document.createTextNode('ON FOOT'));
    this.pickerHint.append(document.createTextNode(` · ${meta.hasWaypoint ? 'GPS SET' : 'NO GPS'}${meta.radio ? ` · ${meta.radio}` : ''}`));
  }

  /** L597: vehicle HP span in the preview — red under 25%, amber under 50%, mirroring L483. */
  private appendVehicleHealth(hint: HTMLElement, value: number) {
    const span = document.createElement('span');
    span.className = `vital${value < 25 ? ' low' : value < 50 ? ' mid' : ''}`;
    span.textContent = ` ${value}% HP`;
    hint.append(span);
  }

  private hideSlotPreview() {
    if (this.mode === 'load') {
      this.pickerHint.textContent = 'LOADING MAKES THAT SLOT ACTIVE · EMPTY SLOTS DO NOTHING · ↑/↓ MOVE · ENTER/SPACE ON A ROW · ESC CANCELS';
    }
  }

  /** L483: separate HP/ARM span in the picker row — red under 25%, amber under 50%. */
  private appendVital(info: HTMLElement, label: 'HP' | 'ARM', value: number) {
    const span = document.createElement('span');
    span.className = `vital${value < 25 ? ' low' : value < 50 ? ' mid' : ''}`;
    span.textContent = ` · ${label} ${value}%`;
    info.append(span);
  }

  /** L213: day vs night icon, matching Gfx sun hours (6h sunrise, 18h sunset).
   *  L485: golden-hour saves get a dusk icon instead — 🌇 evening (16.5–18.5), 🌆 morning (5.5–6.5). */
  private timeOfDayIcon(t: number): string {
    const norm = ((t % 24) + 24) % 24;
    if (norm >= 16.5 && norm <= 18.5) return '🌇';
    if (norm >= 5.5 && norm <= 6.5) return '🌆';
    return norm < 6 || norm >= 18 ? '🌙' : '☀';
  }

  private formatTimeOfDay(t: number): string {
    const norm = ((t % 24) + 24) % 24;
    const h = Math.floor(norm);
    const m = Math.floor((norm - h) * 60);
    return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
  }

  /** Display-only metadata; null when the slot is empty or corrupt. */
  private readMeta(slot: number): { savedAt: number; cash: number; vehicle: string | null; vehicleHealth: number | null; vehiclePower: number | null; stars: number; health: number | null; armor: number | null; timeOfDay: number | null; district: string | null; hasWaypoint: boolean; waypointDistrict: string | null; radio: string | null } | null {
    let raw: string | null;
    try { raw = localStorage.getItem(slotKey(slot)); } catch { return null; }
    if (!raw) return null;
    try {
      const d = JSON.parse(raw) as Partial<SaveData>;
      if (!(d.v === 1 && isNum(d.savedAt) && isNum(d.cash))) return null;
      // Same heat->stars mapping as Wanted.refreshLevel (heat <= 0 is clean).
      const stars = isNum(d.wantedHeat) && d.wantedHeat > 0
        ? Math.max(1, Math.min(5, Math.floor(d.wantedHeat / 100 + 0.8)))
        : 0;
      const kind = d.vehicle && typeof d.vehicle.kind === 'string' && d.vehicle.kind in VEHICLE_SPECS
        ? d.vehicle.kind.toUpperCase().replace(/-/g, ' ')
        : null;
      let district: string | null = null;
      if (d.position && isNum(d.position.x) && isNum(d.position.z)) {
        try { district = this.game.city.districtAt(d.position.x, d.position.z).name || null; } catch { /* district unknown */ }
      }
      let waypointDistrict: string | null = null;
      if (d.waypoint && isNum(d.waypoint.x) && isNum(d.waypoint.z)) {
        try { waypointDistrict = this.game.city.districtAt(d.waypoint.x, d.waypoint.z).name || null; } catch { /* waypoint district unknown */ }
      }
      return {
        savedAt: d.savedAt, cash: d.cash, vehicle: kind,
        vehicleHealth: kind && d.vehicle && isNum(d.vehicle.health) ? clamp(Math.round(d.vehicle.health), 1, 100) : null,
        vehiclePower: kind && d.vehicle && isNum(d.vehicle.powerScale) ? clamp(Math.round(clamp(d.vehicle.powerScale, 0.1, 1) * 100), 10, 100) : null,
        stars,
        health: isNum(d.health) ? clamp(Math.round(d.health), 1, 100) : null,
        armor: isNum(d.armor) ? clamp(Math.round(d.armor), 0, 100) : null,
        timeOfDay: isNum(d.timeOfDay) ? d.timeOfDay : null,
        district,
        hasWaypoint: !!d.waypoint && isNum(d.waypoint.x) && isNum(d.waypoint.z),
        waypointDistrict,
        radio: isNum(d.radioStation) && d.radioStation >= 0 && d.radioStation <= 9 ? RADIO_NAMES[clamp(Math.round(d.radioStation), 0, 9)] : null,
      };
    } catch { return null; }
  }

  private persistActiveSlot() {
    try { localStorage.setItem(ACTIVE_KEY, String(this.activeSlot)); } catch { /* storage unavailable */ }
  }

  /** Whole seconds until the next autosave (0..SAVE_INTERVAL); pauses while the picker is open or dead. */
  autosaveSecondsRemaining(): number {
    return clamp(Math.ceil(SAVE_INTERVAL - this.timer), 0, SAVE_INTERVAL);
  }

  /** Human label for the slot autosave writes to, e.g. `SLOT 2`. */
  activeSlotLabel(): string {
    return `SLOT ${this.activeSlot + 1}`;
  }

  /** Deaths and saves counted by this system (restored from the loaded save). */
  sessionCounts(): { deaths: number; saves: number } {
    return { deaths: Math.max(0, Math.round(this.deaths)), saves: Math.max(0, Math.round(this.saves)) };
  }

  /** Deaths/saves gained since the current load (boot restore or F8 load); zero right after loading. */
  sinceLoadCounts(): { deaths: number; saves: number } {
    return {
      deaths: Math.max(0, Math.round(this.deaths) - Math.round(this.loadBaseline.deaths)),
      saves: Math.max(0, Math.round(this.saves) - Math.round(this.loadBaseline.saves)),
    };
  }

  /** Persist a snapshot to a slot (defaults to the active slot); false if storage is unavailable. */
  save(slot = this.activeSlot) {
    try {
      const g = this.game, p = g.player, w = (g as any).weapons;
      const enc = (arr: number[] | undefined) => arr ? arr.map((n) => (Number.isFinite(n) ? Math.max(0, Math.round(n)) : null)) : [];
      const lim = City.EXTENT + City.ROAD / 2;
      const data: SaveData = {
        v: 1,
        savedAt: Date.now(),
        cash: Math.round(p.cash),
        health: clamp(Math.round(p.health), 1, 100),
        armor: clamp(Math.round(p.armor), 0, 100),
        position: { x: p.position.x, y: p.position.y, z: p.position.z },
        facing: p.facing,
        timeOfDay: ((g.gfx.timeOfDay % 24) + 24) % 24,
        weapon: w ? clamp(Math.round(w.current), 0, WEAPONS.length - 1) : 1,
        ammo: enc(w?.ammo as number[] | undefined),
        reserve: enc(w?.reserve as number[] | undefined),
        stats: { playtime: Math.round(this.playtime), cashEarned: Math.round(this.cashEarned), deaths: this.deaths, saves: this.saves + 1 },
        vehicle: p.vehicle && !p.vehicle.destroyed && p.vehicle.kind in VEHICLE_SPECS
          ? {
              kind: p.vehicle.kind,
              health: clamp(Math.round(p.vehicle.health), 1, 100),
              color: p.vehicle.bodyMat?.color.getHex(),
              yaw: p.vehicle.yaw,
              position: { x: p.vehicle.position.x, y: p.vehicle.position.y, z: p.vehicle.position.z },
              powerScale: isNum((p.vehicle as any).powerScale)
                ? Math.round(clamp((p.vehicle as any).powerScale, 0.1, 1) * 100) / 100
                : undefined,
            }
          : null,
        wantedHeat: clamp(Math.round(g.wanted?.heat ?? 0), 0, 599),
        outfit: (g as any).wardrobe?.exportState?.(),
        waypoint: (() => {
          const wp = (g as any).waypoint as { x?: unknown; z?: unknown; run?: boolean } | undefined;
          return wp && !wp.run && /* the way inside a job: the job itself is not saved */ isNum(wp.x) && isNum(wp.z)
            ? { x: clamp(wp.x, -lim, lim), z: clamp(wp.z, -lim, lim) }
            : null;
        })(),
        radioStation: isNum((g as any).audio?.radio?.stationIndex)
          ? clamp(Math.round((g as any).audio.radio.stationIndex), 0, 9)
          : undefined,
      };
      localStorage.setItem(slotKey(slot), JSON.stringify(data));
      this.timer = 0;
      this.saves = data.stats.saves;
      this.activeSlot = slot;
      this.persistActiveSlot();
      return true;
    } catch { return false; } // storage unavailable: keep playing
  }

  /** Restore one slot on demand (F8 picker); false when empty/corrupt or while dead. */
  loadSlot(slot: number): boolean {
    if (!this.game.started || this.game.dead || slot < 0 || slot >= SLOT_COUNT) return false;
    let key = slotKey(slot);
    let raw: string | null;
    try { raw = localStorage.getItem(key); } catch { return false; }
    if (!raw && slot === 0) { key = KEY; try { raw = localStorage.getItem(key); } catch { return false; } }
    if (!raw) return false;
    const d = this.parse(raw);
    if (!d) { try { localStorage.removeItem(key); } catch { /* ignore */ } return false; }
    this.activeSlot = slot;
    this.persistActiveSlot();
    this.timer = 0;
    this.apply(d, true);
    return true;
  }

  private load(): boolean {
    // Active slot first; the pre-slots legacy key only resurrects for slot 1.
    let key = slotKey(this.activeSlot);
    let raw: string | null;
    try { raw = localStorage.getItem(key); } catch { return false; }
    if (!raw && this.activeSlot === 0) { key = KEY; try { raw = localStorage.getItem(key); } catch { return false; } }
    if (!raw) return false;
    const d = this.parse(raw);
    if (!d) { try { localStorage.removeItem(key); } catch { /* ignore */ } return false; }
    this.apply(d);
    return true;
  }

  private parse(raw: string): SaveData | null {
    try {
      const d = JSON.parse(raw) as Partial<SaveData>;
      if (d.v !== 1 || !isNum(d.cash) || !d.position || !isNum(d.position.x) || !isNum(d.position.z) || !isNum(d.timeOfDay)) return null;
      return d as SaveData;
    } catch { return null; }
  }

  private apply(d: SaveData, viaPicker = false) {
    const g = this.game, p = g.player;
    if (p.vehicle) { p.exit(); g.bus.emit('playerExitVehicle', { vehicle: p.vehicle }); }
    const lim = City.EXTENT + City.ROAD / 2;
    p.teleport(new THREE.Vector3(clamp(d.position.x, -lim, lim), isNum(d.position.y) ? d.position.y : 0.1, clamp(d.position.z, -lim, lim)));
    p.facing = isNum(d.facing) ? d.facing : 0;
    p.cash = Math.max(0, Math.round(d.cash));
    if (isNum(d.health)) p.health = clamp(d.health, 1, 100);
    if (isNum(d.armor)) p.armor = clamp(d.armor, 0, 100);
    g.gfx.timeOfDay = ((d.timeOfDay % 24) + 24) % 24;
    const w = (g as any).weapons;
    if (w && Array.isArray(d.ammo) && Array.isArray(d.reserve)) {
      const restore = (src: unknown[], dst: number[]) => {
        for (let i = 0; i < dst.length && i < src.length; i++) {
          const v = src[i];
          if (v === null) dst[i] = Infinity;
          else if (isNum(v)) dst[i] = Math.max(0, Math.round(v));
        }
      };
      restore(d.ammo, w.ammo as number[]);
      restore(d.reserve, w.reserve as number[]);
      if (isNum(d.weapon)) w.current = clamp(Math.round(d.weapon), 0, WEAPONS.length - 1);
    }
    if (d.stats && isNum(d.stats.playtime)) this.playtime = d.stats.playtime;
    if (d.stats && isNum(d.stats.cashEarned)) this.cashEarned = d.stats.cashEarned;
    if (d.stats && isNum(d.stats.deaths)) this.deaths = d.stats.deaths;
    if (d.stats && isNum(d.stats.saves)) this.saves = d.stats.saves;
    this.loadBaseline = { deaths: Math.max(0, Math.round(this.deaths)), saves: Math.max(0, Math.round(this.saves)) };
    // Wanted heat: reset first so addHeat derives the star level from the saved value alone.
    const wanted = g.wanted;
    if (wanted && isNum(d.wantedHeat)) {
      const heat = clamp(Math.round(d.wantedHeat), 0, 599);
      wanted.heat = 0;
      if (heat > 0) wanted.addHeat(heat);
    }
    // Wardrobe: owned outfits + worn look travel with the slot.
    if (d.outfit) (g as any).wardrobe?.importState?.(d.outfit);
    // Restore GPS navigation: a fresh object so Gps rebuilds its route next frame.
    if (d.waypoint && isNum(d.waypoint.x) && isNum(d.waypoint.z)) {
      (g as any).waypoint = { x: clamp(d.waypoint.x, -lim, lim), z: clamp(d.waypoint.z, -lim, lim) };
    }
    // Restore the radio station (only when different, so no spurious static/widget flash).
    const radio = (g as any).audio?.radio;
    if (radio && isNum(d.radioStation) && d.radioStation >= 0 && d.radioStation <= 9 && radio.stationIndex !== d.radioStation) {
      radio.setStation(Math.round(d.radioStation));
    }
    // Respawn in the saved vehicle kind, but only if the spec still exists and the spot is free.
    let restoredVehicle = false;
    if (d.vehicle && typeof d.vehicle.kind === 'string' && d.vehicle.kind in VEHICLE_SPECS && isNum(d.vehicle.health)) {
      const vp = d.vehicle.position && isNum(d.vehicle.position.x) && isNum(d.vehicle.position.z)
        ? new THREE.Vector3(clamp(d.vehicle.position.x, -lim, lim), isNum(d.vehicle.position.y) ? d.vehicle.position.y : 0.9, clamp(d.vehicle.position.z, -lim, lim))
        : new THREE.Vector3(clamp(d.position.x, -lim, lim), 0.9, clamp(d.position.z, -lim, lim));
      if (!g.vehicles.some((v) => v.position.distanceTo(vp) < 4)) {
        const v = g.spawnVehicle(d.vehicle.kind, vp, isNum(d.vehicle.yaw) ? d.vehicle.yaw : 0, isNum(d.vehicle.color) ? d.vehicle.color : undefined);
        v.health = clamp(Math.round(d.vehicle.health), 1, 100);
        if (isNum(d.vehicle.powerScale)) (v as any).powerScale = clamp(d.vehicle.powerScale, 0.1, 1);
        v.input.handbrake = false;
        p.enter(v);
        restoredVehicle = true;
      }
    }
    const when = new Date(isNum(d.savedAt) ? d.savedAt : 0).toLocaleTimeString();
    const parts = [`${slotAccentName(this.activeSlot)} ${this.activeSlotLabel()}`];
    if (restoredVehicle && d.vehicle) parts.push(viaPicker && isNum(d.vehicle.health) ? `${d.vehicle.kind} ${clamp(Math.round(d.vehicle.health), 1, 100)}% HP${isNum(d.vehicle.powerScale) ? ` · PWR ${clamp(Math.round(clamp(d.vehicle.powerScale, 0.1, 1) * 100), 10, 100)}%` : ''}` : d.vehicle.kind);
    if (viaPicker) {
      parts.push(`$${Math.max(0, Math.round(p.cash)).toLocaleString()}`);
      try { parts.push(g.city.districtAt(p.position.x, p.position.z).name); } catch { /* district unknown */ }
      if (isNum(d.wantedHeat) && d.wantedHeat > 0) parts.push('★'.repeat(Math.max(1, Math.min(5, Math.floor(d.wantedHeat / 100 + 0.8)))));
    }
    parts.push(when);
    // L486: F8 picker loads only — confirm the restored time of day up front (dusk icons included via timeOfDayIcon).
    const prefix = viaPicker && isNum(d.timeOfDay) ? `${this.timeOfDayIcon(d.timeOfDay)} ` : '';
    g.hud.toast('SAVE RESTORED', prefix + parts.join(' · '));
  }

  private wipe(slot: number) {
    try {
      localStorage.removeItem(slotKey(slot));
      // Slot 1 predates slots: drop the legacy copy too, or it would resurrect on boot.
      if (slot === 0) localStorage.removeItem(KEY);
    } catch { /* ignore */ }
    if (slot === this.activeSlot) this.timer = 0;
    this.game.hud.toast(`${slotAccentName(slot)} SLOT ${slot + 1} WIPED`, slot === this.activeSlot ? 'next autosave starts fresh' : 'other slots untouched');
  }

  update(dt: number) {
    if (this.flashT > 0 && (this.flashT -= dt) <= 0) this.clearFlash();
    const g = this.game;
    if (!this.loaded) {
      // One frame in, so weapons/HUD exist; wait briefly only if weapons are not registered yet.
      if ((g as any).weapons || g.frame > 4) { this.load(); this.loaded = true; }
      else if (++this.loadRetries >= 4) { this.loaded = true; }
      return;
    }
    if (g.input.pressed('F7')) {
      if (this.mode) this.closePicker();
      else if (g.started && !g.dead) this.openPicker('save');
    }
    if (g.input.pressed('F6')) {
      if (this.mode) this.closePicker(); // second F6 (or any F6 while picking) cancels the confirm
      else if (g.started && !g.dead) this.openPicker('wipe');
    }
    if (g.input.pressed('F8')) {
      if (this.mode) this.closePicker();
      else if (g.started && !g.dead) this.openPicker('load');
    }
    if (g.input.pressed('Escape') && this.mode) this.closePicker();
    if (this.mode || !g.started || g.dead) return;
    this.playtime += dt;
    this.timer += dt;
    // seam (docs/MULTIPLAYER.md 5.6): online play never autosaves into single-player slots; game.net is absent offline
    if (this.timer >= SAVE_INTERVAL) { this.timer = 0; if (!(g as any).net?.online && this.save()) this.flashSaved(); }
  }
}

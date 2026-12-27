import * as THREE from 'three';
import type { Game, System } from '../core/Game';
import { City } from '../world/City';

/** Pause / settings menu. `Escape` toggles it (a pointer-lock exit opens it via
 *  `pointerlockchange`, since browsers swallow that Escape), freezing the game at
 *  `timeScale = 0.0001` and restoring the previous scale on close.
 *  Volume sliders call `audio.setVolume`, quality buttons `gfx.setQuality`,
 *  the time slider sets `gfx.timeOfDay`, weather buttons `weather.setWeather`. */

const QUALITIES = ['low', 'medium', 'high', 'ultra'] as const;
const WEATHERS = ['clear', 'overcast', 'rain', 'storm', 'fog'] as const;
const BUSES: [string, string][] = [
  ['master', 'MASTER'], ['sfx', 'SFX'], ['music', 'MUSIC'], ['ambience', 'AMBIENCE'],
];
const QUALITY_KEY = 'havocbay-pause-quality';
const SENS_KEY = 'havocbay-pause-sensitivity';
const INVERT_KEY = 'havocbay-pause-invert-y';
const INVERT_X_KEY = 'havocbay-pause-invert-x';
const SENS_MIN = 0.2;
const SENS_MAX = 3;
const VOL_LOW = 0.05;
const VOL_HIGH = 0.95;
const SAVE_KEYS = ['havocbay-save-v1', 'havocbay-save-v1-slot1', 'havocbay-save-v1-slot2', 'havocbay-save-v1-slot3', 'havocbay-save-active-slot'];

const fmtClock = (h: number) =>
  `${String(Math.floor(h) % 24).padStart(2, '0')}:${String(Math.floor((h % 1) * 60)).padStart(2, '0')}`;

/** Station names by radio index (0 = off, 1..9), mirroring STATIONS in src/audio/Radio.ts and Save.ts (L58). */
const RADIO_NAMES = ['RADIO OFF', 'LOWTIDE', 'NEON FM', 'FUNKTION', 'COSTA BRISA', 'ISLAND PULSE', 'REDLINE 97', 'AFTERGLOW', 'BACKBEAT 91', 'SMOKE & KEYS'];
const RADIO_STORE_KEY = 'hb_radio_v1';
const PROP_KEY = 'havocbay-properties-v1';
/** Safehouse prices per id — mirrors the defs in Properties.ts / PROP_INFO in Stats.ts (persisted data stores ids only). */
const PROP_PRICES: Record<string, number> = {
  crown: 2500, neon: 2000, midtown: 1500, docks: 1200, suburbs: 1000, beach: 1800,
};

function radioStationName(game: Game): string {
  const live = (game as any).audio?.radio?.stationIndex;
  let idx = typeof live === 'number' && Number.isFinite(live) ? live : NaN;
  if (!Number.isFinite(idx)) {
    try { idx = parseInt(localStorage.getItem(RADIO_STORE_KEY) ?? '', 10); } catch { /* storage unavailable */ }
  }
  if (!Number.isFinite(idx)) return 'RADIO OFF';
  return RADIO_NAMES[Math.min(RADIO_NAMES.length - 1, Math.max(0, Math.round(idx)))] ?? 'RADIO OFF';
}

/** L733: owned safehouse count + L333 invested total (base price + 2x-price upgrade cost if upgraded), '' when none owned. */
function propertiesLine(): string {
  let d: { owned?: unknown; upgrades?: unknown } | null = null;
  try { d = JSON.parse(localStorage.getItem(PROP_KEY) ?? 'null') as { owned?: unknown; upgrades?: unknown } | null; } catch { /* corrupted storage: omit */ }
  const owned: string[] = [];
  if (d && Array.isArray(d.owned)) for (const id of d.owned) if (typeof id === 'string' && id in PROP_PRICES && !owned.includes(id)) owned.push(id);
  if (!owned.length) return '';
  const upgraded = new Set<string>();
  if (d && Array.isArray(d.upgrades)) for (const id of d.upgrades) if (typeof id === 'string' && owned.includes(id)) upgraded.add(id);
  const invested = owned.reduce((sum, id) => sum + PROP_PRICES[id] + (upgraded.has(id) ? PROP_PRICES[id] * 2 : 0), 0);
  return `<span class="sum-sep">·</span><span class="sum-props">SAFEHOUSES ${owned.length}/${Object.keys(PROP_PRICES).length} · INVESTED $${invested.toLocaleString()}</span>`;
}

export class PauseMenu implements System {
  private root: HTMLDivElement;
  private openFlag = false;
  private lastVitalsKey = '';
  private prevTimeScale = 1;
  private wasLocked = false;
  private wipeArmTimer = 0;
  private volumeZone = new Map<string, 'low' | 'high' | 'mid'>();

  constructor(private game: Game) {
    (game as any).pauseMenu = this;
    this.restoreQuality();
    this.restoreSensitivity();
    this.restoreInvertY();
    this.restoreInvertX();
    this.root = document.createElement('div');
    this.root.id = 'pause-menu';
    this.root.innerHTML = `
      <div id="pause-panel">
        <div id="pause-title">PAUSED</div>
        <div id="pause-summary" aria-live="polite"></div>
        <button id="pause-resume" type="button">RESUME</button>
        <div class="pause-sec">VOLUME</div>
        <div class="pause-btns"><button id="pause-mute" type="button">UNMUTE</button></div>
        ${BUSES.map(([key, label]) => `
          <label class="pause-row"><span>${label}</span>
            <input type="range" min="0" max="1" step="0.05" data-bus="${key}" aria-label="${label} volume"><b data-bus-label="${key}"></b>
          </label>`).join('')}
        <div class="pause-sec">GRAPHICS QUALITY</div>
        <div class="pause-btns" id="pause-quality">
          ${QUALITIES.map((q) => `<button type="button" data-q="${q}">${q.toUpperCase()}</button>`).join('')}
        </div>
        <div class="pause-sec">TIME OF DAY &nbsp;<span id="pause-clock"></span></div>
        <input id="pause-time" type="range" min="0" max="23.95" step="0.05" aria-label="Time of day">
        <div class="pause-sec">WEATHER</div>
        <div class="pause-btns" id="pause-weather">
          ${WEATHERS.map((w) => `<button type="button" data-w="${w}">${w.toUpperCase()}</button>`).join('')}
        </div>
        <div class="pause-sec">MOUSE LOOK</div>
        <label class="pause-row"><span>SENSITIVITY</span>
          <input id="pause-sensitivity" type="range" min="${SENS_MIN}" max="${SENS_MAX}" step="0.05" aria-label="Mouse look sensitivity"><b id="pause-sensitivity-label"></b>
        </label>
        <label class="pause-row pause-check"><span>INVERT Y</span>
          <input id="pause-invert-y" type="checkbox" aria-label="Invert vertical mouse look"><b id="pause-invert-y-label"></b>
        </label>
        <label class="pause-row pause-check"><span>INVERT X</span>
          <input id="pause-invert-x" type="checkbox" aria-label="Invert horizontal mouse look"><b id="pause-invert-x-label"></b>
        </label>
        <div class="pause-sec">INTERFACE</div>
        <label class="pause-row pause-check"><span>HIDE BEST</span>
          <input id="pause-hide-best" type="checkbox" aria-label="Hide idle all-time best"><b id="pause-hide-best-label"></b>
        </label>
        <div class="pause-btns">
          <button id="pause-feed" type="button">DEV FEED: AUTO</button>
          <button id="pause-showctl" type="button">SHOW CONTROLS</button>
        </div>
        <div class="pause-sec">CONTROLS</div>
        <div id="pause-controls">
          <div><b>WASD</b> move / drive &nbsp;·&nbsp; <b>MOUSE</b> look &nbsp;·&nbsp; <b>RMB</b> aim &nbsp;·&nbsp; <b>LMB</b> fire &nbsp;·&nbsp; <b>G</b> grenade</div>
          <div><b>F</b> enter / exit &nbsp;·&nbsp; <b>SPACE</b> jump / handbrake &nbsp;·&nbsp; <b>SHIFT</b> sprint / nitro &nbsp;·&nbsp; <b>V</b> kick</div>
          <div><b>1–6</b> weapons &nbsp;·&nbsp; <b>HOLD Q</b> wheel &nbsp;·&nbsp; <b>R</b> reload &nbsp;·&nbsp; <b>Q/E</b> radio &nbsp;·&nbsp; <b>H</b> horn</div>
          <div><b>TAB</b> map &nbsp;·&nbsp; <b>↑ / Z</b> phone &nbsp;·&nbsp; <b>O</b> weather &nbsp;·&nbsp; <b>T</b> time-lapse &nbsp;·&nbsp; <b>M</b> mute &nbsp;·&nbsp; <b>P</b> records</div>
          <div><b>F1</b> hold: controls &nbsp;·&nbsp; <b>F2</b> autopilot &nbsp;·&nbsp; <b>F3</b> dev feed</div>
          <div><b>ESC</b> pause &nbsp;·&nbsp; <b>F5</b> photo mode &nbsp;·&nbsp; <b>&#96;</b> cheats &nbsp;·&nbsp; <b>F6/F7</b> wipe / save</div>
        </div>
        <div class="pause-btns">
          <button id="pause-respawn" type="button">RESPAWN</button>
          <button id="pause-wipe" type="button">WIPE SAVE</button>
        </div>
        <div id="pause-hint">ESC OR RESUME TO PLAY</div>
      </div>`;
    (document.getElementById('ui') ?? document.body).appendChild(this.root);
    const style = document.createElement('style');
    style.textContent = `
      #pause-menu { position:absolute; inset:0; display:none; align-items:center; justify-content:center;
        background:rgba(3,6,10,.62); pointer-events:auto; z-index:50; }
      #pause-menu.on { display:flex; }
      #pause-panel { width:min(560px,92vw); max-height:92vh; overflow-y:auto; background:linear-gradient(180deg,rgba(10,16,24,.94),rgba(6,10,16,.94)); backdrop-filter:blur(8px);
        border:1px solid rgba(120,200,255,.35); border-radius:12px; box-shadow:0 20px 70px rgba(0,0,0,.65); padding:18px 20px 14px;
        color:#dff6ff; text-shadow:none; box-sizing:border-box; }
      #pause-title { font-family:'Bebas Neue'; font-size:44px; letter-spacing:8px; line-height:1; background:linear-gradient(180deg,#fff 20%,#ffb347 60%,#ff3d6e); -webkit-background-clip:text; color:transparent; }
      #pause-panel button { font-family:'Bebas Neue'; font-size:20px; letter-spacing:2px; color:#dff6ff; cursor:pointer;
        background:rgba(120,200,255,.08); border:1px solid rgba(120,200,255,.4); border-radius:8px; padding:8px 14px; }
      #pause-panel button:hover { background:rgba(255,212,90,.18); border-color:#ffd25a; color:#fff; }
      #pause-panel button.active { background:rgba(255,212,90,.25); border-color:#ffd25a; color:#ffe27a; }
      #pause-panel button.danger { border-color:rgba(255,90,90,.55); color:#ffb3b3; }
      #pause-panel button.danger.armed { background:rgba(255,60,60,.35); border-color:#ff5a5a; color:#fff; }
      #pause-summary { margin-top:8px; font-size:19px; letter-spacing:2px; display:flex; gap:10px; flex-wrap:wrap; align-items:baseline; }
      #pause-summary .sum-cash { color:#7dff8a; font-weight:700; }
      #pause-summary .sum-stars { color:#ffd25a; letter-spacing:2px; }
      #pause-summary .sum-good { color:#7dff8a; font-weight:700; }
      #pause-summary .sum-mid { color:#ffd25a; font-weight:700; }
      #pause-summary .sum-low { color:#ff5a5a; font-weight:700; }
      #pause-summary .sum-empty { color:#8fa8b8; font-weight:700; }
      #pause-summary .sum-radio { color:#ffe27a; letter-spacing:2px; }
      #pause-summary .sum-props { color:#ffd25a; font-weight:700; letter-spacing:2px; }
      #pause-summary .sum-district { color:#9ad6ff; letter-spacing:2px; }
      #pause-summary .sum-coords { color:#bfe6ff; letter-spacing:1px; font-variant-numeric:tabular-nums; opacity:.85; }
      #pause-summary .sum-reset { color:#ff9a9a; font-weight:700; }
      #pause-summary .sum-death { color:#ff9a9a; font-weight:700; }
      #pause-summary .sum-vital { display:inline-flex; align-items:center; gap:6px; }
      #pause-summary .sum-vital-bar { display:inline-block; width:56px; height:6px; flex:none; vertical-align:middle;
        border:1px solid rgba(223,246,255,.45); border-radius:3px; background:rgba(255,255,255,.08); overflow:hidden; }
      #pause-summary .sum-vital-bar i { display:block; height:100%; border-radius:2px; }
      #pause-summary .sum-vital-bar.sum-good i { background:#7dff8a; }
      #pause-summary .sum-vital-bar.sum-mid i { background:#ffd25a; }
      #pause-summary .sum-vital-bar.sum-low i { background:#ff5a5a; }
      #pause-summary .sum-vital-bar.sum-empty i { background:transparent; }
      #pause-summary .sum-pulse { animation:pause-vital-pulse .9s ease-in-out infinite; }
      @keyframes pause-vital-pulse { 0%,100% { opacity:1; color:#ff5a5a; } 50% { opacity:.45; color:#ff2a2a; } }
      #pause-summary .sum-sep { opacity:.35; }
      #pause-resume { width:100%; font-size:26px; padding:10px; margin:12px 0 4px; }
      .pause-sec { font-size:13px; font-weight:700; letter-spacing:3px; opacity:.6; margin:16px 0 8px; }
      .pause-row { display:flex; align-items:center; gap:12px; font-size:15px; font-weight:700; letter-spacing:1px; }
      .pause-row span { width:84px; flex:none; }
      .pause-row b { width:44px; text-align:right; font-variant-numeric:tabular-nums; }
      .pause-row input, #pause-time { flex:1; accent-color:#ffd25a; cursor:pointer; }
      .pause-check input { flex:none; width:18px; height:18px; }
      #pause-time { width:100%; }
      .pause-btns { display:flex; gap:8px; flex-wrap:wrap; }
      .pause-btns button { flex:1 1 auto; }
      #pause-controls { font-size:14.5px; line-height:1.8; opacity:.9; }
      #pause-controls b { color:#ffe27a; }
      #pause-hint { margin-top:14px; font-size:12px; letter-spacing:3px; opacity:.55; text-align:center; }`;
    document.head.appendChild(style);

    this.root.querySelector('#pause-resume')!.addEventListener('click', () => this.close());
    const feedBtn = this.root.querySelector<HTMLButtonElement>('#pause-feed')!;
    feedBtn.addEventListener('click', () => { (this.game.hud as any).cycleFeed(); feedBtn.textContent = `DEV FEED: ${(this.game.hud as any).feedLabel}`; });
    this.root.querySelector('#pause-showctl')!.addEventListener('click', () => { (this.game.hud as any).showControls(10); this.close(); });
    this.root.querySelector('#pause-respawn')!.addEventListener('click', () => this.respawn());
    const wipeBtn = this.root.querySelector<HTMLButtonElement>('#pause-wipe')!;
    wipeBtn.addEventListener('click', () => this.onWipe(wipeBtn));
    this.root.querySelector<HTMLButtonElement>('#pause-mute')!.addEventListener('click', () => {
      const audio = (this.game as any).audio;
      if (typeof audio?.toggleMute === 'function') {
        const result = audio.toggleMute();
        this.syncMute();
        const muted = typeof result === 'boolean' ? result : !!audio.muted;
        this.game.hud.toast(muted ? 'MUTED' : 'UNMUTED', muted ? 'sound off' : 'sound on');
      } else {
        this.syncMute();
      }
    });
    this.root.querySelectorAll<HTMLInputElement>('input[data-bus]').forEach((input) => {
      input.addEventListener('input', () => this.setVolume(input.dataset.bus!, input.valueAsNumber));
    });
    this.root.querySelectorAll<HTMLButtonElement>('#pause-quality button').forEach((btn) => {
      btn.addEventListener('click', () => this.setQuality(btn.dataset.q!));
    });
    this.root.querySelectorAll<HTMLButtonElement>('#pause-weather button').forEach((btn) => {
      btn.addEventListener('click', () => this.setWeather(btn.dataset.w!));
    });
    this.root.querySelector<HTMLInputElement>('#pause-sensitivity')!.addEventListener('input', (e) => {
      this.setSensitivity((e.target as HTMLInputElement).valueAsNumber);
    });
    this.root.querySelector<HTMLInputElement>('#pause-invert-y')!.addEventListener('change', (e) => {
      this.setInvertY((e.target as HTMLInputElement).checked);
    });
    this.root.querySelector<HTMLInputElement>('#pause-invert-x')!.addEventListener('change', (e) => {
      this.setInvertX((e.target as HTMLInputElement).checked);
    });
    this.root.querySelector<HTMLInputElement>('#pause-hide-best')!.addEventListener('change', (e) => {
      this.setHideBest((e.target as HTMLInputElement).checked);
    });
    this.root.querySelector<HTMLInputElement>('#pause-time')!.addEventListener('input', (e) => {
      this.game.gfx.timeOfDay = (e.target as HTMLInputElement).valueAsNumber;
      this.syncClock();
      this.syncSummary();
    });

    // Capture-phase: while paused, game keys must not leak to Input / systems.
    window.addEventListener('keydown', (e) => {
      if (e.code !== 'Escape' || e.repeat) return;
      if (this.openFlag) { e.preventDefault(); e.stopPropagation(); this.close(); return; }
      if (this.game.input.locked) return; // browser is about to unlock; pointerlockchange opens us
      if (!this.canOpen()) return; // let Save's picker / others see Escape
      e.preventDefault(); e.stopPropagation();
      this.open();
    }, true);
    document.addEventListener('pointerlockchange', () => {
      const locked = this.game.input.locked;
      if (this.wasLocked && !locked && !this.openFlag) this.open();
      this.wasLocked = locked;
    });
  }

  private autoStamp = 0;
  get isOpen() { return this.openFlag; }

  private canOpen() {
    const g = this.game;
    return g.started && !g.dead && !(g as any).chat?.isOpen && !(g as any).photoMode?.active && !(g as any).save?.mode
      && !(g as any).wardrobe?.isOpen && !(g as any).gunShop?.isOpen;
  }

  private open() {
    // stream / demo page (?auto): a stray Escape or lost pointer lock must not freeze the broadcast - resume by itself
    if (new URLSearchParams(location.search).has('auto')) {
      const stamp = (this.autoStamp = performance.now());
      const bump = () => { this.autoStamp = performance.now(); };
      this.root.addEventListener('pointermove', bump, { passive: true }); this.root.addEventListener('pointerdown', bump, { passive: true });
      const tick = () => {
        if (!this.openFlag) { this.root.removeEventListener('pointermove', bump); this.root.removeEventListener('pointerdown', bump); return; }
        if (performance.now() - this.autoStamp > 20000) { this.root.removeEventListener('pointermove', bump); this.root.removeEventListener('pointerdown', bump); this.close(); return; }
        setTimeout(tick, 1000);
      };
      void stamp; setTimeout(tick, 1000);
    }
    if (this.openFlag || !this.canOpen()) return;
    if ((this.game.hud as any).openSheet?.()) return; // play UI (src/ui/play/PlaySheet.ts) has its own touch sheet
    this.openFlag = true;
    this.prevTimeScale = this.game.timeScale;
    this.game.timeScale = 0.0001;
    this.wasLocked = this.game.input.locked || this.wasLocked; // Esc-from-lock opens after unlock
    if (this.game.input.locked) { try { document.exitPointerLock(); } catch { /* already unlocked */ } }
    this.syncAll();
    this.root.classList.add('on');
  }

  private close() {
    if (!this.openFlag) return;
    this.openFlag = false;
    this.disarmWipe();
    this.game.timeScale = this.prevTimeScale;
    this.root.classList.remove('on');
    if (this.wasLocked) {
      const canvas = document.querySelector<HTMLCanvasElement>('canvas#game');
      try {
        const p = canvas?.requestPointerLock() as unknown as Promise<void> | undefined;
        p?.catch?.(() => { /* re-lock needs a fresh canvas click */ });
      } catch { /* ignore */ }
    }
    this.wasLocked = false;
  }

  private syncMute() {
    const btn = this.root.querySelector<HTMLButtonElement>('#pause-mute');
    if (!btn) return;
    const muted = !!(this.game as any).audio?.muted;
    btn.textContent = muted ? 'UNMUTE (M)' : 'MUTE (M)';
    btn.classList.toggle('active', muted);
  }

  private syncAll() {
    this.syncMute();
    const audio = (this.game as any).audio;
    this.root.querySelectorAll<HTMLInputElement>('input[data-bus]').forEach((input) => {
      const v = typeof audio?.getVolume === 'function' ? Number(audio.getVolume(input.dataset.bus!)) : 0.8;
      input.value = String(Number.isFinite(v) ? v : 0.8);
      const label = this.root.querySelector<HTMLElement>(`[data-bus-label="${input.dataset.bus}"]`);
      if (label) label.textContent = `${Math.round((Number.isFinite(v) ? v : 0.8) * 100)}%`;
      const cur = Math.min(1, Math.max(0, Number.isFinite(v) ? v : 0.8));
      this.volumeZone.set(input.dataset.bus!, cur <= VOL_LOW ? 'low' : cur >= VOL_HIGH ? 'high' : 'mid');
    });
    this.syncSensitivity();
    this.syncInvertY();
    this.syncInvertX();
    this.syncHideBest();
    this.markActive('#pause-quality button', 'q', (this.game.gfx as any).quality ?? 'ultra');
    this.markActive('#pause-weather button', 'w', (this.game as any).weather?.name ?? 'clear');
    const time = this.root.querySelector<HTMLInputElement>('#pause-time')!;
    time.value = String(this.game.gfx.timeOfDay % 24);
    this.syncClock();
    this.syncSummary();
  }

  private syncSummary() {
    const el = this.root.querySelector<HTMLElement>('#pause-summary');
    if (!el) return;
    const g = this.game;
    const cash = Math.max(0, Math.floor(g.player.cash));
    const stars = Math.min(5, Math.max(0, Math.floor((g as any).wanted?.level ?? 0)));
    const v = g.player.vehicle;
    const vehicle = v ? `${v.spec.name} · ${Math.round(Math.abs(v.speed) * 3.6)} km/h` : 'ON FOOT';
    const hp = Math.min(100, Math.max(0, Math.round(g.player.health)));
    const ar = Math.min(100, Math.max(0, Math.round(g.player.armor)));
    this.lastVitalsKey = `${hp}:${ar}:${radioStationName(g)}`;
    const vitals = (value: number, label: string) => {
      const cls = value === 0 && label === 'ARMOR' ? 'sum-empty' : value >= 50 ? 'sum-good' : value >= 25 ? 'sum-mid' : 'sum-low';
      const pulse = value < 25 ? ' sum-pulse' : '';
      return `<span class="sum-vital"><span class="${cls}${pulse}">${label} ${value}%</span>` +
        `<span class="sum-vital-bar ${cls}${pulse}" title="${label} ${value}%"><i style="width:${value}%"></i></span></span>`;
    };
    let district = '';
    try { district = g.city.districtAt(g.player.position.x, g.player.position.z).name; } catch { /* district unknown */ }
    const px = Math.round(g.player.position.x), pz = Math.round(g.player.position.z);
    const coords = Number.isFinite(px) && Number.isFinite(pz)
      ? `<span class="sum-sep">·</span><span class="sum-coords">X ${px}, Z ${pz}</span><span class="sum-sep">·</span>` : '';
    const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    const death = (() => {
      const d = (g as any).stats?.lastDeathInfo?.() as { cause: string; at: number; district?: string } | null | undefined;
      if (!d || typeof d.cause !== 'string' || !d.cause || !Number.isFinite(d.at)) return '';
      const where = d.district ? ` · ${esc(d.district).toUpperCase()}` : '';
      const dt = new Date(d.at);
      const pad = (n: number) => String(n).padStart(2, '0');
      return `<span class="sum-sep">·</span><span class="sum-death">LAST DEATH — ${esc(d.cause).toUpperCase()}${where} · ${pad(dt.getHours())}:${pad(dt.getMinutes())}</span>`;
    })();
    el.innerHTML = `<span class="sum-cash">$${cash.toLocaleString()}</span><span class="sum-sep">·</span>` +
      `<span class="sum-stars">${'★'.repeat(stars)}${'☆'.repeat(5 - stars)}</span><span class="sum-sep">·</span>` +
      vitals(hp, 'HP') + `<span class="sum-sep">·</span>` + vitals(ar, 'ARMOR') + `<span class="sum-sep">·</span>` +
      `<span>${vehicle}</span><span class="sum-sep">·</span>` +
      (district ? `<span class="sum-district">${district.toUpperCase()}</span><span class="sum-sep">·</span>` : '') +
      coords +
      `<span>${fmtClock(g.gfx.timeOfDay)}</span><span class="sum-sep">·</span>` +
      `<span class="sum-radio">${esc(radioStationName(g))}</span>` + propertiesLine() + death +
      (() => { const note = (g as any).stats?.resetNote?.() as string | undefined; return note ? `<span class="sum-sep">·</span><span class="sum-reset">${note}</span>` : ''; })();
  }

  private markActive(selector: string, attr: string, value: string) {
    this.root.querySelectorAll<HTMLButtonElement>(selector).forEach((btn) =>
      btn.classList.toggle('active', btn.dataset[attr] === value));
  }

  private syncClock() {
    const clock = this.root.querySelector<HTMLElement>('#pause-clock');
    if (clock) clock.textContent = fmtClock(this.game.gfx.timeOfDay);
  }

  private setVolume(bus: string, v: number) {
    const clamped = Math.min(1, Math.max(0, v));
    (this.game as any).audio?.setVolume?.(bus, clamped);
    const pct = Math.round(clamped * 100);
    const label = this.root.querySelector<HTMLElement>(`[data-bus-label="${bus}"]`);
    if (label) label.textContent = `${pct}%`;
    const zone: 'low' | 'high' | 'mid' = clamped <= VOL_LOW ? 'low' : clamped >= VOL_HIGH ? 'high' : 'mid';
    if (zone !== 'mid' && this.volumeZone.get(bus) !== zone) {
      const name = BUSES.find(([key]) => key === bus)?.[1] ?? bus.toUpperCase();
      this.game.hud.toast(`${name} ${pct}%`, zone === 'low' ? 'muted' : 'full volume', 1.8);
    }
    this.volumeZone.set(bus, zone);
  }

  private setQuality(q: string) {
    if (!(QUALITIES as readonly string[]).includes(q)) return;
    (this.game.gfx as any).setQuality?.(q);
    try { localStorage.setItem(QUALITY_KEY, q); } catch { /* storage unavailable */ }
    this.markActive('#pause-quality button', 'q', q);
  }

  private setSensitivity(v: number) {
    if (!Number.isFinite(v)) return;
    const gain = Math.min(SENS_MAX, Math.max(SENS_MIN, v));
    this.game.input.lookGain = gain;
    try { localStorage.setItem(SENS_KEY, String(gain)); } catch { /* storage unavailable */ }
    const input = this.root.querySelector<HTMLInputElement>('#pause-sensitivity');
    if (input && document.activeElement !== input) input.value = String(gain);
    const label = this.root.querySelector<HTMLElement>('#pause-sensitivity-label');
    if (label) label.textContent = `${Math.round(gain * 100)}%`;
  }

  private syncSensitivity() {
    const gain = this.game.input.lookGain;
    this.setSensitivity(Number.isFinite(gain) && gain > 0 ? gain : 1);
  }

  private restoreSensitivity() {
    try {
      const v = Number(localStorage.getItem(SENS_KEY));
      if (Number.isFinite(v)) this.game.input.lookGain = Math.min(SENS_MAX, Math.max(SENS_MIN, v));
    } catch { /* storage unavailable */ }
  }

  private setInvertY(v: boolean) {
    this.game.input.invertY = v;
    try { localStorage.setItem(INVERT_KEY, v ? '1' : '0'); } catch { /* storage unavailable */ }
    this.syncInvertY();
    this.game.hud.toast(v ? 'INVERT Y ON' : 'INVERT Y OFF', 'vertical mouse look', 1.8);
  }

  private syncInvertY() {
    const input = this.root.querySelector<HTMLInputElement>('#pause-invert-y');
    if (input && document.activeElement !== input) input.checked = !!this.game.input.invertY;
    const label = this.root.querySelector<HTMLElement>('#pause-invert-y-label');
    if (label) label.textContent = this.game.input.invertY ? 'ON' : 'OFF';
  }

  private restoreInvertY() {
    try { this.game.input.invertY = localStorage.getItem(INVERT_KEY) === '1'; } catch { /* storage unavailable */ }
  }

  private setInvertX(v: boolean) {
    this.game.input.invertX = v;
    try { localStorage.setItem(INVERT_X_KEY, v ? '1' : '0'); } catch { /* storage unavailable */ }
    this.syncInvertX();
  }

  private syncInvertX() {
    const input = this.root.querySelector<HTMLInputElement>('#pause-invert-x');
    if (input && document.activeElement !== input) input.checked = !!this.game.input.invertX;
    const label = this.root.querySelector<HTMLElement>('#pause-invert-x-label');
    if (label) label.textContent = this.game.input.invertX ? 'ON' : 'OFF';
  }

  private restoreInvertX() {
    try { this.game.input.invertX = localStorage.getItem(INVERT_X_KEY) === '1'; } catch { /* storage unavailable */ }
  }

  private readHideBest(): boolean {
    const stunts = (this.game as any).stunts;
    if (typeof stunts?.isBestHidePref === 'function') return !!stunts.isBestHidePref();
    try { return localStorage.getItem('havocbay-stunts-best-hide') === '1'; } catch { return false; }
  }

  private setHideBest(v: boolean) {
    const stunts = (this.game as any).stunts;
    if (typeof stunts?.toggleBestHide === 'function' && this.readHideBest() !== v) stunts.toggleBestHide();
    this.syncHideBest();
  }

  private syncHideBest() {
    const hidden = this.readHideBest();
    const input = this.root.querySelector<HTMLInputElement>('#pause-hide-best');
    if (input && document.activeElement !== input) input.checked = hidden;
    const label = this.root.querySelector<HTMLElement>('#pause-hide-best-label');
    if (label) label.textContent = hidden ? 'ON' : 'OFF';
  }

  private restoreQuality() {
    try {
      const q = localStorage.getItem(QUALITY_KEY);
      if (q && (QUALITIES as readonly string[]).includes(q)) (this.game.gfx as any).setQuality?.(q);
    } catch { /* storage unavailable */ }
  }

  private setWeather(name: string) {
    if (!(WEATHERS as readonly string[]).includes(name)) return;
    (this.game as any).weather?.setWeather?.(name);
    this.markActive('#pause-weather button', 'w', name);
  }

  /** Teleport to the hospital sidewalk (same spot as a death respawn), healed, vehicle left behind. */
  private respawn() {
    const g = this.game, p = g.player;
    if (p.vehicle) { p.exit(); g.bus.emit('playerExitVehicle', { vehicle: p.vehicle }); }
    p.teleport(new THREE.Vector3(-City.PITCH + City.ROAD / 2 + 3, 0.25, City.PITCH + City.ROAD / 2 + 3));
    p.health = 100;
    p.armor = 0;
    g.hud.toast('RESPAWNED', 'PATCHED UP');
    this.close();
  }

  private onWipe(btn: HTMLButtonElement) {
    if (!btn.classList.contains('armed')) {
      btn.classList.add('armed');
      btn.textContent = 'SURE? WIPE ALL SAVES';
      window.clearTimeout(this.wipeArmTimer);
      this.wipeArmTimer = window.setTimeout(() => this.disarmWipe(), 3000);
      return;
    }
    this.disarmWipe();
    try { for (const key of SAVE_KEYS) localStorage.removeItem(key); } catch { /* storage unavailable */ }
    this.game.hud.toast('SAVES WIPED', 'ALL 3 SLOTS CLEARED');
    this.close();
  }

  private disarmWipe() {
    window.clearTimeout(this.wipeArmTimer);
    const btn = this.root.querySelector<HTMLButtonElement>('#pause-wipe');
    if (btn) { btn.classList.remove('armed'); btn.textContent = 'WIPE SAVE'; }
  }

  update() {
    if (!this.openFlag) return;
    if (!this.game.started) { this.close(); return; }
    const key = `${Math.min(100, Math.max(0, Math.round(this.game.player.health)))}:${Math.min(100, Math.max(0, Math.round(this.game.player.armor)))}:${radioStationName(this.game)}`;
    if (key !== this.lastVitalsKey) this.syncSummary();
  }
}

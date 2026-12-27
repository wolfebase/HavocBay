import type { Game, System, Blip } from '../core/Game';

/**
 * Scanner Pro - dispatch, district and unit colour (backlog S735).
 *
 * A slower, tactical layer on top of game.feature('Scanner'): the base
 * Scanner only exposes debug()/lines (its caption builder is private), so
 * Pro rebuilds captions from the same live sources - game.wanted.level and
 * .units, game.city.districtAt, and Vehicle paint via bodyMat/spec - then
 * focuses on the one thing the base feed underplays: the NEAREST wanted
 * unit's kind and colour, plus how close it is and whether it has eyes.
 *
 * While wanted.level > 0 a caption lands every 20-30 s in a single
 * game.hud.region('tr') line (written only when the text changes) and in
 * the Pulse OS 'scannerpro' phone app, each with a radio blip. No per-frame
 * work beyond one countdown and a 1 Hz phone snapshot; no anchor, no scene
 * objects - this is worldwide, like ScannerApp.
 */

interface PhoneRow { t: string; s?: string; c?: string; dim?: boolean; act?: () => void }
interface ColourName { name: string; r: number; g: number; b: number }
interface UnitInfo { car: any; desc: string; kind: string; color: string; dist: number; speed: number; sees: boolean }

const COLOURS: ColourName[] = [
  { name: 'black', r: 0x10, g: 0x10, b: 0x10 }, { name: 'white', r: 0xe8, g: 0xe8, b: 0xe8 },
  { name: 'grey', r: 0x8a, g: 0x8a, b: 0x8a }, { name: 'silver', r: 0xc8, g: 0xc8, b: 0xd0 },
  { name: 'red', r: 0xc0, g: 0x20, b: 0x20 }, { name: 'orange', r: 0xe0, g: 0x70, b: 0x10 },
  { name: 'yellow', r: 0xe8, g: 0xc8, b: 0x20 }, { name: 'green', r: 0x20, g: 0x90, b: 0x30 },
  { name: 'teal', r: 0x10, g: 0x90, b: 0x90 },
  { name: 'blue', r: 0x20, g: 0x40, b: 0xd0 }, { name: 'purple', r: 0x70, g: 0x30, b: 0xb0 },
];

function colourName(hex: number): string {
  const r = (hex >> 16) & 0xff, g = (hex >> 8) & 0xff, b = hex & 0xff;
  let best = COLOURS[0], bd = Infinity;
  for (const c of COLOURS) {
    const d = (r - c.r) ** 2 + (g - c.g) ** 2 + (b - c.b) ** 2;
    if (d < bd) { bd = d; best = c; }
  }
  return best.name;
}

// Same rule as Scanner: a caption that already opens with a speaker
// ("Dispatch:" or "Unit <n>:") uses that as its speaker (upper case) and the
// prefix is cut from the text, so the line never shows two speakers.
function splitSpeaker(line: string, fallback: string): { speaker: string; text: string } {
  const m = /^(Dispatch|Unit(?:\s+\d+)?):\s*/i.exec(line);
  if (!m) return { speaker: fallback, text: line };
  const text = line.slice(m[0].length);
  return text ? { speaker: m[1].replace(/\s+/g, ' ').toUpperCase(), text } : { speaker: fallback, text: line };
}

const NEAREST = [
  'Nearest unit on you: a {color} {kind}, {distM} m out and closing.',
  'Lead unit is a {color} {kind} - {distM} m away{sees}.',
  'Closest car in the net: {color} {kind} at {distM} m, running {spd} km/h.',
  'Watch the {color} {kind} - it is the closest unit at {distM} m{sees}.',
  'Dispatch: the {color} {kind} is leading the pack, {distM} m from the suspect.',
];
const DISTRICT = [
  'Still in {dist} - {stars} and {n} units working this district.',
  'Unit traffic is heavy in {dist}: {n} cars out on a {stars} call.',
  '{dist} is boxed in - {stars}, {n} units, no quiet streets left.',
  'All {dist} units: stay on the {color} {kind}, {stars} hold.',
];
const PRESSURE = [
  'That {color} {kind} has eyes on you - break line of sight, {distM} m out.',
  'No eyes on the {color} {kind} yet, {distM} m out - do not give it a clean look.',
  'The {color} {kind} is hunting, not chasing - {distM} m, {stars} pressure.',
  'Nearest unit {distM} m and gaining: the {color} {kind} is set on you.',
];
const LOST = [
  'Pro feed: heat lost. All units clear - resume patrol.',
  'Pro feed: the net is standing down in {dist}.',
];
const STORE = 'havocbay-scannerpro-sound';
const MAX_HISTORY = 5;

export class ScannerPro implements System {
  private disposed = false;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private next = 20 + Math.random() * 10; // 20-30 s between captions
  private snapAcc = 0;
  private prevLevel = 0;
  private captions = 0;
  private soundOn = true;
  private lastUsed = -1;
  private history: string[] = [];
  private followCar: any = null;
  private blip: Blip = { x: 0, z: 0, color: '#ffd23f', size: 12 };
  // 1 Hz snapshot; phone rows() reads this only.
  private level = 0;
  private baseLines = 0;
  private district = 'the bay';
  private nearest: UnitInfo | null = null;
  private unitCount = 0;
  private latest = '';

  constructor(private game: Game) {
    (game as any).scannerPro = this;
    try { this.soundOn = localStorage.getItem(STORE) !== 'off'; } catch { /* first run */ }
    this.hud = document.createElement('div');
    this.hud.id = 'scanner-pro';
    this.hud.style.cssText = 'pointer-events:none;font:700 13px/1.45 ui-monospace,Menlo,Consolas,monospace;color:#ffd23f;text-shadow:0 0 6px rgba(255,180,40,.5),0 1px 2px #000;text-align:right;max-width:42vw;';
    try { game.hud.region('tr').appendChild(this.hud); } catch { document.body.appendChild(this.hud); }
    this.setHud('');
    const phone = (game as any).phone;
    if (phone && typeof phone.registerApp === 'function') {
      try { phone.registerApp({ key: 'scannerpro', name: 'SCANNER PRO', glyph: '📻', bg: '#8a2be2', rows: () => this.rows() }); } catch { /* phone app optional */ }
    }
    this.refresh();
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private districtAt(x: number, z: number): string {
    try { return this.game.city.districtAt(x, z).name; } catch { return 'the bay'; }
  }

  private describe(car: any): { desc: string; kind: string; color: string } {
    if (!car) return { desc: 'no unit on the street', kind: 'unit', color: 'unknown' };
    let hex = 0x888888;
    try { hex = (car.bodyMat?.color?.getHex?.() ?? car.spec?.color ?? 0x888888) as number; } catch { /* keep grey */ }
    const color = colourName(hex);
    const kind = car.spec?.name ?? car.kind ?? 'unit';
    return { desc: `${color} ${kind}`, kind, color };
  }

  private nearestUnit(): UnitInfo | null {
    const w: any = (this.game as any).wanted;
    const units: any[] = Array.isArray(w?.units) ? w.units : [];
    const pp = this.game.player?.position;
    if (!pp || !units.length) return null;
    let best: UnitInfo | null = null;
    for (const u of units) {
      const car = u?.car;
      if (!car || car.destroyed || !car.position) continue;
      const dist = Math.hypot(car.position.x - pp.x, car.position.z - pp.z);
      const d = this.describe(car);
      const info: UnitInfo = { car, desc: d.desc, kind: d.kind, color: d.color, dist, speed: Math.round(Math.abs(car.speed ?? 0) * 3.6), sees: u.sees === true };
      if (!best || dist < best.dist) best = info;
    }
    return best;
  }

  private refresh() {
    this.level = Number((this.game as any).wanted?.level) || 0;
    const base: any = this.game.feature?.('Scanner');
    try { this.baseLines = Number(base?.debug?.()?.lines) || this.baseLines; } catch { /* base scanner gone */ }
    const p = this.game.player;
    this.district = p ? this.districtAt(p.position.x, p.position.z) : 'the bay';
    this.unitCount = Array.isArray((this.game as any).wanted?.units) ? (this.game as any).wanted.units.length : 0;
    this.nearest = this.nearestUnit();
  }

  private pick(pool: string[]): string {
    let i = Math.floor(Math.random() * pool.length);
    if (pool.length > 1 && i === this.lastUsed) i = (i + 1) % pool.length;
    this.lastUsed = i;
    return pool[i];
  }

  private buildCaption(): string {
    const level = Math.max(1, this.level);
    const n = this.nearest;
    const ctx: Record<string, string> = {
      dist: this.district,
      stars: '★'.repeat(level),
      n: String(Math.max(1, this.unitCount)),
      color: n?.color ?? 'grey',
      kind: n?.kind ?? 'unit',
      distM: n ? String(Math.round(n.dist)) : '?',
      spd: String(n?.speed ?? 0),
      sees: n?.sees ? ' and it has eyes on you' : '',
    };
    const pool = !n ? DISTRICT : Math.random() < 0.4 ? NEAREST : Math.random() < 0.55 ? PRESSURE : DISTRICT;
    const line = this.pick(pool);
    return line.replace(/\{(\w+)\}/g, (_, k: string) => ctx[k] ?? '');
  }

  private dispatch(force = false) {
    if (this.level <= 0 && !force) return;
    this.refresh();
    const caption = this.buildCaption();
    this.say(caption);
  }

  private say(caption: string) {
    const { speaker, text } = splitSpeaker(caption, 'PRO');
    const shown = `${speaker}: ${text}`;
    this.latest = shown;
    this.history.unshift(shown);
    if (this.history.length > MAX_HISTORY) this.history.length = MAX_HISTORY;
    this.captions++;
    this.setHud(`📻 ${shown}`);
    if (this.soundOn) this.blipSound();
  }

  private blipSound() {
    // R12 first: a shipped CC0 click as the radio blip.
    try {
      (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/click_002.ogg', { volume: 0.5 });
    } catch { /* audio locked: caption still lands */ }
    // Fallback / reinforcement: Scanner-style band-passed noise squelch.
    try {
      const eng = (this.game as any).audio?.eng as { ctx?: AudioContext | null; bus?: (n: string) => AudioNode; noise?: () => AudioBuffer | null } | undefined;
      const ctx = eng?.ctx;
      if (!ctx || ctx.state !== 'running' || !eng?.bus || !eng.noise) return;
      const buf = eng.noise(); if (!buf) return;
      const t = ctx.currentTime;
      const src = ctx.createBufferSource(); src.buffer = buf;
      const bp = ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = 2200; bp.Q.value = 2;
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.22, t); g.gain.exponentialRampToValueAtTime(0.001, t + 0.12);
      src.connect(bp); bp.connect(g); g.connect(eng.bus('sfx'));
      src.start(t, Math.random() * 1.5, 0.14); src.stop(t + 0.15);
    } catch { /* audio locked or unavailable */ }
  }

  private toggleSound() {
    this.soundOn = !this.soundOn;
    try { localStorage.setItem(STORE, this.soundOn ? 'on' : 'off'); } catch { /* private mode */ }
    if (this.soundOn) this.blipSound();
    this.game.hud.toast('SCANNER PRO', this.soundOn ? 'Dispatch blips on' : 'Dispatch blips off');
  }

  private follow() {
    if (!this.nearest) { this.game.hud.toast('NO UNIT', 'Dispatch has no car on you yet'); return; }
    const car = this.nearest.car;
    this.followCar = this.followCar === car ? null : car;
    if (this.followCar) this.game.hud.toast('FOLLOWING UNIT', `${this.nearest.desc} marked on your map`);
  }

  private rows(): PhoneRow[] {
    if (this.disposed) return [{ t: 'Scanner Pro closed', dim: true }];
    const rows: PhoneRow[] = [
      { t: this.soundOn ? 'Blips: ON' : 'Blips: OFF', s: this.soundOn ? 'Radio blip on each dispatch' : 'Tap to hear the blips again', c: this.soundOn ? '#5dff8a' : '#8a94a8', act: () => this.toggleSound() },
    ];
    if (this.level <= 0) {
      rows.push({ t: 'All quiet', s: 'Pro feed arms when stars go up', c: '#5dff8a', dim: true });
      rows.push({ t: 'Base Scanner', s: `${this.baseLines} dispatch lines heard`, dim: true });
      if (this.history.length) rows.push({ t: 'Last dispatch', s: this.history[0], dim: true });
      return rows;
    }
    const stars = '★'.repeat(this.level);
    rows.push({ t: `PRO FEED - ${stars}`, s: `${this.district} · ${this.unitCount} unit${this.unitCount === 1 ? '' : 's'} out · next in 20-30 s`, c: '#ff4b3a' });
    rows.push({ t: 'Hear dispatch now', s: this.latest || 'First caption inbound', c: '#ffd23f', act: () => this.dispatch(true) });
    if (this.nearest) {
      rows.push({
        t: this.followCar === this.nearest.car ? `▶ FOLLOWING - ${Math.round(this.nearest.dist)} m` : `NEAREST UNIT - ${Math.round(this.nearest.dist)} m`,
        s: `${this.nearest.desc} · ${this.nearest.speed} km/h${this.nearest.sees ? ' · has eyes on you' : ''} · tap to ${this.followCar === this.nearest.car ? 'unfollow' : 'follow'}`,
        c: '#ffd23f', act: () => this.follow(),
      });
    } else {
      rows.push({ t: 'No unit yet', s: 'Dispatch is raising cars', dim: true });
    }
    rows.push({ t: 'Base Scanner', s: `${this.baseLines} dispatch lines heard`, dim: true });
    return rows;
  }

  update(dt: number) {
    if (this.disposed) return;
    const level = Number((this.game as any).wanted?.level) || 0;
    if (level > 0 && level > this.prevLevel) this.next = Math.min(this.next, 4); // answer a fresh escalation quickly
    if (level === 0 && this.prevLevel > 0 && this.captions > 0) {
      const lost = this.pick(LOST).replace('{dist}', this.districtAt(this.game.player.position.x, this.game.player.position.z));
      const { speaker, text } = splitSpeaker(lost, 'PRO');
      this.setHud(`📻 ${speaker}: ${text}`);
      this.latest = '';
      this.next = 20 + Math.random() * 10;
    }
    this.prevLevel = level;
    if (level <= 0) {
      this.snapAcc += dt;
      if (this.snapAcc >= 1) { this.snapAcc = 0; this.refresh(); }
      if (this.followCar) this.followCar = null;
      return;
    }
    this.next -= dt;
    if (this.next <= 0) {
      this.dispatch();
      this.next = 20 + Math.random() * 10;
    }
    // Follow blip: one frame only, re-pushed every update (R8).
    if (this.followCar) {
      const car = this.followCar;
      const p = this.game.player;
      if (car.destroyed || !car.position || !p) this.followCar = null;
      else if (Math.hypot(car.position.x - p.position.x, car.position.z - p.position.z) < 8) {
        this.followCar = null;
        this.game.hud.toast('ON THE UNIT', 'You are on the dispatch');
      } else { this.blip.x = car.position.x; this.blip.z = car.position.z; this.game.frameBlips.push(this.blip); }
    }
    this.snapAcc += dt;
    if (this.snapAcc >= 1) { this.snapAcc = 0; this.refresh(); }
  }

  busy(): boolean { return this.followCar !== null; }

  debug() {
    return {
      active: this.level > 0,
      visible: this.level > 0 || this.lastHud !== '',
      level: this.level,
      captions: this.captions,
      nearest: this.nearest?.desc ?? null,
      district: this.district,
      soundOn: this.soundOn,
      following: this.followCar !== null,
    };
  }

  dispose() {
    this.disposed = true;
    this.followCar = null;
    this.setHud('');
    this.hud?.remove();
    this.hud = null;
    delete (this.game as any).scannerPro;
  }
}

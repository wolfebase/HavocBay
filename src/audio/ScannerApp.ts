import type { Game, System, Blip } from '../core/Game';

/**
 * Scanner App - dispatch in your pocket (backlog S625).
 *
 * A Pulse OS phone app (game.phone.registerApp, key 'scanner') mirroring
 * game.scanner (src/audio/Scanner.ts): one row per live dispatch - the
 * suspect (district + vehicle colour/kind + star level) and one row per
 * pursuing wanted unit - plus a Listen toggle and a Follow act that puts
 * a one-frame minimap blip (R8) on the nearest dispatch.
 *
 * Scanner exposes no line text, so dispatch rows are rebuilt at 1 Hz from
 * live state it already uses: game.wanted.level / units, the player's
 * district (game.city.districtAt) and vehicle paint. Quiet city (no stars,
 * no scanner activity, no units) collapses to a single 'All quiet' row.
 *
 * Listen writes the flag on game.scanner itself and hides/shows its
 * caption element; enabling plays the same radio squelch Scanner uses
 * (audio engine noise burst through the 'sfx' bus). No static anchor:
 * like RadioApp, this is worldwide and loads with the phone.
 */

interface PhoneRow { t: string; s?: string; c?: string; dim?: boolean; act?: () => void }
interface Dispatch { car: any; district: string; veh: string; dist: number; sees: boolean }

interface ColourName { name: string; r: number; g: number; b: number }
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

const STORE = 'havocbay-scanner-listening';
const MAX_ROWS = 6;

export class ScannerApp implements System {
  private disposed = false;
  private acc = 0;
  private opens = 0;
  private wasOpen = false;
  private listening = true;
  private followCar: any = null;
  private blip: Blip = { x: 0, z: 0, color: '#ff4b3a', size: 12 };
  // 1 Hz snapshot; rows() reads this only, never live state.
  private level = 0;
  private scannerActive = false;
  private scannerLines = 0;
  private suspect = '';
  private suspectDistrict = 'the bay';
  private dispatches: Dispatch[] = [];

  constructor(private game: Game) {
    (game as any).scannerApp = this;
    try { this.listening = localStorage.getItem(STORE) !== 'off'; } catch { /* first run */ }
    this.applyListen(false);
    const phone = (game as any).phone;
    if (phone && typeof phone.registerApp === 'function') {
      try {
        phone.registerApp({ key: 'scanner', name: 'SCANNER', glyph: '📻', bg: '#1e9e4f', rows: () => this.rows() });
      } catch { /* phone app is optional */ }
    }
    this.refresh();
  }

  private scanner(): any { return (this.game as any).scanner; }

  private wanted(): any { return (this.game as any).wanted; }

  private districtAt(x: number, z: number): string {
    try { return this.game.city.districtAt(x, z).name; } catch { return 'the bay'; }
  }

  private describeVehicle(v: any): string {
    if (!v) return 'suspect on foot';
    let hex = 0x888888;
    try { hex = (v.bodyMat?.color?.getHex?.() ?? (v.spec as any)?.color ?? 0x888888) as number; } catch { /* keep grey */ }
    return `${colourName(hex)} ${v.spec?.name ?? v.kind ?? 'vehicle'}`;
  }

  private refresh() {
    const w = this.wanted();
    this.level = Number(w?.level) || 0;
    const sc = this.scanner();
    try {
      const d = typeof sc?.debug === 'function' ? sc.debug() : null;
      this.scannerActive = d?.active === true;
      this.scannerLines = Number(d?.lines) || 0;
    } catch { this.scannerActive = false; }
    const p = this.game.player;
    this.suspectDistrict = p ? this.districtAt(p.position.x, p.position.z) : 'the bay';
    this.suspect = p ? this.describeVehicle(p.vehicle) : 'suspect on foot';
    this.dispatches.length = 0;
    const units: any[] = Array.isArray(w?.units) ? w.units : [];
    const pp = p?.position;
    for (const u of units) {
      const car = u?.car;
      if (!car || car.destroyed || !car.position || !pp) continue;
      const dist = Math.hypot(car.position.x - pp.x, car.position.z - pp.z);
      this.dispatches.push({ car, district: this.districtAt(car.position.x, car.position.z), veh: this.describeVehicle(car), dist, sees: u.sees === true });
      if (this.dispatches.length >= MAX_ROWS) break;
    }
    this.dispatches.sort((a, b) => a.dist - b.dist);
  }

  private quiet(): boolean { return this.level <= 0 && !this.scannerActive && this.dispatches.length === 0; }

  /** Same squelch hook Scanner.squelch() uses: band-passed noise into the 'sfx' bus. */
  private squelch() {
    try {
      const eng = (this.game as any).audio?.eng as { ctx?: AudioContext | null; bus?: (n: string) => AudioNode; noise?: () => AudioBuffer | null } | undefined;
      const ctx = eng?.ctx;
      if (!ctx || ctx.state !== 'running' || !eng?.bus || !eng.noise) return;
      const buf = eng.noise(); if (!buf) return;
      const t = ctx.currentTime;
      const src = ctx.createBufferSource(); src.buffer = buf;
      const bp = ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = 1800; bp.Q.value = 2;
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.25, t); g.gain.exponentialRampToValueAtTime(0.001, t + 0.12);
      src.connect(bp); bp.connect(g); g.connect(eng.bus('sfx'));
      src.start(t, Math.random() * 1.5, 0.14); src.stop(t + 0.15);
    } catch { /* audio locked: the toggle still flips state */ }
  }

  private applyListen(announce: boolean) {
    const sc = this.scanner();
    if (sc) { try { sc.listening = this.listening; } catch { /* scanner may be gone */ } }
    // Captions live in Scanner's own element; hide them while muted.
    try { const el = sc?.el as HTMLDivElement | undefined; if (el) el.style.display = this.listening ? '' : 'none'; } catch { /* no caption element */ }
    try { localStorage.setItem(STORE, this.listening ? 'on' : 'off'); } catch { /* private mode */ }
    if (announce && this.listening) this.squelch();
  }

  private toggleListen() {
    this.listening = !this.listening;
    this.applyListen(true);
    this.game.hud.toast('SCANNER', this.listening ? 'Dispatch audio on' : 'Dispatch audio off');
  }

  private follow(car: any) {
    if (!car || car.destroyed) { this.game.hud.toast('NO DISPATCH', 'That unit is gone'); return; }
    this.followCar = this.followCar === car ? null : car;
    if (this.followCar) this.game.hud.toast('FOLLOWING DISPATCH', 'Blip marks the nearest unit');
  }

  private rows(): PhoneRow[] {
    if (this.disposed) return [{ t: 'Scanner closed', dim: true }];
    const rows: PhoneRow[] = [
      {
        t: this.listening ? 'Listen: ON' : 'Listen: OFF',
        s: this.listening ? 'Dispatch squelch and captions live' : 'Tap to hear dispatch again',
        c: this.listening ? '#5dff8a' : '#8a94a8',
        act: () => this.toggleListen(),
      },
    ];
    if (this.quiet()) {
      rows.push({ t: 'All quiet', s: 'No stars, no units on the street', c: '#5dff8a', dim: true });
      rows.push({ t: 'Dispatch lines', s: `${this.scannerLines} lines heard so far`, dim: true });
      return rows;
    }
    const stars = '★'.repeat(Math.max(1, this.level));
    rows.push({
      t: `SUSPECT - ${stars}`,
      s: `${this.suspect} · ${this.suspectDistrict} · ${this.dispatches.length} unit${this.dispatches.length === 1 ? '' : 's'} out`,
      c: '#ff4b3a',
    });
    if (!this.dispatches.length) {
      rows.push({ t: 'No units yet', s: 'Dispatch is raising cars', dim: true });
      return rows;
    }
    for (const d of this.dispatches) {
      rows.push({
        t: this.followCar === d.car ? `▶ FOLLOWING - ${Math.round(d.dist)} m` : `UNIT - ${Math.round(d.dist)} m`,
        s: `${d.veh} · ${d.district} · ${stars}${d.sees ? ' · has eyes on you' : ''}`,
        c: '#ffd23f',
        act: () => this.follow(d.car),
      });
    }
    return rows;
  }

  update(dt: number) {
    if (this.disposed) return;
    const phone = (this.game as any).phone;
    const inScanner = !!phone?.open && phone?.app === 'scanner';
    if (inScanner && !this.wasOpen) this.opens++;
    this.wasOpen = inScanner;
    // Follow blip: one frame only, re-pushed every update (R8).
    if (this.followCar) {
      const car = this.followCar;
      const p = this.game.player;
      if (car.destroyed || !car.position || !p || this.quiet()) {
        this.followCar = null;
      } else if (Math.hypot(car.position.x - p.position.x, car.position.z - p.position.z) < 8) {
        this.followCar = null;
        this.game.hud.toast('ON THE UNIT', 'You are on the dispatch');
      } else {
        this.blip.x = car.position.x; this.blip.z = car.position.z;
        this.game.frameBlips.push(this.blip);
      }
    }
    this.acc += dt;
    if (this.acc < 1) return;
    this.acc = 0;
    this.refresh();
    if (this.followCar && !this.dispatches.some((d) => d.car === this.followCar)) this.followCar = null;
  }

  busy(): boolean { return this.followCar !== null; }

  debug() {
    return {
      active: this.level > 0 || this.scannerActive || this.dispatches.length > 0,
      visible: this.wasOpen,
      listening: this.listening,
      following: this.followCar !== null,
      level: this.level,
      units: this.dispatches.length,
      lines: this.scannerLines,
      opens: this.opens,
    };
  }

  dispose() {
    this.disposed = true;
    this.followCar = null;
    // Never leave the scanner's captions hidden for whoever re-creates it.
    try { const el = this.scanner()?.el as HTMLDivElement | undefined; if (el) el.style.display = ''; } catch { /* gone */ }
    delete (this.game as any).scannerApp;
  }
}

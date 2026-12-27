import type { Game, System } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import type { MusicBus, MusicStation } from './MusicBus';

/**
 * Radio Dial - every car has its own station (backlog S610).
 *
 * Play mode only: skipped entirely while the stream runs
 * (`(game as any).audio?.eng?.stream`), where AudioSystem / StreamMix own
 * the music. Entering a vehicle tunes game.music to the station remembered
 * for that vehicle kind, else the first station whose `vehicles` list names
 * the kind, else a random visible station. Leaving fades the music out.
 * While driving, one low-priority interact offer steps to the next station
 * (then to Radio off, then back to the first), and KeyQ steps back.
 * Phones: game.music.available is false until the Radio app asks, so every
 * entry point checks it and simply waits.
 */
const STORE_KEY = 'havocbay-radio-dial';
const HUD_CSS =
  'font:700 16px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;' +
  'pointer-events:none;text-align:center;letter-spacing:2px;text-transform:uppercase';

export class RadioDial implements System {
  private disposed = false;
  private vehicle: Vehicle | null = null; // vehicle of the current drive, if any
  private kind = '';
  private tuned = false; // a tune decision was made for this drive
  private currentId: string | null = null; // station we tuned, null = Radio off
  private manual = false; // player picked a station this drive (S615 reads it)
  private remembered: Record<string, string> = {};
  private hud: HTMLDivElement | null = null;
  private hudKey = ''; // last desired HUD key (station / off / idle ...)
  private hudT = 0; // seconds left before the line fades away
  private nextBound = () => this.nextStation();

  constructor(private game: Game) {
    (game as any).radioDial = this;
    this.load();
    this.hud = document.createElement('div');
    this.hud.style.cssText = HUD_CSS;
    this.hud.style.display = 'none';
    try { game.hud.region('bc').appendChild(this.hud); } catch { document.body.appendChild(this.hud); }
  }

  private music(): MusicBus | undefined { return (this.game as any).music as MusicBus | undefined; }
  private isStream(): boolean { return !!(this.game as any).audio?.eng?.stream; }
  private stations(): MusicStation[] { const m = this.music(); return m?.available ? m.stations() : []; }

  // ---------------- persistence (R13) ----------------
  private load() {
    try {
      const s = JSON.parse(localStorage.getItem(STORE_KEY) ?? '{}');
      if (s && typeof s.byKind === 'object' && s.byKind) {
        for (const [k, v] of Object.entries(s.byKind)) if (typeof v === 'string') this.remembered[k] = v;
      }
    } catch { /* first run / private mode */ }
  }
  private save() {
    try { localStorage.setItem(STORE_KEY, JSON.stringify({ byKind: this.remembered })); } catch { /* private mode */ }
  }
  private remember(kind: string, id: string) {
    if (this.remembered[kind] === id) return;
    this.remembered[kind] = id; this.save();
  }

  // ---------------- tuning ----------------
  private defaultFor(kind: string, list: MusicStation[]): MusicStation {
    const saved = this.remembered[kind];
    if (saved) {
      const hit = list.find((s) => s.id === saved);
      if (hit) return hit;
    }
    const byKind = list.find((s) => (s.vehicles ?? []).includes(kind));
    if (byKind) return byKind;
    return list[Math.floor(Math.random() * list.length)];
  }

  /** Tune a station for the current drive. Returns false when music is not ready. */
  private tune(id: string): boolean {
    const m = this.music();
    if (!m?.available) return false;
    const list = this.stations();
    if (!list.some((s) => s.id === id)) return false;
    m.setVoicing('car');
    if (!m.play(id)) return false;
    this.currentId = id;
    this.tuned = true;
    if (this.kind) this.remember(this.kind, id);
    return true;
  }

  private turnOff() {
    const m = this.music();
    if (m?.station && m.station === this.currentId) m.stop(1.2);
    this.currentId = null;
    this.tuned = true;
  }

  private nextStation() {
    if (!this.vehicle || this.isStream()) return;
    const list = this.stations();
    if (!list.length) return;
    this.manual = true;
    if (!this.currentId) { this.tune(list[0].id); return; }
    const idx = list.findIndex((s) => s.id === this.currentId);
    if (idx < 0 || idx + 1 >= list.length) this.turnOff();
    else this.tune(list[idx + 1].id);
  }

  private prevStation() {
    if (!this.vehicle || this.isStream()) return;
    const list = this.stations();
    if (!list.length) return;
    this.manual = true;
    if (!this.currentId) { this.tune(list[list.length - 1].id); return; }
    const idx = list.findIndex((s) => s.id === this.currentId);
    if (idx <= 0) this.turnOff();
    else this.tune(list[idx - 1].id);
  }

  private onEnter(v: Vehicle) {
    this.vehicle = v;
    this.kind = v.kind ?? '';
    this.manual = false;
    this.currentId = null;
    this.tuned = false;
    // Tune next frame once available (manifest may still be fetching).
  }

  private onLeave() {
    const m = this.music();
    if (this.currentId && m?.station === this.currentId) {
      m.stop(1.2);
      m.setVoicing('full'); // hand the cabin voicing back for the next owner
    }
    this.vehicle = null;
    this.kind = '';
    this.currentId = null;
    this.tuned = false;
    this.manual = false;
  }

  private releaseForStream() {
    const m = this.music();
    if (this.currentId && m?.station === this.currentId) {
      m.stop(1.2);
      m.setVoicing('full');
    }
    this.currentId = null;
    this.tuned = false;
    this.manual = false;
  }

  private setHud(key: string, text: string, colour: string) {
    if (!this.hud || key === this.hudKey) return;
    this.hudKey = key;
    // Show for 5 s after the station changes, then fade away until it changes again.
    this.hudT = text ? 5 : 0;
    this.hud.textContent = text;
    this.hud.style.color = colour;
    this.hud.style.display = text ? '' : 'none';
  }

  update(dt: number) {
    if (this.disposed) return;
    if (this.hudT > 0) {
      this.hudT -= dt;
      if (this.hudT <= 0 && this.hud) this.hud.style.display = 'none';
    }
    const pv = this.game.player.vehicle;
    if (this.isStream()) {
      if (this.vehicle) this.releaseForStream();
      this.vehicle = null;
      this.setHud('stream', '', '#ffd98a');
      return;
    }
    if (pv !== this.vehicle) {
      if (this.vehicle) this.onLeave();
      if (pv) this.onEnter(pv);
    }
    if (!pv) { this.setHud('idle', '', '#ffd98a'); return; }

    const list = this.stations();
    if (list.length && !this.tuned) {
      this.tune(this.defaultFor(this.kind, list).id);
      // If play() failed (engine not unlocked yet) stay untuned and retry.
      if (this.currentId !== null) this.tuned = true;
    }
    if (list.length && this.game.input.pressed('KeyQ')) this.prevStation();

    // One offer while driving; priority -1000 so real actions always win (0 at distance 0 won every tie).
    if (list.length && !this.game.dead) {
      (this.game as any).interact?.offer({
        id: 'radio-dial-next', x: pv.position.x, y: pv.position.y + 1, z: pv.position.z, r: 4,
        priority: -1000, vehicleOk: true, label: 'Radio: next station', act: this.nextBound,
      });
    }

    // HUD line: station, or Radio off, while this drive is ours.
    if (this.currentId) {
      const s = list.find((x) => x.id === this.currentId);
      if (s) {
        const colour = /^#[0-9a-f]{6}$/i.test(s.colour ?? '') ? s.colour : '#ffd98a';
        this.setHud(`on:${s.id}`, `RADIO  ${s.name} ${s.freq}  ${s.genre}`, colour);
        return;
      }
    }
    this.setHud(this.tuned ? 'off' : 'waiting', this.tuned ? 'RADIO OFF' : '', '#ffd98a');
  }

  busy(): boolean { return this.vehicle !== null; }

  debug() {
    return {
      active: this.vehicle !== null && !this.isStream() && this.tuned,
      visible: !!this.hud && this.hud.style.display !== 'none',
      station: this.currentId,
      kind: this.kind,
      manual: this.manual,
    };
  }

  dispose() {
    this.disposed = true;
    if (this.vehicle) this.onLeave();
    this.hud?.remove();
    this.hud = null;
    delete (this.game as any).radioDial;
  }
}

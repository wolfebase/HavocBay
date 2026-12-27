import type { Game, System } from '../core/Game';
import type { MusicBus } from './MusicBus';

/**
 * BAYTALK on the dial (backlog S617) - talk radio is a real station stop.
 *
 * RadioDial (S610) has no station hook and cycles only the visible music
 * stations, then Radio off. So this system watches for that off state
 * (radioDial.debug().station === null while tuned) and offers
 * 'Radio: BAYTALK 1290' from its own interact offer, vehicleOk.
 *
 * On tune-in the MusicBus goes to the hidden 'lobby' station at
 * level 0.25 - a soft bed under the voice - and TalkRadio.force()
 * (its bulletins already read live pursuits, wrecks, hauls, missions and
 * weather; TalkRadio itself is untouched) fires every 25 s instead of
 * its 90-150 s overlay cadence, which is dead anyway now that the old
 * Radio is switched off. Leaving the car, dying, or anyone else taking
 * the bus releases the bed and restores level 1.
 */
const BED_LEVEL = 0.25;
const BULLETIN_EVERY = 25;
const CARD_CSS = `
#baytalk-station{margin:0 auto;text-align:center;pointer-events:none;opacity:0;transition:opacity .3s;
 text-shadow:0 2px 6px rgba(0,0,0,.9);z-index:5;max-width:680px}
#baytalk-station.on{opacity:1}
#baytalk-station .ts-name{font-family:'Bebas Neue','Rajdhani',sans-serif;font-size:28px;letter-spacing:4px;
 color:#7df0ff;line-height:1}
#baytalk-station .ts-sub{font-family:'Rajdhani',sans-serif;font-weight:600;font-style:italic;font-size:16px;
 letter-spacing:.5px;color:#ffe2a8;margin-top:3px;line-height:1.3}
#baytalk-station .ts-bar{height:3px;margin:6px auto 0;width:min(360px,80%);border-radius:2px;background:#7df0ff}
`;

export class TalkStation implements System {
  private disposed = false;
  private on = false; // we own the bus as the BAYTALK bed
  private cardOn = false;
  private timer = BULLETIN_EVERY;
  private bulletins = 0;
  private lastText = '';
  private card: HTMLDivElement | null = null;
  private nameEl: HTMLDivElement | null = null;
  private subEl: HTMLDivElement | null = null;

  constructor(private game: Game) {
    (game as any).talkStation = this;
    const st = document.createElement('style');
    st.id = 'baytalk-station-css';
    st.textContent = CARD_CSS;
    document.head.appendChild(st);
    this.card = document.createElement('div');
    this.card.id = 'baytalk-station';
    this.nameEl = document.createElement('div'); this.nameEl.className = 'ts-name';
    this.subEl = document.createElement('div'); this.subEl.className = 'ts-sub';
    const bar = document.createElement('div'); bar.className = 'ts-bar';
    this.card.append(this.nameEl, this.subEl, bar);
    this.setCardText('BAYTALK 1290', 'News, traffic and things that exploded');
    try { game.hud.region('tc').appendChild(this.card); } catch { document.body.appendChild(this.card); }
  }

  private music(): MusicBus | undefined { return (this.game as any).music as MusicBus | undefined; }
  private isStream(): boolean { return !!(this.game as any).audio?.eng?.stream; }

  /** RadioDial's off state: tuned, driving, and no station picked. */
  private dialOff(): boolean {
    try {
      const d = (this.game as any).radioDial?.debug?.();
      if (d) return d.station === null && d.active === true;
    } catch { /* no dial yet */ }
    const m = this.music();
    return !!m && !m.playing;
  }

  private setCardText(name: string, sub: string) {
    const key = name + '|' + sub;
    if (key === this.lastText || !this.nameEl || !this.subEl) return;
    this.lastText = key;
    this.nameEl.textContent = name;
    this.subEl.textContent = sub;
  }

  private showCard() {
    if (!this.card || this.cardOn) return;
    this.cardOn = true;
    this.card.classList.add('on');
  }

  private hideCard() {
    if (!this.card || !this.cardOn) return;
    this.cardOn = false;
    this.card.classList.remove('on');
  }

  private bulletin() {
    try {
      const tr = (this.game as any).talkRadio;
      if (tr && typeof tr.force === 'function') {
        const text = tr.force() as string;
        if (typeof text === 'string' && text) this.bulletins++;
      }
    } catch { /* TalkRadio not loaded: keep the bed, skip the break */ }
  }

  private enter() {
    const m = this.music();
    if (!m?.available || !m.find('lobby')) return;
    m.level = BED_LEVEL; // set before play so the bed starts soft
    m.setVoicing('car');
    if (!m.play('lobby', 1.2)) { m.level = 1; return; }
    this.on = true;
    this.timer = 0.4; // first bulletin lands fast, then every 25 s
    this.showCard();
    this.game.hud.toast('BAYTALK 1290', 'News, traffic and things that exploded');
  }

  private release() {
    if (!this.on) return;
    this.on = false;
    const m = this.music();
    if (m) {
      if (m.station === 'lobby') m.stop(1.2); // only stop our own bed
      m.level = 1; // always hand the trim back
    }
    this.hideCard();
  }

  update(dt: number) {
    if (this.disposed) return;
    const pv = this.game.player.vehicle;
    // Leave, die or stream: hand the bus straight back.
    if (this.on && (!pv || this.game.dead || this.isStream())) { this.release(); return; }
    if (this.on) {
      const m = this.music();
      if (!m || m.station !== 'lobby') { this.release(); return; } // someone else took the bus
      m.level = BED_LEVEL; // re-assert against stray level writes (Curbside / stream calibration)
      this.timer -= dt;
      if (this.timer <= 0) { this.timer = BULLETIN_EVERY; this.bulletin(); }
      if (!this.game.dead && pv) {
        (this.game as any).interact?.offer({
          id: 'talkstation-off', x: pv.position.x, y: pv.position.y + 1, z: pv.position.z, r: 4,
          priority: 1, vehicleOk: true, label: 'Radio: BAYTALK 1290 off', act: () => this.release(),
        });
      }
      return;
    }
    // Not on air: offer BAYTALK only when the dial is parked on Radio off.
    if (!pv || this.game.dead || this.isStream()) return;
    const m = this.music();
    if (!m?.available) return;
    if (!this.dialOff()) return;
    (this.game as any).interact?.offer({
      id: 'talkstation-on', x: pv.position.x, y: pv.position.y + 1, z: pv.position.z, r: 4,
      priority: 1, vehicleOk: true, label: 'Radio: BAYTALK 1290', act: () => this.enter(),
    });
  }

  busy(): boolean { return this.on; }

  debug() {
    return { active: this.on, visible: this.cardOn, on: this.on, bulletins: this.bulletins };
  }

  dispose() {
    this.disposed = true;
    this.release();
    this.card?.remove();
    this.card = null;
    document.getElementById('baytalk-station-css')?.remove();
    delete (this.game as any).talkStation;
  }
}

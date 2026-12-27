import type { Game, System, Blip } from '../core/Game';
import { PAY } from './Bank';

const TAIL_NEED = 20;
const CALL_SECS = 45;
const TOO_CLOSE = 3;
const TAIL_MAX = 60;
const OFFER_R = 5;
const HOLD_SECS = 2;
const MAX_TRACKED = 3;
const SCORE_AT = 3;

interface FlaggedWitness {
  ped: { position: { x: number; z: number }; alive?: boolean };
  t?: number;
  delay?: number;
  district?: string;
}

interface Tracked {
  ped: FlaggedWitness['ped'];
  district: string;
  tail: number;
  callLeft: number;
}

export class WitnessBountyHunt implements System {
  static anchor = { x: -41, z: -41, r: 320 };
  private tracked: Tracked[] = [];
  private silencedRun = 0;
  private silencedTotal = 0;
  private blip: Blip = { x: -41, z: -41, color: '#ff9f43', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private tooCloseWarn = 0;
  private disposed = false;

  constructor(private game: Game) {
    (game as any).witnessBountyHunt = this;
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd9b0;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.dropActive('Down - hunt dropped'); });
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'witness-bounty', name: 'WITNESS', glyph: '!', bg: '#8a1f1f',
        rows: () => this.rows(),
      });
    } catch { /* phone optional */ }
  }

  private flagged(): FlaggedWitness[] {
    try {
      const w = this.game.feature<{ witnesses?: FlaggedWitness[] }>('Witnesses');
      if (w && Array.isArray(w.witnesses)) return w.witnesses;
    } catch { /* fall through */ }
    const alt = (this.game as any).witnesses?.witnesses;
    return Array.isArray(alt) ? alt as FlaggedWitness[] : [];
  }

  private masked(): boolean {
    try {
      const w = this.game.feature<{ isMasked?: () => boolean }>('WardrobeMasks');
      if (w && typeof w.isMasked === 'function') return w.isMasked();
    } catch { /* fall through */ }
    const m = (this.game as any).wardrobeMasks;
    if (typeof m === 'boolean') return m;
    return m?.isMasked?.() === true;
  }

  private payout(): number {
    return this.masked() ? Math.round(PAY.petty * 1.25) : PAY.petty;
  }

  private rows() {
    const out: { t: string; s: string; c?: string; act?: () => void }[] = [
      { t: 'WITNESS BOUNTY', s: this.tracked.length ? `Tracking ${this.tracked.length}/${MAX_TRACKED} - silence ${this.silencedRun}/${SCORE_AT} pays ${PAY.score} dollars` : `Tail a flagged witness 20 s, then buy their silence for ${this.payout()} dollars`, c: '#ff9f43' },
    ];
    const list = this.flagged().slice(0, MAX_TRACKED);
    if (!list.length) out.push({ t: 'No flagged witnesses', s: 'Commit a crime near pedestrians to flag one', c: '#ff9f43' });
    list.forEach((w, i) => {
      const p = this.game.player.position;
      const d = Math.hypot(w.ped.position.x - p.x, w.ped.position.z - p.z);
      const already = this.tracked.some((t) => t.ped === w.ped);
      out.push({
        t: `${already ? 'TRACKED - ' : ''}${w.district ?? 'the bay'} witness #${i + 1}`,
        s: already ? 'Blip on - tail from 3 m away' : `Call in ${Math.max(0, Math.ceil(w.t ?? w.delay ?? 0))} s - ${Math.round(d)} m away`,
        c: '#ff9f43',
        act: () => this.pick(w),
      });
    });
    if (this.tracked.length) out.push({ t: 'Drop current hunt', s: 'No penalty, no payout', act: () => this.dropActive('Hunt dropped') });
    return out;
  }

  private pick(w: FlaggedWitness) {
    if (this.disposed || !w?.ped) return;
    if (this.tracked.some((t) => t.ped === w.ped)) return;
    if (this.tracked.length >= MAX_TRACKED) {
      this.game.hud.toast('TRACK LIMIT', `At most ${MAX_TRACKED} witnesses - finish one first`);
      return;
    }
    this.tracked.push({ ped: w.ped, district: w.district ?? 'the bay', tail: 0, callLeft: CALL_SECS });
    this.game.bus.emit('mission', { kind: 'start', id: 'witness-bounty', text: `Tail the ${this.tracked.length} witness${this.tracked.length > 1 ? 'es' : ''}` });
    this.game.hud.toast('WITNESS TRACKED', `Blip live - tail ${TAIL_NEED} s, stay ${TOO_CLOSE} m+ away`);
  }

  private dropActive(reason: string) {
    if (!this.tracked.length) return;
    this.tracked.shift();
    this.setHud('');
    this.game.hud.toast('WITNESS HUNT', reason);
  }

  private silence() {
    const cur = this.tracked[0];
    if (!cur) return;
    const pay = this.payout();
    this.tracked.shift();
    this.silencedRun++;
    this.silencedTotal++;
    this.game.bus.emit('cash', { amount: pay, reason: 'witness silence' });
    this.game.bus.emit('mission', { kind: 'pass', id: 'witness-bounty' });
    if (this.silencedRun >= SCORE_AT) {
      this.silencedRun = 0;
      this.game.bus.emit('cash', { amount: PAY.score, reason: 'witness bounty score' });
      this.game.hud.toast('BOUNTY SCORE', `+${PAY.score} dollars - ${SCORE_AT} witnesses silenced`);
    } else {
      this.game.hud.toast('SILENCE BOUGHT', `+${pay} dollars - ${this.silencedRun}/${SCORE_AT} toward score payout`);
    }
  }

  private expire() {
    this.tracked.shift();
    this.game.wanted.addHeat(100);
    this.game.bus.emit('mission', { kind: 'fail', id: 'witness-bounty' });
    this.game.hud.toast('CALL WENT THROUGH', 'The witness reached the radio - plus one star');
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    if (this.disposed || dt <= 0 || !this.tracked.length || this.game.dead) return;
    const cur = this.tracked[0];
    const ped = cur.ped;
    if (!ped || ped.alive === false) {
      this.dropActive('Witness down - no payout');
      return;
    }
    const p = this.game.player.position;
    const d = Math.hypot(ped.position.x - p.x, ped.position.z - p.z);
    cur.callLeft -= dt;
    if (cur.callLeft <= 0) {
      this.expire();
      return;
    }
    this.tooCloseWarn = Math.max(0, this.tooCloseWarn - dt);
    if (d < TOO_CLOSE) {
      if (cur.tail > 0 && this.tooCloseWarn <= 0) {
        this.tooCloseWarn = 2;
        this.game.hud.toast('TOO CLOSE', 'Tail reset - stay 3 m back');
      }
      cur.tail = 0;
    } else if (d <= TAIL_MAX) {
      cur.tail = Math.min(TAIL_NEED, cur.tail + dt);
    }
    this.blip.x = ped.position.x;
    this.blip.z = ped.position.z;
    this.blip.color = cur.tail >= TAIL_NEED ? '#3cdc5a' : '#ff9f43';
    this.game.frameBlips.push(this.blip);
    if (cur.tail >= TAIL_NEED && d >= TOO_CLOSE && d <= OFFER_R && !this.game.player.vehicle) {
      (this.game as any).interact?.offer({
        id: 'witness-bounty-silence', x: ped.position.x, y: 1, z: ped.position.z, r: OFFER_R, priority: 8, hold: HOLD_SECS,
        label: `BUY SILENCE - ${this.payout()} dollars${this.masked() ? ' (masked +25%)' : ''}`,
        act: () => this.silence(),
      });
    }
    this.setHud(`TAIL ${Math.floor(cur.tail)}/${TAIL_NEED}s  -  call in ${Math.ceil(cur.callLeft)}s  -  keep ${TOO_CLOSE}m+  (${cur.district})`);
  }

  busy(): boolean { return this.tracked.length > 0; }

  debug() {
    const cur = this.tracked[0];
    return {
      active: this.tracked.length > 0,
      visible: this.tracked.length > 0,
      tracked: this.tracked.length,
      silenced: this.silencedTotal,
      silencedRun: this.silencedRun,
      tail: cur ? Math.floor(cur.tail) : 0,
      callLeft: cur ? Math.ceil(cur.callLeft) : 0,
    };
  }

  dispose() {
    this.disposed = true;
    this.tracked.length = 0;
    this.hud?.remove();
    this.hud = null;
    delete (this.game as any).witnessBountyHunt;
  }
}

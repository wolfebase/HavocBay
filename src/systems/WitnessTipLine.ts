import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { groundY } from '../ai/PedTypes';

/**
 * S1081 Witness Tip Line - pay for the tip, quiet the witness.
 *
 * Phone-wide (no anchor). Phone app WITNESS TIP LINE: pay 30 dollars for a tip
 * and a blip drops on a witness 100-200 m away - a real city ped from
 * game.pedestrians when one is in range, else one spawned CharacterModel.
 * Hold the prompt 1.5 s at the witness, then talk: 20 dollars for a warning,
 * PAY.petty (40) hush money. A hush while wanted clears 0.5 star
 * (game.wanted.addHeat(-50)). Refusing (Escape / no pick) or being short on
 * cash costs a 10 s cooldown. Open 10:00-22:00; without game.dialogue the
 * hold falls back to a toast-only warning.
 */

const OPEN_H = 10, CLOSE_H = 22;
const TIP_COST = 30, WARN_COST = 20;
const HOLD_S = 1.5, ARRIVE_M = 4.5;
const MIN_DIST = 100, MAX_DIST = 200, WORLD_CLAMP = 850;
const REFUSE_CD_S = 10, TIP_TTL_S = 240;
const WITNESS_COLOR = 0xffd23f, WITNESS_CSS = '#ffd23f';

interface PhoneRow { t: string; s?: string; c?: string; dim?: boolean; act?: () => void }

export class WitnessTipLine implements System {
  private group = new THREE.Group();
  private ring!: InstHandle;
  private beam!: InstHandle;
  private disposed = false;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private wasOpen = false;
  private opens = 0;
  private active = false;
  private talking = false;
  private borrowed: { position?: THREE.Vector3; alive?: boolean } | null = null;
  private spawned: CharacterModel | null = null;
  private targetX = 0;
  private targetZ = 0;
  private endsAt = 0;
  private cooldownUntil = 0;
  private acc = 0;
  private resolved = 0;
  private hushed = 0;
  private starsCleared = 0;
  private lastOutcome = '';
  private blip: Blip = { x: 0, z: 0, color: WITNESS_CSS, size: 10 };

  constructor(private game: Game) {
    (game as any).witnessTipLine = this;
    this.group.name = 'witness-tip-line';
    this.group.visible = false;
    game.gfx.scene.add(this.group);
    this.ring = inst.add('ring', { x: 0, y: 0.06, z: 0, scale: 3.5, color: WITNESS_COLOR, owner: this.group });
    this.beam = inst.add('beam', { x: 0, y: 0, z: 0, sx: 1.6, sy: 20, sz: 1.6, color: WITNESS_COLOR, owner: this.group });
    this.ring.setVisible(false);
    this.beam.setVisible(false);
    try {
      const d = document.createElement('div');
      d.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center;display:none';
      game.hud.region('bc').appendChild(d);
      this.hud = d;
    } catch { this.hud = null; }
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') {
        phone.registerApp({ key: 'witnesstip', name: 'WITNESS TIP LINE', glyph: '?', bg: '#5a3a10', rows: () => this.rows() });
      }
    } catch { /* phone app optional */ }
    game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.endTip(false, 'WIPED OUT', 'The witness melted into the crowd'); });
  }

  busy(): boolean { return this.active || this.talking; }

  private wanted(): { level: number; addHeat?: (h: number) => void } | undefined {
    const w = (this.game as any).wanted;
    return w && typeof w.level === 'number' ? w : undefined;
  }
  private level(): number { return this.wanted()?.level ?? 0; }
  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= OPEN_H && h < CLOSE_H; }
  private cooling(): boolean { return this.game.time < this.cooldownUntil; }
  private snd(path: string, vol = 0.5) { try { (this.game as any).audio?.play(path, { volume: vol }); } catch { /* audio optional */ } }
  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  // ------------------------------------------------------------ witness
  private pickSpot(): { x: number; z: number } {
    const p = this.game.player.position;
    let x = p.x, z = p.z;
    for (let i = 0; i < 6; i++) {
      const ang = Math.random() * Math.PI * 2;
      const dist = MIN_DIST + Math.random() * (MAX_DIST - MIN_DIST);
      const cx = Math.max(-WORLD_CLAMP, Math.min(WORLD_CLAMP, p.x + Math.cos(ang) * dist));
      const cz = Math.max(-WORLD_CLAMP, Math.min(WORLD_CLAMP, p.z + Math.sin(ang) * dist));
      if (Math.hypot(cx - p.x, cz - p.z) >= MIN_DIST - 10) { x = cx; z = cz; break; }
      x = cx; z = cz;
    }
    return { x, z };
  }

  private findBorrowed(): { position?: THREE.Vector3; alive?: boolean } | null {
    const pp = this.game.player.position;
    const peds: { position?: THREE.Vector3; alive?: boolean }[] = (this.game as any).pedestrians?.peds ?? [];
    let best: { position?: THREE.Vector3; alive?: boolean } | null = null;
    let bestD = Infinity;
    for (const p of peds) {
      if (!p || p.alive === false || !p.position) continue;
      const d = Math.hypot(p.position.x - pp.x, p.position.z - pp.z);
      if (d >= MIN_DIST && d <= MAX_DIST && d < bestD) { best = p; bestD = d; }
    }
    return best;
  }

  private spawnWitness(x: number, z: number): boolean {
    this.removeSpawned();
    try {
      const female = Math.random() < 0.5;
      const m = new CharacterModel(female ? MODELS.woman : MODELS.man);
      m.applyLook(randomLook(female ? 'casual' : 'worker', female));
      m.object.position.set(x, groundY(x, z), z);
      m.object.rotation.y = Math.atan2(this.game.player.position.x - x, this.game.player.position.z - z);
      m.whenReady.then(() => { if (!this.disposed && this.spawned === m) { try { m.play('idle', 0); } catch { /* clip optional */ } } }).catch(() => {});
      this.group.add(m.object);
      this.spawned = m;
      return true;
    } catch { this.spawned = null; return false; }
  }

  private removeSpawned() {
    if (!this.spawned) return;
    this.group.remove(this.spawned.object);
    this.spawned = null;
  }

  // ------------------------------------------------------------ flow
  private buyTip() {
    if (this.disposed || this.active || this.talking || this.game.dead) return;
    if (!this.open()) { this.game.hud.toast('TIP LINE CLOSED', `tips run ${OPEN_H}:00-${CLOSE_H}:00`); return; }
    if (this.cooling()) { this.game.hud.toast('LINE ON HOLD', `wait ${Math.ceil(this.cooldownUntil - this.game.time)} s`); return; }
    if (this.game.player.cash < TIP_COST) { this.game.hud.toast('NOT ENOUGH CASH', `${TIP_COST} dollars needed for a tip`); return; }
    const borrowed = this.findBorrowed();
    if (borrowed?.position) {
      this.borrowed = borrowed;
      this.targetX = borrowed.position.x; this.targetZ = borrowed.position.z;
    } else {
      const spot = this.pickSpot();
      if (!this.spawnWitness(spot.x, spot.z)) { this.game.hud.toast('NO WITNESS', 'the line came up dry - try again'); return; }
      this.targetX = spot.x; this.targetZ = spot.z;
    }
    this.game.bus.emit('cash', { amount: -TIP_COST, reason: 'witness tip line' });
    this.active = true;
    this.endsAt = this.game.time + TIP_TTL_S;
    this.group.visible = true;
    this.ring.set(this.targetX, 0.06, this.targetZ, 3.5);
    this.ring.setColor(WITNESS_COLOR); this.ring.setVisible(true);
    this.beam.set(this.targetX, 0, this.targetZ, 1);
    this.beam.setColor(WITNESS_COLOR); this.beam.setVisible(true);
    this.blip.x = this.targetX; this.blip.z = this.targetZ;
    this.game.bus.emit('mission', { kind: 'start', id: 'witness-tip', text: 'Witness Tip Line: find the witness' });
    this.snd('/assets/audio/kenney-interface-sounds/select_001.ogg', 0.5);
    const d = Math.round(Math.hypot(this.targetX - this.game.player.position.x, this.targetZ - this.game.player.position.z));
    this.game.hud.toast('TIP PAID', `Witness blipped ${d} m away - hold the prompt to quiet them`);
  }

  private endTip(ok: boolean, big: string, small: string) {
    if (!this.active) return;
    this.active = false;
    this.borrowed = null;
    this.removeSpawned();
    this.group.visible = false;
    this.ring.setVisible(false);
    this.beam.setVisible(false);
    this.setHud('');
    this.game.bus.emit('mission', { kind: ok ? 'pass' : 'fail', id: 'witness-tip' });
    this.game.hud.toast(big, small);
  }

  private refuse(reason: string) {
    this.cooldownUntil = this.game.time + REFUSE_CD_S;
    this.endTip(false, 'WITNESS WALKED', `${reason} - line on hold ${REFUSE_CD_S} s`);
    this.snd('/assets/audio/kenney-interface-sounds/error_001.ogg', 0.5);
  }

  private async talk() {
    if (this.disposed || this.talking || !this.active || this.game.dead) return;
    const dialogue = (this.game as any).dialogue;
    if (!dialogue || typeof dialogue.play !== 'function') { this.toastOnly(); return; }
    this.talking = true;
    try {
      const pick = await dialogue.play([
        { who: 'witness', text: 'You saw me too, right? I saw you. And I told nobody - yet.' },
        { who: 'player', text: 'Then let us keep it that way.', choice: [
          { label: `Just a warning - ${WARN_COST} dollars`, value: 'warn' },
          { label: `Hush money - ${PAY.petty} dollars`, value: 'hush' },
        ] },
        { who: 'witness', text: 'Fine. I never saw a thing. I was never here.' },
      ], { letterbox: false });
      if (this.disposed || !this.active) return;
      if (pick === 'warn') this.applyPick('warn');
      else if (pick === 'hush') this.applyPick('hush');
      else this.refuse('the witness slipped away');
    } catch { /* dialogue torn down mid-talk */ }
    finally { this.talking = false; }
  }

  private applyPick(kind: 'warn' | 'hush') {
    const cost = kind === 'warn' ? WARN_COST : PAY.petty;
    if (this.game.player.cash < cost) { this.refuse(`short on cash - ${cost} dollars needed`); return; }
    const wasWanted = this.level() > 0;
    this.game.bus.emit('cash', { amount: -cost, reason: kind === 'warn' ? 'witness warning' : 'witness hush money' });
    this.resolved++;
    if (kind === 'hush') {
      this.hushed++;
      if (wasWanted) {
        try { this.wanted()?.addHeat?.(-50); } catch { /* wanted optional */ }
        this.starsCleared++;
        this.lastOutcome = 'hush - 0.5 star down';
        this.snd('/assets/audio/kenney-interface-sounds/success_001.ogg', 0.55);
        this.endTip(true, 'WITNESS QUIETED', `${PAY.petty} dollars hush - half a star down`);
      } else {
        this.lastOutcome = 'hush - no heat to clear';
        this.endTip(true, 'WITNESS QUIETED', `${PAY.petty} dollars hush - you were clean anyway`);
      }
    } else {
      this.lastOutcome = 'warning given';
      this.endTip(true, 'WITNESS WARNED', `${WARN_COST} dollars - no heat change`);
    }
  }

  /** No dialogue system: pay the warning price, never touches heat. */
  private toastOnly() {
    if (this.game.player.cash < WARN_COST) { this.game.hud.toast('SHORT ON CASH', `${WARN_COST} dollars needed for a warning`); return; }
    this.game.bus.emit('cash', { amount: -WARN_COST, reason: 'witness warning (no dialogue)' });
    this.resolved++;
    this.lastOutcome = 'warning (toast only)';
    this.endTip(true, 'WITNESS WARNED', `${WARN_COST} dollars - no heat change`);
  }

  // ------------------------------------------------------------ phone
  private rows(): PhoneRow[] {
    if (this.disposed) return [{ t: 'Witness Tip Line closed', dim: true }];
    const lvl = this.level();
    const stars = lvl > 0 ? '★'.repeat(lvl) : 'no stars';
    if (this.active) {
      const left = Math.max(0, Math.ceil(this.endsAt - this.game.time));
      const d = Math.round(Math.hypot(this.game.player.position.x - this.targetX, this.game.player.position.z - this.targetZ));
      return [
        { t: 'WITNESS LIVE', s: `${d} m to the blip · ${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')} left · ${stars}`, c: WITNESS_CSS },
        { t: 'Quiet them', s: `Hold the prompt ${HOLD_S} s at the witness, then choose: ${WARN_COST} dollars warning or ${PAY.petty} dollars hush`, dim: true },
        { t: 'Cancel tip', s: 'Walk away, keep the 30 dollars spent', act: () => this.endTip(false, 'TIP DROPPED', 'the witness keeps talking') },
        { t: `Career: ${this.resolved} quieted · ${this.hushed} hushed · ${this.starsCleared} half-stars cleared`, dim: true },
      ];
    }
    const out: PhoneRow[] = [
      { t: 'WITNESS TIP LINE', s: `Open ${OPEN_H}:00-${CLOSE_H}:00 · you are at ${stars}`, c: WITNESS_CSS },
      { t: 'Buy a tip', s: this.cooling()
        ? `line on hold - ${Math.ceil(this.cooldownUntil - this.game.time)} s`
        : this.open()
          ? `${TIP_COST} dollars - blip a witness ${MIN_DIST}-${MAX_DIST} m away`
          : `closed - open ${OPEN_H}:00-${CLOSE_H}:00`,
        dim: this.cooling() || !this.open(),
        act: () => this.buyTip() },
      { t: 'How hush money works', s: `Warning ${WARN_COST} dollars (no heat change) · hush ${PAY.petty} dollars clears 0.5 star while wanted`, dim: true },
    ];
    if (this.lastOutcome) out.push({ t: 'Last result', s: this.lastOutcome, dim: true });
    out.push({ t: `Career: ${this.resolved} quieted · ${this.hushed} hushed · ${this.starsCleared} half-stars cleared`, dim: true });
    return out;
  }

  // ------------------------------------------------------------ frame
  update(dt: number) {
    if (this.disposed) return;
    const phone = (this.game as any).phone;
    const appOpen = !!phone?.open && (phone as any).app === 'witnesstip';
    if (appOpen && !this.wasOpen) this.opens++;
    this.wasOpen = appOpen;
    if (!this.active) { if (this.spawned) this.removeSpawned(); return; }
    if (this.game.time >= this.endsAt) { this.endTip(false, 'TIP STALE', 'the witness vanished into the crowd'); return; }
    // 1 Hz: follow a borrowed ped, respawn a fallback if it vanished, refresh HUD/markers.
    this.acc += dt;
    if (this.acc >= 1) {
      this.acc = 0;
      if (this.borrowed) {
        const bp = this.borrowed.position;
        if (this.borrowed.alive === false || !bp) {
          this.borrowed = null;
          if (!this.spawnWitness(this.targetX, this.targetZ)) { this.endTip(false, 'WITNESS GONE', 'the witness slipped away'); return; }
        } else {
          this.targetX = bp.x; this.targetZ = bp.z;
        }
      }
      this.ring.set(this.targetX, 0.06, this.targetZ, 3.5);
      this.beam.set(this.targetX, 0, this.targetZ, 1);
      const d = Math.round(Math.hypot(this.game.player.position.x - this.targetX, this.game.player.position.z - this.targetZ));
      const left = Math.max(0, Math.ceil(this.endsAt - this.game.time));
      this.setHud(`WITNESS · ${d} m · ${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')} · ${this.level() > 0 ? '★'.repeat(this.level()) : 'clean'} · hush clears 0.5 star`);
    }
    if (this.spawned) { try { this.spawned.update(dt); } catch { /* anim optional */ } }
    this.blip.x = this.targetX; this.blip.z = this.targetZ;
    this.game.frameBlips.push(this.blip);
    const pp = this.game.player.position;
    if (!this.talking && !this.game.player.vehicle && !this.game.dead && Math.hypot(pp.x - this.targetX, pp.z - this.targetZ) < ARRIVE_M) {
      (this.game as any).interact?.offer({
        id: 'witness-tip-quiet', x: this.targetX, y: 1, z: this.targetZ, r: ARRIVE_M, priority: 6, hold: HOLD_S,
        label: `Quiet the witness - warning ${WARN_COST} or hush ${PAY.petty} dollars`, act: () => { void this.talk(); },
      });
    }
  }

  debug() {
    return {
      active: this.active,
      visible: this.active || this.wasOpen || this.talking,
      talking: this.talking,
      borrowed: !!this.borrowed,
      spawned: !!this.spawned,
      target: this.active ? [Math.round(this.targetX), Math.round(this.targetZ)] : null,
      wanted: this.level(),
      open: this.open(),
      cooling: this.cooling(),
      cooldownLeft: Math.max(0, Math.ceil(this.cooldownUntil - this.game.time)),
      resolved: this.resolved,
      hushed: this.hushed,
      starsCleared: this.starsCleared,
      opens: this.opens,
      lastOutcome: this.lastOutcome,
    };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.talking = false;
    this.borrowed = null;
    this.removeSpawned();
    this.group.visible = false;
    try { this.ring.remove(); this.beam.remove(); } catch { /* already gone */ }
    this.game.gfx.scene.remove(this.group);
    this.hud?.remove();
    this.hud = null;
    delete (this.game as any).witnessTipLine;
  }
}

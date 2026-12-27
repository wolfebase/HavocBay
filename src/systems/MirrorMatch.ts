import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { PAY } from './Bank';

const CX = 436, CZ = -112; // ring centre in the park at 451,-123 (was 226,-144, inside a car park)
// Show spot: 451,2,-112,14,436,1,-112
const DESK_X = 436, DESK_Z = -101; // desk 11 m north of the ring
const OX = 436, OZ = -115; // opponent home: just south of the ring centre, facing the desk
const NEAR = 260;
const OPEN_H = 17, CLOSE_H = 23;
const FIGHT_S = 240, ROUNDS = 5, MIRROR_DELAY = 0.4, WINDOW_S = 3;

type MirrorKind = 'jab' | 'feint' | 'dodge';
interface PendingMirror { kind: MirrorKind; t: number; }

/**
 * Mirror Match - your rival copies you. Every jab, dodge or feint you make,
 * the opponent makes 0.4 s later, so a straight fight copies itself forever.
 * Only a feint (a fake you cancel) breaks the mirror and opens a 3 s counter
 * window. Five feint-counters win the 4-minute, 5-round bout.
 */
export class MirrorMatch implements System {
  static anchor = { x: CX, z: CZ, r: 140 };
  private group = new THREE.Group();
  private ring: InstHandle;
  private windowRing: InstHandle;
  private disposed = false;
  private opp: CharacterModel | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ff3df0', size: 9 };
  private active = false;
  private timeLeft = FIGHT_S;
  private feints = 0;
  private jabCd = 0;
  private feintCd = 0;
  private windowT = 0;
  private pending: PendingMirror[] = [];
  private dodgeOff = 0;
  private dodgeDir = 1;
  private outT = 0;
  private acc = 0;
  private phoneRetry = 0;
  private lastWindowShown = false;
  private lastFightShown = false;
  private wins = 0;
  private bestFeints = 0;

  constructor(private game: Game) {
    (game as any).mirrorMatch = this;
    this.group.name = 'mirror-match';
    this.game.gfx.scene.add(this.group);
    this.build();
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 8, color: 0xff3df0, owner: this.group });
    this.windowRing = inst.add('ringThin', { x: OX, y: 0.07, z: OZ, scale: 3, color: 0x66ff99, owner: this.group });
    this.windowRing.setVisible(false);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ff9df2;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.endFight('busted'); });
    this.load();
    this.registerPhone();
    this.phoneRetry = 2;
  }

  private build() {
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2;
      const x = CX + Math.sin(a) * 8, z = CZ + Math.cos(a) * 8;
      props.add(this.group, 'barrier', { x, z, rotY: a + Math.PI, color: 0xff3df0 });
    }
    props.add(this.group, 'desk', { x: DESK_X, z: DESK_Z, rotY: Math.PI, text: 'MIRROR', color: 0xff3df0 });
    props.add(this.group, 'neon', { x: CX, y: 4.2, z: CZ + 9.5, rotY: Math.PI, text: 'MIRROR', color: 0xff3df0 });
    props.add(this.group, 'cones', { x: CX - 5, z: DESK_Z + 2, rotY: Math.PI / 2, color: 0xf0621c });
    props.add(this.group, 'lamp', { x: CX + 8, z: CZ + 12, color: 0xffd23f });
    props.add(this.group, 'crates', { x: CX - 7, z: CZ + 12, rotY: 0.3, color: 0x8a6a3a });
    const opp = new CharacterModel(MODELS.man);
    opp.applyLook(randomLook('gang', false, () => 0.53));
    opp.object.position.set(OX, 0, OZ);
    opp.object.rotation.y = Math.PI;
    opp.whenReady.then(() => opp.play('idle', 0)).catch(() => {});
    this.opp = opp;
    this.group.add(opp.object);
  }

  private isOpen() {
    const h = this.game.gfx.timeOfDay;
    return h >= OPEN_H && h < CLOSE_H;
  }

  private registerPhone() {
    const phone = (this.game as any).phone;
    if (!phone || typeof phone.registerApp !== 'function') return;
    phone.registerApp({
      key: 'mirrormatch', name: 'MIRROR', glyph: 'M', bg: '#7a1a6e',
      rows: () => [
        { t: 'Mirror Match', s: this.active ? `Round ${this.feints + 1} of ${ROUNDS} - ${Math.ceil(this.timeLeft)}s` : this.isOpen() ? 'Open 17:00-23:00' : 'Closed - opens 17:00', c: '#ff9df2' },
        { t: 'Wins', s: `${this.wins} - best ${this.bestFeints} feints`, c: '#ffd23f' },
        { t: 'Face the mirror', s: `${PAY.job} per feint, ${PAY.gig} for all 5`, act: () => this.startFight() },
      ],
    });
  }

  start() { void this.startFight(true); }
  stop() { this.endFight('quit'); }
  cancel() { this.endFight('quit'); }
  abort() { this.endFight('quit'); }
  busy(): boolean { return this.active; }

  private async startFight(force = false) {
    if (this.active || this.disposed) return;
    if (!force && !this.isOpen()) {
      this.game.hud.toast('MIRROR CLOSED', 'Opens 17:00');
      return;
    }
    if (!force) {
      const dlg = (this.game as any).dialogue;
      if (dlg && typeof dlg.play === 'function') {
        let pick: string | null = null;
        try {
          pick = await dlg.play([
            { who: 'Rival', text: 'I copy everything. Jab, dodge, feint - I do it 0.4 seconds after you.' },
            { who: 'player', text: 'Then how do I win?', choice: [{ label: 'Feint me', value: 'yes' }, { label: 'Not now', value: 'no' }] },
            { who: 'Rival', text: 'Fake a jab and cancel it. My copy leaves me open. Five times. Four minutes.' },
          ]);
        } catch { pick = 'yes'; }
        if (this.disposed || this.active || pick === 'no') return;
      }
    }
    this.active = true;
    this.timeLeft = FIGHT_S;
    this.feints = 0;
    this.windowT = 0;
    this.pending.length = 0;
    this.dodgeOff = 0;
    this.outT = 0;
    this.jabCd = 0;
    this.feintCd = 0;
    this.game.bus.emit('mission', { kind: 'start', id: 'mirror-match', text: 'Mirror Match - feint to break the copy' });
    this.game.hud.toast('MIRROR MATCH', 'Feint, then counter when the ring turns green');
    this.opp?.play('idle', 0.1);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
  }

  private endFight(reason: string) {
    if (!this.active) return;
    this.active = false;
    this.windowT = 0;
    this.pending.length = 0;
    if (reason === 'win') {
      this.wins++;
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'mirror match gig' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'mirror-match' });
      this.game.hud.toast('MIRROR BROKEN', `All 5 rounds - +${PAY.gig} dollars gig`);
      this.save();
    } else if (reason === 'timeout' || reason === 'out' || reason === 'busted') {
      this.game.bus.emit('mission', { kind: 'fail', id: 'mirror-match' });
      this.game.hud.toast(reason === 'busted' ? 'FIGHT LOST' : reason === 'out' ? 'LEFT THE RING' : 'TIME UP', `${this.feints} of ${ROUNDS} feints`);
      this.save();
    } else {
      this.game.bus.emit('mission', { kind: 'abandon', id: 'mirror-match' });
      this.game.hud.toast('MIRROR CANCELLED', `${this.feints} feints banked`);
    }
    this.opp?.play('idle', 0.1);
  }

  private doJab() {
    if (!this.active || this.jabCd > 0) return;
    this.jabCd = 0.7;
    try { this.game.player.notifyPunch(); } catch { /* player model not ready */ }
    this.pending.push({ kind: 'jab', t: MIRROR_DELAY });
  }

  private doFeint() {
    if (!this.active || this.feintCd > 0) return;
    this.feintCd = 1;
    try { this.game.player.notifyPunch(); } catch { /* player model not ready */ }
    this.pending.push({ kind: 'feint', t: MIRROR_DELAY });
  }

  private doDodge() {
    if (!this.active) return;
    this.dodgeDir = Math.random() < 0.5 ? -1 : 1;
    this.pending.push({ kind: 'dodge', t: MIRROR_DELAY });
  }

  private doCounter() {
    if (!this.active || this.windowT <= 0) return;
    const p = this.game.player.position;
    if ((p.x - OX) ** 2 + (p.z - OZ) ** 2 > 20.25) {
      this.game.hud.toast('TOO FAR', 'Get inside the ring to counter');
      return;
    }
    this.windowT = 0;
    this.feints++;
    this.game.bus.emit('cash', { amount: PAY.job, reason: 'mirror feint counter' });
    this.game.hud.toast('COUNTER!', `Feint ${this.feints} of ${ROUNDS} - +${PAY.job} dollars`);
    this.opp?.play('hit', 0.05, true);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
    if (this.feints >= ROUNDS) this.endFight('win');
  }

  private runMirror(m: MirrorKind) {
    if (!this.opp) return;
    if (m === 'jab') {
      this.opp.play('punch', 0.05, true);
      const p = this.game.player.position;
      if ((p.x - OX) ** 2 + (p.z - OZ) ** 2 < 16) {
        this.timeLeft = Math.max(0, this.timeLeft - 10);
        this.game.wanted?.addHeat(10);
        try { this.game.player.notifyHit(); } catch { /* player model not ready */ }
        this.game.hud.toast('MIRRORED JAB LANDED', '-10 seconds, +10 heat - feint instead');
      }
    } else if (m === 'feint') {
      this.opp.play('punch', 0.05, true);
      this.windowT = WINDOW_S;
    } else {
      this.dodgeOff = this.dodgeDir * 1.4;
      this.opp.play('hit', 0.05, true);
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private load() {
    try {
      const s = JSON.parse(localStorage.getItem('havocbay-mirror-match') ?? '{}');
      this.wins = Number(s.wins) || 0;
      this.bestFeints = Number(s.bestFeints) || 0;
    } catch { /* first run */ }
  }

  private save() {
    this.bestFeints = Math.max(this.bestFeints, this.feints);
    try { localStorage.setItem('havocbay-mirror-match', JSON.stringify({ wins: this.wins, bestFeints: this.bestFeints })); } catch { /* private mode */ }
  }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { this.setHud(''); return; }
    if (this.isOpen() || this.active) this.game.frameBlips.push(this.blip);

    const p = this.game.player.position;
    if (this.opp && dx * dx + dz * dz < 120 * 120) {
      this.opp.object.rotation.y = Math.atan2(p.x - OX, p.z - OZ);
      if (this.dodgeOff !== 0) {
        this.dodgeOff -= Math.sign(this.dodgeOff) * Math.min(Math.abs(this.dodgeOff), dt * 2.2);
        this.opp.object.position.set(OX + Math.cos(this.opp.object.rotation.y) * this.dodgeOff, 0, OZ - Math.sin(this.opp.object.rotation.y) * this.dodgeOff);
      } else {
        this.opp.object.position.set(OX, 0, OZ);
      }
      try { this.opp.update(dt); } catch { /* model not ready */ }
    }

    if (this.jabCd > 0) this.jabCd -= dt;
    if (this.feintCd > 0) this.feintCd -= dt;
    if (this.windowT > 0) this.windowT -= dt;
    for (let i = this.pending.length - 1; i >= 0; i--) {
      const m = this.pending[i];
      m.t -= dt;
      if (m.t <= 0) {
        this.pending.splice(i, 1);
        if (this.active) this.runMirror(m.kind);
      }
    }

    const inWindow = this.windowT > 0;
    if (inWindow !== this.lastWindowShown) {
      this.lastWindowShown = inWindow;
      this.windowRing.setColor(inWindow ? 0x66ff99 : 0xff3df0);
      this.windowRing.setVisible(inWindow);
    }
    if (this.active !== this.lastFightShown) {
      this.lastFightShown = this.active;
      this.ring.setColor(this.active ? 0xffd23f : 0xff3df0);
      if (!this.active && !inWindow) this.windowRing.setVisible(false);
    }

    // 1 Hz: fight clock, window expiry log, leaving the ring.
    this.acc += dt;
    if (this.acc >= 1) {
      this.acc = 0;
      if (this.phoneRetry > 0) { this.phoneRetry -= 1; if (this.phoneRetry === 0) this.registerPhone(); }
      if (this.active) {
        this.timeLeft -= 1;
        if ((p.x - CX) ** 2 + (p.z - CZ) ** 2 > 196) this.outT++; else this.outT = 0;
        if (this.timeLeft <= 0) this.endFight('timeout');
        else if (this.outT >= 3) this.endFight('out');
      }
    }

    const inRing = (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 121;
    const atDesk = (p.x - DESK_X) ** 2 + (p.z - DESK_Z) ** 2 < 30.25;
    const onFoot = !this.game.player.vehicle && !this.game.dead;
    if (onFoot && (inRing || atDesk)) {
      if (this.active && inRing) {
        (this.game as any).interact?.offer({ id: 'mirror-feint', x: CX, y: 1, z: CZ, r: 6, priority: 4, label: 'Feint - fake and cancel', act: () => this.doFeint() });
        if (inWindow) {
          (this.game as any).interact?.offer({ id: 'mirror-counter', x: CX, y: 1, z: CZ, r: 6, priority: 5, label: `COUNTER! - +${PAY.job} dollars`, act: () => this.doCounter() });
        }
        (this.game as any).interact?.offer({ id: 'mirror-jab', x: CX, y: 1, z: CZ, r: 6, priority: 3, label: 'Jab - he copies it', act: () => this.doJab() });
        (this.game as any).interact?.offer({ id: 'mirror-dodge', x: CX, y: 1, z: CZ, r: 6, priority: 2, label: 'Dodge - he mirrors it', act: () => this.doDodge() });
        if (!inWindow) {
          (this.game as any).interact?.offer({ id: 'mirror-quit', x: CX, y: 1, z: CZ, r: 6, priority: 1, label: 'Leave the fight', act: () => this.endFight('quit') });
        }
      } else if (!this.active && atDesk && this.isOpen()) {
        (this.game as any).interact?.offer({ id: 'mirror-start', x: DESK_X, y: 1, z: DESK_Z, r: 6, priority: 3, label: `Face the Mirror - 5 rounds, ${PAY.gig} dollars gig`, act: () => void this.startFight() });
      } else if (!this.active && atDesk) {
        (this.game as any).interact?.offer({ id: 'mirror-closed', x: DESK_X, y: 1, z: DESK_Z, r: 6, priority: 2, label: 'Mirror Match - opens 17:00', act: () => this.game.hud.toast('MIRROR CLOSED', 'Opens 17:00') });
      }
    }

    if (this.active) {
      this.setHud(inWindow
        ? `COUNTER NOW! Round ${this.feints + 1} of ${ROUNDS} - ${Math.ceil(this.timeLeft)}s`
        : `MIRROR MATCH - feint to break the copy - Round ${Math.min(ROUNDS, this.feints + 1)} of ${ROUNDS} - ${Math.ceil(this.timeLeft)}s`);
    } else if (atDesk) {
      this.setHud(this.isOpen() ? 'MIRROR MATCH - he copies every move. Feint to win.' : 'MIRROR MATCH - opens 17:00');
    } else this.setHud('');
  }

  debug() {
    return {
      active: this.active, visible: this.group.visible, open: this.isOpen(),
      feints: this.feints, round: Math.min(ROUNDS, this.feints + 1), timeLeft: Math.ceil(this.timeLeft),
      window: this.windowT > 0, pending: this.pending.length, wins: this.wins, bestFeints: this.bestFeints,
    };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.pending.length = 0;
    this.setHud('');
    this.hud?.remove();
    this.game.gfx.scene.remove(this.group);
    this.ring.remove();
    this.windowRing.remove();
    this.opp = null;
    delete (this.game as any).mirrorMatch;
  }
}

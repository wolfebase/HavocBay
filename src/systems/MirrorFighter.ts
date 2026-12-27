import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { inst, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';

// The fun is baiting a man who copies you: you fake, he copies the fake after
// 1 s and leaves his guard open - hit him while he is still copying. Strike
// straight and you trade; wait too long and he trades on you. Win 3 rounds
// in 3 minutes for PAY.gig. Fight spot on the sidewalk 11 m off the road
// centre x=246, 20 m off the cross street z=-328, so the driving lanes stay free.
const CX = 259, CZ = -308; // fight spot / rival home
const NEAR = 300;
const FIGHT_SECS = 180;
const MIRROR_DELAY = 1.0; // rival copies your last move after this
const VULN_SECS = 0.9; // window where a strike wins the round
const IDLE_TRADE_SECS = 4; // waiting this long lets him trade straight
const ROUNDS_TO_WIN = 3;
const COUNTERS_TO_LOSE = 3;
const PENALTY_SECS = 10;

type Phase = 'idle' | 'ready' | 'mirroring' | 'vulnerable' | 'between' | 'over';

const _m = new THREE.Matrix4();
const _c = new THREE.Color();

export class MirrorFighter implements System {
  static anchor = { x: CX, z: CZ, r: 140 };
  private group = new THREE.Group();
  private rings: InstBatch | null = null;
  private rival: CharacterModel | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ff5ad2', size: 9 };
  private phase: Phase = 'idle';
  private disposed = false;
  private open = false;
  private hasPeds = false;
  private fightLeft = FIGHT_SECS;
  private playerRounds = 0;
  private counters = 0;
  private idleWait = 0;
  private mirrorT = 0;
  private vulnT = 0;
  private betweenT = 0;
  private awayT = 0;
  private cooldownT = 0;
  private fakeSide = 1; // +1 = one side, -1 = the other (from player offset)
  private lastRingColor = -1;
  private lastRivalRingColor = -1;

  constructor(private game: Game) {
    (game as any).mirrorFighter = this;
    this.hasPeds = Array.isArray((game as any).pedestrians?.peds);
    this.group.name = 'mirror-fighter';
    game.gfx.scene.add(this.group);
    this.build();
    this.buildRival();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
  }

  private build() {
    // Dress the corner: stall behind the ring, neon over the road, lamp and
    // crates on the sidewalk. All x >= 258, clear of the 18 m road (237-255).
    props.add(this.group, 'stall', { x: 262.5, z: -308, rotY: -Math.PI / 2, text: 'MIRROR GYM', color: 0xff5ad2 });
    props.add(this.group, 'neon', { x: 262.5, y: 3.6, z: -304.2, rotY: -Math.PI / 2, text: 'MIRROR', color: 0xff5ad2 });
    props.add(this.group, 'lamp', { x: 258, z: -313 });
    props.add(this.group, 'crates', { x: 263.5, z: -311.5, rotY: 0.3, color: 0xb8844a });
    props.add(this.group, 'bench', { x: 260, z: -302.5, rotY: -Math.PI / 2 });
    props.add(this.group, 'barrier', { x: 261.5, z: -305.2, rotY: -Math.PI / 2, color: 0xff5ad2 });
    // One ring batch (R3): main ring under the fight, small ring under the rival.
    this.rings = inst.batch('ring', 2, { owner: this.group, base: new THREE.Matrix4().makeScale(1, 1, 1) });
    _m.makeTranslation(CX, 0.05, CZ);
    this.rings.setMatrixAt(0, _m);
    _m.makeTranslation(CX, 0.06, CZ);
    this.rings.setMatrixAt(1, _m);
    this.rings.handles[0].setColor(0xffd23f);
    this.rings.handles[1].setColor(0xff5ad2);
  }

  private buildRival() {
    this.rival = new CharacterModel(MODELS.man);
    this.rival.applyLook(randomLook('gang', false, () => 0.37));
    this.rival.object.position.set(CX, 0, CZ);
    this.rival.object.rotation.y = -Math.PI / 2; // faces the road (-x)
    this.rival.whenReady.then(() => { if (!this.disposed) this.rival?.play('idle', 0); }).catch(() => {});
    this.group.add(this.rival.object);
  }

  private isOpen() {
    const h = this.game.gfx.timeOfDay;
    return h >= 17 && h < 23;
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private sound(path: string, volume: number) {
    try { (this.game as any).audio?.play(path, { volume, position: new THREE.Vector3(CX, 1, CZ) }); } catch { /* audio optional */ }
  }

  private playRival(clip: 'idle' | 'punch' | 'hit' | 'dance', once = false) {
    try { this.rival?.play(clip, 0.08, once); } catch { /* not ready */ }
  }

  private ringColor(c: number) {
    if (c === this.lastRingColor || !this.rings) return;
    this.lastRingColor = c;
    this.rings.setColorAt(0, _c.setHex(c));
    this.rings.handles[0].setColor(c);
  }

  private rivalRingColor(c: number) {
    if (c === this.lastRivalRingColor || !this.rings) return;
    this.lastRivalRingColor = c;
    this.rings.setColorAt(1, _c.setHex(c));
    this.rings.handles[1].setColor(c);
  }

  start() {
    if (this.disposed || this.phase !== 'idle' || this.cooldownT > 0) return;
    this.phase = 'ready';
    this.fightLeft = FIGHT_SECS;
    this.playerRounds = 0;
    this.counters = 0;
    this.idleWait = 0;
    this.awayT = 0;
    if (this.rival) this.rival.object.position.set(CX, 0, CZ);
    this.playRival('idle');
    this.game.hud.toast('MIRROR FIGHT', `Fake a jab - he copies in ${MIRROR_DELAY}s. Win ${ROUNDS_TO_WIN} rounds for ${PAY.gig} dollars`);
    this.game.bus.emit('mission', { kind: 'start', id: 'mirror-fighter', text: 'Bait the mirror fighter - win 3 rounds' });
    this.sound('/assets/audio/kenney-interface-sounds/bong_001.ogg', 0.6);
  }

  stop() {
    if (this.phase === 'idle' || this.phase === 'over') return;
    this.endMatch(false, 'Walked away');
  }

  private fake() {
    if (this.phase !== 'ready' || !this.rival) return;
    // Side is read from which side of the rival the player stands on
    // (north / south of CZ) - step across to fake the other way. The mirror
    // copies the same side hands-free after 1 s.
    this.fakeSide = this.game.player.position.z >= CZ ? 1 : -1;
    this.idleWait = 0;
    this.mirrorT = MIRROR_DELAY;
    this.phase = 'mirroring';
    try { this.game.player.notifyPunch(); } catch { /* anim optional */ }
    this.game.hud.toast('FAKE', `${this.fakeSide > 0 ? 'Left' : 'Right'} - he copies in ${MIRROR_DELAY}s`);
    this.sound('/assets/audio/kenney-interface-sounds/click_001.ogg', 0.5);
  }

  private strike() {
    if (this.phase !== 'vulnerable' || !this.rival) return;
    this.playerRounds++;
    this.playRival('hit', true);
    this.rival.object.position.set(CX, 0, CZ);
    try { this.game.player.notifyPunch(); } catch { /* anim optional */ }
    this.sound('/assets/audio/kenney-interface-sounds/click_002.ogg', 0.6);
    if (this.playerRounds >= ROUNDS_TO_WIN) {
      this.endMatch(true, '');
      return;
    }
    this.game.hud.toast(`ROUND ${this.playerRounds} - YOU`, `He copied the fake. ${ROUNDS_TO_WIN - this.playerRounds} to go`);
    this.phase = 'between';
    this.betweenT = 2;
    this.rivalRingColor(0xff5ad2);
  }

  private rivalCounter() {
    if (!this.rival) return;
    this.counters++;
    this.fightLeft = Math.max(0, this.fightLeft - PENALTY_SECS);
    this.playRival('punch', true);
    this.rival.object.position.set(CX, 0, CZ);
    try { this.game.player.notifyHit(); } catch { /* anim optional */ }
    try { this.game.hurtPlayer(3, 'mirror counter'); } catch { /* player optional */ }
    this.game.shake += 0.012;
    this.game.hud.toast('HE COPIED - THEN COUNTERED', `-${PENALTY_SECS}s  Counters ${this.counters}/${COUNTERS_TO_LOSE}`);
    this.sound('/assets/audio/kenney-interface-sounds/click_002.ogg', 0.5);
    this.rivalRingColor(0xff5ad2);
    if (this.counters >= COUNTERS_TO_LOSE) this.endMatch(false, 'Knocked down three times');
    else { this.phase = 'ready'; this.idleWait = 0; }
  }

  private straightTrade() {
    // Waiting too long: he initiates and you trade straight - no bait, -10s.
    this.fightLeft = Math.max(0, this.fightLeft - PENALTY_SECS);
    this.playRival('punch', true);
    try { this.game.player.notifyPunch(); } catch { /* anim optional */ }
    this.game.hud.toast('STRAIGHT TRADE', `No bait - -${PENALTY_SECS}s. Fake first next time`);
    this.sound('/assets/audio/kenney-interface-sounds/click_001.ogg', 0.5);
    this.phase = 'ready';
    this.idleWait = 0;
  }

  private endMatch(playerWon: boolean, why: string) {
    const wasLive = this.phase !== 'idle' && this.phase !== 'over';
    this.phase = 'over';
    this.cooldownT = 25;
    if (this.rival) this.rival.object.position.set(CX, 0, CZ);
    this.ringColor(0xffd23f);
    this.rivalRingColor(0xff5ad2);
    if (playerWon) {
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'mirror fighter' });
      this.game.hud.toast('MIRROR BEATEN 3 ROUNDS', `+${PAY.gig} dollars`);
      this.game.bus.emit('mission', { kind: 'pass', id: 'mirror-fighter' });
      this.playRival('hit', true);
    } else if (wasLive) {
      this.game.hud.toast('MIRROR WINS', why || `Time up at ${this.playerRounds}/${ROUNDS_TO_WIN} rounds`);
      this.game.bus.emit('mission', { kind: 'fail', id: 'mirror-fighter' });
      this.playRival('dance', true);
    }
    if (wasLive) this.setHud('');
  }

  busy() { return this.phase === 'ready' || this.phase === 'mirroring' || this.phase === 'vulnerable' || this.phase === 'between'; }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    this.group.visible = dx * dx + dz * dz < NEAR * NEAR;
    if (!this.group.visible) { this.setHud(''); return; }
    this.open = this.isOpen();
    const p = this.game.player;
    const onFoot = !p.vehicle && !this.game.dead;
    const pd2 = (p.position.x - CX) ** 2 + (p.position.z - CZ) ** 2;

    if (this.cooldownT > 0) { this.cooldownT -= dt; if (this.cooldownT <= 0) this.phase = 'idle'; }

    if (this.phase === 'idle') {
      this.ringColor(this.open ? 0xff5ad2 : 0xffd23f);
      if (onFoot && pd2 < 49) {
        if (this.open) {
          (this.game as any).interact?.offer({
            id: 'mirror-fighter-start', x: CX, y: 1, z: CZ, r: 7, priority: 4,
            label: `Fight the mirror man - win ${ROUNDS_TO_WIN} rounds for ${PAY.gig} dollars`,
            act: () => this.start(),
          });
          this.game.frameBlips.push(this.blip);
          this.setHud('');
        } else {
          this.setHud('MIRROR opens 17:00');
        }
      } else {
        this.setHud('');
        if (this.open && pd2 < 22500) this.game.frameBlips.push(this.blip);
      }
    } else if (this.phase === 'over') {
      this.setHud('');
    }

    if (this.busy()) {
      this.fightLeft -= dt;
      if (this.fightLeft <= 0) { this.fightLeft = 0; this.endMatch(false, 'Time up'); return; }
      if (!onFoot || pd2 > 144) {
        this.awayT += dt;
        if (this.awayT > 4) { this.endMatch(false, 'Walked away'); return; }
      } else this.awayT = 0;

      if (this.phase === 'ready') {
        this.idleWait += dt;
        if (this.idleWait >= IDLE_TRADE_SECS) this.straightTrade();
      } else if (this.phase === 'mirroring' && this.rival) {
        this.mirrorT -= dt;
        if (this.mirrorT <= 0) {
          // He copies the fake: same side, same punch, guard left open.
          const rp = this.rival.object.position;
          rp.x = CX; rp.z = CZ + this.fakeSide * 0.7;
          if (this.rival) this.rival.object.rotation.y = Math.atan2(p.position.x - rp.x, p.position.z - rp.z);
          this.playRival('punch', true);
          this.vulnT = VULN_SECS;
          this.phase = 'vulnerable';
          this.rivalRingColor(0x3cdc5a);
          this.game.hud.toast('HE IS COPYING', `Strike now - ${Math.round(VULN_SECS * 100)} hundredths to go`);
        }
      } else if (this.phase === 'vulnerable') {
        this.vulnT -= dt;
        if (this.vulnT <= 0) this.rivalCounter();
      } else if (this.phase === 'between') {
        this.betweenT -= dt;
        if (this.betweenT <= 0) {
          this.phase = 'ready';
          this.idleWait = 0;
          if (this.rival) this.rival.object.position.set(CX, 0, CZ);
          this.playRival('idle');
        }
      }

      if (this.phase === 'ready' && onFoot && pd2 < 12.25) {
        (this.game as any).interact?.offer({
          id: 'mirror-fake', x: CX, y: 1, z: CZ, r: 3.5, priority: 6,
          label: 'Fake a jab - he copies it in 1s',
          act: () => this.fake(),
        });
      } else if (this.phase === 'vulnerable' && onFoot && pd2 < 12.25) {
        (this.game as any).interact?.offer({
          id: 'mirror-strike', x: CX, y: 1, z: CZ, r: 3.5, priority: 7,
          label: 'STRIKE NOW - hit the copy!',
          act: () => this.strike(),
        });
      }
      const state = this.phase === 'vulnerable' ? 'STRIKE NOW!' : this.phase === 'mirroring' ? 'He is copying...' : this.phase === 'between' ? 'Next round...' : 'Fake, then strike the copy';
      this.setHud(`MIRROR ${this.playerRounds}/${ROUNDS_TO_WIN} rounds  ${Math.ceil(this.fightLeft)}s  ${state}`);
      this.ringColor(this.phase === 'vulnerable' ? 0x3cdc5a : this.phase === 'mirroring' ? 0xffd23f : 0xff5ad2);
    }

    if (dx * dx + dz * dz < 120 * 120) {
      try {
        if (this.rival) {
          if (this.phase === 'idle' || this.phase === 'over') this.rival.object.rotation.y = Math.atan2(p.position.x - CX, p.position.z - CZ);
          this.rival.update(dt);
        }
      } catch { /* model not ready */ }
    }
  }

  debug() {
    return {
      active: this.busy(),
      visible: this.group.visible,
      phase: this.phase,
      open: this.open,
      hasPedestrians: this.hasPeds,
      playerRounds: this.playerRounds,
      counters: this.counters,
      fightLeft: Math.ceil(this.fightLeft),
      rivalReady: !!this.rival,
    };
  }

  dispose() {
    this.disposed = true;
    this.setHud('');
    this.hud?.remove();
    this.hud = null;
    this.rings?.dispose();
    this.rings = null;
    this.rival = null;
    this.game.gfx.scene.remove(this.group); // PropKit / CharacterModel own shared geometry: removal is enough
    delete (this.game as any).mirrorFighter;
  }
}

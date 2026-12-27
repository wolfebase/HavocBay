import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import { props } from '../render/PropKit';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = -384, CZ = 220;
const NEAR = 300;
const DECK_Y = 0; // ground y 0: play inside the 2.5 m ring, no dock
const BOUT_SECS = 180;
const NEED = 3;
const MAX_HITS = 6;
const GOLD = 0xffd23f;

export class DocksidePrizefight implements System {
  static anchor = { x: CX, z: CZ, r: 140 };
  private group = new THREE.Group();
  private disposed = false;
  private opp = new CharacterModel(MODELS.man ?? MODELS.woman ?? Object.values(MODELS)[0]);
  private oppX = CX; private oppZ = CZ; private dir = 0;
  private state: 'idle' | 'fight' | 'splash' = 'idle';
  private timeLeft = BOUT_SECS;
  private ringOuts = 0; private hits = 0;
  private slowT = 0; private jabCd = 0; private pushCd = 0; private punchCd = 0;
  private chargeT = 0; private chargeCd = 0; private jukeT = 0; private stamina = 1;
  private splashT = 0; private acc = 0; private lastHud = '';
  private cityPeds = false;
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 9 };
  private startRing!: InstHandle; private oppRing!: InstHandle; private splashRing!: InstHandle;
  private hud: HTMLDivElement | null = null;

  constructor(private game: Game) {
    (game as any).docksidePrizefight = this;
    this.cityPeds = Boolean((game as any).pedestrians?.peds);
    this.group.name = 'dockside-prizefight';
    this.game.gfx.scene.add(this.group);
    this.buildFront();
    this.group.add(this.opp.object);
    this.opp.applyLook(randomLook('gang', false, () => 0.31));
    this.opp.object.position.set(this.oppX, DECK_Y, this.oppZ);
    this.opp.whenReady.then(() => { if (!this.disposed) this.opp.play('idle', 0); }).catch(() => {});
    this.startRing = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 2.5, color: GOLD, owner: this.group });
    this.oppRing = inst.add('disc', { x: this.oppX, y: 0.05, z: this.oppZ, scale: 1.1, color: 0xff5533, owner: this.group, visible: false });
    this.splashRing = inst.add('ringThin', { x: this.oppX, y: 0.06, z: this.oppZ, scale: 1.5, color: 0x66ccff, owner: this.group, visible: false });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.state !== 'idle') this.endBout(false, 'You went down'); });
  }

  private buildFront() {
    // At rest: one FIGHT sign and one 2.5 m ring at -384, 220, ground y 0. No dock kit.
    props.add(this.group, 'sign', { x: CX, z: CZ - 4.5, text: 'FIGHT', color: 0xffd23f });
  }

  private isOpen(): boolean { const h = this.game.gfx.timeOfDay; return h >= 18 && h < 23; }
  private onFoot(): boolean { return !this.game.player.vehicle && !this.game.dead; }
  private oppDist(): number { const p = this.game.player.position; return Math.hypot(p.x - this.oppX, p.z - this.oppZ); }
  private outside(): boolean { return Math.hypot(this.oppX - CX, this.oppZ - CZ) > 2.05; }
  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }
  private sound(path: string, vol = 0.5) { try { (this.game as any).audio?.play(path, { volume: vol }); } catch { /* optional */ } }

  private start() {
    if (this.state !== 'idle' || !this.isOpen() || !this.onFoot()) return;
    this.state = 'fight'; this.timeLeft = BOUT_SECS; this.ringOuts = 0; this.hits = 0;
    this.opp.object.visible = true;
    this.oppX = CX; this.oppZ = CZ; this.slowT = 0; this.jabCd = 0; this.pushCd = 0; this.punchCd = 0; this.chargeT = 0; this.stamina = 1;
    this.startRing.setVisible(false); this.oppRing.setVisible(true);
    this.game.bus.emit('mission', { kind: 'start', id: 'dockside-prizefight', text: 'Ring him out 3 times' });
    this.game.hud.toast('RING-OUT BOUT', 'Jab to slow him, push him off the dock');
    this.sound('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', 0.5);
  }

  private jab() {
    if (this.state !== 'fight' || this.jabCd > 0 || this.oppDist() > 3.2) return;
    this.jabCd = 0.8; this.slowT = 2.5;
    (this.game.player as any).notifyPunch?.();
    this.sound('/assets/audio/kenney-interface-sounds/click_001.ogg', 0.45);
    this.game.hud.toast('JAB', 'He is slowed - push him toward the edge');
  }

  private push() {
    if (this.state !== 'fight' || this.pushCd > 0 || this.oppDist() > 3.2) return;
    this.pushCd = 1.2;
    const p = this.game.player.position;
    const dx = this.oppX - p.x, dz = this.oppZ - p.z;
    const d = Math.hypot(dx, dz) || 1;
    this.oppX += (dx / d) * 1.5; this.oppZ += (dz / d) * 1.5;
    this.dir = Math.atan2(dx, dz);
    (this.game.player as any).notifyPunch?.();
    this.opp.play('hit', 0.05, true);
    this.sound('/assets/audio/kenney-interface-sounds/drop_001.ogg', 0.5);
    if (this.outside()) this.ringOut(); else this.setHud(`PUSHED - ring-outs ${this.ringOuts}/${NEED} - hits taken ${this.hits}/${MAX_HITS}`);
  }

  private ringOut() {
    this.ringOuts++;
    this.game.bus.emit('cash', { amount: PAY.job, reason: 'dockside ring-out' });
    this.sound('/assets/audio/kenney-interface-sounds/bong_001.ogg', 0.6);
    try { (this.game as any).pedestrians?.scare?.(new THREE.Vector3(this.oppX, 1, this.oppZ), 22); } catch { /* optional */ }
    if (this.ringOuts >= NEED) {
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'dockside prizefight gig' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'dockside-prizefight' });
      this.state = 'splash'; this.splashT = 0;
      this.game.hud.toast('GIG WON', `3 ring-outs - +${PAY.job + PAY.gig} dollars`);
      return;
    }
    this.state = 'splash'; this.splashT = 0;
    this.game.hud.toast('RING-OUT!', `${this.ringOuts}/${NEED} - +${PAY.job} dollars`);
  }

  private endBout(win: boolean, reason: string) {
    const wasFight = this.state === 'fight' || this.state === 'splash';
    this.state = 'idle';
    this.oppX = CX; this.oppZ = CZ; this.slowT = 0; this.chargeT = 0;
    if (wasFight) this.game.bus.emit('mission', { kind: win ? 'pass' : 'fail', id: 'dockside-prizefight' });
    if (!win) this.game.hud.toast('BOUT OVER', reason);
    this.setHud('');
  }

  private stepOpponent(d: number) {
    const p = this.game.player.position;
    const dx = this.oppX - p.x, dz = this.oppZ - p.z;
    const dist = Math.hypot(dx, dz);
    this.slowT = Math.max(0, this.slowT - d);
    this.jabCd = Math.max(0, this.jabCd - d);
    this.pushCd = Math.max(0, this.pushCd - d);
    this.punchCd = Math.max(0, this.punchCd - d);
    this.chargeCd = Math.max(0, this.chargeCd - d);
    this.jukeT = Math.max(0, this.jukeT - d);
    let want = Math.atan2(dx, dz);
    let speed = 0;
    if (this.chargeT > 0) {
      this.chargeT -= d;
      want = Math.atan2(-dx, -dz);
      speed = 4.4;
    } else if (dist < 9) {
      if (dist < 5 && this.jukeT <= 0) { this.jukeT = 2.2; want += Math.random() < 0.5 ? 1.3 : -1.3; }
      if (dist > 3.2 && dist < 8 && this.stamina > 0.35 && this.slowT <= 0 && this.chargeCd <= 0) {
        this.chargeT = 0.8; this.chargeCd = 2.6; this.stamina -= 0.25;
      }
      speed = this.slowT > 0 ? 1.1 : 3.1 + this.stamina * 1.5;
      if (dist < 1.7 && this.punchCd <= 0) {
        this.punchCd = 1.4;
        this.opp.play('punch', 0.05, true);
        this.hits++;
        this.timeLeft = Math.max(0, this.timeLeft - 10);
        (this.game.player as any).notifyHit?.();
        this.sound('/assets/audio/kenney-interface-sounds/drop_002.ogg', 0.5);
        this.game.hud.toast('HIT TAKEN', `-${10} seconds - ${this.hits}/${MAX_HITS} hits`);
        if (this.hits >= MAX_HITS) { this.endBout(false, 'Six hits - the crowd calls it off'); return; }
      }
    }
    if (speed > 0) {
      const off = want - this.dir;
      this.dir += Math.atan2(Math.sin(off), Math.cos(off)) * Math.min(1, d * 3.5);
      let nx = this.oppX + Math.sin(this.dir) * speed * d;
      let nz = this.oppZ + Math.cos(this.dir) * speed * d;
      const rr = Math.hypot(nx - CX, nz - CZ);
      if (rr > 1.85) { nx = CX + (nx - CX) / rr * 1.85; nz = CZ + (nz - CZ) / rr * 1.85; }
      this.oppX = nx; this.oppZ = nz;
    } else {
      const off = Math.atan2(-dx, -dz) - this.dir;
      this.dir += Math.atan2(Math.sin(off), Math.cos(off)) * Math.min(1, d * 3);
    }
    this.opp.object.position.set(this.oppX, DECK_Y, this.oppZ);
    this.opp.object.rotation.y = this.dir;
    this.opp.locomote(speed);
    this.opp.update(d);
    this.oppRing.set(this.oppX, DECK_Y + 0.05, this.oppZ, this.slowT > 0 ? 1.5 : 1.1);
    this.oppRing.setColor(this.slowT > 0 ? 0xffd23f : 0xff5533);
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    this.group.visible = dx * dx + dz * dz < NEAR * NEAR;
    if (!this.group.visible) { this.setHud(''); return; }
    this.cityPeds = Boolean((this.game as any).pedestrians?.peds);
    const open = this.isOpen();
    if (open) this.game.frameBlips.push(this.blip);
    if (this.state === 'idle') {
      const p = this.game.player.position;
      this.opp.object.visible = false; // at rest: only sign + ring
      this.opp.object.position.set(this.oppX, DECK_Y, this.oppZ);
      this.opp.object.rotation.y = Math.atan2(p.x - this.oppX, p.z - this.oppZ);
      this.opp.locomote(0); this.opp.update(dt);
      this.oppRing.setVisible(false);
      this.startRing.setVisible(true);
      if (open && this.onFoot() && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 49) {
        (this.game as any).interact?.offer({
          id: 'dockside-prizefight-start', x: CX, y: 1, z: CZ, r: 5, priority: 4,
          label: `Prizefight - ring him out 3 times - ${PAY.job} dollars each`,
          act: () => this.start(),
        });
      }
      this.setHud(open && this.onFoot() && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 49 ? 'Prizefight open 18:00-23:00 - ring him out, do not knock him out' : '');
      return;
    }
    if (this.state === 'splash') {
      this.splashT += dt;
      this.opp.object.position.set(this.oppX, Math.max(-0.7, -this.splashT * 0.5), this.oppZ);
      this.splashRing.setVisible(true);
      this.splashRing.set(this.oppX, 0.06, this.oppZ, 1.5 + this.splashT * 1.8);
      this.oppRing.setVisible(false);
      if (this.splashT > 1.6) {
        this.splashRing.setVisible(false); this.oppRing.setVisible(true);
        if (this.ringOuts >= NEED) { this.state = 'idle'; this.oppX = CX; this.oppZ = CZ; this.opp.object.position.set(this.oppX, DECK_Y, this.oppZ); this.opp.play('idle', 0); }
        else { this.state = 'fight'; this.oppX = CX; this.oppZ = CZ; this.opp.object.position.set(this.oppX, DECK_Y, this.oppZ); this.opp.play('idle', 0); }
      }
      return;
    }
    this.startRing.setVisible(false);
    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.endBout(false, 'Time - he stayed on the dock'); return; }
    this.acc += dt;
    if (this.acc >= 1) {
      this.acc = 0;
      const moving = this.chargeT > 0 || this.oppDist() < 9;
      this.stamina = THREE.MathUtils.clamp(this.stamina + (moving ? -0.07 : 0.06), 0.15, 1);
    }
    const nearOpp = this.onFoot() && this.oppDist() < 3.2;
    if (nearOpp && this.pushCd <= 0) {
      (this.game as any).interact?.offer({ id: 'dockside-push', x: this.oppX, y: 1, z: this.oppZ, r: 3.5, priority: 6, label: 'Push him toward the edge', act: () => this.push() });
    }
    if (nearOpp && this.jabCd <= 0) {
      (this.game as any).interact?.offer({ id: 'dockside-jab', x: this.oppX, y: 1, z: this.oppZ, r: 3.5, priority: 5, label: 'Jab - slow him down', act: () => this.jab() });
    }
    this.stepOpponent(Math.min(dt, 0.05));
    this.setHud(`RING-OUTS ${this.ringOuts}/${NEED} - hits ${this.hits}/${MAX_HITS} - ${Math.ceil(this.timeLeft)}s - stamina ${Math.round(this.stamina * 100)}%`);
  }

  debug() {
    return { active: this.state === 'fight', visible: this.group.visible, state: this.state, ringOuts: this.ringOuts, hits: this.hits, timeLeft: Math.round(this.timeLeft), open: this.isOpen(), cityPeds: this.cityPeds, oppX: Math.round(this.oppX * 10) / 10, oppZ: Math.round(this.oppZ * 10) / 10 };
  }
  busy(): boolean { return this.state === 'fight' || this.state === 'splash'; }

  dispose() {
    this.disposed = true;
    this.game.gfx.scene.remove(this.group);
    this.startRing?.remove(); this.oppRing?.remove(); this.splashRing?.remove();
    this.hud?.remove();
    delete (this.game as any).docksidePrizefight;
  }
}

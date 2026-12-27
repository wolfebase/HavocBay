import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

// S790 - Witness Panic Pro. Extends game.feature('Witnesses') and
// game.feature('WitnessBribes') without rebuilding either: Witnesses owns the
// 45 m sight check and the 4-7 s call-in timers, we only intercept a pending
// group before it resolves. A hold-1 s offer opens a 3-choice response
// (chase off / bribe PAY.petty / scare) that silences the whole group.
// A 5-minute shift at the neon strip (123, -41) strings 4 blipped encounters
// in order; each pays PAY.petty (quiet streets pay double) and finishing
// pays PAY.job. Masked witnesses (35%) must be read with a hold-1 s offer
// before their read window closes, or heat rises half a star.
// Perf: one blip, at most one shift ped, spontaneous scan at 1 Hz, and the
// scan is skipped when wanted is 0 and no shift is live.
const HUB = { x: 123, z: -41 };
const NEAR = 300;
const RANGE = 4;
const WALK_R = 6;
const SHIFT_S = 300;
const SHIFT_GOAL = 4;
const HOLD_S = 1;
const MASK_CHANCE = 0.35;
const QUIET_CHANCE = 0.2;
const MASK_WINDOW = 8;

interface WitnessLike {
  ped: { position: THREE.Vector3; alive: boolean; y?: number };
  t: number;
  group: number;
  pending: number;
  district?: string;
}

interface Encounter {
  x: number; z: number;
  masked: boolean;
  quiet: boolean;
  readLeft: number; // seconds left to read a masked description, once the player is near
  armed: boolean;   // read window started
  paid: boolean;
}

const DESCS = [
  'dark jacket, red cap, tall build',
  'pale hoodie, backpack, scarred hand',
  'neon windbreaker, short hair, gold chain',
  'grey coat, mask pulled high, left-eye limp',
];

export class WitnessPanicPro implements System {
  static anchor = { x: HUB.x, z: HUB.z, r: 90 };
  private group = new THREE.Group();
  private hubRing: InstHandle;
  private targetRing: InstHandle;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: HUB.x, z: HUB.z, color: '#ff4455', size: 10 };
  private disposed = false;
  private offered = false;
  private acc = 0;
  private cached: WitnessLike | null = null;
  private choosing = new Set<number>();
  private cancels = 0;
  private maskedRead = 0;
  private shifts = 0;
  private shiftLeft = 0;
  private handled = 0;
  private enc: Encounter | null = null;
  private model: CharacterModel | null = null;
  private encSeed = 0;

  constructor(private game: Game) {
    (game as any).witnessPanicPro = this;
    this.group.name = 'witness-panic-pro';
    this.game.gfx.scene.add(this.group);
    this.hubRing = inst.add('ring', { x: HUB.x, y: 0.05, z: HUB.z, scale: 2.4, color: 0xff2fd6, owner: this.group });
    this.targetRing = inst.add('ring', { x: HUB.x, y: 0.05, z: HUB.z, scale: 2.2, color: 0xff4455, owner: this.group });
    this.targetRing.setVisible(false);
    try {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 16px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      this.game.hud.region('bc').appendChild(this.hud);
    } catch { this.hud = null; }
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.shiftLeft > 0) this.endShift(false, 'You went down'); });
  }

  debug() {
    return {
      active: this.shiftLeft > 0 || this.cached !== null,
      visible: this.offered || this.shiftLeft > 0 || this.hubRing.visible,
      shift: this.shiftLeft > 0,
      handled: this.handled,
      goal: SHIFT_GOAL,
      left: Math.ceil(Math.max(0, this.shiftLeft)),
      cancels: this.cancels,
      maskedRead: this.maskedRead,
      shifts: this.shifts,
      masked: this.enc?.masked ?? false,
      quiet: this.enc?.quiet ?? false,
    };
  }

  busy(): boolean { return this.shiftLeft > 0; }

  private get shifting(): boolean { return this.shiftLeft > 0; }

  private witnessList(): WitnessLike[] {
    const w = this.game.feature<{ witnesses?: unknown }>('Witnesses') ?? (this.game as any).witnesses;
    const list = w?.witnesses;
    return Array.isArray(list) ? (list as WitnessLike[]) : [];
  }

  private wantedLevel(): number {
    try { return this.game.wanted?.level || 0; } catch { return 0; }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private floater(text: string, x: number, y: number, z: number, color: string) {
    const f = (this.game as any).floaters;
    if (f && typeof f.spawn === 'function') {
      try { f.spawn(text, new THREE.Vector3(x, y, z), color, 1); } catch { /* optional */ }
    }
  }

  private sound(x: number, z: number, ok = true) {
    try {
      (this.game as any).audio?.play(ok ? '/assets/audio/kenney-interface-sounds/success_001.ogg' : '/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.45, position: new THREE.Vector3(x, 1.2, z) });
    } catch { /* audio optional */ }
  }

  private walkOff(ped: any) {
    if (!ped || ped.alive === false) return;
    const pp = this.game.player.position;
    let dx = ped.position.x - pp.x, dz = ped.position.z - pp.z;
    const d = Math.hypot(dx, dz);
    if (d < 0.01) { dx = 1; dz = 0; } else { dx /= d; dz /= d; }
    const tx = ped.position.x + dx * 18, tz = ped.position.z + dz * 18;
    const peds = (this.game as any).pedestrians;
    if (peds && typeof peds.goTo === 'function') {
      try {
        peds.goTo(ped, tx, tz, (q: any) => {
          if (q && peds.beh && typeof peds.beh.setAct === 'function') { try { peds.beh.setAct(q, 'stand', 3, null); } catch { /* keep walking */ } }
        }, 2.2);
        return;
      } catch { /* fall through */ }
    }
    ped.mode = 'direct'; ped.tx = tx; ped.tz = tz; ped.speedOv = 2.2;
    ped.state = 'walk'; ped.act = 'none'; ped.actT = 0; ped.clip = null; ped.arrive = null;
    ped.yaw = Math.atan2(dx, dz);
  }

  // Remove every witness of this crime group in place (Witnesses iterates
  // the same array) and walk them off.
  private silenceGroup(group: number): number {
    const list = this.witnessList();
    let n = 0;
    for (let i = list.length - 1; i >= 0; i--) {
      if (list[i].group !== group) continue;
      this.walkOff(list[i].ped);
      list.splice(i, 1);
      n++;
    }
    return n;
  }

  private liveWitness(group: number): WitnessLike | null {
    for (const w of this.witnessList()) {
      if (w.group === group && w.ped && w.ped.alive !== false && w.t > 0) return w;
    }
    return null;
  }

  private nearPlayer(x: number, z: number, r: number): boolean {
    const p = this.game.player.position;
    return (p.x - x) ** 2 + (p.z - z) ** 2 <= r * r;
  }

  private async respond(group: number) {
    if (this.disposed || this.choosing.has(group)) return;
    const first = this.liveWitness(group);
    if (!first || !this.nearPlayer(first.ped.position.x, first.ped.position.z, WALK_R)) return;
    this.choosing.add(group);
    let pick: string | null = null;
    const d = (this.game as any).dialogue;
    if (d && typeof d.play === 'function') {
      try {
        pick = await d.play([
          { who: 'Witness', text: 'I saw you. I am calling it in - right now!' },
          { who: 'player', text: 'Not on my watch.', choice: [
            { label: 'Chase them off', value: 'chase' },
            { label: `Bribe - ${PAY.petty} dollars`, value: 'bribe' },
            { label: 'Scare them quiet', value: 'scare' },
          ] },
        ]);
      } catch { pick = null; }
    }
    this.choosing.delete(group);
    if (this.disposed || !pick) return;
    const w = this.liveWitness(group);
    if (!w || !this.nearPlayer(w.ped.position.x, w.ped.position.z, WALK_R)) {
      this.game.hud.toast('TOO LATE', 'They got away and the call went through');
      return;
    }
    if (pick === 'bribe' && this.game.player.cash < PAY.petty) {
      this.game.hud.toast('SHORT ON CASH', `${PAY.petty} dollars needed - chase or scare them instead`);
      return;
    }
    const x = w.ped.position.x, z = w.ped.position.z;
    if (pick === 'bribe') this.game.bus.emit('cash', { amount: -PAY.petty, reason: 'witness panic bribe' });
    if (this.silenceGroup(group) <= 0) return;
    this.cancels++;
    if (pick === 'chase') {
      this.game.hud.toast('WITNESS CHASED OFF', 'Call cancelled - they ran');
      this.floater('CHASED OFF', x, w.ped.position.y + 2.2, z, '#39c8ff');
    } else if (pick === 'bribe') {
      this.game.hud.toast('CALL SILENCED', `${PAY.petty} dollars - no call, no heat`);
      this.floater('BOUGHT OFF', x, w.ped.position.y + 2.2, z, '#ffd23f');
    } else {
      this.game.hud.toast('SCARED QUIET', 'They pocket the phone - no call made');
      this.floater('SCARED OFF', x, w.ped.position.y + 2.2, z, '#8be28b');
    }
    this.sound(x, z);
  }

  private startShift() {
    if (this.shifting || this.disposed || this.game.dead || this.game.player.vehicle) return;
    this.handled = 0;
    this.shiftLeft = SHIFT_S;
    this.game.bus.emit('mission', { kind: 'start', id: 'witness-panic-pro', text: `Scare off ${SHIFT_GOAL} witnesses at the neon strip` });
    this.game.hud.toast('PANIC PRO SHIFT', `${SHIFT_GOAL} witnesses in ${SHIFT_S} s - each pays ${PAY.petty} dollars, finish pays ${PAY.job} dollars`);
    this.sound(HUB.x, HUB.z);
    this.spawnEncounter();
  }

  private spawnEncounter() {
    this.clearModel();
    if (!this.shifting) return;
    const ang = 0.7 + this.handled * 1.6;
    const r = 15 + (this.handled % 3) * 3;
    const masked = this.handled === 1 ? true : Math.random() < MASK_CHANCE;
    const quiet = Math.random() < QUIET_CHANCE;
    this.enc = { x: HUB.x + Math.cos(ang) * r, z: HUB.z + Math.sin(ang) * r, masked, quiet, readLeft: MASK_WINDOW, armed: false, paid: false };
    const female = this.handled % 2 === 1;
    const m = new CharacterModel(female ? MODELS.woman : MODELS.man);
    try { m.applyLook(randomLook('casual', female, () => 0.15 + this.handled * 0.17)); } catch { /* default look */ }
    m.object.position.set(this.enc.x, 0, this.enc.z);
    m.object.rotation.y = Math.atan2(HUB.x - this.enc.x, HUB.z - this.enc.z);
    m.whenReady.then(() => { if (!this.disposed) { try { m.play('idle', 0); } catch { /* clip optional */ } } }).catch(() => {});
    this.group.add(m.object);
    this.model = m;
    this.encSeed = Math.random() * Math.PI * 2;
  }

  private clearModel() {
    if (!this.model) return;
    try { this.group.remove(this.model.object); } catch { /* already gone */ }
    this.model = null;
  }

  private payEncounter(why: string) {
    const enc = this.enc;
    if (!enc || enc.paid || !this.shifting) return;
    if (!this.nearPlayer(enc.x, enc.z, WALK_R)) return;
    enc.paid = true;
    const pay = enc.quiet ? PAY.petty * 2 : PAY.petty;
    this.game.bus.emit('cash', { amount: pay, reason: `witness panic encounter ${this.handled + 1}` });
    if (enc.masked) {
      this.maskedRead++;
      this.game.hud.toast(`WITNESS ${this.handled + 1}/${SHIFT_GOAL} READ`, `Masked: ${DESCS[this.handled % DESCS.length]} - +${pay} dollars`);
    } else {
      this.game.hud.toast(`WITNESS ${this.handled + 1}/${SHIFT_GOAL} SCARED OFF`, `${why} - +${pay} dollars${enc.quiet ? ' (quiet street, double)' : ''}`);
    }
    this.floater(enc.masked ? 'IDENTIFIED' : 'SCARED OFF', enc.x, 2.2, enc.z, enc.masked ? '#39c8ff' : '#8be28b');
    this.sound(enc.x, enc.z);
    this.handled++;
    this.advance();
  }

  private advance() {
    if (this.handled >= SHIFT_GOAL) { this.finishShift(); return; }
    this.spawnEncounter();
  }

  private finishShift() {
    if (!this.shifting) return;
    this.shifts++;
    this.game.bus.emit('cash', { amount: PAY.job, reason: 'witness panic shift complete' });
    this.game.bus.emit('mission', { kind: 'pass', id: 'witness-panic-pro', text: `${SHIFT_GOAL} witnesses handled - +${PAY.job} dollars` });
    this.game.hud.toast('SHIFT COMPLETE!', `${SHIFT_GOAL} witnesses handled - +${PAY.job} dollars on top of encounter pay`);
    this.endShift(true);
  }

  private endShift(win: boolean, why = '') {
    if (!this.shifting && !this.model) return;
    this.shiftLeft = 0;
    this.enc = null;
    this.clearModel();
    this.targetRing.setVisible(false);
    this.setHud('');
    if (!win && why) {
      this.game.bus.emit('mission', { kind: 'fail', id: 'witness-panic-pro', text: why });
      this.game.hud.toast('SHIFT OVER', `${why} - ${this.handled}/${SHIFT_GOAL} handled`);
    }
  }

  // 1 Hz rescan for the nearest pending call-in near the player. Uses the
  // live Witnesses list (which already applied the 45 m sight check); we
  // never re-check line of sight here.
  private pollSpontaneous() {
    this.cached = null;
    if (this.game.dead || this.game.player.vehicle) return;
    if (this.wantedLevel() === 0 && this.witnessList().length === 0) return;
    const p = this.game.player.position;
    let bestD2 = RANGE * RANGE;
    for (const w of this.witnessList()) {
      if (!w.ped || w.ped.alive === false || w.t <= 0 || this.choosing.has(w.group)) continue;
      const d2 = (w.ped.position.x - p.x) ** 2 + (w.ped.position.z - p.z) ** 2;
      if (d2 <= bestD2) { bestD2 = d2; this.cached = w; }
    }
  }

  update(dt: number) {
    this.offered = false;
    if (dt <= 0 || this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const camHub = Math.hypot(cam.x - HUB.x, cam.z - HUB.z);
    const near = camHub < NEAR;
    this.group.visible = near || this.shifting;
    this.hubRing.setVisible(near && !this.shifting);
    this.hubRing.setColor(this.shifting ? 0x3cdc5a : 0xff2fd6);
    const p = this.game.player;
    const interact = (this.game as any).interact;

    // Hub: start a shift.
    if (!this.shifting && !p.vehicle && !this.game.dead && interact?.offer && (p.position.x - HUB.x) ** 2 + (p.position.z - HUB.z) ** 2 < 36) {
      this.offered = true;
      interact.offer({
        id: 'witness-panic-pro-shift', x: HUB.x, y: 1, z: HUB.z, r: 6, priority: 3, hold: HOLD_S,
        label: `Start panic shift - ${SHIFT_GOAL} witnesses, finish ${PAY.job} dollars`,
        act: () => this.startShift(),
      });
    }

    // 1 Hz poll for spontaneous call-ins.
    if (!this.shifting) {
      this.acc += dt;
      if (this.acc >= 1) { this.acc = 0; this.pollSpontaneous(); }
    } else {
      this.acc = 0;
      this.cached = null;
    }

    if (this.shifting) {
      this.shiftLeft -= dt;
      if (this.shiftLeft <= 0) { this.endShift(false, 'Time ran out'); return; }
      const enc = this.enc;
      if (enc) {
        this.blip.x = enc.x; this.blip.z = enc.z;
        this.blip.color = enc.masked ? '#ff6a3a' : enc.quiet ? '#c26a9e' : '#ff4455';
        this.game.frameBlips.push(this.blip);
        this.targetRing.set(enc.x, 0.06, enc.z, enc.masked ? 2.6 : 2.2);
        this.targetRing.setColor(enc.masked ? 0xff6a3a : 0xff4455);
        this.targetRing.setVisible(true);
        if (this.model && near) {
          this.model.object.position.set(enc.x + Math.sin(this.game.time * 0.8 + this.encSeed) * 0.12, 0, enc.z);
          this.model.object.rotation.y = Math.atan2(p.position.x - enc.x, p.position.z - enc.z);
          this.model.update(dt);
        }
        if (!p.vehicle && !this.game.dead && interact?.offer && (p.position.x - enc.x) ** 2 + (p.position.z - enc.z) ** 2 <= RANGE * RANGE) {
          this.offered = true;
          const pay = enc.quiet ? PAY.petty * 2 : PAY.petty;
          interact.offer({
            id: `witness-panic-pro-enc-${this.handled}`, x: enc.x, y: 1, z: enc.z, r: RANGE, priority: 7, hold: HOLD_S,
            label: enc.masked
              ? `Hold to read masked witness ${this.handled + 1}/${SHIFT_GOAL} - +${pay} dollars`
              : `Hold to scare witness ${this.handled + 1}/${SHIFT_GOAL} - +${pay} dollars${enc.quiet ? ' (quiet, double)' : ''}`,
            act: () => this.payEncounter('Scared off'),
          });
        }
        // Masked read window: starts once the player is close, then counts down.
        if (enc.masked && !enc.armed && (p.position.x - enc.x) ** 2 + (p.position.z - enc.z) ** 2 <= 144) enc.armed = true;
        if (enc.masked && enc.armed && !enc.paid) {
          enc.readLeft -= dt;
          if (enc.readLeft <= 0) {
            this.game.wanted.addHeat(50);
            this.game.hud.toast('DESCRIPTION MISSED', 'The masked witness got away - half a star of heat');
            this.floater('HEAT!', enc.x, 2.2, enc.z, '#ff4455');
            this.sound(enc.x, enc.z, false);
            enc.paid = true;
            this.handled++;
            this.advance();
          }
        }
        const secs = Math.ceil(Math.max(0, this.shiftLeft));
        this.setHud(`PANIC SHIFT - ${this.handled}/${SHIFT_GOAL} handled - ${secs} s left${enc.masked ? ` - masked: read window ${Math.max(0, enc.readLeft).toFixed(1)} s` : ''}`);
      }
      return;
    }

    // Spontaneous call-in: hold-1 s offer, then the 3-choice response.
    if (this.cached && !p.vehicle && !this.game.dead && interact?.offer) {
      const w = this.cached;
      if (w.ped.alive !== false && w.t > 0 && this.nearPlayer(w.ped.position.x, w.ped.position.z, RANGE)) {
        this.offered = true;
        interact.offer({
          id: 'witness-panic-pro-call', x: w.ped.position.x, y: w.ped.position.y + 1.2, z: w.ped.position.z,
          r: RANGE, priority: 8, hold: HOLD_S,
          label: `Hold to stop the call - ${Math.max(0, w.t).toFixed(1)} s left`,
          act: () => this.respond(w.group),
        });
        this.setHud(`Witness about to call it in - ${Math.max(0, w.t).toFixed(1)} s left - hold, then choose: chase, bribe ${PAY.petty} dollars, or scare`);
      } else {
        this.cached = null;
        this.setHud('');
      }
    } else if (!this.shifting) {
      this.setHud('');
    }
  }

  dispose() {
    this.disposed = true;
    this.clearModel();
    this.hubRing.remove();
    this.targetRing.remove();
    this.setHud('');
    this.hud?.remove();
    this.hud = null;
    this.choosing.clear();
    this.game.gfx.scene.remove(this.group);
    delete (this.game as any).witnessPanicPro;
  }
}

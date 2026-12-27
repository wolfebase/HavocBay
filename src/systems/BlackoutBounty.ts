/**
 * S1586 Blackout Bounty - pay the dark, keep the heat.
 * 21:00-03:00, on foot at (-24, -176) on the pavement of street z = -164 (at rest only a POWER sign + 2.5 m ring). A 4-minute push-your-luck run over 6
 * glowing crates: every grab adds 12 heat and lights a flashlight ped closer,
 * heat cools 3/s in the dark (1 Hz check, ped proximity adds more), and a bail
 * offer is always open - bail anywhere to bank the pot and halve the heat.
 * Reaching 60 heat on the 1 Hz check cooks the run: no pot. All 6 crates
 * auto-bank with a PAY.gig bonus on top of PAY.job per crate.
 */
import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { PAY } from './Bank';

const CX = -24;
const CZ = -176;
const NEAR = 300;
const RUN_S = 240;
const HEAT_MAX = 60;
const HEAT_PER_CRATE = 12;
// Along the z = -164 pavement (4.5 m wide, z -173 to -177.5): 6 m apart, 2 m free to walk between crates.
const CRATE_POS: { x: number; z: number }[] = [
  { x: -38, z: -176 }, { x: -33, z: -176 }, { x: -28, z: -176 },
  { x: -23, z: -176 }, { x: -18, z: -176 }, { x: -13, z: -176 },
];
const SIGN = { x: CX, z: CZ }; // rest front: POWER sign + 2.5 m ring only, on the pavement north of z = -164
interface WantedLike { level: number; heat?: number; addHeat(h: number): void }
interface WeatherLike { name?: string; setWeather(name: string, immediate?: boolean): void }

interface Ped {
  model: CharacterModel;
  x: number; z: number; hx: number; hz: number;
  orb: InstHandle;
  spotCd: number;
  ready: boolean;
}

export class BlackoutBounty implements System {
  static anchor = { x: CX, z: CZ, r: 140 };

  private group = new THREE.Group();
  private disposed = false;
  private active = false;
  private timeLeft = 0;
  private grabbed = 0;
  private runHeat = 0;
  private taken: boolean[] = [false, false, false, false, false, false];
  private crateBox: InstHandle[] = [];
  private crateRing: InstHandle[] = [];
  private frontRing: InstHandle;
  private peds: Ped[] = [];
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private heatAcc = 0;
  private pulse = 0;
  private wxHeld: string | null = null;

  constructor(private game: Game) {
    (game as any).blackoutBounty = this;
    this.group.name = 'blackout-bounty';
    this.group.userData.noBatch = true;
    this.game.gfx.scene.add(this.group);
    // At rest only a POWER sign + 2.5 m ring on the pavement; crates appear only while a run is live.
    props.add(this.group, 'sign', { x: SIGN.x, z: SIGN.z, rotY: 0, text: 'POWER', color: 0xffc21a });
    for (let i = 0; i < CRATE_POS.length; i++) {
      const c = CRATE_POS[i];
      const box = inst.add('box', { x: c.x, y: 0.6, z: c.z, sx: 1.25, sy: 1.25, sz: 1.25, color: 0x35e0ff, owner: this.group });
      const ring = inst.add('ring', { x: c.x, y: 0.06, z: c.z, scale: 2.1, color: 0x35e0ff, owner: this.group });
      box.setVisible(false); ring.setVisible(false);
      this.crateBox.push(box); this.crateRing.push(ring);
    }
    this.frontRing = inst.add('ring', { x: SIGN.x, y: 0.06, z: SIGN.z, scale: 2.5, color: 0xffc21a, owner: this.group });
    this.makePeds();
    try {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 16px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      this.hud.style.display = 'none';
      this.game.hud.region('bc').appendChild(this.hud);
    } catch { this.hud = null; }
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.endRun(false, 'You went down in the dark - pot lost'); });
  }

  private makePeds(): void {
    const homes: { x: number; z: number }[] = [
      { x: -38, z: -176 }, { x: -24, z: -176 }, { x: -12, z: -176 },
    ];
    for (let i = 0; i < homes.length; i++) {
      const model = new CharacterModel(MODELS[i % 2 ? 'woman' : 'man']);
      model.applyLook(randomLook('worker', i % 2 === 1, () => 0.2 + i * 0.13));
      model.object.position.set(homes[i].x, 0, homes[i].z);
      model.object.visible = false; // run only
      model.whenReady.then(() => model.play('idle', 0)).catch(() => {});
      this.group.add(model.object);
      const orb = inst.add('orb', { x: homes[i].x, y: 1.2, z: homes[i].z, scale: 0.16, color: 0xfff2b0, owner: this.group });
      orb.setVisible(false);
      this.peds.push({ model, x: homes[i].x, z: homes[i].z, hx: homes[i].x, hz: homes[i].z, orb, spotCd: 0, ready: false });
      this.peds[i].ready = true;
    }
  }

  private setRunVisuals(on: boolean): void {
    for (let i = 0; i < this.crateBox.length; i++) { this.crateBox[i]?.setVisible(on); this.crateRing[i]?.setVisible(on); }
    for (const ped of this.peds) { ped.model.object.visible = on; ped.orb.setVisible(on); }
  }

  private wanted(): WantedLike | undefined {
    try { return (this.game as any).wanted as WantedLike | undefined; } catch { return undefined; }
  }

  private addHeat(h: number): void {
    try { this.wanted()?.addHeat(h); } catch { /* heat is a bonus, not a gate */ }
  }

  private weather(): WeatherLike | undefined {
    try { return (this.game as any).weather as WeatherLike | undefined; } catch { return undefined; }
  }

  private pot(): number {
    return this.grabbed * PAY.job + (this.grabbed >= CRATE_POS.length ? PAY.gig : 0);
  }

  private openHours(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= 21 || h < 3;
  }

  private onFoot(): boolean {
    return !this.game.player.vehicle && !this.game.dead;
  }

  private setHud(s: string): void {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private sound(vol: number): void {
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: vol }); } catch { /* no audio */ }
  }

  start(): void {
    if (this.active || this.game.dead || this.disposed) return;
    this.active = true;
    this.timeLeft = RUN_S;
    this.grabbed = 0;
    this.runHeat = 0;
    this.heatAcc = 0;
    for (let i = 0; i < this.taken.length; i++) {
      this.taken[i] = false;
      this.crateRing[i]?.setColor(0xffd23f);
      this.crateBox[i]?.setColor(0x35e0ff);
    }
    this.setRunVisuals(true);
    const wx = this.weather();
    if (wx && typeof wx.setWeather === 'function') {
      try { this.wxHeld = wx.name ?? 'clear'; wx.setWeather('fog', true); } catch { this.wxHeld = null; }
    }
    this.game.bus.emit('mission', { kind: 'start', id: 'blackout-bounty', text: `Blackout bounty - 6 glowing crates in ${RUN_S}s, bail before 60 heat` });
    this.game.hud.toast('BLACKOUT BOUNTY', `Grab glowing crates: +${PAY.job} dollars each, +${HEAT_PER_CRATE} heat. Bail anywhere to bank.`);
    this.sound(0.5);
  }

  stop(): void {
    if (!this.active) return;
    this.endRun(true, 'Bailed');
  }

  private grab(i: number): void {
    if (!this.active || this.taken[i]) return;
    this.taken[i] = true;
    this.grabbed++;
    this.runHeat += HEAT_PER_CRATE;
    this.addHeat(HEAT_PER_CRATE);
    this.crateBox[i].setVisible(false);
    this.crateRing[i].setVisible(false);
    this.game.hud.toast(`CRATE ${this.grabbed}/6`, `Pot ${this.pot()} dollars - heat ${this.runHeat}/${HEAT_MAX}. Bail anywhere or keep going.`);
    this.sound(0.6);
    if (this.grabbed >= CRATE_POS.length) {
      this.endRun(true, `All 6 crates - banked ${this.pot()} dollars (includes ${PAY.gig} dollars gig bonus)`);
      return;
    }
    this.nextBlip();
  }

  private nextBlip(): void {
    for (let i = 0; i < CRATE_POS.length; i++) {
      if (!this.taken[i]) { this.blip.x = CRATE_POS[i].x; this.blip.z = CRATE_POS[i].z; return; }
    }
  }

  private bail(): void {
    if (!this.active) return;
    const pot = this.pot();
    const cut = Math.floor(this.runHeat / 2);
    this.endRun(true, pot > 0 ? `BAILED - banked ${pot} dollars, heat cut by ${cut}` : 'BAILED - nothing grabbed yet', true);
  }

  private endRun(pay: boolean, msg: string, halveHeat = false): void {
    if (!this.active) return;
    this.active = false;
    const pot = pay ? this.pot() : 0;
    if (pot > 0) this.game.bus.emit('cash', { amount: pot, reason: 'blackout bounty' });
    if (halveHeat && this.runHeat > 0) this.addHeat(-Math.floor(this.runHeat / 2));
    this.game.bus.emit('mission', { kind: pay ? 'pass' : 'fail', id: 'blackout-bounty' });
    this.game.hud.toast(pay ? 'BANKED' : 'COOKED', msg);
    if (this.wxHeld) {
      try { this.weather()?.setWeather(this.wxHeld, false); } catch { /* weather optional */ }
      this.wxHeld = null;
    }
    this.setRunVisuals(false);
    this.setHud('');
    this.sound(pay ? 0.6 : 0.35);
  }

  private stepPeds(dt: number): void {
    const p = this.game.player.position;
    const speed = this.active ? Math.min(5.2, 2.2 + this.grabbed * 0.6) : 0.7;
    for (const ped of this.peds) {
      let tx = ped.hx + Math.sin(this.game.time * 0.4 + ped.x) * 2;
      let tz = ped.hz + Math.cos(this.game.time * 0.33 + ped.z) * 2;
      if (this.active) { tx = p.x; tz = p.z; }
      const dx = tx - ped.x, dz = tz - ped.z;
      const dist = Math.hypot(dx, dz);
      if (dist > 0.6) {
        const step = Math.min(dist, speed * dt);
        ped.x += (dx / dist) * step;
        ped.z += (dz / dist) * step;
        ped.model.object.position.set(ped.x, 0, ped.z);
        ped.model.object.rotation.y = Math.atan2(dx, dz);
        ped.model.locomote(speed);
      } else {
        ped.model.locomote(0);
      }
      ped.model.update(dt);
      ped.orb.set(ped.x, 1.25, ped.z, 0.16);
      if (ped.spotCd > 0) ped.spotCd -= dt;
    }
  }

  private heatTick(): void {
    if (!this.active) return;
    this.runHeat = Math.max(0, this.runHeat - 3);
    const p = this.game.player.position;
    for (const ped of this.peds) {
      if (ped.spotCd > 0) continue;
      if ((ped.x - p.x) ** 2 + (ped.z - p.z) ** 2 < 36) {
        ped.spotCd = 3;
        this.runHeat += 6;
        this.addHeat(6);
        this.game.hud.toast('FLASHLIGHT!', 'A ped lit you up - +6 heat. Move or bail!');
        this.sound(0.4);
      }
    }
    if (this.runHeat >= HEAT_MAX) this.endRun(false, `Heat hit ${HEAT_MAX} - cooked, pot lost`);
  }

  private offer(o: { id: string; x: number; y: number; z: number; r: number; priority: number; label: string; act: () => void }): void {
    try {
      const inter = (this.game as any).interact;
      if (inter && typeof inter.offer === 'function') inter.offer(o);
    } catch { /* interact optional */ }
  }

  update(dt: number): void {
    if (dt <= 0) return;
    const cam = this.game.gfx.camera.position;
    const far = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 > NEAR * NEAR;
    if (far && !this.active) { this.group.visible = false; this.setHud(''); return; }
    this.group.visible = true;
    this.pulse += dt;
    const glow = 2.5 + Math.sin(this.pulse * 3) * 0.25;
    this.frontRing.set(SIGN.x, 0.06, SIGN.z, glow);
    if (this.active) for (let i = 0; i < CRATE_POS.length; i++) {
      if (this.taken[i]) continue;
      this.crateRing[i]?.set(CRATE_POS[i].x, 0.06, CRATE_POS[i].z, 1.9 + Math.sin(this.pulse * 4 + i) * 0.3);
    }
    if (this.active) {
      this.stepPeds(dt);
      this.timeLeft -= dt;
      if (this.timeLeft <= 0) { this.endRun(true, `Time up - banked ${this.pot()} dollars`); return; }
      this.heatAcc += dt;
      if (this.heatAcc >= 1) { this.heatAcc = 0; this.heatTick(); if (!this.active) return; }
      this.game.frameBlips.push(this.blip);
      const p = this.game.player.position;
      if (this.onFoot()) {
        for (let i = 0; i < CRATE_POS.length; i++) {
          if (this.taken[i]) continue;
          const c = CRATE_POS[i];
          if ((p.x - c.x) ** 2 + (p.z - c.z) ** 2 < 12.25) {
            this.offer({ id: `blackout-bounty-grab-${i}`, x: c.x, y: 1, z: c.z, r: 3.5, priority: 6, label: `Grab crate ${this.grabbed + 1}/6 - +${PAY.job} dollars, +${HEAT_PER_CRATE} heat`, act: () => this.grab(i) });
          }
        }
        this.offer({ id: 'blackout-bounty-bail', x: p.x, y: 1, z: p.z, r: 6, priority: 4, label: `BAIL - bank ${this.pot()} dollars, halve heat`, act: () => this.bail() });
      }
      this.setHud(`BLACKOUT BOUNTY ${this.grabbed}/6 - pot ${this.pot()} dollars - heat ${Math.ceil(this.runHeat)}/${HEAT_MAX} - ${Math.max(0, Math.ceil(this.timeLeft))}s - bail anywhere`);
      return;
    }
    if (this.openHours() && this.onFoot()) {
      const p = this.game.player.position;
      if ((p.x - SIGN.x) ** 2 + (p.z - SIGN.z) ** 2 < 36) {
        this.offer({ id: 'blackout-bounty-start', x: SIGN.x, y: 1, z: SIGN.z, r: 6, priority: 5, label: `Blackout bounty - 6 crates, ${RUN_S}s, +${PAY.job} dollars each`, act: () => this.start() });
        this.setHud('BLACKOUT BOUNTY - 21:00-03:00, on foot. Grab crates, bail before 60 heat.');
      } else this.setHud('BLACKOUT BOUNTY - meet the POWER sign at -24, -176');
    } else {
      this.setHud(this.openHours() ? 'BLACKOUT BOUNTY - on foot at the POWER sign' : 'BLACKOUT BOUNTY - runs 21:00-03:00');
    }
  }

  busy(): boolean { return this.active; }

  debug() {
    return {
      active: this.active, visible: this.group.visible, grabbed: this.grabbed,
      heat: Math.ceil(this.runHeat), pot: this.pot(), timeLeft: Math.max(0, Math.ceil(this.timeLeft)),
      wanted: this.wanted()?.level ?? 0, open: this.openHours(),
    };
  }

  dispose(): void {
    this.disposed = true;
    this.active = false;
    if (this.wxHeld) { try { this.weather()?.setWeather(this.wxHeld, false); } catch { /* ignore */ } this.wxHeld = null; }
    for (const h of this.crateBox) h.remove();
    for (const h of this.crateRing) h.remove();
    this.frontRing.remove();
    for (const ped of this.peds) ped.orb.remove();
    this.peds.length = 0;
    this.game.gfx.scene.remove(this.group);
    this.hud?.remove();
    delete (this.game as any).blackoutBounty;
  }
}

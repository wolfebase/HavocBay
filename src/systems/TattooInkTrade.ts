/**
 * S665 - Tattoo Ink Trade: trade sleeves, keep the needle clean.
 * At the plaza Ink & Fade stand (52, -116) an interact offer starts
 * a 3-minute trade: 4 client peds wait at outdoor stations, each wanting a
 * blipped design; hold to work 2 s per client for PAY.job. Ink all 4 in time
 * for a PAY.score payout. A health inspector can appear once - settle him for
 * PAY.petty or lose the shift. One ped pool of 4 (the inspector reuses a done
 * client's model), one blip, idle work when no trade is live.
 */
import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import { props } from '../render/PropKit';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const SHOP_X = 52, SHOP_Z = -116; // plaza Ink & Fade stand, downtown plaza (55 x 55 around 41, -123)
const TRADE_SECONDS = 180;
const WORK_HOLD = 2;
const INSPECTOR_LIMIT = 25;
const NEAR = 300;
const DESIGNS = ['heart anchor', 'wave', 'star', 'moon', 'rose', 'dragon'] as const;
// Client stations along the plaza's free east pocket (fountain blocks the centre, trees the south).
const CLIENT_POS: ReadonlyArray<readonly [number, number]> = [
  [54, -116], [60, -112], [66, -108], [36, -108],
];

export class TattooInkTrade implements System {
  static anchor = { x: SHOP_X, z: SHOP_Z, r: 60 };
  private group = new THREE.Group();
  private stationRing!: InstHandle;
  private workRing!: InstHandle;
  private blip: Blip = { x: SHOP_X, z: SHOP_Z, color: '#ff4aa8', size: 8 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private cx = SHOP_X;
  private cz = SHOP_Z;
  private peds: CharacterModel[] = [];
  private live = false;
  private done = 0;
  private timeLeft = 0;
  private trades = 0;
  private designs: string[] = [];
  private inspectorSpawned = false;
  private inspectorActive = false;
  private inspectorResolved = false;
  private inspectorIdx = -1;
  private inspectorDeadline = 0;

  constructor(private game: Game) {
    (game as any).tattooInkTrade = this;
    this.group.name = 'tattoo-ink-trade';
    this.game.gfx.scene.add(this.group);
    this.buildDressing();
    this.stationRing = inst.add('ring', { x: this.cx, y: 0.06, z: this.cz, scale: 3.4, color: 0xff4aa8, owner: this.group });
    this.workRing = inst.add('ring', { x: this.cx, y: 0.06, z: this.cz, scale: 1.6, color: 0x14a8a0, owner: this.group, visible: false });
    for (let i = 0; i < 4; i++) {
      const female = i % 2 === 1;
      const m = new CharacterModel(female ? MODELS.woman : MODELS.man);
      m.applyLook(randomLook('casual', female, () => 0.17 + i * 0.21));
      m.object.visible = false;
      this.group.add(m.object);
      this.peds.push(m);
    }
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd9e8;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.endShift(false, 'You went down mid-shift'); });
    try {
      const phone = (this.game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'ink-trade', name: 'INK TRADE', glyph: 'I', bg: '#3a0f22',
        rows: () => [
          { t: 'Tattoo Ink Trade', s: this.live ? `Client ${Math.min(4, this.done + 1)}/4 - ${Math.ceil(this.timeLeft)}s left` : `3 minutes, 4 clients, finish pays ${PAY.score} dollars`, c: '#ff4aa8' },
          { t: 'Start a trade', s: this.live ? 'Trade live' : `${PAY.job} dollars per client`, act: () => this.startTrade() },
        ],
      });
    } catch { /* phone optional */ }
  }

  private buildDressing() {
    // PropKit stand in the plaza's free east pocket: stall, neon, lamp, crates, bench and a desk.
    props.add(this.group, 'stall', { x: 53, z: -117, rotY: Math.PI / 2, text: 'INK & FADE', color: 0xff4aa8 });
    props.add(this.group, 'neon', { x: SHOP_X, y: 4.2, z: -117, rotY: Math.PI / 2, text: 'INK', color: 0xff4aa8 });
    props.add(this.group, 'lamp', { x: 68, z: -108 });
    props.add(this.group, 'crates', { x: 66, z: -110, rotY: -0.3, color: 0x8a5a34 });
    props.add(this.group, 'bench', { x: 30, z: -116, rotY: 0.2 });
    props.add(this.group, 'desk', { x: 34, z: -110, rotY: 0.3, text: 'INK', color: 0xff4aa8 });
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private startTrade() {
    if (this.live || this.disposed) return;
    this.live = true;
    this.done = 0;
    this.timeLeft = TRADE_SECONDS;
    this.trades++;
    this.inspectorSpawned = false;
    this.inspectorActive = false;
    this.inspectorResolved = false;
    this.inspectorIdx = -1;
    this.designs = DESIGNS.map((_, i) => DESIGNS[(i + this.trades * 2) % DESIGNS.length]);
    for (let i = 0; i < 4; i++) {
      const m = this.peds[i];
      const female = i % 2 === 1;
      m.applyLook(randomLook('casual', female, () => 0.11 + i * 0.19 + this.trades * 0.03));
      m.object.position.set(CLIENT_POS[i][0], 0, CLIENT_POS[i][1]);
      m.object.rotation.y = 0;
      m.object.visible = true;
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
    }
    this.game.bus.emit('mission', { kind: 'start', id: 'tattoo-ink-trade', text: 'Ink 4 clients at the tattoo bar' });
    this.game.hud.toast('INK TRADE', `4 clients, ${TRADE_SECONDS / 60} minutes - follow the pink blip`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5, position: new THREE.Vector3(this.cx, 1, this.cz) });
  }

  private spawnInspector() {
    this.inspectorSpawned = true;
    this.inspectorActive = true;
    const idx = this.peds.findIndex((m) => !m.object.visible);
    if (idx < 0) return;
    this.inspectorIdx = idx;
    const m = this.peds[idx];
    m.applyLook(randomLook('police', false, () => 0.42));
    m.object.position.set(this.cx, 0, this.cz);
    m.object.rotation.y = 0;
    m.object.visible = true;
    m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
    this.inspectorDeadline = this.game.time + INSPECTOR_LIMIT;
    this.game.hud.toast('HEALTH INSPECTOR', `Settle for ${PAY.petty} dollars or lose the shift`);
    this.game.bus.emit('crime', { kind: 'inspector', heat: 10, position: new THREE.Vector3(this.cx, 1, this.cz) });
  }

  private settleInspector() {
    if (!this.inspectorActive || this.disposed) return;
    if (this.game.player.cash < PAY.petty) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars needed to settle`);
      return;
    }
    this.game.bus.emit('cash', { amount: -PAY.petty, reason: 'inspector settlement' });
    this.inspectorActive = false;
    this.inspectorResolved = true;
    if (this.inspectorIdx >= 0) this.peds[this.inspectorIdx].object.visible = false;
    this.game.hud.toast('SETTLED', 'Inspector walks away - needle stays clean');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(this.cx, 1, this.cz) });
  }

  private completeClient() {
    if (!this.live || this.done >= 4) return;
    const i = this.done;
    this.game.bus.emit('cash', { amount: PAY.job, reason: 'tattoo client' });
    this.game.hud.toast('INKED', `${this.designs[i]} done - +${PAY.job} dollars`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_002.ogg', { volume: 0.5, position: new THREE.Vector3(CLIENT_POS[i][0], 1, CLIENT_POS[i][1]) });
    this.peds[i].object.visible = false;
    this.done++;
    if (this.done >= 4) { this.endShift(true, 'All 4 clients inked'); return; }
    if (this.done === 2 && !this.inspectorSpawned) this.spawnInspector();
  }

  private endShift(ok: boolean, reason: string) {
    if (!this.live) return;
    this.live = false;
    this.inspectorActive = false;
    for (const m of this.peds) m.object.visible = false;
    this.workRing.setVisible(false);
    this.setHud('');
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.score, reason: 'ink trade bonus' });
      this.game.hud.toast('TRADE COMPLETE', `${reason} - +${PAY.score} dollars bonus`);
      this.game.bus.emit('mission', { kind: 'pass', id: 'tattoo-ink-trade' });
    } else {
      this.game.hud.toast('TRADE FAILED', reason);
      this.game.bus.emit('mission', { kind: 'fail', id: 'tattoo-ink-trade' });
    }
  }

  busy() { return this.live; }

  debug() {
    return {
      active: this.live, visible: this.group.visible,
      x: this.cx, z: this.cz, done: this.done, timeLeft: Math.max(0, Math.ceil(this.timeLeft)),
      inspector: this.inspectorActive, trades: this.trades,
    };
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const nearCam = (cam.x - this.cx) ** 2 + (cam.z - this.cz) ** 2 < NEAR * NEAR;
    this.group.visible = nearCam;
    if (!nearCam && !this.live) return;
    this.stationRing.set(this.cx, 0.06, this.cz, 3.4 + Math.sin(this.game.time * 3) * 0.25);
    this.stationRing.setVisible(true);
    const p = this.game.player.position;
    const free = !this.game.player.vehicle && !this.game.dead;

    if (!this.live) {
      if (free && (p.x - this.cx) ** 2 + (p.z - this.cz) ** 2 < 16) {
        (this.game as any).interact?.offer({
          id: 'tattoo-ink-trade-start', x: this.cx, y: 1, z: this.cz, r: 4, priority: 4,
          label: `Start ink trade - 4 clients, ${PAY.job} dollars each, finish pays ${PAY.score} dollars`,
          act: () => this.startTrade(),
        });
      }
      return;
    }

    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.endShift(false, 'Time ran out - clients walked'); return; }
    if (this.inspectorActive && this.game.time > this.inspectorDeadline) { this.endShift(false, 'Inspector shut the shop down'); return; }

    const cur = this.done < 4 ? this.peds[this.done] : null;
    if (cur) {
      const cxp = CLIENT_POS[this.done][0], czp = CLIENT_POS[this.done][1];
      this.workRing.set(cxp, 0.06, czp, 1.6 + Math.sin(this.game.time * 5) * 0.2);
      this.workRing.setVisible(true);
      this.blip.x = cxp; this.blip.z = czp; this.blip.color = '#ff4aa8';
      this.game.frameBlips.push(this.blip);
      if (free && (p.x - cxp) ** 2 + (p.z - czp) ** 2 < 16) {
        (this.game as any).interact?.offer({
          id: 'tattoo-ink-trade-client', x: cxp, y: 1, z: czp, r: 4, priority: 5, hold: WORK_HOLD,
          label: `Hold to ink client ${this.done + 1}/4 - ${this.designs[this.done]} - ${PAY.job} dollars`,
          act: () => this.completeClient(),
        });
      }
    } else {
      this.workRing.setVisible(false);
    }
    if (this.inspectorActive && free && (p.x - this.cx) ** 2 + (p.z - (this.cz)) ** 2 < 25) {
      (this.game as any).interact?.offer({
        id: 'tattoo-ink-trade-inspector', x: this.cx, y: 1, z: this.cz, r: 5, priority: 6, hold: 1,
        label: `Hold to settle inspector - ${PAY.petty} dollars or lose the shift`,
        act: () => this.settleInspector(),
      });
    }
    const warn = this.inspectorActive ? ` - INSPECTOR ${Math.max(0, Math.ceil(this.inspectorDeadline - this.game.time))}s` : '';
    this.setHud(`INK TRADE ${Math.min(4, this.done + 1)}/4 - ${this.done < 4 ? this.designs[this.done] : ''} - ${Math.ceil(this.timeLeft)}s left${warn}`);

    if ((cam.x - this.cx) ** 2 + (cam.z - this.cz) ** 2 < 120 * 120) {
      for (const m of this.peds) if (m.object.visible) m.update(dt);
    }
  }

  dispose() {
    this.disposed = true;
    this.live = false;
    this.stationRing.remove();
    this.workRing.remove();
    this.hud?.remove();
    this.game.gfx.scene.remove(this.group); // PropKit dressing uses shared cached geometry: do not dispose it.
    delete (this.game as any).tattooInkTrade;
  }
}

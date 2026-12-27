import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { PAY } from './Bank';
import { props } from '../render/PropKit';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { Getaway } from './Getaway';

// Last Light Looter: daylight is the resource. A 4-minute heist over 6 crates on the
// west pavement of street x=-164 (crates 12 m off the centre line). Crates grabbed
// before dusk pay PAY.job; after dusk they pay half and a lamp guard who sees you
// costs 10 s and 20 heat.
const CX = -176, CZ = -112;
const START_X = -176, START_Z = -112;
const CRATE_X = -176; // 12 m off the road centre (x = -164)
const OPEN_H = 17, CLOSE_H = 20;
const DUSK_H = 18.5;
const HEIST_TIME = 240;
const NEAR = 300;

const CRATES: { x: number; z: number; taken: boolean }[] = [
  { x: CRATE_X, z: -140, taken: false }, { x: CRATE_X, z: -132, taken: false },
  { x: CRATE_X, z: -124, taken: false }, { x: CRATE_X, z: -116, taken: false },
  { x: CRATE_X, z: -108, taken: false }, { x: CRATE_X, z: -100, taken: false },
];

interface Guard { model: CharacterModel; x: number; z: number; yaw: number; a: number; b: number; dir: number; }

const _m = new THREE.Matrix4();
const _col = new THREE.Color();

export class LastLightLooter implements System {
  static anchor = { x: CX, z: CZ, r: 60 };
  private group = new THREE.Group();
  private crateBatch: InstBatch;
  private lampBatch: InstBatch;
  private startRing: InstHandle;
  private guards: Guard[] = [];
  private blip: Blip = { x: START_X, z: START_Z, color: '#ffb347', size: 8 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private timeLeft = HEIST_TIME;
  private elapsed = 0;
  private duskAfter = 120;
  private isDark = false;
  private acc = 0;
  private lastDark = false;
  private getaway: Getaway;

  constructor(private game: Game) {
    this.getaway = new Getaway(game, [[-175, -28, 'the coal hatch'], [-257, -28, 'the laundry door'], [-257, -110, 'the ice cellar']], 120, 'crates');
    (game as any).lastLightLooter = this;
    this.group.name = 'last-light-looter';
    game.gfx.scene.add(this.group);
    props.add(this.group, 'stall', { x: START_X, z: START_Z, text: 'DUSK DEAL', color: 0xff8c1a });
    props.add(this.group, 'neon', { x: START_X + 1, y: 3.4, z: START_Z, rotY: Math.PI / 2, text: 'DUSK', color: 0xff9a2a });
    props.add(this.group, 'lamp', { x: START_X, z: START_Z + 6 });
    props.add(this.group, 'crates', { x: START_X - 1.5, z: START_Z - 8 });
    props.add(this.group, 'bench', { x: START_X - 1.5, z: START_Z + 8, rotY: Math.PI });
    this.startRing = inst.add('ring', { x: START_X, y: 0.06, z: START_Z, scale: 3, color: 0xffb347, owner: this.group });
    this.crateBatch = inst.batch('box', CRATES.length, { owner: this.group, base: new THREE.Matrix4().makeScale(1.25, 0.9, 1.25) });
    this.lampBatch = inst.batch('orb', 4, { owner: this.group, base: new THREE.Matrix4().makeScale(0.22, 0.22, 0.22), color: 0xffe9a8 });
    this.lampBatch.visible = false;
    for (let i = 0; i < 4; i++) {
      const model = new CharacterModel(MODELS[i % 2 ? 'woman' : 'man']);
      model.applyLook(randomLook('worker', i % 2 === 1, () => 0.2 + i * 0.13));
      model.whenReady.then(() => { if (!this.disposed) model.play('idle', 0); }).catch(() => {});
      const a = -140 + i * 12, b = a + 24;
      this.guards.push({ model, x: CRATE_X - 1, z: (a + b) / 2, yaw: 0, a, b, dir: 1 });
      this.group.add(model.object);
    }
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    this.refreshCrates();
    game.bus.on('playerDied', () => { if (!this.disposed) this.stop(false); });
  }

  busy(): boolean { return this.active; }

  debug() {
    const peds = (this.game as any).pedestrians?.peds?.length ?? 0;
    return { active: this.active, visible: this.group.visible, dark: this.isDark, timeLeft: Math.max(0, Math.round(this.timeLeft)),
      grabbed: CRATES.filter((c) => c.taken).length, hour: +this.game.gfx.timeOfDay.toFixed(2), guards: this.guards.length, cityPeds: peds };
  }

  start(): void { if (!this.active) this.startHeist(); }
  stop(ok = false): void { if (this.active) this.finish(ok); }
  cancel(): void { this.stop(false); }

  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= OPEN_H && h < CLOSE_H; }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private refreshCrates() {
    for (let i = 0; i < CRATES.length; i++) {
      const c = CRATES[i];
      if (c.taken) _m.makeScale(0, 0, 0); else _m.makeTranslation(c.x, 0.45, c.z);
      this.crateBatch.setMatrixAt(i, _m);
      this.crateBatch.setColorAt(i, _col.setHex(c.taken ? 0x333333 : this.isDark ? 0xb03a2e : 0xffb347));
    }
  }

  private startHeist() {
    const g = this.game;
    if (this.active || g.player.vehicle || g.dead) return;
    if (!this.open()) { g.hud.toast('DUSK DEAL CLOSED', `Open ${OPEN_H}:00-${CLOSE_H}:00`); return; }
    const h = g.gfx.timeOfDay;
    CRATES.forEach((c) => { c.taken = false; });
    this.active = true; this.timeLeft = HEIST_TIME; this.elapsed = 0;
    this.isDark = h >= DUSK_H; this.lastDark = this.isDark;
    this.duskAfter = h >= DUSK_H ? 0 : Math.max(45, Math.min(180, (DUSK_H - h) * 90));
    this.refreshCrates();
    this.lampBatch.visible = this.isDark;
    g.bus.emit('mission', { kind: 'start', id: 'last-light-looter', text: 'Loot 6 crates before the sun timer runs out, then get away' });
    g.bus.emit('toast', { big: 'LAST LIGHT!', small: this.isDark ? 'Already dark - half pay, lamps out' : `Daylight crates pay ${PAY.job} - grab them first` });
    (g as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5 });
  }

  private spottedByLamp(): boolean {
    if (!this.isDark) return false;
    const p = this.game.player.position;
    for (const gd of this.guards) {
      const dx = p.x - gd.x, dz = p.z - gd.z;
      if (dx * dx + dz * dz > 121) continue;
      const off = Math.atan2(dx, dz) - gd.yaw;
      if (Math.abs(Math.atan2(Math.sin(off), Math.cos(off))) < 1.0) return true;
    }
    return false;
  }

  private grab(i: number) {
    if (!this.active || CRATES[i].taken) return;
    const g = this.game, c = CRATES[i];
    c.taken = true;
    const pay = this.isDark ? Math.round(PAY.job / 2) : PAY.job;
    g.bus.emit('cash', { amount: pay, reason: this.isDark ? 'Dusk crate (half pay)' : 'Daylight crate' });
    let extra = '';
    if (this.spottedByLamp()) {
      this.timeLeft = Math.max(0, this.timeLeft - 10);
      g.wanted?.addHeat(20);
      extra = ' - LAMP-SPOTTED: -10 s, +20 heat';
      g.bus.emit('toast', { big: 'LAMP-SPOTTED!', small: `-10 seconds and +20 heat, still banked ${pay} dollars` });
    } else {
      g.bus.emit('toast', { big: this.isDark ? 'DUSK CRATE' : 'DAYLIGHT CRATE!', small: `+${pay} dollars${extra}` });
    }
    (g as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(c.x, 1, c.z) });
    this.refreshCrates();
    if (CRATES.every((x) => x.taken)) {
      this.startRing.setVisible(false);
      this.lampBatch.visible = false;
      this.setHud('');
      this.getaway.start(() => this.finish(true), () => this.finish(false));
    }
  }

  private finish(ok: boolean) {
    this.getaway.stop();
    const g = this.game;
    const grabbed = CRATES.filter((c) => c.taken).length;
    this.active = false; this.setHud('');
    this.lampBatch.visible = false;
    if (ok && grabbed >= CRATES.length) {
      g.bus.emit('cash', { amount: PAY.heist, reason: 'Last Light heist - all 6 crates' });
      g.wanted?.addHeat(30);
      g.bus.emit('mission', { kind: 'pass', id: 'last-light-looter' });
      g.bus.emit('toast', { big: 'HEIST BANKED!', small: `All 6 crates - bonus ${PAY.heist} dollars` });
    } else if (grabbed > 0) {
      g.bus.emit('mission', { kind: 'fail', id: 'last-light-looter' });
      g.bus.emit('toast', { big: 'SUN SET', small: `${grabbed} of 6 crates kept - daylight was the timer` });
    } else {
      g.bus.emit('mission', { kind: 'fail', id: 'last-light-looter' });
      g.bus.emit('toast', { big: 'HEIST FAILED', small: 'No crates grabbed' });
    }
    (g as any).audio?.play(ok ? '/assets/audio/kenney-interface-sounds/confirmation_001.ogg' : '/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.5 });
    this.refreshCrates();
  }

  private lightCheck() {
    const h = this.game.gfx.timeOfDay;
    this.isDark = h >= DUSK_H || this.elapsed >= this.duskAfter;
    if (this.isDark !== this.lastDark) {
      this.lastDark = this.isDark;
      if (this.active) {
        this.lampBatch.visible = this.isDark;
        this.refreshCrates();
        this.game.hud.toast(this.isDark ? 'DUSK FALLS' : 'DAYLIGHT BACK', this.isDark ? 'Crates pay half - guards carry lamps' : 'Full daylight pay again');
      }
    }
  }

  private stepGuards(dt: number) {
    for (let i = 0; i < this.guards.length; i++) {
      const gd = this.guards[i];
      gd.z += gd.dir * 1.5 * dt;
      if (gd.z > gd.b) { gd.z = gd.b; gd.dir = -1; }
      if (gd.z < gd.a) { gd.z = gd.a; gd.dir = 1; }
      gd.yaw = gd.dir > 0 ? 0 : Math.PI;
      gd.model.object.position.set(gd.x, 0, gd.z);
      gd.model.object.rotation.y = gd.yaw;
      gd.model.locomote(1.5);
      gd.model.update(dt);
      if (this.lampBatch.visible) {
        _m.makeTranslation(gd.x + Math.sin(gd.yaw) * 0.7, 1.35, gd.z + Math.cos(gd.yaw) * 0.7);
        this.lampBatch.setMatrixAt(i, _m);
      }
    }
  }

  update(dt: number) {
    if (this.getaway.tick(dt)) return;
    const cam = this.game.gfx.camera.position;
    if (Math.hypot(cam.x - CX, cam.z - CZ) > NEAR && !this.active) {
      this.group.visible = false; this.setHud(''); return;
    }
    this.group.visible = true;
    const p = this.game.player;
    const nearStart = Math.hypot(p.position.x - START_X, p.position.z - START_Z) < 10;

    if (!this.active) {
      if (nearStart) this.setHud(this.open() ? `LAST LIGHT - 6 crates, daylight pays ${PAY.job}, dusk pays half` : `LAST LIGHT - open ${OPEN_H}:00-${CLOSE_H}:00`);
      else this.setHud('');
      if (this.open() && !p.vehicle && !this.game.dead && nearStart) {
        (this.game as any).interact?.offer({
          id: 'last-light-start', x: START_X, y: 1, z: START_Z, r: 6, priority: 4,
          label: `Start Last Light Looter - 6 crates, 4 minutes, all 6 pays ${PAY.heist} dollars`,
          act: () => this.startHeist(),
        });
        this.blip.x = START_X; this.blip.z = START_Z; this.blip.color = '#ffb347';
        this.game.frameBlips.push(this.blip);
      } else if (Math.hypot(cam.x - START_X, cam.z - START_Z) < NEAR) {
        this.blip.x = START_X; this.blip.z = START_Z; this.blip.color = '#ffb347';
        this.game.frameBlips.push(this.blip);
      }
      if (Math.hypot(cam.x - CX, cam.z - CZ) < 200) this.stepGuards(Math.min(dt, 0.05));
      return;
    }

    this.elapsed += dt; this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.timeLeft = 0; this.finish(false); return; }
    if (this.game.dead || p.vehicle) { this.finish(false); return; }

    this.acc += dt;
    if (this.acc >= 1) { this.acc = 0; this.lightCheck(); }

    let next: { x: number; z: number } | null = null;
    for (let i = 0; i < CRATES.length; i++) {
      const c = CRATES[i];
      if (c.taken) continue;
      if (!next) next = c;
      if (Math.hypot(p.position.x - c.x, p.position.z - c.z) < 3.5) {
        (this.game as any).interact?.offer({
          id: `last-light-crate-${i}`, x: c.x, y: 1, z: c.z, r: 3.5, priority: 5, hold: 0.6,
          label: this.isDark ? `Grab crate ${i + 1} - DARK, ${Math.round(PAY.job / 2)} dollars, lamp risk` : `Grab daylight crate ${i + 1} - +${PAY.job} dollars`,
          act: () => this.grab(i),
        });
      }
    }
    if (next) { this.blip.x = next.x; this.blip.z = next.z; this.blip.color = this.isDark ? '#ff5544' : '#ffd23f'; this.game.frameBlips.push(this.blip); }
    const left = CRATES.filter((c) => !c.taken).length;
    const duskTxt = this.isDark ? 'DARK - half pay, lamps out' : `DUSK IN ${Math.max(0, Math.ceil(this.duskAfter - this.elapsed))}s`;
    this.setHud(`LAST LIGHT ${Math.ceil(this.timeLeft)}s - ${CRATES.length - left}/6 crates - ${duskTxt}`);
    this.stepGuards(Math.min(dt, 0.05));
  }

  dispose() {
    this.getaway.dispose();
    this.disposed = true; this.active = false; this.setHud('');
    this.hud?.remove();
    this.startRing.remove();
    this.crateBatch.dispose(); this.lampBatch.dispose();
    for (const gd of this.guards) gd.model.object.parent?.remove(gd.model.object);
    this.guards.length = 0;
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh && !o.userData.prop) m.geometry.dispose(); });
    delete (this.game as any).lastLightLooter;
  }
}

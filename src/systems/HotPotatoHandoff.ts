import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = -226, CZ = 123, NEAR = 300;
const RUN_S = 240, HEAT_S = 12, HAND_R = 8;
const HUB = { x: -215, z: 123 };
const POINTS = [
  { x: -215, z: 70 },
  { x: -215, z: 41 },
  { x: -215, z: 12 },
  { x: -215, z: -41 },
];
const COLORS = [0xff5533, 0xffd23f, 0x35e0ff, 0xb26bff];

const _v = new THREE.Vector3();

export class HotPotatoHandoff implements System {
  static anchor = { x: CX, z: CZ, r: 140 };
  private group = new THREE.Group();
  private ring!: InstHandle;
  private flame!: InstHandle;
  private blip: Blip = { x: POINTS[0].x, z: POINTS[0].z, color: '#ff5533', size: 10 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private idx = 0;
  private timeLeft = 0;
  private heatLeft = HEAT_S;
  private handoffs = 0;
  private blows = 0;
  private clean = true;
  private acc = 0;
  private cooldown = 0;
  private best = 0;
  private hotCar: Vehicle | null = null;
  private drivers: CharacterModel[] = [];
  private driverDone: boolean[] = [false, false, false, false];
  private flamePulse = 0;

  private load() { try { this.best = Number(JSON.parse(localStorage.getItem('havocbay-hotpotato') ?? '{}').best) || 0; } catch { /* first run */ } }
  private save() { try { localStorage.setItem('havocbay-hotpotato', JSON.stringify({ best: this.best })); } catch { /* private */ } }

  constructor(private game: Game) {
    (game as any).hotPotatoHandoff = this;
    this.load();
    this.group.name = 'hot-potato-handoff';
    this.game.gfx.scene.add(this.group);
    this.build();
    this.ring = inst.add('ring', { x: HUB.x, y: 0.05, z: HUB.z, scale: 3, color: 0xffd23f, owner: this.group });
    this.flame = inst.add('orb', { x: HUB.x, y: 2.2, z: HUB.z, sx: 0.7, sy: 0.7, sz: 0.7, color: 0xff5533, owner: this.group });
    this.flame.setVisible(false);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.finish(false, 'Wiped out - the hot car rolled on'); });
    const phone = (game as any).phone;
    if (phone && typeof phone.registerApp === 'function') phone.registerApp({
      key: 'hotpotato', name: 'HOT POTATO', glyph: 'H', bg: '#d81f3a',
      rows: () => [
        { t: 'Hot Potato Handoff', s: this.active ? `Handoff ${this.idx + 1}/4 - heat ${Math.ceil(this.heatLeft)}s - ${Math.ceil(this.timeLeft)}s left` : 'Open 12:00-20:00 - 4 handoffs, 12s heat', c: '#ffd23f' },
        { t: 'Start a run', s: `4 clean handoffs - ${PAY.gig} dollars gig`, act: () => this.start() },
      ],
    });
  }

  private hoursOpen() { const h = this.game.gfx.timeOfDay; return h >= 12 && h < 20; }

  private build() {
    props.add(this.group, 'desk', { x: HUB.x, z: HUB.z, rotY: -Math.PI / 2, text: 'HOT\nCAR', color: 0xff5533 });
    props.add(this.group, 'neon', { x: HUB.x + 1, y: 4.2, z: HUB.z + 3, text: 'HOT', color: 0xff3355 });
    props.add(this.group, 'stall', { x: HUB.x + 2, z: HUB.z - 4, rotY: -Math.PI / 2, text: 'HANDOFF', color: 0xffd23f });
    props.add(this.group, 'lamp', { x: HUB.x, z: HUB.z + 6, color: 0xffd98a });
    props.add(this.group, 'cones', { x: CX - 2, z: HUB.z + 2, rotY: Math.PI / 2, color: 0xff5533 });
    props.add(this.group, 'crates', { x: HUB.x + 3, z: HUB.z + 7, rotY: 0.4, color: 0xff5533 });
    props.add(this.group, 'barrier', { x: HUB.x - 4, z: HUB.z - 6, rotY: Math.PI / 2, color: 0xffd23f });
    for (let i = 0; i < POINTS.length; i++) {
      const p = POINTS[i];
      props.add(this.group, 'cones', { x: p.x - 3, z: p.z, rotY: Math.PI / 2, color: COLORS[i] });
      const m = new CharacterModel(MODELS[i % 2 ? 'woman' : 'man']);
      m.applyLook(randomLook('gang', i % 2 === 1, () => 0.2 + i * 0.13));
      m.object.position.set(p.x, 0, p.z);
      m.object.rotation.y = -Math.PI / 2;
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.group.add(m.object);
      this.drivers.push(m);
    }
  }

  private start() {
    if (this.active || !this.hoursOpen() || this.game.dead) return;
    this.active = true; this.idx = 0; this.timeLeft = RUN_S; this.heatLeft = HEAT_S;
    this.handoffs = 0; this.blows = 0; this.clean = true;
    this.driverDone = [false, false, false, false];
    this.acc = 0;
    if (!this.game.player.vehicle && typeof (this.game as any).spawnVehicle === 'function') {
      const kind = 'sports' in VEHICLE_SPECS ? 'sports' : 'sedan' in VEHICLE_SPECS ? 'sedan' : 'van';
      try {
        const v = this.game.spawnVehicle(kind, _v.set(CX, 0.9, CZ + 8), Math.PI, 0xff2211);
        if (v) { v.input.handbrake = true; this.hotCar = v; }
      } catch { /* fall back to any car the player grabs */ }
    }
    this.game.bus.emit('mission', { kind: 'start', id: 'hot-potato', text: 'Hand the hot car to 4 drivers - 12s heat each' });
    this.game.hud.toast('HOT POTATO', `Drive the hot car - handoffs reset the ${HEAT_S}s heat timer`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: _v.set(HUB.x, 1, HUB.z) });
  }

  private doHandoff() {
    if (!this.active || this.idx >= POINTS.length) return;
    const p = POINTS[this.idx];
    this.driverDone[this.idx] = true;
    this.handoffs++;
    this.heatLeft = HEAT_S;
    try { this.game.wanted?.addHeat(8); } catch { /* wanted not ready */ }
    this.game.bus.emit('cash', { amount: PAY.job, reason: 'hot potato handoff' });
    const driver = this.drivers[this.idx];
    if (driver) { driver.whenReady.then(() => driver.play('dance', 0.1)).catch(() => {}); }
    this.game.hud.toast('HANDOFF!', `Driver ${this.idx + 1} takes the wheel - +${PAY.job} dollars - heat reset, +8 heat`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.6, position: _v.set(p.x, 1, p.z) });
    this.idx++;
    if (this.idx >= POINTS.length) this.finish(true, `All 4 handed off - ${this.clean ? `clean gig banked ${PAY.gig} dollars` : 'blows on the record, no gig'}`);
  }

  private blowTimer() {
    this.blows++; this.clean = false;
    this.timeLeft = Math.max(0, this.timeLeft - 10);
    try { this.game.wanted?.addHeat(25); } catch { /* wanted not ready */ }
    this.heatLeft = HEAT_S;
    this.game.hud.toast('TIMER BLOWN', '+25 heat -10 seconds - pass it on faster');
    (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/impactMetal_heavy_001.ogg', { volume: 0.6, position: _v.set(POINTS[this.idx].x, 1, POINTS[this.idx].z) });
  }

  private finish(ok: boolean, why: string) {
    if (!this.active) return;
    this.active = false;
    this.setHud('');
    this.flame.setVisible(false);
    this.game.bus.emit('mission', { kind: ok ? 'pass' : 'fail', id: 'hot-potato' });
    this.game.hud.toast(ok ? 'HOT POTATO DONE' : 'HOT POTATO FAILED', why);
    if (ok && this.clean) {
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'hot potato clean gig' });
      if (this.best < 4) { this.best = 4; this.save(); }
    }
    this.clearCar();
    this.cooldown = 3;
  }

  private clearCar() {
    const c = this.hotCar;
    this.hotCar = null;
    if (c && !(c as any).destroyed && this.game.player.vehicle !== c) {
      try { this.game.removeVehicle(c); } catch { /* already gone */ }
    }
  }

  busy() { return this.active; }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const camFar = Math.hypot(cam.x - CX, cam.z - CZ) > NEAR;
    this.group.visible = !camFar || this.active;
    if (camFar && !this.active) { this.setHud(''); this.flame.setVisible(false); return; }
    if (this.cooldown > 0) this.cooldown -= dt;
    this.acc += dt;
    if (this.acc >= 1) {
      this.acc = 0;
      if (this.active && this.heatLeft <= 0) this.blowTimer();
    }
    const p = this.game.player.position;
    const veh = this.game.player.vehicle;
    const ref = veh ? veh.position : p;
    if (this.active) {
      this.timeLeft -= dt;
      this.heatLeft -= dt;
      if (this.timeLeft <= 0) { this.finish(false, 'Out of time - the heat caught up'); return; }
      if (this.heatLeft <= 0) this.blowTimer();
      const pt = POINTS[this.idx];
      this.blip.x = pt.x; this.blip.z = pt.z;
      this.game.frameBlips.push(this.blip);
      const frac = Math.max(0, Math.min(1, this.heatLeft / HEAT_S));
      this.ring.set(pt.x - 1, 0.05, pt.z, 3 + frac * 2);
      this.ring.setColor(frac > 0.45 ? COLORS[this.idx] : 0xff2211);
      this.ring.setVisible(true);
      const car = this.hotCar && !(this.hotCar as any).destroyed ? this.hotCar : veh;
      if (car) {
        this.flamePulse += dt * 6;
        const s = 0.55 + Math.sin(this.flamePulse) * 0.18;
        this.flame.set(car.position.x, car.position.y + 2.2, car.position.z, s);
        this.flame.setColor(frac > 0.45 ? 0xffd23f : 0xff2211);
        this.flame.setVisible(true);
      } else this.flame.setVisible(false);
      this.setHud(`HOT POTATO ${this.idx + 1}/4 - heat ${Math.max(0, Math.ceil(this.heatLeft))}s - ${Math.ceil(this.timeLeft)}s left${this.clean ? '' : ` - ${this.blows} blown`}`);
      if (Math.hypot(ref.x - pt.x, ref.z - pt.z) < HAND_R && !this.game.dead) {
        (this.game as any).interact?.offer({
          id: `hotpotato-${this.idx}`, x: pt.x, y: 1, z: pt.z, r: HAND_R, priority: 8, vehicleOk: true,
          label: `Hand the hot car to driver ${this.idx + 1} - reset heat, +${PAY.job} dollars`,
          act: () => this.doHandoff(),
        });
      }
      if (Math.hypot(cam.x - CX, cam.z - CZ) < 120) {
        for (let i = 0; i < this.drivers.length; i++) this.drivers[i].update(dt);
      }
      return;
    }
    this.flame.setVisible(false);
    this.ring.set(HUB.x, 0.05, HUB.z, 3);
    this.ring.setColor(0xffd23f);
    this.ring.setVisible(true);
    if (!this.hoursOpen()) {
      if (Math.hypot(p.x - HUB.x, p.z - HUB.z) < 24) this.setHud(`HOT POTATO - 12:00-20:00 - clean gigs: ${this.best}`);
      else this.setHud('');
      return;
    }
    if (Math.hypot(p.x - HUB.x, p.z - HUB.z) < 12 && this.cooldown <= 0) {
      (this.game as any).interact?.offer({
        id: 'hotpotato-start', x: HUB.x, y: 1, z: HUB.z, r: 12, priority: 5, vehicleOk: true,
        label: `Start Hot Potato - 4 handoffs - clean gig ${PAY.gig} dollars`,
        act: () => this.start(),
      });
      this.setHud(`HOT POTATO - 4 handoffs, ${HEAT_S}s heat - clean gig ${PAY.gig} dollars - best: ${this.best}`);
    } else this.setHud('');
  }

  debug() {
    return { active: this.active, visible: this.group.visible, idx: this.idx, handoffs: this.handoffs, blows: this.blows, heatLeft: Math.round(this.heatLeft), timeLeft: Math.round(this.timeLeft), best: this.best, drivers: this.drivers.length, hasCar: !!this.hotCar };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.clearCar();
    this.ring.remove();
    this.flame.remove();
    this.game.gfx.scene.remove(this.group);
    this.hud?.remove();
    delete (this.game as any).hotPotatoHandoff;
  }
}

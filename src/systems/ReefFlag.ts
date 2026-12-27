import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { PAY } from '../systems/Bank';
import { charge, takeUpTo } from '../core/Wallet';

const CX = -180, CZ = 1700;
const STALL_X = -197, STALL_Z = 1684; // dry side, set back from the water line (water to the east)
const NEAR = 300;
const RUN_TIME = 240;
const GOAL = 5;
const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _p = new THREE.Vector3();
const _s = new THREE.Vector3();
const _c = new THREE.Color();

type RockState = 'dry' | 'flooding' | 'flooded' | 'drying';
interface Rock { x: number; z: number; y: number; state: RockState; t: number; flag: boolean; dirty: boolean }

const ROCKS: { x: number; z: number }[] = [
  { x: -174, z: 1692 }, { x: -171, z: 1700 }, { x: -168, z: 1708 },
  { x: -165, z: 1694 }, { x: -162, z: 1702 }, { x: -159, z: 1710 },
];

export class ReefFlag implements System {
  static anchor = { x: CX, z: CZ, r: 90 };
  private group = new THREE.Group();
  private rocks: Rock[] = [];
  private rockBatch!: InstBatch;
  private poleBatch!: InstBatch;
  private clothBatch!: InstBatch;
  private socketBatch!: InstBatch;
  private rings: InstHandle[] = [];
  private waters: InstHandle[] = [];
  private crew: CharacterModel[] = [];
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: STALL_X, z: STALL_Z, color: '#ffb02e', size: 8 };
  private disposed = false;
  private running = false;
  private timeLeft = 0;
  private planted = 0;
  private floodedFlags = 0;
  private selected = 0;
  private pickCd = 0;
  private tideNext = 6;
  private tideIdx = 0;

  constructor(private game: Game) {
    (game as any).reefFlag = this;
    this.group.name = 'reef-flag';
    this.game.gfx.scene.add(this.group);
    this.buildSetDressing();
    this.buildRocks();
    this.buildCrew();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
  }

  private ground(x: number, z: number): number {
    const h = this.game.city.heightAt(x, z);
    return Number.isFinite(h) ? h : 6.4;
  }

  private buildSetDressing() {
    props.add(this.group, 'stall', { x: STALL_X, z: STALL_Z, y: this.ground(STALL_X, STALL_Z), rotY: Math.PI / 2, text: 'REEF\nFLAG', color: 0xff8a2e });
    props.add(this.group, 'lamp', { x: -198, z: 1678, y: this.ground(-198, 1678), color: 0xffe2a0 });
    props.add(this.group, 'floodlight', { x: -198, z: 1690, y: this.ground(-198, 1690), color: 0xffb02e });
    props.add(this.group, 'crates', { x: -199, z: 1676, y: this.ground(-199, 1676), rotY: 0.3, color: 0xff8a2e });
    props.add(this.group, 'barrels', { x: -199, z: 1692, y: this.ground(-199, 1692), rotY: -0.2, color: 0x22b8ff });
    props.add(this.group, 'bench', { x: -194, z: 1676, y: this.ground(-194, 1676), rotY: 0.15 });
  }

  private buildRocks() {
    this.rockBatch = inst.batch('sphere', ROCKS.length, { owner: this.group });
    this.socketBatch = inst.batch('box', ROCKS.length, { owner: this.group, base: new THREE.Matrix4().makeScale(0.6, 0.3, 0.6), color: 0x8a8f96 });
    this.poleBatch = inst.batch('pole', ROCKS.length, { owner: this.group, base: new THREE.Matrix4().makeScale(0.09, 1.7, 0.09), color: 0xd8d8d8 });
    this.clothBatch = inst.batch('box', ROCKS.length, { owner: this.group, base: new THREE.Matrix4().makeScale(1.15, 0.65, 0.05), color: 0xff5a2a });
    for (let i = 0; i < ROCKS.length; i++) {
      const y = this.ground(ROCKS[i].x, ROCKS[i].z);
      this.rocks.push({ x: ROCKS[i].x, z: ROCKS[i].z, y, state: 'dry', t: 0, flag: false, dirty: true });
      this.rockBatch.setColorAt(i, _c.set(0x6b7a72));
      this.rings.push(inst.add('ring', { x: ROCKS[i].x, y: y + 0.15, z: ROCKS[i].z, scale: 2.6, color: 0x3cdc5a, owner: this.group }));
      this.waters.push(inst.add('disc', { x: ROCKS[i].x, y: y + 0.25, z: ROCKS[i].z, scale: 2.4, color: 0x1e90ff, owner: this.group, visible: false }));
      this.poleBatch.handles[i].setVisible(false);
      this.clothBatch.handles[i].setVisible(false);
    }
    for (let i = 0; i < ROCKS.length; i++) this.refreshRock(i);
  }

  private refreshRock(i: number) {
    const r = this.rocks[i]; if (!r) return;
    const top = r.y + 1.05;
    _q.setFromAxisAngle(new THREE.Vector3(0, 1, 0), i * 0.7);
    _m.compose(_p.set(r.x, r.y - (r.state === 'flooded' || r.state === 'flooding' ? 0.65 : 0.35), r.z), _q, _s.set(2.3, 1.15, 1.9));
    this.rockBatch.setMatrixAt(i, _m);
    _m.makeTranslation(r.x, top - 0.1, r.z);
    this.socketBatch.setMatrixAt(i, _m);
    _m.makeTranslation(r.x, top, r.z);
    this.poleBatch.setMatrixAt(i, _m);
    _m.makeTranslation(r.x + 0.62, top + 1.25, r.z);
    this.clothBatch.setMatrixAt(i, _m);
    this.poleBatch.handles[i].setVisible(r.flag);
    this.clothBatch.handles[i].setVisible(r.flag);
    const col = r.state === 'flooding' ? 0xff9f2e : r.state === 'flooded' ? 0x37a8ff : r.state === 'drying' ? 0x37d8c8 : (this.running && i === this.selected ? 0xffe23f : 0x3cdc5a);
    this.rings[i].setColor(col);
    this.waters[i].setVisible(r.state === 'flooding' || r.state === 'flooded');
    r.dirty = false;
  }

  private buildCrew() {
    const spots: { x: number; z: number; ry: number }[] = [
      { x: -195, z: 1681, ry: 1.9 }, { x: -195, z: 1687, ry: 1.7 },
      { x: -193, z: 1679, ry: 2.4 }, { x: -193, z: 1689, ry: 2.1 },
    ];
    for (let i = 0; i < 4; i++) {
      const m = new CharacterModel(MODELS[i % 2 ? 'woman' : 'man']);
      m.applyLook(randomLook('beach', i % 2 === 1, () => 0.2 + i * 0.11));
      m.object.position.set(spots[i].x, this.ground(spots[i].x, spots[i].z), spots[i].z);
      m.object.rotation.y = spots[i].ry;
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.group.add(m.object);
      this.crew.push(m);
    }
  }

  private isOpen(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= 8 && h < 17;
  }

  start() {
    if (this.running || this.disposed) return;
    if (!this.isOpen()) { this.game.hud.toast('CLOSED', 'Reef Flag runs 08:00 to 17:00'); return; }
    if (this.game.player.vehicle || this.game.dead) return;
    if (!charge(this.game, PAY.petty, 'reef flag entry')) { this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars entry`); return; }
    this.running = true;
    this.timeLeft = RUN_TIME;
    this.planted = 0;
    this.floodedFlags = 0;
    this.pickCd = 0;
    const p = this.game.player.position;
    this.selected = 0;
    let best = 1e9;
    for (let i = 0; i < this.rocks.length; i++) {
      const d = (p.x - this.rocks[i].x) ** 2 + (p.z - this.rocks[i].z) ** 2;
      if (d < best) { best = d; this.selected = i; }
    }
    for (const r of this.rocks) r.flag = false;
    for (let i = 0; i < this.rocks.length; i++) this.refreshRock(i);
    this.game.bus.emit('mission', { kind: 'start', id: 'reef-flag', text: 'Plant flags on dry reef rocks' });
    this.game.hud.toast('REEF FLAG', `A/D picks a rock - hold to plant - ${GOAL} flags, ${RUN_TIME / 60} minutes`);
  }

  stop() {
    if (!this.running) return;
    this.running = false;
    for (const r of this.rocks) r.flag = false;
    for (let i = 0; i < this.rocks.length; i++) this.refreshRock(i);
    this.setHud('');
  }

  private finish(ok: boolean) {
    if (!this.running) return;
    const clean = ok && this.floodedFlags === 0;
    this.running = false;
    for (const r of this.rocks) r.flag = false;
    for (let i = 0; i < this.rocks.length; i++) this.refreshRock(i);
    if (ok) {
      const bonus = clean ? PAY.score : PAY.job;
      this.game.bus.emit('cash', { amount: bonus, reason: 'reef flag run complete' });
      this.game.hud.toast(clean ? 'CLEAN REEF!' : 'FIVE FLAGS!', `+${bonus} dollars - ${this.planted} flags, ${this.floodedFlags} lost to tide`);
    } else {
      this.game.hud.toast('TIDE WINS', `${this.planted} of ${GOAL} flags banked`);
    }
    this.game.bus.emit('mission', { kind: ok ? 'pass' : 'fail', id: 'reef-flag' });
    this.setHud('');
  }

  private plant(i: number) {
    const r = this.rocks[i];
    if (!this.running || r.flag) return;
    if (r.state === 'dry') {
      r.flag = true;
      this.planted++;
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'reef flag planted' });
      this.game.hud.toast(`FLAG ${this.planted}/${GOAL}`, `+${PAY.petty} dollars - hold until the tide takes it`);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.6, position: this.game.player.position });
      this.refreshRock(i);
      if (this.planted >= GOAL) this.finish(true);
      return;
    }
    // Planting on a rock the tide has reached: the flag washes away.
    takeUpTo(this.game, PAY.petty, 'reef flag washed away');
    this.game.hud.toast('WASHED AWAY!', `-${PAY.petty} dollars - Rock ${i + 1} was already flooding`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.5, position: this.game.player.position });
    if (r.state === 'flooding' || r.state === 'flooded') { r.state = 'drying'; r.t = 15; }
    this.refreshRock(i);
  }

  private stepTide(d: number) {
    for (let i = 0; i < this.rocks.length; i++) {
      const r = this.rocks[i];
      if (r.state === 'dry') continue;
      r.t -= d;
      if (r.t > 0) continue;
      if (r.state === 'flooding') {
        if (r.flag) {
          r.flag = false;
          if (this.running) { this.floodedFlags++; this.game.hud.toast(`FLAG LOST`, `Rock ${i + 1} flooded - ${this.floodedFlags} lost this run`); }
        }
        r.state = 'flooded'; r.t = 9;
      } else if (r.state === 'flooded') { r.state = 'drying'; r.t = 15; }
      else { r.state = 'dry'; }
      this.refreshRock(i);
    }
    this.tideNext -= d;
    if (this.tideNext <= 0) {
      this.tideNext = 9 + Math.random() * 4;
      for (let k = 0; k < this.rocks.length; k++) {
        const i = (this.tideIdx + k) % this.rocks.length;
        if (this.rocks[i].state === 'dry') {
          this.rocks[i].state = 'flooding'; this.rocks[i].t = 5;
          this.tideIdx = (i + 1) % this.rocks.length;
          this.refreshRock(i);
          break;
        }
      }
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) return;
    this.game.frameBlips.push(this.blip);
    if (dx * dx + dz * dz < 120 * 120) {
      for (const c of this.crew) c.update(d);
    }
    this.stepTide(d);
    if (this.running) {
      if (this.game.dead || this.game.player.vehicle) { this.stop(); return; }
      this.timeLeft -= d;
      if (this.timeLeft <= 0) { this.finish(false); return; }
      this.pickCd -= d;
      const ax = this.game.input.axis('KeyA', 'KeyD');
      if (Math.abs(ax) > 0.5 && this.pickCd <= 0) {
        this.pickCd = 0.28;
        this.selected = (this.selected + (ax > 0 ? 1 : -1) + this.rocks.length) % this.rocks.length;
        for (let i = 0; i < this.rocks.length; i++) this.refreshRock(i);
      }
      const r = this.rocks[this.selected];
      const p = this.game.player.position;
      const nearRock = (p.x - r.x) ** 2 + (p.z - r.z) ** 2 < 20.25;
      if (nearRock && !r.flag) {
        const label = r.state === 'dry'
          ? `Plant flag on Rock ${this.selected + 1} - hold, +${PAY.petty} dollars`
          : `Plant flag on flooding Rock ${this.selected + 1} - hold (it may wash away)`;
        (this.game as any).interact?.offer({
          id: 'reef-flag-plant', x: r.x, y: r.y + 1, z: r.z, r: 4.5, priority: 5, hold: 2,
          label, act: () => this.plant(this.selected),
        });
      }
      this.setHud(`REEF FLAG ${this.planted}/${GOAL} - Rock ${this.selected + 1} ${r.state} - ${Math.ceil(this.timeLeft)}s`);
      return;
    }
    const p = this.game.player.position;
    if (!this.game.player.vehicle && !this.game.dead && this.isOpen() && (p.x - STALL_X) ** 2 + (p.z - STALL_Z) ** 2 < 36) {
      (this.game as any).interact?.offer({
        id: 'reef-flag-entry', x: STALL_X, y: 2, z: STALL_Z, r: 4, priority: 3,
        label: `Plant reef flags - ${PAY.petty} dollars entry`,
        act: () => this.start(),
      });
      this.setHud(`REEF FLAG - ${GOAL} flags, entry ${PAY.petty} dollars`);
    } else {
      this.setHud('');
    }
  }

  busy(): boolean { return this.running; }

  debug() {
    return {
      active: this.running, visible: this.group.visible, planted: this.planted,
      floodedFlags: this.floodedFlags, selected: this.selected,
      timeLeft: Math.round(this.timeLeft), open: this.isOpen(),
      rocks: this.rocks.map((r) => r.state),
    };
  }

  dispose() {
    this.disposed = true;
    this.running = false;
    this.game.gfx.scene.remove(this.group);
    this.rockBatch.dispose();
    this.socketBatch.dispose();
    this.poleBatch.dispose();
    this.clothBatch.dispose();
    for (const h of this.rings) h.remove();
    for (const h of this.waters) h.remove();
    this.rings.length = 0; this.waters.length = 0;
    this.crew.length = 0;
    this.hud?.remove();
    this.hud = null;
    delete (this.game as any).reefFlag;
  }
}

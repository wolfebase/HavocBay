import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { PAY } from '../systems/Bank';
import { charge, takeUpTo } from '../core/Wallet';
import { SEA_Y } from '../entities/Boat';

const CX = -1500, CZ = -860;
const STALL_X = -1515, STALL_Z = -860; // dry side, 15 m west of the waterline (water to the east)
const ENTRY_X = -1497, ENTRY_Z = -860;
const NEAR = 300;
const RUN_TIME = 240;
const CURRENT = 2.1; // m/s east, +x
const SWIM = 3.4; // m/s of your own stroke
const TAG_R = 2.4;
const BOUYS: { x: number; z: number }[] = [
  { x: -1489, z: -874 },
  { x: -1475, z: -856 },
  { x: -1461, z: -872 },
  { x: -1447, z: -854 },
];
const _m = new THREE.Matrix4();
const _c = new THREE.Color();

export class CurrentChase implements System {
  static anchor = { x: CX, z: CZ, r: 90 };
  private group = new THREE.Group();
  private buoys!: InstBatch;
  private drift!: InstBatch;
  private rings: InstHandle[] = [];
  private swimmers: CharacterModel[] = [];
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: STALL_X, z: STALL_Z, color: '#37d8ff', size: 8 };
  private disposed = false;
  private running = false;
  private timeLeft = 0;
  private tagged: boolean[] = [false, false, false, false];
  private taggedCount = 0;
  private stamina = 100;
  private againstT = 0;
  private penalised = false; // any against-current penalty this run (loses the clean bonus)
  private bobT = 0;
  private swimmerT = 0;

  constructor(private game: Game) {
    (game as any).currentChase = this;
    this.group.name = 'current-chase';
    this.game.gfx.scene.add(this.group);
    this.buildSetDressing();
    this.buildBuoys();
    this.buildSwimmers();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#8be9ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
  }

  private ground(x: number, z: number): number {
    const h = this.game.city.heightAt(x, z);
    return Number.isFinite(h) ? h : 1.9;
  }

  private buildSetDressing() {
    const gy = this.ground(STALL_X, STALL_Z);
    props.add(this.group, 'stall', { x: STALL_X, z: STALL_Z, y: gy, rotY: Math.PI / 2, text: 'CURRENT\nCHASE', color: 0x22b8ff });
    props.add(this.group, 'lamp', { x: -1516, z: -868, y: this.ground(-1516, -868), color: 0xffe2a0 });
    props.add(this.group, 'floodlight', { x: -1516, z: -852, y: this.ground(-1516, -852), color: 0x66d9ff });
    props.add(this.group, 'crates', { x: -1518, z: -853, y: this.ground(-1518, -853), rotY: 0.3, color: 0x22b8ff });
    props.add(this.group, 'barrels', { x: -1518, z: -867, y: this.ground(-1518, -867), rotY: -0.2, color: 0xff8a2e });
    props.add(this.group, 'bench', { x: -1513, z: -866, y: this.ground(-1513, -866), rotY: 0.15 });
    // start ring on the waterline, so the run is visible before it starts
    this.rings.push(inst.add('ring', { x: ENTRY_X, y: SEA_Y + 0.15, z: ENTRY_Z, scale: 3, color: 0x37d8ff, owner: this.group }));
  }

  private buildBuoys() {
    this.buoys = inst.batch('sphere', 4, { owner: this.group, base: new THREE.Matrix4().makeScale(0.75, 0.75, 0.75) });
    for (let i = 0; i < 4; i++) {
      this.buoys.setColorAt(i, _c.set(0xff5a2a));
      this.rings.push(inst.add('ring', { x: BOUYS[i].x, y: SEA_Y + 0.12, z: BOUYS[i].z, scale: 2.6, color: 0xffd23f, owner: this.group }));
    }
    // drift line: rings that slide east with the current, showing which way is free
    this.drift = inst.batch('ringThin', 6, { owner: this.group, base: new THREE.Matrix4().makeScale(1.6, 1.6, 1.6) });
    for (let i = 0; i < 6; i++) {
      this.drift.setColorAt(i, _c.set(0x3fd8ff));
      _m.makeTranslation(-1496 + i * 9, SEA_Y + 0.1, -860 + (i % 2 ? 5 : -5));
      this.drift.setMatrixAt(i, _m);
    }
  }

  private buildSwimmers() {
    const spots: { x: number; z: number; ry: number }[] = [
      { x: -1512, z: -856, ry: 2.2 },
      { x: -1512, z: -864, ry: 2.6 },
      { x: -1509, z: -852, ry: 1.8 },
      { x: -1509, z: -868, ry: 2.4 },
    ];
    for (let i = 0; i < 4; i++) {
      const m = new CharacterModel(MODELS[i % 2 ? 'woman' : 'man']);
      m.applyLook(randomLook('beach', i % 2 === 1, () => 0.2 + i * 0.11));
      m.object.position.set(spots[i].x, this.ground(spots[i].x, spots[i].z), spots[i].z);
      m.object.rotation.y = spots[i].ry;
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.group.add(m.object);
      this.swimmers.push(m);
    }
  }

  private isOpen(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= 8 && h < 17;
  }

  start() {
    if (this.running || this.disposed) return;
    if (!this.isOpen()) { this.game.hud.toast('CLOSED', 'Current Chase runs 08:00 to 17:00'); return; }
    if (this.game.player.vehicle || this.game.dead) return;
    if (!charge(this.game, PAY.petty, 'current chase entry')) { this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars entry`); return; }
    this.running = true;
    this.timeLeft = RUN_TIME;
    this.tagged = [false, false, false, false];
    this.taggedCount = 0;
    this.stamina = 100;
    this.againstT = 0;
    this.penalised = false;
    const p = this.game.player.position;
    p.set(ENTRY_X, SEA_Y + 0.4, ENTRY_Z);
    this.game.bus.emit('mission', { kind: 'start', id: 'current-chase', text: 'Ride the current to the buoys' });
    this.game.hud.toast('CURRENT CHASE', 'Angle across the drift - do not fight it');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: p });
  }

  stop() {
    if (!this.running) return;
    this.running = false;
    this.setHud('');
    const p = this.game.player.position;
    p.y = this.ground(p.x, p.z);
  }

  private finish(ok: boolean) {
    if (!this.running) return;
    this.running = false;
    if (ok && this.taggedCount >= 4) {
      const bonus = this.penalised ? PAY.job : PAY.score;
      this.game.bus.emit('cash', { amount: bonus, reason: 'current chase all four buoys' });
      this.game.hud.toast(this.penalised ? 'ALL FOUR BUOYS' : 'CLEAN DRIFT!', `+${bonus} dollars`);
    } else if (this.taggedCount > 0) {
      this.game.hud.toast('RUN OVER', `${this.taggedCount} of 4 buoys tagged`);
    }
    this.game.bus.emit('mission', { kind: ok ? 'pass' : 'fail', id: 'current-chase' });
    this.setHud('');
    const p = this.game.player.position;
    p.y = this.ground(p.x, p.z);
  }

  private tagBuoy(i: number) {
    this.tagged[i] = true;
    this.taggedCount++;
    this.rings[i + 1].setColor(0x3cdc5a);
    this.rings[i + 1].setVisible(false);
    this.buoys.setColorAt(i, _c.set(0x3cdc5a));
    this.game.bus.emit('cash', { amount: PAY.petty, reason: 'current chase buoy' });
    this.game.hud.toast('BUOY TAGGED', `+${PAY.petty} dollars - ${this.taggedCount} of 4`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.6, position: this.game.player.position });
    if (this.taggedCount >= 4) this.finish(true);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private stepSwim(d: number) {
    const p = this.game.player.position;
    const ax = this.game.input.axis('KeyS', 'KeyW'); // +1 east (with the drift), -1 west (against it)
    const az = this.game.input.axis('KeyA', 'KeyD');
    const vx = ax * SWIM + CURRENT;
    const vz = az * SWIM;
    p.x += vx * d;
    p.z += vz * d;
    // stay in the bay: shore to the west, open water east, a 70 m lane either side
    if (p.x < ENTRY_X - 4) p.x = ENTRY_X - 4;
    if (p.x > -1436) p.x = -1436;
    if (p.z < CZ - 40) p.z = CZ - 40;
    if (p.z > CZ + 40) p.z = CZ + 40;
    this.bobT += d;
    p.y = SEA_Y + 0.4 + Math.sin(this.bobT * 3.1) * 0.08;
    if (vx !== 0 || vz !== 0) this.game.player.facing = Math.atan2(vx, vz);

    // fighting the current: stroke west for 10 s and it bills you
    if (ax < -0.5) {
      this.againstT += d;
      this.stamina = Math.max(0, this.stamina - 6 * d);
      if (this.againstT >= 10) {
        this.againstT = 0;
        this.penalised = true;
        this.stamina = Math.max(0, this.stamina - 25);
        takeUpTo(this.game, PAY.petty, 'current chase fought the drift');
        this.game.hud.toast('FIGHTING THE DRIFT', `Stamina ${Math.round(this.stamina)} - costs ${PAY.petty} dollars`);
      }
    } else {
      this.againstT = Math.max(0, this.againstT - d * 2);
      this.stamina = Math.min(100, this.stamina + 8 * d);
    }
    if (this.stamina <= 0) {
      this.game.hud.toast('EXHAUSTED', 'The current wins this round');
      this.finish(false);
      return;
    }
    for (let i = 0; i < 4; i++) {
      if (this.tagged[i]) continue;
      const dx = p.x - BOUYS[i].x, dz = p.z - BOUYS[i].z;
      if (dx * dx + dz * dz < TAG_R * TAG_R) this.tagBuoy(i);
    }
    if (!this.running) return;
    this.timeLeft -= d;
    if (this.timeLeft <= 0) { this.finish(false); return; }
    this.setHud(`CURRENT CHASE ${this.taggedCount}/4 - ${Math.ceil(this.timeLeft)}s - stamina ${Math.round(this.stamina)}`);
  }

  update(dt: number) {
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) return;
    this.game.frameBlips.push(this.blip);
    // idle life: swimmers breathe, buoys bob, drift rings slide east
    if (dx * dx + dz * dz < 120 * 120) {
      this.swimmerT += d;
      for (const s of this.swimmers) s.update(d);
      for (let i = 0; i < 4; i++) {
        if (this.tagged[i]) continue;
        _m.makeTranslation(BOUYS[i].x, SEA_Y + 0.25 + Math.sin(this.swimmerT * 1.6 + i * 1.7) * 0.1, BOUYS[i].z);
        this.buoys.setMatrixAt(i, _m);
      }
      for (let i = 0; i < 6; i++) {
        const off = ((this.swimmerT * CURRENT + i * 9) % 54);
        _m.makeTranslation(-1496 + off, SEA_Y + 0.1, -860 + (i % 2 ? 5 : -5));
        this.drift.setMatrixAt(i, _m);
      }
    }
    if (this.running) {
      if (this.game.dead || this.game.player.vehicle) { this.stop(); return; }
      this.stepSwim(d);
      return;
    }
    // entry offer: desktop E, phone tap button
    const p = this.game.player.position;
    if (!this.game.player.vehicle && !this.game.dead && this.isOpen() && (p.x - STALL_X) ** 2 + (p.z - STALL_Z) ** 2 < 36) {
      (this.game as any).interact?.offer({
        id: 'current-chase-entry', x: STALL_X, y: 2, z: STALL_Z, r: 4, priority: 3,
        label: `Ride the current - ${PAY.petty} dollars entry`,
        act: () => this.start(),
      });
    }
  }

  busy(): boolean { return this.running; }

  debug() {
    return { active: this.running, visible: this.group.visible, tagged: this.taggedCount, timeLeft: Math.round(this.timeLeft), stamina: Math.round(this.stamina), open: this.isOpen() };
  }

  dispose() {
    this.disposed = true;
    this.running = false;
    this.game.gfx.scene.remove(this.group);
    this.buoys.dispose();
    this.drift.dispose();
    for (const h of this.rings) h.remove();
    this.rings.length = 0;
    this.swimmers.length = 0;
    this.hud?.remove();
    this.hud = null;
    delete (this.game as any).currentChase;
  }
}

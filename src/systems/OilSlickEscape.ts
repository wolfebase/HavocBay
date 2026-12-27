/**
 * S1114 / S2573 - Oil Slick Escape: the slick is a steering wheel.
 * 16:00-23:00, in your own car near (41, -164): a 4-minute escape with heat
 * pre-loaded. Drive east along the street z -164 and enter each of 4 blipped
 * slicks at over 12 m/s, then A/D spins the car in place instead of
 * steering: spin at least 60 degrees and leave facing east within 6 s to
 * clear. Clears pay PAY.petty (double under 4 s), +25% and -50 heat while
 * wanted; finishing pays PAY.heist. A slow touch costs nothing (retry in
 * 2 s); only a missed spin costs 10 s of the clock.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { prop } from '../render/PropInst';
import { PAY } from './Bank';

const CX = 41, CZ = -164;
const NEAR = 300;
const DURATION = 240;
const MIN_SPEED = 12;
const RECOVER_LIMIT = 6;
const FAST_RECOVER = 4;
const SLICK_R = 5;
const PENALTY = 10;
const SPIN_RATE = 2.6; // rad/s while A/D is held on a slick
const MIN_SPIN = 1.0; // rad of rotation needed before the slick counts
const AIM_TOL = 0.8; // rad: heading error allowed on exit
const PAV_Z = -153; // pavement beside the street z -164: dressing only, never on the road
const _spinAng = { x: 0, y: 0, z: 0 };
const _spinVel = { x: 0, y: 0, z: 0 };
const wrapAngle = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));

const SLICKS: { x: number; z: number; name: string }[] = [
  { x: 80, z: -164, name: 'Leak 1' },
  { x: 125, z: -164, name: 'Leak 2' },
  { x: 175, z: -164, name: 'Leak 3' },
  { x: 225, z: -164, name: 'Leak 4' },
];

export class OilSlickEscape implements System {
  static anchor = { x: CX, z: CZ, r: 90 };

  private group = new THREE.Group();
  private dress = new THREE.Group(); // barrels / drums / cones: run only, never on the road at rest
  private slicks: InstBatch;
  private targetRing: InstHandle;
  private startRing: InstHandle;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: SLICKS[0].z, color: '#ff7a2e', size: 11 };
  private active = false;
  private idx = 0;
  private cleared = 0;
  private startedAt = 0;
  private endsAt = 0;
  private nextAt = 0;
  private state: 'approach' | 'spinning' = 'approach';
  private crossAt = 0;
  private insideSlick = false;
  private spinT = 0; // 10 Hz gate for reading A/D on the slick
  private spinAxis = 0;
  private prevYaw = 0;
  private spinAccum = 0; // total radians rotated during this slick
  private targetYaw = Math.PI / 2;
  private retryAt = 0;
  private onFootT = 0;
  private disposed = false;
  private m = new THREE.Matrix4();
  private c = new THREE.Color();

  constructor(private game: Game) {
    (game as any).oilSlickEscape = this;
    this.group.name = 'oil-slick-escape';
    this.dress.name = 'oil-slick-dressing';
    this.dress.visible = false;
    this.group.add(this.dress);
    this.game.gfx.scene.add(this.group);
    this.buildDressing();
    this.slicks = inst.batch('disc', SLICKS.length, { owner: this.group, base: new THREE.Matrix4().makeScale(4.4, 1, 4.4) });
    for (let i = 0; i < SLICKS.length; i++) {
      this.m.makeTranslation(SLICKS[i].x, 0.06, SLICKS[i].z);
      this.slicks.setMatrixAt(i, this.m);
      this.slicks.setColorAt(i, this.c.set(0x181c22));
    }
    this.targetRing = inst.add('ring', { x: SLICKS[0].x, y: 0.09, z: SLICKS[0].z, scale: 6, color: 0xff7a2e, owner: this.group });
    this.targetRing.setVisible(false);
    this.startRing = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 4.5, color: 0xffd23f, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffb38a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    try { game.hud.region('bc').appendChild(this.hud); } catch { document.body.appendChild(this.hud); }
    const phone = (game as any).phone;
    if (phone && typeof phone.registerApp === 'function') {
      phone.registerApp({
        key: 'oilslick', name: 'OIL SLICK', glyph: 'O', bg: '#5a2d0e',
        rows: () => [
          { t: 'Oil Slick Escape', s: this.active ? `${this.cleared}/4 slicks - ${Math.max(0, Math.ceil(this.endsAt - this.game.time))}s left` : '16:00-23:00 - drive in at 41, -164', c: '#ff7a2e' },
          { t: this.active ? 'Escape running' : 'Start escape', s: this.active ? `Finish pays ${PAY.heist} dollars` : `4 slicks, finish ${PAY.heist} dollars`, act: () => this.start() },
        ],
      });
    }
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.finish(false, 'Went down in the slick'); });
  }

  busy() { return this.active; }

  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= 16 && h < 23; }
  private wanted(): boolean { return (this.game.wanted?.level ?? 0) > 0; }
  private addHeat(h: number) { try { this.game.wanted?.addHeat?.(h); } catch { /* wanted optional */ } }
  private elapsed(): number { return this.active ? Math.max(0, this.game.time - this.startedAt) : 0; }

  private buildDressing() {
    const drums: THREE.BufferGeometry[] = [];
    const box = (list: THREE.BufferGeometry[], x: number, y: number, z: number, sx: number, sy: number, sz: number, ry = 0) => {
      const g = new THREE.BoxGeometry(sx, sy, sz).toNonIndexed();
      if (ry) g.rotateY(ry);
      g.translate(x, y, z);
      list.push(g);
    };
    const cyl = (list: THREE.BufferGeometry[], x: number, y: number, z: number, r: number, h: number) => {
      const g = new THREE.CylinderGeometry(r, r, h, 12).toNonIndexed();
      g.translate(x, y, z);
      list.push(g);
    };
    // Spilled-drum staging on the pavement at z -153 beside each slick and
    // the start ring: nothing stands on the street, so the road stays drivable.
    for (const s of SLICKS) {
      inst.add(prop('barrel'), { x: s.x - 7, y: 0, z: PAV_Z, sx: 1.85, sy: 1.24, sz: 1.85, color: 0x3d5a78, owner: this.dress });
      inst.add(prop('barrel'), { x: s.x + 7, y: 0, z: PAV_Z, sx: 1.85, sy: 1.24, sz: 1.85, color: 0x3d5a78, owner: this.dress });
      cyl(drums, s.x - 6.2, 0.45, PAV_Z + 2.2, 0.45, 0.9);
      for (const dx of [-5.5, 5.5]) for (const dz of [-1, 1]) inst.add(prop('cone'), { x: s.x + dx, y: 0, z: PAV_Z + dz, sx: 2.56, sy: 1.56, sz: 2.56, owner: this.dress });
    }
    inst.add(prop('barrel'), { x: CX - 6, y: 0, z: PAV_Z, sx: 1.85, sy: 1.24, sz: 1.85, color: 0x3d5a78, owner: this.dress });
    inst.add(prop('barrel'), { x: CX + 6, y: 0, z: PAV_Z, sx: 1.85, sy: 1.24, sz: 1.85, color: 0x3d5a78, owner: this.dress });
    box(drums, CX, 0.4, PAV_Z + 1.5, 3.4, 0.8, 0.6);
    box(drums, CX - 3.2, 0.35, PAV_Z - 1, 0.6, 0.7, 2.4, 0.4);
    box(drums, CX + 3.2, 0.35, PAV_Z - 1, 0.6, 0.7, 2.4, -0.4);
    const defs: [THREE.BufferGeometry[], THREE.Material][] = [
      [drums, mats.std({ color: 0x8a6a2f, roughness: 0.8 })],
    ];
    for (const [list, mat] of defs) {
      if (!list.length) continue;
      const geo = mergeGeometries(list, false);
      list.forEach((g) => g.dispose());
      if (!geo) continue;
      const mesh = new THREE.Mesh(geo, mat);
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.dress.add(mesh);
    }
  }

  private paintSlicks() {
    for (let i = 0; i < SLICKS.length; i++) {
      const col = i < this.idx ? 0x3cdc5a : i === this.idx ? (this.state === 'spinning' ? 0xffd23f : 0xff7a2e) : 0x181c22;
      this.slicks.setColorAt(i, this.c.set(col));
    }
  }

  private start() {
    if (this.disposed || this.active) return;
    if (!this.open()) { this.game.bus.emit('toast', { big: 'OIL SLICK CLOSED', small: 'Slicks run 16:00-23:00' }); return; }
    if (!this.game.player.vehicle) { this.game.bus.emit('toast', { big: 'NEED A CAR', small: 'Drive the start ring to start the escape' }); return; }
    if (this.game.time < this.nextAt) { this.game.bus.emit('toast', { big: 'OIL SLICK', small: 'The next escape opens in a moment' }); return; }
    this.active = true;
    this.dress.visible = true;
    this.idx = 0; this.cleared = 0; this.state = 'approach';
    this.startedAt = this.game.time;
    this.endsAt = this.game.time + DURATION;
    this.retryAt = 0; this.onFootT = 0; this.insideSlick = false;
    this.startRing.setColor(0xff7a2e);
    this.targetRing.setVisible(true);
    this.paintSlicks();
    this.addHeat(150);
    this.game.bus.emit('mission', { kind: 'start', id: 'oil-slick-escape', text: 'Cross 4 oil slicks at speed and recover in 4 minutes' });
    this.game.bus.emit('toast', { big: 'OIL SLICK ESCAPE', small: `Heat is on you - 4 slicks, over ${MIN_SPEED} m/s, finish pays ${PAY.heist} dollars` });
    this.playSound();
  }

  private clearSlick() {
    const i = this.idx;
    const recoverT = this.game.time - this.crossAt;
    const w = this.wanted();
    let pay: number = PAY.petty;
    if (recoverT < FAST_RECOVER) pay *= 2;
    if (w) { pay = Math.round(pay * 1.25); this.addHeat(-50); }
    this.cleared++;
    this.game.bus.emit('cash', { amount: pay, reason: 'oil slick cleared' });
    this.game.bus.emit('toast', {
      big: `SLICK ${i + 1}/4 CLEAR`,
      small: `+${pay} dollars${recoverT < FAST_RECOVER ? ' (fast spin x2)' : ''}${w ? ' (wanted +25%, heat -50)' : ''} - ${SLICKS[i].name}`,
    });
    this.playSound();
    this.idx++;
    this.state = 'approach';
    if (this.idx >= SLICKS.length) this.finish(true, 'All 4 slicks cleared');
  }

  private penalise(why: string) {
    this.endsAt -= PENALTY;
    this.retryAt = this.game.time + 2;
    this.game.bus.emit('toast', { big: 'SLICK PENALTY', small: `${why} - 10 s off the clock` });
    this.playSound();
  }

  private finish(won: boolean, why: string) {
    if (!this.active) return;
    this.active = false;
    this.dress.visible = false;
    this.stopSpin();
    this.nextAt = this.game.time + 20;
    this.state = 'approach';
    this.targetRing.setVisible(false);
    this.startRing.setColor(0xffd23f);
    this.paintSlicks();
    this.setHud('');
    if (won) {
      this.game.bus.emit('cash', { amount: PAY.heist, reason: 'oil slick escape complete' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'oil-slick-escape' });
      this.game.bus.emit('toast', { big: 'SLICKS BANKED', small: `Heat shed - bonus +${PAY.heist} dollars` });
      this.playSound();
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'oil-slick-escape' });
      this.game.bus.emit('toast', { big: 'ESCAPE FAILED', small: `${why} - ${this.cleared}/4 slicks` });
    }
  }

  private playSound() {
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private stopSpin() {
    const veh = this.game.player.vehicle;
    if (!veh || !veh.body.isValid()) return;
    _spinAng.x = 0; _spinAng.y = 0; _spinAng.z = 0;
    veh.body.setAngvel(_spinAng, true);
  }

  // The slick as steering wheel: checked at 10 Hz while spinning, applied
  // before the vehicle steps, so A/D turns the car in place instead of
  // steering the wheels. Cached input + scratch objects: no allocation.
  fixedUpdate(dt: number) {
    if (this.disposed || !this.active || this.state !== 'spinning') return;
    const veh = this.game.player.vehicle;
    if (!veh || !veh.body.isValid()) return;
    this.spinT += dt;
    if (this.spinT < 0.1) return;
    this.spinT = 0;
    const cur = SLICKS[this.idx];
    if (!cur) return;
    const p = veh.position;
    if ((p.x - cur.x) ** 2 + (p.z - cur.z) ** 2 >= SLICK_R * SLICK_R) return;
    this.spinAxis = this.game.input.axis('KeyA', 'KeyD');
    veh.input.steer = 0; // wheels straight: A/D rotates the whole car instead
    _spinAng.x = 0; _spinAng.z = 0;
    _spinAng.y = this.spinAxis * SPIN_RATE;
    veh.body.setAngvel(_spinAng, true);
    const lv = veh.body.linvel(); // bleed speed so the spin happens on the slick
    const k = Math.exp(-1.8 * 0.1);
    _spinVel.x = lv.x * k; _spinVel.y = lv.y; _spinVel.z = lv.z * k;
    veh.body.setLinvel(_spinVel, true);
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const near = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { if (this.active) this.setHud('OIL SLICK - follow the blip'); return; }
    this.startRing.set(CX, 0.06, CZ, 4.5 + Math.sin(this.game.time * 2) * 0.3);
    const p = this.game.player.position;
    const veh = this.game.player.vehicle ?? null;
    const inCar = Boolean(veh) && !this.game.dead;

    if (!this.active) {
      this.setHud(this.open() ? (inCar ? '' : 'OIL SLICK - 16:00-23:00, drive the start ring to escape') : 'OIL SLICK - slicks run 16:00-23:00, drive the start ring');
      if (this.open() && inCar && this.game.time >= this.nextAt && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 64) {
        (this.game as any).interact?.offer({
          id: 'oil-slick-start', x: CX, y: 1, z: CZ, r: 8, priority: 4, vehicleOk: true,
          label: `Start oil slick escape - 4 slicks, finish ${PAY.heist} dollars`,
          act: () => this.start(),
        });
      }
      return;
    }

    if (this.game.time >= this.endsAt) { this.finish(false, 'The clock ran out'); return; }
    if (!veh) {
      this.onFootT += dt;
      if (this.onFootT > 3) { this.finish(false, 'Out of the car'); return; }
    } else this.onFootT = 0;

    const cur = SLICKS[this.idx];
    if (!cur) { this.finish(true, 'All 4 slicks cleared'); return; }
    const speed = veh ? Math.abs(veh.speed) : 0;
    const left = Math.max(0, Math.ceil(this.endsAt - this.game.time));
    this.blip.x = cur.x; this.blip.z = cur.z;
    this.game.frameBlips.push(this.blip);
    const pulse = this.state === 'spinning' ? 6.4 + Math.sin(this.game.time * 12) * 0.8 : 6 + Math.sin(this.game.time * 3) * 0.4;
    this.targetRing.set(cur.x, 0.09, cur.z, pulse);
    this.targetRing.setColor(this.state === 'spinning' ? 0xffd23f : 0xff7a2e);
    this.paintSlicks();
    const d2 = (p.x - cur.x) ** 2 + (p.z - cur.z) ** 2;
    const inside = d2 < SLICK_R * SLICK_R;

    if (this.state === 'spinning') {
      const spinT = this.game.time - this.crossAt;
      if (spinT >= RECOVER_LIMIT) {
        this.state = 'approach'; this.insideSlick = false; this.stopSpin();
        this.penalise('Still spinning after 6 s');
        return;
      }
      if (veh) {
        const yaw = veh.yaw;
        this.spinAccum += Math.abs(wrapAngle(yaw - this.prevYaw));
        this.prevYaw = yaw;
      }
      if (!inside) { // exited: only counts if spun and facing the next gate
        this.insideSlick = false; this.stopSpin();
        if (this.spinAccum >= MIN_SPIN && veh && Math.abs(wrapAngle(this.targetYaw - veh.yaw)) <= AIM_TOL) this.clearSlick();
        else {
          this.state = 'approach';
          this.penalise(this.spinAccum < MIN_SPIN ? 'Barely turned on the slick - spin more' : 'Exited facing the wrong way - spin to the next gate');
        }
        return;
      }
      const deg = Math.round(this.spinAccum * 57.3);
      const aimed = veh && Math.abs(wrapAngle(this.targetYaw - veh.yaw)) <= AIM_TOL;
      this.setHud(`OIL SLICK - ${left}s - SPIN with A/D: ${deg} degrees turned${aimed ? ' - aimed!' : ' - face the next gate'} - ${Math.max(0, Math.ceil(RECOVER_LIMIT - spinT))}s`);
      return;
    }

    this.setHud(`SLICK ${this.idx + 1}/4 - drive east over ${MIN_SPEED} m/s, now ${speed.toFixed(0)}`);
    if (!inside) { this.insideSlick = false; return; }
    if (this.insideSlick || this.game.time < this.retryAt) return;
    this.insideSlick = true;
    if (speed > MIN_SPEED && veh) {
      this.state = 'spinning';
      this.crossAt = this.game.time;
      this.prevYaw = veh.yaw;
      this.spinAccum = 0; this.spinT = 0; this.spinAxis = 0;
      const next = SLICKS[this.idx + 1];
      this.targetYaw = next ? Math.atan2(next.x - cur.x, next.z - cur.z) : Math.PI / 2;
      this.game.bus.emit('toast', { big: `SLICK ${this.idx + 1} HIT`, small: `At ${speed.toFixed(0)} m/s - A/D is the steering wheel now: spin and leave facing east${next ? ` toward ${next.name}` : ''}` });
    } else {
      // Too slow: no time lost, just back up and take a run at it again.
      this.retryAt = this.game.time + 2;
      this.game.bus.emit('toast', { big: 'TOO SLOW - back up and take a run', small: 'No time lost - retry in 2 s' });
      this.playSound();
    }
  }

  debug() {
    return {
      active: this.active, visible: this.group.visible,
      open: this.open(), idx: this.idx, cleared: this.cleared,
      state: this.state, wanted: this.wanted(),
      spinning: this.state === 'spinning', spinDeg: Math.round(this.spinAccum * 57.3),
      targetYaw: this.targetYaw, spinAxis: this.spinAxis,
      left: this.active ? Math.max(0, Math.ceil(this.endsAt - this.game.time)) : 0,
      elapsed: this.elapsed(),
    };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.hud?.remove();
    this.hud = null;
    this.slicks.dispose();
    this.targetRing.remove();
    this.startRing.remove();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh) m.geometry?.dispose();
    });
    delete (this.game as any).oilSlickEscape;
  }
}

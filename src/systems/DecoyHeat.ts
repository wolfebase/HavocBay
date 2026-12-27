import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import { props } from '../render/PropKit';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { prop } from '../render/PropInst';
import { PAY } from './Bank';

const CX = 41, CZ = -82;
const NEAR = 300;
const RUN_TIME = 240;
const DRAW_TIME = 15;
const MAX_POLICE = 3;
const SPOTS: { x: number; z: number; yaw: number; axis: 'x' | 'z' }[] = [
  { x: 30, z: -71, yaw: Math.PI / 2, axis: 'x' },
  { x: 93, z: -41, yaw: 0, axis: 'z' },
  { x: 41, z: -153, yaw: Math.PI / 2, axis: 'x' },
  { x: -41, z: -93, yaw: Math.PI / 2, axis: 'x' },
];
const _m = new THREE.Matrix4();
const _f = new THREE.Vector3();

interface Decoy { car: Vehicle | null; x: number; z: number; drawT: number; drawn: boolean; }

export class DecoyHeat implements System {
  static anchor = { x: CX, z: CZ, r: 140 };
  private group = new THREE.Group();
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private timeLeft = 0;
  private plantIdx = 0;
  private scored = 0;
  private decoy: Decoy | null = null;
  private decoys: Vehicle[] = [];
  private police: Vehicle[] = [];
  private blip: Blip = { x: CX, z: CZ, color: '#ff3b8d', size: 9 };
  private ring: InstHandle;
  private beacon: InstHandle;
  private cones: InstBatch;
  private acc1 = 0;
  private spotCd = 0;
  private drawPulse = 0;

  constructor(private game: Game) {
    (game as any).decoyHeat = this;
    this.group.name = 'decoy-heat';
    this.group.userData.noBatch = true;
    game.gfx.scene.add(this.group);
    this.build();
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ - 11, scale: 4, color: 0xff3b8d, owner: this.group });
    this.beacon = inst.add('orb', { x: CX, y: 3, z: CZ - 11, scale: 0.35, color: 0xff3b8d, owner: this.group });
    this.cones = inst.batch(prop('coneUnit'), 10, { owner: this.group, base: new THREE.Matrix4().makeScale(0.35, 0.7, 0.35) });
    this.cones.visible = false;
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ff9ec4;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    try { game.hud.region('bc').appendChild(this.hud); } catch { /* HUD not ready */ }
    game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.endRun(false); });
  }

  private build() {
    const g = this.group;
    props.add(g, 'neon', { x: 50, y: 4.2, z: -71, rotY: Math.PI, text: 'DECOY', color: 0xff3b8d });
    props.add(g, 'barrier', { x: 34, z: -71, rotY: 0.15, color: 0xd8322a });
    props.add(g, 'barrier', { x: 44, z: -71, rotY: -0.12, color: 0xd8322a });
    props.add(g, 'cones', { x: 38, z: -71.6, rotY: Math.PI / 2, color: 0xf0621c });
    props.add(g, 'lamp', { x: 54, z: -71 });
    props.add(g, 'crates', { x: 58, z: -71.5, rotY: 0.4 });
    props.add(g, 'stall', { x: 46, z: -71.4, rotY: Math.PI, text: 'DECOY CREW', color: 0xff3b8d });
    props.add(g, 'bench', { x: 36, z: -70.2, rotY: 0.1 });
    props.add(g, 'tyres', { x: 60, z: -70.6, rotY: 0.3, color: 0xd8322a });
    g.userData.hero = true;
  }

  private openHours(): boolean { const h = this.game.gfx.timeOfDay; return h >= 12 && h < 20; }
  busy(): boolean { return this.active; }
  debug() { return { active: this.active, visible: this.group.visible, scored: this.scored, plant: this.plantIdx, timeLeft: Math.ceil(this.timeLeft), police: this.police.length, decoys: this.decoys.length, open: this.openHours() }; }

  start() {
    if (this.active || this.disposed) return;
    if (!this.openHours()) { this.game.hud.toast('DECOY HEAT', 'Runs 12:00-20:00'); return; }
    this.active = true; this.timeLeft = RUN_TIME; this.plantIdx = 0; this.scored = 0; this.decoy = null;
    this.game.bus.emit('mission', { kind: 'start', id: 'decoy-heat', text: 'Plant 4 decoys - draw the cops off you' });
    this.game.hud.toast('DECOY HEAT', 'Plant a decoy, let the cops chase the prop');
  }

  stop() { this.endRun(false); }

  private plant() {
    if (!this.active || this.decoy || this.plantIdx >= SPOTS.length) return;
    const s = SPOTS[this.plantIdx];
    const kind = this.plantIdx % 2 ? 'van' : 'sedan';
    let car: Vehicle | null = null;
    try { car = this.game.spawnVehicle?.(kind, new THREE.Vector3(s.x, 0.9, s.z), s.yaw, 0xffd23f); } catch { car = null; }
    if (car) {
      car.driver = null; car.input.throttle = 0; car.input.steer = 0; car.input.handbrake = true;
      this.decoys.push(car);
    }
    this.decoy = { car, x: s.x, z: s.z, drawT: 0, drawn: false };
    this.ensurePolice(s);
    this.ring.set(s.x, 0.06, s.z, 5);
    this.beacon.set(s.x, 3, s.z, 0.35);
    this.layoutCones(s.x, s.z, s.yaw);
    this.cones.visible = true;
    this.game.hud.toast('DECOY PLANTED', 'Cops incoming - go on to the next mark, 26 m clear of them');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(s.x, 1, s.z) });
  }

  private layoutCones(x: number, z: number, yaw: number) {
    const c = Math.cos(yaw), s = Math.sin(yaw);
    for (let i = 0; i < 10; i++) {
      const a = (i / 10) * Math.PI * 2;
      const lx = Math.cos(a) * 4.4, lz = Math.sin(a) * 4.4;
      _m.makeTranslation(x + lx * c + lz * s, 0, z - lx * s + lz * c);
      this.cones.setMatrixAt(i, _m);
    }
  }

  private ensurePolice(s: { x: number; z: number; axis: 'x' | 'z' }) {
    const live = this.police.filter((v) => !v.destroyed);
    this.police = live;
    for (let i = live.length; i < MAX_POLICE; i++) {
      const off = (i - 1) * 38 + 12;
      let pos: THREE.Vector3, yaw: number;
      if (s.axis === 'x') {
        const road = Math.round(s.z / 82) * 82;
        pos = new THREE.Vector3(s.x + off, 0.9, road + 2.2);
        yaw = off > 0 ? -Math.PI / 2 : Math.PI / 2;
      } else {
        const road = Math.round(s.x / 82) * 82;
        pos = new THREE.Vector3(road - 2.2, 0.9, s.z + off);
        yaw = off > 0 ? 0 : Math.PI;
      }
      let car: Vehicle | null = null;
      try { car = this.game.spawnVehicle?.('police', pos, yaw); } catch { car = null; }
      if (!car) return;
      car.driver = 'ai'; car.siren = true;
      try { const f = car.forward(_f); car.body.setLinvel({ x: f.x * 10, y: 0, z: f.z * 10 }, true); } catch { /* body may be asleep */ }
      this.police.push(car);
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private endRun(win: boolean) {
    if (!this.active) { this.clearField(); return; }
    this.active = false;
    if (win) {
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'decoy heat gig' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'decoy-heat' });
      this.game.hud.toast('ALL 4 DECOYS', `+${PAY.gig} dollars - heat moved`);
    } else if (this.scored > 0) {
      this.game.bus.emit('mission', { kind: 'fail', id: 'decoy-heat' });
      this.game.hud.toast('RUN OVER', `${this.scored} of 4 decoys scored`);
    } else {
      this.game.bus.emit('mission', { kind: 'abandon', id: 'decoy-heat' });
      this.setHud('');
    }
    this.clearField();
  }

  private clearField() {
    for (const v of this.decoys) if (!v.destroyed && this.game.player.vehicle !== v) { try { this.game.removeVehicle(v); } catch { /* gone */ } }
    for (const v of this.police) if (!v.destroyed && this.game.player.vehicle !== v) { try { this.game.removeVehicle(v); } catch { /* gone */ } }
    this.decoys.length = 0; this.police.length = 0; this.decoy = null;
    this.cones.visible = false;
    this.beacon.setVisible(false);
    this.setHud('');
  }

  private retarget() {
    // 1 Hz: police chase the active decoy when one is planted, else the player.
    const d = this.decoy;
    if (!d) return;
    if (this.police.length < MAX_POLICE) this.ensurePolice(SPOTS[this.plantIdx]);
  }

  private checkSpotted() {
    if (!this.active || this.spotCd > 0) return;
    const p = this.game.player.position;
    for (const v of this.police) {
      if (v.destroyed) continue;
      const dx = v.position.x - p.x, dz = v.position.z - p.z;
      if (dx * dx + dz * dz < 26 * 26) {
        this.spotCd = 5;
        this.timeLeft -= 10;
        try { this.game.wanted?.addHeat(10); } catch { /* wanted missing */ }
        this.game.hud.toast('SPOTTED!', '-10 seconds and +10 heat');
        break;
      }
    }
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    this.group.visible = dx * dx + dz * dz < NEAR * NEAR;
    if (!this.group.visible) return;
    const p = this.game.player.position;
    const open = this.openHours();
    const interact = (this.game as any).interact;

    if (!this.active) {
      if (open && interact?.offer && (p.x - 41) ** 2 + (p.z + 71) ** 2 < 49) {
        interact.offer({ id: 'decoy-heat-start', x: 41, y: 1, z: -71, r: 6, priority: 3, vehicleOk: true,
          label: `Decoy Heat - 4 plants, up to ${PAY.job * 4 + PAY.gig} dollars`, act: () => this.start() });
      }
      this.setHud(open && (p.x - 41) ** 2 + (p.z + 71) ** 2 < 900 ? 'DECOY HEAT - 12:00-20:00' : '');
      return;
    }

    this.timeLeft -= dt;
    this.spotCd = Math.max(0, this.spotCd - dt);
    this.acc1 += dt;
    if (this.acc1 >= 1) { this.acc1 = 0; this.retarget(); this.checkSpotted(); }

    const target = this.plantIdx < SPOTS.length ? SPOTS[this.plantIdx] : null;
    if (target && !this.decoy) {
      this.blip.x = target.x; this.blip.z = target.z;
      this.game.frameBlips.push(this.blip);
      this.ring.set(target.x, 0.06, target.z, 4 + Math.sin(this.game.time * 3) * 0.4);
      this.beacon.setVisible(true);
      this.beacon.set(target.x, 3 + Math.sin(this.game.time * 4) * 0.3, target.z, 0.35);
      if (interact?.offer && (p.x - target.x) ** 2 + (p.z - target.z) ** 2 < 25) {
        interact.offer({ id: 'decoy-heat-plant', x: target.x, y: 1, z: target.z, r: 5, priority: 6, vehicleOk: true,
          label: `Plant decoy ${this.plantIdx + 1} of 4`, act: () => this.plant() });
      }
    }

    if (this.decoy) { // where to slip away to: the next spot, after the last one the start
      const to = SPOTS[this.plantIdx + 1] ?? { x: 41, z: -71 };
      this.blip.x = to.x; this.blip.z = to.z; this.game.frameBlips.push(this.blip);
    }
    if (this.decoy) {
      let near = 0;
      for (const v of this.police) {
        if (v.destroyed) continue;
        const ddx = v.position.x - this.decoy.x, ddz = v.position.z - this.decoy.z;
        if (ddx * ddx + ddz * ddz < 20 * 20) near++;
      }
      if (near > 0 && !this.decoy.drawn) {
        this.decoy.drawT += dt;
        this.drawPulse += dt;
        if (this.drawPulse > 0.25) { this.drawPulse = 0; this.beacon.setColor(near ? 0xffd23f : 0xff3b8d); }
        if (this.decoy.drawT >= DRAW_TIME) {
          this.decoy.drawn = true;
          this.scored++;
          this.game.bus.emit('cash', { amount: PAY.job, reason: 'decoy drew the cops' });
          this.game.hud.toast(`DECOY ${this.scored} OF 4`, `+${PAY.job} dollars - cops fooled`);
          if (this.decoy.car && !this.decoy.car.destroyed && this.game.player.vehicle !== this.decoy.car) {
            try { this.game.removeVehicle(this.decoy.car); } catch { /* gone */ }
          }
          this.decoy = null;
          this.cones.visible = false;
          this.beacon.setVisible(false);
          this.plantIdx++;
          if (this.plantIdx >= SPOTS.length) { this.endRun(true); return; }
        }
      }
    }

    if (this.timeLeft <= 0) { this.endRun(false); return; }
    const dTxt = this.decoy ? `DRAWING ${Math.min(DRAW_TIME, Math.ceil(this.decoy.drawT))}/${DRAW_TIME}s` : `PLANT ${this.plantIdx + 1}/4`;
    this.setHud(`DECOY HEAT ${this.scored}/4 - ${dTxt} - ${Math.ceil(this.timeLeft)}s`);
  }

  fixedUpdate(dt: number) {
    if (!this.active || this.disposed) return;
    const target = this.decoy ? { x: this.decoy.x, z: this.decoy.z, decoy: true } : { x: this.game.player.position.x, z: this.game.player.position.z, decoy: false };
    for (const v of this.police) {
      if (v.destroyed) continue;
      const tx = target.x - v.position.x, tz = target.z - v.position.z;
      const dist = Math.hypot(tx, tz);
      const f = v.forward(_f); f.y = 0;
      const ang = Math.atan2(f.z * tx - f.x * tz, f.x * tx + f.z * tz);
      if (target.decoy && dist < 10) {
        v.input.throttle = Math.abs(v.speed) > 2 ? -1 : 0;
        v.input.steer = 0.6;
        v.input.handbrake = Math.abs(v.speed) < 2;
        continue;
      }
      v.input.steer = THREE.MathUtils.clamp(-ang * 2.2, -1, 1);
      v.input.throttle = Math.abs(ang) > 1.9 && dist < 25 ? -0.7 : 1;
      if (v.input.throttle < 0) v.input.steer = -v.input.steer;
      v.input.handbrake = Math.abs(ang) > 1.1 && Math.abs(v.speed) > 12 && v.input.throttle > 0;
    }
    void dt;
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.clearField();
    this.game.gfx.scene.remove(this.group);
    this.ring.remove(); this.beacon.remove(); this.cones.dispose();
    this.hud?.remove();
    delete (this.game as any).decoyHeat;
  }
}

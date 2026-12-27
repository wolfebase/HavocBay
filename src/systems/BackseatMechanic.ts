import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { PAY } from './Bank';

// Backseat Mechanic - he fixes it while you drive.
// The fun is driving as his workbench: a mechanic rides in the back seat and only repairs while
// you crawl under 8 m/s in a straight line. A hard brake, a sharp steer or a crash knocks his
// tools and resets the car to its damaged state, so you crawl to the depot and let him fix it
// instead of racing. Three cars to full health pays the gig; a fast fix pays extra.
const CX = 287, CZ = -205;              // anchor (mid-block, covered by r)
const ROAD_X = 328;                     // road centre (multiple of 82), runs north-south
const SX = 317, SZ = -205;              // front: 11 m west of the road centre (x = 328), on the sidewalk (287, -205 is the park anchor)
const CAR_X = 320.5, CAR_Z = -205;      // work car parked just off the driving lanes
const NEAR = 300, OPEN_H = 10, CLOSE_H = 22, NEED = 3;
const START_HP = 48, REPAIR_PER_S = 4, MAX_SPEED = 8, DEPOT_R = 75;
const _m = new THREE.Matrix4();
const _c = new THREE.Color();

export class BackseatMechanic implements System {
  static anchor = { x: CX, z: CZ, r: 140 };
  private group = new THREE.Group();
  private disposed = false;
  private active = false;
  private repaired = 0;
  private target: Vehicle | null = null;
  private spawned = false;
  private runT = 0;
  private acc = 0;
  private prevSpeed = 0;
  private knockCool = 0;
  private crashCool = 0;
  private repairing = false;
  private lastHud = '';
  private hud: HTMLDivElement | null = null;
  private blip: Blip = { x: CAR_X, z: CAR_Z, color: '#ff9a2e', size: 10 };
  private ring: InstHandle;
  private tools: InstBatch;
  private rider: CharacterModel | null = null;

  constructor(private game: Game) {
    (game as any).backseatMechanic = this;
    this.group.name = 'backseat-mechanic';
    this.game.gfx.scene.add(this.group);
    this.buildDepot();
    // At rest: the 2.5 m ring at the front; tools stay hidden until a run is live.
    this.ring = inst.add('ring', { x: SX, y: 0.06, z: SZ, scale: 2.5, color: 0xff9a2e, owner: this.group });
    this.tools = inst.batch('box', 6, { owner: this.group, base: new THREE.Matrix4().makeScale(0.45, 0.35, 0.45) });
    this.tools.visible = false;
    // Backseat mechanic: appears beside the work car while a run is live.
    try {
      this.rider = new CharacterModel(MODELS.man);
      this.rider.applyLook(randomLook('worker', false, () => 0.57));
      this.rider.object.visible = false;
      this.rider.whenReady.then(() => this.rider?.play('drive', 0)).catch(() => {});
      this.group.add(this.rider.object);
    } catch { /* visual only */ }
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#ffcf8a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    try { this.game.hud.region('bc').appendChild(this.hud); } catch { /* HUD not ready */ }
    const phone = (this.game as any).phone;
    if (phone && typeof phone.registerApp === 'function') {
      phone.registerApp({
        key: 'backseat-mechanic', name: 'BACKSEAT FIX', glyph: 'W', bg: '#8a4a12',
        rows: () => [{ t: 'Backseat Mechanic', s: this.active ? `Car ${this.repaired + 1}/${NEED} - ${this.target ? Math.round(this.target.health) : 0}% - crawl slow and straight` : `10:00-22:00 - 3 cars, finish pays ${PAY.gig} dollars`, c: '#ffcf8a' },
          { t: 'Hire the mechanic', s: this.active ? 'Run live' : `Crawl fixes, crashes cost 30 dollars`, act: () => { if (!this.active && this.inHours()) this.start(); } }],
      });
    }
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
    this.game.bus.on('impact', (e) => { if (!this.disposed && this.active) this.onImpact(e.vehicle, e.force); });
  }

  private buildDepot() {
    // At rest: one MECHANIC sign only (the 2.5 m ring is added in the constructor).
    props.add(this.group, 'neon', { x: SX, y: 4.2, z: SZ, rotY: Math.PI / 2, text: 'MECHANIC', color: 0xff9a2e });
  }

  private inHours() { const h = this.game.gfx.timeOfDay; return h >= OPEN_H && h < CLOSE_H; }
  private cash() { return (this.game.player as any)?.cash ?? 0; }

  private placeTools(x: number, z: number) {
    for (let i = 0; i < 6; i++) {
      _m.makeTranslation(x - 1.2 + (i % 3) * 0.7, 0.25, z - 1 + Math.floor(i / 3) * 0.7);
      this.tools.setMatrixAt(i, _m);
      this.tools.setColorAt(i, _c.setHex(i % 2 ? 0xff9a2e : 0xb8c4cc));
    }
    this.tools.instanceMatrix.needsUpdate = true;
    if (this.tools.instanceColor) this.tools.instanceColor.needsUpdate = true;
  }

  private sound(url: string, vol = 0.6) {
    try { (this.game as any).audio?.play(url, { volume: vol }); } catch { /* optional */ }
  }

  start() {
    if (this.disposed || this.active || !this.inHours()) return;
    this.active = true; this.repaired = 0; this.runT = 0; this.acc = 0; this.knockCool = 0; this.crashCool = 0;
    this.tools.visible = true; this.placeTools(SX, SZ);
    this.spawnCar();
    this.game.bus.emit('mission', { kind: 'start', id: 'backseat-mechanic', text: 'Crawl slow and straight - the backseat mechanic repairs as you drive' });
    this.game.hud.toast('BACKSEAT MECHANIC HIRED', 'Get in the work car. Crawl under 8 m/s, straight - no hard brakes, no crashes.');
    this.sound('/assets/audio/kenney-interface-sounds/click_001.ogg', 0.5);
  }

  private spawnCar() {
    this.target = null; this.spawned = false;
    const spawn = (this.game as any).spawnVehicle?.bind(this.game);
    if (typeof spawn !== 'function') { this.game.hud.toast('NO CARS', 'Bring a car to the depot - he will fix yours'); return; }
    try {
      const v = spawn('sedan', new THREE.Vector3(CAR_X, 0.9, CAR_Z + this.repaired * 6), 0, 0xff9a2e);
      if (!v) return;
      v.health = START_HP; v.input.handbrake = true;
      this.target = v; this.spawned = true;
      this.ring.set(CAR_X, 0.06, CAR_Z + this.repaired * 6, 2.5); this.ring.setVisible(true);
      // Hop in if the player is already standing at the desk.
      if (this.game.player.position.distanceTo(v.position) < 7 && !this.game.player.vehicle) {
        try { this.game.player.enter(v); } catch { /* player gets in by hand */ }
      }
    } catch { /* no car this time: run waits for the player to bring one */ }
  }

  private knock(why: string) {
    if (!this.active || !this.target || this.knockCool > 0) return;
    this.knockCool = 2; this.repairing = false;
    this.target.health = START_HP;
    this.game.hud.toast('TOOLS KNOCKED!', `${why} - repair reset to ${START_HP}%`);
    this.sound('/assets/audio/kenney-interface-sounds/error_001.ogg', 0.5);
  }

  private onImpact(v: Vehicle, force: number) {
    if (!this.target || v !== this.target || this.crashCool > 0) return;
    if (force / Math.max(1, v.spec.mass) <= 150) return; // bump, not a crash
    this.crashCool = 3; this.knockCool = 2; this.repairing = false;
    this.target.health = START_HP; this.runT += 10;
    if (this.cash() >= 30) this.game.bus.emit('cash', { amount: -30, reason: 'backseat crash penalty' });
    this.game.hud.toast('CRASH!', 'Tools scattered - repair reset, +10 seconds, 30 dollars');
    this.sound('/assets/audio/kenney-interface-sounds/error_001.ogg', 0.6);
  }

  private completeCar() {
    const t = this.target; if (!t) return;
    this.repaired++;
    const fast = this.runT < 60;
    if (fast) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'backseat fast fix' });
      this.game.hud.toast(`CAR ${this.repaired}/${NEED} FIXED FAST!`, `+${PAY.job} dollars - under 60 seconds`);
    } else this.game.hud.toast(`CAR ${this.repaired}/${NEED} FIXED!`, 'Full health. Next car is waiting at the depot.');
    this.sound('/assets/audio/kenney-interface-sounds/success_001.ogg', 0.7);
    if (this.repaired >= NEED) {
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'backseat mechanic gig' });
      this.game.hud.toast('GIG BANKED!', `All 3 cars fixed - +${PAY.gig} dollars`);
      this.game.bus.emit('mission', { kind: 'pass', id: 'backseat-mechanic', text: `3 cars fixed - +${PAY.gig} dollars` });
      this.stop();
      return;
    }
    // Hand the player the next damaged car at the depot.
    if (this.game.player.vehicle === t) { try { this.game.player.exit(); } catch { /* already out */ } }
    if (this.spawned && !t.destroyed) { try { this.game.removeVehicle(t); } catch { /* gone */ } }
    this.spawnCar();
    this.runT = 0;
  }

  stop() {
    if (!this.active && !this.target) return;
    this.active = false; this.setHud('');
    if (this.target && this.spawned && !this.target.destroyed && this.game.player.vehicle !== this.target) {
      try { this.game.removeVehicle(this.target); } catch { /* gone */ }
    }
    this.target = null; this.spawned = false; this.repairing = false;
    this.ring.set(SX, 0.06, SZ, 2.5); this.ring.setVisible(true);
    this.tools.visible = false;
    if (this.rider) this.rider.object.visible = false;
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private repairTick() {
    const v = this.game.player.vehicle;
    if (!this.active || !this.target || v !== this.target || v.destroyed) { this.repairing = false; return; }
    const sp = Math.abs(v.speed);
    const nearDepot = (v.position.x - ROAD_X) ** 2 + (v.position.z - SZ) ** 2 < DEPOT_R * DEPOT_R;
    this.repairing = sp >= 1 && sp <= MAX_SPEED && Math.abs(v.input.steer) < 0.35 && !v.input.handbrake && v.slip < 0.4 && nearDepot;
    if (this.repairing) {
      v.health = Math.min(100, v.health + REPAIR_PER_S);
      this.ring.set(v.position.x, 0.06, v.position.z, 2.5);
      this.placeTools(v.position.x - 1.6, v.position.z);
      if (v.health >= 100) this.completeCar();
    }
  }

  update(dt: number) {
    if (this.disposed) return;
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    if ((cam.x - CX) ** 2 + (cam.z - CZ) ** 2 > NEAR * NEAR) { if (this.group.visible) this.group.visible = false; return; }
    this.group.visible = true;
    const p = this.game.player.position;
    const inHours = this.inHours();
    if (!this.game.dead && (p.x - SX) ** 2 + (p.z - SZ) ** 2 < 64) {
      (this.game as any).interact?.offer({
        id: 'backseat-mechanic', x: SX, y: 1, z: SZ, r: 8, priority: 4, vehicleOk: true,
        label: this.active ? `Backseat Mechanic - car ${this.repaired + 1}/${NEED}, ${this.target ? Math.round(this.target.health) : 0}%` : inHours ? `Hire backseat mechanic - 3 cars, ${PAY.gig} dollars` : 'Backseat Mechanic opens 10:00-22:00',
        act: () => {
          if (this.active) { this.stop(); this.game.hud.toast('MECHANIC SENT HOME', `${this.repaired} cars fixed - gig needs ${NEED}`); }
          else if (inHours) this.start();
          else this.game.hud.toast('CLOSED', 'Backseat Mechanic runs 10:00-22:00');
        },
      });
    }
    if (!this.active) {
      if (this.lastHud) this.setHud('');
      return;
    }
    this.runT += d;
    if (this.knockCool > 0) this.knockCool -= d;
    if (this.crashCool > 0) this.crashCool -= d;
    const v = this.game.player.vehicle;
    const sp = v ? Math.abs(v.speed) : 0;
    if (v && v === this.target && !v.destroyed) {
      if (this.prevSpeed > 6 && this.prevSpeed - sp > 4) this.knock('Hard brake');
      else if (v.input.handbrake && sp > 4) this.knock('Handbrake');
      else if (Math.abs(v.input.steer) > 0.7 && sp > 5) this.knock('Sharp steer');
    }
    this.prevSpeed = sp;
    // Mechanic rides beside the work car while it is live.
    if (this.rider && this.target && !this.target.destroyed) {
      this.rider.object.visible = true;
      const t = this.target;
      this.rider.object.position.set(t.position.x - Math.cos(t.yaw) * 1.6, 0, t.position.z + Math.sin(t.yaw) * 1.6 - 1.2);
      this.rider.object.rotation.y = t.yaw;
      this.rider.update(d);
    }
    // 1 Hz repair check + blip + HUD.
    this.acc += d;
    if (this.acc < 1) return;
    this.acc = 0;
    this.blip.x = this.target?.position.x ?? CAR_X; this.blip.z = this.target?.position.z ?? CAR_Z;
    this.game.frameBlips.push(this.blip);
    this.repairTick();
    if (!this.active) return; // completeCar may have ended the run
    const hp = this.target ? Math.round(this.target.health) : 0;
    const hint = this.game.player.vehicle !== this.target ? 'GET IN THE WORK CAR' : !this.target ? 'WAITING FOR A CAR' : this.repairing ? 'REPAIRING - KEEP IT SLOW AND STRAIGHT' : Math.abs(sp) > MAX_SPEED ? 'TOO FAST - CRAWL UNDER 8 M/S' : sp < 1 ? 'ROLL SLOWLY - DO NOT STOP' : 'STRAIGHT ONLY - NEAR THE DEPOT';
    this.setHud(`BACKSEAT ${this.repaired}/${NEED} - ${hp}% - ${hint} - ${Math.ceil(this.runT)}s`);
  }

  busy() { return this.active; }

  debug() {
    return {
      active: this.active, visible: this.group.visible, repaired: this.repaired, need: NEED,
      health: this.target ? Math.round(this.target.health) : -1, runT: Math.round(this.runT), repairing: this.repairing,
      hasCar: !!this.target, hours: this.inHours(),
    };
  }

  dispose() {
    this.disposed = true;
    this.stop();
    this.tools.dispose();
    this.ring.remove();
    this.hud?.remove();
    this.game.gfx.scene.remove(this.group);
    delete (this.game as any).backseatMechanic;
  }
}

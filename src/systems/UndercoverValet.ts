/**
 * S642 - Undercover Valet: park it, pocket it.
 * Outdoor valet stand at (-52, -18) (the RoomValet garage is indoors; this is
 * its kerbside sister shift). Start a 4-minute shift: 6 guests arrive, one at
 * a time, each with a car to move to a blipped bay. Hold to claim (1 s), then
 * drive it to the bay in 45 s. Each delivery pays PAY.petty; all six pay
 * PAY.job on top. One car is hot (red roof): double pay, but a cop on patrol
 * who sees you take it adds 50 heat (half a star).
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';
import { PAY } from './Bank';

const X = -52, Z = -18;
const NEAR = 260;
const SHIFT_S = 240, DRIVE_S = 45, N_CARS = 6, SEE_R = 20;
const KINDS = ['sedan', 'sports', 'suv', 'muscle', 'hatchback-sports', 'van'];
const COLORS = [0x2a6fd8, 0xd8d8d8, 0x2e8b57, 0x16181b, 0xd97a12, 0x7d2fc2];
const DROP = { x: -38, z: -4 };
const BAYS = [
  { x: -70, z: -32 }, { x: -61, z: -39 }, { x: -58, z: -45 },
  { x: -24, z: -36 }, { x: -37, z: -28 }, { x: -29, z: -21 },
];

interface Job { car: Vehicle; ped: CharacterModel | null; bay: number; hot: boolean; driveLeft: number; claimed: boolean; }

export class UndercoverValet implements System {
  static anchor = { x: X, z: Z, r: 60 };
  private group = new THREE.Group();
  private runGroup = new THREE.Group();
  private bayRings: InstHandle[] = [];
  private dropRing!: InstHandle;
  private hotDisc!: InstHandle;
  private standRing!: InstHandle;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: X, z: Z, color: '#ffd23f', size: 9 };
  private shiftLeft = 0;
  private delivered = 0;
  private hotIdx = 3;
  private job: Job | null = null;
  private parked: Vehicle[] = [];
  private cop: CharacterModel | null = null;
  private copX = -63;
  private copDir = 1;
  private leaving: { ped: CharacterModel; x: number; z: number; dx: number; dz: number; t: number } | null = null;
  private disposed = false;

  constructor(private game: Game) {
    (game as any).undercoverValet = this;
    this.group.name = 'undercover-valet';
    this.runGroup.name = 'undercover-valet-run'; this.runGroup.visible = false;
    this.group.add(this.runGroup);
    game.gfx.scene.add(this.group);
    this.build();
    this.standRing = inst.add('ring', { x: X, y: 0.06, z: Z, scale: 2.5, color: 0x4aa8ff, owner: this.group });
    for (let i = 0; i < N_CARS; i++) {
      this.bayRings.push(inst.add('ring', { x: BAYS[i].x, y: 0.06, z: BAYS[i].z, scale: 3, color: 0xffd23f, owner: this.group, visible: false }));
    }
    this.dropRing = inst.add('ring', { x: DROP.x, y: 0.06, z: DROP.z, scale: 3, color: 0x4dd8ff, owner: this.group, visible: false });
    this.hotDisc = inst.add('disc', { x: DROP.x, y: 0.07, z: DROP.z, scale: 2.4, color: 0xff2233, owner: this.group, visible: false });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed && this.shiftLeft > 0) this.endShift(false); });
  }

  private build() {
    // Canopy + posts (navy), desk (navy), gold trim - merged meshes, shared mats.
    const mk = (mat: THREE.Material, fn: (add: (w: number, h: number, d: number, x: number, y: number, z: number, ry?: number) => void) => void) => {
      const geos: THREE.BufferGeometry[] = [];
      const add = (w: number, h: number, d: number, x: number, y: number, z: number, ry = 0) => {
        const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
        if (ry) g.rotateY(ry);
        g.translate(x, y, z);
        geos.push(g);
      };
      fn(add);
      const geo = mergeGeometries(geos, false);
      geos.forEach((g) => g.dispose());
      if (!geo) return;
      const mesh = new THREE.Mesh(geo, mat);
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.runGroup.add(mesh);
    };
    mk(mats.std({ color: 0x1d4f8a, roughness: 0.7 }), (add) => {
      add(5, 0.3, 3, X, 3.1, Z); // canopy 5 x 3, navy
      for (const sx of [-2.25, 2.25]) for (const sz of [-1.25, 1.25]) add(0.22, 3.1, 0.22, X + sx, 1.55, Z + sz);
      add(2.4, 1.0, 0.85, X, 0.5, Z + 1.1); // desk
      add(1.0, 0.45, 0.45, X - 1.6, 0.85, Z - 0.9); // kiosk box
    });
    mk(mats.std({ color: 0xd8a838, roughness: 0.45, metalness: 0.4 }), (add) => {
      add(5.2, 0.12, 3.2, X, 3.28, Z); // canopy trim
      add(2.7, 0.08, 1.0, X, 1.04, Z + 1.1); // desk top
      add(0.45, 0.45, 0.45, X - 1.6, 1.28, Z - 0.9);
    });
    props.add(this.group, 'sign', { x: X, z: Z, rotY: 2.7, text: 'VALET', color: 0x4aa8ff });
  }

  private makePed(female: boolean, kind: 'business' | 'police', x: number, z: number, yaw: number): CharacterModel {
    const m = new CharacterModel(female ? MODELS.woman : MODELS.man);
    m.applyLook(randomLook(kind, female, () => 0.15 + Math.random() * 0.7));
    m.object.position.set(x, 0, z);
    m.object.rotation.y = yaw;
    m.whenReady.then(() => m.play(kind === 'police' ? 'idle' : 'idle', 0)).catch(() => {});
    this.group.add(m.object);
    return m;
  }

  private startShift() {
    if (this.shiftLeft > 0) return;
    this.shiftLeft = SHIFT_S; this.delivered = 0;
    this.runGroup.visible = true; this.standRing.setVisible(false);
    this.hotIdx = Math.floor(Math.random() * N_CARS);
    this.cop = this.makePed(false, 'police', this.copX, Z + 12, Math.PI / 2);
    this.game.bus.emit('mission', { kind: 'start', id: 'undercover-valet', text: `Valet shift: ${N_CARS} cars, ${SHIFT_S / 60} minutes` });
    this.game.bus.emit('toast', { big: 'VALET SHIFT', small: `6 guest cars, ${SHIFT_S} seconds. One is hot - red roof, double pay.` });
    this.spawnJob();
  }

  private spawnJob() {
    const jobNo = this.jobsDone;
    const bay = jobNo % N_CARS;
    const hot = jobNo === this.hotIdx;
    const kind = KINDS[jobNo % KINDS.length] in VEHICLE_SPECS ? KINDS[jobNo % KINDS.length] : 'sedan';
    const car = this.game.spawnVehicle(kind, new THREE.Vector3(DROP.x, 0.9, DROP.z), -Math.PI / 2, hot ? 0xd8121f : COLORS[jobNo % COLORS.length]);
    car.input.handbrake = true;
    const ped = this.makePed(jobNo % 2 === 1, 'business', DROP.x + 2.4, DROP.z + 1, -Math.PI / 2);
    this.job = { car, ped, bay, hot, driveLeft: DRIVE_S, claimed: false };
    this.jobsDone++;
    this.dropRing.setVisible(true);
    this.hotDisc.setVisible(hot);
    this.hotDisc.set(DROP.x, 0.07, DROP.z, 2.4);
    this.game.bus.emit('toast', { big: hot ? 'HOT GUEST ARRIVED' : `GUEST ${jobNo + 1}/${N_CARS}`, small: hot ? 'Red roof! Double pay - but a cop is patrolling nearby.' : 'Claim the car, then drive it to its bay.' });
  }

  private jobsDone = 0;

  private copSeesCar(car: Vehicle): boolean {
    if (this.cop && Math.hypot(this.cop.object.position.x - car.position.x, this.cop.object.position.z - car.position.z) < SEE_R) return true;
    const peds = (this.game as any).pedestrians?.peds as { kind?: string; position?: THREE.Vector3 }[] | undefined;
    if (peds) for (const p of peds) {
      if (p.kind === 'police' && p.position && Math.hypot(p.position.x - car.position.x, p.position.z - car.position.z) < SEE_R) return true;
    }
    return false;
  }

  private claim() {
    const job = this.job;
    if (!job || job.claimed) return;
    if (job.hot && this.copSeesCar(job.car)) {
      try { this.game.wanted.addHeat(50); } catch { /* wanted optional */ }
      this.game.bus.emit('toast', { big: 'THE COP SAW YOU', small: 'Half a star of heat for the hot car.' });
    } else if (job.hot) {
      this.game.bus.emit('toast', { big: 'HOT CAR - CLEAN', small: 'Nobody saw. Double pay is yours.' });
    }
    if (job.ped) {
      const dx = job.ped.object.position.x - job.car.position.x, dz = job.ped.object.position.z - job.car.position.z;
      const len = Math.max(0.001, Math.hypot(dx, dz));
      this.leaving = { ped: job.ped, x: job.ped.object.position.x, z: job.ped.object.position.z, dx: dx / len, dz: dz / len, t: 0 };
      job.ped = null;
    }
    job.claimed = true;
    this.dropRing.setVisible(false);
    this.hotDisc.setVisible(false);
    this.game.bus.emit('mission', { kind: 'objective', id: 'undercover-valet', text: `Drive to bay ${job.bay + 1} in ${DRIVE_S} seconds` });
  }

  private deliver() {
    const job = this.job; if (!job) return;
    const pay = job.hot ? PAY.petty * 2 : PAY.petty;
    this.game.bus.emit('cash', { amount: pay, reason: job.hot ? 'hot valet delivery' : 'valet delivery' });
    this.game.bus.emit('toast', { big: job.hot ? 'HOT CAR PARKED' : 'CAR PARKED', small: `+${pay} dollars - bay ${job.bay + 1}` });
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: job.car.position.clone() });
    this.parked.push(job.car);
    this.job = null;
    this.delivered++;
    if (this.delivered >= N_CARS) this.endShift(true);
    else this.spawnJob();
  }

  private failJob() {
    const job = this.job; if (!job) return;
    this.game.bus.emit('toast', { big: 'TOO SLOW', small: `Bay ${job.bay + 1} missed - the guest left.` });
    if (job.ped) { this.group.remove(job.ped.object); job.ped = null; }
    if (!job.car.destroyed && this.game.player.vehicle !== job.car) this.game.removeVehicle(job.car);
    this.job = null;
    this.jobsDone = this.delivered; // next spawn uses the next bay slot
    if (this.delivered >= N_CARS) this.endShift(true); else this.spawnJob();
  }

  private endShift(ok: boolean) {
    if (this.shiftLeft <= 0) return;
    this.shiftLeft = 0;
    this.game.bus.emit('mission', { kind: ok ? 'pass' : 'fail', id: 'undercover-valet' });
    if (this.job) {
      if (this.job.ped) this.group.remove(this.job.ped.object);
      if (!this.job.car.destroyed && this.game.player.vehicle !== this.job.car) this.game.removeVehicle(this.job.car);
      this.job = null;
    }
    for (const v of this.parked) if (!v.destroyed && this.game.player.vehicle !== v) this.game.removeVehicle(v);
    this.parked.length = 0;
    if (this.cop) { this.group.remove(this.cop.object); this.cop = null; }
    if (this.leaving) { this.group.remove(this.leaving.ped.object); this.leaving = null; }
    this.dropRing.setVisible(false); this.hotDisc.setVisible(false);
    this.bayRings.forEach((r) => r.setVisible(false));
    this.runGroup.visible = false; this.standRing.setVisible(true);
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'valet shift bonus' });
      this.game.bus.emit('toast', { big: 'SHIFT COMPLETE', small: `All ${N_CARS} cars parked - bonus ${PAY.job} dollars` });
    } else {
      this.game.bus.emit('toast', { big: 'SHIFT OVER', small: `${this.delivered}/${N_CARS} cars parked - no bonus` });
    }
    this.delivered = 0; this.jobsDone = 0;
    this.setHud('');
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  busy(): boolean { return this.shiftLeft > 0; }

  debug() {
    return {
      active: this.shiftLeft > 0, visible: this.group.visible,
      delivered: this.delivered, stage: this.shiftLeft > 0 ? (this.job && this.job.claimed ? 'drive' : 'claim') : 'idle',
      left: Math.ceil(this.shiftLeft), hot: this.job?.hot ?? false, bays: N_CARS,
    };
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const far = Math.hypot(cam.x - X, cam.z - Z) > NEAR;
    this.group.visible = !far;
    if (far && this.shiftLeft <= 0) return;
    const p = this.game.player.position;
    const nearStand = Math.hypot(p.x - X, p.z - Z) < 5.5;

    if (this.shiftLeft <= 0) {
      if (!this.game.dead && !this.game.player.vehicle && nearStand) {
        (this.game as any).interact?.offer({
          id: 'undercover-valet-start', x: X, y: 1, z: Z, r: 5.5, priority: 4,
          label: `Start valet shift - ${N_CARS} cars, ${SHIFT_S / 60} min, ${PAY.job} bonus`,
          act: () => this.startShift(),
        });
      }
      this.setHud('');
      return;
    }

    this.shiftLeft -= dt;
    if (this.shiftLeft <= 0) { this.endShift(false); return; }

    // Cop patrol (cheap, only animated up close).
    if (this.cop) {
      const near = Math.hypot(cam.x - this.cop.object.position.x, cam.z - this.cop.object.position.z) < 120;
      if (near) {
        this.copX += this.copDir * 1.5 * dt;
        if (this.copX > -34) this.copDir = -1; else if (this.copX < -70) this.copDir = 1;
        this.cop.object.position.x = this.copX;
        this.cop.object.rotation.y = this.copDir > 0 ? Math.PI / 2 : -Math.PI / 2;
        this.cop.update(dt);
      }
    }
    // Guest leaving after handing over the car.
    if (this.leaving) {
      const l = this.leaving;
      l.t += dt;
      l.x += l.dx * 2.2 * dt; l.z += l.dz * 2.2 * dt;
      l.ped.object.position.set(l.x, 0, l.z);
      if (Math.hypot(cam.x - l.x, cam.z - l.z) < 120) l.ped.update(dt);
      if (l.t > 4) { this.group.remove(l.ped.object); this.leaving = null; }
    }

    const job = this.job;
    if (!job) return;
    const inClaim = !job.claimed;
    // Bay rings: all dim, target bright.
    for (let i = 0; i < N_CARS; i++) {
      this.bayRings[i].setVisible(true);
      this.bayRings[i].setColor(i === job.bay ? 0xffd23f : 0x6a7a8a);
      if (i === job.bay) this.bayRings[i].set(BAYS[i].x, 0.06, BAYS[i].z, 3 + Math.sin(this.game.time * 4) * 0.3);
    }
    // Blip: car while claiming, bay while driving.
    const target = inClaim ? job.car.position : BAYS[job.bay];
    this.blip.x = target.x; this.blip.z = target.z;
    this.blip.color = job.hot ? '#ff2233' : '#ffd23f';
    if (Math.hypot(cam.x - target.x, cam.z - target.z) < NEAR) this.game.frameBlips.push(this.blip);

    if (inClaim) {
      if (job.ped && Math.hypot(cam.x - job.ped.object.position.x, cam.z - job.ped.object.position.z) < 120) job.ped.update(dt);
      if (!this.game.dead && !this.game.player.vehicle) {
        (this.game as any).interact?.offer({
          id: 'undercover-valet-claim', x: job.car.position.x, y: 1, z: job.car.position.z, r: 4.5, priority: 5, hold: 1,
          label: job.hot ? 'Claim HOT red-roof car - double pay, cop patrolling' : `Claim guest car ${this.jobsDone}/${N_CARS}`,
          act: () => this.claim(),
        });
      }
      this.setHud(`GUEST ${this.jobsDone}/${N_CARS} - claim the car - shift ${Math.ceil(this.shiftLeft)}s`);
    } else {
      job.driveLeft -= dt;
      if (job.driveLeft <= 0) { this.failJob(); return; }
      const d = Math.hypot(p.x - BAYS[job.bay].x, p.z - BAYS[job.bay].z);
      if (this.game.player.vehicle === job.car && d < 3.5 && Math.abs(job.car.speed) < 3) { this.deliver(); return; }
      this.setHud(`DRIVE TO BAY ${job.bay + 1} - ${Math.ceil(job.driveLeft)}s - ${Math.round(d)}m - stop slow in the bay - shift ${Math.ceil(this.shiftLeft)}s`);
    }
  }

  dispose() {
    this.disposed = true;
    if (this.shiftLeft > 0) this.shiftLeft = 0;
    if (this.job?.ped) this.group.remove(this.job.ped.object);
    if (this.job && !this.job.car.destroyed && this.game.player.vehicle !== this.job.car) this.game.removeVehicle(this.job.car);
    this.job = null;
    for (const v of this.parked) if (!v.destroyed && this.game.player.vehicle !== v) this.game.removeVehicle(v);
    this.parked.length = 0;
    if (this.cop) { this.group.remove(this.cop.object); this.cop = null; }
    if (this.leaving) { this.group.remove(this.leaving.ped.object); this.leaving = null; }
    this.bayRings.forEach((r) => r.remove());
    this.dropRing.remove(); this.hotDisc.remove(); this.standRing.remove();
    this.hud?.remove();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    delete (this.game as any).undercoverValet;
  }
}

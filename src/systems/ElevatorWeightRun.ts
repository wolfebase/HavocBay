/**
 * S1975 - Elevator Weight Run: ride the balance, not the button.
 * Hours 08:00-22:00 at the sidewalk prop (421,-205), 11 m off the x=410 road.
 * The fun is a cab that moves only when its load balances: exactly one
 * passenger (65 kg) plus you (80 kg) = 145 kg is the sweet spot. Board too
 * late and a second passenger boards instead - the cab sinks, then they
 * storm off for a 10 s penalty; board too late and they are left behind.
 * Ride all 4 floors balanced in 4 minutes to bank PAY.gig.
 * Perf: 1 cab mesh, 1 shaft mesh, at most 6 peds, 1 floor ring batch,
 * 1 blip, weight penalties checked at 1 Hz only near the cab, camera
 * > 300 m returns early. Show spot: 410,2,-205,11,421,2,-205.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = 410, CZ = -205, PX = 421; // cab + prop on the sidewalk, 11 m off the road centre
const NEAR = 300, OPEN_H = 8, CLOSE_H = 22, DURATION = 240, PENALTY = 10;
const FH = 3.2, FLOORS = 4; // floor height, top floor number (floors 0..4)
const PLAYER_KG = 80, PED_KG = 65, BAL_LO = 130, BAL_HI = 170;
const _c = new THREE.Color();
const _m = new THREE.Matrix4();

function paint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const geo = g.toNonIndexed();
  const n = geo.attributes.position.count;
  const col = new Float32Array(n * 3);
  _c.set(hex);
  for (let i = 0; i < n; i++) { col[i * 3] = _c.r; col[i * 3 + 1] = _c.g; col[i * 3 + 2] = _c.b; }
  geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
  return geo;
}
function box(parts: THREE.BufferGeometry[], w: number, h: number, d: number, x: number, y: number, z: number, hex: number) {
  const g = new THREE.BoxGeometry(w, h, d);
  g.translate(x, y, z);
  parts.push(paint(g, hex));
}
function rbox(parts: THREE.BufferGeometry[], w: number, h: number, d: number, x: number, y: number, z: number, hex: number, rz: number) {
  const g = new THREE.BoxGeometry(w, h, d);
  g.rotateZ(rz); g.translate(x, y, z);
  parts.push(paint(g, hex));
}
function merged(parts: THREE.BufferGeometry[]): THREE.Mesh | null {
  const geo = mergeGeometries(parts, false);
  parts.forEach((g) => g.dispose());
  if (!geo) return null;
  const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.7, metalness: 0.25 }));
  mesh.castShadow = false; mesh.receiveShadow = true;
  return mesh;
}

interface Ped {
  model: CharacterModel;
  from: number; dest: number;
  state: 'wait' | 'boarding' | 'aboard' | 'alighting' | 'done';
  x: number; z: number; y: number; tx: number; tz: number; ty: number; t: number;
  extra: boolean;
}

export class ElevatorWeightRun implements System {
  static anchor = { x: CX, z: CZ, r: 140 };
  private group = new THREE.Group();
  private cab!: THREE.Mesh;
  private cabLamp: THREE.Mesh | null = null;
  private floorRings!: InstBatch;
  private blip: Blip = { x: PX, z: CZ, color: '#ffd23f', size: 10 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private aboard = false;
  private cabY = 0; // logical floor height of the cab
  private sag = 0; // visual sink/rise from imbalance
  private curFloor = 0;
  private target = 1;
  private doneFloors = 0;
  private timeLeft = 0;
  private peds: Ped[] = [];
  private boardTimer = 0;
  private weightAcc = 0;
  private overSince = -1; private underSince = -1; private overPaid = false; private underPaid = false;
  private lastLoad = 0;
  private runs = 0; private best = 0;

  constructor(private game: Game) {
    (game as any).elevatorWeightRun = this;
    this.group.name = 'elevator-weight-run';
    this.build();
    this.game.gfx.scene.add(this.group);
    this.floorRings = inst.batch('ring', FLOORS + 1, { owner: this.group });
    for (let f = 0; f <= FLOORS; f++) { _m.makeTranslation(PX, f * FH + 0.06, CZ); this.floorRings.setMatrixAt(f, _m); this.floorRings.setColorAt(f, _c.set(f === 0 ? 0xffd23f : 0x3a7bd8)); }
    this.cab.position.set(PX, 0, CZ);
    this.cab.userData.hero = true;
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed) this.stop(false); });
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'lift', name: 'LIFT RUN', glyph: 'L', bg: '#7c3aed',
        rows: () => [
          { t: 'Elevator Weight Run', s: this.active ? `${this.doneFloors}/${FLOORS} floors - ${Math.ceil(Math.max(0, this.timeLeft))}s left` : `${OPEN_H}:00-${CLOSE_H}:00 - balance the cab, +${PAY.gig} dollars`, c: '#ffd23f' },
          { t: 'Start a run', s: this.active ? 'Ride live' : `4 floors balanced - +${PAY.gig} dollars`, act: () => { if (!this.active && this.open()) this.start(); } },
        ],
      });
    } catch { /* phone optional */ }
  }

  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= OPEN_H && h < CLOSE_H; }
  busy(): boolean { return this.active; }

  private build() {
    props.add(this.group, 'lamp', { x: PX, z: CZ + 6 });
    // Shaft ironwork in dark green: slim riveted posts, crossed braces, arches, floor slabs.
    const parts: THREE.BufferGeometry[] = [];
    const topY = (FLOORS + 1) * FH + 1.2;
    for (const sx of [-1.5, 1.5]) for (const sz of [-1.5, 1.5]) {
      box(parts, 0.18, topY, 0.18, PX + sx, topY / 2, CZ + sz, 0x3f5a47);
      for (let f = 0; f <= FLOORS; f++) box(parts, 0.26, 0.1, 0.26, PX + sx, f * FH + 0.6, CZ + sz, 0xb8924e);
    }
    for (let f = 0; f <= FLOORS; f++) {
      box(parts, 3.4, 0.24, 3.4, PX, f * FH - 0.12, CZ, 0x6b7076);
      box(parts, 3.4, 0.12, 0.12, PX, f * FH + 1.5, CZ - 1.65, 0x4a4f55);
      box(parts, 3.2, 0.12, 0.12, PX, f * FH + 2.8, CZ + 1.65, 0x3f5a47);
      if (f < FLOORS) {
        rbox(parts, 0.14, 3.9, 0.14, PX - 0.75, f * FH + 1.6, CZ + 1.65, 0x3f5a47, 0.72);
        rbox(parts, 0.14, 3.9, 0.14, PX + 0.75, f * FH + 1.6, CZ + 1.65, 0x3f5a47, -0.72);
      }
    }
    box(parts, 3.6, 0.3, 3.6, PX, (FLOORS + 1) * FH + 0.15, CZ, 0x3f5a47);
    // Round floor dial over the ground-floor door (front face +z).
    const dial = new THREE.CylinderGeometry(0.38, 0.38, 0.1, 20); dial.rotateX(Math.PI / 2); dial.translate(PX, 2.95, CZ + 1.72); parts.push(paint(dial, 0xb8924e));
    const face = new THREE.CylinderGeometry(0.3, 0.3, 0.12, 20); face.rotateX(Math.PI / 2); face.translate(PX, 2.95, CZ + 1.73); parts.push(paint(face, 0xefe4cc));
    const shaft = merged(parts);
    if (shaft) { shaft.matrixAutoUpdate = false; shaft.updateMatrix(); this.group.add(shaft); }
    // Cab: walnut shell, brass trim, warm lamp strip.
    const cp: THREE.BufferGeometry[] = [];
    box(cp, 2.6, 2.5, 2.6, 0, 1.35, 0, 0x6b4a33);
    box(cp, 2.7, 0.14, 2.7, 0, 2.68, 0, 0xb8924e);
    box(cp, 2.7, 0.14, 2.7, 0, 0.12, 0, 0x4a3524);
    box(cp, 2.2, 1.7, 0.08, 0, 1.35, 1.32, 0xffe9c0);
    box(cp, 1.1, 2.0, 0.1, -0.58, 1.15, 1.36, 0x8a6a42);
    box(cp, 1.1, 2.0, 0.1, 0.58, 1.15, 1.36, 0x8a6a42);
    box(cp, 2.2, 0.18, 0.1, 0, 2.28, 1.36, 0xb8924e);
    box(cp, 2.3, 1.7, 0.06, 0, 1.35, -1.32, 0xffe9c0);
    for (const dx of [-1.32, 1.32]) for (const dz of [-1.32, 1.32]) box(cp, 0.14, 2.6, 0.14, dx, 1.35, dz, 0xb8924e);
    this.cab = merged(cp) ?? new THREE.Mesh(new THREE.BoxGeometry(2.6, 2.5, 2.6), mats.std({ color: 0x6b4a33, roughness: 0.5 }));
    this.cabLamp = new THREE.Mesh(new THREE.SphereGeometry(0.13, 10, 8), mats.basic({ color: 0xffd98a }));
    this.cabLamp.position.set(0, 2.2, 1.45); this.cabLamp.castShadow = false;
    this.cab.add(this.cabLamp);
    this.group.add(this.cab);
  }

  private spawnPeds() {
    for (const p of this.peds) this.group.remove(p.model.object);
    this.peds.length = 0;
    const defs: [number, number, boolean][] = [[0, 1, false], [1, 2, false], [1, 2, true], [2, 3, false], [3, 4, false], [3, 4, true]];
    for (let i = 0; i < defs.length; i++) {
      const [from, dest, extra] = defs[i];
      const female = i % 2 === 1;
      const m = new CharacterModel(MODELS[female ? 'woman' : 'man']);
      m.applyLook(randomLook('worker', female, () => 0.13 + i * 0.11));
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      const x = PX - 1.6 + (i % 3) * 1.2, z = CZ - 1.2 + (i % 2) * 1.4;
      m.object.position.set(x, from * FH, z);
      this.group.add(m.object);
      this.peds.push({ model: m, from, dest, state: 'wait', x, z, y: from * FH, tx: x, tz: z, ty: from * FH, t: 0, extra });
    }
  }

  private load(): number {
    let kg = this.aboard ? PLAYER_KG : 0;
    for (const p of this.peds) if (p.state === 'aboard' || p.state === 'boarding') kg += PED_KG;
    return kg;
  }
  private balanced(kg: number): boolean { return kg >= BAL_LO && kg <= BAL_HI; }

  start() {
    if (this.active || this.disposed) return;
    if (!this.open()) { this.game.hud.toast('LIFT RUN CLOSED', `Runs ${OPEN_H}:00-${CLOSE_H}:00`); return; }
    this.active = true; this.aboard = false; this.cabY = 0; this.sag = 0;
    this.curFloor = 0; this.target = 1; this.doneFloors = 0; this.timeLeft = DURATION;
    this.boardTimer = 0; this.weightAcc = 0; this.overSince = -1; this.underSince = -1; this.overPaid = false; this.underPaid = false;
    this.spawnPeds();
    this.game.bus.emit('mission', { kind: 'start', id: 'elevator-weight-run', text: 'Ride 4 floors, keep the cab balanced' });
    this.game.hud.toast('LIFT RUN', 'Board the cab - one passenger plus you balances it');
  }

  private stop(paid: boolean) {
    if (!this.active) return;
    this.active = false; this.aboard = false;
    this.setHud('');
    if (!paid) {
      this.game.bus.emit('mission', { kind: 'fail', id: 'elevator-weight-run', text: 'Lift run failed' });
      this.game.hud.toast('LIFT RUN FAILED', 'The cab never carried you 4 floors');
    }
  }

  private penalty(big: string) {
    this.timeLeft = Math.max(0, this.timeLeft - PENALTY);
    this.game.hud.toast(big, `-${PENALTY} seconds`);
  }

  private finish() {
    this.runs++; this.best = Math.max(this.best, this.doneFloors);
    this.game.bus.emit('cash', { amount: PAY.gig, reason: 'elevator weight run' });
    this.game.bus.emit('mission', { kind: 'pass', id: 'elevator-weight-run', text: `4 balanced floors - +${PAY.gig} dollars` });
    this.game.hud.toast('LIFT BANKED', `+${PAY.gig} dollars - four balanced floors`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(PX, 1, CZ) });
    this.stop(true);
  }

  private toggleBoard() {
    if (!this.active) return;
    const p = this.game.player;
    if (this.aboard) {
      this.aboard = false;
      p.position.set(PX, this.cabY + this.sag, CZ + 2.2);
      this.game.hud.toast('STEPPED OFF', `Load ${this.load()} kg - the cab needs you`);
    } else {
      this.aboard = true;
      p.position.set(PX, this.cabY + this.sag, CZ + 0.9);
      p.facing = Math.PI;
      this.game.hud.toast('BOARDED', `Load ${this.load()} kg${this.balanced(this.load()) ? ' - balanced, away we go' : ' - waiting for balance'}`);
    }
  }

  private checkLoad() {
    // 1 Hz, only called near the cab: overload / underload episodes.
    const kg = this.load();
    if (kg > BAL_HI) {
      if (this.overSince < 0) this.overSince = this.game.time;
      if (!this.overPaid && this.game.time - this.overSince >= 1.2) {
        this.overPaid = true; this.penalty('OVERLOADED CAB');
        // Last passenger to board storms off.
        for (let i = this.peds.length - 1; i >= 0; i--) {
          if (this.peds[i].state === 'aboard') { this.peds[i].state = 'alighting'; this.peds[i].t = 0; this.peds[i].tx = PX - 1.6; this.peds[i].tz = CZ - 1.2; this.peds[i].ty = this.cabY; break; }
        }
      }
    } else { this.overSince = -1; this.overPaid = false; }
    if (kg > 0 && kg < BAL_LO && this.aboard === false && this.peds.some((q) => q.state === 'aboard')) {
      if (this.underSince < 0) this.underSince = this.game.time;
      if (!this.underPaid && this.game.time - this.underSince >= 2.2) {
        this.underPaid = true;
        for (let i = this.peds.length - 1; i >= 0; i--) {
          if (this.peds[i].state === 'aboard') { this.peds[i].state = 'alighting'; this.peds[i].t = 0; this.peds[i].tx = PX - 1.6; this.peds[i].tz = CZ - 1.2; this.peds[i].ty = this.cabY; break; }
        }
      }
    } else { this.underSince = -1; this.underPaid = false; }
  }

  private arrive(floor: number) {
    this.curFloor = floor;
    this.boardTimer = 0;
    for (let f = 0; f <= FLOORS; f++) this.floorRings.setColorAt(f, _c.set(f === floor ? 0xffd23f : 0x3a7bd8));
    // Aboard passengers for this floor step out.
    for (const p of this.peds) {
      if (p.state === 'aboard' && p.dest === floor) { p.state = 'alighting'; p.t = 0; p.tx = PX - 1.6 + (p.dest % 2) * 1.2; p.tz = CZ - 1.2; p.ty = floor * FH; }
    }
    if (this.aboard && floor === this.target) {
      this.doneFloors++;
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.4, position: new THREE.Vector3(PX, 1, CZ) });
      if (this.doneFloors >= FLOORS) { this.finish(); return; }
      this.target = floor + 1;
      this.game.hud.toast(`FLOOR ${floor}/${FLOORS}`, `Balanced - next floor ${this.target}`);
    }
  }

  private stepPeds(d: number) {
    for (const p of this.peds) {
      if (p.state === 'boarding' || p.state === 'alighting') {
        p.t += d / 0.45;
        const k = Math.min(1, p.t);
        p.x += (p.tx - p.x) * Math.min(1, d * 8);
        p.z += (p.tz - p.z) * Math.min(1, d * 8);
        p.y += (p.ty - p.y) * Math.min(1, d * 8);
        p.model.object.position.set(p.x, p.y, p.z);
        if (k >= 1) {
          if (p.state === 'boarding') { p.state = 'aboard'; p.model.whenReady.then(() => p.model.play('idle', 0)).catch(() => {}); }
          else { p.state = 'done'; }
        }
      } else if (p.state === 'aboard') {
        p.model.object.position.set(p.x, this.cabY + this.sag, p.z);
      } else {
        p.model.object.position.set(p.x, p.y, p.z);
      }
      if (this.game.gfx.camera.position.distanceToSquared(p.model.object.position) < 120 * 120) p.model.update(d);
    }
  }

  private tryBoarding(d: number) {
    this.boardTimer += d;
    const due = this.boardTimer >= 0.5;
    if (!due) return;
    for (const p of this.peds) {
      if (p.state !== 'wait' || p.from !== this.curFloor) continue;
      // Second passenger at a floor only boards if the load still fits.
      if (this.peds.some((q) => q.state === 'boarding' || q.state === 'aboard') && this.load() + PED_KG > 190) continue;
      if (this.boardTimer < (this.peds.some((q) => q.state === 'boarding' || q.state === 'aboard') ? 1.2 : 0.5)) continue;
      p.state = 'boarding'; p.t = 0; p.tx = PX + 0.7; p.tz = CZ + 0.4; p.ty = this.cabY;
      this.boardTimer = 0;
      break;
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - PX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) return;
    const d = Math.min(dt, 0.05);
    const p = this.game.player;
    const atCab = !this.game.dead && Math.hypot(p.position.x - PX, p.position.z - CZ) < 5;
    const open = this.open();
    if (!this.active) {
      this.cab.position.set(PX, 0.08 + Math.sin(this.game.time * 0.6) * 0.08, CZ); // idle drift
      if (open && !p.vehicle && Math.hypot(p.position.x - PX, p.position.z - CZ) < 8) {
        (this.game as any).interact?.offer({
          id: 'elevator-weight-run-start', x: PX, y: 1, z: CZ, r: 8, priority: 4,
          label: `Elevator Weight Run - 4 floors balanced, finish +${PAY.gig} dollars`,
          act: () => this.start(),
        });
        this.setHud(`LIFT RUN - one passenger plus you balances the cab - +${PAY.gig} dollars`);
      } else this.setHud('');
      this.blip.x = PX; this.blip.z = CZ;
      this.game.frameBlips.push(this.blip);
      return;
    }
    // One offer: board / step off.
    if (atCab && !p.vehicle) {
      (this.game as any).interact?.offer({
        id: 'elevator-weight-run', x: PX, y: this.cabY + 1, z: CZ, r: 5, priority: 4,
        label: this.aboard ? `Step off the lift - load ${this.lastLoad} kg` : `Board the lift - load ${this.lastLoad} kg`,
        act: () => this.toggleBoard(),
      });
    }
    this.blip.x = PX; this.blip.z = CZ;
    this.game.frameBlips.push(this.blip);
    this.timeLeft -= d;
    if (this.timeLeft <= 0) { this.stop(false); return; }
    // 1 Hz weight check, only near the cab.
    const nearCab = Math.hypot(p.position.x - PX, p.position.z - CZ) < 40;
    if (nearCab) { this.weightAcc += d; if (this.weightAcc >= 1) { this.weightAcc = 0; this.checkLoad(); } }
    this.lastLoad = this.load();
    const kg = this.lastLoad;
    // Sag: underload rises, overload sinks.
    const wantSag = kg > BAL_HI ? -0.6 : kg < BAL_LO && kg > 0 ? 0.7 : 0;
    this.sag += (wantSag - this.sag) * Math.min(1, d * 3);
    // Move only when balanced and the player is riding.
    const moving = this.balanced(kg) && this.aboard && this.curFloor !== this.target;
    if (moving) {
      const goal = this.target * FH;
      const step = 2.4 * d;
      const prev = this.cabY;
      this.cabY += Math.sign(goal - this.cabY) * Math.min(step, Math.abs(goal - this.cabY));
      if (prev !== this.cabY && Math.abs(goal - this.cabY) < 0.02) {
        // Left-behind: a waiting passenger for this floor never boarded.
        let left = 0;
        for (const q of this.peds) if (q.state === 'wait' && q.from === this.curFloor && q.dest === this.target) left++;
        this.arrive(this.target);
        if (left > 0 && this.active) this.penalty('PASSENGER LEFT BEHIND');
      }
    }
    this.cab.position.set(PX, this.cabY + this.sag, CZ);
    this.cab.rotation.z = Math.max(-0.05, Math.min(0.05, (kg - 145) * 0.0012));
    if (this.aboard) p.position.set(PX, this.cabY + this.sag, CZ + 0.9);
    this.tryBoarding(d);
    this.stepPeds(d);
    const stateTxt = kg > BAL_HI ? 'OVERLOADED' : kg < BAL_LO ? (kg === 0 ? 'EMPTY' : 'UNDERLOAD') : 'BALANCED';
    this.setHud(`LIFT ${this.doneFloors}/${FLOORS} - ${kg} kg ${stateTxt} - ${Math.ceil(Math.max(0, this.timeLeft))}s left`);
  }

  debug() {
    return { active: this.active, visible: this.group.visible, floor: this.curFloor, target: this.target, done: this.doneFloors, load: this.lastLoad, balanced: this.balanced(this.lastLoad), aboard: this.aboard, timeLeft: Math.round(Math.max(0, this.timeLeft)), open: this.open(), peds: this.peds.length, best: this.best, runs: this.runs };
  }

  dispose() {
    this.disposed = true;
    this.active = false; this.aboard = false; this.setHud('');
    for (const p of this.peds) this.group.remove(p.model.object);
    this.peds.length = 0;
    this.game.gfx.scene.remove(this.group);
    this.floorRings.dispose();
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.hud?.remove();
    delete (this.game as any).elevatorWeightRun;
  }
}

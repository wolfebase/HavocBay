import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { prop } from '../render/PropInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';
import { keyHint } from '../ui/KeyHint';

const CX = 123, CZ = 328;
const LANE_Z = CZ + 2.2;
const START_X = CX, START_Z = CZ - 14;
const NEAR = 300;
const RUN_TIME = 240;
const JUNCTION_XS = [41, 82, 123, 164, 205];
const CIVILS = ['sedan', 'sports', 'suv', 'taxi', 'van', 'hatchback-sports'];
const HORN_PATH = '/assets/audio/vehicle/car_pack/Car_Horn.ogg';

interface Slot {
  vehicle: Vehicle | null;
  mesh: THREE.Object3D | null;
  x: number; z: number;
  cop: boolean;
  honked: boolean;
  ring: InstHandle | null;
}

export class HonkConductor implements System {
  static anchor = { x: CX, z: CZ, r: 140 };
  private group = new THREE.Group();
  private slots: Slot[] = [];
  private cones: InstBatch | null = null;
  private blip: Blip = { x: CX, z: START_Z, color: '#ffd23f', size: 10 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private myGeos: THREE.BufferGeometry[] = [];
  private disposed = false;
  private running = false;
  private timeLeft = 0;
  private junction = 0;
  private done = 0;
  private chainActive = false;
  private chainCount = 0;
  private chainNext = -1;
  private chainT = 0;
  private chainCopStart = false;
  private chainResolved = false;
  private _v = new THREE.Vector3();

  constructor(private game: Game) {
    (game as any).honkConductor = this;
    this.group.name = 'honk-conductor';
    this.group.userData.noBatch = true;
    this.game.gfx.scene.add(this.group);
    this.build();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.hud.style.display = 'none';
    this.game.hud.region('bc').appendChild(this.hud);
  }

  private build() {
    props.add(this.group, 'gantrywide', { x: CX, z: CZ, rotY: Math.PI / 2, text: 'HONK CONDUCTOR', color: 0xffd23f });
    props.add(this.group, 'neon', { x: START_X, y: 4.2, z: START_Z, text: 'HONK', color: 0xff3d8a });
    props.add(this.group, 'stall', { x: START_X - 13, z: START_Z, rotY: 0.15, text: 'HONK DESK', color: 0xffd23f });
    props.add(this.group, 'lamp', { x: START_X + 12, z: START_Z + 1 });
    props.add(this.group, 'floodlight', { x: CX + 18, z: CZ - 11, rotY: Math.PI });
    this.cones = inst.batch(prop('coneUnit'), 10, { owner: this.group, base: new THREE.Matrix4().makeScale(0.35, 0.85, 0.35) });
    const m = new THREE.Matrix4();
    for (let i = 0; i < 10; i++) {
      const x = START_X - 9 + i * 2;
      m.makeTranslation(x, 0, START_Z - 1.2);
      this.cones.setMatrixAt(i, m);
      this.cones.setColorAt(i, new THREE.Color(i % 2 ? 0xff7722 : 0xffd23f));
    }
    for (let i = 0; i < 6; i++) {
      this.slots.push({ vehicle: null, mesh: null, x: 0, z: LANE_Z, cop: false, honked: false, ring: inst.add('ring', { x: 0, y: 0.06, z: LANE_Z, scale: 3, color: 0x3cdc5a, owner: this.group, visible: false }) });
    }
  }

  private openHours(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= 12 && h < 20;
  }

  private honkSound(x: number, z: number) {
    try { this.game.bus.emit('horn', { position: this._v.set(x, 1, z) }); } catch { /* no horn listener */ }
    try { (this.game as any).audio?.play?.(HORN_PATH, { volume: 0.55, position: this._v.set(x, 1, z) }); } catch { /* audio locked */ }
  }

  private startRun() {
    if (this.running || !this.openHours()) return;
    this.running = true;
    this.timeLeft = RUN_TIME;
    this.junction = 0;
    this.done = 0;
    this.chainActive = false;
    this.game.bus.emit('mission', { kind: 'start', id: 'honk-conductor', text: 'Conduct five honk chains' });
    this.game.hud.toast('HONK CONDUCTOR', 'Go to the blip and honk the civilian end');
    this.spawnQueue();
  }

  private spawnQueue() {
    this.clearQueue();
    const jx = JUNCTION_XS[this.junction];
    const copAt = Math.random() < 0.5 ? 0 : 5;
    for (let i = 0; i < 6; i++) {
      const slot = this.slots[i];
      slot.x = jx - 15 + i * 6;
      slot.z = LANE_Z;
      slot.cop = i === copAt;
      slot.honked = false;
      slot.ring?.setVisible(false);
      const kind = slot.cop ? 'police' : CIVILS[(this.junction * 2 + i) % CIVILS.length];
      const realKind = kind in VEHICLE_SPECS ? kind : 'sedan';
      const spawn = (this.game as any).spawnVehicle as ((k: string, p: THREE.Vector3, yaw: number, c?: number) => Vehicle) | undefined;
      if (typeof spawn === 'function') {
        try {
          const v = spawn.call(this.game, realKind, new THREE.Vector3(slot.x, 0.9, slot.z), Math.PI / 2, slot.cop ? undefined : 0xffd23f);
          v.input.handbrake = true;
          slot.vehicle = v;
          continue;
        } catch { slot.vehicle = null; }
      }
      slot.mesh = this.fallbackCar(slot.cop ? 0x1d3f8a : 0xffd23f);
      slot.mesh.position.set(slot.x, 0, slot.z);
      slot.mesh.rotation.y = Math.PI / 2;
      this.group.add(slot.mesh);
    }
  }

  private fallbackCar(color: number): THREE.Object3D {
    const parts: THREE.BufferGeometry[] = [];
    const body = new THREE.BoxGeometry(1.9, 0.7, 4.4).toNonIndexed();
    body.translate(0, 0.6, 0);
    const cabin = new THREE.BoxGeometry(1.6, 0.55, 2).toNonIndexed();
    cabin.translate(0, 1.15, -0.2);
    parts.push(body, cabin);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return new THREE.Group();
    this.myGeos.push(geo);
    const mesh = new THREE.Mesh(geo, mats.std({ color, roughness: 0.5, metalness: 0.4 }));
    mesh.castShadow = false;
    const g = new THREE.Group();
    g.add(mesh);
    return g;
  }

  private clearQueue() {
    this.chainResolved = false;
    for (const s of this.slots) {
      if (s.vehicle && !s.vehicle.destroyed && this.game.player.vehicle !== s.vehicle) {
        try { this.game.removeVehicle(s.vehicle); } catch { /* already gone */ }
      }
      s.vehicle = null;
      if (s.mesh) { this.group.remove(s.mesh); s.mesh = null; }
      s.honked = false;
      s.ring?.setVisible(false);
    }
    this.chainActive = false;
    this.chainCount = 0;
    this.chainNext = -1;
  }

  private nearestSlot(): Slot | null {
    const p = this.game.player.position;
    let best: Slot | null = null;
    let bd = 81;
    for (const s of this.slots) {
      if (!s.vehicle && !s.mesh) continue;
      const d = (p.x - s.x) ** 2 + (p.z - s.z) ** 2;
      if (d < bd) { bd = d; best = s; }
    }
    return best;
  }

  private beginChain(slot: Slot) {
    if (this.chainActive || slot.honked) return;
    const idx = this.slots.indexOf(slot);
    if (idx < 0) return;
    this.chainActive = true;
    this.chainResolved = false;
    this.chainCount = 0;
    this.chainCopStart = slot.cop;
    this.chainNext = idx;
    this.chainT = 0;
    this.stepChain();
  }

  private stepChain() {
    const idx = this.chainNext;
    if (idx < 0 || idx >= this.slots.length) { this.resolveChain(); return; }
    const slot = this.slots[idx];
    if (slot.honked) { this.chainNext = idx + 1; this.chainT = 0.5; return; }
    slot.honked = true;
    this.chainCount++;
    slot.ring?.set(slot.x, 0.06, slot.z, 3.2);
    slot.ring?.setColor(this.chainCopStart ? 0xff4433 : 0x3cdc5a);
    slot.ring?.setVisible(true);
    this.honkSound(slot.x, slot.z);
    if (this.chainCopStart || this.chainCount >= 5) { this.chainNext = -1; this.resolveChain(); return; }
    if (idx + 1 < this.slots.length && !this.slots[idx + 1].cop) {
      this.chainNext = idx + 1;
      this.chainT = 0.5;
    } else if (idx + 1 < this.slots.length && this.slots[idx + 1].cop) {
      // chain runs into the cop car: it refuses to honk, chain stalls short
      this.chainNext = -1;
      this.resolveChain();
    } else {
      this.chainNext = -1;
      this.resolveChain();
    }
  }

  private resolveChain() {
    if (this.chainResolved) return;
    this.chainResolved = true;
    this.chainActive = false;
    if (this.chainCopStart) {
      this.timeLeft = Math.max(0, this.timeLeft - 10);
      try { this.game.wanted.addHeat(20); } catch { /* wanted missing */ }
      this.game.hud.toast('COP CHAIN!', 'Minus 10 seconds, plus heat');
      this.chainCount = 0;
      this.spawnQueue();
      return;
    }
    if (this.chainCount >= 5) {
      this.done++;
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'honk chain' });
      this.game.bus.emit('mission', { kind: 'checkpoint', id: 'honk-conductor' });
      this.game.hud.toast(`CHAIN x${this.chainCount}`, `+${PAY.job} dollars`);
      this.junction++;
      if (this.junction >= JUNCTION_XS.length) {
        this.finishRun(true);
      } else {
        this.game.hud.toast('NEXT JUNCTION', `Chain ${this.done} of 5 banked`);
        this.spawnQueue();
      }
    } else {
      this.game.hud.toast('CHAIN TOO SHORT', `${this.chainCount} honks - start at the civilian end`);
      this.chainCount = 0;
      this.spawnQueue();
    }
  }

  private finishRun(win: boolean) {
    const wasRunning = this.running;
    this.running = false;
    this.clearQueue();
    if (!wasRunning) return;
    if (win) {
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'honk conductor gig' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'honk-conductor' });
      this.game.hud.toast('HONK CONDUCTOR!', `Gig banked: +${PAY.gig} dollars`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'honk-conductor' });
      this.game.hud.toast('TIME UP', `${this.done} of 5 chains banked`);
    }
    this.setHud('');
  }

  stop() { if (this.running) this.finishRun(false); }

  busy(): boolean { return this.running; }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { this.setHud(''); return; }
    const d = Math.min(dt, 0.05);
    const p = this.game.player.position;
    const nearStart = (p.x - START_X) ** 2 + (p.z - START_Z) ** 2 < 49;

    if (!this.running) {
      this.setHud(nearStart && this.openHours() ? `HONK CONDUCTOR - ${keyHint()} to start` : '');
      if (nearStart && this.openHours() && !this.game.dead) {
        (this.game as any).interact?.offer({
          id: 'honk-conductor-start', x: START_X, y: 1, z: START_Z, r: 7, priority: 3, vehicleOk: true,
          label: `Start HONK CONDUCTOR - ${keyHint()} (${PAY.job} dollars a chain)`,
          act: () => this.startRun(),
        });
      }
      if (this.openHours()) { this.blip.x = START_X; this.blip.z = START_Z; this.game.frameBlips.push(this.blip); }
      return;
    }

    this.timeLeft -= d;
    if (this.timeLeft <= 0) { this.finishRun(false); return; }

    if (this.junction < JUNCTION_XS.length) {
      this.blip.x = JUNCTION_XS[this.junction];
      this.blip.z = LANE_Z;
      this.game.frameBlips.push(this.blip);
    }

    // chain advances one car every 0.5 s
    if (this.chainActive && !this.chainResolved) {
      this.chainT -= d;
      if (this.chainT <= 0) this.stepChain();
    }

    if (!this.chainActive && !this.chainResolved) {
      const target = this.nearestSlot();
      if (target && !target.honked && !this.game.dead) {
        (this.game as any).interact?.offer({
          id: 'honk-conductor-honk', x: target.x, y: 1, z: target.z, r: 9, priority: 4, vehicleOk: true,
          label: `HONK this car - ${keyHint()}`,
          act: () => this.beginChain(target),
        });
      }
    }
    this.setHud(`HONK ${this.done}/5 - ${Math.ceil(this.timeLeft)}s - chain ${this.chainActive ? this.chainCount : 0}`);
  }

  debug() {
    return { active: this.running, visible: this.group.visible, junction: this.junction, done: this.done, chain: this.chainCount, timeLeft: Math.ceil(this.timeLeft) };
  }

  dispose() {
    this.disposed = true;
    this.clearQueue();
    this.cones?.dispose();
    this.cones = null;
    for (const s of this.slots) s.ring?.remove();
    for (const g of this.myGeos) g.dispose();
    this.myGeos.length = 0;
    this.game.gfx.scene.remove(this.group);
    this.hud?.remove();
    this.setHud('');
    delete (this.game as any).honkConductor;
  }
}

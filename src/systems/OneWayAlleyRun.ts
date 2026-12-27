/**
 * S1972 One-Way Alley - wrong way wins, cops count the seconds.
 * The fun is deliberate wrong-way driving: the alley shortcut saves time,
 * but a cop attention meter fills over 3 s of wrong-way travel, so sprint
 * wrong way, flip back to let it drain, and bank the saving before it
 * calls it in. Four shortcuts, each exit within a 4 minute run, pays
 * PAY.big. Meter full: -10 s and +15 heat. Head-on with a cop: -10 s.
 * One interact.offer (vehicleOk) at the sidewalk 11 m off the x=-492 road
 * centre, with a sign and bench on the pavement. The gantry and ONE WAY
 * neon appear only during a run. Hours 12:00-22:00.
 */
import { steerLane } from '../ai/steerTo';
import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { prop } from '../render/PropInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import type { Vehicle } from '../entities/Vehicle';

const CX = -492, CZ = 123;
const SX = -481, SZ = 123;
const NEAR = 300;
const RUN_S = 240;
const GOAL = 4;
const LEN = 32; // metres wrong way per shortcut
const METER_S = 3; // seconds of wrong-way travel that fills the meter

interface Shortcut { entryZ: number; exitZ: number; done: boolean }

const _m = new THREE.Matrix4();

export class OneWayAlleyRun implements System {
  static anchor = { x: CX, z: CZ, r: 140 };
  private group = new THREE.Group();
  private runGroup = new THREE.Group(); // gantry + neon: visible only during a run
  private disposed = false;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: SX, z: SZ, color: '#ff5a2a', size: 10 };
  private meterMat = mats.unique({ color: 0x331111, emissive: 0xff3322, emissiveIntensity: 0.4 });
  private meterMesh!: THREE.Mesh;
  private cones!: InstBatch;
  private homeRing: ReturnType<typeof inst.add> | null = null;
  private myGeos: THREE.BufferGeometry[] = [];

  private running = false;
  private lockout = 0;
  private shortcuts: Shortcut[] = [];
  private idx = 0; // current shortcut
  private phase: 'toEntry' | 'in' | 'done' = 'toEntry';
  private meter = 0; // 0..1 cop attention
  private progress = 0; // metres banked wrong way on current shortcut
  private timeLeft = 0;
  private meterAcc = 0;
  private lastZ = 0;
  private headCd = 0;
  private cops: Vehicle[] = [];
  private spawnedCar: Vehicle | null = null;
  private propCar: THREE.Mesh | null = null;

  constructor(private game: Game) {
    (game as any).oneWayAlleyRun = this;
    this.group.name = 'one-way-alley';
    this.group.userData.noBatch = true;
    this.runGroup.visible = false;
    this.group.add(this.runGroup);
    game.gfx.scene.add(this.group);
    for (let i = 0; i < GOAL; i++) {
      const entryZ = 190 - i * 40;
      this.shortcuts.push({ entryZ, exitZ: entryZ - LEN, done: false });
    }
    this.build();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
  }

  private build() {
    props.add(this.runGroup, 'gantrywide', { x: CX, z: CZ, rotY: 0, text: 'ONE WAY', color: 0xff5a2a });
    props.add(this.runGroup, 'neon', { x: SX, y: 4.2, z: SZ, rotY: -Math.PI / 2, text: 'ONE WAY', color: 0xff5a2a });
    props.add(this.group, 'sign', { x: SX, z: SZ, rotY: -Math.PI / 2, text: 'ONE WAY\nALLEY', color: 0x8a5a3a });
    props.add(this.group, 'bench', { x: SX + 1, z: SZ, rotY: -Math.PI / 2, color: 0x7a4a26 });
    // Rest front: only the ONE WAY sign, the bench and one 3 m ring at -480, 123.
    try { this.homeRing = inst.add('ring', { x: -480, y: 0.06, z: 123, scale: 1.5, color: 0xff5a2a, owner: this.group }); } catch { this.homeRing = null; }
    // Meter bar above the neon: one unique-material mesh, scaled in update.
    const geo = new THREE.BoxGeometry(3.2, 0.35, 0.15);
    this.myGeos.push(geo);
    this.meterMesh = new THREE.Mesh(geo, this.meterMat);
    this.meterMesh.position.set(SX, 5.6, SZ);
    this.meterMesh.visible = false;
    this.group.add(this.meterMesh);
    // One cone batch (R3) marking each entry/exit pair on the road edge (run only).
    this.cones = inst.batch(prop('coneUnit'), 16, { owner: this.group, base: new THREE.Matrix4().makeScale(0.35, 0.7, 0.35) });
    this.cones.visible = false;
    let ci = 0;
    for (const s of this.shortcuts) {
      for (const z of [s.entryZ, s.exitZ]) {
        for (const dx of [-3.4, 3.4]) {
          if (ci >= 16) break;
          _m.makeTranslation(CX + dx, 0, z);
          this.cones.setMatrixAt(ci++, _m);
        }
      }
    }
    // Fallback parked-car prop at the start if spawnVehicle is unavailable.
    const geo2 = new THREE.BoxGeometry(1.9, 0.7, 4.2);
    this.myGeos.push(geo2);
    this.propCar = new THREE.Mesh(geo2, mats.std({ color: 0x2a6fd8, roughness: 0.4, metalness: 0.5 }));
    this.propCar.position.set(SX, 0.55, SZ + 2);
    this.propCar.visible = false;
    this.group.add(this.propCar);
  }

  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= 12 && h < 22; }

  busy(): boolean { return this.running; }

  debug() {
    return { active: this.running, visible: this.group.visible, shortcuts: this.shortcuts.filter((s) => s.done).length, meter: this.meter, timeLeft: Math.max(0, Math.ceil(this.timeLeft)), open: this.open(), cops: this.cops.length };
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private sound() {
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.4 }); } catch { /* optional */ }
  }

  private addHeat(h: number) {
    try { const w = (this.game as any).wanted ?? this.game.wanted; if (w && typeof w.addHeat === 'function') w.addHeat(h); } catch { /* toast-only */ }
  }

  start() {
    if (this.running || this.lockout > 0 || !this.open() || this.disposed || this.game.dead) return;
    if (!this.game.player.vehicle && typeof this.game.spawnVehicle === 'function') {
      try {
        this.spawnedCar = this.game.spawnVehicle('sedan', new THREE.Vector3(SX, 0.9, SZ + 2), Math.PI, 0x2a6fd8);
        this.game.hud.toast('GET IN', 'Take the wrong-way shortcuts');
      } catch { this.propCar!.visible = true; }
    }
    this.shortcuts.forEach((s) => (s.done = false));
    this.idx = 0; this.phase = 'toEntry'; this.meter = 0; this.progress = 0;
    this.timeLeft = RUN_S; this.headCd = 0; this.lastZ = this.game.player.position.z;
    this.running = true; this.cones.visible = true; this.runGroup.visible = true;
    this.spawnCops();
    this.game.bus.emit('mission', { kind: 'start', id: 'one-way-alley', text: 'Four wrong-way shortcuts' });
    this.game.hud.toast('ONE WAY ALLEY', 'Wrong way saves time - watch the cop meter');
    this.sound();
  }

  private spawnCops() {
    this.clearCops();
    if (typeof this.game.spawnVehicle !== 'function') return;
    const spots: Array<[number, number]> = [[-489.6, 60], [-489.6, 110], [-489.6, 160]];
    for (const [x, z] of spots) {
      try {
        const v = this.game.spawnVehicle('police', new THREE.Vector3(x, 0.9, z), 0, 0x1a2a4a);
        v.driver = 'ai'; v.input.handbrake = false; v.input.steer = 0;
        this.cops.push(v);
      } catch { /* cop optional */ }
    }
  }

  private clearCops() {
    for (const c of this.cops) {
      if (c && !c.destroyed && this.game.player.vehicle !== c) { try { this.game.removeVehicle(c); } catch { /* gone */ } }
    }
    this.cops.length = 0;
  }

  private stop() {
    if (!this.running) return;
    this.running = false; this.meter = 0; this.phase = 'done';
    this.cones.visible = false; this.runGroup.visible = false;
    this.clearCops();
    this.setHud('');
    this.meterMesh.visible = false;
  }

  private finish(win: boolean) {
    if (!this.running) return;
    this.stop();
    if (win) {
      this.game.bus.emit('cash', { amount: PAY.big, reason: 'one-way alley run' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'one-way-alley' });
      this.game.hud.toast('ALL FOUR SHORTCUTS!', `+${PAY.big} dollars`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'one-way-alley' });
      this.lockout = 10;
      this.game.hud.toast('RUN OVER', `${this.shortcuts.filter((s) => s.done).length}/4 shortcuts - 10 s lockout`);
    }
    this.sound();
  }

  private meterFull() {
    this.meter = 0; this.phase = 'toEntry';
    this.timeLeft -= 10;
    this.addHeat(15);
    this.game.hud.toast('COP CALLED IT IN', '-10 s and +15 heat - re-enter the shortcut');
    this.sound();
  }

  private headOn() {
    this.headCd = 3;
    this.timeLeft -= 10;
    this.game.hud.toast('HEAD-ON!', '-10 s - cops noticed you');
    this.sound();
  }

  private stepCops(d: number) {
    for (let i = this.cops.length - 1; i >= 0; i--) {
      const c = this.cops[i];
      if (!c || c.destroyed || !c.body.isValid()) { this.cops.splice(i, 1); continue; }
      // Cruise the correct (+z) lane at x=-489.6, wrapping ahead of the run.
      c.input.handbrake = false; c.input.throttle = 0.55;
      const dx = -489.6 - c.position.x;
      c.input.steer = steerLane(c, 'x', -489.6);
      if (c.position.z > 260) { try { this.game.removeVehicle(c); } catch { /* gone */ } this.cops.splice(i, 1); continue; }
    }
  }

  private stepRun(d: number) {
    this.timeLeft -= d;
    if (this.timeLeft <= 0) { this.finish(false); return; }
    const v = this.game.player.vehicle;
    const p = this.game.player.position;
    const s = this.shortcuts[this.idx];
    if (!s) { this.finish(false); return; }
    if (this.phase === 'toEntry') {
      if (v && Math.abs(p.x - CX) < 7 && p.z > s.entryZ - 4 && p.z < s.entryZ + 6) {
        this.phase = 'in'; this.progress = 0; this.meter = 0; this.lastZ = p.z;
        this.game.hud.toast('WRONG WAY!', 'Sprint, then flip back before the meter fills');
      }
    } else if (this.phase === 'in' && v) {
      // 10 Hz meter check, only in a car (R14-style throttle).
      this.meterAcc += d;
      if (this.meterAcc >= 0.1) {
        this.meterAcc = 0;
        const dz = p.z - this.lastZ; this.lastZ = p.z;
        const wrongWay = dz < -0.3 && Math.abs(v.speed) > 3 && Math.abs(p.x - CX) < 7;
        if (wrongWay) {
          this.progress += -dz;
          this.meter = Math.min(1, this.meter + 0.1 / METER_S);
          if (this.meter >= 1) this.meterFull();
        } else {
          this.meter = Math.max(0, this.meter - 0.05); // flip back: meter drains
        }
      }
      if (this.progress >= LEN || p.z <= s.exitZ) {
        s.done = true; this.meter = 0;
        this.game.hud.toast('SHORTCUT BANKED', `${this.shortcuts.filter((x) => x.done).length}/4 done`);
        this.sound();
        this.idx++;
        if (this.idx >= GOAL) this.finish(true);
        else this.phase = 'toEntry';
      }
      // Head-on: a cop close while travelling wrong way.
      if (this.headCd > 0) this.headCd -= d;
      else if (this.meter > 0.05) {
        for (const c of this.cops) {
          if (c && !c.destroyed && Math.abs(c.position.x - p.x) < 5 && Math.abs(c.position.z - p.z) < 7) {
            this.headOn();
            try { this.game.removeVehicle(c); } catch { /* gone */ }
            this.cops.splice(this.cops.indexOf(c), 1);
            break;
          }
        }
      }
    }
    // Meter bar above the neon.
    this.meterMesh.visible = this.phase === 'in';
    if (this.meterMesh.visible) {
      this.meterMesh.scale.x = Math.max(0.02, this.meter);
      this.meterMat.emissiveIntensity = 0.4 + this.meter * 1.6;
    }
    const left = Math.max(0, Math.ceil(this.timeLeft));
    this.setHud(this.phase === 'in'
      ? `WRONG WAY ${Math.round(this.progress)}/${LEN} m - meter ${Math.round(this.meter * 100)}% - ${left}s`
      : `SHORTCUTS ${this.shortcuts.filter((x) => x.done).length}/${GOAL} - next entry z ${s.entryZ} - ${left}s`);
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) return;
    const d = Math.min(dt, 0.05);
    if (this.lockout > 0) this.lockout -= d;
    if (this.open() && !this.running && this.lockout <= 0) {
      this.game.frameBlips.push(this.blip);
      const p = this.game.player.position;
      if (!this.game.dead && (p.x - SX) ** 2 + (p.z - SZ) ** 2 < 36) {
        (this.game as any).interact?.offer({
          id: 'one-way-alley-start', x: SX, y: 1, z: SZ, r: 4.5, priority: 3, vehicleOk: true,
          label: `One-Way Alley - 4 shortcuts for ${PAY.big} dollars`,
          act: () => this.start(),
        });
      }
    }
    if (this.running) {
      this.stepRun(d);
      this.stepCops(d);
      if (this.phase === 'toEntry') {
        const s = this.shortcuts[this.idx];
        if (s) this.blip.x = CX; this.blip.z = s.entryZ;
      } else this.blip.z = SZ;
      this.game.frameBlips.push(this.blip);
    } else {
      this.setHud('');
      this.meterMesh.visible = false;
    }
  }

  dispose() {
    this.disposed = true;
    this.running = false;
    this.clearCops();
    if (this.spawnedCar && !this.spawnedCar.destroyed && this.game.player.vehicle !== this.spawnedCar) {
      try { this.game.removeVehicle(this.spawnedCar); } catch { /* gone */ }
    }
    this.spawnedCar = null;
    this.cones?.dispose();
    this.homeRing?.remove();
    this.hud?.remove();
    for (const g of this.myGeos) g.dispose();
    this.meterMat.dispose();
    this.game.gfx.scene.remove(this.group);
    delete (this.game as any).oneWayAlleyRun;
  }
}

import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import { VEHICLE_SPECS } from '../entities/Vehicle';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { prop } from '../render/PropInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';

const CX = 0, CZ = 82, NEAR = 300;
const RING_R = 18, ENTRY_Z = 52, DURATION = 240, GOAL = 4;
const IDLE_X = 11, IDLE_Z = 70; // rest front on the pavement: 11 m off x=0, 12 m north of z=82 (0,70 itself is in the x=0 lane)
const _m = new THREE.Matrix4(), _c = new THREE.Color(), _pp = new THREE.Vector3();

export class RoundaboutRumble implements System {
  static anchor = { x: CX, z: CZ, r: 140 };
  private group = new THREE.Group();
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ff5533', size: 9 };
  private cones: InstBatch | null = null;
  private ringMark: ReturnType<typeof inst.add> | null = null;
  private liveProps: THREE.Group[] = [];
  private idleRing: ReturnType<typeof inst.add> | null = null;
  private disposed = false;
  private active = false;
  private timeLeft = 0;
  private laps = 0;
  private cleanLaps = 0;
  private lapTainted = false;
  private progress = 0;
  private lastAngle = 0;
  private hasAngle = false;
  private dir = 1;
  private cop: Vehicle | null = null;
  private copMesh: THREE.Group | null = null;
  private copAngle = Math.PI;
  private copRadius = 15;
  private copSpeedTarget = 12;
  private entrySpeed = 0;
  private entrySamples: number[] = [];
  private learnedBand = -1;
  private boxT = 0;
  private boxCd = 0;
  private checkAcc = 0;
  private ownPlayerCar: Vehicle | null = null;
  private fallback = false;
  private arch: THREE.Group | null = null;

  constructor(private game: Game) {
    (game as any).roundaboutRumble = this;
    this.group.name = 'roundabout-rumble';
    this.game.gfx.scene.add(this.group);
    this.build();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffb3a0;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.stop('wiped out'); });
  }

  private build() {
    const arch = props.add(this.group, 'gantry', { x: 0, z: ENTRY_Z, text: 'ROUNDABOUT RUMBLE', color: 0xff5533 });
    arch.userData.noBatch = true; arch.visible = false; this.arch = arch;
    props.add(this.group, 'sign', { x: IDLE_X, z: IDLE_Z, rotY: -Math.PI / 2, text: 'RUMBLE', color: 0xff5533 }); // rest front: RUMBLE sign only
    this.liveProps.push(props.add(this.group, 'floodlight', { x: 16, z: CZ - 14, rotY: -0.6 }));
    this.liveProps.push(props.add(this.group, 'floodlight', { x: -16, z: CZ + 14, rotY: 2.4 }));
    this.liveProps.push(props.add(this.group, 'neon', { x: 0, y: 4.2, z: CZ + 27, text: '4 LAPS', color: 0xff5533 }));
    this.liveProps.push(props.add(this.group, 'barrier', { x: -13, z: ENTRY_Z - 4, rotY: 0.3, color: 0xff5533 }));
    this.liveProps.push(props.add(this.group, 'barrier', { x: 13, z: ENTRY_Z - 4, rotY: -0.3, color: 0x2456d6 }));
    this.liveProps.push(props.add(this.group, 'cones', { x: -12, z: ENTRY_Z + 6, rotY: 0.2 }));
    this.liveProps.push(props.add(this.group, 'cones', { x: 12, z: ENTRY_Z + 6, rotY: -0.2 }));
    this.cones = inst.batch(prop('coneUnit'), 16, { owner: this.group, base: new THREE.Matrix4().makeScale(0.55, 0.8, 0.55), color: 0xff6a1a });
    for (let i = 0; i < 16; i++) {
      const a = (i / 16) * Math.PI * 2;
      _m.makeTranslation(CX + Math.sin(a) * 25, 0, CZ + Math.cos(a) * 25);
      this.cones.setMatrixAt(i, _m);
    }
    this.ringMark = inst.add('ring', { x: CX, y: 0.05, z: CZ, scale: RING_R, color: 0xff5533, owner: this.group, visible: false });
    for (const p of this.liveProps) p.visible = false; // run-only dressing, hidden until start()
    if (this.cones) this.cones.visible = false; // run only
    this.idleRing = inst.add('ring', { x: IDLE_X, y: 0.06, z: IDLE_Z, scale: 1.25, color: 0xff5533, owner: this.group }); // 2.5 m rest ring on the pavement
  }

  private spawnKind(preferred: string): string { return preferred in VEHICLE_SPECS ? preferred : 'sedan'; }

  start() {
    if (this.active) return;
    this.active = true; this.timeLeft = DURATION; this.laps = 0; this.cleanLaps = 0;
    this.progress = 0; this.hasAngle = false; this.lapTainted = false;
    this.boxT = 0; this.boxCd = 0; this.entrySamples = []; this.learnedBand = -1;
    this.copRadius = 15; this.copSpeedTarget = 12; this.entrySpeed = 0;
    this.fallback = typeof (this.game as any).spawnVehicle !== 'function';
    if (!this.game.player.vehicle) {
      if (!this.fallback) {
        const car = this.game.spawnVehicle(this.spawnKind('sedan'), new THREE.Vector3(0, 0.9, 44), 0, 0xffd23f);
        this.ownPlayerCar = car;
        try { this.game.player.enter(car); } catch { /* player stays on foot */ }
      }
    }
    if (!this.fallback) {
      this.cop = this.game.spawnVehicle(this.spawnKind('police'), new THREE.Vector3(0, 0.9, 36), 0);
      this.cop.driver = 'ai';
    } else {
      this.copMesh = this.makeCopMesh();
      this.group.add(this.copMesh);
    }
    this.copAngle = Math.PI;
    if (this.arch) this.arch.visible = true;
    for (const p of this.liveProps) p.visible = true; // run-only dressing
    if (this.cones) this.cones.visible = true;
    this.game.bus.emit('mission', { kind: 'start', id: 'roundabout-rumble', text: 'Out-drive the cop: 4 laps' });
    this.game.hud.toast('ROUNDABOUT RUMBLE', '4 laps - vary your entry line');
  }

  private makeCopMesh(): THREE.Group {
    const parts: THREE.BufferGeometry[] = [];
    const body = new THREE.BoxGeometry(1.8, 0.7, 4.2).toNonIndexed(); body.translate(0, 0.55, 0); parts.push(body);
    const cab = new THREE.BoxGeometry(1.6, 0.6, 2).toNonIndexed(); cab.translate(0, 1.15, -0.2); parts.push(cab);
    const bar = new THREE.BoxGeometry(1.4, 0.18, 0.5).toNonIndexed(); bar.translate(0, 1.55, -0.2); parts.push(bar);
    const geo = mergeGeometries(parts, false); parts.forEach((g) => g.dispose());
    const g = new THREE.Group();
    if (geo) {
      const mesh = new THREE.Mesh(geo, mats.std({ color: 0x223344, roughness: 0.4, metalness: 0.5 }));
      mesh.castShadow = false; mesh.userData.noBatch = true; g.add(mesh);
      const stripe = new THREE.Mesh(new THREE.BoxGeometry(1.85, 0.22, 4.25), mats.basic({ color: 0xff3344 }));
      stripe.position.y = 0.62; stripe.castShadow = false; stripe.userData.noBatch = true; g.add(stripe);
    }
    g.position.set(0, 0, 36);
    return g;
  }

  stop(reason = 'done') {
    if (this.arch) this.arch.visible = false;
    for (const p of this.liveProps) p.visible = false; if (this.cones) this.cones.visible = false;

    if (!this.active) { this.setHud(''); return; }
    this.active = false;
    if (this.cop && !this.cop.destroyed && this.game.player.vehicle !== this.cop) {
      try { this.cop.input.throttle = 0; this.cop.input.steer = 0; this.game.removeVehicle(this.cop); } catch { /* already gone */ }
    }
    this.cop = null;
    if (this.copMesh) { this.group.remove(this.copMesh); this.copMesh = null; }
    this.setHud('');
    this.game.bus.emit('mission', { kind: 'abandon', id: 'roundabout-rumble' });
    if (reason !== 'done' && reason !== 'wiped out') this.game.hud.toast('RUMBLE ENDED', reason);
  }

  private endWin() {
    this.active = false;
    if (this.arch) this.arch.visible = false;
    for (const p of this.liveProps) p.visible = false; if (this.cones) this.cones.visible = false;
    if (this.cop) { try { this.cop.input.throttle = 0; this.game.removeVehicle(this.cop); } catch { /* gone */ } this.cop = null; }
    if (this.copMesh) { this.group.remove(this.copMesh); this.copMesh = null; }
    this.game.bus.emit('cash', { amount: PAY.gig, reason: 'roundabout rumble gig' });
    this.game.bus.emit('mission', { kind: 'pass', id: 'roundabout-rumble' });
    this.game.hud.toast('GIG BANKED', `+${PAY.gig} dollars - 4 laps, cop out-driven`);
    this.setHud('');
  }

  busy(): boolean { return this.active; }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private playerPos(): THREE.Vector3 | null {
    const v = this.game.player.vehicle;
    if (v && !v.destroyed) return v.position;
    _pp.copy(this.game.player.position); return _pp;
  }

  private angleOf(p: THREE.Vector3): number { return Math.atan2(p.x - CX, p.z - CZ); }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) return;
    const hour = this.game.gfx.timeOfDay;
    const open = hour >= 11 && hour < 19;
    if (!this.active && open && !this.game.dead) {
      const p = this.game.player.position;
      if ((p.x - IDLE_X) ** 2 + (p.z - IDLE_Z) ** 2 < 36) {
        (this.game as any).interact?.offer({
          id: 'roundabout-rumble', x: IDLE_X, y: 1, z: IDLE_Z, r: 6, priority: 4, vehicleOk: true,
          label: `Start rumble - 4 laps, ${PAY.gig} dollars`,
          act: () => this.start(),
        });
      }
    }
    this.ringMark?.setVisible(this.active); // big 36 m ring only while a run is on
    this.idleRing?.setVisible(!this.active);
    for (const p of this.liveProps) p.visible = this.active;
    if (this.cones) this.cones.visible = this.active && near;
    if (this.active) this.frameBlipAndRun(dt);
  }

  private frameBlipAndRun(dt: number) {
    this.game.frameBlips.push(this.blip);
    this.timeLeft -= dt;
    const pv = this.game.player.vehicle;
    if (this.game.dead || (pv && pv.destroyed)) { this.stop('car wrecked'); return; }
    if (this.timeLeft <= 0) {
      if (this.laps >= GOAL) this.endWin();
      else { this.game.bus.emit('mission', { kind: 'fail', id: 'roundabout-rumble' }); this.stop('time up'); }
      return;
    }
    if (this.boxCd > 0) this.boxCd -= dt;
    this.steerCop(dt);
    this.trackPlayer(dt);
    this.checkAcc += dt;
    if (this.checkAcc >= 1) { this.checkAcc = 0; this.lapCheck(); }
    const line = this.learnedBand >= 0
      ? `LAP ${Math.min(this.laps + 1, GOAL)}/${GOAL}  ${Math.ceil(this.timeLeft)}s  COP: ${this.copRadius < 15 ? 'INSIDE' : 'WIDE'} LINE (learned ${this.learnedBand === 0 ? 'slow' : 'fast'} entry)`
      : `LAP ${Math.min(this.laps + 1, GOAL)}/${GOAL}  ${Math.ceil(this.timeLeft)}s  COP: READING YOUR ENTRY...`;
    this.setHud(line);
  }

  private trackPlayer(dt: number) {
    const p = this.playerPos();
    if (!p) return;
    const a = this.angleOf(p);
    if (this.hasAngle) {
      let d = a - this.lastAngle;
      if (d > Math.PI) d -= Math.PI * 2; else if (d < -Math.PI) d += Math.PI * 2;
      if (Math.abs(d) > 0.001 && Math.abs(p.x - CX) + Math.abs(p.z - CZ) > 4) {
        if (Math.abs(d) > 0.02) this.dir = d > 0 ? 1 : -1;
        this.progress += d;
      }
      // progress is signed by actual travel; laps use magnitude
    }
    this.lastAngle = a; this.hasAngle = true;
    const pv = this.game.player.vehicle;
    if (pv && pv.impact > 14) this.lapTainted = true;
    // entry sample: crossing near the entry gate at speed
    if (Math.abs(p.x) < 5 && Math.abs(p.z - ENTRY_Z) < 5 && pv && Math.abs(pv.speed) > 3) {
      const sp = Math.abs(pv.speed);
      if (Math.abs(sp - this.entrySpeed) > 1) {
        this.entrySpeed = sp;
        this.entrySamples.push(sp);
        const band = sp >= 13 ? 1 : 0;
        if (this.entrySamples.length >= 2 && this.entrySamples[this.entrySamples.length - 1] >= 13 === (this.entrySamples[this.entrySamples.length - 2] >= 13)) {
          if (this.learnedBand !== band) { this.learnedBand = band; this.game.hud.toast('COP LEARNS YOUR LINE', band === 1 ? 'Fast entry twice: cop cuts inside' : 'Slow entry twice: cop goes wide'); }
        }
        // prediction: fast entry -> cop inside + faster; slow -> wide + slower
        this.copRadius = band === 1 ? (this.learnedBand === 1 ? 12.5 : 13.5) : 22;
        this.copSpeedTarget = band === 1 ? 15 : 11.5;
      }
    }
  }

  private lapCheck() {
    if (Math.abs(this.progress) >= Math.PI * 2) {
      this.progress -= Math.sign(this.progress) * Math.PI * 2;
      this.laps++;
      if (!this.lapTainted) {
        this.cleanLaps++;
        this.game.bus.emit('cash', { amount: PAY.job, reason: 'clean roundabout lap' });
        this.game.hud.toast('CLEAN LAP', `+${PAY.job} dollars`);
      } else {
        this.game.hud.toast('LAP', 'crash-tainted: no lap pay');
      }
      this.lapTainted = false;
      if (this.laps >= GOAL) this.endWin();
    }
    // boxed penalty
    const pv = this.game.player.vehicle;
    if (pv && !pv.destroyed && this.cop && !this.cop.destroyed && this.boxCd <= 0) {
      const pp = pv.position, cp = this.cop.position;
      const d2 = (pp.x - cp.x) ** 2 + (pp.z - cp.z) ** 2;
      let behindDelta = (this.angleOf(cp) - this.angleOf(pp)) * this.dir;
      if (behindDelta > Math.PI) behindDelta -= Math.PI * 2; else if (behindDelta < -Math.PI) behindDelta += Math.PI * 2;
      const behind = behindDelta < 0 && behindDelta > -1.2;
      if (d2 < 49 && behind && Math.abs(pv.speed) > 4) {
        this.boxT += 1;
        if (this.boxT >= 5) {
          this.boxT = 0; this.boxCd = 6; this.timeLeft -= 10;
          try { this.game.wanted?.addHeat(25); } catch { /* wanted optional */ }
          this.game.hud.toast('BOXED!', '+25 heat and -10 seconds');
        }
      } else this.boxT = 0;
    } else this.boxT = 0;
  }

  private steerCop(dt: number) {
    const pp = this.playerPos();
    if (!pp) return;
    const targetAngle = this.angleOf(pp) + this.dir * 0.35;
    const tx = CX + Math.sin(targetAngle) * this.copRadius;
    const tz = CZ + Math.cos(targetAngle) * this.copRadius;
    if (this.copMesh) {
      this.copAngle += this.dir * dt * (this.copSpeedTarget / this.copRadius);
      const cx = CX + Math.sin(this.copAngle) * this.copRadius;
      const cz = CZ + Math.cos(this.copAngle) * this.copRadius;
      this.copMesh.position.set(cx, 0, cz);
      this.copMesh.rotation.y = this.copAngle + (this.dir > 0 ? Math.PI / 2 : -Math.PI / 2);
      return;
    }
    const cop = this.cop;
    if (!cop || cop.destroyed) return;
    const cp = cop.position;
    const desired = Math.atan2(tx - cp.x, tz - cp.z);
    let off = desired - cop.yaw;
    while (off > Math.PI) off -= Math.PI * 2; while (off < -Math.PI) off += Math.PI * 2;
    cop.input.steer = Math.max(-1, Math.min(1, -off * 2.2));
    cop.input.throttle = Math.abs(off) > 1.1 ? 0.35 : Math.abs(cop.speed) < this.copSpeedTarget ? 1 : 0.4;
    if (Math.abs(off) > 1.4) cop.input.throttle = -0.4;
    this.copAngle = this.angleOf(cp);
  }

  debug() {
    return { active: this.active, visible: this.group.visible, laps: this.laps, cleanLaps: this.cleanLaps, timeLeft: Math.ceil(this.timeLeft), copRadius: this.copRadius, learnedBand: this.learnedBand, busy: this.active };
  }

  dispose() {
    this.disposed = true;
    if (this.active) { this.active = false; this.setHud(''); }
    if (this.cop && !this.cop.destroyed && this.game.player.vehicle !== this.cop) { try { this.game.removeVehicle(this.cop); } catch { /* gone */ } }
    this.cop = null;
    if (this.ownPlayerCar && !this.ownPlayerCar.destroyed && this.game.player.vehicle !== this.ownPlayerCar) { try { this.game.removeVehicle(this.ownPlayerCar); } catch { /* gone */ } }
    this.ownPlayerCar = null;
    if (this.copMesh) { this.group.remove(this.copMesh); this.copMesh = null; }
    this.cones?.dispose(); this.cones = null;
    this.ringMark?.remove(); this.ringMark = null;
    this.idleRing?.remove(); this.idleRing = null;
    this.hud?.remove(); this.hud = null;
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    delete (this.game as any).roundaboutRumble;
  }
}

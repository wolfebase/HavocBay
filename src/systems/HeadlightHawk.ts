/**
 * S1973 Headlight Hawk - only see the pickups your beam lights.
 * The fun is a light cone as a sensor: a pickup only appears, and only pays,
 * while it sits inside your headlight beam, and the beam swings with steering,
 * so you sweep dark streets slowly instead of racing blind. Light and collect
 * 6 pickups in 4 minutes (20:00-02:00) pays PAY.big. A pickup grabbed blind
 * (close but outside the beam) costs 10 s; a crash over 8 m/s adds 10 heat.
 * One interact.offer (vehicleOk) on the sidewalk 11 m off the road centre,
 * dressed with a gantry, cones and a BEAM neon. Beam check 10 Hz, in a car only.
 */
import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import type { Vehicle } from '../entities/Vehicle';

const CX = 590, CZ = -28;      // hunt centre
const SX = 601, SZ = -28;      // start prop, 11 m east of the hunt centre
const NEAR = 300;
const RUN_S = 240;
const GOAL = 6;
const RANGE = 34;              // headlight reach, metres
const HALF = 0.42;             // beam half-angle, radians
const PICK_R = 6.5;            // collect radius from the car

interface Pickup { x: number; z: number; taken: boolean; lit: boolean; blindCd: number }

const _m = new THREE.Matrix4();

export class HeadlightHawk implements System {
  static anchor = { x: CX, z: CZ, r: 140 };
  private group = new THREE.Group();
  private disposed = false;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: SX, z: SZ, color: '#ffd23f', size: 10 };
  private beamMat = mats.uniqueBasic({ color: 0xffe9a8, transparent: true, opacity: 0.16, depthWrite: false, side: THREE.DoubleSide });
  private beam!: THREE.Mesh;
  private orbs!: InstBatch;
  private startRing: ReturnType<typeof inst.add> | null = null;
  private myGeos: THREE.BufferGeometry[] = [];
  private propCar: THREE.Mesh | null = null;

  private running = false;
  private lockout = 0;
  private timeLeft = 0;
  private collected = 0;
  private pickups: Pickup[] = [];
  private beamAcc = 0;
  private crashCd = 0;
  private prevSpeed = 0;
  private spawnedCar: Vehicle | null = null;

  constructor(private game: Game) {
    (game as any).headlightHawk = this;
    this.group.name = 'headlight-hawk';
    this.group.userData.noBatch = true;
    game.gfx.scene.add(this.group);
    this.pickups = this.pickupPositions();
    this.build();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
    game.bus.on('impact', (e) => this.onImpact(e));
    const phone = (game as any).phone;
    if (phone && typeof phone.registerApp === 'function') phone.registerApp({
      key: 'hawk', name: 'HAWK', glyph: 'H', bg: '#c79a1e',
      rows: () => [
        { t: 'Headlight Hawk', s: this.running ? `Beam hunt: ${this.collected}/${GOAL} - ${Math.max(0, Math.ceil(this.timeLeft))}s` : this.open() ? 'Open now - 20:00 to 02:00' : 'Open 20:00-02:00', c: '#ffd23f' },
        { t: 'Start a hunt', s: `${PAY.big} dollars`, act: () => this.start() },
      ],
    });
  }

  /** game.pickups if some system owns one, else local pickup spots on the road edges. */
  private pickupPositions(): Pickup[] {
    const gp: any = (this.game as any).pickups;
    if (Array.isArray(gp) && gp.length >= GOAL) {
      try {
        const out: Pickup[] = [];
        for (let i = 0; i < GOAL && i < gp.length; i++) {
          const p = gp[i];
          const x = typeof p?.x === 'number' ? p.x : p?.position?.x;
          const z = typeof p?.z === 'number' ? p.z : p?.position?.z;
          if (typeof x === 'number' && typeof z === 'number') out.push({ x, z, taken: false, lit: false, blindCd: 0 });
        }
        if (out.length >= GOAL) return out;
      } catch { /* fall through to local spots */ }
    }
    const spots: Array<[number, number]> = [
      [579, -51], [601, -61], [583.6, -37], [596.4, -21], [579, -5], [601, -69],
    ];
    return spots.map(([x, z]) => ({ x, z, taken: false, lit: false, blindCd: 0 }));
  }

  private build() {
    props.add(this.group, 'gantrywide', { x: CX, z: CZ, rotY: 0, text: 'HEADLIGHT HAWK', color: 0xffd23f });
    props.add(this.group, 'neon', { x: SX, y: 4.2, z: SZ, rotY: -Math.PI / 2, text: 'BEAM', color: 0xffd23f });
    props.add(this.group, 'cones', { x: SX - 2, z: SZ + 6, rotY: 0, color: 0xffd23f });
    props.add(this.group, 'lamp', { x: SX + 2, z: SZ + 7, color: 0xffe2a0 });
    props.add(this.group, 'floodlight', { x: SX - 3, z: SZ - 7, rotY: -Math.PI / 2, color: 0xffd23f });
    props.add(this.group, 'crates', { x: SX + 5, z: SZ - 6, rotY: 0.3, color: 0xb07a3a });
    props.add(this.group, 'barrels', { x: SX + 5, z: SZ + 6, rotY: -0.2, color: 0x2f8f5b });
    props.add(this.group, 'bench', { x: SX + 7, z: SZ, rotY: -Math.PI / 2, color: 0x7a4a26 });
    // One beam mesh: a flat fan from the car nose, length RANGE.
    const geo = new THREE.CircleGeometry(RANGE, 20, -Math.PI / 2 - HALF, HALF * 2).rotateX(-Math.PI / 2);
    geo.translate(0, 0, RANGE / 2);
    this.myGeos.push(geo);
    this.beam = new THREE.Mesh(geo, this.beamMat);
    this.beam.renderOrder = 2;
    this.beam.visible = false;
    this.group.add(this.beam);
    // One pickup batch (R3): orbs that only show while lit by the beam.
    this.orbs = inst.batch('orb', GOAL, { owner: this.group, base: new THREE.Matrix4().makeScale(0.45, 0.45, 0.45), color: 0xffd23f });
    for (let i = 0; i < GOAL; i++) {
      _m.makeTranslation(this.pickups[i].x, 1.1, this.pickups[i].z);
      this.orbs.setMatrixAt(i, _m);
      this.orbs.handles[i]?.setVisible(false);
    }
    this.startRing = inst.add('ring', { x: SX, y: 0.05, z: SZ, scale: 3, color: 0xffd23f, owner: this.group });
    // Fallback parked-car prop if spawnVehicle is unavailable.
    const geo2 = new THREE.BoxGeometry(1.9, 0.7, 4.2);
    this.myGeos.push(geo2);
    this.propCar = new THREE.Mesh(geo2, mats.std({ color: 0x2a6fd8, roughness: 0.4, metalness: 0.5 }));
    this.propCar.position.set(SX, 0.55, SZ + 2);
    this.propCar.visible = false;
    this.group.add(this.propCar);
  }

  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= 20 || h < 2; }

  busy(): boolean { return this.running; }

  debug() {
    return { active: this.running, visible: this.group.visible, collected: this.collected, lit: this.pickups.filter((p) => p.lit).length, timeLeft: Math.max(0, Math.ceil(this.timeLeft)), open: this.open(), beamVisible: this.beam?.visible ?? false };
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
        this.spawnedCar = this.game.spawnVehicle('sedan', new THREE.Vector3(SX, 0.9, SZ + 2), -Math.PI / 2, 0x2a6fd8);
        this.game.hud.toast('GET IN', 'Sweep the dark with your headlights');
      } catch { this.propCar!.visible = true; }
    } else if (!this.game.player.vehicle) this.propCar!.visible = true;
    for (const p of this.pickups) { p.taken = false; p.lit = false; p.blindCd = 0; }
    this.collected = 0; this.timeLeft = RUN_S; this.beamAcc = 0; this.crashCd = 0; this.prevSpeed = 0;
    this.running = true;
    this.game.bus.emit('mission', { kind: 'start', id: 'headlight-hawk', text: 'Light 6 pickups with your headlights' });
    this.game.hud.toast('HEADLIGHT HAWK', 'Only lit pickups pay - sweep slowly');
    this.sound();
  }

  private stop() {
    if (!this.running) return;
    this.running = false;
    this.beam.visible = false;
    for (const p of this.pickups) p.lit = false;
    for (let i = 0; i < GOAL; i++) this.orbs?.handles[i]?.setVisible(false);
    const v = this.game.player.vehicle;
    if (v) v.headlightsOn = false;
    if (this.spawnedCar && !this.spawnedCar.destroyed && this.game.player.vehicle !== this.spawnedCar) {
      try { this.game.removeVehicle(this.spawnedCar); } catch { /* gone */ }
    }
    this.spawnedCar = null;
    this.propCar!.visible = false;
    this.setHud('');
  }

  private finish(win: boolean) {
    if (!this.running) return;
    const was = this.running;
    this.stop();
    if (!was) return;
    if (win) {
      this.game.bus.emit('cash', { amount: PAY.big, reason: 'headlight hawk' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'headlight-hawk' });
      this.game.hud.toast('ALL SIX LIT!', `+${PAY.big} dollars`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'headlight-hawk' });
      this.lockout = 10;
      this.game.hud.toast('HAWK OVER', `${this.collected}/${GOAL} lit - 10 s lockout`);
    }
    this.sound();
  }

  private onImpact(e: { vehicle: Vehicle; force: number }) {
    if (this.disposed || !this.running || e.vehicle !== this.game.player.vehicle || this.crashCd > 0) return;
    if (e.force > e.vehicle.spec.mass * 90) this.crashHeat();
  }

  private crashHeat() {
    this.crashCd = 2;
    this.addHeat(10);
    this.game.hud.toast('HARD CRASH', '+10 heat - slow down in the dark');
    this.sound();
  }

  /** 10 Hz, only in a car: beam membership decides lit / collect / blind. */
  private beamTick() {
    const v = this.game.player.vehicle;
    if (!v || v.destroyed) return;
    const yaw = v.yaw + (v.steerSmoothed ?? 0) * 0.35; // beam swings with steering
    for (let i = 0; i < this.pickups.length; i++) {
      const p = this.pickups[i];
      if (p.taken) continue;
      const dx = p.x - v.position.x, dz = p.z - v.position.z;
      const dist = Math.hypot(dx, dz);
      const inBeam = dist < RANGE && Math.abs(Math.atan2(Math.sin(Math.atan2(dx, dz) - yaw), Math.cos(Math.atan2(dx, dz) - yaw))) < HALF;
      if (inBeam !== p.lit) {
        p.lit = inBeam;
        this.orbs.handles[i]?.setVisible(inBeam);
        if (inBeam) this.orbs.handles[i]?.setColor(0xfff2b0);
      }
      if (inBeam && dist < PICK_R) {
        p.taken = true; p.lit = false;
        this.orbs.handles[i]?.setVisible(false);
        this.collected++;
        this.game.bus.emit('pickup', { kind: 'headlight-hawk', position: new THREE.Vector3(p.x, 1, p.z) });
        this.game.hud.toast('LIT!', `${this.collected}/${GOAL} pickups lit`);
        this.sound();
        if (this.collected >= GOAL) { this.finish(true); return; }
      } else if (!inBeam && dist < PICK_R && p.blindCd <= 0) {
        p.blindCd = 3;
        this.timeLeft -= 10;
        this.game.hud.toast('BLIND GRAB', '-10 s - light it with the beam first');
      }
    }
    // Crash over 8 m/s: sharp speed loss while hunting.
    if (Math.abs(this.prevSpeed - Math.abs(v.speed)) > 8 && Math.abs(v.speed) < this.prevSpeed && this.crashCd <= 0) this.crashHeat();
    this.prevSpeed = Math.abs(v.speed);
  }

  private stepRun(d: number) {
    this.timeLeft -= d;
    if (this.timeLeft <= 0) { this.finish(false); return; }
    if (this.crashCd > 0) this.crashCd -= d;
    const v = this.game.player.vehicle;
    if (v && !v.destroyed) {
      v.headlightsOn = true;
      this.beam.visible = true;
      this.beam.position.set(v.position.x, 0.15, v.position.z);
      this.beam.rotation.y = v.yaw + (v.steerSmoothed ?? 0) * 0.35;
      this.beamMat.opacity = 0.13 + Math.sin(this.game.time * 7) * 0.02;
      this.beamAcc += d;
      if (this.beamAcc >= 0.1) { this.beamAcc = 0; this.beamTick(); }
    } else {
      this.beam.visible = false;
      this.beamAcc = 0;
    }
    for (const p of this.pickups) if (p.blindCd > 0) p.blindCd -= d;
    this.setHud(`HAWK ${this.collected}/${GOAL} lit - ${Math.max(0, Math.ceil(this.timeLeft))}s - sweep slowly`);
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) return;
    const d = Math.min(dt, 0.05);
    if (this.lockout > 0) this.lockout -= d;
    const open = this.open();
    if (open && !this.running && this.lockout <= 0) {
      this.game.frameBlips.push(this.blip);
      const p = this.game.player.position;
      if (!this.game.dead && (p.x - SX) ** 2 + (p.z - SZ) ** 2 < 36) {
        (this.game as any).interact?.offer({
          id: 'headlight-hawk-start', x: SX, y: 1, z: SZ, r: 4.5, priority: 3, vehicleOk: true,
          label: `Headlight Hawk - 6 pickups for ${PAY.big} dollars`,
          act: () => this.start(),
        });
        this.setHud(`BEAM HUNT open - light 6 pickups in 4 minutes`);
      } else this.setHud('');
    } else if (!this.running) this.setHud('');
    if (this.running) {
      this.stepRun(d);
      this.game.frameBlips.push(this.blip);
    }
  }

  dispose() {
    this.disposed = true;
    this.running = false;
    if (this.spawnedCar && !this.spawnedCar.destroyed && this.game.player.vehicle !== this.spawnedCar) {
      try { this.game.removeVehicle(this.spawnedCar); } catch { /* gone */ }
    }
    this.spawnedCar = null;
    this.orbs?.dispose();
    this.startRing?.remove(); this.startRing = null;
    this.hud?.remove();
    for (const g of this.myGeos) g.dispose();
    this.beamMat.dispose();
    this.game.gfx.scene.remove(this.group);
    delete (this.game as any).headlightHawk;
  }
}

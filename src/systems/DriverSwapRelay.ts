/**
 * S2763 - Driver Swap Relay at a real pit lane (-12, 28) on the pavement of street x = 0.
 * A rival car hunts you for 4 minutes. Three relay pads cycle; stopping at
 * a pad swaps the driver, and each driver trades grip against top speed
 * (a cloned vehicle spec, so the physics really feel it) for 20 s and a
 * fresh stamina meter. The car is the clock: the incoming driver only
 * holds speed while shouting - in the shout gaps the car slows, so swap
 * drivers in a gap, not at a fixed mark. Outrun the rival (35 m+) for
 * 30 s after at least 2 swaps to bank PAY.gig. Losing the rival for
 * 10 s ends the run; a bump costs 10 s of outrun credit. Hours 18:00-02:00.
 * Stone pit wall, lit lane, 2 display cars nose to tail, 2 driver peds
 * and a marshal. Shout check 1 Hz, only while a relay runs.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import type { Vehicle, VehicleSpec } from '../entities/Vehicle';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = -12, CZ = 28;
const START_X = -12, START_Z = 28;
const NEAR = 320;
const RUN_S = 240, OUTRUN_M = 35, OUTRUN_NEED = 30, LOST_M = 90, LOST_NEED = 10, BUMP_M = 4.5;
const PADS: [number, number][] = [[-12, 28], [-12, 44], [-12, 70]]; // all on the x=-12 pavement of street x = 0

interface DriverDef { name: string; tag: string; grip: number; top: number; color: number; }
const DRIVERS: DriverDef[] = [
  { name: 'Mara', tag: 'GRIP QUEEN', grip: 1.38, top: 0.88, color: 0x3cdc5a },
  { name: 'Dex', tag: 'STRAIGHT SHOT', grip: 0.88, top: 1.16, color: 0xffd23f },
  { name: 'Roxy', tag: 'BALANCED', grip: 1.08, top: 1.03, color: 0xff6ec7 },
];

const _f = new THREE.Vector3();

export class DriverSwapRelay implements System {
  static anchor = { x: CX, z: CZ, r: 60 };
  private group = new THREE.Group();
  private startRing!: InstHandle;
  private beam!: InstHandle;
  private padRings: InstHandle[] = [];
  private laneMark!: InstHandle;
  private blip: Blip = { x: START_X, z: START_Z, color: '#ffd23f', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private timeLeft = 0;
  private outrunT = 0;
  private lostT = 0;
  private swaps = 0;
  private driverIdx = 2;
  private stamina = 100;
  private buffT = 0;
  private padIdx = 0;
  private swapCd = 0;
  private bumpCd = 0;
  private acc = 0;
  private warned = false;
  private rival: Vehicle | null = null;
  private relayCar: Vehicle | null = null;
  private relaySpawned = false;
  private pitCars: Vehicle[] = [];
  private baseSpec: VehicleSpec | null = null;
  private wins = 0;
  private peds: CharacterModel[] = [];
  private padHome: [number, number][] = [[-12, 24], [-12, 32], [-12, 36]];
  private shoutOn = true;
  private shoutT = 3;

  constructor(private game: Game) {
    (game as any).driverSwapRelay = this;
    this.group.name = 'driver-swap-relay';
    this.group.userData.hero = true;
    game.gfx.scene.add(this.group);
    this.buildDressing();
    this.startRing = inst.add('ring', { x: START_X, y: 0.06, z: START_Z, scale: 3.2, color: 0xffd23f, owner: this.group });
    this.beam = inst.add('beam', { x: START_X, y: 0, z: START_Z, sx: 1.6, sy: 26, sz: 1.6, color: 0xffd23f, owner: this.group });
    for (const [x, z] of PADS) this.padRings.push(inst.add('ring', { x, y: 0.06, z, scale: 3.4, color: 0xff6ec7, owner: this.group }));
    this.laneMark = inst.add('ring', { x: -12, y: 0.05, z: 28, scale: 8, color: 0xffd23f, owner: this.group });
    this.spawnPitCars();
    this.buildPeds();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.endRun(false, 'Driver down - run over'); });
    this.game.bus.on('impact', (e) => { if (!this.disposed && this.active) this.onImpact(e.vehicle, e.other); });
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'driver-swap', name: 'SWAP RELAY', glyph: 'S', bg: '#7a3a10',
        rows: () => [
          { t: 'Driver Swap Relay', s: this.active ? `Outrun ${Math.floor(this.outrunT)}/${OUTRUN_NEED}s - ${this.shoutOn ? 'SHOUTING' : 'SHOUT GAP - swap now'} - ${Math.ceil(this.timeLeft)}s left` : `4-min chase, swap in shout gaps, banks ${PAY.gig} dollars`, c: '#ffd23f' },
          { t: 'Start a relay', s: this.active ? 'Chase live' : 'At the pit lane (-12, 28)', act: () => this.start() },
        ],
      });
    } catch { /* phone optional */ }
  }

  busy() { return this.active; }

  private isOpen(): boolean { const h = this.game.gfx.timeOfDay; return h >= 18 || h < 2; }

  private buildDressing() {
    // All fixed dressing (stone wall, dark doors, gold trim, kerbs, gantry) in ONE vertex-coloured mesh.
    const parts: THREE.BufferGeometry[] = [];
    const box = (x: number, y: number, z: number, w: number, h: number, d: number, hex: number) => {
      const g = new THREE.BoxGeometry(w, h, d).toNonIndexed(); g.deleteAttribute('uv');
      const n = g.attributes.position.count, c = new THREE.Color(hex), a = new Float32Array(n * 3);
      for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
      g.setAttribute('color', new THREE.BufferAttribute(a, 3)); g.translate(x, y, z); parts.push(g);
    };
    // Stone pit wall along z=117, facing the lane (south, +z).
    box(41, 1.6, 117, 32, 3.2, 0.7, 0x8a857c);
    box(41, 3.35, 117, 32, 0.3, 0.9, 0x8a857c); // parapet cap
    box(26.5, 1.6, 117, 1.4, 3.2, 1.1, 0x8a857c); box(55.5, 1.6, 117, 1.4, 3.2, 1.1, 0x8a857c); // end piers
    for (const gx of [30.5, 37, 43.5, 50.5]) box(gx, 1.45, 117.45, 4.6, 2.9, 0.18, 0x2a2e36); // garage doors
    for (const gx of [30.5, 37, 43.5, 50.5]) box(gx, 3.05, 117.55, 4.6, 0.18, 0.1, 0xffd23f); // door lintels
    box(41, 3.55, 117, 32, 0.12, 0.95, 0xffd23f); // gold coping line
    box(41, 0.35, 117, 32, 0.7, 0.9, 0x2a2e36); // plinth
    // Pit-lane kerb stones + start gantry posts.
    for (let i = -2; i <= 2; i++) { box(START_X + i * 4, 0.25, START_Z - 6, 0.6, 0.5, 0.6, 0x8a857c); box(START_X + i * 4, 0.25, START_Z + 6, 0.6, 0.5, 0.6, 0x8a857c); }
    box(START_X, 2.3, START_Z, 5.2, 0.22, 0.22, 0xffd23f);
    box(START_X - 2.4, 1.1, START_Z, 0.3, 2.2, 0.3, 0x2a2e36); box(START_X + 2.4, 1.1, START_Z, 0.3, 2.2, 0.3, 0x2a2e36);
    const geo = mergeGeometries(parts, false); parts.forEach((g) => g.dispose());
    if (geo) {
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.8, metalness: 0.1 })); mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix(); this.group.add(mesh);
    }
    props.add(this.group, 'neon', { x: -11.35, y: 2.4, z: 28, rotY: Math.PI / 2, text: 'SWAP', color: 0xffd23f });
    props.add(this.group, 'lamp', { x: -12, z: 20 });
    props.add(this.group, 'lamp', { x: -12, z: 36 });
    props.add(this.group, 'barrier', { x: -12, z: 12, rotY: Math.PI / 2, color: 0xffd23f });
    props.add(this.group, 'cones', { x: -12, z: 34, rotY: Math.PI / 2, color: 0xff7722 });
    props.add(this.group, 'desk', { x: -12, z: 44, rotY: 0.4, text: 'MARSHAL', color: 0xffd23f });
    // Props: gold neon on the wall, lamp row down the lane, barriers + cones at the ends.
    props.add(this.group, 'neon', { x: 41, y: 2.4, z: 117.65, text: 'SWAP', color: 0xffd23f });
    for (const lx of [30, 38, 46, 54]) props.add(this.group, 'lamp', { x: lx, z: 130, color: 0xffd98a });
    props.add(this.group, 'barrier', { x: 27, z: 123, rotY: Math.PI / 2, color: 0xffd23f });
    props.add(this.group, 'barrier', { x: 55, z: 123, rotY: Math.PI / 2, color: 0xffd23f });
    props.add(this.group, 'cones', { x: 31, z: 129.5, rotY: Math.PI / 2, color: 0xff7722 });
    props.add(this.group, 'cones', { x: 51, z: 129.5, rotY: Math.PI / 2, color: 0xff7722 });
    props.add(this.group, 'crates', { x: 28.5, z: 118.5, rotY: 0.3, color: 0xb0783a });
    props.add(this.group, 'barrels', { x: 53.5, z: 118.5, rotY: -0.2, color: 0xd8262c });
    props.add(this.group, 'desk', { x: 54, z: 119.8, rotY: -0.4, text: 'MARSHAL', color: 0xffd23f });
  }

  private spawnPitCars() {
    const a = this.spawn('sports', -12, 16, 0, 0xffd23f);
    const b = this.spawn('muscle', -12, 42, 0, 0xff6ec7);
    if (a) this.pitCars.push(a);
    if (b) this.pitCars.push(b);
  }

  private buildPeds() {
    for (let i = 0; i < 3; i++) {
      try {
        const m = new CharacterModel(MODELS[i % 2 ? 'woman' : 'man']);
        m.applyLook(randomLook(i < 2 ? 'gang' : 'worker', i % 2 === 1, () => 0.3 + i * 0.17));
        m.object.position.set(this.padHome[i][0], 0, this.padHome[i][1]);
        m.object.rotation.y = i < 2 ? 0 : Math.PI;
        m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
        this.group.add(m.object);
        this.peds.push(m);
      } catch { /* peds optional */ }
    }
  }

  private spawn(kind: string, x: number, z: number, yaw: number, color: number): Vehicle | null {
    const spawn = typeof (this.game as any).spawnVehicle === 'function' ? (this.game as any).spawnVehicle.bind(this.game) : null;
    if (!spawn) return null;
    try {
      const v: Vehicle = spawn(kind, new THREE.Vector3(x, 0.9, z), yaw, color);
      v.input.handbrake = true; v.input.throttle = 0; v.input.steer = 0;
      return v;
    } catch { return null; }
  }

  private playerCar(): Vehicle | null {
    if (this.game.player.vehicle && !this.game.player.vehicle.destroyed) return this.game.player.vehicle;
    return this.relayCar && !this.relayCar.destroyed ? this.relayCar : null;
  }

  private applyDriver(car: Vehicle) {
    if (!this.baseSpec) this.baseSpec = { ...car.spec };
    const d = DRIVERS[this.driverIdx];
    // Shout clock: shouting holds speed (+12% top); in a gap the car sheds speed and grip.
    const topMul = this.shoutOn ? 1.12 : 0.82;
    const gripMul = this.shoutOn ? 1 : 0.85;
    car.spec = { ...this.baseSpec, topSpeed: this.baseSpec.topSpeed * d.top * topMul, grip: this.baseSpec.grip * d.grip * gripMul };
  }

  private restoreSpec() {
    const car = this.playerCar();
    if (car && this.baseSpec && car.spec !== this.baseSpec) car.spec = { ...this.baseSpec };
    this.baseSpec = null; this.buffT = 0;
  }

  async startWithTalk() {
    if (this.active || this.disposed) return;
    if (!this.isOpen()) { this.game.hud.toast('SWAP RELAY CLOSED', 'Runs 18:00-02:00'); return; }
    const dlg = (this.game as any).dialogue;
    if (dlg && typeof dlg.play === 'function') {
      try {
        const pick = await dlg.play([
          { who: 'Mara', text: `Rival wants a 4-minute chase. Watch the shout - the car only holds speed while a driver shouts. Swap me, Dex and Roxy in the gaps at the pads and outrun them 30 seconds after 2 swaps for ${PAY.gig} dollars.` },
          { who: 'player', text: 'Whose stats first?', choice: [{ label: 'Start the chase', value: 'yes' }, { label: 'Not now', value: 'no' }] },
        ]);
        if (pick === 'no' || this.disposed || this.active) return;
      } catch { /* talk optional */ }
    }
    this.start();
  }

  start() {
    if (this.disposed || this.active) return;
    let car = this.game.player.vehicle;
    this.relaySpawned = false;
    if (!car || car.destroyed) {
      car = this.spawn('sports', START_X, START_Z + 9, 0, 0xffd23f);
      this.relayCar = car; this.relaySpawned = true;
    } else this.relayCar = car;
    if (!car) { this.game.hud.toast('NO CAR', 'Get in a car, then start the relay'); return; }
    this.rival = this.spawn('muscle', START_X, START_Z - 8, 0, 0xd8262c);
    if (!this.rival) return;
    this.rival.driver = 'ai'; this.rival.input.handbrake = false;
    this.active = true; this.timeLeft = RUN_S; this.outrunT = 0; this.lostT = 0; this.swaps = 0;
    this.driverIdx = 2; this.stamina = 100; this.buffT = 20; this.padIdx = 0; this.swapCd = 0; this.bumpCd = 0; this.warned = false;
    this.shoutOn = true; this.shoutT = 3;
    this.baseSpec = { ...car.spec };
    this.applyDriver(car);
    this.refreshPadColors();
    this.game.bus.emit('mission', { kind: 'start', id: 'driver-swap-relay', text: 'Swap drivers in shout gaps, outrun the rival 30 s after 2 swaps' });
    this.game.hud.toast('DRIVER SWAP RELAY', '4 minutes - swap in the shout gaps, keep moving, outrun for 30 s after 2 swaps');
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/select_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    try { (this.game as any).music?.setMood?.('chase'); } catch { /* music optional */ }
  }

  stop() { if (this.active) this.endRun(false, 'Relay stopped'); }

  private endRun(win: boolean, why: string) {
    if (!this.active) return;
    this.active = false;
    this.restoreSpec();
    if (this.rival && !this.rival.destroyed && this.game.player.vehicle !== this.rival) {
      try { this.rival.input.throttle = 0; this.rival.input.steer = 0; this.rival.input.handbrake = true; this.game.removeVehicle(this.rival); } catch { /* gone */ }
    }
    this.rival = null;
    if (this.relaySpawned && this.relayCar && !this.relayCar.destroyed && this.game.player.vehicle !== this.relayCar) {
      try { this.relayCar.input.handbrake = true; this.game.removeVehicle(this.relayCar); } catch { /* gone */ }
    }
    this.relayCar = null; this.relaySpawned = false;
    this.setHud('');
    if (win) {
      this.wins++;
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'driver swap relay' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'driver-swap-relay', text: `Rival outrun - +${PAY.gig} dollars` });
      this.game.hud.toast('RELAY BANKED!', `Outrun + 2 swaps - +${PAY.gig} dollars`);
      try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/success_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'driver-swap-relay', text: why });
      this.game.hud.toast('RELAY OVER', why);
    }
  }

  private refreshPadColors() {
    for (let i = 0; i < this.padRings.length; i++) {
      const h = this.padRings[i]; if (!h) continue;
      h.setColor(i === this.padIdx ? 0xffd23f : 0x8a5a7a);
    }
  }

  private swapDriver() {
    if (!this.active || this.swapCd > 0) return;
    const car = this.playerCar(); if (!car) return;
    const gapSwap = !this.shoutOn;
    this.driverIdx = (this.driverIdx + 1) % DRIVERS.length;
    this.swaps++; this.stamina = 100; this.buffT = gapSwap ? 20 : 8; this.swapCd = 3;
    this.padIdx = (this.padIdx + 1) % PADS.length;
    this.applyDriver(car); this.refreshPadColors();
    const d = DRIVERS[this.driverIdx];
    this.game.hud.toast(gapSwap ? `GAP SWAP ${this.swaps}!` : `SHOUTING SWAP ${this.swaps}`, `${d.name} - ${d.tag}: grip x${d.grip.toFixed(2)}, top x${d.top.toFixed(2)} for ${this.buffT} s${gapSwap ? ' - full buff' : ' - short buff, wait for a gap next time'}`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
  }

  private onImpact(v: Vehicle | undefined, other: Vehicle | null) {
    if (!this.rival || !other) return;
    const car = this.playerCar(); if (!car) return;
    if (!((v === this.rival && other === car) || (v === car && other === this.rival))) return;
    if (this.bumpCd > 0) return;
    this.bumpCd = 2; this.outrunT = Math.max(0, this.outrunT - 10);
    this.game.hud.toast('BUMP!', 'Rival clipped you - 10 s of outrun credit gone');
  }

  private driveRival(dt: number) {
    const v = this.rival; if (!v || v.destroyed || this.game.player.vehicle === v) return;
    const p = this.game.player.position;
    const dx = p.x - v.position.x, dz = p.z - v.position.z;
    const dist = Math.hypot(dx, dz);
    if (dist < 1) return;
    const f = v.forward(_f);
    const crossY = f.z * dx - f.x * dz;
    v.input.steer = THREE.MathUtils.clamp(-crossY * 0.16, -1, 1);
    v.input.handbrake = false;
    v.input.throttle = dist > 45 ? 1 : dist > 20 ? 0.85 : dist > 10 ? 0.55 : 0.3;
    void dt;
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const near = (cam.x - CX) * (cam.x - CX) + (cam.z - CZ) * (cam.z - CZ) < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { this.setHud(''); return; }
    const d = Math.min(dt, 0.05);
    if (this.swapCd > 0) this.swapCd -= d;
    if (this.bumpCd > 0) this.bumpCd -= d;
    this.updatePeds(d);
    if (!this.active) {
      this.setHud('');
      const p = this.game.player.position;
      if (!this.game.dead && (p.x - START_X) ** 2 + (p.z - START_Z) ** 2 < 64) {
        (this.game as any).interact?.offer({
          id: 'driver-swap-start', x: START_X, y: 1, z: START_Z, r: 8, priority: 4, vehicleOk: true,
          label: this.isOpen() ? `Start Driver Swap Relay - banks ${PAY.gig} dollars` : 'Driver Swap Relay - closed (18:00-02:00)',
          act: () => this.startWithTalk(),
        });
      }
      this.blip.x = START_X; this.blip.z = START_Z; this.game.frameBlips.push(this.blip);
      return;
    }
    this.timeLeft -= d;
    if (this.timeLeft <= 0) { this.endRun(false, 'Time up'); return; }
    const car = this.playerCar();
    const pv = this.game.player.vehicle;
    if (pv && this.baseSpec && this.baseSpec !== pv.spec && this.buffT <= 0) this.restoreSpec();
    if (pv && this.buffT > 0) {
      this.buffT -= d;
      this.stamina -= d * (1.1 + (pv.slip > 0.4 ? 3 : 0) + (pv.speedKmh > 130 ? 0.8 : 0));
      if (this.buffT <= 0 || this.stamina <= 0) {
        if (this.stamina <= 0) this.game.hud.toast('DRIVER FATIGUED', `${DRIVERS[this.driverIdx].name} needs a swap - skills back to base`);
        this.restoreSpec(); this.stamina = Math.max(0, this.stamina);
      }
    }
    if (this.rival && !this.rival.destroyed) this.driveRival(d);
    if (pv && car && this.swapCd <= 0) {
      const [px, pz] = PADS[this.padIdx];
      if ((pv.position.x - px) ** 2 + (pv.position.z - pz) ** 2 < 64) {
        const next = DRIVERS[(this.driverIdx + 1) % DRIVERS.length];
        (this.game as any).interact?.offer({
          id: 'driver-swap-pad', x: px, y: 1, z: pz, r: 8, priority: 5, vehicleOk: true,
          label: this.shoutOn ? `Swap to ${next.name} - ${next.tag} (shouting: short buff)` : `SWAP NOW to ${next.name} - ${next.tag} (shout gap: full buff)`,
          act: () => this.swapDriver(),
        });
      }
    }
    // 1 Hz relay check: shout clock, outrun / lost / bump proximity.
    this.acc += d;
    if (this.acc >= 1) {
      this.acc = 0;
      this.shoutT -= 1;
      if (this.shoutT <= 0) {
        this.shoutOn = !this.shoutOn;
        this.shoutT = this.shoutOn ? 3 : 2;
        if (car) this.applyDriver(car);
        this.game.hud.toast(this.shoutOn ? 'SHOUTING' : 'SHOUT GAP!', this.shoutOn ? 'Car holding speed' : 'Swap now for the full buff');
      }
      let dist = 1e9;
      if (this.rival && !this.rival.destroyed) {
        const pp = this.game.player.position;
        dist = Math.hypot(pp.x - this.rival.position.x, pp.z - this.rival.position.z);
      }
      if (dist > OUTRUN_M) { this.outrunT += 1; this.lostT = 0; } else { this.outrunT = Math.max(0, this.outrunT - 1); this.lostT = dist > LOST_M ? this.lostT + 1 : 0; }
      if (this.bumpCd <= 0 && dist < BUMP_M && dist > 0.1) this.onImpact(this.rival!, this.playerCar());
      const mins = Math.floor(this.timeLeft / 60), secs = Math.floor(this.timeLeft % 60);
      const dr = DRIVERS[this.driverIdx];
      this.setHud(`SWAP RELAY ${Math.floor(this.outrunT)}/${OUTRUN_NEED}s OUTRUN - swaps ${this.swaps}/2 - ${this.shoutOn ? 'SHOUTING' : 'GAP: SWAP NOW'} - ${dr.name} stamina ${Math.max(0, Math.round(this.stamina))} - ${mins}:${String(secs).padStart(2, '0')} - rival ${Math.round(dist)} m${this.lostT ? ` - LOST ${this.lostT}s` : ''}`);
      if (this.lostT >= LOST_NEED) { this.endRun(false, 'Lost the rival for 10 s'); return; }
      if (this.outrunT >= OUTRUN_NEED && this.swaps >= 2) { this.endRun(true, 'Banked'); return; }
      if (this.outrunT >= OUTRUN_NEED && this.swaps < 2 && !this.warned) {
        this.warned = true;
        this.game.hud.toast('ALMOST BANKED', 'Outrun done - but you need 2 driver swaps first');
      }
      if (dist > OUTRUN_M) this.blip.color = '#3cdc5a'; else this.blip.color = '#ff4444';
    }
    const [px, pz] = PADS[this.padIdx];
    this.blip.x = px; this.blip.z = pz;
    this.game.frameBlips.push(this.blip);
  }

  private updatePeds(d: number) {
    if (!this.peds.length) return;
    const car = this.playerCar();
    for (let i = 0; i < this.peds.length; i++) {
      const m = this.peds[i]; if (!m) continue;
      const follow = this.active && car && i < 2 && i === this.driverIdx;
      let tx = this.padHome[i][0], tz = this.padHome[i][1], moving = false;
      if (follow) { tx = car.position.x - 2.2; tz = car.position.z; moving = true; }
      const o = m.object;
      const dx = tx - o.position.x, dz = tz - o.position.z;
      const dist = Math.hypot(dx, dz);
      if (dist > 0.6) {
        const sp = moving ? 7 : 2.2;
        o.position.x += (dx / dist) * Math.min(dist, sp * d);
        o.position.z += (dz / dist) * Math.min(dist, sp * d);
        o.rotation.y = Math.atan2(dx, dz);
        if (!moving || m.current !== 'run') m.locomote(moving ? 7 : 2.2, 0.15);
      } else if (m.current !== 'idle') m.play('idle', 0.15);
      m.update(d);
    }
  }

  debug() {
    return { active: this.active, visible: this.group.visible, driver: DRIVERS[this.driverIdx].name, swaps: this.swaps, outrun: Math.floor(this.outrunT), stamina: Math.round(this.stamina), pad: this.padIdx, timeLeft: Math.max(0, Math.ceil(this.timeLeft)), wins: this.wins, rival: !!this.rival, peds: this.peds.length, shouting: this.shoutOn, pitCars: this.pitCars.length };
  }

  dispose() {
    this.disposed = true;
    if (this.active) this.active = false;
    this.restoreSpec();
    for (const v of [this.rival, this.relaySpawned ? this.relayCar : null]) {
      if (v && !v.destroyed && this.game.player.vehicle !== v) {
        try { v.input.throttle = 0; v.input.steer = 0; v.input.handbrake = true; this.game.removeVehicle(v); } catch { /* gone */ }
      }
    }
    for (const v of this.pitCars) {
      if (v && !v.destroyed && this.game.player.vehicle !== v) {
        try { v.input.handbrake = true; this.game.removeVehicle(v); } catch { /* gone */ }
      }
    }
    this.pitCars.length = 0;
    this.rival = null; this.relayCar = null;
    for (const m of this.peds) { try { this.group.remove(m.object); } catch { /* gone */ } }
    this.peds.length = 0;
    this.startRing?.remove(); this.beam?.remove(); this.laneMark?.remove();
    for (const h of this.padRings) h.remove();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry?.dispose(); });
    this.hud?.remove();
    delete (this.game as any).driverSwapRelay;
  }
}

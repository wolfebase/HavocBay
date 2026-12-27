import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';
import { Driver } from '../ai/Driver';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';

const CX = 41, CZ = -164;
const NEAR = 300;
const OPEN_H = 10, CLOSE_H = 22;
const RUN_TIME = 240;
const PAD_R = 9;
const COP_BONUS_R = 25;
const CATCH_SECONDS = 8;
const PADS: ReadonlyArray<{ x: number; z: number }> = [
  { x: 82, z: -164 },
  { x: 82, z: -82 },
  { x: 41, z: -82 },
  { x: 0, z: -82 },
  { x: 0, z: -164 },
];

export class TwoDriversOneHeat implements System {
  static anchor = { x: CX, z: CZ, r: 140 };
  private group = new THREE.Group();
  private geos: THREE.BufferGeometry[] = [];
  private startRing!: InstHandle;
  private startBeam!: InstHandle;
  private padRings: InstHandle[] = [];
  private padBeam!: InstHandle;
  private blip: Blip = { x: PADS[0].x, z: PADS[0].z, color: '#ffd23f', size: 10 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;

  private active = false;
  private fallback = false;
  private carA: Vehicle | null = null;
  private carB: Vehicle | null = null;
  private copCar: Vehicle | null = null;
  private minaCar: Vehicle | null = null;
  private minaDriver: Driver | null = null;
  private copDriver: Driver | null = null;
  private fallbackCars: THREE.Group[] = [];
  private padIndex = 0;
  private swaps = 0;
  private caught = 0;
  private runT = 0;
  private exposure = 0;
  private immunity = 0;
  private wantedDriver: 'player' | 'mina' = 'player';
  private acc = 0;
  private pulse = 0;
  private lastShownPad = -1;
  private minaGoalVec = new THREE.Vector3();
  private copGoalVec = new THREE.Vector3();
  private tmpVec = new THREE.Vector3();

  constructor(private game: Game) {
    (game as any).twoDriversOneHeat = this;
    this.group.name = 'two-drivers-one-heat';
    this.game.gfx.scene.add(this.group);
    this.build();
    this.startRing = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 5, color: 0xffd23f, owner: this.group });
    this.startBeam = inst.add('beam', { x: CX, y: 0, z: CZ, sy: 26, color: 0xffd23f, owner: this.group });
    this.padBeam = inst.add('beam', { x: PADS[0].x, y: 0, z: PADS[0].z, sy: 20, color: 0x3cdc5a, owner: this.group });
    for (let i = 0; i < PADS.length; i++) {
      this.padRings.push(inst.add('ring', { x: PADS[i].x, y: 0.06, z: PADS[i].z, scale: 4.5, color: 0x4477ff, owner: this.group }));
    }
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.endRun(false, 'You went down mid-run'); });
  }

  busy(): boolean { return this.active; }

  private build() {
    const parts: THREE.BufferGeometry[] = [];
    const tint = (g: THREE.BufferGeometry, hex: number) => {
      const c = new THREE.Color(hex);
      const n = g.getAttribute('position').count;
      const arr = new Float32Array(n * 3);
      for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
      g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
      return g;
    };
    const box = (w: number, h: number, d: number, x: number, y: number, z: number, hex: number) => {
      const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
      g.translate(x, y, z);
      parts.push(tint(g, hex));
    };
    box(5.4, 1.05, 1.2, CX, 0.53, CZ - 9, 0x8a5a3a);
    box(5.8, 0.16, 1.5, CX, 1.13, CZ - 9, 0x3a2c1c);
    box(4.6, 0.5, 0.9, CX, 1.45, CZ - 9, 0x1c1c22);
    box(0.12, 3.6, 0.12, CX - 2.6, 1.8, CZ - 10, 0x555a63);
    box(0.12, 3.6, 0.12, CX + 2.6, 1.8, CZ - 10, 0x555a63);
    box(5.2, 0.9, 0.08, CX, 3.3, CZ - 10, 0xb030ff);
    box(0.14, 3.4, 0.14, CX - 4.4, 1.7, CZ - 8, 0x555a63);
    box(0.18, 0.18, 0.18, CX - 4.4, 3.5, CZ - 8, 0xffd23f);
    box(0.14, 3.4, 0.14, CX + 4.4, 1.7, CZ - 8, 0x555a63);
    box(0.18, 0.18, 0.18, CX + 4.4, 3.5, CZ - 8, 0xffd23f);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      this.geos.push(geo);
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.8 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
  }

  private makeFallbackCar(color: number, x: number, z: number, yaw: number): THREE.Group {
    const parts: THREE.BufferGeometry[] = [];
    const body = new THREE.BoxGeometry(1.9, 0.55, 4.2).toNonIndexed(); body.translate(0, 0.55, 0); parts.push(body);
    const cabin = new THREE.BoxGeometry(1.6, 0.5, 2.0).toNonIndexed(); cabin.translate(0, 1.05, -0.3); parts.push(cabin);
    const geo = mergeGeometries(parts, false);
    if (!geo) return new THREE.Group();
    this.geos.push(geo);
    const g = new THREE.Group();
    const mesh = new THREE.Mesh(geo, mats.std({ color, roughness: 0.4, metalness: 0.5 }));
    mesh.castShadow = false;
    g.add(mesh);
    g.position.set(x, 0, z);
    g.rotation.y = yaw;
    g.visible = false;
    this.group.add(g);
    this.fallbackCars.push(g);
    return g;
  }

  private spawnRun() {
    const sv = (this.game as any).spawnVehicle;
    if (typeof sv !== 'function') {
      this.fallback = true;
      this.makeFallbackCar(0xd23c3c, CX - 11, CZ, Math.PI / 2);
      this.makeFallbackCar(0x2a9db8, CX + 11, CZ, Math.PI / 2);
      this.makeFallbackCar(0x222226, CX, CZ + 24, Math.PI);
      this.fallbackCars.forEach((c) => { c.visible = true; });
      return;
    }
    this.fallback = false;
    const kindA = 'muscle' in VEHICLE_SPECS ? 'muscle' : 'sedan';
    try {
      this.carA = sv.call(this.game, kindA, new THREE.Vector3(CX - 11, 0.9, CZ), Math.PI / 2, 0xd23c3c);
      this.carB = sv.call(this.game, 'sedan', new THREE.Vector3(CX + 11, 0.9, CZ), Math.PI / 2, 0x2a9db8);
      this.copCar = sv.call(this.game, 'police', new THREE.Vector3(CX, 0.9, CZ + 24), Math.PI);
    } catch {
      this.carA = null; this.carB = null; this.copCar = null;
      this.fallback = true;
      this.makeFallbackCar(0xd23c3c, CX - 11, CZ, Math.PI / 2);
      this.makeFallbackCar(0x2a9db8, CX + 11, CZ, Math.PI / 2);
      this.makeFallbackCar(0x222226, CX, CZ + 24, Math.PI);
      this.fallbackCars.forEach((c) => { c.visible = true; });
      return;
    }
    if (this.carA) this.carA.input.handbrake = true;
    if (this.carB) { this.carB.driver = 'ai'; this.carB.input.handbrake = true; this.minaCar = this.carB; this.minaDriver = new Driver(this.carB); this.minaDriver.cruise = 15; this.minaDriver.aggression = 0.35; this.minaDriver.lane = 2.2; this.minaDriver.goal = this.minaGoalVec.set(PADS[0].x, 0, PADS[0].z); }
    if (this.copCar) { this.copCar.driver = 'ai'; this.copCar.siren = true; this.copDriver = new Driver(this.copCar); this.copDriver.cruise = 24; this.copDriver.aggression = 0.6; this.copDriver.lane = 2.2; }
  }

  start() {
    if (this.active || this.disposed) return;
    const tod = this.game.gfx.timeOfDay;
    if (tod < OPEN_H || tod >= CLOSE_H) { this.game.hud.toast('TWO DRIVERS', `Open ${OPEN_H}:00 to ${CLOSE_H}:00`); return; }
    this.spawnRun();
    this.active = true;
    this.padIndex = 0; this.swaps = 0; this.caught = 0;
    this.runT = RUN_TIME; this.exposure = 0; this.immunity = 0;
    this.wantedDriver = 'player';
    this.lastShownPad = -1;
    try { this.game.wanted?.addHeat(15); } catch { /* wanted unavailable */ }
    if (!this.fallback && this.carA && this.game.player.vehicle !== this.carA && this.game.player.vehicle !== this.carB) {
      try { if (this.game.player.vehicle) this.game.player.exit(); this.game.player.enter(this.carA); } catch { /* keep running on foot */ }
    }
    this.game.bus.emit('mission', { kind: 'start', id: 'two-drivers-one-heat', text: 'Two Drivers, One Heat' });
    this.game.hud.toast('TWO DRIVERS, ONE HEAT', 'Heat follows the driver - swap before the siren');
  }

  stop() { if (this.active) this.endRun(false, 'Run called off'); }

  private endRun(ok: boolean, why: string) {
    if (!this.active) return;
    this.active = false;
    this.game.bus.emit('mission', { kind: ok ? 'pass' : 'fail', id: 'two-drivers-one-heat' });
    if (ok) this.game.hud.toast('GIG BANKED', why);
    else this.game.hud.toast('RUN OVER', why);
    this.setHud('');
    this.cleanupCars();
    for (const h of this.padRings) h.setColor(0x4477ff);
    this.padBeam.setVisible(false);
  }

  private cleanupCars() {
    const p = this.game.player;
    if (p.vehicle === this.carA || p.vehicle === this.carB || p.vehicle === this.copCar) {
      try { p.exit(); } catch { /* already out */ }
    }
    for (const v of [this.carA, this.carB, this.copCar]) {
      if (v && !v.destroyed && this.game.vehicles.includes(v)) {
        try { this.game.removeVehicle(v); } catch { /* already gone */ }
      }
    }
    this.carA = null; this.carB = null; this.copCar = null;
    this.minaCar = null; this.minaDriver = null; this.copDriver = null;
    this.fallbackCars.forEach((c) => { c.visible = false; });
  }

  private copDist(): number {
    if (this.fallback && this.fallbackCars.length >= 3) {
      const c = this.fallbackCars[2].position, p = this.game.player.position;
      return Math.hypot(p.x - c.x, p.z - c.z);
    }
    if (this.copCar && !this.copCar.destroyed) return this.copCar.position.distanceTo(this.game.player.position);
    return 9999;
  }

  private doSwap() {
    if (!this.active || this.padIndex >= PADS.length) return;
    const p = this.game.player;
    if (!this.fallback && this.carA && this.carB) {
      let newPlayerCar: Vehicle | null = null;
      let minaCar: Vehicle | null = null;
      if (p.vehicle === this.carA) { newPlayerCar = this.carB; minaCar = this.carA; }
      else if (p.vehicle === this.carB) { newPlayerCar = this.carA; minaCar = this.carB; }
      else { newPlayerCar = this.carA; minaCar = this.carB; }
      if (newPlayerCar && minaCar) {
        if (p.vehicle) { try { p.exit(); } catch { /* keep going */ } }
        minaCar.driver = 'ai';
        minaCar.input.handbrake = false;
        this.minaCar = minaCar;
        this.minaDriver = new Driver(minaCar);
        this.minaDriver.cruise = 15; this.minaDriver.aggression = 0.35; this.minaDriver.lane = 2.2;
        const next = PADS[Math.min(this.padIndex + 1, PADS.length - 1)];
        this.minaDriver.goal = this.minaGoalVec.set(next.x, 0, next.z);
        try { p.enter(newPlayerCar); } catch { /* Mina still gets her car */ }
      }
    }
    const hot = this.copDist() <= COP_BONUS_R;
    const pay = hot ? PAY.job : PAY.petty;
    this.game.bus.emit('cash', { amount: pay, reason: hot ? 'close swap' : 'handover swap' });
    this.game.hud.toast(hot ? 'CLOSE SWAP' : 'DRIVERS SWAPPED', `+${pay} dollars - heat now follows ${this.wantedDriver === 'player' ? 'MINA' : 'YOU'}`);
    this.wantedDriver = this.wantedDriver === 'player' ? 'mina' : 'player';
    this.swaps++;
    this.exposure = 0;
    this.padIndex++;
    if (this.padIndex >= PADS.length) {
      const clean = this.caught === 0;
      if (clean) this.game.bus.emit('cash', { amount: PAY.gig, reason: 'two drivers gig' });
      this.endRun(true, clean ? `All 5 swaps clean - gig paid ${PAY.gig} dollars` : `All 5 swaps - gig lost to ${this.caught} catch${this.caught === 1 ? '' : 'es'}`);
    }
  }

  private heatCheck() {
    if (!this.active) return;
    const drivingWanted = !this.fallback && !!this.game.player.vehicle && this.wantedDriver === 'player';
    if (drivingWanted && this.copDist() < 45 && this.immunity <= 0) {
      this.exposure++;
      if (this.exposure >= CATCH_SECONDS) {
        this.exposure = 0; this.immunity = 5; this.caught++;
        this.runT = Math.max(0, this.runT - 10);
        try { this.game.wanted?.addHeat(25); } catch { /* wanted unavailable */ }
        this.game.hud.toast('CAUGHT WANTED', '10 seconds lost - 25 heat added');
        this.game.bus.emit('crime', { kind: 'driving-wanted', heat: 0, position: this.tmpVec.set(this.game.player.position.x, 1, this.game.player.position.z) });
      }
    } else if (this.exposure > 0) {
      this.exposure--;
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const near = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < NEAR * NEAR;
    this.group.visible = near;
    if (!near && !this.active) { this.setHud(''); return; }
    const tod = this.game.gfx.timeOfDay;
    const open = tod >= OPEN_H && tod < CLOSE_H;
    const p = this.game.player.position;
    const interact = (this.game as any).interact;
    if (!this.active && open && !this.game.dead && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 81 && interact?.offer) {
      interact.offer({
        id: 'two-drivers-start', x: CX, y: 1, z: CZ, r: 9, priority: 3, vehicleOk: true,
        label: `Two Drivers, One Heat - 4 minute swap run - ${PAY.gig} dollars`,
        act: () => this.start(),
      });
    }
    if (!this.active) { this.setHud(''); return; }
    this.pulse += dt;
    this.immunity = Math.max(0, this.immunity - dt);
    this.runT -= dt;
    if (this.runT <= 0) { this.endRun(false, 'Clock ran out before all 5 swaps'); return; }
    const pad = PADS[this.padIndex];
    this.blip.x = pad.x; this.blip.z = pad.z;
    this.game.frameBlips.push(this.blip);
    const atPad = (p.x - pad.x) ** 2 + (p.z - pad.z) ** 2 < PAD_R * PAD_R
      || (!!this.game.player.vehicle && (this.game.player.vehicle.position.x - pad.x) ** 2 + (this.game.player.vehicle.position.z - pad.z) ** 2 < PAD_R * PAD_R);
    if (this.lastShownPad !== this.padIndex) {
      this.lastShownPad = this.padIndex;
      for (let i = 0; i < this.padRings.length; i++) {
        this.padRings[i].setColor(i < this.padIndex ? 0x3cdc5a : i === this.padIndex ? 0xffd23f : 0x4477ff);
      }
      this.padBeam.set(pad.x, 0, pad.z, 20);
      this.padBeam.setVisible(true);
    }
    this.padRings[this.padIndex].set(pad.x, 0.06, pad.z, 4.5 + Math.sin(this.pulse * 5) * 0.5);
    if (atPad && interact?.offer) {
      interact.offer({
        id: 'two-drivers-swap', x: pad.x, y: 1, z: pad.z, r: PAD_R, priority: 4, vehicleOk: true,
        label: `Swap drivers - ${this.copDist() <= COP_BONUS_R ? `cop close: ${PAY.job}` : `${PAY.petty}`} dollars`,
        act: () => this.doSwap(),
      });
    }
    const mins = Math.floor(this.runT / 60), secs = Math.floor(this.runT % 60);
    const who = this.wantedDriver === 'player' ? 'YOU' : 'MINA';
    this.setHud(`TWO DRIVERS ${this.swaps}/5 - ${mins}:${secs < 10 ? '0' : ''}${secs} - WANTED: ${who} - COP ${Math.round(this.copDist())}m${this.exposure > 0 ? ` - EXPOSED ${this.exposure}s` : ''}`);
    this.acc += dt;
    if (this.acc >= 1) { this.acc = 0; this.heatCheck(); }
  }

  fixedUpdate(dt: number) {
    if (!this.active || this.fallback || this.disposed) return;
    if (this.minaDriver && this.minaCar && !this.minaCar.destroyed && this.minaCar.driver === 'ai') {
      this.minaDriver.update(dt, this.game.vehicles);
    }
    if (this.copDriver && this.copCar && !this.copCar.destroyed) {
      const target = this.wantedDriver === 'player'
        ? (this.game.player.vehicle?.position ?? this.game.player.position)
        : (this.minaCar?.position ?? this.game.player.position);
      this.copDriver.goal = this.copGoalVec.set(target.x, 0, target.z);
      this.copDriver.update(dt, this.game.vehicles);
    }
  }

  debug() {
    return {
      active: this.active,
      visible: this.group.visible,
      pad: this.padIndex, swaps: this.swaps, caught: this.caught,
      wantedDriver: this.wantedDriver, timeLeft: Math.max(0, this.runT),
      copDist: Math.round(this.copDist()), fallback: this.fallback,
      cars: [this.carA, this.carB, this.copCar].filter(Boolean).length,
    };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    try { this.cleanupCars(); } catch { /* teardown best effort */ }
    this.startRing?.remove(); this.startBeam?.remove(); this.padBeam?.remove();
    for (const h of this.padRings) h?.remove();
    this.hud?.remove();
    this.game.gfx.scene.remove(this.group);
    for (const g of this.geos) g.dispose();
    delete (this.game as any).twoDriversOneHeat;
  }
}

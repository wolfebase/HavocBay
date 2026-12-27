/**
 * S2398 - Pothole Rodeo: the road is not flat, ride it anyway.
 * Flat dirt lot at (916, -290), ground y 1.3, open 10:00-21:00. Hitting a
 * pothole over 8 m/s launches the car - speed and entry angle are the whole
 * game. Land inside a ring to bank PAY.petty, double for a clean landing
 * (no wheel over a pothole). 8 rings pays PAY.job, with 3 airtime bonuses
 * PAY.score. A crash costs PAY.petty and ends the run. 4 minutes.
 * Show spot: 898,3.3,-308,11,916,2.8,-290.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge, takeUpTo } from '../core/Wallet';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = 916, CZ = -290;
const GROUND = 1.3;
const NEAR = 300;
const DURATION = 240;
const OPEN_H = 10, CLOSE_H = 21;
const ACCENT = 0xffc832;
const LAUNCH_SPEED = 8;
const RING_R = 2.2, RING_HIT = 1.9, POT_R = 1.35;
const START_X = 908, START_Z = -303;

const _m = new THREE.Matrix4();
const _c = new THREE.Color();

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.attributes.position.count;
  const arr = new Float32Array(n * 3);
  const c = new THREE.Color(hex);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return g;
}

export class PotholeRodeo implements System {
  static anchor = { x: CX, z: CZ, r: 80 };

  private group = new THREE.Group();
  private myGeos: THREE.BufferGeometry[] = [];
  private startRing!: InstHandle;
  private potholes!: InstBatch;
  private rings!: InstBatch;
  private potPos: { x: number; z: number; cd: number }[] = [];
  private ringPos: { x: number; z: number }[] = [];
  private spotters: CharacterModel[] = [];
  private blip: Blip = { x: CX, z: CZ, color: '#ffc832', size: 10 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private car: Vehicle | null = null;
  private timeLeft = 0;
  private ringsBanked = 0;
  private airtimeBonuses = 0;
  private airborne = false;
  private airTime = 0;
  private launched = false;
  private launchCd = 0;
  private ringFlash = -1;
  private ringFlashT = 0;

  constructor(private game: Game) {
    (game as any).potholeRodeo = this;
    this.group.name = 'pothole-rodeo';
    this.game.gfx.scene.add(this.group);
    this.buildLot();
    this.buildDressing();
    this.buildMarkers();
    this.buildSpotters();
    this.startRing = inst.add('ring', { x: START_X, y: GROUND + 0.06, z: START_Z, scale: 3, color: ACCENT, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('impact', (e) => {
      if (this.disposed || !this.active || e.vehicle !== this.car || !e.vehicle || e.force < e.vehicle.spec.mass * 60) return;
      const lost = takeUpTo(this.game, PAY.petty, 'pothole rodeo crash');
      this.game.hud.toast('CRASHED!', lost > 0 ? `${lost} dollars wrecked` : 'Wrecked - run over');
      this.endRun(false, 'crashed');
    });
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.endRun(false, 'wiped out'); });
  }

  private buildLot() {
    const parts: THREE.BufferGeometry[] = [];
    const slab = tint(new THREE.BoxGeometry(40, 0.12, 30).toNonIndexed(), 0x8a6a45);
    slab.translate(CX, GROUND - 0.02, CZ);
    parts.push(slab);
    for (const dz of [-14.4, 14.4]) {
      const edge = tint(new THREE.BoxGeometry(40, 0.04, 0.35).toNonIndexed(), 0xd8c9a0);
      edge.translate(CX, GROUND + 0.03, CZ + dz);
      parts.push(edge);
    }
    for (const dx of [-19.4, 19.4]) {
      const edge = tint(new THREE.BoxGeometry(0.35, 0.04, 30).toNonIndexed(), 0xd8c9a0);
      edge.translate(CX + dx, GROUND + 0.03, CZ);
      parts.push(edge);
    }
    // Worn dirt patches so the lot reads as churned earth, not a flat plate.
    const patchCols = [0x7a5c38, 0x9c7d52, 0x6e5130, 0xa88a5e];
    for (let i = 0; i < 14; i++) {
      const w = 3 + (i % 4), d = 2 + (i % 3);
      const p = tint(new THREE.BoxGeometry(w, 0.03, d).toNonIndexed(), patchCols[i % patchCols.length]);
      p.translate(CX - 16 + (i * 5.3) % 32, GROUND + 0.02, CZ - 12 + (i * 3.7) % 24);
      parts.push(p);
    }
    // Curbs just off the driving area, on the north and south edges.
    for (const dz of [-15.6, 15.6]) {
      const curb = tint(new THREE.BoxGeometry(40, 0.3, 0.6).toNonIndexed(), 0x9aa0a8);
      curb.translate(CX, GROUND + 0.13, CZ + dz);
      parts.push(curb);
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.myGeos.push(geo);
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.97 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
  }

  private buildDressing() {
    props.add(this.group, 'stall', { x: 902, y: GROUND, z: -303, rotY: Math.PI / 2, text: 'POTHOLE\nRODEO', color: ACCENT });
    props.add(this.group, 'cones', { x: 900, y: GROUND, z: -282, rotY: Math.PI / 2, color: 0xff5a1f });
    props.add(this.group, 'cones', { x: 932, y: GROUND, z: -298, rotY: -Math.PI / 2, color: 0xff5a1f });
    props.add(this.group, 'lamp', { x: 898, y: GROUND, z: -278, color: ACCENT });
    props.add(this.group, 'lamp', { x: 934, y: GROUND, z: -302, color: ACCENT });
    props.add(this.group, 'floodlight', { x: 898, y: GROUND, z: -302, rotY: Math.PI / 2, color: ACCENT });
    props.add(this.group, 'floodlight', { x: 934, y: GROUND, z: -278, rotY: -Math.PI / 2, color: ACCENT });
    props.add(this.group, 'crates', { x: 900, y: GROUND, z: -296, rotY: 0.4, color: 0xb0893a });
    props.add(this.group, 'barrels', { x: 933, y: GROUND, z: -291, rotY: -0.3, color: 0x3a7d5a });
    props.add(this.group, 'neon', { x: 902, y: GROUND + 4.2, z: -305.5, text: 'RODEO', color: ACCENT });
  }

  private buildMarkers() {
    this.potPos = [
      { x: 904, z: -300, cd: 0 }, { x: 912, z: -302, cd: 0 }, { x: 920, z: -299, cd: 0 }, { x: 928, z: -302, cd: 0 },
      { x: 904, z: -294, cd: 0 }, { x: 913, z: -292, cd: 0 }, { x: 921, z: -294, cd: 0 }, { x: 929, z: -292, cd: 0 },
      { x: 906, z: -286, cd: 0 }, { x: 914, z: -284, cd: 0 }, { x: 922, z: -286, cd: 0 }, { x: 930, z: -284, cd: 0 },
    ];
    this.ringPos = [
      { x: 908, z: -296 }, { x: 917, z: -298 }, { x: 926, z: -296 },
      { x: 910, z: -290 }, { x: 919, z: -288 }, { x: 928, z: -289 },
    ];
    this.potholes = inst.batch('disc', this.potPos.length, { owner: this.group, base: new THREE.Matrix4().makeScale(POT_R, 1, POT_R), color: 0x17130e });
    for (let i = 0; i < this.potPos.length; i++) {
      _m.makeTranslation(this.potPos[i].x, GROUND + 0.07, this.potPos[i].z);
      this.potholes.setMatrixAt(i, _m);
    }
    this.rings = inst.batch('ring', this.ringPos.length, { owner: this.group, base: new THREE.Matrix4().makeScale(RING_R, 1, RING_R), color: 0xffd23f });
    for (let i = 0; i < this.ringPos.length; i++) {
      _m.makeTranslation(this.ringPos[i].x, GROUND + 0.06, this.ringPos[i].z);
      this.rings.setMatrixAt(i, _m);
    }
  }

  private buildSpotters() {
    const spots: [number, number, number][] = [
      [901, -298, Math.PI / 2], [931, -295, -Math.PI / 2], [904, -280, Math.PI / 2], [928, -279, -Math.PI / 2],
    ];
    for (let i = 0; i < spots.length; i++) {
      const m = new CharacterModel(MODELS[i % 2 ? 'woman' : 'man']);
      m.applyLook(randomLook('worker', i % 2 === 1, () => 0.2 + i * 0.13));
      m.object.position.set(spots[i][0], GROUND, spots[i][1]);
      m.object.rotation.y = spots[i][2];
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.group.add(m.object);
      this.spotters.push(m);
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private isOpen(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= OPEN_H && h < CLOSE_H;
  }

  private start() {
    if (this.active || this.disposed) return;
    if (!this.isOpen()) { this.game.hud.toast('CLOSED', 'Pothole Rodeo opens 10:00-21:00'); return; }
    if (!charge(this.game, PAY.petty, 'pothole rodeo entry')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars entry`);
      return;
    }
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) {
      try { this.game.removeVehicle(this.car); } catch { /* already gone */ }
    }
    const kind = 'sports' in VEHICLE_SPECS ? 'sports' : 'sedan';
    this.car = this.game.spawnVehicle(kind, new THREE.Vector3(START_X, GROUND + 0.9, START_Z), Math.PI / 2, 0xffc832);
    try { this.game.player.enter(this.car); } catch { /* player gets in by hand */ }
    this.active = true;
    this.timeLeft = DURATION;
    this.ringsBanked = 0;
    this.airtimeBonuses = 0;
    this.airborne = false; this.airTime = 0; this.launched = false;
    this.launchCd = 0; this.ringFlash = -1; this.ringFlashT = 0;
    for (const p of this.potPos) p.cd = 0;
    for (let i = 0; i < this.ringPos.length; i++) this.rings.setColorAt(i, _c.setHex(0xffd23f));
    this.game.bus.emit('mission', { kind: 'start', id: 'pothole-rodeo', text: 'Launch off potholes and land in rings' });
    this.game.hud.toast('POTHOLE RODEO', 'Hit a pothole fast - land in a ring, clean pays double');
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/success_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
  }

  private endRun(paid: boolean, reason: string) {
    if (!this.active) return;
    this.active = false;
    this.airborne = false; this.launched = false;
    this.setHud('');
    if (paid) {
      this.game.bus.emit('mission', { kind: 'pass', id: 'pothole-rodeo' });
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'pothole-rodeo' });
      this.game.hud.toast('RODEO OVER', reason);
    }
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) {
      try { this.game.removeVehicle(this.car); } catch { /* already gone */ }
    }
    this.car = this.game.player.vehicle ?? null;
  }

  private complete() {
    const bonus = this.airtimeBonuses >= 3 ? PAY.score : PAY.job;
    this.game.bus.emit('cash', { amount: bonus, reason: 'pothole rodeo finish' });
    this.game.hud.toast('RODEO CHAMPION!', `8 rings - +${bonus} dollars bonus`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/success_001.ogg', { volume: 0.6 }); } catch { /* optional */ }
    this.endRun(true, '');
  }

  private launch(v: Vehicle, px: number, pz: number) {
    let lv: ReturnType<typeof v.body.linvel>;
    try { lv = v.body.linvel(); } catch { return; }
    const spd = Math.hypot(lv.x, lv.z);
    if (spd < LAUNCH_SPEED) return;
    const hx = lv.x / spd, hz = lv.z / spd;
    // Entry angle: steering / lateral offset against the travel line sets the sideways drift.
    const drift = Math.max(-1, Math.min(1, v.input.steer));
    const pxn = -hz * drift, pzn = hx * drift;
    const mass = v.spec.mass;
    const up = mass * (7 + spd * 0.45);
    const side = mass * 2.2 * drift;
    try {
      v.body.applyImpulse({ x: hx * mass * 1.5 + pxn * side, y: up, z: hz * mass * 1.5 + pzn * side }, true);
    } catch { return; }
    this.launched = true;
    this.airTime = 0;
    this.launchCd = 1.1;
    this.game.hud.toast('AIRBORNE!', 'Steer for a ring');
    try { (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/impactSoft_medium_001.ogg', { volume: 0.55 }); } catch { /* optional */ }
  }

  private land(v: Vehicle, px: number, pz: number) {
    const wasLaunched = this.launched;
    const air = this.airTime;
    this.launched = false;
    if (!wasLaunched) return;
    let hit = -1;
    for (let i = 0; i < this.ringPos.length; i++) {
      const dx = px - this.ringPos[i].x, dz = pz - this.ringPos[i].z;
      if (dx * dx + dz * dz < RING_HIT * RING_HIT) { hit = i; break; }
    }
    if (hit < 0) {
      this.game.hud.toast('SHORT!', `Air ${air.toFixed(1)}s - no ring`);
      return;
    }
    let clean = true;
    for (const p of this.potPos) {
      const dx = px - p.x, dz = pz - p.z;
      if (dx * dx + dz * dz < POT_R * POT_R) { clean = false; break; }
    }
    const bonus = air >= 0.8;
    if (bonus) this.airtimeBonuses++;
    this.ringsBanked++;
    this.ringFlash = hit; this.ringFlashT = 1.6;
    this.rings.setColorAt(hit, _c.setHex(0x3cdc5a));
    const pay = clean ? PAY.petty * 2 : PAY.petty;
    this.game.bus.emit('cash', { amount: pay, reason: clean ? 'clean pothole landing' : 'pothole landing' });
    this.game.hud.toast(clean ? 'CLEAN LANDING!' : 'RING!', `+${pay} dollars${bonus ? ' - airtime bonus' : ''} - ${this.ringsBanked}/8 rings`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/blip_001.ogg', { volume: 0.55 }); } catch { /* optional */ }
    if (this.ringsBanked >= 8) this.complete();
  }

  update(dt: number) {
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) return;
    this.startRing.set(START_X, GROUND + 0.06, START_Z, this.active ? 3.6 : 3 + Math.sin(this.game.time * 2.4) * 0.3);
    this.startRing.setVisible(true);
    this.game.frameBlips.push(this.blip);
    if (dx * dx + dz * dz < 120 * 120) for (const m of this.spotters) m.update(dt);

    const p = this.game.player.position;
    if (!this.active) {
      const atStall = (p.x - 902) ** 2 + (p.z + 303) ** 2 < 42 && !this.game.dead;
      this.setHud(atStall ? (this.isOpen() ? `POTHOLE RODEO - ${PAY.petty} dollars entry` : 'POTHOLE RODEO - opens 10:00') : '');
      const interact = (this.game as any).interact;
      if (atStall && this.isOpen() && interact && typeof interact.offer === 'function') {
        interact.offer({
          id: 'pothole-rodeo-start', x: 902, y: GROUND + 1, z: -303, r: 6, priority: 3,
          label: `Pothole Rodeo - ${PAY.petty} dollars entry`, vehicleOk: true,
          act: () => this.start(),
        });
      }
      return;
    }

    this.timeLeft -= d;
    if (this.timeLeft <= 0) { this.endRun(false, 'Time up'); return; }
    const v = this.game.player.vehicle;
    if (!v || v.destroyed || v !== this.car) { this.endRun(false, 'Car left'); return; }

    this.launchCd -= d;
    for (const pot of this.potPos) if (pot.cd > 0) pot.cd -= d;
    if (this.ringFlash >= 0) {
      this.ringFlashT -= d;
      if (this.ringFlashT <= 0) {
        this.rings.setColorAt(this.ringFlash, _c.setHex(0xffd23f));
        this.ringFlash = -1;
      }
    }

    let vy = 0, bodyY = 0;
    try { vy = v.body.linvel().y; bodyY = v.body.translation().y; } catch { return; }
    const px = v.position.x, pz = v.position.z;
    const up = bodyY > GROUND + 1.45;
    if (up && !this.airborne) { this.airborne = true; this.airTime = 0; }
    if (this.airborne) {
      this.airTime += d;
      if (!up && vy <= 1) { this.airborne = false; this.land(v, px, pz); if (!this.active) return; }
    } else if (!this.airborne && this.launchCd <= 0 && Math.abs(v.speed) > LAUNCH_SPEED) {
      for (const pot of this.potPos) {
        if (pot.cd > 0) continue;
        const ddx = px - pot.x, ddz = pz - pot.z;
        if (ddx * ddx + ddz * ddz < POT_R * POT_R) {
          pot.cd = 1.0;
          this.launch(v, px, pz);
          break;
        }
      }
    }
    this.setHud(`RINGS ${this.ringsBanked}/8 - Airtime ${this.airtimeBonuses} - ${Math.ceil(this.timeLeft)}s`);
  }

  busy(): boolean { return this.active; }

  debug() {
    return {
      active: this.active, visible: this.group.visible, rings: this.ringsBanked,
      airtimeBonuses: this.airtimeBonuses, timeLeft: Math.round(this.timeLeft),
      open: this.isOpen(), potholes: this.potPos.length, ringCount: this.ringPos.length,
    };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.setHud('');
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) {
      try { this.game.removeVehicle(this.car); } catch { /* already gone */ }
    }
    this.car = null;
    this.startRing?.remove();
    this.potholes?.dispose();
    this.rings?.dispose();
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    this.hud?.remove();
    delete (this.game as any).potholeRodeo;
  }
}

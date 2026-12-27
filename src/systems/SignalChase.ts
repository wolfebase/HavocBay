import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';

const CX = 12, CZ = 348, NEAR = 300; // start moved 12 m east and 20 m south of the old (0, 328): x 12 m off the x = 0 road, z 20 m off the z = 328 road
const RUN_S = 240, CYCLE = 12, GREEN_END = 5, AMBER_END = 7, SCAN_S = 3, SCAN_COST = 10;
// The lights stay over the x = 0 road (the course) but their legs stand on the sidewalks at x = +/-10.2.
const LIGHTS: { x: number; z: number }[] = [
  { x: 0, z: 308 }, { x: 0, z: 288 }, { x: 0, z: 268 },
  { x: 0, z: 248 }, { x: 0, z: 228 }, { x: 0, z: 208 },
];
const tint = (g: THREE.BufferGeometry, hex: number) => {
  const c = new THREE.Color(hex);
  const n = g.attributes.position.count;
  const arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return g;
};
const box = (w: number, h: number, d: number, x: number, y: number, z: number, hex: number) => {
  const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
  g.translate(x, y, z);
  return tint(g, hex);
};
type Phase = 0 | 1 | 2; // 0 green, 1 amber, 2 red
const PHASE_HEX = [0x22dd55, 0xffcc22, 0xff3333];

export class SignalChase implements System {
  static anchor = { x: CX, z: CZ, r: 140 };
  private group = new THREE.Group();
  private arch: THREE.Object3D | null = null;
  private myGeos: THREE.BufferGeometry[] = [];
  private lampMats: THREE.MeshStandardMaterial[] = [];
  private lamps: THREE.Mesh[] = [];
  private lampGeo: THREE.BufferGeometry;
  private lastPhase: Phase[] = LIGHTS.map(() => -1 as Phase);
  private lightsBatch: InstBatch;
  private blip: Blip = { x: CX, z: CZ, color: '#ff3333', size: 10 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private idx = 0;
  private elapsed = 0;
  private timeLeft = RUN_S;
  private scans = 0;
  private greens = 0;
  private reds = 0;
  private scanT = 0;
  private scanAcc = 0;
  private cops: Vehicle[] = [];
  private loanCar: Vehicle | null = null;
  private fallbackCars: THREE.Mesh[] = [];

  constructor(private game: Game) {
    (game as any).signalChase = this;
    this.group.name = 'signal-chase';
    this.group.userData.noBatch = true;
    this.game.gfx.scene.add(this.group);
    this.lampGeo = new THREE.BoxGeometry(0.55, 0.55, 0.35);
    this.myGeos.push(this.lampGeo);
    this.build();
    this.lightsBatch = inst.batch('ring', LIGHTS.length, { owner: this.group, base: new THREE.Matrix4().makeScale(5, 5, 5) });
    const m = new THREE.Matrix4();
    for (let i = 0; i < LIGHTS.length; i++) {
      m.makeTranslation(LIGHTS[i].x, 0.05, LIGHTS[i].z);
      this.lightsBatch.setMatrixAt(i, m);
      this.lightsBatch.setColorAt(i, new THREE.Color(0x777777));
    }
    this.lightsBatch.visible = false;
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.finish(false, 'You went down - the cameras kept your plate'); });
    this.setLamps();
  }

  private hoursOpen() { const h = this.game.gfx.timeOfDay; return h >= 17 && h < 23; }
  private wantedLevel(): number { try { return (this.game as any).wanted?.level ?? this.game.wanted?.level ?? 0; } catch { return 0; } }
  private addHeat(h: number) { try { const w = (this.game as any).wanted ?? this.game.wanted; if (w && typeof w.addHeat === 'function') w.addHeat(h); } catch { /* toast-only */ } }

  private build() {
    const parts: THREE.BufferGeometry[] = [];
    for (const l of LIGHTS) {
      parts.push(box(0.35, 5.2, 0.35, l.x - 10.2, 2.6, l.z, 0x3a4048));
      parts.push(box(0.35, 5.2, 0.35, l.x + 10.2, 2.6, l.z, 0x3a4048));
      parts.push(box(20.4, 0.35, 0.35, l.x, 5.2, l.z, 0x55606c));
      parts.push(box(0.5, 0.45, 0.3, l.x - 1.8, 4.85, l.z + 0.25, 0x111418)); // plate camera
      parts.push(box(0.5, 0.45, 0.3, l.x + 1.8, 4.85, l.z + 0.25, 0x111418));
      parts.push(box(0.12, 0.9, 0.12, l.x - 10.2, 0.45, l.z + 1.1, 0xff5533));
      parts.push(box(0.12, 0.9, 0.12, l.x + 10.2, 0.45, l.z + 1.1, 0xff5533));
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      this.myGeos.push(geo);
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.7, metalness: 0.3 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    for (const l of LIGHTS) {
      const mat = mats.unique({ color: 0x111111, emissive: PHASE_HEX[0], emissiveIntensity: 1.6, roughness: 0.4 });
      this.lampMats.push(mat);
      const lamp = new THREE.Mesh(this.lampGeo, mat);
      lamp.position.set(l.x, 4.2, l.z + 0.45);
      lamp.castShadow = false;
      lamp.userData.hero = true;
      this.group.add(lamp);
      this.lamps.push(lamp);
    }
    this.arch = props.add(this.group, 'gantrywide', { x: CX, z: CZ, rotY: Math.PI / 2, text: 'SIGNAL CHASE', color: 0xff3355 });
    this.arch.userData.noBatch = true;
    this.arch.visible = false;
    props.add(this.group, 'sign', { x: 11.5, z: CZ, rotY: -Math.PI / 2, text: 'SIGNAL CHASE', color: 0xff3355 });
    props.add(this.group, 'neon', { x: CX + 2, y: 4.2, z: CZ, rotY: -Math.PI / 2, text: 'SIGNAL', color: 0xff3355 });
    props.add(this.group, 'crates', { x: CX + 2.5, z: CZ + 8, rotY: 0.2, color: 0xff3355 });
    props.add(this.group, 'barrels', { x: CX + 2.5, z: CZ - 7, rotY: -0.3, color: 0xff3355 });
    props.add(this.group, 'lamp', { x: CX, z: CZ - 8 });
    props.add(this.group, 'lamp', { x: -CX, z: CZ + 12 });
    props.add(this.group, 'cones', { x: CX - 0.5, z: CZ + 4, rotY: Math.PI / 2, color: 0xff7733 });
  }

  private phaseAt(i: number, t: number): Phase {
    const p = ((t + i * 3.7) % CYCLE + CYCLE) % CYCLE;
    return p < GREEN_END ? 0 : p < AMBER_END ? 1 : 2;
  }

  private setLamps() {
    const t = this.active ? this.elapsed : this.game.time ?? 0;
    for (let i = 0; i < LIGHTS.length; i++) {
      const ph = this.phaseAt(i, t);
      if (ph === this.lastPhase[i]) continue;
      this.lastPhase[i] = ph;
      const mat = this.lampMats[i];
      if (mat) { mat.emissive.setHex(PHASE_HEX[ph]); mat.color.setHex(PHASE_HEX[ph]); }
    }
  }

  private applyBatch() {
    for (let i = 0; i < LIGHTS.length; i++) {
      const c = !this.active ? 0x777777 : i < this.idx ? 0x22dd55 : i === this.idx ? 0xffd23f : 0x888888;
      this.lightsBatch.setColorAt(i, new THREE.Color(c));
    }
  }

  private spawnCopCars() {
    this.cops.length = 0;
    if (typeof this.game.spawnVehicle !== 'function') { this.fallbackCopCars(); return; }
    const kind = 'police' in VEHICLE_SPECS ? 'police' : 'sedan' in VEHICLE_SPECS ? 'sedan' : 'van';
    const spots: [number, number, number][] = [[CX, CZ - 30, 0], [-CX, CZ - 10, Math.PI]]; // parked only during a run
    for (const [x, z, yaw] of spots) {
      try {
        const v = this.game.spawnVehicle(kind, new THREE.Vector3(x, 0.9, z), yaw, 0x16243a);
        if (v?.input) v.input.handbrake = true;
        if (v) this.cops.push(v);
      } catch { /* keep going with one car */ }
    }
    if (!this.cops.length) this.fallbackCopCars();
  }

  private fallbackCopCars() {
    for (const [x, z] of [[CX, CZ - 30], [-CX, CZ - 10]] as const) { // parked only during a run
      const parts = [
        box(1.8, 0.55, 4.2, x, 0.55, z, 0x16243a),
        box(1.5, 0.5, 2.0, x, 1.05, z - 0.2, 0x1d2c46),
        box(0.7, 0.12, 0.3, x, 1.38, z - 0.2, 0xff2222),
      ];
      const geo = mergeGeometries(parts, false);
      parts.forEach((g) => g.dispose());
      if (!geo) continue;
      this.myGeos.push(geo);
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.5, metalness: 0.4 }));
      mesh.castShadow = false;
      this.group.add(mesh);
      this.fallbackCars.push(mesh);
    }
  }

  private removeCopCars() {
    for (const c of this.cops) {
      if (c && !(c as any).destroyed && this.game.player.vehicle !== c) {
        try { this.game.removeVehicle(c); } catch { /* already gone */ }
      }
    }
    this.cops.length = 0;
    for (const m of this.fallbackCars) this.group.remove(m);
    this.fallbackCars.length = 0;
  }

  private start() {
    if (this.active || this.game.dead || !this.hoursOpen()) return;
    if (!this.game.player.vehicle) {
      try {
        const kind = 'sedan' in VEHICLE_SPECS ? 'sedan' : 'sports' in VEHICLE_SPECS ? 'sports' : 'van';
        const v = this.game.spawnVehicle(kind, new THREE.Vector3(CX, 0.9, CZ + 12), 0, 0xffd23f);
        this.loanCar = v;
        if (v?.input) v.input.handbrake = true;
        this.game.hud.toast('LOAN SEDAN', 'Grab the yellow sedan and head north');
      } catch { this.game.hud.toast('NO CAR', 'Get in a car to run the lights'); return; }
      if (!this.loanCar) return;
    }
    this.active = true; this.idx = 0; this.elapsed = 0; this.timeLeft = RUN_S;
    if (this.arch) this.arch.visible = true;
    this.scans = 0; this.greens = 0; this.reds = 0; this.scanT = 0; this.scanAcc = 0;
    this.spawnCopCars();
    this.lightsBatch.visible = true;
    this.applyBatch();
    this.game.bus.emit('mission', { kind: 'start', id: 'signal-chase', text: 'Thread 6 lights: green is free, red is fast' });
    this.game.hud.toast('SIGNAL CHASE', `6 lights - ${RUN_S / 60} minutes - green ${PAY.petty}, red ${PAY.job}, all 6 ${PAY.gig}`);
    (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5 });
  }

  private resolveCrossing(ph: Phase) {
    const l = LIGHTS[this.idx];
    if (ph === 0) {
      this.greens++;
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'green light crossing' });
      this.game.hud.toast(`GREEN LIGHT ${this.idx + 1}/6`, `+${PAY.petty} dollars - free and clean`);
    } else {
      this.addHeat(15);
      if (this.wantedLevel() < 3) {
        this.reds++;
        this.game.bus.emit('cash', { amount: PAY.job, reason: 'red light run' });
        this.game.hud.toast(`RED LIGHT ${this.idx + 1}/6`, `+${PAY.job} dollars - +15 heat, speed kept`);
      } else {
        this.game.hud.toast(`RED LIGHT ${this.idx + 1}/6`, 'Too hot to pay - +15 heat, speed kept');
      }
    }
    this.scanT = 0;
    this.idx++;
    this.applyBatch();
    if (this.idx >= LIGHTS.length) this.finish(true, '');
  }

  private scanned() {
    this.scans++;
    this.scanT = 0;
    this.timeLeft -= SCAN_COST;
    this.game.hud.toast(`PLATE SCANNED ${this.idx + 1}/6`, `Red-light camera got you - -${SCAN_COST} seconds`);
    this.idx++;
    this.applyBatch();
    if (this.idx >= LIGHTS.length) this.finish(true, '');
    else if (this.timeLeft <= 0) this.finish(false, 'Scanned out of time');
  }

  private finish(ok: boolean, why: string) {
    if (!this.active) return;
    this.active = false;
    if (this.arch) this.arch.visible = false;
    this.lightsBatch.visible = false;
    this.setHud('');
    this.removeCopCars();
    if (this.loanCar && this.game.player.vehicle !== this.loanCar && !(this.loanCar as any).destroyed) {
      try { this.game.removeVehicle(this.loanCar); } catch { /* already gone */ }
    }
    this.loanCar = null;
    if (ok) {
      let bonus = 0;
      if (this.scans === 0) bonus = PAY.gig;
      if (bonus) this.game.bus.emit('cash', { amount: bonus, reason: 'signal chase all six' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'signal-chase' });
      this.game.hud.toast('SIGNAL CHASE DONE', bonus ? `All 6 clean - gig bonus +${bonus} dollars` : `All 6 threaded - ${this.scans} scan${this.scans === 1 ? '' : 's'}, no gig bonus`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'signal-chase' });
      this.game.hud.toast('SIGNAL CHASE FAILED', why || 'Out of time');
    }
  }

  busy() { return this.active; }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const camFar = Math.hypot(cam.x - CX, cam.z - CZ) > NEAR;
    this.group.visible = !camFar || this.active;
    if (camFar && !this.active) { this.setHud(''); return; }
    this.setLamps();
    if (!this.active) {
      this.lightsBatch.visible = false;
      if (!this.hoursOpen()) { this.setHud(''); return; }
      const p = this.game.player.position;
      if (!this.game.dead && Math.hypot(p.x - CX, p.z - CZ) < 14) {
        (this.game as any).interact?.offer({
          id: 'signal-chase-start', x: CX, y: 1, z: CZ, r: 14, priority: 5, vehicleOk: true,
          label: `Signal Chase - 6 lights - green ${PAY.petty}, red ${PAY.job}, all 6 ${PAY.gig}`,
          act: () => this.start(),
        });
        this.setHud(`SIGNAL CHASE - 17:00-23:00 - green ${PAY.petty}, red ${PAY.job}, all 6 ${PAY.gig}`);
      } else this.setHud('');
      return;
    }
    this.elapsed += dt;
    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.finish(false, 'Out of time - the cameras logged your plate'); return; }
    const v = this.game.player.vehicle;
    const p = v ? v.position : this.game.player.position;
    const speedKmh = v ? v.speedKmh : 0;
    const cur = LIGHTS[this.idx];
    const dist = Math.hypot(p.x - cur.x, p.z - cur.z);
    const ph = this.phaseAt(this.idx, this.elapsed);
    this.blip.x = cur.x; this.blip.z = cur.z;
    this.game.frameBlips.push(this.blip);
    if (dist < 5.5 && speedKmh > 8) { this.resolveCrossing(ph); if (!this.active) return; }
    this.scanAcc += dt;
    if (this.scanAcc >= 1) {
      this.scanAcc = 0;
      if (dist < 7 && ph !== 0 && speedKmh < 12) {
        this.scanT++;
        if (this.scanT >= SCAN_S) { this.scanned(); if (!this.active) return; }
      } else this.scanT = 0;
    }
    const state = ph === 0 ? 'GREEN - free' : ph === 1 ? 'AMBER - run it or wait' : 'RED - scan 3s if stopped';
    this.setHud(`SIGNAL ${this.idx + 1}/6 - ${Math.ceil(this.timeLeft)}s - ${state}${this.scanT > 0 ? ` - SCANNING ${this.scanT}/${SCAN_S}` : ''} - heat ${this.wantedLevel()}`);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  debug() {
    return { active: this.active, visible: this.group.visible, idx: this.idx, timeLeft: Math.max(0, Math.round(this.timeLeft)), scans: this.scans, greens: this.greens, reds: this.reds, cops: this.cops.length };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.removeCopCars();
    if (this.loanCar && this.game.player.vehicle !== this.loanCar && !(this.loanCar as any).destroyed) {
      try { this.game.removeVehicle(this.loanCar); } catch { /* already gone */ }
    }
    this.loanCar = null;
    this.lightsBatch.dispose();
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    for (const m of this.lampMats) m.dispose();
    this.hud?.remove();
    delete (this.game as any).signalChase;
  }
}

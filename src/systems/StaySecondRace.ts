/**
 * S1433 - Stay Second: winning by not winning.
 * Draft the leader within 3.5 m for 10 s to pay PAY.petty, but passing him
 * over the line costs 10 s. Finish a 5-lap street loop in second place to
 * take PAY.gig; first or third pays nothing. Hours 16:00-21:00, start
 * gate on the z=164 road at x=-41, loop (-41,164)->(41,164)->(41,246)->(-41,246).
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';
import { props } from '../render/PropKit';

const SX = -41, SZ = 164; // start gate
const LAPS = 5;
const RUN_S = 180;
const OPEN_H = 16, CLOSE_H = 21;
const NEAR = 300;
const OFFER_R = 10;
const DRAFT_R = 3.5;
const DRAFT_NEED = 10;
const LAP = 328; // 82 x 82 rectangle
const CORNERS: Array<[number, number]> = [[-41, 164], [41, 164], [41, 246], [-41, 246]];

// Waypoints every 32.8 m (10 per edge) and samples every 8.2 m (40) for player progress.
const WPS: Array<[number, number]> = [];
const SAMPLES: Array<[number, number]> = [];
for (let e = 0; e < 4; e++) {
  const [x1, z1] = CORNERS[e], [x2, z2] = CORNERS[(e + 1) & 3];
  for (let i = 1; i <= 10; i++) WPS.push([x1 + ((x2 - x1) * i) / 10, z1 + ((z2 - z1) * i) / 10]);
  for (let i = 0; i < 10; i++) SAMPLES.push([x1 + ((x2 - x1) * i) / 10, z1 + ((z2 - z1) * i) / 10]);
}
const FWD = new THREE.Vector3();

interface Rival {
  name: string; color: number; target: number;
  vehicle: Vehicle | null; mesh: THREE.Group | null;
  wp: number; progress: number; finished: boolean; x: number; z: number;
}

export class StaySecondRace implements System {
  static anchor = { x: SX, z: SZ, r: 140 };
  private group = new THREE.Group();
  private arch: THREE.Object3D | null = null;
  private startRing!: InstHandle;
  private startHoop!: InstHandle;
  private startBeam!: InstHandle;
  private cornerRings: InstHandle[] = [];
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: SX, z: SZ, color: '#2fd8ff', size: 9 };
  private active = false;
  private timeLeft = 0;
  private totalDist = 0;
  private prevRaw = 0;
  private draftS = 0;
  private passed = false;
  private passes = 0;
  private draftPays = 0;
  private wins = 0;
  private cooldownUntil = 0;
  private rivals: Rival[] = [];
  private hzAcc = 0;
  private disposed = false;
  private displayCars: Vehicle[] = [];
  private lightsMat: THREE.MeshBasicMaterial | null = null;
  private lightAcc = 0;
  private lastLightHex = -1;

  constructor(private game: Game) {
    (game as any).staySecondRace = this;
    this.group.name = 'stay-second-race';
    this.game.gfx.scene.add(this.group);
    this.build();
    this.buildDisplayCars();
    this.startRing = inst.add('ring', { x: SX, y: 0.06, z: SZ, scale: 4, color: 0x2fd8ff, owner: this.group });
    this.startHoop = inst.add('hoop', { x: SX, y: 1.2, z: SZ, scale: 5, color: 0x2fd8ff, owner: this.group });
    this.startBeam = inst.add('beam', { x: SX, y: 0, z: SZ, sx: 1.4, sy: 26, sz: 1.4, color: 0x2fd8ff, owner: this.group });
    for (const [x, z] of CORNERS) this.cornerRings.push(inst.add('ring', { x, y: 0.06, z, scale: 3, color: 0xffb02f, owner: this.group }));
    try {
      const d = document.createElement('div');
      d.style.cssText = 'font:700 16px Rajdhani,sans-serif;color:#9be8ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      d.style.display = 'none';
      game.hud.region('bc').appendChild(d);
      this.hud = d;
    } catch { this.hud = null; }
    try {
      const phone = (this.game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'staysecond', name: 'STAY SECOND', glyph: '2', bg: '#123a4d',
        rows: () => [
          { t: 'Street Loop', s: this.active ? `Lap ${Math.min(LAPS, Math.floor(this.totalDist / LAP) + 1)}/${LAPS} - ${Math.ceil(this.timeLeft)} s left` : `Open ${OPEN_H}:00-${CLOSE_H}:00 - finish second ${PAY.gig} dollars` },
          { t: 'Start race', s: this.active ? 'Race live' : `Drive to ${SX}, ${SZ} in a car`, act: () => this.start() },
        ],
      });
    } catch { /* phone not ready */ }
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.end(false, 'dead'); });
  }

  private tint(geo: THREE.BufferGeometry, color: number): THREE.BufferGeometry {
    const g = geo.index ? geo.toNonIndexed() : geo;
    const c = new THREE.Color(color);
    const n = g.attributes.position.count;
    const arr = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
    g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
    return g;
  }
  private build(): void {
    const parts: THREE.BufferGeometry[] = [];
    const box = (w: number, h: number, d: number, x: number, y: number, z: number, color: number, rx = 0) => {
      const g = this.tint(new THREE.BoxGeometry(w, h, d), color);
      if (rx) g.rotateX(rx);
      g.translate(x, y, z);
      parts.push(g);
    };
    // Checkered start line across the road + painted grid boxes behind it (two lanes).
    for (let i = 0; i < 20; i++) box(0.9, 0.05, 0.9, SX, 0.04, SZ - 8.55 + i * 0.9, i % 2 ? 0x111111 : 0xf2f2f2);
    for (const gx of [SX - 4.2, SX - 9.6]) for (const gz of [SZ - 3.2, SZ + 3.2]) {
      box(3.2, 0.05, 0.16, gx, 0.035, gz - 2.1, 0xf2f2f2);
      box(3.2, 0.05, 0.16, gx, 0.035, gz + 2.1, 0xf2f2f2);
      box(0.16, 0.05, 4.2, gx - 1.6, 0.035, gz, 0xf2f2f2);
      box(0.16, 0.05, 4.2, gx + 1.6, 0.035, gz, 0xf2f2f2);
      box(0.7, 0.05, 0.7, gx - 1.1, 0.04, gz - 1.4, 0x2fd8ff);
      box(0.7, 0.05, 0.7, gx + 1.1, 0.04, gz + 1.4, 0x2fd8ff);
    }
    // Centre dashes between the grid rows.
    for (let i = 0; i < 4; i++) box(2.4, 0.05, 0.14, SX - 7 + i * 3.4, 0.035, SZ, 0xf2f2f2);
    // Race-day dressing (PropKit): gantrywide spans the road on posts at +-10.6 m
    // (outside the 18 m road); rotY -90 turns its lettering to face the west grid.
    this.arch = props.add(this.group, 'gantrywide', { x: SX, z: SZ, rotY: -Math.PI / 2, text: 'STAY SECOND\n5 LAPS - FINISH 2ND', color: 0x2fd8ff });
    this.arch.userData.noBatch = true;
    this.arch.visible = false;
    props.add(this.group, 'sign', { x: SX, z: SZ + 11.5, rotY: Math.PI, text: 'STAY SECOND\n5 LAPS - FINISH 2ND', color: 0x2fd8ff });
    for (const x of [SX - 15, SX - 7, SX + 7, SX + 15]) for (const s of [-1, 1]) {
      props.add(this.group, 'tyres', { x, z: SZ + s * 11.6, rotY: (x + SZ) % 3 === 0 ? 0.18 : -0.14, color: 0x2fd8ff });
    }
    for (const x of [SX - 19, SX + 19]) for (const s of [-1, 1]) {
      props.add(this.group, 'barrier', { x, z: SZ + s * 11.2, rotY: s > 0 ? 0.05 : -0.05, color: 0x2fd8ff });
    }
    // Pit side (+z): cone lines, race-control desk on the far kerb.
    props.add(this.group, 'cones', { x: SX - 9, z: SZ + 12.8, color: 0x2fd8ff });
    props.add(this.group, 'cones', { x: SX, z: SZ + 12.8, rotY: 0.04, color: 0x2fd8ff });
    props.add(this.group, 'desk', { x: SX + 6, z: SZ - 12.3, text: 'RACE\nCONTROL', color: 0x2fd8ff });
    // Floodlight masts off the road, heads aimed back at the start.
    props.add(this.group, 'floodlight', { x: SX - 17, z: SZ - 12, rotY: Math.PI, color: 0x2fd8ff });
    props.add(this.group, 'floodlight', { x: SX - 17, z: SZ + 12, color: 0x2fd8ff });
    // Corner pads so the rectangle loop reads from the air.
    for (const [x, z] of CORNERS) {
      box(0.7, 1.4, 0.7, x - 5, 0.7, z, 0xffb02f);
      box(0.7, 1.4, 0.7, x + 5, 0.7, z, 0xffb02f);
      box(8, 0.22, 3, x, 0.11, z, 0x24303a);
    }
    const merged = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!merged) return;
    const mesh = new THREE.Mesh(merged, mats.std({ vertexColors: true, roughness: 0.7, metalness: 0.3 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    mesh.userData.noBatch = true;
    this.group.add(mesh);
    this.buildStartLights();
  }
  private buildStartLights(): void {
    const parts: THREE.BufferGeometry[] = [];
    for (let i = 0; i < 5; i++) {
      const s = new THREE.SphereGeometry(0.34, 14, 10);
      s.translate(SX + 0.5, 5.35, SZ - 8 + i * 4);
      parts.push(s);
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((p) => p.dispose());
    if (!geo) return;
    this.lightsMat = mats.uniqueBasic({ color: 0xff2a22 });
    const mesh = new THREE.Mesh(geo, this.lightsMat);
    mesh.castShadow = false;
    mesh.userData.noBatch = true;
    this.group.add(mesh);
  }
  private buildDisplayCars(): void {
    const spots: Array<[string, number, number, number, number]> = [
      ['race', SX - 12, SZ - 11.8, Math.PI / 2, 0xff3344],
      ['sports', SX + 4, SZ + 11.8, -Math.PI / 2, 0x2fd8ff],
    ];
    for (const [kind, x, z, yaw, color] of spots) {
      if (!(kind in VEHICLE_SPECS)) continue;
      try {
        const v = this.game.spawnVehicle(kind, new THREE.Vector3(x, 0.9, z), yaw, color);
        v.input.handbrake = true;
        this.displayCars.push(v);
      } catch { /* display cars are decoration */ }
    }
  }

  private dist2(ax: number, az: number, bx: number, bz: number): number {
    const dx = ax - bx, dz = az - bz;
    return dx * dx + dz * dz;
  }
  private open(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= OPEN_H && h < CLOSE_H;
  }
  private setHud(s: string): void {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }
  private sound(path: string, pos?: THREE.Vector3): void {
    try { (this.game as any).audio?.play(path, { volume: 0.55, position: pos }); } catch { /* audio optional */ }
  }
  /** Point on the rectangle at unwrapped track distance d (m). */
  private pointAt(d: number): [number, number] {
    const m = ((d % LAP) + LAP) % LAP;
    const e = Math.floor(m / 82), rem = m - e * 82;
    const [x1, z1] = CORNERS[e], [x2, z2] = CORNERS[(e + 1) & 3];
    return [x1 + ((x2 - x1) * rem) / 82, z1 + ((z2 - z1) * rem) / 82];
  }
  private rawProgress(x: number, z: number): number {
    let best = Infinity, bi = 0;
    for (let i = 0; i < SAMPLES.length; i++) {
      const d = this.dist2(x, z, SAMPLES[i][0], SAMPLES[i][1]);
      if (d < best) { best = d; bi = i; }
    }
    return bi * (LAP / SAMPLES.length);
  }
  private spawnRival(name: string, color: number, target: number, startDist: number): Rival {
    const [x, z] = this.pointAt(startDist);
    let yaw = 0;
    const [nx, nz] = this.pointAt(startDist + 4);
    yaw = Math.atan2(nx - x, nz - z);
    let vehicle: Vehicle | null = null;
    if (typeof (this.game as any).spawnVehicle === 'function') {
      try { vehicle = this.game.spawnVehicle('sports', new THREE.Vector3(x, 0.9, z), yaw, color); }
      catch { try { vehicle = this.game.spawnVehicle('sedan', new THREE.Vector3(x, 0.9, z), yaw, color); } catch { vehicle = null; } }
    }
    if (vehicle) {
      vehicle.driver = 'ai';
      if (!Array.isArray((this.game as any).vehicles)) (this.game as any).vehicles = [];
    }
    let mesh: THREE.Group | null = null;
    if (!vehicle) {
      // Fallback: a plain mats car driven kinematically along the track.
      mesh = new THREE.Group();
      const body = new THREE.Mesh(new THREE.BoxGeometry(1.8, 0.55, 4.2), mats.std({ color, roughness: 0.35, metalness: 0.5 }));
      body.position.y = 0.55; body.castShadow = false;
      const nose = new THREE.Mesh(new THREE.BoxGeometry(1.7, 0.3, 0.9), mats.std({ color, roughness: 0.35, metalness: 0.5 }));
      nose.position.set(0, 0.42, 2.2); nose.castShadow = false;
      const cabin = new THREE.Mesh(new THREE.BoxGeometry(1.45, 0.5, 1.9), mats.std({ color: 0x14181d, roughness: 0.2, metalness: 0.6 }));
      cabin.position.set(0, 1.05, -0.3); cabin.castShadow = false;
      const stripe = new THREE.Mesh(new THREE.BoxGeometry(0.45, 0.06, 4.25), mats.basic({ color: 0xffffff }));
      stripe.position.y = 0.85; stripe.castShadow = false;
      const spoiler = new THREE.Mesh(new THREE.BoxGeometry(1.7, 0.12, 0.5), mats.std({ color: 0x111111, roughness: 0.4 }));
      spoiler.position.set(0, 1.05, -2.1); spoiler.castShadow = false;
      mesh.add(body, nose, cabin, stripe, spoiler);
      const wheelGeo = new THREE.CylinderGeometry(0.36, 0.36, 0.3, 12).rotateZ(Math.PI / 2);
      for (const [wx, wz] of [[-0.85, 1.45], [0.85, 1.45], [-0.85, -1.45], [0.85, -1.45]] as const) {
        const w = new THREE.Mesh(wheelGeo, mats.std({ color: 0x101010, roughness: 0.9 }));
        w.position.set(wx, 0.36, wz); w.castShadow = false;
        mesh.add(w);
      }
      mesh.position.set(x, 0, z);
      mesh.rotation.y = yaw;
      mesh.userData.noBatch = true;
      this.group.add(mesh);
    }
    const wp = Math.max(0, Math.min(WPS.length - 1, Math.round(startDist / (LAP / WPS.length)) % WPS.length));
    return { name, color, target, vehicle, mesh, wp, progress: startDist, finished: false, x, z };
  }
  private clearRivals(): void {
    for (const r of this.rivals) {
      if (r.vehicle && !r.vehicle.destroyed && this.game.player.vehicle !== r.vehicle) {
        try { this.game.removeVehicle(r.vehicle); } catch { /* already gone */ }
      }
      if (r.mesh) {
        this.group.remove(r.mesh);
        r.mesh.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
      }
    }
    this.rivals.length = 0;
  }

  start(): void {
    if (this.active || this.disposed || this.game.dead || this.game.time < this.cooldownUntil || !this.open()) return;
    const v = this.game.player.vehicle;
    if (!v || v.destroyed || v.driver !== 'player') return;
    if (this.dist2(v.position.x, v.position.z, SX, SZ) > OFFER_R * OFFER_R) return;
    this.active = true; this.timeLeft = RUN_S; this.draftS = 0; this.passed = false; this.passes = 0; this.draftPays = 0; this.hzAcc = 0;
    if (this.arch) this.arch.visible = true;
    this.prevRaw = this.rawProgress(v.position.x, v.position.z);
    this.totalDist = 0;
    this.clearRivals();
    this.rivals.push(this.spawnRival('LEADER', 0xff3344, 19, 14));
    this.rivals.push(this.spawnRival('CHASER', 0xffb02f, 16.5, -14));
    try { (this.game as any).music?.setMood?.('drive'); } catch { /* music optional */ }
    this.game.bus.emit('mission', { kind: 'start', id: 'stay-second-race', text: `Stay second for ${LAPS} laps - draft pays, passing costs 10 s` });
    this.game.hud.toast('STAY SECOND', `Draft the leader 10 s for ${PAY.petty} dollars - finish second for ${PAY.gig} dollars`);
    this.sound('/assets/audio/kenney-interface-sounds/bong_001.ogg', v.position);
  }

  stop(): void { this.end(false, 'stopped'); }
  cancel(): void { this.stop(); }
  busy(): boolean { return this.active; }

  private end(ok: boolean, why: string): void {
    if (!this.active) return;
    this.active = false;
    if (this.arch) this.arch.visible = false;
    const wasOk = ok;
    this.clearRivals();
    this.setHud('');
    this.cooldownUntil = this.game.time + 20;
    if (wasOk) {
      const finishedBefore = this._finishedBefore;
      if (finishedBefore === 1) {
        this.wins++;
        this.game.bus.emit('cash', { amount: PAY.gig, reason: 'stay second race finish' });
        this.game.bus.emit('mission', { kind: 'pass', id: 'stay-second-race', text: `Second place - +${PAY.gig} dollars` });
        this.game.hud.toast('SECOND PLACE!', `You stayed second - +${PAY.gig} dollars`);
        this.sound('/assets/audio/kenney-interface-sounds/bong_001.ogg', this.game.player.position);
      } else {
        this.game.bus.emit('mission', { kind: 'fail', id: 'stay-second-race' });
        this.game.hud.toast(finishedBefore === 0 ? 'FIRST PLACE - NO PAY' : 'THIRD PLACE - NO PAY',
          finishedBefore === 0 ? 'You passed the leader - second only pays' : 'The chaser beat you - second only pays');
      }
    } else if (why === 'timeout') {
      this.game.bus.emit('mission', { kind: 'fail', id: 'stay-second-race' });
      this.game.hud.toast('STAY SECOND', 'Out of time - the loop takes you');
    } else if (why === 'left' || why === 'dead') {
      this.game.bus.emit('mission', { kind: 'fail', id: 'stay-second-race' });
      this.game.hud.toast('STAY SECOND', 'Race aborted');
    }
  }
  private _finishedBefore = 0;

  private finishPlayer(): void {
    let n = 0;
    for (const r of this.rivals) if (r.finished) n++;
    this._finishedBefore = n;
    this.end(true, 'finished');
  }

  update(dt: number): void {
    const cam = this.game.gfx.camera.position;
    const nearCam = this.dist2(cam.x, cam.z, SX, SZ) < NEAR * NEAR;
    this.group.visible = nearCam || this.active;
    if (nearCam && this.lightsMat) {
      this.lightAcc += dt;
      if (this.lightAcc > 0.4) {
        this.lightAcc = 0;
        const hex = this.active ? (Math.floor(this.game.time * 2) % 2 ? 0x35e07a : 0x1d6b3a)
          : this.open() ? (Math.floor(this.game.time * 2) % 2 ? 0x35e07a : 0x1d6b3a) : 0xff2a22;
        if (hex !== this.lastLightHex) { this.lastLightHex = hex; this.lightsMat.color.setHex(hex); }
      }
    }
    if (!nearCam && !this.active) { this.setHud(''); return; }

    const v = this.game.player.vehicle;
    const interact = (this.game as any).interact as { offer?: (o: unknown) => void } | undefined;

    if (!this.active) {
      const ready = this.open() && v && !v.destroyed && !this.game.dead && v.driver === 'player'
        && this.game.time >= this.cooldownUntil && this.dist2(v.position.x, v.position.z, SX, SZ) < OFFER_R * OFFER_R;
      this.startRing.set(SX, 0.06, SZ, 4 + Math.sin(this.game.time * 5) * 0.4);
      this.startRing.setVisible(!!ready);
      this.startBeam.setVisible(!!ready);
      this.startHoop.setVisible(!!ready);
      if (ready) {
        interact?.offer?.({
          id: 'stay-second-start', x: SX, y: 1.3, z: SZ, r: OFFER_R, priority: 6, vehicleOk: true,
          label: `Stay Second - 5 laps, finish 2nd for ${PAY.gig} dollars`,
          act: () => this.start(),
        });
        this.setHud(`STAY SECOND - draft the leader 10 s for ${PAY.petty} dollars, passing costs 10 s, finish 2nd for ${PAY.gig} dollars`);
        this.game.frameBlips.push(this.blip);
      } else {
        this.setHud('');
        if (this.open() && nearCam && v && !this.game.dead && this.game.time >= this.cooldownUntil) this.game.frameBlips.push(this.blip);
      }
      return;
    }

    // Active race.
    if (this.timeLeft <= 0) { this.end(false, 'timeout'); return; }
    if (!v || v.destroyed || this.game.dead || v.driver !== 'player') { this.end(false, 'left'); return; }
    this.timeLeft -= dt;

    // Unwrapped player progress on the loop: wrap-aware delta from the previous sample.
    const raw = this.rawProgress(v.position.x, v.position.z);
    let delta = raw - this.prevRaw;
    if (delta < -LAP / 2) delta += LAP;
    else if (delta > LAP / 2) delta -= LAP;
    this.prevRaw = raw;
    this.totalDist += delta;
    const totalDist = this.totalDist;
    if (totalDist >= LAPS * LAP) { this.finishPlayer(); return; }

    const leader = this.rivals[0];
    if (leader) { this.blip.x = leader.x; this.blip.z = leader.z; this.game.frameBlips.push(this.blip); }
    this.startRing.setVisible(false); this.startHoop.setVisible(false); this.startBeam.setVisible(false);

    const mins = Math.floor(Math.max(0, this.timeLeft) / 60), secs = Math.ceil(Math.max(0, this.timeLeft) % 60);
    const gap = leader ? Math.round(leader.progress - totalDist) : 0;
    this.setHud(`LAP ${Math.min(LAPS, Math.floor(totalDist / LAP) + 1)}/${LAPS} - ${mins}:${String(secs).padStart(2, '0')} - ${leader && !leader.finished ? (gap >= 0 ? `leader +${gap} m` : `${-gap} m AHEAD - BRAKE!`) : 'leader done'} - draft ${this.draftS}/${DRAFT_NEED} s`);

    // 1 Hz draft + pass checks.
    this.hzAcc += dt;
    if (this.hzAcc < 1) return;
    this.hzAcc = 0;
    if (!leader || leader.finished) return;
    const d2 = this.dist2(v.position.x, v.position.z, leader.x, leader.z);
    if (d2 <= DRAFT_R * DRAFT_R && totalDist <= leader.progress + 1) {
      this.draftS++;
      if (this.draftS >= DRAFT_NEED) {
        this.draftS = 0; this.draftPays++;
        this.game.bus.emit('cash', { amount: PAY.petty, reason: 'stay second drafting' });
        this.game.hud.toast('SLIPSTREAM', `10 s on the leader - +${PAY.petty} dollars`);
        this.sound('/assets/audio/kenney-interface-sounds/bong_001.ogg', v.position);
      }
    } else this.draftS = 0;
    if (!this.passed && totalDist > leader.progress + 3) {
      this.passed = true; this.passes++;
      this.timeLeft = Math.max(0, this.timeLeft - 10);
      this.game.hud.toast('PASSED THE LEADER', 'Over the line - -10 s. Brake and tuck back in');
      this.sound('/assets/audio/kenney-interface-sounds/negative_001.ogg', v.position);
    } else if (this.passed && totalDist < leader.progress - 2) this.passed = false;
  }

  fixedUpdate(dt: number): void {
    if (!this.active || this.disposed) return;
    for (const r of this.rivals) {
      if (r.finished) { if (r.vehicle && !r.vehicle.destroyed) { r.vehicle.input.throttle = 0; r.vehicle.input.steer = 0; r.vehicle.input.handbrake = true; } continue; }
      if (r.vehicle) {
        const car = r.vehicle;
        if (car.destroyed) continue;
        const px = car.position.x, pz = car.position.z;
        r.progress += Math.hypot(px - r.x, pz - r.z);
        r.x = px; r.z = pz;
        const tgt = WPS[r.wp];
        if (this.dist2(px, pz, tgt[0], tgt[1]) < 100) r.wp = (r.wp + 1) % WPS.length;
        const f = car.forward(FWD); f.y = 0;
        const dx = WPS[r.wp][0] - px, dz = WPS[r.wp][1] - pz;
        const ang = Math.atan2(f.z * dx - f.x * dz, f.x * dx + f.z * dz);
        let th = Math.abs(ang) > 1.2 ? 0.25 : Math.abs(ang) > 0.5 ? 0.45 : 0.7;
        if (car.speed > r.target + 2) th = -0.6;
        else if (car.speed > r.target) th = 0.15;
        car.input.throttle = th;
        car.input.steer = THREE.MathUtils.clamp(-ang * 2.2, -1, 1) * (th < 0 ? -1 : 1);
        car.input.handbrake = Math.abs(ang) > 1.1 && Math.abs(car.speed) > 12 && th > 0;
      } else if (r.mesh) {
        const step = r.target * dt;
        const [nx, nz] = this.pointAt(r.progress + step);
        r.progress += step; r.x = nx; r.z = nz;
        r.mesh.position.set(nx, 0, nz);
        const [fx, fz] = this.pointAt(r.progress + 4);
        r.mesh.rotation.y = Math.atan2(fx - nx, fz - nz);
        r.wp = Math.round(r.progress / (LAP / WPS.length)) % WPS.length;
      }
      if (r.progress >= LAPS * LAP) {
        r.finished = true;
        this.game.hud.toast(`${r.name} FINISHES`, r.name === 'LEADER' ? 'Leader home - second place still pays' : 'Chaser home - you are third');
      }
    }
  }

  debug() {
    return {
      active: this.active,
      visible: this.group.visible,
      timeLeft: this.active ? Math.max(0, Math.ceil(this.timeLeft)) : 0,
      lap: this.active ? Math.min(LAPS, Math.floor(Math.max(0, this.totalDist) / LAP) + 1) : 0,
      draftS: this.draftS, draftPays: this.draftPays, passes: this.passes,
      rivals: this.rivals.map((r) => ({ name: r.name, progress: Math.round(r.progress), finished: r.finished })),
      wins: this.wins, open: this.open(),
    };
  }

  dispose(): void {
    this.disposed = true;
    this.active = false;
    for (const v of this.displayCars) if (!v.destroyed && this.game.player.vehicle !== v) {
      try { this.game.removeVehicle(v); } catch { /* already gone */ }
    }
    this.displayCars.length = 0;
    this.clearRivals();
    this.lightsMat?.dispose();
    this.lightsMat = null;
    this.startRing?.remove();
    this.startHoop?.remove();
    this.startBeam?.remove();
    for (const h of this.cornerRings) h.remove();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.hud?.remove();
    this.hud = null;
    delete (this.game as any).staySecondRace;
  }
}

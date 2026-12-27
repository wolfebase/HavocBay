/**
 * S1645 - Bait Car Switchback: the cameras are the mark.
 * Night (18:00-23:00) switchback at the (191, 258) corner. A bait car is
 * being watched, so the player drives to a blipped switch point, swaps
 * into a decoy car parked there, and the decoy drives itself away under
 * camera chase while the player is free. Four switches in four minutes:
 * each switch pays PAY.job, all four also pays PAY.heist. A switch window
 * that runs out costs 10 s and 15 heat. At most two cars (one watched,
 * one decoy), one cone batch, one blip, 1 Hz window checks. Static dressing
 * (start ring, cones, barrier, neon BAIT, lamp) lives in `group` and shows
 * whenever the camera is within 300 m; only live bait/decoy cars live in
 * `dynGroup`. Show spot: 191,2,269,20,191,2,258.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { prop } from '../render/PropInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';

const CX = 191, CZ = 258; // depot corner: 27 m off the x=164 road, 12 m off the z=246 road (sidewalk)
const NEAR = 300;
const DURATION = 240; // 4 minutes
const COUNT = 4;
const WINDOW = 55; // seconds per switch point before it counts as missed
const SWITCH_R = 9; // offer / switch distance from the switch point
const COOLDOWN = 20;
const CHASE_T = 14; // how long the chased decoy drives before it is written off

// Switch points on roads (x or z a multiple of 82), with the decoy's flee
// target once it is switched into and starts driving away under chase.
const SWITCHES: readonly (readonly [number, number, number, number])[] = [
  [164, 257, 164, 336], // flee north along x=164
  [205, 246, 205, 176], // flee west along z=246
  [164, 205, 116, 205], // flee west along z=205
  [246, 246, 336, 246], // flee east along z=246
];

const _m = new THREE.Matrix4();

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.attributes.position.count;
  const arr = new Float32Array(n * 3);
  const c = new THREE.Color(hex);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return g;
}

export class BaitCarSwitchback implements System {
  static anchor = { x: CX, z: CZ, r: 140 };

  private group = new THREE.Group();
  private dynGroup = new THREE.Group();
  private startRing!: InstHandle; // static dressing: owner = group, shown whenever camera is within NEAR
  private switchRing!: InstHandle; // live only: owner = dynGroup, shown only while a run is active
  private cones!: InstBatch;
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 10 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private idx = 0;
  private timeLeft = 0;
  private windowLeft = 0;
  private acc = 0; // 1 Hz accumulator for the switch-window check
  private switches = 0;
  private missed = 0;
  private runs = 0;
  private cooldown = 0;
  private chaseT = 0;
  private bait: Vehicle | null = null;
  private decoy: Vehicle | null = null; // parked at the current switch point
  private chased: Vehicle | null = null; // swapped-in decoy, driving itself away
  // Fallback cars (only when game.spawnVehicle is missing): simple meshes.
  private fallback: THREE.Mesh[] = [];
  private fallbackChased: { mesh: THREE.Mesh; tx: number; tz: number; yaw: number } | null = null;
  private fallbackGeo: THREE.BufferGeometry | null = null;

  constructor(private game: Game) {
    (game as any).baitCarSwitchback = this;
    this.group.name = 'bait-car-switchback';
    this.dynGroup.name = 'bait-car-switchback-dyn';
    this.dynGroup.visible = false;
    this.build();
    this.game.gfx.scene.add(this.group);
    this.game.gfx.scene.add(this.dynGroup);
    this.startRing = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 3, color: 0xffd23f, owner: this.group, visible: true });
    this.switchRing = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 3, color: 0xffd23f, owner: this.dynGroup, visible: false });
    this.cones = inst.batch(prop('coneUnit'), 16, { owner: this.dynGroup, base: new THREE.Matrix4().makeScale(0.35, 0.7, 0.35) }); // road: only during a run
    this.placeCones();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffe9ad;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
    try {
      const phone = (this.game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'bait-car-switchback', name: 'BAIT SWITCH', glyph: 'B', bg: '#8a3a1a',
        rows: () => [
          { t: 'Bait Car Switchback', s: this.active ? `Switch ${this.idx + 1}/${COUNT} - ${Math.ceil(Math.max(0, this.windowLeft))}s left - ${Math.ceil(Math.max(0, this.timeLeft))}s` : '18:00-23:00 - 4 switches, each pays 120 dollars, all 4 pays the heist', c: '#ffd23f' },
          { t: 'Start the switchback', s: this.active ? 'Switchback live' : `All 4 pays ${PAY.heist} dollars`, act: () => this.start() },
        ],
      });
    } catch { /* phone optional */ }
  }

  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= 18 && h < 23; }
  private switchPos(i = this.idx): readonly [number, number, number, number] { return SWITCHES[i] ?? SWITCHES[0]; }

  private build() {
    // Depot on the far sidewalk corner, clear of both lanes. Neon faces
    // south (+z) toward the show spot at (191, 2, 269).
    props.add(this.group, 'neon', { x: CX, y: 4.2, z: CZ, text: 'BAIT', color: 0xff5a3a });
    props.add(this.group, 'barrier', { x: CX - 5, z: CZ + 8.5, rotY: 0.15, color: 0xd8452f });
    props.add(this.group, 'barrier', { x: CX + 5, z: CZ + 8.5, rotY: -0.12, color: 0xf2f2f2 });
    props.add(this.group, 'lamp', { x: CX - 7, z: CZ + 7 });
    props.add(this.group, 'crates', { x: CX + 7.5, z: CZ + 9.5, rotY: 0.3 });
    props.add(this.group, 'barrels', { x: CX - 8, z: CZ + 10, rotY: -0.2, color: 0x2f6fd8 });
    // Merged camera gantry straddling the depot corner (static, one mesh).
    const parts: THREE.BufferGeometry[] = [];
    const push = (g: THREE.BufferGeometry, hex: number, x: number, y: number, z: number) => { g.translate(x, y, z); parts.push(tint(g.toNonIndexed(), hex)); };
    push(new THREE.BoxGeometry(0.35, 4.6, 0.35), 0x3a3f46, CX - 3.5, 2.3, CZ + 6);
    push(new THREE.BoxGeometry(0.35, 4.6, 0.35), 0x3a3f46, CX + 3.5, 2.3, CZ + 6);
    push(new THREE.BoxGeometry(7.4, 0.35, 0.35), 0x22262e, CX, 4.55, CZ + 6);
    push(new THREE.BoxGeometry(0.8, 0.5, 0.3), 0x14151a, CX - 1.2, 4.2, CZ + 6);
    push(new THREE.BoxGeometry(0.8, 0.5, 0.3), 0x14151a, CX + 1.2, 4.2, CZ + 6);
    push(new THREE.BoxGeometry(0.7, 0.12, 0.12), 0xffd23f, CX - 1.2, 4.2, CZ + 5.8);
    push(new THREE.BoxGeometry(0.7, 0.12, 0.12), 0xffd23f, CX + 1.2, 4.2, CZ + 5.8);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.7, metalness: 0.4 }));
      mesh.name = 'bait-camera-gantry'; mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
  }

  // One cone arc per switch point, on the sidewalk side of each road.
  private placeCones() {
    let i = 0;
    for (const [x, z] of SWITCHES) {
      for (let k = 0; k < 4 && i < 16; k++) {
        const side = x % 82 === 0 ? 1 : 0; // road along z: cones east of it; road along x: cones south of it
        const px = side ? x + 9 + k * 1.6 : x + (k - 1.5) * 1.6;
        const pz = side ? z + (k - 1.5) * 1.6 : z + 9;
        _m.makeTranslation(px, 0, pz);
        this.cones.setMatrixAt(i, _m);
        this.cones.setColorAt(i, new THREE.Color(k % 2 ? 0xff5a3a : 0xf2f2f2));
        i++;
      }
    }
  }

  private carKind(): string {
    if ('sedan' in VEHICLE_SPECS) return 'sedan';
    return 'sedan';
  }

  private spawnReal(kind: string, x: number, z: number, yaw: number, color: number): Vehicle | null {
    const spawn = (this.game as any).spawnVehicle as ((k: string, p: THREE.Vector3, y: number, c: number) => Vehicle) | undefined;
    if (typeof spawn !== 'function') return null;
    try {
      const v = spawn.call(this.game, kind, new THREE.Vector3(x, 0.9, z), yaw, color);
      v.input.handbrake = true;
      return v;
    } catch { return null; }
  }

  private spawnFallbackCar(x: number, z: number, yaw: number, color: number): THREE.Mesh | null {
    if (!this.fallbackGeo) {
      const parts: THREE.BufferGeometry[] = [];
      const push = (g: THREE.BufferGeometry, hex: number, px: number, py: number, pz: number) => { g.translate(px, py, pz); parts.push(tint(g.toNonIndexed(), hex)); };
      push(new THREE.BoxGeometry(1.8, 0.55, 4.3), color, 0, 0.55, 0);
      push(new THREE.BoxGeometry(1.6, 0.5, 2.1), 0x181c22, 0, 1.05, -0.2);
      push(new THREE.BoxGeometry(1.9, 0.18, 4.5), 0x0d0f12, 0, 0.25, 0);
      const geo = mergeGeometries(parts, false);
      parts.forEach((g) => g.dispose());
      if (!geo) return null;
      this.fallbackGeo = geo;
    }
    const mesh = new THREE.Mesh(this.fallbackGeo, mats.std({ vertexColors: true, roughness: 0.5, metalness: 0.3 }));
    mesh.position.set(x, 0, z); mesh.rotation.y = yaw; mesh.castShadow = false;
    this.dynGroup.add(mesh);
    this.fallback.push(mesh);
    return mesh;
  }

  private spawnBaitAndDecoy() {
    this.clearCars();
    const [sx, sz] = this.switchPos();
    // Watched bait car parked by the depot, decoy parked at the switch.
    const bait = this.spawnReal(this.carKind(), CX + 2, CZ + 4, 0, 0xd8b02a);
    if (bait) this.bait = bait; else this.spawnFallbackCar(CX + 2, CZ + 4, 0, 0xd8b02a);
    const decoy = this.spawnReal(this.carKind(), sx + 8, sz + 4, Math.PI / 2, 0x2f6fd8);
    if (decoy) this.decoy = decoy; else this.spawnFallbackCar(sx + 8, sz + 4, Math.PI / 2, 0x2f6fd8);
  }

  private clearCars() {
    for (const v of [this.bait, this.decoy, this.chased]) {
      if (v && !v.destroyed && this.game.player.vehicle !== v) {
        try { this.game.removeVehicle(v); } catch { /* already gone */ }
      }
    }
    this.bait = this.decoy = this.chased = null;
    this.fallbackChased = null;
    for (const m of this.fallback) { this.dynGroup.remove(m); }
    this.fallback.length = 0;
  }

  private steerTo(v: Vehicle, tx: number, tz: number, throttle: number): number {
    const dx = tx - v.position.x, dz = tz - v.position.z;
    const dist = Math.hypot(dx, dz);
    const off = Math.atan2(dx, dz) - v.yaw;
    v.input.steer = Math.max(-1, Math.min(1, -Math.atan2(Math.sin(off), Math.cos(off)) * 1.6));
    v.input.throttle = throttle;
    v.input.handbrake = false;
    return dist;
  }

  private doSwitch() {
    if (!this.active) return;
    const [sx, sz, fx, fz] = this.switchPos();
    this.switches++;
    const last = this.idx >= COUNT - 1;
    // The watched bait car is swapped out; the decoy takes the cameras.
    if (this.bait && !this.bait.destroyed && this.game.player.vehicle !== this.bait) {
      try { this.game.removeVehicle(this.bait); } catch { /* already gone */ }
    }
    this.bait = null;
    this.chaseT = CHASE_T;
    if (this.decoy && !this.decoy.destroyed) {
      this.decoy.driver = 'ai';
      this.chased = this.decoy;
      this.decoy = null;
      this.chaseTargetX = fx; this.chaseTargetZ = fz;
      this.game.hud.toast('CAMERAS CHASE THE DECOY!', `Switch ${this.switches}/${COUNT} - +${PAY.job} dollars`);
    } else if (this.fallback.length) {
      const mesh = this.fallback[this.fallback.length - 1];
      this.fallbackChased = { mesh, tx: fx, tz: fz, yaw: 0 };
      this.game.hud.toast('CAMERAS CHASE THE DECOY!', `Switch ${this.switches}/${COUNT} - +${PAY.job} dollars`);
    } else {
      this.game.hud.toast('SWAP MADE!', `Switch ${this.switches}/${COUNT} - +${PAY.job} dollars`);
    }
    this.game.bus.emit('cash', { amount: PAY.job, reason: 'bait car switch' });
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/success_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    this.idx++;
    if (this.idx >= COUNT) { this.finish(true); return; }
    // Next switch point: a fresh decoy waits there (the chased car is the
    // second car, so the total stays at two).
    const [nx, nz] = this.switchPos();
    const next = this.spawnReal(this.carKind(), nx + 8, nz + 4, Math.PI / 2, 0x2f6fd8);
    if (next) this.decoy = next;
    else this.spawnFallbackCar(nx + 8, nz + 4, Math.PI / 2, 0x2f6fd8);
    this.windowLeft = WINDOW;
    this.showSwitch();
  }
  private chaseTargetX = 0;
  private chaseTargetZ = 0;

  private showSwitch() {
    const [x, z] = this.switchPos();
    this.blip.x = x; this.blip.z = z; this.blip.color = '#ffd23f'; this.blip.size = 10;
    this.switchRing.set(x, 0.06, z, 3);
    this.switchRing.setColor(0xffd23f);
    this.switchRing.setVisible(true);
  }

  private missSwitch() {
    this.missed++;
    this.timeLeft = Math.max(0, this.timeLeft - 10);
    try { this.game.wanted?.addHeat(15); } catch { /* heat optional */ }
    this.game.hud.toast('SWITCH MISSED', '-10 s and +15 heat - the cameras found you');
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    this.idx++;
    if (this.idx >= COUNT) { this.finish(false); return; }
    this.clearCars();
    const [x, z] = this.switchPos();
    const decoy = this.spawnReal(this.carKind(), x + 8, z + 4, Math.PI / 2, 0x2f6fd8);
    if (decoy) this.decoy = decoy; else this.spawnFallbackCar(x + 8, z + 4, Math.PI / 2, 0x2f6fd8);
    this.windowLeft = WINDOW;
    this.showSwitch();
  }

  private finish(ok: boolean) {
    this.runs++;
    if (ok && this.switches >= COUNT) {
      this.game.bus.emit('cash', { amount: PAY.heist, reason: 'bait car switchback complete' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'bait-car-switchback', text: `4 switches, ${this.missed} missed - +${PAY.heist} dollars heist bonus` });
      this.game.hud.toast('HEIST BONUS!', `All 4 switches - +${PAY.heist} dollars`);
      try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/success_001.ogg', { volume: 0.6 }); } catch { /* optional */ }
    } else if (!ok) {
      this.game.bus.emit('mission', { kind: 'fail', id: 'bait-car-switchback', text: 'The cameras found you - switch missed' });
      this.game.hud.toast('SWITCHBACK OVER', 'The cameras found you');
    }
    this.stop();
  }

  start() { this.startRun(true); }

  private startRun(force: boolean) {
    if (this.disposed || this.active || this.cooldown > 0 || this.game.dead) return;
    if (!this.open()) { this.game.hud.toast('SWITCHBACK CLOSED', 'Bait car switchbacks run 18:00-23:00'); return; }
    if (!force) {
      const p = this.game.player.position;
      if (Math.hypot(p.x - CX, p.z - CZ) > 8) { this.game.hud.toast('BAIT SWITCHBACK', 'Go to the BAIT neon at the blip first'); return; }
    }
    this.active = true;
    this.idx = 0; this.switches = 0; this.missed = 0;
    this.timeLeft = DURATION; this.windowLeft = WINDOW; this.acc = 0;
    this.dynGroup.visible = true;
    this.startRing.set(CX, 0.06, CZ, 3);
    this.startRing.setColor(this.open() ? 0xffd23f : 0x666666);
    this.startRing.setVisible(true);
    this.spawnBaitAndDecoy();
    this.showSwitch();
    this.game.bus.emit('mission', { kind: 'start', id: 'bait-car-switchback', text: '4 switches in 4 minutes - fool the cameras, chase the decoy' });
    this.game.hud.toast('BAIT SWITCHBACK LIVE', `4 switches - each +${PAY.job} dollars, all 4 +${PAY.heist} dollars`);
  }

  stop() {
    if (!this.active) return;
    this.active = false;
    this.clearCars();
    this.dynGroup.visible = false;
    this.switchRing.setVisible(false);
    // Start marker is static dressing: never hide it just because no run is active.
    this.startRing.set(CX, 0.06, CZ, 3);
    this.startRing.setColor(this.open() ? 0xffd23f : 0x666666);
    this.startRing.setVisible(true);
    this.setHud('');
    this.cooldown = COOLDOWN;
  }

  busy(): boolean { return this.active; }

  debug() {
    return {
      active: this.active, visible: this.group.visible || this.dynGroup.visible,
      idx: this.idx, count: COUNT, switches: this.switches, missed: this.missed,
      timeLeft: this.active ? Math.max(0, Math.round(this.timeLeft * 10) / 10) : 0,
      windowLeft: this.active ? Math.max(0, Math.round(this.windowLeft * 10) / 10) : 0,
      open: this.open(), runs: this.runs, bait: !!this.bait, decoy: !!this.decoy, chased: !!this.chased, x: CX, z: CZ,
    };
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private driveChased(dt: number) {
    if (this.chased && !this.chased.destroyed) {
      this.chaseT -= dt;
      if (this.steerTo(this.chased, this.chaseTargetX, this.chaseTargetZ, 0.7) < 6 || this.chaseT <= 0) {
        const v = this.chased;
        if (!v.destroyed && this.game.player.vehicle !== v) { try { this.game.removeVehicle(v); } catch { /* gone */ } }
        this.chased = null;
      }
      return;
    }
    const f = this.fallbackChased;
    if (f) {
      this.chaseT -= dt;
      const dx = f.tx - f.mesh.position.x, dz = f.tz - f.mesh.position.z;
      const dist = Math.hypot(dx, dz);
      f.yaw = Math.atan2(dx, dz);
      if (dist < 6 || this.chaseT <= 0) {
        this.dynGroup.remove(f.mesh);
        const i = this.fallback.indexOf(f.mesh); if (i >= 0) this.fallback.splice(i, 1);
        this.fallbackChased = null;
      } else {
        f.mesh.position.x += Math.sin(f.yaw) * 9 * dt;
        f.mesh.position.z += Math.cos(f.yaw) * 9 * dt;
        f.mesh.rotation.y = f.yaw;
      }
    }
  }

  update(dt: number) {
    if (this.disposed) return;
    if (this.cooldown > 0) this.cooldown -= dt;
    const cam = this.game.gfx.camera.position;
    const camNear = Math.hypot(cam.x - CX, cam.z - CZ) < NEAR;
    this.group.visible = camNear;
    // dynGroup holds only live bait/decoy cars (and the live switch ring): visible only while a run is active.
    this.dynGroup.visible = this.active;
    if (!camNear && !this.active) { this.setHud(''); return; }
    const p = this.game.player.position;
    if (!this.active) {
      if (camNear) {
        this.startRing.set(CX, 0.06, CZ, 3 + Math.sin(this.game.time * 3) * 0.3);
        this.startRing.setColor(this.open() ? 0xffd23f : 0x666666);
        this.startRing.setVisible(true);
        this.blip.x = CX; this.blip.z = CZ; this.blip.color = this.open() ? '#ffd23f' : '#888888'; this.blip.size = 10;
        this.game.frameBlips.push(this.blip);
        if (!this.game.dead && Math.hypot(p.x - CX, p.z - CZ) < 8) {
          if (this.open() && this.cooldown <= 0) {
            (this.game as any).interact?.offer({
              id: 'bait-car-switchback-start', x: CX, y: 1, z: CZ, r: 8, priority: 4, vehicleOk: true,
              label: `Start the switchback - 4 switches, all 4 pays ${PAY.heist} dollars`,
              act: () => this.startRun(false),
            });
          } else {
            this.setHud(this.open() ? `BAIT SWITCHBACK - restocking (${Math.ceil(Math.max(0, this.cooldown))}s)` : 'BAIT SWITCHBACK - 18:00-23:00 - cameras off duty by day');
          }
        } else this.setHud(camNear ? `BAIT SWITCHBACK - 18:00-23:00 - ${this.runs} finished` : '');
      }
      return;
    }
    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.game.hud.toast('OUT OF TIME', `Switchback over - ${this.switches}/${COUNT} switches`); this.stop(); return; }
    this.driveChased(dt);
    // 1 Hz: switch-window check.
    this.acc += dt;
    if (this.acc >= 1) {
      this.acc = 0;
      this.windowLeft -= 1;
      if (this.windowLeft <= 0) this.missSwitch();
    }
    if (!this.active) return; // missSwitch may have ended the run
    const [sx, sz] = this.switchPos();
    this.game.frameBlips.push(this.blip);
    this.switchRing.set(sx, 0.06, sz, 3 + Math.sin(this.game.time * 5) * 0.2);
    this.switchRing.setColor(this.windowLeft < 10 ? 0xff5a3a : 0xffd23f);
    this.switchRing.setVisible(true);
    if (!this.game.dead && Math.hypot(p.x - sx, p.z - sz) < SWITCH_R) {
      (this.game as any).interact?.offer({
        id: 'bait-car-switchback-switch', x: sx, y: 1.3, z: sz, r: SWITCH_R, priority: 6, vehicleOk: true,
        label: `SWAP INTO THE DECOY ${this.idx + 1}/${COUNT} - cameras chase it, +${PAY.job} dollars`,
        act: () => this.doSwitch(),
      });
    }
    const mins = Math.floor(Math.max(0, this.timeLeft) / 60), secs = Math.floor(Math.max(0, this.timeLeft) % 60);
    this.setHud(`SWITCH ${this.idx + 1}/${COUNT} - ${mins}:${String(secs).padStart(2, '0')} left - window ${Math.ceil(Math.max(0, this.windowLeft))}s - swap into the decoy at the blip`);
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.clearCars();
    try { this.startRing.remove(); this.switchRing.remove(); this.cones.dispose(); } catch { /* already gone */ }
    this.game.gfx.scene.remove(this.group);
    this.game.gfx.scene.remove(this.dynGroup);
    if (this.fallbackGeo) { this.fallbackGeo.dispose(); this.fallbackGeo = null; }
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).baitCarSwitchback;
  }
}

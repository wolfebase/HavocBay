/**
 * S1646 - Plate Swap Pursuit: change the face, drop the heat.
 * Night (17:00-23:00) at the (228, 340) plate rig, on the pavement of
 * street z = 328. Show spot: 228, 2, 355, looking north at the hub.
 * Moved from (229, 262), inside a building. Police track your PLATE,
 * not you: swap plates at speed at one of 4 blipped rigs and they lose the
 * trail, hunting the old plate (a ghost) while you slip away - each fast swap
 * pays PAY.job and cuts 15 heat. Swap slow and they close in: -10 s, +10
 * heat, and the trail snaps back to you. All 4 swaps pays PAY.gig.
 * 4-minute pursuit, at most 2 police cars, one cone batch, one blip, 1 Hz checks.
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

const CX = 228, CZ = 340; // hub rig on the pavement south of street z = 328
const NEAR = 300;
const DURATION = 240; // 4 minutes
const COUNT = 4;
const WINDOW = 45; // seconds per rig before the trail snaps back to you
const SWAP_R = 10.5;
const FAST_KMH = 55;
const COOLDOWN = 20;
const GHOST_T = 9; // seconds police hunt the ghost plate after a fast swap

// Swap rigs on sidewalks / alleys / park, at least 14 m off both road
// lines, a loop: north-east, south-east, south-west, west of the hub.
const RIGS: readonly (readonly [number, number])[] = [
  [270, 288], [262, 376], [196, 376], [178, 364],
];

const _m = new THREE.Matrix4();
const _c = new THREE.Color();

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.attributes.position.count;
  const arr = new Float32Array(n * 3);
  _c.set(hex);
  for (let i = 0; i < n; i++) { arr[i * 3] = _c.r; arr[i * 3 + 1] = _c.g; arr[i * 3 + 2] = _c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return g;
}

function plateCode(): string {
  const l = 'ABCDEFGHJKMPRSTUVXYZ';
  return `${l[Math.floor(Math.random() * l.length)]}${l[Math.floor(Math.random() * l.length)]}-${10 + Math.floor(Math.random() * 89)}`;
}

export class PlateSwapPursuit implements System {
  static anchor = { x: CX, z: CZ, r: 140 };

  private group = new THREE.Group();
  private dynGroup = new THREE.Group();
  private ring!: InstHandle;
  private cones!: InstBatch;
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 10 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private idx = 0;
  private swaps = 0;
  private fast = 0;
  private timeLeft = 0;
  private windowLeft = 0;
  private acc = 0; // 1 Hz accumulator
  private respawnT = 0;
  private cooldown = 0;
  private runs = 0;
  private plate = 'HB-000';
  private ghostPlate = '';
  private ghostT = 0;
  private ghostX = 0; private ghostZ = 0; private ghostYaw = 0; private ghostSpeed = 0;
  private police: (Vehicle | null)[] = [null, null];
  // Fallback pursuit cars (only when game.spawnVehicle is missing): mats-built meshes.
  private fallback: THREE.Mesh[] = [];
  private fallbackGeo: THREE.BufferGeometry | null = null;
  private fallbackMat: THREE.Material | null = null;

  constructor(private game: Game) {
    (game as any).plateSwapPursuit = this;
    this.group.name = 'plate-swap-pursuit';
    this.dynGroup.name = 'plate-swap-pursuit-dyn';
    this.dynGroup.visible = false;
    this.plate = plateCode();
    this.build();
    this.game.gfx.scene.add(this.group);
    this.game.gfx.scene.add(this.dynGroup);
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 3, color: 0xffd23f, owner: this.group, visible: false });
    this.cones = inst.batch(prop('coneUnit'), 16, { owner: this.group, base: new THREE.Matrix4().makeScale(0.35, 0.7, 0.35) });
    this.placeCones();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffe9ad;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
    try {
      const phone = (this.game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'plate-swap-pursuit', name: 'PLATE SWAP', glyph: 'P', bg: '#1a4d8a',
        rows: () => [
          { t: 'Plate Swap Pursuit', s: this.active ? `Rig ${this.idx + 1}/${COUNT} - ${Math.ceil(Math.max(0, this.timeLeft))}s - plate ${this.plate}` : '17:00-23:00 - swap at speed, drop the heat', c: '#ffd23f' },
          { t: 'Start the pursuit', s: this.active ? 'Pursuit live' : `4 fast swaps pay ${PAY.gig} dollars`, act: () => this.start() },
        ],
      });
    } catch { /* phone optional */ }
  }

  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= 17 && h < 23; }
  private rigPos(i = this.idx): readonly [number, number] { return RIGS[i] ?? RIGS[0]; }

  private build() {
    // Hub faces south (+z) toward the show spot at (228, 2, 355).
    props.add(this.group, 'neon', { x: CX, y: 4.2, z: CZ, text: 'PLATES', color: 0x35e0ff });
    props.add(this.group, 'gantry', { x: CX, z: CZ + 5, rotY: Math.PI / 2, text: 'PLATE SWAP', color: 0x35e0ff });
    props.add(this.group, 'lamp', { x: CX - 6, z: CZ + 7 });
    props.add(this.group, 'crates', { x: CX + 6, z: CZ + 8, rotY: 0.3 });
    props.add(this.group, 'barrels', { x: CX - 7.5, z: CZ + 9, rotY: -0.2, color: 0x2f6fd8 });
    props.add(this.group, 'barrier', { x: CX + 4, z: CZ + 9.5, rotY: -0.1, color: 0xd8452f });
    // One small sign per swap rig, turned toward its road.
    const rots = [Math.PI / 2, 0, -Math.PI / 2, 0];
    for (let i = 0; i < RIGS.length; i++) {
      props.add(this.group, 'sign', { x: RIGS[i][0], z: RIGS[i][1], rotY: rots[i], text: 'PLATES', color: 0x35e0ff });
    }
  }

  private placeCones() {
    let i = 0;
    for (const [x, z] of RIGS) {
      for (let k = 0; k < 4 && i < 16; k++) {
        const px = x + (k - 1.5) * 1.7, pz = z + 2.6 + (k % 2) * 0.6;
        _m.makeTranslation(px, 0, pz);
        this.cones.setMatrixAt(i, _m);
        this.cones.setColorAt(i, new THREE.Color(k % 2 ? 0xff5a3a : 0xf2f2f2));
        i++;
      }
    }
  }

  private carKind(): string { return 'police' in VEHICLE_SPECS ? 'police' : ('sedan' in VEHICLE_SPECS ? 'sedan' : 'sedan'); }

  private spawnReal(x: number, z: number, yaw: number): Vehicle | null {
    const spawn = (this.game as any).spawnVehicle as ((k: string, p: THREE.Vector3, y: number, c?: number) => Vehicle) | undefined;
    if (typeof spawn !== 'function') return null;
    try {
      const v = spawn.call(this.game, this.carKind(), new THREE.Vector3(x, 0.9, z), yaw, 0x1a3a8a);
      v.input.handbrake = true;
      return v;
    } catch { return null; }
  }

  private spawnFallback(x: number, z: number, yaw: number): THREE.Mesh | null {
    if (!this.fallbackGeo) {
      const parts: THREE.BufferGeometry[] = [];
      const push = (g: THREE.BufferGeometry, hex: number, px: number, py: number, pz: number) => { g.translate(px, py, pz); parts.push(tint(g.toNonIndexed(), hex)); };
      push(new THREE.BoxGeometry(1.8, 0.55, 4.3), 0x1a3a8a, 0, 0.55, 0);
      push(new THREE.BoxGeometry(1.6, 0.5, 2.1), 0xe8ecf2, 0, 1.05, -0.2);
      push(new THREE.BoxGeometry(0.9, 0.22, 1.4), 0xff3344, 0, 1.32, -0.2);
      const geo = mergeGeometries(parts, false);
      parts.forEach((g) => g.dispose());
      if (!geo) return null;
      this.fallbackGeo = geo;
      this.fallbackMat = mats.std({ vertexColors: true, roughness: 0.5, metalness: 0.3 });
    }
    const mesh = new THREE.Mesh(this.fallbackGeo, this.fallbackMat!);
    mesh.position.set(x, 0, z); mesh.rotation.y = yaw; mesh.castShadow = false;
    this.dynGroup.add(mesh);
    this.fallback.push(mesh);
    return mesh;
  }

  private spawnPolice() {
    const p = this.game.player.position;
    const v = this.game.player.vehicle;
    const yaw = v ? v.yaw : this.game.player.facing ?? 0;
    for (let i = 0; i < 2; i++) {
      const back = 18 + i * 12;
      const x = p.x - Math.sin(yaw) * back + (i === 1 ? Math.cos(yaw) * 5 : 0);
      const z = p.z - Math.cos(yaw) * back - (i === 1 ? Math.sin(yaw) * 5 : 0);
      const car = this.spawnReal(x, z, yaw);
      if (car) { car.driver = 'ai'; this.police[i] = car; }
      else if (this.fallback.length < 2) this.spawnFallback(x, z, yaw);
    }
  }

  private clearPolice() {
    for (const v of this.police) {
      if (v && !v.destroyed && this.game.player.vehicle !== v) {
        try { this.game.removeVehicle(v); } catch { /* already gone */ }
      }
    }
    this.police = [null, null];
    for (const m of this.fallback) this.dynGroup.remove(m);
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

  private driveFallback(dt: number) {
    const p = this.game.player.position;
    const tx = this.ghostT > 0 ? this.ghostX : p.x;
    const tz = this.ghostT > 0 ? this.ghostZ : p.z;
    for (const m of this.fallback) {
      const dx = tx - m.position.x, dz = tz - m.position.z;
      const dist = Math.hypot(dx, dz);
      if (dist < 1) continue;
      const yaw = Math.atan2(dx, dz);
      m.rotation.y = yaw;
      const sp = this.ghostT > 0 ? 11 : 15;
      m.position.x += Math.sin(yaw) * sp * dt;
      m.position.z += Math.cos(yaw) * sp * dt;
    }
  }

  private showRig() {
    const [x, z] = this.rigPos();
    this.blip.x = x; this.blip.z = z; this.blip.color = '#35e0ff'; this.blip.size = 10;
    this.ring.set(x, 0.06, z, 3);
    this.ring.setColor(0x35e0ff);
    this.ring.setVisible(true);
  }

  private doSwap() {
    if (!this.active || this.disposed) return;
    const v = this.game.player.vehicle;
    const kmh = v && !v.destroyed ? v.speedKmh : 0;
    const fast = kmh >= FAST_KMH;
    this.swaps++;
    if (fast) {
      // The trail breaks: cops chase the old plate's last known position,
      // which fades forward along your old heading while you pull away.
      this.ghostPlate = this.plate;
      this.plate = plateCode();
      const p = v ? v.position : this.game.player.position;
      this.ghostX = p.x; this.ghostZ = p.z;
      this.ghostYaw = v ? v.yaw : this.game.player.facing ?? 0;
      this.ghostSpeed = 18; this.ghostT = GHOST_T;
      this.fast++;
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'fast plate swap' });
      try { this.game.wanted?.addHeat(-15); } catch { /* heat optional */ }
      this.game.hud.toast('PLATE SWAPPED AT SPEED!', `Cops chase ghost plate ${this.ghostPlate} - +${PAY.job} dollars, -15 heat`);
      try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/success_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    } else {
      // Slow swap: they close in on you.
      this.ghostT = 0;
      this.timeLeft = Math.max(0, this.timeLeft - 10);
      try { this.game.wanted?.addHeat(10); } catch { /* heat optional */ }
      this.game.hud.toast('TOO SLOW!', `-10 s and +10 heat - they are closing in (${Math.round(kmh)} km/h, need ${FAST_KMH})`);
      try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    }
    this.idx++;
    if (this.idx >= COUNT) { this.finish(true); return; }
    this.windowLeft = WINDOW;
    this.showRig();
  }

  private missRig() {
    this.timeLeft = Math.max(0, this.timeLeft - 10);
    try { this.game.wanted?.addHeat(10); } catch { /* heat optional */ }
    this.ghostT = 0; // trail snaps back to you
    this.game.hud.toast('RIG MISSED', '-10 s and +10 heat - the trail snaps back to you');
    this.idx++;
    if (this.idx >= COUNT) { this.finish(false); return; }
    this.windowLeft = WINDOW;
    this.showRig();
  }

  private finish(ok: boolean) {
    this.runs++;
    if (ok && this.swaps >= COUNT) {
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'plate swap pursuit complete' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'plate-swap-pursuit', text: `4 swaps, ${this.fast} at speed - +${PAY.gig} dollars gig bonus` });
      this.game.hud.toast('PURSUIT BEAT!', `All 4 swaps, ${this.fast} at speed - +${PAY.gig} dollars`);
      try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/success_001.ogg', { volume: 0.6 }); } catch { /* optional */ }
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'plate-swap-pursuit', text: 'The pursuit caught the trail' });
      this.game.hud.toast('PURSUIT OVER', 'The cops kept the trail');
    }
    this.stop();
  }

  start() { this.startRun(true); }

  private startRun(force: boolean) {
    if (this.disposed || this.active || this.cooldown > 0 || this.game.dead) return;
    if (!this.open()) { this.game.hud.toast('PLATE SWAP CLOSED', 'Plate swaps run 17:00-23:00'); return; }
    if (!force) {
      const p = this.game.player.position;
      if (Math.hypot(p.x - CX, p.z - CZ) > 10) { this.game.hud.toast('PLATE SWAP', 'Go to the PLATES neon at the blip first'); return; }
      if (!this.game.player.vehicle) { this.game.hud.toast('PLATE SWAP', 'Get in a car first - speed is the whole trick'); return; }
    }
    this.active = true;
    this.idx = 0; this.swaps = 0; this.fast = 0;
    this.timeLeft = DURATION; this.windowLeft = WINDOW; this.acc = 0; this.respawnT = 0;
    this.plate = plateCode(); this.ghostPlate = ''; this.ghostT = 0;
    this.dynGroup.visible = true;
    this.spawnPolice();
    this.showRig();
    try { this.game.wanted?.addHeat(80); } catch { /* heat optional */ }
    this.game.bus.emit('mission', { kind: 'start', id: 'plate-swap-pursuit', text: '4 rigs in 4 minutes - swap plates at speed and drop the heat' });
    this.game.hud.toast('PLATE PURSUIT LIVE', `Plate ${this.plate} - fast swaps pay ${PAY.job} dollars and cut 15 heat, all 4 pay ${PAY.gig} dollars`);
  }

  stop() {
    if (!this.active) return;
    this.active = false;
    this.clearPolice();
    this.dynGroup.visible = false;
    this.ring.setVisible(false);
    this.setHud('');
    this.cooldown = COOLDOWN;
  }

  busy(): boolean { return this.active; }

  debug() {
    return {
      active: this.active, visible: this.group.visible || this.dynGroup.visible,
      idx: this.idx, count: COUNT, swaps: this.swaps, fast: this.fast,
      timeLeft: this.active ? Math.max(0, Math.round(this.timeLeft * 10) / 10) : 0,
      windowLeft: this.active ? Math.max(0, Math.round(this.windowLeft * 10) / 10) : 0,
      open: this.open(), runs: this.runs, plate: this.plate, ghost: this.ghostT > 0, ghostPlate: this.ghostPlate,
      police: this.police.filter(Boolean).length + this.fallback.length, x: CX, z: CZ,
    };
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    if (this.disposed) return;
    if (this.cooldown > 0) this.cooldown -= dt;
    const cam = this.game.gfx.camera.position;
    const camNear = Math.hypot(cam.x - CX, cam.z - CZ) < NEAR;
    this.group.visible = camNear;
    if (!camNear) { this.dynGroup.visible = false; this.setHud(''); return; }
    const p = this.game.player.position;
    if (!this.active) {
      this.dynGroup.visible = false;
      this.ring.set(CX, 0.06, CZ, 3 + Math.sin(this.game.time * 3) * 0.3);
      this.ring.setColor(this.open() ? 0x35e0ff : 0x666666);
      this.ring.setVisible(true);
      this.blip.x = CX; this.blip.z = CZ; this.blip.color = this.open() ? '#35e0ff' : '#888888'; this.blip.size = 10;
      this.game.frameBlips.push(this.blip);
      if (!this.game.dead && Math.hypot(p.x - CX, p.z - CZ) < 10) {
        if (this.open() && this.cooldown <= 0) {
          (this.game as any).interact?.offer({
            id: 'plate-swap-pursuit-start', x: CX, y: 1, z: CZ, r: 10, priority: 4, vehicleOk: true,
            label: `Start the plate pursuit - 4 rigs, all 4 pays ${PAY.gig} dollars`,
            act: () => this.startRun(false),
          });
        } else {
          this.setHud(this.open() ? `PLATE SWAP - restocking (${Math.ceil(Math.max(0, this.cooldown))}s)` : 'PLATE SWAP - 17:00-23:00 - cops off duty by day');
        }
      } else this.setHud(camNear ? `PLATE SWAP - 17:00-23:00 - ${this.runs} pursuits beat` : '');
      return;
    }
    this.dynGroup.visible = true;
    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.game.hud.toast('OUT OF TIME', `Pursuit over - ${this.swaps}/${COUNT} swaps`); this.stop(); return; }
    // Ghost plate drifts forward and fades; police follow it while it lives.
    if (this.ghostT > 0) {
      this.ghostT -= dt;
      this.ghostSpeed = Math.max(0, this.ghostSpeed - dt * 2.2);
      this.ghostX += Math.sin(this.ghostYaw) * this.ghostSpeed * dt;
      this.ghostZ += Math.cos(this.ghostYaw) * this.ghostSpeed * dt;
      if (this.ghostT <= 0) this.game.hud.toast('GHOST PLATE LOST', 'The trail went cold - drive');
    }
    const tx = this.ghostT > 0 ? this.ghostX : p.x;
    const tz = this.ghostT > 0 ? this.ghostZ : p.z;
    for (let i = 0; i < 2; i++) {
      const v = this.police[i];
      if (v) {
        if (v.destroyed) { this.police[i] = null; continue; }
        this.steerTo(v, tx, tz, this.ghostT > 0 ? 0.68 : 0.88);
      }
    }
    if (this.fallback.length) this.driveFallback(dt);
    // 1 Hz: rig window, police respawn.
    this.acc += dt;
    if (this.acc >= 1) {
      this.acc = 0;
      this.windowLeft -= 1;
      if (this.windowLeft <= 0) this.missRig();
      this.respawnT -= 1;
      if (this.active && this.police.every((v) => !v || v.destroyed) && this.fallback.length === 0 && this.respawnT <= 0) {
        this.respawnT = 5;
        this.spawnPolice();
      }
    }
    if (!this.active) return; // missRig / respawn may have ended the run
    const [sx, sz] = this.rigPos();
    this.game.frameBlips.push(this.blip);
    this.ring.set(sx, 0.06, sz, 3 + Math.sin(this.game.time * 5) * 0.2);
    this.ring.setColor(this.windowLeft < 10 ? 0xff5a3a : 0x35e0ff);
    this.ring.setVisible(true);
    if (!this.game.dead && Math.hypot(p.x - sx, p.z - sz) < SWAP_R) {
      const kmh = this.game.player.vehicle && !this.game.player.vehicle.destroyed ? Math.round(this.game.player.vehicle.speedKmh) : 0;
      (this.game as any).interact?.offer({
        id: 'plate-swap-pursuit-swap', x: sx, y: 1.3, z: sz, r: SWAP_R, priority: 6, vehicleOk: true,
        label: kmh >= FAST_KMH ? `SWAP PLATES AT SPEED ${this.idx + 1}/${COUNT} - +${PAY.job} dollars, -15 heat` : `SWAP PLATES ${this.idx + 1}/${COUNT} - too slow (${kmh}/${FAST_KMH} km/h)`,
        act: () => this.doSwap(),
      });
    }
    const mins = Math.floor(Math.max(0, this.timeLeft) / 60), secs = Math.floor(Math.max(0, this.timeLeft) % 60);
    this.setHud(`PLATE ${this.plate} - RIG ${this.idx + 1}/${COUNT} - ${mins}:${String(secs).padStart(2, '0')} - window ${Math.ceil(Math.max(0, this.windowLeft))}s${this.ghostT > 0 ? ` - COPS CHASE GHOST ${this.ghostPlate}` : ' - COPS ON YOU'}`);
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.clearPolice();
    try { this.ring.remove(); this.cones.dispose(); } catch { /* already gone */ }
    this.game.gfx.scene.remove(this.group);
    this.game.gfx.scene.remove(this.dynGroup);
    if (this.fallbackGeo) { this.fallbackGeo.dispose(); this.fallbackGeo = null; }
    if (this.fallbackMat) { this.fallbackMat.dispose(); this.fallbackMat = null; }
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).plateSwapPursuit;
  }
}

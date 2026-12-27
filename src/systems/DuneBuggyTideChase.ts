/**
 * S3620 - Dune Buggy Tide Chase, Flag Drain rebuild: the flag IS the tide.
 * Sunset Shore (369, 560), ground y 0, 16:00-20:00. At rest only a TIDE
 * CHASE sign and a 2.5 m ring; the dune-tent front, flags and buggies
 * appear only while a run is live. Four tide pools sit south, each with a sweeping
 * flag on a pole 3.4 m north of the pool: a pool only drains while its flag
 * tip covers the pool. Drain away from the flag and the hold costs 10 s.
 * Drain all 4 under the flag to bank PAY.job. The tide line still advances
 * 2 m every 20 s and floods pools it catches; a rival buggy patrols.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';

const CX = 369, CZ = 560;
const NEAR = 300;
const DURATION = 240;
const HOLD_S = 1.5;
const TIDE_START_Z = 552;
const TIDE_RATE = 0.1; // 2 m every 20 s
const OFF_FLAG_COST = 10;
const FLAG_LEN = 3.4;
const POOLS: { x: number; z: number }[] = [
  { x: 349, z: 572 },
  { x: 389, z: 580 },
  { x: 357, z: 590 },
  { x: 369, z: 600 },
];
const BUGGY_KINDS = ['buggy', 'dune-buggy', 'dune', 'sand-buggy', 'sand', 'beach-buggy'];

function buggyKind(): string {
  for (const k of BUGGY_KINDS) if (k in VEHICLE_SPECS) return k;
  return 'suv' in VEHICLE_SPECS ? 'suv' : 'sedan';
}

export class DuneBuggyTideChase implements System {
  static anchor = { x: CX, z: CZ, r: 80 };
  private group = new THREE.Group();
  private runGroup = new THREE.Group();
  private poolDiscs: InstHandle[] = [];
  private poolRings: InstHandle[] = [];
  private startRing!: InstHandle;
  private blip: Blip = { x: CX, z: CZ, color: '#39e6ff', size: 10 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private visible = false;
  private idx = 0;
  private elapsed = 0;
  private timeLeft = 0;
  private drained = 0;
  private flooded: boolean[] = POOLS.map(() => false);
  private flagPivots: THREE.Group[] = [];
  private flagMeshes: THREE.Mesh[] = [];
  private lamps: THREE.Mesh[] = [];
  private lampCovered: boolean[] = POOLS.map(() => false);
  private covered: boolean[] = POOLS.map(() => false);
  private flagT = 0;
  private runVisible = false;
  private tideVisible = false;
  private lastTideZ = NaN;
  private lastFlagYaw: number[] = POOLS.map(() => NaN);
  private lastFlagGlow = NaN;
  private flagGeo!: THREE.BufferGeometry;
  private lampGeo!: THREE.SphereGeometry;
  private flagMat = mats.unique({ color: 0xff6a3d, emissive: 0xff7a3d, emissiveIntensity: 1, roughness: 0.6, side: THREE.DoubleSide });
  private tideMesh!: THREE.Mesh;
  private playerBuggy: Vehicle | null = null;
  private rival: Vehicle | null = null;
  private parked: Vehicle | null = null;
  private patrolA = 0;
  private soundT = 0;

  constructor(private game: Game) {
    (game as any).duneBuggyTideChase = this;
    this.group.name = 'dune-buggy-tide-chase';
    this.runGroup.name = 'dune-buggy-tide-chase-run';
    this.runGroup.visible = false;
    this.group.add(this.runGroup);
    this.game.gfx.scene.add(this.group);
    this.buildFront();
    this.buildFlags();
    this.startRing = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 2.5, color: 0xffd23f, owner: this.group });
    for (let i = 0; i < POOLS.length; i++) {
      this.poolDiscs.push(inst.add('disc', { x: POOLS[i].x, y: 0.05, z: POOLS[i].z, scale: 3.2, color: 0x39e6ff, owner: this.group, visible: false }));
      this.poolRings.push(inst.add('ring', { x: POOLS[i].x, y: 0.07, z: POOLS[i].z, scale: 4.4, color: 0xffd23f, owner: this.group, visible: false }));
    }
    this.tideMesh = new THREE.Mesh(new THREE.BoxGeometry(90, 0.35, 1.2), this.flagMat);
    this.tideMesh.name = 'tide-line';
    this.tideMesh.position.set(CX, 0.25, TIDE_START_Z);
    this.tideMesh.castShadow = false;
    this.tideMesh.visible = false;
    this.runGroup.add(this.tideMesh);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#9beaff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.end(false, 'Down on the shore - chase over'); });
    try {
      const phone = (this.game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'tide-chase', name: 'TIDE CHASE', glyph: 'W', bg: '#0e5f8a',
        rows: () => [
          { t: 'Dune Buggy Tide Chase', s: this.active ? `Pool ${this.idx + 1}/4 - ${Math.ceil(this.timeLeft)}s left` : this.open() ? `Sunset Shore 369, 560 - drain under the flag, ${PAY.job} dollars` : 'Opens 16:00 - 20:00', c: '#9beaff' },
          { t: 'Start the chase', s: this.active ? 'Chase live' : '4 minutes, flags are the tide', act: () => this.start() },
        ],
      });
    } catch { /* phone optional */ }
  }

  private open(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= 16 && h < 20;
  }

  private setRunVisible(v: boolean) {
    if (v !== this.runVisible) { this.runVisible = v; this.runGroup.visible = v; }
  }
  private setTideVisible(v: boolean) {
    if (v !== this.tideVisible) { this.tideVisible = v; this.tideMesh.visible = v; }
  }

  /** One merged standing mesh (one shared vertex-colour material): dunes, coral-pole tent front, buggy rack, flag poles + lamp posts. */
  private buildFront() {
    const standing: THREE.BufferGeometry[] = [];
    const tint = (g: THREE.BufferGeometry, hex: number) => {
      const n = g.index ? g.toNonIndexed() : g;
      const c = new THREE.Color(hex);
      const a = new Float32Array(n.attributes.position.count * 3);
      for (let i = 0; i < a.length; i += 3) { a[i] = c.r; a[i + 1] = c.g; a[i + 2] = c.b; }
      n.setAttribute('color', new THREE.BufferAttribute(a, 3));
      standing.push(n);
    };
    const dune = (x: number, z: number, r: number, sx = 1, sz = 0.8, ry = 0) => {
      const g = new THREE.SphereGeometry(r, 18, 10).toNonIndexed();
      g.scale(sx, 0.125, sz);
      if (ry) g.rotateY(ry);
      g.translate(x, 0.05, z);
      tint(g, 0xd9b878);
    };
    dune(CX + 34, CZ - 2, 5, 1.3, 1, 0.25);
    dune(CX + 22, CZ - 12, 4.5, 1.2, 0.9, -0.2);
    dune(CX - 18, CZ + 14, 4, 1.2, 0.9, -0.35);
    dune(CX + 18, CZ + 16, 4, 1.2, 0.9, 0.3);
    dune(CX - 8, CZ + 34, 3.5, 1.1, 0.8, 0.15);
    dune(CX + 8, CZ + 36, 3.5, 1.1, 0.8, -0.15);

    const CORAL = 0xff6a4a, TURQ = 0x2fb7c6, CREAM = 0xf2ece0, WOOD = 0x8a5a3a, DARK = 0x3a322a;
    const box = (w: number, h: number, d: number, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0, hex = WOOD) => {
      const g = new THREE.BoxGeometry(w, h, d);
      if (rx) g.rotateX(rx); if (ry) g.rotateY(ry); if (rz) g.rotateZ(rz);
      g.translate(x, y, z);
      tint(g, hex);
    };
    const pole = (x: number, z: number, h: number, hex = CORAL) => {
      const g = new THREE.CylinderGeometry(0.09, 0.12, h, 8);
      g.translate(x, h / 2, z);
      tint(g, hex);
    };
    // Tent front: 4 coral poles, peaked turquoise canvas, cream valance, back wall.
    const tz = CZ - 6;
    pole(CX - 4.6, tz - 1.1, 4.4); pole(CX + 4.6, tz - 1.1, 4.4);
    pole(CX - 4.6, tz + 1.1, 4.4); pole(CX + 4.6, tz + 1.1, 4.4);
    box(10.4, 0.18, 2.6, CX, 4.15, tz - 0.55, 0.42, 0, 0, TURQ);
    box(10.4, 0.18, 2.6, CX, 4.15, tz + 0.55, -0.42, 0, 0, TURQ);
    box(10.4, 0.5, 0.12, CX, 3.55, tz + 1.35, 0, 0, 0, CREAM);
    box(9.6, 3.6, 0.14, CX, 1.8, tz - 1.25, 0, 0, 0, CREAM);
    box(9.6, 0.35, 0.2, CX, 3.7, tz - 1.25, 0, 0, 0, CORAL);
    // Buggy rack: two side frames + cross bars + three low buggy silhouettes, east of the tent.
    const rx = CX + 9, rz = CZ - 8;
    for (const e of [-1, 1]) {
      box(0.22, 2.2, 0.22, rx + e * 2.4, 1.1, rz - 1.4, 0, 0, 0, DARK);
      box(0.22, 2.2, 0.22, rx + e * 2.4, 1.1, rz + 1.4, 0, 0, 0, DARK);
      box(0.2, 0.2, 3, rx + e * 2.4, 2.15, rz, 0, 0, 0, DARK);
    }
    box(5, 0.2, 0.2, rx, 2.15, rz - 1.4, 0, 0, 0, DARK);
    box(5, 0.2, 0.2, rx, 2.15, rz + 1.4, 0, 0, 0, DARK);
    box(5, 0.2, 0.2, rx, 0.9, rz, 0, 0, 0, DARK);
    for (let i = -1; i <= 1; i++) {
      box(1.5, 0.35, 0.7, rx + i * 1.7, 1.15, rz, 0, 0, 0, i === 0 ? CORAL : TURQ);
      box(0.8, 0.4, 0.6, rx + i * 1.7, 1.5, rz, 0, 0, 0, DARK);
      for (const e of [-1, 1]) {
        const w = new THREE.CylinderGeometry(0.32, 0.32, 0.22, 12);
        w.rotateZ(Math.PI / 2); w.translate(rx + i * 1.7 + e * 0.55, 0.35, rz + e * 0.62);
        tint(w, DARK);
      }
    }
    // Flag poles + lamp posts beside each pool (flag pivots are built separately).
    for (const p of POOLS) {
      pole(p.x, p.z - FLAG_LEN, 3.4, CORAL);
      const g = new THREE.CylinderGeometry(0.06, 0.08, 1.1, 8);
      g.translate(p.x + 2.2, 0.55, p.z);
      tint(g, DARK);
    }
    // Only the TIDE CHASE sign stays at rest; the other props are run-only.
    props.add(this.group, 'sign', { x: CX - 7, z: CZ - 3, rotY: Math.PI, text: 'TIDE CHASE', color: CORAL });
    props.add(this.runGroup, 'lamp', { x: CX + 5, z: CZ - 2 });
    props.add(this.runGroup, 'stall', { x: CX - 11, z: CZ - 1, rotY: Math.PI, text: 'FLAG DRAINS', color: TURQ });
    props.add(this.runGroup, 'desk', { x: CX + 9, z: CZ + 2, rotY: Math.PI, text: 'START' });
    props.add(this.runGroup, 'barrels', { x: CX + 13, z: CZ - 3 });
    props.add(this.runGroup, 'cones', { x: CX - 4, z: CZ + 2, rotY: 0.3 });
    const geo = mergeGeometries(standing, false);
    standing.forEach((g) => g.dispose());
    if (geo) {
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.9 }));
      mesh.name = 'tide-chase-standing'; mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
  }

  /** Sweeping tide flags + pool lamps, all on the one unique emissive material. */
  private buildFlags() {
    this.flagGeo = new THREE.BufferGeometry();
    this.flagGeo.setAttribute('position', new THREE.Float32BufferAttribute([
      0, 0, 0, FLAG_LEN, -0.15, 0, FLAG_LEN, -1.0, 0,
      0, 0, 0, FLAG_LEN, -1.0, 0, FLAG_LEN, -0.15, 0,
    ], 3));
    this.flagGeo.setAttribute('uv', new THREE.Float32BufferAttribute([0, 0, 1, 0, 1, 1, 0, 0, 1, 1, 1, 0], 2));
    this.flagGeo.computeVertexNormals();
    this.lampGeo = new THREE.SphereGeometry(0.22, 10, 8);
    for (const p of POOLS) {
      const pivot = new THREE.Group();
      pivot.position.set(p.x, 3.35, p.z - FLAG_LEN);
      const flag = new THREE.Mesh(this.flagGeo, this.flagMat);
      flag.castShadow = false;
      pivot.add(flag);
      this.runGroup.add(pivot);
      this.flagPivots.push(pivot);
      const lamp = new THREE.Mesh(this.lampGeo, this.flagMat);
      lamp.position.set(p.x + 2.2, 1.15, p.z);
      lamp.castShadow = false;
      this.runGroup.add(lamp);
      this.lamps.push(lamp);
    }
  }

  private spawnBuggy(x: number, z: number, yaw: number, color: number): Vehicle | null {
    try {
      const v = this.game.spawnVehicle(buggyKind(), new THREE.Vector3(x, 0.9, z), yaw, color);
      v.input.handbrake = true;
      return v;
    } catch { return null; }
  }

  private start() {
    if (this.active || this.disposed || !this.open()) return;
    const dx = this.game.player.position.x - CX, dz = this.game.player.position.z - CZ;
    if (dx * dx + dz * dz > 16 * 16) { this.game.hud.toast('TIDE CHASE', 'Get to the shore flag first'); return; }
    const pb = this.spawnBuggy(CX - 8, CZ - 4, 0.5, 0xffd23f);
    const rv = this.spawnBuggy(CX + 8, CZ - 4, -0.5, 0xff4444);
    if (!pb || !rv) { this.clearBuggies(); return; }
    this.playerBuggy = pb; this.rival = rv;
    rv.driver = 'ai'; rv.input.handbrake = false;
    if (this.game.player.vehicle && this.game.player.vehicle !== pb) { try { this.game.player.exit(); } catch { /* keep driving */ } }
    if (!this.game.player.vehicle) { try { this.game.player.enter(pb); } catch { /* on foot is fine */ } }
    this.active = true; this.setRunVisible(true); this.setTideVisible(true); this.idx = 0; this.elapsed = 0; this.timeLeft = DURATION;
    this.drained = 0;
    this.flooded = POOLS.map(() => false);
    this.rivalTargetReset();
    for (let i = 0; i < POOLS.length; i++) {
      this.poolDiscs[i].setVisible(true);
      this.poolDiscs[i].setColor(0x39e6ff);
      this.poolRings[i].setVisible(i === 0);
    }
    this.startRing.setVisible(false);
    this.game.bus.emit('mission', { kind: 'start', id: 'dune-buggy-tide-chase', text: 'Drain 4 tide pools under the flag - the flag is the tide' });
    this.game.hud.toast('TIDE CHASE', '4 pools - drain only while the flag covers the pool');
    try { this.game.wanted?.addHeat?.(15); } catch { /* wanted optional */ }
    this.playSound(0.5);
  }

  private rivalTargetReset() { this.patrolA = 0; }

  /** act() of the drain offer: covered = flag over the pool, else 10 s penalty. */
  private tryDrain() {
    if (!this.active || this.idx >= POOLS.length) return;
    if (!this.covered[this.idx]) {
      this.timeLeft = Math.max(0, this.timeLeft - OFF_FLAG_COST);
      this.game.hud.toast('FLAG AWAY!', `The flag is not over pool ${this.idx + 1} - minus ${OFF_FLAG_COST} seconds`);
      this.playSound(0.4);
      if (this.timeLeft <= 0) this.end(false, 'Time up - the tide took the shore');
      return;
    }
    this.drain();
  }

  private drain() {
    this.poolDiscs[this.idx].setColor(0x3cdc5a);
    this.poolRings[this.idx].setVisible(false);
    this.drained++; this.idx++;
    this.playSound(0.6);
    this.game.hud.toast(`POOL ${this.drained} DRAINED`, `Flag drain ${this.drained}/4 - ${POOLS.length - this.drained} to go`);
    if (this.idx >= POOLS.length) { this.end(true, ''); return; }
    this.poolRings[this.idx].setVisible(true);
  }

  private end(won: boolean, why: string) {
    if (!this.active) return;
    this.active = false;
    this.setRunVisible(false);
    this.setTideVisible(false);
    this.setHud('');
    for (const d of this.poolDiscs) d.setVisible(false);
    for (const r of this.poolRings) r.setVisible(false);
    this.startRing.setVisible(true);
    this.clearBuggies();
    if (won) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'tide chase - 4 flag drains' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'dune-buggy-tide-chase' });
      this.game.hud.toast('TIDE CHASE WON', `All 4 pools drained under the flag - +${PAY.job} dollars`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'dune-buggy-tide-chase' });
      this.game.hud.toast('TIDE CHASE OVER', why || 'Out of time - the tide took the shore');
    }
  }

  private clearBuggies() {
    for (const v of [this.playerBuggy, this.rival]) {
      if (v && !v.destroyed && this.game.player.vehicle !== v) {
        try { v.input.throttle = 0; v.input.steer = 0; v.input.handbrake = true; this.game.removeVehicle(v); } catch { /* gone */ }
      }
    }
    this.playerBuggy = null; this.rival = null;
  }

  private driveRival(dt: number) {
    const r = this.rival;
    if (!r || r.destroyed) { this.rival = null; return; }
    this.patrolA += dt * 0.35;
    const tx = CX + Math.sin(this.patrolA) * 26;
    const tz = CZ + Math.cos(this.patrolA) * 26;
    const desired = Math.atan2(tx - r.position.x, tz - r.position.z);
    let diff = desired - r.yaw;
    while (diff > Math.PI) diff -= Math.PI * 2;
    while (diff < -Math.PI) diff += Math.PI * 2;
    r.input.steer = Math.max(-1, Math.min(1, -diff * 1.6));
    r.input.throttle = Math.hypot(tx - r.position.x, tz - r.position.z) < 3 ? 0.25 : 0.8;
    r.input.handbrake = false;
  }

  private updateFlags(dt: number) {
    this.flagT += dt;
    const glow = 1 + Math.sin(this.flagT * 4) * 0.25;
    if (Math.abs(glow - this.lastFlagGlow) > 0.005) { this.lastFlagGlow = glow; this.flagMat.emissiveIntensity = glow; }
    for (let i = 0; i < this.flagPivots.length; i++) {
      const yaw = -Math.sin(this.flagT * 0.9 + i * 1.7) * 1.15;
      if (Math.abs(yaw - this.lastFlagYaw[i]) > 1e-4) { this.lastFlagYaw[i] = yaw; this.flagPivots[i].rotation.y = yaw; }
      const cov = yaw < -0.62; // flag tip swung +z over its pool
      this.covered[i] = cov;
      if (cov !== this.lampCovered[i]) {
        this.lampCovered[i] = cov;
        const s = cov ? 1.4 : 0.85;
        this.lamps[i].scale.setScalar(s);
      }
    }
  }

  private playSound(vol: number) {
    this.soundT = 0.05;
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: vol, position: new THREE.Vector3(CX, 1, CZ) }); } catch { /* no audio */ }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  busy(): boolean { return this.active; }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    if ((cam.x - CX) ** 2 + (cam.z - CZ) ** 2 > NEAR * NEAR) {
      this.visible = false;
      if (this.group.visible) this.group.visible = false;
      if (!this.active) this.setHud('');
      return;
    }
    this.visible = true;
    if (!this.group.visible) this.group.visible = true;
    const hour = this.game.gfx.timeOfDay;
    this.startRing.setVisible(!this.active);
    if (!this.active) {
      this.setRunVisible(false);
      this.setTideVisible(false);
      if (this.open()) {
        const p = this.game.player.position;
        if (!this.game.dead && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 16 * 16) {
          (this.game as any).interact?.offer({
            id: 'dune-buggy-tide-chase-start', x: CX, y: 1, z: CZ, r: 6, priority: 5, vehicleOk: true,
            label: `Start Tide Chase - 4 flag drains, ${PAY.job} dollars`,
            act: () => this.start(),
          });
        }
      } else {
        this.setHud(`TIDE CHASE - opens 16:00 - 20:00 (now ${Math.floor(hour)}:${String(Math.floor((hour % 1) * 60)).padStart(2, '0')})`);
      }
      if (this.open()) this.setHud('');
      return;
    }
    this.setRunVisible(true);
    this.updateFlags(Math.min(dt, 0.05));
    this.elapsed += dt;
    this.timeLeft = Math.max(0, this.timeLeft - dt);
    const tideZ = TIDE_START_Z + this.elapsed * TIDE_RATE;
    if (tideZ !== this.lastTideZ) { this.lastTideZ = tideZ; this.tideMesh.position.z = tideZ; }
    this.setTideVisible(true);
    for (let i = this.idx; i < POOLS.length; i++) {
      if (!this.flooded[i] && tideZ >= POOLS[i].z) {
        this.flooded[i] = true;
        this.poolDiscs[i].setColor(0x2f6fd0);
        if (i === this.idx) this.game.hud.toast('TIDE HIT THE POOL!', `Pool ${i + 1} flooded - drain it under the flag, fast`);
      }
    }
    if (this.idx < POOLS.length) {
      const cur = POOLS[this.idx];
      this.blip.x = cur.x; this.blip.z = cur.z;
      this.game.frameBlips.push(this.blip);
      const p = this.game.player.position;
      if (!this.game.dead && (p.x - cur.x) ** 2 + (p.z - cur.z) ** 2 < 36) {
        (this.game as any).interact?.offer({
          id: `dune-buggy-tide-chase-pool-${this.idx}`, x: cur.x, y: 1, z: cur.z, r: 6, priority: 6, hold: HOLD_S, vehicleOk: true,
          label: this.covered[this.idx]
            ? `Drain pool ${this.idx + 1}/4 - flag is over it, hold to drain`
            : `Pool ${this.idx + 1}/4 - wait for the flag (draining now costs ${OFF_FLAG_COST}s)`,
          act: () => this.tryDrain(),
        });
      }
      this.setHud(`TIDE CHASE - pool ${this.idx + 1}/4 - ${this.covered[this.idx] ? 'FLAG OVER IT' : 'flag away'} - ${Math.ceil(this.timeLeft)}s left`);
    }
    this.driveRival(dt);
    if (this.timeLeft <= 0) this.end(false, 'Time up - the tide took the shore');
  }

  debug() {
    return {
      active: this.active, visible: this.visible, drained: this.drained,
      pool: this.idx + 1, timeLeft: Math.ceil(this.timeLeft),
      covered: this.covered.slice(), kind: buggyKind(), pools: POOLS.length,
    };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.setHud('');
    this.clearBuggies();
    if (this.parked && !this.parked.destroyed && this.game.player.vehicle !== this.parked) {
      try { this.game.removeVehicle(this.parked); } catch { /* gone */ }
    }
    this.parked = null;
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.flagMat.dispose();
    for (const d of this.poolDiscs) d.remove();
    for (const r of this.poolRings) r.remove();
    this.startRing.remove();
    this.hud?.remove();
    delete (this.game as any).duneBuggyTideChase;
  }
}

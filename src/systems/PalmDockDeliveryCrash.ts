import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { inst } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { mats } from '../render/Mats';
import { VEHICLE_SPECS } from '../entities/Vehicle';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';

// The fun is: the driver reacts - he swerves away from the last barrier you set, so you
// guess his next swerve and trap the gap, not the lane. Pavement west of street x = 492, ground y 0.
// One offer starts a 150 s run for PAY.petty. During a run the van shuttles along the
// pavement in two lanes (west 477, east 481); when he commits to a swerve the front lamp
// pulses and the nose leans - set a barrier on the lane he is heading for before he gets
// there. A barrier on a straight run costs 10 s and adds 25 heat. 6 traps pay PAY.job.
const CX = 480, CZ = -460;
const NEAR = 300;
const WEST_X = 477, EAST_X = 481;
const Z_MIN = -467.5, Z_MAX = -452.5;
const RUN_TIME = 150, NEED = 6, TRAP_WINDOW = 1.8;
const CORAL = 0xff6a4d, TURQ = 0x20d8c8, STEEL = 0x2b3a44, SAND = 0xd9b380, PALE = 0xcdf4ff;

type Side = 'west' | 'east';
type Phase = 'straight' | 'commit' | 'swerve' | 'trapped';

const _c = new THREE.Color();

function laneX(side: Side) { return side === 'west' ? WEST_X : EAST_X; }
function other(side: Side): Side { return side === 'west' ? 'east' : 'west'; }

export class PalmDockDeliveryCrash implements System {
  static anchor = { x: CX, z: CZ, r: 40 };
  private group = new THREE.Group();
  private ring!: ReturnType<typeof inst.add>;
  private mergedGeo: THREE.BufferGeometry | null = null;
  private lampMat = mats.unique({ color: 0x201a10, emissive: TURQ, emissiveIntensity: 0.6 });
  private lampGeo = new THREE.BoxGeometry(0.55, 0.28, 0.18);
  private lampMesh: THREE.Mesh;
  private runProps: THREE.Object3D[] = [];
  private barriers: THREE.Object3D[] = []; // [west, east]
  private van: any = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#20d8c8', size: 9, job: true };
  private disposed = false;
  private active = false;
  private remain = 0;
  private trapped = 0;
  private phase: Phase = 'straight';
  private phaseT = 0;
  private lane: Side = 'west';
  private target: Side = 'east';
  private vx = WEST_X;
  private vz = -464;
  private vdir = 1;
  private heading = 0;
  private swerveFrom = WEST_X;
  private lastBarrier: Side | null = null;
  private barrierSide: Side | null = null;
  private barrierZ = -460;
  private barrierT = 0;

  constructor(private game: Game) {
    (game as any).palmDockDeliveryCrash = this;
    this.group.name = 'palm-dock-delivery-crash';
    game.gfx.scene.add(this.group);
    this.buildDock();
    this.buildProps();
    this.lampMesh = new THREE.Mesh(this.lampGeo, this.lampMat);
    this.lampMesh.castShadow = false;
    this.lampMesh.visible = false;
    this.group.add(this.lampMesh);
    this.ring = inst.add('ring', { x: CX, y: 0.05, z: CZ, scale: 2.5, color: 0x20d8c8, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#aef6ee;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.hud.style.display = 'none';
    game.hud.region('bc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed) this.end(false); });
  }

  busy() { return this.active; }

  private part(parts: THREE.BufferGeometry[], hex: number, x: number, y: number, z: number, sx: number, sy: number, sz: number, ry = 0) {
    const g = new THREE.BoxGeometry(sx, sy, sz).toNonIndexed();
    if (ry) g.rotateY(ry);
    g.translate(x, y, z);
    _c.setHex(hex);
    const n = g.getAttribute('position').count, a = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) { a[i * 3] = _c.r; a[i * 3 + 1] = _c.g; a[i * 3 + 2] = _c.b; }
    g.setAttribute('color', new THREE.BufferAttribute(a, 3));
    parts.push(g);
  }

  // Coral dock front + barrier gantry + kerb rail in ONE merged mesh (vertex colours).
  private buildDock() {
    const p: THREE.BufferGeometry[] = [];
    this.part(p, SAND, 474.6, 0.35, CZ, 1.7, 0.7, 16.6); // plinth
    this.part(p, CORAL, 474.6, 1.95, CZ, 1.2, 2.5, 16); // dock front
    this.part(p, STEEL, 474.6, 3.75, CZ, 2.0, 0.35, 16.6); // roof slab
    this.part(p, TURQ, 475.28, 3.28, CZ, 0.16, 0.3, 16); // turquoise trim
    for (const dz of [-5.5, 0, 5.5]) {
      this.part(p, 0x1a8a94, 475.28, 1.45, CZ + dz, 0.14, 2.3, 1.4); // doors
      this.part(p, PALE, 475.28, 2.55, CZ + dz, 0.12, 0.9, 1.1); // windows
    }
    this.part(p, STEEL, 475.6, 1.7, CZ, 0.3, 3.4, 0.3); // gantry post, dock side
    this.part(p, STEEL, 482.4, 1.7, CZ, 0.3, 3.4, 0.3); // gantry post, kerb side
    this.part(p, STEEL, 479, 3.5, CZ, 7.2, 0.4, 0.4); // gantry beam
    this.part(p, TURQ, 479, 3.0, CZ, 4.2, 0.8, 0.12); // hanging panel
    this.part(p, STEEL, 482.8, 0.55, CZ, 0.12, 0.12, 18); // kerb rail top
    for (let dz = -8.5; dz <= 8.6; dz += 3.4) this.part(p, STEEL, 482.8, 0.28, CZ + dz, 0.12, 0.56, 0.12);
    this.part(p, TURQ, 482.8, 0.55, CZ - 9, 0.3, 0.3, 0.3);
    this.part(p, TURQ, 482.8, 0.55, CZ + 9, 0.3, 0.3, 0.3);
    const geo = mergeGeometries(p, false);
    p.forEach((g) => g.dispose());
    if (!geo) return;
    this.mergedGeo = geo;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.72, metalness: 0.15 }));
    mesh.name = 'palm-dock-front';
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
  }

  private buildProps() {
    // At rest only the DELIVERY neon (and the ring): the rest appear while a run is live.
    props.add(this.group, 'neon', { x: 475.35, y: 2.55, z: CZ, rotY: Math.PI / 2, text: 'DELIVERY', color: TURQ });
    const addRun = (kind: any, o: any) => {
      const obj = props.add(this.group, kind, o) as THREE.Object3D;
      obj.visible = false;
      this.runProps.push(obj);
      return obj;
    };
    addRun('lamp', { x: 476, z: -452.5, color: TURQ });
    addRun('floodlight', { x: 482.2, z: -467.5, rotY: Math.PI, color: TURQ });
    addRun('crates', { x: 475.6, z: -466.5, rotY: 0.3, color: 0xc98a4a });
    addRun('cones', { x: 482.3, z: -453.5, rotY: Math.PI / 2, color: 0xff7a2a });
    this.barriers[0] = addRun('barrier', { x: WEST_X, z: CZ, color: 0xff7a2a });
    this.barriers[1] = addRun('barrier', { x: EAST_X, z: CZ, color: 0xff7a2a });
  }

  start() {
    if (this.disposed || this.active) return;
    if (!charge(this.game, PAY.petty, 'swerve trap run')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars needed to run the dock`);
      return;
    }
    this.active = true;
    this.remain = RUN_TIME;
    this.trapped = 0;
    this.phase = 'straight'; this.phaseT = 3;
    this.lane = 'west'; this.target = 'east';
    this.vx = WEST_X; this.vz = -464; this.vdir = 1; this.heading = 0;
    this.lastBarrier = null; this.barrierSide = null; this.barrierT = 0;
    this.spawnVan();
    this.runProps.forEach((o) => { o.visible = true; });
    this.barriers.forEach((b) => { b.visible = false; }); // barriers appear only when set
    this.lampMesh.visible = true;
    this.game.bus.emit('mission', { kind: 'start', id: 'palm-dock-swerve-trap', text: 'Trap 6 swerves' });
    this.game.hud.toast('SWERVE TRAP', `Trap ${NEED} swerves - ${PAY.job} dollars`);
  }

  stop() { this.end(false); }

  private spawnVan() {
    try {
      const kind = 'delivery' in VEHICLE_SPECS ? 'delivery' : 'van';
      this.van = this.game.spawnVehicle(kind, new THREE.Vector3(WEST_X, 0.9, -464), 0, 0xf5efe6);
      this.van.input.handbrake = true; this.van.input.throttle = 0; this.van.input.steer = 0;
      this.van.driver = null;
    } catch { this.van = null; }
  }

  private removeVan() {
    if (this.van && !this.van.destroyed && this.game.player.vehicle !== this.van) {
      try { this.game.removeVehicle(this.van); } catch { /* already gone */ }
    }
    this.van = null;
  }

  private end(won: boolean) {
    if (!this.active) return;
    this.active = false;
    this.removeVan();
    this.lampMesh.visible = false;
    this.barrierSide = null;
    this.runProps.forEach((o) => { o.visible = false; });
    this.setHud('');
    if (won && this.trapped >= NEED) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'six swerves trapped' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'palm-dock-swerve-trap' });
      this.game.hud.toast('ALL SIX TRAPPED!', `+${PAY.job} dollars banked`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'palm-dock-swerve-trap' });
      this.game.hud.toast('RUN OVER', `${this.trapped} of ${NEED} swerves trapped - stake lost`);
    }
  }

  private setBarrier(side: Side) {
    if (!this.active || this.phase === 'trapped') return;
    this.lastBarrier = side;
    // Barrier goes ahead of the van in that lane.
    this.barrierZ = Math.max(Z_MIN, Math.min(Z_MAX, this.vz + this.vdir * 4.5));
    const obj = this.barriers[side === 'west' ? 0 : 1];
    this.barriers.forEach((b, i) => { b.visible = i === (side === 'west' ? 0 : 1); });
    obj.position.set(laneX(side), 0, this.barrierZ);
    this.barrierSide = side;
    this.barrierT = 3;
    if (this.phase === 'straight') {
      this.remain -= 10;
      try { this.game.wanted.addHeat(25); } catch { /* wanted optional */ }
      this.game.hud.toast('STRAIGHT RUN!', '-10 seconds and +25 heat - wait for a swerve');
      this.play('/assets/audio/kenney-impact-sounds/impactSoft_heavy_001.ogg', 0.5, laneX(side), this.barrierZ);
    } else if (this.phase === 'commit' && side === this.target) {
      this.game.hud.toast('TRAP SET!', 'He is coming for that lane - hold on');
      this.play('/assets/audio/kenney-interface-sounds/drop_002.ogg', 0.5, laneX(side), this.barrierZ);
    } else if (this.phase === 'commit') {
      // He dodges the barrier on his current lane and holds his line.
      this.phase = 'straight'; this.phaseT = 2.5;
      this.game.hud.toast('HE DODGES!', 'Driver swerved away from that barrier');
      this.play('/assets/audio/kenney-interface-sounds/error_004.ogg', 0.4, laneX(side), this.barrierZ);
    } else if (this.phase === 'swerve' && side === this.target) {
      this.game.hud.toast('TRAP SET!', 'Too late to move - he is trapped');
    } else {
      this.game.hud.toast('TOO LATE', 'He is already halfway across');
    }
  }

  private trap() {
    if (!this.active || this.phase === 'trapped') return;
    this.phase = 'trapped'; this.phaseT = 1.6;
    this.trapped++;
    this.lane = this.target;
    this.barrierSide = null;
    this.barriers.forEach((b) => { b.visible = false; });
    this.game.hud.toast(`SWERVE TRAPPED ${this.trapped}/${NEED}`, this.trapped >= NEED ? 'Banking the run!' : 'Driver stopped in the gap');
    this.play('/assets/audio/kenney-impact-sounds/impactSoft_heavy_001.ogg', 0.7, this.vx, this.vz);
    if (this.trapped >= NEED) this.end(true);
  }

  private play(path: string, volume: number, x: number, z: number) {
    try { (this.game as any).audio?.play?.(path, { volume, position: new THREE.Vector3(x, 1, z) }); } catch { /* audio optional */ }
  }

  private stepDriver(d: number) {
    this.phaseT -= d;
    let speed = 5.5;
    if (this.phase === 'commit') speed = 3.2;
    if (this.phase === 'trapped') speed = 0;
    this.vz += this.vdir * speed * d;
    if (this.vz > Z_MAX) { this.vz = Z_MAX; this.vdir = -1; }
    if (this.vz < Z_MIN) { this.vz = Z_MIN; this.vdir = 1; }
    // Heading: along travel, leaning toward the swerve target while committing / crossing.
    const base = this.vdir > 0 ? 0 : Math.PI;
    let lean = 0;
    if (this.phase === 'commit' || this.phase === 'swerve') lean = Math.max(-0.55, Math.min(0.55, (laneX(this.target) - this.vx) * 0.28));
    let dh = base + lean - this.heading;
    dh = Math.atan2(Math.sin(dh), Math.cos(dh));
    this.heading += dh * Math.min(1, d * 4);
    if (this.phase === 'swerve') {
      const t = 1 - Math.max(0, this.phaseT / TRAP_WINDOW);
      const s = t * t * (3 - 2 * t);
      this.vx = this.swerveFrom + (laneX(this.target) - this.swerveFrom) * s;
      if (this.barrierSide === this.target && Math.abs(this.vz - this.barrierZ) < 1.8) { this.trap(); return; }
      if (this.phaseT <= 0) {
        this.vx = laneX(this.target);
        if (this.barrierSide === this.target) this.trap();
        else { this.lane = this.target; this.beginStraight(); }
      }
    }
    if (this.phase === 'commit' && this.phaseT <= 0) {
      this.phase = 'swerve'; this.phaseT = TRAP_WINDOW; this.swerveFrom = this.vx;
    }
    if (this.phase === 'straight' && this.phaseT <= 0) this.beginCommit();
    if (this.phase === 'trapped' && this.phaseT <= 0) this.beginStraight();
    // Lamp: fast pulse while committing, bright while trapped, steady otherwise.
    const pulse = this.phase === 'commit' ? 0.5 + 0.5 * Math.sin(this.game.time * 14)
      : this.phase === 'swerve' ? 1.1
      : this.phase === 'trapped' ? 1.6 : 0.55;
    this.lampMat.emissiveIntensity = pulse;
  }

  private beginStraight() {
    this.phase = 'straight';
    this.phaseT = 2.8 + Math.random() * 0.8;
    this.vx = laneX(this.lane);
  }

  private beginCommit() {
    this.target = other(this.lane);
    // He swerves away from the last barrier you set: a barrier still standing on
    // his next lane makes him hold his line instead of swerving into it.
    if (this.barrierSide === this.target) {
      this.phase = 'straight'; this.phaseT = 2.5;
      this.game.hud.toast('HE DODGES!', 'Driver holds his line - that barrier was on his next lane');
      return;
    }
    this.phase = 'commit'; this.phaseT = TRAP_WINDOW;
    this.game.hud.toast('DRIVER COMMITTING!', 'Watch the lamp - set a barrier on his next lane');
  }

  private syncVan() {
    const v = this.van;
    if (!v || v.destroyed || this.game.player.vehicle === v) return;
    try {
      v.input.handbrake = true; v.input.throttle = 0; v.input.steer = 0;
      v.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
      v.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
      const h = this.heading / 2;
      v.body.setRotation({ x: 0, y: Math.sin(h), z: 0, w: Math.cos(h) }, true);
      v.body.setTranslation({ x: this.vx, y: 0.9, z: this.vz }, true);
      v.body.wakeUp();
      v.speed = this.phase === 'trapped' ? 0 : this.vdir * (this.phase === 'commit' ? 3.2 : 5.5);
    } catch { /* van gone mid-frame */ }
    this.lampMesh.position.set(this.vx + Math.sin(this.heading) * 2.7, 0.95, this.vz + Math.cos(this.heading) * 2.7);
    this.lampMesh.rotation.y = this.heading;
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    if (this.disposed) return;
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { this.setHud(''); return; }

    const p = this.game.player.position;
    const pDist2 = (p.x - CX) ** 2 + (p.z - CZ) ** 2;
    const inter = (this.game as any).interact;

    if (!this.active) {
      this.setHud('');
      if (inter && !this.game.dead && !this.game.player.vehicle && pDist2 < 36) {
        inter.offer({
          id: 'palm-dock-swerve-start', x: CX, y: 1, z: CZ, r: 6, priority: 3,
          label: `Swerve trap - ${NEED} traps, ${PAY.job} dollars (stake ${PAY.petty})`,
          act: () => this.start(),
        });
      }
      return;
    }

    this.remain -= d;
    if (this.remain <= 0) { this.end(false); return; }
    if (this.barrierSide && this.phase !== 'swerve') {
      this.barrierT -= d;
      if (this.barrierT <= 0) { this.barrierSide = null; this.barriers.forEach((b) => { b.visible = false; }); }
    }
    this.stepDriver(d);
    if (!this.active) return; // trapped the 6th swerve
    this.syncVan();
    this.game.frameBlips.push(this.blip);

    if (pDist2 < 6400) {
      this.setHud(this.phase === 'commit'
        ? `TRAPS ${this.trapped}/${NEED} - driver committing - ${Math.ceil(this.remain)}s`
        : `TRAPS ${this.trapped}/${NEED} - ${Math.ceil(this.remain)}s`);
    } else this.setHud('');

    if (inter && !this.game.dead && !this.game.player.vehicle && pDist2 < 256 && this.phase !== 'trapped') {
      const hot = this.phase === 'commit' || this.phase === 'swerve';
      const label = (side: Side) => hot
        ? `Set ${side.toUpperCase()} barrier - trap the swerve (${this.trapped}/${NEED})`
        : `Set ${side.toUpperCase()} barrier - straight run, -10s +25 heat`;
      inter.offer({ id: 'palm-dock-barrier-west', x: WEST_X, y: 1, z: CZ, r: 5.5, priority: hot ? 7 : 4, label: label('west'), act: () => this.setBarrier('west') });
      inter.offer({ id: 'palm-dock-barrier-east', x: EAST_X, y: 1, z: CZ, r: 5.5, priority: hot ? 7 : 4, label: label('east'), act: () => this.setBarrier('east') });
    }
  }

  debug() {
    return { active: this.active, visible: this.group.visible, trapped: this.trapped, remain: Math.max(0, Math.ceil(this.remain)), phase: this.phase, hasVan: !!this.van, vx: Math.round(this.vx * 10) / 10, vz: Math.round(this.vz * 10) / 10 };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.removeVan();
    this.game.gfx.scene.remove(this.group);
    this.mergedGeo?.dispose();
    this.lampGeo.dispose();
    this.lampMat.dispose();
    this.ring?.remove();
    this.hud?.remove();
    delete (this.game as any).palmDockDeliveryCrash;
  }
}

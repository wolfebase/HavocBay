import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import { VEHICLE_SPECS } from '../entities/Vehicle';
import { mats } from '../render/Mats';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { IS_TOUCH } from '../core/Tier';
import { keyHint } from '../ui/KeyHint';

const CX = 113, CZ = -258;
const STAGE_X = 113, STAGE_Z = -258; // 31 m east of the x=82 road, 12 m south of the z=-246 road: sidewalk strip
const HOME_X = 113, HOME_Z = -258, HOME_YAW = 0;
const NEAR = 300;
const OPEN_FROM = 12, OPEN_TO = 22;
const RUN_TIME = 60, STEPS = 8;
const SHORT_MAX = 0.35, LONG_MIN = 0.6, DOUBLE_GAP = 0.5;
type Step = 'F' | 'S' | 'T';
const ROUTINE: Step[] = ['F', 'F', 'S', 'F', 'T', 'F', 'S', 'T'];
const STEP_NAME: Record<Step, string> = { F: 'SHORT honk - step', S: 'LONG honk - spin', T: 'DOUBLE honk - turn' };

const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _c = new THREE.Color();
const _up = new THREE.Vector3(0, 1, 0);

export class HonkDanceCar implements System {
  static anchor = { x: CX, z: CZ, r: 140 };
  private group = new THREE.Group();
  private runGroup = new THREE.Group(); // neon, crates, cones, second lamp: visible only during a run
  private ring: InstHandle | null = null;
  private dots: InstBatch | null = null;
  private car: Vehicle | null = null;
  private fallback: THREE.Group | null = null;
  private fallbackGeos: THREE.BufferGeometry[] = [];
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: STAGE_X, z: STAGE_Z, color: '#ffd23f', size: 9 };
  private disposed = false;
  private open = false;
  private state: 'idle' | 'run' | 'done' = 'idle';
  private idx = 0;
  private timeLeft = 0;
  private stateT = 0;
  private best = 0;
  // pose + animation (drives the real car body or the fallback group)
  private px = HOME_X;
  private pz = HOME_Z;
  private yaw = HOME_YAW;
  private anim: { kind: Step | 'home' | 'victory'; t: number; dur: number; x0: number; z0: number; y0: number; x1: number; z1: number; y1: number } | null = null;
  // honk classification (input only)
  private holding = false;
  private holdT = 0;
  private pendingShort = -1; // time of a short honk awaiting a possible second one
  private dotsDirty = true;

  constructor(private game: Game) {
    (game as any).honkDanceCar = this;
    this.group.name = 'honk-dance-car';
    this.runGroup.name = 'honk-dance-car-run';
    this.runGroup.visible = false;
    this.group.add(this.runGroup);
    game.gfx.scene.add(this.group);
    try { this.best = Number(localStorage.getItem('havocbay-honk-dance-best') ?? 0) || 0; } catch { /* first run */ }
    this.build();
    this.spawnCar();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
  }

  private build() {
    props.add(this.group, 'stall', { x: STAGE_X, z: STAGE_Z - 6, rotY: -Math.PI / 2, text: 'HONK DANCE', color: 0x9a8f7a });
    props.add(this.runGroup, 'neon', { x: STAGE_X + 0.4, y: 4.2, z: STAGE_Z + 6, rotY: -Math.PI / 2, text: 'HONK', color: 0xff4fa3 });
    props.add(this.group, 'lamp', { x: STAGE_X + 5, z: STAGE_Z - 4 });
    props.add(this.runGroup, 'lamp', { x: STAGE_X + 5, z: STAGE_Z + 4 });
    props.add(this.runGroup, 'crates', { x: STAGE_X + 4.5, z: STAGE_Z - 8.5, rotY: 0.3, color: 0xd8a13a });
    props.add(this.runGroup, 'cones', { x: STAGE_X - 0.6, z: STAGE_Z - 9.5, color: 0xff8a2a });
    this.ring = inst.add('ring', { x: HOME_X, y: 0.06, z: HOME_Z, scale: 3.2, color: 0xffd23f, owner: this.group });
    // 8 progress dots in one batch above the stall
    this.dots = inst.batch('orb', STEPS, { owner: this.group, base: new THREE.Matrix4().makeScale(0.22, 0.22, 0.22) });
    this.refreshDots();
  }

  private spawnCar() {
    const kind = 'sports' in VEHICLE_SPECS ? 'sports' : 'sedan';
    try {
      const v = this.game.spawnVehicle(kind, new THREE.Vector3(HOME_X, 0.9, HOME_Z), HOME_YAW, 0xffd23f);
      if (!v) throw new Error('no vehicle');
      v.input.handbrake = true;
      (v as any)._noSleep = true;
      this.car = v;
    } catch {
      this.car = null;
      this.buildFallback();
    }
  }

  private buildFallback() {
    // Merged, multi-tone procedural car (8+ parts, vertex colours) - only if spawnVehicle is unavailable.
    const parts: THREE.BufferGeometry[] = [];
    const paint = new THREE.Color(0xffd23f), dark = new THREE.Color(0x1a1c20), glass = new THREE.Color(0x224455), trim = new THREE.Color(0xffffff);
    const add = (geo: THREE.BufferGeometry, c: THREE.Color, x: number, y: number, z: number) => {
      const g = geo.toNonIndexed(); g.translate(x, y, z);
      const n = g.attributes.position.count, arr = new Float32Array(n * 3);
      for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
      g.setAttribute('color', new THREE.BufferAttribute(arr, 3)); parts.push(g);
    };
    add(new THREE.BoxGeometry(1.7, 0.55, 3.6), paint, 0, 0.55, 0);
    add(new THREE.BoxGeometry(1.5, 0.5, 1.7), paint, 0, 1.05, -0.3);
    add(new THREE.BoxGeometry(1.3, 0.42, 1.5), glass, 0, 1.12, -0.3);
    add(new THREE.BoxGeometry(1.72, 0.12, 3.65), trim, 0, 0.34, 0);
    for (const sx of [-1, 1]) for (const sz of [-1.25, 1.25]) {
      const w = new THREE.CylinderGeometry(0.34, 0.34, 0.26, 12).rotateZ(Math.PI / 2);
      add(w, dark, sx * 0.82, 0.34, sz);
    }
    add(new THREE.BoxGeometry(1.5, 0.18, 0.1), dark, 0, 0.6, 1.82);
    add(new THREE.BoxGeometry(1.5, 0.18, 0.1), dark, 0, 0.6, -1.82);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.fallbackGeos.push(geo);
    this.fallback = new THREE.Group();
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.45, metalness: 0.3 }));
    mesh.castShadow = true;
    this.fallback.add(mesh);
    this.fallback.position.set(HOME_X, 0, HOME_Z);
    this.group.add(this.fallback);
  }

  private isOpen() {
    const h = this.game.gfx.timeOfDay;
    return h >= OPEN_FROM && h < OPEN_TO;
  }

  start() {
    if (!this.open || this.state !== 'idle') return;
    this.state = 'run'; this.idx = 0; this.timeLeft = RUN_TIME; this.stateT = 0;
    this.pendingShort = -1; this.holding = false; this.holdT = 0;
    this.dotsDirty = true;
    this.game.bus.emit('mission', { kind: 'start', id: 'honk-dance-car', text: 'Honk the 8-step routine' });
    this.game.hud.toast('HONK DANCE', 'Short = step, long = spin, double = turn');
  }

  stop() { this.cancel(); }

  private cancel() {
    if (this.state === 'idle') return;
    this.state = 'idle'; this.idx = 0; this.pendingShort = -1;
    this.startAnim('home', 0.7);
    this.dotsDirty = true;
  }

  busy() { return this.state === 'run' || this.state === 'done'; }

  private startAnim(kind: Step | 'home' | 'victory', dur: number) {
    const from = { x: this.px, z: this.pz, y: this.yaw };
    if (kind === 'F') {
      const nx = Math.min(119, Math.max(112, this.px + Math.sin(this.yaw) * 2.4));
      const nz = Math.min(-257, Math.max(-265, this.pz + Math.cos(this.yaw) * 2.4));
      this.anim = { kind, t: 0, dur: 0.55, x0: from.x, z0: from.z, y0: from.y, x1: nx, z1: nz, y1: from.y };
    } else if (kind === 'S') {
      this.anim = { kind, t: 0, dur: 1.0, x0: from.x, z0: from.z, y0: from.y, x1: from.x, z1: from.z, y1: from.y + Math.PI * 2 };
    } else if (kind === 'T') {
      this.anim = { kind, t: 0, dur: 0.6, x0: from.x, z0: from.z, y0: from.y, x1: from.x, z1: from.z, y1: from.y + Math.PI / 2 };
    } else if (kind === 'victory') {
      this.anim = { kind, t: 0, dur: 1.2, x0: from.x, z0: from.z, y0: from.y, x1: from.x, z1: from.z, y1: from.y + Math.PI * 4 };
    } else {
      this.anim = { kind, t: 0, dur, x0: from.x, z0: from.z, y0: from.y, x1: HOME_X, z1: HOME_Z, y1: HOME_YAW };
    }
  }

  private pose(x: number, z: number, yaw: number, hop: number) {
    this.px = x; this.pz = z; this.yaw = yaw;
    if (this.car && !this.car.destroyed) {
      try {
        this.car.body.wakeUp();
        this.car.body.setTranslation({ x, y: 0.9 + hop, z }, true);
        _q.setFromAxisAngle(_up, yaw);
        this.car.body.setRotation(_q, true);
        this.car.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
        this.car.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
        this.car.input.throttle = 0; this.car.input.steer = 0; this.car.input.handbrake = true;
      } catch { /* body already gone: keep tracking pose */ }
    } else if (this.fallback) {
      this.fallback.position.set(x, hop, z);
      this.fallback.rotation.y = yaw;
    }
  }

  private stepAnim(d: number) {
    const a = this.anim; if (!a) return;
    a.t += d;
    const k = Math.min(1, a.t / a.dur);
    const e = k * k * (3 - 2 * k);
    const hop = Math.sin(k * Math.PI) * (a.kind === 'S' || a.kind === 'victory' ? 0.45 : 0.22);
    const yaw = a.y0 + (a.y1 - a.y0) * e;
    this.pose(a.x0 + (a.x1 - a.x0) * e, a.z0 + (a.z1 - a.z0) * e, yaw, hop);
    if (k >= 1) {
      this.anim = null;
      this.pose(a.x1, a.z1, a.y1, 0);
      if (this.car) (this.car as any)._noSleep = false;
    }
  }

  private honkSound(long: boolean) {
    try {
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', {
        volume: 0.6, rate: long ? 0.7 : 1.15, position: new THREE.Vector3(this.px, 1.2, this.pz),
      });
    } catch { /* audio optional */ }
  }

  private classifyHold() {
    if (this.state !== 'run') return;
    const dur = this.holdT;
    if (dur >= LONG_MIN) { this.applyStep('S', dur); return; }
    if (dur <= SHORT_MAX) {
      const now = this.game.time;
      if (this.pendingShort >= 0 && now - this.pendingShort <= DOUBLE_GAP) {
        this.pendingShort = -1;
        this.applyStep('T', dur);
      } else {
        // Wait one DOUBLE_GAP window so a second quick honk can turn this into a turn.
        this.pendingShort = now;
      }
      return;
    }
    // Middle-length honk: treat as a short (step) rather than punishing a slow release.
    this.applyStep('F', dur);
  }

  private flushPending() {
    if (this.pendingShort < 0 || this.state !== 'run') return;
    if (this.game.time - this.pendingShort > DOUBLE_GAP) { this.pendingShort = -1; this.applyStep('F', 0); }
  }

  private applyStep(got: Step, _dur: number) {
    const want = ROUTINE[this.idx];
    if (got !== want) {
      this.game.hud.toast('WRONG HONK', `Reset - wanted ${STEP_NAME[want]}`);
      this.honkSound(false);
      this.idx = 0; this.pendingShort = -1;
      this.startAnim('home', 0.7);
      this.dotsDirty = true;
      return;
    }
    // Far honks cost time but still count.
    const p = this.game.player.position;
    const far = (p.x - this.px) ** 2 + (p.z - this.pz) ** 2 > 100;
    if (far) { this.timeLeft = Math.max(0, this.timeLeft - 10); this.game.hud.toast('TOO FAR', '-10 seconds - get closer'); }
    this.honkSound(got === 'S');
    this.idx++;
    this.startAnim(got, got === 'S' ? 1.0 : got === 'T' ? 0.6 : 0.55);
    this.dotsDirty = true;
    if (this.idx >= STEPS) this.finish();
  }

  private finish() {
    this.state = 'done'; this.stateT = 0;
    const used = RUN_TIME - this.timeLeft;
    if (!this.best || used < this.best) { this.best = used; try { localStorage.setItem('havocbay-honk-dance-best', String(Math.round(used))); } catch { /* ignore */ } }
    this.game.bus.emit('cash', { amount: PAY.gig, reason: 'honk dance gig' });
    this.game.bus.emit('mission', { kind: 'pass', id: 'honk-dance-car' });
    this.game.hud.toast('DANCE COMPLETE', `+${PAY.gig} dollars in ${Math.round(used)} seconds`);
    this.startAnim('victory', 1.2);
    this.dotsDirty = true;
  }

  private refreshDots() {
    if (!this.dots) return;
    for (let i = 0; i < STEPS; i++) {
      _m.makeTranslation(STAGE_X - 2.6 + i * 0.75, 3.4, STAGE_Z - 6);
      this.dots.setMatrixAt(i, _m);
      _c.set(this.state === 'idle' ? 0x55606a : i < this.idx ? 0x3cdc5a : i === this.idx ? 0xffd23f : 0x55606a);
      this.dots.setColorAt(i, _c);
    }
    this.dotsDirty = false;
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    this.group.visible = dx * dx + dz * dz < NEAR * NEAR;
    this.runGroup.visible = this.state !== 'idle';
    if (!this.group.visible) { this.setHud(''); return; }
    this.open = this.isOpen();
    if (this.dotsDirty) this.refreshDots();
    this.stepAnim(Math.min(dt, 0.05));
    if (this.state === 'done') {
      this.stateT += dt;
      if (this.stateT > 4) { this.state = 'idle'; this.idx = 0; this.startAnim('home', 0.7); this.dotsDirty = true; }
    }
    if (this.state === 'run') {
      this.timeLeft -= dt;
      if (this.timeLeft <= 0) {
        this.timeLeft = 0;
        this.game.bus.emit('mission', { kind: 'fail', id: 'honk-dance-car' });
        this.game.hud.toast('TIME UP', 'The crowd lost the beat');
        this.state = 'idle'; this.idx = 0; this.startAnim('home', 0.7); this.dotsDirty = true;
      }
    }
    // Honk input: only while a routine is live and the player is on foot near the stage.
    const player = this.game.player;
    const nearStage = player && !player.vehicle && (player.position.x - STAGE_X) ** 2 + (player.position.z - STAGE_Z) ** 2 < 64;
    if (this.state === 'run' && this.open && nearStage && !this.game.dead) {
      const down = !!(this.game as any).input?.down?.('KeyH');
      if (down && !this.holding) { this.holding = true; this.holdT = 0; }
      if (this.holding) {
        if (down) this.holdT += dt;
        else { this.holding = false; this.classifyHold(); }
      }
      this.flushPending();
    } else {
      this.holding = false;
    }
    // One start offer (R4): tap / E at the stall, on foot only.
    if (this.open && this.state === 'idle' && !player?.vehicle && !this.game.dead &&
        (player.position.x - STAGE_X) ** 2 + (player.position.z - STAGE_Z) ** 2 < 36) {
      (this.game as any).interact?.offer({
        id: 'honk-dance-car', x: STAGE_X, y: 1, z: STAGE_Z, r: 6, priority: 3,
        label: `Honk dance - ${PAY.gig} dollars (8 steps, 60 seconds)`,
        act: () => this.start(),
      });
      this.setHud(IS_TOUCH
        ? this.best ? `HONK DANCE - best ${Math.round(this.best)}s - tap the prompt to honk` : 'HONK DANCE - tap the prompt to honk (short step, long spin, double turn)'
        : this.best ? `HONK DANCE - best ${Math.round(this.best)}s - ${keyHint('H', true)} to dance` : `HONK DANCE - ${keyHint('H', true)} (short step, long spin, double turn)`);
    } else if (this.state === 'run') {
      if (IS_TOUCH && this.open && nearStage && !this.game.dead) {
        const want = ROUTINE[this.idx] ?? 'F';
        (this.game as any).interact?.offer({
          id: 'honk-dance-car-honk', x: STAGE_X, y: 1, z: STAGE_Z, r: 8, priority: 6,
          label: `Honk - ${STEP_NAME[want]}`, act: () => { if (this.state === 'run') this.applyStep(want, 0); },
        });
      }
      const want = ROUTINE[this.idx] ?? 'F';
      this.setHud(`${STEPS - this.idx} steps left - ${Math.ceil(this.timeLeft)}s - ${STEP_NAME[want]}${IS_TOUCH ? '' : want === 'F' ? ' - tap H' : want === 'S' ? ' - hold H one second' : ' - tap H twice'}`);
    } else {
      this.setHud(this.open ? '' : '');
    }
    if (this.open && this.state !== 'idle') this.game.frameBlips.push(this.blip);
    else if (this.open && nearStage) this.game.frameBlips.push(this.blip);
  }

  debug() {
    return { active: this.state === 'run', state: this.state, step: this.idx, timeLeft: Math.ceil(this.timeLeft), open: this.open, hasCar: !!this.car, fallback: !!this.fallback, visible: this.group.visible, x: this.px, z: this.pz };
  }

  dispose() {
    this.disposed = true;
    this.cancel();
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) {
      try { this.game.removeVehicle(this.car); } catch { /* already gone */ }
    }
    this.car = null;
    this.game.gfx.scene.remove(this.group);
    for (const g of this.fallbackGeos) g.dispose();
    this.fallbackGeos.length = 0;
    this.ring?.remove();
    this.dots?.dispose();
    this.hud?.remove();
    delete (this.game as any).honkDanceCar;
  }
}

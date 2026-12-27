import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { prop } from '../render/PropInst';
import { PAY } from './Bank';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';
import { props } from '../render/PropKit';
import { BeltGround } from '../world/BeltGround';

// Lanes moved 123,-41 (inside a block) -> 312,-204, then out of the lanes -> 569,-220, then -> 593,-160;
// arena moved 82,41 (inside a block) -> plaza 41,-123 (stays). Show spot: 558,2,-168,593,2,-171.
const CX = 593, CZ = -160, NEAR = 300;
const GAME_S = 180;
const LANE_DX = 8, LANE_N = 4;
const PIN_Z = CZ - 32, WALL_Z = CZ - 38, FRONT_Z = CZ - 28;
const FOUL_Z = CZ + 13;
const PIN_N = 10, MAX_ROLLS = 2; // ten bumper-car pins in a 1-2-3-4 triangle
const GUTTER_X = 3.1, PIN_HIT = 2.0; // bumper-car pin half-width + ball car half-width; past GUTTER_X the car is in the gutter
const PIN_COLORS = [0xffd23f, 0x3cdc5a, 0xff5a2a, 0x35a0ff, 0xb45cff, 0xff8c1a, 0x35e0c8, 0xf2f2f2, 0xff4d8d, 0x9ad23c];
const PIN_Y = 0.55;
const WOBBLE_S = 2; // seconds a wobbled pin leans before it falls on its own
const FAST_SPD = 14; // at/above this a pin is knocked off the rack by speed and pays half (banked cars exempt)
const TAP_GACE = 0.3; // grace after a wobble starts, so the same clip cannot count as the tap
const DEF_Z1 = CZ - 24, DEF_Z2 = CZ - 28.5, DEF_OUT = 2.9, DEF_IN = 1.4; // deflector funnel: wide at the foul end, narrow by the pins, inside the gutter lines
const DEF_R = 1.15; // car half-width + deflector half-thickness
const SPIN_Z = CZ - 9; // steer late: only past halfway down the lane does steering build spin
const SPIN_HOOK = 0.6; // |spin| at which the roll hooks and a strike pays double
// Night phase (folded-in BumperCarArena): free-for-all at plaza 41,-123, 21:00-23:00 after the lanes close.
// Same bumper cars, same strike payout (PAY.gig); one system, one prompt per corner.
const AX = 41, AZ = -123, ASTART_X = 53, ASTART_Z = -123;
const ARENA_R = 12, BOUT_S = 180, BELL_R = 3.4, AGOAL = 5;
const A_LOW = 40, A_FULL = 100, A_HEAD_ON = 0.5, A_BRAKE_RATE = 20, A_RIVAL_RATE = 25, A_DRIVE_RATE = 11;
const A_STEAL_MIN = 15, A_SUDDEN_S = 30, A_BUMPER_LIMIT = ARENA_R - 1.4, A_EDGE_OUT = ARENA_R + 2.2;
const RIVAL_COLORS = [0xd8262c, 0x2a6fd8, 0x22c55e, 0xffd23f, 0xb030ff];
interface ARival { v: Vehicle; cd: number; flung: boolean; flungT: number; ringed: boolean; penaltyCd: number; charge: number; charging: boolean; chargeT: number; ring: InstHandle | null; ringCol: number; ejected: boolean; outT: number; }

interface Pin { hx: number; hz: number; x: number; y: number; z: number; vx: number; vy: number; vz: number; rot: number; vr: number; down: boolean; downAt: number; entrySide: number; bonus: number; chained: boolean; rehitAttempt: number; wobble: number; wobbleNx: number; wobbleNz: number; wobbleAt: number; tapped: boolean; offRack: boolean; }
const tint = (g: THREE.BufferGeometry, hex: number) => {
  const c = new THREE.Color(hex); const n = g.attributes.position.count;
  const arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3)); return g;
};
const box = (w: number, h: number, d: number, x: number, y: number, z: number, hex: number) => {
  const g = new THREE.BoxGeometry(w, h, d).toNonIndexed(); g.translate(x, y, z); return tint(g, hex);
};
const laneX = (i: number) => CX + (i - 1.5) * LANE_DX;

export class BumperBowling implements System {
  static anchor = { x: 317, z: -142, r: 200 }; // one circle for both places: arena (41, -123) and lanes (593, -160)
  static spot = [558, 2, -168, 593, 2, -171]; // beside the lanes
  private group = new THREE.Group();
  private ring!: InstHandle;
  private laneRing!: InstHandle;
  private wobbleRing!: InstHandle;
  private bankRing!: InstHandle;
  private foulRing!: InstHandle;
  private boardMat!: THREE.MeshBasicMaterial;
  private boardTex!: THREE.CanvasTexture;
  private boardCv!: HTMLCanvasElement;
  private boardFlash = 0;
  private boardKey = '';
  private banked = false; // banked off a deflector on the live roll: full speed pay, strike pays double
  private spin = 0; // signed spin built by late steering on the live roll (-1..1)
  private curved = false; // spin crossed SPIN_HOOK on the live roll: the roll hooked, a strike pays double
  private bankCool = 0;
  private bankFlash = 0;
  private pins!: InstBatch;
  private cones!: InstBatch;
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 9 };
  private hud: HTMLDivElement | null = null;
  private belt: BeltGround | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private lane = 0;
  private timeLeft = 0;
  private pinsArr: Pin[] = [];
  private wins = 0;
  private car: Vehicle | null = null;
  private loan = false; // true only for the car we spawned; a car the player brought stays theirs
  private attemptLive = false;
  private guttered = false;
  private gutterToasted = false;
  private downAtStart = 0;
  private rolls = 0;
  private attemptT = 0;
  private settleT = 0;
  private attemptNo = 0;
  private attemptBonus = 0; // angle / chain dollars earned on the live roll, banked in endAttempt
  private attemptChainKnocks = 0; // pins felled by another pin (or a side entry) on the live roll
  private rehitToasted = false;
  private wobbleToasted = false;
  private offToasted = false;
  private _m = new THREE.Matrix4();
  private _q = new THREE.Quaternion();
  private _v = new THREE.Vector3();
  private _s = new THREE.Vector3(1, 1, 1);
  private _c = new THREE.Color();
  private _e = new THREE.Euler();
  // --- night-phase arena (was BumperCarArena) ---
  private arenaGroup = new THREE.Group();
  private arenaRing!: InstHandle;
  private arenaStartRing!: InstHandle;
  private arenaPlayerRing!: InstHandle;
  private arenaEdgeMarks: InstHandle[] = [];
  private bellMat = mats.unique({ color: 0xffd23f, emissive: 0xffaa00, emissiveIntensity: 1, roughness: 0.35, metalness: 0.7, vertexColors: true });
  private bellMesh: THREE.Mesh | null = null;
  private showCars: THREE.Mesh | null = null;
  private arenaGeos: THREE.BufferGeometry[] = [];
  private arenaActive = false;
  private arenaTimeLeft = 0;
  private aCharge = 0; private aBraking = false; private aBrakeGrace = 0; private aWasFull = false;
  private aHits = 0; private aSteals = 0; private aGrazes = 0; private aHeat = 0; private aOverheat = 0;
  private aRinged = 0; private aRingOuts = 0; private aSudden = false; private aBumperCd = 0; private aLastRingColor = 0;
  private aRivals: ARival[] = [];
  private aLoan: Vehicle | null = null;
  private aWins = 0;
  private aIdleAcc = 0; private aIdleTicked = false; private aIdleOpen = false; private aIdleNear = false; private aIdleRingShown = false;
  private aBlip: Blip = { x: ASTART_X, z: ASTART_Z, color: '#ffd23f', size: 9 };

  private load() { try { this.wins = Number(JSON.parse(localStorage.getItem('havocbay-bumper-bowling') ?? '{}').wins) || 0; } catch { /* first run */ } }
  private save() { try { localStorage.setItem('havocbay-bumper-bowling', JSON.stringify({ wins: this.wins })); } catch { /* private */ } }
  private hoursOpen() { const h = this.game.gfx.timeOfDay; return h >= 11 && h < 21; }
  private arenaHoursOpen() { const h = this.game.gfx.timeOfDay; return h >= 21 && h < 23; }
  private loadArena() { try { this.aWins = Number(JSON.parse(localStorage.getItem('havocbay-bumper-car-arena') ?? '{}').wins) || 0; } catch { /* first run */ } }
  private saveArena() { try { localStorage.setItem('havocbay-bumper-car-arena', JSON.stringify({ wins: this.aWins })); } catch { /* private */ } }

  constructor(private game: Game) {
    (game as any).bumperBowling = this;
    this.load();
    this.loadArena();
    this.group.name = 'bumper-bowling';
    this.game.gfx.scene.add(this.group);
    this.arenaGroup.name = 'bumper-car-arena';
    this.game.gfx.scene.add(this.arenaGroup);
    this.buildArena();
    this.arenaRing = inst.add('ring', { x: AX, y: 0.06, z: AZ, scale: ARENA_R, color: 0xffd23f, owner: this.arenaGroup });
    this.arenaPlayerRing = inst.add('ringThin', { x: AX, y: 0.08, z: AZ, scale: 2, color: 0xffd23f, owner: this.arenaGroup });
    this.arenaPlayerRing.setVisible(false);
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2 + Math.PI / 8;
      this.arenaEdgeMarks.push(inst.add('disc', { x: AX + Math.cos(a) * (ARENA_R + 0.9), y: 0.06, z: AZ + Math.sin(a) * (ARENA_R + 0.9), scale: 1.3, color: 0xff5a2a, owner: this.arenaGroup }));
    }
    this.arenaStartRing = inst.add('ring', { x: ASTART_X, y: 0.06, z: ASTART_Z, scale: 2, color: 0xffd23f, owner: this.arenaGroup });
    props.add(this.arenaGroup, 'sign', { x: ASTART_X, z: ASTART_Z, rotY: -Math.PI / 2, text: 'BUMPER\nARENA', color: 0xffd23f });
    this.build();
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 3, color: 0xffd23f, owner: this.group });
    this.laneRing = inst.add('ring', { x: laneX(0), y: 0.06, z: PIN_Z, scale: 4.5, color: 0x3cdc5a, owner: this.group, visible: false });
    this.wobbleRing = inst.add('ring', { x: laneX(0), y: 0.07, z: PIN_Z, scale: 1.7, color: 0xffc23f, owner: this.group, visible: false });
    this.bankRing = inst.add('ring', { x: laneX(0), y: 0.07, z: DEF_Z1, scale: 2.6, color: 0xff8c1a, owner: this.group, visible: false });
    this.foulRing = inst.add('ringThin', { x: laneX(0), y: 0.07, z: FOUL_Z, scale: 3.6, color: 0xffd23f, owner: this.group, visible: false });
    if (!inst.hasKind('bowling-pin-car')) {
      const parts: THREE.BufferGeometry[] = [];
      const body = new THREE.BoxGeometry(1.9, 0.55, 3.1).toNonIndexed(); body.translate(0, 0.55, 0); parts.push(tint(body, 0xffffff));
      const cabin = new THREE.BoxGeometry(1.45, 0.5, 1.5).toNonIndexed(); cabin.translate(0, 1.05, -0.25); parts.push(tint(cabin, 0x1a2028));
      const skirt = new THREE.BoxGeometry(2.15, 0.28, 3.35).toNonIndexed(); skirt.translate(0, 0.14, 0); parts.push(tint(skirt, 0x22262e));
      const nose = new THREE.BoxGeometry(1.7, 0.28, 0.3).toNonIndexed(); nose.translate(0, 0.62, 1.65); parts.push(tint(nose, 0xffffff));
      const tail = new THREE.BoxGeometry(1.7, 0.28, 0.3).toNonIndexed(); tail.translate(0, 0.62, -1.65); parts.push(tint(tail, 0xff2222));
      const geo = mergeGeometries(parts, false); parts.forEach((p) => p.dispose());
      if (geo) inst.defineKind('bowling-pin-car', geo, mats.std({ vertexColors: true, roughness: 0.45, metalness: 0.3 }));
      else inst.defineKind('bowling-pin-car', new THREE.BoxGeometry(1.9, 1.1, 3.1), mats.std({ color: 0xffffff, roughness: 0.5 }));
    }
    this.pins = inst.batch('bowling-pin-car', PIN_N, { owner: this.group });
    this.pins.count = PIN_N; // one batch, one 10-pin bumper-car rack; matrices move only on a hit / reset
    this.pins.visible = true;
    this.buildScoreboard();
    props.add(this.group, 'sign', { x: CX - 17.5, z: FOUL_Z + 1, rotY: Math.PI / 2, text: 'BUMPER\nBOWLING', color: 0xffd23f });
    props.add(this.group, 'sign', { x: CX + 5, z: FOUL_Z + 1, rotY: -Math.PI / 2, text: '10 PINS\nCHAIN THEM', color: 0x35e0ff });
    props.add(this.group, 'neon', { x: CX, y: 4.4, z: WALL_Z + 0.6, text: 'BOWLING BAY', color: 0xffd23f });
    props.add(this.group, 'floodlight', { x: CX - 13, z: CZ - 29, rotY: Math.PI / 3, color: 0xffd23f });
    props.add(this.group, 'floodlight', { x: CX + 5, z: CZ - 29, rotY: -Math.PI / 3, color: 0x35e0ff });
    props.add(this.group, 'lamp', { x: CX - 14.5, z: CZ - 11, rotY: 0.3, color: 0xffd98a });
    props.add(this.group, 'lamp', { x: CX + 5, z: CZ - 11, rotY: -0.3, color: 0xffd98a });
    props.add(this.group, 'lamp', { x: CX - 14.5, z: FOUL_Z - 2, rotY: 0.3, color: 0xffd98a });
    props.add(this.group, 'lamp', { x: CX + 5, z: FOUL_Z - 2, rotY: -0.3, color: 0xffd98a });
    this.cones = inst.batch(prop('coneUnit'), 10, { owner: this.group, base: new THREE.Matrix4().makeScale(0.55, 1.15, 0.55) });
    this.buildCones();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    try {
      const phone = (this.game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'bumper-bowling', name: 'BOWLING', glyph: 'B', bg: '#c9a227',
        rows: () => [
          { t: 'Bumper Bowling', s: this.active ? `Lane ${this.lane + 1} - ${this.pinsArr.filter((p) => p.down).length}/${PIN_N} down` : this.hoursOpen() ? '10 bumper-car pins - strike pays double when banked or hooked' : 'Open 11:00-21:00', c: '#ffd23f' },
          { t: 'Start a game', s: `Strike ${PAY.gig + PAY.job * 2} dollars`, act: () => this.start() },
          { t: 'Night arena', s: this.arenaActive ? `Bout - ${this.aHits}/${AGOAL} full rams` : this.arenaHoursOpen() ? '21:00-23:00 free-for-all - 5 full rams pay the strike' : 'Night phase 21:00-23:00 at plaza 41,-123', c: '#ff8c1a' },
          { t: 'Start arena bout', s: `${AGOAL} full-charge braked rams pay ${PAY.gig} dollars`, act: () => this.startArena() },
        ],
      });
    } catch { /* no phone */ }
    this.game.bus.on('playerDied', () => { if (this.disposed) return; if (this.active) this.finish(false, 'Down on the lane - game over'); if (this.arenaActive) this.stopArena('You went down'); });
    this.resetPins(0);
    this.syncPins();
    this.buildIdea();
    this.belt = new BeltGround(game.gfx.scene, { name: 'BUMPER BOWLING', x0: 569, x1: 617, z0: -203, z1: -140, hole: [576.4, 609.6, -198, -148], gate: ['w', -171.5], path: [[505.6, -171.5]], floor: 'gravel', edge: 'hedge', trees: [[565, -142], [621, -142], [621, -171], [584, -207]], tree: 'round', people: [[571, -173, 1.5], [571, -170, 3.1], [570, -179, 1.3], [570, -164, 3.1]] });
  }

  private buildIdea() {
    let base = 0; try { const y = this.game.city.heightAt(573, -178); if (Number.isFinite(y)) base = y; } catch { /* flat */ }
    const parts: THREE.BufferGeometry[] = [];
    const bed = new THREE.CylinderGeometry(1.5, 1.6, 0.25, 18).toNonIndexed().translate(573, base + 0.12, -178); parts.push(tint(bed, 0x4a3b28));
    for (let i = 0; i < 12; i++) { const a = (i / 12) * Math.PI * 2; const f = new THREE.SphereGeometry(0.15, 8, 6).toNonIndexed().translate(573 + Math.cos(a) * 1.3, base + 0.3, -178 + Math.sin(a) * 1.3); parts.push(tint(f, [0xff5a2a, 0xffd23f, 0x35e0c8, 0xf2f2f2][i % 4])); }
    // the car, built flat round its own middle, then stood on its nose as one piece
    const car = (g: THREE.BufferGeometry, hex: number) => { const n = g.index ? g.toNonIndexed() : g; parts.push(tint(n.rotateX(1.0).translate(573, base + 1.42, -178), hex)); };
    car(new THREE.SphereGeometry(0.95, 18, 10).scale(0.86, 0.42, 1.35), 0x8a1a1a);
    car(new THREE.TorusGeometry(1, 0.15, 8, 28).rotateX(Math.PI / 2).scale(0.92, 1, 1.36).translate(0, -0.1, 0), 0x15181c); // rubber ring
    car(new THREE.TorusGeometry(0.9, 0.05, 6, 28).rotateX(Math.PI / 2).scale(0.92, 1, 1.38).translate(0, 0.12, 0), 0xefe4cc); // cream stripe
    car(new THREE.SphereGeometry(0.42, 12, 8).scale(1.1, 0.7, 0.9).translate(0, 0.42, -0.35), 0x1a2028); // seat
    car(new THREE.CylinderGeometry(0.025, 0.025, 1.5, 6).translate(0, 0.95, -0.95), 0xb8bcc2); // pole to the ceiling net
    for (const dx of [-0.36, 0.36]) car(new THREE.SphereGeometry(0.13, 10, 8).translate(dx, 0.1, 1.18), 0xffe9a8); // lamps
    const geo = mergeGeometries(parts, false); parts.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.55, metalness: 0.2 }));
    mesh.castShadow = false; mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
  }

  private buildArena() {
    const parts: THREE.BufferGeometry[] = [];
    const floor = new THREE.CylinderGeometry(ARENA_R + 2, ARENA_R + 2, 0.14, 28).toNonIndexed(); floor.translate(AX, 0.07, AZ); parts.push(tint(floor, 0x3a3f4a));
    const pad = new THREE.CylinderGeometry(BELL_R, BELL_R, 0.16, 20).toNonIndexed(); pad.translate(AX, 0.08, AZ); parts.push(tint(pad, 0x8a5a1e));
    for (let i = 0; i < 16; i++) { const a = (i / 16) * Math.PI * 2; const g = new THREE.BoxGeometry(4.6, 1.1, 0.8).toNonIndexed(); g.rotateY(-a + Math.PI / 2); g.translate(AX + Math.cos(a) * ARENA_R, 0.55, AZ + Math.sin(a) * ARENA_R); parts.push(tint(g, i % 2 ? 0xd8262c : 0xffd23f)); }
    for (let i = 0; i < 20; i++) {
      const a = (i / 20) * Math.PI * 2;
      const g = new THREE.BoxGeometry(2.4, 1.0, 0.7).toNonIndexed(); g.rotateY(-a + Math.PI / 2); g.translate(AX + Math.cos(a) * (ARENA_R + 0.3), 0.5, AZ + Math.sin(a) * (ARENA_R + 0.3)); parts.push(tint(g, i % 2 ? 0x22262e : 0xd8262c));
      const cap = new THREE.BoxGeometry(2.4, 0.18, 0.76).toNonIndexed(); cap.rotateY(-a + Math.PI / 2); cap.translate(AX + Math.cos(a) * (ARENA_R + 0.3), 1.06, AZ + Math.sin(a) * (ARENA_R + 0.3)); parts.push(tint(cap, 0xffd23f));
    }
    const geo = mergeGeometries(parts, false); parts.forEach((p) => p.dispose());
    if (geo) { this.arenaGeos.push(geo); const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85, metalness: 0.15 })); mesh.castShadow = false; mesh.receiveShadow = true; mesh.matrixAutoUpdate = false; mesh.updateMatrix(); this.arenaGroup.add(mesh); }
    const bp: THREE.BufferGeometry[] = [];
    const pole = new THREE.CylinderGeometry(0.14, 0.18, 3.2, 8).toNonIndexed(); pole.translate(AX, 1.6, AZ); bp.push(tint(pole, 0x2e3136));
    const bell = new THREE.CylinderGeometry(0.85, 0.45, 0.9, 12).toNonIndexed(); bell.translate(AX, 3.7, AZ); bp.push(tint(bell, 0xffd23f));
    const knob = new THREE.SphereGeometry(0.24, 10, 8).toNonIndexed(); knob.translate(AX, 4.25, AZ); bp.push(tint(knob, 0xd8262c));
    const bgeo = mergeGeometries(bp, false); bp.forEach((p) => p.dispose());
    if (bgeo) { this.arenaGeos.push(bgeo); this.bellMesh = new THREE.Mesh(bgeo, this.bellMat); this.bellMesh.castShadow = false; this.bellMesh.name = 'bumper-bell'; this.arenaGroup.add(this.bellMesh); }
    const show: THREE.BufferGeometry[] = [];
    const car = (x: number, z: number, yaw: number, hex: number) => {
      const body = new THREE.BoxGeometry(2, 0.6, 3.6).toNonIndexed(); body.rotateY(yaw); body.translate(x, 0.45, z); show.push(tint(body, hex));
      const cabin = new THREE.BoxGeometry(1.6, 0.5, 1.8).toNonIndexed(); cabin.rotateY(yaw); cabin.translate(x, 0.95, z); show.push(tint(cabin, 0x111418));
    };
    car(AX, AZ + 10, Math.PI, 0xffd23f);
    for (let i = 0; i < RIVAL_COLORS.length; i++) { const a = (i * Math.PI * 2) / RIVAL_COLORS.length + Math.PI / 2; car(AX + Math.cos(a) * 10.5, AZ + Math.sin(a) * 10.5, Math.atan2(-Math.cos(a), -Math.sin(a)), RIVAL_COLORS[i]); }
    const sgeo = mergeGeometries(show, false); show.forEach((p) => p.dispose());
    if (sgeo) { this.arenaGeos.push(sgeo); this.showCars = new THREE.Mesh(sgeo, mats.std({ vertexColors: true, roughness: 0.45, metalness: 0.3 })); this.showCars.castShadow = false; this.showCars.name = 'bumper-show-cars'; this.arenaGroup.add(this.showCars); }
  }

  private build() {
    const parts: THREE.BufferGeometry[] = [];
    for (let i = 0; i < LANE_N; i++) {
      const x = laneX(i);
      parts.push(box(7, 0.12, 50, x, 0.06, CZ - 13, i % 2 ? 0x9a6a38 : 0xb07a42));
      parts.push(box(1.1, 0.18, 50, x - 4.05, 0.09, CZ - 13, 0x2c2f36));
      parts.push(box(1.1, 0.18, 50, x + 4.05, 0.09, CZ - 13, 0x2c2f36));
      parts.push(box(0.25, 0.14, 50, x, 0.13, CZ - 13, 0xf2e6c9));
      parts.push(box(0.2, 0.16, 50, x - GUTTER_X, 0.14, CZ - 13, 0xff5a2a)); // gutter lines: cross one and the roll is spent
      parts.push(box(0.2, 0.16, 50, x + GUTTER_X, 0.14, CZ - 13, 0xff5a2a));
      parts.push(box(7, 0.3, 0.5, x, 0.15, FOUL_Z - 0.5, 0x334155));
      parts.push(box(7, 0.3, 0.5, x, 0.15, WALL_Z, 0x334155));
      parts.push(box(0.5, 2.2, 50, x - 4.6, 1.1, CZ - 13, 0x1e293b));
      parts.push(box(0.5, 2.2, 50, x + 4.6, 1.1, CZ - 13, 0x1e293b));
    }
    parts.push(box(38, 3.2, 0.6, CX, 1.6, WALL_Z, 0x22304a));
    parts.push(box(36, 0.7, 0.3, CX, 2.6, WALL_Z + 0.45, 0xffd23f));
    parts.push(box(0.4, 3.2, 0.4, CX - 17, 1.6, FOUL_Z, 0x3a4048));
    parts.push(box(0.4, 3.2, 0.4, CX + 17, 1.6, FOUL_Z, 0x3a4048));
    parts.push(box(34.4, 0.4, 0.4, CX, 3.2, FOUL_Z, 0x55606c));
    const geo = mergeGeometries(parts, false);
    parts.forEach((p) => p.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.8, metalness: 0.15 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
    // Two angled deflectors per lane, funneling from the gutter lines toward the pins.
    const dparts: THREE.BufferGeometry[] = [];
    for (let i = 0; i < LANE_N; i++) {
      for (const s of [-1, 1]) {
        const ax = laneX(i) + s * DEF_OUT, bx = laneX(i) + s * DEF_IN;
        const dx = bx - ax, dz = DEF_Z2 - DEF_Z1, len = Math.hypot(dx, dz);
        const ang = Math.atan2(dx, dz), mx = (ax + bx) / 2, mz = (DEF_Z1 + DEF_Z2) / 2;
        const body = new THREE.BoxGeometry(0.38, 1.15, len).rotateY(ang).translate(mx, 0.58, mz).toNonIndexed();
        dparts.push(tint(body, 0x334155));
        const strip = new THREE.BoxGeometry(0.52, 0.14, len).rotateY(ang).translate(mx, 1.22, mz).toNonIndexed();
        dparts.push(tint(strip, 0xff8c1a));
        const nose = new THREE.BoxGeometry(0.52, 0.9, 0.4).rotateY(ang).translate(bx, 0.45, DEF_Z2).toNonIndexed();
        dparts.push(tint(nose, 0xffd23f));
      }
    }
    const dgeo = mergeGeometries(dparts, false);
    dparts.forEach((p) => p.dispose());
    if (dgeo) {
      const dmesh = new THREE.Mesh(dgeo, mats.std({ vertexColors: true, roughness: 0.6, metalness: 0.3 }));
      dmesh.castShadow = false; dmesh.receiveShadow = true;
      dmesh.matrixAutoUpdate = false; dmesh.updateMatrix();
      this.group.add(dmesh);
    }
  }

  private buildScoreboard() {
    this.boardCv = document.createElement('canvas'); this.boardCv.width = 640; this.boardCv.height = 200;
    this.boardTex = new THREE.CanvasTexture(this.boardCv); this.boardTex.colorSpace = THREE.SRGBColorSpace;
    this.boardMat = mats.uniqueBasic({ map: this.boardTex, toneMapped: false });
    const frameParts: THREE.BufferGeometry[] = [];
    frameParts.push(box(7.4, 2.6, 0.4, CX, 2.3, WALL_Z + 0.55, 0x1e293b));
    frameParts.push(box(7.8, 0.35, 0.5, CX, 3.75, WALL_Z + 0.55, 0xffd23f));
    frameParts.push(box(0.4, 0.35, 0.5, CX - 3.7, 0.9, WALL_Z + 0.55, 0x334155));
    frameParts.push(box(0.4, 0.35, 0.5, CX + 3.7, 0.9, WALL_Z + 0.55, 0x334155));
    const fgeo = mergeGeometries(frameParts, false); frameParts.forEach((p) => p.dispose());
    if (fgeo) { const fm = new THREE.Mesh(fgeo, mats.std({ vertexColors: true, roughness: 0.6, metalness: 0.3 })); fm.castShadow = false; fm.matrixAutoUpdate = false; fm.updateMatrix(); this.group.add(fm); }
    const face = new THREE.Mesh(new THREE.PlaneGeometry(6.9, 2.1), this.boardMat);
    face.position.set(CX, 2.3, WALL_Z + 0.77); face.castShadow = false; face.matrixAutoUpdate = false; face.updateMatrix();
    this.group.add(face);
    this.drawBoard('BOWLING BAY', `10 PINS - WINS ${this.wins}`, this.active ? `${this.pinsArr.filter((p) => p.down).length}/${PIN_N} DOWN` : 'DRIVE A BUMPER CAR INTO THE RACK');
  }

  private drawBoard(title: string, line: string, sub: string) {
    const key = `${title}|${line}|${sub}`;
    if (key === this.boardKey) return;
    this.boardKey = key;
    const c = this.boardCv.getContext('2d'); if (!c) return;
    const flash = this.boardFlash > 0;
    c.fillStyle = flash ? '#3a2a00' : '#0d1220'; c.fillRect(0, 0, 640, 200);
    c.strokeStyle = flash ? '#ffd23f' : '#35e0ff'; c.lineWidth = 8; c.strokeRect(8, 8, 624, 184);
    c.textAlign = 'center'; c.textBaseline = 'middle';
    c.fillStyle = flash ? '#ffd23f' : '#ffffff'; c.font = '700 64px Rajdhani, Arial, sans-serif';
    c.fillText(title, 320, 62);
    c.fillStyle = '#35e0ff'; c.font = '700 40px Rajdhani, Arial, sans-serif'; c.fillText(line, 320, 126);
    c.fillStyle = '#ffd98a'; c.font = '700 30px Rajdhani, Arial, sans-serif'; c.fillText(sub, 320, 170);
    this.boardTex.needsUpdate = true;
  }

  private buildCones() {
    const cx = laneX(3);
    const spots: [number, number][] = [
      [cx - 2.0, FRONT_Z], [cx + 2.0, FRONT_Z], [cx - 3.4, FRONT_Z], [cx + 3.4, FRONT_Z], [cx - 4.8, FRONT_Z], [cx + 4.8, FRONT_Z],
      [cx - 4.2, -72], [cx + 4.2, -72], [cx - 4.2, -76], [cx + 4.2, -76],
    ];
    for (let i = 0; i < spots.length; i++) {
      this._m.makeTranslation(spots[i][0], 0, spots[i][1]);
      this.cones.setMatrixAt(i, this._m);
      this.cones.setColorAt(i, new THREE.Color(0xff5a2a));
    }
  }

  private resetPins(lane: number) {
    this.pinsArr = [];
    // 1-2-3-4 triangle facing the foul line (+z): nearest neighbours ~2.3 m, so a rolling pin reaches the next.
    const rows: [number, number][] = [[0, 0], [-1, -1], [1, -1], [-2, -2], [0, -2], [2, -2], [-3, -3], [-1, -3], [1, -3], [3, -3]];
    for (const [dx, dz] of rows) {
      const hx = laneX(lane) + dx, hz = PIN_Z + dz * 2.1;
      this.pinsArr.push({ hx, hz, x: hx, y: PIN_Y, z: hz, vx: 0, vy: 0, vz: 0, rot: 0, vr: 0, down: false, downAt: -99, entrySide: 0, bonus: 0, chained: false, rehitAttempt: -1, wobble: 0, wobbleNx: 0, wobbleNz: -1, wobbleAt: -99, tapped: false, offRack: false });
    }
  }

  private carKind(): string { return 'hatchback-sports' in VEHICLE_SPECS ? 'hatchback-sports' : 'sedan'; }

  private spawnCar(lane: number): Vehicle | null {
    try {
      const v = this.game.spawnVehicle(this.carKind(), new THREE.Vector3(laneX(lane), 0.9, FOUL_Z + 4), Math.PI, 0xffd23f);
      v.input.handbrake = true;
      return v;
    } catch { return null; }
  }

  private removeCar() {
    const v = this.car; this.car = null;
    if (!v || v.destroyed || !this.loan) return; // player's own car stays parked
    this.loan = false;
    if (this.game.player.vehicle === v) { try { this.game.player.exit(); } catch { /* already out */ } }
    try { this.game.removeVehicle(v); } catch { /* gone */ }
  }

  private resetCar() {
    const v = this.car; if (!v || v.destroyed) return;
    try {
      v.input.throttle = 0; v.input.steer = 0; v.input.handbrake = true;
      v.body.setRotation({ x: 0, y: Math.sin(Math.PI / 2), z: 0, w: Math.cos(Math.PI / 2) }, true);
      v.body.setTranslation({ x: laneX(this.lane), y: 0.9, z: FOUL_Z + 4 }, true);
      v.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
      v.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
    } catch { /* physics busy */ }
  }

  private syncPins() {
    let wob: Pin | null = null;
    for (let i = 0; i < this.pinsArr.length; i++) {
      const p = this.pinsArr[i];
      if (p.wobble > 0 && !p.down) {
        wob = p;
        const amp = 0.1 + 0.24 * (1 - Math.min(1, Math.max(0, p.wobble / WOBBLE_S)));
        const tilt = Math.sin(this.game.time * 13 + p.hz * 2.1) * amp;
        this._e.set(p.wobbleNz * tilt, p.rot, -p.wobbleNx * tilt);
      } else {
        this._e.set(p.down ? Math.PI / 2.3 : 0, p.rot, p.down ? 0.35 : 0); // a felled bumper car lies on its side
      }
      this._q.setFromEuler(this._e);
      this._m.compose(this._v.set(p.x, p.y, p.z), this._q, this._s);
      this.pins.setMatrixAt(i, this._m);
      this.pins.setColorAt(i, this._c.setHex(p.down ? 0x888888 : p.wobble > 0 ? 0xffc23f : PIN_COLORS[i % PIN_COLORS.length]));
    }
    if (wob) this.wobbleRing.set(wob.x, 0.07, wob.z, 1.7 + Math.sin(this.game.time * 13) * 0.2);
    this.wobbleRing.setVisible(!!wob);
  }

  private start() {
    if (this.active || this.arenaActive || !this.hoursOpen() || this.game.dead) return;
    this.active = true; this.lane = 0; this.timeLeft = GAME_S;
    this.attemptLive = false; this.guttered = false; this.rolls = 0; this.settleT = 0; this.banked = false; this.spin = 0; this.curved = false; this.bankCool = 0; this.bankFlash = 0;
    this.resetPins(0);
    this.loan = !this.game.player.vehicle;
    this.car = this.game.player.vehicle ?? this.spawnCar(0);
    if (this.car && !this.game.player.vehicle && !this.car.destroyed) {
      try { this.game.player.enter(this.car); this.game.bus.emit('playerEnterVehicle', { vehicle: this.car }); } catch { /* stay on foot */ }
    }
    if (!this.car) { this.active = false; this.game.hud.toast('BOWLING CAR MISSING', 'No car to bowl with - try again'); return; }
    this.game.bus.emit('mission', { kind: 'start', id: 'bumper-bowling', text: 'Bank off an orange deflector and the ricochet keeps full speed pay - a banked strike pays double, flat-out straight knocks pay half, stay out of the gutter. Steer late, past halfway, to spin the car and hook into the pocket: a hooked strike pays double too' });
    this.game.hud.toast('BUMPER BOWLING', 'Aim at the orange deflectors: bank in and a strike pays double. Steer late to hook in - a hooked strike pays double too');
  }

  private finish(ok: boolean, why: string) {
    this.active = false; this.attemptLive = false; this.banked = false; this.spin = 0; this.curved = false; this.bankFlash = 0;
    this.laneRing.setVisible(false); this.wobbleRing.setVisible(false); this.bankRing.setVisible(false); this.foulRing.setVisible(false);
    this.drawBoard(ok ? 'ALL LANES CLEAR!' : 'GAME OVER', `WINS ${this.wins}${ok ? ' +1' : ''}`, why.toUpperCase().slice(0, 34));
    this.setHud('');
    this.removeCar();
    this.game.bus.emit('mission', { kind: ok ? 'pass' : 'fail', id: 'bumper-bowling' });
    this.game.hud.toast(ok ? 'ALL LANES CLEARED' : 'BOWLING OVER', why);
    if (ok) { this.wins++; this.save(); }
  }

  private bank(pay: number, why: string) {
    if (pay <= 0) return;
    if (this.game.wanted?.level > 0) pay = Math.round(pay * 1.25);
    this.game.bus.emit('cash', { amount: pay, reason: 'Bumper Bowling' });
    this.game.hud.toast('BOWLING PAY', `+${pay} dollars${why ? ' - ' + why : ''}`);
  }

  // side: 0 = dead ahead down the lane, 1 = square in from the side. Entry angle is what scores.
  private sideOf(vx: number, vz: number): number {
    const s = Math.hypot(vx, vz); return s > 0.001 ? Math.abs(vx) / s : 0;
  }

  private startWobble(p: Pin, nx: number, nz: number, side: number, spd: number) {
    p.wobble = WOBBLE_S; p.wobbleNx = nx; p.wobbleNz = nz; p.wobbleAt = this.game.time;
    p.entrySide = side; p.bonus = 20 + Math.round(side * 80); // pending: credited only when it falls
    p.offRack = false; p.tapped = false;
    p.x += nx * 0.12; p.z += nz * 0.12; // a small clip, not a knock-down
    (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/impactGeneric_light_000.ogg', { volume: 0.3 });
    if (!this.wobbleToasted) {
      this.wobbleToasted = true;
      this.game.hud.toast('WOBBLE!', 'Pin wobbling for 2s - tap it with any car for double, or let it fall');
    }
  }

  private fallWobble(p: Pin, viaTap: boolean, nx: number, nz: number, spd: number) {
    if (p.down) return;
    p.down = true; p.downAt = this.game.time; p.wobble = 0; p.tapped = viaTap; p.offRack = false;
    const credit = viaTap ? (p.bonus || 20) * 2 : p.bonus || 20; // second tap pays double
    this.attemptBonus += credit;
    p.vy = viaTap ? 3.2 : 1.6; p.rot = Math.random() * 6.28; p.vr = (Math.random() - 0.5) * 10;
    const push = viaTap ? Math.max(4, spd) : 2.2;
    p.vx = nx * push * 0.95; p.vz = nz * push * 0.95;
    (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/impactGeneric_light_000.ogg', { volume: viaTap ? 0.5 : 0.35 });
    if (viaTap) this.game.hud.toast('WOBBLE TAP!', `Toppled a wobbling pin - double bonus +${credit} dollars`);
  }

  private knockByCar(p: Pin, nx: number, nz: number, spd: number, cvx: number, cvz: number): number {
    const side = this.sideOf(cvx, cvz);
    if (spd >= FAST_SPD && !this.banked) {
      // Flat out: knocked off the rack by speed, no chain, half the angle bonus.
      p.down = true; p.downAt = this.game.time; p.entrySide = side; p.chained = false; p.offRack = true;
      p.bonus = Math.floor((20 + Math.round(side * 80)) / 2);
      this.attemptBonus += p.bonus;
      p.vy = 3.2; p.rot = Math.random() * 6.28; p.vr = (Math.random() - 0.5) * 10;
      p.vx = nx * spd * 0.95 + cvx * 0.3; p.vz = nz * spd * 0.95 + cvz * 0.3;
      (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/impactGeneric_light_000.ogg', { volume: 0.45 });
      if (!this.offToasted) { this.offToasted = true; this.game.hud.toast('OFF THE RACK', 'Too fast - knocked off by speed, half bonus. Clip it slowly to wobble it'); }
      return side;
    }
    const align = (cvx * nx + cvz * nz) / Math.max(spd, 0.001); // near 1 = pin square in the car's path
    if (spd < 6 || align < 0.88) { this.startWobble(p, nx, nz, side, spd); return side; }
    p.down = true; p.downAt = this.game.time; p.entrySide = side; p.chained = false; p.offRack = false;
    p.bonus = 20 + Math.round(side * 80); // head-on 20, full side 100
    this.attemptBonus += p.bonus;
    p.vy = 3.2; p.rot = Math.random() * 6.28; p.vr = (Math.random() - 0.5) * 10;
    p.vx = nx * spd * 0.95 + cvx * 0.3; p.vz = nz * spd * 0.95 + cvz * 0.3;
    (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/impactGeneric_light_000.ogg', { volume: 0.45 });
    return side;
  }

  // A tap by ANY car (game.vehicles, hint G1) topples a wobbling pin for double;
  // a flat-out tap knocks it off the rack for half instead.
  private tapWobbles() {
    if (!this.attemptLive) return;
    for (const p of this.pinsArr) {
      if (p.down || p.wobble <= 0 || this.game.time - p.wobbleAt < TAP_GACE) continue;
      for (const v of this.game.vehicles) {
        if (!v || v.destroyed) continue;
        const dx = p.x - v.position.x, dz = p.z - v.position.z, d = Math.hypot(dx, dz);
        if (d >= PIN_HIT || d <= 0.001) continue;
        let lv: { x: number; y: number; z: number } | null = null;
        try { lv = v.body.linvel(); } catch { continue; }
        const spd = lv ? Math.hypot(lv.x, lv.z) : Math.abs(v.speed);
        if (spd <= 1) continue;
        const nx = dx / d, nz = dz / d;
        if (spd >= FAST_SPD && !(this.banked && v === this.car)) {
          p.down = true; p.downAt = this.game.time; p.wobble = 0; p.offRack = true;
          p.bonus = Math.floor((p.bonus || 20) / 2); this.attemptBonus += p.bonus;
          p.vy = 3.2; p.rot = Math.random() * 6.28; p.vr = (Math.random() - 0.5) * 10;
          p.vx = nx * spd * 0.95 + (lv?.x ?? 0) * 0.3; p.vz = nz * spd * 0.95 + (lv?.z ?? 0) * 0.3;
          if (!this.offToasted) { this.offToasted = true; this.game.hud.toast('OFF THE RACK', 'Too fast - half bonus. Tap a wobble gently for double'); }
        } else {
          this.fallWobble(p, true, nx, nz, spd);
        }
        break;
      }
    }
  }

  private knockByPin(p: Pin, nx: number, nz: number, spd: number, sourceSide: number) {
    p.down = true; p.wobble = 0; p.downAt = this.game.time; p.entrySide = sourceSide; p.chained = true;
    p.bonus = 40 + Math.round(sourceSide * 40);
    this.attemptBonus += p.bonus; this.attemptChainKnocks++;
    p.vy = 3.0; p.rot = Math.random() * 6.28; p.vr = (Math.random() - 0.5) * 10;
    p.vx = nx * spd * 1.05; p.vz = nz * spd * 1.05;
    (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/impactGeneric_light_000.ogg', { volume: 0.35 });
  }

  // A side entry skids the struck pin sideways into its neighbours: shallow angles chain one, full side chains both.
  private chainFrom(hit: Pin, side: number, spd: number, cvx: number, cvz: number) {
    if (side < 0.3) return;
    let first: Pin | null = null, second: Pin | null = null, dFirst = 1e9, dSecond = 1e9;
    for (const q of this.pinsArr) {
      if (q === hit || q.down) continue;
      const d = Math.hypot(q.x - hit.x, q.z - hit.z);
      if (d < dFirst) { dSecond = dFirst; second = first; dFirst = d; first = q; }
      else if (d < dSecond) { dSecond = d; second = q; }
    }
      const fell = (q: Pin | null) => {
      if (!q) return;
      const dx = q.x - hit.x, dz = q.z - hit.z, d = Math.hypot(dx, dz) || 1;
      q.down = true; q.wobble = 0; q.downAt = this.game.time; q.entrySide = side; q.chained = true;
      q.bonus = 40 + Math.round(side * 40);
      this.attemptBonus += q.bonus; this.attemptChainKnocks++;
      q.vy = 3.0; q.rot = Math.random() * 6.28; q.vr = (Math.random() - 0.5) * 10;
      q.vx = (dx / d) * spd * 0.95 + cvx * 0.3; q.vz = (dz / d) * spd * 0.95 + cvz * 0.3;
      (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/impactGeneric_light_000.ogg', { volume: 0.35 });
    };
    fell(first);
    if (side >= 0.6) fell(second);
  }

  // Striking a pin that already fell within 5 s scores half its angle bonus, once per roll.
  private rehitPin(p: Pin, spd: number) {
    if (p.rehitAttempt === this.attemptNo || this.game.time - p.downAt >= 5 || spd <= 2) return;
    p.rehitAttempt = this.attemptNo;
    this.attemptBonus += Math.floor((p.bonus || 20) / 2);
    if (!this.rehitToasted) { this.rehitToasted = true; this.game.hud.toast('RE-HIT', 'Pin already down - half the angle bonus'); }
  }

  private endAttempt() {
    this.attemptLive = false; this.settleT = 0;
    const downNow = this.pinsArr.filter((q) => q.down).length;
    const hit = downNow - this.downAtStart;
    // Angle + chain dollars earned on this roll; two chain-knocked pins pay a flat chain bonus.
    const chainBonus = this.attemptChainKnocks >= 2 ? 120 : 0;
    const bonus = this.guttered && hit <= 0 ? 0 : this.attemptBonus + chainBonus;
    this.attemptBonus = 0; this.attemptChainKnocks = 0;
    let pay = 0, why = '';
    if (this.guttered && hit <= 0) {
      this.game.hud.toast('GUTTER', `Frame spent - ${MAX_ROLLS - this.rolls} roll${MAX_ROLLS - this.rolls === 1 ? '' : 's'} left on this lane`);
    } else if (hit >= PIN_N) {
      pay = (PAY.gig + PAY.job * 2) * (this.banked || this.curved ? 2 : 1);
      why = this.banked ? 'BANKED STRIKE - ricochet off a deflector, double pay' : this.curved ? 'HOOKED STRIKE - spun in late into the pocket, double pay' : chainBonus ? 'STRIKE - all 10 chained by one hit, double pay' : 'STRIKE - all 10 down, double pay';
      this.boardFlash = 2.5;
      this.drawBoard('STRIKE!', `ALL ${PIN_N} DOWN - +${pay} dollars`, this.banked ? 'BANKED IN' : this.curved ? 'HOOKED IN' : 'CHAINED RACK');
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.6 });
    } else if (hit >= 6) {
      pay = PAY.job * 2; why = `${hit} of ${PIN_N} down - the job paid twice`;
      this.drawBoard('SIX DOWN', `${downNow}/${PIN_N} DOWN`, `LANE ${this.lane + 1} - ROLL ${this.rolls + 1}/${MAX_ROLLS}`);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5 });
    } else if (hit >= 3) {
      pay = PAY.job; why = `${hit} of ${PIN_N} down`;
      this.drawBoard('SPARE CHANCE', `${downNow}/${PIN_N} DOWN`, `LANE ${this.lane + 1} - ROLL ${this.rolls + 1}/${MAX_ROLLS}`);
    } else if (hit === 1) {
      pay = PAY.petty; why = 'one pin down';
    } else if (bonus <= 0) {
      this.game.hud.toast('MISS', 'No pins - drive at the rack, not the walls');
      this.drawBoard('MISS', `${downNow}/${PIN_N} DOWN`, 'CHAIN THE CARS - ONE HIT, TEN DOWN');
    }
    if (pay > 0 || bonus > 0) {
      this.bank(pay + bonus, why + (bonus > 0 ? ` + angle bonus ${bonus}${chainBonus ? ' incl chain bonus 120' : ''}` : ''));
    }
    this.banked = false; this.spin = 0; this.curved = false; this.laneRing.setColor(0x3cdc5a);
    if (downNow >= PIN_N || this.rolls >= MAX_ROLLS) {
      if (this.lane >= LANE_N - 1) { this.finish(true, `All 4 racks down - wins: ${this.wins + 1}`); return; }
      this.lane++; this.rolls = 0; this.resetPins(this.lane); this.resetCar();
      this.drawBoard('NEXT LANE', `LANE ${this.lane + 1}/${LANE_N}`, 'FRESH RACK - 10 CARS');
      this.game.bus.emit('mission', { kind: 'objective', id: 'bumper-bowling', text: `Lane ${this.lane + 1} - 10 bumper-car pins, ${MAX_ROLLS} rolls` });
    } else {
      this.resetCar(); // spare roll at the survivors
      this.drawBoard('ROLL AGAIN', `${downNow}/${PIN_N} DOWN`, `LANE ${this.lane + 1} - ROLL ${this.rolls + 1}/${MAX_ROLLS}`);
    }
  }

  // Reflect the bowling car off the active lane's angled deflectors, speed preserved.
  // Returns true if a bank happened this frame (so the caller re-reads the new velocity).
  private bankOffDeflector(v: Vehicle, lv: { x: number; y: number; z: number }): boolean {
    const cp = v.position, rackX = laneX(this.lane);
    for (let k = 0; k < 2; k++) {
      const s = k === 0 ? -1 : 1;
      const ax = rackX + s * DEF_OUT, bx = rackX + s * DEF_IN;
      const dx = bx - ax, dz = DEF_Z2 - DEF_Z1, len2 = dx * dx + dz * dz;
      const t = Math.max(0, Math.min(1, ((cp.x - ax) * dx + (cp.z - DEF_Z1) * dz) / len2));
      const cx = ax + dx * t, cz = DEF_Z1 + dz * t;
      const ddx = cp.x - cx, ddz = cp.z - cz, dist = Math.hypot(ddx, ddz);
      if (dist >= DEF_R) continue;
      const len = Math.sqrt(len2);
      let nx = -dz / len, nz = dx / len;
      if (nx * -s < 0) { nx = -nx; nz = -nz; } // normal facing the lane interior and the incoming car
      const dot = lv.x * nx + lv.z * nz;
      if (dot >= 0) continue;
      const push = DEF_R - dist + 0.05;
      try {
        v.body.setLinvel({ x: lv.x - 2 * dot * nx, y: lv.y, z: lv.z - 2 * dot * nz }, true);
        v.body.setTranslation({ x: cp.x + nx * push, y: cp.y, z: cp.z + nz * push }, true);
      } catch { return false; }
      this.bankCool = 0.35;
      this.bankFlash = 0.9;
      this.bankRing.set(cp.x, 0.07, cp.z, 2.6);
      this.bankRing.setVisible(true);
      (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/impactGeneric_light_000.ogg', { volume: 0.5 });
      if (this.attemptLive && !this.banked) {
        this.banked = true;
        this.game.hud.toast('BANK SHOT!', 'Ricochet off the deflector - full speed pay, a banked strike pays double');
      }
      return true;
    }
    return false;
  }

  private stepPins(dt: number) {
    let dirty = false;
    for (const p of this.pinsArr) {
      if (!p.down && p.wobble > 0) {
        p.wobble -= dt; dirty = true; // animate the lean every frame while it wobbles
        if (p.wobble <= 0) this.fallWobble(p, false, p.wobbleNx, p.wobbleNz, 3);
        continue;
      }
      if (!p.down) continue;
      p.vy -= 9.8 * dt;
      p.x += p.vx * dt; p.y += p.vy * dt; p.z += p.vz * dt; p.rot += p.vr * dt;
      if (p.y < PIN_Y) { p.y = PIN_Y; p.vy = Math.abs(p.vy) > 1.2 ? -p.vy * 0.35 : 0; p.vx *= 1 - 1.4 * dt; p.vz *= 1 - 1.4 * dt; }
      const cx = laneX(this.lane);
      if (p.x < cx - 4.3) { p.x = cx - 4.3; p.vx *= -0.3; } else if (p.x > cx + 4.3) { p.x = cx + 4.3; p.vx *= -0.3; }
      if (p.z < WALL_Z + 0.4) { p.z = WALL_Z + 0.4; p.vz *= -0.3; }
      dirty = true;
    }
    for (let i = 0; i < this.pinsArr.length; i++) {
      const a = this.pinsArr[i]; if (!a.down) continue;
      const spd = Math.hypot(a.vx, a.vz);
      const aSide = this.sideOf(a.vx, a.vz); // a sideways-skidding pin reaches further than a head-on one
      if (spd < (aSide >= 0.5 ? 2.0 : 2.5)) continue;
      const reach = 2.5; // nearest neighbours sit ~2.3 m apart, so a rolling pin rolls into the next and chains the rack
      for (let j = 0; j < this.pinsArr.length; j++) {
        if (i === j) continue;
        const b = this.pinsArr[j];
        const dx = b.x - a.x, dz = b.z - a.z, d = Math.hypot(dx, dz);
        if (b.down) { if (this.attemptLive && !this.guttered && d < 1.1 && d > 0.001) this.rehitPin(b, spd); continue; }
        if (d < reach && d > 0.001) {
          // A falling pin topples a wobbling one for its pending (full, not double) bonus.
          if (b.wobble > 0) this.fallWobble(b, false, dx / d, dz / d, spd);
          else this.knockByPin(b, dx / d, dz / d, spd, aSide);
          dirty = true;
        }
      }
    }
    if (dirty) this.syncPins();
  }

  private stepCar(dt: number) {
    const v = this.car;
    if (!v || v.destroyed) { if (this.active && !this.attemptLive) { this.car = this.spawnCar(this.lane); this.loan = true; } return; }
    const cp = v.position; // Vehicle.position reuses its own vector: read once
    const driving = this.game.player.vehicle === v;
    let lv: { x: number; y: number; z: number } | null = null;
    try { lv = v.body.linvel(); } catch { /* busy */ }
    const spd = lv ? Math.hypot(lv.x, lv.z) : Math.abs(v.speed);
    if (this.bankCool > 0) this.bankCool -= dt;
    if (driving && !this.attemptLive && cp.z < FOUL_Z - 1 && spd > 2) {
      this.attemptLive = true; this.rolls++; this.attemptNo++; this.attemptBonus = 0; this.attemptChainKnocks = 0; this.rehitToasted = false; this.banked = false; this.spin = 0; this.curved = false;
      this.laneRing.setColor(0x3cdc5a);
      this.downAtStart = this.pinsArr.filter((q) => q.down).length;
      this.guttered = false; this.gutterToasted = false; this.wobbleToasted = false; this.offToasted = false;
      this.attemptT = 0; this.settleT = 0;
      this.game.bus.emit('mission', { kind: 'objective', id: 'bumper-bowling', text: `Lane ${this.lane + 1} - roll ${this.rolls}/${MAX_ROLLS}: bank off an orange deflector, or steer late past halfway to spin in and hook into the pocket` });
    }
    if (driving && lv && this.bankCool <= 0 && spd > 1.5 && this.bankOffDeflector(v, lv)) {
      try { lv = v.body.linvel(); } catch { /* busy */ }
    }
    // Spin: steering late (past SPIN_Z) builds signed spin and bends the roll sideways,
    // speed preserved. D steers right toward -x facing the pins, so the push is -steer.
    if (this.attemptLive && driving && lv && spd > 3) {
      const steer = v.input.steer;
      if (cp.z < SPIN_Z && Math.abs(steer) > 0.1) {
        this.spin = Math.max(-1, Math.min(1, this.spin + steer * dt * 1.6));
        if (!this.curved && Math.abs(this.spin) >= SPIN_HOOK) {
          this.curved = true; this.laneRing.setColor(0x35e0ff);
          this.game.hud.toast('HOOKING!', 'Spun in late - the pocket is open, a hooked strike pays double');
          (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.4 });
        }
        const nx = lv.x - steer * 7 * dt * Math.min(1, spd / 10);
        const m = Math.hypot(nx, lv.z);
        if (m > 0.001) {
          const k = spd / m;
          try { v.body.setLinvel({ x: nx * k, y: lv.y, z: lv.z * k }, true); lv.x = nx * k; lv.z = lv.z * k; } catch { /* busy */ }
        }
      } else if (Math.abs(steer) <= 0.1 && this.spin !== 0) {
        this.spin = Math.abs(this.spin) <= dt * 0.8 ? 0 : this.spin - Math.sign(this.spin) * dt * 0.8;
      }
    }
    if (!this.attemptLive) return;
    this.attemptT += dt;
    const off = cp.x - laneX(this.lane);
    if (!this.guttered && this.pinsArr.filter((q) => q.down).length === this.downAtStart && Math.abs(off) > GUTTER_X && cp.z < FOUL_Z && !this.gutterToasted) {
      this.guttered = true; this.gutterToasted = true;
      this.game.hud.toast('GUTTER', 'Red line crossed - this roll is spent, no pins count');
    }
    if (lv && !this.guttered && spd > 1.5) {
      for (const pin of this.pinsArr) {
        const dx = pin.x - cp.x, dz = pin.z - cp.z, d = Math.hypot(dx, dz);
        if (d >= PIN_HIT || d <= 0.001) continue;
        if (pin.wobble > 0) continue; // taps are handled for every car in tapWobbles()
        if (pin.down) { this.rehitPin(pin, spd); continue; }
        const nx = dx / d, nz = dz / d;
        const useSpd = Math.max(spd, 1.5); // a gentle bump still clips (wobbles) instead of needing fake speed
        const side = this.knockByCar(pin, nx, nz, useSpd, lv.x, lv.z);
        if (pin.down && !pin.offRack) this.chainFrom(pin, side, useSpd, lv.x, lv.z);
        const dot = lv.x * nx + lv.z * nz;
        if (dot > 0) { try { v.body.setLinvel({ x: lv.x - nx * dot * 0.7, y: lv.y, z: lv.z - nz * dot * 0.7 }, true); } catch { /* busy */ } }
      }
    }
    this.tapWobbles(); // any car, not just this one: a second car tapping pays double
    let pinsCalm = true;
    for (const q of this.pinsArr) if (q.wobble > 0 || (q.down && Math.hypot(q.vx, q.vz) > 1)) { pinsCalm = false; break; }
    const done = pinsCalm && (spd < 1.5 || cp.z < WALL_Z + 1 || cp.z > FOUL_Z + 7 || this.attemptT > 20);
    if (done) { this.settleT += dt; if (this.settleT > 0.35) this.endAttempt(); }
    else this.settleT = 0;
  }

  private startArena() {
    if (this.active || this.arenaActive || !this.arenaHoursOpen() || this.game.dead) return;
    const spawn = (x: number, z: number, yaw: number, color: number) => { try { return this.game.spawnVehicle(this.carKind(), new THREE.Vector3(x, 0.9, z), yaw, color); } catch { return null; } };
    if (this.showCars) this.showCars.visible = false;
    if (!this.game.player.vehicle) { this.aLoan = spawn(AX, AZ + 10, Math.PI, 0xffd23f); if (this.aLoan) { this.aLoan.input.handbrake = true; this.game.hud.toast('LOAN BUMPER CAR', 'Yellow car at the south gate - get in'); } }
    for (let i = 0; i < RIVAL_COLORS.length; i++) {
      const a = (i * Math.PI * 2) / RIVAL_COLORS.length + Math.PI / 2;
      const v = spawn(AX + Math.cos(a) * 8.5, AZ + Math.sin(a) * 8.5, Math.atan2(-Math.cos(a), -Math.sin(a)), RIVAL_COLORS[i]);
      if (v) {
        v.driver = 'ai'; v.input.handbrake = false;
        const ring = inst.add('ringThin', { x: v.position.x, y: 0.08, z: v.position.z, scale: 2, color: 0xffd23f, owner: this.arenaGroup });
        ring.setVisible(false);
        this.aRivals.push({ v, cd: 0, flung: false, flungT: 0, ringed: false, penaltyCd: 0, charge: 0, charging: false, chargeT: 1.5 + i * 1.2, ring, ringCol: 0, ejected: false, outT: 0 });
      }
    }
    if (!this.aRivals.length) { if (this.aLoan && !this.game.player.vehicle && !this.aLoan.destroyed) { try { this.game.removeVehicle(this.aLoan); } catch { /* gone */ } } this.aLoan = null; if (this.showCars) this.showCars.visible = true; return; }
    this.arenaActive = true; this.arenaTimeLeft = BOUT_S; this.aCharge = 0; this.aBraking = false; this.aBrakeGrace = 0; this.aWasFull = false;
    this.aHits = 0; this.aSteals = 0; this.aGrazes = 0; this.aHeat = 0; this.aOverheat = 0; this.aRinged = 0; this.aRingOuts = 0; this.aSudden = false; this.aBumperCd = 0;
    this.game.bus.emit('mission', { kind: 'start', id: 'bumper-car-arena', text: 'Night phase: hold the brake to charge, hit head-on only at a full meter while still braking - 5 full-charge braked rams win, angle one into the orange edge for 2 goals, an empty hit costs 10 seconds' });
    this.game.hud.toast('BUMPER ARENA - NIGHT PHASE', `Hold the brake to charge, hit head-on only at FULL while braking - ${AGOAL} goals pays ${PAY.gig} dollars`);
  }

  private stopArena(why = '') {
    if (!this.arenaActive) { if (this.showCars) this.showCars.visible = true; return; }
    this.arenaActive = false; this.aSudden = false; this.setHud('');
    this.arenaPlayerRing?.setVisible(false);
    for (const r of this.aRivals) { r.ring?.remove(); r.ring = null; if (!r.v.destroyed && this.game.player.vehicle !== r.v) { try { r.v.input.throttle = 0; r.v.input.steer = 0; r.v.input.handbrake = true; this.game.removeVehicle(r.v); } catch { /* gone */ } } }
    this.aRivals.length = 0;
    if (this.aLoan && !this.game.player.vehicle && !this.aLoan.destroyed) { try { this.game.removeVehicle(this.aLoan); } catch { /* gone */ } }
    this.aLoan = null;
    if (this.showCars) this.showCars.visible = true;
    if (why) this.game.hud.toast('BOUT OVER', why);
  }

  private finishArena(ok: boolean) {
    const ringed = this.aRinged;
    this.game.bus.emit('mission', { kind: ok ? 'pass' : 'fail', id: 'bumper-car-arena' });
    if (ok) { this.aWins++; this.saveArena(); this.game.bus.emit('cash', { amount: PAY.gig, reason: 'Bumper arena five full rams' }); this.game.hud.toast(this.aSudden ? 'SUDDEN-DEATH WIN!' : 'FIVE FULL-CHARGE SHOVES', `+${PAY.gig} dollars`); }
    else this.game.hud.toast('TIME UP', `Full shoves ${this.aHits}/${AGOAL}, bells ${ringed} - the shove pays are already banked`);
    this.stopArena();
  }

  private aIsEdge(px: number, pz: number, rp: { x: number; z: number }): boolean {
    const dc = Math.hypot(rp.x - AX, rp.z - AZ); if (dc < 5.5) return false;
    let dx = rp.x - px, dz = rp.z - pz; const d = Math.hypot(dx, dz); if (d < 0.5) return false; dx /= d; dz /= d;
    if (dx * (rp.x - AX) / dc + dz * (rp.z - AZ) / dc < 0.35) return false;
    return Math.hypot(rp.x + dx * 3 - AX, rp.z + dz * 3 - AZ) > ARENA_R - 1.5;
  }

  private aKnockback(r: ARival, px: number, pz: number, dist: number, full: boolean, edge = false, spent = false) {
    try {
      const rp = r.v.position;
      let dx = rp.x - px, dz = rp.z - pz; const d = Math.hypot(dx, dz) || 1; dx /= d; dz /= d;
      let tx = rp.x + dx * dist, tz = rp.z + dz * dist, vx = dx, vz = dz;
      if (full && edge) {
        const dc = Math.hypot(rp.x - AX, rp.z - AZ) || 1; vx = (rp.x - AX) / dc; vz = (rp.z - AZ) / dc;
        tx = AX + vx * A_EDGE_OUT; tz = AZ + vz * A_EDGE_OUT;
      } else {
        const rc = Math.hypot(tx - AX, tz - AZ); if (rc > ARENA_R - 1.5) { const s = (ARENA_R - 1.5) / (rc || 1); tx = AX + (tx - AX) * s; tz = AZ + (tz - AZ) * s; }
        if (full) { let bx = AX - rp.x, bz = AZ - rp.z; const bd = Math.hypot(bx, bz) || 1; bx /= bd; bz /= bd; vx = dx * 0.7 + bx * 0.3; vz = dz * 0.7 + bz * 0.3; const vl = Math.hypot(vx, vz) || 1; vx /= vl; vz /= vl; }
      }
      const speed = full && edge ? 12 : full ? 9 : 5;
      r.v.body.setTranslation({ x: tx, y: 0.9, z: tz }, true);
      r.v.body.setLinvel({ x: vx * speed, y: 0, z: vz * speed }, true);
      r.v.body.setAngvel({ x: 0, y: (Math.random() - 0.5) * 2, z: 0 }, true);
    } catch { /* physics busy */ }
    r.flung = true; r.flungT = 2.2; r.charging = false; r.chargeT = 3 + Math.random() * 5;
    if (spent) { this.aCharge = 0; this.aWasFull = false; this.aHeat = 0; this.aBrakeGrace = 0; }
    if (full && edge) {
      r.ejected = true; r.outT = 4; r.charge = 0; r.flung = false; r.ring?.setVisible(false);
      this.aRingOuts++; this.aHits = Math.min(AGOAL, this.aHits + 2);
      this.game.bus.emit('cash', { amount: PAY.petty * 4, reason: 'Bumper ring-out' });
      this.game.hud.toast(`RINGED OUT! ${this.aHits}/${AGOAL} GOALS`, `+${PAY.petty * 4} dollars - 2 goals, rival charge drained`);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.65, position: new THREE.Vector3(AX, 2, AZ) });
      if (this.aSudden || this.aHits >= AGOAL) { if (this.arenaActive) this.finishArena(true); return; }
    } else if (full) {
      this.aHits++;
      this.game.bus.emit('cash', { amount: PAY.petty * 2, reason: 'Bumper full-charge ram' });
      this.game.hud.toast(this.aSudden ? 'SUDDEN DEATH - FIRST SHOVE WINS!' : `FULL-CHARGE RAM ${this.aHits}/${AGOAL}`, this.aSudden ? 'The bell rang - shove first, take the gig' : `+${PAY.petty * 2} dollars double - rival knocked back 3 m`);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(AX, 2, AZ) });
      if (this.aSudden || this.aHits >= AGOAL) { if (this.arenaActive) this.finishArena(true); return; }
    } else if (spent) {
      this.game.hud.toast('NOT FULL YET', 'Charge spent - hold the brake to recharge, only a full braked meter bites');
    }
  }

  private aGraze(r: ARival, px: number, pz: number, fullThrottle = false) {
    this.aGrazes++;
    let stolen = 0;
    if (r.charge >= A_STEAL_MIN) { stolen = Math.floor(r.charge / 2); if (stolen >= 1) { r.charge -= stolen; this.aCharge = Math.min(A_FULL, this.aCharge + stolen); this.aSteals++; } }
    this.aHeat = Math.min(100, this.aHeat + 6);
    if (fullThrottle) this.game.hud.toast('FULL-THROTTLE GRAZE', 'Full charge wasted - keep the brake on into the next one for double pay');
    else if (stolen >= 1) this.game.hud.toast('GRAZE', `Stole +${stolen} charge - ${Math.round(this.aCharge)}%`);
    else this.game.hud.toast('GRAZE', 'Glancing hit - hold the brake to charge, then hit head-on while braking');
    this.aKnockback(r, px, pz, 1.5, false, false, false);
  }

  private aRingBell(r: ARival) {
    r.ringed = true; r.flung = false; r.charging = false; r.charge = 0; r.chargeT = 9999; r.ring?.setVisible(false); this.aRinged++;
    this.bellMat.emissiveIntensity = 2.6;
    try {
      r.v.body.setLinvel({ x: 0, y: 0, z: 0 }, true); r.v.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
      r.v.input.throttle = 0; r.v.input.steer = 0; r.v.input.handbrake = true;
      r.v.body.setTranslation({ x: AX + Math.max(-9, Math.min(9, (this.aRinged - 3) * 6)), y: 0.9, z: AZ + ARENA_R - 3 }, true);
    } catch { /* physics busy */ }
    this.game.bus.emit('cash', { amount: PAY.petty, reason: 'Bumper bell hit' });
    this.game.hud.toast(`BELL RUNG ${this.aRinged}`, `+${PAY.petty} dollars bonus - ${this.aHits}/${AGOAL} full rams`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.6, position: new THREE.Vector3(AX, 2, AZ) });
  }

  private aRespawn(r: ARival) {
    r.ejected = false; r.outT = 0; r.flung = false; r.charge = 0; r.charging = false; r.chargeT = 2 + Math.random() * 2;
    try {
      const a = Math.random() * Math.PI * 2;
      r.v.body.setTranslation({ x: AX + Math.cos(a) * 3.5, y: 0.9, z: AZ + Math.sin(a) * 3.5 }, true);
      r.v.body.setLinvel({ x: 0, y: 0, z: 0 }, true); r.v.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
      r.v.input.handbrake = false;
    } catch { /* physics busy */ }
  }

  private aDriveRival(r: ARival, px: number, pz: number) {
    if (r.ringed || r.v.destroyed) return;
    const vp = r.v.position;
    let tx = px, tz = pz;
    if (Math.hypot(vp.x - AX, vp.z - AZ) > ARENA_R - 2) { tx = AX; tz = AZ; }
    let diff = Math.atan2(tx - vp.x, tz - vp.z) - r.v.yaw; diff = Math.atan2(Math.sin(diff), Math.cos(diff));
    r.v.input.steer = THREE.MathUtils.clamp(-diff * 1.8, -1, 1);
    r.v.input.throttle = Math.abs(diff) > 1.9 ? -0.5 : Math.abs(diff) > 0.6 && Math.abs(r.v.speed) > 11 ? 0.15 : 0.75;
    r.v.input.handbrake = false;
  }

  private aReflect(car: Vehicle, cp: THREE.Vector3) {
    const dc = Math.hypot(cp.x - AX, cp.z - AZ); if (dc <= A_BUMPER_LIMIT) return;
    const nx = (cp.x - AX) / dc, nz = (cp.z - AZ) / dc;
    try {
      car.body.setTranslation({ x: AX + nx * A_BUMPER_LIMIT, y: 0.9, z: AZ + nz * A_BUMPER_LIMIT }, true);
      const lv = car.body.linvel(); const vn = lv.x * nx + lv.z * nz;
      if (vn > 0) car.body.setLinvel({ x: lv.x - 1.85 * vn * nx, y: lv.y, z: lv.z - 1.85 * vn * nz }, true);
    } catch { /* busy */ }
    if (this.aBumperCd <= 0 && Math.abs(car.speed) > 4) { this.aBumperCd = 0.6; (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.35, position: new THREE.Vector3(cp.x, 1, cp.z) }); }
  }

  private stepArena(dt: number) {
    const car = this.game.player.vehicle;
    if (this.bellMat.emissiveIntensity > 1) this.bellMat.emissiveIntensity = Math.max(1, this.bellMat.emissiveIntensity - dt * 2);
    this.arenaTimeLeft -= dt; this.aBumperCd = Math.max(0, this.aBumperCd - dt);
    if (!this.aSudden && this.arenaTimeLeft <= A_SUDDEN_S) { this.aSudden = true; this.game.hud.toast('SUDDEN DEATH!', 'Last 30 seconds - first full-charge shove wins the bout'); }
    this.aBlip.x = AX; this.aBlip.z = AZ; this.aBlip.color = this.aCharge >= A_FULL ? '#ff5a2a' : this.aCharge >= A_LOW ? '#ffd23f' : '#8a94a6';
    this.game.frameBlips.push(this.aBlip);
    this.arenaRing.setVisible(true);
    if (this.arenaTimeLeft <= 0) { this.finishArena(false); return; }
    const cp = car && !car.destroyed ? car.position : null;
    this.aBraking = !!cp && !!car && ((car.input.throttle < -0.1 && car.speed > 0.75) || (car.input.handbrake && Math.abs(car.speed) > 0.75));
    if (this.aBraking) this.aBrakeGrace = 0.5; else this.aBrakeGrace = Math.max(0, this.aBrakeGrace - dt);
    if (this.aBraking && this.aOverheat <= 0) {
      this.aCharge = Math.min(A_FULL, this.aCharge + dt * A_BRAKE_RATE);
      if (this.aCharge >= A_FULL && !this.aWasFull) { this.aWasFull = true; this.game.hud.toast('FULL CHARGE', '100% - keep the brake on and hit head-on for double pay, orange edge for 2 goals'); }
    }
    if (this.aOverheat > 0) {
      this.aOverheat -= dt;
      if (cp && car && Math.abs(car.speed) > 3) { try { const lv = car.body.linvel(); const s = 3 / (Math.abs(car.speed) || 1); car.body.setLinvel({ x: lv.x * Math.min(1, s), y: lv.y, z: lv.z * Math.min(1, s) }, true); } catch { /* busy */ } }
    } else if (this.aCharge > 0) {
      this.aHeat += dt * (5 + (this.aCharge / A_FULL) * 11);
      if (this.aHeat >= 100) { this.aHeat = 0; this.aCharge = 0; this.aWasFull = false; this.aOverheat = 5; this.game.hud.toast('OVERHEATED!', 'Charge dumped - crawling, spend it head-on next time'); }
    } else this.aHeat = Math.max(0, this.aHeat - dt * 30);
    const ringColor = this.aOverheat > 0 ? 0xff2a2a : this.aCharge >= A_FULL ? 0xff5a2a : this.aCharge >= A_LOW ? 0xffd23f : 0x8a94a6;
    if (ringColor !== this.aLastRingColor) { this.aLastRingColor = ringColor; this.arenaRing.setColor(ringColor); }
    if (cp) { this.arenaPlayerRing.set(cp.x, 0.08, cp.z, 2 + (this.aCharge / A_FULL) * 1.5); this.arenaPlayerRing.setColor(ringColor); this.arenaPlayerRing.setVisible(true); }
    else this.arenaPlayerRing.setVisible(false);
    if (cp && car) this.aReflect(car, cp);
    for (const r of this.aRivals) {
      r.cd -= dt; r.penaltyCd -= dt;
      if (r.flung) { r.flungT -= dt; if (r.flungT <= 0) r.flung = false; }
      if (r.ejected) { r.outT -= dt; r.ring?.setVisible(false); if (r.outT <= 0) this.aRespawn(r); continue; }
      if (r.ringed || r.v.destroyed) continue;
      if (r.charging) {
        r.v.input.throttle = 0; r.v.input.steer = 0; r.v.input.handbrake = true;
        if (r.charge < A_FULL) { r.charge = Math.min(A_FULL, r.charge + A_RIVAL_RATE * dt); if (r.charge >= A_FULL) { r.charging = false; r.chargeT = 3 + Math.random() * 4; } }
      } else {
        r.chargeT -= dt;
        if (r.chargeT <= 0 && Math.abs(r.v.speed) < 6) r.charging = true;
        if (Math.abs(r.v.speed) > 3) r.charge = Math.min(A_FULL, r.charge + dt * A_DRIVE_RATE * THREE.MathUtils.clamp(Math.abs(r.v.speed) / 10, 0.3, 1.4));
      }
      const rp = r.v.position;
      if (r.ring) {
        if (r.charging || r.charge >= A_STEAL_MIN) {
          const col = r.charge >= A_FULL ? 0xff5a2a : r.charge >= A_LOW ? 0xffd23f : 0x8a94a6;
          r.ring.set(rp.x, 0.08, rp.z, 2 + (r.charge / A_FULL) * 1.5);
          if (col !== r.ringCol) { r.ringCol = col; r.ring.setColor(col); }
          r.ring.setVisible(true);
        } else r.ring.setVisible(false);
      }
      if (!r.charging) this.aDriveRival(r, cp ? cp.x : AX, cp ? cp.z : AZ);
      if (r.flung && Math.hypot(rp.x - AX, rp.z - AZ) < BELL_R && Math.abs(r.v.speed) > 2.5) { this.aRingBell(r); continue; }
      if (!cp || !car || r.cd > 0 || Math.abs(car.speed) <= 2.5) continue;
      const d = Math.hypot(rp.x - cp.x, rp.z - cp.z); if (d > 3.4) continue;
      r.cd = 0.9;
      const align = (Math.sin(car.yaw) * (rp.x - cp.x) + Math.cos(car.yaw) * (rp.z - cp.z)) / (d || 1);
      const brakedHit = this.aBrakeGrace > 0;
      if (align > A_HEAD_ON && (Math.abs(car.speed) > 4 || (this.aCharge >= A_FULL && brakedHit))) {
        if (this.aCharge >= A_FULL) {
          if (!brakedHit) this.aGraze(r, cp.x, cp.z, true);
          else { const edge = this.aIsEdge(cp.x, cp.z, r.v.position); this.aKnockback(r, cp.x, cp.z, edge ? 7 : 3.5, true, edge, true); }
        } else if (this.aCharge < A_LOW) {
          if (r.penaltyCd <= 0) { r.penaltyCd = 3; this.arenaTimeLeft -= 10; this.game.hud.toast('EMPTY BUMPER!', '-10 seconds - hold the brake to charge before you hit'); }
          this.aKnockback(r, cp.x, cp.z, 1.2, false, false, false);
        } else this.aKnockback(r, cp.x, cp.z, 1.5 + 2 * (this.aCharge / A_FULL), false, false, true);
      } else this.aGraze(r, cp.x, cp.z);
      if (!this.arenaActive) return;
    }
    if (!this.arenaActive) return;
    let anyCharging = false; for (const r of this.aRivals) if (r.charging && r.charge >= A_STEAL_MIN) { anyCharging = true; break; }
    this.setHud(`${this.aSudden ? 'SUDDEN DEATH - first full braked shove wins! ' : ''}BUMPER ${this.aHits}/${AGOAL} - ${Math.ceil(this.arenaTimeLeft)}s - CHARGE ${Math.round(this.aCharge)}${this.aOverheat > 0 ? ' OVERHEATED' : this.aCharge >= A_FULL ? (this.aBraking ? ' FULL - hit head-on now, edge = 2!' : ' FULL - keep the brake on!') : this.aCharge >= A_LOW ? ' - hold the brake to full' : anyCharging ? ' - graze a charged rival' : ' - hold the brake to charge'}${!car ? ' - get in a car' : ''}`);
  }

  private updateArenaIdle(dt: number) {
    // 1 Hz gate like the old arena: the set stays visible, prompt only at night near the start.
    const cam = this.game.gfx.camera.position;
    const camNear = Math.hypot(cam.x - AX, cam.z - AZ) <= 300;
    this.arenaGroup.visible = camNear;
    if (!camNear) return;
    this.aIdleAcc += dt;
    const tick = this.aIdleAcc >= 1; if (tick) this.aIdleAcc = 0;
    if (tick || !this.aIdleTicked) {
      this.aIdleTicked = true;
      this.aIdleOpen = this.arenaHoursOpen();
      const p = this.game.player.position;
      this.aIdleNear = this.aIdleOpen && Math.hypot(p.x - ASTART_X, p.z - ASTART_Z) < 10;
      const showRing = this.aIdleOpen;
      if (showRing !== this.aIdleRingShown) { this.aIdleRingShown = showRing; this.arenaStartRing.setVisible(showRing); }
    }
    if (this.aIdleOpen) this.game.frameBlips.push(this.aBlip);
    if (this.aIdleNear) {
      (this.game as any).interact?.offer({ id: 'bumper-car-arena-start', x: ASTART_X, y: 1, z: ASTART_Z, r: 8, priority: 5, vehicleOk: true, label: `Start Bumper Arena night phase - hold the brake to charge, hit head-on only at full while braking, ${AGOAL} full-charge braked rams pay ${PAY.gig} dollars`, act: () => this.startArena() });
      this.setHud(`BUMPER ARENA NIGHT PHASE - hold the brake to charge, hit only at full while braking - wins: ${this.aWins}`);
    } else if (!this.arenaActive) this.setHud('');
  }

  busy() { return this.active || this.arenaActive; }
  debug() { return { active: this.active, visible: this.group.visible, lane: this.lane, timeLeft: Math.round(this.timeLeft), pinsDown: this.pinsArr.filter((p) => p.down).length, wobbling: this.pinsArr.filter((p) => p.wobble > 0).length, wobbleLeft: this.pinsArr.filter((p) => p.wobble > 0).map((p) => Math.round(p.wobble * 100) / 100), wins: this.wins, attemptBonus: this.attemptBonus, chainKnocks: this.attemptChainKnocks, spin: Math.round(this.spin * 100) / 100, curved: this.curved, banked: this.banked, arenaActive: this.arenaActive, arenaVisible: this.arenaGroup.visible, arenaHits: this.aHits, arenaCharge: Math.round(this.aCharge), arenaRivals: this.aRivals.length, arenaWins: this.aWins }; }

  update(dt: number) {
    this.belt?.tick(this.game);
    if (this.disposed) return;
    if (this.arenaActive) { this.arenaGroup.visible = true; this.stepArena(dt); return; }
    const cam = this.game.gfx.camera.position;
    const camFar = Math.hypot(cam.x - CX, cam.z - CZ) > NEAR && Math.hypot(cam.x - AX, cam.z - AZ) > NEAR;
    this.group.visible = Math.hypot(cam.x - CX, cam.z - CZ) <= NEAR || this.active;
    if (camFar && !this.active) { this.setHud(''); return; }
    const p = this.game.player.position;
    const open = this.hoursOpen();

    if (!this.active) {
      this.updateArenaIdle(dt);
      if (this.aIdleNear) return;
      this.ring.setVisible(open && Math.hypot(p.x - CX, p.z - CZ) < 40);
      if (!open) { this.setHud(`BUMPER BOWLING - 11:00-21:00 - wins: ${this.wins}`); return; }
      if (Math.hypot(p.x - CX, p.z - CZ) < 14) {
        (this.game as any).interact?.offer({
          id: 'bumper-bowling-start', x: CX, y: 1, z: CZ, r: 14, priority: 5,
          label: `Start Bumper Bowling - bowl a bumper car into 10 car pins and chain the rack - strike pays ${PAY.gig + PAY.job * 2} dollars`,
          act: () => this.start(),
        });
        this.setHud(`BUMPER BOWLING - clip a pin to wobble it, tap it for double - double ${PAY.job * 2} dollars, strike ${PAY.gig + PAY.job * 2} dollars - wins: ${this.wins}`);
      } else this.setHud('');
      return;
    }

    this.timeLeft -= dt;
    const rackX = laneX(this.lane);
    this.blip.x = rackX; this.blip.z = PIN_Z; this.blip.color = this.lane >= LANE_N - 1 ? '#ff5a2a' : '#3cdc5a';
    this.game.frameBlips.push(this.blip);
    this.ring.setVisible(false);
    this.laneRing.set(rackX, 0.06, PIN_Z - 1.5, 4.5); this.laneRing.setVisible(true);
    this.foulRing.set(rackX, 0.07, FOUL_Z, 3.6); this.foulRing.setVisible(true);
    if (this.timeLeft <= 0) { this.finish(false, 'Out of time - the pins win'); return; }
    if (this.bankFlash > 0) { this.bankFlash -= dt; if (this.bankFlash <= 0) this.bankRing.setVisible(false); }
    if (this.boardFlash > 0) {
      this.boardFlash -= dt;
      this.boardMat.color.setHex(Math.sin(this.game.time * 20) > 0 ? 0xffd23f : 0xffffff);
      if (this.boardFlash <= 0) { this.boardMat.color.setHex(0xffffff); this.boardKey = ''; this.drawBoard('BOWLING BAY', `${this.pinsArr.filter((q) => q.down).length}/${PIN_N} DOWN`, `LANE ${this.lane + 1} - WINS ${this.wins}`); }
    }
    const downN = this.pinsArr.filter((q) => q.down).length;
    const wobN = this.pinsArr.filter((q) => q.wobble > 0).length;
    this.stepPins(dt);
    this.stepCar(dt);
    if (!this.active) return;
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car && Math.hypot(p.x - this.car.position.x, p.z - this.car.position.z) < 6) {
      this.setHud(`BOWLING LANE ${this.lane + 1}/4 - ${Math.ceil(this.timeLeft)}s - ${downN}/${PIN_N} down - get in the yellow bumper car`);
    } else if (this.guttered) {
      this.setHud(`BOWLING LANE ${this.lane + 1}/4 - ${Math.ceil(this.timeLeft)}s - ${downN}/${PIN_N} down - GUTTER: roll spent`);
    } else {
      const off = this.car && !this.car.destroyed ? Math.abs(this.car.position.x - rackX) : 0;
        this.setHud(`BOWLING LANE ${this.lane + 1}/4 - ${Math.ceil(this.timeLeft)}s - ${downN}/${PIN_N} down - roll ${Math.min(this.rolls + 1, MAX_ROLLS)}/${MAX_ROLLS}${wobN > 0 ? ' - PIN WOBBLING: tap it for double!' : off > GUTTER_X - 0.6 ? ' - GUTTER LINE!' : this.curved ? ' - HOOKED: strike pays double!' : this.banked ? ' - BANKED: strike pays double!' : this.attemptLive && this.car && this.car.position.z < SPIN_Z ? ' - steer now to hook!' : Math.abs(this.spin) > 0.15 ? ` - SPIN ${Math.round(Math.abs(this.spin) * 100)}%` : ' - bank off an orange deflector or steer late to hook'}${this.attemptBonus > 0 ? ` - bonus ${this.attemptBonus}` : ''}${this.game.wanted?.level > 0 ? ' - wanted +25%' : ''}`);
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  dispose() {
    this.belt?.dispose(); this.belt = null;
    this.disposed = true; this.active = false; this.attemptLive = false;
    this.removeCar();
    this.stopArena();
    this.ring.remove(); this.laneRing.remove(); this.wobbleRing.remove(); this.bankRing.remove(); this.foulRing.remove();
    this.arenaRing?.remove(); this.arenaStartRing?.remove(); this.arenaPlayerRing?.remove();
    for (const m of this.arenaEdgeMarks) m.remove();
    this.arenaEdgeMarks.length = 0;
    for (const g of this.arenaGeos) g.dispose();
    this.arenaGeos.length = 0;
    this.bellMat.dispose();
    this.game.gfx.scene.remove(this.arenaGroup);
    this.boardMat.dispose(); this.boardTex.dispose();
    this.pins.dispose(); this.cones.dispose();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.hud?.remove();
    delete (this.game as any).bumperBowling;
  }
}

/**
 * S2821 — Bayline Pigeon Races, Palm Flats loft (451, -41); release cage and
 * perches on the pavement at (504.5, -41), clear of the kart pit. The wind flag is
 * the timing: feed six marked birds (hold 2 s each), then hold the release
 * cage open only while the roof flag streams toward the pier loft. A release
 * in a luff scatters the flock and costs 20 s. Daytime only (06:00-19:00).
 * One merged stucco loft + one instanced flock of 12; PropKit props only.
 */
import * as THREE from 'three';
import { mats } from '../render/Mats';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { props } from '../render/PropKit';
import { inst, type InstHandle } from '../render/SharedInst';
import type { Game, System } from '../core/Game';

const HOME: [number, number] = [451, -41];
const RELEASE: [number, number] = [504.5, -41]; // release cage + perches on the pavement 12.5 m off the x = 492 road
const PIER: [number, number] = [262, 600];
const BOARD: [number, number] = [451, -51];
const DESK: [number, number] = [456, -50];
const CAGE: [number, number] = [RELEASE[0], RELEASE[1]];
const N = 12, START = 6, END = 19, MAX_DIST = 600, WIND_CYCLE = 5, GOOD_LEN = 3.0;
const STAKES = [5, 10, 25, 50, 100];
const NAMES = ['Dusk', 'Comet', 'Silver', 'Pepper', 'Mango', 'Rocket', 'Bramble', 'Nimbus', 'Jasper', 'Wren', 'Atlas', 'Pixie'];
const SCHEME = [0x9aa0a8, 0xf2f0e8, 0x3a3d44];
const SAND = 0xe8d5a8, TURQ = 0x17b8b0, ROOF = 0xc65a3a;
const PIER_YAW = Math.atan2(PIER[0] - RELEASE[0], PIER[1] - RELEASE[1]);

function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.attributes.position.count, c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
const flat = (g: THREE.BufferGeometry) => { const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n; };
function box(w: number, h: number, d: number, x: number, y: number, z: number, hex: number, ry = 0): THREE.BufferGeometry {
  const g = new THREE.BoxGeometry(w, h, d); if (ry) g.rotateY(ry); g.translate(x, y, z); return tint(flat(g), hex);
}
function cyl(rt: number, rb: number, h: number, seg: number, x: number, y: number, z: number, hex: number, rx = 0): THREE.BufferGeometry {
  const g = new THREE.CylinderGeometry(rt, rb, h, seg); if (rx) g.rotateX(rx); g.translate(x, y, z); return tint(flat(g), hex);
}
function pigeonGeometry(): THREE.BufferGeometry {
  const p: THREE.BufferGeometry[] = [];
  const body = new THREE.SphereGeometry(0.16, 10, 8); body.scale(0.85, 0.95, 1.35); body.translate(0, 0.22, 0);
  p.push(tint(flat(body), 0xffffff));
  const head = new THREE.SphereGeometry(0.09, 9, 7); head.translate(0, 0.36, 0.2); p.push(tint(flat(head), 0xffffff));
  const beak = new THREE.ConeGeometry(0.03, 0.12, 6); beak.rotateX(Math.PI / 2); beak.translate(0, 0.35, 0.32);
  p.push(tint(flat(beak), 0xe8a020));
  const tail = new THREE.BoxGeometry(0.16, 0.03, 0.22); tail.translate(0, 0.2, -0.3); p.push(tint(flat(tail), 0x8a8f98));
  for (const s of [-1, 1]) {
    const wing = new THREE.BoxGeometry(0.34, 0.03, 0.2); wing.translate(s * 0.26, 0.28, -0.02); p.push(tint(flat(wing), 0xffffff));
    const eye = new THREE.SphereGeometry(0.018, 6, 5); eye.translate(s * 0.055, 0.39, 0.26); p.push(tint(flat(eye), 0x111111));
    const leg = new THREE.CylinderGeometry(0.012, 0.012, 0.12, 5); leg.translate(s * 0.05, 0.06, 0); p.push(tint(flat(leg), 0xd8641e));
  }
  return mergeGeometries(p, false)!;
}

export class PigeonRaces implements System {
  static anchor = { x: RELEASE[0], z: RELEASE[1], r: 60 };
  private group = new THREE.Group();
  private mesh!: THREE.InstancedMesh;
  private kitMesh: THREE.Mesh | null = null;
  private flagMat = mats.unique({ color: TURQ, roughness: 0.7, side: THREE.DoubleSide });
  private flagGroup = new THREE.Group();
  private flagMesh!: THREE.Mesh;
  private cageDoor!: THREE.Mesh;
  private ring!: InstHandle;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private perchX = new Float32Array(N); private perchY = new Float32Array(N); private perchZ = new Float32Array(N);
  private x = new Float32Array(N); private y = new Float32Array(N); private z = new Float32Array(N);
  private yaw = new Float32Array(N); private phase = new Float32Array(N);
  private prog = new Float32Array(N); private speedF = new Float32Array(N);
  private lane = new Float32Array(N); private alt = new Float32Array(N);
  private flying = new Uint8Array(N); private hopT = new Float32Array(N);
  private racing = false; private raceT = 0; private finished = new Uint8Array(N);
  private finishOrder: number[] = []; private settled = false;
  private betBird = 0; private betStakeIdx = 2; private betBirdIdx = -1; private betStake = 0;
  private shiftPhase: 'idle' | 'feed' | 'release' = 'idle';
  private targets: number[] = []; private targetIdx = 0;
  private penaltyT = 0; private scatterT = 0; private lastWindGood: boolean | null = null;
  private shiftsDone = 0; private racesRun = 0; private announced = false;
  private disposed = false;
  private mat = new THREE.Matrix4(); private quat = new THREE.Quaternion();
  private euler = new THREE.Euler(); private pos = new THREE.Vector3(); private scl = new THREE.Vector3();
  private tmp = new THREE.Color();

  constructor(private game: Game) {
    (game as any).pigeonRaces = this;
    this.group.name = 'pigeon-loft';
    game.gfx.scene.add(this.group);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffe9c8;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);

    const rng = mulberry32(161161);
    for (let i = 0; i < N; i++) {
      const row = Math.floor(i / 4), col = i % 4;
      this.perchX[i] = RELEASE[0] - 4.5 + col * 3; this.perchZ[i] = RELEASE[1] - 6.5 + row * 2.2;
      this.perchY[i] = 0.15;
      this.x[i] = this.perchX[i]; this.y[i] = this.perchY[i]; this.z[i] = this.perchZ[i];
      this.yaw[i] = (rng() - 0.5) * 0.4; this.phase[i] = rng() * Math.PI * 2;
      this.lane[i] = (rng() - 0.5) * 12; this.alt[i] = 16 + rng() * 6;
    }
    this.mesh = new THREE.InstancedMesh(pigeonGeometry(), mats.std({ vertexColors: true, roughness: 0.85, flatShading: true }), N);
    this.mesh.name = 'pigeon-racers'; this.mesh.frustumCulled = false; this.mesh.visible = false;
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    for (let i = 0; i < N; i++) { this.tmp.setHex(SCHEME[i % 3]); this.mesh.setColorAt(i, this.tmp); this.place(i, 0); }
    if (this.mesh.instanceColor) this.mesh.instanceColor.needsUpdate = true;
    this.group.add(this.mesh);

    this.buildKit();
    this.ring = inst.add('ring', { x: RELEASE[0], y: 0.2, z: RELEASE[1], scale: 1.6, color: 0xffd45a, owner: this.group });
    this.ring.setVisible(false);
  }

  debug() {
    return { active: this.shiftPhase !== 'idle' || this.racing, visible: this.group.visible, birds: N, racing: this.racing,
      windGood: this.windGood(), phase: this.shiftPhase, fed: this.targetIdx, penalty: Math.ceil(this.penaltyT),
      bet: this.betBirdIdx, races: this.racesRun, shifts: this.shiftsDone, tod: +this.game.gfx.timeOfDay.toFixed(2) };
  }

  busy() { return this.racing || this.shiftPhase !== 'idle'; }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private windPhase(t: number) { return ((t % WIND_CYCLE) + WIND_CYCLE) % WIND_CYCLE; }
  private windGood() { return this.windPhase(this.game.time) < GOOD_LEN; }

  private buildKit() {
    const parts: THREE.BufferGeometry[] = [];
    const rng = mulberry32(42);
    const loft = (cx: number, cz: number, w: number, d: number, h: number, wallHex: number, roofHex: number) => {
      parts.push(box(w, 0.2, d, cx, 0.1, cz, 0x8a7a5e));
      parts.push(box(w, h, 0.18, cx, h / 2, cz + d / 2, wallHex));
      parts.push(box(0.18, h, d, cx - w / 2, h / 2, cz, wallHex));
      parts.push(box(0.18, h, d, cx + w / 2, h / 2, cz, wallHex));
      const half = (d - 2.2) / 2; // front wall (faces -z, toward the show spot) with a door gap
      parts.push(box(w, h, 0.18, cx, h / 2, cz - d / 2 + half / 2, wallHex));
      parts.push(box(w, h, 0.18, cx, h / 2, cz - d / 2 - half / 2, wallHex));
      parts.push(box(2.2, 0.8, 0.18, cx, h - 0.4, cz - d / 2, wallHex));
      parts.push(box(w + 1.2, 0.16, d + 1.2, cx, h + 0.35, cz, roofHex));
      parts.push(box(w + 0.6, 0.14, d + 0.6, cx, h + 0.72, cz, roofHex));
      parts.push(box(w + 1.3, 0.22, 0.25, cx, h - 0.1, cz - d / 2 - 0.1, TURQ)); // turquoise front trim
      parts.push(box(w + 1.3, 0.22, 0.25, cx, h - 0.1, cz + d / 2 + 0.1, TURQ));
      for (const ox of [-w / 2 + 0.4, w / 2 - 0.4]) parts.push(cyl(0.09, 0.09, h + 0.6, 6, cx + ox, (h + 0.6) / 2, cz - d / 2 + 0.3, TURQ));
      return h;
    };
    const h = loft(HOME[0], HOME[1], 13, 9, 3.4, SAND, ROOF);
    for (let r = 0; r < 3; r++) { // perch rails on the pavement at the release cage, not in the loft
      const pz = RELEASE[1] - 6.5 + r * 2.2;
      parts.push(box(9.6, 0.12, 0.3, RELEASE[0], 0.35, pz, TURQ));
      parts.push(box(9.6, 0.1, 0.28, RELEASE[0], 0.12, pz + 0.4, 0xd8cfa8));
      for (const ox of [-4.6, 4.6]) parts.push(cyl(0.09, 0.09, 0.35, 6, RELEASE[0] + ox, 0.18, pz, 0x6a4a2e));
    }
    // release cage on the front-east wall, door mesh pivots on release
    parts.push(box(2.4, 0.15, 1.8, CAGE[0], 0.08, CAGE[1], 0x6a4a2e));
    for (let k = 0; k < 5; k++) parts.push(box(0.08, 1.6, 1.7, CAGE[0] - 1 + k * 0.5, 0.9, CAGE[1], 0x5a5e64));
    parts.push(box(2.4, 0.14, 1.8, CAGE[0], 1.76, CAGE[1], TURQ));
    // pier loft, smaller
    const deckFrom = parts.length; // what follows stands on the carnival deck (y 2), clear of its stalls
    loft(PIER[0] - 2.2, PIER[1], 5.4, 5, 2.6, SAND, ROOF);
    for (let i = deckFrom; i < parts.length; i++) parts[i].translate(0, 2, 0);
    for (const s of [-5, 5]) parts.push(cyl(0.14, 0.16, 5.5, 7, HOME[0] + s, 2.75, HOME[1] - 3.5, 0xf2c14e));
    for (let i = 0; i < 6; i++) parts.push(cyl(0.32, 0.38, 0.7, 8, HOME[0] - 5 + rng() * 10, 0.35, HOME[1] - 5.5 + rng() * 1.5, i % 2 ? 0xc8b088 : 0x9ab05a));
    const kitGeo = mergeGeometries(parts, false);
    if (kitGeo) {
      const kit = new THREE.Mesh(kitGeo, mats.std({ vertexColors: true, roughness: 0.85, flatShading: true }));
      kit.name = 'pigeon-loft-kit'; kit.frustumCulled = false;
      this.kitMesh = kit; this.group.add(kit);
    }
    // cage door (own mesh so it can swing on a good release)
    this.cageDoor = new THREE.Mesh(new THREE.BoxGeometry(0.1, 1.6, 1.6), this.flagMat);
    this.cageDoor.position.set(CAGE[0] - 1.05, 0.9, CAGE[1]); this.cageDoor.castShadow = false;
    this.group.add(this.cageDoor);
    // wind flag on a roof pole
    const poleGeo = mergeGeometries([cyl(0.06, 0.07, 2.6, 6, HOME[0], h + 0.8, HOME[1], 0x6a4a2e)], false);
    if (poleGeo) this.group.add(new THREE.Mesh(poleGeo, mats.std({ vertexColors: true, roughness: 0.7 })));
    this.flagGroup.position.set(HOME[0], h + 2.0, HOME[1]);
    this.flagMesh = new THREE.Mesh(new THREE.PlaneGeometry(2.4, 0.75, 6, 1), this.flagMat);
    this.flagMesh.rotation.y = Math.PI / 2; this.flagMesh.position.set(0, 0, 1.2); this.flagMesh.castShadow = false;
    this.flagGroup.add(this.flagMesh); this.group.add(this.flagGroup);
    // PropKit dressing (5 props)
    props.add(this.group, 'neon', { x: HOME[0], y: 2.6, z: HOME[1] - 4.75, rotY: Math.PI, text: 'PIGEONS', color: TURQ });
    props.add(this.group, 'sign', { x: BOARD[0], z: BOARD[1] + 0.5, rotY: Math.PI, text: 'BETTING\nBOARD', color: TURQ });
    props.add(this.group, 'desk', { x: DESK[0], z: DESK[1], rotY: Math.PI, text: 'BET 2.5x', color: 0xf2c14e });
    props.add(this.group, 'lamp', { x: HOME[0] - 6.5, z: HOME[1] - 6, color: TURQ });
    props.add(this.group, 'floodlight', { x: HOME[0] + 7.5, z: HOME[1] - 6.5, rotY: Math.PI, color: TURQ });
  }

  private place(i: number, t: number) {
    const fly = this.flying[i] === 1;
    const flap = fly ? Math.sin(t * 13 + this.phase[i]) * 0.5 : Math.sin(t * 1.6 + this.phase[i]) * 0.03;
    const bob = fly ? Math.sin(t * 3.1 + this.phase[i]) * 0.35 : Math.abs(Math.sin(t * 2.2 + this.phase[i])) * 0.02;
    const hop = !fly && this.hopT[i] > 0 ? Math.sin((1 - this.hopT[i] / 0.35) * Math.PI) * 0.12 : 0;
    this.euler.set(flap * 0.4, this.yaw[i], fly ? flap : 0, 'YXZ');
    this.quat.setFromEuler(this.euler);
    this.pos.set(this.x[i], this.y[i] + bob + hop, this.z[i]);
    this.scl.setScalar(1); this.mat.compose(this.pos, this.quat, this.scl);
    this.mesh.setMatrixAt(i, this.mat);
  }

  private startRace() {
    this.racing = true; this.raceT = 0; this.settled = false; this.finishOrder = []; this.finished.fill(0);
    for (let i = 0; i < N; i++) {
      this.prog[i] = 0; this.flying[i] = 1;
      this.x[i] = this.perchX[i]; this.y[i] = this.perchY[i]; this.z[i] = this.perchZ[i];
      this.yaw[i] = PIER_YAW; this.speedF[i] = 0.9 + Math.random() * 0.2;
    }
    this.game.bus.emit('toast', { big: 'RELEASE!', small: '12 pigeons streaming to the pier loft in a clean wind' });
  }

  private settleRace() {
    this.settled = true; this.racesRun++;
    const first = this.finishOrder[0];
    this.game.bus.emit('toast', { big: `${NAMES[first]} WINS!`, small: `${NAMES[first]} takes the pier loft` });
    if (this.betBirdIdx >= 0 && this.betStake > 0) {
      const second = this.finishOrder[1];
      if (this.betBirdIdx === first) {
        const pay = Math.round(this.betStake * 2.5);
        this.game.bus.emit('cash', { amount: pay, reason: 'pigeon race winner' });
        this.game.bus.emit('toast', { big: 'WINNER!', small: `${NAMES[first]} paid ${pay} dollars (2.5x)` });
      } else if (this.betBirdIdx === second) {
        const pay = Math.round(this.betStake * 1.2);
        this.game.bus.emit('cash', { amount: pay, reason: 'pigeon race second' });
        this.game.bus.emit('toast', { big: 'SECOND PLACE', small: `${NAMES[this.betBirdIdx]} paid ${pay} dollars (1.2x)` });
      } else this.game.bus.emit('toast', { big: 'BET LOST', small: `${NAMES[this.betBirdIdx]} finished ${this.finishOrder.indexOf(this.betBirdIdx) + 1} of 12` });
    }
    this.betBirdIdx = -1; this.betStake = 0;
  }

  private startShift() {
    if (this.racing || this.penaltyT > 0 || this.shiftPhase !== 'idle') return;
    this.shiftPhase = 'feed'; this.targetIdx = 0;
    const pool = [...Array(N).keys()]; this.targets = [];
    for (let k = 0; k < 6; k++) this.targets.push(pool.splice(Math.floor(Math.random() * pool.length), 1)[0]);
    this.game.bus.emit('toast', { big: 'LOFT SHIFT', small: 'Hold at the ring to feed the 6 marked birds' });
  }

  private feedOne() {
    if (this.shiftPhase !== 'feed') return;
    const ti = this.targets[this.targetIdx]; this.hopT[ti] = 0.35; this.targetIdx++;
    if (this.targetIdx >= 6) {
      this.shiftPhase = 'release';
      this.game.bus.emit('toast', { big: 'ALL FED', small: 'Watch the flag - hold the cage open only when it streams' });
    }
  }

  private tryRelease() {
    if (this.shiftPhase !== 'release' || this.penaltyT > 0) return;
    if (this.windGood()) {
      this.shiftPhase = 'idle'; this.cageDoor.rotation.y = -1.9;
      const pay = 80 + Math.floor(Math.random() * 71); this.shiftsDone++;
      this.game.bus.emit('cash', { amount: pay, reason: 'pigeon loft shift' });
      this.game.bus.emit('toast', { big: 'CLEAN WIND!', small: `Flock released - +${pay} dollars` });
      this.startRace();
    } else {
      this.scatterT = 1.4; this.penaltyT = 20;
      this.game.bus.emit('toast', { big: 'SCATTERED!', small: 'Wrong wind - the birds scatter. Wait 20 s' });
    }
  }

  private placeBet() {
    if (this.racing) { this.game.bus.emit('toast', { big: 'RACE FLYING', small: 'The next release is after this flock lands' }); return; }
    const stake = STAKES[this.betStakeIdx];
    if (this.game.player.cash < stake) { this.game.bus.emit('toast', { big: 'NOT ENOUGH CASH', small: `Backing ${NAMES[this.betBird]} costs ${stake} dollars` }); return; }
    this.betBirdIdx = this.betBird; this.betStake = stake;
    this.game.bus.emit('cash', { amount: -stake, reason: 'pigeon race bet' });
    this.game.bus.emit('toast', { big: `BACKED ${NAMES[this.betBird]}`, small: `${stake} dollars - winner pays 2.5x, second 1.2x` });
    this.startRace();
  }

  private updateFlag(t: number) {
    const ph = this.windPhase(t), good = ph < GOOD_LEN;
    const s = good ? 1 : Math.max(0.3, 1 - (ph - GOOD_LEN) / (WIND_CYCLE - GOOD_LEN) * 0.7);
    this.flagGroup.rotation.y = PIER_YAW + (good ? Math.sin(t * 1.3) * 0.08 : Math.sin((ph - GOOD_LEN) / (WIND_CYCLE - GOOD_LEN) * Math.PI) * 1.15);
    this.flagMesh.scale.set(0.35 + 0.65 * s, 1, 1);
    this.flagMesh.position.y = good ? 0 : -0.22 * (1 - s);
    if (this.lastWindGood !== good) {
      this.lastWindGood = good;
      this.flagMat.color.setHex(good ? TURQ : 0xd98a2e);
    }
  }

  update(dt: number) {
    if (dt <= 0 || this.disposed) return;
    const g = this.game, t = g.time, tod = g.gfx.timeOfDay, p = g.player.position;
    const near = Math.min(Math.hypot(p.x - HOME[0], p.z - HOME[1]), Math.hypot(p.x - RELEASE[0], p.z - RELEASE[1]), Math.hypot(p.x - PIER[0], p.z - PIER[1])) <= MAX_DIST;
    const on = tod >= START && tod < END && near;
    if (!on) {
      this.group.visible = false; this.setHud('');
      if (this.shiftPhase !== 'idle' || this.racing) { this.shiftPhase = 'idle'; this.racing = false; this.penaltyT = 0; }
      return;
    }
    if (!this.announced) { this.announced = true; g.bus.emit('toast', { big: 'PIGEON LOFT', small: 'Feed the cage shift, then release in a clean wind' }); }
    this.group.visible = true;
    this.updateFlag(t);
    if (this.penaltyT > 0) this.penaltyT = Math.max(0, this.penaltyT - dt);
    if (this.scatterT > 0) this.scatterT -= dt;

    if (this.racing) {
      this.raceT += dt;
      for (let i = 0; i < N; i++) {
        if (this.finished[i]) continue;
        this.prog[i] += dt * 0.032 * this.speedF[i];
        const s = Math.min(1, this.prog[i]);
        this.x[i] = RELEASE[0] + (PIER[0] - RELEASE[0]) * s + Math.cos(PIER_YAW) * Math.sin(s * 9 + this.phase[i]) * this.lane[i];
        this.z[i] = RELEASE[1] + (PIER[1] - RELEASE[1]) * s - Math.sin(PIER_YAW) * Math.sin(s * 9 + this.phase[i]) * this.lane[i];
        this.y[i] = this.alt[i] + Math.sin(s * 14 + this.phase[i]) * 1.6;
        this.yaw[i] = PIER_YAW;
        if (s >= 1) {
          this.finished[i] = 1; this.flying[i] = 0; this.finishOrder.push(i);
          this.x[i] = PIER[0] - 3 + i * 0.55; this.y[i] = 1.1; this.z[i] = PIER[1] + 2.2; this.yaw[i] = Math.PI;
        }
      }
      if (this.finishOrder.length === N && !this.settled) this.settleRace();
      if (this.finishOrder.length === N && this.raceT > 14) {
        this.racing = false; this.cageDoor.rotation.y = 0;
        for (let i = 0; i < N; i++) { this.x[i] = this.perchX[i]; this.y[i] = this.perchY[i]; this.z[i] = this.perchZ[i]; this.flying[i] = 0; this.yaw[i] = 0; }
      }
    } else {
      for (let i = 0; i < N; i++) {
        if (this.hopT[i] > 0) this.hopT[i] -= dt;
        else if (Math.random() < dt * 0.04) this.hopT[i] = 0.35;
        const scatter = this.scatterT > 0 ? Math.sin(t * 9 + this.phase[i]) * 0.8 : 0;
        this.x[i] += (this.perchX[i] - this.x[i]) * Math.min(1, dt * 3) + scatter * dt;
        this.z[i] += (this.perchZ[i] - this.z[i]) * Math.min(1, dt * 3) + Math.cos(t * 8 + this.phase[i]) * scatter * dt;
        this.y[i] = this.perchY[i]; this.yaw[i] += Math.sin(t * 0.7 + this.phase[i]) * 0.08 * dt;
      }
    }
    for (let i = 0; i < N; i++) this.place(i, t);
    this.mesh.instanceMatrix.needsUpdate = true;

    const onFoot = !g.player.vehicle && !g.dead;
    const interact = (g as any).interact;
    const dBoard = Math.hypot(p.x - BOARD[0], p.z - BOARD[1]);
    const dDesk = Math.hypot(p.x - DESK[0], p.z - DESK[1]);
    const dCage = Math.hypot(p.x - CAGE[0], p.z - CAGE[1]);
    const good = this.windGood();
    let hud = '';

    if (this.shiftPhase === 'feed' && onFoot) {
      const ti = this.targets[this.targetIdx];
      this.ring.setVisible(true);
      this.ring.set(this.perchX[ti], this.perchY[ti] + 0.05, this.perchZ[ti], 1.6);
      hud = `FEED ${NAMES[ti]} - ${this.targetIdx + 1}/6 - hold at the ring`;
      if (Math.hypot(p.x - this.perchX[ti], p.z - this.perchZ[ti]) < 3.5) {
        interact?.offer({ id: 'pigeon-feed', x: this.perchX[ti], y: 1, z: this.perchZ[ti], r: 3.5, priority: 8, hold: 2,
          label: `Feed ${NAMES[ti]} (${this.targetIdx + 1}/6)`, act: () => this.feedOne() });
      }
    } else if (this.shiftPhase === 'release' && onFoot) {
      this.ring.setVisible(false);
      hud = this.penaltyT > 0 ? `SCATTERED - wait ${Math.ceil(this.penaltyT)} s` : good ? 'WIND STREAMING - hold the cage open!' : 'WIND LUFFING - wait for the flag';
      if (dCage < 3.5 && this.penaltyT <= 0) {
        interact?.offer({ id: 'pigeon-release', x: CAGE[0], y: 1, z: CAGE[1], r: 3.5, priority: 9, hold: 1.5,
          label: good ? 'Hold cage open - clean wind!' : 'Hold cage open - flag luffing!', act: () => this.tryRelease() });
      }
    } else if (onFoot && !this.racing && this.penaltyT <= 0) {
      this.ring.setVisible(false);
      if (dCage < 3.2) interact?.offer({ id: 'pigeon-shift', x: CAGE[0], y: 1, z: CAGE[1], r: 3.2, priority: 6,
        label: 'Start feeding shift - 6 birds', act: () => this.startShift() });
      if (dBoard < 3.2) interact?.offer({ id: 'pigeon-cycle', x: BOARD[0], y: 1, z: BOARD[1], r: 3.2, priority: 4,
        label: `Next bird - now ${NAMES[this.betBird]}`, act: () => { this.betBird = (this.betBird + 1) % N; } });
      if (dDesk < 3.2) interact?.offer({ id: 'pigeon-bet', x: DESK[0], y: 1, z: DESK[1], r: 3.2, priority: 7, hold: 1,
        label: `Back ${NAMES[this.betBird]} - ${STAKES[this.betStakeIdx]} dollars`, act: () => this.placeBet() });
    } else {
      this.ring.setVisible(false);
      if (this.racing) hud = `RACE - ${this.finishOrder.length}/12 home`;
    }
    this.setHud(hud);
    if (this.shiftPhase === 'feed' && this.targetIdx < 6) g.frameBlips.push({ x: this.perchX[this.targets[this.targetIdx]], z: this.perchZ[this.targets[this.targetIdx]], color: '#ffd45a', size: 1.4 });
  }

  dispose() {
    this.disposed = true;
    this.game.gfx.scene.remove(this.group);
    this.ring.remove();
    this.mesh.geometry.dispose();
    this.kitMesh?.geometry.dispose();
    this.flagMesh?.geometry.dispose();
    this.cageDoor?.geometry.dispose();
    this.flagMat.dispose();
    this.hud?.remove(); this.lastHud = '';
    delete (this.game as any).pigeonRaces;
  }
}

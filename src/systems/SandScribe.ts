/**
 * S3183 - SandScribe. A 60 x 60 m sheet of raked sand at (542, -491): drive or
 * walk a figure in the sand and the picture stays for everybody to see from the
 * air. Five figures in turn (fish, star, heart, spiral, wave), shown by 40
 * white stones. The line starts at the first stone and follows the car; each
 * stone you pass turns gold and sings the next note. Score = share of the figure
 * you followed, minus half of what was drawn beside it. A closed figure ends the
 * run by itself; the drawing stays until the rake wipes it before the next run.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { BeltGround } from '../world/BeltGround';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { PAY } from './Bank';

const X0 = 512, X1 = 572, Z0 = -521, Z1 = -461;
const CX = 542, CZ = -491, START_X = 514, START_Z = -487;
const DURATION = 90, TRACK_MAX = 900, STONES = 40, STEP = 0.5, TOL = 2.2, OFF = 3; // TOL: m from the line that still count, OFF: from here it is a slip
const SND = '/assets/audio/kenney-interface-sounds/', SCALE = [0, 2, 4, 7, 9]; // pentatonic: every order of notes sounds good
const FIGURES = ['FISH', 'STAR', 'HEART', 'SPIRAL', 'WAVE'] as const;
const _m = new THREE.Matrix4(), _q = new THREE.Quaternion(), _e = new THREE.Euler(), _v = new THREE.Vector3(), _s = new THREE.Vector3();

function tint(g: THREE.BufferGeometry, hex: number, k = 1): THREE.BufferGeometry {
  const n = g.index ? g.toNonIndexed() : g;
  n.deleteAttribute('uv');
  const c = new THREE.Color(hex).multiplyScalar(k), cnt = n.attributes.position.count, a = new Float32Array(cnt * 3);
  for (let i = 0; i < cnt; i++) c.toArray(a, i * 3);
  n.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return n;
}
type Pt = { x: number; z: number };
function figurePoints(name: string): Pt[] {
  const pts: Pt[] = [], add = (x: number, z: number) => pts.push({ x: CX + x, z: CZ + z });
  if (name === 'FISH') {
    for (let i = 0; i <= 40; i++) { const a = -Math.PI + 0.32 + (i / 40) * (Math.PI * 2 - 0.64); add(3 + Math.cos(a) * 21, Math.sin(a) * 10); }
    add(-26, -9); add(-23, 0); add(-26, 9); // the two ends of the body cross and make the tail
  } else if (name === 'STAR') {
    const v: [number, number][] = [];
    for (let i = 0; i < 10; i++) { const r = i % 2 ? 11 : 24, a = -Math.PI / 2 + (i * Math.PI) / 5; v.push([Math.cos(a) * r, Math.sin(a) * r]); }
    for (let i = 0; i < 10; i++) { const [ax, az] = v[i], [bx, bz] = v[(i + 1) % 10]; for (let k = 0; k < 6; k++) add(ax + (bx - ax) * (k / 6), az + (bz - az) * (k / 6)); }
  } else if (name === 'HEART') {
    for (let i = 0; i < 60; i++) { const t = (i / 60) * Math.PI * 2; add(22 * Math.pow(Math.sin(t), 3), -1.35 * (13 * Math.cos(t) - 5 * Math.cos(2 * t) - 2 * Math.cos(3 * t) - Math.cos(4 * t)) - 2); }
  } else if (name === 'SPIRAL') {
    for (let i = 0; i < 60; i++) { const t = i / 59, r = 3 + 20 * t, a = Math.PI - (1 - t) * Math.PI * 5; add(Math.cos(a) * r, Math.sin(a) * r); } // open line, outer end to the entrance
  } else {
    for (let i = 0; i < 30; i++) { const x = -24 + (48 * i) / 29; add(x, 9 * Math.sin((x / 48) * Math.PI * 4)); }
    for (let i = 29; i >= 0; i--) { const x = -24 + (48 * i) / 29; add(x, -9 - 5 * Math.sin((x / 48) * Math.PI * 4)); }
  }
  return pts;
}

export class SandScribe implements System {
  static anchor = { x: CX, z: CZ, r: 110 };
  static spot: [number, number, number, number, number, number] = [503.5, 2, -481, CX, 2, CZ];
  private group = new THREE.Group();
  private belt: BeltGround | null = null;
  private stones!: THREE.InstancedMesh;
  private track!: THREE.InstancedMesh;
  private rake = new THREE.Group();
  private lamps!: InstBatch;
  private myMats: THREE.Material[] = [];
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private running = false;
  private raking = false;
  private rakeT = 0;
  private figIdx = 0;
  private poly: Pt[] = [];
  private samples: Pt[] = [];                       // the figure, one point a metre
  private covered = new Uint8Array(400);
  private coveredN = 0;
  private stonePts: Pt[] = [];
  private lit = new Uint8Array(STONES);
  private litN = 0;
  private offN = 0;                                 // quads laid beside the figure
  private penDown = false;
  private awayT = 0;
  private scratchT = 0;
  private white = new THREE.Color(0xf5f2e8);
  private gold = new THREE.Color(0xffb52e);
  private inkOn = new THREE.Color(0x5a4024);
  private inkOff = new THREE.Color(0xb39a6c);
  private timeLeft = DURATION;
  private head = 0;
  private laid = 0;
  private lastX = NaN;
  private lastZ = NaN;
  private score = 0;
  private lastScoreShown = -1;
  private lastSecShown = -1;
  private best = 0;
  private hadDrawing = false;
  private disposed = false;

  constructor(private game: Game) {
    (game as any).sandScribe = this;
    this.group.name = 'sand-scribe';
    game.gfx.scene.add(this.group);
    this.loadBest();
    this.buildSand();
    this.buildStones();
    this.buildTrack();
    this.buildRake();
    this.buildLamps();
    this.rake.visible = false;
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    for (const n of ['pluck_001', 'scratch_003', 'confirmation_002', 'bong_001', 'error_001']) this.sound(n, 0); // loads them, silent
    this.belt = new BeltGround(game.gfx.scene, { name: 'SAND SCRIBE', x0: 508, x1: 576, z0: -525, z1: -457, hole: [512, 572, -521, -461], gate: ['w', -487], path: [[505.6, -487]], floor: 'gravel', edge: 'rope', trees: [[580, -523], [580, -459], [580, -491], [533, -453]], tree: 'pine', people: [[509, -489, 1.6], [509, -485, 3.1], [515, -487, 1.7], [509, -494, 0.7]] });
  }

  /** One sheet: 121 columns x 31 rows, light and dark by turns = raked lines 1 m apart in soft waves. */
  private buildSand() {
    const NX = 120, NZ = 30, geo = new THREE.PlaneGeometry(X1 - X0, Z1 - Z0, NX, NZ).rotateX(-Math.PI / 2).translate(CX, 0.05, CZ);
    const p = geo.attributes.position, col = new Float32Array(p.count * 3), c = new THREE.Color();
    for (let i = 0; i < p.count; i++) {
      const ix = i % (NX + 1), iz = Math.floor(i / (NX + 1)), edge = ix === 0 || ix === NX || iz === 0 || iz === NZ;
      if (!edge) p.setX(i, p.getX(i) + Math.sin(iz * 0.62) * 0.45);
      c.setHex(0xe8d4a4).multiplyScalar((ix % 2 ? 0.9 : 1.02) + ((ix * 7 + iz * 13) % 5) * 0.006).toArray(col, i * 3);
    }
    geo.setAttribute('color', new THREE.BufferAttribute(col, 3)); geo.deleteAttribute('uv');
    const mesh = new THREE.Mesh(geo, this.ground(true, -5));
    mesh.name = 'sand-scribe-floor'; mesh.receiveShadow = true; mesh.castShadow = false; mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
  }

  /** flat things on flat ground: pulled forward in depth, or they flicker when seen from a plane */
  private ground(vertexColors: boolean, k: number) {
    const m = mats.unique({ color: 0xffffff, roughness: 1, vertexColors });
    m.polygonOffset = true; m.polygonOffsetFactor = k; m.polygonOffsetUnits = k;
    this.myMats.push(m); return m;
  }
  private sound(n: string, volume: number, rate = 1, at?: THREE.Vector3) { (this.game as any).audio?.play(`${SND}${n}.ogg`, { volume, rate, position: at }); }

  private buildStones() {
    this.stones = new THREE.InstancedMesh(new THREE.SphereGeometry(0.38, 12, 8).scale(1, 0.7, 1), mats.std({ color: 0xffffff, roughness: 0.5 }), STONES);
    for (let i = 0; i < STONES; i++) this.stones.setColorAt(i, this.white);
    this.stones.frustumCulled = false;
    this.stones.name = 'sand-scribe-stones'; this.stones.visible = false; this.stones.castShadow = false;
    this.group.add(this.stones);
  }

  private buildTrack() {
    this.track = new THREE.InstancedMesh(new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2), this.ground(false, -9), TRACK_MAX);
    for (let i = 0; i < TRACK_MAX; i++) this.track.setColorAt(i, this.inkOn);
    this.track.frustumCulled = false; this.track.receiveShadow = true;
    this.track.name = 'sand-scribe-track'; this.track.count = 0; this.track.renderOrder = 2;
    this.group.add(this.track);
  }

  private buildRake() {
    const parts: THREE.BufferGeometry[] = [];
    // a rake as wide as the field: round beam across the way it moves, teeth, two long handles
    parts.push(tint(new THREE.CylinderGeometry(0.13, 0.13, 60, 10).rotateX(Math.PI / 2).translate(0, 0.42, 0), 0x8a6a3a));
    for (let i = 0; i < 60; i++) parts.push(tint(new THREE.CylinderGeometry(0.05, 0.02, 0.42, 6).translate(0, 0.21, -29.5 + i), 0x6b4a33));
    for (const z of [-15, 15]) parts.push(tint(new THREE.CylinderGeometry(0.07, 0.07, 5, 8).rotateZ(-1.15).translate(2.2, 1.45, z), 0x9a7a44));
    const geo = mergeGeometries(parts, false);
    parts.forEach((p) => p.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.8 }));
    mesh.castShadow = false; this.rake.add(mesh); this.group.add(this.rake);
  }

  private buildLamps() {
    const pts: [number, number][] = [];
    for (let i = 0; i < 3; i++) { pts.push([X0 - 1.5, Z0 + 10 + i * 20]); pts.push([X1 + 1.5, Z0 + 10 + i * 20]); }
    for (let i = 0; i < 3; i++) { pts.push([X0 + 10 + i * 20, Z0 - 1.5]); pts.push([X0 + 10 + i * 20, Z1 + 1.5]); }
    this.lamps = inst.batch('orb', 12, { owner: this.group, base: new THREE.Matrix4().makeScale(0.22, 0.22, 0.22), color: 0xffc27a });
    pts.forEach(([x, z], i) => { _m.makeTranslation(x, 0.3, z); this.lamps.setMatrixAt(i, _m); });
    this.lamps.visible = false;
  }

  start() {
    if (this.running || this.raking || this.disposed) return;
    if (this.hadDrawing) { this.raking = true; this.rakeT = 0; this.rake.visible = true; return; }
    this.beginRun();
  }

  private beginRun() {
    this.running = true; this.timeLeft = DURATION; this.head = 0; this.laid = 0; this.track.count = 0;
    this.score = 0; this.penDown = false; this.awayT = 0; this.offN = 0; this.coveredN = 0; this.covered.fill(0); this.lit.fill(0); this.litN = 0; this.lastScoreShown = -1; this.lastSecShown = -1;
    this.poly = figurePoints(FIGURES[this.figIdx % FIGURES.length]);
    this.placeStones(); this.stones.visible = true;
    this.lastX = NaN; this.lastZ = NaN;
    this.game.bus.emit('mission', { kind: 'start', id: 'sand-scribe', text: `Draw the ${FIGURES[this.figIdx % FIGURES.length]}` });
    this.figIdx++;
  }

  /** samples every metre and 40 stones at equal distances along the figure */
  private placeStones() {
    const poly = this.poly, n = FIGURES[this.figIdx % FIGURES.length] === 'SPIRAL' ? poly.length - 1 : poly.length; // the spiral stays open
    const acc = [0];
    for (let i = 0; i < n; i++) { const a = poly[i], b = poly[(i + 1) % poly.length]; acc.push(acc[i] + Math.hypot(b.x - a.x, b.z - a.z)); }
    const total = acc[n], at = (d: number): Pt => {
      let i = 0; while (i < n - 1 && acc[i + 1] < d) i++;
      const a = poly[i], b = poly[(i + 1) % poly.length], f = (d - acc[i]) / Math.max(1e-6, acc[i + 1] - acc[i]);
      return { x: a.x + (b.x - a.x) * f, z: a.z + (b.z - a.z) * f };
    };
    const m = Math.min(this.covered.length, Math.round(total));
    this.samples = Array.from({ length: m }, (_, i) => at((i / m) * total));
    this.stonePts = Array.from({ length: STONES }, (_, i) => at((i / STONES) * total));
    this.stonePts.forEach((p, i) => { _m.makeTranslation(p.x, 0.2, p.z); this.stones.setMatrixAt(i, _m); this.stones.setColorAt(i, this.white); });
    this.stones.instanceMatrix.needsUpdate = true; this.stones.instanceColor!.needsUpdate = true;
  }

  /** one piece of line from the last point to here */
  private lay(x: number, z: number, dx: number, dz: number, foot: boolean) {
    let near = 1e9;
    for (let i = 0; i < this.samples.length; i++) {
      const p = this.samples[i], d = (p.x - x) ** 2 + (p.z - z) ** 2;
      if (d < near) near = d;
      if (d < TOL * TOL && !this.covered[i]) { this.covered[i] = 1; this.coveredN++; }
    }
    if (!this.penDown) { if (near > TOL * TOL) return; this.penDown = true; } // the way to the first stone leaves no line
    const on = near < OFF * OFF, len = Math.hypot(dx, dz);
    if (!on) this.offN += len / STEP;
    _q.setFromEuler(_e.set(0, Math.atan2(-dz, dx), 0));
    _m.compose(_v.set(x - dx / 2, 0.07, z - dz / 2), _q, _s.set(len + 0.25, 1, foot ? 0.9 : 1.6));
    this.track.setMatrixAt(this.head, _m); this.track.setColorAt(this.head, on ? this.inkOn : this.inkOff);
    this.track.instanceMatrix.needsUpdate = true; this.track.instanceColor!.needsUpdate = true;
    this.head = (this.head + 1) % TRACK_MAX; this.laid++; this.track.count = Math.min(TRACK_MAX, this.laid);
    this.hadDrawing = true;
    for (let i = 0; i < STONES; i++) {
      if (this.lit[i] || (this.stonePts[i].x - x) ** 2 + (this.stonePts[i].z - z) ** 2 > TOL * TOL) continue;
      this.lit[i] = 1; this.stones.setColorAt(i, this.gold); this.stones.instanceColor!.needsUpdate = true;
      const n = this.litN++; this.sound('pluck_001', 0.4, 0.75 * 2 ** ((SCALE[n % 5] + 12 * Math.floor(n / 14)) / 12));
    }
    this.score = Math.max(0, Math.min(100, Math.round((this.coveredN / this.samples.length - (0.5 * this.offN * STEP) / this.samples.length) * 100)));
  }

  finish() { if (this.running) this.endRun(true); }
  stop() { if (this.running) this.endRun(false); }

  private endRun(paid: boolean) {
    this.running = false; this.stones.visible = false; this.setHud('');
    const name = FIGURES[(this.figIdx - 1 + FIGURES.length) % FIGURES.length];
    const pay = !paid ? 0 : this.score >= 92 ? PAY.gig : this.score >= 80 ? PAY.job : this.score >= 60 ? PAY.petty : 0;
    this.game.bus.emit('mission', { kind: pay ? 'pass' : 'fail', id: 'sand-scribe' });
    if (!paid) { this.game.hud.toast('RAKED OFF', `${name} - ${this.score}%`); return; }
    const record = this.score > this.best && this.best > 0;
    if (this.score > this.best) { this.best = this.score; this.saveBest(); }
    if (pay) { this.game.bus.emit('cash', { amount: pay, reason: 'sand scribe' }); this.game.hud.toast('SAND SCRIBE', `${name} ${this.score}% - +${pay} dollars${record ? ' - your best' : ''}`); this.sound('confirmation_002', 0.5); this.game.shake += 0.03; }
    else this.game.hud.toast('NOT ENOUGH', `${name} ${this.score}% - need 60% - follow the white stones`);
    this.sound(pay ? 'bong_001' : 'error_001', 0.4);
  }

  update(dt: number) {
    this.belt?.tick(this.game);
    if (this.raking) {
      this.rakeT += dt;
      const rx = X0 - 2 + (64 * this.rakeT) / 2, a = this.track.instanceMatrix.array as Float32Array;
      this.rake.position.set(rx, 0, CZ);
      for (let i = 0; i < this.track.count; i++) if (a[i * 16 + 12] < rx) a[i * 16 + 13] = -5; // under the sand behind the rake
      this.track.instanceMatrix.needsUpdate = true;
      if ((this.scratchT -= dt) <= 0) { this.scratchT = 0.3; this.sound('scratch_003', 0.35, 0.6, this.rake.position); }
      if (this.rakeT >= 2) { this.raking = false; this.rake.visible = false; this.track.count = 0; this.laid = 0; this.head = 0; this.beginRun(); }
    }
    const cam = this.game.gfx.camera.position;
    const far = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 > 300 * 300;
    this.group.visible = !far;
    if (far) { if (this.running) this.stop(); return; }
    const h = this.game.gfx.timeOfDay, night = h >= 18.5 || h < 6.5;
    if (this.lamps.visible !== night) this.lamps.visible = night;
    const p = this.game.player, pos = p.vehicle ? p.vehicle.position : p.position;
    if (!this.running) {
      if (!this.game.dead && (pos.x - START_X) ** 2 + (pos.z - START_Z) ** 2 < 25) {
        (this.game as any).interact?.offer({ id: 'sand-scribe-start', x: START_X, y: 1, z: START_Z, r: 5, priority: 3, vehicleOk: true, label: `Draw a figure - best ${this.best}%`, act: () => this.start() });
        this.setHud(`SAND SCRIBE - draw the ${FIGURES[this.figIdx % FIGURES.length]} - best ${this.best}%`);
      } else this.setHud('');
      return;
    }
    (this.game as any).interact?.offer({ id: 'sand-scribe-finish', x: pos.x, y: 1, z: pos.z, r: 40, priority: 5, vehicleOk: true, label: 'FINISH', act: () => this.finish() });
    const inside = pos.x >= X0 - 1 && pos.x <= X1 + 1 && pos.z >= Z0 - 1 && pos.z <= Z1 + 1;
    this.awayT = inside ? 0 : this.awayT + dt;
    if (this.game.dead || this.awayT > 12) { this.stop(); return; }
    if (this.penDown) this.timeLeft -= dt; // the clock waits for the first stone
    else if ((this.timeLeft -= dt * 0.25) < 0) { this.stop(); return; }
    if (this.timeLeft <= 0) { this.endRun(true); return; }
    this.scratchT -= dt;
    if (Number.isNaN(this.lastX)) { this.lastX = pos.x; this.lastZ = pos.z; }
    const dx = pos.x - this.lastX, dz = pos.z - this.lastZ, d = Math.hypot(dx, dz);
    if (d > 8) { this.lastX = pos.x; this.lastZ = pos.z; } // set down somewhere else
    else if (d >= STEP) {
      if (inside) this.lay(pos.x, pos.z, dx, dz, !p.vehicle);
      this.lastX = pos.x; this.lastZ = pos.z;
      if (this.penDown && inside && this.scratchT <= 0) {
        this.scratchT = 0.28; this.sound('scratch_003', 0.12, 0.7);
        if (p.vehicle) (this.game as any).fx?.emit('dust', _v.set(pos.x, 0.2, pos.z), { intensity: 0.5 });
      }
    }
    if (this.coveredN >= this.samples.length * 0.98) { this.endRun(true); return; } // the figure is closed
    const sec = Math.ceil(this.timeLeft);
    if (this.score !== this.lastScoreShown || sec !== this.lastSecShown || !this.penDown) {
      this.lastScoreShown = this.score; this.lastSecShown = sec;
      this.setHud(this.penDown ? `${FIGURES[(this.figIdx - 1 + FIGURES.length) % FIGURES.length]} ${this.score}% - ${sec}s` : `${FIGURES[(this.figIdx - 1 + FIGURES.length) % FIGURES.length]} - go to the white stones`);
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }
  busy() { return this.running || this.raking; }
  debug() { return { active: this.running || this.raking, visible: this.group.visible, score: this.score, figure: this.running ? FIGURES[(this.figIdx - 1 + FIGURES.length) % FIGURES.length] : FIGURES[this.figIdx % FIGURES.length], timeLeft: Math.max(0, Math.ceil(this.timeLeft)), best: this.best }; }
  private loadBest() { try { this.best = Number(JSON.parse(localStorage.getItem('havocbay-sand-scribe') ?? '{}').best) || 0; } catch { /* first run */ } }
  private saveBest() { try { localStorage.setItem('havocbay-sand-scribe', JSON.stringify({ best: this.best })); } catch { /* private mode */ } }
  dispose() {
    this.disposed = true; this.running = false; this.raking = false;
    this.belt?.dispose(); this.belt = null;
    this.hud?.remove(); this.hud = null;
    this.lamps?.dispose();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.stones.dispose(); this.track.dispose(); for (const m of this.myMats) m.dispose();
    delete (this.game as any).sandScribe;
  }
}

/**
 * S3192 - MarbleHill. A wooden ball track at (552, -552), 6 m high: a big glass ball rolls down S-curves from a
 * tent-roofed tower through six switches. Each switch has two lanes for 5 m: over one hangs a brass bell, on the other
 * lies a dark tube, and which is which shows only 1.5 s before the ball arrives. One button (key or tap) turns the red
 * arrow of the next switch. Bells pay, all six in a round pay double, the third tube ends the run. A ropeway carries the
 * ball back up. While nobody plays the ball runs alone.
 * Show spot: [513, 2, -550, 552, 2, -553]
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import RAPIER from '@dimforge/rapier3d-compat';
import type { Game, System } from '../core/Game';
import { BeltGround } from '../world/BeltGround';
import { carouselRoof } from '../world/CarouselModel';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { PAY } from './Bank';

const CX = 552, CZ = -552, START_X = 527, START_Z = -553;
const N = 200, SW = 6, SPLIT = 5, LAT = 1.3, BALL_R = 0.5, LIFT_S = 3, ROUNDS = 8, BELL = PAY.petty / 4;
const TOWER = { x: 532, z: -552 }, MAST = { x: 573.5, z: -552, h: 8.6 }, TOP_Y = 8.2;
const CTRL = [[532, 6, -552], [538, 5.6, -559], [544, 5.2, -545], [550, 4.6, -559], [556, 4.0, -545], [562, 2.6, -558], [568, 1.8, -546], [572, 1.2, -552]];
const UI = '/assets/audio/kenney-interface-sounds/', HIT = '/assets/audio/kenney-impact-sounds/', SCALE = [0, 2, 4, 7, 9, 12];
const WALNUT = 0x6b4226, CREAM = 0xefe4cc, BRASS = 0xd8a83a, IRON = 0x4a4e52;
const _m = new THREE.Matrix4(), _q = new THREE.Quaternion(), _p = new THREE.Vector3(), _s = new THREE.Vector3(), _at = new THREE.Vector3();
const UP = new THREE.Vector3(0, 1, 0);

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.index ? g.toNonIndexed() : g; if (n !== g) g.dispose();
  n.deleteAttribute('uv');
  const c = new THREE.Color(hex), cnt = n.attributes.position.count, a = new Float32Array(cnt * 3);
  for (let i = 0; i < cnt; i++) c.toArray(a, i * 3);
  n.setAttribute('color', new THREE.BufferAttribute(a, 3)); return n;
}
/** a beam from a to b: pitch first, then yaw */
function beam(a: THREE.Vector3, b: THREE.Vector3, w: number, h: number, hex: number): THREE.BufferGeometry {
  const dx = b.x - a.x, dy = b.y - a.y, dz = b.z - a.z, flat = Math.hypot(dx, dz);
  return tint(new THREE.BoxGeometry(w, h, Math.hypot(flat, dy) + 0.05).rotateX(-Math.atan2(dy, flat)).rotateY(Math.atan2(dx, dz)).translate((a.x + b.x) / 2, (a.y + b.y) / 2, (a.z + b.z) / 2), hex);
}
const cyl = (r: number, h: number, x: number, y: number, z: number, hex: number, n = 10) => tint(new THREE.CylinderGeometry(r, r * 1.15, h, n).translate(x, y, z), hex);

export class MarbleHill implements System {
  static anchor = { x: CX, z: CZ, r: 90 };
  static spot: [number, number, number, number, number, number] = [545, 6.5, -531, 551, 3.2, -552]; // from the south side, a little above: tower left, track right
  private group = new THREE.Group();
  private belt: BeltGround | null = null;
  // the curve, N stored points: place, sideways unit vector (to the right of the way), length so far
  private x = new Float32Array(N); private y = new Float32Array(N); private z = new Float32Array(N);
  private rx = new Float32Array(N); private rz = new Float32Array(N); private cum = new Float32Array(N);
  private total = 1; private seg = 0;
  private sw: number[] = [];                        // where the switches begin, m
  private ball!: THREE.Mesh; private ballMat!: THREE.MeshStandardMaterial;
  private bucket!: THREE.Mesh;
  private arrows!: THREE.InstancedMesh; private bells!: THREE.InstancedMesh; private tubes!: THREE.InstancedMesh;
  private glow!: InstBatch;
  private col: RAPIER.Collider | null = null;
  private hud: HTMLDivElement | null = null; private lastHud = '';
  private running = false; private disposed = false;
  private dist = 0; private speed = 5; private round = 1; private pot = 0; private bellsHit = 0; private tubesHit = 0; private allBells = 0;
  private next = 0;                                 // the switch that comes next
  private shown = -1;                               // last switch whose bell is out
  private inLane = false; private paidLane = false; // the ball is between the two ends of switch `next`
  private lever = new Int8Array(SW).fill(1);        // +1 right lane, -1 left lane
  private bellSide = new Int8Array(SW).fill(1);
  private pop = new Float32Array(SW);               // 0 hidden .. 1 out
  private turn = new Float32Array(SW).fill(1);      // the arrow on its way to lever
  private ring = new Float32Array(SW);              // a struck bell swings
  private liftT = -1;

  constructor(private game: Game) {
    (game as any).marbleHill = this;
    this.group.name = 'marble-hill';
    this.buildCurve(); this.buildTrack(); this.buildSwitches(); this.buildBall();
    game.gfx.scene.add(this.group);
    try { this.col = game.world.createCollider(RAPIER.ColliderDesc.cylinder(3, 1.9).setTranslation(TOWER.x, 3, TOWER.z)); } catch { /* no collider */ }
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    for (const u of [UI + 'click_001', UI + 'pluck_001', UI + 'confirmation_002', HIT + 'impactBell_heavy_000', HIT + 'impactWood_heavy_000']) this.sound(u, 0); // loads them, silent
    this.belt = new BeltGround(game.gfx.scene, { name: 'MARBLE HILL', x0: 524, x1: 580, z0: -569, z1: -538, gate: ['w', -553.5], path: [[506, -553.5], [506, -505.6]], floor: 'gravel', edge: 'fence', trees: [[520, -567], [584, -567], [520, -540], [584, -540]], tree: 'round', people: [[526, -555, 1.5], [526, -552, 3.1], [525, -561, 1.3], [525, -546, 3.1]] });
    this.fresh();
  }

  // ---- the track ----
  private buildCurve() {
    const pts = new THREE.CatmullRomCurve3(CTRL.map((p) => new THREE.Vector3(p[0], p[1], p[2]))).getSpacedPoints(N - 1);
    for (let i = 0; i < N; i++) {
      const p = pts[i], a = pts[Math.max(0, i - 1)], b = pts[Math.min(N - 1, i + 1)], l = Math.hypot(b.x - a.x, b.z - a.z) || 1;
      this.x[i] = p.x; this.y[i] = p.y; this.z[i] = p.z; this.rx[i] = -(b.z - a.z) / l; this.rz[i] = (b.x - a.x) / l;
      this.cum[i] = i ? this.cum[i - 1] + p.distanceTo(pts[i - 1]) : 0;
    }
    this.total = this.cum[N - 1];
    this.sw = [13.5, 29.5, 45, 60.5, 74, 86.2]; // on the straight pieces: a lane in a bend would fold up on its inner side
  }

  /** the point d metres down the track, `side` metres to the right of the middle; returns the heading */
  private at(d: number, side: number, out: THREE.Vector3): number {
    d = Math.min(this.total - 0.01, Math.max(0, d));
    while (this.seg < N - 2 && this.cum[this.seg + 1] < d) this.seg++;
    while (this.seg > 0 && this.cum[this.seg] > d) this.seg--;
    const i = this.seg, f = (d - this.cum[i]) / (this.cum[i + 1] - this.cum[i]), k = 1 - f;
    const rx = this.rx[i] * k + this.rx[i + 1] * f, rz = this.rz[i] * k + this.rz[i + 1] * f;
    out.set(this.x[i] * k + this.x[i + 1] * f + rx * side, this.y[i] * k + this.y[i + 1] * f, this.z[i] * k + this.z[i + 1] * f + rz * side);
    return Math.atan2(rz, -rx);
  }
  private bulge(k: number) { return LAT * Math.sin(Math.PI * Math.min(1, Math.max(0, k))); }

  private buildTrack() {
    const g: THREE.BufferGeometry[] = [], a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3();
    const split = (d: number) => this.sw.some((s) => d > s + 0.1 && d < s + SPLIT - 0.1);
    const pair = (d0: number, d1: number, s0: number, s1: number) => { // the two rails of one piece
      for (const [o, hex] of [[-0.36, WALNUT], [0.36, CREAM]]) { this.at(d0, s0 + o, a); this.at(d1, s1 + o, b); g.push(beam(a, b, 0.14, 0.14, hex)); }
    };
    const step = this.total / 160;
    for (let i = 0; i < 160; i++) { const d = i * step; if (!split(d + step / 2)) pair(d, d + step, 0, 0); }
    for (const s of this.sw) for (const side of [-1, 1]) for (let k = 0; k < 8; k++) pair(s + (k / 8) * SPLIT, s + ((k + 1) / 8) * SPLIT, side * this.bulge(k / 8), side * this.bulge((k + 1) / 8));
    for (let d = 1; d < this.total; d += 2.6) { // slim posts with a sleeper
      const yaw = this.at(d, 0, c), s = this.sw.find((q) => d > q && d < q + SPLIT), w = s === undefined ? 1.1 : 1.1 + 2 * this.bulge((d - s) / SPLIT);
      g.push(cyl(0.065, c.y - 0.15, c.x, (c.y - 0.15) / 2, c.z, IRON, 7), tint(new THREE.BoxGeometry(w, 0.09, 0.2).rotateY(yaw).translate(c.x, c.y - 0.12, c.z), WALNUT));
    }
    // tower with an open room for the ball under a tent roof
    g.push(tint(new THREE.CylinderGeometry(1.6, 1.9, 5.7, 20).translate(TOWER.x, 2.85, TOWER.z), 0x8a6a40), tint(new THREE.CylinderGeometry(2.1, 2.0, 0.22, 24).translate(TOWER.x, 5.75, TOWER.z), CREAM));
    for (let i = 0; i < 6; i++) { const w = (i / 6) * Math.PI * 2 + 0.5; g.push(cyl(0.07, 2.9, TOWER.x + Math.cos(w) * 1.85, 7.3, TOWER.z + Math.sin(w) * 1.85, CREAM, 8)); }
    for (let i = 0; i < 4; i++) g.push(tint(new THREE.TorusGeometry(1.86 - i * 0.055, 0.05, 6, 28).rotateX(Math.PI / 2).translate(TOWER.x, 0.8 + i * 1.3, TOWER.z), BRASS));
    for (const r of carouselRoof(2.7, 1.8)) { const q = r.index ? r.toNonIndexed() : r; if (q.getAttribute('uv')) q.deleteAttribute('uv'); g.push(q.translate(TOWER.x, 8.7, TOWER.z)); }
    // ropeway: mast at the end, rope back to the tower
    g.push(cyl(0.12, MAST.h, MAST.x, MAST.h / 2, MAST.z, IRON, 10), tint(new THREE.TorusGeometry(0.4, 0.07, 8, 22).translate(MAST.x, MAST.h, MAST.z), BRASS));
    g.push(beam(a.set(MAST.x, MAST.h + 0.4, MAST.z), b.set(TOWER.x + 1.9, TOP_Y + 0.5, TOWER.z), 0.04, 0.04, 0x2c3134));
    const geo = mergeGeometries(g, false); g.forEach((q) => q.dispose()); if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.75 }));
    mesh.name = 'marble-track'; mesh.receiveShadow = true; mesh.matrixAutoUpdate = false; mesh.updateMatrix(); this.group.add(mesh);
  }

  private many(name: string, parts: THREE.BufferGeometry[], metal: number) {
    const geo = mergeGeometries(parts, false)!; parts.forEach((q) => q.dispose());
    const m = new THREE.InstancedMesh(geo, mats.std({ vertexColors: true, roughness: 0.45, metalness: metal }), SW);
    m.name = name; m.castShadow = false; m.frustumCulled = false; this.group.add(m); return m;
  }
  private buildSwitches() {
    this.arrows = this.many('marble-arrows', [tint(new THREE.CylinderGeometry(0.09, 0.09, 0.7, 10).rotateX(Math.PI / 2).translate(0, 0, 0.35), 0xe03a2a), tint(new THREE.ConeGeometry(0.28, 0.5, 14).rotateX(Math.PI / 2).translate(0, 0, 0.9), 0xe03a2a), tint(new THREE.SphereGeometry(0.17, 12, 8), CREAM)], 0.1);
    const bell = new THREE.LatheGeometry([[0.36, 0], [0.24, 0.16], [0.2, 0.36], [0.02, 0.46]].map(([r, h]) => new THREE.Vector2(r, h)), 18);
    this.bells = this.many('marble-bells', [tint(bell.translate(0, 1.42, 0), BRASS), tint(new THREE.TorusGeometry(0.8, 0.055, 8, 22, Math.PI).translate(0, 1.15, 0), 0xb3402e), cyl(0.05, 1.2, -0.8, 0.55, 0, 0xb3402e, 8), cyl(0.05, 1.2, 0.8, 0.55, 0, 0xb3402e, 8)], 0.35);
    const tube = new THREE.CylinderGeometry(0.72, 0.72, 2.4, 18, 1, true).rotateX(Math.PI / 2).translate(0, BALL_R, 0);
    const ends = [-1.2, 1.2].map((q) => tint(new THREE.TorusGeometry(0.72, 0.07, 8, 22).translate(0, BALL_R, q), 0x5a6068));
    this.tubes = this.many('marble-tubes', [tint(tube, 0x22262a), ...ends], 0.4);
    this.glow = inst.batch('orb', SW, { owner: this.group, base: new THREE.Matrix4().makeScale(0.1, 0.1, 0.1), color: 0xffc27a });
  }
  private buildBall() {
    this.ballMat = mats.unique({ color: 0x9fd8ff, roughness: 0.1, metalness: 0.1, emissive: 0x2f6f8f, emissiveIntensity: 0.5, transparent: true, opacity: 0.88 });
    this.ball = new THREE.Mesh(new THREE.SphereGeometry(BALL_R, 24, 16), this.ballMat);
    this.ball.name = 'marble-ball'; this.ball.castShadow = false; this.group.add(this.ball);
    const seed = new THREE.Mesh(new THREE.TorusKnotGeometry(0.2, 0.06, 40, 6), mats.std({ color: 0xff7a5c, roughness: 0.4 })); seed.castShadow = false; this.ball.add(seed); // the coloured twist inside shows that it rolls
    const cup = new THREE.LatheGeometry([[0.05, -0.55], [0.45, -0.45], [0.62, -0.05], [0.66, 0]].map(([r, h]) => new THREE.Vector2(r, h)), 16), g = [tint(cup, WALNUT)];
    for (const q of [-1, 1]) g.push(tint(new THREE.CylinderGeometry(0.03, 0.03, 1.0, 6).rotateZ(q * 0.62).translate(q * 0.31, 0.42, 0), IRON));
    const geo = mergeGeometries(g, false)!; g.forEach((q) => q.dispose());
    this.bucket = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.7, side: THREE.DoubleSide }));
    this.bucket.name = 'marble-bucket'; this.bucket.castShadow = false; this.bucket.visible = false; this.group.add(this.bucket);
  }

  // ---- the game ----
  /** the ball is back on top: new sides, everything hidden */
  private fresh() {
    this.dist = 0; this.seg = 0; this.next = 0; this.shown = -1; this.inLane = false; this.paidLane = false; this.liftT = -1;
    for (let i = 0; i < SW; i++) { this.bellSide[i] = Math.random() < 0.5 ? 1 : -1; this.lever[i] = Math.random() < 0.5 ? 1 : -1; this.pop[i] = 0; this.ring[i] = 0; this.drawSwitch(i); }
    this.flush();
  }
  start() {
    if (this.running || this.disposed || this.game.dead) return;
    this.running = true; this.round = 1; this.speed = 5; this.pot = 0; this.bellsHit = 0; this.tubesHit = 0; this.allBells = 0;
    this.fresh();
    this.game.bus.emit('mission', { kind: 'start', id: 'marble-hill', text: 'Turn the switches: bells pay, tubes do not' });
    this.sound(UI + 'confirmation_002', 0.4);
  }
  stop() { if (this.running) this.endRun(false); }
  private endRun(paid: boolean) {
    this.running = false; this.speed = 5; this.setHud('');
    const pay = paid ? this.pot : 0;
    this.game.bus.emit('mission', { kind: pay ? 'pass' : 'fail', id: 'marble-hill' });
    if (pay) { this.game.bus.emit('cash', { amount: pay, reason: 'marble hill' }); this.sound(UI + 'confirmation_002', 0.5); }
    this.game.hud.toast('MARBLE HILL', pay ? `${this.allBells} bells - +${pay} dollars` : paid ? 'Not one bell' : 'The ball rolls on without you');
  }
  /** the one button */
  flip() {
    if (!this.running || this.liftT >= 0) return;
    const i = this.inLane ? this.next + 1 : this.next; if (i >= SW) return; // too late for the switch the ball is in: the next one turns
    this.lever[i] = -this.lever[i]; this.sound(UI + 'click_001', 0.45, this.lever[i] > 0 ? 1.25 : 1);
  }
  /** seconds the bell is seen before the ball arrives */
  private get warn() { return Math.max(0.8, 1.6 - 0.1 * this.round); }

  private result() {
    const i = this.next, hit = this.lever[i] === this.bellSide[i];
    this.at(this.sw[i] + SPLIT / 2, 0, _at); this.ring[i] = hit ? 1 : 0;
    if (hit) this.sound(HIT + 'impactBell_heavy_000', this.running ? 0.6 : 0.2, 0.8 * 2 ** (SCALE[this.running ? Math.min(5, this.bellsHit) : i] / 12), _at);
    else this.sound(HIT + 'impactWood_heavy_000', this.running ? 0.7 : 0.2, 0.6, _at);
    if (!this.running) return;
    if (hit) { this.bellsHit++; this.allBells++; this.pot += BELL; return; }
    this.tubesHit++; this.game.shake += 0.03;
    if (this.tubesHit >= 3) this.endRun(true); else this.game.hud.toast('DARK TUBE', this.tubesHit === 2 ? 'One more ends the run' : 'Two more end the run');
  }
  private bottom() {
    this.liftT = 0;
    if (!this.running) return;
    if (this.bellsHit === SW) {
      this.pot += BELL * SW; if (this.tubesHit > 0) this.tubesHit--;
      for (let k = 0; k < 3; k++) this.sound(UI + 'pluck_001', 0.45, [1, 1.26, 1.5][k]);
      this.game.hud.toast('ALL SIX BELLS', `The round counts double - ${this.pot} dollars`);
    }
    this.bellsHit = 0;
    if (this.round >= ROUNDS) { this.endRun(true); return; }
    this.round++; this.speed *= 1.1;
  }

  private roll(d: number) {
    if (this.liftT >= 0) { // ropeway: up at the mast, over to the tower
      this.liftT += d; const t = this.liftT / LIFT_S;
      if (t >= 1) { this.fresh(); this.bucket.visible = false; } else {
        const u = Math.min(1, t / 0.35), v = Math.max(0, (t - 0.35) / 0.65), e = v * v * (3 - 2 * v), yTop = MAST.h - 0.5;
        _p.set(MAST.x - 1 + (TOWER.x - MAST.x + 1) * e, 1.75 + (yTop - 1.75) * u + (TOP_Y - 1 - yTop) * e, MAST.z);
        this.ball.position.copy(_p); this.bucket.position.copy(_p); this.bucket.visible = true; return;
      }
    }
    this.dist += this.speed * d;
    const i = this.next;
    if (i < SW) {
      const s = this.sw[i];
      if (this.shown < i && this.dist > s - this.speed * this.warn) { this.shown = i; if (!this.running) this.lever[i] = Math.random() < 0.7 ? this.bellSide[i] : -this.bellSide[i]; else this.sound(UI + 'pluck_001', 0.3, 1.6); }
      if (!this.inLane && this.dist >= s) { this.inLane = true; this.paidLane = false; }
      if (this.inLane && !this.paidLane && this.dist >= s + SPLIT / 2) { this.paidLane = true; this.result(); }
      if (this.inLane && this.dist >= s + SPLIT) { this.inLane = false; this.next++; }
    }
    if (this.dist >= this.total) { this.dist = this.total; this.bottom(); }
    const lat = this.inLane ? this.lever[this.next] * this.bulge((this.dist - this.sw[this.next]) / SPLIT) : 0, yaw = this.at(this.dist, lat, _p);
    this.ball.position.set(_p.x, _p.y + BALL_R + 0.02, _p.z); this.ball.rotation.set(this.dist / BALL_R, yaw, 0, 'YXZ');
  }

  private drawSwitch(i: number) {
    const s = this.sw[i], k = this.pop[i], z = 1e-3;
    let yaw = this.at(s - 0.9, 0, _p); // the arrow stands beside its fork, over the track
    _m.compose(_p.setY(_p.y + 1.55), _q.setFromAxisAngle(UP, yaw - this.turn[i] * 0.75), _s.setScalar(1)); this.arrows.setMatrixAt(i, _m);
    yaw = this.at(s + SPLIT / 2, this.bellSide[i] * LAT, _p);
    const w = 1 + Math.sin(this.ring[i] * 30) * 0.12 * this.ring[i], b = k * (1 + 0.25 * Math.sin(k * Math.PI));
    _m.compose(_p, _q.setFromAxisAngle(UP, yaw), _s.set(Math.max(z, b * w), Math.max(z, b), Math.max(z, b))); this.bells.setMatrixAt(i, _m);
    this.glow.setMatrixAt(i, _m.makeScale(k > 0.5 ? 1 : z, k > 0.5 ? 1 : z, k > 0.5 ? 1 : z).setPosition(_p.x, _p.y + 1.4, _p.z));
    yaw = this.at(s + SPLIT / 2, -this.bellSide[i] * LAT, _p);
    _m.compose(_p, _q.setFromAxisAngle(UP, yaw), _s.setScalar(Math.max(z, k))); this.tubes.setMatrixAt(i, _m);
  }
  private flush() { this.arrows.instanceMatrix.needsUpdate = true; this.bells.instanceMatrix.needsUpdate = true; this.tubes.instanceMatrix.needsUpdate = true; this.glow.instanceMatrix.needsUpdate = true; }
  private animate(d: number) {
    let any = false;
    for (let i = 0; i < SW; i++) {
      const want = i <= this.shown ? 1 : 0, l = this.lever[i];
      if (this.pop[i] === want && this.turn[i] === l && this.ring[i] === 0) continue;
      this.pop[i] = Math.min(want, this.pop[i] + d * 6); this.ring[i] = Math.max(0, this.ring[i] - d * 1.2);
      this.turn[i] = l > this.turn[i] ? Math.min(l, this.turn[i] + d * 16) : Math.max(l, this.turn[i] - d * 16);
      this.drawSwitch(i); any = true;
    }
    if (any) this.flush();
  }

  update(dt: number) {
    this.belt?.tick(this.game);
    const cam = this.game.gfx.camera.position, near = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < 300 * 300;
    this.group.visible = near;
    if (!near) { this.stop(); this.setHud(''); return; }
    const d = Math.min(dt, 0.05), p = this.game.player, pos = p.vehicle ? p.vehicle.position : p.position;
    this.roll(d); this.animate(d);
    this.ballMat.emissiveIntensity = 0.5 + (this.game.gfx.night ?? 0) * 1.5;
    const ix = (this.game as any).interact;
    if (!this.running) {
      const here = !this.game.dead && (pos.x - START_X) ** 2 + (pos.z - START_Z) ** 2 < 25;
      if (here) ix?.offer({ id: 'marble-hill-start', x: START_X, y: 1, z: START_Z, r: 5, priority: 3, vehicleOk: true, label: 'Play Marble Hill', act: () => this.start() });
      this.setHud(here ? 'MARBLE HILL - turn the arrows, lead the ball to the bells' : '');
      return;
    }
    if (this.game.dead || (pos.x - CX) ** 2 + (pos.z - CZ) ** 2 > 70 * 70) { this.stop(); return; }
    if (this.liftT < 0) ix?.offer({ id: 'marble-hill-flip', x: pos.x, y: 1, z: pos.z, r: 40, priority: 5, vehicleOk: true, label: 'FLIP', act: () => this.flip() });
    const tell = this.liftT < 0 && !this.inLane && this.next < SW && this.shown === this.next ? (this.bellSide[this.next] > 0 ? ' - BELL RIGHT' : ' - BELL LEFT') : '';
    this.setHud(`ROUND ${this.round} - ${this.pot} dollars - tubes ${this.tubesHit}/3${tell}`);
  }

  private sound(path: string, volume: number, rate = 1, position?: THREE.Vector3) { (this.game as any).audio?.play(path + '.ogg', { volume, rate, position }); }
  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }
  busy() { return this.running; }
  debug() { return { active: this.running, visible: this.group.visible, dist: Math.round(this.dist), length: Math.round(this.total), round: this.round, speed: Math.round(this.speed * 10) / 10, pot: this.pot, bells: this.bellsHit, tubes: this.tubesHit, nextSwitch: this.next, lifting: this.liftT >= 0 }; }
  dispose() {
    if (this.disposed) return;
    this.disposed = true; this.running = false;
    this.belt?.dispose(); this.belt = null;
    this.hud?.remove(); this.hud = null;
    if (this.col) { try { this.game.world.removeCollider(this.col, false); } catch { /* already gone */ } this.col = null; }
    this.glow.dispose(); this.arrows.dispose(); this.bells.dispose(); this.tubes.dispose();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.ballMat.dispose();
    delete (this.game as any).marbleHill;
  }
}

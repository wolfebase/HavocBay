// GreatTilt - a wooden labyrinth board that leans toward the player. The steel ball rolls to where you stand: lead it
// from the middle out through the gaps of three round walls to the brass bell on the rim. A hole blocks one way round
// in two of the lanes, so choose the side. Three rounds, the gaps and the bell move.
// Show spot: [-168, 2, -559, -163, 2, -585]
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import RAPIER from '@dimforge/rapier3d-compat';
import type { Game, System } from '../core/Game';
import { mats } from '../render/Mats';
import { BeltGround } from '../world/BeltGround';
import { PAY } from './Bank';

const CX = -164, CZ = -584;
const R = 9, BALL_R = 0.45, MAX_LEAN = (5 * Math.PI) / 180;
const WALL_R = [7, 4.7, 2.4];
const GAP = (40 * Math.PI) / 180;
const HOLES: [number, number][] = [[6.2, 0.7], [3.9, 2.6]]; // radius, angle: on the line the ball takes along the outer wall
const PULL = 26, ROLL = 0.8; // stronger than real gravity: 5 degrees must be enough for a lively ball
const OFFER_X = -171, OFFER_Z = -572;
const NEAR = 200;
const UI = '/assets/audio/kenney-interface-sounds/', HIT = '/assets/audio/kenney-impact-sounds/';

/** one colour for a whole piece, ready to merge */
function paint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const o = g.index ? g.toNonIndexed() : g; if (o !== g) g.dispose();
  o.deleteAttribute('uv');
  const c = new THREE.Color(hex), n = o.attributes.position.count, a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) c.toArray(a, i * 3);
  o.setAttribute('color', new THREE.BufferAttribute(a, 3)); return o;
}

const _axis = new THREE.Vector3();
const angDiff = (a: number, b: number) => Math.atan2(Math.sin(a - b), Math.cos(a - b));

export class GreatTilt implements System {
  static anchor = { x: CX, z: CZ, r: 80 };
  static spot = [-168, 2, -559, -163, 2, -585];

  private group = new THREE.Group();
  private board = new THREE.Group(); // tilts, one matrix
  private walls: THREE.Mesh | null = null;
  private ball: THREE.Mesh;
  private ballMat: THREE.MeshStandardMaterial;
  private belt: BeltGround | null = null;
  private disposed = false;
  private col: RAPIER.Collider | null = null;
  private base = 0;

  private active = false;
  private round = 0;
  private elapsed = 0;
  private gaps = [0, 0, 0];
  private goal = 0;
  private bell: THREE.Group | null = null;
  private swing = 0;
  private bx = 0;
  private bz = 0;
  private vx = 0;
  private vz = 0;
  private leanX = 0; // vector toward the low side, magnitude = angle rad
  private leanZ = 0;
  private acc = 0;
  private knockT = 0;
  private lane = 0;     // walls behind the ball: 0 middle .. 3 rim
  private awayT = 0;
  private best = 0;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip = { x: CX, z: CZ, color: '#ffd23f', size: 9, job: true };

  constructor(private game: Game) {
    (game as any).greatTilt = this;
    this.group.name = 'great-tilt';
    game.gfx.scene.add(this.group);
    try { const y = game.city.heightAt(CX, CZ); if (Number.isFinite(y)) this.base = y; } catch { /* flat */ }
    this.load();
    this.build();
    this.ballMat = mats.unique({ color: 0xd8dde2, roughness: 0.25, metalness: 0.9, emissive: 0xffa040, emissiveIntensity: 0.2 });
    this.ball = new THREE.Mesh(new THREE.SphereGeometry(BALL_R, 20, 14), this.ballMat);
    this.ball.castShadow = false;
    this.group.add(this.ball);
    this.randomizeGaps();
    this.buildWalls();
    this.placeBall(0, 0);
    for (const u of [UI + 'pluck_001.ogg', UI + 'drop_001.ogg', HIT + 'impactBell_heavy_000.ogg', HIT + 'impactWood_medium_000.ogg']) (game as any).audio?.play(u, { volume: 0 }); // loads them, silent
    try {
      this.col = game.world.createCollider(
        RAPIER.ColliderDesc.cylinder(0.7, R).setTranslation(CX, this.base + 0.7, CZ),
      );
    } catch { this.col = null; }
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    this.belt = new BeltGround(game.gfx.scene, { name: 'THE GREAT TILT', x0: -179, x1: -147, z0: -601, z1: -570, gate: ['s', -171], path: [[-171, -505.6]], floor: 'gravel', edge: 'hedge', trees: [[-183, -599], [-183, -572], [-172, -605], [-154, -605]], tree: 'round', people: [[-173, -571, 2.5], [-172, -572, -0.8], [-166, -571, 2.9], [-176, -572, 1.5]] });
  }

  private build() {
    const y = this.base, WOOD = 0x6b4226, PALE = 0x8a5a36, BRASS = 0xc9a227, DARK = 0x0d0a06, STONE = 0x8d8a82;
    const foot = new THREE.Mesh(paint(new THREE.CylinderGeometry(3.2, 3.6, 0.9, 28), STONE), mats.std({ vertexColors: true, roughness: 0.9 }));
    foot.name = 'great-tilt-foot'; foot.position.set(CX, y + 0.45, CZ); foot.receiveShadow = true; this.group.add(foot);
    this.board.position.set(CX, y + 0.9, CZ);
    const p: THREE.BufferGeometry[] = [];
    const flat = (g: THREE.BufferGeometry, h: number, x = 0, z = 0) => g.rotateX(-Math.PI / 2).translate(x, h, z);
    p.push(paint(new THREE.CylinderGeometry(R, R - 0.25, 0.5, 64).translate(0, 0.25, 0), WOOD));
    for (const [a, b] of [[7.1, 8.6], [2.5, 4.6]]) p.push(paint(flat(new THREE.RingGeometry(a, b, 64), 0.506), PALE)); // inlay: every second lane is paler
    p.push(paint(new THREE.TorusGeometry(R, 0.14, 10, 72).rotateX(Math.PI / 2).translate(0, 0.52, 0), BRASS));
    p.push(paint(new THREE.TorusGeometry(0.62, 0.09, 10, 28).rotateX(Math.PI / 2).translate(0, 0.53, 0), BRASS)); // the nest in the middle
    p.push(paint(flat(new THREE.CircleGeometry(0.6, 28), 0.515), 0x4a2c18));
    for (const [r, a] of HOLES) {
      const x = Math.sin(a) * r, z = Math.cos(a) * r;
      p.push(paint(flat(new THREE.CircleGeometry(0.5, 24), 0.515, x, z), DARK));
      p.push(paint(new THREE.TorusGeometry(0.52, 0.035, 8, 24).rotateX(Math.PI / 2).translate(x, 0.52, z), 0xb3402e)); // red lip: stay away
    }
    const geo = mergeGeometries(p, false); p.forEach((g) => g.dispose());
    if (geo) { const m = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.5, metalness: 0.15 })); m.name = 'great-tilt-board'; m.receiveShadow = true; m.castShadow = false; this.board.add(m); }
    // the bell over the rim: an arch with a brass bell, turned to its place each round
    const q: THREE.BufferGeometry[] = [];
    for (const x of [-0.75, 0.75]) q.push(paint(new THREE.CylinderGeometry(0.07, 0.09, 1.7, 10).translate(x, 1.35, R), 0xb3402e));
    q.push(paint(new THREE.TorusGeometry(0.75, 0.07, 8, 20, Math.PI).translate(0, 2.2, R), 0xb3402e));
    q.push(paint(new THREE.LatheGeometry([[0.02, 0.42], [0.16, 0.38], [0.2, 0.15], [0.32, 0]].map(([r, h]) => new THREE.Vector2(r, h)).reverse(), 18).translate(0, 2.3, R), BRASS));
    q.push(paint(new THREE.SphereGeometry(0.08, 10, 8).translate(0, 2.27, R), 0x6a4a1a));
    q.push(paint(flat(new THREE.RingGeometry(0.42, 0.6, 24), 0.52, 0, R - 0.75), 0xffd23f)); // where the ball has to come
    const bg = mergeGeometries(q, false); q.forEach((g) => g.dispose());
    if (bg) { const m = new THREE.Mesh(bg, mats.std({ vertexColors: true, roughness: 0.4, metalness: 0.3 })); m.name = 'great-tilt-bell'; m.castShadow = false; this.bell = new THREE.Group(); this.bell.add(m); this.board.add(this.bell); }
    this.group.add(this.board);
  }

  private randomizeGaps() {
    const far = (a: number, ...hs: number[]) => hs.every((h) => Math.abs(angDiff(a, HOLES[h][1])) > 0.65); // no gap straight at a hole
    const pick = (ok: (a: number) => boolean) => { let a = 0; for (let k = 0; k < 40; k++) { a = Math.random() * Math.PI * 2; if (ok(a)) break; } return a; };
    this.gaps[2] = pick((a) => far(a, 1));
    this.gaps[1] = pick((a) => far(a, 0, 1) && Math.abs(angDiff(a, this.gaps[2])) > 1);
    this.gaps[0] = pick((a) => far(a, 0) && Math.abs(angDiff(a, this.gaps[1])) > 1);
    this.goal = pick((a) => Math.abs(angDiff(a, this.gaps[0])) > 1);
    if (this.bell) this.bell.rotation.y = this.goal;
  }

  private buildWalls() {
    if (this.walls) {
      this.board.remove(this.walls);
      this.walls.geometry.dispose();
      this.walls = null;
    }
    const parts: THREE.BufferGeometry[] = [], T = 0.09, LEN = Math.PI * 2 - GAP;
    for (let i = 0; i < 3; i++) {
      const start = this.gaps[i] + GAP / 2, r = WALL_R[i], hex = [0x9a6b3f, 0xb07a45, 0xc68d4e][i];
      parts.push(paint(new THREE.CylinderGeometry(r + T, r + T, 0.4, 64, 1, true, start, LEN).translate(0, 0.7, 0), hex));
      const inner = new THREE.CylinderGeometry(r - T, r - T, 0.4, 64, 1, true, start, LEN).translate(0, 0.7, 0), ix = inner.index!;
      for (let k = 0; k < ix.count; k += 3) { const a = ix.getX(k); ix.setX(k, ix.getX(k + 1)); ix.setX(k + 1, a); } // the side one sees from the middle
      inner.computeVertexNormals(); parts.push(paint(inner, hex));
      parts.push(paint(new THREE.RingGeometry(r - T, r + T, 64, 1, start - Math.PI / 2, LEN).rotateX(-Math.PI / 2).translate(0, 0.9, 0), 0xe0b066));
      for (const a of [this.gaps[i] - GAP / 2, this.gaps[i] + GAP / 2]) parts.push(paint(new THREE.CylinderGeometry(0.13, 0.13, 0.5, 10).translate(Math.sin(a) * r, 0.75, Math.cos(a) * r), 0xc9a227)); // brass posts mark the gap
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((p) => p.dispose());
    if (!geo) return;
    this.walls = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.6 }));
    this.walls.name = 'great-tilt-walls'; this.walls.castShadow = false;
    this.board.add(this.walls);
  }

  private placeBall(r: number, a: number) {
    this.bx = Math.sin(a) * r; this.bz = Math.cos(a) * r; this.vx = 0; this.vz = 0;
  }

  private load() {
    try { this.best = Number(JSON.parse(localStorage.getItem('havocbay-great-tilt') ?? '{}').best) || 0; } catch { /* first run */ }
  }
  private save() {
    try { localStorage.setItem('havocbay-great-tilt', JSON.stringify({ best: this.best })); } catch { /* private mode */ }
  }

  start() {
    if (this.disposed || this.active || this.game.dead || this.game.player.vehicle) return;
    this.lane = 0;
    this.active = true; this.round = 1; this.elapsed = 0;
    this.randomizeGaps(); this.buildWalls();
    this.placeBall(0, 0);
    this.game.bus.emit('mission', { kind: 'start', id: 'great-tilt', text: 'Great Tilt: lead the ball out to the bell' });
    this.game.hud.toast('THE GREAT TILT', 'The ball rolls to where you stand - lead it out to the bell');
  }

  stop() {
    if (!this.active) return;
    this.active = false; this.setHud('');
    this.game.bus.emit('mission', { kind: 'fail', id: 'great-tilt' });
  }

  busy() { return this.active; }

  private finish() {
    this.active = false;
    const t = Math.round(this.elapsed);
    const amount = this.elapsed < 100 ? PAY.gig : PAY.job;
    this.game.bus.emit('cash', { amount, reason: 'Great Tilt' });
    this.game.bus.emit('mission', { kind: 'pass', id: 'great-tilt' });
    this.game.hud.toast('THE GREAT TILT', `All three rounds in ${t}s - +${amount} dollars`);
    if (!this.best || t < this.best) { this.best = t; this.save(); }
    this.setHud('');
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private knock(v: number) {
    if (v < 0.25 || this.knockT > 0) return;
    this.knockT = 0.2; this.sound(HIT + 'impactWood_medium_000.ogg', Math.min(0.6, 0.15 + v * 0.2));
  }
  private sound(path: string, vol: number, rate = 1) {
    (this.game as any).audio?.play(path, { volume: vol, rate, position: new THREE.Vector3(CX, this.base + 1.5, CZ) });
  }

  private step(d: number) {
    const lean = Math.hypot(this.leanX, this.leanZ);
    if (lean > 1e-5) {
      const s = PULL * Math.sin(lean);
      this.vx += (this.leanX / lean) * s * d;
      this.vz += (this.leanZ / lean) * s * d;
    }
    const fr = Math.exp(-ROLL * d);
    this.vx *= fr; this.vz *= fr;
    const prevR = Math.hypot(this.bx, this.bz);
    this.bx += this.vx * d; this.bz += this.vz * d;
    let r = Math.hypot(this.bx, this.bz);
    // rim
    if (r > R - BALL_R - 0.1) {
      const ux = this.bx / r, uz = this.bz / r;
      this.bx = ux * (R - BALL_R - 0.1); this.bz = uz * (R - BALL_R - 0.1);
      const vr = this.vx * ux + this.vz * uz;
      if (vr > 0) { this.vx -= 1.5 * vr * ux; this.vz -= 1.5 * vr * uz; }
      r = R - BALL_R - 0.1;
    }
    // round walls
    for (let i = 0; i < 3; i++) {
      const wr = WALL_R[i];
      const B = BALL_R + 0.09;
      if (Math.abs(r - wr) >= B) continue;
      const a = Math.atan2(this.bx, this.bz), off = angDiff(a, this.gaps[i]), free = GAP / 2 - (0.75 * BALL_R) / wr;
      if (Math.abs(off) <= free) continue;
      const ux = this.bx / r, uz = this.bz / r;
      if (Math.abs(prevR - wr) >= B * 0.98) { // came from outside or inside: bounce off the wall
        const out = prevR > wr, nr = wr + (out ? B : -B), vr = this.vx * ux + this.vz * uz;
        this.bx = ux * nr; this.bz = uz * nr; r = nr;
        if (out ? vr < 0 : vr > 0) { this.vx -= 1.35 * vr * ux; this.vz -= 1.35 * vr * uz; this.knock(Math.abs(vr)); }
      } else { // already in the gap: bounce off the post beside it
        const e = this.gaps[i] + Math.sign(off) * free, vt = this.vx * uz - this.vz * ux; // along growing angle
        this.bx = Math.sin(e) * r; this.bz = Math.cos(e) * r;
        if (vt * off > 0) { this.vx -= 1.35 * vt * uz; this.vz += 1.35 * vt * ux; this.knock(Math.abs(vt)); }
      }
    }
    const lane = r > WALL_R[0] ? 3 : r > WALL_R[1] ? 2 : r > WALL_R[2] ? 1 : 0;
    if (lane !== this.lane) { if (lane > this.lane && this.active) this.sound(UI + 'pluck_001.ogg', 0.5, 0.8 + lane * 0.25); this.lane = lane; }
    // holes: back to the middle
    for (const [hr, ha] of HOLES) {
      const hx = Math.sin(ha) * hr, hz = Math.cos(ha) * hr;
      if ((this.bx - hx) ** 2 + (this.bz - hz) ** 2 < BALL_R ** 2) {
        this.placeBall(0, 0);
        this.lane = 0;
        if (this.active) this.sound(UI + 'drop_001.ogg', 0.6, 0.7);
        if (this.active) this.game.hud.toast('IN THE HOLE', 'Back to the middle - try the other way round');
        return;
      }
    }
    // the bell
    if (r > R - BALL_R - 0.45 && Math.abs(angDiff(Math.atan2(this.bx, this.bz), this.goal)) < 0.085) {
      this.swing = 1.2;
      this.sound(HIT + 'impactBell_heavy_000.ogg', this.active ? 0.7 : 0.25, 0.9 + this.round * 0.12); this.lane = 0;
      if (this.active) {
        this.game.shake += 0.03;
        if (this.round < 3) {
          this.round++;
          this.randomizeGaps(); this.buildWalls();
          this.placeBall(0, 0);
          this.game.hud.toast('ROUND ' + this.round, 'The gaps and the bell have moved');
        } else this.finish();
      } else this.placeBall(0, 0);
    }
  }

  update(dt: number) {
    this.belt?.tick(this.game);
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const dcx = cam.x - CX, dcz = cam.z - CZ;
    this.group.visible = dcx * dcx + dcz * dcz < NEAR * NEAR;
    if (!this.group.visible) { this.stop(); return; }
    this.knockT -= d;
    // target lean
    let tx = 0, tz = 0;
    const p = this.game.player.position;
    const dx = p.x - CX, dz = p.z - CZ;
    const dist = Math.hypot(dx, dz);
    this.awayT = this.active && dist > 24 ? this.awayT + d : 0;
    if (this.active && (this.game.dead || this.game.player.vehicle || this.awayT > 8)) this.stop();
    if (this.active) {
      const f = dist <= 14 ? 1 : dist >= 18 ? 0 : (18 - dist) / 4;
      if (f > 0) { tx = (dx / dist) * MAX_LEAN * f; tz = (dz / dist) * MAX_LEAN * f; }
    } else {
      const a = this.game.time * 0.35;
      tx = Math.sin(a) * 0.038; tz = Math.cos(a) * 0.038;
    }
    const k = Math.min(1, d * 4);
    this.leanX += (tx - this.leanX) * k;
    this.leanZ += (tz - this.leanZ) * k;
    const lean = Math.hypot(this.leanX, this.leanZ);
    this.board.rotation.x = lean > 1e-5 ? (this.leanZ / lean) * lean : 0;
    this.board.rotation.z = lean > 1e-5 ? -(this.leanX / lean) * lean : 0;
    // ball position on the tilted board
    const drop = (this.bx * (lean > 1e-5 ? this.leanX / lean : 0) + this.bz * (lean > 1e-5 ? this.leanZ / lean : 0)) * Math.sin(lean);
    this.ball.position.set(CX + this.bx, this.base + 0.9 + 0.5 + BALL_R - drop, CZ + this.bz);
    const sp = Math.hypot(this.vx, this.vz);
    if (sp > 0.02) this.ball.rotateOnWorldAxis(_axis.set(this.vz / sp, 0, -this.vx / sp), (sp / BALL_R) * d);
    if (this.swing > 0 && this.bell) { this.swing = Math.max(0, this.swing - d); this.bell.scale.y = 1 + Math.sin(this.swing * 26) * 0.05 * this.swing; }
    this.ballMat.emissiveIntensity = 0.2 + (this.game.gfx.night ?? 0) * 1.2;
    // physics: 60 Hz, at most 3 steps a frame, only when someone can see it
    if (dist < 60 || this.active) {
      this.acc += d;
      let n = 0;
      while (this.acc >= 1 / 60 && n < 3) { this.step(1 / 60); this.acc -= 1 / 60; n++; }
      if (n === 3) this.acc = 0;
    }
    if (this.active) {
      this.elapsed += d;
      this.game.frameBlips.push(this.blip);
      this.setHud(`GREAT TILT  round ${this.round}/3 - ${Math.floor(this.elapsed)}s${this.best ? ` - best ${this.best}s` : ''}`);
    } else this.setHud(dist < 18 && !this.game.player.vehicle ? 'THE GREAT TILT - the board leans to where you stand' : '');
    // offer at the gate
    if (!this.active && !this.game.player.vehicle && !this.game.dead &&
        (p.x - OFFER_X) ** 2 + (p.z - OFFER_Z) ** 2 < 36) {
      (this.game as any).interact?.offer({
        id: 'great-tilt-start', x: OFFER_X, y: 1, z: OFFER_Z, r: 4, priority: 3,
        label: `Great Tilt - 3 rounds${this.best ? ` (best ${this.best}s)` : ''}`,
        act: () => this.start(),
      });
    }
  }

  debug() {
    return { active: this.active, visible: this.group.visible, round: this.round, elapsed: Math.round(this.elapsed), ball: [Math.round(this.bx * 10) / 10, Math.round(this.bz * 10) / 10], best: this.best };
  }

  dispose() {
    this.disposed = true;
    this.stop();
    this.belt?.dispose(); this.belt = null;
    if (this.col) { this.game.world.removeCollider(this.col, false); this.col = null; }
    this.hud?.remove();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.ballMat.dispose();
    delete (this.game as any).greatTilt;
  }
}

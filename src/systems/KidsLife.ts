/**
 * S213 — Neighbourhood kids. 40 child peds in 8 groups of 5 (one InstancedMesh
 * of a small, brightly-shirted figure) with real routines by hour: school runs
 * at 07:30 and 15:00 along the road grid to the school at (-41, 123), daytime
 * wandering around home anchors, kickball matches on 4 pads at 16:00-18:00
 * (8 players chasing one ball per pad) and catch games until 19:00.
 * Six lemonade stands (one merged kit mesh) hold queues of buyers. DO: use the prompt
 * at a stand for a 5-minute serving shift (hold the prompt 2 s per marked buyer, 6
 * served pays 80-150 dollars), or use the prompt at a kickball pad 16:00-18:00 for a
 * 3-minute match — run to the ball and use the prompt within 2 m of the ball to kick,
 * 3 goals pays 100-200 dollars. A kid who sees a wanted player flees home and
 * waves a parent blip. Built on top of DailyLife / CrowdSchedule, which stay
 * untouched. No per-frame allocation; skipped beyond 600 m. debug() for tests.
 */
import * as THREE from 'three';
import { keyHint, keyHintCap } from '../ui/KeyHint';
import { mats } from '../render/Mats';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { dressPeople, type Crowd } from '../render/PeopleKit';

const N = 40, GROUPS = 8, PER = 5, BUYERS = 14, BALLS = 8;
const MAX_DIST = 600, PITCH = 82;
const SCHOOL = { x: -41, z: 115 };
const STANDS: [number, number][] = [[-41, -41], [41, 41], [-152.5, 52], [152.5, -52], [41, -123], [-123, 123]];
const PADS: [number, number][] = [[123, -41], [-123, 41], [41, 287], [-287, 123]];
const CATCH: [number, number][] = [[50, 66], [-118, -98], [205, 205], [-205, -205]];
// group anchors: 0-3 kickball pads, 4-7 catch spots
const ANCHORS: [number, number][] = [...PADS, ...CATCH];
const SHIRTS = [0xff4a3d, 0x2f9e4f, 0x2f7bff, 0xffc93c, 0xff7ac8, 0x8a5cff, 0x00c2c2, 0xff8c1a];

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
  const n = g.getAttribute('position').count, c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
const flat = (g: THREE.BufferGeometry) => { const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n; };

/** Small child, +Z forward: legs, shirt torso, head, cap, backpack. Shirt/head tinted by instanceColor. */
function kidGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const legL = new THREE.BoxGeometry(0.11, 0.42, 0.11); legL.translate(-0.09, 0.21, 0); parts.push(tint(flat(legL), 0x2a3550));
  const legR = new THREE.BoxGeometry(0.11, 0.42, 0.11); legR.translate(0.09, 0.21, 0); parts.push(tint(flat(legR), 0x2a3550));
  const torso = new THREE.BoxGeometry(0.38, 0.42, 0.24); torso.translate(0, 0.62, 0); parts.push(tint(flat(torso), 0xffffff));
  const armL = new THREE.BoxGeometry(0.09, 0.36, 0.09); armL.translate(-0.25, 0.62, 0); parts.push(tint(flat(armL), 0xffffff));
  const armR = new THREE.BoxGeometry(0.09, 0.36, 0.09); armR.translate(0.25, 0.62, 0); parts.push(tint(flat(armR), 0xffffff));
  const head = new THREE.SphereGeometry(0.15, 10, 8); head.translate(0, 1.02, 0); parts.push(tint(flat(head), 0xe8c39a));
  const cap = new THREE.CylinderGeometry(0.16, 0.17, 0.07, 10); cap.translate(0, 1.13, 0); parts.push(tint(flat(cap), 0xffffff));
  const brim = new THREE.BoxGeometry(0.24, 0.03, 0.16); brim.translate(0, 1.1, 0.18); parts.push(tint(flat(brim), 0xffffff));
  const pack = new THREE.BoxGeometry(0.3, 0.36, 0.13); pack.translate(0, 0.64, -0.19); parts.push(tint(flat(pack), 0xffd23e));
  return mergeGeometries(parts, false)!;
}

export class KidsLife implements System {
  private folk: Crowd | null = null; // real people, see docs/COOKBOOK.md R25
  readonly position = new THREE.Vector3(-41, 0.18, -41);
  private mesh!: THREE.InstancedMesh;
  private balls!: THREE.InstancedMesh;
  private kit!: THREE.Mesh;
  private ring!: THREE.Mesh;
  private hint: HTMLDivElement;
  private x = new Float32Array(N + BUYERS); private z = new Float32Array(N + BUYERS);
  private yaw = new Float32Array(N + BUYERS); private phase = new Float32Array(N + BUYERS);
  private tx = new Float32Array(N); private tz = new Float32Array(N);
  private wait = new Float32Array(N); private speed = new Float32Array(N);
  private home = new Uint8Array(N); // group index
  private routeX = new Float32Array(N * 6); private routeZ = new Float32Array(N * 6);
  private routeN = new Uint8Array(N); private routeI = new Uint8Array(N);
  private flee = new Uint8Array(N); private fleeT = new Float32Array(N);
  private catchT = new Float32Array(GROUPS); private catchFrom = new Int8Array(GROUPS);
  private catchTo = new Int8Array(GROUPS);
  // balls: 0-3 kickball pads, 4-7 catch balls
  private bx = new Float32Array(BALLS); private bz = new Float32Array(BALLS);
  private bvx = new Float32Array(BALLS); private bvz = new Float32Array(BALLS);
  private ballY = new Float32Array(BALLS); private ballFromX = new Float32Array(BALLS);
  private ballFromZ = new Float32Array(BALLS); private ballToX = new Float32Array(BALLS);
  private ballToZ = new Float32Array(BALLS); private ballT = new Float32Array(BALLS);
  private padOwned = new Uint8Array(4); // ball kicked by player since last reset
  // lemonade shift
  private shift = -1; private served = 0; private hold = 0; private until = 0; private buyerIdx = 0;
  private shiftBuyer = -1;
  private matchPad = -1; private goals = 0; private matchUntil = 0;
  private wasSchool = false; private announced = false;
  private mat = new THREE.Matrix4(); private quat = new THREE.Quaternion();
  private euler = new THREE.Euler(); private pos = new THREE.Vector3(); private scl = new THREE.Vector3();
  private tmp = new THREE.Color();

  constructor(private game: Game) {
    (game as any).kids = this;
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffe9c8;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);

    const rng = mulberry32(213213);
    this.mesh = new THREE.InstancedMesh(kidGeometry(), mats.std({ vertexColors: true, roughness: 0.85 }), N + BUYERS);
    this.mesh.name = 'neighbourhood-kids'; this.mesh.frustumCulled = false; this.mesh.visible = false;
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    for (let i = 0; i < N; i++) {
      const g = Math.floor(i / PER); this.home[i] = g;
      const a = rng() * Math.PI * 2, r = rng() * 5;
      this.x[i] = ANCHORS[g][0] + Math.cos(a) * r; this.z[i] = ANCHORS[g][1] + Math.sin(a) * r;
      this.yaw[i] = rng() * Math.PI * 2; this.phase[i] = rng() * Math.PI * 2;
      this.wait[i] = rng() * 3; this.speed[i] = 1.6;
      this.tmp.setHex(SHIRTS[g % SHIRTS.length]); this.mesh.setColorAt(i, this.tmp);
    }
    // queue buyers at stands: 2-3 per stand, in a line facing the counter
    let bi = N;
    for (let s = 0; s < STANDS.length && bi < N + BUYERS; s++) {
      const nB = s < 2 ? 3 : 2;
      for (let k = 0; k < nB && bi < N + BUYERS; k++, bi++) {
        this.x[bi] = STANDS[s][0] + 1.6 + k * 0.85; this.z[bi] = STANDS[s][1] + 1.2;
        this.yaw[bi] = Math.PI; this.phase[bi] = rng() * Math.PI * 2;
        this.tmp.setHex(SHIRTS[Math.floor(rng() * SHIRTS.length)]); this.mesh.setColorAt(bi, this.tmp);
      }
    }
    if (this.mesh.instanceColor) this.mesh.instanceColor.needsUpdate = true;
    game.gfx.scene.add(this.mesh);
    this.folk = dressPeople(this.mesh, 'casual', { trial: true, owner: this.mesh, scale: 0.68, look: () => ({ beard: false, jacket: null, tie: null, coat: false, skirt: undefined, dress: false }) });

    const ballGeo = new THREE.SphereGeometry(0.24, 12, 9);
    this.balls = new THREE.InstancedMesh(ballGeo, mats.std({ color: 0xffd23e, roughness: 0.5 }), BALLS);
    this.balls.name = 'kids-balls'; this.balls.frustumCulled = false; this.balls.visible = false;
    this.balls.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    for (let b = 0; b < BALLS; b++) {
      const a = PADS[b < 4 ? b : b - 4];
      this.bx[b] = a[0]; this.bz[b] = a[1];
      this.ballFromX[b] = this.ballToX[b] = this.bx[b]; this.ballFromZ[b] = this.ballToZ[b] = this.bz[b];
    }
    game.gfx.scene.add(this.balls);

    this.buildKit();
    const ringGeo = new THREE.RingGeometry(0.55, 0.7, 24).rotateX(-Math.PI / 2);
    this.ring = new THREE.Mesh(ringGeo, mats.basic({ color: 0xffe45c, transparent: true, opacity: 0.9, depthWrite: false }));
    this.ring.name = 'kids-serve-ring'; this.ring.frustumCulled = false; this.ring.visible = false; this.ring.renderOrder = 5;
    game.gfx.scene.add(this.ring);
  }

  private ground(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* flat */ }
    return 0.18;
  }

  private buildKit() {
    const parts: THREE.BufferGeometry[] = [];
    const add = (g: THREE.BufferGeometry, hex: number) => parts.push(tint(flat(g), hex));
    for (const [sx, sz] of STANDS) {
      const table = new THREE.BoxGeometry(2.6, 0.08, 1.1); table.translate(sx, 0.85, sz); add(table, 0x9a6a3a);
      for (const dx of [-1.15, 1.15]) { const leg = new THREE.BoxGeometry(0.1, 0.85, 0.1); leg.translate(sx + dx, 0.43, sz); add(leg, 0x6a4a28); }
      const pole = new THREE.CylinderGeometry(0.06, 0.06, 2.6, 8); pole.translate(sx, 1.3, sz); add(pole, 0xd8d0c0);
      const canopy = new THREE.ConeGeometry(2.1, 0.7, 10); canopy.translate(sx, 2.75, sz); add(canopy, 0xff4a6a);
      const sign = new THREE.BoxGeometry(2.2, 0.55, 0.08); sign.translate(sx, 1.65, sz - 0.62); add(sign, 0xffe45c);
      const pitcher = new THREE.CylinderGeometry(0.18, 0.14, 0.4, 10); pitcher.translate(sx - 0.6, 1.09, sz); add(pitcher, 0xffd23e);
      for (let k = 0; k < 3; k++) { const cup = new THREE.CylinderGeometry(0.07, 0.05, 0.16, 8); cup.translate(sx - 0.2 + k * 0.35, 0.99, sz); add(cup, 0xffffff); }
    }
    for (const [px, pz] of PADS) {
      const line = new THREE.BoxGeometry(26, 0.04, 0.3); line.translate(px, 0.2, pz); add(line, 0xffffff);
      const line2 = new THREE.BoxGeometry(0.3, 0.04, 26); line2.translate(px, 0.2, pz); add(line2, 0xffffff);
      for (const [dx, dz] of [[-12, 0], [12, 0], [0, -12], [0, 12]] as [number, number][]) {
        const post = new THREE.CylinderGeometry(0.08, 0.08, 1.6, 8); post.translate(px + dx, 0.8, pz + dz); add(post, 0xff8c1a);
        const flag = new THREE.BoxGeometry(0.55, 0.35, 0.05); flag.translate(px + dx + (dx !== 0 ? 0.3 : 0), 1.5, pz + dz + (dz !== 0 ? 0.3 : 0)); add(flag, 0xffd23e);
      }
    }
    for (const [cx, cz] of CATCH) {
      const ring = new THREE.TorusGeometry(2.2, 0.05, 6, 28).rotateX(Math.PI / 2); ring.translate(cx, 0.2, cz); add(ring, 0xffe45c);
    }
    this.kit = new THREE.Mesh(mergeGeometries(parts, false)!, mats.std({ vertexColors: true, roughness: 0.9 }));
    this.kit.name = 'kids-kit'; this.kit.frustumCulled = false; this.kit.visible = false;
    this.game.gfx.scene.add(this.kit);
  }

  debug() {
    return {
      active: this.mesh.visible || this.shift >= 0 || this.matchPad >= 0, visible: this.mesh.visible,
      kids: N, groups: GROUPS, stands: STANDS.length, pads: PADS.length,
      shift: this.shift, served: this.served, matchPad: this.matchPad, goals: this.goals,
      tod: +this.game.gfx.timeOfDay.toFixed(2),
    };
  }

  private steer(i: number, dt: number, sp: number): boolean {
    const dx = this.tx[i] - this.x[i], dz = this.tz[i] - this.z[i], d = Math.hypot(dx, dz);
    if (d < 0.45) return true;
    const step = Math.min(d, sp * dt);
    this.x[i] += (dx / d) * step; this.z[i] += (dz / d) * step;
    const want = Math.atan2(dx, dz); let dy = want - this.yaw[i]; dy = Math.atan2(Math.sin(dy), Math.cos(dy));
    this.yaw[i] += dy * Math.min(1, 7 * dt);
    return false;
  }

  /** Road-grid route: nearest intersection, along one road, along the other, into the school door. */
  private setSchoolRoute(i: number) {
    const rx = Math.round(this.x[i] / PITCH) * PITCH, rz = Math.round(this.z[i] / PITCH) * PITCH;
    const pts: [number, number][] = [[rx, rz]];
    if (Math.abs(rx - -PITCH) >= Math.abs(rz - 2 * PITCH)) {
      if (rx !== -PITCH) pts.push([-PITCH, rz]);
      if (rz !== 2 * PITCH) pts.push([-PITCH, 2 * PITCH]);
    } else {
      if (rz !== 2 * PITCH) pts.push([rx, 2 * PITCH]);
      if (rx !== -PITCH) pts.push([-PITCH, 2 * PITCH]);
    }
    pts.push([SCHOOL.x, SCHOOL.z + 4]);
    for (let k = 0; k < pts.length && k < 6; k++) { this.routeX[i * 6 + k] = pts[k][0]; this.routeZ[i * 6 + k] = pts[k][1]; }
    this.routeN[i] = pts.length; this.routeI[i] = 0;
  }

  private place(i: number, t: number, moving: boolean) {
    const s = i >= N ? 0.85 : 1;
    this.euler.set(0, this.yaw[i], 0, 'YXZ');
    this.quat.setFromEuler(this.euler);
    const bob = moving ? Math.abs(Math.sin(t * 10 + this.phase[i])) * 0.05 : 0;
    this.pos.set(this.x[i], this.ground(this.x[i], this.z[i]) + bob, this.z[i]);
    this.scl.set(s, s, s);
    this.mat.compose(this.pos, this.quat, this.scl);
    this.mesh.setMatrixAt(i, this.mat);
  }

  private startShift(stand: number) {
    this.shift = stand; this.served = 0; this.hold = 0; this.until = this.game.time + 300; this.buyerIdx = 0;
    this.game.bus.emit('toast', { big: 'LEMONADE SHIFT', small: `${keyHintCap('E', true)} at each marked buyer for 2 s — 6 cups pays up to 150 dollars` });
  }

  private endShift(pay: boolean) {
    const was = this.shift; this.shift = -1; this.hold = 0; this.ring.visible = false;
    if (pay && was >= 0) {
      const amt = 80 + Math.floor(Math.random() * 71);
      this.game.bus.emit('cash', { amount: amt, reason: 'lemonade shift' });
      this.game.bus.emit('toast', { big: 'SHIFT DONE', small: `+${amt} dollars — every cup sold` });
    }
  }

  private startMatch(pad: number) {
    this.matchPad = pad; this.goals = 0; this.matchUntil = this.game.time + 180;
    this.bx[pad] = PADS[pad][0]; this.bz[pad] = PADS[pad][1]; this.bvx[pad] = this.bvz[pad] = 0; this.padOwned[pad] = 0;
    this.game.bus.emit('toast', { big: 'KICKBALL MATCH', small: `Run to the ball — ${keyHint()} within 2 m of the ball to kick. 3 goals wins` });
  }

  private endMatch(win: boolean) {
    if (this.matchPad < 0) return;
    const pad = this.matchPad; this.matchPad = -1;
    if (win) {
      const amt = 100 + Math.floor(Math.random() * 101);
      this.game.bus.emit('cash', { amount: amt, reason: 'kickball match' });
      this.game.bus.emit('toast', { big: 'KICKBALL WINNER', small: `+${amt} dollars — 3 goals in 3 minutes` });
    } else if (this.goals > 0) this.game.bus.emit('toast', { big: 'MATCH OVER', small: `Only ${this.goals} goal(s) — no pay` });
    void pad;
  }

  update(dt: number) {
    if (dt <= 0) return;
    const g = this.game, p = g.player.position, t = g.time, tod = g.gfx.timeOfDay;
    let nearest = Infinity;
    for (const a of ANCHORS) nearest = Math.min(nearest, Math.hypot(p.x - a[0], p.z - a[1]));
    for (const a of STANDS) nearest = Math.min(nearest, Math.hypot(p.x - a[0], p.z - a[1]));
    const awake = tod >= 6.5 && tod < 19;
    const show = nearest <= MAX_DIST && awake;
    this.mesh.visible = this.balls.visible = this.kit.visible = show;
    if (!show) { this.hint.style.opacity = '0'; this.ring.visible = false; if (this.shift >= 0) this.endShift(false); if (this.matchPad >= 0) this.endMatch(false); return; }
    if (!this.announced) {
      this.announced = true;
      g.bus.emit('toast', { big: 'NEIGHBOURHOOD KIDS', small: `Lemonade stands, kickball pads and school runs — ${keyHint()} to join in` });
    }
    const inSchool = (tod >= 7.5 && tod < 8.5) || (tod >= 15 && tod < 16);
    if (inSchool && !this.wasSchool) for (let i = 0; i < N; i++) this.setSchoolRoute(i);
    this.wasSchool = inSchool;
    const kickHour = tod >= 16 && tod < 18;
    const wanted = (g.wanted?.level ?? 0) > 0;

    // --- lemonade shift ---
    if (this.shift >= 0) {
      if (t >= this.until) { this.endShift(false); }
      else {
        const s = STANDS[this.shift];
        this.buyerIdx = Math.min(this.buyerIdx, 13);
        // current buyer = next queue figure at this stand
        let idx = -1;
        for (let k = 0; k < BUYERS; k++) {
          const bi = N + k;
          if (Math.abs(this.x[bi] - s[0]) < 3 && Math.abs(this.z[bi] - s[1]) < 3) { if (idx < 0 || this.x[bi] < this.x[idx]) idx = bi; }
        }
        this.shiftBuyer = idx;
        if (idx >= 0) {
          const d = Math.hypot(p.x - this.x[idx], p.z - this.z[idx]);
          this.ring.visible = !g.player.vehicle;
          this.ring.position.set(this.x[idx], this.ground(this.x[idx], this.z[idx]) + 0.06, this.z[idx]);
          if (d < 3.5 && g.input.down('KeyE') && !g.player.vehicle) {
            this.hold += dt;
            if (this.hold >= 2) {
              this.served++; this.hold = 0;
              this.x[idx] = this.x[idx] + 0.9; // buyer drifts on, next kid steps up
              if (this.served >= 6) { this.endShift(true); }
            }
          } else if (d > 4.5) { if (this.hold > 0) g.bus.emit('toast', { big: 'SPILLED!', small: 'Too far from the buyer — that order is reset' }); this.hold = 0; }
        }
      }
    }

    // --- kickball match ---
    if (this.matchPad >= 0 && t >= this.matchUntil) this.endMatch(false);

    // --- kids ---
    for (let i = 0; i < N; i++) {
      const grp = this.home[i];
      if (Math.hypot(p.x - ANCHORS[grp][0], p.z - ANCHORS[grp][1]) > MAX_DIST) { this.place(i, t, false); continue; }
      // flee a wanted player
      if (wanted && Math.hypot(p.x - this.x[i], p.z - this.z[i]) < 25 && !this.flee[i]) {
        this.flee[i] = 1; this.fleeT[i] = 6;
        this.tx[i] = ANCHORS[grp][0]; this.tz[i] = ANCHORS[grp][1];
        g.frameBlips.push({ x: ANCHORS[grp][0], z: ANCHORS[grp][1], color: '#ffd23e', size: 2 });
      }
      if (this.flee[i]) {
        this.fleeT[i] -= dt;
        if (this.steer(i, dt, 3.4) || this.fleeT[i] <= 0) { this.flee[i] = 0; this.wait[i] = 1 + Math.random() * 3; }
        this.place(i, t, true); continue;
      }
      if (inSchool && this.routeN[i] > 0) {
        if (this.routeI[i] >= this.routeN[i]) { this.yaw[i] += dt * 0.5; this.place(i, t, false); continue; }
        this.tx[i] = this.routeX[i * 6 + this.routeI[i]]; this.tz[i] = this.routeZ[i * 6 + this.routeI[i]];
        if (this.steer(i, dt, 3.0)) this.routeI[i]++;
        this.place(i, t, true); continue;
      }
      if (kickHour && grp < 4) { // kickball: two nearest chase the ball, rest cluster
        const ball = grp;
        const d = Math.hypot(this.bx[ball] - this.x[i], this.bz[ball] - this.z[i]);
        if (d < 14) {
          if (d < 9 || i % 3 === 0) {
            this.tx[i] = this.bx[ball]; this.tz[i] = this.bz[ball];
            if (this.steer(i, dt, 3.8) && Math.hypot(this.bvx[ball], this.bvz[ball]) < 1) {
              const a = Math.random() * Math.PI * 2;
              this.bvx[ball] = Math.cos(a) * 5; this.bvz[ball] = Math.sin(a) * 5;
              this.padOwned[ball] = 0;
            }
            this.place(i, t, true);
          } else { this.wait[i] -= dt; if (this.wait[i] <= 0) { this.tx[i] = PADS[grp][0] + (Math.random() - 0.5) * 10; this.tz[i] = PADS[grp][1] + (Math.random() - 0.5) * 10; this.wait[i] = 2 + Math.random() * 3; } if (this.steer(i, dt, 1.8)) this.wait[i] = 2; this.place(i, t, true); }
        } else { this.tx[i] = PADS[grp][0]; this.tz[i] = PADS[grp][1]; this.steer(i, dt, 3.2); this.place(i, t, true); }
        continue;
      }
      if (grp >= 4 && tod < 19) { // catch: pair 0/1 toss, others wander
        if (i % PER < 2) {
          this.catchT[grp] -= dt;
          if (this.catchT[grp] <= 0) {
            this.catchT[grp] = 1.1 + Math.random() * 0.5;
            this.catchFrom[grp] = i % PER; this.catchTo[grp] = 1 - (i % PER);
            const from = grp * PER + this.catchFrom[grp], to = grp * PER + this.catchTo[grp];
            this.ballFromX[grp + 4] = this.x[from]; this.ballFromZ[grp + 4] = this.z[from];
            this.ballToX[grp + 4] = this.x[to]; this.ballToZ[grp + 4] = this.z[to];
            this.ballT[grp + 4] = 0;
          }
          this.tx[i] = CATCH[grp - 4][0] + (i % PER === 0 ? -1.5 : 1.5); this.tz[i] = CATCH[grp - 4][1];
          this.steer(i, dt, 1.6); this.place(i, t, true);
        } else {
          this.wait[i] -= dt;
          if (this.wait[i] <= 0) { this.tx[i] = CATCH[grp - 4][0] + (Math.random() - 0.5) * 6; this.tz[i] = CATCH[grp - 4][1] + (Math.random() - 0.5) * 6; this.wait[i] = 2 + Math.random() * 4; }
          this.steer(i, dt, 1.7); this.place(i, t, true);
        }
        continue;
      }
      // daytime wander around home anchor
      this.wait[i] -= dt;
      if (this.wait[i] <= 0) {
        this.tx[i] = ANCHORS[grp][0] + (Math.random() - 0.5) * 12;
        this.tz[i] = ANCHORS[grp][1] + (Math.random() - 0.5) * 12;
        this.wait[i] = 2 + Math.random() * 4;
      }
      const moving = this.steer(i, dt, 1.6);
      this.place(i, t, moving);
    }
    // queue buyers bob in place, facing their stand
    for (let k = 0; k < BUYERS; k++) {
      const i = N + k;
      this.place(i, t, false);
      this.mesh.setMatrixAt(i, this.mat);
    }
    this.mesh.instanceMatrix.needsUpdate = true;

    // --- balls ---
    for (let b = 0; b < BALLS; b++) {
      if (b < 4) {
        if (Math.hypot(this.bvx[b], this.bvz[b]) > 0.05) {
          this.bx[b] += this.bvx[b] * dt; this.bz[b] += this.bvz[b] * dt;
          const fr = Math.max(0, 1 - dt * 0.9); this.bvx[b] *= fr; this.bvz[b] *= fr;
          const pad = PADS[b];
          const dc = Math.hypot(this.bx[b] - pad[0], this.bz[b] - pad[1]);
          if (dc > 13) { this.bx[b] = pad[0] + (this.bx[b] - pad[0]) * (13 / dc); this.bz[b] = pad[1] + (this.bz[b] - pad[1]) * (13 / dc); this.bvx[b] *= -0.4; this.bvz[b] *= -0.4; }
          if (dc > 12 && this.padOwned[b] && this.matchPad === b) {
            this.goals++; this.padOwned[b] = 0;
            this.bx[b] = pad[0]; this.bz[b] = pad[1]; this.bvx[b] = this.bvz[b] = 0;
            g.bus.emit('toast', { big: `GOAL ${this.goals}/3`, small: this.goals >= 3 ? 'Three goals — match won!' : 'Kick the ball past the 12 m line again' });
            if (this.goals >= 3) this.endMatch(true);
          }
        }
      } else {
        this.ballT[b] = Math.min(1, this.ballT[b] + dt / 1.1);
        const k = this.ballT[b];
        this.bx[b] = this.ballFromX[b] + (this.ballToX[b] - this.ballFromX[b]) * k;
        this.bz[b] = this.ballFromZ[b] + (this.ballToZ[b] - this.ballFromZ[b]) * k;
        this.ballY[b] = Math.sin(k * Math.PI) * 1.1;
      }
      this.euler.set(0, 0, 0); this.quat.setFromEuler(this.euler);
      this.pos.set(this.bx[b], this.ground(this.bx[b], this.bz[b]) + 0.24 + (b >= 4 ? this.ballY[b] : 0), this.bz[b]);
      this.scl.set(1, 1, 1);
      this.mat.compose(this.pos, this.quat, this.scl);
      this.balls.setMatrixAt(b, this.mat);
    }
    this.balls.instanceMatrix.needsUpdate = true;

    // --- prompts / actions ---
    let action = '';
    if (this.shift >= 0) {
      action = this.shiftBuyer >= 0 ? `${keyHintCap('E', true)} — Serve the buyer · ${this.hold.toFixed(1)}/2s · ${this.served}/6` : 'Lemonade shift running';
    } else if (this.matchPad >= 0) {
      action = `KICKBALL · ${this.goals}/3 goals — ${keyHint()} near the ball to kick`;
    } else if (!g.player.vehicle) {
      for (let s = 0; s < STANDS.length; s++) {
        if (Math.hypot(p.x - STANDS[s][0], p.z - STANDS[s][1]) < 3.5) { action = `${keyHint()} — Run the lemonade stand · 5 minutes`; break; }
      }
      if (!action && kickHour) for (let s = 0; s < PADS.length; s++) {
        if (Math.hypot(p.x - PADS[s][0], p.z - PADS[s][1]) < 3.5) { action = `${keyHint()} — Join the kickball match · 3 minutes`; break; }
      }
    }
    this.hint.textContent = action; this.hint.style.opacity = action ? '1' : '0';
    if (!g.player.vehicle && g.input.pressed('KeyE')) {
      if (this.matchPad >= 0 && this.matchPad < 4) {
        const b = this.matchPad, pad = PADS[b];
        if (Math.hypot(p.x - this.bx[b], p.z - this.bz[b]) < 2) {
          const dx = this.bx[b] - pad[0], dz = this.bz[b] - pad[1], d = Math.hypot(dx, dz);
          if (d < 0.1) { this.bvx[b] = Math.sin(g.player.facing) * 9; this.bvz[b] = Math.cos(g.player.facing) * 9; }
          else { this.bvx[b] = (dx / d) * 9; this.bvz[b] = (dz / d) * 9; }
          this.padOwned[b] = 1;
          g.shake = Math.max(g.shake, 0.15);
        }
      } else if (this.shift < 0) {
        for (let s = 0; s < STANDS.length; s++) if (Math.hypot(p.x - STANDS[s][0], p.z - STANDS[s][1]) < 3.5) { this.startShift(s); break; }
        if (this.shift < 0 && kickHour) for (let s = 0; s < PADS.length; s++) if (Math.hypot(p.x - PADS[s][0], p.z - PADS[s][1]) < 3.5) { this.startMatch(s); break; }
      }
    }
    this.position.set(p.x, p.y, p.z);
  }
}

/**
 * Five against five on one basketball court, without graphics and without garbage: x along the court (hoops at x = -13 and 13, z 0,
 * rim 3.05 m), z across (-6.5..6.5). Players 0..4 are the reds and attack the hoop at +13, 5..9 the blues. step(dt), then read
 * x, z, y (jump), yaw and ball. BasketballCourts.ts draws it; node tools/court-match.test.mjs plays ten minutes and checks it.
 */
export const HOOP_X = 13, RIM_Y = 3.05, HALF_Z = 6.5;
const SLOTS = [[8.4, 0], [6.2, -4.9], [6.2, 4.9], [1.2, -5.6], [2.6, 2.1]]; // distance from the baseline side of the hoop, z
const R = Math.random;
type Mode = 'hold' | 'pass' | 'shot' | 'drop' | 'loose';

export class CourtMatch {
  readonly x = new Float32Array(10); readonly z = new Float32Array(10); readonly y = new Float32Array(10); readonly yaw = new Float32Array(10);
  readonly ball = { x: 0, y: 1, z: 0 };
  readonly score = [0, 0];
  /** the team that has the ball, its last basket (seconds ago) and who holds it (-1 = in the air) */
  team = 0; scoredBy = -1; scoredT = 99; owner = 0;
  private vx = new Float32Array(10); private vz = new Float32Array(10); private jump = new Float32Array(10);
  private slot = [0, 1, 2, 3, 4]; private mode: Mode = 'hold'; private t = 0; private dur = 1; private think = 1.5; private clock = 0; private passes = 0; private cut = 2;
  private fx = 0; private fy = 0; private fz = 0; private tx = 0; private tz = 0; private to = 0; private good = false; private bounce = 0; private ox = 0; private oy = 0; private oz = 0; private fresh = true;

  constructor() { for (let i = 0; i < 10; i++) { this.x[i] = (i < 5 ? -1 : 1) * (1.5 + (i % 5) * 1.6); this.z[i] = ((i % 5) - 2) * 2.2; this.jump[i] = 9; } }

  private side(team: number) { return team === 0 ? 1 : -1; }
  private first() { return this.team * 5; }
  private take(i: number) {
    const team = i < 5 ? 0 : 1; if (team !== this.team) { this.team = team; this.clock = 0; this.passes = 0; }
    // the one with the ball becomes the playmaker: he trades places with whoever is it now
    const f = this.first(), k = this.slot.indexOf(0); if (this.clock < 0.1 && k !== i - f) { this.slot[k] = this.slot[i - f]; this.slot[i - f] = 0; }
    this.owner = i; this.mode = 'hold'; this.t = 0; this.think = 0.7 + R() * 1.3; this.fresh = true;
  }
  private fly(mode: Mode, tx: number, tz: number, dur: number) { this.mode = mode; this.t = 0; this.dur = dur; this.fx = this.ball.x; this.fy = this.ball.y; this.fz = this.ball.z; this.tx = tx; this.tz = tz; }

  private decide() {
    const i = this.owner, s = this.side(this.team), d = Math.hypot(this.x[i] - s * HOOP_X, this.z[i]); this.think = 0.5 + R() * 1.1; this.t = 0;
    if (d > 9.6) return; // still bringing it up
    const p = d < 2.6 ? 0.75 : this.clock > 9 ? 0.8 : this.passes > 1 && d < 7.4 ? 0.34 : 0.05;
    if (R() < p) { this.jump[i] = 0; this.good = R() < (d < 3 ? 0.68 : d < 6 ? 0.5 : 0.4); this.owner = -1; this.fly('shot', s * HOOP_X, 0, 0.72 + d * 0.05); this.to = i; return; }
    const f = this.first(); let best = -1, most = -9; // the team mate with the most room, not always the same
    for (let j = f; j < f + 5; j++) { if (j === i) continue; const q = Math.hypot(this.x[j] - this.x[i], this.z[j] - this.z[i]); if (q < 2 || q > 11) continue; const m = this.room(j) + R() * 2.2; if (m > most) { most = m; best = j; } }
    if (best >= 0) { this.passes++; this.owner = -1; this.to = best; const q = Math.hypot(this.x[best] - this.x[i], this.z[best] - this.z[i]); this.fly('pass', 0, 0, 0.22 + q * 0.065); }
  }
  private room(j: number) { let m = 9; const o = j < 5 ? 5 : 0; for (let k = o; k < o + 5; k++) m = Math.min(m, Math.hypot(this.x[k] - this.x[j], this.z[k] - this.z[j])); return m; }

  private nearest(x: number, z: number, team: number) { let b = 0, m = 1e9; for (let j = team < 0 ? 0 : team * 5; j < (team < 0 ? 10 : team * 5 + 5); j++) { const d = Math.hypot(this.x[j] - x, this.z[j] - z); if (d < m) { m = d; b = j; } } return b; }

  step(dt: number) {
    dt = Math.min(dt, 0.05); this.t += dt; this.clock += dt; this.scoredT += dt; const b = this.ball, s = this.side(this.team);
    if ((this.cut -= dt) < 0) { this.cut = 1.6 + R() * 2.2; const a = 1 + Math.floor(R() * 4), c = 1 + Math.floor(R() * 4), i = this.slot.indexOf(a), j = this.slot.indexOf(c); this.slot[i] = c; this.slot[j] = a; } // two trade places
    const chase = this.mode === 'loose' ? this.nearest(b.x, b.z, -1) : -1, chase2 = chase < 0 ? -1 : this.nearest(b.x, b.z, chase < 5 ? 1 : 0);
    for (let i = 0; i < 10; i++) {
      const attack = (i < 5 ? 0 : 1) === this.team, k = i % 5, q = SLOTS[this.slot[k]]; let tx: number, tz: number;
      if (attack) {
        tx = s * (HOOP_X - q[0]); tz = q[1] + Math.sin(this.clock * 0.9 + k * 2) * 0.7;
        if (i === this.owner && this.clock > 5 && this.passes > 0) { tx = s * (HOOP_X - 1.7); tz *= 0.25; } // drives to the basket
      } else { // between his man and the basket, tighter on the ball
        const m = this.first() + k, hx = s * HOOP_X, dx = hx - this.x[m], dz = -this.z[m], l = Math.max(0.1, Math.hypot(dx, dz)), off = Math.min(l * 0.6, m === this.owner ? 1.15 : 1.9);
        tx = this.x[m] + dx / l * off; tz = this.z[m] + dz / l * off;
      }
      if (i === chase || i === chase2) { tx = b.x; tz = b.z; }
      if (this.mode === 'drop' && i === this.to) { tx = b.x; tz = b.z; }
      const ex = tx - this.x[i], ez = tz - this.z[i], l = Math.hypot(ex, ez), top = l > 5 ? 5.4 : i === chase ? 4.8 : 3.6, v = l < 0.25 ? 0 : Math.min(top, l * 2.2), a = Math.min(1, dt * 5);
      let wx = l > 0 ? ex / l * v : 0, wz = l > 0 ? ez / l * v : 0;
      const picks = i === chase || (this.mode === 'drop' && i === this.to);
      for (let j = 0; j < 10; j++) if (j !== i && !picks) { const px = this.x[i] - this.x[j], pz = this.z[i] - this.z[j], d = Math.hypot(px, pz); if (d < 0.95 && d > 1e-3) { wx += px / d * (0.95 - d) * 7; wz += pz / d * (0.95 - d) * 7; } }
      this.vx[i] += (wx - this.vx[i]) * a; this.vz[i] += (wz - this.vz[i]) * a;
      this.x[i] = Math.max(-HOOP_X - 0.6, Math.min(HOOP_X + 0.6, this.x[i] + this.vx[i] * dt)); this.z[i] = Math.max(-HALF_Z, Math.min(HALF_Z, this.z[i] + this.vz[i] * dt));
      const sp = Math.hypot(this.vx[i], this.vz[i]), shoots = this.mode === 'shot' && i === this.to, look = shoots ? Math.atan2(s * HOOP_X - this.x[i], -this.z[i]) : sp > 1 ? Math.atan2(this.vx[i], this.vz[i]) : i === this.owner ? Math.atan2(s * HOOP_X - this.x[i], -this.z[i]) : Math.atan2(b.x - this.x[i], b.z - this.z[i]);
      let e = (look - this.yaw[i]) % (Math.PI * 2); if (e > Math.PI) e -= Math.PI * 2; else if (e < -Math.PI) e += Math.PI * 2; this.yaw[i] += e * Math.min(1, dt * 9);
      this.jump[i] += dt; this.y[i] = this.jump[i] > 0 && this.jump[i] < 0.62 ? 0.5 * Math.sin(this.jump[i] / 0.62 * Math.PI) : 0;
    }
    const u = Math.min(1, this.t / this.dur); this.lx = b.x; this.ly = b.y; this.lz = b.z;
    if (this.mode === 'hold') {
      const i = this.owner, sn = Math.sin(this.yaw[i]), c = Math.cos(this.yaw[i]);
      b.x = this.x[i] + sn * 0.46 - c * 0.27; b.z = this.z[i] + c * 0.46 + sn * 0.27; b.y = 0.12 + 0.76 * Math.abs(Math.cos(this.clock * 6.2));
      if (this.fresh) { this.fresh = false; this.held = 0; this.ox = this.lx - b.x; this.oy = this.ly - b.y; this.oz = this.lz - b.z; } // the hand takes it over within a quarter of a second
      this.held += dt; const k = Math.max(0, 1 - this.held / 0.28); b.x += this.ox * k; b.y = Math.max(0.12, b.y + this.oy * k); b.z += this.oz * k;
      if (this.t > this.think) this.decide();
    } else if (this.mode === 'pass') {
      const i = this.to, sn = Math.sin(this.yaw[i]), c = Math.cos(this.yaw[i]), gx = this.x[i] + sn * 0.4, gz = this.z[i] + c * 0.4;
      b.x = this.fx + (gx - this.fx) * u; b.z = this.fz + (gz - this.fz) * u; b.y = this.fy + (1.15 - this.fy) * u + Math.sin(u * Math.PI) * 0.45;
      if (u >= 1) this.take(R() < 0.05 ? this.nearest(b.x, b.z, 1 - this.team) : i); // now and then it is stolen
    } else if (this.mode === 'shot') {
      const miss = this.good ? 0 : 0.24; b.x = this.fx + (this.tx - s * miss - this.fx) * u; b.z = this.fz + (this.tz + miss * 0.5 - this.fz) * u; b.y = this.fy + (RIM_Y + 0.12 - this.fy) * u + Math.sin(u * Math.PI) * (0.9 + this.dur) + (2.15 - this.fy) * Math.min(1, this.t / 0.18) * (1 - u); // up over the head, then the arc
      if (u >= 1) {
        if (this.good) { this.score[this.team] += Math.hypot(this.fx - this.tx, this.fz) > 6 ? 3 : 2; this.scoredBy = this.team; this.scoredT = 0; this.to = this.nearest(this.tx, 0, 1 - this.team); this.fly('drop', this.tx, 0.1, 0.55); }
        else { this.fly('loose', this.tx - s * (1 + R() * 2.6), (R() - 0.5) * 6, 0.75); this.bounce = 0.6 + R() * 0.5; const j = this.nearest(this.tx, 0, 1 - this.team); this.jump[j] = -0.12; }
        if (this.score[this.team] >= 21 && this.scoredT === 0) this.over = true;
      }
    } else if (this.mode === 'drop') { // through the net, then one of the others picks it up
      b.x = this.tx; b.z = this.tz; const f = this.t; b.y = f < 0.7 ? Math.max(0.12, RIM_Y - 4.6 * f * f - 0.6 * f) : 0.12 + 0.5 * Math.abs(Math.sin((f - 0.7) * 5)) * Math.max(0, 1 - (f - 0.7));
      if (f > 0.9 && Math.hypot(this.x[this.to] - b.x, this.z[this.to] - b.z) < 1.1 || f > 4) { if (this.over) { this.score[0] = this.score[1] = 0; this.over = false; } this.take(this.to); }
    } else { // off the rim, then it bounces
      b.x = this.fx + (this.tx - this.fx) * u; b.z = this.fz + (this.tz - this.fz) * u; b.y = u < 1 ? this.fy + (0.12 - this.fy) * u * u + Math.sin(u * Math.PI) * this.bounce : 0.12 + this.bounce * Math.abs(Math.sin((this.t - this.dur) * 4)) * Math.max(0, 1 - (this.t - this.dur) * 0.5);
      if (u > 0.7) { const j = this.nearest(b.x, b.z, -1); if (Math.hypot(this.x[j] - b.x, this.z[j] - b.z) < 1 && b.y < 2.3 || this.t > 5) { this.passes = 0; this.take(j); } }
    }
  }
  private over = false; private held = 0; private lx = 0; private ly = 0; private lz = 0;
}

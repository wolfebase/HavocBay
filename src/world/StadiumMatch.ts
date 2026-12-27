/**
 * The match in the Stadium as pure numbers (no three.js, so it can be checked in node): 0-10 home, 11-21 away (0 and 11 are the keepers), 22 the referee.
 * Metres from the centre spot; home plays towards +x. Players hold a 4-3-3 that shifts with the ball, the two nearest opponents press, the ball
 * is dribbled, passed, intercepted, shot and saved.
 */
export const PLAYERS = 23, REF = 22;
const SHAPE: [number, number][] = [[-0.96, 0], [-0.62, -0.7], [-0.66, -0.24], [-0.66, 0.24], [-0.62, 0.7], [-0.2, -0.5], [-0.26, 0], [-0.2, 0.5], [0.3, -0.62], [0.36, 0], [0.3, 0.62]];
const side = (i: number) => (i < 11 ? 1 : -1), keeper = (i: number) => i === 0 || i === 11;
const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));

export class StadiumMatch {
  readonly x = new Float32Array(PLAYERS); readonly z = new Float32Array(PLAYERS); readonly yaw = new Float32Array(PLAYERS);
  ballX = 0; ballZ = 0; ballY = 0.22; owner = 9;
  private vx = new Float32Array(PLAYERS); private vz = new Float32Array(PLAYERS);
  private hold = 1; private pause = 1.5; private t = 0; private safe = 0;
  /** the ball on its way: from, to, seconds, who should get it, and what a shot will be */
  private fly: { x0: number; z0: number; x1: number; z1: number; t: number; T: number; to: number; arc: number; shot: '' | 'goal' | 'save' | 'wide' } | null = null;

  /** half length and half width of the pitch, half width of the goal; goal(home) is called when one is scored */
  constructor(private L: number, private W: number, private G: number, private goal: (home: boolean) => void, private rnd: () => number = Math.random) {
    for (let i = 0; i < 22; i++) { const [u, w] = SHAPE[i % 11]; this.x[i] = Math.min(-1, u * L) * side(i); this.z[i] = w * W * side(i); this.yaw[i] = side(i) * Math.PI / 2; }
    this.x[REF] = -3; this.z[REF] = 7;
  }

  /** `calm` = no match on: a slow kick-about without shots */
  step(dt: number, calm: boolean) {
    for (let left = Math.min(dt, 0.25); left > 1e-4; left -= 0.05) this.tick(Math.min(left, 0.05), calm);
  }

  private tick(dt: number, calm: boolean) {
    const { x, z, L, W } = this, pace = calm ? 0.4 : 1; this.t += dt; this.safe -= dt;
    if (this.pause > 0) this.pause -= dt;
    this.moveBall(dt, calm, pace);
    // the two nearest opponents go for the ball
    const own = this.owner, mine = own >= 0 ? side(own) : this.fly && this.fly.to >= 0 ? side(this.fly.to) : 1; let p1 = -1, p2 = -1, d1 = 1e9, d2 = 1e9;
    for (let i = 0; i < 22; i++) { if (side(i) === mine || keeper(i)) continue; const d = Math.hypot(x[i] - this.ballX, z[i] - this.ballZ); if (d < d1) { d2 = d1; p2 = p1; d1 = d; p1 = i; } else if (d < d2) { d2 = d; p2 = i; } }
    for (let i = 0; i < 22; i++) {
      const s = side(i), [u, w] = SHAPE[i % 11]; let tx: number, tz: number, max = 4.6;
      if (keeper(i)) {
        tx = -s * (L - 1.2); tz = clamp(this.ballZ * 0.3, -this.G * 0.7, this.G * 0.7); max = 3;
        if (this.fly?.shot && Math.sign(this.fly.x1) === -s) { tz = this.fly.shot === 'goal' ? -this.fly.z1 * 0.4 : clamp(this.fly.z1, -this.G, this.G); max = 6; }
        if (i === own) { tx = x[i]; tz = z[i]; }
      } else if (this.pause > 0) { tx = i === own ? this.ballX - s * 0.5 : Math.min(-1.5, u * L * 0.9) * s; tz = i === own ? this.ballZ : w * W * 0.8 * s; }
      else if (i === own) { tx = clamp(x[i] + s * 5, -L + 2, L - 2); tz = clamp(z[i] + Math.sin(this.t * 0.9 + i) * 3 - z[i] * 0.1, -W + 1.5, W - 1.5); max = 4.2; }
      else if (this.fly && i === this.fly.to) { tx = this.fly.x1; tz = this.fly.z1; max = 6.4; }
      else if (i === p1 || (i === p2 && d2 < 9)) { const lag = i === p1 ? 0.7 : 2.6; tx = this.ballX - s * lag; tz = this.ballZ + (i === p1 ? 0 : 1.8 * Math.sign(z[i] - this.ballZ || 1)); max = 5.6; }
      else { const fwd = mine === s ? 0.12 : -0.08; tx = clamp(((u + fwd) * L * 0.78) * s + this.ballX * 0.42 + Math.sin(this.t * 0.23 + i * 1.7) * 2, -L + 2, L - 2); tz = clamp(w * W * 0.82 * s + this.ballZ * 0.24 + Math.cos(this.t * 0.19 + i * 2.3) * 1.6, -W + 1, W - 1); }
      this.run(i, tx, tz, max * pace, dt);
    }
    // the referee keeps about 7 m away, a little behind play
    { const bx = this.ballX - mine * 6, bz = this.ballZ + (this.ballZ > 0 ? -5 : 5); this.run(REF, clamp(bx, -L + 5, L - 5), clamp(bz, -W + 3, W - 3), 4.4 * pace, dt); }
    // nobody stands inside somebody else
    for (let i = 0; i < PLAYERS; i++) for (let j = i + 1; j < PLAYERS; j++) {
      const dx = x[j] - x[i], dz = z[j] - z[i], d = Math.hypot(dx, dz); if (d >= 0.85 || d < 1e-4) continue;
      const k = Math.min((0.85 - d) * 0.5, 1.5 * dt) / d; x[i] -= dx * k; z[i] -= dz * k; x[j] += dx * k; z[j] += dz * k;
    }
  }

  private run(i: number, tx: number, tz: number, max: number, dt: number) {
    const dx = tx - this.x[i], dz = tz - this.z[i], d = Math.hypot(dx, dz), want = d < 0.45 ? 0 : Math.min(max, d * 1.4), k = d > 1e-4 ? want / d : 0;
    let ax = dx * k - this.vx[i], az = dz * k - this.vz[i]; const a = Math.hypot(ax, az), lim = 9 * dt; if (a > lim) { ax *= lim / a; az *= lim / a; }
    this.vx[i] += ax; this.vz[i] += az; this.x[i] += this.vx[i] * dt; this.z[i] += this.vz[i] * dt;
    const v = Math.hypot(this.vx[i], this.vz[i]), face = v > 0.7 ? Math.atan2(this.vx[i], this.vz[i]) : Math.atan2(this.ballX - this.x[i], this.ballZ - this.z[i]);
    let o = (face - this.yaw[i]) % (Math.PI * 2); if (o > Math.PI) o -= Math.PI * 2; else if (o < -Math.PI) o += Math.PI * 2; this.yaw[i] += o * Math.min(1, dt * 9);
  }

  private moveBall(dt: number, calm: boolean, pace: number) {
    const { x, z, L, G, fly } = this;
    if (fly) {
      fly.t += dt; const k = Math.min(1, fly.t / fly.T); this.ballX = fly.x0 + (fly.x1 - fly.x0) * k; this.ballZ = fly.z0 + (fly.z1 - fly.z0) * k; this.ballY = 0.22 + fly.arc * 4 * k * (1 - k);
      if (!fly.shot && this.ballY < 1 && fly.t > 0.25 && k < 0.9) for (let i = 0; i < 22; i++) if (side(i) !== side(fly.to) && Math.hypot(x[i] - this.ballX, z[i] - this.ballZ) < 0.8 && this.rnd() < 6 * dt) { this.take(i); return; }
      if (k < 1) return;
      if (fly.shot) {
        const home = fly.x1 > 0, k0 = home ? 11 : 0; this.fly = null;
        if (fly.shot === 'goal') { this.goal(home); this.ballX = this.ballZ = 0; this.ballY = 0.22; this.owner = home ? 20 : 9; this.pause = 5; this.hold = 0.6; } else { this.take(k0); this.hold = 1.6; }
        return;
      }
      let best = fly.to, bd = Math.hypot(x[best] - this.ballX, z[best] - this.ballZ); for (let i = 0; i < 22; i++) { const d = Math.hypot(x[i] - this.ballX, z[i] - this.ballZ); if (d < bd - 0.4) { bd = d; best = i; } }
      if (bd < 1.3) this.take(best); // else it lies there until the first one is at it
      return;
    }
    const o = this.owner, s = side(o); this.ballY = 0.22;
    if (this.pause > 0) return;
    // at the feet, half a metre ahead
    const fx = x[o] + Math.sin(this.yaw[o]) * 0.55, fz = z[o] + Math.cos(this.yaw[o]) * 0.55, bd = Math.hypot(fx - this.ballX, fz - this.ballZ), e = Math.min(1, dt * 14, bd > 1e-3 ? 12 * dt / bd : 1); this.ballX += (fx - this.ballX) * e; this.ballZ += (fz - this.ballZ) * e;
    this.hold -= dt; let near = 1e9, foe = -1; for (let i = 0; i < 22; i++) if (side(i) !== s) { const d = Math.hypot(x[i] - this.ballX, z[i] - this.ballZ); if (d < near) { near = d; foe = i; } }
    if (near < 0.75 && this.safe < 0 && !keeper(o) && this.rnd() < 1.1 * dt) { this.take(foe); return; }
    if (this.hold > 0 && !(near < 1.5 && this.hold < 0.8)) return;
    const gx = s * L, dg = Math.hypot(gx - x[o], z[o]);
    if (!calm && dg < 17 && !keeper(o) && this.rnd() < 0.75) {
      const r = this.rnd(), shot = r < 0.24 ? 'goal' : r < 0.7 ? 'save' : 'wide', q = this.rnd() < 0.5 ? -1 : 1, z1 = shot === 'goal' ? q * (G - 0.7 - this.rnd()) : shot === 'save' ? (this.rnd() - 0.5) * G : q * (G + 1 + this.rnd() * 2);
      this.kick(gx * 1.01, z1, 19, -1, shot === 'save' ? 0.2 : 0.5, shot); return;
    }
    let best = -1, bs = -1e9;
    for (let i = s > 0 ? 0 : 11, n = i + 11; i < n; i++) {
      if (i === o || keeper(i)) continue; const d = Math.hypot(x[i] - x[o], z[i] - z[o]); if (d < 4 || d > 30) continue;
      let open = 9; for (let j = 0; j < 22; j++) if (side(j) !== s) open = Math.min(open, Math.hypot(x[i] - x[j], z[i] - z[j]));
      const q = (x[i] - x[o]) * s * 0.35 + open * 1.1 - Math.abs(d - 12) * 0.3 + this.rnd() * 6; if (q > bs) { bs = q; best = i; }
    }
    if (best < 0) { this.hold = 0.5; return; }
    const d = Math.hypot(x[best] - x[o], z[best] - z[o]), v = 13 * Math.max(0.6, pace), T = d / v;
    this.kick(clamp(x[best] + this.vx[best] * T * 0.8, -L + 1.5, L - 1.5), clamp(z[best] + this.vz[best] * T * 0.8, -this.W + 1, this.W - 1), v, best, d > 15 ? 1.8 : 0, '');
  }
  private kick(x1: number, z1: number, v: number, to: number, arc: number, shot: '' | 'goal' | 'save' | 'wide') {
    this.fly = { x0: this.ballX, z0: this.ballZ, x1, z1, t: 0, T: Math.max(0.2, Math.hypot(x1 - this.ballX, z1 - this.ballZ) / v), to, arc, shot }; this.owner = -1;
  }
  private take(i: number) { this.fly = null; this.owner = i; this.hold = 0.9 + this.rnd() * 1.9; this.safe = 0.9; }
}

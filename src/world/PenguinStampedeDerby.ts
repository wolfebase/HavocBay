/**
 * S1102 - Penguin Stampede Derby. Sandbar at (287, 540), 07:00-19:00.
 * Hold to start a 4-minute derby, then hold 1 s at each of 4 gates in
 * order to stampede the penguin flock through it (PAY.petty each, double
 * with 8+ penguins through, +25% while wanted). Finish pays PAY.gig.
 * A tide surge every 30 s scatters the flock; a stampede started mid-
 * surge costs 10 s. A gull shadow circles the sandbar.
 * src/world/Penguins.ts owns the colony's InstancedMesh and exposes no
 * per-penguin positions, so this feature keeps its own 12-penguin flock
 * (merged geometry from mats, one shared geometry) as the fallback.
 * Perf: one InstBatch of 12 penguins, one InstBatch of gate hoops, one blip.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { PAY } from '../systems/Bank';

const CX = 287, CZ = 540, FAR = 350;
const OPEN_H = 7, CLOSE_H = 19, RUN_TIME = 240;
const N = 12, GATE_R = 5.5, STAMPEDE_T = 2.6, SURGE_EVERY = 30, SURGE_T = 6, SURGE_PENALTY = 10;
const GATES: ReadonlyArray<readonly [number, number]> = [[272, 548], [302, 538], [288, 562], [287, 578]];
const ANCHORS: ReadonlyArray<readonly [number, number]> = [[287, 540], [260, 556], [314, 528]];

function flat(g: THREE.BufferGeometry): THREE.BufferGeometry {
  const n = g.index ? g.toNonIndexed() : g;
  n.deleteAttribute('uv');
  return n;
}
function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex), n = g.getAttribute('position').count, a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
function part(p: THREE.BufferGeometry[], g: THREE.BufferGeometry, hex: number, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0) {
  if (rx) g.rotateX(rx); if (ry) g.rotateY(ry); if (rz) g.rotateZ(rz);
  g.translate(x, y, z);
  p.push(tint(flat(g), hex));
}

/** Merged low-poly penguin, +Z forward: dark body, white belly, orange beak/feet. */
function penguinGeometry(): THREE.BufferGeometry {
  const p: THREE.BufferGeometry[] = [];
  const body = new THREE.SphereGeometry(0.32, 12, 10); body.scale(0.85, 1.35, 0.9); body.translate(0, 0.52, 0);
  p.push(tint(flat(body), 0x23262e));
  const belly = new THREE.SphereGeometry(0.27, 12, 10); belly.scale(0.78, 1.2, 0.75); belly.translate(0, 0.5, 0.09);
  p.push(tint(flat(belly), 0xf2f4f6));
  const head = new THREE.SphereGeometry(0.21, 12, 10); head.translate(0, 0.98, 0.02);
  p.push(tint(flat(head), 0x1d2026));
  const beak = new THREE.ConeGeometry(0.06, 0.2, 8); beak.rotateX(Math.PI / 2); beak.translate(0, 0.96, 0.26);
  p.push(tint(flat(beak), 0xf08a2e));
  for (const s of [-1, 1]) {
    const flip = new THREE.BoxGeometry(0.07, 0.42, 0.2); flip.rotateZ(s * 0.35); flip.translate(s * 0.33, 0.55, 0);
    p.push(tint(flat(flip), 0x1d2026));
    const foot = new THREE.BoxGeometry(0.14, 0.04, 0.22); foot.translate(s * 0.12, 0.02, 0.08);
    p.push(tint(flat(foot), 0xf08a2e));
  }
  return mergeGeometries(p, false)!;
}

export class PenguinStampedeDerby implements System {
  static anchor = { x: CX, z: CZ, r: 90 };
  private group = new THREE.Group();
  private flockBatch: InstBatch | null = null;
  private gatesBatch: InstBatch | null = null;
  private startRing: InstHandle | null = null;
  private gateRing: InstHandle | null = null;
  private gull: InstHandle | null = null;
  private blip: Blip = { x: GATES[0][0], z: GATES[0][1], color: '#7dff8a', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private visible = false;
  private active = false;
  private gate = 0;
  private timeLeft = RUN_TIME;
  private stampeding = false;
  private stampedeT = 0;
  private surgeLeft = 0;
  private surgeTimer = SURGE_EVERY;
  private surges = 0;
  private cleared = 0;
  private wins = 0;
  private px = new Float32Array(N); private pz = new Float32Array(N);
  private tx = new Float32Array(N); private tz = new Float32Array(N);
  private yaw = new Float32Array(N); private phase = new Float32Array(N);
  private wait = new Float32Array(N);
  private crossed = new Uint8Array(N);
  private tmpM = new THREE.Matrix4(); private tmpQ = new THREE.Quaternion();
  private tmpE = new THREE.Euler(); private tmpV = new THREE.Vector3(); private tmpS = new THREE.Vector3(1, 1, 1);

  constructor(private game: Game) {
    (game as any).penguinStampedeDerby = this;
    this.group.name = 'penguin-stampede-derby';
    this.group.userData.noBatch = true;
    game.gfx.scene.add(this.group);
    try { this.wins = Number(JSON.parse(localStorage.getItem('havocbay-penguin-derby') ?? '{}').wins) || 0; } catch { /* first run */ }
    this.buildSign();
    this.buildFlock();
    this.buildGates();
    this.startRing = inst.add('ring', { x: CX, y: 0.1, z: CZ, scale: 5, color: 0x7dff8a, owner: this.group });
    this.gateRing = inst.add('ring', { x: GATES[0][0], y: 0.1, z: GATES[0][1], scale: 6, color: 0xffd23f, owner: this.group, visible: false });
    this.gull = inst.add('orb', { x: CX, y: 0.35, z: CZ, scale: 2.2, color: 0x1a2430, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#bfffc9;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    try { game.hud.region('bc').appendChild(this.hud); } catch { /* hud optional */ }
    const phone = (game as any).phone;
    if (phone && typeof phone.registerApp === 'function') phone.registerApp({
      key: 'penguin-derby', name: 'PENGUIN DERBY', glyph: 'P', bg: '#2e7d4f',
      rows: () => [
        { t: 'Penguin Stampede Derby', s: this.active ? `Gate ${this.gate + 1}/4 - ${Math.ceil(this.timeLeft)}s left` : `07:00-19:00, 4 gates, finish pays ${PAY.gig} dollars`, c: '#7dff8a' },
        { t: 'Start a derby', s: this.active ? 'Derby live' : `Finish pays ${PAY.gig} dollars`, act: () => this.startDerby() },
      ],
    });
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.endDerby(false); });
  }

  private groundY(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return THREE.MathUtils.clamp(y, -0.55, 0.6); } catch { /* fallback */ }
    return 0;
  }
  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= OPEN_H && h < CLOSE_H; }
  private wanted(): boolean { return (this.game.wanted?.level ?? 0) > 0; }
  busy(): boolean { return this.active; }

  private buildSign() {
    const p: THREE.BufferGeometry[] = [];
    for (const s of [-1, 1]) part(p, new THREE.BoxGeometry(0.14, 1.5, 0.14), 0x6a4a2e, CX - 1.6 + s * 0.9, this.groundY(CX - 1.6, CZ - 4) + 0.75, CZ - 4);
    part(p, new THREE.BoxGeometry(2.2, 0.6, 0.08), 0x2e7d4f, CX - 1.6, this.groundY(CX - 1.6, CZ - 4) + 1.45, CZ - 4);
    part(p, new THREE.BoxGeometry(0.06, 2.6, 0.06), 0x8a8f96, CX + 3.2, this.groundY(CX + 3.2, CZ - 3) + 1.3, CZ - 3);
    part(p, new THREE.BoxGeometry(1.5, 0.7, 0.05), 0xffd23f, CX + 3.2, this.groundY(CX + 3.2, CZ - 3) + 2.45, CZ - 3);
    const geo = mergeGeometries(p, false); p.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    this.group.add(mesh);
  }

  private buildFlock() {
    if (!inst.hasKind('penguin-stampede-derby')) {
      inst.defineKind('penguin-stampede-derby', penguinGeometry(), mats.std({ vertexColors: true, roughness: 0.75, metalness: 0.02, flatShading: true }));
    }
    this.flockBatch = inst.batch('penguin-stampede-derby', N, { owner: this.group });
    for (let i = 0; i < N; i++) {
      const a = ANCHORS[i % 3], ang = (i / N) * Math.PI * 2, r = 2 + (i % 5);
      this.px[i] = a[0] + Math.cos(ang) * r; this.pz[i] = a[1] + Math.sin(ang) * r * 0.7;
      this.tx[i] = this.px[i]; this.tz[i] = this.pz[i];
      this.yaw[i] = Math.random() * Math.PI * 2; this.phase[i] = Math.random() * Math.PI * 2; this.wait[i] = Math.random() * 3;
      this.tmpE.set(0, this.yaw[i], 0, 'YXZ');
      this.tmpQ.setFromEuler(this.tmpE);
      this.tmpV.set(this.px[i], this.groundY(this.px[i], this.pz[i]), this.pz[i]);
      this.tmpM.compose(this.tmpV, this.tmpQ, this.tmpS.setScalar(1));
      this.flockBatch.setMatrixAt(i, this.tmpM);
    }
  }

  private buildGates() {
    this.gatesBatch = inst.batch('hoop', GATES.length, { owner: this.group, color: new THREE.Color(0xffd23f) });
    this.gatesBatch.visible = false; // gates are run only: hidden until a derby starts
    this.layoutGates();
  }
  private layoutGates() {
    const b = this.gatesBatch; if (!b) return;
    for (let i = 0; i < GATES.length; i++) {
      const [x, z] = GATES[i];
      const next = GATES[Math.min(i + 1, GATES.length - 1)];
      const rot = Math.atan2(next[0] - x, next[1] - z);
      const done = this.active && i < this.gate;
      this.tmpM.compose(this.tmpV.set(x, 1.4, z), this.tmpQ.setFromEuler(this.tmpE.set(0, rot, 0)), this.tmpS.set(3.6, 3.6, 3.6));
      b.setMatrixAt(i, this.tmpM);
      b.setColorAt(i, done ? new THREE.Color(0x3cdc5a) : new THREE.Color(0xffd23f));
    }
  }

  private pickWander(i: number) {
    const a = ANCHORS[i % 3], ang = Math.random() * Math.PI * 2, r = 3 + Math.random() * 11;
    this.tx[i] = a[0] + Math.cos(ang) * r; this.tz[i] = a[1] + Math.sin(ang) * r * 0.75;
    this.wait[i] = 2 + Math.random() * 4;
  }
  private stageFlock() {
    const [gx, gz] = GATES[this.gate];
    for (let i = 0; i < N; i++) {
      const ang = (i / N) * Math.PI * 2, r = 2.5 + (i % 4) * 1.2;
      this.tx[i] = gx + Math.cos(ang) * r; this.tz[i] = gz + Math.sin(ang) * r * 0.7;
    }
  }
  private scatterFlock() {
    for (let i = 0; i < N; i++) {
      const ang = Math.random() * Math.PI * 2, r = 8 + Math.random() * 16;
      this.tx[i] = THREE.MathUtils.clamp(CX + Math.cos(ang) * r, 250, 325);
      this.tz[i] = THREE.MathUtils.clamp(CZ + Math.sin(ang) * r, 518, 582);
    }
  }

  private startDerby() {
    if (this.active || this.disposed || !this.open()) return;
    this.active = true; this.gate = 0; this.cleared = 0; this.timeLeft = RUN_TIME;
    this.stampeding = false; this.surgeLeft = 0; this.surgeTimer = SURGE_EVERY; this.surges = 0;
    this.stageFlock();
    this.game.bus.emit('mission', { kind: 'start', id: 'penguin-stampede-derby', text: 'Stampede the penguins through 4 gates' });
    this.game.hud.toast('PENGUIN STAMPEDE!', `4 gates in 4 minutes - finish pays ${PAY.gig} dollars`);
    this.blip.x = GATES[0][0]; this.blip.z = GATES[0][1];
  }

  private stampede() {
    if (!this.active || this.stampeding || this.gate >= GATES.length) return;
    this.stampeding = true; this.stampedeT = STAMPEDE_T;
    this.crossed.fill(0);
    const [gx, gz] = GATES[this.gate];
    const next = GATES[Math.min(this.gate + 1, GATES.length - 1)];
    const ux = next[0] - gx, uz = next[1] - gz, d = Math.hypot(ux, uz) || 1;
    for (let i = 0; i < N; i++) { this.tx[i] = gx + (ux / d) * 6 + Math.cos(this.phase[i]) * 1.5; this.tz[i] = gz + (uz / d) * 6 + Math.sin(this.phase[i]) * 1.5; }
    if (this.surgeLeft > 0) {
      this.timeLeft -= SURGE_PENALTY;
      this.game.hud.toast('SURGE STAMPEDE!', `Mid-surge stampede costs ${SURGE_PENALTY} seconds`);
    }
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.4, position: new THREE.Vector3(gx, 1, gz) }); } catch { /* audio optional */ }
  }

  private resolveStampede() {
    this.stampeding = false;
    const [gx, gz] = GATES[this.gate];
    let count = 0;
    for (let i = 0; i < N; i++) if (this.crossed[i]) count++;
    if (count === 0) {
      this.game.hud.toast('FLOCK SCATTERED', 'No penguins through the gate - rally and hold again');
      this.stageFlock();
      return;
    }
    const dbl = count >= 8;
      let pay: number = dbl ? PAY.petty * 2 : PAY.petty;
    if (this.wanted()) pay = Math.round(pay * 1.25);
    this.game.bus.emit('cash', { amount: pay, reason: 'penguin stampede gate' });
    this.game.hud.toast(dbl ? 'DOUBLE STAMPEDE!' : 'GATE CLEARED', `${count} penguins through - +${pay} dollars${this.wanted() ? ' (wanted +25%)' : ''}`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(gx, 1, gz) }); } catch { /* audio optional */ }
    this.gate++; this.cleared++;
    if (this.gate >= GATES.length) { this.endDerby(true); return; }
    this.stageFlock();
    this.blip.x = GATES[this.gate][0]; this.blip.z = GATES[this.gate][1];
    this.layoutGates();
  }

  private endDerby(won: boolean) {
    if (!this.active) return;
    this.active = false; this.stampeding = false; this.surgeLeft = 0;
    this.gateRing?.setVisible(false);
    if (won) {
      let pay: number = PAY.gig;
      if (this.wanted()) pay = Math.round(pay * 1.25);
      this.game.bus.emit('cash', { amount: pay, reason: 'penguin stampede derby' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'penguin-stampede-derby', text: `4 gates cleared - +${pay} dollars` });
      this.game.hud.toast('DERBY BANKED!', `All 4 gates - +${pay} dollars`);
      this.wins++;
      try { localStorage.setItem('havocbay-penguin-derby', JSON.stringify({ wins: this.wins })); } catch { /* private mode */ }
    } else if (this.cleared > 0) {
      this.game.bus.emit('mission', { kind: 'fail', id: 'penguin-stampede-derby' });
      this.game.hud.toast('DERBY OVER', `${this.cleared}/4 gates - no gig payout`);
    }
    this.layoutGates();
    this.setHud('');
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const near = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < FAR * FAR;
    this.group.visible = near;
    this.visible = near;
    if (!near) { if (this.active) this.endDerby(false); this.setHud(''); this.startRing?.setVisible(false); this.gateRing?.setVisible(false); this.gull?.setVisible(false); return; }
    const isOpen = this.open();
    const p = this.game.player.position;
    const onFoot = !this.game.player.vehicle && !this.game.dead;
    if (this.gatesBatch) this.gatesBatch.visible = this.active; // run only
    if (this.flockBatch) this.flockBatch.visible = this.active; // between derbies the colony of Penguins.ts lives here, not two
    this.startRing?.setVisible(!this.active);
    if (this.startRing) this.startRing.setColor(isOpen ? 0x7dff8a : 0x777777);
    if (this.active && !isOpen) this.endDerby(false);

    // gull shadow circles the sandbar, faster during a surge
    if (this.gull) {
      const speed = this.surgeLeft > 0 ? 1.1 : 0.45;
      const a = this.game.time * speed;
      this.gull.set(CX + Math.cos(a) * 28, 0.35, CZ + Math.sin(a) * 20, 2.2 + (this.surgeLeft > 0 ? 1.2 : 0));
      this.gull.setVisible(isOpen);
    }

    if (!this.active) {
      if (isOpen && onFoot && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 36) {
        (this.game as any).interact?.offer({
          id: 'penguin-stampede-derby-start', x: CX, y: 1, z: CZ, r: 6, priority: 3,
          label: `Penguin Stampede Derby - 4 gates, finish pays ${PAY.gig} dollars`,
          act: () => this.startDerby(),
        });
      }
      this.setHud(isOpen ? `PENGUIN STAMPEDE - 4 gates, each ${PAY.petty} dollars (8+ penguins pays double), finish ${PAY.gig} dollars - derbies won ${this.wins}` : `PENGUIN STAMPEDE closed - open ${String(OPEN_H).padStart(2, '0')}:00-${String(CLOSE_H).padStart(2, '0')}:00`);
      this.moveFlock(dt, 1.2, false);
      return;
    }

    // ---- active derby ----
    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.endDerby(false); return; }
    if (!this.stampeding) {
      this.surgeTimer -= dt;
      if (this.surgeTimer <= 0 && this.surgeLeft <= 0) {
        this.surgeLeft = SURGE_T; this.surgeTimer = SURGE_EVERY; this.surges++;
        this.scatterFlock();
        this.game.hud.toast('TIDE SURGE!', 'The flock scatters - stampeding now costs 10 seconds');
      }
    }
    if (this.surgeLeft > 0) { this.surgeLeft -= dt; if (this.surgeLeft < 0) this.surgeLeft = 0; }

    const [gx, gz] = GATES[this.gate];
    this.blip.x = gx; this.blip.z = gz;
    this.game.frameBlips.push(this.blip);
    if (this.gateRing) {
      this.gateRing.set(gx, 0.1, gz, 6 + Math.sin(this.game.time * 4) * 0.5);
      this.gateRing.setColor(this.surgeLeft > 0 ? 0xff5a3c : 0xffd23f);
      this.gateRing.setVisible(true);
    }
    if (!this.stampeding && onFoot && (p.x - gx) ** 2 + (p.z - gz) ** 2 < 25) {
      let pay: number = PAY.petty;
      if (this.wanted()) pay = Math.round(pay * 1.25);
      (this.game as any).interact?.offer({
        id: `penguin-stampede-gate-${this.gate}`, x: gx, y: 1, z: gz, r: 5, priority: 5, hold: 1,
        label: `Stampede gate ${this.gate + 1}/4 - hold to work, +${pay} dollars${this.wanted() ? ' (wanted +25%)' : ''}${this.surgeLeft > 0 ? ' - SURGE: -10 s' : ''}`,
        act: () => this.stampede(),
      });
    }
    if (this.stampeding) {
      this.stampedeT -= dt;
      for (let i = 0; i < N; i++) if (Math.hypot(this.px[i] - gx, this.pz[i] - gz) < GATE_R) this.crossed[i] = 1;
      this.moveFlock(dt, 6.5, true);
      if (this.stampedeT <= 0) this.resolveStampede();
    } else {
      this.moveFlock(dt, this.surgeLeft > 0 ? 1.0 : 3.4, this.surgeLeft <= 0);
    }
    const mm = Math.floor(Math.max(0, this.timeLeft) / 60), ss = Math.floor(Math.max(0, this.timeLeft) % 60);
    this.setHud(`PENGUIN STAMPEDE  GATE ${Math.min(this.gate + 1, 4)}/4  ${mm}:${String(ss).padStart(2, '0')}${this.stampeding ? '  STAMPEDE!' : this.surgeLeft > 0 ? `  TIDE SURGE ${Math.ceil(this.surgeLeft)}s` : ''}`);
  }

  private moveFlock(dt: number, speed: number, steer: boolean) {
    for (let i = 0; i < N; i++) {
      if (!this.active && steer === false) {
        this.wait[i] -= dt;
        if (Math.hypot(this.tx[i] - this.px[i], this.tz[i] - this.pz[i]) < 0.6 && this.wait[i] <= 0) this.pickWander(i);
      }
      const dx = this.tx[i] - this.px[i], dz = this.tz[i] - this.pz[i], d = Math.hypot(dx, dz) || 1;
      if (d > 0.4) {
        const step = Math.min(d, speed * dt);
        this.px[i] += (dx / d) * step; this.pz[i] += (dz / d) * step;
        const want = Math.atan2(dx, dz);
        let dy = want - this.yaw[i]; dy = Math.atan2(Math.sin(dy), Math.cos(dy));
        this.yaw[i] += dy * Math.min(1, 8 * dt);
      }
      const bob = Math.abs(Math.sin(this.game.time * 9 + this.phase[i])) * 0.09;
      this.tmpE.set(bob, this.yaw[i], 0, 'YXZ');
      this.tmpQ.setFromEuler(this.tmpE);
      this.tmpV.set(this.px[i], this.groundY(this.px[i], this.pz[i]), this.pz[i]);
      this.tmpM.compose(this.tmpV, this.tmpQ, this.tmpS.setScalar(1));
      this.flockBatch?.setMatrixAt(i, this.tmpM);
    }
  }

  debug() {
    return {
      active: this.active, visible: this.visible, gate: this.gate, cleared: this.cleared,
      penguins: N, stampeding: this.stampeding, surgeLeft: +this.surgeLeft.toFixed(1),
      timeLeft: +this.timeLeft.toFixed(1), open: this.open(), wins: this.wins,
      colony: !!(this.game as any).penguins,
    };
  }

  dispose() {
    this.disposed = true;
    this.active = false; this.stampeding = false;
    this.game.gfx.scene.remove(this.group);
    this.flockBatch?.dispose();
    this.gatesBatch?.dispose();
    this.startRing?.remove(); this.gateRing?.remove(); this.gull?.remove();
    this.hud?.remove();
    delete (this.game as any).penguinStampedeDerby;
  }
}

import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import type { Vehicle } from '../entities/Vehicle';

const CX = -82, CZ = -690; // North Spur 2, ground 1.7 m (graded road)
const NEAR = 300;
const LAP_LIMIT = 240;
const HIT_R = 9;
const BASE_SPEED = 15;

// Loop on real roads: south down North Spur 2 to the Bayline Ring, east along the ring,
// north up North Spur 3, then west along the city street z=-492 back to the spur.
const ROUTE: readonly (readonly [number, number])[] = [
  [CX, CZ], [-82, -731], [164, -731], [164, -492], [-82, -492],
];
// Checkpoints in order: the four far corners, then the start line (5 timed corners).
const CHECKS: readonly (readonly [number, number])[] = [
  [-82, -731], [164, -731], [164, -492], [-82, -492], [CX, CZ],
];

interface Sample { t: number; x: number; z: number; yaw: number }
const _v = new THREE.Vector3();
const _m = new THREE.Matrix4();
const _e = new THREE.Euler();
const _q = new THREE.Quaternion();
const _s = new THREE.Vector3(1, 1, 1);
const _col = new THREE.Color();

export class GhostLap implements System {
  static anchor = { x: CX, z: CZ, r: 260 };
  private group = new THREE.Group();
  private dressGroup = new THREE.Group();
  private startRing: InstHandle | null = null;
  private disposed = false;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#c45aff', size: 9 };
  private rings!: InstBatch;
  private ringDirty = true;
  private ringShown = false;

  private active = false;
  private elapsed = 0;
  private remaining = LAP_LIMIT;
  private playerNext = 0;
  private ghostNext = 0;
  private playerTimes = new Float64Array(5).fill(-1);
  private ghostTimes = new Float64Array(5).fill(-1);
  private playerProg = 0;
  private progAcc = 0;
  private rec: Sample[] = [];
  private recAcc = 0;
  private lastRec: Sample[] = [];
  private ghost: Vehicle | null = null;
  private ghostFallback: THREE.Group | null = null;
  private ghostDist = 0;
  private ghostT = 0;
  private ghostLapCount = 0;
  private ghostFirstFinish = -1;
  private ghostX = CX;
  private ghostZ = CZ;
  private ghostYaw = Math.PI / 2;
  private penalized = false;
  private lastGhostX = 0;
  private lastGhostZ = 0;
  private lastGhostYaw = 0;
  private segLen: number[] = [];
  private cum: number[] = [];
  private total = 0;
  private checkCum: number[] = [];
  private bestLap = 0;
  private ghostSpeedMult = 1;

  constructor(private game: Game) {
    (game as any).ghostLap = this;
    this.group.name = 'ghost-lap';
    this.dressGroup.name = 'ghost-lap-dressing';
    game.gfx.scene.add(this.group, this.dressGroup);
    this.buildRoute();
    this.build();
    this.makeHud();
    this.spawnGhost();
    this.loadBest();
    game.bus.on('playerDied', () => { if (!this.disposed) this.stop(false); });
  }

  private buildRoute() {
    for (let i = 0; i < ROUTE.length; i++) {
      const a = ROUTE[i], b = ROUTE[(i + 1) % ROUTE.length];
      this.segLen.push(Math.hypot(b[0] - a[0], b[1] - a[1]));
    }
    let d = 0;
    for (const s of this.segLen) { this.cum.push(d); d += s; }
    this.total = d;
    this.checkCum = [this.cum[1], this.cum[2], this.cum[3], this.cum[4], this.total];
  }

  private build() {
    let gy = 0; try { gy = this.game.city.heightAt(CX, CZ); } catch { /* flat fallback */ }
    props.add(this.dressGroup, 'gantry', { x: CX, z: CZ, text: 'GHOST LAP', color: 0xc45aff });
    props.add(this.dressGroup, 'neon', { x: CX + 8, y: gy + 4.2, z: CZ + 1, text: 'GHOST', color: 0xc45aff });
    props.add(this.dressGroup, 'stall', { x: CX + 8, z: CZ + 4, rotY: -0.4, text: 'GHOST LAP', color: 0xc45aff });
    props.add(this.dressGroup, 'lamp', { x: CX - 8, z: CZ - 4 });
    this.startRing = inst.add('ring', { x: CX, y: gy + 0.05, z: CZ, scale: 4.5, color: 0xffd23f, owner: this.dressGroup });
    this.rings = inst.batch('ring', 5, { owner: this.group, base: new THREE.Matrix4().makeScale(4.5, 4.5, 4.5) });
    this.refreshRings();
  }

  private makeHud() {
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#e0aaff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private spawnGhost() {
    try {
      if (typeof this.game.spawnVehicle !== 'function') throw new Error('no spawnVehicle');
      const v = this.game.spawnVehicle('sports', new THREE.Vector3(CX, this.game.city.heightAt(CX, CZ + 5) + 0.9, CZ + 5), Math.PI / 2, 0xc45aff);
      v.input.handbrake = true;
      v.driver = null;
      try {
        v.bodyMat.transparent = true;
        v.bodyMat.opacity = 0.6;
        v.bodyMat.depthWrite = false;
      } catch { /* paint material unavailable */ }
      this.ghost = v;
      this.lastGhostX = CX; this.lastGhostZ = CZ + 5; this.lastGhostYaw = Math.PI / 2;
      return;
    } catch { /* fall through to procedural ghost */ }
    const g = new THREE.Group();
    const body = new THREE.Mesh(new THREE.BoxGeometry(2, 0.7, 4.4), mats.std({ color: 0xc45aff, roughness: 0.35, metalness: 0.5, emissive: 0x6a00cc, emissiveIntensity: 0.7 }));
    body.position.y = 0.6;
    const cabin = new THREE.Mesh(new THREE.BoxGeometry(1.7, 0.6, 2.2), mats.basic({ color: 0x2a0a4a }));
    cabin.position.set(0, 1.2, -0.3);
    const strip = new THREE.Mesh(new THREE.BoxGeometry(1.9, 0.12, 4.5), mats.basic({ color: 0xff9aff }));
    strip.position.y = 1.02;
    g.add(body, cabin, strip);
    g.position.set(CX, this.game.city.heightAt(CX, CZ + 5), CZ + 5);
    g.rotation.y = Math.PI / 2;
    g.name = 'ghost-car-fallback';
    this.group.add(g);
    this.ghostFallback = g;
  }

  private loadBest() {
    try {
      const s = JSON.parse(localStorage.getItem('havocbay-ghostlap') ?? '{}');
      this.bestLap = Number(s.best) || 0;
      this.ghostSpeedMult = Math.max(1, Math.min(2, Number(s.ghostSpeedMult) || 1));
    } catch { /* first run */ }
  }

  private saveBest() {
    try { localStorage.setItem('havocbay-ghostlap', JSON.stringify({ best: this.bestLap, ghostSpeedMult: this.ghostSpeedMult })); } catch { /* private mode */ }
  }

  start() {
    if (this.active || this.disposed) return;
    this.active = true;
    this.elapsed = 0;
    this.remaining = LAP_LIMIT;
    this.playerNext = 0;
    this.ghostNext = 0;
    this.playerTimes.fill(-1);
    this.ghostTimes.fill(-1);
    this.playerProg = 0;
    this.rec.length = 0;
    this.recAcc = 0;
    this.ghostDist = 0;
    this.ghostT = 0;
    this.ghostLapCount = 0;
    this.ghostFirstFinish = -1;
    this.penalized = false;
    this.ringDirty = true;
    this.game.bus.emit('mission', { kind: 'start', id: 'ghost-lap', text: 'Beat the ghost at 5 corners' });
    this.game.hud.toast('GHOST LAP', this.lastRec.length > 20 ? 'Your last lap, 30 seconds ahead. Outdrive it.' : 'The ghost sets its own pace. Outdrive it.');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5 });
    this.missionHud();
  }

  stop(won: boolean) {
    if (!this.active) return;
    this.active = false;
    if (won) this.game.bus.emit('mission', { kind: 'pass', id: 'ghost-lap' });
    else this.game.bus.emit('mission', { kind: 'fail', id: 'ghost-lap' });
    this.setHud('');
    this.ringDirty = true;
  }

  busy() { return this.active; }

  private missionHud() {
    const left = Math.max(0, Math.ceil(this.remaining));
    const lead = this.playerProg >= this.ghostDist ? `+${Math.round(this.playerProg - this.ghostDist)}m` : `-${Math.round(this.ghostDist - this.playerProg)}m`;
    this.setHud(`GHOST LAP ${this.playerNext}/5 - ${left}s left - ${lead}${this.lastRec.length > 20 ? ' - replaying your last lap' : ''}`);
  }

  private refreshRings() {
    if (!this.rings) return;
    for (let i = 0; i < 5; i++) {
      _e.set(-Math.PI / 2, 0, 0); _q.setFromEuler(_e);
      _m.compose(_v.set(CHECKS[i][0], this.game.city.heightAt(CHECKS[i][0], CHECKS[i][1]) + 0.06, CHECKS[i][1]), _q, _s);
      this.rings.setMatrixAt(i, _m);
      const done = this.playerTimes[i] >= 0;
      const next = this.active && i === this.playerNext;
      this.rings.setColorAt(i, _col.setHex(done ? 0x3cdc5a : next ? 0xffd23f : 0x35e0ff));
    }
    this.ringDirty = false;
  }

  private pointAt(dist: number): [number, number, number] {
    let d = dist % this.total;
    if (d < 0) d += this.total;
    for (let i = 0; i < this.segLen.length; i++) {
      if (d <= this.cum[i] + this.segLen[i]) {
        const f = this.segLen[i] ? (d - this.cum[i]) / this.segLen[i] : 0;
        const a = ROUTE[i], b = ROUTE[(i + 1) % ROUTE.length];
        return [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f, Math.atan2(b[0] - a[0], b[1] - a[1])];
      }
    }
    const n = ROUTE[0];
    return [n[0], n[1], Math.PI / 2];
  }

  private progressAt(x: number, z: number): number {
    let best = Infinity, bestD = 0;
    for (let i = 0; i < ROUTE.length; i++) {
      const a = ROUTE[i], b = ROUTE[(i + 1) % ROUTE.length];
      const dx = b[0] - a[0], dz = b[1] - a[1];
      const len2 = dx * dx + dz * dz || 1;
      let f = ((x - a[0]) * dx + (z - a[1]) * dz) / len2;
      f = Math.max(0, Math.min(1, f));
      const px = a[0] + dx * f, pz = a[1] + dz * f;
      const dd = (x - px) ** 2 + (z - pz) ** 2;
      if (dd < best) { best = dd; bestD = this.cum[i] + f * this.segLen[i]; }
    }
    return bestD;
  }

  private putGhost(x: number, z: number, yaw: number) {
    if (Math.abs(x - this.lastGhostX) < 0.01 && Math.abs(z - this.lastGhostZ) < 0.01 && Math.abs(yaw - this.lastGhostYaw) < 0.001) return;
    this.lastGhostX = x; this.lastGhostZ = z; this.lastGhostYaw = yaw;
    this.ghostX = x; this.ghostZ = z; this.ghostYaw = yaw;
    if (this.ghost && !this.ghost.destroyed) {
      try {
        this.ghost.body.setTranslation({ x, y: this.game.city.heightAt(x, z) + 0.9, z }, true);
        this.ghost.body.setRotation({ x: 0, y: Math.sin(yaw / 2), z: 0, w: Math.cos(yaw / 2) }, true);
        this.ghost.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
        this.ghost.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
        this.ghost.input.throttle = 0; this.ghost.input.steer = 0; this.ghost.input.handbrake = true;
      } catch { /* ghost already gone */ }
    } else if (this.ghostFallback) {
      this.ghostFallback.position.set(x, this.game.city.heightAt(x, z), z);
      this.ghostFallback.rotation.y = yaw;
    }
  }

  private stepGhost(d: number) {
    if (this.lastRec.length > 20) {
      const lead = this.elapsed - this.ghostT;
      const pace = 1 + Math.max(-0.15, Math.min(0.35, lead * 0.06));
      const prevT = this.ghostT;
      this.ghostT += d * pace * this.ghostSpeedMult;
      const last = this.lastRec[this.lastRec.length - 1];
      if (this.ghostT >= last.t) {
        this.ghostT = last.t;
        if (!this.penalized && this.playerProg < this.total * 0.5 && this.ghostFirstFinish < 0) {
          this.ghostFirstFinish = this.elapsed;
          this.remaining -= 10;
          this.penalized = true;
          this.game.hud.toast('A LAP BEHIND', '-10 seconds');
        }
      }
      let lo = 0, hi = this.lastRec.length - 1;
      while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (this.lastRec[mid].t <= this.ghostT) lo = mid; else hi = mid - 1; }
      const a = this.lastRec[lo], b = this.lastRec[Math.min(lo + 1, this.lastRec.length - 1)];
      const f = b.t > a.t ? Math.max(0, Math.min(1, (this.ghostT - a.t) / (b.t - a.t))) : 0;
      this.putGhost(a.x + (b.x - a.x) * f, a.z + (b.z - a.z) * f, a.yaw + (b.yaw - a.yaw) * f);
      this.ghostDist = this.progressAt(this.ghostX, this.ghostZ);
      void prevT;
    } else {
      const lead = this.playerProg - this.ghostDist;
      const pace = 1 + Math.max(-0.15, Math.min(0.35, lead * 0.01));
      const before = this.ghostDist;
      this.ghostDist += BASE_SPEED * pace * this.ghostSpeedMult * d;
      if (this.ghostDist >= this.total) {
        this.ghostLapCount++;
        if (this.ghostFirstFinish < 0) this.ghostFirstFinish = this.elapsed;
        if (!this.penalized && this.playerProg < this.total * 0.5) {
          this.remaining -= 10;
          this.penalized = true;
          this.game.hud.toast('A LAP BEHIND', '-10 seconds');
        }
        this.ghostDist -= this.total;
      }
      void before;
      const p = this.pointAt(this.ghostDist);
      this.putGhost(p[0], p[1], p[2]);
    }
    if (this.ghostNext < 5) {
      const c = CHECKS[this.ghostNext];
      if ((this.ghostX - c[0]) ** 2 + (this.ghostZ - c[1]) ** 2 < HIT_R * HIT_R) {
        this.ghostTimes[this.ghostNext] = this.elapsed;
        this.ghostNext++;
        this.checkCorner(this.ghostNext - 1);
      }
    }
  }

  private checkCorner(i: number) {
    const p = this.playerTimes[i], g = this.ghostTimes[i];
    if (p < 0 || g < 0) return;
    if (p < g) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'ghost corner' });
      this.game.hud.toast('BEAT THE GHOST', `Corner ${i + 1} - +${PAY.job} dollars`);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.45 });
    } else {
      this.game.hud.toast('GHOST WAS FASTER', `Corner ${i + 1} - keep chasing`);
    }
  }

  private finishLap() {
    const t = this.elapsed;
    if (this.rec.length > 20) this.lastRec = this.rec;
    if (!this.bestLap || t < this.bestLap) { this.bestLap = t; this.saveBest(); }
    const beatOverall = this.ghostFirstFinish < 0 || t < this.ghostFirstFinish;
    if (beatOverall) {
      this.ghostSpeedMult = Math.min(2, this.ghostSpeedMult * 1.1);
      this.saveBest();
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'ghost lap' });
      this.game.hud.toast('GHOST BEATEN', `Lap in ${t.toFixed(1)}s - +${PAY.gig} dollars - ghost learns: +10% faster`);
    } else {
      this.game.hud.toast('LAP BANKED', `Your ghost did ${this.ghostFirstFinish.toFixed(1)}s. Run it again.`);
    }
    this.stop(true);
  }

  private stepPlayer(d: number) {
    const p = this.game.player.position;
    const v = this.game.player.vehicle;
    this.progAcc += d;
    if (this.progAcc >= 0.1) {
      this.progAcc = 0;
      this.playerProg = this.progressAt(p.x, p.z);
    }
    this.recAcc += d;
    if (this.recAcc >= 0.15) {
      this.recAcc = 0;
      this.rec.push({ t: this.elapsed, x: p.x, z: p.z, yaw: v ? v.yaw : this.game.player.facing });
      if (this.rec.length > 1600) this.rec.shift();
    }
    if (this.playerNext < 5) {
      const c = CHECKS[this.playerNext];
      if ((p.x - c[0]) ** 2 + (p.z - c[1]) ** 2 < HIT_R * HIT_R) {
        this.playerTimes[this.playerNext] = this.elapsed;
        const idx = this.playerNext;
        this.playerNext++;
        this.ringDirty = true;
        this.checkCorner(idx);
        if (idx === 4) { this.finishLap(); return; }
      }
    }
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const near = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < NEAR * NEAR;
    this.dressGroup.visible = near;
    this.group.visible = near && this.active;
    if (this.rings) this.rings.visible = near && this.active;
    if (!near) { this.setHud(''); return; }
    const d = Math.min(dt, 0.05);
    this.remaining = Math.max(0, this.remaining - (this.active ? d : 0));
    if (this.active) {
      this.elapsed += d;
      this.stepPlayer(d);
      if (this.active) this.stepGhost(d);
      if (this.active && this.remaining <= 0) {
        this.game.hud.toast('OUT OF TIME', 'The ghost wins this one');
        this.stop(false);
      }
      if (this.active) this.missionHud();
    } else {
      this.setHud('');
    }
    if (this.ringDirty) this.refreshRings();
    // One blip: next checkpoint while racing, the start line otherwise.
    if (this.active && this.playerNext < 5) {
      this.blip.x = CHECKS[this.playerNext][0]; this.blip.z = CHECKS[this.playerNext][1];
    } else { this.blip.x = CX; this.blip.z = CZ; }
    this.game.frameBlips.push(this.blip);
    const h = this.game.gfx.timeOfDay;
    if (!this.active && h >= 18 && h < 23 && !this.game.dead) {
      const p = this.game.player.position;
      if ((p.x - CX) ** 2 + (p.z - CZ) ** 2 < 100) {
        (this.game as any).interact?.offer({
          id: 'ghost-lap-start', x: CX, y: 1, z: CZ, r: 6, priority: 3, vehicleOk: true,
          label: `Ghost Lap - beat your ghost - ${PAY.gig} dollars`,
          act: () => this.start(),
        });
      }
    }
  }

  debug() {
    const cam = this.game.gfx.camera.position;
    const near = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < NEAR * NEAR;
    return {
      active: this.active,
      visible: this.dressGroup.visible && near,
      ghostSpeedMult: this.ghostSpeedMult,
      playerNext: this.playerNext,
      ghostNext: this.ghostNext,
      remaining: Math.round(this.remaining),
      hasRecording: this.lastRec.length > 20,
      bestLap: this.bestLap,
    };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.setHud('');
    this.hud?.remove();
    this.hud = null;
    if (this.ghost && !this.ghost.destroyed && this.game.player.vehicle !== this.ghost) {
      try { this.game.removeVehicle(this.ghost); } catch { /* already gone */ }
    }
    this.ghost = null;
    this.rings?.dispose();
    this.startRing?.remove();
    this.startRing = null;
    for (const g of [this.group, this.dressGroup]) {
      g.traverse((o) => {
        const m = o as THREE.Mesh;
        if (m.isMesh && m.geometry) m.geometry.dispose();
      });
      this.game.gfx.scene.remove(g);
    }
    delete (this.game as any).ghostLap;
  }
}

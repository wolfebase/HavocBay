// clearing: 24
/**
 * S2511 Spore Trail - follow the drifting spores, not the path.
 * A drifting spore cloud settles over one cache mound, then blows
 * away. Dig where it rested while it is still fresh (+PAY.petty);
 * dig after it blew away and the stale dig costs PAY.petty. 4
 * fresh digs pay PAY.job, and 4 with no stale dig pays PAY.score.
 * Entry PAY.petty, 4 minutes, open 10:00-18:00. Perf: 1 Points
 * cloud, 4 inst mounds, skip when camera > 300 m.
 */
import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from '../systems/Bank';
import { charge, takeUpTo } from '../core/Wallet';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { keyHint } from '../ui/KeyHint';

const CX = -358, CZ = -1482;
const NEAR = 300;
const DURATION = 240;
const OPEN_H = 10, CLOSE_H = 18;
const DIG_R = 3.4;
const REST_S = 5.5;      // how long a cloud stays fresh over a mound
const DRIFT_SPEED = 2.5; // m/s between mounds
const N = 140;           // spore particles

const STALL: readonly [number, number] = [-366, -1488];
// Cache mounds: all inside the 24 m clearing, >= 18 m apart.
const CACHES: readonly (readonly [number, number])[] = [
  [-370, -1492], [-346, -1494], [-372, -1470], [-344, -1471],
];
const MOUND_UNDUG = 0x9c7a52, MOUND_DUG = 0x3f8f4f, MOUND_WRONG = 0xd83a2a, MOUND_FRESH = 0xffd23f;
const SPORE = 0xb8ff9e;

const _m = new THREE.Matrix4();
const _c = new THREE.Color();
const _pos = new THREE.Vector3();

export class SporeTrail implements System {
  static anchor = { x: CX, z: CZ, r: 90 };

  private group = new THREE.Group();
  private mounds!: InstBatch;
  private stallRing!: InstHandle;
  private cloudRing!: InstHandle;
  private freshRing!: InstHandle;
  private points!: THREE.Points;
  private pointsGeo!: THREE.BufferGeometry;
  private pointsMat!: THREE.PointsMaterial;
  private posArr!: Float32Array;
  private seedX = new Float32Array(N);
  private seedZ = new Float32Array(N);
  private seedY = new Float32Array(N);
  private seedP = new Float32Array(N);
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#b8ff9e', size: 8 };
  private disposed = false;
  private baseY = 50.0;
  private keeper: CharacterModel | null = null;

  private running = false;
  private timeLeft = DURATION;
  private order: number[] = [0, 1, 2, 3];
  private found = 0;
  private staleDigs = 0;
  private dug: boolean[] = [false, false, false, false];
  private wrongUntil: number[] = [0, 0, 0, 0];
  // Cloud state: drifts to order[cloudIdx], rests, then moves on.
  private cloudIdx = 0;
  private resting = false;
  private restT = 0;
  private cx = CX; private cy = 52; private cz = CZ;
  private freshMound = -1;   // mound the cloud is resting on now
  private staleMound = -1;   // last mound the cloud left (stale until next rest)
  private windA = 0.6;

  constructor(private game: Game) {
    (game as any).sporeTrail = this;
    this.group.name = 'spore-trail';
    try { const y = game.city?.heightAt(CX, CZ); if (typeof y === 'number' && Number.isFinite(y)) this.baseY = y; } catch { /* fallback */ }
    game.gfx.scene.add(this.group);
    this.build();
    this.mounds = inst.batch('sphere', CACHES.length, {
      owner: this.group, base: new THREE.Matrix4().makeScale(2.6, 0.85, 2.6), color: MOUND_UNDUG,
    });
    for (let i = 0; i < CACHES.length; i++) {
      _m.makeTranslation(CACHES[i][0], this.yAt(CACHES[i][0], CACHES[i][1]) + 0.15, CACHES[i][1]);
      this.mounds.setMatrixAt(i, _m);
    }
    this.stallRing = inst.add('ring', { x: STALL[0], y: this.yAt(STALL[0], STALL[1]) + 0.15, z: STALL[1], scale: 2.4, color: 0xb8ff9e, owner: this.group });
    this.cloudRing = inst.add('ring', { x: this.cx, y: this.cy, z: this.cz, scale: 3.4, color: 0xb8ff9e, owner: this.group });
    this.freshRing = inst.add('ring', { x: CX, y: this.baseY + 0.15, z: CZ, scale: 3.6, color: 0xffd23f, owner: this.group, visible: false });
    this.buildCloud();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#d8ffb8;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(false); });
  }

  private yAt(x: number, z: number): number {
    try { const y = this.game.city?.heightAt(x, z); if (typeof y === 'number' && Number.isFinite(y)) return y; } catch { /* flat */ }
    return this.baseY;
  }

  private build() {
    props.add(this.group, 'stall', { x: STALL[0], z: STALL[1], rotY: 2.6, text: 'SPORE TRAIL', color: 0x7fc24a });
    props.add(this.group, 'lamp', { x: -352, z: -1488, color: 0xd8ffb8 });
    props.add(this.group, 'floodlight', { x: -350, z: -1476, rotY: Math.PI, color: 0xb8ff9e });
    props.add(this.group, 'crates', { x: -362, z: -1478, rotY: -0.4, color: 0x9c7a52 });
    props.add(this.group, 'bench', { x: -358, z: -1478, rotY: 0.3, color: 0x8a5a3a });
    try {
      this.keeper = new CharacterModel(MODELS.man);
      this.keeper.applyLook(randomLook('worker', false, () => 0.37));
      this.keeper.object.position.set(STALL[0] + 1.8, this.yAt(STALL[0] + 1.8, STALL[1] - 1), STALL[1] - 1);
      this.keeper.object.rotation.y = -2.2;
      this.keeper.whenReady.then(() => this.keeper?.play('idle', 0)).catch(() => {});
      this.group.add(this.keeper.object);
    } catch { this.keeper = null; }
  }

  private buildCloud() {
    this.posArr = new Float32Array(N * 3);
    for (let i = 0; i < N; i++) {
      const a = Math.random() * Math.PI * 2, r = Math.sqrt(Math.random()) * 3.1;
      this.seedX[i] = Math.cos(a) * r;
      this.seedZ[i] = Math.sin(a) * r;
      this.seedY[i] = 0.5 + Math.random() * 1.9;
      this.seedP[i] = Math.random() * Math.PI * 2;
    }
    this.pointsGeo = new THREE.BufferGeometry();
    this.pointsGeo.setAttribute('position', new THREE.BufferAttribute(this.posArr, 3).setUsage(THREE.DynamicDrawUsage));
    this.pointsMat = new THREE.PointsMaterial({
      color: SPORE, size: 0.34, transparent: true, opacity: 0.85,
      depthWrite: false, blending: THREE.AdditiveBlending, sizeAttenuation: true,
    });
    this.points = new THREE.Points(this.pointsGeo, this.pointsMat);
    this.points.frustumCulled = false;
    this.points.renderOrder = 3;
    this.group.add(this.points);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private open(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= OPEN_H && h < CLOSE_H;
  }

  start() {
    if (this.running) return;
    if (!this.open()) { this.game.hud.toast('SPORE TRAIL CLOSED', `Opens ${OPEN_H}:00 - ${CLOSE_H}:00`); return; }
    if (!charge(this.game, PAY.petty, 'spore trail entry')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars needed`);
      return;
    }
    this.order = [0, 1, 2, 3];
    for (let i = this.order.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      const t = this.order[i]; this.order[i] = this.order[j]; this.order[j] = t;
    }
    this.dug = [false, false, false, false];
    this.wrongUntil = [0, 0, 0, 0];
    this.found = 0; this.staleDigs = 0; this.timeLeft = DURATION;
    this.cloudIdx = 0; this.resting = false; this.restT = 0;
    this.freshMound = -1; this.staleMound = -1;
    this.cx = STALL[0]; this.cz = STALL[1]; this.cy = this.yAt(this.cx, this.cz) + 1.6;
    for (let i = 0; i < CACHES.length; i++) this.mounds.setColorAt(i, _c.setHex(MOUND_UNDUG));
    this.freshRing.setVisible(false);
    this.running = true;
    this.game.bus.emit('mission', { kind: 'start', id: 'spore-trail', text: 'Spore trail: follow the cloud, dig where it rested' });
    this.game.hud.toast('SPORE TRAIL', `${keyHint('E', true)} to dig - follow the drifting cloud`);
    this.setHud('FOLLOW THE CLOUD - DIG WHERE IT RESTS');
  }

  stop(ok = false) {
    if (!this.running) return;
    this.running = false;
    this.freshMound = -1;
    this.freshRing.setVisible(false);
    this.setHud('');
    if (ok) {
      this.game.bus.emit('mission', { kind: 'pass', id: 'spore-trail' });
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'spore trail complete' });
      this.game.hud.toast('ALL 4 CACHES DUG', `+${PAY.job} dollars`);
      if (this.staleDigs === 0) {
        this.game.bus.emit('cash', { amount: PAY.score, reason: 'spore trail flawless' });
        this.game.hud.toast('NO STALE DIGS', `+${PAY.score} dollars bonus`);
      }
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'spore-trail' });
    }
  }

  private nextTarget(): number {
    for (let k = 0; k < CACHES.length; k++) {
      const i = this.order[(this.cloudIdx + k) % CACHES.length];
      if (!this.dug[i]) return i;
    }
    return this.order[0];
  }

  private dig(i: number) {
    if (!this.running || this.dug[i]) return;
    _pos.set(CACHES[i][0], this.yAt(CACHES[i][0], CACHES[i][1]) + 1, CACHES[i][1]);
    (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/impactGeneric_light_000.ogg', { volume: 0.5, position: _pos });
    if (i === this.freshMound) {
      this.dug[i] = true;
      this.found++;
      this.mounds.setColorAt(i, _c.setHex(MOUND_DUG));
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'spore cache dug fresh' });
      this.freshMound = -1;
      this.freshRing.setVisible(false);
      this.game.hud.toast(`FRESH CACHE ${this.found}/4`, `+${PAY.petty} dollars - the cloud moved on`);
      if (this.found >= CACHES.length) { this.stop(true); return; }
      this.setHud('FOLLOW THE CLOUD - DIG WHERE IT RESTS');
    } else {
      // Stale (or never rested): the cache is cold - digging costs.
      this.staleDigs++;
      this.wrongUntil[i] = this.game.time + 1.5;
      this.mounds.setColorAt(i, _c.setHex(MOUND_WRONG));
      const lost = takeUpTo(this.game, PAY.petty, 'stale spore dig');
      this.game.hud.toast('STALE CLOUD', lost > 0 ? `-${lost} dollars - wait for the cloud to rest here` : 'Stale - wait for the cloud to rest here');
      this.setHud(`STALE DIG - FOLLOW THE CLOUD  ${this.found}/4`);
    }
  }

  private stepCloud(d: number, t: number) {
    if (this.resting) {
      this.restT -= d;
      if (this.restT <= 0) {
        this.resting = false;
        if (this.freshMound >= 0) {
          this.staleMound = this.freshMound;
          if (!this.dug[this.freshMound]) this.mounds.setColorAt(this.freshMound, _c.setHex(MOUND_UNDUG));
          this.freshMound = -1;
          this.freshRing.setVisible(false);
        }
        this.cloudIdx++;
      }
    } else {
      const target = this.nextTarget();
      const tx = CACHES[target][0], tz = CACHES[target][1];
      const dx = tx - this.cx, dz = tz - this.cz;
      const dist = Math.hypot(dx, dz);
      if (dist < 1.2) {
        this.cx = tx; this.cz = tz;
        this.resting = true; this.restT = this.running ? REST_S : 4;
        this.freshMound = target; this.staleMound = -1;
        this.cy = this.yAt(tx, tz) + 1.3;
        if (!this.dug[target]) this.mounds.setColorAt(target, _c.setHex(MOUND_FRESH));
        this.freshRing.set(CACHES[target][0], this.yAt(tx, tz) + 0.15, tz, 3.6);
        this.freshRing.setVisible(true);
        if (this.running) (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.4, position: _pos.set(tx, this.cy, tz) });
      } else {
        const ux = dx / dist, uz = dz / dist;
        // Wind: a slow cross-drift on top of the straight path.
        const sway = Math.sin(t * 0.7 + this.windA) * 0.55;
        const speed = this.running ? DRIFT_SPEED : 1.6;
        this.cx += (ux + (-uz * sway) * 0.5) * speed * d;
        this.cz += (uz + (ux * sway) * 0.5) * speed * d;
        this.cy += ((this.yAt(this.cx, this.cz) + 1.6) - this.cy) * Math.min(1, d * 2);
        this.windA += d * 0.11;
      }
    }
    if (this.resting) this.cy += Math.sin(t * 2.2) * d * 0.25;
    // Particles: tighten while resting, spread while drifting.
    const spread = this.resting ? 0.72 : 1 + Math.sin(t * 1.3) * 0.12;
    const arr = this.posArr;
    for (let i = 0; i < N; i++) {
      const ph = t * (1.6 + (i % 5) * 0.13) + this.seedP[i];
      arr[i * 3] = this.cx + this.seedX[i] * spread + Math.sin(ph) * 0.35;
      arr[i * 3 + 1] = this.cy + this.seedY[i] * spread + Math.sin(ph * 1.3) * 0.3;
      arr[i * 3 + 2] = this.cz + this.seedZ[i] * spread + Math.cos(ph) * 0.35;
    }
    this.pointsGeo.attributes.position.needsUpdate = true;
    this.cloudRing.set(this.cx, this.yAt(this.cx, this.cz) + 0.15, this.cz, this.resting ? 3.0 : 3.4);
    this.cloudRing.setColor(this.resting ? 0xffd23f : 0xb8ff9e);
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    if (dx * dx + dz * dz > NEAR * NEAR) { this.group.visible = false; this.setHud(''); return; }
    this.group.visible = true;
    const d = Math.min(dt, 0.05);
    const t = this.game.time;
    if (this.keeper && dx * dx + dz * dz < 120 * 120) this.keeper.update(d);

    this.stepCloud(d, t);

    const p = this.game.player?.position;
    if (!p || this.game.dead) { if (!this.running) this.setHud(''); return; }

    if (!this.running && this.open() && !this.game.player.vehicle) {
      const sx = p.x - STALL[0], sz = p.z - STALL[1];
      if (sx * sx + sz * sz < 36) {
        (this.game as any).interact?.offer({
          id: 'spore-trail-start', x: STALL[0], y: this.yAt(STALL[0], STALL[1]) + 1, z: STALL[1], r: 6, priority: 3,
          label: `Spore trail - ${PAY.petty} dollars entry, 4 minutes`,
          act: () => this.start(),
        });
      }
    }
    if (!this.running) return;
    this.game.frameBlips.push(this.blip);
    this.timeLeft -= d;
    if (this.timeLeft <= 0) { this.stop(false); return; }
    if (this.game.player.vehicle) {
      this.setHud(`SPORE TRAIL - ON FOOT ONLY  ${this.found}/4`);
      return;
    }
    for (let i = 0; i < CACHES.length; i++) {
      if (this.dug[i]) continue;
      const mx = p.x - CACHES[i][0], mz = p.z - CACHES[i][1];
      if (mx * mx + mz * mz < DIG_R * DIG_R) {
        const fresh = i === this.freshMound;
        (this.game as any).interact?.offer({
          id: `spore-trail-dig-${i}`, x: CACHES[i][0], y: this.yAt(CACHES[i][0], CACHES[i][1]) + 1, z: CACHES[i][1],
          r: DIG_R, priority: 6, hold: 0.8,
          label: fresh ? `Dig fresh cache ${this.found + 1}/4 - +${PAY.petty} dollars` : `Dig cache - stale cloud, costs ${PAY.petty} dollars`,
          act: () => this.dig(i),
        });
      }
    }
    const mm = Math.floor(this.timeLeft / 60), ss = Math.floor(this.timeLeft % 60);
    if (this.freshMound >= 0) {
      this.setHud(`CLOUD RESTING - DIG NOW  ${this.found}/4  ${mm}:${String(ss).padStart(2, '0')}`);
    } else {
      this.setHud(`FOLLOW THE CLOUD  ${this.found}/4  ${mm}:${String(ss).padStart(2, '0')}`);
    }
    for (let i = 0; i < CACHES.length; i++) {
      if (!this.dug[i] && this.wrongUntil[i] > 0 && this.game.time > this.wrongUntil[i]) {
        this.wrongUntil[i] = 0;
        if (i !== this.freshMound) this.mounds.setColorAt(i, _c.setHex(MOUND_UNDUG));
      }
    }
  }

  busy(): boolean { return this.running; }

  debug() {
    return {
      active: this.running,
      visible: this.group.visible,
      found: this.found,
      staleDigs: this.staleDigs,
      timeLeft: Math.round(this.timeLeft),
      freshMound: this.freshMound,
      staleMound: this.staleMound,
      resting: this.resting,
      cloud: { x: Math.round(this.cx), z: Math.round(this.cz) },
      open: this.open(),
    };
  }

  dispose() {
    this.disposed = true;
    this.running = false;
    this.game.gfx.scene.remove(this.group);
    this.pointsGeo.dispose();
    this.pointsMat.dispose();
    this.mounds.dispose();
    this.stallRing.remove();
    this.cloudRing.remove();
    this.freshRing.remove();
    this.hud?.remove();
    delete (this.game as any).sporeTrail;
  }
}

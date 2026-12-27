/**
 * S1046/S1534/S2415 - Donut Derby: slide the shrinking circle, dodge the tow.
 * Evening lot at (28, -560), 17:00-23:00. In your own car near the ring,
 * start a 3-minute derby: slide full 360-degree donuts on a ring that
 * shrinks 12 m -> 8 m -> 5 m -> 3 m as donuts bank, and also by 2 m every
 * 30 s (floor 3 m) so late donuts must be tighter. A slide that holds the
 * ring in the band without touching the kerb (the cone line) pays PAY.job
 * scaled by tightness (12 / radius, so tighter pays more); a wide slide
 * costs 10 s and banks nothing, and banking the 4th still pays PAY.score.
 * A last-ring donut whose worst deviation is under 0.3 m pays double.
 * The tow truck circles closer as the ring shrinks and feints - swerves
 * at you, then flees - a hit costs 10 seconds. Donuts while wanted pay
 * +25%. One ring, one tow truck, one blip.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';
import { inst, type InstHandle } from '../render/SharedInst';import { prop } from '../render/PropInst';

import { mats } from '../render/Mats';
import { PAY } from './Bank';
import { BeltGround } from '../world/BeltGround';

const CX = 28, CZ = -560;
const NEAR = 260;
const RADII = [12, 8, 5, 3];  // the circle shrinks with every banked donut
const KERB_MARGIN = 1.2;       // kerb (cone line) sits this far outside the clean band
const TOW_GAP = 6;             // tow truck orbits this far outside the current ring
const SLIP_MIN = 0.1;         // below this the car is tracing, not sliding
const WIDE_PENALTY = 10;       // seconds lost on a wide slide
const DURATION = 180;
const GOAL = 4;
const HIT_R = 4.5;
const HIT_COOLDOWN = 5;

interface ParticlesLike { emit(type: string, pos: THREE.Vector3, o?: Record<string, unknown>): void }

export class DonutDerby implements System {
  static anchor = { x: CX, z: CZ, r: 100 };
  static spot = [69, 2, -559, 28, 2, -562];
  private belt: BeltGround | null = null;
  private group = new THREE.Group();
  private ring!: InstHandle;
  private cones: InstHandle[] = [];
  private blip: Blip = { x: CX, z: CZ, color: '#ff8a3d', size: 10 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private timeLeft = 0;
  private donuts = 0;
  private stage = 0;        // index into RADII
  private angle = 0;        // accumulated |dyaw| in current donut
  private maxDev = 0;       // worst |dist - ideal| in current donut
  private prevYaw = 0;
  private points = 0;       // banked angle points
  private hits = 0;
  private hitCd = 0;
  private kerbTouches = 0;
  private wideSlides = 0;
  private radiusAcc = 0;    // 1 Hz radius check accumulator
  private checkedDist = 0;  // last 1 Hz radius snapshot
  private checkedDev = 0;
  private elapsed = 0;      // seconds into the current run
  private shrinkSteps = 0;  // -2 m per 30 s elapsed
  private lastDouble = false;
  private feintPhase = 0;   // 0 orbit, 1 swerve at player, 2 flee away
  private feintT = 0;       // seconds left in the current feint phase
  private feintCd = 3;      // seconds until the next feint
  private feints = 0;
  private tow: Vehicle | null = null;
  private towAngle = 0;
  private starter: Vehicle | null = null;
  private smokeT = 0;
  private best = 0;
  private tmpPos = new THREE.Vector3();

  constructor(private game: Game) {
    (game as any).donutDerby = this;
    this.group.name = 'donut-derby';
    this.game.gfx.scene.add(this.group);
    try { this.best = Math.max(0, Number(JSON.parse(localStorage.getItem('havocbay-donut-derby') ?? '{}').best) || 0); } catch { /* first run */ }
    this.buildDressing();
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: RADII[0], color: 0xff8a3d, owner: this.group });
    for (let i = 0; i < 10; i++) {
      const a = (i / 10) * Math.PI * 2;
      this.cones.push(inst.add(prop('cone'), { x: CX + Math.cos(a) * this.kerbR(), y: 0, z: CZ + Math.sin(a) * this.kerbR(), owner: this.group }));
    }
    this.placeKerb();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffb066;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.end(false, 'Down on the lot - derby over'); });
    this.spawnStarter();
    this.buildDonutIdea();
    this.belt = new BeltGround(game.gfx.scene, { name: 'DONUT DERBY', x0: -2, x1: 58, z0: -584, z1: -541, gate: ['e', -562.5], path: [[90, -562.5], [90, -530.5], [116, -530.5], [116, -505.6]], floor: 'gravel', edge: 'fence', trees: [[-6, -582], [62, -582], [62, -543], [19, -588]], tree: 'round', people: [[56, -564, -1.5], [56, -561, 3.1], [57, -570, -1.3], [57, -555, 3.1]] });
  }

  private buildDonutIdea() {
    const gy = (() => { try { const v = this.game.city.heightAt(54, -569); return Number.isFinite(v) ? v : 0; } catch { return 0; } })();
    const parts: THREE.BufferGeometry[] = [];
    const paint = (g: THREE.BufferGeometry, hex: number) => {
      const o = g.index ? g.toNonIndexed() : g; if (o !== g) g.dispose();
      o.deleteAttribute('uv');
      const n = o.attributes.position.count, a = new Float32Array(n * 3), c = new THREE.Color(hex);
      for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
      o.setAttribute('color', new THREE.BufferAttribute(a, 3)); parts.push(o);
    };
    paint(new THREE.CylinderGeometry(0.9, 1.05, 0.35, 12).translate(54, gy + 0.18, -569), 0x8a8578);
    const east = (g: THREE.BufferGeometry, dx: number) => g.rotateY(Math.PI / 2).translate(54 + dx, gy + 1.45, -569); // faces the entrance
    paint(east(new THREE.TorusGeometry(0.85, 0.36, 14, 36), 0), 0xc98a4b);
    paint(east(new THREE.TorusGeometry(0.85, 0.35, 14, 36).scale(1, 1, 0.85), 0.1), 0xff9ec4);
    const crumbs = [0xff5a3a, 0x2fb6ff, 0xffe23f, 0x3cdc5a, 0xb07aff];
    for (let i = 0; i < 26; i++) {
      const a = i * 2.4, r = 0.85 + Math.sin(i * 1.7) * 0.2, h = Math.sqrt(0.35 * 0.35 - (r - 0.85) ** 2) * 0.85;
      paint(east(new THREE.CapsuleGeometry(0.03, 0.1, 3, 6).rotateZ(i * 1.3).translate(Math.cos(a) * r, Math.sin(a) * r, h), 0.1), crumbs[i % crumbs.length]);
    }
    const geo = mergeGeometries(parts, false); parts.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.8 }));
    mesh.name = 'donut-derby-donut'; mesh.castShadow = false; mesh.receiveShadow = true; mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
  }

  private buildDressing() {
    const blocks: THREE.BufferGeometry[] = [];
    const posts: THREE.BufferGeometry[] = [];
    const add = (list: THREE.BufferGeometry[], x: number, y: number, z: number, w: number, h: number, d: number, ry = 0) => {
      const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
      if (ry) g.rotateY(ry);
      g.translate(x, y, z);
      list.push(g);
    };
    // Tyre-wall barriers on the lot corners, banner posts across the top.
    add(blocks, CX - 22, 0.5, CZ - 18, 5, 1, 1, 0.2);
    add(blocks, CX + 22, 0.5, CZ + 18, 5, 1, 1, -0.15);
    add(blocks, CX - 22, 0.6, CZ + 18, 2.2, 1.2, 2.2, 0.3);
    add(blocks, CX + 22, 0.6, CZ - 18, 2.2, 1.2, 2.2, -0.25);
    add(blocks, CX - 22, 2.6, CZ - 6, 0.5, 5.2, 0.5);
    add(blocks, CX + 22, 2.6, CZ - 6, 0.5, 5.2, 0.5);
    add(posts, CX, 5.4, CZ - 6, 44, 0.6, 0.6);
    const mk = (parts: THREE.BufferGeometry[], mat: THREE.Material, name: string) => {
      const geo = mergeGeometries(parts, false);
      parts.forEach((g) => g.dispose());
      if (!geo) return;
      const mesh = new THREE.Mesh(geo, mat);
      mesh.name = name; mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    };
    mk(blocks, mats.std({ color: 0x3a3f47, roughness: 0.85 }), 'donut-blocks');
    mk(posts, mats.std({ color: 0xff8a3d, roughness: 0.6, emissive: 0xff5500, emissiveIntensity: 0.7 }), 'donut-banner');
  }

  private open(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= 17 && h < 23;
  }

  private wantedLevel(): number {
    try { return this.game.wanted.level | 0; } catch { return 0; }
  }

  private ideal(): number { return Math.max(3, (RADII[this.stage] ?? RADII[0]) - this.shrinkSteps * 2); }
  private band(): number { return Math.max(1.1, this.ideal() * 0.25); }  // clean band: 3.0, 2.0, 1.25, 1.1
  private kerbR(): number { return this.ideal() + this.band() + KERB_MARGIN; }
  private towR(): number { return this.ideal() + TOW_GAP; }  // circles closer as the ring shrinks

  private placeKerb() {
    const r = this.kerbR();
    for (let i = 0; i < this.cones.length; i++) {
      const a = (i / this.cones.length) * Math.PI * 2;
      this.cones[i].setTRS(CX + Math.cos(a) * r, 0, CZ + Math.sin(a) * r, 1, 1, 1);
    }
  }

  private resetLap() { this.angle = 0; this.maxDev = 0; }

  // 1 Hz radius check: snapshot the player's distance / deviation for this
  // stage and void a lap that is far outside the kerb (the per-frame kerb
  // check catches the crossing itself, this catches a lap left stranded).
  private radiusCheck(dist: number, ideal: number) {
    this.checkedDist = dist;
    this.checkedDev = Math.abs(dist - ideal);
    if (this.angle > 0 && dist > this.kerbR() + 2) this.resetLap();
  }

  private towKind(): string {
    if ('truck' in VEHICLE_SPECS) return 'truck';
    if ('van' in VEHICLE_SPECS) return 'van';
    return 'sedan';
  }

  private spawnStarter() {
    try {
      if (!('muscle' in VEHICLE_SPECS)) return;
      const v = this.game.spawnVehicle('muscle', new THREE.Vector3(CX + 24, 0.9, CZ + 4), -Math.PI / 2, 0xd8121f);
      v.input.handbrake = true;
      this.starter = v;
    } catch { /* lot still works with any car */ }
  }

  private start() {
    if (this.active || this.disposed || !this.open()) return;
    const v = this.game.player.vehicle;
    if (!v || v.destroyed || this.game.dead) { this.game.hud.toast('DONUT DERBY', 'Get in a car first'); return; }
    const dx = this.game.player.position.x - CX, dz = this.game.player.position.z - CZ;
    if (dx * dx + dz * dz > 26 * 26) { this.game.hud.toast('DONUT DERBY', 'Pull into the lot first'); return; }
    this.active = true;
    this.timeLeft = DURATION; this.donuts = 0; this.stage = 0; this.resetLap();
    this.points = 0; this.hits = 0; this.hitCd = 0; this.kerbTouches = 0; this.wideSlides = 0;
    this.elapsed = 0; this.shrinkSteps = 0; this.lastDouble = false;
    this.radiusAcc = 0; this.checkedDist = 0; this.checkedDev = 0; this.prevYaw = v.yaw;
    this.placeKerb();
    this.spawnTow();
    this.game.bus.emit('mission', { kind: 'start', id: 'donut-derby', text: '4 donuts in 3 minutes - ring shrinks 12m to 3m, and -2m every 30s' });
    this.game.hud.toast('DONUT DERBY', 'Slide the ring - it shrinks each donut and every 30s, tighter pays more');
  }

  private spawnTow() {
    this.clearTow();
    try {
      const v = this.game.spawnVehicle(this.towKind(), new THREE.Vector3(CX + this.towR(), 0.9, CZ), Math.PI / 2, 0x2a6fd8);
      v.driver = 'ai';
      this.tow = v;
      this.towAngle = 0;
      this.feintPhase = 0; this.feintT = 0; this.feintCd = 3; this.feints = 0;
      this.game.hud.toast('TOW TRUCK INBOUND', 'It circles the lot and feints at you - a hit costs 10 seconds');
    } catch { /* no tow this run */ }
  }

  private clearTow() {
    const t = this.tow;
    this.tow = null;
    if (t && !t.destroyed && this.game.player.vehicle !== t) { try { this.game.removeVehicle(t); } catch { /* gone */ } }
  }

  private clearStarter() {
    const s = this.starter;
    this.starter = null;
    if (s && !s.destroyed && this.game.player.vehicle !== s) { try { this.game.removeVehicle(s); } catch { /* gone */ } }
  }

  private end(won: boolean, why: string) {
    if (!this.active) return;
    this.active = false;
    this.stage = 0; this.elapsed = 0; this.shrinkSteps = 0; this.feintPhase = 0; this.feintT = 0;
    this.resetLap(); this.placeKerb();
    this.setHud('');
    this.clearTow();
    if (won) {
      this.game.bus.emit('cash', { amount: PAY.score, reason: 'donut derby finish' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'donut-derby' });
      this.game.hud.toast('DONUT DERBY WON', `4 donuts banked - +${PAY.score} dollars`);
      if (this.donuts > this.best) { this.best = this.donuts; try { localStorage.setItem('havocbay-donut-derby', JSON.stringify({ best: this.best })); } catch { /* private mode */ } }
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'donut-derby' });
      this.game.hud.toast('DERBY OVER', why);
    }
  }

  private bankDonut() {
    const ideal = this.ideal();
    if (this.maxDev > this.band()) {
      // Wide slide: the ring was held, but not tight enough - no pay, 10 s lost.
      this.wideSlides++;
      this.timeLeft = Math.max(0, this.timeLeft - WIDE_PENALTY);
      this.game.hud.toast('WIDE SLIDE', `-${WIDE_PENALTY}s - stay on the ${ideal}m ring`);
      this.resetLap();
      return;
    }
    this.donuts++;
    let pay = Math.round(PAY.job * (RADII[0] / ideal));  // tightness: 120, 180, 288, 480
    if (this.wantedLevel() > 0) pay = Math.round(pay * 1.25);
    const lastRing = this.stage >= GOAL - 1;
    const precise = lastRing && this.maxDev < 0.3;
    this.lastDouble = precise;
    if (precise) pay *= 2;  // under 0.3 m off the ideal on the last ring pays double
    this.game.bus.emit('cash', { amount: pay, reason: `donut ${ideal}m${precise ? ' precision double' : ''}` });
    const last = this.donuts >= GOAL;
    this.game.hud.toast(precise ? 'PRECISION DOUBLE!' : last ? 'FINAL DONUT!' : `DONUT ${this.donuts}/4 - ${ideal}m`, `+${pay} dollars${precise ? ' - under 0.3m on the last ring' : this.wantedLevel() > 0 ? ' - wanted bonus' : ''}`);
    if (last) { this.end(true, ''); return; }
    this.stage = Math.min(this.donuts, GOAL - 1);
    this.resetLap();
    this.placeKerb();
    this.game.hud.toast('RING SHRINKS', `Next donut: ${this.ideal()}m - tow closing in`);
  }

  private onKerb() {
    if (this.angle < 0.5) return;  // not a slide yet - just driving out
    this.kerbTouches++;
    try { this.game.shake += 0.3; } catch { /* optional */ }
    this.game.hud.toast('KERB TOUCH', `Lap void - hold the ${this.ideal()}m ring`);
    this.resetLap();
  }

  private driveTow(dt: number) {
    const t = this.tow;
    if (!t || t.destroyed) { this.tow = null; return; }
    const v = this.game.player.vehicle;
    const vOk = !!v && !v.destroyed;
    const playerNear = vOk && Math.hypot(v.position.x - CX, v.position.z - CZ) < this.towR() + 12;
    // Feint state machine: orbit, then swerve at the player, then flee to
    // the far side of the orbit. A full-throttle ring line walks into the
    // swerve; dodging in or out breaks it.
    if (this.feintPhase === 0) {
      this.feintCd -= dt;
      if (this.feintCd <= 0 && playerNear) {
        this.feintPhase = 1; this.feintT = 1.4; this.feints++;
        this.game.hud.toast('TOW FEINT!', 'Dodge - it is coming for you');
      }
    } else {
      this.feintT -= dt;
      if (this.feintT <= 0) {
        if (this.feintPhase === 1) { this.feintPhase = 2; this.feintT = 1.6; }
        else { this.feintPhase = 0; this.feintCd = 4 + Math.random() * 3; }
      }
    }
    let tx: number, tz: number;
    if (this.feintPhase === 1 && vOk) {
      // Swerve straight at the player, clamped to just outside the orbit.
      tx = v.position.x; tz = v.position.z;
      const dx = tx - CX, dz = tz - CZ, d = Math.hypot(dx, dz), maxR = this.towR() + 5;
      if (d > maxR) { tx = CX + (dx / d) * maxR; tz = CZ + (dz / d) * maxR; }
    } else if (this.feintPhase === 2) {
      // Flee to the point of the orbit opposite the player.
      const pa = vOk ? Math.atan2(v.position.x - CX, v.position.z - CZ) : this.towAngle + Math.PI;
      const a = pa + Math.PI;
      tx = CX + Math.sin(a) * (this.towR() + 3); tz = CZ + Math.cos(a) * (this.towR() + 3);
    } else {
      this.towAngle += dt * (0.22 + this.stage * 0.04);
      // Aim at a point a little ahead on the orbit so the truck actually circles.
      const want = this.towAngle + 0.7;
      tx = CX + Math.sin(want) * this.towR(); tz = CZ + Math.cos(want) * this.towR();
    }
    if (this.feintPhase !== 0) this.towAngle = Math.atan2(t.position.x - CX, t.position.z - CZ);
    const desired = Math.atan2(tx - t.position.x, tz - t.position.z);
    let diff = desired - t.yaw;
    while (diff > Math.PI) diff -= Math.PI * 2;
    while (diff < -Math.PI) diff += Math.PI * 2;
    t.input.steer = Math.max(-1, Math.min(1, -diff * 1.6));
    t.input.throttle = this.feintPhase === 1 ? 1 : this.feintPhase === 2 ? 0.9 : Math.hypot(tx - t.position.x, tz - t.position.z) < 3 ? 0.25 : 0.8;
    t.input.handbrake = false;
    if (vOk && this.hitCd <= 0) {
      const d2 = (v.position.x - t.position.x) ** 2 + (v.position.z - t.position.z) ** 2;
      if (d2 < HIT_R * HIT_R) {
        this.hits++;
        this.hitCd = HIT_COOLDOWN;
        this.timeLeft = Math.max(0, this.timeLeft - 10);
        this.resetLap();
        try { this.game.shake += 0.4; } catch { /* optional */ }
        this.game.hud.toast('TOW HIT!', '-10 seconds - back to the ring');
      }
    }
  }

  private smoke(v: Vehicle) {
    this.smokeT -= 1 / 60;
    if (this.smokeT > 0) return;
    this.smokeT = 0.07;
    const fx = this.game.feature<ParticlesLike>('Particles');
    if (!fx?.emit) return;
    try { this.tmpPos.copy(v.position).y = 0.3; fx.emit('tireSmoke', this.tmpPos, { intensity: 1 + v.slip }); } catch { /* particles optional */ }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  busy(): boolean { return this.active; }

  update(dt: number) {
    this.belt?.tick(this.game);
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near && !this.active) { this.setHud(''); return; } // idle + far: no work; a live derby still ticks

    const pulse = 1 + Math.sin(this.game.time * 4) * 0.03;
    this.ring.set(CX, 0.06, CZ, this.ideal() * pulse);
    this.ring.setColor(this.active ? 0xffd23f : (this.open() ? 0xff8a3d : 0x777777));
    if (this.open()) this.game.frameBlips.push(this.blip);

    if (!this.active) {
      const p = this.game.player.position;
      const pd = (p.x - CX) ** 2 + (p.z - CZ) ** 2;
      if (pd < 26 * 26 && !this.game.dead) {
        if (this.open()) {
          (this.game as any).interact?.offer({
            id: 'donut-derby', x: CX, y: 1, z: CZ, r: 26, priority: 3, vehicleOk: true,
            label: this.game.player.vehicle ? `Donut Derby - 12m to 3m, finish ${PAY.score} dollars` : 'Donut Derby - get in a car',
            act: () => this.start(),
          });
        } else this.setHud('DONUT DERBY lot - opens 17:00');
      } else this.setHud('');
      return;
    }

    this.timeLeft -= dt;
    this.hitCd = Math.max(0, this.hitCd - dt);
    this.elapsed += dt;
    const steps = Math.floor(this.elapsed / 30);
    if (steps !== this.shrinkSteps) {
      this.shrinkSteps = steps;
      this.resetLap();
      this.placeKerb();
      this.game.hud.toast('RING SHRINKS -2m', `Now the ${this.ideal()}m ring - spin it tight`);
    }
    const v = this.game.player.vehicle;
    if (!v || v.destroyed || this.game.dead) { this.end(false, 'Out of the car - derby over'); return; }
    const pp = v.position;
    const dist = Math.hypot(pp.x - CX, pp.z - CZ);
    const ideal = this.ideal();
    let dyaw = v.yaw - this.prevYaw;
    while (dyaw > Math.PI) dyaw -= Math.PI * 2;
    while (dyaw < -Math.PI) dyaw += Math.PI * 2;
    this.prevYaw = v.yaw;

    this.radiusAcc += dt;
    if (this.radiusAcc >= 1) { this.radiusAcc -= 1; this.radiusCheck(dist, ideal); }

    if (dist > this.kerbR() && this.angle > 0.5) {
      this.onKerb();  // crossed the cone kerb mid-slide: lap void
    } else if (dist <= this.kerbR() && Math.abs(v.speed) > 2 && v.slip > SLIP_MIN) {
      this.angle += Math.abs(dyaw);
      this.maxDev = Math.max(this.maxDev, Math.abs(dist - ideal));
      this.points += Math.round(Math.abs(dyaw) * 10);
      if (v.slip > 0.15) this.smoke(v);
      if (this.angle >= Math.PI * 2) {
        this.bankDonut();
        if (!this.active) return; // banked the 4th: end() already ran
      }
    } else if (dist > this.kerbR() + 2) {
      this.resetLap(); // left the lot: current lap is void
    }

    if (this.tow) this.driveTow(dt);
    const secs = Math.max(0, Math.ceil(this.timeLeft));
    this.setHud(`DONUT DERBY ${this.donuts}/${GOAL} - ${ideal}m ring - ${Math.round((this.angle / (Math.PI * 2)) * 100)}% - ${this.points} pts - ${secs}s${this.tow ? ` - TOW ${this.towR()}m` : ''}${this.feintPhase === 1 ? ' - TOW FEINT!' : ''}`);
    if (this.timeLeft <= 0) this.end(false, `Time up - ${this.donuts}/${GOAL} donuts`);
  }

  debug() {
    return {
      active: this.active,
      visible: this.group.visible,
      donuts: this.donuts,
      points: this.points,
      timeLeft: Math.max(0, Math.ceil(this.timeLeft)),
      open: this.open(),
      best: this.best,
      tow: !!this.tow,
      hits: this.hits,
      stage: this.stage,
      ideal: this.ideal(),
      band: this.band(),
      kerbR: this.kerbR(),
      towR: this.towR(),
      checkedDist: Math.round(this.checkedDist * 10) / 10,
      checkedDev: Math.round(this.checkedDev * 10) / 10,
      kerbTouches: this.kerbTouches,
      wideSlides: this.wideSlides,
      elapsed: Math.round(this.elapsed),
      shrinkSteps: this.shrinkSteps,
      feint: this.feintPhase,
      feints: this.feints,
      lastDouble: this.lastDouble,
      maxDev: Math.round(this.maxDev * 100) / 100,
    };
  }

  dispose() {
    this.belt?.dispose(); this.belt = null;
    this.disposed = true;
    this.active = false;
    this.clearTow();
    this.clearStarter();
    this.setHud('');
    this.hud?.remove();
    try { this.ring.remove(); for (const c of this.cones) c.remove(); } catch { /* already gone */ }
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    delete (this.game as any).donutDerby;
  }
}

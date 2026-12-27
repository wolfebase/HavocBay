// clearing: 24
/**
 * S2653 - Wind Kite Haul: the wind pulls, you steer the pull.
 * Flat plot at (-960, -2030), ground y 52.7, open 10:00-18:00.
 * Entry PAY.petty, 4 minutes. The kite hauls the sled downwind on its own;
 * A/D steers the line, holding E brakes. Brake into a gust or you overshoot
 * and the line goes slack (a slack line costs PAY.petty). Haul all 4 rings
 * for PAY.job; haul all 4 in wind above 6 m/s for PAY.score.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge, takeUpTo } from '../core/Wallet';
import { keyHintCap } from '../ui/KeyHint';

const CX = -960, CZ = -2030, GY_FALLBACK = 52.7, NEAR = 300, RUN_TIME = 240;
const RING_DIST = [18, 36, 54, 72];
const RING_OFF = [-4, 4, -4, 4];
const _m = new THREE.Matrix4();
const _c = new THREE.Color();
const _v1 = new THREE.Vector3();
const _v2 = new THREE.Vector3();
const _q = new THREE.Quaternion();
const _up = new THREE.Vector3(0, 1, 0);
const _pos = new THREE.Vector3();

function angDiff(a: number, b: number): number {
  let d = a - b;
  while (d > Math.PI) d -= Math.PI * 2;
  while (d < -Math.PI) d += Math.PI * 2;
  return d;
}

export class WindKiteHaul implements System {
  static anchor = { x: CX, z: CZ, r: 90 };
  private group = new THREE.Group();
  private sled!: THREE.Group;
  private kite!: THREE.Group;
  private line!: THREE.Mesh;
  private rings!: InstBatch;
  private geos: THREE.BufferGeometry[] = [];
  private stripMat = mats.unique({ color: 0xffe9a0, emissive: 0xffaa22, emissiveIntensity: 0.8 });
  private gy = GY_FALLBACK;
  private disposed = false;
  private running = false;
  private open0 = 10;
  private open1 = 18;
  // run state (local to group: x,z; heading in xz where dir = (cos, sin))
  private sx = 0;
  private sz = 0;
  private heading = 0;
  private speed = 0;
  private steer = 0;
  private course = 0;
  private ringX: number[] = []; private ringZ: number[] = [];
  private idx = 0; private windKept = 0; private slackPaid = false;
  private slackT = 0; private runLeft = RUN_TIME;
  private windAcc = 0; private windSpeed = 6; private windAngle = 0;
  private brakePulse = 0; private lastHud = '';
  private hud: HTMLDivElement | null = null;
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 9 };

  constructor(private game: Game) {
    (game as any).windKiteHaul = this;
    try { const y = game.city.heightAt(CX, CZ); if (Number.isFinite(y)) this.gy = y; } catch { /* flat fallback */ }
    this.group.name = 'wind-kite-haul';
    this.group.position.set(CX, this.gy, CZ);
    game.gfx.scene.add(this.group);
    this.build();
    this.rings = inst.batch('ring', 4, { owner: this.group, base: new THREE.Matrix4().makeScale(2.2, 2.2, 2.2) });
    this.sampleWind();
    this.setCourse(this.windAngle);
    this.paintRings();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffe9a0;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'wind-kite-haul', name: 'WIND KITE HAUL', glyph: 'K', bg: '#b8860b',
        rows: () => [
          { t: 'Wind Kite Haul', s: this.running ? `${this.idx}/4 rings - wind ${this.windSpeed.toFixed(1)} m/s` : this.open() ? `Open 10:00-18:00 - entry ${PAY.petty} dollars` : 'Closed - opens 10:00', c: '#ffd23f' },
          { t: 'Start a haul', s: `4 rings pays ${PAY.job} dollars, all above 6 m/s pays ${PAY.score} dollars`, act: () => this.start() },
        ],
      });
    } catch { /* phone optional */ }
    game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
  }

  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= this.open0 && h < this.open1; }
  busy(): boolean { return this.running; }

  private build() {
    const sand: THREE.BufferGeometry[] = []; const wood: THREE.BufferGeometry[] = []; const dark: THREE.BufferGeometry[] = [];
    const box = (arr: THREE.BufferGeometry[], x: number, y: number, z: number, w: number, h: number, d: number) => {
      const g = new THREE.BoxGeometry(w, h, d).toNonIndexed(); g.translate(x, y, z); arr.push(g);
    };
    box(sand, 0, -0.1, 0, 110, 0.2, 70);                       // wind pad
    box(sand, -6, 0.02, -6, 16, 0.04, 12);                      // gantry apron
    for (let i = -2; i <= 2; i++) {                              // fence posts down both flanks
      box(wood, -34 + i * 2, 0.7, -16, 0.22, 1.4, 0.22);
      box(wood, -34 + i * 2, 0.7, 16, 0.22, 1.4, 0.22);
    }
    box(dark, -6, 0.5, -9, 3, 1, 1.4);                           // winch block under gantry
    const mk = (arr: THREE.BufferGeometry[], mat: THREE.Material) => {
      if (!arr.length) return;
      const geo = mergeGeometries(arr, false); arr.forEach((g) => g.dispose());
      if (!geo) return;
      this.geos.push(geo);
      const mesh = new THREE.Mesh(geo, mat);
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    };
    mk(sand, mats.std({ color: 0xc9b48a, roughness: 1 }));
    mk(wood, mats.look('wood'));
    mk(dark, mats.std({ color: 0x3a3f46, roughness: 0.7, metalness: 0.4 }));
    // sled: runners, deck, backrest, mast, emissive tension strip
    this.sled = new THREE.Group(); this.sled.name = 'kite-sled'; this.group.add(this.sled);
    const sParts: THREE.BufferGeometry[] = [];
    const sbox = (x: number, y: number, z: number, w: number, h: number, d: number) => {
      const g = new THREE.BoxGeometry(w, h, d).toNonIndexed(); g.translate(x, y, z); sParts.push(g);
    };
    sbox(0, 0.28, -1.1, 0.22, 0.22, 4.6); sbox(0, 0.28, 1.1, 0.22, 0.22, 4.6);   // runners along z (sled faces +z locally)
    sbox(0, 0.55, 0, 1.7, 0.14, 3.6);                                         // deck
    sbox(0, 1.1, -1.7, 1.7, 1.1, 0.14);                                        // backrest
    sbox(0, 1.5, 0, 0.14, 2.6, 0.14);                                          // mast
    const sGeo = mergeGeometries(sParts, false); sParts.forEach((g) => g.dispose());
    if (sGeo) {
      this.geos.push(sGeo);
      const m = new THREE.Mesh(sGeo, mats.look('wood')); m.castShadow = false; this.sled.add(m);
    }
    const stripGeo = new THREE.BoxGeometry(1.72, 0.1, 0.18).toNonIndexed(); this.geos.push(stripGeo);
    const strip = new THREE.Mesh(stripGeo, this.stripMat); strip.position.set(0, 0.64, 0); this.sled.add(strip);
    // kite: diamond sail from two angled planes + spine, tail bows, bridle
    this.kite = new THREE.Group(); this.kite.name = 'haul-kite'; this.group.add(this.kite);
    const sail: THREE.BufferGeometry[] = [];
    const p1 = new THREE.PlaneGeometry(5.4, 2.6).toNonIndexed(); p1.rotateX(-Math.PI / 2.35); p1.translate(0, 0.4, 0.7); sail.push(p1);
    const p2 = new THREE.PlaneGeometry(5.4, 2.6).toNonIndexed(); p2.rotateX(Math.PI / 2.35); p2.translate(0, -0.4, 0.7); sail.push(p2);
    const spine = new THREE.BoxGeometry(0.16, 0.16, 4.2).toNonIndexed(); spine.translate(0, 0, 0.2); sail.push(spine);
    for (let i = 0; i < 4; i++) {
      const bow = new THREE.BoxGeometry(1.1 - i * 0.15, 0.08, 0.08).toNonIndexed();
      bow.rotateX(0.5); bow.translate(0, -1.1 - i * 0.75, 1.6 + i * 0.55); sail.push(bow);
    }
    const kGeo = mergeGeometries(sail, false); sail.forEach((g) => g.dispose());
    if (kGeo) {
      this.geos.push(kGeo);
      const m = new THREE.Mesh(kGeo, mats.std({ color: 0xffd23f, roughness: 0.7, side: THREE.DoubleSide }));
      m.castShadow = false; this.kite.add(m);
    }
    const bridle = new THREE.BoxGeometry(0.08, 0.08, 1.6).toNonIndexed(); this.geos.push(bridle);
    const bm = new THREE.Mesh(bridle, mats.std({ color: 0x222222, roughness: 0.6 }));
    bm.position.set(0, -0.4, -1.2); this.kite.add(bm);
    // line: unit cylinder, stretched between sled and kite every frame
    const lineGeo = new THREE.CylinderGeometry(0.035, 0.035, 1, 5); this.geos.push(lineGeo);
    this.line = new THREE.Mesh(lineGeo, mats.std({ color: 0xdddddd, roughness: 0.8 }));
    this.line.castShadow = false; this.group.add(this.line);
    props.add(this.group, 'gantry', { x: -6, z: -6, rotY: 0.3, text: 'WIND\nKITE', color: 0xffd23f });
    props.add(this.group, 'stall', { x: -12, z: -12, rotY: 0.4, text: 'KITE\nHAUL', color: 0xffd23f });
    props.add(this.group, 'lamp', { x: -9, z: -10 });
    props.add(this.group, 'floodlight', { x: 9, z: -12, rotY: 0.6 });
    props.add(this.group, 'crates', { x: 12, z: 12, rotY: 0.3, color: 0xffd23f });
    props.add(this.group, 'barrels', { x: 12, z: -9, rotY: 0.2, color: 0xffd23f });
    this.sled.position.set(0, 0, 0);
    this.kite.position.set(-4, 10, 0);
    this.updateLine(0, 0, -4, 10, 0);
  }

  private updateLine(sx: number, sz: number, kx: number, ky: number, kz: number) {
    _v1.set(sx, 0.7, sz); _v2.set(kx, ky, kz);
    const len = _v1.distanceTo(_v2);
    if (len < 0.01) return;
    _v2.sub(_v1).divideScalar(len);
    this.line.position.copy(_v1).addScaledVector(_v2, len * 0.5);
    this.line.scale.set(1, len, 1);
    _q.setFromUnitVectors(_up, _v2);
    this.line.quaternion.copy(_q);
  }

  private sampleWind() {
    let wx = 1.5, wz = 0.8;
    try {
      const w = (this.game as any).weather?.wind as THREE.Vector3 | undefined;
      if (w && Number.isFinite(w.x) && Number.isFinite(w.z)) { wx = w.x; wz = w.z; }
    } catch { /* weather optional */ }
    const base = Math.hypot(wx, wz);
    const gust = 0.72 + 0.28 * Math.sin(this.game.time * 0.37) * Math.sin(this.game.time * 1.13 + 1.7);
    this.windSpeed = Math.min(12.5, Math.max(2.5, 2.4 + base * 1.9 + (gust - 1) * 6));
    this.windAngle = Math.atan2(wz, wx);
  }

  private setCourse(dir: number) {
    this.course = dir;
    this.ringX = []; this.ringZ = [];
    const px = -Math.sin(dir), pz = Math.cos(dir);
    for (let i = 0; i < 4; i++) {
      this.ringX.push(Math.cos(dir) * RING_DIST[i] + px * RING_OFF[i]);
      this.ringZ.push(Math.sin(dir) * RING_DIST[i] + pz * RING_OFF[i]);
    }
  }

  private paintRings() {
    if (!this.rings) return;
    for (let i = 0; i < 4; i++) {
      if (i < this.idx) _m.makeScale(0, 0, 0);
      else _m.makeTranslation(this.ringX[i], 0.06, this.ringZ[i]);
      this.rings.setMatrixAt(i, _m);
      this.rings.setColorAt(i, _c.setHex(i === this.idx ? 0xffd23f : 0x39e6ff));
    }
  }

  private sound(path: string, volume: number) {
    (this.game as any).audio?.play(path, { volume, position: _pos.set(CX + this.sx, this.gy + 1, CZ + this.sz) });
  }

  start() {
    if (this.running || this.disposed || this.game.player.vehicle || this.game.dead || !this.open()) return;
    if (!charge(this.game, PAY.petty, 'wind kite haul entry')) { this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars needed`); return; }
    this.sampleWind();
    this.setCourse(this.windAngle);
    this.running = true;
    this.sx = 0; this.sz = 0; this.heading = this.course; this.speed = 0; this.steer = 0;
    this.idx = 0; this.windKept = 0; this.slackT = 0; this.slackPaid = false;
    this.runLeft = RUN_TIME; this.windAcc = 0; this.brakePulse = 0;
    this.paintRings();
    this.game.player.frozen = true;
    this.game.bus.emit('mission', { kind: 'start', id: 'wind-kite-haul', text: 'Steer the line downwind - brake into gusts' });
    this.game.hud.toast('WIND KITE HAUL', `${keyHintCap('A', false)} / ${keyHintCap('D', false)} steer - ${keyHintCap('E', true)} brake`);
    this.sound('/assets/audio/kenney-interface-sounds/bong_001.ogg', 0.5);
  }

  stop() {
    if (!this.running) { this.setHud(''); return; }
    this.running = false; this.speed = 0; this.slackT = 0; this.brakePulse = 0;
    try { this.game.player.frozen = false; this.game.player.velocity.set(0, 0, 0); } catch { /* player gone */ }
    this.game.player.position.set(CX - 6, this.gy, CZ - 6);
    this.sx = 0; this.sz = 0; this.heading = this.course;
    this.setCourse(this.windAngle); this.idx = 0; this.paintRings();
    this.setHud('');
  }

  private finish() {
    const clean = this.windKept === 4;
    const amount = clean ? PAY.score : PAY.job;
    this.game.bus.emit('cash', { amount, reason: clean ? 'wind kite haul, all rings above 6 m/s' : 'wind kite haul, four rings' });
    this.game.hud.toast(clean ? 'FULL WIND HAUL!' : 'HAUL DONE!', `+${amount} dollars - all 4 rings hauled`);
    this.game.bus.emit('mission', { kind: 'pass', id: 'wind-kite-haul' });
    this.sound('/assets/audio/kenney-interface-sounds/confirmation_002.ogg', 0.6);
    this.stop();
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { if (this.running) this.stop(); this.setHud(''); return; }
    const d = Math.min(dt, 0.05);
    if (!this.running) {
      this.setHud('');
      const p = this.game.player.position;
      if (this.open() && !this.game.dead && !this.game.player.vehicle && (p.x - (CX - 6)) ** 2 + (p.z - (CZ - 6)) ** 2 < 49) {
        (this.game as any).interact?.offer({
          id: 'wind-kite-haul-start', x: CX - 6, y: this.gy + 1, z: CZ - 6, r: 6, priority: 3,
          label: `Start Wind Kite Haul - ${PAY.petty} dollars entry`,
          act: () => this.start(),
        });
      }
      if (this.open()) this.game.frameBlips.push(this.blip);
      return;
    }
    // 10 Hz wind sample
    this.windAcc += d;
    if (this.windAcc >= 0.1) { this.windAcc = 0; this.sampleWind(); }
    if (this.brakePulse > 0) this.brakePulse -= d;
    const braking = this.game.input.down('KeyE') || this.brakePulse > 0;
    const steerIn = this.game.input.axis('KeyA', 'KeyD');
    this.steer += (steerIn - this.steer) * Math.min(1, d * 6);
    const pull = this.windAngle + this.steer * 0.85;
    this.heading += angDiff(pull, this.heading) * Math.min(1, d * 1.8);
    if (braking) this.speed = Math.max(0, this.speed - 7 * d);
    else this.speed += (this.windSpeed * 0.92 - this.speed) * Math.min(1, d * 0.9);
    this.speed = Math.max(0, Math.min(13, this.speed));
    this.sx += Math.cos(this.heading) * this.speed * d;
    this.sz += Math.sin(this.heading) * this.speed * d;
    // slack: steered away from the pull, or overshot the wind without braking
    const slack = Math.cos(this.heading - pull) < 0.3 || this.speed > this.windSpeed + 2.5;
    if (slack) {
      this.slackT += d;
      if (this.slackT > 1.2 && !this.slackPaid) {
        this.slackPaid = true;
        const lost = takeUpTo(this.game, PAY.petty, 'slack kite line');
        this.game.hud.toast('LINE GONE SLACK!', `-${lost} dollars - steer back into the wind`);
        this.sound('/assets/audio/kenney-interface-sounds/bong_001.ogg', 0.5);
      }
    } else { this.slackT = 0; this.slackPaid = false; }
    this.runLeft -= d;
    if (this.runLeft <= 0) {
      this.game.hud.toast('TIME UP', `${this.idx}/4 rings hauled - no payout`);
      this.game.bus.emit('mission', { kind: 'fail', id: 'wind-kite-haul' });
      this.stop(); return;
    }
    // kite + sled visuals
    const tension = Math.max(0, Math.min(1, this.speed / 6)) * (braking ? 1 : 1) * (slack ? Math.max(0, 1 - this.slackT) : 1);
    const kDist = 9 + tension * 6;
    const kx = this.sx - Math.cos(pull) * kDist;
    const kz = this.sz - Math.sin(pull) * kDist;
    const ky = 9 + tension * 7 - Math.min(4, this.slackT * 3) + Math.sin(this.game.time * 1.7) * 0.4;
    this.kite.position.set(kx, ky, kz);
    this.kite.rotation.y = -pull;
    this.kite.rotation.z = this.steer * 0.35;
    this.sled.position.set(this.sx, 0, this.sz);
    this.sled.rotation.y = -this.heading + Math.PI / 2;
    this.updateLine(this.sx, this.sz, kx, ky, kz);
    this.stripMat.emissiveIntensity = braking ? 2.2 : slack ? 0.4 : 0.8 + tension * 0.6;
    // player rides the sled
    try {
      this.game.player.position.set(CX + this.sx, this.gy + 0.1, CZ + this.sz);
      this.game.player.facing = -this.heading + Math.PI / 2;
    } catch { /* player gone */ }
    // ring haul
    const rx = this.ringX[this.idx], rz = this.ringZ[this.idx];
    if ((this.sx - rx) ** 2 + (this.sz - rz) ** 2 < 10.24) {
      if (this.windSpeed >= 6) this.windKept++;
      this.idx++;
      this.game.bus.emit('mission', { kind: 'checkpoint', id: 'wind-kite-haul', text: `Ring ${this.idx}/4 hauled` });
      this.game.hud.toast(`RING ${this.idx}/4`, this.windSpeed >= 6 ? `Wind ${this.windSpeed.toFixed(1)} m/s - kept above 6` : `Wind ${this.windSpeed.toFixed(1)} m/s - below 6, score lost`);
      this.sound('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', 0.55);
      this.paintRings();
      if (this.idx >= 4) { this.finish(); return; }
    }
    (this.game as any).interact?.offer({
      id: 'wind-kite-haul-brake', x: CX + this.sx, y: this.gy + 1, z: CZ + this.sz, r: 3, priority: 8, hold: 0.25,
      label: braking ? 'BRAKING - release in a lull' : 'Hold to brake - steer with A / D',
      act: () => { this.brakePulse = 0.3; },
    });
    const mins = Math.floor(Math.max(0, this.runLeft) / 60), secs = Math.floor(Math.max(0, this.runLeft) % 60);
    const state = slack ? 'LINE SLACK!' : braking ? 'BRAKING' : this.windSpeed > 9 ? 'GUST - BRAKE!' : 'WIND PULLING';
    this.setHud(`KITE HAUL ${this.idx}/4 - wind ${this.windSpeed.toFixed(1)} m/s - ${mins}:${String(secs).padStart(2, '0')} - ${state}`);
  }

  debug() {
    return { active: this.running, visible: this.group.visible, rings: this.idx, windKept: this.windKept, wind: Math.round(this.windSpeed * 10) / 10, windAngle: Math.round(this.windAngle * 100) / 100, speed: Math.round(this.speed * 10) / 10, slack: this.slackT > 0, runLeft: Math.max(0, Math.ceil(this.runLeft)), open: this.open() };
  }

  dispose() {
    this.disposed = true;
    if (this.running) { this.running = false; try { this.game.player.frozen = false; } catch { /* player gone */ } }
    this.game.gfx.scene.remove(this.group);
    for (const g of this.geos) g.dispose();
    this.stripMat.dispose();
    try { this.rings.dispose(); } catch { /* already gone */ }
    this.hud?.remove();
    delete (this.game as any).windKiteHaul;
  }
}

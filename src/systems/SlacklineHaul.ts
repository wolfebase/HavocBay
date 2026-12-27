// clearing: 24
/**
 * S2598 - Slackline Haul: carry the crate, keep your feet.
 * The slackline sags and sways with gusts, and the crate you carry tilts the
 * sway, so smooth small steps beat big strides. Flat forest plot at
 * (-920, -2210), ground y 74.7, open 09:00-17:00. Entry PAY.petty, 4 minutes:
 * A/D balances, W/S walks the line, 4 drops pays PAY.job, 4 drops with no fall
 * pays PAY.score; a fall costs PAY.petty.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge, takeUpTo } from '../core/Wallet';

const CX = -920, CZ = -2210, GY = 74.7, NEAR = 300, RUN_TIME = 240;
const HALF = 15; // line runs x -15 .. +15 (local)
const DROPS = [-10.5, -3.5, 3.5, 10.5];
const SEG = 16;
const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _e = new THREE.Euler();
const _p = new THREE.Vector3();
const _s = new THREE.Vector3();
const _c = new THREE.Color();

export class SlacklineHaul implements System {
  static anchor = { x: CX, z: CZ, r: 90 };
  private group = new THREE.Group();
  private lineGeo!: THREE.BufferGeometry;
  private linePos!: Float32Array;
  private crates!: InstBatch;
  private dropRings: InstHandle[] = [];
  private startRing!: InstHandle;
  private targetRing!: InstHandle;
  private geos: THREE.BufferGeometry[] = [];
  private disposed = false;
  private running = false;
  private pos = -14; // metres along the line
  private lean = 0; private leanV = 0;
  private drops = 0; private falls = 0;
  private timeLeft = 0;
  private balAcc = 0; private windAcc = 0;
  private windSpeed = 2.2;
  private dropFall: number[] = [-1, -1, -1, -1]; // -1 waiting, >=0 seconds since drop
  private lastHud = '';
  private hud: HTMLDivElement | null = null;
  private blip: Blip = { x: CX, z: CZ, color: '#ff9d3f', size: 9 };

  constructor(private game: Game) {
    (game as any).slacklineHaul = this;
    this.group.name = 'slackline-haul';
    this.group.position.set(CX, GY, CZ);
    this.game.gfx.scene.add(this.group);
    this.build();
    this.buildLine();
    this.crates = inst.batch('box', 5, { owner: this.group, color: 0xb07a3a });
    for (let i = 0; i < 5; i++) this.crates.handles[i].setVisible(false);
    for (let i = 0; i < DROPS.length; i++) {
      this.dropRings.push(inst.add('ring', { x: CX + DROPS[i], y: GY + 0.06, z: CZ, scale: 1.6, color: 0x8a8f96, owner: this.group }));
    }
    this.startRing = inst.add('ring', { x: CX - HALF, y: GY + 0.06, z: CZ, scale: 2, color: 0xffd23f, owner: this.group });
    this.targetRing = inst.add('ring', { x: CX + DROPS[0], y: GY + 0.06, z: CZ, scale: 1.8, color: 0xffd23f, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'slackline', name: 'SLACKLINE HAUL', glyph: 'S', bg: '#8a5a2a',
        rows: () => [
          { t: 'Slackline Haul', s: this.running ? `${this.drops}/4 drops - ${Math.ceil(this.timeLeft)}s left` : this.open() ? `Open 09:00-17:00 - entry ${PAY.petty} dollars` : 'Closed - opens 09:00', c: '#ffd23f' },
          { t: 'Start a run', s: `4 drops pays ${PAY.job} dollars, no fall pays ${PAY.score} dollars`, act: () => this.start() },
        ],
      });
    } catch { /* phone optional */ }
    game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
  }

  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= 9 && h < 17; }
  busy(): boolean { return this.running; }

  private lineY(x: number): number {
    const t = (x + HALF) / (HALF * 2);
    return GY + 3.3 - 0.9 * (1 - (2 * t - 1) * (2 * t - 1));
  }
  private swayZ(x: number, t: number): number {
    const u = (x + HALF) / (HALF * 2);
    return (0.25 + this.windSpeed * 0.06) * Math.sin(t * 0.9 + u * 2.4) * Math.sin(Math.PI * u);
  }

  private build() {
    const parts: THREE.BufferGeometry[] = [];
    const box = (x: number, y: number, z: number, w: number, h: number, d: number) => {
      const g = new THREE.BoxGeometry(w, h, d).toNonIndexed(); g.translate(x, y, z); parts.push(g);
    };
    for (const sx of [-1, 1]) { // anchor posts + crossarm + feet
      box(sx * HALF, 2.1, 0, 0.5, 4.2, 0.5);
      box(sx * HALF, 3.9, 0, 1.6, 0.3, 0.4);
      box(sx * HALF, 0.15, 0, 1.4, 0.3, 1.4);
    }
    for (const d of DROPS) box(d, 0.05, 0, 2.4, 0.1, 2.4); // drop pads
    box(30, 0.05, 12, 5, 0.1, 5); // stall apron
    const geo = mergeGeometries(parts, false);
    parts.forEach((p) => p.dispose());
    if (geo) {
      this.geos.push(geo);
      const mesh = new THREE.Mesh(geo, mats.std({ color: 0x6b7078, roughness: 0.6, metalness: 0.5 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    props.add(this.group, 'stall', { x: 30, z: 12, rotY: -0.4, text: 'SLACK\nLINE', color: 0xff9d3f });
    props.add(this.group, 'lamp', { x: 30, z: -16 });
    props.add(this.group, 'floodlight', { x: -30, z: -16, rotY: 0.6 });
    props.add(this.group, 'gantry', { x: -4, z: 10, rotY: 0, text: 'SLACKLINE HAUL' });
    props.add(this.group, 'crates', { x: 30, z: 12, rotY: 0.4, color: 0xff9d3f });
    props.add(this.group, 'cones', { x: -30, z: 12, rotY: 0.2 });
  }

  private buildLine() {
    this.linePos = new Float32Array((SEG + 1) * 3);
    this.lineGeo = new THREE.BufferGeometry();
    this.lineGeo.setAttribute('position', new THREE.BufferAttribute(this.linePos, 3));
    const line = new THREE.Line(this.lineGeo, mats.basic({ color: 0xffd23f }));
    line.frustumCulled = false;
    this.group.add(line);
    this.paintLine();
  }

  private paintLine() {
    const t = this.game.time;
    for (let i = 0; i <= SEG; i++) {
      const x = -HALF + (i / SEG) * HALF * 2;
      const o = i * 3;
      this.linePos[o] = x; this.linePos[o + 1] = this.lineY(x) - GY; this.linePos[o + 2] = this.swayZ(x, t);
    }
    this.lineGeo.attributes.position.needsUpdate = true;
  }

  private start() {
    if (this.running || this.disposed || !this.open()) return;
    if (this.game.player.vehicle || this.game.dead) return;
    if (!charge(this.game, PAY.petty, 'slackline haul entry')) { this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars needed`); return; }
    this.running = true; this.pos = -HALF + 1; this.lean = 0; this.leanV = 0;
    this.drops = 0; this.falls = 0; this.timeLeft = RUN_TIME;
    this.dropFall = [-1, -1, -1, -1]; this.balAcc = 0;
    for (let i = 0; i < 4; i++) this.crates.handles[i].setVisible(false);
    this.crates.handles[4].setVisible(true);
    this.paintRings();
    this.game.player.frozen = true;
    this.game.bus.emit('mission', { kind: 'start', id: 'slackline-haul', text: 'Walk the line - drop 4 crates' });
    this.game.hud.toast('SLACKLINE HAUL', 'A/D balances - W/S walks the line');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, GY + 1, CZ) });
  }

  stop() {
    if (!this.running) { this.setHud(''); return; }
    this.running = false; this.setHud('');
    try { this.game.player.frozen = false; this.game.player.velocity.set(0, 0, 0); } catch { /* player gone */ }
    this.crates.handles[4].setVisible(false);
    this.game.player.position.set(CX - HALF + 2, GY, CZ + 3);
  }

  private fall() {
    this.falls++;
    takeUpTo(this.game, PAY.petty, 'slackline fall');
    this.game.hud.toast('OFF THE LINE!', `-${PAY.petty} dollars - back to the start`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/failure_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX + this.pos, GY + 2, CZ) });
    this.pos = -HALF + 1; this.lean = 0; this.leanV = 0;
    this.game.bus.emit('mission', { kind: 'checkpoint', id: 'slackline-haul', text: `Fall ${this.falls} - no-fall bonus lost` });
  }

  private finish() {
    const clean = this.falls === 0;
    const amount = clean ? PAY.score : PAY.job;
    this.game.bus.emit('cash', { amount, reason: clean ? 'slackline haul, no fall' : 'slackline haul' });
    this.game.hud.toast(clean ? 'PERFECT HAUL' : 'HAUL DONE', `+${amount} dollars - 4 drops${clean ? ', no falls' : `, ${this.falls} fall${this.falls === 1 ? '' : 's'}`}`);
    this.game.bus.emit('mission', { kind: 'pass', id: 'slackline-haul' });
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.6, position: new THREE.Vector3(CX, GY + 1, CZ) });
    this.stop();
  }

  private paintRings() {
    for (let i = 0; i < DROPS.length; i++) {
      this.dropRings[i].set(CX + DROPS[i], GY + 0.06, CZ, 1.6);
      this.dropRings[i].setColor(i < this.drops ? 0x3cdc5a : i === this.drops && this.running ? 0xffd23f : 0x8a8f96);
    }
    if (this.drops < DROPS.length) this.targetRing.set(CX + DROPS[this.drops], GY + 0.06, CZ, 1.8);
    this.targetRing.setVisible(this.running && this.drops < DROPS.length);
  }

  private sampleWind() {
    const w: any = (this.game as any).weather;
    if (w?.wind && typeof w.wind.x === 'number' && typeof w.wind.z === 'number') this.windSpeed = Math.hypot(w.wind.x, w.wind.z);
    else this.windSpeed = 2.2 + 1.4 * Math.sin(this.game.time * 0.37) * Math.sin(this.game.time * 1.13 + 1.7);
  }

  private stepRun(d: number) {
    const inp = this.game.input;
    const bal = inp.stickX !== 0 ? inp.stickX : inp.axis('KeyA', 'KeyD');
    const walk = inp.stickY !== 0 ? inp.stickY : inp.axis('KeyS', 'KeyW');
    this.pos = Math.max(-HALF + 0.5, Math.min(HALF - 0.5, this.pos + walk * 2.2 * d));
    const t = this.game.time;
    const sway = Math.sin(t * 1.1) * (0.55 + this.windSpeed * 0.12) + Math.sin(t * 0.83) * 0.35 * (1 + this.drops * 0.25);
    this.leanV += (bal * 2.6 - this.lean * 5.5 - this.leanV * 1.6 + sway) * d;
    this.lean += this.leanV * d;
    // Balance check at 10 Hz (per spec): past 1 = off the line.
    this.balAcc += d;
    if (this.balAcc >= 0.1) {
      this.balAcc = 0;
      if (Math.abs(this.lean) > 1) { this.lean = 0; this.leanV = 0; this.fall(); }
    }
    // Hands-free drop when walking onto the next drop point.
    if (this.drops < DROPS.length && Math.abs(this.pos - DROPS[this.drops]) < 1.4) {
      this.dropFall[this.drops] = 0;
      this.crates.handles[this.drops].setVisible(true);
      this.drops++;
      this.game.bus.emit('mission', { kind: 'checkpoint', id: 'slackline-haul', text: `Crate ${this.drops}/4 dropped` });
      this.game.hud.toast(`CRATE ${this.drops}/4`, this.drops >= DROPS.length ? 'Haul complete!' : 'Next drop ahead');
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX + this.pos, GY + 2, CZ) });
      this.paintRings();
      if (this.drops >= DROPS.length) { this.finish(); return; }
    }
    // Player rides the line.
    const y = this.lineY(this.pos);
    this.game.player.position.set(CX + this.pos, y, CZ + this.swayZ(this.pos, t));
    this.game.player.facing = Math.PI / 2;
    this.game.player.velocity.set(0, 0, 0);
    // Carried crate: tilts with lean.
    _e.set(0, 0, -this.lean * 0.5); _q.setFromEuler(_e);
    _p.set(this.pos, y + 1.5 - GY, this.swayZ(this.pos, t)); _s.set(0.85, 0.85, 0.85);
    _m.compose(_p, _q, _s);
    this.crates.setMatrixAt(4, _m);
    // Falling crates.
    for (let i = 0; i < DROPS.length; i++) {
      if (this.dropFall[i] < 0) continue;
      this.dropFall[i] += d;
      const k = Math.min(1, this.dropFall[i] / 0.55);
      const y2 = this.lineY(DROPS[i]) + 0.4 - k * (this.lineY(DROPS[i]) - GY - 0.6);
      _e.set(0, DROPS[i] * 0.3, 0); _q.setFromEuler(_e);
      _p.set(DROPS[i] + Math.sin(t * 2 + i) * 0.1 * k, y2 - GY, this.swayZ(DROPS[i], t) * (1 - k));
      _s.set(0.85, 0.85, 0.85);
      _m.compose(_p, _q, _s);
      this.crates.setMatrixAt(i, _m);
      if (k >= 1) this.dropFall[i] = -2;
    }
    this.setHud(`SLACKLINE ${this.drops}/4 - ${Math.ceil(this.timeLeft)}s - ${Math.abs(this.lean) > 0.7 ? 'LEANING!' : 'steady'}`);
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
    this.windAcc += d;
    if (this.windAcc >= 1) { this.windAcc = 0; this.sampleWind(); }
    this.paintLine();
    if (this.running) {
      this.timeLeft -= d;
      if (this.timeLeft <= 0) {
        this.game.bus.emit('mission', { kind: 'fail', id: 'slackline-haul', text: 'Time ran out' });
        this.game.hud.toast('TIME UP', `${this.drops}/4 drops - run it again`);
        this.stop();
        return;
      }
      this.stepRun(d);
    } else {
      this.setHud('');
      const p = this.game.player.position;
      if (this.open() && !this.game.dead && !this.game.player.vehicle && (p.x - (CX + 30)) ** 2 + (p.z - (CZ + 12)) ** 2 < 49) {
        (this.game as any).interact?.offer({
          id: 'slackline-haul', x: CX + 30, y: GY + 1, z: CZ + 12, r: 6, priority: 3,
          label: `Start Slackline Haul - ${PAY.petty} dollars entry`,
          act: () => this.start(),
        });
      }
    }
    if (this.open()) this.game.frameBlips.push(this.blip);
  }

  debug() {
    return { active: this.running, visible: this.group.visible, drops: this.drops, falls: this.falls, lean: Math.round(this.lean * 100) / 100, open: this.open(), timeLeft: Math.ceil(Math.max(0, this.timeLeft)), wind: Math.round(this.windSpeed * 10) / 10 };
  }

  dispose() {
    this.disposed = true;
    if (this.running) { this.running = false; try { this.game.player.frozen = false; } catch { /* player gone */ } }
    this.game.gfx.scene.remove(this.group);
    for (const g of this.geos) g.dispose();
    if (this.lineGeo) this.lineGeo.dispose();
    try { this.crates.dispose(); for (const h of this.dropRings) h.remove(); this.startRing.remove(); this.targetRing.remove(); } catch { /* already gone */ }
    this.hud?.remove();
    delete (this.game as any).slacklineHaul;
  }
}

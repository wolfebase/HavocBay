/**
 * S586 - Rooftop Antenna Crew. A 4-minute antenna shift over the existing flat
 * roofs near the tower at (-123, 123): start at its stairwell, then work six
 * rooftop antennas in order. Hold to fix each one (2 s) for PAY.petty; fixing
 * all six completes the shift for PAY.gig in total. Falling more than 10 m
 * off a roof costs the most recent fix. Roofs come from game.city.plan.parts
 * (Rooftops.ts / BlockPlan) - no roof is ever rebuilt. One beam batch, one
 * ring batch, one merged mast mesh; skipped when idle and the camera is far.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { PAY } from '../systems/Bank';
import { Player } from '../entities/Player';
import { PITCH } from './Layout';
import type { Part } from './BlockPlan';

const HOME_X = -123, HOME_Z = 123;
const SHIFT_LEN = 240;
const NEED = 6;
const FIX_HOLD = 2;
const LIFT_HOLD = 1;
const FAR = 600;
const NEAR = 320;

interface Antenna { x: number; y: number; z: number; done: boolean }

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count, c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
const flat = (g: THREE.BufferGeometry) => { const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n; };

export class RooftopAntenna implements System {
  static anchor = { x: HOME_X, z: HOME_Z, r: 130 };
  private group = new THREE.Group();
  private beams!: InstBatch;
  private rings!: InstBatch;
  private homeBeam!: InstHandle;
  private mastMesh: THREE.Mesh | null = null;
  private home: Part | null = null;
  private stair = { x: HOME_X, z: HOME_Z };
  private antennas: Antenna[] = [];
  private shift = false;
  private idx = 0;
  private fixed = 0;
  private left = 0;
  private peakY = 0;
  private fallCool = 0;
  private disposed = false;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private m = new THREE.Matrix4();
  private tmp = new THREE.Color();

  constructor(private game: Game) {
    (game as any).antennaCrew = this;
    this.group.name = 'rooftop-antenna-crew';
    this.game.gfx.scene.add(this.group);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffe9a8;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.home = this.findHome();
    if (this.home) this.stair = this.stairPoint(this.home);
    this.buildStairwell();
    this.homeBeam = inst.add('beam', { x: this.stair.x, y: 0.5, z: this.stair.z, sx: 0.45, sy: 24, sz: 0.45, color: 0xffd23f, owner: this.group });
    this.beams = inst.batch('beam', NEED, { owner: this.group, color: 0xffd23f });
    this.rings = inst.batch('ring', NEED, { owner: this.group, color: 0x3aff7a });
    this.beams.count = 0; this.rings.count = 0;
    this.refreshIdle();
    const phone = (game as any).phone;
    if (phone && typeof phone.registerApp === 'function') phone.registerApp({
      key: 'antenna', name: 'ANTENNAS', glyph: 'A', bg: '#b8860b',
      rows: () => [
        { t: 'Antenna Crew', s: this.shift ? `Shift running - ${this.fixed}/${NEED} fixed` : 'Stairwell at the tower', c: '#ffd23f' },
        { t: 'Start a shift', s: `${PAY.gig} dollars for 6 roofs`, act: () => { if (!this.shift) this.startShift(); } },
      ],
    });
  }

  private topOf(p: Part) { return p.y0 + p.h; }

  /** Flat-roofed tower nearest (-123, 123); fall back to any flat tower. */
  private findHome(): Part | null {
    let best: Part | null = null, bd = Infinity;
    for (const p of this.game.city.plan.parts) {
      if (!p.top || p.roof !== 0 || p.round || p.w < 10 || p.d < 10 || this.topOf(p) < 8) continue;
      const d = Math.hypot(p.x - HOME_X, p.z - HOME_Z);
      if (d < bd) { bd = d; best = p; }
    }
    return best;
  }

  /** Street-side stairwell point just outside the home tower's footprint, facing the nearest road. */
  private stairPoint(p: Part) {
    const dx = p.x - Math.round(p.x / PITCH) * PITCH;
    const dz = p.z - Math.round(p.z / PITCH) * PITCH;
    if (Math.abs(dx) >= Math.abs(dz)) return { x: p.x + Math.sign(dx || 1) * (p.w / 2 + 2.2), z: p.z };
    return { x: p.x, z: p.z + Math.sign(dz || 1) * (p.d / 2 + 2.2) };
  }

  private buildStairwell() {
    const parts: THREE.BufferGeometry[] = [];
    const { x, z } = this.stair;
    const hut = flat(new THREE.BoxGeometry(2.6, 2.5, 2.2)); hut.translate(x, 1.25, z); parts.push(tint(hut, 0x8a8f96));
    const roof = flat(new THREE.BoxGeometry(3.0, 0.14, 2.6)); roof.translate(x, 2.57, z); parts.push(tint(roof, 0x4a4c50));
    const door = flat(new THREE.BoxGeometry(0.95, 2.0, 0.08)); door.translate(x + 0.8, 1.0, z + 1.14); parts.push(tint(door, 0x3a5a78));
    const sign = flat(new THREE.BoxGeometry(2.2, 0.7, 0.1)); sign.translate(x, 3.3, z); parts.push(tint(sign, 0xffd23f));
    const post = flat(new THREE.BoxGeometry(0.12, 1.1, 0.12)); post.translate(x, 2.9, z); parts.push(tint(post, 0x2a2c30));
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.7, metalness: 0.3 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    mesh.name = 'antenna-stairwell';
    this.group.add(mesh);
  }

  /** Six free flat top-roofs within 80 m of the home tower, widening the search if short. */
  private selectAntennas(): Antenna[] {
    const home = this.home;
    const pool = this.game.city.plan.parts.filter((p) =>
      p.top && p.roof === 0 && !p.round && p.w >= 8 && p.d >= 8 && p !== home &&
      this.topOf(p) >= 8 && this.topOf(p) <= 45);
    for (const r of [80, 120, 200, Infinity]) {
      const near = pool
        .filter((p) => Math.hypot(p.x - (home?.x ?? HOME_X), p.z - (home?.z ?? HOME_Z)) <= r)
        .sort((a, b) => Math.hypot(a.x - HOME_X, a.z - HOME_Z) - Math.hypot(b.x - HOME_X, b.z - HOME_Z));
      if (near.length >= NEED) return near.slice(0, NEED).map((p) => ({ x: p.x, y: this.topOf(p), z: p.z, done: false }));
    }
    return pool.slice(0, NEED).map((p) => ({ x: p.x, y: this.topOf(p), z: p.z, done: false }));
  }

  private startShift() {
    if (this.shift || this.disposed) return;
    this.antennas = this.selectAntennas();
    if (this.antennas.length < NEED) { this.game.hud.toast('NO ROOFS', 'Too few flat roofs nearby right now'); return; }
    this.shift = true; this.idx = 0; this.fixed = 0; this.left = SHIFT_LEN;
    this.peakY = this.game.player.position.y; this.fallCool = 0;
    this.buildMasts();
    this.antennas.forEach((a, i) => {
      this.m.makeScale(0.35, 9, 0.35).setPosition(a.x, a.y + 0.2, a.z);
      this.beams.setMatrixAt(i, this.m);
      this.tmp.setHex(0x335577); this.beams.setColorAt(i, this.tmp);
      this.m.makeScale(3, 1, 3).setPosition(a.x, a.y + 0.15, a.z);
      this.rings.setMatrixAt(i, this.m);
      this.rings.handles[i].setVisible(false);
    });
    this.beams.count = NEED; this.rings.count = NEED;
    this.homeBeam.setVisible(false);
    this.game.bus.emit('mission', { kind: 'start', id: 'antenna-shift', text: 'Fix 6 rooftop antennas' });
    this.game.bus.emit('toast', { big: 'ANTENNA SHIFT!', small: `6 roofs - ${PAY.gig} dollars total - 4 minutes` });
    this.playSound();
  }

  private buildMasts() {
    this.clearMasts();
    const parts: THREE.BufferGeometry[] = [];
    for (const a of this.antennas) {
      const mast = flat(new THREE.CylinderGeometry(0.09, 0.14, 6, 6)); mast.translate(a.x, a.y + 3, a.z); parts.push(tint(mast, 0x9aa0a8));
      for (const [w, y] of [[2.3, 2.0], [1.7, 3.8], [1.1, 5.4]] as const) {
        const arm = flat(new THREE.BoxGeometry(w, 0.09, 0.09)); arm.translate(a.x, a.y + y, a.z); parts.push(tint(arm, 0x555b63));
      }
      const dish = flat(new THREE.BoxGeometry(1.5, 0.08, 1.0)); dish.translate(a.x, a.y + 5.9, a.z); parts.push(tint(dish, 0xffd23f));
      const tip = flat(new THREE.SphereGeometry(0.16, 8, 6)); tip.translate(a.x, a.y + 6.15, a.z); parts.push(tint(tip, 0xff5544));
      const base = flat(new THREE.BoxGeometry(1.2, 0.5, 1.2)); base.translate(a.x, a.y + 0.25, a.z); parts.push(tint(base, 0x3a3d42));
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.5, metalness: 0.6 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    mesh.name = 'antenna-masts';
    this.mastMesh = mesh;
    this.group.add(mesh);
  }

  private clearMasts() {
    if (this.mastMesh) { this.group.remove(this.mastMesh); this.mastMesh.geometry.dispose(); this.mastMesh = null; }
  }

  private fix(i: number) {
    const a = this.antennas[i];
    if (!this.shift || !a || a.done || i !== this.idx) return;
    a.done = true; this.fixed++;
    this.beams.handles[i].setColor(0x2fa84f);
    this.rings.handles[i].setVisible(true);
    this.rings.handles[i].setColor(0x3aff7a);
    this.game.bus.emit('cash', { amount: PAY.petty, reason: 'antenna fix' });
    this.game.shake += 0.05;
    this.playSound();
    if (this.fixed >= NEED) {
      const bonus = Math.max(0, PAY.gig - NEED * PAY.petty);
      if (bonus > 0) this.game.bus.emit('cash', { amount: bonus, reason: 'antenna shift complete' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'antenna-shift' });
      this.game.hud.toast('DISTRICT LIVE!', `${PAY.gig} dollars - all 6 signal rings lit`);
      this.endShift();
      return;
    }
    this.idx++;
    this.game.hud.toast(`ANTENNA ${this.fixed}/${NEED} FIXED`, `+${PAY.petty} dollars - next roof is marked`);
  }

  private fallEvent() {
    this.fallCool = 3;
    for (let i = this.antennas.length - 1; i >= 0; i--) {
      if (this.antennas[i].done) {
        this.antennas[i].done = false; this.fixed--; this.idx = i;
        this.beams.handles[i].setColor(0xff5544);
        this.rings.handles[i].setVisible(false);
        this.game.hud.toast('FELL OFF!', `Fix ${this.fixed + 1} lost - climb back and rework it`);
        return;
      }
    }
    this.game.hud.toast('FELL OFF!', 'Climb back up - the shift is still running');
  }

  private endShift() {
    this.shift = false;
    this.clearMasts();
    this.beams.count = 0; this.rings.count = 0;
    this.setHud('');
    this.refreshIdle();
  }

  private refreshIdle() {
    if (!this.shift) this.homeBeam.setVisible(true);
  }

  private climbTo(a: Antenna) {
    const p = this.game.player;
    p.body.setTranslation({ x: a.x, y: a.y + Player.HALF_H + Player.RADIUS, z: a.z }, true);
    p.position.set(a.x, a.y, a.z);
    p.velocity.set(0, 0, 0);
    this.game.hud.toast('ON THE ROOF', 'Fix the antenna, then mind the edge');
  }

  private playSound() {
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5 });
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  busy() { return this.shift; }

  update(dt: number) {
    if (this.disposed) return;
    const p = this.game.player.position;
    if (!this.shift) {
      const cam = this.game.gfx.camera.position;
      if (Math.hypot(cam.x - this.stair.x, cam.z - this.stair.z) > NEAR) { this.group.visible = false; this.setHud(''); return; }
      this.group.visible = true;
      this.homeBeam.setVisible(Math.hypot(p.x - this.stair.x, p.z - this.stair.z) < 14);
      if (!this.game.player.vehicle && !this.game.dead && Math.hypot(p.x - this.stair.x, p.z - this.stair.z) < 5) {
        (this.game as any).interact?.offer({
          id: 'antenna-start', x: this.stair.x, y: 1, z: this.stair.z, r: 5, priority: 4, hold: 1,
          label: `Start antenna shift - 6 roofs - ${PAY.gig} dollars`, act: () => this.startShift(),
        });
      }
      return;
    }
    // Shift live: keep working even when the player roams; only cull when very far.
    if (Math.hypot(p.x - this.stair.x, p.z - this.stair.z) > FAR && this.antennas[this.idx] &&
      Math.hypot(p.x - this.antennas[this.idx].x, p.z - this.antennas[this.idx].z) > FAR) {
      this.group.visible = false;
    } else this.group.visible = true;
    if (this.game.dead) { this.endShift(); this.game.bus.emit('mission', { kind: 'fail', id: 'antenna-shift' }); return; }
    this.left -= dt;
    if (this.left <= 0) {
      this.game.bus.emit('mission', { kind: 'fail', id: 'antenna-shift' });
      this.game.hud.toast('SHIFT OVER', `Time ran out - ${this.fixed}/${NEED} fixed`);
      this.endShift();
      return;
    }
    // Fall detection: peak minus current > 10 m while up high.
    this.peakY = Math.max(this.peakY, p.y);
    this.fallCool = Math.max(0, this.fallCool - dt);
    if (this.fallCool <= 0 && this.peakY > 10 && this.peakY - p.y > 10) {
      this.fallEvent();
      this.peakY = p.y;
    }
    const a = this.antennas[this.idx];
    if (!a) return;
    const dx = p.x - a.x, dz = p.z - a.z, d2 = dx * dx + dz * dz;
    const mm = Math.floor(this.left / 60), ss = Math.floor(this.left % 60);
    this.setHud(`ANTENNAS ${this.fixed}/${NEED}  NEXT ${this.idx + 1}  ${mm}:${String(ss).padStart(2, '0')}`);
    // Pulse the current beam.
    this.beams.handles[this.idx]?.setColor(Math.sin(this.game.time * 5) > 0 ? 0xffd23f : 0xffffff);
    if (d2 < FAR * FAR) this.game.frameBlips.push({ x: a.x, z: a.z, color: '#ffd23f', size: 2.4 });
    if (this.game.player.vehicle) return;
    if (p.y < a.y - 5 && d2 < 30) {
      (this.game as any).interact?.offer({
        id: 'antenna-climb', x: a.x, y: 0.5, z: a.z, r: 5.5, priority: 4, hold: LIFT_HOLD,
        label: `Climb crew ladder to roof ${this.idx + 1}`, act: () => this.climbTo(a),
      });
    }
    if (Math.abs(p.y - a.y) < 2.5 && d2 < 12.25) {
      (this.game as any).interact?.offer({
        id: 'antenna-fix', x: a.x, y: a.y, z: a.z, r: 3.5, priority: 5, hold: FIX_HOLD,
        label: `Fix antenna ${this.idx + 1} - hold to work`, act: () => this.fix(this.idx),
      });
    }
  }

  debug() {
    return { active: this.shift, visible: this.group.visible, shift: this.shift ? +Math.max(0, this.left).toFixed(1) : 0, fixed: this.fixed, total: this.antennas.length, idx: this.idx };
  }

  dispose() {
    this.disposed = true;
    this.endShift();
    this.beams?.dispose();
    this.rings?.dispose();
    this.homeBeam?.remove();
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.game.gfx.scene.remove(this.group);
    this.hud?.remove();
    delete (this.game as any).antennaCrew;
  }
}

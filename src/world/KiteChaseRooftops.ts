/**
 * S804 [wild] Kite Chase Rooftops - fly the wind, chase the kites.
 * At the old town rooftops (-220, -609), 11:00-16:00, an interact.offer starts
 * a 4-minute chase: 5 blipped kite perches in order, hold to work 1 s to
 * reel in each kite for PAY.petty, finishing all 5 pays PAY.gig. A gust
 * (40% per perch, guaranteed once) drags the kite away - hold to work 1 s
 * to winch it back within the window or it pops and the perch is lost; a
 * golden kite (20%) pays double. Live wind from game.weather shortens the
 * gust window. One inst orb batch for the kites, one uniqueBasic glow,
 * one blip, at most 5 kite meshes. Phones: reeling is a hold offer.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { PAY } from '../systems/Bank';
import { BeltGround } from './BeltGround';

const CX = -220, CZ = -609;
const OPEN_H = 11, CLOSE_H = 16;
const CHASE_T = 240, HOLD_T = 1, GUST_P = 0.4, GOLD_P = 0.2, GUST_TIME = 11;
const NEAR = 600;
const COLOURS = [0xff5a7a, 0x38b6ff, 0x3cdc5a, 0xff9a3a, 0xb07aff];
const GOLD = 0xffd23f;

const PERCHES: { x: number; z: number; y: number }[] = [
  { x: -234, z: -622, y: 11 }, { x: -206, z: -622, y: 12 }, { x: -236, z: -594, y: 10 },
  { x: -204, z: -594, y: 13 }, { x: -220, z: -577, y: 12 },
];

function paint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex);
  const n = g.attributes.position.count;
  const a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}

export class KiteChaseRooftops implements System {
  static anchor = { x: CX, z: CZ, r: 60 };
  static spot = [-208, 2, -559, -220, 2, -600];
  private belt: BeltGround | null = null;
  private group = new THREE.Group();
  private kites!: InstBatch;
  private ring!: InstHandle;
  private beam!: InstHandle;
  private glow: THREE.Mesh;
  private glowMat = mats.uniqueBasic({ color: 0xffd23f, transparent: true, opacity: 0.4, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide });
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private visible = false;
  private active = false;
  private idx = 0;
  private reeled = 0;
  private popped = 0;
  private left = 0;
  private chases = 0;
  private bestLeft = 0;
  private gusting = false;
  private gustLeft = 0;
  private gustCount = 0;
  private golden = false;
  private spots: { bx: number; by: number; bz: number; x: number; y: number; z: number; done: boolean }[] = [];
  private _m = new THREE.Matrix4();
  private _v = new THREE.Vector3();
  private _c = new THREE.Color();

  constructor(private game: Game) {
    (game as any).kiteChaseRooftops = this;
    this.group.name = 'kite-chase-rooftops';
    game.gfx.scene.add(this.group);
    this.load();
    this.build();
    this.kites = inst.batch('orb', PERCHES.length, { owner: this.group });
    this.ring = inst.add('ring', { x: CX, y: 0.08, z: CZ, scale: 3, color: GOLD, owner: this.group });
    this.beam = inst.add('beam', { x: CX, y: 0, z: CZ, scale: 1, color: GOLD, owner: this.group });
    this.beam.setVisible(false);
    this.glow = new THREE.Mesh(new THREE.SphereGeometry(1.3, 14, 10), this.glowMat);
    this.glow.name = 'kite-chase-glow';
    this.glow.castShadow = false;
    this.glow.visible = false;
    this.group.add(this.glow);
    this.resetSpots();
    this.syncKites();
    try {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      game.hud.region('bc').appendChild(this.hud);
    } catch { /* HUD is a nicety */ }
    game.bus.on('playerDied', () => { if (!this.disposed) this.end(false, 'You went down mid-chase'); });
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'kitechase', name: 'KITES', glyph: 'K', bg: '#b3541e',
        rows: () => [
          { t: 'Kite Chase Rooftops', s: this.active ? `Kite ${this.idx + 1}/${PERCHES.length} - ${Math.ceil(this.left)}s left` : this.open() ? `5 kites, each ${PAY.petty} dollars, finish ${PAY.gig} dollars` : `Closed - ${OPEN_H}:00-${CLOSE_H}:00`, c: '#ffd23f' },
          { t: 'Start a chase', s: this.active ? 'Chase live' : `Finish pays ${PAY.gig} dollars`, act: () => this.start() },
        ],
      });
    } catch { /* phone optional */ }
    this.buildKiteIdea();
    this.belt = new BeltGround(game.gfx.scene, { name: 'KITE ROOFS', x0: -245, x1: -195, z0: -631, z1: -570, gate: ['s', -205.5], path: [[-205.5, -568], [-235.5, -568], [-235.5, -505.6]], floor: 'gravel', edge: 'fence', trees: [[-249, -629], [-191, -629], [-191, -572], [-249, -600]], tree: 'wide', people: [[-207, -572, -2.7], [-204, -572, -1.6], [-213, -571, -2.9], [-198, -571, -1.6]] });
  }

  private buildKiteIdea() {
    const gy = (() => { try { const v = this.game.city.heightAt(-212, -574); return Number.isFinite(v) ? v : 0; } catch { return 0; } })();
    const parts: THREE.BufferGeometry[] = [];
    const paint = (g: THREE.BufferGeometry, hex: number) => {
      const o = g.index ? g.toNonIndexed() : g; if (o !== g) g.dispose();
      o.deleteAttribute('uv');
      const n = o.attributes.position.count, a = new Float32Array(n * 3), c = new THREE.Color(hex);
      for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
      o.setAttribute('color', new THREE.BufferAttribute(a, 3)); parts.push(o);
    };
    paint(new THREE.CylinderGeometry(0.09, 0.16, 2.0, 8).translate(-212, gy + 1.0, -574), 0x5a4632);
    paint(new THREE.CylinderGeometry(0.04, 0.07, 1.1, 6).rotateZ(0.7).translate(-211.7, gy + 2.2, -574), 0x5a4632);
    paint(new THREE.CylinderGeometry(0.04, 0.07, 1.0, 6).rotateZ(-0.8).translate(-212.35, gy + 2.15, -574.1), 0x5a4632);
    paint(new THREE.CylinderGeometry(0.03, 0.05, 0.8, 6).rotateX(0.9).translate(-212, gy + 2.3, -573.8), 0x5a4632);
    paint(new THREE.BoxGeometry(0.9, 1.1, 0.05).rotateZ(Math.PI / 4).translate(-211.6, gy + 2.55, -574), 0xff7a5c);
    paint(new THREE.BoxGeometry(0.9, 1.1, 0.05).rotateZ(Math.PI / 4).translate(-211.6, gy + 2.55, -573.96), 0xefe4cc);
    paint(new THREE.BoxGeometry(0.04, 0.04, 1.1).translate(-211.6, gy + 2.55, -573.5), 0xefe4cc);
    for (let i = 0; i < 5; i++) paint(new THREE.BoxGeometry(0.12, 0.3, 0.03).translate(-211.6, gy + 2.0 - i * 0.32, -573.9 - i * 0.08), i % 2 ? 0xefe4cc : 0xff7a5c);
    const geo = mergeGeometries(parts, false); parts.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.8 }));
    mesh.name = 'kite-roofs-caught-kite'; mesh.castShadow = false; mesh.receiveShadow = true; mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
  }

  private open(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= OPEN_H && h < CLOSE_H;
  }

  private windSpeed(): number {
    const w: any = (gameWeather(this.game));
    if (!w) return 3;
    const v = w.wind ?? w.windSpeed ?? w.cur?.wind ?? w.cur?.windSpeed ?? w.speed ?? w.cur?.speed ?? 3;
    return typeof v === 'number' && isFinite(v) ? Math.max(0, Math.min(12, v)) : 3;
  }

  private resetSpots() {
    this.spots = PERCHES.map((p) => ({ bx: p.x, by: p.y, bz: p.z, x: p.x, y: p.y, z: p.z, done: false }));
  }

  private build() {
    const parts: THREE.BufferGeometry[] = [];
    const box = (x: number, y: number, z: number, sx: number, sy: number, sz: number, hex: number) => {
      parts.push(paint(new THREE.BoxGeometry(sx, sy, sz).translate(x, y, z), hex));
    };
    for (const p of PERCHES) {
      box(p.x, p.y - 1.1, p.z, 6.4, 0.7, 6.4, 0x8a8578);            // roof slab
      box(p.x, p.y - 1.7, p.z, 6.8, 0.3, 6.8, 0x5a554c);
      const postH = p.y - 1.45; // two posts from the ground to the slab underside
      box(p.x - 2.4, postH / 2, p.z - 2.4, 0.5, postH, 0.5, 0x6e6a60);
      box(p.x + 2.4, postH / 2, p.z + 2.4, 0.5, postH, 0.5, 0x6e6a60);
      box(p.x, p.y + 0.4, p.z, 0.22, 2.2, 0.22, 0x9a958a);           // perch pole
      box(p.x, p.y + 1.55, p.z, 1.6, 0.14, 0.14, GOLD);              // perch crossbar
      box(p.x, p.y + 1.55, p.z + 0.45, 0.14, 0.14, 0.9, 0x9a958a);
    }
    box(CX, 0.55, CZ + 3.4, 3.4, 1.1, 1.0, 0x2a4a5a);               // winch shed
    box(CX, 1.18, CZ + 3.4, 3.6, 0.08, 1.15, 0x9adfff);
    box(CX, 2.7, CZ - 2.6, 3.0, 1.2, 0.14, 0x1a3a4a);              // sign board
    box(CX, 3.4, CZ - 2.6, 3.2, 0.12, 0.18, GOLD);
    box(CX, 2.7, CZ - 2.6, 2.2, 0.3, 0.06, 0xffd23f);
    box(CX - 1.2, 1.4, CZ - 2.6, 0.12, 2.8, 0.12, 0x4f3520);
    box(CX + 1.2, 1.4, CZ - 2.6, 0.12, 2.8, 0.12, 0x4f3520);
    for (let i = 0; i < 5; i++) {                                   // pennant posts around the hub
      const a = (i / 5) * Math.PI * 2;
      const px = CX + Math.cos(a) * 5, pz = CZ + Math.sin(a) * 5;
      box(px, 1.1, pz, 0.14, 2.2, 0.14, 0x8a6a40);
      box(px, 2.35, pz, 0.7, 0.28, 0.06, COLOURS[i]);
    }
    const geo = mergeGeometries(parts.map((g) => (g.index ? g.toNonIndexed() : g)), false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.8, metalness: 0.06 }));
    mesh.name = 'kite-chase-rooftops-kit';
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
  }

  private armCurrent() {
    const s = this.spots[this.idx];
    if (!s) return;
    this.golden = Math.random() < GOLD_P;
    this.gusting = (this.gustCount === 0 && this.idx >= 3) || Math.random() < GUST_P;
    if (this.gusting) {
      this.gustCount++;
      const wind = this.windSpeed();
      this.gustLeft = Math.max(7, GUST_TIME - wind * 0.35);
      this.sound('/assets/audio/kenney-interface-sounds/error_001.ogg', 0.4);
      this.game.hud.toast(this.golden ? 'GUST - GOLDEN KITE!' : 'GUST!', 'Hold to work 1 s to winch the kite back');
    } else {
      this.gustLeft = 0;
    }
  }

  private start() {
    if (this.disposed || this.active || this.game.dead || this.game.player.vehicle) return;
    if (!this.open()) { this.game.hud.toast('KITE CHASE', `Closed - ${OPEN_H}:00-${CLOSE_H}:00`); return; }
    const p = this.game.player.position;
    if (Math.hypot(p.x - CX, p.z - CZ) > 7) { this.game.hud.toast('KITE CHASE', 'Go to the winch first'); return; }
    this.active = true; this.idx = 0; this.reeled = 0; this.popped = 0; this.left = CHASE_T;
    this.gusting = false; this.gustCount = 0;
    this.resetSpots();
    this.armCurrent();
    this.game.bus.emit('mission', { kind: 'start', id: 'kite-chase-rooftops', text: 'Reel in 5 kites in 4 minutes' });
    this.game.hud.toast('KITE CHASE START', `5 kites in 4 minutes - each ${PAY.petty} dollars, finish pays ${PAY.gig} dollars, wind ${this.windSpeed().toFixed(1)} m/s`);
    this.sound('/assets/audio/kenney-interface-sounds/select_001.ogg', 0.5);
  }

  private winchBack() {
    if (!this.active || !this.gusting) return;
    const s = this.spots[this.idx];
    if (!s) return;
    this.gusting = false;
    s.x = s.bx; s.y = s.by; s.z = s.bz;
    this.game.hud.toast('WINCHED BACK', `Kite ${this.idx + 1}/5 saved - hold to reel it in`);
    this.sound('/assets/audio/kenney-interface-sounds/select_001.ogg', 0.5);
  }

  private reelIn() {
    if (!this.active || this.gusting || this.idx >= PERCHES.length) return;
    const s = this.spots[this.idx];
    if (!s) return;
    s.done = true; this.reeled++;
    const pay = this.golden ? PAY.petty * 2 : PAY.petty;
    this.game.bus.emit('cash', { amount: pay, reason: this.golden ? 'golden kite reeled in' : 'kite reeled in' });
    this.game.hud.toast(this.golden ? `GOLDEN KITE ${this.reeled}/5` : `KITE ${this.reeled}/5 REELED`, `+${pay} dollars${this.golden ? ' - double pay' : ''}`);
    this.sound('/assets/audio/kenney-interface-sounds/success_001.ogg', 0.6);
    this.idx++;
    if (this.idx >= PERCHES.length) { this.finish(); return; }
    this.armCurrent();
  }

  private popCurrent() {
    const s = this.spots[this.idx];
    if (s) s.done = true;
    this.popped++;
    this.gusting = false;
    this.game.hud.toast('KITE POPPED', `Kite ${this.idx + 1} tore loose - no pay, gig at risk`);
    this.sound('/assets/audio/kenney-interface-sounds/error_001.ogg', 0.5);
    this.idx++;
    if (this.idx >= PERCHES.length) { this.finish(); return; }
    this.armCurrent();
  }

  private finish() {
    if (!this.active) return;
    this.active = false; this.gusting = false;
    this.glow.visible = false;
    if (this.popped === 0) {
      this.chases++;
      if (this.left > this.bestLeft) this.bestLeft = Math.round(this.left);
      this.save();
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'kite chase complete' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'kite-chase-rooftops', text: `All 5 kites reeled - +${PAY.gig} dollars` });
      this.game.hud.toast('ALL KITES BANKED!', `5/5 reeled - +${PAY.gig} dollars`);
      this.sound('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', 0.6);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'kite-chase-rooftops', text: `${this.reeled}/5 reeled, ${this.popped} popped - no gig payout` });
      this.game.hud.toast('CHASE OVER', `${this.reeled}/5 reeled - a popped kite costs the gig`);
    }
    this.setHud('');
  }

  private end(ok: boolean, why: string) {
    if (!this.active) return;
    this.active = false; this.gusting = false;
    this.glow.visible = false;
    if (!ok) {
      this.game.bus.emit('mission', { kind: 'fail', id: 'kite-chase-rooftops', text: why });
      this.game.hud.toast('CHASE OVER', why);
    }
    this.setHud('');
  }

  private syncKites() {
    const t = this.game.time;
    const wind = this.active ? this.windSpeed() : 2.5;
    for (let i = 0; i < PERCHES.length; i++) {
      const s = this.spots[i];
      if (!s || s.done) { this._m.makeScale(0.001, 0.001, 0.001); this.kites.setMatrixAt(i, this._m); continue; }
      const current = this.active && i === this.idx;
      const sway = Math.sin(t * 1.4 + i * 1.7) * (0.25 + wind * 0.07);
      const y = s.y + Math.sin(t * 1.8 + i * 1.3) * 0.3;
      const x = s.x + sway, z = s.z + Math.cos(t * 1.1 + i * 2.1) * sway * 0.6;
      const scale = current ? 0.85 + Math.sin(t * 5) * 0.07 : 0.6;
      this._m.makeTranslation(x, y, z).scale(this._v.setScalar(scale));
      this.kites.setMatrixAt(i, this._m);
      const hex = current && this.golden ? GOLD : current && this.gusting ? 0xff5a3a : COLOURS[i % COLOURS.length];
      this.kites.setColorAt(i, this._c.setHex(hex));
      if (current) {
        this.glow.visible = true;
        this.glow.position.set(x, y, z);
        this.glow.scale.setScalar(scale * 2.1);
        this.glowMat.opacity = 0.26 + Math.sin(t * 6) * 0.1 + (this.gusting ? 0.12 : 0);
        this.glowMat.color.setHex(this.golden ? GOLD : this.gusting ? 0xff8a6a : 0xffe9a0);
      }
    }
    if (!this.active || !this.spots[this.idx]) this.glow.visible = false;
    this.kites.visible = true;
    this.kites.count = PERCHES.length;
  }

  update(dt: number) {
    this.belt?.tick(this.game);
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const near = Math.hypot(cam.x - CX, cam.z - CZ) < NEAR;
    this.visible = near;
    this.group.visible = near;
    if (!near) { this.setHud(''); return; }
    const p = this.game.player.position;
    const hour = Math.floor(this.game.gfx.timeOfDay);

    if (!this.active) {
      this.glow.visible = false;
      this.beam.setVisible(false);
      this.ring.set(CX, 0.08, CZ, 3.4 + Math.sin(this.game.time * 3) * 0.3);
      this.ring.setColor(this.open() ? GOLD : 0x5a6a72);
      this.ring.setVisible(true);
      this.syncKites();
      this.blip.x = CX; this.blip.z = CZ; this.blip.color = '#ffd23f'; this.blip.size = 8;
      if (Math.hypot(p.x - CX, p.z - CZ) < 40) this.game.frameBlips.push(this.blip);
      if (!this.game.dead && !this.game.player.vehicle && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 49) {
        (this.game as any).interact?.offer({
          id: 'kite-chase-start', x: CX, y: 1, z: CZ, r: 4.5, priority: 4,
          label: this.open() ? `Start kite chase - 5 kites, finish pays ${PAY.gig} dollars` : `Kite Chase (closed - ${OPEN_H}:00-${CLOSE_H}:00)`,
          act: () => this.start(),
        });
      }
      this.setHud(this.open()
        ? `KITE CHASE - 5 kites in 4 minutes, each ${PAY.petty} dollars, golden double, finish ${PAY.gig} dollars${this.chases ? ` - chases ${this.chases}` : ''}`
        : `KITE CHASE - closed (open ${OPEN_H}:00-${CLOSE_H}:00) - hour ${hour}:00`);
      return;
    }

    this.left -= dt;
    if (this.left <= 0) { this.end(false, `Out of time on kite ${this.idx + 1} of ${PERCHES.length}`); return; }
    const s = this.spots[this.idx];
    if (!s) { this.end(false, 'No kites left'); return; }
    if (this.gusting) {
      this.gustLeft -= dt;
      const drift = 2.6 + this.windSpeed() * 0.35;
      s.x += Math.sin(this.game.time * 2.1) * drift * dt;
      s.z += Math.cos(this.game.time * 1.7) * drift * dt;
      s.y = s.by + Math.sin(this.game.time * 3) * 0.4;
      if (this.gustLeft <= 0) { this.popCurrent(); return; }
    }
    this.syncKites();

    const pulse = 3 + Math.sin(this.game.time * 4) * 0.35;
    this.ring.set(s.x, 0.08, s.z, pulse);
    this.ring.setColor(this.gusting ? 0xff5a3a : this.golden ? GOLD : 0x7fe8ff);
    this.ring.setVisible(true);
    this.beam.setTRS(s.x, 0, s.z, 1.5, 16, 1.5, 0);
    this.beam.setColor(this.gusting ? 0xff5a3a : this.golden ? GOLD : 0x7fe8ff);
    this.beam.setVisible(true);
    this.blip.x = s.x; this.blip.z = s.z;
    this.blip.color = this.gusting ? '#ff5a3a' : this.golden ? '#ffd23f' : '#7fe8ff';
    this.blip.size = 10;
    this.game.frameBlips.push(this.blip);

    if (!this.game.dead && !this.game.player.vehicle && (p.x - s.x) ** 2 + (p.z - s.z) ** 2 < 20.25) {
      if (this.gusting) {
        (this.game as any).interact?.offer({
          id: 'kite-chase-winch', x: s.x, y: 1.4, z: s.z, r: 4.5, priority: 5, hold: HOLD_T,
          label: `Winch back kite ${this.idx + 1}/${PERCHES.length} - hold to work - ${Math.ceil(this.gustLeft)}s left`,
          act: () => this.winchBack(),
        });
      } else {
        (this.game as any).interact?.offer({
          id: 'kite-chase-reel', x: s.x, y: 1.4, z: s.z, r: 4.5, priority: 5, hold: HOLD_T,
          label: this.golden ? `Reel in golden kite ${this.idx + 1}/${PERCHES.length} - hold to work, double +${PAY.petty * 2} dollars` : `Reel in kite ${this.idx + 1}/${PERCHES.length} - hold to work, +${PAY.petty} dollars`,
          act: () => this.reelIn(),
        });
      }
    }
    const mins = Math.floor(Math.max(0, this.left) / 60), secs = Math.floor(Math.max(0, this.left) % 60);
    this.setHud(this.gusting
      ? `GUST - WINCH KITE ${this.idx + 1}/${PERCHES.length} - ${Math.ceil(this.gustLeft)}s left - ${mins}:${String(secs).padStart(2, '0')}`
      : `KITE ${this.idx + 1}/${PERCHES.length} - ${mins}:${String(secs).padStart(2, '0')} left${this.golden ? ' - GOLDEN: double pay' : ''} - ${Math.round(Math.hypot(p.x - s.x, p.z - s.z))}m - wind ${this.windSpeed().toFixed(1)} m/s`);
  }

  busy(): boolean { return this.active; }

  debug() {
    return {
      active: this.active, visible: this.visible, reeled: this.reeled, popped: this.popped,
      idx: this.idx, timeLeft: Math.max(0, Math.round(this.left * 10) / 10),
      gusting: this.gusting, golden: this.golden, open: this.open(),
      wind: Math.round(this.windSpeed() * 10) / 10, chases: this.chases, bestLeft: this.bestLeft, x: CX, z: CZ,
    };
  }

  private sound(path: string, volume: number) {
    try { (this.game as any).audio?.play(path, { volume }); } catch { /* optional */ }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private load() {
    try { const s = JSON.parse(localStorage.getItem('havocbay-kite-chase-rooftops') ?? '{}'); this.chases = Number(s.chases) || 0; this.bestLeft = Number(s.bestLeft) || 0; } catch { /* first run */ }
  }

  private save() {
    try { localStorage.setItem('havocbay-kite-chase-rooftops', JSON.stringify({ chases: this.chases, bestLeft: this.bestLeft })); } catch { /* private mode */ }
  }

  dispose() {
    this.belt?.dispose(); this.belt = null;
    this.disposed = true;
    this.active = false;
    this.setHud('');
    this.hud?.remove(); this.hud = null;
    try { this.kites.dispose(); this.ring.remove(); this.beam.remove(); } catch { /* already gone */ }
    this.glowMat.dispose();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh && m.geometry !== this.glow.geometry) m.geometry.dispose(); });
    this.glow.geometry.dispose();
    delete (this.game as any).kiteChaseRooftops;
  }
}

function gameWeather(game: Game): any {
  return (game as any).weather;
}

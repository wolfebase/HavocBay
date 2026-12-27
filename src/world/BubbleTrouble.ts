/**
 * S745 - Bubble Trouble: pop the soap sky.
 * At the pavement corner (-94, -94), hours 10:00-20:00, an interact
 * offer starts a 4-minute pop round: 6 blipped soap bubbles in order, hold
 * to work 1 s to pop each for PAY.petty, finishing all 6 pays PAY.gig. A
 * wind gust (40% per bubble, guaranteed once) drifts the bubble sideways:
 * hold to work 1 s to corral it or lose that bubble. Rain (game.weather)
 * doubles every pop. One inst batch of 6 spheres, one blip, one sheen mesh.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { PAY } from '../systems/Bank';

const CX = -94, CZ = -94;
const ROUND_T = 240, BUBBLES = 6, HOLD_T = 1, GUST_P = 0.4, GUST_TIME = 11;
const OPEN_H = 10, CLOSE_H = 20, NEAR = 600;
// Pale, almost-clear glass tints with a thin sheen only.
const COLOURS = [0xdff6ff, 0xfde8f5, 0xfff6d6, 0xe8f7d8, 0xece0ff, 0xfde2d8];

function paint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex);
  const n = g.attributes.position.count;
  const a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}

export class BubbleTrouble implements System {
  static anchor = { x: CX, z: CZ, r: 60 };
  private group = new THREE.Group();
  private bubbles!: InstBatch;
  private ring!: InstHandle;
  private beam!: InstHandle;
  private sheen: THREE.Mesh;
  private sheenMat = mats.uniqueBasic({ color: 0xbfefff, transparent: true, opacity: 0.35, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide });
  private blip: Blip = { x: CX, z: CZ, color: '#7fe8ff', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private visible = false;
  private active = false;
  private idx = 0;
  private popped = 0;
  private lost = 0;
  private left = 0;
  private rounds = 0;
  private gusting = false;
  private gustLeft = 0;
  private gustDir = new THREE.Vector2(1, 0);
  private gustCount = 0;
  private spots: { bx: number; by: number; bz: number; x: number; y: number; z: number; r: number; popped: boolean }[] = [];
  private _m = new THREE.Matrix4();
  private _c = new THREE.Color();

  constructor(private game: Game) {
    (game as any).bubbleTrouble = this;
    this.group.name = 'bubble-trouble';
    game.gfx.scene.add(this.group);
    this.buildKit();
    this.bubbles = inst.batch('sphere', BUBBLES, { owner: this.group });
    this.ring = inst.add('ring', { x: CX, y: 0.08, z: CZ, scale: 3, color: 0x7fe8ff, owner: this.group });
    this.beam = inst.add('beam', { x: CX, y: 0, z: CZ, scale: 1, color: 0x7fe8ff, owner: this.group });
    this.beam.setVisible(false);
    this.sheen = new THREE.Mesh(new THREE.SphereGeometry(1, 16, 12), this.sheenMat);
    this.sheen.name = 'bubble-trouble-sheen';
    this.sheen.castShadow = false;
    this.sheen.visible = false;
    this.group.add(this.sheen);
    this.resetSpots();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#bfefff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed) this.end(false, 'You went down mid-round'); });
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'bubble-trouble', name: 'BUBBLES', glyph: 'O', bg: '#1a6a8a',
        rows: () => [
          { t: 'Bubble Trouble', s: this.active ? `Bubble ${this.idx + 1}/${BUBBLES} - ${Math.ceil(this.left)}s left` : this.open() ? `6 bubbles, each ${PAY.petty} dollars, finish ${PAY.gig} dollars` : `Closed - ${OPEN_H}:00-${CLOSE_H}:00`, c: '#7fe8ff' },
          { t: 'Start a pop round', s: this.active ? 'Round live' : `Finish pays ${PAY.gig} dollars`, act: () => this.start() },
        ],
      });
    } catch { /* phone optional */ }
  }

  private open(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= OPEN_H && h < CLOSE_H;
  }

  private raining(): boolean {
    const w: any = (this.game as any).weather;
    if (w?.raining === true) return true;
    if (w?.cur) return w.cur.rain > 0.3 || w.cur.storm > 0.15;
    return w?.name === 'rain' || w?.name === 'storm';
  }

  private resetSpots() {
    this.spots = [];
    for (let i = 0; i < BUBBLES; i++) {
      const ang = (i / BUBBLES) * Math.PI * 2 + 0.4;
      // Stay within 3.5 m of the pavement corner and at least 6.5 m up, so a
      // bubble never hangs over a lane below 6 m.
      const dist = 1.8 + (i % 3) * 0.7;
      const bx = CX + Math.cos(ang) * dist;
      const bz = CZ + Math.sin(ang) * dist;
      const by = 6.5 + (i % 3) * 0.6;
      this.spots.push({ bx, by, bz, x: bx, y: by, z: bz, r: 1.05 + (i % 3) * 0.12, popped: false });
    }
  }

  private buildKit() {
    const parts: THREE.BufferGeometry[] = [];
    const box = (x: number, y: number, z: number, sx: number, sy: number, sz: number, hex: number, ry = 0) => {
      const g = new THREE.BoxGeometry(sx, sy, sz);
      if (ry) g.rotateY(ry);
      parts.push(paint(g.translate(x, y, z), hex));
    };
    const cyl = (x: number, y: number, z: number, rT: number, rB: number, h: number, hex: number, seg = 12) => {
      parts.push(paint(new THREE.CylinderGeometry(rT, rB, h, seg).translate(x, y, z), hex));
    };
    box(CX - 1.6, 0.55, CZ + 3.4, 3.2, 1.1, 0.9, 0x2a7a9a);       // soap table
    box(CX - 1.6, 1.14, CZ + 3.4, 3.4, 0.07, 1.05, 0x9adfff);
    cyl(CX - 2.4, 1.5, CZ + 3.4, 0.32, 0.38, 0.7, 0x7fe8ff, 10);   // soap bucket
    cyl(CX - 0.8, 1.35, CZ + 3.4, 0.14, 0.14, 0.5, 0xff9de2, 8);   // wand pot
    box(CX + 1.8, 0.45, CZ + 3.4, 1.2, 0.9, 0.7, 0x6b4a2e);         // crate
    box(CX + 1.8, 2.6, CZ - 2.8, 2.8, 1.0, 0.14, 0x1a3a4a);         // sign board
    box(CX + 1.8, 3.2, CZ - 2.8, 3.0, 0.12, 0.18, 0xc9a227);       // sign cap
    box(CX + 1.8, 2.6, CZ - 2.8, 2.2, 0.3, 0.06, 0x7fe8ff);         // sign face
    for (const dx of [-1.3, 1.3]) cyl(CX + 1.8 + dx, 1.3, CZ - 2.8, 0.09, 0.09, 2.6, 0x4f3520, 6);
    for (let i = 0; i < 4; i++) {
      const a = i * Math.PI / 2 + Math.PI / 4;
      cyl(CX + Math.cos(a) * 2.2, 0.5, CZ + Math.sin(a) * 2.2, 0.12, 0.14, 1, 0x4f3520, 6);
      parts.push(paint(new THREE.SphereGeometry(0.2, 8, 6).translate(CX + Math.cos(a) * 2.2, 1.1, CZ + Math.sin(a) * 2.2), 0xbfefff));
    }
    const geo = mergeGeometries(parts.map((g) => (g.index ? g.toNonIndexed() : g)), false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.75, metalness: 0.08 }));
    mesh.name = 'bubble-trouble-kit';
    mesh.castShadow = false; mesh.receiveShadow = true;
    this.group.add(mesh);
  }

  private start() {
    if (this.disposed || this.active || this.game.dead || this.game.player.vehicle) return;
    if (!this.open()) { this.game.hud.toast('BUBBLE TROUBLE', `Closed - ${OPEN_H}:00-${CLOSE_H}:00`); return; }
    const p = this.game.player.position;
    if (Math.hypot(p.x - CX, p.z - CZ) > 7) { this.game.hud.toast('BUBBLE TROUBLE', 'Go to the soap table first'); return; }
    this.active = true; this.idx = 0; this.popped = 0; this.lost = 0; this.left = ROUND_T;
    this.gusting = false; this.gustCount = 0;
    this.resetSpots();
    this.armCurrent();
    this.game.bus.emit('mission', { kind: 'start', id: 'bubble-trouble', text: 'Pop 6 soap bubbles in 4 minutes' });
    this.game.hud.toast('BUBBLE TROUBLE', `6 bubbles in 4 minutes - finish pays ${PAY.gig} dollars${this.raining() ? ' - rain: double pay' : ''}`);
    this.sound('/assets/audio/kenney-interface-sounds/select_001.ogg', 0.5);
  }

  private armCurrent() {
    const s = this.spots[this.idx];
    if (!s) return;
    this.gusting = this.gustCount === 0 && this.idx >= 3 || Math.random() < GUST_P;
    if (this.gusting) {
      this.gustCount++;
      this.gustLeft = GUST_TIME;
      const ang = Math.random() * Math.PI * 2;
      this.gustDir.set(Math.cos(ang), Math.sin(ang));
      this.sound('/assets/audio/kenney-interface-sounds/error_001.ogg', 0.4);
      this.game.hud.toast('WIND GUST!', 'Hold to work 1 s to corral the bubble');
    } else {
      this.gusting = false;
    }
  }

  private pop() {
    const s = this.spots[this.idx];
    if (!this.active || !s || this.gusting) return;
    const pay = this.raining() ? PAY.petty * 2 : PAY.petty;
    s.popped = true; this.popped++;
    this.game.bus.emit('cash', { amount: pay, reason: 'bubble popped' });
    this.game.hud.toast(`POPPED ${this.popped}/${BUBBLES}`, `+${pay} dollars${this.raining() ? ' - rain double pay' : ''}`);
    this.sound('/assets/audio/kenney-interface-sounds/success_001.ogg', 0.6);
    this.advance();
  }

  private corral() {
    if (!this.active || !this.gusting) return;
    const s = this.spots[this.idx];
    if (!s) return;
    this.gusting = false;
    s.x = s.bx; s.y = s.by; s.z = s.bz;
    this.game.hud.toast('CORRALLED', 'Bubble back in range - hold to pop it');
    this.sound('/assets/audio/kenney-interface-sounds/select_001.ogg', 0.5);
  }

  private advance() {
    this.idx++;
    if (this.idx >= BUBBLES) { this.finish(); return; }
    this.armCurrent();
  }

  private loseCurrent() {
    const s = this.spots[this.idx];
    if (s) s.popped = true;
    this.lost++;
    this.gusting = false;
    this.game.hud.toast('BUBBLE LOST', `Bubble ${this.idx + 1} drifted away - no pay`);
    this.sound('/assets/audio/kenney-interface-sounds/error_001.ogg', 0.4);
    this.advance();
  }

  private finish() {
    this.active = false; this.gusting = false;
    this.rounds++;
    if (this.lost === 0) {
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'bubble trouble round complete' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'bubble-trouble', text: `All 6 popped - +${PAY.gig} dollars` });
      this.game.hud.toast('SKY POPPED!', `All 6 bubbles popped - +${PAY.gig} dollars`);
      this.sound('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', 0.6);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'bubble-trouble', text: `${this.lost} bubble(s) lost - no gig payout` });
      this.game.hud.toast('ROUND OVER', `${this.popped}/6 popped - a lost bubble costs the gig`);
    }
    this.sheen.visible = false;
    this.setHud('');
  }

  private end(ok: boolean, why: string) {
    if (!this.active) return;
    this.active = false; this.gusting = false;
    if (!ok) {
      this.game.bus.emit('mission', { kind: 'fail', id: 'bubble-trouble', text: why });
      this.game.hud.toast('ROUND OVER', why);
    }
    this.sheen.visible = false;
    this.setHud('');
  }

  private sound(path: string, volume: number) {
    try { (this.game as any).audio?.play(path, { volume }); } catch { /* optional */ }
  }

  private syncBubbles() {
    // Bubbles are run only: nothing floats over the pavement when idle.
    if (!this.active) { this.bubbles.visible = false; this.sheen.visible = false; return; }
    const t = this.game.time;
    for (let i = 0; i < BUBBLES; i++) {
      const s = this.spots[i];
      if (!s || s.popped) { this._m.makeScale(0.001, 0.001, 0.001); this.bubbles.setMatrixAt(i, this._m); continue; }
      const current = this.active && i === this.idx;
      const y = Math.max(6.5, s.y + Math.sin(t * 1.6 + i * 1.3) * 0.22);
      const scale = current ? s.r * (1 + Math.sin(t * 5) * 0.08) : s.r * 0.85;
      this._m.makeTranslation(s.x, y, s.z).scale(new THREE.Vector3(scale, scale, scale));
      this.bubbles.setMatrixAt(i, this._m);
      this._c.setHex(COLOURS[i % COLOURS.length]);
      if (this.gusting && current) this._c.lerp(new THREE.Color(0xff5a3a), 0.55);
      this.bubbles.setColorAt(i, this._c);
      if (current && this.active) {
        this.sheen.visible = true;
        this.sheen.position.set(s.x, y, s.z);
        this.sheen.scale.setScalar(scale * 1.25);
        this.sheenMat.opacity = 0.12 + Math.sin(t * 6) * 0.05 + (this.raining() ? 0.04 : 0);
        this.sheenMat.color.setHex(this.gusting ? 0xff8a6a : 0xbfefff);
      }
    }
    if (!this.active || !this.spots[this.idx]) this.sheen.visible = false;
    this.bubbles.visible = true;
    this.bubbles.count = BUBBLES;
  }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const near = Math.hypot(cam.x - CX, cam.z - CZ) < NEAR;
    this.visible = near;
    this.group.visible = near;
    if (!near) { this.setHud(''); return; }
    const p = this.game.player.position;
    const hour = Math.floor(this.game.gfx.timeOfDay);

    if (!this.active) {
      this.sheen.visible = false;
      this.beam.setVisible(false);
      this.ring.setVisible(false); // ring and bubbles appear only during a round
      this.syncBubbles();
      this.blip.x = CX; this.blip.z = CZ; this.blip.color = '#7fe8ff'; this.blip.size = 8;
      if (Math.hypot(p.x - CX, p.z - CZ) < 40) this.game.frameBlips.push(this.blip);
      if (!this.game.dead && !this.game.player.vehicle && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 49) {
        (this.game as any).interact?.offer({
          id: 'bubble-trouble-start', x: CX, y: 1, z: CZ, r: 4.5, priority: 4,
          label: this.open() ? `Start pop round - 6 bubbles, finish pays ${PAY.gig} dollars` : `Bubble Trouble (closed - ${OPEN_H}:00-${CLOSE_H}:00)`,
          act: () => this.start(),
        });
      }
      this.setHud(this.open()
        ? `BUBBLE TROUBLE - 6 bubbles in 4 minutes, each ${PAY.petty} dollars, finish ${PAY.gig} dollars${this.raining() ? ' (rain: double pay)' : ''}${this.rounds ? ` - rounds ${this.rounds}` : ''}`
        : `BUBBLE TROUBLE - closed (open ${OPEN_H}:00-${CLOSE_H}:00) - hour ${hour}:00`);
      return;
    }

    this.left -= dt;
    if (this.left <= 0) { this.end(false, `Out of time on bubble ${this.idx + 1} of ${BUBBLES}`); return; }
    const s = this.spots[this.idx];
    if (!s) { this.end(false, 'No bubbles left'); return; }

    if (this.gusting) {
      this.gustLeft -= dt;
      s.x += this.gustDir.x * 2.3 * dt;
      s.z += this.gustDir.y * 2.3 * dt;
      // Keep the gust inside the pavement corner, never over a lane.
      const ox = s.x - CX, oz = s.z - CZ, od = Math.hypot(ox, oz);
      if (od > 4.5) { s.x = CX + (ox / od) * 4.5; s.z = CZ + (oz / od) * 4.5; }
      s.y = Math.max(6.5, s.by + Math.sin(this.game.time * 3) * 0.3);
      if (this.gustLeft <= 0) { this.loseCurrent(); return; }
    }
    this.syncBubbles();

    const pulse = 3 + Math.sin(this.game.time * 4) * 0.35;
    this.ring.set(s.x, 0.08, s.z, pulse);
    this.ring.setColor(this.gusting ? 0xff5a3a : 0x7fe8ff);
    this.ring.setVisible(true);
    this.beam.setTRS(s.x, 0, s.z, 1.5, 16, 1.5, 0);
    this.beam.setColor(this.gusting ? 0xff5a3a : 0x7fe8ff);
    this.beam.setVisible(true);
    this.blip.x = s.x; this.blip.z = s.z;
    this.blip.color = this.gusting ? '#ff5a3a' : this.raining() ? '#ffd25a' : '#7fe8ff';
    this.blip.size = 10;
    this.game.frameBlips.push(this.blip);

    if (!this.game.player.vehicle && (p.x - s.x) ** 2 + (p.z - s.z) ** 2 < 20.25) {
      if (this.gusting) {
        (this.game as any).interact?.offer({
          id: 'bubble-trouble-corral', x: s.x, y: 1.4, z: s.z, r: 4.5, priority: 5, hold: HOLD_T,
          label: `Corral bubble ${this.idx + 1}/${BUBBLES} - hold to work - ${Math.ceil(this.gustLeft)}s left`,
          act: () => this.corral(),
        });
      } else {
        (this.game as any).interact?.offer({
          id: 'bubble-trouble-pop', x: s.x, y: 1.4, z: s.z, r: 4.5, priority: 5, hold: HOLD_T,
          label: `Pop bubble ${this.idx + 1}/${BUBBLES} - hold to work, +${this.raining() ? PAY.petty * 2 : PAY.petty} dollars`,
          act: () => this.pop(),
        });
      }
    }
    const mins = Math.floor(Math.max(0, this.left) / 60), secs = Math.floor(Math.max(0, this.left) % 60);
    this.setHud(this.gusting
      ? `GUST - CORRAL BUBBLE ${this.idx + 1}/${BUBBLES} - ${Math.ceil(this.gustLeft)}s left - ${mins}:${String(secs).padStart(2, '0')}`
      : `BUBBLE ${this.idx + 1}/${BUBBLES} - ${mins}:${String(secs).padStart(2, '0')} left - ${this.raining() ? 'RAIN: double pay - ' : ''}${Math.round(Math.hypot(p.x - s.x, p.z - s.z))}m`);
  }

  busy(): boolean { return this.active; }

  debug() {
    return {
      active: this.active, visible: this.visible, popped: this.popped, lost: this.lost,
      idx: this.idx, timeLeft: Math.max(0, Math.round(this.left * 10) / 10),
      gusting: this.gusting, raining: this.raining(), open: this.open(),
      rounds: this.rounds, x: CX, z: CZ,
    };
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.setHud('');
    this.hud?.remove(); this.hud = null;
    try { this.bubbles.dispose(); this.ring.remove(); this.beam.remove(); } catch { /* already gone */ }
    this.sheenMat.dispose();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh && m.geometry !== this.sheen.geometry) m.geometry.dispose(); });
    this.sheen.geometry.dispose();
    delete (this.game as any).bubbleTrouble;
  }
}

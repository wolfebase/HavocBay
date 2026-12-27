/**
 * S775 - Sky Lantern Parade: light the harbour, one wish each.
 * Pavement parade on street x = -328 (-340, 176), hours 19:00-22:00. An interact
 * offer starts a 4-minute parade: 6 blipped launch points in order, hold
 * to work 1 s to release each lantern (one inst orb batch, uniqueBasic
 * glow halo), each pays PAY.petty. A gust (40% per point, guaranteed once)
 * drifts a rising lantern off course: hold to work 1 s to steer it back
 * or it pops and costs the gig. A golden lantern (20% per point) pays
 * double. Finishing all 6 with none popped pays PAY.gig. Weather wind
 * raises gust odds. One blip, at most 6 lantern handles, skip when the
 * camera is beyond 600 m.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { PAY } from '../systems/Bank';
import { props } from '../render/PropKit';

const CX = -340, CZ = 176; // pavement of street x = -328
const SPOT_DZ = [-48, -36, -28, 12, 20, 36]; // launch points along the pavement, clear of street z = 164
const ROUND_T = 240, LANTERNS = 6, HOLD_T = 1, GUST_P = 0.4, GUST_TIME = 11;
const GOLD_P = 0.2, OPEN_H = 19, CLOSE_H = 22, NEAR = 600;
const COLOURS = [0xff8a5a, 0xffd23f, 0xff5a8a, 0x7fe8ff, 0x9dff8a, 0xc39bff];

function paint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex);
  const n = g.attributes.position.count;
  const a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}

interface Lantern {
  x: number; z: number; y: number; bx: number; bz: number;
  state: 'pending' | 'rising' | 'gusting' | 'cruising' | 'popped';
  golden: boolean; rise: number; gustLeft: number; dx: number; dz: number; phase: number;
}

export class SkyLanternParade implements System {
  static anchor = { x: CX, z: CZ, r: 70 };
  private group = new THREE.Group();
  private lanterns!: InstBatch;
  private ring!: InstHandle;
  private beam!: InstHandle;
  private halo: THREE.Mesh;
  private haloMat = mats.uniqueBasic({ color: 0xffc06a, transparent: true, opacity: 0.4, blending: THREE.AdditiveBlending, depthWrite: false });
  private blip: Blip = { x: CX, z: CZ, color: '#ffc06a', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private visible = false;
  private active = false;
  private idx = 0;
  private launched = 0;
  private popped = 0;
  private left = 0;
  private rounds = 0;
  private gustCount = 0;
  private showLeft = 0; // lanterns stay lit this long after the parade ends
  private spots: Lantern[] = [];
  private _m = new THREE.Matrix4();
  private _c = new THREE.Color();

  constructor(private game: Game) {
    (game as any).skyLanternParade = this;
    this.group.name = 'sky-lantern-parade';
    this.group.userData.hero = true;
    game.gfx.scene.add(this.group);
    this.buildKit();
    this.lanterns = inst.batch('orb', LANTERNS, { owner: this.group });
    this.ring = inst.add('ring', { x: CX, y: 0.08, z: CZ, scale: 3, color: 0xffc06a, owner: this.group });
    this.beam = inst.add('beam', { x: CX, y: 0, z: CZ, scale: 1, color: 0xffc06a, owner: this.group });
    this.beam.setVisible(false);
    this.halo = new THREE.Mesh(new THREE.SphereGeometry(1.4, 14, 10), this.haloMat);
    this.halo.name = 'sky-lantern-halo';
    this.halo.castShadow = false;
    this.halo.visible = false;
    this.group.add(this.halo);
    this.resetSpots();
    this.load();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd9a0;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed) this.end(false, 'You went down mid-parade'); });
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'sky-lantern-parade', name: 'LANTERNS', glyph: 'L', bg: '#8a4a1a',
        rows: () => [
          { t: 'Sky Lantern Parade', s: this.active ? `Lantern ${this.idx + 1}/${LANTERNS} - ${Math.ceil(this.left)}s left` : this.open() ? `6 lanterns, each ${PAY.petty} dollars, finish ${PAY.gig} dollars` : `Closed - ${OPEN_H}:00-${CLOSE_H}:00`, c: '#ffc06a' },
          { t: 'Start the parade', s: this.active ? 'Parade live' : `Finish pays ${PAY.gig} dollars`, act: () => this.start() },
        ],
      });
    } catch { /* phone optional */ }
  }

  private open(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= OPEN_H && h < CLOSE_H;
  }

  private windy(): boolean {
    const w: any = (this.game as any).weather;
    if (w?.wind) { const v = w.wind; if (typeof v.length === 'function' && v.length() > 4) return true; }
    return typeof w?.name === 'string' && /wind|storm|gust/i.test(w.name);
  }

  private resetSpots() {
    this.spots = [];
    for (let i = 0; i < LANTERNS; i++) {
      const x = CX, z = CZ + SPOT_DZ[i];
      this.spots.push({ x, z, y: 2, bx: x, bz: z, state: 'pending', golden: false, rise: 0, gustLeft: 0, dx: 0, dz: 0, phase: i * 1.3 });
    }
  }

  private buildKit() {
    const parts: THREE.BufferGeometry[] = [];
    const box = (x: number, y: number, z: number, sx: number, sy: number, sz: number, hex: number, ry = 0) => {
      const g = new THREE.BoxGeometry(sx, sy, sz);
      if (ry) g.rotateY(ry);
      parts.push(paint(g.translate(x, y, z), hex));
    };
    const cyl = (x: number, y: number, z: number, rT: number, rB: number, h: number, hex: number, seg = 10) => {
      parts.push(paint(new THREE.CylinderGeometry(rT, rB, h, seg).translate(x, y, z), hex));
    };
    // Dressing: banner poles and baskets at each launch point.
    for (const dx of [-3, 3]) {
      cyl(CX + dx, 2.1, CZ + 6, 0.09, 0.11, 4.2, 0x4f3520, 6);
      box(CX + dx, 4.35, CZ + 6, 0.5, 0.5, 0.5, 0xff8a5a);
    }
    for (let i = 0; i < LANTERNS; i++) {
      const s = { x: CX, z: CZ + SPOT_DZ[i] };
      cyl(s.x, 0.35, s.z, 0.55, 0.65, 0.7, 0x8a5a34, 8); // basket
      cyl(s.x, 0.85, s.z, 0.12, 0.12, 0.3, 0xffc06a, 6); // unlit lantern stub
      cyl(s.x - 1.1, 1.1, s.z, 0.05, 0.05, 2.2, 0x4f3520, 6);
      cyl(s.x + 1.1, 1.1, s.z, 0.05, 0.05, 2.2, 0x4f3520, 6);
    }
    const geo = mergeGeometries(parts.map((g) => (g.index ? g.toNonIndexed() : g)), false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.8, metalness: 0.05 }));
    mesh.name = 'sky-lantern-kit';
    mesh.castShadow = false; mesh.receiveShadow = true;
    this.group.add(mesh);
    props.add(this.group, 'cart', { x: CX - 4.5, z: CZ + 3.6, rotY: 0.2, color: 0xffc06a });
    props.add(this.group, 'neon', { x: CX, y: 4.2, z: CZ + 6, text: 'SKY LANTERN', color: 0xffc06a });
    props.add(this.group, 'lamp', { x: CX - 5, z: CZ - 2 });
    props.add(this.group, 'floodlight', { x: CX - 5, z: CZ + 9 });
  }

  private start() {
    if (this.disposed || this.active || this.game.dead || this.game.player.vehicle) return;
    if (!this.open()) { this.game.hud.toast('SKY LANTERN PARADE', `Closed - ${OPEN_H}:00-${CLOSE_H}:00`); return; }
    const p = this.game.player.position;
    if (Math.hypot(p.x - CX, p.z - CZ) > 8) { this.game.hud.toast('SKY LANTERN PARADE', 'Go to the lantern hub first'); return; }
    this.active = true; this.idx = 0; this.launched = 0; this.popped = 0; this.left = ROUND_T;
    this.gustCount = 0; this.showLeft = 0;
    this.resetSpots();
    this.armCurrent();
    this.game.bus.emit('mission', { kind: 'start', id: 'sky-lantern-parade', text: 'Launch 6 sky lanterns in 4 minutes' });
    this.game.hud.toast('SKY LANTERN PARADE', `6 lanterns in 4 minutes - each ${PAY.petty} dollars, golden double, finish ${PAY.gig} dollars`);
    this.sound('/assets/audio/kenney-interface-sounds/select_001.ogg', 0.5);
  }

  private armCurrent() {
    const s = this.spots[this.idx];
    if (!s) return;
    s.golden = Math.random() < GOLD_P;
    s.state = 'pending';
  }

  private launch() {
    if (!this.active) return;
    const s = this.spots[this.idx];
    if (!s || s.state !== 'pending') return;
    s.state = 'rising'; s.rise = 0; s.y = 2;
    this.launched++;
    const pay = s.golden ? PAY.petty * 2 : PAY.petty;
    this.game.bus.emit('cash', { amount: pay, reason: s.golden ? 'golden sky lantern' : 'sky lantern launched' });
    this.game.hud.toast(s.golden ? `GOLDEN LANTERN ${this.launched}/${LANTERNS}` : `LANTERN ${this.launched}/${LANTERNS}`,
      s.golden ? `Golden wish - double pay, +${pay} dollars` : `Wish sent skyward - +${pay} dollars`);
    this.sound('/assets/audio/kenney-interface-sounds/success_001.ogg', 0.6);
    // Gust rolls in just after release, not on every point.
    if ((this.gustCount === 0 && this.idx >= 3) || Math.random() < (this.windy() ? GUST_P + 0.25 : GUST_P)) {
      this.gustCount++;
      this._pendingGust = true;
    }
  }

  private _pendingGust = false;

  private steer() {
    const s = this.spots[this.idx];
    if (!this.active || !s || s.state !== 'gusting') return;
    s.state = 'cruising';
    this.game.hud.toast('STEERED BACK', 'Lantern back on course - it will keep burning');
    this.sound('/assets/audio/kenney-interface-sounds/select_001.ogg', 0.5);
    this.advance();
  }

  private popCurrent() {
    const s = this.spots[this.idx];
    if (!s) return;
    s.state = 'popped'; this.popped++;
    this.game.hud.toast('LANTERN POPPED', `Lantern ${this.idx + 1} drifted off and popped - no gig payout`);
    this.sound('/assets/audio/kenney-interface-sounds/error_001.ogg', 0.5);
    this.advance();
  }

  private advance() {
    this.idx++;
    if (this.idx >= LANTERNS) { this.finish(); return; }
    this.armCurrent();
  }

  private finish() {
    this.active = false;
    this.rounds++;
    this.showLeft = 25;
    if (this.popped === 0) {
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'sky lantern parade complete' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'sky-lantern-parade', text: `All 6 lanterns lit the harbour - +${PAY.gig} dollars` });
      this.game.hud.toast('HARBOUR LIT!', `All 6 lanterns flying - +${PAY.gig} dollars`);
      this.sound('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', 0.6);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'sky-lantern-parade', text: `${this.popped} lantern(s) popped - no gig payout` });
      this.game.hud.toast('PARADE OVER', `${this.launched}/${LANTERNS} launched - a popped lantern costs the gig`);
    }
    this.save();
    this.setHud('');
  }

  private end(ok: boolean, why: string) {
    if (!this.active) return;
    this.active = false;
    if (!ok) {
      this.game.bus.emit('mission', { kind: 'fail', id: 'sky-lantern-parade', text: why });
      this.game.hud.toast('PARADE OVER', why);
    }
    this.setHud('');
  }

  private sound(path: string, volume: number) {
    try { (this.game as any).audio?.play(path, { volume }); } catch { /* optional */ }
  }

  private load() { try { const s = JSON.parse(localStorage.getItem('havocbay-sky-lantern-parade') ?? '{}'); this.rounds = Number(s.rounds) || 0; } catch { /* first run */ } }
  private save() { try { localStorage.setItem('havocbay-sky-lantern-parade', JSON.stringify({ rounds: this.rounds })); } catch { /* private mode */ } }

  private syncLanterns(dt: number) {
    const t = this.game.time;
    for (let i = 0; i < LANTERNS; i++) {
      const s = this.spots[i];
      if (!s || s.state === 'pending' || s.state === 'popped') {
        this._m.makeScale(0.001, 0.001, 0.001);
        this.lanterns.setMatrixAt(i, this._m);
        continue;
      }
      if (s.state === 'rising') {
        s.rise += dt;
        s.y = 2 + Math.min(1, s.rise / 3.5) * 22;
        s.x = s.bx + Math.sin(t * 1.4 + s.phase) * 0.6;
        s.z = s.bz + Math.cos(t * 1.1 + s.phase) * 0.6;
        if (s.rise > 3.5) {
          if (this._pendingGust && i === this.idx) {
            this._pendingGust = false;
            s.state = 'gusting'; s.gustLeft = GUST_TIME;
            const ang = Math.random() * Math.PI * 2;
            s.dx = Math.cos(ang); s.dz = Math.sin(ang);
            this.game.hud.toast('GUST!', 'Hold to work 1 s to steer the lantern back');
            this.sound('/assets/audio/kenney-interface-sounds/error_001.ogg', 0.4);
          } else {
            s.state = 'cruising';
            if (i === this.idx) this.advance();
          }
        }
      } else if (s.state === 'gusting') {
        s.gustLeft -= dt;
        s.x += s.dx * 2.6 * dt;
        s.z += s.dz * 2.6 * dt;
        s.y = 24 + Math.sin(t * 3 + s.phase) * 0.8;
        if (s.gustLeft <= 0) {
          this._m.makeScale(0.001, 0.001, 0.001);
          this.lanterns.setMatrixAt(i, this._m);
          this.popCurrent();
          return; // advance() re-arms; sync again next frame
        }
      } else { // cruising
        s.x += Math.sin(t * 0.35 + s.phase) * 0.25 * dt + 0.35 * dt;
        s.z += Math.cos(t * 0.28 + s.phase) * 0.25 * dt;
        s.y = 24 + Math.sin(t * 0.9 + s.phase) * 1.1;
      }
      const scale = s.golden ? 1.15 : 0.95;
      this._m.makeTranslation(s.x, s.y, s.z).scale(new THREE.Vector3(scale, scale * 1.25, scale));
      this.lanterns.setMatrixAt(i, this._m);
      this._c.setHex(s.golden ? 0xffd23f : COLOURS[i % COLOURS.length]);
      if (s.state === 'gusting') this._c.lerp(new THREE.Color(0xff5a3a), 0.5);
      this.lanterns.setColorAt(i, this._c);
    }
    this.lanterns.visible = true;
    this.lanterns.count = LANTERNS;
    // Halo follows the newest flying lantern.
    const cur = this.active ? this.spots[this.idx] : this.spots[this.launched - 1];
    if (cur && cur.state !== 'pending' && cur.state !== 'popped' && (this.active || this.showLeft > 0)) {
      this.halo.visible = true;
      this.halo.position.set(cur.x, cur.y, cur.z);
      this.halo.scale.setScalar(1 + Math.sin(t * 5) * 0.15);
      this.haloMat.opacity = 0.28 + Math.sin(t * 6) * 0.1;
      this.haloMat.color.setHex(cur.golden ? 0xffd23f : 0xffc06a);
    } else {
      this.halo.visible = false;
    }
  }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const near = Math.hypot(cam.x - CX, cam.z - CZ) < NEAR;
    this.visible = near;
    this.group.visible = near;
    if (!near) { this.setHud(''); return; }
    if (!this.active && this.showLeft > 0) {
      this.showLeft -= dt;
      this.syncLanterns(dt);
      if (this.showLeft <= 0) this.resetSpots();
    }
    const p = this.game.player.position;
    const hour = Math.floor(this.game.gfx.timeOfDay);

    if (!this.active) {
      this.beam.setVisible(false);
      this.ring.set(CX, 0.08, CZ, 3.4 + Math.sin(this.game.time * 3) * 0.3);
      this.ring.setColor(this.open() ? 0xffc06a : 0x5a6a72);
      this.ring.setVisible(true);
      if (this.showLeft <= 0) this.syncLanterns(0);
      this.blip.x = CX; this.blip.z = CZ; this.blip.color = '#ffc06a'; this.blip.size = 8;
      if (Math.hypot(p.x - CX, p.z - CZ) < 40) this.game.frameBlips.push(this.blip);
      if (!this.game.dead && !this.game.player.vehicle && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 49) {
        (this.game as any).interact?.offer({
          id: 'sky-lantern-parade-start', x: CX, y: 1, z: CZ, r: 4.5, priority: 4,
          label: this.open() ? `Start lantern parade - 6 wishes, finish pays ${PAY.gig} dollars` : `Sky Lantern Parade (closed - ${OPEN_H}:00-${CLOSE_H}:00)`,
          act: () => this.start(),
        });
      }
      this.setHud(this.open()
        ? `SKY LANTERN PARADE - 6 lanterns in 4 minutes, each ${PAY.petty} dollars, golden double, finish ${PAY.gig} dollars${this.windy() ? ' (wind: gustier)' : ''}${this.rounds ? ` - parades ${this.rounds}` : ''}`
        : `SKY LANTERN PARADE - closed (open ${OPEN_H}:00-${CLOSE_H}:00) - hour ${hour}:00`);
      return;
    }

    this.left -= dt;
    if (this.left <= 0) { this.end(false, `Out of time on lantern ${this.idx + 1} of ${LANTERNS}`); return; }
    const s = this.spots[this.idx];
    if (!s) { this.end(false, 'No lanterns left'); return; }

    this.syncLanterns(dt);
    const pulse = 3 + Math.sin(this.game.time * 4) * 0.35;
    this.ring.set(s.bx, 0.08, s.bz, pulse);
    this.ring.setColor(s.state === 'gusting' ? 0xff5a3a : s.golden ? 0xffd23f : 0xffc06a);
    this.ring.setVisible(true);
    this.beam.setTRS(s.bx, 0, s.bz, 1.5, 14, 1.5, 0);
    this.beam.setColor(s.state === 'gusting' ? 0xff5a3a : 0xffc06a);
    this.beam.setVisible(true);
    this.blip.x = s.bx; this.blip.z = s.bz;
    this.blip.color = s.state === 'gusting' ? '#ff5a3a' : s.golden ? '#ffd23f' : '#ffc06a';
    this.blip.size = 10;
    this.game.frameBlips.push(this.blip);

    if (!this.game.player.vehicle && (p.x - s.bx) ** 2 + (p.z - s.bz) ** 2 < 20.25) {
      if (s.state === 'gusting') {
        (this.game as any).interact?.offer({
          id: 'sky-lantern-steer', x: s.bx, y: 1.4, z: s.bz, r: 4.5, priority: 5, hold: HOLD_T,
          label: `Steer lantern ${this.idx + 1}/${LANTERNS} back - hold to work - ${Math.ceil(s.gustLeft)}s left`,
          act: () => this.steer(),
        });
      } else if (s.state === 'pending') {
        (this.game as any).interact?.offer({
          id: 'sky-lantern-launch', x: s.bx, y: 1.4, z: s.bz, r: 4.5, priority: 5, hold: HOLD_T,
          label: `Release lantern ${this.idx + 1}/${LANTERNS} - hold to work, +${s.golden ? PAY.petty * 2 : PAY.petty} dollars${s.golden ? ' GOLDEN' : ''}`,
          act: () => this.launch(),
        });
      }
    }
    const mins = Math.floor(Math.max(0, this.left) / 60), secs = Math.floor(Math.max(0, this.left) % 60);
    this.setHud(s.state === 'gusting'
      ? `GUST - STEER LANTERN ${this.idx + 1}/${LANTERNS} - ${Math.ceil(s.gustLeft)}s left - ${mins}:${String(secs).padStart(2, '0')}`
      : `LANTERN ${this.idx + 1}/${LANTERNS} - ${mins}:${String(secs).padStart(2, '0')} left - ${Math.round(Math.hypot(p.x - s.bx, p.z - s.bz))}m`);
  }

  busy(): boolean { return this.active; }

  debug() {
    return {
      active: this.active, visible: this.visible, launched: this.launched, popped: this.popped,
      idx: this.idx, timeLeft: Math.max(0, Math.round(this.left * 10) / 10),
      gusting: this.active && this.spots[this.idx]?.state === 'gusting',
      windy: this.windy(), open: this.open(), rounds: this.rounds, x: CX, z: CZ,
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
    try { this.lanterns.dispose(); this.ring.remove(); this.beam.remove(); } catch { /* already gone */ }
    this.haloMat.dispose();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh && m.geometry !== this.halo.geometry) m.geometry.dispose(); });
    this.halo.geometry.dispose();
    delete (this.game as any).skyLanternParade;
  }
}

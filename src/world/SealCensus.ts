/**
 * S782 - Harbour Seal Census: count, tag, feed the bay.
 * At the low-tide rocks (fallback -369, 205), hours 07:00-11:00, an
 * interact offer starts a 4-minute census: 5 blipped seal rocks in order,
 * hold to work 1 s to count each for PAY.petty (tagged seals pay double).
 * A shy seal (40% per rock, at least one) slips away - hold to work 1 s
 * to call it back or lose that rock. Finishing all 5 rocks pays PAY.job.
 * Extends LowTide (debug phase/active, ?) and WildlifeCensus (debug
 * counts/total, ?). Five seal meshes, one blip, SharedInst markers only.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from '../systems/Bank';

const CX = -369, CZ = 205;
const ROUND_T = 240, HOLD_T = 1, OPEN_H = 7, CLOSE_H = 11, NEAR = 600, FLEE_T = 9;
const SHY_P = 0.4, TAGGED_P = 0.2;
const ROCK_OFF: [number, number][] = [[-14, 7], [12, -11], [21, 12], [-9, -19], [5, 23]];
const GREYS = [0x8a8f96, 0x9aa0a8, 0x7d838c, 0xa3aab2, 0x868d95];

function paint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex);
  const n = g.attributes.position.count;
  const a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
const flat = (g: THREE.BufferGeometry) => { const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n; };

interface Rock { x: number; z: number; y: number; shy: boolean; tagged: boolean; fled: boolean; fledOnce: boolean; done: boolean; lost: boolean; }

export class SealCensus implements System {
  static anchor = { x: CX, z: CZ, r: 60 };
  private group = new THREE.Group();
  private seals: THREE.Mesh[] = [];
  private rocks: Rock[] = [];
  private order: number[] = [];
  private ring!: InstHandle;
  private beam!: InstHandle;
  private tags: InstHandle[] = [];
  private blip: Blip = { x: CX, z: CZ, color: '#7fe8ff', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private idx = 0;
  private left = 0;
  private counted = 0;
  private fledLeft = 0;
  private fedT = 0;
  private feedReadyAt = 0;
  private feedWindowUntil = -1;
  private completedToday = 0;
  private best = 0;
  private sealOffX = new Float32Array(5);
  private sealOffZ = new Float32Array(5);
  private sealHome = new Float32Array(5);

  constructor(private game: Game) {
    (game as any).sealCensus = this;
    this.group.name = 'seal-census';
    game.gfx.scene.add(this.group);
    this.load();
    for (let i = 0; i < 5; i++) {
      const rx = CX + ROCK_OFF[i][0], rz = CZ + ROCK_OFF[i][1];
      this.rocks.push({ x: rx, z: rz, y: this.ground(rx, rz), shy: false, tagged: false, fled: false, fledOnce: false, done: false, lost: false });
      this.sealHome[i] = (i * 1.31) % Math.PI * 2;
    }
    this.buildKit();
    for (let i = 0; i < 5; i++) {
      const seal = new THREE.Mesh(this.sealGeometry(i), mats.std({ vertexColors: true, roughness: 0.55 }));
      seal.castShadow = false;
      seal.position.set(this.rocks[i].x, this.rocks[i].y + 0.35, this.rocks[i].z);
      seal.rotation.y = this.sealHome[i];
      this.group.add(seal);
      this.seals.push(seal);
      const tag = inst.add('orb', { x: this.rocks[i].x, y: this.rocks[i].y + 0.9, z: this.rocks[i].z, scale: 0.14, color: 0xffd23f, owner: this.group });
      tag.setVisible(false);
      this.tags.push(tag);
    }
    this.ring = inst.add('ring', { x: CX, y: 0.1, z: CZ, scale: 3, color: 0x7fe8ff, owner: this.group });
    this.ring.setVisible(false);
    this.beam = inst.add('beam', { x: CX, y: 0, z: CZ, scale: 1.2, color: 0x7fe8ff, owner: this.group });
    this.beam.setVisible(false);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#c9f2ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed) this.end(false, 'You went down mid-census'); });
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'seal-census', name: 'SEALS', glyph: 'S', bg: '#1a5a6a',
        rows: () => [
          { t: 'Seal Census', s: this.active ? `Rock ${this.idx + 1}/5 - ${Math.ceil(this.left)}s left` : this.open() ? `5 rocks, each ${PAY.petty} dollars, finish ${PAY.job} dollars` : `Closed - ${OPEN_H}:00-${CLOSE_H}:00`, c: '#7fe8ff' },
          { t: 'Start a census', s: this.active ? 'Census live' : `Finish pays ${PAY.job} dollars`, act: () => this.start() },
          { t: 'Feed the seals', s: this.completedToday > 0 ? `${PAY.petty} dollars - treats for the bay` : 'Finish a census first', act: () => this.feed() },
        ],
      });
    } catch { /* phone optional */ }
  }

  private ground(x: number, z: number): number {
    try { const h = this.game.city.heightAt(x, z); if (Number.isFinite(h)) return h; } catch { /* flat fallback */ }
    return 0;
  }
  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= OPEN_H && h < CLOSE_H; }
  private tideExposed(): boolean {
    try { const d = this.game.feature<any>('LowTide')?.debug?.(); return d?.phase === 'exposed' || d?.active === true; } catch { return false; }
  }
  private bayTotal(): number {
    try { const d = this.game.feature<any>('WildlifeCensus')?.debug?.(); return typeof d?.total === 'number' ? d.total : -1; } catch { return -1; }
  }
  private sound(file: string) {
    try { (this.game as any).audio?.play(`/assets/audio/kenney-interface-sounds/${file}`, { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) }); } catch { /* audio optional */ }
  }
  private load() { try { const s = JSON.parse(localStorage.getItem('havocbay-seal-census') ?? '{}'); this.best = Number(s.best) || 0; } catch { /* first run */ } }
  private save() { try { localStorage.setItem('havocbay-seal-census', JSON.stringify({ best: this.best })); } catch { /* private mode */ } }

  private buildKit() {
    const parts: THREE.BufferGeometry[] = [];
    const box = (x: number, y: number, z: number, sx: number, sy: number, sz: number, hex: number, ry = 0) => {
      const g = new THREE.BoxGeometry(sx, sy, sz);
      if (ry) g.rotateY(ry);
      parts.push(paint(flat(g.translate(x, y, z)), hex));
    };
    const rock = (x: number, y: number, z: number, s: number, hex: number) => {
      const g = new THREE.SphereGeometry(s, 10, 7).scale(1.5, 0.42, 1.1).translate(x, y, z);
      parts.push(paint(flat(g), hex));
    };
    for (let i = 0; i < 5; i++) {
      const r = this.rocks[i];
      rock(r.x, r.y + 0.1, r.z, 2.1, 0x8f8a7c);
      rock(r.x + 2.4, r.y + 0.06, r.z + 1.2, 1.3, 0x7e7a6e);
      rock(r.x - 2.2, r.y + 0.06, r.z - 1.4, 1.1, 0x9a958a);
    }
    const y0 = this.ground(CX, CZ);
    box(CX - 0.6, y0 + 0.7, CZ, 0.12, 1.4, 0.12, 0x5e4526);
    box(CX + 0.6, y0 + 0.7, CZ, 0.12, 1.4, 0.12, 0x5e4526);
    box(CX, y0 + 1.55, CZ, 1.8, 0.1, 0.5, 0x3f9a44, 0.2);
    box(CX, y0 + 1.15, CZ, 1.5, 0.7, 0.06, 0x2a6f8a, 0.2);
    box(CX + 0.9, y0 + 1.6, CZ, 0.08, 1.6, 0.08, 0x777777);
    box(CX + 0.9, y0 + 2.55, CZ, 0.22, 0.22, 0.22, 0xffd76a);
    const geo = mergeGeometries(parts, false);
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85 }));
    mesh.receiveShadow = true;
    this.group.add(mesh);
  }

  private sealGeometry(i: number): THREE.BufferGeometry {
    const parts: THREE.BufferGeometry[] = [];
    const add = (g: THREE.BufferGeometry, hex: number) => parts.push(paint(flat(g), hex));
    const grey = GREYS[i % GREYS.length], dark = 0x5a6068;
    add(new THREE.SphereGeometry(0.85, 12, 8).scale(1.45, 0.5, 0.72).translate(0, 0.35, 0), grey);
    add(new THREE.SphereGeometry(0.34, 10, 7).translate(1.05, 0.62, 0), grey);
    add(new THREE.SphereGeometry(0.1, 6, 5).translate(1.28, 0.72, 0.13), dark);
    add(new THREE.SphereGeometry(0.1, 6, 5).translate(1.28, 0.72, -0.13), dark);
    add(new THREE.BoxGeometry(0.55, 0.12, 0.28).rotateY(0.5).translate(-1.05, 0.3, 0.28), dark);
    add(new THREE.BoxGeometry(0.55, 0.12, 0.28).rotateY(-0.5).translate(-1.05, 0.3, -0.28), dark);
    add(new THREE.CylinderGeometry(0.08, 0.12, 0.5, 6).rotateZ(1.2).translate(-0.95, 0.4, 0), dark);
    return mergeGeometries(parts, false) ?? new THREE.SphereGeometry(0.5, 8, 6);
  }

  private start() {
    if (this.active || !this.open() || this.disposed) return;
    this.order = [0, 1, 2, 3, 4];
    for (let i = 4; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [this.order[i], this.order[j]] = [this.order[j], this.order[i]]; }
    for (const r of this.rocks) { r.shy = Math.random() < SHY_P; r.tagged = Math.random() < TAGGED_P; r.fled = false; r.fledOnce = false; r.done = false; r.lost = false; }
    if (!this.rocks.some((r) => r.shy)) this.rocks[this.order[1]].shy = true;
    if (!this.rocks.some((r) => r.tagged)) this.rocks[this.order[3]].tagged = true;
    this.active = true; this.idx = 0; this.left = ROUND_T; this.counted = 0; this.fedT = 0;
    for (let i = 0; i < 5; i++) { this.sealOffX[i] = 0; this.sealOffZ[i] = 0; this.seals[i].visible = true; this.tags[i].setVisible(false); }
    this.game.bus.emit('mission', { kind: 'start', id: 'seal-census', text: 'Count 5 seal rocks' });
    this.game.bus.emit('toast', { big: 'SEAL CENSUS', small: this.tideExposed() ? 'Low tide is exposed - seals are out on the rocks' : 'Count 5 seal rocks in order - hold to work at each' });
    this.sound('confirmation_001.ogg');
  }

  private advance() {
    this.idx++;
    if (this.idx >= 5) this.end(true);
  }

  private countCurrent() {
    const r = this.rocks[this.order[this.idx]];
    if (!r || r.done || r.lost) return;
    if (r.shy && !r.fledOnce) {
      r.fled = true; r.fledOnce = true; this.fledLeft = FLEE_T;
      this.game.bus.emit('toast', { big: 'SHY SEAL!', small: 'It slipped into the water - call it back before it vanishes' });
      this.sound('drop_001.ogg');
      return;
    }
    const pay = r.tagged ? PAY.petty * 2 : PAY.petty;
    r.done = true; this.counted++;
    this.game.bus.emit('cash', { amount: pay, reason: 'seal census count' });
    if (r.tagged) {
      this.tags[this.order[this.idx]].set(this.rocks[this.order[this.idx]].x, r.y + 0.95, r.z, 0.16);
      this.tags[this.order[this.idx]].setColor(0xffd23f);
      this.tags[this.order[this.idx]].setVisible(true);
    }
    this.game.bus.emit('toast', { big: `SEAL COUNTED ${this.counted}/5`, small: r.tagged ? `Tagged seal - double pay +${pay} dollars` : `+${pay} dollars` });
    this.sound('bong_001.ogg');
    this.advance();
  }

  private recall() {
    const r = this.rocks[this.order[this.idx]];
    if (!r || !r.fled) return;
    r.fled = false; this.fledLeft = 0;
    this.game.bus.emit('toast', { big: 'SEAL BACK!', small: 'Called it back - count it now' });
    this.sound('select_001.ogg');
  }

  private loseCurrent() {
    const r = this.rocks[this.order[this.idx]];
    if (!r) return;
    r.lost = true; r.fled = false;
    this.seals[this.order[this.idx]].visible = false;
    this.game.bus.emit('toast', { big: 'SEAL LOST', small: 'It vanished into the bay - that rock goes uncounted' });
    this.sound('error_001.ogg');
    this.advance();
  }

  private feed() {
    if (this.active || this.completedToday <= 0 || this.game.time < this.feedReadyAt || this.disposed) return;
    if (this.game.player.cash < PAY.petty) { this.game.bus.emit('toast', { big: 'NO CASH', small: `${PAY.petty} dollars for fish treats` }); return; }
    this.game.bus.emit('cash', { amount: -PAY.petty, reason: 'seal treats' });
    this.feedReadyAt = this.game.time + 30;
    this.fedT = 12;
    this.game.bus.emit('toast', { big: 'SEALS FED', small: 'The whole bay belly-flops for fish treats' });
    this.sound('pluck_002.ogg');
  }

  private end(ok: boolean, why = '') {
    if (!this.active) return;
    this.active = false; this.ring.setVisible(false); this.beam.setVisible(false);
    if (ok) {
      this.completedToday++;
      this.feedWindowUntil = this.game.time + 45;
      if (this.counted > this.best) { this.best = this.counted; this.save(); }
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'seal census complete' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'seal-census' });
      const bay = this.bayTotal();
      this.game.bus.emit('toast', { big: 'CENSUS COMPLETE', small: `${this.counted}/5 rocks counted +${PAY.job} dollars${bay >= 0 ? ` - bay census total ${bay}` : ''}` });
      this.sound('bong_001.ogg');
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'seal-census' });
      this.game.bus.emit('toast', { big: 'CENSUS FAILED', small: why || 'The morning window closed' });
    }
  }

  busy(): boolean { return this.active; }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const camFar = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 > NEAR * NEAR;
    this.group.visible = !camFar;
    if (camFar) { this.setHud(''); this.ring.setVisible(false); this.beam.setVisible(false); return; }
    if (this.fedT > 0) this.fedT -= dt;
    const t = this.game.time;
    for (let i = 0; i < 5; i++) {
      const s = this.seals[i];
      if (!s.visible) continue;
      const r = this.rocks[i];
      const tx = r.fled ? Math.sin(this.sealHome[i]) * 5 : 0;
      const tz = r.fled ? Math.cos(this.sealHome[i]) * 5 : 0;
      this.sealOffX[i] += (tx - this.sealOffX[i]) * Math.min(1, dt * 2.2);
      this.sealOffZ[i] += (tz - this.sealOffZ[i]) * Math.min(1, dt * 2.2);
      const amp = this.fedT > 0 ? 0.22 : 0.05;
      s.position.set(r.x + this.sealOffX[i], r.y + 0.35 + Math.abs(Math.sin(t * 2.2 + i * 1.4)) * amp, r.z + this.sealOffZ[i]);
      s.rotation.z = Math.sin(t * 1.8 + i) * 0.06;
      s.rotation.y = this.sealHome[i] + (r.fled ? 0.6 : 0);
    }
    const p = this.game.player.position;
    const onFoot = !this.game.player.vehicle && !this.game.dead;
    const nearStart = onFoot && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 20.25;

    if (!this.active) {
      if (nearStart) {
        if (this.completedToday > 0 && t < this.feedWindowUntil && t >= this.feedReadyAt) {
          (this.game as any).interact?.offer({ id: 'seal-feed', x: CX, y: 1, z: CZ, r: 4.5, priority: 6, hold: HOLD_T, label: `Feed the seals - ${PAY.petty} dollars`, act: () => this.feed() });
        } else if (this.open()) {
          (this.game as any).interact?.offer({ id: 'seal-census-start', x: CX, y: 1, z: CZ, r: 4.5, priority: 5, hold: HOLD_T, label: `Start seal census - 5 rocks, each ${PAY.petty} dollars, finish ${PAY.job} dollars`, act: () => this.start() });
        }
      }
      const camNear = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < 40000;
      this.setHud(camNear ? (this.open() ? `SEAL CENSUS - 5 rocks, each ${PAY.petty} dollars, finish ${PAY.job} dollars - best ${this.best}/5` : `SEAL CENSUS - open ${OPEN_H}:00-${CLOSE_H}:00 - best ${this.best}/5`) : '');
      return;
    }

    this.left -= dt;
    if (this.left <= 0 || this.game.gfx.timeOfDay >= CLOSE_H) { this.end(false, this.game.gfx.timeOfDay >= CLOSE_H ? 'The 11:00 window closed' : 'Out of time'); return; }
    const ri = this.order[this.idx];
    const r = this.rocks[ri];
    if (!r) { this.end(false); return; }
    if (r.fled) {
      this.fledLeft -= dt;
      if (this.fledLeft <= 0) { this.loseCurrent(); return; }
    }
    const pulse = 3 + Math.sin(t * 4) * 0.35;
    this.ring.set(r.x, r.y + 0.12, r.z, pulse);
    this.ring.setColor(r.fled ? 0xff5a3a : 0x7fe8ff);
    this.ring.setVisible(true);
    this.beam.setTRS(r.x, r.y, r.z, 1.4, 16, 1.4, 0);
    this.beam.setColor(r.fled ? 0xff5a3a : 0x7fe8ff);
    this.beam.setVisible(true);
    this.blip.x = r.x; this.blip.z = r.z; this.blip.color = r.fled ? '#ff5a3a' : '#7fe8ff'; this.blip.size = 9;
    this.game.frameBlips.push(this.blip);

    if (onFoot && (p.x - r.x) ** 2 + (p.z - r.z) ** 2 < 20.25) {
      if (r.fled) {
        (this.game as any).interact?.offer({ id: 'seal-recall', x: r.x, y: 1, z: r.z, r: 4.5, priority: 6, hold: HOLD_T, label: `Call seal ${this.idx + 1}/5 back - hold to work - ${Math.ceil(this.fledLeft)}s left`, act: () => this.recall() });
      } else {
        (this.game as any).interact?.offer({ id: 'seal-count', x: r.x, y: 1, z: r.z, r: 4.5, priority: 6, hold: HOLD_T, label: `Count seal ${this.idx + 1}/5 - hold to work - +${PAY.petty} dollars`, act: () => this.countCurrent() });
      }
    }
    const mins = Math.floor(Math.max(0, this.left) / 60), secs = Math.floor(Math.max(0, this.left) % 60);
    this.setHud(`SEAL ${this.idx + 1}/5${r.fled ? ` - SHY! ${Math.ceil(this.fledLeft)}s to call back` : ''} - ${mins}:${String(secs).padStart(2, '0')} left - counted ${this.counted}${this.tideExposed() ? ' - low tide exposed' : ''}`);
  }

  debug() {
    return {
      active: this.active, visible: this.group.visible, counted: this.counted, idx: this.idx,
      timeLeft: this.active ? Math.round(this.left * 10) / 10 : 0, open: this.open(),
      tideExposed: this.tideExposed(), bayTotal: this.bayTotal(),
      completedToday: this.completedToday, best: this.best, x: CX, z: CZ,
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
    try { this.ring.remove(); this.beam.remove(); for (const t of this.tags) t.remove(); } catch { /* already gone */ }
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    delete (this.game as any).sealCensus;
  }
}

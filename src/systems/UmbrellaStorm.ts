/**
 * S1480 - Umbrella Storm: anchor the canopy before it walks away.
 * At rest: only a lettered UMBRELLA sign and one 2.5 m ring on the east
 * pavement at 257, 123 (ground y 0). A gust front
 * then lifts six beach umbrellas one by one along a run row on the same
 * pavement. An anchored umbrella holds, but a flying umbrella tips its
 * neighbour loose, so the exposed southern edge must be staked first and
 * the work done inward - chasing the first umbrella that moves loses the
 * chain. Anchor all 6 in 3 minutes for PAY.petty; each anchor pays PAY.petty
 * and a flight past 6 m costs 10 s. Real wind via game.weather when present,
 * else a local gust timer. Run umbrellas appear only while a storm is live.
 */
import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';

const CX = 257, CZ = 123; // rest front on the east pavement of street x=246, ground y 0
const ROW_X = 258.2;
const ROW_Z0 = 119, ROW_STEP = 1.6, COUNT = 6; // run-only row, 119..127, east edge leaves 2 m to walk
const START_X = 257, START_Z = 123; // ring centre
const NEAR = 320;
const RUN_S = 180;
const PENALTY_DIST = 6, PENALTY_S = 10, MAX_DRIFT = 8;

const CANOPY = [0xefe6c8, 0x3f5a47, 0x8d4f3f, 0xefe6c8, 0x3f5a47, 0xd9a441]; // cream, dark green, oxblood, one yellow

const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _p = new THREE.Vector3();
const _s = new THREE.Vector3();
const _up = new THREE.Vector3(0, 1, 0);
const _axis = new THREE.Vector3(1, 0, 0);
const _c = new THREE.Color();

interface Umb { homeX: number; homeZ: number; x: number; z: number; y: number; tilt: number; anchored: boolean; flying: boolean; loose: boolean; penalized: boolean; phase: number; }

export class UmbrellaStorm implements System {
  static anchor = { x: CX, z: CZ, r: 60 };
  private group = new THREE.Group();
  private canopies: InstBatch | null = null;
  private poles: InstBatch | null = null;
  private startRing!: InstHandle;
  private rings: InstHandle[] = [];
  private umbrellas: Umb[] = [];
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private timeLeft = 0;
  private gustIn = 0;
  private gustAcc = 0;
  private windX = 0.3;
  private windZ = 1;
  private prevWeather: string | null = null;
  private wins = 0;
  private storms = 0;
  private idleT = 0;

  constructor(private game: Game) {
    (game as any).umbrellaStorm = this;
    this.group.name = 'umbrella-storm';
    this.game.gfx.scene.add(this.group);
    for (let i = 0; i < COUNT; i++) {
      const hx = ROW_X + (i % 2 ? 0.7 : -0.7);
      this.umbrellas.push({ homeX: hx, homeZ: ROW_Z0 + i * ROW_STEP, x: hx, z: ROW_Z0 + i * ROW_STEP, y: 0, tilt: 0, anchored: false, flying: false, loose: false, penalized: false, phase: i * 1.3 });
    }
    this.buildRest();
    this.canopies = inst.batch('cone', COUNT, { owner: this.group });
    this.poles = inst.batch('pole', COUNT, { owner: this.group });
    for (let i = 0; i < COUNT; i++) { this.canopies.handles[i]?.setVisible(false); this.poles.handles[i]?.setVisible(false); }
    this.startRing = inst.add('ring', { x: 257, y: 0.06, z: 123, scale: 2.5, color: 0xffe9c8, owner: this.group });
    for (let i = 0; i < COUNT; i++) this.rings.push(inst.add('ring', { x: ROW_X, y: 0.06, z: ROW_Z0 + i * ROW_STEP, scale: 1.6, color: 0xffd23f, owner: this.group, visible: false }));
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffe9a8;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.end(false, 'You went down - storm over'); });
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'umbrella-storm', name: 'UMBRELLA STORM', glyph: 'U', bg: '#b4532a',
        rows: () => [
          { t: 'Umbrella Storm', s: this.active ? `${this.anchoredCount()}/${COUNT} anchored - ${Math.ceil(this.timeLeft)}s left` : this.isOpen() ? 'Open 14:00-18:00 - anchor the south edge first' : 'Closed - opens 14:00', c: '#ffd23f' },
          { t: 'Start a storm', s: this.active ? 'Storm live' : `3 minutes, each anchor ${PAY.petty} dollars, all 6 pay ${PAY.petty} dollars`, act: () => { if (!this.active) this.start(); } },
        ],
      });
    } catch { /* phone optional */ }
  }

  private isOpen(): boolean { const h = this.game.gfx.timeOfDay; return h >= 14 && h < 18; }
  private anchoredCount(): number { let n = 0; for (const u of this.umbrellas) if (u.anchored) n++; return n; }
  busy(): boolean { return this.active; }

  private static tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
    const ng = g.index ? g.toNonIndexed() : g;
    const c = new THREE.Color(hex), n = ng.attributes.position.count, a = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
    ng.setAttribute('color', new THREE.BufferAttribute(a, 3));
    return ng;
  }

  private buildRest() {
    // At rest: only one freestanding lettered sign facing the street.
    // The start ring (constructor) is the only other thing here; every
    // umbrella appears only while a storm is live.
    props.add(this.group, 'sign', { x: 258.6, z: 123, rotY: -Math.PI / 2, text: 'UMBRELLA', color: 0xff4fa8 });
  }

  start() {
    if (this.disposed || this.active || this.game.dead) return;
    const w = (this.game as any).weather;
    if (w) {
      this.prevWeather = typeof w.name === 'string' ? w.name : null;
      try { if (typeof w.setWeather === 'function') w.setWeather('storm'); } catch { /* local gust timer is the fallback */ }
    }
    this.active = true; this.storms++;
    this.timeLeft = RUN_S; this.gustIn = 4; this.gustAcc = 0;
    for (const u of this.umbrellas) { u.x = u.homeX; u.z = u.homeZ; u.y = 0; u.tilt = 0; u.anchored = false; u.flying = false; u.loose = false; u.penalized = false; }
    this.game.bus.emit('mission', { kind: 'start', id: 'umbrella-storm', text: `Anchor 6 umbrellas in 3 minutes - south edge first, finish pays ${PAY.petty} dollars` });
    this.game.hud.toast('UMBRELLA STORM!', `Gusts coming - anchor the south edge first, all 6 pay ${PAY.petty} dollars`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/select_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
  }

  stop() { this.end(false, '', true); }
  cancel() { this.stop(); }
  abort() { this.stop(); }

  private end(ok: boolean, why: string, silent = false) {
    if (!this.active) return;
    this.active = false;
    const w = (this.game as any).weather;
    if (this.prevWeather && w && typeof w.setWeather === 'function' && w.name === 'storm') { try { w.setWeather(this.prevWeather); } catch { /* leave weather alone */ } }
    this.prevWeather = null;
    for (const u of this.umbrellas) { u.x = u.homeX; u.z = u.homeZ; u.y = 0; u.tilt = 0; u.flying = false; u.loose = false; }
    for (const r of this.rings) r.setVisible(false);
    this.setHud('');
    if (!silent && why) { this.game.bus.emit('mission', { kind: ok ? 'pass' : 'fail', id: 'umbrella-storm', text: why }); this.game.hud.toast(ok ? 'STORM WEATHERED!' : 'GUST FRONT WON', why); }
  }

  private anchor(i: number) {
    const u = this.umbrellas[i];
    if (!this.active || !u || u.anchored) return;
    u.anchored = true; u.flying = false; u.loose = false; u.penalized = false;
    u.x = u.homeX; u.z = u.homeZ; u.y = 0; u.tilt = 0;
    this.game.bus.emit('cash', { amount: PAY.petty, reason: 'umbrella anchored' });
    this.game.hud.toast(`UMBRELLA ${i + 1}/6 STAKED`, `+${PAY.petty} dollars - ${this.anchoredCount()}/${COUNT} anchored${i < COUNT - 1 ? ', work inward to the north' : ''}`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/success_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    if (this.anchoredCount() >= COUNT) {
      this.wins++;
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'umbrella storm complete' });
      this.end(true, `All 6 anchored - +${PAY.petty} dollars gig paid`);
    }
  }

  /** 1 Hz gust check (R14): lifts one umbrella, tips the next loose. */
  private gustTick() {
    if (!this.active) return;
    const w = (this.game as any).weather;
    let windLen = 0;
    if (w && w.wind && typeof w.wind.x === 'number') { windLen = Math.hypot(w.wind.x, w.wind.z); if (windLen > 0.01) { this.windX = w.wind.x / windLen; this.windZ = w.wind.z / windLen; } }
    this.gustIn -= 1;
    if (this.gustIn > 0) return;
    this.gustIn = windLen > 8 ? 5 + Math.random() * 4 : windLen > 5 ? 7 + Math.random() * 5 : 9 + Math.random() * 6;
    let target = -1;
    for (let i = 0; i < COUNT; i++) if (!this.umbrellas[i].anchored && this.umbrellas[i].loose && !this.umbrellas[i].flying) { target = i; break; }
    if (target < 0) for (let i = 0; i < COUNT; i++) if (!this.umbrellas[i].anchored && !this.umbrellas[i].flying) { target = i; break; }
    if (target < 0) return;
    const u = this.umbrellas[target];
    u.flying = true; u.loose = false;
    this.game.hud.toast(`GUST LIFTS UMBRELLA ${target + 1}!`, 'Anchor it or stake its neighbours - chain coming');
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.45 }); } catch { /* optional */ }
    for (let j = target + 1; j < COUNT; j++) {
      const n = this.umbrellas[j];
      if (n.anchored || n.flying) continue;
      if ((n.homeX - u.homeX) ** 2 + (n.homeZ - u.homeZ) ** 2 < 49) { n.loose = true; this.game.hud.toast(`UMBRELLA ${j + 1} TIPPED LOOSE`, 'It lifts next - stake it now'); }
      break;
    }
  }

  private refreshUmbrellas(d: number) {
    const t = this.game.time;
    for (let i = 0; i < COUNT; i++) {
      const u = this.umbrellas[i];
      if (!this.active) {
        this.canopies?.handles[i]?.setVisible(false);
        this.poles?.handles[i]?.setVisible(false);
        continue;
      }
      this.canopies?.handles[i]?.setVisible(true);
      this.poles?.handles[i]?.setVisible(true);
      let tilt = Math.sin(t * 1.7 + u.phase) * 0.06;
      if (u.loose) tilt = 0.32 + Math.sin(t * 3 + u.phase) * 0.12;
      if (u.flying) {
        const dist = Math.hypot(u.x - u.homeX, u.z - u.homeZ);
        const speed = dist >= MAX_DRIFT ? 0.35 : 2.4;
        u.x += this.windX * speed * d; u.z += this.windZ * speed * d;
        u.y = 1.1 + Math.sin(t * 4 + u.phase) * 0.35;
        tilt = Math.min(1.1, u.tilt + d * 0.8);
        if (dist > PENALTY_DIST && !u.penalized) {
          u.penalized = true;
          this.timeLeft = Math.max(0, this.timeLeft - PENALTY_S);
          this.game.hud.toast(`UMBRELLA ${i + 1} GONE >6 m`, `-${PENALTY_S} s - chase it down and stake it`);
        }
      } else { u.tilt = tilt; u.y = 0; }
      // Canopy: cone base at y+pole height, pole from ground (or flying height).
      _q.setFromAxisAngle(_axis, u.flying ? u.tilt : tilt);
      _m.compose(_p.set(u.x, u.y + 2.15, u.z), _q, _s.set(1.7, 1.25, 1.7));
      this.canopies?.setMatrixAt(i, _m);
      _q.identity();
      _m.compose(_p.set(u.x, u.y, u.z), _q, _s.set(0.07, 2.2, 0.07));
      this.poles?.setMatrixAt(i, _m);
      this.canopies?.setColorAt(i, _c.setHex(u.anchored ? 0x3cdc5a : CANOPY[i]));
      this.poles?.setColorAt(i, _c.setHex(u.anchored ? 0x2a8a3a : 0x8a6a40));
      const r = this.rings[i];
      if (this.active) {
        r.set(u.x, 0.06, u.z, u.flying ? 2 : 1.6);
        r.setColor(u.anchored ? 0x3cdc5a : u.flying ? 0xff4444 : u.loose ? 0xff8a1a : 0xffd23f);
        r.setVisible(true);
      }
    }
    this.canopies && (this.canopies.instanceMatrix.needsUpdate = true);
    this.poles && (this.poles.instanceMatrix.needsUpdate = true);
  }

  update(dt: number) {
    if (this.disposed) return;
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const camNear = Math.hypot(cam.x - CX, cam.z - CZ) < NEAR;
    this.group.visible = camNear;
    if (!camNear) return;
    this.idleT += d;
    this.refreshUmbrellas(d);
    const p = this.game.player.position;
    const atHome = !this.game.player.vehicle && !this.game.dead && (p.x - START_X) ** 2 + (p.z - START_Z) ** 2 < 36;
    if (!this.active) {
      this.startRing.setVisible(true);
      for (const r of this.rings) r.setVisible(false);
      if (this.isOpen()) {
        this.blip.x = START_X; this.blip.z = START_Z; this.blip.color = '#ffd23f'; this.blip.size = 9;
        this.game.frameBlips.push(this.blip);
        if (atHome) (this.game as any).interact?.offer({
          id: 'umbrella-storm-start', x: START_X, y: 1, z: START_Z, r: 6, priority: 4,
          label: `Start umbrella storm - 6 umbrellas, finish pays ${PAY.petty} dollars`,
          act: () => this.start(),
        });
        this.setHud(atHome ? `UMBRELLA STORM - 14:00-18:00 - stake the south edge first, all 6 pay ${PAY.petty} dollars` : '');
      } else {
        this.setHud(atHome ? 'UMBRELLA STORM opens 14:00-18:00' : '');
      }
      return;
    }
    // ---- live storm ----
    this.startRing.setVisible(false);
    this.timeLeft -= d;
    if (this.timeLeft <= 0) { this.end(false, `${this.anchoredCount()}/${COUNT} anchored - gust front passed`); return; }
    this.gustAcc += d;
    if (this.gustAcc >= 1) { this.gustAcc = 0; this.gustTick(); }
    // One blip: nearest unanchored umbrella.
    let best = -1, bestD = Infinity;
    for (let i = 0; i < COUNT; i++) {
      const u = this.umbrellas[i];
      if (u.anchored) continue;
      const dd = (p.x - u.x) ** 2 + (p.z - u.z) ** 2;
      if (dd < bestD) { bestD = dd; best = i; }
    }
    if (best >= 0) {
      this.blip.x = this.umbrellas[best].x; this.blip.z = this.umbrellas[best].z;
      this.blip.color = this.umbrellas[best].flying ? '#ff4444' : this.umbrellas[best].loose ? '#ff8a1a' : '#ffd23f';
      this.blip.size = 9;
      this.game.frameBlips.push(this.blip);
    }
    // Anchor offers (on foot only) at each unanchored umbrella's live spot.
    if (!this.game.player.vehicle && !this.game.dead) {
      for (let i = 0; i < COUNT; i++) {
        const u = this.umbrellas[i];
        if (u.anchored) continue;
        if ((p.x - u.x) ** 2 + (p.z - u.z) ** 2 > 12.25) continue;
        (this.game as any).interact?.offer({
          id: `umbrella-storm-anchor-${i}`, x: u.x, y: 1, z: u.z, r: 3.5, priority: 5, hold: 1,
          label: `Stake umbrella ${i + 1}/${COUNT} - +${PAY.petty} dollars${u.flying ? ' - it is flying!' : u.loose ? ' - loose, stake now!' : ''}`,
          act: () => this.anchor(i),
        });
      }
    }
    const mins = Math.floor(this.timeLeft / 60), secs = Math.floor(this.timeLeft % 60);
    const loose = this.umbrellas.some((u) => u.loose && !u.anchored);
    this.setHud(`UMBRELLA STORM ${this.anchoredCount()}/${COUNT} anchored - ${mins}:${String(secs).padStart(2, '0')} left - next gust ${Math.ceil(this.gustIn)}s${loose ? ' - LOOSE UMBRELLA!' : ''} - edge first, work inward`);
  }

  debug() {
    return {
      active: this.active, visible: this.group.visible, busy: this.active,
      anchored: this.anchoredCount(), flying: this.umbrellas.filter((u) => u.flying).length,
      loose: this.umbrellas.filter((u) => u.loose).length,
      timeLeft: Math.max(0, Math.round(this.timeLeft * 10) / 10), open: this.isOpen(),
      wins: this.wins, storms: this.storms,
    };
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    if (this.active) this.end(false, '', true);
    this.canopies?.dispose(); this.poles?.dispose();
    this.startRing.remove();
    for (const r of this.rings) r.remove();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).umbrellaStorm;
  }
}

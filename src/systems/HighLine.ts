import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';

const CX = 316, CZ = 285; // course on the pavement west of street x=328, pads from z=257 (11 m off z=246)
const PZ = 257; // first pad z
const NEAR = 300;
const DURATION = 240;
const OPEN_H = 10, CLOSE_H = 18;
const SPAN_LEN = 14;
const ROPE_H = 2.6;
const DROP_COST = 10;
const PAD_Y_FALLBACK = 0;

export class HighLine implements System {
  static anchor = { x: CX, z: CZ, r: 140 };
  private group = new THREE.Group();
  private ropes: THREE.Mesh[] = [];
  private ropeGeo: THREE.BufferGeometry | null = null;
  private pads: { x: number; y: number; z: number }[] = [];
  private poles: InstHandle[] = [];
  private rings: InstHandle[] = [];
  private walker: InstHandle;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: PZ, color: '#ffcf4d', size: 9 };
  private active = false;
  private span = 0;
  private progress = 0;
  private timeLeft = 0;
  private lean = 0;
  private leanV = 0;
  private stability = 1;
  private drops = 0;
  private done = 0;
  private disposed = false;
  private swayAmp = 0.45;
  private swayFreq = 0.9;
  private wind = 3;
  private refreshAcc = 1;
  private lastRingState = -2;

  constructor(private game: Game) {
    (game as any).highLine = this;
    this.group.name = 'high-line';
    this.game.gfx.scene.add(this.group);
    this.buildPads();
    this.build();
    this.walker = inst.add('orb', { x: CX, y: 3, z: PZ, scale: 0.35, color: 0xffe066, owner: this.group });
    this.walker.setVisible(false);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    this.refreshWind();
    const phone = (game as any).phone;
    if (phone && typeof phone.registerApp === 'function') {
      phone.registerApp({
        key: 'highline', name: 'HIGH LINE', glyph: 'H', bg: '#b8860b',
        rows: () => [
          { t: 'High Line', s: this.active ? `Span ${this.span + 1}/4 - ${Math.ceil(this.timeLeft)}s left` : this.inHours() ? `Open ${OPEN_H}:00-${CLOSE_H}:00 - finish pays ${PAY.gig} dollars` : `Closed - opens ${OPEN_H}:00`, c: '#ffd98a' },
          { t: 'Start a crossing', s: `${PAY.job} dollars per span`, act: () => this.start() },
        ],
      });
    }
  }

  private inHours(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= OPEN_H && h < CLOSE_H;
  }

  private ground(x: number, z: number): number {
    try {
      const c: any = this.game.city;
      if (c && typeof c.heightAt === 'function') {
        const y = c.heightAt(x, z);
        if (typeof y === 'number' && Number.isFinite(y)) return y;
      }
      if (Array.isArray(c?.buildings)) {
        for (const b of c.buildings) {
          if (Math.abs(x - b.x) < (b.w ?? 0) / 2 + 2 && Math.abs(z - b.z) < (b.d ?? 0) / 2 + 2 && typeof b.h === 'number') return b.h;
        }
      }
    } catch { /* local pads below */ }
    return PAD_Y_FALLBACK;
  }

  private buildPads() {
    this.pads.length = 0;
    for (let i = 0; i <= 4; i++) this.pads.push({ x: CX, y: this.ground(CX, PZ + i * SPAN_LEN), z: PZ + i * SPAN_LEN });
  }

  private build() {
    props.add(this.group, 'neon', { x: CX, y: 4.2, z: PZ, text: 'HIGH', color: 0xffc93c });
    props.add(this.group, 'lamp', { x: CX, z: PZ });
    props.add(this.group, 'lamp', { x: CX, z: PZ + 4 * SPAN_LEN });
    props.add(this.group, 'crates', { x: CX - 4, z: PZ + 4, rotY: 0.25 });
    props.add(this.group, 'crates', { x: CX - 4, z: PZ + 4 * SPAN_LEN - 4, rotY: -0.2 });
    props.add(this.group, 'barrels', { x: CX - 4, z: PZ + 2 * SPAN_LEN, rotY: 0.4 });
    const parts: THREE.BufferGeometry[] = [];
    for (let i = 0; i <= 4; i++) {
      const p = this.pads[i];
      const g = new THREE.BoxGeometry(3.2, 0.5, 3.2).toNonIndexed();
      g.translate(p.x, p.y + 0.25, p.z);
      parts.push(g);
      const trim = new THREE.BoxGeometry(3.6, 0.14, 3.6).toNonIndexed();
      trim.translate(p.x, p.y + 0.07, p.z);
      parts.push(trim);
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      const mesh = new THREE.Mesh(geo, mats.std({ color: 0x5a6470, roughness: 0.85 }));
      mesh.receiveShadow = true; mesh.castShadow = false;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    for (let i = 0; i <= 4; i++) {
      const p = this.pads[i];
      this.poles.push(inst.add('pole', { x: p.x, y: p.y, z: p.z, sx: 0.22, sy: ROPE_H + 0.6, sz: 0.22, color: 0x8a6a40, owner: this.group }));
      this.rings.push(inst.add('ring', { x: p.x, y: p.y + 0.55, z: p.z, scale: 2.2, color: 0xffcf4d, owner: this.group }));
    }
    const pts: THREE.Vector3[] = [];
    for (let i = 0; i <= 8; i++) {
      const t = i / 8;
      pts.push(new THREE.Vector3(t * SPAN_LEN, -1.1 * 4 * t * (1 - t), 0));
    }
    this.ropeGeo = new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), 12, 0.05, 6, false);
    for (let i = 0; i < 4; i++) {
      const m = new THREE.Mesh(this.ropeGeo, mats.std({ color: 0xd8c28a, roughness: 0.9 }));
      m.castShadow = false;
      m.position.set(this.pads[i].x, this.pads[i].y + ROPE_H, this.pads[i].z);
      m.rotation.y = -Math.PI / 2; // rope geometry runs along +x; minus rotation turns +x to +z, southwards pad to pad
      m.userData.noBatch = true;
      this.group.add(m);
      this.ropes.push(m);
    }
    this.group.userData.noBatch = true;
  }

  private windSpeed(): number {
    try {
      const w: any = (this.game as any).weather;
      if (w?.wind && typeof w.wind.x === 'number') return Math.hypot(w.wind.x, w.wind.z);
      if (typeof w?.cur?.wind === 'number') return 1.2 + 9 * w.cur.wind;
    } catch { /* calm fallback */ }
    return 3;
  }

  private refreshWind() {
    this.wind = this.windSpeed();
    this.swayAmp = 0.3 + Math.min(0.5, this.wind * 0.045);
    this.swayFreq = 0.75 + Math.min(0.45, this.wind * 0.04);
  }

  private sway(i: number): number {
    return Math.sin(this.game.time * this.swayFreq * Math.PI * 2 + i * 1.7) * this.swayAmp;
  }

  start() {
    if (this.disposed || this.active) return;
    if (this.game.player.vehicle || this.game.dead) return;
    this.active = true;
    this.span = 0; this.progress = 0; this.timeLeft = DURATION;
    this.lean = 0; this.leanV = 0; this.stability = 1; this.drops = 0; this.done = 0;
    this.walker.setVisible(true);
    this.placeOnRope();
    this.game.bus.emit('mission', { kind: 'start', id: 'high-line', text: 'Cross four swaying rope spans' });
    this.game.hud.toast('HIGH LINE', `4 spans - ${PAY.job} dollars each, finish ${PAY.gig} dollars`);
    this.refreshRings();
  }

  stop() { this.endRun(false); }

  busy(): boolean { return this.active; }

  private endRun(pass: boolean) {
    if (!this.active) return;
    this.active = false;
    this.walker.setVisible(false);
    this.setHud('');
    this.refreshRings();
    if (pass) this.game.bus.emit('mission', { kind: 'pass', id: 'high-line' });
    else if (this.timeLeft <= 0) this.game.bus.emit('mission', { kind: 'fail', id: 'high-line' });
  }

  private placeOnRope() {
    const a = this.pads[this.span], b = this.pads[this.span + 1];
    if (!a || !b) return;
    const t = this.progress;
    const p = this.game.player;
    p.position.set(a.x + this.sway(this.span) * 1.2, a.y + (b.y - a.y) * t + ROPE_H - 1.1 - 1.1 * 4 * t * (1 - t) * 0.55, a.z + (b.z - a.z) * t);
    p.facing = 0;
    try { p.velocity?.set(0, 0, 0); } catch { /* velocity may be absent */ }
  }

  private drop() {
    this.drops++;
    this.timeLeft = Math.max(0, this.timeLeft - DROP_COST);
    this.game.hud.toast('OFF THE ROPE', `-${DROP_COST} seconds - back to span ${this.span + 1}`);
    this.progress = 0; this.lean = 0; this.leanV = 0; this.stability = 1;
    this.placeOnRope();
    if (this.timeLeft <= 0) { this.game.hud.toast('TIME UP', 'The crossing is over'); this.endRun(false); }
  }

  private refreshRings() {
    const state = this.active ? this.span : -1;
    if (state === this.lastRingState) return;
    this.lastRingState = state;
    for (let i = 0; i < this.rings.length; i++) {
      this.rings[i].setColor(!this.active ? 0xffcf4d : i === this.span || i === this.span + 1 ? 0x3cdc5a : 0xffcf4d);
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    if (dx * dx + dz * dz > NEAR * NEAR) { this.group.visible = false; return; }
    this.group.visible = true;
    const d = Math.min(dt, 0.05);
    this.refreshAcc += d;
    if (this.refreshAcc >= 1) { this.refreshAcc = 0; this.refreshWind(); }
    for (let i = 0; i < this.ropes.length; i++) this.ropes[i].rotation.x = this.sway(i) * 0.16;
    const p = this.game.player.position;
    if (!this.active) {
      this.setHud('');
      if (!p || this.game.player.vehicle || this.game.dead || !this.inHours()) return;
      if ((p.x - CX) ** 2 + (p.z - PZ) ** 2 < 16) {
        (this.game as any).interact?.offer({
          id: 'high-line-start', x: CX, y: 1, z: PZ, r: 4, priority: 3,
          label: `Cross the High Line - ${PAY.job} dollars a span`,
          act: () => this.start(),
        });
      }
      return;
    }
    this.timeLeft -= d;
    if (this.timeLeft <= 0) { this.game.hud.toast('TIME UP', `${this.done}/4 spans landed`); this.endRun(false); return; }
    const axis = this.game.input.axis('KeyA', 'KeyD');
    this.leanV += (axis * 2.4 - this.lean * 5.5 - this.leanV * 2.2) * d;
    this.lean += this.leanV * d;
    this.lean = Math.max(-1.4, Math.min(1.4, this.lean));
    const sway = this.sway(this.span);
    const err = this.lean - sway;
    if (Math.abs(err) < 0.25) this.stability = Math.min(1, this.stability + d * 0.4);
    else if (Math.abs(err) > 0.4) this.stability -= d * 0.55 * (Math.abs(err) - 0.3);
    if (this.stability <= 0) { this.drop(); if (!this.active) return; }
    const good = Math.abs(err) < 0.35;
    this.progress += d * (good ? 0.11 : 0.11 * Math.max(0.15, 1 - (Math.abs(err) - 0.35) * 1.6));
    if (axis === 0 && Math.abs(err) < 0.35 && this.stability > 0.6) this.leanV += (sway - this.lean) * 0.4 * d;
    this.placeOnRope();
    const wp = this.game.player.position;
    this.walker.set(wp.x, wp.y + 1.4, wp.z, 0.35);
    const secs = Math.max(0, Math.ceil(this.timeLeft));
    this.setHud(`HIGH LINE ${this.span + 1}/4 - ${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')} left - balance ${Math.round(this.stability * 100)}% - wind ${Math.round(this.wind * 10) / 10} m/s`);
    this.blip.x = CX; this.blip.z = this.pads[this.span + 1]?.z ?? PZ;
    this.game.frameBlips.push(this.blip);
    if (this.progress >= 1) {
      this.done++;
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'high line span' });
      this.game.hud.toast(`SPAN ${this.done}/4`, `+${PAY.job} dollars`);
      this.span++;
      this.progress = 0; this.lean = 0; this.leanV = 0; this.stability = 1;
      this.refreshRings();
      if (this.span >= 4) {
        this.game.bus.emit('cash', { amount: PAY.gig, reason: 'high line complete' });
        this.game.hud.toast('ALL FOUR SPANS', `+${PAY.gig} dollars`);
        this.endRun(true);
        return;
      }
      this.placeOnRope();
    }
    const px = wp.x, py = wp.y + 1, pz = wp.z;
    (this.game as any).interact?.offer({ id: 'high-line-lean-l', x: px, y: py, z: pz, r: 8, priority: 9, label: 'Lean left', act: () => { this.leanV -= 2.4; } });
    (this.game as any).interact?.offer({ id: 'high-line-lean-r', x: px, y: py, z: pz, r: 8, priority: 9, label: 'Lean right', act: () => { this.leanV += 2.4; } });
  }

  debug() {
    return { active: this.active, visible: this.group.visible, span: this.span, timeLeft: Math.max(0, Math.ceil(this.timeLeft)), drops: this.drops, wind: Math.round(this.wind * 10) / 10, open: this.inHours() };
  }

  dispose() {
    this.disposed = true;
    this.endRun(false);
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh && m.geometry !== this.ropeGeo) m.geometry.dispose(); });
    if (this.ropeGeo) this.ropeGeo.dispose();
    for (const h of this.poles) h.remove();
    for (const h of this.rings) h.remove();
    this.walker.remove();
    this.hud?.remove();
    delete (this.game as any).highLine;
  }
}

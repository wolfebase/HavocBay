import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';

const CX = 1300, CZ = -949;
const NEAR = 300;
const RUN_S = 360;
const OPEN_H = 11, CLOSE_H = 16;
const THERM_R = 10;          // metres from a column centre that counts as "in the lift"
const CIRCLE_M = 16;         // travel inside a column before its bank offer unlocks
const PERIOD = 14;           // seconds for a thermal to rise and sink once

// Six columns on a ring around the launch field - never on the road line.
const THERMS: ReadonlyArray<readonly [number, number]> = [
  [CX - 44, CZ - 18], [CX - 14, CZ - 48], [CX + 30, CZ - 34],
  [CX + 48, CZ + 8], [CX + 12, CZ + 46], [CX - 34, CZ + 32],
];

const _col = new THREE.Color();
const _m = new THREE.Matrix4();

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count, c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
const flat = (g: THREE.BufferGeometry) => { const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n; };
function part(parts: THREE.BufferGeometry[], g: THREE.BufferGeometry, hex: number, x: number, y: number, z: number, ry = 0, rz = 0, rx = 0) {
  if (rx) g.rotateX(rx); if (ry) g.rotateY(ry); if (rz) g.rotateZ(rz);
  g.translate(x, y, z); parts.push(tint(flat(g), hex));
}
function merged(parts: THREE.BufferGeometry[]): THREE.Mesh | null {
  const geo = mergeGeometries(parts, false);
  parts.forEach((g) => g.dispose());
  if (!geo) return null;
  const m = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85 }));
  m.castShadow = false; m.receiveShadow = true; m.matrixAutoUpdate = false; m.updateMatrix();
  return m;
}

/** Raptor Glide - ride the rising air. Thermals rise and fall on their own
 *  clocks: a column lifts the glider only while it is rising, a sinking
 *  column drops height fast, and banking at the peak pays double (time
 *  bonus). Circle a rising column to unlock its bank, bank 5 in 6 minutes. */
export class RaptorGlide implements System {
  static anchor = { x: CX, z: CZ, r: 150 };
  private group = new THREE.Group();
  private glider: THREE.Mesh | null = null;
  private rings: ReturnType<typeof inst.batch> | null = null;
  private beams: ReturnType<typeof inst.batch> | null = null;
  private disposed = false;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ff9d3c', size: 9 };

  private running = false;
  private left = RUN_S;
  private banked = 0;
  private runT = 0;
  private checkAcc = 0;
  private visAcc = 0;
  private gliderAngle = 0;
  private circleTravel = 0;
  private prevX = 0; private prevZ = 0;
  private inside = false;
  private visitSunk = false;
  private visitHadRise = false;
  private visitBanked = false;
  private lastBeamKey = '';

  constructor(private game: Game) {
    (game as any).raptorGlide = this;
    this.group.name = 'raptor-glide';
    this.game.gfx.scene.add(this.group);
    const y = this.yAt(CX, CZ);
    this.buildField(y);
    this.buildGlider();
    this.rings = inst.batch('ring', THERMS.length + 1, { owner: this.group, base: new THREE.Matrix4().makeScale(3, 3, 3), color: 0x7fe8ff });
    this.beams = inst.batch('beam', THERMS.length, { owner: this.group, base: new THREE.Matrix4().makeScale(1, 1, 1), color: 0x3cdc5a });
    this.syncRings(true);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.prevX = this.game.player.position.x; this.prevZ = this.game.player.position.z;
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
  }

  private yAt(x: number, z: number): number { return this.game.city?.heightAt(x, z) ?? 32; }

  private buildField(y: number) {
    const parts: THREE.BufferGeometry[] = [];
    for (let i = 0; i < 12; i++) {
      const bx = CX - 58 + ((i * 41) % 116), bz = CZ - 40 + ((i * 29) % 80);
      if (Math.hypot(bx - CX, bz - CZ) < 14) continue;
      part(parts, new THREE.CylinderGeometry(1.8, 2.1, 0.14, 7), i % 2 ? 0xd8c49a : 0xc9b586, bx, y + 0.07, bz);
      part(parts, new THREE.CylinderGeometry(0.8, 0.8, 1.5, 9), 0xc9a83c, bx + 1.6, y + 0.8, bz + 0.8, 0, 0, Math.PI / 2);
      part(parts, new THREE.BoxGeometry(0.7, 0.5, 0.6), 0x8a8f96, bx - 1.2, y + 0.25, bz - 1, (i % 5) * 0.4);
    }
    const m = merged(parts); if (m) this.group.add(m);
    props.add(this.group, 'gantry', { x: CX - 7, z: CZ + 11, rotY: 0.15, text: 'RAPTOR GLIDE', color: 0xff9d3c });
    props.add(this.group, 'cones', { x: CX + 7, z: CZ + 9, color: 0xff8a3c });
    props.add(this.group, 'neon', { x: CX, y: y + 4.2, z: CZ - 5, text: 'GLIDE', color: 0xff9d3c });
    props.add(this.group, 'crates', { x: CX - 9, z: CZ - 4, color: 0xff9d3c });
    props.add(this.group, 'floodlight', { x: CX + 9, z: CZ - 6 });
  }

  private buildGlider() {
    const parts: THREE.BufferGeometry[] = [];
    // fuselage, nose, tail fin, canopy, and a wide swept wing with wingtips
    part(parts, new THREE.CylinderGeometry(0.45, 0.28, 3.6, 8), 0xe8e4da, 0, 0.9, 0, 0, 0, Math.PI / 2);
    part(parts, new THREE.ConeGeometry(0.45, 1.1, 8), 0xd84a2a, 0, 0.9, 2.3, 0, 0, Math.PI / 2);
    part(parts, new THREE.BoxGeometry(0.12, 1.1, 0.9), 0xd84a2a, 0, 1.5, -1.7);
    part(parts, new THREE.SphereGeometry(0.42, 8, 6), 0x35c8e8, 0, 1.35, 0.5);
    part(parts, new THREE.BoxGeometry(9.5, 0.09, 1.7), 0xf2f2f2, 0, 1.05, 0.2, 0, 0, 0);
    part(parts, new THREE.BoxGeometry(9.5, 0.09, 0.8), 0xff9d3c, 0, 1.02, 0.9);
    part(parts, new THREE.BoxGeometry(0.7, 0.25, 1.4), 0xd84a2a, -4.9, 1.05, 0.2);
    part(parts, new THREE.BoxGeometry(0.7, 0.25, 1.4), 0xd84a2a, 4.9, 1.05, 0.2);
    part(parts, new THREE.BoxGeometry(1.6, 0.08, 0.7), 0xe8e4da, 0, 1.15, -2.2);
    const m = merged(parts);
    if (!m) return;
    m.castShadow = false; m.matrixAutoUpdate = true;
    this.glider = m;
    this.glider.position.set(CX, this.yAt(CX, CZ) + 1.1, CZ + 2);
    this.group.add(this.glider);
  }

  // -1 (sinking hard) .. +1 (rising at peak). Weather softens the cycle.
  private strength(i: number, t: number): number {
    const w = String((this.game as any).weather?.name ?? 'clear').toLowerCase();
    const rate = (w.includes('rain') || w.includes('storm')) ? 0.75 : 1;
    return Math.sin((t * rate) / PERIOD * Math.PI * 2 + i * 1.13);
  }

  private target(): number { return this.banked; } // sequential: banked counts done columns

  private syncRings(force = false) {
    if (!this.rings) return;
    const key = `${this.running}|${this.banked}`;
    if (!force && key === (this.rings as any).__sig) return;
    (this.rings as any).__sig = key;
    for (let i = 0; i < THERMS.length; i++) {
      const th = THERMS[i];
      _m.makeTranslation(th[0], this.yAt(th[0], th[1]) + 0.15, th[1]);
      this.rings.setMatrixAt(i, _m);
      this.rings.setColorAt(i, _col.setHex(i < this.banked ? 0x3cdc5a : i === this.banked && this.running ? 0xffe14d : 0x35c8e8));
    }
    _m.makeTranslation(CX, this.yAt(CX, CZ) + 0.15, CZ);
    this.rings.setMatrixAt(THERMS.length, _m);
    this.rings.setColorAt(THERMS.length, _col.setHex(this.running ? 0xff9d3c : 0x7fe8ff));
  }

  private syncBeams() {
    if (!this.beams) return;
    const t = this.running ? this.runT : this.game.time;
    let key = '';
    for (let i = 0; i < THERMS.length; i++) {
      const s = this.strength(i, t);
      const h = Math.round((6 + Math.max(0, s) * 9 + Math.max(0, -s) * 4) * 2);
      key += `${h},`;
      const th = THERMS[i], y = this.yAt(th[0], th[1]);
      _m.makeScale(2.4, h / 2, 2.4).setPosition(th[0], y + h / 4, th[1]);
      this.beams.setMatrixAt(i, _m);
      this.beams.setColorAt(i, _col.setHex(i < this.banked ? 0x3cdc5a : s > 0.15 ? 0x3cdc5a : s < -0.35 ? 0xff4444 : 0x9db8c8));
    }
    if (key === this.lastBeamKey) return;
    this.lastBeamKey = key;
  }

  private stepGlider(d: number) {
    if (!this.glider) return;
    const t = this.running ? this.runT : this.game.time;
    if (!this.running) {
      this.glider.position.set(CX, this.yAt(CX, CZ) + 1.1, CZ + 2);
      this.glider.rotation.set(0, 0.4, 0);
      return;
    }
    const idx = Math.min(this.target(), THERMS.length - 1);
    const th = THERMS[idx];
    const s = this.strength(idx, t);
    this.gliderAngle += d * 0.85;
    const gy = this.yAt(th[0], th[1]) + 15 + Math.max(0, s) * 11 - Math.max(0, -s) * 7;
    this.glider.position.set(th[0] + Math.cos(this.gliderAngle) * 11, gy, th[1] + Math.sin(this.gliderAngle) * 11);
    this.glider.rotation.set(0, -this.gliderAngle + Math.PI / 2, 0.32);
  }

  private thermalCheck() {
    if (!this.running) return;
    const p = this.game.player.position;
    const idx = this.target();
    if (idx >= THERMS.length) return;
    const th = THERMS[idx];
    const insideNow = (p.x - th[0]) ** 2 + (p.z - th[1]) ** 2 < THERM_R * THERM_R;
    const s = this.strength(idx, this.runT);
    if (insideNow) {
      if (!this.inside) { this.visitSunk = false; this.visitHadRise = false; this.visitBanked = false; this.circleTravel = 0; }
      if (s > 0.15) this.visitHadRise = true;
      if (s < -0.35 && !this.visitSunk) {
        this.visitSunk = true;
        this.left -= 10;
        this.game.hud.toast('SINKING COLUMN', 'That air is falling. -10 seconds');
        (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.45 });
        if (this.left <= 0) this.endRun(false, 'Sunk out of time');
      }
    } else if (this.inside && this.visitHadRise && !this.visitBanked) {
      this.left -= 10;
      this.game.hud.toast('MISSED COLUMN', 'You left a rising thermal unbanked. -10 seconds');
      if (this.left <= 0) this.endRun(false, 'Missed out of time');
    }
    this.inside = insideNow;
  }

  private bank() {
    if (!this.running || this.banked >= THERMS.length) return;
    const idx = this.target();
    const s = this.strength(idx, this.runT);
    if (s <= 0.15) return;
    this.banked++;
    this.visitBanked = true;
    const peak = s > 0.7;
    if (peak) this.left += 15;
    this.game.hud.toast(peak ? `PEAK BANK ${this.banked}/5` : `THERMAL BANKED ${this.banked}/5`,
      peak ? 'At the peak - double bonus, +15 seconds' : 'Nice lift - circle the next column');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.45 });
    this.syncRings(true);
    if (this.banked >= 5) this.endRun(true, '');
  }

  busy(): boolean { return this.running; }

  start() {
    if (this.running || this.disposed) return;
    const h = this.game.gfx?.timeOfDay ?? 13;
    if (!(h >= OPEN_H && h < CLOSE_H)) { this.game.hud.toast('GLIDE CLOSED', 'Open 11:00-16:00 - thermals need sun'); return; }
    if (this.game.player.vehicle) { this.game.hud.toast('RAPTOR GLIDE', 'Get out of the car first'); return; }
    this.running = true; this.left = RUN_S; this.banked = 0;
    this.runT = 0; this.checkAcc = 0; this.visAcc = 0;
    this.inside = false; this.visitSunk = false; this.visitHadRise = false; this.visitBanked = false;
    this.prevX = this.game.player.position.x; this.prevZ = this.game.player.position.z;
    this.game.bus.emit('mission', { kind: 'start', id: 'raptor-glide', text: 'Circle rising thermals and bank 5' });
    this.game.hud.toast('RAPTOR GLIDE', 'Circle a rising column, then bank it - 5 in 6 minutes');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.4 });
    this.syncRings(true);
  }

  stop() { this.endRun(false, 'Glide over'); }

  private endRun(ok: boolean, why: string) {
    if (!this.running) return;
    this.running = false; this.setHud('');
    this.syncRings(true);
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.big, reason: 'raptor glide' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'raptor-glide' });
      this.game.hud.toast('RAPTOR GLIDE', `${PAY.big} dollars - five columns ridden`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'raptor-glide' });
      this.game.hud.toast('RAPTOR GLIDE', why);
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    if (dx * dx + dz * dz >= NEAR * NEAR) { this.group.visible = false; return; }
    this.group.visible = true;
    const d = Math.min(dt, 0.05);
    this.visAcc += d;
    if (this.visAcc >= 0.25) { this.visAcc = 0; this.syncBeams(); }
    this.stepGlider(d);
    const p = this.game.player.position;
    const moved = Math.hypot(p.x - this.prevX, p.z - this.prevZ);
    this.prevX = p.x; this.prevZ = p.z;
    const h = this.game.gfx?.timeOfDay ?? 13;
    if (this.running) {
      this.runT += d;
      this.left -= d;
      if (this.game.player.vehicle || this.game.dead) { this.endRun(false, 'You left the glide'); return; }
      this.checkAcc += dt;
      if (this.checkAcc >= 1) { this.checkAcc = 0; this.thermalCheck(); }
      const idx = this.target();
      if (idx < THERMS.length) {
        const th = THERMS[idx];
        this.blip.x = th[0]; this.blip.z = th[1];
        this.game.frameBlips.push(this.blip);
        const inside = (p.x - th[0]) ** 2 + (p.z - th[1]) ** 2 < THERM_R * THERM_R;
        if (inside) this.circleTravel += moved;
        const s = this.strength(idx, this.runT);
        const state = s > 0.7 ? 'PEAK' : s > 0.15 ? 'RISING' : s < -0.35 ? 'SINKING' : 'CALM';
        this.setHud(`GLIDE ${this.banked}/5 - ${Math.ceil(Math.max(0, this.left))}s - ${state}${inside ? ` - circled ${Math.min(CIRCLE_M, Math.round(this.circleTravel))}/${CIRCLE_M}m` : ''}`);
        if (inside && s > 0.15 && this.circleTravel >= CIRCLE_M) {
          (this.game as any).interact?.offer({
            id: 'raptor-glide-bank', x: th[0], y: this.yAt(th[0], th[1]) + 1, z: th[1], r: THERM_R + 2, priority: 5,
            label: s > 0.7 ? `Bank peak thermal ${this.banked + 1} of 5 - double bonus` : `Bank thermal ${this.banked + 1} of 5`,
            act: () => this.bank(),
          });
        } else if ((p.x - CX) ** 2 + (p.z - CZ) ** 2 < 100) {
          (this.game as any).interact?.offer({
            id: 'raptor-glide-stop', x: CX, y: this.yAt(CX, CZ) + 1, z: CZ, r: 10, priority: 3,
            label: 'Give up the glide', act: () => this.stop(),
          });
        }
      }
      if (this.left <= 0) this.endRun(false, 'Out of time');
      return;
    }
    this.setHud('');
    this.syncRings();
    if (h >= OPEN_H && h < CLOSE_H && !this.game.dead && !this.game.player.vehicle
      && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 100) {
      (this.game as any).interact?.offer({
        id: 'raptor-glide', x: CX, y: this.yAt(CX, CZ) + 1, z: CZ, r: 10, priority: 3,
        label: `Raptor Glide - ${PAY.big} dollars, 5 thermals`,
        act: () => this.start(),
      });
      this.game.frameBlips.push(this.blip);
    }
  }

  debug() {
    return { active: this.running, visible: this.group.visible, banked: this.banked, left: Math.ceil(this.left), target: Math.min(this.target(), THERMS.length - 1) };
  }

  dispose() {
    this.disposed = true;
    this.endRun(false, 'Glide over');
    this.rings?.dispose(); this.rings = null;
    this.beams?.dispose(); this.beams = null;
    this.hud?.remove(); this.hud = null;
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const mm = o as THREE.Mesh; if (mm.isMesh) mm.geometry.dispose(); });
    delete (this.game as any).raptorGlide;
  }
}

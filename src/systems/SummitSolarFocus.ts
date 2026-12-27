// clearing: 48
/**
 * Summit Solar Focus - steer the sunbeam with mirrors.
 * The sun drifts with game.gfx.timeOfDay, so the ideal angle of each of the
 * three mirrors moves too: A/D picks a mirror, hold E / Q tilts it, and the
 * reflected beam walks off the bell unless you re-aim. Flat forest plot at
 * (1720, 50), ground y 139.7, open 09:00-16:00, 4 minutes per run.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge, takeUpTo } from '../core/Wallet';

const CX = 1720, CZ = 50, NEAR = 300;
const RUN_TIME = 240;
const MIRROR_XZ: readonly (readonly [number, number])[] = [[-12, -8], [-14, 2], [-12, 12]];
const TARGET: readonly [number, number] = [0, 6];
const MIRROR_H = 2.35;
const TOL = 0.12;          // radians of error still counts as on target
const OFF_LIMIT = 20;      // seconds off target before a fine
const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _p = new THREE.Vector3();
const _s = new THREE.Vector3();
const _col = new THREE.Color();
const _a = new THREE.Vector3();
const _b = new THREE.Vector3();

function part(geo: THREE.BufferGeometry, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0): THREE.BufferGeometry {
  const g = geo.toNonIndexed();
  if (rx) g.rotateX(rx); if (ry) g.rotateY(ry); if (rz) g.rotateZ(rz);
  g.translate(x, y, z);
  return g;
}
function merged(parts: THREE.BufferGeometry[], mat: THREE.Material): THREE.Mesh | null {
  const geo = mergeGeometries(parts, false);
  parts.forEach((p) => p.dispose());
  if (!geo) return null;
  const mesh = new THREE.Mesh(geo, mat);
  mesh.castShadow = false; mesh.receiveShadow = true;
  mesh.matrixAutoUpdate = false; mesh.updateMatrix();
  return mesh;
}
function wrap(a: number): number { return Math.atan2(Math.sin(a), Math.cos(a)); }

interface Mirror {
  x: number; z: number;
  yaw: number;          // player-set panel angle
  ideal: number;        // sun-dependent ideal angle, refreshed 1 Hz
  on: boolean;
  offT: number;
  pivot: THREE.Group;
  beam: THREE.Mesh;
}

export class SummitSolarFocus implements System {
  static anchor = { x: CX, z: CZ, r: 90 };
  private group = new THREE.Group();
  private mirrors: Mirror[] = [];
  private bellMat = mats.unique({ color: 0xb8860b, metalness: 0.85, roughness: 0.35, emissive: 0xffaa00, emissiveIntensity: 0.4 });
  private landings!: InstBatch;
  private targetRing: InstHandle | null = null;
  private selRing: InstHandle | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private gy = 139.7;
  private active = false;
  private timeLeft = RUN_TIME;
  private sel = 0;
  private holdAll = 0;
  private jobPaid = false;
  private scorePaid = false;
  private sunAcc = 0;
  private blip: Blip = { x: CX, z: CZ, color: '#ffcc33', size: 8 };

  constructor(private game: Game) {
    (game as any).summitSolarFocus = this;
    this.group.name = 'summit-solar-focus';
    try { const y = game.city.heightAt(CX, CZ); if (Number.isFinite(y)) this.gy = y; } catch { /* fallback */ }
    this.group.position.set(CX, this.gy, CZ);
    game.gfx.scene.add(this.group);
    this.build();
    for (let i = 0; i < 3; i++) this.makeMirror(i);
    this.landings = inst.batch('orb', 3, { owner: this.group, base: new THREE.Matrix4().makeScale(0.35, 0.35, 0.35) });
    this.targetRing = inst.add('ring', { x: CX + TARGET[0], y: this.gy + 0.08, z: CZ + TARGET[1], scale: 1.6, color: 0xffcc33, owner: this.group });
    this.selRing = inst.add('ring', { x: CX + MIRROR_XZ[0][0], y: this.gy + 0.08, z: CZ + MIRROR_XZ[0][1], scale: 2.2, color: 0x35e0ff, owner: this.group });
    this.refreshIdeals();
    for (const m of this.mirrors) m.yaw = m.ideal + [-0.5, 0.4, -0.3][this.mirrors.indexOf(m)];
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffe9a8;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    const phone = (game as any).phone;
    if (phone && typeof phone.registerApp === 'function') phone.registerApp({
      key: 'solar', name: 'SOLAR FOCUS', glyph: 'S', bg: '#8a5a1a',
      rows: () => [
        { t: 'Summit Solar Focus', s: this.active ? `${this.onCount()}/3 mirrors - ${Math.ceil(this.timeLeft)}s left` : this.open() ? `Open 09:00-16:00 - entry ${PAY.petty} dollars` : 'Closed - opens 09:00', c: '#ffcc33' },
        { t: 'Focus the sun', s: `${PAY.petty} dollars entry`, act: () => this.tryStart(true) },
      ],
    });
    game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
  }

  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= 9 && h < 16; }
  busy(): boolean { return this.active; }
  private onCount(): number { let n = 0; for (const m of this.mirrors) if (m.on) n++; return n; }

  private build() {
    const pad = merged([
      part(new THREE.CylinderGeometry(24, 25, 0.22, 24), 0, 0.11, 0),
      part(new THREE.BoxGeometry(30, 0.12, 0.16), 0, 0.18, -8),
    ], mats.std({ color: 0x5a6a42, roughness: 1 }));
    if (pad) this.group.add(pad);
    // Mirror stands + bell tower frame, one merged mesh.
    const steel: THREE.BufferGeometry[] = [];
    for (const [x, z] of MIRROR_XZ) {
      steel.push(part(new THREE.CylinderGeometry(0.55, 0.7, 0.18, 10), x, 0.2, z));
      steel.push(part(new THREE.CylinderGeometry(0.09, 0.12, MIRROR_H, 8), x, MIRROR_H / 2, z));
      steel.push(part(new THREE.BoxGeometry(0.16, 0.16, 1.1), x, MIRROR_H - 0.15, z));
      steel.push(part(new THREE.BoxGeometry(1.1, 0.16, 0.16), x, MIRROR_H - 0.15, z));
    }
    steel.push(part(new THREE.CylinderGeometry(0.8, 1.0, 0.2, 12), TARGET[0], 0.22, TARGET[1]));
    steel.push(part(new THREE.BoxGeometry(0.14, 3.4, 0.14), TARGET[0] - 0.7, 1.9, TARGET[1] - 0.7));
    steel.push(part(new THREE.BoxGeometry(0.14, 3.4, 0.14), TARGET[0] + 0.7, 1.9, TARGET[1] - 0.7));
    steel.push(part(new THREE.BoxGeometry(0.14, 3.4, 0.14), TARGET[0] - 0.7, 1.9, TARGET[1] + 0.7));
    steel.push(part(new THREE.BoxGeometry(0.14, 3.4, 0.14), TARGET[0] + 0.7, 1.9, TARGET[1] + 0.7));
    steel.push(part(new THREE.BoxGeometry(1.8, 0.14, 1.8), TARGET[0], 3.6, TARGET[1]));
    const frame = merged(steel, mats.std({ color: 0x4a5560, roughness: 0.5, metalness: 0.7 }));
    if (frame) this.group.add(frame);
    // The bell itself, glowing when a beam hits it.
    const bell = merged([
      part(new THREE.CylinderGeometry(0.28, 0.62, 0.85, 12), TARGET[0], 3.05, TARGET[1]),
      part(new THREE.SphereGeometry(0.28, 12, 8), TARGET[0], 3.5, TARGET[1]),
      part(new THREE.SphereGeometry(0.12, 8, 6), TARGET[0], 2.52, TARGET[1]),
    ], this.bellMat);
    if (bell) { bell.castShadow = false; this.group.add(bell); }
    props.add(this.group, 'gantry', { x: 0, z: -15, rotY: 0, text: 'SOLAR FOCUS', color: 0xffcc33 });
    props.add(this.group, 'stall', { x: 13, z: -12, rotY: -Math.PI / 4, text: 'SUN CREE', color: 0xffaa33 });
    props.add(this.group, 'lamp', { x: 15, z: 10 });
    props.add(this.group, 'floodlight', { x: -17, z: -12, rotY: 0.6 });
    props.add(this.group, 'crates', { x: 10, z: -6, rotY: 0.3, color: 0xffaa33 });
    props.add(this.group, 'barrels', { x: -9, z: 17, rotY: 0.4, color: 0xffaa33 });
    props.add(this.group, 'cones', { x: 6, z: 14, rotY: 0.2, color: 0xff8a2a });
  }

  private makeMirror(i: number) {
    const [x, z] = MIRROR_XZ[i];
    const pivot = new THREE.Group();
    pivot.position.set(x, MIRROR_H + 0.15, z);
    const panel = merged([
      part(new THREE.BoxGeometry(1.9, 1.3, 0.08), 0, 0, 0),
      part(new THREE.BoxGeometry(2.1, 0.12, 0.12), 0, 0.71, 0),
      part(new THREE.BoxGeometry(2.1, 0.12, 0.12), 0, -0.71, 0),
      part(new THREE.BoxGeometry(0.12, 1.4, 0.12), -1.0, 0, 0),
      part(new THREE.BoxGeometry(0.12, 1.4, 0.12), 1.0, 0, 0),
    ], mats.std({ color: 0xdfe8f0, roughness: 0.12, metalness: 0.95 }));
    if (panel) pivot.add(panel);
    const glow = merged([part(new THREE.BoxGeometry(1.6, 0.1, 0.1), 0, 0.55, 0.06)], mats.basic({ color: 0xffcc33 }));
    if (glow) pivot.add(glow);
    this.group.add(pivot);
    const beam = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.16, 1), mats.basic({ color: 0xffcc33, transparent: true, opacity: 0.75 }));
    beam.castShadow = false; beam.frustumCulled = false;
    this.group.add(beam);
    this.mirrors.push({ x, z, yaw: 0, ideal: 0, on: false, offT: 0, pivot, beam });
  }

  /** Ideal panel angle = bisector of "toward the sun" and "toward the bell". */
  private refreshIdeals() {
    const h = this.game.gfx.timeOfDay;
    const t = Math.max(0, Math.min(1, (h - 6) / 14));          // sun rises E -> sets W across 06:00-20:00
    const az = -1.9 + t * 3.8;                                  // direction TO the sun, in XZ (atan2(x, z))
    const sx = Math.sin(az), sz = Math.cos(az);
    for (const m of this.mirrors) {
      const dx = TARGET[0] - m.x, dz = TARGET[1] - m.z, len = Math.hypot(dx, dz) || 1;
      const nx = sx + dx / len, nz = sz + dz / len;
      m.ideal = Math.atan2(nx, nz);
    }
  }

  start() { this.tryStart(false); }
  private tryStart(chargeIt: boolean) {
    if (this.active || this.disposed) return;
    if (chargeIt) {
      if (!this.open()) { this.game.hud.toast('SOLAR FOCUS CLOSED', 'Opens 09:00 - the sun is too low'); return; }
      if (!charge(this.game, PAY.petty, 'summit solar focus')) { this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars entry needed`); return; }
    }
    this.active = true; this.timeLeft = RUN_TIME; this.sel = 0;
    this.holdAll = 0; this.jobPaid = false; this.scorePaid = false;
    this.refreshIdeals();
    this.mirrors.forEach((m, i) => { m.yaw = wrap(m.ideal + [-0.5, 0.4, -0.3][i]); m.offT = 0; m.on = false; });
    this.game.bus.emit('mission', { kind: 'start', id: 'summit-solar-focus', text: 'Angle all 3 mirrors onto the bell' });
    this.game.hud.toast('SUN UP!', 'A/D picks a mirror - hold E or Q to tilt it');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.45, position: _p.set(CX, this.gy + 2, CZ) });
  }

  stop() {
    if (!this.active) return;
    this.active = false; this.setHud('');
  }

  private finish(won: boolean) {
    if (!this.active) return;
    this.active = false;
    if (won && !this.scorePaid) {
      this.scorePaid = true;
      this.game.bus.emit('cash', { amount: PAY.score, reason: 'solar focus held' });
      this.game.hud.toast('HELD FOR 10 SECONDS!', `+${PAY.score} dollars - the bell sings`);
      this.game.bus.emit('mission', { kind: 'pass', id: 'summit-solar-focus' });
    } else if (this.jobPaid) {
      this.game.hud.toast('FOCUS COMPLETE', `3 mirrors on the bell - +${PAY.job} dollars`);
      this.game.bus.emit('mission', { kind: 'pass', id: 'summit-solar-focus' });
    } else {
      this.game.hud.toast('SUN SET ON THE RUN', `${this.onCount()}/3 mirrors on target`);
      this.game.bus.emit('mission', { kind: 'fail', id: 'summit-solar-focus' });
    }
    this.setHud('');
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  /** Landing point of mirror i's beam: error walks it sideways from the bell. */
  private landing(m: Mirror, out: THREE.Vector3) {
    const err = wrap(m.yaw - m.ideal);
    const dx = TARGET[0] - m.x, dz = TARGET[1] - m.z, len = Math.hypot(dx, dz) || 1;
    const off = Math.max(-4, Math.min(4, err * 14));
    out.set(TARGET[0] - (dz / len) * off, 3.0, TARGET[1] + (dx / len) * off);
    return out;
  }

  private poseMirror(m: Mirror) {
    m.pivot.rotation.y = m.yaw;
    this.landing(m, _a);
    _b.set(m.x, MIRROR_H + 0.15, m.z);
    const len = _a.distanceTo(_b);
    m.beam.position.copy(_b).lerp(_a, 0.5);
    m.beam.scale.set(1, 1, Math.max(0.1, len));
    m.beam.lookAt(_a);
    m.beam.rotateY(Math.PI / 2);
    (m.beam.material as THREE.MeshBasicMaterial).color.setHex(m.on ? 0xffd23f : 0xff8a2a);
    _m.compose(_p.set(_a.x, Math.max(0.15, _a.y - 2.85), _a.z), _q.identity(), _s.set(1, 1, 1));
    const idx = this.mirrors.indexOf(m);
    this.landings.setMatrixAt(idx, _m);
    this.landings.setColorAt(idx, _col.setHex(m.on ? 0xffd23f : 0xff8a2a));
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { this.setHud(''); return; }
    const d = Math.min(dt, 0.05);
    this.sunAcc += d;
    if (this.sunAcc >= 1) { this.sunAcc = 0; this.refreshIdeals(); }
    const inp = this.game.input;
    if (this.active && !this.game.player.vehicle && !this.game.dead) {
      const p = this.game.player.position;
      if ((p.x - CX) ** 2 + (p.z - CZ) ** 2 < 2025) {
        if (inp?.pressed('KeyA') || inp?.pressed('ArrowLeft')) this.sel = (this.sel + 2) % 3;
        if (inp?.pressed('KeyD') || inp?.pressed('ArrowRight')) this.sel = (this.sel + 1) % 3;
        const m = this.mirrors[this.sel];
        (this.game as any).interact?.line?.('Turn the mirror', 1);
        if (inp?.down('KeyE')) m.yaw = wrap(m.yaw + 0.65 * d);
        if (inp?.down('KeyQ') || inp?.down('ShiftLeft') || inp?.down('ShiftRight')) m.yaw = wrap(m.yaw - 0.65 * d);
      }
    } else if (!this.active) {
      for (const m of this.mirrors) { // idle demo: mirrors track the sun so the beams land for passers-by
        const err = wrap(m.ideal - m.yaw);
        if (Math.abs(err) > 0.001) m.yaw = wrap(m.yaw + Math.max(-1.1 * d, Math.min(1.1 * d, err)));
      }
    }
    const allOn = this.onCount() === 3;
    if (this.active) {
      this.timeLeft -= d;
      for (const m of this.mirrors) {
        m.on = Math.abs(wrap(m.yaw - m.ideal)) < TOL;
        if (m.on) m.offT = 0;
        else {
          m.offT += d;
          if (m.offT >= OFF_LIMIT) {
            m.offT = 0;
            const lost = takeUpTo(this.game, PAY.petty, 'solar beam off target');
            this.game.hud.toast('BEAM OFF TARGET 20s!', lost > 0 ? `-${lost} dollars` : 'The bell cools down');
          }
        }
      }
      if (allOn && !this.jobPaid) {
        this.jobPaid = true;
        this.game.bus.emit('cash', { amount: PAY.job, reason: 'all mirrors on target' });
        this.game.hud.toast('ALL 3 ON THE BELL!', `+${PAY.job} dollars - hold it for the big prize`);
      }
      if (allOn) {
        this.holdAll += d;
        if (this.holdAll >= 10) { this.finish(true); }
      } else this.holdAll = 0;
      if (this.active && this.timeLeft <= 0) this.finish(this.jobPaid);
    }
    for (const m of this.mirrors) this.poseMirror(m);
    const hits = this.onCount();
    this.bellMat.emissiveIntensity = 0.35 + hits * 0.55 + (allOn ? Math.sin(this.game.time * 8) * 0.3 : 0);
    if (this.targetRing) {
      this.targetRing.setColor(this.active && allOn ? 0x3cdc5a : 0xffcc33);
      this.targetRing.setVisible(true);
    }
    if (this.selRing) {
      const sm = this.mirrors[this.sel];
      this.selRing.set(CX + sm.x, this.gy + 0.08, CZ + sm.z, this.active ? 2.2 + Math.sin(this.game.time * 4) * 0.15 : 2.2);
      this.selRing.setVisible(this.active);
    }
    if (!this.game.dead && !this.game.player.vehicle && !this.active && this.open()) {
      const p = this.game.player.position;
      if ((p.x - CX) ** 2 + (p.z - (CZ - 15)) ** 2 < 42) {
        (this.game as any).interact?.offer({
          id: 'summit-solar-start', x: CX, y: this.gy + 1, z: CZ - 15, r: 6.5, priority: 3,
          label: `Focus the sun - ${PAY.petty} dollars entry`,
          act: () => this.tryStart(true),
        });
      }
    }
    if (this.open() || this.active) this.game.frameBlips.push(this.blip);
    if (this.active) {
      const secs = Math.max(0, Math.ceil(this.timeLeft));
      const clock = `${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')}`;
      this.setHud(`MIRROR ${this.sel + 1} - ${hits}/3 ON - HOLD ${Math.floor(Math.min(10, this.holdAll))}/10s - ${clock} left`);
    } else this.setHud('');
  }

  debug() {
    return { active: this.active, visible: this.group.visible, mirrors: this.mirrors.map((m) => ({ on: m.on, err: +wrap(m.yaw - m.ideal).toFixed(3) })), on: this.onCount(), timeLeft: Math.max(0, Math.round(this.timeLeft)), open: this.open(), holdAll: +this.holdAll.toFixed(1) };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.landings?.dispose();
    this.targetRing?.remove(); this.targetRing = null;
    this.selRing?.remove(); this.selRing = null;
    this.bellMat.dispose();
    for (const m of this.mirrors) m.beam.geometry.dispose();
    this.mirrors.length = 0;
    this.hud?.remove();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh && m.geometry && !(m.geometry.userData as any).shared) m.geometry.dispose(); });
    delete (this.game as any).summitSolarFocus;
  }
}

// clearing: 60
/**
 * Rain Gauge Race - fill before it bursts.
 * Four gauges on a hillside field fill unevenly: a wandering storm cell rains
 * hardest over whichever gauge it sits on. A gauge at the top bursts and loses
 * everything (and costs PAY.petty), so bail a nearly-full gauge early to bank
 * PAY.petty. Bail all 4 for PAY.job, all 4 with no burst for PAY.score.
 * Level plot at (1340, -1930), ground y 58.4, open 11:00-19:00, 4 minutes.
 * Moved from (1111, -1119) where the ground varied by about 10 m under the flat pad.
 * near.mjs 1340 -1930 60: flat, LEVEL PLOT radius 60 m, free: nothing within 60 m.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { CloudPuffs } from '../render/CloudPuffs';
import { PAY } from './Bank';
import { charge, takeUpTo } from '../core/Wallet';

const CX = 1340, CZ = -1930, NEAR = 300;
const RUN_TIME = 240;
const GAUGES: readonly (readonly [number, number])[] = [[-18, 0], [-6, 0], [6, 0], [18, 0]];
const GAUGE_COLORS = [0x2fa8d8, 0x3cb85a, 0xe0a32e, 0xb45fd8];
const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _p = new THREE.Vector3();
const _s = new THREE.Vector3(1, 1, 1);
const _col = new THREE.Color();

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

export class RainGaugeRace implements System {
  static anchor = { x: CX, z: CZ, r: 70 };
  private group = new THREE.Group();
  private gauges!: InstBatch;
  private waters!: InstBatch;
  private rings: InstHandle[] = [];
  private stormBeam: InstHandle | null = null;
  private stormRing: InstHandle | null = null;
  private puffs: CloudPuffs;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private gy = 58.4;
  private active = false;
  private timeLeft = RUN_TIME;
  private fill = [0, 0, 0, 0];
  private bailed = [false, false, false, false];
  private bursts = 0;
  private stormX = -12; private stormZ = 0; private stormAng = 0.6; private stormSpeed = 1.1;
  private tickAcc = 0;
  private prevWeather: string | null = null;
  private blip: Blip = { x: CX, z: CZ, color: '#7fd8ff', size: 8 };

  constructor(private game: Game) {
    (game as any).rainGaugeRace = this;
    this.group.name = 'rain-gauge-race';
    try { const y = game.city.heightAt(CX, CZ); if (Number.isFinite(y)) this.gy = y; } catch { /* fallback */ }
    this.group.position.set(CX, this.gy, CZ);
    game.gfx.scene.add(this.group);
    this.build();
    this.puffs = new CloudPuffs(this.group, 1, 1340);
    this.gauges = inst.batch('pole', 4, { owner: this.group, base: new THREE.Matrix4().makeScale(0.5, 1.1, 0.5) });
    this.waters = inst.batch('pole', 4, { owner: this.group, base: new THREE.Matrix4().makeScale(0.36, 1, 0.36) });
    for (let i = 0; i < 4; i++) {
      _m.compose(_p.set(GAUGES[i][0], 0, GAUGES[i][1]), _q.identity(), _s.set(1, 1, 1));
      this.gauges.setMatrixAt(i, _m);
      this.gauges.setColorAt(i, _col.setHex(GAUGE_COLORS[i]));
      this.poseWater(i);
      this.rings.push(inst.add('ring', { x: CX + GAUGES[i][0], y: this.gy + 0.08, z: CZ + GAUGES[i][1], scale: 1.3, color: GAUGE_COLORS[i], owner: this.group }));
    }
    this.stormBeam = inst.add('beam', { x: CX + this.stormX, y: this.gy + 0.3, z: CZ + this.stormZ, sx: 7, sy: 15, sz: 7, color: 0x9fd8ff, owner: this.group });
    this.stormRing = inst.add('ring', { x: CX + this.stormX, y: this.gy + 0.09, z: CZ + this.stormZ, scale: 7, color: 0x9fd8ff, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#bfe6ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    const phone = (game as any).phone;
    if (phone && typeof phone.registerApp === 'function') phone.registerApp({
      key: 'raingauge', name: 'RAIN GAUGES', glyph: 'R', bg: '#1f6f8f',
      rows: () => [
        { t: 'Rain Gauge Race', s: this.active ? `${this.bailedCount()}/4 bailed - ${Math.ceil(this.timeLeft)}s` : this.open() ? `Open 11:00-19:00 - entry ${PAY.petty} dollars` : 'Closed - opens 11:00', c: '#7fd8ff' },
        { t: 'Race a storm', s: `${PAY.petty} dollars entry`, act: () => this.tryStart(true) },
      ],
    });
    game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
  }

  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= 11 && h < 19; }
  busy(): boolean { return this.active; }
  private bailedCount(): number { return this.bailed.filter(Boolean).length; }

  private build() {
    const pad = merged([
      part(new THREE.CylinderGeometry(26, 27, 0.22, 24), 0, 0.11, 0),
      part(new THREE.BoxGeometry(52, 0.14, 3), 0, 0.07, -11),
    ], mats.std({ color: 0x9a7f58, roughness: 1 }));
    if (pad) this.group.add(pad);
    const wood: THREE.BufferGeometry[] = [];
    for (const [gx, gz] of GAUGES) {
      wood.push(part(new THREE.BoxGeometry(1.9, 0.12, 1.9), gx, 0.06, gz));
      wood.push(part(new THREE.BoxGeometry(1.7, 0.1, 0.16), gx, 0.24, gz + 0.78));
      wood.push(part(new THREE.BoxGeometry(0.16, 0.7, 0.16), gx - 0.7, 0.45, gz - 0.7));
      wood.push(part(new THREE.BoxGeometry(0.16, 0.7, 0.16), gx + 0.7, 0.45, gz - 0.7));
    }
    const stands = merged(wood, mats.look('wood')); if (stands) this.group.add(stands);
    const strip = merged([part(new THREE.BoxGeometry(50, 0.05, 0.14), 0, 0.16, -9.4)], mats.basic({ color: 0x7fd8ff }));
    if (strip) this.group.add(strip);
    props.add(this.group, 'stall', { x: 10, z: -18, rotY: Math.PI, text: 'RAIN GAUGES', color: 0x2f8fd8 });
    props.add(this.group, 'lamp', { x: 16, z: -16.5 });
    props.add(this.group, 'floodlight', { x: -14, z: -18, rotY: 0.5 });
    props.add(this.group, 'gantry', { x: 10, z: -22.5, text: 'RAIN GAUGES' });
    props.add(this.group, 'crates', { x: 16, z: -12.5, rotY: 0.3, color: 0x2f8fd8 });
    props.add(this.group, 'barrels', { x: -16.5, z: -12.5, rotY: 0.4, color: 0x2f8fd8 });
    props.add(this.group, 'cones', { x: 9, z: 8, rotY: 0.2, color: 0xff8a2a });
    props.add(this.group, 'bench', { x: -10, z: -16.5, rotY: 0.1 });
  }

  start() { this.tryStart(false); }
  private tryStart(chargeIt: boolean) {
    if (this.active || this.disposed) return;
    if (chargeIt) {
      if (!this.open()) { this.game.hud.toast('RAIN GAUGES CLOSED', 'Opens 11:00 - come back in the day'); return; }
      if (!charge(this.game, PAY.petty, 'rain gauge race')) { this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars entry needed`); return; }
    }
    const w = (this.game as any).weather;
    if (w) {
      this.prevWeather = typeof w.name === 'string' ? w.name : null;
      try { if (typeof w.setWeather === 'function') w.setWeather('storm', true); } catch { /* local storm cell is the fallback */ }
    }
    this.active = true; this.timeLeft = RUN_TIME; this.tickAcc = 0;
    this.fill = [0, 0, 0, 0]; this.bailed = [false, false, false, false]; this.bursts = 0;
    this.stormX = -12; this.stormZ = 0; this.stormAng = 0.6; this.stormSpeed = 1.1;
    for (let i = 0; i < 4; i++) { this.poseWater(i); this.rings[i].setVisible(true); }
    this.game.bus.emit('mission', { kind: 'start', id: 'rain-gauge-race', text: 'Bail each gauge before it bursts' });
    this.game.hud.toast('STORM INCOMING!', `Bail a full gauge before it bursts - 4 gauges, ${RUN_TIME / 60} minutes`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.4, position: _p.set(CX, this.gy + 2, CZ) });
  }

  stop() {
    if (!this.active) return;
    this.active = false;
    const w = (this.game as any).weather;
    if (w && this.prevWeather && typeof w.setWeather === 'function') { try { if (w.name === 'storm') w.setWeather(this.prevWeather, true); } catch { /* keep weather */ } }
    this.prevWeather = null;
    this.setHud('');
  }

  private poseWater(i: number) {
    const f = this.fill[i];
    _m.compose(_p.set(GAUGES[i][0], 0.14 + f * 0.72, GAUGES[i][1]), _q.identity(), _s.set(1, Math.max(0.06, f), 1));
    this.waters.setMatrixAt(i, _m);
    this.waters.setColorAt(i, _col.setHex(f >= 1 ? 0xff4444 : f > 0.8 ? 0xffc833 : 0x3aa8e8));
    this.waters.handles[i].setVisible(f > 0.02);
  }

  private bail(i: number) {
    if (!this.active || this.bailed[i] || this.fill[i] < 0.3) {
      if (!this.bailed[i] && this.fill[i] < 0.3) this.game.hud.toast('TOO SHALLOW', 'Let it fill a bit more first');
      return;
    }
    this.bailed[i] = true;
    this.fill[i] = 0; this.poseWater(i);
    this.rings[i].setColor(0x3cdc5a);
    this.game.bus.emit('cash', { amount: PAY.petty, reason: 'gauge bailed before it burst' });
    this.game.hud.toast(`GAUGE ${i + 1} BAILED!`, `+${PAY.petty} dollars - ${this.bailedCount()}/4 bailed`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: _p.set(CX + GAUGES[i][0], this.gy + 2, CZ + GAUGES[i][1]) });
    if (this.bailedCount() >= 4) this.finishRace(true);
  }

  private burst(i: number) {
    this.fill[i] = 0; this.poseWater(i); this.bursts++;
    this.rings[i].setColor(0xff4444);
    const lost = takeUpTo(this.game, PAY.petty, 'gauge burst');
    this.game.hud.toast(`GAUGE ${i + 1} BURST!`, lost > 0 ? `-${lost} dollars - it lost everything` : 'It lost everything');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_002.ogg', { volume: 0.5, position: _p.set(CX + GAUGES[i][0], this.gy + 2, CZ + GAUGES[i][1]) });
    if (this.bursts >= 4) this.finishRace(false);
  }

  private finishRace(won: boolean) {
    this.active = false;
    if (won) {
      const bonus = this.bursts === 0 ? PAY.score : PAY.job;
      this.game.bus.emit('cash', { amount: bonus, reason: 'rain gauge race complete' });
      this.game.hud.toast(this.bursts === 0 ? 'PERFECT STORM!' : 'ALL 4 BAILED!', `4 gauges - +${bonus} dollars${this.bursts === 0 ? ' - no bursts!' : ''}`);
      this.game.bus.emit('mission', { kind: 'pass', id: 'rain-gauge-race' });
    } else {
      this.game.hud.toast('STORM WON', `${this.bailedCount()}/4 bailed - ${this.bursts} bursts`);
      this.game.bus.emit('mission', { kind: 'fail', id: 'rain-gauge-race' });
    }
    const w = (this.game as any).weather;
    if (w && this.prevWeather && typeof w.setWeather === 'function') { try { if (w.name === 'storm') w.setWeather(this.prevWeather, true); } catch { /* keep weather */ } }
    this.prevWeather = null;
    this.setHud('');
  }

  private finishTime() {
    this.active = false;
    this.game.hud.toast('STORM PASSED', `${this.bailedCount()}/4 bailed - ${this.bursts} bursts`);
    this.game.bus.emit('mission', { kind: 'fail', id: 'rain-gauge-race' });
    const w = (this.game as any).weather;
    if (w && this.prevWeather && typeof w.setWeather === 'function') { try { if (w.name === 'storm') w.setWeather(this.prevWeather, true); } catch { /* keep weather */ } }
    this.prevWeather = null;
    this.setHud('');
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
    if (!near) { this.setHud(''); return; }
    const d = Math.min(dt, 0.05);
    // Storm cell drifts around the field; rain is checked once a second.
    this.stormAng += d * 0.22;
    const tx = Math.sin(this.stormAng) * 15, tz = Math.cos(this.stormAng * 1.3) * 6;
    this.stormX += (tx - this.stormX) * Math.min(1, d * 0.35);
    this.stormZ += (tz - this.stormZ) * Math.min(1, d * 0.35);
    if (this.stormBeam) this.stormBeam.set(CX + this.stormX, this.gy + 0.3, CZ + this.stormZ, 1);
    if (this.stormRing) this.stormRing.set(CX + this.stormX, this.gy + 0.09, CZ + this.stormZ, 7);
    this.puffs.set(0, CX + this.stormX, this.gy + 13, CZ + this.stormZ, 6 + Math.sin(this.game.time * 0.7) * 0.8, this.active ? 1 : 0.55);
    this.puffs.update(this.game.gfx);
    if (this.active) {
      this.timeLeft -= d;
      this.tickAcc += d;
      if (this.tickAcc >= 1) {
        this.tickAcc = 0;
        for (let i = 0; i < 4; i++) {
          if (this.bailed[i]) continue;
          const gx = GAUGES[i][0], gz = GAUGES[i][1];
          const dist2 = (gx - this.stormX) ** 2 + (gz - this.stormZ) ** 2;
          const rain = 0.012 + 0.055 * Math.exp(-dist2 / 72);
          this.fill[i] = Math.min(1, this.fill[i] + rain);
          this.poseWater(i);
          if (this.fill[i] >= 1) { this.burst(i); if (!this.active) break; }
        }
      }
      if (this.active && this.timeLeft <= 0) this.finishTime();
    }
    if (!this.game.dead && !this.game.player.vehicle) {
      const p = this.game.player.position;
      const inter = (this.game as any).interact;
      if (!this.active) {
        if (this.open() && (p.x - (CX + 10)) ** 2 + (p.z - (CZ - 18)) ** 2 < 42) {
          inter?.offer({
            id: 'rain-gauge-start', x: CX + 10, y: this.gy + 1, z: CZ - 18, r: 6.5, priority: 3,
            label: `Race the storm - ${PAY.petty} dollars entry`,
            act: () => this.tryStart(true),
          });
        }
      } else {
        for (let i = 0; i < 4; i++) {
          if (this.bailed[i]) continue;
          if ((p.x - (CX + GAUGES[i][0])) ** 2 + (p.z - (CZ + GAUGES[i][1])) ** 2 < 10) {
            inter?.offer({
              id: `rain-gauge-bail-${i}`, x: CX + GAUGES[i][0], y: this.gy + 1, z: CZ + GAUGES[i][1], r: 3.2, priority: 5, hold: 0.7,
              label: this.fill[i] >= 0.8 ? `Hold to bail gauge ${i + 1} - about to burst!` : `Hold to bail gauge ${i + 1}`,
              act: () => this.bail(i),
            });
            break;
          }
        }
      }
    }
    this.game.frameBlips.push(this.blip);
    if (this.active) {
      const secs = Math.max(0, Math.ceil(this.timeLeft));
      const clock = `${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')}`;
      const hottest = this.fill.reduce((a, f, i, arr) => (f > arr[a] ? i : a), 0);
      this.setHud(`GAUGES ${this.bailedCount()}/4 bailed - gauge ${hottest + 1} filling - ${clock} left`);
    } else this.setHud('');
  }

  debug() {
    return { active: this.active, visible: this.group.visible, bailed: this.bailedCount(), bursts: this.bursts, fill: [...this.fill], stormX: Math.round(this.stormX), stormZ: Math.round(this.stormZ), timeLeft: Math.max(0, Math.round(this.timeLeft)), open: this.open() };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.puffs.dispose();
    this.gauges?.dispose();
    this.waters?.dispose();
    for (const r of this.rings) r.remove();
    this.rings.length = 0;
    this.stormBeam?.remove(); this.stormBeam = null;
    this.stormRing?.remove(); this.stormRing = null;
    this.hud?.remove();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh && m.geometry && !(m.geometry.userData as any).shared) m.geometry.dispose(); });
    delete (this.game as any).rainGaugeRace;
  }
}

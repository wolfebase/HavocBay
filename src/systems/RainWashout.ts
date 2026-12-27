/**
 * S1806 - Rain Washout: drive the rain, wash the heat.
 * Weather as a wanted eraser. Downpour zones drift around five wash gates
 * on the roads around (656, 11); only inside a downpour zone does heat
 * drop (5 per second, checked 1 Hz), dry road returns nothing, so you
 * chase the weather instead of hiding from cops. A 4-minute run over
 * 5 blipped gates: a gate crossed at 0 stars pays PAY.job, all 5 pays
 * PAY.gig; leaving the rain with heat over 2 stars costs 10 s.
 * Real wanted (game.wanted) and weather ((game as any).weather) are
 * polled with ?.; local drifting zones are the fallback either way.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';

const CX = 656, CZ = 11;
const NEAR = 300;
const RUN_SECONDS = 240;
const ZONE_R = 26;
const GATE_R = 10;
const OPEN_H = 12, CLOSE_H = 20;
const _m = new THREE.Matrix4();
const _cBlue = new THREE.Color(0x3a8fd8);
const _cLight = new THREE.Color(0x66c4ff);

interface Gate { x: number; z: number; rot: number; done: boolean; }

export class RainWashout implements System {
  static anchor = { x: CX, z: CZ, r: 140 };
  private group = new THREE.Group();
  private zoneBatch!: InstBatch;
  private gateHoops: InstHandle[] = [];
  private gateRings: InstHandle[] = [];
  private homeRing!: InstHandle;
  private puddleGeo: THREE.BufferGeometry | null = null;
  private puddleMat: THREE.MeshBasicMaterial | null = null;
  private blip: Blip = { x: CX, z: CZ, color: '#4aa3ff', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private gates: Gate[] = [
    { x: 738, z: 0, rot: Math.PI / 2, done: false },
    { x: 574, z: 0, rot: Math.PI / 2, done: false },
    { x: 656, z: -82, rot: 0, done: false },
    { x: 656, z: 82, rot: 0, done: false },
    { x: 738, z: 82, rot: Math.PI / 2, done: false },
  ];
  private zoneX = [CX, CX + 55, CX - 55, CX, CX + 55];
  private zoneZ = [CZ, CZ, CZ, CZ - 55, CZ + 55];
  private timeLeft = 0;
  private heatAcc = 0;
  private penaltyCd = 0;
  private inRain = false;
  private wasInRain = false;
  private zoneR = ZONE_R;
  private car: Vehicle | null = null;
  private prevWeather: string | null = null;
  private prevAuto: boolean | null = null;
  private lastGateToast = '';

  constructor(private game: Game) {
    (game as any).rainWashout = this;
    this.group.name = 'rain-washout';
    this.group.userData.noBatch = true;
    this.game.gfx.scene.add(this.group);
    this.build();
    this.zoneBatch = inst.batch('disc', 5, { owner: this.group, color: 0x3a8fd8 });
    this.homeRing = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 3, color: 0x4aa3ff, owner: this.group });
    for (const g of this.gates) {
      this.gateHoops.push(inst.add('hoop', { x: g.x, y: 3, z: g.z, scale: 5, rotY: g.rot, color: 0x4aa3ff, owner: this.group, visible: false }));
      this.gateRings.push(inst.add('ring', { x: g.x, y: 0.06, z: g.z, scale: 8, color: 0x4aa3ff, owner: this.group, visible: false }));
    }
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#9fd4ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(false); });
    const phone = (this.game as any).phone;
    if (phone && typeof phone.registerApp === 'function') {
      phone.registerApp({
        key: 'rainwashout', name: 'RAIN WASH', glyph: 'R', bg: '#2a6fd8',
        rows: () => [
          { t: 'Rain Washout', s: this.active ? `Gate ${this.doneCount() + 1} of 5 - ${Math.ceil(this.timeLeft)}s` : this.open() ? `Open ${OPEN_H}:00-${CLOSE_H}:00 - 5 gates` : `Closed - opens ${OPEN_H}:00`, c: '#4aa3ff' },
          { t: 'Start a run', s: `${PAY.job} dollars per clean gate, ${PAY.gig} for all 5`, act: () => this.start() },
        ],
      });
    }
  }

  private build() {
    props.add(this.group, 'neon', { x: CX, y: 4.2, z: CZ, text: 'RAIN', color: 0x35a3ff, rotY: Math.PI });
    props.add(this.group, 'floodlight', { x: CX - 12, z: CZ, rotY: Math.PI / 2, color: 0x9fd4ff });
    props.add(this.group, 'cones', { x: CX + 12, z: CZ, rotY: Math.PI / 2, color: 0xff9a3d });
    props.add(this.group, 'crates', { x: CX - 12, z: CZ, color: 0x8a6a40 });
    props.add(this.group, 'barrels', { x: CX + 12, z: CZ + 2, color: 0x2a6fd8 });
    props.add(this.group, 'lamp', { x: CX, z: CZ + 4, color: 0xffd98a });
    const parts: THREE.BufferGeometry[] = [];
    for (const g of this.gates) {
      const c = new THREE.CircleGeometry(9, 20).rotateX(-Math.PI / 2);
      c.translate(g.x, 0.04, g.z);
      parts.push(c);
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((p) => p.dispose());
    if (!geo) return;
    this.puddleGeo = geo;
    this.puddleMat = mats.uniqueBasic({ color: 0x4aa3ff, transparent: true, opacity: 0.28, depthWrite: false }) as THREE.MeshBasicMaterial;
    const mesh = new THREE.Mesh(geo, this.puddleMat);
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    mesh.renderOrder = 1;
    this.group.add(mesh);
  }

  private open(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= OPEN_H && h < CLOSE_H;
  }
  private doneCount(): number { let n = 0; for (const g of this.gates) if (g.done) n++; return n; }
  private nextGate(): Gate | null { for (const g of this.gates) if (!g.done) return g; return null; }
  private wanted(): { heat: number; level: number; addHeat(h: number): void } | undefined {
    const w = this.game.wanted as unknown as { heat: number; level: number; addHeat(h: number): void } | undefined;
    return w && typeof w.addHeat === 'function' ? w : undefined;
  }
  private weather(): { name?: string; auto?: boolean; cur?: { rain?: number }; setWeather?: (n: string, i?: boolean) => void } | undefined {
    return (this.game as any).weather as ReturnType<RainWashout['weather']> | undefined;
  }
  busy(): boolean { return this.active && !this.disposed; }

  start() {
    if (this.disposed || this.active) return;
    this.active = true;
    for (const g of this.gates) g.done = false;
    this.timeLeft = RUN_SECONDS;
    this.heatAcc = 0; this.penaltyCd = 0; this.inRain = false; this.wasInRain = false;
    this.lastGateToast = '';
    for (let i = 0; i < this.gates.length; i++) {
      this.gateHoops[i].setVisible(true);
      this.gateRings[i].setVisible(true);
    }
    const wx = this.weather();
    if (wx?.setWeather) {
      this.prevWeather = wx.name ?? null; this.prevAuto = wx.auto ?? null;
      try { wx.auto = false; wx.setWeather('rain', true); } catch { this.prevWeather = null; this.prevAuto = null; }
    }
    if (typeof this.game.spawnVehicle === 'function') {
      const kind = 'suv' in VEHICLE_SPECS ? 'suv' : 'sedan';
      try { this.car = this.game.spawnVehicle(kind, new THREE.Vector3(CX - 16, 0.9, 0), Math.PI / 2, 0x2a6fd8); } catch { this.car = null; }
    }
    this.game.bus.emit('mission', { kind: 'start', id: 'rain-washout', text: 'Chase the downpour - 5 wash gates' });
    this.game.hud.toast('RAIN WASHOUT', 'Stay in the blue downpour to wash heat');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5 });
  }

  stop(ok: boolean) {
    if (!this.active) return;
    this.active = false;
    for (const h of this.gateHoops) h.setVisible(false);
    for (const h of this.gateRings) h.setVisible(false);
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) {
      try { this.game.removeVehicle(this.car); } catch { /* already gone */ }
    }
    this.car = null;
    const wx = this.weather();
    if (wx?.setWeather && this.prevWeather) {
      try { wx.setWeather(this.prevWeather, true); if (this.prevAuto !== null) wx.auto = this.prevAuto; } catch { /* weather optional */ }
    }
    this.prevWeather = null; this.prevAuto = null;
    if (ok) {
      this.game.bus.emit('mission', { kind: 'pass', id: 'rain-washout' });
      this.game.hud.toast('WASHED CLEAN', `All 5 gates - +${PAY.gig} dollars`);
    } else if (this.doneCount() > 0) {
      this.game.bus.emit('mission', { kind: 'fail', id: 'rain-washout' });
    }
    this.setHud('');
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private tickHeat(d: number) {
    this.heatAcc += d;
    if (this.heatAcc < 1) return;
    this.heatAcc = 0;
    const wx = this.weather();
    this.zoneR = wx && (wx.cur?.rain ?? 0) > 0.5 ? 30 : ZONE_R;
    const w = this.wanted();
    if (this.active && this.inRain && w && w.heat > 0) w.addHeat(-5);
  }

  update(dt: number) {
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const near = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { this.setHud(''); return; }
    const t = this.game.time;
    // Drift rain zones: around their gate while running, around home when idle.
    for (let i = 0; i < 5; i++) {
      const target = this.active ? this.gates[i] : { x: CX + Math.cos(t * 0.045 + i * 1.7) * (45 + i * 8), z: CZ + Math.sin(t * 0.045 + i * 1.7) * (40 + i * 6) };
      const driftX = Math.sin(t * 0.16 + i * 2.1) * 7;
      const driftZ = Math.cos(t * 0.13 + i * 1.3) * 7;
      this.zoneX[i] += (target.x + driftX - this.zoneX[i]) * Math.min(1, d * 0.35);
      this.zoneZ[i] += (target.z + driftZ - this.zoneZ[i]) * Math.min(1, d * 0.35);
      _m.makeScale(this.zoneR, 1, this.zoneR);
      _m.setPosition(this.zoneX[i], 0.05, this.zoneZ[i]);
      this.zoneBatch.setMatrixAt(i, _m);
      this.zoneBatch.setColorAt(i, this.active ? _cLight : _cBlue);
    }
    // Player in rain?
    const p = this.game.player.position;
    const was = this.inRain;
    this.inRain = false;
    for (let i = 0; i < 5; i++) {
      const dx = p.x - this.zoneX[i], dz = p.z - this.zoneZ[i];
      if (dx * dx + dz * dz < this.zoneR * this.zoneR) { this.inRain = true; break; }
    }
    if (this.penaltyCd > 0) this.penaltyCd -= d;
    if (was && !this.inRain && this.active && this.wanted() && this.wanted()!.level > 2 && this.penaltyCd <= 0) {
      this.timeLeft -= 10; this.penaltyCd = 5;
      this.game.hud.toast('LEFT THE RAIN', 'Heat over 2 stars - 10 s lost');
    }
    this.wasInRain = this.inRain;
    if (this.active) {
      this.timeLeft -= d;
      this.tickHeat(d);
      const gate = this.nextGate();
      if (gate) {
        this.blip.x = gate.x; this.blip.z = gate.z; this.blip.color = this.inRain ? '#66c4ff' : '#4aa3ff';
        this.game.frameBlips.push(this.blip);
        if ((p.x - gate.x) ** 2 + (p.z - gate.z) ** 2 < GATE_R * GATE_R) {
          gate.done = true;
          const w = this.wanted();
          const clean = !w || w.level === 0;
          if (clean) {
            this.game.bus.emit('cash', { amount: PAY.job, reason: 'clean wash gate' });
            this.game.hud.toast('CLEAN GATE', `+${PAY.job} dollars`);
          } else {
            this.game.hud.toast('GATE WASHED', `Heat ${w!.level} stars - stay in the rain`);
          }
          (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5 });
          if (this.doneCount() === 5) {
            this.game.bus.emit('cash', { amount: PAY.gig, reason: 'rain washout all five' });
            this.stop(true);
            return;
          }
        }
        const w = this.wanted();
        this.setHud(`RAIN WASHOUT ${this.doneCount() + 1}/5 - ${Math.ceil(this.timeLeft)}s - HEAT ${w ? w.level : 0} - ${this.inRain ? 'WASHING' : 'DRY'}`);
      }
      if (this.timeLeft <= 0) {
        this.game.hud.toast('TIME UP', `${this.doneCount()}/5 gates washed`);
        this.stop(false);
      }
    } else {
      this.blip.x = CX; this.blip.z = CZ; this.blip.color = '#4aa3ff';
      this.game.frameBlips.push(this.blip);
      if (!this.game.dead && this.open() && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 100) {
        this.setHud(`RAIN WASHOUT - ${PAY.job} dollars a clean gate, ${PAY.gig} for all 5`);
      } else this.setHud('');
    }
    if (!this.game.dead && !this.active && this.open() && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 36) {
      (this.game as any).interact?.offer({
        id: 'rain-washout-start', x: CX, y: 1, z: CZ, r: 6, priority: 3, vehicleOk: true,
        label: `Rain Washout - 5 gates, ${PAY.gig} dollars`,
        act: () => this.start(),
      });
    }
  }

  debug() {
    const w = this.wanted();
    return {
      active: this.active, visible: this.group.visible,
      gates: this.doneCount(), timeLeft: Math.max(0, Math.ceil(this.timeLeft)),
      inRain: this.inRain, heat: w?.heat ?? 0, level: w?.level ?? 0,
      open: this.open(), zoneR: this.zoneR,
    };
  }

  dispose() {
    this.disposed = true;
    if (this.active) this.stop(false);
    else if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) {
      try { this.game.removeVehicle(this.car); } catch { /* already gone */ }
    }
    this.car = null;
    this.zoneBatch.dispose();
    for (const h of this.gateHoops) h.remove();
    for (const h of this.gateRings) h.remove();
    this.homeRing.remove();
    this.puddleGeo?.dispose(); this.puddleMat?.dispose();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh && m.geometry !== this.puddleGeo) m.geometry.dispose(); });
    this.hud?.remove();
    delete (this.game as any).rainWashout;
  }
}

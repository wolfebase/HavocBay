/**
 * S1308 Furrow Hill Haul - drive the digger, haul it up the ridge.
 * Depot near (1080, -880), 08:00-18:00: a 4-minute haul driving a
 * tractor-shovel digger to 4 blipped load pads in order up the ridge,
 * holding 1.5 s at each to scoop and tip (PAY.petty each, double if that
 * pad takes under 40 s). The slope slides the digger every 25 s (a tip
 * mid-slide costs 10 s) and a rival digger hauls the same pads (being
 * overtaken costs 10 s). Rolling the digger ends the run. Finish pays
 * PAY.big. At most 2 diggers, one load mesh, one blip, 1 Hz slide check.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';
import { Driver } from '../ai/Driver';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { prop } from '../render/PropInst';
import { PAY } from './Bank';

const CX = 1080, CZ = -880;
const NEAR = 300;
const DURATION = 240;
const HOLD_S = 1.5;
const PAD_R = 5;
const PENALTY = 10;
const FAST_S = 40;
const SLIDE_PERIOD = 25;
const SLIDE_WINDOW = 5;
const OPEN_H = 8, CLOSE_H = 18;
const COOLDOWN = 20;
const RIVAL_SPEED = 9;

const _q = new THREE.Quaternion();
const _up = new THREE.Vector3();
const _goal = new THREE.Vector3();

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count;
  const c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
const flat = (g: THREE.BufferGeometry) => { const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n; };
function part(g: THREE.BufferGeometry, x: number, y: number, z: number, hex: number, rx = 0, ry = 0, rz = 0) {
  g.rotateX(rx); g.rotateY(ry); g.rotateZ(rz); g.translate(x, y, z);
  return tint(flat(g), hex);
}

export class FurrowHillHaul implements System {
  static anchor = { x: CX, z: CZ, r: 150 };

  private group = new THREE.Group();
  private dyn = new THREE.Group();
  private geos: THREE.BufferGeometry[] = [];
  private ring: InstHandle;
  private loadMesh: THREE.Mesh;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ffb347', size: 10 };
  private pads: { x: number; y: number; z: number }[] = [];
  private state: 'idle' | 'active' = 'idle';
  private idx = 0;
  private timeLeft = 0;
  private padAge = 0;
  private runT = 0;
  private pollT = 0;
  private slideActive = false;
  private slidePushed = false;
  private rollT = 0;
  private cooldown = 0;
  private digger: Vehicle | null = null;
  private rival: Vehicle | null = null;
  private rivalDriver: Driver | null = null;
  private rivalIdx = 0;
  private rivalWait = 0;
  private rivalDone = false;
  private lastOvertaken = 0;
  private disposed = false;
  private coneHandles: InstHandle[] = [];

  constructor(private game: Game) {
    (game as any).furrowHillHaul = this;
    this.group.name = 'furrow-hill-haul';
    this.dyn.name = 'furrow-hill-haul-dyn';
    this.group.position.set(CX, 0, CZ);
    this.dyn.position.set(CX, 0, CZ);
    this.dyn.visible = false;
    const padZ = [-884, -906, -928, -950];
    const padX = [CX, CX - 6, CX + 6, CX];
    for (let i = 0; i < 4; i++) this.pads.push({ x: padX[i], y: this.ground(padX[i], padZ[i]), z: padZ[i] });
    this.buildKit();
    this.loadMesh = new THREE.Mesh(new THREE.BoxGeometry(2.4, 1.1, 1.8), mats.std({ color: 0x8a5a33, roughness: 0.95 }));
    this.loadMesh.castShadow = false;
    this.geos.push(this.loadMesh.geometry);
    this.dyn.add(this.loadMesh);
    game.gfx.scene.add(this.group);
    game.gfx.scene.add(this.dyn);
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: PAD_R, color: 0xffb347, owner: this.dyn, visible: false });
    if (game.hud?.region) {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#ffd9a0;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      game.hud.region('bc').appendChild(this.hud);
    }
  }

  busy(): boolean { return this.state === 'active'; }

  debug() {
    return {
      active: this.state === 'active',
      visible: this.group.visible || this.dyn.visible,
      loads: this.idx,
      timeLeft: this.state === 'active' ? Math.ceil(this.timeLeft) : 0,
      hoursOpen: this.hoursOpen(),
      sliding: this.slideActive,
      rivalLoad: this.rivalIdx,
      rivalDone: this.rivalDone,
    };
  }

  private ground(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* fallback */ }
    return 4;
  }

  private hoursOpen() {
    const h = this.game.gfx.timeOfDay;
    return h >= OPEN_H && h < CLOSE_H;
  }

  private merge(parts: THREE.BufferGeometry[], parent: THREE.Object3D) {
    const merged = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!merged) return;
    this.geos.push(merged);
    const mesh = new THREE.Mesh(merged, mats.std({ vertexColors: true, roughness: 0.85, metalness: 0.2 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    parent.add(mesh);
  }

  private buildKit() {
    const parts: THREE.BufferGeometry[] = [];
    for (const p of this.pads) { // pad decks (local coords, group at CX/CZ)
      parts.push(part(new THREE.BoxGeometry(9, 0.35, 9), p.x - CX, p.y + 0.18, p.z - CZ, 0x9a7b4f));
      parts.push(part(new THREE.ConeGeometry(1.5, 1.1, 8), p.x - CX + 3.4, p.y + 0.55, p.z - CZ + 3.4, 0x7a4f28));
      parts.push(part(new THREE.ConeGeometry(1.1, 0.9, 8), p.x - CX - 3.4, p.y + 0.45, p.z - CZ - 3.2, 0x8a5a33));
      parts.push(part(new THREE.BoxGeometry(1.2, 0.5, 1.2), p.x - CX, p.y + 0.4, p.z - CZ + 4.6, 0xffd23f));
    }
    for (let i = 0; i < this.pads.length - 1; i++) { // track edge cones between pads
      const a = this.pads[i], b = this.pads[i + 1];
      for (let s = 0.25; s < 1; s += 0.25) {
        const x = a.x + (b.x - a.x) * s, z = a.z + (b.z - a.z) * s, y = this.ground(x, z);
        this.coneHandles.push(inst.add(prop('cone'), { x: x - 4.5, y, z, owner: this.group }));
        this.coneHandles.push(inst.add(prop('cone'), { x: x + 4.5, y, z, owner: this.group }));
      }
    }
    const dy = this.ground(CX - 8, CZ + 10); // depot sign + barrels
    parts.push(part(new THREE.BoxGeometry(5, 1.1, 0.25), -8, dy + 1.1, 10, 0xffd23f));
    parts.push(part(new THREE.BoxGeometry(5.2, 0.15, 0.3), -8, dy + 1.75, 10, 0x39434e));
    parts.push(part(new THREE.BoxGeometry(0.18, 1.8, 0.18), -10.2, dy + 0.9, 10, 0x5a6068));
    parts.push(part(new THREE.BoxGeometry(0.18, 1.8, 0.18), -5.8, dy + 0.9, 10, 0x5a6068));
    for (let i = 0; i < 3; i++) parts.push(part(new THREE.CylinderGeometry(0.55, 0.55, 1.1, 10), -12 + i * 1.3, dy + 0.55, 6, i % 2 ? 0x2b6fd6 : 0xd8542e));
    this.merge(parts, this.group);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private markPad() {
    if (this.idx >= this.pads.length) { this.ring.setVisible(false); return; }
    const p = this.pads[this.idx];
    this.ring.set(p.x, p.y + 0.07, p.z, PAD_R);
    this.ring.setVisible(true);
    this.loadMesh.position.set(p.x - CX, p.y + 0.7, p.z - CZ);
    this.loadMesh.visible = true;
    this.blip.x = p.x; this.blip.z = p.z;
  }

  private start() {
    if (this.state === 'active' || this.cooldown > 0) return;
    if (!this.hoursOpen()) { this.game.hud.toast('HAUL YARD CLOSED', `Furrow Hill Haul runs ${OPEN_H}:00-${CLOSE_H}:00`); return; }
    const kind = 'tractor-shovel' in VEHICLE_SPECS ? 'tractor-shovel' : 'tractor';
    const dy = this.ground(CX - 8, CZ + 6);
    try {
      this.digger = this.game.spawnVehicle(kind, new THREE.Vector3(CX - 8, dy + 1, CZ + 6), Math.PI, 0xd8a23a);
      this.digger.input.handbrake = true;
    } catch { this.digger = null; }
    try {
      this.rival = this.game.spawnVehicle(kind, new THREE.Vector3(CX + 8, this.ground(CX + 8, CZ + 6) + 1, CZ + 6), Math.PI, 0x3a7bd8);
      this.rival.input.handbrake = false;
      this.rivalDriver = new Driver(this.rival);
      this.rivalDriver.cruise = RIVAL_SPEED; this.rivalDriver.aggression = 0.5; this.rivalDriver.lane = 2.2;
      this.rivalDriver.hold = false;
    } catch { this.rival = null; this.rivalDriver = null; }
    this.state = 'active';
    this.idx = 0; this.timeLeft = DURATION; this.padAge = 0; this.runT = 0;
    this.pollT = 0; this.slideActive = false; this.slidePushed = false; this.rollT = 0;
    this.rivalIdx = 0; this.rivalWait = 0; this.rivalDone = false; this.lastOvertaken = 0;
    this.dyn.visible = true;
    this.markPad();
    this.game.bus.emit('mission', { kind: 'start', id: 'furrow-hill-haul', text: 'Haul 4 loads up the ridge' });
    this.game.hud.toast('FURROW HILL HAUL', 'Drive the digger - hold to scoop and tip each blipped pad');
  }

  private scoop() {
    if (this.state !== 'active' || this.idx >= this.pads.length) return;
    const fast = this.padAge < FAST_S;
    const pay = fast ? PAY.petty * 2 : PAY.petty;
    if (this.slideActive) {
      this.timeLeft = Math.max(0, this.timeLeft - PENALTY);
      this.game.hud.toast(`LOAD ${this.idx + 1}/4 TIPPED MID-SLIDE`, `+${pay} dollars - -${PENALTY} seconds`);
    } else {
      this.game.hud.toast(`LOAD ${this.idx + 1}/4 HAULED`, `+${pay} dollars${fast ? ' (under 40 s - double)' : ''}`);
    }
    this.game.bus.emit('cash', { amount: pay, reason: 'furrow hill load' });
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/success_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    this.idx++; this.padAge = 0;
    if (this.idx >= this.pads.length) this.finish(true);
    else this.markPad();
  }

  private finish(ok: boolean, why = '') {
    if (this.state !== 'active') return;
    this.state = 'idle';
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.big, reason: 'furrow hill haul complete' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'furrow-hill-haul' });
      this.game.hud.toast(this.rivalDone ? 'HAUL DONE - RIVAL WON THE RACE' : 'RIDGE HAULED - YOU BEAT THE RIVAL', `Bonus +${PAY.big} dollars`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'furrow-hill-haul' });
      this.game.hud.toast('HAUL OVER', why || 'Out of time');
    }
    this.clearRun();
    this.cooldown = COOLDOWN;
    this.setHud('');
  }

  private clearRun() {
    if (this.rivalDriver) { this.rivalDriver.hold = true; this.rivalDriver = null; }
    if (this.digger && !this.digger.destroyed) {
      if (this.game.player.vehicle === this.digger) { try { this.game.player.exit(); } catch { /* already out */ } }
      try { this.game.removeVehicle(this.digger); } catch { /* gone */ }
    }
    if (this.rival && !this.rival.destroyed) {
      try { this.game.removeVehicle(this.rival); } catch { /* gone */ }
    }
    this.digger = null; this.rival = null;
    this.dyn.visible = false;
    this.ring.setVisible(false);
    this.loadMesh.visible = false;
  }

  private slideTick() {
    const phase = this.runT % SLIDE_PERIOD;
    this.slideActive = phase < SLIDE_WINDOW;
    if (this.slideActive && !this.slidePushed) {
      this.slidePushed = true;
      const d = this.digger;
      if (d && !d.destroyed) {
        try {
          const lv = d.body.linvel();
          d.body.setLinvel({ x: lv.x + 2.5, y: lv.y, z: lv.z + 4.5 }, true); // downhill (+z) and sideways
        } catch { /* physics busy */ }
        this.game.hud.toast('THE SLOPE SLIDES THE DIGGER', 'Hold on - a tip mid-slide costs 10 s');
      }
    }
    if (!this.slideActive) this.slidePushed = false;
    if (this.rival && !this.rival.destroyed && this.rivalIdx > this.idx && this.rivalIdx > this.lastOvertaken) {
      this.lastOvertaken = this.rivalIdx;
      this.timeLeft = Math.max(0, this.timeLeft - PENALTY);
      this.game.hud.toast('RIVAL OVERTAKES YOU', `-${PENALTY} seconds - keep up`);
    }
  }

  private updateRival(dt: number) {
    const r = this.rival, drv = this.rivalDriver;
    if (!r || !drv || r.destroyed || this.rivalDone || this.game.player.vehicle === r) return;
    if (this.rivalWait > 0) { this.rivalWait -= dt; _goal.set(r.position.x, 1, r.position.z); drv.goal = _goal; drv.hold = true; try { drv.update(dt, this.game.vehicles); } catch { /* glitch */ } return; }
    const target = this.pads[Math.min(this.rivalIdx, this.pads.length - 1)];
    _goal.set(target.x, target.y + 1, target.z);
    drv.goal = _goal; drv.cruise = RIVAL_SPEED; drv.hold = false;
    try { drv.update(dt, this.game.vehicles); } catch { /* driver glitch: keep hauling */ }
    if (Math.hypot(r.position.x - target.x, r.position.z - target.z) < 6) {
      this.rivalWait = HOLD_S; // rival scoops
      this.rivalIdx++;
      if (this.rivalIdx >= this.pads.length) {
        this.rivalDone = true;
        drv.hold = true;
        this.game.hud.toast('RIVAL FINISHES THE RIDGE', `Rival hauled all 4 in ${Math.ceil(this.runT)} s - catch up`);
      }
    }
  }

  private checkRolled(dt: number) {
    const d = this.digger;
    if (!d || d.destroyed) return;
    try {
      _q.copy(d.quaternion);
      _up.set(0, 1, 0).applyQuaternion(_q);
      if (_up.y < 0.25) {
        this.rollT += dt;
        if (this.rollT > 1.5) this.finish(false, 'The digger rolled on the ridge');
      } else this.rollT = 0;
    } catch { /* body gone */ }
  }

  update(dt: number) {
    if (this.disposed) return;
    if (this.cooldown > 0) this.cooldown -= dt;
    const p = this.game.player?.position;
    if (!p || this.game.dead) {
      if (this.state === 'active') this.finish(false, 'Run over');
      this.setHud('');
      return;
    }
    if (this.state === 'active') {
      this.timeLeft -= dt; this.padAge += dt; this.runT += dt;
      if (this.timeLeft <= 0) { this.finish(false, 'Out of time'); return; }
      this.pollT -= dt;
      if (this.pollT <= 0) { this.pollT = 1; this.slideTick(); if (this.timeLeft <= 0) { this.finish(false, 'Penalties cost the last seconds'); return; } }
      this.updateRival(dt);
      this.checkRolled(dt);
      if (this.state !== 'active') return;
      const target = this.pads[this.idx];
      this.blip.x = target.x; this.blip.z = target.z;
      this.game.frameBlips.push(this.blip);
      const secs = Math.ceil(this.timeLeft);
      this.setHud(`LOAD ${this.idx + 1}/4 - ${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')} left${this.slideActive ? ' - SLIDING (-10s if tipped)' : ''} - rival ${this.rivalDone ? 'done' : `${this.rivalIdx}/4`}`);
      const inter = (this.game as any).interact;
      const focus = this.game.player.vehicle === this.digger && this.digger ? this.digger.position : p;
      if (inter && Math.hypot(focus.x - target.x, focus.z - target.z) < PAD_R) {
        inter.offer({
          id: 'furrow-hill-scoop', x: target.x, y: target.y + 1, z: target.z, r: PAD_R, priority: 9, hold: HOLD_S, vehicleOk: true,
          label: `Hold to scoop and tip load ${this.idx + 1}/4 - ${this.padAge < FAST_S ? PAY.petty * 2 : PAY.petty} dollars${this.slideActive ? ' (sliding: -10 s)' : ''}`,
          act: () => this.scoop(),
        });
      }
      return;
    }

    const cam = this.game.gfx.camera.position;
    if (Math.hypot(cam.x - CX, cam.z - CZ) > NEAR) { this.group.visible = false; this.setHud(''); return; }
    this.group.visible = true;
    const inter = (this.game as any).interact;
    const nearDepot = Math.hypot(p.x - (CX - 8), p.z - (CZ + 6)) < 6;
    if (!this.hoursOpen()) {
      this.setHud(`FURROW HILL HAUL ${OPEN_H}:00-${CLOSE_H}:00 - diggers parked`);
      if (inter && nearDepot) inter.offer({
        id: 'furrow-hill-closed', x: CX - 8, y: 1, z: CZ + 6, r: 6, priority: 3, vehicleOk: true,
        label: `Furrow Hill Haul ${OPEN_H}:00-${CLOSE_H}:00`,
        act: () => this.game.hud.toast('YARD CLOSED', `Hauls run ${OPEN_H}:00-${CLOSE_H}:00`),
      });
      return;
    }
    this.setHud(this.cooldown > 0 ? `FURROW HILL HAUL - next digger in ${Math.ceil(this.cooldown)}s` : `FURROW HILL HAUL - 4 loads up the ridge, finish pays ${PAY.big} dollars`);
    if (inter && nearDepot) {
      inter.offer({
        id: 'furrow-hill-start', x: CX - 8, y: 1, z: CZ + 6, r: 6, priority: 8, vehicleOk: true,
        label: `Start the haul - 4 loads, ${PAY.big} dollars`,
        act: () => this.start(),
      });
    }
  }

  dispose() {
    this.disposed = true;
    if (this.state === 'active') this.state = 'idle';
    this.clearRun();
    this.game.gfx.scene.remove(this.group);
    this.game.gfx.scene.remove(this.dyn);
    for (const g of this.geos) g.dispose();
    for (const h of this.coneHandles) h.remove(); this.coneHandles.length = 0;
    this.ring.remove();
    this.hud?.remove();
    delete (this.game as any).furrowHillHaul;
  }
}

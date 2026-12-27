import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';
import { mats } from '../render/Mats';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { prop } from '../render/PropInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';

const CX = -328, CZ = 328;
const NEAR = 300;
const RUN_TIME = 240;
const METER_MAX = 20;
const GATES = [283, 238, 193, 148, 103]; // z positions on the x = -328 road, heading south
const _m = new THREE.Matrix4();
const _c = new THREE.Color();
const _p = new THREE.Vector3();

export class SirenJoust implements System {
  static anchor = { x: CX, z: CZ, r: 140 };
  private group = new THREE.Group();
  private disposed = false;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: GATES[0], color: '#ffd23f', size: 9 };
  private gateHandles: InstHandle[] = [];
  private coneBatch: InstBatch | null = null;
  private gateStateShown = '';
  private cop: Vehicle | null = null;
  private fallback: THREE.Group | null = null;
  private fallbackMat: THREE.MeshStandardMaterial | null = null;
  private fbX = CX; private fbZ = CZ + 12; private fbYaw = Math.PI; private fbSpeed = 0;
  private myGeos: THREE.BufferGeometry[] = [];
  private active = false;
  private sirenOn = false;
  private meter = METER_MAX;
  private blindT = 0;
  private timeLeft = RUN_TIME;
  private gateIdx = 0;
  private blindedCount = 0;
  private prevPz = CZ;
  private tickAcc = 0;
  private best = 0;

  constructor(private game: Game) {
    (game as any).sirenJoust = this;
    this.group.name = 'siren-joust';
    this.game.gfx.scene.add(this.group);
    this.build();
    try { this.best = Number(JSON.parse(localStorage.getItem('havocbay-siren-joust') ?? '{}').best) || 0; } catch { this.best = 0; }
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
  }

  private hour(): number {
    const h = this.game.gfx.timeOfDay;
    return typeof h === 'number' && isFinite(h) ? h : 19;
  }
  private open(): boolean { return this.hour() >= 17 && this.hour() < 23; }
  busy(): boolean { return this.active; }

  private build() {
    props.add(this.group, 'gantrywide', { x: CX, z: CZ, text: 'SIREN JOUST', color: 0x35e0ff });
    // East pavements only: x -316/-313 (12-15 m off x=-328), z kept >= 12 m off z=328.
    props.add(this.group, 'neon', { x: -313, y: 4.2, z: 316, rotY: -Math.PI / 2, text: 'SIREN', color: 0x35e0ff });
    props.add(this.group, 'lamp', { x: -316, z: 352, color: 0xffe9a0 });
    props.add(this.group, 'crates', { x: -316, z: 306, color: 0xb08a4f });
    props.add(this.group, 'bench', { x: -313, z: 340, rotY: -Math.PI / 2 });
    props.add(this.group, 'cones', { x: -316, z: 370, rotY: Math.PI / 2, color: 0xff7722 });
    this.coneBatch = inst.batch(prop('coneUnit'), 12, { owner: this.group, base: new THREE.Matrix4().makeScale(0.35, 0.75, 0.35), color: 0xff7722 });
    for (let i = 0; i < 12; i++) {
      _m.makeTranslation(-316, 0, i < 6 ? 292 + i * 4.5 : 340 + (i - 6) * 4.5);
      this.coneBatch.setMatrixAt(i, _m);
      this.coneBatch.setColorAt(i, _c.setHex(0xff7722));
    }
    for (const gz of GATES) {
      // Gate hoops stand over the road: only while a run is on.
      this.gateHandles.push(inst.add('hoop', { x: CX, y: 4.5, z: gz, scale: 4.5, rotY: Math.PI / 2, color: 0x3a5a78, owner: this.group, visible: false }));
    }
    this.refreshGateColors();
  }

  private refreshGateColors() {
    const key = `${this.gateIdx}|${this.blindedCount}|${this.active}`;
    if (key === this.gateStateShown) return;
    this.gateStateShown = key;
    for (let i = 0; i < this.gateHandles.length; i++) {
      const h = this.gateHandles[i]; if (!h) continue;
      h.setColor(i < this.gateIdx ? 0x3cdc5a : i === this.gateIdx ? 0xffd23f : 0x3a5a78);
    }
  }

  private addHeat(h: number) {
    try { const w = this.game.wanted as { addHeat?: (n: number) => void } | undefined; if (w && typeof w.addHeat === 'function') w.addHeat(h); } catch { /* heat optional */ }
  }

  private spawnCop() {
    const p = this.game.player.position;
    const spawn = (this.game as any).spawnVehicle as ((k: string, pos: THREE.Vector3, yaw: number, c: number) => Vehicle) | undefined;
    if (typeof spawn === 'function') {
      try {
        const kind = 'police' in VEHICLE_SPECS ? 'police' : 'sedan';
        const v = spawn.call(this.game, kind, new THREE.Vector3(p.x, 0.9, p.z + 12), Math.PI, 0x1a2a4a);
        if (v) { v.driver = 'ai'; v.siren = true; v.input.handbrake = false; v.input.throttle = 0; v.input.steer = 0; this.cop = v; return; }
      } catch { this.cop = null; }
    }
    // Fallback: local cop car built from mats (no spawnVehicle).
    const parts: THREE.BufferGeometry[] = [];
    const body = new THREE.BoxGeometry(1.9, 0.55, 4.4).toNonIndexed(); body.translate(0, 0.55, 0); parts.push(body);
    const cabin = new THREE.BoxGeometry(1.6, 0.5, 2.0).toNonIndexed(); cabin.translate(0, 1.05, -0.3); parts.push(cabin);
    const bar = new THREE.BoxGeometry(1.4, 0.14, 0.4).toNonIndexed(); bar.translate(0, 1.38, -0.3); parts.push(bar);
    const geo = mergeGeometries(parts, false);
    if (!geo) return;
    parts.forEach((g) => g.dispose());
    this.myGeos.push(geo);
    this.fallbackMat = mats.unique({ color: 0x1a2a4a, roughness: 0.35, metalness: 0.6, emissive: 0x1040ff, emissiveIntensity: 0.6 });
    const mesh = new THREE.Mesh(geo, this.fallbackMat);
    mesh.castShadow = false;
    const g = new THREE.Group();
    g.add(mesh);
    this.fbX = p.x; this.fbZ = p.z + 12; this.fbYaw = Math.PI; this.fbSpeed = 0;
    g.position.set(this.fbX, 0, this.fbZ); g.rotation.y = this.fbYaw;
    this.group.add(g);
    this.fallback = g;
  }

  private removeCop() {
    if (this.cop && !this.cop.destroyed && this.game.player.vehicle !== this.cop) {
      try { (this.game as any).removeVehicle?.(this.cop); } catch { /* already gone */ }
    }
    this.cop = null;
    if (this.fallback) { this.group.remove(this.fallback); this.fallback = null; }
    this.fbSpeed = 0;
  }

  start() {
    if (this.disposed || this.active) return;
    if (!this.open()) { this.game.hud.toast('CLOSED', 'Siren Joust runs 17:00-23:00'); return; }
    if (!this.game.player.vehicle) { this.game.hud.toast('NEED A CAR', 'Drive to the SIREN sign'); return; }
    this.active = true;
    this.sirenOn = false; this.meter = METER_MAX; this.blindT = 0;
    this.timeLeft = RUN_TIME; this.gateIdx = 0; this.blindedCount = 0;
    this.tickAcc = 0;
    this.prevPz = this.game.player.position.z;
    const pv = this.game.player.vehicle; if (pv) pv.siren = false;
    this.spawnCop();
    for (const h of this.gateHandles) h.setVisible(true);
    this.refreshGateColors();
    this.addHeat(30);
    this.game.bus.emit('mission', { kind: 'start', id: 'siren-joust', text: 'Pulse the siren, blind the cop at 5 gates' });
    this.game.hud.toast('SIREN JOUST', 'Siren on blinds the cop but drains the meter');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5 });
  }

  stop() { if (this.active) this.endRun(false); }

  private endRun(finished: boolean) {
    if (!this.active) return;
    this.active = false;
    const pv = this.game.player.vehicle; if (pv) pv.siren = false;
    this.sirenOn = false; this.blindT = 0;
    for (const h of this.gateHandles) h.setVisible(false);
    this.removeCop();
    if (finished && this.gateIdx >= GATES.length) {
      this.game.bus.emit('mission', { kind: 'pass', id: 'siren-joust' });
      if (this.blindedCount === GATES.length) {
        this.game.bus.emit('cash', { amount: PAY.gig, reason: 'siren joust gig' });
        this.game.hud.toast('GIG BANKED', `All 5 blinded - +${PAY.gig} dollars`);
        if (this.blindedCount > this.best) { this.best = this.blindedCount; try { localStorage.setItem('havocbay-siren-joust', JSON.stringify({ best: this.best })); } catch { /* private */ } }
      } else {
        this.game.hud.toast('JOUST OVER', `${this.blindedCount}/5 blinded - no gig`);
      }
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'siren-joust' });
      this.game.hud.toast('JOUST OVER', `${this.gateIdx}/5 gates`);
    }
    this.setHud('');
  }

  private toggleSiren() {
    if (!this.active) return;
    const pv = this.game.player.vehicle;
    if (!pv) return;
    if (this.meter <= 0.05 && !this.sirenOn) { this.game.hud.toast('METER EMPTY', 'Siren off: let it recharge'); return; }
    this.sirenOn = !this.sirenOn;
    pv.siren = this.sirenOn;
    if (this.sirenOn) this.blindT = 2;
    else if (this.blindT < 2) this.blindT = Math.max(this.blindT, 0);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: this.sirenOn ? 0.6 : 0.3 });
  }

  private onGate() {
    const blinded = this.blindT > 0;
    const empty = this.meter <= 0.05;
    if (blinded) {
      this.blindedCount++;
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'siren joust gate' });
      this.addHeat(10);
      this.game.hud.toast('BLINDED GATE', `+${PAY.job} dollars`);
    } else {
      this.game.hud.toast('GATE UNBLINDED', 'Pulse the siren before the gate');
    }
    if (empty) {
      this.timeLeft -= 10;
      this.game.hud.toast('METER EMPTY', '-10 seconds');
    }
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.55 });
    this.gateIdx++;
    this.refreshGateColors();
    if (this.gateIdx >= GATES.length) this.endRun(true);
  }

  private driveCop(dt: number, playerSpeed: number) {
    const p = this.game.player.position;
    const blinded = this.blindT > 0;
    if (this.cop && !this.cop.destroyed) {
      const v = this.cop;
      const dx = p.x - v.position.x, dz = p.z - v.position.z;
      const dist = Math.hypot(dx, dz);
      const want = Math.atan2(dx, dz);
      const off = Math.atan2(Math.sin(want - v.yaw), Math.cos(want - v.yaw));
      if (blinded) {
        v.input.throttle = 0; v.input.handbrake = true; v.input.steer = 0;
        return;
      }
      v.input.handbrake = false;
      v.input.steer = THREE.MathUtils.clamp(-off * 1.8, -1, 1);
      const target = playerSpeed + (dist > 14 ? 3 : dist < 5 ? -2 : 0);
      v.input.throttle = v.speed < target - 0.8 ? 0.9 : v.speed > target + 1.2 ? -0.5 : 0.2;
      return;
    }
    if (this.fallback) {
      const dx = p.x - this.fbX, dz = p.z - this.fbZ;
      const want = Math.atan2(dx, dz);
      const off = Math.atan2(Math.sin(want - this.fbYaw), Math.cos(want - this.fbYaw));
      this.fbYaw += off * Math.min(1, dt * 3);
      if (blinded) this.fbSpeed = Math.max(0, this.fbSpeed - 14 * dt);
      else {
        const dist = Math.hypot(dx, dz);
        const target = playerSpeed + (dist > 14 ? 3 : 0);
        this.fbSpeed += (target - this.fbSpeed) * Math.min(1, dt * 1.5);
      }
      this.fbX += Math.sin(this.fbYaw) * this.fbSpeed * dt;
      this.fbZ += Math.cos(this.fbYaw) * this.fbSpeed * dt;
      this.fallback.position.set(this.fbX, 0, this.fbZ);
      this.fallback.rotation.y = this.fbYaw;
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }
  private ensureHud() {
    if (this.hud) return;
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
  }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { if (!this.active) this.setHud(''); return; }
    this.ensureHud();
    const d = Math.min(dt, 0.05);
    const pp = this.game.player.position;
    const distSq = (pp.x - CX) ** 2 + (pp.z - CZ) ** 2;

    if (!this.active) {
      if (this.open() && !this.game.dead && this.game.player.vehicle && distSq < 196) {
        (this.game as any).interact?.offer({
          id: 'siren-joust-start', x: CX, y: 1, z: CZ, r: 14, priority: 3, vehicleOk: true,
          label: `Start Siren Joust - ${GATES.length} gates`,
          act: () => this.start(),
        });
        this.setHud('SIREN JOUST - start from a car');
      } else this.setHud('');
      return;
    }

    // Siren toggle, offered every frame while running (tap on phones, E on desktop).
    (this.game as any).interact?.offer({
      id: 'siren-joust-toggle', x: pp.x, y: 1, z: pp.z, r: 20, priority: 4, vehicleOk: true,
      label: this.sirenOn ? 'Siren OFF - save the meter' : 'Siren ON - blind the cop',
      act: () => this.toggleSiren(),
    });

    if (this.game.dead || !this.game.player.vehicle) { this.endRun(false); return; }
    this.timeLeft -= d;
    if (this.timeLeft <= 0) { this.endRun(false); return; }

    // 10 Hz meter / blind tick, only while near (we are past the far return).
    this.tickAcc += d;
    if (this.tickAcc >= 0.1) {
      this.tickAcc = 0;
      if (this.sirenOn) {
        this.meter = Math.max(0, this.meter - 0.1);
        this.blindT = 2;
        if (this.meter <= 0) { this.sirenOn = false; const pv = this.game.player.vehicle; if (pv) pv.siren = false; this.game.hud.toast('METER EMPTY', 'Siren off - recharge'); }
      } else {
        this.meter = Math.min(METER_MAX, this.meter + 0.07);
        this.blindT = Math.max(0, this.blindT - 0.1);
      }
    }

    // Gate crossing: player z crosses the next gate plane heading south.
    if (this.gateIdx < GATES.length) {
      const gz = GATES[this.gateIdx];
      if (this.prevPz > gz && pp.z <= gz && Math.abs(pp.x - CX) < 13) this.onGate();
      else if ((pp.x - CX) ** 2 + (pp.z - gz) ** 2 < 36) this.onGate();
    }
    this.prevPz = pp.z;
    if (!this.active) return;

    const pv = this.game.player.vehicle;
    if (pv) this.driveCop(d, Math.abs(pv.speed));

    if (this.gateIdx < GATES.length) {
      this.blip.x = CX; this.blip.z = GATES[this.gateIdx];
      this.game.frameBlips.push(this.blip);
    }
    const state = this.sirenOn ? 'ON' : this.blindT > 0 ? 'BLIND' : 'OFF';
    this.setHud(`SIREN ${state} - meter ${Math.ceil(this.meter)}s - GATE ${Math.min(this.gateIdx + 1, GATES.length)}/${GATES.length} - ${Math.ceil(Math.max(0, this.timeLeft))}s`);
  }

  debug() {
    return {
      active: this.active, visible: this.group.visible,
      gate: this.gateIdx, blinded: this.blindedCount, meter: Math.round(this.meter * 10) / 10,
      blindT: Math.round(this.blindT * 10) / 10, timeLeft: Math.max(0, Math.ceil(this.timeLeft)),
      cop: !!(this.cop || this.fallback), sirenOn: this.sirenOn,
    };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    const pv = this.game.player.vehicle; if (pv) pv.siren = false;
    this.removeCop();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh && m.geometry && !this.myGeos.includes(m.geometry)) { /* prop kit owns shared geo */ } });
    for (const g of this.myGeos) g.dispose();
    if (this.fallbackMat) this.fallbackMat.dispose();
    this.fallbackMat = null;
    for (const h of this.gateHandles) h.remove();
    this.gateHandles.length = 0;
    if (this.coneBatch) this.coneBatch.dispose();
    this.coneBatch = null;
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).sirenJoust;
  }
}

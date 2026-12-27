import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from '../systems/Bank';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';

const CX = 1190, CZ = -1963;
const NEAR = 300;
const DURATION = 360;
const GOAL = 4;
const CRATES = 6;
const STOP_SPEED = 2; // m/s: below this the load starts to melt (1 Hz check)
const PASS_SPEED = 4; // m/s: must be moving this fast through a gate
const GATE_R = 6;

const _m = new THREE.Matrix4();
const _col = new THREE.Color();
const _prev = { x: 0, z: 0, t: -10 };
let _prevInit = false;

interface Gate { x: number; z: number; y: number; done: boolean; heatCharged: boolean; ring: InstHandle }

export class IceTruckSmuggle implements System {
  static anchor = { x: CX, z: CZ, r: 150 };
  private group = new THREE.Group();
  private gates: Gate[] = [];
  private crates: InstBatch | null = null;
  private truck: Vehicle | null = null;
  private fallbackTruck: THREE.Group | null = null;
  private disposed = false;
  private running = false;
  private phase: 'gates' | 'return' = 'gates';
  private left = 0;
  private gateIdx = 0;
  private loads = 0;
  private cratesLeft = CRATES;
  private stoppedThisLoad = false;
  private meltsThisLoad = 0;
  private meltAcc = 0;
  private groundY = 61;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#35e0ff', size: 9 };
  private geos: THREE.BufferGeometry[] = [];
  private myMats: THREE.Material[] = [];
  private _footSpeed = 0;

  constructor(private game: Game) {
    (game as any).iceTruckSmuggle = this;
    this.group.name = 'ice-truck-smuggle';
    this.game.gfx.scene.add(this.group);
    try { const y = this.game.city.heightAt(CX, CZ); if (Number.isFinite(y)) this.groundY = y; } catch { /* fallback 61 */ }
    this.build();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#aee6ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(false); });
  }

  private ground(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* fallback */ }
    return this.groundY;
  }

  private build() {
    const gy = this.groundY;
    // Frost pad, snow banks and fence posts along the ridge track (merged, one mesh per material).
    const parts: THREE.BufferGeometry[] = [];
    const pad = new THREE.BoxGeometry(14, 0.25, 16).toNonIndexed();
    pad.translate(CX, gy + 0.12, CZ + 4); parts.push(pad);
    for (let i = 0; i < 5; i++) {
      const bank = new THREE.BoxGeometry(2.2, 0.7, 5).toNonIndexed();
      bank.translate(CX + (i % 2 === 0 ? -7.5 : 7.5), gy + 0.35, CZ - 8 - i * 22); parts.push(bank);
      const postL = new THREE.BoxGeometry(0.18, 1.1, 0.18).toNonIndexed();
      postL.translate(CX - 4.2, gy + 0.55, CZ - 12 - i * 24); parts.push(postL);
      const postR = new THREE.BoxGeometry(0.18, 1.1, 0.18).toNonIndexed();
      postR.translate(CX + 4.2, gy + 0.55, CZ - 12 - i * 24); parts.push(postR);
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      this.geos.push(geo);
      const m = new THREE.Mesh(geo, mats.std({ color: 0xdfeef2, roughness: 0.9 }));
      m.receiveShadow = true; m.matrixAutoUpdate = false; m.updateMatrix();
      this.group.add(m);
    }
    // Frosted ice-truck fallback prop (only used if game.spawnVehicle is unavailable).
    this.fallbackTruck = this.buildFallbackTruck();
    this.group.add(this.fallbackTruck);
    // Dressing (R23): gantry over the track, cones, ICE neon, crates, barrels, lamps.
    props.add(this.group, 'gantry', { x: CX, y: gy, z: CZ - 8, text: 'ICE RUN', color: 0x35e0ff });
    props.add(this.group, 'cones', { x: CX - 6, y: gy, z: CZ + 6, rotY: 0.2 });
    props.add(this.group, 'cones', { x: CX + 6, y: gy, z: CZ + 6, rotY: -0.15 });
    props.add(this.group, 'neon', { x: CX, y: gy + 4.2, z: CZ + 5, text: 'ICE', color: 0x35e0ff });
    props.add(this.group, 'crates', { x: CX - 6.5, y: gy, z: CZ + 2, rotY: 0.4 });
    props.add(this.group, 'crates', { x: CX + 6.5, y: gy, z: CZ + 2, rotY: -0.3 });
    props.add(this.group, 'barrels', { x: CX - 5, y: gy, z: CZ - 2, color: 0x35e0ff });
    props.add(this.group, 'barrels', { x: CX + 5, y: gy, z: CZ - 2, color: 0xd8322a });
    props.add(this.group, 'lamp', { x: CX - 4, y: gy, z: CZ - 4 });
    props.add(this.group, 'lamp', { x: CX + 4, y: gy, z: CZ - 4 });
    props.add(this.group, 'floodlight', { x: CX + 7, y: gy, z: CZ + 9, rotY: -0.7 });
    // Checkpoint gates: one ring each, amber = next, cyan = waiting, green = driven through.
    const offs: Array<[number, number]> = [[0, -30], [-9, -58], [9, -86], [0, -114]];
    for (const [dx, dz] of offs) {
      const x = CX + dx, z = CZ + dz;
      const ring = inst.add('ring', { x, y: this.ground(x, z) + 0.15, z, scale: 5, color: 0x35e0ff, owner: this.group });
      this.gates.push({ x, z, y: this.ground(x, z), done: false, heatCharged: false, ring });
    }
    this.crates = inst.batch('box', CRATES, { owner: this.group, base: new THREE.Matrix4().makeScale(1.15, 1.15, 1.15), color: 0xbfe6f5 });
    this.layoutCratesAtDepot();
  }

  private buildFallbackTruck(): THREE.Group {
    const g = new THREE.Group();
    const parts: THREE.BufferGeometry[] = [];
    const cab = new THREE.BoxGeometry(2.2, 1.5, 1.8).toNonIndexed(); cab.translate(0, 1.1, 2.6); parts.push(cab);
    const box = new THREE.BoxGeometry(2.3, 2.2, 4.2).toNonIndexed(); box.translate(0, 1.5, -1.2); parts.push(box);
    const geo = mergeGeometries(parts, false);
    parts.forEach((x) => x.dispose());
    if (geo) {
      this.geos.push(geo);
      const m = new THREE.Mesh(geo, mats.std({ color: 0xeaf6fb, roughness: 0.35, metalness: 0.3 }));
      m.castShadow = false; g.add(m);
    }
    const glass = new THREE.Mesh(new THREE.BoxGeometry(2.0, 0.8, 0.15), mats.basic({ color: 0x9fd8ff }));
    glass.position.set(0, 1.5, 3.52); g.add(glass);
    const stripe = new THREE.Mesh(new THREE.BoxGeometry(2.34, 0.3, 4.25), mats.basic({ color: 0x35e0ff }));
    stripe.position.set(0, 2.35, -1.2); g.add(stripe);
    for (const [wx, wz] of [[-1.1, 2.6], [1.1, 2.6], [-1.1, -2.4], [1.1, -2.4]] as Array<[number, number]>) {
      const w = new THREE.Mesh(new THREE.CylinderGeometry(0.45, 0.45, 0.3, 12).rotateZ(Math.PI / 2), mats.std({ color: 0x14181c, roughness: 0.9 }));
      w.position.set(wx, 0.45, wz); g.add(w);
    }
    g.position.set(CX + 6, this.groundY, CZ + 10);
    g.rotation.y = Math.PI;
    return g;
  }

  private layoutCratesAtDepot() {
    if (!this.crates) return;
    for (let i = 0; i < CRATES; i++) {
      const x = CX - 3.5 + (i % 3) * 1.4, z = CZ + 10.5 + Math.floor(i / 3) * 1.4;
      this.crates.handles[i].set(x, this.ground(x, z) + 0.65, z, 1);
      this.crates.handles[i].setColor(0xbfe6f5);
      this.crates.handles[i].setVisible(true);
    }
  }

  busy(): boolean { return this.running; }

  private open(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= 10 && h < 18;
  }

  private speedMs(): number {
    const veh = this.game.player.vehicle ?? this.truck;
    if (veh && !veh.destroyed) return Math.abs(veh.speed);
    if (!_prevInit) { _prev.x = this.game.player.position.x; _prev.z = this.game.player.position.z; _prev.t = this.game.time; _prevInit = true; return 0; }
    // On-foot fallback: speed from position delta over ~0.5 s, not per frame.
    const dt = this.game.time - _prev.t;
    if (dt < 0.4) return this._footSpeed ?? 0;
    const dx = this.game.player.position.x - _prev.x, dz = this.game.player.position.z - _prev.z;
    _prev.x = this.game.player.position.x; _prev.z = this.game.player.position.z; _prev.t = this.game.time;
    return (this._footSpeed = Math.hypot(dx, dz) / dt);
  }

  private start() {
    if (this.running || !this.open()) return;
    this.running = true; this.left = DURATION; this.loads = 0;
    this.spawnTruck();
    this.startLoad();
    this.game.bus.emit('mission', { kind: 'start', id: 'ice-truck-smuggle', text: 'Run 4 ice loads through the gates without stopping' });
    this.game.hud.toast('ICE SMUGGLE', 'Drive through all 4 gates - stopping melts the load');
    (this.game as any).music?.setMood?.('drive');
  }

  private spawnTruck() {
    if (this.truck && !this.truck.destroyed && this.game.vehicles?.includes(this.truck)) return;
    const spawn = (this.game as any).spawnVehicle;
    if (typeof spawn !== 'function') return;
    try {
      const kind = 'truck' in VEHICLE_SPECS ? 'truck' : 'delivery' in VEHICLE_SPECS ? 'delivery' : 'van';
      const y = this.ground(CX + 6, CZ + 10);
      this.truck = spawn.call(this.game, kind, new THREE.Vector3(CX + 6, y + 0.9, CZ + 10), Math.PI, 0xd8f2ff);
    } catch { this.truck = null; }
  }

  private startLoad() {
    this.phase = 'gates'; this.gateIdx = 0;
    this.cratesLeft = CRATES; this.stoppedThisLoad = false; this.meltsThisLoad = 0; this.meltAcc = 0;
    for (const g of this.gates) { g.done = false; g.heatCharged = false; }
    this.paintGates();
    this.game.hud.toast('LOAD ON', `Gates ${this.loads + 1} of ${GOAL} - keep moving, do not stop`);
  }

  private paintGates() {
    for (let i = 0; i < this.gates.length; i++) {
      const g = this.gates[i];
      g.ring.setColor(g.done ? 0x3cdc5a : i === this.gateIdx && this.phase === 'gates' ? 0xffd23f : 0x35e0ff);
      g.ring.setVisible(true);
    }
  }

  private meltCrate(reason: string) {
    if (this.cratesLeft <= 0) return;
    this.cratesLeft--; this.meltsThisLoad++; this.stoppedThisLoad = true;
    this.left = Math.max(0, this.left - 10);
    if (this.crates) this.crates.handles[CRATES - 1 - this.meltsThisLoad]?.setColor(0xd88a3a);
    this.game.hud.toast('MELTED!', `${reason} - crate lost, 10 seconds gone`);
    (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/thud_001.ogg', { volume: 0.45, position: new THREE.Vector3(CX, this.groundY + 1, CZ) });
    if (this.cratesLeft <= 0) {
      this.game.hud.toast('LOAD SPOILED', 'All crates melted - head back to the depot');
      this.phase = 'return'; this.paintGates();
    }
  }

  private passGate() {
    const g = this.gates[this.gateIdx];
    if (!g) return;
    g.done = true; this.gateIdx++;
    this.game.hud.toast('GATE CLEAR', `${this.gateIdx} of 4 gates - keep rolling`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.45, position: new THREE.Vector3(g.x, g.y + 1, g.z) });
    if (this.gateIdx >= this.gates.length) this.completeLoad();
    else this.paintGates();
  }

  private completeLoad() {
    this.loads++;
    const clean = !this.stoppedThisLoad && this.meltsThisLoad === 0;
    const pay = Math.round(PAY.heist / GOAL) * (clean ? 2 : 1);
    this.game.bus.emit('cash', { amount: pay, reason: 'ice truck smuggle' });
    this.game.hud.toast(clean ? 'CLEAN LOAD - DOUBLE PAY' : 'LOAD DELIVERED', `+${pay} dollars - load ${this.loads} of ${GOAL}`);
    if (this.loads >= GOAL) { this.stop(true); return; }
    this.phase = 'return'; this.paintGates();
    this.game.hud.toast('NEXT LOAD', 'Drive back to the depot - do not stop');
  }

  private stop(done: boolean) {
    if (!this.running) return;
    this.running = false;
    this.game.bus.emit('mission', { kind: done ? 'pass' : 'fail', id: 'ice-truck-smuggle' });
    if (!done) this.game.hud.toast('SMUGGLE OVER', 'The ice load is abandoned');
    this.despawnTruck();
    this.layoutCratesAtDepot();
    this.paintGates();
    this.setHud('');
  }

  private despawnTruck() {
    const t = this.truck; this.truck = null;
    if (t && !t.destroyed && this.game.player.vehicle !== t) {
      try { this.game.removeVehicle?.(t); } catch { /* already gone */ }
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private stepCrates() {
    if (!this.crates) return;
    const pos = this.truck && !this.truck.destroyed ? this.truck.position : this.game.player.position;
    const baseY = this.ground(pos.x, pos.z);
    for (let i = 0; i < CRATES; i++) {
      const melted = i >= this.cratesLeft && this.running;
      this.crates.handles[i].setVisible(!melted);
      if (melted) continue;
      _m.makeTranslation(pos.x + (i % 3 - 1) * 1.4, baseY + 2.2, pos.z + (Math.floor(i / 3) - 0.5) * 1.4);
      this.crates.setMatrixAt(i, _m);
    }
  }

  private meltCheck(speed: number) {
    if (speed >= STOP_SPEED) { this.meltAcc = 0; return; }
    // Stopped: 1 Hz melt, and a stopped checkpoint also adds heat.
    const g = this.phase === 'gates' ? this.gates[this.gateIdx] : undefined;
    if (g && !g.heatCharged && (this.game.player.position.x - g.x) ** 2 + (this.game.player.position.z - g.z) ** 2 < GATE_R * GATE_R) {
      g.heatCharged = true;
      try { this.game.wanted?.addHeat(10); } catch { /* wanted not ready */ }
      this.game.hud.toast('STOPPED AT GATE', 'Heat +10 - drive through next time');
    }
    this.meltCrate('Stopped');
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) return;
    const d = Math.min(dt, 0.05);
    const speed = this.speedMs();

    if (this.running) {
      this.left -= d;
      // 1 Hz melt check, only while a smuggle is live.
      this.meltAcc += d;
      if (this.meltAcc >= 1) { this.meltAcc = 0; if (speed < STOP_SPEED) this.meltCheck(speed); }
      if (this.phase === 'gates' && speed >= PASS_SPEED) {
        const g = this.gates[this.gateIdx];
        if (g && !g.done && (this.game.player.position.x - g.x) ** 2 + (this.game.player.position.z - g.z) ** 2 < GATE_R * GATE_R) this.passGate();
      }
      if (this.phase === 'return') {
        const p = this.game.player.position;
        if ((p.x - CX) ** 2 + (p.z - CZ) ** 2 < 144 && this.loads < GOAL) {
          this.spawnTruck();
          this.startLoad();
        }
      }
      if (this.left <= 0) { this.game.hud.toast('TIME UP', 'The load melts in the sun'); this.stop(false); return; }
      this.stepCrates();
      this.setHud(this.phase === 'return'
        ? `BACK TO DEPOT - load ${this.loads + 1} of ${GOAL} - ${Math.ceil(this.left)}s`
        : `GATE ${Math.min(this.gateIdx + 1, 4)}/4 - crates ${this.cratesLeft} - ${Math.ceil(this.left)}s`);
      this.blip.x = this.phase === 'return' ? CX : this.gates[Math.min(this.gateIdx, this.gates.length - 1)].x;
      this.blip.z = this.phase === 'return' ? CZ : this.gates[Math.min(this.gateIdx, this.gates.length - 1)].z;
      this.game.frameBlips.push(this.blip);
    } else {
      this.setHud('');
      if (this.open()) {
        const p = this.game.player.position;
        if (!this.game.dead && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 144) {
          (this.game as any).interact?.offer({
            id: 'ice-truck-start', x: CX, y: this.groundY + 1, z: CZ, r: 12, priority: 3, vehicleOk: true,
            label: `Run the ice smuggle - ${PAY.heist} dollars`,
            act: () => this.start(),
          });
        }
        this.game.frameBlips.push(this.blip);
      }
    }
  }

  debug() {
    return {
      active: this.running, visible: this.group.visible, open: this.open(),
      phase: this.running ? this.phase : 'idle', gate: this.gateIdx, loads: this.loads,
      crates: this.cratesLeft, left: Math.max(0, Math.ceil(this.left)),
      hasTruck: !!this.truck && !this.truck.destroyed,
    };
  }

  dispose() {
    this.disposed = true; this.running = false;
    this.despawnTruck();
    if (this.crates) { this.crates.dispose(); this.crates = null; }
    for (const g of this.gates) g.ring.remove();
    this.gates.length = 0;
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh && m.geometry && !this.geos.includes(m.geometry)) m.geometry.dispose();
    });
    for (const g of this.geos) g.dispose();
    for (const m of this.myMats) m.dispose();
    this.hud?.remove();
    delete (this.game as any).iceTruckSmuggle;
  }
}

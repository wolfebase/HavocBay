import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';

const CX = 570, CZ = -1324;          // start gantry, gentle north slope (ground ~97 m)
const NEAR = 300;
const GATES = 6;
const GATE_SPACING = 26;             // metres down-slope (north = -z)
const RUN_S = 360;                   // 6 minutes
const RADIUS = 5;                     // metres from gate centre to thread it
const DRIFT_MAX = 14;                // max sideways wander from the planted spot

interface Gate {
  bx: number; bz: number; y: number; // planted spot
  x: number;                         // current centre (drifts)
  phase: number;
  done: boolean;
  headwind: boolean;
}

const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _p = new THREE.Vector3();
const _s = new THREE.Vector3();
const _up = new THREE.Vector3(0, 1, 0);
const _col = new THREE.Color();
const _tmp = new THREE.Vector3();

/** Powder Torpedo: gates drift sideways with the wind. Aim for where a gate will be,
 *  not where it sits. Thread 6 in 6 minutes pays PAY.big; a miss or a wind shift costs 10 s. */
export class PowderTorpedo implements System {
  static anchor = { x: CX, z: CZ, r: 150 };
  private group = new THREE.Group();
  private hoops: ReturnType<typeof inst.batch> | null = null;
  private poles: ReturnType<typeof inst.batch> | null = null;
  private ghost: InstHandle[] = [];
  private startRing: InstHandle | null = null;
  private sled: Vehicle | null = null;
  private sledSpawned = false;
  private disposed = false;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#7de8ff', size: 9 };
  private gates: Gate[] = [];
  private running = false;
  private left = RUN_S;
  private target = 0;
  private headwinds = 0;
  private gateAcc = 0;
  private windShiftT = 18;
  private windDir = 1;               // +1 wind blows +x, -1 blows -x
  private windX = 2;
  private windZ = 1;
  private checkAcc = 0;
  private prevHour = -1;
  private startOffered = false;

  constructor(private game: Game) {
    (game as any).powderTorpedo = this;
    this.group.name = 'powder-torpedo';
    this.game.gfx.scene.add(this.group);
    this.buildGates();
    this.buildDressing();
    this.buildHoops();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#bdf3ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.refreshSled();
  }

  private yAt(x: number, z: number): number {
    return this.game.city?.heightAt(x, z) ?? 97;
  }

  private buildGates() {
    for (let i = 0; i < GATES; i++) {
      const bz = CZ - 18 - i * GATE_SPACING;
      const bx = CX + (i % 2 === 0 ? -7 : 7);
      this.gates.push({ bx, bz, y: this.yAt(bx, bz), x: bx, phase: i * 1.37, done: false, headwind: false });
    }
  }

  private buildDressing() {
    const y = this.yAt(CX, CZ);
    props.add(this.group, 'gantry', { x: CX, z: CZ, rotY: 0, text: 'POWDER', color: 0x35c8ff });
    props.add(this.group, 'neon', { x: CX + 6, y: y + 4.2, z: CZ - 2, text: 'POWDER', color: 0x35c8ff });
    props.add(this.group, 'cones', { x: CX - 12, z: CZ + 4, color: 0xff8830 });
    props.add(this.group, 'cones', { x: CX + 12, z: CZ + 4, color: 0xff8830 });
    props.add(this.group, 'crates', { x: CX - 13, z: CZ - 4, color: 0x35c8ff });
    props.add(this.group, 'barrels', { x: CX + 13, z: CZ - 4, color: 0x35c8ff });
    props.add(this.group, 'lamp', { x: CX - 10, z: CZ + 6 });
    props.add(this.group, 'floodlight', { x: CX + 10, z: CZ + 6, rotY: Math.PI });
    // Snowbanks: merged, one mesh, low-poly drifts flanking the first gates.
    const parts: THREE.BufferGeometry[] = [];
    for (let i = 0; i < 8; i++) {
      const g = new THREE.ConeGeometry(2.2 + (i % 3) * 0.7, 1.2 + (i % 2) * 0.5, 7);
      const gx = CX - 16 + (i % 4) * 11, gz = CZ - 14 - Math.floor(i / 4) * 30;
      g.translate(gx, this.yAt(gx, gz) + 0.4, gz);
      parts.push(g.toNonIndexed());
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      const mesh = new THREE.Mesh(geo, mats.std({ color: 0xeaf6ff, roughness: 0.55 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    this.startRing = inst.add('ring', { x: CX, y: y + 0.15, z: CZ + 4, scale: 5, color: 0x7de8ff, owner: this.group });
  }

  private buildHoops() {
    this.hoops = inst.batch('hoop', GATES, { owner: this.group, color: 0x7de8ff });
    this.poles = inst.batch('pole', GATES * 2, { owner: this.group, color: 0x35c8ff });
    for (let i = 0; i < GATES; i++) {
      this.ghost.push(inst.add('ring', { x: this.gates[i].bx, y: this.gates[i].y + 0.15, z: this.gates[i].bz, scale: 3.4, color: 0xffffff, owner: this.group, visible: false }));
    }
    this.layoutGates();
  }

  private layoutGates() {
    if (!this.hoops || !this.poles) return;
    for (let i = 0; i < GATES; i++) {
      const g = this.gates[i];
      _m.compose(_p.set(g.x, g.y + 3.2, g.bz), _q.identity(), _s.set(4.4, 4.4, 4.4));
      this.hoops.setMatrixAt(i, _m);
      const active = this.running && i === this.target;
      const colour = g.done ? 0x3cdc5a : active ? 0xffe14d : 0x7de8ff;
      this.hoops.setColorAt(i, _col.setHex(colour));
      for (let side = 0; side < 2; side++) {
        _m.compose(_p.set(g.x + (side === 0 ? -4.4 : 4.4), g.y, g.bz), _q.identity(), _s.set(0.14, 6.4, 0.14));
        this.poles.setMatrixAt(i * 2 + side, _m);
      }
      const gh = this.ghost[i];
      if (gh) { gh.set(g.x + this.windX * 2, g.y + 0.15, g.bz, 3.4); gh.setVisible(this.running && !g.done); }
    }
    if (this.hoops.instanceMatrix) this.hoops.instanceMatrix.needsUpdate = true;
    if (this.poles.instanceMatrix) this.poles.instanceMatrix.needsUpdate = true;
  }

  private refreshSled() {
    const h = this.game.gfx.timeOfDay;
    const open = h >= 9 && h < 16;
    if (open && !this.sledSpawned) {
      const kind = 'sports' in VEHICLE_SPECS ? 'sports' : 'sedan';
      try {
        this.sled = this.game.spawnVehicle(kind, _tmp.set(CX, this.yAt(CX, CZ) + 1.1, CZ + 4), Math.PI, 0x35c8ff);
        this.sledSpawned = true;
        if (this.sled) this.sled.input.handbrake = true;
      } catch { this.sled = null; this.sledSpawned = false; }
    } else if (!open && this.sledSpawned && this.sled && this.game.player.vehicle !== this.sled) {
      this.game.removeVehicle(this.sled);
      this.sled = null; this.sledSpawned = false;
    }
  }

  busy(): boolean { return this.running; }

  start() {
    if (this.running || this.disposed) return;
    const h = this.game.gfx.timeOfDay;
    if (!(h >= 9 && h < 16)) { this.game.hud.toast('POWDER CLOSED', 'Open 09:00-16:00'); return; }
    for (const g of this.gates) { g.done = false; g.x = g.bx; }
    this.running = true; this.left = RUN_S; this.target = 0; this.headwinds = 0;
    this.windShiftT = 18; this.windDir = Math.random() < 0.5 ? -1 : 1; this.windX = this.windDir * 2.2;
    this.game.bus.emit('mission', { kind: 'start', id: 'powder-torpedo', text: 'Thread 6 wind gates' });
    this.game.hud.toast('POWDER TORPEDO', 'Aim for where the gate will be');
    this.layoutGates();
  }

  stop() { this.endRun(false, 'Run over'); }

  private endRun(ok: boolean, why: string) {
    if (!this.running) return;
    this.running = false;
    this.setHud('');
    if (ok) {
      const bonus = this.headwinds * 250;
      this.game.bus.emit('cash', { amount: PAY.big + bonus, reason: 'powder torpedo' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'powder-torpedo' });
      this.game.hud.toast('POWDER TORPEDO', `${PAY.big + bonus} dollars${this.headwinds ? ` - ${this.headwinds} headwind gate${this.headwinds > 1 ? 's' : ''} paid double` : ''}`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'powder-torpedo' });
      this.game.hud.toast('POWDER TORPEDO', why);
    }
    this.layoutGates();
  }

  private miss(gate: Gate, oldSpot: boolean) {
    gate.done = true;
    this.left -= 10;
    this.game.hud.toast(oldSpot ? 'GATE MOVED' : 'MISSED GATE', 'The gate drifts - aim ahead of it. -10 seconds');
    if (this.left <= 0) { this.endRun(false, 'Out of time'); return; }
    this.target++;
    if (this.target >= GATES) this.endRun(false, 'Ran out of gates');
    else this.layoutGates();
  }

  private checkGates() {
    if (!this.running || this.target >= GATES) return;
    const p = this.game.player.position;
    const g = this.gates[this.target];
    const dx = p.x - g.x, dz = p.z - g.bz;
    if (dx * dx + dz * dz < RADIUS * RADIUS) {
      g.done = true;
      const headwind = this.windZ > 1.2; // wind pushes back up the slope
      g.headwind = headwind;
      if (headwind) this.headwinds++;
      this.game.hud.toast(headwind ? 'HEADWIND GATE' : 'GATE THREADED', headwind ? 'Paid double' : `${this.target + 1} of ${GATES}`);
      this.target++;
      if (this.target >= GATES) { this.endRun(true, ''); return; }
      this.layoutGates();
      return;
    }
    // Through where it used to be: the gate has blown away.
    const ox = p.x - g.bx;
    if (ox * ox + dz * dz < 9 && Math.abs(p.x - g.x) > RADIUS) { this.miss(g, true); return; }
    // Passed the plane entirely without threading.
    if (p.z < g.bz - 7) this.miss(g, false);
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
    if (!near) return;
    this.d = Math.min(dt, 0.05);
    const h = this.game.gfx.timeOfDay;
    if (this.prevHour !== Math.floor(h)) { this.prevHour = Math.floor(h); this.refreshSled(); }
    // Wind: real weather wind when available, plus our own gust cycle.
    const w = (this.game as any).weather?.wind as THREE.Vector3 | undefined;
    if (w) { this.windX = THREE.MathUtils.clamp(w.x * 0.9 + this.windDir * 1.2, -6, 6); this.windZ = w.z; }
    else { this.windX = this.windDir * 2.2; this.windZ = 1; }
    // Gates always drift slowly so the slope looks alive; faster in a run.
    const drift = this.running ? 1 : 0.35;
    for (const g of this.gates) {
      g.phase += this.d * (this.running ? 0.5 : 0.2);
      const want = g.bx + Math.sin(g.phase) * 4 + this.windX * drift * 1.6;
      g.x += (want - g.x) * Math.min(1, this.d * 0.6);
      g.x = Math.max(g.bx - DRIFT_MAX, Math.min(g.bx + DRIFT_MAX, g.x));
    }
    this.layoutGates();
    // Wind shifts cost time.
    if (this.running) {
      this.left -= this.d;
      this.windShiftT -= this.d;
      if (this.windShiftT <= 0) {
        this.windShiftT = 18 + Math.random() * 10;
        this.windDir *= -1;
        this.left -= 10;
        this.game.hud.toast('WIND SHIFT', 'The gates blew the other way. -10 seconds');
        if (this.left <= 0) { this.endRun(false, 'Out of time'); }
      }
      this.setHud(`POWDER ${this.target}/${GATES} - ${Math.ceil(Math.max(0, this.left))}s - wind ${this.windX >= 0 ? 'E' : 'W'}`);
      this.checkAcc += dt;
      if (this.checkAcc >= 0.1) { this.checkAcc = 0; this.checkGates(); }
      if (this.running && this.left <= 0) this.endRun(false, 'Out of time');
    } else {
      this.setHud('');
    }
    // Start offer (open hours only, on foot or in the sled).
    if (!this.running && h >= 9 && h < 16 && !this.game.dead) {
      const p = this.game.player.position;
      if ((p.x - CX) ** 2 + (p.z - CZ) ** 2 < 100) {
        (this.game as any).interact?.offer({
          id: 'powder-torpedo', x: CX, y: this.yAt(CX, CZ) + 1, z: CZ + 4, r: 10, priority: 3,
          label: `Powder Torpedo - ${PAY.big} dollars, 6 wind gates`,
          act: () => this.start(), vehicleOk: true,
        });
        this.startOffered = true;
      }
    }
    if (near) this.game.frameBlips.push(this.blip);
  }

  private d = 0.016;

  debug() {
    return { active: this.running, visible: this.group.visible, gates: this.target, left: Math.ceil(this.left), windX: Math.round(this.windX * 10) / 10 };
  }

  dispose() {
    this.disposed = true;
    this.endRun(false, 'Run over');
    if (this.sledSpawned && this.sled && this.game.player.vehicle !== this.sled) {
      try { this.game.removeVehicle(this.sled); } catch { /* already gone */ }
    }
    this.sled = null; this.sledSpawned = false;
    this.hoops?.dispose(); this.poles?.dispose();
    for (const gh of this.ghost) gh.remove();
    this.ghost.length = 0;
    this.startRing?.remove(); this.startRing = null;
    this.hud?.remove(); this.hud = null;
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    delete (this.game as any).powderTorpedo;
  }
}

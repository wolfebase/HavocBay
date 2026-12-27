import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';

const CX = -416, CZ = -761;
const NEAR = 300;
const RUN_S = 300;
const WALL_COUNT = 4;
const WALL_W = 7, WALL_H = 2.3, WALL_D = 0.9;
const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _e = new THREE.Euler();
const _v = new THREE.Vector3();
const _s = new THREE.Vector3();
const _c = new THREE.Color();

interface Wall {
  x: number; z: number; y: number;
  yaw: number; lean: number; leanV: number;
  vx: number; vz: number;
  shoves: number; down: number; state: 'up' | 'toppling' | 'down';
  seed: number;
}

export class MudWallShove implements System {
  static anchor = { x: CX, z: CZ, r: 150 };
  private group = new THREE.Group();
  private walls: Wall[] = [];
  private wallBatch!: InstBatch;
  private shadowBatch!: InstBatch;
  private truck: Vehicle | null = null;
  private truckSpawned = false;
  private running = false;
  private runT = 0;
  private toppled = 0;
  private checkAcc = 0;
  private penaltyT = 0;
  private buried = false;
  private disposed = false;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#c96a2e', size: 9 };
  private ring: ReturnType<typeof inst.add> | null = null;
  private gy = 12;
  private lastShoveMsg = '';

  constructor(private game: Game) {
    (game as any).mudWallShove = this;
    this.group.name = 'mud-wall-shove';
    game.gfx.scene.add(this.group);
    this.gy = this.ground(CX, CZ);
    this.buildDressing();
    this.buildWalls();
    this.resetWalls();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.hud.style.display = 'none';
    try { game.hud.region('bc').appendChild(this.hud); } catch { /* hud not ready */ }
  }

  private ground(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* flat */ }
    return 12;
  }

  private buildDressing() {
    const sx = CX + 12, sz = CZ;
    props.add(this.group, 'gantry', { x: sx, z: sz, rotY: Math.PI / 2, text: 'MUD SHOVE', color: 0xc96a2e });
    props.add(this.group, 'neon', { x: CX + 4, y: this.gy + 4.4, z: CZ - 7, text: 'SHOVE', color: 0xff9a3c });
    props.add(this.group, 'crates', { x: CX - 8, z: CZ - 10, rotY: 0.3 });
    props.add(this.group, 'crates', { x: CX - 10, z: CZ + 9, rotY: -0.4 });
    props.add(this.group, 'barrier', { x: CX + 16, z: CZ - 9, rotY: Math.PI / 2 });
    props.add(this.group, 'barrier', { x: CX + 16, z: CZ + 9, rotY: Math.PI / 2 });
    props.add(this.group, 'cones', { x: CX + 15, z: CZ - 5 });
    props.add(this.group, 'cones', { x: CX + 15, z: CZ + 5 });
    props.add(this.group, 'lamp', { x: CX - 6, z: CZ - 12 });
    props.add(this.group, 'lamp', { x: CX - 6, z: CZ + 12 });
    // Mud pit behind the walls + a scraped dirt apron, merged once.
    const parts: THREE.BufferGeometry[] = [];
    const pit = new THREE.BoxGeometry(14, 0.25, 30).toNonIndexed();
    pit.translate(CX - 4, this.gy + 0.1, CZ);
    parts.push(pit);
    const apron = new THREE.BoxGeometry(16, 0.16, 30).toNonIndexed();
    apron.translate(CX + 9, this.gy + 0.06, CZ);
    parts.push(apron);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      const mesh = new THREE.Mesh(geo, mats.std({ color: 0x6b4a2a, roughness: 1 }));
      mesh.receiveShadow = true; mesh.castShadow = false;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    this.ring = inst.add('ring', { x: CX + 12, y: this.gy + 0.15, z: CZ, scale: 3, color: 0xff9a3c, owner: this.group });
  }

  private buildWalls() {
    this.wallBatch = inst.batch('box', WALL_COUNT, { owner: this.group, color: 0x7a542e });
    this.shadowBatch = inst.batch('shadow', WALL_COUNT, { owner: this.group });
    for (let i = 0; i < WALL_COUNT; i++) {
      const z = CZ - 21 + i * 14;
      this.walls.push({ x: CX, z, y: this.ground(CX, z), yaw: 0, lean: 0, leanV: 0, vx: 0, vz: 0, shoves: 0, down: 0, state: 'up', seed: i * 1.7 });
    }
  }

  private resetWalls() {
    for (let i = 0; i < this.walls.length; i++) {
      const w = this.walls[i];
      w.x = CX; w.z = CZ - 21 + i * 14; w.y = this.ground(CX, w.z);
      w.yaw = 0; w.lean = 0; w.leanV = 0; w.vx = 0; w.vz = 0; w.shoves = 0; w.down = 0; w.state = 'up';
    }
    this.toppled = 0;
  }

  private spawnTruck() {
    if (this.truck && !this.truck.destroyed) return;
    const kind = 'truck' in VEHICLE_SPECS ? 'truck' : 'van';
    try {
      this.truck = this.game.spawnVehicle(kind, new THREE.Vector3(CX + 12, this.gy + 1.1, CZ), -Math.PI / 2, 0xc96a2e);
      this.truckSpawned = true;
    } catch { this.truck = null; }
  }

  private despawnTruck() {
    if (this.truck && !this.truck.destroyed && this.game.player.vehicle !== this.truck) {
      try { this.game.removeVehicle(this.truck); } catch { /* gone */ }
    }
    this.truck = null; this.truckSpawned = false;
  }

  private start() {
    if (this.running) return;
    const h = this.game.gfx.timeOfDay;
    if (h < 9 || h >= 18) {
      this.game.hud.toast('MUD SHOVE CLOSED', 'Open 09:00 to 18:00');
      return;
    }
    this.spawnTruck();
    this.resetWalls();
    this.running = true; this.runT = RUN_S; this.penaltyT = 0; this.buried = false;
    this.game.bus.emit('mission', { kind: 'start', id: 'mud-wall-shove', text: 'Topple 4 mud walls' });
    this.game.hud.toast('MUD SHOVE', 'Shove at an angle - straight hits bury the truck');
  }

  private finish(ok: boolean) {
    this.running = false; this.penaltyT = 0; this.buried = false;
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'mud wall shove' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'mud-wall-shove' });
      this.game.hud.toast('ALL WALLS DOWN', `+${PAY.gig} dollars`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'mud-wall-shove' });
      this.game.hud.toast('OUT OF TIME', `${this.toppled} of 4 walls down`);
    }
    this.setHud('');
  }

  stop() {
    if (!this.running) return;
    this.running = false; this.penaltyT = 0; this.buried = false;
    this.game.bus.emit('mission', { kind: 'abandon', id: 'mud-wall-shove' });
    this.setHud('');
  }

  busy() { return this.running; }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private shoveSound() {
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.4, position: _v.set(CX, this.gy + 1, CZ) }); } catch { /* no audio */ }
  }

  private checkWalls() {
    const v = this.game.player.vehicle;
    if (!this.running || !v || v !== this.truck || v.destroyed) return;
    const p = v.position;
    const fwdX = Math.sin(v.yaw), fwdZ = Math.cos(v.yaw);
    for (const w of this.walls) {
      if (w.state !== 'up') continue;
      const dx = w.x - p.x, dz = w.z - p.z;
      const dist2 = dx * dx + dz * dz;
      if (dist2 > 30) continue; // 5.5 m reach
      // Wall faces east (+x); approach must come from the east side.
      if (dx > 1) continue;
      const speed = Math.abs(v.speed);
      if (speed < 2.5 || this.penaltyT > 0) continue;
      // Head-on measure: 1 when driving straight west into the wall, 0 when driving along it.
      const headOn = -fwdX;
      const lateral = fwdZ; // sideways component along wall
      if (headOn > 0.96) {
        // Straight-line shove: the wall wins, truck gets buried.
        this.penaltyT = 10; this.buried = true; w.shoves++;
        this.game.hud.toast('BURIED IN MUD', 'Straight shove costs 10 s - angle it next time');
        try { v.body.applyImpulse({ x: -Math.max(6, speed * 1.2), y: 0, z: 0 }, true); } catch { /* physics */ }
        this.lastShoveMsg = 'straight';
        return;
      }
      // Angled shove: wall slides sideways and leans; shove again from new angle.
      const push = Math.min(1, speed / 14);
      const slide = (0.6 + push * 1.4) * Math.sign(lateral || 1) * (0.5 + Math.abs(lateral));
      w.vz += slide * 3.2;
      w.vx -= 0.8 * push;
      w.yaw += slide * 0.06;
      w.leanV += push * (0.35 + Math.abs(lateral) * 0.5);
      w.shoves++;
      this.shoveSound();
      this.game.hud.toast('WALL SLIDING', w.shoves > 1 ? 'Shove again from the new angle' : 'Let it slide, then shove again');
      return; // one wall per check tick
    }
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dcx = cam.x - CX, dcz = cam.z - CZ;
    this.group.visible = dcx * dcx + dcz * dcz < NEAR * NEAR;
    if (!this.group.visible) return;
    const d = Math.min(dt, 0.05);
    // Blip while open and not running, or while running.
    const h = this.game.gfx.timeOfDay;
    if (this.running || (h >= 9 && h < 18)) this.game.frameBlips.push(this.blip);

    // Wall motion: slide with friction, lean builds while sliding, topple past threshold.
    for (let i = 0; i < this.walls.length; i++) {
      const w = this.walls[i];
      if (w.state === 'up') {
        if (w.vx !== 0 || w.vz !== 0 || w.leanV !== 0) {
          w.x += w.vx * d; w.z += w.vz * d;
          w.yaw += (w.vz * 0.02 + Math.sin(this.game.time * 2 + w.seed) * 0.01) * d;
          w.lean += w.leanV * d;
          w.leanV *= Math.max(0, 1 - d * 1.4);
          w.vx *= Math.max(0, 1 - d * 1.8);
          w.vz *= Math.max(0, 1 - d * 1.5);
          if (Math.abs(w.vx) < 0.01) w.vx = 0;
          if (Math.abs(w.vz) < 0.01) w.vz = 0;
          if (w.lean >= 0.85) {
            w.state = 'toppling'; w.down = 0;
            this.game.hud.toast('WALL TOPPLED', `${this.toppled + 1} of 4 down`);
            this.shoveSound();
          }
        }
      } else if (w.state === 'toppling') {
        w.down = Math.min(1, w.down + d * 1.1);
        if (w.down >= 1) { w.state = 'down'; this.toppled++; if (this.toppled >= WALL_COUNT && this.running) this.finish(true); }
      }
      this.syncWall(i);
    }

    if (this.running) {
      this.runT -= d;
      if (this.penaltyT > 0) this.penaltyT -= d;
      if (this.penaltyT <= 0) this.buried = false;
      // 10 Hz wall check, only while in the truck.
      this.checkAcc += d;
      if (this.checkAcc >= 0.1) { this.checkAcc = 0; this.checkWalls(); }
      if (this.runT <= 0) { this.finish(false); return; }
      const mins = Math.ceil(this.runT / 60);
      const pen = this.penaltyT > 0 ? ` - BURIED ${Math.ceil(this.penaltyT)}s` : '';
      this.setHud(`${this.toppled}/4 walls - ${mins} min left${pen}`);
    } else {
      this.setHud('');
      // Offer at the start pad (12 m off the road centre line, on the slope).
      const p = this.game.player.position;
      const nearStart = (p.x - (CX + 12)) ** 2 + (p.z - CZ) ** 2 < 100;
      if (nearStart && !this.game.dead && h >= 9 && h < 18) {
        (this.game as any).interact?.offer({
          id: 'mud-wall-shove', x: CX + 12, y: this.gy + 1, z: CZ, r: 10, priority: 3, vehicleOk: true,
          label: `Shove the mud walls - ${PAY.gig} dollars`,
          act: () => this.start(),
        });
      }
      if (h < 9 || h >= 18) {
        (this.game as any).interact?.offer({
          id: 'mud-wall-shove-closed', x: CX + 12, y: this.gy + 1, z: CZ, r: 10, priority: 2, vehicleOk: true,
          label: 'Mud shove opens 09:00', act: () => this.start(),
        });
      }
    }
  }

  private syncWall(i: number) {
    const w = this.walls[i];
    const gy = this.ground(w.x, w.z);
    let tilt = 0, sy = WALL_H, yy = gy + WALL_H / 2;
    if (w.state === 'toppling' || w.state === 'down') {
      tilt = w.down * 1.45; // fall westward, away from the truck
      sy = WALL_H * (1 - w.down * 0.25);
      yy = gy + Math.max(0.35, WALL_H / 2 - w.down * 0.9);
    } else {
      tilt = w.lean * 0.5;
    }
    _e.set(tilt, w.yaw, 0, 'YXZ');
    _q.setFromEuler(_e);
    _s.set(WALL_W, sy, WALL_D);
    _m.compose(_v.set(w.x, yy, w.z), _q, _s);
    this.wallBatch.setMatrixAt(i, _m);
    _e.set(0, w.yaw, 0);
    _q.setFromEuler(_e);
    _s.set(WALL_W * 0.6, 1, WALL_D * 1.4);
    _m.compose(_v.set(w.x, gy + 0.06, w.z), _q, _s);
    this.shadowBatch.setMatrixAt(i, _m);
    this.wallBatch.setColorAt(i, _c.setHex(w.state === 'down' ? 0x5a3d20 : 0x7a542e));
    // instanceColor needsUpdate is handled by SharedInst; matrices upload on change via handle dirty.
    this.wallBatch.instanceMatrix.needsUpdate = true;
  }

  debug() {
    return {
      active: this.running,
      visible: this.group.visible,
      toppled: this.toppled,
      walls: this.walls.length,
      penalty: Math.max(0, Math.ceil(this.penaltyT)),
      truck: !!this.truck && !this.truck.destroyed,
      hour: this.game.gfx.timeOfDay,
    };
  }

  dispose() {
    this.disposed = true;
    this.stop();
    this.despawnTruck();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    try { this.wallBatch?.dispose(); } catch { /* already gone */ }
    try { this.shadowBatch?.dispose(); } catch { /* already gone */ }
    this.ring?.remove();
    this.hud?.remove();
    delete (this.game as any).mudWallShove;
  }
}

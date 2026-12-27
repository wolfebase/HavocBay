/**
 * S2157 - Salt Pan Smuggle: the pans dry, the load does not wait.
 * The fun is a load that dissolves: salt pans dry in patches and a wet
 * patch melts the load, so you route on the dry crust and re-route when
 * a patch floods. Each of 4 columns has 3 lanes; exactly one lane is dry
 * at a time and the dry lane rotates, so a flooded route stops working.
 * A wet crossing melts the load and costs 10 s (not just time).
 * Verified: game.spawnVehicle / game.removeVehicle / game.wanted.addHeat /
 * game.hud (core/Game.ts, ui/HUD.ts), city.heightAt, PAY.heist (Bank.ts).
 * Hours 09:00-17:00 on the far-east salt flat at (1350, 884), y from
 * city.heightAt. One interact.offer (vehicleOk) dressed with a gantry,
 * crates and a SALT neon. Move 4 loads intact in 5 minutes pays
 * PAY.heist. Perf: 1 truck, 1 patch batch (R3), 1 blip, patch check
 * 10 Hz only in the truck, camera > 300 m returns early.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';

const CX = 1350, CZ = 884;
const NEAR = 300, OPEN_H = 9, CLOSE_H = 17, TOTAL_S = 300;
const START_X = 1326, START_Z = 884;
const COLS = [1334, 1348, 1362, 1376];
const LANES = [872, 884, 896];
const PATCH_R = 6.5, CYCLE_S = 13;

const _q = new THREE.Quaternion();
const _up = new THREE.Vector3(0, 1, 0);
const _m = new THREE.Matrix4();
const _c = new THREE.Color();

function coloured(geo: THREE.BufferGeometry, color: number): THREE.BufferGeometry {
  const c = new THREE.Color(color);
  const n = geo.attributes.position.count;
  const a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  geo.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return geo;
}

interface Patch { x: number; z: number; y: number; col: number; lane: number; dry: boolean; resolved: boolean; ring: InstHandle; meltCd: number; }

export class SaltPanSmuggle implements System {
  static anchor = { x: CX, z: CZ, r: 150 };
  private group = new THREE.Group();
  private patches: Patch[] = [];
  private discs: InstBatch | null = null;
  private startRing: InstHandle | null = null;
  private loadMesh: THREE.Mesh | null = null;
  private truck: Vehicle | null = null;
  private fallbackTruck: THREE.Mesh | null = null;
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 9 };
  private myGeos: THREE.BufferGeometry[] = [];
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private left = TOTAL_S;
  private loads = 0; private melts = 0; private wins = 0;
  private cycleT = 0; private checkAcc = 0; private inside = -1;

  constructor(private game: Game) {
    (game as any).saltPanSmuggle = this;
    this.group.name = 'salt-pan-smuggle';
    this.group.userData.noBatch = true;
    this.game.gfx.scene.add(this.group);
    this.buildFlat();
    this.buildDressing();
    this.buildLoad();
    this.startRing = inst.add('ring', { x: START_X, y: this.heightAt(START_X, START_Z) + 0.08, z: START_Z, scale: 3.2, color: 0xffd23f, owner: this.group });
    this.discs = inst.batch('disc', COLS.length * LANES.length, { owner: this.group, base: new THREE.Matrix4().makeScale(PATCH_R + 0.5, 1, PATCH_R + 0.5) });
    for (let ci = 0; ci < COLS.length; ci++) {
      for (let li = 0; li < LANES.length; li++) {
        const y = this.heightAt(COLS[ci], LANES[li]);
        const ring = inst.add('ringThin', { x: COLS[ci], y: y + 0.1, z: LANES[li], scale: PATCH_R + 0.5, color: 0x3cdc5a, owner: this.group });
        this.patches.push({ x: COLS[ci], z: LANES[li], y, col: ci, lane: li, dry: li === ci % LANES.length, resolved: false, ring, meltCd: 0 });
      }
    }
    this.paintPatches();
    this.ensureTruck();
    if (this.game.hud?.region) {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#fff3c4;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      this.game.hud.region('bc').appendChild(this.hud);
    }
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.stop(); });
  }

  busy(): boolean { return this.active; }
  debug() {
    return { active: this.active, visible: this.group.visible, loads: this.loads, melts: this.melts, timeLeft: Math.max(0, Math.ceil(this.left)), truck: !!this.truck, open: this.open(), wins: this.wins, dryLanes: this.patches.filter((p) => p.dry && !p.resolved).map((p) => p.lane) };
  }

  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= OPEN_H && h < CLOSE_H; }
  private heightAt(x: number, z: number): number {
    try { const y = this.game.city?.heightAt?.(x, z); if (typeof y === 'number' && Number.isFinite(y)) return y; } catch { /* flat */ }
    return 0;
  }
  private truckKind(): string {
    for (const k of ['truck', 'delivery', 'van', 'suv']) if (k in VEHICLE_SPECS) return k;
    return Object.keys(VEHICLE_SPECS)[0] ?? 'sedan';
  }

  private buildFlat() {
    const parts: THREE.BufferGeometry[] = [];
    const put = (geo: THREE.BufferGeometry, color: number, x: number, y: number, z: number) => { parts.push(coloured(geo.toNonIndexed(), color).translate(x, y, z)); };
    for (let x = 1320; x < 1382; x += 12) {
      put(new THREE.BoxGeometry(12.4, 0.1, 34), x % 24 === 8 ? 0xf2ead8 : 0xe9ddc4, x + 6, this.heightAt(x + 6, CZ) + 0.05, CZ);
      put(new THREE.BoxGeometry(12.4, 0.04, 0.9), 0xffffff, x + 6, this.heightAt(x + 6, CZ) + 0.11, CZ - 11);
      put(new THREE.BoxGeometry(12.4, 0.04, 0.9), 0xffffff, x + 6, this.heightAt(x + 6, CZ) + 0.11, CZ + 11);
    }
    const merged = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!merged) return;
    this.myGeos.push(merged);
    const flat = new THREE.Mesh(merged, mats.std({ vertexColors: true, roughness: 0.85, metalness: 0.02 }));
    flat.name = 'salt-pan-flat'; flat.receiveShadow = true; flat.castShadow = false; flat.userData.hero = true;
    this.group.add(flat);
  }

  private buildDressing() {
    props.add(this.group, 'gantry', { x: START_X, z: START_Z, rotY: Math.PI / 2, text: 'SALT PAN', color: 0x35e0ff });
    props.add(this.group, 'neon', { x: START_X + 6, y: this.heightAt(START_X + 6, START_Z) + 4.2, z: START_Z + 8, text: 'SALT', color: 0x35e0ff });
    props.add(this.group, 'crates', { x: START_X - 4, z: START_Z - 9, rotY: 0.2 });
    props.add(this.group, 'crates', { x: START_X - 4, z: START_Z + 9, rotY: -0.25 });
    props.add(this.group, 'barrels', { x: START_X + 10, z: START_Z - 10, rotY: 0.3, color: 0x35e0ff });
    props.add(this.group, 'lamp', { x: START_X + 10, z: START_Z + 10 });
    props.add(this.group, 'floodlight', { x: START_X + 16, z: START_Z - 9, rotY: Math.PI });
    props.add(this.group, 'pallets', { x: 1380, z: CZ + 10, rotY: 0.15 });
  }

  private buildLoad() {
    const parts: THREE.BufferGeometry[] = [];
    const put = (geo: THREE.BufferGeometry, color: number, x: number, y: number, z: number) => { parts.push(coloured(geo.toNonIndexed(), color).translate(x, y, z)); };
    put(new THREE.BoxGeometry(2.4, 1.0, 1.8), 0xf4efe2, 0, 0.5, 0);
    put(new THREE.BoxGeometry(1.4, 0.6, 1.4), 0xffffff, -0.3, 1.3, 0);
    put(new THREE.BoxGeometry(2.6, 0.1, 2.0), 0xffd23f, 0, 1.8, 0);
    const merged = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!merged) return;
    this.myGeos.push(merged);
    this.loadMesh = new THREE.Mesh(merged, mats.std({ vertexColors: true, roughness: 0.7, metalness: 0.1 }));
    this.loadMesh.name = 'salt-pan-load'; this.loadMesh.castShadow = false; this.loadMesh.visible = false;
    this.group.add(this.loadMesh);
  }

  private makeFallbackTruck(): THREE.Mesh {
    const parts: THREE.BufferGeometry[] = [];
    const put = (geo: THREE.BufferGeometry, color: number, x: number, y: number, z: number) => { parts.push(coloured(geo.toNonIndexed(), color).translate(x, y, z)); };
    put(new THREE.BoxGeometry(4.6, 1.1, 2.2), 0x2a6fd8, 0, 0.75, 0);
    put(new THREE.BoxGeometry(1.4, 0.9, 2.0), 0x1c2229, -1.6, 1.5, 0);
    for (const [wx, wz] of [[-1.7, 1.05], [-1.7, -1.05], [1.7, 1.05], [1.7, -1.05]] as const)
      put(new THREE.CylinderGeometry(0.42, 0.42, 0.3, 10).rotateX(Math.PI / 2), 0x14181c, wx, 0.42, wz);
    const merged = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    const mesh = new THREE.Mesh(merged ?? new THREE.BoxGeometry(4.6, 1.1, 2.2), mats.std({ vertexColors: true, roughness: 0.5, metalness: 0.3 }));
    if (merged) this.myGeos.push(merged);
    mesh.name = 'salt-pan-truck-fallback'; mesh.castShadow = false;
    mesh.position.set(START_X, this.heightAt(START_X, START_Z), START_Z); mesh.rotation.y = Math.PI / 2;
    this.group.add(mesh);
    return mesh;
  }

  private ensureTruck() {
    if (this.truck && !this.truck.destroyed) return;
    try {
      if (typeof this.game.spawnVehicle === 'function') {
        this.truck = this.game.spawnVehicle(this.truckKind(), new THREE.Vector3(START_X, this.heightAt(START_X, START_Z) + 0.9, START_Z), Math.PI / 2, 0xffd23f);
        this.truck.input.handbrake = true; this.truck.input.throttle = 0; this.truck.input.steer = 0;
        return;
      }
    } catch { this.truck = null; }
    if (!this.fallbackTruck) this.fallbackTruck = this.makeFallbackTruck();
  }

  private resetTruck() {
    const t = this.truck;
    if (!t || t.destroyed || this.game.player?.vehicle === t) return;
    try {
      t.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
      t.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
      _q.setFromAxisAngle(_up, Math.PI / 2);
      t.body.setRotation({ x: _q.x, y: _q.y, z: _q.z, w: _q.w }, true);
      t.body.setTranslation({ x: START_X, y: this.heightAt(START_X, START_Z) + 0.9, z: START_Z }, true);
      t.input.handbrake = true; t.input.throttle = 0; t.input.steer = 0;
    } catch { /* physics gone */ }
  }

  start() {
    if (this.active || this.disposed || this.game.dead || !this.open()) return;
    this.ensureTruck();
    this.resetTruck();
    this.active = true; this.left = TOTAL_S; this.loads = 0; this.melts = 0;
    this.cycleT = 0; this.checkAcc = 0; this.inside = -1;
    for (let ci = 0; ci < COLS.length; ci++)
      for (const p of this.patches) if (p.col === ci) { p.resolved = false; p.meltCd = 0; p.dry = p.lane === ci % LANES.length; }
    this.paintPatches();
    try { this.game.wanted?.addHeat?.(10); } catch { /* wanted optional */ }
    this.game.bus.emit('mission', { kind: 'start', id: 'salt-pan-smuggle', text: 'Route on the dry crust - 4 loads in 5 minutes' });
    this.game.hud.toast('SALT PAN SMUGGLE', `4 loads on dry crust, ${TOTAL_S} s - pays ${PAY.heist} dollars`);
  }

  stop() {
    if (!this.active) return;
    this.active = false; this.setHud('');
    if (this.loadMesh) this.loadMesh.visible = false;
    this.game.bus.emit('mission', { kind: 'fail', id: 'salt-pan-smuggle', text: 'Smuggle pulled off the pans' });
    this.game.hud.toast('SMUGGLE STOPPED', 'The pans stay dry - for now');
  }

  private finish(won: boolean) {
    const was = this.active; this.active = false; this.setHud('');
    if (this.loadMesh) this.loadMesh.visible = false;
    if (!was) return;
    if (won) {
      this.wins++;
      this.game.bus.emit('cash', { amount: PAY.heist, reason: 'salt pan smuggle' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'salt-pan-smuggle', text: `4 loads intact - ${this.melts} melts` });
      this.game.hud.toast('PANS DRY, LOADS SOLD!', `4 loads intact - +${PAY.heist} dollars`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'salt-pan-smuggle', text: 'Out of time on the pans' });
      this.game.hud.toast('TOO SLOW', `${this.loads}/4 loads - the pans flood again`);
    }
  }

  private paintPatches() {
    if (!this.discs) return;
    for (let i = 0; i < this.patches.length; i++) {
      const p = this.patches[i];
      _m.makeTranslation(p.x, p.y + 0.06, p.z);
      this.discs.setMatrixAt(i, _m);
      this.discs.setColorAt(i, _c.setHex(p.resolved ? 0x3cdc5a : p.dry ? 0xf6f0dc : 0x2f86d8));
      p.ring.setVisible(p.dry && !p.resolved && (this.active || this.open()));
    }
  }

  private floodCycle() {
    for (let ci = 0; ci < COLS.length; ci++) {
      let anyOpen = false;
      for (const p of this.patches) if (p.col === ci && !p.resolved) anyOpen = true;
      if (!anyOpen) continue;
      const cur = this.patches.find((p) => p.col === ci && p.dry);
      const nextLane = ((cur?.lane ?? ci) + 1 + Math.floor(Math.random() * 2)) % LANES.length;
      for (const p of this.patches) if (p.col === ci && !p.resolved) p.dry = p.lane === nextLane;
    }
    this.paintPatches();
    if (this.active) this.game.hud.toast('THE PANS FLOOD', 'Dry crust moved - re-route');
  }

  private checkPatches(px: number, pz: number) {
    let idx = -1;
    for (let i = 0; i < this.patches.length; i++) {
      const p = this.patches[i];
      if ((px - p.x) * (px - p.x) + (pz - p.z) * (pz - p.z) < PATCH_R * PATCH_R) { idx = i; break; }
    }
    if (idx === this.inside) return;
    this.inside = idx;
    if (idx < 0) return;
    const p = this.patches[idx];
    if (p.resolved || p.meltCd > 0) return;
    if (p.dry) {
      p.resolved = true; this.loads++;
      p.ring.setVisible(false);
      this.discs?.setColorAt(idx, _c.setHex(0x3cdc5a));
      this.game.hud.toast('DRY CRUST - LOAD INTACT', `${this.loads}/4 loads delivered`);
      if (this.loads >= COLS.length) this.finish(true);
    } else {
      this.melts++; this.left = Math.max(0, this.left - 10); p.meltCd = 4;
      try { this.game.wanted?.addHeat?.(10); } catch { /* wanted optional */ }
      this.game.hud.toast('LOAD MELTED!', 'Wet patch -10 s, load lost. Wait for dry crust');
    }
  }

  private updateLoadMesh() {
    if (!this.loadMesh) return;
    if (!this.active || !this.truck || this.truck.destroyed) { this.loadMesh.visible = false; return; }
    const v = this.truck.position;
    this.loadMesh.visible = true;
    this.loadMesh.position.set(v.x, v.y + 1.35, v.z);
    this.loadMesh.rotation.y = this.truck.yaw;
  }

  update(dt: number) {
    if (this.disposed) return;
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    this.group.visible = Math.hypot(cam.x - CX, cam.z - CZ) <= NEAR;
    if (!this.group.visible) { this.setHud(''); return; }
    for (const p of this.patches) if (p.meltCd > 0) p.meltCd -= d;
    if (!this.active) {
      if (this.open() && !this.game.dead && this.game.player) {
        const p = this.game.player.position;
        if (Math.hypot(p.x - START_X, p.z - START_Z) < 16) {
          (this.game as any).interact?.offer({
            id: 'salt-pan-smuggle', x: START_X, y: this.heightAt(START_X, START_Z) + 1, z: START_Z, r: 16, priority: 4, vehicleOk: true,
            label: `Smuggle 4 salt loads on dry crust - pays ${PAY.heist} dollars`,
            act: () => this.start(),
          });
          this.setHud('SALT PAN - drive east on the dry crust');
          this.updateLoadMesh();
          return;
        }
      }
      this.setHud('');
      this.updateLoadMesh();
      return;
    }
    this.left -= d;
    if (this.left <= 0) { this.finish(false); return; }
    if (this.game.dead) { this.stop(); return; }
    this.cycleT += d;
    if (this.cycleT >= CYCLE_S) { this.cycleT = 0; this.floodCycle(); if (!this.active) return; }
    const inTruck = !!this.truck && !this.truck.destroyed && this.game.player?.vehicle === this.truck;
    if (inTruck) {
      this.checkAcc += d;
      if (this.checkAcc >= 0.1) { this.checkAcc = 0; this.checkPatches(this.truck!.position.x, this.truck!.position.z); if (!this.active) return; }
    }
    this.updateLoadMesh();
    const next = this.patches.find((p) => !p.resolved);
    if (next) { this.blip.x = next.x; this.blip.z = next.z; this.game.frameBlips.push(this.blip); }
    this.setHud(`SALT ${this.loads}/4 LOADS - ${Math.ceil(this.left)}s - ${this.melts} MELTS`);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  dispose() {
    this.disposed = true; this.active = false;
    if (this.truck && !this.truck.destroyed && this.game.player?.vehicle !== this.truck) {
      try { this.game.removeVehicle(this.truck); } catch { /* gone */ }
    }
    this.truck = null;
    if (this.fallbackTruck) { this.group.remove(this.fallbackTruck); this.fallbackTruck = null; }
    for (const p of this.patches) p.ring.remove();
    this.patches.length = 0;
    this.startRing?.remove(); this.startRing = null;
    this.discs?.dispose(); this.discs = null;
    this.loadMesh = null;
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    this.myGeos.length = 0;
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).saltPanSmuggle;
  }
}

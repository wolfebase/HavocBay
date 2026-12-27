import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';

const CX = 1100;
const CZ = -1400;
const SECTIONS = 5;
const SEC_LEN = 16;
const LANES = [-4, 0, 4];
const START_Z = CZ - 8; // entry face; tunnel runs north (decreasing z)
const END_Z = START_Z - SECTIONS * SEC_LEN;
const CYCLE = 3.6; // seconds each section keeps one lit lane
const DURATION = 300; // 5 minutes
const NEAR = 300;
const _m = new THREE.Matrix4();
const _c = new THREE.Color();

export class TunnelLightHeist implements System {
  static anchor = { x: CX, z: CZ, r: 150 };
  private group = new THREE.Group();
  private discs!: InstBatch;
  private orbs!: InstBatch;
  private crates!: InstBatch;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 9 };
  private running = false;
  private lit = 0;
  private remaining = DURATION;
  private elapsed = 0;
  private lightAcc = 0;
  private prevIdx = -1;
  private litLanes: number[] = [];
  private spawnedCar: any = null;
  private disposed = false;

  constructor(private game: Game) {
    (game as any).tunnelLightHeist = this;
    this.group.name = 'tunnel-light-heist';
    this.game.gfx.scene.add(this.group);
    this.build();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
  }

  busy(): boolean { return this.running; }

  private yAt(x: number, z: number): number {
    try { return this.game.city.heightAt(x, z); } catch { return 60; }
  }

  private build() {
    const walls: THREE.BufferGeometry[] = [];
    const floors: THREE.BufferGeometry[] = [];
    for (let i = 0; i < SECTIONS; i++) {
      const z0 = START_Z - i * SEC_LEN;
      const zc = z0 - SEC_LEN / 2;
      const y = this.yAt(CX, zc);
      const wall = new THREE.BoxGeometry(0.7, 4.6, SEC_LEN).toNonIndexed();
      wall.translate(CX - 6.4, y + 2.3, zc); walls.push(wall);
      const wall2 = new THREE.BoxGeometry(0.7, 4.6, SEC_LEN).toNonIndexed();
      wall2.translate(CX + 6.4, y + 2.3, zc); walls.push(wall2);
      const roof = new THREE.BoxGeometry(13.5, 0.7, SEC_LEN).toNonIndexed();
      roof.translate(CX, y + 4.95, zc); walls.push(roof);
      const floor = new THREE.BoxGeometry(12.8, 0.25, SEC_LEN).toNonIndexed();
      floor.translate(CX, y + 0.12, zc); floors.push(floor);
    }
    // entry portal: two pillars and a lintel
    const py = this.yAt(CX, START_Z);
    const p1 = new THREE.BoxGeometry(1.1, 5.6, 1.1).toNonIndexed(); p1.translate(CX - 6.9, py + 2.8, START_Z); walls.push(p1);
    const p2 = new THREE.BoxGeometry(1.1, 5.6, 1.1).toNonIndexed(); p2.translate(CX + 6.9, py + 2.8, START_Z); walls.push(p2);
    const lint = new THREE.BoxGeometry(14.9, 1.1, 1.1).toNonIndexed(); lint.translate(CX, py + 5.6, START_Z); walls.push(lint);
    const wallGeo = mergeGeometries(walls, false);
    walls.forEach((g) => g.dispose());
    if (wallGeo) {
      const mesh = new THREE.Mesh(wallGeo, mats.std({ color: 0x4a4d52, roughness: 0.9 }));
      mesh.castShadow = false; mesh.receiveShadow = true; mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    const floorGeo = mergeGeometries(floors, false);
    floors.forEach((g) => g.dispose());
    if (floorGeo) {
      const mesh = new THREE.Mesh(floorGeo, mats.std({ color: 0x23252a, roughness: 1 }));
      mesh.castShadow = false; mesh.receiveShadow = true; mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    // dressing: gantry, neon and props 12 m off the entry, on free ground
    const gy = this.yAt(CX, CZ);
    props.add(this.group, 'gantry', { x: CX, z: CZ - 4, text: 'TUNNEL', color: 0xffd23f });
    props.add(this.group, 'neon', { x: CX + 11.5, y: gy + 4.2, z: CZ - 6, rotY: -Math.PI / 2, text: 'TUNNEL', color: 0xffd23f });
    props.add(this.group, 'crates', { x: CX + 12, z: CZ + 5, rotY: -0.3, color: 0xd8a040 });
    props.add(this.group, 'barrels', { x: CX - 12, z: CZ + 5, rotY: 0.4, color: 0x3a6fd8 });
    props.add(this.group, 'floodlight', { x: CX - 11, z: CZ - 2, rotY: Math.PI / 2, color: 0xffe9a0 });
    props.add(this.group, 'lamp', { x: CX + 11, z: CZ + 9, color: 0xffe9a0 });
    // one light batch: 15 lane discs + 5 lamp orbs + 15 hidden crates (all via SharedInst)
    this.discs = inst.batch('disc', SECTIONS * LANES.length, { owner: this.group, base: new THREE.Matrix4().makeScale(2.2, 1, 2.2) });
    this.orbs = inst.batch('orb', SECTIONS, { owner: this.group, base: new THREE.Matrix4().makeScale(0.45, 0.45, 0.45) });
    this.crates = inst.batch('box', SECTIONS * LANES.length, { owner: this.group, base: new THREE.Matrix4().makeScale(1.6, 1.3, 1.6) });
    for (let i = 0; i < SECTIONS; i++) {
      const zc = START_Z - i * SEC_LEN - SEC_LEN / 2;
      const y = this.yAt(CX, zc);
      _m.makeTranslation(CX, y + 4.4, zc); this.orbs.setMatrixAt(i, _m);
      for (let l = 0; l < LANES.length; l++) {
        const idx = i * LANES.length + l;
        _m.makeTranslation(CX + LANES[l], y + 0.32, zc); this.discs.setMatrixAt(idx, _m);
        _m.makeTranslation(CX + LANES[l], y + 0.8, zc); this.crates.setMatrixAt(idx, _m);
        this.crates.handles[idx].setVisible(false);
      }
    }
    this.refreshLights(this.game.time, true);
  }

  private refreshLights(t: number, force = false) {
    let changed = false;
    for (let i = 0; i < SECTIONS; i++) {
      const lane = Math.floor((t + i * 1.1) / CYCLE) % LANES.length;
      if (force || lane !== this.litLanes[i]) {
        this.litLanes[i] = lane; changed = true;
        for (let l = 0; l < LANES.length; l++) {
          const idx = i * LANES.length + l;
          this.discs.setColorAt(idx, _c.setHex(l === lane ? 0xffd23f : 0x2a2d33));
          this.crates.handles[idx].setVisible(this.running && l !== lane);
        }
        _m.makeTranslation(CX + LANES[lane], this.yAt(CX, START_Z - i * SEC_LEN - SEC_LEN / 2) + 4.4, START_Z - i * SEC_LEN - SEC_LEN / 2);
        this.orbs.setMatrixAt(i, _m);
        this.orbs.setColorAt(i, _c.setHex(0xffd23f));
      }
    }
    return changed;
  }

  private isOpen(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= 20 || h < 2;
  }

  start() {
    if (this.running || this.disposed) return;
    this.running = true; this.lit = 0; this.remaining = DURATION; this.elapsed = 0; this.prevIdx = -1; this.lightAcc = 0;
    const p = this.game.player;
    if (p && !p.vehicle && typeof (this.game as any).spawnVehicle === 'function') {
      try {
        this.spawnedCar = this.game.spawnVehicle('sports', new THREE.Vector3(CX, this.yAt(CX, CZ + 4) + 0.9, CZ + 4), Math.PI, 0xffd23f);
      } catch { this.spawnedCar = null; }
    }
    this.game.bus.emit('mission', { kind: 'start', id: 'tunnel-light-heist', text: 'Take 4 lit lanes in the tunnel' });
    this.game.hud.toast('TUNNEL HEIST', 'Wait for the lit lane - never drive blind');
    this.setHud('TUNNEL 0/4 - 300s');
  }

  stop() { this.end(false); }
  cancel() { this.stop(); }
  abort() { this.stop(); }

  private end(win: boolean) {
    if (!this.running) return;
    this.running = false;
    for (const h of this.crates.handles) h.setVisible(false);
    this.setHud('');
    if (this.spawnedCar && !this.spawnedCar.destroyed && this.game.player.vehicle !== this.spawnedCar) {
      try { this.game.removeVehicle(this.spawnedCar); } catch { /* already gone */ }
    }
    this.spawnedCar = null;
    if (win) {
      this.game.bus.emit('cash', { amount: PAY.heist, reason: 'tunnel light heist' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'tunnel-light-heist' });
      this.game.hud.toast('TUNNEL CLEARED', `+${PAY.heist} dollars`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'tunnel-light-heist' });
      this.game.hud.toast('HEIST FAILED', `${this.lit}/4 lit lanes`);
    }
  }

  private addHeat(n: number) {
    const w: any = (this.game as any).wanted ?? this.game.wanted;
    if (w && typeof w.addHeat === 'function') { try { w.addHeat(n); } catch { /* toast-only fallback */ } }
  }

  private evaluateSection(i: number) {
    const p = this.game.player.position;
    let lane = 1, best = Infinity;
    for (let l = 0; l < LANES.length; l++) { const d = Math.abs(p.x - (CX + LANES[l])); if (d < best) { best = d; lane = l; } }
    if (lane === this.litLanes[i]) {
      this.lit++;
      this.game.hud.toast(`LIT LANE ${this.lit}/4`, 'Clean pass');
      if (this.lit >= 4) this.end(true);
    } else {
      this.remaining = Math.max(0, this.remaining - 10); // crate hit costs 10 s
      this.addHeat(10);
      this.game.hud.toast('BLIND DRIVE', 'Crates in the dark - 10s lost, heat up');
    }
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near || this.disposed) return;
    const d = Math.min(dt, 0.05);
    const open = this.isOpen();
    const p = this.game.player;
    if (!this.running) {
      if (open && p && (p.position.x - CX) ** 2 + (p.position.z - CZ) ** 2 < 36) {
        (this.game as any).interact?.offer({
          id: 'tunnel-light-heist', x: CX, y: 1, z: CZ, r: 6, priority: 3, vehicleOk: true,
          label: `Run the tunnel heist - ${PAY.heist} dollars`,
          act: () => this.start(),
        });
      }
      if (open) { this.lightAcc += d; if (this.lightAcc >= 0.1) { this.lightAcc = 0; this.refreshLights(this.game.time); } }
      this.setHud('');
      return;
    }
    // running: light + lane checks at 10 Hz only
    this.elapsed += d; this.remaining -= d;
    this.lightAcc += d;
    if (this.lightAcc >= 0.1) {
      this.lightAcc = 0;
      this.refreshLights(this.elapsed);
      const v = p?.vehicle;
      if (v && !v.destroyed && Math.abs(v.speed) > 2) {
        const idx = Math.floor((START_Z - p.position.z) / SEC_LEN);
        if (idx >= 0 && idx < SECTIONS && this.prevIdx !== idx) {
          if (this.prevIdx >= 0 && this.prevIdx < SECTIONS) this.evaluateSection(this.prevIdx);
          this.prevIdx = idx;
        }
        if (p.position.z < END_Z - 2) { this.end(this.lit >= 4); return; }
        if (p.position.z > START_Z + 12) { this.end(false); return; }
      }
    }
    if (this.remaining <= 0) { this.end(false); return; }
    const next = Math.min(Math.max(this.prevIdx + 1, 0), SECTIONS - 1);
    this.blip.x = CX; this.blip.z = START_Z - next * SEC_LEN - SEC_LEN / 2;
    this.game.frameBlips.push(this.blip);
    const inDark = this.prevIdx >= 0 && this.prevIdx < SECTIONS && Math.abs(p.position.x - (CX + LANES[this.litLanes[this.prevIdx]])) > 2.5;
    this.setHud(`TUNNEL ${this.lit}/4 - ${Math.ceil(this.remaining)}s${inDark ? ' - DARK LANE, WAIT' : ''}`);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  debug() {
    return { active: this.running, visible: this.group.visible, lit: this.lit, remaining: Math.ceil(this.remaining), open: this.isOpen() };
  }

  dispose() {
    this.disposed = true;
    this.running = false;
    if (this.spawnedCar && !this.spawnedCar.destroyed && this.game.player.vehicle !== this.spawnedCar) {
      try { this.game.removeVehicle(this.spawnedCar); } catch { /* gone */ }
    }
    this.spawnedCar = null;
    this.discs?.dispose(); this.orbs?.dispose(); this.crates?.dispose();
    this.hud?.remove();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    delete (this.game as any).tunnelLightHeist;
  }
}

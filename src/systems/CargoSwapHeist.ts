import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { prop } from '../render/PropInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { Getaway } from './Getaway';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = -45, CZ = -620;          // open ground north of the ring road
const SIGN_X = -58, SIGN_Z = -639; // permanent sign + lamp, west of the dock
const BAY_X = -43;                  // loading dock
const NEAR = 300;
const HEIST_TIME = 240;
const SEAL_TIME = 55;
const OPEN_H = 11, CLOSE_H = 19;
const PER_BAY = 8;                  // crates stacked per load, last one is the marked crate
const BAY_Z = [-595, -611, -627, -643];

const _m = new THREE.Matrix4();
const _c = new THREE.Color();
const _q = new THREE.Quaternion();
const _v = new THREE.Vector3();
const _s = new THREE.Vector3(1.15, 1.15, 1.15);
const _up = new THREE.Vector3(0, 1, 0);

interface LoadState { done: boolean; swapped: boolean; }

export class CargoSwapHeist implements System {
  static anchor = { x: SIGN_X, z: SIGN_Z, r: 140 };
  private group = new THREE.Group();
  private runGroup = new THREE.Group(); // dock set dressing: visible only during a run
  private fallbackGroup = new THREE.Group();
  private disposed = false;
  private active = false;
  private loads: LoadState[] = BAY_Z.map(() => ({ done: false, swapped: false }));
  private loadIdx = 0;
  private swappedCount = 0;
  private missed = 0;
  private timeLeft = HEIST_TIME;
  private sealLeft = SEAL_TIME;
  private acc = 0;
  private loaderWp = 0;
  private loader: CharacterModel | null = null;
  private trucks: Vehicle[] = [];
  private hasFallbackTrucks = false;
  private crates!: InstBatch;
  private ring!: InstHandle;
  private beam!: InstHandle;
  private sealBar!: THREE.Mesh;
  private sealMat: THREE.MeshBasicMaterial;
  private blip: Blip = { x: BAY_X, z: BAY_Z[0], color: '#ffd23f', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private myGeos: THREE.BufferGeometry[] = [];
  private myMats: THREE.Material[] = [];
  private best = 0;
  private getaway: Getaway;

  constructor(private game: Game) {
    this.getaway = new Getaway(game, [[28, -399, 'the old phone box'], [-71, -369, "the baker's cellar"], [-11, -464, "the tailor's hatch"]], 170, 'swapped cargo');
    (game as any).cargoSwapHeist = this;
    this.group.name = 'cargo-swap-heist';
    this.runGroup.name = 'cargo-swap-heist-run';
    this.runGroup.visible = false;
    this.group.add(this.runGroup);
    this.fallbackGroup.name = 'cargo-swap-heist-fallback-trucks';
    this.game.gfx.scene.add(this.group, this.fallbackGroup);
    this.sealMat = mats.uniqueBasic({ color: 0xffcc33, transparent: true, opacity: 0.85 });
    this.myMats.push(this.sealMat);
    try { this.best = Number(JSON.parse(localStorage.getItem('havocbay-cargo-swap') ?? '{}').best) || 0; } catch { this.best = 0; }
    this.buildDock();
    this.buildLoader();
    this.ring = inst.add('ring', { x: BAY_X, y: 0.06, z: BAY_Z[0], scale: 2, color: 0xffd23f, owner: this.group, visible: false });
    this.beam = inst.add('beam', { x: BAY_X, y: 0, z: BAY_Z[0], sx: 1.4, sy: 12, sz: 1.4, color: 0xffd23f, owner: this.group, visible: false });
    this.crates = inst.batch(prop('crateUnit'), BAY_Z.length * PER_BAY, { owner: this.group });
    this.refreshCrates(0);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.fail('Caught - the heist is over'); });
  }

  private open(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= OPEN_H && h < CLOSE_H;
  }

  private box(parts: THREE.BufferGeometry[], w: number, h: number, d: number, x: number, y: number, z: number, yaw = 0) {
    const g = new THREE.BoxGeometry(w, h, d);
    if (yaw) g.rotateY(yaw);
    g.translate(x, y, z);
    parts.push(g.toNonIndexed());
  }

  private buildDock() {
    const parts: THREE.BufferGeometry[] = [];
    // warehouse wall, dock platform and canopy
    this.box(parts, 1.4, 7, 52, -30, 3.5, CZ);
    this.box(parts, 14, 0.5, 52, -37, 0.25, CZ);
    this.box(parts, 13, 0.4, 5, -36, 4.6, BAY_Z[0]); this.box(parts, 13, 0.4, 5, -36, 4.6, BAY_Z[1]); this.box(parts, 13, 0.4, 5, -36, 4.6, BAY_Z[3]);
    this.box(parts, 0.5, 4.4, 0.5, -42, 2.2, BAY_Z[0] - 2); this.box(parts, 0.5, 4.4, 0.5, -42, 2.2, BAY_Z[3] + 2);
    this.box(parts, 0.5, 4.4, 0.5, -32, 2.2, BAY_Z[0] - 2); this.box(parts, 0.5, 4.4, 0.5, -32, 2.2, BAY_Z[3] + 2);
    this.box(parts, 1.2, 1.2, 52, -29.8, 6.2, CZ); // trim strip
    const merged = mergeGeometries(parts, false);
    parts.forEach((p) => p.dispose());
    if (!merged) return;
    this.myGeos.push(merged);
    const dock = new THREE.Mesh(merged, mats.std({ color: 0x8d8578, roughness: 0.85 }));
    dock.receiveShadow = true; dock.matrixAutoUpdate = false; dock.updateMatrix();
    this.runGroup.add(dock);
    props.add(this.runGroup, 'neon', { x: -29.8, y: 4.2, z: CZ + 21, rotY: -Math.PI / 2, text: 'CARGO', color: 0xff9f2f });
    props.add(this.runGroup, 'crates', { x: -37, z: -603, rotY: 0.2 });
    props.add(this.runGroup, 'pallets', { x: -37, z: -635, rotY: -0.15 });
    props.add(this.runGroup, 'crates', { x: -41, z: -619, rotY: -0.3 });
    props.add(this.runGroup, 'pallets', { x: -33, z: -619, rotY: 0.1 });
    props.add(this.runGroup, 'lamp', { x: -42, z: -597 });
    props.add(this.runGroup, 'lamp', { x: -42, z: -641 });
    props.add(this.runGroup, 'floodlight', { x: -32, z: -597, rotY: -Math.PI / 2 });
    props.add(this.runGroup, 'floodlight', { x: -32, z: -641, rotY: -Math.PI / 2 });
    props.add(this.runGroup, 'barrier', { x: -46, z: -597, rotY: Math.PI / 2 });
    props.add(this.runGroup, 'barrier', { x: -46, z: -641, rotY: Math.PI / 2 });
    // Permanent: one muted sign and one lamp at the new start, on the west pavement.
    props.add(this.group, 'sign', { x: SIGN_X, z: SIGN_Z, rotY: Math.PI / 2, text: 'CARGO SWAP', color: 0x9a8a5a });
    props.add(this.group, 'lamp', { x: SIGN_X + 1.6, z: SIGN_Z + 1.6 });
    const barGeo = new THREE.BoxGeometry(4.2, 0.18, 0.18);
    this.myGeos.push(barGeo);
    this.sealBar = new THREE.Mesh(barGeo, this.sealMat);
    this.sealBar.position.set(BAY_X, 3.4, BAY_Z[0]);
    this.sealBar.visible = false;
    this.group.add(this.sealBar);
  }

  private buildLoader() {
    const m = new CharacterModel(MODELS.man);
    m.applyLook(randomLook('worker', true, () => 0.31));
    m.object.position.set(BAY_X + 4, 0, BAY_Z[0]);
    m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
    this.group.add(m.object);
    this.loader = m;
  }

  private buildFallbackTrucks() {
    if (this.hasFallbackTrucks) return;
    this.hasFallbackTrucks = true;
    const parts: THREE.BufferGeometry[] = [];
    for (const z of [BAY_Z[0], BAY_Z[2]]) {
      this.box(parts, 2.4, 1.6, 7, BAY_X, 1.1, z);
      this.box(parts, 2.2, 2.2, 6, BAY_X, 2.4, z);
      this.box(parts, 2.2, 1.1, 1.6, BAY_X, 1.2, z + 4.2);
    }
    const merged = mergeGeometries(parts, false);
    parts.forEach((p) => p.dispose());
    if (!merged) return;
    this.myGeos.push(merged);
    const mesh = new THREE.Mesh(merged, mats.std({ color: 0x2a6fd8, roughness: 0.6, metalness: 0.3 }));
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.fallbackGroup.add(mesh);
  }

  private spawnTrucks() {
    this.clearTrucks();
    const spawn = (this.game as any).spawnVehicle as ((k: string, p: THREE.Vector3, y?: number, c?: number) => Vehicle) | undefined;
    if (typeof spawn !== 'function') { this.buildFallbackTrucks(); return; }
    const kinds = ['truck', 'van', 'delivery'].filter((k) => k in VEHICLE_SPECS);
    if (!kinds.length) { this.buildFallbackTrucks(); return; }
    try {
      for (let i = 0; i < 2; i++) {
        const v = spawn.call(this.game, kinds[i % kinds.length], _v.set(BAY_X, 0.9, BAY_Z[i * 2]), i === 0 ? 0 : Math.PI, i === 0 ? 0x2a6fd8 : 0xc96a1f);
        v.input.handbrake = true;
        this.trucks.push(v);
      }
    } catch {
      this.clearTrucks();
      this.buildFallbackTrucks();
    }
  }

  private clearTrucks() {
    for (const v of this.trucks) {
      if (!v.destroyed && this.game.player.vehicle !== v) {
        try { this.game.removeVehicle(v); } catch { /* already gone */ }
      }
    }
    this.trucks.length = 0;
  }

  /** Refresh the one crate batch: current bay stacks up to the seal, marked crate on top, done bays show decoys. */
  private refreshCrates(filledOverride?: number) {
    for (let b = 0; b < BAY_Z.length; b++) {
      const base = b * PER_BAY;
      const state = this.loads[b];
      for (let i = 0; i < PER_BAY; i++) {
        const idx = base + i;
        const isMarked = i === PER_BAY - 1;
        let shown = true;
        let color = 0x9a6f3a;
        if (b === this.loadIdx && this.active) {
          const filled = filledOverride ?? Math.round((1 - this.sealLeft / SEAL_TIME) * (PER_BAY - 1));
          shown = isMarked || i <= filled;
          if (isMarked) color = state.swapped ? 0x3cdc5a : 0xffd23f;
        } else if (!this.active) {
          shown = false; // run only: no crate stacks on the dock when idle
        } else if (state.done) {
          color = state.swapped ? 0x3cdc5a : 0x8a8578;
        } else {
          shown = i < 2; // future bays: a couple of waiting crates
        }
        const lx = BAY_X - 0.6 + (i % 2) * 1.2;
        const lz = BAY_Z[b] - 0.6 + Math.floor(i / 2) % 2 * 1.2;
        const layer = Math.floor(i / 4);
        _q.setFromAxisAngle(_up, isMarked ? 0.12 : (i % 3) * 0.06);
        _m.compose(_v.set(lx, shown ? 0.6 + layer * 1.15 : -2, lz), _q, _s);
        this.crates.setMatrixAt(idx, _m);
        this.crates.setColorAt(idx, _c.setHex(color));
      }
    }
    this.crates.instanceMatrix.needsUpdate = true;
    this.crates.instanceColor.needsUpdate = true;
  }

  private start() {
    if (this.active || !this.open()) return;
    this.active = true;
    this.loads = BAY_Z.map(() => ({ done: false, swapped: false }));
    this.loadIdx = 0; this.swappedCount = 0; this.missed = 0;
    this.timeLeft = HEIST_TIME; this.sealLeft = SEAL_TIME; this.acc = 0;
    this.spawnTrucks();
    this.refreshCrates(0);
    this.sealBar.visible = true;
    this.game.bus.emit('mission', { kind: 'start', id: 'cargo-swap-heist', text: 'Swap 4 marked crates before the trucks seal, then get away' });
    this.game.hud.toast('CARGO SWAP HEIST', 'Swap the marked crate before each seal closes - 4 minutes');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5 });
  }

  private swap() {
    if (!this.active || this.loads[this.loadIdx].swapped || this.loads[this.loadIdx].done) return;
    this.loads[this.loadIdx].swapped = true;
    this.loads[this.loadIdx].done = true;
    this.swappedCount++;
    this.game.bus.emit('cash', { amount: PAY.job, reason: 'crate swapped for decoy' });
    this.game.hud.toast(`CRATE ${this.swappedCount}/4 SWAPPED`, `+${PAY.job} dollars - decoy on board`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5 });
    this.advance();
  }

  private advance() {
    if (this.swappedCount >= BAY_Z.length) { if (!this.getaway.on) { this.ring.setVisible(false); this.beam.setVisible(false); this.setHud(''); this.getaway.start(() => this.finish(), () => this.fail('The getaway failed - the cargo was intercepted')); } return; }
    this.loadIdx++;
    if (this.loadIdx >= BAY_Z.length) { if (!this.getaway.on) { this.ring.setVisible(false); this.beam.setVisible(false); this.setHud(''); this.getaway.start(() => this.finish(), () => this.fail('The getaway failed - the cargo was intercepted')); } return; }
    this.sealLeft = SEAL_TIME;
    this.refreshCrates(0);
  }

  private onSeal() {
    const state = this.loads[this.loadIdx];
    if (state.done) return;
    const p = this.game.player.position;
    const nearCrate = (p.x - BAY_X) ** 2 + (p.z - BAY_Z[this.loadIdx]) ** 2 < 16;
    state.done = true; state.swapped = false;
    this.missed++;
    if (nearCrate) {
      this.timeLeft = Math.max(0, this.timeLeft - 10);
      this.game.hud.toast('SEAL SLAMMED ON YOU', '-10 seconds - step clear');
    } else {
      this.game.hud.toast('TRUCK SEALED', 'That load shipped real - next bay');
    }
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/back_001.ogg', { volume: 0.4 });
    this.refreshCrates(0);
    this.loadIdx++;
    if (this.loadIdx >= BAY_Z.length) { if (!this.getaway.on) { this.ring.setVisible(false); this.beam.setVisible(false); this.setHud(''); this.getaway.start(() => this.finish(), () => this.fail('The getaway failed - the cargo was intercepted')); } return; }
    this.sealLeft = SEAL_TIME;
    this.refreshCrates(0);
  }

  private finish() {
    this.getaway.stop();
    this.active = false;
    this.sealBar.visible = false;
    this.ring.setVisible(false); this.beam.setVisible(false);
    this.runGroup.visible = false;
    this.clearTrucks();
    this.refreshCrates();
    this.setHud('');
    if (this.swappedCount >= BAY_Z.length) {
      this.game.bus.emit('cash', { amount: PAY.heist, reason: 'cargo swap heist complete' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'cargo-swap-heist' });
      this.game.hud.toast('HEIST BANKED', `All 4 swapped - +${PAY.heist} dollars`);
      if (this.swappedCount > this.best) { this.best = this.swappedCount; try { localStorage.setItem('havocbay-cargo-swap', JSON.stringify({ best: this.best })); } catch { /* private mode */ } }
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'cargo-swap-heist' });
      this.game.hud.toast('HEIST LOST', `${this.swappedCount} of 4 swapped - the real crates shipped`);
    }
  }

  private fail(why: string) {
    if (!this.active) return;
    this.getaway.stop();
    this.active = false;
    this.sealBar.visible = false;
    this.ring.setVisible(false); this.beam.setVisible(false);
    this.runGroup.visible = false;
    this.clearTrucks();
    this.refreshCrates();
    this.setHud('');
    this.game.bus.emit('mission', { kind: 'fail', id: 'cargo-swap-heist' });
    this.game.hud.toast('HEIST FAILED', why);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private updateLoader(dt: number) {
    const m = this.loader;
    if (!m) return;
    const tx = BAY_X + 4, tz = BAY_Z[this.loaderWp % BAY_Z.length];
    const dx = tx - m.object.position.x, dz = tz - m.object.position.z;
    const dist = Math.hypot(dx, dz);
    if (dist < 1.2) { this.loaderWp++; m.play('idle', 0.2); m.update(dt); return; }
    const speed = this.active ? 3.2 : 1.6;
    m.object.position.x += (dx / dist) * speed * dt;
    m.object.position.z += (dz / dist) * speed * dt;
    m.object.rotation.y = Math.atan2(dx, dz);
    m.locomote(speed, 0.15);
    m.update(dt);
  }

  update(dt: number) {
    if (this.getaway.tick(dt)) return;
    const cam = this.game.gfx.camera.position;
    if ((cam.x - CX) ** 2 + (cam.z - CZ) ** 2 > NEAR * NEAR) { this.setHud(''); this.group.visible = false; return; }
    this.group.visible = true;
    this.runGroup.visible = this.active;
    if (this.loader) this.loader.object.visible = this.active;
    this.fallbackGroup.visible = this.active && this.hasFallbackTrucks && !this.trucks.length;
    if (!this.open()) {
      if (this.active) this.fail('The loading bay closed');
      if ((cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < 120 * 120) this.setHud('CARGO SWAP - open 11:00 to 19:00');
      else this.setHud('');
      return;
    }
    if ((cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < 140 * 140) this.updateLoader(dt);
    const p = this.game.player.position;
    const interact = (this.game as any).interact;
    const nearDock = (p.x - SIGN_X) ** 2 + (p.z - SIGN_Z) ** 2 < 49;
    if (!this.active) {
      this.setHud(this.best >= 4 ? 'CARGO SWAP - all 4 banked before' : `CARGO SWAP HEIST - 11:00 to 19:00`);
      if (interact && !this.game.dead && nearDock) {
        interact.offer({ id: 'cargo-swap-start', x: SIGN_X, y: 1, z: SIGN_Z, r: 6, priority: 5, hold: 1, vehicleOk: true, label: `Start cargo swap - ${PAY.heist} dollars for all 4, then get away`, act: () => this.start() });
      }
      return;
    }
    this.timeLeft -= dt;
    this.sealLeft -= dt;
    const cx = BAY_X, cz = BAY_Z[this.loadIdx];
    this.blip.x = cx; this.blip.z = cz; this.blip.color = this.sealLeft < 12 ? '#ff5544' : '#ffd23f';
    this.game.frameBlips.push(this.blip);
    this.ring.set(cx, 0.06, cz, 2 + Math.sin(this.game.time * 4) * 0.3);
    this.ring.setVisible(true);
    this.beam.set(cx, 0, cz, 1.4);
    this.beam.setVisible(true);
    const progress = 1 - Math.max(0, this.sealLeft) / SEAL_TIME;
    this.sealBar.position.set(cx, 3.4 - progress * 2.3, cz);
    this.sealMat.opacity = 0.55 + progress * 0.4;
    this.setHud(`SWAP ${this.swappedCount}/4 - seal in ${Math.max(0, Math.ceil(this.sealLeft))}s - ${Math.max(0, Math.ceil(this.timeLeft))}s left`);
    if (interact && !this.game.dead && (p.x - cx) ** 2 + (p.z - cz) ** 2 < 16) {
      interact.offer({ id: 'cargo-swap-crate', x: cx, y: 1, z: cz, r: 4, priority: 6, hold: 1.2, vehicleOk: true, label: `Swap marked crate - ${PAY.job} dollars`, act: () => this.swap() });
    }
    this.acc += dt;
    if (this.acc >= 1) {
      this.acc = 0;
      this.refreshCrates();
      if (this.sealLeft <= 0) this.onSeal();
    }
    if (this.timeLeft <= 0 && this.active) this.fail('Out of time - the bay locked up');
  }

  busy(): boolean { return this.active || this.getaway.on; }

  debug() {
    return {
      active: this.active,
      visible: this.group.visible,
      swapped: this.swappedCount,
      missed: this.missed,
      load: this.loadIdx,
      timeLeft: Math.max(0, Math.ceil(this.timeLeft)),
      sealLeft: Math.max(0, Math.ceil(this.sealLeft)),
      trucks: this.trucks.length,
      fallback: this.hasFallbackTrucks,
      open: this.open(),
    };
  }

  dispose() {
    this.getaway.dispose();
    this.disposed = true;
    this.clearTrucks();
    this.game.gfx.scene.remove(this.group, this.fallbackGroup);
    for (const g of this.myGeos) g.dispose();
    for (const m of this.myMats) m.dispose();
    this.crates?.dispose();
    this.ring?.remove();
    this.beam?.remove();
    this.hud?.remove();
    delete (this.game as any).cargoSwapHeist;
  }
}

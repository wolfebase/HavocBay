// clearing: 24
/** Stream Stone Carry - weight decides the route. Carry crates across a stream on stepping stones:
 *  the fast line is short but deep, so a heavy crate sinks its stones; the shallow line is a longer
 *  detour that holds any load. Pick at the north rack (09:00-17:00), deliver at the south ring.
 *  4 crates in 4 minutes pays PAY.job; 4 with no stone sunk pays PAY.score; a sunk stone costs PAY.petty. */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge, takeUpTo } from '../core/Wallet';

const CX = 1920, CZ = -1930, NEAR = 300;
const RUN_TIME = 240;
const NORTH_Z = -14, SOUTH_Z = 14; // banks relative to CZ
const _m = new THREE.Matrix4();
const _c = new THREE.Color();

// Fast line (deep, short) then shallow line (offset, safe). Order: entry, exit per line.
const STONES: { x: number; z: number; deep: boolean }[] = [
  { x: CX - 3, z: CZ - 6, deep: true },
  { x: CX - 3, z: CZ + 6, deep: true },
  { x: CX + 7, z: CZ - 6, deep: false },
  { x: CX + 7, z: CZ + 6, deep: false },
];
const WEIGHT_COL = [0x8a6a3a, 0xc9a35a, 0x7a4a2a]; // light, medium, heavy

function boxPart(w: number, h: number, d: number, x: number, y: number, z: number): THREE.BufferGeometry {
  const g = new THREE.BoxGeometry(w, h, d).toNonIndexed(); g.translate(x, y, z); return g;
}

export class StreamStoneCarry implements System {
  static anchor = { x: CX, z: CZ, r: 90 };
  private group = new THREE.Group();
  private stones!: InstBatch;
  private reeds!: InstBatch;
  private carried!: THREE.Mesh;
  private rackCrate!: THREE.Mesh;
  private carriedMat!: THREE.MeshStandardMaterial;
  private rackMat!: THREE.MeshStandardMaterial;
  private pickRing!: ReturnType<typeof inst.add>;
  private dropRing!: ReturnType<typeof inst.add>;
  private waterMat!: THREE.MeshStandardMaterial;
  private geos: THREE.BufferGeometry[] = [];
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 9 };
  private gy = 74.6;
  private disposed = false;

  private running = false;
  private carrying = false;
  private timeLeft = 0;
  private delivered = 0;
  private sinks = 0;
  private weight = 1; // 1 light, 2 medium, 3 heavy
  private sinkAcc = [0, 0, 0, 0];
  private sinkShown = [-1, -1, -1, -1];
  private sunkT = [0, 0, 0, 0];
  private checkAcc = 0;

  constructor(private game: Game) {
    (game as any).streamStoneCarry = this;
    this.group.name = 'stream-stone-carry';
    game.gfx.scene.add(this.group);
    try { const y = game.city.heightAt(CX, CZ); if (Number.isFinite(y)) this.gy = y; } catch { /* flat fallback */ }
    this.build();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
  }

  private build() {
    const gy = this.gy;
    // Banks + stream bed: one merged mesh (two grass banks, dark bed, sandy edges).
    const parts: THREE.BufferGeometry[] = [];
    parts.push(boxPart(34, 0.4, 12, CX, gy - 0.2, CZ + NORTH_Z + 6));
    parts.push(boxPart(34, 0.4, 12, CX, gy - 0.2, CZ + SOUTH_Z - 6));
    parts.push(boxPart(34, 0.4, 13, CX, gy - 0.55, CZ));
    const bed = mergeGeometries(parts, false);
    if (bed) { this.geos.push(bed); const mesh = new THREE.Mesh(bed, mats.std({ color: 0x5d7a3a, roughness: 1 })); mesh.receiveShadow = true; this.group.add(mesh); }
    parts.forEach((g) => g.dispose());

    // Water strip, a little below the banks.
    const wg = new THREE.PlaneGeometry(34, 12.6); wg.rotateX(-Math.PI / 2); wg.translate(CX, gy - 0.28, CZ);
    this.geos.push(wg);
    this.waterMat = mats.unique({ color: 0x2a7fa8, roughness: 0.15, metalness: 0.2, transparent: true, opacity: 0.72 });
    const water = new THREE.Mesh(wg, this.waterMat); this.group.add(water);

    // 4 stepping stones: one inst batch of flattened spheres, sunk by lowering their matrix.
    this.stones = inst.batch('sphere', 4, { owner: this.group, base: new THREE.Matrix4().makeScale(1.7, 0.5, 1.7), color: 0x9a938a });
    for (let i = 0; i < 4; i++) this.placeStone(i);
    // Reeds along both banks: one inst batch of cones.
    this.reeds = inst.batch('cone', 12, { owner: this.group, base: new THREE.Matrix4().makeScale(0.35, 1.3, 0.35), color: 0x4a7a35 });
    for (let i = 0; i < 12; i++) {
      const side = i % 2 === 0 ? NORTH_Z + 2.4 : SOUTH_Z - 2.4;
      _m.makeScale(1, 1, 1); _m.setPosition(CX - 15 + i * 3, gy - 0.1, CZ + side);
      this.reeds.setMatrixAt(i, _m);
    }

    // Carried crate (follows the player) and the next crate waiting on the rack.
    const crateGeo = new THREE.BoxGeometry(0.85, 0.85, 0.85); this.geos.push(crateGeo);
    this.carriedMat = mats.unique({ color: 0xc9a35a, roughness: 0.8 });
    this.carried = new THREE.Mesh(crateGeo, this.carriedMat);
    this.carried.visible = false; this.group.add(this.carried);
    this.rackMat = mats.unique({ color: 0xc9a35a, roughness: 0.8 });
    this.rackCrate = new THREE.Mesh(crateGeo, this.rackMat);
    this.rackCrate.position.set(CX - 8, gy + 0.45, CZ + NORTH_Z + 3); this.group.add(this.rackCrate);

    props.add(this.group, 'gantry', { x: CX - 3, y: gy, z: CZ + NORTH_Z + 1, text: 'STONE CARRY', color: 0x2fd8ff });
    props.add(this.group, 'stall', { x: CX + 9, y: gy, z: CZ + NORTH_Z + 4, rotY: -0.25, text: 'CRATE RACK', color: 0x2f8f5b });
    props.add(this.group, 'lamp', { x: CX - 11, y: gy, z: CZ + SOUTH_Z - 3, color: 0xffd98a });
    props.add(this.group, 'floodlight', { x: CX + 12, y: gy, z: CZ + SOUTH_Z - 3, rotY: -0.6, color: 0xfff2c0 });
    props.add(this.group, 'crates', { x: CX - 12, y: gy, z: CZ + NORTH_Z + 4, rotY: 0.3, color: 0xc9a35a });

    this.pickRing = inst.add('ring', { x: CX - 8, y: gy + 0.06, z: CZ + NORTH_Z + 3, scale: 1.8, color: 0xffd23f, owner: this.group });
    this.dropRing = inst.add('ring', { x: CX + 7, y: gy + 0.06, z: CZ + SOUTH_Z - 3, scale: 1.8, color: 0x3cdc5a, owner: this.group });
  }

  private placeStone(i: number, force = false) {
    const s = STONES[i], shown = Math.round(this.sinkAcc[i] * 10);
    if (!force && shown === this.sinkShown[i]) return;
    this.sinkShown[i] = shown;
    _m.makeScale(1, 1, 1); _m.setPosition(s.x, this.gy - 0.35 - this.sinkAcc[i] * 0.55, s.z);
    this.stones.setMatrixAt(i, _m);
    _c.setHex(this.sunkT[i] > 0 || this.sinkAcc[i] > 0.5 ? 0x4a6a8a : this.sinkAcc[i] > 0.15 ? 0x7a8a8a : 0x9a938a);
    this.stones.setColorAt(i, _c);
  }

  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= 9 && h < 17; }

  start() { this.begin(false); }
  stop() { this.endRun(false); }
  busy(): boolean { return this.running; }

  private begin(chargeEntry: boolean) {
    if (this.running || this.disposed) return;
    if (chargeEntry && !charge(this.game, PAY.petty, 'stream stone carry')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars needed to start`); return;
    }
    this.running = true; this.carrying = false; this.delivered = 0; this.sinks = 0; this.checkAcc = 0;
    this.timeLeft = RUN_TIME;
    for (let i = 0; i < 4; i++) { this.sinkAcc[i] = 0; this.sunkT[i] = 0; this.placeStone(i, true); }
    this.nextCrate();
    this.carried.visible = false;
    this.game.bus.emit('mission', { kind: 'start', id: 'stream-stone-carry', text: 'Carry 4 crates across the stream' });
    this.game.hud.toast('STONE CARRY', 'Pick a crate - heavy ones sink the fast stones');
  }

  private endRun(done: boolean) {
    if (!this.running) { this.carrying = false; this.setHud(''); return; }
    this.running = false; this.carrying = false; this.carried.visible = false; this.rackCrate.visible = false;
    if (!done) this.setHud('');
  }

  private nextCrate() {
    this.weight = [3, 1, 2, 3][this.delivered % 4];
    this.rackCrate.visible = this.running;
    this.rackMat.color.setHex(WEIGHT_COL[this.weight - 1]);
    this.rackCrate.position.y = this.gy + 0.45;
  }

  private pickUp() {
    if (!this.running || this.carrying) return;
    this.carrying = true; this.rackCrate.visible = false; this.carried.visible = true;
    this.carriedMat.color.setHex(WEIGHT_COL[this.weight - 1]);
    this.game.hud.toast(this.weight === 3 ? 'HEAVY CRATE' : this.weight === 1 ? 'LIGHT CRATE' : 'MEDIUM CRATE',
      this.weight === 3 ? 'Fast stones will sink - use the shallow line' : 'Carry it across the stones');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: { x: CX - 8, y: this.gy + 1, z: CZ + NORTH_Z + 3 } });
  }

  private deliver() {
    if (!this.running || !this.carrying) return;
    this.carrying = false; this.carried.visible = false; this.delivered++;
    this.game.hud.toast('CRATE DELIVERED', `${this.delivered}/4 across`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: { x: CX + 7, y: this.gy + 1, z: CZ + SOUTH_Z - 3 } });
    if (this.delivered >= 4) {
      const clean = this.sinks === 0;
      this.game.bus.emit('cash', { amount: clean ? PAY.score : PAY.job, reason: 'stream stone carry' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'stream-stone-carry' });
      this.game.hud.toast(clean ? 'FLAWLESS CROSSING' : 'ALL CRATES ACROSS', `+${clean ? PAY.score : PAY.job} dollars`);
      this.endRun(true);
    } else this.nextCrate();
  }

  /** 10 Hz: a carried load sinks the stone it stands on. Deep stones only; shallow ones hold. */
  private sinkCheck() {
    const p = this.game.player.position;
    for (let i = 0; i < 4; i++) {
      const s = STONES[i];
      if (this.sunkT[i] > 0) { this.sunkT[i] = Math.max(0, this.sunkT[i] - 0.1); if (this.sunkT[i] === 0) this.sinkAcc[i] = 0; this.placeStone(i); continue; }
      if (!this.carrying) { if (this.sinkAcc[i] > 0) { this.sinkAcc[i] = Math.max(0, this.sinkAcc[i] - 0.1); this.placeStone(i); } continue; }
      const dx = p.x - s.x, dz = p.z - s.z;
      if (dx * dx + dz * dz > 2.25) continue; // 1.5 m
      const rate = s.deep ? (this.weight - 1) * 0.45 : (this.weight === 3 ? 0.08 : 0);
      if (rate <= 0) continue;
      this.sinkAcc[i] = Math.min(1, this.sinkAcc[i] + rate * 0.1);
      this.placeStone(i);
      if (this.sinkAcc[i] >= 1) {
        this.sunkT[i] = 3; this.sinks++;
        const lost = takeUpTo(this.game, PAY.petty, 'stone sank');
        this.carrying = false; this.carried.visible = false; this.rackCrate.visible = true;
        this.game.hud.toast('STONE SANK!', lost > 0 ? `-${lost} dollars - crate lost` : 'The crate went under');
        this.game.bus.emit('mission', { kind: 'objective', id: 'stream-stone-carry', text: 'Stone sank - take the shallow line' });
      }
    }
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
    if (!near) { if (this.running) this.setHud(''); return; }
    const d = Math.min(dt, 0.05);
    const p = this.game.player.position;
    const nearPlayer = (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 400;
    const open = this.open();

    if (near && open && !this.running && nearPlayer) this.game.frameBlips.push(this.blip);
    if (!this.running) {
      if (open && !this.game.dead && !this.game.player.vehicle && (p.x - (CX - 3)) ** 2 + (p.z - (CZ + NORTH_Z + 1)) ** 2 < 16) {
        (this.game as any).interact?.offer({ id: 'stream-stone-start', x: CX - 3, y: this.gy + 1, z: CZ + NORTH_Z + 1, r: 4, priority: 3,
          label: `Start stone carry - ${PAY.petty} dollars entry`, act: () => this.begin(true) });
      }
      this.setHud(nearPlayer && !open ? 'STONE CARRY - opens 09:00' : ''); return;
    }

    this.timeLeft -= d;
    if (this.timeLeft <= 0) {
      this.game.bus.emit('mission', { kind: 'fail', id: 'stream-stone-carry' });
      this.game.hud.toast('TIME UP', `${this.delivered}/4 crates across`);
      this.endRun(false); return;
    }

    this.waterMat.opacity = 0.68 + Math.sin(this.game.time * 1.3) * 0.06;
    this.checkAcc += d;
    if (this.checkAcc >= 0.1) { this.checkAcc = 0; this.sinkCheck(); }

    if (this.carrying) {
      this.carried.position.set(p.x, p.y + 1.1, p.z);
      this.carried.rotation.y = this.game.player.facing;
      this.carried.rotation.z = Math.sin(this.game.time * 2.2) * 0.04 * this.weight;
    }

    if (!this.game.dead && !this.game.player.vehicle) {
      if (!this.carrying && (p.x - (CX - 8)) ** 2 + (p.z - (CZ + NORTH_Z + 3)) ** 2 < 16) {
        const name = this.weight === 3 ? 'HEAVY crate' : this.weight === 1 ? 'LIGHT crate' : 'MEDIUM crate';
        (this.game as any).interact?.offer({ id: 'stream-stone-pick', x: CX - 8, y: this.gy + 1, z: CZ + NORTH_Z + 3, r: 4, priority: 3,
          label: `Pick up ${name} - ${this.delivered}/4 delivered`, act: () => this.pickUp() });
      } else if (this.carrying && (p.x - (CX + 7)) ** 2 + (p.z - (CZ + SOUTH_Z - 3)) ** 2 < 16) {
        (this.game as any).interact?.offer({ id: 'stream-stone-drop', x: CX + 7, y: this.gy + 1, z: CZ + SOUTH_Z - 3, r: 4, priority: 3,
          label: `Deliver crate - ${this.delivered}/4`, act: () => this.deliver() });
      }
    }

    const route = this.carrying ? (this.weight === 3 ? ' - SHALLOW LINE (east)' : ' - fast line OK') : '';
    this.setHud(`CRATES ${this.delivered}/4${route} - ${Math.ceil(this.timeLeft)}s left`);
  }

  debug() { return { active: this.running, visible: this.group.visible, delivered: this.delivered, sinks: this.sinks, carrying: this.carrying, weight: this.weight, timeLeft: Math.ceil(this.timeLeft) }; }

  dispose() {
    this.disposed = true;
    this.endRun(false);
    this.game.gfx.scene.remove(this.group);
    for (const g of this.geos) g.dispose();
    this.waterMat?.dispose(); this.carriedMat?.dispose(); this.rackMat?.dispose();
    this.stones?.dispose(); this.reeds?.dispose();
    this.pickRing?.remove(); this.dropRing?.remove();
    this.hud?.remove();
    delete (this.game as any).streamStoneCarry;
  }
}

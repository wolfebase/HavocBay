import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { PAY } from '../systems/Bank';
import { charge, takeUpTo } from '../core/Wallet';

const CX = 1540, CZ = -1904;
const NEAR = 300;
const RUN_TIME = 300;
const CUTS = 9;
const WIRE = new Set([1, 4, 7]);
const WIRE_LIST = [1, 4, 7];
const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _p = new THREE.Vector3();
const _s = new THREE.Vector3();
const _c = new THREE.Color();
const _e = new THREE.Euler();

function cutX(i: number): number { return CX - 5.333 + i * 1.3333; }

export class SawmillHeist implements System {
  static anchor = { x: CX, z: CZ, r: 90 };
  private group = new THREE.Group();
  private crew: CharacterModel[] = [];
  private glints: InstHandle[] = [];
  private wires: InstHandle[] = [];
  private marker!: InstHandle;
  private timbersBatch!: InstBatch;
  private carriage = new THREE.Group();
  private blade: THREE.Mesh | null = null;
  private myGeos: THREE.BufferGeometry[] = [];
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ffb02e', size: 8 };
  private disposed = false;
  private running = false;
  private timeLeft = 0;
  private timbers = 0;
  private selected = 0;
  private pickCd = 0;
  private cutDone = new Array<boolean>(CUTS).fill(false);
  private selDirty = true;

  constructor(private game: Game) {
    (game as any).sawmillHeist = this;
    this.group.name = 'sawmill-heist';
    this.game.gfx.scene.add(this.group);
    this.buildSetDressing();
    this.buildBench();
    this.buildWires();
    this.buildTimbers();
    this.buildCrew();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.refreshSelection();
  }

  private ground(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* fallback */ }
    return 73.3;
  }

  private merged(parts: THREE.BufferGeometry[], mat: THREE.Material, x: number, y: number, z: number): THREE.Mesh | null {
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return null;
    this.myGeos.push(geo);
    const mesh = new THREE.Mesh(geo, mat);
    mesh.position.set(x, y, z);
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
    return mesh;
  }

  private buildSetDressing() {
    const gy = this.ground(CX, CZ);
    props.add(this.group, 'gantry', { x: CX, z: CZ - 9, y: this.ground(CX, CZ - 9), rotY: Math.PI, text: 'SAWMILL\nNIGHT CUT', color: 0xffb02e });
    props.add(this.group, 'crates', { x: CX - 9.5, z: CZ + 6, y: this.ground(CX - 9.5, CZ + 6), rotY: 0.3, color: 0xffb02e });
    props.add(this.group, 'lamp', { x: CX + 8, z: CZ + 6, y: this.ground(CX + 8, CZ + 6), color: 0xffe2a0 });
    props.add(this.group, 'floodlight', { x: CX - 8, z: CZ + 6, y: this.ground(CX - 8, CZ + 6), color: 0xffb02e });
    props.add(this.group, 'neon', { x: CX, y: gy + 4.2, z: CZ - 5.8, text: 'TIMBER', color: 0xff8a2e });
    props.add(this.group, 'barrels', { x: CX + 10, z: CZ + 4, y: this.ground(CX + 10, CZ + 4), rotY: -0.2, color: 0x22b8ff });
  }

  private buildBench() {
    const gy = this.ground(CX, CZ);
    const wood: THREE.BufferGeometry[] = [];
    const top = new THREE.BoxGeometry(13.2, 0.22, 1.7).toNonIndexed(); top.translate(0, 1.0, 0); wood.push(top);
    for (const lx of [-6, -2, 2, 6]) for (const lz of [-0.6, 0.6]) {
      const leg = new THREE.BoxGeometry(0.28, 1.0, 0.28).toNonIndexed(); leg.translate(lx, 0.5, lz); wood.push(leg);
    }
    for (const lx of [-4, 0, 4]) {
      const brace = new THREE.BoxGeometry(0.2, 0.2, 1.5).toNonIndexed(); brace.translate(lx, 0.25, 0); wood.push(brace);
    }
    const log = new THREE.CylinderGeometry(0.55, 0.55, 12, 14).toNonIndexed(); log.rotateZ(Math.PI / 2); log.translate(0, 1.38, 0); wood.push(log);
    const rail = new THREE.BoxGeometry(12.2, 0.08, 0.12).toNonIndexed(); rail.translate(0, 1.96, -0.3); wood.push(rail);
    this.merged(wood, mats.look('wood'), CX, gy, CZ);

    const ends: THREE.BufferGeometry[] = [];
    for (const sx of [-1, 1]) {
      const cap = new THREE.CylinderGeometry(0.57, 0.57, 0.08, 14).toNonIndexed(); cap.rotateZ(Math.PI / 2); cap.translate(sx * 6.02, 1.38, 0); ends.push(cap);
    }
    this.merged(ends, mats.std({ color: 0xd9b47c, roughness: 0.9 }), CX, gy, CZ);

    // Saw carriage: rides along the log to the selected cut point.
    const metal: THREE.BufferGeometry[] = [];
    for (const pz of [-0.85, 0.85]) {
      const post = new THREE.BoxGeometry(0.22, 1.7, 0.22).toNonIndexed(); post.translate(0, 1.7, pz); metal.push(post);
    }
    const bar = new THREE.BoxGeometry(0.24, 0.24, 1.95).toNonIndexed(); bar.translate(0, 2.55, 0); metal.push(bar);
    const motor = new THREE.BoxGeometry(0.5, 0.45, 0.5).toNonIndexed(); motor.translate(0, 2.85, 0); metal.push(motor);
    const geo = mergeGeometries(metal, false);
    metal.forEach((g) => g.dispose());
    if (geo) {
      this.myGeos.push(geo);
      const frame = new THREE.Mesh(geo, mats.std({ color: 0x3a3d42, roughness: 0.4, metalness: 0.8 }));
      frame.castShadow = false;
      this.carriage.add(frame);
    }
    const bladeGeo = new THREE.CylinderGeometry(0.48, 0.48, 0.08, 20).toNonIndexed();
    bladeGeo.rotateZ(Math.PI / 2);
    this.myGeos.push(bladeGeo);
    this.blade = new THREE.Mesh(bladeGeo, mats.std({ color: 0xb8c2cc, roughness: 0.25, metalness: 0.9 }));
    this.blade.position.set(0, 1.35, 0);
    this.blade.castShadow = false;
    this.carriage.add(this.blade);
    this.carriage.position.set(CX, gy, CZ);
    this.group.add(this.carriage);
  }

  private buildWires() {
    const gy = this.ground(CX, CZ);
    for (const i of WIRE) {
      this.wires.push(inst.add('box', { x: cutX(i), y: gy + 2.0, z: CZ, sx: 0.03, sy: 0.03, sz: 1.6, color: 0xff3344, owner: this.group }));
      this.glints.push(inst.add('orb', { x: cutX(i), y: gy + 2.0, z: CZ, scale: 0.095, color: 0xff3344, owner: this.group }));
    }
    this.marker = inst.add('ring', { x: cutX(0), y: gy + 0.08, z: CZ + 2.4, scale: 1.2, color: 0x3cdc5a, owner: this.group });
  }

  private buildTimbers() {
    this.timbersBatch = inst.batch('box', 6, { owner: this.group, base: new THREE.Matrix4().makeScale(1.8, 0.45, 0.8), color: 0x9a6a3a });
    this.timbersBatch.count = 0;
    const gy = this.ground(CX - 8.5, CZ + 3.4);
    for (let i = 0; i < 6; i++) {
      const row = i % 3, layer = Math.floor(i / 3);
      _q.setFromEuler(_e.set(0, (row - 1) * 0.06, 0));
      _m.compose(_p.set(CX - 8.5, gy + 0.25 + layer * 0.5, CZ + 3.4 + row * 1.05), _q, _s.set(1, 1, 1));
      this.timbersBatch.setMatrixAt(i, _m);
      this.timbersBatch.setColorAt(i, _c.setHex(i % 2 ? 0xa87344 : 0x9a6a3a));
    }
  }

  private buildCrew() {
    const spots: { x: number; z: number; ry: number }[] = [
      { x: CX - 4, z: CZ + 2.6, ry: Math.PI },
      { x: CX + 4, z: CZ + 2.6, ry: Math.PI },
    ];
    for (let i = 0; i < 2; i++) {
      const m = new CharacterModel(MODELS[i % 2 ? 'woman' : 'man']);
      m.applyLook(randomLook('worker', i % 2 === 1, () => 0.2 + i * 0.11));
      m.object.position.set(spots[i].x, this.ground(spots[i].x, spots[i].z), spots[i].z);
      m.object.rotation.y = spots[i].ry;
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.group.add(m.object);
      this.crew.push(m);
    }
  }

  private isOpen(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= 20 || h < 2;
  }

  private refreshSelection() {
    this.selDirty = false;
    const x = cutX(this.selected);
    this.carriage.position.x = x;
    const gy = this.ground(CX, CZ);
    this.marker.set(x, gy + 0.08, CZ + 2.4, 1.2);
    this.marker.setColor(this.cutDone[this.selected] ? 0x8a8f96 : WIRE.has(this.selected) ? 0xff3344 : 0x3cdc5a);
  }

  start() {
    if (this.running || this.disposed) return;
    if (!this.isOpen()) { this.game.hud.toast('CLOSED', 'Sawmill Heist runs 20:00 to 02:00'); return; }
    if (this.game.player.vehicle || this.game.dead) return;
    if (!charge(this.game, PAY.petty, 'sawmill heist entry')) { this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars entry`); return; }
    this.running = true;
    this.timeLeft = RUN_TIME;
    this.timbers = 0;
    this.selected = 0;
    this.pickCd = 0;
    this.cutDone.fill(false);
    this.timbersBatch.count = 0;
    this.selDirty = true;
    this.refreshSelection();
    this.game.bus.emit('mission', { kind: 'start', id: 'sawmill-heist', text: 'Cut the log between the wire glints' });
    this.game.hud.toast('SAWMILL HEIST', 'A/D picks a cut - hold E to saw - dodge the red glints');
  }

  stop() {
    if (!this.running) return;
    this.running = false;
    this.setHud('');
  }

  private endRun(ok: boolean, msg: string) {
    if (!this.running) return;
    this.running = false;
    this.game.bus.emit('mission', { kind: ok ? 'pass' : 'fail', id: 'sawmill-heist' });
    this.game.hud.toast(ok ? 'SAWMILL HEIST' : 'SAWMILL HEIST', msg);
    this.setHud('');
  }

  private sawCut() {
    if (!this.running) return;
    if (this.cutDone[this.selected]) { this.game.hud.toast('ALREADY CUT', 'Pick another cut point'); return; }
    if (WIRE.has(this.selected)) {
      this.game.wanted.addHeat(30);
      takeUpTo(this.game, PAY.petty, 'sawmill alarm wire');
      this.game.bus.emit('mission', { kind: 'fail', id: 'sawmill-heist' });
      this.game.hud.toast('ALARM WIRE!', 'Heat up - run over, petty lost');
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.6, position: this.game.player.position });
      this.running = false;
      this.setHud('');
      return;
    }
    this.cutDone[this.selected] = true;
    this.timbers++;
    this.timbersBatch.count = this.timbers;
    this.game.bus.emit('cash', { amount: PAY.petty, reason: 'sawmill timber cut' });
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.6, position: this.game.player.position });
    if (this.timbers === 4) {
      this.game.bus.emit('cash', { amount: PAY.heist, reason: 'sawmill heist four timbers' });
      this.game.hud.toast('FOUR TIMBERS!', `+${PAY.heist} dollars - two more for the clean bonus`);
    } else if (this.timbers >= 6) {
      this.game.bus.emit('cash', { amount: PAY.score, reason: 'sawmill heist all six clean' });
      this.endRun(true, `ALL SIX CLEAN - +${PAY.score} dollars`);
      return;
    } else {
      this.game.hud.toast(`TIMBER ${this.timbers}/6`, `+${PAY.petty} dollars - next cut between glints`);
    }
    this.selDirty = true;
    this.refreshSelection();
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) return;
    this.game.frameBlips.push(this.blip);
    if (dx * dx + dz * dz < 120 * 120) for (const c of this.crew) c.update(d);
    const pulse = 0.095 + 0.02 * Math.sin(this.game.time * 4);
    const gy = this.ground(CX, CZ);
    for (let i = 0; i < this.glints.length; i++) {
      this.glints[i].set(cutX(WIRE_LIST[i]), gy + 2.0, CZ, pulse);
    }
    if (this.selDirty) this.refreshSelection();
    if (this.running) {
      if (this.game.dead || this.game.player.vehicle) { this.stop(); return; }
      this.timeLeft -= d;
      if (this.timeLeft <= 0) { this.endRun(false, `${this.timbers} timbers banked before time ran out`); return; }
      const p = this.game.player.position;
      const nearBench = (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 100;
      if (nearBench) {
        this.pickCd -= d;
        const ax = this.game.input.axis('KeyA', 'KeyD');
        if (Math.abs(ax) > 0.5 && this.pickCd <= 0) {
          this.pickCd = 0.28;
          this.selected = (this.selected + (ax > 0 ? 1 : -1) + CUTS) % CUTS;
          this.selDirty = true;
        }
        if (this.blade && this.game.input.down('KeyE')) this.blade.rotation.x += d * 30;
        const wire = WIRE.has(this.selected);
        const label = this.cutDone[this.selected] ? `Cut ${this.selected + 1} already sawn` :
          wire ? `Cut ${this.selected + 1} - WIRE! Alarm!` : `Saw cut ${this.selected + 1} of ${CUTS} - hold, +${PAY.petty} dollars`;
        (this.game as any).interact?.offer({
          id: 'sawmill-saw', x: cutX(this.selected), y: this.ground(CX, CZ) + 1.5, z: CZ, r: 4.5, priority: 5, hold: 2,
          label, act: () => this.sawCut(),
        });
      }
      this.setHud(`SAWMILL ${this.timbers}/6 timbers - ${WIRE.has(this.selected) ? 'WIRE ' : ''}${Math.ceil(this.timeLeft)}s`);
      return;
    }
    const p = this.game.player.position;
    if (!this.game.player.vehicle && !this.game.dead && this.isOpen() && (p.x - CX) ** 2 + (p.z - (CZ + 3)) ** 2 < 36) {
      (this.game as any).interact?.offer({
        id: 'sawmill-entry', x: CX, y: this.ground(CX, CZ) + 1.5, z: CZ + 3, r: 4, priority: 3,
        label: `Sawmill Heist - ${PAY.petty} dollars entry, 5 minutes`,
        act: () => this.start(),
      });
      this.setHud(`SAWMILL HEIST - 6 timbers, entry ${PAY.petty} dollars`);
    } else {
      this.setHud('');
    }
  }

  busy(): boolean { return this.running; }

  debug() {
    return {
      active: this.running, visible: this.group.visible, timbers: this.timbers,
      selected: this.selected, wire: WIRE.has(this.selected), timeLeft: Math.round(this.timeLeft),
      open: this.isOpen(), cutDone: this.cutDone.slice(),
    };
  }

  dispose() {
    this.disposed = true;
    this.running = false;
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    this.myGeos.length = 0;
    this.timbersBatch?.dispose();
    for (const h of this.glints) h.remove();
    this.glints.length = 0;
    for (const h of this.wires) h.remove();
    this.wires.length = 0;
    this.marker?.remove();
    this.crew.length = 0;
    this.hud?.remove();
    this.hud = null;
    delete (this.game as any).sawmillHeist;
  }
}

// clearing: 24
/**
 * Sandstone Slot - push your luck on the crane.
 * Pay a petty fee, pick a stone stack with A/D (or the stick), hold to lift.
 * Every clean lift banks PAY.petty and adds a stone to the hook; the payout
 * climbs with the load. Bank the load at the crane for PAY.job - a full load
 * of four with no drop pays PAY.score. One lift too many (or a sway-out on
 * the fourth) drops the whole stack and costs PAY.petty. Open 09:00-18:00.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge, takeUpTo } from '../core/Wallet';

const CX = 1471, CZ = -599, NEAR = 300;
const RUN_TIME = 240;
const LIFT_HOLD = 1.0;
const MAX_LOAD = 4;
const STACK_X = [-9, -3, 3, 9];
const STACK_Z = 4.5;
const STONE_COLORS = [0xd8b06a, 0xc99a52, 0xe3c07e, 0xbd8a48];

const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _p = new THREE.Vector3();
const _s = new THREE.Vector3();
const _col = new THREE.Color();
const _up = new THREE.Vector3(0, 1, 0);

function part(geo: THREE.BufferGeometry, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0): THREE.BufferGeometry {
  const g = geo.toNonIndexed();
  if (rx) g.rotateX(rx); if (ry) g.rotateY(ry); if (rz) g.rotateZ(rz);
  g.translate(x, y, z);
  return g;
}
function merged(parts: THREE.BufferGeometry[], mat: THREE.Material): THREE.Mesh | null {
  const geo = mergeGeometries(parts, false);
  parts.forEach((p) => p.dispose());
  if (!geo) return null;
  const mesh = new THREE.Mesh(geo, mat);
  mesh.castShadow = false; mesh.receiveShadow = true;
  mesh.matrixAutoUpdate = false; mesh.updateMatrix();
  return mesh;
}

export class SandstoneSlot implements System {
  static anchor = { x: CX, z: CZ, r: 90 };
  private group = new THREE.Group();
  private hook = new THREE.Group();
  private cable: THREE.Mesh | null = null;
  private stacks!: InstBatch;
  private loadStones!: InstBatch;
  private selRing: InstHandle | null = null;
  private bankRing: InstHandle | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private gy = 43.1;
  private active = false;
  private timeLeft = RUN_TIME;
  private selected = 0;
  private counts = [3, 3, 3, 3];
  private load = 0;
  private lifts = 0;
  private dropped = false;
  private hookX = STACK_X[0];
  private hookY = 6.4; // cable drop from the jib (y 9)
  private anim = 0; // >0 while a lift is running (seconds left)
  private animFrom = 6.4;
  private pendingDrop = false;
  private prevAxis = 0;
  private axisCool = 0;
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 8 };

  constructor(private game: Game) {
    (game as any).sandstoneSlot = this;
    this.group.name = 'sandstone-slot';
    try { const y = game.city.heightAt(CX, CZ); if (Number.isFinite(y)) this.gy = y; } catch { /* fallback */ }
    game.gfx.scene.add(this.group);
    this.build();
    this.stacks = inst.batch('box', 12, { owner: this.group, base: new THREE.Matrix4().makeScale(1.25, 0.68, 1.25) });
    this.loadStones = inst.batch('box', MAX_LOAD, { owner: this.group, base: new THREE.Matrix4().makeScale(1.25, 0.68, 1.25) });
    this.selRing = inst.add('ring', { x: CX + STACK_X[0], y: this.gy + 0.08, z: CZ + STACK_Z, scale: 2.1, color: 0xffd23f, owner: this.group });
    this.bankRing = inst.add('ring', { x: CX, y: this.gy + 0.08, z: CZ + 9.5, scale: 2.4, color: 0x3cdc5a, owner: this.group });
    this.poseStacks();
    this.poseLoad();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    const phone = (game as any).phone;
    if (phone && typeof phone.registerApp === 'function') phone.registerApp({
      key: 'sandstone', name: 'SANDSTONE', glyph: 'S', bg: '#b5762a',
      rows: () => [
        { t: 'Sandstone Slot', s: this.active ? `Load ${this.load}/4 - ${Math.ceil(this.timeLeft)}s left` : this.open() ? `Open 09:00-18:00 - fee ${PAY.petty} dollars` : 'Closed - opens 09:00', c: '#ffd23f' },
        { t: 'Work the crane', s: `${PAY.petty} dollars fee`, act: () => this.tryStart(true) },
      ],
    });
    game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
  }

  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= 9 && h < 18; }
  busy(): boolean { return this.active; }

  private build() {
    this.group.position.set(CX, this.gy, CZ);
    // Pad, painted lanes to each stack, and scattered rocks - one merged mesh.
    const pad: THREE.BufferGeometry[] = [part(new THREE.BoxGeometry(30, 0.22, 24), 0, 0.11, -1)];
    for (const x of STACK_X) pad.push(part(new THREE.BoxGeometry(1.1, 0.05, 5.5), x, 0.24, 2.2));
    for (let i = 0; i < 10; i++) {
      const a = i * 2.4, r = 11 + (i % 3) * 1.6;
      pad.push(part(new THREE.DodecahedronGeometry(0.35 + (i % 3) * 0.12, 0), Math.cos(a) * r, 0.25, Math.sin(a) * r - 1, 0.4 * i, i, 0.2 * i));
    }
    const padMesh = merged(pad, mats.std({ color: 0x9a8a6e, roughness: 0.98 }));
    if (padMesh) this.group.add(padMesh);
    // Crane: base, mast, cab, jib, counter-jib and counterweight - one steel mesh.
    const steel: THREE.BufferGeometry[] = [
      part(new THREE.BoxGeometry(3.4, 0.8, 3.4), 0, 0.4, -2),
      part(new THREE.BoxGeometry(2.6, 0.5, 2.6), 0, 1.05, -2),
      part(new THREE.CylinderGeometry(0.55, 0.7, 8.2, 8), 0, 4.9, -2),
      part(new THREE.BoxGeometry(1.7, 1.5, 1.7), 0, 6.4, -0.9),
      part(new THREE.BoxGeometry(1.9, 0.35, 1.9), 0, 7.25, -0.9),
      part(new THREE.BoxGeometry(22, 0.7, 0.8), 0, 9.1, -2),
      part(new THREE.BoxGeometry(3.2, 1.2, 1.4), -11.6, 8.3, -2),
      part(new THREE.BoxGeometry(0.3, 1.6, 0.3), -8.5, 8.4, -2),
      part(new THREE.BoxGeometry(0.3, 1.6, 0.3), 8.5, 8.4, -2),
    ];
    const steelMesh = merged(steel, mats.std({ color: 0x3f6b4f, roughness: 0.5, metalness: 0.45 }));
    if (steelMesh) this.group.add(steelMesh);
    const accent = merged([
      part(new THREE.BoxGeometry(22.2, 0.18, 0.9), 0, 9.55, -2),
      part(new THREE.BoxGeometry(1.75, 0.9, 1.75), 0, 6.4, -0.15),
      part(new THREE.CylinderGeometry(0.2, 0.2, 1.2, 6), 0, 9.6, -2),
    ], mats.basic({ color: 0xffc93c }));
    if (accent) this.group.add(accent);
    // Hook trolley: cable + block, hangs from the jib and slides to the stack.
    this.hook.position.set(STACK_X[0], 9, STACK_Z);
    const cableGeo = new THREE.CylinderGeometry(0.045, 0.045, 1, 6);
    this.cable = new THREE.Mesh(cableGeo, mats.std({ color: 0x22262b, roughness: 0.4, metalness: 0.8 }));
    this.cable.castShadow = false; this.cable.matrixAutoUpdate = false;
    this.hook.add(this.cable);
    const block = merged([
      part(new THREE.BoxGeometry(0.55, 0.8, 0.35), 0, 0, 0),
      part(new THREE.BoxGeometry(0.8, 0.16, 0.5), 0, -0.45, 0),
    ], mats.std({ color: 0xd84a2a, roughness: 0.45, metalness: 0.4 }));
    if (block) this.hook.add(block);
    this.group.add(this.hook);
    // Dressing: stall (start + lift), gantry, lamp and floodlight.
    props.add(this.group, 'stall', { x: -14, z: -11, rotY: 0, text: 'SANDSTONE\nSLOT', color: 0xd8a03c });
    props.add(this.group, 'gantry', { x: 0, z: -13.5, rotY: 0, text: 'SANDSTONE SLOT', color: 0xd8a03c });
    props.add(this.group, 'lamp', { x: -13, z: -9 });
    props.add(this.group, 'floodlight', { x: 13, z: 10, rotY: 2.6 });
    props.add(this.group, 'crates', { x: -13.5, z: 12, rotY: 0.3 });
    props.add(this.group, 'barrels', { x: 13.5, z: -9, rotY: 0.5, color: 0xd8a03c });
  }

  private poseStacks() {
    let idx = 0;
    for (let s = 0; s < 4; s++) {
      for (let k = 0; k < this.counts[s]; k++) {
        _q.setFromAxisAngle(_up, 0.12 * (k - 1));
        _m.compose(_p.set(CX + STACK_X[s], this.gy + 0.36 + k * 0.72, CZ + STACK_Z), _q, _s.set(1, 1, 1));
        this.stacks.setMatrixAt(idx, _m);
        this.stacks.setColorAt(idx, _col.setHex(STONE_COLORS[s]));
        idx++;
      }
    }
    for (; idx < 12; idx++) { _m.makeScale(0.001, 0.001, 0.001); _m.setPosition(0, -10, 0); this.stacks.setMatrixAt(idx, _m); }
  }

  private poseLoad() {
    for (let i = 0; i < MAX_LOAD; i++) {
      if (i < this.load) {
        _m.compose(_p.set(CX + this.hookX, this.gy + 9 - this.hookY - 0.55 - i * 0.72, CZ + STACK_Z), _q.identity(), _s.set(1, 1, 1));
        this.loadStones.setMatrixAt(i, _m);
        this.loadStones.setColorAt(i, _col.setHex(STONE_COLORS[this.selected]));
      } else {
        _m.makeScale(0.001, 0.001, 0.001); _m.setPosition(0, -10, 0);
        this.loadStones.setMatrixAt(i, _m);
      }
    }
    if (this.cable) {
      this.cable.scale.set(1, this.hookY, 1);
      this.cable.position.set(0, -this.hookY / 2 - 0.4, 0);
      this.cable.updateMatrix();
    }
    this.hook.position.set(this.hookX, 9, STACK_Z);
  }

  start() { this.tryStart(false); } // on-air test calls this with no arguments
  private tryStart(chargeIt: boolean) {
    if (this.active || this.disposed) return;
    if (chargeIt) {
      if (!this.open()) { this.game.hud.toast('SANDSTONE CLOSED', 'Opens 09:00 - come back in the day'); return; }
      if (!charge(this.game, PAY.petty, 'sandstone slot fee')) { this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars fee needed`); return; }
    }
    this.active = true; this.timeLeft = RUN_TIME;
    this.selected = 0; this.load = 0; this.lifts = 0; this.dropped = false;
    this.counts = [3, 3, 3, 3]; this.anim = 0; this.prevAxis = 0; this.axisCool = 0;
    this.poseStacks(); this.poseLoad();
    this.game.bus.emit('mission', { kind: 'start', id: 'sandstone-slot', text: 'Lift stones onto the hook - bank before it drops' });
    this.game.hud.toast('SANDSTONE SLOT', 'Pick a stack, hold to lift - bank the load before it drops');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.4, position: _p.set(CX, this.gy + 2, CZ) });
  }

  stop() {
    if (!this.active) return;
    this.active = false; this.anim = 0; this.load = 0;
    this.poseLoad();
    this.setHud('');
  }

  private dropLoad(reason: string) {
    this.dropped = true; this.load = 0; this.anim = 0;
    const lost = takeUpTo(this.game, PAY.petty, 'sandstone drop');
    this.game.hud.toast('STACK DROPPED!', lost > 0 ? `-${lost} dollars - ${reason}` : reason);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_002.ogg', { volume: 0.5, position: _p.set(CX, this.gy + 2, CZ) });
    this.poseLoad();
  }

  private lift() {
    if (!this.active || this.anim > 0) return;
    if (this.load >= MAX_LOAD) { this.dropLoad('One lift past the limit - the whole stack went down'); return; }
    if (this.counts[this.selected] <= 0) { this.game.hud.toast('STACK EMPTY', 'Pick another stack with A/D'); return; }
    // The fourth stone sways: a gamble, not a guarantee.
    if (this.load === MAX_LOAD - 1 && Math.random() < 0.4) { this.dropLoad('The fourth stone swayed out - load lost'); return; }
    this.anim = 0.9; this.animFrom = this.hookY;
    this.pendingDrop = false;
  }

  private finishLift() {
    this.counts[this.selected]--;
    if (this.counts[this.selected] <= 0) { this.counts[this.selected] = 3; this.game.hud.toast('STACK RESTOCKED', 'Fresh sandstone on the stack'); }
    this.load++; this.lifts++;
    this.game.bus.emit('cash', { amount: PAY.petty, reason: 'sandstone lift' });
    this.game.hud.toast(`STONE ${this.load}/4 ON THE HOOK`, `+${PAY.petty} dollars - ${this.load >= MAX_LOAD ? 'full load! Bank it for the big payout' : 'lift one more or bank'}`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.45, position: _p.set(CX, this.gy + 2, CZ) });
    this.poseStacks(); this.poseLoad();
  }

  private bank() {
    if (!this.active || this.load <= 0 || this.anim > 0) return;
    const full = this.load >= MAX_LOAD && !this.dropped;
    const pay = full ? PAY.score : PAY.job;
    this.game.bus.emit('cash', { amount: pay, reason: full ? 'sandstone flawless load' : 'sandstone load banked' });
    this.game.hud.toast(full ? 'FLAWLESS LOAD!' : 'LOAD BANKED!', `+${pay} dollars - ${this.lifts} lift${this.lifts === 1 ? '' : 's'} this run`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: _p.set(CX, this.gy + 2, CZ) });
    this.load = 0; this.lifts = 0; this.dropped = false;
    this.poseLoad();
    if (this.timeLeft <= 0) this.finishRun();
  }

  private finishRun() {
    this.active = false; this.anim = 0; this.load = 0;
    this.poseLoad();
    this.game.bus.emit('mission', { kind: 'fail', id: 'sandstone-slot' });
    this.game.hud.toast('SHIFT OVER', 'Work the crane again at the stall');
    this.setHud('');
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
    if (!near) { this.setHud(''); return; }
    const d = Math.min(dt, 0.05);
    // A/D (keyboard or stick) picks a stack, once per press.
    this.axisCool -= d;
    const ax = this.game.input.axis('KeyA', 'KeyD');
    if (this.active && ax !== 0 && ax !== this.prevAxis && this.axisCool <= 0) {
      this.selected = ax > 0 ? Math.min(3, this.selected + 1) : Math.max(0, this.selected - 1);
      this.axisCool = 0.3;
    }
    this.prevAxis = ax;
    // Hook travels to the selected stack, then the lift animation plays.
    const targetX = STACK_X[this.selected];
    if (Math.abs(this.hookX - targetX) > 0.02 && this.anim <= 0) this.hookX += Math.sign(targetX - this.hookX) * Math.min(Math.abs(targetX - this.hookX), d * 9);
    if (this.anim > 0) {
      this.anim -= d;
      const t = 1 - Math.max(0, this.anim) / 0.9; // 0..1 through the lift
      const sway = Math.sin(t * Math.PI) * (0.08 + this.load * 0.05);
      this.hookY = this.animFrom + Math.sin(t * Math.PI) * 3.9 + sway;
      if (this.anim <= 0) { this.hookY = 6.4; this.finishLift(); }
    }
    this.hook.rotation.z = this.active ? Math.sin(this.game.time * 1.4) * (0.015 + this.load * 0.02) : Math.sin(this.game.time * 0.7) * 0.01;
    this.poseLoad();
    if (this.selRing) this.selRing.set(CX + STACK_X[this.selected], this.gy + 0.08, CZ + STACK_Z, this.active ? 2.1 + Math.sin(this.game.time * 4) * 0.15 : 2.1);
    if (this.bankRing) this.bankRing.setVisible(this.active && this.load > 0);
    if (this.active) {
      this.timeLeft -= d;
      if (this.timeLeft <= 0) { this.finishRun(); }
    }
    if (!this.game.dead && !this.game.player.vehicle) {
      const p = this.game.player.position;
      const inter = (this.game as any).interact;
      if (!this.active) {
        if (this.open() && (p.x - CX) ** 2 + (p.z - (CZ - 11)) ** 2 < 49) inter?.offer({
          id: 'sandstone-start', x: CX, y: this.gy + 1, z: CZ - 11, r: 7, priority: 3,
          label: `Work the crane - ${PAY.petty} dollars fee`,
          act: () => this.tryStart(true),
        });
      } else {
        if ((p.x - CX) ** 2 + (p.z - (CZ - 11)) ** 2 < 49) inter?.offer({
          id: 'sandstone-lift', x: CX, y: this.gy + 1, z: CZ - 11, r: 7, priority: 5, hold: LIFT_HOLD,
          label: this.load >= MAX_LOAD ? 'Hold to lift - one more drops it all!' : `Hold to lift stack ${this.selected + 1} (load ${this.load}/4)`,
          act: () => this.lift(),
        });
        if (this.load > 0 && (p.x - CX) ** 2 + (p.z - (CZ + 9.5)) ** 2 < 36) inter?.offer({
          id: 'sandstone-bank', x: CX, y: this.gy + 1, z: CZ + 9.5, r: 6, priority: 6,
          label: this.load >= MAX_LOAD ? `Bank full load - ${PAY.score} dollars` : `Bank load (${this.load}/4) - ${PAY.job} dollars`,
          act: () => this.bank(),
        });
      }
    }
    this.game.frameBlips.push(this.blip);
    if (this.active) {
      const secs = Math.max(0, Math.ceil(this.timeLeft));
      const clock = `${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')}`;
      this.setHud(`LOAD ${this.load}/4 - stack ${this.selected + 1} - bank for ${this.load >= MAX_LOAD ? PAY.score : PAY.job} dollars - ${clock}`);
    } else this.setHud('');
  }

  debug() {
    return { active: this.active, visible: this.group.visible, load: this.load, lifts: this.lifts, selected: this.selected, counts: [...this.counts], dropped: this.dropped, timeLeft: Math.max(0, Math.round(this.timeLeft)), open: this.open() };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.stacks?.dispose();
    this.loadStones?.dispose();
    this.selRing?.remove();
    this.bankRing?.remove();
    this.hud?.remove();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh && m.geometry && !(m.geometry.userData as any).shared) m.geometry.dispose(); });
    delete (this.game as any).sandstoneSlot;
  }
}

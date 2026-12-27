import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge, takeUpTo } from '../core/Wallet';
import { keyHint } from '../ui/KeyHint';
import { BeltGround } from '../world/BeltGround';

const CX = -424, CZ = -568; // open ground: 26 m east of street x=-492, 28 m west of street x=-410
const NEAR = 300;
const RUN_S = 240;
const GATE_Z = CZ - 6;
const HOLD = 1.2, HOLD_FLOOD = 2.4;

type Move = 'N' | 'S' | 'E' | 'W';
const MOVES: Move[] = ['N', 'S', 'E', 'W'];
const YAW: Record<Move, number> = { N: Math.PI, S: 0, E: Math.PI / 2, W: -Math.PI / 2 };

const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _e = new THREE.Euler();
const _v = new THREE.Vector3();
const _s = new THREE.Vector3();
const _c = new THREE.Color();

export class GateMemoryRun implements System {
  static anchor = { x: CX, z: CZ, r: 90 };
  static spot = [-416, 2, -547, -419, 2, -572];

  private belt: BeltGround | null = null;
  private idea: THREE.Mesh | null = null;
  private group = new THREE.Group();
  private gates: InstBatch;
  private arrows: InstBatch;
  private floodDisc: InstBatch;
  private waterMat = mats.uniqueBasic({ color: 0x2fa8c8, transparent: true, opacity: 0.85 });
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip = { x: CX, z: CZ, color: '#35e0ff', size: 8 };
  private disposed = false;
  private geos: THREE.BufferGeometry[] = [];
  private running = false;
  private idx = 0;
  private tLeft = 0;
  private memory: Move | null = null;
  private decoy: Move[] = [];
  private flooded = new Array(5).fill(false);
  private floods = 0;
  private pending: Move | null = null;
  private dirty = true;
  private lastFlash = 0;

  constructor(private game: Game) {
    (game as any).gateMemoryRun = this;
    this.group.name = 'gate-memory-run';
    this.game.gfx.scene.add(this.group);
    this.build();
    this.gates = inst.batch('hoop', 5, { owner: this.group, base: new THREE.Matrix4().makeScale(3.4, 3.4, 3.4) });
    this.arrows = inst.batch('arrow', 5, { owner: this.group, base: new THREE.Matrix4().makeScale(1.6, 1.6, 1.6) });
    this.floodDisc = inst.batch('disc', 5, { owner: this.group, base: new THREE.Matrix4().makeScale(4.5, 4.5, 4.5) });
    this.refreshGates();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#9fe8ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    this.buildKnot();
    this.belt = new BeltGround(game.gfx.scene, { name: 'MEMORY GATES', x0: -466, x1: -373, z0: -587, z1: -558, hole: [-466, -382, -585.5, -578.5], gate: ['s', -419.5], path: [[-419.5, -505.6]], floor: 'gravel', edge: 'hedge', trees: [[-369, -585], [-470, -560], [-470, -572], [-369, -572]], tree: 'round', people: [[-421, -560, 3], [-418, -560, -1.6], [-427, -559, 2.6], [-412, -559, -1.6]] });
  }

  /** A big knot in a thick rope between two short posts, 1.2 m high, at (-426, -562). One merged mesh. */
  private buildKnot() {
    const parts: THREE.BufferGeometry[] = [];
    const c = new THREE.Color();
    const part = (g: THREE.BufferGeometry, hex: number, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0) => {
      const o = g.index ? g.toNonIndexed() : g; if (o !== g) g.dispose();
      o.deleteAttribute('uv');
      if (rx) o.rotateX(rx); if (ry) o.rotateY(ry); if (rz) o.rotateZ(rz); o.translate(x, y, z);
      const n = o.attributes.position.count, a = new Float32Array(n * 3); c.setHex(hex);
      for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
      o.setAttribute('color', new THREE.BufferAttribute(a, 3)); parts.push(o);
    };
    let gy = 0; try { const y = this.game.city.heightAt(-426, -562); if (Number.isFinite(y)) gy = y; } catch { /* flat fallback */ }
    const WOOD = 0x6b4a33, ROPE = 0xc8b48a, ROPE_D = 0xa8936a;
    for (const dx of [-0.7, 0.7]) {
      part(new THREE.CylinderGeometry(0.09, 0.11, 1.2, 8), WOOD, -426 + dx, gy + 0.6, -562);
      part(new THREE.BoxGeometry(0.3, 0.08, 0.3), WOOD, -426 + dx, gy + 0.04, -562);
    }
    part(new THREE.CylinderGeometry(0.07, 0.07, 1.4, 8), ROPE, -426, gy + 1.12, -562, 0, 0, Math.PI / 2);
    part(new THREE.TorusKnotGeometry(0.3, 0.09, 64, 8), ROPE, -426, gy + 1.12, -562);
    part(new THREE.TorusGeometry(0.28, 0.07, 8, 20), ROPE_D, -426.35, gy + 0.72, -562, 0.4, 0, 0.3);
    part(new THREE.TorusGeometry(0.28, 0.07, 8, 20), ROPE_D, -425.65, gy + 0.72, -562, -0.4, 0, -0.3);
    part(new THREE.CylinderGeometry(0.06, 0.06, 0.5, 8), ROPE, -426, gy + 0.55, -562);
    const geo = mergeGeometries(parts, false); parts.forEach((g) => g.dispose()); if (!geo) return;
    this.idea = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.9 }));
    this.idea.name = 'memory-gates-knot'; this.idea.castShadow = false;
    this.game.gfx.scene.add(this.idea);
  }

  private gateX(i: number) { return CX - 32 + i * 16; }

  private build() {
    const parts: THREE.BufferGeometry[] = [];
    const bank = (z: number) => {
      const g = new THREE.BoxGeometry(84, 0.7, 1.2).toNonIndexed();
      g.translate(CX, 0.35, z);
      parts.push(g);
    };
    bank(CZ - 17.6); bank(CZ - 10.4);
    const walk = new THREE.BoxGeometry(84, 0.18, 7).toNonIndexed();
    walk.translate(CX, 0.09, CZ - 14);
    parts.push(walk);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      this.geos.push(geo);
      const mesh = new THREE.Mesh(geo, mats.std({ color: 0x8d949b, roughness: 0.9 }));
      mesh.receiveShadow = true; mesh.castShadow = false;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    const water = new THREE.Mesh(new THREE.PlaneGeometry(84, 6).rotateX(-Math.PI / 2), this.waterMat);
    water.position.set(CX, 0.22, CZ - 14);
    water.matrixAutoUpdate = false; water.updateMatrix();
    this.geos.push(water.geometry);
    this.group.add(water);
    props.add(this.group, 'gantry', { x: CX - 8, z: CZ - 18, rotY: 0, text: 'GATE MEMORY', color: 0x35e0ff });
    props.add(this.group, 'stall', { x: CX - 24, z: CZ - 12, rotY: 0.5, text: 'GATE RUN', color: 0x35e0ff });
    props.add(this.group, 'lamp', { x: CX - 38, z: CZ - 12 });
    props.add(this.group, 'lamp', { x: CX + 46, z: CZ - 12 });
    props.add(this.group, 'floodlight', { x: CX + 22, z: CZ - 16, rotY: -0.6 });
    props.add(this.group, 'crates', { x: CX + 24, z: CZ + 3, rotY: 0.3 });
    props.add(this.group, 'barrels', { x: CX - 30, z: CZ + 3, rotY: 0.4 });
  }

  private refreshGates() {
    this.dirty = false;
    for (let i = 0; i < 5; i++) {
      const x = this.gateX(i);
      _e.set(0, 0, 0); _q.setFromEuler(_e); _s.set(1, 1, 1);
      _m.compose(_v.set(x, 1.7, GATE_Z), _q, _s);
      this.gates.setMatrixAt(i, _m);
      const move = i < this.idx ? 'N' : this.decoy[i] ?? 'N';
      _e.set(0, YAW[move], 0); _q.setFromEuler(_e);
      _m.compose(_v.set(x, 0.35, GATE_Z + 3.2), _q, _s);
      this.arrows.setMatrixAt(i, _m);
      const flooded = this.flooded[i];
      _e.set(0, 0, 0); _q.setFromEuler(_e);
      _m.compose(_v.set(x, 0.12, GATE_Z), _q, _s);
      this.floodDisc.setMatrixAt(i, _m);
      this.floodDisc.handles[i]?.setVisible(flooded);
      const col = i < this.idx ? 0x3cdc5a : flooded ? 0x35a8ff : i === this.idx && this.running ? 0xffd23f : 0x6b7680;
      this.gates.setColorAt(i, _c.setHex(col));
      this.arrows.setColorAt(i, _c.setHex(i < this.idx ? 0x3cdc5a : flooded ? 0x35a8ff : i === this.idx && this.running ? 0xffd23f : 0x8a94a0));
    }
  }

  private isOpen() {
    const h = this.game.gfx.timeOfDay;
    return h >= 10 && h < 18;
  }

  private start() {
    if (this.running || !this.isOpen()) return;
    if (!charge(this.game, PAY.petty, 'gate memory run entry')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars needed`);
      return;
    }
    this.running = true;
    this.idx = 0;
    this.tLeft = RUN_S;
    this.memory = null;
    this.floods = 0;
    this.flooded.fill(false);
    this.decoy = [];
    for (let i = 0; i < 5; i++) this.decoy.push(MOVES[(Math.random() * 4) | 0]);
    this.dirty = true;
    this.game.bus.emit('mission', { kind: 'start', id: 'gate-memory-run', text: 'Work all 5 gates - remember your first move' });
    this.game.hud.toast('GATE MEMORY RUN', 'Gate 1: pick any direction, the gates remember it');
    this.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg');
  }

  private workGate() {
    if (!this.running) return;
    if (!this.pending) {
      const s = Math.sin(this.game.player.facing), c = Math.cos(this.game.player.facing);
      this.pending = Math.abs(s) > Math.abs(c) ? (s > 0 ? 'E' : 'W') : c > 0 ? 'S' : 'N';
      this.game.hud.toast('NO DIRECTION HELD', `Your facing counted as ${this.pending} - hold a direction next time`);
    }
    const move = this.pending;
    this.pending = null;
    if (this.idx === 0) {
      this.memory = move;
      this.openGate(`GATE 1 OPEN - you went ${move}. Repeat ${move} at every gate!`);
    } else if (move === this.memory) {
      this.openGate(`GATE ${this.idx + 1} OPEN - remembered ${move}`);
    } else {
      this.wrongGate(move);
    }
  }

  private openGate(msg: string) {
    this.game.bus.emit('cash', { amount: PAY.petty, reason: 'gate memory gate' });
    this.game.hud.toast(msg, `+${PAY.petty} dollars`);
    this.play('/assets/audio/kenney-interface-sounds/confirmation_002.ogg');
    this.idx++;
    this.dirty = true;
    if (this.idx >= 5) this.finish(true);
  }

  private wrongGate(move: Move) {
    const lost = takeUpTo(this.game, PAY.petty, 'wrong gate move');
    this.floods++;
    const next = Math.min(this.idx + 1, 4);
    this.flooded[next] = true;
    this.dirty = true;
    this.game.hud.toast(`WRONG GATE - you went ${move}`, lost ? `-${lost} dollars, gate ${next + 1} floods` : 'Gate floods');
    this.game.wanted?.addHeat?.(12);
    this.play('/assets/audio/kenney-interface-sounds/error_001.ogg');
  }

  private finish(done: boolean) {
    this.running = false;
    this.dirty = true;
    if (done) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'gate memory run complete' });
      let extra = '';
      if (this.floods === 0) {
        this.game.bus.emit('cash', { amount: PAY.score, reason: 'gate memory flawless run' });
        extra = ` +${PAY.score} dollars flawless`;
      }
      this.game.hud.toast('ALL 5 GATES OPEN', `+${PAY.job} dollars${extra}`);
      this.game.bus.emit('mission', { kind: 'pass', id: 'gate-memory-run' });
    } else {
      this.game.hud.toast('TIME UP', 'The gates reset - try again');
      this.game.bus.emit('mission', { kind: 'fail', id: 'gate-memory-run' });
    }
    this.setHud('');
  }

  stop() { if (this.running) this.finish(false); }

  private play(path: string) {
    (this.game as any).audio?.play(path, { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  busy(): boolean { return this.running; }

  update(dt: number) {
    this.belt?.tick(this.game);
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { this.setHud(''); return; }
    const d = Math.min(dt, 0.05);
    const p = this.game.player.position;
    const onFoot = !this.game.player.vehicle && !this.game.dead;
    const interact = (this.game as any).interact;
    if (this.dirty) this.refreshGates();
    if (this.running) {
      this.tLeft -= d;
      if (this.tLeft <= 0) { this.finish(false); return; }
      const gx = this.gateX(this.idx);
      const dist2 = (p.x - gx) ** 2 + (p.z - GATE_Z) ** 2;
      if (onFoot && dist2 < 20.25) {
        const fwd = this.game.input.axis('KeyS', 'KeyW') || this.game.input.axis('ArrowDown', 'ArrowUp');
        const str = this.game.input.axis('KeyA', 'KeyD') || this.game.input.axis('ArrowLeft', 'ArrowRight');
        if (this.game.input.down('KeyE') && (fwd !== 0 || str !== 0)) {
          this.pending = fwd > 0 ? 'N' : fwd < 0 ? 'S' : str > 0 ? 'E' : 'W';
        }
        interact?.offer({
          id: `gate-memory-run-gate-${this.idx}`, x: gx, y: 1, z: GATE_Z, r: 4.5, priority: 7,
          hold: this.flooded[this.idx] ? HOLD_FLOOD : HOLD,
          label: this.idx === 0 ? `Gate 1 - ${keyHint('E', true)} + pick a direction` : `Gate ${this.idx + 1} - ${keyHint('E', true)} + repeat your move`,
          act: () => this.workGate(),
        });
        this.blip.x = gx; this.blip.z = GATE_Z;
        this.game.frameBlips.push(this.blip);
      }
      const mem = this.memory ? `remember ${this.memory}` : 'pick your move';
      this.setHud(`Gate ${this.idx + 1}/5 - ${Math.ceil(this.tLeft / 60)}:${String(Math.ceil(this.tLeft % 60)).padStart(2, '0')} left - ${mem}`);
    } else if (onFoot && (p.x - (CX - 24)) ** 2 + (p.z - (CZ - 12)) ** 2 < 49) {
      this.setHud(this.isOpen() ? `Gate Memory Run - entry ${PAY.petty} dollars, 4 minutes` : 'Gate Memory Run - open 10:00-18:00');
      if (this.isOpen()) {
        interact?.offer({
          id: 'gate-memory-run-stall', x: CX - 24, y: 1, z: CZ - 12, r: 5, priority: 3,
          label: `Start Gate Memory Run - ${PAY.petty} dollars`,
          act: () => this.start(),
        });
      }
      this.game.frameBlips.push(this.blip);
    } else {
      this.setHud('');
    }
  }

  debug() {
    return { active: this.running, visible: this.group.visible, gate: this.idx, floods: this.floods, memory: this.memory, timeLeft: Math.max(0, Math.round(this.tLeft)), open: this.isOpen() };
  }

  dispose() {
    this.belt?.dispose(); this.belt = null;
    this.idea?.removeFromParent(); this.idea?.geometry.dispose(); this.idea = null;
    this.disposed = true;
    this.running = false;
    this.setHud('');
    this.hud?.remove();
    this.gates.dispose();
    this.arrows.dispose();
    this.floodDisc.dispose();
    this.game.gfx.scene.remove(this.group);
    for (const g of this.geos) g.dispose();
    this.waterMat.dispose();
    delete (this.game as any).gateMemoryRun;
  }
}

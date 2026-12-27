// clearing: 32
/**
 * S2596 - Domino Relay: set the line, knock once, pray for no gaps.
 * Place 12 dominoes in a line, one knock must topple all of them: a gap or a
 * crooked domino breaks the chain however fast you run. Stand on the line to
 * place straight. Flat forest plot at (-100, -1850), ground y 70.8, open
 * 10:00-18:00. Entry PAY.petty, 5 minutes: 12 toppled pays PAY.job, 12 with
 * no crooked domino pays PAY.score; a broken chain costs PAY.petty.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge, takeUpTo } from '../core/Wallet';

const CX = -100, CZ = -1850, GY = 70.8, NEAR = 300, RUN_TIME = 300;
const N = 12, SPACING = 1.6, STRAIGHT = 0.35, BREAK_OFF = 0.55;
const STALL_X = -13, STALL_Z = 16;
const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _e = new THREE.Euler();
const _p = new THREE.Vector3();
const _s = new THREE.Vector3();
const _col = new THREE.Color();

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.attributes.position.count, arr = new Float32Array(n * 3), c = new THREE.Color(hex);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return g;
}
function part(list: THREE.BufferGeometry[], g: THREE.BufferGeometry, hex: number, x: number, y: number, z: number, sx = 1, sy = 1, sz = 1, rx = 0, ry = 0, rz = 0): void {
  const gg = g.toNonIndexed();
  if (rx) gg.rotateX(rx); if (ry) gg.rotateY(ry); if (rz) gg.rotateZ(rz);
  gg.scale(sx, sy, sz); gg.translate(x, y, z);
  list.push(tint(gg, hex));
}

export class DominoRelay implements System {
  static anchor = { x: CX, z: CZ, r: 90 };
  private group = new THREE.Group();
  private doms!: InstBatch;
  private slots!: InstBatch;
  private knockRing!: InstHandle;
  private padMesh: THREE.Mesh | null = null;
  private disposed = false;
  private running = false;
  private phase: 'place' | 'falling' | 'settling' = 'place';
  private placed = 0;
  private toppled = 0;
  private timeLeft = 0;
  private offsets: number[] = [];
  private fallAngle: number[] = [];
  private fallTimer = 0;
  private chainAcc = 0;
  private settleT = 0;
  private lastSlotCol = -1;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 9 };

  constructor(private game: Game) {
    (game as any).dominoRelay = this;
    this.group.name = 'domino-relay';
    this.group.position.set(CX, GY, CZ);
    this.game.gfx.scene.add(this.group);
    this.offsets = new Array(N).fill(0);
    this.fallAngle = new Array(N).fill(0);
    this.build();
    this.doms = inst.batch('box', N, { owner: this.group, base: new THREE.Matrix4().makeScale(0.5, 0.9, 0.18), color: 0xffd23f });
    this.slots = inst.batch('ringThin', N, { owner: this.group, base: new THREE.Matrix4().makeScale(0.55, 1, 0.55), color: 0xffd23f });
    this.knockRing = inst.add('ring', { x: CX - (N - 1) * SPACING / 2, y: GY + 0.06, z: CZ, scale: 1.1, color: 0xff8844, owner: this.group });
    this.showLine(true);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffe28a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'domino', name: 'DOMINO RELAY', glyph: 'D', bg: '#c0392b',
        rows: () => [
          { t: 'Domino Relay', s: this.running ? `${this.placed}/12 placed - ${Math.ceil(this.timeLeft)}s left` : this.open() ? `Open 10:00-18:00 - entry ${PAY.petty} dollars` : 'Closed - opens 10:00', c: '#ffd23f' },
          { t: 'Start placing', s: `12 toppled pays ${PAY.job} dollars, no gap pays ${PAY.score} dollars`, act: () => this.start() },
        ],
      });
    } catch { /* phone optional */ }
    game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
  }

  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= 10 && h < 18; }
  busy(): boolean { return this.running; }
  private slotX(i: number): number { return -(N - 1) * SPACING / 2 + i * SPACING; }

  private build() {
    const parts: THREE.BufferGeometry[] = [];
    part(parts, new THREE.BoxGeometry(24, 0.22, 3.4), 0x9a7c52, 0, 0.11, 0);
    part(parts, new THREE.BoxGeometry(24, 0.1, 0.5), 0xd8c48a, 0, 0.24, -1.5);
    part(parts, new THREE.BoxGeometry(24, 0.1, 0.5), 0xd8c48a, 0, 0.24, 1.5);
    for (let i = 0; i < N; i++) part(parts, new THREE.BoxGeometry(0.12, 0.06, 2.6), 0x6b4f2e, this.slotX(i), 0.25, 0);
    part(parts, new THREE.BoxGeometry(1.6, 1.1, 1.6), 0x5a4630, -13.5, 0.55, 6.5);
    part(parts, new THREE.CylinderGeometry(0.06, 0.06, 1.2, 8), 0x8a8f96, -13.5, 1.6, 6.5, 1, 1, 1, 0, 0, 0);
    const geo = mergeGeometries(parts, false);
    parts.forEach((p) => p.dispose());
    if (geo) {
      this.padMesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85 }));
      this.padMesh.castShadow = false; this.padMesh.receiveShadow = true;
      this.padMesh.matrixAutoUpdate = false; this.padMesh.updateMatrix();
      this.group.add(this.padMesh);
    }
    props.add(this.group, 'stall', { x: STALL_X, z: STALL_Z, rotY: 0.55, text: 'DOMINO\nRELAY', color: 0xffb020 });
    props.add(this.group, 'gantry', { x: 0, z: -4.5, rotY: 0, text: 'KNOCK 12, WIN' });
    props.add(this.group, 'lamp', { x: -12, z: 15 });
    props.add(this.group, 'floodlight', { x: 12, z: 14, rotY: -0.6 });
    props.add(this.group, 'crates', { x: 13, z: -14, rotY: 0.4, color: 0xffb020 });
    props.add(this.group, 'cones', { x: 10, z: 13, rotY: 0.2 });
    props.add(this.group, 'bench', { x: 8, z: 15 });
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private paintDom(i: number) {
    const off = this.offsets[i], fallen = this.fallAngle[i] > 0.2;
    _col.setHex(fallen ? 0x8a8f96 : off > BREAK_OFF ? 0xff5040 : off > STRAIGHT ? 0xffaa33 : 0xffd23f);
    this.doms.setColorAt(i, _col);
  }

  private poseDom(i: number, show: boolean) {
    if (!show) { this.doms.handles[i].setVisible(false); this.slots.handles[i].setVisible(false); return; }
    const a = this.fallAngle[i];
    _e.set(a, 0, this.fallAngle[i] > 0.05 ? this.offsets[i] * 0.35 : 0);
    _q.setFromEuler(_e);
    _p.set(this.slotX(i), 0.45 + (a > 0.05 ? 0.18 * Math.sin(Math.min(a, 1.4)) : 0), this.offsets[i]);
    _s.set(1, 1, 1);
    _m.compose(_p, _q, _s);
    this.doms.setMatrixAt(i, _m);
    this.doms.handles[i].setVisible(true);
    this.paintDom(i);
    _m.makeTranslation(this.slotX(i), 0.06, this.offsets[i]);
    this.slots.setMatrixAt(i, _m);
    this.slots.handles[i].setVisible(true);
  }

  /** Idle display line: all 12 standing straight, so the Show spot always has dominoes. */
  private showLine(display: boolean) {
    for (let i = 0; i < N; i++) {
      this.offsets[i] = display ? 0 : this.offsets[i];
      this.fallAngle[i] = 0;
      this.poseDom(i, display);
    }
    this.knockRing.setVisible(display && !this.running);
  }

  start() {
    if (this.running || this.disposed) return;
    if (!this.open()) { this.game.hud.toast('DOMINO RELAY CLOSED', 'Opens 10:00 - 18:00'); return; }
    if (!charge(this.game, PAY.petty, 'domino relay entry')) { this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars needed`); return; }
    this.running = true; this.phase = 'place'; this.placed = 0; this.toppled = 0;
    this.timeLeft = RUN_TIME; this.chainAcc = 0; this.fallTimer = 0;
    for (let i = 0; i < N; i++) { this.offsets[i] = 0; this.fallAngle[i] = 0; this.poseDom(i, false); }
    this.knockRing.setVisible(false);
    this.game.bus.emit('mission', { kind: 'start', id: 'domino-relay', text: 'Place 12 dominoes in a straight line' });
    this.game.hud.toast('DOMINO RELAY', 'Stand on the line, hold E to place each domino');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, GY + 1, CZ) });
  }

  stop() {
    if (!this.running) return;
    this.running = false; this.setHud('');
    this.game.bus.emit('mission', { kind: 'abandon', id: 'domino-relay' });
    this.showLine(true);
  }

  private place() {
    if (!this.running || this.phase !== 'place' || this.placed >= N) return;
    const i = this.placed;
    // Skill: how far the player stands off the line sets the domino's offset.
    const off = Math.max(-1.1, Math.min(1.1, this.game.player.position.z - CZ));
    this.offsets[i] = off;
    this.placed++;
    this.poseDom(i, true);
    (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/impactPunch_light_001.ogg', { volume: 0.4, position: new THREE.Vector3(CX + this.slotX(i), GY + 1, CZ) });
    if (this.placed >= N) {
      this.game.hud.toast('LINE SET - 12/12', 'Now knock the first domino');
      this.knockRing.setVisible(true);
    } else {
      this.game.hud.toast(`DOMINO ${this.placed}/12`, off > BREAK_OFF ? 'That one is way off the line!' : off > STRAIGHT ? 'A little crooked - chain may suffer' : 'Straight');
    }
  }

  private knock() {
    if (!this.running || this.phase !== 'place' || this.placed < N) return;
    this.phase = 'falling'; this.toppled = 0; this.fallTimer = 0; this.chainAcc = 0;
    this.knockRing.setVisible(false);
    this.game.hud.toast('KNOCK!', 'Watch the chain');
  }

  private finishChain(ok: boolean) {
    this.running = false;
    if (ok) {
      const perfect = this.offsets.every((o) => Math.abs(o) <= STRAIGHT);
      const pay = perfect ? PAY.score : PAY.job;
      this.game.bus.emit('cash', { amount: pay, reason: 'domino relay' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'domino-relay' });
      this.game.hud.toast(perfect ? 'PERFECT RELAY - 12/12' : 'ALL 12 DOWN', `+${pay} dollars`);
    } else {
      takeUpTo(this.game, PAY.petty, 'domino relay broken chain');
      this.game.bus.emit('mission', { kind: 'fail', id: 'domino-relay' });
      this.game.hud.toast('CHAIN BROKEN', `${this.toppled}/12 down - ${PAY.petty} dollars lost`);
    }
    this.phase = 'settling'; this.settleT = 2.2; this.setHud('');
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) return;
    const d = Math.min(dt, 0.05);
    if (this.phase === 'settling') {
      this.settleT -= d;
      if (this.settleT <= 0) { this.showLine(true); this.phase = 'place'; }
    }
    if (this.running) {
      this.timeLeft -= d;
      if (this.timeLeft <= 0) {
        this.game.bus.emit('mission', { kind: 'fail', id: 'domino-relay' });
        this.game.hud.toast('TIME UP', `${this.placed}/12 placed`);
        this.running = false; this.setHud(''); this.showLine(true);
      } else if (this.phase === 'falling') {
        // Chain check at 10 Hz: the next domino only falls if the last one was on the line.
        this.chainAcc += d;
        if (this.chainAcc >= 0.1) {
          this.chainAcc = 0;
          if (this.toppled < N && this.fallTimer <= 0) {
            const prev = this.toppled - 1;
            if (prev >= 0 && Math.abs(this.offsets[prev]) > BREAK_OFF) { this.finishChain(false); return; }
            this.fallAngle[this.toppled] = 0.001; this.toppled++; this.fallTimer = 0.22;
            this.poseDom(this.toppled - 1, true);
            (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/impactPunch_light_001.ogg', { volume: 0.35, position: new THREE.Vector3(CX + this.slotX(this.toppled - 1), GY + 1, CZ) });
          }
        }
        if (this.fallTimer > 0) this.fallTimer -= d;
        // Fall animation runs every frame; poseDom only rewrites what changed.
        for (let i = 0; i < this.toppled; i++) {
          if (this.fallAngle[i] < 1.42) { this.fallAngle[i] = Math.min(1.42, this.fallAngle[i] + d * 6); this.poseDom(i, true); }
        }
        if (this.toppled >= N && this.fallAngle[N - 1] >= 1.42) this.finishChain(true);
        this.setHud(`CHAIN ${this.toppled}/12 - ${Math.ceil(this.timeLeft)}s left`);
      } else {
        this.setHud(`PLACE ${this.placed}/12 - stand on the line - ${Math.ceil(this.timeLeft)}s left`);
      }
    } else if (this.phase !== 'settling') {
      this.setHud('');
    }
    // Glowing next slot while placing.
    if (this.running && this.phase === 'place' && this.placed < N) {
      const pulse = 1 + Math.sin(this.game.time * 5) * 0.12;
      _m.makeScale(pulse, 1, pulse);
      _m.setPosition(this.slotX(this.placed), 0.06, 0);
      this.slots.setMatrixAt(this.placed, _m);
      this.slots.handles[this.placed].setVisible(true);
      const col = 0xffd23f;
      if (col !== this.lastSlotCol) { this.lastSlotCol = col; this.slots.setColorAt(this.placed, _col.setHex(col)); }
    }
    // Offers.
    const p = this.game.player.position;
    const stallD = (p.x - (CX + STALL_X)) ** 2 + (p.z - (CZ + STALL_Z)) ** 2;
    if (!this.running && this.open() && !this.game.player.vehicle && !this.game.dead && stallD < 49) {
      (this.game as any).interact?.offer({
        id: 'domino-relay-entry', x: CX + STALL_X, y: GY + 1, z: CZ + STALL_Z, r: 6, priority: 3, hold: 0.5,
        label: `Domino Relay - entry ${PAY.petty} dollars`,
        act: () => this.start(),
      });
    }
    if (this.running && this.phase === 'place' && !this.game.player.vehicle && !this.game.dead) {
      if (this.placed < N) {
        const sx = CX + this.slotX(this.placed);
        if ((p.x - sx) ** 2 + (p.z - CZ) ** 2 < 25) {
          (this.game as any).interact?.offer({
            id: 'domino-place', x: sx, y: GY + 1, z: CZ, r: 4.5, priority: 4, hold: 0.8,
            label: `Place domino ${this.placed + 1}/12 - stand on the line`,
            act: () => this.place(),
          });
        }
      } else {
        const sx = CX + this.slotX(0);
        if ((p.x - sx) ** 2 + (p.z - CZ) ** 2 < 36) {
          (this.game as any).interact?.offer({
            id: 'domino-knock', x: sx, y: GY + 1, z: CZ, r: 5, priority: 4, hold: 1.0,
            label: 'Knock the first domino',
            act: () => this.knock(),
          });
        }
      }
    }
    if (this.open()) this.game.frameBlips.push(this.blip);
  }

  debug() {
    return { active: this.running, visible: this.group.visible, placed: this.placed, toppled: this.toppled, phase: this.running ? this.phase : 'idle', open: this.open(), timeLeft: Math.ceil(Math.max(0, this.timeLeft)) };
  }

  dispose() {
    this.disposed = true; this.running = false; this.setHud('');
    this.game.gfx.scene.remove(this.group);
    if (this.padMesh) this.padMesh.geometry.dispose();
    try { this.doms.dispose(); this.slots.dispose(); this.knockRing.remove(); } catch { /* already gone */ }
    this.hud?.remove();
    delete (this.game as any).dominoRelay;
  }
}

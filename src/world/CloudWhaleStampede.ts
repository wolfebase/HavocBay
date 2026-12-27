/**
 * S633 - Cloud Whale Stampede. At 14:00 daily the lone Cloud Whale (S217)
 * is joined by five more and the herd stampedes across the sky in a line
 * for 3 minutes, fins flapping, ground rings marking their projected path.
 * Stand under a passing whale and hop on: ride 20 s pinned to its back for
 * PAY.job, plus a PAY.petty tip per distinct whale ridden. Jump off (or
 * drop more than 10 m) and the ride is over. Whales are two SharedInst
 * batches (bodies + flapping fins); game.cloudWhale is only
 * consulted (with ?.) for timing/coverage, never rebuilt or touched.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { PAY } from '../systems/Bank';

const COUNT = 6;
const STAMPEDE_SECS = 180;
const RIDE_SECS = 20;
const SPEED = 22;
const SPACING = 58;
const WARN_HOUR = 13.5;
const START_HOUR = 14;
const MAX_CAM = 900;
const BOARD_R = 48;
const DROP_M = 10;
// Herd line: west-high to east-low, then back again for the second pass.
const A = { x: -560, y: 118, z: -190 };
const B = { x: 560, y: 126, z: 90 };
const LEN = Math.hypot(B.x - A.x, B.z - A.z);
const YAW = Math.atan2(B.x - A.x, B.z - A.z); // +Z forward convention, see below

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex);
  const n = g.attributes.position.count;
  const a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
const flat = (g: THREE.BufferGeometry) => { const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n; };

/** One merged whale body (+Z forward, origin at body centre), fins separate. */
function whaleBodyGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const body = new THREE.SphereGeometry(1, 20, 14).toNonIndexed(); body.deleteAttribute('uv');
  const bp = body.attributes.position as THREE.BufferAttribute;
  const col = new Float32Array(bp.count * 3);
  const top = new THREE.Color(0x5f8fc4), belly = new THREE.Color(0xeef3ee), mid = new THREE.Color(0x9dbfd6);
  for (let i = 0; i < bp.count; i++) {
    let x = bp.getX(i), y = bp.getY(i), z = bp.getZ(i);
    if (z < -0.3) { const f = 1 - Math.min(0.78, (-z - 0.3) / 0.7 * 0.78); x *= f; y *= f; }
    x *= 6.4; y *= 7; z *= 19;
    bp.setXYZ(i, x, y, z);
    const c = y < -1.9 ? belly : y < 1.2 ? mid : top;
    col[i * 3] = c.r; col[i * 3 + 1] = c.g; col[i * 3 + 2] = c.b;
  }
  body.setAttribute('color', new THREE.BufferAttribute(col, 3));
  body.computeVertexNormals();
  parts.push(body);
  for (const s of [-1, 1]) {
    const f = new THREE.BoxGeometry(9.5, 0.8, 4.4); f.rotateY(s * 0.28); f.rotateZ(s * 0.12);
    f.translate(s * 4.4, 0.3, -19);
    parts.push(tint(flat(f), 0x4a7aae));
    parts.push(tint(flat(new THREE.SphereGeometry(0.7, 10, 8).translate(s * 4.7, 1, 13.8)), 0x101820));
  }
  parts.push(tint(flat(new THREE.CylinderGeometry(0.8, 1.1, 1.1, 10).translate(0, 6.8, 11)), 0x3d5f86));
  return mergeGeometries(parts, false)!;
}

interface Whale { x: number; y: number; z: number; yaw: number }

export class CloudWhaleStampede implements System {
  static anchor = { x: -41, z: -41, r: 900 };
  private group = new THREE.Group();
  private whales: Whale[] = [];
  private bodies!: InstBatch;
  private fins!: InstBatch;
  private rings!: InstBatch;
  private live = false;
  private t = 0;               // seconds into the stampede
  private warnedDay = -1e9;     // game.time of the last 13:30 warning
  private stampedeDay = -1e9;  // game.time the current stampede started
  private prevH = -1;
  private riding = -1;         // whale index, -1 = on the ground
  private rideUntil = 0;
  private rideStartY = 0;
  private falling = false;
  private fallY = 0;
  private ridden = new Set<number>();
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip = { x: -41, z: -41, color: '#7fd8ff', size: 9 };
  private disposed = false;
  private mat = new THREE.Matrix4();
  private tmp = new THREE.Vector3();
  private whaleMat = new THREE.Matrix4();
  private finMat = new THREE.Matrix4();
  private finPivot = new THREE.Matrix4();
  private finOff = new THREE.Matrix4();
  private ringScale = new THREE.Matrix4();
  private _euler = new THREE.Euler(0, 0, 0, 'YXZ');
  private _quat = new THREE.Quaternion();
  private _pos = new THREE.Vector3();
  private _one = new THREE.Vector3(1, 1, 1);
  private _zAxis = new THREE.Vector3(0, 0, 1);
  private whaleMatl = mats.std({ vertexColors: true, roughness: 0.55, metalness: 0.05 });

  constructor(private game: Game) {
    (game as any).cloudWhaleStampede = this;
    this.group.name = 'cloud-whale-stampede';
    this.group.visible = false;
    game.gfx.scene.add(this.group);
    if (!inst.hasKind('stampede-whale-body')) {
      inst.defineKind('stampede-whale-body', whaleBodyGeometry(), this.whaleMatl);
    }
    if (!inst.hasKind('stampede-whale-fin')) {
      inst.defineKind('stampede-whale-fin', tint(flat(new THREE.BoxGeometry(8, 0.7, 4.6)), 0x6b9cc9), this.whaleMatl);
    }
    for (let i = 0; i < COUNT; i++) this.whales.push({ x: 0, y: 0, z: 0, yaw: YAW });
    this.bodies = inst.batch('stampede-whale-body', COUNT, { owner: this.group });
    this.fins = inst.batch('stampede-whale-fin', COUNT * 2, { owner: this.group });
    this.bodies.visible = false; this.fins.visible = false;
    this.rings = inst.batch('ring', COUNT, { owner: this.group, base: new THREE.Matrix4().makeScale(7, 7, 7) });
    for (let i = 0; i < COUNT; i++) this.rings.setColorAt(i, new THREE.Color(0x7fd8ff));
    this.rings.visible = false;
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#bfe8ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    const phone = (game as any).phone;
    if (phone && typeof phone.registerApp === 'function') phone.registerApp({
      key: 'whale-stampede', name: 'WHALE HERD', glyph: 'W', bg: '#2e6f8a',
      rows: () => this.live
        ? [{ t: 'STAMPEDE LIVE', s: `${Math.ceil(STAMPEDE_SECS - this.t)} s left - stand under a whale`, c: '#7fd8ff' },
           { t: 'Ride', s: `${PAY.job} dollars + ${PAY.petty} per whale`, act: () => {} }]
        : [{ t: 'Next stampede', s: '14:00 daily - 6 whales, 3 minutes', c: '#ffd23f' }],
    });
  }

  busy(): boolean { return this.live || this.riding >= 0 || this.falling; }

  debug() {
    return {
      active: this.live, visible: this.group.visible,
      stampede: this.live, t: +this.t.toFixed(1), whales: this.whales.length,
      riding: this.riding, ridden: this.ridden.size,
      x: this.whales[0] ? +this.whales[0].x.toFixed(1) : 0,
      z: this.whales[0] ? +this.whales[0].z.toFixed(1) : 0,
      tod: +this.game.gfx.timeOfDay.toFixed(2),
    };
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }
  private toast(big: string, small = '') { this.game.bus.emit('toast', { big, small }); }
  private pay(amount: number, reason: string) { this.game.bus.emit('cash', { amount, reason }); }
  private blare() {
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.6 });
  }

  private start() {
    this.live = true; this.t = 0; this.stampedeDay = this.game.time;
    this.ridden.clear(); this.riding = -1; this.falling = false;
    this.group.visible = true; this.bodies.visible = true; this.fins.visible = true; this.rings.visible = true;
    this.toast('CLOUD WHALE STAMPEDE', 'Six whales crossing the sky - stand under one and hop on');
    (this.game as any).missions?.bark?.('vex', 'Whale stampede at 14:00. Stand under one and hop on for cash.');
    this.blare();
  }

  private end() {
    if (this.riding >= 0) this.endRide('The herd has moved on');
    this.live = false; this.group.visible = false; this.bodies.visible = false; this.fins.visible = false; this.rings.visible = false;
    this.setHud('');
  }

  private whalePos(i: number, t: number): { x: number; y: number; z: number; dir: number } {
    const travelled = SPEED * t - i * SPACING;
    if (travelled < 0) { // still queued behind the start of the line
      const f = LEN > 0 ? travelled / LEN : 0;
      return { x: A.x + (B.x - A.x) * f, y: A.y + (B.y - A.y) * f, z: A.z + (B.z - A.z) * f, dir: 1 };
    }
    const pass = Math.floor(travelled / LEN);
    const d = travelled - pass * LEN;
    const fwd = pass % 2 === 0 ? 1 : -1;
    const along = fwd === 1 ? d : LEN - d;
    const f = LEN > 0 ? along / LEN : 0;
    return {
      x: A.x + (B.x - A.x) * f,
      y: A.y + (B.y - A.y) * f + Math.sin(this.game.time * 0.7 + i * 1.3) * 2.2,
      z: A.z + (B.z - A.z) * f,
      dir: fwd,
    };
  }

  private board(i: number) {
    if (this.riding >= 0 || this.falling || this.game.player.vehicle || this.game.dead) return;
    this.riding = i; this.rideUntil = this.game.time + RIDE_SECS;
    this.game.player.frozen = true; this.game.player.velocity.set(0, 0, 0);
    const w = this.whales[i];
    this.rideStartY = w.y;
    if (!this.ridden.has(i)) {
      this.ridden.add(i);
      this.pay(PAY.petty, 'cloud whale stampede tip');
      this.toast('ON A CLOUD WHALE', `${PAY.petty} dollars tip - ride ${RIDE_SECS} s for ${PAY.job} dollars`);
    } else this.toast('ON A CLOUD WHALE', `Ride ${RIDE_SECS} s for ${PAY.job} dollars`);
    this.blare();
  }

  private endRide(reason: string) {
    const was = this.riding;
    this.riding = -1;
    this.game.player.frozen = false;
    if (was >= 0 && this.game.time >= this.rideUntil - 0.01 && reason === 'complete') {
      this.pay(PAY.job, 'cloud whale stampede ride');
      this.toast('HERD RIDE COMPLETE', `${PAY.job} dollars - ${this.ridden.size} whale${this.ridden.size === 1 ? '' : 's'} ridden`);
    } else if (reason !== 'silent') {
      this.toast('OFF THE WHALE', reason);
    }
  }

  private jumpOff() {
    if (this.riding < 0) return;
    this.riding = -1; this.falling = true;
    this.fallY = this.game.player.position.y;
    this.game.player.frozen = false;
    this.game.player.velocity.set(0, 6, 0);
    this.toast('JUMPED OFF', 'Hold on - the fall ends the ride');
  }

  update(dt: number) {
    if (dt <= 0 || this.disposed) return;
    const g = this.game;
    // R14: once-per-day triggers, guarded by real time so the showreel
    // jumping the clock backwards/forwards cannot retrigger them.
    const h = g.gfx.timeOfDay;
    if (h >= WARN_HOUR && h < START_HOUR && this.prevH >= 0 && this.prevH < WARN_HOUR && g.time - this.warnedDay > 300) {
      this.warnedDay = g.time;
      this.toast('WHALE STAMPEDE SOON', 'Six cloud whales at 14:00 - get under the flight line');
      (this.game as any).missions?.bark?.('vex', 'Stampede at 14:00. Whales cross the sky in a line - stand underneath one.');
      this.blare();
    }
    if (h >= START_HOUR && h < START_HOUR + 0.12 && g.time - this.stampedeDay > 300 && !this.live) this.start();
    if (!this.live) { this.prevH = h; if (this.riding >= 0) this.endRide('The herd has moved on'); this.setHud(''); return; }
    this.prevH = h;
    this.t += dt;
    if (this.t >= STAMPEDE_SECS) { this.end(); return; }

    const cam = g.gfx.camera.position;
    if (cam.distanceTo(this.tmp.set(this.whales[0].x, 0, this.whales[0].z)) > MAX_CAM && this.riding < 0) {
      this.group.visible = false; this.bodies.visible = false; this.fins.visible = false; this.rings.visible = false; this.setHud(''); return;
    }
    this.group.visible = true; this.bodies.visible = true; this.fins.visible = true; this.rings.visible = true;
    const p = g.player.position;
    const interact = (g as any).interact;
    let nearest = -1; let nearestD = BOARD_R;
    for (let i = 0; i < COUNT; i++) {
      const w = this.whales[i];
      const pos = this.whalePos(i, this.t);
      w.x = pos.x; w.y = pos.y; w.z = pos.z;
      // +Z forward: yaw 0 faces +Z; direction flips on the return pass.
      w.yaw = pos.dir === 1 ? YAW : YAW + Math.PI;
      this._euler.set(Math.sin(g.time * 0.6 + i) * 0.03, w.yaw, Math.cos(g.time * 0.5 + i * 1.7) * 0.02);
      this._quat.setFromEuler(this._euler);
      this.whaleMat.compose(this._pos.set(pos.x, pos.y, pos.z), this._quat, this._one);
      this.bodies.setMatrixAt(i, this.whaleMat);
      const flap = Math.sin(g.time * 3.2 + i * 1.1) * 0.55;
      for (let k = 0; k < 2; k++) {
        const side = k === 0 ? -1 : 1;
        this._quat.setFromAxisAngle(this._zAxis, side === -1 ? 0.25 + flap : -0.25 - flap);
        this.finPivot.compose(this._pos.set(side * 6.5, -2.8, 3), this._quat, this._one);
        this.finOff.makeTranslation(side * 3.6, 0, 0);
        this.finMat.copy(this.whaleMat).multiply(this.finPivot).multiply(this.finOff);
        this.fins.setMatrixAt(i * 2 + k, this.finMat);
      }
      // Ground ring marks the whale's projection so ground players can find it.
      const pulse = 6.5 + Math.sin(g.time * 3 + i) * 1.2;
      this.mat.makeTranslation(pos.x, 0.35, pos.z);
      this.ringScale.makeScale(pulse / 7, pulse / 7, pulse / 7);
      this.mat.multiply(this.ringScale);
      this.rings.setMatrixAt(i, this.mat);
      const dh = Math.hypot(p.x - pos.x, p.z - pos.z);
      if (dh < nearestD) { nearestD = dh; nearest = i; }
    }
    this.rings.instanceMatrix.needsUpdate = true;
    this.blip.x = this.whales[0].x; this.blip.z = this.whales[0].z;
    g.frameBlips.push(this.blip);

    if (this.riding >= 0) {
      const w = this.whales[this.riding];
      const rideY = w.y + 6.4;
      if (g.time >= this.rideUntil) { this.endRide('complete'); this.game.player.frozen = false; }
      else {
        g.player.body.setTranslation({ x: w.x, y: rideY + 0.94, z: w.z }, true);
        g.player.velocity.set(0, 0, 0); g.player.facing = w.yaw;
        if (g.input.pressed('Space')) this.jumpOff();
        interact?.offer({
          id: 'cloud-whale-stampede-jump', x: w.x, y: rideY, z: w.z, r: 12, priority: 5,
          label: 'Jump off the whale', act: () => this.jumpOff(),
        });
        this.setHud(`CLOUD WHALE STAMPEDE - riding ${Math.ceil(this.rideUntil - g.time)} s (whales ridden: ${this.ridden.size})`);
      }
      return;
    }
    if (this.falling) {
      if (p.y < this.fallY - DROP_M) { this.falling = false; this.toast('FELL FROM THE SKY', 'The ride is over - the herd keeps flying'); }
      this.setHud('FALLING - ride over');
      return;
    }
    if (nearest >= 0 && !g.player.vehicle && !g.dead && !g.player.frozen) {
      interact?.offer({
        id: `cloud-whale-stampede-${nearest}`, x: this.whales[nearest].x, y: 2, z: this.whales[nearest].z,
        r: BOARD_R, priority: 4,
        label: `Hop on cloud whale ${nearest + 1} - ${PAY.job} dollars ride`,
        act: () => this.board(nearest),
      });
    }
    this.setHud(`CLOUD WHALE STAMPEDE - ${Math.ceil(STAMPEDE_SECS - this.t)} s left - stand under a whale`);
  }

  dispose() {
    this.disposed = true;
    if (this.riding >= 0 || this.falling) { this.riding = -1; this.falling = false; this.game.player.frozen = false; }
    this.bodies.dispose(); this.fins.dispose(); this.rings.dispose();
    // SharedInst kinds (whale geometries/material) are pool-owned and reused; do not dispose them.
    this.game.gfx.scene.remove(this.group);
    this.hud?.remove();
    delete (this.game as any).cloudWhaleStampede;
  }
}

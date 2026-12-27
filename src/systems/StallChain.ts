/**
 * S1449 Stall Chain - one shove, whole market.
 * The fun is G6 chain reaction with a setup phase: slide six stalls into a
 * line with a push cart, then one shove knocks each stall into the next.
 * A gap in the line breaks the chain. 3-minute round, hours 11:00-19:00,
 * on foot. Push a parked stall into the next empty slot; shoving the first
 * stall pays PAY.petty per stall that falls; a chain of 6 pays PAY.gig.
 * Pushing a stall already in line knocks it out and costs 10 s.
 * Perf: one push-cart mesh pair, one 6-stall body batch + awning batch,
 * 6 slot rings, at most 3 vendor peds, one blip, 1 Hz line check.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = 41, CZ = 340; // slot line on the south pavement, 12 m off street z=328
const START_X = 69, START_Z = 340;
const NEAR = 320;
const ROUND_S = 180;
const N = 6;
const SLOT_X0 = 23.5, SLOT_DX = 7, LINE_Z = 340;
const FALL_GAP = 0.28;
const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _v = new THREE.Vector3();
const _s = new THREE.Vector3();
const _c = new THREE.Color();
const _xAxis = new THREE.Vector3(1, 0, 0);
const _yAxis = new THREE.Vector3(0, 1, 0);
const _q2 = new THREE.Quaternion();

type StallState = 'parked' | 'sliding' | 'lined' | 'falling' | 'down';

interface Stall {
  x: number; z: number; hx: number; hz: number;
  slot: number; state: StallState;
  fromX: number; fromZ: number; toX: number; toZ: number; slideT: number;
  tip: number; dirty: boolean; homeRot: number;
}

const STALL_COLORS = [0xd8452c, 0xe8a13a, 0x3aa655, 0x2a6fd8, 0x9b4fd8, 0xe84a8a];
const HOME: { x: number; z: number; rot: number }[] = [
  { x: 41, z: 316, rot: 0.4 }, { x: 48, z: 316, rot: -0.5 },
  { x: 55, z: 316, rot: 0.9 }, { x: 62, z: 316, rot: -0.2 },
  { x: 69, z: 316, rot: 0.3 }, { x: 34, z: 340, rot: -0.8 },
];

export class StallChain implements System {
  static anchor = { x: CX, z: CZ, r: 140 };
  private group = new THREE.Group();
  private disposed = false;
  private stalls: Stall[] = [];
  private bodies!: InstBatch;
  private awnings!: InstBatch;
  private slotRings: InstHandle[] = [];
  private startRing!: InstHandle;
  private cart = new THREE.Group();
  private cartLastX = 0; private cartLastZ = 0;
  private vendors: CharacterModel[] = [];
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 8 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private active = false;
  private timeLeft = 0;
  private linedCount = 0;
  private bestChain = 0;
  private chainCount = 0;
  private chainActive = false;
  private chainIdx = -1;
  private chainTimer = 0;
  private settleT = 0;
  private acc = 0;

  constructor(private game: Game) {
    (game as any).stallChain = this;
    this.group.name = 'stall-chain';
    this.game.gfx.scene.add(this.group);
    this.buildDressing();
    this.buildCart();
    for (let i = 0; i < N; i++) {
      this.stalls.push({ x: HOME[i].x, z: HOME[i].z, hx: HOME[i].x, hz: HOME[i].z, slot: -1, state: 'parked',
        fromX: HOME[i].x, fromZ: HOME[i].z, toX: HOME[i].x, toZ: HOME[i].z, slideT: 0, tip: 0, dirty: true, homeRot: HOME[i].rot });
    }
    this.bodies = inst.batch('box', N, { owner: this.group, base: new THREE.Matrix4().makeScale(2.4, 1.3, 1.6) });
    this.awnings = inst.batch('box', N, { owner: this.group, base: new THREE.Matrix4().makeScale(2.9, 0.12, 2.1) });
    for (let i = 0; i < N; i++) {
      this.bodies.setColorAt(i, _c.setHex(STALL_COLORS[i]));
      this.awnings.setColorAt(i, _c.setHex(0xf2e8d0));
      this.slotRings.push(inst.add('ring', { x: SLOT_X0 + i * SLOT_DX, y: 0.06, z: LINE_Z, scale: 1.9, color: 0xffd23f, owner: this.group }));
    }
    this.startRing = inst.add('ring', { x: START_X, y: 0.06, z: START_Z, scale: 2.2, color: 0xffd23f, owner: this.group });
    this.syncStalls(true);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.spawnVendors();
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(false); });
  }

  private openHours(): boolean { const h = this.game.gfx.timeOfDay; return h >= 11 && h < 19; }

  private spawnVendors() {
    const crowd: { position: THREE.Vector3 }[] = (this.game as any).pedestrians?.peds ?? [];
    void crowd;
    const spots: { x: number; z: number; rot: number }[] = [{ x: 44, z: 316, rot: Math.PI / 2 }, { x: 58, z: 316, rot: -Math.PI / 2 }, { x: 65, z: 316, rot: Math.PI / 2 }];
    for (let i = 0; i < 3; i++) {
      const m = new CharacterModel(MODELS[i % 2 ? 'man' : 'woman']);
      m.applyLook(randomLook('worker', i % 2 === 1, () => 0.37 + i * 0.19));
      m.object.position.set(spots[i].x, 0, spots[i].z);
      m.object.rotation.y = spots[i].rot;
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.group.add(m.object);
      this.vendors.push(m);
    }
  }

  private buildDressing() {
    const wood: THREE.BufferGeometry[] = [], dark: THREE.BufferGeometry[] = [];
    for (const dx of [-7, 14]) {
      const g = new THREE.BoxGeometry(1.3, 1.3, 1.3).toNonIndexed();
      g.translate(41 + dx, 0.65, LINE_Z);
      wood.push(g);
    }
    for (const dx of [0, 21]) {
      const b = new THREE.CylinderGeometry(0.55, 0.55, 1.1, 10).toNonIndexed();
      b.translate(41 + dx, 0.55, LINE_Z);
      dark.push(b);
    }
    const pole = new THREE.BoxGeometry(0.18, 3.4, 0.18).toNonIndexed(); pole.translate(START_X, 1.7, START_Z); wood.push(pole);
    const cross = new THREE.BoxGeometry(2.2, 0.14, 0.14).toNonIndexed(); cross.translate(START_X, 3.2, START_Z); wood.push(cross);
    for (const [parts, color] of [[wood, 0x9a6b3a], [dark, 0x3d4a52]] as const) {
      const geo = mergeGeometries(parts, false);
      parts.forEach((g) => g.dispose());
      if (!geo) continue;
      const mesh = new THREE.Mesh(geo, mats.std({ color, roughness: 0.9 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      this.group.add(mesh);
    }
  }

  private buildCart() {
    const bed = new THREE.BoxGeometry(1.7, 0.12, 1.1).toNonIndexed(); bed.translate(0, 0.55, 0);
    const sideA = new THREE.BoxGeometry(1.7, 0.3, 0.08).toNonIndexed(); sideA.translate(0, 0.75, 0.52);
    const sideB = new THREE.BoxGeometry(1.7, 0.3, 0.08).toNonIndexed(); sideB.translate(0, 0.75, -0.52);
    const handle = new THREE.BoxGeometry(0.08, 0.08, 0.9).toNonIndexed(); handle.translate(0, 1.0, -0.95);
    const geo = mergeGeometries([bed, sideA, sideB, handle], false);
    [bed, sideA, sideB, handle].forEach((g) => g.dispose());
    if (geo) {
      const mesh = new THREE.Mesh(geo, mats.std({ color: 0xb8542c, roughness: 0.7, metalness: 0.2 }));
      mesh.castShadow = false;
      this.cart.add(mesh);
    }
    const wheels: THREE.BufferGeometry[] = [];
    for (const [wx, wz] of [[-0.7, 0.5], [0.7, 0.5], [-0.7, -0.5], [0.7, -0.5]] as const) {
      const w = new THREE.CylinderGeometry(0.28, 0.28, 0.12, 12).toNonIndexed();
      w.rotateZ(Math.PI / 2); w.translate(wx, 0.28, wz);
      wheels.push(w);
    }
    const wgeo = mergeGeometries(wheels, false);
    wheels.forEach((g) => g.dispose());
    if (wgeo) {
      const mesh = new THREE.Mesh(wgeo, mats.std({ color: 0x222222, roughness: 0.9 }));
      mesh.castShadow = false;
      this.cart.add(mesh);
    }
    this.cart.position.set(START_X, 0, START_Z);
    this.group.add(this.cart);
  }

  start() {
    if (this.active || this.disposed) return;
    this.active = true;
    this.timeLeft = ROUND_S;
    this.bestChain = 0;
    this.chainActive = false;
    this.chainCount = 0;
    this.acc = 0;
    this.resetStalls();
    this.game.bus.emit('mission', { kind: 'start', id: 'stall-chain', text: 'Stall Chain: line up 6 stalls, then shove the first' });
    this.game.hud.toast('STALL CHAIN', 'Push stalls into the line, then shove the first one');
  }

  stop(passed: boolean) {
    if (!this.active) return;
    this.active = false;
    this.chainActive = false;
    this.settleT = 0;
    this.setHud('');
    this.resetStalls();
    this.game.bus.emit('mission', { kind: passed ? 'pass' : 'fail', id: 'stall-chain' });
  }

  cancel() { this.stop(false); }
  abort() { this.stop(false); }
  busy(): boolean { return this.active; }

  private resetStalls() {
    for (const s of this.stalls) {
      s.state = 'parked'; s.slot = -1; s.tip = 0; s.slideT = 0;
      s.x = s.hx; s.z = s.hz; s.fromX = s.hx; s.fromZ = s.hz; s.toX = s.hx; s.toZ = s.hz;
      s.dirty = true;
    }
    this.linedCount = 0;
    for (const r of this.slotRings) r.setColor(0xffd23f);
  }

  private slotTaken(i: number): boolean {
    for (const s of this.stalls) if (s.slot === i && (s.state === 'lined' || s.state === 'sliding')) return true;
    return false;
  }

  private pushStall(s: Stall) {
    if (s.state === 'sliding' || s.state === 'falling' || s.state === 'down') return;
    if (s.state === 'lined') {
      s.state = 'sliding'; s.slot = -1; s.slideT = 0;
      s.fromX = s.x; s.fromZ = s.z; s.toX = s.hx; s.toZ = s.hz;
      this.timeLeft = Math.max(0, this.timeLeft - 10);
      this.game.hud.toast('PUSHED OUT OF LINE', 'That stall slid away - 10 seconds lost');
      this.ping();
      return;
    }
    let slot = -1;
    for (let i = 0; i < N; i++) if (!this.slotTaken(i)) { slot = i; break; }
    if (slot < 0) { this.game.hud.toast('LINE FULL', 'All six slots are taken - shove the first stall'); return; }
    s.state = 'sliding'; s.slot = slot; s.slideT = 0;
    s.fromX = s.x; s.fromZ = s.z; s.toX = SLOT_X0 + slot * SLOT_DX; s.toZ = LINE_Z;
    this.game.hud.toast(`STALL ${slot + 1} IN LINE`, 'Push the next one - or shove the first when all six are lined');
    this.ping();
  }

  private shoveFirst() {
    if (this.chainActive) return;
    let first: Stall | null = null;
    for (const s of this.stalls) if (s.slot === 0 && s.state === 'lined') { first = s; break; }
    if (!first) { this.game.hud.toast('NO FIRST STALL', 'Push a stall into the first (southern) slot first'); return; }
    this.chainActive = true;
    this.chainCount = 0;
    this.chainIdx = 0;
    this.beginFall(first);
    this.game.wanted.addHeat(10);
    this.game.hud.toast('SHOVE!', 'The chain is running - watch the gaps');
  }

  private beginFall(s: Stall) {
    s.state = 'falling'; s.tip = 0; s.dirty = true;
    this.chainCount++;
    this.bestChain = Math.max(this.bestChain, this.chainCount);
    this.game.bus.emit('cash', { amount: PAY.petty, reason: 'stall chain - one stall down' });
    this.game.hud.toast(`CHAIN x${this.chainCount}`, `Stall down - +${PAY.petty} dollars`);
    this.ping(0.6);
    if (this.chainCount >= N) {
      this.chainActive = false;
      this.settleT = 1.1;
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'stall chain - all six down' });
      this.game.hud.toast('WHOLE MARKET DOWN', `Gig paid - +${PAY.gig} dollars`);
    } else {
      this.chainTimer = FALL_GAP;
    }
  }

  private finishChain() {
    this.chainActive = false;
    this.chainCount = 0;
    if (this.bestChain >= N) { this.stop(true); return; }
    for (const s of this.stalls) {
      if (s.state === 'down' || s.state === 'falling') {
        s.state = 'sliding'; s.slot = -1; s.slideT = 0;
        s.fromX = s.x; s.fromZ = s.z; s.toX = s.hx; s.toZ = s.hz;
      }
    }
    if (this.linedCount === 0) this.game.hud.toast('CHAIN BROKE', 'A gap stopped the fall - rebuild the line');
  }

  private ping(vol = 0.45) {
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: vol, position: this.game.player.position });
  }

  private syncStalls(force = false) {
    for (let i = 0; i < this.stalls.length; i++) {
      const s = this.stalls[i];
      if (!force && !s.dirty) continue;
      s.dirty = false;
      const rotY = s.state === 'lined' || s.state === 'sliding' ? 0 : s.homeRot;
      _q.setFromAxisAngle(_xAxis, -s.tip);
      _q2.setFromAxisAngle(_yAxis, rotY);
      _q.multiply(_q2);
      const y = 0.65 * Math.cos(s.tip);
      _m.compose(_v.set(s.x, y, s.z - Math.sin(s.tip) * 0.7), _q, _s.set(1, 1, 1));
      this.bodies.setMatrixAt(i, _m);
      _v.set(0, 1.55, 0).applyQuaternion(_q);
      _m.compose(new THREE.Vector3(s.x + _v.x, y + _v.y, s.z - Math.sin(s.tip) * 0.7 + _v.z), _q, _s.set(1, 1, 1));
      this.awnings.setMatrixAt(i, _m);
    }
    this.bodies.instanceMatrix.needsUpdate = true;
    this.awnings.instanceMatrix.needsUpdate = true;
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const nearCam = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < NEAR * NEAR;
    this.group.visible = nearCam;
    if (!nearCam) { this.setHud(''); return; }
    const p = this.game.player.position;
    const onFoot = !this.game.player.vehicle && !this.game.dead;

    if (this.active && onFoot) {
      const cx = p.x - Math.sin(this.game.player.facing) * 1.3, cz = p.z - Math.cos(this.game.player.facing) * 1.3;
      if ((cx - this.cartLastX) ** 2 + (cz - this.cartLastZ) ** 2 > 0.01) {
        this.cart.position.set(cx, 0, cz);
        this.cart.rotation.y = this.game.player.facing;
        this.cartLastX = cx; this.cartLastZ = cz;
      }
    } else if (!this.active && (this.cartLastX !== START_X || this.cartLastZ !== START_Z)) {
      this.cart.position.set(START_X, 0, START_Z);
      this.cart.rotation.y = 0.5;
      this.cartLastX = START_X; this.cartLastZ = START_Z;
    }

    for (const s of this.stalls) {
      if (s.state === 'sliding') {
        s.slideT += d / 0.9;
        const t = Math.min(1, s.slideT);
        s.x = s.fromX + (s.toX - s.fromX) * t;
        s.z = s.fromZ + (s.toZ - s.fromZ) * t;
        s.dirty = true;
        if (t >= 1) {
          if (s.slot >= 0) {
            s.state = 'lined';
            this.slotRings[s.slot].setColor(0x3cdc5a);
          } else s.state = 'parked';
        }
      } else if (s.state === 'falling') {
        s.tip += d * 3.4;
        if (s.tip >= 1.35) { s.tip = 1.35; s.state = 'down'; }
        s.dirty = true;
      }
    }

    if (this.chainActive) {
      this.chainTimer -= d;
      if (this.chainTimer <= 0) {
        let next: Stall | null = null;
        for (const s of this.stalls) if (s.slot === this.chainIdx + 1 && s.state === 'lined') next = s;
        if (next && (next.x - (SLOT_X0 + (this.chainIdx + 1) * SLOT_DX)) ** 2 + (next.z - LINE_Z) ** 2 < 2.25) {
          this.chainIdx++;
          this.beginFall(next);
        } else {
          this.chainActive = false;
          this.settleT = 0.8;
          this.game.hud.toast('GAP IN THE LINE', `Chain broke at ${this.chainCount} - the next stall was missing`);
        }
      }
    }
    if (this.settleT > 0) {
      this.settleT -= d;
      if (this.settleT <= 0 && this.active) this.finishChain();
    }

    if (this.active) {
      this.timeLeft -= d;
      if (this.timeLeft <= 0) { this.game.hud.toast('TIME UP', `Best chain ${this.bestChain}/6 - no gig`); this.stop(false); }
      this.acc += d;
      if (this.acc >= 1) {
        this.acc = 0;
        let n = 0;
        for (const s of this.stalls) if (s.state === 'lined') n++;
        this.linedCount = n;
        for (let i = 0; i < N; i++) {
          const occupied = this.stalls.some((s) => s.slot === i && (s.state === 'lined' || s.state === 'sliding'));
          if (!occupied) this.slotRings[i].setColor(0xffd23f);
        }
      }
      let target = this.stalls.find((s) => s.state === 'parked') ?? this.stalls[0];
      if (this.linedCount >= 1 && this.stalls.every((s) => s.state !== 'parked')) target = this.stalls.find((s) => s.slot === 0) ?? this.stalls[0];
      this.blip.x = target.x; this.blip.z = target.z;
      this.game.frameBlips.push(this.blip);
      if (onFoot) {
        for (const s of this.stalls) {
          if ((p.x - s.x) ** 2 + (p.z - s.z) ** 2 >= 16) continue;
          if (s.state === 'parked') {
            (this.game as any).interact?.offer({ id: `stall-push-${this.stalls.indexOf(s)}`, x: s.x, y: 1, z: s.z, r: 4, priority: 4,
              label: `Push stall into line (${this.linedCount}/6 lined)`, act: () => this.pushStall(s) });
          } else if (s.state === 'lined' && s.slot === 0) {
            (this.game as any).interact?.offer({ id: 'stall-shove', x: s.x, y: 1, z: s.z, r: 4, priority: 5,
              label: `SHOVE first stall - chain ${this.linedCount} stalls, ${PAY.petty} dollars each, 6 pays ${PAY.gig} dollars`,
              act: () => this.shoveFirst() });
          } else if (s.state === 'lined') {
            (this.game as any).interact?.offer({ id: `stall-nudge-${this.stalls.indexOf(s)}`, x: s.x, y: 1, z: s.z, r: 4, priority: 3,
              label: `Nudge stall out of line (-10 seconds)`, act: () => this.pushStall(s) });
          }
        }
      }
      this.setHud(`STALL CHAIN ${this.linedCount}/6 LINED - BEST ${this.bestChain} - ${Math.ceil(Math.max(0, this.timeLeft))}s${this.chainActive ? ' - CHAIN RUNNING!' : ''}`);
    } else {
      const atPost = (p.x - START_X) ** 2 + (p.z - START_Z) ** 2 < 36;
      if (atPost && onFoot) {
        this.game.frameBlips.push(this.blip);
        const open = this.openHours();
        (this.game as any).interact?.offer({ id: 'stall-chain-start', x: START_X, y: 1, z: START_Z, r: 4, priority: 3,
          label: open ? `Start stall chain - line up 6, shove, finish pays ${PAY.gig} dollars` : `Stall chain opens 11:00 - finish pays ${PAY.gig} dollars`,
          act: () => { if (this.openHours()) this.start(); else this.game.hud.toast('TOO EARLY', 'The market opens at 11:00'); } });
        this.setHud(open ? `STALL CHAIN - push 6 stalls into line, one shove pays ${PAY.gig} dollars` : 'STALL CHAIN - opens 11:00');
      } else this.setHud('');
    }
    this.syncStalls();
    for (const v of this.vendors) v.update(d);
  }

  debug() {
    return { active: this.active, visible: this.group.visible, lined: this.linedCount, bestChain: this.bestChain,
      chainCount: this.chainCount, timeLeft: +Math.max(0, this.timeLeft).toFixed(1), stalls: this.stalls.length,
      peds: (this.game as any).pedestrians?.peds?.length ?? 0, x: CX, z: CZ };
  }

  dispose() {
    this.disposed = true;
    this.stop(false);
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.bodies.dispose(); this.awnings.dispose();
    for (const r of this.slotRings) r.remove();
    this.startRing.remove();
    this.hud?.remove();
    delete (this.game as any).stallChain;
  }
}

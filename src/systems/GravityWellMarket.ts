// clearing: 56
// Gravity Well Market - a well that throws you. Stand in the central ring, hold E to
// charge, steer the aim with A/D, release to be slung out along an arc to an orbiting
// stall. Land inside a stall pad to bank; five stalls wins, with no misses it pays big.
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge, takeUpTo } from '../core/Wallet';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = -1256, CZ = -1142;
const GY = 87.8;
const NEAR = 300;
const ORBIT_R = 26;
const RUN_TIME = 300;
const CHARGE_TIME = 1.6;
const FLIGHT_TIME = 1.35;
const RECHARGE = 10;
const STALL_PAD = 4.4;
const NAMES = ['TIDE PEARLS', 'RIDGELINE TEA', 'IRONBARK HONEY', 'CLIFF CANDLES', 'EMBER SPICES'];
const COLS = [0x2fd8ff, 0xffd23f, 0x3cdc5a, 0xff7ad9, 0xff8a3c];

const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _p = new THREE.Vector3();
const _s = new THREE.Vector3(1, 1, 1);
const _up = new THREE.Vector3(0, 1, 0);
const _v = new THREE.Vector3();
const _c = new THREE.Color();

function coloured(geo: THREE.BufferGeometry, color: number): THREE.BufferGeometry {
  const c = new THREE.Color(color);
  const n = geo.attributes.position.count;
  const arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  geo.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return geo;
}

export class GravityWellMarket implements System {
  static anchor = { x: CX, z: CZ, r: 90 };
  private group = new THREE.Group();
  private liveGroup = new THREE.Group();
  private frontRing!: InstHandle;
  private disposed = false;
  private gy = GY;
  private stalls: InstBatch | null = null;
  private pads: InstHandle[] = [];
  private vendors: CharacterModel[] = [];
  private vendorStall: number[] = [];
  private wellRing!: InstHandle;
  private chargeRing!: InstHandle;
  private aimRing!: InstHandle;
  private beam!: InstHandle;
  private emitter!: THREE.Mesh;
  private glowMat = mats.unique({ color: 0x18222e, emissive: 0x39e6ff, emissiveIntensity: 0.6, roughness: 0.4 });
  private running = false;
  private phase: 'idle' | 'ready' | 'charging' | 'flying' | 'recharge' = 'idle';
  private timeLeft = 0;
  private charge = 0;
  private aim = 0;
  private orbit = 0;
  private hit = [false, false, false, false, false];
  private misses = 0;
  private rechargeT = 0;
  private flyT = 0;
  private fromX = CX; private fromY = GY; private fromZ = CZ;
  private toX = CX; private toY = GY; private toZ = CZ;
  private peak = 0;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#39e6ff', size: 9 };
  private stallX = [0, 0, 0, 0, 0];
  private stallZ = [0, 0, 0, 0, 0];
  private stallY = [GY, GY, GY, GY, GY];

  constructor(private game: Game) {
    (game as any).gravityWellMarket = this;
    this.group.name = 'gravity-well-market';
    this.liveGroup.name = 'gravity-well-market-live';
    this.liveGroup.visible = false;
    this.group.add(this.liveGroup);
    game.gfx.scene.add(this.group);
    try { const y = game.city.heightAt(CX, CZ); if (Number.isFinite(y)) this.gy = y; } catch { /* keep GY */ }
    this.build();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#aef3ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.running) this.stop(); });
  }

  private ground(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* fallback */ }
    return this.gy;
  }

  private build() {
    // At rest: only the MARKET sign and a 2.5 m ring at the well spot.
    props.add(this.group, 'sign', { x: CX, y: this.gy, z: CZ, text: 'MARKET', color: 0x39e6ff });
    this.frontRing = inst.add('ring', { x: CX, y: this.gy + 0.12, z: CZ, scale: 2.5, color: 0x39e6ff, owner: this.group });
    const parts: THREE.BufferGeometry[] = [];
    const disc = coloured(new THREE.CylinderGeometry(4.6, 5.2, 0.35, 24), 0x6b7280); disc.translate(CX, this.gy + 0.17, CZ); parts.push(disc);
    const rim = coloured(new THREE.TorusGeometry(4.3, 0.22, 8, 28).rotateX(Math.PI / 2), 0x2a6fd8); rim.translate(CX, this.gy + 0.38, CZ); parts.push(rim);
    const mast = coloured(new THREE.CylinderGeometry(0.28, 0.4, 5.2, 10), 0x39424a); mast.translate(CX, this.gy + 2.6, CZ); parts.push(mast);
    const cross = coloured(new THREE.BoxGeometry(3.4, 0.22, 0.22), 0xffd23f); cross.translate(CX, this.gy + 4.6, CZ); parts.push(cross);
    const cross2 = coloured(new THREE.BoxGeometry(0.22, 0.22, 3.4), 0xffd23f); cross2.translate(CX, this.gy + 4.6, CZ); parts.push(cross2);
    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * Math.PI * 2;
      const post = coloured(new THREE.CylinderGeometry(0.09, 0.09, 1.1, 6), 0xffd23f);
      post.translate(CX + Math.cos(a) * 3.6, this.gy + 0.9, CZ + Math.sin(a) * 3.6); parts.push(post);
    }
    const geo = mergeGeometries(parts.map((p) => p.toNonIndexed()), false);
    parts.forEach((p) => p.dispose());
    if (geo) {
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.7 }));
      mesh.receiveShadow = true; mesh.castShadow = false;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.liveGroup.add(mesh);
    }
    this.emitter = new THREE.Mesh(new THREE.SphereGeometry(0.85, 16, 12), this.glowMat);
    this.emitter.position.set(CX, this.gy + 5.35, CZ);
    this.liveGroup.add(this.emitter);
    this.wellRing = inst.add('ring', { x: CX, y: this.gy + 0.42, z: CZ, scale: 4.3, color: 0x39e6ff, owner: this.liveGroup });
    this.chargeRing = inst.add('ringThin', { x: CX, y: this.gy + 0.44, z: CZ, scale: 1.2, color: 0xffd23f, owner: this.liveGroup, visible: false });
    this.aimRing = inst.add('ring', { x: CX, y: this.gy + 0.15, z: CZ, scale: 1.6, color: 0x3cdc5a, owner: this.liveGroup, visible: false });
    this.beam = inst.add('beam', { x: CX, y: this.gy + 0.4, z: CZ, scale: 1, color: 0x39e6ff, owner: this.liveGroup, visible: false });
    // orbiting stalls: one inst batch, lit geometry only (cookbook R23)
    const built = props.geometry('stall', 0xc8322f);
    if (built.lit) {
      inst.defineKind('gwm-stall', built.lit, props.material);
      this.stalls = inst.batch('gwm-stall', 5, { owner: this.liveGroup });
    }
    for (let i = 0; i < 5; i++) {
      this.pads.push(inst.add('ring', { x: CX, y: this.gy + 0.12, z: CZ, scale: STALL_PAD, color: COLS[i], owner: this.liveGroup }));
    }
    // dressing: one real ticket stall, lamps, floodlight, neon
    props.add(this.liveGroup, 'stall', { x: CX - 9, y: this.gy, z: CZ - 6, rotY: 0.7, text: 'WELL TICKETS', color: 0x39e6ff });
    props.add(this.liveGroup, 'lamp', { x: CX + 7, y: this.gy, z: CZ - 8 });
    props.add(this.liveGroup, 'lamp', { x: CX - 7, y: this.gy, z: CZ + 9 });
    props.add(this.liveGroup, 'floodlight', { x: CX + 10, y: this.gy, z: CZ + 7, rotY: -0.6, color: 0x39e6ff });
    props.add(this.liveGroup, 'neon', { x: CX, y: this.gy + 4.4, z: CZ - 8.6, text: 'GRAVITY WELL', color: 0x39e6ff });
    // four vendors who follow four of the stalls
    for (let i = 0; i < 4; i++) {
      const m = new CharacterModel(MODELS[i % 2 ? 'woman' : 'man']);
      m.applyLook(randomLook('worker', i % 2 === 1, () => 0.2 + i * 0.13));
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.vendorStall.push(i);
      this.vendors.push(m);
      this.liveGroup.add(m.object);
    }
    this.layoutStalls(0);
  }

  private stallPos(i: number, ang: number) {
    const a = ang + (i / 5) * Math.PI * 2;
    return { x: CX + Math.cos(a) * ORBIT_R, z: CZ + Math.sin(a) * ORBIT_R, yaw: Math.atan2(-Math.cos(a), -Math.sin(a)) };
  }

  private layoutStalls(ang: number) {
    for (let i = 0; i < 5; i++) {
      const s = this.stallPos(i, ang);
      const y = this.ground(s.x, s.z);
      this.stallX[i] = s.x; this.stallZ[i] = s.z; this.stallY[i] = y;
      if (this.stalls) {
        _q.setFromAxisAngle(_up, s.yaw);
        _m.compose(_p.set(s.x, y + 0.05, s.z), _q, _s.set(1, 1, 1));
        this.stalls.setMatrixAt(i, _m);
        _c.set(this.hit[i] ? 0x3cdc5a : COLS[i]);
        this.stalls.setColorAt(i, _c);
      }
      this.pads[i].set(s.x, y + 0.12, s.z, STALL_PAD);
      this.pads[i].setColor(this.hit[i] ? 0x3cdc5a : COLS[i]);
      const v = this.vendors[i];
      if (v) {
        v.object.position.set(s.x + 2.6, y, s.z + 1.2);
        v.object.rotation.y = s.yaw + 0.5;
      }
    }
    if (this.stalls?.instanceColor) this.stalls.instanceColor.needsUpdate = true;
  }

  private isOpen(): boolean { const h = this.game.gfx.timeOfDay; return h >= 10 && h < 20; }

  start() { if (this.running || this.disposed) return; this.beginRun(true); }

  private beginRun(free: boolean) {
    if (!free && !charge(this.game, PAY.petty, 'gravity well entry')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars needed to enter`);
      return;
    }
    this.running = true; this.liveGroup.visible = true; this.phase = 'ready'; this.timeLeft = RUN_TIME;
    this.charge = 0; this.misses = 0; this.hit = [false, false, false, false, false];
    this.aim = this.game.player.facing;
    this.game.bus.emit('mission', { kind: 'start', id: 'gravity-well-market', text: 'Slingshot to all 5 stalls' });
    this.game.hud.toast('GRAVITY WELL', `5 stalls in ${Math.floor(RUN_TIME / 60)} minutes - hold E in the ring`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: { x: CX, y: this.gy + 2, z: CZ } });
  }

  stop() { this.endRun(false); }

  private endRun(success: boolean) {
    if (!this.running && this.phase === 'idle') return;
    this.running = false; this.liveGroup.visible = false; this.phase = 'idle'; this.charge = 0;
    const p = this.game.player;
    if (p.frozen) { p.frozen = false; p.velocity.set(0, 0, 0); }
    this.chargeRing.setVisible(false); this.aimRing.setVisible(false); this.beam.setVisible(false);
    if (success) this.game.bus.emit('mission', { kind: 'pass', id: 'gravity-well-market' });
    else this.game.bus.emit('mission', { kind: 'fail', id: 'gravity-well-market' });
    this.setHud('');
  }

  private launch() {
    const dist = 13 + this.charge * 19;
    const p = this.game.player;
    this.fromX = p.position.x; this.fromY = p.position.y; this.fromZ = p.position.z;
    this.toX = CX + Math.sin(this.aim) * dist; this.toZ = CZ + Math.cos(this.aim) * dist;
    this.toY = this.ground(this.toX, this.toZ);
    this.peak = Math.max(this.fromY, this.toY) + 5 + this.charge * 5;
    this.flyT = 0; this.phase = 'flying';
    p.frozen = true; p.velocity.set(0, 0, 0);
    (this.game as any).audio?.play('/assets/audio/kenney-digital-audio/confirmation_001.ogg', { volume: 0.5, position: { x: CX, y: this.gy + 3, z: CZ } });
  }

  private land() {
    const p = this.game.player;
    p.frozen = false; p.velocity.set(0, 0, 0);
    p.facing = Math.atan2(CX - this.toX, CZ - this.toZ);
    let best = -1; let bd = Infinity;
    for (let i = 0; i < 5; i++) {
      const d = (this.stallX[i] - this.toX) ** 2 + (this.stallZ[i] - this.toZ) ** 2;
      if (d < bd) { bd = d; best = i; }
    }
    if (best >= 0 && bd < STALL_PAD * STALL_PAD && !this.hit[best]) {
      this.hit[best] = true;
      const done = this.hit.every(Boolean);
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'gravity well stall bank' });
      this.game.hud.toast(done ? 'ALL FIVE STALLS!' : `STALL BANKED ${this.hit.filter(Boolean).length}/5`, `+${PAY.petty} dollars - ${NAMES[best]}`);
      if (done) {
        if (this.misses === 0) { this.game.bus.emit('cash', { amount: PAY.score, reason: 'flawless gravity well' }); this.game.hud.toast('FLAWLESS RUN', `+${PAY.score} dollars - no missed throws`); }
        else { this.game.bus.emit('cash', { amount: PAY.job, reason: 'all five gravity well stalls' }); this.game.hud.toast('MARKET COMPLETE', `+${PAY.job} dollars`); }
        this.endRun(true); return;
      }
      this.phase = 'ready';
    } else {
      this.misses++;
      const lost = takeUpTo(this.game, PAY.petty, 'gravity well missed throw');
      this.game.hud.toast(best >= 0 && this.hit[best] ? 'STALL ALREADY BANKED' : 'MISSED THROW', lost > 0 ? `-${lost} dollars - well recharges ${RECHARGE}s` : `Well recharges ${RECHARGE}s`);
      this.phase = 'recharge'; this.rechargeT = RECHARGE;
    }
    this.layoutStalls(this.orbit);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  busy(): boolean { return this.running; }

  debug() {
    return { active: this.running, visible: this.group.visible, phase: this.phase, hits: this.hit.filter(Boolean).length, misses: this.misses, charge: Math.round(this.charge * 100) / 100, open: this.isOpen(), timeLeft: Math.ceil(this.timeLeft) };
  }

  update(dt: number) {
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) return;
    const p = this.game.player;
    if (!this.running) {
      this.setHud('');
      if (this.isOpen() && !p.vehicle && !this.game.dead && (p.position.x - CX) ** 2 + (p.position.z - CZ) ** 2 < 42) {
        (this.game as any).interact?.offer({ id: 'gravity-well-enter', x: CX, y: this.gy + 1, z: CZ, r: 6.5, priority: 6, label: `Enter Gravity Well Market - ${PAY.petty} dollars`, act: () => this.beginRun(false) });
      }
      return;
    }
    this.orbit += d * 0.11;
    this.layoutStalls(this.orbit);
    for (const v of this.vendors) v.update(d);
    this.glowMat.emissiveIntensity = 0.5 + Math.sin(this.game.time * 3) * 0.25 + (this.phase === 'charging' ? this.charge * 1.4 : 0);
    this.emitter.position.y = this.gy + 5.35 + Math.sin(this.game.time * 2) * 0.12;
    this.game.frameBlips.push(this.blip);
    this.timeLeft -= d;
    if (this.timeLeft <= 0) { this.game.hud.toast('MARKET CLOSED FOR YOU', 'Time up - come back and ride again'); this.endRun(false); return; }
    const mins = Math.floor(this.timeLeft / 60), secs = Math.ceil(this.timeLeft % 60);
    const atWell = (p.position.x - CX) ** 2 + (p.position.z - CZ) ** 2 < 16.5 && !p.vehicle && !this.game.dead;
    if (this.phase === 'flying') {
      this.flyT += d;
      const t = Math.min(1, this.flyT / FLIGHT_TIME);
      const x = this.fromX + (this.toX - this.fromX) * t;
      const z = this.fromZ + (this.toZ - this.fromZ) * t;
      const y = this.fromY + (this.toY - this.fromY) * t + Math.sin(t * Math.PI) * (this.peak - Math.max(this.fromY, this.toY));
      p.teleport(_v.set(x, y, z));
      p.facing = Math.atan2(this.toX - x, this.toZ - z);
      this.setHud(`SLUNG!  ${mins}:${String(secs).padStart(2, '0')}  stalls ${this.hit.filter(Boolean).length}/5`);
      if (t >= 1) this.land();
      return;
    }
    if (this.phase === 'recharge') {
      this.rechargeT -= d;
      this.setHud(`WELL RECHARGING ${Math.ceil(Math.max(0, this.rechargeT))}s  stalls ${this.hit.filter(Boolean).length}/5  misses ${this.misses}`);
      if (this.rechargeT <= 0) { this.phase = 'ready'; this.charge = 0; }
      return;
    }
    // ready / charging
    if (!atWell) { if (this.phase === 'charging') { this.phase = 'ready'; this.charge = 0; } this.chargeRing.setVisible(false); this.aimRing.setVisible(false); this.beam.setVisible(false); }
    else {
      (this.game as any).interact?.offer({ id: 'gravity-well-charge', x: CX, y: this.gy + 1, z: CZ, r: 4.2, priority: 9, hold: 60, label: this.phase === 'charging' ? `Charging ${Math.round(this.charge * 100)}% - release to sling` : 'Hold to charge the well - A/D aim', act: () => { /* polled from input.down */ } });
      this.aim += this.game.input.axis('KeyA', 'KeyD') * 1.6 * d;
      if (this.game.input.down('KeyE')) {
        if (this.phase !== 'charging') { this.phase = 'charging'; this.charge = 0; }
        this.charge = Math.min(1, this.charge + d / CHARGE_TIME);
        if (this.charge >= 1) { this.phase = 'ready'; this.charge = 1; this.launch(); }
      } else if (this.phase === 'charging') { this.launch(); }
      const dist = 13 + this.charge * 19;
      const lx = CX + Math.sin(this.aim) * dist, lz = CZ + Math.cos(this.aim) * dist;
      this.aimRing.setVisible(true);
      this.aimRing.set(lx, this.ground(lx, lz) + 0.15, lz, 1.8);
      this.chargeRing.setVisible(this.phase === 'charging');
      if (this.phase === 'charging') {
        this.chargeRing.set(CX, this.gy + 0.44, CZ, 1.2 + this.charge * 3);
        this.beam.setVisible(true);
        this.beam.setTRS(CX, this.gy + 0.4, CZ, 0.8 + this.charge * 0.5, 7 + this.charge * 3, 0.8 + this.charge * 0.5);
      } else { this.beam.setVisible(false); }
    }
    if (atWell) this.setHud(`HOLD E TO CHARGE  stalls ${this.hit.filter(Boolean).length}/5  ${mins}:${String(secs).padStart(2, '0')} left`);
    else this.setHud(`Return to the well  stalls ${this.hit.filter(Boolean).length}/5  ${mins}:${String(secs).padStart(2, '0')} left`);
  }

  dispose() {
    this.disposed = true;
    const p = this.game.player;
    if (p?.frozen) { p.frozen = false; p.velocity.set(0, 0, 0); }
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh && m.geometry) m.geometry.dispose(); });
    this.frontRing?.remove(); this.wellRing?.remove(); this.chargeRing?.remove(); this.aimRing?.remove(); this.beam?.remove();
    for (const h of this.pads) h.remove();
    this.stalls?.dispose();
    this.glowMat.dispose();
    this.hud?.remove();
    delete (this.game as any).gravityWellMarket;
  }
}

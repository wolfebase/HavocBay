import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge, takeUpTo } from '../core/Wallet';

// clearing: 24
// Lily Pad Leap - pads drift on the current and sink after a few seconds, so the chain
// keeps moving under you: hop pad to pad while each one is still afloat, reach the
// lotus ring riding on a live pad to bank it, and never get caught by a sinking pad.
const CX = -518, CZ = -1282, GY = 125.6;
const NEAR = 300;
const RUN_TIME = 240;
const PAD_HOMES: ReadonlyArray<readonly [number, number]> = [
  [CX - 7, CZ + 4], [CX - 3, CZ - 3], [CX + 3, CZ - 5], [CX + 7, CZ + 1], [CX + 1, CZ + 6],
];
const PAD_COLORS = [0x4caf50, 0x66bb44, 0x43a047, 0x7ac74f, 0x558b2f];
const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _p = new THREE.Vector3();
const _s = new THREE.Vector3();
const _up = new THREE.Vector3(0, 1, 0);
const _c = new THREE.Color();

interface PadState { x: number; z: number; y: number; scale: number; live: boolean; }

export class LilyPadLeap implements System {
  static anchor = { x: CX, z: CZ, r: 90 };
  private group = new THREE.Group();
  private pads!: InstBatch;
  private rings!: InstBatch;
  private shore: ReturnType<typeof inst.add> | null = null;
  private reeds: Array<ReturnType<typeof inst.add>> = [];
  private frog = new THREE.Group();
  private myGeos: THREE.BufferGeometry[] = [];
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#7ac74f', size: 8 };
  private disposed = false;
  private run = false;
  private timeLeft = 0;
  private ringsBanked = [false, false, false, false];
  private ringsGot = 0;
  private sunk = 0;
  private ax = PAD_HOMES[0][0];
  private az = PAD_HOMES[0][1];
  private onPad = -1;
  private hopT = 0;
  private prevLive = [true, true, true, true, true];
  private prevPadPos: Array<[number, number]> = PAD_HOMES.map(([x, z]) => [x, z] as [number, number]);
  private statePool: PadState[] = Array.from({ length: 5 }, () => ({ x: 0, z: 0, y: 0, scale: 1, live: true }));

  constructor(private game: Game) {
    (game as any).lilyPadLeap = this;
    this.group.name = 'lily-pad-leap';
    this.game.gfx.scene.add(this.group);
    this.build();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#b8f28a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.run) this.endRun(false); });
  }

  private build() {
    const pondGeo = new THREE.CircleGeometry(11, 40).rotateX(-Math.PI / 2);
    this.myGeos.push(pondGeo);
    const pond = new THREE.Mesh(pondGeo, mats.std({ color: 0x2e7d8c, roughness: 0.3, metalness: 0.15 }));
    pond.position.set(CX, GY + 0.08, CZ);
    pond.receiveShadow = true;
    this.group.add(pond);
    this.shore = inst.add('ring', { x: CX, y: GY + 0.12, z: CZ, scale: 11.3, color: 0xd8c98a, owner: this.group });
    for (let i = 0; i < 7; i++) {
      const a = (i / 7) * Math.PI * 2 + 0.3;
      const r = 12.2 + (i % 2) * 0.7;
      this.reeds.push(inst.add('cone', {
        x: CX + Math.cos(a) * r, y: GY, z: CZ + Math.sin(a) * r,
        sx: 0.35, sy: 1.6 + (i % 3) * 0.4, sz: 0.35, color: 0x4e9a3d, owner: this.group,
      }));
    }
    props.add(this.group, 'stall', { x: CX - 13, y: GY, z: CZ + 11, rotY: 0.5, text: 'LILY LEAP', color: 0x4caf50 });
    props.add(this.group, 'lamp', { x: CX + 12, y: GY, z: CZ + 10, color: 0xfff0b8 });
    props.add(this.group, 'floodlight', { x: CX - 12, y: GY, z: CZ - 10, rotY: Math.PI / 3, color: 0xf0b01c });
    props.add(this.group, 'bench', { x: CX + 13, y: GY, z: CZ + 4, rotY: -Math.PI / 2, color: 0x8a5a3a });
    if (!inst.hasKind('lilypad-leap')) {
      const g = new THREE.CylinderGeometry(1, 1.08, 0.14, 20);
      this.myGeos.push(g);
      inst.defineKind('lilypad-leap', g, mats.std({ color: 0xffffff, roughness: 0.7 }), 2);
    }
    this.pads = inst.batch('lilypad-leap', 5, { owner: this.group, base: new THREE.Matrix4().makeScale(1.5, 1, 1.5) });
    for (let i = 0; i < 5; i++) this.pads.setColorAt(i, _c.setHex(PAD_COLORS[i]));
    this.rings = inst.batch('hoop', 4, { owner: this.group, base: new THREE.Matrix4().makeScale(0.85, 0.85, 0.85), color: 0xffd23f });
    this.buildFrog();
    this.frog.visible = false;
    this.group.add(this.frog);
  }

  private buildFrog() {
    const body = new THREE.Mesh(new THREE.SphereGeometry(0.34, 12, 9), mats.std({ color: 0x5cb531, roughness: 0.6 }));
    body.scale.set(1, 0.62, 1.15);
    body.position.y = 0.24;
    const head = new THREE.Mesh(new THREE.SphereGeometry(0.22, 10, 8), mats.std({ color: 0x6fce3d, roughness: 0.6 }));
    head.position.set(0, 0.36, 0.34);
    const eyeL = new THREE.Mesh(new THREE.SphereGeometry(0.075, 8, 6), mats.std({ color: 0xffffff, roughness: 0.3 }));
    eyeL.position.set(-0.1, 0.52, 0.42);
    const eyeR = eyeL.clone();
    eyeR.position.x = 0.1;
    const footL = new THREE.Mesh(new THREE.SphereGeometry(0.13, 8, 6), mats.std({ color: 0x4e9a2f, roughness: 0.7 }));
    footL.scale.set(1.3, 0.5, 1);
    footL.position.set(-0.32, 0.07, 0.05);
    const footR = footL.clone();
    footR.position.x = 0.32;
    for (const m of [body, head, eyeL, footL]) this.myGeos.push(m.geometry);
    for (const m of [body, head, eyeL, eyeR, footL, footR]) this.frog.add(m);
    this.frog.position.set(this.ax, GY + 0.2, this.az);
  }

  private padState(i: number, t: number, out: PadState): PadState {
    const life = i === 0 ? 12 : 7 + i * 0.6;
    const total = life + 1.2 + 1.6;
    const cycle = (t + i * 2.3 + 1.1) % total;
    const [hx, hz] = PAD_HOMES[i];
    out.x = hx + Math.sin(t * 0.32 + i * 1.7) * 1.7;
    out.z = hz + Math.cos(t * 0.24 + i * 2.1) * 1.3;
    if (cycle < life) { out.live = true; out.scale = 1; out.y = GY + 0.16 + Math.sin(t * 1.4 + i) * 0.04; }
    else if (cycle < life + 1.2) { const k = (cycle - life) / 1.2; out.live = false; out.scale = Math.max(0.05, 1 - k); out.y = GY + 0.16 - k * 0.5; }
    else { out.live = false; out.scale = 0.05; out.y = GY - 0.4; }
    return out;
  }

  private openNow(): boolean { const h = this.game.gfx.timeOfDay; return h >= 9 && h < 18; }

  start() {
    if (this.run || this.disposed) return;
    if (!charge(this.game, PAY.petty, 'lily leap entry')) { this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars needed`); return; }
    this.run = true;
    this.timeLeft = RUN_TIME;
    this.ringsBanked = [false, false, false, false];
    this.ringsGot = 0;
    this.sunk = 0;
    this.onPad = -1;
    this.hopT = 0;
    const s: PadState = { x: 0, z: 0, y: 0, scale: 1, live: true };
    this.padState(0, this.game.time, s);
    this.ax = s.x; this.az = s.z;
    for (let i = 0; i < 4; i++) this.rings.setColorAt(i, _c.setHex(0xffd23f));
    this.frog.visible = true;
    this.game.bus.emit('mission', { kind: 'start', id: 'lily-pad-leap', text: 'Hop the drifting pads, bank 4 lotus rings' });
    this.game.hud.toast('LILY LEAP', 'Hop the pads - bank 4 lotus rings');
    this.setHud(`LILY LEAP 0/4 - ${RUN_TIME}s`);
  }

  stop() { this.endRun(false); }

  private endRun(award: boolean) {
    if (!this.run) return;
    this.run = false;
    this.frog.visible = false;
    this.setHud('');
    if (!award) { this.game.bus.emit('mission', { kind: 'fail', id: 'lily-pad-leap' }); return; }
    if (this.ringsGot >= 4) {
      if (this.sunk === 0) {
        this.game.bus.emit('cash', { amount: PAY.score, reason: 'lily leap perfect' });
        this.game.hud.toast('PERFECT LEAP', `+${PAY.score} dollars - no pad sank`);
      } else {
        this.game.bus.emit('cash', { amount: PAY.job, reason: 'lily leap' });
        this.game.hud.toast('ALL RINGS', `+${PAY.job} dollars`);
      }
      this.game.bus.emit('mission', { kind: 'pass', id: 'lily-pad-leap' });
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'lily-pad-leap' });
      this.game.hud.toast('LEAP OVER', `${this.ringsGot}/4 rings banked`);
    }
  }

  busy(): boolean { return this.run; }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) return;
    const d = Math.min(dt, 0.05);
    const t = this.game.time;
    const states = this.statePool;
    for (let i = 0; i < 5; i++) {
      const s = this.padState(i, t, states[i]);
      _q.identity();
      _m.compose(_p.set(s.x, s.y, s.z), _q, _s.set(s.scale, 1, s.scale));
      this.pads.setMatrixAt(i, _m);
    }
    const pp = this.game.player.position;
    for (let r = 0; r < 4; r++) {
      const pad = states[r + 1];
      const a = t * 0.4 + r * 1.7;
      const rx = pad.x + Math.cos(a) * 1.05, rz = pad.z + Math.sin(a) * 1.05;
      const yaw = Math.atan2(pp.x - rx, pp.z - rz);
      _q.setFromAxisAngle(_up, yaw);
      _m.compose(_p.set(rx, GY + 0.9, rz), _q, _s.set(1, 1, 1));
      this.rings.setMatrixAt(r, _m);
    }
    if (!this.run) {
      this.setHud('');
      if (this.openNow() && !this.game.player.vehicle && !this.game.dead &&
        (pp.x - (CX - 13)) ** 2 + (pp.z - (CZ + 11)) ** 2 < 36) {
        (this.game as any).interact?.offer({
          id: 'lily-pad-leap', x: CX - 13, y: GY + 1, z: CZ + 11, r: 4, priority: 3,
          label: `Lily Pad Leap - ${PAY.petty} dollars entry`,
          act: () => this.start(),
        });
      }
      this.game.frameBlips.push(this.blip);
      return;
    }
    this.timeLeft -= d;
    if (this.timeLeft <= 0) { this.endRun(true); return; }
    const mx = this.game.input.axis('KeyA', 'KeyD');
    const mz = this.game.input.axis('KeyW', 'KeyS');
    let on = -1;
    for (let i = 0; i < 5; i++) {
      if (states[i].live && (this.ax - states[i].x) ** 2 + (this.az - states[i].z) ** 2 < 2.25) on = i;
    }
    if (on !== this.onPad) {
      if (on >= 0 && this.onPad >= 0) this.hopT = 0.35;
      this.onPad = on;
    }
    if (on >= 0) {
      const prev = this.prevPadPos[on];
      this.ax += states[on].x - prev[0];
      this.az += states[on].z - prev[1];
      const off = Math.hypot(this.ax - states[on].x, this.az - states[on].z);
      if (off > 1.35) { const k = 1.35 / off; this.ax = states[on].x + (this.ax - states[on].x) * k; this.az = states[on].z + (this.az - states[on].z) * k; }
    }
    const speed = on >= 0 ? 5.2 : 2.6;
    if (mx !== 0 || mz !== 0) {
      const len = Math.hypot(mx, mz);
      this.ax += (mx / len) * speed * d;
      this.az += (mz / len) * speed * d;
      const dc = Math.hypot(this.ax - CX, this.az - CZ);
      if (dc > 10.5) { this.ax = CX + (this.ax - CX) * (10.5 / dc); this.az = CZ + (this.az - CZ) * (10.5 / dc); }
    }
    for (let i = 0; i < 5; i++) {
      if (this.prevLive[i] && !states[i].live && this.onPad === i) {
        this.sunk++;
        const took = takeUpTo(this.game, PAY.petty, 'pad sank');
        this.game.hud.toast('PAD SANK', took > 0 ? `-${PAY.petty} dollars` : 'Splash!');
        (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.4, position: _p.set(this.ax, GY + 1, this.az) });
        this.onPad = -1;
        this.ax = CX; this.az = CZ + 9;
      }
      this.prevLive[i] = states[i].live;
      this.prevPadPos[i] = [states[i].x, states[i].z];
    }
    if (on >= 1 && on <= 4 && !this.ringsBanked[on - 1]) {
      const r = on - 1;
      const a = t * 0.4 + r * 1.7;
      const rx = states[on].x + Math.cos(a) * 1.05, rz = states[on].z + Math.sin(a) * 1.05;
      if ((this.ax - rx) ** 2 + (this.az - rz) ** 2 < 1.82) {
        this.ringsBanked[r] = true;
        this.ringsGot++;
        this.rings.setColorAt(r, _c.setHex(0x3cdc5a));
        this.game.bus.emit('cash', { amount: PAY.petty, reason: 'lotus ring' });
        this.game.hud.toast('LOTUS RING', `+${PAY.petty} dollars - ${this.ringsGot}/4`);
        (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: _p.set(rx, GY + 1, rz) });
        if (this.ringsGot >= 4) { this.endRun(true); return; }
      }
    }
    if (this.hopT > 0) this.hopT = Math.max(0, this.hopT - d);
    const hopY = this.hopT > 0 ? Math.sin((1 - this.hopT / 0.35) * Math.PI) * 0.5 : 0;
    const onY = on >= 0 ? states[on].y : GY + 0.1;
    this.frog.position.set(this.ax, onY + 0.15 + hopY, this.az);
    this.frog.rotation.y = mx !== 0 ? (mx > 0 ? Math.PI / 2 : -Math.PI / 2) : mz < 0 ? Math.PI : 0;
    this.setHud(this.sunk > 0
      ? `LILY LEAP ${this.ringsGot}/4 - ${Math.ceil(this.timeLeft)}s - ${this.sunk} sunk`
      : `LILY LEAP ${this.ringsGot}/4 - ${Math.ceil(this.timeLeft)}s`);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  debug() {
    return { active: this.run, visible: this.group.visible, rings: this.ringsGot, sunk: this.sunk, open: this.openNow(), timeLeft: Math.ceil(this.timeLeft) };
  }

  dispose() {
    this.disposed = true;
    this.run = false;
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    this.pads?.dispose();
    this.rings?.dispose();
    this.shore?.remove();
    for (const h of this.reeds) h.remove();
    this.hud?.remove();
    delete (this.game as any).lilyPadLeap;
  }
}

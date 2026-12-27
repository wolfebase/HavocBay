/**
 * S2454 - Magnet Wash: pull the dirt onto the pad, not through it.
 * The fun is polarity that flips - dirt clumps orbit your car, attracted
 * while the magnet is on and blown away when it overcharges, so you pulse
 * the magnet and steer the dirt onto the wash pads. Hold E (or the prompt)
 * to pulse: magnet on 2 s, off 2 s. Hold past 4 s and it overcharges -
 * clumps scatter off the lot and the perfect bonus is lost. A clump that
 * settles slowly on a pad banks PAY.petty; all 4 pads pay PAY.job, and
 * all 4 with no overcharge pays PAY.score instead. Flat lot at
 * (612, -69), ground y 0, open 09:00-19:00, 4-minute run. Show spot:
 * 567,2,-96,611,2,-70.
 */
import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { mats } from '../render/Mats';
import { BeltGround } from '../world/BeltGround';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge, takeUpTo } from '../core/Wallet';

const CX = 612, CZ = -69;
const NEAR = 300;
const RUN_S = 240;
const PULSE_ON = 2, PULSE_OFF = 2, OVER_S = 4;
const PAD_R = 3.1, LOT_R = 22;
const _m = new THREE.Matrix4();
const _c = new THREE.Color();
const DIRT = [0x7a5230, 0x8a5f38, 0x6b4423, 0x9a6a3a, 0x5f3d20, 0x86603a, 0x75502e, 0x96683c];

interface Clump { x: number; z: number; vx: number; vz: number; angle: number; radius: number; scale: number; state: 'orbit' | 'free' | 'banked' | 'lost'; respawnT: number; }

export class MagnetWash implements System {
  static anchor = { x: CX, z: CZ, r: 90 };
  static spot = [567, 2, -96, 611, 2, -70];
  private group = new THREE.Group();
  private runGroup = new THREE.Group();
  private clumps: Clump[] = [];
  private batch: ReturnType<typeof inst.batch> | null = null;
  private padRings: InstHandle[] = [];
  private padDiscs: InstHandle[] = [];
  private padFilled = [false, false, false, false];
  private carRing!: InstHandle;
  private startRing!: InstHandle;
  private coilMat = mats.uniqueBasic({ color: 0x35e0ff, transparent: true, opacity: 0.35 });
  private coil: THREE.Mesh | null = null;
  private blip: Blip = { x: CX, z: CZ, color: '#35e0ff', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private car: Vehicle | null = null;
  private timeLeft = RUN_S;
  private holdT = 0;
  private held = false;
  private magnetOn = false;
  private overcharged = false;
  private overThisHold = false;
  private banked = 0;
  private idleT = 0;
  private belt: BeltGround | null = null;

  constructor(private game: Game) {
    (game as any).magnetWash = this;
    this.group.name = 'magnet-wash';
    this.runGroup.name = 'magnet-wash-run';
    this.runGroup.visible = false;
    this.group.add(this.runGroup);
    this.game.gfx.scene.add(this.group);
    this.build();
    this.startRing = inst.add('ring', { x: CX, y: 0.06, z: CZ + 18, scale: 3, color: 0x35e0ff, owner: this.group });
    this.carRing = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 4, color: 0x35e0ff, owner: this.group, visible: false });
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2 + 0.4;
      const r = 9 + (i % 3) * 5;
      this.clumps.push({ x: CX + Math.sin(a) * r, z: CZ + Math.cos(a) * r, vx: 0, vz: 0, angle: a, radius: r, scale: 0.85 + (i % 3) * 0.15, state: 'orbit', respawnT: 0 });
    }
    this.batch = inst.batch('sphere', 8, { owner: this.group, base: new THREE.Matrix4().makeScale(1, 1, 1), color: 0x7a5230 });
    for (let i = 0; i < 8; i++) this.batch.setColorAt(i, _c.setHex(DIRT[i]));
    const pads: [number, number][] = [[CX - 16, CZ - 16], [CX + 16, CZ - 16], [CX - 16, CZ + 16], [CX + 16, CZ + 16]];
    for (const [px, pz] of pads) {
      this.padRings.push(inst.add('ring', { x: px, y: 0.07, z: pz, scale: PAD_R + 0.4, color: 0x35e0ff, owner: this.runGroup }));
      this.padDiscs.push(inst.add('disc', { x: px, y: 0.05, z: pz, scale: PAD_R, color: 0x1a6f8a, owner: this.runGroup }));
    }
    this.spawnCar();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#aef2ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.stop(); });
    try {
      const phone = (this.game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'magnet-wash', name: 'MAGNET WASH', glyph: 'M', bg: '#0e4a5e',
        rows: () => [
          { t: 'Magnet Wash', s: this.active ? `${this.banked}/4 pads - ${Math.ceil(this.timeLeft)}s${this.overcharged ? ' - overcharged' : ''}` : this.isOpen() ? `Pulse the dirt onto 4 pads - ${PAY.petty} dollars entry` : 'Open 09:00-19:00', c: '#35e0ff' },
          { t: 'Start a wash run', s: this.active ? 'Run live' : `4 minutes - each pad ${PAY.petty} dollars`, act: () => this.start() },
        ],
      });
    } catch { /* phone optional */ }
    this.buildIdea();
    this.belt = new BeltGround(game.gfx.scene, { name: 'MAGNET WASH', x0: 578, x1: 643, z0: -102, z1: -38, hole: [592.4, 631.6, -88.7, -49.3], gate: ['w', -99.5], path: [[505.6, -99.5]], floor: 'paving', edge: 'fence', trees: [[647, -100], [574, -40], [647, -40], [574, -70]], tree: 'round', people: [[580, -101, 0.8], [580, -98, 3.1], [579, -92, 1], [586, -100, -0.7]] });
  }

  private buildIdea() {
    let base = 0; try { const y = this.game.city.heightAt(581, -90); if (Number.isFinite(y)) base = y; } catch { /* flat */ }
    const tintG = (g: THREE.BufferGeometry, hex: number) => { const n = g.getAttribute('position').count; const c = new THREE.Color(hex); const a = new Float32Array(n * 3); for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; } g.setAttribute('color', new THREE.BufferAttribute(a, 3)); return g; };
    const flatG = (g: THREE.BufferGeometry) => { const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n; };
    const parts: THREE.BufferGeometry[] = [];
    parts.push(tintG(flatG(new THREE.CylinderGeometry(0.7, 0.8, 0.18, 16).translate(581, base + 0.09, -90)), 0x9a968c));
    const body = new THREE.SphereGeometry(0.55, 14, 10).scale(1, 0.85, 1.25).translate(581, base + 0.75, -90); parts.push(tintG(flatG(body), 0xffc93c));
    const head = new THREE.SphereGeometry(0.36, 12, 9).translate(581, base + 1.32, -90.28); parts.push(tintG(flatG(head), 0xffc93c));
    const beak = new THREE.ConeGeometry(0.16, 0.4, 10).rotateX(-Math.PI / 2).translate(581, base + 1.28, -90.72); parts.push(tintG(flatG(beak), 0xe8761a));
    const tail = new THREE.ConeGeometry(0.18, 0.45, 8).rotateX(Math.PI / 2.4).translate(581, base + 1.02, -89.32); parts.push(tintG(flatG(tail), 0xffb51e));
    for (const [dx, dz] of [[-0.2, 0.22], [0.18, 0.3], [-0.06, 0.42], [0.26, 0.12]] as const) {
      const drop = new THREE.SphereGeometry(0.07, 7, 5).translate(581 + dx, base + 1.17 - dz * 0.12, -90 + dz); parts.push(tintG(flatG(drop), 0xa8e8ff));
    }
    for (const dx of [-0.16, 0.16]) { const eye = new THREE.SphereGeometry(0.06, 8, 6).translate(581 + dx, base + 1.44, -90.56); parts.push(tintG(flatG(eye), 0x15181c)); }
    const geo = mergeGeometries(parts, false); parts.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.6 }));
    mesh.castShadow = false; mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
  }

  private build() {
    // 40 x 40 m dark asphalt, border vertices pulled in for an uneven edge.
    const slabGeo = new THREE.BoxGeometry(40, 0.18, 40, 8, 1, 8);
    const sp = slabGeo.attributes.position;
    for (let i = 0; i < sp.count; i++) {
      const px = sp.getX(i), pz = sp.getZ(i);
      if (Math.abs(px) >= 19.99 || Math.abs(pz) >= 19.99) {
        const pull = 0.4 + ((i * 37) % 10) * 0.14;
        if (Math.abs(px) >= 19.99) sp.setX(i, Math.sign(px) * (Math.abs(px) - pull));
        if (Math.abs(pz) >= 19.99) sp.setZ(i, Math.sign(pz) * (Math.abs(pz) - pull * 0.7));
      }
    }
    sp.needsUpdate = true;
    const slab = new THREE.Mesh(slabGeo, mats.std({ color: 0x2e3236, roughness: 0.95 }));
    slab.position.set(CX, 0.09, CZ); slab.receiveShadow = true; slab.castShadow = false;
    slab.matrixAutoUpdate = false; slab.updateMatrix();
    this.group.add(slab);
    // magnet coil tower at the centre of the lot
    const post = new THREE.Mesh(new THREE.CylinderGeometry(0.35, 0.5, 3.2, 10), mats.std({ color: 0x3a4148, roughness: 0.5, metalness: 0.7 }));
    post.position.set(CX, 1.6, CZ); post.castShadow = false; this.group.add(post);
    this.coil = new THREE.Mesh(new THREE.TorusGeometry(1.5, 0.22, 10, 24).rotateX(Math.PI / 2), this.coilMat);
    this.coil.position.set(CX, 3.4, CZ); this.coil.castShadow = false; this.group.add(this.coil);
    const cap = new THREE.Mesh(new THREE.SphereGeometry(0.45, 12, 9), mats.basic({ color: 0x9ff6ff }));
    cap.position.set(CX, 4.1, CZ); this.group.add(cap);
    props.add(this.group, 'stall', { x: CX, z: CZ + 18, rotY: Math.PI, text: 'MAGNET\nWASH', color: 0x4a5a66 });
    props.add(this.group, 'lamp', { x: CX - 24, z: CZ - 24 });
    props.add(this.group, 'lamp', { x: CX + 24, z: CZ + 24 });
    props.add(this.group, 'floodlight', { x: CX + 24, z: CZ - 24, rotY: -Math.PI / 4 });
    props.add(this.group, 'floodlight', { x: CX - 24, z: CZ + 24, rotY: Math.PI / 4 });
    props.add(this.group, 'crates', { x: CX - 25, z: CZ + 6, rotY: 0.4 });
    props.add(this.group, 'barrels', { x: CX + 25, z: CZ - 6, rotY: -0.3 });
    props.add(this.group, 'cones', { x: CX - 26, z: CZ - 26, rotY: 0.6 });
    props.add(this.group, 'tyres', { x: CX + 25, z: CZ + 12, color: 0x35e0ff });
  }

  private isOpen(): boolean { const h = this.game.gfx.timeOfDay; return h >= 9 && h < 19; }

  private spawnCar() {
    if (this.car && !this.car.destroyed) return;
    try {
      const kind = 'sports' in VEHICLE_SPECS ? 'sports' : 'sedan' in VEHICLE_SPECS ? 'sedan' : 'van';
      this.car = this.game.spawnVehicle(kind, new THREE.Vector3(CX + 2, 0.9, CZ + 4), 0, 0x35a8d8);
      this.car.input.handbrake = true; this.car.input.throttle = 0; this.car.input.steer = 0;
    } catch { this.car = null; }
  }

  start() {
    if (this.active || this.disposed) return;
    if (!this.isOpen()) { this.game.hud.toast('MAGNET WASH CLOSED', 'Opens 09:00-19:00'); return; }
    if (!charge(this.game, PAY.petty, 'magnet wash entry')) { this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars entry needed`); return; }
    this.spawnCar();
    this.active = true; this.timeLeft = RUN_S; this.banked = 0;
    this.holdT = 0; this.held = false; this.magnetOn = false;
    this.overcharged = false; this.overThisHold = false;
    this.runGroup.visible = true;
    this.padFilled = [false, false, false, false];
    for (let i = 0; i < 4; i++) { this.padRings[i].setColor(0x35e0ff); this.padDiscs[i].setColor(0x1a6f8a); }
    for (const c of this.clumps) { c.state = 'orbit'; c.vx = 0; c.vz = 0; c.respawnT = 0; c.x = CX + Math.sin(c.angle) * c.radius; c.z = CZ + Math.cos(c.angle) * c.radius; }
    this.carRing.setVisible(true);
    this.game.bus.emit('mission', { kind: 'start', id: 'magnet-wash', text: 'Pulse the magnet - pull dirt onto all 4 pads' });
    this.game.hud.toast('MAGNET ON', 'Hold the prompt: 2 s on, 2 s off. Drive onto a pad, do not hold past 4 s.');
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.4, position: new THREE.Vector3(CX, 1, CZ) }); } catch { /* audio optional */ }
  }

  stop() { if (this.active) this.endRun(false, 'Run stopped'); }
  cancel() { this.stop(); }
  abort() { this.stop(); }

  busy(): boolean { return this.active; }

  private endRun(won: boolean, why: string) {
    if (!this.active) return;
    this.active = false; this.held = false; this.magnetOn = false; this.holdT = 0;
    this.runGroup.visible = false;
    this.carRing.setVisible(false);
    if (this.coil) this.coil.visible = false;
    this.setHud('');
    if (won) {
      const bonus = this.overcharged ? PAY.job : PAY.score;
      this.game.bus.emit('cash', { amount: bonus, reason: 'magnet wash all pads' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'magnet-wash', text: `All 4 pads - +${bonus} dollars` });
      this.game.hud.toast('ALL 4 PADS!', `+${bonus} dollars${this.overcharged ? ' (overcharged - no clean bonus)' : ' - clean pulse!'}`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'magnet-wash', text: `${why} - ${this.banked}/4 pads` });
      this.game.hud.toast('WASH OVER', `${why} - ${this.banked}/4 pads banked`);
    }
  }

  private overcharge() {
    this.overcharged = true; this.overThisHold = true; this.magnetOn = false;
    const src = this.carSource();
    for (const c of this.clumps) {
      if (c.state === 'banked' || c.state === 'lost') continue;
      const dx = c.x - src.x, dz = c.z - src.z, d = Math.hypot(dx, dz) || 1;
      const push = 13 + Math.random() * 4;
      c.vx = (dx / d) * push + (Math.random() - 0.5) * 4;
      c.vz = (dz / d) * push + (Math.random() - 0.5) * 4;
      c.state = 'free';
    }
    takeUpTo(this.game, PAY.petty, 'magnet overcharge');
    this.game.hud.toast('OVERCHARGED!', 'Dirt blown off the lot - release to reset the magnet');
    this.game.wanted?.addHeat?.(15);
    try { (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/impactMetal_medium_000.ogg', { volume: 0.5, position: new THREE.Vector3(src.x, 1, src.z) }); } catch { /* audio optional */ }
  }

  private carSource() { const v = this.game.player.vehicle; return v && !v.destroyed ? v.position : this.game.player.position; }

  private stepClumps(d: number) {
    const src = this.carSource();
    for (let i = 0; i < this.clumps.length; i++) {
      const c = this.clumps[i];
      if (c.state === 'banked') { if (this.batch) _m.makeScale(0.001, 0.001, 0.001).setPosition(c.x, 0.6, c.z), this.batch.setMatrixAt(i, _m); continue; }
      if (c.state === 'lost') {
        c.respawnT -= d;
        if (c.respawnT <= 0 && this.active) { c.state = 'orbit'; c.angle = Math.random() * Math.PI * 2; c.radius = 9 + Math.random() * 10; c.x = CX + Math.sin(c.angle) * c.radius; c.z = CZ + Math.cos(c.angle) * c.radius; c.vx = 0; c.vz = 0; }
        else if (this.batch) _m.makeScale(0.001, 0.001, 0.001).setPosition(c.x, 0.6, c.z), this.batch.setMatrixAt(i, _m);
        continue;
      }
      if (!this.active) {
        c.angle += d * 0.28;
        c.x = CX + Math.sin(c.angle) * c.radius; c.z = CZ + Math.cos(c.angle) * c.radius; c.vx = 0; c.vz = 0;
      } else {
        const dx = src.x - c.x, dz = src.z - c.z, dist = Math.hypot(dx, dz);
        if (this.magnetOn && dist > 0.01) {
          const pull = 16 * Math.min(1, 14 / (dist + 4));
          c.vx += (dx / dist) * pull * d; c.vz += (dz / dist) * pull * d;
        }
        const drag = Math.exp(-(this.magnetOn ? 0.35 : 1.3) * d);
        c.vx *= drag; c.vz *= drag;
        const sp = Math.hypot(c.vx, c.vz);
        if (sp > 8) { c.vx *= 8 / sp; c.vz *= 8 / sp; }
        c.x += c.vx * d; c.z += c.vz * d;
        // pad check: settle slowly, do not fly through
        for (let pi = 0; pi < 4; pi++) {
          if (this.padFilled[pi]) continue;
          const px = CX + (pi % 2 === 0 ? -16 : 16), pz = CZ + (pi < 2 ? -16 : 16);
          if ((c.x - px) ** 2 + (c.z - pz) ** 2 < PAD_R * PAD_R && Math.hypot(c.vx, c.vz) < 5.5) { this.bankClump(i, pi, c); break; }
        }
        if ((c.x - CX) ** 2 + (c.z - CZ) ** 2 > LOT_R * LOT_R) { c.state = 'lost'; c.respawnT = 5; }
      }
      if (this.batch) {
        if ((c.state as string) === 'banked') _m.makeScale(0.001, 0.001, 0.001).setPosition(c.x, 0.6, c.z);
        else { const s = c.scale; _m.makeScale(s, s * 0.7, s).setPosition(c.x, 0.55, c.z); }
        this.batch.setMatrixAt(i, _m);
      }
    }
    if (this.batch) this.batch.instanceMatrix.needsUpdate = true;
  }

  private bankClump(idx: number, pad: number, c: Clump) {
    c.state = 'banked'; c.vx = 0; c.vz = 0;
    this.padFilled[pad] = true; this.banked++;
    this.padRings[pad].setColor(0x3cdc5a); this.padDiscs[pad].setColor(0x1d6b3a);
    this.game.bus.emit('cash', { amount: PAY.petty, reason: 'magnet wash pad' });
    this.game.hud.toast(`PAD ${this.banked}/4 WASHED`, `+${PAY.petty} dollars - ${4 - this.banked} pads to go`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/click_001.ogg', { volume: 0.4, position: new THREE.Vector3(c.x, 1, c.z) }); } catch { /* audio optional */ }
    if (this.banked >= 4) this.endRun(true, '');
  }

  update(dt: number) {
    this.belt?.tick(this.game);
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    this.group.visible = dx * dx + dz * dz < NEAR * NEAR;
    if (!this.group.visible) return;
    this.idleT += d;
    if (this.coil) {
      this.coil.visible = true;
      this.coil.rotation.y = this.idleT * (this.magnetOn ? 3.2 : 0.7);
      this.coilMat.opacity = this.magnetOn ? 0.85 : this.active ? 0.45 : 0.3;
    }
    if (this.active) {
      this.timeLeft -= d;
      if (this.timeLeft <= 0) { this.endRun(false, 'Time ran out'); return; }
      // magnet pulse: poll the hold (the prompt is hold:3600, like DeadmansThrottle)
      this.held = !!this.game.input.down('KeyE');
      if (this.held) {
        this.holdT += d;
        if (this.holdT >= OVER_S && !this.overThisHold) this.overcharge();
        else if (!this.overThisHold) this.magnetOn = (this.holdT % (PULSE_ON + PULSE_OFF)) < PULSE_ON;
        else this.magnetOn = false;
      } else {
        this.holdT = 0; this.overThisHold = false; this.magnetOn = false;
      }
      const src = this.carSource();
      this.carRing.set(src.x, 0.07, src.z, this.magnetOn ? 5.5 : this.overThisHold ? 6 : 3.4);
      this.carRing.setColor(this.overThisHold ? 0xff4433 : this.magnetOn ? 0x35e0ff : 0xffa03c);
      this.game.frameBlips.push(this.blip);
      (this.game as any).interact?.offer({
        id: 'magnet-wash-pulse', x: src.x, y: 1, z: src.z, r: 10, priority: 6, vehicleOk: true, hold: 3600,
        label: this.overThisHold ? 'OVERCHARGED - release to reset' : this.magnetOn ? 'MAGNET ON - drive onto a pad' : 'HOLD MAGNET - pulse, do not hold past 4 s',
        act: () => { /* hold only: update() reads KeyE */ },
      });
      this.stepClumps(d);
      if (this.active) this.setHud(`MAGNET WASH ${this.banked}/4 pads - ${Math.ceil(this.timeLeft)}s${this.magnetOn ? ' - PULLING' : this.held ? ' - CHARGING' : ' - HOLD TO PULSE'}${this.overcharged ? ' - OVERCHARGED' : ''}`);
    } else {
      this.stepClumps(d);
      const p = this.game.player.position;
      const nearStall = (p.x - CX) ** 2 + (p.z - (CZ + 18)) ** 2 < 81;
      this.startRing.setColor(this.isOpen() ? 0x35e0ff : 0x666666);
      this.setHud(nearStall ? (this.isOpen() ? `MAGNET WASH - ${PAY.petty} dollars entry, 4 minutes, all 4 pads pays ${PAY.score} dollars` : 'MAGNET WASH - opens 09:00-19:00') : '');
      if (nearStall && !this.game.dead) {
        (this.game as any).interact?.offer({
          id: 'magnet-wash-start', x: CX, y: 1, z: CZ + 18, r: 6, priority: 3, vehicleOk: true, hold: 1.2,
          label: this.isOpen() ? `Magnet Wash - ${PAY.petty} dollars, 4 minutes` : 'Magnet Wash - opens 09:00-19:00',
          act: () => this.start(),
        });
      }
      if (this.isOpen() || this.car) this.game.frameBlips.push(this.blip);
    }
  }

  debug() {
    return { active: this.active, visible: this.group.visible, banked: this.banked, magnetOn: this.magnetOn, overcharged: this.overcharged, timeLeft: Math.ceil(this.timeLeft) };
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  dispose() {
    this.belt?.dispose(); this.belt = null;
    this.disposed = true;
    this.active = false;
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) { try { this.game.removeVehicle(this.car); } catch { /* already gone */ } }
    this.car = null;
    this.batch?.dispose(); this.batch = null;
    for (const h of this.padRings) h.remove();
    for (const h of this.padDiscs) h.remove();
    this.startRing?.remove(); this.carRing?.remove();
    this.hud?.remove();
    this.game.gfx.scene.remove(this.group);
    this.coilMat.dispose();
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh && !((m as any).userData?.shared)) m.geometry.dispose(); });
    delete (this.game as any).magnetWash;
  }
}

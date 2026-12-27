import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import { VEHICLE_SPECS } from '../entities/Vehicle';
import { mats } from '../render/Mats';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { prop } from '../render/PropInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';

const CX = 176, CZ = 190; // east pavement of street x=164
const NEAR = 300;
const SESSION = 240;
const OPEN_HOUR = 11, CLOSE_HOUR = 19;
// One ring behind the other along the east pavement: all x 176..178 (kerb at x = 173), z 186..240.
// Ring radius 2.2 m, cones +-1.6 m, barriers 3 m wide: every west edge stays at x >= 173.8.
const RING_X = [177, 178, 176, 178, 177, 176];
const RING_Z = [190, 198, 206, 214, 222, 230];
const SPLASH_R = 3.4;
const CHAIN_DELAY = 1.2;

interface Fx { h: { set(x: number, y: number, z: number, s: number): unknown; setColor(c: number): unknown; setVisible(v: boolean): unknown }; t: number; life: number; x: number; z: number; vx: number; vz: number; vy: number }

const _m = new THREE.Matrix4();
const _m2 = new THREE.Matrix4();
const _c = new THREE.Color();

export class MudPitChain implements System {
  static anchor = { x: CX, z: CZ, r: 80 };
  private group = new THREE.Group();
  private run = new THREE.Group();
  private rings!: InstBatch;
  private restRing: InstHandle | null = null;
  private splash!: InstBatch;
  private cones!: InstBatch;
  private done = new Array<boolean>(6).fill(false);
  private cars: Vehicle[] = [];
  private fallbackCars: THREE.Group[] = [];
  private fx: Fx[] = [];
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#8a5a2b', size: 9 };
  private active = false;
  private timeLeft = 0;
  private chain = 0;
  private next = 0;
  private pendingT = -1;
  private stuckT = 0;
  private stuckFired = false;
  private visAcc = 0;
  private disposed = false;

  constructor(private game: Game) {
    (game as any).mudPitChain = this;
    this.group.name = 'mud-pit-chain';
    this.run.name = 'mud-pit-run';
    this.run.visible = false;
    this.group.add(this.run);
    this.game.gfx.scene.add(this.group);
    this.build();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#d8b06a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
  }

  private ringPos(i: number): readonly [number, number] { return [RING_X[i], RING_Z[i]]; }

  private build() {
    // At rest: only the MUD sign and a 2.5 m ring at the pit edge (x 173.5..178.5, east of the kerb).
    // Everything else is run-only.
    // At rest: only a warm-white MUD neon sign and one 2.5 m ring at (176, 190).
    props.add(this.group, 'neon', { x: CX, y: 3.4, z: CZ, text: 'MUD', color: 0xffe8b0 });
    this.restRing = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 2.5, color: 0xffe8b0, owner: this.group });
    // One mud-ring batch for all six rings, in the run-only group.
    this.rings = inst.batch('ring', 6, { owner: this.run, base: new THREE.Matrix4().makeScale(2.2, 1, 2.2) });
    this.cones = inst.batch(prop('coneUnit'), 12, { owner: this.run, base: new THREE.Matrix4().makeScale(0.35, 0.7, 0.35), color: 0x8a6a40 });
    this.splash = inst.batch('sphere', 18, { owner: this.run, base: new THREE.Matrix4().makeScale(0.35, 0.35, 0.35) });
    this.splash.visible = false;
    let ci = 0;
    for (let i = 0; i < RING_X.length; i++) {
      const rx = RING_X[i], rz = RING_Z[i];
      for (const s of [-1, 1]) { _m.makeTranslation(rx + s * 1.6, 0, rz - 2.8); this.cones.setMatrixAt(ci++, _m); }
      _m.makeTranslation(rx, 0.06, rz); this.rings.setMatrixAt(i, _m);
      props.add(this.run, 'barrier', { x: rx, z: rz + 3.4, rotY: 0, color: 0x8a5a2b });
      props.add(this.run, 'tyres', { x: rx, z: rz - 4.2, color: 0x6a4a22 });
    }
    // Brown mud puddles under every ring, merged into one mesh, run-only.
    const parts: THREE.BufferGeometry[] = [];
    for (let i = 0; i < RING_X.length; i++) {
      const p = new THREE.CircleGeometry(2.1, 14).toNonIndexed(); p.rotateX(-Math.PI / 2); p.translate(RING_X[i], 0.05, RING_Z[i]);
      parts.push(p);
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      const mud = new THREE.Mesh(geo, mats.std({ color: 0x5a3d1e, roughness: 0.25, metalness: 0.05 }));
      mud.receiveShadow = true; mud.matrixAutoUpdate = false; mud.updateMatrix();
      this.run.add(mud);
    }
    for (let i = 0; i < this.splash.handles.length; i++) this.splash.handles[i].setVisible(false);
  }

  private inHours(): boolean { const h = this.game.gfx.timeOfDay; return h >= OPEN_HOUR && h < CLOSE_HOUR; }

  private kindAt(i: number): string {
    const want = ['suv', 'muscle', 'van'][i % 3];
    return want in VEHICLE_SPECS ? want : 'sedan' in VEHICLE_SPECS ? 'sedan' : 'suv';
  }

  private makeFallbackCar(x: number, z: number) {
    const parts: THREE.BufferGeometry[] = [];
    const body = new THREE.BoxGeometry(4.2, 1.1, 2); body.translate(0, 0.8, 0); parts.push(body);
    const cab = new THREE.BoxGeometry(2, 0.8, 1.7); cab.translate(-0.2, 1.65, 0); parts.push(cab);
    const geo = mergeGeometries(parts, false); parts.forEach((g) => g.dispose());
    const g = new THREE.Group();
    if (geo) { const m = new THREE.Mesh(geo, mats.std({ color: 0x7a4a22, roughness: 0.7 })); m.castShadow = false; g.add(m); }
    g.position.set(x, 0, z);
    this.run.add(g);
    this.fallbackCars.push(g);
  }

  private spawnMudCars() {
    this.cars.length = 0;
    const spawn = (this.game as any).spawnVehicle as ((k: string, p: THREE.Vector3, y: number, c?: number) => Vehicle) | undefined;
    for (const idx of [1, 3, 5]) {
      const [x, z] = this.ringPos(idx);
      if (typeof spawn === 'function') {
        try {
          const v = spawn.call(this.game, this.kindAt(idx), new THREE.Vector3(x, 0.9, z), Math.PI / 2, 0x7a4a22);
          v.input.handbrake = true;
          this.cars.push(v);
        } catch { this.makeFallbackCar(x, z); }
      } else this.makeFallbackCar(x, z);
    }
  }

  private clearCars() {
    for (const c of this.cars) if (!c.destroyed && this.game.player.vehicle !== c) { try { this.game.removeVehicle(c); } catch { /* already gone */ } }
    this.cars.length = 0;
    for (const g of this.fallbackCars) this.run.remove(g);
    this.fallbackCars.length = 0;
  }

  start() {
    if (this.active || this.disposed) return;
    this.active = true;
    this.timeLeft = SESSION;
    this.chain = 0;
    this.next = 0;
    this.pendingT = -1;
    this.stuckT = 0;
    this.stuckFired = false;
    this.done.fill(false);
    this.run.visible = true;
    this.clearCars();
    this.spawnMudCars();
    this.paintRings();
    this.game.bus.emit('mission', { kind: 'start', id: 'mud-pit-chain', text: 'Mud Pit Chain - splash ring 1 to start the chain' });
    this.game.hud.toast('MUD PIT CHAIN', 'Splash ring 1 - the mud does the rest');
    (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/thud_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
  }

  stop() { this.end(false); }

  private end(paid: boolean) {
    if (!this.active) return;
    this.active = false;
    this.run.visible = false;
    this.pendingT = -1;
    this.clearCars();
    this.setHud('');
    if (paid) {
      this.game.bus.emit('mission', { kind: 'pass', id: 'mud-pit-chain' });
      this.game.hud.toast('CHAIN COMPLETE', `All 6 rings - +${PAY.gig} dollars`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'mud-pit-chain' });
    }
  }

  private paintRings() {
    for (let i = 0; i < 6; i++) this.rings.handles[i].setColor(this.done[i] ? 0x44ff88 : i === this.next ? 0xffd23f : 0x8a5a2b);
  }

  private burst(x: number, z: number) {
    let made = 0;
    for (const h of this.splash.handles) {
      if (made >= 3) break;
      if (h.visible) continue;
      const a = made * 2.1 + this.game.time * 3;
      h.setVisible(true);
      h.setColor(_c.setHex(0x6b4a22));
      this.fx.push({ h, t: 0, life: 0.7, x, z, vx: Math.cos(a) * 2.2, vz: Math.sin(a) * 2.2, vy: 3.2 });
      made++;
    }
    if (made > 0) this.splash.visible = true;
  }

  private splashRing(idx: number, byPlayer: boolean) {
    if (!this.active || idx !== this.next || this.done[idx]) return;
    this.pendingT = -1;
    this.stuckT = 0;
    this.stuckFired = false;
    this.done[idx] = true;
    this.chain++;
    const [x, rz] = this.ringPos(idx);
    this.burst(x, rz);
    this.game.bus.emit('cash', { amount: PAY.job, reason: 'mud chain link' });
    this.game.bus.emit('splash', { position: new THREE.Vector3(x, 0.4, rz), speed: 3 });
    (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/thud_002.ogg', { volume: 0.55, position: new THREE.Vector3(x, 1, rz) });
    this.game.hud.toast(`SPLASH ${this.chain}/6`, `${byPlayer ? 'You' : 'The mud'} splashed ring ${idx + 1} - +${PAY.job} dollars`);
    if (idx >= 5) { this.end(true); return; }
    this.next = idx + 1;
    this.pendingT = CHAIN_DELAY; // the muddied next car splashes on its own
    this.paintRings();
  }

  private breakChainStuck() {
    this.stuckFired = true;
    this.stuckT = 0;
    this.pendingT = -1;
    this.timeLeft = Math.max(0, this.timeLeft - 10);
    this.game.hud.toast('STUCK IN THE MUD!', 'Chain broken - 10s gone, splash it again');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
  }

  fixedUpdate(dt: number) {
    if (!this.active || this.disposed) return;
    if (this.pendingT > 0) {
      this.pendingT -= dt;
      if (this.pendingT <= 0) this.splashRing(this.next, false);
    }
    // Stuck check: player car idling inside the active ring breaks the chain.
    const pv = this.game.player.vehicle;
    if (pv && !pv.destroyed) {
      const [rx, rz] = this.ringPos(this.next);
      const dx = pv.position.x - rx, dz = pv.position.z - rz;
      if (dx * dx + dz * dz < SPLASH_R * SPLASH_R && Math.abs(pv.speed) < 1.5) {
        if (!this.stuckFired) { this.stuckT += dt; if (this.stuckT > 2.5) this.breakChainStuck(); }
      } else this.stuckT = 0;
    }
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { this.setHud(''); return; }

    // Splash FX, only while bursts live.
    if (this.fx.length) {
      const keep: Fx[] = [];
      for (const f of this.fx) {
        f.t += dt;
        if (f.t >= f.life) { f.h.setVisible(false); continue; }
        const s = Math.max(0.1, 1 - f.t / f.life);
        f.h.set(f.x + f.vx * f.t, 0.4 + f.vy * f.t - 4 * f.t * f.t, f.z + f.vz * f.t, s);
        keep.push(f);
      }
      this.fx.length = 0;
      for (const f of keep) this.fx.push(f);
      if (!this.fx.length) this.splash.visible = false;
    }

    // Active-ring pulse at ~7 Hz.
    this.visAcc += dt;
    if (this.visAcc > 0.15 && this.active) {
      this.visAcc = 0;
      const pulse = 1.15 + Math.sin(this.game.time * 5) * 0.15;
      const [px, pz] = this.ringPos(this.next);
      _m.makeTranslation(px, 0.06, pz);
      _m.multiply(_m2.makeScale(2.2 * pulse, 1, 2.2 * pulse));
      this.rings.handles[this.next].setMatrix(_m);
    }

    const p = this.game.player.position;
    const dead = this.game.dead === true;

    if (this.active) {
      this.timeLeft -= dt;
      if (this.timeLeft <= 0) { this.end(false); this.game.hud.toast('MUD DRIED UP', 'Session over - try again'); return; }
      const [bx, bz] = this.ringPos(this.next); this.blip.x = bx; this.blip.z = bz;
      this.game.frameBlips.push(this.blip);
      const pv = this.game.player.vehicle;
      if (pv && !pv.destroyed && Math.abs(pv.speed) > 2.5) {
        const [rx, rz] = this.ringPos(this.next);
        const ddx = pv.position.x - rx, ddz = pv.position.z - rz;
        if (ddx * ddx + ddz * ddz < SPLASH_R * SPLASH_R) this.splashRing(this.next, true);
      }
      this.setHud(`MUD CHAIN ${this.chain}/6 - ${Math.ceil(this.timeLeft)}s - ${this.pendingT > 0 ? 'mud is moving...' : 'splash ring ' + (this.next + 1)}`);
      return;
    }

    // Idle: one start offer at the pit mouth, in hours only.
    if (!dead && this.inHours() && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 49) {
      (this.game as any).interact?.offer({
        id: 'mud-pit-chain-start', x: CX, y: 1, z: CZ, r: 7, priority: 3, vehicleOk: true,
        label: `Start Mud Pit Chain - ${PAY.gig} dollars for all 6`,
        act: () => this.start(),
      });
    }
    this.game.frameBlips.push(this.blip);
    this.setHud('');
  }

  busy(): boolean { return this.active; }

  debug() {
    return { active: this.active, visible: this.group.visible, chain: this.chain, next: this.next, timeLeft: Math.round(this.timeLeft), cars: this.cars.length };
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.clearCars();
    this.restRing?.remove();
    this.restRing = null;
    this.group.visible = false;
    this.game.gfx.scene.remove(this.group);
    this.rings.dispose();
    this.cones.dispose();
    this.splash.dispose();
    this.fx.length = 0;
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.hud?.remove();
    delete (this.game as any).mudPitChain;
  }
}

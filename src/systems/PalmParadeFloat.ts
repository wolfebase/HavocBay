/**
 * S4268 - Palm Flats Parade Float, chain rebuild. The chain is the parade:
 * one rider stepping in at the head pulls the next float in behind them down
 * the rail. Start a 150 s set for PAY.petty; tap to step only at the chain
 * edge (a settled step is a clean chain start), a mid-chain step costs 10 s.
 * 6 clean chain starts pay PAY.job (plus PAY.petty per clean step).
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { crowd, type Crowd } from '../render/PeopleKit';
import { PAY } from '../systems/Bank';
import { charge } from '../core/Wallet';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';

const CX = 341, CZ = -219, NEAR = 300;
const PARADE_LEN = 150, NEED = 6, SPACING = 2.2, SETTLE = 1.5;
const RAIL_X = 343, HEAD_Z = CZ - 6.6; // head starts here, trailing floats run north
const CORAL = 0xff5a4a, TURQ = 0x2fe8d8, SAND = 0xe8cfa0, DARK = 0x2e343c, WHITE = 0xfff4e0;
const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _v = new THREE.Vector3();
const _s = new THREE.Vector3(1, 1, 1);
const _up = new THREE.Vector3(0, 1, 0);
const _c = new THREE.Color();

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count, c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
function part(parts: THREE.BufferGeometry[], g: THREE.BufferGeometry, hex: number, x: number, y: number, z: number) {
  parts.push(tint(g.toNonIndexed(), hex));
  parts[parts.length - 1].translate(x, y, z);
}

export class PalmParadeFloat implements System {
  static anchor = { x: CX, z: CZ, r: 50 };
  private group = new THREE.Group();
  private lampMat = mats.unique({ color: 0x3a2a12, emissive: 0xffc94d, emissiveIntensity: 1.2, roughness: 0.4 });
  private floats!: InstBatch;
  private ring: InstHandle;
  private folk: Crowd;
  private car: Vehicle | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#2fe8d8', size: 9, job: true };
  private disposed = false;
  private live = false;
  private liveT = 0;
  private steps = 0; // edge steps taken this set
  private clean = 0; // settled edge steps (chain starts)
  private won = false;
  private lastStepT = -10;
  private modZ: number[] = []; // current z of each float module, head first
  private geoList: THREE.BufferGeometry[] = [];

  constructor(private game: Game) {
    (game as any).palmParadeFloat = this;
    this.group.name = 'palm-parade-float';
    game.gfx.scene.add(this.group);
    this.buildFront();
    this.buildFloats();
    this.folk = crowd('casual', 6, { owner: this.group, still: () => true, act: 'cheer' });
    // 6 PropKit props, all on the pavement east of street x = 328 (lanes end at 337)
    props.add(this.group, 'neon', { x: 338.4, y: 3.1, z: CZ, rotY: -Math.PI / 2, text: 'FLOAT', color: TURQ });
    props.add(this.group, 'stall', { x: 339.2, z: CZ - 7, rotY: -Math.PI / 2, text: 'FLOATS', color: CORAL });
    props.add(this.group, 'lamp', { x: 339.2, z: CZ + 6 });
    props.add(this.group, 'floodlight', { x: 339.2, z: CZ + 9, rotY: Math.PI / 2, color: 0xffd23f });
    props.add(this.group, 'cones', { x: 338.6, z: CZ - 4.5, rotY: Math.PI / 2 });
    props.add(this.group, 'barrier', { x: 338.6, z: CZ + 3, rotY: Math.PI / 2, color: CORAL });
    this.ring = inst.add('ring', { x: 339.5, y: 0.05, z: CZ, scale: 1.5, color: TURQ, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    this.spawnCar();
  }

  private buildFront() {
    // Stucco parade front (west face toward street x = 328) with coral FLOAT
    // sign, one float rail and a banner line - one merged mesh, vertex colours.
    const p: THREE.BufferGeometry[] = [];
    part(p, new THREE.BoxGeometry(3.2, 0.35, 7.0), DARK, 339.5, 0.2, CZ); // plinth
    part(p, new THREE.BoxGeometry(3.4, 0.3, 7.3), SAND, 339.5, 0.55, CZ); // sand deck
    part(p, new THREE.BoxGeometry(0.5, 2.2, 7.0), 0xf2e6cc, 337.9, 1.7, CZ); // stucco front wall
    part(p, new THREE.BoxGeometry(0.25, 1.3, 5.2), CORAL, 337.6, 1.85, CZ); // coral sign board
    for (let i = 0; i < 5; i++) part(p, new THREE.BoxGeometry(0.12, 0.7, 0.6), WHITE, 337.45, 1.85, CZ - 1.8 + i * 0.9); // FLOAT letters
    part(p, new THREE.BoxGeometry(3.6, 0.28, 7.4), TURQ, 339.5, 2.95, CZ); // turquoise roof trim
    part(p, new THREE.BoxGeometry(0.6, 1.5, 5.4), 0xff8a6a, 340.6, 1.35, CZ); // rear palm hut
    part(p, new THREE.CylinderGeometry(0.14, 0.2, 2.6, 8), 0x8a5a3a, 340.6, 4.1, CZ); // trunk
    for (let i = 0; i < 5; i++) {
      const a = (i / 5) * Math.PI * 2;
      part(p, new THREE.BoxGeometry(1.9, 0.12, 0.55), 0x3fae6a, 340.6 + Math.cos(a) * 0.7, 5.35, CZ + Math.sin(a) * 0.7);
    }
    part(p, new THREE.BoxGeometry(0.4, 0.4, 6.6), CORAL, 337.5, 1.0, CZ); // front bumper bar
    // Float rail: two rails + sleepers, running north from the head.
    for (const dx of [-0.7, 0.7]) part(p, new THREE.BoxGeometry(0.16, 0.22, 25.0), DARK, RAIL_X + dx, 0.35, CZ - 5.2);
    for (let i = 0; i < 12; i++) part(p, new THREE.BoxGeometry(1.9, 0.14, 0.5), 0x8a5a3a, RAIL_X, 0.2, CZ - 17.5 + i * 2.2);
    // Banner line: poles at both rail ends, sagging line with flags.
    for (const z of [CZ - 17.5, CZ + 7]) part(p, new THREE.CylinderGeometry(0.09, 0.12, 4.6, 8), 0x8a8f96, RAIL_X, 2.3, z);
    const SEG = 8;
    for (let i = 0; i < SEG; i++) {
      const t0 = i / SEG, t1 = (i + 1) / SEG;
      const z0 = CZ - 17.5 + 24.5 * t0, z1 = CZ - 17.5 + 24.5 * t1;
      const y0 = 4.55 - Math.sin(t0 * Math.PI) * 0.45, y1 = 4.55 - Math.sin(t1 * Math.PI) * 0.45;
      part(p, new THREE.BoxGeometry(0.08, 0.08, Math.hypot(z1 - z0, y1 - y0) + 0.1), 0x8a8f96, RAIL_X, (y0 + y1) / 2, (z0 + z1) / 2);
      part(p, new THREE.BoxGeometry(0.7, 0.55, 0.08), i % 2 ? TURQ : CORAL, RAIL_X, y1 - 0.3, z1);
    }
    const geo = mergeGeometries(p, false);
    p.forEach((g) => g.dispose());
    if (!geo) return;
    this.geoList.push(geo);
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.7 }));
    mesh.castShadow = false; mesh.userData.hero = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
    const lampGeo = new THREE.SphereGeometry(0.22, 12, 10);
    this.geoList.push(lampGeo);
    const lamp = new THREE.Mesh(lampGeo, this.lampMat);
    lamp.position.set(337.4, 2.6, CZ); lamp.castShadow = false;
    this.group.add(lamp);
  }

  private buildFloats() {
    this.floats = inst.batch('box', 6, { owner: this.group, base: new THREE.Matrix4().makeScale(2.0, 0.85, 2.1) });
    const cols = [CORAL, TURQ, SAND, CORAL, TURQ, SAND];
    for (let i = 0; i < 6; i++) {
      this.modZ.push(HEAD_Z - i * SPACING);
      this.floats.setColorAt(i, _c.setHex(cols[i]));
      _q.setFromAxisAngle(_up, 0); _m.compose(_v.set(RAIL_X, 0.65, this.modZ[i]), _q, _s);
      this.floats.setMatrixAt(i, _m);
    }
    this.floats.visible = false; // at rest only the FLOAT sign and the ring
  }

  private spawnCar() {
    if (this.car && !this.car.destroyed) return;
    const kind = 'sedan' in VEHICLE_SPECS ? 'sedan' : 'van' in VEHICLE_SPECS ? 'van' : 'sports';
    this.car = this.game.spawnVehicle(kind, new THREE.Vector3(334.8, 0.9, CZ + 6), 0, CORAL);
    this.car.input.handbrake = true; this.car.input.steer = 0; this.car.input.throttle = 0;
  }

  private removeCar() {
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) this.game.removeVehicle(this.car);
    this.car = null;
  }

  start() {
    if (this.live || this.disposed) return;
    this.live = true; this.liveT = 0; this.steps = 0; this.clean = 0; this.won = false; this.lastStepT = -10;
    for (let i = 0; i < 6; i++) this.modZ[i] = HEAD_Z - i * SPACING;
    this.floats.visible = true;
    this.game.hud.toast('CHAIN START', 'Step at the chain edge - let it pull the next float in');
    this.game.bus.emit('mission', { kind: 'start', id: 'palm-parade-float', text: 'Step the chain 6 clean times' });
  }

  private startParade() {
    if (this.live) return;
    if (!charge(this.game, PAY.petty, 'palm parade float')) { this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars to start the chain`); return; }
    this.start();
  }

  stop() {
    if (!this.live) return;
    this.live = false; this.floats.visible = false;
    if (this.won) this.game.bus.emit('mission', { kind: 'pass', id: 'palm-parade-float' });
    else if (this.clean > 0) this.game.bus.emit('mission', { kind: 'fail', id: 'palm-parade-float' });
    this.setHud('');
  }
  cancel() { this.stop(); }
  abort() { this.stop(); }
  busy() { return this.live; }

  debug() {
    return { active: this.live, visible: this.group.visible, clean: this.clean, steps: this.steps, headZ: Math.round(this.modZ[0] * 10) / 10, timeLeft: this.live ? Math.ceil(PARADE_LEN - this.liveT) : 0 };
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private stepEdge() {
    if (!this.live) return;
    const settled = this.game.time - this.lastStepT >= SETTLE;
    this.lastStepT = this.game.time;
    this.steps++;
    if (settled) {
      this.clean++;
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'clean chain start' });
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/drop_002.ogg', { volume: 0.6, position: _v.set(RAIL_X, 1, this.modZ[0]) });
      if (this.clean >= NEED) {
        this.won = true;
        this.game.bus.emit('cash', { amount: PAY.job, reason: 'six clean chain starts' });
        this.game.hud.toast('CHAIN BANKED', `+${PAY.job} dollars - six clean chain starts`);
        (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.6, position: _v.set(CX, 1, CZ) });
        this.stop();
        return;
      }
      this.game.hud.toast('CHAIN PULLS IN', `${this.clean}/${NEED} clean starts - wait for it to settle, then step again`);
    } else {
      this.game.hud.toast('CHAIN STILL MOVING', 'It pulls in anyway - settle for a clean start');
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/whoosh_001.ogg', { volume: 0.5, position: _v.set(RAIL_X, 1, this.modZ[0]) });
    }
  }

  private stepMid() {
    if (!this.live) return;
    this.liveT += 10;
    this.game.wanted.addHeat(20);
    this.game.hud.toast('MID-CHAIN STEP', '-10 s and heat - step only at the chain edge');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5, position: _v.set(RAIL_X, 1, CZ) });
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    if (dx * dx + dz * dz > NEAR * NEAR) { this.group.visible = false; return; }
    this.group.visible = true;
    if (!this.car || this.car.destroyed) this.spawnCar();
    const d = Math.min(dt, 0.05), t = this.game.time;
    // The one moving thing: the chain steps down the rail, the front lamp pulses.
    this.lampMat.emissiveIntensity = 1.1 + (this.live ? 0.9 : 0.3) + Math.sin(t * 3) * 0.3;
    const settled = !this.live || t - this.lastStepT >= SETTLE;
    this.ring.setColor(this.live ? (settled ? TURQ : CORAL) : TURQ);

    if (this.live) {
      this.liveT += d;
      if (this.liveT >= PARADE_LEN) { this.game.hud.toast('CHAIN OVER', `${this.clean}/${NEED} clean starts - start again at the float`); this.stop(); }
      const headTarget = HEAD_Z + this.steps * SPACING;
      for (let i = 0; i < 6; i++) {
        const target = Math.max(HEAD_Z - 5 * SPACING, headTarget - i * SPACING);
        const delta = target - this.modZ[i];
        let moved = false;
        if (Math.abs(delta) > 0.01) {
          this.modZ[i] += Math.sign(delta) * Math.min(Math.abs(delta), 3.5 * d);
          moved = true;
        }
        if (moved) {
          _q.setFromAxisAngle(_up, 0); _m.compose(_v.set(RAIL_X, 0.65, this.modZ[i]), _q, _s);
          this.floats.setMatrixAt(i, _m);
        }
        this.folk.setAt(i, RAIL_X, 1.15, this.modZ[i], -Math.PI / 2);
      }
    } else {
      for (let i = 0; i < 6; i++) this.folk.setAt(i, 339.5, 0.62, CZ - 2.4 + i * 0.95, -Math.PI / 2);
    }

    const p = this.game.player.position;
    const onFoot = !this.game.player.vehicle && !this.game.dead;
    if (onFoot) {
      if (!this.live && (p.x - 339.5) ** 2 + (p.z - CZ) ** 2 < 64) {
        (this.game as any).interact?.offer({ id: 'palm-parade-start', x: 339.5, y: 1, z: CZ, r: 8, priority: 4, label: `Start the chain - ${PAY.petty} dollars, 6 clean starts pay ${PAY.job}`, act: () => this.startParade() });
      } else if (this.live) {
        // Step only at the chain edge (the head); a mid-chain step costs 10 s.
        (this.game as any).interact?.offer({ id: 'palm-parade-edge', x: RAIL_X, y: 1, z: this.modZ[0], r: 3.5, priority: 6, label: settled ? `STEP THE CHAIN - clean start (${this.clean}/${NEED})` : `Step the chain - wait to settle (${this.clean}/${NEED})`, act: () => this.stepEdge() });
        for (let i = 1; i < 6; i++) {
          (this.game as any).interact?.offer({ id: `palm-parade-mid-${i}`, x: RAIL_X, y: 1, z: this.modZ[i], r: 3, priority: 5, label: 'Step mid-chain - costs 10 s', act: () => this.stepMid() });
        }
      }
    }
    if (this.live) {
      this.game.frameBlips.push(this.blip);
      this.setHud(`${settled ? 'STEP NOW' : 'Wait to settle'} - ${this.clean}/${NEED} clean - ${Math.max(0, Math.ceil(PARADE_LEN - this.liveT))}s`);
    } else this.setHud(onFoot && (p.x - 339.5) ** 2 + (p.z - CZ) ** 2 < 64 ? `FLOAT CHAIN - start for ${PAY.petty} dollars` : '');
  }

  dispose() {
    this.disposed = true;
    this.live = false;
    this.removeCar();
    this.floats.dispose();
    this.folk.dispose();
    this.ring.remove();
    this.hud?.remove();
    this.game.gfx.scene.remove(this.group);
    for (const g of this.geoList) g.dispose();
    this.lampMat.dispose();
    delete (this.game as any).palmParadeFloat;
  }
}

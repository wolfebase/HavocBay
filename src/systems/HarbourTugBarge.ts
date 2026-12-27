/**
 * S3564 - Harbour Tug Barge, tug kit as one batch.
 * West quay at (-620, -20). Teal tug rides the wall, barge 15 m out on a
 * two-piece rope. One offer at the rail: take 6 loads while the rope is taut
 * (2.4 s of every 6.5 s) in 120 s; slack takes cost 10 s. Six clean takes pay.
 * At rest only the lettered TUG sign and a ring at (-629, -20) on the quay;
 * the navy stall and rust barrels are a separate run-only mesh. Barge trim is
 * merged vertex-colour; the tug stays its own mesh so it can move.
 * Run-only cones come from SharedInst and stay hidden until a tow is live.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import { mats } from '../render/Mats';
import { inst } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';

const CX = -620, CZ = -20;
const RAIL_X = -614, RAIL_Z = -20;
const TUG_X = -623, TUG_Z = -20;
const BARGE_HOME = -635;
const NEAR = 300, TOTAL_S = 120, LOADS = 6, PERIOD = 6.5, TAUT_S = 2.4;
const CAR_X = -564, CAR_Z = -20; // kerb bay, 10 m east of the road line x = -574
const EPS = 1e-4;

const _x = new THREE.Vector3(1, 0, 0);
const _a = new THREE.Vector3(), _b = new THREE.Vector3(), _m = new THREE.Vector3(), _d = new THREE.Vector3();
const _q = new THREE.Quaternion(), _qs = new THREE.Quaternion();
const _p = new THREE.Vector3(), _s = new THREE.Vector3(), _cm = new THREE.Matrix4();

function coloured(geo: THREE.BufferGeometry, color: number): THREE.BufferGeometry {
  const c = new THREE.Color(color);
  const n = geo.attributes.position.count;
  const a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  geo.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return geo;
}

export class HarbourTugBarge implements System {
  static anchor = { x: CX, z: CZ, r: 60 };
  private group = new THREE.Group();
  private ownGeos: THREE.BufferGeometry[] = [];
  private hullMat = mats.std({ vertexColors: true, roughness: 0.7, metalness: 0.3 });
  private lampMat = mats.unique({ color: 0x442200, emissive: 0xffb13c, emissiveIntensity: 0.5 });
  private ropeMat = mats.basic({ color: 0xd8c9a0 });
  private staticMesh!: THREE.Mesh;
  private runMesh!: THREE.Mesh; // navy stall + rust barrels: run only
  private tug!: THREE.Mesh;
  private barge!: THREE.Mesh;
  private deckLamp!: THREE.Mesh;
  private quayLamp!: THREE.Mesh;
  private rope1!: THREE.Mesh;
  private rope2!: THREE.Mesh;
  private cones!: ReturnType<typeof inst.batch>;
  private ring!: ReturnType<typeof inst.add>;
  private car: Vehicle | null = null;
  private blip: Blip = { x: RAIL_X, z: RAIL_Z, color: '#ffb13c', size: 8 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private left = TOTAL_S;
  private elapsed = 0;
  private taken = 0;
  private bargeX = BARGE_HOME;
  private wins = 0;
  private lastGroupVisible: boolean | null = null;
  private lastLampI = NaN;
  private lastTugY = NaN; private lastTugRx = NaN; private lastTugRz = NaN;
  private lastBargeX = NaN; private lastBargeY = NaN; private lastBargeRx = NaN; private lastBargeRz = NaN;
  private lastRingVis: boolean | null = null;
  private lastSeg1: number[] = [];
  private lastSeg2: number[] = [];

  constructor(private game: Game) {
    this.group.name = 'harbour-tug-barge';
    game.gfx.scene.add(this.group);
    this.buildStatic();
    this.buildTug();
    this.buildBarge();
    this.buildRope();
    this.buildCones();
    this.ring = inst.add('ring', { x: -629, y: 0.06, z: -20, scale: 2.7, color: 0xffb13c, owner: this.group });
    this.spawnCar();
    if (game.hud?.region) {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      game.hud.region('bc').appendChild(this.hud);
    }
    game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.end(false, 'You went down mid-tow'); });
  }

  busy(): boolean { return this.active; }
  stop() { this.end(false, 'Tow called off'); }

  private taut(): boolean { return this.active && (this.elapsed % PERIOD) < TAUT_S; }

  private setGroupVisible(v: boolean) {
    if (this.lastGroupVisible === v) return;
    this.lastGroupVisible = v; this.group.visible = v;
  }

  private buildStatic() {
    const parts: THREE.BufferGeometry[] = [];
    const put = (geo: THREE.BufferGeometry, color: number, x: number, y: number, z: number) => {
      parts.push(coloured(geo.toNonIndexed(), color).translate(x, y, z));
    };
    // Quay wall, cap and rail.
    put(new THREE.BoxGeometry(1.2, 3.2, 26), 0x5a6068, CX - 0.6, 1.6, CZ);
    put(new THREE.BoxGeometry(1.4, 0.35, 26.4), 0x3c424a, CX - 0.6, 3.35, CZ);
    put(new THREE.BoxGeometry(0.22, 1.1, 0.22), 0x2a2f36, -618.6, 0.55, -26);
    put(new THREE.BoxGeometry(0.22, 1.1, 0.22), 0x2a2f36, -618.6, 0.55, -14);
    put(new THREE.BoxGeometry(0.16, 0.16, 12.6), 0x8a9098, -618.6, 1.12, CZ);
    // Quay lamp post (bulb is the shared glow mesh below).
    put(new THREE.CylinderGeometry(0.09, 0.12, 2.3, 6), 0x22262b, RAIL_X + 0.4, 1.15, RAIL_Z - 1.4);
    const merged = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!merged) return;
    this.ownGeos.push(merged);
    this.staticMesh = new THREE.Mesh(merged, this.hullMat);
    this.staticMesh.castShadow = false; this.staticMesh.receiveShadow = true;
    this.staticMesh.matrixAutoUpdate = false; this.staticMesh.updateMatrix();
    this.staticMesh.userData.noBatch = true;
    this.group.add(this.staticMesh);
    this.quayLamp = new THREE.Mesh(new THREE.SphereGeometry(0.18, 10, 8), this.lampMat);
    this.ownGeos.push(this.quayLamp.geometry);
    this.quayLamp.position.set(RAIL_X + 0.4, 2.42, RAIL_Z - 1.4);
    this.quayLamp.castShadow = false;
    this.group.add(this.quayLamp);
    // At rest the only land front is the lettered TUG sign, facing the water.
    props.add(this.group, 'sign', { x: -618.8, y: 0, z: CZ, rotY: -Math.PI / 2, text: 'TUG', color: 0xffb13c });
    this.buildRunDressing();
  }

  private buildRunDressing() {
    const parts: THREE.BufferGeometry[] = [];
    const put = (geo: THREE.BufferGeometry, color: number, x: number, y: number, z: number) => {
      parts.push(coloured(geo.toNonIndexed(), color).translate(x, y, z));
    };
    // Navy stall on dry quay ground, east of the wall (off every lane). Run only.
    const SX = -615.5, SZ = -27;
    put(new THREE.BoxGeometry(0.14, 2.1, 0.14), 0x3a2f24, SX - 1.1, 1.05, SZ - 0.7);
    put(new THREE.BoxGeometry(0.14, 2.1, 0.14), 0x3a2f24, SX + 1.1, 1.05, SZ - 0.7);
    put(new THREE.BoxGeometry(0.14, 2.1, 0.14), 0x3a2f24, SX - 1.1, 1.05, SZ + 0.7);
    put(new THREE.BoxGeometry(0.14, 2.1, 0.14), 0x3a2f24, SX + 1.1, 1.05, SZ + 0.7);
    put(new THREE.BoxGeometry(2.5, 0.1, 1.7), 0xd8642a, SX, 2.15, SZ);
    put(new THREE.BoxGeometry(2.4, 0.85, 0.8), 0x8a6a40, SX, 0.45, SZ + 0.35);
    put(new THREE.BoxGeometry(2.4, 0.08, 0.9), 0x6a4c28, SX, 0.9, SZ + 0.35);
    put(new THREE.BoxGeometry(0.8, 0.8, 0.8), 0xa8844c, SX - 0.6, 0.4, SZ - 0.9);
    put(new THREE.BoxGeometry(0.7, 0.7, 0.7), 0x8a6a40, SX + 0.55, 0.35, SZ - 0.9);
    // Rust barrels. Run only.
    const barrel = (x: number, z: number, color: number) => put(new THREE.CylinderGeometry(0.32, 0.32, 0.9, 10), color, x, 0.45, z);
    barrel(-614.2, -13.2, 0xb8522a); barrel(-613.5, -13.6, 0x2a6f8a);
    barrel(-614.2, -12.4, 0x8a9098); barrel(-613.6, -12.3, 0xb8522a);
    barrel(-615.2, -25.6, 0x2a6f8a); barrel(-615.2, -24.9, 0x8a9098);
    put(new THREE.BoxGeometry(1.4, 0.25, 0.9), 0x6a4c28, -614, 0.13, -14.6);
    const merged = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!merged) return;
    this.ownGeos.push(merged);
    this.runMesh = new THREE.Mesh(merged, this.hullMat);
    this.runMesh.castShadow = false; this.runMesh.receiveShadow = true;
    this.runMesh.matrixAutoUpdate = false; this.runMesh.updateMatrix();
    this.runMesh.userData.noBatch = true;
    this.runMesh.visible = false;
    this.group.add(this.runMesh);
  }

  private buildTug() {
    const parts: THREE.BufferGeometry[] = [];
    const put = (geo: THREE.BufferGeometry, color: number, x: number, y: number, z: number) => {
      parts.push(coloured(geo.toNonIndexed(), color).translate(x, y, z));
    };
    put(new THREE.BoxGeometry(3.6, 1.2, 8), 0x0f8f8a, 0, 0.55, 0);
    put(new THREE.BoxGeometry(3.8, 0.35, 8.3), 0x1d3a3a, 0, 0.18, 0);
    put(new THREE.BoxGeometry(3.7, 0.3, 8.1), 0x9fb6b2, 0, 1.25, 0);
    put(new THREE.BoxGeometry(2.6, 1.7, 2.6), 0xdfe8e6, 0, 2.2, 1.8);
    put(new THREE.BoxGeometry(2.9, 0.3, 2.9), 0x0d3f3e, 0, 3.15, 1.8);
    put(new THREE.BoxGeometry(2.8, 0.7, 0.12), 0x1a2a2e, 0, 2.5, 3.11);
    put(new THREE.CylinderGeometry(0.32, 0.38, 1.6, 8), 0x22262b, 0, 2.2, -1.6);
    put(new THREE.CylinderGeometry(0.4, 0.4, 0.25, 8), 0xd8642a, 0, 3.05, -1.6);
    put(new THREE.BoxGeometry(1.2, 0.5, 1.6), 0xd8642a, 0, 1.55, -3.2);
    put(new THREE.BoxGeometry(3.9, 0.4, 0.4), 0xffb13c, 0, 0.45, -4.05);
    const merged = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!merged) return;
    this.ownGeos.push(merged);
    this.tug = new THREE.Mesh(merged, this.hullMat);
    this.tug.castShadow = false; this.tug.receiveShadow = true;
    this.tug.userData.noBatch = true;
    this.group.add(this.tug);
    this.deckLamp = new THREE.Mesh(new THREE.SphereGeometry(0.16, 10, 8), this.lampMat);
    this.ownGeos.push(this.deckLamp.geometry);
    this.deckLamp.position.set(0, 3.45, 1.8);
    this.deckLamp.castShadow = false;
    this.tug.add(this.deckLamp);
  }

  private buildBarge() {
    const parts: THREE.BufferGeometry[] = [];
    const put = (geo: THREE.BufferGeometry, color: number, x: number, y: number, z: number) => {
      parts.push(coloured(geo.toNonIndexed(), color).translate(x, y, z));
    };
    put(new THREE.BoxGeometry(4.6, 1.3, 11), 0x39434e, 0, 0.55, 0);
    put(new THREE.BoxGeometry(4.8, 0.4, 11.4), 0x6a3a22, 0, 1.35, 0);
    put(new THREE.BoxGeometry(4.1, 0.3, 10.4), 0x9aa2ab, 0, 1.65, 0);
    put(new THREE.BoxGeometry(3.9, 2.2, 3.6), 0x2a6fa8, 0, 2.85, -2.9);
    put(new THREE.BoxGeometry(3.9, 1.9, 2.8), 0xd8642a, 0, 2.6, 1.5);
    put(new THREE.BoxGeometry(4.3, 0.3, 4.0), 0x22262b, 0, 4.0, -2.9);
    put(new THREE.CylinderGeometry(0.22, 0.3, 3.8, 6), 0x15181c, 0, 3.4, 4.6);
    // Barge trim, merged into the same mesh: rub rails, fenders, hatch trim.
    put(new THREE.BoxGeometry(0.18, 0.18, 11.2), 0xffb13c, -2.35, 1.0, 0);
    put(new THREE.BoxGeometry(0.18, 0.18, 11.2), 0xffb13c, 2.35, 1.0, 0);
    put(new THREE.CylinderGeometry(0.28, 0.28, 1.2, 8), 0x15181c, -2.45, 0.75, -3);
    put(new THREE.CylinderGeometry(0.28, 0.28, 1.2, 8), 0x15181c, 2.45, 0.75, -3);
    put(new THREE.CylinderGeometry(0.28, 0.28, 1.2, 8), 0x15181c, -2.45, 0.75, 3);
    put(new THREE.CylinderGeometry(0.28, 0.28, 1.2, 8), 0x15181c, 2.45, 0.75, 3);
    put(new THREE.BoxGeometry(4.2, 0.22, 0.3), 0xd8c9a0, 0, 1.85, -5.55);
    put(new THREE.BoxGeometry(4.2, 0.22, 0.3), 0xd8c9a0, 0, 1.85, 5.55);
    const merged = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!merged) return;
    this.ownGeos.push(merged);
    this.barge = new THREE.Mesh(merged, this.hullMat);
    this.barge.castShadow = false; this.barge.receiveShadow = true;
    this.barge.userData.noBatch = true;
    this.group.add(this.barge);
  }

  private buildRope() {
    const geo = new THREE.BoxGeometry(1, 0.07, 0.07);
    this.ownGeos.push(geo);
    this.rope1 = new THREE.Mesh(geo, this.ropeMat);
    this.rope2 = new THREE.Mesh(geo, this.ropeMat);
    this.rope1.castShadow = this.rope2.castShadow = false;
    this.rope1.userData.noBatch = this.rope2.userData.noBatch = true;
    this.group.add(this.rope1, this.rope2);
  }

  private buildCones() {
    this.cones = inst.batch('cone', 4, { owner: this.group, color: 0xff6a2a });
    this.cones.visible = false;
    const spots: [number, number][] = [[-611, -24.5], [-611, -23], [-611, -21.5], [-611, -20]];
    for (let i = 0; i < spots.length; i++) {
      _cm.compose(_p.set(spots[i][0], 0, spots[i][1]), _qs.identity(), _s.set(0.32, 0.85, 0.32));
      this.cones.setMatrixAt(i, _cm);
    }
  }

  private spawnCar() {
    try {
      const v = this.game.spawnVehicle('sedan', new THREE.Vector3(CAR_X, 0.9, CAR_Z), 0, 0x2a6fd8);
      v.input.handbrake = true;
      this.car = v;
    } catch { this.car = null; }
  }

  private start() {
    if (this.active || this.disposed || this.game.dead) return;
    if (!charge(this.game, PAY.petty, 'taut tow')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars needed to start the tow`);
      return;
    }
    this.active = true;
    this.left = TOTAL_S; this.elapsed = 0; this.taken = 0;
    this.bargeX = BARGE_HOME;
    this.runMesh.visible = true;
    this.cones.visible = true;
    this.game.bus.emit('mission', { kind: 'start', id: 'harbour-tug-barge', text: 'Take 6 loads while the rope is taut' });
    this.game.hud.toast('TAUT TOW LIVE', `Take 6 loads while the rope is taut - ${TOTAL_S} s, ${PAY.job} dollars for a clean tow`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(RAIL_X, 1, RAIL_Z) });
  }

  private takeLoad() {
    if (!this.active || this.disposed) return;
    if (this.taut()) {
      this.taken++;
      this.bargeX += 0.5;
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5, position: new THREE.Vector3(RAIL_X, 1, RAIL_Z) });
      if (this.taken >= LOADS) { this.end(true, 'All six loads on the barge'); return; }
      this.game.hud.toast(`LOAD ${this.taken}/${LOADS}`, 'Taut - that one counts');
    } else {
      this.left = Math.max(0, this.left - 10);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5, position: new THREE.Vector3(RAIL_X, 1, RAIL_Z) });
      this.game.hud.toast('SLACK ROPE!', 'The load slips -10 s. Wait for the pull.');
    }
  }

  private end(won: boolean, why: string) {
    if (!this.active) return;
    this.active = false;
    this.runMesh.visible = false;
    this.cones.visible = false;
    this.setHud('');
    if (won) {
      this.wins++;
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'taut tow' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'harbour-tug-barge', text: 'Six clean takes' });
      this.game.hud.toast('TOW BANKED!', `${why} - +${PAY.job} dollars`);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/drop_002.ogg', { volume: 0.6, position: new THREE.Vector3(RAIL_X, 1, RAIL_Z) });
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'harbour-tug-barge', text: why });
      this.game.hud.toast('TOW OVER', why);
    }
  }

  private placeRope(t: number, taut: boolean) {
    const tugY = 0.25 + Math.sin(t * 1.1) * 0.06;
    _a.set(TUG_X - 1.85, tugY + 1.25, CZ);
    _b.set(this.bargeX + 2.35, 0.3 + Math.sin(t * 1.3 + 1) * 0.06 + 1.05, CZ);
    const sag = taut ? 0.06 : 0.95;
    _m.set((_a.x + _b.x) * 0.5, (_a.y + _b.y) * 0.5 - sag, CZ);
    this.placeSegment(this.rope1, _a, _m, this.lastSeg1);
    this.placeSegment(this.rope2, _m, _b, this.lastSeg2);
  }

  private placeSegment(mesh: THREE.Mesh, p1: THREE.Vector3, p2: THREE.Vector3, last: number[]) {
    if (last.length === 6 && Math.abs(last[0] - p1.x) < EPS && Math.abs(last[1] - p1.y) < EPS && Math.abs(last[2] - p1.z) < EPS
      && Math.abs(last[3] - p2.x) < EPS && Math.abs(last[4] - p2.y) < EPS && Math.abs(last[5] - p2.z) < EPS) return;
    last[0] = p1.x; last[1] = p1.y; last[2] = p1.z; last[3] = p2.x; last[4] = p2.y; last[5] = p2.z;
    _d.subVectors(p2, p1);
    const len = _d.length() || 1;
    _d.multiplyScalar(1 / len);
    mesh.position.set((p1.x + p2.x) * 0.5, (p1.y + p2.y) * 0.5, (p1.z + p2.z) * 0.5);
    mesh.quaternion.setFromUnitVectors(_x, _d);
    mesh.scale.set(len, 1, 1);
  }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const cdx = cam.x - CX, cdz = cam.z - CZ;
    if (cdx * cdx + cdz * cdz > NEAR * NEAR) {
      const p = this.game.player.position;
      const ride = this.game.player.vehicle ?? (this.game as any).flying;
      const rp: THREE.Vector3 | undefined = ride?.position ?? ride?.model?.group?.position;
      const nearRide = !!rp && Math.hypot(rp.x - CX, rp.z - CZ) <= 60;
      if (Math.hypot(p.x - CX, p.z - CZ) > 60 && !nearRide) {
        this.setGroupVisible(false);
        this.setHud('');
        return;
      }
    }
    this.setGroupVisible(true);
    const d = Math.min(dt, 0.05);
    const t = this.game.time;
    const taut = this.taut();
    const want = this.active ? (taut ? BARGE_HOME + 3 : BARGE_HOME - 2.5) : BARGE_HOME;
    this.bargeX += (want - this.bargeX) * Math.min(1, d * 1.4);
    const tugY = 0.25 + Math.sin(t * 1.1) * 0.06, tugRx = Math.sin(t * 0.7) * 0.012, tugRz = Math.sin(t * 0.5 + 1) * 0.012;
    if (Math.abs(tugY - this.lastTugY) > EPS || Math.abs(tugRx - this.lastTugRx) > EPS || Math.abs(tugRz - this.lastTugRz) > EPS) {
      this.lastTugY = tugY; this.lastTugRx = tugRx; this.lastTugRz = tugRz;
      this.tug.position.set(TUG_X, tugY, TUG_Z);
      this.tug.rotation.set(tugRx, 0, tugRz);
    }
    const bargeY = 0.3 + Math.sin(t * 1.3 + 1) * 0.06, bargeRx = Math.sin(t * 0.8 + 2) * 0.015, bargeRz = Math.sin(t * 0.6) * 0.012;
    if (Math.abs(this.bargeX - this.lastBargeX) > EPS || Math.abs(bargeY - this.lastBargeY) > EPS
      || Math.abs(bargeRx - this.lastBargeRx) > EPS || Math.abs(bargeRz - this.lastBargeRz) > EPS) {
      this.lastBargeX = this.bargeX; this.lastBargeY = bargeY; this.lastBargeRx = bargeRx; this.lastBargeRz = bargeRz;
      this.barge.position.set(this.bargeX, bargeY, CZ);
      this.barge.rotation.set(bargeRx, 0, bargeRz);
    }
    this.placeRope(t, taut);
    const lampI = this.active ? (taut ? 1.7 + Math.sin(t * 10) * 0.3 : 0.35) : 0.8;
    if (Math.abs(lampI - this.lastLampI) > 0.01) { this.lastLampI = lampI; this.lampMat.emissiveIntensity = lampI; }
    this.ring.set(-629, 0.06, -20, 2.7 + Math.sin(t * 3) * 0.3);
    const ringVis = !this.active;
    if (this.lastRingVis !== ringVis) { this.lastRingVis = ringVis; this.ring.setVisible(ringVis); }

    const p = this.game.player.position;
    const atRail = Math.hypot(p.x - RAIL_X, p.z - RAIL_Z) < 6 && !this.game.player.vehicle && !(this.game as any).flying && !this.game.dead;

    if (!this.active) {
      if (atRail) {
        (this.game as any).interact?.offer({
          id: 'harbour-tug-barge-start', x: RAIL_X, y: 1.2, z: RAIL_Z, r: 6, priority: 4,
          label: `Start the taut tow - ${PAY.petty} dollars, 6 loads pays ${PAY.job} dollars`,
          act: () => this.start(),
        });
        this.setHud('TAUT TOW - tap or press the prompt at the rail to start');
      } else this.setHud('');
      return;
    }

    this.elapsed += d;
    this.left -= d;
    if (this.left <= 0) { this.end(false, 'The tow window closed'); return; }
    if (atRail) {
      (this.game as any).interact?.offer({
        id: 'harbour-tug-barge-take', x: RAIL_X, y: 1.2, z: RAIL_Z, r: 6, priority: 4,
        label: taut ? `Take load ${this.taken + 1}/${LOADS} - ROPE TAUT` : `Take load ${this.taken + 1}/${LOADS} - rope slack`,
        act: () => this.takeLoad(),
      });
      this.game.frameBlips.push(this.blip);
    }
    this.setHud(`TAUT TOW ${this.taken}/${LOADS} - ${Math.ceil(this.left)}s - ${taut ? 'TAUT - take now' : 'SLACK - wait for the pull'}`);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) {
      try { this.game.removeVehicle(this.car); } catch { /* already gone */ }
    }
    this.car = null;
    this.cones?.dispose();
    this.ring?.remove();
    this.game.gfx.scene.remove(this.group);
    for (const g of this.ownGeos) g.dispose();
    this.lampMat.dispose();
    this.hud?.remove(); this.hud = null;
  }
}

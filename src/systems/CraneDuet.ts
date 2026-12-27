import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';

const CX = -480, CZ = -340;
const NEAR = 300;
const RUN_S = 150;
const NEED = 6;
const STEP = 0.22; // |angle| below this counts as in step
const RINGS: [number, number][] = [
  [-471, -347], [-471, -344.5], [-471, -342], [-471, -339.5], [-471, -337], [-471, -334.5],
];

const _m = new THREE.Matrix4();
const _c = new THREE.Color();

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.attributes.position.count;
  const col = new Float32Array(n * 3);
  _c.setHex(hex);
  for (let i = 0; i < n; i++) { col[i * 3] = _c.r; col[i * 3 + 1] = _c.g; col[i * 3 + 2] = _c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  return g;
}

export class CraneDuet implements System {
  static anchor = { x: CX, z: CZ, r: 50 };
  private group = new THREE.Group();
  private runGroup = new THREE.Group();
  private armPivots: THREE.Group[] = [];
  private loadPivots: THREE.Group[] = [];
  private batch!: InstBatch;
  private restRing: { remove(): void; setVisible(v: boolean): void } | null = null;
  private car: Vehicle | null = null;
  private rigger: CharacterModel | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private live = false;
  private left = 0;
  private lifted = 0;
  private checkAcc = 0;
  private inStep = false;
  private split = false;
  private dropT = 0;
  private laneHeatT = 0;
  private shownHudKey = '';
  private lastVisible: boolean | null = null;
  private lastBatchVisible: boolean | null = null;
  private lastAngles = [-999, -999];
  private lastLamp = -1;
  private staticMat = mats.std({ vertexColors: true, roughness: 0.65, metalness: 0.35 });
  private glowMat = mats.basic({ vertexColors: true });
  private lampMat = mats.unique({ color: 0x201604, emissive: 0x2fd8ff, emissiveIntensity: 0.6 });
  private blip: Blip = { x: CX, z: CZ, color: '#2fd8ff', size: 9, job: true };

  constructor(private game: Game) {
    (game as any).craneDuet = this;
    this.group.name = 'crane-duet';
    this.runGroup.name = 'crane-duet-run';
    this.runGroup.visible = false;
    this.group.add(this.runGroup);
    this.game.gfx.scene.add(this.group);
    this.buildFront();
    this.buildArms();
    this.buildLoad(0, -471, -348);
    this.buildLoad(1, -471, -332);
    this.buildRings();
    this.buildRigger();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#9df2ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.live) this.stop(); });
    const phone = (this.game as any).phone;
    if (phone && typeof phone.registerApp === 'function') phone.registerApp({
      key: 'crane-duet', name: 'CRANE DUET', glyph: 'C', bg: '#0f6f7a',
      rows: () => [
        { t: 'Crane Duet', s: this.live ? `${this.lifted}/6 lifted - ${Math.ceil(this.left)}s left` : `Entry ${PAY.petty} dollars, 6 in-step lifts pay ${PAY.job}` },
        { t: 'Rule', s: 'Lift only when BOTH arms are in step', c: '#9df2ff' },
      ],
    });
  }

  private box(parts: THREE.BufferGeometry[], w: number, h: number, d: number, x: number, y: number, z: number, hex: number, rz = 0) {
    const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
    if (rz) g.rotateZ(rz);
    g.translate(x, y, z);
    parts.push(tint(g, hex));
  }

  private buildFront() {
    const parts: THREE.BufferGeometry[] = [];
    const glow: THREE.BufferGeometry[] = [];
    // Teal duet front facing west (-x), on the pavement east of street x = -492.
    this.box(parts, 0.35, 3.4, 18, -482.2, 1.7, CZ, 0x0f6f7a);
    this.box(parts, 0.5, 0.35, 18.4, -482.2, 3.55, CZ, 0xffb84d); // sodium top trim
    this.box(parts, 0.5, 0.25, 18.4, -482.2, 0.12, CZ, 0x6b7280);
    for (const pz of [CZ - 8.5, CZ, CZ + 8.5]) {
      this.box(parts, 0.4, 5.4, 0.4, -482.2, 2.7, pz, 0x3d454c); // posts carry the neon
      this.box(glow, 0.15, 0.15, 0.15, -482.6, 5.15, pz, 0xffb84d);
    }
    // Front lamp on a unique emissive material (pulses while a duet runs).
    const lamp = new THREE.Mesh(new THREE.BoxGeometry(0.25, 0.5, 1.4), this.lampMat);
    lamp.position.set(-482.55, 2.6, CZ);
    lamp.castShadow = false;
    lamp.matrixAutoUpdate = false; lamp.updateMatrix();
    this.runGroup.add(lamp);
    // Two masts + shared hook rail, all merged into the front mesh.
    for (const mz of [CZ - 8, CZ + 8]) {
      this.box(parts, 3.2, 0.6, 3.2, -478, 0.3, mz, 0x3d454c);
      this.box(parts, 0.9, 9, 0.9, -478, 5.1, mz, 0xd8322a);
      this.box(parts, 0.5, 0.5, 0.5, -478, 9.4, mz, 0x22262a);
      this.box(parts, 1.1, 1.3, 1.1, -478, 8.0, mz + 1.2, 0xffd23f); // cab
      this.box(parts, 0.4, 0.4, 2.4, -478, 0.4, mz, 0x2fd8ff);
      this.box(glow, 0.4, 0.3, 0.4, -478, 9.85, mz, 0xff4444);
    }
    this.box(parts, 0.5, 0.5, 20, -471, 8.8, CZ, 0x8a5a2e); // shared hook rail
    this.box(parts, 0.2, 0.2, 20.4, -471, 9.2, CZ, 0x2fd8ff);
    for (const hz of [CZ - 8, CZ + 8]) this.box(parts, 0.18, 1.2, 0.18, -471, 8.2, hz, 0x6b7280);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      const mesh = new THREE.Mesh(geo, this.staticMat);
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.runGroup.add(mesh);
    }
    const gGeo = mergeGeometries(glow, false);
    glow.forEach((g) => g.dispose());
    if (gGeo) {
      const mesh = new THREE.Mesh(gGeo, this.glowMat);
      mesh.castShadow = false;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.runGroup.add(mesh);
    }
    // At rest: DUET neon + one ring. Props (<= 6 with the neon) only while live.
    props.add(this.group, 'neon', { x: -482.8, y: 4.6, z: CZ, rotY: -Math.PI / 2, text: 'DUET', color: 0x2fd8ff });
    props.add(this.runGroup, 'lamp', { x: -476, z: CZ - 10.5, color: 0xffb84d });
    props.add(this.runGroup, 'floodlight', { x: -476, z: CZ - 0.5, color: 0x2fd8ff });
    props.add(this.runGroup, 'crates', { x: -477.5, z: CZ - 10.5, rotY: 0.3, color: 0xb8862a });
    props.add(this.runGroup, 'cones', { x: -474.5, z: CZ - 0.5, rotY: Math.PI / 2, color: 0xff6a1a });
    props.add(this.runGroup, 'barrier', { x: -476.5, z: CZ - 10.5, rotY: Math.PI / 2, color: 0xff6a1a });
    this.restRing = inst.add('ring', { x: CX, y: 0.05, z: CZ, scale: 2.5, color: 0x2fd8ff, owner: this.group }) as typeof this.restRing;
  }

  private buildArms() {
    for (let i = 0; i < 2; i++) {
      const z = CZ + (i === 0 ? -8 : 8);
      const parts: THREE.BufferGeometry[] = [];
      // Jib local to the mast-top pivot: tip at x +7 (world -471), counter-jib to -3.5.
      this.box(parts, 10.5, 0.5, 0.5, 1.75, 0, 0, 0x8a5a2e);
      this.box(parts, 3.2, 0.5, 0.5, -2.2, 0, 0, 0x8a5a2e);
      this.box(parts, 1.4, 1.6, 1.4, -3.4, -0.9, 0, i === 0 ? 0xff8c1a : 0x2fd8ff);
      this.box(parts, 0.18, 8.6, 0.18, 3.0, -4.3, 0, 0x6b7280, 0.62);
      this.box(parts, 0.35, 0.35, 0.35, 7, 0, 0, 0x2fd8ff);
      this.box(parts, 0.35, 0.35, 0.35, -3.9, 0, 0, 0x2fd8ff);
      const geo = mergeGeometries(parts, false);
      parts.forEach((g) => g.dispose());
      if (!geo) continue;
      const pivot = new THREE.Group();
      pivot.position.set(-478, 9, z);
      const mesh = new THREE.Mesh(geo, this.staticMat);
      mesh.castShadow = false;
      pivot.add(mesh);
      this.runGroup.add(pivot);
      this.armPivots[i] = pivot;
    }
  }

  private buildLoad(idx: number, x: number, z: number) {
    const parts: THREE.BufferGeometry[] = [];
    this.box(parts, 0.06, 5, 0.06, 0, -2.5, 0, 0x22262a);
    this.box(parts, 1.9, 1.5, 1.3, 0, -5.8, 0, idx === 0 ? 0xb8862a : 0xffe08a);
    this.box(parts, 2.0, 0.22, 1.4, 0, -5.0, 0, 0x8a5a2e);
    this.box(parts, 0.3, 0.4, 0.3, 0, -4.9, 0, 0xffd23f);
    this.box(parts, 1.5, 0.15, 0.9, 0, -6.6, 0, 0x6b4a33);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    const pivot = new THREE.Group();
    pivot.position.set(x, 8.9, z);
    const mesh = new THREE.Mesh(geo, this.staticMat);
    mesh.castShadow = false;
    pivot.add(mesh);
    this.runGroup.add(pivot);
    this.loadPivots[idx] = pivot;
  }

  private buildRings() {
    // Catch rings live only while a duet runs: owner runGroup hides them at rest.
    this.batch = inst.batch('ring', NEED, { owner: this.runGroup, base: new THREE.Matrix4().makeScale(1.6, 1.6, 1.6) });
    this.lastBatchVisible = false;
    this.batch.visible = false;
    this.placeRings();
  }

  private setBatchVisible(v: boolean) {
    if (!this.batch || v === this.lastBatchVisible) return;
    this.lastBatchVisible = v;
    this.batch.visible = v;
  }

  private setGroupVisible(v: boolean) {
    if (v === this.lastVisible) return;
    this.lastVisible = v;
    this.group.visible = v;
  }

  private placeRings() {
    for (let i = 0; i < NEED; i++) {
      _m.makeTranslation(RINGS[i][0], 0.1, RINGS[i][1]);
      this.batch.setMatrixAt(i, _m);
      this.batch.setColorAt(i, _c.setHex(i < this.lifted ? 0x3cdc5a : i === this.lifted ? 0xffd23f : 0x2fd8ff));
    }
    this.batch.instanceMatrix.needsUpdate = true;
    if (this.batch.instanceColor) this.batch.instanceColor.needsUpdate = true;
  }

  private buildRigger() {
    const m = new CharacterModel(MODELS.man);
    m.applyLook(randomLook('worker', false, () => 0.42));
    m.object.position.set(-477, 0, CZ - 2);
    m.object.rotation.y = Math.PI / 2;
    m.object.visible = false;
    m.whenReady.then(() => { if (!this.disposed) m.play('idle', 0); }).catch(() => {});
    this.runGroup.add(m.object);
    this.rigger = m;
  }

  private angle(idx: number, t: number): number {
    if (idx === 0) return Math.sin((t * Math.PI * 2) / 3.6) * 0.45;
    // Second arm: near the same period, phase drifts slowly in and out of step.
    return Math.sin((t * Math.PI * 2) / 3.8 + Math.sin(t * 0.11) * 0.9) * 0.5;
  }

  private startOffer() {
    const p = this.game.player.position;
    if (this.game.player.vehicle || this.game.dead) return;
    if ((p.x - CX) ** 2 + (p.z - CZ) ** 2 > 36) return;
    (this.game as any).interact?.offer({
      id: 'crane-duet-start', x: CX, y: 1, z: CZ, r: 6, priority: 4,
      label: `Crane Duet - ${PAY.petty} dollars, 6 lifts pay ${PAY.job} dollars`,
      act: () => this.begin(),
    });
  }

  private spawnCar() {
    try {
      const v = this.game.spawnVehicle('sedan', new THREE.Vector3(-485.5, 0.9, CZ - 12), 0, 0x0f6f7a);
      v.input.handbrake = true;
      this.car = v;
    } catch { this.car = null; }
  }

  private removeCar() {
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) this.game.removeVehicle(this.car);
    this.car = null;
  }

  private begin() {
    if (this.live || this.game.dead) return;
    if (!charge(this.game, PAY.petty, 'crane duet')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars to duet`);
      return;
    }
    this.live = true;
    this.left = RUN_S;
    this.lifted = 0;
    this.checkAcc = 0;
    this.dropT = 0;
    for (const piv of this.loadPivots) if (piv) piv.visible = true;
    this.runGroup.visible = true;
    if (this.rigger) this.rigger.object.visible = true;
    this.setBatchVisible(true);
    this.placeRings();
    this.spawnCar();
    this.game.hud.toast('DUET LIVE', 'Lift only when BOTH arms swing in step');
    this.game.bus.emit('mission', { kind: 'start', id: 'crane-duet', text: 'Lift 6 loads when both cranes are in step' });
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5, position: this.game.player.position });
  }

  private liftOffer() {
    if (!this.live || this.lifted >= NEED || this.game.dead) return;
    const p = this.game.player.position;
    const [rx, rz] = RINGS[this.lifted];
    if ((p.x - rx) ** 2 + (p.z - rz) ** 2 > 10.24) return; // 3.2 m: tap at the ring
    (this.game as any).interact?.offer({
      id: 'crane-duet-lift', x: rx, y: 1, z: rz, r: 3.2, priority: 5,
      label: this.inStep ? 'LIFT - in step!' : this.split ? 'LIFT - split arms' : 'Lift (wait for step)',
      act: () => this.tryLift(),
    });
  }

  private tryLift() {
    if (!this.live || this.lifted >= NEED) return;
    const p = this.game.player.position;
    if (p.x < -483 && this.laneHeatT <= 0) { // load dropped into a lane
      this.laneHeatT = 3;
      this.game.wanted.addHeat(15);
      this.game.hud.toast('LOAD IN THE LANE', '+15 heat - stay on the pavement');
    }
    const a = this.angle(0, this.game.time), b = this.angle(1, this.game.time);
    const aIn = Math.abs(a) < STEP, bIn = Math.abs(b) < STEP;
    if (aIn && bIn) {
      this.lifted++;
      this.placeRings();
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5, position: this.game.player.position });
      if (this.lifted >= NEED) { this.endRun(true); return; }
      this.game.hud.toast(`LIFTED ${this.lifted}/6`, 'In step - clean lift');
    } else if (aIn !== bIn) {
      this.left = Math.max(0, this.left - 10);
      this.dropT = 1.2;
      this.game.hud.toast('SPLIT LIFT', '-10 seconds: the load drops');
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.4, position: this.game.player.position });
    } else {
      this.game.hud.toast('OUT OF STEP', 'Wait until both arms swing together');
    }
  }

  private endRun(ok: boolean) {
    if (!this.live) return;
    this.live = false;
    this.runGroup.visible = false;
    if (this.rigger) this.rigger.object.visible = false;
    this.removeCar();
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'crane duet' });
      this.game.wanted.addHeat(-25);
      this.game.hud.toast('DUET BANKED!', `+${PAY.job} dollars - clean duet`);
      this.game.bus.emit('mission', { kind: 'pass', id: 'crane-duet' });
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5, position: this.game.player.position });
    } else {
      this.game.hud.toast('DUET LOST', 'Time ran out - the arms keep swinging');
      this.game.bus.emit('mission', { kind: 'fail', id: 'crane-duet' });
    }
    this.setBatchVisible(false);
    this.setHud('');
    this.shownHudKey = '';
  }

  stop() {
    if (this.live) this.endRun(false);
    else { this.runGroup.visible = false; this.setBatchVisible(false); this.setHud(''); }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private swingCheck() {
    this.inStep = Math.abs(this.angle(0, this.game.time)) < STEP && Math.abs(this.angle(1, this.game.time)) < STEP;
    const aIn = Math.abs(this.angle(0, this.game.time)) < STEP;
    const bIn = Math.abs(this.angle(1, this.game.time)) < STEP;
    this.split = aIn !== bIn;
    const key = `${this.lifted}|${Math.ceil(this.left)}|${this.inStep ? 2 : this.split ? 1 : 0}`;
    if (key !== this.shownHudKey) {
      this.shownHudKey = key;
      this.setHud(`DUET ${this.lifted}/6 - ${Math.ceil(this.left)}s - ${this.inStep ? 'IN STEP - LIFT' : this.split ? 'SPLIT - WAIT' : 'DRIFTING'}`);
    }
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const d2 = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2;
    const p = this.game.player.position;
    const nearPlayer = (p.x - CX) ** 2 + (p.z - CZ) ** 2 <= 3600;
    const ride: any = this.game.player.vehicle ?? (this.game as any).flying;
    const rp = ride?.position ?? ride?.mesh?.position ?? ride?.root?.position ?? ride?.group?.position;
    const nearRide = !!rp && (rp.x - CX) ** 2 + (rp.z - CZ) ** 2 <= 3600;
    this.setGroupVisible(d2 < NEAR * NEAR || nearPlayer || nearRide);
    if (d2 > NEAR * NEAR && !nearPlayer && !nearRide && !this.live) return;
    if (this.laneHeatT > 0) this.laneHeatT -= dt;
    const t = this.game.time;
    if (this.runGroup.visible) {
      for (let i = 0; i < 2; i++) {
        const a = this.angle(i, t);
        if (Math.abs(a - this.lastAngles[i]) > 1e-4) {
          this.lastAngles[i] = a;
          if (this.armPivots[i]) this.armPivots[i].rotation.z = a;
          if (this.loadPivots[i]) this.loadPivots[i].rotation.z = a;
        }
      }
      if (this.dropT > 0) {
        this.dropT -= dt;
        if (this.loadPivots[1]) this.loadPivots[1].visible = this.dropT <= 0;
      }
      const lamp = 0.6 + (this.inStep ? 1.4 : 0.7) * (0.5 + 0.5 * Math.sin(t * 6));
      if (Math.abs(lamp - this.lastLamp) > 0.05) { this.lastLamp = lamp; this.lampMat.emissiveIntensity = lamp; }
      if (this.rigger && d2 < 14400) this.rigger.update(dt);
    }
    if (this.live) {
      this.left -= dt;
      if (this.left <= 0) { this.endRun(false); return; }
      this.game.frameBlips.push(this.blip);
      this.checkAcc += dt;
      if (this.checkAcc >= 0.1) { this.checkAcc = 0; this.swingCheck(); }
      this.liftOffer();
    } else {
      this.startOffer();
      this.setHud('');
    }
  }

  busy() { return this.live; }

  debug() {
    return { active: this.live, visible: this.group.visible, lifted: this.lifted, left: Math.max(0, Math.ceil(this.left)), inStep: this.inStep, split: this.split };
  }

  dispose() {
    this.disposed = true;
    this.stop();
    this.removeCar();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh) m.geometry.dispose();
    });
    this.lampMat.dispose();
    this.batch?.dispose();
    this.restRing?.remove();
    this.hud?.remove();
    delete (this.game as any).craneDuet;
  }
}

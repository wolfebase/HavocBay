import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import type { Vehicle } from '../entities/Vehicle';
import { PAY } from './Bank';

const CX = 480, CZ = -376;
const NEAR = 300;
const RUN_TIME = 180;
const NEED = 6;
const PLANE_Y = 18;
const PLANE_R = 34;
const PLANE_SPEED = 16;
const GUST_PERIOD = 14;
const GUST_LEN = 5;
const _m = new THREE.Matrix4();
const _e = new THREE.Euler();

function part(w: number, h: number, d: number, x: number, y: number, z: number, rx: number, ry: number, rz: number, color: number): THREE.BufferGeometry {
  const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
  const n = g.attributes.position.count;
  const c = new Float32Array(n * 3);
  const r = ((color >> 16) & 255) / 255, gr = ((color >> 8) & 255) / 255, b = (color & 255) / 255;
  for (let i = 0; i < n; i++) { c[i * 3] = r; c[i * 3 + 1] = gr; c[i * 3 + 2] = b; }
  g.setAttribute('color', new THREE.BufferAttribute(c, 3));
  if (rx || ry || rz) g.applyMatrix4(_m.makeRotationFromEuler(_e.set(rx, ry, rz)));
  g.translate(x, y, z);
  return g;
}

function merged(parts: THREE.BufferGeometry[], mat: THREE.Material): THREE.Mesh | null {
  const geo = mergeGeometries(parts, false);
  parts.forEach((g) => g.dispose());
  if (!geo) return null;
  const mesh = new THREE.Mesh(geo, mat);
  mesh.castShadow = false;
  mesh.receiveShadow = true;
  return mesh;
}

export class PalmSeaplaneMailRun implements System {
  static anchor = { x: CX, z: CZ, r: 60 };
  private group = new THREE.Group();
  private liveGroup = new THREE.Group();
  private planeGroup = new THREE.Group();
  private rigMesh: THREE.Mesh | null = null;
  private bagMesh: THREE.Mesh | null = null;
  private bagMat!: THREE.MeshStandardMaterial;
  private planeMat!: THREE.MeshStandardMaterial;
  private ped: CharacterModel | null = null;
  private car: Vehicle | null = null;
  private ring: InstHandle;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private state: 'idle' | 'live' = 'idle';
  private timeLeft = 0;
  private bags = 0;
  private drops = 0;
  private dropCd = 0;
  private planeAng = 0;
  private bagState: 'none' | 'falling' | 'drifting' | 'still' = 'none';
  private bx = CX; private by = PLANE_Y; private bz = CZ;
  private bvx = 0; private bvy = 0; private bvz = 0;
  private windX = 2; private windZ = 1;
  private gust = false;
  private gustAcc = 0;
  private t = 0;
  private disposed = false;
  private blip = { x: CX, z: CZ, color: '#ffd23f', size: 8, job: true };

  constructor(private game: Game) {
    (game as any).palmSeaplaneMailRun = this;
    this.group.name = 'palm-seaplane-mail-run';
    this.liveGroup.name = 'palm-seaplane-mail-run-live';
    this.liveGroup.visible = false;
    game.gfx.scene.add(this.group, this.liveGroup);
    // At rest: only the MAIL sign (the ring is added below).
    props.add(this.group, 'sign', { x: CX, z: CZ - 3.5, rotY: Math.PI / 2, text: 'MAIL', color: 0xff7a5c });
    // While a run is live: lamp, floodlight and cones, kept on the pavement west of x = 492.
    props.add(this.liveGroup, 'lamp', { x: CX - 4, z: CZ + 6 });
    props.add(this.liveGroup, 'floodlight', { x: CX - 4, z: CZ - 8, rotY: Math.PI / 2 });
    props.add(this.liveGroup, 'cones', { x: CX + 1, z: CZ + 6, rotY: Math.PI / 2, color: 0xff6a1f });
    this.planeMat = mats.std({ vertexColors: true, roughness: 0.55 });
    this.buildRig();
    this.buildPlane();
    this.buildBag();
    this.buildPed();
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 1.5, color: 0xffd23f, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.hud.style.display = 'none';
    game.hud.region('bc').appendChild(this.hud);
  }

  private buildRig() {
    const mesh = merged([
      part(0.5, 1.2, 0.5, -1.6, 0.6, 0, 0, 0, 0, 0x8a5a3a),
      part(0.5, 1.2, 0.5, 1.6, 0.6, 0, 0, 0, 0, 0x8a5a3a),
      part(0.5, 1.2, 0.5, -1.6, 0.6, 1.4, 0, 0, 0, 0x8a5a3a),
      part(0.5, 1.2, 0.5, 1.6, 0.6, 1.4, 0, 0, 0, 0x8a5a3a),
      part(4.2, 0.25, 0.4, 0, 1.3, 0, 0, 0, 0, 0x2f8f8a),
      part(4.2, 0.25, 0.4, 0, 1.3, 1.4, 0, 0, 0, 0x2f8f8a),
      part(0.4, 0.25, 1.8, -1.6, 1.3, 0.7, 0, 0, 0, 0x2f8f8a),
      part(0.4, 0.25, 1.8, 1.6, 1.3, 0.7, 0, 0, 0, 0x2f8f8a),
    ], this.planeMat);
    if (!mesh) return;
    mesh.position.set(CX - 2, 0, CZ - 2);
    this.rigMesh = mesh;
    this.liveGroup.add(mesh);
  }

  private buildPlane() {
    const mesh = merged([
      part(5.6, 0.7, 0.8, 0, 0, 0, 0, 0, 0, 0xffe8c8),
      part(1.3, 0.55, 0.65, 2.7, 0.15, 0, 0, 0, 0, 0xff7a5c),
      part(0.25, 1.0, 0.12, -3.2, 0.6, 0, 0, 0, 0, 0xff5a3c),
      part(1.1, 0.12, 1.6, -3.1, 0.4, 0, 0, 0, 0, 0x2fd8ff),
      part(6.8, 0.14, 0.9, -0.3, 0.5, 0, 0, 0, 0, 0x2fd8ff),
      part(0.9, 0.5, 0.5, -1.7, 0.1, 0, 0, 0, 0, 0x222222),
      part(1.5, 0.5, 0.12, 3.2, 0, 0, 0, Math.PI / 2, 0, 0x222222),
      part(0.5, 0.18, 0.18, -0.2, -0.5, 0.6, 0, 0, 0, 0x8a5a2a),
      part(0.5, 0.18, 0.18, -0.2, -0.5, -0.6, 0, 0, 0, 0x8a5a2a),
      part(0.5, 0.18, 0.18, -0.2, -0.5, 0.6, 0, 0, 0, 0x8a5a2a),
    ], this.planeMat);
    if (mesh) this.planeGroup.add(mesh);
    this.planeGroup.position.set(CX - 2, 1.55, CZ - 2);
    this.planeGroup.rotation.y = Math.PI / 2;
    this.liveGroup.add(this.planeGroup);
  }

  private buildBag() {
    this.bagMat = mats.unique({ vertexColors: true, roughness: 0.85 });
    const body = new THREE.SphereGeometry(0.42, 10, 8).toNonIndexed();
    body.scale(1, 0.72, 0.8);
    const n = body.attributes.position.count;
    const c = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) { c[i * 3] = 0.95; c[i * 3 + 1] = 0.48; c[i * 3 + 2] = 0.36; }
    body.setAttribute('color', new THREE.BufferAttribute(c, 3));
    const strap = part(0.86, 0.08, 0.1, 0, 0.05, 0, 0, 0, 0, 0x2fd8ff);
    const tie = part(0.16, 0.2, 0.16, 0, -0.28, 0, 0, 0, 0, 0x222222);
    const mesh = merged([body, strap, tie], this.bagMat);
    if (!mesh) return;
    mesh.visible = false;
    this.bagMesh = mesh;
    this.liveGroup.add(mesh);
  }

  private buildPed() {
    const m = new CharacterModel(MODELS.man);
    m.applyLook(randomLook('worker', false, () => 0.4));
    m.object.position.set(CX - 1, 0, CZ + 4);
    m.object.rotation.y = Math.PI / 2;
    m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
    this.ped = m;
    this.liveGroup.add(m.object);
  }

  start() {
    if (this.disposed || this.state === 'live') return;
    this.state = 'live';
    this.liveGroup.visible = true;
    this.ring.set(CX, 0.06, CZ, 1.5); this.ring.setColor(0xffd23f);
    // Parked car appears only while a run is live, on the pavement west of x = 492 (x = 481.5, 10.5 m from the centre line).
    if (!this.car || this.car.destroyed) {
      try {
        this.car = this.game.spawnVehicle('sedan', new THREE.Vector3(CX + 1.5, 0.9, CZ + 10), 0, 0xff7a5c);
        this.car.input.handbrake = true;
      } catch { this.car = null; }
    }
    this.timeLeft = RUN_TIME;
    this.bags = 0;
    this.drops = 0;
    this.dropCd = 2;
    this.planeAng = Math.PI;
    this.clearBag();
    this.game.hud.toast('MAIL RUN LIVE', 'Call a drop only on a gust');
    this.game.bus.emit('mission', { kind: 'start', id: 'palm-seaplane-mail-run', text: 'Catch 6 drifting mail bags' });
    (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/whoosh_001.ogg', { volume: 0.4, position: new THREE.Vector3(CX, 2, CZ) });
  }

  stop() { this.end(false); }

  private end(ok: boolean) {
    if (this.state === 'idle') return;
    this.state = 'idle';
    this.clearBag();
    this.gust = false;
    this.ring.set(CX, 0.06, CZ, 1.5); this.ring.setColor(0xffd23f);
    this.liveGroup.visible = false;
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) {
      try { this.car.input.handbrake = true; this.game.removeVehicle(this.car); } catch { /* gone */ }
    }
    this.car = null;
    this.planeGroup.position.set(CX - 2, 1.55, CZ - 2);
    this.planeGroup.rotation.y = Math.PI / 2;
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.heist, reason: 'seaplane mail run complete' });
      this.game.wanted.addHeat(-25);
      this.game.hud.toast('MAIL RUN BANKED', `+${PAY.heist} dollars, 25 heat cleared`);
      this.game.bus.emit('mission', { kind: 'pass', id: 'palm-seaplane-mail-run' });
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 2, CZ) });
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'palm-seaplane-mail-run' });
      this.game.hud.toast('MAIL RUN OVER', `${this.bags}/${NEED} bags caught`);
    }
    this.setHud('');
  }

  busy() { return this.state === 'live'; }

  private clearBag() {
    this.bagState = 'none';
    if (this.bagMesh) this.bagMesh.visible = false;
  }

  private sampleWind() {
    const w = (this.game as any).weather?.wind;
    if (w && typeof w.x === 'number' && typeof w.z === 'number') { this.windX = w.x; this.windZ = w.z; }
    else { this.windX = 2 + Math.sin(this.t * 0.3) * 0.6; this.windZ = 1 + Math.cos(this.t * 0.23) * 0.4; }
    const sp = Math.hypot(this.windX, this.windZ);
    const target = Math.min(4.5, Math.max(1.6, sp));
    if (sp > 0.01) { this.windX = this.windX / sp * target; this.windZ = this.windZ / sp * target; }
    else { this.windX = target; this.windZ = 0; }
  }

  private gustCheck() {
    const w = (this.game as any).weather?.wind;
    const speed = w && typeof w.x === 'number' ? Math.hypot(w.x, w.z) : 0;
    const phase = ((this.game.time % GUST_PERIOD) + GUST_PERIOD) % GUST_PERIOD;
    const now = phase < GUST_LEN || speed > 4.5;
    if (now && !this.gust) {
      this.game.hud.toast('GUST STREAMING', 'Call the drop now');
      (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/whoosh_001.ogg', { volume: 0.45, position: new THREE.Vector3(CX, 3, CZ) });
    }
    this.gust = now;
    this.ring.setColor(this.gust ? 0x2fd8ff : 0xffd23f);
  }

  private callDrop() {
    if (this.state !== 'live' || this.bagState !== 'none' || this.dropCd > 0) return;
    this.drops++;
    this.bagState = 'falling';
    this.bx = this.planeGroup.position.x; this.by = PLANE_Y - 0.5; this.bz = this.planeGroup.position.z;
    const calm = !this.gust;
    if (calm) {
      this.timeLeft -= 10;
      this.game.hud.toast('CALM DROP', 'Costs 10 s - wait for a gust');
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.4, position: new THREE.Vector3(this.bx, 3, this.bz) });
    } else {
      this.game.hud.toast('GUST DROP', 'Chase where it drifts');
      (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/whoosh_001.ogg', { volume: 0.5, position: new THREE.Vector3(this.bx, 3, this.bz) });
    }
    this.bvx = Math.cos(this.planeAng + Math.PI / 2) * 2 + this.windX * 0.5;
    this.bvz = -Math.sin(this.planeAng + Math.PI / 2) * 2 + this.windZ * 0.5;
    if (calm) { this.bvx *= 0.3; this.bvz *= 0.3; }
    this.bvy = -5;
    if (this.bagMesh) { this.bagMesh.visible = true; this.bagMesh.position.set(this.bx, this.by, this.bz); }
    if (this.timeLeft <= 0) this.end(false);
  }

  private grab() {
    if (this.state !== 'live' || this.bagState === 'none') return;
    if (this.bagState === 'drifting') {
      this.clearBag();
      this.bags++;
      this.dropCd = 2;
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'drifting mail bag' });
      this.game.hud.toast('BAG BANKED', `+${PAY.petty} dollars - ${this.bags}/${NEED}`);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/drop_002.ogg', { volume: 0.6, position: new THREE.Vector3(this.bx, 1, this.bz) });
      if (this.bags >= NEED) this.end(true);
    } else {
      this.timeLeft -= 10;
      this.game.hud.toast('STILL BAG', 'Grabbing a still bag costs 10 s');
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.4, position: new THREE.Vector3(this.bx, 1, this.bz) });
      if (this.timeLeft <= 0) this.end(false);
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    if (this.disposed) return;
    this.t += dt;
    const cam = this.game.gfx.camera.position;
    const dcx = cam.x - CX, dcz = cam.z - CZ;
    const dist2 = dcx * dcx + dcz * dcz;
    this.group.visible = dist2 < NEAR * NEAR;
    this.liveGroup.visible = dist2 < NEAR * NEAR && this.state === 'live';
    if (dist2 > NEAR * NEAR) { this.setHud(''); return; }
    if (this.state === 'live') {
      this.timeLeft -= dt;
      if (this.timeLeft <= 0) { this.end(false); return; }
      this.dropCd = Math.max(0, this.dropCd - dt);
      this.gustAcc += dt;
      if (this.gustAcc >= 0.1) { this.gustAcc = 0; this.gustCheck(); this.sampleWind(); }
      this.planeAng += (PLANE_SPEED / PLANE_R) * dt;
      const px = CX + Math.cos(this.planeAng) * PLANE_R;
      const pz = CZ + Math.sin(this.planeAng) * PLANE_R;
      this.planeGroup.position.set(px, PLANE_Y + Math.sin(this.t * 1.1) * 0.5, pz);
      this.planeGroup.rotation.y = -this.planeAng - Math.PI / 2;
      if (this.bagState === 'falling' && this.bagMesh) {
        this.bvy -= 14 * dt;
        this.bx += this.bvx * dt; this.bz += this.bvz * dt; this.by += this.bvy * dt;
        if (this.by <= 0.35) {
          this.by = 0.35;
          if (this.gust) { this.bagState = 'drifting'; this.bvx = this.windX * 1.3; this.bvz = this.windZ * 1.3; }
          else { this.bagState = 'still'; this.bvx = 0; this.bvz = 0; }
          this.game.hud.toast(this.bagState === 'drifting' ? 'BAG DOWN' : 'BAG DOWN STILL', 'Chase the bag');
        }
        this.bagMesh.position.set(this.bx, this.by, this.bz);
        this.bagMesh.rotation.z = Math.min(0.6, -this.bvy * 0.03);
      } else if (this.bagState === 'drifting' && this.bagMesh) {
        this.bx += this.bvx * dt; this.bz += this.bvz * dt;
        if (this.bx < CX - 26) { this.bx = CX - 26; this.bvx = Math.abs(this.bvx) * 0.4; }
        if (this.bx > CX + 26) { this.bx = CX + 26; this.bvx = -Math.abs(this.bvx) * 0.4; }
        if (this.bz < CZ - 26) { this.bz = CZ - 26; this.bvz = Math.abs(this.bvz) * 0.4; }
        if (this.bz > CZ + 26) { this.bz = CZ + 26; this.bvz = -Math.abs(this.bvz) * 0.4; }
        this.bagMesh.position.set(this.bx, 0.35 + Math.abs(Math.sin(this.t * 6)) * 0.05, this.bz);
        this.bagMesh.rotation.z = Math.sin(this.t * 5) * 0.12;
      }
    }
    if (this.state === 'live') {
      this.blip.x = this.bagState === 'none' ? CX : this.bx;
      this.blip.z = this.bagState === 'none' ? CZ : this.bz;
      this.game.frameBlips.push(this.blip);
      if (this.bagState !== 'none') this.ring.set(this.bx, 0.06, this.bz, 1.5);
    }
    if (this.state === 'live' && this.ped && dist2 < 14400) this.ped.update(dt);
    const p = this.game.player.position;
    const nearRig = !this.game.player.vehicle && !this.game.dead && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 625;
    if (this.state === 'idle' && nearRig) {
      (this.game as any).interact?.offer({ id: 'palm-seaplane-start', x: CX, y: 1, z: CZ, r: 7, priority: 3, hold: 1, label: `Seaplane mail run - 6 bags, 3 minutes`, act: () => this.start() });
    }
    if (this.state === 'live' && nearRig && this.bagState === 'none' && this.dropCd <= 0) {
      (this.game as any).interact?.offer({
        id: 'palm-seaplane-drop', x: CX, y: 1, z: CZ, r: 7, priority: 4, hold: 1,
        label: this.gust ? 'GUST! Call the drop' : 'Call the drop - calm costs 10 s',
        act: () => this.callDrop(),
      });
    }
    if (this.state === 'live' && this.bagState !== 'none' && !this.game.player.vehicle && !this.game.dead && (p.x - this.bx) ** 2 + (p.z - this.bz) ** 2 < 16) {
      (this.game as any).interact?.offer({
        id: 'palm-seaplane-grab', x: this.bx, y: 1, z: this.bz, r: 4, priority: 5, hold: 1,
        label: this.bagState === 'drifting' ? `Grab drifting bag ${this.bags + 1}/${NEED}` : `Bag is still - grab costs 10 s (${this.bags}/${NEED})`,
        act: () => this.grab(),
      });
    }
    this.setHud(this.state === 'live'
      ? `${this.gust ? 'GUST!' : 'CALM'} ${this.bags}/${NEED} - ${Math.ceil(Math.max(0, this.timeLeft))}s left`
      : '');
  }

  debug() {
    return { active: this.state === 'live', visible: this.group.visible, state: this.state, bags: this.bags, drops: this.drops, gust: this.gust, bag: this.bagState, bagX: Math.round(this.bx), bagZ: Math.round(this.bz), timeLeft: Math.ceil(Math.max(0, this.timeLeft)) };
  }

  dispose() {
    this.disposed = true;
    this.setHud('');
    this.ring.remove();
    this.hud?.remove();
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) this.game.removeVehicle(this.car);
    this.car = null;
    this.bagMat.dispose();
    for (const g of [this.group, this.liveGroup]) g.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.game.gfx.scene.remove(this.group, this.liveGroup);
    delete (this.game as any).palmSeaplaneMailRun;
  }
}

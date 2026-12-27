/**
 * S4181 - Neon Strip delivery spill. A Parcelo van tips and lists on the
 * pavement west of street x = -164 (-176, 396). The list is the sorter:
 * boxes only roll while the van lists, so gather on the list - a grab on a
 * level van costs 10 seconds. Six grabs bank PAY.job.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { PAY } from './Bank';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';

const CX = -176, CZ = 396;
const NEAR = 300;
const N = 12, NEED = 6, PENALTY = 10;
const LIST_T = 3.2, LEVEL_T = 2.4;
const PINK = 0xff2d78, CYAN = 0x35e0ff, WARM = 0xffd98a;
const PARCEL = [0xc9a06a, 0x9a6b3f, 0xd8b98a, 0x8a5a3a, 0xe0c48f, 0x7a4f2c, 0xb98a52, 0xd9c9a8, 0xc9a06a, 0x9a6b3f, 0xd8b98a, 0x8a5a3a];
const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _p = new THREE.Vector3();
const _s = new THREE.Vector3(0.7, 0.7, 0.7);
const _c = new THREE.Color();
const _z = new THREE.Vector3(0, 0, 1);

function tint(geo: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = geo.getAttribute('position').count;
  const arr = new Float32Array(n * 3);
  const c = new THREE.Color(hex);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  geo.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return geo;
}
function part(list: THREE.BufferGeometry[], hex: number, geo: THREE.BufferGeometry, x: number, y: number, z: number) {
  const g = geo.toNonIndexed();
  g.translate(x, y, z);
  list.push(tint(g, hex));
}

interface Box { x: number; y: number; z: number; rot: number; state: number; delay: number; seed: number }

export class NeonStripDeliverySpill implements System {
  static anchor = { x: CX, z: CZ, r: 40 };
  private group = new THREE.Group();
  private runGroup = new THREE.Group(); // dressing only while a spill is live
  private ring: InstHandle;
  private boxes: InstBatch;
  private lampMat = mats.unique({ color: 0x111111, emissive: CYAN, emissiveIntensity: 0.7 });
  private lampHead!: THREE.Mesh;
  private staticGeo: THREE.BufferGeometry | null = null;
  private van: Vehicle | null = null;
  private ped: CharacterModel | null = null;
  private items: Box[] = [];
  private blip: Blip = { x: CX, z: CZ, color: '#ff2d78', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private listing = false;
  private phaseT = 0;
  private runT = 0;
  private grabs = 0;
  private roll = 0;
  private checkAcc = 0;
  private nextAuto = 6;
  private lastLamp = -1;
  private lastRingCol = -1;
  private paid = 0;

  constructor(private game: Game) {
    (game as any).neonStripDeliverySpill = this;
    this.group.name = 'neon-strip-delivery-spill';
    this.group.userData.noBatch = true;
    this.runGroup.name = 'neon-strip-delivery-spill-run';
    this.runGroup.visible = false;
    this.group.add(this.runGroup);
    game.gfx.scene.add(this.group);
    this.build();
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 1.5, color: PINK, owner: this.group });
    this.boxes = inst.batch('box', N, { owner: this.group, base: new THREE.Matrix4().makeScale(0.7, 0.7, 0.7) });
    this.boxes.visible = false;
    for (let i = 0; i < N; i++) this.boxes.setColorAt(i, _c.setHex(PARCEL[i]));
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
  }

  private build() {
    const parts: THREE.BufferGeometry[] = [];
    part(parts, 0x6b7280, new THREE.CylinderGeometry(0.07, 0.09, 2.6, 8), -178.6, 1.3, 392);
    part(parts, 0x3a3f47, new THREE.BoxGeometry(0.5, 0.14, 0.5), -178.6, 0.07, 392);
    part(parts, 0x35e0ff, new THREE.BoxGeometry(0.34, 0.12, 0.34), -178.6, 2.66, 392);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      this.staticGeo = geo;
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.6, metalness: 0.4 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix(); mesh.userData.noBatch = true;
      this.runGroup.add(mesh);
    }
    const headGeo = new THREE.SphereGeometry(0.22, 12, 10);
    this.lampHead = new THREE.Mesh(headGeo, this.lampMat);
    this.lampHead.position.set(-178.6, 2.9, 392);
    this.lampHead.castShadow = false; this.lampHead.userData.noBatch = true;
    this.runGroup.add(this.lampHead);
    // At rest only the SPILL sign and the ring below it; the rest waits for a run.
    props.add(this.group, 'neon', { x: -181, y: 3.4, z: CZ, rotY: Math.PI / 2, text: 'SPILL', color: PINK });
    props.add(this.runGroup, 'lamp', { x: -180, z: CZ + 6, color: WARM });
    props.add(this.runGroup, 'floodlight', { x: -180, z: CZ - 6, rotY: Math.PI / 2, color: CYAN });
    props.add(this.runGroup, 'cones', { x: -175.2, z: CZ + 3.5, rotY: Math.PI / 2, color: 0xff7a2a });
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }
  private setLamp(v: number) { if (v !== this.lastLamp) { this.lastLamp = v; this.lampMat.emissiveIntensity = v; } }
  private setRingCol(hex: number) { if (hex !== this.lastRingCol) { this.lastRingCol = hex; this.ring.setColor(hex); } }
  private sound(path: string) {
    try { (this.game as any).audio?.play(path, { volume: 0.5, position: new THREE.Vector3(CX, 1.5, CZ) }); } catch { /* no audio */ }
  }

  start() {
    if (this.active || this.disposed) return;
    this.active = true;
    this.runGroup.visible = true;
    this.listing = false; this.phaseT = 0;
    this.runT = 60 + Math.random() * 30;
    this.grabs = 0; this.roll = 0; this.checkAcc = 0;
    this.resetBoxes();
    const kind = 'delivery' in VEHICLE_SPECS ? 'delivery' : 'van' in VEHICLE_SPECS ? 'van' : 'sedan';
    try {
      this.van = this.game.spawnVehicle(kind, new THREE.Vector3(CX, 0.9, CZ), 0, 0x2a6fd8);
      this.van.input.handbrake = true;
    } catch { this.van = null; }
    this.spawnDriver();
    this.boxes.visible = true;
    this.syncBoxes();
    this.game.bus.emit('mission', { kind: 'start', id: 'neon-strip-delivery-spill', text: 'Grab boxes only while the van lists - 6 grabs' });
    this.game.hud.toast('DELIVERY SPILL!', 'Boxes roll only while the van lists - grab on the list');
    this.sound('/assets/audio/kenney-impact-sounds/impactSoft_heavy_001.ogg');
  }
  stop() {
    if (!this.active) return;
    this.active = false;
    this.runGroup.visible = false;
    this.listing = false; this.roll = 0;
    this.removeVan();
    this.clearDriver();
    this.boxes.visible = false;
    this.setHud('');
    this.nextAuto = this.game.time + 360;
  }
  private finish(ok: boolean) {
    if (!this.active) return;
    if (ok) {
      this.paid++;
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'neon strip delivery spill' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'neon-strip-delivery-spill' });
      this.game.hud.toast('SPILL CLEARED!', `6 grabs on the list: +${PAY.job} dollars`);
      this.sound('/assets/audio/kenney-interface-sounds/confirmation_001.ogg');
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'neon-strip-delivery-spill' });
      this.game.hud.toast('VAN RIGHTED', `${this.grabs} grabs - next spill in 6 minutes`);
    }
    this.stop();
  }

  private resetBoxes() {
    this.items.length = 0;
    for (let i = 0; i < N; i++) {
      const row = i % 3, col = Math.floor(i / 3);
      this.items.push({ x: -174.6, y: 1.25 + row * 0.72, z: CZ - 2.6 + col * 1.05 + (row % 2) * 0.4, rot: (i % 5) * 0.4, state: 0, delay: 0.2 + (i % 4) * 0.45, seed: i * 1.7 });
    }
  }
  private spawnDriver() {
    this.clearDriver();
    try {
      const m = new CharacterModel(MODELS.man);
      m.applyLook(randomLook('worker', false, () => 0.31));
      m.object.position.set(-173.6, 0, CZ + 3.4);
      m.object.rotation.y = -Math.PI / 2;
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.group.add(m.object);
      this.ped = m;
    } catch { this.ped = null; }
  }
  private clearDriver() {
    if (this.ped) this.group.remove(this.ped.object);
    this.ped = null;
  }
  private removeVan() {
    if (this.van && !this.van.destroyed && this.game.player.vehicle !== this.van) this.game.removeVehicle(this.van);
    this.van = null;
  }

  private syncBoxes() {
    for (let i = 0; i < N; i++) {
      const b = this.items[i];
      if (!b || b.state === 3) { this.boxes.handles[i].setVisible(false); continue; }
      this.boxes.handles[i].setVisible(true);
      _q.setFromAxisAngle(_z, b.rot);
      _m.compose(_p.set(b.x, b.y, b.z), _q, _s);
      this.boxes.setMatrixAt(i, _m);
    }
  }

  private stepBoxes(d: number) {
    for (const b of this.items) {
      if (b.state === 3) continue;
      if (this.listing && b.state !== 1) {
        b.delay -= d;
        if (b.delay <= 0) b.state = 1;
      }
      if (b.state !== 1) continue;
      // Roll east toward the kerb (stays on the pavement) and tumble.
      b.x = Math.min(-172.9, b.x + d * 1.1);
      b.y = Math.max(0.42, b.y - d * 1.4);
      b.rot += d * 2.4;
      if (b.y <= 0.42 && b.x >= -173.4) b.state = 2; // settled on the pavement
    }
  }

  private grab(b: Box) {
    if (!this.active || b.state === 3) return;
    b.state = 3; // collected; respawns on the van after a beat
    if (this.listing) {
      this.grabs++;
      this.sound('/assets/audio/kenney-interface-sounds/confirmation_001.ogg');
      this.game.hud.toast(`GOT IT ON THE LIST ${this.grabs}/${NEED}`, this.grabs >= NEED ? 'That is the whole spill' : 'Keep riding the list');
      if (this.grabs >= NEED) this.finish(true);
    } else {
      this.grabs++;
      this.runT = Math.max(0, this.runT - PENALTY);
      this.sound('/assets/audio/kenney-interface-sounds/error_004.ogg');
      this.game.hud.toast(`LEVEL VAN! ${this.grabs}/${NEED}`, `-10 seconds - wait for the list`);
      if (this.grabs >= NEED) this.finish(true);
    }
    // Respawn this box on the van so the spill keeps feeding.
    if (this.active) {
      const i = this.items.indexOf(b);
      b.state = 0; b.delay = 1.2 + Math.random(); b.x = -174.6; b.y = 1.25 + (i % 3) * 0.72; b.z = CZ - 2.6 + Math.floor(i / 3) * 1.05;
    }
  }

  busy(): boolean { return this.active; }
  debug() {
    return { active: this.active, visible: this.group.visible, listing: this.listing, grabs: this.grabs, timeLeft: Math.max(0, Math.round(this.runT)), boxes: this.items.filter((b) => b.state !== 3).length, van: !!this.van, paid: this.paid };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.removeVan();
    this.clearDriver();
    this.ring.remove();
    this.boxes.dispose();
    this.staticGeo?.dispose();
    this.lampHead.geometry.dispose();
    this.lampMat.dispose();
    this.setHud('');
    this.hud?.remove();
    this.game.gfx.scene.remove(this.group);
    delete (this.game as any).neonStripDeliverySpill;
  }

  update(dt: number) {
    if (this.disposed) return;
    if (!this.active && this.game.time >= this.nextAuto) {
      const h = this.game.gfx.timeOfDay;
      if (h >= 9 && h < 18) this.start();
      else this.nextAuto = this.game.time + 30;
    }
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) return;
    const d = Math.min(dt, 0.05);
    if (!this.active) {
      this.setLamp(0.7); this.setRingCol(PINK);
      this.setHud('');
      return;
    }
    // 10 Hz: phase switch, countdown, park the van.
    this.checkAcc += d;
    if (this.checkAcc >= 0.1) {
      this.checkAcc = 0;
      this.runT -= 0.1;
      this.phaseT += 0.1;
      if (this.listing && this.phaseT >= LIST_T) { this.listing = false; this.phaseT = 0; }
      else if (!this.listing && this.phaseT >= LEVEL_T) { this.listing = true; this.phaseT = 0; }
      if (this.van && !this.van.destroyed && this.game.player.vehicle !== this.van) {
        this.van.input.handbrake = true;
        this.van.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
        this.van.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
      }
      if (this.runT <= 0) { this.finish(false); return; }
    }
    // Visual list: tilt the van mesh (syncMesh has already run this frame).
    const target = this.listing ? Math.sin(this.game.time * 2.2) * 0.16 : 0;
    this.roll += (target - this.roll) * Math.min(1, d * 6);
    if (this.van && !this.van.destroyed && this.game.player.vehicle !== this.van && Math.abs(this.roll) > 0.001) {
      _q.setFromAxisAngle(_z, this.roll);
      this.van.mesh.quaternion.premultiply(_q);
    }
    this.setLamp(this.listing ? 2.6 : 0.6);
    this.setRingCol(this.listing ? CYAN : PINK);
    this.stepBoxes(d);
    this.syncBoxes();
    if (this.ped && Math.abs(cam.x - CX) < 120 && Math.abs(cam.z - CZ) < 120) { try { this.ped.update(dt); } catch { /* anim optional */ } }
    this.game.frameBlips.push(this.blip);
    const p = this.game.player.position;
    if (!this.game.player.vehicle && !this.game.dead) {
      let best: Box | null = null, bd = 3.6 * 3.6;
      for (const b of this.items) {
        if (b.state === 3) continue;
        const dd = (p.x - b.x) ** 2 + (p.z - b.z) ** 2;
        if (dd < bd) { bd = dd; best = b; }
      }
      if (best) {
        (this.game as any).interact?.offer({
          id: 'neon-strip-spill-box', x: best.x, y: 1, z: best.z, r: 3.6, priority: 6,
          label: this.listing ? `Grab the rolling box! ${this.grabs}/${NEED}` : `Grab a box - van is level, costs 10 s (${this.grabs}/${NEED})`,
          act: () => this.grab(best!),
        });
      }
    }
    this.setHud(`${this.listing ? 'LISTING - GRAB NOW' : 'LEVEL - WAIT FOR THE LIST'} ${this.grabs}/${NEED} - ${Math.ceil(this.runT)}s`);
  }
}

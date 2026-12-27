import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { props } from '../render/PropKit';
import { inst } from '../render/SharedInst';
import { PAY } from '../systems/Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import type { Vehicle } from '../entities/Vehicle';

const CX = 369, CZ = -258.5;
const NEAR = 300;
const CORAL = 0xff6b5e, TURQ = 0x2fd8c7, SAND = 0xe8d5a8;
const _up = new THREE.Vector3(0, 1, 0);
const _dir = new THREE.Vector3(), _mid = new THREE.Vector3(), _q = new THREE.Quaternion();

function paint(geo: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = geo.attributes.position.count;
  const c = new Float32Array(n * 3);
  const col = new THREE.Color(hex);
  for (let i = 0; i < n; i++) { c[i * 3] = col.r; c[i * 3 + 1] = col.g; c[i * 3 + 2] = col.b; }
  geo.setAttribute('color', new THREE.BufferAttribute(c, 3));
  return geo;
}
function box(w: number, h: number, d: number, x: number, y: number, z: number, hex: number, ry = 0): THREE.BufferGeometry {
  const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
  if (ry) g.rotateY(ry);
  g.translate(x, y, z);
  return paint(g, hex);
}
function cyl(r: number, h: number, x: number, y: number, z: number, hex: number, seg = 8): THREE.BufferGeometry {
  const g = new THREE.CylinderGeometry(r, r, h, seg).toNonIndexed();
  g.translate(x, y, z);
  return paint(g, hex);
}

export class PalmCoralKiteParade implements System {
  static anchor = { x: CX, z: CZ, r: 40 };
  private group = new THREE.Group();
  private disposed = false;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ff6b5e', size: 8, job: true };
  private ring!: ReturnType<typeof inst.add>;
  private kites: THREE.Mesh[] = [];
  private lines: THREE.Mesh[] = [];
  private lampMat: THREE.MeshStandardMaterial;
  private lampGlow!: THREE.Mesh;
  private runner: CharacterModel;
  private runnerX = CX - 8;
  private runnerDir = 1;
  private car: Vehicle | null = null;
  private live = false;
  private banked = false;
  private elapsed = 0;
  private duration = 75;
  private rises = 0;
  private payingOut = false;
  private payoutAcc = 0;
  private nextStart = 0;
  private altitude = 2.2;
  private lastAlt = -1;
  private lastPay = false;

  constructor(private game: Game) {
    (game as any).palmCoralKiteParade = this;
    this.group.name = 'palm-coral-kite-parade';
    game.gfx.scene.add(this.group);
    this.nextStart = game.time + 15;
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 9, color: CORAL, owner: this.group });
    this.lampMat = mats.unique({ color: 0xffe9b0, emissive: CORAL, emissiveIntensity: 0.6, roughness: 0.4 });
    this.build();
    this.runner = new CharacterModel(MODELS.man);
    this.runner.applyLook(randomLook('casual', false, () => 0.3));
    this.runner.object.position.set(this.runnerX, 0, CZ + 3);
    this.runner.whenReady.then(() => this.runner.play('idle', 0)).catch(() => {});
    this.group.add(this.runner.object);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    this.car = this.game.spawnVehicle('sedan', new THREE.Vector3(378, 0.9, -254.6), Math.PI / 2, TURQ);
    this.car.input.handbrake = true;
  }

  private build() {
    const parts: THREE.BufferGeometry[] = [];
    parts.push(box(22, 0.08, 16, CX, 0.04, CZ, SAND));
    for (const dx of [-9, -3, 3, 9]) {
      parts.push(cyl(0.09, 3.2, CX + dx, 1.6, CZ - 3, 0x8a6a4a));
      parts.push(cyl(0.09, 3.2, CX + dx, 1.6, CZ + 3, 0x8a6a4a));
    }
    parts.push(box(20, 0.12, 0.12, CX, 3.2, CZ - 3, TURQ));
    parts.push(box(20, 0.12, 0.12, CX, 3.2, CZ + 3, CORAL));
    for (const dx of [-9, -3, 3, 9]) parts.push(box(0.14, 0.14, 6.4, CX + dx, 3.2, CZ, 0x9aa3ab));
    for (let i = 0; i < 8; i++) parts.push(box(0.5, 0.35, 0.5, CX - 9.5 + i * 2.7, 0.18, CZ + 6.5, i % 2 ? CORAL : TURQ));
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      const rail = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.8 }));
      rail.castShadow = false; rail.receiveShadow = true;
      rail.matrixAutoUpdate = false; rail.updateMatrix();
      this.group.add(rail);
    }
    const kiteGeo = new THREE.ConeGeometry(1.05, 2.3, 4, 1);
    kiteGeo.rotateY(Math.PI / 4);
    const kiteMat = mats.std({ vertexColors: false, roughness: 0.6, side: THREE.DoubleSide });
    for (let i = 0; i < 3; i++) {
      const k = new THREE.Mesh(kiteGeo, kiteMat);
      k.position.set(CX - 6 + i * 6, 2.2, CZ - 1 + i * 1.2);
      k.scale.set(1, 1, 0.22);
      k.castShadow = false;
      this.kites.push(k);
      this.group.add(k);
      const line = new THREE.Mesh(new THREE.CylinderGeometry(0.02, 0.02, 1, 5), mats.std({ color: 0xd8d8d8, roughness: 0.6 }));
      line.castShadow = false;
      this.lines.push(line);
      this.group.add(line);
    }
    this.lampGlow = new THREE.Mesh(new THREE.SphereGeometry(0.28, 10, 8), this.lampMat);
    this.lampGlow.position.set(CX + 8, 4.1, CZ - 3);
    this.lampGlow.castShadow = false;
    this.group.add(this.lampGlow);
    const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.07, 0.09, 4.1, 8), mats.std({ color: 0x555c63, roughness: 0.5, metalness: 0.6 }));
    pole.position.set(CX + 8, 2.05, CZ - 3);
    pole.castShadow = false;
    this.group.add(pole);
    props.add(this.group, 'neon', { x: CX - 7, y: 3.4, z: CZ - 6.5, rotY: Math.PI, text: 'KITE', color: CORAL });
    props.add(this.group, 'lamp', { x: CX - 8.5, z: CZ + 1.2 });
    props.add(this.group, 'floodlight', { x: CX + 9, z: CZ + 1.2, rotY: -0.5, color: TURQ });
    props.add(this.group, 'stall', { x: CX - 8, z: CZ + 1.2, rotY: 0.2, text: 'KITE PARKS', color: TURQ });
  }

  start() {
    if (this.disposed || this.live) return;
    this.live = true; this.banked = false;
    this.elapsed = 0; this.rises = 0;
    this.duration = 60 + Math.floor(Math.random() * 31);
    this.altitude = 2.2;
    this.game.bus.emit('mission', { kind: 'start', id: 'palm-coral-kite-parade', text: 'Ride the payout - 6 clean rises' });
    this.game.hud.toast('KITE PARADE', 'Rise only while the line pays out');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/whoosh_001.ogg', { volume: 0.4, position: new THREE.Vector3(CX, 1, CZ) });
  }

  private end(ok: boolean) {
    if (!this.live) return;
    this.live = false; this.payingOut = false;
    if (ok) {
      this.banked = true;
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'kite parade' });
      this.game.hud.toast('PARADE BANKED', `+${PAY.job} dollars`);
      this.game.bus.emit('mission', { kind: 'pass', id: 'palm-coral-kite-parade' });
    } else {
      this.game.hud.toast('PARADE OVER', '6 clean rises needed');
      this.game.bus.emit('mission', { kind: 'fail', id: 'palm-coral-kite-parade' });
    }
    this.setHud('');
  }

  private rise() {
    if (!this.live) return;
    if (this.payingOut) {
      this.rises++;
      this.altitude = Math.min(14, this.altitude + 1.6);
      this.game.hud.toast('CLEAN RISE', `${this.rises}/6 on the payout`);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.4, position: new THREE.Vector3(CX, 2, CZ) });
      if (this.rises >= 6) this.end(true);
    } else {
      this.elapsed += 10;
      this.game.hud.toast('SLACK LINE', 'Lost 10 seconds - wait for payout');
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.4, position: new THREE.Vector3(CX, 2, CZ) });
    }
  }

  busy(): boolean { return this.live; }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) return;
    if (!this.live) {
      const h = this.game.gfx.timeOfDay;
      if (h >= 11 && h < 18 && this.game.time >= this.nextStart) {
        this.nextStart = this.game.time + 360;
        this.start();
      }
      if (this.lampMat.emissiveIntensity !== 0.6) this.lampMat.emissiveIntensity = 0.6;
      this.setHud('');
    } else {
      this.elapsed += dt;
      this.payoutAcc += dt;
      while (this.payoutAcc >= 0.1) {
        this.payoutAcc -= 0.1;
        this.payingOut = (this.elapsed % 4) < 2.2;
      }
      this.lampMat.emissiveIntensity = this.payingOut ? 2.2 : 0.35;
      if (this.elapsed >= this.duration) { this.end(false); return; }
      this.setHud(`KITE PARADE ${this.rises}/6 - ${Math.ceil(this.duration - this.elapsed)}s - ${this.payingOut ? 'PAYOUT: RISE NOW' : 'line slack'}`);
      this.game.frameBlips.push(this.blip);
      const p = this.game.player.position;
      if (!this.game.player.vehicle && !this.game.dead && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 64) {
        (this.game as any).interact?.offer({
          id: 'palm-coral-kite-rise', x: CX, y: 1, z: CZ, r: 8, priority: 3,
          label: this.payingOut ? 'Rise on the payout!' : 'Line slack - wait for payout',
          act: () => this.rise(),
        });
      }
    }
    if (this.live) {
      this.runnerX += this.runnerDir * dt * 1.6;
      if (this.runnerX > CX + 8) { this.runnerX = CX + 8; this.runnerDir = -1; }
      if (this.runnerX < CX - 8) { this.runnerX = CX - 8; this.runnerDir = 1; }
      this.runner.object.position.x = this.runnerX;
      this.runner.object.rotation.y = this.runnerDir > 0 ? Math.PI / 2 : -Math.PI / 2;
      this.runner.update(dt);
    } else {
      this.runner.object.position.x = this.runnerX;
      this.runner.update(dt);
    }
    if (this.live || this.lastAlt !== this.altitude || this.lastPay !== this.payingOut) {
      this.lastAlt = this.altitude; this.lastPay = this.payingOut;
      for (let i = 0; i < 3; i++) {
        const y = this.altitude + Math.sin(this.elapsed * 1.3 + i * 2.1) * 0.25 + (this.payingOut ? 0.35 : 0);
        this.kites[i].position.y = y;
        const kx = CX - 6 + i * 6, kz = CZ - 1 + i * 1.2;
        _dir.set(kx - CX, y - 3.2, kz - CZ);
        const len = _dir.length();
        _mid.set(CX, 3.2, CZ).addScaledVector(_dir, 0.5);
        this.lines[i].position.copy(_mid);
        this.lines[i].scale.set(1, len, 1);
        this.lines[i].quaternion.setFromUnitVectors(_up, _dir.normalize());
      }
    }
  }

  debug() {
    return { active: this.live, visible: this.group.visible, rises: this.rises, payingOut: this.payingOut, duration: this.duration, elapsed: Math.round(this.elapsed) };
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  dispose() {
    this.disposed = true;
    this.live = false;
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) {
      try { this.game.removeVehicle(this.car); } catch { /* already gone */ }
    }
    this.car = null;
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh) { m.geometry.dispose(); if (m.material && m.material !== this.lampMat) { /* shared mats stay */ } }
    });
    this.lampMat.dispose();
    this.ring.remove();
    this.hud?.remove();
    delete (this.game as any).palmCoralKiteParade;
  }
}

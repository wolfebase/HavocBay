// North forest clearing: a cop car only cuts back while the trees close behind it.
// The fun is: the trees are the brakes - the chase runs a straight forest track
// between two tree walls, and a cutback call only lands in the closing window,
// when the cop is in the last metres before the wall. A wide-open call costs 10 s.
// Cars stay on the track (x = CX + 3); all props sit off the track on the west shoulder.
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { mats } from '../render/Mats';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import type { Vehicle } from '../entities/Vehicle';

const CX = -684, CZ = -1498;
const GY = 76.7;
const TRACK_X = CX + 3;
const Z_LO = CZ - 32, Z_HI = CZ + 32;
const NEAR = 300;
const AUTO_EVERY = 360; // 6 real minutes
const GOAL = 6;
const CLOSE_M = 20; // closing window: cop within this many metres of the far tree wall

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count, c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  return g.setAttribute('color', new THREE.BufferAttribute(a, 3));
}
function part(g: THREE.BufferGeometry, x: number, y: number, z: number, hex: number, rx = 0, ry = 0, rz = 0): THREE.BufferGeometry {
  const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv');
  if (rx) n.rotateX(rx); if (ry) n.rotateY(ry); if (rz) n.rotateZ(rz);
  n.translate(x, y, z);
  return tint(n, hex);
}

export class NorthForestCopCutback implements System {
  static anchor = { x: CX, z: CZ, r: 40 };
  private group = new THREE.Group();
  private staticMeshes: THREE.Mesh[] = [];
  private ring: InstHandle;
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 10, job: true };
  private marshal: CharacterModel;
  private lampMat: THREE.MeshStandardMaterial;
  private lampGlow: THREE.Mesh;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private left = 0;
  private cutbacks = 0;
  private dir = 1; // sign of travel along z: 1 = +z, -1 = -z
  private closing = false;
  private copHold = 0; // seconds the cop brakes after a cutback
  private cool = 0;
  private tickAcc = 0;
  private tickN = 0;
  private nextAuto = 0;
  private chase: Vehicle | null = null;
  private cop: Vehicle | null = null;

  constructor(private game: Game) {
    (game as any).northForestCopCutback = this;
    this.group.name = 'north-forest-cop-cutback';
    this.game.gfx.scene.add(this.group);
    this.buildStatic();
    props.add(this.group, 'sign', { x: CX - 5, y: GY, z: CZ - 8, rotY: Math.PI / 2, text: 'CUTBACK', color: 0xd4a017 });
    props.add(this.group, 'lamp', { x: CX - 6, y: GY, z: CZ + 10, color: 0xffd27a });
    props.add(this.group, 'floodlight', { x: CX - 7, y: GY, z: CZ - 14, rotY: Math.PI / 2, color: 0xffd23f });
    props.add(this.group, 'cones', { x: CX - 4.5, y: GY, z: CZ + 6, rotY: Math.PI / 2, color: 0xd8322a });
    this.ring = inst.add('ring', { x: CX, y: GY + 0.05, z: CZ, scale: 3, color: 0xffd23f, owner: this.group });
    // Cutback lamp: one unique emissive material, gold when the trees close.
    this.lampMat = mats.unique({ color: 0x332211, emissive: 0xffaa22, emissiveIntensity: 0.4, roughness: 0.4 });
    this.lampGlow = new THREE.Mesh(new THREE.SphereGeometry(0.32, 10, 8), this.lampMat);
    this.lampGlow.position.set(CX - 3, GY + 3.1, CZ);
    this.group.add(this.lampGlow);
    this.marshal = new CharacterModel(MODELS.man);
    this.marshal.applyLook(randomLook('worker', false));
    this.marshal.object.position.set(CX - 6, GY, CZ + 4);
    this.marshal.object.rotation.y = Math.PI / 2;
    this.marshal.whenReady.then(() => this.marshal.play('idle', 0)).catch(() => {});
    this.group.add(this.marshal.object);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.nextAuto = this.game.time + 5;
  }

  private buildStatic() {
    let seed = 4314;
    const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
    const greens = [0x1e4d26, 0x2a5f31, 0x356b38, 0x1c4522, 0x3f7a3c];
    const parts: THREE.BufferGeometry[] = [];
    const glow: THREE.BufferGeometry[] = [];
    parts.push(part(new THREE.BoxGeometry(8, 0.16, 72), TRACK_X, GY - 0.06, CZ, 0x6b543a)); // dirt track
    for (let i = 0; i < 12; i++) parts.push(part(new THREE.BoxGeometry(0.3, 0.05, 2), TRACK_X, GY + 0.03, Z_LO + 3 + i * 6, 0xd8d2c0));
    parts.push(part(new THREE.BoxGeometry(30, 0.12, 80), CX - 10, GY - 0.09, CZ, 0x2c4a24)); // west shoulder moss
    parts.push(part(new THREE.BoxGeometry(22, 0.12, 80), CX + 16, GY - 0.09, CZ, 0x2c4a24));
    const tree = (x: number, z: number, s: number) => {
      parts.push(part(new THREE.CylinderGeometry(0.16 * s, 0.28 * s, 2.4 * s, 6), x, GY + 1.2 * s, z, 0x5a4632));
      const h = (4.2 + rnd() * 1.8) * s;
      parts.push(part(new THREE.ConeGeometry((1.7 + rnd() * 0.6) * s, h, 7), x, GY + 2.2 * s + h / 2, z, greens[Math.floor(rnd() * greens.length)]));
      parts.push(part(new THREE.ConeGeometry(1.1 * s, h * 0.6, 7), x, GY + 2.2 * s + h * 0.85, z, greens[Math.floor(rnd() * greens.length)]));
    };
    // Tree walls at both ends of the track: these are what close in.
    for (let x = TRACK_X - 20; x <= TRACK_X + 20; x += 5) {
      tree(x + (rnd() - 0.5) * 2, Z_LO - 3 - rnd() * 2, 1 + rnd() * 0.4);
      tree(x + (rnd() - 0.5) * 2, Z_HI + 3 + rnd() * 2, 1 + rnd() * 0.4);
    }
    for (let z = Z_LO; z <= Z_HI; z += 7) {
      if (Math.abs(z - CZ) < 6) continue; // marshal clearing
      tree(CX - 12 - rnd() * 4, z + (rnd() - 0.5) * 3, 0.9 + rnd() * 0.4);
      tree(CX + 13 + rnd() * 4, z + (rnd() - 0.5) * 3, 0.9 + rnd() * 0.4);
      if (rnd() < 0.5) parts.push(part(new THREE.DodecahedronGeometry(0.5 + rnd() * 0.5, 0), CX - 9 + rnd() * 2, GY + 0.35, z + 2, 0x8a8578)); // stone
      if (rnd() < 0.4) parts.push(part(new THREE.SphereGeometry(0.5 + rnd() * 0.3, 7, 5), CX + 10 + rnd() * 2, GY + 0.4, z - 2, 0x2f6b33));
    }
    for (let i = 0; i < 8; i++) glow.push(part(new THREE.SphereGeometry(0.14, 6, 5), CX - 12, GY + 1.4, Z_LO + 4 + i * 9, 0xffd23f));
    const addMesh = (list: THREE.BufferGeometry[], mat: THREE.Material) => {
      const geo = mergeGeometries(list, false);
      list.forEach((g) => g.dispose());
      if (!geo) return;
      const mesh = new THREE.Mesh(geo, mat);
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.staticMeshes.push(mesh); this.group.add(mesh);
    };
    addMesh(parts, mats.std({ vertexColors: true, roughness: 0.95 }));
    addMesh(glow, mats.basic({ vertexColors: true }));
  }

  busy(): boolean { return this.active; }

  debug() {
    return { active: this.active, visible: this.group.visible, left: Math.max(0, Math.round(this.left)), cutbacks: this.cutbacks, closing: this.closing, dir: this.dir, chase: !!this.chase && !this.chase.destroyed, cop: !!this.cop && !this.cop.destroyed };
  }

  start() {
    if (this.active || this.disposed) return;
    this.chase = this.spawn('sports', TRACK_X, Z_LO + 16, 0, 0xd8121f);
    this.cop = this.spawn('police', TRACK_X, Z_LO + 6, 0, 0xffffff);
    if (!this.chase || !this.cop) { this.clearCars(); return; }
    this.active = true;
    this.dir = 1;
    this.left = 60 + Math.random() * 30;
    this.cutbacks = 0;
    this.closing = false;
    this.copHold = 0;
    this.cool = 0;
    this.tickAcc = 0; this.tickN = 0;
    this.nextAuto = this.game.time + AUTO_EVERY;
    this.game.hud.toast('COP CUTBACK', 'Call only while the trees close');
    this.game.bus.emit('mission', { kind: 'start', id: 'north-forest-cop-cutback', text: 'Call cutbacks in the closing window' });
  }

  stop() {
    if (!this.active && !this.chase && !this.cop) return;
    this.active = false;
    this.clearCars();
    this.lampMat.emissiveIntensity = 0.4;
    this.setHud('');
    if (!this.disposed) this.nextAuto = this.game.time + AUTO_EVERY;
  }

  private groundAt(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* fallback */ }
    return GY;
  }

  private spawn(kind: string, x: number, z: number, yaw: number, color: number): Vehicle | null {
    try {
      const v = this.game.spawnVehicle(kind, new THREE.Vector3(x, this.groundAt(x, z) + 0.9, z), yaw, color);
      v.driver = 'ai';
      v.input.handbrake = true; v.input.throttle = 0; v.input.steer = 0;
      return v;
    } catch { return null; }
  }

  private clearCars() {
    for (const v of [this.chase, this.cop]) {
      if (v && !v.destroyed && this.game.player.vehicle !== v) {
        try { v.input.throttle = 0; v.input.steer = 0; v.input.handbrake = true; this.game.removeVehicle(v); } catch { /* gone */ }
      }
    }
    this.chase = null; this.cop = null;
  }

  private steerTo(v: Vehicle, tx: number, tz: number, target: number) {
    const off = Math.atan2(tx - v.position.x, tz - v.position.z) - v.yaw;
    v.input.steer = Math.max(-1, Math.min(1, -Math.atan2(Math.sin(off), Math.cos(off)) * 1.6));
    v.input.handbrake = false;
    v.input.throttle = Math.abs(off) > 1.9 ? -0.4 : v.speed < target ? 0.85 : v.speed > target + 2 ? -0.35 : 0.25;
  }

  private callCutback() {
    if (!this.active || this.cool > 0 || !this.cop || this.cop.destroyed || !this.chase || this.chase.destroyed) return;
    this.cool = 2.5;
    if (!this.closing) {
      this.left -= 10;
      this.game.hud.toast('WIDE OPEN', 'Trees not closing - 10 seconds gone');
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.4, position: new THREE.Vector3(CX, GY + 1, CZ) });
      return;
    }
    this.cutbacks++;
    this.dir = -this.dir; // the cop cuts back; the chase pulls away
    this.copHold = 1.2;
    this.game.wanted.addHeat(12);
    this.game.bus.emit('cash', { amount: PAY.petty, reason: 'cutback called' });
    this.game.hud.toast('CUTBACK!', `${this.cutbacks}/${GOAL} - trees are the brakes`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, GY + 1, CZ) });
    if (this.cutbacks >= GOAL) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'six cutbacks banked' });
      this.game.hud.toast('CHASE BANKED', `+${PAY.job} dollars`);
      this.game.bus.emit('mission', { kind: 'pass', id: 'north-forest-cop-cutback' });
      this.stop();
    }
  }

  private endRun() {
    const ok = this.cutbacks >= 2;
    this.game.bus.emit('mission', { kind: ok ? 'pass' : 'fail', id: 'north-forest-cop-cutback' });
    this.game.hud.toast('CHASE OVER', `${this.cutbacks} cutback${this.cutbacks === 1 ? '' : 's'} called`);
    this.stop();
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const camD2 = (cam.x - CX) * (cam.x - CX) + (cam.z - CZ) * (cam.z - CZ);
    if (camD2 >= NEAR * NEAR) { this.group.visible = false; return; }
    this.group.visible = true;
    if (this.disposed) return;
    const d = Math.min(dt, 0.05);
    if (camD2 < 120 * 120) this.marshal.update(d);
    if (!this.active) {
      this.setHud('');
      if (this.game.time >= this.nextAuto && camD2 < 250 * 250) {
        const h = this.game.gfx.timeOfDay;
        if (h >= 15 && h < 21) this.start();
        else this.nextAuto = this.game.time + 60;
      }
      return;
    }
    this.left -= d;
    this.cool = Math.max(0, this.cool - d);
    this.copHold = Math.max(0, this.copHold - d);
    if (this.left <= 0 || (this.chase && this.chase.destroyed) || (this.cop && this.cop.destroyed)) { this.endRun(); return; }
    this.game.frameBlips.push(this.blip);
    // 10 Hz checks only while live.
    this.tickAcc += d;
    if (this.tickAcc >= 0.1) {
      this.tickAcc = 0; this.tickN++;
      if (this.chase && !this.chase.destroyed) {
        if (this.chase.position.z >= Z_HI - 2 && this.dir > 0) this.dir = -1;
        else if (this.chase.position.z <= Z_LO + 2 && this.dir < 0) this.dir = 1;
      }
      if (this.cop && !this.cop.destroyed) {
        const wall = this.dir > 0 ? Z_HI : Z_LO;
        const distToWall = this.dir > 0 ? wall - this.cop.position.z : this.cop.position.z - wall;
        this.closing = distToWall > 0 && distToWall <= CLOSE_M;
        this.lampMat.emissiveIntensity = this.closing ? 2.2 : 0.4;
      }
      if (this.tickN % 10 === 0) { try { this.game.wanted.addHeat(2); } catch { /* heat optional */ } }
    }
    if (this.closing) this.setHud(`TREES CLOSING - CUTBACK ${this.cutbacks}/${GOAL} - ${Math.ceil(this.left)}s`);
    else this.setHud(`WAIT FOR THE TREES - CUTBACKS ${this.cutbacks}/${GOAL} - ${Math.ceil(this.left)}s`);
    // Chase leads along the track; cop follows a few metres behind.
    if (this.chase && !this.chase.destroyed) {
      const ahead = this.dir > 0 ? this.chase.position.z + 45 : this.chase.position.z - 45;
      this.steerTo(this.chase, TRACK_X, ahead, this.closing ? 16 : 13);
    }
    if (this.cop && this.chase && !this.cop.destroyed && !this.chase.destroyed) {
      if (this.copHold > 0) { this.cop.input.throttle = -0.3; this.cop.input.steer = 0; this.cop.input.handbrake = false; }
      else this.steerTo(this.cop, TRACK_X, this.chase.position.z - this.dir * 9, 15);
    }
    const p = this.game.player.position;
    if (!this.game.player.vehicle && !this.game.dead && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 49) {
      (this.game as any).interact?.offer({
        id: 'north-forest-cutback', x: CX, y: GY + 1, z: CZ, r: 5, priority: 4,
        label: this.closing ? `CALL CUTBACK (${this.cutbacks}/${GOAL})` : `Call cutback (${this.cutbacks}/${GOAL}) - trees open`,
        act: () => this.callCutback(),
      });
    }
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
    for (const m of this.staticMeshes) m.geometry.dispose();
    this.staticMeshes.length = 0;
    this.lampGlow.geometry.dispose();
    this.lampMat.dispose();
    this.game.gfx.scene.remove(this.group);
    this.ring.remove();
    this.hud?.remove();
    delete (this.game as any).northForestCopCutback;
  }
}

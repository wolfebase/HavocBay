import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { mats } from '../render/Mats';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = -94, CZ = 235;
const VAN_X = -94, VAN_Z = 228.6;
const KERB_Z = 237.2;
const NEAR = 300;
const N = 8;
const STEP = 1 / 30;
const DURATION = 120;

interface Crate { x: number; z: number; vx: number; vz: number; yaw: number; state: 0 | 1 | 2 | 3; moved: boolean; delay: number; launchV: number }
const _m = new THREE.Matrix4();
const _v = new THREE.Vector3();
const _s = new THREE.Vector3(1, 1, 1);
const _q = new THREE.Quaternion();
const _e = new THREE.Euler();
const _c = new THREE.Color();

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.attributes.position.count;
  const arr = new Float32Array(n * 3);
  _c.setHex(hex);
  for (let i = 0; i < n; i++) { arr[i * 3] = _c.r; arr[i * 3 + 1] = _c.g; arr[i * 3 + 2] = _c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return g;
}

function part(w: number, h: number, d: number, x: number, y: number, z: number, rx: number, ry: number, rz: number, hex: number): THREE.BufferGeometry {
  const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
  if (rx) g.rotateX(rx);
  if (ry) g.rotateY(ry);
  if (rz) g.rotateZ(rz);
  g.translate(x, y, z);
  return tint(g, hex);
}

export class DowntownMilkVanSpill implements System {
  static anchor = { x: CX, z: CZ, r: 40 };
  private group = new THREE.Group();
  private runGroup = new THREE.Group();
  private crates: InstBatch | null = null;
  private van: import('../entities/Vehicle').Vehicle | null = null;
  private ped: CharacterModel | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 9 };
  private disposed = false;
  private live = false;
  private timeLeft = 0;
  private simAcc = 0;
  private elapsed = 0;
  private jackT = 0;
  private jackFrom = { x: 0, y: 0, z: 0, w: 1 };
  private jackTo = { x: 0, y: 0, z: 0, w: 1 };
  private paid = false;
  private list: Crate[] = [];
  private stopped = 0;
  private lost = 0;
  private tipAt = 0;
  private shownKey = '';
  private ring: InstHandle;
  private frontGeo: THREE.BufferGeometry | null = null;
  private lampMat: THREE.MeshStandardMaterial;
  private lampMesh: THREE.Mesh;

  constructor(private game: Game) {
    (game as any).downtownMilkVanSpill = this;
    this.group.name = 'downtown-milk-van-spill';
    this.runGroup.name = 'downtown-milk-van-run';
    this.runGroup.visible = false;
    this.group.add(this.runGroup);
    game.gfx.scene.add(this.group);
    // At rest: only the SPILL sign on its pavement. Van, spill front, props and ped live in runGroup.
    props.add(this.group, 'neon', { x: CX, y: 3.0, z: CZ, text: 'SPILL', color: 0xffd23f });
    props.add(this.runGroup, 'lamp', { x: CX - 6.5, z: CZ - 1, color: 0xffd27a });
    props.add(this.runGroup, 'floodlight', { x: CX - 7.5, z: CZ - 2.5, rotY: 0.5, color: 0xffe6a0 });
    props.add(this.runGroup, 'cones', { x: CX - 6.5, z: CZ + 1.5, rotY: 0.3, color: 0xff7722 });
    props.add(this.runGroup, 'crates', { x: CX - 6.2, z: CZ - 5.5, rotY: 0.4, color: 0xf5f2e6 });
    props.add(this.runGroup, 'barrier', { x: CX + 1.0, z: CZ + 1.5, rotY: -0.15, color: 0xff7722 });
    this.ring = inst.add('ring', { x: CX, y: 0.05, z: CZ, scale: 1.5, color: 0xffd23f, owner: this.group });
    this.buildFront();
    this.lampMat = mats.unique({ color: 0x332200, emissive: 0xffcc33, emissiveIntensity: 1.4 });
    this.lampMesh = new THREE.Mesh(new THREE.BoxGeometry(0.55, 0.32, 0.18), this.lampMat);
    this.lampMesh.position.set(CX, 1.55, VAN_Z + 2.45);
    this.lampMesh.castShadow = false;
    this.runGroup.add(this.lampMesh);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#fff3b0;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    this.buildPed();
  }

  private buildFront() {
    const parts: THREE.BufferGeometry[] = [
      part(4.2, 0.04, 5.4, CX, 0.03, 232.6, 0, 0, 0, 0xd99a1e),
      part(3.4, 0.5, 1.3, CX, 0.28, 235.6, 0, 0, 0, 0xffb82e),
      part(3.4, 0.18, 1.5, CX, 0.62, 235.6, 0, 0, 0, 0xffd23f),
      part(2.2, 0.55, 4.8, VAN_X, 0.55, VAN_Z, -0.28, 0, 0, 0x9aa2ad),
      part(2.2, 0.3, 1.5, VAN_X, 1.25, VAN_Z - 1.9, -0.55, 0, 0, 0xb8c0ca),
      part(2.0, 0.12, 4.4, VAN_X, 1.55, VAN_Z - 0.3, -0.28, 0, 0, 0x6b7280),
      part(0.14, 0.3, 7.2, CX - 0.75, 0.18, 233.2, 0, 0, 0, 0x8a939e),
      part(0.14, 0.3, 7.2, CX + 0.75, 0.18, 233.2, 0, 0, 0, 0x8a939e),
      part(0.14, 1.15, 0.14, CX - 0.75, 0.6, 229.8, 0, 0, 0, 0x8a939e),
      part(0.14, 1.15, 0.14, CX + 0.75, 0.6, 229.8, 0, 0, 0, 0x8a939e),
      part(1.65, 0.12, 0.14, CX, 1.15, 229.8, 0, 0, 0, 0xffb82e),
      part(0.9, 0.45, 0.9, CX - 1.6, 0.35, 231.2, 0, 0.3, 0, 0xf5f2e6),
      part(0.9, 0.45, 0.9, CX + 1.7, 0.35, 232.4, 0, -0.25, 0, 0x2a6fd8),
      part(1.2, 0.35, 0.9, CX - 1.5, 0.2, 235.9, 0, 0.15, 0, 0x6b7280),
    ];
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.frontGeo = geo;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.65, metalness: 0.35 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.runGroup.add(mesh);
  }

  private buildPed() {
    if (this.ped) return;
    const m = new CharacterModel(MODELS.man);
    m.applyLook(randomLook('worker', true, () => 0.31));
    m.object.position.set(VAN_X - 2.4, 0, VAN_Z + 1.2);
    m.object.rotation.y = Math.PI / 2;
    m.whenReady.then(() => { if (!this.disposed) m.play('idle', 0); }).catch(() => {});
    this.ped = m;
    this.runGroup.add(m.object);
  }

  busy(): boolean { return this.live; }

  start() {
    if (this.live || this.disposed) return;
    this.clearRun();
    this.live = true;
    this.paid = false;
    this.stopped = 0;
    this.lost = 0;
    this.timeLeft = DURATION;
    this.elapsed = 0;
    this.jackT = 0;
    this.tipAt = 1.2;
    this.simAcc = 0;
    this.list.length = 0;
    for (let i = 0; i < N; i++) {
      this.list.push({ x: CX + (i % 2 ? 0.55 : -0.55), z: 229.8 + i * 1.15, vx: 0, vz: 0, yaw: (i % 2 ? -1 : 1) * 0.12, state: 0, moved: true, delay: 0, launchV: 0 });
    }
    const van = this.game.spawnVehicle('van', new THREE.Vector3(VAN_X, 0.9, VAN_Z), Math.PI / 2, 0xf2f2e8);
    van.input.handbrake = true;
    this.van = van;
    const r = van.body.rotation();
    this.jackFrom = { x: r.x, y: r.y, z: r.z, w: r.w };
    _q.setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI / 2 + 0.38);
    this.jackTo = { x: _q.x, y: _q.y, z: _q.z, w: _q.w };
    this.crates = inst.batch('box', N, { owner: this.runGroup, base: new THREE.Matrix4().makeScale(0.92, 0.58, 0.72) });
    for (let i = 0; i < N; i++) { _c.setHex(i % 3 === 0 ? 0x2a6fd8 : 0xf5f2e6); this.crates.setColorAt(i, _c); }
    this.runGroup.visible = true;
    if (this.ped) { this.ped.object.position.set(VAN_X - 2.4, 0, VAN_Z + 1.2); this.ped.object.rotation.y = Math.PI / 2; }
    this.game.bus.emit('mission', { kind: 'start', id: 'milk-van-spill', text: 'Stop the milk crates at the kerb' });
    this.game.hud.toast('MILK VAN SPILL', 'Crates chain to the kerb - tap a rolling crate!');
    (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/impactSoft_heavy_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
  }

  stop() { this.end(false); }

  private end(_ok: boolean) {
    if (!this.live) return;
    this.live = false;
    this.setHud('');
    this.clearRun();
    this.game.bus.emit('mission', { kind: 'abandon', id: 'milk-van-spill' });
  }

  private clearRun() {
    if (this.crates) { this.crates.dispose(); this.crates = null; }
    if (this.van && !this.van.destroyed && this.game.player.vehicle !== this.van) this.game.removeVehicle(this.van);
    this.van = null;
    this.list.length = 0;
    this.runGroup.visible = false;
  }

  private finish() {
    const ok = this.stopped >= 6;
    if (!this.paid) {
      this.paid = true;
      if (ok) { this.game.bus.emit('cash', { amount: PAY.job, reason: 'milk spill cleared' }); this.game.hud.toast('SPILL CLEARED', `6 clean stops - ${PAY.job} dollars`); }
      else if (this.stopped > 0) this.game.hud.toast('SPILL OVER', `${this.stopped} of 6 crates stopped`);
      else this.game.hud.toast('SPILL OVER', 'The bottles reached the street');
    }
    this.game.bus.emit('mission', { kind: ok ? 'pass' : 'fail', id: 'milk-van-spill' });
    this.end(ok);
  }

  private stepSim(d: number) {
    this.elapsed += d;
    if (this.tipAt > 0) {
      this.tipAt -= d;
      if (this.tipAt <= 0 && this.list[0] && this.list[0].state === 0) { this.list[0].state = 1; this.list[0].vz = 2.7; this.list[0].vx = 0.15; this.list[0].moved = true; }
    }
    if (this.jackT < 2.5 && this.van && !this.van.destroyed) {
      this.jackT += d;
      const t = Math.min(1, this.jackT / 2.5);
      const s = t * t * (3 - 2 * t);
      _q.set(this.jackFrom.x + (this.jackTo.x - this.jackFrom.x) * s, this.jackFrom.y + (this.jackTo.y - this.jackFrom.y) * s, this.jackFrom.z + (this.jackTo.z - this.jackFrom.z) * s, this.jackFrom.w + (this.jackTo.w - this.jackFrom.w) * s).normalize();
      this.van.body.setRotation({ x: _q.x, y: _q.y, z: _q.z, w: _q.w }, true);
      this.van.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
      this.van.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
    }
    for (const c of this.list) {
      if (c.state === 0 && c.delay > 0) {
        c.delay -= d;
        if (c.delay <= 0) { c.state = 1; c.vz = c.launchV; c.vx = Math.max(-0.3, Math.min(0.3, c.x < CX ? -0.12 : 0.12)); c.moved = true; }
      }
    }
    for (const c of this.list) {
      if (c.state !== 1) continue;
      const sp = Math.hypot(c.vx, c.vz);
      if (sp > 0) { const ns = sp - 0.35 * d; if (ns <= 0.3) { c.state = 3; c.vx = 0; c.vz = 0; } else { c.vx *= ns / sp; c.vz *= ns / sp; } }
      c.x += c.vx * d; c.z += c.vz * d; c.yaw += d * 0.7; c.moved = true;
      if (c.z > KERB_Z) { c.state = 2; this.lost++; this.timeLeft = Math.max(1, this.timeLeft - 10); this.game.hud.toast('CRATE LOST', 'Past the kerb - 10 seconds off'); }
    }
    for (const c of this.list) {
      if (c.state !== 1) continue;
      for (const o of this.list) {
        if (o.state !== 0 || o.delay > 0) continue;
        const dx = o.x - c.x, dz = o.z - c.z;
        if (dx * dx + dz * dz < 1.44) { o.delay = 0.4; o.launchV = Math.min(4.2, Math.max(2.8, c.vz + 0.5)); o.moved = true; }
      }
    }
    if (!this.crates) return;
    for (let i = 0; i < this.list.length; i++) {
      const c = this.list[i];
      if (!c.moved) continue;
      c.moved = false;
      _e.set(c.state === 1 ? 0.35 : 0, c.yaw, 0);
      _q.setFromEuler(_e);
      _m.compose(_v.set(c.x, 0.32, c.z), _q, _s);
      this.crates.setMatrixAt(i, _m);
    }
  }

  private stopCrate(c: Crate) {
    if (c.state !== 1 || c.vz <= 0.5 || c.z >= KERB_Z) return;
    c.state = 2; c.vx = 0; c.vz = 0; c.moved = true;
    this.stopped++;
    this.game.bus.emit('cash', { amount: PAY.petty, reason: 'milk crate stopped' });
    this.game.hud.toast('CRATE STOPPED', `${this.stopped}/6 stopped - ${PAY.petty} dollars`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5, position: new THREE.Vector3(c.x, 1, c.z) });
    if (this.stopped >= 6) this.finish();
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    if (dx * dx + dz * dz > NEAR * NEAR) { this.group.visible = false; return; }
    this.group.visible = true;
    if (!this.live) {
      this.setHud('');
      const p = this.game.player.position;
      if (!this.game.player.vehicle && !this.game.dead && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 100) {
        (this.game as any).interact?.offer({ id: 'milk-van-call', x: CX, y: 1, z: CZ, r: 6, priority: 3, label: `Start the milk spill - 6 stops pay ${PAY.job} dollars`, act: () => this.start() });
      }
      return;
    }
    this.frameBlips();
    this.lampMat.emissiveIntensity = 1.4 + Math.sin(this.elapsed * 8) * 1.1;
    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.finish(); return; }
    this.simAcc += dt;
    while (this.simAcc >= STEP) { this.simAcc -= STEP; this.stepSim(STEP); }
    if (!this.live) return;
    if (this.ped && dx * dx + dz * dz < 14400) this.ped.update(Math.min(dt, 0.05));
    const resolved = this.list.reduce((n, c) => n + (c.state === 2 || c.state === 3 ? 1 : 0), 0);
    if (resolved >= N) { this.finish(); return; }
    const p = this.game.player.position;
    let target: Crate | null = null, best = 1e9;
    for (const c of this.list) if (c.state === 1 && c.vz > 0.5 && c.z < KERB_Z) { const d = (c.x - p.x) ** 2 + (c.z - p.z) ** 2; if (d < best) { best = d; target = c; } }
    if (target && best < 20.25 && !this.game.player.vehicle && !this.game.dead) {
      (this.game as any).interact?.offer({ id: 'milk-van-crate', x: target.x, y: 1, z: target.z, r: 4.5, priority: 6, label: `Stop the rolling crate - ${this.stopped}/6, +${PAY.petty} dollars`, act: () => this.stopCrate(target!) });
    }
    const key = `${this.stopped}|${this.lost}|${Math.ceil(this.timeLeft)}`;
    if (key !== this.shownKey) { this.shownKey = key; this.setHud(`MILK SPILL - tap a crate on the roll: ${this.stopped}/6 - ${Math.ceil(this.timeLeft)}s left`); }
  }

  private frameBlips() { this.blip.x = CX; this.blip.z = CZ; this.game.frameBlips.push(this.blip); }

  debug() {
    return { active: this.live, visible: this.group.visible, stopped: this.stopped, lost: this.lost, crates: this.list.filter((c) => c.state === 1).length, timeLeft: Math.round(this.timeLeft) };
  }

  dispose() {
    this.disposed = true;
    this.live = false;
    this.clearRun();
    this.hud?.remove();
    this.ring.remove();
    this.frontGeo?.dispose();
    this.lampMesh.geometry.dispose();
    this.lampMat.dispose();
    this.game.gfx.scene.remove(this.group);
    delete (this.game as any).downtownMilkVanSpill;
  }
}

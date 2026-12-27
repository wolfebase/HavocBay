import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = 70, CZ = -48;
const CART_X = 65.2, CART_Z = CZ;
const KERB_X = 73.2;
const NEAR = 300;
const AUTO_EVERY = 300;

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count, c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  return g.setAttribute('color', new THREE.BufferAttribute(a, 3));
}
const flat = (g: THREE.BufferGeometry) => { const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n; };
function part(g: THREE.BufferGeometry, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0, hex = 0xffffff) {
  g.rotateX(rx); g.rotateY(ry); g.rotateZ(rz); g.translate(x, y, z); return tint(flat(g), hex);
}
const box = (w: number, h: number, d: number, x: number, y: number, z: number, hex: number, ry = 0) => part(new THREE.BoxGeometry(w, h, d), x, y, z, 0, ry, 0, hex);
const cyl = (rt: number, rb: number, h: number, x: number, y: number, z: number, hex: number, seg = 10, rx = 0, ry = 0) => part(new THREE.CylinderGeometry(rt, rb, h, seg), x, y, z, rx, ry, 0, hex);

interface Stack { hx: number; hz: number; x: number; z: number; vx: number; tilt: number; state: number; dirty: boolean }

const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _e = new THREE.Euler();
const _p = new THREE.Vector3();
const _s = new THREE.Vector3(1, 1, 1);
const _c = new THREE.Color();

export class NeonNewsstandChain implements System {
  static anchor = { x: CX, z: CZ, r: 40 };
  private group = new THREE.Group();
  private runGroup = new THREE.Group(); // cart, vendor, stacks, dressing: run only, hidden at rest
  private cart!: THREE.Mesh;
  private stacks: Stack[] = [];
  private batch!: InstBatch;
  private ring: ReturnType<typeof inst.add> | null = null;
  private vendor: CharacterModel | null = null;
  private vendorObj: THREE.Object3D | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private active = false;
  private disposed = false;
  private duration = 0;
  private simAcc = 0;
  private nextAuto = 0;
  private stopped = 0;
  private lost = 0;
  private tipT = 0;
  private blip = { x: CX, z: CZ, color: '#ff3b8d', size: 8 };

  constructor(private game: Game) {
    (game as any).neonNewsstandChain = this;
    this.group.name = 'neon-newsstand-chain';
    this.runGroup.name = 'neon-newsstand-chain-run';
    this.runGroup.visible = false;
    this.group.add(this.runGroup);
    this.game.gfx.scene.add(this.group);
    this.nextAuto = this.game.time + AUTO_EVERY;
    this.buildCart();
    this.buildStacks();
    this.buildVendor();
    props.add(this.runGroup, 'lamp', { x: 63.8, z: CZ + 3.2, color: 0xffd27a });
    props.add(this.runGroup, 'cones', { x: 72.6, z: CZ + 3.6, rotY: Math.PI / 2, color: 0xf0621c });
    // At rest a visitor sees only this: one PRESS sign and one 2.5 m ring.
    props.add(this.group, 'neon', { x: CX, y: 3.4, z: CZ, rotY: Math.PI / 2, text: 'PRESS', color: 0xff3b8d });
    this.ring = inst.add('ring', { x: CX, y: 0.05, z: CZ, scale: 2.5, color: 0xff3b8d, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
  }

  private buildCart() {
    const parts: THREE.BufferGeometry[] = [
      box(2.2, 0.12, 1.3, 0, 0.85, 0, 0x6b4a2a), // bed
      box(0.12, 0.8, 1.3, -1.05, 1.3, 0, 0x8a5a3a), // west wall
      box(0.12, 0.8, 1.3, 1.05, 1.3, 0, 0x8a5a3a), // east wall
      box(2.2, 0.1, 0.1, 0, 1.65, 0.6, 0x2f6f5e), // top rails
      box(2.2, 0.1, 0.1, 0, 1.65, -0.6, 0x2f6f5e),
      box(1.8, 0.35, 1.0, -0.2, 1.05, 0, 0xf4efe0), // paper pile
      box(1.2, 0.22, 0.9, 0.5, 1.3, 0.1, 0xffffff),
      box(0.9, 0.18, 0.8, -0.6, 1.35, -0.1, 0xd8d2c0),
      box(0.7, 0.5, 0.08, 0, 1.15, 0.66, 0xff3b8d), // NEWS panel
      box(0.7, 0.5, 0.08, 0, 1.15, -0.66, 0x2fd8ff),
      cyl(0.32, 0.32, 0.12, -0.7, 0.32, 0.62, 0x22242a, 12, Math.PI / 2),
      cyl(0.32, 0.32, 0.12, 0.7, 0.32, 0.62, 0x22242a, 12, Math.PI / 2),
      cyl(0.32, 0.32, 0.12, -0.7, 0.32, -0.62, 0x22242a, 12, Math.PI / 2),
      cyl(0.32, 0.32, 0.12, 0.7, 0.32, -0.62, 0x22242a, 12, Math.PI / 2),
      box(0.08, 0.9, 0.08, -0.9, 0.45, 0.6, 0x44484f),
      box(0.08, 0.9, 0.08, 0.9, 0.45, 0.6, 0x44484f),
      box(0.08, 0.9, 0.08, -0.9, 0.45, -0.6, 0x44484f),
      box(0.08, 0.9, 0.08, 0.9, 0.45, -0.6, 0x44484f),
    ];
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.cart = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.8 }));
    this.cart.position.set(CART_X, 0, CART_Z);
    this.cart.castShadow = false; this.cart.receiveShadow = true;
    this.runGroup.add(this.cart);
  }

  private buildStacks() {
    this.batch = inst.batch('box', 8, { owner: this.runGroup, base: new THREE.Matrix4().makeScale(0.55, 0.32, 0.42), color: 0xf4efe0 });
    for (let i = 0; i < 8; i++) {
      const hx = 66.4 + i * 0.85, hz = CZ + (i % 2 === 0 ? -0.35 : 0.35) + Math.sin(i * 2.3) * 0.12;
      this.stacks.push({ hx, hz, x: hx, z: hz, vx: 0, tilt: 0, state: 0, dirty: true });
      this.placeStack(i);
    }
  }

  private placeStack(i: number) {
    const s = this.stacks[i];
    _e.set(0, s.tilt * 0.3, -s.tilt);
    _q.setFromEuler(_e);
    _p.set(s.x, s.state === 0 ? 0.16 : 0.14, s.z);
    _m.compose(_p, _q, _s);
    this.batch.setMatrixAt(i, _m);
    this.batch.setColorAt(i, _c.setHex(s.state === 2 ? 0x9be08a : s.state === 3 ? 0x777777 : 0xf4efe0));
    s.dirty = false;
  }

  private buildVendor() {
    const m = new CharacterModel(MODELS.man);
    m.applyLook(randomLook('worker', false, () => 0.37));
    m.object.position.set(CART_X - 1.6, 0, CZ - 2.1);
    m.object.rotation.y = Math.PI / 2;
    m.whenReady.then(() => { if (!this.disposed) m.play('idle', 0); }).catch(() => {});
    this.runGroup.add(m.object);
    this.vendor = m;
    this.vendorObj = m.object;
  }

  busy(): boolean { return this.active; }

  start() {
    if (this.active || this.disposed) return;
    this.active = true;
    this.runGroup.visible = true;
    this.stopped = 0; this.lost = 0; this.simAcc = 0;
    this.duration = 60 + Math.random() * 30;
    this.tipT = 0;
    for (const s of this.stacks) { s.x = s.hx; s.z = s.hz; s.vx = 0; s.tilt = 0; s.state = 0; s.dirty = true; }
    this.stacks[0].state = 1; this.stacks[0].vx = 3.4;
    for (let i = 0; i < 8; i++) this.placeStack(i);
    this.game.hud.toast('NEWSSTAND SPILL', 'Stop the papers before they reach the kerb');
    (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/impactSoft_heavy_001.ogg', { volume: 0.5, position: new THREE.Vector3(CART_X, 1, CART_Z) });
    this.game.bus.emit('mission', { kind: 'start', id: 'neon-newsstand-chain', text: 'Stop the paper chain' });
  }

  stop() { if (this.active) this.end(false); }

  private end(won: boolean) {
    this.active = false;
    this.runGroup.visible = false;
    if (won) this.game.bus.emit('mission', { kind: 'pass', id: 'neon-newsstand-chain' });
    else this.game.bus.emit('mission', { kind: 'fail', id: 'neon-newsstand-chain' });
    for (const s of this.stacks) { s.state = 0; s.vx = 0; s.tilt = 0; s.x = s.hx; s.z = s.hz; s.dirty = true; }
    for (let i = 0; i < 8; i++) this.placeStack(i);
    this.nextAuto = this.game.time + AUTO_EVERY;
    this.setHud('');
  }

  private stopStack(i: number) {
    const s = this.stacks[i];
    if (!this.active || s.state !== 1) return;
    s.state = 2; s.vx = 0; s.dirty = true;
    this.stopped++;
    this.game.bus.emit('cash', { amount: PAY.petty, reason: 'newsstand stack stopped' });
    this.game.hud.toast('STACK STOPPED', `${this.stopped}/6 - +${PAY.petty} dollars`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/drop_002.ogg', { volume: 0.45, position: new THREE.Vector3(s.x, 1, s.z) });
    if (this.stopped >= 6) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'newsstand chain stopped' });
      this.game.hud.toast('CHAIN STOPPED', `+${PAY.job} dollars bonus`);
      this.end(true);
    }
  }

  private stepSim(d: number) {
    for (let i = 0; i < 8; i++) {
      const s = this.stacks[i];
      if (s.state !== 1) continue;
      s.x += s.vx * d;
      s.vx = Math.max(0, s.vx - 0.45 * d);
      s.tilt = Math.min(1.1, s.tilt + d * 2.2);
      s.dirty = true;
      for (let j = 0; j < 8; j++) {
        if (j === i) continue;
        const o = this.stacks[j];
        if (o.state !== 0) continue;
        const dx = o.x - s.x, dz = o.z - s.z;
        if (dx > 0 && dx < 0.6 && Math.abs(dz) < 0.65) {
          o.state = 1; o.vx = Math.max(2.3, s.vx * 0.88); o.dirty = true;
          (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/impactSoft_heavy_001.ogg', { volume: 0.35, position: new THREE.Vector3(o.x, 1, o.z) });
        }
      }
      if (s.x > KERB_X && s.state === 1) {
        s.state = 3; s.vx = 0; this.lost++; this.duration += 10; s.dirty = true;
        this.game.hud.toast('PAPERS LOST', 'Past the kerb - spill runs 10 seconds longer');
      } else if (s.vx < 0.35 && s.state === 1) {
        s.state = 4; s.dirty = true;
      }
    }
    for (let i = 0; i < 8; i++) if (this.stacks[i].dirty) this.placeStack(i);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) return;
    if (this.active && this.vendor && dx * dx + dz * dz < 14400) this.vendor.update(d);

    if (!this.active && this.game.time >= this.nextAuto) this.start();

    if (this.active) {
      this.duration -= d;
      this.tipT = Math.min(1, this.tipT + d * 2);
      this.cart.rotation.z = -this.tipT * 0.18;
      this.simAcc += d;
      while (this.simAcc >= 1 / 30) { this.simAcc -= 1 / 30; this.stepSim(1 / 30); }
      let anyLive = false;
      for (const s of this.stacks) if (s.state === 1 || s.state === 0) anyLive = true;
      if (this.duration <= 0 || !anyLive) this.end(this.stopped >= 6);
      this.game.frameBlips.push(this.blip);
      this.setHud(`PAPERS ${this.stopped}/6 stopped - ${this.lost} past the kerb - ${Math.max(0, Math.ceil(this.duration))}s`);
      this.ring?.setColor(0xffc833);
      // one offer: nearest rolling stack
      const p = this.game.player.position;
      let best = -1, bestD = 1e9;
      for (let i = 0; i < 8; i++) {
        const s = this.stacks[i];
        if (s.state !== 1) continue;
        const dd = (p.x - s.x) ** 2 + (p.z - s.z) ** 2;
        if (dd < bestD) { bestD = dd; best = i; }
      }
      if (best >= 0 && !this.game.player.vehicle && !this.game.dead) {
        const s = this.stacks[best];
        (this.game as any).interact?.offer({
          id: 'neon-newsstand-stop', x: s.x, y: 1, z: s.z, r: 3.5, priority: 7, hold: 1,
          label: `Stop the papers - hold, ${PAY.petty} dollars`,
          act: () => this.stopStack(best),
        });
      }
    } else {
      this.runGroup.visible = false;
      this.cart.rotation.z *= 0.9;
      this.ring?.setColor(0xff3b8d);
      const p = this.game.player.position;
      if (!this.game.player.vehicle && !this.game.dead && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 64) {
        (this.game as any).interact?.offer({
          id: 'neon-newsstand-start', x: CART_X, y: 1, z: CART_Z, r: 5, priority: 4, hold: 1,
          label: 'Tip the newsstand - watch the chain',
          act: () => this.start(),
        });
      }
      if (this.lastHud) this.setHud('');
    }
  }

  debug() {
    return { active: this.active, visible: this.group.visible, stopped: this.stopped, lost: this.lost, duration: Math.max(0, this.duration) };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.hud?.remove();
    this.ring?.remove();
    this.batch?.dispose();
    this.vendorObj?.parent?.remove(this.vendorObj);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.game.gfx.scene.remove(this.group);
    delete (this.game as any).neonNewsstandChain;
  }
}

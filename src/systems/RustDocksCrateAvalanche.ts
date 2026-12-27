/**
 * S4050 - Rust Docks crate avalanche, lean rebuild. The lean is the fuse:
 * a crate only avalanches while the stack leans past its mark, so you
 * clear on the lean, not on a timer. Start a 120-second avalanche for
 * PAY.petty, tap to clear only while the stack leans past the mark - a
 * level-stack clear costs 10 s. 6 clean clears pay PAY.job. At rest only
 * the STACK sign and one ring show; the stack, props and car appear on a run.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';
import type { Vehicle } from '../entities/Vehicle';

const CX = -517, CZ = -260;
const NEAR = 300;
const DURATION = 120, NEED = 6, TILT_COST = 10, MARK = 0.55;
const STACK_X = -525, STACK_Z = -260, KERB_X = -505.5;
const N = 8;
const RUST = [0x9c6b3a, 0xb07f45, 0x8a5a33, 0xa8733f, 0x7d4f2c, 0xc08a4a, 0x93582e, 0xa66f3c];

interface Shed { x: number; y: number; z: number; v: number; rz: number; live: boolean; dirty: boolean; }
const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _e = new THREE.Euler();
const _p = new THREE.Vector3();
const _s = new THREE.Vector3(1.2, 1.2, 1.2);
const _one = new THREE.Vector3(1, 1, 1);
const _c = new THREE.Color();

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count;
  const c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
const flat = (g: THREE.BufferGeometry) => { const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n; };
function part(g: THREE.BufferGeometry, x: number, y: number, z: number, hex: number, rx = 0, ry = 0, rz = 0) {
  g.rotateX(rx); g.rotateY(ry); g.rotateZ(rz); g.translate(x, y, z);
  return tint(flat(g), hex);
}

export class RustDocksCrateAvalanche implements System {
  static anchor = { x: CX, z: CZ, r: 40 };

  private group = new THREE.Group();
  private runGroup = new THREE.Group();
  private stack: THREE.Group | null = null;
  private crates: InstBatch | null = null;
  private ring: InstHandle | null = null;
  private lampMat: THREE.MeshStandardMaterial | null = null;
  private car: Vehicle | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ff9f3d', size: 8 };
  private shed: Shed[] = [];
  private state: 'idle' | 'active' = 'idle';
  private timeLeft = 0;
  private clears = 0;
  private misses = 0;
  private shedNext = 0;
  private shedT = 0;
  private lean = 0;
  private leanV = 0;
  private leaning = false;
  private t = 0;
  private flash = 0;
  private standingMat: THREE.MeshStandardMaterial | null = null;
  private glowMat: THREE.MeshBasicMaterial | null = null;
  private lastRot = 0;
  private lastLamp = -1;
  private disposed = false;
  private geos: THREE.BufferGeometry[] = [];
  private myMats: THREE.Material[] = [];

  constructor(private game: Game) {
    (game as any).rustDocksCrateAvalanche = this;
    this.group.name = 'rust-docks-crate-avalanche';
    this.runGroup.name = 'rust-docks-crate-avalanche-run';
    this.runGroup.visible = false;
    for (let i = 0; i < N; i++) this.shed.push({ x: 0, y: 0.6, z: 0, v: 0, rz: 0, live: false, dirty: false });
    this.buildStack();
    this.buildDressing();
    this.crates = inst.batch('box', N, { owner: this.runGroup, base: new THREE.Matrix4().makeScale(1.2, 1.2, 1.2) });
    this.crates.visible = false;
    this.group.add(this.runGroup);
    this.game.gfx.scene.add(this.group);
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 2.5, color: 0xff9f3d, owner: this.group });
    props.add(this.group, 'neon', { x: CX, y: 4.4, z: CZ - 2, rotY: Math.PI, text: 'STACK', color: 0x35e0ff });
    if (game.hud?.region) {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      game.hud.region('bc').appendChild(this.hud);
    }
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.state === 'active') this.stop(); });
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'crateavalanche', name: 'CRATE AVALANCHE', glyph: 'C', bg: '#b35c1e',
        rows: () => [
          { t: 'Crate Avalanche', s: this.state === 'active' ? `Cleared ${this.clears}/${NEED} - ${Math.ceil(this.timeLeft)}s left` : 'Clear only while the stack leans', c: '#ff9f3d' },
          { t: this.state === 'active' ? 'Clear on the lean' : 'Start an avalanche', s: this.state === 'active' ? (this.leaning ? 'Lean past the mark - clear now' : 'Wait for the lean') : `${NEED} clean clears pays ${PAY.job} dollars`, act: () => this.state === 'idle' ? this.start() : this.clear() },
        ],
      });
    } catch { /* phone optional */ }
  }

  busy(): boolean { return this.state === 'active'; }

  debug() {
    return { active: this.state === 'active', visible: this.group.visible, clears: this.clears, misses: this.misses, leaning: this.leaning, lean: Math.round(this.lean * 100) / 100, shed: this.shed.filter((s) => s.live).length, timeLeft: this.state === 'active' ? Math.ceil(this.timeLeft) : 0 };
  }

  private buildStack() {
    // One shared vertex-colour material for every standing part (stack + strip
    // props); one shared basic material for static prop glow. The animated
    // stack lamp and the PropKit STACK neon are the other two materials.
    this.standingMat = mats.std({ vertexColors: true, roughness: 0.62, metalness: 0.55 });
    this.glowMat = mats.basic({ vertexColors: true });
    const stack = new THREE.Group();
    stack.position.set(STACK_X, 0, STACK_Z);
    this.stack = stack;
    const p: THREE.BufferGeometry[] = [];
    // Base platform + rust stack front (planks, posts, teal trim).
    p.push(part(new THREE.BoxGeometry(6.4, 0.4, 6.4), 0, 0.2, 0, 0x5d4633));
    p.push(part(new THREE.BoxGeometry(6.4, 0.3, 0.3), 0, 0.55, -3.2, 0x2f6f8f));
    p.push(part(new THREE.BoxGeometry(0.5, 5.4, 0.5), -2.9, 2.7, -2.9, 0x8a3d22));
    p.push(part(new THREE.BoxGeometry(0.5, 5.4, 0.5), 2.9, 2.7, -2.9, 0x8a3d22));
    p.push(part(new THREE.BoxGeometry(0.5, 5.4, 0.5), -2.9, 2.7, 2.9, 0x6e3a20));
    p.push(part(new THREE.BoxGeometry(0.5, 5.4, 0.5), 2.9, 2.7, 2.9, 0x6e3a20));
    p.push(part(new THREE.BoxGeometry(6.4, 0.7, 0.25), 0, 5.1, -3.1, 0x9c4a28));
    p.push(part(new THREE.BoxGeometry(6.4, 0.25, 0.25), 0, 2.6, -3.15, 0x2f6f8f));
    // Crate tower: three rust layers, offset like a real dock stack.
    const layer = [0.9, 2.1, 3.3];
    for (let l = 0; l < 3; l++) {
      for (let i = 0; i < 3; i++) {
        const off = l % 2 ? 0.6 : -0.6;
        p.push(part(new THREE.BoxGeometry(1.35, 1.15, 1.35), -1.8 + i * 1.8 + off * 0.4, layer[l], -0.6, RUST[(l * 3 + i) % RUST.length]));
        p.push(part(new THREE.BoxGeometry(1.4, 0.18, 1.4), -1.8 + i * 1.8 + off * 0.4, layer[l] + 0.58, -0.6, 0x2f6f8f));
      }
    }
    p.push(part(new THREE.BoxGeometry(1.35, 1.15, 1.35), 0, 4.5, 0.4, 0xc08a4a));
    // Lean rail: diagonal rail + cross bar + counterweight post.
    p.push(part(new THREE.BoxGeometry(0.28, 5.6, 0.28), -3.4, 2.9, 0, 0xd8b13a, 0, 0, 0.42));
    p.push(part(new THREE.BoxGeometry(0.28, 5.6, 0.28), 3.4, 2.9, 0, 0xd8b13a, 0, 0, -0.42));
    p.push(part(new THREE.BoxGeometry(7.4, 0.28, 0.28), 0, 5.3, 0, 0x44484d));
    p.push(part(new THREE.BoxGeometry(1.6, 1.1, 1.6), 3.9, 0.95, 0, 0x2f6f8f));
    p.push(part(new THREE.BoxGeometry(1.7, 0.2, 1.7), 3.9, 1.55, 0, 0xd8b13a));
    const geo = mergeGeometries(p, false);
    p.forEach((g) => g.dispose());
    if (geo) {
      this.geos.push(geo);
      const mesh = new THREE.Mesh(geo, this.standingMat!);
      mesh.castShadow = false; mesh.receiveShadow = true;
      stack.add(mesh);
    }
    this.lampMat = mats.unique({ color: 0x333333, emissive: 0xffc857, emissiveIntensity: 1.2, roughness: 0.4 });
    this.myMats.push(this.lampMat);
    const lamp = new THREE.Mesh(new THREE.SphereGeometry(0.32, 10, 8), this.lampMat);
    lamp.position.set(0, 5.7, 3.1);
    lamp.castShadow = false;
    this.geos.push(lamp.geometry);
    stack.add(lamp);
    this.runGroup.add(stack);
  }

  private buildDressing() {
    // Strip props merged into one mesh per material (lit + metal share the
    // standing vertex-colour material, glow the shared basic one), cloned
    // from the cached PropKit geometries so the cache is never mutated.
    const specs: { kind: 'lamp' | 'floodlight' | 'crates' | 'barrier' | 'cones'; x: number; z: number; rotY: number }[] = [
      { kind: 'lamp', x: -521, z: -270, rotY: 0 },
      { kind: 'floodlight', x: -510, z: -268, rotY: Math.PI },
      { kind: 'crates', x: -527, z: -264, rotY: 0.4 },
      { kind: 'barrier', x: -508, z: -262, rotY: 0.2 },
      { kind: 'cones', x: -514, z: -270, rotY: 0.3 },
    ];
    const standing: THREE.BufferGeometry[] = [];
    const glow: THREE.BufferGeometry[] = [];
    for (const s of specs) {
      const b = props.geometry(s.kind);
      const xf = new THREE.Matrix4().compose(_p.set(s.x, 0, s.z), _q.setFromEuler(_e.set(0, s.rotY, 0)), _one);
      for (const k of ['lit', 'metal'] as const) { const src = b[k]; if (!src) continue; const g = src.clone(); g.applyMatrix4(xf); standing.push(g); }
      if (b.glow) { const g = b.glow.clone(); g.applyMatrix4(xf); glow.push(g); }
    }
    const mk = (parts: THREE.BufferGeometry[], mat: THREE.Material | null) => {
      if (!parts.length || !mat) return;
      const geo = mergeGeometries(parts, false);
      parts.forEach((g) => g.dispose());
      if (!geo) return;
      this.geos.push(geo);
      const mesh = new THREE.Mesh(geo, mat);
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.runGroup.add(mesh);
    };
    mk(standing, this.standingMat);
    mk(glow, this.glowMat);
  }

  private buildCar() {
    if (this.car && !this.car.destroyed) return;
    try {
      this.car = this.game.spawnVehicle('van', new THREE.Vector3(-511, 0.9, -269.5), Math.PI / 2, 0x8a4a22);
      if (this.car) this.car.input.handbrake = true;
    } catch { this.car = null; }
  }

  private removeCar() {
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) {
      try { this.game.removeVehicle(this.car); } catch { /* already gone */ }
    }
    this.car = null;
  }

  start() {
    if (this.state === 'active' || this.disposed) return;
    if (!charge(this.game, PAY.petty, 'crate avalanche')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars needed`);
      return;
    }
    this.state = 'active';
    this.timeLeft = DURATION;
    this.clears = 0; this.misses = 0; this.shedNext = 0; this.shedT = 0;
    this.lean = 0; this.leanV = 0; this.leaning = false;
    for (let i = 0; i < N; i++) { this.shed[i].live = false; this.shed[i].dirty = false; this.crates?.handles[i].setVisible(false); this.crates?.setColorAt(i, _c.set(RUST[i])); }
    this.runGroup.visible = true;
    this.crates!.visible = true;
    this.buildCar();
    this.game.bus.emit('mission', { kind: 'start', id: 'rust-docks-crate-avalanche', text: 'Lean Clear - clear on the lean' });
    this.game.hud.toast('LEAN CLEAR', `Clear only while the stack leans - ${NEED} pays ${PAY.job} dollars`);
    this.playSound('whoosh_001', 0.6);
  }

  stop() {
    if (this.state !== 'active') return;
    this.state = 'idle';
    this.leaning = false;
    this.runGroup.visible = false;
    this.crates!.visible = false;
    this.removeCar();
    this.setHud('');
  }
  cancel() { this.stop(); }

  private end(success: boolean) {
    const was = this.state === 'active';
    this.stop();
    if (!was) return;
    if (success) {
      this.game.bus.emit('mission', { kind: 'pass', id: 'rust-docks-crate-avalanche' });
      this.game.hud.toast('STACK CLEARED', `${this.clears} clean clears - ${PAY.job} dollars`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'rust-docks-crate-avalanche' });
      this.game.hud.toast('AVALANCHE OVER', `Cleared ${this.clears}/${NEED}`);
    }
  }

  private clear() {
    if (this.state !== 'active') return;
    if (this.leaning) {
      this.clears++;
      this.flash = 1;
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'lean clear' });
      this.playSound('confirmation_001', 0.5);
      if (this.clears >= NEED) {
        this.game.bus.emit('cash', { amount: PAY.job, reason: 'lean clear - 6 clean clears' });
        this.game.hud.toast('SIX CLEAN CLEARS!', `+${PAY.job} dollars`);
        this.end(true);
      } else {
        this.game.hud.toast(`CLEARED ON THE LEAN ${this.clears}/${NEED}`, `+${PAY.petty} dollars`);
      }
    } else {
      this.misses++;
      this.timeLeft = Math.max(0, this.timeLeft - TILT_COST);
      this.leanV += 1.2;
      this.playSound('error_004', 0.5);
      this.game.hud.toast('LEVEL STACK', `-${TILT_COST} seconds - wait for the lean`);
    }
  }

  private shedCrate() {
    if (this.shedNext >= N) return;
    const c = this.shed[this.shedNext];
    c.x = STACK_X + 1.6; c.y = 3.6; c.z = STACK_Z - 1 + (this.shedNext % 3) * 1.2;
    c.v = 1.5; c.rz = 0; c.live = true; c.dirty = true;
    this.crates?.handles[this.shedNext].setVisible(true);
    this.shedNext++;
    this.playSound('impactSoft_heavy_001', 0.35);
  }

  private renderShed() {
    if (!this.crates) return;
    let wrote = false;
    for (let i = 0; i < N; i++) {
      const c = this.shed[i];
      if (!c.live || !c.dirty) continue;
      c.dirty = false; wrote = true;
      _e.set(0, 0, c.rz); _q.setFromEuler(_e);
      _p.set(c.x, c.y, c.z);
      _m.compose(_p, _q, _s);
      this.crates.setMatrixAt(i, _m);
    }
    if (wrote) this.crates.instanceMatrix.needsUpdate = true;
  }

  private playSound(file: string, volume: number) {
    try { (this.game as any).audio?.play(`/assets/audio/kenney-interface-sounds/${file}`, { volume, position: new THREE.Vector3(CX, 2, CZ) }); } catch { /* optional */ }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const ride = this.game.player.vehicle?.position ?? this.game.player.position;
    // Far: return at once, but never hide while the camera is over 300 m
    // away yet the player ride is still within 60 m of the strip.
    if (dx * dx + dz * dz > NEAR * NEAR && (ride.x - CX) * (ride.x - CX) + (ride.z - CZ) * (ride.z - CZ) > 60 * 60) {
      if (this.group.visible) this.group.visible = false;
      return;
    }
    if (!this.group.visible) this.group.visible = true;
    const d = Math.min(dt, 0.05);
    this.t += d;
    if (this.flash > 0) this.flash -= d * 2;
    const p = this.game.player.position;
    const nearPlayer = !this.game.player.vehicle && !this.game.dead && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 36;
    const interact = (this.game as any).interact;
    if (this.state === 'idle') {
      this.setHud('');
      if (nearPlayer && interact?.offer) {
        interact.offer({ id: 'rust-docks-crate-avalanche-start', x: CX, y: 1.2, z: CZ, r: 6, priority: 4,
          label: `Start the Lean Clear - ${PAY.petty} dollars`, act: () => this.start() });
      }
      return;
    }
    this.timeLeft -= d;
    if (this.timeLeft <= 0) { this.end(false); return; }
    // The lean: a driven spring that sweeps past the mark every few seconds.
    this.leanV += (Math.sin(this.t * 1.05) * 1.4 - this.lean * 1.6 - this.leanV * 0.9) * d;
    this.lean += this.leanV * d;
    this.lean = Math.max(-1.1, Math.min(1.1, this.lean));
    const wasLeaning = this.leaning;
    this.leaning = Math.abs(this.lean) > MARK;
    if (this.leaning && !wasLeaning) this.playSound('whoosh_001', 0.35);
    // Crates only shed while past the mark - the lean is the fuse.
    if (this.leaning) {
      this.shedT -= d;
      if (this.shedT <= 0) { this.shedT = 1.1; this.shedCrate(); }
    }
    for (let i = 0; i < N; i++) {
      const c = this.shed[i];
      if (!c.live) continue;
      c.v = Math.min(7, c.v + d * 8);
      c.x += c.v * d;
      c.y = Math.max(0.6, c.y - d * 2.2);
      c.rz = -Math.min(1.45, c.rz + d * 2.6);
      c.dirty = true;
      if (c.x > KERB_X) { c.live = false; c.dirty = false; this.crates?.handles[i].setVisible(false); }
    }
    this.renderShed();
    const rot = -this.lean * 0.28;
    if (this.stack && Math.abs(rot - this.lastRot) > 1e-4) { this.lastRot = rot; this.stack.rotation.z = rot; }
    if (this.lampMat) {
      const v = 1.1 + Math.sin(this.t * 3) * 0.5 + (this.leaning ? 1.6 : 0) + Math.max(0, this.flash) * 3;
      if (Math.abs(v - this.lastLamp) > 0.01) { this.lastLamp = v; this.lampMat.emissiveIntensity = v; }
    }
    this.game.frameBlips.push(this.blip);
    this.setHud(`LEAN CLEAR ${this.clears}/${NEED} - ${Math.ceil(this.timeLeft)}s - ${this.leaning ? 'LEAN PAST THE MARK: clear now' : 'level - wait for the lean'}`);
    if (nearPlayer && interact?.offer) {
      interact.offer({ id: 'rust-docks-crate-avalanche-clear', x: CX, y: 1.2, z: CZ, r: 6, priority: 5,
        label: this.leaning ? 'Clear the stack - leaning!' : 'Clear the stack - level', act: () => this.clear() });
    }
  }

  dispose() {
    this.disposed = true;
    this.state = 'idle';
    this.setHud('');
    this.removeCar();
    this.crates?.dispose(); this.crates = null;
    this.ring?.remove(); this.ring = null;
    this.game.gfx.scene.remove(this.group);
    for (const g of this.geos) g.dispose();
    for (const m of this.myMats) m.dispose();
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).rustDocksCrateAvalanche;
  }
}

/**
 * S1205 Ridge Goat Stampede Chase - steer the herd, dodge the wrangler.
 * The real RidgeGoats farm lives at (1100, -520), far from this anchor, so
 * this builds its own merged ridge kit + 6-goat herd at the fallback
 * (540, -205) and only polls the real farm with ?. Hours 09:00-17:00.
 * On foot, an interact.offer starts a 4-minute stampede: drive the blipped
 * herd through 4 ridge gates in order, hold 1 s at each to swing it open
 * (PAY.petty each, double when a gate falls in under 40 s). The herd bolts
 * every 25 s (finishing a gate mid-bolt costs 10 s) and a rival wrangler
 * ped tries to cut the herd off (caught within 3 m: -10 s, +25 heat).
 * Finish pays PAY.gig.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { dress, type Herd } from '../render/AnimalKit';

const CX = 540, CZ = -205;
const NEAR = 260;
const DURATION = 240;
const HOLD_S = 1;
const WORK_R = 5;
const BOLT_EVERY = 25;
const BOLT_LEN = 4;
const COOLDOWN = 30;
const OPEN_H = 9, CLOSE_H = 17;
const N_GOAT = 6;

// 4 gates in order, local offsets from the anchor (north ridge run).
const GATES: readonly (readonly [number, number])[] = [
  [-10, -18], [10, -6], [-10, 6], [10, 18],
];
const PATROL_WP: readonly (readonly [number, number])[] = [
  [-14, -22], [14, -10], [-14, 10], [14, 22], [0, -2],
];

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count, c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
const flat = (g: THREE.BufferGeometry) => { const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n; };
function part(parts: THREE.BufferGeometry[], g: THREE.BufferGeometry, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0, hex = 0xffffff) {
  g.rotateX(rx); g.rotateY(ry); g.rotateZ(rz); g.translate(x, y, z);
  parts.push(tint(flat(g), hex));
}

function goatGeometry(): THREE.BufferGeometry {
  const p: THREE.BufferGeometry[] = [];
  const body = new THREE.SphereGeometry(0.42, 12, 9); body.scale(0.9, 0.95, 1.45); body.translate(0, 0.78, 0); part(p, body, 0, 0, 0, 0, 0, 0, 0xf5f0e6);
  const neck = new THREE.CylinderGeometry(0.12, 0.16, 0.5, 8); neck.rotateX(-0.5); neck.translate(0, 1.05, 0.55); part(p, neck, 0, 0, 0, 0, 0, 0, 0xf0e8d8);
  const head = new THREE.BoxGeometry(0.24, 0.28, 0.44); head.translate(0, 1.28, 0.82); part(p, head, 0, 0, 0, 0, 0, 0, 0xf8f2e6);
  const muzzle = new THREE.BoxGeometry(0.15, 0.13, 0.16); muzzle.translate(0, 1.2, 1.06); part(p, muzzle, 0, 0, 0, 0, 0, 0, 0xd8c8a8);
  for (const s of [-1, 1]) {
    const horn = new THREE.CylinderGeometry(0.025, 0.045, 0.34, 6); horn.rotateZ(s * 0.7); horn.rotateX(-0.4); horn.translate(s * 0.14, 1.52, 0.72); part(p, horn, 0, 0, 0, 0, 0, 0, 0x6a5238);
    for (const zz of [0.38, -0.38]) {
      const leg = new THREE.CylinderGeometry(0.055, 0.045, 0.62, 7); leg.translate(s * 0.2, 0.31, zz); part(p, leg, 0, 0, 0, 0, 0, 0, 0xe8dcc0);
      const hoof = new THREE.BoxGeometry(0.1, 0.08, 0.14); hoof.translate(s * 0.2, 0.04, zz + 0.02); part(p, hoof, 0, 0, 0, 0, 0, 0, 0x3a2e22);
    }
  }
  const tail = new THREE.ConeGeometry(0.08, 0.26, 7); tail.rotateX(2.6); tail.translate(0, 0.9, -0.62); part(p, tail, 0, 0, 0, 0, 0, 0, 0xf8f2e6);
  const bell = new THREE.ConeGeometry(0.11, 0.16, 8); bell.rotateX(-0.4); bell.translate(0, 1.02, 0.66); part(p, bell, 0, 0, 0, 0, 0, 0, 0xb8924e); // brass bell on each goat
  return mergeGeometries(p, false)!;
}

export class RidgeGoatStampedeChase implements System {
  static anchor = { x: CX, z: CZ, r: 110 };

  private group = new THREE.Group();
  private herd: Herd | null = null; // real animals (AnimalKit) in place of the boxes; ?animals=0 = boxes
  private dynGroup = new THREE.Group();
  private ring!: InstHandle;
  private geos: THREE.BufferGeometry[] = [];
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 10 };
  private goatMeshes: THREE.Mesh[] = [];
  private goatX = new Float32Array(N_GOAT);
  private goatZ = new Float32Array(N_GOAT);
  private goatYaw = new Float32Array(N_GOAT);
  private goatPhase = new Float32Array(N_GOAT);
  private gatePivots: THREE.Group[] = [];
  private gateSwing = new Float32Array(GATES.length); // 0 closed -> 1 open
  private wrangler: CharacterModel | null = null;
  private wp = 0;
  private state: 'idle' | 'active' = 'idle';
  private idx = 0;
  private timeLeft = 0;
  private gateStart = 0;
  private cooldown = 0;
  private spotCd = 0;
  private boltT = BOLT_EVERY;
  private boltLeft = 0;
  private tickAcc = 0;
  private pollT = 0;
  private ridgeSeen = false;
  private disposed = false;

  constructor(private game: Game) {
    (game as any).ridgeGoatStampedeChase = this;
    this.group.name = 'ridge-goat-stampede-chase';
    this.dynGroup.name = 'ridge-goat-stampede-dyn';
    this.dynGroup.visible = false;
    for (let i = 0; i < N_GOAT; i++) {
      this.goatPhase[i] = i * 1.31;
      this.goatX[i] = CX - 6 + i * 2.4;
      this.goatZ[i] = CZ - 20 + (i % 2) * 2.5;
    }
    this.buildKit();
    this.buildGates();
    this.buildHerd();
    game.gfx.scene.add(this.group);
    game.gfx.scene.add(this.dynGroup);
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 3, color: 0xffd23f, owner: this.dynGroup, visible: false });
    if (game.hud?.region) {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      game.hud.region('bc').appendChild(this.hud);
    }
  }

  busy(): boolean { return this.state === 'active'; }

  debug() {
    return {
      active: this.state === 'active', visible: this.group.visible,
      gates: this.idx, timeLeft: this.state === 'active' ? Math.ceil(this.timeLeft) : 0,
      bolt: this.boltLeft > 0, hoursOpen: this.hoursOpen(), ridgeSeen: this.ridgeSeen,
      wranglerActive: !!this.wrangler, goats: N_GOAT, x: CX, z: CZ,
    };
  }

  private hoursOpen() { const h = this.game.gfx.timeOfDay; return h >= OPEN_H && h < CLOSE_H; }
  private ground(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* flat */ }
    return 0.2;
  }

  private buildKit() {
    const parts: THREE.BufferGeometry[] = [];
    const box = (w: number, h: number, d: number, x: number, y: number, z: number, hex: number, ry = 0) =>
      part(parts, new THREE.BoxGeometry(w, h, d), x, y, z, 0, ry, 0, hex);
    // Ridge fence line running through the gate corridor + slightly crooked posts.
    for (let i = 0; i <= 10; i++) {
      const z = CZ - 26 + i * 5.2;
      part(parts, new THREE.BoxGeometry(0.16, 1.3, 0.16), CX - 16, this.ground(CX - 16, z) + 0.65, z, 0, i * 0.37, Math.sin(i * 1.7) * 0.05, 0x7a5a34);
      part(parts, new THREE.BoxGeometry(0.16, 1.3, 0.16), CX + 16, this.ground(CX + 16, z) + 0.65, z, 0, -i * 0.29, Math.cos(i * 1.3) * 0.05, 0x7a5a34);
    }
    box(0.09, 0.09, 54, CX - 16, this.ground(CX - 16, CZ) + 0.55, CZ, 0x8a6a42);
    box(0.09, 0.09, 54, CX + 16, this.ground(CX + 16, CZ) + 0.55, CZ, 0x8a6a42);
    box(0.09, 0.09, 54, CX - 16, this.ground(CX - 16, CZ) + 1.05, CZ, 0x8a6a42);
    box(0.09, 0.09, 54, CX + 16, this.ground(CX + 16, CZ) + 1.05, CZ, 0x8a6a42);
    // Gate hinge posts (the swinging panels live in buildGates).
    for (const [gx, gz] of GATES) {
      box(0.22, 1.5, 0.22, CX + gx - 3, this.ground(CX + gx - 3, CZ + gz) + 0.75, CZ + gz, 0x5e4526);
      box(0.22, 1.5, 0.22, CX + gx + 3, this.ground(CX + gx + 3, CZ + gz) + 0.75, CZ + gz, 0x5e4526);
      box(6.2, 0.12, 0.12, CX + gx, this.ground(CX + gx, CZ + gz) + 1.5, CZ + gz, 0x8a6a42);
    }
    // Rocks and a hollow-tree-trunk trough.
    const rocks: readonly (readonly [number, number, number])[] = [[-20, -14, 1.4], [20, 8, 1.8], [-18, 20, 1.1], [22, -22, 1.5], [-8, 24, 0.9]];
    for (const [rx, rz, s] of rocks) part(parts, new THREE.DodecahedronGeometry(s, 0), CX + rx, this.ground(CX + rx, CZ + rz) + s * 0.4, CZ + rz, rx, rz, 0, 0x8d8d88);
    const trx = CX + 8, trz = CZ + 12, tgy = this.ground(trx, trz);
    part(parts, new THREE.CylinderGeometry(0.55, 0.65, 0.7, 10), trx, tgy + 0.35, trz, 0, 0, 0, 0x5a4028);
    part(parts, new THREE.CylinderGeometry(0.44, 0.44, 0.72, 10), trx, tgy + 0.37, trz, 0, 0, 0, 0x2a1e12);
    part(parts, new THREE.CylinderGeometry(0.42, 0.42, 0.04, 10), trx, tgy + 0.62, trz, 0, 0, 0, 0x7fb3c8);
    // Barn: stone foot, dark boards, deep roof with stones on it.
    const bx = CX - 12, bz = CZ - 24, by = this.ground(bx, bz);
    box(5.0, 0.7, 3.8, bx, by + 0.35, bz, 0x8d8d88);
    box(4.6, 2.4, 3.4, bx, by + 0.7 + 1.2, bz, 0x4a3826);
    part(parts, new THREE.BoxGeometry(5.6, 0.14, 4.4), bx, by + 3.25, bz, 0, 0, 0, 0x3f5a47);
    part(parts, new THREE.BoxGeometry(5.8, 0.14, 4.6), bx, by + 4.0, bz, 0, 0, 0, 0x35483a);
    for (let i = 0; i < 8; i++) part(parts, new THREE.DodecahedronGeometry(0.16, 0), bx - 2.4 + i * 0.7, by + 4.12, bz - 1.6 + (i % 3) * 1.5, i, i * 0.5, 0, 0x8d8d88);
    box(2.2, 2.0, 0.14, bx, by + 1.7, bz + 1.72, 0x2a1e12);
    box(0.5, 0.5, 0.1, bx - 1.2, by + 2.4, bz + 1.72, 0xffd98a);
    box(0.5, 0.5, 0.1, bx + 1.2, by + 2.4, bz + 1.72, 0xffd98a);
    this.buildGrass();
    const merged = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!merged) return;
    this.geos.push(merged);
    const mesh = new THREE.Mesh(merged, mats.std({ vertexColors: true, roughness: 0.9 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    mesh.name = 'ridge-goat-stampede-kit';
    this.group.add(mesh);
  }

  // One instanced batch: tall grass tufts with white flowers among them.
  private buildGrass() {
    const geo = new THREE.ConeGeometry(0.16, 0.55, 6);
    const mesh = new THREE.InstancedMesh(geo, mats.std({ vertexColors: false, roughness: 0.9 }), 90);
    const m = new THREE.Matrix4(), col = new THREE.Color();
    let s = 4242; const rnd = () => { s = (s * 16807) % 2147483647; return (s - 1) / 2147483646; };
    for (let i = 0; i < 90; i++) {
      const x = CX - 28 + rnd() * 56, z = CZ - 28 + rnd() * 56, sc = 0.8 + rnd() * 0.9;
      m.makeScale(sc, sc, sc); m.setPosition(x, this.ground(x, z) + 0.27 * sc, z);
      mesh.setMatrixAt(i, m);
      col.setHex(i % 4 === 0 ? 0xf5f0e6 : 0x5a8a3a); mesh.setColorAt(i, col);
    }
    mesh.instanceMatrix.needsUpdate = true; if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    mesh.castShadow = false; mesh.name = 'ridge-goat-grass';
    this.group.add(mesh);
  }

  private buildGates() {
    // One pivot per gate; panel hangs east of the hinge and swings open.
    for (const [gx, gz] of GATES) {
      const gy = this.ground(CX + gx - 3, CZ + gz);
      const pivot = new THREE.Group();
      pivot.position.set(CX + gx - 3, gy, CZ + gz);
      const parts: THREE.BufferGeometry[] = [];
      part(parts, new THREE.BoxGeometry(5.8, 0.11, 0.11), 3, 1.15, 0, 0, 0, 0, 0x8a6a42);
      part(parts, new THREE.BoxGeometry(5.8, 0.11, 0.11), 3, 0.55, 0, 0, 0, 0, 0x8a6a42);
      for (let i = 0; i < 5; i++) part(parts, new THREE.BoxGeometry(0.12, 1.3, 0.12), 0.6 + i * 1.3, 0.85, 0, 0, 0, 0, 0x6b4a2e);
      const merged = mergeGeometries(parts, false);
      parts.forEach((g) => g.dispose());
      if (merged) {
        this.geos.push(merged);
        const panel = new THREE.Mesh(merged, mats.std({ vertexColors: true, roughness: 0.85 }));
        panel.castShadow = false;
        pivot.add(panel);
      }
      pivot.rotation.y = Math.PI / 2; // closed: panel runs across the corridor
      this.group.add(pivot);
      this.gatePivots.push(pivot);
    }
  }

  private buildHerd() {
    const geo = goatGeometry();
    this.geos.push(geo);
    const mat = mats.std({ vertexColors: true, roughness: 0.95 });
    for (let i = 0; i < N_GOAT; i++) {
      const m = new THREE.Mesh(geo, mat);
      m.castShadow = false;
      m.name = 'ridge-herd-goat';
      this.dynGroup.add(m);
      this.goatMeshes.push(m);
    }
    this.herd = dress(this.goatMeshes, 'goat', { trial: true, owner: this.dynGroup, scale: 1.15 });
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private startStampede() {
    if (this.state === 'active' || this.cooldown > 0) return;
    if (!this.hoursOpen()) { this.game.hud.toast('GOATS RESTING', `Stampedes run ${OPEN_H}:00-${CLOSE_H}:00`); return; }
    this.state = 'active'; this.idx = 0; this.timeLeft = DURATION;
    this.gateStart = this.game.time; this.spotCd = 0;
    this.boltT = BOLT_EVERY; this.boltLeft = 0; this.tickAcc = 0; this.wp = 0;
    for (let i = 0; i < GATES.length; i++) this.gateSwing[i] = 0;
    for (const pivot of this.gatePivots) pivot.rotation.y = Math.PI / 2;
    // Herd starts penned south of gate 1, ready to be driven north.
    for (let i = 0; i < N_GOAT; i++) {
      this.goatX[i] = CX + GATES[0][0] - 5 + i * 1.6;
      this.goatZ[i] = CZ + GATES[0][1] - 6 + (i % 2) * 2.2;
    }
    this.dynGroup.visible = true;
    this.spawnWrangler();
    this.markTarget();
    this.game.bus.emit('mission', { kind: 'start', id: 'ridge-goat-stampede', text: 'Drive the herd through 4 ridge gates' });
    this.game.hud.toast('STAMPEDE!', 'Drive the herd to the blip - hold at each gate to swing it open');
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
  }

  private spawnWrangler() {
    if (this.wrangler) return;
    try {
      const m = new CharacterModel(MODELS.man);
      m.applyLook(randomLook('worker', false, () => 0.41));
      m.object.position.set(CX + PATROL_WP[0][0], this.ground(CX + PATROL_WP[0][0], CZ + PATROL_WP[0][1]), CZ + PATROL_WP[0][1]);
      m.whenReady.then(() => m.play('walk', 0)).catch(() => {});
      this.dynGroup.add(m.object);
      this.wrangler = m;
    } catch { this.wrangler = null; }
  }

  private markTarget() {
    if (this.idx >= GATES.length) { this.ring.setVisible(false); return; }
    const [gx, gz] = GATES[this.idx];
    this.ring.set(CX + gx, this.ground(CX + gx, CZ + gz) + 0.06, CZ + gz, 4);
    this.ring.setColor(this.boltLeft > 0 ? 0xff8800 : 0xffd23f);
    this.ring.setVisible(true);
    this.blip.x = CX + gx; this.blip.z = CZ + gz;
  }

  private swingGate() {
    if (this.state !== 'active') return;
    const seg = this.game.time - this.gateStart;
    const fast = seg < 40;
    const pay = fast ? PAY.petty * 2 : PAY.petty;
    if (this.boltLeft > 0) {
      this.timeLeft = Math.max(0, this.timeLeft - 10);
      this.game.hud.toast(`GATE ${this.idx + 1}/4 SWUNG IN THE BOLT`, `${fast ? 'Fast bonus - ' : ''}+${pay} dollars - bolt costs 10 s`);
    } else {
      this.game.hud.toast(`GATE ${this.idx + 1}/4 SWUNG`, fast ? `Under 40 s - double pay +${pay} dollars` : `+${pay} dollars`);
    }
    this.idx++;
    this.game.bus.emit('cash', { amount: pay, reason: 'ridge gate swung' });
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/success_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    if (this.idx >= GATES.length) this.finish(true);
    else { this.gateStart = this.game.time; this.markTarget(); }
  }

  private finish(ok: boolean, why = '') {
    if (this.state !== 'active') return;
    this.state = 'idle';
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'ridge goat stampede complete' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'ridge-goat-stampede' });
      this.game.hud.toast('HERD DRIVEN HOME', `All 4 gates - bonus +${PAY.gig} dollars`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'ridge-goat-stampede' });
      this.game.hud.toast('STAMPEDE FAILED', why || 'Out of time - the herd scatters');
    }
    if (this.wrangler) { this.dynGroup.remove(this.wrangler.object); this.wrangler = null; }
    this.dynGroup.visible = false;
    this.ring.setVisible(false);
    this.cooldown = COOLDOWN;
    this.setHud('');
  }

  // 1 Hz: bolt scheduling only (per-frame work stays allocation-free).
  private tick1Hz() {
    if (this.boltLeft > 0) {
      this.boltLeft -= 1;
      if (this.boltLeft <= 0) { this.boltLeft = 0; this.boltT = BOLT_EVERY; this.markTarget(); }
      return;
    }
    this.boltT -= 1;
    if (this.boltT <= 0) {
      this.boltLeft = BOLT_LEN;
      this.game.hud.toast('HERD BOLTS!', 'The herd stampedes - a gate swung now costs 10 s');
      this.markTarget();
    }
  }

  private updateHerd(dt: number) {
    const [gx, gz] = GATES[this.idx];
    const speed = this.boltLeft > 0 ? 4.6 : 1.9;
    for (let i = 0; i < N_GOAT; i++) {
      // Ring around the gate target, jittered per goat; bolts scatter wider.
      const a = this.goatPhase[i] * 1.7;
      const r = this.boltLeft > 0 ? 7 + (i % 3) * 2.5 : 2.2 + (i % 3) * 1.4;
      const tx = CX + gx + Math.cos(a) * r, tz = CZ + gz + Math.sin(a) * r;
      const dx = tx - this.goatX[i], dz = tz - this.goatZ[i];
      const d = Math.hypot(dx, dz);
      if (d > 0.3) {
        const step = Math.min(d, speed * dt);
        this.goatX[i] += (dx / d) * step;
        this.goatZ[i] += (dz / d) * step;
        this.goatYaw[i] = Math.atan2(dx, dz);
      }
      const m = this.goatMeshes[i];
      if (!m) continue;
      m.position.set(this.goatX[i], this.ground(this.goatX[i], this.goatZ[i]), this.goatZ[i]);
      m.rotation.y = this.goatYaw[i];
      m.rotation.x = this.boltLeft > 0 ? Math.abs(Math.sin(this.game.time * 9 + this.goatPhase[i])) * 0.08 : Math.sin(this.game.time * 2 + this.goatPhase[i]) * 0.04;
    }
  }

  private updateWrangler(dt: number) {
    const w = this.wrangler;
    if (!w) return;
    // Cut-off: drift toward the herd's current gate, then patrol around it.
    const [gx, gz] = GATES[this.idx];
    const chase = this.boltLeft > 0;
    const tx = CX + (chase ? gx : PATROL_WP[this.wp][0]);
    const tz = CZ + (chase ? gz : PATROL_WP[this.wp][1]);
    const o = w.object;
    const dx = tx - o.position.x, dz = tz - o.position.z;
    const dist = Math.hypot(dx, dz);
    if (!chase && dist < 1.5) { this.wp = (this.wp + 1) % PATROL_WP.length; }
    else if (dist > 0.1) {
      const speed = chase ? 2.3 : 1.6;
      o.position.x += (dx / dist) * speed * dt;
      o.position.z += (dz / dist) * speed * dt;
      o.position.y = this.ground(o.position.x, o.position.z);
      o.rotation.y = Math.atan2(dx, dz);
      try { w.play('walk', 0); } catch { /* clip loading */ }
    }
    if (this.spotCd > 0) return;
    const p = this.game.player.position;
    if (Math.hypot(p.x - o.position.x, p.z - o.position.z) < 3) {
      this.spotCd = 4;
      this.timeLeft = Math.max(0, this.timeLeft - 10);
      this.game.wanted.addHeat(25);
      this.game.hud.toast('WRANGLER CUT YOU OFF', '-10 seconds and +25 heat');
      try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    }
  }

  update(dt: number) {
    if (this.disposed) return;
    if (this.cooldown > 0) this.cooldown -= dt;
    if (this.spotCd > 0) this.spotCd -= dt;
    const p = this.game.player?.position;
    if (!p || this.game.dead) { if (this.state === 'active') this.finish(false, 'Run over'); this.setHud(''); return; }
    this.pollT -= dt;
    if (this.pollT <= 0) {
      this.pollT = 0.25;
      try { this.ridgeSeen = !!this.game.feature('RidgeGoats') || !!(this.game as any).goats; } catch { this.ridgeSeen = false; }
    }
    const cam = this.game.gfx.camera.position;
    const camFar = Math.hypot(cam.x - CX, cam.z - CZ) > NEAR;

    if (this.state === 'active') {
      this.timeLeft -= dt;
      if (this.timeLeft <= 0) { this.finish(false, 'Out of time'); return; }
      this.tickAcc += dt;
      if (this.tickAcc >= 1) { this.tickAcc -= 1; this.tick1Hz(); }
      // Swing open each cleared gate (async feel, no per-frame allocation).
      for (let i = 0; i < this.idx; i++) {
        if (this.gateSwing[i] < 1) {
          this.gateSwing[i] = Math.min(1, this.gateSwing[i] + dt * 1.2);
          this.gatePivots[i].rotation.y = (Math.PI / 2) * (1 - this.gateSwing[i]);
        }
      }
      const [gx, gz] = GATES[this.idx];
      const mins = Math.floor(Math.max(0, this.timeLeft) / 60);
      const secs = String(Math.floor(Math.max(0, this.timeLeft) % 60)).padStart(2, '0');
      this.setHud(`GATE ${this.idx + 1}/4 - ${mins}:${secs} left${this.boltLeft > 0 ? ' - HERD BOLTING! gate costs 10 s' : ` - bolt in ${Math.max(0, Math.ceil(this.boltT))} s`} - finish pays ${PAY.gig} dollars`);
      this.blip.x = CX + gx; this.blip.z = CZ + gz;
      this.game.frameBlips.push(this.blip);
      if (camFar) return;
      this.group.visible = true;
      this.dynGroup.visible = true;
      this.updateHerd(dt);
      this.updateWrangler(dt);
      const inter = (this.game as any).interact;
      if (inter && !this.game.player.vehicle && Math.hypot(p.x - (CX + gx), p.z - (CZ + gz)) < WORK_R) {
        inter.offer({
          id: 'ridge-goat-gate', x: CX + gx, y: this.ground(CX + gx, CZ + gz) + 1, z: CZ + gz, r: WORK_R, priority: 8, hold: HOLD_S,
          label: `Hold to swing gate ${this.idx + 1}/4 - ${this.game.time - this.gateStart < 40 ? PAY.petty * 2 : PAY.petty} dollars${this.boltLeft > 0 ? ' - BOLT: -10 s' : ''}`,
          act: () => this.swingGate(),
        });
      }
      return;
    }

    if (camFar) { this.group.visible = false; this.dynGroup.visible = false; this.setHud(''); return; }
    this.group.visible = true;
    this.dynGroup.visible = false;
    if (this.cooldown > 0) {
      this.setHud(`RIDGE GOAT STAMPEDE - cooling down (${Math.ceil(this.cooldown)} s)`);
      return;
    }
    const nearStart = Math.hypot(p.x - CX, p.z - CZ) < 7;
    this.setHud(this.hoursOpen()
      ? nearStart ? `RIDGE GOAT STAMPEDE - drive the herd through 4 gates, finish pays ${PAY.gig} dollars` : `RIDGE GOATS - stampede start at the pen (${OPEN_H}:00-${CLOSE_H}:00)`
      : `RIDGE GOAT STAMPEDE ${OPEN_H}:00-${CLOSE_H}:00 - the herd rests outside the hours`);
    const inter = (this.game as any).interact;
    if (inter && nearStart && !this.game.player.vehicle) {
      inter.offer({
        id: 'ridge-goat-start', x: CX, y: this.ground(CX, CZ) + 1, z: CZ, r: 7, priority: 4,
        label: this.hoursOpen() ? `Start goat stampede - 4 gates, finish pays ${PAY.gig} dollars` : `Goat stampedes ${OPEN_H}:00-${CLOSE_H}:00`,
        act: () => { if (this.hoursOpen()) this.startStampede(); else this.game.hud.toast('GOATS RESTING', `Stampedes run ${OPEN_H}:00-${CLOSE_H}:00`); },
      });
    }
  }

  dispose() {
    this.disposed = true;
    this.herd?.dispose();
    if (this.wrangler) { this.dynGroup.remove(this.wrangler.object); this.wrangler = null; }
    this.game.gfx.scene.remove(this.group);
    this.game.gfx.scene.remove(this.dynGroup);
    this.group.traverse((o) => { const mm = o as THREE.Mesh; if (mm.isMesh && mm.geometry) mm.geometry.dispose(); });
    for (const g of this.geos) g.dispose();
    this.goatMeshes.length = 0;
    this.gatePivots.length = 0;
    this.ring?.remove();
    this.hud?.remove();
    delete (this.game as any).ridgeGoatStampedeChase;
  }
}

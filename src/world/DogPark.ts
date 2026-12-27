/**
 * S250 — The Off-Leash Dog Park. A fenced 40 x 30 m park on block centre
 * (-205, -287): fetch lawn, agility course (jump, tunnel, slalom poles),
 * pond with drinking trough, wash station, bench row and a treat kiosk.
 * 20 dogs (one InstancedMesh, 6 coats) wander, tail-wag and fetch; 6 owners
 * stroll the park. Kiosk fetch (5 dollars, 4 retrievals pays 50-100), agility
 * gates (hold 1 s each, 100-200), south gate for an adopted companion dog.
 * Open 08:00-20:00. Kit is two merged meshes on two shared materials.
 */
import * as THREE from 'three';
import { mats } from '../render/Mats';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { keyHint, keyHintCap } from '../ui/KeyHint';
import { dress, type Herd } from '../render/AnimalKit';

const CX = -205, CZ = -287, HW = 20, HD = 15, MAX_DIST = 600;
const OPEN = 8, CLOSE = 20;
const FETCH_COST = 5, FETCH_SECS = 180, FETCH_GOAL = 4;
const AGIL_SECS = 180, HOLD_SECS = 1;
const NDOG = 20, NOWN = 6;
const KIOSK: [number, number] = [-205, -274];
const GATE: [number, number] = [-205, -279];
const AGIL_START: [number, number] = [-188, -287];
const GATES: [number, number][] = [[-186, -296], [-192, -288], [-188, -280], [-196, -287]];
const COATS = [0xd8b08a, 0x8a6a4a, 0x3a3a40, 0xe8e0cc, 0xb85a2a, 0x6a7a8a];
const SHIRTS = [0xd83a3a, 0x3a8ad8, 0x3ad86a, 0xd8c83a, 0xb83ad8, 0xe8e8e8];

function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count, c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
const flat = (g: THREE.BufferGeometry) => { const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n; };
// One shared vertex-colour material for every standing part (kit, dogs, owners)
// and one unlit vertex-colour material for glow parts. Two materials in this file.
const MAT_STAND = mats.std({ vertexColors: true, roughness: 0.9 });
const MAT_GLOW = mats.basic({ vertexColors: true });

/** Low-poly dog, +Z forward. Coat from instanceColor; face/eyes stay light/dark. */
function dogGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const body = new THREE.SphereGeometry(0.28, 10, 8); body.scale(0.95, 0.85, 1.55); body.translate(0, 0.42, 0);
  parts.push(tint(flat(body), 0xffffff));
  const head = new THREE.SphereGeometry(0.19, 10, 8); head.translate(0, 0.62, 0.42);
  parts.push(tint(flat(head), 0xf2ead8));
  const snout = new THREE.BoxGeometry(0.14, 0.1, 0.18); snout.translate(0, 0.58, 0.62);
  parts.push(tint(flat(snout), 0xd8c8b0));
  for (const s of [-1, 1]) {
    const ear = new THREE.ConeGeometry(0.07, 0.2, 6); ear.translate(s * 0.12, 0.8, 0.36);
    parts.push(tint(flat(ear), 0xffffff));
    const eye = new THREE.SphereGeometry(0.028, 6, 5); eye.translate(s * 0.08, 0.66, 0.56);
    parts.push(tint(flat(eye), 0x111111));
    for (const zz of [0.22, -0.22]) {
      const leg = new THREE.CylinderGeometry(0.05, 0.045, 0.34, 6); leg.translate(s * 0.14, 0.17, zz);
      parts.push(tint(flat(leg), 0xf0e8d8));
    }
  }
  const tail = new THREE.CylinderGeometry(0.035, 0.05, 0.42, 6); tail.rotateX(-0.9); tail.translate(0, 0.58, -0.48);
  parts.push(tint(flat(tail), 0xffffff));
  return mergeGeometries(parts, false)!;
}

/** Simple person: torso, head, legs. Shirt from instanceColor. */
function ownerGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const torso = new THREE.CapsuleGeometry(0.22, 0.55, 4, 8); torso.translate(0, 1.05, 0);
  parts.push(tint(flat(torso), 0xffffff));
  const head = new THREE.SphereGeometry(0.14, 10, 8); head.translate(0, 1.62, 0);
  parts.push(tint(flat(head), 0xe8c8a0));
  for (const s of [-1, 1]) {
    const leg = new THREE.CylinderGeometry(0.07, 0.06, 0.72, 6); leg.translate(s * 0.11, 0.36, 0);
    parts.push(tint(flat(leg), 0x2a3a5a));
  }
  return mergeGeometries(parts, false)!;
}

export class DogPark implements System {
  readonly position = new THREE.Vector3(CX, 0, CZ);
  private dogs!: THREE.InstancedMesh;
  private owners!: THREE.InstancedMesh;
  private kit: THREE.Mesh | null = null;
  private glowKit: THREE.Mesh | null = null;
  private ball!: THREE.Mesh;
  private hint: HTMLDivElement;
  private shown = false;
  private dogsDirty = false; private ownersDirty = false;
  private ballShown = false;
  private lastHint = ''; private lastHintOpacity = '0';
  private dLx = new Float32Array(NDOG).fill(NaN); private dLz = new Float32Array(NDOG).fill(NaN); private dLyaw = new Float32Array(NDOG).fill(NaN); private dLp = new Float32Array(NDOG).fill(NaN); private dLr = new Float32Array(NDOG).fill(NaN); private dLs = new Float32Array(NDOG).fill(NaN);
  private oLx = new Float32Array(NOWN).fill(NaN); private oLz = new Float32Array(NOWN).fill(NaN); private oLyaw = new Float32Array(NOWN).fill(NaN); private oLb = new Float32Array(NOWN).fill(NaN);
  private disposed = false;
  private x = new Float32Array(NDOG); private z = new Float32Array(NDOG);
  private yaw = new Float32Array(NDOG); private phase = new Float32Array(NDOG);
  private scale = new Float32Array(NDOG); private wait = new Float32Array(NDOG);
  private tx = new Float32Array(NDOG); private tz = new Float32Array(NDOG);
  private speed = new Float32Array(NDOG); private mode = new Uint8Array(NDOG); // 0 idle 1 wander 2 to-ball 3 return 4 carry
  private carrying = -1;
  private ox = new Float32Array(NOWN); private oz = new Float32Array(NOWN);
  private oyaw = new Float32Array(NOWN); private owait = new Float32Array(NOWN);
  private otx = new Float32Array(NOWN); private otz = new Float32Array(NOWN);
  private announced = false; private wasActive = false;
  // fetch session
  private fetching = false; private fetchLeft = 0; private retrievals = 0; private fetchCd = 0;
  private ballActive = false; private ballX = 0; private ballZ = 0; private ballY = 0; private ballVy = 0;
  private ballFromX = 0; private ballFromZ = 0; private ballToX = 0; private ballToZ = 0; private ballT = 0;
  // agility run
  private agility = false; private agilLeft = 0; private agilGate = 0; private agilHold = 0;
  private looseUntil = 0;
  private mat = new THREE.Matrix4(); private quat = new THREE.Quaternion();
  private euler = new THREE.Euler(); private pos = new THREE.Vector3(); private scl = new THREE.Vector3();
  private tmp = new THREE.Color();

  constructor(private game: Game) {
    (game as any).dogPark = this;
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffe9c8;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    const rng = mulberry32(250250);
    const ground = this.ground(CX, CZ);
    this.dogs = new THREE.InstancedMesh(dogGeometry(), MAT_STAND, NDOG);
    this.dogs.name = 'dog-park-dogs'; this.dogs.frustumCulled = false; this.dogs.visible = false;
    this.dogs.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    for (let i = 0; i < NDOG; i++) {
      this.x[i] = CX + (rng() - 0.5) * (HW * 2 - 4); this.z[i] = CZ + (rng() - 0.5) * (HD * 2 - 4);
      this.yaw[i] = rng() * Math.PI * 2; this.phase[i] = rng() * Math.PI * 2;
      this.scale[i] = 0.8 + rng() * 0.45; this.wait[i] = rng() * 4;
      this.tmp.setHex(COATS[Math.floor(rng() * COATS.length)]);
      this.dogs.setColorAt(i, this.tmp);
      this.placeDog(i, 0, 0, ground);
    }
    if (this.dogs.instanceColor) this.dogs.instanceColor.needsUpdate = true;
    game.gfx.scene.add(this.dogs);
    this.herd = dress(this.dogs, 'dog', { owner: this.dogs });
    this.owners = new THREE.InstancedMesh(ownerGeometry(), MAT_STAND, NOWN);
    this.owners.name = 'dog-park-owners'; this.owners.frustumCulled = false; this.owners.visible = false;
    this.owners.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    for (let i = 0; i < NOWN; i++) {
      this.ox[i] = CX + (rng() - 0.5) * 30; this.oz[i] = CZ + (rng() - 0.5) * 24;
      this.otx[i] = this.ox[i]; this.otz[i] = this.oz[i];
      this.oyaw[i] = rng() * Math.PI * 2; this.owait[i] = rng() * 4;
      this.tmp.setHex(SHIRTS[i % SHIRTS.length]);
      this.owners.setColorAt(i, this.tmp);
      this.placeOwner(i, 0, ground);
    }
    if (this.owners.instanceColor) this.owners.instanceColor.needsUpdate = true;
    game.gfx.scene.add(this.owners);
    this.ball = new THREE.Mesh(tint(flat(new THREE.SphereGeometry(0.16, 10, 8)), 0xffd23e), MAT_GLOW);
    this.ball.name = 'dog-park-ball'; this.ball.visible = false;
    game.gfx.scene.add(this.ball);
    this.buildKit(ground);
  }

  private ground(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* flat fallback */ }
    return 0.18;
  }
  private inPark(x: number, z: number): boolean { return x > CX - HW && x < CX + HW && z > CZ - HD && z < CZ + HD; }
  private clampPark(x: number, z: number): [number, number] {
    return [THREE.MathUtils.clamp(x, CX - HW + 1.2, CX + HW - 1.2), THREE.MathUtils.clamp(z, CZ - HD + 1.2, CZ + HD - 1.2)];
  }

  private buildKit(gy: number) {
    const parts: THREE.BufferGeometry[] = [];
    const glowParts: THREE.BufferGeometry[] = [];
    const push = (g: THREE.BufferGeometry, hex: number) => parts.push(tint(flat(g), hex));
    const pushGlow = (g: THREE.BufferGeometry, hex: number) => glowParts.push(tint(flat(g), hex));
    // grass slab + sand agility strip + fetch lawn patches
    const slab = new THREE.BoxGeometry(HW * 2, 0.3, HD * 2); slab.translate(CX, gy - 0.15, CZ); push(slab, 0x4a8a3a);
    const strip = new THREE.BoxGeometry(20, 0.06, 12); strip.translate(CX + 8, gy + 0.02, CZ); push(strip, 0xd9c68a);
    const lawn = new THREE.BoxGeometry(16, 0.05, 12); lawn.translate(CX - 9, gy + 0.02, CZ - 3); push(lawn, 0x5aa844);
    // fence: posts + rails on all four sides, gap at south gate
    for (let fx = CX - HW; fx <= CX + HW + 0.1; fx += 4) {
      for (const fz of [CZ - HD, CZ + HD]) {
        if (fz > CZ && Math.abs(fx - CX) < 2.4) continue; // gate gap
        const p = new THREE.BoxGeometry(0.18, 1.1, 0.18); p.translate(fx, gy + 0.55, fz); push(p, 0x7a5a38);
      }
    }
    for (let fz = CZ - HD; fz <= CZ + HD + 0.1; fz += 4) {
      for (const fx of [CX - HW, CX + HW]) {
        const p = new THREE.BoxGeometry(0.18, 1.1, 0.18); p.translate(fx, gy + 0.55, fz); push(p, 0x7a5a38);
      }
    }
    for (const [x, z, w, d] of [[CX, CZ - HD, HW * 2, 0.12], [CX, CZ + HD, HW * 2, 0.12], [CX - HW, CZ, 0.12, HD * 2], [CX + HW, CZ, 0.12, HD * 2]] as [number, number, number, number][]) {
      const r = new THREE.BoxGeometry(w, 0.1, d); r.translate(x, gy + 0.95, z); push(r, 0x9a7a4a);
    }
    // pond (north-east) + drinking trough
    const pond = new THREE.CylinderGeometry(3.2, 3.2, 0.12, 20); pond.translate(CX + 13, gy + 0.05, CZ - 9); push(pond, 0x2a7ab8);
    const trough = new THREE.BoxGeometry(1.4, 0.45, 0.6); trough.translate(CX + 8, gy + 0.22, CZ - 6); push(trough, 0x8a6a44);
    // agility: jump bar, tunnel hoop, slalom poles, start mat
    const jump = new THREE.BoxGeometry(2.4, 0.08, 0.3); jump.translate(GATES[0][0], gy + 0.6, GATES[0][1]); pushGlow(jump, 0xffd23e);
    for (const s of [-1, 1]) { const leg = new THREE.BoxGeometry(0.15, 0.6, 0.15); leg.translate(GATES[0][0] + s * 1.1, gy + 0.3, GATES[0][1]); push(leg, 0x5a4632); }
    const ring = new THREE.TorusGeometry(0.85, 0.09, 8, 20); ring.translate(GATES[1][0], gy + 0.85, GATES[1][1]); push(ring, 0xd83a3a);
    for (let k = 0; k < 5; k++) { const pole = new THREE.CylinderGeometry(0.09, 0.09, 1.1, 8); pole.translate(GATES[2][0] - 1.6 + k * 0.8, gy + 0.55, GATES[2][1]); push(pole, k % 2 ? 0xf2f0e6 : 0xd83a3a); }
    const mat = new THREE.BoxGeometry(2.4, 0.06, 2.4); mat.translate(AGIL_START[0], gy + 0.03, AGIL_START[1]); push(mat, 0x3ad86a);
    for (const [gx, gz] of GATES) { const flag = new THREE.ConeGeometry(0.35, 0.5, 8); flag.translate(gx, gy + 1.35, gz); pushGlow(flag, 0xffd23e); }
    // wash station: post + hose drum + tub
    const wpost = new THREE.CylinderGeometry(0.12, 0.12, 1.6, 8); wpost.translate(CX - 14, gy + 0.8, CZ + 8); push(wpost, 0x6a7a8a);
    const tub = new THREE.CylinderGeometry(0.6, 0.5, 0.5, 12); tub.translate(CX - 12.5, gy + 0.25, CZ + 8); push(tub, 0x3a6ab8);
    // bench row (south)
    for (const bx of [CX - 12, CX - 6, CX + 6, CX + 12]) {
      const seat = new THREE.BoxGeometry(2.2, 0.12, 0.6); seat.translate(bx, gy + 0.5, CZ + 12); push(seat, 0x8a6a44);
      for (const s of [-0.9, 0.9]) { const leg = new THREE.BoxGeometry(0.15, 0.5, 0.5); leg.translate(bx + s, gy + 0.25, CZ + 12); push(leg, 0x4a3a2a); }
    }
    // kiosk: counter, roof, sign
    const counter = new THREE.BoxGeometry(3.4, 1.0, 1.2); counter.translate(KIOSK[0], gy + 0.5, KIOSK[1]); push(counter, 0xb8d8e8);
    const roof = new THREE.BoxGeometry(4.2, 0.15, 2.2); roof.translate(KIOSK[0], gy + 2.4, KIOSK[1]); push(roof, 0xd83a3a);
    for (const s of [-1.8, 1.8]) { const post = new THREE.BoxGeometry(0.15, 2.4, 0.15); post.translate(KIOSK[0] + s, gy + 1.2, KIOSK[1] - 0.8); push(post, 0x6a4a2a); }
    const sign = new THREE.BoxGeometry(3.2, 0.6, 0.1); sign.translate(KIOSK[0], gy + 2.9, KIOSK[1]); pushGlow(sign, 0xffd23e);
    // floodlight poles (north corners)
    for (const fx of [CX - HW + 1, CX + HW - 1]) {
      const pole = new THREE.CylinderGeometry(0.12, 0.16, 5, 8); pole.translate(fx, gy + 2.5, CZ - HD + 1); push(pole, 0x8a8a8e);
      const head = new THREE.BoxGeometry(0.8, 0.25, 0.3); head.translate(fx, gy + 5.1, CZ - HD + 1.2); pushGlow(head, 0xffe9a0);
    }
    const finish = (list: THREE.BufferGeometry[], mat: THREE.Material, name: string) => {
      const merged = mergeGeometries(list, false);
      list.forEach((g) => g.dispose());
      if (!merged) return null;
      const mesh = new THREE.Mesh(merged, mat);
      mesh.name = name; mesh.frustumCulled = false; mesh.visible = false;
      this.game.gfx.scene.add(mesh);
      return mesh;
    };
    this.kit = finish(parts, MAT_STAND, 'dog-park-kit');
    this.glowKit = finish(glowParts, MAT_GLOW, 'dog-park-glow');
  }

  private setBallVisible(v: boolean) {
    if (this.ballShown !== v) { this.ballShown = v; this.ball.visible = v; }
  }
  private setHint(s: string) {
    const op = s ? '1' : '0';
    if (s === this.lastHint && op === this.lastHintOpacity) return;
    this.lastHint = s; this.lastHintOpacity = op;
    this.hint.textContent = s; this.hint.style.opacity = op;
  }
  private setShown(v: boolean) {
    if (this.shown === v) return;
    this.shown = v;
    this.dogs.visible = this.owners.visible = v;
    if (this.kit) this.kit.visible = v;
    if (this.glowKit) this.glowKit.visible = v;
    if (!v) { this.setBallVisible(false); this.setHint(''); }
  }

  private placeDog(i: number, pitch: number, roll: number, gy: number) {
    if (this.dLx[i] === this.x[i] && this.dLz[i] === this.z[i] && this.dLyaw[i] === this.yaw[i]
      && this.dLp[i] === pitch && this.dLr[i] === roll && this.dLs[i] === this.scale[i]) return;
    this.dLx[i] = this.x[i]; this.dLz[i] = this.z[i]; this.dLyaw[i] = this.yaw[i];
    this.dLp[i] = pitch; this.dLr[i] = roll; this.dLs[i] = this.scale[i];
    this.euler.set(pitch, this.yaw[i], roll, 'YXZ'); this.quat.setFromEuler(this.euler);
    this.pos.set(this.x[i], gy + 0.02, this.z[i]); this.scl.setScalar(this.scale[i]);
    this.mat.compose(this.pos, this.quat, this.scl); this.dogs.setMatrixAt(i, this.mat);
    this.dogsDirty = true;
  }
  private placeOwner(i: number, bob: number, gy: number) {
    if (this.oLx[i] === this.ox[i] && this.oLz[i] === this.oz[i] && this.oLyaw[i] === this.oyaw[i] && this.oLb[i] === bob) return;
    this.oLx[i] = this.ox[i]; this.oLz[i] = this.oz[i]; this.oLyaw[i] = this.oyaw[i]; this.oLb[i] = bob;
    this.euler.set(0, this.oyaw[i], 0, 'YXZ'); this.quat.setFromEuler(this.euler);
    this.pos.set(this.ox[i], gy + bob, this.oz[i]); this.scl.setScalar(1);
    this.mat.compose(this.pos, this.quat, this.scl); this.owners.setMatrixAt(i, this.mat);
    this.ownersDirty = true;
  }
  private steerDog(i: number, dt: number, speed: number): boolean {
    const dx = this.tx[i] - this.x[i], dz = this.tz[i] - this.z[i], d = Math.hypot(dx, dz);
    if (d < 0.4) return true;
    const step = Math.min(d, speed * dt);
    this.x[i] += (dx / d) * step; this.z[i] += (dz / d) * step;
    const want = Math.atan2(dx, dz); let dy = want - this.yaw[i]; dy = Math.atan2(Math.sin(dy), Math.cos(dy));
    this.yaw[i] += dy * Math.min(1, 8 * dt);
    return false;
  }
  private pickWander(i: number) {
    const [x, z] = this.clampPark(this.x[i] + (Math.random() - 0.5) * 26, this.z[i] + (Math.random() - 0.5) * 20);
    this.tx[i] = x; this.tz[i] = z; this.speed[i] = 1.4 + Math.random() * 1.4; this.mode[i] = 1;
  }
  private barkAt(x: number, z: number, text = 'WOOF!') {
    this.game.bus.emit('bark', { text, position: new THREE.Vector3(x, this.ground(x, z) + 0.8, z), kind: 'dog' });
  }
  private adopted(): boolean { try { const d = (this.game as any).dog?.debug?.(); return !!d && d.adopted === true; } catch { return false; } }

  private herd: Herd | null = null;
  dispose() {
    if (this.disposed) return; this.disposed = true; this.herd?.dispose();
    this.hint.remove();
    delete (this.game as any).dogPark;
    this.game.gfx.scene.remove(this.dogs, this.owners, this.ball);
    if (this.kit) this.game.gfx.scene.remove(this.kit);
    if (this.glowKit) this.game.gfx.scene.remove(this.glowKit);
    this.dogs.geometry.dispose(); this.owners.geometry.dispose(); this.ball.geometry.dispose();
    if (this.kit) this.kit.geometry.dispose();
    if (this.glowKit) this.glowKit.geometry.dispose();
  }

  debug() {
    return {
      active: this.wasActive, visible: this.dogs.visible, dogs: NDOG, owners: NOWN,
      fetching: this.fetching, retrievals: this.retrievals, fetchLeft: +this.fetchLeft.toFixed(1),
      agility: this.agility, agilityGate: this.agilGate, agilityLeft: +this.agilLeft.toFixed(1),
      loose: this.game.time < this.looseUntil, adopted: this.adopted(),
      tod: +this.game.gfx.timeOfDay.toFixed(2),
    };
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    if ((cam.x - CX) * (cam.x - CX) + (cam.z - CZ) * (cam.z - CZ) > 300 * 300) return;
    if (dt <= 0) return;
    const g = this.game, p = g.player.position, t = g.time;
    const tod = g.gfx.timeOfDay, open = tod >= OPEN && tod < CLOSE;
    const dist = Math.hypot(p.x - CX, p.z - CZ);
    const show = open && dist <= MAX_DIST;
    this.setShown(show);
    if (!show) { if (this.fetching || this.agility) { this.fetching = false; this.agility = false; } return; }
    this.wasActive = true;
    if (!this.announced) { this.announced = true; g.bus.emit('toast', { big: 'OFF-LEASH DOG PARK', small: `Kiosk fetch sessions and the agility course — ${keyHint()}` }); }
    const gy = this.ground(CX, CZ);
    this.fetchCd = Math.max(0, this.fetchCd - dt);

    // --- fetch ball flight ---
    if (this.ballActive) {
      this.ballT += dt * 1.6;
      if (this.ballT >= 1) {
        this.ballActive = false; this.ballX = this.ballToX; this.ballZ = this.ballToZ; this.ballY = gy + 0.16;
        this.ball.position.set(this.ballX, this.ballY, this.ballZ);
        // nearest idle dog retrieves
        let best = -1, bd = 1e9;
        for (let i = 0; i < NDOG; i++) if (this.mode[i] === 0 || this.mode[i] === 1) {
          const d = Math.hypot(this.x[i] - this.ballX, this.z[i] - this.ballZ);
          if (d < bd) { bd = d; best = i; }
        }
        if (best >= 0) { this.mode[best] = 2; this.tx[best] = this.ballX; this.tz[best] = this.ballZ; this.speed[best] = 4.5; this.carrying = best; }
        this.barkAt(this.ballX, this.ballZ, 'GRR!');
      } else {
        const k = this.ballT;
        this.ballX = this.ballFromX + (this.ballToX - this.ballFromX) * k;
        this.ballZ = this.ballFromZ + (this.ballToZ - this.ballFromZ) * k;
        this.ballY = gy + 0.3 + Math.sin(Math.PI * k) * 2.2;
        this.ball.position.set(this.ballX, this.ballY, this.ballZ);
      }
      this.setBallVisible(true);
    } else if (this.carrying < 0 && !this.fetching) this.setBallVisible(false);

    // --- fetch session timer ---
    if (this.fetching) {
      this.fetchLeft -= dt;
      if (this.fetchLeft <= 0) {
        this.fetching = false;
        if (this.retrievals >= FETCH_GOAL) {
          const pay = 50 + Math.floor(Math.random() * 51);
          g.bus.emit('cash', { amount: pay, reason: 'dog park fetch' });
          g.bus.emit('toast', { big: 'FETCH CHAMPION', small: `${FETCH_GOAL} retrievals — +${pay} dollars` });
        } else g.bus.emit('toast', { big: 'FETCH OVER', small: `${this.retrievals} of ${FETCH_GOAL} retrievals — try again` });
      }
    }
    // --- agility timer ---
    if (this.agility) {
      this.agilLeft -= dt;
      if (this.agilLeft <= 0) { this.agility = false; g.bus.emit('toast', { big: 'AGILITY TIME UP', small: `Reached gate ${this.agilGate} of ${GATES.length}` }); }
    }

    // --- interactions (on foot) ---
    let action = '';
    const onFoot = !g.player.vehicle;
    const nearKiosk = onFoot && Math.hypot(p.x - KIOSK[0], p.z - KIOSK[1]) < 3.2;
    const nearGate = onFoot && Math.hypot(p.x - GATE[0], p.z - GATE[1]) < 3.2;
    const nearStart = onFoot && Math.hypot(p.x - AGIL_START[0], p.z - AGIL_START[1]) < 3.2;
    if (this.fetching && onFoot) action = `${keyHint()} — Throw the ball`;
    else if (this.agility && onFoot) {
      const [gx, gz] = GATES[this.agilGate];
      action = Math.hypot(p.x - gx, p.z - gz) < 2.6 ? `${keyHintCap('E', true)} — Gate ${this.agilGate + 1} · ${this.agilHold.toFixed(1)}/${HOLD_SECS}s` : `Agility: go to gate ${this.agilGate + 1} of ${GATES.length} · ${Math.ceil(this.agilLeft)}s left`;
    }     else if (nearStart) action = `${keyHint()} — Agility run · ${AGIL_SECS}s, ${GATES.length} gates`;
    else if (nearKiosk) action = this.fetchCd > 0 ? `Fetch session cooling down · ${Math.ceil(this.fetchCd)}s` : `${keyHint()} — Fetch session · ${FETCH_COST} dollars, ${FETCH_GOAL} retrievals`;
    else if (nearGate) action = this.adopted() ? `${keyHint()} — Let your companion dog loose` : 'The gate is open — fetch sessions at the kiosk';
    this.setHint(action);

    if (onFoot && g.input.pressed('KeyE')) {
      if (this.fetching) {
        // throw the ball 12 m ahead of the player
        const fx = Math.sin(g.player.facing), fz = Math.cos(g.player.facing);
        this.ballFromX = p.x; this.ballFromZ = p.z;
        const [tx2, tz2] = this.clampPark(p.x + fx * 12, p.z + fz * 12);
        this.ballToX = tx2; this.ballToZ = tz2; this.ballT = 0; this.ballActive = true;
        this.barkAt(p.x, p.z, 'FETCH!');
      } else if (this.agility) {
        const [gx, gz] = GATES[this.agilGate];
        if (Math.hypot(p.x - gx, p.z - gz) < 2.6) { /* hold handled below */ }
      } else if (nearStart) {
        this.agility = true; this.agilGate = 0; this.agilHold = 0; this.agilLeft = AGIL_SECS;
        g.bus.emit('toast', { big: 'AGILITY RUN', small: `Thread ${GATES.length} gates in order — ${keyHint('E', true)} at each` });
      } else if (nearKiosk && this.fetchCd <= 0) {
        if (g.player.cash < FETCH_COST) g.bus.emit('toast', { big: 'TREAT KIOSK', small: `A fetch session costs ${FETCH_COST} dollars` });
        else {
          g.bus.emit('cash', { amount: -FETCH_COST, reason: 'dog park fetch session' });
          this.fetching = true; this.fetchLeft = FETCH_SECS; this.retrievals = 0; this.fetchCd = 10;
          g.bus.emit('toast', { big: 'FETCH!', small: `${keyHintCap()} to throw — ${FETCH_GOAL} retrievals in ${FETCH_SECS}s` });
        }
      } else if (nearGate && this.adopted()) {
        this.looseUntil = t + 300;
        g.bus.emit('toast', { big: 'OFF LEASH', small: 'Your companion dog runs free in the park for 5 minutes' });
      }
    }
    // agility hold-E
    if (this.agility && onFoot) {
      const [gx, gz] = GATES[this.agilGate];
      if (Math.hypot(p.x - gx, p.z - gz) < 2.6 && g.input.down('KeyE')) {
        this.agilHold += dt;
        if (this.agilHold >= HOLD_SECS) {
          this.agilHold = 0; this.agilGate++;
          if (this.agilGate >= GATES.length) {
            this.agility = false;
            const pay = 100 + Math.floor(Math.random() * 101);
            g.bus.emit('cash', { amount: pay, reason: 'dog park agility' });
            g.bus.emit('toast', { big: 'AGILITY COMPLETE', small: `All ${GATES.length} gates — +${pay} dollars` });
          } else g.bus.emit('toast', { big: `GATE ${this.agilGate} CLEAR`, small: `Next: gate ${this.agilGate + 1}` });
        }
      } else this.agilHold = Math.max(0, this.agilHold - dt * 2);
    }

    // --- dogs ---
    for (let i = 0; i < NDOG; i++) {
      if (this.mode[i] === 2) { // to the ball
        if (this.steerDog(i, dt, this.speed[i])) {
          this.mode[i] = 3; // return with ball: head for the player
          this.speed[i] = 4.2;
        }
        this.placeDog(i, Math.abs(Math.sin(t * 9 + this.phase[i])) * 0.1, Math.sin(t * 6 + this.phase[i]) * 0.08, gy);
        continue;
      }
      if (this.mode[i] === 3) { // return to player
        this.tx[i] = p.x + (Math.random() < 0.02 ? (Math.random() - 0.5) : 0);
        this.tz[i] = p.z + (Math.random() < 0.02 ? (Math.random() - 0.5) : 0);
        this.steerDog(i, dt, this.speed[i]);
        if (Math.hypot(p.x - this.x[i], p.z - this.z[i]) < 2.2) {
          this.mode[i] = 0; this.wait[i] = 2 + Math.random() * 3;
          if (this.fetching) {
            this.retrievals++;
            this.setBallVisible(false); this.carrying = -1;
            g.bus.emit('toast', { big: 'RETRIEVED', small: `${this.retrievals} of ${FETCH_GOAL} — ${keyHint()} to throw again` });
            if (this.retrievals >= FETCH_GOAL) {
              this.fetching = false;
              const pay = 50 + Math.floor(Math.random() * 51);
              g.bus.emit('cash', { amount: pay, reason: 'dog park fetch' });
              g.bus.emit('toast', { big: 'FETCH CHAMPION', small: `${FETCH_GOAL} retrievals — +${pay} dollars` });
            }
          }
        }
        this.placeDog(i, Math.abs(Math.sin(t * 9 + this.phase[i])) * 0.1, Math.sin(t * 6 + this.phase[i]) * 0.08, gy);
        continue;
      }
      if (this.mode[i] === 0) {
        this.wait[i] -= dt;
        if (this.wait[i] <= 0) this.pickWander(i);
        // tail-wag idle: quick roll flick
        this.placeDog(i, Math.sin(t * 1.6 + this.phase[i]) > 0.94 ? -0.2 : 0, Math.sin(t * 5 + this.phase[i]) * 0.14, gy);
        continue;
      }
      if (this.steerDog(i, dt, this.speed[i])) { this.mode[i] = 0; this.wait[i] = 2 + Math.random() * 5; }
      this.placeDog(i, Math.abs(Math.sin(t * 8 + this.phase[i])) * 0.07, Math.sin(t * 5 + this.phase[i]) * 0.06, gy);
    }
    if (this.dogsDirty) { this.dogsDirty = false; this.dogs.instanceMatrix.needsUpdate = true; }
    // --- owners ---
    for (let i = 0; i < NOWN; i++) {
      if (this.owait[i] > 0) {
        this.owait[i] -= dt;
        this.placeOwner(i, 0, gy);
        continue;
      }
      const dx = this.otx[i] - this.ox[i], dz = this.otz[i] - this.oz[i], d = Math.hypot(dx, dz);
      if (d < 0.5) {
        this.owait[i] = 3 + Math.random() * 6;
        const [x, z] = this.clampPark(this.ox[i] + (Math.random() - 0.5) * 30, this.oz[i] + (Math.random() - 0.5) * 22);
        this.otx[i] = x; this.otz[i] = z;
        this.placeOwner(i, 0, gy);
        continue;
      }
      const step = Math.min(d, 1.3 * dt);
      this.ox[i] += (dx / d) * step; this.oz[i] += (dz / d) * step;
      const want = Math.atan2(dx, dz); let dy = want - this.oyaw[i]; dy = Math.atan2(Math.sin(dy), Math.cos(dy));
      this.oyaw[i] += dy * Math.min(1, 5 * dt);
      this.placeOwner(i, Math.abs(Math.sin(t * 6 + i)) * 0.03, gy);
    }
    if (this.ownersDirty) { this.ownersDirty = false; this.owners.instanceMatrix.needsUpdate = true; }
    if (this.carrying >= 0 && this.mode[this.carrying] === 3) {
      // ball rides in the fetching dog's mouth (visual: ball at dog head)
      this.ball.position.set(this.x[this.carrying], gy + 0.62, this.z[this.carrying]);
      this.setBallVisible(true);
    }
    this.position.set(p.x, gy, p.z);
  }
}

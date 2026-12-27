/**
 * Puffin Cliffs — west cliffs of Isla Fortuna at (-700, 1760), ground from
 * city.heightAt. 80 instanced puffins in 24 burrows on the dry ledge, 12
 * gannets overhead, a timber ranger hide at (-688, 1752) with a tin roof,
 * burrow-rack front and PUFFINS sign, plus a parked ranger car on its track.
 * The Glow Guide: a lost chick only follows while its burrow lamp glows
 * (8 s glow, 6 s dark on a 14 s cycle). Guide it on the glow with a hold
 * offer; guiding in the dark costs a 10 s lockout. 3 glow guides pay PAY.job.
 * The 3-still-puffin count (180 s, 06:00-20:00) and the hide kettle remain.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from '../systems/Bank';

const CX = -700, CZ = 1760, FAR = 300, START = 6, END = 20;
const N = 80, BURROWS = 24, GANNETS = 12;
const HIDE: [number, number] = [-688, 1752];
const KETTLE: [number, number] = [-687.1, 1749.4];
const COUNT_SECS = 180, KETTLE_COST = 5, KETTLE_HEAL = 15, KETTLE_CD = 30;
const GLOW_ON = 8, GLOW_CYCLE = 14, DARK_COST = 10;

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
  const n = g.attributes.position.count, c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
const flat = (g: THREE.BufferGeometry) => { const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n; };
function box(w: number, h: number, d: number, x: number, y: number, z: number, hex: number, ry = 0, rz = 0): THREE.BufferGeometry {
  const g = new THREE.BoxGeometry(w, h, d); if (ry) g.rotateY(ry); if (rz) g.rotateZ(rz); g.translate(x, y, z);
  return tint(flat(g), hex);
}
function cyl(rt: number, rb: number, h: number, seg: number, x: number, y: number, z: number, hex: number, rx = 0, rz = 0): THREE.BufferGeometry {
  const g = new THREE.CylinderGeometry(rt, rb, h, seg); if (rx) g.rotateX(rx); if (rz) g.rotateZ(rz); g.translate(x, y, z);
  return tint(flat(g), hex);
}
function cone(r: number, h: number, seg: number, x: number, y: number, z: number, hex: number, ry = 0): THREE.BufferGeometry {
  const g = new THREE.ConeGeometry(r, h, seg); if (ry) g.rotateY(ry); g.translate(x, y, z);
  return tint(flat(g), hex);
}
function puffinGeometry(): THREE.BufferGeometry {
  const p: THREE.BufferGeometry[] = [];
  const body = new THREE.SphereGeometry(0.26, 12, 10); body.scale(0.9, 1.15, 1.1); body.translate(0, 0.34, 0);
  p.push(tint(flat(body), 0x1c1f26));
  const breast = new THREE.SphereGeometry(0.2, 12, 10); breast.scale(0.8, 1.05, 0.8); breast.translate(0, 0.33, 0.09);
  p.push(tint(flat(breast), 0xf4f2ea));
  const head = new THREE.SphereGeometry(0.17, 11, 9); head.translate(0, 0.62, 0.02);
  p.push(tint(flat(head), 0x20242e));
  const face = new THREE.SphereGeometry(0.13, 10, 8); face.scale(1.05, 0.95, 0.6); face.translate(0, 0.62, 0.12);
  p.push(tint(flat(face), 0xf6f2e8));
  const beak = new THREE.ConeGeometry(0.055, 0.22, 7); beak.rotateX(Math.PI / 2); beak.translate(0, 0.6, 0.3);
  p.push(tint(flat(beak), 0xf08a2e));
  for (const s of [-1, 1]) {
    const eye = new THREE.SphereGeometry(0.026, 6, 5); eye.translate(s * 0.08, 0.68, 0.2);
    p.push(tint(flat(eye), 0x111111));
    const foot = new THREE.BoxGeometry(0.12, 0.04, 0.2); foot.translate(s * 0.1, 0.02, 0.06);
    p.push(tint(flat(foot), 0xe86a1e));
  }
  const tail = new THREE.ConeGeometry(0.09, 0.26, 6); tail.rotateX(-Math.PI / 2.2); tail.translate(0, 0.44, -0.3);
  p.push(tint(flat(tail), 0x1c1f26));
  return mergeGeometries(p, false)!;
}
function gannetGeometry(): THREE.BufferGeometry {
  const p: THREE.BufferGeometry[] = [];
  const body = new THREE.SphereGeometry(0.3, 12, 9); body.scale(0.7, 0.6, 1.5);
  p.push(tint(flat(body), 0xf2f0e8));
  const head = new THREE.SphereGeometry(0.16, 10, 8); head.translate(0, 0.08, 0.42);
  p.push(tint(flat(head), 0xf6f4ec));
  const beak = new THREE.ConeGeometry(0.05, 0.42, 7); beak.rotateX(Math.PI / 2); beak.translate(0, 0.06, 0.72);
  p.push(tint(flat(beak), 0xe8a020));
  for (const s of [-1, 1]) {
    const wing = new THREE.BoxGeometry(1.15, 0.05, 0.42); wing.translate(s * 0.62, 0.08, -0.05);
    p.push(tint(flat(wing), 0xeae8de));
    const tip = new THREE.BoxGeometry(0.42, 0.05, 0.4); tip.translate(s * 1.32, 0.08, -0.05);
    p.push(tint(flat(tip), 0x6a7078));
    const leg = new THREE.CylinderGeometry(0.02, 0.02, 0.2, 5); leg.translate(s * 0.08, -0.3, 0);
    p.push(tint(flat(leg), 0xe86a1e));
  }
  return mergeGeometries(p, false)!;
}

export class PuffinCliffs implements System {
  static anchor = { x: CX, z: CZ, r: 60 };
  private group = new THREE.Group();
  private mesh!: THREE.InstancedMesh;
  private gannets!: THREE.InstancedMesh;
  private lampHeads!: THREE.InstancedMesh;
  // Exactly three materials in this file: one shared vertex-colour material for every standing
  // part (puffins, gannets and the merged kit), one glow material for every lamp, one for the sign.
  private standingMat = mats.std({ vertexColors: true, roughness: 0.8, flatShading: true });
  private lampMat = mats.unique({ color: 0x332211, emissive: 0xffc86a, emissiveIntensity: 1.5, roughness: 0.5 });
  private signMat = mats.unique({ color: 0x2a1a10, emissive: 0xff9a2a, emissiveIntensity: 0.7, roughness: 0.6 });
  private ring!: InstHandle;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private car: ReturnType<Game['spawnVehicle']> | null = null;
  private x = new Float32Array(N); private z = new Float32Array(N);
  private homeX = new Float32Array(N); private homeZ = new Float32Array(N);
  private tx = new Float32Array(N); private tz = new Float32Array(N);
  private yaw = new Float32Array(N); private phase = new Float32Array(N);
  private scale = new Float32Array(N); private wait = new Float32Array(N);
  private speed = new Float32Array(N); private moving = new Uint8Array(N);
  private stillT = new Float32Array(N);
  private gx = new Float32Array(GANNETS); private gz = new Float32Array(GANNETS);
  private gr = new Float32Array(GANNETS); private gspeed = new Float32Array(GANNETS);
  private galt = new Float32Array(GANNETS); private gphase = new Float32Array(GANNETS);
  private burrowX = new Float32Array(BURROWS); private burrowZ = new Float32Array(BURROWS);
  private counting = false; private countTime = 0; private counted = 0; private target = -1;
  private lostChick = -1; private lostUntil = 0; private nextLost = 0;
  private glowGuides = 0; private darkUntil = 0; private rescues = 0;
  private kettleCd = 0; private countsDone = 0; private wasActive = false; private announced = false;
  private mat = new THREE.Matrix4(); private quat = new THREE.Quaternion();
  private euler = new THREE.Euler(); private pos = new THREE.Vector3(); private scl = new THREE.Vector3();
  private tmp = new THREE.Color();
  private placedP = new Uint8Array(N); private lastPx = new Float32Array(N); private lastPz = new Float32Array(N); private lastPyaw = new Float32Array(N);
  private placedG = new Uint8Array(GANNETS); private lastGphase = new Float32Array(GANNETS);
  private pDirty = false; private gDirty = false; private lampDirty = false; private lastLampI = -1;

  constructor(private game: Game) {
    (game as any).puffins = this;
    this.group.name = 'puffin-cliffs';
    this.game.gfx.scene.add(this.group);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    try { game.hud.region('bc').appendChild(this.hud); } catch { document.body.appendChild(this.hud); }
    this.nextLost = game.time + 12;

    const rng = mulberry32(159159);
    for (let b = 0; b < BURROWS; b++) {
      const a = rng() * Math.PI * 2, r = 4 + rng() * 26;
      this.burrowX[b] = CX + Math.cos(a) * r; this.burrowZ[b] = CZ + Math.sin(a) * r * 0.7;
    }
    this.mesh = new THREE.InstancedMesh(puffinGeometry(), this.standingMat, N);
    this.mesh.name = 'fortuna-puffins'; this.mesh.frustumCulled = false; this.mesh.visible = false;
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    for (let i = 0; i < N; i++) {
      const chick = i === N - 1, bur = i % BURROWS;
      const ang = rng() * Math.PI * 2, r = 0.6 + rng() * 3.4;
      this.homeX[i] = this.burrowX[bur] + Math.cos(ang) * r; this.homeZ[i] = this.burrowZ[bur] + Math.sin(ang) * r * 0.8;
      this.x[i] = this.homeX[i]; this.z[i] = this.homeZ[i]; this.tx[i] = this.homeX[i]; this.tz[i] = this.homeZ[i];
      this.yaw[i] = rng() * Math.PI * 2; this.phase[i] = rng() * Math.PI * 2;
      this.scale[i] = chick ? 0.55 : 0.85 + rng() * 0.3;
      this.wait[i] = rng() * 4; this.speed[i] = chick ? 0.8 : 1.0 + rng() * 0.4;
      this.tmp.setHSL(0.6, 0.12, 0.5 + rng() * 0.12); this.mesh.setColorAt(i, this.tmp);
      this.place(i, 0);
    }
    if (this.mesh.instanceColor) this.mesh.instanceColor.needsUpdate = true;
    this.group.add(this.mesh);
    if (this.pDirty) { this.mesh.instanceMatrix.needsUpdate = true; this.pDirty = false; }

    // One InstancedMesh for every lamp head, created BEFORE any placeG() call:
    // placeG writes gannet lamps into it, so it must exist first or the first frame crashes.
    this.lampHeads = new THREE.InstancedMesh(new THREE.SphereGeometry(0.16, 8, 6), this.lampMat, BURROWS + GANNETS);
    this.lampHeads.name = 'puffin-lamps'; this.lampHeads.frustumCulled = false;
    this.lampHeads.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    for (let b = 0; b < BURROWS; b++) {
      this.pos.set(this.burrowX[b] + 0.9, this.groundY(this.burrowX[b], this.burrowZ[b]) + 1.25, this.burrowZ[b]);
      this.scl.setScalar(1); this.quat.identity(); this.mat.compose(this.pos, this.quat, this.scl);
      this.lampHeads.setMatrixAt(b, this.mat);
    }
    this.lampHeads.instanceMatrix.needsUpdate = true;
    this.group.add(this.lampHeads);

    this.gannets = new THREE.InstancedMesh(gannetGeometry(), this.standingMat, GANNETS);
    this.gannets.name = 'fortuna-gannets'; this.gannets.frustumCulled = false; this.gannets.visible = false;
    this.gannets.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    for (let i = 0; i < GANNETS; i++) {
      this.gr[i] = 18 + rng() * 42; this.gspeed[i] = (0.12 + rng() * 0.1) * (i % 2 ? 1 : -1);
      this.galt[i] = 14 + rng() * 14; this.gphase[i] = rng() * Math.PI * 2;
      this.tmp.setHSL(0.1, 0.05, 0.88 + rng() * 0.08); this.gannets.setColorAt(i, this.tmp);
      this.placeG(i, 0);
    }
    if (this.gannets.instanceColor) this.gannets.instanceColor.needsUpdate = true;
    this.group.add(this.gannets);
    if (this.gDirty) { this.gannets.instanceMatrix.needsUpdate = true; this.gDirty = false; }
    if (this.lampDirty) { this.lampHeads.instanceMatrix.needsUpdate = true; this.lampDirty = false; }

    this.buildKit();
    this.ring = inst.add('ring', { x: CX, y: 0.2, z: CZ, scale: 2, color: 0xffd45a, owner: this.group });
    this.ring.setVisible(false);

    const carX = HIDE[0] + 5.5, carZ = HIDE[1] - 3.5;
    this.car = this.game.spawnVehicle('sedan', new THREE.Vector3(carX, this.groundY(carX, carZ) + 0.9, carZ), -0.6, 0x2f6a3a);
    this.car.input.handbrake = true;
  }

  busy(): boolean { return this.counting || this.lostChick >= 0; }
  debug() {
    return {
      active: this.wasActive, visible: this.mesh.visible, puffins: N, gannets: GANNETS, burrows: BURROWS,
      counting: this.counting, counted: this.counted, target: this.target,
      lostChick: this.lostChick >= 0, glow: this.isGlow(), glowGuides: this.glowGuides,
      rescues: this.rescues, countsDone: this.countsDone, tod: +this.game.gfx.timeOfDay.toFixed(2),
    };
  }
  private isGlow(): boolean { return this.game.time < this.darkUntil ? false : (this.game.time % GLOW_CYCLE) < GLOW_ON; }

  private groundY(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* fallback */ }
    return 2;
  }
  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private buildKit() {
    const parts: THREE.BufferGeometry[] = [];
    const gy = (x: number, z: number) => this.groundY(x, z);
    for (let b = 0; b < BURROWS; b++) {
      const y = gy(this.burrowX[b], this.burrowZ[b]);
      parts.push(cyl(0.55, 0.7, 0.3, 10, this.burrowX[b], y + 0.08, this.burrowZ[b], 0x2a2118));
      parts.push(cyl(0.42, 0.5, 0.34, 9, this.burrowX[b], y + 0.1, this.burrowZ[b], 0x120e08));
      parts.push(box(1.5, 0.18, 1.3, this.burrowX[b], y + 0.09, this.burrowZ[b] + 0.75, 0x6a7a3a));
      // burrow lamp post (head is the shared lamp InstancedMesh above)
      parts.push(box(0.09, 1.25, 0.09, this.burrowX[b] + 0.9, y + 0.62, this.burrowZ[b], 0x4a3826));
      parts.push(box(0.3, 0.06, 0.3, this.burrowX[b] + 0.9, y + 1.28, this.burrowZ[b], 0x5a4630));
    }
    const rng = mulberry32(77);
    for (let i = 0; i < 26; i++) {
      const a = rng() * Math.PI * 2, r = 6 + rng() * 30;
      const x = CX + Math.cos(a) * r, z = CZ + Math.sin(a) * r * 0.7;
      parts.push(box(1 + rng() * 1.6, 0.22, 1 + rng() * 1.4, x, gy(x, z) + 0.1, z, i % 3 ? 0x5d7038 : 0x77813f, rng() * 3));
      const rx = x + 2.2, rz = z + 1.4;
      const rock = new THREE.DodecahedronGeometry(0.4 + rng() * 0.45, 0); rock.translate(rx, gy(rx, rz) + 0.3, rz);
      parts.push(tint(flat(rock), 0x8a8d92));
    }
    // Timber ranger hide: board walls, tin roof, burrow-rack front (west wall, facing the colony).
    const [hx, hz] = HIDE, hy = gy(hx, hz);
    for (const [ox, oz] of [[-1.6, -1.3], [1.6, -1.3], [-1.6, 1.3], [1.6, 1.3]]) {
      parts.push(box(0.24, 2.5, 0.24, hx + ox, hy + 1.25, hz + oz, 0x5d4026));
    }
    parts.push(box(3.9, 0.18, 3.3, hx, hy + 0.1, hz, 0x7a5a38));
    parts.push(box(3.9, 0.3, 3.3, hx, hy - 0.05, hz, 0x4a3826)); // darker foot
    for (let lvl = 0; lvl < 3; lvl++) {
      const y = hy + 0.75 + lvl * 0.45;
      parts.push(box(3.9, 0.38, 0.12, hx, y, hz + 1.7, lvl % 2 ? 0x8a6a42 : 0x96744a)); // back boards
      parts.push(box(0.12, 0.38, 3.3, hx + 1.95, y, hz, lvl % 2 ? 0x8a6a42 : 0x96744a)); // east boards
    }
    // West wall with five burrow-rack mouths instead of a plain wall.
    parts.push(box(0.12, 2.2, 3.3, hx - 1.95, hy + 1.2, hz, 0x7d5f3c));
    for (let k = 0; k < 5; k++) {
      const rz = hz - 1.2 + k * 0.6;
      parts.push(cyl(0.2, 0.24, 0.14, 10, hx - 2.02, hy + 1.35, rz, 0x17120b, 0, Math.PI / 2));
      parts.push(cyl(0.27, 0.27, 0.06, 10, hx - 1.98, hy + 1.35, rz, 0x4a3826, 0, Math.PI / 2));
    }
    parts.push(box(0.1, 0.1, 3.0, hx - 2.1, hy + 0.75, hz, 0x5d4026)); // perch rail
    parts.push(box(3.9, 0.16, 0.1, hx, hy + 2.28, hz - 1.7, 0x5d4026)); // trim
    // Tin roof: two slanted panels + ridge (grey, metallic look via flatShading).
    parts.push(box(4.5, 0.1, 2.1, hx, hy + 2.72, hz + 0.85, 0x9aa2ab, 0, 0.42));
    parts.push(box(4.5, 0.1, 2.1, hx, hy + 2.72, hz - 0.85, 0x8d959e, 0, -0.42));
    parts.push(box(4.5, 0.12, 0.16, hx, hy + 2.98, hz, 0x6e767f));
    for (const ox of [-1.4, 0, 1.4]) parts.push(box(0.7, 0.22, 0.08, hx + ox, hy + 1.55, hz - 1.72, 0x1a1610));
    // Kettle stove beside the hide.
    parts.push(cyl(0.45, 0.5, 0.7, 9, KETTLE[0], gy(KETTLE[0], KETTLE[1]) + 0.35, KETTLE[1], 0x3a3d42));
    parts.push(cyl(0.16, 0.13, 0.3, 8, KETTLE[0], gy(KETTLE[0], KETTLE[1]) + 0.85, KETTLE[1], 0xb8bcc2));
    // Plank path from the hide toward the colony, each plank on its own ground height.
    for (let k = 0; k < 9; k++) {
      const px = hx - 2.2 - k * 1.15, pz = hz - 1.2 - k * 0.55;
      parts.push(box(1.0, 0.09, 1.7, px, gy(px, pz) + 0.15, pz, 0x8a6a42, 0.4));
      if (k % 2 === 0) parts.push(box(0.12, 0.35, 0.12, px - 0.8, gy(px, pz) + 0.17, pz + 0.75, 0x5a3e24));
    }
    // Dressing folded into the same merged standing mesh: sign post + dark backing, hide lamp
    // post, ranger desk, barrels and traffic cones (the sign face itself is the one sign mesh).
    parts.push(box(0.12, 1.6, 0.12, hx - 2.9, gy(hx - 2.9, hz + 2.2) + 0.8, hz + 2.2, 0x4a3826));
    parts.push(box(0.12, 1.6, 0.12, hx - 3.4, gy(hx - 3.4, hz + 2.2) + 0.8, hz + 2.2, 0x4a3826));
    parts.push(box(0.08, 0.8, 2.6, hx - 3.16, gy(hx - 3.16, hz + 2.2) + 1.55, hz + 2.2, 0x2a1a10));
    parts.push(box(0.09, 2.0, 0.09, hx + 2.4, gy(hx + 2.4, hz + 2.0) + 1.0, hz + 2.0, 0x3a3d42));
    parts.push(box(0.28, 0.08, 0.28, hx + 2.4, gy(hx + 2.4, hz + 2.0) + 2.02, hz + 2.0, 0x4a463c));
    parts.push(box(1.6, 0.1, 0.9, hx + 2.6, gy(hx + 2.6, hz - 0.6) + 0.82, hz - 0.6, 0x6b4a2e, -Math.PI / 2));
    parts.push(box(1.3, 0.8, 0.08, hx + 2.6, gy(hx + 2.6, hz - 0.6) + 0.4, hz - 0.6, 0x3f7d4e, -Math.PI / 2));
    parts.push(box(0.1, 0.82, 0.1, hx + 2.0, gy(hx + 2.0, hz - 0.6) + 0.41, hz - 0.6, 0x4a3826));
    parts.push(box(0.1, 0.82, 0.1, hx + 3.2, gy(hx + 3.2, hz - 0.6) + 0.41, hz - 0.6, 0x4a3826));
    for (let k = 0; k < 3; k++) parts.push(cyl(0.34, 0.34, 0.9, 10, hx + 2.8 + k * 0.75, gy(hx + 2.8 + k * 0.75, hz + 1.2) + 0.45, hz + 1.2, k % 2 ? 0x8a3d2a : 0x6a5a3a));
    for (let k = 0; k < 3; k++) parts.push(cone(0.22, 0.6, 8, hx + 4.2 + k * 0.55, gy(hx + 4.2 + k * 0.55, hz - 3.2) + 0.3, hz - 3.2, 0xe86a1e, -0.5));
    const kitGeo = mergeGeometries(parts, false);
    if (kitGeo) {
      const kit = new THREE.Mesh(kitGeo, this.standingMat);
      kit.name = 'puffin-cliff-kit'; kit.frustumCulled = false; kit.castShadow = false; kit.receiveShadow = true;
      this.group.add(kit);
    }
    // The PUFFINS sign face: the only mesh on the sign material, standing in front of its backing.
    const signGeo = new THREE.BoxGeometry(0.08, 0.7, 2.5);
    signGeo.translate(hx - 3.08, gy(hx - 3.08, hz + 2.2) + 1.55, hz + 2.2);
    const sign = new THREE.Mesh(signGeo, this.signMat);
    sign.name = 'puffin-sign'; sign.frustumCulled = false; sign.castShadow = false;
    this.group.add(sign);
  }

  private place(i: number, t: number) {
    if (!this.mesh) return;
    // Idle puffins do not move: skip the matrix write until position or facing actually changes.
    if (this.placedP[i] && !this.moving[i] && Math.abs(this.x[i] - this.lastPx[i]) < 0.002 && Math.abs(this.z[i] - this.lastPz[i]) < 0.002 && Math.abs(this.yaw[i] - this.lastPyaw[i]) < 0.002) return;
    const bob = this.moving[i] ? Math.abs(Math.sin(t * 11 + this.phase[i])) * 0.05 : Math.sin(t * 2 + this.phase[i]) * 0.015;
    this.euler.set(bob, this.yaw[i], 0, 'YXZ'); this.quat.setFromEuler(this.euler);
    this.pos.set(this.x[i], this.groundY(this.x[i], this.z[i]) + bob, this.z[i]);
    this.scl.setScalar(this.scale[i]); this.mat.compose(this.pos, this.quat, this.scl);
    this.mesh.setMatrixAt(i, this.mat);
    this.placedP[i] = 1; this.lastPx[i] = this.x[i]; this.lastPz[i] = this.z[i]; this.lastPyaw[i] = this.yaw[i]; this.pDirty = true;
  }
  private placeG(i: number, t: number) {
    if (!this.gannets || !this.lampHeads) return; // batch not built yet: skip, never crash update
    if (this.placedG[i] && this.gphase[i] === this.lastGphase[i]) return;
    this.euler.set(Math.sin(t * 2.2 + this.gphase[i]) * 0.18, this.yaw[i], Math.sin(t * 1.7 + this.gphase[i]) * 0.22, 'YXZ');
    this.quat.setFromEuler(this.euler);
    this.pos.set(this.gx[i], this.galt[i] + Math.sin(t * 0.9 + this.gphase[i]) * 2.2, this.gz[i]);
    this.scl.setScalar(1.15); this.mat.compose(this.pos, this.quat, this.scl);
    this.gannets.setMatrixAt(i, this.mat);
    this.placedG[i] = 1; this.lastGphase[i] = this.gphase[i]; this.gDirty = true;
    // Gannet lamp hangs just under its bird, on the same pulsing material.
    this.pos.y -= 1.0; this.scl.setScalar(0.7); this.mat.compose(this.pos, this.quat, this.scl);
    this.lampHeads.setMatrixAt(BURROWS + i, this.mat);
    this.lampDirty = true;
  }
  private show(o: THREE.Object3D, v: boolean) { if (o.visible !== v) o.visible = v; }
  private pickTarget(i: number) {
    const bur = i % BURROWS;
    const ang = Math.random() * Math.PI * 2, r = 0.8 + Math.random() * 3.2;
    this.tx[i] = this.burrowX[bur] + Math.cos(ang) * r; this.tz[i] = this.burrowZ[bur] + Math.sin(ang) * r * 0.8;
    this.speed[i] = 0.9 + Math.random() * 0.5;
  }
  private moveTo(i: number, dt: number) {
    const dx = this.tx[i] - this.x[i], dz = this.tz[i] - this.z[i], d = Math.hypot(dx, dz);
    if (d < 0.45) { this.moving[i] = 0; return; }
    const step = Math.min(d, this.speed[i] * dt);
    this.x[i] += (dx / d) * step; this.z[i] += (dz / d) * step; this.moving[i] = 1;
    const want = Math.atan2(dx, dz);
    let dy = want - this.yaw[i]; dy = Math.atan2(Math.sin(dy), Math.cos(dy));
    this.yaw[i] += dy * Math.min(1, 7 * dt);
  }
  private startCount() {
    if (this.counting) return;
    this.counting = true; this.countTime = COUNT_SECS; this.counted = 0; this.pickCountTarget();
    this.game.bus.emit('toast', { big: 'PUFFIN COUNT STARTED', small: 'Spot 3 still puffins near the hide' });
  }
  private pickCountTarget() {
    let best = -1, bd = 1e9;
    for (let i = 0; i < N - 1; i++) {
      const d = Math.hypot(this.x[i] - HIDE[0], this.z[i] - HIDE[1]);
      if (d < 45 && d < bd) { bd = d; best = i; }
    }
    if (best < 0) best = Math.floor(Math.random() * (N - 1));
    this.target = best; this.stillT[best] = 2.5 + Math.random() * 2;
  }
  private finishCount() {
    const pay = 100 + Math.floor(Math.random() * 101);
    this.counting = false; this.target = -1; this.countsDone++;
    this.game.bus.emit('cash', { amount: pay, reason: 'puffin count' });
    this.game.bus.emit('toast', { big: 'COUNT COMPLETE!', small: `3 still puffins spotted - +${pay} dollars` });
  }
  private startLostChick() {
    this.lostChick = N - 1; this.lostUntil = this.game.time + 300;
    const a = Math.random() * Math.PI * 2, r = 22 + Math.random() * 16;
    this.tx[N - 1] = CX + Math.cos(a) * r; this.tz[N - 1] = CZ + Math.sin(a) * r * 0.7;
    this.speed[N - 1] = 0.85;
    this.game.bus.emit('toast', { big: 'LOST PUFFIN CHICK!', small: 'Guide it on the burrow-lamp glow - hold near it while the lamp shines' });
  }
  private guideChick() {
    this.lostChick = -1; this.rescues++; this.glowGuides++;
    this.tx[N - 1] = this.homeX[N - 1]; this.tz[N - 1] = this.homeZ[N - 1]; this.speed[N - 1] = 0.8;
    this.nextLost = this.game.time + 45;
    if (this.glowGuides >= 3) {
      this.glowGuides = 0;
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'puffin glow guides' });
      this.game.bus.emit('toast', { big: 'GLOW GUIDES BANKED!', small: `3 glow guides - +${PAY.job} dollars` });
    } else {
      this.game.bus.emit('toast', { big: `CHICK GUIDED ON THE GLOW ${this.glowGuides}/3`, small: '3 glow guides pay at the hide' });
    }
  }
  private darkGuide() {
    this.darkUntil = this.game.time + DARK_COST;
    this.pickTarget(N - 1); this.speed[N - 1] = 1.2; this.moving[N - 1] = 1;
    this.game.bus.emit('toast', { big: 'TOO DARK!', small: `The chick bolted - ${DARK_COST} s in the dark` });
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    if ((cam.x - CX) * (cam.x - CX) + (cam.z - CZ) * (cam.z - CZ) > FAR * FAR) return; // far: no work, hide nothing
    if (dt <= 0) return;
    const g = this.game, t = g.time, tod = g.gfx.timeOfDay, p = g.player.position;
    const inHours = tod >= START && tod < END;
    this.show(this.group, true); this.show(this.mesh, true); this.show(this.gannets, true); this.show(this.lampHeads, true);
    if (inHours && !this.wasActive) {
      this.wasActive = true;
      if (!this.announced) { this.announced = true; g.bus.emit('toast', { big: 'PUFFIN CLIFFS!', small: '80 puffins nesting - start a count at the hide' }); }
    }
    if (!inHours && this.wasActive) { this.wasActive = false; this.counting = false; this.target = -1; this.lostChick = -1; this.ring.setVisible(false); }
    const glow = this.isGlow();
    // One pulsing material drives every burrow lamp and gannet lamp; write it only when it moves.
    const lampI = glow ? 1.6 + 1.5 * Math.abs(Math.sin(t * 3.2)) : 0.06;
    if (Math.abs(lampI - this.lastLampI) > 0.02) { this.lastLampI = lampI; this.lampMat.emissiveIntensity = lampI; }

    for (let i = 0; i < GANNETS; i++) {
      this.gphase[i] += this.gspeed[i] * dt * 6;
      this.gx[i] = CX + Math.cos(this.gphase[i]) * this.gr[i];
      this.gz[i] = CZ + Math.sin(this.gphase[i]) * this.gr[i] * 0.75;
      this.yaw[i] = Math.atan2(-Math.sin(this.gphase[i]) * Math.sign(this.gspeed[i]), Math.cos(this.gphase[i]) * Math.sign(this.gspeed[i]));
      this.placeG(i, t);
    }
    if (this.gDirty) { this.gDirty = false; this.gannets.instanceMatrix.needsUpdate = true; }
    if (this.lampDirty) { this.lampDirty = false; this.lampHeads.instanceMatrix.needsUpdate = true; }

    for (let i = 0; i < N; i++) {
      const isLost = i === this.lostChick, isTarget = i === this.target && this.counting;
      if (isTarget && this.stillT[i] > 0) { this.stillT[i] -= dt; this.moving[i] = 0; this.place(i, t); continue; }
      if (isTarget && !this.moving[i]) { this.pickTarget(i); this.moving[i] = 1; }
      if (isLost) {
        // The chick only follows the player while its burrow lamp glows.
        if (glow && Math.hypot(p.x - this.x[i], p.z - this.z[i]) < 30) {
          this.tx[i] = p.x; this.tz[i] = p.z; this.speed[i] = 1.35; this.moving[i] = 1;
          this.moveTo(i, dt); this.place(i, t); continue;
        } else if (this.moving[i]) { this.moveTo(i, dt); this.place(i, t); continue; }
        else { this.wait[i] -= dt; if (this.wait[i] <= 0) { this.pickTarget(i); this.moving[i] = 1; } }
        this.place(i, t); continue;
      }
      if (this.moving[i]) { this.moveTo(i, dt); this.place(i, t); continue; }
      this.wait[i] -= dt;
      if (this.wait[i] <= 0) {
        if (Math.random() < 0.75) { this.pickTarget(i); this.moving[i] = 1; }
        else this.wait[i] = 1.5 + Math.random() * 3.5;
      }
      this.place(i, t);
    }
    if (this.pDirty) { this.pDirty = false; this.mesh.instanceMatrix.needsUpdate = true; }

    if (inHours && this.lostChick < 0 && t >= this.nextLost) this.startLostChick();
    if (this.lostChick >= 0 && t >= this.lostUntil) { this.lostChick = -1; this.nextLost = t + 45; }

    const dChick = this.lostChick >= 0 ? Math.hypot(p.x - this.x[N - 1], p.z - this.z[N - 1]) : 1e9;
    if (this.lostChick >= 0) {
      // No blip for the chick: the pulsing ring only shows while the lamp glows.
      this.ring.set(this.x[N - 1], this.groundY(this.x[N - 1], this.z[N - 1]) + 0.15, this.z[N - 1], 1 + Math.sin(t * 4) * 0.12);
      this.ring.setVisible(glow);
      this.ring.setColor(glow ? 0xffd45a : 0x445566);
    }
    if (this.counting) {
      this.countTime -= dt;
      if (this.countTime <= 0) {
        this.counting = false; this.target = -1;
        g.bus.emit('toast', { big: 'COUNT TIME UP', small: 'The puffins scattered - try another count' });
      } else if (this.target >= 0) {
        const d = Math.hypot(p.x - this.x[this.target], p.z - this.z[this.target]);
        g.frameBlips.push({ x: this.x[this.target], z: this.z[this.target], color: '#7dff8a', size: 1.4 });
        this.ring.set(this.x[this.target], this.groundY(this.x[this.target], this.z[this.target]) + 0.15, this.z[this.target], 1 + Math.sin(t * 4) * 0.12);
        this.ring.setVisible(true);
        this.setHud(`COUNT ${this.counted}/3 - ${Math.ceil(this.countTime)}s - marked puffin ${Math.round(d)} m`);
      }
    } else if (this.lostChick >= 0) {
      this.setHud(glow ? `CHICK FOLLOWS THE GLOW - guides ${this.glowGuides}/3` : `LAMP DARK - wait for the glow - guides ${this.glowGuides}/3`);
    } else this.setHud('');

    // Tap / E offers (phones and desktop both).
    if (!g.player.vehicle && !g.dead && inHours) {
      const dHide = Math.hypot(p.x - HIDE[0], p.z - HIDE[1]);
      const dKettle = Math.hypot(p.x - KETTLE[0], p.z - KETTLE[1]);
      if (this.counting && this.target >= 0 && Math.hypot(p.x - this.x[this.target], p.z - this.z[this.target]) < 3.5) {
        const still = this.stillT[this.target] > 0 || !this.moving[this.target];
        (g as any).interact?.offer({ id: 'puffin-count', x: this.x[this.target], y: 1, z: this.z[this.target], r: 4, priority: 4, hold: 0.6,
          label: still ? 'Count this still puffin' : 'Too quick - count resets', act: () => {
            if (this.stillT[this.target] > 0 || !this.moving[this.target]) {
              this.counted++; this.stillT[this.target] = 0;
              g.bus.emit('toast', { big: `SPOTTED ${this.counted}/3`, small: 'Still puffin counted' });
              if (this.counted >= 3) this.finishCount(); else this.pickCountTarget();
            } else { this.counted = 0; this.pickCountTarget(); g.bus.emit('toast', { big: 'TOO QUICK!', small: 'That puffin was moving - the count resets' }); }
          } });
      } else if (dKettle < 2.6) {
        (g as any).interact?.offer({ id: 'puffin-kettle', x: KETTLE[0], y: 1, z: KETTLE[1], r: 3, priority: 3,
          label: t < this.kettleCd ? 'Kettle cooling down' : `Hot drink - ${KETTLE_COST} dollars (+${KETTLE_HEAL} HP)`, act: () => {
            if (t < this.kettleCd) return;
            if (g.player.cash < KETTLE_COST) { g.bus.emit('toast', { big: 'KETTLE COSTS 5', small: `A hot drink costs ${KETTLE_COST} dollars` }); return; }
            this.kettleCd = t + KETTLE_CD; g.player.health = Math.min(100, g.player.health + KETTLE_HEAL);
            g.bus.emit('cash', { amount: -KETTLE_COST, reason: 'puffin hide hot drink' });
            g.bus.emit('toast', { big: 'HOT DRINK', small: `+${KETTLE_HEAL} HP - puffin spotting fuel` });
          } });
      } else if (dHide < 4.2 && !this.counting) {
        (g as any).interact?.offer({ id: 'puffin-start-count', x: HIDE[0], y: 1, z: HIDE[1], r: 4.5, priority: 3,
          label: 'Start the 3-minute puffin count', act: () => this.startCount() });
      } else if (this.lostChick >= 0 && dChick < 3.5) {
        (g as any).interact?.offer({ id: 'puffin-glow-guide', x: this.x[N - 1], y: 1, z: this.z[N - 1], r: 4, priority: 5, hold: 1.5,
          label: glow ? `Hold - guide the chick on the glow (${this.glowGuides}/3)` : 'Hold to guide in the dark - costs 10 s', act: () => { if (this.isGlow()) this.guideChick(); else this.darkGuide(); } });
      }
    }
  }

  dispose() {
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh && m.geometry) m.geometry.dispose(); });
    this.lampMat.dispose();
    this.signMat.dispose();
    this.ring.remove();
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) this.game.removeVehicle(this.car);
    this.car = null;
    this.hud?.remove();
    delete (this.game as any).puffins;
  }
}

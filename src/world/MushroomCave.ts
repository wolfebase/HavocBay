/**
 * S215 - The Glowshroom Grotto. A walkable mushroom farm 6 m below the
 * Rust Docks block (-369..-287, z=-123), reached by a ladder manhole at
 * x=-328. Three damp chambers of glowing shelves, a mycelium wall, a
 * drying rack and a cart. Press E at a shelf for a 5-minute harvest shift:
 * pick 8 marked glowing caps in order (hold E 2 s each, stepping away
 * bruises the cap and resets the hold). The drying rack sells a spore kit
 * (+10% harvest bonus, +10 HP). A spore bloom every 20 real minutes lights
 * a chamber brighter and pays a bonus to anyone harvesting in it.
 * Chambers, shelves and manhole in one merged mesh; mushrooms one
 * InstancedMesh, growers one InstancedMesh, spores one Points draw.
 * Portal-culled unless the player is underground or within 30 m of the
 * manhole. Procedural only (no asset download this pass).
 */
import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { goThrough } from './belowGround';
import { mats } from '../render/Mats';

const CZ = -123;
const FLOOR = -6, CEIL = -2.5;
const X0 = -369, X1 = -287;
const MANHOLE = -328;
const SHIFT_SECS = 300, HOLD_SECS = 2, BLOOM_SECS = 60, BLOOM_EVERY = 1200;
const N_SHROOMS = 40, N_SPORES = 260, N_GROWERS = 2;

const CHAMBERS: { x0: number; x1: number; half: number }[] = [
  { x0: -369, x1: -337, half: 7.5 },
  { x0: -337, x1: -305, half: 5.5 },
  { x0: -305, x1: -287, half: 7.5 },
];
const SEGMENTS: [number, number, number][] = [[-369, -337, 7.5], [-337, -305, 5.5], [-305, -287, 7.5]];
// Harvest shelf fronts (8, picked in order). Drying rack sits east of the last shelf.
const SHELVES: [number, number][] = [
  [-361, -128.5], [-349, -128.5], [-341, -128.5], [-320, -117.5],
  [-311, -117.5], [-299, -128.5], [-291, -128.5], [-365, -118],
];
const RACK: [number, number] = [-294, -117.5];
const CAP_COLORS = [0x4dffb8, 0x35e0ff, 0xb46bff, 0x7dff5a, 0xff9ad5, 0x4dffc8];

function paint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex);
  const n = g.attributes.position.count;
  const a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
function box(x: number, y: number, z: number, sx: number, sy: number, sz: number, hex: number): THREE.BufferGeometry {
  return paint(new THREE.BoxGeometry(sx, sy, sz).translate(x, y, z), hex);
}
function cyl(x: number, y: number, z: number, r: number, h: number, hex: number, seg = 8): THREE.BufferGeometry {
  return paint(new THREE.CylinderGeometry(r, r, h, seg).translate(x, y, z), hex);
}
function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export class MushroomCave implements System {
  private group = new THREE.Group();
  private surface = new THREE.Group();
  private shrooms!: THREE.InstancedMesh;
  private growers!: THREE.InstancedMesh;
  private spores!: THREE.Points;
  private sporePos!: Float32Array;
  private lights: THREE.PointLight[] = [];
  private hint: HTMLDivElement;
  private visible = false;
  private inside = false;
  private shifting = false;
  private shiftLeft = 0;
  private shiftIdx = 0;
  private hold = 0;
  private bonusUntil = 0;
  private kitCdUntil = 0;
  private takenAt = new Float64Array(SHELVES.length);
  private bloomNext = 45;
  private bloomLeft = 0;
  private shX = new Float32Array(N_SHROOMS);
  private shY = new Float32Array(N_SHROOMS);
  private shZ = new Float32Array(N_SHROOMS);
  private shS = new Float32Array(N_SHROOMS);
  private shPhase = new Float32Array(N_SHROOMS);
  private growerX = new Float32Array(N_GROWERS);
  private growerZ = new Float32Array(N_GROWERS);
  private growerYaw = new Float32Array(N_GROWERS);
  private growerTx = new Float32Array(N_GROWERS);
  private growerTz = new Float32Array(N_GROWERS);
  private tmpMat = new THREE.Matrix4();
  private tmpQuat = new THREE.Quaternion();
  private tmpEuler = new THREE.Euler();
  private tmpPos = new THREE.Vector3();
  private tmpScale = new THREE.Vector3(1, 1, 1);
  private tmpColor = new THREE.Color();
  private _lastHint = '\n';
  private _hintOn = false;
  private setHint(text: string) { if (text !== this._lastHint) { this._lastHint = text; this.hint.textContent = text; } const on = !!text; if (on !== this._hintOn) { this._hintOn = on; this.hint.style.opacity = on ? '1' : '0'; } }

  constructor(private game: Game) {
    (game as any).mushroomCave = this;
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#9dffc8;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center;white-space:pre-line';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);

    this.buildCave();
    this.buildSurface();
    this.buildShrooms();
    this.buildGrowers();
    this.buildSpores();
    for (const [lx, lz] of [[-353, CZ], [-321, CZ], [-296, CZ]] as const) {
      const l = new THREE.PointLight(0x4dffb8, 0, 22, 1.5);
      l.position.set(lx, CEIL + 0.7, lz);
      this.lights.push(l);
      this.group.add(l);
    }
    this.group.visible = false;
    this.group.name = 'mushroom-grotto';
    this.game.gfx.scene.add(this.group, this.surface);
    this.addColliders();
    const rng = mulberry32(215215);
    for (let i = 0; i < N_GROWERS; i++) {
      const c = CHAMBERS[i];
      this.growerX[i] = (c.x0 + c.x1) / 2; this.growerZ[i] = CZ;
      this.growerTx[i] = this.growerX[i]; this.growerTz[i] = CZ;
      this.growerYaw[i] = rng() * Math.PI * 2;
    }
  }

  debug() {
    let caps = 0;
    for (let i = 0; i < SHELVES.length; i++) if (!this.takenAt[i]) caps++;
    return {
      active: this.inside || this.shifting, visible: this.visible, inside: this.inside,
      caps, shifting: this.shifting, shift: this.shiftIdx,
      bloom: this.bloomLeft > 0, bonus: this.game.time < this.bonusUntil,
    };
  }

  private solid(cx: number, cy: number, cz: number, hx: number, hy: number, hz: number) {
    this.game.world.createCollider(RAPIER.ColliderDesc.cuboid(hx, hy, hz).setTranslation(cx, cy, cz).setFriction(0.9));
  }
  private addColliders() {
    for (const [a, b, half] of SEGMENTS) {
      const cx = (a + b) / 2, len = b - a, mid = (FLOOR + CEIL) / 2;
      this.solid(cx, FLOOR - 0.25, CZ, len / 2 + 0.3, 0.25, half + 0.3);
      this.solid(cx, CEIL + 0.25, CZ, len / 2 + 0.3, 0.25, half + 0.3);
      this.solid(cx, mid, CZ - half - 0.15, len / 2, (CEIL - FLOOR) / 2, 0.15);
      this.solid(cx, mid, CZ + half + 0.15, len / 2, (CEIL - FLOOR) / 2, 0.15);
    }
  }

  private buildCave() {
    const parts: THREE.BufferGeometry[] = [];
    const ROCK = 0x4a4438, DAMP = 0x3c3830, WOOD = 0x6b4a2a, WOOD2 = 0x7d5a34, MYC = 0x9be8c8, IRON = 0x2e3236;
    for (const [a, b, half] of SEGMENTS) {
      const cx = (a + b) / 2, len = b - a, mid = (FLOOR + CEIL) / 2;
      parts.push(box(cx, FLOOR - 0.1, CZ, len, 0.2, half * 2 + 0.4, DAMP));
      parts.push(box(cx, CEIL + 0.1, CZ, len, 0.2, half * 2 + 0.4, ROCK));
      parts.push(box(cx, mid, CZ - half - 0.15, len, CEIL - FLOOR, 0.3, ROCK));
      parts.push(box(cx, mid, CZ + half + 0.15, len, CEIL - FLOOR, 0.3, ROCK));
      for (let x = Math.ceil(a / 7) * 7; x < b; x += 7) {
        parts.push(box(x, mid, CZ - half + 0.12, 0.26, CEIL - FLOOR, 0.22, DAMP));
        parts.push(box(x, mid, CZ + half - 0.12, 0.26, CEIL - FLOOR, 0.22, DAMP));
      }
    }
    // Damp shelves on both walls of every chamber (3 tiers), with a mycelium strip.
    for (const c of CHAMBERS) {
      for (const s of [-1, 1]) {
        const wz = CZ + s * (c.half - 0.45);
        for (const ty of [FLOOR + 0.75, FLOOR + 1.5, FLOOR + 2.25]) {
          parts.push(box((c.x0 + c.x1) / 2, ty, wz, c.x1 - c.x0 - 1, 0.09, 0.7, WOOD));
          parts.push(box((c.x0 + c.x1) / 2, ty + 0.35, CZ + s * (c.half - 0.12), c.x1 - c.x0 - 1, 0.7, 0.12, MYC));
        }
        for (let x = c.x0 + 2; x < c.x1 - 1; x += 4) {
          parts.push(box(x, FLOOR + 0.35, wz, 0.08, 0.7, 0.08, IRON));
          parts.push(box(x, FLOOR + 1.1, wz, 0.08, 0.6, 0.08, IRON));
          parts.push(box(x, FLOOR + 1.85, wz, 0.08, 0.6, 0.08, IRON));
        }
      }
    }
    // Mycelium wall: bumpy pale blobs on the west chamber's north wall.
    const rng = mulberry32(99);
    for (let i = 0; i < 26; i++) {
      const x = -367 + rng() * 28, y = FLOOR + 0.4 + rng() * 2.4;
      const g = new THREE.SphereGeometry(0.22 + rng() * 0.3, 7, 5);
      g.scale(1.6, 1, 0.6); g.translate(x, y, CZ - 7.3);
      parts.push(paint(g, MYC));
    }
    // Drying rack (east chamber): frame + hanging caps.
    parts.push(box(RACK[0], FLOOR + 0.9, RACK[1], 2.6, 0.08, 0.9, WOOD2));
    for (const dx of [-1.2, 1.2]) { parts.push(box(RACK[0] + dx, FLOOR + 0.45, RACK[1], 0.09, 0.9, 0.09, WOOD2)); }
    for (let i = 0; i < 5; i++) parts.push(cyl(RACK[0] - 1 + i * 0.5, FLOOR + 1.15, RACK[1], 0.16, 0.08, 0x35e0ff, 8));
    // Cart near the manhole.
    parts.push(box(MANHOLE + 2.2, FLOOR + 0.35, CZ + 1.8, 1.6, 0.4, 1.0, WOOD));
    parts.push(box(MANHOLE + 2.2, FLOOR + 0.18, CZ + 1.8, 1.7, 0.08, 1.1, IRON));
    for (const dx of [-0.6, 0.6]) for (const dz of [-0.35, 0.35]) parts.push(cyl(MANHOLE + 2.2 + dx, FLOOR + 0.1, CZ + 1.8 + dz, 0.16, 0.08, IRON, 8));
    // Ladder at the manhole (risers 0.25 m, treads 0.45 m wide).
    for (const dx of [-0.35, 0.35]) parts.push(cyl(MANHOLE + dx, -3, CZ, 0.05, 6, IRON, 5));
    for (let y = FLOOR + 0.3; y < 0; y += 0.25) parts.push(box(MANHOLE, y, CZ, 0.8, 0.06, 0.45, IRON));
    // Lamp fittings (green caps; the PointLights do the work).
    for (const lx of [-353, -321, -296]) {
      parts.push(box(lx, CEIL - 0.18, CZ, 0.9, 0.12, 0.4, IRON));
      parts.push(box(lx, CEIL - 0.3, CZ, 0.7, 0.08, 0.28, 0xbffff0));
    }
    const mesh = new THREE.Mesh(mergeGeometries(parts, false)!, mats.std({ vertexColors: true, roughness: 0.95, metalness: 0.05 }));
    mesh.name = 'mushroom-grotto-kit';
    mesh.receiveShadow = true;
    this.group.add(mesh);
  }

  private buildSurface() {
    const parts: THREE.BufferGeometry[] = [];
    parts.push(cyl(MANHOLE, 0.2, CZ, 1.15, 0.12, 0x2c2f33, 14));
    parts.push(cyl(MANHOLE, 0.28, CZ, 0.95, 0.08, 0x16181b, 14));
    for (let i = -2; i <= 2; i++) parts.push(box(MANHOLE + i * 0.36, 0.3, CZ, 0.14, 0.05, 1.7, 0x555a60));
    parts.push(box(MANHOLE, 0.3, CZ, 1.9, 0.05, 0.14, 0x555a60));
    parts.push(box(MANHOLE, 0.3, CZ, 0.14, 0.05, 1.9, 0x555a60));
    // A little glow ring so the manhole reads at night.
    parts.push(cyl(MANHOLE, 0.12, CZ, 1.45, 0.04, 0x2fae7d, 18));
    const mesh = new THREE.Mesh(mergeGeometries(parts, false)!, mats.std({ vertexColors: true, roughness: 0.6, metalness: 0.6 }));
    mesh.name = 'mushroom-manhole';
    this.surface.add(mesh);
  }

  private buildShrooms() {
    const rng = mulberry32(21540);
    const stem = new THREE.CylinderGeometry(0.06, 0.09, 0.42, 7); stem.translate(0, 0.21, 0);
    const cap = new THREE.SphereGeometry(0.3, 10, 6, 0, Math.PI * 2, 0, Math.PI / 2); cap.scale(1, 0.72, 1); cap.translate(0, 0.42, 0);
    const geo = mergeGeometries([paint(stem, 0xe8dfc8), paint(cap, 0xffffff)], false)!;
    this.shrooms = new THREE.InstancedMesh(geo, mats.unique({
      vertexColors: true, emissive: 0x2affcc, emissiveIntensity: 0.55, roughness: 0.4,
    }), N_SHROOMS);
    this.shrooms.name = 'mushroom-caps';
    this.shrooms.frustumCulled = false;
    this.shrooms.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    // 8 harvest caps sit on the shelf fronts; the rest cluster on shelves / floor.
    for (let i = 0; i < SHELVES.length; i++) {
      const [x, z] = SHELVES[i];
      this.shX[i] = x; this.shZ[i] = z; this.shY[i] = FLOOR + 1.05;
      this.shS[i] = 1.25; this.shPhase[i] = rng() * Math.PI * 2;
    }
    for (let i = SHELVES.length; i < N_SHROOMS; i++) {
      const c = CHAMBERS[Math.floor(rng() * 3)];
      const onShelf = rng() < 0.6;
      this.shX[i] = c.x0 + 1.5 + rng() * (c.x1 - c.x0 - 3);
      this.shZ[i] = onShelf ? CZ + (rng() < 0.5 ? -1 : 1) * (c.half - 0.45) + (rng() - 0.5) * 0.4 : CZ + (rng() * 2 - 1) * (c.half - 1.2);
      this.shY[i] = onShelf ? FLOOR + (rng() < 0.5 ? 0.83 : 1.58) : FLOOR;
      this.shS[i] = 0.7 + rng() * 0.8; this.shPhase[i] = rng() * Math.PI * 2;
      this.tmpColor.setHex(CAP_COLORS[Math.floor(rng() * CAP_COLORS.length)]);
      this.shrooms.setColorAt(i, this.tmpColor);
    }
    for (let i = 0; i < SHELVES.length; i++) {
      this.tmpColor.setHex(CAP_COLORS[i % CAP_COLORS.length]);
      this.shrooms.setColorAt(i, this.tmpColor);
    }
    if (this.shrooms.instanceColor) this.shrooms.instanceColor.needsUpdate = true;
    this.group.add(this.shrooms);
  }

  private buildGrowers() {
    const parts: THREE.BufferGeometry[] = [];
    const legL = new THREE.BoxGeometry(0.16, 0.5, 0.16); legL.translate(-0.11, 0.25, 0);
    const legR = new THREE.BoxGeometry(0.16, 0.5, 0.16); legR.translate(0.11, 0.25, 0);
    const torso = new THREE.BoxGeometry(0.5, 0.62, 0.28); torso.translate(0, 0.81, 0);
    const head = new THREE.SphereGeometry(0.17, 8, 6); head.translate(0, 1.3, 0);
    const apron = new THREE.BoxGeometry(0.42, 0.5, 0.05); apron.translate(0, 0.78, 0.16);
    parts.push(paint(legL, 0x3a4a5a), paint(legR, 0x3a4a5a), paint(torso, 0xffffff), paint(head, 0xd8a878), paint(apron, 0x2fae7d));
    const geo = mergeGeometries(parts, false)!;
    this.growers = new THREE.InstancedMesh(geo, mats.std({ vertexColors: true, roughness: 0.85 }), N_GROWERS);
    this.growers.name = 'mushroom-growers';
    this.growers.frustumCulled = false;
    this.growers.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    for (let i = 0; i < N_GROWERS; i++) this.growers.setColorAt(i, this.tmpColor.setHex(i ? 0xffd25a : 0x4dd8ff));
    if (this.growers.instanceColor) this.growers.instanceColor.needsUpdate = true;
    this.group.add(this.growers);
  }

  private buildSpores() {
    this.sporePos = new Float32Array(N_SPORES * 3);
    const rng = mulberry32(7301);
    for (let i = 0; i < N_SPORES; i++) {
      const c = CHAMBERS[Math.floor(rng() * 3)];
      this.sporePos[i * 3] = c.x0 + 1 + rng() * (c.x1 - c.x0 - 2);
      this.sporePos[i * 3 + 1] = FLOOR + 0.4 + rng() * (CEIL - FLOOR - 0.9);
      this.sporePos[i * 3 + 2] = CZ + (rng() * 2 - 1) * (c.half - 0.8);
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(this.sporePos, 3));
    this.spores = new THREE.Points(geo, new THREE.PointsMaterial({
      color: 0x9dffd0, size: 0.09, transparent: true, opacity: 0.85,
      blending: THREE.AdditiveBlending, depthWrite: false,
    }));
    this.spores.name = 'mushroom-spores';
    this.spores.frustumCulled = false;
    this.group.add(this.spores);
  }

  private setInst(x: number, y: number, z: number, yaw: number, s = 1) {
    this.tmpPos.set(x, y, z);
    this.tmpEuler.set(0, yaw, 0);
    this.tmpQuat.setFromEuler(this.tmpEuler);
    this.tmpScale.setScalar(s);
    this.tmpMat.compose(this.tmpPos, this.tmpQuat, this.tmpScale);
    return this.tmpMat;
  }
  private nearManhole(p: THREE.Vector3) { return Math.hypot(p.x - MANHOLE, p.z - CZ) < 2.4; }
  private nearShelf(p: THREE.Vector3) {
    for (let i = 0; i < SHELVES.length; i++) if (Math.hypot(p.x - SHELVES[i][0], p.z - SHELVES[i][1]) < 2.6) return i;
    return -1;
  }
  private heal(n: number) {
    this.game.player.health = Math.min((this.game.player as any).maxHealth ?? 100, this.game.player.health + n);
  }
  private toast(big: string, small = '') { this.game.bus.emit('toast', { big, small }); }

  update(dt: number) {
    if (dt <= 0) return;
    const p = this.game.player.position;
    const cam = this.game.gfx.camera.position;
    this.inside = p.y < -2 && p.x > X0 - 4 && p.x < X1 + 4 && Math.abs(p.z - CZ) < 10;
    const nearCam = Math.abs(cam.y - FLOOR) < 4 && cam.x > X0 - 40 && cam.x < X1 + 40 && Math.abs(cam.z - CZ) < 40;
    const nearSurface = Math.hypot(p.x - MANHOLE, p.z - CZ) < 30;
    const wantVisible = this.inside || nearCam || nearSurface;
    if (wantVisible !== this.visible) {
      this.visible = wantVisible;
      this.group.visible = wantVisible;
    }
    if (!this.visible) { this.setHint(''); return; }
    const tod = this.game.gfx.timeOfDay;
    const blooming = this.bloomLeft > 0;
    if (this.bloomLeft > 0) this.bloomLeft -= dt;
    else if (this.game.time > this.bloomNext) {
      this.bloomLeft = BLOOM_SECS; this.bloomNext = this.game.time + BLOOM_EVERY;
      this.toast('SPORE BLOOM!', 'The grotto glows brighter - harvest now for a bonus');
    }
    const glow = blooming ? 5.2 : 2.6;
    for (const l of this.lights) l.intensity = glow;
    (this.shrooms.material as THREE.MeshStandardMaterial).emissiveIntensity = blooming ? 1.4 : 0.55;
    (this.spores.material as THREE.PointsMaterial).opacity = blooming ? 1 : 0.85;

    // Spores drift on a slow current, wrapping inside the chambers.
    for (let i = 0; i < N_SPORES; i++) {
      let x = this.sporePos[i * 3] + dt * 0.35;
      let z = this.sporePos[i * 3 + 2] + Math.sin(this.game.time * 0.6 + i) * dt * 0.3;
      if (x > X1 - 1) x = X0 + 1;
      this.sporePos[i * 3] = x; this.sporePos[i * 3 + 2] = z;
    }
    (this.spores.geometry.attributes.position as THREE.BufferAttribute).needsUpdate = true;

    // Mushrooms: gentle glow-bob; harvested caps hide and regrow after a shift.
    const now = performance.now();
    for (let i = 0; i < N_SHROOMS; i++) {
      const taken = i < SHELVES.length && !!this.takenAt[i];
      if (taken && now - this.takenAt[i] > 120000) this.takenAt[i] = 0;
      const s = (taken ? 0.001 : this.shS[i]) * (1 + Math.sin(this.game.time * 1.8 + this.shPhase[i]) * 0.05);
      this.shrooms.setMatrixAt(i, this.setInst(this.shX[i], this.shY[i], this.shZ[i], this.shPhase[i] * 0.1, s));
    }
    this.shrooms.instanceMatrix.needsUpdate = true;

    // Growers tend the shelves 08:00-20:00; hidden off-shift.
    const growersOn = tod >= 8 && tod < 20;
    this.growers.visible = growersOn;
    if (growersOn) {
      for (let i = 0; i < N_GROWERS; i++) {
        const c = CHAMBERS[i];
        if (Math.hypot(this.growerTx[i] - this.growerX[i], this.growerTz[i] - this.growerZ[i]) < 0.5 || Math.random() < 0.001) {
          this.growerTx[i] = c.x0 + 2 + Math.random() * (c.x1 - c.x0 - 4);
          this.growerTz[i] = CZ + (Math.random() < 0.5 ? -1 : 1) * (c.half - 1.4);
        }
        const dx = this.growerTx[i] - this.growerX[i], dz = this.growerTz[i] - this.growerZ[i];
        const d = Math.hypot(dx, dz);
        if (d > 0.1) {
          const want = Math.atan2(dx, dz);
          let dy = want - this.growerYaw[i];
          dy = Math.atan2(Math.sin(dy), Math.cos(dy));
          this.growerYaw[i] += THREE.MathUtils.clamp(dy, -4 * dt, 4 * dt);
          this.growerX[i] += Math.sin(this.growerYaw[i]) * 1.1 * dt;
          this.growerZ[i] += Math.cos(this.growerYaw[i]) * 1.1 * dt;
        }
        this.growers.setMatrixAt(i, this.setInst(this.growerX[i], FLOOR + Math.abs(Math.sin(this.game.time * 5 + i)) * 0.04, this.growerZ[i], this.growerYaw[i]));
      }
      this.growers.instanceMatrix.needsUpdate = true;
    }

    if (!this.inside && p.y > -1) {
      if (Math.hypot(p.x - MANHOLE, p.z - CZ) < 150) this.game.frameBlips.push({ x: MANHOLE, z: CZ, color: '#9dffc8' });
    }
    if (this.shifting && this.inside) {
      const t = SHELVES[this.shiftIdx];
      this.game.frameBlips.push({ x: t[0], z: t[1], color: '#4dffb8' });
    }

    // Harvest shift bookkeeping.
    if (this.shifting) {
      this.shiftLeft -= dt;
      const t = SHELVES[this.shiftIdx];
      if (Math.hypot(p.x - t[0], p.z - t[1]) > 3) this.hold = 0; // bruised cap
      else if (this.game.input.down('KeyE')) this.hold += dt;
      else this.hold = Math.max(0, this.hold - dt * 2);
      if (this.hold >= HOLD_SECS) {
        this.takenAt[this.shiftIdx] = now;
        this.hold = 0; this.shiftIdx++;
        if (this.shiftIdx >= SHELVES.length) {
          let pay = Math.floor(150 + Math.random() * 151);
          if (this.game.time < this.bonusUntil) pay = Math.floor(pay * 1.1);
          if (blooming) pay += 25;
          this.shifting = false;
          this.game.bus.emit('cash', { amount: pay, reason: 'Glowshroom harvest' });
          this.toast('HARVEST COMPLETE!', `+${pay} dollars - the caps glow on the way home`);
        }
      }
      if (this.shifting && this.shiftLeft <= 0) {
        this.shifting = false; this.hold = 0;
        this.toast('SHIFT OVER', 'The caps wait for tomorrow');
      }
    }

    // Interaction hints.
    const onFoot = !this.game.player.vehicle;
    let text = '';
    if (onFoot && this.nearManhole(p) && p.y > -1) text = 'E - Drop down the ladder (x=-328)';
    else if (onFoot && this.nearManhole(p) && this.inside) text = 'E - Climb back up';
    else if (onFoot && this.inside && this.shifting) {
      const t = SHELVES[this.shiftIdx];
      text = `HARVEST ${this.shiftIdx + 1}/8 - hold E at the glowing cap (${Math.floor(this.shiftLeft)}s left, hold ${this.hold.toFixed(1)}/${HOLD_SECS}s)`;
    } else if (onFoot && this.inside && this.nearShelf(p) >= 0) text = 'E - Start a 5-minute harvest shift (8 caps, hold E 2 s each)';
    else if (onFoot && this.inside && Math.hypot(p.x - RACK[0], p.z - RACK[1]) < 2.6) text = 'E - Spore kit: 10 dollars, +10 HP, +10% harvest bonus (10 min)';
    this.setHint(text);
    if (!onFoot || !this.game.input.pressed('KeyE') || !text) return;

    if (this.nearManhole(p) && p.y > -1) {
      goThrough(this.game, this.tmpPos.set(MANHOLE, FLOOR, CZ + 1));
      this.toast('DOWN THE LADDER', 'The grotto glows below the street');
      return;
    }
    if (this.nearManhole(p) && this.inside) {
      if (this.shifting) { this.shifting = false; this.toast('SHIFT LEFT', 'The harvest waits'); }
      goThrough(this.game, this.tmpPos.set(MANHOLE, 0.18, CZ));
      this.toast('BACK ON TOP', 'The street never saw you');
      return;
    }
    if (this.inside && !this.shifting && this.nearShelf(p) >= 0) {
      for (let i = 0; i < SHELVES.length; i++) this.takenAt[i] = 0;
      this.shifting = true; this.shiftIdx = 0; this.hold = 0; this.shiftLeft = SHIFT_SECS;
      this.toast('HARVEST SHIFT', 'Pick the 8 glowing caps in order - hold E for 2 s at each');
      return;
    }
    if (this.inside && Math.hypot(p.x - RACK[0], p.z - RACK[1]) < 2.6) {
      if (this.game.time < this.kitCdUntil) { this.toast('SPORE KIT', 'Already one in your pocket'); return; }
      if (this.game.player.cash < 10) { this.toast('NEED 10 DOLLARS', 'The drying rack keeps the kit'); return; }
      this.game.bus.emit('cash', { amount: -10, reason: 'Spore kit' });
      this.heal(10);
      this.bonusUntil = this.game.time + 600;
      this.kitCdUntil = this.game.time + 30;
      this.toast('SPORE KIT', '+10 HP and +10% on the next harvest');
    }
  }
}

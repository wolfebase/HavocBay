/**
 * S42 - The undercity: an explorable storm sewer. A walkable tunnel 6 m below
 * the blocks from (41,-369) to (205,-369): a 7 m main run with three widened
 * chambers (ladder chambers at x=82 and x=164, treasure chamber at x=123),
 * running water, dripping pipes, 12 rats, 5 glowing tide pearls and one
 * submerged treasure chest. Manholes are E-teleports (Subway-style). During a
 * FlashFlood the water rises to the ceiling in 30 s: the first ladder drowns,
 * the second ladder is the only way out before washout. Lamp pools work at
 * any hour. Tunnel kit is one merged mesh, rats / pearls are InstancedMeshes,
 * portal-culled when the player is above ground and > 30 m from either ladder.
 * No CC0 textures were reachable this pass, so everything is vertex-coloured
 * procedural (the material is a plain MeshStandardMaterial, easy to swap).
 */
import * as THREE from 'three';
import { mats } from '../render/Mats';
import RAPIER from '@dimforge/rapier3d-compat';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { goThrough } from './belowGround';

const CZ = -369;                 // tunnel centreline z
const FLOOR = -6;                // tunnel floor top
const CEIL = -2.5;               // tunnel ceiling underside
const X0 = 36, X1 = 210;         // tunnel extent
const HALF = 3.5;                // main-run half width
const LADDERS = [82, 164];       // manhole x positions
const RESPAWN_MS = 20 * 60 * 1000;
const N_RATS = 12, N_PEARLS = 5;

const CHAMBERS: { x0: number; x1: number; half: number }[] = [
  { x0: 74, x1: 90, half: 7 },   // ladder chamber A
  { x0: 114, x1: 132, half: 8 }, // treasure chamber
  { x0: 156, x1: 172, half: 7 }, // ladder chamber B
];
const SEGMENTS: [number, number][] = [[X0, 74], [90, 114], [132, 156], [172, X1]];
const PEARL_SPOTS: [number, number][] = [[82, CZ - 5.5], [100, CZ + 1.5], [123, CZ + 4.5], [145, CZ - 1.5], [164, CZ - 4.5]];
const CHEST = { x: 123, z: CZ };

function paint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex);
  const n = g.attributes.position.count;
  const a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
function box(x: number, y: number, z: number, sx: number, sy: number, sz: number, hex: number, ry = 0): THREE.BufferGeometry {
  const g = new THREE.BoxGeometry(sx, sy, sz);
  if (ry) g.rotateY(ry);
  g.translate(x, y, z);
  return paint(g, hex);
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

export class Sewer implements System {
  private group = new THREE.Group();       // underground (portal-culled)
  private surface = new THREE.Group();      // manholes (always drawn)
  private channel!: THREE.Mesh;
  private floodWater!: THREE.Mesh;
  private chest!: THREE.Mesh;
  private rats!: THREE.InstancedMesh;
  private pearls!: THREE.InstancedMesh;
  private drips!: THREE.Points;
  private dripPos!: Float32Array;
  private lights: THREE.PointLight[] = [];
  private hint: HTMLDivElement;
  private visible = false;
  private inside = false;
  private floodLevel = 0;                  // 0..1, rises during FlashFlood
  private floodActive = false;
  private floodPoll = 0;
  private washoutT = 0;
  private pearlTakenAt = new Float64Array(N_PEARLS);
  private chestTakenAt = 0;
  private chestOpen = false;
  private ratX = new Float32Array(N_RATS);
  private ratZ = new Float32Array(N_RATS);
  private ratYaw = new Float32Array(N_RATS);
  private ratTx = new Float32Array(N_RATS);
  private ratTz = new Float32Array(N_RATS);
  private ratFlee = new Float32Array(N_RATS);
  private tmpMat = new THREE.Matrix4();
  private tmpQuat = new THREE.Quaternion();
  private tmpEuler = new THREE.Euler();
  private tmpPos = new THREE.Vector3();
  private tmpScale = new THREE.Vector3(1, 1, 1);
  private _lastHint = '\n';
  private _hintOn = false;
  private _floodWarned = false;
  private setHint(text: string) { if (text !== this._lastHint) { this._lastHint = text; this.hint.textContent = text; } const on = !!text; if (on !== this._hintOn) { this._hintOn = on; this.hint.style.opacity = on ? '1' : '0'; } }

  constructor(private game: Game) {
    (game as any).sewer = this;
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#a8e6ff;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center;white-space:pre-line';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);

    this.buildTunnel();
    this.buildSurface();
    this.buildWater();
    this.buildRats();
    this.buildPearls();
    this.buildChest();
    this.buildDrips();
    for (const lx of [62, 123, 184]) {
      const l = new THREE.PointLight(0xffd9a0, 0, 20, 1.6);
      l.position.set(lx, CEIL + 0.7, CZ);
      this.lights.push(l);
      this.group.add(l);
    }
    this.group.visible = false;
    this.group.name = 'sewer-tunnel';
    this.game.gfx.scene.add(this.group, this.surface);
    this.addColliders();
    const rng = mulberry32(42042);
    for (let i = 0; i < N_RATS; i++) {
      this.ratX[i] = 45 + rng() * 155;
      this.ratZ[i] = CZ + (rng() * 2 - 1) * 2.5;
      this.ratTx[i] = this.ratX[i]; this.ratTz[i] = this.ratZ[i];
    }
  }

  debug() {
    let pearls = 0;
    for (let i = 0; i < N_PEARLS; i++) if (!this.pearlTakenAt[i]) pearls++;
    const p = this.game.player.position;
    return {
      active: this.inside || this.floodLevel > 0, visible: this.visible, inside: this.inside,
      pearls, chest: this.chestOpen, flood: +this.floodLevel.toFixed(2), floodActive: this.floodActive,
      rats: N_RATS, playerY: +p.y.toFixed(1),
      distLadder: +Math.min(...LADDERS.map((x) => Math.hypot(p.x - x, p.z - CZ))).toFixed(1),
    };
  }

  private solid(cx: number, cy: number, cz: number, hx: number, hy: number, hz: number) {
    this.game.world.createCollider(RAPIER.ColliderDesc.cuboid(hx, hy, hz).setTranslation(cx, cy, cz).setFriction(0.9));
  }

  private addColliders() {
    const addSeg = (x0: number, x1: number, half: number) => {
      const cx = (x0 + x1) / 2, len = x1 - x0;
      this.solid(cx, FLOOR - 0.25, CZ, len / 2 + 0.3, 0.25, half + 0.3);            // floor
      this.solid(cx, CEIL + 0.25, CZ, len / 2 + 0.3, 0.25, half + 0.3);              // ceiling
      this.solid(cx, (FLOOR + CEIL) / 2, CZ - half - 0.15, len / 2, (CEIL - FLOOR) / 2, 0.15); // walls
      this.solid(cx, (FLOOR + CEIL) / 2, CZ + half + 0.15, len / 2, (CEIL - FLOOR) / 2, 0.15);
    };
    for (const [a, b] of SEGMENTS) addSeg(a, b, HALF);
    for (const c of CHAMBERS) {
      addSeg(c.x0, c.x1, c.half);
      // end walls across the chamber width
      this.solid(c.x0 - 0.15, (FLOOR + CEIL) / 2, CZ, 0.15, (CEIL - FLOOR) / 2, c.half + 0.3);
      this.solid(c.x1 + 0.15, (FLOOR + CEIL) / 2, CZ, 0.15, (CEIL - FLOOR) / 2, c.half + 0.3);
    }
  }

  private buildTunnel() {
    const parts: THREE.BufferGeometry[] = [];
    const CONC = 0x5c6066, DARK = 0x3d4147, FLOORC = 0x494d52, RUST = 0x6e4a2f, GRATE = 0x2c2f33;
    for (const [a, b] of SEGMENTS) {
      const cx = (a + b) / 2, len = b - a;
      parts.push(box(cx, FLOOR - 0.1, CZ, len, 0.2, HALF * 2 + 0.4, FLOORC));
      parts.push(box(cx, CEIL + 0.1, CZ, len, 0.2, HALF * 2 + 0.4, CONC));
      parts.push(box(cx, (FLOOR + CEIL) / 2, CZ - HALF - 0.15, len, CEIL - FLOOR, 0.3, CONC));
      parts.push(box(cx, (FLOOR + CEIL) / 2, CZ + HALF + 0.15, len, CEIL - FLOOR, 0.3, CONC));
      for (let x = Math.ceil(a / 8) * 8; x < b; x += 8) { // ribs
        parts.push(box(x, (FLOOR + CEIL) / 2, CZ - HALF + 0.12, 0.28, CEIL - FLOOR, 0.24, DARK));
        parts.push(box(x, (FLOOR + CEIL) / 2, CZ + HALF - 0.12, 0.28, CEIL - FLOOR, 0.24, DARK));
        parts.push(box(x, CEIL - 0.12, CZ, 0.28, 0.24, HALF * 2, DARK));
      }
    }
    for (const c of CHAMBERS) {
      const cx = (c.x0 + c.x1) / 2, len = c.x1 - c.x0;
      parts.push(box(cx, FLOOR - 0.1, CZ, len, 0.2, c.half * 2 + 0.4, 0x42464c));
      parts.push(box(cx, CEIL + 0.1, CZ, len, 0.2, c.half * 2 + 0.4, CONC));
      parts.push(box(cx, (FLOOR + CEIL) / 2, CZ - c.half - 0.15, len, CEIL - FLOOR, 0.3, CONC));
      parts.push(box(cx, (FLOOR + CEIL) / 2, CZ + c.half + 0.15, len, CEIL - FLOOR, 0.3, CONC));
      parts.push(box(c.x0 - 0.15, (FLOOR + CEIL) / 2, CZ, 0.3, CEIL - FLOOR, c.half * 2 + 0.3, CONC));
      parts.push(box(c.x1 + 0.15, (FLOOR + CEIL) / 2, CZ, 0.3, CEIL - FLOOR, c.half * 2 + 0.3, CONC));
      // chamber wall staining + a bench of rubble
      parts.push(box(cx, FLOOR + 0.35, CZ - c.half + 0.5, len * 0.6, 0.7, 0.5, 0x55504a));
      parts.push(box(cx + len * 0.25, FLOOR + 0.2, CZ + c.half - 0.6, 2.2, 0.4, 0.8, 0x4a4038));
    }
    // long pipes along the ceiling
    for (const dz of [-1.9, 1.9]) {
      const pipe = new THREE.CylinderGeometry(0.18, 0.18, X1 - X0, 8).rotateZ(Math.PI / 2).translate((X0 + X1) / 2, CEIL - 0.28, CZ + dz);
      parts.push(paint(pipe, RUST));
    }
    for (let x = 52; x < X1; x += 18) { // short drip drops from the pipes
      parts.push(cyl(x, CEIL - 0.5, CZ - 1.9, 0.07, 0.5, GRATE, 5));
      parts.push(cyl(x + 9, CEIL - 0.5, CZ + 1.9, 0.07, 0.5, GRATE, 5));
    }
    // ladders in both ladder chambers
    for (const lx of LADDERS) {
      for (const dx of [-0.35, 0.35]) parts.push(cyl(lx + dx, -3, CZ, 0.05, 6, GRATE, 5));
      for (let y = -5.5; y < 0; y += 0.45) parts.push(box(lx, y, CZ, 0.8, 0.07, 0.12, GRATE));
    }
    // lamp fittings (emissive handled by the PointLights + a bright cap)
    for (const lx of [62, 123, 184]) {
      parts.push(box(lx, CEIL - 0.18, CZ, 0.9, 0.12, 0.4, DARK));
      parts.push(box(lx, CEIL - 0.3, CZ, 0.7, 0.08, 0.28, 0xffe6b0));
    }
    const mesh = new THREE.Mesh(mergeGeometries(parts, false)!, mats.std({ vertexColors: true, roughness: 0.92, metalness: 0.05 }));
    mesh.name = 'sewer-tunnel-kit';
    mesh.receiveShadow = true;
    this.group.add(mesh);
  }

  private buildSurface() {
    const parts: THREE.BufferGeometry[] = [];
    for (const lx of LADDERS) {
      parts.push(cyl(lx, 0.2, CZ, 1.15, 0.12, 0x2c2f33, 14));
      parts.push(cyl(lx, 0.28, CZ, 0.95, 0.08, 0x16181b, 14));
      for (let i = -2; i <= 2; i++) parts.push(box(lx + i * 0.36, 0.3, CZ, 0.14, 0.05, 1.7, 0x555a60));
      parts.push(box(lx, 0.3, CZ, 1.9, 0.05, 0.14, 0x555a60));
      parts.push(box(lx, 0.3, CZ, 0.14, 0.05, 1.9, 0x555a60));
    }
    const mesh = new THREE.Mesh(mergeGeometries(parts, false)!, mats.std({ vertexColors: true, roughness: 0.6, metalness: 0.6 }));
    mesh.name = 'sewer-manholes';
    this.surface.add(mesh);
  }

  private buildWater() {
    const mat = mats.unique({ color: 0x1c4250, roughness: 0.15, metalness: 0.1, transparent: true, opacity: 0.85 });
    this.channel = new THREE.Mesh(new THREE.PlaneGeometry(X1 - X0, 2.4).rotateX(-Math.PI / 2), mat);
    this.channel.position.set((X0 + X1) / 2, FLOOR + 0.08, CZ);
    this.channel.name = 'sewer-channel';
    const floodMat = mats.unique({ color: 0x14303c, roughness: 0.2, transparent: true, opacity: 0 });
    this.floodWater = new THREE.Mesh(new THREE.PlaneGeometry(X1 - X0, HALF * 2).rotateX(-Math.PI / 2), floodMat);
    this.floodWater.position.set((X0 + X1) / 2, FLOOR + 0.12, CZ);
    this.floodWater.name = 'sewer-flood';
    this.group.add(this.channel, this.floodWater);
  }

  private buildRats() {
    const parts: THREE.BufferGeometry[] = [];
    parts.push(paint(new THREE.SphereGeometry(1, 8, 6).scale(0.24, 0.14, 0.34), 0x4a423c));
    const tail = new THREE.CylinderGeometry(0.02, 0.03, 0.5, 4).rotateX(Math.PI / 2).translate(0, 0.05, -0.5);
    parts.push(paint(tail, 0x8a7a6a));
    for (const s of [-1, 1]) parts.push(paint(new THREE.SphereGeometry(0.06, 6, 5).translate(s * 0.12, 0.14, 0.28), 0x2a241f));
    const geo = mergeGeometries(parts, false)!;
    this.rats = new THREE.InstancedMesh(geo, mats.std({ vertexColors: true, roughness: 0.9 }), N_RATS);
    this.rats.name = 'sewer-rats';
    this.rats.frustumCulled = false;
    this.rats.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.group.add(this.rats);
  }

  private buildPearls() {
    this.pearls = new THREE.InstancedMesh(
      new THREE.SphereGeometry(0.22, 10, 8),
      mats.std({ color: 0xffd7f0, emissive: 0xff8fd0, emissiveIntensity: 2.2, roughness: 0.2 }),
      N_PEARLS);
    this.pearls.name = 'sewer-pearls';
    this.pearls.frustumCulled = false;
    this.pearls.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.group.add(this.pearls);
  }

  private buildChest() {
    const parts: THREE.BufferGeometry[] = [
      paint(new THREE.BoxGeometry(1.0, 0.45, 0.65).translate(0, 0.22, 0), 0x6b4423),
      paint(new THREE.BoxGeometry(1.0, 0.22, 0.67).translate(0, 0.55, 0), 0x7d5028),
      paint(new THREE.BoxGeometry(1.04, 0.08, 0.69).translate(0, 0.47, 0), 0xc9a227),
      paint(new THREE.BoxGeometry(0.2, 0.18, 0.06).translate(0, 0.44, 0.36), 0xffd25a),
      paint(new THREE.BoxGeometry(1.4, 0.18, 1.0).translate(0, 0.09, 0), 0x55504a),
    ];
    this.chest = new THREE.Mesh(mergeGeometries(parts, false)!, mats.std({ vertexColors: true, roughness: 0.6, metalness: 0.25 }));
    this.chest.name = 'sewer-chest';
    this.chest.position.set(CHEST.x, FLOOR, CHEST.z);
    this.group.add(this.chest);
  }

  private buildDrips() {
    const N = 48;
    this.dripPos = new Float32Array(N * 3);
    const rng = mulberry32(777);
    for (let i = 0; i < N; i++) {
      this.dripPos[i * 3] = 45 + rng() * 160;
      this.dripPos[i * 3 + 1] = CEIL - 0.3 - rng() * 2.2;
      this.dripPos[i * 3 + 2] = CZ + (rng() < 0.5 ? -1.9 : 1.9);
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(this.dripPos, 3));
    this.drips = new THREE.Points(geo, new THREE.PointsMaterial({ color: 0x9fd8ff, size: 0.09, transparent: true, opacity: 0.8 }));
    this.drips.name = 'sewer-drips';
    this.drips.frustumCulled = false;
    this.group.add(this.drips);
  }

  private setInst(i: number, x: number, y: number, z: number, yaw: number, s = 1) {
    this.tmpPos.set(x, y, z);
    this.tmpEuler.set(0, yaw, 0);
    this.tmpQuat.setFromEuler(this.tmpEuler);
    this.tmpScale.setScalar(s);
    this.tmpMat.compose(this.tmpPos, this.tmpQuat, this.tmpScale);
    return this.tmpMat;
  }

  private nearLadder(p: THREE.Vector3) {
    for (const lx of LADDERS) if (Math.hypot(p.x - lx, p.z - CZ) < 2.4) return lx;
    return -1;
  }

  update(dt: number) {
    if (dt <= 0) return;
    const p = this.game.player.position;
    const cam = this.game.gfx.camera.position;
    this.inside = p.y < -2 && p.x > X0 - 4 && p.x < X1 + 4 && Math.abs(p.z - CZ) < 9;
    const nearCam = Math.abs(cam.y - FLOOR) < 4 && cam.x > X0 - 40 && cam.x < X1 + 40 && Math.abs(cam.z - CZ) < 40;
    const nearSurface = Math.hypot(p.x - LADDERS[0], p.z - CZ) < 30 || Math.hypot(p.x - LADDERS[1], p.z - CZ) < 30;
    const wantVisible = this.inside || nearCam || nearSurface;
    if (wantVisible !== this.visible) {
      this.visible = wantVisible;
      this.group.visible = wantVisible;
      for (const l of this.lights) l.intensity = wantVisible ? 2.4 : 0;
    }
    if (!this.visible) { this.setHint(''); return; }

    // FlashFlood poll (throttled; debug() allocates a small object)
    this.floodPoll -= dt;
    if (this.floodPoll <= 0) {
      this.floodPoll = 0.25;
      this.floodActive = !!(this.game as any).flashFlood?.debug?.().active;
    }
    if (this.floodActive && this.floodLevel < 1) {
      this.floodLevel = Math.min(1, this.floodLevel + dt / 30);
      if (this.inside && !this._floodWarned) { this._floodWarned = true; this.game.bus.emit('toast', { big: 'THE SEWER IS FLOODING', small: 'Only the far ladder (x=164) still climbs out!' }); }
    } else {
      if (this.floodLevel >= 1) this._floodWarned = false;
      if (!this.floodActive && this.floodLevel > 0) this.floodLevel = Math.max(0, this.floodLevel - dt / 45);
    }
    const fm = this.floodWater.material as THREE.MeshStandardMaterial;
    fm.opacity = this.floodLevel * 0.88;
    this.floodWater.position.y = FLOOR + 0.12 + this.floodLevel * (CEIL - FLOOR - 0.4);
    this.floodWater.visible = this.floodLevel > 0.01;
    this.channel.visible = this.floodLevel < 0.7;

    // washout: full flood + no escape for a grace period
    if (this.inside && this.floodLevel >= 1) {
      this.washoutT += dt;
      if (this.washoutT > 8) {
        this.washoutT = 0;
        goThrough(this.game, this.tmpPos.set(0, 0.5, -287));
        this.game.bus.emit('toast', { big: 'WASHED OUT!', small: 'The flood flushed you out to the canal.' });
        return;
      }
    } else this.washoutT = 0;

    // drips + channel shimmer
    for (let i = 0; i < this.dripPos.length / 3; i++) {
      let y = this.dripPos[i * 3 + 1] - dt * 1.6;
      if (y < FLOOR + 0.15) y = CEIL - 0.3;
      this.dripPos[i * 3 + 1] = y;
    }
    (this.drips.geometry.attributes.position as THREE.BufferAttribute).needsUpdate = true;
    (this.channel.material as THREE.MeshStandardMaterial).opacity = 0.8 + Math.sin(this.game.time * 1.7) * 0.08;

    // respawns
    const now = performance.now();
    for (let i = 0; i < N_PEARLS; i++) if (this.pearlTakenAt[i] && now - this.pearlTakenAt[i] > RESPAWN_MS) this.pearlTakenAt[i] = 0;
    if (this.chestTakenAt && now - this.chestTakenAt > RESPAWN_MS) { this.chestTakenAt = 0; this.chestOpen = false; }
    this.chestOpen = !!this.chestTakenAt;
    this.chest.visible = !this.chestTakenAt;

    // rats: wander, scatter from the player
    for (let i = 0; i < N_RATS; i++) {
      const dx = this.ratTx[i] - this.ratX[i], dz = this.ratTz[i] - this.ratZ[i];
      if (Math.hypot(dx, dz) < 0.5 || Math.random() < 0.002) {
        const rng = Math.random;
        this.ratTx[i] = Math.max(X0 + 4, Math.min(X1 - 4, this.ratX[i] + (rng() * 2 - 1) * 16));
        this.ratTz[i] = CZ + (rng() * 2 - 1) * 2.6;
      }
      let sp = 1.1;
      if (this.inside && Math.hypot(p.x - this.ratX[i], p.z - this.ratZ[i]) < 6) {
        this.ratFlee[i] = 1.2;
        this.ratTx[i] = this.ratX[i] + Math.sign(this.ratX[i] - p.x || 1) * 8;
        this.ratTz[i] = CZ + Math.sign(this.ratZ[i] - p.z || 1) * 2.5;
        sp = 4.2;
      }
      this.ratFlee[i] = Math.max(0, this.ratFlee[i] - dt);
      const d = Math.hypot(this.ratTx[i] - this.ratX[i], this.ratTz[i] - this.ratZ[i]);
      if (d > 0.1) {
        const want = Math.atan2(this.ratTx[i] - this.ratX[i], this.ratTz[i] - this.ratZ[i]);
        let dy = want - this.ratYaw[i];
        dy = Math.atan2(Math.sin(dy), Math.cos(dy));
        this.ratYaw[i] += THREE.MathUtils.clamp(dy, -6 * dt, 6 * dt);
        this.ratX[i] += Math.sin(this.ratYaw[i]) * sp * dt;
        this.ratZ[i] += Math.cos(this.ratYaw[i]) * sp * dt;
      }
      this.rats.setMatrixAt(i, this.setInst(i, this.ratX[i], FLOOR + 0.08, this.ratZ[i], this.ratYaw[i]));
    }
    this.rats.instanceMatrix.needsUpdate = true;

    // pearls bob / hide
    for (let i = 0; i < N_PEARLS; i++) {
      const taken = !!this.pearlTakenAt[i];
      this.pearls.setMatrixAt(i, this.setInst(i, PEARL_SPOTS[i][0], FLOOR + 0.85 + Math.sin(this.game.time * 2 + i * 1.3) * 0.12, PEARL_SPOTS[i][1], this.game.time * 2 + i, taken ? 0.001 : 1));
    }
    this.pearls.instanceMatrix.needsUpdate = true;

    // surface blips
    if (!this.inside && p.y > -1) {
      for (const lx of LADDERS) if (Math.hypot(p.x - lx, p.z - CZ) < 150) this.game.frameBlips.push({ x: lx, z: CZ, color: '#9fe8ff' });
    }

    // interactions
    const onFoot = !this.game.player.vehicle;
    let text = '';
    const lx = this.nearLadder(p);
    if (onFoot && lx > 0 && p.y > -1) text = `E - Drop down the manhole ladder (x=${lx})`;
    else if (onFoot && lx > 0 && this.inside) {
      text = this.floodLevel > 0.35 && lx === LADDERS[0] ? `Ladder x=${lx} is drowned - use x=164!` : `E - Climb out of the manhole (x=${lx})`;
    } else if (onFoot && this.inside) {
      for (let i = 0; i < N_PEARLS; i++) if (!this.pearlTakenAt[i] && Math.hypot(p.x - PEARL_SPOTS[i][0], p.z - PEARL_SPOTS[i][1]) < 2.2) text = 'E - Take the glowing tide pearl (+250 dollars)';
      if (!text && !this.chestTakenAt && Math.hypot(p.x - CHEST.x, p.z - CHEST.z) < 2.6) text = 'E - Crack open the submerged chest (+1000 dollars)';
    }
    this.setHint(text);
    if (!onFoot || !this.game.input.pressed('KeyE') || !text) return;
    if (lx > 0 && p.y > -1) {
      goThrough(this.game, this.tmpPos.set(lx, FLOOR, CZ + 1));
      this.game.bus.emit('toast', { big: 'DOWN THE MANHOLE', small: 'Lamp pools light the way - grab the pearls.' });
      return;
    }
    if (lx > 0 && this.inside) {
      if (this.floodLevel > 0.35 && lx === LADDERS[0]) {
        this.game.bus.emit('toast', { big: 'DROWNED OUT', small: 'This ladder is underwater - run to x=164!' });
        return;
      }
      goThrough(this.game, this.tmpPos.set(lx, 0.18, CZ));
      this.game.bus.emit('toast', { big: 'BACK ON TOP', small: 'The street never saw you.' });
      return;
    }
    for (let i = 0; i < N_PEARLS; i++) {
      if (!this.pearlTakenAt[i] && Math.hypot(p.x - PEARL_SPOTS[i][0], p.z - PEARL_SPOTS[i][1]) < 2.2) {
        this.pearlTakenAt[i] = now;
        this.game.bus.emit('cash', { amount: 250, reason: 'Tide pearl' });
        this.game.bus.emit('toast', { big: 'TIDE PEARL!', small: '+250 dollars - it glows for a reason' });
        return;
      }
    }
    if (!this.chestTakenAt && Math.hypot(p.x - CHEST.x, p.z - CHEST.z) < 2.6) {
      this.chestTakenAt = now;
      this.game.bus.emit('cash', { amount: 1000, reason: 'Sewer treasure chest' });
      this.game.bus.emit('toast', { big: 'SEWER TREASURE!', small: '+1000 dollars - mind the rats' });
    }
  }
}

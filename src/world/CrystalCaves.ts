/**
 * S396 - The Crystal Caves: a walkable underground level 12 m below Sunset
 * Shore (z=369), with 3 ladder shafts at x=41, 164 and 287, 5 widened
 * chambers joined by narrow passages, glowing crystal clusters, 20 bats,
 * a stream, a zipline between the two far shafts, and 8 collectible
 * crystal shards (150 dollars each, one set per in-game day). During heavy
 * rain the caves flood to chest height over 60 s and only the entry shaft
 * still climbs out. Cave kit is one merged mesh, shards and bats are
 * InstancedMeshes, portal-culled when the player is above ground and
 * > 30 m from every shaft. Procedural only (no CC0 download reachable
 * this pass); materials are plain vertex-coloured standards.
 */
import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { goThrough } from './belowGround';
import { mats } from '../render/Mats';

const CZ = 369;
const FLOOR = -12;
const CEIL = -8.5;
const SHAFTS = [41, 164, 287];
const X0 = 36, X1 = 292;
const N_BATS = 20, N_SHARDS = 8;
const CHAMBERS: { x: number; half: number; len: number }[] = [
  { x: 41, half: 6, len: 16 }, { x: 102, half: 5, len: 14 }, { x: 164, half: 7, len: 18 },
  { x: 226, half: 5, len: 14 }, { x: 287, half: 6, len: 16 },
];
const SEGMENTS: [number, number][] = [[49, 95], [109, 155], [173, 219], [233, 279]];
const SHARDS: [number, number][] = [
  [41, CZ - 3], [102, CZ + 2.5], [164, CZ - 4], [226, CZ - 2.5],
  [287, CZ + 3], [72, CZ + 1.5], [196, CZ - 1.5], [256, CZ + 1],
];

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
function cone(x: number, y: number, z: number, r: number, h: number, hex: number, flip = false): THREE.BufferGeometry {
  const g = new THREE.ConeGeometry(r, h, 7);
  if (flip) g.rotateX(Math.PI);
  return paint(g.translate(x, y, z), hex);
}
function cyl(x: number, y: number, z: number, r: number, h: number, hex: number, seg = 8): THREE.BufferGeometry {
  return paint(new THREE.CylinderGeometry(r, r, h, seg).translate(x, y, z), hex);
}
function rng32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export class CrystalCaves implements System {
  private group = new THREE.Group();
  private surface = new THREE.Group();
  private stream!: THREE.Mesh;
  private floodWater!: THREE.Mesh;
  private shards!: THREE.InstancedMesh;
  private bats!: THREE.InstancedMesh;
  private lights: THREE.PointLight[] = [];
  private hint: HTMLDivElement;
  private visible = false;
  private inside = false;
  private flood = 0;
  private floodActive = false;
  private floodPoll = 0;
  private washoutT = 0;
  private entryShaft = 164;
  private shardTaken = new Uint8Array(N_SHARDS);
  private prevTod = -1;
  private batHome = new Float32Array(N_BATS * 3);
  private batPhase = new Float32Array(N_BATS);
  private batSpeed = new Float32Array(N_BATS);
  private zipT = -1;
  private zipFrom = 0;
  private zipTo = 0;
  private tmpMat = new THREE.Matrix4();
  private tmpQuat = new THREE.Quaternion();
  private tmpEuler = new THREE.Euler();
  private tmpPos = new THREE.Vector3();
  private tmpScale = new THREE.Vector3(1, 1, 1);
  private _lastHint = '\n';
  private _hintOn = false;
  private setHint(text: string) { if (text !== this._lastHint) { this._lastHint = text; this.hint.textContent = text; } const on = !!text; if (on !== this._hintOn) { this._hintOn = on; this.hint.style.opacity = on ? '1' : '0'; } }

  constructor(private game: Game) {
    (game as any).caves = this;
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#b8fff0;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center;white-space:pre-line';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    this.buildCave();
    this.buildSurface();
    this.buildWater();
    this.buildShards();
    this.buildBats();
    for (const cx of [102, 164, 226]) {
      const l = new THREE.PointLight(0x9fffe8, 0, 26, 1.5);
      l.position.set(cx, CEIL + 0.8, CZ);
      this.lights.push(l);
      this.group.add(l);
    }
    this.group.visible = false;
    this.group.name = 'crystal-caves';
    this.surface.name = 'crystal-caves-surface';
    this.game.gfx.scene.add(this.group, this.surface);
    this.addColliders();
    const rng = rng32(396396);
    for (let i = 0; i < N_BATS; i++) {
      const c = CHAMBERS[i % CHAMBERS.length];
      this.batHome[i * 3] = c.x + (rng() * 2 - 1) * 3;
      this.batHome[i * 3 + 1] = -10.4 + rng() * 0.6;
      this.batHome[i * 3 + 2] = CZ + (rng() * 2 - 1) * 2.5;
      this.batPhase[i] = rng() * Math.PI * 2;
      this.batSpeed[i] = 0.5 + rng() * 0.7;
    }
  }

  debug() {
    let shards = 0;
    for (let i = 0; i < N_SHARDS; i++) if (!this.shardTaken[i]) shards++;
    return {
      active: this.inside || this.flood > 0, visible: this.visible, inside: this.inside,
      shards, bats: N_BATS, flood: +this.flood.toFixed(2), floodActive: this.floodActive,
      ziplining: this.zipT >= 0, entryShaft: this.entryShaft,
    };
  }

  private solid(cx: number, cy: number, cz: number, hx: number, hy: number, hz: number) {
    this.game.world.createCollider(RAPIER.ColliderDesc.cuboid(hx, hy, hz).setTranslation(cx, cy, cz).setFriction(0.9));
  }

  private addColliders() {
    const run = (x0: number, x1: number, half: number) => {
      const cx = (x0 + x1) / 2, len = x1 - x0, mid = (FLOOR + CEIL) / 2;
      this.solid(cx, FLOOR - 0.25, CZ, len / 2 + 0.3, 0.25, half + 0.3);
      this.solid(cx, CEIL + 0.25, CZ, len / 2 + 0.3, 0.25, half + 0.3);
      this.solid(cx, mid, CZ - half - 0.15, len / 2, (CEIL - FLOOR) / 2, 0.15);
      this.solid(cx, mid, CZ + half + 0.15, len / 2, (CEIL - FLOOR) / 2, 0.15);
    };
    for (const [a, b] of SEGMENTS) run(a, b, 3.5);
    for (const c of CHAMBERS) {
      run(c.x - c.len / 2, c.x + c.len / 2, c.half);
      const mid = (FLOOR + CEIL) / 2;
      this.solid(c.x - c.len / 2 - 0.15, mid, CZ, 0.15, (CEIL - FLOOR) / 2, c.half + 0.3);
      this.solid(c.x + c.len / 2 + 0.15, mid, CZ, 0.15, (CEIL - FLOOR) / 2, c.half + 0.3);
    }
  }

  private buildCave() {
    const parts: THREE.BufferGeometry[] = [];
    const ROCK = 0x4a4a52, DARK = 0x38383f, SAND = 0x6b6250, RUST = 0x5a4a34;
    const runs: [number, number, number][] = [
      ...SEGMENTS.map(([a, b]) => [a, b, 3.5] as [number, number, number]),
      ...CHAMBERS.map((c) => [c.x - c.len / 2, c.x + c.len / 2, c.half] as [number, number, number]),
    ];
    for (const [a, b, half] of runs) {
      const cx = (a + b) / 2, len = b - a, mid = (FLOOR + CEIL) / 2;
      parts.push(box(cx, FLOOR - 0.1, CZ, len, 0.2, half * 2 + 0.4, SAND));
      parts.push(box(cx, CEIL + 0.1, CZ, len, 0.2, half * 2 + 0.4, ROCK));
      parts.push(box(cx, mid, CZ - half - 0.15, len, CEIL - FLOOR, 0.3, ROCK));
      parts.push(box(cx, mid, CZ + half + 0.15, len, CEIL - FLOOR, 0.3, ROCK));
      parts.push(box(cx, mid, CZ - half + 0.05, len, CEIL - FLOOR, 0.12, DARK));
      parts.push(box(cx, mid, CZ + half - 0.05, len, CEIL - FLOOR, 0.12, DARK));
    }
    const rng = rng32(1234);
    for (let x = X0 + 4; x < X1; x += 7) {
      const z = CZ + (rng() * 2 - 1) * 2.4;
      if (rng() < 0.55) parts.push(cone(x, CEIL - 0.5, z, 0.18 + rng() * 0.22, 0.9 + rng() * 1.1, DARK, true));
      if (rng() < 0.45) parts.push(cone(x, FLOOR + 0.35, CZ + (rng() * 2 - 1) * 2.6, 0.2 + rng() * 0.25, 0.7 + rng() * 0.8, SAND));
    }
    for (const c of CHAMBERS) {
      parts.push(cyl(c.x - c.len / 2 + 2, (FLOOR + CEIL) / 2, CZ - c.half + 0.8, 0.45, CEIL - FLOOR - 0.2, ROCK, 9));
      parts.push(cyl(c.x + c.len / 2 - 2, (FLOOR + CEIL) / 2, CZ + c.half - 0.8, 0.45, CEIL - FLOOR - 0.2, ROCK, 9));
    }
    for (const sx of SHAFTS) { // ladder shafts + rails
      for (const dx of [-0.35, 0.35]) parts.push(cyl(sx + dx, -6, CZ, 0.05, 12, RUST, 5));
      for (let y = -11.5; y < 0; y += 0.45) parts.push(box(sx, y, CZ, 0.8, 0.07, 0.12, RUST));
      parts.push(box(sx, CEIL - 0.2, CZ, 1.6, 0.15, 1.6, DARK));
    }
    // zipline cable between the far shafts (41 <-> 287)
    const cable = new THREE.BoxGeometry(SHAFTS[2] - SHAFTS[0], 0.06, 0.06).rotateZ(0).translate((SHAFTS[0] + SHAFTS[2]) / 2, -10.0, CZ);
    parts.push(paint(cable, 0x9aa4a8));
    for (const sx of [SHAFTS[0], SHAFTS[2]]) {
      parts.push(cyl(sx, -9.6, CZ, 0.5, 1.4, RUST, 8));
      parts.push(box(sx, -11.6, CZ, 1.4, 0.5, 1.4, 0x7a6a4a));
    }
    const kit = new THREE.Mesh(mergeGeometries(parts, false)!, mats.std({ vertexColors: true, roughness: 0.95 }));
    kit.name = 'crystal-caves-kit';
    kit.receiveShadow = true;
    this.group.add(kit);
    // glowing crystal clusters (separate draw: emissive)
    const gems: THREE.BufferGeometry[] = [];
    for (let i = 0; i < 36; i++) {
      const c = CHAMBERS[i % CHAMBERS.length];
      const x = c.x + (rng() * 2 - 1) * (c.len / 2 - 1.5);
      const z = CZ + (rng() * 2 - 1) * (c.half - 1.2);
      const y = FLOOR + 0.35;
      const g = new THREE.OctahedronGeometry(0.28 + rng() * 0.3, 0);
      g.scale(1, 1.9, 1); g.translate(x, y, z);
      gems.push(g);
      const g2 = new THREE.OctahedronGeometry(0.16 + rng() * 0.14, 0);
      g2.scale(1, 1.7, 1); g2.translate(x + 0.45, y - 0.08, z + 0.3);
      gems.push(g2);
    }
    const gemMesh = new THREE.Mesh(mergeGeometries(gems, false)!, mats.std({ color: 0x7fffe9, emissive: 0x2fd8c0, emissiveIntensity: 1.1, roughness: 0.25, metalness: 0.1 }));
    gemMesh.name = 'crystal-caves-gems';
    this.group.add(gemMesh);
  }

  private buildSurface() {
    const parts: THREE.BufferGeometry[] = [];
    for (const sx of SHAFTS) {
      parts.push(cyl(sx, 0.2, CZ, 1.15, 0.12, 0x2c2f33, 14));
      parts.push(cyl(sx, 0.28, CZ, 0.95, 0.08, 0x16181b, 14));
      for (let i = -2; i <= 2; i++) parts.push(box(sx + i * 0.36, 0.3, CZ, 0.14, 0.05, 1.7, 0x555a60));
      parts.push(box(sx, 0.3, CZ, 1.9, 0.05, 0.14, 0x555a60));
      parts.push(box(sx, 0.3, CZ, 0.14, 0.05, 1.9, 0x555a60));
      parts.push(cyl(sx, 0.55, CZ - 1.6, 0.06, 0.9, 0x8a6a2f, 6));
      parts.push(box(sx, 1.05, CZ - 1.6, 1.3, 0.22, 0.1, 0x2fd8c0));
    }
    const mesh = new THREE.Mesh(mergeGeometries(parts, false)!, mats.std({ vertexColors: true, roughness: 0.6, metalness: 0.5, emissive: 0x0a3a34, emissiveIntensity: 0.4 }));
    mesh.name = 'crystal-caves-grates';
    this.surface.add(mesh);
  }

  private buildWater() {
    const streamMat = mats.unique({ color: 0x2a7a8c, roughness: 0.15, transparent: true, opacity: 0.85 });
    this.stream = new THREE.Mesh(new THREE.PlaneGeometry(X1 - X0, 1.6).rotateX(-Math.PI / 2), streamMat);
    this.stream.position.set((X0 + X1) / 2, FLOOR + 0.08, CZ);
    this.stream.name = 'crystal-caves-stream';
    const floodMat = mats.unique({ color: 0x1e4a56, roughness: 0.2, transparent: true, opacity: 0 });
    this.floodWater = new THREE.Mesh(new THREE.PlaneGeometry(X1 - X0, 13).rotateX(-Math.PI / 2), floodMat);
    this.floodWater.position.set((X0 + X1) / 2, FLOOR + 0.12, CZ);
    this.floodWater.name = 'crystal-caves-flood';
    this.group.add(this.stream, this.floodWater);
  }

  private buildShards() {
    this.shards = new THREE.InstancedMesh(
      new THREE.OctahedronGeometry(0.32, 0),
      mats.std({ color: 0xbffff4, emissive: 0x4dffd8, emissiveIntensity: 2.4, roughness: 0.15 }), N_SHARDS);
    this.shards.name = 'crystal-caves-shards';
    this.shards.frustumCulled = false;
    this.shards.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.group.add(this.shards);
  }

  private buildBats() {
    const parts: THREE.BufferGeometry[] = [];
    parts.push(paint(new THREE.SphereGeometry(1, 7, 5).scale(0.16, 0.11, 0.26), 0x2a2a30));
    for (const s of [-1, 1]) {
      const wing = new THREE.BoxGeometry(0.55, 0.03, 0.22).translate(s * 0.42, 0.03, 0);
      parts.push(paint(wing, 0x3a3a44));
    }
    const geo = mergeGeometries(parts, false)!;
    this.bats = new THREE.InstancedMesh(geo, mats.std({ vertexColors: true, roughness: 0.9, side: THREE.DoubleSide }), N_BATS);
    this.bats.name = 'crystal-caves-bats';
    this.bats.frustumCulled = false;
    this.bats.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.group.add(this.bats);
  }

  private setInst(i: number, x: number, y: number, z: number, yaw: number, s = 1) {
    this.tmpPos.set(x, y, z);
    this.tmpEuler.set(0, yaw, 0);
    this.tmpQuat.setFromEuler(this.tmpEuler);
    this.tmpScale.setScalar(s);
    this.tmpMat.compose(this.tmpPos, this.tmpQuat, this.tmpScale);
    return this.tmpMat;
  }

  private nearShaft(p: THREE.Vector3, r: number): number {
    for (const sx of SHAFTS) if (Math.hypot(p.x - sx, p.z - CZ) < r) return sx;
    return -1;
  }

  update(dt: number) {
    if (dt <= 0) return;
    const p = this.game.player.position;
    const cam = this.game.gfx.camera.position;
    this.inside = p.y < -2 && p.x > X0 - 4 && p.x < X1 + 4 && Math.abs(p.z - CZ) < 12;
    const nearCam = Math.abs(cam.y - FLOOR) < 5 && cam.x > X0 - 40 && cam.x < X1 + 40 && Math.abs(cam.z - CZ) < 40;
    const nearSurface = SHAFTS.some((sx) => Math.hypot(p.x - sx, p.z - CZ) < 30);
    const wantVisible = this.inside || nearCam || nearSurface;
    if (wantVisible !== this.visible) {
      this.visible = wantVisible;
      this.group.visible = wantVisible;
      for (const l of this.lights) l.intensity = wantVisible ? 2.4 : 0;
    }
    // new in-game day (timeOfDay wrap): fresh shard set
    const tod = this.game.gfx.timeOfDay;
    if (this.prevTod >= 0 && tod < this.prevTod) this.shardTaken.fill(0);
    this.prevTod = tod;
    if (!this.visible) { this.setHint(''); return; }

    // heavy rain poll (throttled)
    this.floodPoll -= dt;
    if (this.floodPoll <= 0) {
      this.floodPoll = 0.3;
      const wx = (this.game as any).weather;
      this.floodActive = wx?.name === 'storm' || (wx?.cur?.rain ?? 0) > 0.9 || this.game.gfx.wx.rain > 0.9;
    }
    if (this.floodActive && this.flood < 1) this.flood = Math.min(1, this.flood + dt / 60);
    else if (!this.floodActive && this.flood > 0) this.flood = Math.max(0, this.flood - dt / 60);
    const fm = this.floodWater.material as THREE.MeshStandardMaterial;
    fm.opacity = this.flood * 0.88;
    this.floodWater.position.y = FLOOR + 0.12 + this.flood * 1.3;
    this.floodWater.visible = this.flood > 0.01;
    (this.stream.material as THREE.MeshStandardMaterial).opacity = 0.8 + Math.sin(this.game.time * 1.6) * 0.08;

    if (this.inside && this.flood >= 1) {
      this.washoutT += dt;
      if (this.washoutT > 8) {
        this.washoutT = 0;
        goThrough(this.game, this.tmpPos.set(262, 0.5, 560));
        this.game.bus.emit('toast', { big: 'WASHED OUT!', small: 'The caves flooded - you are back on the beach.' });
        return;
      }
    } else this.washoutT = 0;

    // zipline ride
    if (this.zipT >= 0) {
      this.zipT += dt / 2.5;
      const k = Math.min(1, this.zipT);
      const x = this.zipFrom + (this.zipTo - this.zipFrom) * k;
      this.game.player.teleport(this.tmpPos.set(x, -10.6, CZ));
      if (k >= 1) {
        this.zipT = -1;
        this.game.bus.emit('cash', { amount: 25, reason: 'Zipline speed bonus' });
        this.game.bus.emit('toast', { big: 'ZIPLINE!', small: '+25 dollars - the far chamber in seconds' });
      }
      this.setHint('');
      return;
    }

    // bats orbit their chamber, scattering when the player is close
    for (let i = 0; i < N_BATS; i++) {
      const ph = this.batPhase[i] + this.game.time * this.batSpeed[i];
      let r = 1.8;
      if (this.inside && Math.hypot(p.x - this.batHome[i * 3], p.z - this.batHome[i * 3 + 2]) < 4) r = 3.4;
      const x = this.batHome[i * 3] + Math.cos(ph) * r;
      const z = this.batHome[i * 3 + 2] + Math.sin(ph * 1.3) * r * 0.6;
      const y = this.batHome[i * 3 + 1] + Math.sin(this.game.time * 3 + this.batPhase[i]) * 0.25;
      this.bats.setMatrixAt(i, this.setInst(i, x, y, z, -ph));
    }
    this.bats.instanceMatrix.needsUpdate = true;
    // shards bob and spin, hidden once taken
    for (let i = 0; i < N_SHARDS; i++) {
      const taken = !!this.shardTaken[i];
      this.shards.setMatrixAt(i, this.setInst(i, SHARDS[i][0], FLOOR + 0.8 + Math.sin(this.game.time * 2 + i * 1.1) * 0.12, SHARDS[i][1], this.game.time * 1.5 + i, taken ? 0.001 : 1));
    }
    this.shards.instanceMatrix.needsUpdate = true;

    if (!this.inside && p.y > -1) {
      for (const sx of SHAFTS) if (Math.hypot(p.x - sx, p.z - CZ) < 150) this.game.frameBlips.push({ x: sx, z: CZ, color: '#7fffe9' });
    }

    const onFoot = !this.game.player.vehicle;
    let text = '';
    const sx = this.nearShaft(p, 2.4);
    if (onFoot && sx > 0 && p.y > -1) text = `E - Drop down the crystal cave shaft (x=${sx})`;
    else if (onFoot && sx > 0 && this.inside) {
      if (this.flood > 0.35 && sx !== this.entryShaft) text = `Shaft x=${sx} is drowned - only x=${this.entryShaft} climbs out!`;
      else if (sx === SHAFTS[0] || sx === SHAFTS[2]) text = `E - Zipline to x=${sx === SHAFTS[0] ? SHAFTS[2] : SHAFTS[0]} (+25 dollars)`;
      else text = `E - Climb out of the cave (x=${sx})`;
    } else if (onFoot && this.inside) {
      for (let i = 0; i < N_SHARDS; i++) if (!this.shardTaken[i] && Math.hypot(p.x - SHARDS[i][0], p.z - SHARDS[i][1]) < 2.2) text = 'E - Take the crystal shard (+150 dollars)';
    }
    this.setHint(text);
    if (!onFoot || !this.game.input.pressed('KeyE') || !text) return;
    if (sx > 0 && p.y > -1) {
      this.entryShaft = sx;
      goThrough(this.game, this.tmpPos.set(sx, FLOOR, CZ + 1));
      this.game.bus.emit('toast', { big: 'THE CRYSTAL CAVES', small: 'Lamp pools glow - 8 shards hide below.' });
      return;
    }
    if (sx > 0 && this.inside) {
      if (this.flood > 0.35 && sx !== this.entryShaft) {
        this.game.bus.emit('toast', { big: 'DROWNED OUT', small: `Only the entry shaft (x=${this.entryShaft}) is safe.` });
        return;
      }
      if (sx === SHAFTS[0] || sx === SHAFTS[2]) {
        this.zipFrom = sx; this.zipTo = sx === SHAFTS[0] ? SHAFTS[2] : SHAFTS[0]; this.zipT = 0;
        return;
      }
      goThrough(this.game, this.tmpPos.set(sx, 0.18, CZ));
      this.game.bus.emit('toast', { big: 'BACK ON TOP', small: 'Sunset Shore never saw you go down.' });
      return;
    }
    for (let i = 0; i < N_SHARDS; i++) {
      if (!this.shardTaken[i] && Math.hypot(p.x - SHARDS[i][0], p.z - SHARDS[i][1]) < 2.2) {
        this.shardTaken[i] = 1;
        this.game.bus.emit('cash', { amount: 150, reason: 'Crystal shard' });
        this.game.bus.emit('toast', { big: 'CRYSTAL SHARD!', small: '+150 dollars - it sings in the dark' });
        return;
      }
    }
  }
}

/**
 * S34 - Low tide: the sunken ruins of the Old Harbour. Every 4th dawn at 07:00
 * (and again at 19:00 on the same cycle) the bay water south of the pier
 * recedes over 60 s: a 120 x 80 m sand shelf rises out of the sea at
 * (262, 0, 700), exposing a ruined harbour wall, three broken columns and
 * two boats aground, plus 5 treasure chests and 12 scuttling crabs. The
 * evening tide exposes a coral garden instead, with a single pearl chest.
 * The shelf sinks again after a 20-minute real-time window. One merged
 * shelf+ruins mesh (two CC0 Poly Haven PBR sets, vertex-colour fallback),
 * one coral mesh, one InstancedMesh for crabs, one for chests.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { globalUniforms } from '../render/Gfx';
import { mats } from '../render/Mats';

const CX = 262, CZ = 700, W = 120, D = 80;
const HIDDEN_Y = -6.2, EXPOSED_Y = 0.35;
const DRAIN_T = 60, WINDOW_T = 1200, RETURN_T = 60;
const N_CRABS = 12, N_CHESTS = 5;

function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function paint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex);
  const n = g.attributes.position.count;
  const a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}

function kind(g: THREE.BufferGeometry, k: number): THREE.BufferGeometry {
  const n = g.attributes.position.count;
  g.setAttribute('aKind', new THREE.BufferAttribute(new Float32Array(n).fill(k), 1));
  return g;
}

function box(x: number, y: number, z: number, sx: number, sy: number, sz: number, hex: number, k = 1, ry = 0): THREE.BufferGeometry {
  const g = new THREE.BoxGeometry(sx, sy, sz);
  if (ry) g.rotateY(ry);
  g.translate(x, y, z);
  return kind(paint(g, hex), k);
}

/** Shelf surface height (local to the shelf group, before the group rises). */
function shelfH(lx: number, lz: number): number {
  let h = 0.3 + 0.22 * Math.sin(lx * 0.11 + 1.7) * Math.cos(lz * 0.13)
    + 0.12 * Math.sin(lx * 0.31) * Math.sin(lz * 0.27 + 2.0);
  const d = Math.max(Math.abs(lx) / (W / 2), Math.abs(lz) / (D / 2));
  if (d > 0.85) h -= (d - 0.85) * 4.5;
  return h;
}

const easeIO = (t: number) => t * t * (3 - 2 * t);

type Phase = 'idle' | 'drain' | 'exposed' | 'return';

export class LowTide implements System {
  readonly position = new THREE.Vector3(CX, 0, CZ);
  private group = new THREE.Group();
  private ruins!: THREE.Mesh;
  private coral!: THREE.Mesh;
  private crabs!: THREE.InstancedMesh;
  private chests!: THREE.InstancedMesh;
  private phase: Phase = 'idle';
  private kind: 'ruins' | 'coral' = 'ruins';
  private elapsed = 0;
  private prevTod = -1;
  private dayIndex = 0;
  private dawnCycle = 0;
  private eveningCycle = -1;
  private chestX = new Float32Array(N_CHESTS);
  private chestZ = new Float32Array(N_CHESTS);
  private chestVal = new Float32Array(N_CHESTS);
  private chestTaken = new Uint8Array(N_CHESTS);
  private hinted = false;
  private crabX = new Float32Array(N_CRABS);
  private crabZ = new Float32Array(N_CRABS);
  private crabYaw = new Float32Array(N_CRABS);
  private crabTx = new Float32Array(N_CRABS);
  private crabTz = new Float32Array(N_CRABS);
  private crabSpd = new Float32Array(N_CRABS);
  private tmpMat = new THREE.Matrix4();
  private tmpQuat = new THREE.Quaternion();
  private tmpEuler = new THREE.Euler();
  private tmpPos = new THREE.Vector3();
  private tmpScale = new THREE.Vector3(1, 1, 1);
  private tmpColor = new THREE.Color();

  constructor(private game: Game) {
    (game as any).lowTide = this;
    this.group.name = 'low-tide-shelf';
    this.group.position.set(CX, HIDDEN_Y, CZ);
    this.group.visible = false;
    game.gfx.scene.add(this.group);

    this.ruins = new THREE.Mesh(this.buildRuinsMesh(), this.makeShelfMaterial());
    this.ruins.name = 'low-tide-ruins';
    this.ruins.castShadow = true; this.ruins.receiveShadow = true;
    this.group.add(this.ruins);

    this.coral = new THREE.Mesh(this.buildCoralMesh(), mats.std({ vertexColors: true, roughness: 0.8, flatShading: true }));
    this.coral.name = 'low-tide-coral';
    this.coral.castShadow = true; this.coral.receiveShadow = true;
    this.coral.visible = false;
    this.group.add(this.coral);

    this.crabs = new THREE.InstancedMesh(this.crabGeometry(), mats.std({ vertexColors: true, roughness: 0.6, flatShading: true }), N_CRABS);
    this.crabs.name = 'low-tide-crabs';
    this.crabs.frustumCulled = false;
    this.crabs.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    const rng = mulberry32(3401);
    for (let i = 0; i < N_CRABS; i++) {
      this.crabX[i] = (rng() * 2 - 1) * 48; this.crabZ[i] = (rng() * 2 - 1) * 32;
      this.crabTx[i] = this.crabX[i]; this.crabTz[i] = this.crabZ[i];
      this.crabSpd[i] = 0.5 + rng() * 0.8; this.crabYaw[i] = rng() * Math.PI * 2;
      this.tmpColor.setHSL(0.02 + rng() * 0.08, 0.65, 0.38 + rng() * 0.16);
      this.crabs.setColorAt(i, this.tmpColor);
    }
    if (this.crabs.instanceColor) this.crabs.instanceColor.needsUpdate = true;
    this.group.add(this.crabs);

    this.chests = new THREE.InstancedMesh(this.chestGeometry(), mats.std({ vertexColors: true, roughness: 0.55, metalness: 0.25 }), N_CHESTS);
    this.chests.name = 'low-tide-chests';
    this.chests.frustumCulled = false;
    this.chests.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.group.add(this.chests);
  }

  debug() {
    const p = this.game.player.position;
    let left = 0;
    for (let i = 0; i < N_CHESTS; i++) if (!this.chestTaken[i]) left++;
    return {
      active: this.phase !== 'idle', visible: this.group.visible, phase: this.phase, kind: this.kind,
      chests: this.phase === 'idle' ? 0 : left, tod: +this.game.gfx.timeOfDay.toFixed(2),
      playerDist: +Math.hypot(p.x - CX, p.z - CZ).toFixed(1), y: +this.group.position.y.toFixed(2),
    };
  }

  /** Force a tide now (test harness / cheat). kind defaults to the morning ruins. */
  start(kind: 'ruins' | 'coral' = 'ruins'): boolean {
    this.trigger(kind);
    return true;
  }

  private trigger(kind: 'ruins' | 'coral') {
    if (this.phase !== 'idle') return;
    this.kind = kind;
    this.phase = 'drain';
    this.elapsed = 0;
    this.hinted = false;
    this.ruins.visible = kind === 'ruins';
    this.coral.visible = kind === 'coral';
    this.group.visible = true;
    this.randomiseChests();
    this.game.bus.emit('toast', {
      big: kind === 'ruins' ? 'LOW TIDE' : 'CORAL TIDE',
      small: kind === 'ruins'
        ? 'The Old Harbour is exposed south of the pier - treasure for 20 minutes'
        : 'A coral garden has appeared south of the pier - one pearl waits',
    });
  }

  private randomiseChests() {
    const rng = mulberry32((Date.now() % 100000) + (this.kind === 'coral' ? 777 : 31));
    for (let i = 0; i < N_CHESTS; i++) {
      this.chestTaken[i] = 0;
      if (this.kind === 'coral') {
        this.chestX[i] = i === 0 ? 0 : (rng() * 2 - 1) * 46;
        this.chestZ[i] = i === 0 ? 2 : (rng() * 2 - 1) * 30;
        this.chestVal[i] = i === 0 ? 500 : 0;
      } else {
        this.chestX[i] = (rng() * 2 - 1) * 50;
        this.chestZ[i] = (rng() * 2 - 1) * 30;
        this.chestVal[i] = 250 + Math.round(rng() * 15) * 50;
      }
      const show = this.kind === 'ruins' || i === 0;
      this.tmpPos.set(this.chestX[i], shelfH(this.chestX[i], this.chestZ[i]) + 0.22, this.chestZ[i]);
      this.tmpEuler.set(0, rng() * Math.PI, 0);
      this.tmpQuat.setFromEuler(this.tmpEuler);
      this.tmpScale.setScalar(show ? 1 : 0.001);
      this.tmpMat.compose(this.tmpPos, this.tmpQuat, this.tmpScale);
      this.chests.setMatrixAt(i, this.tmpMat);
      this.chests.setColorAt(i, this.tmpColor.set(this.kind === 'coral' && i === 0 ? 0xffc93c : 0xffffff));
    }
    this.chests.instanceMatrix.needsUpdate = true;
    if (this.chests.instanceColor) this.chests.instanceColor.needsUpdate = true;
  }

  private buildRuinsMesh(): THREE.BufferGeometry {
    const parts: THREE.BufferGeometry[] = [];
    // Sand shelf: displaced plane with world-scaled UVs, plus skirts and a foam rim.
    const plane = new THREE.PlaneGeometry(W, D, 28, 18).rotateX(-Math.PI / 2);
    const pos = plane.attributes.position as THREE.BufferAttribute;
    const uv = plane.attributes.uv as THREE.BufferAttribute;
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i), z = pos.getZ(i);
      pos.setY(i, shelfH(x, z));
      uv.setXY(i, x / 12, z / 12);
    }
    plane.computeVertexNormals();
    parts.push(kind(paint(plane, 0xdcc49a), 0));
    parts.push(box(0, -1.3, -D / 2 + 0.2, W, 3.2, 0.4, 0x9a8a68, 0));
    parts.push(box(0, -1.3, D / 2 - 0.2, W, 3.2, 0.4, 0x9a8a68, 0));
    parts.push(box(-W / 2 + 0.2, -1.3, 0, 0.4, 3.2, D, 0x9a8a68, 0));
    parts.push(box(W / 2 - 0.2, -1.3, 0, 0.4, 3.2, D, 0x9a8a68, 0));
    parts.push(box(0, 0.42, -D / 2 + 0.6, W, 0.07, 0.9, 0xeaf6ff, 0));
    parts.push(box(0, 0.42, D / 2 - 0.6, W, 0.07, 0.9, 0xeaf6ff, 0));
    parts.push(box(-W / 2 + 0.6, 0.42, 0, 0.9, 0.07, D, 0xeaf6ff, 0));
    parts.push(box(W / 2 - 0.6, 0.42, 0, 0.9, 0.07, D, 0xeaf6ff, 0));
    // Tide beacon pole: its top pokes above the sea early in the drain.
    const beacon = new THREE.CylinderGeometry(0.14, 0.18, 9, 6).translate(50, 4.2, 28);
    parts.push(kind(paint(beacon, 0xb03028), 1));
    parts.push(box(50, 8.85, 28, 0.55, 0.3, 0.55, 0xffd25a, 1));
    // Harbour wall along the north edge, broken into segments.
    const segs: [number, number, number][] = [[-46, 14, 3.1], [-31, 10, 2.4], [-12, 18, 3.4], [12, 12, 2.6], [31, 16, 3.0]];
    for (const [x, len, h] of segs) {
      parts.push(box(x, shelfH(x, -32) + h / 2 - 0.2, -32, len, h, 1.6, 0xb59a6e, 1));
      parts.push(box(x, shelfH(x, -32) + h + 0.05, -32, len + 0.4, 0.18, 1.9, 0xc9b184, 1));
    }
    // Three columns: two standing, one broken and fallen.
    const columns: [number, number, number][] = [[-35, -10, 6.4], [0, 5, 5.2], [35, -15, 3.4]];
    for (const [x, z, h] of columns) {
      const y0 = shelfH(x, z);
      parts.push(box(x, y0 + 0.25, z, 1.5, 0.5, 1.5, 0xbfab84, 1));
      const shaft = new THREE.CylinderGeometry(0.55, 0.62, h, 10).translate(x, y0 + 0.5 + h / 2, z);
      parts.push(kind(paint(shaft, 0xcbb489), 1));
      parts.push(box(x, y0 + 0.5 + h + 0.2, z, 1.6, 0.4, 1.6, 0xbfab84, 1));
    }
    const fallen = new THREE.CylinderGeometry(0.55, 0.55, 3.2, 8).rotateZ(Math.PI / 2).rotateY(0.4).translate(36.5, shelfH(36, -13) + 0.55, -12);
    parts.push(kind(paint(fallen, 0xb39f76), 1));
    // Rubble.
    const rng = mulberry32(99);
    for (let i = 0; i < 10; i++) {
      const x = (rng() * 2 - 1) * 52, z = -28 + rng() * 56, s = 0.6 + rng() * 1.1;
      parts.push(box(x, shelfH(x, z) + s * 0.35, z, s * 1.4, s * 0.8, s, rng() < 0.5 ? 0xa08c64 : 0xbda57e, 1, rng() * Math.PI));
    }
    // Two boats aground, tilted on the shelf.
    const boat = (x: number, z: number, yaw: number, tilt: number, hull: number) => {
      const g = new THREE.Group();
      const hullBox = new THREE.BoxGeometry(3.2, 1.0, 7).translate(0, 0.5, 0);
      const bow = new THREE.ConeGeometry(1.6, 2.2, 4).rotateX(Math.PI / 2).scale(1, 1, 1).translate(0, 0.5, 4.6);
      const rim = new THREE.BoxGeometry(3.4, 0.25, 7.2).translate(0, 1.05, 0);
      const stripe = new THREE.BoxGeometry(3.3, 0.3, 7.1).translate(0, 0.72, 0);
      const mast = new THREE.CylinderGeometry(0.09, 0.09, 4.6, 5).translate(0, 3.3, -1);
      const y0 = shelfH(x, z) - 0.15;
      const m = new THREE.Matrix4().makeRotationY(yaw);
      m.multiply(new THREE.Matrix4().makeRotationZ(tilt));
      m.setPosition(x, y0, z);
      for (const part of [paint(hullBox, hull), paint(bow, hull), paint(rim, 0x6b4a2c), paint(stripe, 0xb03028), paint(mast, 0x7a5a38)]) {
        part.applyMatrix4(m);
        parts.push(kind(part, 1));
      }
    };
    boat(20, 18, 0.5, 0.32, 0x4a5a68);
    boat(-25, 22, -0.9, -0.26, 0x6e4a2f);
    return mergeGeometries(parts.map((g) => (g.index ? g.toNonIndexed() : g)), false)!;
  }

  private buildCoralMesh(): THREE.BufferGeometry {
    const parts: THREE.BufferGeometry[] = [];
    const rng = mulberry32(5150);
    const rockCols = [0xe87a5c, 0xd95f8a, 0x9a6fd0, 0x4fb3a8, 0xf2b84b];
    for (let i = 0; i < 12; i++) {
      const x = (rng() * 2 - 1) * 48, z = (rng() * 2 - 1) * 30, r = 0.8 + rng() * 1.3;
      const rock = new THREE.IcosahedronGeometry(r, 1).scale(1, 0.55 + rng() * 0.3, 1).translate(x, shelfH(x, z) + 0.25, z);
      parts.push(paint(rock, rockCols[i % rockCols.length]));
    }
    for (let i = 0; i < 8; i++) {
      const x = (rng() * 2 - 1) * 44, z = (rng() * 2 - 1) * 28;
      parts.push(paint(new THREE.ConeGeometry(0.35, 0.9, 7).translate(x, shelfH(x, z) + 0.45, z), i % 2 ? 0xff7a9c : 0xffa03c));
      parts.push(paint(new THREE.CylinderGeometry(0.08, 0.12, 1.2, 5).translate(x + 0.5, shelfH(x, z) + 0.6, z + 0.3), 0x3f9a5c));
    }
    // Clam at the pearl spot (0, 2).
    const shell1 = new THREE.SphereGeometry(0.8, 10, 6).scale(1, 0.35, 1).translate(0, shelfH(0, 2) + 0.15, 2);
    const shell2 = new THREE.SphereGeometry(0.8, 10, 6).scale(1, 0.35, 1).translate(0.15, shelfH(0, 2) + 0.42, 2.15);
    parts.push(paint(shell1, 0x8a7a6a), paint(shell2, 0xa89880));
    return mergeGeometries(parts.map((g) => (g.index ? g.toNonIndexed() : g)), false)!;
  }

  private crabGeometry(): THREE.BufferGeometry {
    const parts: THREE.BufferGeometry[] = [];
    parts.push(paint(new THREE.SphereGeometry(1, 10, 6).scale(0.3, 0.12, 0.24), 0xc23b22));
    for (const s of [-1, 1]) {
      parts.push(paint(new THREE.SphereGeometry(0.13, 7, 5).scale(1, 0.7, 1.3).translate(s * 0.42, 0.06, 0.16), 0xa82f18));
      parts.push(paint(new THREE.CylinderGeometry(0.02, 0.02, 0.16, 4).translate(s * 0.1, 0.16, 0.12), 0x8a2a14));
      parts.push(paint(new THREE.SphereGeometry(0.045, 6, 5).translate(s * 0.1, 0.26, 0.12), 0x1a1a1a));
    }
    return mergeGeometries(parts, false)!;
  }

  private chestGeometry(): THREE.BufferGeometry {
    const parts: THREE.BufferGeometry[] = [];
    parts.push(paint(new THREE.BoxGeometry(0.9, 0.42, 0.6).translate(0, 0.21, 0), 0x6b4423));
    parts.push(paint(new THREE.BoxGeometry(0.9, 0.2, 0.62).translate(0, 0.52, 0), 0x7d5028));
    parts.push(paint(new THREE.BoxGeometry(0.94, 0.08, 0.64).translate(0, 0.44, 0), 0xc9a227));
    parts.push(paint(new THREE.BoxGeometry(0.18, 0.16, 0.06).translate(0, 0.42, 0.34), 0xffd25a));
    return mergeGeometries(parts, false)!;
  }

  private makeShelfMaterial(): THREE.MeshStandardMaterial {
    const px = new THREE.DataTexture(new Uint8Array([128, 128, 128, 255]), 1, 1);
    px.needsUpdate = true;
    const mat = new THREE.MeshStandardMaterial({
      vertexColors: true, roughness: 0.95, map: px, roughnessMap: px,
    });
    const loader = new THREE.TextureLoader();
    const want: Record<string, THREE.Texture | null> = { sand: null, stone: null, sandR: null, stoneR: null };
    let loaded = 0;
    const grab = (name: string, key: keyof typeof want, srgb: boolean) => {
      const t = loader.load(`assets/textures/tide/${name}`, () => {
        want[key] = t;
        if (++loaded >= 4 && mat.userData.shader) {
          const u = mat.userData.shader.uniforms;
          u.uSand.value = want.sand!; u.uStone.value = want.stone!;
          u.uSandR.value = want.sandR!; u.uStoneR.value = want.stoneR!;
          u.uTex.value = 1;
        }
      }, undefined, () => { /* procedural fallback: vertex colours only */ });
      t.wrapS = t.wrapT = THREE.RepeatWrapping;
      t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
      t.anisotropy = 4;
    };
    grab('damp_beach_sand_diff_1k.jpg', 'sand', true);
    grab('damp_beach_sand_rough_1k.jpg', 'sandR', false);
    grab('large_sandstone_blocks_01_diff_1k.jpg', 'stone', true);
    grab('large_sandstone_blocks_01_rough_1k.jpg', 'stoneR', false);
    mat.onBeforeCompile = (shader) => {
      shader.uniforms.uSand = { value: px };
      shader.uniforms.uStone = { value: px };
      shader.uniforms.uSandR = { value: px };
      shader.uniforms.uStoneR = { value: px };
      shader.uniforms.uTex = { value: 0 };
      shader.uniforms.uWet = globalUniforms.uWet;
      if (want.sand && want.stone && want.sandR && want.stoneR) {
        shader.uniforms.uSand.value = want.sand; shader.uniforms.uStone.value = want.stone;
        shader.uniforms.uSandR.value = want.sandR; shader.uniforms.uStoneR.value = want.stoneR;
        shader.uniforms.uTex.value = 1;
      }
      shader.vertexShader = 'attribute float aKind;\nvarying float vHbKind;\n' + shader.vertexShader;
      shader.vertexShader = shader.vertexShader.replace('#include <begin_vertex>', '#include <begin_vertex>\n vHbKind = aKind;');
      shader.fragmentShader = 'varying float vHbKind;\nuniform sampler2D uSand;\nuniform sampler2D uStone;\nuniform sampler2D uSandR;\nuniform sampler2D uStoneR;\nuniform float uTex;\nuniform float uWet;\n' + shader.fragmentShader;
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <map_fragment>', `
          #ifdef USE_MAP
            vec3 hbSand = texture2D(uSand, vMapUv).rgb;
            vec3 hbStone = texture2D(uStone, vMapUv * 0.5).rgb;
            diffuseColor.rgb *= mix(hbSand, hbStone, vHbKind) * uTex + (1.0 - uTex) * vec3(1.0);
          #endif`)
        .replace('#include <roughnessmap_fragment>', `#include <roughnessmap_fragment>
          #ifdef USE_ROUGHNESSMAP
            float hbRough = mix(texture2D(uSandR, vRoughnessMapUv).g, texture2D(uStoneR, vRoughnessMapUv * 0.5).g, vHbKind);
            roughnessFactor = mix(roughnessFactor, hbRough, uTex);
          #endif`)
        .replace('#include <color_fragment>', `#include <color_fragment>
          diffuseColor.rgb *= (1.0 - 0.30 * uWet);`);
      mat.userData.shader = shader;
    };
    return mat;
  }

  private updateCrabs(dt: number, t: number) {
    for (let i = 0; i < N_CRABS; i++) {
      const dx = this.crabTx[i] - this.crabX[i], dz = this.crabTz[i] - this.crabZ[i];
      const dist = Math.hypot(dx, dz);
      if (dist < 0.6) {
        this.crabTx[i] = THREE.MathUtils.clamp(this.crabX[i] + (Math.random() * 2 - 1) * 14, -54, 54);
        this.crabTz[i] = THREE.MathUtils.clamp(this.crabZ[i] + (Math.random() * 2 - 1) * 10, -36, 36);
      } else {
        const want = Math.atan2(dx, dz);
        let dy = want - this.crabYaw[i];
        dy = Math.atan2(Math.sin(dy), Math.cos(dy));
        this.crabYaw[i] += THREE.MathUtils.clamp(dy, -4 * dt, 4 * dt);
        this.crabX[i] += Math.sin(this.crabYaw[i]) * this.crabSpd[i] * dt;
        this.crabZ[i] += Math.cos(this.crabYaw[i]) * this.crabSpd[i] * dt;
      }
      this.tmpPos.set(this.crabX[i], shelfH(this.crabX[i], this.crabZ[i]) + 0.1 + Math.abs(Math.sin(t * 6 + i * 1.7)) * 0.03, this.crabZ[i]);
      this.tmpScale.set(1, 1, 1);
      this.tmpEuler.set(0, this.crabYaw[i], Math.sin(t * 6 + i * 1.7) * 0.08);
      this.tmpQuat.setFromEuler(this.tmpEuler);
      this.tmpMat.compose(this.tmpPos, this.tmpQuat, this.tmpScale);
      this.crabs.setMatrixAt(i, this.tmpMat);
    }
    this.crabs.instanceMatrix.needsUpdate = true;
  }

  update(dt: number) {
    if (dt <= 0) return;
    const tod = this.game.gfx.timeOfDay;
    if (this.prevTod >= 0) {
      if (this.prevTod > tod) this.dayIndex++;
      if (this.prevTod < 7 && tod >= 7) {
        this.dawnCycle++;
        if (this.dawnCycle % 4 === 0) this.trigger('ruins');
      }
      if (this.prevTod < 19 && tod >= 19 && this.dawnCycle % 4 === 0 && this.eveningCycle !== this.dawnCycle) {
        this.eveningCycle = this.dawnCycle;
        this.trigger('coral');
      }
    }
    this.prevTod = tod;
    if (this.phase === 'idle') return;
    this.elapsed += dt;
    const p = this.game.player.position;
    const dist = Math.hypot(p.x - CX, p.z - CZ);
    if (this.phase === 'drain') {
      const k = Math.min(1, this.elapsed / DRAIN_T);
      this.group.position.y = HIDDEN_Y + (EXPOSED_Y - HIDDEN_Y) * easeIO(k);
      if (k >= 1) this.phase = 'exposed';
    } else if (this.phase === 'exposed') {
      this.group.position.y = EXPOSED_Y;
      if (this.elapsed >= WINDOW_T) this.phase = 'return';
    } else {
      const k = Math.min(1, (this.elapsed - WINDOW_T) / RETURN_T);
      this.group.position.y = EXPOSED_Y + (HIDDEN_Y - EXPOSED_Y) * easeIO(k);
      if (k >= 1) {
        this.phase = 'idle';
        this.group.visible = false;
        this.group.position.y = HIDDEN_Y;
        return;
      }
    }
    if (dist < 600) {
      this.game.frameBlips.push({ x: CX, z: CZ, color: '#ffd25a', size: 2 });
      this.updateCrabs(dt, this.game.time);
      if (this.phase === 'exposed') for (let i = 0; i < N_CHESTS; i++) {
        if (!this.chestTaken[i] && (this.kind !== 'coral' || i === 0) && Math.hypot(p.x - (CX + this.chestX[i]), p.z - (CZ + this.chestZ[i])) < 2.4) { (this.game as any).interact?.line?.(this.kind === 'coral' ? 'Take the pearl' : 'Open the chest'); break; }
      }
      if (this.phase === 'exposed' && this.game.input.pressed('KeyE')) {
        for (let i = 0; i < N_CHESTS; i++) {
          if (this.chestTaken[i] || (this.kind === 'coral' && i !== 0)) continue;
          if (Math.hypot(p.x - (CX + this.chestX[i]), p.z - (CZ + this.chestZ[i])) < 2.4) {
            this.chestTaken[i] = 1;
            this.tmpMat.makeScale(0.001, 0.001, 0.001).setPosition(0, -999, 0);
            this.chests.setMatrixAt(i, this.tmpMat);
            this.chests.instanceMatrix.needsUpdate = true;
            this.game.bus.emit('cash', { amount: this.chestVal[i], reason: this.kind === 'coral' ? 'Low tide pearl' : 'Low tide treasure' });
            this.game.bus.emit('toast', { big: this.kind === 'coral' ? 'PEARL FOUND!' : 'TREASURE!', small: `+${this.chestVal[i]} dollars` });
            break;
          }
        }
      }
      if (!this.hinted && this.phase === 'exposed') {
        for (let i = 0; i < N_CHESTS; i++) {
          if (!this.chestTaken[i] && Math.hypot(p.x - (CX + this.chestX[i]), p.z - (CZ + this.chestZ[i])) < 3.5) {
            this.hinted = true;
            this.game.bus.emit('toast', { big: 'TREASURE CHEST', small: 'Press E to open it' });
            break;
          }
        }
      }
    }
  }
}

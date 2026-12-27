/**
 * S170 - Sunset Shore beach PBR upgrade: heightfield-following CC0 sand patches over the
 * beachfront (x -164..369, z 490..620) built once at startup, a plank boardwalk, 40
 * instanced dune grasses and 12 instanced lifebuoy posts. Wet-darkening, a foam fringe at
 * the waterline and a 150-175 m distance fade come from shader hooks on the shared
 * coast_sand_01 set (already credited); if the texture is missing the patch layer hides
 * and the procedural boardwalk / grass / props still stand. Six tide pools pay 40-90
 * dollars for a 3 s hold-E search, then stay picked for 20 real minutes.
 * All work is skipped beyond 700 m of the beachfront; patches are static, so there is
 * no per-frame geometry rebuild. Standing parts (boardwalk + lifebuoy posts) merge into
 * one mesh on one shared vertex-colour material; grasses stay one InstancedMesh.
 */
import * as THREE from 'three';
import { mats } from '../render/Mats';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { Assets } from '../render/Assets';
import { globalUniforms } from '../render/Gfx';
import { baseHook, hook, wetHook, worldUVHook } from './Materials';
import { BEACH_Z } from './Layout';
import { groundSheet } from './RoadBed';
import type { Game, System } from '../core/Game';
import { props } from '../render/PropKit';
import { inst, type InstHandle } from '../render/SharedInst';

const X0 = -164, X1 = 369, Z0 = 490, Z1 = 620;
const STEP = 8;
const FADE_NEAR = 150, FADE_FAR = 175;
const SEA_Y = -0.6;
const PICK_SECONDS = 1200; // 20 real minutes (game.time runs at timeScale 1 by default)

const POOLS: { x: number; z: number; pickedUntil: number }[] = [
  { x: -120, z: 578, pickedUntil: 0 }, { x: -40, z: 590, pickedUntil: 0 },
  { x: 40, z: 572, pickedUntil: 0 }, { x: 130, z: 592, pickedUntil: 0 },
  { x: 220, z: 575, pickedUntil: 0 }, { x: 310, z: 588, pickedUntil: 0 },
];
const REST_POOL = POOLS[0]; // -120, 578: the one BEACH sign + 2.5 m ring at rest

const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _e = new THREE.Euler();
const _p = new THREE.Vector3();
const _s = new THREE.Vector3(1, 1, 1);
const _c = new THREE.Color();

function tex(kind: string, srgb: boolean) {
  return Assets.texture(`assets/textures/coast_sand_01/coast_sand_01_${kind}_1k.jpg`, { srgb, aniso: 4 });
}

function fadeHook() {
  return (s: THREE.WebGLProgramParametersWithUniforms) => {
    s.fragmentShader = s.fragmentShader.replace('#include <map_fragment>', `#include <map_fragment>
      diffuseColor.a *= smoothstep(${FADE_FAR.toFixed(1)}, ${FADE_NEAR.toFixed(1)}, length(cameraPosition - vHbW)) * 0.95;`);
  };
}

/** Foam fringe: thin soft threads in the last 8 cm above the sea (some 5 m of this flat beach), drifting with uTime. A band 45 cm high reached 35 m up the sand and lay there as white blotches. */
function foamHook() {
  return (s: THREE.WebGLProgramParametersWithUniforms) => {
    s.fragmentShader = s.fragmentShader.replace('#include <map_fragment>', `#include <map_fragment>
      float hbBand = 1.0 - smoothstep(${SEA_Y.toFixed(1)}, ${SEA_Y.toFixed(1)} + 0.08, vHbW.y);
      float hbFoam = hbBand * smoothstep(0.045, 0.0, abs(hbFbm(vHbW.xz * 0.8 + vec2(uTime * 0.12, uTime * 0.04)) - 0.5));
      diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.88, 0.95, 0.98), hbFoam * 0.4);`);
  };
}

function paint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  _c.set(hex); const n = g.attributes.position.count;
  const col = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { col[i * 3] = _c.r; col[i * 3 + 1] = _c.g; col[i * 3 + 2] = _c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  return g;
}

function colBox(w: number, h: number, d: number, x: number, y: number, z: number, yaw: number, color: number): THREE.BufferGeometry {
  const g = paint(new THREE.BoxGeometry(w, h, d), color);
  g.applyMatrix4(new THREE.Matrix4().makeRotationY(yaw).setPosition(x, y, z));
  return g;
}

function colCyl(r: number, h: number, x: number, y: number, z: number, color: number, seg = 8, yaw = 0): THREE.BufferGeometry {
  const g = paint(new THREE.CylinderGeometry(r, r, h, seg), color);
  g.applyMatrix4(new THREE.Matrix4().makeRotationY(yaw).setPosition(x, y, z));
  return g;
}

function colRing(): THREE.BufferGeometry {
  const g = paint(new THREE.TorusGeometry(0.34, 0.09, 6, 12), 0xffd23f);
  g.rotateX(Math.PI / 2); g.translate(0, 2.5, 0);
  return g;
}

export class BeachPbr implements System {
  private root = new THREE.Group();
  private patch = new THREE.Mesh(new THREE.BufferGeometry());
  private standing!: THREE.Mesh;
  private grass!: THREE.InstancedMesh;
  private pools!: THREE.InstancedMesh;
  private restRing!: InstHandle;
  private patchCount = 0;
  private texturesOk = true; private checked = false;
  private visible = false;
  private holdT = 0; private holdIdx = -1;
  private prevHour = -1;
  private hint = document.createElement('div');
  private readonly standMat = mats.std({ vertexColors: true, roughness: 0.85, metalness: 0.05 });
  private readonly grassBase: { x: number; y: number; z: number; yaw: number; phase: number; scale: number }[] = [];
  private lastGrassTick = -1;
  private poolsShown = false; private patchShown = false;
  private lastHintOp = ''; private poolMask = -1;
  private readonly dummy = new THREE.Object3D();

  constructor(private game: Game) {
    (game as any).beachPbr = this;
    this.root.name = 'beach-pbr'; this.root.visible = false;
    game.gfx.scene.add(this.root);
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffe9b0;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    try {
      const mat = hook(new THREE.MeshStandardMaterial({
        map: tex('diff', true), normalMap: tex('nor_gl', false), roughnessMap: tex('rough', false),
        roughness: 1, metalness: 0, transparent: true, depthWrite: false, vertexColors: true, // white, alpha 0 beside paving
        polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
      }), 'beach-sand-v4', baseHook, worldUVHook(1 / 4.5), fadeHook(), foamHook(), wetHook(1.3));
      this.patch = new THREE.Mesh(new THREE.BufferGeometry(), mat);
      this.patch.name = 'beach-pbr-patches'; this.patch.renderOrder = 2; this.patch.receiveShadow = true;
      this.patch.frustumCulled = false; this.patch.visible = false;
      this.root.add(this.patch);
      this.buildPatches();
    } catch { this.texturesOk = false; }
    fetch('/assets/textures/coast_sand_01/coast_sand_01_diff_1k.jpg')
      .then((r) => { r.body?.cancel(); this.checked = true; if (!r.ok) this.texturesOk = false; })
      .catch(() => { this.checked = true; this.texturesOk = false; });
    this.buildStanding();
    this.buildGrass();
    this.buildPools();
    this.buildRest();
  }

  debug() {
    return {
      active: this.holdIdx >= 0 && this.holdT > 0,
      visible: this.visible,
      patches: this.patchCount,
      shells: POOLS.filter((p) => this.game.time < p.pickedUntil).length,
      pools: POOLS.length,
      texturesOk: this.texturesOk, checked: this.checked,
      wet: +globalUniforms.uWet.value.toFixed(2), hour: this.game.gfx.timeOfDay,
    };
  }

  private groundY(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* flat fallback */ }
    return 0;
  }

  /** The sand sheet: from the promenade edge to the sea, never over the city (a 128 m chunk grid once ran it 105 m up the streets). */
  private buildPatches() {
    this.patch.geometry = groundSheet(X0, BEACH_Z, X1 - X0, Z1 - BEACH_Z, STEP, (x, z) => this.groundY(x, z) + 0.06, SEA_Y - 0.2);
    this.patchCount = 1;
  }

  /** One merged standing mesh: plank deck at z = 522.4 (just seaward of the palm row
   *  at 517.8..519.3) following the ground, with posts every 8 m, plus the 12
   *  lifebuoy posts (post + ring at the top). All on the shared vertex-colour material. */
  private buildStanding() {
    const parts: THREE.BufferGeometry[] = [];
    for (let x = -140; x <= 340; x += 1.95) {
      const y = this.groundY(x + 1, 522.4) + 0.32;
      parts.push(colBox(1.8, 0.16, 3.2, x + 1, y, 522.4, 0, [0x7d6f5c, 0x86785f, 0x756853][Math.abs(Math.round(x * 1.7)) % 3]));
      if (Math.round(x) % 8 === 0) {
        parts.push(colBox(0.22, 0.9, 0.22, x + 1, y - 0.35, 520.8, 0, 0x5f4630));
        parts.push(colBox(0.22, 0.9, 0.22, x + 1, y - 0.35, 524, 0, 0x5f4630));
      }
    }
    for (let i = 0; i < 12; i++) {
      const x = X0 + 20 + i * ((X1 - X0 - 40) / 11);
      const z = 528 + (i % 3) * 3;
      const y = this.groundY(x, z);
      _m.makeTranslation(x, y, z);
      for (const g of [colCyl(0.09, 2.2, 0, 1.1, 0, 0x6b4a2e, 7), colCyl(0.05, 0.5, 0, 2.45, 0, 0x4a3520, 6), colRing()]) {
        g.applyMatrix4(_m); parts.push(g);
      }
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.standing = new THREE.Mesh(geo, this.standMat);
    this.standing.name = 'beach-pbr-standing'; this.standing.castShadow = true; this.standing.receiveShadow = true;
    this.standing.matrixAutoUpdate = false; this.standing.updateMatrix();
    this.root.add(this.standing);
  }

  private buildGrass() {
    // One lump of three tapered blades; instance colour varies the dune tint.
    const parts: THREE.BufferGeometry[] = [];
    for (let k = 0; k < 3; k++) {
      const g = new THREE.ConeGeometry(0.16, 1.1, 5);
      g.translate(0, 0.55, 0);
      g.applyMatrix4(new THREE.Matrix4().makeRotationZ((k - 1) * 0.35).setPosition((k - 1) * 0.28, 0, 0));
      parts.push(g);
    }
    const merged = mergeGeometries(parts, false); parts.forEach((g) => g.dispose());
    if (!merged) return;
    const geo = paint(merged, 0xffffff); // white vertex colour x instance colour on the shared material
    this.grass = new THREE.InstancedMesh(geo, this.standMat, 40);
    this.grass.name = 'beach-pbr-grass'; this.grass.castShadow = false; this.grass.frustumCulled = false;
    let seed = 12345;
    const rnd = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
    for (let i = 0; i < 40; i++) {
      const x = X0 + 12 + rnd() * (X1 - X0 - 24);
      const z = Z0 + 4 + rnd() * 24;
      const scale = 0.8 + rnd() * 0.7;
      this.grassBase.push({ x, y: this.groundY(x, z), z, yaw: rnd() * Math.PI * 2, phase: rnd() * 6.28, scale });
      this.dummy.position.set(x, this.grassBase[i].y, z);
      this.dummy.rotation.set(0, this.grassBase[i].yaw, 0);
      this.dummy.scale.setScalar(scale);
      this.dummy.updateMatrix();
      this.grass.setMatrixAt(i, this.dummy.matrix);
      this.grass.setColorAt(i, _c.setHSL(0.22 + rnd() * 0.06, 0.55, 0.28 + rnd() * 0.12));
    }
    this.grass.instanceMatrix.needsUpdate = true;
    if (this.grass.instanceColor) this.grass.instanceColor.needsUpdate = true;
    this.root.add(this.grass);
  }

  private buildPools() {
    const geo = new THREE.CylinderGeometry(1.6, 1.6, 0.08, 14);
    this.pools = new THREE.InstancedMesh(geo, mats.std({ color: 0xffffff, roughness: 0.1, metalness: 0.1, transparent: true, opacity: 0.85 }), POOLS.length);
    this.pools.name = 'beach-pbr-pools'; this.pools.frustumCulled = false;
    POOLS.forEach((p, i) => {
      _p.set(p.x, this.groundY(p.x, p.z) + 0.1, p.z); _q.identity(); _s.setScalar(1);
      _m.compose(_p, _q, _s); this.pools.setMatrixAt(i, _m);
      this.pools.setColorAt(i, _c.setHex(0x2a9db8));
    });
    this.pools.instanceMatrix.needsUpdate = true;
    if (this.pools.instanceColor) this.pools.instanceColor.needsUpdate = true;
    this.pools.visible = false; // tide pools appear only while a search is live
    this.root.add(this.pools);
  }

  private buildRest() {
    // At rest the beachfront shows one BEACH sign and one 2.5 m ring at the first
    // tide pool (grasses stay instanced); the pools themselves appear only
    // while the player is near one, searching.
    props.add(this.root, 'sign', { x: REST_POOL.x, y: this.groundY(REST_POOL.x, REST_POOL.z - 2.5), z: REST_POOL.z - 2.5, text: 'BEACH', color: 0x2a9db8 });
    this.restRing = inst.add('ring', { x: REST_POOL.x, y: this.groundY(REST_POOL.x, REST_POOL.z) + 0.12, z: REST_POOL.z, scale: 2.5, color: 0x7be8ff, owner: this.root });
  }

  private refreshPoolColors() {
    let mask = 0;
    POOLS.forEach((p, i) => { if (this.game.time < p.pickedUntil) mask |= 1 << i; });
    if (mask === this.poolMask) return;
    this.poolMask = mask;
    POOLS.forEach((p, i) => this.pools.setColorAt(i, _c.setHex(mask & (1 << i) ? 0x4a5560 : 0x2a9db8)));
    if (this.pools.instanceColor) this.pools.instanceColor.needsUpdate = true;
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const cdx = cam.x < X0 ? X0 - cam.x : cam.x > X1 ? cam.x - X1 : 0;
    const cdz = cam.z < Z0 ? Z0 - cam.z : cam.z > Z1 ? cam.z - Z1 : 0;
    if (cdx * cdx + cdz * cdz > 300 * 300) return; // far: touch nothing, hide nothing near the camera
    if (dt <= 0) return;
    const p = this.game.player.position;
    const dx = p.x < X0 ? X0 - p.x : p.x > X1 ? p.x - X1 : 0;
    const dz = p.z < Z0 ? Z0 - p.z : p.z > Z1 ? p.z - Z1 : 0;
    const near = Math.hypot(dx, dz) < 700;
    if (near !== this.visible) { this.visible = near; this.root.visible = near; }
    if (!this.visible) { this.setHintOp('0'); this.holdT = 0; this.holdIdx = -1; return; }
    if (this.texturesOk !== this.patchShown) { this.patchShown = this.texturesOk; this.patch.visible = this.patchShown; }
    // Tide pools are live only near a pool: hidden at rest, shown for a search.
    const poolsNear = POOLS.some((pl) => Math.hypot(p.x - pl.x, p.z - pl.z) < 15);
    if (poolsNear !== this.poolsShown) { this.poolsShown = poolsNear; this.pools.visible = poolsNear; }
    // Overnight re-fill: a new day clears yesterday's picked pools.
    const hour = this.game.gfx.timeOfDay;
    if (this.prevHour >= 20 && hour < 5 && POOLS.some((pl) => pl.pickedUntil > 0)) {
      POOLS.forEach((pl) => { pl.pickedUntil = 0; }); this.refreshPoolColors();
    }
    this.prevHour = hour;
    // Dune-grass sway: rewrite the 40 matrices only on a new 8 Hz tick, never per frame.
    const t = this.game.time;
    const tick = Math.floor(t * 8);
    if (tick !== this.lastGrassTick) {
      this.lastGrassTick = tick;
      for (let i = 0; i < this.grassBase.length; i++) {
        const b = this.grassBase[i];
        this.dummy.position.set(b.x, b.y, b.z);
        this.dummy.rotation.set(Math.sin(t * 1.3 + b.phase) * 0.08, b.yaw, Math.cos(t * 1.1 + b.phase) * 0.08);
        this.dummy.scale.setScalar(b.scale);
        this.dummy.updateMatrix();
        this.grass.setMatrixAt(i, this.dummy.matrix);
      }
      this.grass.instanceMatrix.needsUpdate = true;
    }
    // Tide pools: on foot, hold E for 3 s.
    let hint = '';
    if (!this.game.player.vehicle) {
      for (let i = 0; i < POOLS.length; i++) {
        if (Math.hypot(p.x - POOLS[i].x, p.z - POOLS[i].z) < 2.6) {
          this.game.frameBlips.push({ x: POOLS[i].x, z: POOLS[i].z, color: '#7be8ff' });
          if (this.game.time >= POOLS[i].pickedUntil) {
            hint = `HOLD E - SEARCHING TIDE POOL ${Math.min(3, this.holdT).toFixed(1)} / 3.0 s`;
            if (this.holdIdx === i && this.game.input.down('KeyE')) {
              this.holdT += dt;
              if (this.holdT >= 3) {
                POOLS[i].pickedUntil = this.game.time + PICK_SECONDS;
                this.refreshPoolColors();
                const pay = 40 + Math.floor(Math.random() * 51);
                this.game.bus.emit('cash', { amount: pay, reason: 'searched a tide pool' });
                this.game.bus.emit('toast', { big: 'SHELL BONANZA!', small: `Tide pool picked clean - +${pay} dollars` });
                this.holdT = 0; this.holdIdx = -1; hint = '';
              }
            } else { this.holdT = 0; this.holdIdx = i; }
          } else hint = 'Tide pool picked - re-fills overnight';
          break;
        }
      }
      if (this.holdIdx >= 0 && hint === '') { this.holdT = 0; this.holdIdx = -1; }
    } else { this.holdT = 0; this.holdIdx = -1; }
    if (this.hint.textContent !== hint) this.hint.textContent = hint;
    this.setHintOp(hint ? '1' : '0');
  }

  private setHintOp(op: string) {
    if (op === this.lastHintOp) return;
    this.lastHintOp = op; this.hint.style.opacity = op;
  }
}

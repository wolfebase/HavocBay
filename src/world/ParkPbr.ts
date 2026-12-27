/**
 * S173 - Central Park PBR upgrade: CC0 leafy-grass / pavement patch meshes over the four
 * Central Park lots (bi/bj -3..-2, from Parks.ts / CENTRAL_PARK) plus the fallback park
 * lot at block centre (-41, 41) so the show spot always sees a park. A living lake patch
 * with a wet foam fringe at the lake lot, 40 instanced benches, 24 instanced flower beds
 * and 16 instanced ducklings waddling between the lake and the feeding shore.
 * Wet-darkening and a 150-175 m distance fade ride on the shared Materials hooks; if the
 * CC0 textures fail to load the patch layer hides and the instanced park still stands.
 * Hold E for 3 s at a feeding spot to scatter seed (40-90 dollars, picked 20 real
 * minutes, re-fills overnight); press E at a bench for a 5 dollar snack (+10 HP).
 */
import { cityArt } from './CityArt';
import { lawnHook } from './Lawn';
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { Assets } from '../render/Assets';
import { globalUniforms } from '../render/Gfx';
import { pbrMaterial, hook, baseHook, worldUVHook, macroVariationHook, wetHook } from './Materials';
import { waterMaterial } from './Water';
import type { Game, System } from '../core/Game';
import { mats } from '../render/Mats';

const GY = 0.2; // SLAB (0.18) + 0.02, same ground as Parks.ts
const LOT = 55; // BLOCK - SIDEWALK * 2
const FADE_NEAR = 150, FADE_FAR = 175;
const PICK_SECONDS = 1200; // 20 real minutes
const LAKE_X = -205, LAKE_Z = -205, LAKE_R = 21;

/** Central Park lots (block centres) + the (-41, 41) fallback lot. */
const LOTS: { x: number; z: number }[] = [
  { x: -205, z: -205 }, { x: -123, z: -205 }, { x: -205, z: -123 }, { x: -123, z: -123 }, { x: -41, z: 41 },
];

const FEEDS: { x: number; z: number; pickedUntil: number }[] = [
  { x: LAKE_X + 24, z: LAKE_Z + 8, pickedUntil: 0 }, { x: LAKE_X - 24, z: LAKE_Z - 8, pickedUntil: 0 },
  { x: LAKE_X + 8, z: LAKE_Z + 24, pickedUntil: 0 }, { x: LAKE_X - 8, z: LAKE_Z - 24, pickedUntil: 0 },
  { x: -41 + 18, z: 41 + 18, pickedUntil: 0 }, { x: -41 - 18, z: 41 - 18, pickedUntil: 0 },
];

const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _e = new THREE.Euler();
const _p = new THREE.Vector3();
const _s = new THREE.Vector3(1, 1, 1);
const _c = new THREE.Color();

function fadeHook() {
  return (s: THREE.WebGLProgramParametersWithUniforms) => {
    s.fragmentShader = s.fragmentShader.replace('#include <map_fragment>', `#include <map_fragment>
      diffuseColor.a *= smoothstep(${FADE_FAR.toFixed(1)}, ${FADE_NEAR.toFixed(1)}, length(cameraPosition - vHbW)) * 0.95;`);
  };
}

function paint(geo: THREE.BufferGeometry, color: number): THREE.BufferGeometry {
  _c.set(color); const n = geo.attributes.position.count; const col = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { col[i * 3] = _c.r; col[i * 3 + 1] = _c.g; col[i * 3 + 2] = _c.b; }
  geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
  return geo;
}

function colBox(w: number, h: number, d: number, x: number, y: number, z: number, yaw: number, color: number): THREE.BufferGeometry {
  const g = paint(new THREE.BoxGeometry(w, h, d), color);
  g.applyMatrix4(new THREE.Matrix4().makeRotationY(yaw).setPosition(x, y, z));
  return g;
}

function colSph(r: number, x: number, y: number, z: number, color: number, sy = 1, seg = 10): THREE.BufferGeometry {
  const g = paint(new THREE.SphereGeometry(r, seg, Math.max(6, seg - 2)), color);
  g.applyMatrix4(new THREE.Matrix4().makeScale(1, sy, 1).setPosition(x, y, z));
  return g;
}

function colCone(r: number, h: number, x: number, y: number, z: number, color: number, seg = 8): THREE.BufferGeometry {
  const g = paint(new THREE.ConeGeometry(r, h, seg), color);
  g.translate(x, y, z);
  return g;
}

function planeAt(w: number, d: number, x: number, y: number, z: number, yaw: number): THREE.BufferGeometry {
  const g = new THREE.PlaneGeometry(w, d); g.rotateX(-Math.PI / 2);
  g.applyMatrix4(new THREE.Matrix4().makeRotationY(yaw).setPosition(x, y, z));
  return g;
}

export class ParkPbr implements System {
  private root = new THREE.Group();
  private grassPatch!: THREE.Mesh;
  private pathPatch!: THREE.Mesh;
  private lakeWater!: THREE.Mesh;
  private lakeFringe!: THREE.Mesh;
  private benches!: THREE.InstancedMesh;
  private beds!: THREE.InstancedMesh;
  private ducks!: THREE.InstancedMesh;
  private feeds!: THREE.InstancedMesh;
  private benchSpots: { x: number; z: number }[] = [];
  private duckBase: { cx: number; cz: number; land: boolean; fx: number; fz: number; a0: number; speed: number; phase: number }[] = [];
  private patchCount = 0;
  private texturesOk = true; private checked = false;
  private visible = false;
  private holdT = 0; private holdIdx = -1;
  private prevHour = -1;
  private snackCdUntil = 0;
  private hint = document.createElement('div');
  private readonly dummy = new THREE.Object3D();

  constructor(private game: Game) {
    (game as any).parkPbr = this;
    this.root.name = 'park-pbr'; this.root.visible = false;
    game.gfx.scene.add(this.root);
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffe9b0;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    try {
      const grassMat = hook(pbrMaterial('leafy_grass', { color: 0xb8c890, normalScale: 0.8 }), 'park-pbr-grass-v2' + (cityArt.lawns ? 'g' : ''),
        baseHook, worldUVHook(1 / 4), lawnHook(), macroVariationHook(0.3, 0.03), wetHook(0.6), fadeHook());
      grassMat.transparent = true; grassMat.depthWrite = false;
      grassMat.polygonOffset = true; grassMat.polygonOffsetFactor = -1; grassMat.polygonOffsetUnits = -1;
      const pathMat = hook(pbrMaterial('pavement_03', { color: 0xd8c8a8 }), 'park-pbr-path-v1',
        baseHook, worldUVHook(1 / 3), wetHook(0.8), fadeHook());
      pathMat.transparent = true; pathMat.depthWrite = false;
      pathMat.polygonOffset = true; pathMat.polygonOffsetFactor = -2; pathMat.polygonOffsetUnits = -2;
      this.buildPatches(grassMat, pathMat);
      this.buildLake();
    } catch { this.texturesOk = false; }
    fetch('/assets/textures/leafy_grass/leafy_grass_diff_1k.jpg')
      .then((r) => { r.body?.cancel(); this.checked = true; if (!r.ok) this.texturesOk = false; })
      .catch(() => { this.checked = true; this.texturesOk = false; });
    this.buildBenches();
    this.buildBeds();
    this.buildDucks();
    this.buildFeeds();
  }

  debug() {
    return {
      active: this.holdIdx >= 0 && this.holdT > 0,
      visible: this.visible,
      patches: this.patchCount,
      ducks: this.duckBase.length,
      feeds: FEEDS.length,
      picked: FEEDS.filter((f) => this.game.time < f.pickedUntil).length,
      texturesOk: this.texturesOk, checked: this.checked,
      wet: +globalUniforms.uWet.value.toFixed(2), hour: this.game.gfx.timeOfDay,
    };
  }

  private buildPatches(grassMat: THREE.Material, pathMat: THREE.Material) {
    const grassParts: THREE.BufferGeometry[] = [], pathParts: THREE.BufferGeometry[] = [];
    for (const lot of LOTS) {
      if (lot.x === -41 && lot.z === 41) { // the bank (RoomBank.ts) stands in the middle of this one: lawn and paths go round it, never over its floor
        const h = LOT / 2, bx = 8.5, bz = 6.5, y = GY + 0.01;
        for (const s of [-1, 1]) {
          grassParts.push(planeAt(h - bx, LOT, lot.x + s * (h + bx) / 2, y, lot.z, 0), planeAt(bx * 2, h - bz, lot.x, y, lot.z + s * (h + bz) / 2, 0));
          pathParts.push(planeAt(h - bx, 3, lot.x + s * (h + bx) / 2, GY + 0.016, lot.z, 0), planeAt(3, h - bz, lot.x, GY + 0.016, lot.z + s * (h + bz) / 2, 0));
        }
        continue;
      }
      grassParts.push(planeAt(LOT, LOT, lot.x, GY + 0.01, lot.z, 0));
      // plus-shaped paths, plus a ring round the centre feature (lake lot: ring round the shore)
      pathParts.push(planeAt(LOT, 3, lot.x, GY + 0.016, lot.z, 0));
      pathParts.push(planeAt(3, LOT, lot.x, GY + 0.016, lot.z, 0));
      const ring = new THREE.RingGeometry(lot.x === LAKE_X && lot.z === LAKE_Z ? 23.5 : 7.5,
        lot.x === LAKE_X && lot.z === LAKE_Z ? 25.5 : 10.5, 40);
      ring.rotateX(-Math.PI / 2); ring.translate(lot.x, GY + 0.018, lot.z);
      pathParts.push(ring);
    }
    const merged = mergeGeometries(grassParts)!; grassParts.forEach((g) => g.dispose());
    this.grassPatch = new THREE.Mesh(merged, grassMat);
    this.grassPatch.name = 'park-pbr-grass'; this.grassPatch.renderOrder = 1; this.grassPatch.receiveShadow = true;
    this.grassPatch.frustumCulled = false;
    this.root.add(this.grassPatch);
    const paths = mergeGeometries(pathParts)!; pathParts.forEach((g) => g.dispose());
    this.pathPatch = new THREE.Mesh(paths, pathMat);
    this.pathPatch.name = 'park-pbr-paths'; this.pathPatch.renderOrder = 2; this.pathPatch.receiveShadow = true;
    this.pathPatch.frustumCulled = false;
    this.root.add(this.pathPatch);
    this.patchCount = LOTS.length;
  }

  private buildLake() {
    const shape = new THREE.Shape();
    for (let i = 0; i <= 48; i++) {
      const a = (i / 48) * Math.PI * 2, rr = LAKE_R * (1 + 0.08 * Math.sin(a * 3) + 0.05 * Math.sin(a * 5 + 1));
      if (i === 0) shape.moveTo(Math.cos(a) * rr, Math.sin(a) * rr); else shape.lineTo(Math.cos(a) * rr, Math.sin(a) * rr);
    }
    const water = new THREE.Mesh(new THREE.ShapeGeometry(shape, 1).rotateX(-Math.PI / 2), waterMaterial(null, 1.6));
    water.position.set(LAKE_X, GY + 0.05, LAKE_Z);
    water.name = 'park-pbr-lake'; water.receiveShadow = true; water.frustumCulled = false;
    this.lakeWater = water; this.root.add(water);
    // foam fringe ring just outside the shoreline, brightening with uWet
    const fringe = new THREE.RingGeometry(LAKE_R + 0.4, LAKE_R + 1.6, 48); fringe.rotateX(-Math.PI / 2);
    this.lakeFringe = new THREE.Mesh(fringe, mats.uniqueBasic({
      color: 0xdff4ff, transparent: true, opacity: 0.35, depthWrite: false, side: THREE.DoubleSide,
    }));
    this.lakeFringe.position.set(LAKE_X, GY + 0.07, LAKE_Z);
    this.lakeFringe.name = 'park-pbr-foam'; this.lakeFringe.renderOrder = 3; this.lakeFringe.frustumCulled = false;
    this.root.add(this.lakeFringe);
  }

  private buildBenches() {
    const parts: THREE.BufferGeometry[] = [
      colBox(1.9, 0.1, 0.5, 0, 0.45, 0, 0, 0x8a5f36),
      colBox(1.9, 0.5, 0.1, 0, 0.85, -0.24, 0, 0x7a5230),
      colBox(0.1, 0.45, 0.45, -0.85, 0.22, 0, 0, 0x3a3a42),
      colBox(0.1, 0.45, 0.45, 0.85, 0.22, 0, 0, 0x3a3a42),
      colBox(1.9, 0.06, 0.5, 0, 0.5, 0, 0, 0xa67c4e),
    ];
    const geo = mergeGeometries(parts)!; parts.forEach((g) => g.dispose());
    this.benches = new THREE.InstancedMesh(geo, mats.std({ vertexColors: true, roughness: 0.85 }), 40);
    this.benches.name = 'park-pbr-benches'; this.benches.castShadow = true; this.benches.frustumCulled = false;
    let idx = 0;
    for (const lot of LOTS) {
      const r = (lot.x === LAKE_X && lot.z === LAKE_Z) ? 25.5 : 14;
      for (let k = 0; k < 8 && idx < 40; k++) {
        const a = (k / 8) * Math.PI * 2 + 0.39;
        const x = lot.x + Math.cos(a) * r, z = lot.z + Math.sin(a) * r;
        this.benchSpots.push({ x, z });
        _p.set(x, GY, z); _e.set(0, Math.atan2(-Math.cos(a), -Math.sin(a)) + Math.PI, 0); _q.setFromEuler(_e); _s.setScalar(1);
        _m.compose(_p, _q, _s); this.benches.setMatrixAt(idx, _m);
        this.benches.setColorAt(idx, _c.setHex(0xffffff));
        idx++;
      }
    }
    this.benches.count = idx;
    this.benches.instanceMatrix.needsUpdate = true;
    if (this.benches.instanceColor) this.benches.instanceColor.needsUpdate = true;
    this.root.add(this.benches);
  }

  private buildBeds() {
    const parts: THREE.BufferGeometry[] = [colBox(2.6, 0.4, 1.2, 0, 0.2, 0, 0, 0x6b4a2e)];
    const flowerCols = [0xe84f6a, 0xf2c14e, 0xb678d8, 0xf0f0e8, 0x4fa8e8];
    for (let i = 0; i < 5; i++) parts.push(colSph(0.16, -1.0 + i * 0.5, 0.55, (i % 2 ? 0.3 : -0.3), flowerCols[i], 0.8, 8));
    parts.push(colCone(0.5, 0.4, 0, 0.55, 0, 0x4a7c3a, 6));
    const geo = mergeGeometries(parts)!; parts.forEach((g) => g.dispose());
    this.beds = new THREE.InstancedMesh(geo, mats.std({ vertexColors: true, roughness: 0.9 }), 24);
    this.beds.name = 'park-pbr-beds'; this.beds.castShadow = true; this.beds.frustumCulled = false;
    let idx = 0;
    for (const lot of LOTS) {
      for (let k = 0; k < 5 && idx < 24; k++) {
        const a = (k / 5) * Math.PI * 2 + lot.x * 0.01;
        const x = lot.x + Math.cos(a) * 19, z = lot.z + Math.sin(a) * 19;
        _p.set(x, GY, z); _e.set(0, -a, 0); _q.setFromEuler(_e); _s.setScalar(1);
        _m.compose(_p, _q, _s); this.beds.setMatrixAt(idx, _m);
        this.beds.setColorAt(idx, _c.setHSL(0.9 + (idx % 3) * 0.04, 0.4, 0.85));
        idx++;
      }
    }
    this.beds.count = idx;
    this.beds.instanceMatrix.needsUpdate = true;
    if (this.beds.instanceColor) this.beds.instanceColor.needsUpdate = true;
    this.root.add(this.beds);
  }

  private buildDucks() {
    const parts: THREE.BufferGeometry[] = [
      colSph(0.32, 0, 0.32, 0, 0xffffff, 0.75, 10),
      colSph(0.18, 0, 0.58, 0.26, 0xffffff, 1, 8),
      colCone(0.1, 0.22, 0, 0.55, 0.48, 0xf2a93b, 6),
      colCone(0.16, 0.3, 0, 0.38, -0.38, 0xe8e0cc, 6),
    ];
    // beak cone points +z after a 90-degree X tilt
    const geo = mergeGeometries(parts)!; parts.forEach((g) => g.dispose());
    this.ducks = new THREE.InstancedMesh(geo, mats.std({ vertexColors: true, roughness: 0.7 }), 16);
    this.ducks.name = 'park-pbr-ducks'; this.ducks.castShadow = false; this.ducks.frustumCulled = false;
    let seed = 98765;
    const rnd = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
    for (let i = 0; i < 16; i++) {
      const land = i >= 12;
      this.duckBase.push({
        cx: land ? FEEDS[i - 12].x : LAKE_X, cz: land ? FEEDS[i - 12].z : LAKE_Z,
        land, fx: land ? FEEDS[i - 12].x : 0, fz: land ? FEEDS[i - 12].z : 0,
        a0: rnd() * Math.PI * 2, speed: 0.06 + rnd() * 0.09, phase: rnd() * Math.PI * 2,
      });
      this.ducks.setColorAt(i, _c.setHex(i % 4 === 0 ? 0xffe9b0 : 0xffffff));
    }
    this.ducks.instanceMatrix.needsUpdate = true;
    if (this.ducks.instanceColor) this.ducks.instanceColor.needsUpdate = true;
    this.root.add(this.ducks);
  }

  private buildFeeds() {
    const geo = new THREE.CylinderGeometry(1.1, 1.1, 0.07, 14);
    this.feeds = new THREE.InstancedMesh(geo, mats.std({
      color: 0xffffff, roughness: 0.4, transparent: true, opacity: 0.9,
    }), FEEDS.length);
    this.feeds.name = 'park-pbr-feeds'; this.feeds.frustumCulled = false;
    FEEDS.forEach((f, i) => {
      _p.set(f.x, GY + 0.06, f.z); _q.identity(); _s.setScalar(1);
      _m.compose(_p, _q, _s); this.feeds.setMatrixAt(i, _m);
      this.feeds.setColorAt(i, _c.setHex(0xe8a33d));
    });
    this.feeds.instanceMatrix.needsUpdate = true;
    if (this.feeds.instanceColor) this.feeds.instanceColor.needsUpdate = true;
    this.root.add(this.feeds);
  }

  private refreshFeedColors() {
    FEEDS.forEach((f, i) => this.feeds.setColorAt(i, _c.setHex(this.game.time < f.pickedUntil ? 0x5a6a55 : 0xe8a33d)));
    if (this.feeds.instanceColor) this.feeds.instanceColor.needsUpdate = true;
  }

  update(dt: number) {
    if (dt <= 0) return;
    const p = this.game.player.position;
    let nearest = Infinity;
    for (const lot of LOTS) nearest = Math.min(nearest, Math.hypot(p.x - lot.x, p.z - lot.z));
    this.visible = nearest < 600;
    this.root.visible = this.visible;
    if (!this.visible) { this.hint.style.opacity = '0'; this.holdT = 0; this.holdIdx = -1; return; }
    if (this.grassPatch) this.grassPatch.visible = this.texturesOk;
    if (this.pathPatch) this.pathPatch.visible = this.texturesOk;
    const hour = this.game.gfx.timeOfDay;
    if (this.prevHour >= 20 && hour < 5 && FEEDS.some((f) => f.pickedUntil > 0)) {
      FEEDS.forEach((f) => { f.pickedUntil = 0; }); this.refreshFeedColors();
    }
    this.prevHour = hour;
    // Foam fringe brightens as uWet rises.
    const wet = globalUniforms.uWet.value;
    if (this.lakeFringe) (this.lakeFringe.material as THREE.MeshBasicMaterial).opacity = 0.22 + wet * 0.55 + Math.sin(this.game.time * 1.4) * 0.06;
    // Ducks: swimmers circle the lake, land ducks waddle around their feeding spot.
    const t = this.game.time;
    for (let i = 0; i < this.duckBase.length; i++) {
      const d = this.duckBase[i];
      let x: number, z: number, yaw: number, y = GY + 0.05;
      if (d.land) {
        const a = d.a0 + t * d.speed * 2.2;
        x = d.fx + Math.cos(a) * 2.2; z = d.fz + Math.sin(a) * 2.2;
        yaw = Math.atan2(-Math.sin(a) * d.speed, Math.cos(a) * d.speed);
        y = GY + Math.abs(Math.sin(t * 6 + d.phase)) * 0.05;
      } else {
        const a = d.a0 + t * d.speed;
        const r = 13 + Math.sin(t * 0.23 + d.phase) * 5.5;
        x = d.cx + Math.cos(a) * r; z = d.cz + Math.sin(a) * r;
        yaw = Math.atan2(-Math.sin(a), Math.cos(a));
        y = GY + 0.08 + Math.sin(t * 2 + d.phase) * 0.04;
      }
      this.dummy.position.set(x, y, z);
      this.dummy.rotation.set(0, yaw, Math.sin(t * 3 + d.phase) * 0.08);
      this.dummy.scale.setScalar(1);
      this.dummy.updateMatrix();
      this.ducks.setMatrixAt(i, this.dummy.matrix);
    }
    this.ducks.instanceMatrix.needsUpdate = true;
    let hint = '';
    if (!this.game.player.vehicle) {
      // Feeding spots: hold E for 3 s.
      for (let i = 0; i < FEEDS.length; i++) {
        if (Math.hypot(p.x - FEEDS[i].x, p.z - FEEDS[i].z) < 2.6) {
          this.game.frameBlips.push({ x: FEEDS[i].x, z: FEEDS[i].z, color: '#ffd23f' });
          if (this.game.time >= FEEDS[i].pickedUntil) {
            hint = `HOLD E - SCATTERING SEED ${Math.min(3, this.holdT).toFixed(1)} / 3.0 s`;
            if (this.holdIdx === i && this.game.input.down('KeyE')) {
              this.holdT += dt;
              if (this.holdT >= 3) {
                FEEDS[i].pickedUntil = this.game.time + PICK_SECONDS;
                this.refreshFeedColors();
                const pay = 40 + Math.floor(Math.random() * 51);
                this.game.bus.emit('cash', { amount: pay, reason: 'fed the park ducks' });
                this.game.bus.emit('toast', { big: 'DUCKS FED!', small: `The flock waddles in - +${pay} dollars` });
                this.holdT = 0; this.holdIdx = -1; hint = '';
              }
            } else { this.holdT = 0; this.holdIdx = i; }
          } else hint = 'Feeding spot picked - re-fills overnight';
          break;
        }
      }
      if (this.holdIdx >= 0 && hint === '') { this.holdT = 0; this.holdIdx = -1; }
      // Bench snack: single E press, 30 s cooldown.
      if (hint === '' && this.game.input.pressed('KeyE') && this.game.time >= this.snackCdUntil) {
          for (const b of this.benchSpots) {
            if (Math.hypot(p.x - b.x, p.z - b.z) < 2.2) {
              if (this.game.player.cash < 5) {
                this.game.bus.emit('toast', { big: 'PARK SNACK', small: '5 dollars a snack' });
              } else {
                this.game.bus.emit('cash', { amount: -5, reason: 'park snack' });
                this.game.player.health = Math.min(100, this.game.player.health + 10);
                this.game.bus.emit('toast', { big: 'PARK SNACK', small: 'Bench-side treat - +10 HP' });
                this.snackCdUntil = this.game.time + 30;
              }
              break;
            }
          }
      }
    } else { this.holdT = 0; this.holdIdx = -1; }
    if (hint === '' && !this.game.player.vehicle) {
      for (const b of this.benchSpots) if (Math.hypot(p.x - b.x, p.z - b.z) < 2.2) { hint = 'E - Park snack · 5 dollars · +10 HP'; break; }
    }
    if (this.hint.textContent !== hint) this.hint.textContent = hint;
    this.hint.style.opacity = hint ? '1' : '0';
  }
}

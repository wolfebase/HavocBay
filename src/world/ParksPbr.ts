/**
 * S300 - Parks PBR: real CC0 grass + gravel-path patches over every city park
 * (enumerated from game.city.parks, fallback to six known park pads), with
 * instanced benches / picnic tables / bins and picnic blankets. Wet-darkening
 * and a 120-150 m distance fade ride on the shared leafy_grass / pavement_03
 * sets (already credited, Poly Haven CC0); if a texture is missing the patch
 * layer hides and the furniture still stands. Park-keeper shift (hold E at a
 * bin, 6 litter spots) and a once-a-day picnic hamper at a table.
 * Static geometry: 4 draws total, visibility + interactions only within
 * 600 m, no per-frame allocation.
 */
import { cityArt } from './CityArt';
import { lawnHook } from './Lawn';
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { globalUniforms } from '../render/Gfx';
import { baseHook, hook, pbrMaterial, wetHook, worldUVHook } from './Materials';
import type { Game, System } from '../core/Game';

const STEP = 16, PATH_STEP = 8;
const FADE_NEAR = 120, FADE_FAR = 150;
const HOLD = 2, LITTER_N = 6;
const FALLBACK: { x: number; z: number; w: number; d: number; kind: string }[] = [
  { x: -41, z: 41, w: 55, d: 55, kind: 'park' }, { x: 41, z: 205, w: 55, d: 55, kind: 'park' },
  { x: -123, z: -123, w: 55, d: 55, kind: 'park' }, { x: 205, z: 287, w: 55, d: 55, kind: 'park' },
  { x: -287, z: 205, w: 55, d: 55, kind: 'park' }, { x: 451, z: -287, w: 55, d: 55, kind: 'park' },
];

const _c = new THREE.Color();
const _dummy = new THREE.Object3D();

function fadeHook() {
  return (s: THREE.WebGLProgramParametersWithUniforms) => {
    s.fragmentShader = s.fragmentShader.replace('#include <map_fragment>', `#include <map_fragment>
      diffuseColor.a *= smoothstep(${FADE_FAR.toFixed(1)}, ${FADE_NEAR.toFixed(1)}, length(cameraPosition - vHbW)) * 0.95;`);
  };
}

function paint(geo: THREE.BufferGeometry, color: number): THREE.BufferGeometry {
  _c.set(color);
  const n = geo.attributes.position.count;
  const col = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { col[i * 3] = _c.r; col[i * 3 + 1] = _c.g; col[i * 3 + 2] = _c.b; }
  geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
  return geo;
}

function colBox(w: number, h: number, d: number, x: number, y: number, z: number, yaw: number, color: number): THREE.BufferGeometry {
  const g = paint(new THREE.BoxGeometry(w, h, d), color);
  g.applyMatrix4(new THREE.Matrix4().makeRotationY(yaw).setPosition(x, y, z));
  return g;
}

function gridPatch(x0: number, z0: number, x1: number, z1: number, step: number, lift: number, ground: (x: number, z: number) => number): THREE.BufferGeometry | null {
  const nx = Math.max(1, Math.round((x1 - x0) / step)), nz = Math.max(1, Math.round((z1 - z0) / step));
  const pos = new Float32Array((nx + 1) * (nz + 1) * 3);
  const uv = new Float32Array((nx + 1) * (nz + 1) * 2);
  let vi = 0, ui = 0;
  for (let j = 0; j <= nz; j++) for (let i = 0; i <= nx; i++) {
    const x = x0 + i * step, z = z0 + j * step;
    pos[vi++] = x; pos[vi++] = ground(x, z) + lift; pos[vi++] = z;
    uv[ui++] = x; uv[ui++] = z;
  }
  const idx: number[] = [];
  for (let j = 0; j < nz; j++) for (let i = 0; i < nx; i++) {
    const a = j * (nx + 1) + i, b = a + 1, c = a + nx + 1, d = c + 1;
    idx.push(a, c, b, b, c, d);
  }
  if (!idx.length) return null;
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  g.setIndex(idx); g.computeVertexNormals();
  return g;
}

type FurnKind = 'bench' | 'table' | 'bin';
interface Furn { x: number; z: number; yaw: number; kind: FurnKind }

export class ParksPbr implements System {
  private root = new THREE.Group();
  private grass!: THREE.Mesh;
  private paths!: THREE.Mesh;
  private furniture!: THREE.InstancedMesh;
  private blankets!: THREE.InstancedMesh;
  private parks: { x: number; z: number; w: number; d: number; kind: string }[] = [];
  private furn: Furn[] = [];
  private litter: { x: number; z: number }[] = [];
  private visible = false;
  private texturesOk = true;
  private shift = false;
  private shiftPark = -1;
  private litterIdx = 0;
  private holdT = 0;
  private cleanTotal = 0;
  private day = 0;
  private prevHour = -1;
  private hamperDay = -1;
  private tickAcc = 0;
  private hint = document.createElement('div');

  constructor(private game: Game) {
    (game as any).parksPbr = this;
    this.root.name = 'parks-pbr'; this.root.visible = false;
    game.gfx.scene.add(this.root);
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffe9b0;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    try {
      const src = game.city.parks?.length ? game.city.parks : FALLBACK;
      this.parks = src.map((p) => ({ x: p.x, z: p.z, w: p.w, d: p.d, kind: p.kind }));
      const ground = (x: number, z: number) => {
        try { const y = game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* flat fallback */ }
        return 0.18;
      };
      const grassMat = hook(pbrMaterial('leafy_grass', { color: 0xb8c890, normalScale: 0.8 }), 'parks-grass-v2' + (cityArt.lawns ? 'g' : ''),
        baseHook, worldUVHook(1 / 4), lawnHook(), fadeHook(), wetHook(0.6));
      const pathMat = hook(pbrMaterial('pavement_03', { color: 0xd8c8a8 }), 'parks-path-v1',
        baseHook, worldUVHook(1 / 3), fadeHook(), wetHook(0.8));
      grassMat.transparent = true; grassMat.depthWrite = false;
      pathMat.transparent = true; pathMat.depthWrite = false;
      const grassParts: THREE.BufferGeometry[] = [], pathParts: THREE.BufferGeometry[] = [];
      for (const p of this.parks) {
        if (p.x === -41 && p.z === 41) { // round the bank (RoomBank.ts) in its middle, never over its floor
          const w = p.w / 2, d = p.d / 2, bx = 8.5, bz = 6.5;
          for (const [x0, z0, x1, z1] of [[-w, -d, -bx, d], [bx, -d, w, d], [-bx, -d, bx, -bz], [-bx, bz, bx, d]]) { const q = gridPatch(p.x + x0, p.z + z0, p.x + x1, p.z + z1, 1, 0.05, ground); if (q) grassParts.push(q); }
          for (const [x0, z0, x1, z1] of [[2 - w, -2, -bx, 2], [bx, -2, w - 2, 2], [-2, 2 - d, 2, -bz], [-2, bz, 2, d - 2]]) { const q = gridPatch(p.x + x0, p.z + z0, p.x + x1, p.z + z1, 1, 0.07, ground); if (q) pathParts.push(q); }
          continue;
        }
        const g = gridPatch(p.x - p.w / 2, p.z - p.d / 2, p.x + p.w / 2, p.z + p.d / 2, STEP, 0.05, ground);
        if (g) grassParts.push(g);
        // Cross paths through the centre, clear of the kerbs.
        const h = gridPatch(p.x - p.w / 2 + 2, p.z - 1.75, p.x + p.w / 2 - 2, p.z + 1.75, PATH_STEP, 0.07, ground);
        const v = gridPatch(p.x - 1.75, p.z - p.d / 2 + 2, p.x + 1.75, p.z + p.d / 2 - 2, PATH_STEP, 0.07, ground);
        if (h) pathParts.push(h); if (v) pathParts.push(v);
      }
      if (grassParts.length) {
        this.grass = new THREE.Mesh(mergeGeometries(grassParts)!, grassMat);
        this.grass.name = 'parks-pbr-grass'; this.grass.renderOrder = 2; this.grass.receiveShadow = true; this.grass.frustumCulled = false;
        this.root.add(this.grass);
      }
      if (pathParts.length) {
        this.paths = new THREE.Mesh(mergeGeometries(pathParts)!, pathMat);
        this.paths.name = 'parks-pbr-paths'; this.paths.renderOrder = 3; this.paths.receiveShadow = true; this.paths.frustumCulled = false;
        this.root.add(this.paths);
      }
      grassParts.concat(pathParts).forEach((g) => g.dispose());
    } catch { this.texturesOk = false; }
    fetch('/assets/textures/leafy_grass/leafy_grass_diff_1k.jpg')
      .then((r) => { r.body?.cancel(); if (!r.ok) this.texturesOk = false; })
      .catch(() => { this.texturesOk = false; });
    try { this.hamperDay = parseInt(localStorage.getItem('havocbay-picnic') ?? '-1', 10); } catch { /* private mode */ }
    const ground = (x: number, z: number) => {
      try { const y = game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* flat fallback */ }
      return 0.18;
    };
    this.buildFurniture(ground);
    this.buildBlankets(ground);
  }

  debug() {
    return {
      active: this.shift || this.holdT > 0,
      visible: this.visible,
      patches: this.parks.length,
      clean: this.cleanTotal,
      shift: this.shift, litterIdx: this.litterIdx,
      furniture: this.furn.length, texturesOk: this.texturesOk,
      wet: +globalUniforms.uWet.value.toFixed(2), hour: this.game.gfx.timeOfDay,
    };
  }

  private buildFurniture(ground: (x: number, z: number) => number) {
    // Bench: seat + back + legs, vertex-coloured wood / steel.
    const parts = [
      colBox(2.2, 0.1, 0.55, 0, 0.45, 0, 0, 0x8a5f36),
      colBox(2.2, 0.55, 0.09, 0, 0.85, -0.24, 0, 0x7a5230),
      colBox(0.09, 0.45, 0.5, -1.0, 0.22, 0, 0, 0x4a5560),
      colBox(0.09, 0.45, 0.5, 1.0, 0.22, 0, 0, 0x4a5560),
    ];
    const geo = mergeGeometries(parts)!; parts.forEach((g) => g.dispose());
    const kinds: FurnKind[] = ['bench', 'table', 'bin'];
    let seed = 987654;
    const rnd = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
    for (const p of this.parks) {
      for (let k = 0; k < 4; k++) {
        const ang = rnd() * Math.PI * 2;
        const rad = 16 + rnd() * 9; // lawn ring, clear of the centre paths
        const x = p.x + Math.cos(ang) * rad, z = p.z + Math.sin(ang) * rad;
        if (Math.abs(x - p.x) < p.w / 2 - 1 && Math.abs(z - p.z) < p.d / 2 - 1)
          this.furn.push({ x, z, yaw: Math.atan2(p.x - x, p.z - z), kind: kinds[k % 3] });
      }
    }
    this.furniture = new THREE.InstancedMesh(geo, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.85, metalness: 0.05 }), this.furn.length);
    this.furniture.name = 'parks-pbr-furniture'; this.furniture.castShadow = true; this.furniture.frustumCulled = false;
    this.furn.forEach((f, i) => {
      _dummy.position.set(f.x, ground(f.x, f.z), f.z);
      _dummy.rotation.set(0, f.yaw, 0);
      if (f.kind === 'table') _dummy.scale.set(1.3, 1.15, 1.3);
      else if (f.kind === 'bin') _dummy.scale.set(0.35, 0.9, 0.35);
      else _dummy.scale.set(1, 1, 1);
      _dummy.updateMatrix(); this.furniture.setMatrixAt(i, _dummy.matrix);
      this.furniture.setColorAt(i, _c.setHex(f.kind === 'bin' ? 0x88aacc : 0xffffff));
    });
    this.furniture.instanceMatrix.needsUpdate = true;
    if (this.furniture.instanceColor) this.furniture.instanceColor.needsUpdate = true;
    this.root.add(this.furniture);
  }

  private buildBlankets(ground: (x: number, z: number) => number) {
    const parts = [
      colBox(2.0, 0.05, 1.5, 0, 0.03, 0, 0, 0xc23b4e),
      colBox(0.55, 0.3, 0.4, 0.6, 0.2, 0.45, 0, 0xd8b25a),
    ];
    const geo = mergeGeometries(parts)!; parts.forEach((g) => g.dispose());
    const count = Math.min(16, Math.max(4, this.parks.length));
    this.blankets = new THREE.InstancedMesh(geo, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.95 }), count);
    this.blankets.name = 'parks-pbr-blankets'; this.blankets.frustumCulled = false;
    let seed = 24680;
    const rnd = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
    for (let i = 0; i < count; i++) {
      const p = this.parks[i % this.parks.length];
      const x = p.x + (rnd() - 0.5) * (p.w - 14), z = p.z + (rnd() - 0.5) * (p.d - 14);
      _dummy.position.set(x, ground(x, z) + 0.02, z);
      _dummy.rotation.set(0, rnd() * Math.PI, 0); _dummy.scale.set(1, 1, 1);
      _dummy.updateMatrix(); this.blankets.setMatrixAt(i, _dummy.matrix);
      this.blankets.setColorAt(i, _c.setHSL(0.95 + rnd() * 0.15, 0.55, 0.6));
    }
    this.blankets.instanceMatrix.needsUpdate = true;
    if (this.blankets.instanceColor) this.blankets.instanceColor.needsUpdate = true;
    this.root.add(this.blankets);
  }

  private startShift(parkIdx: number) {
    this.shift = true; this.shiftPark = parkIdx; this.litterIdx = 0; this.holdT = 0;
    const p = this.parks[parkIdx];
    let seed = 1357 + parkIdx * 977;
    const rnd = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
    this.litter = [];
    for (let i = 0; i < LITTER_N; i++) {
      const ang = (i / LITTER_N) * Math.PI * 2 + rnd() * 0.5;
      this.litter.push({ x: p.x + Math.cos(ang) * (12 + rnd() * 12), z: p.z + Math.sin(ang) * (12 + rnd() * 12) });
    }
    this.game.bus.emit('toast', { big: 'PARK-KEEPER SHIFT', small: `Clear ${LITTER_N} litter spots - hold E at each for ${HOLD} s` });
  }

  private finishShift() {
    this.shift = false; this.litterIdx = 0; this.holdT = 0; this.litter = [];
    const pay = 120 + Math.floor(Math.random() * 131);
    this.cleanTotal += LITTER_N;
    this.game.bus.emit('cash', { amount: pay, reason: 'park-keeper shift' });
    this.game.bus.emit('toast', { big: 'PARK SPARKLING!', small: `All litter cleared - +${pay} dollars` });
  }

  private giveHamper() {
    this.hamperDay = this.day;
    try { localStorage.setItem('havocbay-picnic', String(this.day)); } catch { /* ignore */ }
    (this.game.player as any).health = Math.min((this.game.player as any).maxHealth ?? 100, this.game.player.health + 15);
    this.game.bus.emit('toast', { big: 'PICNIC HAMPER', small: 'A tasty spread - +15 HP' });
  }

  update(dt: number) {
    if (dt <= 0) return;
    const p = this.game.player.position;
    let near = false;
    for (const park of this.parks) if (Math.hypot(p.x - park.x, p.z - park.z) < 600) { near = true; break; }
    this.visible = near;
    this.root.visible = near;
    if (this.grass) this.grass.visible = this.texturesOk;
    if (this.paths) this.paths.visible = this.texturesOk;
    if (!near) { this.hint.style.opacity = '0'; this.shift = false; this.holdT = 0; return; }
    // 1 Hz director: day rollover (hamper re-arms overnight), nothing else per-frame.
    this.tickAcc += dt;
    const hour = this.game.gfx.timeOfDay;
    if (this.prevHour >= 20 && hour < 5) this.day++;
    this.prevHour = hour;
    if (this.tickAcc >= 1) this.tickAcc -= 1;
    if (this.game.player.vehicle) { this.hint.style.opacity = '0'; this.holdT = 0; return; }
    if (!this.shift && this.furn.some((f) => (f.kind === 'bin' || f.kind === 'table') && Math.hypot(p.x - f.x, p.z - f.z) < 2.6)) (this.game as any).interact?.line?.('Litter shift at a bin, hamper at a table');
    let hint = '';
    if (this.shift) {
      const t = this.litter[this.litterIdx];
      if (t) {
        this.game.frameBlips.push({ x: t.x, z: t.z, color: '#ffd23f' });
        if (Math.hypot(p.x - t.x, p.z - t.z) < 2.6) {
          hint = `HOLD E - CLEARING LITTER ${this.litterIdx + 1}/${LITTER_N}  ${Math.min(HOLD, this.holdT).toFixed(1)} / ${HOLD}.0 s`;
          if (this.game.input.down('KeyE')) {
            this.holdT += dt;
            if (this.holdT >= HOLD) {
              this.holdT = 0; this.litterIdx++;
              if (this.litterIdx >= LITTER_N) this.finishShift();
            }
          } else this.holdT = 0;
        }
      }
    } else if (this.game.input.pressed('KeyE')) {
      let best = -1, bestD = 2.6;
      for (let i = 0; i < this.furn.length; i++) {
        const d = Math.hypot(p.x - this.furn[i].x, p.z - this.furn[i].z);
        if (d < bestD) { bestD = d; best = i; }
      }
      if (best >= 0) {
        const f = this.furn[best];
        if (f.kind === 'bin') {
          const pi = this.parks.reduce((bi, park, i) => Math.hypot(p.x - park.x, p.z - park.z) < Math.hypot(p.x - this.parks[bi].x, p.z - this.parks[bi].z) ? i : bi, 0);
          this.startShift(pi);
        } else if (f.kind === 'table') {
          if (this.hamperDay === this.day) hint = 'Picnic hamper already claimed today';
          else this.giveHamper();
        }
      }
    }
    if (this.hint.textContent !== hint) this.hint.textContent = hint;
    this.hint.style.opacity = hint ? '1' : '0';
  }
}

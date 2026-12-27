/**
 * S518 - Farm PBR lawn layer: the grass / fence / hedge half of the farmstead
 * realism upgrade, complementing FarmPbr.ts (walls, tin roofs, yard ground).
 * One terrain-sampled lawn patch per clear front plot of Larkin Farm and
 * Ochre Hill Farm re-skinned with the already-credited CC0 leafy_grass set
 * (world-space UVs, wet-darkening from uWet, distance fade past 120 m), plus
 * one InstancedMesh of front-plot fence posts and feed troughs and one
 * InstancedMesh of overgrown hedges. Trimming a hedge through game.interact
 * (hold 3 s) pays 40-90 dollars and keeps it neat for 20 real minutes.
 * Never rebuilds a house or barn. Procedural fallback: if the grass texture
 * fails to load the lawn patches hide and the RuralFarm ground stays.
 */
import * as THREE from 'three';
import { mats } from '../render/Mats';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { Assets } from '../render/Assets';
import { baseHook, hook, wetHook, worldUVHook } from './Materials';
import { FARMSTEADS } from './RuralLayout';
import type { Game, System } from '../core/Game';

const FADE_NEAR = 120, FADE_FAR = 150;
const TRIM_HOLD = 3, TRIM_LIFE = 1200; // seconds (game.time runs in real seconds)
const HEDGES_PER_FARM = 4;

interface FarmCtx { name: string; x: number; z: number; yaw: number; P: (a: number, b: number) => [number, number] }
interface Hedge { x: number; y: number; z: number; yaw: number; farm: number; trimmedUntil: number; overgrown: boolean; idx: number }

function fadeHook() {
  return (s: THREE.WebGLProgramParametersWithUniforms) => {
    s.fragmentShader = s.fragmentShader.replace('#include <map_fragment>', `#include <map_fragment>
      diffuseColor.a *= smoothstep(${FADE_FAR.toFixed(1)}, ${FADE_NEAR.toFixed(1)}, length(cameraPosition - vHbW)) * 0.95;`);
  };
}
function mulberry(seed: number) {
  let a = seed >>> 0;
  return () => { a |= 0; a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

export class FarmLawn implements System {
  private root = new THREE.Group();
  private lawnMeshes: THREE.Mesh[] = [];
  private props!: THREE.InstancedMesh; // fence posts + feed troughs, one draw
  private hedgesMesh!: THREE.InstancedMesh; // all hedges, one draw
  private hedges: Hedge[] = [];
  private farms: FarmCtx[] = [];
  private visible = false;
  private trimmedTotal = 0;
  private texturesOk = true;
  private rng = mulberry(5181);

  constructor(private game: Game) {
    (game as any).farmLawn = this;
    this.root.name = 'farm-lawn';
    this.root.visible = false;
    game.gfx.scene.add(this.root);
    for (const f of FARMSTEADS) {
      const cs = Math.cos(f.yaw), sn = Math.sin(f.yaw);
      this.farms.push({ name: f.name, x: f.x, z: f.z, yaw: f.yaw, P: (a, b) => [f.x + a * cs + b * sn, f.z - a * sn + b * cs] });
    }
    this.buildLawn();
    this.buildProps();
    this.buildHedges();
    fetch('/assets/textures/leafy_grass/leafy_grass_diff_1k.jpg').then((r) => { r.body?.cancel(); if (!r.ok) this.hideLawn(); }).catch(() => this.hideLawn());
  }

  debug() {
    return {
      active: this.visible && this.hedges.some((h) => h.overgrown),
      visible: this.visible,
      farmsteads: this.farms.length,
      trimmed: this.trimmedTotal,
      hedges: this.hedges.length,
      overgrown: this.hedges.filter((h) => h.overgrown).length,
      texturesOk: this.texturesOk,
    };
  }

  private hideLawn() { this.texturesOk = false; for (const m of this.lawnMeshes) m.visible = false; }

  private groundY(x: number, z: number) {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* pad fallback */ }
    return 0;
  }

  /** Terrain-sampled rectangular lawn patch (local a/b), offset above FarmPbr ground. */
  private buildLawn() {
    // Front lawn south of the house (b 13..17, clear of porch) and an east meadow
    // east of the barn (a 17.5..23.5) - both inside the fence, no buildings.
    const patches: [number, number, number, number][] = [[-22, 22, 13, 17], [17.5, 23.5, -9, 1]];
    const parts: THREE.BufferGeometry[] = [];
    for (const f of this.farms) {
      for (const [a0, a1, b0, b1] of patches) {
        const na = Math.max(2, Math.round((a1 - a0) / 2)), nb = Math.max(2, Math.round((b1 - b0) / 2));
        const pos: number[] = [], uv: number[] = [], idx: number[] = [];
        for (let j = 0; j <= nb; j++) for (let i = 0; i <= na; i++) {
          const a = a0 + ((a1 - a0) * i) / na, b = b0 + ((b1 - b0) * j) / nb;
          const [x, z] = f.P(a, b);
          pos.push(x, this.groundY(x, z) + 0.12, z); uv.push(a * 0.25, b * 0.25);
        }
        for (let j = 0; j < nb; j++) for (let i = 0; i < na; i++) {
          const q = j * (na + 1) + i; idx.push(q, q + 1, q + na + 1, q + 1, q + na + 2, q + na + 1);
        }
        const g = new THREE.BufferGeometry();
        g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
        g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
        g.setIndex(idx); g.computeVertexNormals();
        if ((g.getAttribute('normal') as THREE.BufferAttribute).getY(0) < 0) {
          for (let t = 0; t < idx.length; t += 3) { const s = idx[t + 1]; idx[t + 1] = idx[t + 2]; idx[t + 2] = s; }
          g.setIndex(idx); g.computeVertexNormals();
        }
        parts.push(g);
      }
    }
    const mat = hook(new THREE.MeshStandardMaterial({
      map: Assets.texture('assets/textures/leafy_grass/leafy_grass_diff_1k.jpg', { srgb: true, aniso: 4 }),
      normalMap: Assets.texture('assets/textures/leafy_grass/leafy_grass_nor_gl_1k.jpg', { aniso: 4 }),
      roughnessMap: Assets.texture('assets/textures/leafy_grass/leafy_grass_rough_1k.jpg', { aniso: 4 }),
      roughness: 1, metalness: 0, transparent: true, depthWrite: false,
      polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
    }), 'farm-lawn-grass-v1', baseHook, worldUVHook(1 / 4), fadeHook(), wetHook(1));
    const merged = mergeGeometries(parts.map((p) => p.toNonIndexed()), false);
    if (merged) {
      const m = new THREE.Mesh(merged, mat);
      m.name = 'farm-lawn'; m.receiveShadow = true; m.renderOrder = 5; m.frustumCulled = false;
      this.root.add(m); this.lawnMeshes.push(m);
    }
    parts.forEach((p) => p.dispose());
  }

  /** 12 fence posts along the front (b=17.5) plus 2 feed troughs per farm, one InstancedMesh. */
  private buildProps() {
    const POSTS = 12, TROUGH = 2;
    const count = this.farms.length * (POSTS + TROUGH);
    const geo = new THREE.BoxGeometry(1, 1, 1);
    const mat = mats.std({ roughness: 0.95, metalness: 0.05 });
    this.props = new THREE.InstancedMesh(geo, mat, count);
    this.props.name = 'farm-lawn-props';
    this.props.castShadow = false; this.props.frustumCulled = false;
    this.props.matrixAutoUpdate = false;
    const m = new THREE.Matrix4(), col = new THREE.Color();
    let i = 0;
    for (const f of this.farms) {
      for (let k = 0; k < POSTS; k++) {
        const a = -20.6 + (41.2 * k) / (POSTS - 1);
        const [x, z] = f.P(a, 17.5);
        m.makeRotationY(f.yaw).setPosition(x, this.groundY(x, z) + 0.65, z);
        m.scale(new THREE.Vector3(0.16, 1.3, 0.16));
        this.props.setMatrixAt(i, m);
        this.props.setColorAt(i, col.setHSL(0.08, 0.4, 0.3 + this.rng() * 0.1));
        i++;
      }
      for (let k = 0; k < TROUGH; k++) {
        const a = k === 0 ? -8 : 12;
        const [x, z] = f.P(a, 15.6);
        m.makeRotationY(f.yaw).setPosition(x, this.groundY(x, z) + 0.3, z);
        m.scale(new THREE.Vector3(2.1, 0.55, 0.8));
        this.props.setMatrixAt(i, m);
        this.props.setColorAt(i, col.set(0.42, 0.44, 0.46));
        i++;
      }
    }
    this.props.instanceMatrix.needsUpdate = true;
    if (this.props.instanceColor) this.props.instanceColor.needsUpdate = true;
    this.root.add(this.props);
  }

  /** Four hedges per farm along the front lawn edge (b=13.2) and east meadow edge. */
  private buildHedges() {
    const spots: [number, number][] = [[-19, 13.2], [-6, 13.2], [7, 13.2], [20.5, -4]];
    const geo = new THREE.BoxGeometry(3.4, 1.1, 0.9);
    const mat = mats.std({ roughness: 1 });
    this.hedgesMesh = new THREE.InstancedMesh(geo, mat, this.farms.length * HEDGES_PER_FARM);
    this.hedgesMesh.name = 'farm-lawn-hedges';
    this.hedgesMesh.castShadow = false; this.hedgesMesh.frustumCulled = false;
    this.hedgesMesh.matrixAutoUpdate = false;
    let idx = 0;
    for (let fi = 0; fi < this.farms.length; fi++) {
      const f = this.farms[fi];
      for (const [a, b] of spots) {
        const [x, z] = f.P(a, b);
        this.hedges.push({ x, y: this.groundY(x, z) + 0.55, z, yaw: f.yaw, farm: fi, trimmedUntil: 0, overgrown: true, idx });
        this.setHedge(idx, true);
        idx++;
      }
    }
    this.hedgesMesh.instanceMatrix.needsUpdate = true;
    if (this.hedgesMesh.instanceColor) this.hedgesMesh.instanceColor.needsUpdate = true;
    this.root.add(this.hedgesMesh);
  }

  private setHedge(idx: number, overgrown: boolean) {
    const h = this.hedges[idx];
    const s = overgrown ? 1.35 : 1.0;
    const m = new THREE.Matrix4().makeRotationY(h.yaw).scale(new THREE.Vector3(s, s, s)).setPosition(h.x, h.y, h.z);
    this.hedgesMesh.setMatrixAt(idx, m);
    this.hedgesMesh.setColorAt(idx, new THREE.Color().setHSL(0.33, overgrown ? 0.45 : 0.6, overgrown ? 0.24 : 0.34));
  }

  update(dt: number) {
    if (dt <= 0) return;
    const p = this.game.player.position;
    let near = false;
    for (const f of this.farms) if (Math.hypot(p.x - f.x, p.z - f.z) < 650) { near = true; break; }
    this.visible = near;
    this.root.visible = near;
    if (!near) return;
    // Regrow hedges whose 20-minute trim has expired.
    const now = this.game.time;
    for (const h of this.hedges) {
      if (!h.overgrown && now >= h.trimmedUntil) { h.overgrown = true; this.setHedge(h.idx, true); }
    }
    this.hedgesMesh.instanceMatrix.needsUpdate = true;
    if (this.hedgesMesh.instanceColor) this.hedgesMesh.instanceColor.needsUpdate = true;
    if (this.game.player.vehicle) return;
    // One offer for the nearest overgrown hedge in reach; Interact arbitrates.
    let best: Hedge | null = null; let bd = 6;
    for (const h of this.hedges) {
      if (!h.overgrown) continue;
      const d = Math.hypot(p.x - h.x, p.z - h.z);
      if (d < bd) { bd = d; best = h; }
    }
    if (!best) return;
    const inter = (this.game as any).interact as { offer?: (o: object) => void } | undefined;
    if (!inter?.offer) return;
    const h = best;
    inter.offer({
      id: `farm-hedge-${h.idx}`,
      x: h.x, y: h.y + 0.5, z: h.z, r: 3.2, hold: TRIM_HOLD, priority: 3,
      label: 'Trim overgrown hedge',
      act: () => this.trim(h),
    });
  }

  private trim(h: Hedge) {
    if (!h.overgrown) return;
    h.overgrown = false;
    h.trimmedUntil = this.game.time + TRIM_LIFE;
    this.trimmedTotal++;
    this.setHedge(h.idx, false);
    this.hedgesMesh.instanceMatrix.needsUpdate = true;
    if (this.hedgesMesh.instanceColor) this.hedgesMesh.instanceColor.needsUpdate = true;
    const pay = 40 + Math.floor(this.rng() * 51);
    this.game.bus.emit('cash', { amount: pay, reason: 'farm hedge trim' });
    this.game.bus.emit('toast', { big: 'HEDGE TRIMMED!', small: `+${pay} dollars - neat for 20 minutes` });
    this.game.shake = Math.max(this.game.shake, 0.15);
  }
}

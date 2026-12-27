import { addSidewalkObstacle } from './SidewalkObstacles';
import * as THREE from 'three';
import { JOB_SPOTS } from './JobSpots';
import RAPIER from '@dimforge/rapier3d-compat';
import { globalUniforms } from '../render/Gfx';
import { PITCH, HALF, BLOCK, type Rng } from './Layout';
import type { Plan, Part } from './BlockPlan';
import { PropBatch, furniture, SIGNAL_HEADS, signalFar, lampFar, roundFar } from './PropKit';
import { hook, baseHook, weatherHook, addChunked, mat4, CHUNK } from './Materials';
import { shopNameAtlas } from './ShopNames';
import { keepOut } from './KeepOut';
import { clip } from './BuildClip';
import { DSTYLE, furnitureTint } from './DistrictStyle';
import { mats } from '../render/Mats';

export interface PropRef { type: string; position: THREE.Vector3; index: number; }
export type SignalLight = 'green' | 'amber' | 'red';
export interface TreeSpot { x: number; z: number; y: number; kind: 'street' | 'palm' | 'park' | 'conifer' | 'hedge'; scale?: number; yaw?: number; crown?: 0 | 1 | 2; leaf?: number; }

// ---- traffic signal cycle (shared by TS + GLSL) ----
export const SIGNAL_CYCLE = 26;
export const signalOffset = (ix: number, iz: number) => (((-7 * (ix + iz)) % SIGNAL_CYCLE) + SIGNAL_CYCLE) % SIGNAL_CYCLE;
/** Light for traffic travelling along `axis` at intersection (ix, iz) at time t. */
export function signalAt(axis: 'x' | 'z', ix: number, iz: number, t = globalUniforms.uTime.value): SignalLight {
  const p = (t + signalOffset(ix, iz)) % SIGNAL_CYCLE;
  if (axis === 'z') return p < 10 ? 'green' : p < 12.5 ? 'amber' : 'red';
  return p < 13 ? 'red' : p < 23 ? 'green' : p < 25.5 ? 'amber' : 'red';
}

const K = 'assets/city/kenney-roads/';
const KS = 'assets/city/kenney-suburban/';
const FENCE_PAINT = [0xffffff, 0xb07a4c, 0xffffff, 0xa8a294, 0x7d9a8c].map((c) => new THREE.Color(c)); // white, cedar, white, weathered, sage
const KERB_OFF = BLOCK / 2 - 0.85; // furniture strip next to the kerb
const BLD_OFF = BLOCK / 2 - 4.0; // strip next to the buildings

/** Signal pole material: metal housing + emissive lenses driven by the shared cycle (aLens per vertex, aSig per instance). */
function signalMaterial(): THREE.MeshStandardMaterial {
  return hook(mats.unique({ vertexColors: true, roughness: 0.42, metalness: 0.75 }), 'signal-merged-v2', baseHook, (s) => {
    s.vertexShader = s.vertexShader.replace('#include <common>', '#include <common>\nattribute float aLens; attribute vec2 aSig; varying vec3 vSig;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvSig = vec3(aSig, aLens);\n#ifdef USE_INSTANCING\nvec3 hbUp = (modelMatrix * instanceMatrix * vec4(0.0, 1.0, 0.0, 0.0)).xyz;\n#else\nvec3 hbUp = (modelMatrix * vec4(0.0, 1.0, 0.0, 0.0)).xyz;\n#endif\nif (hbUp.y < 0.95 * length(hbUp)) vSig.x = 5.0; // knocked down: lights out');
    s.fragmentShader = s.fragmentShader.replace('#include <common>', '#include <common>\nvarying vec3 vSig;')
      .replace('#include <metalnessmap_fragment>', '#include <metalnessmap_fragment>\nif (vSig.z > -0.5) { metalnessFactor = 0.0; roughnessFactor = 0.3; }')
      .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
        if (vSig.z > -0.5) {
          float t = mod(uTime + vSig.y, ${SIGNAL_CYCLE.toFixed(1)});
          float st = vSig.x < 0.5 ? (t < 10.0 ? 2.0 : t < 12.5 ? 1.0 : 0.0) : (t < 13.0 ? 0.0 : t < 23.0 ? 2.0 : t < 25.5 ? 1.0 : 0.0);
          float c = floor(vSig.z + 0.5);
          float on = step(abs(c - st), 0.1) * step(vSig.x, 2.0);
          vec3 col = c < 0.5 ? vec3(1.0, 0.06, 0.03) : c < 1.5 ? vec3(1.0, 0.5, 0.02) : vec3(0.1, 1.0, 0.45);
          totalEmissiveRadiance += col * (on * (1.6 + 1.4 * uNight) + 0.03);
        }`);
  });
}

/** Footprint radius per prop type for the ped steering index (SidewalkObstacles.ts); default 0.35 m. */
const OBST_R: Record<string, number> = { lamp: 0.25, lampSq: 0.25, signal: 0.25, hydrant: 0.25, bollard: 0.18, meter: 0.15, stopSign: 0.15, bench: 0.95,
  bin: 0.35, newsbox: 0.35, planter: 0.6, busStop: 1.8, cone: 0.25, barrier: 1.0, workFence: 1.2, dumpster: 1.1, fence: 1.0, grate: 0 };


export class PropsBuilder {
  props: PropRef[] = [];
  lamps: THREE.Vector3[] = [];
  trees: TreeSpot[] = [];
  batches = new Map<string, PropBatch>();
  private furnMat = hook(mats.unique({ vertexColors: true, roughness: 0.6, metalness: 0.2 }), 'furn-w1', baseHook, weatherHook({ amt: 0.16, streak: 0.08, contact: 0.3, contactH: 0.3, local: true }));

  constructor(private group: THREE.Group, private world: RAPIER.World, private R: Rng, private plan: Plan) {
    const f = this.furnMat;
    const add = (b: PropBatch) => this.batches.set(b.type, b);
    // procedural poles (the Kenney lamp GLBs scale up into ~1 m wide bases at 8 m height)
    const metal = hook(mats.unique({ vertexColors: true, roughness: 0.42, metalness: 0.75 }), 'pole-metal-w1', baseHook, weatherHook({ amt: 0.12, streak: 0.1, contact: 0.35, contactH: 0.5, local: true }));
    // distance LODs: street props chunk per crossing (82 m cells centred on it) so each crossing's tier tracks the camera
    // far tiers cast no shadow (thin poles: sub-texel in the far cascade, which drops them anyway) = no extra shadow draws
    const lod = (b: PropBatch, at: number, geo: THREE.BufferGeometry) => { b.lod = { at: [at], tiers: [{ geo, shadow: 'none' }] }; b.cell = PITCH; b.off = PITCH / 2; return b; };
    const lampG = furniture.lampPost(), hydG = furniture.hydrant(), bolG = furniture.bollard();
    add(lod(new PropBatch('lamp', lampG, metal, undefined, 1, 'cast'), 90, lampFar()));
    add(new PropBatch('lampSq', furniture.lampPostSq(), metal, undefined, 1, 'cast'));
    // lenses merged in (1 draw per chunk); one chunk per intersection (82 m cells centred on it) so the far tier (pole + arm +
    // heads + lenses, ~25 % of the tris) takes over per crossing beyond 80 m
    const sig = new PropBatch('signal', furniture.signalPole(), signalMaterial(), undefined, 1, 'cast');
    sig.lod = { at: [80], tiers: [{ geo: signalFar(), shadow: 'none' }] }; sig.cell = PITCH; sig.off = PITCH / 2;
    add(sig);
    add(new PropBatch('bench', furniture.bench(), f));
    add(new PropBatch('bin', furniture.bin(), f));
    add(lod(new PropBatch('hydrant', hydG, f), 45, roundFar(hydG, 0.2, 0.17, 0.7)));
    add(new PropBatch('newsbox', furniture.newsbox(), f));
    add(lod(new PropBatch('bollard', bolG, f), 45, roundFar(bolG, 0.12, 0.11, 0.95)));
    add(new PropBatch('meter', furniture.meter(), f));
    add(new PropBatch('busStop', furniture.busStop(), f, undefined, 1, 'none'));
    const busGlass = new PropBatch('busStopGlass', furniture.busGlass(), mats.std({ color: 0x9fc4d8, roughness: 0.1, transparent: true, opacity: 0.22, depthWrite: false }), undefined, 1, 'none');
    busGlass.cell = CHUNK;
    add(busGlass);
    add(new PropBatch('grate', furniture.treeGrate(), f, undefined, 1, 'none'));
    const kb = new THREE.BoxGeometry(1, 1, 1); kb.translate(0, 0.5, 0);
    add(new PropBatch('cone', null, f, K + 'construction-cone.glb', 0.75 / 0.094));
    add(new PropBatch('barrier', null, f, K + 'construction-barrier.glb', 1.0 / 0.13));
    add(new PropBatch('workFence', null, f, K + 'construction-fence.glb', 1.6 / 0.179));
    add(new PropBatch('dumpster', null, f, K + 'dumpster.glb', 1.4 / 0.209));
    add(new PropBatch('planter', null, f, KS + 'planter.glb', 0.6 / 0.177));
    const fence = new PropBatch('fence', furniture.picket(), f);
    fence.lod = { at: [60], tiers: [{ geo: furniture.picket(true), shadow: 'none' }] }; fence.cell = 96;
    add(fence);
    add(new PropBatch('stopSign', null, f, K + 'road-sign-stop.glb', 2.6 / 0.494));
  }

  /** Add a prop instance; small ones are recorded in props[] (knock-over candidates). */
  put(type: string, x: number, y: number, z: number, yaw: number, small = true, color?: THREE.Color): number {
    const b = this.batches.get(type)!;
    // drivable alley lanes / mouths + landmark footprints stay clear (KeepOut.ts); -1 = not placed
    if (y < 1.5 && keepOut(x, z, type === 'busStop' ? 2.2 : Math.max(0.3, OBST_R[type] ?? 0.35))) return -1;
    if (clip.hidden?.(x, y + 0.1, z)) return -1;
    const i = b.add(mat4(x, y, z, yaw), color ?? furnitureTint(type, x, z));
    if (small) this.props.push({ type, position: new THREE.Vector3(x, y, z), index: i });
    const orad = OBST_R[type] ?? 0.35;
    if (y < 1.5 && orad > 0) addSidewalkObstacle(x, z, orad);
    return i;
  }

  private occupied(x: number, z: number, r: number, parts: Part[]) {
    for (const p of parts) if (p.y0 < 1 && Math.abs(x - p.x) < p.w / 2 + r && Math.abs(z - p.z) < p.d / 2 + r) return true;
    return false;
  }

  build() {
    const { R, plan } = this;
    const S = 0.18;
    for (const lot of plan.lots) {
      const { cx, cz, dist } = lot;
      const dk = dist.key;
      const commercial = dk === 'downtown' || dk === 'midtown' || dk === 'neon' || dk === 'beach';
      const lampType = dk === 'downtown' || dk === 'neon' ? 'lampSq' : 'lamp';
      const sides: [number, number][] = [[1, 0], [-1, 0], [0, 1], [0, -1]];
      for (const [nx, nz] of sides) {
        if (lot.kind === 'canal' && nx !== 0) continue; // canal blocks: N/S faces only
        // point on side at offset `o` from block centre, `t` along the side
        const P = (o: number, t: number): [number, number] => [cx + nx * o + (nz !== 0 ? t : 0), cz + nz * o + (nx !== 0 ? t : 0)];
        const faceRoad = Math.atan2(-nx, -nz); // yaw so local -Z points to the road
        const faceIn = faceRoad + Math.PI;
        // lamps
        for (const t of [-16, 16]) {
          const [x, z] = P(KERB_OFF + 0.35, t);
          if (keepOut(x, z, 0.4)) continue;
          this.put(lampType, x, S, z, faceRoad, false);
          this.lamps.push(new THREE.Vector3(x + nx * 2.4, 8.15, z + nz * 2.4));
          this.lampGlow.push(mat4(x + nx * 2.4, S + 7.98, z + nz * 2.4, faceRoad));
          this.lampPools.push(mat4(x + nx * 3.4, 0.03, z + nz * 3.4, 0, 20, 1, 20));
          this.world.createCollider(RAPIER.ColliderDesc.cylinder(4.1, 0.14).setTranslation(x, S + 4.1, z));
        }
        if (lot.kind === 'central') continue;
        const avenue = commercial && R() < 0.55;
        // street trees in grates
        if (avenue || dk === 'beach' || (dk === 'suburbs' && R() < 0.6)) {
          for (const t of [-24, -8, 8, 24]) {
            const [x, z] = P(KERB_OFF - 0.25, t);
            const palm = dk === 'beach' || dk === 'neon' || (dk === 'suburbs' && R() < 0.5), ts = DSTYLE[dk].tree;
            if (keepOut(x, z, 0.6)) continue;
            if (dk !== 'suburbs') this.put('grate', x, S - 0.18, z, 0, false);
            // district species (DistrictStyle.ts): crown shape + leaf colour for broadleaf street trees, taller neon palms
            this.trees.push(palm ? { x, z, y: S, kind: 'palm', scale: ts.palm ? ts.scale : 1 } : { x, z, y: S, kind: 'street', crown: ts.crown, leaf: ts.leaf, scale: ts.scale });
          }
        }
        if (dk === 'suburbs') {
          if (R() < 0.25) { const [x, z] = P(KERB_OFF, 4); this.put('hydrant', x, S, z, faceIn); }
          continue;
        }
        if (R() < 0.5) { const [x, z] = P(KERB_OFF, 4); this.put('hydrant', x, S, z, faceIn); }
        if (commercial && R() < 0.45) for (const t of [-12, -4, 12]) { const [x, z] = P(KERB_OFF + 0.2, t); this.put('meter', x, S, z, faceRoad); }
        if ((dk === 'downtown' || dk === 'neon') && R() < 0.6) for (const t of [-27.5, -26.2, 26.2, 27.5]) { const [x, z] = P(KERB_OFF + 0.3, t); this.put('bollard', x, S, z, 0); }
        if (lot.kind === 'park' || lot.kind === 'plaza' || R() < 0.3) { const [x, z] = P(BLD_OFF + 1.2, 6 + R() * 4); this.put('bench', x, S, z, faceRoad); }
        if (R() < 0.6) { const [x, z] = P(KERB_OFF, -14.2); this.put('bin', x, S, z, 0); }
        if (commercial && R() < 0.3) for (const k of [0, 1]) {
          const [x, z] = P(BLD_OFF + 0.8, 1.5 + k * 0.6);
          this.put('newsbox', x, S, z, faceRoad, true, new THREE.Color([0x2a5ab0, 0xc03028, 0xe0b020, 0x30a050][Math.floor(R() * 4)]));
        }
        if (commercial && R() < 0.28) {
          const [x, z] = P(KERB_OFF - 1.3, 0);
          // both stand in the middle of a block: a job's start point (Vex's own) was inside a shelter
          if (!JOB_SPOTS.some((p) => Math.hypot(p.x - x, p.z - z) < 7) && this.put('busStop', x, S, z, faceRoad + Math.PI, false) >= 0) {
            this.batches.get('busStopGlass')!.add(mat4(x, S, z, faceRoad + Math.PI));
            this.adPanels.push(mat4(x, S, z, faceRoad + Math.PI));
          }
        }
      }
      // back-alley dumpsters / construction / suburban fences
      if (lot.kind === 'build' && (dk === 'midtown' || dk === 'neon' || dk === 'docks' || dk === 'downtown')) {
        for (let k = 0; k < 3; k++) {
          const x = cx + (R() - 0.5) * 50, z = cz + (R() - 0.5) * 50;
          if (!this.occupied(x, z, 1.6, plan.parts) && Math.max(Math.abs(x - cx), Math.abs(z - cz)) < 26) this.put('dumpster', x, S, z, Math.round(R() * 4) * Math.PI / 2);
        }
      }
      if (lot.kind === 'build' && R() < 0.12 && dk !== 'suburbs') this.construction(cx, cz);
    }
    for (const h of plan.houses) this.houseYard(h.x, h.z, h.w, h.fx, h.fz);
    this.buildSignals();
    for (const b of this.batches.values()) b.build(this.group);
    this.buildAdPanels();
    this.buildLampLight();
  }

  private adPanels: THREE.Matrix4[] = [];
  private lampGlow: THREE.Matrix4[] = [];
  private lampPools: THREE.Matrix4[] = [];

  /** Crisp emissive bars under each lamp head + tight additive ground pools (night only). */
  private buildLampLight() {
    const bar = new THREE.BoxGeometry(0.42, 0.1, 1.0);
    const barMat = hook(mats.unique({ color: 0x2c2f33, roughness: 0.4 }), 'lampbar-v2', baseHook, (s) => {
      s.fragmentShader = s.fragmentShader.replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\ntotalEmissiveRadiance += vec3(1.0, 0.72, 0.38) * 9.0 * uNight * step(vHbN.y, -0.5);');
    });
    addChunked(this.group, 'lamp-glow', bar, barMat, this.lampGlow, undefined, 'none');
    const plane = new THREE.PlaneGeometry(1, 1); plane.rotateX(-Math.PI / 2);
    const poolMat = new THREE.ShaderMaterial({
      uniforms: { uNight: globalUniforms.uNight },
      transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
      vertexShader: 'varying vec2 vUv; void main(){ vUv=uv; gl_Position=projectionMatrix*modelViewMatrix*instanceMatrix*vec4(position,1.0); }',
      fragmentShader: 'uniform float uNight; varying vec2 vUv; void main(){ float d=length(vUv-0.5)*2.0; float a=pow(max(0.0,1.0-d),3.5); gl_FragColor=vec4(vec3(1.0,0.7,0.4)*a*0.12*uNight,1.0); }',
    });
    const pools = addChunked(this.group, 'lamp-pools', plane, poolMat, this.lampPools, undefined, 'none');
    pools.traverse((o) => { o.renderOrder = 2; });
  }

  /** Sidewalk works: fence run + barriers + cones along one side. */
  private construction(cx: number, cz: number) {
    const R = this.R;
    const nx = R() < 0.5 ? (R() < 0.5 ? 1 : -1) : 0, nz = nx === 0 ? (R() < 0.5 ? 1 : -1) : 0;
    const o = BLOCK / 2 - 2.2, t0 = (R() - 0.5) * 20;
    const yawAlong = nx !== 0 ? 0 : Math.PI / 2;
    for (let k = 0; k < 4; k++) {
      const t = t0 - 5 + k * 3.3;
      this.put('workFence', cx + nx * (o - 1.3) + (nz ? t : 0), 0.18, cz + nz * (o - 1.3) + (nx ? t : 0), yawAlong);
    }
    for (const t of [t0 - 7.5, t0 + 7.5]) this.put('barrier', cx + nx * o + (nz ? t : 0), 0.18, cz + nz * o + (nx ? t : 0), yawAlong + Math.PI / 2);
    for (let k = 0; k < 5; k++) { const t = t0 - 6 + k * 3; this.put('cone', cx + nx * (o + 1.1) + (nz ? t : 0), 0.18, cz + nz * (o + 1.1) + (nx ? t : 0), R() * 6); }
  }

  /** Suburban parcel: fences along the side boundaries, hedge along the front, planter by the door. */
  private houseYard(px: number, pz: number, cell: number, fx: number, fz: number) {
    const R = this.R;
    const h = cell / 2;
    // side fences (perpendicular to the front)
    const panels = Math.floor((cell - 6) / 1.9);
    const paint = FENCE_PAINT[Math.abs(Math.round(px * 3 + pz * 7)) % FENCE_PAINT.length]; // not R(): that would move everything placed after it
    for (const s of [-1, 1]) for (let k = 0; k < panels; k++) {
      const along = -h + 1 + k * 1.9 + 0.95;
      const x = fx !== 0 ? px + fx * -along * 0.75 : px + s * (h - 0.3), z = fx !== 0 ? pz + s * (h - 0.3) : pz + fz * -along * 0.75;
      if (R() < 0.85) this.put('fence', x, 0.18, z, fx !== 0 ? 0 : Math.PI / 2, true, paint);
    }
    // hedge run along the front lawn edge, gap for the driveway
    for (let k = -3; k <= 3; k++) {
      if (k === 1 || k === 2) continue;
      const t = k * 2.2;
      this.trees.push({ x: px + (fx !== 0 ? fx * (h - 1.0) : t), z: pz + (fz !== 0 ? fz * (h - 1.0) : t), y: 0.18, kind: 'hedge', yaw: fx !== 0 ? Math.PI / 2 : 0 });
    }
    if (R() < 0.7) this.put('planter', px + (fx !== 0 ? fx * 1.5 : -2.5), 0.18, pz + (fz !== 0 ? fz * 1.5 : -2.5), 0);
    if (R() < 0.5) this.trees.push({ x: px - fz * (h - 3) * (R() < 0.5 ? 1 : -1), z: pz - fx * (h - 3), y: 0.18, kind: R() < 0.5 ? 'palm' : 'park' });
  }

  /** Signal poles: placement + per-instance phase data for the lenses merged into the pole geometry (aSig = axis, offset). */
  private buildSignals() {
    const sig: number[] = [];
    const corners: [number, number, number, 'x' | 'z', number, number][] = [
      // sx, sz, yaw, axis served, approach di, dj (segment that must exist)
      [-1, -1, 0, 'z', 0, -1], [-1, 1, Math.PI / 2, 'x', -1, 0], [1, 1, Math.PI, 'z', 0, 1], [1, -1, -Math.PI / 2, 'x', 1, 0],
    ];
    const C = 10.8;
    for (let ix = -HALF; ix <= HALF; ix++) for (let iz = -HALF; iz <= HALF; iz++) {
      for (const [sx, sz, yaw, axis, di, dj] of corners) {
        if (ix + di < -HALF || ix + di > HALF || iz + dj < -HALF || iz + dj > HALF) continue;
        const x = ix * PITCH + sx * C, z = iz * PITCH + sz * C;
        if (iz === HALF && sz > 0 && ix === -5) continue; // Fortuna Bridge mouth: keep the flare corner clear
        this.put('signal', x, 0.18, z, yaw, false);
        this.world.createCollider(RAPIER.ColliderDesc.cylinder(3.2, 0.16).setTranslation(x, 0.18 + 3.2, z));
        sig.push(axis === 'z' ? 0 : 1, signalOffset(ix, iz));
      }
    }
    this.batches.get('signal')!.fallback!.setAttribute('aSig', new THREE.InstancedBufferAttribute(new Float32Array(sig), 2));
  }

  private buildAdPanels() {
    if (!this.adPanels.length) return;
    // backlit posters from the ShopNames atlas (8 original ads, row block at y 1152): one per shelter, both faces
    const mat = hook(mats.unique({ color: 0xffffff, roughness: 0.35, map: shopNameAtlas() }), 'adpanel-v2', baseHook, (s) => {
      s.vertexShader = s.vertexShader.replace('#include <common>', '#include <common>\nvarying float vAdSeed; varying float vAdF;')
        .replace('#include <begin_vertex>', `#include <begin_vertex>
          vAdF = abs(normal.x); vAdSeed = 0.0;
          #ifdef USE_INSTANCING
            vAdSeed = floor(fract(sin(dot(instanceMatrix[3].xz, vec2(12.9898, 78.233))) * 43758.5453) * 7.99);
          #endif`);
      s.fragmentShader = s.fragmentShader.replace('#include <common>', '#include <common>\nvarying float vAdSeed; varying float vAdF;')
        .replace('#include <map_fragment>', `{
          vec2 puv = vec2((vAdSeed + vMapUv.x) / 8.0, vMapUv.y * 384.0 / 1536.0);
          vec4 pc = texture2D(map, puv);
          diffuseColor.rgb *= mix(vec3(0.12), pc.rgb, step(0.5, vAdF)); }`)
        .replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\ntotalEmissiveRadiance += diffuseColor.rgb * step(0.5, vAdF) * (0.25 + 0.75 * uNight);');
    });
    addChunked(this.group, 'busstop-ads', furniture.adPanel(), mat, this.adPanels, undefined, 'none');
  }
}

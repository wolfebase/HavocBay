import * as THREE from 'three';
import type { Game, System } from '../core/Game';
import { HALF, PITCH } from '../world/Layout';
import { signalAt, SIGNAL_CYCLE, type SignalLight } from '../world/Props';
import { globalUniforms } from '../render/Gfx';
import { softGlow } from '../fx/SoftGlow';
import { mats } from '../render/Mats';

/**
 * S1622 Light Diet Consolidation - one rule for every light.
 * Replaces TrafficLightFarDiet (300/250 frozen-phase store), StreetlightFarDiet
 * (280/230 halo pulse, STEADY 0.85) and NeonSignFlickerDiet (250/200 aSg mode).
 * One cached light list per kind, one 1 Hz pass: full animation inside
 * FULL_M (300 m), steady beyond STEADY_M (350 m), 50 m hysteresis between.
 * Nothing within NEAR_M (60 m) of the camera or the player's ride
 * (game.player.vehicle ?? game.flying) is ever touched. Far lights stay lit -
 * steady, never dark - and resuming rejoins the live global clock, so a walk
 * back restores flicker with no pop-in and no replayed phase.
 * What each kind actually is (verified in the old files, unchanged here):
 * traffic lamps and street lamp glows are shader-driven from globalUniforms,
 * so those kinds get a frozen-phase / frozen-intensity store plus (for lamps)
 * one additive halo layer; neon signs get their per-instance aSg mode slot.
 * Never writes globalUniforms itself. Worldwide: no static anchor.
 */
const FULL_M = 300;
const STEADY_M = 350;
const NEAR_M = 60;
const FULL_D2 = FULL_M * FULL_M;
const STEADY_D2 = STEADY_M * STEADY_M;
const NEAR_D2 = NEAR_M * NEAR_M;
const PASS_S = 1;
const STEADY = 0.85; // frozen halo level: mean of the live pulse
const RESCAN_S = 5; // neon discovery retry, only while nothing found yet

interface SignMesh {
  attr: THREE.InstancedBufferAttribute;
  data: Float32Array;
  orig: Float32Array;
  frozen: Uint8Array;
  xs: Float32Array;
  zs: Float32Array;
  animated: number;
}

export class LightConsolidated implements System {
  private disposed = false;
  private acc = PASS_S; // first pass on the first frame
  private passes = 0;
  private freezes = 0;
  private resumes = 0;
  private xs = new Float32Array((HALF * 2 + 1) * (HALF * 2 + 1));
  private zs = new Float32Array((HALF * 2 + 1) * (HALF * 2 + 1));
  private sigFrozen = new Uint8Array((HALF * 2 + 1) * (HALF * 2 + 1));
  private sigPhase = new Float32Array((HALF * 2 + 1) * (HALF * 2 + 1));
  private sigFrozenCount = 0;
  private lx = new Float32Array(0);
  private ly = new Float32Array(0);
  private lz = new Float32Array(0);
  private cachedCount = -1;
  private lampFrozen = new Uint8Array(0);
  private lampIntensityFrozen = new Float32Array(0);
  private lampFrozenCount = 0;
  private nearIdx = new Int32Array(0);
  private extra = new Map<number, { x: number; y: number; z: number }>();
  private nextExtraId = 1;
  private extraCount = -1;
  private haloGeo = new THREE.SphereGeometry(0.8, 14, 10);
  private haloMat = softGlow(mats.uniqueBasic({
    color: 0xffc07a, transparent: true, opacity: 0.14, depthWrite: false,
    blending: THREE.AdditiveBlending, side: THREE.DoubleSide,
  }), { rim: 8 });
  private halos: THREE.InstancedMesh | null = null;
  private haloVisible = false;
  private _m = new THREE.Matrix4();
  private _c = new THREE.Color();
  private signs: SignMesh[] = [];
  private scanned = false;
  private rescanAt = 0;
  private neonFrozenCount = 0;
  private neonFreezes = 0;
  private neonRestored = 0;
  private neonNearestD2 = Infinity;
  private lampNearestDist = Infinity;
  private rideX = 0;
  private rideZ = 0;
  private hasRide = false;

  constructor(private game: Game) {
    (game as any).lightConsolidated = this;
    let n = 0;
    for (let ix = -HALF; ix <= HALF; ix++) for (let iz = -HALF; iz <= HALF; iz++) {
      this.xs[n] = ix * PITCH; this.zs[n] = iz * PITCH; n++;
    }
    this.discoverSigns();
  }

  private idx(ix: number, iz: number) { return (ix + HALF) * (HALF * 2 + 1) + (iz + HALF); }

  /** Register a lamp owned elsewhere (its halo joins the diet). Id for unregisterLamp(). */
  registerLamp(x: number, y: number, z: number): number {
    const id = this.nextExtraId++;
    this.extra.set(id, { x, y, z });
    return id;
  }
  unregisterLamp(id: number): void { this.extra.delete(id); }

  isFrozen(ix: number, iz: number): boolean {
    return ix >= -HALF && ix <= HALF && iz >= -HALF && iz <= HALF && this.sigFrozen[this.idx(ix, iz)] === 1;
  }
  isLampFrozen(index: number): boolean {
    return index >= 0 && index < this.lampFrozen.length && this.lampFrozen[index] === 1;
  }
  /** Diet signal truth: frozen snapshot while holding, live cycle otherwise. */
  frozenSignalAt(axis: 'x' | 'z', ix: number, iz: number, t?: number): SignalLight {
    if (this.isFrozen(ix, iz)) return signalAt(axis, ix, iz, this.sigPhase[this.idx(ix, iz)]);
    return t === undefined ? signalAt(axis, ix, iz) : signalAt(axis, ix, iz, t);
  }
  frozenState(ix: number, iz: number): { x: SignalLight; z: SignalLight } {
    return { x: this.frozenSignalAt('x', ix, iz), z: this.frozenSignalAt('z', ix, iz) };
  }
  /** Diet lamp truth: frozen snapshot while holding, live pulse otherwise. */
  lampIntensity(index: number, t?: number): number {
    if (this.isLampFrozen(index)) return this.lampIntensityFrozen[index];
    const tt = t === undefined ? this.game.time : t;
    const phase = Math.sin(index * 12.9898) * 43758.5453;
    return STEADY + 0.3 * Math.sin(tt * 7 + (phase - Math.floor(phase)) * 6.28);
  }

  private resolveRide() {
    const ride: any = this.game.player?.vehicle ?? (this.game as any).flying ?? null;
    const pos = ride?.position ?? ride?.mesh?.position ?? ride?.root?.position ?? ride?.model?.group?.position;
    this.hasRide = !!pos && Number.isFinite(pos.x) && Number.isFinite(pos.z);
    if (this.hasRide) { this.rideX = pos.x; this.rideZ = pos.z; }
  }
  private protectedNear(x: number, z: number, cx: number, cz: number): boolean {
    const dx = x - cx, dz = z - cz;
    if (dx * dx + dz * dz <= NEAR_D2) return true;
    if (!this.hasRide) return false;
    const rx = x - this.rideX, rz = z - this.rideZ;
    return rx * rx + rz * rz <= NEAR_D2;
  }

  /** One scene walk for 'neon-signs@*' InstancedMeshes with an aSg attribute. */
  private discoverSigns() {
    const root: THREE.Object3D | undefined = (this.game as any).city?.group ?? this.game.gfx?.scene;
    if (!root) return;
    const found: SignMesh[] = [];
    root.traverse((o) => {
      const im = o as THREE.InstancedMesh;
      if (!im.isInstancedMesh || !im.name.startsWith('neon-signs@')) return;
      const attr = im.geometry?.getAttribute('aSg') as THREE.InstancedBufferAttribute | undefined;
      if (!attr || attr.itemSize !== 3 || !attr.array) return;
      const n = Math.min(im.count, Math.floor(attr.array.length / 3));
      if (n <= 0) return;
      const data = attr.array as Float32Array;
      const orig = new Float32Array(data.subarray(0, n * 3));
      const xs = new Float32Array(n);
      const zs = new Float32Array(n);
      let animated = 0;
      im.updateWorldMatrix(true, false);
      const mw = im.matrixWorld.elements;
      for (let i = 0; i < n; i++) {
        im.getMatrixAt(i, this._m);
        const e = this._m.elements;
        xs[i] = mw[0] * e[12] + mw[4] * e[13] + mw[8] * e[14] + mw[12];
        zs[i] = mw[2] * e[12] + mw[6] * e[13] + mw[10] * e[14] + mw[14];
        if (orig[i * 3 + 1] > 0.5) animated++;
      }
      found.push({ attr, data, orig, frozen: new Uint8Array(n), xs, zs, animated });
    });
    if (found.length) { this.signs = found; this.scanned = true; }
  }

  /** Rebuild the cached lamp list (and halo mesh) only when a source length changed. */
  private refreshLamps() {
    const src = (this.game as any).city?.lamps ?? [];
    if (src.length === this.cachedCount && this.extra.size === this.extraCount) return;
    const n = src.length + this.extra.size;
    const xs = new Float32Array(n), ys = new Float32Array(n), zs = new Float32Array(n);
    let i = 0;
    for (const l of src) { xs[i] = l.x; ys[i] = l.y; zs[i] = l.z; i++; }
    for (const e of this.extra.values()) { xs[i] = e.x; ys[i] = e.y; zs[i] = e.z; i++; }
    this.lx = xs; this.ly = ys; this.lz = zs;
    this.cachedCount = src.length; this.extraCount = this.extra.size;
    this.lampFrozen = new Uint8Array(n);
    this.lampIntensityFrozen = new Float32Array(n);
    this.lampFrozenCount = 0;
    this.nearIdx = new Int32Array(n);
    this.rebuildHalos(n);
  }

  private rebuildHalos(n: number) {
    if (this.halos) {
      this.game.gfx.scene.remove(this.halos);
      this.halos.dispose();
      this.halos = null;
    }
    if (n <= 0) return;
    const mesh = new THREE.InstancedMesh(this.haloGeo, this.haloMat, n);
    mesh.name = 'light-consolidated-halos';
    mesh.frustumCulled = false; mesh.castShadow = false; mesh.visible = this.haloVisible;
    for (let i = 0; i < n; i++) {
      this._m.makeTranslation(this.lx[i], this.ly[i], this.lz[i]);
      mesh.setMatrixAt(i, this._m);
      mesh.setColorAt(i, this._c.setRGB(STEADY, STEADY * 0.75, STEADY * 0.42));
    }
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    this.game.gfx.scene.add(mesh);
    this.halos = mesh;
  }

  /** One 1 Hz pass over every light kind, one rule: 300 m full, 350 m steady, 60 m never touched. */
  private pass() {
    this.passes++;
    const cam = this.game.gfx?.camera?.position;
    if (!cam) return;
    this.resolveRide();
    const night = this.game.gfx.night ?? 0;
    // Traffic: freeze the phase store beyond 350 m, resume within 300 m.
    const clock = globalUniforms.uTime.value;
    for (let ix = -HALF; ix <= HALF; ix++) for (let iz = -HALF; iz <= HALF; iz++) {
      const i = this.idx(ix, iz);
      const dx = this.xs[i] - cam.x, dz = this.zs[i] - cam.z;
      const d2 = dx * dx + dz * dz;
      if (this.sigFrozen[i]) {
        if (d2 <= FULL_D2 || this.protectedNear(this.xs[i], this.zs[i], cam.x, cam.z)) {
          this.sigFrozen[i] = 0; this.sigFrozenCount--; this.resumes++;
        }
      } else if (d2 > STEADY_D2 && !this.protectedNear(this.xs[i], this.zs[i], cam.x, cam.z)) {
        this.sigFrozen[i] = 1;
        this.sigPhase[i] = ((clock % SIGNAL_CYCLE) + SIGNAL_CYCLE) % SIGNAL_CYCLE;
        this.sigFrozenCount++; this.freezes++;
      }
    }
    // Lamps: steady beyond 350 m, live pulse inside 300 m (repainted here, once per pass).
    this.refreshLamps();
    let near = 0, haloDirty = false, nearestLampD2 = Infinity;
    for (let i = 0; i < this.lx.length; i++) {
      const dx = this.lx[i] - cam.x, dz = this.lz[i] - cam.z;
      const d2 = dx * dx + dz * dz;
      if (d2 < nearestLampD2) nearestLampD2 = d2;
      if (this.lampFrozen[i]) {
        if (d2 <= FULL_D2 || this.protectedNear(this.lx[i], this.lz[i], cam.x, cam.z)) {
          this.lampFrozen[i] = 0; this.lampFrozenCount--; this.resumes++;
          this.nearIdx[near++] = i;
          if (this.halos && night > 0.05) {
            const v = this.lampIntensity(i) * night;
            this.halos.setColorAt(i, this._c.setRGB(v, v * 0.75, v * 0.42));
            haloDirty = true;
          }
        }
        continue; // frozen halos are never touched again until resume
      }
      if (d2 > STEADY_D2 && !this.protectedNear(this.lx[i], this.lz[i], cam.x, cam.z)) {
        const live = this.lampIntensity(i); // snapshot before marking frozen
        this.lampFrozen[i] = 1; this.lampIntensityFrozen[i] = live;
        this.lampFrozenCount++; this.freezes++;
        if (this.halos && night > 0.05) {
          this.halos.setColorAt(i, this._c.setRGB(STEADY * night, STEADY * 0.75 * night, STEADY * 0.42 * night));
          haloDirty = true;
        }
      } else {
        this.nearIdx[near++] = i;
        if (this.halos && night > 0.05) {
          const v = this.lampIntensity(i) * night;
          this.halos.setColorAt(i, this._c.setRGB(v, v * 0.75, v * 0.42));
          haloDirty = true;
        }
      }
    }
    if (haloDirty && this.halos?.instanceColor) this.halos.instanceColor.needsUpdate = true;
    this.lampNearestDist = nearestLampD2 === Infinity ? Infinity : Math.sqrt(nearestLampD2);
    // Neon: steady mode 0 beyond 350 m, original mode restored inside 300 m.
    if (!this.signs.length) {
      if (this.game.time >= this.rescanAt) { this.rescanAt = this.game.time + RESCAN_S; this.discoverSigns(); }
    } else {
      let frozen = 0;
      this.neonNearestD2 = Infinity;
      for (const s of this.signs) {
        let dirty = false;
        for (let i = 0; i < s.frozen.length; i++) {
          const dx = s.xs[i] - cam.x, dz = s.zs[i] - cam.z;
          const d2 = dx * dx + dz * dz;
          if (d2 < this.neonNearestD2) this.neonNearestD2 = d2;
          if (s.frozen[i]) {
            frozen++;
            if (d2 <= FULL_D2 || this.protectedNear(s.xs[i], s.zs[i], cam.x, cam.z)) {
              s.frozen[i] = 0; this.resumes++; this.neonRestored++;
              if (s.data[i * 3 + 1] !== s.orig[i * 3 + 1]) { s.data[i * 3 + 1] = s.orig[i * 3 + 1]; dirty = true; }
            }
          } else if (s.orig[i * 3 + 1] > 0.5 && d2 > STEADY_D2 && !this.protectedNear(s.xs[i], s.zs[i], cam.x, cam.z)) {
            s.frozen[i] = 1; this.freezes++; this.neonFreezes++;
            s.data[i * 3 + 1] = 0; dirty = true;
          }
        }
        if (dirty) s.attr.needsUpdate = true;
      }
      this.neonFrozenCount = frozen;
    }
    // Forward-compatible: dedicated owners, if they ever land, get the same thresholds. ?. only.
    const tl = this.game.feature<{ setFrozen?: (ix: number, iz: number, frozen: boolean) => void }>('TrafficLights');
    if (tl?.setFrozen) for (let ix = -HALF; ix <= HALF; ix++) for (let iz = -HALF; iz <= HALF; iz++) tl.setFrozen(ix, iz, this.isFrozen(ix, iz));
    const sl = this.game.feature<{ setFrozen?: (index: number, frozen: boolean) => void }>('Streetlights');
    if (sl?.setFrozen) for (let i = 0; i < this.lampFrozen.length; i++) sl.setFrozen(i, this.lampFrozen[i] === 1);
  }

  update(dt: number) {
    if (dt <= 0 || this.disposed) return;
    const wantVisible = (this.game.gfx.night ?? 0) > 0.05 && this.lx.length > 0;
    if (wantVisible !== this.haloVisible) {
      this.haloVisible = wantVisible;
      if (this.halos) this.halos.visible = wantVisible;
    }
    this.acc -= dt;
    if (this.acc <= 0) {
      this.acc = PASS_S;
      try { this.pass(); } catch { /* a diet must never break the city */ }
    }
  }

  debug() {
    let neonSigns = 0, neonAnimated = 0;
    for (const s of this.signs) { neonSigns += s.frozen.length; neonAnimated += s.animated; }
    return {
      active: !this.disposed && this.passes > 0,
      visible: !this.disposed && (this.haloVisible || this.signs.length > 0),
      passes: this.passes, freezes: this.freezes, resumes: this.resumes,
      scanned: this.scanned,
      traffic: { total: this.sigFrozen.length, frozen: this.sigFrozenCount },
      lamps: { total: this.lx.length, frozen: this.lampFrozenCount, nearestDist: Math.round(this.lampNearestDist) },
      neon: {
        meshes: this.signs.length, signs: neonSigns, animated: neonAnimated,
        frozen: this.neonFrozenCount, freezes: this.neonFreezes, restored: this.neonRestored,
        nearestDist: this.neonNearestD2 === Infinity ? Infinity : Math.round(Math.sqrt(this.neonNearestD2)),
      },
      fullM: FULL_M, steadyM: STEADY_M, nearM: NEAR_M,
    };
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    for (const s of this.signs) { // hand every sign back exactly as Signs.ts built it
      let dirty = false;
      for (let i = 0; i < s.frozen.length; i++) {
        if (!s.frozen[i]) continue;
        s.frozen[i] = 0;
        if (s.data[i * 3 + 1] !== s.orig[i * 3 + 1]) { s.data[i * 3 + 1] = s.orig[i * 3 + 1]; dirty = true; }
      }
      if (dirty) s.attr.needsUpdate = true;
    }
    this.signs = [];
    this.scanned = false;
    if (this.halos) {
      this.game.gfx.scene.remove(this.halos);
      this.halos.dispose();
      this.halos = null;
    }
    this.haloGeo.dispose();
    this.haloMat.dispose();
    delete (this.game as any).lightConsolidated;
  }
}

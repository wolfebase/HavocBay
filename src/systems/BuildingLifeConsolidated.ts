import * as THREE from 'three';
import type { Game, System } from '../core/Game';
import { mats } from '../render/Mats';
import { cityArt } from '../world/CityArt';

/**
 * S1941 - one building-life freeze for windows and interiors.
 *
 * Window lever (moved here from WindowLifeFarDiet, unchanged in shape):
 * WindowLife animates every window from the shared globalUniforms.uTime with
 * no per-building freeze API, so far buildings get one InstancedMesh of
 * steady, opaque planes 6 cm further out than WindowLife's windows, which
 * occlude the animated shader windows behind them. Matrices and steady
 * colours are precomputed once; only freeze/restore transitions rewrite
 * instance matrices. Knocked windows stay dark on the overlay, read-only
 * from WindowLife's aData.
 *
 * Interior lever: room occupants are frozen by FarFreezeConsolidated
 * (S1890, `passRooms`) - the only room freeze in the city. That pass uses
 * the same shared decision as this one (350 m out / 300 m back, 50 m
 * hysteresis, 60 m camera/player guard, player/camera room exemption), so
 * windows and rooms now settle on the same distances. This file is the
 * single debug() source for both halves: `windows` from the overlay below,
 * `rooms` read-only from FarFreezeConsolidated.debug(). WindowLifeFarDiet
 * and InteriorLifeFarDiet are debug()-only facades delegating here.
 *
 * Shared decision (this file owns it for windows): never freeze within
 * 60 m of the camera OR the player, or anything the camera is looking at
 * (horizontal forward dot > 0.85 within 250 m); otherwise freeze only
 * beyond 350 m from both, restore within 300 m of either. One 1 Hz scan,
 * squared distances, no per-frame allocation.
 */
const OUT_R = 350;
const BACK_R = 300; // 50 m hysteresis
const GUARD_R = 60;
const LOOK_R = 250;
const OUT2 = OUT_R * OUT_R, BACK2 = BACK_R * BACK_R, GUARD2 = GUARD_R * GUARD_R, LOOK2 = LOOK_R * LOOK_R;
const PASS_DT = 1;
const MAX_WINDOWS = 850;
const FLOOR_H = 3.4;
const COL_H = 3.0;
const OUT = 0.18; // WindowLife sits 0.12 off the facade; steady planes sit 0.18 off

function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** JS twin of WindowLife's shader hash(), for steady warm/cool picks. */
function hash(n: number): number {
  const v = Math.sin(n * 91.3458) * 45758.5453;
  return v - Math.floor(v);
}

interface BuildingRec {
  x: number;
  z: number;
  start: number;
  count: number;
  frozen: boolean;
}

export class BuildingLifeConsolidated implements System {
  private group = new THREE.Group();
  private overlay!: THREE.InstancedMesh;
  private geo: THREE.PlaneGeometry | null = null;
  private mat: THREE.MeshBasicMaterial | null = null;
  private records: BuildingRec[] = [];
  private matrices: THREE.Matrix4[] = []; // precomputed steady pose per window
  private steadyColors: THREE.Color[] = []; // precomputed steady colour per window
  private knockedSeen = new Uint8Array(0);
  private hidden = new THREE.Matrix4().makeScale(0, 0, 0);
  private dark = new THREE.Color(0x141a24);
  private built = false;
  private buildFailed = false;
  private sourceKey = '';
  private acc = 0;
  private passes = 0;
  private freezes = 0;
  private restores = 0;
  private disposed = false;
  private fwd = new THREE.Vector3(); // scratch: camera forward, once per 1 Hz pass

  constructor(private game: Game) {
    (game as any).buildingLifeConsolidated = this;
    this.group.name = 'building-life-consolidated';
  }

  // ---- one-time build: mirror WindowLife's layout, steady colours only ----

  private tryBuild(): void {
    if (this.built || this.buildFailed) return;
    const wl = (this.game as any).windowLife as { mesh?: THREE.InstancedMesh } | undefined;
    const bs: any[] = Array.isArray((this.game.city as any)?.buildings) ? (this.game.city as any).buildings : [];
    if (!wl?.mesh || !bs.length) return; // WindowLife not up yet: retry on a later 1 Hz pass
    const key = `${bs.length}:${bs[0]?.x ?? ''}:${bs[0]?.z ?? ''}`;
    if (this.sourceKey && this.sourceKey !== key) { this.buildFailed = true; return; } // city changed under us: never double-build
    this.sourceKey = key;

    const rng = mulberry32(2091043);
    const tall = bs
      .filter((b) => b && Math.abs(b.x) <= 492 && Math.abs(b.z) <= 492 && (b.h ?? 0) >= 8 && (b.w ?? 0) >= 8 && (b.d ?? 0) >= 8)
      .sort((a, b) => (b.h ?? 0) - (a.h ?? 0));
    if (!tall.length) { this.buildFailed = true; return; }

    const eu = new THREE.Euler();
    const q = new THREE.Quaternion();
    const pos = new THREE.Vector3();
    const scl = new THREE.Vector3(1, 1, 1);
    const m = new THREE.Matrix4();
    const col = new THREE.Color();
    let count = 0;
    const push = (x: number, y: number, z: number, yaw: number) => {
      if (count >= MAX_WINDOWS) return;
      const r = rng();
      const kind = r < 0.42 ? 0 : r < 0.68 ? 1 : r < 0.82 ? 2 : 3;
      rng(); // phase: consumed in WindowLife too, order matters
      const seed = rng();
      eu.set(0, yaw, 0); q.setFromEuler(eu);
      pos.set(x, y, z);
      m.compose(pos, q, scl);
      this.matrices.push(m.clone());
      // Steady colour: the animated kind, frozen at mid-state, lit but still.
      const bright = 0.85 + 0.25 * hash(seed * 5);
      if (kind === 0) col.setHex(hash(seed * 3) < 0.5 ? 0xffa047 : 0xffc873).multiplyScalar(bright);
      else if (kind === 1) col.setHex(hash(seed * 3) < 0.5 ? 0x8cbfff : 0xbfe6ff).multiplyScalar(0.75);
      else if (kind === 2) col.setHex(0x6fb8e8).multiplyScalar(0.85 + 0.1 * hash(seed)); // still TV, mid-bright
      else col.setHex(0x592a22).multiplyScalar(bright); // drawn curtain, still
      this.steadyColors.push(col.clone());
      if (!this.geo) this.geo = new THREE.PlaneGeometry(1.4, 1.8);
      count++;
    };

    // Rebuild WindowLife.buildWindows order, tracking instance ranges per building.
    for (const b of tall) {
      if (count >= MAX_WINDOWS) break;
      const start = count;
      const y0 = typeof b.y0 === 'number' ? b.y0 : 0;
      for (let y = y0 + 3.1; y < b.h - 1.2; y += FLOOR_H) {
        for (let x = b.x - b.w / 2 + 1.8; x < b.x + b.w / 2 - 0.8; x += COL_H) push(x, y, b.z - b.d / 2 - OUT, Math.PI);
        for (let x = b.x - b.w / 2 + 1.8; x < b.x + b.w / 2 - 0.8; x += COL_H) push(x, y, b.z + b.d / 2 + OUT, 0);
        for (let z = b.z - b.d / 2 + 1.8; z < b.z + b.d / 2 - 0.8; z += COL_H) push(b.x - b.w / 2 - OUT, y, z, -Math.PI / 2);
        for (let z = b.z - b.d / 2 + 1.8; z < b.z + b.d / 2 - 0.8; z += COL_H) push(b.x + b.w / 2 + OUT, y, z, Math.PI / 2);
      }
      if (count > start) this.records.push({ x: b.x, z: b.z, start, count: count - start, frozen: false });
    }
    if (!this.records.length || !this.geo) { this.buildFailed = true; return; }

    this.overlay = new THREE.InstancedMesh(this.geo, (this.mat = mats.uniqueBasic({ color: 0xffffff, side: THREE.DoubleSide })), count);
    this.overlay.name = 'building-life-consolidated-overlay';
    this.overlay.frustumCulled = false;
    this.overlay.visible = false;
    for (let i = 0; i < count; i++) {
      this.overlay.setMatrixAt(i, this.hidden);
      this.overlay.setColorAt(i, this.steadyColors[i]);
    }
    if (this.overlay.instanceColor) this.overlay.instanceColor.needsUpdate = true;
    this.knockedSeen = new Uint8Array(count);
    this.group.add(this.overlay);
    this.game.gfx.scene.add(this.group);
    this.built = true;
  }

  private freezeRec(rec: BuildingRec): void {
    for (let i = 0; i < rec.count; i++) this.overlay.setMatrixAt(rec.start + i, this.matrices[rec.start + i]);
    this.overlay.instanceMatrix.needsUpdate = true;
    rec.frozen = true;
    this.freezes++;
  }

  private restoreRec(rec: BuildingRec): void {
    for (let i = 0; i < rec.count; i++) this.overlay.setMatrixAt(rec.start + i, this.hidden);
    this.overlay.instanceMatrix.needsUpdate = true;
    rec.frozen = false;
    this.restores++;
  }

  /** Keep knocked windows dark on the steady overlay, read-only from WindowLife's aData. */
  private syncKnocked(): void {
    const attr = (this.game as any).windowLife?.mesh?.geometry?.getAttribute?.('aData') as { array?: ArrayLike<number> } | undefined;
    const arr = attr?.array;
    if (!arr || arr.length < this.knockedSeen.length * 4) return;
    let dirty = false;
    for (const rec of this.records) {
      if (!rec.frozen) continue;
      for (let i = 0; i < rec.count; i++) {
        const idx = rec.start + i;
        const knocked = arr[idx * 4 + 3] > 0.5 ? 1 : 0;
        if (knocked !== this.knockedSeen[idx]) {
          this.knockedSeen[idx] = knocked;
          this.overlay.setColorAt(idx, knocked ? this.dark : this.steadyColors[idx]);
          dirty = true;
        }
      }
    }
    if (dirty && this.overlay.instanceColor) this.overlay.instanceColor.needsUpdate = true;
  }

  /** Shared far decision: 60 m guard (camera and player) and look-at guard win, then 350/300 hysteresis on both. */
  private wantFar(x: number, z: number, frozen: boolean, cam: THREE.Vector3): boolean {
    const dCam2 = (cam.x - x) ** 2 + (cam.z - z) ** 2;
    const pp = this.game.player?.position;
    const dPl2 = pp ? (pp.x - x) ** 2 + (pp.z - z) ** 2 : dCam2;
    if (dCam2 <= GUARD2 || dPl2 <= GUARD2) return false;
    const fh2 = this.fwd.x * this.fwd.x + this.fwd.z * this.fwd.z;
    if (fh2 > 0.09 && dCam2 <= LOOK2) {
      const dot = (this.fwd.x * (x - cam.x) + this.fwd.z * (z - cam.z)) / (Math.sqrt(fh2) * Math.sqrt(dCam2));
      if (dot > 0.85) return false; // the player is looking at this facade: keep it alive
    }
    return frozen ? dCam2 > BACK2 && dPl2 > BACK2 : dCam2 > OUT2 && dPl2 > OUT2;
  }

  private pass(): void {
    this.tryBuild();
    if (!this.built || !this.records.length) return; // early return: no window-lit buildings registered
    this.passes++;
    const cam = this.game.gfx.camera.position;
    this.game.gfx.camera.getWorldDirection(this.fwd);
    for (const rec of this.records) {
      const far = this.wantFar(rec.x, rec.z, rec.frozen, cam);
      if (rec.frozen) { if (!far) this.restoreRec(rec); }
      else if (far) this.freezeRec(rec);
    }
    this.syncKnocked();
    let frozen = 0;
    for (const rec of this.records) if (rec.frozen) frozen++;
    this.overlay.visible = this.game.gfx.night > 0.03 && frozen > 0 && !cityArt.deep; // nothing to freeze: WindowLife's planes are off
  }

  update(dt: number): void {
    if (this.disposed || !this.game.gfx?.camera) return;
    this.acc += dt;
    if (this.acc < PASS_DT) return;
    this.acc = 0;
    try { this.pass(); } catch { /* a diet must never break the city */ }
  }

  /** Keep loaded while frozen buildings still need restoring. */
  busy(): boolean {
    for (const rec of this.records) if (rec.frozen) return true;
    try { return (this.game as any).farFreezeConsolidated?.busy?.() === true; } catch { return false; }
  }

  /** Single debug source for both halves: windows (this overlay) and rooms (FarFreezeConsolidated, read-only). */
  debug(): Record<string, unknown> {
    let frozenBuildings = 0, frozenWindows = 0;
    for (const rec of this.records) if (rec.frozen) { frozenBuildings++; frozenWindows += rec.count; }
    let rooms: Record<string, unknown> = {};
    try { rooms = ((this.game as any).farFreezeConsolidated?.debug?.() as Record<string, any> | undefined)?.rooms ?? {}; } catch { rooms = {}; }
    return {
      active: this.records.length > 0 || (rooms.rooms as number) > 0,
      visible: (this.built && this.overlay?.visible === true) || (rooms.occupants as number) > 0,
      freezeR: OUT_R, restoreR: BACK_R, guardR: GUARD_R, passes: this.passes,
      freezes: this.freezes, restores: this.restores,
      night: +this.game.gfx.night.toFixed(2),
      windows: {
        active: this.records.length > 0, visible: this.built && this.overlay?.visible === true,
        buildings: this.records.length, windows: this.matrices.length,
        frozenBuildings, frozenWindows, passes: this.passes, freezes: this.freezes, restores: this.restores,
        freezeR: OUT_R, restoreR: BACK_R, guardR: GUARD_R,
      },
      rooms,
    };
  }

  dispose(): void {
    this.disposed = true;
    for (const rec of this.records) if (rec.frozen) this.restoreRec(rec);
    this.records.length = 0;
    this.matrices.length = 0;
    this.steadyColors.length = 0;
    this.game.gfx.scene.remove(this.group);
    this.geo?.dispose();
    this.mat?.dispose();
    this.geo = null; this.mat = null;
    delete (this.game as any).buildingLifeConsolidated;
  }
}

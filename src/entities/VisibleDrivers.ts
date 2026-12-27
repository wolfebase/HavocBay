import * as THREE from 'three';
import type { Game, System } from '../core/Game';
import type { Vehicle } from './Vehicle';
import { heroModelFor } from './HeroCars';
import { frontSeat } from './VehicleDetail';
import { CharacterModel, MODELS, LOOKS, randomLook } from './CharacterModel';

const POOL = 8;
const RANGE = 40;
const _l = new THREE.Vector3();
/** height of the cab floor above the road where it is not sill + 5 cm */
const FLOOR: Record<string, number> = { bus: 0.7, tractor: 0.82, 'tractor-police': 0.82, 'tractor-shovel': 0.74 };
/** `?seats=0` = the old seats (feet through the floor of low cars) */
const FIT = (() => { try { return new URLSearchParams(location.search).get('seats') !== '0'; } catch { return true; } })();
interface HeroSeat { seat?: [number, number, number]; sill?: number; zf?: number; wheel?: number; gap?: number; cabin?: { y1: number; f1: number; r1: number } }
/** hip and floor height above the road. Hips as high as the roof allows (0.89 m from hip to roof), at most 40 cm above the floor */
function heights(v: Vehicle, S: HeroSeat | undefined, hip: number): { hip: number; floor: number } {
  const floor = FLOOR[v.kind] ?? (S?.sill === undefined ? -1 : S.sill + 0.05); if (!FIT || floor < 0) return { hip, floor: -1 };
  if (S!.seat || !S!.cabin) return { hip, floor };
  return { hip: Math.max(floor + 0.12, hip, Math.min(S!.cabin.y1 - 0.89, floor + 0.4)), floor };
}
/** metres to sit further back so that the toes stop at the rear edge of the front wheel arch (`z`: soles' origin in the car, `up`: see seatRise) */
function backFrom(v: Vehicle, S: HeroSeat, z: number, up: number): number {
  if (!FIT || !S.zf || !S.wheel || (S.seat && v.kind !== 'van')) return 0; // the other cabs sit above or ahead of the axle, behind closed panels
  const k = 1 - Math.min(up, 0.46) / 0.46, toe = 0.54 - 0.24 * k * k;
  return Math.min(0.2, Math.max(0, z + toe - (S.zf - S.wheel - (S.gap ?? 0) + v.spec.cz)));
}
/** z of the hips on the car's own front seat (cars without a modelled seat: under the middle of the roof), never further forward than `z` */
function onSeat(v: Vehicle, nm: NonNullable<ReturnType<typeof heroModelFor>>, z: number): number {
  const c = (nm.hero as HeroSeat).cabin, s = frontSeat(nm); if (!FIT || !c) return z;
  return Math.min(z, (s === null ? (c.f1 + c.r1) / 2 : s - 0.05) + v.spec.cz);
}
const _back = new Map<string, number>();
const _rise = new Map<string, number>();
/** how far the car's floor is above the soles of the plain driving pose, for CharacterModel.seat() */
export function seatRise(v: Vehicle): number { return _rise.get(v.kind) ?? 0; }

/**
 * Driver seat pose for a vehicle: character-origin (feet) position + orientation. Measured from the Driving_Loop clip: pelvis is 0.56 m
 * above and 0.32 m behind the model origin, feet 0.1 m ahead. Left-hand drive => driver at local +X. Returns false for cars whose roof is
 * too low for a seated adult (the old open-wheel racers; the code-built cars all have room).
 */
export function seatPose(v: Vehicle, pos: THREE.Vector3, quat: THREE.Quaternion): boolean {
  const f = v.spec.fit;
  const roof = f.roof[0];
  const hero = heroModelFor(v.kind);
  if (roof < 0.95 && !hero) return false;
  const at = (hero?.hero as { seat?: [number, number, number] } | undefined)?.seat;
  if (at) { // vans, trucks, bus: the hip point of the model's own seat
    if (!_rise.has(v.kind)) { const h = heights(v, hero!.hero as HeroSeat, at[1]); _rise.set(v.kind, h.floor < 0 ? 0 : Math.max(0, h.floor - (at[1] - 0.56))); _back.set(v.kind, backFrom(v, hero!.hero as HeroSeat, at[2] + 0.32 + v.spec.cz, _rise.get(v.kind)!)); }
    pos.copy(v.position).add(_l.set(at[0], at[1] - 0.56 - f.rideH, at[2] + 0.32 + v.spec.cz - (_back.get(v.kind) ?? 0)).applyQuaternion(v.quaternion)); quat.copy(v.quaternion);
    return true;
  }
  // clamp: low roofs sink the driver into the seat, tall cabs (trucks) lift him
  const lift = roof < 1.35 ? -Math.min(0.32, 1.37 - roof) : Math.min(0.45, (roof - 1.35) * 0.7);
  const q = v.quaternion;
  let sole = 0.03 + lift, z = 0.1 + 0.32 + Math.min(0.3, Math.max(0, (v.spec.hz - 1.9)) * 0.3);
  if (hero) { const h = heights(v, hero.hero as HeroSeat, sole + 0.56); sole = h.hip - 0.56; if (!_rise.has(v.kind)) { _rise.set(v.kind, h.floor < 0 ? 0 : Math.max(0, h.floor - sole)); _back.set(v.kind, Math.max(backFrom(v, hero.hero as HeroSeat, z, _rise.get(v.kind)!), z - 0.32 - onSeat(v, hero, z - 0.32))); } z -= _back.get(v.kind)!; }
  _l.set(Math.min(0.42, v.spec.hx * 0.38), -f.rideH + sole, z).applyQuaternion(q);
  pos.copy(v.position).add(_l);
  quat.copy(q);
  return true;
}

interface Slot { model: CharacterModel; veh: Vehicle | null; female: boolean }

/** Seated characters inside every occupied vehicle near the camera (pool of 8 CharacterModels, random looks). */
export class VisibleDrivers implements System {
  private slots: Slot[] = [];
  private cand: { v: Vehicle; d: number }[] = [];
  private pos = new THREE.Vector3();
  private quat = new THREE.Quaternion();
  private inUse = new Map<Vehicle, Slot>();

  constructor(private game: Game) {
    (game as any).visibleDrivers = this;
    for (let i = 0; i < POOL; i++) {
      const female = i % 2 === 1;
      const model = new CharacterModel(MODELS[female ? 'woman' : 'man']);
      model.object.visible = false;
      game.gfx.scene.add(model.object);
      model.whenReady.then(() => model.play('drive', 0)).catch(() => {});
      this.slots.push({ model, veh: null, female });
    }
  }

  update(dt: number) {
    const g = this.game, cam = g.gfx.camera.position, pv = g.player.vehicle;
    this.cand.length = 0;
    for (const v of g.vehicles) {
      if (v === pv || v.driver !== 'ai' || v.destroyed || (v as any).noDriverVisual) continue;
      const d = v.position.distanceTo(cam);
      if (d < RANGE) this.cand.push({ v, d });
    }
    this.cand.sort((a, b) => a.d - b.d);
    if (this.cand.length > POOL) this.cand.length = POOL;
    const wanted = new Set(this.cand.map((c) => c.v));
    // release slots whose vehicle left the set
    for (const s of this.slots) {
      if (s.veh && !wanted.has(s.veh)) { this.inUse.delete(s.veh); s.veh = null; s.model.object.visible = false; }
    }
    for (const c of this.cand) {
      let s = this.inUse.get(c.v);
      if (!s) {
        s = this.slots.find((x) => !x.veh);
        if (!s) continue;
        s.veh = c.v;
        this.inUse.set(c.v, s);
        const police = c.v.kind === 'police' || c.v.spec.lightbar;
        s.model.applyLook(police ? (s.female ? LOOKS.officerF : LOOKS.officer) : randomLook('casual', s.female));
        s.model.play('drive', 0);
      }
      if (!s.model.ready) continue;
      if (!seatPose(c.v, this.pos, this.quat)) { s.model.object.visible = false; continue; }
      const o = s.model.object;
      // CamClear takes a car off the picture while it stands between the lens and the player: its driver goes with it (else somebody sits in mid-air)
      if (c.v.mesh.userData.ccMask !== undefined) { o.visible = false; continue; }
      o.visible = true; s.model.seat(seatRise(c.v));
      o.position.copy(this.pos);
      o.quaternion.copy(this.quat);
      s.model.update(dt);
    }
  }
}

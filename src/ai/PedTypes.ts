import * as THREE from 'three';
import type { CharacterModel, ClipKey, LookKind } from '../entities/CharacterModel';
import * as LY from '../world/Layout';
import type { Home } from './PedRural';
import { P, HALF, SLAB, type Bench, type Goal, type Group, type Show } from './PedCommon';

export type PedState = 'walk' | 'idle' | 'cross' | 'flee' | 'tumble' | 'down' | 'getup' | 'dead';
/** What an idle ped is doing (state stays 'idle' so other systems keep treating them as standing civilians). */
export type Act = 'none' | 'sit' | 'wait' | 'stand' | 'perform' | 'watch' | 'sunbathe' | 'film' | 'gather' | 'cower' | 'shelter' | 'look' | 'waitcross' | 'angry' | 'fight' | 'play';

export interface Ped {
  position: THREE.Vector3;
  alive: boolean;
  state: PedState;
  health: number;
  yaw: number;
  model: CharacterModel;
  defId: string;
  // internals
  speed: number;
  cur: number;
  bi: number; bj: number; ci: number; dir: 1 | -1; lat: number;
  tx: number; tz: number;
  timer: number;
  fx: number; fz: number;           // flee direction
  vel: THREE.Vector3;               // tumble velocity
  spin: number; spinTotal: number; flight: number; flightT: number; spinDir: number;
  phase: number;
  lay: number;                      // 0..1 lay-down blend
  getupT?: number;                  // duration of the current get-up (reverse death clip)
  sink: number;
  // behaviour layer (PedBehaviors / Crowd)
  farT: number; act: Act; actT: number; clip: ClipKey | null; hold: boolean; lookYaw: number | null;
  mode: 'ring' | 'direct' | 'line' | 'follow'; final: boolean; goal: Goal | null; hops: number;
  arrive: ((p: Ped) => void) | null; speedOv: number; stuck: number; dprev: number;
  lx: number; lz: number;
  group: Group | null; gi: number;
  seat: Bench | null; umb: THREE.Object3D | null; phone: THREE.Object3D | null; show: Show | null;
  kind: LookKind; jog: boolean; jay: boolean; calm: boolean;
  cd: number; dodgeT: number; dodgeCd: number; bumpCd: number; rainSeen: number;
  standKind: string;
  cross: { axis: 'x' | 'z'; ix: number; iz: number; tx: number; tz: number } | null;
  inc: unknown;                     // Crowd incident membership
  home: Home | null;                // countryside peds wander inside this rectangle
  role: string; dnK: number; dnT: number; fcd: number; hands: boolean;   // outfit role, dance move / timer, firefight-reaction cooldown, forced hands-up
  room: number; slot: number; ryaw: number;   // interior staff / patrons (PedInterior): room index (-1 = none), slot, resting yaw
  steer: number; steerCur: number; avoidCd: number; slow: number; ob: Float32Array; obN: number; // local obstacle avoidance (PedAvoid)
}

export const G = 22;
let CITY: { heightAt(x: number, z: number): number } | null = null;
/** raised floors (interiors, club deck, beach-bar decks): rectangles whose floor height beats the terrain / slab */
const FLOORS: { key: string; x0: number; x1: number; z0: number; z1: number; y: number }[] = [];
export function addFloor(key: string, x0: number, x1: number, z0: number, z1: number, y: number) {
  const f = FLOORS.find((q) => q.key === key);
  if (f) { f.x0 = x0; f.x1 = x1; f.z0 = z0; f.z1 = z1; f.y = y; } else FLOORS.push({ key, x0, x1, z0, z1, y });
}
export function groundY(x: number, z: number): number {
  for (let i = 0; i < FLOORS.length; i++) { const f = FLOORS[i]; if (x >= f.x0 && x <= f.x1 && z >= f.z0 && z <= f.z1) return f.y; }
  const i = Math.floor(x / P), j = Math.floor(z / P);
  if (i < -HALF || i >= HALF || j < -HALF || j >= HALF) {
    const h = CITY ? CITY.heightAt(x, z) : 0;
    // Sunset Pier deck (x 150 +-8, z 548..760): heightAt only knows the sea bed there; deck top is 2.0 after a ~40 m ramp
    if (x > 142 && x < 158 && z > 548 && z < 760) return Math.max(h, 2 * Math.min(1, (z - 548) / 40));
    return h;
  }
  const dx = x - (i + 0.5) * P, dz = z - (j + 0.5) * P;
  return Math.abs(dx) <= LY.BLOCK / 2 && Math.abs(dz) <= LY.BLOCK / 2 ? SLAB : 0;
}

export function setCity(c: { heightAt(x: number, z: number): number }) { CITY = c; }

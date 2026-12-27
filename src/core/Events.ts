import type * as THREE from 'three';
import type { Vehicle } from '../entities/Vehicle';

/** All cross-system game events. Add new ones here; systems talk through game.bus, never directly. */
export interface GameEvents {
  /** a vehicle hit something hard. force ~ N; other = vehicle it hit, if any */
  impact: { vehicle: Vehicle; other: Vehicle | null; force: number; point: THREE.Vector3 };
  /** something exploded */
  explosion: { position: THREE.Vector3; radius: number; source?: unknown;
    /** false = surely not the player's doing (traffic, police, the weather) */ byPlayer?: boolean };
  /** player did something illegal. heat = how much wanted heat to add (1 star ~ 100) */
  crime: { kind: string; heat: number; position: THREE.Vector3 };
  /** a shot was fired */
  shot: { from: THREE.Vector3; to: THREE.Vector3; weapon: string; byPlayer: boolean; hit: boolean;
    /** what it struck and which way that faces, when the shooter knows (Weapons): the impact effect uses it */
    surface?: 'metal' | 'concrete' | 'asphalt' | 'dirt' | 'water' | 'flesh' | 'glass'; normal?: { x: number; y: number; z: number } };
  /** a pedestrian was hit / killed */
  pedHit: { position: THREE.Vector3; killed: boolean; byVehicle: boolean };
  vehicleDestroyed: { vehicle: Vehicle;
    /** the player wrecked it (hit, shot or blew it up in the last 20 s, or it was their own car). Check this before pay, score or heat */ byPlayer?: boolean };
  playerEnterVehicle: { vehicle: Vehicle };
  playerExitVehicle: { vehicle: Vehicle };
  playerDied: { cause: string };
  /** a character shouts a line (captions / audio): on-foot cops etc. */
  bark: { text: string; position: THREE.Vector3; kind?: string };
  /** player health dropped below 25 (emitted once per dip; heartbeat hook) */
  lowHealth: { health: number };
  cash: { amount: number; reason: string };
  planeStunt: { kind: string; amount: number };
  /** golden 2X pickup: double the stunt combo multiplier for duration seconds.
   *  refreshed=true when a pickup lands while a window is already active (window restarts in full). */
  /** chain = pickups collected in the current window (1 = fresh, 2 = first refresh, ...); set by Stunts. */
  comboBoost: { duration: number; refreshed?: boolean; chain?: number };
  /** a pickup was collected (audio / fx hooks) */
  /** refreshed=true for a 2X combo collected while a window is live; chain is the
   *  chain value that pickup will set (2+ = a refresh, 1 = fresh). */
  pickup: { kind: string; position: THREE.Vector3; rare?: boolean; refreshed?: boolean; chain?: number };
  /** proximity ping hook (audio): a rare pickup crossed inward over a range threshold in metres */
  ping: { kind: string; threshold: number; distance: number; position: THREE.Vector3 };
  wantedChanged: { level: number };
  toast: { big: string; small?: string };
  /** thunder should be heard NOW (already delayed by distance / 343 m/s after the lightning flash). distance in m */
  thunder: { distance: number; position: THREE.Vector3 };
  /** mission / activity lifecycle (audio + fx hooks). kind: offer|start|objective|checkpoint|pass|fail|abandon|activity|phone */
  mission: { kind: string; id: string; text?: string };
  /** an AI driver honked (blocked / angry) */
  horn: { position: THREE.Vector3 };
  /** an AI driver abandoned their car in panic (pedestrian system may spawn a runner) */
  driverFled: { vehicle: Vehicle; position: THREE.Vector3 };
  /** a stunt record toast actually showed (emitted on show, never on queue, so audio chimes once per visible record) */
  record: { big: string; small?: string; margin: number; allTime: boolean; trick?: string; combo?: number; points?: number };
  /** a vehicle drove over a spike strip */
  tiresPopped: { vehicle: Vehicle };
  /** a vehicle / blast smashed street furniture (type = prop type: hydrant, bin, lamp, ...) */
  propHit: { type: string; position: THREE.Vector3; speed: number };
  /** a vehicle / boat hit the water surface at speed (m/s) */
  splash: { position: THREE.Vector3; speed: number; kind?: string };
  /** fireworks audio hook: emit once per launch ('launch') and once per burst ('burst'); pos = world position of the shell / burst */
  firework: { pos: { x: number; y: number; z: number }; kind?: 'launch' | 'burst' | string };
  /** ghost tour lifecycle (audio hook): start | orb | scared | end */
  ghost: { kind: string; position: { x: number; y: number; z: number }; stop: number };
  /** a rocket launch (audio / fx hook): pos = pad position */
  launch: { pos: { x: number; y: number; z: number } };
}

type Handler<T> = (e: T) => void;

export class Bus {
  private h = new Map<string, Handler<any>[]>();
  on<K extends keyof GameEvents>(type: K, fn: Handler<GameEvents[K]>) {
    (this.h.get(type) ?? this.h.set(type, []).get(type)!).push(fn);
  }
  emit<K extends keyof GameEvents>(type: K, e: GameEvents[K]) {
    const list = this.h.get(type);
    if (list) for (const fn of list) fn(e);
  }
}

import type { Game } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import type { Actors } from './Actors';
import type { Markers } from './Markers';
import type { Vec } from './Geo';

/** A trial course: gate / polyline points in order. kind decides the sweep box (see courseKit.checkCourse). */
export interface Course { kind: 'boat' | 'air' | 'car'; pts: { x: number; y?: number; z: number }[]; half?: number; /** box half-height override (e.g. 0.3 for a line of fire) */ hy?: number; /** leg indices (pts[i-1]→pts[i]) not driven (ferry crossing, teleports) */ skip?: number[] }

/** false = still running, true = completed, string = failed with that reason. */
export type Status = boolean | string;
export type VehicleRef = () => Vehicle | null | undefined;
export type PointRef = Vec | (() => Vec | null | undefined);

/** One unit of mission scripting. Created up-front by a mission's build(); start() runs when it becomes active. */
export interface Objective {
  text: string | (() => string);
  /** background condition (timer, health floor, distance leash): only fails, never gates completion of all() */
  bg?: boolean;
  start?(r: Run): void;
  update(r: Run, dt: number): Status;
  end?(r: Run): void;
  /** where the HUD arrow / GPS should point */
  target?(): Vec | null | undefined;
  /** progress bar: v 0..1 */
  meter?(): { v: number; label: string; danger?: boolean } | null;
  timeLeft?(): number | null;
}

export type ContactKey = 'vex' | 'brisk' | 'doc' | 'lux' | 'ace' | 'hollis' | 'marisol' | 'corva' | 'wren';
export interface Contact { key: ContactKey; name: string; full: string; color: string; role: string; avatar: string; }

export interface MissionDef {
  id: string;
  title: string;
  contact: ContactKey;
  /** where the start marker stands (sidewalk) */
  giver: Vec;
  blurb: string;
  requires?: string[];
  reward: { cash: number; respect: number };
  /** vehicle kind added to the phone garage on first pass */
  unlockCar?: string;
  /** where instant travel (phone / play()) drops the player; default: beside the giver */
  travel?: (g: Game) => Vec;
  /** trial course for the static-collider sweep (content/courseKit.ts, game.missions.checkCourses()) */
  course?: (g: Game) => Course | null;
  /** caption lines (contact barks) played on start */
  intro?: string[];
  outro?: string;
  /** 'trial' = repeatable challenge scored for medals (never "done", always offered once unlocked) */
  kind?: 'story' | 'trial';
  /** story missions: par time (s) for the medal / time bonus */
  par?: number;
  /** trials: medal thresholds on r.vars.score (lower = better for times) */
  medals?: { bronze: number; silver: number; gold: number; unit: 's' | 'm' | 'pts'; lower: boolean };
  /** open hours [from, to) on the 24 h clock (wraps midnight): the walk-up offer is refused outside them */
  hours?: [number, number];
  /** test-bot hints (data only, read by src/missions/bot): see BotHints */
  bot?: BotHints;
  /** easier after each failure, may be skipped after the third (Mercy.ts) */
  mercy?: boolean;
  /** HUD tag override (default: title) */
  tag?: string;
  build(r: Run): Objective[];
}

export type BotMode = 'car' | 'boat' | 'heli' | 'plane' | 'foot' | 'shoot' | 'chute' | 'wait';
/** Hints for game.missions.autoplay: matched against the shown objective text (case-insensitive regex source). */
export interface BotHints {
  /** force a pilot while the objective text matches (e.g. ferry boarding → 'wait' while she docks) */
  mode?: { when: string; mode: BotMode }[];
  /** land / sea cruise speed (m/s) — default 22 car, 16 boat; per-objective overrides */
  cruise?: number;
  slow?: { when: string; cruise: number }[];
  /** tap a key once each time the objective text starts matching */
  taps?: { when: string; key: string }[];
  /** where to head while the objective text matches and the objective itself gives no target (e.g. 'open water') */
  goals?: { when: string; x: number; z: number; y?: number }[];
  /** heli / plane cruise height above ground (default 45 / 70) */
  alt?: number;
}

/** Runtime context handed to objectives / mission scripts. */
export interface Run {
  game: Game;
  actors: Actors;
  markers: Markers;
  def: MissionDef;
  /** seconds since start */
  t: number;
  vars: Record<string, any>;
  say(line: string, who?: ContactKey): void;
  toast(big: string, small?: string): void;
  /** global fail condition for the rest of the mission */
  failIf(pred: () => boolean, reason: string): void;
  onEnd(fn: () => void): void;
  /** current objective text changed outside a step (feedback flash) */
  ping(): void;
  /** extra line on the reward screen */
  bonus(label: string, cash: number): void;
  /** record (or, when resuming a retry, restore) a mid-mission checkpoint; used by O.checkpoint */
  checkpoint(label: string, restore?: (r: Run) => void): void;
  /** freeze a freshly spawned mission vehicle (no rolling / sliding) until the intro ends and the player touches the throttle */
  hold(v: any): void;
  /** big centre result card (see MissionHud.card) */
  card(big: string, sub: string, color?: string, bar?: { v: number; ticks: [number, string][] }, secs?: number): void;
  /** full-screen fade to black on / off */
  fade(on: boolean): void;
  /** true while a retry is fast-forwarding to a checkpoint */
  resuming: boolean;
}

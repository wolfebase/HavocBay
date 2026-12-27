import * as LY from '../world/Layout';
import type { Ped } from './PedTypes';
import type { LookKind } from '../entities/CharacterModel';

export const P = LY.PITCH, HALF = LY.HALF, EXT = LY.EXTENT;
export const RH = LY.BLOCK / 2 - LY.SIDEWALK / 2; // sidewalk centre-line half size (29.75)
export const INNER = LY.BLOCK / 2 - LY.SIDEWALK - 0.2; // building lot half size
export const WALL = INNER + 0.85; // standing spot hugging a shopfront
export const CS: [number, number][] = [[-1, -1], [1, -1], [1, 1], [-1, 1]];
export const cornerIdx = (sx: number, sz: number) => (sx < 0 ? (sz < 0 ? 0 : 3) : sz < 0 ? 1 : 2);
export const SLAB = LY.SLAB;
export const rnd = (a: number, b: number) => a + Math.random() * (b - a);
export const angDiff = (a: number, b: number) => Math.atan2(Math.sin(b - a), Math.cos(b - a));
export const clampB = (v: number) => Math.max(-HALF, Math.min(HALF - 1, v));
/** yaw looking from a sidewalk edge towards the buildings (edge 0 = north/-z, 1 = east, 2 = south, 3 = west) */
export const INWARD = [0, -Math.PI / 2, Math.PI, Math.PI / 2];

export interface Bench { x: number; y: number; z: number; yaw: number; bi: number; bj: number; taken: boolean; cafe?: boolean }
export type GoalKind = 'bench' | 'busstop' | 'shop' | 'smoke' | 'park' | 'queue';
/** A destination: reach ring point (edge, s) of block (bi,bj) [phase 0], then walk straight to (dx,dz) [phase 1] and start the activity. */
export interface Goal { t?: number; kind: GoalKind; bi: number; bj: number; edge: number; s: number; dx: number; dz: number; yaw: number; dur: number; phase: 0 | 1; seat?: Bench }
export interface Group { leader: Ped; members: Ped[] }
export interface SpawnReq { tag?: number; role?: string; x: number; z: number; yaw: number; kind: LookKind; female?: boolean; setup: (p: Ped) => void; expire: number }
export interface Show { x: number; z: number; yaw: number; aud: number; performer: Ped | null; t: number }

/** Project a world point onto the sidewalk centre-line of block (bi,bj). e = edge index. */
export function ringSnap(bi: number, bj: number, x: number, z: number, lat: number) {
  const cx = (bi + 0.5) * P, cz = (bj + 0.5) * P, h = RH + lat;
  let dx = x - cx, dz = z - cz;
  let e: number;
  if (Math.abs(dx) >= Math.abs(dz)) { dx = dx >= 0 ? h : -h; dz = Math.max(-h, Math.min(h, dz)); e = dx > 0 ? 1 : 3; }
  else { dz = dz >= 0 ? h : -h; dx = Math.max(-h, Math.min(h, dx)); e = dz > 0 ? 2 : 0; }
  return { x: cx + dx, z: cz + dz, e, s: e === 0 || e === 2 ? dx : dz };
}
export function edgePoint(bi: number, bj: number, e: number, s: number, h: number, out = { x: 0, z: 0 }) {
  const cx = (bi + 0.5) * P, cz = (bj + 0.5) * P;
  if (e === 0) { out.x = cx + s; out.z = cz - h; } else if (e === 1) { out.x = cx + h; out.z = cz + s; }
  else if (e === 2) { out.x = cx + s; out.z = cz + h; } else { out.x = cx - h; out.z = cz + s; }
  return out;
}
export const blockOf = (v: number) => clampB(Math.floor(v / P));
export const key = (bi: number, bj: number) => (bi + HALF) * 16 + (bj + HALF);

export const CHAT = ['No way.', 'Right?', 'Seriously?', 'Ha! Classic.', 'So I told him...', 'Same time tomorrow?', 'Did you see that?', 'Too loud in there.', 'Long day.', 'You are kidding.', 'Mm-hm.', 'Let us grab food.'];
export const CHEER = ['Bravo!', 'Encore!', 'Nice one!', 'Wow.', 'Hah, brilliant.'];

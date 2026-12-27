import * as THREE from 'three';
import type { Game } from '../../core/Game';
import { seaPoint } from '../Craft';
import type { Gate } from '../ObjectivesAir';
import type { Run } from '../types';

/**
 * ACE (air / sea) geography. Airport: runway x=700, z -160..470 (46 m wide), apron between the taxiway (x≈763) and
 * the terminal (x 818..848, z 125..275), hangar block x 799..859 z -22..22. World planes: Kestrel (788,30), Arrow
 * (788,75), Kestrel at the runway threshold (700,440). Skyway deck z=-588 y=11, piers every 40 m at x ≡ 20 (mod 40),
 * girder underside ≈ 9.1 m. Shore z ≈ 592 ± 14; 3 m water depth needs ≈ shore + 60.
 */
export const ACE = {
  giver: { x: 806, z: 55 },          // apron, between the parked planes and the hangar
  heistGiver: { x: 776, z: -62 },    // north apron, 130 m from the Arrow
  marina: { x: -499, z: 530 },       // beach beside the marina's east quay wall
  kestrel: { x: 700, z: 396, yaw: Math.PI }, // on the runway, lined up for takeoff (the apron spot pointed straight at the hangar)
  arrow: { x: 788, z: 75, yaw: Math.PI },
  boatQuay: { x: -511, z: 540, yaw: 0 },
};
export const RUNWAY_ZONE = { x: 700, z: 155, r: 300, w: 22 };

/** Flight School: a gentle 10-ring tour, takeoff north, loop west over Midline, home over the bay to land north. */
export const FLIGHT_SCHOOL: Gate[] = [
  { x: 715, y: 30, z: -190 }, { x: 660, y: 60, z: -420 }, { x: 480, y: 90, z: -560 }, { x: 280, y: 95, z: -480 },
  { x: 130, y: 110, z: -330 }, { x: 240, y: 130, z: 130 }, { x: 300, y: 110, z: 420 }, { x: 480, y: 80, z: 650 },
  { x: 600, y: 55, z: 790 }, { x: 700, y: 30, z: 690 },
];

/** Low and Fast: under the Skyway between two piers, south down suburb road x=328, west through downtown on road z=0. */
export const LOW_FAST: Gate[] = [
  { x: 690, y: 40, z: -300 }, { x: 560, y: 24, z: -632 }, { x: 362, y: 11, z: -632, r: 7 },
  { x: 360, y: 4.8, z: -588, r: 4.5 },
  { x: 345, y: 14, z: -520 }, { x: 328, y: 16, z: -400 }, { x: 328, y: 16, z: -250 }, { x: 328, y: 18, z: -110 },
  { x: 250, y: 20, z: -5 }, { x: 160, y: 22, z: 0 }, { x: 80, y: 20, z: 0 }, { x: -10, y: 22, z: 0 }, { x: -100, y: 24, z: 0 },
  { x: -200, y: 40, z: 0 }, { x: -300, y: 70, z: -30 },
];

/** Bay Runner buoy gates (snapped onto ≥3 m water at run time), marina → around the pier end → east cove. */
export const BAY_GATES = [
  // gate 1 sits east of the marina pontoon fingers (x ≤ -551): the old (-560,640) was between two fingers
  { x: -535, z: 640 }, { x: -540, z: 760 }, { x: -410, z: 720 }, { x: -260, z: 700 }, { x: -110, z: 690 },
  { x: 30, z: 705 }, { x: 150, z: 815 }, { x: 270, z: 715 }, { x: 420, z: 695 }, { x: 560, z: 700 },
];

export const sea = (g: Game, pts: { x: number; z: number }[]) => pts.map((p) => seaPoint(g, p, 3));

/** A sand spot just above the waterline at x (scans the beach), for beaching boats. */
export function coveSpot(g: Game, x: number): { x: number; z: number } {
  for (let z = 760; z > 516; z -= 2) if (!g.city.isWater(x, z)) return { x, z: z - 5 };
  return { x, z: 580 };
}

/** Push heat to at least `stars`. */
export function heatTo(r: Run, stars: number) {
  const w = r.game.wanted, need = stars * 100 - 70;
  if (w.heat < need) w.addHeat(need - w.heat);
}

export interface Roof { x: number; z: number; y: number; w: number; d: number }
/** Widest flat-ish roof within `rad` of (x, z) in a height band. Deterministic (city data only). */
export function roofNear(g: Game, x: number, z: number, o: { rad?: number; minH?: number; maxH?: number; minSide?: number; not?: Roof[] } = {}): Roof | null {
  let best: Roof | null = null, bs = -1e9;
  for (const b of g.city.buildings) {
    const d = Math.hypot(b.x - x, b.z - z), side = Math.min(b.w, b.d);
    if (d > (o.rad ?? 160) || b.h < (o.minH ?? 12) || b.h > (o.maxH ?? 90) || side < (o.minSide ?? 16)) continue;
    if (o.not?.some((n) => Math.hypot(n.x - b.x, n.z - b.z) < 30)) continue;
    const s = side * 2 - d * 0.15;
    if (s > bs) { bs = s; best = { x: b.x, z: b.z, y: b.h, w: b.w, d: b.d }; }
  }
  return best;
}

/** Painted landing pad decal on a roof (removed when the run ends). */
export function helipad(r: Run, roof: Roof, label = 'H'): THREE.Mesh {
  const c = document.createElement('canvas'); c.width = c.height = 256;
  const x = c.getContext('2d')!;
  x.fillStyle = '#23272e'; x.beginPath(); x.arc(128, 128, 126, 0, 7); x.fill();
  x.strokeStyle = '#ffe066'; x.lineWidth = 12; x.beginPath(); x.arc(128, 128, 110, 0, 7); x.stroke();
  x.fillStyle = '#ffffff'; x.font = '900 140px "Bebas Neue", Impact, sans-serif'; x.textAlign = 'center'; x.textBaseline = 'middle'; x.fillText(label, 128, 138);
  const tex = new THREE.CanvasTexture(c); tex.colorSpace = THREE.SRGBColorSpace;
  const rad = Math.min(8, Math.min(roof.w, roof.d) / 2 - 1);
  const m = new THREE.Mesh(new THREE.CircleGeometry(rad, 40).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ map: tex, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 }));
  m.position.set(roof.x, roof.y + 0.25, roof.z);
  m.userData.noLod = true;
  r.game.gfx.scene.add(m);
  r.onEnd(() => { r.game.gfx.scene.remove(m); m.geometry.dispose(); (m.material as THREE.MeshBasicMaterial).dispose(); tex.dispose(); });
  return m;
}

/** Circular ring course (stunt trials): n gates around (cx, cz), altitude waving between y0 and y1. */
export function ringLoop(cx: number, cz: number, rx: number, rz: number, y0: number, y1: number, n: number, a0 = 0, dir = 1): Gate[] {
  const out: Gate[] = [];
  for (let i = 0; i <= n; i++) {
    const a = a0 + dir * (i / n) * Math.PI * 2;
    out.push({ x: cx + Math.sin(a) * rx, y: y0 + (y1 - y0) * (0.5 - 0.5 * Math.cos(a * 2)), z: cz + Math.cos(a) * rz });
  }
  return out;
}

/** Figure-eight (lemniscate) course. */
export function ringEight(cx: number, cz: number, a: number, y: number, dy: number, n: number): Gate[] {
  const out: Gate[] = [];
  for (let i = 0; i <= n; i++) {
    const t = (i / n) * Math.PI * 2, s = Math.sin(t), k = 1 + s * s;
    out.push({ x: cx + (a * Math.cos(t)) / k, y: y + dy * Math.sin(t * 2), z: cz + (a * s * Math.cos(t)) / k });
  }
  return out;
}

export const courseLength = (pts: { x: number; y?: number; z: number }[]) => {
  let L = 0;
  for (let i = 1; i < pts.length; i++) L += Math.hypot(pts[i].x - pts[i - 1].x, (pts[i].y ?? 0) - (pts[i - 1].y ?? 0), pts[i].z - pts[i - 1].z);
  return L;
};

/** First free takeoff slot on the runway centre line (no plane / car within 16 m), else the apron. */
export function runwaySlot(g: import('../../core/Game').Game): { x: number; z: number; yaw: number } {
  const planes = (((g as any).planes?.planes ?? []) as { position: THREE.Vector3; state: string }[]).filter((p) => p.state !== 'gone');
  for (const z of [396, 340, 284, 228]) {
    const busy = planes.some((p) => Math.hypot(p.position.x - 700, p.position.z - z) < 16) || g.vehicles.some((v) => Math.hypot(v.position.x - 700, v.position.z - z) < 12);
    if (!busy) return { x: 700, z, yaw: Math.PI };
  }
  return { x: 786, z: 128, yaw: Math.PI };
}

/** instant-travel drop point beside the runway takeoff slot */
export const besideRunway = (g: import('../../core/Game').Game) => { const s = runwaySlot(g); return { x: s.x + 14, z: s.z + 4 }; };

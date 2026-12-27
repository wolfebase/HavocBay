import * as THREE from 'three';
import { mats } from '../render/Mats';
import RAPIER from '@dimforge/rapier3d-compat';
import type { Game } from '../core/Game';
import type { Boats } from './Boats';
import { landSpot } from './Boats';
import { Boat, BOAT_DEFS, SEA_Y, waterHeight, waterLevelAt, seaDepth, bestYaw } from '../entities/Boat';
import { HARBOUR, BRIDGE } from '../world/IslandLayout';
import { FERRY_ROUTE, LINER_ROUTE } from '../world/FerryStops';
import { FERRY_DECK, ferryLayout } from '../entities/FerryModel';
import { prep } from '../entities/BoatModel';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { IS_TOUCH } from '../core/Tier';
import { keyHint } from '../ui/KeyHint';
import { props } from '../render/PropKit';
import { inst } from '../render/SharedInst';

/** Isla Fortuna marine life: island moorings, mainland<->harbour AI lanes, 5-knot harbour zone, nav buoys, the ferry. */

/** bridge tower legs (x = BRIDGE.x +- leg) that AI boats steer around (deck is 15 m up; only the legs matter) */
const PIERS: [number, number][] = [];
for (const z of [BRIDGE.towerN, BRIDGE.towerS]) for (const s of [-1, 0, 1]) PIERS.push([BRIDGE.x + s * BRIDGE.leg, z]);

/** harbour 5 knot zone (ellipse): centre / radii */
const ZONE = { x: HARBOUR.x, z: HARBOUR.z + 26, rx: 46, rz: 28 };
export const KNOT5 = 6.1; // m/s (22 km/h) harbour limit
export function inSlowZone(x: number, z: number): boolean {
  const dx = (x - ZONE.x) / ZONE.rx, dz = (z - ZONE.z) / ZONE.rz;
  return dx * dx + dz * dz < 1;
}

/** steering correction (-1..1, + = turn right, matches input.steer) for an AI boat heading at yaw, away from piers ahead. 0 if clear. */
export function avoidObstacles(x: number, z: number, yaw: number): number {
  const fx = Math.sin(yaw), fz = Math.cos(yaw);
  for (const [px, pz] of PIERS) {
    const dx = px - x, dz = pz - z, ahead = dx * fx + dz * fz;
    if (ahead < 0 || ahead > 70) continue;
    const side = dx * fz - dz * fx; // + = pier to the left of the heading? (right-handed: fz*dx - fx*dz)
    if (Math.abs(side) > 24) continue;
    return side > 0 ? 1 : -1; // pier on that side -> steer the other way (see sign test in drive())
  }
  return 0;
}

const _m = new THREE.Matrix4(), _q = new THREE.Quaternion(), _e = new THREE.Euler(), _s = new THREE.Vector3(), _p = new THREE.Vector3(), _c = new THREE.Color();
const DWELL = 45; // seconds at each dock before casting off

interface Dock { p: THREE.Vector3; yaw: number; out: THREE.Vector2 }

export class IslandMarine {
  private vcMat = mats.std({ vertexColors: true, roughness: 0.8 }); // shared by the ferry ramp and the dock-sign frames
  private buoys: { x: number; z: number; red: boolean; ph: number; hidden: boolean }[] = [];
  private bodies!: THREE.InstancedMesh;
  private lamps!: THREE.InstancedMesh;
  ferry: Boat | null = null;
  private route: THREE.Vector2[] = [];
  private docks: Dock[] = [];
  fs = { st: 'dock' as 'dock' | 'back' | 'turn' | 'cruise', at: 0, dir: 1, wp: 0, depart: 0, v: 0, yaw: 0, back: 0, pos: new THREE.Vector2() };
  private ui: ReturnType<typeof import('./Boats').craftUi>;
  private warnT = 0;
  private slowT = 0;

  constructor(private game: Game, private boats: Boats, craftUi: (g: Game) => any) {
    this.ui = craftUi(game);
    try { this.lanes(); } catch (e) { console.warn('island lanes failed', e); }
    try { this.makeBuoys(); } catch (e) { console.warn('buoys failed', e); }
    try { this.makeFerry(); } catch (e) { console.warn('ferry failed', e); }
    (game as any).marine = this;
  }

  private ok(x: number, z: number, depth: number) {
    return this.game.city.isWater(x, z) && Math.abs(waterLevelAt(x, z) - SEA_Y) < 0.3 && seaDepth(x, z) >= depth;
  }

  // ------------------------------------------------------------------ island moorings
  private mooringBoats() {
    const list = (this.game.city as any).rural?.moorings as { x: number; z: number; yaw: number }[] | undefined;
    if (!list?.length) return;
    const mix = ['yacht', 'wavejet', 'speed-h', 'fish', 'wavejet', 'speed-a', 'yacht', 'wavejet', 'speed-f', 'wavejet', 'fish', 'speed-a'];
    list.forEach((m, i) => {
      if (!this.ok(m.x, m.z, 2.0)) return; // pools / shallows are not sea
      for (const pl of ((this.game as any).planes?.planes ?? []) as any[]) { const pp = pl.position ?? pl.body?.translation?.(); if (pp && Math.hypot(pp.x - m.x, pp.z - m.z) < 14) return; }
      for (const o of this.boats.boats) if (Math.hypot(o.position.x - m.x, o.position.z - m.z) < 8) return;
      const d = BOAT_DEFS.find((q) => q.id === mix[i % mix.length])!;
      const lvl = waterLevelAt(m.x, m.z);
      this.boats.boats.push(new Boat(this.game, d, new THREE.Vector3(m.x, lvl, m.z), bestYaw(m.x, m.z)));
    });
  }

  // ------------------------------------------------------------------ lanes (AI traffic + ferry route share them)
  /** polyline from the mainland dock approach to the harbour approach, validated against real depth */
  private lanePts(x0: number): THREE.Vector2[] {
    const raw: [number, number][] = [[x0, 720], [x0 + 15, 850], [-500, 1000], [-505, 1200], [-515, 1400], [-535, 1540], [-575, 1620], [HARBOUR.x - 16, 1655]];
    return raw.filter(([x, z]) => this.ok(x, z, 3)).map(([x, z]) => new THREE.Vector2(x, z));
  }

  private lanes() {
    const pts = this.lanePts(-520);
    if (pts.length < 5) return;
    const D = (id: string) => BOAT_DEFS.find((d) => d.id === id)!;
    // two-way traffic: out along the lane, back on a parallel lane 40 m east (clear of the harbour mouth)
    const back = pts.slice(0, -1).map((p) => new THREE.Vector2(p.x + 40, p.y)).filter((p) => this.ok(p.x, p.y, 3)).reverse();
    const loop = [...pts, ...back];
    if (loop.length < 6) return;
    for (const [id, off] of [['yacht', 0], ['speed-a', 4], ['fish', 8]] as [string, number][]) {
      const i0 = off % loop.length;
      const home = new THREE.Vector3(loop[i0].x, SEA_Y, loop[i0].y);
      const nx = loop[(i0 + 1) % loop.length];
      const b = new Boat(this.game, D(id), home, Math.atan2(nx.x - home.x, nx.y - home.z));
      b.driver = 'ai'; b.ai = { pts: loop, i: (i0 + 1) % loop.length };
      this.boats.boats.push(b);
    }
  }

  // ------------------------------------------------------------------ buoys
  private makeBuoys() {
    const lane = this.lanePts(-520);
    const mouth = [HARBOUR.x - 28, HARBOUR.x + 4];
    for (let i = 0; i < lane.length; i++) {
      const a = lane[i], b = lane[Math.min(lane.length - 1, i + 1)], c = lane[Math.max(0, i - 1)];
      const dx = b.x - c.x, dz = b.y - c.y, L = Math.hypot(dx, dz) || 1;
      const nx = -dz / L, nz = dx / L; // left of travel (towards the island: port when heading in)
      for (const s of [-1, 1]) { const x = a.x + nx * 45 * s, z = a.y + nz * 45 * s; if (this.ok(x, z, 2.5)) this.buoys.push({ x, z, red: s > 0, ph: Math.random() * 3, hidden: true }); }
    }
    for (const [k, x] of mouth.entries()) if (this.ok(x, HARBOUR.z - 58, 2.5)) this.buoys.push({ x, z: HARBOUR.z - 58, red: k === 0, ph: k, hidden: true });
    // the bay: from the west rail of the carnival deck out along the ferry's course and under the bridge, a pair every 115 m, 56 m apart
    for (let i = 1, left = 40; i < 5; i++) {
      const [ax, az] = FERRY_ROUTE[i - 1], [bx, bz] = FERRY_ROUTE[i], L = Math.hypot(bx - ax, bz - az), ux = (bx - ax) / L, uz = (bz - az) / L;
      for (; left < L; left += 115) for (const s of [-1, 1]) {
        const x = ax + ux * left - uz * 28 * s, z = az + uz * left + ux * 28 * s;
        if (this.ok(x, z, 2.5) && !this.onLinerCourse(x, z) && !PIERS.some(([px, pz]) => Math.hypot(px - x, pz - z) < 30)) this.buoys.push({ x, z, red: s > 0, ph: (i * 7 + left) % 3, hidden: true });
      }
      left -= L;
    }
    if (!this.buoys.length) return;
    const n = this.buoys.length, scene = this.game.gfx.scene;
    // real size: float 2.4 m across, tapered tower, light 3.4 m above the water
    const bg = mergeGeometries([new THREE.CylinderGeometry(1.2, 1.05, 0.9, 12).translate(0, 0.35, 0), new THREE.CylinderGeometry(0.3, 0.72, 2.1, 6).translate(0, 1.8, 0), new THREE.CylinderGeometry(0.46, 0.46, 0.12, 8).translate(0, 2.9, 0)])!;
    this.bodies = new THREE.InstancedMesh(bg, mats.std({ color: 0xffffff, roughness: 0.6 }), n);
    this.lamps = new THREE.InstancedMesh(new THREE.SphereGeometry(0.2, 8, 6), mats.basic({ color: 0xffffff, toneMapped: false }), n);
    this.bodies.frustumCulled = false; this.lamps.frustumCulled = false;
    this.buoys.forEach((b, i) => { _c.setHex(b.red ? 0xd8262c : 0x1f9a4a); this.bodies.setColorAt(i, _c); this.lamps.setColorAt(i, _c); });
    if (this.bodies.instanceColor) this.bodies.instanceColor.needsUpdate = true;
    if (this.lamps.instanceColor) this.lamps.instanceColor.needsUpdate = true;
    scene.add(this.bodies, this.lamps);
  }

  /** the liner is 130 m long: no mark within 45 m of her course */
  private onLinerCourse(x: number, z: number) {
    return LINER_ROUTE.some((a, i) => {
      const b = LINER_ROUTE[(i + 1) % LINER_ROUTE.length], dx = b.x - a.x, dz = b.z - a.z, t = Math.max(0, Math.min(1, ((x - a.x) * dx + (z - a.z) * dz) / (dx * dx + dz * dz)));
      return Math.hypot(x - a.x - dx * t, z - a.z - dz * t) < 45;
    });
  }

  private updateBuoys() {
    if (!this.bodies) return;
    const g = this.game, t = g.time, night = g.gfx.night, cam = g.gfx.camera.position;
    let wrote = false;
    for (let i = 0; i < this.buoys.length; i++) {
      const b = this.buoys[i];
      const near = (b.x - cam.x) ** 2 + (b.z - cam.z) ** 2 < 700 * 700;
      if (!near && b.hidden) continue; // already sunk: no matrix write
      b.hidden = !near;
      const y = waterHeight(b.x, b.z, t) - 0.25;
      _e.set(Math.sin(t * 0.8 + b.ph) * 0.07, 0, Math.cos(t * 0.6 + b.ph) * 0.07); _q.setFromEuler(_e);
      _m.compose(_p.set(b.x, near ? y : -500, b.z), _q, _s.set(1, 1, 1)); // never a zero scale: singular normal matrix = NaN lighting
      this.bodies.setMatrixAt(i, _m);
      // flashing light at night: red = 1 s on / 2 s off, green = 2 short flashes
      const ph = (t + b.ph) % 3, on = night > 0.25 && (b.red ? ph < 1 : ph < 0.3 || (ph > 0.7 && ph < 1.0));
      _m.compose(_p.set(b.x + Math.sin(t * 0.8 + b.ph) * 0.1, (near ? y + 3.2 : -500), b.z), _q, _s.setScalar(on && near ? 1.4 : 0.5));
      this.lamps.setMatrixAt(i, _m);
      wrote = true;
    }
    if (wrote) { this.bodies.instanceMatrix.needsUpdate = true; this.lamps.instanceMatrix.needsUpdate = true; }
  }

  // ------------------------------------------------------------------ ferry
  /** march from (x,z) along yaw until the water gets too shallow; returns the berth centre (bow 1.5 m off the beach/quay) */
  private berth(x: number, z: number, yaw: number, hl: number): THREE.Vector3 | null {
    const sx = Math.sin(yaw), cz = Math.cos(yaw);
    let last = -1;
    for (let d = 0; d < 400; d += 2) {
      if (!this.ok(x + sx * d, z + cz * d, 1.4)) break;
      last = d;
    }
    if (last < 60) return null;
    const d = last - hl - 2.5;
    return new THREE.Vector3(x + sx * d, SEA_Y, z + cz * d);
  }

  private makeFerry() {
    const def = BOAT_DEFS.find((d) => d.id === 'ferry')!, hl = def.l / 2;
    // island berth: between the jetties, bow to the quay (south = +z). mainland berth: bow to the marina shore (north = -z).
    let a: THREE.Vector3 | null = null, ay = Math.PI;
    for (const x of [-520, -545, -495, -570, -470]) {
      for (const z of [780, 740, 700]) { if (!this.ok(x, z, 3)) continue; a = this.berth(x, z, Math.PI, hl); if (a) break; }
      if (a) break;
    }
    const b = this.berth(HARBOUR.x - 16, HARBOUR.z - 60, 0, hl);
    if (!a || !b) { console.warn('ferry: no berth found', !!a, !!b); return; }
    const lane = this.lanePts(a.x);
    // route: dock A -> approach A (80 m off) -> lane (minus its first/last points) -> approach B (80 m off) -> dock B
    const sa = new THREE.Vector2(a.x, a.z + 80), sb = new THREE.Vector2(b.x, b.z - 80);
    const mid = lane.filter((p) => p.y > sa.y + 60 && p.y < sb.y - 60);
    this.route = [new THREE.Vector2(a.x, a.z), sa, ...mid, sb, new THREE.Vector2(b.x, b.z)];
    this.docks = [{ p: a, yaw: ay, out: sa }, { p: b, yaw: 0, out: sb }];
    const f = new Boat(this.game, def, new THREE.Vector3(a.x, SEA_Y, a.z), ay);
    f.ferry = true; f.moored = false; f.driver = 'ai'; f.maxHealth = f.health = 1e7;
    f.body.setBodyType(RAPIER.RigidBodyType.KinematicPositionBased, true);
    this.ferry = f;
    this.deckColliders(f);
    this.makeSigns();
    this.makeMarineFront();
    this.boats.boats.push(f);
    this.fs.pos.set(a.x, a.z); this.fs.yaw = ay; this.fs.at = 0; this.fs.dir = 1;
    this.fs.depart = this.game.time + DWELL;
  }

  /** seconds until the ferry next leaves dock i (docked there: countdown; elsewhere: crossing ETA + dwell) */
  private eta(i: number): number {
    const s = this.fs, t = this.game.time;
    if (s.st === 'dock') return s.at === i ? Math.max(0, s.depart - t) : Math.max(0, s.depart - t) + 130 + DWELL;
    const dest = s.dir > 0 ? 1 : 0;
    let rem = 0; const r = this.route;
    for (let k = s.wp; k !== (dest ? r.length - 1 : 0); k += s.dir) rem += r[k].distanceTo(r[k + s.dir]);
    const arrive = 15 + rem / 9;
    return dest === i ? arrive + DWELL : arrive + DWELL + 130 + DWELL;
  }

  private ferryStep(dt: number) {
    const f = this.ferry; if (!f) return;
    const s = this.fs, t = this.game.time, r = this.route, n = r.length;
    const segA = s.dir > 0 ? 0 : n - 1, segS = s.dir > 0 ? 1 : n - 2;
    const sx = Math.sin(s.yaw), sz = Math.cos(s.yaw);
    if (s.st === 'dock') {
      s.v = 0;
      if (t >= s.depart) { s.st = 'back'; s.back = r[segA].distanceTo(r[segS]); s.wp = segS; }
    } else if (s.st === 'back') {
      // astern out of the berth, then swing round
      const left = s.back, v = Math.min(3, Math.sqrt(Math.max(0, left)) + 0.3);
      s.v += (v - s.v) * Math.min(1, dt); const step = Math.min(left, s.v * dt);
      s.pos.x -= sx * step; s.pos.y -= sz * step; s.back -= step;
      if (s.back < 0.3) { s.st = 'turn'; s.v = 0; }
      f.input.throttle = -0.3;
    } else if (s.st === 'turn') {
      const nx = r[s.dir > 0 ? 2 : n - 3] ?? r[s.wp];
      const want = Math.atan2(nx.x - s.pos.x, nx.y - s.pos.y);
      let e = want - s.yaw; e = Math.atan2(Math.sin(e), Math.cos(e));
      s.yaw += Math.sign(e) * Math.min(Math.abs(e), 0.22 * dt);
      if (Math.abs(e) < 0.04) { s.st = 'cruise'; s.wp = s.dir > 0 ? 2 : n - 3; }
      f.input.throttle = 0.15;
    } else {
      const final = s.dir > 0 ? n - 1 : 0, tgt = r[s.wp];
      const dx = tgt.x - s.pos.x, dz = tgt.y - s.pos.y, dist = Math.hypot(dx, dz);
      const isFinal = s.wp === final;
      const want = Math.atan2(dx, dz); // the final leg is dead straight (approach point and berth share x)
      let e = want - s.yaw; e = Math.atan2(Math.sin(e), Math.cos(e));
      s.yaw += Math.sign(e) * Math.min(Math.abs(e), 0.3 * dt);
      const vmax = isFinal ? Math.min(8, Math.sqrt(Math.max(0, 2 * 0.45 * (dist - 0.1))) + 0.35) : 10.5;
      const turnPen = 1 - Math.min(0.6, Math.abs(e) * 0.8);
      s.v += (vmax * turnPen - s.v) * Math.min(1, 0.6 * dt);
      const fw = Math.sin(s.yaw), fz = Math.cos(s.yaw), step = Math.min(s.v * dt, isFinal ? dist : 1e9);
      s.pos.x += fw * step; s.pos.y += fz * step;
      f.input.throttle = 0.6;
      if (isFinal ? dist < 0.6 : dist < 30) {
        if (isFinal) { s.st = 'dock'; s.v = 0; s.at = s.dir > 0 ? 1 : 0; s.dir = -s.dir; s.depart = t + DWELL; f.input.throttle = 0; }
        else s.wp += s.dir;
      }
    }
    // pose on the swell: pitch/roll from four samples
    const hl = f.hl * 0.8, hw = f.hw, yaw = s.yaw, fw = Math.sin(yaw), fz = Math.cos(yaw), rx = Math.cos(yaw), rz = -Math.sin(yaw);
    const px = s.pos.x, pz = s.pos.y;
    const hb = waterHeight(px + fw * hl, pz + fz * hl, t), hs = waterHeight(px - fw * hl, pz - fz * hl, t);
    const hL = waterHeight(px + rx * hw, pz + rz * hw, t), hR = waterHeight(px - rx * hw, pz - rz * hw, t);
    const pitchUp = Math.atan2(hb - hs, hl * 2) * 0.8, roll = Math.atan2(hL - hR, hw * 2) * 0.8;
    const y = (hb + hs + hL + hR) * 0.25 + 0.12;
    _q.setFromEuler(_e.set(-pitchUp, yaw, roll, 'YXZ'));
    const o = f.body.translation(), oyaw = f.yaw;
    this.carry(f, o.x, o.y, o.z, oyaw, px, y, pz, yaw, dt);
    f.body.setNextKinematicTranslation({ x: px, y, z: pz });
    f.body.setNextKinematicRotation({ x: _q.x, y: _q.y, z: _q.z, w: _q.w });
    // ramp follows the dock: up to a high quay, down to a low beach, raised at sea
    if (s.st === 'dock') {
      if (!this.rampSet) {
        this.rampSet = true;
        const bow = f.local(0, 0, f.hl + 3.4, _p), sp = landSpot(this.game, bow.x, bow.z);
        const dyw = sp ? sp.y - (y + this.deckY - 0.1) : -0.3;
        this.setRamp(THREE.MathUtils.clamp(Math.atan2(-dyw, 4.4), -0.4, 0.4));
      }
    } else { this.rampSet = false; this.setRamp(-0.12); }
    f.speed = s.st === 'back' ? -s.v : s.v; f.sub = 1; f.planing = 0; f.slam = 0; f.yaw = yaw;
    f.position.set(px, y, pz); f.input.throttle = s.st === 'dock' ? 0 : f.input.throttle;
  }

  // ---- walk-on deck, ramp, signs
  private ramp: { col: RAPIER.Collider; mesh: THREE.Mesh; pitch: number } | null = null;
  private signs: ({ last: string; half: number } | null)[] = [];
  private signCtx: CanvasRenderingContext2D | null = null;
  private signTex: THREE.CanvasTexture | null = null;
  private deckY = FERRY_DECK; // local deck surface height

  private deckColliders(f: Boat) {
    const w = this.game.world, hw = f.hw, hl = f.hl, dy = this.deckY;
    const add = (hx: number, hy: number, hz: number, x: number, y: number, z: number) => w.createCollider(RAPIER.ColliderDesc.cuboid(hx, hy, hz).setTranslation(x, y, z), f.body);
    add(hw * 0.97, 0.12, hl * 0.97, 0, dy - 0.12, 0);              // deck you can stand on
    const S = ferryLayout(f.hl * 2, f.hw * 2);
    add(S.hw, S.h / 2, (S.z1 - S.z0) / 2, 0, dy + S.h / 2, (S.z0 + S.z1) / 2); // aft saloon (the car deck forward of it stays clear)
    for (const s of [-1, 1]) { const x = s * (f.hw - 0.04); add(0.06, 0.45, hl * 0.95, x, dy + 0.4, 0); } // bulwarks
    // bow ramp (a plank that follows the dock height)
    const len = 4.4, col = w.createCollider(RAPIER.ColliderDesc.cuboid(1.5, 0.08, len / 2).setTranslation(0, dy - 0.45, hl + 2.0), f.body);
    const parts: THREE.BufferGeometry[] = [];
    const bx = (w: number, h: number, d: number, x: number, y: number, z: number, c: number) => parts.push(prep(new THREE.BoxGeometry(w, h, d).translate(x, y, z), new THREE.Color(c)));
    bx(3, 0.16, len, 0, 0, 0, 0x5a5f64);
    for (let i = 0; i < 8; i++) bx(3, 0.005, 0.28, 0, 0.083, len / 2 - 0.3 - i * 0.56, i % 2 ? 0x15181c : 0xf2c230); // hazard stripes
    for (const sx of [-1, 1]) { bx(0.08, 0.5, len, sx * 1.46, 0.25, 0, 0xd8dde2); bx(0.12, 0.12, len * 0.6, sx * 1.62, 0.1, -len * 0.1, 0x2a2d31); } // side rails + hydraulic arms
    const mesh = new THREE.Mesh(mergeGeometries(parts)!, this.vcMat);
    mesh.castShadow = false; f.root.add(mesh);
    this.ramp = { col, mesh, pitch: 9 };
    this.setRamp(-0.12);
  }

  /** pitch >0 = bow end down (to a low beach), <0 = up (to a high quay) */
  private setRamp(pitch: number) {
    const r = this.ramp, f = this.ferry; if (!r || !f || Math.abs(r.pitch - pitch) < 0.01) return;
    r.pitch = pitch;
    const len = 4.4, hl = f.hl, dy = this.deckY;
    const cy = dy - Math.sin(pitch) * len / 2 - 0.05, cz = hl + Math.cos(pitch) * len / 2 - 0.2;
    r.col.setTranslationWrtParent({ x: 0, y: cy, z: cz });
    r.col.setRotationWrtParent({ x: Math.sin(pitch / 2), y: 0, z: 0, w: Math.cos(pitch / 2) });
    r.mesh.position.set(0, cy, cz); r.mesh.rotation.set(pitch, 0, 0);
  }

  private makeSigns() {
    // One shared canvas (512x128: one 256px half per dock), one merged panel mesh,
    // and one merged vertex-colour frame mesh (posts + backs) sharing the ramp material.
    const cv = document.createElement('canvas'); cv.width = 512; cv.height = 128;
    const tex = new THREE.CanvasTexture(cv); tex.colorSpace = THREE.SRGBColorSpace;
    this.signCtx = cv.getContext('2d'); this.signTex = tex;
    const frames: THREE.BufferGeometry[] = [], panels: THREE.BufferGeometry[] = [];
    this.docks.forEach((d, half) => {
      if (half === 1) { this.signs.push(null); return; } // mainland jetty head: only the MARINE sign (makeMarineFront), no second timetable sign
      const fw = new THREE.Vector3(Math.sin(d.yaw), 0, Math.cos(d.yaw)); // towards the shore
      let at: THREE.Vector3 | null = null;
      for (const side of [5.5, -5.5, 8, -8]) {
        at = landSpot(this.game, d.p.x + fw.x * (this.ferry!.hl + 7) + fw.z * side, d.p.z + fw.z * (this.ferry!.hl + 7) - fw.x * side);
        if (at) break;
      }
      if (!at) { this.signs.push(null); return; }
      _e.set(0, Math.atan2(-fw.x, -fw.z), 0); _q.setFromEuler(_e); // panel faces the water
      const world = new THREE.Matrix4().compose(_p.set(at.x, at.y, at.z), _q, _s.set(1, 1, 1));
      frames.push(prep(new THREE.BoxGeometry(0.12, 2.6, 0.12), new THREE.Color(0x3a3c40)).translate(0, 1.3, 0).applyMatrix4(world));
      frames.push(prep(new THREE.BoxGeometry(2.5, 1.3, 0.06), new THREE.Color(0x1b2a33)).translate(0, 2.55, 0).applyMatrix4(world));
      const pg = new THREE.PlaneGeometry(2.4, 1.2);
      const uv = pg.attributes.uv as THREE.BufferAttribute;
      for (let k = 0; k < uv.count; k++) uv.setX(k, half * 0.5 + uv.getX(k) * 0.5);
      panels.push(pg.translate(0, 2.55, 0.08).applyMatrix4(world));
      this.signs.push({ last: '', half });
    });
    if (!frames.length) return;
    const fg = mergeGeometries(frames, false);
    if (fg) { const m = new THREE.Mesh(fg, this.vcMat); m.castShadow = false; this.game.gfx.scene.add(m); }
    const pg2 = mergeGeometries(panels, false);
    if (pg2) { const m = new THREE.Mesh(pg2, mats.basic({ map: tex, toneMapped: false })); this.game.gfx.scene.add(m); }
  }

  /** Rest front only: one MARINE sign + one 3 m ring (scale 1.5) on the dry jetty head of the quay pad
   *  (-602, 1772, ground y 1.7): 12 m clear of the FERRY ring at (-590, 1774) and 32 m from the KAYAK
   *  post at (-570, 1767), so each kit reads as its own front. The ferry, lane boats and buoys live
   *  in the water, never on the quay. */
  private makeMarineFront() {
    const spots: [number, number][] = [[-602, 1772], [-603, 1771], [-601, 1773], [-604, 1773], [-600, 1771]];
    for (const [x, z] of spots) {
      if (this.game.city.isWater(x, z)) continue;
      const y = this.game.city.heightAt(x, z);
      if (!Number.isFinite(y) || y <= waterLevelAt(x, z) + 0.05) continue;
      props.add(this.game.gfx.scene, 'sign', { x, y, z, text: 'MARINE', color: 0x2fb8c8 });
      inst.add('ring', { x, y: y + 0.06, z, scale: 1.5, color: 0x2fb8c8 });
      return;
    }
  }

  private drawSigns() {
    const c = this.signCtx, tex = this.signTex; if (!c || !tex) return;
    const g = this.game, cam = g.gfx.camera.position;
    const mm = (v: number) => `${Math.floor(v / 60)}:${String(Math.floor(v % 60)).padStart(2, '0')}`;
    let dirty = false;
    this.signs.forEach((sg, i) => {
      if (!sg) return;
      const dock = this.docks[i]; if (!dock) return;
      const d2 = (dock.p.x - cam.x) ** 2 + (dock.p.z - cam.z) ** 2; if (d2 > 300 * 300) return;
      const here = this.fs.st === 'dock' && this.fs.at === i;
      const nextIn = this.eta(i);
      const dest = i === 0 ? 'ISLA FORTUNA' : 'MAINLAND';
      const txt = `${here}|${Math.floor(nextIn)}`;
      if (txt === sg.last) return; sg.last = txt; dirty = true;
      const ox = sg.half * 256;
      c.fillStyle = '#0f2630'; c.fillRect(ox, 0, 256, 128);
      c.fillStyle = '#2fb8c8'; c.fillRect(ox, 0, 256, 26);
      c.fillStyle = '#04161c'; c.font = 'bold 18px sans-serif'; c.textAlign = 'center'; c.fillText('FORTUNA FERRY', ox + 128, 20);
      c.fillStyle = '#e8f4f6'; c.font = 'bold 22px sans-serif'; c.fillText(`to ${dest}`, ox + 128, 56);
      c.fillStyle = here ? '#7dff9a' : '#ffd45a'; c.font = 'bold 32px monospace'; c.fillText(here ? `BOARDING ${mm(nextIn)}` : mm(nextIn), ox + 128, 96);
      c.fillStyle = '#9ab'; c.font = '13px sans-serif';       c.fillText(here ? (IS_TOUCH ? 'walk on board  -  tap the CAR button' : 'walk on board  -  F to ride') : 'next departure', ox + 128, 118);
    });
    if (dirty) tex.needsUpdate = true;
  }

  /** carry the player (on foot or in a car) and up to two cars standing on the deck from the old pose to the new one */
  private carry(f: Boat, ox: number, oy: number, oz: number, oyaw: number, nx: number, ny: number, nz: number, nyaw: number, dt: number) {
    const g = this.game, p = g.player;
    const co = Math.cos(oyaw), so = Math.sin(oyaw), cn = Math.cos(nyaw), sn = Math.sin(nyaw);
    const hw = f.hw * 0.95, hl = f.hl * 0.95, dy = this.deckY;
    const move = (body: RAPIER.RigidBody): boolean => {
      const t = body.translation(), dx = t.x - ox, dz = t.z - oz;
      // local frame: +Z forward (sin,cos), +X = (cos,-sin)
      const lx = dx * co - dz * so, lz = dx * so + dz * co, ly = t.y - oy;
      if (Math.abs(lx) > hw || Math.abs(lz) > hl || ly < dy - 0.6 || ly > dy + 4) return false;
      body.setTranslation({ x: nx + lx * cn + lz * sn, y: t.y + (ny - oy), z: nz - lx * sn + lz * cn }, true);
      return true;
    };
    let cars = 0;
    for (const v of (g as any).vehicles ?? []) {
      if (cars >= 2) break;
      const body = v.body as RAPIER.RigidBody | undefined;
      if (body && move(body)) { cars++; const lv = body.linvel(); body.setLinvel({ x: (nx - ox) / dt, y: lv.y, z: (nz - oz) / dt }, true); const r = body.rotation(); _q.set(r.x, r.y, r.z, r.w); _e.setFromQuaternion(_q, 'YXZ'); _e.y += nyaw - oyaw; _q.setFromEuler(_e); body.setRotation({ x: _q.x, y: _q.y, z: _q.z, w: _q.w }, true); }
    }
    if (!p.vehicle && !(g as any).flying && move(p.body)) { const t = p.body.translation(); p.position.set(t.x, t.y - 0.9, t.z); p.facing += nyaw - oyaw; }
  }

  private nearDeck(f: Boat): boolean {
    const p = this.game.player, dx = p.position.x - f.position.x, dz = p.position.z - f.position.z, c = Math.cos(f.yaw), s = Math.sin(f.yaw);
    return Math.abs(dx * c - dz * s) < f.hw && Math.abs(dx * s + dz * c) < f.hl && p.position.y - f.position.y > 0.8;
  }

  private holdF = 0; private holdT = 0;
  private fade: HTMLDivElement | null = null;

  /** fade to black, jump to the start of the final approach, fade back */
  private skipCrossing(f: Boat) {
    const s = this.fs, r = this.route, n = r.length;
    if (s.st === 'dock' || s.wp === (s.dir > 0 ? n - 1 : 0)) return;
    if (!this.fade) { const d = document.createElement('div'); d.style.cssText = 'position:fixed;inset:0;background:#000;opacity:0;pointer-events:none;transition:opacity .35s;z-index:50'; document.body.appendChild(d); this.fade = d; }
    const fd = this.fade; fd.style.opacity = '1';
    setTimeout(() => {
      const o = f.body.translation(), oyaw = s.yaw, sp = r[s.dir > 0 ? n - 2 : 1], dock = r[s.dir > 0 ? n - 1 : 0];
      s.pos.set(sp.x, sp.y); s.yaw = Math.atan2(dock.x - sp.x, dock.y - sp.y); s.wp = s.dir > 0 ? n - 1 : 0; s.st = 'cruise'; s.v = 5;
      this.carry(f, o.x, o.y, o.z, oyaw, sp.x, o.y, sp.y, s.yaw, 1 / 60);
      fd.style.opacity = '0';
    }, 400);
  }

  private passengerUi(dt: number) {
    const g = this.game, f = this.ferry, inp = g.input;
    if (!f) return;
    this.drawSigns();
    const docked = this.fs.st === 'dock';
    const mm = (v: number) => `${Math.floor(v / 60)}:${String(Math.floor(v % 60)).padStart(2, '0')}`;
    if (this.nearDeck(f)) {
      const to = this.fs.dir > 0 ? 'Isla Fortuna' : 'the mainland';
      const left = Math.max(0, this.fs.depart - g.time);
      this.ui.setHud('ferry', `FORTUNA STAR · ${docked ? `departing in ${Math.ceil(left)} s` : `to ${to}`}`);
      this.ui.setPrompt('ferry', docked ? (left > 6 ? (IS_TOUCH ? 'tap the prompt — signal the captain' : `${keyHint('F', true)} — signal the captain`) : '') : (IS_TOUCH ? 'tap the prompt — skip crossing' : `${keyHint('T', true)} — skip crossing`));
      if (docked && left > 6) (g as any).interact?.offer({ id: 'ferry-signal', x: f.position.x, y: 1, z: f.position.z, r: 30, priority: 5, hold: 1, label: 'Signal the captain', act: () => { if (this.fs.st === 'dock' && Math.max(0, this.fs.depart - g.time) > 6) { this.fs.depart = g.time + 5; g.hud.toast('FORTUNA STAR', 'Captain: casting off in 5 s', 3); } } });
      if (!docked) (g as any).interact?.offer({ id: 'ferry-skip', x: f.position.x, y: 1, z: f.position.z, r: 30, priority: 5, hold: 1, label: 'Skip crossing', act: () => this.skipCrossing(f) });
      this.holdF = docked && inp.down('KeyF') ? this.holdF + dt : 0;
      this.holdT = !docked && inp.down('KeyT') ? this.holdT + dt : 0;
      if (this.holdF > 1 && left > 6) { this.holdF = 0; this.fs.depart = g.time + 5; g.hud.toast('FORTUNA STAR', 'Captain: casting off in 5 s', 3); }
      if (this.holdT > 1) { this.holdT = 0; this.skipCrossing(f); }
      return;
    }
    this.ui.setHud('ferry', '');
    const p = g.player, d = Math.hypot(f.position.x - p.position.x, f.position.z - p.position.z);
    if (docked && d < 30 && !(g as any).flying && !p.vehicle && !g.dead && Math.abs(f.position.y - p.position.y) < 5) {
      this.ui.setPrompt('ferry', `F — ride ferry to ${this.fs.dir > 0 ? 'Isla Fortuna' : 'the mainland'} (departs ${mm(Math.max(0, this.fs.depart - g.time))})`);
      if (inp.pressed('KeyF') && g.time - ((g as any).craftExitT ?? -9) > 0.4) {
        inp.consume('KeyF');
        const seat = f.local(0.5, this.deckY + 0.1, f.hl * 0.45, _p);
        p.body.setTranslation({ x: seat.x, y: seat.y + 1.0, z: seat.z }, true); p.position.copy(seat); p.velocity.set(0, 0, 0);
      }
    } else this.ui.setPrompt('ferry', '');
  }

  // ------------------------------------------------------------------ per-step hooks (called by Boats)
  /** physics step: ferry pilot */
  pre(dt: number) { this.ferryStep(dt); }

  /** per boat, after its input is set: harbour speed limit */
  pre1(b: Boat) {
    if (b.ferry || b.wreck || !b.driver || !inSlowZone(b.position.x, b.position.z)) return;
    const act = b === this.boats.active, sp = Math.abs(b.speed);
    if (sp > (act ? KNOT5 : KNOT5 * 1.15)) { if (b.input.throttle > 0) b.input.throttle = 0; b.input.boost = false; }
    else if (!act && b.input.throttle > 0.25) b.input.throttle = 0.25;
  }

  private moorDone = false;
  private rampSet = false;
  private fadeK = 1;
  private supVis = true;
  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    if ((cam.x - HARBOUR.x) ** 2 + (cam.z - HARBOUR.z) ** 2 > 300 * 300 && (!this.ferry || (cam.x - this.ferry.position.x) ** 2 + (cam.z - this.ferry.position.z) ** 2 > 300 * 300)) return;
    if (!this.moorDone) { this.moorDone = true; try { this.mooringBoats(); } catch (e) { console.warn('island moorings failed', e); } } // after Planes exist
    this.updateBuoys();
    this.passengerUi(dt);
    const fm = this.ferry?.model.group.userData?.ferry as { sup: THREE.Mesh; glass: THREE.Mesh; lights: THREE.Mesh } | undefined;
    if (fm) {
      const night = this.game.gfx.night, want = this.nearDeck(this.ferry!) ? 0.22 : 1;
      this.fadeK += (want - this.fadeK) * Math.min(1, 4 * dt);
      const sm = fm.sup.material as THREE.MeshStandardMaterial, gm = fm.glass.material as THREE.MeshStandardMaterial, lm = fm.lights.material as THREE.MeshBasicMaterial;
      sm.opacity = this.fadeK; gm.opacity = 0.9 * this.fadeK; gm.emissiveIntensity = night * 2.2; lm.color.setScalar(0.3 + 0.7 * night);
      const vis = this.fadeK > 0.03;
      if (vis !== this.supVis) { this.supVis = vis; fm.sup.visible = vis; }
    }
    const g = this.game, b = this.boats.active;
    this.warnT -= dt;
    if (b && inSlowZone(b.position.x, b.position.z)) {
      this.slowT = Math.abs(b.speed) > 6 ? this.slowT + dt : 0;
      if (this.slowT > 2 && this.warnT <= 0) { this.warnT = 10; g.hud.toast('5 KNOT ZONE', 'Harbour speed limit — ease off', 3); }
    } else this.slowT = 0;
  }

  /** HUD suffix for the active boat */
  zoneHud(b: Boat): string {
    return inSlowZone(b.position.x, b.position.z) ? `<br><span style="color:#ffd45a">HARBOUR · 5 KNOT ZONE</span>` : '';
  }
}
export { bestYaw };

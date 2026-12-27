/**
 * S395 — Tidewater Wonderland. A 120 x 120 m theme park on the north
 * outskirts centred (1050, -420), ground sampled from city.heightAt: a
 * 60 m coaster on a closed elliptical track, a 30 m drop tower, a log
 * flume into a splash pool and a 20 m carousel, plus a ticket gate, 6
 * food stalls, a parade plaza and 60 instanced visitors. E at the gate
 * (15 dollars) for a day ticket, E at a ride board to board; first ride
 * of each kind per in-game day pays 25-50 dollars. E at a stall: snack,
 * 8 dollars, +20 HP. Open 10:00-22:00. Kit = one merged mesh, visitors
 * and ride vehicles one InstancedMesh each, carousel one rotating mesh.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { mats } from '../render/Mats';
import { dressPeople, type Crowd } from '../render/PeopleKit';
import { carouselBase, carouselRoof, carouselTurning, horseBody, horseTack, paint } from './CarouselModel';

const CAR_DECK_R = 9.5, CAR_DECK_H = 0.5, CAR_HEIGHT = 4.6; // 19 m deck, like the old 20 m ride
const CAR_OUTER_RING = 7.5, CAR_OUTER = 12, CAR_INNER_RING = 4.8, CAR_INNER = 8;
const CAR_COATS = [0xffffff, 0xf0dcc0, 0xc9ccd2, 0xd9a878, 0xfff6e8, 0x8f6b52];

const CX = 1050, CZ = -420;
const GATE = { x: CX, z: CZ + 58 };
const COASTER = { x: CX - 48, z: CZ }; const DROP = { x: CX + 60, z: CZ - 40 };
const FLUME = { x: CX + 30, z: CZ + 25 }; const CAROUSEL = { x: CX - 50, z: CZ + 40 };
const STALLS: { x: number; z: number; c: number }[] = [
  { x: CX - 57, z: CZ - 30, c: 0xe23b2e }, { x: CX - 57, z: CZ - 10, c: 0x2fa84f }, { x: CX - 57, z: CZ + 12, c: 0xf2b705 },
  { x: CX + 57, z: CZ - 30, c: 0x2456d6 }, { x: CX + 57, z: CZ - 10, c: 0xff7a1a }, { x: CX + 57, z: CZ + 12, c: 0xb04fd9 },
];
const SHIRTS = [0xd94f2b, 0x2b6fd9, 0x2fa84f, 0xf2b705, 0xff7a1a, 0x26c6d9, 0xb04fd9, 0xe8e4da, 0xff5fa2, 0x3aa99a];
const FLUME_PTS: [number, number][] = [[CX + 8, CZ + 22], [CX + 28, CZ + 18], [CX + 48, CZ + 24], [CX + 62, CZ + 18], [CX + 70, CZ + 26]];
const RIDE_PAY = [50, 40, 35, 30]; // coaster, drop, flume, carousel

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count, c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  return g.setAttribute('color', new THREE.BufferAttribute(a, 3));
}
const flat = (g: THREE.BufferGeometry) => { const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n; };
function part(g: THREE.BufferGeometry, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0, hex = 0xffffff) {
  g.rotateX(rx); g.rotateY(ry); g.rotateZ(rz); g.translate(x, y, z); return tint(flat(g), hex);
}
/** Box running from (x0,y0,z0) to (x1,y1,z1): local X along the run, Y up-ish, Z across. */
function seg(x0: number, y0: number, z0: number, x1: number, y1: number, z1: number, h: number, w: number, hex: number) {
  const dx = x1 - x0, dy = y1 - y0, dz = z1 - z0, len = Math.hypot(dx, dy, dz) || 1;
  const xA = new THREE.Vector3(dx / len, dy / len, dz / len);
  const zA = new THREE.Vector3().crossVectors(xA, new THREE.Vector3(0, 1, 0));
  if (zA.lengthSq() < 1e-6) zA.set(0, 0, 1); else zA.normalize();
  const yA = new THREE.Vector3().crossVectors(zA, xA);
  const m = new THREE.Matrix4().makeBasis(xA, yA, zA).setPosition((x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2);
  const g = new THREE.BoxGeometry(Math.max(len, 0.1), h, w);
  g.applyMatrix4(m);
  return tint(flat(g), hex);
}
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const clamp01 = (v: number) => Math.min(1, Math.max(0, v));
const easeInOut = (t: number) => t * t * (3 - 2 * t);

export class ThemePark implements System {
  private folk: Crowd | null = null; // real people, see docs/COOKBOOK.md R25
  private group = new THREE.Group();
  private visitors!: THREE.InstancedMesh;
  private vehicles!: THREE.InstancedMesh;
  private carousel!: THREE.Group;
  private hint: HTMLDivElement; private hud: HTMLDivElement;
  private lastHint = ''; private lastHud = ''; private hudT = 0;
  private wasVisible = false; private announced = false;
  private ticketDay = -1; private day = 0; private lastTod = -1;
  private rode = new Set<number>();
  private snackCd = 0;
  private ride = -1; private rideT = 0; private rideDur = 1;
  private carTurn = 0; private carGeos: THREE.BufferGeometry[] = [];
  private carRings: { mesh: THREE.InstancedMesh; ring: number; count: number }[] = [];
  private visHome = new Float32Array(60 * 3); private visPhase = new Float32Array(60);
  private mat = new THREE.Matrix4(); private quat = new THREE.Quaternion();
  private euler = new THREE.Euler(); private pos = new THREE.Vector3(); private scl = new THREE.Vector3(1, 1, 1);
  private tmp = new THREE.Color();

  constructor(private game: Game) {
    (game as any).themePark = this;
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffe9c8;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center;white-space:nowrap';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'position:fixed;left:50%;bottom:132px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:20px;font-weight:700;letter-spacing:2px;color:#fff;background:rgba(10,14,26,.72);border:2px solid #ffd76a;border-radius:10px;padding:8px 16px;pointer-events:none;opacity:0;z-index:30;text-align:center;white-space:pre';
    (document.getElementById('ui') ?? document.body).appendChild(this.hud);
    const zones: { x: number; z: number }[] = [STALLS[0], STALLS[3], { x: CX, z: CZ }, COASTER, DROP, FLUME];
    for (let i = 0; i < 60; i++) {
      const z = zones[i % zones.length], r = 3 + (i % 5) * 2.2;
      this.visHome[i * 3] = z.x + Math.cos(i * 2.4) * r; this.visHome[i * 3 + 1] = z.z + Math.sin(i * 2.4) * r;
      this.visHome[i * 3 + 2] = 0.4 + (i % 6) * 0.28; this.visPhase[i] = i * 1.37;
    }
    this.buildKit(); this.buildVisitors(); this.buildVehicles(); this.buildCarousel();
    this.group.visible = false;
    game.gfx.scene.add(this.group);
  }

  debug() {
    return { active: this.ride >= 0 || this.open(), visible: this.group.visible, rides: 4, visitors: 60,
      riding: this.ride, ticket: this.ticketDay === this.day, open: this.open(), paid: this.rode.size };
  }
  private ground(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* flat */ }
    return 0;
  }
  private open(): boolean { const t = this.game.gfx.timeOfDay; return t >= 10 && t < 22; }
  private trackPoint(t: number): { x: number; y: number; z: number } {
    const a = Math.PI + t * Math.PI * 2;
    const x = CX + Math.cos(a) * 48, z = CZ + Math.sin(a) * 36;
    let h = 3 + 5.5 * Math.sin(a * 2 + 1.2) + 2.2 * Math.sin(a * 3);
    const d = Math.min(t, 1 - t) / 0.06; h = lerp(2.2, h, clamp01(d));
    return { x, y: this.ground(x, z) + Math.max(1.2, h), z };
  }
  private flumePoint(t: number): { x: number; y: number; z: number } {
    const segs = FLUME_PTS.length - 1, f = clamp01(t) * segs, i = Math.min(segs - 1, Math.floor(f)), u = f - i;
    const x = lerp(FLUME_PTS[i][0], FLUME_PTS[i + 1][0], u), z = lerp(FLUME_PTS[i][1], FLUME_PTS[i + 1][1], u);
    return { x, y: this.ground(x, z) + 0.75, z };
  }
  private dropHeight(t: number): number { // 14 s cycle: climb 8, hold 1, drop 3, rest 2
    const p = t % 14;
    if (p < 8) return easeInOut(p / 8) * 30;
    if (p < 9) return 30;
    if (p < 12) return 30 * (1 - (p - 9) / 3) ** 1.6;
    return 0;
  }
  private setHint(s: string) { if (s !== this.lastHint) { this.lastHint = s; this.hint.textContent = s; this.hint.style.opacity = s ? '1' : '0'; } }
  private setHud(s: string, show: boolean) { if (show && s !== this.lastHud) { this.lastHud = s; this.hud.textContent = s; } this.hud.style.opacity = show ? '1' : '0'; }

  private buildKit() {
    const parts: THREE.BufferGeometry[] = [], gy = this.ground(CX, CZ);
    for (let ix = -6; ix < 6; ix++) for (let iz = -6; iz < 6; iz++) {
      const x = CX + ix * 10 + 5, z = CZ + iz * 10 + 5;
      parts.push(part(new THREE.BoxGeometry(10.2, 0.3, 10.2), x, this.ground(x, z) - 0.05, z, 0, 0, 0, (ix + iz) % 2 ? 0x8a8f99 : 0x7d828c));
    }
    parts.push(part(new THREE.BoxGeometry(34, 0.34, 34), CX, gy + 0.08, CZ, 0, 0, 0, 0xc9a25e)); // parade plaza
    // Perimeter fence, gap at the south gate.
    for (let i = -5; i <= 5; i++) {
      const yN = this.ground(CX + i * 12, CZ - 59), yS = this.ground(CX + i * 12, CZ + 59);
      parts.push(part(new THREE.BoxGeometry(11.6, 1.1, 0.14), CX + i * 12, yN + 0.55, CZ - 59, 0, 0, 0, 0xd8d2c4));
      if (Math.abs(i) > 1) parts.push(part(new THREE.BoxGeometry(11.6, 1.1, 0.14), CX + i * 12, yS + 0.55, CZ + 59, 0, 0, 0, 0xd8d2c4));
      parts.push(part(new THREE.BoxGeometry(0.14, 1.1, 11.6), CX - 59, this.ground(CX - 59, CZ + i * 12) + 0.55, CZ + i * 12, 0, 0, 0, 0xd8d2c4));
      parts.push(part(new THREE.BoxGeometry(0.14, 1.1, 11.6), CX + 59, this.ground(CX + 59, CZ + i * 12) + 0.55, CZ + i * 12, 0, 0, 0, 0xd8d2c4));
    }
    // Gate arch + banner.
    const gg = this.ground(CX, GATE.z);
    for (const sx of [-5, 5]) parts.push(part(new THREE.CylinderGeometry(0.35, 0.4, 7, 8), CX + sx, gg + 3.5, GATE.z, 0, 0, 0, 0x2456d6));
    parts.push(part(new THREE.BoxGeometry(12.6, 1.5, 0.4), CX, gg + 6.6, GATE.z, 0, 0, 0, 0xffd76a));
    parts.push(part(new THREE.BoxGeometry(12.6, 0.5, 0.45), CX, gg + 5.75, GATE.z, 0, 0, 0, 0xe23b2e));
    parts.push(part(new THREE.BoxGeometry(3.4, 2.6, 0.3), CX - 3.4, gg + 1.3, GATE.z + 1.2, 0, 0, 0, 0x3aa99a));
    parts.push(part(new THREE.BoxGeometry(3.4, 2.6, 0.3), CX + 3.4, gg + 1.3, GATE.z + 1.2, 0, 0, 0, 0xe23b2e));
    // Coaster rails + supports.
    const N = 40, pts: { x: number; y: number; z: number }[] = [];
    for (let i = 0; i < N; i++) pts.push(this.trackPoint(i / N));
    for (let i = 0; i < N; i++) {
      const a = pts[i], b = pts[(i + 1) % N], dx = b.x - a.x, dz = b.z - a.z, L = Math.hypot(dx, dz);
      const ox = -dz / L * 0.7, oz = dx / L * 0.7;
      parts.push(seg(a.x + ox, a.y, a.z + oz, b.x + ox, b.y, b.z + oz, 0.16, 0.12, 0x555b66));
      parts.push(seg(a.x - ox, a.y, a.z - oz, b.x - ox, b.y, b.z - oz, 0.16, 0.12, 0x555b66));
      parts.push(seg(a.x, a.y - 0.35, a.z, b.x, b.y - 0.35, b.z, 0.18, 0.7, 0x8d8d92));
      if (i % 5 === 0) parts.push(part(new THREE.CylinderGeometry(0.22, 0.3, a.y - this.ground(a.x, a.z) + 0.4, 7), a.x, (this.ground(a.x, a.z) + a.y) / 2, a.z, 0, 0, 0, 0x6a6f7a));
    }
    // Station platform + board.
    parts.push(part(new THREE.BoxGeometry(14, 1, 6), COASTER.x, this.ground(COASTER.x, COASTER.z) + 0.5, COASTER.z + 6, 0, 0, 0, 0x6a6f7a));
    parts.push(part(new THREE.BoxGeometry(3, 2, 0.3), COASTER.x, this.ground(COASTER.x, COASTER.z) + 1.4, COASTER.z + 9, 0, 0, 0, 0xffd76a));
    // Drop tower: legs, top platform, counterweight.
    const dg = this.ground(DROP.x, DROP.z);
    for (const [lx, lz] of [[-4, -4], [4, -4], [-4, 4], [4, 4]] as const)
      parts.push(part(new THREE.CylinderGeometry(0.28, 0.34, 33, 8), DROP.x + lx, dg + 16.5, DROP.z + lz, 0, 0, 0, 0xe23b2e));
    parts.push(part(new THREE.BoxGeometry(11, 0.6, 11), DROP.x, dg + 32.4, DROP.z, 0, 0, 0, 0x2456d6));
    parts.push(part(new THREE.BoxGeometry(1.2, 5, 1.2), DROP.x + 7.5, dg + 28, DROP.z, 0, 0, 0, 0x8d8d92));
    parts.push(part(new THREE.BoxGeometry(3, 2, 0.3), DROP.x, dg + 1.4, DROP.z + 8, 0, 0, 0, 0xffd76a));
    // Flume channel + water + splash pool.
    for (let i = 0; i < FLUME_PTS.length - 1; i++) {
      const [x0, z0] = FLUME_PTS[i], [x1, z1] = FLUME_PTS[i + 1];
      parts.push(seg(x0, this.ground(x0, z0) + 0.45, z0, x1, this.ground(x1, z1) + 0.45, z1, 0.7, 2.4, 0x7a5230));
      parts.push(seg(x0, this.ground(x0, z0) + 0.62, z0, x1, this.ground(x1, z1) + 0.62, z1, 0.08, 2.1, 0x2fa8d9));
    }
    const px = FLUME_PTS[FLUME_PTS.length - 1][0], pz = FLUME_PTS[FLUME_PTS.length - 1][1];
    parts.push(part(new THREE.BoxGeometry(12, 0.7, 12), px + 4, this.ground(px, pz) + 0.3, pz, 0, 0, 0, 0x7a5230));
    parts.push(part(new THREE.BoxGeometry(10.4, 0.1, 10.4), px + 4, this.ground(px, pz) + 0.68, pz, 0, 0, 0, 0x2fa8d9));
    parts.push(part(new THREE.BoxGeometry(3, 2, 0.3), FLUME.x, this.ground(FLUME.x, FLUME.z) + 1.4, FLUME.z + 6, 0, 0, 0, 0xffd76a));
    // Stalls: counter, slanted canopy, poles, sign.
    for (const s of STALLS) {
      const y = this.ground(s.x, s.z);
      parts.push(part(new THREE.BoxGeometry(7, 1.1, 2.2), s.x, y + 0.55, s.z, 0, 0, 0, 0xd8d2c4));
      parts.push(part(new THREE.BoxGeometry(7.6, 0.15, 3.4), s.x, y + 2.9, s.z, 0.18, 0, 0, s.c));
      parts.push(part(new THREE.BoxGeometry(7.6, 0.7, 0.25), s.x, y + 2.3, s.z - 1.5, 0, 0, 0, 0xffffff));
      for (const pxo of [-3.4, 3.4]) parts.push(part(new THREE.CylinderGeometry(0.09, 0.09, 3, 6), s.x + pxo, y + 1.5, s.z - 1.4, 0, 0, 0, 0x333845));
    }
    // String-light poles + bulbs across the plaza.
    for (const [lx, lz] of [[CX - 14, CZ - 14], [CX + 14, CZ - 14], [CX - 14, CZ + 14], [CX + 14, CZ + 14]] as const) {
      parts.push(part(new THREE.CylinderGeometry(0.1, 0.12, 6.5, 6), lx, this.ground(lx, lz) + 3.25, lz, 0, 0, 0, 0x333845));
      for (let k = 0; k < 5; k++) {
        const u = k / 4, x = lerp(lx, CX + (lx < CX ? 14 : -14), u), z = lz;
        parts.push(part(new THREE.BoxGeometry(0.22, 0.22, 0.22), x, this.ground(x, z) + 6.2 - Math.sin(u * Math.PI) * 0.8, z, 0, 0, 0, 0xffe08a));
      }
    }
    const kit = new THREE.Mesh(mergeGeometries(parts, false)!, mats.std({ vertexColors: true, roughness: 0.85, metalness: 0.12 }));
    kit.name = 'themepark-kit'; kit.castShadow = false;
    this.group.add(kit);
  }

  private personGeometry(): THREE.BufferGeometry {
    const parts: THREE.BufferGeometry[] = [];
    parts.push(part(new THREE.BoxGeometry(0.44, 0.66, 0.28), 0, 1.08, 0, 0, 0, 0, 0xffffff));
    parts.push(part(new THREE.SphereGeometry(0.16, 10, 8), 0, 1.58, 0, 0, 0, 0, 0xc98f6b));
    parts.push(part(new THREE.BoxGeometry(0.11, 0.52, 0.11), -0.29, 1.08, 0, 0, 0, 0, 0x2b3a55));
    parts.push(part(new THREE.BoxGeometry(0.11, 0.52, 0.11), 0.29, 1.08, 0, 0, 0, 0, 0x2b3a55));
    parts.push(part(new THREE.BoxGeometry(0.12, 0.58, 0.12), -0.14, 0.44, 0, 0, 0, 0, 0x222222));
    parts.push(part(new THREE.BoxGeometry(0.12, 0.58, 0.12), 0.14, 0.44, 0, 0, 0, 0, 0x222222));
    return mergeGeometries(parts, false)!;
  }
  private buildVisitors() {
    this.visitors = new THREE.InstancedMesh(this.personGeometry(), mats.std({ vertexColors: true, roughness: 0.85 }), 60);
    this.visitors.name = 'themepark-visitors'; this.visitors.frustumCulled = false;
    this.visitors.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    for (let i = 0; i < 60; i++) this.visitors.setColorAt(i, this.tmp.setHex(SHIRTS[i % SHIRTS.length]));
    if (this.visitors.instanceColor) this.visitors.instanceColor.needsUpdate = true;
    this.group.add(this.visitors);
    this.folk = dressPeople(this.visitors, 'casual', { trial: true, owner: this.visitors });
  }
  private buildVehicles() {
    const parts: THREE.BufferGeometry[] = [];
    parts.push(part(new THREE.BoxGeometry(3.2, 0.7, 1.4), 0, 0.35, 0, 0, 0, 0, 0xe23b2e));
    parts.push(part(new THREE.BoxGeometry(3.2, 0.6, 1.3), 0, 1.05, 0, 0, 0, 0, 0x2456d6));
    const car = mergeGeometries(parts, false)!;
    const dropParts: THREE.BufferGeometry[] = [];
    dropParts.push(part(new THREE.CylinderGeometry(1.7, 1.7, 0.5, 12), 0, 0.25, 0, 0, 0, 0, 0xf2b705));
    dropParts.push(part(new THREE.CylinderGeometry(0.25, 0.25, 2.2, 8), 0, 1.4, 0, 0, 0, 0, 0x333845));
    const drop = mergeGeometries(dropParts, false)!;
    const logParts: THREE.BufferGeometry[] = [part(new THREE.CylinderGeometry(0.45, 0.45, 2.6, 10), 0, 0, 0, Math.PI / 2, 0, 0, 0x8a6a3a)];
    const log = mergeGeometries(logParts, false)!;
    // One InstancedMesh holds one shape, so coaster cars, drop gondola and
    // flume log are three small instanced draws.
    this.vehicles = new THREE.InstancedMesh(car, mats.std({ vertexColors: true, roughness: 0.6, metalness: 0.2 }), 4);
    this.vehicles.name = 'themepark-coaster'; this.vehicles.frustumCulled = false;
    this.vehicles.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.group.add(this.vehicles);
    const dMesh = new THREE.InstancedMesh(drop, mats.std({ vertexColors: true, roughness: 0.6, metalness: 0.2 }), 1);
    dMesh.name = 'themepark-drop'; dMesh.frustumCulled = false; this.group.add(dMesh); this.dropMesh = dMesh;
    const lMesh = new THREE.InstancedMesh(log, mats.std({ vertexColors: true, roughness: 0.8 }), 1);
    lMesh.name = 'themepark-flume'; lMesh.frustumCulled = false; this.group.add(lMesh); this.flumeMesh = lMesh;
  }
  private dropMesh!: THREE.InstancedMesh; private flumeMesh!: THREE.InstancedMesh;
  private mergeCar(list: THREE.BufferGeometry[]): THREE.BufferGeometry | null {
    const g = mergeGeometries(list, false);
    list.forEach((x) => x.dispose());
    if (g) this.carGeos.push(g);
    return g;
  }
  private buildCarousel() {
    const y = this.ground(CAROUSEL.x, CAROUSEL.z);
    const carMat = mats.std({ vertexColors: true, roughness: 0.6 });
    // Static: platform base + striped tent roof (merged into one draw).
    const statik: THREE.BufferGeometry[] = [];
    for (const g of carouselBase(CAR_DECK_R, CAR_DECK_H)) { g.translate(CAROUSEL.x, y, CAROUSEL.z); statik.push(g); }
    for (const g of carouselRoof(CAR_DECK_R + 1.1, 3.2)) { g.translate(CAROUSEL.x, y + CAR_DECK_H + CAR_HEIGHT + 0.05, CAROUSEL.z); statik.push(g); }
    const sg = this.mergeCar(statik);
    if (sg) { const m = new THREE.Mesh(sg, carMat); m.castShadow = false; m.receiveShadow = true; m.matrixAutoUpdate = false; m.updateMatrix(); this.group.add(m); }
    // Turning deck + mirror drum: outer poles come with carouselTurning; add the inner ring's poles by hand.
    const deckParts = carouselTurning(CAR_DECK_R, CAR_OUTER_RING, CAR_OUTER, CAR_HEIGHT);
    for (let i = 0; i < CAR_INNER; i++) {
      const a = i / CAR_INNER * Math.PI * 2, x = Math.sin(a) * CAR_INNER_RING, z = Math.cos(a) * CAR_INNER_RING;
      const pole = new THREE.CylinderGeometry(0.026, 0.026, CAR_HEIGHT - 0.1, 8); pole.translate(x, 0.1 + (CAR_HEIGHT - 0.1) / 2, z); deckParts.push(paint(pole, 0xe0aa3c));
      const cup = new THREE.CylinderGeometry(0.06, 0.09, 0.1, 10); cup.translate(x, 0.2, z); deckParts.push(paint(cup, 0xe0aa3c));
    }
    this.carousel = new THREE.Group();
    this.carousel.name = 'themepark-carousel';
    this.carousel.position.set(CAROUSEL.x, y + CAR_DECK_H, CAROUSEL.z);
    const dg = this.mergeCar(deckParts);
    if (dg) { const m = new THREE.Mesh(dg, carMat); m.castShadow = false; m.receiveShadow = true; m.userData.noBatch = true; this.carousel.add(m); }
    // One merged horse (body + tack) geometry shared by both rings; each ring is one InstancedMesh.
    const hg = this.mergeCar([...horseBody(), ...horseTack()]);
    if (hg) {
      for (const [ring, count] of [[CAR_OUTER_RING, CAR_OUTER], [CAR_INNER_RING, CAR_INNER]] as const) {
        const mesh = new THREE.InstancedMesh(hg, carMat, count);
        mesh.name = 'themepark-horses'; mesh.castShadow = true; mesh.receiveShadow = true; mesh.userData.noBatch = true;
        mesh.frustumCulled = false; mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
        for (let i = 0; i < count; i++) mesh.setColorAt(i, this.tmp.setHex(CAR_COATS[i % CAR_COATS.length]));
        if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
        this.carousel.add(mesh);
        this.carRings.push({ mesh, ring, count });
      }
    }
    this.group.add(this.carousel);
    this.updateCarousel(0, 0);
  }
  /** Turn the whole carousel as one group; every horse bobs up and down on its pole. */
  private updateCarousel(dt: number, speed: number) {
    this.carTurn = (this.carTurn + speed * dt) % (Math.PI * 2);
    this.carousel.rotation.y = this.carTurn;
    for (const r of this.carRings) {
      for (let i = 0; i < r.count; i++) {
        const a = i / r.count * Math.PI * 2, w = this.carTurn * 3 + i * 2.2 + (r.ring === CAR_OUTER_RING ? 0 : 1.3);
        this.euler.set(Math.cos(w) * -0.07, a + Math.PI / 2, 0, 'YXZ'); this.quat.setFromEuler(this.euler);
        this.pos.set(Math.sin(a) * r.ring, 1.36 + Math.sin(w) * 0.24, Math.cos(a) * r.ring);
        this.scl.setScalar(1.25);
        this.mat.compose(this.pos, this.quat, this.scl);
        r.mesh.setMatrixAt(i, this.mat);
      }
      r.mesh.instanceMatrix.needsUpdate = true;
    }
  }

  private placeVehicles(t: number) {
    for (let i = 0; i < 4; i++) {
      const p = this.trackPoint(((t / 60 + i * 0.09) % 1 + 1) % 1), n = this.trackPoint(((t / 60 + i * 0.09 + 0.01) % 1 + 1) % 1);
      this.euler.set(0, -Math.atan2(n.z - p.z, n.x - p.x), 0); this.quat.setFromEuler(this.euler);
      this.pos.set(p.x, p.y + 0.1, p.z); this.scl.set(1, 1, 1);
      this.mat.compose(this.pos, this.quat, this.scl); this.vehicles.setMatrixAt(i, this.mat);
    }
    this.vehicles.instanceMatrix.needsUpdate = true;
    this.pos.set(DROP.x, this.ground(DROP.x, DROP.z) + this.dropHeight(t) + 0.6, DROP.z);
    this.quat.identity(); this.mat.compose(this.pos, this.quat, this.scl); this.dropMesh.setMatrixAt(0, this.mat);
    this.dropMesh.instanceMatrix.needsUpdate = true;
    const f = this.flumePoint((t % 40) / 40);
    this.pos.set(f.x, f.y + 0.1, f.z); this.mat.compose(this.pos, this.quat, this.scl); this.flumeMesh.setMatrixAt(0, this.mat);
    this.flumeMesh.instanceMatrix.needsUpdate = true;
  }
  private updateVisitors(t: number, dt: number) {
    void dt;
    for (let i = 0; i < 60; i++) {
      const r = this.visHome[i * 3 + 2], ph = this.visPhase[i];
      const x = this.visHome[i * 3] + Math.cos(t * 0.35 + ph) * r * 0.7;
      const z = this.visHome[i * 3 + 1] + Math.sin(t * 0.42 + ph) * r * 0.7;
      this.euler.set(0, Math.sin(t * 0.3 + ph) * 1.4 + ph, 0); this.quat.setFromEuler(this.euler);
      this.pos.set(x, this.ground(x, z) + Math.abs(Math.sin(t * 2.1 + ph)) * 0.05, z);
      this.mat.compose(this.pos, this.quat, this.scl); this.visitors.setMatrixAt(i, this.mat);
    }
    this.visitors.instanceMatrix.needsUpdate = true;
  }

  private startRide(kind: number) {
    const g = this.game, p = g.player;
    if (this.ticketDay !== this.day) { g.bus.emit('toast', { big: 'NO TICKET', small: 'Buy a 15 dollar day ticket at the gate first' }); return; }
    this.ride = kind; this.rideT = 0;
    this.rideDur = kind === 0 ? 60 : kind === 1 ? 14 : kind === 2 ? 40 : 30;
    p.frozen = true; p.velocity.set(0, 0, 0);
    const board = kind === 0 ? COASTER : kind === 1 ? DROP : kind === 2 ? FLUME : CAROUSEL;
    p.teleport(new THREE.Vector3(board.x, this.ground(board.x, board.z) + 0.2, board.z));
    g.bus.emit('toast', { big: ['COASTER!', 'DROP TOWER!', 'LOG FLUME!', 'CAROUSEL!'][kind],
      small: kind === 0 ? '60 second lap — hold on!' : kind === 1 ? 'Up 30 m, then gone in 3 seconds' : kind === 2 ? '40 second flume run' : 'One slow spin round' });
  }
  private endRide(pay: boolean) {
    const g = this.game, p = g.player, kind = this.ride;
    this.ride = -1; this.hud.style.opacity = '0';
    p.frozen = false; p.velocity.set(0, 0, 0);
    const board = kind === 0 ? COASTER : kind === 1 ? DROP : kind === 2 ? FLUME : CAROUSEL;
    p.teleport(new THREE.Vector3(board.x, this.ground(board.x, board.z) + 0.1, board.z));
    if (pay && !this.rode.has(kind)) {
      this.rode.add(kind); const amt = RIDE_PAY[kind];
      g.bus.emit('cash', { amount: amt, reason: 'Theme park ride' });
      g.bus.emit('toast', { big: 'RIDE COMPLETE!', small: `First ride today +${amt} dollars` });
    } else g.bus.emit('toast', { big: 'RIDE OVER', small: pay ? 'Already rode this one today — no bonus' : 'Ride cut short' });
  }
  private updateRide(dt: number) {
    const g = this.game, p = g.player;
    if (p.vehicle || p.health <= 0 || g.dead) { this.endRide(false); return; }
    this.rideT += dt;
    if (g.input.pressed('KeyE')) { this.endRide(false); return; }
    if (this.rideT >= this.rideDur) { this.endRide(true); return; }
    if (this.ride === 0) {
      const t = (this.rideT / 60 + 0.05) % 1, a = this.trackPoint(t), b = this.trackPoint((t + 0.01) % 1);
      p.teleport(new THREE.Vector3(a.x, a.y + 1.4, a.z)); p.facing = Math.atan2(b.x - a.x, b.z - a.z);
      this.setHud(`COASTER  ${Math.round((this.rideT / 60) * 100)}%  ·  ${this.rideT.toFixed(0)} / 60 s\nPress E to get off early`, true);
    } else if (this.ride === 1) {
      const h = this.dropHeight(this.rideT);
      p.teleport(new THREE.Vector3(DROP.x, this.ground(DROP.x, DROP.z) + h + 1.4, DROP.z)); p.facing = 0;
      this.setHud(`DROP TOWER  ${Math.round(h)} m  ·  ${Math.ceil(14 - this.rideT)} s`, true);
    } else if (this.ride === 2) {
      const f = this.flumePoint(this.rideT / 40);
      p.teleport(new THREE.Vector3(f.x, f.y + 0.7, f.z)); p.facing = 0;
      this.setHud(`LOG FLUME  ${Math.round((this.rideT / 40) * 100)}%  ·  ${this.rideT.toFixed(0)} / 40 s`, true);
    } else {
      // Ride outer horse 0: same angle, bob and saddle height as updateCarousel.
      const a = this.carTurn;
      p.teleport(new THREE.Vector3(CAROUSEL.x + Math.sin(a) * CAR_OUTER_RING, this.carousel.position.y + 1.36 + Math.sin(a * 3) * 0.24 + 0.35, CAROUSEL.z + Math.cos(a) * CAR_OUTER_RING));
      p.facing = a + Math.PI / 2; this.setHud(`CAROUSEL  ·  ${this.rideT.toFixed(0)} / 30 s`, true);
    }
    this.hudT -= dt; void this.hudT;
  }

  update(dt: number) {
    if (dt <= 0) return;
    const g = this.game, p = g.player, tod = g.gfx.timeOfDay;
    if (tod < this.lastTod) { this.day++; this.rode.clear(); }
    this.lastTod = tod;
    const near = Math.hypot(p.position.x - CX, p.position.z - CZ) <= 600;
    if (this.wasVisible !== near) { this.wasVisible = near; this.group.visible = near; if (!near) this.setHint(''); }
    if (near && !this.announced) { this.announced = true; g.bus.emit('toast', { big: 'TIDEWATER WONDERLAND', small: 'Gate ticket 15 dollars — 4 rides, stalls and a plaza' }); }
    const open = this.open();
    if (near) {
      this.placeVehicles(g.time);
      this.updateCarousel(dt, open ? 0.35 : 0.05);
      this.visitors.visible = open;
      if (open) this.updateVisitors(g.time, dt);
      if (g.frameBlips) {
        g.frameBlips.push({ x: GATE.x, z: GATE.z, color: '#ffd76a', size: 1.5 },
          { x: COASTER.x, z: COASTER.z, color: '#ff5fa2', size: 1.2 }, { x: DROP.x, z: DROP.z, color: '#ff5fa2', size: 1.2 });
      }
    } else { this.visitors.visible = false; this.carTurn = (this.carTurn + dt * 0.05) % (Math.PI * 2); this.carousel.rotation.y = this.carTurn; }
    if (this.ride >= 0) { this.updateRide(dt); return; }
    this.snackCd = Math.max(0, this.snackCd - dt);
    if (!near || !open || p.vehicle || g.dead) { this.setHint(''); return; }
    const dGate = Math.hypot(p.position.x - GATE.x, p.position.z - GATE.z);
    if (dGate < 4) {
      this.setHint(this.ticketDay === this.day ? 'TICKET VALID TODAY — ride away!' : 'E — Day ticket (15 dollars)');
      if (g.input.pressed('KeyE') && this.ticketDay !== this.day) {
        if (p.cash >= 15) { g.bus.emit('cash', { amount: -15, reason: 'Wonderland ticket' }); this.ticketDay = this.day; g.bus.emit('toast', { big: 'TICKET!', small: 'All 4 rides unlocked today' }); }
        else g.bus.emit('toast', { big: 'NEED 15 DOLLARS', small: 'Day ticket costs 15 dollars' });
      }
      return;
    }
    const boards: [number, { x: number; z: number }][] = [[0, COASTER], [1, DROP], [2, FLUME], [3, CAROUSEL]];
    for (const [kind, b] of boards) {
      if (Math.hypot(p.position.x - b.x, p.position.z - b.z) < 4) {
        this.setHint(`E — ${['Coaster', 'Drop tower', 'Log flume', 'Carousel'][kind]} ride${this.ticketDay === this.day ? '' : ' (ticket needed)'}`);
        if (g.input.pressed('KeyE')) this.startRide(kind);
        return;
      }
    }
    for (const s of STALLS) {
      if (Math.hypot(p.position.x - s.x, p.position.z - s.z) < 3.5) {
        this.setHint(this.snackCd > 0 ? `Stall — cooling off (${Math.ceil(this.snackCd)} s)` : 'E — Snack (8 dollars, +20 HP)');
        if (g.input.pressed('KeyE') && this.snackCd <= 0) {
          if (p.cash >= 8) { g.bus.emit('cash', { amount: -8, reason: 'Wonderland snack' }); p.health = Math.min(100, p.health + 20); this.snackCd = 30; g.bus.emit('toast', { big: 'SNACK TIME', small: 'Fairground favourites, +20 HP' }); }
          else g.bus.emit('toast', { big: 'NEED 8 DOLLARS', small: 'Snack costs 8 dollars' });
        }
        return;
      }
    }
    this.setHint('');
  }
  dispose() {
    this.folk?.dispose(); this.folk = null;
    this.game.gfx.scene.remove(this.group);
    for (const g of this.carGeos) g.dispose();
    this.carGeos.length = 0; this.carRings.length = 0;
    this.hint?.remove(); this.hud?.remove();
    delete (this.game as any).themePark;
  }
}

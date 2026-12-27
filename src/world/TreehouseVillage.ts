/**
 * S181 - The Treehouse Village. Six walk-in treehouses in Central Park
 * (block centre (-41, 41), fallback), each 3-4 m up a mature tree on a rope
 * ladder, joined by plank bridges and a ropeway over a hammock clearing with
 * a campfire ring. Press E at a ladder to climb (2 s, player frozen);
 * press E at the post box for a 5-minute parcel run - deliver 5 marked
 * parcels to porches in order (hold E 2 s each) for 120-250 dollars.
 * Sprinting near the ropeway scares a resident and loses that parcel.
 * Press E at the campfire 18:00-21:00 for a 5 dollar hot drink (+20 HP).
 * Perf: one merged kit mesh, one residents InstancedMesh, one parcels
 * InstancedMesh, one pooled fire PointLight. Skipped beyond 600 m.
 */
import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { mats } from '../render/Mats';
import { globalUniforms } from '../render/Gfx';

const CX = -41, CZ = 41, MAX_DIST = 600;
const N_HOUSES = 6, N_RES = 12, N_PARCELS = 5;
const RUN_SECS = 300, HOLD_SECS = 2, CLIMB_SECS = 2, DRINK_COST = 5;
const POST = { x: CX + 2, z: CZ + 9 };
const FIRE = { x: CX - 17.5, z: CZ + 6.5 };
/** the bank (RoomBank.ts) fills the middle of the clearing: half its size with room to walk round it */
const BANK_X = 9.2, BANK_Z = 7.2;
/** out of the bank by the nearest side */
function clearBank<T extends { x: number; z: number }>(q: T): T {
  const dx = q.x - CX, dz = q.z - CZ, ox = BANK_X - Math.abs(dx), oz = BANK_Z - Math.abs(dz);
  if (ox > 0 && oz > 0) { if (ox < oz) q.x += (dx < 0 ? -1 : 1) * ox; else q.z += (dz < 0 ? -1 : 1) * oz; }
  return q;
}

function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function paint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv');
  const c = new THREE.Color(hex), a = new Float32Array(n.attributes.position.count * 3);
  for (let i = 0; i < n.attributes.position.count; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  n.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return n;
}
function box(x: number, y: number, z: number, sx: number, sy: number, sz: number, hex: number, ry = 0): THREE.BufferGeometry {
  const g = new THREE.BoxGeometry(sx, sy, sz); if (ry) g.rotateY(ry); g.translate(x, y, z); return paint(g, hex);
}
function cyl(x: number, y: number, z: number, r0: number, r1: number, h: number, hex: number, seg = 8): THREE.BufferGeometry {
  return paint(new THREE.CylinderGeometry(r0, r1, h, seg).translate(x, y, z), hex);
}
function plankBetween(ax: number, ay: number, az: number, bx: number, by: number, bz: number, w: number, hex: number): THREE.BufferGeometry {
  const len = Math.hypot(bx - ax, by - ay, bz - az);
  const g = new THREE.BoxGeometry(w, 0.09, len);
  g.rotateY(Math.atan2(bx - ax, bz - az));
  g.rotateX(-Math.atan2(by - ay, Math.hypot(bx - ax, bz - az)));
  g.translate((ax + bx) / 2, (ay + by) / 2, (az + bz) / 2);
  return paint(g, hex);
}
function ropeBetween(ax: number, ay: number, az: number, bx: number, by: number, bz: number, sag: number, hex: number): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  for (let s = 0; s < 3; s++) {
    const t0 = s / 3, t1 = (s + 1) / 3;
    const x0 = ax + (bx - ax) * t0, z0 = az + (bz - az) * t0, y0 = ay + (by - ay) * t0 - Math.sin(t0 * Math.PI) * sag;
    const x1 = ax + (bx - ax) * t1, z1 = az + (bz - az) * t1, y1 = ay + (by - ay) * t1 - Math.sin(t1 * Math.PI) * sag;
    const len = Math.hypot(x1 - x0, y1 - y0, z1 - z0);
    const g = new THREE.BoxGeometry(0.05, 0.05, len);
    g.rotateY(Math.atan2(x1 - x0, z1 - z0)); g.rotateX(-Math.atan2(y1 - y0, Math.hypot(x1 - x0, z1 - z0)));
    g.translate((x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2); parts.push(paint(g, hex));
  }
  return mergeGeometries(parts, false)!;
}

interface House { x: number; z: number; y: number; yaw: number; ladderX: number; ladderZ: number; porchX: number; porchZ: number; swing: boolean; nest: boolean; }

export class TreehouseVillage implements System {
  private kit!: THREE.Mesh;
  private residents!: THREE.InstancedMesh;
  private parcels!: THREE.InstancedMesh;
  private fire = new THREE.PointLight(0xff9a3d, 0, 26, 1.8);
  private hint: HTMLDivElement;
  private gy = 0.18;
  private houses: House[] = [];
  private rx = new Float32Array(N_RES); private rz = new Float32Array(N_RES);
  private wpi = new Uint8Array(N_RES); private swingPh = new Float32Array(N_RES);
  private home: { x: number; z: number; swing: boolean }[] = [];
  private running = false; private pIdx = 0; private pDone = 0; private pLost = new Uint8Array(N_PARCELS);
  private hold = 0; private left = 0; private drinkUntil = 0;
  private climbing = -1; private climbT = 0; private climbFrom = new THREE.Vector3(); private climbTo = new THREE.Vector3();
  private prevX = 0; private prevZ = 0; private prevD = Infinity;
  private mat = new THREE.Matrix4(); private quat = new THREE.Quaternion();
  private euler = new THREE.Euler(); private pos = new THREE.Vector3(); private scl = new THREE.Vector3(1, 1, 1);
  private tmp = new THREE.Color();

  constructor(private game: Game) {
    (game as any).treehouses = this;
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffe9b8;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center;white-space:pre-line';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    try { const y = this.game.city.heightAt(CX, CZ); if (Number.isFinite(y)) this.gy = y; } catch { /* flat fallback */ }
    this.buildHouses();
    this.buildKit();
    this.buildResidents();
    this.buildParcels();
    this.fire.position.set(FIRE.x, this.gy + 1.1, FIRE.z);
    this.game.gfx.scene.add(this.kit, this.residents, this.parcels, this.fire);
    this.addColliders();
  }

  debug() {
    const tod = this.game.gfx.timeOfDay;
    return { active: this.running, visible: this.residents.visible, houses: N_HOUSES, parcels: this.pDone, climbing: this.climbing, running: this.running, parcelIdx: this.pIdx, tod: +tod.toFixed(2) };
  }

  private dist2(x: number, z: number) { return Math.hypot(this.game.player.position.x - x, this.game.player.position.z - z); }

  private buildHouses() {
    const rng = mulberry32(181181);
    for (let i = 0; i < N_HOUSES; i++) {
      const a = (i / N_HOUSES) * Math.PI * 2 + 0.35;
      const r = 16 + rng() * 3;
      const x = CX + Math.cos(a) * r, z = CZ + Math.sin(a) * r;
      const y = this.gy + 3.3 + rng() * 0.9;
      // Ladder on the inward side, porch facing the clearing centre.
      const lx = x - Math.cos(a) * 2.6, lz = z - Math.sin(a) * 2.6;
      this.houses.push({ x, z, y, yaw: Math.atan2(-Math.cos(a), -Math.sin(a)), ladderX: lx, ladderZ: lz, porchX: x - Math.cos(a) * 1.6, porchZ: z - Math.sin(a) * 1.6, swing: i === 1 || i === 4, nest: i === 0 });
    }
    // Resident homes: 2 swingers, 2 at the fire, rest wander waypoints around the clearing.
    const rng2 = mulberry32(1817);
    for (let i = 0; i < N_RES; i++) {
      if (i < 2) { const h = this.houses[i === 0 ? 1 : 4]; this.home.push({ x: h.x + Math.cos(h.yaw) * 3.4, z: h.z + Math.sin(h.yaw) * 3.4, swing: true }); }
      else if (i < 4) this.home.push({ x: FIRE.x + (i - 2) * 2.2 - 1, z: FIRE.z + 2.2, swing: false });
      else this.home.push({ ...clearBank({ x: CX + (rng2() * 2 - 1) * 13, z: CZ + (rng2() * 2 - 1) * 13 }), swing: false });
    }
  }

  private buildKit() {
    const parts: THREE.BufferGeometry[] = [];
    const BARK = 0x6b4a2c, WOOD = 0x8a683c, WOOD2 = 0xa08050, ROOF = 0x7a4a30, LEAF = 0x3c5c2e, LEAF2 = 0x4a6e35, ROPE = 0x9a8a66, RED = 0xb04030, TEAL = 0x2e7a7a;
    for (const h of this.houses) {
      // Mature tree: trunk + canopy lobes.
      parts.push(cyl(h.x, this.gy + h.y * 0.55, h.z, 0.55, 0.85, h.y * 1.1, BARK, 10));
      parts.push(cyl(h.x + 0.4, this.gy + h.y + 1.6, h.z - 0.3, 0.18, 0.3, 2.4, BARK, 7));
      for (let k = 0; k < 5; k++) {
        const a = (k / 5) * Math.PI * 2 + h.yaw;
        const g = new THREE.SphereGeometry(2.6 - (k % 2) * 0.5, 12, 9);
        g.scale(1, 0.75, 1); g.translate(h.x + Math.cos(a) * 1.8, this.gy + h.y + 2.3 + (k % 3) * 0.5, h.z + Math.sin(a) * 1.8);
        parts.push(paint(g, k % 2 ? LEAF : LEAF2));
      }
      // Platform deck.
      parts.push(box(h.x, h.y - 0.07, h.z, 4.6, 0.14, 4.2, WOOD, h.yaw));
      for (const sx of [-1, 1]) for (const sz of [-1, 1]) parts.push(box(h.x + sx * 2.1, h.y - 0.45, h.z + sz * 1.9, 0.3, 0.9, 0.3, WOOD2, h.yaw));
      // Walls (back + sides, front porch open), roof, door leaf ajar.
      const fx = Math.cos(h.yaw), fz = Math.sin(h.yaw); // facing ~ centre
      const bx = h.x - fx * 1.85, bz = h.z - fz * 1.85;
      parts.push(box(bx, h.y + 1.15, bz, 4.4, 2.3, 0.14, WOOD2, h.yaw));
      for (const s of [-1, 1]) parts.push(box(h.x + fz * s * 2.05, h.y + 1.15, h.z - fx * s * 2.05, 0.14, 2.3, 4.2, WOOD2, h.yaw));
      const roof = new THREE.BoxGeometry(5.4, 0.14, 4.9); roof.rotateY(h.yaw); roof.rotateX(0.32); roof.translate(h.x, h.y + 2.75, h.z);
      parts.push(paint(roof, ROOF));
      parts.push(box(h.x + fx * 1.9, h.y + 1.05, h.z + fz * 1.9, 0.9, 2.1, 0.1, RED, h.yaw));
      // Window glow + tiny table inside.
      parts.push(box(bx, h.y + 1.55, bz + fz * 0.12, 1.1, 0.9, 0.08, 0xffd98a, h.yaw));
      parts.push(box(h.x, h.y + 0.45, h.z, 1.1, 0.09, 0.7, WOOD2, h.yaw));
      // Rope ladder from ground to platform on the inward side.
      const steps = Math.max(3, Math.round(h.y / 0.55));
      for (let s = 0; s <= steps; s++) {
        const t = s / steps;
        parts.push(cyl(h.ladderX + fx * 0.45, this.gy + t * h.y, h.ladderZ + fz * 0.45, 0.04, 0.04, h.y / steps + 0.2, ROPE, 5));
        parts.push(cyl(h.ladderX - fx * 0.45, this.gy + t * h.y, h.ladderZ - fz * 0.45, 0.04, 0.04, h.y / steps + 0.2, ROPE, 5));
        parts.push(box(h.ladderX + fx * 0.45, this.gy + t * h.y, h.ladderZ + fz * 0.45, 0.8, 0.08, 0.14, ROPE));
        parts.push(box(h.ladderX - fx * 0.45, this.gy + t * h.y, h.ladderZ - fz * 0.45, 0.8, 0.08, 0.14, ROPE));
      }
      // Porch deck + rail on the inward edge.
      parts.push(box(h.porchX, h.y - 0.07, h.porchZ, 2.4, 0.12, 1.8, WOOD, h.yaw));
      parts.push(box(h.porchX + fx * 0.9, h.y + 0.45, h.porchZ + fz * 0.9, 2.4, 0.09, 0.09, WOOD2, h.yaw));
      if (h.swing) {
        // Rope swing: two ropes + plank seat hanging from a branch.
        const sx = h.x + fx * 3.4, sz = h.z + fz * 3.4;
        parts.push(ropeBetween(sx - 0.5, this.gy + h.y + 2.2, sz, sx - 0.5, this.gy + h.y - 0.4, sz, 0.1, ROPE));
        parts.push(ropeBetween(sx + 0.5, this.gy + h.y + 2.2, sz, sx + 0.5, this.gy + h.y - 0.4, sz, 0.1, ROPE));
        parts.push(box(sx, this.gy + h.y - 0.45, sz, 1.2, 0.08, 0.35, WOOD2));
      }
      if (h.nest) {
        // Crow's nest lookout above the roof on four poles.
        for (const sx of [-1, 1]) for (const sz of [-1, 1]) parts.push(box(h.x + sx * 1.5, h.y + 3.4, h.z + sz * 1.3, 0.14, 1.4, 0.14, WOOD2));
        parts.push(box(h.x, h.y + 4.15, h.z, 3.6, 0.12, 3.0, WOOD2));
        const nestRoof = new THREE.ConeGeometry(2.5, 1.1, 8); nestRoof.translate(h.x, h.y + 4.8, h.z);
        parts.push(paint(nestRoof, TEAL));
      }
    }
    // Plank bridges between neighbouring houses (sagging, mid-span dip).
    for (let i = 0; i < N_HOUSES; i++) {
      const a = this.houses[i], b = this.houses[(i + 1) % N_HOUSES];
      const mx = (a.x + b.x) / 2, mz = (a.z + b.z) / 2, my = Math.min(a.y, b.y) - 0.45;
      parts.push(plankBetween(a.x, a.y - 0.1, a.z, mx, my, mz, 1.1, WOOD));
      parts.push(plankBetween(mx, my, mz, b.x, b.y - 0.1, b.z, 1.1, WOOD));
      // Bridge handrail posts.
      for (let s = 0; s <= 4; s++) {
        const t = s / 4;
        parts.push(box(a.x + (mx - a.x) * t, a.y - 0.1 + (my - (a.y - 0.1)) * t + 0.55, a.z + (mz - a.z) * t, 0.09, 1.1, 0.09, WOOD2));
      }
    }
    // Ropeway: high line between houses 2 and 5 over the clearing, bucket + pulley.
    const rw = [this.houses[2], this.houses[5]];
    parts.push(ropeBetween(rw[0].x, this.gy + 6.4, rw[0].z, rw[1].x, this.gy + 6.4, rw[1].z, 0.8, ROPE));
    parts.push(box(CX, this.gy + 5.5, CZ, 0.7, 0.7, 0.7, RED));
    parts.push(cyl(CX, this.gy + 6.0, CZ, 0.12, 0.12, 0.3, 0x333333, 8));
    // Hammock clearing: 2 hammocks slung between poles, plus a ground path.
    parts.push(box(CX - 3, this.gy + 0.04, CZ + 8, 14, 0.08, 4, 0xb8a888));
    for (const [hx, hz, ry] of [[CX - 5.5, CZ + 7, 0.4], [CX + 1.5, CZ + 9, -0.3]] as const) {
      parts.push(cyl(hx - Math.cos(ry) * 1.6, this.gy + 1.0, hz - Math.sin(ry) * 1.6, 0.07, 0.09, 2.1, WOOD, 7));
      parts.push(cyl(hx + Math.cos(ry) * 1.6, this.gy + 1.0, hz + Math.sin(ry) * 1.6, 0.07, 0.09, 2.1, WOOD, 7));
      const ham = new THREE.BoxGeometry(3.4, 0.12, 1.1); ham.rotateY(ry); ham.rotateX(0.25);
      ham.translate(hx, this.gy + 0.65, hz); parts.push(paint(ham, 0xd8a848));
    }
    // Campfire ring: stones, logs, ember bed.
    for (let k = 0; k < 8; k++) {
      const a = (k / 8) * Math.PI * 2;
      parts.push(box(FIRE.x + Math.cos(a) * 1.1, this.gy + 0.22, FIRE.z + Math.sin(a) * 1.1, 0.42, 0.44, 0.34, 0x777a72, a));
    }
    parts.push(cyl(FIRE.x, this.gy + 0.08, FIRE.z, 0.85, 0.85, 0.16, 0x3a2a1a, 12));
    parts.push(cyl(FIRE.x, this.gy + 0.3, FIRE.z, 0.12, 0.12, 0.9, 0x8a5a28, 7));
    // Post box (red, at POST) with a village sign board.
    parts.push(cyl(POST.x, this.gy + 0.9, POST.z, 0.32, 0.32, 1.8, RED, 12));
    parts.push(box(POST.x, this.gy + 1.95, POST.z, 0.75, 0.3, 0.75, RED));
    parts.push(box(POST.x - 1.6, this.gy + 1.0, POST.z, 0.12, 2.0, 0.12, WOOD));
    parts.push(box(POST.x - 1.6, this.gy + 1.9, POST.z, 2.6, 0.5, 0.1, WOOD2));
    parts.push(box(POST.x - 1.6, this.gy + 1.2, POST.z, 2.6, 0.4, 0.08, TEAL));
    this.kit = new THREE.Mesh(mergeGeometries(parts, false)!, mats.std({ vertexColors: true, roughness: 0.9, emissive: 0x241a08, emissiveIntensity: 0.3 }));
    this.kit.name = 'treehouse-village-kit'; this.kit.frustumCulled = false;
  }

  private residentGeometry(): THREE.BufferGeometry {
    const parts: THREE.BufferGeometry[] = [];
    parts.push(paint(new THREE.CylinderGeometry(0.28, 0.4, 1.05, 9).translate(0, 0.75, 0), 0x3a6a8a));
    parts.push(paint(new THREE.SphereGeometry(0.22, 11, 8).translate(0, 1.5, 0), 0xe8c8a0));
    parts.push(paint(new THREE.ConeGeometry(0.3, 0.4, 9).translate(0, 1.78, 0), 0xd8a848));
    for (const s of [-1, 1]) parts.push(paint(new THREE.CylinderGeometry(0.06, 0.05, 0.75, 6).rotateZ(s * 0.5).translate(s * 0.38, 0.95, 0), 0x3a6a8a));
    return mergeGeometries(parts, false)!;
  }

  private buildResidents() {
    this.residents = new THREE.InstancedMesh(this.residentGeometry(), mats.std({ vertexColors: true, roughness: 0.85 }), N_RES);
    this.residents.name = 'treehouse-village-residents'; this.residents.frustumCulled = false; this.residents.visible = false;
    this.residents.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    const palette = [0x3a6a8a, 0x8a3a3a, 0x4a7a3a, 0xd8a848, 0x6a3a8a, 0x3a8a7a];
    for (let i = 0; i < N_RES; i++) {
      this.tmp.setHex(palette[i % palette.length]); this.residents.setColorAt(i, this.tmp);
      this.rx[i] = this.home[i].x; this.rz[i] = this.home[i].z; this.wpi[i] = i % N_RES; this.swingPh[i] = i * 0.7;
    }
    if (this.residents.instanceColor) this.residents.instanceColor.needsUpdate = true;
    this.game.gfx.scene.add(this.residents);
  }

  private buildParcels() {
    const g = new THREE.BoxGeometry(0.62, 0.5, 0.62);
    this.parcels = new THREE.InstancedMesh(g, mats.std({ color: 0xffd98a, emissive: 0xffa83d, emissiveIntensity: 1.6, roughness: 0.6 }), N_PARCELS);
    this.parcels.name = 'treehouse-village-parcels'; this.parcels.frustumCulled = false; this.parcels.visible = false;
    this.parcels.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.game.gfx.scene.add(this.parcels);
  }

  private addColliders() {
    const solid = (cx: number, cy: number, cz: number, hx: number, hy: number, hz: number) =>
      this.game.world.createCollider(RAPIER.ColliderDesc.cuboid(hx, hy, hz).setTranslation(cx, cy, cz).setFriction(0.9));
    for (const h of this.houses) {
      solid(h.x, this.gy + h.y * 0.5, h.z, 0.7, h.y * 0.5, 0.7); // trunk
      solid(h.x, h.y - 0.07, h.z, 2.3, 0.07, 2.1); // platform deck
    }
    solid(POST.x, this.gy + 0.9, POST.z, 0.4, 0.9, 0.4);
    solid(FIRE.x, this.gy + 0.1, FIRE.z, 0.9, 0.1, 0.9);
  }

  private endRun(paid: boolean, reason: string) {
    if (paid && this.pDone > 0) {
      const pay = 120 + this.pDone * 26;
      this.game.bus.emit('cash', { amount: pay, reason: 'treehouse parcel run' });
      this.game.bus.emit('toast', { big: `${this.pDone} PARCELS DELIVERED!`, small: `+${pay} dollars - the canopy thanks you` });
    } else if (reason) this.game.bus.emit('toast', { big: 'PARCEL RUN OVER', small: reason });
    this.running = false; this.pIdx = 0; this.pDone = 0; this.pLost.fill(0); this.hold = 0; this.left = 0; this.prevD = Infinity;
  }

  private startClimb(i: number, up: boolean) {
    const h = this.houses[i];
    const ground = new THREE.Vector3(h.ladderX, this.gy, h.ladderZ);
    const top = new THREE.Vector3(h.porchX, h.y, h.porchZ);
    this.climbing = i; this.climbT = 0;
    this.climbFrom.copy(up ? ground : top); this.climbTo.copy(up ? top : ground);
    this.game.player.frozen = true;
    this.game.player.teleport(this.climbFrom.clone());
    this.game.bus.emit('toast', { big: up ? 'CLIMBING UP' : 'CLIMBING DOWN', small: `Treehouse ${i + 1} - hold on...` });
  }

  update(dt: number) {
    if (dt <= 0) return;
    const g = this.game, p = g.player.position, tod = g.gfx.timeOfDay, t = g.time;
    const near = Math.hypot(p.x - CX, p.z - CZ) <= MAX_DIST;
    const open = tod >= 8 && tod < 20;
    this.kit.visible = near;
    this.residents.visible = near && open;
    this.parcels.visible = this.running && near;
    const evening = tod >= 18 && tod < 21;
    this.fire.visible = near && evening;
    this.fire.intensity = near && evening ? (globalUniforms.uNight.value * 40 + 18) * (0.85 + Math.sin(t * 11) * 0.15) : 0;
    if (!near) { this.hint.style.opacity = '0'; return; }

    // Climbing animation (2 s, frozen player).
    if (this.climbing >= 0) {
      this.climbT += dt / CLIMB_SECS;
      const k = Math.min(1, this.climbT);
      const e = k * k * (3 - 2 * k);
      g.player.teleport(new THREE.Vector3().lerpVectors(this.climbFrom, this.climbTo, e));
      this.hint.textContent = `CLIMBING - ${Math.max(0, CLIMB_SECS - this.climbT * CLIMB_SECS).toFixed(1)}s`;
      this.hint.style.opacity = '1';
      if (k >= 1) {
        const up = this.climbTo.y > this.climbFrom.y;
        g.player.teleport(this.climbTo.clone());
        g.player.frozen = false; this.climbing = -1;
        if (up) g.bus.emit('toast', { big: 'AT THE PORCH', small: 'Welcome to the canopy.' });
      }
      return;
    }

    // Residents: swingers pendulum, others walk a slow waypoint loop.
    if (open) {
      for (let i = 0; i < N_RES; i++) {
        const home = this.home[i];
        if (home.swing) {
          const sw = Math.sin(t * 1.3 + this.swingPh[i]) * 0.7;
          this.euler.set(sw, 0, 0);
          this.quat.setFromEuler(this.euler);
          this.mat.compose(this.pos.set(home.x + sw * 0.9, this.gy + 0.2 + Math.abs(Math.cos(t * 1.3 + this.swingPh[i])) * 0.35, home.z), this.quat, this.scl.set(1, 1, 1));
        } else {
          const wp = this.home[(this.wpi[i] * 3 + 1) % N_RES];
          const dx = wp.x - this.rx[i], dz = wp.z - this.rz[i], d = Math.hypot(dx, dz);
          if (d < 1.2) this.wpi[i] = (this.wpi[i] + 1) % N_RES;
          else { this.rx[i] += (dx / d) * 1.15 * dt; this.rz[i] += (dz / d) * 1.15 * dt; }
          const q = clearBank(this.pos.set(this.rx[i], 0, this.rz[i])), sideX = q.x !== this.rx[i], sideZ = q.z !== this.rz[i];
          if (sideX) q.z += (q.x < CX ? -2 : 2) * dt; else if (sideZ) q.x += (q.z < CZ ? 2 : -2) * dt; // round the bank, always the same way
          this.rx[i] = q.x; this.rz[i] = q.z;
          const bob = Math.sin(t * 6 + this.swingPh[i]) * 0.05;
          this.euler.set(0, Math.atan2(dx, dz), 0);
          this.quat.setFromEuler(this.euler);
          this.mat.compose(this.pos.set(this.rx[i], this.gy + 0.1 + bob, this.rz[i]), this.quat, this.scl.set(1, 1, 1));
        }
        this.residents.setMatrixAt(i, this.mat);
      }
      this.residents.instanceMatrix.needsUpdate = true;
    }

    const onFoot = !g.player.vehicle;
    let action = '';

    // Parcel run: markers, hold-E delivery, sprint-near-ropeway scare.
    if (this.running) {
      for (let i = 0; i < N_PARCELS; i++) {
        const h = this.houses[i];
        const done = i < this.pIdx && !this.pLost[i], cur = i === this.pIdx;
        const s = this.pLost[i] ? 0.001 : done ? 0.7 : cur ? 1 + Math.sin(t * 4) * 0.2 : 0.5;
        this.mat.compose(this.pos.set(h.porchX, h.y + 0.55 + (cur ? Math.sin(t * 2.4) * 0.12 : 0), h.porchZ), this.quat.identity(), this.scl.set(s, s, s));
        this.parcels.setMatrixAt(i, this.mat);
        if (cur) g.frameBlips.push({ x: h.porchX, z: h.porchZ, color: '#ffd98a', size: 10 + Math.sin(t * 4) * 3 });
      }
      this.parcels.instanceMatrix.needsUpdate = true;
      this.left -= dt;
      if (this.left <= 0) this.endRun(false, 'The post box locks for the night.');
      else if (onFoot) {
        const h = this.houses[this.pIdx];
        const d = Math.hypot(p.x - h.porchX, p.z - h.porchZ);
        const speed = dt > 0 ? Math.hypot(p.x - this.prevX, p.z - this.prevZ) / dt : 0;
        const ropeD = Math.hypot(p.x - CX, p.z - CZ);
        if (this.prevD < 4.5 && ropeD >= 4.5 && speed > 5.5) {
          this.pLost[this.pIdx] = 1; this.hold = 0; this.prevD = Infinity;
          g.shake += 0.35;
          g.bus.emit('ghost', { kind: 'scared', position: { x: CX, y: this.gy + 6, z: CZ }, stop: this.pIdx });
          g.bus.emit('toast', { big: 'RESIDENT SCATTERED!', small: 'You sprinted past the ropeway - that parcel is lost.' });
          this.pIdx++;
          if (this.pIdx >= N_PARCELS) this.endRun(true, '');
        } else {
          this.prevD = ropeD;
          if (d < 3 && Math.abs(p.y - h.y) < 1.6) {
            action = `HOLD E - Deliver the parcel · ${this.hold.toFixed(1)}/${HOLD_SECS}s`;
            if (g.input.down('KeyE')) {
              this.hold += dt;
              if (this.hold >= HOLD_SECS) {
                this.hold = 0; this.pDone++; this.pIdx++;
                g.bus.emit('toast', { big: `PARCEL ${this.pDone}/${N_PARCELS}`, small: 'Left on the porch. One less thing to carry.' });
                if (this.pIdx >= N_PARCELS) this.endRun(true, '');
              }
            } else this.hold = Math.max(0, this.hold - dt * 2);
          } else this.hold = 0;
        }
      }
      if (this.running && action) action += `\nPARCELS ${this.pDone} / ${N_PARCELS} · ${Math.ceil(this.left)}s`;
    } else this.prevD = Infinity;
    this.prevX = p.x; this.prevZ = p.z;

    // Ground interactions.
    if (onFoot && this.climbing < 0) {
      if (!this.running && this.dist2(POST.x, POST.z) < 3.2) action = 'E - Parcel run · 5 parcels, 5 min';
      else if (evening && this.dist2(FIRE.x, FIRE.z) < 3.2) action = t < this.drinkUntil ? 'Fire is crackling' : `E - Hot drink · ${DRINK_COST} dollars`;
      else {
        for (let i = 0; i < N_HOUSES; i++) {
          const h = this.houses[i];
          const onLadder = this.dist2(h.ladderX, h.ladderZ) < 2.2 && Math.abs(p.y - this.gy) < 1.6;
          const onPorch = Math.hypot(p.x - h.porchX, p.z - h.porchZ) < 2.2 && Math.abs(p.y - h.y) < 1.6;
          if (onLadder) { action = `E - Climb up to treehouse ${i + 1}`; break; }
          if (onPorch) { action = `E - Climb down from treehouse ${i + 1}`; break; }
        }
      }
      if (g.input.pressed('KeyE')) {
        if (!this.running && this.dist2(POST.x, POST.z) < 3.2) {
          this.running = true; this.pIdx = 0; this.pDone = 0; this.pLost.fill(0); this.hold = 0; this.left = RUN_SECS; this.prevD = Infinity;
          g.bus.emit('mission', { kind: 'start', id: 'treehouse-parcels', text: 'Deliver 5 parcels to the treehouse porches' });
          g.bus.emit('toast', { big: 'PARCEL RUN!', small: 'Climb the ladders, hold E at each porch. Mind the ropeway.' });
        } else if (evening && this.dist2(FIRE.x, FIRE.z) < 3.2 && t >= this.drinkUntil) {
          if (g.player.cash < DRINK_COST) g.bus.emit('toast', { big: 'NO CASH', small: `A hot drink costs ${DRINK_COST} dollars` });
          else {
            g.bus.emit('cash', { amount: -DRINK_COST, reason: 'treehouse campfire drink' });
            g.player.health = Math.min(100, g.player.health + 20); this.drinkUntil = t + 30;
            g.bus.emit('toast', { big: 'HOT DRINK', small: '+20 health - marshmallow included' });
          }
        } else {
          for (let i = 0; i < N_HOUSES; i++) {
            const h = this.houses[i];
            if (this.dist2(h.ladderX, h.ladderZ) < 2.2 && Math.abs(p.y - this.gy) < 1.6) { this.startClimb(i, true); break; }
            if (Math.hypot(p.x - h.porchX, p.z - h.porchZ) < 2.2 && Math.abs(p.y - h.y) < 1.6) { this.startClimb(i, false); break; }
          }
        }
      }
    }
    this.hint.textContent = action; this.hint.style.opacity = action ? '1' : '0';
  }
}

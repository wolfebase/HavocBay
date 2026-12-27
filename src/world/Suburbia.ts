/**
 * S90 — The North End Suburbia. Six enterable cul-de-sac houses ring a
 * circular drive at block centre (660, 308) in Palm Flats, each with living
 * room, kitchen, bedroom, bathroom, garage and fenced yard, plus a shared
 * pool, BBQ area and two roaming dogs. Ring a doorbell (E) to unlock a
 * house and walk in with the lights on. Pool pass heals and boosts cash,
 * the BBQ pays for flipping 8 burgers, a neighbour's garage pays for a
 * 3-hit timing-bar sofa move. One merged exterior kit + one interior kit
 * + one InstancedMesh for 12 residents and 2 dogs. No opening hours: at
 * rest only the 'NORTH END' sign and a 2.5 m ring north-west of the drive;
 * houses, pool, BBQ, drive, dressing and string lights show only when the
 * player is within 26 m of the centre or a run (parcel/BBQ/sofa) is on.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { mats } from '../render/Mats';
import { props } from '../render/PropKit';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from '../systems/Bank';
import { charge } from '../core/Wallet';

const CX = 660, CZ = 308;
const RING_R = 21;
const HOUSE_ANG = [-90, -30, 30, 90, 150, 210];
const WALL_HEX = [0xf2e3c4, 0xe8b4a0, 0xbcd6e8, 0xd8e8c0, 0xf0c8d8, 0xd9c8a8];
const ROOF_HEX = [0x9e3b32, 0x4a6a8a, 0x6a8a4a, 0x8a5a3a, 0x7a4a8a, 0x3a6a6a];
const CAR_HEX = [0xc0392b, 0x2980b9, 0xf2b705, 0x27ae60, 0x8e44ad, 0xe67e22];
const POOL = { x: CX, z: CZ };
const BBQ = { x: CX + 16, z: CZ };
const SHIFT_TIME = 300;

interface House { x: number; z: number; yaw: number; door: { x: number; z: number }; garage: { x: number; z: number }; }
interface Person { x: number; z: number; yaw: number; home: number; phase: number; wp: number; wait: number; dog: boolean; tx: number; tz: number; ang: number; alert: number; }
interface Blip { x: number; z: number; color: string; size: number }

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count, c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
const flat = (g: THREE.BufferGeometry) => { const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n; };
function part(g: THREE.BufferGeometry, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0, hex = 0xffffff) {
  g.rotateX(rx); g.rotateY(ry); g.rotateZ(rz); g.translate(x, y, z);
  return tint(flat(g), hex);
}
function local(h: House | undefined, lx: number, lz: number) {
  if (!h) return { x: CX, z: CZ };
  const s = Math.sin(h.yaw), c = Math.cos(h.yaw);
  return { x: h.x + lx * c + lz * s, z: h.z - lx * s + lz * c };
}

export class Suburbia implements System {
  static anchor = { x: CX, z: CZ, r: 60 };
  private group = new THREE.Group();
  private front = new THREE.Group();
  private frontRing!: InstHandle;
  private coneMat = mats.uniqueBasic({ color: 0x66ff99, transparent: true, opacity: 0.22, depthWrite: false, side: THREE.DoubleSide });
  private cones: THREE.Mesh[] = [];
  private porchRings: InstHandle[] = [];
  private blips: Blip[] = [];
  private post = { x: CX + 13, z: CZ };
  private round = false; private roundT = 0; private order: number[] = []; private delivered = 0; private dogResetT = 0; private dogToastT = 0;
  private lastPlayer = { x: 0, z: 0 }; private stillT = 0;
  private interior!: THREE.Mesh;
  private people!: THREE.InstancedMesh;
  private lamp!: THREE.PointLight;
  private base = 0.18;
  private houses: House[] = [];
  private persons: Person[] = [];
  private hint: HTMLDivElement; private hud: HTMLDivElement;
  private lastHint = ''; private lastHud = ''; private hudT = 0;
  private wasVisible = false; private announced = false;
  private unlocked = new Array(6).fill(false);
  private entered = -1;
  private mode: 'none' | 'bbq' | 'sofa' = 'none';
  private burger = 0; private holdT = 0; private hits = 0; private misses = 0;
  private marker = 0; private markerDir = 1; private shiftT = 0;
  private poolBonusT = 0; private swims = 0; private shiftsDone = 0;
  private mat = new THREE.Matrix4(); private quat = new THREE.Quaternion();
  private euler = new THREE.Euler(); private pos = new THREE.Vector3(); private scl = new THREE.Vector3();
  private tmp = new THREE.Color();

  constructor(private game: Game) {
    (game as any).suburbia = this;
    try { const y = game.city.heightAt(CX, CZ); if (Number.isFinite(y)) this.base = y; } catch { /* flat fallback */ }
    for (const deg of HOUSE_ANG) {
      const a = (deg * Math.PI) / 180;
      const x = CX + Math.sin(a) * RING_R, z = CZ + Math.cos(a) * RING_R;
      const yaw = Math.atan2(-Math.sin(a), -Math.cos(a));
      const h: House = { x, z, yaw, door: { x: 0, z: 0 }, garage: { x: 0, z: 0 } };
      h.door = local(h, 0, 5.6); h.garage = local(h, 9.2, 0);
      this.houses.push(h);
    }
    for (let i = 0; i < 12; i++) this.persons.push(this.spawnPerson(i % 6, false));
    this.persons.push(this.spawnPerson(0, true)); this.persons.push(this.spawnPerson(2, true));
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffe9c8;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'position:fixed;left:50%;bottom:132px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:20px;font-weight:700;letter-spacing:2px;color:#fff;background:rgba(10,12,20,.72);border:2px solid #f2b705;border-radius:10px;padding:8px 16px;pointer-events:none;opacity:0;z-index:30;text-align:center;white-space:pre';
    (document.getElementById('ui') ?? document.body).appendChild(this.hud);
    this.buildKit(); this.buildInterior(); this.buildPeople(); this.buildDressing();
    for (let i = 0; i < 2; i++) { const c = new THREE.Mesh(new THREE.CircleGeometry(6, 14, -Math.PI / 2 - 0.55, 1.1).rotateX(-Math.PI / 2), this.coneMat); c.name = 'dog-cone'; c.position.y = this.base + 0.08; this.group.add(c); this.cones.push(c); }
    for (let i = 0; i < 6; i++) { const d = this.houses[i].door; this.porchRings.push(inst.add('ring', { x: d.x, y: this.base + 0.06, z: d.z, scale: 1.4, color: 0x26c6d9, owner: this.group, visible: false })); }
    for (let i = 0; i < 4; i++) this.blips.push({ x: 0, z: 0, color: '#ffd23f', size: 1.6 });
    this.lamp = new THREE.PointLight(0xffd9a0, 0, 30, 1.6);
    this.lamp.position.set(CX, 4, CZ);
    this.group.add(this.lamp);
    this.group.visible = false;
    game.gfx.scene.add(this.group);
    // Rest front only: one lettered sign + one 2.5 m ring north-west of the
    // drive (radius 25.5, just outside the drive band 17.6-24.4, no house).
    this.front.name = 'suburbia-front';
    props.add(this.front, 'sign', { x: CX + 18, y: this.base, z: CZ - 18, rotY: -Math.PI / 4, text: 'NORTH END', color: 0x26c6d9 });
    this.frontRing = inst.add('ring', { x: CX + 18, y: this.base + 0.06, z: CZ - 18, scale: 2.5, color: 0x26c6d9, owner: this.front });
    this.front.visible = false;
    game.gfx.scene.add(this.front);
  }

  private spawnPerson(home: number, dog: boolean): Person {
    const h = this.houses[((home % 6) + 6) % 6] ?? this.houses[0];
    if (!h) return { x: CX, z: CZ, yaw: 0, home, phase: home * 1.7 + (dog ? 3 : 0), wp: 0, wait: 0, dog, tx: CX, tz: CZ, ang: dog ? home * 1.7 : 0, alert: 0 };
    const p = local(h, (home % 3 - 1) * 2, 8);
    return { x: p.x, z: p.z, yaw: 0, home, phase: home * 1.7 + (dog ? 3 : 0), wp: 0, wait: 0, dog, tx: p.x, tz: p.z, ang: dog ? home * 1.7 : 0, alert: 0 };
  }

  debug() {
    return { active: this.mode !== 'none' || this.round, visible: this.group.visible, houses: 6, residents: 12, dogs: 2,
      mode: this.mode, entered: this.entered, burger: this.burger, hits: this.hits,
      poolBonus: this.poolBonusT > 0, swims: this.swims, shiftsDone: this.shiftsDone, parcel: this.round, delivered: this.delivered };
  }
  busy() { return this.round; }
  dispose() {
    this.game.gfx.scene.remove(this.group);
    this.game.gfx.scene.remove(this.front);
    this.frontRing?.remove();
    for (const c of this.cones) c.geometry.dispose();
    for (const h of this.porchRings) h.remove();
    this.coneMat.dispose();
    this.hint.remove(); this.hud.remove();
    delete (this.game as any).suburbia;
  }

  private buildDressing() {
    const y = this.base;
    props.add(this.group, 'sign', { x: CX + 16, y, z: CZ - 16, rotY: -0.6, text: 'NORTH END', color: 0x26c6d9 });
    props.add(this.group, 'stall', { x: CX - 16, y, z: CZ + 16, rotY: 0.6, text: 'PARCEL', color: 0xe07856 });
    props.add(this.group, 'desk', { x: CX + 16, y, z: CZ + 16, rotY: -0.5, text: 'POST' });
    props.add(this.group, 'bench', { x: CX - 16, y, z: CZ - 16, rotY: 0.7, color: 0x26c6d9 });
    props.add(this.group, 'floodlight', { x: CX + 18, y, z: CZ - 10, color: 0xffe9b0 });
    props.add(this.group, 'lamp', { x: CX - 18, y, z: CZ + 10, color: 0xffe9b0 });
  }

  private buildKit() {
    const parts: THREE.BufferGeometry[] = [];
    const b = this.base;
    parts.push(part(new THREE.BoxGeometry(54, 0.12, 54), CX, b - 0.06, CZ, 0, 0, 0, 0x5a9a44));
    const ring = new THREE.RingGeometry(RING_R - 3.4, RING_R + 3.4, 40).toNonIndexed();
    ring.deleteAttribute('uv');
    ring.rotateX(-Math.PI / 2);
    parts.push(tint(ring, 0xd9b98a));
    parts.push(part(new THREE.CylinderGeometry(RING_R - 3.4, RING_R - 3.4, 0.1, 40, 1, false, 0, Math.PI * 2), CX, b + 0.05, CZ, 0, 0, 0, 0xe07856));
    for (let i = 0; i < 14; i++) { const a = (i / 14) * Math.PI * 2; parts.push(part(new THREE.BoxGeometry(0.35, 0.22, 0.35), CX + Math.cos(a) * (RING_R + 3.6), b + 0.11, CZ + Math.sin(a) * (RING_R + 3.6), 0, a, 0, 0x26c6d9)); }
    for (const h of this.houses) {
      const wall = WALL_HEX[this.houses.indexOf(h)], roof = ROOF_HEX[this.houses.indexOf(h)];
      const push = (g: THREE.BufferGeometry, lx: number, ly: number, lz: number, rx = 0, ry = 0, rz = 0, hex = 0xffffff) => {
        const w = local(h, lx, lz);
        parts.push(part(g, w.x, b + ly, w.z, rx, h.yaw + ry, rz, hex));
      };
      push(new THREE.BoxGeometry(12.4, 0.3, 10.4), 0, 0.15, 0, 0, 0, 0, 0xcbb89a);
      push(new THREE.BoxGeometry(4.8, 2.8, 0.3), -3.6, 1.4, 5, 0, 0, 0, wall);
      push(new THREE.BoxGeometry(4.8, 2.8, 0.3), 3.6, 1.4, 5, 0, 0, 0, wall);
      push(new THREE.BoxGeometry(1.3, 2.4, 0.34), 0, 1.2, 5, 0, 0, 0, 0x7a4a28);
      push(new THREE.BoxGeometry(0.9, 0.9, 0.12), -2.2, 1.7, 5.18, 0, 0, 0, 0x9ad6f2);
      push(new THREE.BoxGeometry(0.9, 0.9, 0.12), 2.2, 1.7, 5.18, 0, 0, 0, 0x9ad6f2);
      push(new THREE.BoxGeometry(3.2, 0.18, 1.1), 0, 0.09, 5.9, 0, 0, 0, 0x26c6d9);
      push(new THREE.BoxGeometry(0.22, 2.3, 0.22), -1.8, 1.15, 5.9, 0, 0, 0, 0x5a4630);
      push(new THREE.BoxGeometry(0.22, 2.3, 0.22), 1.8, 1.15, 5.9, 0, 0, 0, 0x5a4630);
      push(new THREE.SphereGeometry(0.2, 7, 6), -1.8, 2.45, 5.9, 0, 0, 0, 0xffe9b0);
      push(new THREE.SphereGeometry(0.2, 7, 6), 1.8, 2.45, 5.9, 0, 0, 0, 0xffe9b0);
      push(new THREE.BoxGeometry(0.3, 2.8, 10), -6, 1.4, 0, 0, 0, 0, wall);
      push(new THREE.BoxGeometry(0.3, 2.8, 10), 6, 1.4, 0, 0, 0, 0, wall);
      push(new THREE.BoxGeometry(12.4, 2.8, 0.3), 0, 1.4, -5, 0, 0, 0, wall);
      push(new THREE.BoxGeometry(7.2, 0.18, 3.4), -3.2, 2.95, 2.4, 0.52, 0, 0, roof);
      push(new THREE.BoxGeometry(7.2, 0.18, 3.4), -3.2, 2.95, -2.4, -0.52, 0, 0, roof);
      push(new THREE.BoxGeometry(7.2, 0.18, 3.4), 3.2, 2.95, 2.4, 0.52, 0, 0, roof);
      push(new THREE.BoxGeometry(7.2, 0.18, 3.4), 3.2, 2.95, -2.4, -0.52, 0, 0, roof);
      push(new THREE.BoxGeometry(0.5, 1.2, 0.5), 3.4, 4.0, -1, 0, 0, 0, 0x9a7a5a);
      push(new THREE.BoxGeometry(3.6, 2.4, 4.6), 8.6, 1.2, 0, 0, 0, 0, 0xb8b0a0);
      push(new THREE.BoxGeometry(3.2, 1.9, 0.2), 8.6, 0.95, 2.35, 0, 0, 0, 0x6a6a72);
      push(new THREE.BoxGeometry(3.9, 0.18, 4.9), 8.6, 2.5, 0, 0, 0, 0, 0x8a8a90);
      const car = CAR_HEX[this.houses.indexOf(h)];
      push(new THREE.BoxGeometry(4.2, 0.7, 1.8), 8.6, 0.55, 4.6, 0, 0, 0, car);
      push(new THREE.BoxGeometry(2.2, 0.6, 1.6), 8.6, 1.15, 4.6, 0, 0, 0, 0x223044);
      push(new THREE.BoxGeometry(0.18, 1.1, 5.4), -5.6, 0.55, 7.2, 0, 0, 0, 0x8a8a90);
      for (let i = -2; i <= 2; i++) if (i !== 0) push(new THREE.BoxGeometry(0.14, 1.1, 0.14), i * 2.4, 0.55, 9.4, 0, 0, 0, 0x7a5a3a);
    }
    parts.push(part(new THREE.CylinderGeometry(4.6, 4.6, 0.35, 24), POOL.x, b + 0.17, POOL.z, 0, 0, 0, 0x9ad6f2));
    parts.push(part(new THREE.CylinderGeometry(5.1, 5.1, 0.28, 24), POOL.x, b + 0.14, POOL.z, 0, 0, 0, 0x7a7a82));
    parts.push(part(new THREE.TorusGeometry(4.6, 0.16, 7, 24), POOL.x, b + 0.36, POOL.z, Math.PI / 2, 0, 0, 0x26c6d9));
    for (const dz of [-3.6, 3.6]) for (const [px, pz] of [[-5, dz], [5, dz]] as const) parts.push(part(new THREE.CylinderGeometry(0.09, 0.09, 3.2, 6), POOL.x + px, b + 1.6, POOL.z + pz, 0, 0, 0, 0x5a4630));
    for (const dz of [-3.6, 3.6]) for (let s = 0; s <= 6; s++) { const f = s / 6, x = POOL.x - 5 + f * 10, y = b + 3.2 - Math.sin(f * Math.PI) * 0.7; if (s > 0) parts.push(part(new THREE.BoxGeometry(1.65, 0.04, 0.04), x - 0.83, y + Math.sin(((s - 0.5) / 6) * Math.PI) * 0.7, POOL.z + dz, 0, 0, 0, 0x222222)); parts.push(part(new THREE.SphereGeometry(0.11, 6, 5), x, y - 0.12, POOL.z + dz, 0, 0, 0, 0xffe9b0)); }
    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * Math.PI * 2;
      parts.push(part(new THREE.BoxGeometry(1.2, 0.5, 1.2), CX + Math.cos(a) * 12.5, b + 0.25, CZ + Math.sin(a) * 12.5, 0, a, 0, 0xf2e3c4));
    }
    parts.push(part(new THREE.BoxGeometry(2.2, 1.1, 1.2), BBQ.x, b + 0.55, BBQ.z, 0, 0.4, 0, 0x555b66));
    parts.push(part(new THREE.BoxGeometry(2.0, 0.9, 0.8), BBQ.x, b + 0.45, BBQ.z + 1.8, 0, 0.4, 0, 0x9a7a4a));
    parts.push(part(new THREE.BoxGeometry(0.9, 0.9, 0.12), BBQ.x, b + 1.35, BBQ.z, 0, 0.4, 0, 0xff8a3a));
    for (const [tx, tz] of [[CX - 14, CZ - 14], [CX + 14, CZ - 14], [CX - 14, CZ + 14], [CX + 14, CZ + 14]]) {
      parts.push(part(new THREE.CylinderGeometry(0.18, 0.24, 2.6, 7), tx, b + 1.3, tz, 0, 0, 0, 0x6a4a2a));
      parts.push(part(new THREE.ConeGeometry(1.7, 3.2, 8), tx, b + 4.2, tz, 0, 0, 0, 0x2f7a3a));
      parts.push(part(new THREE.CylinderGeometry(0.09, 0.09, 3.4, 6), tx + 1.2, b + 1.7, tz, 0, 0, 0, 0x555b66));
      parts.push(part(new THREE.SphereGeometry(0.2, 8, 6), tx + 1.2, b + 3.4, tz, 0, 0, 0, 0xffe9b0));
    }
    const mesh = new THREE.Mesh(mergeGeometries(parts, false)!, mats.std({ vertexColors: true, roughness: 0.85, metalness: 0.04, side: THREE.DoubleSide }));
    mesh.name = 'suburbia-kit'; mesh.frustumCulled = false;
    this.group.add(mesh);
  }

  private buildInterior() {
    const parts: THREE.BufferGeometry[] = [];
    const b = this.base;
    for (const h of this.houses) {
      const push = (g: THREE.BufferGeometry, lx: number, ly: number, lz: number, hex = 0xffffff) => {
        const w = local(h, lx, lz);
        parts.push(part(g, w.x, b + ly, w.z, 0, h.yaw, 0, hex));
      };
      push(new THREE.BoxGeometry(11.6, 0.12, 9.4), 0, 0.36, 0, 0x8a6a4a);
      push(new THREE.BoxGeometry(2.4, 0.7, 1.0), -3.2, 0.75, 0.5, 0xc0392b);
      push(new THREE.BoxGeometry(1.2, 0.35, 0.7), -3.2, 1.3, 1.6, 0x6a4a2a);
      push(new THREE.BoxGeometry(0.14, 1.4, 0.9), -1.2, 1.1, -1, 0x111418);
      push(new THREE.BoxGeometry(3.2, 0.95, 0.7), 3.6, 0.88, 1.2, 0xd8d8de);
      push(new THREE.BoxGeometry(1.1, 1.9, 0.7), 5.0, 1.35, -3.4, 0x9ad6f2);
      push(new THREE.BoxGeometry(1.4, 0.55, 2.2), -3.4, 0.68, -3.2, 0x3a5a8a);
      push(new THREE.BoxGeometry(0.8, 0.5, 0.8), -2.2, 0.65, -3.4, 0x6a4a2a);
      push(new THREE.BoxGeometry(1.7, 0.55, 0.8), 3.4, 0.68, -3.6, 0x7ac8e8);
      push(new THREE.BoxGeometry(0.5, 1.6, 0.5), 4.6, 1.2, -2.2, 0xf2b705);
    }
    this.interior = new THREE.Mesh(mergeGeometries(parts, false)!, mats.std({ vertexColors: true, roughness: 0.9, metalness: 0.03, side: THREE.DoubleSide }));
    this.interior.name = 'suburbia-interiors'; this.interior.frustumCulled = false; this.interior.visible = false;
    this.group.add(this.interior);
  }

  private buildPeople() {
    this.people = new THREE.InstancedMesh(new THREE.CapsuleGeometry(0.32, 0.85, 4, 8), mats.std({ roughness: 0.8 }), this.persons.length);
    this.people.name = 'suburbia-residents'; this.people.frustumCulled = false;
    this.people.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    const cols = [0xe8b88a, 0x6a4a2a, 0xf2d8b0, 0x8a5a3a, 0xd8a87a, 0x5a3a22, 0xc0392b, 0x2980b9, 0x27ae60, 0x8e44ad, 0xf2b705, 0x555b66];
    for (let i = 0; i < this.persons.length; i++) this.tmp.setHex(this.persons[i].dog ? (i === 12 ? 0xc8a060 : 0x4a4a52) : cols[i % cols.length]);
    for (let i = 0; i < this.persons.length; i++) this.people.setColorAt(i, this.tmp);
    if (this.people.instanceColor) this.people.instanceColor.needsUpdate = true;
    this.group.add(this.people);
  }

  private refreshPeople(t: number) {
    for (let i = 0; i < this.persons.length; i++) {
      const p = this.persons[i];
      const s = p.dog ? 0.55 : 1;
      const bob = Math.abs(Math.sin(t * 6 + p.phase)) * (p.dog ? 0.08 : 0.06);
      this.euler.set(0, p.yaw, 0, 'YXZ'); this.quat.setFromEuler(this.euler);
      this.pos.set(p.x, this.base + 0.85 * s + bob, p.z); this.scl.set(s, s, s);
      this.mat.compose(this.pos, this.quat, this.scl);
      this.people.setMatrixAt(i, this.mat);
    }
    this.people.instanceMatrix.needsUpdate = true;
  }

  private waypoint(p: Person): { x: number; z: number } {
    const h = this.houses[((p.home % 6) + 6) % 6] ?? this.houses[0];
    if (!h) return { x: CX, z: CZ };
    const hour = this.game.gfx.timeOfDay;
    if (p.dog) return local(h, (p.wp % 3 - 1) * 3, 8 + (p.wp % 2) * 3);
    if (hour >= 17 && hour < 22) return p.wp % 2 ? { x: BBQ.x, z: BBQ.z + 2 } : { x: POOL.x + 6, z: POOL.z };
    if (hour >= 10 && hour < 17) return local(h, (p.wp % 3 - 1) * 4, 7.5);
    return local(h, 0, 7);
  }

  private updateDogs(dt: number) {
    const p = this.game.player.position;
    this.lastPlayer.x = p.x; this.lastPlayer.z = p.z;
    this.stillT = this.game.player.moveSpeed < 0.6 ? this.stillT + dt : 0;
    let di = 0;
    for (const d of this.persons) {
      if (!d.dog) continue;
      const dx = p.x - d.x, dz = p.z - d.z, dist = Math.hypot(dx, dz);
      const still = this.stillT > 0.25 && dist < 6 && !this.game.player.vehicle && !this.game.dead;
      d.alert = Math.max(0, Math.min(1, d.alert + (still ? dt * 1.4 : -dt * 0.7)));
      if (still && dist > 1.5) { d.x += (dx / dist) * 2.7 * dt; d.z += (dz / dist) * 2.7 * dt; d.yaw = Math.atan2(dx, dz); }
      else { d.ang += dt * (d.alert > 0.3 ? 0.32 : 0.16); d.x = CX + Math.sin(d.ang) * RING_R; d.z = CZ + Math.cos(d.ang) * RING_R; d.yaw = d.ang + Math.PI / 2; }
      const curDoor = this.round ? this.houses[this.order[this.delivered]]?.door : undefined;
      if (dist < 1.8 && this.round && curDoor && Math.hypot(p.x - curDoor.x, p.z - curDoor.z) < 3.5 && this.dogResetT <= 0) { this.dogResetT = 2; this.dogToastT = 2; this.setHud('DOG GOT YOU - porch reset'); this.game.bus.emit('toast', { big: 'DOG GOT YOU', small: 'That porch resets - keep moving' }); }
      const cone = this.cones[di++]; if (cone) { cone.position.set(d.x, this.base + 0.08, d.z); cone.rotation.y = d.yaw; cone.visible = this.group.visible; }
      if (di === 1) this.coneMat.color.setHex(d.alert > 0.6 ? 0xff4433 : d.alert > 0.05 ? 0xffc833 : 0x66ff99);
    }
  }

  private updatePeople(dt: number, t: number) {
    for (const p of this.persons) {
      if (p.dog) continue;
      if (p.wait > 0) { p.wait -= dt; continue; }
      const w = this.waypoint(p);
      p.tx = w.x; p.tz = w.z;
      const dx = p.tx - p.x, dz = p.tz - p.z, d = Math.hypot(dx, dz);
      if (d < 0.6) { p.wait = 2 + ((p.phase * 37) % 4); p.wp++; continue; }
      const sp = p.dog ? 2.4 : 1.3;
      p.x += (dx / d) * sp * dt; p.z += (dz / d) * sp * dt;
      p.yaw = Math.atan2(dx, dz);
    }
    this.refreshPeople(t);
  }

  private setHint(text: string) {
    if (text === this.lastHint) return;
    this.lastHint = text; this.hint.textContent = text; this.hint.style.opacity = text ? '1' : '0';
  }
  private setHud(text: string) {
    this.hud.style.opacity = text ? '1' : '0';
    if (text === this.lastHud) return;
    this.lastHud = text; this.hud.textContent = text;
  }

  private pay(amount: number, reason: string) { this.game.bus.emit('cash', { amount, reason }); }

  private startParcel() {
    if (this.round || this.mode !== 'none') return;
    if (!charge(this.game, PAY.petty, 'parcel round')) { this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars needed`); return; }
    this.order = [0, 1, 2, 3, 4, 5].sort(() => Math.random() - 0.5).slice(0, 4);
    this.delivered = 0; this.roundT = 240; this.round = true; this.dogResetT = 0;
    this.game.bus.emit('mission', { kind: 'start', id: 'palm-flats-parcels', text: 'Deliver 4 parcels - dogs patrol the drive' });
    this.game.bus.emit('toast', { big: 'PARCEL ROUND', small: 'Follow the gold blip. Hold E 2 s at each porch. Dogs reset a porch.' });
  }
  private endParcel(ok: boolean) {
    this.round = false;
    for (const h of this.porchRings) h.setVisible(false);
    if (ok && this.delivered >= 4) { this.pay(PAY.job, 'parcel round'); this.game.bus.emit('mission', { kind: 'pass', id: 'palm-flats-parcels' }); this.game.bus.emit('toast', { big: 'ROUND DONE', small: `All 4 delivered +${PAY.job} dollars` }); }
    else { this.game.bus.emit('mission', { kind: 'fail', id: 'palm-flats-parcels' }); this.game.bus.emit('toast', { big: 'ROUND OVER', small: `${this.delivered}/4 delivered` }); }
    this.setHud('');
  }
  private updateParcel(dt: number) {
    this.roundT -= dt; this.dogResetT = Math.max(0, this.dogResetT - dt); this.dogToastT = Math.max(0, this.dogToastT - dt);
    if (this.roundT <= 0 || this.game.dead) { this.endParcel(false); return; }
    if (this.game.player.vehicle) { this.endParcel(false); return; }
    for (let i = 0; i < 4; i++) { const d = this.houses[this.order[i]]?.door; if (!d) continue; this.blips[i].x = d.x; this.blips[i].z = d.z; this.blips[i].color = i === this.delivered ? '#ffd23f' : '#26c6d9'; this.blips[i].size = i === this.delivered ? 2.2 : 1.3; this.game.frameBlips.push(this.blips[i]); }
    const cur = this.houses[this.order[this.delivered]]; if (!cur) { this.endParcel(true); return; }
    for (let i = 0; i < this.porchRings.length; i++) this.porchRings[i].setVisible(i === this.order[this.delivered] && this.group.visible);
    const pp = this.game.player.position;
    if (this.dogResetT <= 0) (this.game as any).interact?.offer({ id: 'parcel-porch', x: cur.door.x, y: 1, z: cur.door.z, r: 3, priority: 10, hold: 2, label: `Deliver parcel ${this.delivered + 1}/4 - hold`, act: () => { this.delivered++; this.pay(PAY.petty, 'parcel delivery'); this.game.bus.emit('toast', { big: 'DELIVERED', small: `${this.delivered}/4 +${PAY.petty} dollars` }); if (this.delivered >= 4) this.endParcel(true); } });
    if (this.dogToastT <= 0) this.setHud(`PARCELS ${this.delivered}/4 - ${Math.ceil(this.roundT)}s left`);
  }

  private startBbq() {
    this.mode = 'bbq'; this.burger = 0; this.holdT = 0; this.shiftT = SHIFT_TIME;
    this.game.bus.emit('toast', { big: 'BBQ SHIFT!', small: 'Hold E for 2 s per burger. Release early - over 3 s burns it.' });
  }
  private startSofa() {
    this.mode = 'sofa'; this.hits = 0; this.misses = 0; this.marker = 0; this.markerDir = 1; this.shiftT = SHIFT_TIME;
    this.game.bus.emit('toast', { big: 'SOFA MOVE!', small: 'Press E when the marker is in the green zone. 3 hits pays up.' });
  }
  private endShift(pay: number, reason: string) {
    if (pay > 0) this.pay(pay, 'Suburbia job');
    this.game.bus.emit('toast', { big: pay > 0 ? 'JOB DONE!' : 'SHIFT OVER', small: reason + (pay > 0 ? ` +${pay} dollars` : '') });
    this.mode = 'none'; this.setHud('');
  }

  private updateShift(dt: number) {
    const g = this.game, p = g.player;
    this.shiftT -= dt;
    if (this.shiftT <= 0 || p.vehicle || g.dead) { this.endShift(0, 'Shift time is up'); return; }
    if (this.mode === 'bbq') {
      if (Math.hypot(p.position.x - BBQ.x, p.position.z - BBQ.z) > 4.5) { this.endShift(0, 'Walked away from the BBQ'); return; }
      if (g.input.down('KeyE')) {
        this.holdT += dt;
        if (this.holdT >= 3.2) { this.holdT = 0; g.bus.emit('toast', { big: 'BURNT!', small: 'Burger reset - hold for 2 s, not longer' }); }
        else if (this.holdT >= 2) {
          this.burger++; this.holdT = 0;
          if (this.burger >= 8) { this.shiftsDone++; this.endShift(120 + Math.floor(Math.random() * 131), 'All 8 burgers flipped'); return; }
        }
      } else this.holdT = 0;
      this.hudT -= dt;
      if (this.hudT <= 0) { this.hudT = 0.1; this.setHud(`BBQ  ${this.burger}/8 burgers\nHold E: ${this.holdT.toFixed(1)} s  (flip at 2.0 s, burn at 3.2 s)`); }
    } else if (this.mode === 'sofa') {
      const gar = this.houses[0]?.garage ?? { x: CX, z: CZ };
      if (Math.hypot(p.position.x - gar.x, p.position.z - gar.z) > 4.5) { this.endShift(0, 'Walked away from the garage'); return; }
      this.marker += this.markerDir * 1.3 * dt;
      if (this.marker > 1) { this.marker = 1; this.markerDir = -1; }
      if (this.marker < 0) { this.marker = 0; this.markerDir = 1; }
      const inGreen = this.marker >= 0.42 && this.marker <= 0.58;
      if (g.input.pressed('KeyE')) {
        if (inGreen) { this.hits++; if (this.hits >= 3) { this.shiftsDone++; this.endShift(100 + Math.floor(Math.random() * 101), 'Sofa moved, no scratches'); return; } }
        else { this.misses++; if (this.misses >= 3) { this.endShift(0, 'Dropped the sofa - 3 misses'); return; } }
      }
      this.hudT -= dt;
      if (this.hudT <= 0) {
        this.hudT = 0.08;
        const bar = '|' + ' '.repeat(Math.floor(this.marker * 20)) + (inGreen ? '*' : 'o') + ' '.repeat(19 - Math.floor(this.marker * 20)) + '|';
        this.setHud(`SOFA MOVE  ${this.hits}/3 hits  ${this.misses}/3 misses\n${bar}${inGreen ? '  GREEN!' : ''}`);
      }
    }
  }

  update(dt: number) {
    if (dt <= 0) return;
    const g = this.game, pp = g.player.position;
    const near = Math.hypot(pp.x - CX, pp.z - CZ) <= 600;
    if (this.wasVisible !== near) { this.wasVisible = near; if (!near) this.setHint(''); }
    // Rest front always when near; neighbourhood only within 26 m (all doors,
    // garages, pool and BBQ lie inside it) or while a run is on.
    this.front.visible = near;
    this.group.visible = near && (Math.hypot(pp.x - CX, pp.z - CZ) <= 26 || this.round || this.mode !== 'none' || this.entered >= 0);
    this.poolBonusT = Math.max(0, this.poolBonusT - dt);
    if (!near && this.mode === 'none') return;
    if (near && !this.announced) {
      this.announced = true;
      g.bus.emit('toast', { big: 'NORTH END SUBURBIA', small: 'Ring a doorbell (E) to walk into a house - pool, BBQ and garage jobs inside' });
    }
    g.frameBlips.push({ x: POOL.x, z: POOL.z, color: '#26c6d9', size: 1.4 });
    let insideDist = 999;
    for (const h of this.houses) insideDist = Math.min(insideDist, Math.hypot(pp.x - h.x, pp.z - h.z));
    this.interior.visible = this.group.visible && insideDist <= 20;
    if (this.entered >= 0 && this.houses[this.entered]) {
      const h = this.houses[this.entered];
      this.lamp.position.set(h.x, this.base + 2.2, h.z);
      this.lamp.intensity = this.unlocked[this.entered] && insideDist <= 25 ? 45 : g.gfx.night * 8;
    } else this.lamp.intensity = g.gfx.night * 10;
    if (this.group.visible) { this.updateDogs(dt); this.updatePeople(dt, g.time); }
    if (this.round) { this.updateParcel(dt); return; }
    if (this.mode !== 'none') { this.updateShift(dt); return; }
    if (!g.player.vehicle && !g.dead && Math.hypot(pp.x - this.post.x, pp.z - this.post.z) < 3.5) (g as any).interact?.offer({ id: 'parcel-start', x: this.post.x, y: 1, z: this.post.z, r: 3.5, priority: 5, label: `Parcel round - ${PAY.petty} dollars`, act: () => this.startParcel() });
    if (g.player.vehicle || g.dead) { this.setHint(''); return; }
    const poolD = Math.hypot(pp.x - POOL.x, pp.z - POOL.z);
    const bbqD = Math.hypot(pp.x - BBQ.x, pp.z - BBQ.z);
    let bestDoor = -1, bestD = 2.8;
    for (let i = 0; i < 6; i++) { const hd = this.houses[i]?.door; if (!hd) continue; const d = Math.hypot(pp.x - hd.x, pp.z - hd.z); if (d < bestD) { bestD = d; bestDoor = i; } }
    const gar = this.houses[0]?.garage ?? { x: CX, z: CZ };
    const garD = Math.hypot(pp.x - gar.x, pp.z - gar.z);
    if (bestDoor >= 0) {
      this.setHint(this.unlocked[bestDoor] ? `E - Lock house ${bestDoor + 1}` : `E - Ring doorbell - house ${bestDoor + 1}`);
      if (g.input.pressed('KeyE')) {
        this.unlocked[bestDoor] = !this.unlocked[bestDoor];
        if (this.unlocked[bestDoor]) { this.entered = bestDoor; g.bus.emit('toast', { big: `HOUSE ${bestDoor + 1} OPEN`, small: 'Walk in - living room, kitchen, bedroom, bath and garage' }); }
        else { if (this.entered === bestDoor) this.entered = -1; g.bus.emit('toast', { big: `HOUSE ${bestDoor + 1} LOCKED`, small: '' }); }
      }
    } else if (poolD >= 3.2 && poolD <= 7) {
      this.setHint(this.poolBonusT > 0 ? 'Pool - bonus already active' : 'E - Swim pass - 10 dollars (+10 HP, 5 min cash bonus)');
      if (g.input.pressed('KeyE') && this.poolBonusT <= 0) {
        if (g.player.cash < 10) g.bus.emit('toast', { big: 'NO MONEY', small: 'A swim pass costs 10 dollars' });
        else { this.pay(-10, 'Pool pass'); g.player.health = Math.min(100, g.player.health + 10); this.poolBonusT = 300; this.swims++; g.bus.emit('toast', { big: 'SPLASH!', small: '+10 HP - cash bonus for 5 minutes' }); }
      }
    } else if (bbqD < 3) {
      this.setHint('E - BBQ shift (5 min, 8 burgers)');
      if (g.input.pressed('KeyE')) this.startBbq();
    } else if (garD < 3) {
      this.setHint('E - Moving-sofa job at the garage');
      if (g.input.pressed('KeyE')) this.startSofa();
    } else this.setHint('');
  }
}

import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import RAPIER from '@dimforge/rapier3d-compat';
import type { Game, System, Blip } from '../core/Game';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';
import { CharacterModel, MODELS, randomLook, type Look } from '../entities/CharacterModel';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { crowd, type Crowd } from '../render/PeopleKit';
import { bladeGeometry, gear, NOWHERE } from '../render/FolkGear';
import { PAY } from './Bank';
import { BeltGround } from '../world/BeltGround';

// Relocated S3178: the old ice (-452, -524) stood on the produce terminal (-463, -533), so market stalls, crates and a lorry stood on the ice.
// Now at (-500, -610), checked with `node tools/near.mjs -500 -610 60`: ground y 0, flat, nearest feature 53 m.
// Show spot: -536,9,-610,2,-500,2,-610 (high west of the rink, looking east over the low boards at the whole ice).
const CX = -500, CZ = -610;
const HW = 24, HD = 13; // rink half-extents: x -524..-476, z -623..-597
const OPEN_H = 16, CLOSE_H = 20; // day rampage 16:00-20:00; night shadow mode 20:00-02:00 (isNight)
const RAMPAGE_TIME = 180;
const NEAR = 300;
const HIT_RANGE = 3.4;
const ZONES: { x: number; z: number }[] = [
  { x: CX - 19, z: CZ - 8 }, { x: CX, z: CZ - 8 }, { x: CX + 19, z: CZ - 8 },
  { x: CX - 19, z: CZ + 8 }, { x: CX + 19, z: CZ + 8 },
];
const ZAM_KINDS = ['delivery', 'van', 'suv', 'truck'];

interface Skater {
  model: CharacterModel;
  x: number; z: number; yaw: number;
  state: 'skate' | 'fly' | 'recover';
  vx: number; vz: number; t: number;
  zone: number; tx: number; tz: number;
}

const _f = new THREE.Vector3();
const _v = new THREE.Vector3();
const _m4 = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _e = new THREE.Euler();
const _p3 = new THREE.Vector3();
const _s3 = new THREE.Vector3();
const MAX_CRACKS = 128;
interface CrackSeg { x: number; z: number; ang: number; len: number }
const _geo: THREE.BufferGeometry[] = [];

export class IceRinkRampage implements System {
  static anchor = { x: CX, z: CZ, r: 140 };
  static spot = [-528, 3.2, -600, -505, 1.0, -611];

  private group = new THREE.Group();
  private disposed = false;
  private active = false;
  private night = false;
  private prevRideX = CX;
  private prevRideZ = CZ;
  private shadowIdle = true;
  private timeLeft = 0;
  private acc = 0;
  private zonesDone: boolean[] = ZONES.map(() => false);
  private skaters: Skater[] = [];
  private zamboni: Vehicle | null = null;
  private zoneRings: ReturnType<typeof inst.add>[] = [];
  private startRing: ReturnType<typeof inst.add> | null = null;
  private centreRing: ReturnType<typeof inst.add> | null = null;
  private colliders: RAPIER.Collider[] = [];
  private blip: Blip = { x: CX, z: CZ, color: '#7fe8ff', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private chain = 0;
  private lastScatter = -10;
  private chainPaid = false;
  private wallCd = 0;
  private prevInside = true;
  private slideStreak = 0;
  private slideToasts = 0;
  private scatteredTotal = 0;
  private bestChain = 0;
  private crackBatch: InstBatch | null = null;
  private cracks: CrackSeg[] = [];
  private heroZamboni: THREE.Group | null = null;
  private railChain = 0;
  private lastRailAt = -10;
  private slideAcc = 0;
  private railSlides = 0;
  private belt: BeltGround | null = null;
  private iceMat: THREE.MeshStandardMaterial | null = null;
  private tintNight = false;
  private folk: Crowd | null = null;
  private blades: THREE.InstancedMesh | null = null;
  private marks: InstBatch | null = null;
  private centreCircle: ReturnType<typeof inst.add> | null = null;
  private folkTime = 0;
  private folkDist: number[] = [];
  private folkSpeed: number[] = [];
  private folkLane: number[] = [];
  private _bm = new THREE.Matrix4();

  constructor(private game: Game) {
    (game as any).iceRinkRampage = this;
    this.group.name = 'ice-rink-rampage';
    game.gfx.scene.add(this.group);
    this.buildRink();
    this.buildPalace();
    this.buildBoards();
    this.buildHeroZamboni();
    this.buildIceDressing();
    this.buildFolkSkaters();
    this.spawnZamboni();
    this.startRing = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 6, color: 0x7fe8ff, owner: this.group });
    this.centreRing = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 4, color: 0xffd23f, owner: this.group });
    for (const zn of ZONES) {
      this.zoneRings.push(inst.add('ring', { x: zn.x, y: 0.06, z: zn.z, scale: 8, color: 0xff8a2a, owner: this.group }));
    }
    this.crackBatch = inst.batch('box', MAX_CRACKS, { owner: this.group, color: 0xdff6ff });
    this.crackBatch.count = 0;

    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#bfeaff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
    const phone = (this.game as any).phone;
    if (phone && typeof phone.registerApp === 'function') {
      phone.registerApp({
        key: 'icerink', name: 'ICE RINK', glyph: 'I', bg: '#1b6fa6',
        rows: () => [
          { t: 'Ice Rink Rampage', s: this.active ? `${this.zonesDone.filter(Boolean).length}/5 zones - ${Math.max(0, Math.ceil(this.timeLeft))}s left` : this.isNight() ? 'Night shadow mode 20:00-02:00' : `Open ${OPEN_H}:00-${CLOSE_H}:00`, c: '#7fe8ff' },
          { t: 'Start a rampage', s: `${PAY.gig} dollars for all 5 zones`, act: () => this.start() },
        ],
      });
    }
    this.belt = new BeltGround(game.gfx.scene, { name: 'ICE RINK', x0: -534, x1: -466, z0: -633, z1: -584, hole: [-528.5, -471.5, -627.5, -592.5], gate: ['n', -500], path: [[-500, -715]], floor: 'paving', edge: 'hedge', trees: [[-538, -631], [-462, -631], [-538, -586], [-538, -608]], tree: 'pine', people: [[-502, -632, 0.1], [-501, -631, -2.4], [-495, -632, -0.2], [-505, -631, 1.7]] });
    this.buildSnowman();
  }

  private buildSnowman() {
    const x = -493, z = -630;
    let gy = 0;
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) gy = y; } catch { /* flat */ }
    const parts: THREE.BufferGeometry[] = [];
    const add = (g: THREE.BufferGeometry, px: number, py: number, pz: number, hex: number) => {
      const n = g.toNonIndexed(); n.deleteAttribute('uv');
      const c = new THREE.Color(hex); const a = new Float32Array(n.getAttribute('position').count * 3);
      for (let i = 0; i < a.length; i += 3) { a[i] = c.r; a[i + 1] = c.g; a[i + 2] = c.b; }
      n.setAttribute('color', new THREE.BufferAttribute(a, 3));
      n.translate(px, py, pz); parts.push(n);
    };
    add(new THREE.SphereGeometry(0.46, 14, 11), x, gy + 0.42, z, 0xf4f8fb);
    add(new THREE.SphereGeometry(0.34, 14, 11), x, gy + 1.02, z, 0xeef4f8);
    add(new THREE.SphereGeometry(0.26, 14, 11), x, gy + 1.48, z, 0xf4f8fb);
    add(new THREE.SphereGeometry(0.045, 8, 6), x - 0.1, gy + 1.55, z + 0.23, 0x1c1f24);
    add(new THREE.SphereGeometry(0.045, 8, 6), x + 0.1, gy + 1.55, z + 0.23, 0x1c1f24);
    add(new THREE.ConeGeometry(0.06, 0.2, 8), x, gy + 1.44, z + 0.26, 0xcc7a2e);
    add(new THREE.SphereGeometry(0.05, 8, 6), x, gy + 1.36, z + 0.44, 0xd8322a);
    add(new THREE.BoxGeometry(0.42, 0.1, 0.42), x, gy + 1.78, z, 0xd8322a);
    add(new THREE.BoxGeometry(0.48, 0.1, 0.48), x, gy + 1.68, z, 0x8a8d90);
    for (let i = 0; i < 4; i++) add(new THREE.BoxGeometry(0.09, 0.18, 0.09), x - 0.15 + i * 0.1, gy + 1.92, z, 0xd8322a);
    add(new THREE.BoxGeometry(0.06, 0.5, 0.06), x + 0.42, gy + 1.05, z, 0x2a2f36);
    add(new THREE.BoxGeometry(0.06, 0.5, 0.06), x - 0.42, gy + 1.05, z, 0x2a2f36);
    const stick = new THREE.CylinderGeometry(0.025, 0.025, 1.4, 7); stick.rotateZ(0.25);
    add(stick, x + 0.55, gy + 0.7, z + 0.15, 0x6b4a33);
    add(new THREE.BoxGeometry(0.3, 0.04, 0.16), x + 0.82, gy + 0.12, z + 0.15, 0x6b4a33);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      const m = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85 }));
      m.castShadow = false; m.receiveShadow = true; m.matrixAutoUpdate = false; m.updateMatrix();
      m.name = 'ice-rink-snowman'; m.userData.noBatch = true; geo.translate(-x, 0, -z).rotateY(Math.PI + 0.4).translate(x, 0, z); // looks at the entrance, north
      this.group.add(m);
    }
  }

  busy(): boolean { return this.active; }

  private isNight(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= 20 || h < 2;
  }

  private openHours(): boolean {
    const h = this.game.gfx.timeOfDay;
    return (h >= OPEN_H && h < CLOSE_H) || this.isNight();
  }

  private buildRink() {
    _geo.length = 0;
    const ice = new THREE.BoxGeometry(HW * 2 + 1, 0.16, HD * 2 + 1).toNonIndexed();
    ice.translate(CX, 0.18, CZ);
    _geo.push(ice);
    const line = new THREE.BoxGeometry(0.35, 0.02, HD * 2).toNonIndexed();
    line.translate(CX, 0.27, CZ);
    _geo.push(line);
    const geo = mergeGeometries(_geo, false);
    if (geo) {
      this.iceMat = mats.unique({ color: 0xbfe6ff, roughness: 0.12, metalness: 0.08 });
      const mesh = new THREE.Mesh(geo, this.iceMat);
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      mesh.userData.hero = true;
      this.group.add(mesh);
    }
    const paint = (w: number, d: number, x: number, z: number, col: number) => { const g = new THREE.BoxGeometry(w, 0.02, d).toNonIndexed(); g.translate(x, 0.27, z); const m = new THREE.Mesh(g, mats.std({ color: col, roughness: 0.4 })); m.castShadow = false; m.matrixAutoUpdate = false; m.updateMatrix(); this.group.add(m); };
    paint(0.4, HD * 2, CX, CZ, 0xd8322a); paint(0.35, HD * 2, CX - HW + 3.5, CZ, 0x2a6fd8); paint(0.35, HD * 2, CX + HW - 3.5, CZ, 0x2a6fd8);
    paint(HW * 2, 0.35, CX, CZ - 6, 0x2a6fd8); paint(HW * 2, 0.35, CX, CZ + 6, 0x2a6fd8);
    props.add(this.group, 'neon', { x: CX, y: 4.4, z: CZ + HD + 1.2, rotY: Math.PI, text: 'ICE', color: 0x2fdc6a });
    props.add(this.group, 'neon', { x: CX + HW + 1.2, y: 4.4, z: CZ, rotY: -Math.PI / 2, text: 'ICE', color: 0x2fdc6a });
    for (const [x, z, r] of [[CX - HW - 2, CZ - HD - 1, Math.PI * 0.75], [CX + HW - 4, CZ + HD + 1, -Math.PI * 0.25], [CX - HW - 2, CZ + HD + 1, Math.PI * 0.25], [CX + HW - 4, CZ - HD - 1, -Math.PI * 0.75]] as const) props.add(this.group, 'floodlight', { x, z, rotY: r, color: 0xfff2cc });
    props.add(this.group, 'lamp', { x: CX - HW - 4, z: CZ + HD + 4, color: 0xffd98a });
    props.add(this.group, 'lamp', { x: CX + HW - 4, z: CZ - HD + 4, color: 0xffd98a });
    props.add(this.group, 'sign', { x: CX + HW - 4, z: CZ + HD + 2, rotY: -Math.PI / 2, text: 'ICE PALACE', color: 0x2fdc6a });
    props.add(this.group, 'stall', { x: CX - HW - 3.5, z: CZ, rotY: Math.PI / 2, text: 'SKATE SHOP', color: 0x2fd8ff });
    props.add(this.group, 'cones', { x: CX - 6, z: CZ + HD + 3, color: 0xff8a2a });
  }

  private merged(parts: THREE.BufferGeometry[], mat: THREE.Material, hero = false) {
    const geo = mergeGeometries(parts, false); parts.forEach((g) => g.dispose());
    if (!geo) return;
    const m = new THREE.Mesh(geo, mat); m.castShadow = false; m.receiveShadow = true; m.matrixAutoUpdate = false; m.updateMatrix();
    if (hero) m.userData.hero = true;
    this.group.add(m);
  }
  private buildPalace() {
    const stone = mats.std({ color: 0x9a938a, roughness: 0.9 });
    const stoneDk = mats.std({ color: 0x6e675f, roughness: 0.95 });
    const gold = mats.std({ color: 0xd4af37, roughness: 0.32, metalness: 0.85 });
    const roofM = mats.std({ color: 0x2f6f6a, roughness: 0.7 });
    const box = (w: number, h: number, d: number, x: number, y: number, z: number) => { const g = new THREE.BoxGeometry(w, h, d).toNonIndexed(); g.translate(x, y, z); return g; };
    const cyl = (r: number, h: number, x: number, y: number, z: number, seg = 10) => { const g = new THREE.CylinderGeometry(r, r * 1.12, h, seg).toNonIndexed(); g.translate(x, y, z); return g; };
    const cone = (r: number, h: number, x: number, y: number, z: number) => { const g = new THREE.ConeGeometry(r, h, 10).toNonIndexed(); g.translate(x, y, z); return g; };
    this.merged([box(HW * 2 + 9, 0.12, HD * 2 + 9, CX, 0.06, CZ)], stone);
    // East facade facing the show spot: stone wall, gold-trimmed arches, central arch.
    const fx = CX + HW + 2.2;
    this.merged([box(0.9, 5.4, HD * 2 + 4, fx, 2.7, CZ), box(1.4, 0.6, HD * 2 + 5, fx, 5.7, CZ), box(0.5, 1.1, HD * 2 + 4, fx + 0.35, 5.1, CZ)], stone);
    this.merged([box(0.3, 2.6, 2.6, fx + 0.55, 1.3, CZ - 9), box(0.3, 2.6, 2.6, fx + 0.55, 1.3, CZ + 9), box(0.3, 4.2, 3.4, fx + 0.55, 2.1, CZ)], stoneDk);
    this.merged([box(0.35, 0.35, 3.2, fx + 0.55, 2.85, CZ - 9), box(0.35, 0.35, 3.2, fx + 0.55, 2.85, CZ + 9), box(0.35, 0.35, 4.0, fx + 0.55, 4.35, CZ)], gold);
    // North + south colonnades: pillars with gold caps.
    const pillars: THREE.BufferGeometry[] = [], caps: THREE.BufferGeometry[] = [];
    for (let x = CX - HW - 1; x <= CX + HW + 1; x += 7) for (const z of [CZ - HD - 1.5, CZ + HD + 1.5]) { pillars.push(box(0.9, 4.4, 0.9, x, 2.2, z)); caps.push(box(1.3, 0.35, 1.3, x, 4.55, z)); }
    this.merged(pillars, stone); this.merged(caps, gold);
    // Corner towers with gold roofs (visible hero mass from every angle).
    const towers: THREE.BufferGeometry[] = [], roofs: THREE.BufferGeometry[] = [], finials: THREE.BufferGeometry[] = [];
    for (const sx of [-1, 1]) for (const sz of [-1, 1]) { const x = CX + sx * (HW + 2.6), z = CZ + sz * (HD + 2.6); towers.push(cyl(1.7, 7, x, 3.5, z)); towers.push(box(2.6, 0.5, 2.6, x, 7.2, z)); roofs.push(cone(2.1, 2.4, x, 8.9, z)); finials.push(box(0.25, 0.9, 0.25, x, 10.5, z)); }
    this.merged(towers, stoneDk); this.merged(roofs, roofM); this.merged(finials, gold);
  }
  private buildHeroZamboni() {
    const g = new THREE.Group(); g.name = 'hero-zamboni'; g.position.set(CX, 0, CZ + HD + 6); g.rotation.y = 0;
    const box = (w: number, h: number, d: number, x: number, y: number, z: number) => { const geo = new THREE.BoxGeometry(w, h, d).toNonIndexed(); geo.translate(x, y, z); return geo; };
    const body = new THREE.Mesh(mergeGeometries([box(2.1, 0.85, 4.2, 0, 0.7, 0), box(2.3, 0.18, 4.5, 0, 1.18, 0), box(1.7, 0.5, 3.8, 0, 0.35, 0)], false)!, mats.std({ color: 0x2a6fd8, roughness: 0.35, metalness: 0.45 }));
    const cab = new THREE.Mesh(mergeGeometries([box(1.8, 1.0, 2.1, 0, 1.65, -0.65), box(1.5, 0.7, 0.15, 0, 1.65, 0.45)], false)!, mats.std({ color: 0xcfeeff, roughness: 0.15, metalness: 0.3 }));
    const trim = new THREE.Mesh(mergeGeometries([box(2.15, 0.22, 0.3, 0, 0.85, 2.15), box(1.85, 0.15, 2.2, 0, 2.2, -0.65), box(2.35, 0.14, 0.55, 0, 0.12, 2.35)], false)!, mats.std({ color: 0xd4af37, roughness: 0.3, metalness: 0.85 }));
    const wheels: THREE.BufferGeometry[] = [];
    for (const sx of [-1, 1]) for (const sz of [-1, 1]) { const w = new THREE.CylinderGeometry(0.38, 0.38, 0.3, 12).toNonIndexed(); w.rotateZ(Math.PI / 2); w.translate(sx * 1.1, 0.38, sz * 1.5); wheels.push(w); }
    const tyre = new THREE.Mesh(mergeGeometries(wheels, false)!, mats.std({ color: 0x1c1f24, roughness: 0.9 }));
    for (const m of [body, cab, trim, tyre]) { m.castShadow = false; m.matrixAutoUpdate = false; m.updateMatrix(); g.add(m); }
    g.userData.hero = true; this.heroZamboni = g; this.group.add(g);
  }
  private buildBoards() {
    const wall = (w: number, d: number, x: number, z: number) => { const g = new THREE.BoxGeometry(w, 1.0, d).toNonIndexed(); g.translate(x, 0.5, z); return g; };
    const trim = (w: number, d: number, x: number, z: number) => { const g = new THREE.BoxGeometry(w, 0.18, d).toNonIndexed(); g.translate(x, 1.05, z); return g; };
    const boards = mergeGeometries([
      wall(HW * 2 + 2, 0.5, CX, CZ - HD - 0.25), wall(HW * 2 + 2, 0.5, CX, CZ + HD + 0.25),
      wall(0.5, HD * 2 + 1, CX - HW - 0.25, CZ), wall(0.5, HD * 2 + 1, CX + HW + 0.25, CZ),
    ], false);
    if (boards) {
      const m = new THREE.Mesh(boards, mats.std({ color: 0xe8eef2, roughness: 0.55 }));
      m.castShadow = false; m.receiveShadow = true; m.matrixAutoUpdate = false; m.updateMatrix();
      this.group.add(m);
    }
    const rails = mergeGeometries([
      trim(HW * 2 + 2, 0.55, CX, CZ - HD - 0.25), trim(HW * 2 + 2, 0.55, CX, CZ + HD + 0.25),
      trim(0.55, HD * 2 + 1, CX - HW - 0.25, CZ), trim(0.55, HD * 2 + 1, CX + HW + 0.25, CZ),
    ], false);
    if (rails) {
      const m = new THREE.Mesh(rails, mats.std({ color: 0xd4af37, roughness: 0.3, metalness: 0.85 }));
      m.castShadow = false; m.matrixAutoUpdate = false; m.updateMatrix();
      this.group.add(m);
    }
    // Gold top rail: a thin bright beam above the boards so the rail reads as the target.
    const top = mergeGeometries([
      trim(HW * 2 + 2, 0.55, CX, CZ - HD - 0.25), trim(HW * 2 + 2, 0.55, CX, CZ + HD + 0.25),
      trim(0.55, HD * 2 + 1, CX - HW - 0.25, CZ), trim(0.55, HD * 2 + 1, CX + HW + 0.25, CZ),
    ].map((g) => { g.translate(0, 0.28, 0); return g; }), false);
    if (top) { const m = new THREE.Mesh(top, mats.basic({ color: 0xffd75e })); m.castShadow = false; m.matrixAutoUpdate = false; m.updateMatrix(); this.group.add(m); }
    // Fence: dark posts + yellow top rail around the white boards.
    const posts: THREE.BufferGeometry[] = [];
    for (let x = CX - HW; x <= CX + HW + 0.1; x += 7) {
      for (const z of [CZ - HD - 0.25, CZ + HD + 0.25]) { const g = new THREE.BoxGeometry(0.18, 1.35, 0.18).toNonIndexed(); g.translate(x, 0.68, z); posts.push(g); }
    }
    for (let z = CZ - HD; z <= CZ + HD + 0.1; z += 7) {
      for (const x of [CX - HW - 0.25, CX + HW + 0.25]) { const g = new THREE.BoxGeometry(0.18, 1.35, 0.18).toNonIndexed(); g.translate(x, 0.68, z); posts.push(g); }
    }
    const pg = mergeGeometries(posts, false); posts.forEach((g) => g.dispose());
    if (pg) { const m = new THREE.Mesh(pg, mats.std({ color: 0x2a2f36, roughness: 0.6, metalness: 0.4 })); m.castShadow = false; m.matrixAutoUpdate = false; m.updateMatrix(); this.group.add(m); }
    const mkCol = (hx: number, hy: number, hz: number, x: number, y: number, z: number) => {
      try {
        this.colliders.push(this.game.world.createCollider(
          RAPIER.ColliderDesc.cuboid(hx, hy, hz).setTranslation(x, y, z),
        ));
      } catch { /* world not ready */ }
    };
    mkCol(HW + 0.5, 0.6, 0.3, CX, 0.6, CZ - HD - 0.25);
    mkCol(HW + 0.5, 0.6, 0.3, CX, 0.6, CZ + HD + 0.25);
    mkCol(0.3, 0.6, HD + 0.5, CX - HW - 0.25, 0.6, CZ);
    mkCol(0.3, 0.6, HD + 0.5, CX + HW + 0.25, 0.6, CZ);
  }

  private buildIceDressing() {
    this.centreCircle = inst.add('ring', { x: CX, y: 0.28, z: CZ, scale: 9, color: 0x9fd8ff, owner: this.group });
    this.marks = inst.batch('box', 72, { owner: this.group, color: 0xeaf4fb });
    let seed = 12345;
    const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
    for (let i = 0; i < 72; i++) {
      const x = CX - HW + 2 + rnd() * (HW * 2 - 4), z = CZ - HD + 2 + rnd() * (HD * 2 - 4);
      _e.set(0, rnd() * Math.PI * 2, 0); _q.setFromEuler(_e);
      _m4.compose(_p3.set(x, 0.275, z), _q, _s3.set(0.045, 0.012, 1.1 + rnd() * 1.3));
      this.marks.setMatrixAt(i, _m4);
    }
    this.marks.count = 72;
    const masts: [number, number][] = [[CX - HW - 3, CZ - HD - 3], [CX + HW + 3, CZ - HD - 3], [CX + HW + 3, CZ + HD + 3], [CX - HW - 3, CZ + HD + 3]];
    const poleParts: THREE.BufferGeometry[] = [], bulbParts: THREE.BufferGeometry[] = [];
    const rod = (a: THREE.Vector3, b: THREE.Vector3, r: number, hex: number, out: THREE.BufferGeometry[]) => {
      const d = b.clone().sub(a), len = d.length();
      const g = new THREE.CylinderGeometry(r, r, len, 6).toNonIndexed();
      g.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), d.normalize()));
      const mid = a.clone().add(b).multiplyScalar(0.5);
      g.translate(mid.x, mid.y, mid.z); out.push(g); void hex;
    };
    for (const [mx, mz] of masts) {
      poleParts.push(new THREE.CylinderGeometry(0.09, 0.13, 6, 8).toNonIndexed().translate(mx, 3, mz));
      const cap = new THREE.SphereGeometry(0.16, 8, 6).toNonIndexed(); cap.translate(mx, 6.05, mz); bulbParts.push(cap);
    }
    for (let s = 0; s < 4; s++) {
      const [ax, az] = masts[s], [bx, bz] = masts[(s + 1) % 4];
      for (let k = 1; k < 9; k++) {
        const t = k / 9, sag = Math.sin(t * Math.PI) * 1.1;
        const x = ax + (bx - ax) * t, z = az + (bz - az) * t, y = 5.9 - sag;
        const prev = k === 1 ? new THREE.Vector3(ax, 5.9, az) : new THREE.Vector3(ax + (bx - ax) * ((k - 1) / 9), 5.9 - Math.sin(((k - 1) / 9) * Math.PI) * 1.1, az + (bz - az) * ((k - 1) / 9));
        rod(prev, new THREE.Vector3(x, y, z), 0.015, 0x22262c, poleParts);
        const bulb = new THREE.SphereGeometry(0.07, 8, 6).toNonIndexed(); bulb.translate(x, y - 0.09, z); bulbParts.push(bulb);
      }
    }
    const mk = (parts: THREE.BufferGeometry[], mat: THREE.Material) => {
      const geo = mergeGeometries(parts, false); parts.forEach((g) => g.dispose());
      if (!geo) return; const m = new THREE.Mesh(geo, mat); m.castShadow = false; m.matrixAutoUpdate = false; m.updateMatrix(); this.group.add(m);
    };
    mk(poleParts, mats.std({ color: 0x2a2f36, roughness: 0.6, metalness: 0.4 }));
    mk(bulbParts, mats.std({ color: 0xffc873, emissive: 0xffb347, emissiveIntensity: 1.6, roughness: 0.4 }));
  }

  private buildFolkSkaters() {
    const coats = [0xb03a2e, 0x2a6fd8, 0x2f9e5f, 0xd88a1e, 0x7a4fc9, 0xe8e4da, 0x3a6ea5, 0xc94f7c, 0x4a5568, 0x8a5a2b];
    this.folk = crowd('casual', 10, {
      owner: this.group, act: 'blade', sport: true,
      look: (i) => ({
        bag: null, dress: false, sleeves: 'long', legs: 'long', shoes: 0x22262c,
        top: coats[i % coats.length], bottom: 0x232d42, jacket: coats[(i + 3) % coats.length],
        hat: 'beanie', hatColor: coats[(i + 5) % coats.length], scarf: coats[(i + 1) % coats.length],
      }),
    });
    this.blades = gear(bladeGeometry(), 20, this.group, 'ice-rink-blades', (i) => coats[(i >> 1) % coats.length]);
    this.folk.after = () => {
      if (!this.folk || !this.blades) return;
      let n = 0;
      for (let i = 0; i < 10; i++) for (const part of [1, 2] as const) {
        if (this.folk.hand(i, this._bm, part)) this.blades.setMatrixAt(n++, this._bm);
        else this.blades.setMatrixAt(n++, NOWHERE);
      }
      this.blades.instanceMatrix.needsUpdate = true;
    };
    for (let i = 0; i < 10; i++) {
      this.folkLane.push(i === 1 ? 0 : i % 3);
      this.folkSpeed.push(i === 1 ? 3.2 : 3.2 + (i % 4) * 0.5);
      this.folkDist.push(i === 1 ? -1 : (i * 17.3) % 120);
    }
  }

  private folkPoint(lane: number, d: number): { x: number; z: number; yaw: number } {
    const hx = HW - 3 - lane * 2.5, hz = HD - 3 - lane * 2;
    const w = hx * 2, h = hz * 2, per = 2 * (w + h);
    d = ((d % per) + per) % per;
    if (d < w) return { x: -hx + d, z: -hz, yaw: Math.PI / 2 };
    if (d < w + h) return { x: hx, z: -hz + (d - w), yaw: 0 };
    if (d < 2 * w + h) return { x: hx - (d - w - h), z: hz, yaw: -Math.PI / 2 };
    return { x: -hx, z: hz - (d - 2 * w - h), yaw: Math.PI };
  }

  private updateFolkSkaters(dt: number) {
    if (!this.folk) return;
    this.folkTime += dt;
    for (let i = 0; i < 9; i++) {
      this.folkDist[i] += this.folkSpeed[i] * dt;
      const p = this.folkPoint(this.folkLane[i], this.folkDist[i]);
      this.folk.setAt(i, CX + p.x, 0.26, CZ + p.z, p.yaw);
    }
    this.folk.setAt(9, CX - 8 + Math.sin(this.folkTime * 0.8) * 0.14, 0.26, CZ + HD - 1.4, Math.PI);
    if (this.blades) this.blades.visible = this.folk.ready;
  }

  private spawnZamboni() {
    if (typeof (this.game as any).spawnVehicle !== 'function') return;
    for (const kind of ZAM_KINDS) { if (!(kind in VEHICLE_SPECS)) continue;
      try { const v = this.game.spawnVehicle(kind, new THREE.Vector3(CX, 0.9, CZ), 0, 0x2a6fd8); v.input.handbrake = true; (v as any).powerScale = 1.35; try { v.bodyMat.color.setHex(0x2a6fd8); } catch {} this.zamboni = v; return; } catch {} }
  }

  private spawnSkaters() {
    for (let i = 0; i < 3; i++) {
      const female = i % 2 === 1;
      const model = new CharacterModel(MODELS[female ? 'woman' : 'man']);
      model.applyLook(randomLook('casual', female, () => 0.2 + i * 0.11));
      model.whenReady.then(() => { if (!this.disposed) model.play('idle', 0); }).catch(() => {});
      const zn = ZONES[i % ZONES.length];
      const s: Skater = {
        model, x: zn.x + (i % 2 ? 2.5 : -2.5), z: zn.z + (i % 3 - 1) * 2, yaw: Math.random() * Math.PI * 2,
        state: 'skate', vx: 0, vz: 0, t: 0, zone: i % ZONES.length, tx: zn.x, tz: zn.z,
      };
      model.object.position.set(s.x, 0, s.z);
      model.object.rotation.y = s.yaw;
      this.group.add(model.object);
      this.skaters.push(s);
    }
  }

  private clearSkaters() {
    for (const s of this.skaters) this.group.remove(s.model.object);
    this.skaters.length = 0;
  }

  private zamboniPos(out: THREE.Vector3): THREE.Vector3 | null {
    if (this.zamboni && !this.zamboni.destroyed) return out.copy(this.zamboni.position);
    return null;
  }

  private zamboniSpeed(): number {
    if (this.zamboni && !this.zamboni.destroyed) return Math.abs(this.zamboni.speed);
    return 0;
  }

  private nearCrack(x: number, z: number, r: number): boolean {
    for (const c of this.cracks) if ((c.x - x) ** 2 + (c.z - z) ** 2 < r * r) return true;
    return false;
  }

  // Hit-only crack: radiate segments from the impact; a hit near an old crack spreads it wider.
  private crackAt(x: number, z: number, dirAng: number) {
    if (!this.crackBatch) return;
    const spread = this.nearCrack(x, z, 6) ? 9 : 5;
    for (let i = 0; i < spread; i++) {
      if (this.cracks.length >= MAX_CRACKS) break;
      const ang = dirAng + (i / spread) * Math.PI * 2 + (Math.random() - 0.5) * 0.5;
      const len = 2.2 + Math.random() * 2.4;
      const mx = x + Math.cos(ang) * len * 0.5, mz = z + Math.sin(ang) * len * 0.5;
      this.cracks.push({ x: mx, z: mz, ang, len });
      const idx = this.cracks.length - 1;
      _e.set(0, -ang, 0); _q.setFromEuler(_e);
      _m4.compose(_p3.set(mx, 0.21, mz), _q, _s3.set(0.16, 0.03, len));
      this.crackBatch.setMatrixAt(idx, _m4);
    }
    this.crackBatch.count = this.cracks.length;
  }

  private makeShadowSkater() {
    const s = this.skaters[0];
    if (!s) return;
    const dark: Look = { skin: 0x0b0b12, hair: 'Hair_Buzzed', hairColor: 0x0b0b12, top: 0x11131a, bottom: 0x0d0f16, shoes: 0x0b0b12, sleeves: 'long', legs: 'long', jacket: 0x0b0b12, face: 'mask', accColor: 0x11131a };
    s.model.applyLook(dark);
    s.state = 'skate';
    s.x = ZONES[0].x; s.z = ZONES[0].z;
    try { s.model.play('idle', 0); } catch { /* clip missing */ }
  }

  start() {
    if (this.active || this.disposed) return;
    this.night = this.isNight();
    if (!this.zamboni || this.zamboni.destroyed) this.spawnZamboni();
    this.clearSkaters();
    this.spawnSkaters();
    if (this.night) this.makeShadowSkater();
    const rv = this.game.player.vehicle;
    this.prevRideX = rv && !rv.destroyed ? rv.position.x : this.game.player.position.x;
    this.prevRideZ = rv && !rv.destroyed ? rv.position.z : this.game.player.position.z;
    this.shadowIdle = true;
    this.startRing?.setColor(this.night ? 0x8a7bff : 0x7fe8ff);
    this.centreRing?.setColor(this.night ? 0x8a7bff : 0xffd23f);
    this.zonesDone = ZONES.map(() => false);
    this.zoneRings.forEach((h) => h.setColor(0xff8a2a));
    this.active = true;
    this.timeLeft = RAMPAGE_TIME;
    this.acc = 0;
    this.chain = 0; this.lastScatter = -10; this.chainPaid = false; this.wallCd = 0; this.slideStreak = 0; this.slideToasts = 0; this.scatteredTotal = 0; this.bestChain = 0; this.prevInside = true;
    this.railChain = 0; this.lastRailAt = -10; this.slideAcc = 0; this.railSlides = 0;
    this.cracks.length = 0; if (this.crackBatch) this.crackBatch.count = 0;
    this.game.bus.emit('mission', { kind: 'start', id: 'ice-rink-rampage', text: this.night ? 'Shadow rampage - the dark skater only moves when you move' : 'Scatter all 5 zones - crack the ice, aim for cracks, aim for the gold rail and chain the slide' });
    this.game.hud.toast(this.night ? 'SHADOW RAMPAGE' : 'ICE RAMPAGE', this.night ? 'The dark skater only moves when you move - same 5 zones, same payout' : 'Drive the Zamboni - one hit can scatter the whole rink');
  }

  stop() {
    if (!this.active) return;
    this.active = false;
    this.night = false;
    this.clearSkaters();
    this.setHud('');
  }

  private endRampage(success: boolean) {
    const was = this.active;
    this.active = false;
    this.night = false;
    this.clearSkaters();
    this.setHud('');
    if (!was) return;
    if (success) {
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'ice rink rampage - all 5 zones' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'ice-rink-rampage' });
      this.game.hud.toast('RINK CLEARED!', `All 5 zones scattered - bonus ${PAY.gig} dollars`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'ice-rink-rampage' });
      this.game.hud.toast('RAMPAGE OVER', `Zones ${this.zonesDone.filter(Boolean).length}/5 - the ice froze over`);
    }
  }

  private scatter(s: Skater, vx: number, vz: number, byZamboni: boolean) {
    if (s.state !== 'skate') return;
    const len = Math.hypot(vx, vz) || 1;
    const power = byZamboni ? Math.max(7, this.zamboniSpeed() * 0.9 + 5) : Math.max(6, Math.hypot(vx, vz) * 0.9);
    s.vx = (vx / len) * power + (Math.random() - 0.5) * 2;
    s.vz = (vz / len) * power + (Math.random() - 0.5) * 2;
    s.state = 'fly';
    s.t = 1.4;
    const onCrack = this.nearCrack(s.x, s.z, 2.6);
    if (onCrack) { s.vx *= 1.35; s.vz *= 1.35; }
    const railDist = Math.min(s.x - (CX - HW), CX + HW - s.x, s.z - (CZ - HD), CZ + HD - s.z);
    if (railDist < 8 && (s.vx * (s.x - CX) + s.vz * (s.z - CZ)) > 0) { s.vx *= 1.3; s.vz *= 1.3; }
    this.crackAt(s.x, s.z, Math.atan2(vz, vx));
    try { s.model.play('fall', 0.05, true); } catch { /* clip missing */ }
    if (onCrack) this.game.hud.toast('CRACK SHOT!', 'Hit on cracked ice - extra scatter');
    if (!this.active) return;
    this.scatteredTotal++;
    this.game.bus.emit('cash', { amount: PAY.petty, reason: 'skater scattered' });
    const now = this.game.time;
    if (now - this.lastScatter < 2.5) this.chain++; else this.chain = 1;
    this.lastScatter = now;
    this.bestChain = Math.max(this.bestChain, this.chain);
    if (this.chain >= 3 && !this.chainPaid) {
      this.chainPaid = true;
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'ice rink chain of 3' });
      this.game.wanted.addHeat(15);
      this.game.hud.toast(`CHAIN x${this.chain}!`, `Three skaters at once - bonus ${PAY.job} dollars`);
    } else if (this.chain < 3) {
      this.game.hud.toast('SKATER DOWN', `+${PAY.petty} dollars - chain ${this.chain}/3`);
    }
    for (let i = 0; i < ZONES.length; i++) {
      if (this.zonesDone[i]) continue;
      if ((s.x - ZONES[i].x) ** 2 + (s.z - ZONES[i].z) ** 2 < 81) {
        this.zonesDone[i] = true;
        this.zoneRings[i]?.setColor(0x3cdc5a);
        this.game.hud.toast(`ZONE ${this.zonesDone.filter(Boolean).length}/5`, 'Zone scattered - follow the blip');
        break;
      }
    }
    if (this.zonesDone.every(Boolean)) this.endRampage(true);
  }

  private tick() {
    this.timeLeft -= 1;
    if (this.timeLeft <= 0) { this.endRampage(false); return; }
    const v = this.zamboni;
    if (v && !v.destroyed && this.game.player.vehicle === v && Math.abs(v.speed) > 7 && v.slip > 0.25) {
      if (++this.slideStreak === 3 && this.slideToasts < 2) { this.slideToasts++; this.game.hud.toast('ICING SLIDE', 'Steer into the slide - brakes only kill it'); }
    } else this.slideStreak = 0;
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  // 10 Hz, active runs only: a flying skater that reaches a rail clings and slides along it.
  private checkRails() {
    for (const s of this.skaters) {
      if (s.state !== 'fly' || Math.hypot(s.vx, s.vz) < 3) continue;
      const onX = s.x <= CX - HW + 1.1 || s.x >= CX + HW - 1.1;
      const onZ = s.z <= CZ - HD + 1.1 || s.z >= CZ + HD - 1.1;
      if (!onX && !onZ) continue;
      if (this.game.time - this.lastRailAt < 2.5) this.railChain++; else this.railChain = 1;
      this.lastRailAt = this.game.time; this.railSlides++;
      s.t = Math.max(s.t, 0.9);
      if (onX) { s.x = s.x < CX ? CX - HW + 1 : CX + HW - 1; s.vx = -s.vx * 0.35; s.vz = Math.sign(s.vz || 1) * Math.max(Math.abs(s.vz) * 0.7, 5); }
      else { s.z = s.z < CZ ? CZ - HD + 1 : CZ + HD - 1; s.vz = -s.vz * 0.35; s.vx = Math.sign(s.vx || 1) * Math.max(Math.abs(s.vx) * 0.7, 5); }
      s.yaw = Math.atan2(s.vx, s.vz);
      if (this.railChain >= 2) { this.game.bus.emit('cash', { amount: this.railChain >= 3 ? PAY.gig : PAY.job, reason: `rail slide chain x${this.railChain}` }); this.game.wanted.addHeat(10); }
      else this.game.bus.emit('cash', { amount: PAY.petty, reason: 'rail slide' });
      this.game.hud.toast(this.railChain >= 2 ? `RAIL SLIDE x${this.railChain}!` : 'RAIL SLIDE!', this.railChain >= 2 ? `Chain the slide along the rail - +${this.railChain >= 3 ? PAY.gig : PAY.job} dollars` : 'Aim hits at the rail - slide along it for a chain');
      try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: _v.set(s.x, 1, s.z) }); } catch { /* optional */ }
    }
  }
  private updateSkaters(dt: number, zp: THREE.Vector3 | null, zSpeed: number) {
    if (!this.skaters.length) return;
    // Night shadow skater (skaters[0]): mirrors the player's travel at 85%, frozen while the player is still.
    const rv = this.game.player.vehicle;
    const rideX = rv && !rv.destroyed ? rv.position.x : this.game.player.position.x;
    const rideZ = rv && !rv.destroyed ? rv.position.z : this.game.player.position.z;
    const moveX = rideX - this.prevRideX, moveZ = rideZ - this.prevRideZ;
    const moving = moveX * moveX + moveZ * moveZ > 0.0004;
    for (let i = 0; i < this.skaters.length; i++) {
      const s = this.skaters[i];
      if (this.night && this.active && i === 0 && s.state === 'skate') {
        if (moving) {
          this.shadowIdle = false;
          s.x = Math.max(CX - HW + 1, Math.min(CX + HW - 1, s.x + moveX * 0.85));
          s.z = Math.max(CZ - HD + 1, Math.min(CZ + HD - 1, s.z + moveZ * 0.85));
          s.yaw = Math.atan2(moveX, moveZ);
          try { s.model.locomote(Math.hypot(moveX, moveZ) / Math.max(dt, 0.001) * 0.85, 0.15); } catch {}
        } else if (!this.shadowIdle) { this.shadowIdle = true; try { s.model.play('idle', 0.1); } catch {} }
      } else if (s.state === 'fly') {
        s.t -= dt; const decay = Math.max(0, 1 - 1.6 * dt); s.vx *= decay; s.vz *= decay; s.x += s.vx * dt; s.z += s.vz * dt;
        if (s.x < CX - HW + 1) { s.x = CX - HW + 1; s.vx = Math.abs(s.vx) * 0.5; }
        if (s.x > CX + HW - 1) { s.x = CX + HW - 1; s.vx = -Math.abs(s.vx) * 0.5; }
        if (s.z < CZ - HD + 1) { s.z = CZ - HD + 1; s.vz = Math.abs(s.vz) * 0.5; }
        if (s.z > CZ + HD - 1) { s.z = CZ + HD - 1; s.vz = -Math.abs(s.vz) * 0.5; }
        if (s.t <= 0) { s.state = 'recover'; s.t = 0.8; try { s.model.play('idle', 0.1); } catch {} }
        if (this.active) for (const o of this.skaters) if (o !== s && o.state === 'skate' && (o.x - s.x) ** 2 + (o.z - s.z) ** 2 < 7.3) this.scatter(o, s.vx, s.vz, false);
      } else if (s.state === 'recover') {
        if ((s.t -= dt) <= 0) { s.state = 'skate'; s.zone = (s.zone + 1 + Math.floor(Math.random() * 2)) % ZONES.length; const zn = ZONES[s.zone]; s.tx = zn.x; s.tz = zn.z; }
      } else {
        const dx = s.tx - s.x, dz = s.tz - s.z;
        const d2 = dx * dx + dz * dz;
        if (d2 < 2.25) { s.zone = Math.floor(Math.random() * ZONES.length); const zn = ZONES[s.zone]; s.tx = zn.x + (Math.random() - 0.5) * 8; s.tz = zn.z + (Math.random() - 0.5) * 8; }
        else { let off = Math.atan2(dx, dz) - s.yaw; while (off > Math.PI) off -= Math.PI * 2; while (off < -Math.PI) off += Math.PI * 2; s.yaw += off * Math.min(1, dt * 4); s.x += Math.sin(s.yaw) * 2.3 * dt; s.z += Math.cos(s.yaw) * 2.3 * dt; try { s.model.locomote(2.3, 0.15); } catch {} }
      }
      s.model.object.position.set(s.x, 0, s.z);
      s.model.object.rotation.y = s.yaw;
      s.model.update(dt);
      // Zamboni hit: direct hit, or a longer reach when the skater stands on cracked ice - aim for the crack.
      if (this.active && zp && zSpeed > 4 && s.state === 'skate') {
        const d2 = (s.x - zp.x) ** 2 + (s.z - zp.z) ** 2;
        if (d2 < HIT_RANGE * HIT_RANGE || (d2 < 21 && this.nearCrack(s.x, s.z, 2.6))) {
          this.scatter(s, s.x - zp.x, s.z - zp.z, true);
        }
      }
    }
    this.prevRideX = rideX;
    this.prevRideZ = rideZ;
  }

  fixedUpdate(dt: number) {
    const v = this.zamboni;
    if (!v || v.destroyed || !v.body.isValid()) return;
    const t = v.body.translation();
    if (t.x < CX - HW - 2 || t.x > CX + HW + 2 || t.z < CZ - HD - 2 || t.z > CZ + HD + 2) return;
    // Ice: keep most of the forward and lateral velocity every physics step - the car slides forever.
    const fwd = v.forward(_f);
    const fx = fwd.x, fz = fwd.z;
    const lv = v.body.linvel();
    const vf = lv.x * fx + lv.z * fz;
    const vl = lv.x * fz - lv.z * fx;
    v.body.setLinvel({ x: fx * vf * 0.999 + fz * vl * 0.998, y: lv.y, z: fz * vf * 0.999 - fx * vl * 0.998 }, true);
    void dt;
  }

  update(dt: number) {
    this.belt?.tick(this.game);
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) return;
    const d = Math.min(dt, 0.05);
    this.updateFolkSkaters(d);
    const nightNow = this.isNight();
    if (nightNow !== this.tintNight && this.iceMat) {
      this.tintNight = nightNow;
      this.iceMat.color.setHex(nightNow ? 0x33507e : 0xbfe6ff);
      this.iceMat.emissive.setHex(nightNow ? 0x1a2f52 : 0x000000);
    }
    const zp = this.zamboniPos(_v);
    const zSpeed = this.zamboniSpeed();
    if (this.active && zp) {
      this.wallCd -= d;
      const inside = zp.x >= CX - HW && zp.x <= CX + HW && zp.z >= CZ - HD && zp.z <= CZ + HD;
      if (this.prevInside && !inside && zSpeed > 3 && this.wallCd <= 0) {
        this.wallCd = 2;
        this.timeLeft = Math.max(1, this.timeLeft - 10);
        this.game.hud.toast('WALL HIT', 'Cost 10 seconds - stay on the ice');
        try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: _v.set(zp.x, 1, zp.z) }); } catch { /* audio optional */ }
      }
      this.prevInside = inside;
      if (this.chainPaid && this.game.time - this.lastScatter > 2.5) this.chainPaid = false;
    }
    if (this.active) { this.slideAcc += d; if (this.slideAcc >= 0.1) { this.slideAcc = 0; this.checkRails(); } }
    this.updateSkaters(d, zp, zSpeed);
    if (this.active) {
      this.setHud(`${this.night ? 'SHADOW' : 'ICE'} RAMPAGE ${this.zonesDone.filter(Boolean).length}/5 zones - ${Math.max(0, Math.ceil(this.timeLeft))}s - cracks ${this.cracks.length}`);
      this.acc += d;
      if (this.acc >= 1) { this.acc -= 1; this.tick(); if (!this.active) return; }
      const next = ZONES.findIndex((_, i) => !this.zonesDone[i]);
      if (next >= 0) { this.blip.x = ZONES[next].x; this.blip.z = ZONES[next].z; }
      this.game.frameBlips.push(this.blip);
    } else { this.setHud(''); if (this.openHours()) { this.blip.x = CX; this.blip.z = CZ; this.game.frameBlips.push(this.blip); } }
    if (this.startRing) this.startRing.setVisible(!this.active && this.openHours());
    if (this.centreRing) {
      if (this.night && this.active && this.skaters[0]) { this.centreRing.set(this.skaters[0].x, 0.06, this.skaters[0].z, 4); this.centreRing.setVisible(true); }
      else this.centreRing.setVisible(!this.active);
    }
    const interact = (this.game as any).interact;
    if (!interact || typeof interact.offer !== 'function' || this.game.dead) return;
    const p = this.game.player.position;
    if (this.active) {
      const rv = this.game.player.vehicle; const hx = rv && !rv.destroyed ? rv.position.x : p.x; const hz = rv && !rv.destroyed ? rv.position.z : p.z;
      for (const s of this.skaters) if (s.state === 'skate' && (s.x - hx) ** 2 + (s.z - hz) ** 2 < 36) {
        interact.offer({ id: 'ice-rink-hit', x: s.x, y: 1, z: s.z, r: 6, priority: 4, vehicleOk: true, label: 'Hit skater - aim for the rail', act: () => this.scatter(s, s.x - hx, s.z - hz, false) });
        break;
      }
      return;
    }
    if (this.openHours() && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 49) {
      interact.offer({
        id: 'ice-rink-rampage-start', x: CX, y: 1, z: CZ, r: 6, priority: 3, vehicleOk: true,
        label: this.isNight() ? `Start shadow rampage - ${PAY.gig} dollars, shadow skater only moves when you move` : `Start ice rink rampage - ${PAY.gig} dollars for all 5 zones`,
        act: () => this.start(),
      });
    }
  }

  debug() { return { active: this.active, visible: this.group.visible, night: this.night, zones: this.zonesDone.filter(Boolean).length, skaters: this.skaters.length, timeLeft: Math.max(0, Math.ceil(this.timeLeft)), open: this.openHours(), scattered: this.scatteredTotal, bestChain: this.bestChain, cracks: this.cracks.length, hasZamboni: !!this.zamboni && !this.zamboni.destroyed }; }

  dispose() {
    this.belt?.dispose(); this.belt = null;
    this.disposed = true;
    this.folk?.dispose(); this.folk = null;
    this.centreCircle?.remove(); this.centreCircle = null;
    this.marks?.dispose(); this.marks = null;
    this.stop();
    if (this.zamboni && !this.zamboni.destroyed && this.game.player.vehicle !== this.zamboni) { try { this.game.removeVehicle(this.zamboni); } catch {} }
    this.zamboni = null;
    this.clearSkaters();
    this.crackBatch?.dispose(); this.crackBatch = null;
    if (this.heroZamboni) { this.group.remove(this.heroZamboni); this.heroZamboni = null; }
    for (const c of this.colliders) { try { this.game.world.removeCollider(c, false); } catch { /* gone */ } }
    this.colliders.length = 0;
    this.startRing?.remove();
    this.centreRing?.remove();
    for (const h of this.zoneRings) h.remove();
    this.zoneRings.length = 0;
    this.hud?.remove();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh) m.geometry.dispose();
    });
    delete (this.game as any).iceRinkRampage;
  }
}

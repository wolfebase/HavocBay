/**
 * S177 — Tidewater Tennis Club. A 44 x 30 m outdoor club at block centre
 * (46, 525): two floodlit courts with 12 instanced players in rolling rallies,
 * a clubhouse, pro shop, drinks cart, ball rack and 4 umpire chairs. Rent a
 * racket at the pro shop (10 dollars, 10 real minutes) and win 6 rallies in
 * 5 minutes by moving along the baseline with A/D and hitting with E when a
 * ball crosses your line; feed 6 marked balls at the rack for a coaching
 * shift. Open 09:00-23:00, floodlights on at night.
 * One merged kit mesh + one people InstancedMesh + one ball InstancedMesh.
 */
import * as THREE from 'three';
import { mats } from '../render/Mats';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { dressPeople, type Crowd } from '../render/PeopleKit';
import { BeltGround } from './BeltGround';

const CX = 46, CZ = 525;
const COURTS = [34, 58]; // court centres; courts run along z, nets at z = 525
const PROSHOP = { x: 46, z: 510 };
const CART = { x: 24, z: 539 };
const RACK = { x: 68, z: 539 };
const BASELINE = 536.5;
const PLAY_TIME = 300, PLAY_GOAL = 6, MISS_LIMIT = 5;
const SHIFT_TIME = 300;
const FEED_SPOTS: { x: number; z: number }[] = [
  { x: 40, z: 538 }, { x: 28, z: 534 }, { x: 22, z: 528 },
  { x: 30, z: 520 }, { x: 42, z: 518 }, { x: 52, z: 532 },
];
const SHIRTS = [0xffffff, 0x2b4c9b, 0xffffff, 0x2b4c9b, 0xe23b2e, 0xf2b705, 0xe23b2e, 0xf2b705, 0x26c6d9, 0x9b30ff, 0xff7a1a, 0xf2e8d5, 0x333333, 0x666666];

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count;
  const c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
const flat = (g: THREE.BufferGeometry) => { const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n; };
function part(g: THREE.BufferGeometry, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0, hex = 0xffffff) {
  g.rotateX(rx); g.rotateY(ry); g.rotateZ(rz); g.translate(x, y, z);
  return tint(flat(g), hex);
}

/** the first four of the six on a court play doubles (even: north side), the other two watch */
const plays = (i: number) => i < 12 && i % 6 < 4;
const RALLY = 1.45; // seconds from stroke to stroke
const homeX = (i: number) => COURTS[i < 6 ? 0 : 1] + (i % 6 < 2 ? -2.5 : 2.5);
const dice = (n: number) => { const s = Math.sin(n * 127.1 + 11.7) * 43758.5453; return s - Math.floor(s); };
/** who plays stroke n on court c, and where that player stands then */
const hitter = (c: number, n: number) => c * 6 + (((n % 2) + 2) % 2) + (dice(n + c * 57) < 0.5 ? 0 : 2);
const hitX = (i: number, n: number) => homeX(i) + (dice(n * 3 + i) - 0.5) * 2.2;

export class TennisClub implements System {
  static anchor = { x: 46, z: 529, r: 76 };
  static spot = [31, 3.2, 503.5, 37, 1.2, 524];
  private belt: BeltGround | null = null;
  private folk: Crowd | null = null; // real people, see docs/COOKBOOK.md R25
  private group = new THREE.Group();
  private people!: THREE.InstancedMesh;
  private balls!: THREE.InstancedMesh;
  private rackets!: THREE.InstancedMesh;
  private swingT = new Float32Array(12);
  private racket!: THREE.Mesh;
  private marker!: THREE.Mesh;
  private flood!: THREE.PointLight;
  private base = 0.18;
  private hint: HTMLDivElement;
  private disposed = false;
  private hud: HTMLDivElement;
  private lastHint = ''; private lastHud = '';
  private announced = false; private wasVisible = false;
  private drinkCd = 0;
  // ambient people: 12 rally players, 2 coaches, 8 visitors
  private px = new Float32Array(22); private pz = new Float32Array(22);
  private phase = new Float32Array(22);
  // player match
  private playing = false; private playX = CX; private playT = 0;
  private rallies = 0; private aces = 0; private misses = 0;
  private ballMode: 'in' | 'out' | 'wait' = 'wait'; private ballT = 0; private ballX = CX;
  private hitDone = false;
  // coaching shift
  private shift = false; private shiftT = 0; private shiftIdx = 0; private holdT = 0;
  private mat = new THREE.Matrix4(); private quat = new THREE.Quaternion();
  private euler = new THREE.Euler(); private pos = new THREE.Vector3(); private scl = new THREE.Vector3();
  private tmp = new THREE.Color();

  constructor(private game: Game) {
    (game as any).tennisClub = this;
    try { const y = game.city.heightAt(CX, CZ); if (Number.isFinite(y)) this.base = y; } catch { /* flat fallback */ }
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffe9c8;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'position:fixed;left:50%;bottom:132px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:20px;font-weight:700;letter-spacing:2px;color:#fff;background:rgba(10,12,20,.72);border:2px solid #ffb400;border-radius:10px;padding:8px 16px;pointer-events:none;opacity:0;z-index:30;text-align:center;white-space:pre';
    (document.getElementById('ui') ?? document.body).appendChild(this.hud);
    this.buildKit();
    this.buildPeople();
    this.buildBalls();
    this.buildRacket();
    this.buildRackets();
    this.marker = new THREE.Mesh(new THREE.TorusGeometry(0.9, 0.09, 8, 20), mats.basic({ color: 0xffb400 }));
    this.marker.rotation.x = Math.PI / 2;
    this.marker.visible = false;
    this.group.add(this.marker);
    this.flood = new THREE.PointLight(0xfff2cc, 0, 75, 1.5);
    this.flood.position.set(CX, 9, CZ);
    this.group.add(this.flood);
    this.group.visible = false;
    game.gfx.scene.add(this.group);
    this.buildUmpireChair();
    this.belt = new BeltGround(game.gfx.scene, { name: 'TENNIS CLUB', x0: 18, x1: 74, z0: 507, z1: 551, hole: [24, 68, 510, 540], gate: ['n', 46], path: [[46, 505.6]], floor: 'boards', edge: 'rope', trees: [[14, 549], [78, 529], [55, 555], [21, 555]], tree: 'bush', people: [[23, 508, 0.8], [70, 508, -1.6], [70, 514, -1], [21, 508, 1.4]] });
  }

  dispose() {
    if (this.disposed) return; this.disposed = true;
    this.belt?.dispose(); this.belt = null;
    this.folk?.dispose();
    this.hint.remove();
    this.hud.remove();
    this.playing = false; this.shift = false;
    delete (this.game as any).tennisClub;
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.game.gfx.scene.remove(this.racket);
    this.racket.geometry.dispose();
  }

  private buildUmpireChair() {
    const parts: THREE.BufferGeometry[] = [], x = 28, z = 544, b = this.base, W = 0xf2ead6;
    // four splayed legs, rungs in front, seat with arms and a green parasol high enough to sit under
    for (const dx of [-1, 1]) for (const dz of [-1, 1]) parts.push(part(new THREE.CylinderGeometry(0.05, 0.06, 1.98, 8), x + dx * 0.48, b + 0.92, z + dz * 0.42, -dz * 0.08, 0, dx * 0.08, W));
    for (const dy of [0.45, 0.9, 1.35]) parts.push(part(new THREE.CylinderGeometry(0.035, 0.035, 1.04, 8), x, b + dy, z - 0.45, 0, 0, Math.PI / 2, W));
    parts.push(part(new THREE.BoxGeometry(0.95, 0.1, 0.85), x, b + 1.92, z, 0, 0, 0, W));
    parts.push(part(new THREE.BoxGeometry(0.95, 0.75, 0.08), x, b + 2.3, z + 0.4, 0, 0, 0, W));
    for (const dx of [-0.46, 0.46]) parts.push(part(new THREE.CylinderGeometry(0.04, 0.04, 0.75, 8), x + dx, b + 2.2, z, Math.PI / 2, 0, 0, W));
    parts.push(part(new THREE.CylinderGeometry(0.035, 0.035, 1.6, 8), x, b + 2.75, z + 0.48, 0, 0, 0, 0x8a5a2b));
    parts.push(part(new THREE.ConeGeometry(1.05, 0.4, 10), x, b + 3.6, z + 0.2, 0, 0, 0, 0x2fa84f));
    parts.push(part(new THREE.SphereGeometry(0.06, 8, 6), x, b + 3.82, z + 0.2, 0, 0, 0, W));
    parts.push(part(new THREE.BoxGeometry(1.2, 0.22, 0.5), x, b + 0.11, z + 0.55, 0, 0, 0, 0x8a5a2b));
    for (let i = 0; i < 6; i++) parts.push(part(new THREE.SphereGeometry(0.14, 10, 8), x - 0.55 + (i % 3) * 0.55, b + 0.32 + Math.floor(i / 3) * 0.12, z + 0.55, 0, 0, 0, 0xd8e64a));
    const geo = mergeGeometries(parts, false); parts.forEach((g) => g.dispose()); if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.6 }));
    mesh.name = 'tennis-umpire-chair'; mesh.castShadow = false;
    this.group.add(mesh);
  }

  debug() {
    return {
      active: this.playing || this.shift, visible: this.group.visible, players: 22,
      rallies: this.rallies, aces: this.aces, misses: this.misses,
      playing: this.playing, shift: this.shift, shiftIdx: this.shiftIdx,
    };
  }

  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= 9 && h < 23; }

  private buildKit() {
    const parts: THREE.BufferGeometry[] = [];
    const b = this.base;
    parts.push(part(new THREE.BoxGeometry(44, 0.4, 30), CX, b - 0.2, CZ, 0, 0, 0, 0x4a7a3a));
    parts.push(part(new THREE.BoxGeometry(44, 0.08, 30), CX, b + 0.03, CZ, 0, 0, 0, 0x5c9048));
    for (const cx of COURTS) {
      parts.push(part(new THREE.BoxGeometry(11, 0.07, 24), cx, b + 0.06, CZ, 0, 0, 0, 0x2f6fb2));
      for (const dx of [-5.45, 5.45]) parts.push(part(new THREE.BoxGeometry(0.12, 0.03, 24), cx + dx, b + 0.11, CZ, 0, 0, 0, 0xffffff));
      for (const dz of [-11.45, 11.45]) parts.push(part(new THREE.BoxGeometry(11, 0.03, 0.12), cx, b + 0.11, CZ + dz, 0, 0, 0, 0xffffff));
      parts.push(part(new THREE.BoxGeometry(11, 0.03, 0.12), cx, b + 0.11, CZ, 0, 0, 0, 0xffffff));
      parts.push(part(new THREE.BoxGeometry(0.12, 0.03, 24), cx, b + 0.11, CZ, 0, 0, 0, 0xffffff));
      parts.push(part(new THREE.BoxGeometry(11, 0.03, 0.12), cx, b + 0.11, CZ - 4.5, 0, 0, 0, 0xffffff));
      parts.push(part(new THREE.BoxGeometry(11, 0.03, 0.12), cx, b + 0.11, CZ + 4.5, 0, 0, 0, 0xffffff));
      for (const dx of [-5.5, 5.5]) parts.push(part(new THREE.CylinderGeometry(0.07, 0.07, 1.15, 8), cx + dx, b + 0.58, CZ, 0, 0, 0, 0x2b2f36));
      parts.push(part(new THREE.BoxGeometry(11.2, 0.95, 0.05), cx, b + 0.55, CZ, 0, 0, 0, 0x1c222c));
      parts.push(part(new THREE.BoxGeometry(11.2, 0.07, 0.07), cx, b + 1.06, CZ, 0, 0, 0, 0xffffff));
    }
    // clubhouse (south strip) + pro-shop kiosk + sign
    parts.push(part(new THREE.BoxGeometry(22, 3.4, 5), CX, b + 1.7, 547.5, 0, 0, 0, 0xf2e8d5));
    parts.push(part(new THREE.BoxGeometry(23.5, 0.25, 6.2), CX, b + 3.55, 547.5, 0, 0, 0, 0x8a4b2a));
    parts.push(part(new THREE.BoxGeometry(5.5, 1.4, 0.2), CX, b + 2.5, 544.9, 0, 0, 0, 0x2b4c9b));
    parts.push(part(new THREE.BoxGeometry(4.2, 2.3, 2.2), PROSHOP.x, b + 1.15, PROSHOP.z, 0, 0, 0, 0xf2e8d5));
    parts.push(part(new THREE.BoxGeometry(5, 0.18, 3), PROSHOP.x, b + 2.42, PROSHOP.z, 0, 0, 0, 0xc0392b));
    parts.push(part(new THREE.BoxGeometry(4.6, 0.9, 0.15), PROSHOP.x, b + 1.5, PROSHOP.z - 1.14, 0, 0, 0, 0x2b4c9b));
    // drinks cart + ball rack
    parts.push(part(new THREE.BoxGeometry(1.6, 1, 1), CART.x, b + 0.85, CART.z, 0, 0, 0, 0x2fa84f));
    parts.push(part(new THREE.BoxGeometry(1.8, 0.1, 1.2), CART.x, b + 1.4, CART.z, 0, 0, 0, 0xffffff));
    for (const s of [-1, 1]) parts.push(part(new THREE.CylinderGeometry(0.3, 0.3, 0.1, 10), CART.x + s * 0.55, b + 0.3, CART.z + 0.55, Math.PI / 2, 0, 0, 0x222222));
    parts.push(part(new THREE.BoxGeometry(2.2, 1.1, 0.5), RACK.x, b + 0.55, RACK.z, 0, 0, 0, 0x8a5a2b));
    parts.push(part(new THREE.BoxGeometry(2.4, 0.08, 0.08), RACK.x, b + 1.14, RACK.z, 0, 0, 0, 0x333333));
    // umpire chairs
    for (const ux of [28, 64]) {
      parts.push(part(new THREE.CylinderGeometry(0.08, 0.08, 1.8, 8), ux, b + 0.9, CZ, 0, 0, 0, 0x555a63));
      parts.push(part(new THREE.BoxGeometry(0.9, 0.08, 0.8), ux, b + 1.85, CZ, 0, 0, 0, 0x2b4c9b));
      parts.push(part(new THREE.BoxGeometry(0.9, 0.7, 0.08), ux, b + 2.2, CZ + 0.4, 0, 0, 0, 0x2b4c9b));
    }
    // floodlight poles + heads
    for (const [px, pz] of [[25, 512], [67, 512], [25, 538], [67, 538]]) {
      parts.push(part(new THREE.CylinderGeometry(0.09, 0.12, 8, 7), px, b + 4, pz, 0, 0, 0, 0x3a3f4a));
      parts.push(part(new THREE.BoxGeometry(1.2, 0.4, 0.3), px, b + 8.1, pz, 0, Math.atan2(CX - px, CZ - pz), 0, 0xfff2cc));
    }
    // perimeter fence (posts + rails), gate gap at the north edge
    const post = (x: number, z: number) => parts.push(part(new THREE.BoxGeometry(0.12, 1.1, 0.12), x, b + 0.55, z, 0, 0, 0, 0x6a6f7a));
    for (let x = 25; x <= 67; x += 4) { if (x > 43 && x < 49) continue; post(x, 510); post(x, 540); }
    for (let z = 512; z <= 538; z += 4) { post(24, z); post(68, z); }
    for (const z of [510, 540]) {
      parts.push(part(new THREE.BoxGeometry(18, 0.09, 0.09), 33, b + 1.05, z, 0, 0, 0, 0x8a8f99));
      parts.push(part(new THREE.BoxGeometry(18, 0.09, 0.09), 59, b + 1.05, z, 0, 0, 0, 0x8a8f99));
    }
    for (const z of [510, 540]) {
      parts.push(part(new THREE.BoxGeometry(0.09, 0.09, 30), 24, b + 1.05, CZ, 0, 0, 0, 0x8a8f99));
      parts.push(part(new THREE.BoxGeometry(0.09, 0.09, 30), 68, b + 1.05, CZ, 0, 0, 0, 0x8a8f99));
    }
    post(44, 510); post(48, 510);
    parts.push(part(new THREE.BoxGeometry(4.6, 0.12, 0.12), 46, b + 2.3, 510, 0, 0, 0, 0xffb400));
    parts.push(part(new THREE.BoxGeometry(4.4, 1.1, 0.15), 46, b + 1.6, 510, 0, 0, 0, 0x2b4c9b));
    // benches + planters
    for (const bx of [28, 64]) parts.push(part(new THREE.BoxGeometry(3, 0.12, 0.6), bx, b + 0.55, 539.5, 0, 0, 0, 0x8a5a2b));
    for (const [px, pz] of [[26, 512], [66, 512], [26, 538], [66, 538]]) {
      parts.push(part(new THREE.BoxGeometry(1.4, 0.5, 1.4), px, b + 0.25, pz, 0, 0, 0, 0x7a4a2a));
      parts.push(part(new THREE.BoxGeometry(1.2, 0.6, 1.2), px, b + 0.7, pz, 0, 0, 0, 0x2fa84f));
    }
    const kit = new THREE.Mesh(mergeGeometries(parts, false)!, mats.std({ vertexColors: true, roughness: 0.9, metalness: 0.02, side: THREE.DoubleSide }));
    kit.name = 'tennis-club-kit';
    this.group.add(kit);
  }

  private personGeometry(): THREE.BufferGeometry {
    const parts: THREE.BufferGeometry[] = [];
    parts.push(part(new THREE.BoxGeometry(0.44, 0.66, 0.28), 0, 1.1, 0, 0, 0, 0, 0xffffff));
    parts.push(part(new THREE.SphereGeometry(0.16, 10, 8), 0, 1.62, 0, 0, 0, 0, 0xc98f6b));
    parts.push(part(new THREE.BoxGeometry(0.11, 0.5, 0.11), -0.3, 1.1, 0, 0, 0, 0, 0x2b3a55));
    parts.push(part(new THREE.BoxGeometry(0.11, 0.5, 0.11), 0.3, 1.1, 0, 0, 0, 0, 0x2b3a55));
    parts.push(part(new THREE.BoxGeometry(0.12, 0.56, 0.12), -0.13, 0.42, 0, 0, 0, 0, 0x2b3a55));
    parts.push(part(new THREE.BoxGeometry(0.12, 0.56, 0.12), 0.13, 0.42, 0, 0, 0, 0, 0x2b3a55));
    parts.push(part(new THREE.BoxGeometry(0.08, 0.52, 0.02), 0.52, 1.05, 0.1, 0, 0, -0.4, 0x222222));
    return mergeGeometries(parts, false)!;
  }

  private buildPeople() {
    this.people = new THREE.InstancedMesh(this.personGeometry(), mats.std({ vertexColors: true, roughness: 0.85 }), 22);
    this.people.name = 'tennis-club-people';
    this.people.frustumCulled = false;
    this.people.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    for (let i = 0; i < 22; i++) {
      this.phase[i] = i * 1.71;
      if (i < 12) {
        const court = COURTS[i < 6 ? 0 : 1];
        this.px[i] = plays(i) ? homeX(i) : court + (i < 6 ? 6.7 : -6.7);
        this.pz[i] = plays(i) ? (i % 2 ? CZ + 9 : CZ - 9) : (i % 2 ? 529 : 521);
      } else if (i < 14) {
        this.px[i] = i === 12 ? 25.5 : 66.5;
        this.pz[i] = 512 + ((i * 13) % 26);
      } else {
        this.px[i] = 27 + ((i * 11) % 36);
        this.pz[i] = 512 + ((i * 7) % 26);
      }
      this.tmp.setHex(SHIRTS[i % SHIRTS.length]);
      this.people.setColorAt(i, this.tmp);
    }
    if (this.people.instanceColor) this.people.instanceColor.needsUpdate = true;
    this.updatePeople(0, 0);
    this.group.add(this.people);
    this.folk = dressPeople(this.people, 'casual', { owner: this.people, sport: true, act: (i) => (i < 12 ? plays(i) ? 'ready' : 'clap' : 'stand'), look: (i) => (plays(i) ? { bag: null, top: SHIRTS[i], bottom: 0xf4f4f0, legs: 'shorts', sleeves: 'short', shoes: 0xf4f4f4, jacket: null, dress: false, skirt: undefined, kit: true } : {}) });
    this.folk.after = this.holdRackets;
  }

  /** the rackets follow the players' right hands */
  private holdRackets = () => {
    let n = 0;
    for (let i = 0; i < 12; i++) if (plays(i) && this.folk?.hand(i, this.mat)) this.rackets.setMatrixAt(n++, this.mat);
    this.rackets.count = n; this.rackets.visible = n > 0; this.rackets.instanceMatrix.needsUpdate = true;
  };
  private buildRackets() {
    const parts = [part(new THREE.CylinderGeometry(0.016, 0.018, 0.42, 7), 0, 0.12, 0, 0, 0, 0, 0x8a5a2b), part(new THREE.TorusGeometry(0.13, 0.012, 6, 18).scale(1, 1.2, 1), 0, 0.48, 0, 0, 0, 0, 0xd8402f)];
    for (let k = -2; k <= 2; k++) parts.push(part(new THREE.BoxGeometry(0.004, 0.3 - Math.abs(k) * 0.04, 0.004), k * 0.045, 0.48, 0, 0, 0, 0, 0xf4f4f0), part(new THREE.BoxGeometry(0.25 - Math.abs(k) * 0.035, 0.004, 0.004), 0, 0.48 + k * 0.052, 0, 0, 0, 0, 0xf4f4f0));
    this.rackets = new THREE.InstancedMesh(mergeGeometries(parts, false)!, this.racket.material as THREE.Material, 8);
    this.rackets.name = 'tennis-club-rackets'; this.rackets.frustumCulled = false; this.rackets.castShadow = false;
    this.rackets.instanceMatrix.setUsage(THREE.DynamicDrawUsage); this.rackets.count = 0; this.rackets.visible = false;
    this.group.add(this.rackets);
  }

  private buildBalls() {
    this.balls = new THREE.InstancedMesh(new THREE.SphereGeometry(0.09, 10, 8), mats.std({ color: 0xd8e64a, emissive: 0x555500, emissiveIntensity: 0.5, roughness: 0.6 }), 12);
    this.balls.name = 'tennis-club-balls';
    this.balls.frustumCulled = false;
    this.balls.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.updateBalls(0);
    this.group.add(this.balls);
  }

  private buildRacket() {
    const parts: THREE.BufferGeometry[] = [];
    parts.push(part(new THREE.CylinderGeometry(0.03, 0.03, 0.5, 8), 0, -0.35, 0, 0, 0, 0, 0x8a5a2b));
    parts.push(part(new THREE.TorusGeometry(0.26, 0.03, 8, 18), 0, 0.12, 0, 0, 0, 0, 0x222222));
    this.racket = new THREE.Mesh(mergeGeometries(parts, false)!, mats.std({ vertexColors: true, roughness: 0.5 }));
    this.racket.visible = false;
    this.game.gfx.scene.add(this.racket);
  }

  private setHint(text: string) {
    if (text === this.lastHint) return;
    this.lastHint = text;
    this.hint.textContent = text;
    this.hint.style.opacity = text ? '1' : '0';
  }

  private setHud(text: string, show: boolean) {
    if (show) { if (text !== this.lastHud) { this.lastHud = text; this.hud.textContent = text; } this.hud.style.opacity = '1'; }
    else if (this.hud.style.opacity !== '0') { this.hud.style.opacity = '0'; this.lastHud = ''; }
  }

  private startMatch() {
    const g = this.game, p = g.player;
    if (p.cash < 10) { g.bus.emit('toast', { big: 'RACKET RENTAL', small: 'Needs 10 dollars' }); return; }
    g.bus.emit('cash', { amount: -10, reason: 'Tennis racket rental' });
    this.playing = true; this.playX = 34; this.playT = 0;
    this.rallies = 0; this.aces = 0; this.misses = 0;
    this.ballMode = 'wait'; this.ballT = 0; this.hitDone = false;
    p.frozen = true;
    p.teleport(new THREE.Vector3(this.playX, this.base + 0.1, BASELINE));
    p.facing = Math.PI;
    this.racket.visible = true;
    g.bus.emit('toast', { big: 'TIDEWATER TENNIS CLUB', small: 'A/D along the baseline - hold E when a ball crosses your line' });
  }

  private endMatch(reason: string, pay: number) {
    const g = this.game, p = g.player;
    this.playing = false; this.racket.visible = false;
    p.frozen = false; p.velocity.set(0, 0, 0);
    p.teleport(new THREE.Vector3(this.playX, this.base + 0.1, BASELINE));
    p.facing = Math.PI;
    if (pay > 0) g.bus.emit('cash', { amount: pay, reason: 'Tennis match' });
    g.bus.emit('toast', { big: 'MATCH OVER', small: reason + (pay > 0 ? ` +${pay} dollars` : '') });
  }

  private updateMatch(dt: number) {
    const g = this.game, inp = g.input, p = g.player;
    if (p.vehicle || p.health <= 0 || g.dead) { this.endMatch('Match over', 0); return; }
    this.playT += dt;
    if (this.playT >= PLAY_TIME) { this.endMatch('Time is up', 0); return; }
    if (inp.pressed('KeyQ')) { this.endMatch('Racket returned', 0); return; }
    this.playX = THREE.MathUtils.clamp(this.playX + inp.axis('KeyA', 'KeyD') * 6 * dt, 29, 39);
    // ball state machine
    if (this.ballMode === 'wait') {
      this.ballT -= dt;
      if (this.ballT <= 0) {
        this.ballMode = 'in'; this.ballT = 0; this.hitDone = false;
        this.ballX = 30 + Math.random() * 8;
      }
    } else if (this.ballMode === 'in') {
      this.ballT += dt / 1.9;
      const bz = 518 + (538.5 - 518) * this.ballT;
      const bx = this.ballX + Math.sin(this.ballT * 3.1) * 1.2;
      const by = 1 + Math.sin(Math.PI * this.ballT) * 1.5;
      if (!this.hitDone && inp.down('KeyE') && bz >= 535.2 && bz <= 537.8 && Math.abs(bx - this.playX) < 1.1) {
        this.hitDone = true; this.rallies++;
        if (by < 1.25) { this.aces++; g.bus.emit('toast', { big: 'ACE!', small: `Rally ${this.rallies}/${PLAY_GOAL} - low and sharp` }); }
        else g.bus.emit('toast', { big: `RALLY ${this.rallies}/${PLAY_GOAL}`, small: 'Clean hit across the net' });
        if (this.rallies >= PLAY_GOAL) {
          const pay = Math.min(300, 150 + this.aces * 20 + Math.max(0, Math.floor(PLAY_TIME - this.playT) / 60) * 10);
          this.endMatch('Six rallies won', Math.max(150, pay)); return;
        }
        this.ballMode = 'out'; this.ballT = 0;
      } else if (this.ballT >= 1) {
        this.misses++; this.ballMode = 'wait'; this.ballT = 0.7;
        g.bus.emit('toast', { big: 'MISS', small: `${this.misses}/${MISS_LIMIT} balls past you` });
        if (this.misses >= MISS_LIMIT) { this.endMatch('Too many balls past you', 0); return; }
      }
    } else {
      this.ballT += dt / 0.55;
      if (this.ballT >= 1) { this.ballMode = 'wait'; this.ballT = 0.6; }
    }
    const ballZ = this.ballMode === 'in' ? 518 + 20.5 * Math.min(1, this.ballT) : this.ballMode === 'out' ? 537.5 - 19 * Math.min(1, this.ballT) : 518;
    const ballY = this.ballMode === 'in' ? 1 + Math.sin(Math.PI * Math.min(1, this.ballT)) * 1.5 : this.ballMode === 'out' ? 1 + Math.sin(Math.PI * Math.min(1, this.ballT)) * 1.2 : 0.2;
    const ballX = this.ballMode === 'wait' ? this.ballX : this.ballX + Math.sin(Math.min(1, this.ballT) * 3.1) * 1.2;
    this.euler.set(0, 0, 0); this.quat.setFromEuler(this.euler);
    this.pos.set(ballX, this.base + Math.max(0.2, ballY), ballZ); this.scl.set(1, 1, 1);
    this.mat.compose(this.pos, this.quat, this.scl);
    this.balls.setMatrixAt(2, this.mat);
    this.balls.instanceMatrix.needsUpdate = true;
    p.teleport(new THREE.Vector3(this.playX, this.base + 0.1, BASELINE));
    p.facing = Math.PI;
    this.racket.position.set(this.playX + 0.5, this.base + 1.0, BASELINE - 0.5);
    this.racket.rotation.set(0.3, Math.PI, 0);
    const left = Math.max(0, Math.ceil(PLAY_TIME - this.playT));
    this.setHud(`RALLIES ${this.rallies}/${PLAY_GOAL}  ·  ACES ${this.aces}  ·  MISSES ${this.misses}/${MISS_LIMIT}\n${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')} left - A/D move, hold E to hit, Q to quit`, true);
  }

  private startShift() {
    this.shift = true; this.shiftT = 0; this.shiftIdx = 0; this.holdT = 0;
    this.marker.visible = true;
    this.game.bus.emit('toast', { big: 'COACHING SHIFT', small: 'Feed the 6 marked balls in order - hold E for 2 s at each' });
  }

  private endShift(reason: string, pay: number) {
    this.shift = false; this.marker.visible = false;
    if (pay > 0) this.game.bus.emit('cash', { amount: pay, reason: 'Tennis coaching shift' });
    this.game.bus.emit('toast', { big: 'SHIFT OVER', small: reason + (pay > 0 ? ` +${pay} dollars` : '') });
  }

  private updateShift(dt: number) {
    const g = this.game, p = g.player;
    if (p.vehicle || p.health <= 0 || g.dead) { this.endShift('Shift over', 0); return; }
    this.shiftT += dt;
    if (this.shiftT >= SHIFT_TIME) { this.endShift('Shift time is up', 0); return; }
    const target = FEED_SPOTS[this.shiftIdx];
    this.marker.position.set(target.x, this.base + 0.12, target.z);
    this.marker.scale.setScalar(1 + Math.sin(g.time * 5) * 0.12);
    if (Math.hypot(p.position.x - target.x, p.position.z - target.z) < 3 && g.input.down('KeyE')) {
      this.holdT += dt;
      if (this.holdT >= 2) {
        this.holdT = 0; this.shiftIdx++;
        g.bus.emit('toast', { big: `BALL ${this.shiftIdx}/6 FED`, small: this.shiftIdx === 6 ? 'All balls fed!' : 'Next ball is gold' });
        if (this.shiftIdx >= 6) {
          const pay = 120 + Math.floor((SHIFT_TIME - this.shiftT) / SHIFT_TIME * 130);
          this.endShift('All 6 balls fed', Math.min(250, pay)); return;
        }
      }
    } else this.holdT = 0;
    const left = Math.max(0, Math.ceil(SHIFT_TIME - this.shiftT));
    this.setHud(`FEED BALL ${this.shiftIdx + 1}/6  ·  HOLD ${Math.round(this.holdT * 100)}%\n${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')} left`, true);
  }

  private updatePeople(dt: number, t: number) {
    for (let i = 0; i < 22; i++) {
      if (i < 12) {
        if (plays(i)) { // doubles: whoever gets the next ball walks there and swings just before it arrives
          const c = i < 6 ? 0 : 1, n = Math.floor(t / RALLY + c * 0.5), left = (n + 1 - t / RALLY - c * 0.5) * RALLY, mine = hitter(c, n + 1) === i;
          const d = (mine ? hitX(i, n + 1) : homeX(i)) - this.px[i]; this.px[i] += Math.sign(d) * Math.min(Math.abs(d), 1.9 * dt);
          if (this.swingT[i] > 0) { if ((this.swingT[i] -= dt) <= 0) this.folk?.act(i, 'ready'); }
          else if (mine && left < 0.23) { this.swingT[i] = 0.78; this.folk?.act(i, 'swing'); }
          this.euler.set(0, i % 2 ? Math.PI : 0, this.swingT[i] > 0.4 ? 0.35 : 0, 'YXZ');
        } else this.euler.set(0, i < 6 ? -Math.PI / 2 : Math.PI / 2, 0, 'YXZ');
      } else if (i < 14) {
        const z = 512 + ((this.pz[i] - 512 + 1.2 * dt * (i === 12 ? 1 : -1) + 26) % 26);
        this.pz[i] = z; this.px[i] = i === 12 ? 25.5 : 66.5;
        this.euler.set(0, i === 12 ? 0 : Math.PI, 0, 'YXZ');
      } else {
        const w = 36, h = 26;
        const d = ((this.phase[i] * 7 + t * (1 + (i % 3) * 0.3)) % (2 * (w + h)));
        if (d < w) { this.px[i] = 27 + d; this.pz[i] = 512; this.euler.set(0, Math.PI / 2, 0, 'YXZ'); }
        else if (d < w + h) { this.px[i] = 63; this.pz[i] = 512 + (d - w); this.euler.set(0, 0, 0, 'YXZ'); }
        else if (d < 2 * w + h) { this.px[i] = 63 - (d - w - h); this.pz[i] = 538; this.euler.set(0, -Math.PI / 2, 0, 'YXZ'); }
        else { this.px[i] = 27; this.pz[i] = 538 - (d - 2 * w - h); this.euler.set(0, Math.PI, 0, 'YXZ'); }
      }
      this.quat.setFromEuler(this.euler);
      this.pos.set(this.px[i], this.base + Math.abs(Math.sin(t * 5 + this.phase[i])) * 0.05, this.pz[i]);
      this.scl.set(1, 1, 1);
      this.mat.compose(this.pos, this.quat, this.scl);
      this.people.setMatrixAt(i, this.mat);
    }
    this.people.instanceMatrix.needsUpdate = true;
  }

  private updateBalls(t: number) {
    for (let c = 0; c < 2; c++) {
      // from racket to racket: over the net, one bounce, up to the next stroke
      const s = t / RALLY + c * 0.5, n = Math.floor(s), f = s - n, a = hitter(c, n), b = hitter(c, n + 1), u = Math.min(1, f / 0.74), v = Math.max(0, (f - 0.74) / 0.26);
      const x0 = hitX(a, n) + (a % 2 ? 0.85 : -0.85), x1 = hitX(b, n + 1) + (b % 2 ? 0.85 : -0.85), zs = a % 2 ? 1 : -1;
      const x = x0 + (x1 - x0) * f, y = v > 0 ? 0.2 + 1.2 * Math.sin(v * Math.PI / 2) : 1.4 - 1.2 * u + 4.4 * u * (1 - u), z = CZ + zs * 8.55 * (1 - 2 * f);
      this.euler.set(0, 0, 0); this.quat.setFromEuler(this.euler);
      this.pos.set(x, this.base + y, z); this.scl.set(1, 1, 1);
      this.mat.compose(this.pos, this.quat, this.scl);
      this.balls.setMatrixAt(c, this.mat);
    }
    if (!this.playing) {
      this.euler.set(0, 0, 0); this.quat.setFromEuler(this.euler);
      this.pos.set(PROSHOP.x, this.base + 0.2, PROSHOP.z + 1.2); this.scl.set(1, 1, 1);
      this.mat.compose(this.pos, this.quat, this.scl);
      this.balls.setMatrixAt(2, this.mat);
    }
    for (let i = 3; i < 12; i++) {
      const k = i - 3;
      this.euler.set(0, 0, 0); this.quat.setFromEuler(this.euler);
      this.pos.set(RACK.x - 0.8 + (k % 3) * 0.8, this.base + 1.35 + Math.sin(t * 2 + k) * 0.02, RACK.z - 0.2 + Math.floor(k / 3) * 0.35);
      this.scl.set(1, 1, 1);
      this.mat.compose(this.pos, this.quat, this.scl);
      this.balls.setMatrixAt(i, this.mat);
    }
    this.balls.instanceMatrix.needsUpdate = true;
  }

  update(dt: number) {
    this.belt?.tick(this.game);
    if (dt <= 0) return;
    const g = this.game, p = g.player.position;
    const near = Math.hypot(p.x - CX, p.z - CZ) <= 600;
    if (this.wasVisible !== near) { this.wasVisible = near; this.group.visible = near; if (!near) this.setHint(''); }
    if (near && !this.announced) {
      this.announced = true;
      g.bus.emit('toast', { big: 'TIDEWATER TENNIS CLUB', small: 'Rent a racket at the pro shop - floodlit courts, all evening' });
    }
    this.flood.intensity = this.open() ? g.gfx.night * 90 : 0;
    if (this.drinkCd > 0) this.drinkCd -= dt;
    if (near && this.open()) { this.updatePeople(dt, g.time); this.updateBalls(g.time); }
    if (this.playing) { this.updateMatch(dt); if (this.playing) { this.setHint(''); return; } }
    if (this.shift) { this.updateShift(dt); if (this.shift) { this.setHint(''); return; } }
    if (!near || !this.open()) { this.setHint(''); this.setHud('', false); return; }
    g.frameBlips.push({ x: PROSHOP.x, z: PROSHOP.z, color: '#ffb400', size: 1.4 });
    if (g.player.vehicle || g.dead) { this.setHint(''); return; }
    const dPro = Math.hypot(p.x - PROSHOP.x, p.z - PROSHOP.z);
    const dCart = Math.hypot(p.x - CART.x, p.z - CART.z);
    const dRack = Math.hypot(p.x - RACK.x, p.z - RACK.z);
    this.setHint(dPro < 3 ? 'E - Rent a racket (10 dollars, 5 min match)' : dCart < 3 ? (this.drinkCd > 0 ? `Energy drink in ${Math.ceil(this.drinkCd)} s` : 'E - Energy drink (8 dollars, +25 HP)') : dRack < 3 ? 'E - Start coaching shift (feed 6 balls)' : '');
    if (dPro < 3 && g.input.pressed('KeyE')) this.startMatch();
    else if (dCart < 3 && g.input.pressed('KeyE') && this.drinkCd <= 0) {
      if (g.player.cash >= 8) {
        g.bus.emit('cash', { amount: -8, reason: 'Tennis energy drink' });
        g.player.health = Math.min(100, g.player.health + 25);
        this.drinkCd = 30;
        g.bus.emit('toast', { big: 'ENERGY DRINK', small: '+25 HP' });
      } else g.bus.emit('toast', { big: 'DRINKS CART', small: 'Needs 8 dollars' });
    } else if (dRack < 3 && g.input.pressed('KeyE')) this.startShift();
  }
}

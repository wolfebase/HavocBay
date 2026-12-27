/**
 * S24 — Street vendors, buskers and events. Twelve time-of-day gated spots on
 * the sidewalks: hot-dog / taco carts with queues (E buys, heals), buskers with
 * a listening crowd (E tips), a street chess table (E plays), a protest march
 * that loops the z=-82 avenue, break-dance circles on the Neon Strip and
 * downtown at night, and window washers riding scaffolds. Every spot is ONE
 * merged vertex-coloured mesh plus at most two animated mover meshes, shown
 * only within 380 m of the camera. debug() for the on-air test.
 */
import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { charge } from '../core/Wallet';
import { crowd, type Crowd } from '../render/PeopleKit';
import type { Act } from '../render/PeopleBake';
import { mats } from '../render/Mats';

/** somebody standing at a spot: place and yaw in the spot's own space, shirt, trousers, skin (for the box stand-in) */
type Guest = [x: number, z: number, yaw: number, shirt: number, pants: number, skin: number, act?: Act];

type Kind = 'hotdog' | 'taco' | 'busker' | 'chess' | 'protest' | 'breakdance' | 'washer';
interface Def { kind: Kind; name: string; x: number; z: number; yaw: number; h0: number; h1: number; price: number; heal: number }
interface Spot {
  def: Def; group: THREE.Group; anim: THREE.Object3D[]; gy: number;
  cd: number; sales: number; active: boolean;
  /** real people for everybody who stands still; the boxes show only until they are loaded (or with ?crowds=0) */
  folk: Crowd | null; boxes: THREE.Mesh | null;
  /** box stand-ins of the performers, hidden together with `boxes` */
  stand: THREE.Object3D[]; guests: Guest[];
}
const PITCH = 82;
/** the march goes along z = -82 from -MARCH to +MARCH at a walk (faster than 2.3 m/s and the marchers would run) */
const MARCH = 246, MARCH_V = 1.35, SLOGANS = ['LOWER\nTHE RENT', 'KEEP THE\nBAY PUBLIC', 'FAIR PAY\nNOW'];
const SPOTS: Def[] = [
  { kind: 'hotdog', name: 'Hot Dog Cart', x: 11.3, z: 41, yaw: -Math.PI / 2, h0: 7, h1: 22, price: 8, heal: 35 },
  { kind: 'hotdog', name: 'Hot Dog Cart', x: PITCH + 11.3, z: -123, yaw: -Math.PI / 2, h0: 10, h1: 21, price: 8, heal: 35 },
  { kind: 'taco', name: 'Taco Cart', x: 2 * PITCH + 11.3, z: 41, yaw: -Math.PI / 2, h0: 11, h1: 23, price: 10, heal: 35 },
  { kind: 'taco', name: 'Taco Cart', x: 41, z: 421.3, yaw: Math.PI, h0: 11, h1: 23, price: 10, heal: 35 },
  { kind: 'busker', name: 'Busker', x: 11.3, z: -41, yaw: -Math.PI / 2, h0: 9, h1: 20, price: 5, heal: 0 },
  { kind: 'busker', name: 'Busker', x: PITCH + 11.3, z: 123, yaw: -Math.PI / 2, h0: 9, h1: 20, price: 5, heal: 0 },
  { kind: 'chess', name: 'Street Chess', x: -PITCH - 11.3, z: 41, yaw: Math.PI / 2, h0: 8, h1: 22, price: 0, heal: 0 },
  { kind: 'protest', name: 'Protest March', x: 0, z: -82, yaw: 0, h0: 10, h1: 11, price: 0, heal: 0 },
  { kind: 'breakdance', name: 'Break-Dance Circle', x: 3 * PITCH + 11.3, z: 123, yaw: -Math.PI / 2, h0: 20, h1: 2, price: 0, heal: 0 },
  { kind: 'breakdance', name: 'Break-Dance Circle', x: -PITCH - 11.3, z: -41, yaw: Math.PI / 2, h0: 21, h1: 2, price: 0, heal: 0 },
  { kind: 'washer', name: 'Window Washers', x: 10.5, z: 41, yaw: -Math.PI / 2, h0: 8, h1: 18, price: 0, heal: 0 },
  { kind: 'washer', name: 'Window Washers', x: 2 * PITCH - 10.8, z: -41, yaw: -Math.PI / 2, h0: 8, h1: 18, price: 0, heal: 0 },
];
const SHIRTS = [0xd83a2e, 0x2e6fd8, 0xf2c230, 0x35a85a, 0xb45cff, 0xff8c1a, 0xf2f2f4, 0x2ec4ff, 0xe07a9a, 0x7f8c4a];
const SKINS = [0xf6e8dd, 0xe9d0bb, 0xd6b394, 0xbd9473, 0x93694d, 0x684836];
const BLIP: Record<Kind, string> = { hotdog: '#ff9a4a', taco: '#ff5a8a', busker: '#ffd23e', chess: '#9ad8ff', protest: '#ff4d4d', breakdance: '#b45cff', washer: '#6fe0c8' };

function tint(geo: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex), n = geo.attributes.position.count, a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  geo.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return geo;
}
function part(parts: THREE.BufferGeometry[], geo: THREE.BufferGeometry, hex: number, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0) {
  if (rx) geo.rotateX(rx); if (ry) geo.rotateY(ry); if (rz) geo.rotateZ(rz);
  geo.translate(x, y, z); parts.push(tint(geo, hex));
}
/** Standing figure in local space (forward +Z), rotated by yaw about the base point. */
function figure(parts: THREE.BufferGeometry[], x: number, z: number, yaw: number, shirt: number, pants = 0x23262e, skin = 0xe9d0bb) {
  const lx = (dx: number, dz: number) => [x + dx * Math.cos(yaw) + dz * Math.sin(yaw), z - dx * Math.sin(yaw) + dz * Math.cos(yaw)] as const;
  for (const s of [-1, 1]) { const [wx, wz] = lx(s * 0.14, 0); part(parts, new THREE.BoxGeometry(0.26, 0.9, 0.3), pants, wx, 0.45, wz, 0, yaw); }
  const [tx, tz] = lx(0, 0); part(parts, new THREE.BoxGeometry(0.6, 0.85, 0.34), shirt, tx, 1.32, tz, 0, yaw);
  const [hx, hz] = lx(0, 0.02); part(parts, new THREE.SphereGeometry(0.22, 10, 8), skin, hx, 2.02, hz);
  const [cx, cz] = lx(0, 0.02); part(parts, new THREE.SphereGeometry(0.23, 10, 6, 0, Math.PI * 2, 0, Math.PI * 0.45), 0x2a1b12, cx, 2.08, cz);
  for (const s of [-1, 1]) { const [ax, az] = lx(s * 0.38, 0.05); part(parts, new THREE.BoxGeometry(0.13, 0.7, 0.13), shirt, ax, 1.42, az, 0, yaw); }
}
function seated(parts: THREE.BufferGeometry[], x: number, z: number, yaw: number, shirt: number) {
  const [tx, tz] = [x, z];
  part(parts, new THREE.BoxGeometry(0.6, 0.7, 0.34), shirt, tx, 0.85, tz, 0, yaw);
  part(parts, new THREE.SphereGeometry(0.21, 10, 8), SKINS[(x * 7 + z) & 3 | 0], tx, 1.42, tz);
  part(parts, new THREE.SphereGeometry(0.22, 10, 6, 0, Math.PI * 2, 0, Math.PI * 0.45), 0x3a2412, tx, 1.46, tz);
}
function inWindow(tod: number, h0: number, h1: number) { return h0 <= h1 ? tod >= h0 && tod < h1 : tod >= h0 || tod < h1; }
function mesh(parts: THREE.BufferGeometry[], mat: THREE.Material): THREE.Mesh {
  const m = new THREE.Mesh(mergeGeometries(parts, false)!, mat);
  m.castShadow = true; m.frustumCulled = false; return m;
}

export class StreetLife implements System {
  private spots: Spot[] = [];
  private hint: HTMLDivElement;
  private mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.65, metalness: 0.15 });
  private sales = 0; private tips = 0; private chessWins = 0; private dances = 0;
  private protestX = 0; private protestOn = false; private nearest: Spot | null = null;
  private activeCount = 0;

  constructor(private game: Game) {
    (game as any).streetlife = this;
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffe9c4;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    for (const def of SPOTS) this.spots.push(this.build(def));
  }

  debug() {
    return {
      active: this.activeCount > 0, visible: this.spots.some((s) => s.group.visible),
      spots: this.spots.length, activeSpots: this.activeCount, sales: this.sales, tips: this.tips,
      chessWins: this.chessWins, dances: this.dances, protestX: +this.protestX.toFixed(1), protestOn: this.protestOn,
      nearest: this.nearest?.def.name ?? null, tod: +this.game.gfx.timeOfDay.toFixed(2),
      playerDist: this.nearest ? +Math.hypot(this.game.player.position.x - this.nearest.def.x, this.game.player.position.z - this.nearest.def.z).toFixed(1) : -1,
    };
  }

  private groundY(x: number, z: number) { try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* flat fallback */ } return 0.18; }

  private solid(x: number, z: number, hx: number, hz: number, gy: number) {
    this.game.world.createCollider(RAPIER.ColliderDesc.cuboid(hx, 0.55, hz).setTranslation(x, gy + 0.55, z).setFriction(0.9));
  }

  private build(def: Def): Spot {
    const gy = this.groundY(def.x, def.z);
    const group = new THREE.Group();
    group.position.set(def.x, gy, def.z);
    group.rotation.y = def.yaw;
    group.visible = false;
    const anim: THREE.Object3D[] = [];
    const parts: THREE.BufferGeometry[] = [], guests: Guest[] = [], stars: Guest[] = [], stand: THREE.Object3D[] = [];
    if (def.kind === 'hotdog' || def.kind === 'taco') this.cart(parts, def.kind === 'taco', guests);
    else if (def.kind === 'busker') this.busker(parts, anim, guests, stars, stand);
    else if (def.kind === 'chess') this.chess(parts, stars, stand);
    else if (def.kind === 'protest') this.protest(parts, anim, guests);
    else if (def.kind === 'breakdance') this.breakdance(parts, anim, guests, stars, stand);
    else this.washer(parts, anim, stars, stand);
    if (parts.length) group.add(mesh(parts, this.mat));
    for (const a of anim) group.add(a);
    let folk: Crowd | null = null, boxes: THREE.Mesh | null = null;
    for (const o of stand) if (!o.parent) group.add(o);
    const all = [...guests, ...stars], rides = def.kind === 'washer';
    if (all.length) {
      if (guests.length) {
        const bp: THREE.BufferGeometry[] = []; for (const [x, z, yaw, shirt, pants, skin] of guests) figure(bp, x, z, yaw, shirt, pants, skin);
        boxes = mesh(bp, this.mat); group.add(boxes);
      }
      const vendor = def.kind === 'hotdog' || def.kind === 'taco', c = Math.cos(def.yaw), n = Math.sin(def.yaw);
      folk = crowd(rides ? 'worker' : 'casual', all.length, {
        owner: group, look: (i) => ({ top: all[i][3] }), act: (i) => all[i][6] ?? (vendor ? (i ? 'stand' : 'work') : i % 2 ? 'clap' : 'stand'),
        still: () => rides, sport: rides, // sport: the height follows the platform at once instead of being smoothed
      });
      all.forEach(([x, z, yaw], i) => folk!.setAt(i, def.x + x * c + z * n, gy, def.z - x * n + z * c, def.yaw + yaw));
    }
    if (def.kind === 'hotdog' || def.kind === 'taco' || def.kind === 'chess') this.solid(def.x, def.z, def.kind === 'chess' ? 0.9 : 1.1, 0.6, gy);
    this.game.gfx.scene.add(group);
    return { def, group, anim, gy, cd: 0, sales: 0, active: false, folk, boxes, stand, guests };
  }

  private cart(parts: THREE.BufferGeometry[], taco: boolean, guests: Guest[]) {
    const body = taco ? 0x1a8a6a : 0xd83a2e;
    part(parts, new THREE.BoxGeometry(2.2, 0.85, 1.0), body, 0, 0.43, 0);
    part(parts, new THREE.BoxGeometry(2.3, 0.08, 1.1), 0xf2ead8, 0, 0.9, 0);
    part(parts, new THREE.BoxGeometry(2.3, 0.35, 1.05), 0x2b2f36, 0, 1.08, 0);
    part(parts, new THREE.BoxGeometry(1.9, 0.06, 0.7), 0xc8ccd0, 0, 1.28, 0.1);
    for (const s of [-1, 1]) part(parts, new THREE.CylinderGeometry(0.07, 0.07, 0.95, 8), 0x8a8f99, s * 0.9, 0.48, s * 0.38);
    part(parts, new THREE.CylinderGeometry(0.05, 0.05, 2.5, 8), 0x8a8f99, -1.1, 1.25, -0.3);
    part(parts, new THREE.ConeGeometry(1.35, 0.55, 12), taco ? 0xffd23e : 0xffffff, -1.1, 2.6, -0.3);
    part(parts, new THREE.CylinderGeometry(0.28, 0.28, 0.5, 12), 0xd83a2e, 0.6, 1.35, 0.2);
    part(parts, new THREE.CylinderGeometry(0.28, 0.28, 0.5, 12), 0xf2c230, 0.0, 1.35, 0.2);
    guests.push([-0.2, -0.95, 0, taco ? 0x1a8a6a : 0xffffff, 0x2b2f36, SKINS[2]]); // vendor behind the cart
    for (let i = 0; i < 3; i++) guests.push([0.55 + i * 0.95, 1.55, i ? -Math.PI / 2 : Math.PI, SHIRTS[(i * 3 + 1) % SHIRTS.length], 0x23262e, SKINS[(i * 2 + 1) % SKINS.length]]); // queue along the pavement, not out into the lane
  }

  private busker(parts: THREE.BufferGeometry[], anim: THREE.Object3D[], guests: Guest[], stars: Guest[], stand: THREE.Object3D[]) {
    const bp: THREE.BufferGeometry[] = [];
    figure(bp, 0, 0, 0, 0x2e6fd8, 0x23262e, SKINS[3]);
    const bm = mesh(bp, this.mat); anim.push(bm); stand.push(bm);
    stars.push([0, 0, 0, 0x2e6fd8, 0x23262e, SKINS[3], 'talk']); // sings at a microphone; there is no clip for playing, so the guitar leans on the amp
    part(parts, new THREE.CylinderGeometry(0.018, 0.018, 1.42, 6), 0x2b2f36, 0, 0.71, 0.42);
    part(parts, new THREE.CylinderGeometry(0.16, 0.18, 0.03, 12), 0x2b2f36, 0, 0.015, 0.42);
    part(parts, new THREE.SphereGeometry(0.045, 8, 6), 0x111111, 0, 1.46, 0.4);
    part(parts, new THREE.BoxGeometry(0.36, 0.46, 0.1), 0x8a5a2a, 0.3, 0.25, -0.5, -0.22);
    part(parts, new THREE.BoxGeometry(0.06, 0.6, 0.04), 0x4a3220, 0.3, 0.77, -0.616, -0.22);
    part(parts, new THREE.BoxGeometry(0.7, 0.1, 0.7), 0x6a4a2a, 0, 0.05, 1.0); // tip hat / case
    part(parts, new THREE.CylinderGeometry(0.16, 0.16, 0.06, 12), 0xffd23e, 0.2, 0.12, 1.0);
    part(parts, new THREE.CylinderGeometry(0.16, 0.16, 0.06, 12), 0x35a85a, -0.18, 0.12, 1.05);
    for (let i = 0; i < 5; i++) { const a = -0.9 + i * 0.45; guests.push([Math.sin(a) * 2.4, 1.5 + Math.cos(a) * 0.45, Math.PI + a, SHIRTS[(i * 2 + 3) % SHIRTS.length], 0x2b3548, SKINS[i % SKINS.length]]); } // the kerb is 2.3 m from the busker
    part(parts, new THREE.BoxGeometry(1.0, 0.5, 0.08), 0x2ec4ff, 0, 0.25, -0.7); // amp
  }
  private chess(parts: THREE.BufferGeometry[], stars: Guest[], stand: THREE.Object3D[]) {
    part(parts, new THREE.BoxGeometry(1.7, 0.06, 0.9), 0x6a4a2a, 0, 0.75, 0);
    for (const s of [-1, 1]) for (const e of [-0.75, 0.75]) part(parts, new THREE.BoxGeometry(0.08, 0.75, 0.08), 0x4a3220, e, 0.38, s * 0.38);
    part(parts, new THREE.BoxGeometry(1.5, 0.03, 0.75), 0xf0ece4, 0, 0.79, 0);
    for (let r = 0; r < 2; r++) for (let c = 0; c < 8; c++) part(parts, new THREE.BoxGeometry(0.13, 0.05, 0.13), (r + c) % 2 ? 0x111111 : 0xffffff, -0.6 + c * 0.17, 0.82, r === 0 ? -0.22 : 0.22);
    part(parts, new THREE.BoxGeometry(0.12, 0.3, 0.12), 0x111111, -0.6, 0.97, -0.22);
    part(parts, new THREE.BoxGeometry(0.12, 0.3, 0.12), 0xffffff, 0.6, 0.97, 0.22);
    part(parts, new THREE.BoxGeometry(0.9, 0.42, 0.5), 0x8a5a2a, -1.35, 0.21, 0);
    part(parts, new THREE.BoxGeometry(0.9, 0.42, 0.5), 0x8a5a2a, 1.35, 0.21, 0);
    const sp: THREE.BufferGeometry[] = []; seated(sp, -1.35, 0, Math.PI / 2, 0xb45cff); seated(sp, 1.35, 0, -Math.PI / 2, 0x2e6fd8); stand.push(mesh(sp, this.mat));
    // the sitting clip has its hips 0.33 m behind the origin, 0.54 m up: just right for the 0.42 m benches
    stars.push([-1.02, 0, Math.PI / 2, 0xb45cff, 0x23262e, SKINS[1], 'sit'], [1.02, 0, -Math.PI / 2, 0x2e6fd8, 0x23262e, SKINS[3], 'sitTalk']);
    part(parts, new THREE.BoxGeometry(0.08, 0.5, 0.08), 0x8a8f99, 0, 1.0, -0.6);
    part(parts, new THREE.BoxGeometry(0.5, 0.35, 0.04), 0xffd23e, 0, 1.35, -0.6); // chalk sign
  }

  /** nine marchers, heading +x; the front rank and the middle of the two behind it carry a sign on a stick, its foot at hand height, text to the front and the back */
  private protest(parts: THREE.BufferGeometry[], anim: THREE.Object3D[], guests: Guest[]) {
    const text: THREE.BufferGeometry[] = [];
    for (let r = 0; r < 3; r++) for (let i = 0; i < 3; i++) {
      const x = -3.4 + i * 3.4 + ((r * 5 + i * 3) % 4 - 1.5) * 0.2, z = r * 1.1 - 1.1;
      guests.push([x, z, Math.PI / 2, SHIRTS[(i * 3 + r * 2) % SHIRTS.length], 0x2b2f36, SKINS[(i + r) % SKINS.length], 'stand']);
      if (i < 2 && r !== 1) continue;
      const sx = x + 0.32, sz = z + 0.2, y = i < 2 ? 2.45 : 2.3, k = (r + i + 1) % 3;
      part(parts, new THREE.CylinderGeometry(0.018, 0.018, y - 0.95, 6), 0xb08a5a, sx, (y + 0.95) / 2, sz);
      part(parts, new THREE.BoxGeometry(0.03, 0.62, 0.92), 0xf2ead8, sx + 0.035, y, sz);
      for (const s of [1, -1]) {
        const g = new THREE.PlaneGeometry(0.9, 0.6), uv = g.attributes.uv; for (let n = 0; n < uv.count; n++) uv.setY(n, (2 - k + uv.getY(n)) / 3);
        g.rotateY(s * Math.PI / 2).translate(sx + 0.035 + s * 0.018, y, sz); text.push(g);
      }
    }
    const cv = document.createElement('canvas'); cv.width = 512; cv.height = 1024; const c = cv.getContext('2d')!, H = 1024 / 3;
    c.textAlign = 'center'; c.textBaseline = 'middle'; c.font = '900 84px Arial, sans-serif';
    SLOGANS.forEach((s, k) => { c.fillStyle = '#f2ead8'; c.fillRect(0, k * H, 512, H); c.fillStyle = ['#c22a20', '#1d3f8f', '#1c1c20'][k]; s.split('\n').forEach((l, n) => c.fillText(l, 256, k * H + H * (0.32 + n * 0.37), 470)); });
    const map = new THREE.CanvasTexture(cv); map.colorSpace = THREE.SRGBColorSpace; map.anisotropy = 4;
    const signs = mesh(text, mats.unique({ map, roughness: 0.85 })); signs.name = 'protest-signs'; signs.castShadow = false; anim.push(signs);
  }

  private breakdance(parts: THREE.BufferGeometry[], anim: THREE.Object3D[], guests: Guest[], stars: Guest[], stand: THREE.Object3D[]) {
    stars.push([-0.65, 0.25, 0.4, 0xff3a8a, 0x111111, SKINS[1], 'dance'], [0.65, -0.2, -0.5, 0x2ec4ff, 0x111111, SKINS[4], 'dance']);
    part(parts, new THREE.TorusGeometry(1.3, 0.05, 8, 28), 0xffffff, 0, 0.03, 0, Math.PI / 2);
    for (let i = 0; i < 6; i++) { const a = i / 6 * Math.PI * 2, x = Math.cos(a) * 3, z = 0.7 + Math.sin(a) * 1.3; guests.push([x, z, Math.atan2(-x, -z), SHIRTS[(i * 2) % SHIRTS.length], 0x23262e, SKINS[(i + 1) % SKINS.length]]); } // a flat ring: between the wall and the kerb
    const mk = (shirt: number) => { const p: THREE.BufferGeometry[] = []; figure(p, 0, 0, 0, shirt, 0x111111, SKINS[1]); const m = mesh(p, this.mat); anim.push(m); stand.push(m); return m; };
    const d1 = mk(0xff3a8a); d1.position.set(-0.7, 0.02, 0.3); d1.rotation.y = 0.4;
    const d2 = mk(0x2ec4ff); d2.position.set(0.8, 0.35, -0.3); d2.rotation.set(-Math.PI / 2, 0, 0.2); // floor spin
  }

  private washer(parts: THREE.BufferGeometry[], anim: THREE.Object3D[], stars: Guest[], stand: THREE.Object3D[]) {
    for (const s of [-1, 1]) {
      part(parts, new THREE.CylinderGeometry(0.06, 0.06, 12.5, 8), 0x9aa0a4, s * 1.6, 6.25, 0);
      for (let y = 1.5; y <= 12; y += 2.5) part(parts, new THREE.BoxGeometry(3.3, 0.08, 0.08), 0x9aa0a4, 0, y, 0);
    }
    part(parts, new THREE.BoxGeometry(0.08, 12.5, 0.08), 0x9aa0a4, 0, 6.25, 0.9, 0.2);
    part(parts, new THREE.BoxGeometry(0.08, 12.5, 0.08), 0x9aa0a4, 0, 6.25, -0.9, -0.2);
    const pp: THREE.BufferGeometry[] = [];
    part(pp, new THREE.BoxGeometry(3.2, 0.12, 1.2), 0xd83a2e, 0, 0, 0);
    for (const s of [-1, 1]) part(pp, new THREE.BoxGeometry(0.1, 0.7, 0.1), 0x8a8f99, s * 1.45, -0.35, 0.5);
    const wp: THREE.BufferGeometry[] = []; figure(wp, 0, 0, Math.PI, 0x35a85a, 0x2b3548, SKINS[4]); stars.push([0, 0, Math.PI, 0x35a85a, 0x2b3548, SKINS[4], 'work']); // washer facing the glass (+Z local -> -x world after yaw)
    part(pp, new THREE.CylinderGeometry(0.22, 0.18, 0.35, 10), 0x2ec4ff, 0.9, 0.18, 0.3);
    part(pp, new THREE.BoxGeometry(0.1, 0.5, 0.04), 0xf2ead8, -0.3, 1.5, 0.5);
    const pm = mesh(pp, this.mat), man = mesh(wp, this.mat); pm.add(man); stand.push(man); pm.position.y = 3; anim.push(pm);
  }

  private fx(pos: THREE.Vector3, kind: 'dust' | 'sparks', count: number, color = 0xffd25a) {
    try { (this.game as any).fx?.emit?.(kind, pos, { count, color, intensity: 0.8 }); } catch { /* fx optional */ }
  }

  private interact(s: Spot) {
    const g = this.game, p = g.player;
    if (s.def.kind === 'hotdog' || s.def.kind === 'taco') {
      if (p.cash < s.def.price) { g.bus.emit('toast', { big: s.def.name.toUpperCase(), small: `That is ${s.def.price} dollars` }); return; }
      charge(g, s.def.price, 'street food'); p.health = Math.min(100, p.health + s.def.heal);
      s.sales++; this.sales++;
      this.fx(new THREE.Vector3(s.def.x, 1.3, s.def.z), 'dust', 10);
      g.bus.emit('toast', { big: s.def.kind === 'taco' ? 'TACO UP' : 'DOG UP', small: `+${s.def.heal} health. The queue shuffles forward.` });
    } else if (s.def.kind === 'busker') {
      if (p.cash < s.def.price) { g.bus.emit('toast', { big: 'TIP JAR', small: `A tip is ${s.def.price} dollars` }); return; }
      charge(g, s.def.price, 'busker tip'); this.tips++;
      this.fx(new THREE.Vector3(s.def.x, 1.4, s.def.z), 'sparks', 14);
      g.bus.emit('bark', { text: 'You hear that? This one pays!', position: new THREE.Vector3(s.def.x, 2.1, s.def.z), kind: 'streetlife' });
      g.bus.emit('toast', { big: 'TIP LEFT', small: 'The crowd nods. The busker plays louder.' });
    } else if (s.def.kind === 'chess') {
      if (Math.random() < 0.4) { this.chessWins++; g.bus.emit('cash', { amount: 15, reason: 'chess win' }); g.bus.emit('toast', { big: 'CHECKMATE', small: 'The street applauds. +15 dollars.' }); }
      else g.bus.emit('toast', { big: 'STALEMATE', small: 'Your opponent smirks. Rematch?' });
    } else if (s.def.kind === 'breakdance') {
      this.dances++;
      this.fx(new THREE.Vector3(s.def.x, 1, s.def.z), 'sparks', 16, 0xb45cff);
      g.bus.emit('toast', { big: 'CYPHER!', small: 'You spin, you win. The circle cheers.' });
    }
  }

  update(dt: number) {
    const g = this.game, tod = g.gfx.timeOfDay, p = g.player.position, cam = g.gfx.camera.position;
    let active = 0; this.nearest = null;
    for (const s of this.spots) {
      const isProtest = s.def.kind === 'protest';
      s.active = isProtest ? (tod >= 10 && tod < 11) || (tod >= 17 && tod < 18) : inWindow(tod, s.def.h0, s.def.h1);
      if (isProtest) {
        this.protestX = -MARCH + (g.time * MARCH_V) % (MARCH * 2);
        s.group.position.set(this.protestX, this.groundY(this.protestX, -82), -82);
        s.group.rotation.y = 0;
      }
      const camD = Math.hypot(cam.x - s.group.position.x, cam.z - s.group.position.z);
      const show = s.active && camD < 380;
      s.group.visible = show;
      if (s.active) {
        active++;
        if (camD < 150) g.frameBlips.push({ x: s.group.position.x, z: s.group.position.z, color: BLIP[s.def.kind] });
      }
      if (show) {
        const t = g.time;
        if (s.folk) { const box = !s.folk.ready; if (s.boxes) s.boxes.visible = box; for (const o of s.stand) o.visible = box; }
        if (s.def.kind === 'busker') { const [bm] = s.anim; if (bm) { bm.position.y = Math.abs(Math.sin(t * 3.2)) * 0.07; bm.rotation.y = Math.sin(t * 0.9) * 0.18; } }
        else if (s.def.kind === 'breakdance') {
          const [d1, d2] = s.anim as THREE.Object3D[];
          if (d1) { d1.rotation.y = t * 2.4; d1.position.y = 0.02 + Math.abs(Math.sin(t * 3)) * 0.12; }
          if (d2) { d2.rotation.set(-Math.PI / 2, 0, t * 3.1); }
        } else if (s.def.kind === 'washer') {
          const [pm] = s.anim as THREE.Object3D[];
          if (pm) { pm.position.y = 3 + 4.5 * (0.5 + 0.5 * Math.sin(t * 0.22 + (s.def.x > 0 ? 1.3 : 0))); s.folk?.setAt(0, s.def.x, s.gy + pm.position.y + 0.06, s.def.z, s.def.yaw + Math.PI); }
        } else if (isProtest) {
          const y = s.group.position.y; s.group.position.y += Math.abs(Math.sin(t * 5)) * 0.02; // the signs bob with the steps
          if (s.folk) for (let i = 0; i < s.guests.length; i++) { const q = s.guests[i]; s.folk.setAt(i, this.protestX + q[0], y, -82 + q[1], q[2]); }
        }
      }
      s.cd = Math.max(0, s.cd - dt);
    }
    this.activeCount = active;
    // Interaction hint (on foot, nearest active interactive spot).
    let text = '';
    if (!g.player.vehicle) {
      let bd = 2.6;
      for (const s of this.spots) {
        if (!s.active || s.def.kind === 'protest' || s.def.kind === 'washer') continue;
        const d = Math.hypot(p.x - s.group.position.x, p.z - s.group.position.z);
        if (d < bd) { bd = d; this.nearest = s; }
      }
      if (this.nearest) {
        const d = this.nearest.def;
        text = d.kind === 'hotdog' ? `E — Hot dog · 8 dollars · +35 health`
          : d.kind === 'taco' ? `E — Taco · 10 dollars · +35 health`
          : d.kind === 'busker' ? `E — Tip the busker · 5 dollars`
          : d.kind === 'chess' ? `E — Challenge the chess master`
          : `E — Join the cypher`;
        if (g.input.pressed('KeyE') && this.nearest.cd <= 0) { this.nearest.cd = d.kind === 'chess' ? 3 : 2; this.interact(this.nearest); }
      }
    }
    this.hint.textContent = text;
    this.hint.style.opacity = text ? '1' : '0';
  }
}

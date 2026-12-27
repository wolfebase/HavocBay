/**
 * S342 - The Undercity Market: a lantern-lit underground market 6 m below the
 * blocks, running parallel to the Sewer tunnel (x 41..205, z -384 beside the
 * sewer centreline z -369, entered through its own manhole grates at x=94 and
 * x=176 - the sewer ladders themselves are untouched). Three halls hold 12
 * stalls in 4 kinds (tide pearls, second-hand tackle, street food, trinkets),
 * a drying arch, a rat-race ring and an organiser's desk. Traders stand
 * behind their stalls, shoppers wander stall to stall. Press E at a stall
 * for a 3-round haggle, at the desk for a 5-minute stall shift (serve 6
 * customers in order, A/D to pick the goods, hold E to serve), and at the
 * rat-race ring for a 5-dollar, 3-hit timing-bar bet. Open 17:00-02:00.
 * Halls + stalls are one merged mesh, people one InstancedMesh, portal-
 * culled when the player is above ground and far from either ladder.
 * Procedural vertex-coloured kit only (no CC0 downloads this pass).
 */
import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { goThrough } from './belowGround';
import { dressPeople, type Crowd } from '../render/PeopleKit';
import { mats } from '../render/Mats';

const CZ = -384;                 // market gallery centreline z (beside the sewer at -369)
const FLOOR = -6;
const CEIL = -2.4;
const X0 = 44, X1 = 208;
const HALF = 7;                  // hall half width
const LADDERS = [94, 176];
const KINDS = ['PEARL', 'TACKLE', 'FOOD', 'TRINKET'] as const;
const ITEMS = ['glowing tide pearl', 'second-hand fishing tackle', 'smoked eel skewer', 'brass trinket'];
const PALETTES = [0x35e08a, 0x2ec4ff, 0xff8c1a, 0xb45cff, 0xffd23e, 0xff4d8a];
const SHIFT_LEN = 300;
const SHIFT_N = 6;

interface Stall { x: number; z: number; side: number; kind: number; }

function paint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex);
  const n = g.attributes.position.count;
  const a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
function box(x: number, y: number, z: number, sx: number, sy: number, sz: number, hex: number): THREE.BufferGeometry {
  return paint(new THREE.BoxGeometry(sx, sy, sz).translate(x, y, z), hex);
}
function cyl(x: number, y: number, z: number, r: number, h: number, hex: number, seg = 8): THREE.BufferGeometry {
  return paint(new THREE.CylinderGeometry(r, r, h, seg).translate(x, y, z), hex);
}
function sph(x: number, y: number, z: number, r: number, hex: number): THREE.BufferGeometry {
  return paint(new THREE.SphereGeometry(r, 8, 6).translate(x, y, z), hex);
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

const HALLS: { x0: number; x1: number }[] = [{ x0: 44, x1: 88 }, { x0: 104, x1: 148 }, { x0: 164, x1: 208 }];
const CORRIDORS: { x0: number; x1: number; half: number }[] = [{ x0: 88, x1: 104, half: 4 }, { x0: 148, x1: 164, half: 4 }];

export class UndercityMarket implements System {
  private group = new THREE.Group();   // underground halls (portal-culled)
  private surface = new THREE.Group(); // manhole grates + lantern poles (always drawn)
  private people!: THREE.InstancedMesh;
  private folk: Crowd | null = null; // real people (PeopleKit) in place of the boxes
  private hint: HTMLDivElement;
  private panel: HTMLDivElement;
  private pTitle: HTMLDivElement;
  private pBody: HTMLDivElement;
  private pBtns: HTMLDivElement;
  private stalls: Stall[] = [];
  private lights: THREE.PointLight[] = [];
  private visible = false;
  private inside = false;
  private announced = false;
  // haggle state
  private mode: 'none' | 'haggle' = 'none';
  private hStall = 0; private hRound = 0; private hAsk = 40; private hFloor = 28;
  // stall shift state
  private shift = false; private shiftT = 0; private shiftIdx = 0; private shiftHold = 0; private shiftPick = 0;
  private shiftWants: number[] = [];
  // rat race state
  private race = false; private raceHits = 0; private raceT = 0;
  // people state: 0..9 traders (fixed behind stalls), 10..17 shoppers (loops)
  private px = new Float32Array(18); private pz = new Float32Array(18);
  private pYaw = new Float32Array(18); private pPhase = new Float32Array(18);
  private pPause = new Float32Array(18); private pTargetX = new Float32Array(18);
  private tmpMat = new THREE.Matrix4();
  private tmpQuat = new THREE.Quaternion();
  private tmpEuler = new THREE.Euler();
  private tmpPos = new THREE.Vector3();
  private tmpScale = new THREE.Vector3(1, 1, 1);
  private tmpCol = new THREE.Color();

  constructor(private game: Game) {
    (game as any).undercityMarket = this;
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffe9a0;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center;white-space:pre-line';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    this.panel = document.createElement('div');
    this.panel.style.cssText = 'position:fixed;left:50%;top:50%;transform:translate(-50%,-50%);width:430px;max-height:82vh;overflow:auto;background:rgba(28,20,12,.96);border:1px solid #ffb347;border-radius:10px;padding:16px 18px;color:#fff3d8;font-family:Rajdhani,sans-serif;z-index:40;display:none;box-shadow:0 0 34px rgba(255,140,26,.35)';
    this.pTitle = document.createElement('div');
    this.pTitle.style.cssText = 'font-size:24px;font-weight:800;letter-spacing:2px;text-align:center;margin-bottom:6px;color:#ffcf6a';
    this.pBody = document.createElement('div');
    this.pBody.style.cssText = 'font-size:17px;line-height:1.5;text-align:center;min-height:52px';
    this.pBtns = document.createElement('div');
    this.pBtns.style.cssText = 'display:flex;flex-wrap:wrap;gap:8px;justify-content:center;margin-top:12px';
    const close = document.createElement('button');
    close.textContent = 'WALK AWAY';
    close.style.cssText = 'display:block;margin:12px auto 0;padding:7px 22px;background:#5a2a10;color:#fff3d8;border:1px solid #ffb347;border-radius:6px;font-family:Rajdhani,sans-serif;font-weight:700;cursor:pointer';
    close.addEventListener('click', () => this.closePanel());
    this.panel.append(this.pTitle, this.pBody, this.pBtns, close);
    (document.getElementById('ui') ?? document.body).appendChild(this.panel);

    // stalls: 4 per hall, two per side, kinds cycle pearl/tackle/food/trinket
    let idx = 0;
    for (const h of HALLS) {
      const xs = [h.x0 + 6, h.x1 - 6];
      for (const side of [-1, 1]) for (const x of xs)
        this.stalls.push({ x, z: CZ + side * (HALF - 2.2), side, kind: (idx++) % 4 });
    }
    this.buildHalls();
    this.buildSurface();
    this.buildPeople();
    for (const lx of [62, 100, 126, 184]) {
      const l = new THREE.PointLight(0xffc978, 0, 26, 1.5);
      l.position.set(lx, CEIL + 0.8, CZ);
      this.lights.push(l);
      this.group.add(l);
    }
    this.group.visible = false;
    this.group.name = 'undercity-market';
    this.game.gfx.scene.add(this.group, this.surface);
    this.addColliders();
    const rng = mulberry32(34242);
    for (let i = 10; i < 18; i++) {
      this.px[i] = 50 + rng() * 150;
      this.pz[i] = CZ + (rng() * 2 - 1) * 4;
      this.pYaw[i] = rng() * Math.PI * 2;
      this.pPhase[i] = rng() * 6.28;
      this.pTargetX[i] = this.px[i];
      this.pPause[i] = rng() * 3;
    }
  }

  debug() {
    return {
      active: this.isOpen() || this.inside, visible: this.visible || this.surface.visible,
      stalls: this.stalls.length, shoppers: 8, traders: 10,
      inside: this.inside, mode: this.mode, shift: this.shift, shiftIdx: this.shiftIdx,
      race: this.race, raceHits: this.raceHits, tod: +this.game.gfx.timeOfDay.toFixed(2),
    };
  }

  private isOpen() { const h = this.game.gfx.timeOfDay; return h >= 17 || h < 2; }

  private solid(cx: number, cy: number, cz: number, hx: number, hy: number, hz: number) {
    this.game.world.createCollider(RAPIER.ColliderDesc.cuboid(hx, hy, hz).setTranslation(cx, cy, cz).setFriction(0.9));
  }

  private addColliders() {
    const seg = (x0: number, x1: number, half: number) => {
      const cx = (x0 + x1) / 2, len = x1 - x0;
      this.solid(cx, FLOOR - 0.25, CZ, len / 2 + 0.3, 0.25, half + 0.3);
      this.solid(cx, CEIL + 0.25, CZ, len / 2 + 0.3, 0.25, half + 0.3);
      this.solid(cx, (FLOOR + CEIL) / 2, CZ - half - 0.15, len / 2, (CEIL - FLOOR) / 2, 0.15);
      this.solid(cx, (FLOOR + CEIL) / 2, CZ + half + 0.15, len / 2, (CEIL - FLOOR) / 2, 0.15);
    };
    for (const h of HALLS) seg(h.x0, h.x1, HALF);
    for (const c of CORRIDORS) seg(c.x0, c.x1, c.half);
    this.solid(X0 - 0.15, (FLOOR + CEIL) / 2, CZ, 0.15, (CEIL - FLOOR) / 2, HALF + 0.3);
    this.solid(X1 + 0.15, (FLOOR + CEIL) / 2, CZ, 0.15, (CEIL - FLOOR) / 2, HALF + 0.3);
    for (const s of this.stalls) this.solid(s.x, FLOOR + 0.6, s.z, 2.0, 0.6, 0.65);
    this.solid(126, FLOOR + 0.6, CZ - 2.5, 2.0, 0.6, 0.65); // organiser desk
  }

  private buildHalls() {
    const parts: THREE.BufferGeometry[] = [];
    const BRICK = 0x5a4a3e, DARK = 0x39302a, FLOORC = 0x4a4238, RUST = 0x6e4a2f, LANTERN = 0xffd98a;
    const segMesh = (x0: number, x1: number, half: number) => {
      const cx = (x0 + x1) / 2, len = x1 - x0;
      parts.push(box(cx, FLOOR - 0.1, CZ, len, 0.2, half * 2 + 0.4, FLOORC));
      parts.push(box(cx, CEIL + 0.1, CZ, len, 0.2, half * 2 + 0.4, DARK));
      parts.push(box(cx, (FLOOR + CEIL) / 2, CZ - half - 0.15, len, CEIL - FLOOR, 0.3, BRICK));
      parts.push(box(cx, (FLOOR + CEIL) / 2, CZ + half + 0.15, len, CEIL - FLOOR, 0.3, BRICK));
      // brick courses + puddle shine strips on the walls
      for (let x = Math.ceil(x0 / 8) * 8; x < x1; x += 8) {
        parts.push(box(x, (FLOOR + CEIL) / 2, CZ - half + 0.12, 0.28, CEIL - FLOOR, 0.24, DARK));
        parts.push(box(x, (FLOOR + CEIL) / 2, CZ + half - 0.12, 0.28, CEIL - FLOOR, 0.24, DARK));
        parts.push(box(x, CEIL - 0.12, CZ, 0.28, 0.24, half * 2, DARK));
      }
      // hanging lanterns (warm glow caps)
      for (let x = Math.ceil(x0 / 12) * 12; x < x1; x += 12) {
        for (const dz of [-HALF + 1.6, HALF - 1.6]) {
          parts.push(cyl(x, CEIL - 0.35, CZ + dz, 0.03, 0.5, RUST, 5));
          parts.push(sph(x, CEIL - 0.75, CZ + dz, 0.22, LANTERN));
          parts.push(cyl(x, CEIL - 0.55, CZ + dz, 0.16, 0.1, RUST, 6));
        }
      }
    };
    for (const h of HALLS) segMesh(h.x0, h.x1, HALF);
    for (const c of CORRIDORS) segMesh(c.x0, c.x1, c.half);
    parts.push(box(X0 - 0.15, (FLOOR + CEIL) / 2, CZ, 0.3, CEIL - FLOOR, HALF * 2 + 0.3, BRICK));
    parts.push(box(X1 + 0.15, (FLOOR + CEIL) / 2, CZ, 0.3, CEIL - FLOOR, HALF * 2 + 0.3, BRICK));
    // cross arch joining each hall to its neighbours (visual: lintel over corridor mouths)
    for (const c of CORRIDORS) parts.push(box((c.x0 + c.x1) / 2, CEIL - 0.35, CZ, c.x1 - c.x0 + 1, 0.7, c.half * 2 + 0.6, DARK));
    // drying arch in hall 2: frame + hanging fish
    parts.push(box(126, FLOOR + 1.6, CZ + 3.4, 0.25, 3.2, 0.25, RUST));
    parts.push(box(134, FLOOR + 1.6, CZ + 3.4, 0.25, 3.2, 0.25, RUST));
    parts.push(box(130, FLOOR + 3.3, CZ + 3.4, 8.5, 0.25, 0.25, RUST));
    for (let k = 0; k < 5; k++) {
      parts.push(cyl(127.5 + k * 1.25, FLOOR + 3.1, CZ + 3.4, 0.02, 0.35, RUST, 4));
      parts.push(box(127.5 + k * 1.25, FLOOR + 2.8, CZ + 3.4, 0.28, 0.55, 0.08, 0xc9a227));
    }
    // stalls: counter, canopy, goods, lantern, trader figure is instanced separately
    for (const st of this.stalls) {
      const pal = PALETTES[st.kind];
      parts.push(box(st.x, FLOOR + 0.5, st.z, 4.0, 1.0, 1.1, 0x6a4a2a));
      parts.push(box(st.x, FLOOR + 1.04, st.z, 4.2, 0.08, 1.3, 0x9a7a4a));
      for (const dx of [-2.05, 2.05]) for (const dz of [-0.45, 0.45])
        parts.push(cyl(st.x + dx, FLOOR + 1.85, st.z + dz, 0.05, 1.7, 0x3a3a42, 6));
      parts.push(box(st.x, FLOOR + 2.72, st.z, 4.5, 0.1, 2.4, pal));
      for (let k = 0; k < 5; k++) parts.push(box(st.x - 1.8 + k * 0.9, FLOOR + 2.66, st.z, 0.9, 0.06, 2.45, k % 2 ? 0xfff3d8 : pal));
      parts.push(sph(st.x + 1.2, FLOOR + 2.25, st.z, 0.18, LANTERN));
      if (st.kind === 0) { // tide pearls: glowing spheres in a crate
        for (let k = 0; k < 6; k++) parts.push(sph(st.x - 1.5 + k * 0.6, FLOOR + 1.2, st.z, 0.13, 0xffd7f0));
      } else if (st.kind === 1) { // tackle: rods leaning on the counter
        for (let k = 0; k < 4; k++) parts.push(cyl(st.x - 1.4 + k * 0.7, FLOOR + 1.7, st.z - 0.3, 0.035, 1.2, RUST, 5));
      } else if (st.kind === 2) { // street food: skewer boxes + pots
        for (let k = 0; k < 4; k++) parts.push(box(st.x - 1.4 + k * 0.7, FLOOR + 1.2, st.z, 0.5, 0.28, 0.45, PALETTES[(k * 2 + 1) % PALETTES.length]));
        parts.push(cyl(st.x + 1.5, FLOOR + 1.3, st.z, 0.3, 0.4, 0x8a8f99, 10));
      } else { // trinkets: charm balls + gift boxes
        for (let k = 0; k < 6; k++) parts.push(sph(st.x - 1.5 + k * 0.6, FLOOR + 1.2, st.z + (k % 2 ? 0.25 : -0.25), 0.14, PALETTES[(k * 3) % PALETTES.length]));
        for (let k = 0; k < 3; k++) parts.push(box(st.x - 1 + k * 0.9, FLOOR + 1.2, st.z, 0.45, 0.35, 0.4, PALETTES[(k + 4) % PALETTES.length]));
      }
    }
    // organiser desk + ledger
    parts.push(box(126, FLOOR + 0.55, CZ - 2.5, 4.0, 1.1, 1.2, 0x4a3620));
    parts.push(box(126, FLOOR + 1.15, CZ - 2.5, 4.2, 0.08, 1.4, 0x8a6a3a));
    parts.push(box(125.4, FLOOR + 1.3, CZ - 2.5, 0.6, 0.06, 0.45, 0xfff3d8));
    parts.push(box(126.6, FLOOR + 1.25, CZ - 2.5, 0.35, 0.3, 0.3, 0x35e08a));
    parts.push(sph(126, FLOOR + 1.8, CZ - 2.5, 0.16, LANTERN));
    // rat-race ring (hall 2, south aisle): timber ring + flags + start hut
    const RX = 112, RZ = CZ + 4.6;
    for (let a = 0; a < 12; a++) {
      const ang = (a / 12) * Math.PI * 2;
      parts.push(cyl(RX + Math.cos(ang) * 2.6, FLOOR + 0.35, RZ + Math.sin(ang) * 2.6, 0.09, 0.7, a % 2 ? 0xd81f2b : 0xffd23e, 6));
    }
    parts.push(cyl(RX, FLOOR + 0.08, RZ, 2.5, 0.16, 0x6a5a3a, 16));
    parts.push(box(RX + 3.2, FLOOR + 0.7, RZ, 0.7, 1.4, 0.7, 0x5a4a3e));
    parts.push(sph(RX + 3.2, FLOOR + 1.7, RZ, 0.15, LANTERN));
    const mesh = new THREE.Mesh(mergeGeometries(parts, false)!, mats.std({ vertexColors: true, roughness: 0.9, metalness: 0.08 }));
    mesh.name = 'undercity-market-kit';
    mesh.receiveShadow = true;
    this.group.add(mesh);
  }

  private buildSurface() {
    const parts: THREE.BufferGeometry[] = [];
    for (const lx of LADDERS) {
      parts.push(cyl(lx, 0.2, CZ, 1.15, 0.12, 0x2c2f33, 14));
      parts.push(cyl(lx, 0.28, CZ, 0.95, 0.08, 0x16181b, 14));
      for (let i = -2; i <= 2; i++) parts.push(box(lx + i * 0.36, 0.3, CZ, 0.14, 0.05, 1.7, 0x555a60));
      parts.push(box(lx, 0.3, CZ, 1.9, 0.05, 0.14, 0x555a60));
      parts.push(box(lx, 0.3, CZ, 0.14, 0.05, 1.9, 0x555a60));
      // lantern pole so the market reads from the street
      parts.push(cyl(lx + 1.6, 1.3, CZ, 0.07, 2.6, 0x3a2a1a, 7));
      parts.push(sph(lx + 1.6, 2.75, CZ, 0.2, 0xffd98a));
    }
    // drying rack frame on the surface beside the second grate (x +12, z on free ground north of the grate)
    parts.push(box(178, 1.1, CZ + 12, 0.15, 2.2, 0.15, 0x6e4a2f));
    parts.push(box(182, 1.1, CZ + 12, 0.15, 2.2, 0.15, 0x6e4a2f));
    parts.push(box(180, 2.25, CZ + 12, 4.5, 0.15, 0.15, 0x6e4a2f));
    const mesh = new THREE.Mesh(mergeGeometries(parts, false)!, mats.std({ vertexColors: true, roughness: 0.6, metalness: 0.5 }));
    mesh.name = 'undercity-market-grates';
    this.surface.add(mesh);
  }

  private buildPeople() {
    const parts: THREE.BufferGeometry[] = [
      paint(new THREE.BoxGeometry(0.42, 0.85, 0.26).translate(0, 0.43, 0), 0x2b2f42),
      paint(new THREE.BoxGeometry(0.52, 0.75, 0.3).translate(0, 1.22, 0), 0xd81f2b),
      paint(new THREE.SphereGeometry(0.19, 9, 7).translate(0, 1.82, 0), 0xe8b88a),
      paint(new THREE.BoxGeometry(0.4, 0.12, 0.4).translate(0, 1.98, 0), 0x3a2a1a),
    ];
    for (const s of [-1, 1]) parts.push(paint(new THREE.BoxGeometry(0.12, 0.7, 0.12).translate(s * 0.33, 1.22, 0), 0xd81f2b));
    const geo = mergeGeometries(parts, false)!;
    this.people = new THREE.InstancedMesh(geo, mats.std({ vertexColors: true, roughness: 0.8 }), 18);
    this.people.name = 'undercity-market-people';
    this.people.frustumCulled = false;
    this.people.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    // traders stand behind the first 10 stalls (away from the aisle)
    for (let i = 0; i < 10; i++) {
      const st = this.stalls[i];
      this.px[i] = st.x + 0.9;
      this.pz[i] = st.z + st.side * 1.1;
      this.pYaw[i] = -st.side * Math.PI / 2;
      this.pPhase[i] = i * 1.31;
      this.tmpCol.setHSL((i * 0.37) % 1, 0.6, 0.55);
      this.people.setColorAt(i, this.tmpCol);
    }
    for (let i = 10; i < 18; i++) {
      this.tmpCol.setHSL((i * 0.53) % 1, 0.6, 0.6);
      this.people.setColorAt(i, this.tmpCol);
    }
    if (this.people.instanceColor) this.people.instanceColor.needsUpdate = true;
    this.group.add(this.people);
    this.folk = dressPeople(this.people, 'casual', { trial: true, owner: this.people });
  }

  private setInst(i: number, x: number, y: number, z: number, yaw: number, bob = 0) {
    this.tmpPos.set(x, y + bob, z);
    this.tmpEuler.set(0, yaw, 0);
    this.tmpQuat.setFromEuler(this.tmpEuler);
    this.tmpScale.setScalar(1);
    this.tmpMat.compose(this.tmpPos, this.tmpQuat, this.tmpScale);
    this.people.setMatrixAt(i, this.tmpMat);
  }

  private showPanel(title: string, body: string) {
    this.pTitle.textContent = title; this.pBody.textContent = body;
    this.pBtns.innerHTML = '';
    this.panel.style.display = 'block';
  }
  private closePanel() { this.mode = 'none'; this.panel.style.display = 'none'; }
  private btn(label: string, fn: () => void) {
    const b = document.createElement('button');
    b.textContent = label;
    b.style.cssText = 'padding:8px 16px;background:#5a2a10;color:#fff3d8;border:1px solid #ffb347;border-radius:6px;font-family:Rajdhani,sans-serif;font-weight:700;cursor:pointer';
    b.addEventListener('click', fn);
    this.pBtns.appendChild(b);
  }

  private openHaggle(i: number) {
    this.mode = 'haggle'; this.hStall = i; this.hRound = 0;
    this.hAsk = Math.round((20 + Math.random() * 30) / 5) * 5;
    this.hFloor = Math.round((this.hAsk * 0.7) / 5) * 5;
    this.renderHaggle(`Round 1 of 3 — asking ${this.hAsk} dollars for a ${ITEMS[this.stalls[i].kind]}. Offer 5-20 under asking.`);
  }
  private renderHaggle(body: string) {
    this.showPanel(`${KINDS[this.stalls[this.hStall].kind]} STALL — HAGGLE`, body);
    for (const d of [20, 15, 10, 5]) {
      const offer = this.hAsk - d;
      if (offer >= 5) this.btn(`Offer ${offer}`, () => this.haggleOffer(offer));
    }
  }
  private haggleOffer(offer: number) {
    this.hRound++;
    if (offer >= this.hFloor) {
      if (this.game.player.cash < offer) { this.game.bus.emit('toast', { big: 'NOT ENOUGH CASH', small: `The offer needs ${offer} dollars` }); this.closePanel(); return; }
      this.game.bus.emit('cash', { amount: -offer, reason: 'undercity market stall' });
      this.game.bus.emit('toast', { big: 'DEAL!', small: `${ITEMS[this.stalls[this.hStall].kind]} for ${offer} dollars` });
      this.closePanel();
      return;
    }
    if (this.hRound >= 3) {
      this.game.bus.emit('toast', { big: 'TRADER WALKS AWAY', small: 'Three rejections — try another stall' });
      this.closePanel();
      return;
    }
    this.hAsk = Math.max(this.hFloor, Math.round(this.hAsk * (1 - (0.10 + Math.random() * 0.20)) / 5) * 5);
    this.renderHaggle(`Rejected. Round ${this.hRound + 1} of 3 — the trader counters at ${this.hAsk} dollars.`);
  }

  private startShift() {
    this.shift = true; this.shiftT = SHIFT_LEN; this.shiftIdx = 0; this.shiftHold = 0; this.shiftPick = 0;
    this.shiftWants = [];
    for (let k = 0; k < SHIFT_N; k++) this.shiftWants.push(Math.floor(Math.random() * 4));
    this.game.bus.emit('toast', { big: 'STALL SHIFT', small: `Serve ${SHIFT_N} customers in order — A/D pick, hold E to serve` });
  }
  private endShift(pay: boolean) {
    this.shift = false; this.shiftHold = 0;
    if (pay) {
      const amt = 150 + Math.floor(Math.random() * 151);
      this.game.bus.emit('cash', { amount: amt, reason: 'undercity stall shift' });
      this.game.bus.emit('toast', { big: 'SHIFT DONE!', small: `+${amt} dollars — the halls glow tonight` });
    } else {
      this.game.bus.emit('toast', { big: 'SHIFT FAILED', small: 'The organiser is not pleased' });
    }
  }

  private startRace() {
    if (this.game.player.cash < 5) { this.game.bus.emit('toast', { big: 'RAT RACE', small: 'A bet costs 5 dollars' }); return; }
    this.game.bus.emit('cash', { amount: -5, reason: 'rat-race bet' });
    this.race = true; this.raceHits = 0; this.raceT = 15;
    this.game.bus.emit('toast', { big: 'RAT RACE!', small: 'Press E when the marker is in the green — 3 hits wins 25 dollars' });
  }

  private nearLadder(p: THREE.Vector3) {
    for (const lx of LADDERS) if (Math.hypot(p.x - lx, p.z - CZ) < 2.4) return lx;
    return -1;
  }
  private nearStall(p: THREE.Vector3) {
    let best = -1, bd = 3.2;
    for (let i = 0; i < this.stalls.length; i++) {
      const d = Math.hypot(p.x - this.stalls[i].x, p.z - this.stalls[i].z);
      if (d < bd) { bd = d; best = i; }
    }
    return best;
  }

  update(dt: number) {
    if (dt <= 0) return;
    const p = this.game.player.position;
    const cam = this.game.gfx.camera.position;
    this.inside = p.y < -2 && p.x > X0 - 4 && p.x < X1 + 4 && Math.abs(p.z - CZ) < 12;
    const nearCam = Math.abs(cam.y - FLOOR) < 4 && cam.x > X0 - 40 && cam.x < X1 + 40 && Math.abs(cam.z - CZ) < 40;
    const nearSurface = this.nearLadder(p) > 0 || Math.hypot(p.x - LADDERS[0], p.z - CZ) < 30 || Math.hypot(p.x - LADDERS[1], p.z - CZ) < 30;
    const wantVisible = this.inside || nearCam || nearSurface;
    if (wantVisible !== this.visible) {
      this.visible = wantVisible;
      this.group.visible = wantVisible;
      for (const l of this.lights) l.intensity = wantVisible ? 2.2 : 0;
    }
    const open = this.isOpen();
    if (!open && this.mode === 'haggle') this.closePanel();
    if (!this.visible) { this.hint.style.opacity = '0'; return; }

    // people: traders idle, shoppers walk between stalls and pause to browse
    if (open) {
      for (let i = 0; i < 10; i++)
        this.setInst(i, this.px[i], FLOOR, this.pz[i], this.pYaw[i], Math.sin(this.game.time * 1.6 + this.pPhase[i]) * 0.02);
      for (let i = 10; i < 18; i++) {
        if (this.pPause[i] > 0) {
          this.pPause[i] -= dt;
          this.setInst(i, this.px[i], FLOOR, this.pz[i], this.pYaw[i], Math.sin(this.game.time * 2 + this.pPhase[i]) * 0.015);
          if (this.pPause[i] <= 0) this.pTargetX[i] = Math.max(X0 + 4, Math.min(X1 - 4, this.pTargetX[i] + (Math.random() * 2 - 1) * 26));
        } else {
          const dx = this.pTargetX[i] - this.px[i];
          if (Math.abs(dx) < 0.4) { this.pPause[i] = 2 + Math.random() * 5; this.pz[i] = CZ + (Math.random() * 2 - 1) * 4.5; }
          else {
            const sp = 1.1 * dt;
            this.px[i] += Math.sign(dx) * Math.min(sp, Math.abs(dx));
            this.pYaw[i] = Math.sign(dx) > 0 ? Math.PI / 2 : -Math.PI / 2;
            this.setInst(i, this.px[i], FLOOR, this.pz[i], this.pYaw[i], Math.abs(Math.sin(this.game.time * 6 + this.pPhase[i])) * 0.05);
          }
        }
      }
      this.people.instanceMatrix.needsUpdate = true;
    }

    // surface blips while above ground near the market
    if (!this.inside && p.y > -1) {
      for (const lx of LADDERS) if (Math.hypot(p.x - lx, p.z - CZ) < 150) this.game.frameBlips.push({ x: lx, z: CZ, color: '#ffd98a' });
    }

    const onFoot = !this.game.player.vehicle;
    let text = '';
    const lx = this.nearLadder(p);

    // active minigames first
    if (this.shift) {
      if (!onFoot || !this.inside) { this.endShift(false); text = ''; }
      else {
        this.shiftT -= dt;
        const want = this.shiftWants[this.shiftIdx];
        if (this.game.input.pressed('KeyA')) this.shiftPick = (this.shiftPick + 3) % 4;
        if (this.game.input.pressed('KeyD')) this.shiftPick = (this.shiftPick + 1) % 4;
        const atDesk = Math.hypot(p.x - 126, p.z - (CZ - 2.5)) < 3.2;
        if (this.game.input.down('KeyE') && atDesk) this.shiftHold += dt;
        else this.shiftHold = 0;
        if (this.shiftHold >= 1) {
          this.shiftHold = 0;
          if (this.shiftPick === want) {
            this.shiftIdx++;
            this.game.bus.emit('toast', { big: 'SERVED!', small: `${KINDS[want]} handed over — ${this.shiftIdx}/${SHIFT_N}` });
            if (this.shiftIdx >= SHIFT_N) this.endShift(true);
            else this.shiftPick = 0;
          } else {
            this.game.bus.emit('toast', { big: 'WRONG GOODS', small: `That customer wanted ${KINDS[want]}` });
          }
        }
        text = this.shift
          ? `STALL SHIFT ${this.shiftIdx}/${SHIFT_N} · ${Math.ceil(this.shiftT)}s\nCustomer wants ${KINDS[want]} · your pick: ${KINDS[this.shiftPick]} · hold E at the desk [${'▓'.repeat(Math.min(8, Math.floor(this.shiftHold * 8)))}${'░'.repeat(Math.max(0, 8 - Math.floor(this.shiftHold * 8)))}]`
          : '';
      }
    } else if (this.race) {
      this.raceT -= dt;
      const zone = Math.abs(Math.sin(this.game.time * 2.2));
      if (this.game.input.pressed('KeyE')) {
        if (zone < 0.28) {
          this.raceHits++;
          if (this.raceHits >= 3) {
            this.race = false;
            this.game.bus.emit('cash', { amount: 25, reason: 'rat-race prize' });
            this.game.bus.emit('toast', { big: 'RACE WON!', small: '+25 dollars — the rats applaud' });
          }
        }
      }
      if (this.race && this.raceT <= 0) { this.race = false; this.game.bus.emit('toast', { big: 'RACE LOST', small: 'The rats scatter into the dark' }); }
      if (this.race) text = `RAT RACE — hits ${this.raceHits}/3 · ${Math.ceil(this.raceT)}s · E in the green · ${'▓'.repeat(Math.round(zone * 12))}${'░'.repeat(12 - Math.round(zone * 12))}${zone < 0.28 ? ' GREEN!' : ''}`;
    } else if (this.mode === 'haggle') {
      text = 'Haggling…';
      if (this.game.input.pressed('Escape')) this.closePanel();
    } else if (onFoot && lx > 0 && p.y > -1) {
      text = `E — Drop down to the Undercity Market (x=${lx})`;
    } else if (onFoot && lx > 0 && this.inside) {
      text = `E — Climb out of the market (x=${lx})`;
    } else if (onFoot && this.inside && open) {
      const si = this.nearStall(p);
      if (si >= 0) text = `E — Haggle at the ${KINDS[this.stalls[si].kind]} stall (${ITEMS[this.stalls[si].kind]})`;
      else if (Math.hypot(p.x - 126, p.z - (CZ - 2.5)) < 3.2) text = 'E — Stall shift: serve 6 customers (5 minutes)';
      else if (Math.hypot(p.x - 112, p.z - (CZ + 4.6)) < 3.4) text = 'E — Rat race: bet 5 dollars, 3 hits wins 25';
    }
    this.hint.textContent = text;
    this.hint.style.opacity = text ? '1' : '0';
    if (!onFoot || !this.game.input.pressed('KeyE') || this.shift || this.race || this.mode === 'haggle') return;

    if (lx > 0 && p.y > -1) {
      if (!open) { this.game.bus.emit('toast', { big: 'MARKET CLOSED', small: 'The Undercity Market opens at 17:00 — the grates are padlocked' }); return; }
      goThrough(this.game, new THREE.Vector3(lx, FLOOR, CZ + 1));
      if (!this.announced) { this.announced = true; this.game.bus.emit('toast', { big: 'UNDERCITY MARKET', small: 'Haggle the stalls, work the desk, bet the rats' }); }
      return;
    }
    if (lx > 0 && this.inside) { goThrough(this.game, new THREE.Vector3(lx, 0.18, CZ)); return; }
    if (this.inside && open) {
      const si = this.nearStall(p);
      if (si >= 0) { this.openHaggle(si); return; }
      if (Math.hypot(p.x - 126, p.z - (CZ - 2.5)) < 3.2) { this.startShift(); return; }
      if (Math.hypot(p.x - 112, p.z - (CZ + 4.6)) < 3.4) this.startRace();
    }
  }
}

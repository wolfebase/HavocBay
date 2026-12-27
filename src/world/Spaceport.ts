/**
 * S257 - The Fortuna Spaceport: a suborbital launch pad on Isla Fortuna
 * (level island pad at (-600, 1850), clear of the roads and the airstrip),
 * 120 m lattice launch tower, 28 m rocket, flame trench, a 20 x 12 m
 * walk-in mission-control hut (countdown board, 4 consoles, telemetry
 * wall, coffee cart) and a viewing terrace. 30 tourists + 4 technicians.
 * A launch fires once per in-game day at 18:00: 90 s countdown, ignition
 * shake, exhaust plume, then the rocket climbs and fades. DO: E at the
 * countdown board for a launch-officer shift (6 timing-bar hits pay
 * 250-500 dollars), E at the terrace for a 15 dollar tour ticket (+10 HP
 * flag, blip to the pad), E at the coffee cart for a 5 dollar coffee
 * (+10 HP). Open 08:00-20:00, beacon-lit at night.
 */
import * as THREE from 'three';
import { mats } from '../render/Mats';
import RAPIER from '@dimforge/rapier3d-compat';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { canvasTex } from './Materials';
import { airstripClear } from './IslandLayout';
import { dressPeople, type Crowd } from '../render/PeopleKit';

const TARGET_X = -600, TARGET_Z = 1850; // the 'spaceport' pad in IslandLayout.ts; the old target was in the sea and the search ended on Fortuna Loop
const OPEN_FROM = 8, OPEN_TO = 20;
const SHIFT_TIME = 300, SHIFT_HITS = 6, GREEN_LO = 0.42, GREEN_HI = 0.58;
const TICKET = 15, COFFEE = 5, COFFEE_CD = 30;
const N_PEOPLE = 34; // 30 tourists + 4 technicians

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count, c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  return g.setAttribute('color', new THREE.BufferAttribute(a, 3));
}
const flat = (g: THREE.BufferGeometry) => { const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n; };
function part(g: THREE.BufferGeometry, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0, hex = 0xffffff) {
  g.rotateX(rx); g.rotateY(ry); g.rotateZ(rz); g.translate(x, y, z); return tint(flat(g), hex);
}
function box(w: number, h: number, d: number, x: number, y: number, z: number, hex: number, ry = 0) { return part(new THREE.BoxGeometry(w, h, d), x, y, z, 0, ry, 0, hex); }
function cyl(rt: number, rb: number, h: number, x: number, y: number, z: number, hex: number, seg = 10, rx = 0, ry = 0) {
  return part(new THREE.CylinderGeometry(rt, rb, h, seg), x, y, z, rx, ry, 0, hex);
}
function cone(r: number, h: number, x: number, y: number, z: number, hex: number, seg = 12) {
  return part(new THREE.ConeGeometry(r, h, seg), x, y, z, 0, 0, 0, hex);
}
function personGeometry(): THREE.BufferGeometry {
  const p: THREE.BufferGeometry[] = [];
  p.push(box(0.32, 0.7, 0.32, -0.14, 0.35, 0, 0x3a4a6a), box(0.32, 0.7, 0.32, 0.14, 0.35, 0, 0x3a4a6a));
  p.push(box(0.62, 0.68, 0.36, 0, 1.05, 0, 0xffffff)); // shirt (instance-tinted)
  p.push(box(0.16, 0.55, 0.16, -0.44, 1.1, 0, 0xd8c8a8), box(0.16, 0.55, 0.16, 0.44, 1.1, 0, 0xd8c8a8));
  p.push(part(new THREE.SphereGeometry(0.2, 9, 7), 0, 1.6, 0, 0, 0, 0, 0xe8b890));
  return mergeGeometries(p, false)!;
}

export class Spaceport implements System {
  private folk: Crowd | null = null; // real people, see docs/COOKBOOK.md R25
  private root = new THREE.Group();
  private people!: THREE.InstancedMesh;
  private rocket!: THREE.Group;
  private rocketMat!: THREE.MeshStandardMaterial;
  private plume!: THREE.Points;
  private plumePos = new Float32Array(700 * 3);
  private plumeVel = new Float32Array(700 * 3);
  private plumeLife = new Float32Array(700);
  private plumeCursor = 0;
  private beaconMat = mats.uniqueBasic({ color: 0xff2222, transparent: true, opacity: 0.9 });
  private boardTex: THREE.CanvasTexture;
  private boardCtx: CanvasRenderingContext2D;
  private boardCanvas: HTMLCanvasElement;
  private boardMesh!: THREE.Mesh;
  private hint = document.createElement('div');
  private panel = document.createElement('div');
  private pTitle = document.createElement('div');
  private pBody = document.createElement('div');
  private pFill = document.createElement('div');
  private dummy = new THREE.Object3D();
  private px = TARGET_X;
  private pz = TARGET_Z;
  private py = 4;
  private hx = TARGET_X;
  private hz = TARGET_Z - 34;
  private hy = 4;
  private tx = TARGET_X + 32;
  private tz = TARGET_Z;
  private ty = 4;
  private boardPos = { x: 0, y: 0, z: 0 };
  private coffeePos = { x: 0, z: 0 };
  private pX = new Float32Array(N_PEOPLE);
  private pZ = new Float32Array(N_PEOPLE);
  private pWp = new Uint8Array(N_PEOPLE);
  private pPause = new Float32Array(N_PEOPLE);
  private wps: [number, number][] = [];
  private visible = false;
  private prevTod = -1;
  private countdown = -1; // seconds remaining, -1 = idle
  private flyT = -1; // seconds since ignition, -1 = on the pad
  private rocketY = 0;
  private launches = 0;
  private shifting = false;
  private hits = 0;
  private misses = 0;
  private shiftLeft = 0;
  private marker = 0;
  private markerDir = 1;
  private coffeeCd = 0;
  private tourUntil = -1;
  private lastBoardKey = '';
  private boardTick = 0;

  constructor(private game: Game) {
    (game as any).spaceport = this;
    this.boardCanvas = document.createElement('canvas');
    this.boardCanvas.width = 512; this.boardCanvas.height = 256;
    this.boardCtx = this.boardCanvas.getContext('2d')!;
    this.boardTex = new THREE.CanvasTexture(this.boardCanvas);
    this.boardTex.colorSpace = THREE.SRGBColorSpace;
    this.pickPad();
    this.buildKit();
    this.buildRocket();
    this.buildPeople();
    this.buildPlume();
    this.root.name = 'fortuna-spaceport';
    game.gfx.scene.add(this.root);
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffe9a8;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    this.panel.style.cssText = 'position:fixed;left:50%;bottom:132px;transform:translateX(-50%);width:460px;background:rgba(10,20,40,.92);border:1px solid #57c8ff;border-radius:10px;padding:12px 16px;color:#d8f4ff;font-family:Rajdhani,sans-serif;z-index:35;display:none';
    this.pTitle.style.cssText = 'font-size:22px;font-weight:800;letter-spacing:2px;color:#57c8ff;text-align:center';
    this.pBody.style.cssText = 'font-size:16px;text-align:center;margin-top:4px;min-height:22px';
    this.pFill.style.cssText = 'height:8px;margin-top:10px;background:#57c8ff;border-radius:4px;width:0%';
    this.panel.append(this.pTitle, this.pBody, this.pFill);
    (document.getElementById('ui') ?? document.body).appendChild(this.panel);
    this.wps = [
      [this.tx, this.tz - 4], [this.tx + 5, this.tz + 3], [this.tx - 4, this.tz + 4],
      [this.px + 10, this.pz + 14], [this.px - 10, this.pz + 14], [this.px + 16, this.pz - 8],
      [this.hx - 6, this.hz - 9], [this.hx + 6, this.hz - 9], [this.px + 8, this.pz - 16],
    ];
    for (let i = 0; i < N_PEOPLE; i++) {
      if (i < 30) { const w = this.wps[i % this.wps.length]; this.pX[i] = w[0]; this.pZ[i] = w[1]; }
      else { this.pX[i] = this.px - 15 + (i - 30) * 2.4; this.pZ[i] = this.pz + 3; }
    }
    this.drawBoard('FORTUNA SPACEPORT', 'NEXT LAUNCH 18:00', '#57c8ff');
  }

  debug() {
    return { active: this.shifting || this.countdown >= 0 || this.flyT >= 0, visible: this.visible,
      countdown: this.countdown >= 0 ? Math.ceil(this.countdown) : -1, launches: this.launches,
      pad: { x: this.px, z: this.pz, y: +this.py.toFixed(1) }, tourists: 30, shifting: this.shifting,
      hits: this.hits, open: this.isOpen(), tod: +this.game.gfx.timeOfDay.toFixed(2) };
  }

  /** Test / cheat hook: fire the 90 s countdown now. */
  startLaunch() { if (this.countdown < 0 && this.flyT < 0) { this.countdown = 90; this.boardTick = 0; } }

  private ground(x: number, z: number) {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* fallback */ }
    return 4;
  }
  private isOpen() { const h = this.game.gfx.timeOfDay; return h >= OPEN_FROM && h < OPEN_TO; }
  private setHint(text: string) { if (this.hint.textContent !== text) this.hint.textContent = text; this.hint.style.opacity = text ? '1' : '0'; }
  private showPanel(title: string, body: string) { this.pTitle.textContent = title; this.pBody.textContent = body; this.panel.style.display = 'block'; }
  private hidePanel() { this.panel.style.display = 'none'; }
  private solid(x: number, y: number, z: number, hx: number, hy: number, hz: number) {
    try { this.game.world.createCollider(RAPIER.ColliderDesc.cuboid(hx, hy, hz).setTranslation(x, y + hy, z).setFriction(0.9)); } catch { /* no collider */ }
  }
  private pay(amount: number, reason: string) { this.game.bus.emit('cash', { amount, reason }); }
  private dist(x: number, z: number) { const p = this.game.player.position; return Math.hypot(p.x - x, p.z - z); }

  private pickPad() {
    const cands: { x: number; z: number; d: number }[] = [];
    for (let dx = -220; dx <= 220; dx += 20) for (let dz = -200; dz <= 200; dz += 20) {
      const x = TARGET_X + dx, z = TARGET_Z + dz;
      if (x < -900 || x > -60 || z < 1700 || z > 2120) continue;
      cands.push({ x, z, d: Math.hypot(dx, dz) });
    }
    cands.sort((a, b) => a.d - b.d);
    for (const c of cands) {
      if (airstripClear(c.x, c.z)) continue;
      const y = this.ground(c.x, c.z);
      if (y >= 3) { this.px = c.x; this.pz = c.z; this.py = y; break; }
    }
    if (this.py < 3) { this.px = TARGET_X; this.pz = TARGET_Z - 20; this.py = this.ground(this.px, this.pz); }
    this.hz = airstripClear(this.px, this.pz - 34) ? this.pz + 34 : this.pz - 34;
    this.hx = this.px; this.hy = this.ground(this.hx, this.hz);
    this.tx = this.px + 34; this.tz = this.pz; this.ty = this.ground(this.tx, this.tz);
    this.boardPos = { x: this.hx, y: this.hy + 2.2, z: this.hz - 5.85 };
    this.coffeePos = { x: this.hx + 7.5, z: this.hz + 4.5 };
  }

  private buildKit() {
    const parts: THREE.BufferGeometry[] = [];
    const METAL = 0x9aa4b0, DARKM = 0x4a5260, WHITE = 0xe8ecef, ORANGE = 0xe06a2a, CYAN = 0x57c8ff, CONC = 0x9a9a92;
    // launch pad slab + flame trench + hazard markings
    parts.push(box(46, 0.5, 46, this.px, this.py + 0.25, this.pz, CONC));
    parts.push(box(24, 0.25, 5, this.px + 10, this.py + 0.55, this.pz, 0x2a2a2a));
    for (let i = 0; i < 8; i++) parts.push(box(3.5, 0.06, 0.8, this.px - 18 + i * 5, this.py + 0.55, this.pz + 21, i % 2 ? ORANGE : 0x222222));
    // 120 m lattice launch tower at px-15, legs taper 2.2 -> 1.2 m
    const TX = this.px - 15, TZ = this.pz;
    for (let s = 0; s < 8; s++) {
      const y0 = this.py + s * 15, h = 15, off = 2.2 - (s * 0.125);
      for (const sx of [-1, 1]) for (const sz of [-1, 1]) parts.push(box(0.55, h + 0.4, 0.55, TX + sx * off, y0 + h / 2, TZ + sz * off, METAL));
      parts.push(box(off * 2 + 0.55, 0.45, 0.45, TX, y0 + h, TZ - off, DARKM), box(off * 2 + 0.55, 0.45, 0.45, TX, y0 + h, TZ + off, DARKM));
      parts.push(box(0.45, 0.45, off * 2 + 0.55, TX - off, y0 + h, TZ, DARKM), box(0.45, 0.45, off * 2 + 0.55, TX + off, y0 + h, TZ, DARKM));
    }
    parts.push(box(4.6, 2.6, 4.6, TX, this.py + 121.3, TZ, DARKM)); // top cab
    parts.push(cyl(0.12, 0.12, 12, TX, this.py + 129, TZ, METAL, 6));
    parts.push(box(0.35, 120, 0.35, TX + 3.1, this.py + 60, TZ, DARKM)); // service rail
    for (const ay of [8, 18, 28]) parts.push(box(14, 0.7, 0.7, TX + 7, this.py + ay, TZ, ORANGE)); // arms to the rocket
    this.solid(TX, this.py, TZ, 2.6, 2, 2.6);
    // mission-control hut 20 x 12, north door gap facing -z
    const W = 20, D = 12, H = 3.4;
    parts.push(box(W + 1, 0.3, D + 1, this.hx, this.hy + 0.15, this.hz, 0xb8b0a0));
    parts.push(box(W / 2 - 0.8, H, 0.25, this.hx - (W / 4 + 0.4), this.hy + H / 2, this.hz - D / 2, 0xd8e4ee));
    parts.push(box(W / 2 - 0.8, H, 0.25, this.hx + (W / 4 + 0.4), this.hy + H / 2, this.hz - D / 2, 0xd8e4ee));
    parts.push(box(1.6, 1.0, 0.25, this.hx, this.hy + H - 0.5, this.hz - D / 2, 0x8a9ab0));
    parts.push(box(1.7, 2.3, 0.12, this.hx, this.hy + 1.15, this.hz - D / 2 + 0.15, 0x2a6a8a));
    parts.push(box(W, H, 0.25, this.hx, this.hy + H / 2, this.hz + D / 2, 0xd8e4ee));
    parts.push(box(0.25, H, D, this.hx - W / 2, this.hy + H / 2, this.hz, 0xd8e4ee), box(0.25, H, D, this.hx + W / 2, this.hy + H / 2, this.hz, 0xd8e4ee));
    parts.push(box(W + 1.2, 0.25, D + 1.2, this.hx, this.hy + H + 0.35, this.hz, 0x3a6a8a));
    parts.push(box(8, 0.9, 0.3, this.hx - 5, this.hy + H + 1.1, this.hz - D / 2 - 0.2, ORANGE)); // roof sign band
    this.solid(this.hx - W / 4 - 0.4, this.hy, this.hz - D / 2, W / 4 - 0.4, H / 2, 0.15);
    this.solid(this.hx + W / 4 + 0.4, this.hy, this.hz - D / 2, W / 4 - 0.4, H / 2, 0.15);
    this.solid(this.hx, this.hy, this.hz + D / 2, W / 2, H / 2, 0.15);
    this.solid(this.hx - W / 2, this.hy, this.hz, 0.15, H / 2, D / 2);
    this.solid(this.hx + W / 2, this.hy, this.hz, 0.15, H / 2, D / 2);
    // interior: 4 consoles along the south wall, telemetry wall, coffee cart
    for (let i = 0; i < 4; i++) {
      const cx = this.hx - 7.5 + i * 4.5, cz = this.hz + 4.6;
      parts.push(box(3, 0.9, 0.7, cx, this.hy + 0.45, cz, 0x5a6a7a));
      parts.push(box(2.4, 0.7, 0.15, cx, this.hy + 1.35, cz - 0.3, CYAN));
      this.solid(cx, this.hy, cz, 1.5, 0.45, 0.4);
    }
    parts.push(box(9, 1.8, 0.15, this.hx - 4, this.hy + 1.9, this.hz - D / 2 + 0.4, 0x1a3a52));
    for (let i = 0; i < 5; i++) parts.push(box(1.5, 1.2, 0.06, this.hx - 7.4 + i * 1.7, this.hy + 1.9, this.hz - D / 2 + 0.5, CYAN));
    parts.push(box(1.6, 1.0, 0.8, this.coffeePos.x, this.hy + 0.5, this.coffeePos.z, 0x8a5a30));
    for (let i = 0; i < 4; i++) parts.push(cyl(0.09, 0.09, 0.3, this.coffeePos.x - 0.6 + i * 0.4, this.hy + 1.2, this.coffeePos.z, 0xffffff, 6));
    this.solid(this.coffeePos.x, this.hy, this.coffeePos.z, 0.8, 0.5, 0.4);
    // countdown board inside, on the north wall facing +z
    this.boardMesh = new THREE.Mesh(new THREE.PlaneGeometry(7, 3.5),
      mats.basic({ map: this.boardTex, toneMapped: false }));
    this.boardMesh.position.set(this.boardPos.x, this.boardPos.y, this.boardPos.z + 0.15);
    this.boardMesh.name = 'spaceport-countdown-board';
    this.root.add(this.boardMesh);
    // viewing terrace east of the pad + rail posts
    parts.push(box(14, 0.4, 10, this.tx, this.ty + 0.2, this.tz, 0x9a8a70));
    for (const sx of [-6.5, 6.5]) for (let i = 0; i < 4; i++) parts.push(box(0.15, 1.1, 0.15, this.tx + sx, this.ty + 0.9, this.tz - 4.5 + i * 3, METAL));
    for (const sz of [-4.5, 4.5]) for (let i = 0; i < 4; i++) parts.push(box(0.15, 1.1, 0.15, this.tx - 6.5 + i * 4.33, this.ty + 0.9, this.tz + sz, METAL));
    parts.push(box(4, 1, 0.2, this.tx, this.ty + 1.4, this.tz - 4.6, ORANGE)); // terrace sign band
    // floodlight poles around the pad
    for (const [fx, fz] of [[-20, -20], [20, -20], [-20, 20], [20, 20]] as const) {
      parts.push(cyl(0.15, 0.2, 9, this.px + fx, this.py + 4.5, this.pz + fz, DARKM, 7));
      parts.push(box(1.6, 0.5, 0.4, this.px + fx, this.py + 9.1, this.pz + fz, 0xfff0c0));
    }
    const mesh = new THREE.Mesh(mergeGeometries(parts)!, mats.std({ vertexColors: true, roughness: 0.85 }));
    mesh.castShadow = true; mesh.receiveShadow = true; mesh.name = 'spaceport-kit';
    this.root.add(mesh);
    // pulsing beacons: tower top + pad corners
    const bg: THREE.BufferGeometry[] = [];
    bg.push(part(new THREE.SphereGeometry(0.55, 8, 6), TX, this.py + 124.5, TZ, 0, 0, 0, 0xffffff));
    for (const [bx, bz] of [[-22, -22], [22, -22], [-22, 22], [22, 22]] as const)
      bg.push(part(new THREE.SphereGeometry(0.4, 8, 6), this.px + bx, this.py + 0.8, this.pz + bz, 0, 0, 0, 0xffffff));
    const beacons = new THREE.Mesh(mergeGeometries(bg)!, this.beaconMat);
    beacons.name = 'spaceport-beacons';
    this.root.add(beacons);
  }

  private buildRocket() {
    const p: THREE.BufferGeometry[] = [];
    p.push(cyl(1.4, 1.4, 18, 0, 9, 0, 0xe8ecef, 14)); // body
    p.push(cone(1.4, 6, 0, 21, 0, 0xe06a2a, 14)); // nose
    p.push(cyl(1.44, 1.44, 2.2, 0, 14, 0, 0x2a6a8a, 14)); // band
    p.push(cyl(1.44, 1.44, 1.2, 0, 4, 0, 0xe06a2a, 14));
    for (let i = 0; i < 4; i++) {
      const a = (i / 4) * Math.PI * 2 + Math.PI / 4;
      p.push(box(0.18, 5.5, 1.6, Math.cos(a) * 1.55, 2.6, Math.sin(a) * 1.55, 0xe06a2a, -a));
    }
    p.push(cyl(0.9, 1.3, 1.6, 0, 0.4, 0, 0x777777, 12)); // engine bell
    this.rocketMat = mats.unique({ vertexColors: true, roughness: 0.55, transparent: true });
    this.rocket = new THREE.Group();
    const mesh = new THREE.Mesh(mergeGeometries(p)!, this.rocketMat);
    mesh.castShadow = true; mesh.name = 'fortuna-rocket';
    this.rocket.add(mesh);
    this.rocket.position.set(this.px, this.py + 0.5, this.pz);
    this.root.add(this.rocket);
  }

  private buildPeople() {
    this.people = new THREE.InstancedMesh(personGeometry(), mats.std({ vertexColors: true, roughness: 0.8 }), N_PEOPLE);
    this.people.name = 'spaceport-people';
    this.people.castShadow = true;
    this.people.frustumCulled = false;
    const cols = [0xff6a4a, 0x4a9aff, 0xffe04a, 0x6aff8a, 0xff4aa8, 0x9a7aff, 0xffffff, 0xffa04a];
    const col = new THREE.Color();
    for (let i = 0; i < N_PEOPLE; i++) this.people.setColorAt(i, col.setHex(i >= 30 ? 0xe06a2a : cols[i % cols.length]));
    if (this.people.instanceColor) this.people.instanceColor.needsUpdate = true;
    this.root.add(this.people);
    this.folk = dressPeople(this.people, 'casual', { trial: true, owner: this.people });
  }

  private buildPlume() {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(this.plumePos, 3));
    this.plume = new THREE.Points(geo, new THREE.PointsMaterial({ color: 0xffa040, size: 5.5, sizeAttenuation: true,
      transparent: true, opacity: 0.85, blending: THREE.AdditiveBlending, depthWrite: false }));
    this.plume.name = 'spaceport-plume';
    this.plume.frustumCulled = false;
    this.plume.visible = false;
    this.root.add(this.plume);
  }

  private drawBoard(big: string, small: string, color: string) {
    const g = this.boardCtx;
    g.fillStyle = '#04101e'; g.fillRect(0, 0, 512, 256);
    g.strokeStyle = color; g.lineWidth = 6; g.strokeRect(8, 8, 496, 240);
    g.textAlign = 'center'; g.textBaseline = 'middle';
    g.font = 'bold 52px Rajdhani, sans-serif'; g.fillStyle = color; g.fillText(big, 256, 96);
    g.font = 'bold 34px Rajdhani, sans-serif'; g.fillStyle = '#ffffff'; g.fillText(small, 256, 176);
    this.boardTex.needsUpdate = true;
  }

  private updatePeople(dt: number, t: number) {
    if (!this.isOpen()) { this.people.visible = false; return; }
    this.people.visible = true;
    for (let i = 0; i < N_PEOPLE; i++) {
      if (i >= 30) {
        // technicians: small bob near the tower base
        this.dummy.position.set(this.pX[i] + Math.sin(t * 0.6 + i) * 0.4, this.py + 0.5 + Math.abs(Math.sin(t * 4 + i)) * 0.03, this.pZ[i]);
        this.dummy.rotation.y = Math.sin(t * 0.4 + i * 1.3) * 0.6;
      } else if (this.pPause[i] > 0) {
        this.pPause[i] -= dt;
        this.dummy.position.set(this.pX[i], this.ground(this.pX[i], this.pZ[i]) + 0.4 + Math.abs(Math.sin(t * 4.5 + i)) * 0.03, this.pZ[i]);
        this.dummy.rotation.y = Math.sin(t * 0.5 + i) * 0.4;
      } else {
        const wp = this.wps[this.pWp[i] % this.wps.length];
        const dx = wp[0] - this.pX[i], dz = wp[1] - this.pZ[i], d = Math.hypot(dx, dz);
        if (d > 0.6) {
          const step = Math.min(d, 1.5 * dt);
          this.pX[i] += dx / d * step; this.pZ[i] += dz / d * step;
          this.dummy.rotation.y = Math.atan2(dx, dz);
        } else { this.pPause[i] = 2 + (i % 4); this.pWp[i]++; this.dummy.rotation.y = Math.sin(t * 0.5 + i) * 0.4; }
        this.dummy.position.set(this.pX[i], this.ground(this.pX[i], this.pZ[i]) + 0.4 + Math.abs(Math.sin(t * 5 + i * 1.7)) * 0.04, this.pZ[i]);
      }
      this.dummy.scale.set(1, 1, 1);
      this.dummy.updateMatrix();
      this.people.setMatrixAt(i, this.dummy.matrix);
    }
    this.people.instanceMatrix.needsUpdate = true;
  }

  private spawnPlume() {
    for (let n = 0; n < 10; n++) {
      const i = this.plumeCursor; this.plumeCursor = (this.plumeCursor + 1) % 700;
      const bx = this.px + (Math.random() - 0.5) * 3, bz = this.pz + (Math.random() - 0.5) * 3;
      this.plumePos[i * 3] = bx; this.plumePos[i * 3 + 1] = this.py + 0.6; this.plumePos[i * 3 + 2] = bz;
      this.plumeVel[i * 3] = (Math.random() - 0.5) * 9; this.plumeVel[i * 3 + 1] = 3 + Math.random() * 6; this.plumeVel[i * 3 + 2] = (Math.random() - 0.5) * 9;
      this.plumeLife[i] = 1.1 + Math.random() * 0.5;
    }
  }

  private updatePlume(dt: number) {
    if (this.flyT < 0) { this.plume.visible = false; return; }
    this.plume.visible = true;
    if (this.flyT < 4) this.spawnPlume();
    let any = false;
    for (let i = 0; i < 700; i++) {
      if (this.plumeLife[i] <= 0) continue;
      any = true;
      this.plumeLife[i] -= dt;
      this.plumePos[i * 3] += this.plumeVel[i * 3] * dt;
      this.plumePos[i * 3 + 1] += this.plumeVel[i * 3 + 1] * dt;
      this.plumePos[i * 3 + 2] += this.plumeVel[i * 3 + 2] * dt;
      this.plumeVel[i * 3 + 1] += 2 * dt; // hot gas keeps rising, then the plume billows out
      this.plumeVel[i * 3] *= 1 - 0.6 * dt; this.plumeVel[i * 3 + 2] *= 1 - 0.6 * dt;
    }
    if (!any) this.plume.visible = false;
    (this.plume.geometry.getAttribute('position') as THREE.BufferAttribute).needsUpdate = true;
  }

  update(dt: number) {
    if (dt <= 0) return;
    const t = this.game.time, p = this.game.player.position;
    const cam = this.game.gfx.camera.position;
    const camDist = Math.hypot(cam.x - this.px, cam.z - this.pz);
    const playerDist = Math.hypot(p.x - this.px, p.z - this.pz);
    this.visible = camDist < 1200;
    this.root.visible = this.visible;
    if (this.visible) {
      const night = this.game.gfx.night > 0.2;
      this.beaconMat.opacity = night ? 0.4 + 0.6 * Math.abs(Math.sin(t * 2.4)) : 0.35;
      if (camDist < 600) this.updatePeople(dt, t);
      else this.people.visible = false;
      this.updatePlume(dt);
    }
    // daily 18:00 launch
    const tod = this.game.gfx.timeOfDay;
    if (this.prevTod >= 0 && this.prevTod < 18 && tod >= 18) this.startLaunch();
    this.prevTod = tod;
    if (this.countdown >= 0) {
      this.countdown -= dt;
      if (this.countdown <= 0) {
        this.countdown = -1; this.flyT = 0; this.launches++;
        this.game.shake = Math.max(this.game.shake, 0.35);
        this.game.bus.emit('launch', { pos: { x: this.px, y: this.py, z: this.pz } });
        this.game.bus.emit('toast', { big: 'LIFTOFF!', small: 'Fortuna Spaceport - clear the pad' });
      }
    }
    if (this.flyT >= 0) {
      this.flyT += dt;
      this.rocketY += (14 + this.flyT * 22) * dt;
      this.rocket.position.set(this.px + Math.sin(this.flyT * 1.3) * this.flyT * 0.35, this.py + 0.5 + this.rocketY, this.pz);
      this.rocketMat.opacity = Math.max(0, 1 - Math.max(0, this.flyT - 5) / 2.5);
      if (this.flyT > 7.5) { this.flyT = -1; this.rocketY = 0; this.rocketMat.opacity = 1; this.rocket.position.set(this.px, this.py + 0.5, this.pz); }
    }
    // countdown board: redraw at most every 0.25 s, only when near
    if (this.visible && camDist < 600) {
      this.boardTick += dt;
      const key = this.countdown >= 0 ? `T-${Math.ceil(this.countdown)}` : this.flyT >= 0 ? 'LIFTOFF' : 'IDLE';
      if (this.boardTick > 0.25 && this.lastBoardKey !== key) {
        this.lastBoardKey = key; this.boardTick = 0;
        if (this.countdown >= 0) this.drawBoard(`T-${Math.ceil(this.countdown)}`, this.shifting ? 'LAUNCH OFFICER ON DUTY' : 'STAND BY - IGNITION', '#ff5040');
        else if (this.flyT >= 0) this.drawBoard('LIFTOFF!', 'FORTUNA-1 AWAY', '#ffd23f');
        else this.drawBoard('FORTUNA SPACEPORT', 'NEXT LAUNCH 18:00', '#57c8ff');
      }
    }
    if (this.coffeeCd > 0) this.coffeeCd -= dt;
    if (playerDist > 600) { this.setHint(''); if (this.shifting) this.endShift(0); return; }
    const onFoot = !this.game.player.vehicle;
    const nearBoard = onFoot && this.dist(this.boardPos.x, this.boardPos.z) < 3.6;
    const nearTerrace = onFoot && this.dist(this.tx, this.tz) < 4.5;
    const nearCoffee = onFoot && this.dist(this.coffeePos.x, this.coffeePos.z) < 3.2;
    const open = this.isOpen();
    if (this.tourUntil > t) this.game.frameBlips.push({ x: this.px, z: this.pz, color: '#57c8ff' });
    if (this.shifting) {
      if (!onFoot || this.dist(this.boardPos.x, this.boardPos.z) > 12) { this.endShift(0); return; }
      this.shiftLeft -= dt;
      if (this.shiftLeft <= 0) { this.endShift(0); return; }
      this.marker += this.markerDir * dt / 2.4;
      if (this.marker > 1) { this.marker = 1; this.markerDir = -1; }
      if (this.marker < 0) { this.marker = 0; this.markerDir = 1; }
      if (this.game.input.pressed('KeyE')) {
        if (this.marker >= GREEN_LO && this.marker <= GREEN_HI) {
          this.hits++;
          this.game.bus.emit('toast', { big: 'CHECK PASSED', small: `${this.hits} of ${SHIFT_HITS}` });
          if (this.hits >= SHIFT_HITS) { this.endShift(250 + Math.round(Math.random() * 250)); return; }
        } else {
          this.misses++;
          this.game.bus.emit('toast', { big: 'CHECK MISSED', small: 'Hit E inside the green zone' });
        }
      }
      this.showPanel('LAUNCH OFFICER', `Check ${Math.min(this.hits + 1, SHIFT_HITS)} of ${SHIFT_HITS} - MARKER ${Math.round(this.marker * 100)}% (GREEN ${Math.round(GREEN_LO * 100)}-${Math.round(GREEN_HI * 100)}%) - ${Math.ceil(this.shiftLeft)} s`);
      this.pFill.style.width = `${(this.marker * 100).toFixed(1)}%`;
      this.setHint('');
      return;
    }
    if (nearBoard) this.setHint(open ? 'E - Launch-officer shift (6 checks)' : 'MISSION CONTROL CLOSED - 08:00-20:00');
    else if (nearTerrace) this.setHint(open ? `E - Tour ticket ${TICKET} dollars` : 'TERRACE CLOSED');
    else if (nearCoffee) this.setHint(open ? (this.coffeeCd <= 0 ? `E - Coffee ${COFFEE} dollars (+10 HP)` : 'COFFEE - on cooldown') : 'CART CLOSED');
    else this.setHint('');
    if (!open || !onFoot) return;
    if (nearBoard && this.game.input.pressed('KeyE')) {
      this.shifting = true; this.hits = 0; this.misses = 0; this.shiftLeft = SHIFT_TIME; this.marker = 0; this.markerDir = 1;
      this.game.bus.emit('toast', { big: 'LAUNCH OFFICER', small: 'Hit E in the green zone, 6 times' });
    } else if (nearTerrace && this.game.input.pressed('KeyE')) {
      if (this.game.player.cash >= TICKET) {
        this.pay(-TICKET, 'spaceport tour');
        this.tourUntil = t + 600;
        this.game.player.health = Math.min(100, this.game.player.health + 10);
        this.game.bus.emit('toast', { big: 'TOUR TICKET', small: 'Pad blip set - +10 HP' });
      } else this.game.bus.emit('toast', { big: 'NOT ENOUGH CASH', small: `A ticket is ${TICKET} dollars` });
    } else if (nearCoffee && this.coffeeCd <= 0 && this.game.input.pressed('KeyE')) {
      if (this.game.player.cash >= COFFEE) {
        this.pay(-COFFEE, 'spaceport coffee');
        this.game.player.health = Math.min(100, this.game.player.health + 10);
        this.coffeeCd = COFFEE_CD;
        this.game.bus.emit('toast', { big: 'COFFEE', small: 'Mission-control blend. +10 HP' });
      } else this.game.bus.emit('toast', { big: 'NOT ENOUGH CASH', small: `Coffee is ${COFFEE} dollars` });
    }
  }

  private endShift(pay: number) {
    if (!this.shifting) return;
    this.shifting = false; this.hidePanel();
    if (pay > 0) { this.pay(pay, 'spaceport launch officer'); this.game.bus.emit('toast', { big: 'SHIFT COMPLETE!', small: `+${pay} dollars` }); }
    else this.game.bus.emit('toast', { big: 'SHIFT OVER', small: `${this.hits} of ${SHIFT_HITS} checks - no payout` });
  }
}

/**
 * S248 - Bayline Riding Stables. A riding school in the east outskirts
 * centred on (900, -350), ground sampled from city.heightAt: an 18 x 12 m
 * walk-in stable block (south door facing +z) with 8 stalls and a tack
 * room, a 30 x 20 m sand arena with 4 jump fences, a feed shed, 6
 * instanced horses and 4 staff (07:00-19:00). Press E at the tack desk for
 * a 10 dollar lesson - ride the arena horse with W/S/A/D (scripted rider,
 * no horse mount exists yet) and thread all 4 fences in order within 4
 * minutes for 150-300 dollars. Press E at a stall for a 5-minute grooming
 * shift: visit 6 horses in order, hold E for 2 s each. Press E at the feed
 * shed for a 5 dollar carrot (+10 HP). One merged kit mesh + one horse
 * InstancedMesh + one gate InstancedMesh.
 */
import * as THREE from 'three';
import { mats } from '../render/Mats';
import RAPIER from '@dimforge/rapier3d-compat';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { canvasTex } from './Materials';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { dress } from '../render/AnimalKit';

const CX = 900, CZ = -350;
const STABLE = { x: 888, z: -368, w: 18, d: 12 };
const TACK = { x: 882.5, z: -368 };
const FEED = { x: 930, z: -368 };
const ARENA = { x: 912, z: -348, w: 30, d: 20 };
const OPEN_FROM = 7, OPEN_TO = 19;
const LESSON_COST = 10, CARROT_COST = 5, CARROT_CD = 30;
const GROOM_TIME = 300, HOLD_TIME = 2, FENCE_TIME = 240, LESSON_TIME = 600;

const GATES: { x: number; z: number; name: string }[] = [
  { x: 904, z: -352, name: 'WEST FENCE' },
  { x: 920, z: -344, name: 'EAST FENCE' },
  { x: 912, z: -341, name: 'NORTH FENCE' },
  { x: 912, z: -355, name: 'SOUTH FENCE' },
];
const STALL_X: number[] = [];
for (let i = 0; i < 8; i++) STALL_X.push(881 + i * 2.2);
const HORSE_HOME: { x: number; z: number; yaw: number }[] = [
  { x: STALL_X[0], z: -372, yaw: Math.PI }, { x: STALL_X[1], z: -372, yaw: Math.PI },
  { x: STALL_X[2], z: -372, yaw: Math.PI }, { x: STALL_X[3], z: -372, yaw: Math.PI },
  { x: 868, z: -352, yaw: 0.4 }, { x: 874, z: -340, yaw: -0.6 },
];
const COATS = [0x6b3f22, 0x3a2a1c, 0xd8c9a8, 0x8a5a30, 0x2b2320, 0xb8a888];
const STAFF_COLS = [0x2f6f4f, 0xc94f2e, 0x2e5aa8, 0xd9a62e];

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count, c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  return g.setAttribute('color', new THREE.BufferAttribute(a, 3));
}
const flat = (g: THREE.BufferGeometry) => { const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n; };
function part(g: THREE.BufferGeometry, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0, hex = 0xffffff) {
  g.rotateX(rx); g.rotateY(ry); g.rotateZ(rz); g.translate(x, y, z); return tint(flat(g), hex);
}
function box(w: number, h: number, d: number, x: number, y: number, z: number, hex: number, ry = 0) {
  return part(new THREE.BoxGeometry(w, h, d), x, y, z, 0, ry, 0, hex);
}
function cyl(rt: number, rb: number, h: number, x: number, y: number, z: number, hex: number, seg = 10, rx = 0) {
  return part(new THREE.CylinderGeometry(rt, rb, h, seg), x, y, z, rx, 0, 0, hex);
}

function horseGeometry(ridden: boolean): THREE.BufferGeometry {
  const p: THREE.BufferGeometry[] = [];
  p.push(box(0.85, 1.0, 2.2, 0, 1.25, 0, 0xffffff)); // body
  p.push(box(0.7, 0.9, 0.9, 0, 1.75, 0.8, 0xffffff)); // chest/shoulder
  p.push(box(0.32, 1.0, 0.55, 0, 2.15, 1.35, 0x3a2a1c, 0)); // neck, dark mane side below
  p.push(box(0.34, 0.9, 0.5, 0, 2.3, 1.3, 0x2b2018)); // mane
  p.push(box(0.36, 0.42, 0.85, 0, 2.55, 1.85, 0xffffff)); // head
  p.push(box(0.1, 0.35, 0.1, -0.14, 2.85, 1.55, 0x2b2018)); // ears
  p.push(box(0.1, 0.35, 0.1, 0.14, 2.85, 1.55, 0x2b2018));
  for (const [lx, lz] of [[-0.32, 0.85], [0.32, 0.85], [-0.32, -0.85], [0.32, -0.85]])
    p.push(box(0.2, 1.15, 0.2, lx, 0.57, lz, 0xffffff));
  p.push(box(0.16, 0.9, 0.16, 0, 1.7, -1.25, 0x2b2018)); // tail
  if (ridden) {
    p.push(box(1.0, 0.14, 1.1, 0, 1.85, 0, 0xc94f2e)); // saddle blanket
    p.push(box(0.6, 0.22, 0.6, 0, 1.98, 0, 0x5a3a1c)); // saddle
    p.push(box(0.55, 0.75, 0.35, 0, 2.35, 0, 0x2e5aa8)); // rider torso
    p.push(part(new THREE.SphereGeometry(0.2, 10, 8), 0, 2.95, 0, 0, 0, 0, 0xc98f6b)); // rider head
  }
  return mergeGeometries(p, false)!;
}
function personGeometry(): THREE.BufferGeometry {
  const p: THREE.BufferGeometry[] = [];
  p.push(box(0.3, 0.7, 0.3, -0.14, 0.35, 0, 0x3a3f4a), box(0.3, 0.7, 0.3, 0.14, 0.35, 0, 0x3a3f4a));
  p.push(box(0.62, 0.68, 0.36, 0, 1.05, 0, 0xffffff));
  p.push(box(0.16, 0.55, 0.16, -0.44, 1.1, 0, 0x3a3f4a), box(0.16, 0.55, 0.16, 0.44, 1.1, 0, 0x3a3f4a));
  p.push(part(new THREE.SphereGeometry(0.2, 10, 8), 0, 1.6, 0, 0, 0, 0, 0xc98f6b));
  return mergeGeometries(p, false)!;
}
function gateGeometry(): THREE.BufferGeometry {
  const p: THREE.BufferGeometry[] = [];
  p.push(box(0.16, 1.25, 0.16, -1.6, 0.62, 0, 0xffffff), box(0.16, 1.25, 0.16, 1.6, 0.62, 0, 0xffffff));
  p.push(box(3.4, 0.13, 0.13, 0, 0.72, 0, 0xffd45a), box(3.4, 0.13, 0.13, 0, 1.1, 0, 0xffd45a));
  p.push(box(0.5, 0.3, 0.3, -1.6, 0.15, 0, 0x8a6b45), box(0.5, 0.3, 0.3, 1.6, 0.15, 0, 0x8a6b45));
  return mergeGeometries(p, false)!;
}

export class RidingStables implements System {
  private root = new THREE.Group();
  private horses!: THREE.InstancedMesh;
  private staff!: THREE.InstancedMesh;
  private staffModels: CharacterModel[] = [];
  private gates!: THREE.InstancedMesh;
  private rider!: THREE.Mesh;
  private marker!: THREE.Mesh;
  private flood!: THREE.PointLight;
  private lamps!: THREE.InstancedMesh;
  private dummy = new THREE.Object3D();
  private horseYaw = new Float32Array(6);
  private horsePhase = new Float32Array(6);
  private staffX = new Float32Array(4);
  private staffZ = new Float32Array(4);
  private staffWp = new Uint8Array(4);
  private staffPause = new Float32Array(4);
  private hint = document.createElement('div');
  private panel = document.createElement('div');
  private pTitle = document.createElement('div');
  private pBody = document.createElement('div');
  private pFill = document.createElement('div');
  private riding = false;
  private rx = 0; private rz = 0; private yaw = 0; private speed = 0; private sessionT = 0; private nextGate = 0;
  private grooming = false;
  private order: number[] = [];
  private targetIdx = 0; private done = 0; private hold = 0; private shiftLeft = 0;
  private restless = new Uint8Array(6);
  private restlessTried = new Uint8Array(6);
  private carrotCd = 0;
  private visible = false;
  private stableY = 0;

  constructor(private game: Game) {
    (game as any).stables = this;
    this.stableY = this.ground(STABLE.x, STABLE.z);
    for (let i = 0; i < 6; i++) { this.horseYaw[i] = HORSE_HOME[i].yaw; this.horsePhase[i] = i * 1.3; }
    for (let i = 0; i < 4; i++) { this.staffX[i] = STABLE.x - 4 + i * 3; this.staffZ[i] = STABLE.z + 7; }
    this.buildKit();
    this.buildHorses();
    this.buildStaff();
    this.buildGates();
    this.buildRider();
    this.buildMarker();
    this.flood = new THREE.PointLight(0xffd9a0, 0, 55, 1.6);
    this.flood.position.set(ARENA.x, 7.5, ARENA.z);
    this.root.add(this.flood);
    this.root.name = 'bayline-riding-stables';
    game.gfx.scene.add(this.root);
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffe9a8;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    this.panel.style.cssText = 'position:fixed;left:50%;bottom:132px;transform:translateX(-50%);width:460px;background:rgba(24,18,6,.92);border:1px solid #ffd45a;border-radius:10px;padding:12px 16px;color:#ffe9a8;font-family:Rajdhani,sans-serif;z-index:35;display:none';
    this.pTitle.style.cssText = 'font-size:22px;font-weight:800;letter-spacing:2px;color:#ffd45a;text-align:center';
    this.pBody.style.cssText = 'font-size:16px;text-align:center;margin-top:4px;min-height:22px';
    this.pFill.style.cssText = 'height:8px;margin-top:10px;background:#ffd45a;border-radius:4px;width:0%';
    this.panel.append(this.pTitle, this.pBody, this.pFill);
    (document.getElementById('ui') ?? document.body).appendChild(this.panel);
  }

  debug() {
    return { active: this.riding || this.grooming, visible: this.visible, horses: 6, riding: this.riding,
      grooming: this.grooming, gates: this.nextGate, done: this.done, open: this.isOpen(),
      tod: +this.game.gfx.timeOfDay.toFixed(2) };
  }

  private ground(x: number, z: number) {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* flat */ }
    return 0;
  }
  private isOpen() { const h = this.game.gfx.timeOfDay; return h >= OPEN_FROM && h < OPEN_TO; }
  private setHint(text: string) { if (this.hint.textContent !== text) this.hint.textContent = text; this.hint.style.opacity = text ? '1' : '0'; }
  private showPanel(title: string, body: string) {
    this.pTitle.textContent = title; this.pBody.textContent = body; this.panel.style.display = 'block';
  }
  private hidePanel() { this.panel.style.display = 'none'; }
  private pay(amount: number, reason: string) { this.game.bus.emit('cash', { amount, reason }); }
  private solid(x: number, y: number, z: number, hx: number, hy: number, hz: number) {
    try { this.game.world.createCollider(RAPIER.ColliderDesc.cuboid(hx, hy, hz).setTranslation(x, y + hy, z).setFriction(0.9)); } catch { /* no collider */ }
  }

  private buildKit() {
    const gy = this.stableY, p: THREE.BufferGeometry[] = [];
    const W = STABLE.w, D = STABLE.d, H = 3.2;
    // arena sand + stable floor + feed shed floor
    p.push(box(ARENA.w, 0.3, ARENA.d, ARENA.x, gy + 0.15, ARENA.z, 0xc9ad7d));
    p.push(box(ARENA.w - 2, 0.12, ARENA.d - 2, ARENA.x, gy + 0.32, ARENA.z, 0xdcc094));
    p.push(box(W + 1, 0.3, D + 1, STABLE.x, gy + 0.15, STABLE.z, 0x9a8f78));
    p.push(box(6.5, 0.3, 5.5, FEED.x, gy + 0.15, FEED.z, 0x9a8f78));
    // stable walls (south wall leaves a 2 m door gap at x=888)
    p.push(box(W, H, 0.25, STABLE.x, gy + H / 2, STABLE.z - D / 2, 0xe8ddc0));
    p.push(box(0.25, H, D, STABLE.x - W / 2, gy + H / 2, STABLE.z, 0xe8ddc0));
    p.push(box(0.25, H, D, STABLE.x + W / 2, gy + H / 2, STABLE.z, 0xe8ddc0));
    p.push(box(8, H, 0.25, STABLE.x - 4.5, gy + H / 2, STABLE.z + D / 2, 0xe8ddc0));
    p.push(box(8, H, 0.25, STABLE.x + 4.5, gy + H / 2, STABLE.z + D / 2, 0xe8ddc0));
    p.push(box(2, 0.9, 0.25, STABLE.x, gy + H - 0.45, STABLE.z + D / 2, 0xd8ccaa));
    p.push(box(1.4, 2.3, 0.12, STABLE.x, gy + 1.15, STABLE.z + D / 2 - 0.14, 0x6a4a28));
    // pitched roof
    p.push(box(W + 1.4, 0.18, D / 2 + 1.1, STABLE.x, gy + H + 0.7, STABLE.z - D / 4, 0xb5672e, 0));
    p.push(box(W + 1.4, 0.18, D / 2 + 1.1, STABLE.x, gy + H + 0.7, STABLE.z + D / 4, 0xb5672e, 0));
    p.push(box(W + 1.4, 0.24, 0.5, STABLE.x, gy + H + 1.35, STABLE.z, 0x8a4a22));
    // stall partitions along the north wall + feed trough
    for (let i = 0; i <= 8; i++) p.push(box(0.12, 2.4, 3.5, 879.5 + i * 2.2, gy + 1.2, STABLE.z - D / 2 + 1.75, 0x8a6b45));
    p.push(box(14, 0.5, 0.6, 887.5, gy + 0.55, STABLE.z - D / 2 + 0.6, 0x7a6a52));
    // tack room: partition, desk, shelves, saddles
    p.push(box(0.12, 2.6, D - 2, 885, gy + 1.3, STABLE.z, 0x8a6b45));
    p.push(box(2.6, 0.9, 0.8, TACK.x, gy + 0.45, TACK.z, 0x8a6b45));
    p.push(box(0.3, 1.1, 0.3, TACK.x - 1, gy + 1.2, TACK.z, 0x5a3a1c), box(0.3, 1.1, 0.3, TACK.x + 1, gy + 1.2, TACK.z, 0x5a3a1c));
    for (let i = 0; i < 3; i++) p.push(box(2.4, 0.08, 0.5, 882.5, gy + 1.5 + i * 0.6, STABLE.z - D / 2 + 0.4, 0x9a7a50));
    p.push(box(1.2, 0.25, 1.0, 882.5, gy + 1.1, STABLE.z - D / 2 + 0.4, 0xc94f2e));
    // windows on east wall
    for (const s of [-1, 1]) p.push(box(0.1, 1.1, 2.4, STABLE.x + W / 2 + 0.14, gy + 1.9, STABLE.z + s * 3, 0xa8d8e8));
    // feed shed: walls, roof, hay, crates
    p.push(box(6, 2.6, 0.22, FEED.x, gy + 1.3, FEED.z - 2.4, 0xd8c9a0));
    p.push(box(6, 2.6, 0.22, FEED.x, gy + 1.3, FEED.z + 2.4, 0xd8c9a0));
    p.push(box(0.22, 2.6, 4.8, FEED.x - 3, gy + 1.3, FEED.z, 0xd8c9a0));
    p.push(box(0.22, 2.6, 4.8, FEED.x + 3, gy + 1.3, FEED.z, 0xd8c9a0));
    p.push(box(6.6, 0.16, 5.6, FEED.x, gy + 2.75, FEED.z, 0xb5672e));
    p.push(box(2.2, 1.2, 1.4, FEED.x - 1, gy + 0.6, FEED.z, 0xe3c96b));
    p.push(box(1.0, 1.0, 1.0, FEED.x + 1.6, gy + 0.5, FEED.z - 1, 0x9a7a50));
    p.push(box(1.0, 1.0, 1.0, FEED.x + 1.6, gy + 1.5, FEED.z - 1, 0x8a6b45));
    p.push(cyl(0.5, 0.5, 0.7, FEED.x - 1, gy + 0.35, FEED.z + 1.6, 0x5a4630, 10)); // feed bin
    // arena fence: posts + two rails
    for (let x = ARENA.x - ARENA.w / 2; x <= ARENA.x + ARENA.w / 2 + 0.1; x += 3.75) {
      p.push(box(0.14, 1.2, 0.14, x, gy + 0.6, ARENA.z - ARENA.d / 2, 0x8a6b45));
      p.push(box(0.14, 1.2, 0.14, x, gy + 0.6, ARENA.z + ARENA.d / 2, 0x8a6b45));
    }
    for (let z = ARENA.z - ARENA.d / 2; z <= ARENA.z + ARENA.d / 2 + 0.1; z += 3.33) {
      p.push(box(0.14, 1.2, 0.14, ARENA.x - ARENA.w / 2, gy + 0.6, z, 0x8a6b45));
      p.push(box(0.14, 1.2, 0.14, ARENA.x + ARENA.w / 2, gy + 0.6, z, 0x8a6b45));
    }
    p.push(box(ARENA.w, 0.1, 0.1, ARENA.x, gy + 1.1, ARENA.z - ARENA.d / 2, 0xd8c9a0));
    p.push(box(ARENA.w, 0.1, 0.1, ARENA.x, gy + 1.1, ARENA.z + ARENA.d / 2, 0xd8c9a0));
    p.push(box(ARENA.w, 0.1, 0.1, ARENA.x, gy + 0.6, ARENA.z - ARENA.d / 2, 0xd8c9a0));
    p.push(box(ARENA.w, 0.1, 0.1, ARENA.x, gy + 0.6, ARENA.z + ARENA.d / 2, 0xd8c9a0));
    p.push(box(0.1, 0.1, ARENA.d, ARENA.x - ARENA.w / 2, gy + 1.1, ARENA.z, 0xd8c9a0));
    p.push(box(0.1, 0.1, ARENA.d, ARENA.x + ARENA.w / 2, gy + 1.1, ARENA.z, 0xd8c9a0));
    p.push(box(0.1, 0.1, ARENA.d, ARENA.x - ARENA.w / 2, gy + 0.6, ARENA.z, 0xd8c9a0));
    p.push(box(0.1, 0.1, ARENA.d, ARENA.x + ARENA.w / 2, gy + 0.6, ARENA.z, 0xd8c9a0));
    // start banner + hay bales in the paddock
    p.push(box(4.4, 1.0, 0.15, ARENA.x, gy + 2.4, ARENA.z + ARENA.d / 2 - 0.3, 0xff7a1a));
    p.push(box(0.12, 2.4, 0.12, ARENA.x - 2, gy + 1.2, ARENA.z + ARENA.d / 2 - 0.3, 0x333845));
    p.push(box(0.12, 2.4, 0.12, ARENA.x + 2, gy + 1.2, ARENA.z + ARENA.d / 2 - 0.3, 0x333845));
    for (const [bx, bz] of [[866, -345], [870, -356], [876, -332]] as const)
      p.push(box(1.4, 1.0, 1.0, bx, gy + 0.5, bz, 0xe3c96b));
    // trees flanking the yard
    for (const [tx, tz] of [[862, -368], [938, -348], [938, -372]] as const) {
      p.push(cyl(0.14, 0.2, 2.4, tx, gy + 1.2, tz, 0x6a4a28, 7));
      p.push(part(new THREE.SphereGeometry(1.8, 10, 8), tx, gy + 3.4, tz, 0, 0, 0, 0x3f7a34));
    }
    const mesh = new THREE.Mesh(mergeGeometries(p, false)!, mats.std({ vertexColors: true, roughness: 0.88 }));
    mesh.castShadow = true; mesh.receiveShadow = true; mesh.name = 'stables-kit';
    this.root.add(mesh);
    this.solid(STABLE.x, gy, STABLE.z - D / 2, W / 2, H / 2, 0.15);
    this.solid(STABLE.x - W / 2, gy, STABLE.z, 0.15, H / 2, D / 2);
    this.solid(STABLE.x + W / 2, gy, STABLE.z, 0.15, H / 2, D / 2);
    this.solid(STABLE.x - 4.5, gy, STABLE.z + D / 2, 4, H / 2, 0.15);
    this.solid(STABLE.x + 4.5, gy, STABLE.z + D / 2, 4, H / 2, 0.15);
    this.solid(FEED.x, gy, FEED.z - 2.4, 3, 1.3, 0.12);
    this.solid(FEED.x - 3, gy, FEED.z, 0.12, 1.3, 2.4);
    this.solid(FEED.x + 3, gy, FEED.z, 0.12, 1.3, 2.4);
    const tex = canvasTex(512, 64, (g) => {
      g.fillStyle = '#3a2c12'; g.fillRect(0, 0, 512, 64);
      g.font = 'bold 32px Rajdhani, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.shadowColor = '#ffd45a'; g.shadowBlur = 12; g.fillStyle = '#ffe9a8'; g.fillText('BAYLINE RIDING STABLES', 256, 34);
    });
    const sign = new THREE.Mesh(new THREE.PlaneGeometry(10, 1.25),
      new THREE.MeshStandardMaterial({ map: tex, emissiveMap: tex, emissive: 0xffffff, emissiveIntensity: 1.1, roughness: 0.5 }));
    sign.position.set(STABLE.x, gy + 3.9, STABLE.z + D / 2 + 0.15); sign.name = 'stables-sign';
    this.root.add(sign);
    this.lamps = new THREE.InstancedMesh(new THREE.SphereGeometry(0.22, 8, 6), mats.basic({ color: 0xffd45a }), 3);
    this.lamps.name = 'stables-lamps'; this.lamps.visible = false;
    const lp: [number, number, number][] = [[STABLE.x, gy + 2.9, STABLE.z], [ARENA.x, gy + 3.4, ARENA.z], [FEED.x, gy + 2.4, FEED.z]];
    lp.forEach((v, i) => { this.dummy.position.set(v[0], v[1], v[2]); this.dummy.rotation.set(0, 0, 0); this.dummy.scale.set(1, 1, 1); this.dummy.updateMatrix(); this.lamps.setMatrixAt(i, this.dummy.matrix); });
    this.root.add(this.lamps);
  }

  private buildHorses() {
    this.horses = new THREE.InstancedMesh(horseGeometry(false), mats.std({ vertexColors: true, roughness: 0.85 }), 6);
    this.horses.name = 'stables-horses'; this.horses.castShadow = true; this.horses.frustumCulled = false;
    this.horses.visible = false;
    this.horses.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    const col = new THREE.Color();
    for (let i = 0; i < 6; i++) this.horses.setColorAt(i, col.setHex(COATS[i]));
    if (this.horses.instanceColor) this.horses.instanceColor.needsUpdate = true;
    this.root.add(this.horses);
    dress(this.horses, 'horse', { trial: true, owner: this.root, scale: 1.08, ground: true });
  }
  private buildStaff() {
    this.staff = new THREE.InstancedMesh(personGeometry(), mats.std({ vertexColors: true, roughness: 0.85 }), 4);
    this.staff.name = 'stables-staff'; this.staff.castShadow = true; this.staff.frustumCulled = false;
    this.staff.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    const col = new THREE.Color();
    for (let i = 0; i < 4; i++) this.staff.setColorAt(i, col.setHex(STAFF_COLS[i]));
    if (this.staff.instanceColor) this.staff.instanceColor.needsUpdate = true;
    this.staff.visible = false;
    this.root.add(this.staff);
    for (let i = 0; i < 4; i++) {
      let seed = (i + 1) * 32452843;
      const m = new CharacterModel(MODELS[i % 2 ? 'woman' : 'man']);
      const look = randomLook('worker', i % 2 === 1, () => { seed = (seed * 9301 + 49297) % 233280; return seed / 233280; });
      look.top = STAFF_COLS[i]; look.hat = 'cap'; look.hatColor = STAFF_COLS[i]; look.jacket = null;
      m.applyLook(look);
      m.object.position.set(this.staffX[i], this.ground(this.staffX[i], this.staffZ[i]), this.staffZ[i]);
      this.root.add(m.object);
      this.staffModels.push(m);
    }
  }
  private buildGates() {
    this.gates = new THREE.InstancedMesh(gateGeometry(), mats.std({ vertexColors: true, roughness: 0.5, emissive: 0xff9500, emissiveIntensity: 0.5 }), GATES.length);
    this.gates.name = 'stables-gates'; this.gates.frustumCulled = false;
    this.gates.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.refreshGates(0);
    this.root.add(this.gates);
  }
  private refreshGates(t: number) {
    for (let i = 0; i < GATES.length; i++) {
      const s = i < this.nextGate ? 0.92 : i === this.nextGate ? 1 + Math.sin(t * 5) * 0.08 : 1;
      this.dummy.position.set(GATES[i].x, this.ground(GATES[i].x, GATES[i].z), GATES[i].z);
      this.dummy.rotation.set(0, i % 2 === 0 ? Math.PI / 2 : 0, 0);
      this.dummy.scale.set(s, s, s); this.dummy.updateMatrix();
      this.gates.setMatrixAt(i, this.dummy.matrix);
      this.gates.setColorAt(i, new THREE.Color(i < this.nextGate ? 0x2fa84f : i === this.nextGate ? 0xffb400 : 0x9a9aa0));
    }
    this.gates.instanceMatrix.needsUpdate = true;
    if (this.gates.instanceColor) this.gates.instanceColor.needsUpdate = true;
  }
  private buildRider() {
    this.rider = new THREE.Mesh(horseGeometry(true), mats.std({ vertexColors: true, roughness: 0.85 }));
    this.rider.name = 'stables-ridden-horse'; this.rider.castShadow = true; this.rider.visible = false;
    this.root.add(this.rider);
  }
  private buildMarker() {
    this.marker = new THREE.Mesh(new THREE.OctahedronGeometry(0.9), mats.basic({ color: 0xffd45a }));
    this.marker.name = 'stables-target-marker'; this.marker.visible = false;
    this.root.add(this.marker);
  }

  private startLesson() {
    const p = this.game.player;
    if (p.cash < LESSON_COST) { this.game.bus.emit('toast', { big: 'NOT ENOUGH CASH', small: 'A lesson is 10 dollars' }); return; }
    this.pay(-LESSON_COST, 'riding lesson');
    this.riding = true; this.rx = ARENA.x; this.rz = ARENA.z + ARENA.d / 2 - 2; this.yaw = Math.PI;
    this.speed = 0; this.sessionT = 0; this.nextGate = 0;
    p.frozen = true; this.rider.visible = true;
    this.refreshGates(this.game.time);
    this.game.bus.emit('toast', { big: 'RIDING LESSON', small: 'W/S ride · A/D turn · thread the 4 gold fences in order' });
  }
  private endLesson(reason: string, payAmt: number, respawnAtTack: boolean) {
    if (!this.riding) return;
    this.riding = false; this.rider.visible = false; this.hidePanel();
    const p = this.game.player;
    p.frozen = false; p.velocity.set(0, 0, 0);
    if (respawnAtTack) p.teleport(new THREE.Vector3(TACK.x, this.ground(TACK.x, TACK.z), TACK.z));
    else p.teleport(new THREE.Vector3(this.rx, this.ground(this.rx, this.rz), this.rz));
    p.facing = this.yaw;
    if (payAmt > 0) { this.pay(payAmt, 'riding lesson'); this.game.bus.emit('toast', { big: 'LESSON COMPLETE!', small: `${reason} +${payAmt} dollars` }); }
    else this.game.bus.emit('toast', { big: 'LESSON OVER', small: reason });
  }
  private updateRide(dt: number) {
    const g = this.game, inp = g.input, p = g.player;
    if (p.vehicle || p.health <= 0 || g.dead) { this.endLesson('Session over', 0, true); return; }
    this.sessionT += dt;
    if (this.sessionT >= FENCE_TIME) { this.endLesson('Fence deadline passed', 0, true); return; }
    if (this.sessionT >= LESSON_TIME) { this.endLesson('Lesson time is up', 0, true); return; }
    this.yaw += inp.axis('KeyA', 'KeyD') * 2.2 * dt * (this.speed < 0.5 ? 0.35 : Math.min(1, Math.abs(this.speed) / 5)) * (this.speed < 0 ? -1 : 1);
    const want = inp.down('KeyW') ? 9 : inp.down('KeyS') ? -3 : 0;
    this.speed += (want - this.speed) * Math.min(1, (want !== 0 ? 2.4 : 3) * dt);
    if (inp.pressed('KeyE') && Math.abs(this.speed) < 1) { this.endLesson('Dismounted', 0, false); return; }
    this.rx += Math.sin(this.yaw) * this.speed * dt;
    this.rz += Math.cos(this.yaw) * this.speed * dt;
    if (this.rx < ARENA.x - ARENA.w / 2 - 1.5 || this.rx > ARENA.x + ARENA.w / 2 + 1.5 ||
        this.rz < ARENA.z - ARENA.d / 2 - 1.5 || this.rz > ARENA.z + ARENA.d / 2 + 1.5) {
      this.endLesson('You fell off outside the arena', 0, true); return;
    }
    const gy = this.ground(this.rx, this.rz);
    this.rider.position.set(this.rx, gy, this.rz);
    this.rider.rotation.set(0, this.yaw, Math.sin(this.game.time * 6) * 0.04 * Math.min(1, Math.abs(this.speed) / 6));
    p.teleport(new THREE.Vector3(this.rx, gy + 1.55, this.rz));
    p.facing = this.yaw;
    if (this.nextGate < GATES.length && Math.abs(this.speed) > 2) {
      const gt = GATES[this.nextGate];
      if (Math.hypot(this.rx - gt.x, this.rz - gt.z) < 3.2) {
        this.game.bus.emit('toast', { big: `${this.nextGate + 1}/4 ${gt.name}`, small: this.nextGate === 3 ? 'Last fence!' : 'Next fence is gold' });
        this.nextGate++;
        this.refreshGates(g.time);
        if (this.nextGate >= GATES.length) {
          const payAmt = this.sessionT < 60 ? 300 : this.sessionT < 120 ? 250 : this.sessionT < 180 ? 200 : 150;
          this.endLesson('All four fences cleared', payAmt, false);
          return;
        }
      }
    }
    this.showPanel('RIDING LESSON', `FENCES ${this.nextGate}/4 · ${Math.floor(Math.abs(this.speed))} m/s · ${Math.max(0, Math.ceil(FENCE_TIME - this.sessionT))} s left`);
    this.pFill.style.width = `${Math.min(100, this.nextGate / 4 * 100).toFixed(1)}%`;
  }

  private startGroom() {
    this.order = [0, 1, 2, 3, 4, 5].sort(() => Math.random() - 0.5);
    this.targetIdx = 0; this.done = 0; this.hold = 0; this.shiftLeft = GROOM_TIME;
    for (let i = 0; i < 6; i++) { this.restless[i] = (i * 7 + this.order[0]) % 4 === 0 ? 1 : 0; this.restlessTried[i] = 0; }
    this.grooming = true;
    this.game.bus.emit('toast', { big: 'GROOMING SHIFT', small: 'Visit the 6 marked horses in order - hold E for 2 s at each' });
    this.showPanel('GROOMING SHIFT', 'Follow the gold marker');
  }
  private endGroom(payAmt: number) {
    if (!this.grooming) return;
    this.grooming = false; this.hold = 0; this.marker.visible = false; this.hidePanel();
    if (payAmt > 0) { this.pay(payAmt, 'grooming shift'); this.game.bus.emit('toast', { big: 'GROOMING DONE!', small: `6 horses - +${payAmt} dollars` }); }
    else this.game.bus.emit('toast', { big: 'GROOMING OVER', small: `${this.done} of 6 horses - no payout` });
  }
  private updateGroom(dt: number) {
    this.shiftLeft -= dt;
    if (this.shiftLeft <= 0) { this.endGroom(0); return; }
    if (this.targetIdx >= this.order.length) {
      this.endGroom(120 + Math.round((this.shiftLeft / GROOM_TIME) * 130)); return;
    }
    const hi = this.order[this.targetIdx], home = HORSE_HOME[hi];
    this.marker.visible = true;
    this.marker.position.set(home.x, this.ground(home.x, home.z) + 2.8 + Math.sin(this.game.time * 2.5) * 0.2, home.z);
    this.marker.rotation.y = this.game.time * 2; this.marker.rotation.x = this.game.time * 1.2;
    const p = this.game.player.position;
    const near = Math.hypot(p.x - home.x, p.z - home.z) < 3.2;
    if (near && this.game.input.down('KeyE')) this.hold = Math.min(HOLD_TIME, this.hold + dt);
    else this.hold = Math.max(0, this.hold - dt * 2);
    if (this.hold >= HOLD_TIME) {
      if (this.restless[hi] && !this.restlessTried[hi]) {
        this.restlessTried[hi] = 1; this.hold = 0;
        this.game.bus.emit('toast', { big: 'RESTLESS HORSE!', small: 'It sidestepped - try holding E again' });
      } else {
        this.hold = 0; this.done++; this.targetIdx++;
        this.game.bus.emit('toast', { big: 'HORSE GROOMED', small: `${this.done} of 6 - follow the marker` });
      }
    }
    this.showPanel('GROOMING SHIFT', `Horse ${Math.min(this.done + 1, 6)} of 6 - ${near ? 'HOLD E' : 'GO TO THE MARKER'} - ${Math.ceil(this.shiftLeft)} s`);
    this.pFill.style.width = `${(this.hold / HOLD_TIME * 100).toFixed(1)}%`;
  }

  private updateHorses(dt: number, t: number) {
    for (let i = 0; i < 6; i++) {
      const home = HORSE_HOME[i];
      this.horsePhase[i] += dt * (0.6 + (i % 3) * 0.2);
      if (i >= 4) this.horseYaw[i] = home.yaw + Math.sin(this.horsePhase[i] * 0.5) * 0.35;
      const bob = Math.abs(Math.sin(t * 1.4 + this.horsePhase[i])) * 0.05;
      this.dummy.position.set(home.x, this.ground(home.x, home.z) + bob, home.z);
      this.dummy.rotation.set(0, this.horseYaw[i], Math.sin(this.horsePhase[i]) * 0.03);
      this.dummy.scale.set(1, 1, 1); this.dummy.updateMatrix();
      this.horses.setMatrixAt(i, this.dummy.matrix);
    }
    this.horses.instanceMatrix.needsUpdate = true;
    this.horses.visible = true;
  }
  private updateStaff(dt: number, t: number) {
    const open = this.isOpen();
    for (const m of this.staffModels) m.object.visible = open;
    if (!open) return;
    const wps: [number, number][] = [[STABLE.x, STABLE.z + 7], [TACK.x, TACK.z + 1], [ARENA.x - 10, ARENA.z], [ARENA.x + 10, ARENA.z], [FEED.x, FEED.z + 3.5], [ARENA.x, ARENA.z - 8]];
    const cam = this.game.gfx.camera.position;
    for (let i = 0; i < 4; i++) {
      let moving = false;
      if (this.staffPause[i] > 0) this.staffPause[i] -= dt;
      else {
        const wp = wps[this.staffWp[i] % wps.length];
        const dx = wp[0] - this.staffX[i], dz = wp[1] - this.staffZ[i], d = Math.hypot(dx, dz);
        if (d > 0.4) {
          const step = Math.min(d, 1.6 * dt);
          this.staffX[i] += dx / d * step; this.staffZ[i] += dz / d * step;
          this.staffModels[i].object.rotation.y = Math.atan2(dx, dz);
          moving = true;
        } else { this.staffPause[i] = 3 + (i % 3); this.staffWp[i]++; this.staffModels[i].object.rotation.y = Math.sin(t * 0.5 + i) * 0.4; }
      }
      const m = this.staffModels[i];
      m.object.position.set(this.staffX[i], this.ground(this.staffX[i], this.staffZ[i]), this.staffZ[i]);
      if ((cam.x - this.staffX[i]) ** 2 + (cam.z - this.staffZ[i]) ** 2 < 14400) { m.locomote(moving ? 1.6 : 0); m.update(dt); }
    }
  }

  update(dt: number) {
    if (dt <= 0) return;
    const g = this.game, p = g.player.position;
    const cam = g.gfx.camera.position;
    const playerDist = Math.hypot(p.x - CX, p.z - CZ);
    const camDist = Math.hypot(cam.x - CX, cam.z - CZ);
    this.visible = camDist < 1000;
    this.root.visible = this.visible;
    this.lamps.visible = this.visible && g.gfx.night > 0.3;
    this.flood.intensity = g.gfx.night * 80;
    if (playerDist > 600 && !this.riding) {
      this.setHint(''); if (this.grooming) this.endGroom(0);
      return;
    }
    if (this.carrotCd > 0) this.carrotCd -= dt;
    if (this.riding) { this.updateRide(dt); if (this.riding) return; }
    if (this.grooming) { this.updateGroom(dt); if (this.grooming) return; }
    this.updateHorses(dt, g.time);
    this.updateStaff(dt, g.time);
    if (playerDist < 150) g.frameBlips.push({ x: TACK.x, z: TACK.z, color: '#ffd45a', size: 1.4 });
    const onFoot = !g.player.vehicle && !g.dead;
    const open = this.isOpen();
    const nearTack = onFoot && Math.hypot(p.x - TACK.x, p.z - TACK.z) < 3.2;
    const nearFeed = onFoot && Math.hypot(p.x - FEED.x, p.z - (FEED.z + 3)) < 3.2;
    let nearStall = false;
    for (const sx of STALL_X) if (Math.hypot(p.x - sx, p.z - (STABLE.z - 4)) < 3.2) { nearStall = true; break; }
    if (nearTack) this.setHint(open ? 'E - Riding lesson (10 dollars, 10 min)' : `STABLES CLOSED - opens ${OPEN_FROM}:00`);
    else if (nearFeed) this.setHint(open ? 'E - Carrot (5 dollars, +10 HP)' : 'STABLES CLOSED');
    else if (nearStall) this.setHint(open ? 'E - Start 5-minute grooming shift' : 'STABLES CLOSED');
    else this.setHint('');
    if (!open || !onFoot) return;
    if (nearTack && g.input.pressed('KeyE')) this.startLesson();
    else if (nearFeed && g.input.pressed('KeyE')) {
      if (this.carrotCd <= 0) {
        if (g.player.cash >= CARROT_COST) {
          this.pay(-CARROT_COST, 'stable carrot');
          g.player.health = Math.min(100, g.player.health + 10);
          this.carrotCd = CARROT_CD;
          g.bus.emit('toast', { big: 'CARROT', small: 'Crunchy. +10 HP' });
        } else g.bus.emit('toast', { big: 'NOT ENOUGH CASH', small: 'A carrot is 5 dollars' });
      } else g.bus.emit('toast', { big: 'CARROT', small: 'One every 30 s' });
    } else if (nearStall && g.input.pressed('KeyE')) this.startGroom();
  }
}

/**
 * S247 - Meadowbrook Apiary. A beekeeping meadow in the north outskirts
 * centred on (1150, -520), ground sampled from city.heightAt: 24 instanced
 * hives on pallet stands, a 16 x 10 m walk-in honey house (south door),
 * a queen-mating yard, five flower beds and a smoker shed. Three suited
 * keepers follow hive / beds / house routines (07:00-19:00) and bee
 * swarms drift over the hives in one Points pool.
 * Press E at the house desk for a 5-minute harvest shift: visit 6 marked
 * hives in order, hold E for 2 s each (a hive with a flying swarm pays a
 * bonus) for 120-250 dollars. Press E at any hive for a 5 dollar honey
 * jar (+10 HP, 30 s cooldown). Sprinting within 3 m of a hive scatters
 * its swarm (shake + sting event, hive skipped during a shift).
 */
import * as THREE from 'three';
import { mats } from '../render/Mats';
import RAPIER from '@dimforge/rapier3d-compat';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { canvasTex } from './Materials';
import { inst } from '../render/SharedInst';
import { prop } from '../render/PropInst';

const CX = 1150, CZ = -520;
const HOUSE = { x: 1150, z: -530, w: 16, d: 10 };
const DESK = { x: 1150, z: -534 };
const DOOR = { x: 1150, z: -524 };
const OPEN_FROM = 7, OPEN_TO = 19;
const SHIFT_TIME = 300, HOLD_TIME = 2, JAR_COST = 5, JAR_CD = 30;
const N_HIVES = 24, N_BEES = 600, N_KEEPERS = 3;
const HIVE_COLS = [0xf6f1df, 0xf3e3b0, 0xe8d8a8, 0xf9f6ec, 0xe6c878];
const HIVE_SPOTS: { x: number; z: number; y: number }[] = [];
for (let r = 0; r < 4; r++) for (let c = 0; c < 6; c++) HIVE_SPOTS.push({ x: CX - 30 + c * 12, z: -512 + r * 7, y: 0 });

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

function hiveGeometry(): THREE.BufferGeometry {
  const p: THREE.BufferGeometry[] = [];
  p.push(box(0.9, 0.12, 0.9, 0, 0.06, 0, 0x8a6b45)); // pallet
  p.push(box(0.8, 0.42, 0.8, 0, 0.33, 0, 0xffffff)); // brood box
  p.push(box(0.76, 0.34, 0.76, 0, 0.71, 0, 0xf6e7b8));
  p.push(box(0.72, 0.3, 0.72, 0, 1.03, 0, 0xffffff));
  p.push(box(0.9, 0.08, 0.9, 0, 1.22, 0, 0x5a4630)); // roof slab
  p.push(box(0.3, 0.05, 0.04, 0, 0.34, 0.42, 0x2e2418)); // entrance slit
  return mergeGeometries(p, false)!;
}
function flowerGeometry(): THREE.BufferGeometry {
  const p: THREE.BufferGeometry[] = [];
  p.push(cyl(0.03, 0.03, 0.45, 0, 0.22, 0, 0x3f7a34, 5));
  const head = new THREE.SphereGeometry(0.14, 8, 6); head.scale(1, 0.55, 1);
  p.push(part(head, 0, 0.5, 0, 0, 0, 0, 0xffffff));
  return mergeGeometries(p, false)!;
}
function keeperGeometry(): THREE.BufferGeometry {
  const p: THREE.BufferGeometry[] = [];
  p.push(box(0.32, 0.7, 0.32, -0.14, 0.35, 0, 0x8a8a8a), box(0.32, 0.7, 0.32, 0.14, 0.35, 0, 0x8a8a8a));
  p.push(box(0.62, 0.68, 0.36, 0, 1.05, 0, 0xf2f2ee));
  p.push(box(0.16, 0.55, 0.16, -0.44, 1.1, 0, 0xe8e8e2), box(0.16, 0.55, 0.16, 0.44, 1.1, 0, 0xe8e8e2));
  p.push(part(new THREE.SphereGeometry(0.2, 9, 7), 0, 1.6, 0, 0, 0, 0, 0xf2f2ee));
  p.push(box(0.46, 0.3, 0.46, 0, 1.66, 0, 0xd8d0b8)); // veil hood
  p.push(box(0.34, 0.04, 0.04, 0, 1.62, 0.24, 0x2a2a2a)); // veil band
  return mergeGeometries(p, false)!;
}

export class Apiary implements System {
  private root = new THREE.Group();
  private hives!: THREE.InstancedMesh;
  private flowers!: THREE.InstancedMesh;
  private keepers!: THREE.InstancedMesh;
  private bees!: THREE.Points;
  private beePos = new Float32Array(N_BEES * 3);
  private beePhase = new Float32Array(N_BEES);
  private marker!: THREE.Mesh;
  private lamps!: THREE.InstancedMesh;
  private hint = document.createElement('div');
  private panel = document.createElement('div');
  private pTitle = document.createElement('div');
  private pBody = document.createElement('div');
  private pFill = document.createElement('div');
  private dummy = new THREE.Object3D();
  private hiveY = new Float32Array(N_HIVES);
  private hiveSwarm = new Uint8Array(N_HIVES);
  private scatterCd = new Float32Array(N_HIVES);
  private keeperX = new Float32Array(N_KEEPERS);
  private keeperZ = new Float32Array(N_KEEPERS);
  private keeperWp = new Uint8Array(N_KEEPERS);
  private keeperPause = new Float32Array(N_KEEPERS);
  private harvesting = false;
  private shiftLeft = 0;
  private order: number[] = [];
  private targetIdx = 0;
  private done = 0;
  private swarmBonus = 0;
  private hold = 0;
  private jarCd = 0;
  private visible = false;
  private houseY = 0;

  constructor(private game: Game) {
    (game as any).apiary = this;
    for (let i = 0; i < N_HIVES; i++) {
      const y = this.ground(HIVE_SPOTS[i].x, HIVE_SPOTS[i].z); HIVE_SPOTS[i].y = y; this.hiveY[i] = y;
      this.hiveSwarm[i] = i % 3 === 0 ? 1 : 0;
    }
    this.houseY = this.ground(HOUSE.x, HOUSE.z);
    this.buildHouse();
    this.buildHives();
    this.buildBeds();
    this.buildKeepers();
    this.buildBees();
    this.buildMarker();
    this.root.name = 'meadowbrook-apiary';
    game.gfx.scene.add(this.root);
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffe9a8;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    this.panel.style.cssText = 'position:fixed;left:50%;bottom:132px;transform:translateX(-50%);width:460px;background:rgba(24,18,6,.92);border:1px solid #ffd45a;border-radius:10px;padding:12px 16px;color:#ffe9a8;font-family:Rajdhani,sans-serif;z-index:35;display:none';
    this.pTitle.style.cssText = 'font-size:22px;font-weight:800;letter-spacing:2px;color:#ffd45a;text-align:center';
    this.pBody.style.cssText = 'font-size:16px;text-align:center;margin-top:4px;min-height:22px';
    this.pFill.style.cssText = 'height:8px;margin-top:10px;background:#ffd45a;border-radius:4px;width:0%';
    this.panel.append(this.pTitle, this.pBody, this.pFill);
    (document.getElementById('ui') ?? document.body).appendChild(this.panel);
    for (let i = 0; i < N_KEEPERS; i++) { this.keeperX[i] = HOUSE.x - 4 + i * 3; this.keeperZ[i] = HOUSE.z + 6; this.keeperWp[i] = i * 5; }
    for (let i = 0; i < N_BEES; i++) this.beePhase[i] = Math.random() * Math.PI * 2;
  }

  debug() {
    return { active: this.harvesting, visible: this.visible, hives: N_HIVES, harvesting: this.harvesting,
      target: this.harvesting ? this.order[this.targetIdx] ?? -1 : -1, done: this.done,
      swarmBonus: this.swarmBonus, open: this.isOpen(), tod: +this.game.gfx.timeOfDay.toFixed(2) };
  }

  private ground(x: number, z: number) {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* flat fallback */ } return 0;
  }
  private isOpen() { const h = this.game.gfx.timeOfDay; return h >= OPEN_FROM && h < OPEN_TO; }
  private setHint(text: string) { if (this.hint.textContent !== text) this.hint.textContent = text; this.hint.style.opacity = text ? '1' : '0'; }
  private showPanel(title: string, body: string) {
    this.pTitle.textContent = title; this.pBody.textContent = body; this.panel.style.display = 'block';
  }
  private hidePanel() { this.panel.style.display = 'none'; }
  private solid(x: number, y: number, z: number, hx: number, hy: number, hz: number) {
    try { this.game.world.createCollider(RAPIER.ColliderDesc.cuboid(hx, hy, hz).setTranslation(x, y + hy, z).setFriction(0.9)); } catch { /* no collider */ }
  }
  private pay(amount: number, reason: string) { this.game.bus.emit('cash', { amount, reason }); }

  private buildHouse() {
    const gy = this.houseY, parts: THREE.BufferGeometry[] = [];
    const W = HOUSE.w, D = HOUSE.d, H = 3.2;
    parts.push(box(W + 1, 0.3, D + 1, HOUSE.x, gy + 0.15, HOUSE.z, 0x9a8f78));
    parts.push(box(W, H, 0.25, HOUSE.x, gy + H / 2, HOUSE.z - D / 2, 0xe8ddc0)); // north wall
    parts.push(box(1.2, H, 0.25, HOUSE.x - W / 2 + 0.6, gy + H / 2, HOUSE.z, 0xe8ddc0));
    parts.push(box(1.2, H, 0.25, HOUSE.x + W / 2 - 0.6, gy + H / 2, HOUSE.z, 0xe8ddc0));
    parts.push(box(W / 2 - 1.2, H, 0.25, HOUSE.x - (W / 4 + 0.6), gy + H / 2, HOUSE.z, 0xe8ddc0));
    parts.push(box(W / 2 - 1.2, H, 0.25, HOUSE.x + (W / 4 + 0.6), gy + H / 2, HOUSE.z, 0xe8ddc0));
    parts.push(box(1.7, 0.9, 0.25, HOUSE.x, gy + H - 0.45, HOUSE.z, 0xd8ccaa)); // lintel over door
    for (const s of [-1, 1]) parts.push(box(W / 2, 0.22, D / 2 + 1.1, HOUSE.x - W / 4, gy + H + 0.8, HOUSE.z - D / 4, 0xb5672e, 0));
    parts.push(box(1.4, 2.2, 0.12, HOUSE.x, gy + 1.1, HOUSE.z + 0.14, 0x6a4a28)); // door leaf
    for (const s of [-1, 1]) parts.push(box(2.2, 1.1, 0.1, HOUSE.x + s * 6, gy + 1.9, HOUSE.z - D / 2 - 0.18, 0xa8d8e8));
    // interior: desk, counter, shelves, jars
    parts.push(box(3, 0.9, 0.8, DESK.x, gy + 0.45, DESK.z, 0x8a6b45));
    parts.push(box(4.5, 0.9, 0.7, HOUSE.x - 5, gy + 0.45, HOUSE.z - 3.4, 0x9a7a50));
    for (let i = 0; i < 5; i++) {
      parts.push(box(0.35, 0.5, 0.35, HOUSE.x + 5 + i * 0.8, gy + 1.5, HOUSE.z - 4.4, 0xffc93d));
      parts.push(box(0.3, 0.35, 0.3, HOUSE.x + 5 + i * 0.8, gy + 1.15, HOUSE.z - 4.4, 0xf2e6b0));
    }
    inst.add(prop('barrel'), { x: HOUSE.x - 6.5, y: gy, z: HOUSE.z + 3, scale: 1.1, color: 0xc96a2e, owner: this.root }); // smoker barrel
    parts.push(cyl(0.12, 0.12, 0.8, HOUSE.x - 6.5, gy + 1.4, HOUSE.z + 3, 0x777777, 8));
    // smoker shed (east) + queen yard (west)
    parts.push(box(4, 2.6, 3, HOUSE.x + 12, gy + 1.3, HOUSE.z, 0xc9a06a));
    parts.push(box(4.6, 0.2, 3.6, HOUSE.x + 12, gy + 2.7, HOUSE.z, 0x8a6b45));
    parts.push(box(1.0, 1.8, 0.1, HOUSE.x + 12, gy + 0.9, HOUSE.z - 1.52, 0x5a4630));
    const qx = HOUSE.x - 14, qz = HOUSE.z + 6;
    for (let i = 0; i < 7; i++) { parts.push(box(0.15, 1.2, 0.15, qx - 6 + i * 2, gy + 0.6, qz - 4, 0x8a6b45)); parts.push(box(0.15, 1.2, 0.15, qx - 6 + i * 2, gy + 0.6, qz + 4, 0x8a6b45)); }
    for (let i = 0; i < 5; i++) { parts.push(box(0.15, 1.2, 0.15, qx - 6, gy + 0.6, qz - 4 + i * 2, 0x8a6b45)); parts.push(box(0.15, 1.2, 0.15, qx + 6, gy + 0.6, qz - 4 + i * 2, 0x8a6b45)); }
    parts.push(box(1.4, 1.0, 1.0, qx, gy + 0.5, qz, 0xf6f1df));
    const mesh = new THREE.Mesh(mergeGeometries(parts)!, mats.std({ vertexColors: true, roughness: 0.85 }));
    mesh.castShadow = true; mesh.receiveShadow = true; mesh.name = 'apiary-honey-house';
    this.root.add(mesh);
    this.solid(HOUSE.x, gy, HOUSE.z - D / 2, W / 2, H / 2, 0.15);
    this.solid(HOUSE.x - W / 2, gy, HOUSE.z, 0.15, H / 2, D / 2);
    this.solid(HOUSE.x + W / 2, gy, HOUSE.z, 0.15, H / 2, D / 2);
    this.solid(DESK.x, gy, DESK.z, 1.5, 0.45, 0.4);
    this.solid(HOUSE.x + 12, gy, HOUSE.z, 2, 1.3, 1.5);
    const tex = canvasTex(512, 64, (g) => {
      g.fillStyle = '#3a2c12'; g.fillRect(0, 0, 512, 64);
      g.font = 'bold 34px Rajdhani, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.shadowColor = '#ffd45a'; g.shadowBlur = 12; g.fillStyle = '#ffe9a8'; g.fillText('MEADOWBROOK APIARY', 256, 34);
    });
    const signMat = mats.unique({ map: tex, emissive: 0xffffff, emissiveIntensity: 1.1, roughness: 0.5 }); signMat.emissiveMap = tex;
    const sign = new THREE.Mesh(new THREE.PlaneGeometry(10, 1.25), signMat);
    sign.position.set(HOUSE.x, gy + 4.1, HOUSE.z + 0.15); sign.name = 'apiary-sign';
    this.root.add(sign);
    this.lamps = new THREE.InstancedMesh(new THREE.SphereGeometry(0.22, 8, 6),
      mats.basic({ color: 0xffd45a }), 4);
    this.lamps.name = 'apiary-lamps'; this.lamps.visible = false;
    const lp: [number, number, number][] = [[HOUSE.x - 6, gy + 2.9, HOUSE.z - 4], [HOUSE.x + 6, gy + 2.9, HOUSE.z - 4],
      [HOUSE.x - 6, gy + 2.9, HOUSE.z + 4], [HOUSE.x + 6, gy + 2.9, HOUSE.z + 4]];
    lp.forEach((p, i) => { this.dummy.position.set(p[0], p[1], p[2]); this.dummy.rotation.set(0, 0, 0); this.dummy.scale.set(1, 1, 1); this.dummy.updateMatrix(); this.lamps.setMatrixAt(i, this.dummy.matrix); });
    this.root.add(this.lamps);
  }

  private buildHives() {
    this.hives = new THREE.InstancedMesh(hiveGeometry(), mats.std({ vertexColors: true, roughness: 0.8 }), N_HIVES);
    this.hives.name = 'apiary-hives'; this.hives.castShadow = true; this.hives.receiveShadow = true;
    const col = new THREE.Color();
    HIVE_SPOTS.forEach((s, i) => {
      this.dummy.position.set(s.x, s.y, s.z); this.dummy.rotation.set(0, (i % 4) * 0.4, 0); this.dummy.scale.set(1, 1, 1);
      this.dummy.updateMatrix(); this.hives.setMatrixAt(i, this.dummy.matrix);
      this.hives.setColorAt(i, col.setHex(HIVE_COLS[i % HIVE_COLS.length]));
    });
    if (this.hives.instanceColor) this.hives.instanceColor.needsUpdate = true;
    this.root.add(this.hives);
  }

  private buildBeds() {
    const spots: [number, number][] = [[CX - 35, -504], [CX - 35, -494], [CX + 35, -504], [CX + 35, -494], [CX, -494]];
    const kit: THREE.BufferGeometry[] = [];
    for (const [x, z] of spots) kit.push(box(8, 0.4, 3, x, this.ground(x, z) + 0.2, z, 0x5a4630));
    const soil = new THREE.Mesh(mergeGeometries(kit)!, mats.std({ vertexColors: true, roughness: 1 }));
    soil.castShadow = true; soil.receiveShadow = true; soil.name = 'apiary-beds'; this.root.add(soil);
    this.flowers = new THREE.InstancedMesh(flowerGeometry(), mats.std({ vertexColors: true, roughness: 0.8 }), 250);
    this.flowers.name = 'apiary-flowers'; this.flowers.castShadow = false;
    const col = new THREE.Color(); let k = 0;
    for (const [x, z] of spots) {
      const gy = this.ground(x, z);
      for (let r = 0; r < 5 && k < 250; r++) for (let c = 0; c < 10 && k < 250; c++) {
        this.dummy.position.set(x - 3.4 + c * 0.75, gy + 0.4, z - 1.1 + r * 0.55);
        this.dummy.rotation.set(0, c * 0.3, 0); this.dummy.scale.set(1, 1, 1); this.dummy.updateMatrix();
        this.flowers.setMatrixAt(k, this.dummy.matrix);
        this.flowers.setColorAt(k, col.setHex([0xffd45a, 0xff8fb3, 0xffffff, 0xb48cff, 0xff9a3d][k % 5]));
        k++;
      }
    }
    if (this.flowers.instanceColor) this.flowers.instanceColor.needsUpdate = true;
    this.root.add(this.flowers);
  }

  private buildKeepers() {
    this.keepers = new THREE.InstancedMesh(keeperGeometry(), mats.std({ vertexColors: true, roughness: 0.8 }), N_KEEPERS);
    this.keepers.name = 'apiary-keepers'; this.keepers.castShadow = true; this.keepers.frustumCulled = false; this.keepers.visible = false; // until placed
    this.root.add(this.keepers);
  }

  private buildBees() {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(this.beePos, 3));
    this.bees = new THREE.Points(geo, new THREE.PointsMaterial({ color: 0xffd45a, size: 0.22, sizeAttenuation: true, transparent: true, opacity: 0.95 }));
    this.bees.name = 'apiary-bees'; this.bees.frustumCulled = false; this.bees.visible = false;
    this.root.add(this.bees);
  }

  private buildMarker() {
    this.marker = new THREE.Mesh(new THREE.OctahedronGeometry(0.9), mats.basic({ color: 0xffd45a }));
    this.marker.name = 'apiary-target-marker'; this.marker.visible = false; this.root.add(this.marker);
  }

  private wpCache: [number, number][] | null = null;
  private wpHour = -1;
  private keeperWaypoints(_i: number): [number, number][] {
    const hour = Math.floor(this.game.gfx.timeOfDay);
    if (this.wpCache && hour === this.wpHour) return this.wpCache;
    this.wpHour = hour;
    if (hour < 12) this.wpCache = HIVE_SPOTS.map((s): [number, number] => [s.x + 1.2, s.z + 1.2]).concat([[HOUSE.x - 5, HOUSE.z + 6], [HOUSE.x + 5, HOUSE.z + 6]]);
    else if (hour < 16) this.wpCache = [[CX - 35, -504], [CX - 35, -494], [CX + 35, -504], [CX + 35, -494], [CX, -494], [HOUSE.x - 14, HOUSE.z + 6]];
    else this.wpCache = [[HOUSE.x - 3, HOUSE.z + 5], [HOUSE.x + 3, HOUSE.z + 5], [DESK.x, DESK.z + 2], [HOUSE.x + 12, HOUSE.z + 3]];
    return this.wpCache;
  }

  private startShift() {
    const pool = [0, 3, 7, 11, 15, 19, 22, 5, 9, 13, 17, 21];
    this.order = pool.slice().sort(() => Math.random() - 0.5).slice(0, 6);
    this.targetIdx = 0; this.done = 0; this.swarmBonus = 0; this.hold = 0;
    this.shiftLeft = SHIFT_TIME; this.harvesting = true;
    this.game.bus.emit('toast', { big: 'HARVEST SHIFT', small: `Visit ${this.order.length} marked hives - hold E for 2 s at each` });
    this.showPanel('HONEY HARVEST', 'Follow the gold marker');
  }

  private endShift(pay: number) {
    if (!this.harvesting) return;
    this.harvesting = false; this.hold = 0; this.marker.visible = false; this.hidePanel();
    if (pay > 0) {
      this.pay(pay, 'apiary harvest');
      this.game.bus.emit('toast', { big: 'HARVEST DONE!', small: `${this.done} hives - +${pay} dollars` });
    } else {
      this.game.bus.emit('toast', { big: 'HARVEST OVER', small: `${this.done} of ${this.order.length} hives - no payout` });
    }
  }

  private updateBees(t: number) {
    const active = this.isOpen();
    this.bees.visible = active;
    if (!active) return;
    for (let i = 0; i < N_BEES; i++) {
      const hi = i % N_HIVES, s = HIVE_SPOTS[hi];
      const a = this.beePhase[i] + t * (0.7 + (i % 5) * 0.13);
      const r = 0.8 + (i % 7) * 0.45 + Math.sin(t * 1.7 + this.beePhase[i]) * 0.25;
      this.beePos[i * 3] = s.x + Math.cos(a) * r;
      this.beePos[i * 3 + 1] = s.y + 1.6 + (i % 5) * 0.35 + Math.sin(t * 2.3 + this.beePhase[i] * 2) * 0.3;
      this.beePos[i * 3 + 2] = s.z + Math.sin(a) * r;
    }
    (this.bees.geometry.getAttribute('position') as THREE.BufferAttribute).needsUpdate = true;
  }

  private updateKeepers(dt: number, t: number) {
    if (!this.isOpen()) { this.keepers.visible = false; return; }
    this.keepers.visible = true;
    for (let i = 0; i < N_KEEPERS; i++) {
      if (this.keeperPause[i] > 0) { this.keeperPause[i] -= dt; }
      else {
        const wps = this.keeperWaypoints(i);
        const wp = wps[this.keeperWp[i] % wps.length];
        const dx = wp[0] - this.keeperX[i], dz = wp[1] - this.keeperZ[i], d = Math.hypot(dx, dz);
        if (d > 0.4) {
          const step = Math.min(d, 1.5 * dt);
          this.keeperX[i] += dx / d * step; this.keeperZ[i] += dz / d * step;
          this.dummy.rotation.y = Math.atan2(dx, dz);
        } else { this.keeperPause[i] = 3 + (i % 3); this.keeperWp[i]++; this.dummy.rotation.y = Math.sin(t * 0.5 + i) * 0.4; }
      }
      this.dummy.position.set(this.keeperX[i], this.ground(this.keeperX[i], this.keeperZ[i]) + Math.abs(Math.sin(t * 5 + i * 1.7)) * 0.03, this.keeperZ[i]);
      this.dummy.scale.set(1, 1, 1); this.dummy.updateMatrix();
      this.keepers.setMatrixAt(i, this.dummy.matrix);
    }
    this.keepers.instanceMatrix.needsUpdate = true;
  }

  update(dt: number) {
    if (dt <= 0) return;
    const t = this.game.time, p = this.game.player.position;
    const cam = this.game.gfx.camera.position;
    const playerDist = Math.hypot(p.x - CX, p.z - CZ);
    const camDist = Math.hypot(cam.x - CX, cam.z - CZ);
    this.visible = camDist < 1000;
    this.root.visible = this.visible;
    this.lamps.visible = this.visible && this.game.gfx.night > 0.3;
    if (playerDist > 600 && camDist > 600) { this.setHint(''); if (this.harvesting) this.endShift(0); return; }
    if (camDist < 600) { this.updateBees(t); this.updateKeepers(dt, t); }
    if (this.jarCd > 0) this.jarCd -= dt;
    for (let i = 0; i < N_HIVES; i++) if (this.scatterCd[i] > 0) this.scatterCd[i] -= dt;

    const onFoot = !this.game.player.vehicle;
    const nearDesk = onFoot && Math.hypot(p.x - DESK.x, p.z - DESK.z) < 3.2;
    let nearHive = -1;
    for (let i = 0; i < N_HIVES; i++) {
      if (Math.hypot(p.x - HIVE_SPOTS[i].x, p.z - HIVE_SPOTS[i].z) < 2.6) { nearHive = i; break; }
    }
    // sprinting into a hive scatters its swarm
    const hSpeed = Math.hypot(this.game.player.velocity.x, this.game.player.velocity.z);
    if (onFoot && hSpeed > 6.5 && nearHive >= 0 && this.scatterCd[nearHive] <= 0) {
      this.scatterCd[nearHive] = 20; this.hiveSwarm[nearHive] = 0;
      this.game.shake = Math.max(this.game.shake, 0.3);
      (this.game.bus as any).emit('sting', { position: { x: HIVE_SPOTS[nearHive].x, y: this.hiveY[nearHive] + 1, z: HIVE_SPOTS[nearHive].z }, hive: nearHive });
      this.game.bus.emit('toast', { big: 'SWARM SCATTERED!', small: 'Too fast near a hive - keep it calm' });
      if (this.harvesting && this.order[this.targetIdx] === nearHive) this.targetIdx++;
    }

    if (this.harvesting) {
      this.shiftLeft -= dt;
      if (this.shiftLeft <= 0) { this.endShift(0); return; }
      if (this.targetIdx >= this.order.length) { this.endShift(120 + this.swarmBonus * 20 + Math.round(this.shiftLeft / SHIFT_TIME * 50)); return; }
      const hi = this.order[this.targetIdx], s = HIVE_SPOTS[hi];
      this.marker.visible = true;
      this.marker.position.set(s.x, s.y + 2.6 + Math.sin(t * 2.5) * 0.2, s.z);
      this.marker.rotation.y = t * 2; this.marker.rotation.x = t * 1.2;
      const near = Math.hypot(p.x - s.x, p.z - s.z) < 2.6;
      if (near && this.game.input.down('KeyE')) this.hold = Math.min(HOLD_TIME, this.hold + dt);
      else this.hold = Math.max(0, this.hold - dt * 2);
      if (this.hold >= HOLD_TIME) {
        this.hold = 0; this.done++;
        if (this.hiveSwarm[hi]) this.swarmBonus++;
        this.hiveSwarm[hi] = 0;
        this.targetIdx++;
        this.game.bus.emit('toast', { big: 'HIVE HARVESTED', small: `${this.done} of ${this.order.length} - follow the marker` });
      }
      this.showPanel('HONEY HARVEST', `Hive ${Math.min(this.done + 1, this.order.length)} of ${this.order.length} - ${this.hold >= HOLD_TIME ? 'DONE' : near ? 'HOLD E' : 'GO TO THE MARKER'} - ${Math.ceil(this.shiftLeft)} s`);
      this.pFill.style.width = `${(this.hold / HOLD_TIME * 100).toFixed(1)}%`;
      this.setHint('');
      return;
    }

    if (playerDist < 150) this.game.frameBlips.push({ x: HOUSE.x, z: HOUSE.z, color: '#ffd45a' });
    const open = this.isOpen();
    if (nearDesk) this.setHint(open ? 'E - Start 5-minute harvest shift' : `APIARY CLOSED - opens ${OPEN_FROM}:00`);
    else if (nearHive >= 0) this.setHint(open && this.jarCd <= 0 ? 'E - Honey jar 5 dollars (+10 HP)' : open ? 'HONEY JAR - on cooldown' : 'APIARY CLOSED');
    else this.setHint('');
    if (!open) return;
    if (nearDesk && this.game.input.pressed('KeyE')) this.startShift();
    if (nearHive >= 0 && this.jarCd <= 0 && this.game.input.pressed('KeyE')) {
      if (this.game.player.cash >= JAR_COST) {
        this.pay(-JAR_COST, 'honey jar');
        this.game.player.health = Math.min(100, this.game.player.health + 10);
        this.jarCd = JAR_CD;
        this.game.bus.emit('toast', { big: 'HONEY JAR', small: 'Sweet. +10 HP' });
      } else this.game.bus.emit('toast', { big: 'NOT ENOUGH CASH', small: 'A honey jar is 5 dollars' });
    }
  }
}

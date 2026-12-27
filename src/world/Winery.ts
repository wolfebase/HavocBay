/**
 * S255 - The Vine & Barrel winery, north ridge at (1050, -620).
 * 12 vineyard rows on trellis posts, a 20 x 12 m walk-in stone winery
 * (south door, crusher, bottling bench, 6 oak barrels, tasting counter,
 * cellar arch), a barn, an outdoor grape press and 2 donkeys hauling
 * carts. 1 winemaker + 4 workers follow hour routines.
 * DO: E at the press for a 5-minute harvest shift - visit 6 marked rows
 * in order, hold E 2 s to pick a crate (re-picking a done row sends you
 * back), 150-300 dollars. E at the crusher for a 3-step crush minigame
 * (A/D pick grapes / press / barrel, hold E 2 s each). E at the tasting
 * counter for a 10 dollar tasting (+15 HP). Open 07:00-20:00.
 */
import { mats } from '../render/Mats';
import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { canvasTex } from './Materials';
import { dressPeople, type Crowd } from '../render/PeopleKit';

const CX = 1050, CZ = -620;
const WINERY = { x: 1050, z: -620, w: 20, d: 12 };
const PRESS = { x: 1015, z: -610 };
const CRUSHER = { x: 1040, z: -623 };
const TASTING = { x: 1050, z: -617.5 };
const BARN = { x: 1090, z: -610 };
const OPEN_FROM = 7, OPEN_TO = 20;
const SHIFT_TIME = 300, HOLD_TIME = 2, TASTE_COST = 10, TASTE_CD = 30, TASTE_HEAL = 15;
const ROW_Z: number[] = [];
for (let i = 0; i < 6; i++) ROW_Z.push(-652 + i * 4);
for (let i = 0; i < 6; i++) ROW_Z.push(-608 + i * 4);
const VINE_PER_ROW = 12;
const N_WORKERS = 5, N_DONKEYS = 2;
const WORKER_COLS = [0xf2f2ee, 0x8a6b45, 0x4a6b8a, 0x8a4a4a, 0x5a7a4a];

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

function vineGeometry(): THREE.BufferGeometry {
  const p: THREE.BufferGeometry[] = [];
  p.push(box(0.14, 1.5, 0.14, -0.9, 0.75, 0, 0x6a4a28), box(0.14, 1.5, 0.14, 0.9, 0.75, 0, 0x6a4a28));
  p.push(box(2.1, 0.07, 0.07, 0, 1.35, 0, 0x8a8a8a), box(2.1, 0.07, 0.07, 0, 1.05, 0, 0x8a8a8a));
  p.push(box(1.9, 0.55, 0.55, 0, 1.2, 0, 0xffffff)); // foliage band (instance-tinted)
  p.push(part(new THREE.SphereGeometry(0.16, 7, 5), -0.5, 0.85, 0.28, 0, 0, 0, 0x7a2a6a));
  p.push(part(new THREE.SphereGeometry(0.14, 7, 5), 0.45, 0.8, -0.25, 0, 0, 0, 0x8a2a7a));
  p.push(part(new THREE.SphereGeometry(0.13, 7, 5), 0.05, 0.78, 0.3, 0, 0, 0, 0x5a1a5a));
  return mergeGeometries(p, false)!;
}
function barrelGeometry(): THREE.BufferGeometry {
  const p: THREE.BufferGeometry[] = [];
  p.push(cyl(0.42, 0.42, 0.95, 0, 0.5, 0, 0x8a5a30, 12));
  p.push(cyl(0.46, 0.46, 0.12, 0, 0.28, 0, 0x6a4522, 12), cyl(0.46, 0.46, 0.12, 0, 0.72, 0, 0x6a4522, 12));
  p.push(cyl(0.03, 0.03, 0.98, 0, 0.5, 0.44, 0x555555, 6), cyl(0.03, 0.03, 0.98, 0, 0.5, -0.44, 0x555555, 6));
  return mergeGeometries(p, false)!;
}
function personGeometry(): THREE.BufferGeometry {
  const p: THREE.BufferGeometry[] = [];
  p.push(box(0.32, 0.7, 0.32, -0.14, 0.35, 0, 0x4a3a28), box(0.32, 0.7, 0.32, 0.14, 0.35, 0, 0x4a3a28));
  p.push(box(0.62, 0.68, 0.36, 0, 1.05, 0, 0xffffff)); // shirt (instance-tinted)
  p.push(box(0.16, 0.55, 0.16, -0.44, 1.1, 0, 0xd8c8a8), box(0.16, 0.55, 0.16, 0.44, 1.1, 0, 0xd8c8a8));
  p.push(part(new THREE.SphereGeometry(0.2, 9, 7), 0, 1.6, 0, 0, 0, 0, 0xe8b890));
  p.push(box(0.4, 0.35, 0.1, 0, 0.85, 0.24, 0xd8d0b8)); // apron
  return mergeGeometries(p, false)!;
}
function donkeyGeometry(): THREE.BufferGeometry {
  const p: THREE.BufferGeometry[] = [];
  p.push(box(1.5, 0.65, 0.55, 0, 0.95, 0, 0x9a8a78)); // body
  p.push(box(0.4, 0.5, 0.4, 0.9, 1.45, 0, 0x9a8a78)); // neck/head
  p.push(box(0.08, 0.3, 0.08, 0.85, 1.8, -0.12, 0x8a7a66), box(0.08, 0.3, 0.08, 0.85, 1.8, 0.12, 0x8a7a66)); // ears
  for (const [lx, lz] of [[0.5, -0.2], [0.5, 0.2], [-0.5, -0.2], [-0.5, 0.2]] as const) p.push(box(0.16, 0.65, 0.16, lx, 0.32, lz, 0x8a7a66));
  p.push(box(1.1, 0.55, 1.0, -1.7, 0.75, 0, 0x8a6b45)); // cart bed
  p.push(box(0.12, 0.5, 0.12, -2.2, 0.35, -0.45, 0x6a4a28), box(0.12, 0.5, 0.12, -2.2, 0.35, 0.45, 0x6a4a28));
  p.push(cyl(0.3, 0.3, 0.1, -2.2, 0.3, -0.55, 0x5a4630, 8, Math.PI / 2), cyl(0.3, 0.3, 0.1, -2.2, 0.3, 0.55, 0x5a4630, 8, Math.PI / 2));
  return mergeGeometries(p, false)!;
}

export class Winery implements System {
  private folk: Crowd | null = null; // real people, see docs/COOKBOOK.md R25
  private root = new THREE.Group();
  private vines!: THREE.InstancedMesh;
  private barrels!: THREE.InstancedMesh;
  private workers!: THREE.InstancedMesh;
  private donkeys!: THREE.InstancedMesh;
  private marker!: THREE.Mesh;
  private lamps!: THREE.InstancedMesh;
  private hint = document.createElement('div');
  private panel = document.createElement('div');
  private pTitle = document.createElement('div');
  private pBody = document.createElement('div');
  private pFill = document.createElement('div');
  private dummy = new THREE.Object3D();
  private wX = new Float32Array(N_WORKERS);
  private wZ = new Float32Array(N_WORKERS);
  private wWp = new Uint8Array(N_WORKERS);
  private wPause = new Float32Array(N_WORKERS);
  private wpCache: [number, number][] | null = null;
  private wpHour = -1;
  private donkeyT = new Float32Array(N_DONKEYS);
  private harvesting = false;
  private crushing = false;
  private shiftLeft = 0;
  private order: number[] = [];
  private doneRows = new Set<number>();
  private hold = 0;
  private crushSteps: string[] = [];
  private crushStep = 0;
  private crushSel = 0;
  private tasteCd = 0;
  private visible = false;
  private wy = 0;

  constructor(private game: Game) {
    (game as any).winery = this;
    this.wy = this.ground(WINERY.x, WINERY.z);
    this.buildWinery();
    this.buildVines();
    this.buildPressAndBarn();
    this.buildWorkers();
    this.buildDonkeys();
    this.buildMarker();
    this.root.name = 'vine-barrel-winery';
    game.gfx.scene.add(this.root);
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffe9a8;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    this.panel.style.cssText = 'position:fixed;left:50%;bottom:132px;transform:translateX(-50%);width:460px;background:rgba(28,16,6,.92);border:1px solid #ffd45a;border-radius:10px;padding:12px 16px;color:#ffe9a8;font-family:Rajdhani,sans-serif;z-index:35;display:none';
    this.pTitle.style.cssText = 'font-size:22px;font-weight:800;letter-spacing:2px;color:#ffd45a;text-align:center';
    this.pBody.style.cssText = 'font-size:16px;text-align:center;margin-top:4px;min-height:22px';
    this.pFill.style.cssText = 'height:8px;margin-top:10px;background:#ffd45a;border-radius:4px;width:0%';
    this.panel.append(this.pTitle, this.pBody, this.pFill);
    (document.getElementById('ui') ?? document.body).appendChild(this.panel);
    for (let i = 0; i < N_WORKERS; i++) { this.wX[i] = WINERY.x - 6 + i * 3; this.wZ[i] = WINERY.z + 8; this.donkeyT[i % N_DONKEYS] = i * 0.5; }
    this.donkeyT[0] = 0; this.donkeyT[1] = 0.5;
  }

  debug() {
    return { active: this.harvesting || this.crushing, visible: this.visible, rows: ROW_Z.length, harvest: this.harvesting,
      crushing: this.crushing, crushStep: this.crushing ? this.crushStep : -1, done: this.doneRows.size,
      workers: N_WORKERS, open: this.isOpen(), tod: +this.game.gfx.timeOfDay.toFixed(2) };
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

  private buildWinery() {
    const gy = this.wy, W = WINERY.w, D = WINERY.d, H = 3.4;
    const parts: THREE.BufferGeometry[] = [];
    parts.push(box(W + 1, 0.3, D + 1, WINERY.x, gy + 0.15, WINERY.z, 0x9a8f78));
    parts.push(box(W, H, 0.25, WINERY.x, gy + H / 2, WINERY.z - D / 2, 0xb8a888)); // north wall (stone)
    parts.push(box(0.25, H, D, WINERY.x - W / 2, gy + H / 2, WINERY.z, 0xb8a888));
    parts.push(box(0.25, H, D, WINERY.x + W / 2, gy + H / 2, WINERY.z, 0xb8a888));
    // south wall with 1.6 m door gap
    parts.push(box(W / 2 - 0.8, H, 0.25, WINERY.x - (W / 4 + 0.4), gy + H / 2, WINERY.z + D / 2, 0xb8a888));
    parts.push(box(W / 2 - 0.8, H, 0.25, WINERY.x + (W / 4 + 0.4), gy + H / 2, WINERY.z + D / 2, 0xb8a888));
    parts.push(box(1.6, 1.0, 0.25, WINERY.x, gy + H - 0.5, WINERY.z + D / 2, 0xa8885a)); // lintel
    parts.push(box(1.7, 2.3, 0.12, WINERY.x, gy + 1.15, WINERY.z + D / 2 + 0.15, 0x6a4a28)); // door leaf
    parts.push(box(W / 2 - 1.6, 0.22, D / 2 + 1.2, WINERY.x - W / 4, gy + H + 0.7, WINERY.z - D / 4, 0x7a5a3a, 0),
      box(W / 2 - 1.6, 0.22, D / 2 + 1.2, WINERY.x + W / 4, gy + H + 0.7, WINERY.z + D / 4, 0x7a5a3a, 0));
    parts.push(box(W, 0.18, D, WINERY.x, gy + H + 1.55, WINERY.z, 0x8a6b45)); // roof cap
    // cellar arch on north wall (visual opening + arch stones)
    parts.push(box(2.6, 0.3, 0.4, WINERY.x - 6, gy + 2.2, WINERY.z - D / 2 - 0.1, 0x8a7a5a));
    parts.push(box(2.0, 1.8, 0.3, WINERY.x - 6, gy + 0.9, WINERY.z - D / 2 - 0.25, 0x3a3428));
    // interior: crusher, bottling bench, tasting counter, shelves
    parts.push(cyl(0.9, 1.1, 1.3, CRUSHER.x, gy + 0.65, CRUSHER.z, 0x7a7a7a, 12));
    parts.push(cyl(0.25, 0.25, 0.5, CRUSHER.x, gy + 1.55, CRUSHER.z, 0x555555, 8));
    parts.push(box(4.5, 0.9, 0.8, 1055, gy + 0.45, -623, 0x8a6b45)); // bottling bench
    for (let i = 0; i < 5; i++) parts.push(cyl(0.09, 0.09, 0.35, 1053.4 + i * 0.6, gy + 1.1, -623, 0x3a5a8a, 6));
    parts.push(box(3.2, 0.95, 0.8, TASTING.x, gy + 0.48, TASTING.z, 0x6a4a28));
    for (let i = 0; i < 4; i++) parts.push(part(new THREE.SphereGeometry(0.13, 8, 6), TASTING.x - 1.2 + i * 0.8, gy + 1.15, TASTING.z, 0, 0, 0, 0x8a1a3a));
    parts.push(box(3, 1.8, 0.5, WINERY.x + 8, gy + 0.9, WINERY.z - D / 2 + 0.4, 0x7a5a3a)); // shelf
    const mesh = new THREE.Mesh(mergeGeometries(parts)!, mats.std({ vertexColors: true, roughness: 0.9 }));
    mesh.castShadow = true; mesh.receiveShadow = true; mesh.name = 'winery-stone-house'; this.root.add(mesh);
    this.solid(WINERY.x, gy, WINERY.z - D / 2, W / 2, H / 2, 0.15);
    this.solid(WINERY.x - W / 2, gy, WINERY.z, 0.15, H / 2, D / 2);
    this.solid(WINERY.x + W / 2, gy, WINERY.z, 0.15, H / 2, D / 2);
    this.solid(WINERY.x - W / 4 - 0.4, gy, WINERY.z + D / 2, W / 4 - 0.4, H / 2, 0.15);
    this.solid(WINERY.x + W / 4 + 0.4, gy, WINERY.z + D / 2, W / 4 - 0.4, H / 2, 0.15);
    this.solid(CRUSHER.x, gy, CRUSHER.z, 1, 0.65, 1);
    this.solid(1055, gy, -623, 2.2, 0.45, 0.4);
    const tex = canvasTex(512, 64, (g) => {
      g.fillStyle = '#3a2410'; g.fillRect(0, 0, 512, 64);
      g.font = 'bold 30px Rajdhani, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.shadowColor = '#ffd45a'; g.shadowBlur = 12; g.fillStyle = '#ffe9a8'; g.fillText('VINE & BARREL WINERY', 256, 34);
    });
    const sign = new THREE.Mesh(new THREE.PlaneGeometry(11, 1.35),
      new THREE.MeshStandardMaterial({ map: tex, emissiveMap: tex, emissive: 0xffffff, emissiveIntensity: 1.1, roughness: 0.5 }));
    sign.position.set(WINERY.x, gy + H + 2.3, WINERY.z + D / 2 + 0.2); sign.name = 'winery-sign'; this.root.add(sign);
    // 6 barrels inside (instanced, static)
    this.barrels = new THREE.InstancedMesh(barrelGeometry(), mats.std({ vertexColors: true, roughness: 0.8 }), 6);
    this.barrels.name = 'winery-barrels'; this.barrels.castShadow = true;
    const spots: [number, number][] = [[1043, -619.5], [1045, -619.5], [1047, -619.5], [1043, -617.8], [1045, -617.8], [1047, -617.8]];
    spots.forEach((s, i) => { this.dummy.position.set(s[0], gy, s[1]); this.dummy.rotation.set(0, i * 0.3, 0); this.dummy.scale.set(1, 1, 1); this.dummy.updateMatrix(); this.barrels.setMatrixAt(i, this.dummy.matrix); });
    this.root.add(this.barrels);
    this.lamps = new THREE.InstancedMesh(new THREE.SphereGeometry(0.22, 8, 6), mats.basic({ color: 0xffc86a }), 4);
    this.lamps.name = 'winery-lamps'; this.lamps.visible = false;
    const lp: [number, number, number][] = [[WINERY.x - 6, gy + 3, -626], [WINERY.x + 6, gy + 3, -626], [WINERY.x - 6, gy + 3, -618], [WINERY.x + 6, gy + 3, -618]];
    lp.forEach((p, i) => { this.dummy.position.set(p[0], p[1], p[2]); this.dummy.rotation.set(0, 0, 0); this.dummy.scale.set(1, 1, 1); this.dummy.updateMatrix(); this.lamps.setMatrixAt(i, this.dummy.matrix); });
    this.root.add(this.lamps);
  }

  private buildVines() {
    const count = ROW_Z.length * VINE_PER_ROW;
    this.vines = new THREE.InstancedMesh(vineGeometry(), mats.std({ vertexColors: true, roughness: 0.85 }), count);
    this.vines.name = 'winery-vines'; this.vines.castShadow = true; this.vines.receiveShadow = true;
    const col = new THREE.Color(); let k = 0;
    for (const z of ROW_Z) for (let i = 0; i < VINE_PER_ROW; i++) {
      const x = 1018 + i * 5.2;
      this.dummy.position.set(x, this.ground(x, z), z); this.dummy.rotation.set(0, 0, 0); this.dummy.scale.set(1, 1, 1);
      this.dummy.updateMatrix(); this.vines.setMatrixAt(k, this.dummy.matrix);
      this.vines.setColorAt(k, col.setHex([0x4a7a34, 0x5a8a3a, 0x3f6a2e, 0x6a8a4a][k % 4]));
      k++;
    }
    if (this.vines.instanceColor) this.vines.instanceColor.needsUpdate = true;
    this.root.add(this.vines);
  }

  private buildPressAndBarn() {
    const parts: THREE.BufferGeometry[] = [];
    const py = this.ground(PRESS.x, PRESS.z);
    // outdoor screw press: frame, beam, screw, vat
    parts.push(box(0.25, 2.6, 0.25, PRESS.x - 1.4, py + 1.3, PRESS.z, 0x6a4a28), box(0.25, 2.6, 0.25, PRESS.x + 1.4, py + 1.3, PRESS.z, 0x6a4a28));
    parts.push(box(3.4, 0.3, 0.3, PRESS.x, py + 2.65, PRESS.z, 0x8a6b45));
    parts.push(cyl(0.12, 0.12, 2.2, PRESS.x, py + 1.5, PRESS.z, 0x777777, 8));
    parts.push(cyl(1.1, 0.9, 0.8, PRESS.x, py + 0.4, PRESS.z, 0xb8a888, 12));
    parts.push(box(1.6, 0.5, 1.2, PRESS.x + 2.2, py + 0.25, PRESS.z, 0x8a5a30)); // crate
    parts.push(box(1.2, 0.4, 1.0, PRESS.x - 2.2, py + 0.2, PRESS.z + 1.2, 0x7a5a34));
    // barn
    const by = this.ground(BARN.x, BARN.z);
    parts.push(box(10, 3, 6, BARN.x, by + 1.5, BARN.z, 0x9a5a3a));
    parts.push(box(11, 0.25, 7, BARN.x, by + 3.1, BARN.z, 0x6a4a28));
    parts.push(box(2, 2.2, 0.15, BARN.x, by + 1.1, BARN.z + 3.05, 0x5a3a22));
    parts.push(box(0.15, 0.2, 6, BARN.x - 5, by + 3.25, BARN.z, 0x8a6b45), box(0.15, 0.2, 6, BARN.x + 5, by + 3.25, BARN.z, 0x8a6b45));
    const mesh = new THREE.Mesh(mergeGeometries(parts)!, mats.std({ vertexColors: true, roughness: 0.9 }));
    mesh.castShadow = true; mesh.receiveShadow = true; mesh.name = 'winery-press-barn'; this.root.add(mesh);
    this.solid(PRESS.x, py, PRESS.z, 1.6, 1.3, 1.2);
    this.solid(BARN.x, by, BARN.z, 5, 1.5, 3);
  }

  private buildWorkers() {
    this.workers = new THREE.InstancedMesh(personGeometry(), mats.std({ vertexColors: true, roughness: 0.8 }), N_WORKERS);
    this.workers.name = 'winery-workers'; this.workers.castShadow = true; this.workers.frustumCulled = false; this.workers.visible = false; // until placed
    const col = new THREE.Color();
    for (let i = 0; i < N_WORKERS; i++) this.workers.setColorAt(i, col.setHex(WORKER_COLS[i]));
    if (this.workers.instanceColor) this.workers.instanceColor.needsUpdate = true;
    this.root.add(this.workers);
    this.folk = dressPeople(this.workers, 'worker', { trial: true, owner: this.workers });
  }

  private buildDonkeys() {
    this.donkeys = new THREE.InstancedMesh(donkeyGeometry(), mats.std({ vertexColors: true, roughness: 0.9 }), N_DONKEYS);
    this.donkeys.name = 'winery-donkeys'; this.donkeys.castShadow = true; this.donkeys.frustumCulled = false; this.donkeys.visible = false; // until placed
    this.root.add(this.donkeys);
  }

  private buildMarker() {
    this.marker = new THREE.Mesh(new THREE.OctahedronGeometry(0.9), mats.basic({ color: 0xffd45a }));
    this.marker.name = 'winery-target-marker'; this.marker.visible = false; this.root.add(this.marker);
  }

  private workerWaypoints(): [number, number][] {
    const hour = Math.floor(this.game.gfx.timeOfDay);
    if (this.wpCache && hour === this.wpHour) return this.wpCache;
    this.wpHour = hour;
    if (hour < 12) this.wpCache = ROW_Z.map((z): [number, number] => [CX, z]).concat([[CX - 20, -630], [CX + 20, -612]]);
    else if (hour < 16) this.wpCache = [[CRUSHER.x + 2, CRUSHER.z], [1055, -620], [TASTING.x, TASTING.z + 1.5], [WINERY.x - 6, -619], [WINERY.x + 6, -626]];
    else this.wpCache = [[PRESS.x, PRESS.z + 2], [PRESS.x + 2, PRESS.z], [BARN.x - 3, BARN.z + 4], [BARN.x + 3, BARN.z + 4], [CX, -614]];
    return this.wpCache;
  }

  private startShift() {
    this.order = ROW_Z.map((_, i) => i).sort(() => Math.random() - 0.5).slice(0, 6);
    this.doneRows.clear(); this.hold = 0; this.shiftLeft = SHIFT_TIME; this.harvesting = true;
    this.game.bus.emit('toast', { big: 'HARVEST SHIFT', small: 'Visit 6 marked rows - hold E 2 s at each' });
    this.showPanel('GRAPE HARVEST', 'Follow the gold marker');
  }
  private endShift(pay: number) {
    if (!this.harvesting) return;
    this.harvesting = false; this.hold = 0; this.marker.visible = false; this.hidePanel();
    if (pay > 0) { this.pay(pay, 'winery harvest'); this.game.bus.emit('toast', { big: 'HARVEST DONE!', small: `${this.doneRows.size} rows - +${pay} dollars` }); }
    else this.game.bus.emit('toast', { big: 'HARVEST OVER', small: `${this.doneRows.size} of ${this.order.length} rows - no payout` });
  }
  private startCrush() {
    const all = ['GRAPES', 'PRESS', 'BARREL'];
    this.crushSteps = all.sort(() => Math.random() - 0.5);
    this.crushStep = 0; this.crushSel = 0; this.hold = 0; this.crushing = true;
    this.game.bus.emit('toast', { big: 'CRUSH RUN', small: 'A/D pick - hold E 2 s on the right station' });
    this.showPanel('CRUSH', 'Next: ' + this.crushSteps[0]);
  }
  private endCrush(pay: number) {
    if (!this.crushing) return;
    this.crushing = false; this.hold = 0; this.hidePanel();
    if (pay > 0) { this.pay(pay, 'winery crush'); this.game.bus.emit('toast', { big: 'BATCH FERMENTING!', small: `+${pay} dollars` }); }
  }

  private updateWorkers(dt: number, t: number) {
    if (!this.isOpen()) { this.workers.visible = false; return; }
    this.workers.visible = true;
    const wps = this.workerWaypoints();
    for (let i = 0; i < N_WORKERS; i++) {
      if (this.wPause[i] > 0) this.wPause[i] -= dt;
      else {
        const wp = wps[this.wWp[i] % wps.length];
        const dx = wp[0] - this.wX[i], dz = wp[1] - this.wZ[i], d = Math.hypot(dx, dz);
        if (d > 0.5) { const step = Math.min(d, 1.5 * dt); this.wX[i] += dx / d * step; this.wZ[i] += dz / d * step; this.dummy.rotation.y = Math.atan2(dx, dz); }
        else { this.wPause[i] = 3 + (i % 3); this.wWp[i]++; this.dummy.rotation.y = Math.sin(t * 0.5 + i) * 0.4; }
      }
      this.dummy.position.set(this.wX[i], this.ground(this.wX[i], this.wZ[i]) + Math.abs(Math.sin(t * 5 + i * 1.7)) * 0.03, this.wZ[i]);
      this.dummy.scale.set(1, 1, 1); this.dummy.updateMatrix(); this.workers.setMatrixAt(i, this.dummy.matrix);
    }
    this.workers.instanceMatrix.needsUpdate = true;
  }

  private updateDonkeys(dt: number) {
    const X0 = 1004, X1 = 1096, Z0 = -660, Z1 = -582; // rounded rectangle track
    for (let i = 0; i < N_DONKEYS; i++) {
      this.donkeyT[i] = (this.donkeyT[i] + dt * 1.3 / ((X1 - X0) * 2 + (Z1 - Z0) * 2)) % 1;
      const per = (X1 - X0) * 2 + (Z1 - Z0) * 2; let s = this.donkeyT[i] * per, x = X0, z = Z0, dx = 1, dz = 0;
      if (s < X1 - X0) { x = X0 + s; }
      else if (s < (X1 - X0) + (Z1 - Z0)) { x = X1; z = Z0 + (s - (X1 - X0)); dx = 0; dz = 1; }
      else if (s < (X1 - X0) * 2 + (Z1 - Z0)) { z = Z1; x = X1 - (s - (X1 - X0) * 1 - (Z1 - Z0)); dx = -1; dz = 0; }
      else { x = X0; z = Z1 - (s - (X1 - X0) * 2 - (Z1 - Z0)); dx = 0; dz = -1; }
      this.dummy.position.set(x, this.ground(x, z) + Math.abs(Math.sin(this.game.time * 6 + i * 2)) * 0.04, z);
      this.dummy.rotation.set(0, Math.atan2(dx, dz) + Math.PI / 2, 0); this.dummy.scale.set(1, 1, 1);
      this.dummy.updateMatrix(); this.donkeys.setMatrixAt(i, this.dummy.matrix);
    }
    this.donkeys.instanceMatrix.needsUpdate = true; this.donkeys.visible = true;
  }

  update(dt: number) {
    if (dt <= 0) return;
    const t = this.game.time, p = this.game.player.position;
    const cam = this.game.gfx.camera.position;
    const playerDist = Math.hypot(p.x - CX, p.z - CZ);
    const camDist = Math.hypot(cam.x - CX, cam.z - CZ);
    this.visible = camDist < 1000;
    this.root.visible = this.visible;
    this.lamps.visible = this.visible && this.game.gfx.night > 0.2;
    if (playerDist > 600 && camDist > 600) { this.setHint(''); this.hidePanel(); if (this.harvesting) this.endShift(0); if (this.crushing) this.endCrush(0); return; }
    if (camDist < 600) { this.updateWorkers(dt, t); this.updateDonkeys(dt); }
    if (this.tasteCd > 0) this.tasteCd -= dt;
    const onFoot = !this.game.player.vehicle;
    const nearPress = onFoot && Math.hypot(p.x - PRESS.x, p.z - PRESS.z) < 3.5;
    const nearCrusher = onFoot && Math.hypot(p.x - CRUSHER.x, p.z - CRUSHER.z) < 3.2;
    const nearTasting = onFoot && Math.hypot(p.x - TASTING.x, p.z - TASTING.z) < 3.2;
    const open = this.isOpen();

    if (this.crushing) {
      if (!onFoot) { this.endCrush(0); return; }
      const opts = ['GRAPES', 'PRESS', 'BARREL'];
      if (this.game.input.pressed('KeyA')) this.crushSel = (this.crushSel + 2) % 3;
      if (this.game.input.pressed('KeyD')) this.crushSel = (this.crushSel + 1) % 3;
      const want = this.crushSteps[this.crushStep];
      if (Math.hypot(p.x - CRUSHER.x, p.z - CRUSHER.z) < 3.5 && this.game.input.down('KeyE')) {
        if (opts[this.crushSel] === want) this.hold = Math.min(HOLD_TIME, this.hold + dt);
        else { this.hold = 0; }
      } else this.hold = Math.max(0, this.hold - dt * 2);
      if (this.hold >= HOLD_TIME) {
        this.hold = 0; this.crushStep++;
        if (this.crushStep >= this.crushSteps.length) this.endCrush(120 + Math.round(Math.random() * 130));
        else this.game.bus.emit('toast', { big: 'STEP DONE', small: `Next: ${this.crushSteps[this.crushStep]}` });
      }
      if (this.crushing) this.showPanel('CRUSH', `Step ${Math.min(this.crushStep + 1, this.crushSteps.length)} of ${this.crushSteps.length} - need ${this.crushSteps[this.crushStep]} - selected ${opts[this.crushSel]} - HOLD E`);
      this.pFill.style.width = `${(this.hold / HOLD_TIME * 100).toFixed(1)}%`;
      this.setHint(''); return;
    }

    if (this.harvesting) {
      this.shiftLeft -= dt;
      if (this.shiftLeft <= 0) { this.endShift(0); return; }
      if (this.doneRows.size >= this.order.length) { this.endShift(150 + Math.round(this.shiftLeft / SHIFT_TIME * 150)); return; }
      const targetRow = this.order.find((r) => !this.doneRows.has(r))!;
      const tz = ROW_Z[targetRow];
      this.marker.visible = true;
      this.marker.position.set(CX, this.ground(CX, tz) + 2.6 + Math.sin(t * 2.5) * 0.2, tz);
      this.marker.rotation.y = t * 2; this.marker.rotation.x = t * 1.2;
      let nearDone = -1;
      for (const r of this.doneRows) if (Math.hypot(p.x - CX, p.z - ROW_Z[r]) < 3.5) { nearDone = r; break; }
      const nearTarget = Math.hypot(p.x - CX, p.z - tz) < 3.5;
      if (nearTarget && this.game.input.down('KeyE')) this.hold = Math.min(HOLD_TIME, this.hold + dt);
      else if (nearDone >= 0 && this.game.input.down('KeyE')) this.hold = Math.min(HOLD_TIME, this.hold + dt);
      else this.hold = Math.max(0, this.hold - dt * 2);
      if (this.hold >= HOLD_TIME) {
        this.hold = 0;
        if (nearDone >= 0 && !nearTarget) { this.doneRows.delete(nearDone); this.game.bus.emit('toast', { big: 'ROW RE-PICKED', small: 'That row must be picked again' }); }
        else { this.doneRows.add(targetRow); this.game.bus.emit('toast', { big: 'CRATE PICKED', small: `${this.doneRows.size} of ${this.order.length} rows - follow the marker` }); }
      }
      this.showPanel('GRAPE HARVEST', `Row ${this.doneRows.size + 1} of ${this.order.length} - ${nearTarget ? 'HOLD E' : nearDone >= 0 ? 'HOLD E re-picks' : 'GO TO THE MARKER'} - ${Math.ceil(this.shiftLeft)} s`);
      this.pFill.style.width = `${(this.hold / HOLD_TIME * 100).toFixed(1)}%`;
      this.setHint(''); return;
    }

    if (playerDist < 150) this.game.frameBlips.push({ x: WINERY.x, z: WINERY.z, color: '#ffd45a' });
    if (nearPress) this.setHint(open ? 'E - Start 5-minute harvest shift' : `WINERY CLOSED - opens ${OPEN_FROM}:00`);
    else if (nearCrusher) this.setHint(open ? 'E - Crush a batch (3 steps)' : 'WINERY CLOSED');
    else if (nearTasting) this.setHint(open ? (this.tasteCd <= 0 ? 'E - Tasting 10 dollars (+15 HP)' : 'TASTING - on cooldown') : 'WINERY CLOSED');
    else this.setHint('');
    if (!open || !onFoot) return;
    if (nearPress && this.game.input.pressed('KeyE')) this.startShift();
    if (nearCrusher && this.game.input.pressed('KeyE')) this.startCrush();
    if (nearTasting && this.tasteCd <= 0 && this.game.input.pressed('KeyE')) {
      if (this.game.player.cash >= TASTE_COST) {
        this.pay(-TASTE_COST, 'winery tasting');
        this.game.player.health = Math.min(100, this.game.player.health + TASTE_HEAL);
        this.tasteCd = TASTE_CD;
        this.game.bus.emit('toast', { big: 'TASTING', small: 'Crisp and dry. +15 HP' });
      } else this.game.bus.emit('toast', { big: 'NOT ENOUGH CASH', small: 'A tasting is 10 dollars' });
    }
  }
}

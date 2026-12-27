/**
 * S174 - Larkin harvest festival. One-day-a-week fair on the field southwest
 * of Larkin Farm (pad verified at 1045,-390 in RuralLayout.ts; fairground at
 * 1024,-406, ground sampled from city.heightAt): straw fairground, 8 market
 * stalls, a hay-bale pyramid, scarecrow row, cider press and a stage with
 * 4 musicians. 40 instanced festival peds in 6 wave groups browse, queue
 * and dance 10:00-20:00. Press E at the cider press for a 5-minute harvest
 * shift (6 crates in order, hold E 2 s each, 120-250 dollars), E at the
 * hay pyramid for a 10 dollar bale toss (3 in the ring pays 100-200), E at
 * a stall for a 5 dollar cider (+20 HP, 30 s cooldown). Procedural only -
 * no downloads needed. debug() for the on-air test.
 */
import * as THREE from 'three';
import { mats } from '../render/Mats';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { dressPeople, type Crowd } from '../render/PeopleKit';
import { props } from '../render/PropKit';
import { inst, type InstHandle } from '../render/SharedInst';

const CX = 1024, CZ = -406;
const FRONT = { x: CX - 27, z: CZ - 9 }; // ring at the north stall row, sign 2.8 m beyond its edge
const STALLS: { x: number; z: number; kind: number; yaw: number }[] = [];
for (let i = 0; i < 4; i++) STALLS.push({ x: CX - 27 + i * 9, z: CZ - 12, kind: i % 4, yaw: 0 });
for (let i = 0; i < 4; i++) STALLS.push({ x: CX - 27 + i * 9, z: CZ + 12, kind: (i + 2) % 4, yaw: Math.PI });
const STAGE = { x: CX, z: CZ - 16 };
const PRESS = { x: CX + 17, z: CZ - 4 };
const PYR = { x: CX - 17, z: CZ - 4 };
const RINGT = { x: CX - 17, z: CZ + 5 };
const CRATES: { x: number; z: number }[] = [
  { x: CX + 17, z: CZ - 9 }, { x: CX + 11, z: CZ + 3 }, { x: CX + 2, z: CZ + 10 },
  { x: CX - 8, z: CZ + 10 }, { x: CX - 24, z: CZ + 2 }, { x: CX - 24, z: CZ - 11 },
];
const CROWDS = 40;

function flat(g: THREE.BufferGeometry): THREE.BufferGeometry {
  const n = g.index ? g.toNonIndexed() : g;
  n.deleteAttribute('uv');
  return n;
}
function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex), n = g.getAttribute('position').count, a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
function part(parts: THREE.BufferGeometry[], g: THREE.BufferGeometry, hex: number,
  x: number, y: number, z: number, rx = 0, ry = 0, rz = 0, sx = 1, sy = 1, sz = 1) {
  if (sx !== 1 || sy !== 1 || sz !== 1) g.scale(sx, sy, sz);
  if (rx) g.rotateX(rx); if (ry) g.rotateY(ry); if (rz) g.rotateZ(rz);
  g.translate(x, y, z);
  parts.push(tint(flat(g), hex));
}

export class HarvestFestival implements System {
  private folk: Crowd | null = null; // real people, see docs/COOKBOOK.md R25
  private root = new THREE.Group();
  private live = new THREE.Group(); // fairground, stalls, bales, crowd: only while a shift or toss is live
  private frontRing!: InstHandle;
  private crowd!: THREE.InstancedMesh;
  private ring!: THREE.Mesh;
  private tossBale!: THREE.Mesh;
  private hint: HTMLDivElement;
  private visible = false;
  private shiftIdx = -1; private shiftLeft = 0; private holdT = 0;
  private tossActive = false; private tossHits = 0; private tossThrows = 5;
  private aim = 0; private power = 0; private chargeDir = 1; private wasCharging = false;
  private flight = -1; private flightFrom = new THREE.Vector3(); private flightTo = new THREE.Vector3();
  private ciderCdUntil = 0;
  private px = new Float32Array(CROWDS); private pz = new Float32Array(CROWDS);
  private tx = new Float32Array(CROWDS); private tz = new Float32Array(CROWDS);
  private wait = new Float32Array(CROWDS); private phase = new Float32Array(CROWDS);
  private dummy = new THREE.Object3D();

  constructor(private game: Game) {
    (game as any).harvestFest = this;
    this.root.name = 'harvest-festival'; this.root.visible = false;
    this.game.gfx.scene.add(this.root);
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffe9b0;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center;white-space:nowrap';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    for (let i = 0; i < CROWDS; i++) {
      this.px[i] = CX - 26 + (i * 13) % 52; this.pz[i] = CZ - 10 + (i * 7) % 20;
      this.tx[i] = this.px[i]; this.tz[i] = this.pz[i];
      this.wait[i] = (i % 5) * 0.7; this.phase[i] = i * 1.37;
    }
    this.live.name = 'harvest-live'; this.live.visible = false;
    this.root.add(this.live);
    this.buildFairground();
    this.buildStalls();
    this.buildBales();
    this.buildCrowd();
    this.ring = new THREE.Mesh(new THREE.TorusGeometry(1.25, 0.09, 8, 28),
      mats.basic({ color: 0xffd23e, toneMapped: false, transparent: true, opacity: 0.95 }));
    this.ring.geometry.rotateX(-Math.PI / 2);
    this.ring.name = 'harvest-target-ring'; this.ring.visible = false;
    this.live.add(this.ring);
    this.tossBale = new THREE.Mesh(new THREE.CylinderGeometry(0.55, 0.55, 1.15, 12),
      mats.std({ color: 0xd8b04a, roughness: 0.95 }));
    this.tossBale.rotation.z = Math.PI / 2;
    this.tossBale.visible = false;
    this.live.add(this.tossBale);
    this.buildRest();
  }

  private gy(x: number, z: number): number { return this.game.city.heightAt(x, z); }

  debug() {
    return {
      active: this.shiftIdx >= 0 || this.tossActive,
      visible: this.visible, crowd: this.live.visible ? CROWDS : 0, stalls: STALLS.length, live: this.live.visible,
      shift: this.shiftIdx, hits: this.tossHits, throws: this.tossThrows,
      hour: +this.game.gfx.timeOfDay.toFixed(2),
    };
  }

  private buildFairground() {
    const parts: THREE.BufferGeometry[] = [];
    const ground = new THREE.PlaneGeometry(64, 40, 16, 10);
    ground.rotateX(-Math.PI / 2);
    const gp = ground.getAttribute('position');
    for (let i = 0; i < gp.count; i++) gp.setY(i, this.gy(CX + gp.getX(i), CZ + gp.getZ(i)) + 0.04);
    ground.translate(CX, 0, CZ);
    parts.push(tint(flat(ground), 0xc9a84c));
    // fence around the fairground
    for (const [x0, z0, x1, z1] of [[CX - 32, CZ - 20, CX + 32, CZ - 20], [CX - 32, CZ + 20, CX + 32, CZ + 20],
      [CX - 32, CZ - 20, CX - 32, CZ + 20], [CX + 32, CZ - 20, CX + 32, CZ + 20]] as const) {
      const len = Math.hypot(x1 - x0, z1 - z0), midx = (x0 + x1) / 2, midz = (z0 + z1) / 2, yaw = Math.atan2(x1 - x0, z1 - z0);
      const y0 = this.gy(midx, midz);
      for (const hh of [0.55, 1.05]) part(parts, new THREE.BoxGeometry(0.09, 0.09, len), 0x8a6a3a, midx, y0 + hh, midz, 0, yaw);
      for (let t = 0; t <= 8; t++) {
        const px = x0 + (x1 - x0) * (t / 8), pz = z0 + (z1 - z0) * (t / 8);
        part(parts, new THREE.BoxGeometry(0.22, 1.25, 0.22), 0xa07a42, px, this.gy(px, pz) + 0.62, pz);
      }
    }
    // stage with canopy and 4 musicians
    const sy = this.gy(STAGE.x, STAGE.z);
    part(parts, new THREE.BoxGeometry(13, 0.5, 4.4), 0x9a7a4a, STAGE.x, sy + 0.25, STAGE.z);
    part(parts, new THREE.BoxGeometry(13, 2.6, 0.3), 0x7a5230, STAGE.x, sy + 1.8, STAGE.z - 2.2);
    for (const dx of [-6, 6]) part(parts, new THREE.CylinderGeometry(0.09, 0.09, 4.2, 6), 0x4a3220, STAGE.x + dx, sy + 2.1, STAGE.z - 2.0);
    part(parts, new THREE.BoxGeometry(13.6, 0.12, 4.8), 0xc0392b, STAGE.x, sy + 4.3, STAGE.z - 0.2, -0.18);
    for (let i = 0; i < 4; i++) {
      const mx = STAGE.x - 4.5 + i * 3, my = sy + 0.5;
      part(parts, new THREE.BoxGeometry(0.45, 0.9, 0.3), 0x33415e, mx, my + 0.45, STAGE.z - 0.8);
      part(parts, new THREE.SphereGeometry(0.2, 8, 6), 0xe8b88a, mx, my + 1.25, STAGE.z - 0.8);
      part(parts, new THREE.BoxGeometry(0.6, 0.45, 0.12), i % 2 ? 0xe8c832 : 0xb05c2a, mx + 0.4, my + 0.85, STAGE.z - 0.8);
      part(parts, new THREE.CylinderGeometry(0.05, 0.05, 0.8, 6), 0x8a8f99, mx - 0.35, my + 0.4, STAGE.z - 0.8);
    }
    // cider press: frame, screw, vat and wheel
    const py = this.gy(PRESS.x, PRESS.z);
    for (const dx of [-1.2, 1.2]) part(parts, new THREE.BoxGeometry(0.35, 3.2, 0.35), 0x7a5230, PRESS.x + dx, py + 1.6, PRESS.z);
    part(parts, new THREE.BoxGeometry(3.2, 0.35, 0.35), 0x8a6a3a, PRESS.x, py + 3.2, PRESS.z);
    part(parts, new THREE.CylinderGeometry(0.14, 0.14, 2.4, 8), 0x9aa0aa, PRESS.x, py + 2.0, PRESS.z);
    part(parts, new THREE.CylinderGeometry(1.15, 1.3, 1.1, 12), 0x8a6a3a, PRESS.x, py + 0.55, PRESS.z);
    part(parts, new THREE.CylinderGeometry(0.95, 0.95, 0.9, 12), 0xd8c890, PRESS.x, py + 0.62, PRESS.z + 0.05);
    part(parts, new THREE.TorusGeometry(0.55, 0.07, 6, 14), 0x555a66, PRESS.x + 1.55, py + 2.0, PRESS.z, 0, Math.PI / 2);
    // scarecrow row along the west fence
    for (let i = 0; i < 5; i++) {
      const sx = CX - 29, sz = CZ - 14 + i * 7, y = this.gy(sx, sz);
      part(parts, new THREE.CylinderGeometry(0.06, 0.06, 2.4, 6), 0x6a5230, sx, y + 1.2, sz);
      part(parts, new THREE.BoxGeometry(0.7, 0.9, 0.4), 0xd8b04a, sx, y + 1.55, sz);
      part(parts, new THREE.SphereGeometry(0.26, 8, 6), 0xe0c098, sx, y + 2.3, sz);
      part(parts, new THREE.CylinderGeometry(0.05, 0.05, 0.18, 6), 0x4a3220, sx, y + 2.52, sz);
      part(parts, new THREE.CylinderGeometry(0.45, 0.45, 0.08, 10), 0xb0392b, sx, y + 2.6, sz);
      part(parts, new THREE.BoxGeometry(1.8, 0.16, 0.16), 0x9a7a4a, sx, y + 1.8, sz, 0, i * 0.3);
    }
    // crates (harvest shift targets) and the bale-toss ring
    for (const c of CRATES) {
      const y = this.gy(c.x, c.z);
      part(parts, new THREE.BoxGeometry(1.5, 1.1, 1.1), 0xa07a42, c.x, y + 0.55, c.z);
      part(parts, new THREE.BoxGeometry(1.6, 0.1, 1.2), 0x7a5230, c.x, y + 1.12, c.z);
      part(parts, new THREE.BoxGeometry(1.3, 0.25, 1.0), 0xd8b04a, c.x, y + 0.8, c.z);
    }
    const ry = this.gy(RINGT.x, RINGT.z);
    part(parts, new THREE.TorusGeometry(1.25, 0.09, 8, 20), 0xffd23e, RINGT.x, ry + 0.12, RINGT.z, -Math.PI / 2);
    for (let i = 0; i < 4; i++) { const a = i * Math.PI / 2 + 0.4;
      part(parts, new THREE.CylinderGeometry(0.07, 0.07, 0.7, 6), 0x9aa0aa, RINGT.x + Math.cos(a) * 1.25, ry + 0.35, RINGT.z + Math.sin(a) * 1.25); }
    // wheat rows in the south field and an entrance banner
    for (let r = 0; r < 6; r++) for (let k = 0; k < 7; k++) {
      const wx = CX - 28 + k * 9 + (r % 2) * 3, wz = CZ + 24 + r * 3;
      part(parts, new THREE.ConeGeometry(0.22, 1.1, 6), 0xd8b04a, wx, this.gy(wx, wz) + 0.55, wz);
    }
    for (const dx of [-4, 4]) part(parts, new THREE.CylinderGeometry(0.09, 0.09, 4.4, 6), 0x4a3220, CX + dx, this.gy(CX + dx, CZ + 20) + 2.2, CZ + 20);
    part(parts, new THREE.BoxGeometry(8.6, 1.1, 0.1), 0xc0392b, CX, this.gy(CX, CZ + 20) + 3.9, CZ + 20);
    const mesh = new THREE.Mesh(mergeGeometries(parts, false)!, mats.std({ vertexColors: true, roughness: 0.9 }));
    mesh.name = 'harvest-fairground'; mesh.castShadow = true; mesh.receiveShadow = true; mesh.frustumCulled = false;
    this.live.add(mesh);
  }

  private buildStalls() {
    const parts: THREE.BufferGeometry[] = [];
    part(parts, new THREE.BoxGeometry(3.8, 1.0, 1.1), 0x6a4a2a, 0, 0.5, 0);
    part(parts, new THREE.BoxGeometry(4.0, 0.08, 1.35), 0x9a7a4a, 0, 1.04, 0);
    for (const dx of [-2.0, 2.0]) for (const dz of [-1.0, 1.0])
      part(parts, new THREE.CylinderGeometry(0.05, 0.05, 1.7, 6), 0x3a3a42, dx, 1.85, dz);
    part(parts, new THREE.BoxGeometry(4.5, 0.1, 2.6), 0xc0392b, 0, 2.72, 0);
    for (let k = 0; k < 5; k++) part(parts, new THREE.BoxGeometry(0.9, 0.06, 2.65), k % 2 ? 0xfff3d8 : 0xc0392b, -1.8 + k * 0.9, 2.66, 0);
    part(parts, new THREE.BoxGeometry(0.55, 0.95, 0.45), 0x3a5a8a, 0.8, 1.55, 0.35);
    part(parts, new THREE.SphereGeometry(0.21, 8, 6), 0xe8b88a, 0.8, 2.28, 0.35);
    for (let k = 0; k < 5; k++) part(parts, new THREE.BoxGeometry(0.5, 0.28, 0.45), 0xd97b2b, -1.4 + k * 0.7, 1.18, 0);
    const geo = mergeGeometries(parts, false)!;
    const stalls = new THREE.InstancedMesh(geo, mats.std({ vertexColors: true, roughness: 0.85 }), STALLS.length);
    stalls.name = 'harvest-stalls'; stalls.castShadow = true; stalls.frustumCulled = false;
    const cols = [0xffffff, 0xffd9a0, 0xa8e0a0, 0xffa0c0];
    STALLS.forEach((s, i) => {
      this.dummy.position.set(s.x, this.gy(s.x, s.z), s.z);
      this.dummy.rotation.set(0, s.yaw, 0); this.dummy.scale.setScalar(1);
      this.dummy.updateMatrix();
      stalls.setMatrixAt(i, this.dummy.matrix);
      stalls.setColorAt(i, new THREE.Color(cols[s.kind]));
    });
    stalls.instanceMatrix.needsUpdate = true;
    if (stalls.instanceColor) stalls.instanceColor.needsUpdate = true;
    this.live.add(stalls);
  }

  private buildBales() {
    const parts: THREE.BufferGeometry[] = [];
    part(parts, new THREE.CylinderGeometry(0.55, 0.55, 1.15, 12), 0xd8b04a, 0, 0, 0, 0, 0, Math.PI / 2);
    const geo = mergeGeometries(parts, false)!;
    const spots: { x: number; z: number; y: number }[] = [];
    const pyrY = this.gy(PYR.x, PYR.z);
    for (let layer = 0; layer < 4; layer++) for (let k = 0; k < 4 - layer; k++)
      spots.push({ x: PYR.x - 1.7 + k * 1.15 + layer * 0.57, z: PYR.z, y: pyrY + 0.55 + layer * 1.0 });
    for (let i = 0; i < 24; i++) {
      const x = CX - 30 + (i % 8) * 8.5, z = CZ - 18 + Math.floor(i / 8) * 16 + (i % 3);
      spots.push({ x, z, y: this.gy(x, z) + 0.55 });
    }
    const bales = new THREE.InstancedMesh(geo, mats.std({ vertexColors: true, roughness: 0.95 }), spots.length);
    bales.name = 'harvest-bales'; bales.castShadow = true; bales.frustumCulled = false;
    spots.forEach((s, i) => {
      this.dummy.position.set(s.x, s.y, s.z);
      this.dummy.rotation.set(0, (i % 3) * 0.4, 0); this.dummy.scale.setScalar(1);
      this.dummy.updateMatrix();
      bales.setMatrixAt(i, this.dummy.matrix);
      bales.setColorAt(i, new THREE.Color().setHSL(0.1 + (i % 4) * 0.015, 0.55, 0.55 + (i % 3) * 0.05));
    });
    bales.instanceMatrix.needsUpdate = true;
    if (bales.instanceColor) bales.instanceColor.needsUpdate = true;
    this.live.add(bales);
  }

  private buildCrowd() {
    const parts: THREE.BufferGeometry[] = [];
    part(parts, new THREE.BoxGeometry(0.42, 0.85, 0.26), 0x2b2f42, 0, 0.43, 0);
    part(parts, new THREE.BoxGeometry(0.52, 0.75, 0.3), 0xd81f2b, 0, 1.22, 0);
    part(parts, new THREE.SphereGeometry(0.19, 9, 7), 0xe8b88a, 0, 1.82, 0);
    part(parts, new THREE.CylinderGeometry(0.3, 0.3, 0.08, 10), 0xd8b04a, 0, 2.0, 0);
    for (const s of [-1, 1]) part(parts, new THREE.BoxGeometry(0.12, 0.7, 0.12), 0xd81f2b, s * 0.33, 1.22, 0);
    const geo = mergeGeometries(parts, false)!;
    this.crowd = new THREE.InstancedMesh(geo, mats.std({ vertexColors: true, roughness: 0.8 }), CROWDS);
    this.crowd.name = 'harvest-crowd'; this.crowd.frustumCulled = false;
    this.crowd.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    for (let i = 0; i < CROWDS; i++) {
      const c = new THREE.Color().setHSL((i * 0.6180339887) % 1, 0.6, 0.55);
      this.crowd.setColorAt(i, c);
      this.dummy.position.set(this.px[i], this.gy(this.px[i], this.pz[i]), this.pz[i]);
      this.dummy.rotation.set(0, this.phase[i], 0); this.dummy.scale.setScalar(1);
      this.dummy.updateMatrix();
      this.crowd.setMatrixAt(i, this.dummy.matrix);
    }
    this.crowd.instanceMatrix.needsUpdate = true;
    if (this.crowd.instanceColor) this.crowd.instanceColor.needsUpdate = true;
    this.live.add(this.crowd);
    this.folk = dressPeople(this.crowd, 'casual', { trial: true, owner: this.crowd });
  }

  // At rest only a HARVEST sign and one 2.5 m ring at the stall row; fairground, stalls and crowd live in this.live.
  private buildRest() {
    const gy = this.gy(FRONT.x, FRONT.z);
    props.add(this.root, 'sign', { x: FRONT.x, y: gy, z: FRONT.z - 2.8, rotY: 0, text: 'HARVEST', color: 0xd8b04a });
    this.frontRing = inst.add('ring', { x: FRONT.x, y: gy + 0.1, z: FRONT.z, scale: 2.5, color: 0xffd23e, owner: this.root });
  }
  busy() { return this.shiftIdx >= 0 || this.tossActive; }
  private startShift() {
    this.shiftIdx = 0; this.shiftLeft = 300; this.holdT = 0;
    this.game.bus.emit('toast', { big: 'HARVEST SHIFT', small: 'Load 6 crates in order - hold E at each for 2 s' });
  }
  private startToss() {
    if (this.game.player.cash < 10) { this.game.bus.emit('toast', { big: 'HAY TOSS', small: '10 dollars a round' }); return; }
    this.game.bus.emit('cash', { amount: -10, reason: 'hay-bale toss' });
    this.tossActive = true; this.tossHits = 0; this.tossThrows = 5; this.aim = 0; this.power = 0;
  }
  private doCider() {
    if (this.game.time < this.ciderCdUntil) return;
    if (this.game.player.cash < 5) { this.game.bus.emit('toast', { big: 'CIDER', small: '5 dollars a mug' }); return; }
    this.game.bus.emit('cash', { amount: -5, reason: 'festival cider' });
    this.game.player.health = Math.min(100, this.game.player.health + 20);
    this.game.bus.emit('toast', { big: 'FESTIVAL CIDER', small: 'Apple, foam and sunshine - +20 HP' });
    this.ciderCdUntil = this.game.time + 30;
  }

  private updateCrowd(dt: number) {
    const t = this.game.time;
    for (let i = 0; i < CROWDS; i++) {
      if (i >= 28) { // dancers in front of the stage
        const a = t * 0.55 + this.phase[i];
        const r = 2.6 + (i % 3) * 1.1;
        this.px[i] = STAGE.x + Math.cos(a) * r; this.pz[i] = STAGE.z + 3.6 + Math.sin(a) * 1.4;
        this.dummy.position.set(this.px[i], this.gy(this.px[i], this.pz[i]) + Math.abs(Math.sin(t * 4 + this.phase[i])) * 0.14, this.pz[i]);
        this.dummy.rotation.set(0, -a + Math.PI / 2, Math.sin(t * 4 + this.phase[i]) * 0.1);
      } else if (this.wait[i] > 0) {
        this.wait[i] -= dt;
        this.dummy.position.set(this.px[i], this.gy(this.px[i], this.pz[i]) + Math.sin(t * 2 + this.phase[i]) * 0.02, this.pz[i]);
        this.dummy.rotation.set(0, this.phase[i], 0);
        if (this.wait[i] <= 0) {
          const s = STALLS[(i + ((t * 2 | 0) % 8)) % 8];
          this.tx[i] = s.x + ((i % 5) - 2) * 1.6; this.tz[i] = s.z + (i % 2 ? 2.2 : -2.2);
        }
      } else {
        const dx = this.tx[i] - this.px[i], dz = this.tz[i] - this.pz[i], d = Math.hypot(dx, dz);
        if (d < 0.5) { this.wait[i] = 2 + ((i * 53) % 40) / 10; }
        else {
          const sp = 1.1 + (i % 4) * 0.15;
          this.px[i] += (dx / d) * sp * dt; this.pz[i] += (dz / d) * sp * dt;
          this.dummy.rotation.set(Math.abs(Math.sin(t * 6 + this.phase[i])) * 0.06, Math.atan2(dx, dz), 0);
          this.dummy.position.set(this.px[i], this.gy(this.px[i], this.pz[i]) + Math.abs(Math.sin(t * 6 + this.phase[i])) * 0.05, this.pz[i]);
        }
      }
      this.dummy.scale.setScalar(1); this.dummy.updateMatrix();
      this.crowd.setMatrixAt(i, this.dummy.matrix);
    }
    this.crowd.instanceMatrix.needsUpdate = true;
  }

  private endShift(fail: boolean) {
    if (!fail && this.shiftIdx >= 0) {
      const pay = 120 + Math.floor(Math.random() * 131);
      this.game.bus.emit('cash', { amount: pay, reason: 'harvest shift' });
      this.game.bus.emit('toast', { big: 'HARVEST DONE!', small: `All 6 crates loaded - +${pay} dollars` });
    } else if (fail) this.game.bus.emit('toast', { big: 'SHIFT FAILED', small: 'Time ran out before the last crate' });
    this.shiftIdx = -1; this.holdT = 0;
  }

  private throwBale() {
    this.tossThrows--;
    const dist = 6 + this.power * 11;
    const from = new THREE.Vector3(PYR.x, this.gy(PYR.x, PYR.z) + 1.2, PYR.z);
    const to = new THREE.Vector3(PYR.x + Math.sin(this.aim) * dist, this.gy(PYR.x + Math.sin(this.aim) * dist, PYR.z + Math.cos(this.aim) * dist) + 0.55,
      PYR.z + Math.cos(this.aim) * dist);
    this.flightFrom.copy(from); this.flightTo.copy(to); this.flight = 0.001;
    this.tossBale.visible = true;
  }

  update(dt: number) {
    if (dt <= 0) return;
    const hour = this.game.gfx.timeOfDay;
    const open = hour >= 10 && hour < 20;
    const p = this.game.player.position;
    const near = Math.hypot(p.x - CX, p.z - CZ) < 600;
    this.visible = near;
    this.root.visible = near;
    if (!near) { this.hint.style.opacity = '0'; this.shiftIdx = -1; this.tossActive = false; this.tossBale.visible = false; this.ring.visible = false; return; }
    const running = this.shiftIdx >= 0 || this.tossActive;
    this.live.visible = running && open;
    if (!open) {
      this.hint.style.opacity = '0';
      if (running) { this.shiftIdx = -1; this.tossActive = false; this.tossBale.visible = false; this.ring.visible = false; }
      return;
    }
    if (!running) {
      this.ring.visible = false;
      if (!this.game.player.vehicle && Math.hypot(p.x - FRONT.x, p.z - FRONT.z) < 4.5) {
        const y = this.gy(FRONT.x, FRONT.z) + 1;
        (this.game as any).interact?.offer({ id: 'harvest-front-shift', x: FRONT.x, y, z: FRONT.z, r: 4.5, priority: 3, label: 'Harvest shift · 6 crates, 5 minutes', act: () => this.startShift() });
        (this.game as any).interact?.offer({ id: 'harvest-front-toss', x: FRONT.x, y, z: FRONT.z, r: 4.5, priority: 2, label: 'Hay-bale toss · 10 dollars', act: () => this.startToss() });
        (this.game as any).interact?.offer({ id: 'harvest-front-cider', x: FRONT.x, y, z: FRONT.z, r: 4.5, priority: 1, label: 'Festival cider · 5 dollars (+20 HP)', act: () => this.doCider() });
        if (this.hint.textContent !== 'E - Harvest shift · 6 crates') this.hint.textContent = 'E - Harvest shift · 6 crates';
        this.hint.style.opacity = '1';
      } else { if (this.hint.textContent !== '') this.hint.textContent = ''; this.hint.style.opacity = '0'; }
      return;
    }
    this.updateCrowd(dt);
    // flying bale
    if (this.flight > 0) {
      this.flight += dt / 0.9;
      if (this.flight >= 1) {
        this.flight = -1; this.tossBale.visible = false;
        if (Math.hypot(this.flightTo.x - RINGT.x, this.flightTo.z - RINGT.z) < 1.3) {
          this.tossHits++;
          this.game.bus.emit('toast', { big: 'BALE IN THE RING!', small: `${this.tossHits} of 3 - throws left ${this.tossThrows}` });
          if (this.tossHits >= 3) {
            const pay = 100 + Math.floor(Math.random() * 101);
            this.game.bus.emit('cash', { amount: pay, reason: 'hay-bale toss' });
            this.game.bus.emit('toast', { big: 'TOSS CHAMPION!', small: `Three bales in the ring - +${pay} dollars` });
            this.tossActive = false;
          }
        } else this.game.bus.emit('toast', { big: 'MISS', small: 'The bale lands in the straw - aim with A/D, charge with E' });
        if (this.tossActive && this.tossThrows <= 0) {
          this.game.bus.emit('toast', { big: 'OUT OF BALES', small: `${this.tossHits} in the ring - 3 needed for the prize` });
          this.tossActive = false;
        }
      } else {
        this.tossBale.position.lerpVectors(this.flightFrom, this.flightTo, this.flight);
        this.tossBale.position.y = this.flightFrom.y + (this.flightTo.y - this.flightFrom.y) * this.flight + Math.sin(this.flight * Math.PI) * 4.5;
        this.tossBale.rotation.y += dt * 9;
      }
    }
    if (this.ring.visible) this.ring.scale.setScalar(1 + Math.sin(this.game.time * 5) * 0.1);
    let text = '';
    if (!this.game.player.vehicle) {
      if (this.shiftIdx >= 0) {
        this.shiftLeft -= dt;
        const c = CRATES[this.shiftIdx];
        this.game.frameBlips.push({ x: c.x, z: c.z, color: '#ffd23e' });
        this.ring.visible = true;
        this.ring.position.set(c.x, this.gy(c.x, c.z) + 0.15, c.z);
        if (this.shiftLeft <= 0) this.endShift(true);
        else if (Math.hypot(p.x - c.x, p.z - c.z) < 2.6) {
          text = `HOLD E - LOADING CRATE ${this.shiftIdx + 1} / 6 - ${this.holdT.toFixed(1)} / 2.0 s - ${Math.ceil(this.shiftLeft)} s left`;
          if (this.game.input.down('KeyE')) {
            this.holdT += dt;
            if (this.holdT >= 2) {
              this.holdT = 0; this.shiftIdx++;
              this.game.bus.emit('toast', { big: 'CRATE LOADED', small: this.shiftIdx < 6 ? `Next crate ${this.shiftIdx + 1} of 6` : 'Last crate!' });
              if (this.shiftIdx >= 6) this.endShift(false);
            }
          } else this.holdT = Math.max(0, this.holdT - dt * 2);
        } else { this.holdT = 0; text = `HARVEST SHIFT - crate ${this.shiftIdx + 1} of 6 - ${Math.ceil(this.shiftLeft)} s left`; }
      } else if (this.tossActive) {
        this.ring.visible = true;
        this.ring.position.set(RINGT.x, this.gy(RINGT.x, RINGT.z) + 0.15, RINGT.z);
        this.game.frameBlips.push({ x: RINGT.x, z: RINGT.z, color: '#ffd23e' });
        if (this.flight <= 0) {
          if (this.game.input.down('KeyA')) this.aim += 1.8 * dt;
          if (this.game.input.down('KeyD')) this.aim -= 1.8 * dt;
          if (this.game.input.down('KeyE')) {
            this.power += this.chargeDir * dt * 1.4;
            if (this.power >= 1) { this.power = 1; this.chargeDir = -1; }
            if (this.power <= 0) { this.power = 0; this.chargeDir = 1; }
            this.wasCharging = true;
          } else if (this.wasCharging) { this.wasCharging = false; this.throwBale(); this.power = 0; this.chargeDir = 1; }
          text = `HAY TOSS - hits ${this.tossHits} / 3 - throws ${this.tossThrows} - aim ${Math.round(THREE.MathUtils.radToDeg(this.aim))} deg - power ${Math.round(this.power * 100)}% - A/D aim, HOLD E`;
        } else text = 'HAY TOSS - bale away!';
      }
    } else this.ring.visible = false;
    if (this.hint.textContent !== text) this.hint.textContent = text;
    this.hint.style.opacity = text ? '1' : '0';
  }

  dispose() {
    this.shiftIdx = -1; this.tossActive = false; this.flight = -1;
    this.hint.remove();
    this.frontRing?.remove();
    this.folk?.dispose?.();
    this.game.gfx.scene.remove(this.root);
    this.root.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    delete (this.game as any).harvestFest;
  }
}

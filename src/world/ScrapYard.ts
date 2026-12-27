/**
 * S212 - Rust Docks Salvage Yard: 54 x 48 m fenced yard at (-451, 287), gate north.
 * 12 wreck props on crush blocks, a 40 m magnet crane, weighbridge, walk-in parts hut,
 * smelter shed and scrap pile. Three jobs: strip 6 wrecks at the workbench (A/D part pick,
 * hold E), run the magnet crane (A/D slew, hold E to drop), weigh in at the scale.
 * Procedural kit only - every piece has a procedural fallback, no external assets needed.
 */
import { mats } from '../render/Mats';
import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import type { Game, System } from '../core/Game';
import { DressKit, sharedDressMaterial } from './DressKit';
import { canvasTex } from './Materials';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = -451, CZ = 287, HW = 27, HD = 24, FY = 0.18;
const HUT = { x: CX, z: CZ - 4 }; // 16 x 10, door north face z = HUT.z - 5
const BENCH = { x: CX - 4, z: HUT.z - 2 };
const SCALE = { x: CX + 5.5, z: HUT.z - 2 };
const CRANE = { x: CX - 19, z: CZ - 14 };
const CRUSH = { x: CX + 20, z: CZ + 16 };
const FENCE_LINE = { x: CX + 25, z: CZ + 20 };
const WRECK_COLS = [0x7a3a2a, 0x3a5a7a, 0x8a8a6a, 0x5a4a6a, 0x9a7a3a, 0x4a6a5a, 0x6a6a6a, 0x7a5a3a, 0x3f5a4a, 0x8a4a4a, 0x555f6a, 0x6a7a4a];
const PARTS = ['engine', 'wheels', 'doors'] as const;

function mulberry(seed: number) {
  let a = seed >>> 0;
  return () => { a |= 0; a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
interface Person { model: CharacterModel; posts: { x: number; z: number }[]; phase: number; home: number; }

export class ScrapYard implements System {
  private root = new THREE.Group();
  private wreckBodies!: THREE.InstancedMesh;
  private wreckCabs!: THREE.InstancedMesh;
  private pile!: THREE.InstancedMesh;
  private craneJib = new THREE.Group();
  private craneTrolley = new THREE.Group();
  private magnet = new THREE.Mesh(new THREE.CylinderGeometry(1.1, 1.3, 0.5, 12), mats.std({ color: 0xd8b020, roughness: 0.5, metalness: 0.6 }));
  private loadMesh = new THREE.Group();
  private beaconMat = mats.unique({ color: 0xff3030, emissive: 0xff2020, emissiveIntensity: 2 });
  private people: Person[] = [];
  private wreckSpots: { x: number; z: number; yaw: number }[] = [];
  private strippingTargets: number[] = [];
  private magnetTargets: number[] = [];
  private hint = document.createElement('div');
  private panel = document.createElement('div');
  private pTitle = document.createElement('div');
  private pBody = document.createElement('div');
  private pBar = document.createElement('div');
  private pFill = document.createElement('div');
  private mode: 'none' | 'strip' | 'magnet' = 'none';
  private t = 0; private idx = 0; private hold = 0; private partSel = 0;
  private slew = 0; private magnetPhase = 0; private magnetT = 0;
  private pay = 0; private loads = 0; private stripped = 0;
  private visible = true; private lastBody = '';
  private staticDummy = new THREE.Object3D();

  constructor(private game: Game) {
    (game as any).scrapYard = this;
    this.root.name = 'scrap-yard';
    game.gfx.scene.add(this.root);
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffe9b0;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    this.panel.style.cssText = 'position:fixed;left:50%;bottom:132px;transform:translateX(-50%);width:460px;background:rgba(14,12,10,.92);border:1px solid #d8b020;border-radius:10px;padding:12px 16px;color:#ffe9d0;font-family:Rajdhani,sans-serif;z-index:35;display:none;box-shadow:0 0 26px rgba(216,176,32,.3)';
    this.pTitle.style.cssText = 'font-size:22px;font-weight:800;letter-spacing:2px;color:#ffd76a;text-align:center';
    this.pBody.style.cssText = 'font-size:16px;text-align:center;margin-top:4px;min-height:22px';
    this.pBar.style.cssText = 'position:relative;height:14px;margin-top:10px;background:#2a2018;border:1px solid #d8b020;border-radius:7px;overflow:hidden';
    this.pFill.style.cssText = 'height:100%;width:0%;background:linear-gradient(90deg,#d8b020,#ffd76a)';
    this.pBar.append(this.pFill);
    this.panel.append(this.pTitle, this.pBody, this.pBar);
    (document.getElementById('ui') ?? document.body).appendChild(this.panel);
    this.layoutWrecks();
    this.buildYard();
    this.buildWrecks();
    this.buildCrane();
    this.buildPeople();
  }

  debug() {
    const p = this.game.player.position;
    return { active: this.mode !== 'none', visible: this.visible, wrecks: this.wreckSpots.length,
      stripping: this.mode === 'strip' ? this.idx + 1 : 0, mode: this.mode, loads: this.loads,
      stripped: this.stripped, playerDist: +Math.hypot(p.x - CX, p.z - CZ).toFixed(1),
      tod: +this.game.gfx.timeOfDay.toFixed(2) };
  }

  private solid(x: number, y: number, z: number, hx: number, hy: number, hz: number) {
    this.game.world.createCollider(RAPIER.ColliderDesc.cuboid(hx, hy, hz).setTranslation(x, y + hy, z).setFriction(0.9));
  }
  private setHint(text: string) { if (this.hint.textContent !== text) this.hint.textContent = text; this.hint.style.opacity = text ? '1' : '0'; }
  private showPanel(title: string, body: string) {
    this.pTitle.textContent = title;
    if (body !== this.lastBody) { this.pBody.textContent = body; this.lastBody = body; }
    this.panel.style.display = 'block';
  }
  private hidePanel() { this.panel.style.display = 'none'; this.lastBody = ''; }

  private layoutWrecks() {
    const rng = mulberry(212);
    const rows = [CZ - 14, CZ - 6, CZ + 4, CZ + 12];
    for (let r = 0; r < 4; r++) for (let c = 0; c < 3; c++) {
      const x = CX - 12 + c * 11 + (rng() - 0.5) * 2;
      const z = rows[r] + (rng() - 0.5) * 2;
      if (Math.hypot(x - HUT.x, z - HUT.z) < 11) continue;
      if (Math.hypot(x - CRANE.x, z - CRANE.z) < 5) continue;
      this.wreckSpots.push({ x, z, yaw: (c % 2 ? 0 : Math.PI / 2) + (rng() - 0.5) * 0.2 });
    }
    while (this.wreckSpots.length < 12) this.wreckSpots.push({ x: CX - 20 + this.wreckSpots.length * 3.4, z: CZ + 20, yaw: 0 });
    this.wreckSpots.length = 12;
    this.strippingTargets = [0, 3, 5, 7, 9, 11];
    this.magnetTargets = [1, 4, 8, 10];
  }

  private buildYard() {
    const k = new DressKit(256);
    k.box(CX, 0, CZ, HW * 2, 0.2, HD * 2, 0x6a665e); // oil-stained slab
    for (let i = 0; i < 14; i++) k.boxC(CX - 24 + (i % 7) * 8, 0.24, CZ - 18 + Math.floor(i / 7) * 36, 3, 0.02, 2.4, 0x3a3833, 0, 0, 0, 0.5);
    // fence, gate gap north at x CX +- 4.5
    for (let x = CX - HW; x <= CX + HW; x += 4) {
      if (Math.abs(x - CX) < 5) continue;
      k.box(x, 0.18, CZ - HD, 0.25, 3, 0.25, 0x5a6068);
      k.box(x, 0.18, CZ + HD, 0.25, 3, 0.25, 0x5a6068);
    }
    for (let z = CZ - HD; z <= CZ + HD; z += 4) { k.box(CX - HW, 0.18, z, 0.25, 3, 0.25, 0x5a6068); k.box(CX + HW, 0.18, z, 0.25, 3, 0.25, 0x5a6068); }
    k.box(CX - HW + 14, 0.18, CZ - HD, 28, 0.12, 0.1, 0x5a6068); k.box(CX + HW - 14, 0.18, CZ - HD, 28, 0.12, 0.1, 0x5a6068);
    k.box(CX - HW + 14, 0.18 + 2.2, CZ - HD, 28, 0.12, 0.1, 0x5a6068); k.box(CX + HW - 14, 0.18 + 2.2, CZ - HD, 28, 0.12, 0.1, 0x5a6068);
    k.box(CX - HW + 14, 0.18, CZ + HD, 28, 0.12, 0.1, 0x5a6068); k.box(CX + HW - 14, 0.18, CZ + HD, 28, 0.12, 0.1, 0x5a6068);
    k.box(CX - HW + 14, 0.18 + 2.2, CZ + HD, 28, 0.12, 0.1, 0x5a6068); k.box(CX + HW - 14, 0.18 + 2.2, CZ + HD, 28, 0.12, 0.1, 0x5a6068);
    this.solid(CX - HW, 0.18, CZ, 0.2, 1.5, HD); this.solid(CX + HW, 0.18, CZ, 0.2, 1.5, HD);
    this.solid(CX - 15.5, 0.18, CZ - HD, 11.5, 1.5, 0.2); this.solid(CX + 15.5, 0.18, CZ - HD, 11.5, 1.5, 0.2);
    this.solid(CX, 0.18, CZ + HD, HW, 1.5, 0.2);
    k.box(CX - 4.5, 0.18, CZ - HD, 0.5, 4.2, 0.5, 0xd8b020); k.box(CX + 4.5, 0.18, CZ - HD, 0.5, 4.2, 0.5, 0xd8b020);
    k.box(CX, 0.18 + 3.9, CZ - HD, 9.6, 0.2, 0.2, 0x2a2c30);
    // parts hut 16 x 10, door on north face
    const hz = HUT.z, hx = HUT.x;
    k.box(hx, 0.18, hz - 5, 16, 3.2, 0.3, 0x8a6a4a); k.box(hx, 0.18, hz + 5, 16, 3.2, 0.3, 0x8a6a4a);
    k.box(hx - 8, 0.18, hz, 0.3, 3.2, 10, 0x8a6a4a); k.box(hx + 8, 0.18, hz, 0.3, 3.2, 10, 0x8a6a4a);
    k.box(hx - 4.4, 0.18, hz - 5, 7.2, 3.2, 0.3, 0x8a6a4a); k.box(hx + 4.4, 0.18, hz - 5, 7.2, 3.2, 0.3, 0x8a6a4a);
    k.box(hx, 0.18 + 2.3, hz - 5, 1.3, 0.9, 0.3, 0x8a6a4a); // lintel over door
    k.box(hx, 0.18 + 3.2, hz, 16.6, 0.25, 10.6, 0x5a4a38); // roof
    k.boxC(hx, 0.18 + 1.9, hz - 5.2, 3.4, 1.1, 0.1, 0x9ad8e8, 0, 0, 0, 1.0); // hut window glow
    k.boxC(hx - 4.4, 0.18 + 1.9, hz + 5.2, 4.2, 1.1, 0.1, 0x9ad8e8, 0, 0, 0, 0.8);
    k.lump(hx, 0.18 + 3.6, hz - 5.3, 0.3, 0.3, 0.3, 0xfff0c8, 0, 1.8);
    this.solid(hx - 4.4, 0.18, hz - 5, 3.6, 1.6, 0.15); this.solid(hx + 4.4, 0.18, hz - 5, 3.6, 1.6, 0.15);
    this.solid(hx, 0.18, hz + 5, 8, 1.6, 0.15); this.solid(hx - 8, 0.18, hz, 0.15, 1.6, 5); this.solid(hx + 8, 0.18, hz, 0.15, 1.6, 5);
    // workbench + scale inside hut
    k.box(BENCH.x, 0.18, BENCH.z, 3.2, 1.0, 1.2, 0x6a4a2e); k.box(BENCH.x, 0.18 + 1.0, BENCH.z, 3.4, 0.12, 1.4, 0x9aa0a6);
    for (let i = 0; i < 5; i++) k.boxC(BENCH.x - 1.2 + i * 0.6, 0.18 + 1.2, BENCH.z, 0.4, 0.25, 0.5, i % 2 ? 0xc23b2a : 0xd8b020);
    k.box(SCALE.x, 0.18, SCALE.z, 1.6, 1.1, 1.2, 0x8a8a8a); k.lump(SCALE.x, 0.18 + 1.35, SCALE.z, 0.5, 0.25, 0.5, 0xd8b020, 0, 1.2);
    k.box(hx - 6, 0.18, hz + 3.4, 2.2, 2.2, 1.0, 0x5a6068); // parts shelves
    k.box(hx + 6, 0.18, hz + 3.4, 2.2, 2.4, 1.0, 0x5a6068); // locked cage
    k.box(hx + 6, 0.18 + 2.4, hz + 3.4, 2.4, 0.15, 1.2, 0xd8b020);
    this.solid(BENCH.x, 0.18, BENCH.z, 1.6, 0.5, 0.6); this.solid(SCALE.x, 0.18, SCALE.z, 0.8, 0.5, 0.6);
    this.solid(hx - 6, 0.18, hz + 3.4, 1.1, 1.1, 0.5); this.solid(hx + 6, 0.18, hz + 3.4, 1.1, 1.2, 0.5);
    // smelter shed east
    k.box(CX + 21, 0.18, CZ - 8, 8, 3.4, 7, 0x6a5a44); k.box(CX + 21, 0.18 + 3.4, CZ - 8, 8.6, 0.25, 7.6, 0x8a4a30);
    k.lump(CX + 21, 0.18 + 3.7, CZ - 8, 0.35, 0.35, 0.35, 0xff7030, 0, 1.6);
    this.solid(CX + 21, 0.18, CZ - 8, 4, 1.7, 3.5);
    // weighbridge + crush line + lamps
    k.box(CX + 12, 0.22, CZ + 8, 3.2, 0.1, 8, 0x4a4c4e);
    for (const [dx, dz, w, d] of [[0, -4.2, 8.6, 0.3], [0, 4.2, 8.6, 0.3], [-4.2, 0, 0.3, 8.6], [4.2, 0, 0.3, 8.6]] as const)
      k.boxC(CRUSH.x + dx, 0.26, CRUSH.z + dz, w, 0.04, d, 0x3cdc5a, 0, 0, 0, 1.4);
    for (const [lx, lz] of [[CX - 24, CZ - 20], [CX + 12, CZ - 20], [CX - 24, CZ + 20], [CX + 12, CZ + 20]] as const) {
      k.prism(lx, 0.18, lz, 0.12, 6, 0x5a6068, 6); k.lump(lx, 0.18 + 6.1, lz, 0.35, 0.25, 0.35, 0xfff0c8, 0, 1.8);
      this.solid(lx, 0.18, lz, 0.2, 3, 0.2);
    }
    k.flush(this.root, 'scrap-yard-kit', sharedDressMaterial(), 520, true);
    const tex = canvasTex(512, 64, (g) => {
      g.fillStyle = '#14100a'; g.fillRect(0, 0, 512, 64);
      g.font = 'bold 36px Rajdhani, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.shadowColor = '#d8b020'; g.shadowBlur = 12; g.fillStyle = '#ffe9b0'; g.fillText('RUST DOCKS SALVAGE', 256, 34);
    });
    const sign = new THREE.Mesh(new THREE.PlaneGeometry(12, 1.5),
      new THREE.MeshStandardMaterial({ map: tex, emissiveMap: tex, emissive: 0xffffff, emissiveIntensity: 1.1, roughness: 0.4 }));
    sign.position.set(CX, 5.6, CZ - HD - 0.35); sign.name = 'scrap-yard-sign'; this.root.add(sign);
  }

  private buildWrecks() {
    const bodyGeo = new THREE.BoxGeometry(4.2, 0.7, 1.8);
    const cabGeo = new THREE.BoxGeometry(2.0, 0.6, 1.6);
    this.wreckBodies = new THREE.InstancedMesh(bodyGeo, mats.std({ roughness: 0.7, metalness: 0.4 }), 12);
    this.wreckCabs = new THREE.InstancedMesh(cabGeo, mats.std({ color: 0x2a3038, roughness: 0.4, metalness: 0.2 }), 12);
    this.wreckBodies.name = 'scrap-yard-wrecks'; this.wreckCabs.name = 'scrap-yard-wreck-cabs';
    this.wreckBodies.frustumCulled = false; this.wreckCabs.frustumCulled = false;
    const col = new THREE.Color();
    this.wreckSpots.forEach((w, i) => {
      this.staticDummy.position.set(w.x, 0.55, w.z); this.staticDummy.rotation.set(0, w.yaw, (i % 3 - 1) * 0.04); this.staticDummy.updateMatrix();
      this.wreckBodies.setMatrixAt(i, this.staticDummy.matrix);
      this.wreckBodies.setColorAt(i, col.setHex(WRECK_COLS[i % WRECK_COLS.length]));
      this.staticDummy.position.y = 1.1; this.staticDummy.updateMatrix();
      this.wreckCabs.setMatrixAt(i, this.staticDummy.matrix);
      this.solid(w.x, 0.18, w.z, 2.1, 0.5, 0.9);
    });
    this.wreckBodies.instanceMatrix.needsUpdate = true; this.wreckCabs.instanceMatrix.needsUpdate = true;
    if (this.wreckBodies.instanceColor) this.wreckBodies.instanceColor.needsUpdate = true;
    this.root.add(this.wreckBodies, this.wreckCabs);
    // scrap pile: instanced lumps west side
    this.pile = new THREE.InstancedMesh(new THREE.IcosahedronGeometry(0.7, 0), mats.std({ roughness: 0.8, metalness: 0.3 }), 80);
    this.pile.name = 'scrap-yard-pile'; this.pile.frustumCulled = false;
    const rng = mulberry(77);
    for (let i = 0; i < 80; i++) {
      this.staticDummy.position.set(CX - 22 + rng() * 10, 0.5 + rng() * 1.6, CZ + 14 + rng() * 8);
      this.staticDummy.rotation.set(rng() * 3, rng() * 3, 0); this.staticDummy.scale.setScalar(0.6 + rng() * 0.9);
      this.staticDummy.updateMatrix(); this.pile.setMatrixAt(i, this.staticDummy.matrix);
      this.pile.setColorAt(i, col.setHex(rng() > 0.5 ? 0x6a6a6e : 0x8a7a5a));
    }
    this.staticDummy.scale.setScalar(1);
    this.pile.instanceMatrix.needsUpdate = true;
    if (this.pile.instanceColor) this.pile.instanceColor.needsUpdate = true;
    this.root.add(this.pile);
    // dedicated lifted-wreck group for the magnet run
    const lb = new THREE.Mesh(new THREE.BoxGeometry(4.2, 0.7, 1.8), mats.std({ color: 0x9a7a3a, roughness: 0.7, metalness: 0.4 }));
    const lc = new THREE.Mesh(new THREE.BoxGeometry(2.0, 0.6, 1.6), mats.std({ color: 0x2a3038, roughness: 0.4 }));
    lc.position.y = 0.65; lb.castShadow = true; this.loadMesh.add(lb, lc);
    this.loadMesh.visible = false; this.loadMesh.name = 'scrap-yard-load'; this.root.add(this.loadMesh);
  }

  private buildCrane() {
    const mat = mats.std({ color: 0xc97a1a, roughness: 0.55, metalness: 0.4 });
    const dark = mats.std({ color: 0x2a2c30, roughness: 0.6, metalness: 0.4 });
    const g = new THREE.Group(); g.position.set(CRANE.x, 0.18, CRANE.z); g.name = 'scrap-yard-crane'; this.root.add(g);
    for (const [sx, sz] of [[-2, -2], [2, -2], [-2, 2], [2, 2]] as const) {
      const leg = new THREE.Mesh(new THREE.BoxGeometry(0.8, 40, 0.8), mat); leg.position.set(sx, 20, sz); leg.castShadow = true; g.add(leg);
    }
    const cab = new THREE.Mesh(new THREE.BoxGeometry(3, 2.4, 3), dark); cab.position.set(0, 38.5, 0); g.add(cab);
    const glass = new THREE.Mesh(new THREE.BoxGeometry(2.8, 1, 3.1),
      mats.std({ color: 0x9ad8e8, emissive: 0x9ad8e8, emissiveIntensity: 0.6, roughness: 0.2 }));
    glass.position.set(0, 39.2, 0); g.add(glass);
    const beacon = new THREE.Mesh(new THREE.SphereGeometry(0.35, 10, 8), this.beaconMat);
    beacon.position.set(0, 41, 0); g.add(beacon);
    this.craneJib = new THREE.Group(); this.craneJib.position.set(0, 40, 0); g.add(this.craneJib);
    const jib = new THREE.Mesh(new THREE.BoxGeometry(30, 1, 1.2), mat); jib.position.x = 6; jib.castShadow = true; this.craneJib.add(jib);
    const counter = new THREE.Mesh(new THREE.BoxGeometry(4, 2.2, 2.4), dark); counter.position.x = -5; this.craneJib.add(counter);
    this.craneTrolley = new THREE.Group(); this.craneTrolley.position.set(8, -0.6, 0); this.craneJib.add(this.craneTrolley);
    const tBox = new THREE.Mesh(new THREE.BoxGeometry(1.8, 1, 2), dark); this.craneTrolley.add(tBox);
    const cable = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.05, 14, 5), dark); cable.position.y = -7.5; this.craneTrolley.add(cable);
    this.magnet.position.y = -14.6; this.craneTrolley.add(this.magnet);
    this.solid(CRANE.x, 0.18, CRANE.z, 3, 1.5, 3);
  }

  private buildPeople() {
    const mk = (posts: { x: number; z: number }[], female: boolean, seed: number) => {
      const m = new CharacterModel(MODELS.man);
      m.applyLook(randomLook('worker', female, () => 0.1 + seed * 0.07));
      m.object.position.set(posts[0].x, FY, posts[0].z);
      m.whenReady.then(() => m.play('walk', 0)).catch(() => {});
      this.root.add(m.object);
      this.people.push({ model: m, posts, phase: seed * 1.7, home: 0 });
    };
    mk([{ x: CX - 14, z: CZ - 10 }, { x: CX - 6, z: CZ - 4 }, { x: CX + 4, z: CZ - 12 }], false, 1);
    mk([{ x: CX - 20, z: CZ + 10 }, { x: CX - 12, z: CZ + 14 }, { x: CX - 8, z: CZ + 8 }], true, 2);
    mk([{ x: CX + 16, z: CZ - 4 }, { x: CX + 20, z: CZ + 6 }, { x: CX + 12, z: CZ + 10 }], false, 3);
    mk([{ x: CX - 2, z: CZ + 2 }, { x: CX + 6, z: CZ + 2 }, { x: CX - 4, z: CZ + 8 }], true, 4);
    for (let i = 0; i < 6; i++) mk([{ x: CX - 3 + i * 1.3, z: CZ - HD + 2 }, { x: CX - 6 + i * 2, z: CZ - HD + 4 }], i % 2 === 1, 10 + i);
  }

  private startStrip() {
    this.mode = 'strip'; this.t = 0; this.idx = 0; this.hold = 0; this.partSel = 0;
    this.pay = 150 + Math.floor(Math.random() * 151);
    this.showPanel('STRIPPING SHIFT', `Wreck 1 of 6 - A/D pick a part, hold E to strip it`);
    this.setHint('');
  }
  private endStrip(ok: boolean) {
    this.mode = 'none'; this.hidePanel();
    if (ok) {
      this.stripped += 6;
      this.game.bus.emit('cash', { amount: this.pay, reason: 'scrapyard stripping shift' });
      this.game.bus.emit('toast', { big: 'SHIFT DONE!', small: `6 wrecks stripped - +${this.pay} dollars` });
    } else {
      this.game.bus.emit('toast', { big: 'SHIFT ENDED', small: 'The foreman shakes his head - no pay' });
    }
  }
  private startMagnet() {
    this.mode = 'magnet'; this.t = 0; this.idx = 0; this.slew = 0; this.magnetPhase = 0; this.magnetT = 0;
    this.loadMesh.visible = true;
    this.showPanel('MAGNET RUN', 'A/D slew - hold E to lift, then drop on the crush line');
    this.setHint('');
  }
  private endMagnet(ok: boolean) {
    this.mode = 'none'; this.hidePanel(); this.loadMesh.visible = false;
    if (ok) this.game.bus.emit('toast', { big: 'MAGNET RUN DONE!', small: `All 4 wrecks crushed - ${this.loads} loads banked` });
    else this.game.bus.emit('toast', { big: 'MAGNET RUN ENDED', small: 'Time ran out - the crane parks up' });
  }

  update(dt: number) {
    if (dt <= 0) return;
    const p = this.game.player.position;
    const dist = Math.hypot(p.x - CX, p.z - CZ);
    const hour = this.game.gfx.timeOfDay;
    const open = hour >= 7 && hour < 19;
    this.beaconMat.emissiveIntensity = (hour >= 19 || hour < 7) ? 1.5 + Math.sin(this.game.time * 6) * 1.2 : 0.4;

    if (this.mode === 'strip') {
      this.t += dt;
      const target = this.strippingTargets[this.idx];
      const want = PARTS[(target * 7 + 1) % 3];
      if (this.game.input.pressed('KeyA')) this.partSel = (this.partSel + 2) % 3;
      if (this.game.input.pressed('KeyD')) this.partSel = (this.partSel + 1) % 3;
      if (this.game.input.down('KeyE')) this.hold += dt; else this.hold = 0;
      if (this.hold >= 2) {
        this.hold = 0;
        if (PARTS[this.partSel] === want) {
          this.idx++;
          if (this.idx >= 6) { this.endStrip(true); return; }
        } else {
          this.game.bus.emit('toast', { big: 'WRONG PART', small: `That wreck needs its ${want} - try again` });
          this.game.shake += 0.01;
        }
      }
      this.showPanel('STRIPPING SHIFT', `Wreck ${this.idx + 1} of 6 - ${PARTS[this.partSel].toUpperCase()} (A/D) - hold E to strip - ${Math.max(0, 300 - this.t).toFixed(0)} s left`);
      this.pFill.style.width = `${(this.hold / 2 * 100).toFixed(1)}%`;
      if (this.t >= 300) this.endStrip(false);
      return;
    }
    if (this.mode === 'magnet') {
      this.t += dt;
      if (this.game.input.down('KeyA')) this.slew = Math.max(-1.4, this.slew - dt * 1.2);
      if (this.game.input.down('KeyD')) this.slew = Math.min(1.4, this.slew + dt * 1.2);
      this.craneJib.rotation.y = this.slew;
      this.magnetT += dt;
      if (this.game.input.down('KeyE') && this.magnetPhase === 0 && this.magnetT > 0.6) { this.magnetPhase = 1; this.magnetT = 0; }
      if (this.magnetPhase === 1) {
        this.magnetT += dt;
        const lift = Math.min(1, this.magnetT / 1.2);
        this.loadMesh.position.set(CRANE.x + Math.sin(this.slew) * 16, 6 + lift * 6, CRANE.z + Math.cos(this.slew) * 16);
        if (this.magnetT >= 1.2) this.magnetPhase = 2;
      }
      if (this.magnetPhase === 2) {
        this.magnetT += dt;
        const k = Math.min(1, this.magnetT / 1.2);
        this.loadMesh.position.y = 12 - k * 11.5;
        if (this.magnetT >= 1.2) {
          const targetAngle = [0.9, 0.4, -0.5, 0.1][this.idx];
          if (Math.abs(this.slew - targetAngle) < 0.25) {
            const pay = 40 + Math.floor(Math.random() * 51); this.loads++;
            this.game.bus.emit('cash', { amount: pay, reason: 'scrapyard magnet drop' });
            this.game.bus.emit('toast', { big: 'CLEAN DROP!', small: `Wreck crushed - +${pay} dollars` });
          } else if (Math.abs(this.slew + 1.1) < 0.25) {
            this.game.bus.emit('cash', { amount: -25, reason: 'scrapyard fence drop' });
            this.game.bus.emit('toast', { big: 'DROPPED ON THE FENCE', small: 'Repair bill: -25 dollars' });
            this.game.shake += 0.02;
          } else {
            this.game.bus.emit('toast', { big: 'DROPPED AWAY FROM THE LINE', small: 'No pay for that one' });
          }
          this.idx++; this.magnetPhase = 0; this.magnetT = 0;
          if (this.idx >= 4) { this.endMagnet(true); return; }
          this.loadMesh.visible = false;
        }
      }
      if (this.magnetPhase === 0) this.loadMesh.visible = false;
      const targetAngle = [0.9, 0.4, -0.5, 0.1][this.idx];
      this.showPanel('MAGNET RUN', `Wreck ${this.idx + 1} of 4 - slew ${Math.round(THREE.MathUtils.radToDeg(this.slew))} deg, target ${Math.round(THREE.MathUtils.radToDeg(targetAngle))} deg (green within 14 deg) - ${this.magnetPhase === 1 ? 'LIFTING' : this.magnetPhase === 2 ? 'DROPPING' : 'hold E to lift'} - ${Math.max(0, 180 - this.t).toFixed(0)} s left`);
      this.pFill.style.width = `${(this.idx / 4 * 100 + (this.magnetPhase ? 12 : 0)).toFixed(1)}%`;
      if (this.t >= 180) this.endMagnet(false);
      return;
    }
    if (dist > 600) return;
    const onFoot = !this.game.player.vehicle;
    const nearBench = onFoot && Math.hypot(p.x - BENCH.x, p.z - BENCH.z) < 3;
    const nearScale = onFoot && Math.hypot(p.x - SCALE.x, p.z - SCALE.z) < 3;
    const nearCrane = onFoot && Math.hypot(p.x - (CRANE.x + 4), p.z - (CRANE.z + 4)) < 4;
    let hint = '';
    if (nearBench && open) hint = 'E - Stripping shift (6 wrecks)';
    else if (nearCrane && open) hint = 'E - Magnet run (4 wrecks)';
    else if (nearScale) hint = 'E - Weigh in for 5 dollars (+10 HP)';
    else if ((nearBench || nearCrane) && !open) hint = 'Yard closed 19:00-07:00';
    this.setHint(hint);
    if (hint && this.game.input.pressed('KeyE')) {
      if (nearBench && open) this.startStrip();
      else if (nearCrane && open) this.startMagnet();
      else if (nearScale) {
        this.game.bus.emit('cash', { amount: -5, reason: 'scrapyard weigh-in' });
        this.game.player.health = Math.min(100, this.game.player.health + 10);
        this.game.bus.emit('toast', { big: 'WEIGHED IN', small: '5 dollars - +10 HP' });
      }
    }
    if (dist < 600) {
      for (const person of this.people) {
        const target = open ? person.posts[person.home] : person.posts[0];
        const o = person.model.object;
        o.visible = true;
        const dx = target.x - o.position.x, dz = target.z - o.position.z;
        const d = Math.hypot(dx, dz);
        if (d > 0.5) {
          const sp = open ? 1.0 : 0.5;
          o.position.x += dx / d * sp * dt; o.position.z += dz / d * sp * dt;
          o.rotation.y = Math.atan2(dx, dz);
          if (d < 1.2) person.home = (person.home + 1) % person.posts.length;
        } else o.rotation.y += Math.sin(this.game.time * 0.5 + person.phase) * dt * 0.5;
        if (dist < 120) { try { person.model.update(dt); } catch { /* not ready yet */ } }
      }
      if (this.mode === 'none') this.craneJib.rotation.y = Math.sin(this.game.time * 0.15) * 0.12;
    }
  }
}

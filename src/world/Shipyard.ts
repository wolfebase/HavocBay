/**
 * S109 - The Old Harbour Shipyard: a fenced 54 x 48 m yard at block centre
 * (-451, -41) in Rust Docks. Two slipways (a hull frame on keel blocks and a
 * dry-dock barge), a gantry crane, timber and plate stacks, a weld hut and a
 * launch ramp into a dry basin. 8 shipwrights work 07:00-19:00 routines.
 * E at the weld hut starts a 5-minute rivet shift (A/D picks a hull plate,
 * hold E for 2 s, 6 plates in order, 180-350 dollars); on launch day (every
 * 3rd in-game day, 12:00-14:00) hold E at the winch for 4 s to launch the
 * barge for 100-250 dollars; coffee at the hut heals 10 HP for 5 dollars.
 * Procedural kit only (CC0 hull/crane GLB and texture downloads failed this
 * pass, so every piece uses a procedural build - no external asset needed).
 */
import * as THREE from 'three';
import { mats } from '../render/Mats';
import RAPIER from '@dimforge/rapier3d-compat';
import type { Game, System } from '../core/Game';
import { dressPeople, type Crowd } from '../render/PeopleKit';
import { charge } from '../core/Wallet';
import { DressKit, sharedDressMaterial } from './DressKit';
import { canvasTex, mergeGeos, tint } from './Materials';

const CX = -451, CZ = -41, HW = 27, HD = 24, FY = 0.18;
const GATE = { x: CX, z: CZ - HD }; // north fence gate (-451, -65)
const HUT = { x: CX, z: -49 }; // weld hut, door face north at z -51.2
const DOOR = { x: CX, z: -51.8 };
const COFFEE = { x: CX + 3.6, z: -51.8 };
const WINCH = { x: -433, z: -31 };
const BARGE_HOME = { x: -433, z: -41 };
const BARGE_BASIN = { x: -433, z: -20 };
const FRAME = { x: -469, z: CZ }; // hull frame on the west slipway
const SHIFT_TIME = 300, PLATES = 6;
const STEEL = 0x5a6068, DARK = 0x2a2c30, RUST = 0x8a4a30, WOOD = 0x9a6a38, WOOD2 = 0x7a5228;
const CONCRETE = 0xb8b4aa, CONCRETE2 = 0x9a968e, RED = 0xc23b2a, BLUE = 0x2a6ab0, YELLOW = 0xd8b020;

function mulberry(seed: number) {
  let a = seed >>> 0;
  return () => { a |= 0; a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

interface Worker { x: number; z: number; phase: number; post: number; }

export class Shipyard implements System {
  private folk: Crowd | null = null; // real people, see docs/COOKBOOK.md R25
  private root = new THREE.Group();
  private hint = document.createElement('div');
  private panel = document.createElement('div');
  private pTitle = document.createElement('div');
  private pBody = document.createElement('div');
  private pBar = document.createElement('div');
  private pFill = document.createElement('div');
  private pMark = document.createElement('div');
  private pZone = document.createElement('div');
  private workers!: THREE.InstancedMesh;
  private workerData: Worker[] = [];
  private plateMarkers!: THREE.InstancedMesh;
  private barge!: THREE.Group;
  private trolley = new THREE.Group();
  private craneLoad!: THREE.Mesh;
  private mode: 'none' | 'rivet' = 'none';
  private shiftLeft = 0;
  private selected = 0;
  private target = 0;
  private hold = 0;
  private platesFixed = 0;
  private lastSelChange = -10;
  private coffeeCd = 0;
  private launchHold = 0;
  private launchState = 0; // 0 ready, 1 sliding, 2 launched
  private launchAnim = 0;
  private day = 0;
  private prevHour = -1;
  private visible = false;
  private lastBody = '';
  private dummy = new THREE.Object3D();

  constructor(private game: Game) {
    (game as any).shipyard = this;
    this.root.name = 'old-harbour-shipyard';
    game.gfx.scene.add(this.root);
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffe9b0;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    this.panel.style.cssText = 'position:fixed;left:50%;bottom:132px;transform:translateX(-50%);width:460px;background:rgba(16,14,8,.92);border:1px solid #d8b020;border-radius:10px;padding:12px 16px;color:#ffe9d0;font-family:Rajdhani,sans-serif;z-index:35;display:none;box-shadow:0 0 26px rgba(216,176,32,.3)';
    this.pTitle.style.cssText = 'font-size:22px;font-weight:800;letter-spacing:2px;color:#ffd76a;text-align:center';
    this.pBody.style.cssText = 'font-size:16px;text-align:center;margin-top:4px;min-height:22px';
    this.pBar.style.cssText = 'position:relative;height:16px;margin-top:10px;background:#2a2018;border:1px solid #d8b020;border-radius:8px;overflow:hidden';
    this.pFill.style.cssText = 'height:100%;width:100%;background:linear-gradient(90deg,#d8b020,#ffd76a)';
    this.pMark.style.cssText = 'position:absolute;top:-2px;bottom:-2px;width:4px;background:#fff;box-shadow:0 0 8px #fff';
    this.pZone.style.cssText = 'position:absolute;top:0;bottom:0;background:rgba(60,220,90,.35);border-left:1px solid #3cdc5a;border-right:1px solid #3cdc5a';
    this.pBar.append(this.pZone, this.pFill, this.pMark);
    this.panel.append(this.pTitle, this.pBody, this.pBar);
    (document.getElementById('ui') ?? document.body).appendChild(this.panel);
    this.buildYard();
    this.buildCrane();
    this.buildBarge();
    this.buildPlateMarkers();
    this.buildWorkers();
  }

  debug() {
    const p = this.game.player.position;
    return { active: this.mode !== 'none' || this.launchState === 1, visible: this.visible,
      workers: this.workerData.length, launch: this.launchState, launchDay: this.isLaunchDay(),
      plates: this.platesFixed, target: this.target + 1, selected: this.selected + 1,
      shiftLeft: Math.ceil(this.shiftLeft), day: this.day, tod: +this.game.gfx.timeOfDay.toFixed(2),
      playerDist: +Math.hypot(p.x - CX, p.z - CZ).toFixed(1) };
  }

  private isLaunchDay() { return this.day > 0 && this.day % 3 === 0; }
  private onShift() { const h = this.game.gfx.timeOfDay; return h >= 7 && h < 19; }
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

  private buildYard() {
    const k = new DressKit(256);
    const rng = mulberry(451109);
    k.box(CX, 0, CZ, HW * 2, 0.2, HD * 2, 0x8a857a); // yard apron
    // slipway pads + launch ramp steps down to the dry basin
    k.box(FRAME.x, 0.2, FRAME.z, 10, 0.15, 22, CONCRETE2);
    k.box(BARGE_HOME.x, 0.2, BARGE_HOME.z, 9, 0.15, 22, CONCRETE2);
    for (let i = 0; i < 4; i++) k.box(BARGE_HOME.x, 0.2 - i * 0.12, -37 + i * 4, 9, 0.12, 4.2, CONCRETE);
    k.box(BARGE_BASIN.x, 0.06, BARGE_BASIN.z, 9, 0.1, 8, 0x3a6a8a); // basin water
    for (const [dx, dz, w, d] of [[0, -4.2, 9.4, 0.3], [0, 4.2, 9.4, 0.3], [-4.4, 0, 0.3, 8.6], [4.4, 0, 0.3, 8.6]] as const)
      k.boxC(BARGE_BASIN.x + dx, 0.24, BARGE_BASIN.z + dz, w, 0.04, d, 0x3cdc5a, 0, 0, 0, 1.4);
    // perimeter fence, north gap for the gate
    for (let x = CX - HW; x <= CX + HW; x += 4) {
      if (Math.abs(x - CX) < 5) continue;
      k.box(x, 0.18, CZ - HD, 0.25, 3.2, 0.25, STEEL);
      k.box(x, 0.18, CZ + HD, 0.25, 3.2, 0.25, STEEL);
    }
    for (let z = CZ - HD; z <= CZ + HD; z += 4) {
      k.box(CX - HW, 0.18, z, 0.25, 3.2, 0.25, STEEL);
      k.box(CX + HW, 0.18, z, 0.25, 3.2, 0.25, STEEL);
    }
    k.box(CX - HW + 15, 0.18, CZ - HD, 30, 0.15, 0.1, STEEL); k.box(CX + HW - 15, 0.18, CZ - HD, 30, 0.15, 0.1, STEEL);
    k.box(CX - HW + 15, 2.3, CZ - HD, 30, 0.15, 0.1, STEEL); k.box(CX + HW - 15, 2.3, CZ - HD, 30, 0.15, 0.1, STEEL);
    k.box(CX - HW + 15, 0.18, CZ + HD, 30, 0.15, 0.1, STEEL); k.box(CX + HW - 15, 0.18, CZ + HD, 30, 0.15, 0.1, STEEL);
    k.box(CX - HW + 15, 2.3, CZ + HD, 30, 0.15, 0.1, STEEL); k.box(CX + HW - 15, 2.3, CZ + HD, 30, 0.15, 0.1, STEEL);
    k.box(CX - HW, 0.18, CZ, 0.25, 3.2, HD * 2, STEEL); k.box(CX + HW, 0.18, CZ, 0.25, 3.2, HD * 2, STEEL);
    this.solid(CX - HW, 0.18, CZ, 0.2, 1.6, HD); this.solid(CX + HW, 0.18, CZ, 0.2, 1.6, HD);
    this.solid(CX - 17.5, 0.18, CZ - HD, 15, 1.6, 0.2); this.solid(CX + 17.5, 0.18, CZ - HD, 15, 1.6, 0.2);
    this.solid(CX, 0.18, CZ + HD, HW, 1.6, 0.2);
    // gate posts + barrier
    k.box(GATE.x - 5, 0.18, GATE.z, 0.6, 4.4, 0.6, YELLOW); k.box(GATE.x + 5, 0.18, GATE.z, 0.6, 4.4, 0.6, YELLOW);
    k.box(GATE.x, 4.6, GATE.z, 10.4, 0.22, 0.22, RED);
    k.lump(GATE.x - 5, 4.9, GATE.z, 0.35, 0.35, 0.35, 0xff4040, 0, 2.0); k.lump(GATE.x + 5, 4.9, GATE.z, 0.35, 0.35, 0.35, 0x3cdc5a, 0, 2.0);
    // weld hut, door facing -z toward the gate, coffee counter on the east face
    k.box(HUT.x, 0.18, HUT.z, 8, 3.1, 4.4, 0xd8cfb8); k.box(HUT.x, 3.3, HUT.z, 8.5, 0.18, 5.0, RUST);
    k.box(HUT.x, 0.18, HUT.z - 2.2, 2.2, 2.3, 0.18, DARK);
    k.boxC(HUT.x - 2.2, 1.9, HUT.z - 2.24, 1.4, 1.1, 0.06, 0xa8d8e8, 0, 0, 0, 1.4);
    k.boxC(HUT.x + 2.2, 1.9, HUT.z - 2.24, 1.4, 1.1, 0.06, 0xa8d8e8, 0, 0, 0, 1.4);
    k.box(COFFEE.x, 0.18, COFFEE.z - 0.6, 1.4, 1.0, 0.8, WOOD); // coffee counter
    k.lump(COFFEE.x, 1.3, COFFEE.z - 0.6, 0.2, 0.25, 0.2, 0xfff0c8, 0, 2.0);
    k.lump(HUT.x, 3.6, HUT.z, 0.3, 0.3, 0.3, 0xfff0c8, 0, 2.0);
    this.solid(HUT.x, 0.18, HUT.z, 4, 1.6, 2.2);
    // hull frame on keel blocks: keel, transverse frames, stringers
    k.box(FRAME.x, 0.3, FRAME.z, 0.6, 0.5, 18, DARK);
    for (let i = 0; i < 6; i++) k.box(FRAME.x, 0.3, FRAME.z - 7.5 + i * 3, 6, 3.1, 0.35, STEEL);
    for (const s of [-1, 1]) k.boxC(FRAME.x + s * 2.8, 1.3, FRAME.z, 0.3, 0.4, 16, WOOD, 0, 0, 0, 0);
    k.box(FRAME.x, 0.35, FRAME.z, 5.6, 0.3, 15, WOOD2);
    this.solid(FRAME.x, 0.3, FRAME.z, 3, 1.6, 8);
    // dry-dock blocks under the barge home
    for (let i = 0; i < 5; i++) for (const s of [-1, 1]) k.box(BARGE_HOME.x + s * 2, 0.3, BARGE_HOME.z - 5 + i * 2.5, 0.8, 0.6, 0.8, DARK);
    // winch drum at the ramp head
    k.prism(WINCH.x, 0.3, WINCH.z, 0.7, 1.2, RUST, 8); k.box(WINCH.x, 0.3, WINCH.z, 2.2, 1.0, 0.4, STEEL);
    this.solid(WINCH.x, 0.3, WINCH.z, 1.1, 0.6, 0.5);
    // timber stacks (west south) and plate stacks (east north, under the crane)
    for (let s = 0; s < 3; s++) for (let i = 0; i < 5; i++) k.boxC(-468 + s * 0.5, 0.3 + i * 0.42, -20 + s * 0.3, 4.6, 0.36, 0.42, i % 2 ? WOOD : WOOD2);
    for (let i = 0; i < 5; i++) k.boxC(-439, 0.28 + i * 0.16, -55, 4.2, 0.12, 2.4, STEEL);
    for (let i = 0; i < 4; i++) k.boxC(-427, 0.28 + i * 0.16, -55, 4.2, 0.12, 2.4, CONCRETE2);
    // lamp poles + drums + cones
    for (const [lx, lz] of [[CX - 23, CZ - 19], [CX + 23, CZ - 19], [CX - 23, CZ + 19], [CX + 23, CZ + 19]] as const) {
      k.prism(lx, 0.18, lz, 0.14, 7, STEEL, 6); k.lump(lx, 7.3, lz, 0.4, 0.28, 0.4, 0xfff0c8, 0, 2.2);
      this.solid(lx, 0.18, lz, 0.2, 3.5, 0.2);
    }
    for (let i = 0; i < 8; i++) k.prism(CX - 24 + rng() * 48, 0.18, CZ + 14 + rng() * 4, 0.32, 0.95, i % 2 ? RED : DARK, 10);
    for (let i = 0; i < 10; i++) k.prism(CX - HW + 3 + rng() * (HW * 2 - 6), 0.18, CZ - HD + 3 + rng() * 8, 0.22, 0.62, 0xff5a1a, 10);
    k.flush(this.root, 'shipyard-kit', sharedDressMaterial(), 520, true);
    const tex = canvasTex(512, 64, (g) => {
      g.fillStyle = '#14100a'; g.fillRect(0, 0, 512, 64);
      g.font = 'bold 34px Rajdhani, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.shadowColor = '#d8b020'; g.shadowBlur = 12; g.fillStyle = '#ffe9b0'; g.fillText('OLD HARBOUR SHIPYARD', 256, 34);
    });
    const sign = new THREE.Mesh(new THREE.PlaneGeometry(12, 1.5),
      new THREE.MeshStandardMaterial({ map: tex, emissiveMap: tex, emissive: 0xffffff, emissiveIntensity: 1.1, roughness: 0.4 }));
    sign.position.set(CX, 5.8, GATE.z - 0.35); sign.rotation.y = Math.PI; sign.name = 'shipyard-sign'; this.root.add(sign);
  }

  private buildCrane() {
    const mat = mats.std({ color: 0xc97a1a, roughness: 0.55, metalness: 0.4 });
    const dark = mats.std({ color: DARK, roughness: 0.6, metalness: 0.4 });
    const g = new THREE.Group(); g.position.set(-433, 0.18, -56); g.name = 'shipyard-crane'; this.root.add(g);
    for (const sx of [-7, 7]) for (const sz of [-2, 2]) {
      const leg = new THREE.Mesh(new THREE.BoxGeometry(0.7, 22, 0.7), mat); leg.position.set(sx, 11, sz); leg.castShadow = true; g.add(leg);
      this.solid(-433 + sx, 0.18, -56 + sz, 0.5, 2, 0.5);
    }
    const beam = new THREE.Mesh(new THREE.BoxGeometry(18, 1.2, 2.4), mat); beam.position.y = 22; beam.castShadow = true; g.add(beam);
    const cab = new THREE.Mesh(new THREE.BoxGeometry(2.6, 2.2, 2.2), dark); cab.position.set(5, 20.6, 0); g.add(cab);
    const glass = new THREE.Mesh(new THREE.BoxGeometry(2.4, 1.0, 2.24),
      mats.std({ color: 0x9ad8e8, emissive: 0x9ad8e8, emissiveIntensity: 0.5, roughness: 0.2 }));
    glass.position.set(5, 21.1, 0); g.add(glass);
    this.trolley.position.set(-4, 21.7, 0); g.add(this.trolley);
    const tBox = new THREE.Mesh(new THREE.BoxGeometry(1.6, 1.0, 1.8), dark); this.trolley.add(tBox);
    const cable = new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.03, 7, 5), dark); cable.position.y = -4.2; this.trolley.add(cable);
    this.craneLoad = new THREE.Mesh(new THREE.BoxGeometry(4.2, 0.12, 2.4),
      mats.std({ color: STEEL, roughness: 0.45, metalness: 0.6 }));
    this.craneLoad.position.y = -7.8; this.craneLoad.castShadow = true; this.craneLoad.name = 'shipyard-crane-load'; this.trolley.add(this.craneLoad);
  }

  private buildBarge() {
    const parts: THREE.BufferGeometry[] = [
      tint(new THREE.BoxGeometry(5, 1.8, 12).translate(0, 0.9, 0), BLUE), // hull
      tint(new THREE.BoxGeometry(5.4, 0.25, 12.4).translate(0, 0.12, 0), DARK), // keel strip
      tint(new THREE.BoxGeometry(3.4, 2.0, 3.0).translate(-0.4, 2.8, -3.4), WOOD), // cabin
      tint(new THREE.BoxGeometry(3.2, 0.8, 2.6).translate(-0.4, 3.7, -3.4), 0x9ad8e8), // cabin windows
      tint(new THREE.BoxGeometry(1.6, 0.6, 1.6).translate(0.9, 2.1, 2.2), RUST), // cargo crate
      tint(new THREE.BoxGeometry(1.6, 0.6, 1.6).translate(0.9, 2.7, 2.2), WOOD2),
      tint(new THREE.CylinderGeometry(0.12, 0.12, 5, 6).translate(-1.2, 3.4, -3.4), STEEL), // mast
    ];
    this.barge = new THREE.Group(); this.barge.name = 'shipyard-barge';
    const mesh = new THREE.Mesh(mergeGeos(parts, true),
      mats.std({ vertexColors: true, roughness: 0.7, metalness: 0.25 }));
    mesh.castShadow = true; mesh.receiveShadow = true; this.barge.add(mesh);
    this.placeBarge(BARGE_HOME.x, BARGE_HOME.z, 0.9, 0);
    this.root.add(this.barge);
  }

  private placeBarge(x: number, z: number, y: number, pitch: number) {
    this.barge.position.set(x, y, z); this.barge.rotation.set(pitch, 0, 0);
  }

  private buildPlateMarkers() {
    this.plateMarkers = new THREE.InstancedMesh(new THREE.BoxGeometry(1.3, 0.22, 1.3),
      mats.std({ roughness: 0.5, metalness: 0.4 }), PLATES);
    this.plateMarkers.name = 'shipyard-plates'; this.plateMarkers.frustumCulled = false;
    const col = new THREE.Color();
    for (let i = 0; i < PLATES; i++) {
      this.dummy.position.set(FRAME.x, 3.7, FRAME.z - 7.5 + i * 3);
      this.dummy.rotation.set(0, 0, 0); this.dummy.scale.set(1, 1, 1); this.dummy.updateMatrix();
      this.plateMarkers.setMatrixAt(i, this.dummy.matrix);
      this.plateMarkers.setColorAt(i, col.setHex(0x9a968e));
    }
    this.plateMarkers.instanceMatrix.needsUpdate = true;
    if (this.plateMarkers.instanceColor) this.plateMarkers.instanceColor.needsUpdate = true;
    this.root.add(this.plateMarkers);
  }

  private refreshPlates() {
    const col = new THREE.Color();
    for (let i = 0; i < PLATES; i++) {
      col.setHex(i < this.platesFixed ? 0x3cdc5a : i === this.target ? 0xffd23f : i === this.selected ? 0xff7a1a : 0x9a968e);
      this.plateMarkers.setColorAt(i, col);
    }
    if (this.plateMarkers.instanceColor) this.plateMarkers.instanceColor.needsUpdate = true;
  }

  private buildWorkers() {
    const parts: THREE.BufferGeometry[] = [
      tint(new THREE.BoxGeometry(0.34, 0.75, 0.34).translate(-0.12, 0.38, 0), DARK),
      tint(new THREE.BoxGeometry(0.34, 0.75, 0.34).translate(0.12, 0.38, 0), DARK),
      tint(new THREE.BoxGeometry(0.62, 0.7, 0.36).translate(0, 1.1, 0), 0xdddddd),
      tint(new THREE.BoxGeometry(0.18, 0.6, 0.18).translate(-0.42, 1.1, 0), 0xcccccc),
      tint(new THREE.BoxGeometry(0.18, 0.6, 0.18).translate(0.42, 1.1, 0), 0xcccccc),
      tint(new THREE.SphereGeometry(0.19, 8, 6).translate(0, 1.62, 0), 0xd8b08a),
      tint(new THREE.SphereGeometry(0.22, 8, 5, 0, Math.PI * 2, 0, Math.PI / 2).translate(0, 1.68, 0), 0xffffff),
    ];
    this.workers = new THREE.InstancedMesh(mergeGeos(parts, true),
      mats.std({ vertexColors: true, roughness: 0.7 }), 8);
    this.workers.name = 'shipyard-workers'; this.workers.frustumCulled = false;
    const vest = [0xf2b705, 0xff7a1a, 0x3cdc5a, 0xffd23f, 0xe86a2a, 0xc8c8c8, 0xf2b705, 0xff7a1a];
    const col = new THREE.Color();
    for (let i = 0; i < 8; i++) {
      // posts: 0-2 weld the hull frame, 3-5 carry plates, 6-7 paint the barge
      this.workerData.push({ x: FRAME.x + 4, z: FRAME.z - 6 + i * 2, phase: i * 1.7, post: i % 3 });
      this.workers.setColorAt(i, col.setHex(vest[i]));
    }
    if (this.workers.instanceColor) this.workers.instanceColor.needsUpdate = true;
    this.root.add(this.workers);
    this.folk = dressPeople(this.workers, 'worker', { trial: true, owner: this.workers, act: (i) => (i % 3 ? 'work' : 'talk'), look: (i) => ({ hat: 'hardhat', hatColor: [0xffd23f, 0xf2f2f2, 0xff7a1a][i % 3] }) });
  }

  private updateWorkers(dt: number, t: number, shift: boolean) {
    for (let i = 0; i < this.workerData.length; i++) {
      const w = this.workerData[i];
      let tx: number, tz: number;
      if (shift) {
        const px = w.post === 0 ? FRAME.x + 4.2 : w.post === 1 ? -439 : BARGE_HOME.x + 4.2;
        const pz = w.post === 0 ? FRAME.z - 6 + i * 2 : w.post === 1 ? -53 : BARGE_HOME.z - 4 + i * 3;
        tx = px + Math.cos(t * 0.25 + w.phase) * 1.6; tz = pz + Math.sin(t * 0.3 + w.phase) * 1.2;
      } else {
        tx = HUT.x - 3.5 + (i % 4) * 1.7; tz = HUT.z + 3.6 + Math.floor(i / 4) * 1.5;
      }
      const dx = tx - w.x, dz = tz - w.z, d = Math.hypot(dx, dz);
      if (d > 0.3) {
        const step = Math.min(d, 1.5 * dt);
        w.x += dx / d * step; w.z += dz / d * step;
        this.dummy.rotation.y = Math.atan2(dx, dz);
      } else this.dummy.rotation.y = Math.sin(t * 0.5 + w.phase) * 0.4;
      this.dummy.position.set(w.x, FY + Math.abs(Math.sin(t * 6 + w.phase)) * 0.04, w.z);
      this.dummy.scale.set(1, 1, 1); this.dummy.updateMatrix();
      this.workers.setMatrixAt(i, this.dummy.matrix);
    }
    this.workers.instanceMatrix.needsUpdate = true;
  }

  private startShift() {
    this.mode = 'rivet'; this.shiftLeft = SHIFT_TIME;
    this.selected = 0; this.target = 0; this.hold = 0; this.platesFixed = 0;
    this.showPanel('RIVET SHIFT - OLD HARBOUR SHIPYARD', 'A/D pick a hull plate - HOLD E for 2 s on the glowing target plate');
    this.setHint(''); this.refreshPlates();
    this.game.bus.emit('toast', { big: 'RIVET SHIFT STARTED', small: '6 plates in order - 300 s on the clock' });
  }

  private endShift(pay: number) {
    this.mode = 'none'; this.hidePanel(); this.setHint(''); this.refreshPlates();
    if (pay > 0) {
      this.game.bus.emit('cash', { amount: pay, reason: 'shipyard rivet shift' });
      this.game.bus.emit('toast', { big: 'SHIFT DONE!', small: `6 plates riveted - +${pay} dollars` });
    } else {
      this.game.bus.emit('toast', { big: 'SHIFT OVER', small: `${this.platesFixed} of ${PLATES} plates riveted - no payout` });
    }
  }

  private updateShift(dt: number) {
    this.shiftLeft -= dt;
    if (this.game.input.pressed('KeyA') && this.game.time - this.lastSelChange > 0.2) {
      this.lastSelChange = this.game.time; this.selected = (this.selected + PLATES - 1) % PLATES; this.refreshPlates();
    }
    if (this.game.input.pressed('KeyD') && this.game.time - this.lastSelChange > 0.2) {
      this.lastSelChange = this.game.time; this.selected = (this.selected + 1) % PLATES; this.refreshPlates();
    }
    const holding = this.game.input.down('KeyE');
    if (holding && this.selected === this.target) {
      this.hold += dt;
      if (this.hold >= 2) {
        this.platesFixed++; this.target++; this.hold = 0; this.refreshPlates();
        this.game.shake = Math.max(this.game.shake, 0.01);
        this.game.bus.emit('toast', { big: 'PLATE RIVETED!', small: `${this.platesFixed} of ${PLATES} - next glowing plate` });
        if (this.platesFixed >= PLATES) {
          const pay = 180 + Math.round(Math.max(0, this.shiftLeft) / SHIFT_TIME * 170);
          this.endShift(pay);
          return;
        }
      }
    } else this.hold = 0;
    this.pFill.style.width = `${Math.max(0, this.shiftLeft / SHIFT_TIME * 100).toFixed(1)}%`;
    this.pMark.style.left = `${(this.hold / 2 * 100).toFixed(1)}%`;
    this.pZone.style.left = '80%'; this.pZone.style.width = '20%';
    this.showPanel('RIVET SHIFT - OLD HARBOUR SHIPYARD',
      `TARGET PLATE ${this.target + 1} - SELECTED ${this.selected + 1} - HOLD ${this.hold.toFixed(1)}/2.0 s - ${this.platesFixed}/${PLATES} riveted - ${Math.ceil(this.shiftLeft)} s`);
    if (this.shiftLeft <= 0) this.endShift(0);
  }

  private startLaunch() {
    this.launchState = 1; this.launchAnim = 0; this.launchHold = 0;
    this.setHint('');
    this.game.bus.emit('toast', { big: 'LAUNCHING!', small: 'The dry-dock barge slides down the ramp' });
  }

  private updateLaunch(dt: number) {
    this.launchAnim = Math.min(1, this.launchAnim + dt / 6);
    const k = this.launchAnim * this.launchAnim * (3 - 2 * this.launchAnim);
    this.placeBarge(
      BARGE_HOME.x + (BARGE_BASIN.x - BARGE_HOME.x) * k,
      BARGE_HOME.z + (BARGE_BASIN.z - BARGE_HOME.z) * k,
      0.9 - 0.65 * k, Math.sin(this.launchAnim * Math.PI) * 0.05);
    if (this.launchAnim >= 1) {
      this.launchState = 2;
      this.game.shake = Math.max(this.game.shake, 0.03);
      (this.game as any).fx?.emit?.('splash', this.barge.position, { count: 12 });
      const pay = 100 + Math.floor(Math.random() * 151);
      this.game.bus.emit('cash', { amount: pay, reason: 'shipyard launch day' });
      this.game.bus.emit('toast', { big: 'LAUNCH DAY!', small: `The barge floats! +${pay} dollars` });
    }
  }

  update(dt: number) {
    if (dt <= 0) return;
    const t = this.game.time;
    const p = this.game.player.position;
    const dist = Math.hypot(p.x - CX, p.z - CZ);
    this.visible = dist < 520;
    const hour = this.game.gfx.timeOfDay;
    if (this.prevHour >= 0 && hour < this.prevHour) { // in-game day wrapped
      this.day++;
      if (this.launchState === 2) { this.launchState = 0; this.placeBarge(BARGE_HOME.x, BARGE_HOME.z, 0.9, 0); }
    }
    if (this.prevHour >= 0 && this.prevHour < 12 && hour >= 12 && this.isLaunchDay() && this.launchState === 0) {
      this.game.bus.emit('toast', { big: 'LAUNCH DAY', small: 'Hold E at the winch (-433, -31) before 14:00' });
    }
    this.prevHour = hour;
    if (this.coffeeCd > 0) this.coffeeCd -= dt;
    if (dist < 150) this.game.frameBlips.push({ x: CX, z: CZ, color: '#d8b020' });
    if (this.mode === 'rivet') {
      if (dist > 600) { this.endShift(0); return; }
      this.updateShift(dt);
      if (dist < 600) { this.workers.visible = true; this.updateWorkers(dt, t, this.onShift()); }
      return;
    }
    if (this.launchState === 1) {
      this.updateLaunch(dt);
      if (dist < 600) { this.workers.visible = true; this.updateWorkers(dt, t, this.onShift()); }
      return;
    }
    // idle crane: slow trolley travel, hook bobbing
    this.trolley.position.x = -4 + Math.sin(t * 0.3) * 6;
    this.craneLoad.position.y = -7.8 + Math.sin(t * 0.7) * 0.15;
    if (dist > 600) { this.workers.visible = false; this.setHint(''); return; }
    this.workers.visible = true;
    this.updateWorkers(dt, t, this.onShift());
    if (this.game.player.vehicle) { this.setHint(''); return; }
    // nearest interaction wins (hut door, coffee counter, launch winch)
    const dDoor = Math.hypot(p.x - DOOR.x, p.z - DOOR.z);
    const dCoffee = Math.hypot(p.x - COFFEE.x, p.z - COFFEE.z);
    const dWinch = Math.hypot(p.x - WINCH.x, p.z - WINCH.z);
    let best = 0; let bd = 3.4;
    if (dCoffee < bd) { best = 1; bd = dCoffee; }
    if (dDoor < bd) { best = 2; bd = dDoor; }
    if (dWinch < bd) { best = 3; bd = dWinch; }
    if (best === 3 && this.isLaunchDay() && hour >= 12 && hour < 14 && this.launchState === 0) {
      if (this.game.input.down('KeyE')) {
        this.launchHold += dt;
        this.setHint(`LAUNCHING... HOLD E ${this.launchHold.toFixed(1)}/4.0 s - do not step away`);
        if (this.launchHold >= 4) this.startLaunch();
        return;
      }
      this.launchHold = 0;
      this.setHint('HOLD E - Launch the barge (4 s)');
    } else {
      this.launchHold = 0;
      if (best === 1) {
        this.setHint(this.coffeeCd > 0 ? `Coffee - cooling off (${Math.ceil(this.coffeeCd)} s)` : 'E - Coffee, 5 dollars (+10 HP)');
        if (this.coffeeCd <= 0 && this.game.input.pressed('KeyE') && this.game.player.cash >= 5) {
          charge(this.game, 5, 'coffee');
          this.game.player.health = Math.min((this.game.player as any).maxHealth ?? 100, this.game.player.health + 10);
          this.coffeeCd = 30;
          this.game.bus.emit('toast', { big: 'COFFEE', small: 'Hot and strong. +10 HP' });
        }
      } else if (best === 2) {
        this.setHint(this.onShift() ? 'E - Start 5-minute rivet shift' : 'Rivet shift runs 07:00-19:00');
        if (this.onShift() && this.game.input.pressed('KeyE')) this.startShift();
      } else if (best === 3) {
        this.setHint(this.launchState === 2 ? 'Barge launched - see you on the next launch day'
          : this.isLaunchDay() ? 'Launch window 12:00-14:00' : `Next launch day: in-game day ${(Math.floor(this.day / 3) + 1) * 3}`);
      } else this.setHint('');
    }
  }
}

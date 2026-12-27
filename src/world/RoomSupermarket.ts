/**
 * S45/S3692 — Harbourview Supermarket: a 26 x 16 m walk-in supermarket at block centre (-205, 123),
 * glass front and trolley-rack porch outside; the Trolley Tow shift hooks trolleys in rack order.
 * north door at (-205, 115) facing -z. Built on the Room pattern (id 'supermarket'), so
 * InteriorLife opens the door and portal-culls it. Inside: 8 aisles of shelved goods (one
 * InstancedMesh for goods, shelf frames merged into the room kit), 3 checkout lanes, a freezer
 * bank, a bakery counter, a trolley bay and a staff desk, with 6 shoppers walking aisle loops
 * and 2 staff. Real play: E at a checkout buys a basket (10-30 dollars, +10 HP, shopping-bag
 * carrier state); E at the staff desk starts a 4-minute restock shift (visit 5 marked empty
 * shelves in order, 150-300 dollars); a shoplifter occasionally bolts down an aisle — reach
 * them within 30 s for 50 dollars. Open 07:00-23:00. Textures were attempted from ambientCG
 * but the download 404'd, so the fit-out is fully procedural (tiled floor, coloured goods).
 * debug() for the show.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { mats } from '../render/Mats';
import { Room, doorMaterial, glowPanel } from './Interiors';
import { DressKit, sharedDressMaterial } from './DressKit';
import { roomShell } from './RoomShell';
import { canvasTex } from './Materials';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { PAY } from '../systems/Bank';
import { props } from '../render/PropKit';
import type { Vehicle } from '../entities/Vehicle';

const CX = -205, CZ = 123;
const W = 26, D = 16, FY = 0.18, H = 4.5, HW = W / 2, HD = D / 2;
const TEAL = 0x1f7a6e, GOLD = 0xd9a83a, CREAM = 0xf2ead8, WOOD = 0x7a5230, DARK = 0x22262e;
const AISLE_U = [-10.5, -7.5, -4.5, -1.5, 1.5, 4.5, 7.5, 10.5];
const GOOD_COLS = [0xd84a3a, 0x3aa86a, 0x3a6ad8, 0xd9a83a, 0x9a5ad8, 0xe8e0d0, 0x2aa8b8, 0xc86a2a];
const SHIFT_LEN = 120;
const RACK_Z = CZ - 10.5;
const TROLLEY_X = [-8.75, -5.25, -1.75, 1.75, 5.25, 8.75];

interface Person { m: CharacterModel; route: { x: number; z: number }[]; idx: number; speed: number; female: boolean; staff: boolean; pause: number }

export class RoomSupermarket implements System {
  private room!: Room;
  private hint: HTMLDivElement;
  private panel: HTMLDivElement;
  private pTitle: HTMLDivElement;
  private pBody: HTMLDivElement;
  private pFill: HTMLDivElement;
  private signMat!: THREE.MeshStandardMaterial;
  private lampMat!: THREE.MeshStandardMaterial;
  private frontGroup!: THREE.Group;
  private trolleys: { mesh: THREE.Group; x: number; hooked: boolean; phase: number }[] = [];
  private chainLinks: THREE.Mesh[] = [];
  private parkedCar: Vehicle | null = null;
  private chain = 0;
  private towFlash = 0;
  private lastHud = '';
  private visible = false;
  private people: Person[] = [];
  private checkouts = [-6, 0, 6].map((u) => ({ x: CX + u, z: CZ + 6 }));
  private desk = { x: CX + 11.6, z: CZ + 2 };
  private hasBag = false;
  private restocking = false;
  private shiftLeft = 0;
  private nextShoplift = 60;
  private thief: CharacterModel | null = null;
  private thiefT = 0;
  private thiefActive = false;
  private thiefX = 0;

  constructor(private game: Game) {
    (game as any).supermarket = this;
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffe9a8;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;text-align:center';
    game.hud.region('bc').appendChild(this.hint);
    this.panel = document.createElement('div');
    this.panel.style.cssText = 'position:fixed;left:50%;bottom:132px;transform:translateX(-50%);width:440px;background:rgba(8,24,22,.92);border:1px solid #1f7a6e;border-radius:10px;padding:12px 16px;color:#c8fff2;font-family:Rajdhani,sans-serif;z-index:35;display:none;box-shadow:0 0 26px rgba(31,122,110,.35)';
    this.pTitle = document.createElement('div');
    this.pTitle.style.cssText = 'font-size:22px;font-weight:800;letter-spacing:2px;color:#7fe8d8;text-align:center';
    this.pBody = document.createElement('div');
    this.pBody.style.cssText = 'font-size:16px;text-align:center;margin-top:4px;min-height:22px';
    this.pFill = document.createElement('div');
    this.pFill.style.cssText = 'height:100%;width:100%;background:linear-gradient(90deg,#1f7a6e,#d9a83a)';
    const bar = document.createElement('div');
    bar.style.cssText = 'position:relative;height:12px;margin-top:10px;background:#0a1a18;border:1px solid #1f7a6e;border-radius:6px;overflow:hidden';
    bar.append(this.pFill);
    this.panel.append(this.pTitle, this.pBody, bar);
    (document.getElementById('ui') ?? document.body).appendChild(this.panel);
    this.build();
    this.buildPeople();
  }

  debug() {
    return { active: this.open() || this.restocking, visible: this.visible, shoppers: this.people.length,
      restocking: this.restocking, chain: this.chain, hasBag: this.hasBag, shoplifter: this.thiefActive,
      tod: +this.game.gfx.timeOfDay.toFixed(2) };
  }

  private X(u: number) { return CX + u; }
  private Z(v: number) { return CZ + v; }
  private open() { const h = this.game.gfx.timeOfDay; return h >= 7 && h < 23; }
  private dist(x: number, z: number) { const p = this.game.player.position; return Math.hypot(p.x - x, p.z - z); }

  private person(female: boolean, x: number, y: number, z: number, yaw: number, staff = false): CharacterModel {
    const m = new CharacterModel(female ? MODELS.woman : MODELS.man);
    m.applyLook(randomLook(staff ? 'worker' : 'casual', female, () => 0.1 + this.people.length * 0.17));
    m.object.position.set(x, y, z);
    m.object.rotation.y = yaw;
    m.object.visible = false;
    this.room.group.add(m.object);
    m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
    return m;
  }

  private build() {
    const root = new THREE.Group(); root.name = 'supermarket-root'; this.game.gfx.scene.add(root);
    const r = new Room('Tidewater Supermarket', this.game.world, root, 0xc8fff2);
    this.room = r;
    const k = r.kit;
    // tiled floor + grout lines
    k.box(CX, FY, CZ, W, 0.04, D, 0xd8d8d0);
    for (let i = -6; i <= 6; i++) k.boxC(this.X(i * 2), FY + 0.05, CZ, 0.03, 0.005, D, 0xb8b8b0);
    for (let j = -4; j <= 4; j++) k.boxC(CX, FY + 0.05, this.Z(j * 2), W, 0.005, 0.03, 0xb8b8b0);
    // walls: north with door gap, south, sides
    for (const s of [-1, 1]) {
      k.box(this.X(s * 6.1), FY, this.Z(-HD), 6.9, H, 0.15, 0xe8e4da);
      r.solid(this.X(s * 6.1), FY, this.Z(-HD), 3.45, H / 2, 0.08);
    }
    k.box(CX, FY + 2.6, this.Z(-HD), 2.4, H - 2.6, 0.15, 0xe8e4da);
    r.solid(CX, FY + 2.6, this.Z(-HD), 1.2, (H - 2.6) / 2, 0.08);
    k.box(CX, FY, this.Z(HD), W, H, 0.15, 0xd8d4ca);
    r.solid(CX, FY, this.Z(HD), HW, H / 2, 0.08);
    for (const s of [-1, 1]) {
      k.box(this.X(s * HW), FY, CZ, 0.15, H, D, 0xe0dcd2);
      r.solid(this.X(s * HW), FY, CZ, 0.08, H / 2, HD);
    }
    r.ceiling(CX - HW, CZ - HD, CX + HW, CZ + HD, FY + H, 0xf4f2ee);
    for (const u of [-9, -3, 3, 9]) for (const v of [-4, 0, 4]) r.panel(this.X(u), FY + H, this.Z(v), 1.6, 0.8, 4.4);
    // ---- 8 shelf aisles: frames in the kit, goods instanced ----
    for (const u of AISLE_U) {
      const x = this.X(u);
      for (const s of [-1, 1]) k.box(x, FY, this.Z(-3 + s * 5.5), 0.12, 1.9, 0.12, DARK);
      for (let lvl = 0; lvl < 4; lvl++) k.box(x, FY + 0.25 + lvl * 0.42, this.Z(0), 0.7, 0.06, 11, lvl % 2 ? TEAL : 0x9aa4ac);
      for (const s of [-1, 1]) k.box(x + s * 0.35, FY, this.Z(0), 0.04, 1.9, 11, 0x6a7076);
      r.solid(x, FY, CZ, 0.38, 0.95, 5.5);
      r.look(x - 1.1, FY, CZ, -Math.PI / 2);
    }
    const goodGeo = new THREE.BoxGeometry(0.24, 0.22, 0.2);
    const goodMesh = new THREE.InstancedMesh(goodGeo, mats.std({ roughness: 0.6 }), 8 * 2 * 4 * 8);
    const dummy = new THREE.Object3D();
    let gi = 0;
    for (const u of AISLE_U) for (const s of [-1, 1]) for (let lvl = 0; lvl < 4; lvl++) for (let j = 0; j < 8; j++) {
      dummy.position.set(this.X(u + s * 0.3), FY + 0.42 + lvl * 0.42, this.Z(-4.6 + j * 1.3));
      dummy.rotation.set(0, 0, 0); dummy.scale.set(1, 1, 1); dummy.updateMatrix();
      goodMesh.setMatrixAt(gi, dummy.matrix);
      goodMesh.setColorAt(gi, new THREE.Color(GOOD_COLS[(u + 12 + s + lvl * 2 + j) & 7]));
      gi++;
    }
    goodMesh.name = 'supermarket-goods'; goodMesh.instanceMatrix.needsUpdate = true;
    if (goodMesh.instanceColor) goodMesh.instanceColor.needsUpdate = true;
    r.group.add(goodMesh);
    // ---- freezer bank (west wall) ----
    for (let i = 0; i < 4; i++) {
      const z = this.Z(-4.5 + i * 3);
      k.box(this.X(-HW + 0.35), FY, z, 0.7, 2.2, 2.6, 0xeef4f8);
      k.box(this.X(-HW + 0.35), FY + 1.2, z, 0.06, 1.2, 2.4, 0xa8d8e8, 0, 1.0);
      k.lump(this.X(-HW + 0.75), FY + 0.3, z - 0.7, 0.18, 0.24, 0.3, 0xe8f4ff, 0, 0.6);
      k.lump(this.X(-HW + 0.75), FY + 0.3, z + 0.7, 0.18, 0.24, 0.3, 0xffd9a0, 0, 0.6);
    }
    r.solid(this.X(-HW + 0.35), FY, CZ, 0.4, 1.1, 5.6);
    // ---- bakery counter (east wall) ----
    k.box(this.X(HW - 1.1), FY, this.Z(-4.5), 1.8, 1.0, 7, WOOD);
    k.box(this.X(HW - 1.1), FY + 1.0, this.Z(-4.5), 2.0, 0.08, 7.2, GOLD, 0, 0.8);
    for (let i = 0; i < 6; i++) k.lump(this.X(HW - 1.1), FY + 1.15, this.Z(-6.4 + i * 1.2), 0.22, 0.12, 0.3, i % 2 ? 0xe8c890 : 0xc89050, 0, 0.4);
    r.solid(this.X(HW - 1.1), FY, this.Z(-4.5), 0.9, 0.5, 3.5);
    // ---- trolley bay (north-west, by the door) ----
    for (let i = 0; i < 4; i++) {
      const x = this.X(-9.5 + i * 1.1);
      k.prism(x, FY, this.Z(-6.6), 0.05, 0.85, DARK, 5);
      k.box(x, FY + 0.85, this.Z(-6.6), 0.7, 0.06, 0.9, TEAL);
      k.box(x, FY + 0.3, this.Z(-6.2), 0.6, 0.04, 0.7, 0x9aa4ac);
    }
    // ---- 3 checkout lanes (south) ----
    for (const c of this.checkouts) {
      k.box(c.x, FY, c.z, 2.2, 1.0, 1.1, 0xc8ccd2);
      k.box(c.x, FY + 1.0, c.z, 2.4, 0.06, 1.3, 0x3a3f46, 0, 0.8);
      k.box(c.x + 0.6, FY, c.z, 0.5, 1.3, 0.5, DARK);
      k.lump(c.x + 0.6, FY + 1.4, c.z, 0.14, 0.14, 0.14, 0x7fe8d8, 0, 1.6);
      k.box(c.x - 0.7, FY, c.z + 0.2, 0.7, 0.7, 0.7, TEAL);
      r.solid(c.x, FY, c.z, 1.1, 0.5, 0.55);
      r.look(c.x, FY, c.z - 1.3, Math.PI);
    }
    // ---- staff desk (east) ----
    k.box(this.desk.x, FY, this.desk.z, 1.2, 1.05, 2.4, WOOD);
    k.box(this.desk.x, FY + 1.05, this.desk.z, 1.4, 0.08, 2.6, GOLD, 0, 0.8);
    k.lump(this.desk.x - 0.2, FY + 1.2, this.desk.z - 0.5, 0.2, 0.12, 0.12, 0x7fe8d8, 0, 1.6);
    r.solid(this.desk.x, FY, this.desk.z, 0.6, 0.5, 1.2);
    r.look(this.desk.x - 1.3, FY, this.desk.z, -Math.PI / 2);
    // aisle end caps + welcome sign
    for (const u of AISLE_U) k.box(this.X(u), FY + 1.95, this.Z(-5.6), 0.8, 0.35, 0.15, GOLD, 0, 1.0);
    const welcome = canvasTex(512, 96, (g) => {
      g.fillStyle = '#0e3a34'; g.fillRect(0, 0, 512, 96);
      g.font = 'bold 44px Rajdhani, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.fillStyle = '#c8fff2'; g.fillText('FRESH DAILY', 256, 50);
    });
    const wm = new THREE.Mesh(new THREE.PlaneGeometry(5, 0.94), new THREE.MeshStandardMaterial({ map: welcome, emissiveMap: welcome, emissive: 0xffffff, emissiveIntensity: 0.9 }));
    wm.position.set(CX, FY + 3.6, this.Z(-HD) + 0.1); wm.name = 'supermarket-welcome'; r.group.add(wm);
    r.door('swing', CX, FY, this.Z(-HD), 0, -1, 2.4, 2.5, doorMaterial(), TEAL);
    r.tick = (t, dt) => this.tickRoom(t, dt);
    r.finish(new THREE.Vector3(CX - HW, FY, CZ - HD), new THREE.Vector3(CX + HW, FY + H, CZ + HD),
      { x: this.desk.x - 1.3, y: FY, z: this.desk.z, yaw: -Math.PI / 2 }, { x: CX, z: this.Z(-HD), nx: 0, nz: -1, dist: 32 });
    // exterior: roof, shell, sign, impostor
    const ex = new DressKit(256);
    ex.box(CX, FY + H, CZ, W + 0.3, 0.12, D + 0.3, 0x2a3a38);
    for (const s of [-1, 1]) { ex.box(this.X(s * (HW + 0.05)), FY + H + 0.12, CZ, 0.2, 0.5, D + 0.3, TEAL); ex.box(CX, FY + H + 0.12, this.Z(s * (HD + 0.05)), W + 0.3, 0.5, 0.2, TEAL); }
    roomShell(r, ex, 0xe8e4da, false, 1);
    ex.flush(r.ext, 'supermarket-shell', sharedDressMaterial(), 420, true);
    const signTex = canvasTex(1024, 128, (g) => {
      g.fillStyle = '#0e3a34'; g.fillRect(0, 0, 1024, 128);
      g.font = 'bold 72px Rajdhani, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.shadowColor = '#7fe8d8'; g.shadowBlur = 22; g.fillStyle = '#e8fffb';
      g.fillText('TIDEWATER SUPERMARKET', 512, 66);
    });
    this.signMat = new THREE.MeshStandardMaterial({ map: signTex, emissiveMap: signTex, emissive: 0xffffff, emissiveIntensity: 1.2, roughness: 0.4 });
    const sign = new THREE.Mesh(new THREE.PlaneGeometry(15, 1.88), this.signMat);
    sign.position.set(CX, FY + H + 0.85, this.Z(-HD) - 0.14); sign.rotation.y = Math.PI; sign.name = 'supermarket-sign';
    r.ext.add(sign);
    r.impostor(glowPanel(CX, FY + 1.2, this.Z(-HD) - 0.1, 7, 2.4, 0.1, 0xc8fff2, 'supermarket-impostor'));
    // shoplifter model (hidden until a chase starts)
    this.thief = this.person(true, 0, FY, 0, 0);
    this.thief.object.visible = false;
    this.buildFront();
  }

  private part(geo: THREE.BufferGeometry, x: number, y: number, z: number) {
    geo.translate(x, y, z); return geo;
  }

  private buildFront() {
    const g = new THREE.Group(); g.name = 'harbourview-front'; g.userData.noBatch = true;
    this.frontGroup = g; this.game.gfx.scene.add(g);
    this.lampMat = mats.unique({ color: 0x1a2a26, emissive: 0x7fe8d8, emissiveIntensity: 1.4, roughness: 0.4 });
    const frameMat = mats.std({ color: 0x1f4a42, roughness: 0.45, metalness: 0.6 });
    const glassMat = mats.std({ color: 0x9fd8e8, roughness: 0.08, metalness: 0.2, transparent: true, opacity: 0.38, depthWrite: false });
    const basketMat = mats.std({ color: TEAL, roughness: 0.55, metalness: 0.35 });
    const parts: THREE.BufferGeometry[] = [];
    const glass: THREE.BufferGeometry[] = [];
    const FZ = this.Z(-HD) - 0.35;
    // glass front: mullions + canopy + porch rails (one merged frame mesh)
    for (let u = -12; u <= 12; u += 3) parts.push(this.part(new THREE.BoxGeometry(0.16, 3.4, 0.16).toNonIndexed(), this.X(u), 1.7, FZ));
    parts.push(this.part(new THREE.BoxGeometry(24.8, 0.22, 0.22).toNonIndexed(), CX, 3.45, FZ));
    parts.push(this.part(new THREE.BoxGeometry(24.8, 0.16, 0.16).toNonIndexed(), CX, 0.12, FZ));
    parts.push(this.part(new THREE.BoxGeometry(26, 0.18, 3.2).toNonIndexed(), CX, 3.6, FZ + 1.2));
    for (let i = 0; i < 6; i++) parts.push(this.part(new THREE.BoxGeometry(0.14, 3.6, 0.14).toNonIndexed(), this.X(-11 + i * 4.4), 1.8, FZ + 1.6));
    for (const s of [-1, 1]) {
      parts.push(this.part(new THREE.BoxGeometry(0.1, 0.1, 5).toNonIndexed(), this.X(s * 10.6), 0.9, RACK_Z));
      parts.push(this.part(new THREE.BoxGeometry(0.1, 0.1, 5).toNonIndexed(), this.X(s * 10.6), 0.9, RACK_Z + 0.7));
    }
    const fgeo = mergeGeometries(parts, false); parts.forEach((p) => p.dispose());
    if (fgeo) { const m = new THREE.Mesh(fgeo, frameMat); m.castShadow = false; m.matrixAutoUpdate = false; m.updateMatrix(); g.add(m); }
    for (let i = 0; i < 7; i++) glass.push(this.part(new THREE.BoxGeometry(2.9, 3.3, 0.04).toNonIndexed(), this.X(-9 + i * 3), 1.72, FZ));
    const ggeo = mergeGeometries(glass, false); glass.forEach((p) => p.dispose());
    if (ggeo) { const m = new THREE.Mesh(ggeo, glassMat); m.renderOrder = 2; g.add(m); }
    // till lamps on one unique emissive material, above the glass
    for (let i = 0; i < 3; i++) {
      const lamp = new THREE.Mesh(new THREE.BoxGeometry(1.1, 0.14, 0.14), this.lampMat);
      lamp.position.set(this.X(-6 + i * 6), 3.9, FZ - 0.1); g.add(lamp);
    }
    // trolleys: one frame + one basket geometry, shared by all six
    const frameParts: THREE.BufferGeometry[] = [];
    frameParts.push(this.part(new THREE.BoxGeometry(0.9, 0.05, 0.55).toNonIndexed(), 0, 0.78, 0));
    for (const s of [-1, 1]) {
      frameParts.push(this.part(new THREE.BoxGeometry(0.06, 0.78, 0.06).toNonIndexed(), s * 0.42, 0.39, 0.24));
      frameParts.push(this.part(new THREE.BoxGeometry(0.06, 0.78, 0.06).toNonIndexed(), s * 0.42, 0.39, -0.24));
      frameParts.push(this.part(new THREE.CylinderGeometry(0.09, 0.09, 0.06, 10).toNonIndexed().rotateX(Math.PI / 2), s * 0.38, 0.09, 0.22));
      frameParts.push(this.part(new THREE.CylinderGeometry(0.09, 0.09, 0.06, 10).toNonIndexed().rotateX(Math.PI / 2), s * 0.38, 0.09, -0.22));
    }
    frameParts.push(this.part(new THREE.BoxGeometry(0.08, 0.5, 0.08).toNonIndexed(), 0, 1.05, 0.32));
    const fGeo = mergeGeometries(frameParts, false); frameParts.forEach((p) => p.dispose());
    const basketParts: THREE.BufferGeometry[] = [];
    basketParts.push(this.part(new THREE.BoxGeometry(0.85, 0.06, 0.5).toNonIndexed(), 0, 0.34, 0));
    basketParts.push(this.part(new THREE.BoxGeometry(0.85, 0.4, 0.05).toNonIndexed(), 0, 0.55, 0.24));
    basketParts.push(this.part(new THREE.BoxGeometry(0.85, 0.4, 0.05).toNonIndexed(), 0, 0.55, -0.24));
    basketParts.push(this.part(new THREE.BoxGeometry(0.05, 0.4, 0.5).toNonIndexed(), 0.42, 0.55, 0));
    basketParts.push(this.part(new THREE.BoxGeometry(0.05, 0.4, 0.5).toNonIndexed(), -0.42, 0.55, 0));
    const bGeo = mergeGeometries(basketParts, false); basketParts.forEach((p) => p.dispose());
    for (let i = 0; i < TROLLEY_X.length; i++) {
      const t = new THREE.Group(); t.name = `harbourview-trolley-${i}`; t.userData.noBatch = true;
      if (fGeo) t.add(new THREE.Mesh(fGeo, frameMat));
      if (bGeo) t.add(new THREE.Mesh(bGeo, basketMat));
      t.position.set(this.X(TROLLEY_X[i]), 0, RACK_Z);
      t.rotation.y = Math.PI;
      g.add(t);
      this.trolleys.push({ mesh: t, x: this.X(TROLLEY_X[i]), hooked: false, phase: i * 1.1 });
    }
    for (let i = 0; i < TROLLEY_X.length - 1; i++) {
      const link = new THREE.Mesh(new THREE.BoxGeometry(1, 0.07, 0.07), this.lampMat);
      link.visible = false; g.add(link); this.chainLinks.push(link);
    }
    // PropKit dressing: at most 6 props, all off the lanes
    props.add(g, 'sign', { x: CX - 11.2, z: FZ - 0.4, rotY: Math.PI, text: 'HARBOURVIEW', color: TEAL });
    props.add(g, 'stall', { x: CX + 11.8, z: FZ - 1.2, rotY: Math.PI, text: 'FRESH DAILY', color: TEAL });
    props.add(g, 'desk', { x: CX + 11.8, z: RACK_Z + 1.6, rotY: Math.PI, text: 'TROLLEY TOW' });
    props.add(g, 'lamp', { x: CX - 11.2, z: RACK_Z + 2.2, color: 0xffe0a0 });
    props.add(g, 'floodlight', { x: CX + 11.2, z: RACK_Z + 2.2, rotY: Math.PI, color: 0xffe0a0 });
    props.add(g, 'cones', { x: CX - 11.2, z: RACK_Z + 4.2, rotY: Math.PI / 2, color: 0xf0621c });
    try {
      const car = this.game.spawnVehicle('sedan', new THREE.Vector3(CX - 6, 0.9, 88.4), Math.PI / 2, 0x1f7a6e);
      car.input.handbrake = true; this.parkedCar = car;
    } catch { this.parkedCar = null; }
  }

  private buildPeople() {
    for (let i = 0; i < 6; i++) {
      const u = AISLE_U[i * 2];
      const m = this.person(i % 2 === 1, this.X(u - 1.5), FY, this.Z(-6), 0);
      this.people.push({ m, route: [
        { x: this.X(u - 1.5), z: this.Z(-6) }, { x: this.X(u - 1.5), z: this.Z(6) },
        { x: this.X(u + 1.5), z: this.Z(6) }, { x: this.X(u + 1.5), z: this.Z(-6) }], idx: 0, speed: 0.9 + i * 0.08, female: i % 2 === 1, staff: false, pause: 0 });
    }
    const staff1 = this.person(false, this.desk.x - 1.3, FY, this.desk.z, -Math.PI / 2, true);
    this.people.push({ m: staff1, route: [{ x: this.desk.x - 1.3, z: this.desk.z }], idx: 0, speed: 0, female: false, staff: true, pause: 0 });
    const staff2 = this.person(true, CX, FY, this.Z(4), Math.PI, true);
    this.people.push({ m: staff2, route: [{ x: CX - 8, z: this.Z(4) }, { x: CX + 8, z: this.Z(4) }], idx: 0, speed: 0.8, female: true, staff: true, pause: 0 });
  }

  private movePerson(p: Person, dt: number) {
    if (p.route.length < 2) return;
    const target = p.route[p.idx];
    const dx = target.x - p.m.object.position.x, dz = target.z - p.m.object.position.z;
    const d = Math.hypot(dx, dz);
    if (d < 0.3) { p.idx = (p.idx + 1) % p.route.length; return; }
    p.m.object.position.x += (dx / d) * p.speed * dt;
    p.m.object.position.z += (dz / d) * p.speed * dt;
    p.m.object.rotation.y = Math.atan2(dx, dz);
    p.m.play('walk', 0.1);
  }

  private tickRoom(_t: number, dt: number) {
    const open = this.open();
    const near = Math.hypot(this.game.player.position.x - CX, this.game.player.position.z - CZ) < 600;
    for (const p of this.people) {
      p.m.object.visible = open;
      if (!open || !near) continue;
      if (p.route.length >= 2) this.movePerson(p, dt);
      p.m.update(dt);
    }
    if (this.thief) this.thief.object.visible = this.thiefActive && open;
  }

  private startShift() {
    if (this.restocking || !this.open()) return;
    this.restocking = true; this.shiftLeft = SHIFT_LEN; this.chain = 0; this.towFlash = 0;
    for (const t of this.trolleys) t.hooked = false;
    this.pTitle.textContent = 'TROLLEY TOW';
    this.panel.style.display = 'block';
    this.game.bus.emit('toast', { big: 'TROLLEY TOW SHIFT', small: 'Hook trolleys in rack order - chain of 3 banks the till' });
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, RACK_Z) });
  }

  private hook(i: number) {
    if (!this.restocking || i < 0 || i >= this.trolleys.length || this.trolleys[i].hooked) return;
    if (i === this.chain) {
      this.trolleys[i].hooked = true; this.chain++;
      this.towFlash = 1;
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/drop_002.ogg', { volume: 0.45, position: new THREE.Vector3(this.trolleys[i].x, 1, RACK_Z) });
      if (this.chain === 3) {
        this.game.bus.emit('cash', { amount: PAY.petty, reason: 'trolley chain of three' });
        this.game.bus.emit('toast', { big: 'CHAIN OF THREE', small: `Banked - +${PAY.petty} dollars` });
      } else if (this.chain >= 6) {
        this.game.bus.emit('cash', { amount: PAY.job, reason: 'full trolley chain' });
        this.game.bus.emit('toast', { big: 'FULL CHAIN BANKED', small: `All 6 chained - +${PAY.job} dollars` });
        this.finishShift(true); return;
      }
    } else {
      this.chain = 0; this.shiftLeft = Math.max(0, this.shiftLeft - 10);
      for (const t of this.trolleys) t.hooked = false;
      this.game.bus.emit('toast', { big: 'CHAIN BROKEN', small: 'Wrong trolley - 10 seconds lost' });
    }
  }

  private finishShift(pay: boolean) {
    const was = this.restocking;
    this.restocking = false; this.chain = 0;
    for (const t of this.trolleys) t.hooked = false;
    this.panel.style.display = 'none';
    if (was && !pay) this.game.bus.emit('toast', { big: 'SHIFT OVER', small: 'Unchained trolleys roll back to the rack' });
  }

  private updateChainVisuals(t: number) {
    for (let i = 0; i < this.trolleys.length; i++) {
      const tr = this.trolleys[i];
      const roll = this.restocking && tr.hooked ? Math.sin(t * 3.2 + tr.phase) * 0.06 : Math.sin(t * 1.1 + tr.phase) * 0.12;
      tr.mesh.position.set(tr.x + roll, 0, RACK_Z + (this.restocking && tr.hooked ? -0.25 : 0));
    }
    for (let i = 0; i < this.chainLinks.length; i++) {
      const link = this.chainLinks[i];
      const on = this.restocking && this.trolleys[i]?.hooked && this.trolleys[i + 1]?.hooked;
      link.visible = on;
      if (on) {
        link.position.set((this.trolleys[i].mesh.position.x + this.trolleys[i + 1].mesh.position.x) / 2, 0.92, RACK_Z - 0.25);
        link.scale.set(Math.abs(this.trolleys[i + 1].mesh.position.x - this.trolleys[i].mesh.position.x), 1, 1);
      }
    }
    this.towFlash = Math.max(0, this.towFlash - 0.04);
    this.lampMat.emissiveIntensity = 1.1 + (this.restocking ? 0.6 + Math.sin(t * 5) * 0.35 : 0.25) + this.towFlash * 2;
  }

  private buyBasket() {
    const price = 10 + Math.round(Math.random() * 20);
    if (this.game.player.cash < price) { this.game.bus.emit('toast', { big: 'BASKET', small: `${price} dollars at the till` }); return; }
    this.game.bus.emit('cash', { amount: -price, reason: 'supermarket basket' });
    this.hasBag = true;
    this.game.player.health = Math.min(100, this.game.player.health + 10);
    this.game.bus.emit('toast', { big: 'BASKET!', small: `${price} dollars - +10 HP, bag in hand` });
  }

  private startThief() {
    this.thiefActive = true; this.thiefT = 30;
    this.thiefX = AISLE_U[Math.floor(Math.random() * AISLE_U.length)];
    if (this.thief) {
      this.thief.object.position.set(this.X(this.thiefX - 1.5), FY, this.Z(-7));
      this.thief.object.visible = true;
      this.thief.whenReady.then(() => this.thief?.play('run', 0)).catch(() => {});
    }
    this.game.bus.emit('toast', { big: 'SHOPLIFTER!', small: 'Catch them down the aisle - 50 dollars' });
  }

  update(dt: number) {
    const p = this.game.player.position;
    if (Math.hypot(p.x - CX, p.z - CZ) > 600) return;
    this.visible = this.room.group.visible;
    const nearRoom = Math.hypot(p.x - CX, p.z - CZ) < 150;
    if (nearRoom) this.game.frameBlips.push({ x: CX, z: CZ, color: '#7fe8d8' });
    this.signMat.emissiveIntensity = 1.1 + this.game.gfx.night * 0.4;
    this.updateChainVisuals(this.game.time);
    if (this.restocking) {
      this.shiftLeft -= dt;
      if (this.shiftLeft <= 0) { this.finishShift(false); this.pBody.textContent = ''; }
      else {
        this.pBody.textContent = `Chain ${this.chain}/6 - next trolley ${this.chain + 1} - ${Math.ceil(this.shiftLeft)} s left`;
        this.pFill.style.width = `${Math.max(0, (this.shiftLeft / SHIFT_LEN) * 100)}%`;
        if (this.chain < 6 && this.trolleys[this.chain]) this.game.frameBlips.push({ x: this.trolleys[this.chain].x, z: RACK_Z, color: '#ffd23f' });
      }
    }
    if (this.thiefActive && this.thief) {
      this.thiefT -= dt;
      this.thief.object.position.z += 3.4 * dt;
      this.thief.object.rotation.y = 0;
      this.thief.update(dt);
      this.game.frameBlips.push({ x: this.thief.object.position.x, z: this.thief.object.position.z, color: '#ff4040' });
      if (this.dist(this.thief.object.position.x, this.thief.object.position.z) < 2.2) {
        this.thiefActive = false; this.thief.object.visible = false;
        this.game.bus.emit('cash', { amount: 50, reason: 'caught shoplifter' });
        this.game.bus.emit('toast', { big: 'GOT THEM!', small: 'Shoplifter caught - +50 dollars' });
        this.nextShoplift = 120 + Math.random() * 60;
      } else if (this.thiefT <= 0 || this.thief.object.position.z > this.Z(7.5)) {
        this.thiefActive = false; this.thief.object.visible = false;
        this.game.bus.emit('toast', { big: 'GONE!', small: 'The shoplifter slipped out' });
        this.nextShoplift = 120 + Math.random() * 60;
      }
    } else if (this.open() && !this.game.player.vehicle && Math.hypot(p.x - CX, p.z - CZ) < 600) {
      this.nextShoplift -= dt;
      if (this.nextShoplift <= 0) this.startThief();
    }
    if (this.game.player.vehicle || this.game.dead) { this.hint.style.opacity = '0'; return; }
    if (!this.open()) {
      const near = Math.hypot(p.x - CX, p.z - CZ) < 60;
      if (this.lastHud !== (near ? 'closed' : '')) { this.lastHud = near ? 'closed' : ''; this.hint.textContent = near ? 'HARBOURVIEW SUPERMARKET - CLOSED (07:00-23:00)' : ''; this.hint.style.opacity = near ? '1' : '0'; }
      return;
    }
    let nearCheckout: { x: number; z: number } | null = null;
    for (const c of this.checkouts) if (this.dist(c.x, c.z - 1.3) < 2.6) { nearCheckout = c; break; }
    if (nearCheckout && this.game.input.pressed('KeyE')) this.buyBasket();
    this.hint.textContent = nearCheckout ? `E - Buy a basket - 10-30 dollars - +10 HP${this.hasBag ? ' - BAG IN HAND' : ''}` : '';
    this.hint.style.opacity = this.hint.textContent ? '1' : '0';
    const interact = (this.game as any).interact;
    if (!interact?.offer) return;
    if (!this.restocking && this.dist(CX, RACK_Z) < 14) {
      interact.offer({ id: 'harbourview-tow-start', x: CX, y: 1, z: RACK_Z, r: 14, priority: 4,
        label: `Trolley Tow shift - 2 min - chain of 3 pays ${PAY.petty}, all 6 pays ${PAY.job}`, act: () => this.startShift() });
    }
    if (this.restocking) {
      for (let i = 0; i < this.trolleys.length; i++) {
        const t = this.trolleys[i];
        if (!t.hooked && this.dist(t.x, RACK_Z) < 3.2) {
          interact.offer({ id: `harbourview-hook-${i}`, x: t.x, y: 1, z: RACK_Z, r: 3.2, priority: i === this.chain ? 6 : 3,
            label: i === this.chain ? `Hook trolley ${i + 1} - next in chain` : `Hook trolley ${i + 1} - breaks the chain`,
            act: () => this.hook(i) });
        }
      }
    }
  }

  dispose() {
    this.restocking = false;
    if (this.parkedCar && !this.parkedCar.destroyed && this.game.player.vehicle !== this.parkedCar) { try { this.game.removeVehicle(this.parkedCar); } catch { /* gone */ } }
    this.parkedCar = null;
    this.hint.remove(); this.panel.remove();
    if (this.frontGroup) {
      this.game.gfx.scene.remove(this.frontGroup);
      this.frontGroup.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    }
    this.lampMat?.dispose(); this.signMat?.dispose();
    delete (this.game as any).supermarket;
  }
}

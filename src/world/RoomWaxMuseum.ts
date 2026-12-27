/**
 * S3668 - The Wax Museum: 22 x 13 m walk-in at block centre (287, 205), north
 * door at (287, 197) facing -z, ground y 0. Marble-front hall with a mirror
 * arch porch, lettered WAX MUSEUM sign and one parked real car at the kerb bay.
 * The mirror hall turns the legend: a central mirror arch turns to face one
 * wax figure at a time and dwells on it. A pose only counts while the mirror
 * faces that figure - swapping a turned-away figure costs a 10 s lockout.
 * Two clean poses pay PAY.job. Gift-shop replica coin: 10 dollars, +10 HP.
 * Open 10:00-21:00. Procedural only.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import { mats } from '../render/Mats';
import { props } from '../render/PropKit';
import { Room, doorMaterial, pane, glowPanel, dropInteriors } from './Interiors';
import { DressKit, sharedDressMaterial } from './DressKit';
import { roomShell } from './RoomShell';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { PAY } from '../systems/Bank';
import { charge } from '../core/Wallet';

const CX = 287, CZ = 205;
const W = 22, D = 13, FY = 0.18, H = 3.6;
const HW = W / 2, HD = D / 2;
const MARBLE = 0xe8e4d8, MARBLE_D = 0xcfc8b8, GOLD = 0xd9a441, GOLD_D = 0x9a7020;
const PLINTH = 0x8a7a62, WALL = 0x3d2f45, WALL_D = 0x2c2133;
const MIRROR_C = 0xcfe8f0, PINK = 0xff5ad0, TEAL = 0x2ab8c8, WOOD = 0x8a6a42, WOOD_D = 0x5e4630;
const COIN_PRICE = 10, LOCKOUT = 10, DWELL = 5;
const NAMES = ['Harbour Fisher', 'Dock Racer', 'Neon Strip DJ', 'Lighthouse Keeper'];
const COATS = [0x2a6ab8, 0xd83a3a, 0x9a4ad8, 0x2a8a6a];
const ACC_COLS = [0xffd23f, 0xff5a3a, 0x2ab8c8];

interface Person { model: CharacterModel; phase: number; homeYaw: number; }
interface Fig { x: number; z: number; yaw: number; acc: number; }

export class RoomWaxMuseum implements System {
  static anchor = { x: CX, z: CZ, r: 55 };
  private disposed = false;
  private root!: THREE.Group;
  private room!: Room;
  private car: Vehicle | null = null;
  private hint: HTMLDivElement;
  private lastHint = '';
  private glowMat!: THREE.MeshStandardMaterial;
  private kitMat: THREE.MeshStandardMaterial | null = null;
  private people: Person[] = [];
  private figs: Fig[] = [
    { x: CX - 7.5, z: CZ - 3.6, yaw: 0, acc: 0 },
    { x: CX - 2.5, z: CZ + 3.6, yaw: Math.PI, acc: 1 },
    { x: CX + 2.5, z: CZ - 3.6, yaw: 0, acc: 2 },
    { x: CX + 7.5, z: CZ + 3.6, yaw: Math.PI, acc: 0 },
  ];
  private mirror: THREE.Group | null = null;
  private mirrorYaw = 0;
  private mirrorTarget = 0;
  private dwellT = 0;
  private posed: boolean[] = [false, false, false, false];
  private lockUntil: number[] = [0, 0, 0, 0];
  private deskPos = { x: CX + 8.8, z: CZ - 4.2 };
  private giftPos = { x: CX - 8.8, z: CZ + 4.2 };
  private coinCooldownUntil = 0;
  private visible = false;
  private dimmed = false;
  private accs: THREE.InstancedMesh | null = null;
  private myGeos: THREE.BufferGeometry[] = [];
  private blip = { x: CX, z: CZ, color: '#ff9fe4', size: 8 };
  private dummy = new THREE.Object3D();
  private col = new THREE.Color();

  constructor(private game: Game) {
    (game as any).waxMuseum = this;
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffd9f5;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;text-align:center';
    game.hud.region('bc').appendChild(this.hint);
    this.build();
    this.buildPeople();
  }

  busy() { return this.posed.some((p) => p); }

  debug() {
    return { active: this.open(), visible: this.visible, figures: this.figs.length,
      facing: this.mirrorTarget, clean: this.posed.filter(Boolean).length,
      tod: +this.game.gfx.timeOfDay.toFixed(2) };
  }

  private X(u: number) { return CX + u; }
  private Z(v: number) { return CZ + v; }
  private open() { const h = this.game.gfx.timeOfDay; return h >= 10 && h < 21; }
  private dist(x: number, z: number) { const p = this.game.player.position; return Math.hypot(p.x - x, p.z - z); }
  private facing(i: number) {
    const want = Math.atan2(this.figs[i].x - CX, this.figs[i].z - CZ);
    let d = want - this.mirrorYaw;
    while (d > Math.PI) d -= Math.PI * 2;
    while (d < -Math.PI) d += Math.PI * 2;
    return Math.abs(d) < 0.35;
  }
  private setHint(s: string) {
    if (s === this.lastHint) return;
    this.lastHint = s;
    this.hint.textContent = s;
    this.hint.style.opacity = s ? '1' : '0';
  }

  private build() {
    this.glowMat = mats.unique({ color: 0x5a2a4a, emissive: 0xff5ad0, emissiveIntensity: 1.1, roughness: 0.3, metalness: 0.5 });
    const root = new THREE.Group(); root.name = 'waxmuseum-root'; this.root = root; this.game.gfx.scene.add(root);
    const r = new Room('Havoc Bay Wax Museum', this.game.world, root, 0xffe8c8);
    this.room = r;
    const k = r.kit;
    for (let i = 0; i < 11; i++) for (let j = 0; j < 7; j++)
      k.box(this.X(-HW + 1 + i * 2), FY, this.Z(-HD + 1 + j * 2), 2, 0.02, 2, (i + j) % 2 ? MARBLE : MARBLE_D, 0, 0, 0);
    k.box(CX, FY, this.Z(HD), W, H, 0.15, WALL);
    r.solid(CX, FY, this.Z(HD), HW, H / 2, 0.08);
    for (const s of [-1, 1]) {
      k.box(this.X(s * 7.2), FY, this.Z(-HD), 7.6, H, 0.15, WALL);
      r.solid(this.X(s * 7.2), FY, this.Z(-HD), 3.8, H / 2, 0.08);
      k.box(this.X(s * 4.6), FY, this.Z(-HD), 2.6, 1.1, 0.15, WALL);
      k.box(this.X(s * 4.6), FY + 2.5, this.Z(-HD), 2.6, H - 2.5, 0.15, WALL);
      pane(r.ext, this.X(s * 4.6), FY + 1.1, this.Z(-HD), 2.6, 1.4, 0.03, 'waxmuseum-glass');
      r.window(this.X(s * 4.6), FY + 1.8, this.Z(-HD), 0, -1, 1.3);
      r.impostor(glowPanel(this.X(s * 4.6), FY + 1.1, this.Z(-HD - 0.25), 2.6, 1.4, 0.02, 0xff9fe4, 'waxmuseum-impostor'));
    }
    k.box(CX, FY + 2.7, this.Z(-HD), 2.4, H - 2.7, 0.15, WALL);
    r.solid(CX, FY + 2.7, this.Z(-HD), 1.2, (H - 2.7) / 2, 0.08);
    for (const s of [-1, 1]) { k.box(this.X(s * HW), FY, CZ, 0.15, H, D, WALL_D); r.solid(this.X(s * HW), FY, CZ, 0.08, H / 2, HD); }
    r.ceiling(CX - HW, CZ - HD, CX + HW, CZ + HD, FY + H, 0xe8e0d0, true);
    for (const [u, v] of [[-8, -4], [0, -4], [8, -4], [0, 4]] as [number, number][]) r.lamp(this.X(u), FY + H - 0.25, this.Z(v), 4.4);
    // Four wax legends on plinths, each with a lamp on the shared mirror glow material.
    const lampGeo = new THREE.BoxGeometry(0.16, 0.1, 0.16); this.myGeos.push(lampGeo);
    for (let i = 0; i < this.figs.length; i++) {
      const f = this.figs[i];
      k.box(f.x, FY, f.z, 1.3, 0.45, 1.3, PLINTH);
      k.box(f.x, FY + 0.45, f.z, 1.34, 0.06, 1.34, GOLD);
      r.solid(f.x, FY, f.z, 0.65, 0.22, 0.65);
      k.box(f.x, FY + 1.05, f.z + (f.yaw === 0 ? 0.85 : -0.85), 0.7, 0.32, 0.05, GOLD);
      const lamp = new THREE.Mesh(lampGeo, this.glowMat);
      lamp.position.set(f.x, FY + 2.3, f.z); lamp.castShadow = false; lamp.name = `waxmuseum-plinth-lamp-${i}`; r.group.add(lamp);
    }
    this.buildFigures(r);
    this.buildMirrorArch(r);
    // Mirror hall on the west wall.
    for (let i = 0; i < 3; i++) {
      const z = this.Z(-4 + i * 4);
      k.box(this.X(-HW + 0.12), FY + 1.6, z, 0.06, 1.9, 2.2, MIRROR_C, 0, 0, 1);
      k.box(this.X(-HW + 0.18), FY + 0.2, z, 0.08, 0.15, 2.3, GOLD_D);
    }
    // Guide desk (north-east) and gift shop counter (south-west).
    k.box(this.deskPos.x, FY, this.deskPos.z, 2.6, 0.85, 0.8, WOOD);
    k.box(this.deskPos.x, FY + 0.85, this.deskPos.z, 2.7, 0.06, 0.9, GOLD_D);
    k.lump(this.deskPos.x - 0.7, FY + 0.91, this.deskPos.z, 0.22, 0.12, 0.2, PINK);
    k.lump(this.deskPos.x + 0.6, FY + 0.91, this.deskPos.z, 0.18, 0.14, 0.18, 0xffd23f);
    r.solid(this.deskPos.x, FY, this.deskPos.z, 1.3, 0.42, 0.4);
    r.lamp(this.deskPos.x, FY + 2.2, this.deskPos.z, 3.4);
    r.look(this.deskPos.x, FY, this.deskPos.z - 1.2, Math.PI);
    k.box(this.giftPos.x, FY, this.giftPos.z, 2.6, 0.85, 0.8, WOOD_D);
    k.box(this.giftPos.x, FY + 0.85, this.giftPos.z, 2.7, 0.06, 0.9, GOLD);
    for (let i = 0; i < 3; i++) k.lump(this.giftPos.x - 0.8 + i * 0.8, FY + 0.91, this.giftPos.z, 0.16, 0.09, 0.16, [0xffd23f, PINK, TEAL][i], 0, 1.2);
    r.solid(this.giftPos.x, FY, this.giftPos.z, 1.3, 0.42, 0.4);
    r.lamp(this.giftPos.x, FY + 2.2, this.giftPos.z, 3.4);
    r.look(this.giftPos.x, FY, this.giftPos.z - 1.2, Math.PI);
    // Photo corner (south-east).
    k.box(this.X(8.2), FY, this.Z(5.9), 2.6, 2.6, 0.1, PINK);
    k.prism(this.X(8.2), FY, this.Z(4.6), 0.28, 1.9, GOLD, 8);
    k.box(this.X(8.2), FY + 1.9, this.Z(4.6), 0.55, 0.1, 0.55, 0xfff0c0, 0, 0, 1.6);
    k.box(this.X(8.2), FY, this.Z(4.6), 0.7, 0.02, 0.7, GOLD, 0, 0, 0.5);
    r.lamp(this.X(8.2), FY + 2.4, this.Z(4.6), 3.2);
    r.door('swing', CX, FY, this.Z(-HD), 0, -1, 2.4, 2.6, doorMaterial(), PINK);
    r.tick = (t, dt) => this.tickRoom(t, dt);
    r.finish(new THREE.Vector3(CX - HW, FY, CZ - HD), new THREE.Vector3(CX + HW, FY + H, CZ + HD),
      { x: this.deskPos.x, y: FY, z: this.deskPos.z, yaw: Math.PI }, { x: CX, z: this.Z(-HD), nx: 0, nz: -1, dist: 35 });
    this.room.group.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh && !this.kitMat && m.name.startsWith('interior-Havoc Bay Wax Museum@')) this.kitMat = m.material as THREE.MeshStandardMaterial;
    });
    const sk = new DressKit(256);
    sk.box(CX, FY + H, CZ, W + 0.3, 0.12, D + 0.3, WALL_D);
    roomShell(r, sk, 0x6a4a72, true, 2);
    sk.flush(r.ext, 'waxmuseum-shell', sharedDressMaterial(), 420, true);
    this.buildFront(r);
    // Exactly 6 PropKit props, on the porch north of the door, clear of lanes.
    const zf = this.Z(-HD);
    props.add(r.ext, 'sign', { x: CX, z: zf - 0.5, rotY: Math.PI, scale: 1.4, text: 'WAX MUSEUM', color: PINK });
    props.add(r.ext, 'lamp', { x: CX - 7, z: zf - 2.5 });
    props.add(r.ext, 'floodlight', { x: CX + 7, z: zf - 2.5, rotY: Math.PI });
    props.add(r.ext, 'stall', { x: CX - 9.5, z: zf - 5.5, rotY: Math.PI, text: 'GIFT SHOP', color: PINK });
    props.add(r.ext, 'desk', { x: CX + 9.5, z: zf - 5.5, rotY: Math.PI, text: 'TICKETS' });
    props.add(r.ext, 'cones', { x: CX - 12, z: zf - 8, rotY: 0.3, color: 0xd8322a });
    try {
      const v = this.game.spawnVehicle('sedan', new THREE.Vector3(CX - 12, 0.9, 170.5), Math.PI / 2, PINK);
      v.input.handbrake = true; this.car = v;
    } catch { this.car = null; }
  }

  /** Marble-front hall with a mirror arch porch: one vertex-colour merged mesh. */
  private buildFront(r: Room) {
    const zf = this.Z(-HD) - 0.1;
    const parts: THREE.BufferGeometry[] = [];
    const col = new THREE.Color();
    const part = (hex: number, x: number, y: number, z: number, w: number, h: number, d: number, rz = 0, rx = 0) => {
      const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
      if (rz) g.rotateZ(rz); if (rx) g.rotateX(rx);
      g.translate(x, y, z);
      const n = g.getAttribute('position').count;
      const arr = new Float32Array(n * 3); col.setHex(hex);
      for (let i = 0; i < n; i++) { arr[i * 3] = col.r; arr[i * 3 + 1] = col.g; arr[i * 3 + 2] = col.b; }
      g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
      parts.push(g);
    };
    for (let i = 0; i < 11; i++) part(i % 2 ? MARBLE : MARBLE_D, this.X(-10 + i * 2), FY + H / 2, zf, 1.9, H, 0.08);
    for (const y of [1.15, 2.3, 3.5]) part(GOLD, CX, FY + y, zf - 0.02, W, 0.18, 0.09);
    part(GOLD, CX, FY + 2.72, zf - 0.03, 3.4, 0.3, 0.1);
    part(GOLD, CX - 1.3, FY + 1.35, zf - 0.03, 0.3, 2.7, 0.1);
    part(GOLD, CX + 1.3, FY + 1.35, zf - 0.03, 0.3, 2.7, 0.1);
    part(MIRROR_C, CX, FY + 1.35, zf - 0.04, 0.12, 2.2, 0.06); // mirror strip above the door
    for (const s of [-1, 1]) {
      part(PINK, this.X(s * 3.2), FY + 1.5, this.Z(-HD) - 2.2, 0.28, 3.0, 0.28); // mirror arch porch posts
      part(GOLD, this.X(s * 3.2), FY + 3.05, this.Z(-HD) - 2.2, 0.4, 0.2, 0.4);
    }
    part(PINK, CX, FY + 3.15, this.Z(-HD) - 2.2, 6.8, 0.22, 0.22); // porch arch beam
    part(MARBLE_D, CX, FY + 3.35, this.Z(-HD) - 1.6, 8.4, 0.08, 4.2, 0, -0.22); // porch roof
    for (const x of [-8, -4, 4, 8]) part(GOLD_D, this.X(x), FY + 0.5, this.Z(-HD) - 2.2, 0.12, 1.0, 0.12);
    part(GOLD_D, CX, FY + 0.5, this.Z(-HD) - 2.2, 16.4, 0.1, 0.1);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.myGeos.push(geo);
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.6 }));
    mesh.name = 'waxmuseum-front'; mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    r.ext.add(mesh);
  }

  /** Central mirror arch: two posts, beam and mirror panel, all on the glow material. */
  private buildMirrorArch(r: Room) {
    const g = new THREE.Group(); g.name = 'waxmuseum-mirror-arch'; g.position.set(CX, FY, CZ); r.group.add(g);
    const mk = (w: number, h: number, d: number, x: number, y: number, z: number) => {
      const geo = new THREE.BoxGeometry(w, h, d); this.myGeos.push(geo);
      const m = new THREE.Mesh(geo, this.glowMat); m.position.set(x, y, z); m.castShadow = false; g.add(m);
    };
    mk(0.18, 2.6, 0.18, -1.6, 1.3, 0);
    mk(0.18, 2.6, 0.18, 1.6, 1.3, 0);
    mk(3.6, 0.22, 0.22, 0, 2.7, 0);
    mk(3.0, 1.9, 0.06, 0, 1.55, 0.14); // the mirror itself, facing +z at yaw 0
    mk(3.2, 0.12, 0.12, 0, 2.55, 0.14);
    this.mirror = g;
  }

  /** One InstancedMesh for the 4 wax bodies, one for heads, one for accessories. */
  private buildFigures(r: Room) {
    const leg = new THREE.BoxGeometry(0.44, 0.85, 0.26); leg.translate(0, 0.42, 0);
    const torso = new THREE.BoxGeometry(0.64, 0.78, 0.34); torso.translate(0, 1.24, 0);
    const armL = new THREE.BoxGeometry(0.15, 0.7, 0.2); armL.translate(-0.4, 1.28, 0);
    const armR = new THREE.BoxGeometry(0.15, 0.7, 0.2); armR.translate(0.4, 1.28, 0);
    const bodyGeo = mergeGeometries([leg, torso, armL, armR], false)!;
    [leg, torso, armL, armR].forEach((g) => g.dispose());
    this.myGeos.push(bodyGeo);
    const figMat = mats.std({ roughness: 0.55 });
    const bodies = new THREE.InstancedMesh(bodyGeo, figMat, this.figs.length);
    bodies.name = 'waxmuseum-figures';
    for (let i = 0; i < this.figs.length; i++) {
      const f = this.figs[i];
      this.dummy.position.set(f.x, FY + 0.51, f.z); this.dummy.rotation.set(0, f.yaw, 0); this.dummy.scale.setScalar(1);
      this.dummy.updateMatrix(); bodies.setMatrixAt(i, this.dummy.matrix); bodies.setColorAt(i, this.col.setHex(COATS[i]));
    }
    bodies.instanceMatrix.needsUpdate = true;
    if (bodies.instanceColor) bodies.instanceColor.needsUpdate = true;
    r.group.add(bodies);
    const hHead = new THREE.SphereGeometry(0.18, 10, 8); hHead.translate(0, 1.88, 0);
    const hNose = new THREE.BoxGeometry(0.07, 0.09, 0.12); hNose.translate(0, 1.88, 0.19);
    const headGeo = mergeGeometries([hHead, hNose], false)!;
    [hHead, hNose].forEach((g) => g.dispose());
    this.myGeos.push(headGeo);
    const heads = new THREE.InstancedMesh(headGeo, mats.std({ color: 0xe8c39a, roughness: 0.55 }), this.figs.length);
    heads.name = 'waxmuseum-heads';
    for (let i = 0; i < this.figs.length; i++) {
      const f = this.figs[i];
      this.dummy.position.set(f.x, FY + 0.51, f.z); this.dummy.rotation.set(0, f.yaw, 0); this.dummy.scale.setScalar(1);
      this.dummy.updateMatrix(); heads.setMatrixAt(i, this.dummy.matrix);
    }
    heads.instanceMatrix.needsUpdate = true;
    r.group.add(heads);
    const accGeo = new THREE.ConeGeometry(0.2, 0.42, 8); this.myGeos.push(accGeo);
    const accs = new THREE.InstancedMesh(accGeo, figMat, this.figs.length);
    accs.name = 'waxmuseum-accessories';
    r.group.add(accs);
    this.accs = accs;
    this.placeAccessories();
  }

  private placeAccessories() {
    if (!this.accs) return;
    const accs = this.accs;
    for (let i = 0; i < this.figs.length; i++) {
      const f = this.figs[i];
      this.dummy.position.set(f.x, FY + 2.42, f.z); this.dummy.rotation.set(0, f.yaw, 0);
      this.dummy.scale.set(f.acc === 0 ? 1 : f.acc === 1 ? 1.7 : 0.55, f.acc === 1 ? 0.55 : f.acc === 2 ? 1.35 : 1, f.acc === 0 ? 1 : f.acc === 1 ? 1.7 : 0.55);
      this.dummy.updateMatrix(); accs.setMatrixAt(i, this.dummy.matrix); accs.setColorAt(i, this.col.setHex(ACC_COLS[f.acc]));
    }
    accs.instanceMatrix.needsUpdate = true;
    if (accs.instanceColor) accs.instanceColor.needsUpdate = true;
  }

  private person(female: boolean, x: number, z: number, yaw: number): CharacterModel {
    const m = new CharacterModel(female ? MODELS.woman : MODELS.man);
    m.applyLook(randomLook('casual', female, () => 0.15 + this.people.length * 0.13));
    m.object.position.set(x, FY, z); m.object.rotation.y = yaw; m.object.visible = false;
    this.room.group.add(m.object);
    m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
    this.people.push({ model: m, phase: this.people.length * 1.37, homeYaw: yaw });
    return m;
  }

  private buildPeople() {
    this.person(false, this.deskPos.x, this.deskPos.z + 1.2, Math.PI);
    this.person(true, this.giftPos.x, this.giftPos.z + 1.2, Math.PI);
    this.person(false, this.X(-1.5), this.Z(1.6), 0.5);
  }

  private tickRoom(t: number, dt: number) {
    const open = this.open();
    const near = Math.hypot(this.game.player.position.x - CX, this.game.player.position.z - CZ) < 300;
    for (const p of this.people) {
      p.model.object.visible = open;
      if (!open || !near) continue;
      p.model.update(dt);
      p.model.object.rotation.y = p.homeYaw + Math.sin(t * 0.35 + p.phase) * 0.1;
    }
  }

  private poseFigure(i: number) {
    if (!this.open() || this.game.time < this.lockUntil[i] || this.posed[i]) return;
    const f = this.figs[i];
    if (this.facing(i)) {
      f.acc = (f.acc + 1) % 3;
      this.placeAccessories();
      this.posed[i] = true;
      const clean = this.posed.filter(Boolean).length;
      this.game.bus.emit('toast', { big: 'CLEAN POSE', small: `${NAMES[i]} - mirror facing - ${clean}/2` });
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5 });
      if (clean >= 2) {
        this.posed = [false, false, false, false];
        this.game.bus.emit('cash', { amount: PAY.job, reason: 'wax museum mirror hall - 2 clean poses' });
        this.game.bus.emit('toast', { big: 'MIRROR HALL BANKED!', small: `2 clean poses: +${PAY.job} dollars` });
      }
    } else {
      this.lockUntil[i] = this.game.time + LOCKOUT;
      this.game.bus.emit('toast', { big: 'TURNED AWAY', small: `${NAMES[i]} - mirror not facing - ${LOCKOUT} s lockout, pose on the turn` });
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5 });
    }
  }

  private ringBell() {
    this.mirrorTarget = (this.mirrorTarget + 1) % this.figs.length;
    this.dwellT = 0;
    this.game.bus.emit('toast', { big: 'MIRROR BELL', small: `The mirror turns to ${NAMES[this.mirrorTarget]}` });
  }

  private buyCoin() {
    if (this.game.time < this.coinCooldownUntil) { this.game.bus.emit('toast', { big: 'GIFT SHOP', small: 'Coin just bought - give the till a moment' }); return; }
    if (!charge(this.game, COIN_PRICE, 'wax museum replica coin')) { this.game.bus.emit('toast', { big: 'GIFT SHOP', small: `A replica coin is ${COIN_PRICE} dollars` }); return; }
    this.game.player.health = Math.min((this.game.player as any).maxHealth ?? 100, this.game.player.health + 10);
    this.coinCooldownUntil = this.game.time + 30;
    this.game.bus.emit('toast', { big: 'REPLICA COIN', small: '+10 HP - stamped with the museum seal' });
  }

  update(dt: number) {
    if (this.disposed || !this.room) return;
    const p = this.game.player.position;
    const dc = Math.hypot(p.x - CX, p.z - CZ);
    if (dc > 600) { this.setHint(''); return; }
    this.visible = this.room.group.visible;
    if (dc < 150) this.game.frameBlips.push(this.blip);
    // The mirror turns to the next legend, dwells, then turns on again.
    this.dwellT += dt;
    if (this.dwellT >= DWELL) { this.dwellT = 0; this.mirrorTarget = (this.mirrorTarget + 1) % this.figs.length; }
    const want = Math.atan2(this.figs[this.mirrorTarget].x - CX, this.figs[this.mirrorTarget].z - CZ);
    let off = want - this.mirrorYaw;
    while (off > Math.PI) off -= Math.PI * 2;
    while (off < -Math.PI) off += Math.PI * 2;
    this.mirrorYaw += Math.max(-1.4 * dt, Math.min(1.4 * dt, off));
    if (this.mirror) this.mirror.rotation.y = this.mirrorYaw;
    this.glowMat.emissiveIntensity = this.facing(this.mirrorTarget) ? 2.2 : 0.7 + this.game.gfx.night * 0.5;
    const dim = !this.open();
    if (dim !== this.dimmed) { this.dimmed = dim; if (this.kitMat) this.kitMat.color.setScalar(dim ? 0.32 : 1); }
    if (dc > 300 || this.game.player.vehicle || this.game.dead) { this.setHint(''); return; }
    if (!this.open()) { this.setHint(dc < 60 ? 'THE WAX MUSEUM - CLOSED (10:00-21:00)' : ''); return; }
    let nearFig = -1, bd = 3.2;
    for (let i = 0; i < this.figs.length; i++) { const d = this.dist(this.figs[i].x, this.figs[i].z); if (d < bd) { bd = d; nearFig = i; } }
    if (nearFig >= 0 && this.game.time < this.lockUntil[nearFig]) {
      this.setHint(`${NAMES[nearFig].toUpperCase()} - MIRROR LOCKOUT ${Math.ceil(this.lockUntil[nearFig] - this.game.time)} s`);
      return;
    }
    if (nearFig >= 0) {
      const faced = this.facing(nearFig);
      (this.game as any).interact?.offer({ id: `waxmuseum-pose-${nearFig}`, x: this.figs[nearFig].x, y: 1, z: this.figs[nearFig].z, r: 3.2, priority: 5,
        label: this.posed[nearFig] ? `${NAMES[nearFig]} posed - wait for the mirror` : faced ? `Pose ${NAMES[nearFig]} - mirror facing!` : `Pose ${NAMES[nearFig]} - mirror turned away, ${LOCKOUT} s`,
        act: () => this.poseFigure(nearFig) });
      this.setHint(faced ? `MIRROR FACING ${NAMES[nearFig].toUpperCase()} - POSE NOW` : `Wait for the mirror to turn to ${NAMES[nearFig]}`);
      return;
    }
    if (this.dist(this.deskPos.x, this.deskPos.z) < 3) {
      (this.game as any).interact?.offer({ id: 'waxmuseum-bell', x: this.deskPos.x, y: 1, z: this.deskPos.z, r: 3.5, priority: 4,
        label: `Ring the mirror bell - turn to ${NAMES[(this.mirrorTarget + 1) % this.figs.length]}`, act: () => this.ringBell() });
      this.setHint('Ring the bell to turn the mirror to the next legend');
      return;
    }
    if (this.dist(this.giftPos.x, this.giftPos.z) < 3) {
      (this.game as any).interact?.offer({ id: 'waxmuseum-coin', x: this.giftPos.x, y: 1, z: this.giftPos.z, r: 3.5, priority: 3,
        label: `Replica coin - ${COIN_PRICE} dollars, +10 HP`, act: () => this.buyCoin() });
      this.setHint('Gift shop - replica coin, 10 dollars');
      return;
    }
    this.setHint('');
  }

  dispose() {
    if (this.disposed) return; this.disposed = true;
    this.hint?.remove();
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) { try { this.game.removeVehicle(this.car); } catch { /* gone */ } }
    this.car = null;
    try { this.glowMat?.dispose(); } catch { /* already gone */ }
    for (const g of this.myGeos) { try { g.dispose(); } catch { /* already gone */ } }
    this.myGeos.length = 0;
    if (this.room) {
      try { dropInteriors((r) => r.group === this.room.group); } catch { /* no registry */ }
      for (const c of this.room.bodies) { try { this.game.world.removeCollider(c, false); } catch { /* gone */ } }
    }
    if (this.root) this.game.gfx.scene.remove(this.root);
    delete (this.game as any).waxMuseum;
  }
}

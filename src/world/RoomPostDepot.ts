/**
 * Post Depot (block centre 41, -123, north door 41, -131 facing -z, ground y 0).
 * A steel post front with a parcel-rack porch over the door, one parked delivery
 * van at the north kerb bay, and the Stamp Relay: the stamp arm sweeps the tray
 * and parcels are stamped only while it is over the tray. A missed tray costs
 * 10 s; 6 clean stamps bank PAY.job. Open 07:00-20:00. The interior sorting
 * room, its workers and the once-a-day locker pickup (+10 HP, 10 dollars) stay.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { mats } from '../render/Mats';
import type { Game, System } from '../core/Game';
import { Room, doorMaterial, pane, glowPanel } from './Interiors';
import { DressKit, sharedDressMaterial } from './DressKit';
import { roomShell } from './RoomShell';
import { canvasTex } from './Materials';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { props } from '../render/PropKit';
import { PAY } from '../systems/Bank';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';

const CX = 41, CZ = -123;
const W = 22, D = 13, FY = 0.18, H = 3.6;
const HW = W / 2, HD = D / 2;
const BLUE = 0x2456a8, BLUE_D = 0x163a74, AMBER = 0xd8a020, CARD = 0xb08a58, CARD_D = 0x7a5e36;
const STEEL_D = 0x5a646c, CONC = 0xb4b8b0, CONC_D = 0x8e928a, RED = 0xb03a3a;
const BELT_V = -2.5;
const CHUTE_U = [-6.5, -2.2, 2.2, 6.6];
const TRAY_X = 41, TRAY_Z = -134.2;
const SHIFT_TIME = 120, GOAL = 6, MISS_COST = 10, TRAY_HALF = 1.1;
const WORKERS = ['Mara', 'Theo', 'Ivy', 'Rook', 'Sana', 'Cole'];

interface Person { model: CharacterModel; phase: number; role: 'worker' | 'customer'; }
interface ParcelDef { x: number; y: number; z: number; yaw: number; s: number; col: number; }

export class RoomPostDepot implements System {
  static anchor = { x: CX, z: -134, r: 30 };
  private room!: Room;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private signMat!: THREE.MeshStandardMaterial;
  private kitMat: THREE.MeshStandardMaterial | null = null;
  private people: Person[] = [];
  private parcels!: THREE.InstancedMesh;
  private front = new THREE.Group();
  private armGroup = new THREE.Group();
  private armHead: THREE.Mesh | null = null;
  private trayParcel: THREE.Mesh | null = null;
  private lampMat = mats.unique({ color: 0x2a2118, emissive: 0xffb020, emissiveIntensity: 1 });
  private amberMat = mats.std({ color: AMBER, roughness: 0.5, metalness: 0.3 });
  private cars: Vehicle[] = [];
  private blip = { x: CX, z: CZ, color: '#6aa8ff', size: 8 };
  private shift: { stamped: number; left: number } | null = null;
  private armX = CX;
  private flash = 0;
  private lastTod = 0;
  private visible = false;
  private dimmed = false;
  private disposed = false;
  private frontGeos: THREE.BufferGeometry[] = [];

  constructor(private game: Game) {
    (game as any).postDepot = this;
    this.front.name = 'post-depot-front';
    game.gfx.scene.add(this.front);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.shift) this.endShift(false, 'The relay broke down'); });
    this.build();
    this.buildFront();
    this.buildPeople();
    this.spawnVan();
  }

  debug() {
    return { active: !!this.shift, visible: this.visible, x: CX, z: CZ, shift: this.shift ? `${this.shift.stamped}/${GOAL}` : '', open: this.open(), customers: this.people.length, tod: +this.game.gfx.timeOfDay.toFixed(2) };
  }

  private X(u: number) { return CX + u; }
  private Z(v: number) { return CZ + v; }
  private open() { const h = this.game.gfx.timeOfDay; return h >= 7 && h < 20; }
  private onFoot() { return !this.game.player.vehicle && !this.game.dead; }
  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }
  private sound(path: string) { (this.game as any).audio?.play(path, { volume: 0.5, position: new THREE.Vector3(TRAY_X, 1.5, TRAY_Z) }); }

  private boxParts(list: THREE.BufferGeometry[], w: number, h: number, d: number, x: number, y: number, z: number, ry = 0) {
    const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
    if (ry) g.rotateY(ry);
    g.translate(x, y, z);
    list.push(g);
  }
  private merged(list: THREE.BufferGeometry[], mat: THREE.Material, name: string) {
    const geo = mergeGeometries(list, false);
    list.forEach((g) => g.dispose());
    if (!geo) return;
    this.frontGeos.push(geo);
    const m = new THREE.Mesh(geo, mat);
    m.name = name; m.castShadow = false; m.receiveShadow = true;
    this.front.add(m);
  }

  private buildFront() {
    const blue: THREE.BufferGeometry[] = [], dark: THREE.BufferGeometry[] = [], amber: THREE.BufferGeometry[] = [];
    // steel post front: fascia, pilasters, canopy over the north door
    this.boxParts(blue, 16, 0.95, 0.3, CX, 3.35, -131.0);
    this.boxParts(blue, 0.55, 3.6, 0.55, 33.5, 1.8, -131.0);
    this.boxParts(blue, 0.55, 3.6, 0.55, 48.5, 1.8, -131.0);
    this.boxParts(blue, 16, 0.2, 3.4, CX, 2.95, -132.7);
    this.boxParts(blue, 0.9, 2.7, 0.9, 33.8, 1.35, -133.9);
    this.boxParts(blue, 0.9, 2.7, 0.9, 48.2, 1.35, -133.9);
    // dark steel: counter tray, rack frames, arm gantry, door trim base
    this.boxParts(dark, 7, 1.0, 1.3, TRAY_X, 0.5, TRAY_Z);
    this.boxParts(dark, 7.4, 0.08, 1.6, TRAY_X, 1.04, TRAY_Z);
    this.boxParts(dark, 8.4, 0.18, 0.2, TRAY_X, 2.66, TRAY_Z);
    for (const s of [-1, 1]) this.boxParts(dark, 0.15, 1.62, 0.15, TRAY_X + s * 4.2, 1.85, TRAY_Z);
    for (const rx of [33.8, 48.2]) {
      this.boxParts(dark, 2.2, 0.08, 0.6, rx, 0.5, -133.9);
      this.boxParts(dark, 2.2, 0.08, 0.6, rx, 1.2, -133.9);
      this.boxParts(dark, 2.2, 0.08, 0.6, rx, 1.9, -133.9);
      this.boxParts(dark, 0.12, 2.2, 0.12, rx - 1.05, 1.1, -133.9);
      this.boxParts(dark, 0.12, 2.2, 0.12, rx + 1.05, 1.1, -133.9);
    }
    // amber trim: canopy edge, door frame, rack fronts
    this.boxParts(amber, 16, 0.12, 0.1, CX, 2.82, -134.4);
    this.boxParts(amber, 0.15, 2.6, 0.12, 39.4, 1.3, -131.05);
    this.boxParts(amber, 0.15, 2.6, 0.12, 42.6, 1.3, -131.05);
    for (const rx of [33.8, 48.2]) for (const y of [0.55, 1.25, 1.95]) this.boxParts(amber, 2.24, 0.07, 0.08, rx, y, -134.25);
    this.merged(blue, mats.std({ color: BLUE, roughness: 0.45, metalness: 0.6 }), 'postdepot-front-blue');
    this.merged(dark, mats.std({ color: STEEL_D, roughness: 0.5, metalness: 0.7 }), 'postdepot-front-dark');
    this.merged(amber, this.amberMat, 'postdepot-front-amber');

    // one unique emissive material: stamp arm + counter lamps
    const lampGeos: THREE.BufferGeometry[] = [];
    for (let i = 0; i < 5; i++) this.boxParts(lampGeos, 0.22, 0.12, 0.08, 38 + i * 1.5, 1.16, -133.5);
    const lampGeo = mergeGeometries(lampGeos, false);
    lampGeos.forEach((g) => g.dispose());
    if (lampGeo) { this.frontGeos.push(lampGeo); const lamps = new THREE.Mesh(lampGeo, this.lampMat); lamps.name = 'postdepot-lamps'; this.front.add(lamps); }
    const armGeo = new THREE.BoxGeometry(1.1, 0.28, 0.35); this.frontGeos.push(armGeo);
    const carriage = new THREE.Mesh(armGeo, this.lampMat); carriage.name = 'postdepot-stamp-arm';
    const headGeo = new THREE.BoxGeometry(0.55, 0.55, 0.45); this.frontGeos.push(headGeo);
    this.armHead = new THREE.Mesh(headGeo, this.lampMat); this.armHead.position.y = -0.42;
    this.armGroup.add(carriage, this.armHead);
    this.armGroup.position.set(CX, 2.55, TRAY_Z);
    this.front.add(this.armGroup);
    const parcelGeo = new THREE.BoxGeometry(0.72, 0.46, 0.52); this.frontGeos.push(parcelGeo);
    this.trayParcel = new THREE.Mesh(parcelGeo, this.amberMat);
    this.trayParcel.name = 'postdepot-tray-parcel';
    this.trayParcel.position.set(TRAY_X - 2.4, 1.32, TRAY_Z);
    this.front.add(this.trayParcel);

    props.add(this.front, 'sign', { x: 33.2, z: -135.2, rotY: Math.PI, text: 'POST DEPOT', color: BLUE });
    props.add(this.front, 'lamp', { x: 48.8, z: -135.2, rotY: Math.PI, color: BLUE });
    props.add(this.front, 'floodlight', { x: 30.5, z: -134, rotY: Math.PI, color: AMBER });
    props.add(this.front, 'stall', { x: 35.5, z: -136.5, rotY: Math.PI, text: 'PARCELS', color: BLUE });
    props.add(this.front, 'desk', { x: 46.5, z: -135.8, rotY: Math.PI, text: 'STAMPS', color: BLUE });
    props.add(this.front, 'cones', { x: CX, z: -138.5, rotY: Math.PI, color: AMBER });
  }

  private spawnVan() {
    if (!('delivery' in VEHICLE_SPECS)) return;
    const v = this.game.spawnVehicle('delivery', new THREE.Vector3(CX, 0.9, -156.25), Math.PI / 2, BLUE);
    v.input.handbrake = true;
    this.cars.push(v);
  }

  private build() {
    const root = new THREE.Group(); root.name = 'postdepot-root'; this.game.gfx.scene.add(root);
    const r = new Room('Post Depot', this.game.world, root, 0xcfe2ff);
    this.room = r;
    const k = r.kit;
    for (let i = 0; i < 22; i++) for (let j = 0; j < 13; j++) {
      k.box(this.X(-HW + 0.5 + i), FY, this.Z(-HD + 0.5 + j), 1, 0.02, 1, (i + j) % 2 ? CONC : CONC_D, 0, 0, 4);
    }
    k.box(CX, FY, this.Z(HD), W, H, 0.15, 0xd8d4c8);
    r.solid(CX, FY, this.Z(HD), HW, H / 2, 0.08);
    for (const s of [-1, 1]) { k.box(this.X(s * HW), FY, CZ, 0.15, H, D, 0xd8d4c8); r.solid(this.X(s * HW), FY, CZ, 0.08, H / 2, HD); }
    k.box(this.X(-7.6), FY, this.Z(-HD), 8.4, H, 0.15, 0xd8d4c8);
    k.box(this.X(7.6), FY, this.Z(-HD), 8.4, H, 0.15, 0xd8d4c8);
    k.box(CX, FY + 2.6, this.Z(-HD), 2.4, H - 2.6, 0.15, 0xd8d4c8);
    r.solid(this.X(-7.6), FY, this.Z(-HD), 4.2, H / 2, 0.08);
    r.solid(this.X(7.6), FY, this.Z(-HD), 4.2, H / 2, 0.08);
    r.solid(CX, FY + 2.6, this.Z(-HD), 1.2, (H - 2.6) / 2, 0.08);
    for (const s of [-1, 1]) {
      k.box(this.X(s * 4.8), FY, this.Z(-HD), 2.4, 1.1, 0.15, 0xd8d4c8);
      k.box(this.X(s * 4.8), FY + 2.5, this.Z(-HD), 2.4, H - 2.5, 0.15, 0xd8d4c8);
      pane(r.ext, this.X(s * 4.8), FY + 1.1, this.Z(-HD), 2.4, 1.4, 0.03, 'postdepot-glass');
      r.window(this.X(s * 4.8), FY + 1.8, this.Z(-HD), 0, -1, 1.2);
      r.impostor(glowPanel(this.X(s * 4.8), FY + 1.1, this.Z(-HD - 0.25), 2.4, 1.4, 0.02, 0xffd9a0, 'postdepot-impostor'));
    }
    r.ceiling(CX - HW, CZ - HD, CX + HW, CZ + HD, FY + H, 0xf0f2ee, true);
    for (const u of [-8, -2.5, 3, 8.5]) for (const v of [-4, 0, 4]) r.panel(this.X(u), FY + H, this.Z(v), 1.6, 0.7, 4.6);

    k.box(CX, FY + 0.45, this.Z(BELT_V), 19.6, 0.9, 1.1, STEEL_D);
    k.box(CX, FY + 0.92, this.Z(BELT_V), 19.6, 0.06, 0.9, 0x2a2e32);
    for (let i = 0; i < 20; i++) k.box(this.X(-9.5 + i), FY + 0.9, this.Z(BELT_V), 0.1, 0.06, 0.9, 0x6a767e, 0, 1.0);
    for (const s of [-1, 1]) k.box(CX, FY + 1.05, this.Z(BELT_V + s * 0.55), 19.6, 0.08, 0.05, AMBER, 0, 0.6);
    k.box(this.X(-9.8), FY + 0.9, this.Z(BELT_V), 1.2, 0.7, 1.3, BLUE_D);
    k.box(this.X(9.8), FY + 0.9, this.Z(BELT_V), 1.2, 0.7, 1.3, BLUE_D);
    r.solid(CX, FY, this.Z(BELT_V), 9.8, 0.46, 0.56);
    k.box(this.X(9.2), FY + 0.02, this.Z(BELT_V + 1.3), 2.2, 0.02, 1.6, AMBER, 0, 0.4);
    k.box(this.X(9.2), FY + 0.04, this.Z(BELT_V + 1.3), 0.5, 0.02, 1.2, RED, 0, 0.6);

    CHUTE_U.forEach((u, ci) => {
      const x = this.X(u), z = this.Z(BELT_V + 2.4);
      k.box(x, FY, z, 2.6, 1.0, 1.4, [BLUE, BLUE_D, 0x2f6a4a, 0x7a4a8a][ci]);
      k.box(x, FY + 1.0, z, 2.8, 0.08, 1.6, STEEL_D);
      k.box(x, FY + 1.1, z, 2.0, 0.5, 1.0, CARD, 0, ci === 0 ? 0.5 : 0);
      k.box(x, FY + 1.35, z - 0.85, 2.2, 0.45, 0.05, [0xffd76a, 0x7fe8a0, 0xff9ad8, 0x9ac8ff][ci], 0, 0.7);
      r.solid(x, FY, z, 1.3, 0.5, 0.7);
      r.look(x, FY, this.Z(BELT_V + 1.2), Math.PI);
    });

    const defs: ParcelDef[] = [];
    for (let ri = 0; ri < 6; ri++) {
      const u = -8.5 + ri * 3.1, x = this.X(u), z = this.Z(5.5);
      k.box(x, FY, z, 2.4, 2.3, 0.6, STEEL_D);
      for (let lv = 0; lv < 3; lv++) {
        k.box(x, FY + 0.35 + lv * 0.7, z - 0.35, 2.3, 0.06, 0.5, 0x9aa4ac);
        for (let pi = 0; pi < 2; pi++) defs.push({ x: x - 0.55 + pi * 1.1, y: FY + 0.42 + lv * 0.7, z: z - 0.35, yaw: 0, s: 0.85, col: [CARD, CARD_D, 0xd8c8a8, 0xc8a878][(ri + lv + pi) % 4] });
      }
      r.solid(x, FY, z, 1.2, 1.15, 0.3);
      r.look(x, FY, this.Z(4.4), 0);
    }

    const desk = { x: this.X(7.6), z: this.Z(3.6) };
    k.box(desk.x, FY, desk.z, 3.4, 1.05, 1.1, BLUE);
    k.box(desk.x, FY + 1.05, desk.z, 3.6, 0.05, 1.3, 0x8a6844);
    k.box(desk.x - 1.1, FY + 1.1, desk.z, 0.6, 0.4, 0.5, 0x22262a);
    k.box(desk.x + 1.1, FY + 1.1, desk.z, 0.4, 0.2, 0.3, RED, 0, 0.8);
    r.solid(desk.x, FY, desk.z, 1.7, 0.52, 0.55);
    r.lamp(desk.x, FY + 2.3, desk.z, 3.6);
    for (let i = 0; i < 3; i++) { k.box(this.X(7.6), FY + 0.02, this.Z(4.6 + i * 0.9), 0.6, 0.02, 0.6, i === 0 ? AMBER : STEEL_D, 0, 0.4); r.seat(this.X(7.6), FY, this.Z(4.6 + i * 0.9), Math.PI); }

    for (let i = 0; i < 6; i++) {
      const v = -4 + i * 1.6;
      k.box(this.X(10.55), FY + 0.3 + Math.floor(i / 3) * 1.2, this.Z(v), 0.3, 1.05, 1.4, i === 2 ? AMBER : STEEL_D);
      k.box(this.X(10.4), FY + 0.3 + Math.floor(i / 3) * 1.2, this.Z(v), 0.05, 0.5, 0.9, 0x3a4248);
      k.box(this.X(10.4), FY + 0.55 + Math.floor(i / 3) * 1.2, this.Z(v), 0.05, 0.08, 0.08, 0xd8a838, 0, 1.0);
    }
    r.solid(this.X(10.55), FY, CZ, 0.15, 1.8, 4.9);
    r.look(this.X(9.4), FY, CZ, Math.PI / 2);

    for (const u of [-9.2, -7.6]) {
      const x = this.X(u), z = this.Z(4.4);
      k.prism(x - 0.45, FY, z, 0.32, 0.32, STEEL_D, 12);
      k.prism(x + 0.45, FY, z, 0.32, 0.32, STEEL_D, 12);
      k.box(x, FY + 0.55, z, 0.9, 0.06, 0.06, BLUE);
      k.box(x, FY + 0.85, z - 0.15, 0.4, 0.12, 0.2, 0x22262a);
      k.box(x, FY + 0.75, z + 0.35, 0.35, 0.06, 0.05, STEEL_D);
    }
    k.box(this.X(-8.4), FY, this.Z(5.4), 3.4, 0.06, 0.5, STEEL_D);
    k.box(this.X(-8.4), FY, this.Z(5.15), 0.06, 0.8, 0.5, STEEL_D); k.box(this.X(-8.4), FY, this.Z(5.65), 0.06, 0.8, 0.5, STEEL_D);
    r.solid(this.X(-8.4), FY, this.Z(5.4), 1.7, 0.04, 0.25);

    const geo = new THREE.BoxGeometry(0.72, 0.46, 0.52);
    const mat = mats.std({ roughness: 0.85, metalness: 0.02 });
    const mesh = new THREE.InstancedMesh(geo, mat, defs.length);
    const dummy = new THREE.Object3D(); const col = new THREE.Color();
    defs.forEach((d, i) => {
      dummy.position.set(d.x, d.y + 0.23, d.z); dummy.rotation.set(0, d.yaw, 0); dummy.scale.setScalar(d.s); dummy.updateMatrix();
      mesh.setMatrixAt(i, dummy.matrix); mesh.setColorAt(i, col.setHex(d.col));
    });
    mesh.name = 'postdepot-parcels'; mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    r.group.add(mesh);
    this.parcels = mesh;

    r.door('swing', CX, FY, this.Z(-HD), 0, -1, 2.4, 2.6, doorMaterial(), BLUE);
    r.tick = (t, dt) => this.tickRoom(t, dt);
    r.finish(new THREE.Vector3(CX - HW, FY, CZ - HD), new THREE.Vector3(CX + HW, FY + H, CZ + HD),
      { x: desk.x, y: FY, z: desk.z - 0.9, yaw: 0 }, { x: CX, z: this.Z(-HD), nx: 0, nz: -1, dist: 35 });
    this.room.group.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh && !this.kitMat && m.name.startsWith('interior-Post Depot@')) this.kitMat = m.material as THREE.MeshStandardMaterial;
    });
    const ex = new DressKit(256);
    ex.box(CX, FY + H, CZ, W + 0.3, 0.12, D + 0.3, 0x6a5a44);
    for (const s of [-1, 1]) { ex.box(this.X(s * (HW + 0.05)), FY + H + 0.12, CZ, 0.2, 0.45, D + 0.3, BLUE); ex.box(CX, FY + H + 0.12, this.Z(s * (HD + 0.05)), W + 0.3, 0.45, 0.2, BLUE); }
    roomShell(r, ex, 0xd8d4c8, false, 4);
    ex.flush(r.ext, 'postdepot-shell', sharedDressMaterial(), 420, true);
    const signTex = canvasTex(760, 88, (g) => {
      g.fillStyle = '#163a74'; g.fillRect(0, 0, 760, 88);
      g.font = 'bold 40px Rajdhani, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.shadowColor = '#3a8cff'; g.shadowBlur = 14; g.fillStyle = '#d8e8ff'; g.fillText('BAYLINE POST DEPOT', 380, 46);
    });
    this.signMat = new THREE.MeshStandardMaterial({ map: signTex, emissiveMap: signTex, emissive: 0xffffff, emissiveIntensity: 1.1, roughness: 0.4 });
    const sign = new THREE.Mesh(new THREE.PlaneGeometry(12, 1.39), this.signMat);
    sign.position.set(CX, FY + H + 0.6, this.Z(-HD) - 0.12); sign.name = 'postdepot-sign';
    sign.rotation.y = Math.PI; r.ext.add(sign);
  }

  private person(female: boolean, x: number, z: number, yaw: number, role: Person['role']): CharacterModel {
    const m = new CharacterModel(female ? MODELS.woman : MODELS.man);
    m.applyLook(randomLook('casual', female, () => 0.25 + this.people.length * 0.19));
    m.object.position.set(x, FY, z); m.object.rotation.y = yaw; m.object.visible = false;
    this.room.group.add(m.object);
    m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
    this.people.push({ model: m, phase: this.people.length * 1.31, role });
    return m;
  }

  private buildPeople() {
    this.person(false, this.X(7.6), this.Z(2.7), 0, 'worker');
    this.person(true, this.X(2.5), this.Z(BELT_V + 1.1), Math.PI, 'worker');
    this.person(true, this.X(7.6), this.Z(4.6), Math.PI, 'customer');
    this.person(false, this.X(7.6), this.Z(5.5), Math.PI, 'customer');
    this.person(true, this.X(7.6), this.Z(6.4), Math.PI, 'customer');
    this.person(false, this.X(9.4), this.Z(-1.6), Math.PI / 2, 'customer');
    this.person(true, this.X(9.4), this.Z(1.6), Math.PI / 2, 'customer');
    this.person(false, this.X(-4.2), this.Z(4.4), 0, 'customer');
  }

  private tickRoom(t: number, dt: number) {
    const open = this.open();
    for (const p of this.people) {
      p.model.object.visible = open;
      if (!open) continue;
      p.model.update(dt);
      p.model.object.rotation.y += Math.sin(t * 0.45 + p.phase) * 0.002;
    }
  }

  private startShift() {
    if (this.shift || !this.open() || !this.onFoot()) return;
    this.shift = { stamped: 0, left: SHIFT_TIME };
    this.trayParcel?.position.set(TRAY_X - 2.4, 1.32, TRAY_Z);
    this.game.bus.emit('toast', { big: 'STAMP RELAY', small: `Stamp when the arm is over the tray - ${GOAL} stamps, ${PAY.job} dollars` });
  }

  private tryStamp() {
    if (!this.shift) return;
    if (Math.abs(this.armX - TRAY_X) <= TRAY_HALF) {
      this.shift.stamped++;
      this.flash = 0.15;
      this.sound('/assets/audio/kenney-interface-sounds/confirmation_001.ogg');
      const next = WORKERS[this.shift.stamped % WORKERS.length];
      if (this.trayParcel) this.trayParcel.position.x = TRAY_X - 2.4 + this.shift.stamped * 0.96;
      if (this.shift.stamped >= GOAL) { this.endShift(true, 'Shift banked - the chain moved'); return; }
      this.game.bus.emit('toast', { big: `STAMPED ${this.shift.stamped}/${GOAL}`, small: `Parcel passed to ${next}` });
    } else {
      this.shift.left -= MISS_COST;
      this.flash = 0.45;
      this.sound('/assets/audio/kenney-interface-sounds/error_004.ogg');
      this.game.bus.emit('toast', { big: 'MISSED TRAY', small: `The stamp was not over the tray - ${MISS_COST} seconds lost` });
      if (this.shift.left <= 0) this.endShift(false, 'Out of time - the chain stalled');
    }
  }

  private endShift(ok: boolean, msg: string) {
    if (!this.shift) return;
    this.shift = null;
    if (this.trayParcel) this.trayParcel.position.set(TRAY_X - 2.4, 1.32, TRAY_Z);
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'post depot stamp relay' });
      this.game.bus.emit('toast', { big: 'SHIFT BANKED', small: `${msg} - ${PAY.job} dollars` });
    } else {
      this.game.bus.emit('toast', { big: 'SHIFT FAILED', small: msg });
    }
    this.setHud('');
  }

  private daySerial() { return Number(localStorage.getItem('havocbay-post-day') ?? '0') || 0; }

  private pickupLocker() {
    if (localStorage.getItem('havocbay-post-pickup') === String(this.daySerial())) {
      this.game.bus.emit('toast', { big: 'LOCKERS', small: 'Parcel already picked up today' });
    } else if (this.game.player.cash < 10) {
      this.game.bus.emit('toast', { big: 'LOCKERS', small: 'Pickup fee is 10 dollars' });
    } else {
      localStorage.setItem('havocbay-post-pickup', String(this.daySerial()));
      this.game.bus.emit('cash', { amount: -10, reason: 'parcel pickup' });
      this.game.player.health = Math.min((this.game.player as any).maxHealth ?? 100, this.game.player.health + 10);
      this.game.bus.emit('toast', { big: 'PARCEL COLLECTED', small: '10 dollars fee - +10 HP' });
    }
  }

  update(dt: number) {
    const p = this.game.player.position;
    this.visible = this.room?.group.visible ?? false;
    const dx = p.x - CX, dz = p.z - CZ;
    if (dx * dx + dz * dz > 600 * 600) { this.setHud(''); return; }
    if (dx * dx + dz * dz < 150 * 150) this.game.frameBlips.push(this.blip);
    const tod = this.game.gfx.timeOfDay;
    if (this.lastTod > tod + 12) localStorage.setItem('havocbay-post-day', String(this.daySerial() + 1));
    this.lastTod = tod;
    this.signMat.emissiveIntensity = 1.0 + this.game.gfx.night * 0.6;
    const dim = !this.open();
    if (dim !== this.dimmed) { this.dimmed = dim; if (this.kitMat) this.kitMat.color.setScalar(dim ? 0.3 : 1); }

    // the stamp arm sweeps the tray all day, so the front never sits still
    this.armX = TRAY_X + Math.sin(this.game.time * 0.85) * 4.0;
    this.armGroup.position.x = this.armX;
    if (this.armHead) this.armHead.position.y = -0.42 - Math.max(0, 1 - Math.abs(this.armX - TRAY_X) / 1.2) * 0.3;
    if (this.flash > 0) this.flash -= dt;
    if (this.flash > 0) { this.lampMat.emissive.setHex(0xff3020); this.lampMat.emissiveIntensity = 1.8; }
    else {
      this.lampMat.emissive.setHex(0xffb020);
      this.lampMat.emissiveIntensity = this.shift ? 1.6 + Math.sin(this.game.time * 8) * 0.5 : 0.9 + this.game.gfx.night * 0.7;
    }

    const interact = (this.game as any).interact;
    if (this.shift) {
      this.shift.left -= dt;
      if (this.shift.left <= 0) { this.endShift(false, 'Out of time - the chain stalled'); return; }
      this.setHud(`STAMP RELAY ${this.shift.stamped}/${GOAL} - ${Math.ceil(this.shift.left)}s left - stamp when the arm is over the tray`);
      if (this.onFoot() && interact?.offer) interact.offer({
        id: 'postdepot-stamp', x: TRAY_X, y: 1.2, z: TRAY_Z, r: 4.5, priority: 3,
        label: Math.abs(this.armX - TRAY_X) <= TRAY_HALF ? 'STAMP THE PARCEL' : 'Stamp the parcel - wait for the arm',
        act: () => this.tryStamp(),
      });
      return;
    }
    if (!this.open() || !this.onFoot() || !interact?.offer) { this.setHud(''); return; }
    const nearTray = (p.x - TRAY_X) ** 2 + (p.z - TRAY_Z) ** 2 < 20.25;
    const nearLocker = (p.x - this.X(9.4)) ** 2 + (p.z - CZ) ** 2 < 16;
    if (nearTray) {
      interact.offer({ id: 'postdepot-shift', x: TRAY_X, y: 1.2, z: TRAY_Z, r: 4.5, priority: 3, label: `Start stamp relay - ${PAY.job} dollars for ${GOAL} stamps`, act: () => this.startShift() });
      this.setHud('Stamp relay: stamp the parcel only when the arm is over the tray');
    } else if (nearLocker) {
      interact.offer({ id: 'postdepot-locker', x: this.X(9.4), y: 1, z: CZ, r: 4, priority: 3, label: 'Collect parcel (10 dollars, +10 HP, once a day)', act: () => this.pickupLocker() });
      this.setHud('');
    } else this.setHud('');
  }

  dispose() {
    this.disposed = true;
    this.setHud('');
    for (const c of this.cars) if (!c.destroyed && this.game.player.vehicle !== c) this.game.removeVehicle(c);
    this.cars.length = 0;
    this.hud?.remove(); this.hud = null;
    this.game.gfx.scene.remove(this.front);
    for (const g of this.frontGeos) g.dispose();
    this.lampMat.dispose();
    delete (this.game as any).postDepot;
  }
}

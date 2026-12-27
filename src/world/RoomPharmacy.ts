/**
 * S3669 - The Tidewater Pharmacy: 18 x 12 m walk-in at block centre (205, -123), north door
 * (205, -131) facing -z. Room / INTERIORS pattern (id 'pharmacy'). Painted green shopfront with
 * awning, window shelves and lettered sign; one parked real car at the front bay.
 * Click Fill: the label gun sweeps the 4 counter bottles and clicks on each; a prescription
 * only fills on a click over its own bottle (tap the prompt / E). Filling a silent bottle
 * costs 10 s. 6 clean fills in 60 s pay PAY.job. Restock shift and 10-dollar first-aid kit
 * keep their place. Open 08:00-22:00. Label guns and counter lamps share one unique
 * emissive material that pulses on every click.
 */
import * as THREE from 'three';
import { mats } from '../render/Mats';
import { props } from '../render/PropKit';
import type { Game, System } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import { Room, doorMaterial, pane, glowPanel, dropInteriors } from './Interiors';
import { PAY } from '../systems/Bank';
import { DressKit, sharedDressMaterial } from './DressKit';
import { roomShell } from './RoomShell';
import { canvasTex } from './Materials';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = 205, CZ = -123;
const W = 18, D = 12, FY = 0.18, H = 3.4, HW = W / 2, HD = D / 2;
const TILE = 0xeef2f0, TILE2 = 0x9fd0c8, TEAL = 0x1f7a72, TEAL_D = 0x145e57, WHITE = 0xf6f8f6, CREAM = 0xf0ead6;
const RED = 0xc23a32, AMBER = 0xd99a2b, GREEN = 0x4a9a52, BLUE = 0x3a6db0, PINK = 0xd86a9a, STEEL = 0x9aa2a8, WOOD = 0x7a5a38;
const BOTTLES = ['AMBER', 'TEAL', 'WHITE', 'GREEN'];
const BOTTLE_COL = [AMBER, TEAL, WHITE, GREEN];
const FILL_TIME = 60, FILL_N = 6, RESTOCK_TIME = 300, RESTOCK_N = 6;
const GUN_DWELL = 1.0; // seconds the gun clicks on each bottle

interface Person { model: CharacterModel; phase: number; kind: 'pharmacist' | 'queue' | 'browse' | 'cubicle'; }

export class RoomPharmacy implements System {
  static anchor = { x: CX, z: CZ, r: 55 };
  private room!: Room;
  private root!: THREE.Group;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private gunMat!: THREE.MeshStandardMaterial;
  private signMat!: THREE.MeshStandardMaterial;
  private kitMat: THREE.MeshStandardMaterial | null = null;
  private guns: THREE.InstancedMesh | null = null;
  private gunDummy = new THREE.Object3D();
  private gunCol = new THREE.Color();
  private car: Vehicle | null = null;
  private people: Person[] = [];
  private customers: CharacterModel[] = [];
  private shelfSpots: { x: number; z: number }[] = [];
  private counterPos = { x: CX, z: CZ - 3.2 };
  private aidPos = { x: CX + 4.2, z: CZ + HD - 0.7 };
  private mode: 'none' | 'fill' | 'restock' = 'none';
  private mLeft = 0;
  private idx = 0;
  private targets: number[] = [];
  private startX = 0;
  private startZ = 0;
  private filled = 0;
  private restocked = 0;
  private misses = 0;
  private aidReady = 0;
  private visible = false;
  private dimmed = false;
  private disposed = false;
  private gunIdx = -1;
  private gunT = 0;
  private gunPulse = 0;

  constructor(private game: Game) {
    (game as any).pharmacy = this;
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#c8fff2;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.hud.style.display = 'none';
    game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.endMode(false); });
    this.build();
    this.buildPeople();
    try {
      this.car = game.spawnVehicle('sedan', new THREE.Vector3(196.5, 0.9, -134), Math.PI / 2, 0x2f6f6a);
      this.car.input.handbrake = true;
    } catch { this.car = null; }
  }

  busy() { return this.mode !== 'none'; }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  debug() {
    return {
      active: this.mode !== 'none' || this.open(), visible: this.visible, x: CX, z: CZ,
      customers: this.customers.length, filling: this.mode === 'fill', restocking: this.mode === 'restock',
      mode: this.mode, idx: this.idx, gun: this.gunIdx, target: this.targets[this.idx] ?? -1,
      filled: this.filled, misses: this.misses, restocked: this.restocked, shelves: this.shelfSpots.length,
      mLeft: +this.mLeft.toFixed(1), tod: +this.game.gfx.timeOfDay.toFixed(2),
    };
  }

  private X(u: number) { return CX + u; }
  private Z(v: number) { return CZ + v; }
  private open() { const h = this.game.gfx.timeOfDay; return h >= 8 && h < 22; }
  private dist(x: number, z: number) { const p = this.game.player.position; return Math.hypot(p.x - x, p.z - z); }

  private build() {
    const root = new THREE.Group(); root.name = 'pharmacy-root'; this.game.gfx.scene.add(root);
    this.root = root;
    this.gunMat = mats.unique({ color: 0x1a2e2a, emissive: 0x8ff5e4, emissiveIntensity: 0.5, roughness: 0.35, metalness: 0.5 });
    const r = new Room('Pharmacy', this.game.world, root, 0xd8fff2);
    this.room = r;
    const k = r.kit;
    for (let i = 0; i < 18; i++) for (let j = 0; j < 12; j++)
      k.box(this.X(-HW + 0.5 + i * 1.0), FY, this.Z(-HD + 0.5 + j * 1.0), 1.0, 0.02, 1.0, (i + j) % 2 ? TILE : TILE2, 0, 0, 4);
    k.box(CX, FY, this.Z(HD), W, H, 0.15, WHITE);
    r.solid(CX, FY, this.Z(HD), HW, H / 2, 0.08);
    for (const s of [-1, 1]) { k.box(this.X(s * HW), FY, CZ, 0.15, H, D, WHITE); r.solid(this.X(s * HW), FY, CZ, 0.08, H / 2, HD); }
    for (const s of [-1, 1]) {
      k.box(this.X(s * 3.9), FY, this.Z(-HD), 4.6, H, 0.15, WHITE);
      r.solid(this.X(s * 3.9), FY, this.Z(-HD), 2.3, H / 2, 0.08);
      k.box(this.X(s * 3.9), FY + 1.05, this.Z(-HD), 2.8, 0.05, 0.05, TEAL, 0, 1.2);
      pane(r.ext, this.X(s * 3.9), FY + 1.1, this.Z(-HD), 2.8, 1.4, 0.03, 'pharmacy-glass');
      r.window(this.X(s * 3.9), FY + 1.8, this.Z(-HD), 0, -1, 1.4);
    }
    k.box(CX, FY + 2.3, this.Z(-HD), 1.6, H - 2.3, 0.15, WHITE);
    r.solid(CX, FY + 2.3, this.Z(-HD), 0.8, (H - 2.3) / 2, 0.08);
    r.window(this.X(HW), FY + 2.3, this.Z(0), 1, 0, 1.4);
    pane(r.ext, this.X(HW), FY + 1.6, this.Z(0), 0.05, 1.4, 2.8, 'pharmacy-glass');
    r.impostor(glowPanel(this.X(HW + 0.2), FY + 1.6, this.Z(0), 0.05, 1.4, 2.8, 0xd8fff2, 'pharmacy-impostor'));
    r.ceiling(CX - HW, CZ - HD, CX + HW, CZ + HD, FY + H, 0xf4f8f6, true);
    for (const u of [-6, -1.5, 3, 6.5]) for (const v of [-3.5, 3.5]) r.panel(this.X(u), FY + H, this.Z(v), 1.4, 0.7, 4.4);
    for (const [u, v] of [[-5, 0], [0, -3.5], [3.5, 0.5], [6, -1.5]] as [number, number][]) r.pendant(this.X(u), FY + H, this.Z(v), 0.55, TEAL_D, 3.4);
    this.buildShelves(r);
    this.buildCounter(r);
    this.buildFridges(r);
    this.buildCubicle(r);
    this.buildAidCard(r);
    this.buildDropBox(r);
    r.door('swing', CX, FY, this.Z(-HD), 0, -1, 2.2, 2.5, doorMaterial(), 0x2fae9e);
    r.tick = (t, dt) => this.tickRoom(t, dt);
    r.finish(new THREE.Vector3(CX - HW, FY, CZ - HD), new THREE.Vector3(CX + HW, FY + H, CZ + HD),
      { x: CX, y: FY, z: this.Z(-4.2), yaw: Math.PI }, { x: CX, z: this.Z(-HD), nx: 0, nz: -1, dist: 35 });
    this.room.group.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh && !this.kitMat && m.name.startsWith('interior-Pharmacy@')) this.kitMat = m.material as THREE.MeshStandardMaterial;
    });
    const ex = new DressKit(256);
    ex.box(CX, FY + H, CZ, W + 0.3, 0.12, D + 0.3, 0x4a4238);
    for (const s of [-1, 1]) { ex.box(this.X(s * (HW + 0.05)), FY + H + 0.12, CZ, 0.2, 0.45, D + 0.3, TEAL_D); ex.box(CX, FY + H + 0.12, this.Z(s * (HD + 0.05)), W + 0.3, 0.45, 0.2, TEAL_D); }
    roomShell(r, ex, 0xf6f8f6, false, 3);
    // Painted shopfront on the north wall: deep-green fascia and pilasters, dado, striped awning.
    const FZ = this.Z(-HD) - 0.1;
    ex.box(CX, FY + 2.62, FZ, W + 0.3, 0.62, 0.16, TEAL_D, 0, 1.6);
    ex.box(CX, FY + 0.28, FZ, W + 0.3, 0.56, 0.14, TEAL, 0, 1.2);
    for (const u of [-HW + 0.55, -3.9, 3.9, HW - 0.55]) ex.box(this.X(u), FY, FZ, 0.7, H, 0.18, TEAL_D, 0, 1.4);
    ex.box(CX, FY + 2.28, FZ, 1.9, 0.14, 0.2, 0xd9c98a, 0, 1.4); // lintel over the door
    for (let i = 0; i < 12; i++) { // awning stripes, sloped out over the pavement
      const x = CX - 8.25 + i * 1.5;
      ex.boxC(x, FY + 2.55, FZ - 0.85, 1.5, 0.08, 1.7, i % 2 ? CREAM : TEAL, 0, 0.62, 0, 1.2);
      ex.box(x, FY + 2.42, FZ - 1.65, 1.5, 0.06, 0.06, i % 2 ? CREAM : TEAL_D);
    }
    // Window shelves on the glass: ledges with glowing bottle rows, readable from the street.
    for (const s of [-1, 1]) {
      const wx = this.X(s * 3.9), wz = this.Z(-HD) - 0.08;
      for (const ly of [1.25, 1.85]) {
        ex.box(wx, FY + ly, wz, 2.9, 0.06, 0.4, WOOD);
        for (let i = 0; i < 5; i++) ex.box(wx - 1.15 + i * 0.58, FY + ly + 0.14, wz - 0.08, 0.22, 0.28, 0.22, BOTTLE_COL[(i + (s > 0 ? 1 : 0)) % 4], 0, 1.4);
      }
    }
    ex.flush(r.ext, 'pharmacy-shell', sharedDressMaterial(), 420, true);
    // PropKit dressing (5 props): lettered sign, lamp, floodlight, drop desk, kerb cones.
    props.add(r.ext, 'sign', { x: CX - 6.8, z: CZ - HD - 0.9, rotY: Math.PI, text: 'TIDEWATER\nPHARMACY', color: TEAL });
    props.add(r.ext, 'lamp', { x: CX + 7.2, z: CZ - HD - 1.2, color: 0xffd98a });
    props.add(r.ext, 'floodlight', { x: CX + 6.4, z: CZ - HD - 0.7, rotY: Math.PI, color: 0x8ff5e4 });
    props.add(r.ext, 'desk', { x: CX - 3.4, z: CZ - HD - 0.9, rotY: Math.PI, text: 'PRESCRIPTIONS', color: TEAL });
    props.add(r.ext, 'cones', { x: 201, z: CZ - HD - 3.2, rotY: Math.PI / 2, color: 0xd8572a });
    const signTex = canvasTex(680, 80, (g) => {
      g.fillStyle = '#0a2422'; g.fillRect(0, 0, 680, 80);
      g.font = 'bold 40px Rajdhani, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.shadowColor = '#8ff5e4'; g.shadowBlur = 16; g.fillStyle = '#d8fff2'; g.fillText('TIDEWATER PHARMACY', 340, 42);
      g.fillStyle = '#e0564a'; g.beginPath(); g.arc(38, 40, 17, 0, Math.PI * 2); g.fill();
      g.fillStyle = '#fff'; g.font = 'bold 30px Rajdhani, sans-serif'; g.fillText('+', 38, 42);
    });
    this.signMat = new THREE.MeshStandardMaterial({ map: signTex, emissiveMap: signTex, emissive: 0xffffff, emissiveIntensity: 1.3, roughness: 0.4 });
    const sign = new THREE.Mesh(new THREE.PlaneGeometry(10.5, 1.24), this.signMat);
    sign.position.set(CX, FY + H + 0.62, this.Z(-HD) - 0.12); sign.name = 'pharmacy-sign';
    sign.rotation.y = Math.PI; r.ext.add(sign);
  }

  private buildShelves(r: Room) {
    const k = r.kit;
    const geo = new THREE.BoxGeometry(1.9, 2.2, 0.55);
    const mat = mats.std({ roughness: 0.55, metalness: 0.1, emissive: 0xd8fff2, emissiveIntensity: 0.06 });
    const inst = new THREE.InstancedMesh(geo, mat, 6);
    const dummy = new THREE.Object3D(); const col = new THREE.Color();
    for (let i = 0; i < 6; i++) {
      const z = this.Z(-4.4 + i * 1.75);
      this.shelfSpots.push({ x: this.X(-7.9), z });
      dummy.position.set(this.X(-HW + 0.45), FY + 1.1, z);
      dummy.rotation.set(0, 0, 0); dummy.scale.setScalar(1); dummy.updateMatrix();
      inst.setMatrixAt(i, dummy.matrix); inst.setColorAt(i, col.setHex(i % 2 ? TEAL : TEAL_D));
      k.box(this.X(-HW + 0.32), FY + 1.0, z - 0.85, 0.1, 2.0, 0.06, STEEL, 0, 0.5);
      k.box(this.X(-HW + 0.32), FY + 1.0, z + 0.85, 0.1, 2.0, 0.06, STEEL, 0, 0.5);
      r.solid(this.X(-HW + 0.35), FY, z, 0.35, 1.1, 0.95);
      r.look(this.X(-HW + 1.3), FY, z, Math.PI / 2);
    }
    inst.name = 'pharmacy-shelves'; inst.instanceMatrix.needsUpdate = true;
    if (inst.instanceColor) inst.instanceColor.needsUpdate = true;
    r.group.add(inst);
    const bGeo = new THREE.CylinderGeometry(0.07, 0.07, 0.28, 8);
    const bMat = mats.std({ roughness: 0.3, metalness: 0.1 });
    const bottles = new THREE.InstancedMesh(bGeo, bMat, 72);
    let b = 0;
    for (let s = 0; s < 6; s++) for (let row = 0; row < 3; row++) for (let c = 0; c < 4; c++) {
      dummy.position.set(this.X(-HW + 0.45 + c * 0.18 - 0.27), FY + 0.35 + row * 0.68, this.Z(-4.4 + s * 1.75 - 0.65 + (c % 2) * 0.06));
      dummy.rotation.set(0, 0, 0); dummy.scale.setScalar(1); dummy.updateMatrix();
      bottles.setMatrixAt(b, dummy.matrix); bottles.setColorAt(b, col.setHex(BOTTLE_COL[(s + row + c) % 4])); b++;
    }
    bottles.name = 'pharmacy-bottles'; bottles.instanceMatrix.needsUpdate = true;
    if (bottles.instanceColor) bottles.instanceColor.needsUpdate = true;
    r.group.add(bottles);
  }

  private buildCounter(r: Room) {
    const k = r.kit;
    const cx = CX, cz = this.Z(-3.2);
    k.box(cx, FY, cz, 9.6, 0.08, 1.1, WOOD);
    for (const dx of [-4.6, 4.6]) for (const dz of [-0.45, 0.45]) k.box(cx + dx, FY, cz + dz, 0.1, 0.85, 0.1, WOOD);
    k.box(cx, FY + 0.88, cz, 9.6, 0.55, 1.1, TEAL);
    k.box(cx, FY + 1.43, cz, 9.6, 0.06, 1.15, WHITE);
    r.solid(cx, FY, cz, 4.8, 0.75, 0.55);
    const geo = new THREE.BoxGeometry(0.22, 0.18, 0.12);
    const guns = new THREE.InstancedMesh(geo, this.gunMat, 4);
    this.guns = guns;
    for (let i = 0; i < 4; i++) this.placeGun(i, false);
    guns.name = 'pharmacy-label-guns'; guns.instanceMatrix.needsUpdate = true;
    if (guns.instanceColor) guns.instanceColor.needsUpdate = true;
    r.group.add(guns);
    // Counter lamps share the one gunMat: every click pulses guns and lamps together.
    const lampGeo = new THREE.SphereGeometry(0.09, 8, 6);
    for (const dx of [-4.2, -1.4, 1.4, 4.2]) {
      const lamp = new THREE.Mesh(lampGeo, this.gunMat);
      lamp.position.set(cx + dx, FY + 1.56, cz - 0.25); lamp.castShadow = false;
      r.group.add(lamp);
      k.box(cx + dx, FY + 1.52, cz - 0.35, 0.3, 0.08, 0.3, STEEL);
    }
    r.look(cx, FY, cz + 1.4, Math.PI);
  }

  private buildFridges(r: Room) {
    const k = r.kit;
    for (let i = 0; i < 4; i++) {
      const z = this.Z(-4.5 + i * 2.1);
      k.box(this.X(HW - 0.45), FY, z, 1.2, 2.1, 1.9, 0xdde8ec);
      k.box(this.X(HW - 0.34), FY + 1.1, z, 0.06, 1.7, 1.6, 0xbfe8e0, 0, 1.6);
      for (const dz of [-0.6, 0.6]) k.box(this.X(HW - 0.32), FY + 1.1, z + dz, 0.04, 1.7, 0.06, STEEL);
      k.box(this.X(HW - 0.4), FY + 2.15, z, 1.0, 0.08, 1.7, TEAL, 0, 1.2);
      r.solid(this.X(HW - 0.45), FY, z, 0.6, 1.05, 0.95);
      r.look(this.X(HW - 1.4), FY, z, -Math.PI / 2);
    }
  }

  private buildCubicle(r: Room) {
    const k = r.kit;
    const x = this.X(5.6), z = this.Z(3.2);
    k.box(x - 1.8, FY, z - 1.6, 0.08, 2.1, 3.2, TEAL, 0, 0.3);
    k.box(x, FY, z - 1.6, 3.6, 2.1, 0.08, TEAL, 0, 0.3);
    k.box(x, FY, z, 0.08, 2.1, 0.0, TEAL);
    k.box(x - 1.1, FY, z - 0.2, 0.9, 0.45, 0.9, BLUE);
    k.box(x - 1.1, FY + 0.45, z - 0.2, 1.0, 0.08, 1.0, CREAM);
    k.box(x + 1.0, FY, z - 1.1, 1.4, 0.08, 0.7, WOOD);
    for (const dx of [-0.5, 0.5]) k.box(x + 1.0 + dx, FY, z - 1.1, 0.08, 0.8, 0.08, WOOD);
    r.solid(x - 1.1, FY, z - 0.2, 0.45, 0.4, 0.45);
    r.solid(x + 1.0, FY, z - 1.1, 0.7, 0.45, 0.35);
    r.look(x + 0.4, FY, z + 0.8, Math.PI);
  }

  private buildAidCard(r: Room) {
    const k = r.kit;
    const x = this.aidPos.x, z = this.Z(HD - 0.12);
    k.box(x, FY + 1.5, z, 3.2, 1.5, 0.06, RED, 0, 0.4);
    k.box(x, FY + 1.5, z - 0.05, 2.9, 0.35, 0.04, WHITE, 0, 0.6);
    for (let i = 0; i < 6; i++) k.box(x - 1.3 + (i % 3) * 1.3, FY + 1.1 + (i < 3 ? 0 : -0.42), z - 0.08, 0.9, 0.32, 0.08, i % 2 ? WHITE : CREAM, 0, 0.8);
    k.box(x, FY + 2.35, z, 3.2, 0.08, 0.08, WHITE, 0, 0.6);
    r.look(x, FY, this.Z(HD - 1.2), 0);
  }

  private buildDropBox(r: Room) {
    const k = r.kit;
    const x = this.X(-3.2), z = this.Z(-HD + 0.5);
    k.box(x, FY, z, 1.1, 1.15, 0.7, TEAL_D);
    k.box(x, FY + 1.2, z, 1.2, 0.08, 0.8, STEEL);
    k.box(x, FY + 1.05, z - 0.38, 0.7, 0.12, 0.04, 0x10161a, 0, 0.8);
    r.solid(x, FY, z, 0.55, 0.6, 0.35);
    r.look(x, FY, z + 1.1, Math.PI);
  }

  private placeGun(i: number, active: boolean) {
    if (!this.guns) return;
    const cz = this.Z(-3.2);
    this.gunDummy.position.set(CX - 3.3 + i * 2.2, FY + 1.56 + (active ? 0.07 : 0), cz + 0.2 + (active ? 0.12 : 0));
    this.gunDummy.rotation.set(0, 0.2, 0); this.gunDummy.scale.setScalar(active ? 1.25 : 1); this.gunDummy.updateMatrix();
    this.guns.setMatrixAt(i, this.gunDummy.matrix);
    this.guns.setColorAt(i, this.gunCol.setHex(active ? 0xffffff : 0x3a4a48));
    this.guns.instanceMatrix.needsUpdate = true;
    if (this.guns.instanceColor) this.guns.instanceColor.needsUpdate = true;
  }

  private stepGun(dt: number) {
    if (this.mode !== 'fill') return;
    this.gunT -= dt;
    if (this.gunT > 0) return;
    this.gunT = GUN_DWELL;
    const prev = this.gunIdx;
    this.gunIdx = (this.gunIdx + 1) % 4;
    if (prev >= 0) this.placeGun(prev, false);
    this.placeGun(this.gunIdx, true);
    this.gunPulse = 1;
    const p = this.game.player.position;
    if (Math.hypot(p.x - CX, p.z - CZ) < 30) {
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/click_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1.5, this.Z(-3.2)) });
    }
    if (this.gunIdx === this.targets[this.idx]) this.setHud(`CLICK! ${BOTTLES[this.gunIdx]} is live - fill ${this.idx + 1}/${FILL_N} - ${Math.ceil(this.mLeft)} s`);
  }

  private tryFill() {
    if (this.mode !== 'fill' || this.disposed) return;
    if (this.dist(this.counterPos.x, this.counterPos.z) > 2.8) return;
    if (this.gunIdx === this.targets[this.idx]) {
      this.idx++; this.filled++;
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1.5, this.Z(-3.2)) });
      if (this.idx >= FILL_N) { this.endMode(true); return; }
    } else {
      this.misses++; this.mLeft -= 10;
      this.gunPulse = -1;
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1.5, this.Z(-3.2)) });
      this.game.bus.emit('toast', { big: 'SILENT BOTTLE', small: `No click on ${BOTTLES[this.targets[this.idx]]} - -10 s` });
      if (this.mLeft <= 0) this.endMode(false);
    }
  }

  private person(def: typeof MODELS.man, female: boolean, x: number, z: number, yaw: number, clip: 'idle' | 'sit' | 'walk', kind: Person['kind']): CharacterModel {
    const m = new CharacterModel(def);
    m.applyLook(randomLook('casual', female, () => 0.2 + this.people.length * 0.11));
    m.object.position.set(x, FY, z);
    m.object.rotation.y = yaw;
    m.object.visible = false;
    this.room.group.add(m.object);
    m.whenReady.then(() => m.play(clip, 0)).catch(() => {});
    this.people.push({ model: m, phase: this.people.length * 1.37, kind });
    return m;
  }

  private buildPeople() {
    this.person(MODELS.woman, true, CX, this.Z(-4.4), 0, 'idle', 'pharmacist');
    this.person(MODELS.man, false, this.X(-1.8), this.Z(-1.4), Math.PI, 'idle', 'queue');
    this.person(MODELS.woman, true, this.X(1.6), this.Z(-1.2), Math.PI, 'idle', 'queue');
    this.person(MODELS.man, false, this.X(-6.9), this.Z(-2.4), Math.PI / 2, 'idle', 'browse');
    this.person(MODELS.woman, true, this.X(6.9), this.Z(-1.4), -Math.PI / 2, 'idle', 'browse');
    this.person(MODELS.man, false, this.X(5.2), this.Z(2.4), Math.PI, 'idle', 'cubicle');
    this.customers = this.people.slice(1).map((p) => p.model);
  }

  private tickRoom(t: number, dt: number) {
    const open = this.open();
    for (const p of this.people) {
      p.model.object.visible = open;
      if (!open) continue;
      p.model.update(dt);
      const o = p.model.object;
      if (p.kind === 'pharmacist') o.rotation.y = Math.sin(t * 0.7 + p.phase) * 0.4;
      else if (p.kind === 'browse') o.rotation.y = (p.phase > 2 ? -Math.PI / 2 : Math.PI / 2) + Math.sin(t * 0.5 + p.phase) * 0.15;
      else if (p.kind === 'cubicle') o.rotation.y = Math.PI + Math.sin(t * 0.4 + p.phase) * 0.2;
      else o.rotation.y = Math.PI + Math.sin(t * 0.45 + p.phase) * 0.25;
    }
  }

  private endMode(pay: boolean) {
    if (this.mode === 'fill' && pay) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'pharmacy Click Fill shift' });
      this.game.bus.emit('toast', { big: 'SHIFT BANKED', small: `${FILL_N} clean fills - +${PAY.job} dollars` });
    } else if (this.mode === 'restock' && pay) {
      const gain = 120 + Math.round(130 * (this.mLeft / RESTOCK_TIME));
      this.game.bus.emit('cash', { amount: gain, reason: 'pharmacy restock shift' });
      this.game.bus.emit('toast', { big: 'SHELVES RESTOCKED', small: `Shift done in ${Math.round(RESTOCK_TIME - this.mLeft)} s - +${gain} dollars` });
    } else if (this.mode !== 'none') {
      this.game.bus.emit('toast', { big: 'SHIFT ENDED', small: 'No pay - the work is still waiting' });
    }
    this.mode = 'none'; this.gunIdx = -1; this.setHud('');
  }

  private updateFill(dt: number) {
    this.mLeft -= dt;
    this.stepGun(dt);
    if (this.gunIdx >= 0 && this.gunIdx !== this.targets[this.idx]) {
      this.setHud(`CLICK FILL ${this.idx + 1}/${FILL_N} - needs ${BOTTLES[this.targets[this.idx]]} - gun: ${BOTTLES[this.gunIdx]} - ${Math.max(0, Math.ceil(this.mLeft))} s`);
    }
    if (this.dist(this.counterPos.x, this.counterPos.z) < 2.8) {
      (this.game as any).interact?.offer({
        id: 'pharmacy-click-fill', x: this.counterPos.x, y: 1, z: this.counterPos.z, r: 2.8, priority: 4,
        label: this.gunIdx === this.targets[this.idx] ? `FILL ON THE CLICK - ${BOTTLES[this.targets[this.idx]]}` : `Wait for the click - needs ${BOTTLES[this.targets[this.idx]]}`,
        act: () => this.tryFill(),
      });
    }
    if (this.mLeft <= 0) this.endMode(false);
  }

  private updateRestock(dt: number) {
    this.mLeft -= dt;
    const spot = this.shelfSpots[this.idx];
    if (spot) {
      this.setHud(`RESTOCK ${this.idx + 1}/${RESTOCK_N} - west-wall shelf - ${Math.max(0, Math.ceil(this.mLeft))} s`);
      if (this.dist(spot.x, spot.z) < 2.6) {
        (this.game as any).interact?.offer({
          id: 'pharmacy-restock', x: spot.x, y: 1, z: spot.z, r: 2.6, priority: 4,
          label: `Restock shelf ${this.idx + 1}/${RESTOCK_N}`,
          hold: 2, act: () => {
            this.idx++; this.restocked++;
            if (this.idx >= RESTOCK_N) this.endMode(true);
          },
        });
      }
    }
    if (this.mLeft <= 0) this.endMode(false);
  }

  private buyAidKit() {
    if (this.game.time < this.aidReady) return;
    if (this.game.player.cash < 10) {
      this.game.bus.emit('toast', { big: 'NOT ENOUGH CASH', small: 'A first-aid kit costs 10 dollars' });
      return;
    }
    this.game.bus.emit('cash', { amount: -10, reason: 'pharmacy first-aid kit' });
    this.game.player.health = Math.min(100, this.game.player.health + 15);
    this.aidReady = this.game.time + 30;
    this.game.bus.emit('toast', { big: 'FIRST-AID KIT', small: '+15 HP - bandaged and back on your feet' });
  }

  update(dt: number) {
    if (this.disposed) return;
    const p = this.game.player.position;
    const dC = Math.hypot(p.x - CX, p.z - CZ);
    if (dC > 600) return;
    this.visible = this.room.group.visible;
    if (dC < 150) this.game.frameBlips.push({ x: CX, z: CZ, color: '#8ff5e4' });
    if (this.signMat) this.signMat.emissiveIntensity = 1.1 + this.game.gfx.night * 0.4;
    const dim = !this.open();
    if (dim !== this.dimmed) {
      this.dimmed = dim;
      if (this.kitMat) this.kitMat.color.setScalar(dim ? 0.35 : 1);
    }
    // One unique emissive material: pulse on the click, settle between clicks.
    if (this.gunPulse > 0) { this.gunPulse = Math.max(0, this.gunPulse - dt * 3); this.gunMat.emissiveIntensity = 0.5 + this.gunPulse * 1.8; }
    else if (this.gunPulse < 0) { this.gunPulse = Math.min(0, this.gunPulse + dt * 3); this.gunMat.emissive.setHex(0xff5544); this.gunMat.emissiveIntensity = 1.6; if (this.gunPulse === 0) this.gunMat.emissive.setHex(0x8ff5e4); }
    else if (this.gunMat.emissiveIntensity !== 0.5) this.gunMat.emissiveIntensity = 0.5;
    if (this.mode !== 'none') {
      if (!this.open() || Math.hypot(p.x - this.startX, p.z - this.startZ) > 12) { this.endMode(false); return; }
      if (this.mode === 'fill') this.updateFill(dt); else this.updateRestock(dt);
      return;
    }
    if (this.game.player.vehicle || !this.open()) { this.setHud(''); return; }
    const nearCounter = this.dist(this.counterPos.x, this.counterPos.z) < 2.8;
    const nearShelf = this.shelfSpots.some((s) => this.dist(s.x, s.z) < 2.6);
    const nearAid = this.dist(this.aidPos.x, this.aidPos.z) < 2.6;
    if (nearCounter) {
      (this.game as any).interact?.offer({
        id: 'pharmacy-fill-start', x: this.counterPos.x, y: 1, z: this.counterPos.z, r: 2.8, priority: 4,
        label: `Click Fill shift - ${FILL_N} fills, ${PAY.job} dollars, ${FILL_TIME} s`,
        act: () => {
          this.mode = 'fill'; this.mLeft = FILL_TIME; this.idx = 0; this.filled = 0; this.misses = 0;
          this.gunIdx = -1; this.gunT = 0;
          this.startX = this.counterPos.x; this.startZ = this.counterPos.z;
          this.targets = []; for (let i = 0; i < FILL_N; i++) this.targets.push(Math.floor(Math.random() * 4));
          this.setHud(`CLICK FILL - needs ${BOTTLES[this.targets[0]]} - watch the gun click`);
        },
      });
    } else if (nearShelf && this.shelfSpots[0]) {
      (this.game as any).interact?.offer({
        id: 'pharmacy-restock-start', x: this.shelfSpots[0].x, y: 1, z: this.shelfSpots[0].z, r: 2.6, priority: 4,
        label: `Restock shift - ${RESTOCK_N} shelves, 120-250 dollars`,
        act: () => {
          this.mode = 'restock'; this.mLeft = RESTOCK_TIME; this.idx = 0; this.restocked = 0;
          this.startX = this.shelfSpots[0].x; this.startZ = this.shelfSpots[0].z;
        },
      });
    } else if (nearAid) {
      (this.game as any).interact?.offer({
        id: 'pharmacy-aid', x: this.aidPos.x, y: 1, z: this.aidPos.z, r: 2.6, priority: 3,
        label: this.game.time < this.aidReady ? 'First-aid kit restocking...' : 'First-aid kit: 10 dollars, +15 HP',
        act: () => this.buyAidKit(),
      });
    }
  }

  private walkDispose(o: THREE.Object3D, skip: Set<THREE.Object3D>, seenG: Set<THREE.BufferGeometry>, seenM: Set<THREE.Material>) {
    if (skip.has(o)) return;
    const anyO = o as any;
    if (anyO.geometry && !seenG.has(anyO.geometry)) { seenG.add(anyO.geometry); anyO.geometry.dispose(); }
    const mlist = Array.isArray(anyO.material) ? anyO.material : anyO.material ? [anyO.material] : [];
    for (const m of mlist as THREE.Material[]) {
      if (seenM.has(m) || (m.userData as any)?.sharedMat || m === sharedDressMaterial()) continue;
      seenM.add(m);
      for (const k in m) { const v = (m as any)[k]; if (v?.isTexture && v.isCanvasTexture) v.dispose(); }
      m.dispose();
    }
    if (anyO.isInstancedMesh) anyO.dispose();
    for (const child of [...o.children]) this.walkDispose(child, skip, seenG, seenM);
  }

  dispose() {
    if (this.disposed) return; this.disposed = true;
    this.mode = 'none'; this.setHud('');
    this.hud?.remove(); this.hud = null;
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) { try { this.game.removeVehicle(this.car); } catch { /* gone */ } }
    this.car = null;
    try { dropInteriors((r) => r.id === 'pharmacy'); } catch { /* no registry */ }
    this.game.gfx.scene.remove(this.root);
    const skip = new Set<THREE.Object3D>(this.people.map((p) => p.model.object));
    this.walkDispose(this.root, skip, new Set(), new Set());
    try { this.gunMat?.dispose(); this.signMat?.dispose(); } catch { /* already gone */ }
    delete (this.game as any).pharmacy;
  }
}

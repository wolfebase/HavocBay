/**
 * S113 — The Detail Bay car wash: 26 x 14 m walk-in at block centre (287, -287),
 * north door at (287, -295) facing -z. Room / INTERIORS pattern (id 'carwash').
 * 3 wash bays with foam arches and brush rollers on a conveyor track, a vacuum
 * room, 4 detailing benches with polishers and a spray desk; 1 washer and 4
 * customers, 2 parked car props in the bays.
 * DO: E at a bay for a 3-stage wash (hold E 2 s to foam, A/D to rinse, hold E
 * 2 s to dry - stepping away resets the bay) paying 100-250 dollars; E at a
 * detailing bench for a 5 min shift (polish 6 cars in order, hold E 2 s each,
 * 150-300 dollars); E at the spray desk for an 8 dollar wax (+20 HP, 30 s
 * cooldown). Open 08:00-20:00, bay lights at dusk. Procedural only.
 */
import * as THREE from 'three';
import type { Game, System } from '../core/Game';
import { Room, doorMaterial, pane, glowPanel } from './Interiors';
import { DressKit, sharedDressMaterial } from './DressKit';
import { roomShell } from './RoomShell';
import { canvasTex } from './Materials';
import { mats } from '../render/Mats';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = 287, CZ = -287;
const W = 26, D = 14, FY = 0.18, H = 4.2;
const HW = W / 2, HD = D / 2;
const BLUE = 0x1a7ad8, CYAN = 0x2ad8e8, STEEL = 0xb8c0c8, STEEL_D = 0x6a747c, WHITE = 0xeef2f4;
const WOOD = 0x8a6844, WOOD_D = 0x5e452c, DARK = 0x23282e, YELLOW = 0xffd76a, RED = 0xd83a3a, FOAM = 0xf4fbff;

interface Person { model: CharacterModel; phase: number; kind: 'washer' | 'customer'; }
interface Bay { x: number; z: number; }
interface Bench { x: number; z: number; }
interface Wash { bay: number; stage: number; hold: number; rinse: number; }
interface Shift { order: number[]; idx: number; left: number; hold: number; }

export class RoomCarWash implements System {
  private room!: Room;
  private hint: HTMLDivElement;
  private panel: HTMLDivElement;
  private pTitle: HTMLDivElement;
  private pBody: HTMLDivElement;
  private pFill: HTMLDivElement;
  private signMat!: THREE.MeshStandardMaterial;
  private kitMat: THREE.MeshStandardMaterial | null = null;
  private people: Person[] = [];
  private bays: Bay[] = [];
  private benches: Bench[] = [];
  private bucketSpots: { x: number; z: number; color: number }[] = [];
  private marker!: THREE.Mesh;
  private markerMat!: THREE.MeshStandardMaterial;
  private foam!: THREE.Mesh;
  private sprayPos = { x: CX - 11, z: CZ + 4.5 };
  private wash: Wash | null = null;
  private shift: Shift | null = null;
  private waxCooldownUntil = 0;
  private visible = false;
  private dimmed = false;

  constructor(private game: Game) {
    (game as any).carwash = this;
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#b8ecff;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    this.panel = document.createElement('div');
    this.panel.style.cssText = 'position:fixed;left:50%;bottom:132px;transform:translateX(-50%);width:420px;background:rgba(8,20,34,.92);border:1px solid #2ad8e8;border-radius:10px;padding:12px 16px;color:#d8f4ff;font-family:Rajdhani,sans-serif;z-index:35;display:none;box-shadow:0 0 26px rgba(42,216,232,.35)';
    this.pTitle = document.createElement('div');
    this.pTitle.style.cssText = 'font-size:22px;font-weight:800;letter-spacing:2px;color:#7fe8f0;text-align:center';
    this.pBody = document.createElement('div');
    this.pBody.style.cssText = 'font-size:16px;text-align:center;margin-top:4px;min-height:22px';
    this.pFill = document.createElement('div');
    this.pFill.style.cssText = 'height:100%;width:100%;background:linear-gradient(90deg,#1a7ad8,#2ad8e8,#ffd76a)';
    const bar = document.createElement('div');
    bar.style.cssText = 'position:relative;height:14px;margin-top:10px;background:#10222e;border:1px solid #2ad8e8;border-radius:7px;overflow:hidden';
    bar.append(this.pFill);
    this.panel.append(this.pTitle, this.pBody, bar);
    (document.getElementById('ui') ?? document.body).appendChild(this.panel);
    this.build();
    this.buildPeople();
  }

  debug() {
    return {
      active: this.open(), visible: this.visible, x: CX, z: CZ,
      customers: Math.max(0, this.people.length - 1), washing: !!this.wash,
      stage: this.wash ? this.wash.stage : -1, bays: this.bays.length, benches: this.benches.length,
      shift: this.shift ? `${this.shift.idx}/6` : '', wax: this.game.time < this.waxCooldownUntil,
      tod: +this.game.gfx.timeOfDay.toFixed(2),
    };
  }

  private X(u: number) { return CX + u; }
  private Z(v: number) { return CZ + v; }
  private open() { const h = this.game.gfx.timeOfDay; return h >= 8 && h < 20; }
  private dist(x: number, z: number) { const p = this.game.player.position; return Math.hypot(p.x - x, p.z - z); }
  private heal(n: number) { this.game.player.health = Math.min((this.game.player as any).maxHealth ?? 100, this.game.player.health + n); }

  private car(k: Room['kit'], r: Room, x: number, z: number, color: number) {
    k.box(x, FY, z, 1.9, 0.55, 4.2, color);
    k.box(x, FY + 0.55, z - 0.2, 1.6, 0.55, 2.2, color);
    k.boxC(x, FY + 0.95, z - 0.2, 1.5, 0.4, 2.0, 0x8ab8cc, 0, 0, 0, 0.4);
    k.box(x, FY + 0.1, z - 1.45, 0.34, 0.4, 0.3, DARK); k.box(x, FY + 0.1, z + 1.45, 0.34, 0.4, 0.3, DARK);
    k.box(x - 0.95, FY + 0.1, z - 1.4, 0.3, 0.4, 0.3, DARK); k.box(x - 0.95, FY + 0.1, z + 1.4, 0.3, 0.4, 0.3, DARK);
    k.box(x + 0.95, FY + 0.1, z - 1.4, 0.3, 0.4, 0.3, DARK); k.box(x + 0.95, FY + 0.1, z + 1.4, 0.3, 0.4, 0.3, DARK);
    k.lump(x, FY + 0.45, z - 2.12, 0.35, 0.08, 0.06, 0xfff0c8, 0, 1.6);
    k.lump(x, FY + 0.45, z + 2.12, 0.35, 0.08, 0.06, RED, 0, 0.6);
    r.solid(x, FY, z, 0.95, 0.6, 2.1);
  }

  private build() {
    const root = new THREE.Group(); root.name = 'carwash-root'; this.game.gfx.scene.add(root);
    const r = new Room('Carwash', this.game.world, root, 0xb8e8ff);
    this.room = r;
    const k = r.kit;
    for (let i = 0; i < W; i++) for (let j = 0; j < D; j++) {
      k.box(this.X(-HW + 0.5 + i), FY, this.Z(-HD + 0.5 + j), 1, 0.02, 1, (i + j) % 2 ? 0xa8c0cc : 0x8aa8b8, 0, 0, 4);
    }
    k.box(CX, FY, this.Z(HD), W, H, 0.15, 0xd8e6ea);
    r.solid(CX, FY, this.Z(HD), HW, H / 2, 0.08);
    for (const s of [-1, 1]) { k.box(this.X(s * HW), FY, CZ, 0.15, H, D, 0xd8e6ea); r.solid(this.X(s * HW), FY, CZ, 0.08, H / 2, HD); }
    k.box(this.X(-7.4), FY, this.Z(-HD), 11.2, H, 0.15, 0xd8e6ea);
    k.box(this.X(7.4), FY, this.Z(-HD), 11.2, H, 0.15, 0xd8e6ea);
    k.box(CX, FY + 2.6, this.Z(-HD), 2.4, H - 2.6, 0.15, 0xd8e6ea);
    r.solid(this.X(-7.4), FY, this.Z(-HD), 5.6, H / 2, 0.08);
    r.solid(this.X(7.4), FY, this.Z(-HD), 5.6, H / 2, 0.08);
    r.solid(CX, FY + 2.6, this.Z(-HD), 1.2, (H - 2.6) / 2, 0.08);
    for (const s of [-1, 1]) {
      k.box(this.X(s * 4.6), FY, this.Z(-HD), 2.4, 1.1, 0.15, 0xd8e6ea);
      k.box(this.X(s * 4.6), FY + 2.5, this.Z(-HD), 2.4, H - 2.5, 0.15, 0xd8e6ea);
      pane(r.ext, this.X(s * 4.6), FY + 1.1, this.Z(-HD), 2.4, 1.4, 0.03, 'carwash-glass');
      r.window(this.X(s * 4.6), FY + 1.8, this.Z(-HD), 0, -1, 1.2);
      r.impostor(glowPanel(this.X(s * 4.6), FY + 1.1, this.Z(-HD - 0.25), 2.4, 1.4, 0.02, 0xb8e8ff, 'carwash-impostor'));
    }
    r.ceiling(CX - HW, CZ - HD, CX + HW, CZ + HD, FY + H, 0xf0f2ee, true);
    for (const u of [-10, -5.5, -1]) r.panel(this.X(u), FY + H, this.Z(-1), 2.4, 0.8, 4.6);
    for (const u of [7, 11]) r.panel(this.X(u), FY + H, this.Z(3), 1.4, 0.7, 4.2);
    r.pendant(this.sprayPos.x, FY + H, this.sprayPos.z, 1.1, BLUE, 3.2);
    // ---- wash bays ----
    for (const u of [-10, -5.5, -1]) {
      const x = this.X(u);
      this.bays.push({ x, z: this.Z(-1) });
      k.box(x, FY, this.Z(-1), 3.6, 0.14, 9.6, STEEL_D);
      k.boxC(x, FY + 0.16, this.Z(-1), 2.6, 0.03, 9.4, 0x3a4650, 0, 0, 0, 0.15);
      for (let v = -5.4; v <= 3.4; v += 1.2) k.boxC(x, FY + 0.2, this.Z(v), 0.5, 0.04, 0.18, YELLOW, 0, 0, 0, 0.5);
      for (const s of [-1, 1]) {
        k.box(x + s * 1.9, FY, this.Z(-4.6), 0.22, 3.1, 0.22, BLUE);
        k.box(x + s * 1.9, FY, this.Z(2.6), 0.22, 3.1, 0.22, BLUE);
        k.prism(x + s * 1.62, FY + 0.1, this.Z(-1), 0.28, 2.5, s < 0 ? CYAN : 0x3a8ad8, 10, 0.3);
      }
      for (const v of [-4.6, 2.6]) {
        k.box(x, FY + 3.1, this.Z(v), 4.2, 0.22, 0.22, BLUE);
        k.box(x, FY + 2.9, this.Z(v), 3.8, 0.12, 0.12, CYAN, 0, 1.0);
        for (let i = -1; i <= 1; i++) k.lump(x + i * 1.2, FY + 2.72, this.Z(v), 0.3, 0.18, 0.3, FOAM, i * 0.4, 1.4);
        k.lump(x, FY + 2.9, this.Z(v) - 0.18, 0.12, 0.1, 0.12, 0xfff0c8, 0, 1.8);
      }
      r.solid(x - 1.9, FY, this.Z(-4.6), 0.12, 1.55, 0.12);
      r.solid(x + 1.9, FY, this.Z(2.6), 0.12, 1.55, 0.12);
      this.bucketSpots.push({ x: x - 2.3, z: this.Z(-5.6), color: BLUE }, { x: x + 2.3, z: this.Z(3.6), color: YELLOW }, { x: x - 2.3, z: this.Z(3.6), color: RED });
    }
    this.car(k, r, this.bays[0].x, this.bays[0].z, 0xd8121f);
    this.car(k, r, this.bays[2].x, this.bays[2].z, 0x1a7ad8);
    // ---- vacuum room (east partition with an entrance gap) ----
    k.box(this.X(4.2), FY, this.Z(-3.5), 0.15, H, 5, 0xd8e6ea);
    k.box(this.X(4.2), FY, this.Z(4.2), 0.15, H, 3.6, 0xd8e6ea);
    r.solid(this.X(4.2), FY, this.Z(-3.5), 0.08, H / 2, 2.5);
    r.solid(this.X(4.2), FY, this.Z(4.2), 0.08, H / 2, 1.8);
    k.box(this.X(7.5), FY, this.Z(-5.4), 1.6, 1.1, 1.1, STEEL_D);
    k.box(this.X(7.5), FY + 1.1, this.Z(-5.4), 1.7, 0.06, 1.2, BLUE);
    k.lump(this.X(7.5), FY + 1.25, this.Z(-5.4), 0.35, 0.22, 0.35, FOAM, 0, 0.8);
    k.box(this.X(11), FY, this.Z(-5.4), 1.2, 1.0, 1.0, STEEL_D);
    k.lump(this.X(11), FY + 1.0, this.Z(-5.4), 0.3, 0.2, 0.3, FOAM, 1, 0.8);
    r.solid(this.X(7.5), FY, this.Z(-5.4), 0.8, 0.55, 0.55);
    r.solid(this.X(11), FY, this.Z(-5.4), 0.6, 0.5, 0.5);
    this.bucketSpots.push({ x: this.X(9.3), z: this.Z(-5.4), color: BLUE }, { x: this.X(11), z: this.Z(-3.8), color: YELLOW });
    // ---- detailing benches along the east wall ----
    for (const v of [-4, -1, 2, 5]) {
      const x = this.X(11.6), z = this.Z(v);
      this.benches.push({ x, z });
      k.box(x, FY, z, 0.9, 0.08, 2.4, WOOD);
      for (const dz of [-1, 1]) { k.box(x - 0.35, FY, z + dz, 0.07, 0.78, 0.07, WOOD_D); k.box(x + 0.35, FY, z + dz, 0.07, 0.78, 0.07, WOOD_D); }
      k.lump(x - 0.2, FY + 0.08, z - 0.6, 0.22, 0.12, 0.22, CYAN, 0.4, 1.2);
      k.box(x + 0.25, FY + 0.08, z + 0.5, 0.4, 0.04, 0.6, WHITE);
      k.lump(x + 0.25, FY + 0.12, z - 0.4, 0.12, 0.12, 0.12, YELLOW, 1, 0.6);
      r.solid(x, FY, z, 0.45, 0.4, 1.2);
      r.look(x - 0.9, FY, z, Math.PI / 2);
      this.bucketSpots.push({ x: this.X(10.4), z: z + 1.6, color: BLUE });
    }
    // ---- spray desk ----
    k.box(this.sprayPos.x, FY, this.sprayPos.z, 3.2, 1.05, 0.85, BLUE);
    k.box(this.sprayPos.x, FY + 1.05, this.sprayPos.z, 3.4, 0.05, 0.95, WHITE);
    k.box(this.sprayPos.x - 1.1, FY + 1.1, this.sprayPos.z, 0.55, 0.35, 0.4, STEEL_D);
    k.lump(this.sprayPos.x + 1.1, FY + 1.1, this.sprayPos.z, 0.2, 0.18, 0.2, YELLOW, 0, 1.0);
    r.solid(this.sprayPos.x, FY, this.sprayPos.z, 1.6, 0.52, 0.43);
    r.lamp(this.sprayPos.x, FY + 2.2, this.sprayPos.z, 3.5);
    this.bucketSpots.push({ x: this.sprayPos.x - 2, z: this.sprayPos.z + 0.8, color: YELLOW }, { x: this.sprayPos.x + 2, z: this.sprayPos.z + 0.8, color: BLUE });
    // buckets: one InstancedMesh for every bay / bench / desk
    const buckets = new THREE.InstancedMesh(new THREE.CylinderGeometry(0.28, 0.24, 0.45, 10), mats.std({ roughness: 0.5, metalness: 0.2 }), this.bucketSpots.length);
    const dummy = new THREE.Object3D(); const col = new THREE.Color();
    this.bucketSpots.forEach((b, i) => {
      dummy.position.set(b.x, FY + 0.22, b.z); dummy.rotation.set(0, i * 0.7, 0); dummy.scale.setScalar(1); dummy.updateMatrix();
      buckets.setMatrixAt(i, dummy.matrix); buckets.setColorAt(i, col.setHex(b.color));
    });
    buckets.name = 'carwash-buckets'; buckets.instanceMatrix.needsUpdate = true;
    if (buckets.instanceColor) buckets.instanceColor.needsUpdate = true;
    r.group.add(buckets);
    this.markerMat = mats.unique({ color: 0xffd76a, emissive: 0xffb000, emissiveIntensity: 1.4, roughness: 0.3 });
    this.marker = new THREE.Mesh(new THREE.BoxGeometry(0.55, 0.55, 0.55), this.markerMat);
    this.marker.name = 'carwash-marker'; this.marker.visible = false; r.group.add(this.marker);
    this.foam = new THREE.Mesh(new THREE.IcosahedronGeometry(1.1, 1), mats.std({ color: FOAM, emissive: 0xc8e8ff, emissiveIntensity: 0.7, roughness: 0.9 }));
    this.foam.name = 'carwash-foam'; this.foam.visible = false; r.group.add(this.foam);
    r.door('swing', CX, FY, this.Z(-HD), 0, -1, 2.4, 2.6, doorMaterial(), BLUE);
    r.tick = (t, dt) => this.tickRoom(t, dt);
    r.finish(new THREE.Vector3(CX - HW, FY, CZ - HD), new THREE.Vector3(CX + HW, FY + H, CZ + HD),
      { x: this.sprayPos.x, y: FY, z: this.sprayPos.z - 0.8, yaw: 0 }, { x: CX, z: this.Z(-HD), nx: 0, nz: -1, dist: 35 });
    this.room.group.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh && !this.kitMat && m.name.startsWith('interior-Carwash@')) this.kitMat = m.material as THREE.MeshStandardMaterial;
    });
    const ex = new DressKit(256);
    ex.box(CX, FY + H, CZ, W + 0.3, 0.12, D + 0.3, 0x6a5a44);
    for (const s of [-1, 1]) { ex.box(this.X(s * (HW + 0.05)), FY + H + 0.12, CZ, 0.2, 0.45, D + 0.3, BLUE); ex.box(CX, FY + H + 0.12, this.Z(s * (HD + 0.05)), W + 0.3, 0.45, 0.2, BLUE); }
    roomShell(r, ex, 0xd8e6ea);
    ex.flush(r.ext, 'carwash-shell', sharedDressMaterial(), 420, true);
    const signTex = canvasTex(760, 88, (g) => {
      g.fillStyle = '#0a2038'; g.fillRect(0, 0, 760, 88);
      g.font = 'bold 42px Rajdhani, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.shadowColor = '#2ad8e8'; g.shadowBlur = 16; g.fillStyle = '#d8fbff'; g.fillText('DETAIL BAY CAR WASH', 380, 46);
    });
    this.signMat = new THREE.MeshStandardMaterial({ map: signTex, emissiveMap: signTex, emissive: 0xffffff, emissiveIntensity: 1.2, roughness: 0.4 });
    const sign = new THREE.Mesh(new THREE.PlaneGeometry(12.5, 1.45), this.signMat);
    sign.position.set(CX, FY + H + 0.6, this.Z(-HD) - 0.12); sign.name = 'carwash-sign';
    sign.rotation.y = Math.PI; r.ext.add(sign);
  }

  private person(female: boolean, x: number, z: number, yaw: number, kind: Person['kind']): CharacterModel {
    const m = new CharacterModel(female ? MODELS.woman : MODELS.man);
    m.applyLook(randomLook('casual', female, () => 0.2 + this.people.length * 0.17));
    m.object.position.set(x, FY, z); m.object.rotation.y = yaw; m.object.visible = false;
    this.room.group.add(m.object);
    m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
    this.people.push({ model: m, phase: this.people.length * 1.37, kind });
    return m;
  }

  private buildPeople() {
    this.person(false, this.sprayPos.x, this.sprayPos.z - 0.9, 0, 'washer');
    this.person(true, this.bays[0].x + 2.4, this.bays[0].z, -Math.PI / 2, 'customer');
    this.person(false, this.X(9.3), this.Z(-3.4), Math.PI, 'customer');
    this.person(true, this.X(10.4), this.Z(1), Math.PI / 2, 'customer');
    this.person(false, this.X(10.4), this.Z(4), Math.PI / 2, 'customer');
  }

  private tickRoom(t: number, dt: number) {
    const open = this.open();
    for (const p of this.people) {
      p.model.object.visible = open;
      if (!open) continue;
      p.model.update(dt);
      p.model.object.rotation.y += Math.sin(t * 0.5 + p.phase) * 0.002;
    }
    let mx = 0, mz = 0, showMarker = false;
    if (this.wash) {
      const b = this.bays[this.wash.bay];
      mx = b.x; mz = b.z; showMarker = true;
      this.foam.visible = this.wash.stage < 2;
      this.foam.position.set(b.x, FY + 1.4 + Math.sin(t * 4) * 0.12, b.z);
      this.foam.scale.set(1.6, 0.9, 3.6);
    } else this.foam.visible = false;
    if (this.shift) {
      const bn = this.benches[this.shift.order[this.shift.idx]];
      if (bn) { mx = bn.x; mz = bn.z; showMarker = true; }
    }
    this.marker.visible = showMarker;
    if (showMarker) {
      this.marker.position.set(mx, FY + 2.6 + Math.sin(t * 3) * 0.08, mz);
      this.marker.rotation.y = t * 1.5;
      this.markerMat.emissiveIntensity = 1 + Math.sin(t * 6) * 0.5;
    }
  }

  private endShift(ok: boolean) {
    this.panel.style.display = 'none'; this.shift = null;
    if (ok) {
      const pay = 150 + Math.floor(Math.random() * 151);
      this.game.bus.emit('cash', { amount: pay, reason: 'car wash detailing shift' });
      this.game.bus.emit('toast', { big: 'DETAIL DONE', small: `6 cars polished - ${pay} dollars` });
    } else {
      this.game.bus.emit('toast', { big: 'SHIFT FAILED', small: 'Time ran out - the cars are still dirty' });
    }
  }

  private updateWash(dt: number) {
    const w = this.wash!;
    const b = this.bays[w.bay];
    if (this.game.player.vehicle || this.dist(b.x, b.z) > 6) {
      this.wash = null; this.panel.style.display = 'none';
      this.game.bus.emit('toast', { big: 'BAY RESET', small: 'Stepped away - the wash starts over' });
      this.hint.style.opacity = '0';
      return;
    }
    const near = this.dist(b.x, b.z) < 3.4;
    if (!near) { w.hold = 0; w.rinse = 0; this.panel.style.display = 'none'; }
    if (w.stage === 0) {
      if (near && this.game.input.down('KeyE')) {
        w.hold += dt;
        this.pTitle.textContent = 'FOAMING BAY';
        this.pBody.textContent = `Hold E to foam the car - ${Math.ceil(2 - w.hold)} s`;
        this.panel.style.display = 'block';
        this.pFill.style.width = `${Math.min(100, w.hold / 2 * 100)}%`;
        if (w.hold >= 2) { w.hold = 0; w.stage = 1; this.game.bus.emit('toast', { big: 'FOAMED', small: 'Now rinse with A / D' }); }
      } else {
        w.hold = Math.max(0, w.hold - dt * 2);
        if (near) { this.panel.style.display = 'none'; this.hint.textContent = `BAY ${w.bay + 1} - hold E to foam`; this.hint.style.opacity = '1'; }
      }
    } else if (w.stage === 1) {
      if (near && (this.game.input.down('KeyA') || this.game.input.down('KeyD'))) {
        w.rinse += dt;
        this.pTitle.textContent = 'RINSING BAY';
        this.pBody.textContent = `A / D to rinse - ${Math.ceil(2 - w.rinse)} s`;
        this.panel.style.display = 'block';
        this.pFill.style.width = `${Math.min(100, w.rinse / 2 * 100)}%`;
        if (w.rinse >= 2) { w.rinse = 0; w.stage = 2; this.game.bus.emit('toast', { big: 'RINSED', small: 'Now hold E to dry' }); }
      } else if (near && this.game.input.down('KeyE')) {
        w.rinse = 0;
        this.game.bus.emit('toast', { big: 'RINSE RESET', small: 'Use A / D, not E, to rinse' });
      } else {
        if (near) { this.panel.style.display = 'none'; this.hint.textContent = `BAY ${w.bay + 1} - hold A or D to rinse`; this.hint.style.opacity = '1'; }
      }
    } else {
      if (near && this.game.input.down('KeyE')) {
        w.hold += dt;
        this.pTitle.textContent = 'DRYING BAY';
        this.pBody.textContent = `Hold E to dry the car - ${Math.ceil(2 - w.hold)} s`;
        this.panel.style.display = 'block';
        this.pFill.style.width = `${Math.min(100, w.hold / 2 * 100)}%`;
        if (w.hold >= 2) {
          const pay = 100 + Math.floor(Math.random() * 151);
          this.wash = null; this.panel.style.display = 'none';
          this.game.bus.emit('cash', { amount: pay, reason: 'car wash bay' });
          this.game.bus.emit('toast', { big: 'SHINY!', small: `Bay ${w.bay + 1} washed - ${pay} dollars` });
        }
      } else {
        w.hold = Math.max(0, w.hold - dt * 2);
        if (near) { this.panel.style.display = 'none'; this.hint.textContent = `BAY ${w.bay + 1} - hold E to dry`; this.hint.style.opacity = '1'; }
      }
    }
  }

  private updateShift(dt: number) {
    const s = this.shift!;
    s.left -= dt;
    if (s.left <= 0) { this.endShift(false); this.hint.style.opacity = '0'; return; }
    const target = this.benches[s.order[s.idx]];
    const near = this.dist(target.x, target.z) < 2.8;
    if (near && this.game.input.down('KeyE')) {
      s.hold += dt;
      this.pTitle.textContent = 'DETAILING SHIFT';
      this.pBody.textContent = `Car ${s.idx + 1}/6 at the gold bench - hold E - ${Math.ceil(s.left)} s left`;
      this.panel.style.display = 'block';
      this.pFill.style.width = `${Math.min(100, s.hold / 2 * 100)}%`;
      if (s.hold >= 2) {
        s.idx++; s.hold = 0;
        this.game.bus.emit('toast', { big: `CAR ${s.idx} POLISHED`, small: s.idx >= 6 ? 'All done - heading to the desk' : 'Next car is marked in gold' });
        if (s.idx >= 6) this.endShift(true);
      }
    } else {
      s.hold = Math.max(0, s.hold - dt * 2);
      this.panel.style.display = 'none';
      this.hint.textContent = `DETAILING ${s.idx + 1}/6 - ${Math.ceil(s.left)} s - follow the gold marker`;
      this.hint.style.opacity = '1';
    }
  }

  update(dt: number) {
    const p = this.game.player.position;
    this.visible = this.room.group.visible;
    if (Math.hypot(p.x - CX, p.z - CZ) < 150) this.game.frameBlips.push({ x: CX, z: CZ, color: '#2ad8e8' });
    this.signMat.emissiveIntensity = 1.1 + this.game.gfx.night * 0.5;
    const dim = !this.open();
    if (dim !== this.dimmed) { this.dimmed = dim; if (this.kitMat) this.kitMat.color.setScalar(dim ? 0.3 : 1); }
    if (this.wash) { this.updateWash(dt); return; }
    if (this.shift) { this.updateShift(dt); return; }
    if (Math.hypot(p.x - CX, p.z - CZ) > 600 || this.game.player.vehicle) { this.hint.style.opacity = '0'; return; }
    if (!this.open()) {
      this.hint.textContent = 'DETAIL BAY - CLOSED (08:00-20:00)';
      this.hint.style.opacity = Math.hypot(p.x - CX, p.z - CZ) < 60 ? '1' : '0';
      return;
    }
    let bayIdx = -1, bayDist = 3.2;
    this.bays.forEach((b, i) => { const d = this.dist(b.x, b.z); if (d < bayDist) { bayDist = d; bayIdx = i; } });
    let benchIdx = -1, benchDist = 2.8;
    this.benches.forEach((b, i) => { const d = this.dist(b.x, b.z); if (d < benchDist) { benchDist = d; benchIdx = i; } });
    const nearSpray = this.dist(this.sprayPos.x, this.sprayPos.z) < 2.8;
    if (bayIdx >= 0) {
      if (this.game.input.pressed('KeyE')) {
        this.wash = { bay: bayIdx, stage: 0, hold: 0, rinse: 0 };
        this.game.bus.emit('toast', { big: 'WASH BAY', small: `Bay ${bayIdx + 1} - hold E to foam` });
      }
      this.hint.textContent = `E - Wash bay ${bayIdx + 1} (foam, rinse, dry)`;
      this.hint.style.opacity = '1';
    } else if (benchIdx >= 0) {
      if (this.game.input.pressed('KeyE')) {
        const order: number[] = [];
        for (let i = 0; i < 6; i++) order.push(Math.floor(Math.random() * this.benches.length));
        this.shift = { order, idx: 0, left: 300, hold: 0 };
        this.game.bus.emit('toast', { big: 'DETAILING SHIFT', small: '6 cars in order, hold E 2 s each, 5 minutes' });
      }
      this.hint.textContent = 'E - Start detailing shift (5 min, 6 cars)';
      this.hint.style.opacity = '1';
    } else if (nearSpray) {
      if (this.game.input.pressed('KeyE')) {
        if (this.game.time < this.waxCooldownUntil) this.game.bus.emit('toast', { big: 'SPRAY DESK', small: 'The wax just went on' });
        else if (this.game.player.cash < 8) this.game.bus.emit('toast', { big: 'SPRAY DESK', small: 'A wax is 8 dollars' });
        else {
          this.waxCooldownUntil = this.game.time + 30;
          this.game.bus.emit('cash', { amount: -8, reason: 'car wash wax' });
          this.heal(20);
          this.game.bus.emit('toast', { big: 'WAXED!', small: '8 dollars - +20 HP' });
        }
      }
      this.hint.textContent = 'E - Wax treatment (8 dollars, +20 HP)';
      this.hint.style.opacity = '1';
    } else {
      this.hint.style.opacity = '0';
    }
  }
}

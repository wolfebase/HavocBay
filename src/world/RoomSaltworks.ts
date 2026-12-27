/**
 * S103 — The Saltworks: 22 x 13 m walk-in salt cooperative at block centre
 * (-451, 123) in Rust Docks, north door at (-451, 115) facing -z.
 * Room / INTERIORS pattern (id 'saltworks'). Weighing table, 6 sack racks
 * (9 instanced sacks), drying rack, ledger desk, salt-barn partition and
 * 8 outdoor salt pans behind the shed. 2 salters + 6 buyers.
 * DO: E at a pan for a 4 min raking shift (visit 6 pans in order, hold E 2 s,
 * briny pan first pays a bonus, 150-300 dollars); E at the weighing table for
 * a 5 min weighing shift (8 sacks, A/D picks fine / coarse / sea, hold E 1 s,
 * wrong grade resets the sack, 120-250 dollars); E at the ledger for a 5 dollar
 * tasting (+10 HP). Open 07:00-19:00, shed lamps at night. Procedural only.
 */
import * as THREE from 'three';
import type { Game, System } from '../core/Game';
import { Room, doorMaterial, pane, glowPanel } from './Interiors';
import { DressKit, sharedDressMaterial } from './DressKit';
import { roomShell } from './RoomShell';
import { mats } from '../render/Mats';
import { canvasTex } from './Materials';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = -451, CZ = 123;
const W = 22, D = 13, FY = 0.18, H = 3.6;
const HW = W / 2, HD = D / 2;
const SALT = 0xf2efe2, SALT2 = 0xdcd8c6, BRINE = 0x9ad8e8, WOOD = 0x8a6844, WOOD_D = 0x5e452c;
const STEEL = 0x9aa4ac, STEEL_D = 0x5a646c, RUST = 0x9a5a34, BRICK = 0xa85a3a, CREAM = 0xe8e2d4, GOLD = 0xd8a838, RED = 0xb03a3a;
const GRADES = ['FINE', 'COARSE', 'SEA'];
const GRADE_COLS = [0xffffff, 0xe8e0c8, 0xc8dce8];

const PAN_XS = [-9, -3, 3, 9];
const PAN_ZS = [13.5, 19.5];
interface Pan { x: number; z: number; }
const PANS: Pan[] = [];
for (const v of PAN_ZS) for (const u of PAN_XS) PANS.push({ x: CX + u, z: CZ + v });

interface Person { model: CharacterModel; phase: number; role: 'salter' | 'buyer'; }
interface Shift { kind: 'rake' | 'weigh'; idx: number; left: number; hold: number; grade: number; target: number; order: number[]; }

export class RoomSaltworks implements System {
  private room!: Room;
  private hint: HTMLDivElement;
  private panel: HTMLDivElement;
  private pTitle: HTMLDivElement;
  private pBody: HTMLDivElement;
  private pFill: HTMLDivElement;
  private signMat!: THREE.MeshStandardMaterial;
  private kitMat: THREE.MeshStandardMaterial | null = null;
  private people: Person[] = [];
  private marker!: THREE.Mesh;
  private markerMat!: THREE.MeshStandardMaterial;
  private brinySheen!: THREE.Mesh;
  private brinyMat!: THREE.MeshStandardMaterial;
  private tableSack!: THREE.Mesh;
  private tableSackMat!: THREE.MeshStandardMaterial;
  private weighPos = { x: CX - 8, z: CZ - 3.5 };
  private ledgerPos = { x: CX + 7.5, z: CZ + 3.8 };
  private shift: Shift | null = null;
  private tasteCooldownUntil = 0;
  private lastTod = 0;
  private visible = false;
  private dimmed = false;

  constructor(private game: Game) {
    (game as any).saltworks = this;
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#fff2c8;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    this.panel = document.createElement('div');
    this.panel.style.cssText = 'position:fixed;left:50%;bottom:132px;transform:translateX(-50%);width:420px;background:rgba(28,20,12,.92);border:1px solid #d8a838;border-radius:10px;padding:12px 16px;color:#fff2c8;font-family:Rajdhani,sans-serif;z-index:35;display:none;box-shadow:0 0 26px rgba(216,168,56,.35)';
    this.pTitle = document.createElement('div');
    this.pTitle.style.cssText = 'font-size:22px;font-weight:800;letter-spacing:2px;color:#ffd76a;text-align:center';
    this.pBody = document.createElement('div');
    this.pBody.style.cssText = 'font-size:16px;text-align:center;margin-top:4px;min-height:22px';
    this.pFill = document.createElement('div');
    this.pFill.style.cssText = 'height:100%;width:100%;background:linear-gradient(90deg,#d8a838,#9ad8e8)';
    const bar = document.createElement('div');
    bar.style.cssText = 'position:relative;height:14px;margin-top:10px;background:#241a0e;border:1px solid #d8a838;border-radius:7px;overflow:hidden';
    bar.append(this.pFill);
    this.panel.append(this.pTitle, this.pBody, bar);
    (document.getElementById('ui') ?? document.body).appendChild(this.panel);
    this.build();
    this.buildPeople();
  }

  debug() {
    return {
      active: this.open(), visible: this.visible, x: CX, z: CZ,
      buyers: this.people.length, pans: PANS.length, shift: this.shift ? `${this.shift.kind} ${this.shift.idx}/${this.shift.kind === 'rake' ? 6 : 8}` : '',
      tod: +this.game.gfx.timeOfDay.toFixed(2),
    };
  }

  private X(u: number) { return CX + u; }
  private Z(v: number) { return CZ + v; }
  private open() { const h = this.game.gfx.timeOfDay; return h >= 7 && h < 19; }
  private dist(x: number, z: number) { const p = this.game.player.position; return Math.hypot(p.x - x, p.z - z); }

  private build() {
    const root = new THREE.Group(); root.name = 'saltworks-root'; this.game.gfx.scene.add(root);
    const r = new Room('Saltworks', this.game.world, root, 0xffe0a8);
    this.room = r;
    const k = r.kit;
    for (let i = 0; i < W; i++) for (let j = 0; j < D; j++) {
      k.box(this.X(-HW + 0.5 + i), FY, this.Z(-HD + 0.5 + j), 1, 0.02, 1, (i + j) % 2 ? 0xc8bc9e : 0xb8a888, 0, 0, 4);
    }
    k.box(CX, FY, this.Z(HD), W, H, 0.15, BRICK);
    r.solid(CX, FY, this.Z(HD), HW, H / 2, 0.08);
    for (const s of [-1, 1]) { k.box(this.X(s * HW), FY, CZ, 0.15, H, D, BRICK); r.solid(this.X(s * HW), FY, CZ, 0.08, H / 2, HD); }
    k.box(this.X(-7.6), FY, this.Z(-HD), 8.4, H, 0.15, BRICK);
    k.box(this.X(7.6), FY, this.Z(-HD), 8.4, H, 0.15, BRICK);
    k.box(CX, FY + 2.6, this.Z(-HD), 2.4, H - 2.6, 0.15, BRICK);
    r.solid(this.X(-7.6), FY, this.Z(-HD), 4.2, H / 2, 0.08);
    r.solid(this.X(7.6), FY, this.Z(-HD), 4.2, H / 2, 0.08);
    r.solid(CX, FY + 2.6, this.Z(-HD), 1.2, (H - 2.6) / 2, 0.08);
    for (const s of [-1, 1]) {
      k.box(this.X(s * 4.8), FY, this.Z(-HD), 2.4, 1.1, 0.15, BRICK);
      k.box(this.X(s * 4.8), FY + 2.5, this.Z(-HD), 2.4, H - 2.5, 0.15, BRICK);
      pane(r.ext, this.X(s * 4.8), FY + 1.1, this.Z(-HD), 2.4, 1.4, 0.03, 'saltworks-glass');
      r.window(this.X(s * 4.8), FY + 1.8, this.Z(-HD), 0, -1, 1.2);
      r.impostor(glowPanel(this.X(s * 4.8), FY + 1.1, this.Z(-HD - 0.25), 2.4, 1.4, 0.02, 0xffe0a8, 'saltworks-impostor'));
    }
    r.ceiling(CX - HW, CZ - HD, CX + HW, CZ + HD, FY + H, 0xf0e8d8, true);
    for (const u of [-7, -2.5, 2.5, 7]) for (const v of [-3.5, 1, 4.5]) r.panel(this.X(u), FY + H, this.Z(v), 1.6, 0.7, 4.4);

    // weighing table + scale
    k.box(this.weighPos.x, FY, this.weighPos.z, 3.4, 1.02, 1.1, WOOD);
    k.box(this.weighPos.x, FY + 1.02, this.weighPos.z, 3.6, 0.05, 1.3, WOOD_D);
    k.box(this.weighPos.x - 1.2, FY + 1.25, this.weighPos.z, 0.5, 0.4, 0.5, STEEL_D);
    k.prism(this.weighPos.x - 1.2, FY + 1.5, this.weighPos.z, 0.22, 0.08, STEEL, 12);
    k.box(this.weighPos.x + 1.2, FY + 1.15, this.weighPos.z, 0.6, 0.25, 0.4, GOLD, 0, 0.8);
    r.solid(this.weighPos.x, FY, this.weighPos.z, 1.7, 0.51, 0.55);
    r.lamp(this.weighPos.x, FY + 2.3, this.weighPos.z, 3.6);
    this.tableSackMat = mats.unique({ color: GRADE_COLS[0], roughness: 0.9 });
    this.tableSack = new THREE.Mesh(new THREE.BoxGeometry(0.85, 0.65, 0.6), this.tableSackMat);
    this.tableSack.name = 'saltworks-table-sack';
    this.tableSack.position.set(this.weighPos.x + 0.2, FY + 1.37, this.weighPos.z);
    r.group.add(this.tableSack);

    // drying rack along the north wall
    for (const u of [-5, -2.5, 0, 2.5, 5]) {
      k.box(this.X(u), FY + 2.1, this.Z(-5.9), 0.06, 0.06, 1.8, WOOD_D);
      k.box(this.X(u), FY + 2.1, this.Z(-4.1), 0.06, 0.06, 1.8, WOOD_D);
    }
    k.box(this.X(-2.5), FY + 2.1, this.Z(-5.9), 10, 0.06, 0.06, WOOD_D);
    k.box(this.X(-2.5), FY + 2.1, this.Z(-4.1), 10, 0.06, 0.06, WOOD_D);
    for (let i = 0; i < 5; i++) {
      k.box(this.X(-4.6 + i * 2.2), FY + 1.7, this.Z(-5.0), 1.6, 0.7, 0.06, i % 2 ? SALT : BRINE, 0, i % 2 ? 0.4 : 0.3);
      k.box(this.X(-4.6 + i * 2.2), FY + 0.25, this.Z(-5.0), 1.4, 0.5, 0.4, WOOD_D);
    }
    r.solid(this.X(-2.5), FY, this.Z(-5.0), 5, 0.25, 0.3);

    // sack racks along the east wall: 3 racks, 3 instanced sacks each
    const sackDefs: { x: number; y: number; z: number; col: number }[] = [];
    for (const v of [-4, 0, 4]) {
      const x = this.X(9.8), z = this.Z(v);
      k.box(x, FY, z, 0.55, 2.0, 3.2, STEEL_D);
      k.box(x - 0.3, FY + 0.6, z, 0.1, 0.06, 3.0, STEEL);
      k.box(x - 0.3, FY + 1.3, z, 0.1, 0.06, 3.0, STEEL);
      for (let s = 0; s < 3; s++) sackDefs.push({ x: x - 0.42, y: FY + 0.4, z: z - 1.0 + s * 1.0, col: [SALT, SALT2, 0xefe8d0][s % 3] });
      r.solid(x, FY, z, 0.3, 1.0, 1.6);
      r.look(x - 0.8, FY, z, -Math.PI / 2);
    }
    const sacks = new THREE.InstancedMesh(new THREE.BoxGeometry(0.85, 0.7, 0.7), mats.std({ roughness: 0.95 }), sackDefs.length);
    const dummy = new THREE.Object3D(); const col = new THREE.Color();
    sackDefs.forEach((d, i) => {
      dummy.position.set(d.x, d.y + 0.35, d.z); dummy.rotation.set(0, 0.12 * i, 0); dummy.scale.setScalar(1); dummy.updateMatrix();
      sacks.setMatrixAt(i, dummy.matrix); sacks.setColorAt(i, col.setHex(d.col));
    });
    sacks.name = 'saltworks-sacks'; sacks.instanceMatrix.needsUpdate = true;
    if (sacks.instanceColor) sacks.instanceColor.needsUpdate = true;
    r.group.add(sacks);

    // salt barn partition (south-west) with salt piles behind it
    k.box(this.X(-7), FY, this.Z(4.2), 8, H - 0.4, 0.12, 0x8a6a44);
    k.box(this.X(-11), FY, this.Z(4.2), 0.12, H - 0.4, 1.2, 0x8a6a44);
    r.solid(this.X(-7), FY, this.Z(4.2), 4, (H - 0.4) / 2, 0.06);
    for (let i = 0; i < 3; i++) k.lump(this.X(-9.6 + i * 2.6), FY + 0.35, this.Z(5.4), 1.1, 0.55, 1.1, SALT, 0, 0.3);
    for (const [u, v] of [[-1, 2], [1, 2]] as [number, number][]) {
      k.prism(this.X(u), FY, this.Z(v), 0.4, 0.4, RUST, 8);
      k.box(this.X(u), FY + 0.4, this.Z(v), 0.7, 0.5, 0.7, WOOD_D);
    }
    // ledger desk
    k.box(this.ledgerPos.x, FY, this.ledgerPos.z, 3.4, 1.05, 1.1, WOOD);
    k.box(this.ledgerPos.x, FY + 1.05, this.ledgerPos.z, 3.6, 0.05, 1.3, GOLD);
    k.box(this.ledgerPos.x - 1.1, FY + 1.15, this.ledgerPos.z, 0.7, 0.2, 0.5, 0x2a2018);
    k.box(this.ledgerPos.x + 1.1, FY + 1.15, this.ledgerPos.z, 0.4, 0.25, 0.3, CREAM);
    r.solid(this.ledgerPos.x, FY, this.ledgerPos.z, 1.7, 0.52, 0.55);
    r.lamp(this.ledgerPos.x, FY + 2.3, this.ledgerPos.z, 3.6);
    for (let i = 0; i < 3; i++) r.seat(this.ledgerPos.x, FY, this.Z(5.2 + i * 0.9), Math.PI);

    // marker + briny sheen
    this.markerMat = mats.unique({ color: 0xffd76a, emissive: 0xffb000, emissiveIntensity: 1.4, roughness: 0.3 });
    this.marker = new THREE.Mesh(new THREE.BoxGeometry(0.55, 0.55, 0.55), this.markerMat);
    this.marker.name = 'saltworks-marker'; this.marker.visible = false; this.game.gfx.scene.add(this.marker);
    this.brinyMat = mats.unique({ color: 0x9ad8e8, transparent: true, opacity: 0.55, roughness: 0.1, metalness: 0.2 });
    this.brinySheen = new THREE.Mesh(new THREE.PlaneGeometry(5.2, 3.7).rotateX(-Math.PI / 2), this.brinyMat);
    this.brinySheen.name = 'saltworks-briny'; this.brinySheen.visible = false; this.brinySheen.position.y = FY + 0.16;
    this.game.gfx.scene.add(this.brinySheen);

    r.door('swing', CX, FY, this.Z(-HD), 0, -1, 2.4, 2.6, doorMaterial(), RUST);
    r.tick = (t, dt) => this.tickRoom(t, dt);
    r.finish(new THREE.Vector3(CX - HW, FY, CZ - HD), new THREE.Vector3(CX + HW, FY + H, CZ + HD),
      { x: this.ledgerPos.x, y: FY, z: this.ledgerPos.z - 0.9, yaw: 0 }, { x: CX, z: this.Z(-HD), nx: 0, nz: -1, dist: 35 });
    this.room.group.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh && !this.kitMat && m.name.startsWith('interior-Saltworks@')) this.kitMat = m.material as THREE.MeshStandardMaterial;
    });
    const ex = new DressKit(256);
    ex.box(CX, FY + H, CZ, W + 0.3, 0.12, D + 0.3, 0x6a5a44);
    for (const s of [-1, 1]) { ex.box(this.X(s * (HW + 0.05)), FY + H + 0.12, CZ, 0.2, 0.45, D + 0.3, RUST); ex.box(CX, FY + H + 0.12, this.Z(s * (HD + 0.05)), W + 0.3, 0.45, 0.2, RUST); }
    roomShell(r, ex, 0xa85a3a, false, 2);
    ex.flush(r.ext, 'saltworks-shell', sharedDressMaterial(), 420, true);
    const signTex = canvasTex(760, 88, (g) => {
      g.fillStyle = '#3a2412'; g.fillRect(0, 0, 760, 88);
      g.font = 'bold 42px Rajdhani, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.shadowColor = '#ffb000'; g.shadowBlur = 16; g.fillStyle = '#fff2c8'; g.fillText('THE SALTWORKS', 380, 46);
    });
    this.signMat = new THREE.MeshStandardMaterial({ map: signTex, emissiveMap: signTex, emissive: 0xffffff, emissiveIntensity: 1.1, roughness: 0.4 });
    const sign = new THREE.Mesh(new THREE.PlaneGeometry(12, 1.39), this.signMat);
    sign.position.set(CX, FY + H + 0.6, this.Z(-HD) - 0.12); sign.name = 'saltworks-sign';
    sign.rotation.y = Math.PI; r.ext.add(sign);
    this.buildPans();
  }

  private buildPans() {
    const pans = new THREE.InstancedMesh(new THREE.BoxGeometry(5, 0.28, 3.5), mats.std({ roughness: 0.6, metalness: 0.35 }), PANS.length);
    const dummy = new THREE.Object3D(); const col = new THREE.Color();
    PANS.forEach((p, i) => {
      dummy.position.set(p.x, FY + 0.14, p.z); dummy.rotation.set(0, 0, 0); dummy.scale.setScalar(1); dummy.updateMatrix();
      pans.setMatrixAt(i, dummy.matrix); pans.setColorAt(i, col.setHex(i % 2 ? RUST : STEEL_D));
    });
    pans.name = 'saltworks-pans'; pans.instanceMatrix.needsUpdate = true;
    if (pans.instanceColor) pans.instanceColor.needsUpdate = true;
    const panRoot = new THREE.Group(); panRoot.name = 'saltworks-pans-root'; this.game.gfx.scene.add(panRoot);
    panRoot.add(pans);
    const pk = new DressKit(128);
    PANS.forEach((p) => {
      pk.box(p.x, FY + 0.3, p.z, 4.7, 0.04, 3.2, 0xeef2e8, 0, 0, 3);
      for (let i = -1; i <= 1; i++) pk.box(p.x + i * 1.55, FY + 0.32, p.z, 0.08, 0.02, 3.2, 0xc8c2a8, 0, 0, 2);
      pk.box(p.x - 2.4, FY + 0.15, p.z, 0.15, 0.3, 3.6, WOOD_D);
      pk.box(p.x + 2.4, FY + 0.15, p.z, 0.15, 0.3, 3.6, WOOD_D);
      pk.box(p.x, FY + 0.15, p.z - 1.7, 5.0, 0.3, 0.15, WOOD_D);
      pk.box(p.x, FY + 0.15, p.z + 1.7, 5.0, 0.3, 0.15, WOOD_D);
    });
    pk.flush(panRoot, 'saltworks-pan-dress', sharedDressMaterial(), 420, false);
  }

  private person(female: boolean, x: number, z: number, yaw: number, role: Person['role']): CharacterModel {
    const m = new CharacterModel(female ? MODELS.woman : MODELS.man);
    m.applyLook(randomLook('casual', female, () => 0.3 + this.people.length * 0.16));
    m.object.position.set(x, FY, z); m.object.rotation.y = yaw; m.object.visible = false;
    this.room.group.add(m.object);
    m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
    this.people.push({ model: m, phase: this.people.length * 1.43, role });
    return m;
  }

  private buildPeople() {
    this.person(false, this.weighPos.x, this.weighPos.z - 1.0, 0, 'salter');
    this.person(true, this.X(-2.5), this.Z(-3.6), Math.PI, 'salter');
    this.person(true, this.X(8.9), this.Z(-4), -Math.PI / 2, 'buyer');
    this.person(false, this.X(8.9), this.Z(0), -Math.PI / 2, 'buyer');
    this.person(true, this.X(8.9), this.Z(4), -Math.PI / 2, 'buyer');
    this.person(false, this.ledgerPos.x, this.Z(5.2), Math.PI, 'buyer');
    this.person(true, this.ledgerPos.x, this.Z(6.1), Math.PI, 'buyer');
    this.person(false, this.X(-1), this.Z(2), 0.6, 'buyer');
  }

  private tickRoom(t: number, dt: number) {
    const open = this.open();
    for (const p of this.people) {
      p.model.object.visible = open;
      if (!open) continue;
      p.model.update(dt);
      p.model.object.rotation.y += Math.sin(t * 0.5 + p.phase) * 0.002;
    }
    if (this.shift?.kind === 'weigh') {
      this.tableSackMat.color.setHex(GRADE_COLS[this.shift.grade]);
      this.tableSack.scale.setScalar(this.shift.grade === 0 ? 0.85 : this.shift.grade === 1 ? 1.1 : 1.0);
    }
  }

  private startRake(firstPan: number) {
    const rest = PANS.map((_, i) => i).filter((i) => i !== firstPan).sort(() => Math.random() - 0.5);
    this.shift = { kind: 'rake', idx: 0, left: 240, hold: 0, grade: 0, target: 0, order: [firstPan, ...rest].slice(0, 6) };
    this.game.bus.emit('toast', { big: 'RAKING SHIFT', small: '6 pans in order, hold E 2 s each - first pan is briny, +50 bonus, 4 minutes' });
  }

  private startWeigh() {
    this.shift = { kind: 'weigh', idx: 0, left: 300, hold: 0, grade: 0, target: Math.floor(Math.random() * 3), order: [] };
    this.game.bus.emit('toast', { big: 'WEIGHING SHIFT', small: '8 sacks, A/D picks the grade, hold E 1 s - 5 minutes' });
  }

  private finishShift(kind: 'rake' | 'weigh') {
    this.panel.style.display = 'none'; this.hint.style.opacity = '0';
    const pay = kind === 'rake' ? 150 + Math.floor(Math.random() * 151) + 50 : 120 + Math.floor(Math.random() * 131);
    this.shift = null;
    this.game.bus.emit('cash', { amount: pay, reason: kind === 'rake' ? 'saltworks raking shift' : 'saltworks weighing shift' });
    this.game.bus.emit('toast', { big: 'SHIFT DONE', small: kind === 'rake' ? `All 6 pans raked, briny bonus included - ${pay} dollars` : `All 8 sacks weighed - ${pay} dollars` });
  }

  private failShift() {
    this.panel.style.display = 'none'; this.hint.style.opacity = '0'; this.shift = null;
    this.game.bus.emit('toast', { big: 'SHIFT FAILED', small: 'Time ran out - the pans wait for no one' });
  }

  update(dt: number) {
    const p = this.game.player.position;
    this.visible = this.room.group.visible;
    const t = this.game.time;
    if (this.shift?.kind === 'rake' && this.shift.order[this.shift.idx] !== undefined) {
      const pan = PANS[this.shift.order[this.shift.idx]];
      this.marker.visible = true;
      this.marker.position.set(pan.x, FY + 2.2 + Math.sin(t * 3) * 0.08, pan.z);
      this.marker.rotation.y = t * 1.5;
      this.markerMat.emissiveIntensity = 1 + Math.sin(t * 6) * 0.5;
      const first = PANS[this.shift.order[0]];
      this.brinySheen.visible = true;
      this.brinySheen.position.x = first.x; this.brinySheen.position.z = first.z;
      this.brinyMat.opacity = 0.4 + Math.sin(t * 2.4) * 0.15;
    } else if (this.shift?.kind === 'weigh') {
      this.marker.visible = true;
      this.marker.position.set(this.weighPos.x, FY + 2.4 + Math.sin(t * 3) * 0.08, this.weighPos.z);
      this.marker.rotation.y = t * 1.5;
      this.brinySheen.visible = false;
    } else { this.marker.visible = false; this.brinySheen.visible = false; }
    if (Math.hypot(p.x - CX, p.z - CZ) < 150) this.game.frameBlips.push({ x: CX, z: CZ, color: '#ffd76a' });
    const tod = this.game.gfx.timeOfDay;
    if (this.lastTod > tod + 12) { /* day rollover: nothing persisted here */ }
    this.lastTod = tod;
    this.signMat.emissiveIntensity = 1.1 + this.game.gfx.night * 0.5;
    const dim = !this.open();
    if (dim !== this.dimmed) { this.dimmed = dim; if (this.kitMat) this.kitMat.color.setScalar(dim ? 0.3 : 1); }
    if (this.shift) {
      this.shift.left -= dt;
      if (this.shift.left <= 0) { this.failShift(); return; }
      if (this.shift.kind === 'rake') {
        const target = PANS[this.shift.order[this.shift.idx]];
        const near = target && this.dist(target.x, target.z) < 2.8;
        if (near && this.game.input.down('KeyE')) {
          this.shift.hold += dt;
          this.pTitle.textContent = 'RAKING SHIFT';
          this.pBody.textContent = `Pan ${this.shift.idx + 1}/6 - HOLD E to rake - ${Math.ceil(this.shift.left)} s left${this.shift.idx === 0 ? ' - briny pan: bonus' : ''}`;
          this.panel.style.display = 'block';
          this.pFill.style.width = `${Math.min(100, this.shift.hold / 2 * 100)}%`;
          if (this.shift.hold >= 2) {
            this.shift.idx++; this.shift.hold = 0;
            this.game.bus.emit('toast', { big: `PAN ${this.shift.idx} RAKED`, small: this.shift.idx >= 6 ? 'Last pan - tally at the desk' : 'Next pan marked in gold' });
            if (this.shift.idx >= 6) this.finishShift('rake');
          }
        } else {
          this.shift.hold = Math.max(0, this.shift.hold - dt * 2);
          this.panel.style.display = 'none';
          this.hint.textContent = `RAKING ${this.shift.idx + 1}/6 - ${Math.ceil(this.shift.left)} s left - follow the gold marker`;
          this.hint.style.opacity = '1';
        }
      } else {
        if (this.game.input.pressed('KeyA')) this.shift.grade = (this.shift.grade + 2) % 3;
        if (this.game.input.pressed('KeyD')) this.shift.grade = (this.shift.grade + 1) % 3;
        const near = this.dist(this.weighPos.x, this.weighPos.z) < 3.2;
        this.pTitle.textContent = 'WEIGHING SHIFT';
        this.pBody.textContent = `Sack ${this.shift.idx + 1}/8 - grade ${GRADES[this.shift.grade]} - needs ${GRADES[this.shift.target]} - ${Math.ceil(this.shift.left)} s - ${near ? 'HOLD E to weigh' : 'go to the weighing table'}`;
        this.panel.style.display = near ? 'block' : 'none';
        this.pFill.style.width = `${Math.min(100, this.shift.hold * 100)}%`;
        if (near && this.game.input.down('KeyE')) {
          this.shift.hold += dt;
          if (this.shift.hold >= 1) {
            if (this.shift.grade === this.shift.target) {
              this.shift.idx++; this.shift.hold = 0;
              this.game.bus.emit('toast', { big: `SACK ${this.shift.idx} ${GRADES[this.shift.target]}`, small: this.shift.idx >= 8 ? 'Last sack - tally at the desk' : 'Next sack on the table' });
              if (this.shift.idx >= 8) this.finishShift('weigh');
              else this.shift.target = Math.floor(Math.random() * 3);
            } else {
              this.shift.hold = 0;
              this.game.bus.emit('toast', { big: 'WRONG GRADE', small: `That sack is ${GRADES[this.shift.target]}, not ${GRADES[this.shift.grade]} - re-weigh it` });
            }
          }
        } else {
          this.shift.hold = Math.max(0, this.shift.hold - dt * 2);
          if (!near) {
            this.hint.textContent = `WEIGHING ${this.shift.idx + 1}/8 - ${Math.ceil(this.shift.left)} s left - A/D grade, hold E at the table`;
            this.hint.style.opacity = '1';
          } else this.hint.style.opacity = '0';
        }
      }
      return;
    }
    if (Math.hypot(p.x - CX, p.z - CZ) > 600 || this.game.player.vehicle) { this.hint.style.opacity = '0'; return; }
    if (!this.open()) {
      this.hint.textContent = 'THE SALTWORKS - CLOSED (07:00-19:00)';
      this.hint.style.opacity = Math.hypot(p.x - CX, p.z - CZ) < 80 ? '1' : '0';
      return;
    }
    const panIdx = PANS.findIndex((pn) => this.dist(pn.x, pn.z) < 2.8);
    if (panIdx >= 0) {
      if (this.game.input.pressed('KeyE')) this.startRake(panIdx);
      this.hint.textContent = 'E - Start raking shift (4 min, 6 pans)';
      this.hint.style.opacity = '1';
    } else if (this.dist(this.weighPos.x, this.weighPos.z) < 2.8) {
      if (this.game.input.pressed('KeyE')) this.startWeigh();
      this.hint.textContent = 'E - Start weighing shift (5 min, 8 sacks)';
      this.hint.style.opacity = '1';
    } else if (this.dist(this.ledgerPos.x, this.ledgerPos.z) < 2.6) {
      if (this.game.input.pressed('KeyE')) {
        if (this.game.time < this.tasteCooldownUntil) {
          this.game.bus.emit('toast', { big: 'SALTWORKS', small: 'The tasting bowl is being refilled' });
        } else if (this.game.player.cash < 5) {
          this.game.bus.emit('toast', { big: 'SALTWORKS', small: 'A tasting is 5 dollars' });
        } else {
          this.tasteCooldownUntil = this.game.time + 30;
          this.game.bus.emit('cash', { amount: -5, reason: 'saltworks tasting' });
          this.game.player.health = Math.min((this.game.player as any).maxHealth ?? 100, this.game.player.health + 10);
          this.game.bus.emit('toast', { big: 'SALT TASTING', small: '5 dollars - +10 HP' });
        }
      }
      this.hint.textContent = 'E - Salt tasting (5 dollars, +10 HP)';
      this.hint.style.opacity = '1';
    } else {
      this.hint.style.opacity = '0';
    }
  }
}

/**
 * S67 — Tide & Spin Laundromat: 18 x 12 m walk-in at block centre (-142, 101),
 * north door at (-142, 93) facing -z. Room / INTERIORS pattern (id 'laundromat').
 * 12 washers + 6 dryers in two banks (one InstancedMesh + spinning drum InstancedMesh),
 * 4 folding tables, detergent shelf, waiting bench, lost-and-found cage.
 * DO: E at the desk for a 5 min sorting shift (visit 8 marked machines in order,
 * hold E 2 s each, 120-250 dollars); E at the cage to search 3 cages for a lost
 * keyring (50 dollars, once per in-game day); E at a machine for an 8 dollar wash (+10 HP).
 * Open 06:00-23:00, neon sign at night. Procedural fallback only (no external assets).
 */
import * as THREE from 'three';
import type { Game, System } from '../core/Game';
import { Room, doorMaterial, pane, glowPanel } from './Interiors';
import { DressKit, sharedDressMaterial } from './DressKit';
import { roomShell } from './RoomShell';
import { canvasTex } from './Materials';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { mats } from '../render/Mats';

const CX = -142, CZ = 101;
const W = 18, D = 12, FY = 0.18, H = 3.6;
const HW = W / 2, HD = D / 2;
const TEAL = 0x1f9aa8, STEEL = 0xb8c0c8, STEEL_D = 0x6a747c, WHITE = 0xeef2f4, WOOD = 0x8a6844, WOOD_D = 0x5e452c, CREAM = 0xe8e2d4, GOLD = 0xd8a838, RED = 0xb03a3a;
const MACHINE_COLS = [0xeef2f4, 0xd8eef2, 0xf2e8d8, 0xdce8dc, 0xe8d8e8, 0xd8d8e8];

interface Machine { x: number; z: number; yaw: number; kind: 'washer' | 'dryer'; }
interface Person { model: CharacterModel; phase: number; kind: 'attendant' | 'patron'; }

export class RoomLaundromat implements System {
  private room!: Room;
  private hint: HTMLDivElement;
  private panel: HTMLDivElement;
  private pTitle: HTMLDivElement;
  private pBody: HTMLDivElement;
  private pFill: HTMLDivElement;
  private signMat!: THREE.MeshStandardMaterial;
  private kitMat: THREE.MeshStandardMaterial | null = null;
  private people: Person[] = [];
  private machines: Machine[] = [];
  private drumMesh!: THREE.InstancedMesh;
  private drumBase: THREE.Matrix4[] = [];
  private marker!: THREE.Mesh;
  private markerMat!: THREE.MeshStandardMaterial;
  private deskPos = { x: CX + 7.2, z: CZ + 3.6 };
  private cagePos = { x: CX + 7.2, z: CZ - 4.4 };
  private shift: { idx: number; left: number; hold: number } | null = null;
  private shiftOrder: Machine[] = [];
  private washCooldownUntil = 0;
  private searched = 0;
  private keyringIdx = 0;
  private keyringDay = -99;
  private dayCount = 0;
  private lastTod = 0;
  private visible = false;
  private dimmed = false;

  constructor(private game: Game) {
    (game as any).laundromat = this;
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#c8f4ff;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    this.panel = document.createElement('div');
    this.panel.style.cssText = 'position:fixed;left:50%;bottom:132px;transform:translateX(-50%);width:400px;background:rgba(12,20,24,.92);border:1px solid #1f9aa8;border-radius:10px;padding:12px 16px;color:#d8f4ff;font-family:Rajdhani,sans-serif;z-index:35;display:none;box-shadow:0 0 26px rgba(31,154,168,.35)';
    this.pTitle = document.createElement('div');
    this.pTitle.style.cssText = 'font-size:22px;font-weight:800;letter-spacing:2px;color:#7fe8f0;text-align:center';
    this.pBody = document.createElement('div');
    this.pBody.style.cssText = 'font-size:16px;text-align:center;margin-top:4px;min-height:22px';
    this.pFill = document.createElement('div');
    this.pFill.style.cssText = 'height:100%;width:100%;background:linear-gradient(90deg,#1f9aa8,#ffd76a)';
    const bar = document.createElement('div');
    bar.style.cssText = 'position:relative;height:14px;margin-top:10px;background:#16232a;border:1px solid #1f9aa8;border-radius:7px;overflow:hidden';
    bar.append(this.pFill);
    this.panel.append(this.pTitle, this.pBody, bar);
    (document.getElementById('ui') ?? document.body).appendChild(this.panel);
    this.build();
    this.buildPeople();
  }

  debug() {
    return {
      active: this.open(), visible: this.visible, x: CX, z: CZ,
      machines: this.machines.length, shift: this.shift ? `${this.shift.idx}/8` : '',
      patrons: this.people.length, keyring: this.keyringDay === this.dayCount, tod: +this.game.gfx.timeOfDay.toFixed(2),
    };
  }

  private X(u: number) { return CX + u; }
  private Z(v: number) { return CZ + v; }
  private open() { const h = this.game.gfx.timeOfDay; return h >= 6 && h < 23; }
  private dist(x: number, z: number) { const p = this.game.player.position; return Math.hypot(p.x - x, p.z - z); }

  private build() {
    const root = new THREE.Group(); root.name = 'laundromat-root'; this.game.gfx.scene.add(root);
    const r = new Room('Laundromat', this.game.world, root, 0xc8f0ff);
    this.room = r;
    const k = r.kit;
    // tiled floor (light / dark checker)
    for (let i = 0; i < 18; i++) for (let j = 0; j < 12; j++) {
      k.box(this.X(-HW + 0.5 + i), FY, this.Z(-HD + 0.5 + j), 1, 0.02, 1, (i + j) % 2 ? 0xb8c8cc : 0x9ab4ba, 0, 0, 4);
    }
    // south + side walls, north wall with door gap
    k.box(CX, FY, this.Z(HD), W, H, 0.15, 0xd8e2e0);
    r.solid(CX, FY, this.Z(HD), HW, H / 2, 0.08);
    for (const s of [-1, 1]) { k.box(this.X(s * HW), FY, CZ, 0.15, H, D, 0xd8e2e0); r.solid(this.X(s * HW), FY, CZ, 0.08, H / 2, HD); }
    k.box(this.X(-5.6), FY, this.Z(-HD), 8.4, H, 0.15, 0xd8e2e0);
    k.box(this.X(5.6), FY, this.Z(-HD), 8.4, H, 0.15, 0xd8e2e0);
    k.box(CX, FY + 2.6, this.Z(-HD), 2.4, H - 2.6, 0.15, 0xd8e2e0);
    r.solid(this.X(-5.6), FY, this.Z(-HD), 4.2, H / 2, 0.08);
    r.solid(this.X(5.6), FY, this.Z(-HD), 4.2, H / 2, 0.08);
    r.solid(CX, FY + 2.6, this.Z(-HD), 1.2, (H - 2.6) / 2, 0.08);
    for (const s of [-1, 1]) {
      k.box(this.X(s * 4.6), FY, this.Z(-HD), 2.4, 1.1, 0.15, 0xd8e2e0);
      k.box(this.X(s * 4.6), FY + 2.5, this.Z(-HD), 2.4, H - 2.5, 0.15, 0xd8e2e0);
      pane(r.ext, this.X(s * 4.6), FY + 1.1, this.Z(-HD), 2.4, 1.4, 0.03, 'laundromat-glass');
      r.window(this.X(s * 4.6), FY + 1.8, this.Z(-HD), 0, -1, 1.2);
      r.impostor(glowPanel(this.X(s * 4.6), FY + 1.1, this.Z(-HD - 0.25), 2.4, 1.4, 0.02, 0xd8f4ff, 'laundromat-impostor'));
    }
    r.ceiling(CX - HW, CZ - HD, CX + HW, CZ + HD, FY + H, 0xf0f2ee, true);
    for (const u of [-6, 0, 6]) for (const v of [-3, 3]) r.panel(this.X(u), FY + H, this.Z(v), 1.6, 0.7, 4.4);
    // ---- machine banks ----
    for (const u of [-7.6, -5.2, -2.8, 2.8, 5.2, 7.6]) this.machines.push({ x: this.X(u), z: this.Z(-4.9), yaw: 0, kind: 'washer' });
    for (const v of [-4.2, -2.6, -1, 0.6, 2.2, 3.8]) this.machines.push({ x: this.X(-7.9), z: this.Z(v), yaw: Math.PI / 2, kind: 'washer' });
    for (const u of [-7.6, -5.2, -2.8, -0.4, 2, 4.4]) this.machines.push({ x: this.X(u), z: this.Z(4.9), yaw: Math.PI, kind: 'dryer' });
    const body = new THREE.InstancedMesh(new THREE.BoxGeometry(1.15, 1.45, 0.9), mats.std({ roughness: 0.35, metalness: 0.55 }), this.machines.length);
    const dummy = new THREE.Object3D(); const col = new THREE.Color();
    this.machines.forEach((m, i) => {
      dummy.position.set(m.x, FY + 0.72, m.z); dummy.rotation.set(0, m.yaw, 0); dummy.scale.setScalar(1); dummy.updateMatrix();
      body.setMatrixAt(i, dummy.matrix); body.setColorAt(i, col.setHex(MACHINE_COLS[i % MACHINE_COLS.length]));
      const fx = Math.sin(m.yaw), fz = Math.cos(m.yaw);
      k.box(m.x + fx * 0.48, FY + 1.45, m.z + fz * 0.48, 0.7, 0.06, 0.7, STEEL_D);
      k.lump(m.x + fx * 0.48, FY + 1.2, m.z + fz * 0.48, 0.3, 0.3, 0.1, m.kind === 'washer' ? 0x2a4a5a : 0x8a6a2a);
      k.box(m.x - fx * 0.4, FY + 1.35, m.z - fz * 0.4, 0.28, 0.12, 0.28, 0x22262a);
      r.solid(m.x, FY, m.z, 0.58, 0.72, 0.46);
    });
    body.name = 'laundromat-machines'; body.instanceMatrix.needsUpdate = true;
    if (body.instanceColor) body.instanceColor.needsUpdate = true;
    r.group.add(body);
    const drum = new THREE.InstancedMesh(new THREE.CylinderGeometry(0.32, 0.32, 0.06, 12).rotateX(Math.PI / 2), mats.std({ color: 0x9ac8d8, roughness: 0.15, metalness: 0.7 }), this.machines.length);
    this.machines.forEach((m) => {
      const fx = Math.sin(m.yaw), fz = Math.cos(m.yaw);
      const d = new THREE.Object3D(); d.position.set(m.x + fx * 0.5, FY + 0.85, m.z + fz * 0.5); d.rotation.set(0, m.yaw, 0); d.updateMatrix();
      this.drumBase.push(d.matrix.clone());
    });
    drum.name = 'laundromat-drums'; r.group.add(drum); this.drumMesh = drum;
    // ---- folding tables, bench, detergent shelf, cage, desk ----
    for (const [u, v] of [[-3.4, 0], [1.6, 0], [-3.4, 2.4], [1.6, 2.4]] as [number, number][]) {
      const x = this.X(u), z = this.Z(v);
      k.box(x, FY, z, 2.2, 0.06, 0.9, WOOD, 0, 0, 4);
      for (const [dx, dz] of [[-1, -0.38], [1, -0.38], [-1, 0.38], [1, 0.38]]) k.box(x + dx, FY, z + dz, 0.07, 0.78, 0.07, WOOD_D);
      for (let i = 0; i < 4; i++) k.box(x - 0.7 + i * 0.45, FY + 0.06, z + (i % 2 ? 0.18 : -0.18), 0.4, 0.05, 0.5, [0xffffff, 0xbfd8e8, 0xe8c8d8, 0xd8e8c8][i]);
      r.solid(x, FY, z, 1.1, 0.4, 0.45);
    }
    k.box(this.X(-7.9), FY, this.Z(4.9), 2.4, 0.08, 0.55, WOOD);
    k.box(this.X(-7.9), FY, this.Z(4.55), 0.06, 0.75, 0.5, WOOD_D); k.box(this.X(-7.9), FY, this.Z(5.25), 0.06, 0.75, 0.5, WOOD_D);
    for (const u of [-3.2, -2.8, -2.4]) {
      k.box(this.X(u), FY + 0.6, this.Z(-5.6), 0.55, 0.05, 0.5, TEAL);
      for (let i = 0; i < 3; i++) k.box(this.X(u), FY + 0.68, this.Z(-5.6) + (i - 1) * 0.16, 0.18, 0.22, 0.12, [0x2f8a6b, 0xd8a838, 0x3a6ab8][i]);
    }
    r.solid(this.X(-2.8), FY, this.Z(-5.6), 1.6, 0.3, 0.3);
    for (let i = 0; i < 5; i++) k.box(this.cagePos.x - 1.1 + i * 0.55, FY, this.cagePos.z, 0.06, 2.1, 0.5, STEEL_D);
    k.box(this.cagePos.x, FY, this.cagePos.z, 2.6, 0.08, 0.6, STEEL_D);
    k.box(this.cagePos.x - 0.8, FY + 0.3, this.cagePos.z, 0.5, 0.4, 0.4, GOLD, 0, 0.6);
    k.box(this.cagePos.x + 0.7, FY + 0.25, this.cagePos.z, 0.6, 0.35, 0.4, RED, 0, 0.5);
    r.solid(this.cagePos.x, FY, this.cagePos.z, 1.3, 1.05, 0.3);
    k.box(this.deskPos.x, FY, this.deskPos.z, 3.2, 1.05, 0.85, TEAL);
    k.box(this.deskPos.x, FY + 1.05, this.deskPos.z, 3.4, 0.05, 0.95, WOOD);
    k.box(this.deskPos.x - 1.1, FY + 1.1, this.deskPos.z - 0.2, 0.5, 0.35, 0.4, 0x22262a);
    k.box(this.deskPos.x + 1.1, FY + 1.1, this.deskPos.z, 0.4, 0.2, 0.3, GOLD, 0, 1.0);
    r.solid(this.deskPos.x, FY, this.deskPos.z, 1.6, 0.52, 0.43);
    r.lamp(this.deskPos.x, FY + 2.2, this.deskPos.z, 3.5);
    this.markerMat = mats.unique({ color: 0xffd76a, emissive: 0xffb000, emissiveIntensity: 1.4, roughness: 0.3 });
    this.marker = new THREE.Mesh(new THREE.BoxGeometry(0.55, 0.55, 0.55), this.markerMat);
    this.marker.name = 'laundromat-marker'; this.marker.visible = false; r.group.add(this.marker);
    r.door('swing', CX, FY, this.Z(-HD), 0, -1, 2.4, 2.6, doorMaterial(), TEAL);
    r.tick = (t, dt) => this.tickRoom(t, dt);
    r.finish(new THREE.Vector3(CX - HW, FY, CZ - HD), new THREE.Vector3(CX + HW, FY + H, CZ + HD),
      { x: this.deskPos.x, y: FY, z: this.deskPos.z - 0.8, yaw: 0 }, { x: CX, z: this.Z(-HD), nx: 0, nz: -1, dist: 35 });
    this.room.group.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh && !this.kitMat && m.name.startsWith('interior-Laundromat@')) this.kitMat = m.material as THREE.MeshStandardMaterial;
    });
    const ex = new DressKit(256);
    ex.box(CX, FY + H, CZ, W + 0.3, 0.12, D + 0.3, 0x6a5a44);
    for (const s of [-1, 1]) { ex.box(this.X(s * (HW + 0.05)), FY + H + 0.12, CZ, 0.2, 0.45, D + 0.3, TEAL); ex.box(CX, FY + H + 0.12, this.Z(s * (HD + 0.05)), W + 0.3, 0.45, 0.2, TEAL); }
    roomShell(r, ex, 0xd8e2e0, false, 2);
    ex.flush(r.ext, 'laundromat-shell', sharedDressMaterial(), 420, true);
    const signTex = canvasTex(720, 88, (g) => {
      g.fillStyle = '#0e2a30'; g.fillRect(0, 0, 720, 88);
      g.font = 'bold 42px Rajdhani, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.shadowColor = '#2ad8e8'; g.shadowBlur = 16; g.fillStyle = '#d8fbff'; g.fillText('TIDE & SPIN LAUNDROMAT', 360, 46);
    });
    this.signMat = new THREE.MeshStandardMaterial({ map: signTex, emissiveMap: signTex, emissive: 0xffffff, emissiveIntensity: 1.2, roughness: 0.4 });
    const sign = new THREE.Mesh(new THREE.PlaneGeometry(12, 1.47), this.signMat);
    sign.position.set(CX, FY + H + 0.6, this.Z(-HD) - 0.12); sign.name = 'laundromat-sign';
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
    this.person(false, this.deskPos.x, this.deskPos.z - 0.9, 0, 'attendant');
    this.person(true, this.X(-3.4), this.Z(1.1), Math.PI, 'patron');
    this.person(false, this.X(1.6), this.Z(1.1), Math.PI, 'patron');
    this.person(true, this.X(-6.2), this.Z(-4.2), -Math.PI / 2, 'patron');
    this.person(false, this.X(4.2), this.Z(-4.2), -Math.PI / 2, 'patron');
    this.person(true, this.X(-8.2), this.Z(3.4), 0, 'patron');
    this.person(false, this.X(-7.9), this.Z(-3.6), Math.PI / 2, 'patron');
  }

  private tickRoom(t: number, dt: number) {
    const open = this.open();
    for (const p of this.people) {
      p.model.object.visible = open;
      if (!open) continue;
      p.model.update(dt);
      p.model.object.rotation.y += Math.sin(t * 0.5 + p.phase) * 0.002;
    }
    if (this.drumMesh && open && Math.hypot(this.game.player.position.x - CX, this.game.player.position.z - CZ) < 600) {
      const d = new THREE.Object3D();
      this.drumBase.forEach((base, i) => {
        d.matrix.copy(base); d.rotation.set(0, 0, 0);
        const m = new THREE.Matrix4().copy(base);
        const spin = new THREE.Matrix4().makeRotationZ(t * 3 + i * 0.7);
        d.matrix.multiplyMatrices(m, spin);
        this.drumMesh.setMatrixAt(i, d.matrix);
      });
      this.drumMesh.instanceMatrix.needsUpdate = true;
    }
    if (this.shift && this.shiftOrder[this.shift.idx]) {
      const m = this.shiftOrder[this.shift.idx];
      this.marker.visible = true;
      this.marker.position.set(m.x, FY + 2.1 + Math.sin(t * 3) * 0.08, m.z);
      this.marker.rotation.y = t * 1.5;
      this.markerMat.emissiveIntensity = 1 + Math.sin(t * 6) * 0.5;
    } else this.marker.visible = false;
  }

  private endShift(ok: boolean) {
    this.panel.style.display = 'none'; this.shift = null;
    if (ok) {
      const pay = 120 + Math.floor(Math.random() * 131);
      this.game.bus.emit('cash', { amount: pay, reason: 'laundromat sorting shift' });
      this.game.bus.emit('toast', { big: 'SHIFT DONE', small: `All 8 loads folded - ${pay} dollars` });
    } else {
      this.game.bus.emit('toast', { big: 'SHIFT FAILED', small: 'Time ran out - the loads are still spinning' });
    }
  }

  update(dt: number) {
    const p = this.game.player.position;
    this.visible = this.room.group.visible;
    if (Math.hypot(p.x - CX, p.z - CZ) < 150) this.game.frameBlips.push({ x: CX, z: CZ, color: '#2ad8e8' });
    const tod = this.game.gfx.timeOfDay;
    if (this.lastTod > tod + 12) { this.dayCount++; this.keyringIdx = Math.floor(Math.random() * 3); this.searched = 0; }
    this.lastTod = tod;
    this.signMat.emissiveIntensity = 1.1 + this.game.gfx.night * 0.5;
    const dim = !this.open();
    if (dim !== this.dimmed) { this.dimmed = dim; if (this.kitMat) this.kitMat.color.setScalar(dim ? 0.3 : 1); }
    if (this.shift) {
      this.shift.left -= dt;
      if (this.shift.left <= 0) { this.endShift(false); this.hint.style.opacity = '0'; return; }
      const target = this.shiftOrder[this.shift.idx];
      const near = target && this.dist(target.x, target.z) < 2.3;
      if (near && this.game.input.down('KeyE')) {
        this.shift.hold += dt;
        this.pTitle.textContent = 'SORTING SHIFT';
        this.pBody.textContent = `Load ${this.shift.idx + 1}/8 - HOLD E to fold - ${Math.ceil(this.shift.left)} s left`;
        this.panel.style.display = 'block';
        this.pFill.style.width = `${Math.min(100, this.shift.hold / 2 * 100)}%`;
        if (this.shift.hold >= 2) {
          this.shift.idx++; this.shift.hold = 0;
          this.game.bus.emit('toast', { big: `LOAD ${this.shift.idx} FOLDED`, small: this.shift.idx >= 8 ? 'Last one - heading to the desk' : 'Next machine marked in gold' });
          if (this.shift.idx >= 8) this.endShift(true);
        }
      } else {
        this.shift.hold = Math.max(0, this.shift.hold - dt * 2);
        this.panel.style.display = 'none';
        this.hint.textContent = `SORTING ${this.shift.idx + 1}/8 - ${Math.ceil(this.shift.left)} s left - follow the gold marker`;
        this.hint.style.opacity = '1';
      }
      return;
    }
    if (Math.hypot(p.x - CX, p.z - CZ) > 600 || this.game.player.vehicle) { this.hint.style.opacity = '0'; return; }
    if (!this.open()) {
      this.hint.textContent = 'TIDE & SPIN - CLOSED (06:00-23:00)';
      this.hint.style.opacity = Math.hypot(p.x - CX, p.z - CZ) < 60 ? '1' : '0';
      return;
    }
    const nearDesk = this.dist(this.deskPos.x, this.deskPos.z + 1.2) < 2.5;
    const nearCage = this.dist(this.cagePos.x, this.cagePos.z) < 2.3;
    const nearMachine = this.machines.some((m) => this.dist(m.x, m.z) < 2.1);
    if (nearDesk) {
      if (this.game.input.pressed('KeyE')) {
        this.shiftOrder = [...this.machines].sort(() => Math.random() - 0.5).slice(0, 8);
        this.shift = { idx: 0, left: 300, hold: 0 };
        this.game.bus.emit('toast', { big: 'SORTING SHIFT', small: '8 marked machines, hold E for 2 s each, 5 minutes' });
      }
      this.hint.textContent = 'E - Start sorting shift (5 min, 8 loads)';
      this.hint.style.opacity = '1';
    } else if (nearCage) {
      if (this.game.input.pressed('KeyE')) {
        if (this.keyringDay === this.dayCount) {
          this.game.bus.emit('toast', { big: 'LOST & FOUND', small: 'Keyring already returned today' });
        } else if (this.searched >= 3) {
          this.searched = 0; this.keyringIdx = Math.floor(Math.random() * 3);
          this.game.bus.emit('toast', { big: 'LOST & FOUND', small: 'Cage cleared - new items arrived' });
        } else {
          const cage = this.searched++;
          if (cage === this.keyringIdx) {
            this.keyringDay = this.dayCount;
            this.game.bus.emit('cash', { amount: 50, reason: 'returned lost keyring' });
            this.game.bus.emit('toast', { big: 'KEYRING FOUND', small: 'Returned to its owner - 50 dollars' });
          } else {
            this.game.bus.emit('toast', { big: `CAGE ${cage + 1} SEARCHED`, small: 'Nothing but socks. Try another cage.' });
          }
        }
      }
      this.hint.textContent = 'E - Search lost-and-found cage';
      this.hint.style.opacity = '1';
    } else if (nearMachine) {
      if (this.game.input.pressed('KeyE')) {
        if (this.game.time < this.washCooldownUntil) {
          this.game.bus.emit('toast', { big: 'MACHINES BUSY', small: 'Give the last load a moment' });
        } else if (this.game.player.cash < 8) {
          this.game.bus.emit('toast', { big: 'TIDE & SPIN', small: 'A wash is 8 dollars' });
        } else {
          this.washCooldownUntil = this.game.time + 30;
          this.game.bus.emit('cash', { amount: -8, reason: 'laundromat wash' });
          this.game.player.health = Math.min((this.game.player as any).maxHealth ?? 100, this.game.player.health + 10);
          this.game.bus.emit('toast', { big: 'FRESH & CLEAN', small: '8 dollars wash - +10 HP' });
        }
      }
      this.hint.textContent = 'E - Wash a load (8 dollars, +10 HP)';
      this.hint.style.opacity = '1';
    } else {
      this.hint.style.opacity = '0';
    }
  }
}

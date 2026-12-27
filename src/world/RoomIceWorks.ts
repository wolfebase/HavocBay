/**
 * S341 — The Havoc Bay Ice Works: 24 x 14 m walk-in ice factory at (218, -450),
 * north door at the north wall facing -z. Room / INTERIORS pattern (id 'iceworks').
 * Freezing tank with 4 ice saws, a block stacker with 40 instanced ice blocks, a cold-store
 * partition, a delivery dock with 6 marked crates, a weighing desk and a salt-and-sawdust store.
 * DO: E at a saw for a 5-minute sawing shift — cut 6 blocks in order (A/D pick thickness /
 * length / core, hold E 2 s, a cracked block resets that cut) for 150-300 dollars; E at the
 * dock for a 4-minute loading shift — load 6 crates in order (hold E 2 s each) for 120-250
 * dollars; E at the weighing desk for a 5 dollar block (+10 HP, 30 s cooldown).
 * Open 06:00-22:00, cold blue lamps and a frosted neon sign at night. Procedural only.
 */
import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import { mats } from '../render/Mats';
import type { Game, System } from '../core/Game';
import { Room, doorMaterial, pane, glowPanel } from './Interiors';
import { DressKit, sharedDressMaterial } from './DressKit';
import { roomShell } from './RoomShell';
import { canvasTex } from './Materials';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = 218, CZ = -450;
const W = 24, D = 14, FY = 0.18, H = 4.2;
const HW = W / 2, HD = D / 2;
const ICE = 0xbfe8ff, ICE_D = 0x7fb8d8, STEEL = 0xb8c0c8, STEEL_D = 0x5a646e, RUST = 0x9a5a34;
const WALL = 0xcdd8dc, WALL_D = 0x9fb4bc, FLOOR_A = 0xd8e6ea, FLOOR_B = 0xaec8d2, WOOD = 0x8a6844, WOOD_D = 0x5e452c;
const CRATE = 0xb08a52, SALT = 0xf2f0e4, SAWDUST = 0xd8b878;
const SPECS = ['THICK', 'LONG', 'CORED'];

interface Spot { x: number; z: number; }
interface Person { model: CharacterModel; phase: number; kind: string; }
interface Saw { x: number; z: number; }
interface Shift { kind: 'saw' | 'dock'; idx: number; left: number; hold: number; want: number[]; pick: number; }

export class RoomIceWorks implements System {
  private room!: Room;
  private cols: RAPIER.Collider[] = [];
  private disposed = false;
  private hint: HTMLDivElement;
  private panel: HTMLDivElement;
  private pTitle: HTMLDivElement;
  private pBody: HTMLDivElement;
  private pFill: HTMLDivElement;
  private signMat!: THREE.MeshStandardMaterial;
  private kitMat: THREE.MeshStandardMaterial | null = null;
  private people: Person[] = [];
  private saws: Saw[] = [];
  private crates: Spot[] = [];
  private blocks!: THREE.InstancedMesh;
  private marker!: THREE.Mesh;
  private markerMat!: THREE.MeshStandardMaterial;
  private sawPos: Spot[] = [];
  private deskPos = { x: CX - 9.5, z: CZ + 5.2 };
  private dockPos = { x: CX + 9.5, z: CZ + 4.6 };
  private shift: Shift | null = null;
  private blockCooldownUntil = 0;
  private visible = false;
  private dimmed = false;
  private sawAnim = 0;

  constructor(private game: Game) {
    (game as any).iceWorks = this;
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#c8f0ff;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    this.panel = document.createElement('div');
    this.panel.style.cssText = 'position:fixed;left:50%;bottom:132px;transform:translateX(-50%);width:420px;background:rgba(10,22,30,.92);border:1px solid #7fd4ff;border-radius:10px;padding:12px 16px;color:#d8f4ff;font-family:Rajdhani,sans-serif;z-index:35;display:none;box-shadow:0 0 26px rgba(127,212,255,.35)';
    this.pTitle = document.createElement('div');
    this.pTitle.style.cssText = 'font-size:22px;font-weight:800;letter-spacing:2px;color:#aee8ff;text-align:center';
    this.pBody = document.createElement('div');
    this.pBody.style.cssText = 'font-size:16px;text-align:center;margin-top:4px;min-height:22px';
    this.pFill = document.createElement('div');
    this.pFill.style.cssText = 'height:100%;width:100%;background:linear-gradient(90deg,#5ab8e8,#aee8ff)';
    const bar = document.createElement('div');
    bar.style.cssText = 'position:relative;height:14px;margin-top:10px;background:#12242e;border:1px solid #7fd4ff;border-radius:7px;overflow:hidden';
    bar.append(this.pFill);
    this.panel.append(this.pTitle, this.pBody, bar);
    (document.getElementById('ui') ?? document.body).appendChild(this.panel);
    this.build();
    this.buildPeople();
  }

  debug() {
    return { active: this.open(), visible: this.visible, x: CX, z: CZ, blocks: 40, sawing: this.shift ? `${this.shift.kind} ${this.shift.idx + 1}/6` : '', crates: this.crates.length, people: this.people.length, tod: +this.game.gfx.timeOfDay.toFixed(2) };
  }

  private X(u: number) { return CX + u; }
  private Z(v: number) { return CZ + v; }
  private open() { const h = this.game.gfx.timeOfDay; return h >= 6 && h < 22; }
  private dist(x: number, z: number) { const p = this.game.player.position; return Math.hypot(p.x - x, p.z - z); }

  private solid(r: Room, x: number, y: number, z: number, hx: number, hy: number, hz: number) {
    const c = r.solid(x, y, z, hx, hy, hz); this.cols.push(c); return c;
  }
  private door(r: Room, kind: 'swing' | 'slide', x: number, y: number, z: number, nx: number, nz: number, w: number, h: number, mat: THREE.Material, color?: number) {
    const d = r.door(kind, x, y, z, nx, nz, w, h, mat, color); this.cols.push(d.collider); return d;
  }

  dispose() {
    if (this.disposed) return; this.disposed = true;
    this.hint.remove(); this.panel.remove();
    delete (this.game as any).iceWorks;
    if (this.room) { this.room.tick = undefined; this.game.gfx.scene.remove(this.room.parent); }
    for (const c of this.cols) { try { this.game.world.removeCollider(c, false); } catch { /* already gone */ } }
    this.cols.length = 0;
  }

  private build() {
    const root = new THREE.Group(); root.name = 'iceworks-root'; this.game.gfx.scene.add(root);
    const r = new Room('IceWorks', this.game.world, root, 0xbfe8ff);
    this.room = r;
    const k = r.kit;
    // icy checker floor
    for (let i = 0; i < 24; i++) for (let j = 0; j < 14; j++)
      k.box(this.X(-HW + 0.5 + i), FY, this.Z(-HD + 0.5 + j), 1, 0.02, 1, (i + j) % 2 ? FLOOR_A : FLOOR_B, 0, 0, 4);
    // south + side walls
    k.box(CX, FY, this.Z(HD), W, H, 0.15, WALL); this.solid(r, CX, FY, this.Z(HD), HW, H / 2, 0.08);
    for (const s of [-1, 1]) { k.box(this.X(s * HW), FY, CZ, 0.15, H, D, WALL); this.solid(r, this.X(s * HW), FY, CZ, 0.08, H / 2, HD); }
    // north wall: door gap at centre, windows either side
    k.box(this.X(-7.6), FY, this.Z(-HD), 7.4, H, 0.15, WALL);
    k.box(this.X(7.6), FY, this.Z(-HD), 7.4, H, 0.15, WALL);
    k.box(CX, FY + 2.8, this.Z(-HD), 3.2, H - 2.8, 0.15, WALL);
    this.solid(r, this.X(-7.6), FY, this.Z(-HD), 3.7, H / 2, 0.08);
    this.solid(r, this.X(7.6), FY, this.Z(-HD), 3.7, H / 2, 0.08);
    this.solid(r, CX, FY + 2.8, this.Z(-HD), 1.6, (H - 2.8) / 2, 0.08);
    for (const s of [-1, 1]) {
      k.box(this.X(s * 4.9), FY, this.Z(-HD), 2.6, 1.1, 0.15, WALL);
      k.box(this.X(s * 4.9), FY + 2.5, this.Z(-HD), 2.6, H - 2.5, 0.15, WALL);
      pane(r.ext, this.X(s * 4.9), FY + 1.1, this.Z(-HD), 2.6, 1.4, 0.03, 'iceworks-glass');
      r.window(this.X(s * 4.9), FY + 1.8, this.Z(-HD), 0, -1, 1.3);
      r.impostor(glowPanel(this.X(s * 4.9), FY + 1.1, this.Z(-HD - 0.25), 2.6, 1.4, 0.02, 0xbfe8ff, 'iceworks-impostor'));
    }
    r.ceiling(CX - HW, CZ - HD, CX + HW, CZ + HD, FY + H, 0xeef4f6, true);
    for (const u of [-8, -3, 2, 7]) for (const v of [-3.5, 3.5]) r.panel(this.X(u), FY + H, this.Z(v), 1.7, 0.7, 4.6);
    // ---- freezing tank (west) + 4 saws ----
    k.box(this.X(-9.2), FY, CZ - 0.6, 5.6, 1.05, 10.4, STEEL_D);
    k.box(this.X(-9.2), FY + 1.05, CZ - 0.6, 5.4, 0.06, 10.2, ICE, 0, 0.5);
    this.solid(r, this.X(-9.2), FY, CZ - 0.6, 2.8, 0.52, 5.2);
    for (let i = 0; i < 4; i++) {
      const z = this.Z(-4.2 + i * 2.8);
      this.saws.push({ x: this.X(-9.2), z });
      k.box(this.X(-9.2), FY + 1.11, z, 1.7, 0.1, 0.9, STEEL);
      k.prism(this.X(-9.2), FY + 1.2, z, 0.42, 0.1, 0x2a343c);
      k.box(this.X(-9.2), FY + 1.2, z - 0.7, 0.12, 0.55, 0.12, RUST);
      k.box(this.X(-9.2), FY + 1.2, z + 0.7, 0.12, 0.55, 0.12, RUST);
      k.lump(this.X(-9.2), FY + 1.21, z, 0.3, 0.06, 0.3, ICE_D, 0, 0.6);
      this.solid(r, this.X(-9.2), FY + 1.1, z, 0.85, 0.06, 0.45);
    }
    this.sawPos = this.saws.map((s) => ({ x: s.x, z: s.z }));
    // ---- block stacker: 40 instanced ice blocks ----
    const geo = new THREE.BoxGeometry(0.9, 0.55, 0.7);
    this.blocks = new THREE.InstancedMesh(geo, mats.std({ color: 0xcfeeff, roughness: 0.12, metalness: 0.05, transparent: true, opacity: 0.88 }), 40);
    const dummy = new THREE.Object3D(); const col = new THREE.Color();
    let bi = 0;
    for (let row = 0; row < 5; row++) for (let lvl = 0; lvl < 4; lvl++) for (let colI = 0; colI < 2; colI++) {
      dummy.position.set(this.X(-3.6 + colI * 1.05), FY + 0.28 + lvl * 0.58, this.Z(-4.6 + row * 1.05));
      dummy.rotation.set(0, (bi % 3 - 1) * 0.04, 0); dummy.scale.setScalar(1); dummy.updateMatrix();
      this.blocks.setMatrixAt(bi, dummy.matrix);
      this.blocks.setColorAt(bi, col.setHex([0xd8f2ff, 0xbfe8ff, 0xa8d8f0][bi % 3]));
      bi++;
    }
    this.blocks.name = 'iceworks-blocks'; this.blocks.instanceMatrix.needsUpdate = true;
    if (this.blocks.instanceColor) this.blocks.instanceColor.needsUpdate = true;
    r.group.add(this.blocks);
    // stacker frame + pallet legs
    for (const [u, v] of [[-4.6, -5.3], [-2.6, -5.3], [-4.6, 0.1], [-2.6, 0.1]] as [number, number][]) {
      k.box(this.X(u), FY, this.Z(v), 0.14, 1.6, 0.14, STEEL_D); k.box(this.X(u), FY + 1.6, this.Z(v), 0.5, 0.08, 0.5, STEEL_D);
    }
    this.solid(r, this.X(-3.6), FY, this.Z(-2.6), 1.4, 0.9, 2.8);
    // ---- cold-store partition (east) ----
    k.box(this.X(5.6), FY, this.Z(-2.2), 0.12, H, 6.4, WALL_D); this.solid(r, this.X(5.6), FY, this.Z(-2.2), 0.07, H / 2, 3.2);
    k.box(this.X(8.4), FY, this.Z(-5.2), 3.6, 0.12, 0.12, STEEL_D);
    for (let i = 0; i < 6; i++) {
      k.box(this.X(6.6 + (i % 3) * 1.1), FY + 0.3 + Math.floor(i / 3) * 0.65, this.Z(-5.2), 0.95, 0.55, 0.65, ICE, 0, 0.35);
      k.box(this.X(7.8 + (i % 2) * 1.2), FY + 0.3 + Math.floor(i / 2) * 0.65, this.Z(-3.6), 0.95, 0.55, 0.65, ICE_D, 0, 0.3);
    }
    k.prism(this.X(9.6), FY, this.Z(-5.4), 0.45, 1.8, STEEL, 8);
    k.box(this.X(9.6), FY + 1.8, this.Z(-5.4), 1.1, 0.1, 1.1, STEEL_D);
    // ---- delivery dock + 6 marked crates ----
    k.box(this.dockPos.x, FY, this.dockPos.z, 5.6, 0.12, 3.6, WOOD);
    k.box(this.dockPos.x, FY, this.dockPos.z + 1.9, 5.6, 0.7, 0.18, STEEL_D);
    for (let i = 0; i < 6; i++) {
      const c = { x: this.X(7.6 + (i % 3) * 1.7), z: this.Z(3.6 + Math.floor(i / 3) * 1.7) };
      this.crates.push(c);
      k.box(c.x, FY + 0.12, c.z, 1.3, 0.85, 1.3, CRATE);
      k.box(c.x, FY + 0.12, c.z, 1.34, 0.12, 1.34, WOOD_D);
      k.box(c.x, FY + 0.9, c.z, 1.1, 0.06, 1.1, ICE_D, 0, 0.4);
      this.solid(r, c.x, FY, c.z, 0.65, 0.42, 0.65);
    }
    // ---- weighing desk ----
    k.box(this.deskPos.x, FY, this.deskPos.z, 3.4, 1.05, 1.0, STEEL_D);
    k.box(this.deskPos.x, FY + 1.05, this.deskPos.z, 3.6, 0.06, 1.1, WOOD);
    k.box(this.deskPos.x - 1.1, FY + 1.11, this.deskPos.z, 0.7, 0.35, 0.6, STEEL);
    k.prism(this.deskPos.x + 1.2, FY + 1.11, this.deskPos.z, 0.28, 0.3, 0x2a343c, 8);
    k.lump(this.deskPos.x + 1.2, FY + 1.11, this.deskPos.z, 0.35, 0.16, 0.35, ICE_D, 0, 0.5);
    this.solid(r, this.deskPos.x, FY, this.deskPos.z, 1.7, 0.52, 0.5);
    r.lamp(this.deskPos.x, FY + 2.2, this.deskPos.z, 3.5);
    // ---- salt-and-sawdust store (south wall) ----
    for (let i = 0; i < 4; i++) {
      const x = this.X(-4.5 + i * 2.0);
      k.box(x, FY, this.Z(6.2), 1.6, 0.06, 0.7, WOOD);
      k.box(x, FY + 0.06, this.Z(6.2), 0.7, 0.5, 0.5, i % 2 ? SALT : SAWDUST, 0, i % 2 ? 0.4 : 0.2);
      k.box(x + 0.6, FY + 0.06, this.Z(6.2), 0.6, 0.42, 0.5, i % 2 ? SAWDUST : SALT);
      k.box(x, FY + 0.6, this.Z(6.2), 1.6, 0.05, 0.7, WOOD_D);
      k.lump(x, FY + 0.65, this.Z(6.2), 0.45, 0.18, 0.3, i % 2 ? SAWDUST : SALT);
    }
    this.solid(r, this.X(-1.5), FY, this.Z(6.2), 3.6, 0.35, 0.4);
    // marker + door + finish
    this.markerMat = mats.unique({ color: 0xaee8ff, emissive: 0x35b8ff, emissiveIntensity: 1.6, roughness: 0.3 });
    this.marker = new THREE.Mesh(new THREE.BoxGeometry(0.55, 0.55, 0.55), this.markerMat);
    this.marker.name = 'iceworks-marker'; this.marker.visible = false; r.group.add(this.marker);
    this.door(r, 'swing', CX, FY, this.Z(-HD), 0, -1, 3.2, 2.8, doorMaterial(), STEEL_D);
    r.tick = (t, dt) => this.tickRoom(t, dt);
    r.finish(new THREE.Vector3(CX - HW, FY, CZ - HD), new THREE.Vector3(CX + HW, FY + H, CZ + HD),
      { x: this.deskPos.x, y: FY, z: this.deskPos.z - 1.0, yaw: 0 }, { x: CX, z: this.Z(-HD), nx: 0, nz: -1, dist: 35 });
    this.room.group.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh && !this.kitMat && m.name.startsWith('interior-IceWorks@')) this.kitMat = m.material as THREE.MeshStandardMaterial;
    });
    const ex = new DressKit(256);
    ex.box(CX, FY + H, CZ, W + 0.3, 0.12, D + 0.3, 0x6a7a84);
    for (const s of [-1, 1]) { ex.box(this.X(s * (HW + 0.05)), FY + H + 0.12, CZ, 0.2, 0.5, D + 0.3, STEEL_D); ex.box(CX, FY + H + 0.12, this.Z(s * (HD + 0.05)), W + 0.3, 0.5, 0.2, STEEL_D); }
    roomShell(r, ex, 0xcdd8dc, false, 3);
    ex.flush(r.ext, 'iceworks-shell', sharedDressMaterial(), 420, true);
    const signTex = canvasTex(720, 88, (g) => {
      g.fillStyle = '#0a1e2c'; g.fillRect(0, 0, 720, 88);
      g.font = 'bold 42px Rajdhani, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.shadowColor = '#5ad8ff'; g.shadowBlur = 16; g.fillStyle = '#d8f4ff'; g.fillText('HAVOC BAY ICE WORKS', 360, 46);
    });
    this.signMat = mats.unique({ map: signTex, emissive: 0xffffff, emissiveIntensity: 1.2, roughness: 0.4 }); this.signMat.emissiveMap = signTex;
    const sign = new THREE.Mesh(new THREE.PlaneGeometry(13, 1.59), this.signMat);
    sign.position.set(CX, FY + H + 0.7, this.Z(-HD) - 0.12); sign.name = 'iceworks-sign';
    sign.rotation.y = Math.PI; r.ext.add(sign);
  }

  private person(female: boolean, x: number, z: number, yaw: number, kind: string) {
    const m = new CharacterModel(female ? MODELS.woman : MODELS.man);
    m.applyLook(randomLook('casual', female, () => 0.2 + this.people.length * 0.17));
    m.object.position.set(x, FY, z); m.object.rotation.y = yaw; m.object.visible = false;
    this.room.group.add(m.object);
    m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
    this.people.push({ model: m, phase: this.people.length * 1.37, kind });
  }

  private buildPeople() {
    this.person(false, this.X(-9.2), this.Z(-3.4), 0, 'sawyer');
    this.person(true, this.X(-9.2), this.Z(0.4), 0, 'sawyer');
    this.person(false, this.X(-3.0), this.Z(-2.0), Math.PI, 'stacker');
    this.person(false, this.dockPos.x - 1.6, this.dockPos.z + 1.2, 0, 'docker');
    this.person(true, this.dockPos.x + 1.6, this.dockPos.z + 1.2, 0, 'docker');
    this.person(false, this.X(8.4), this.Z(-3.2), Math.PI / 2, 'docker');
    this.person(true, this.X(-5.0), this.Z(3.4), Math.PI, 'docker');
    this.person(false, this.deskPos.x, this.deskPos.z - 1.0, 0, 'docker');
  }

  private tickRoom(t: number, dt: number) {
    const open = this.open();
    for (const p of this.people) {
      p.model.object.visible = open;
      if (!open) continue;
      p.model.update(dt);
      p.model.object.rotation.y += Math.sin(t * 0.5 + p.phase) * 0.002;
      if (p.kind === 'sawyer') p.model.object.position.y = FY + Math.abs(Math.sin(t * 4 + p.phase)) * 0.04;
    }
    if (this.shift && this.shift.idx < 6) {
      const tgt = this.shift.kind === 'saw' ? this.sawPos[this.shift.idx % this.saws.length] : this.crates[this.shift.idx];
      if (tgt) {
        this.marker.visible = true;
        this.marker.position.set(tgt.x, FY + 2.3 + Math.sin(t * 3) * 0.08, tgt.z);
        this.marker.rotation.y = t * 1.5;
        this.markerMat.emissiveIntensity = 1.2 + Math.sin(t * 6) * 0.5;
      }
    } else this.marker.visible = false;
    this.sawAnim = open ? Math.sin(t * 8) : 0;
  }

  private endShift(ok: boolean) {
    const kind = this.shift?.kind;
    this.panel.style.display = 'none'; this.shift = null;
    if (ok) {
      const pay = kind === 'dock' ? 120 + Math.floor(Math.random() * 131) : 150 + Math.floor(Math.random() * 151);
      this.game.bus.emit('cash', { amount: pay, reason: 'ice works shift' });
      this.game.bus.emit('toast', { big: 'SHIFT DONE', small: `All 6 done - ${pay} dollars` });
    } else {
      this.game.bus.emit('toast', { big: 'SHIFT FAILED', small: 'Time ran out - the ice keeps melting' });
    }
  }
  private startSaw() {
    const want: number[] = [];
    for (let i = 0; i < 6; i++) want.push(Math.floor(Math.random() * 3));
    this.shift = { kind: 'saw', idx: 0, left: 300, hold: 0, want, pick: 0 };
    this.game.bus.emit('toast', { big: 'SAWING SHIFT', small: '6 blocks, A/D pick THICK/LONG/CORED, hold E 2 s, 5 minutes' });
  }
  private startDock() {
    this.shift = { kind: 'dock', idx: 0, left: 240, hold: 0, want: [], pick: 0 };
    this.game.bus.emit('toast', { big: 'LOADING SHIFT', small: '6 crates, follow the blue marker, hold E 2 s each, 4 minutes' });
  }

  update(dt: number) {
    const p = this.game.player.position;
    this.visible = this.room.group.visible;
    if (Math.hypot(p.x - CX, p.z - CZ) < 150) this.game.frameBlips.push({ x: CX, z: CZ, color: '#7fd4ff' });
    this.signMat.emissiveIntensity = 1.1 + this.game.gfx.night * 0.6;
    const dim = !this.open();
    if (dim !== this.dimmed) { this.dimmed = dim; if (this.kitMat) this.kitMat.color.setScalar(dim ? 0.3 : 1); }
    if (this.shift) {
      this.shift.left -= dt;
      if (this.shift.left <= 0) { this.endShift(false); this.hint.style.opacity = '0'; return; }
      const tgt = this.shift.kind === 'saw' ? this.sawPos[this.shift.idx % this.saws.length] : this.crates[this.shift.idx];
      const near = tgt && this.dist(tgt.x, tgt.z) < 2.6;
      if (this.shift.kind === 'saw' && near) {
        if (this.game.input.pressed('KeyA')) this.shift.pick = (this.shift.pick + 2) % 3;
        if (this.game.input.pressed('KeyD')) this.shift.pick = (this.shift.pick + 1) % 3;
      }
      if (near && this.game.input.down('KeyE')) {
        this.shift.hold += dt;
        this.pTitle.textContent = this.shift.kind === 'saw' ? `SAWING ${this.shift.idx + 1}/6` : `LOADING ${this.shift.idx + 1}/6`;
        this.pBody.textContent = this.shift.kind === 'saw'
          ? `Need ${SPECS[this.shift.want[this.shift.idx]]} - picking ${SPECS[this.shift.pick]} - HOLD E - ${Math.ceil(this.shift.left)} s left`
          : `HOLD E to load the crate - ${Math.ceil(this.shift.left)} s left`;
        this.panel.style.display = 'block';
        this.pFill.style.width = `${Math.min(100, this.shift.hold / 2 * 100)}%`;
        if (this.shift.hold >= 2) {
          if (this.shift.kind === 'saw' && this.shift.pick !== this.shift.want[this.shift.idx]) {
            this.shift.hold = 0;
            this.game.bus.emit('toast', { big: 'BLOCK CRACKED', small: `Wrong spec - needed ${SPECS[this.shift.want[this.shift.idx]]}, cut again` });
          } else {
            this.shift.idx++; this.shift.hold = 0; this.shift.pick = 0;
            this.game.bus.emit('toast', { big: this.shift.kind === 'saw' ? `BLOCK ${this.shift.idx} CUT` : `CRATE ${this.shift.idx} LOADED`, small: this.shift.idx >= 6 ? 'Last one - shift complete' : 'Next target marked in blue' });
            if (this.shift.idx >= 6) this.endShift(true);
          }
        }
      } else {
        this.shift.hold = Math.max(0, this.shift.hold - dt * 2);
        this.panel.style.display = 'none';
        this.hint.textContent = this.shift.kind === 'saw'
          ? `SAWING ${this.shift.idx + 1}/6 - A/D: ${SPECS[this.shift.pick]} - ${Math.ceil(this.shift.left)} s left - follow the marker`
          : `LOADING ${this.shift.idx + 1}/6 - ${Math.ceil(this.shift.left)} s left - follow the marker`;
        this.hint.style.opacity = '1';
      }
      return;
    }
    if (Math.hypot(p.x - CX, p.z - CZ) > 600 || this.game.player.vehicle) { this.hint.style.opacity = '0'; return; }
    if (!this.open()) {
      this.hint.textContent = 'HAVOC BAY ICE WORKS - CLOSED (06:00-22:00)';
      this.hint.style.opacity = Math.hypot(p.x - CX, p.z - CZ) < 60 ? '1' : '0';
      return;
    }
    const nearSaw = this.saws.some((s) => this.dist(s.x, s.z) < 2.6);
    const nearDock = this.dist(this.dockPos.x, this.dockPos.z) < 3.2;
    const nearDesk = this.dist(this.deskPos.x, this.deskPos.z) < 2.6;
    if (nearSaw) {
      if (this.game.input.pressed('KeyE')) this.startSaw();
      this.hint.textContent = 'E - Start sawing shift (5 min, 6 blocks)';
      this.hint.style.opacity = '1';
    } else if (nearDock) {
      if (this.game.input.pressed('KeyE')) this.startDock();
      this.hint.textContent = 'E - Start loading shift (4 min, 6 crates)';
      this.hint.style.opacity = '1';
    } else if (nearDesk) {
      if (this.game.input.pressed('KeyE')) {
        if (this.game.time < this.blockCooldownUntil) {
          this.game.bus.emit('toast', { big: 'ICE WORKS', small: 'Give the scales a moment' });
        } else if (this.game.player.cash < 5) {
          this.game.bus.emit('toast', { big: 'ICE WORKS', small: 'A block is 5 dollars' });
        } else {
          this.blockCooldownUntil = this.game.time + 30;
          this.game.bus.emit('cash', { amount: -5, reason: 'ice works block' });
          this.game.player.health = Math.min((this.game.player as any).maxHealth ?? 100, this.game.player.health + 10);
          this.game.bus.emit('toast', { big: 'FRESH ICE', small: '5 dollars block - +10 HP' });
        }
      }
      this.hint.textContent = 'E - Buy a block (5 dollars, +10 HP)';
      this.hint.style.opacity = '1';
    } else {
      this.hint.style.opacity = '0';
    }
  }
}

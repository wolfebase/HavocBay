/**
 * S286 - The Havoc Bay Mint: 24 x 13 m walk-in mint at (-369, -205), north door facing -z.
 * Room / INTERIORS pattern (id 'mint'). 2 coin presses + instanced die rack, engraving benches,
 * bullion vault, proof-coin cabinet, melting furnace, quality desk; mint master, 2 engravers,
 * 6 workers, 1 patrolling guard. DO: E at a press = 5-min shift, 8 dies (A/D blank/die/stamp,
 * hold E 2 s) for 180-350 dollars; E at the vault = 90 s run (hold E 4 s on the keypad, guard
 * cone resets +1 star, grab 5 bullion bars, reach the street to bank); E at the cabinet = 40
 * dollar proof coin (+10 HP, once per in-game day). Open 08:00-19:00; furnace glow at night.
 */
import * as THREE from 'three';
import type { Game, System } from '../core/Game';
import { Room, doorMaterial } from './Interiors';
import { DressKit, sharedDressMaterial } from './DressKit';
import { roomShell } from './RoomShell';
import { canvasTex } from './Materials';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { mats } from '../render/Mats';

const CX = -369, CZ = -205;
const W = 24, D = 13, FY = 0.18, H = 3.6, HW = W / 2, HD = D / 2;
const BRASS = 0xc9a24a, BRASS_D = 0x8a6d2e, GOLD = 0xe8b83a, STEEL = 0x9aa2a8, STEEL_D = 0x4a5056;
const CREAM = 0xf0e8d4, PALE = 0xd8cbb0, WOOD = 0x7a5a38, WOOD_D = 0x543e24, RED = 0x9a3030, TEAL = 0x2a6a6a, GREEN = 0x3f8a4a;
const PICKS = ['BLANK', 'DIE', 'STAMP'];
const SHIFT_TIME = 300, DIES = 8, VAULT_TIME = 90, BARS = 5;
const BAR_VALUES = [420, 560, 700, 860, 980];

interface Person { model: CharacterModel; phase: number; kind: 'master' | 'engraver' | 'worker' | 'guard'; }

export class RoomMint implements System {
  private room!: Room;
  private hint: HTMLDivElement;
  private panel: HTMLDivElement;
  private pTitle: HTMLDivElement;
  private pBody: HTMLDivElement;
  private pFill: HTMLDivElement;
  private pMark: HTMLDivElement;
  private signMat!: THREE.MeshStandardMaterial;
  private furnaceMat!: THREE.MeshStandardMaterial;
  private people: Person[] = [];
  private guardPos = { x: CX, z: CZ + HD - 2.2 };
  private pressSpots = [{ x: CX - 8.6, z: CZ - 3.5 }, { x: CX - 8.6, z: CZ + 2.5 }];
  private vaultPos = { x: CX + 7, z: CZ + HD - 1.3 };
  private cabinetPos = { x: CX + 3.4, z: CZ + HD - 1.5 };
  private barMesh!: THREE.InstancedMesh;
  private barTaken: boolean[] = [];
  private mode: 'none' | 'mint' | 'vault' = 'none';
  private phase: 'keypad' | 'grab' | 'escape' = 'keypad';
  private mLeft = 0;
  private idx = 0;
  private sel = 0;
  private targets: number[] = [];
  private holdT = 0;
  private startX = 0;
  private startZ = 0;
  private minted = 0;
  private haul = 0;
  private haulValue = 0;
  private vaultReady = 0;
  private proofReadyDay = -1;
  private lastTod = 0;
  private passDay = 0;
  private starReady = 0;
  private visible = false;
  private lastBody = '';

  constructor(private game: Game) {
    (game as any).mint = this;
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffe9b8;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    this.panel = document.createElement('div');
    this.panel.style.cssText = 'position:fixed;left:50%;bottom:132px;transform:translateX(-50%);width:460px;background:rgba(20,16,8,.92);border:1px solid #c9a24a;border-radius:10px;padding:12px 16px;color:#ffe9b8;font-family:Rajdhani,sans-serif;z-index:35;display:none;box-shadow:0 0 26px rgba(201,162,74,.35)';
    this.pTitle = document.createElement('div');
    this.pTitle.style.cssText = 'font-size:22px;font-weight:800;letter-spacing:2px;color:#f4d47a;text-align:center';
    this.pBody = document.createElement('div');
    this.pBody.style.cssText = 'font-size:16px;text-align:center;margin-top:4px;min-height:22px';
    this.pFill = document.createElement('div');
    this.pFill.style.cssText = 'height:100%;width:100%;background:linear-gradient(90deg,#8a6d2e,#f4d47a)';
    this.pMark = document.createElement('div');
    this.pMark.style.cssText = 'position:absolute;top:-2px;bottom:-2px;width:4px;background:#fff;box-shadow:0 0 8px #fff;display:none';
    const bar = document.createElement('div');
    bar.style.cssText = 'position:relative;height:14px;margin-top:10px;background:#332810;border:1px solid #c9a24a;border-radius:7px;overflow:hidden';
    bar.append(this.pFill, this.pMark);
    this.panel.append(this.pTitle, this.pBody, bar);
    (document.getElementById('ui') ?? document.body).appendChild(this.panel);
    this.build();
    this.buildPeople();
  }

  debug() {
    return {
      active: this.mode !== 'none', visible: this.visible, x: CX, z: CZ,
      workers: this.people.length, minting: this.mode === 'mint', mode: this.mode, phase: this.phase,
      die: this.idx, haul: this.haul, haulValue: this.haulValue, minted: this.minted,
      tod: +this.game.gfx.timeOfDay.toFixed(2),
    };
  }

  private X(u: number) { return CX + u; }
  private Z(v: number) { return CZ + v; }
  private open() { const h = this.game.gfx.timeOfDay; return h >= 8 && h < 19; }
  private dist(x: number, z: number) { const p = this.game.player.position; return Math.hypot(p.x - x, p.z - z); }
  private guardHere() { this.guardPos.x = CX + Math.sin(this.game.time * 0.35) * 8.5; this.guardPos.z = CZ + HD - 2.2; }

  private build() {
    const root = new THREE.Group(); root.name = 'mint-root'; this.game.gfx.scene.add(root);
    const r = new Room('Mint', this.game.world, root, 0xffe8c0);
    this.room = r;
    const k = r.kit;
    k.box(CX, FY, CZ, W, 0.02, D, 0x9c865f, 0, 0, 4);
    k.box(CX, FY, this.Z(HD), W, H, 0.15, PALE); r.solid(CX, FY, this.Z(HD), HW, H / 2, 0.08);
    for (const s of [-1, 1]) { k.box(this.X(s * HW), FY, CZ, 0.15, H, D, PALE); r.solid(this.X(s * HW), FY, CZ, 0.08, H / 2, HD); }
    for (const s of [-1, 1]) {
      k.box(this.X(s * 5.6), FY, this.Z(-HD), 6.4, H, 0.15, PALE);
      r.solid(this.X(s * 5.6), FY, this.Z(-HD), 3.2, H / 2, 0.08);
    }
    k.box(CX, FY + 2.3, this.Z(-HD), 1.6, H - 2.3, 0.15, PALE);
    r.solid(CX, FY + 2.3, this.Z(-HD), 0.8, (H - 2.3) / 2, 0.08);
    r.window(this.X(HW), FY + 1.8, this.Z(-2), 1, 0, 1.3);
    r.ceiling(CX - HW, CZ - HD, CX + HW, CZ + HD, FY + H, 0xf4f0e0, true);
    for (const u of [-8, -3, 2, 7]) for (const v of [-3.5, 3.5]) r.panel(this.X(u), FY + H, this.Z(v), 1.6, 0.7, 4.6);
    for (const [u, v] of [[-6, 0], [-1, -3.5], [5, 0], [9.5, -3.5]] as [number, number][]) r.pendant(this.X(u), FY + H, this.Z(v), 0.55, BRASS_D, 3.4);
    this.buildPresses(k, r);
    this.buildDies(k, r);
    this.buildBenches(k, r);
    this.buildVault(k, r);
    this.buildCabinet(k, r);
    this.buildFurnace(k, r);
    r.door('swing', CX, FY, this.Z(-HD), 0, -1, 2.2, 2.5, doorMaterial(), 0xc9a24a);
    r.tick = (t, dt) => this.tickRoom(t, dt);
    r.finish(new THREE.Vector3(CX - HW, FY, CZ - HD), new THREE.Vector3(CX + HW, FY + H, CZ + HD),
      { x: this.X(0), y: FY, z: this.Z(-4.4), yaw: 0 }, { x: CX, z: this.Z(-HD), nx: 0, nz: -1, dist: 35 });
    const ex = new DressKit(256);
    ex.box(CX, FY + H, CZ, W + 0.3, 0.12, D + 0.3, 0x4a4238);
    for (const s of [-1, 1]) { ex.box(this.X(s * (HW + 0.05)), FY + H + 0.12, CZ, 0.2, 0.45, D + 0.3, BRASS_D); ex.box(CX, FY + H + 0.12, this.Z(s * (HD + 0.05)), W + 0.3, 0.45, 0.2, BRASS_D); }
    roomShell(r, ex, 0xd8cbb0, false, 1);
    ex.flush(r.ext, 'mint-shell', sharedDressMaterial(), 420, true);
    const signTex = canvasTex(640, 80, (g) => {
      g.fillStyle = '#1c1608'; g.fillRect(0, 0, 640, 80);
      g.font = 'bold 42px Rajdhani, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.shadowColor = '#f4d47a'; g.shadowBlur = 16; g.fillStyle = '#ffe9b8'; g.fillText('HAVOC BAY MINT', 320, 42);
    });
    this.signMat = new THREE.MeshStandardMaterial({ map: signTex, emissiveMap: signTex, emissive: 0xffffff, emissiveIntensity: 1.3, roughness: 0.4 });
    const sign = new THREE.Mesh(new THREE.PlaneGeometry(10, 1.12), this.signMat);
    sign.position.set(CX, FY + H + 0.62, this.Z(-HD) - 0.12); sign.name = 'mint-sign';
    sign.rotation.y = Math.PI; r.ext.add(sign);
  }

  private buildPresses(k: DressKit, r: Room) {
    for (const v of [-3.5, 2.5]) {
      const px = this.X(-10.6), pz = this.Z(v);
      k.box(px, FY, pz, 2.6, 1.1, 2.2, STEEL_D);
      k.box(px, FY + 1.1, pz, 2.2, 0.5, 1.8, STEEL);
      k.box(px + 0.9, FY + 1.35, pz, 0.5, 0.9, 0.5, STEEL_D);
      k.box(px + 0.9, FY + 1.6, pz, 0.34, 0.08, 0.34, BRASS);
      k.lump(px - 0.6, FY + 1.36, pz, 0.16, 0.05, 0.16, GOLD, 0, 1.2);
      k.box(px, FY + 1.1, pz - 1.1, 2.2, 0.35, 0.08, BRASS_D);
      r.solid(px, FY, pz, 1.3, 0.6, 1.1);
      }
  }

  private buildDies(k: DressKit, r: Room) {
    const rx = this.X(-10.6), rz = this.Z(-0.5);
    k.box(rx, FY, rz, 2.2, 0.9, 1.2, WOOD_D);
    k.box(rx, FY + 0.9, rz, 2.3, 0.06, 1.3, WOOD);
    r.solid(rx, FY, rz, 1.1, 0.5, 0.6);
    const geo = new THREE.CylinderGeometry(0.13, 0.13, 0.08, 12);
    const mat = mats.std({ roughness: 0.3, metalness: 0.7, emissive: 0xffd9a0, emissiveIntensity: 0.15 });
    const inst = new THREE.InstancedMesh(geo, mat, DIES);
    const dummy = new THREE.Object3D(); const col = new THREE.Color();
    for (let i = 0; i < DIES; i++) {
      dummy.position.set(rx - 0.8 + (i % 4) * 0.53, FY + 0.98, rz + (i < 4 ? -0.3 : 0.3));
      dummy.rotation.set(0, 0, 0); dummy.scale.setScalar(1); dummy.updateMatrix();
      inst.setMatrixAt(i, dummy.matrix); inst.setColorAt(i, col.setHex([BRASS, STEEL, TEAL, RED, GOLD][i % 5]));
    }
    inst.name = 'mint-dies'; inst.instanceMatrix.needsUpdate = true;
    if (inst.instanceColor) inst.instanceColor.needsUpdate = true;
    this.room.group.add(inst);
  }

  private buildBenches(k: DressKit, r: Room) {
    for (const v of [-3, 0, 3]) {
      const bx = this.X(9.6), bz = this.Z(v);
      k.box(bx, FY, bz, 1.8, 0.08, 1.0, WOOD);
      for (const dx of [-0.8, 0.8]) for (const dz of [-0.4, 0.4]) k.box(bx + dx, FY, bz + dz, 0.09, 0.8, 0.09, WOOD_D);
      k.lump(bx - 0.3, FY + 0.08, bz, 0.2, 0.1, 0.2, 0x9ad8e8, 0, 1.4);
      k.box(bx + 0.4, FY + 0.08, bz, 0.3, 0.12, 0.2, BRASS);
      k.prism(bx, FY + 0.95, bz - 0.5, 0.18, 0.06, BRASS, 8);
      r.solid(bx, FY, bz, 0.9, 0.45, 0.5);
      }
    const dx = this.X(0), dz = this.Z(-4.5);
    k.box(dx, FY, dz, 3.2, 0.95, 1.0, WOOD_D);
    k.box(dx, FY + 0.95, dz, 3.3, 0.05, 1.1, WOOD);
    k.box(dx - 0.8, FY + 1.0, dz, 0.5, 0.3, 0.4, STEEL);
    k.lump(dx + 0.5, FY + 1.0, dz, 0.22, 0.14, 0.22, GOLD, 0, 1.2);
    k.box(dx + 1.1, FY + 1.0, dz - 0.2, 0.3, 0.22, 0.2, TEAL, 0, 1.0);
    r.solid(dx, FY, dz, 1.6, 0.5, 0.5);
  }

  private buildVault(k: DressKit, r: Room) {
    const vx = this.X(7), vz = this.Z(HD);
    k.box(vx, FY + 1.1, vz - 0.15, 3.2, 2.4, 0.3, STEEL_D);
    k.box(vx, FY + 1.1, vz - 0.35, 2.6, 1.9, 0.1, BRASS_D);
    k.box(vx, FY + 1.1, vz - 0.42, 1.6, 1.2, 0.08, BRASS);
    k.prism(vx, FY + 1.1, vz - 0.5, 0.22, 0.3, GOLD, 10);
    k.box(vx - 1.9, FY + 1.15, vz - 0.3, 0.5, 0.7, 0.12, STEEL);
    k.lump(vx - 1.9, FY + 1.15, vz - 0.38, 0.1, 0.1, 0.08, 0x9ad8e8, 0, 1.6);
    r.solid(vx, FY, vz - 0.3, 1.6, 1.2, 0.2);
    const dummy = new THREE.Object3D();
    const geo = new THREE.BoxGeometry(0.55, 0.28, 0.3);
    const mat = mats.std({ color: GOLD, roughness: 0.25, metalness: 0.85, emissive: 0xffc83a, emissiveIntensity: 0.35 });
    this.barMesh = new THREE.InstancedMesh(geo, mat, BARS);
    for (let i = 0; i < BARS; i++) {
      dummy.position.set(this.X(5.6 + i * 0.75), FY + 0.55, this.Z(HD - 1.1));
      dummy.rotation.set(0, 0, 0); dummy.scale.setScalar(0); dummy.updateMatrix();
      this.barMesh.setMatrixAt(i, dummy.matrix);
    }
    this.barMesh.name = 'mint-bullion'; this.barMesh.visible = false; this.barMesh.instanceMatrix.needsUpdate = true;
    this.room.group.add(this.barMesh);
  }

  private buildCabinet(k: DressKit, r: Room) {
    const cxp = this.X(3.4), czp = this.Z(HD - 1.1);
    k.box(cxp, FY, czp, 3.4, 0.12, 1.0, WOOD_D);
    k.box(cxp, FY + 0.12, czp, 3.4, 0.55, 1.0, 0x3a3f45);
    k.box(cxp, FY + 0.55, czp, 3.4, 0.06, 1.0, WOOD);
    r.glass(cxp, FY + 0.61, czp, 3.4, 0.5, 1.0);
    r.solid(cxp, FY, czp, 1.7, 0.6, 0.5);
    for (let i = 0; i < 6; i++) k.lump(cxp - 1.2 + i * 0.48, FY + 0.63, czp + (i % 2 ? -0.28 : 0.28), 0.09, 0.04, 0.09, i % 3 ? GOLD : BRASS, 0, 1.0);
    r.look(cxp, FY, this.cabinetPos.z, 0);
  }

  private buildFurnace(k: DressKit, r: Room) {
    const fx = this.X(-10.6), fz = this.Z(4.8);
    k.box(fx, FY, fz, 2.4, 1.6, 1.8, STEEL_D);
    this.furnaceMat = mats.unique({ color: 0xff7a22, emissive: 0xff5511, emissiveIntensity: 1.4, roughness: 0.6 });
    const mouth = new THREE.Mesh(new THREE.BoxGeometry(1.2, 0.7, 0.1), this.furnaceMat);
    mouth.position.set(fx, FY + 0.55, fz + 0.95); mouth.name = 'mint-furnace-mouth';
    this.room.group.add(mouth);
    k.box(fx + 1.6, FY, fz, 1.2, 0.35, 1.2, STEEL_D);
    k.lump(fx + 1.6, FY + 0.36, fz, 0.3, 0.12, 0.3, GOLD, 0, 1.0);
    r.solid(fx, FY, fz, 1.2, 0.8, 0.9);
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
    this.person(MODELS.man, false, this.X(0), this.Z(-3.3), 0, 'idle', 'master');
    this.person(MODELS.woman, true, this.X(8.3), this.Z(-3), -Math.PI / 2, 'idle', 'engraver');
    this.person(MODELS.man, false, this.X(8.3), this.Z(3), -Math.PI / 2, 'idle', 'engraver');
    this.person(MODELS.man, false, this.X(-8.6), this.Z(-3.5), Math.PI / 2, 'idle', 'worker');
    this.person(MODELS.woman, true, this.X(-8.6), this.Z(2.5), Math.PI / 2, 'idle', 'worker');
    this.person(MODELS.man, false, this.X(-10.4), this.Z(-0.5), 0, 'idle', 'worker');
    this.person(MODELS.woman, true, this.X(2), this.Z(2), Math.PI, 'idle', 'worker');
    this.person(MODELS.man, false, this.X(-4), this.Z(3.5), Math.PI, 'idle', 'worker');
    this.person(MODELS.man, false, this.X(6), this.Z(3), Math.PI, 'idle', 'worker');
    this.person(MODELS.man, false, this.X(0), this.Z(HD - 2.2), 0, 'idle', 'guard');
  }

  private tickRoom(t: number, dt: number) {
    const open = this.open();
    for (const p of this.people) {
      p.model.object.visible = open || p.kind === 'guard';
      if (p.kind === 'guard') {
        this.guardHere();
        p.model.object.position.set(this.guardPos.x, FY, this.guardPos.z);
        p.model.object.rotation.y = Math.cos(t * 0.35) > 0 ? Math.PI / 2 : -Math.PI / 2;
        p.model.update(dt);
        continue;
      }
      if (!open) continue;
      p.model.update(dt);
      const o = p.model.object;
      if (p.kind === 'master') o.rotation.y = Math.sin(t * 0.5 + p.phase) * 0.25;
      else if (p.kind === 'engraver') o.rotation.y = -Math.PI / 2 + Math.sin(t * 2.2 + p.phase) * 0.15;
      else o.rotation.y += Math.sin(t * 0.4 + p.phase) * 0.002;
      if (p.kind === 'worker' && (p.phase > 4 && p.phase < 8)) o.position.y = FY + Math.abs(Math.sin(t * 3 + p.phase)) * 0.02;
    }
    if (this.furnaceMat) this.furnaceMat.emissiveIntensity = 1.2 + Math.sin(t * 7) * 0.35 + this.game.gfx.night * 0.6;
  }

  private show(title: string, mark: boolean) {
    this.pTitle.textContent = title; this.pMark.style.display = mark ? 'block' : 'none';
    this.panel.style.display = 'block'; this.hint.style.opacity = '0';
  }
  private endMode(pay: boolean) {
    if (this.mode === 'mint') {
      if (pay) {
        const gain = 180 + Math.round(170 * (this.mLeft / SHIFT_TIME));
        this.game.bus.emit('cash', { amount: gain, reason: 'mint shift' });
        this.game.bus.emit('toast', { big: 'ALL EIGHT DIES STRUCK', small: `Shift done in ${Math.round(SHIFT_TIME - this.mLeft)} s - +${gain} dollars` });
      } else this.game.bus.emit('toast', { big: 'SHIFT ENDED', small: 'No pay - the dies stay blank' });
    } else if (this.mode === 'vault') {
      if (pay && this.haul > 0) {
        this.game.bus.emit('cash', { amount: this.haulValue, reason: 'mint vault haul' });
        this.game.bus.emit('toast', { big: 'HAUL BANKED', small: `${this.haul} bullion bars - +${this.haulValue} dollars` });
      } else this.game.bus.emit('toast', { big: 'VAULT RUN FAILED', small: 'The haul is lost - the guard was watching' });
    }
    this.mode = 'none'; this.lastBody = ''; this.panel.style.display = 'none';
    this.barMesh.visible = false;
  }

  private setBar(i: number, on: boolean) {
    const dummy = new THREE.Object3D();
    dummy.position.set(this.X(5.6 + i * 0.75), FY + 0.55, this.Z(HD - 1.1));
    dummy.rotation.set(0, 0, 0); dummy.scale.setScalar(on ? 1 : 0); dummy.updateMatrix();
    this.barMesh.setMatrixAt(i, dummy.matrix); this.barMesh.instanceMatrix.needsUpdate = true;
  }

  private updateMint(dt: number) {
    this.mLeft -= dt;
    if (this.game.input.pressed('KeyA')) this.sel = (this.sel + 2) % 3;
    if (this.game.input.pressed('KeyD')) this.sel = (this.sel + 1) % 3;
    const near = this.pressSpots.some((s) => this.dist(s.x, s.z) < 2.6);
    if (near && this.game.input.down('KeyE')) {
      this.holdT += dt;
      if (this.holdT >= 2) {
        this.holdT = 0;
        if (this.sel === this.targets[this.idx]) {
          this.idx++; this.minted++;
          if (this.idx >= DIES) { this.endMode(true); return; }
        } else {
          this.game.shake += 0.01;
          this.game.bus.emit('toast', { big: 'WRONG SETTING', small: `Die ${this.idx + 1} needs ${PICKS[this.targets[this.idx]]} - reset` });
        }
      }
    } else this.holdT = Math.max(0, this.holdT - dt * 2);
    const body = `DIE ${this.idx + 1}/${DIES} - needs ${PICKS[this.targets[this.idx]]} (A/D pick: ${PICKS[this.sel]}${this.sel === this.targets[this.idx] ? ' OK' : ''}) - hold E ${Math.round(this.holdT * 50)}% - ${Math.max(0, Math.ceil(this.mLeft))} s left`;
    if (body !== this.lastBody) { this.pBody.textContent = body; this.lastBody = body; }
    this.pFill.style.width = `${(this.idx / DIES * 100).toFixed(1)}%`;
    this.pMark.style.left = `${(this.holdT / 2 * 100).toFixed(1)}%`;
    if (this.mLeft <= 0 && this.mode === 'mint') this.endMode(false);
  }

  private updateVault(dt: number) {
    this.mLeft -= dt;
    this.guardHere();
    const nearVault = this.dist(this.vaultPos.x, this.vaultPos.z) < 2.8;
    if (this.phase === 'keypad') {
      if (nearVault && this.game.input.down('KeyE')) {
        if (Math.hypot(this.game.player.position.x - this.guardPos.x, this.game.player.position.z - this.guardPos.z) < 5.5) {
          this.holdT = 0;
          if (this.game.time >= this.starReady) {
            this.starReady = this.game.time + 8;
            this.game.shake += 0.02;
            this.game.wanted.addHeat(100);
            this.game.bus.emit('toast', { big: 'SPOTTED!', small: 'The guard saw the keypad - hold reset, +1 star' });
          }
        } else this.holdT += dt;
      } else this.holdT = Math.max(0, this.holdT - dt * 2);
      const body = `KEYPAD ${Math.round(this.holdT / 4 * 100)}% - hold E 4 s - guard patrols the back wall - ${Math.max(0, Math.ceil(this.mLeft))} s`;
      if (body !== this.lastBody) { this.pBody.textContent = body; this.lastBody = body; }
      this.pFill.style.width = `${(this.holdT / 4 * 100).toFixed(1)}%`;
      this.pMark.style.left = `${(this.holdT / 4 * 100).toFixed(1)}%`;
      if (this.holdT >= 4) {
        this.phase = 'grab'; this.holdT = 0; this.barTaken = []; this.haul = 0; this.haulValue = 0;
        this.barMesh.visible = true;
        for (let i = 0; i < BARS; i++) this.setBar(i, true);
        this.game.bus.emit('toast', { big: 'VAULT OPEN', small: 'Grab bullion bars - then reach the street' });
      }
    } else if (this.phase === 'grab') {
      const next = this.barTaken.findIndex((t) => !t);
      const bp = next >= 0 ? { x: this.X(5.6 + next * 0.75), z: this.Z(HD - 1.1) } : null;
      if (bp && this.dist(bp.x, bp.z) < 2.2 && this.game.input.down('KeyE')) {
        this.holdT += dt;
        if (this.holdT >= 1.5) {
          this.holdT = 0; this.barTaken[next] = true; this.setBar(next, false);
          this.haul++; this.haulValue += BAR_VALUES[next];
          this.game.bus.emit('toast', { big: 'BULLION SECURED', small: `${this.haul}/${BARS} bars - ${this.haulValue} dollars in hand` });
          if (this.haul >= BARS) this.phase = 'escape';
        }
      } else this.holdT = Math.max(0, this.holdT - dt * 2);
      const body = `GRAB ${this.haul}/${BARS} BARS - hold E 1.5 s on the next bar - ${Math.max(0, Math.ceil(this.mLeft))} s left`;
      if (body !== this.lastBody) { this.pBody.textContent = body; this.lastBody = body; }
      this.pFill.style.width = `${(this.haul / BARS * 100).toFixed(1)}%`;
      this.pMark.style.left = `${(this.holdT / 1.5 * 100).toFixed(1)}%`;
    } else {
      const body = `RUN - haul ${this.haulValue} dollars to the street (north door) - ${Math.max(0, Math.ceil(this.mLeft))} s left`;
      if (body !== this.lastBody) { this.pBody.textContent = body; this.lastBody = body; }
      this.pFill.style.width = `${Math.max(0, this.mLeft / VAULT_TIME * 100).toFixed(1)}%`;
      this.pMark.style.display = 'none';
      if (this.game.player.position.z < this.Z(-HD) - 3) { this.endMode(true); return; }
    }
    if (this.mLeft <= 0 && this.mode === 'vault') this.endMode(false);
  }

  private buyProof() {
    if (this.proofReadyDay === this.passDay) {
      this.game.bus.emit('toast', { big: 'PROOF COIN ALREADY MINTED', small: 'One proof coin per in-game day' });
      return;
    }
    if (this.game.player.cash < 40) {
      this.game.bus.emit('toast', { big: 'NOT ENOUGH CASH', small: 'The proof coin costs 40 dollars' });
      return;
    }
    this.game.bus.emit('cash', { amount: -40, reason: 'mint proof coin' });
    this.game.player.health = Math.min(100, this.game.player.health + 10);
    this.proofReadyDay = this.passDay;
    this.game.bus.emit('toast', { big: 'PROOF COIN MINTED', small: '40 dollars - +10 HP, stamped by hand' });
  }

  update(dt: number) {
    const p = this.game.player.position;
    const tod = this.game.gfx.timeOfDay;
    if (this.lastTod > tod + 12) this.passDay++;
    this.lastTod = tod;
    this.visible = this.room.group.visible;
    if (Math.hypot(p.x - CX, p.z - CZ) < 150) this.game.frameBlips.push({ x: CX, z: CZ, color: '#e8b83a' });
    if (this.signMat) this.signMat.emissiveIntensity = 1.1 + this.game.gfx.night * 0.4;
    if (this.mode !== 'none') {
      if (this.mode === 'mint' && (!this.open() || Math.hypot(p.x - this.startX, p.z - this.startZ) > 7)) { this.endMode(false); return; }
      if (this.mode === 'mint') this.updateMint(dt);
      else this.updateVault(dt);
      return;
    }
    if (Math.hypot(p.x - CX, p.z - CZ) > 600 || this.game.player.vehicle) { this.hint.style.opacity = '0'; return; }
    const nearPress = this.pressSpots.find((s) => this.dist(s.x, s.z) < 2.6);
    const nearVault = this.dist(this.vaultPos.x, this.vaultPos.z) < 2.8;
    const nearCab = this.dist(this.cabinetPos.x, this.cabinetPos.z) < 2.6;
    if (!this.open() && !nearVault) {
      this.hint.textContent = nearPress || nearCab ? 'THE HAVOC BAY MINT - CLOSED (08:00-19:00)' : '';
      this.hint.style.opacity = this.hint.textContent && Math.hypot(p.x - CX, p.z - CZ) < 60 ? '1' : '0';
      return;
    }
    this.hint.textContent = nearPress ? 'E - Minting shift: strike 8 dies, 180-350 dollars'
      : nearVault ? (this.game.time < this.vaultReady ? 'VAULT COOLDOWN - 10 minutes' : 'E - Vault run: keypad, grab bullion, reach the street')
      : nearCab ? (this.proofReadyDay === this.passDay ? 'Proof coin minted today' : 'E - Proof coin: 40 dollars, +10 HP')
      : '';
    this.hint.style.opacity = this.hint.textContent ? '1' : '0';
    if (!this.game.input.pressed('KeyE')) return;
    if (nearPress && this.open()) {
      this.mode = 'mint'; this.mLeft = SHIFT_TIME; this.idx = 0; this.sel = 0; this.holdT = 0;
      this.startX = nearPress.x; this.startZ = nearPress.z;
      this.targets = []; for (let i = 0; i < DIES; i++) this.targets.push(Math.floor(Math.random() * 3));
      this.show('MINTING SHIFT', true); this.pBody.textContent = 'Strike 8 dies in order';
    } else if (nearVault && this.game.time >= this.vaultReady) {
      this.mode = 'vault'; this.phase = 'keypad'; this.mLeft = VAULT_TIME; this.holdT = 0; this.haul = 0; this.haulValue = 0;
      this.vaultReady = this.game.time + 600;
      this.show('VAULT RUN', true); this.pBody.textContent = 'Hold E 4 s on the keypad';
    } else if (nearCab) this.buyProof();
  }
}

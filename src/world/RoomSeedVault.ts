/**
 * S314 - The Seed Vault: a 20 x 12 m walk-in seed vault at block centre (-369, 451) in the
 * south-west outskirts, north door at (-369, 443) facing -z. Built on the Room / INTERIORS
 * pattern (id 'seedvault'), so InteriorLife opens the door and portal-culls the room. Inside:
 * 8 climate vaults in two banks (one InstancedMesh), a germination bench with 12 trays (one
 * InstancedMesh), a drying rack, a ledger desk, a cold-storage cabinet and a germination tower,
 * with 1 curator, 1 botanist and 5 volunteers on 08:00-20:00 routines. A red warning lamp
 * glows 20:00-04:00. DO: E at a vault for a 5-minute banking shift - seal 6 seed lots in
 * order (A/D to pick cold / dry / oily, hold E for 2 s, a wrong climate resets that lot),
 * paying 180-350 dollars; E at the germination bench for a 3-hit timing-bar sprout check
 * paying 50 dollars; E at the ledger desk for a 5 dollar seed packet (+10 HP, one per day).
 * debug() for the on-air test.
 */
import * as THREE from 'three';
import type { Game, System } from '../core/Game';
import { Room, doorMaterial, pane, glowPanel } from './Interiors';
import { DressKit, sharedDressMaterial } from './DressKit';
import { roomShell } from './RoomShell';
import { canvasTex } from './Materials';
import { mats } from '../render/Mats';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = -369, CZ = 451;
const W = 20, D = 12, FY = 0.18, H = 3.6, HW = W / 2, HD = D / 2;
const STEEL = 0x8b939c, STEEL_D = 0x565e66, STEEL_L = 0xb8c0c8, WOOD = 0x8a6a42, WOOD_D = 0x5e452a;
const CREAM = 0xe8e2cf, TILE = 0xb9bfae, TILE_D = 0x9aa08c, GREEN = 0x4a9a4a, GREEN_D = 0x2f6e33;
const COLD = 0x5ab8e8, DRY = 0xd8b46a, OILY = 0xe8a83a, RED = 0xd83a2a, BRASS = 0xc9a24a, GLASS = 0x9fd4e8;
const CLIMATES = ['COLD', 'DRY', 'OILY'];
const CLIM_COL = [COLD, DRY, OILY];
const SHIFT_TIME = 300, LOTS = 6, PACKET_PRICE = 5;

interface Person { model: CharacterModel; phase: number; kind: 'curator' | 'botanist' | 'seal' | 'label' | 'log'; }

export class RoomSeedVault implements System {
  private room!: Room;
  private hint: HTMLDivElement;
  private panel: HTMLDivElement;
  private pTitle: HTMLDivElement;
  private pBody: HTMLDivElement;
  private pFill: HTMLDivElement;
  private pMark: HTMLDivElement;
  private signMat!: THREE.MeshStandardMaterial;
  private kitMat: THREE.MeshStandardMaterial | null = null;
  private warnMat!: THREE.MeshStandardMaterial;
  private people: Person[] = [];
  private volunteers: CharacterModel[] = [];
  private vaultSpots: { x: number; z: number }[] = [];
  private benchPos = { x: CX, z: CZ + 3.1 };
  private ledgerPos = { x: CX + 7.2, z: CZ + 3.4 };
  private mode: 'none' | 'bank' | 'sprout' = 'none';
  private mLeft = 0;
  private idx = 0;
  private sel = 0;
  private targets: number[] = [];
  private holdT = 0;
  private startX = 0;
  private startZ = 0;
  private hits = 0;
  private misses = 0;
  private sweep = 0;
  private sweepDir = 1;
  private lots = 0;
  private visible = false;
  private dimmed = false;
  private lastBody = '';

  constructor(private game: Game) {
    (game as any).seedVault = this;
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#c8f4d8;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    this.panel = document.createElement('div');
    this.panel.style.cssText = 'position:fixed;left:50%;bottom:132px;transform:translateX(-50%);width:440px;background:rgba(12,20,14,.92);border:1px solid #4a9a4a;border-radius:10px;padding:12px 16px;color:#c8f4d8;font-family:Rajdhani,sans-serif;z-index:35;display:none;box-shadow:0 0 26px rgba(74,154,74,.35)';
    this.pTitle = document.createElement('div');
    this.pTitle.style.cssText = 'font-size:22px;font-weight:800;letter-spacing:2px;color:#8ae8a0;text-align:center';
    this.pBody = document.createElement('div');
    this.pBody.style.cssText = 'font-size:16px;text-align:center;margin-top:4px;min-height:22px';
    this.pFill = document.createElement('div');
    this.pFill.style.cssText = 'height:100%;width:100%;background:linear-gradient(90deg,#2f6e33,#8ae8a0)';
    this.pMark = document.createElement('div');
    this.pMark.style.cssText = 'position:absolute;top:-2px;bottom:-2px;width:4px;background:#fff;box-shadow:0 0 8px #fff;display:none';
    const bar = document.createElement('div');
    bar.style.cssText = 'position:relative;height:14px;margin-top:10px;background:#1a2e1e;border:1px solid #4a9a4a;border-radius:7px;overflow:hidden';
    bar.append(this.pFill, this.pMark);
    this.panel.append(this.pTitle, this.pBody, bar);
    (document.getElementById('ui') ?? document.body).appendChild(this.panel);
    this.build();
    this.buildPeople();
  }

  debug() {
    return { active: this.open(), visible: this.visible, x: CX, z: CZ, lots: this.lots, volunteers: this.volunteers.length, mode: this.mode, lot: this.idx, hits: this.hits, tod: +this.game.gfx.timeOfDay.toFixed(2) };
  }

  private X(u: number) { return CX + u; }
  private Z(v: number) { return CZ + v; }
  private open() { const h = this.game.gfx.timeOfDay; return h >= 8 && h < 20; }
  private warnOn() { const h = this.game.gfx.timeOfDay; return h >= 20 || h < 4; }
  private dist(x: number, z: number) { const p = this.game.player.position; return Math.hypot(p.x - x, p.z - z); }

  private build() {
    const root = new THREE.Group(); root.name = 'seedvault-root'; this.game.gfx.scene.add(root);
    const r = new Room('Seed Vault', this.game.world, root, 0xd8f4d8);
    this.room = r;
    const k = r.kit;
    for (let i = 0; i < 20; i++) for (let j = 0; j < 12; j++)
      k.box(this.X(-HW + 0.5 + i * 1.0), FY, this.Z(-HD + 0.5 + j * 1.0), 1.0, 0.02, 1.0, (i + j) % 2 ? TILE : TILE_D, 0, 0, 4);
    k.box(CX, FY, this.Z(HD), W, H, 0.15, CREAM);
    r.solid(CX, FY, this.Z(HD), HW, H / 2, 0.08);
    for (const s of [-1, 1]) { k.box(this.X(s * HW), FY, CZ, 0.15, H, D, CREAM); r.solid(this.X(s * HW), FY, CZ, 0.08, H / 2, HD); }
    for (const s of [-1, 1]) {
      k.box(this.X(s * 5.05), FY, this.Z(-HD), 4.9, H, 0.15, CREAM);
      r.solid(this.X(s * 5.05), FY, this.Z(-HD), 2.45, H / 2, 0.08);
      k.box(this.X(s * 5.05), FY + 1.05, this.Z(-HD), 2.4, 0.05, 0.05, GREEN_D, 0, 1.2);
      pane(r.ext, this.X(s * 5.05), FY + 1.1, this.Z(-HD), 2.4, 1.4, 0.03, 'seedvault-glass');
      r.window(this.X(s * 5.05), FY + 1.8, this.Z(-HD), 0, -1, 1.2);
    }
    k.box(CX, FY + 2.5, this.Z(-HD), 1.6, H - 2.5, 0.15, CREAM);
    r.solid(CX, FY + 2.5, this.Z(-HD), 0.8, (H - 2.5) / 2, 0.08);
    r.window(this.X(HW), FY + 2.3, this.Z(0), 1, 0, 1.3);
    pane(r.ext, this.X(HW), FY + 1.6, this.Z(0), 0.05, 1.4, 2.6, 'seedvault-glass');
    r.impostor(glowPanel(this.X(HW + 0.2), FY + 1.6, this.Z(0), 0.05, 1.4, 2.6, 0xd8ffb8, 'seedvault-impostor'));
    r.ceiling(CX - HW, CZ - HD, CX + HW, CZ + HD, FY + H, 0xf2f0e4, true);
    for (const u of [-7, -2, 3, 7.5]) for (const v of [-3.5, 3.5]) r.panel(this.X(u), FY + H, this.Z(v), 1.4, 0.7, 4.4);
    for (const [u, v] of [[-6, 0], [-1, -3.5], [2, 0.5], [6.5, -1.5]] as [number, number][]) r.pendant(this.X(u), FY + H, this.Z(v), 0.55, GREEN_D, 3.4);
    this.buildVaults(r);
    this.buildBench(r);
    this.buildDrying(r);
    this.buildColdRoom(r);
    this.buildTower(r);
    this.buildLedger(r);
    r.door('swing', CX, FY, this.Z(-HD), 0, -1, 2.2, 2.5, doorMaterial(), 0x4a9a4a);
    r.tick = (t, dt) => this.tickRoom(t, dt);
    r.finish(new THREE.Vector3(CX - HW, FY, CZ - HD), new THREE.Vector3(CX + HW, FY + H, CZ + HD),
      { x: this.ledgerPos.x, y: FY, z: this.ledgerPos.z - 1.2, yaw: 0 }, { x: CX, z: this.Z(-HD), nx: 0, nz: -1, dist: 35 });
    this.room.group.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh && !this.kitMat && m.name.startsWith('interior-Seed Vault@')) this.kitMat = m.material as THREE.MeshStandardMaterial;
    });
    const ex = new DressKit(256);
    ex.box(CX, FY + H, CZ, W + 0.3, 0.12, D + 0.3, 0x4a4238);
    for (const s of [-1, 1]) { ex.box(this.X(s * (HW + 0.05)), FY + H + 0.12, CZ, 0.2, 0.45, D + 0.3, GREEN_D); ex.box(CX, FY + H + 0.12, this.Z(s * (HD + 0.05)), W + 0.3, 0.45, 0.2, GREEN_D); }
    roomShell(r, ex, 0xe8e2cf, false, 4);
    ex.flush(r.ext, 'seedvault-shell', sharedDressMaterial(), 420, true);
    this.warnMat = mats.unique({ color: 0x7a1610, emissive: RED, emissiveIntensity: 0, roughness: 0.4 });
    const warn = new THREE.Mesh(new THREE.SphereGeometry(0.22, 12, 8), this.warnMat);
    warn.position.set(CX + 1.6, FY + H + 0.55, this.Z(-HD) - 0.25); warn.name = 'seedvault-warning'; r.ext.add(warn);
    const signTex = canvasTex(640, 80, (g) => {
      g.fillStyle = '#0c2012'; g.fillRect(0, 0, 640, 80);
      g.font = 'bold 42px Rajdhani, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.shadowColor = '#8ae8a0'; g.shadowBlur = 16; g.fillStyle = '#d8ffb8'; g.fillText('THE SEED VAULT', 320, 42);
    });
    this.signMat = new THREE.MeshStandardMaterial({ map: signTex, emissiveMap: signTex, emissive: 0xffffff, emissiveIntensity: 1.3, roughness: 0.4 });
    const sign = new THREE.Mesh(new THREE.PlaneGeometry(9, 1.12), this.signMat);
    sign.position.set(CX, FY + H + 0.62, this.Z(-HD) - 0.12); sign.name = 'seedvault-sign';
    sign.rotation.y = Math.PI; r.ext.add(sign);
  }

  private buildVaults(r: Room) {
    const k = r.kit;
    const geo = new THREE.BoxGeometry(2.0, 2.2, 0.55);
    const mat = mats.std({ roughness: 0.35, metalness: 0.65, emissive: 0xd8ffb8, emissiveIntensity: 0.08 });
    const inst = new THREE.InstancedMesh(geo, mat, 8);
    const dummy = new THREE.Object3D(); const col = new THREE.Color();
    let i = 0;
    for (const s of [-1, 1]) for (let j = 0; j < 4; j++) {
      const x = this.X(s * 9.35), z = this.Z(-4.5 + j * 3.0);
      this.vaultSpots.push({ x: this.X(s * 7.9), z });
      dummy.position.set(x, FY + 1.1, z); dummy.rotation.set(0, s < 0 ? Math.PI / 2 : -Math.PI / 2, 0); dummy.scale.setScalar(1); dummy.updateMatrix();
      inst.setMatrixAt(i, dummy.matrix); inst.setColorAt(i, col.setHex(CLIM_COL[(i + j) % 3])); i++;
      k.box(x + s * -0.35, FY, z, 0.5, 0.35, 2.4, STEEL_D);
      k.box(x + s * -0.35, FY + 0.35, z, 0.5, 0.08, 2.4, STEEL_L);
      for (const dz of [-0.55, 0.55]) k.box(x + s * -0.4, FY + 1.1, z + dz, 0.12, 0.8, 0.12, BRASS);
      r.look(this.X(s * 8.2), FY, z, s < 0 ? Math.PI / 2 : -Math.PI / 2);
    }
    inst.name = 'seedvault-vaults'; inst.instanceMatrix.needsUpdate = true;
    if (inst.instanceColor) inst.instanceColor.needsUpdate = true;
    r.group.add(inst);
  }

  private buildBench(r: Room) {
    const k = r.kit;
    const bx = this.benchPos.x, bz = this.benchPos.z;
    k.box(bx, FY, bz, 11.5, 0.9, 1.3, WOOD_D);
    k.box(bx, FY + 0.9, bz, 11.6, 0.06, 1.4, WOOD);
    for (const dx of [-5.4, 5.4]) for (const dz of [-0.55, 0.55]) k.box(bx + dx, FY, bz + dz, 0.1, 0.9, 0.1, WOOD_D);
    const geo = new THREE.BoxGeometry(1.7, 0.16, 0.95);
    const mat = mats.std({ roughness: 0.7, emissive: 0xd8ffb8, emissiveIntensity: 0.1 });
    const inst = new THREE.InstancedMesh(geo, mat, 12);
    const dummy = new THREE.Object3D(); const col = new THREE.Color();
    const cols = [0x6a4a2a, GREEN, GREEN_D, 0x8ab86a, 0xd8c86a];
    let i = 0;
    for (let row = 0; row < 2; row++) for (let c = 0; c < 6; c++) {
      dummy.position.set(bx - 4.75 + c * 1.9, FY + 1.05, bz + (row ? 0.3 : -0.3));
      dummy.rotation.set(0, 0, 0); dummy.scale.setScalar(1); dummy.updateMatrix();
      inst.setMatrixAt(i, dummy.matrix); inst.setColorAt(i, col.setHex(cols[i % cols.length])); i++;
      k.lump(bx - 4.75 + c * 1.9, FY + 1.12, bz + (row ? 0.3 : -0.3), 0.3, 0.12, 0.3, GREEN, 0, 0.6);
    }
    inst.name = 'seedvault-trays'; inst.instanceMatrix.needsUpdate = true;
    if (inst.instanceColor) inst.instanceColor.needsUpdate = true;
    r.group.add(inst);
    r.solid(bx, FY, bz, 5.75, 0.45, 0.65);
    r.look(bx, FY, bz - 1.4, 0);
  }

  private buildDrying(r: Room) {
    const k = r.kit;
    const dx = this.X(7.4), dz = this.Z(-4.6);
    k.box(dx, FY, dz, 5.2, 0.08, 0.8, WOOD_D);
    for (const ddx of [-2.5, 2.5]) { k.box(dx + ddx, FY, dz, 0.1, 2.1, 0.1, WOOD_D); k.box(dx + ddx, FY + 2.1, dz, 0.1, 0.1, 1.2, WOOD_D); }
    for (let i = 0; i < 10; i++) {
      const px = dx - 2.2 + i * 0.5;
      k.box(px, FY + 1.55, dz, 0.38, 0.55, 0.04, [0xd8c86a, 0x8ab86a, 0xe8e2cf, 0xc87a4a][i % 4], 0, 0.4);
      k.box(px, FY + 2.1, dz, 0.42, 0.03, 0.05, BRASS);
    }
    k.box(dx, FY, dz + 0.9, 5.0, 0.7, 0.7, WOOD);
    r.solid(dx, FY, dz, 2.6, 0.4, 0.45);
    r.look(dx, FY, dz + 1.4, 0);
  }

  private buildColdRoom(r: Room) {
    const k = r.kit;
    const cxp = this.X(-6.6), czp = this.Z(-4.6);
    k.box(cxp, FY, czp, 3.6, 2.2, 1.6, STEEL_D);
    k.box(cxp, FY + 2.2, czp, 3.7, 0.08, 1.7, STEEL_L);
    for (let i = 0; i < 3; i++) { k.box(cxp - 1.2 + i * 1.2, FY + 1.1, czp + 0.82, 1.0, 1.7, 0.04, GLASS, 0, 1.2); k.lump(cxp - 1.2 + i * 1.2, FY + 0.4, czp + 0.6, 0.3, 0.3, 0.3, COLD, 0, 0.8); }
    k.box(cxp, FY + 0.1, czp, 3.6, 0.2, 1.6, COLD, 0, 0.9);
    r.solid(cxp, FY, czp, 1.8, 1.1, 0.8);
    r.look(cxp, FY, czp + 1.4, 0);
  }

  private buildTower(r: Room) {
    const k = r.kit;
    const tx = this.X(0.5), tz = this.Z(-3.2);
    for (let t = 0; t < 3; t++) {
      k.box(tx, FY + 0.55 + t * 0.75, tz, 3.4, 0.05, 0.9, WOOD);
      for (let i = 0; i < 5; i++) k.box(tx - 1.4 + i * 0.7, FY + 0.6 + t * 0.75, tz, 0.42, 0.3, 0.42, [COLD, DRY, OILY, GREEN, 0xe8e2cf][(i + t) % 5], 0, 0.3);
    }
    for (const dx of [-1.65, 1.65]) k.box(tx + dx, FY, tz, 0.08, 2.4, 0.08, WOOD_D);
    r.solid(tx, FY, tz, 1.7, 1.2, 0.45);
    r.look(tx, FY, tz + 1.3, 0);
  }

  private buildLedger(r: Room) {
    const k = r.kit;
    const lx = this.ledgerPos.x, lz = this.ledgerPos.z;
    k.box(lx, FY, lz, 4.4, 0.95, 1.1, WOOD_D);
    k.box(lx, FY + 0.95, lz, 4.5, 0.06, 1.2, WOOD);
    for (let i = 0; i < 5; i++) k.box(lx - 1.8 + i * 0.9, FY + 1.04, lz, 0.6, 0.18, 0.4, [0xf2e9d2, 0xd8ffb8, 0xc8e8d8, 0xe8d8a8, 0xb8d8f0][i], 0, 0.3);
    k.box(lx + 1.7, FY + 1.05, lz, 0.5, 0.35, 0.4, BRASS);
    k.prism(lx - 2.1, FY, lz, 0.22, 1.1, RED, 8, 0.6);
    r.solid(lx, FY, lz, 2.2, 0.48, 0.55);
    r.look(lx, FY, lz - 1.3, 0);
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
    this.person(MODELS.woman, true, this.ledgerPos.x, this.ledgerPos.z - 1.2, 0, 'idle', 'curator');
    this.person(MODELS.man, false, this.benchPos.x - 1.2, this.benchPos.z - 1.4, 0, 'idle', 'botanist');
    this.person(MODELS.man, false, this.X(-7.9), this.Z(-4.5), Math.PI / 2, 'idle', 'seal');
    this.person(MODELS.woman, true, this.X(7.9), this.Z(1.5), -Math.PI / 2, 'idle', 'seal');
    this.person(MODELS.man, false, this.benchPos.x + 2.4, this.benchPos.z - 1.4, 0, 'idle', 'label');
    this.person(MODELS.woman, true, this.X(7.4), this.Z(-3.2), 0, 'idle', 'log');
    this.person(MODELS.man, false, this.X(-6.6), this.Z(-3.2), 0, 'idle', 'log');
    this.volunteers = this.people.slice(2).map((p) => p.model);
  }

  private tickRoom(t: number, dt: number) {
    const open = this.open();
    for (const p of this.people) {
      p.model.object.visible = open;
      if (!open) continue;
      p.model.update(dt);
      const o = p.model.object;
      if (p.kind === 'seal') o.rotation.y = (o.position.x < CX ? Math.PI / 2 : -Math.PI / 2) + Math.sin(t * 2.0 + p.phase) * 0.2;
      else if (p.kind === 'botanist') o.rotation.y = Math.sin(t * 1.6 + p.phase) * 0.25;
      else if (p.kind === 'label') o.position.y = FY + Math.abs(Math.sin(t * 1.1 + p.phase)) * 0.015;
      else o.rotation.y = Math.sin(t * 0.4 + p.phase) * 0.35;
    }
  }

  private show(title: string, mark: boolean) {
    this.pTitle.textContent = title; this.pMark.style.display = mark ? 'block' : 'none';
    this.panel.style.display = 'block'; this.hint.style.opacity = '0';
  }

  private endMode(pay: boolean) {
    if (this.mode === 'bank' && pay) {
      const gain = 180 + Math.round(170 * (this.mLeft / SHIFT_TIME));
      this.game.bus.emit('cash', { amount: gain, reason: 'seedvault banking shift' });
      this.game.bus.emit('toast', { big: 'ALL SIX LOTS SEALED', small: `Banking shift done in ${Math.round(SHIFT_TIME - this.mLeft)} s - +${gain} dollars` });
    } else if (this.mode === 'bank') {
      this.game.bus.emit('toast', { big: 'SHIFT ENDED', small: 'No pay - the seed lots stay unsealed' });
    } else if (this.mode === 'sprout' && pay) {
      this.game.bus.emit('cash', { amount: 50, reason: 'seedvault sprout check' });
      this.game.bus.emit('toast', { big: 'SPROUTS HEALTHY', small: 'Three clean checks - +50 dollars' });
    } else if (this.mode === 'sprout') {
      this.game.bus.emit('toast', { big: 'SPROUT CHECK MISSED', small: 'Three misses - no pay' });
    }
    this.mode = 'none'; this.lastBody = ''; this.panel.style.display = 'none';
  }

  private updateBank(dt: number) {
    this.mLeft -= dt;
    if (this.game.input.pressed('KeyA')) this.sel = (this.sel + 2) % 3;
    if (this.game.input.pressed('KeyD')) this.sel = (this.sel + 1) % 3;
    const nearVault = this.vaultSpots.some((s) => this.dist(s.x, s.z) < 3.2);
    if (nearVault && this.game.input.down('KeyE')) {
      this.holdT += dt;
      if (this.holdT >= 2) {
        this.holdT = 0;
        if (this.sel === this.targets[this.idx]) {
          this.idx++; this.lots++;
          if (this.idx >= LOTS) { this.endMode(true); return; }
        } else {
          this.game.shake += 0.01;
          this.game.bus.emit('toast', { big: 'WRONG CLIMATE', small: `This lot needs ${CLIMATES[this.targets[this.idx]]} - reset` });
        }
      }
    } else this.holdT = Math.max(0, this.holdT - dt * 2);
    const body = `LOT ${this.idx + 1}/${LOTS} - needs ${CLIMATES[this.targets[this.idx]]} (A/D pick: ${CLIMATES[this.sel]}${this.sel === this.targets[this.idx] ? ' OK' : ''}) - hold E ${Math.round(this.holdT * 50)}% at a vault - ${Math.max(0, Math.ceil(this.mLeft))} s left`;
    if (body !== this.lastBody) { this.pBody.textContent = body; this.lastBody = body; }
    this.pFill.style.width = `${(this.idx / LOTS * 100).toFixed(1)}%`;
    this.pMark.style.left = `${(this.holdT / 2 * 100).toFixed(1)}%`;
    if (this.mLeft <= 0 && this.mode === 'bank') this.endMode(false);
  }

  private updateSprout(dt: number) {
    this.sweep += this.sweepDir * dt * 85;
    if (this.sweep > 100) { this.sweep = 100; this.sweepDir = -1; }
    if (this.sweep < 0) { this.sweep = 0; this.sweepDir = 1; }
    this.pMark.style.left = `${this.sweep}%`;
    const inZone = this.sweep >= 42 && this.sweep <= 58;
    if (this.game.input.pressed('KeyE')) {
      if (inZone) {
        this.hits++;
        this.game.bus.emit('toast', { big: `SPROUT CHECK ${this.hits}/3`, small: 'Healthy - keep it up' });
        if (this.hits >= 3) { this.endMode(true); return; }
      } else {
        this.misses++;
        this.game.shake += 0.01;
        this.game.bus.emit('toast', { big: 'CHECK MISSED', small: `Marker at ${Math.round(this.sweep)}% - green zone is 42-58%` });
        if (this.misses >= 3) { this.endMode(false); return; }
      }
    }
    const body = `SPROUT CHECK - hits ${this.hits}/3, misses ${this.misses}/3 - press E when the marker is in the green (42-58%)`;
    if (body !== this.lastBody) { this.pBody.textContent = body; this.lastBody = body; }
    this.pFill.style.width = `${(this.hits / 3 * 100).toFixed(1)}%`;
  }

  private buyPacket() {
    const today = new Date().toISOString().slice(0, 10);
    if (localStorage.getItem('havocbay-seed') === today) {
      this.game.bus.emit('toast', { big: 'SEED PACKET', small: 'Already collected a packet today - come back tomorrow' });
      return;
    }
    if (this.game.player.cash < PACKET_PRICE) {
      this.game.bus.emit('toast', { big: 'NOT ENOUGH CASH', small: `A seed packet costs ${PACKET_PRICE} dollars` });
      return;
    }
    try { localStorage.setItem('havocbay-seed', today); } catch { /* storage unavailable */ }
    this.game.bus.emit('cash', { amount: -PACKET_PRICE, reason: 'seedvault packet' });
    this.game.player.health = Math.min(100, this.game.player.health + 10);
    this.game.bus.emit('toast', { big: 'SEED PACKET', small: `${PACKET_PRICE} dollars - +10 HP` });
  }

  update(dt: number) {
    const p = this.game.player.position;
    this.visible = this.room.group.visible;
    if (Math.hypot(p.x - CX, p.z - CZ) < 150) this.game.frameBlips.push({ x: CX, z: CZ, color: '#8ae8a0' });
    if (this.signMat) this.signMat.emissiveIntensity = 1.1 + this.game.gfx.night * 0.4;
    if (this.warnMat) this.warnMat.emissiveIntensity = this.warnOn() ? (1.4 + Math.sin(this.game.time * 4) * 0.6) : 0;
    const dim = !this.open();
    if (dim !== this.dimmed) {
      this.dimmed = dim;
      if (this.kitMat) this.kitMat.color.setScalar(dim ? 0.35 : 1);
    }
    if (this.mode !== 'none') {
      if (!this.open() || (this.mode === 'sprout' && Math.hypot(p.x - this.startX, p.z - this.startZ) > 7)) { this.endMode(false); return; }
      if (this.mode === 'bank') this.updateBank(dt); else this.updateSprout(dt);
      return;
    }
    if (Math.hypot(p.x - CX, p.z - CZ) > 600 || this.game.player.vehicle) { this.hint.style.opacity = '0'; return; }
    if (!this.open()) {
      this.hint.textContent = 'THE SEED VAULT - CLOSED (08:00-20:00)';
      this.hint.style.opacity = Math.hypot(p.x - CX, p.z - CZ) < 60 ? '1' : '0';
      return;
    }
    const nearVault = this.vaultSpots.some((s) => this.dist(s.x, s.z) < 3.2);
    const nearBench = this.dist(this.benchPos.x, this.benchPos.z - 1.4) < 2.8;
    const nearLedger = this.dist(this.ledgerPos.x, this.ledgerPos.z - 1.3) < 2.8;
    this.hint.textContent = nearVault ? 'E - Banking shift: 6 lots, 180-350 dollars' : nearBench ? 'E - Sprout check: 3 hits in the green for 50 dollars' : nearLedger ? `E - Seed packet: ${PACKET_PRICE} dollars, +10 HP` : '';
    this.hint.style.opacity = this.hint.textContent ? '1' : '0';
    if (!this.game.input.pressed('KeyE')) return;
    if (nearVault) {
      this.mode = 'bank'; this.mLeft = SHIFT_TIME; this.idx = 0; this.sel = 0; this.holdT = 0;
      this.startX = p.x; this.startZ = p.z;
      this.targets = []; for (let i = 0; i < LOTS; i++) this.targets.push(Math.floor(Math.random() * 3));
      this.show('BANKING SHIFT', true); this.pBody.textContent = 'Seal 6 seed lots in order';
    } else if (nearBench) {
      this.mode = 'sprout'; this.hits = 0; this.misses = 0; this.sweep = 0; this.sweepDir = 1;
      this.startX = p.x; this.startZ = p.z;
      this.show('SPROUT CHECK', true); this.pBody.textContent = 'Press E when the marker is in the green';
    } else if (nearLedger) this.buyPacket();
  }
}

/**
 * S121 — The Grotto Coffee Roastery: 18 x 12 m walk-in at block centre (-106, 384) on Sunset Shore,
 * south door on the wall at z = 390 facing +z. Room / INTERIORS pattern (id 'roastery'), so InteriorLife
 * opens the door and portal-culls the room. Inside: 2 drum roasters with sight glasses, a cupping table
 * with 6 cups, a green-bean store, a brew bar with 4 taps, a bagging station and a tasting counter;
 * 1 roaster, 1 barista and 5 customers. DO: E at a roaster for a 5-minute roast shift (A/D picks the
 * bean — light / medium / dark — hold E for 2 s per batch, 6 batches, a wrong bean burns the batch and
 * resets it) paying 150–300 dollars; E at the cupping table for a 3-cup tasting (2 correct pays 50
 * dollars); E at the brew bar for a 5-dollar pour that restores 10 HP. Open 06:00–22:00.
 */
import * as THREE from 'three';
import { mats } from '../render/Mats';
import type { Game, System } from '../core/Game';
import { Room, doorMaterial, pane, glowPanel } from './Interiors';
import { DressKit, sharedDressMaterial } from './DressKit';
import { roomShell } from './RoomShell';
import { canvasTex } from './Materials';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = -106, CZ = 384;
const W = 18, D = 12, FY = 0.18, H = 3.6;
const STEEL = 0x8a9096, DARK = 0x2a2622, COPPER = 0xb07030, WOOD = 0x8a6242, WOOD2 = 0x6e4e30;
const TILE = 0xcfc4b0, TILE2 = 0xb8ab96, BEAN = 0x5a3a1e, BEAN2 = 0x7a4e28, CREAM = 0xf2ead8, RED = 0xa03028;
const POUR_PRICE = 5, POUR_HEAL = 10;
const ROAST_TIME = 300, ROAST_COUNT = 6, HOLD_GOAL = 2;
const BEANS = ['light', 'medium', 'dark'];
const FLAVOURS = ['sour', 'sweet', 'smoky'];

interface Person { model: CharacterModel; phase: number; kind: 'roaster' | 'barista' | 'customer'; }

export class RoomRoastery implements System {
  private hint: HTMLDivElement;
  private panel: HTMLDivElement;
  private pTitle: HTMLDivElement;
  private pBody: HTMLDivElement;
  private pFill: HTMLDivElement;
  private signMat!: THREE.MeshStandardMaterial;
  private people: Person[] = [];
  private customers: CharacterModel[] = [];
  private drums: THREE.Mesh[] = [];
  private roasterPos = { x: CX - 6.2, z: CZ - 1.2 };
  private cupPos = { x: CX, z: CZ - 0.6 };
  private barPos = { x: CX + 6.4, z: CZ + 3.6 };
  private mode: 'none' | 'roast' | 'cup' = 'none';
  private wLeft = 0;
  private batch = 0;
  private beanSel = 1;
  private targets: number[] = [];
  private hold = 0;
  private cupIdx = 0;
  private cupSel = 0;
  private cupTargets: number[] = [];
  private cupCorrect = 0;
  private startX = 0;
  private startZ = 0;
  private roastsDone = 0;
  private pourReady = 0;
  private lastBody = '';

  constructor(private game: Game) {
    (game as any).roastery = this;
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffe9c8;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;text-align:center';
    game.hud.region('bc').appendChild(this.hint);
    this.panel = document.createElement('div');
    this.panel.style.cssText = 'position:fixed;left:50%;bottom:132px;transform:translateX(-50%);width:440px;background:rgba(16,12,8,.92);border:1px solid #c98a4a;border-radius:10px;padding:12px 16px;color:#ffe9c8;font-family:Rajdhani,sans-serif;z-index:35;display:none;box-shadow:0 0 26px rgba(201,138,74,.3)';
    this.pTitle = document.createElement('div');
    this.pTitle.style.cssText = 'font-size:22px;font-weight:800;letter-spacing:2px;color:#ffd9a0;text-align:center';
    this.pBody = document.createElement('div');
    this.pBody.style.cssText = 'font-size:16px;text-align:center;margin-top:4px;min-height:22px';
    this.pFill = document.createElement('div');
    this.pFill.style.cssText = 'height:100%;width:100%;background:linear-gradient(90deg,#c98a4a,#ffd76a)';
    const bar = document.createElement('div');
    bar.style.cssText = 'height:14px;margin-top:10px;background:#2a2014;border:1px solid #c98a4a;border-radius:7px;overflow:hidden';
    bar.appendChild(this.pFill);
    this.panel.append(this.pTitle, this.pBody, bar);
    (document.getElementById('ui') ?? document.body).appendChild(this.panel);
    this.build();
    this.buildPeople();
  }

  debug() {
    return {
      active: this.open(), visible: this.roomGroup.visible, x: CX, z: CZ,
      roasts: this.roastsDone, customers: this.customers.length, mode: this.mode,
      batch: this.batch, tod: +this.game.gfx.timeOfDay.toFixed(2),
    };
  }
  private get roomGroup() { return this.room.group; }
  private X(u: number) { return CX + u; }
  private Z(v: number) { return CZ + v; }
  private open() { const h = this.game.gfx.timeOfDay; return h >= 6 && h < 22; }
  private dist(x: number, z: number) { const p = this.game.player.position; return Math.hypot(p.x - x, p.z - z); }
  private say(body: string) { if (body !== this.lastBody) { this.pBody.textContent = body; this.lastBody = body; } }
  private showPanel(title: string) { this.pTitle.textContent = title; this.panel.style.display = 'block'; this.hint.style.opacity = '0'; this.lastBody = ''; }
  private hidePanel() { this.panel.style.display = 'none'; this.lastBody = ''; }
  private pay(amount: number, reason: string) { this.game.bus.emit('cash', { amount, reason }); }

  private build() {
    const root = new THREE.Group(); root.name = 'roastery-root'; this.game.gfx.scene.add(root);
    const r = new Room('Roastery', this.game.world, root, 0xffd9a0);
    this.room = r;
    const k = r.kit;
    const HW = W / 2, HD = D / 2;
    // checker-tile floor
    for (let i = 0; i < 30; i++) for (let j = 0; j < 20; j++)
      k.box(this.X(-HW + 0.3 + i * 0.6), FY, this.Z(-HD + 0.3 + j * 0.6), 0.6, 0.02, 0.6, (i + j) % 2 ? TILE : TILE2, 0, 0, 4);
    // north wall with two windows, west / east walls
    for (const s of [-1, 1]) {
      k.box(this.X(s * HW), FY, CZ, 0.15, H, D, WOOD2);
      r.solid(this.X(s * HW), FY, CZ, 0.08, H / 2, HD);
      k.box(this.X(s * 5.2), FY, this.Z(-HD), 3.6, 1.05, 0.15, 0x9a7a52);
      k.box(this.X(s * 5.2), FY + 2.55, this.Z(-HD), 3.6, H - 2.55, 0.15, 0x9a7a52);
      k.box(this.X(s * 5.2), FY + 1.05, this.Z(-HD - 0.05), 3.6, 0.05, 0.05, COPPER, 0, 1.4);
      r.window(this.X(s * 5.2), FY + 1.8, this.Z(-HD), 0, -1, 1.8);
      pane(r.ext, this.X(s * 5.2), FY + 1.05, this.Z(-HD), 3.6, 1.5, 0.03, 'roastery-glass');
      r.impostor(glowPanel(this.X(s * 5.2), FY + 1.05, this.Z(-HD - 0.25), 3.6, 1.5, 0.02, 0xffc98a, 'roastery-impostor'));
      r.solid(this.X(s * 5.2), FY, this.Z(-HD), 1.8, H / 2, 0.08);
    }
    k.box(CX, FY, this.Z(-HD), 2.4, H, 0.15, 0x9a7a52);
    r.solid(CX, FY, this.Z(-HD), 1.2, H / 2, 0.08);
    // south wall with door gap at u=0
    for (const s of [-1, 1]) {
      k.box(this.X(s * 5.8), FY, this.Z(HD), 6.4, H, 0.15, WOOD2);
      r.solid(this.X(s * 5.8), FY, this.Z(HD), 3.2, H / 2, 0.08);
      k.box(CX, FY + 2.55, this.Z(HD), 2.2, H - 2.55, 0.15, WOOD2);
      r.solid(CX, FY + 2.55, this.Z(HD), 1.1, (H - 2.55) / 2, 0.08);
    }
    r.ceiling(CX - HW, CZ - HD, CX + HW, CZ + HD, FY + H, 0xefe8da, true);
    for (const u of [-7, -3, 1, 5, 8]) for (const v of [-3.5, 3.5]) r.panel(this.X(u), FY + H, this.Z(v), 1.4, 0.7, 4.4);
    for (const [u, v] of [[-5, 1], [0, -3], [4, 3]] as [number, number][]) r.pendant(this.X(u), FY + H, this.Z(v), 0.5, COPPER, 3.4);
    // ---- 2 drum roasters along the west wall ----
    for (let i = 0; i < 2; i++) {
      const x = this.X(-7.8), z = this.Z(-2.6 + i * 3.2);
      k.box(x, FY, z, 1.7, 1.1, 1.7, STEEL);
      k.box(x, FY + 1.1, z, 1.8, 0.12, 1.8, DARK);
      k.box(x + 0.85, FY + 0.35, z, 0.04, 0.45, 0.7, 0x9ad8ff, 0, 1.8); // sight glass
      k.box(x - 0.7, FY + 0.9, z, 0.5, 0.35, 0.5, COPPER);
      k.box(x - 0.7, FY + 1.25, z, 0.54, 0.08, 0.54, RED, 0, 1.2);
      r.solid(x, FY, z, 0.85, 0.55, 0.85);
      r.look(x + 1.2, FY, z, Math.PI / 2);
      const drum = new THREE.Mesh(new THREE.CylinderGeometry(0.42, 0.42, 1.4, 12),
        mats.std({ color: 0xb07030, metalness: 0.7, roughness: 0.35, emissive: 0xff6a1a, emissiveIntensity: 0.35 }));
      drum.rotation.z = Math.PI / 2; drum.position.set(x, FY + 0.65, z); drum.name = 'roaster-drum';
      r.group.add(drum); this.drums.push(drum);
    }
    // ---- green-bean store along the east wall ----
    for (let i = 0; i < 3; i++) {
      const x = this.X(7.6), z = this.Z(-3.6 + i * 3);
      k.box(x, FY, z, 1.1, 2.1, 2.4, WOOD);
      for (let s = 0; s < 3; s++) k.box(x - 0.55, FY + 0.25 + s * 0.6, z, 0.08, 0.08, 2.2, WOOD2);
      for (let s = 0; s < 5; s++) {
        const bz = z - 0.8 + s * 0.4;
        k.lump(x - 0.75, FY + 0.3 + (s % 3) * 0.6, bz, 0.26, 0.22, 0.26, s % 2 ? BEAN : BEAN2, s * 0.7);
        k.lump(x + 0.75, FY + 0.3 + ((s + 1) % 3) * 0.6, bz, 0.26, 0.22, 0.26, s % 2 ? BEAN2 : BEAN, s);
      }
      r.solid(x, FY, z, 0.55, 1.05, 1.2);
      r.look(x - 1.3, FY, z, -Math.PI / 2);
    }
    // ---- cupping table (centre) with 6 instanced cups ----
    {
      const x = this.cupPos.x, z = this.cupPos.z;
      k.box(x, FY, z, 5.2, 0.9, 1.5, WOOD);
      k.box(x, FY + 0.9, z, 5.4, 0.06, 1.7, WOOD2);
      k.box(x - 2.2, FY + 0.96, z, 0.8, 0.25, 1.2, BEAN);
      k.box(x + 2.2, FY + 0.96, z, 0.8, 0.25, 1.2, BEAN2);
      r.solid(x, FY, z, 2.6, 0.45, 0.75);
      r.look(x, FY, z + 1.3, Math.PI);
      const cupGeo = new THREE.CylinderGeometry(0.09, 0.07, 0.11, 10);
      const cups = new THREE.InstancedMesh(cupGeo, mats.std({ color: 0xffffff, roughness: 0.35 }), 6);
      const m = new THREE.Matrix4();
      for (let i = 0; i < 6; i++) { m.setPosition(x - 1.6 + i * 0.64, FY + 1.02, z); cups.setMatrixAt(i, m); cups.setColorAt(i, new THREE.Color(i % 2 ? 0xf2ead8 : 0xffffff)); }
      cups.instanceMatrix.needsUpdate = true; if (cups.instanceColor) cups.instanceColor.needsUpdate = true;
      cups.name = 'roastery-cups'; r.group.add(cups);
    }
    // ---- brew bar with 4 taps along the south wall ----
    {
      const x = this.barPos.x, z = this.barPos.z;
      k.box(x, FY, z, 4.6, 1.05, 0.9, WOOD);
      k.box(x, FY + 1.05, z, 4.8, 0.06, 1.0, COPPER);
      for (let i = 0; i < 4; i++) {
        k.prism(x - 1.65 + i * 1.1, FY + 1.11, z - 0.2, 0.035, 0.5, STEEL, 6);
        k.box(x - 1.65 + i * 1.1, FY + 1.62, z - 0.2, 0.2, 0.06, 0.2, COPPER, 0, 1.2);
        k.lump(x - 1.65 + i * 1.1, FY + 1.11, z + 0.15, 0.1, 0.14, 0.1, [0x6a3a14, 0x8a4e1e, 0x3a2410, 0xa06a2a][i], 0, 0.8);
      }
      k.box(x, FY + 1.1, z - 0.42, 3.4, 0.5, 0.06, 0x1a3a5a, 0, 0.6);
      r.solid(x, FY, z, 2.3, 0.55, 0.45);
      r.seat(x - 1.1, FY, z + 1.0, Math.PI);
      r.seat(x + 1.1, FY, z + 1.0, Math.PI);
    }
    // ---- bagging station along the north wall ----
    {
      const x = this.X(-2.5), z = this.Z(-4.9);
      k.box(x, FY, z, 4.4, 0.85, 1.1, STEEL);
      k.box(x, FY + 0.85, z, 4.6, 0.06, 1.3, DARK);
      for (let i = 0; i < 6; i++) k.box(x - 1.8 + i * 0.72, FY + 0.91, z, 0.5, 0.3, 0.55, i % 2 ? CREAM : 0xc9b78f);
      k.box(x + 2.5, FY, z, 0.7, 0.7, 0.7, RED);
      r.solid(x, FY, z, 2.2, 0.45, 0.55);
      r.look(x, FY, z + 1.2, Math.PI);
    }
    // tasting counter in the SE corner
    {
      const x = this.X(4.6), z = this.Z(4.4);
      k.box(x, FY, z, 3.4, 0.9, 0.8, WOOD);
      k.box(x, FY + 0.9, z, 3.6, 0.05, 0.95, CREAM);
      for (let i = 0; i < 5; i++) k.lump(x - 1.3 + i * 0.65, FY + 0.95, z, 0.09, 0.13, 0.09, 0x6a3a14, 0, 0.9);
      r.solid(x, FY, z, 1.7, 0.45, 0.4);
    }
    r.door('swing', CX, FY, this.Z(HD), 0, 1, 2.2, 2.5, doorMaterial(), 0xc98a4a);
    r.tick = (t, dt) => this.tickRoom(t, dt);
    r.finish(new THREE.Vector3(CX - HW, FY, CZ - HD), new THREE.Vector3(CX + HW, FY + H, CZ + HD),
      { x: this.barPos.x, y: FY, z: this.barPos.z - 1.0, yaw: 0 }, { x: CX, z: this.Z(HD), nx: 0, nz: 1, dist: 35 });
    // exterior shell + neon sign on the south face
    const ex = new DressKit(256);
    ex.box(CX, FY + H, CZ, W + 0.3, 0.12, D + 0.3, 0x3a2c1e);
    for (const s of [-1, 1]) { ex.box(this.X(s * (HW + 0.05)), FY + H + 0.12, CZ, 0.2, 0.45, D + 0.3, COPPER); ex.box(CX, FY + H + 0.12, this.Z(s * (HD + 0.05)), W + 0.3, 0.45, 0.2, COPPER); }
    roomShell(r, ex, 0x6e4e30, false, 3);
    ex.flush(r.ext, 'roastery-shell', sharedDressMaterial(), 420, true);
    const signTex = canvasTex(720, 80, (g) => {
      g.fillStyle = '#160c04'; g.fillRect(0, 0, 720, 80);
      g.font = 'bold 42px Rajdhani, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.shadowColor = '#ff9a3a'; g.shadowBlur = 16; g.fillStyle = '#ffe9c8'; g.fillText('GROTTO ROASTERY', 360, 42);
    });
    this.signMat = new THREE.MeshStandardMaterial({ map: signTex, emissiveMap: signTex, emissive: 0xffffff, emissiveIntensity: 1.3, roughness: 0.4 });
    const sign = new THREE.Mesh(new THREE.PlaneGeometry(9.5, 1.1), this.signMat);
    sign.position.set(CX, FY + H + 0.62, this.Z(HD) + 0.12); sign.name = 'roastery-sign';
    r.ext.add(sign);
  }
  private room!: Room;

  private person(def: typeof MODELS.man, female: boolean, x: number, z: number, yaw: number, clip: 'idle' | 'walk' | 'sit', kind: Person['kind']): CharacterModel {
    const m = new CharacterModel(def);
    m.applyLook(randomLook('worker', female, () => 0.15 + this.people.length * 0.13));
    m.object.position.set(x, FY, z);
    m.object.rotation.y = yaw;
    m.object.visible = false;
    this.room.group.add(m.object);
    m.whenReady.then(() => m.play(clip, 0)).catch(() => {});
    this.people.push({ model: m, phase: this.people.length * 1.41, kind });
    return m;
  }
  private buildPeople() {
    this.person(MODELS.man, false, this.X(-6.4), this.Z(-2.6), Math.PI / 2, 'idle', 'roaster');
    this.person(MODELS.woman, true, this.barPos.x, this.barPos.z - 0.9, 0, 'idle', 'barista');
    this.person(MODELS.man, false, this.X(-5.5), this.Z(0.5), 0.8, 'idle', 'customer');
    this.person(MODELS.woman, true, this.X(-1.2), this.Z(2.6), -0.6, 'idle', 'customer');
    this.person(MODELS.man, false, this.X(2.8), this.Z(1.4), 2.4, 'idle', 'customer');
    this.person(MODELS.woman, true, this.X(5.6), this.Z(3.4), Math.PI, 'sit', 'customer');
    this.person(MODELS.man, false, this.X(-2.5), this.Z(-3.8), Math.PI, 'idle', 'customer');
    this.customers = this.people.slice(2).map((p) => p.model);
  }

  private tickRoom(t: number, dt: number) {
    const open = this.open();
    for (const p of this.people) {
      p.model.object.visible = open;
      if (!open) continue;
      p.model.update(dt);
      const o = p.model.object;
      if (p.kind === 'roaster') o.rotation.y = Math.PI / 2 + Math.sin(t * 0.7 + p.phase) * 0.3;
      else if (p.kind === 'barista') o.position.y = FY + Math.abs(Math.sin(t * 2.2 + p.phase)) * 0.02;
      else o.rotation.y += Math.sin(t * 0.4 + p.phase) > 0.97 ? 0.02 : 0;
    }
    const spin = open ? 2.2 : 0.15;
    for (const d of this.drums) d.rotation.x += spin * dt;
  }

  private endMode(pay: boolean) {
    if (this.mode === 'roast' && pay && this.batch >= ROAST_COUNT) {
      const amount = Math.round(150 + (this.wLeft / ROAST_TIME) * 150);
      this.pay(amount, 'roast shift');
      this.game.bus.emit('toast', { big: 'ROAST COMPLETE', small: `${ROAST_COUNT} batches in ${Math.ceil(ROAST_TIME - this.wLeft)} s: +${amount} dollars` });
      this.roastsDone += ROAST_COUNT;
    } else if (this.mode === 'roast' && pay) {
      this.game.bus.emit('toast', { big: 'ROAST OVER', small: `${this.batch} of ${ROAST_COUNT} batches — keep going next time` });
    }
    if (this.mode === 'cup' && pay) {
      if (this.cupCorrect >= 2) { this.pay(50, 'cupping tasting'); this.game.bus.emit('toast', { big: 'TASTING PASS', small: `${this.cupCorrect} of 3 cups right: +50 dollars` }); }
      else this.game.bus.emit('toast', { big: 'TASTING OVER', small: `${this.cupCorrect} of 3 cups right — need 2` });
    }
    this.mode = 'none'; this.hold = 0; this.hidePanel();
  }

  private updateRoast(dt: number) {
    this.wLeft -= dt;
    if (this.wLeft <= 0) { this.endMode(true); return; }
    if (this.game.input.pressed('KeyA')) this.beanSel = (this.beanSel + BEANS.length - 1) % BEANS.length;
    if (this.game.input.pressed('KeyD')) this.beanSel = (this.beanSel + 1) % BEANS.length;
    if (this.game.input.down('KeyE')) {
      this.hold += dt;
      if (this.hold >= HOLD_GOAL) {
        this.hold = 0;
        if (this.beanSel === this.targets[this.batch]) {
          this.batch++;
          this.game.shake += 0.004;
          if (this.batch >= ROAST_COUNT) { this.endMode(true); return; }
        } else {
          this.game.bus.emit('toast', { big: 'BURNT!', small: `Batch ${this.batch + 1} needed ${BEANS[this.targets[this.batch]]} — redo it` });
        }
      }
    } else this.hold = Math.max(0, this.hold - dt * 3);
    const body = `Batch ${Math.min(this.batch + 1, ROAST_COUNT)}/${ROAST_COUNT} — target: ${BEANS[this.targets[this.batch]]} · A/D: ${BEANS[this.beanSel]} · hold E ${Math.min(this.hold, HOLD_GOAL).toFixed(1)} s · ${Math.ceil(this.wLeft)} s`;
    this.say(body);
    this.pFill.style.width = `${(this.hold / HOLD_GOAL * 100).toFixed(1)}%`;
  }

  private updateCup() {
    if (this.game.input.pressed('KeyA')) this.cupSel = (this.cupSel + FLAVOURS.length - 1) % FLAVOURS.length;
    if (this.game.input.pressed('KeyD')) this.cupSel = (this.cupSel + 1) % FLAVOURS.length;
    if (this.game.input.pressed('KeyE')) {
      if (this.cupSel === this.cupTargets[this.cupIdx]) this.cupCorrect++;
      this.cupIdx++;
      this.cupSel = 0;
      if (this.cupIdx >= 3) { this.endMode(true); return; }
    }
    this.say(`Cup ${this.cupIdx + 1}/3 — A/D pick: ${FLAVOURS[this.cupSel]} · press E to taste · ${this.cupCorrect} correct so far`);
    this.pFill.style.width = `${(this.cupIdx / 3 * 100).toFixed(1)}%`;
  }

  update(dt: number) {
    const p = this.game.player.position;
    this.roomGroup.visible = this.room.group.visible;
    if (Math.hypot(p.x - CX, p.z - CZ) < 150) this.game.frameBlips.push({ x: CX, z: CZ, color: '#c98a4a' });
    this.signMat.emissiveIntensity = 1.1 + this.game.gfx.night * 0.5;
    if (this.mode !== 'none') {
      if (Math.hypot(p.x - this.startX, p.z - this.startZ) > 7 || !this.open() || this.game.player.vehicle) { this.endMode(false); this.hint.style.opacity = '0'; return; }
      if (this.mode === 'roast') this.updateRoast(dt); else this.updateCup();
      return;
    }
    if (Math.hypot(p.x - CX, p.z - CZ) > 600 || this.game.player.vehicle) { this.hint.style.opacity = '0'; return; }
    if (!this.open()) {
      this.hint.textContent = 'GROTTO ROASTERY — CLOSED (06:00–22:00)';
      this.hint.style.opacity = Math.hypot(p.x - CX, p.z - CZ) < 60 ? '1' : '0';
      return;
    }
    const nearRoaster = this.dist(this.roasterPos.x, this.roasterPos.z + 1.2) < 2.6;
    const nearCup = this.dist(this.cupPos.x, this.cupPos.z + 1.3) < 2.6;
    const nearBar = this.dist(this.barPos.x, this.barPos.z - 1.2) < 2.6;
    this.hint.textContent = nearRoaster ? 'E — roast shift: A/D bean, hold E 2 s per batch' : nearCup ? 'E — cupping tasting: A/D flavour, E to taste' : nearBar ? `E — pour · ${POUR_PRICE} dollars · +${POUR_HEAL} HP` : '';
    this.hint.style.opacity = this.hint.textContent ? '1' : '0';
    if (!this.game.input.pressed('KeyE')) return;
    if (nearRoaster) {
      this.mode = 'roast'; this.wLeft = ROAST_TIME; this.batch = 0; this.beanSel = 1; this.hold = 0;
      this.targets = Array.from({ length: ROAST_COUNT }, () => Math.floor(Math.random() * 3));
      this.startX = p.x; this.startZ = p.z; this.showPanel('ROAST SHIFT');
    } else if (nearCup) {
      this.mode = 'cup'; this.cupIdx = 0; this.cupSel = 0; this.cupCorrect = 0;
      this.cupTargets = Array.from({ length: 3 }, () => Math.floor(Math.random() * 3));
      this.startX = p.x; this.startZ = p.z; this.showPanel('CUPPING TABLE');
    } else if (nearBar) {
      if (this.game.time < this.pourReady) this.game.bus.emit('toast', { big: 'BREW BAR', small: 'Pouring the next one in a moment…' });
      else if (this.game.player.cash < POUR_PRICE) this.game.bus.emit('toast', { big: 'BREW BAR', small: `A pour is ${POUR_PRICE} dollars` });
      else {
        this.pay(-POUR_PRICE, 'roastery pour');
        const max = (this.game.player as any).maxHealth ?? 100;
        this.game.player.health = Math.min(max, this.game.player.health + POUR_HEAL);
        this.pourReady = this.game.time + 30;
        this.game.bus.emit('toast', { big: 'FRESH POUR', small: `+${POUR_HEAL} HP — smells like the roasters` });
      }
    }
  }
}

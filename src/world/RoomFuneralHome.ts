/**
 * S339 — The Bayline Funeral Parlour and Flower Hall: 22 x 13 m walk-in at block centre (-287, -287),
 * north door at (-287, -293.5) facing -z. Room / INTERIORS pattern (id 'funeralhome'), so InteriorLife
 * opens the door and portal-culls the room. Inside: a viewing room with 2 caskets and 10 instanced chairs,
 * a flower hall with 4 instanced wreath racks, a hearse bay with one parked hearse, a ledger desk and a
 * chapel corner with candles; 1 funeral director, 1 florist and 6 mourners. DO: E at the flower bench for
 * a 5-minute arranging shift (A/D picks ribbon / bloom / fern, hold E for 2 s per wreath, 6 in order,
 * a wrong pick resets that wreath) paying 150-300 dollars; E at the hearse for a 4-minute drive shift
 * (visit 4 marked stops in order, hold E for 2 s at each) paying 180-350 dollars; E at the ledger to pay
 * respects for 5 dollars and restore 10 HP. Open 09:00-22:00, warm lamps and a dim neon sign at night.
 */
import * as THREE from 'three';
import { mats } from '../render/Mats';
import type { Game, System } from '../core/Game';
import { Room, doorMaterial, pane, glowPanel } from './Interiors';
import { DressKit, sharedDressMaterial } from './DressKit';
import { roomShell } from './RoomShell';
import { canvasTex } from './Materials';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = -287, CZ = -287;
const W = 22, D = 13, FY = 0.18, H = 3.6, HW = W / 2, HD = D / 2;
const WALL = 0xded6c6, WALL_D = 0x8a7a64, FLOOR = 0x6e5844, FLOOR_D = 0x5a4636;
const WOOD = 0x7a5c38, WOOD_D = 0x4c3822, CASKET = 0x3a2c1c, SATIN = 0xc8bfa8;
const BLACK = 0x1e1c1a, BRASS = 0xc09a3e, CANDLE = 0xffc873, GREEN = 0x4a6b35;
const WHITE = 0xf2ead8, ROSE = 0xc05a6a, LILY = 0xe8e0c8, NEON = 0x8ad0d8;
const RESPECT_PRICE = 5, RESPECT_HEAL = 10;
const ARRANGE_TIME = 300, ARRANGE_COUNT = 6, HOLD_GOAL = 2;
const DRIVE_TIME = 240, HOLD_GOAL_D = 2;
const PARTS = ['ribbon', 'bloom', 'fern'];

interface Person { model: CharacterModel; phase: number; kind: 'director' | 'florist' | 'mourner'; seat: boolean; }

export class RoomFuneralHome implements System {
  private hint: HTMLDivElement;
  private panel: HTMLDivElement;
  private pTitle: HTMLDivElement;
  private pBody: HTMLDivElement;
  private pFill: HTMLDivElement;
  private signMat!: THREE.MeshStandardMaterial;
  private room!: Room;
  private people: Person[] = [];
  private mourners: CharacterModel[] = [];
  private chairs!: THREE.InstancedMesh;
  private wreaths!: THREE.InstancedMesh;
  private benchPos = { x: CX + 7.6, z: CZ - 4.2 };
  private hearsePos = { x: CX - 1.5, z: CZ + 3.4 };
  private ledgerPos = { x: CX + 8.4, z: CZ - 5.2 };
  private mode: 'none' | 'arrange' | 'drive' = 'none';
  private wLeft = 0;
  private idx = 0;
  private sel = 0;
  private targets: number[] = [0, 1, 2, 0, 1, 2];
  private stops: { x: number; z: number; label: string }[] = [];
  private hold = 0;
  private startX = 0;
  private startZ = 0;
  private arrangedDone = 0;
  private drivesDone = 0;
  private respectReady = 0;
  private lastBody = '';

  constructor(private game: Game) {
    (game as any).funeralhome = this;
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#f2ead8;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    this.panel = document.createElement('div');
    this.panel.style.cssText = 'position:fixed;left:50%;bottom:132px;transform:translateX(-50%);width:460px;background:rgba(24,20,16,.92);border:1px solid #c09a3e;border-radius:10px;padding:12px 16px;color:#f2ead8;font-family:Rajdhani,sans-serif;z-index:35;display:none;box-shadow:0 0 26px rgba(192,154,62,.3)';
    this.pTitle = document.createElement('div');
    this.pTitle.style.cssText = 'font-size:22px;font-weight:800;letter-spacing:2px;color:#e8d8a8;text-align:center';
    this.pBody = document.createElement('div');
    this.pBody.style.cssText = 'font-size:16px;text-align:center;margin-top:4px;min-height:22px';
    this.pFill = document.createElement('div');
    this.pFill.style.cssText = 'height:100%;width:100%;background:linear-gradient(90deg,#c09a3e,#f2ead8)';
    const bar = document.createElement('div');
    bar.style.cssText = 'height:14px;margin-top:10px;background:#2a2318;border:1px solid #c09a3e;border-radius:7px;overflow:hidden';
    bar.appendChild(this.pFill);
    this.panel.append(this.pTitle, this.pBody, bar);
    (document.getElementById('ui') ?? document.body).appendChild(this.panel);
    this.build();
    this.buildPeople();
  }

  debug() {
    return {
      active: this.open(), visible: this.room.group.visible, x: CX, z: CZ,
      mourners: this.mourners.length, arranged: this.arrangedDone, drives: this.drivesDone,
      mode: this.mode, idx: this.idx, tod: +this.game.gfx.timeOfDay.toFixed(2),
    };
  }
  private X(u: number) { return CX + u; }
  private Z(v: number) { return CZ + v; }
  private open() { const h = this.game.gfx.timeOfDay; return h >= 9 && h < 22; }
  private dist(x: number, z: number) { const p = this.game.player.position; return Math.hypot(p.x - x, p.z - z); }
  private say(body: string) { if (body !== this.lastBody) { this.pBody.textContent = body; this.lastBody = body; } }
  private showPanel(title: string) { this.pTitle.textContent = title; this.panel.style.display = 'block'; this.hint.style.opacity = '0'; this.lastBody = ''; }
  private hidePanel() { this.panel.style.display = 'none'; this.lastBody = ''; }
  private pay(amount: number, reason: string) { this.game.bus.emit('cash', { amount, reason }); }
  private heal(n: number) {
    const max = (this.game.player as any).maxHealth ?? 100;
    this.game.player.health = Math.min(max, this.game.player.health + n);
  }

  private build() {
    const root = new THREE.Group(); root.name = 'funeralhome-root'; this.game.gfx.scene.add(root);
    const r = new Room('Funeral Home', this.game.world, root, 0xffdfae);
    this.room = r;
    const k = r.kit;
    // marble-tile floor
    for (let i = 0; i < 22; i++) for (let j = 0; j < 13; j++)
      k.box(this.X(-HW + 0.5 + i), FY, this.Z(-HD + 0.5 + j), 1, 0.02, 1, (i + j) % 2 ? FLOOR : FLOOR_D, 0, 0, 4);
    // south wall solid
    k.box(CX, FY, this.Z(HD), W, H, 0.15, WALL_D);
    r.solid(CX, FY, this.Z(HD), HW, H / 2, 0.08);
    // east / west walls
    for (const s of [-1, 1]) {
      k.box(this.X(s * HW), FY, CZ, 0.15, H, D, WALL_D);
      r.solid(this.X(s * HW), FY, CZ, 0.08, H / 2, HD);
    }
    // north wall: door gap at u=0, windows either side
    for (const s of [-1, 1]) {
      k.box(this.X(s * 5.6), FY, this.Z(-HD), 4.4, H, 0.15, WALL_D);
      r.solid(this.X(s * 5.6), FY, this.Z(-HD), 2.2, H / 2, 0.08);
      k.box(this.X(s * 5.6), FY + 2.6, this.Z(-HD), 4.4, H - 2.6, 0.15, WALL_D);
      r.window(this.X(s * 5.6), FY + 1.8, this.Z(-HD), 0, -1, 1.6);
      pane(r.ext, this.X(s * 5.6), FY + 1.1, this.Z(-HD), 3.6, 1.5, 0.03, 'funeralhome-glass');
      r.impostor(glowPanel(this.X(s * 5.6), FY + 1.1, this.Z(-HD - 0.25), 3.6, 1.5, 0.02, 0xffd9a0, 'funeralhome-impostor'));
    }
    k.box(CX, FY + 2.6, this.Z(-HD), 2.6, H - 2.6, 0.15, WALL_D);
    r.solid(CX, FY + 2.6, this.Z(-HD), 1.3, (H - 2.6) / 2, 0.08);
    r.ceiling(CX - HW, CZ - HD, CX + HW, CZ + HD, FY + H, 0xf0ead8, true);
    for (const u of [-7, -3, 1, 5, 8.5]) for (const v of [-3.5, 3.5]) r.panel(this.X(u), FY + H, this.Z(v), 1.4, 0.7, 4.4);
    for (const [u, v] of [[-7, -1], [0, 0], [7, -1]] as [number, number][]) r.pendant(this.X(u), FY + H, this.Z(v), 0.6, BRASS, 3.6);
    // ---- viewing room (west): 2 caskets on stands, flowers, 10 instanced chairs ----
    for (const v of [-3.4, 0.6]) {
      const cx = this.X(-7.4), cz = this.Z(v);
      k.box(cx, FY, cz, 2.2, 0.45, 1.1, WOOD_D); // stand
      k.box(cx, FY + 0.45, cz, 2.0, 0.4, 0.95, CASKET, 0, 0.25); // lid
      k.box(cx, FY + 0.85, cz, 1.9, 0.06, 0.85, SATIN); // satin top
      k.lump(cx - 0.7, FY + 0.9, cz, 0.22, 0.12, 0.22, WHITE, 0, 0.5); // bouquet
      r.solid(cx, FY, cz, 1.1, 0.45, 0.55);
    }
    this.buildChairs();
    // chapel corner (north-west): candle stand + cross
    {
      const x = this.X(-9.6), z = this.Z(-5.2);
      k.prism(x, FY, z, 0.08, 1.1, BRASS, 8);
      k.box(x, FY + 1.1, z, 0.08, 1.1, 0.08, BRASS);
      k.box(x, FY + 1.9, z, 0.55, 0.08, 0.08, BRASS);
      for (let i = 0; i < 5; i++) { k.box(x - 1.4 + i * 0.55, FY, z + 1.6, 0.12, 0.32 + (i % 2) * 0.1, 0.12, WHITE); k.lump(x - 1.4 + i * 0.55, FY + 0.42 + (i % 2) * 0.1, z + 1.6, 0.035, 0.07, 0.035, CANDLE, 0, 1.8); }
      r.lamp(x, FY + 0.6, z + 1.6, 3.2);
    }
    // ---- flower hall (east): 4 wreath racks + instanced wreaths, flower bench ----
    for (let i = 0; i < 4; i++) {
      const x = this.X(5.4), z = this.Z(-4.4 + i * 1.9);
      k.box(x, FY, z, 0.08, 2.0, 0.08, WOOD_D);
      k.box(x + 0.6, FY, z, 0.08, 2.0, 0.08, WOOD_D);
      k.box(x + 0.3, FY + 2.0, z, 0.7, 0.06, 0.06, WOOD_D);
      r.solid(x + 0.3, FY, z, 0.35, 1.0, 0.05);
    }
    this.buildWreaths();
    {
      const x = this.benchPos.x, z = this.benchPos.z;
      k.box(x, FY, z, 2.6, 0.95, 1.1, WOOD);
      k.box(x, FY + 0.95, z, 2.8, 0.06, 1.2, WOOD_D);
      for (let i = 0; i < 3; i++) { k.lump(x - 0.8 + i * 0.8, FY + 1.0, z, 0.28, 0.18, 0.28, [ROSE, LILY, GREEN][i], i * 1.1, 0.4); k.box(x - 0.8 + i * 0.8, FY + 1.0, z + 0.4, 0.2, 0.15, 0.2, WHITE); }
      r.solid(x, FY, z, 1.3, 0.5, 0.55);
      r.look(x, FY, z + 1.4, Math.PI);
    }
    // ---- hearse bay (centre-south): parked hearse + bay markings ----
    {
      const x = this.hearsePos.x, z = this.hearsePos.z;
      k.box(x, FY, z, 5.4, 0.7, 2.0, BLACK); // coach body
      k.box(x, FY + 0.7, z, 2.0, 0.85, 1.85, BLACK); // cabin
      k.box(x, FY + 1.55, z, 1.8, 0.25, 1.6, 0x9ab8c4, 0, 0.35); // glasshouse
      k.box(x - 1.1, FY + 0.7, z, 3.2, 0.55, 1.9, 0x2c2620); // casket cavity
      k.box(x + 2.85, FY + 0.7, z, 0.1, 0.5, 1.8, BRASS); // grille
      for (const [dx, dz] of [[-2.1, 1.05], [2.1, 1.05], [-2.1, -1.05], [2.1, -1.05]] as [number, number][])
        k.prism(x + dx, FY, z + dz, 0.38, 0.38, 0x141414, 10);
      for (const dx of [-2.6, -1.4, 0, 1.4, 2.6]) k.box(x + dx, FY, z, 0.08, 0.02, 2.6, BRASS, 0, 0.6); // bay lines
      r.solid(x, FY, z, 2.7, 0.8, 1.0);
      r.look(x, FY, z - 1.8, Math.PI);
    }
    // ---- ledger desk (north-east) + ledger book ----
    {
      const x = this.ledgerPos.x, z = this.ledgerPos.z;
      k.box(x, FY, z, 2.4, 1.0, 1.0, WOOD);
      k.box(x, FY + 1.0, z, 2.6, 0.06, 1.1, WOOD_D);
      k.box(x - 0.5, FY + 1.06, z, 0.5, 0.06, 0.35, 0x8a2a2a); // ledger
      k.lump(x + 0.5, FY + 1.06, z, 0.1, 0.08, 0.1, BRASS, 0, 0.8); // lamp
      r.solid(x, FY, z, 1.2, 0.5, 0.5);
      r.look(x, FY, z + 1.4, Math.PI);
    }
    // interior sign band
    k.box(this.X(-5.6), FY + 2.9, this.Z(-HD) + 0.1, 4.4, 0.5, 0.04, WHITE, 0, 1.0);
    r.door('swing', CX, FY, this.Z(-HD), 0, -1, 2.4, 2.5, doorMaterial(), 0x4c3822);
    r.tick = (t, dt) => this.tickRoom(t, dt);
    r.finish(new THREE.Vector3(CX - HW, FY, CZ - HD), new THREE.Vector3(CX + HW, FY + H, CZ + HD),
      { x: this.ledgerPos.x, y: FY, z: this.ledgerPos.z + 1.1, yaw: Math.PI }, { x: CX, z: this.Z(-HD), nx: 0, nz: -1, dist: 35 });
    // exterior shell + dim neon sign on the north face
    const ex = new DressKit(256);
    ex.box(CX, FY + H, CZ, W + 0.3, 0.12, D + 0.3, 0x3a322a);
    for (const s of [-1, 1]) { ex.box(this.X(s * (HW + 0.05)), FY + H + 0.12, CZ, 0.2, 0.45, D + 0.3, BRASS); ex.box(CX, FY + H + 0.12, this.Z(s * (HD + 0.05)), W + 0.3, 0.45, 0.2, BRASS); }
    roomShell(r, ex, 0x8a7a64, false, 4);
    ex.flush(r.ext, 'funeralhome-shell', sharedDressMaterial(), 420, true);
    const signTex = canvasTex(720, 80, (g) => {
      g.fillStyle = '#14181c'; g.fillRect(0, 0, 720, 80);
      g.font = 'bold 38px Rajdhani, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.shadowColor = '#8ad0d8'; g.shadowBlur = 12; g.fillStyle = '#e8f4f4'; g.fillText('BAYLINE FUNERAL PARLOUR', 360, 42);
    });
    this.signMat = mats.unique({ map: signTex, emissive: 0xffffff, emissiveIntensity: 0.7, roughness: 0.4 }); this.signMat.emissiveMap = signTex;
    const sign = new THREE.Mesh(new THREE.PlaneGeometry(9.5, 1.1), this.signMat);
    sign.position.set(CX, FY + H + 0.62, this.Z(-HD) - 0.12); sign.rotation.y = Math.PI; sign.name = 'funeralhome-sign';
    r.ext.add(sign);
  }

  private buildChairs() {
    const geo = new THREE.BoxGeometry(0.46, 0.92, 0.46);
    this.chairs = new THREE.InstancedMesh(geo, mats.std({ color: 0x3a3a3e, roughness: 0.6 }), 10);
    const m = new THREE.Matrix4(); let i = 0;
    const put = (u: number, v: number, yaw: number) => {
      m.makeRotationY(yaw); m.setPosition(this.X(u), FY + 0.46, this.Z(v)); this.chairs.setMatrixAt(i++, m);
    };
    for (const v of [-3.4, 0.6]) for (let j = 0; j < 4; j++) put(-8.6 + j * 0.75, v + 2.0, Math.PI);
    put(-6.2, -1.8, 0.4); put(-8.4, 3.6, Math.PI); this.chairs.instanceMatrix.needsUpdate = true;
    this.chairs.name = 'funeralhome-chairs'; this.room.group.add(this.chairs);
  }
  private buildWreaths() {
    const geo = new THREE.TorusGeometry(0.42, 0.09, 6, 12);
    this.wreaths = new THREE.InstancedMesh(geo, mats.std({ color: 0xffffff, roughness: 0.5, emissive: 0x223311, emissiveIntensity: 0.3 }), 12);
    const m = new THREE.Matrix4(); const cols = [GREEN, WHITE, ROSE, LILY];
    let i = 0;
    for (let rack = 0; rack < 4; rack++) for (let j = 0; j < 3; j++) {
      m.makeRotationY(0); m.setPosition(this.X(5.4 + 0.3), FY + 0.55 + j * 0.55, this.Z(-4.4 + rack * 1.9));
      this.wreaths.setMatrixAt(i, m); this.wreaths.setColorAt(i, new THREE.Color(cols[(rack + j) % 4])); i++;
    }
    this.wreaths.instanceMatrix.needsUpdate = true; if (this.wreaths.instanceColor) this.wreaths.instanceColor.needsUpdate = true;
    this.wreaths.name = 'funeralhome-wreaths'; this.room.group.add(this.wreaths);
  }

  private person(def: typeof MODELS.man, female: boolean, x: number, z: number, yaw: number, clip: 'idle' | 'walk' | 'sit', kind: Person['kind'], seat = false): CharacterModel {
    const m = new CharacterModel(def);
    m.applyLook(randomLook('worker', female, () => 0.12 + this.people.length * 0.11));
    m.object.position.set(x, FY, z);
    m.object.rotation.y = yaw;
    m.object.visible = false;
    this.room.group.add(m.object);
    m.whenReady.then(() => m.play(clip, 0)).catch(() => {});
    this.people.push({ model: m, phase: this.people.length * 1.37, kind, seat });
    return m;
  }
  private buildPeople() {
    this.person(MODELS.man, false, this.ledgerPos.x, this.ledgerPos.z + 1.2, Math.PI, 'idle', 'director');
    this.person(MODELS.woman, true, this.benchPos.x, this.benchPos.z + 1.2, Math.PI, 'idle', 'florist');
    const seats: [number, number, number][] = [[-8.6, -1.4, Math.PI], [-7.85, -1.4, Math.PI], [-7.1, -1.4, Math.PI], [-8.6, 2.6, Math.PI], [-7.85, 2.6, Math.PI], [-7.1, 2.6, Math.PI]];
    for (const [u, v, yaw] of seats) this.person(MODELS.man, u % 2 === 0, this.X(u), this.Z(v), yaw, 'sit', 'mourner', true);
    this.mourners = this.people.slice(2).map((p) => p.model);
  }

  private tickRoom(t: number, dt: number) {
    const open = this.open();
    for (const p of this.people) {
      p.model.object.visible = open;
      if (!open) continue;
      p.model.update(dt);
      const o = p.model.object;
      if (p.kind === 'director') o.rotation.y = Math.PI + Math.sin(t * 0.5 + p.phase) * 0.2;
      else if (p.kind === 'florist') o.position.y = FY + Math.abs(Math.sin(t * 2.2 + p.phase)) * 0.02;
      else if (!p.seat) o.rotation.y += Math.sin(t * 0.3 + p.phase) > 0.98 ? 0.02 : 0;
    }
    if (!open) return;
    if (Math.hypot(this.game.player.position.x - CX, this.game.player.position.z - CZ) > 600) return;
    // gentle candle shimmer: wreaths sway almost imperceptibly, chairs stay put
    this.wreaths.instanceMatrix.needsUpdate = false;
  }

  private endArrange(payIt: boolean) {
    if (payIt && this.idx >= ARRANGE_COUNT) {
      const amount = Math.round(150 + (this.wLeft / ARRANGE_TIME) * 150);
      this.pay(amount, 'wreath shift'); this.arrangedDone += ARRANGE_COUNT;
      this.game.bus.emit('toast', { big: 'WREATHS ARRANGED', small: `${ARRANGE_COUNT} wreaths: +${amount} dollars` });
    } else if (payIt) {
      this.game.bus.emit('toast', { big: 'SHIFT OVER', small: `${this.idx} of ${ARRANGE_COUNT} wreaths arranged` });
    }
    this.mode = 'none'; this.hold = 0; this.hidePanel();
  }
  private updateArrange(dt: number) {
    this.wLeft -= dt;
    if (this.wLeft <= 0) { this.endArrange(true); return; }
    if (this.game.input.pressed('KeyA')) this.sel = (this.sel + PARTS.length - 1) % PARTS.length;
    if (this.game.input.pressed('KeyD')) this.sel = (this.sel + 1) % PARTS.length;
    if (this.game.input.down('KeyE')) {
      this.hold += dt;
      if (this.hold >= HOLD_GOAL) {
        this.hold = 0;
        if (this.sel === this.targets[this.idx]) {
          this.idx++;
          this.game.shake += 0.003;
          if (this.idx >= ARRANGE_COUNT) { this.endArrange(true); return; }
        } else {
          this.game.bus.emit('toast', { big: 'WRONG PICK!', small: `Wreath ${this.idx + 1} needed ${PARTS[this.targets[this.idx]]} — redo it` });
        }
      }
    } else this.hold = Math.max(0, this.hold - dt * 3);
    this.say(`Wreath ${Math.min(this.idx + 1, ARRANGE_COUNT)}/${ARRANGE_COUNT} — need: ${PARTS[this.targets[this.idx]]} · A/D: ${PARTS[this.sel]} · hold E ${Math.min(this.hold, HOLD_GOAL).toFixed(1)} s · ${Math.ceil(this.wLeft)} s`);
    this.pFill.style.width = `${(this.hold / HOLD_GOAL * 100).toFixed(1)}%`;
  }

  private endDrive(payIt: boolean) {
    if (payIt && this.idx >= this.stops.length) {
      const amount = Math.round(180 + (this.wLeft / DRIVE_TIME) * 170);
      this.pay(amount, 'hearse drive'); this.drivesDone += this.stops.length;
      this.game.bus.emit('toast', { big: 'HEARSE RUN COMPLETE', small: `${this.stops.length} stops: +${amount} dollars` });
    } else if (payIt) {
      this.game.bus.emit('toast', { big: 'RUN OVER', small: `${this.idx} of ${this.stops.length} stops visited` });
    }
    this.mode = 'none'; this.hold = 0; this.hidePanel();
  }
  private updateDrive(dt: number) {
    this.wLeft -= dt;
    if (this.wLeft <= 0) { this.endDrive(true); return; }
    const stop = this.stops[this.idx];
    const near = this.dist(stop.x, stop.z) < 3.0;
    if (near && this.game.input.down('KeyE')) {
      this.hold += dt;
      if (this.hold >= HOLD_GOAL_D) {
        this.hold = 0; this.idx++;
        this.game.shake += 0.003;
        if (this.idx >= this.stops.length) { this.endDrive(true); return; }
      }
    } else this.hold = Math.max(0, this.hold - dt * 3);
    this.say(near ? `Stop ${this.idx + 1}/${this.stops.length}: ${stop.label} — hold E ${Math.min(this.hold, HOLD_GOAL_D).toFixed(1)} s · ${Math.ceil(this.wLeft)} s`
      : `Stop ${this.idx + 1}/${this.stops.length}: ${stop.label} — go there · ${Math.ceil(this.wLeft)} s`);
    this.pFill.style.width = `${near ? (this.hold / HOLD_GOAL_D * 100) : 0}%`;
  }

  update(dt: number) {
    const p = this.game.player.position;
    this.signMat.emissiveIntensity = 0.5 + this.game.gfx.night * 0.5;
    if (Math.hypot(p.x - CX, p.z - CZ) < 150) this.game.frameBlips.push({ x: CX, z: CZ, color: '#8ad0d8' });
    if (this.mode === 'arrange') {
      if (Math.hypot(p.x - this.startX, p.z - this.startZ) > 7 || !this.open() || this.game.player.vehicle) { this.endArrange(false); this.hint.style.opacity = '0'; return; }
      this.updateArrange(dt); return;
    }
    if (this.mode === 'drive') {
      if (!this.open() || this.game.player.vehicle) { this.endDrive(false); this.hint.style.opacity = '0'; return; }
      this.updateDrive(dt); return;
    }
    if (Math.hypot(p.x - CX, p.z - CZ) > 600 || this.game.player.vehicle) { this.hint.style.opacity = '0'; return; }
    if (!this.open()) {
      this.hint.textContent = 'BAYLINE FUNERAL PARLOUR — CLOSED (09:00–22:00)';
      this.hint.style.opacity = Math.hypot(p.x - CX, p.z - CZ) < 60 ? '1' : '0';
      return;
    }
    const nearBench = this.dist(this.benchPos.x, this.benchPos.z + 1.4) < 2.8;
    const nearHearse = this.dist(this.hearsePos.x, this.hearsePos.z - 1.8) < 3.2;
    const nearLedger = this.dist(this.ledgerPos.x, this.ledgerPos.z + 1.4) < 2.8;
    this.hint.textContent = nearBench ? 'E — arranging shift: A/D ribbon, bloom, fern · hold E 2 s per wreath'
      : nearHearse ? 'E — hearse run: 4 stops, hold E 2 s at each'
      : nearLedger ? `E — pay respects · ${RESPECT_PRICE} dollars · +${RESPECT_HEAL} HP` : '';
    this.hint.style.opacity = this.hint.textContent ? '1' : '0';
    if (!this.game.input.pressed('KeyE')) return;
    if (nearBench) {
      this.mode = 'arrange'; this.wLeft = ARRANGE_TIME; this.idx = 0; this.sel = 0; this.hold = 0;
      for (let i = 0; i < ARRANGE_COUNT; i++) this.targets[i] = Math.floor(Math.random() * PARTS.length);
      this.startX = p.x; this.startZ = p.z; this.showPanel('ARRANGING SHIFT');
    } else if (nearHearse) {
      this.stops = [
        { x: this.X(-7.4), z: this.Z(-3.4), label: 'viewing room casket' },
        { x: this.X(5.4), z: this.Z(-1.1), label: 'flower hall wreaths' },
        { x: this.ledgerPos.x, z: this.ledgerPos.z, label: 'ledger desk' },
        { x: this.hearsePos.x, z: this.hearsePos.z, label: 'hearse bay' },
      ];
      this.mode = 'drive'; this.wLeft = DRIVE_TIME; this.idx = 0; this.hold = 0;
      this.showPanel('HEARSE RUN');
    } else if (nearLedger) {
      if (this.game.time < this.respectReady) this.game.bus.emit('toast', { big: 'LEDGER', small: 'The family still needs a moment…' });
      else if (this.game.player.cash < RESPECT_PRICE) this.game.bus.emit('toast', { big: 'LEDGER', small: `Paying respects is ${RESPECT_PRICE} dollars` });
      else { this.pay(-RESPECT_PRICE, 'pay respects'); this.heal(RESPECT_HEAL); this.respectReady = this.game.time + 30; this.game.bus.emit('toast', { big: 'RESPECTS PAID', small: `+${RESPECT_HEAL} HP — quiet words, heavy heart` }); }
    }
  }
}

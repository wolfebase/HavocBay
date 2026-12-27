/**
 * S145 — The Cloud Kitchen: 22 x 13 m walk-in ghost-restaurant kitchen at block
 * centre (287, -123), north door at (287, -131) facing -z. Room / INTERIORS
 * pattern (id 'cloudkitchen'). Pass counter with 8 order tickets, 3 assembly
 * stations, fridge bank, labelling bench, rider lockers, dispatch screen.
 * 2 chefs, 1 packer, 6 riders. DO: E at an assembly station for a 5-minute
 * packing shift (8 orders, A/D picks box / label / drink, hold E 2 s, wrong
 * item resets the order, 150-300 dollars); E at the labelling bench for a
 * 10 dollar label kit (+10 HP, +10% pack bonus 10 min); E at the pass for a
 * 5 dollar rider tip (+10 HP, 30 s cooldown). Open 11:00-23:00, steam lamps
 * and neon sign at night. Procedural only (no external assets).
 */
import * as THREE from 'three';
import { mats } from '../render/Mats';
import type { Game, System } from '../core/Game';
import { Room, doorMaterial, pane, glowPanel } from './Interiors';
import { DressKit, sharedDressMaterial } from './DressKit';
import { roomShell } from './RoomShell';
import { canvasTex } from './Materials';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = 287, CZ = -123;
const W = 22, D = 13, FY = 0.18, H = 3.6;
const HW = W / 2, HD = D / 2;
const TEAL = 0x1f8a8a, TEAL_D = 0x126161, ORANGE = 0xe8792a, CARD = 0xb08a58, CARD_D = 0x7a5e36;
const STEEL = 0x9aa4ac, STEEL_D = 0x5a646c, WHITE = 0xf2f0ea, CONC = 0xb4b8b0, CONC_D = 0x8e928a, RED = 0xb03a3a, GOLD = 0xd8a838;
const PASS_V = -2.2;
const STATIONS: { x: number; z: number; yaw: number }[] = [
  { x: CX - 8.6, z: CZ - 3.4, yaw: Math.PI / 2 },
  { x: CX - 8.6, z: CZ + 0.4, yaw: Math.PI / 2 },
  { x: CX - 8.6, z: CZ + 4.2, yaw: Math.PI / 2 },
];
const ITEMS = ['BOX', 'LABEL', 'DRINK'];

interface Person { model: CharacterModel; phase: number; role: 'chef' | 'packer' | 'rider'; }

export class RoomCloudKitchen implements System {
  private room!: Room;
  private hint: HTMLDivElement;
  private panel: HTMLDivElement;
  private pTitle: HTMLDivElement;
  private pBody: HTMLDivElement;
  private pFill: HTMLDivElement;
  private signMat!: THREE.MeshStandardMaterial;
  private kitMat: THREE.MeshStandardMaterial | null = null;
  private people: Person[] = [];
  private tickets!: THREE.InstancedMesh;
  private boxes!: THREE.InstancedMesh;
  private dummy = new THREE.Object3D();
  private col = new THREE.Color();
  private shift: { idx: number; left: number; hold: number; sel: number; target: number } | null = null;
  private labelBonusUntil = 0;
  private tipCooldownUntil = 0;
  private visible = false;
  private dimmed = false;

  constructor(private game: Game) {
    (game as any).cloudKitchen = this;
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#bdf3f3;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    this.panel = document.createElement('div');
    this.panel.style.cssText = 'position:fixed;left:50%;bottom:132px;transform:translateX(-50%);width:440px;background:rgba(10,28,30,.92);border:1px solid #1f8a8a;border-radius:10px;padding:12px 16px;color:#d8f4f4;font-family:Rajdhani,sans-serif;z-index:35;display:none;box-shadow:0 0 26px rgba(31,138,138,.4)';
    this.pTitle = document.createElement('div');
    this.pTitle.style.cssText = 'font-size:22px;font-weight:800;letter-spacing:2px;color:#7fe8e8;text-align:center';
    this.pBody = document.createElement('div');
    this.pBody.style.cssText = 'font-size:16px;text-align:center;margin-top:4px;min-height:22px';
    this.pFill = document.createElement('div');
    this.pFill.style.cssText = 'height:100%;width:100%;background:linear-gradient(90deg,#1f8a8a,#ffd76a)';
    const bar = document.createElement('div');
    bar.style.cssText = 'position:relative;height:14px;margin-top:10px;background:#16242a;border:1px solid #1f8a8a;border-radius:7px;overflow:hidden';
    bar.append(this.pFill);
    this.panel.append(this.pTitle, this.pBody, bar);
    (document.getElementById('ui') ?? document.body).appendChild(this.panel);
    this.build();
    this.buildPeople();
  }

  debug() {
    return {
      active: this.open(), visible: this.visible, x: CX, z: CZ,
      riders: this.people.filter((p) => p.role === 'rider').length,
      packing: this.shift ? `${this.shift.idx}/8` : '',
      item: this.shift ? ITEMS[this.shift.target] : '',
      labelBonus: this.game.time < this.labelBonusUntil,
      tod: +this.game.gfx.timeOfDay.toFixed(2),
    };
  }

  private X(u: number) { return CX + u; }
  private Z(v: number) { return CZ + v; }
  private open() { const h = this.game.gfx.timeOfDay; return h >= 11 && h < 23; }
  private dist(x: number, z: number) { const p = this.game.player.position; return Math.hypot(p.x - x, p.z - z); }
  private nearStation() { return STATIONS.some((s) => this.dist(s.x, s.z) < 3.4); }
  private nearBench() { return this.dist(this.X(7.8), this.Z(-4.2)) < 3.2; }
  private nearPass() { return this.dist(CX, this.Z(PASS_V)) < 3.4; }
  private heal(n: number) { this.game.player.health = Math.min((this.game.player as any).maxHealth ?? 100, this.game.player.health + n); }
  private pay(amount: number, reason: string) { this.game.bus.emit('cash', { amount, reason }); }

  private build() {
    const root = new THREE.Group(); root.name = 'cloudkitchen-root'; this.game.gfx.scene.add(root);
    const r = new Room('Cloudkitchen', this.game.world, root, 0xffe2b8);
    this.room = r;
    const k = r.kit;
    for (let i = 0; i < 22; i++) for (let j = 0; j < 13; j++) {
      k.box(this.X(-HW + 0.5 + i), FY, this.Z(-HD + 0.5 + j), 1, 0.02, 1, (i + j) % 2 ? CONC : CONC_D, 0, 0, 4);
    }
    k.box(CX, FY, this.Z(HD), W, H, 0.15, 0xd8d4c8);
    r.solid(CX, FY, this.Z(HD), HW, H / 2, 0.08);
    for (const s of [-1, 1]) { k.box(this.X(s * HW), FY, CZ, 0.15, H, D, 0xd8d4c8); r.solid(this.X(s * HW), FY, CZ, 0.08, H / 2, HD); }
    k.box(this.X(-7.2), FY, this.Z(-HD), 9.6, H, 0.15, 0xd8d4c8);
    k.box(this.X(7.2), FY, this.Z(-HD), 7.6, H, 0.15, 0xd8d4c8);
    k.box(this.X(1.1), FY + 2.5, this.Z(-HD), 4.2, H - 2.5, 0.15, 0xd8d4c8);
    r.solid(this.X(-7.2), FY, this.Z(-HD), 4.8, H / 2, 0.08);
    r.solid(this.X(7.2), FY, this.Z(-HD), 3.8, H / 2, 0.08);
    r.solid(this.X(1.1), FY + 2.5, this.Z(-HD), 2.1, (H - 2.5) / 2, 0.08);
    for (const s of [-1, 1]) {
      k.box(this.X(s * 5.0), FY + 1.1, this.Z(-HD), 2.4, 1.4, 0.15, 0xd8d4c8);
      pane(r.ext, this.X(s * 5.0), FY + 1.1, this.Z(-HD), 2.4, 1.4, 0.03, 'cloudkitchen-glass');
      r.window(this.X(s * 5.0), FY + 1.1, this.Z(-HD), 0, -1, 1.2);
      r.impostor(glowPanel(this.X(s * 5.0), FY + 1.1, this.Z(-HD - 0.25), 2.4, 1.4, 0.02, 0x9fe8e8, 'cloudkitchen-impostor'));
    }
    r.ceiling(CX - HW, CZ - HD, CX + HW, CZ + HD, FY + H, 0xf0f2ee, true);
    for (const u of [-8, -2.5, 3, 8.5]) for (const v of [-4, 0, 4]) r.panel(this.X(u), FY + H, this.Z(v), 1.6, 0.7, 4.6);

    // ---- pass counter (north-centre) with rail + steam lamps ----
    k.box(CX, FY, this.Z(PASS_V), 12, 1.05, 1.2, TEAL);
    k.box(CX, FY + 1.05, this.Z(PASS_V), 12.2, 0.06, 1.4, WHITE);
    for (let i = 0; i < 7; i++) { k.box(this.X(-5.4 + i * 1.8), FY + 1.15, this.Z(PASS_V + 0.5), 0.12, 0.35, 0.12, STEEL_D); k.box(this.X(-5.4 + i * 1.8), FY + 1.5, this.Z(PASS_V + 0.5), 0.3, 0.08, 0.3, ORANGE, 0, 0.7); }
    r.solid(CX, FY, this.Z(PASS_V), 6, 0.52, 0.6);
    r.lamp(CX - 4, FY + 2.6, this.Z(PASS_V), 4.5); r.lamp(CX + 4, FY + 2.6, this.Z(PASS_V), 4.5);
    r.look(CX, FY, this.Z(PASS_V + 1.6), Math.PI);
    // dispatch screen on the north wall (east of the door)
    k.box(this.X(8.2), FY + 2.2, this.Z(-HD + 0.1), 3.4, 1.5, 0.1, 0x101820);
    k.box(this.X(8.2), FY + 2.2, this.Z(-HD + 0.16), 3.1, 1.2, 0.03, 0x2fd8c8, 0, 1.0);
    r.look(this.X(8.2), FY, this.Z(-5.4), Math.PI);

    // ---- 3 assembly stations on the west wall ----
    STATIONS.forEach((s, si) => {
      k.box(s.x + 0.3, FY, s.z, 1.4, 0.9, 3.2, STEEL);
      k.box(s.x + 0.3, FY + 0.95, s.z, 1.5, 0.06, 3.4, WHITE);
      k.box(s.x + 0.3, FY + 1.15, s.z - 1.1, 0.5, 0.4, 0.5, ORANGE, 0, 0.4);
      k.box(s.x + 0.3, FY + 1.1, s.z + 1.1, 0.5, 0.3, 0.5, TEAL, 0, 0.4);
      k.prism(s.x + 0.3, FY, s.z, 0.3, 0.9, STEEL_D, 10);
      r.solid(s.x + 0.3, FY, s.z, 0.7, 0.45, 1.6);
      r.seat(s.x + 1.6, FY, s.z, -Math.PI / 2);
      r.look(s.x + 1.6, FY, s.z, -Math.PI / 2);
      if (si === 0) r.lamp(s.x + 1.2, FY + 2.5, s.z, 4.0);
    });

    // ---- fridge bank (east wall) ----
    for (let i = 0; i < 4; i++) {
      const z = this.Z(-4.4 + i * 2.7);
      k.box(this.X(10.4), FY, z, 1.1, 2.3, 2.3, STEEL);
      k.box(this.X(9.85), FY + 0.4, z, 0.08, 1.7, 2.0, 0xd8eef2, 0, 0.3);
      k.box(this.X(9.85), FY + 1.9, z, 0.08, 0.06, 2.0, ORANGE, 0, 0.8);
      r.solid(this.X(10.4), FY, z, 0.55, 1.15, 1.15);
    }

    // ---- labelling bench (north-east) ----
    const bench = { x: this.X(7.8), z: this.Z(-4.2) };
    k.box(bench.x, FY, bench.z, 3.6, 1.0, 1.2, CARD);
    k.box(bench.x, FY + 1.0, bench.z, 3.8, 0.05, 1.4, WHITE);
    k.box(bench.x - 1.2, FY + 1.1, bench.z, 0.5, 0.25, 0.4, ORANGE, 0, 0.5);
    k.box(bench.x + 1.2, FY + 1.1, bench.z, 0.4, 0.3, 0.3, RED, 0, 0.8);
    r.solid(bench.x, FY, bench.z, 1.8, 0.5, 0.6);
    r.lamp(bench.x, FY + 2.4, bench.z, 3.6);
    r.look(bench.x, FY, bench.z + 1.2, 0);

    // ---- rider locker wall (south wall) + pickup bay marker ----
    for (let i = 0; i < 6; i++) {
      const u = -7 + i * 2.3, x = this.X(u);
      k.box(x, FY + 0.45, this.Z(HD - 0.25), 1.7, 1.8, 0.3, i % 2 ? TEAL : TEAL_D);
      k.box(x, FY + 0.45, this.Z(HD - 0.45), 0.06, 0.8, 0.05, GOLD, 0, 1.0);
      r.solid(x, FY, this.Z(HD - 0.25), 0.85, 0.9, 0.15);
    }
    k.box(this.X(-6.5), FY + 0.02, this.Z(HD - 2.2), 4.4, 0.02, 1.2, ORANGE, 0, 0.5);
    r.look(this.X(-6.5), FY, this.Z(HD - 3.2), 0);

    // ---- instanced order tickets on the pass ----
    const tGeo = new THREE.BoxGeometry(0.55, 0.04, 0.4);
    const tMat = mats.std({ roughness: 0.7 });
    this.tickets = new THREE.InstancedMesh(tGeo, tMat, 8);
    for (let i = 0; i < 8; i++) {
      this.dummy.position.set(this.X(-5.0 + i * 1.45), FY + 1.12, this.Z(PASS_V + 0.3));
      this.dummy.rotation.set(0, (i % 2 ? 1 : -1) * 0.06, 0); this.dummy.scale.setScalar(1);
      this.dummy.updateMatrix();
      this.tickets.setMatrixAt(i, this.dummy.matrix);
      this.tickets.setColorAt(i, this.col.setHex(i % 3 ? WHITE : 0xffe9b8));
    }
    this.tickets.name = 'cloudkitchen-tickets'; this.tickets.instanceMatrix.needsUpdate = true;
    if (this.tickets.instanceColor) this.tickets.instanceColor.needsUpdate = true;
    r.group.add(this.tickets);

    // ---- instanced pack boxes on the assembly stations ----
    const bGeo = new THREE.BoxGeometry(0.7, 0.45, 0.55);
    const bMat = mats.std({ roughness: 0.85 });
    this.boxes = new THREE.InstancedMesh(bGeo, bMat, 8);
    for (let i = 0; i < 8; i++) {
      const s = STATIONS[i % 3];
      this.dummy.position.set(s.x + 0.3, FY + 1.22, s.z - 1.2 + Math.floor(i / 3) * 1.15);
      this.dummy.rotation.set(0, 0, 0); this.dummy.scale.setScalar(1);
      this.dummy.updateMatrix();
      this.boxes.setMatrixAt(i, this.dummy.matrix);
      this.boxes.setColorAt(i, this.col.setHex(i % 2 ? CARD : CARD_D));
    }
    this.boxes.name = 'cloudkitchen-boxes'; this.boxes.instanceMatrix.needsUpdate = true;
    if (this.boxes.instanceColor) this.boxes.instanceColor.needsUpdate = true;
    r.group.add(this.boxes);

    r.door('swing', CX, FY, this.Z(-HD), 0, -1, 2.4, 2.6, doorMaterial(), TEAL);
    r.tick = (t, dt) => this.tickRoom(t, dt);
    r.finish(new THREE.Vector3(CX - HW, FY, CZ - HD), new THREE.Vector3(CX + HW, FY + H, CZ + HD),
      { x: this.X(-8.2), y: FY, z: this.Z(-3.4), yaw: -Math.PI / 2 }, { x: CX, z: this.Z(-HD), nx: 0, nz: -1, dist: 35 });
    this.room.group.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh && !this.kitMat && m.name.startsWith('interior-Cloudkitchen@')) this.kitMat = m.material as THREE.MeshStandardMaterial;
    });
    const ex = new DressKit(256);
    ex.box(CX, FY + H, CZ, W + 0.3, 0.12, D + 0.3, 0x6a5a44);
    for (const s of [-1, 1]) { ex.box(this.X(s * (HW + 0.05)), FY + H + 0.12, CZ, 0.2, 0.45, D + 0.3, TEAL); ex.box(CX, FY + H + 0.12, this.Z(s * (HD + 0.05)), W + 0.3, 0.45, 0.2, TEAL); }
    roomShell(r, ex, 0xd8d4c8, false, 1);
    ex.flush(r.ext, 'cloudkitchen-shell', sharedDressMaterial(), 420, true);
    const signTex = canvasTex(760, 88, (g) => {
      g.fillStyle = '#126161'; g.fillRect(0, 0, 760, 88);
      g.font = 'bold 40px Rajdhani, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.shadowColor = '#2fd8c8'; g.shadowBlur = 14; g.fillStyle = '#d8f4f4'; g.fillText('CLOUD KITCHEN', 380, 46);
    });
    this.signMat = mats.unique({ map: signTex, emissive: 0xffffff, emissiveIntensity: 1.1, roughness: 0.4 }); this.signMat.emissiveMap = signTex;
    const sign = new THREE.Mesh(new THREE.PlaneGeometry(12, 1.39), this.signMat);
    sign.position.set(CX, FY + H + 0.6, this.Z(-HD) - 0.12); sign.name = 'cloudkitchen-sign';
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
    this.person(false, this.X(-7.8), this.Z(-3.4), -Math.PI / 2, 'chef');
    this.person(true, this.X(-7.8), this.Z(4.2), -Math.PI / 2, 'chef');
    this.person(true, this.X(-7.8), this.Z(0.4), -Math.PI / 2, 'packer');
    this.person(false, this.X(-5.5), this.Z(-4.8), Math.PI, 'rider');
    this.person(true, this.X(-3.6), this.Z(-4.8), Math.PI, 'rider');
    this.person(false, this.X(2.5), this.Z(4.8), 0, 'rider');
    this.person(true, this.X(5.5), this.Z(4.8), 0, 'rider');
    this.person(false, this.X(9.2), this.Z(-1.5), -Math.PI / 2, 'rider');
    this.person(true, this.X(9.2), this.Z(3.0), -Math.PI / 2, 'rider');
  }

  private tickRoom(t: number, dt: number) {
    const open = this.open();
    for (const p of this.people) {
      p.model.object.visible = open;
      if (!open) continue;
      p.model.update(dt);
      p.model.object.rotation.y += Math.sin(t * 0.5 + p.phase) * 0.002;
    }
    if (this.shift) {
      for (let i = 0; i < 8; i++) {
        const active = i === this.shift.idx;
        this.dummy.position.set(this.X(-5.0 + i * 1.45), FY + 1.12 + (active ? 0.06 + Math.sin(t * 6) * 0.02 : 0), this.Z(PASS_V + 0.3));
        this.dummy.rotation.set(0, (i % 2 ? 1 : -1) * 0.06, 0); this.dummy.scale.setScalar(active ? 1.18 : 1);
        this.dummy.updateMatrix();
        this.tickets.setMatrixAt(i, this.dummy.matrix);
        this.tickets.setColorAt(i, this.col.setHex(active ? GOLD : (i % 3 ? WHITE : 0xffe9b8)));
      }
      this.tickets.instanceMatrix.needsUpdate = true;
      if (this.tickets.instanceColor) this.tickets.instanceColor.needsUpdate = true;
    }
  }

  private nextOrder() {
    if (!this.shift) return;
    this.shift.target = Math.floor(Math.random() * 3);
    this.shift.sel = 0;
    this.shift.hold = 0;
  }

  private endShift(ok: boolean) {
    this.panel.style.display = 'none'; this.hint.style.opacity = '0'; this.shift = null;
    if (ok) {
      let pay = 150 + Math.floor(Math.random() * 151);
      if (this.game.time < this.labelBonusUntil) pay = Math.round(pay * 1.1);
      this.pay(pay, 'cloud kitchen packing shift');
      this.game.bus.emit('toast', { big: 'PACKING DONE', small: `8 orders packed - ${pay} dollars` });
    } else {
      this.game.bus.emit('toast', { big: 'SHIFT FAILED', small: 'The pass backed up - orders went cold' });
    }
  }

  update(dt: number) {
    const p = this.game.player.position;
    this.visible = this.room.group.visible;
    if (Math.hypot(p.x - CX, p.z - CZ) < 150) this.game.frameBlips.push({ x: CX, z: CZ, color: '#2fd8c8' });
    this.signMat.emissiveIntensity = 1.0 + this.game.gfx.night * 0.6;
    const dim = !this.open();
    if (dim !== this.dimmed) { this.dimmed = dim; if (this.kitMat) this.kitMat.color.setScalar(dim ? 0.3 : 1); }
    if (this.shift) {
      this.shift.left -= dt;
      if (this.shift.left <= 0) { this.endShift(false); return; }
      if (this.game.input.pressed('KeyA')) this.shift.sel = (this.shift.sel + 2) % 3;
      if (this.game.input.pressed('KeyD')) this.shift.sel = (this.shift.sel + 1) % 3;
      const near = this.nearStation();
      this.pTitle.textContent = 'PACKING SHIFT';
      this.pBody.textContent = `Order ${this.shift.idx + 1}/8 - need ${ITEMS[this.shift.target]} - you picked ${ITEMS[this.shift.sel]} - ${Math.ceil(this.shift.left)} s - ${near ? 'hold E' : 'go to a station'}`;
      this.panel.style.display = near ? 'block' : 'none';
      this.pFill.style.width = `${Math.min(100, this.shift.hold / 2 * 100)}%`;
      if (near && this.game.input.down('KeyE')) {
        this.shift.hold += dt;
        if (this.shift.hold >= 2) {
          if (this.shift.sel === this.shift.target) {
            this.shift.idx++;
            this.game.bus.emit('toast', { big: `ORDER ${this.shift.idx} PACKED`, small: this.shift.idx >= 8 ? 'Last order - back to the pass' : `Packed with ${ITEMS[this.shift.target]}` });
            if (this.shift.idx >= 8) { this.endShift(true); return; }
            this.nextOrder();
          } else {
            this.shift.hold = 0;
            this.game.bus.emit('toast', { big: 'WRONG ITEM', small: `That order needs ${ITEMS[this.shift.target]} - reset` });
          }
        }
      } else {
        this.shift.hold = Math.max(0, this.shift.hold - dt * 2);
        if (!near) { this.panel.style.display = 'none'; this.hint.textContent = `PACKING ${this.shift.idx + 1}/8 - ${Math.ceil(this.shift.left)} s - A/D item, hold E at a station`; this.hint.style.opacity = '1'; }
      }
      return;
    }
    if (Math.hypot(p.x - CX, p.z - CZ) > 600 || this.game.player.vehicle) { this.hint.style.opacity = '0'; return; }
    if (!this.open()) {
      this.hint.textContent = 'CLOUD KITCHEN - CLOSED (11:00-23:00)';
      this.hint.style.opacity = Math.hypot(p.x - CX, p.z - CZ) < 60 ? '1' : '0';
      return;
    }
    if (this.nearStation()) {
      if (this.game.input.pressed('KeyE')) {
        this.shift = { idx: 0, left: 300, hold: 0, sel: 0, target: 0 };
        this.nextOrder();
        this.game.bus.emit('toast', { big: 'PACKING SHIFT', small: '8 orders, A/D to pick box / label / drink, hold E for 2 s, 5 minutes' });
      }
      this.hint.textContent = 'E - Start packing shift (5 min, 8 orders)';
      this.hint.style.opacity = '1';
    } else if (this.nearBench()) {
      if (this.game.input.pressed('KeyE')) {
        if (this.game.player.cash < 10) {
          this.game.bus.emit('toast', { big: 'LABELLING BENCH', small: 'Label kit costs 10 dollars' });
        } else {
          this.pay(-10, 'label kit');
          this.labelBonusUntil = this.game.time + 600;
          this.heal(10);
          this.game.bus.emit('toast', { big: 'LABEL KIT', small: '10 dollars - +10 HP, +10% pack pay for 10 min' });
        }
      }
      this.hint.textContent = 'E - Label kit (10 dollars, +10 HP, +10% pack bonus)';
      this.hint.style.opacity = '1';
    } else if (this.nearPass()) {
      if (this.game.input.pressed('KeyE')) {
        if (this.game.time < this.tipCooldownUntil) {
          this.game.bus.emit('toast', { big: 'PASS', small: 'Riders just left - tip jar refills in a moment' });
        } else if (this.game.player.cash < 5) {
          this.game.bus.emit('toast', { big: 'PASS', small: 'Rider tip costs 5 dollars' });
        } else {
          this.pay(-5, 'rider tip');
          this.tipCooldownUntil = this.game.time + 30;
          this.heal(10);
          this.game.bus.emit('toast', { big: 'RIDER TIPPED', small: '5 dollars - +10 HP' });
        }
      }
      this.hint.textContent = 'E - Tip a rider (5 dollars, +10 HP)';
      this.hint.style.opacity = '1';
    } else {
      this.hint.style.opacity = '0';
    }
  }
}

/**
 * S398 - Board-Game Cafe: 20 x 12 m walk-in cafe at (125, -559),
 * south door on the south wall facing +z. Room / INTERIORS pattern (id
 * 'boardgames'), so InteriorLife opens the door and portal-culls the room.
 * Inside: 12 instanced tables, a shelf wall of 40 instanced game boxes, a
 * coffee counter, a house-table display with a dice tower, and 10 people.
 * DO: E at a table for a 5-dollar 8-round dice-and-cards match (win 50-150,
 * draw 25); E at the coffee counter for a 6-dollar coffee (+10 HP); E at the
 * house table for a 3-hit timing-bar dice run paying 50 dollars.
 * Open 10:00-23:00, warm lamps and neon at night. Procedural only.
 * debug() for the on-air test.
 * Written with a north door; turnRoom() turns it round, so player positions go through turned().
 */
import * as THREE from 'three';
import { mats } from '../render/Mats';
import type { Game, System } from '../core/Game';
import { dressPeople, type Crowd } from '../render/PeopleKit';
import { Room, doorMaterial, glowPanel } from './Interiors';
import { DressKit, sharedDressMaterial } from './DressKit';
import { roomShell } from './RoomShell';
import { turnRoom, turned } from './RoomTurn';
import { canvasTex } from './Materials';

const CX = 125, CZ = -559;
const W = 20, D = 12, FY = 0.18, H = 3.6;
const HW = W / 2, HD = D / 2;
const WOOD = 0x8a5a30, WOOD_D = 0x5c3a1e, CREAM = 0xf4e8d0;
const TEAL = 0x2a6a72, RED = 0xc02838, GOLD = 0xd8a838, GREEN = 0x2f8a5a;
const BOXCOL = [0xc02838, 0x2a6ab8, 0xf2b81e, 0x2f8a5a, 0x7a4ab8, 0xe06850, 0x2ab8b0, 0xe8e0cc];
const TABLE_SPOTS: [number, number][] = [
  [-7, -3.2], [-3.5, -3.2], [0, -3.2], [3.5, -3.2], [7, -3.2],
  [-7, 0.4], [-3.5, 0.4], [0, 0.4], [3.5, 0.4], [7, 0.4],
  [-5.2, 3.4], [5.2, 3.4],
];
type Mode = 'none' | 'match' | 'house';

export class RoomBoardGameCafe implements System {
  private room!: Room;
  private hint: HTMLDivElement;
  private panel: HTMLDivElement;
  private pTitle: HTMLDivElement;
  private pBody: HTMLDivElement;
  private pBar: HTMLDivElement;
  private pFill: HTMLDivElement;
  private signMat!: THREE.MeshStandardMaterial;
  private dice!: THREE.Mesh;
  private people!: THREE.InstancedMesh;
  private folk!: Crowd; // real people, see docs/COOKBOOK.md R25
  private tableMesh!: THREE.InstancedMesh;
  private boxMesh!: THREE.InstancedMesh;
  private pSpot: { x: number; z: number; yaw: number; phase: number; staff: boolean }[] = [];
  private counterPos = { x: CX + 6.6, z: CZ + 4.3 };
  private housePos = { x: CX, z: CZ - 3.6 };
  private mode: Mode = 'none';
  private modeT = 0;
  private sweep = 0;
  private sweepDir = 1;
  private hits = 0;
  private round = 0;
  private score = 0;
  private aiScore = 0;
  private cardPick = 0; // 0 = LOW, 1 = HIGH
  private rolled = false;
  private roll = 0;
  private cardTarget = 0;
  private matches = 0;
  private coffeeCdUntil = 0;
  private visible = false;
  private dummy = new THREE.Object3D();
  private col = new THREE.Color();

  constructor(private game: Game) {
    (game as any).boardgames = this;
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffe9b8;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    this.panel = document.createElement('div');
    this.panel.style.cssText = 'position:fixed;left:50%;bottom:132px;transform:translateX(-50%);width:480px;background:rgba(24,16,8,.95);border:1px solid #d8a838;border-radius:10px;padding:12px 16px;color:#ffe9b8;font-family:Rajdhani,sans-serif;z-index:35;display:none;box-shadow:0 0 26px rgba(216,168,56,.35)';
    this.pTitle = document.createElement('div');
    this.pTitle.style.cssText = 'font-size:22px;font-weight:800;letter-spacing:2px;color:#ffd978;text-align:center';
    this.pBody = document.createElement('div');
    this.pBody.style.cssText = 'font-size:17px;text-align:center;margin-top:6px;line-height:1.4;min-height:24px';
    this.pBar = document.createElement('div');
    this.pBar.style.cssText = 'position:relative;height:16px;margin-top:10px;border:1px solid #ffd978;border-radius:8px;overflow:hidden;background:linear-gradient(90deg,#3a2a0e 0 42%,#2ab05a 42% 58%,#3a2a0e 58% 100%)';
    this.pFill = document.createElement('div');
    this.pFill.style.cssText = 'height:100%;width:0%;background:rgba(255,255,255,.35);border-right:3px solid #fff';
    this.pBar.appendChild(this.pFill);
    this.panel.append(this.pTitle, this.pBody, this.pBar);
    (document.getElementById('ui') ?? document.body).appendChild(this.panel);
    this.build();
    turnRoom(this.room, CX, CZ);
  }

  debug() {
    return {
      active: this.open(), visible: this.visible, x: CX, z: CZ,
      players: this.pSpot.filter((s) => !s.staff).length,
      matches: this.matches, mode: this.mode,
      tables: this.tableMesh ? this.tableMesh.count : 12,
      boxes: this.boxMesh ? this.boxMesh.count : 40,
      score: this.score, tod: +this.game.gfx.timeOfDay.toFixed(2),
    };
  }

  private X(u: number) { return CX + u; }
  private Z(v: number) { return CZ + v; }
  private open() { const h = this.game.gfx.timeOfDay; return h >= 10 && h < 23; }
  private dist(x: number, z: number) { const p = turned(this.game.player.position, CX, CZ); return Math.hypot(p.x - x, p.z - z); }
  private heal(n: number) { this.game.player.health = Math.min((this.game.player as any).maxHealth ?? 100, this.game.player.health + n); }
  private pay(amount: number, reason: string) { this.game.bus.emit('cash', { amount, reason }); }

  private build() {
    const root = new THREE.Group(); root.name = 'boardgames-root'; this.game.gfx.scene.add(root);
    const r = new Room('Boardgames', this.game.world, root, 0xffd9a0);
    this.room = r;
    const k = r.kit;
    for (let i = 0; i < 22; i++) for (let j = 0; j < 13; j++)
      k.box(this.X(-HW + 0.45 + i * 0.9), FY, this.Z(-HD + 0.46 + j * 0.92), 0.9, 0.02, 0.92, (i + j) % 2 ? 0x6a4a28 : 0x7a5632, 0, 0, 4);
    k.box(CX, FY, this.Z(HD), W, H, 0.15, CREAM); r.solid(CX, FY, this.Z(HD), HW, H / 2, 0.08);
    for (const s of [-1, 1]) { k.box(this.X(s * HW), FY, CZ, 0.15, H, D, TEAL); r.solid(this.X(s * HW), FY, CZ, 0.08, H / 2, HD); }
    k.box(this.X(-8.4), FY, this.Z(-HD), 2.2, H, 0.15, CREAM);
    k.box(this.X(8.4), FY, this.Z(-HD), 2.2, H, 0.15, CREAM);
    k.box(CX, FY + 2.6, this.Z(-HD), 2.8, H - 2.6, 0.15, CREAM);
    r.solid(this.X(-8.4), FY, this.Z(-HD), 1.1, H / 2, 0.08);
    r.solid(this.X(8.4), FY, this.Z(-HD), 1.1, H / 2, 0.08);
    r.solid(CX, FY + 2.6, this.Z(-HD), 1.4, (H - 2.6) / 2, 0.08);
    r.impostor(glowPanel(CX, FY + 1.1, this.Z(-HD - 0.25), 2.8, 1.4, 0.02, 0xffd9a0, 'boardgames-impostor'));
    r.ceiling(CX - HW, CZ - HD, CX + HW, CZ + HD, FY + H, 0xf6ecd8, true);
    for (const u of [-6, -2, 2, 6]) for (const v of [-3.6, 3.6]) r.panel(this.X(u), FY + H, this.Z(v), 1.6, 0.7, 5);
    r.pendant(CX, FY + H, CZ, 0.7, GOLD, 4.5);
    this.buildShelves(r);
    this.buildTables(r);
    this.buildCounter(k, r);
    this.buildHouse(k, r);
    this.buildPeople(r);
    r.door('swing', CX, FY, this.Z(-HD), 0, -1, 2.8, 2.7, doorMaterial(), GOLD);
    r.tick = (t, dt) => this.tickRoom(t, dt);
    r.finish(new THREE.Vector3(CX - HW, FY, CZ - HD), new THREE.Vector3(CX + HW, FY + H, CZ + HD),
      { x: this.counterPos.x, y: FY, z: this.counterPos.z - 1.2, yaw: Math.PI }, { x: CX, z: this.Z(-HD), nx: 0, nz: -1, dist: 35 });
    const ex = new DressKit(256);
    ex.box(CX, FY + H, CZ, W + 0.3, 0.12, D + 0.3, 0x3a2a18);
    for (const s of [-1, 1]) { ex.box(this.X(s * (HW + 0.05)), FY + H + 0.12, CZ, 0.2, 0.45, D + 0.3, GOLD, 0, 1.2); ex.box(CX, FY + H + 0.12, this.Z(s * (HD + 0.05)), W + 0.3, 0.45, 0.2, GOLD, 0, 1.2); }
    roomShell(r, ex, 0xc98a4a, true, 1);
    ex.flush(r.ext, 'boardgames-shell', sharedDressMaterial(), 420, true);
    const signTex = canvasTex(720, 88, (g) => {
      g.fillStyle = '#1e1408'; g.fillRect(0, 0, 720, 88);
      g.font = 'bold 42px Rajdhani, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.shadowColor = '#ffd978'; g.shadowBlur = 16; g.fillStyle = '#fff2c8'; g.fillText('BOARD-GAME CAFE', 360, 46);
    });
    this.signMat = mats.unique({ map: signTex, emissive: 0xffffff, emissiveIntensity: 1.3, roughness: 0.4 }); this.signMat.emissiveMap = signTex;
    const sign = new THREE.Mesh(new THREE.PlaneGeometry(11, 1.34), this.signMat);
    sign.position.set(CX, FY + H + 0.6, this.Z(-HD) - 0.12); sign.name = 'boardgames-sign';
    sign.rotation.y = Math.PI; r.ext.add(sign);
  }

  private buildShelves(r: Room) {
    const k = r.kit;
    for (const s of [-1, 1]) {
      k.box(this.X(s * (HW - 0.2)), FY + 1.5, CZ, 0.3, 3.0, D - 1, WOOD_D);
      for (let shelf = 0; shelf < 3; shelf++)
        k.box(this.X(s * (HW - 0.2)), FY + 0.6 + shelf * 0.95, CZ, 0.34, 0.05, D - 1, WOOD);
    }
    const geo = new THREE.BoxGeometry(0.32, 0.42, 0.5);
    const mesh = new THREE.InstancedMesh(geo, mats.std({ color: 0xffffff, roughness: 0.8 }), 40);
    let ci = 0;
    for (const s of [-1, 1]) for (let shelf = 0; shelf < 3; shelf++) for (let i = 0; i < 7; i++) {
      if (ci >= 40) break;
      this.dummy.position.set(this.X(s * (HW - 0.2)), FY + 0.86 + shelf * 0.95, this.Z(-4.6 + i * 1.45));
      this.dummy.rotation.set(0, 0, 0); this.dummy.scale.setScalar(1); this.dummy.updateMatrix();
      mesh.setMatrixAt(ci, this.dummy.matrix);
      mesh.setColorAt(ci, this.col.setHex(BOXCOL[ci % BOXCOL.length]));
      ci++;
    }
    mesh.name = 'boardgames-boxes'; mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    r.group.add(mesh); this.boxMesh = mesh;
    r.solid(this.X(-(HW - 0.2)), FY, CZ, 0.17, 1.5, HD - 0.5);
    r.solid(this.X(HW - 0.2), FY, CZ, 0.17, 1.5, HD - 0.5);
    r.look(this.X(-(HW - 1.4)), FY, CZ, Math.PI / 2);
    r.look(this.X(HW - 1.4), FY, CZ, -Math.PI / 2);
  }

  private buildTables(r: Room) {
    const top = new THREE.BoxGeometry(1.3, 0.06, 0.9); top.translate(0, 0.74, 0);
    const leg = new THREE.BoxGeometry(0.08, 0.74, 0.08); leg.translate(0, 0.37, 0);
    const seat = new THREE.BoxGeometry(0.42, 0.08, 0.42); seat.translate(0, 0.45, 0);
    const mesh = new THREE.InstancedMesh(mergeGeo([top, leg]), mats.std({ vertexColors: true, roughness: 0.7 }), TABLE_SPOTS.length);
    mesh.name = 'boardgames-tables';
    TABLE_SPOTS.forEach((s, i) => {
      this.dummy.position.set(this.X(s[0]), FY, this.Z(s[1]));
      this.dummy.rotation.set(0, 0, 0); this.dummy.scale.setScalar(1); this.dummy.updateMatrix();
      mesh.setMatrixAt(i, this.dummy.matrix);
      mesh.setColorAt(i, this.col.setHex(i % 3 === 0 ? TEAL : i % 3 === 1 ? RED : WOOD));
    });
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    r.group.add(mesh); this.tableMesh = mesh;
    // one chair per table on the south side (merged into the kit as lumps)
    for (const s of TABLE_SPOTS) {
      r.kit.lump(this.X(s[0]), FY + 0.45, this.Z(s[1] + 0.85), 0.24, 0.05, 0.24, GREEN);
      r.kit.lump(this.X(s[0]), FY + 0.45, this.Z(s[1] - 0.85), 0.24, 0.05, 0.24, GREEN);
      r.seat(this.X(s[0]), FY, this.Z(s[1] + 0.85), Math.PI);
    }
  }

  private buildCounter(k: DressKit, r: Room) {
    const c = this.counterPos;
    k.box(c.x, FY, c.z, 3.6, 1.05, 1.1, WOOD_D);
    k.box(c.x, FY + 1.05, c.z, 3.7, 0.05, 1.2, CREAM);
    for (let i = 0; i < 4; i++) {
      k.lump(c.x - 1.35 + i * 0.9, FY + 1.2, c.z, 0.18, 0.14, 0.14, i % 2 ? RED : TEAL, 0, 0.4);
      k.lump(c.x - 1.35 + i * 0.9, FY + 1.28, c.z, 0.1, 0.05, 0.1, 0xffffff, 0, 0.3);
    }
    k.box(c.x, FY + 2.1, c.z - 0.6, 2.6, 0.06, 0.06, GOLD, 0, 1.2); // menu rail
    r.solid(c.x, FY, c.z, 1.8, 0.52, 0.55);
    r.lamp(c.x, FY + 2.1, c.z, 3.2);
    r.look(c.x, FY, c.z + 1.2, Math.PI);
  }

  private buildHouse(k: DressKit, r: Room) {
    const h = this.housePos;
    k.box(h.x, FY, h.z, 3.2, 0.08, 2.2, GREEN);
    k.box(h.x, FY, h.z - 0.9, 3.2, 0.9, 0.1, WOOD_D);
    k.box(h.x, FY, h.z + 0.9, 3.2, 0.9, 0.1, WOOD_D);
    k.box(h.x, FY, h.z - 0.9, 0.1, 0.9, 2.2, WOOD_D);
    k.box(h.x, FY, h.z + 0.9, 0.1, 0.9, 2.2, WOOD_D);
    // dice tower: open box tapering to a cup, in the centre of the house table
    k.prism(h.x, FY + 1.1, h.z, 0.42, 0.7, TEAL, 6, 0.3);
    k.lump(h.x, FY + 0.95, h.z, 0.2, 0.08, 0.2, GOLD, 0, 1.4);
    // two display dice on the table
    this.dice = new THREE.Mesh(new THREE.BoxGeometry(0.3, 0.3, 0.3),
      mats.std({ color: 0xf8f4e8, roughness: 0.35, metalness: 0.1 }));
    this.dice.position.set(h.x + 0.9, FY + 0.95, h.z + 0.4); this.dice.name = 'boardgames-die';
    r.group.add(this.dice);
    r.solid(h.x, FY, h.z, 1.6, 0.4, 1.1);
    r.lamp(h.x, FY + 2.2, h.z, 3.4);
    r.look(h.x, FY, h.z + 1.6, Math.PI);
  }

  private buildPeople(r: Room) {
    const spots: [number, number, number, boolean][] = [
      [6.6, 3.4, 0, true], [0, -2.2, Math.PI, true], // at the counter, at the house table
      // four games, two players each, face to face (the spot is where their feet are: chair 0.25 m behind)
      [-7, -2.6, Math.PI, false], [-7, -3.8, 0, false], [3.5, -2.6, Math.PI, false], [3.5, -3.8, 0, false],
      [-3.5, 1.0, Math.PI, false], [-3.5, -0.2, 0, false], [7, 1.0, Math.PI, false], [7, -0.2, 0, false],
    ];
    const body = new THREE.CylinderGeometry(0.22, 0.3, 1.35, 8);
    const head = new THREE.SphereGeometry(0.17, 10, 8); head.translate(0, 0.9, 0);
    const mesh = new THREE.InstancedMesh(mergeGeo([body, head]), mats.std({ vertexColors: true, roughness: 0.7 }), spots.length);
    mesh.name = 'boardgames-people';
    const cols = [0x2a6a72, 0xd8a838, 0xc02838, 0x3a6ab8, 0x6b4a2a, 0x2f8a6b, 0xb85a2a, 0x8a4a72, 0xe8e0cc, 0x2a6a72];
    spots.forEach((s, i) => {
      this.pSpot.push({ x: this.X(s[0]), z: this.Z(s[1]), yaw: s[2], phase: i * 1.3, staff: s[3] });
      mesh.setColorAt(i, this.col.setHex(cols[i % cols.length]));
    });
    r.group.add(mesh); this.people = mesh;
    this.folk = dressPeople(mesh, 'casual', { trial: true, owner: r.group, act: (i) => i < 1 ? 'talk' : i < 2 ? 'work' : i % 3 ? 'sitTalk' : 'sit', look: (i) => i < 2 ? { top: 0xf4f0e6, jacket: 0x2a6a72, dress: false } : { dress: false } });
  }

  private tickRoom(t: number, dt: number) {
    if (this.dice) { this.dice.rotation.y += dt * 0.6; this.dice.position.y = FY + 0.95 + Math.sin(t * 2.2) * 0.03; }
    const near = Math.hypot(this.game.player.position.x - CX, this.game.player.position.z - CZ) < 600;
    if (!this.open() || !near) { if (this.people) this.people.visible = false; return; }
    if (!this.people) return;
    this.people.visible = true;
    const real = this.folk.ready, sway = real ? 0 : 1;
    for (let i = 0; i < this.pSpot.length; i++) {
      const s = this.pSpot[i];
      const bob = s.staff ? Math.abs(Math.sin(t * 2.4 + s.phase)) * 0.05 : Math.sin(t * 0.9 + s.phase) * 0.02;
      this.dummy.position.set(s.x, FY + (real ? s.staff ? 0 : -0.04 : bob), s.z);
      this.dummy.rotation.set(0, s.yaw + Math.sin(t * (s.staff ? 1.6 : 0.5) + s.phase) * 0.22 * sway, Math.sin(t * 2.2 + s.phase) * 0.04);
      this.dummy.scale.setScalar(1); this.dummy.updateMatrix();
      this.people.setMatrixAt(i, this.dummy.matrix);
    }
    this.people.instanceMatrix.needsUpdate = true;
  }

  private show(title: string, body: string, bar: boolean) {
    this.pTitle.textContent = title; this.pBody.textContent = body;
    this.pBar.style.display = bar ? '' : 'none';
    this.panel.style.display = 'block';
  }
  private endMode() { this.mode = 'none'; this.panel.style.display = 'none'; this.hits = 0; this.rolled = false; }
  private inGreen() { return this.sweep >= 0.42 && this.sweep <= 0.58; }

  private startMatch() {
    if (this.game.player.cash < 5) { this.game.bus.emit('toast', { big: 'TABLE', small: 'A match is 5 dollars' }); return; }
    this.pay(-5, 'board-game match');
    this.mode = 'match'; this.round = 0; this.score = 0; this.aiScore = 0; this.rolled = false; this.matches++;
    this.nextRound();
  }
  private nextRound() {
    this.rolled = false; this.cardPick = 0;
    this.cardTarget = 3 + Math.floor(Math.random() * 10);
    this.show('BOARD-GAME MATCH', `Round ${this.round + 1}/8. Press E to roll the dice, then A/D: LOW or HIGH vs ${this.cardTarget}. You ${this.score} - ${this.aiScore} rivals.`, false);
  }
  private scoreRound() {
    const aiRoll = 2 + Math.floor(Math.random() * 11);
    const high = this.cardTarget > 5;
    const cardOk = high ? this.cardPick === 1 : this.cardPick === 0;
    const gain = this.roll + (cardOk ? 6 : 0);
    this.score += gain; this.aiScore += aiRoll;
    this.round++;
    if (this.round >= 8) {
      if (this.score > this.aiScore) {
        const payAmt = 50 + Math.floor(Math.random() * 101);
        this.pay(payAmt, 'board-game match won'); this.game.bus.emit('toast', { big: 'TABLE WIN', small: `${this.score} - ${this.aiScore}. ${payAmt} dollars` });
      } else if (this.score === this.aiScore) {
        this.pay(25, 'board-game draw'); this.game.bus.emit('toast', { big: 'DRAW', small: `${this.score} - ${this.aiScore}. 25 dollars` });
      } else this.game.bus.emit('toast', { big: 'TABLE LOSS', small: `${this.score} - ${this.aiScore}. The rivals keep the pot.` });
      this.endMode(); return;
    }
    this.nextRound();
  }
  private startHouse() {
    this.mode = 'house'; this.hits = 0; this.sweep = 0; this.sweepDir = 1;
    this.show('HOUSE TABLE', 'Press E in the green zone 3 times to roll the house dice. 3 good rolls pay 50 dollars.', true);
  }

  private updateMode(dt: number) {
    const inp = this.game.input;
    if (this.mode === 'match') {
      if (!this.rolled) {
        if (inp.pressed('KeyE')) {
          this.roll = 1 + Math.floor(Math.random() * 6);
          this.show('BOARD-GAME MATCH', `Rolled ${this.roll}! A/D pick LOW or HIGH vs ${this.cardTarget}, then E to play the card. You ${this.score} - ${this.aiScore} rivals.`, false);
          this.rolled = true;
        }
      } else {
        if (inp.pressed('KeyA')) { this.cardPick = 0; this.show('BOARD-GAME MATCH', `Pick: LOW vs ${this.cardTarget}. E to play.`, false); }
        else if (inp.pressed('KeyD')) { this.cardPick = 1; this.show('BOARD-GAME MATCH', `Pick: HIGH vs ${this.cardTarget}. E to play.`, false); }
        else if (inp.pressed('KeyE')) this.scoreRound();
      }
      return;
    }
    this.sweep += this.sweepDir * dt * 1.1;
    if (this.sweep > 1) { this.sweep = 1; this.sweepDir = -1; } else if (this.sweep < 0) { this.sweep = 0; this.sweepDir = 1; }
    this.pFill.style.width = `${(this.sweep * 100).toFixed(1)}%`;
    if (inp.pressed('KeyE')) {
      if (this.inGreen()) {
        this.hits++;
        if (this.hits >= 3) { this.pay(50, 'house table'); this.game.bus.emit('toast', { big: 'HOUSE DICE', small: 'Three good rolls - 50 dollars' }); this.endMode(); return; }
        this.pBody.textContent = `${this.hits}/3 good rolls - keep the marker in the green.`;
      } else this.pBody.textContent = `Miss - ${this.hits}/3. Wait for the green zone.`;
    }
  }

  update(dt: number) {
    this.visible = this.room.group.visible;
    const dc = Math.hypot(this.game.player.position.x - CX, this.game.player.position.z - CZ);
    if (dc < 150) this.game.frameBlips.push({ x: CX, z: CZ, color: '#ffd978' });
    if (this.signMat) this.signMat.emissiveIntensity = 1.2 + this.game.gfx.night * 0.5;
    if (this.mode !== 'none') { this.updateMode(dt); return; }
    if (this.game.player.vehicle || dc > 600) { this.hint.style.opacity = '0'; return; }
    if (!this.open()) {
      this.hint.textContent = 'BOARD-GAME CAFE - CLOSED (10:00-23:00)';
      this.hint.style.opacity = dc < 60 ? '1' : '0';
      return;
    }
    const nearCounter = this.dist(this.counterPos.x, this.counterPos.z) < 2.6;
    const nearHouse = this.dist(this.housePos.x, this.housePos.z) < 2.6;
    const nearTable = TABLE_SPOTS.some((s) => this.dist(this.X(s[0]), this.Z(s[1])) < 2.2);
    if (nearCounter) {
      this.hint.textContent = this.game.time < this.coffeeCdUntil ? 'COFFEE - the barista is brewing one' : 'E - Coffee, 6 dollars (+10 HP)';
      this.hint.style.opacity = '1';
      if (this.game.input.pressed('KeyE') && this.game.time >= this.coffeeCdUntil) {
        if (this.game.player.cash < 6) this.game.bus.emit('toast', { big: 'COFFEE', small: 'A coffee is 6 dollars' });
        else { this.pay(-6, 'coffee'); this.heal(10); this.coffeeCdUntil = this.game.time + 30; this.game.bus.emit('toast', { big: 'COFFEE', small: 'Fresh and hot. +10 HP' }); }
      }
    } else if (nearHouse) {
      this.hint.textContent = 'E - House table dice run (3 hits, 50 dollars)';
      this.hint.style.opacity = '1';
      if (this.game.input.pressed('KeyE')) this.startHouse();
    } else if (nearTable) {
      this.hint.textContent = 'E - 4-player match, 5 dollars (win 50-150, draw 25)';
      this.hint.style.opacity = '1';
      if (this.game.input.pressed('KeyE')) this.startMatch();
    } else this.hint.style.opacity = '0';
    void dt;
  }
}

function mergeGeo(parts: THREE.BufferGeometry[]): THREE.BufferGeometry {
  const geo = new THREE.BufferGeometry();
  const pos: number[] = [], col: number[] = [];
  const c = new THREE.Color(0xffffff);
  for (const g of parts) {
    const gg = g.index ? g.toNonIndexed() : g;
    const p = gg.getAttribute('position');
    for (let i = 0; i < p.count; i++) { pos.push(p.getX(i), p.getY(i), p.getZ(i)); col.push(c.r, c.g, c.b); }
  }
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  geo.computeVertexNormals();
  return geo;
}

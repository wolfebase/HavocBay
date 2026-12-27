/**
 * S163 — The Havoc Bay Newsroom and Print Works: a 22 x 13 m walk-in newsroom
 * at block centre (-205, -41), north door at (-205, -49) facing -z. Room /
 * INTERIORS pattern (id 'newsroom'), so InteriorLife opens the door and
 * portal-culls the room. Inside: 4 typewriter desks, a 3 m rotary print
 * press, an editor's desk, a proof-reading table, a scrolling wire-ticker
 * wall and a bundle rack of newspapers; 1 editor, 3 reporters and 6 readers.
 * DO: E at a typewriter desk for a 5-minute front-page shift (pick the right
 * headline for 6 stories, hold E 2 s, wrong headline resets the hold) paying
 * 150-300 dollars; E at the print press for a 90 s print run (3 green-zone
 * hits pay 50 dollars); E at the bundle rack for a 5 dollar paper (+10 HP).
 * Open 06:00-23:00, press lamps glow at night. Procedural only. debug() for
 * the on-air test.
 */
import * as THREE from 'three';
import { mats } from '../render/Mats';
import type { Game, System } from '../core/Game';
import { Room, doorMaterial, glowPanel } from './Interiors';
import { DressKit, sharedDressMaterial } from './DressKit';
import { dressPeople, type Crowd } from '../render/PeopleKit';
import { roomShell } from './RoomShell';
import { canvasTex } from './Materials';

const CX = -205, CZ = -41;
const W = 22, D = 13, FY = 0.18, H = 3.8;
const HW = W / 2, HD = D / 2;
const WOOD = 0x8a5c30, WOOD_D = 0x5c3c1e, PAPER = 0xece4cc, PAPER_D = 0xd4c8a6;
const STEEL = 0xb8bcc0, STEEL_D = 0x4c545c, BRASS = 0xd8a838, RED = 0xb02828;
const INK = 0x22201c, TEAL = 0x2a6a72, CREAM = 0xf2e6c8;
const HEADLINES: { topic: string; lines: string[] }[] = [
  { topic: 'the pier parade', lines: ['PIER PARADE ROCKS THE BAY', 'KRAKEN FLOAT STUNS THE CROWD', 'PARADE CANCELLED BY GULLS'] },
  { topic: 'the downtown blackout', lines: ['CITY GOES DARK, LANTERNS LIGHT UP', 'BLACKOUT BLAMED ON A SQUIRREL', 'POWER RETURNS WITH A POP'] },
  { topic: 'the bay squid', lines: ['45 M STRANGER SURFACES OFF BEACH', 'SQUID SEEN WAVING AT PIER', 'LOCAL SAYS SQUID IS POLITE'] },
  { topic: 'the ferry strike', lines: ['FERRIES SAIL ON, FARE RISES', 'CAPTAINS DEMAND BETTER SCONES', 'PIER QUEUE REACHES THE LIGHTHOUSE'] },
  { topic: 'the marathon', lines: ['RUNNERS FINISH IN SAND AND GLORY', 'LAST RUNNER WINS A BANANA', 'MARATHON ROUTE NOW A SAND TRAP'] },
  { topic: 'the volcano', lines: ['CRATER GLOWS, GUIDES UNBOTHERED', 'ASH VENTS FIRE ON SCHEDULE', 'OBSIDIANS FETCH TOP DOLLARS'] },
];
const TICKER = 'HAVOC BAY GAZETTE  *  PIER PARADE 12:00  *  FERRIES SAILING  *  BLACKOUT FIXED  *  SQUID SIGHTED  *  MARATHON 07:00  *  VOLCANO ASH VENTS ON SCHEDULE  *  ';

type Mode = 'none' | 'front' | 'print';

export class RoomNewsroom implements System {
  private room!: Room;
  private hint: HTMLDivElement;
  private panel: HTMLDivElement;
  private pTitle: HTMLDivElement;
  private pBody: HTMLDivElement;
  private pBar: HTMLDivElement;
  private pFill: HTMLDivElement;
  private signMat!: THREE.MeshStandardMaterial;
  private tickerTex!: THREE.CanvasTexture;
  private drums: THREE.Mesh[] = [];
  private pressLampMat!: THREE.MeshStandardMaterial;
  private people!: THREE.InstancedMesh;
  private folk: Crowd | null = null; // real people, see docs/COOKBOOK.md R25
  private pSpot: { x: number; z: number; yaw: number; phase: number; staff: boolean; reporter: boolean }[] = [];
  private deskPos: { x: number; z: number }[] = [];
  private pressPos = { x: CX + 7.5, z: CZ - 1 };
  private rackPos = { x: CX - 9.4, z: CZ - 3.8 };
  private mode: Mode = 'none';
  private modeT = 0;
  private sweep = 0;
  private sweepDir = 1;
  private story = 0;
  private pick = 0;
  private hold = 0;
  private hits = 0;
  private seq: number[] = [];
  private filed = 0;
  private paperCdUntil = 0;
  private visible = false;
  private dummy = new THREE.Object3D();
  private col = new THREE.Color();

  constructor(private game: Game) {
    (game as any).newsroom = this;
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffe9b8;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    this.panel = document.createElement('div');
    this.panel.style.cssText = 'position:fixed;left:50%;bottom:132px;transform:translateX(-50%);width:520px;background:rgba(36,22,8,.95);border:1px solid #d8a838;border-radius:10px;padding:12px 16px;color:#ffe9b8;font-family:Rajdhani,sans-serif;z-index:35;display:none;box-shadow:0 0 26px rgba(216,168,56,.35)';
    this.pTitle = document.createElement('div');
    this.pTitle.style.cssText = 'font-size:22px;font-weight:800;letter-spacing:2px;color:#ffd76a;text-align:center';
    this.pBody = document.createElement('div');
    this.pBody.style.cssText = 'font-size:17px;text-align:center;margin-top:6px;line-height:1.45;min-height:48px;white-space:pre-line';
    this.pBar = document.createElement('div');
    this.pBar.style.cssText = 'position:relative;height:16px;margin-top:10px;border:1px solid #d8a838;border-radius:8px;overflow:hidden;background:linear-gradient(90deg,#3a2a10 0 42%,#2ab05a 42% 58%,#3a2a10 58% 100%)';
    this.pFill = document.createElement('div');
    this.pFill.style.cssText = 'height:100%;width:0%;background:rgba(255,255,255,.35);border-right:3px solid #fff';
    this.pBar.appendChild(this.pFill);
    this.panel.append(this.pTitle, this.pBody, this.pBar);
    (document.getElementById('ui') ?? document.body).appendChild(this.panel);
    this.build();
  }

  debug() {
    return { active: this.open(), visible: this.visible, x: CX, z: CZ, reporters: 3, filed: this.filed, mode: this.mode, stories: this.story, tod: +this.game.gfx.timeOfDay.toFixed(2) };
  }

  private X(u: number) { return CX + u; }
  private Z(v: number) { return CZ + v; }
  private open() { const h = this.game.gfx.timeOfDay; return h >= 6 && h < 23; }
  private dist(x: number, z: number) { const p = this.game.player.position; return Math.hypot(p.x - x, p.z - z); }
  private heal(n: number) { this.game.player.health = Math.min((this.game.player as any).maxHealth ?? 100, this.game.player.health + n); }
  private pay(amount: number, reason: string) { this.game.bus.emit('cash', { amount, reason }); }

  private build() {
    const root = new THREE.Group(); root.name = 'newsroom-root'; this.game.gfx.scene.add(root);
    const r = new Room('Newsroom', this.game.world, root, 0xffd9a0);
    this.room = r;
    const k = r.kit;
    for (let i = 0; i < 24; i++) for (let j = 0; j < 14; j++)
      k.box(this.X(-HW + 0.45 + i * 0.9), FY, this.Z(-HD + 0.46 + j * 0.92), 0.9, 0.02, 0.92, (i + j) % 2 ? PAPER : PAPER_D, 0, 0, 4);
    k.box(CX, FY + 0.02, CZ, 2.2, 0.02, D - 1, TEAL, 0, 0, 4);
    k.box(CX, FY, this.Z(HD), W, H, 0.15, CREAM);
    r.solid(CX, FY, this.Z(HD), HW, H / 2, 0.08);
    for (const s of [-1, 1]) { k.box(this.X(s * HW), FY, CZ, 0.15, H, D, CREAM); r.solid(this.X(s * HW), FY, CZ, 0.08, H / 2, HD); }
    k.box(this.X(-6.4), FY, this.Z(-HD), 7.2, H, 0.15, CREAM);
    k.box(this.X(6.4), FY, this.Z(-HD), 7.2, H, 0.15, CREAM);
    k.box(CX, FY + 2.7, this.Z(-HD), 2.6, H - 2.7, 0.15, CREAM);
    r.solid(this.X(-6.4), FY, this.Z(-HD), 3.6, H / 2, 0.08);
    r.solid(this.X(6.4), FY, this.Z(-HD), 3.6, H / 2, 0.08);
    r.solid(CX, FY + 2.7, this.Z(-HD), 1.3, (H - 2.7) / 2, 0.08);
    r.impostor(glowPanel(CX, FY + 1.1, this.Z(-HD - 0.25), 2.6, 1.4, 0.02, 0xffd9a0, 'newsroom-impostor'));
    r.ceiling(CX - HW, CZ - HD, CX + HW, CZ + HD, FY + H, 0xf6ecd8, true);
    for (const u of [-7, -2.5, 2.5, 7]) for (const v of [-3.6, 3.6]) r.panel(this.X(u), FY + H, this.Z(v), 1.6, 0.7, 5);
    r.pendant(CX, FY + H, CZ, 0.7, WOOD_D, 4.5);
    this.buildDesks(k, r);
    this.buildPress(k, r);
    this.buildEditor(k, r);
    this.buildTickerAndRack(k, r);
    this.buildPeople(r);
    r.door('swing', CX, FY, this.Z(-HD), 0, -1, 2.6, 2.7, doorMaterial(), BRASS);
    r.tick = (t, dt) => this.tickRoom(t, dt);
    r.finish(new THREE.Vector3(CX - HW, FY, CZ - HD), new THREE.Vector3(CX + HW, FY + H, CZ + HD),
      { x: this.X(5), y: FY, z: this.Z(4.2) + 1.2, yaw: Math.PI }, { x: CX, z: this.Z(-HD), nx: 0, nz: -1, dist: 35 });
    const ex = new DressKit(256);
    ex.box(CX, FY + H, CZ, W + 0.3, 0.12, D + 0.3, 0x5a4228);
    for (const s of [-1, 1]) { ex.box(this.X(s * (HW + 0.05)), FY + H + 0.12, CZ, 0.2, 0.45, D + 0.3, RED, 0, 1.2); ex.box(CX, FY + H + 0.12, this.Z(s * (HD + 0.05)), W + 0.3, 0.45, 0.2, RED, 0, 1.2); }
    roomShell(r, ex, 0xf2e6c8, false, 3);
    ex.flush(r.ext, 'newsroom-shell', sharedDressMaterial(), 420, true);
    const signTex = canvasTex(760, 88, (g) => {
      g.fillStyle = '#1c0f04'; g.fillRect(0, 0, 760, 88);
      g.font = 'bold 42px Rajdhani, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.shadowColor = '#ffd76a'; g.shadowBlur = 16; g.fillStyle = '#ffe9a8'; g.fillText('THE HAVOC BAY GAZETTE', 380, 46);
    });
    this.signMat = mats.unique({ map: signTex, emissive: 0xffffff, emissiveIntensity: 1.3, roughness: 0.4 }); this.signMat.emissiveMap = signTex;
    const sign = new THREE.Mesh(new THREE.PlaneGeometry(13, 1.5), this.signMat);
    sign.position.set(CX, FY + H + 0.6, this.Z(-HD) - 0.12); sign.name = 'newsroom-sign';
    sign.rotation.y = Math.PI; r.ext.add(sign);
  }

  private buildDesks(k: DressKit, r: Room) {
    const top = new THREE.BoxGeometry(1.9, 0.06, 0.9).translate(0, 0.78, 0);
    const legL = new THREE.BoxGeometry(0.08, 0.78, 0.8).translate(-0.85, 0.39, 0);
    const legR = new THREE.BoxGeometry(0.08, 0.78, 0.8).translate(0.85, 0.39, 0);
    const machine = new THREE.BoxGeometry(0.55, 0.34, 0.4).translate(0, 0.97, -0.12);
    const paper = new THREE.BoxGeometry(0.5, 0.03, 0.34).translate(0, 1.18, -0.12);
    const chair = new THREE.BoxGeometry(0.5, 0.5, 0.5).translate(0, 0.27, 0.75);
    const geo = mergeGeo([top, legL, legR, machine, paper, chair]);
    const mesh = new THREE.InstancedMesh(geo, mats.std({ vertexColors: true, roughness: 0.6 }), 4);
    mesh.name = 'newsroom-desks';
    const zs = [-4.2, -1.4, 1.4, 4.2];
    zs.forEach((z, i) => {
      const x = this.X(-7.6);
      this.deskPos.push({ x, z: this.Z(z) });
      this.dummy.position.set(x, FY, this.Z(z)); this.dummy.rotation.set(0, Math.PI / 2, 0); this.dummy.scale.setScalar(1); this.dummy.updateMatrix();
      mesh.setMatrixAt(i, this.dummy.matrix);
      mesh.setColorAt(i, this.col.setHex(i % 2 ? WOOD_D : WOOD));
      r.solid(x, FY, this.Z(z), 0.5, 0.5, 0.95);
      r.look(x + 1.6, FY, this.Z(z), Math.PI / 2);
      r.seat(x + 1.3, FY, this.Z(z), -Math.PI / 2);
    });
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    r.group.add(mesh);
  }

  private buildPress(k: DressKit, r: Room) {
    const px = this.pressPos.x, pz = this.pressPos.z;
    k.box(px - 1.6, FY, pz, 0.5, 3.2, 3.2, STEEL_D);
    k.box(px + 1.6, FY, pz, 0.5, 3.2, 3.2, STEEL_D);
    k.box(px, FY + 3.2, pz, 4.0, 0.3, 3.4, STEEL_D);
    k.box(px, FY + 1.1, pz - 1.45, 3.2, 1.6, 0.25, RED, 0, 0.5);
    k.box(px, FY, pz - 1.35, 2.6, 0.9, 0.2, PAPER);
    for (const dz of [-0.9, 0.9]) {
      const drumGeo = new THREE.CylinderGeometry(0.7, 0.7, 2.6, 14); drumGeo.rotateX(Math.PI / 2);
      const drum = new THREE.Mesh(drumGeo, mats.std({ color: STEEL, metalness: 0.7, roughness: 0.35 }));
      drum.position.set(px, FY + 2.1, pz + dz); drum.name = `newsroom-drum-${dz < 0 ? 'a' : 'b'}`;
      r.group.add(drum); this.drums.push(drum);
      k.box(px, FY + 2.1, pz + dz + 1.45, 0.2, 0.2, 0.2, BRASS, 0, 1.2);
    }
    this.pressLampMat = mats.unique({ color: 0x2a1a08, emissive: 0xffc860, emissiveIntensity: 1.6, roughness: 0.4 });
    const lamp = new THREE.Mesh(new THREE.PlaneGeometry(2.4, 0.5), this.pressLampMat);
    lamp.position.set(px, FY + 3.0, pz + 1.75); lamp.name = 'newsroom-press-lamp'; r.group.add(lamp);
    k.box(px, FY + 3.05, pz + 1.72, 2.6, 0.08, 0.1, STEEL_D);
    r.solid(px, FY, pz, 1.9, 1.6, 1.6);
    r.lamp(px, FY + 2.6, pz, 4.5);
    r.look(px - 2.6, FY, pz, Math.PI / 2);
  }

  private buildEditor(k: DressKit, r: Room) {
    const ex = this.X(5), ez = this.Z(4.2);
    k.box(ex, FY, ez, 3.4, 1.05, 1.1, WOOD_D);
    k.box(ex, FY + 1.05, ez, 3.5, 0.06, 1.2, WOOD);
    for (let i = 0; i < 5; i++) k.box(ex - 1.3 + i * 0.65, FY + 1.12, ez, 0.55, 0.04, 0.8, PAPER);
    k.lump(ex + 1.4, FY + 1.2, ez, 0.12, 0.2, 0.12, BRASS, 0, 1.0);
    k.box(ex, FY, ez + 1.3, 0.55, 0.55, 0.5, WOOD_D);
    r.solid(ex, FY, ez, 1.7, 0.53, 0.55);
    r.seat(ex, FY, ez + 1.3, Math.PI);
    k.box(this.X(-5), FY, this.Z(4.4), 3.6, 0.95, 1.0, TEAL);
    k.box(this.X(-5), FY + 0.95, this.Z(4.4), 3.7, 0.05, 1.1, PAPER);
    for (let i = 0; i < 6; i++) k.lump(this.X(-6.4 + i * 0.56), FY + 1.05, this.Z(4.4), 0.16, 0.05, 0.2, i % 2 ? PAPER_D : PAPER);
    r.solid(this.X(-5), FY, this.Z(4.4), 1.8, 0.48, 0.5);
    r.look(this.X(-5), FY, this.Z(3.2), Math.PI);
  }

  private buildTickerAndRack(k: DressKit, r: Room) {
    this.tickerTex = canvasTex(2048, 96, (g) => {
      g.fillStyle = '#0c0c0e'; g.fillRect(0, 0, 2048, 96);
      g.font = 'bold 52px Rajdhani, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.fillStyle = '#ffd76a'; g.fillText(TICKER.repeat(2), 1024, 52);
    });
    this.tickerTex.wrapS = this.tickerTex.wrapT = THREE.RepeatWrapping;
    this.tickerTex.repeat.set(1, 1);
    const tickerMat = mats.unique({ map: this.tickerTex, emissive: 0xffffff, emissiveIntensity: 1.1, roughness: 0.4 }); tickerMat.emissiveMap = this.tickerTex;
    const ticker = new THREE.Mesh(new THREE.PlaneGeometry(12, 0.56), tickerMat);
    ticker.position.set(CX, FY + 2.35, this.Z(HD) - 0.1); ticker.rotation.y = Math.PI; ticker.name = 'newsroom-ticker'; r.group.add(ticker);
    k.box(CX, FY + 2.1, this.Z(HD) - 0.08, 12.2, 0.06, 0.12, STEEL_D);
    const rx = this.rackPos.x, rz = this.rackPos.z;
    k.box(rx, FY, rz, 0.9, 2.1, 2.4, WOOD_D);
    for (let s = 0; s < 4; s++) k.box(rx + 0.5, FY + 0.3 + s * 0.5, rz, 0.5, 0.04, 2.2, WOOD);
    const bundleGeo = new THREE.BoxGeometry(0.42, 0.12, 0.6);
    const bundles = new THREE.InstancedMesh(bundleGeo, mats.std({ roughness: 0.85 }), 12);
    bundles.name = 'newsroom-bundles';
    for (let i = 0; i < 12; i++) {
      this.dummy.position.set(rx + 0.55, FY + 0.38 + Math.floor(i / 3) * 0.5, rz - 0.8 + (i % 3) * 0.8);
      this.dummy.rotation.set(0, (i % 3 - 1) * 0.06, 0); this.dummy.scale.setScalar(1); this.dummy.updateMatrix();
      bundles.setMatrixAt(i, this.dummy.matrix);
      bundles.setColorAt(i, this.col.setHex(i % 2 ? PAPER : PAPER_D));
    }
    bundles.instanceMatrix.needsUpdate = true;
    if (bundles.instanceColor) bundles.instanceColor.needsUpdate = true;
    r.group.add(bundles);
    r.solid(rx, FY, rz, 0.45, 1.05, 1.2);
    r.look(rx + 1.6, FY, rz, -Math.PI / 2);
  }

  private buildPeople(r: Room) {
    const spots: [number, number, number, boolean, boolean][] = [
      // seated (editor, reporters): the feet are 0.27 m in front of the middle of the chair
      [5, 5.23, Math.PI, true, false], [-7.12, -4.2, -Math.PI / 2, true, true], [-7.12, -1.4, -Math.PI / 2, true, true],
      [-7.12, 1.4, -Math.PI / 2, true, true], [-5.6, -2.8, -Math.PI / 2, false, false], [-5.4, 2.6, -1.9, false, false],
      [-1.5, 0.5, 2.1, false, false], [-0.5, -0.1, -1.03, false, false], [3.5, 1.0, 0.2, false, false],
      [8.6, -4.5, 0, false, false],
    ];
    const body = new THREE.CylinderGeometry(0.22, 0.3, 1.35, 8);
    const head = new THREE.SphereGeometry(0.17, 10, 8); head.translate(0, 0.9, 0);
    const mesh = new THREE.InstancedMesh(mergeGeo([body, head]),
      mats.std({ vertexColors: true, roughness: 0.7 }), spots.length);
    mesh.name = 'newsroom-people';
    const cols = [0x2a2a2e, 0x9a5a28, 0x2a6a72, 0xc02838, 0x3a6ab8, 0x6b4a2a, 0x2f8a6b, 0xb85a2a, 0xe8e0cc, 0x4a3a6a];
    spots.forEach((s, i) => {
      this.pSpot.push({ x: this.X(s[0]), z: this.Z(s[1]), yaw: s[2], phase: i * 1.3, staff: s[3], reporter: s[4] });
      mesh.setColorAt(i, this.col.setHex(cols[i % cols.length]));
    });
    r.group.add(mesh); this.people = mesh;
    this.folk = dressPeople(mesh, 'business', { trial: true, owner: mesh, still: () => true, act: (i) => (i === 0 ? 'sitTalk' : i < 4 ? 'sit' : i === 9 ? 'work' : i > 5 && i < 8 ? 'talk' : 'stand'), look: () => ({ bag: null }) });
  }

  private tickRoom(t: number, dt: number) {
    const spin = this.mode === 'print' ? 9 : this.open() ? 2.2 : 0;
    for (const d of this.drums) d.rotation.z -= spin * dt;
    if (this.pressLampMat) this.pressLampMat.emissiveIntensity = this.open() ? 1.5 + Math.sin(t * 11) * 0.25 : 0.04;
    if (this.tickerTex) this.tickerTex.offset.x -= dt * 0.045;
    const near = Math.hypot(this.game.player.position.x - CX, this.game.player.position.z - CZ) < 600;
    if (!this.open() || !near || !this.people) { if (this.people) this.people.visible = false; return; }
    this.people.visible = true;
    for (let i = 0; i < this.pSpot.length; i++) {
      const s = this.pSpot[i];
      const bob = s.staff ? 0 : Math.sin(t * 0.9 + s.phase) * 0.02;
      this.dummy.position.set(s.x, FY + bob, s.z);
      this.dummy.rotation.set(0, s.yaw + Math.sin(t * 0.5 + s.phase) * (s.staff ? 0.04 : 0.2), 0);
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
  private endMode() { this.mode = 'none'; this.panel.style.display = 'none'; this.hold = 0; this.hits = 0; }
  private inGreen() { return this.sweep >= 0.42 && this.sweep <= 0.58; }
  private frontText() {
    const h = HEADLINES[this.story % HEADLINES.length];
    const opts = h.lines.map((l, i) => (i === this.pick ? '> ' : '  ') + l).join('\n');
    return `Story ${this.story + 1}/6 — ${h.topic}\nA/D to pick a headline, hold E for 2 s.\n${opts}\n${Math.ceil(this.modeT)} s left`;
  }

  private startFront(desk: { x: number; z: number }) {
    this.mode = 'front'; this.modeT = 300; this.story = 0; this.pick = 0; this.hold = 0;
    this.seq = Array.from({ length: 6 }, () => Math.floor(Math.random() * 3));
    void desk;
    this.game.bus.emit('toast', { big: 'FRONT-PAGE SHIFT', small: '6 stories - A/D pick the headline, hold E 2 s to file it.' });
    this.show('FRONT-PAGE SHIFT', this.frontText(), true);
  }
  private startPrint() {
    this.mode = 'print'; this.modeT = 90; this.hits = 0; this.sweep = 0; this.sweepDir = 1; this.hold = 0;
    this.game.bus.emit('toast', { big: 'PRINT RUN', small: 'Hold E in the green zone to keep the press rolling. 3 hits pays 50 dollars.' });
    this.show('PRINT RUN', 'Hold E while the marker is in the green. 3 hits pays 50 dollars.', true);
  }

  private updateMode(dt: number) {
    const inp = this.game.input;
    if (this.mode === 'front') {
      this.modeT -= dt;
      if (inp.pressed('KeyA')) this.pick = (this.pick + 2) % 3;
      if (inp.pressed('KeyD')) this.pick = (this.pick + 1) % 3;
      if (this.modeT <= 0) { this.game.bus.emit('toast', { big: 'SHIFT OVER', small: `Only ${this.story}/6 stories filed - no pay` }); this.endMode(); return; }
      if (!this.deskPos.some((d) => this.dist(d.x, d.z) < 3.2)) { this.game.bus.emit('toast', { big: 'FRONT-PAGE SHIFT', small: 'Stay at a typewriter desk!' }); this.endMode(); return; }
      if (inp.down('KeyE') && this.pick === this.seq[this.story]) {
        this.hold += dt;
        if (this.hold >= 2) {
          this.hold = 0; this.story++; this.filed++; this.pick = 0;
          if (this.story >= 6) {
            const payAmt = 150 + Math.floor(Math.random() * 151);
            this.pay(payAmt, 'front-page shift');
            this.game.bus.emit('toast', { big: 'FRONT PAGE FILED', small: `6 stories on the front page - ${payAmt} dollars` });
            this.endMode(); return;
          }
        }
      } else {
        if (inp.down('KeyE') && this.pick !== this.seq[this.story] && this.hold > 0)
          this.game.bus.emit('toast', { big: 'WRONG HEADLINE', small: 'The editor frowns - that headline does not fit the story' });
        this.hold = Math.max(0, this.hold - dt * 2);
      }
      this.show('FRONT-PAGE SHIFT', this.frontText(), true);
      this.pFill.style.width = `${Math.min(100, this.hold / 2 * 100)}%`;
      return;
    }
    // print: sweeping marker, hold E in the green to bank a hit
    this.modeT -= dt;
    if (this.modeT <= 0) { this.game.bus.emit('toast', { big: 'PRESS STOPPED', small: `${this.hits}/3 hits - no pay` }); this.endMode(); return; }
    if (this.dist(this.pressPos.x, this.pressPos.z) > 3.2) { this.game.bus.emit('toast', { big: 'PRINT RUN', small: 'Stay at the press!' }); this.endMode(); return; }
    this.sweep += this.sweepDir * dt * 1.25;
    if (this.sweep > 1) { this.sweep = 1; this.sweepDir = -1; } else if (this.sweep < 0) { this.sweep = 0; this.sweepDir = 1; }
    this.pFill.style.width = `${(this.sweep * 100).toFixed(1)}%`;
    if (inp.down('KeyE') && this.inGreen()) {
      this.hold += dt;
      if (this.hold >= 0.5) {
        this.hold = 0; this.hits++;
        if (this.hits >= 3) { this.pay(50, 'print run'); this.game.bus.emit('toast', { big: 'PRESS ROLLING', small: 'Three perfect feeds - 50 dollars' }); this.endMode(); return; }
      }
    } else this.hold = Math.max(0, this.hold - dt * 2);
    this.show('PRINT RUN', `${this.hits}/3 hits - hold E in the green zone. ${Math.ceil(this.modeT)} s left.`, true);
  }

  update(dt: number) {
    this.visible = this.room.group.visible;
    if (Math.hypot(this.game.player.position.x - CX, this.game.player.position.z - CZ) < 150)
      this.game.frameBlips.push({ x: CX, z: CZ, color: '#ffd76a' });
    if (this.signMat) this.signMat.emissiveIntensity = 1.2 + this.game.gfx.night * 0.5;
    if (this.mode !== 'none') { this.updateMode(dt); return; }
    if (this.game.player.vehicle || Math.hypot(this.game.player.position.x - CX, this.game.player.position.z - CZ) > 600) { this.hint.style.opacity = '0'; return; }
    if (!this.open()) {
      this.hint.textContent = 'THE HAVOC BAY GAZETTE - CLOSED (06:00-23:00)';
      this.hint.style.opacity = Math.hypot(this.game.player.position.x - CX, this.game.player.position.z - CZ) < 60 ? '1' : '0';
      return;
    }
    const desk = this.deskPos.find((d) => this.dist(d.x, d.z) < 2.6);
    const nearPress = this.dist(this.pressPos.x, this.pressPos.z) < 2.6;
    const nearRack = this.dist(this.rackPos.x, this.rackPos.z) < 2.4;
    if (desk) {
      this.hint.textContent = 'E - Front-page shift (6 stories, 150-300 dollars)';
      this.hint.style.opacity = '1';
      if (this.game.input.pressed('KeyE')) this.startFront(desk);
    } else if (nearPress) {
      this.hint.textContent = 'E - Print run (90 s, 3 hits pays 50 dollars)';
      this.hint.style.opacity = '1';
      if (this.game.input.pressed('KeyE')) this.startPrint();
    } else if (nearRack) {
      this.hint.textContent = this.game.time < this.paperCdUntil ? 'NEWSPAPER - the bundle rack is being restocked' : 'E - Newspaper, 5 dollars (+10 HP)';
      this.hint.style.opacity = '1';
      if (this.game.input.pressed('KeyE') && this.game.time >= this.paperCdUntil) {
        if (this.game.player.cash < 5) this.game.bus.emit('toast', { big: 'GAZETTE', small: 'A paper is 5 dollars' });
        else { this.pay(-5, 'newspaper'); this.heal(10); this.paperCdUntil = this.game.time + 30; this.game.bus.emit('toast', { big: 'GAZETTE', small: 'Todays front page, still warm from the press. +10 HP' }); }
      }
    } else this.hint.style.opacity = '0';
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

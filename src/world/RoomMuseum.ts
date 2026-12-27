/**
 * Havoc Bay Museum (S3401 rebuild): 24 x 13 m walk-in at block centre (41, 123),
 * north door at (41, 116.5) facing -z, ground y 0. Stone hall front with a gold
 * MUSEUM sign and a 2.5 m ring at (41, 123) at rest. Inside: six exhibit cases, gift-shop
 * counter, doubloon case, instanced visitors.
 * The case light is the docent: it cycles the six cases on its own, so the Lit
 * Case tour (desk offer, PAY.petty entry, 120 s) only pays clean guides at the
 * glowing case; a dark-case guide costs 10 s. Six clean guides bank PAY.job.
 * Ticket 20 dollars, doubloon hint once a day, open 09:00-21:00 plus the
 * 21:00-22:00 members hour (open until 22:00).
 */
import * as THREE from 'three';
import { mats } from '../render/Mats';
import type { Game, System } from '../core/Game';
import { Room, doorMaterial, pane, dropInteriors } from './Interiors';
import { DressKit, sharedDressMaterial } from './DressKit';
import { dressPeople, type Crowd } from '../render/PeopleKit';
import { roomShell } from './RoomShell';
import { props } from '../render/PropKit';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from '../systems/Bank';
import { charge } from '../core/Wallet';

const CX = 41, CZ = 123;
const W = 24, D = 13, FY = 0.18, H = 4.2;
const HW = W / 2, HD = D / 2;
const WOOD = 0x6b4a2a, WOOD_D = 0x46301a, MARBLE = 0xd8d4cc, CREAM = 0xece6d8, GOLD = 0xd8a838, BRASS = 0x9a7434, TEAL = 0x2a6a72, RED = 0x8a2a2a, STEEL = 0x3a3f45;
const STONE = 0xb3a586, STONE_D = 0x8f8468, STONE_L = 0xc9bd9e;
const ROUND_S = 120, NEED = 6;
const TARGETS = [
  { name: 'JEWELRY STORE', x: 205, z: 123 }, { name: 'THE FENCE', x: -164, z: -82 },
  { name: 'IRONWORKS GYM', x: -123, z: 41 }, { name: 'HARBOR MARKET', x: -287, z: 41 },
  { name: 'CROWN CASINO', x: 123, z: 41 }, { name: 'FISH MARKET', x: -287, z: 41 },
];

interface QuizQ { q: string; a: string[]; ok: number }
const QUIZ: Record<string, QuizQ[]> = {
  dino: [
    { q: 'What does the skeleton in Gallery 1 have?', a: ['Six legs', 'A long tail and a crest', 'Wings'], ok: 1 },
    { q: 'Which bone carries the most weight here?', a: ['The skull', 'The spine', 'A rib'], ok: 1 },
    { q: 'What was this animal named after?', a: ['The bay', 'The tide', 'A sailor'], ok: 0 },
  ],
  ship: [
    { q: 'How many masts does the harbour brig carry?', a: ['Two', 'Three', 'Four'], ok: 1 },
    { q: 'What did brig captains trade in the bay?', a: ['Silk only', 'Salt, spice and sugar', 'Iron only'], ok: 1 },
    { q: 'What keeps a sail full in a storm?', a: ['The rudder', 'The reef points', 'The anchor'], ok: 1 },
  ],
  coin: [
    { q: 'What metal is the doubloon stamped in?', a: ['Silver', 'Gold', 'Copper'], ok: 1 },
    { q: 'How many coin cases line Gallery 3?', a: ['One', 'Two', 'Three'], ok: 2 },
    { q: 'Which coin paid for the first harbour wall?', a: ['The tide piece', 'The eight-real', 'The pearl'], ok: 1 },
  ],
  pearl: [
    { q: 'What shell grew the pearl in this case?', a: ['A clam', 'An oyster', 'A conch'], ok: 1 },
    { q: 'Why did divers risk the tide for pearls?', a: ['For salt', 'For the shine', 'For pearls only'], ok: 1 },
    { q: 'What coats a pearl, layer by layer?', a: ['Gold leaf', 'Mother-of-pearl', 'Sand'], ok: 1 },
  ],
  anchor: [
    { q: 'What stops a brig drifting at night?', a: ['The anchor', 'The rudder', 'The sail'], ok: 0 },
    { q: 'What does the anchor bite into?', a: ['The tide', 'The harbour floor', 'The hull'], ok: 1 },
    { q: 'What chain links the anchor to the ship?', a: ['A rope only', 'The anchor chain', 'A mast'], ok: 1 },
  ],
  scroll: [
    { q: 'What does the harbour scroll record?', a: ['Ship arrivals', 'A treasure map', 'A poem'], ok: 0 },
    { q: 'What ink survived three centuries on vellum?', a: ['Pencil', 'Iron-gall ink', 'Chalk'], ok: 1 },
    { q: 'Who kept the harbour log?', a: ['The harbour master', 'The sailors', 'The gulls'], ok: 0 },
  ],
};

export class RoomMuseum implements System {
  static anchor = { x: CX, z: CZ, r: 40 };
  private room!: Room;
  private root = new THREE.Group();
  private hud: HTMLDivElement;
  private panel: HTMLDivElement;
  private pTitle: HTMLDivElement;
  private pBody: HTMLDivElement;
  private pBtns: HTMLButtonElement[] = [];
  private lampMat: THREE.MeshStandardMaterial;
  private caseLight!: THREE.Mesh;
  private ring: InstHandle | null = null;
  private disposed = false;
  private deskPos = { x: CX, z: CZ - 4.6 };
  private giftPos = { x: CX - 10, z: CZ - 2.5 };
  private doubloonPos = { x: CX + 10, z: CZ - 2.5 };
  private exhibits: { id: string; x: number; z: number }[] = [
    { id: 'dino', x: CX - 9, z: CZ + 4.4 }, { id: 'ship', x: CX - 5.4, z: CZ + 4.4 }, { id: 'coin', x: CX - 1.8, z: CZ + 4.4 },
    { id: 'pearl', x: CX + 1.8, z: CZ + 4.4 }, { id: 'anchor', x: CX + 5.4, z: CZ + 4.4 }, { id: 'scroll', x: CX + 9, z: CZ + 4.4 },
  ];
  private visitors!: THREE.InstancedMesh;
  private folk: Crowd | null = null;
  private visSpot: { x: number; z: number; yaw: number; phase: number }[] = [];
  private pending: { id: string; q: QuizQ } | null = null;
  private seq: Record<string, number> = { dino: 0, ship: 0, coin: 0, pearl: 0, anchor: 0, scroll: 0 };
  private roundLeft = 0;
  private clean = 0;
  private lit = 0;
  private litTimer = 7;
  private ticketUntil = 0;
  private doubloonDay = -1;
  private doubloonHintUntil = 0;
  private hintTarget = TARGETS[0];
  private dayCount = 0;
  private lastTod = 0;
  private visible = false;
  private lastHud = '';

  constructor(private game: Game) {
    (game as any).museum = this;
    this.root.name = 'museum-root';
    game.gfx.scene.add(this.root);
    this.lampMat = mats.unique({ color: 0x1a1408, emissive: 0xffb84d, emissiveIntensity: 1.2, roughness: 0.4 });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    this.panel = document.createElement('div');
    this.panel.style.cssText = 'width:420px;max-width:88vw;margin:0 auto;background:rgba(14,12,8,.94);border:1px solid #d8a838;border-radius:10px;padding:12px 16px;color:#f4e6c0;font-family:Rajdhani,sans-serif;display:none;box-shadow:0 0 26px rgba(216,168,56,.35);pointer-events:auto';
    this.pTitle = document.createElement('div');
    this.pTitle.style.cssText = 'font-size:22px;font-weight:800;letter-spacing:2px;color:#ffd76a;text-align:center';
    this.pBody = document.createElement('div');
    this.pBody.style.cssText = 'font-size:17px;text-align:center;margin-top:6px;line-height:1.4';
    this.panel.append(this.pTitle, this.pBody);
    for (let i = 0; i < 3; i++) {
      const b = document.createElement('button');
      b.style.cssText = 'display:block;width:100%;margin-top:8px;padding:8px;font:700 16px Rajdhani,sans-serif;color:#ffe9b8;background:#2a2110;border:1px solid #d8a838;border-radius:8px;cursor:pointer;text-align:left';
      b.addEventListener('click', () => this.answerGuide(i + 1));
      this.panel.appendChild(b); this.pBtns.push(b);
    }
    game.hud.region('bc').appendChild(this.panel);
    this.build();
    // At rest the front is only the MUSEUM sign and this 2.5 m ring at (CX, CZ).
    this.ring = inst.add('ring', { x: CX, y: 0.05, z: CZ, scale: 2.5, color: 0xffd76a, owner: this.root });
  }

  debug() {
    return {
      active: this.open() || this.roundLeft > 0, visible: this.visible, x: CX, z: CZ,
      visitors: this.visSpot.length, round: this.roundLeft > 0, clean: this.clean, lit: this.exhibits[this.lit]?.id ?? '',
      ticketed: this.game.time < this.ticketUntil, doubloon: this.doubloonDay !== this.dayCount,
      hint: this.game.time < this.doubloonHintUntil ? this.hintTarget.name : '',
      tod: +this.game.gfx.timeOfDay.toFixed(2),
    };
  }

  busy() { return this.roundLeft > 0; }

  private X(u: number) { return CX + u; }
  private Z(v: number) { return CZ + v; }
  private open() { const h = this.game.gfx.timeOfDay; return h >= 9 && h < 22; }
  private dist(x: number, z: number) { const p = this.game.player.position; return Math.hypot(p.x - x, p.z - z); }

  private setHud(s: string) {
    if (s === this.lastHud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private build() {
    const r = new Room('Museum', this.game.world, this.root, 0xffe2b8);
    this.room = r;
    const k = r.kit;
    k.box(CX, FY, CZ, W, 0.02, D, MARBLE, 0, 0, 4);
    k.box(CX, FY, this.Z(-HD + 0.3), W, 0.03, 0.6, WOOD_D, 0, 0, 4);
    k.box(CX, FY, this.Z(HD - 0.3), W, 0.03, 0.6, WOOD_D, 0, 0, 4);
    // south + side walls
    k.box(CX, FY, this.Z(HD), W, H, 0.15, CREAM);
    r.solid(CX, FY, this.Z(HD), HW, H / 2, 0.08);
    for (const s of [-1, 1]) { k.box(this.X(s * HW), FY, CZ, 0.15, H, D, CREAM); r.solid(this.X(s * HW), FY, CZ, 0.08, H / 2, HD); }
    // north stone hall front: stone piers, stone sill and lintel, glazed windows; door gap at centre
    for (const u of [-9.8, -3.2, 3.2, 9.8]) k.box(this.X(u), FY, this.Z(-HD), 0.9, H, 0.28, STONE_D);
    for (const s of [-1, 1]) {
      k.box(this.X(s * 6.5), FY, this.Z(-HD), 6.6, 1.0, 0.24, STONE);
      k.box(this.X(s * 6.5), FY + 2.7, this.Z(-HD), 6.6, H - 2.7, 0.24, s < 0 ? STONE_L : STONE);
      pane(r.ext, this.X(s * 6.5), FY + 1.0, this.Z(-HD), 6.4, 1.7, 0.04, `museum-glass-${s}`);
      r.window(this.X(s * 6.5), FY + 1.85, this.Z(-HD), 0, -1, 3.2);
      k.box(this.X(s * 6.5), FY + 2.7, this.Z(-HD) - 0.06, 6.6, 0.12, 0.36, GOLD, 0, 0.4);
    }
    k.box(CX, FY + 3.6, this.Z(-HD), 2.8, H - 3.6, 0.24, STONE_L);
    k.box(CX, FY, this.Z(-HD), 2.8, 0.1, 0.28, STONE_D);
    k.box(CX, FY + 3.6, this.Z(-HD) - 0.06, 3.0, 0.14, 0.36, GOLD, 0, 0.4);
    // stepped stone pediment above the sign
    k.box(CX, FY + H, this.Z(-HD) - 0.15, W, 0.35, 0.5, STONE_D);
    k.box(CX, FY + H + 0.35, this.Z(-HD) - 0.15, W - 4, 0.3, 0.45, STONE_L);
    r.solid(this.X(-6.5), FY, this.Z(-HD), 3.3, H / 2, 0.08);
    r.solid(this.X(6.5), FY, this.Z(-HD), 3.3, H / 2, 0.08);
    r.solid(CX, FY + 3.6, this.Z(-HD), 1.4, (H - 3.6) / 2, 0.08);
    r.ceiling(CX - HW, CZ - HD, CX + HW, CZ + HD, FY + H, 0xf4f0e4, true);
    for (const u of [-9, 0, 9]) r.panel(this.X(u), FY + H, this.Z(0), 1.6, 0.7, 5);
    // gallery dividers
    for (const u of [-4, 4]) {
      k.box(this.X(u), FY, this.Z(-3.4), 0.18, 2.2, 6.2, WOOD);
      r.solid(this.X(u), FY, this.Z(-3.4), 0.09, 1.1, 3.1);
      k.box(this.X(u), FY + 2.2, this.Z(-3.4), 0.18, 0.08, 6.2, GOLD, 0, 1.0);
    }
    this.buildCases(k, r);
    // gift-shop counter (west) + doubloon case (east)
    k.box(this.giftPos.x, FY, this.giftPos.z, 3.6, 1.0, 0.8, TEAL);
    k.box(this.giftPos.x, FY + 1.0, this.giftPos.z, 3.8, 0.05, 0.9, WOOD);
    for (let i = 0; i < 5; i++) k.box(this.giftPos.x - 1.4 + i * 0.7, FY + 1.05, this.giftPos.z, 0.4, 0.25, 0.4, GOLD, 0, 0.8);
    r.solid(this.giftPos.x, FY, this.giftPos.z, 1.8, 0.5, 0.4);
    k.box(this.doubloonPos.x, FY, this.doubloonPos.z, 1.6, 1.1, 1.1, WOOD_D);
    r.glass(this.doubloonPos.x, FY, this.doubloonPos.z, 1.4, 0.9, 1.0);
    k.box(this.doubloonPos.x, FY + 1.1, this.doubloonPos.z, 1.7, 0.06, 1.2, GOLD, 0, 1.2);
    const dbl = new THREE.Mesh(new THREE.CylinderGeometry(0.16, 0.16, 0.03, 20),
      mats.std({ color: 0xffd76a, metalness: 0.9, roughness: 0.25, emissive: 0xd8a838, emissiveIntensity: 0.5 }));
    dbl.rotation.x = Math.PI / 2; dbl.position.set(this.doubloonPos.x, FY + 0.62, this.doubloonPos.z);
    dbl.name = 'museum-doubloon'; r.group.add(dbl);
    r.solid(this.doubloonPos.x, FY, this.doubloonPos.z, 0.8, 0.55, 0.55);
    this.buildVisitors(r);
    r.door('swing', CX, FY, this.Z(-HD), 0, -1, 2.8, 2.7, doorMaterial(), 0x8a2a2a);
    r.tick = (t, dt) => this.tickRoom(t, dt);
    r.finish(new THREE.Vector3(CX - HW, FY, CZ - HD), new THREE.Vector3(CX + HW, FY + H, CZ + HD),
      { x: this.deskPos.x, y: FY, z: this.deskPos.z - 0.8, yaw: 0 }, { x: CX, z: this.Z(-HD), nx: 0, nz: -1, dist: 35 });
    // exterior roof trim (shared dress material)
    const dk = new DressKit(256);
    dk.box(CX, FY + H, CZ, W + 0.3, 0.12, D + 0.3, 0x6a5a44);
    for (const s of [-1, 1]) { dk.box(this.X(s * (HW + 0.05)), FY + H + 0.12, CZ, 0.2, 0.45, D + 0.3, BRASS); dk.box(CX, FY + H + 0.12, this.Z(s * (HD + 0.05)), W + 0.3, 0.45, 0.2, BRASS); }
    roomShell(r, dk, 0xece6d8, false, 2);
    dk.flush(r.ext, 'museum-shell', sharedDressMaterial(), 420, true);
    // one unique emissive material: roaming case light + gift lamp + door lamp
    this.caseLight = new THREE.Mesh(new THREE.BoxGeometry(1.6, 0.1, 1.0), this.lampMat);
    this.caseLight.name = 'museum-case-light';
    this.caseLight.position.set(this.exhibits[0].x, FY + 2.6, this.exhibits[0].z);
    this.root.add(this.caseLight);
    const giftLamp = new THREE.Mesh(new THREE.BoxGeometry(1.6, 0.1, 0.5), this.lampMat);
    giftLamp.position.set(this.giftPos.x, FY + 2.0, this.giftPos.z); this.root.add(giftLamp);
    const doorLamp = new THREE.Mesh(new THREE.BoxGeometry(2.0, 0.1, 0.4), this.lampMat);
    doorLamp.position.set(CX, FY + 3.35, this.Z(-HD) - 0.25); this.root.add(doorLamp);
    // Front at rest: one lettered MUSEUM sign only (the ticket desk is inside,
    // where the ticket offer lives). Floodlight, lamp and crates are gone.
    props.add(this.root, 'neon', { x: CX, y: FY + H + 0.7, z: this.Z(-HD) - 0.2, rotY: Math.PI, text: 'MUSEUM', color: 0xffb84d });
    props.add(this.root, 'desk', { x: this.deskPos.x, z: this.deskPos.z, rotY: Math.PI, text: 'TICKETS', color: 0xffb84d });
  }

  private plaque(k: DressKit, x: number, z: number, yaw: number) {
    k.box(x, FY, z, 0.5, 1.1, 0.06, BRASS, yaw);
    k.box(x, FY + 1.15, z, 0.4, 0.5, 0.04, CREAM, yaw, 0, 0.6);
  }

  private buildCases(k: DressKit, r: Room) {
    const dummy = new THREE.Object3D();
    const coinGeo = new THREE.CylinderGeometry(0.09, 0.09, 0.025, 10);
    const coinMat = mats.std({ color: 0xffd76a, metalness: 0.85, roughness: 0.3 });
    const coins = new THREE.InstancedMesh(coinGeo, coinMat, 16);
    let ci = 0;
    for (const ex of this.exhibits) {
      const x = ex.x, z = ex.z;
      // one case: stone plinth, glass top, gold rim, plaque facing the hall
      k.box(x, FY, z, 1.7, 0.9, 1.1, WOOD_D); r.solid(x, FY, z, 0.85, 0.45, 0.55);
      r.glass(x, FY + 0.9, z, 1.5, 0.55, 1.0);
      k.box(x, FY + 1.45, z, 1.8, 0.06, 1.2, GOLD, 0, 1.2);
      this.plaque(k, x, z - 1.1, 0);
      if (ex.id === 'dino') {
        for (let i = 0; i < 4; i++) k.prism(x - 0.55 + i * 0.36, FY + 0.95, z, 0.05, 0.7, 0xe8e0cc, 5);
        k.prism(x - 0.55, FY + 1.62, z, 0.13, 0.28, RED, 6, 0.6);
      } else if (ex.id === 'ship') {
        for (const dx of [-0.45, 0, 0.45]) { k.prism(x + dx, FY + 0.95, z, 0.03, 1.1, WOOD_D, 5); k.box(x + dx, FY + 1.45, z, 0.7, 0.5, 0.04, CREAM, 0, 0, 0.4); }
      } else if (ex.id === 'coin') {
        for (let i = 0; i < 16; i++) {
          dummy.position.set(x - 0.5 + (i % 4) * 0.33, FY + 1.02, z - 0.28 + Math.floor(i / 4) * 0.19);
          dummy.rotation.set(0, (i * 37 % 10) * 0.2, 0); dummy.scale.setScalar(1); dummy.updateMatrix();
          coins.setMatrixAt(ci++, dummy.matrix);
        }
      } else if (ex.id === 'pearl') {
        k.lump(x, FY + 0.95, z, 0.42, 0.14, 0.42, 0x8a5a6a); k.lump(x, FY + 1.08, z, 0.14, 0.13, 0.14, 0xfff0f6, 0, 1.6);
      } else if (ex.id === 'anchor') {
        k.prism(x, FY + 0.95, z, 0.07, 0.9, STEEL, 6); k.box(x - 0.42, FY + 1.05, z, 0.84, 0.09, 0.09, STEEL); k.prism(x - 0.42, FY + 0.95, z, 0.09, 0.3, STEEL, 6); k.prism(x + 0.42, FY + 0.95, z, 0.09, 0.3, STEEL, 6);
      } else {
        k.box(x, FY + 0.95, z, 0.9, 0.06, 0.7, CREAM, 0.25, 0, 0.4); k.box(x, FY + 1.02, z, 0.7, 0.03, 0.5, GOLD, 0.25, 0, 0.5);
      }
      r.look(x, FY, z - 1.4, 2.6);
    }
    coins.name = 'museum-coins'; coins.instanceMatrix.needsUpdate = true;
    r.group.add(coins);
  }

  private buildVisitors(r: Room) {
    const spots: [number, number, number][] = [
      [-9, 2.6, 0], [-5.4, 2.6, 0], [-1.8, 2.6, 0], [1.8, 2.6, 0], [5.4, 2.6, 0], [9, 2.6, 0],
      [-9, -2.6, 0.1], [0, -2.6, -0.1], [9, -2.6, 0.3], [-1.6, -1.2, 0.1],
    ];
    const body = new THREE.CylinderGeometry(0.22, 0.3, 1.35, 8);
    const head = new THREE.SphereGeometry(0.17, 10, 8);
    head.translate(0, 0.9, 0);
    const geo = mergeGeo([body, head]);
    const mat = mats.std({ vertexColors: true, roughness: 0.7 });
    const mesh = new THREE.InstancedMesh(geo, mat, spots.length);
    mesh.name = 'museum-visitors';
    const cols = [0x2a6a72, 0x8a2a2a, 0xd8a838, 0x3a6ab8, 0x6b4a8a, 0x2f8a6b, 0xb85a2a, 0x4a4a52, 0x9a3a5a, 0x1f5a5a];
    const col = new THREE.Color();
    spots.forEach((s, i) => {
      this.visSpot.push({ x: this.X(s[0]), z: this.Z(s[1]), yaw: s[2], phase: i * 1.37 });
      mesh.setColorAt(i, col.setHex(cols[i % cols.length]));
    });
    r.group.add(mesh);
    this.visitors = mesh;
    this.folk = dressPeople(mesh, 'casual', { trial: true, owner: mesh, still: () => true, act: (i) => (i < 3 ? 'talk' : 'stand'), look: (i) => (i < 3 ? { bag: null } : {}) });
  }

  private tickRoom(t: number, dt: number) {
    void dt;
    const open = this.open();
    this.visitors.visible = open;
    if (!open) return;
    const dummy = new THREE.Object3D();
    this.visSpot.forEach((s, i) => {
      dummy.position.set(s.x, FY, s.z);
      dummy.rotation.set(0, s.yaw + Math.sin(t * 0.6 + s.phase) * 0.12, 0);
      dummy.scale.setScalar(1); dummy.updateMatrix();
      this.visitors.setMatrixAt(i, dummy.matrix);
    });
    this.visitors.instanceMatrix.needsUpdate = true;
    if (this.visitors.instanceColor) this.visitors.instanceColor.needsUpdate = true;
  }


  private startRound() {
    if (this.roundLeft > 0 || this.disposed) return;
    if (!charge(this.game, PAY.petty, 'museum lit case tour')) { this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars to start the Lit Case tour`); return; }
    this.roundLeft = ROUND_S; this.clean = 0; this.litTimer = 4;
    this.game.bus.emit('mission', { kind: 'start', id: 'museum-lit-case', text: 'Lit Case tour - guide 6 visitors to the glowing case' });
    this.game.hud.toast('LIT CASE TOUR', `${ROUND_S} s - guide only the glowing case`);
  }

  private endRound(ok: boolean) {
    this.roundLeft = 0; this.pending = null; this.panel.style.display = 'none';
    this.game.bus.emit('mission', { kind: ok ? 'pass' : 'fail', id: 'museum-lit-case' });
  }

  private showGuide(ex: { id: string; x: number; z: number }) {
    if (this.roundLeft <= 0 || this.disposed) return;
    const bank = QUIZ[ex.id]; const q = bank[this.seq[ex.id] % bank.length]; this.seq[ex.id]++;
    this.pending = { id: ex.id, q };
    this.pTitle.textContent = `LIT CASE TOUR - ${ex.id.toUpperCase()} ${this.clean + 1}/${NEED} - ${ex.id === this.exhibits[this.lit].id ? 'LIT CASE' : 'DARK CASE -10s'}`;
    this.pBody.textContent = q.q;
    q.a.forEach((a, i) => { this.pBtns[i].textContent = `${i + 1}. ${a}`; });
    this.panel.style.display = 'block';
  }

  private answerGuide(n: number) {
    if (!this.pending || this.roundLeft <= 0) return;
    const { id, q } = this.pending; this.pending = null; this.panel.style.display = 'none';
    const lit = this.exhibits[this.lit].id === id;
    if (!lit) {
      this.roundLeft = Math.max(0, this.roundLeft - 10);
      this.game.bus.emit('toast', { big: 'DARK CASE', small: `-10 s - guide to the glowing ${this.exhibits[this.lit].id} case` });
      if (this.roundLeft <= 0) { this.game.bus.emit('toast', { big: 'TIME UP', small: `Lit Case tour ended at ${this.clean}/${NEED} clean` }); this.endRound(false); }
      return;
    }
    if (n === q.ok + 1) {
      this.clean++;
      this.game.hud.toast(`GUIDED ${this.clean}/${NEED}`, 'Visitor led to the glowing case');
      if (this.clean >= NEED) {
        this.game.bus.emit('cash', { amount: PAY.job, reason: 'museum lit case tour' });
        this.game.bus.emit('toast', { big: 'LIT CASE TOUR BANKED', small: `6 clean guides - ${PAY.job} dollars` });
        this.endRound(true);
      }
    } else {
      this.game.bus.emit('toast', { big: 'WRONG ANSWER', small: 'The visitor shakes their head - try the glowing case again' });
    }
  }

  update(dt: number) {
    if (this.disposed) return;
    this.visible = this.room?.group.visible ?? false;
    const cam = this.game.gfx.camera.position;
    if (Math.hypot(cam.x - CX, cam.z - CZ) > 300) return;
    const p = this.game.player.position;
    const nearRoom = Math.hypot(p.x - CX, p.z - CZ) < 150;
    if (nearRoom) this.game.frameBlips.push({ x: CX, z: CZ, color: '#d8a838' });
    if (this.game.time < this.doubloonHintUntil && nearRoom) this.game.frameBlips.push({ x: this.hintTarget.x, z: this.hintTarget.z, color: '#ffd76a' });
    const tod = this.game.gfx.timeOfDay;
    if (this.lastTod > tod + 12) { this.dayCount++; this.doubloonDay = -2; }
    this.lastTod = tod;
    if (this.doubloonDay === -2) this.doubloonDay = -1;
    this.lampMat.emissiveIntensity = 1.0 + this.game.gfx.night * 0.7 + Math.sin(this.game.time * 4) * 0.15;
    if (this.ring) this.ring.setVisible(true);
    // The glowing case is a run-only cue: hidden at rest, lit while a tour runs.
    this.caseLight.visible = this.roundLeft > 0;
    // roaming case light: jumps on its own, faster during a round
    this.litTimer -= dt;
    if (this.litTimer <= 0) {
      this.litTimer = this.roundLeft > 0 ? 6.5 : 9;
      this.lit = (this.lit + 1) % this.exhibits.length;
      const e = this.exhibits[this.lit];
      this.caseLight.position.set(e.x, FY + 2.6, e.z);
    }
    if (this.roundLeft > 0) {
      this.roundLeft -= dt;
      if (this.roundLeft <= 0) { this.game.bus.emit('toast', { big: 'TIME UP', small: `Lit Case tour ended at ${this.clean}/${NEED} clean` }); this.endRound(false); }
      else this.setHud(`LIT CASE ${this.clean}/${NEED} - ${Math.ceil(this.roundLeft)}s - guide to the glowing case`);
      if (this.pending && (this.game.input.pressed('Digit1') || this.game.input.pressed('Digit2') || this.game.input.pressed('Digit3'))) {
        if (this.game.input.pressed('Digit1')) this.answerGuide(1);
        else if (this.game.input.pressed('Digit2')) this.answerGuide(2);
        else if (this.game.input.pressed('Digit3')) this.answerGuide(3);
      }
    } else if (this.pending) { this.pending = null; this.panel.style.display = 'none'; }
    const onFoot = !this.game.player.vehicle && !this.game.dead;
    if (!onFoot) { if (this.roundLeft <= 0) this.setHud(''); return; }
    if (!this.open()) {
      this.setHud(Math.hypot(p.x - CX, p.z - CZ) < 25 ? (tod >= 21 ? 'HAVOC BAY MUSEUM - members hour ends 22:00' : 'HAVOC BAY MUSEUM - closed 09:00-21:00, members 21:00-22:00') : '');
      return;
    }
    const interact = (this.game as any).interact;
    if (!interact?.offer) { if (this.roundLeft <= 0) this.setHud(''); return; }
    const ticketed = this.game.time < this.ticketUntil;
    if (this.dist(this.deskPos.x, this.deskPos.z + 1.6) < 4.5) {
      if (this.roundLeft <= 0) {
        if (!ticketed) interact.offer({ id: 'museum-ticket', x: this.deskPos.x, y: 1, z: this.deskPos.z, r: 4.5, priority: 4, label: `Museum ticket - 20 dollars`, act: () => { if (charge(this.game, 20, 'museum ticket')) { this.ticketUntil = this.game.time + 600; this.game.hud.toast('WELCOME IN', 'Ticket valid 10 min'); } else this.game.hud.toast('NOT ENOUGH CASH', 'A ticket is 20 dollars'); } });
        else interact.offer({ id: 'museum-lit-case-start', x: this.deskPos.x, y: 1, z: this.deskPos.z, r: 4.5, priority: 5, label: `Start Lit Case tour - ${PAY.petty} dollars entry, ${PAY.job} dollars for ${NEED} clean guides`, act: () => this.startRound() });
      }
      if (this.roundLeft <= 0) this.setHud(`Lit Case tour - ${PAY.petty} dollars entry, ${PAY.job} dollars for ${NEED} clean guides`);
    } else if (this.roundLeft <= 0) this.setHud('');
    if (this.dist(this.giftPos.x, this.giftPos.z + 1.4) < 4) {
      interact.offer({ id: 'museum-gift', x: this.giftPos.x, y: 1, z: this.giftPos.z, r: 4, priority: 3, label: ticketed ? 'Replica coin - 15 dollars, +10 HP' : 'Gift shop - buy a ticket first', act: () => { if (!ticketed) { this.game.hud.toast('GIFT SHOP', 'Buy a ticket at the desk first'); return; } if (charge(this.game, 15, 'replica coin')) { this.game.player.health = Math.min((this.game.player as any).maxHealth ?? 100, this.game.player.health + 10); this.game.hud.toast('REPLICA COIN', '+10 HP - keep it shiny'); } else this.game.hud.toast('NOT ENOUGH CASH', 'A replica coin is 15 dollars'); } });
    }
    if (this.dist(this.doubloonPos.x, this.doubloonPos.z + 1.2) < 3.5) {
      interact.offer({ id: 'museum-doubloon', x: this.doubloonPos.x, y: 1, z: this.doubloonPos.z, r: 3.5, priority: 3, label: this.doubloonDay === this.dayCount ? 'Doubloon - already inspected today' : 'Inspect the doubloon - 60 s hint', act: () => { if (this.doubloonDay === this.dayCount) return; this.doubloonDay = this.dayCount; let best = TARGETS[0], bd = 1e9; for (const t of TARGETS) { const d = Math.hypot(t.x - p.x, t.z - p.z); if (d < bd) { bd = d; best = t; } } this.hintTarget = best; this.doubloonHintUntil = this.game.time + 60; this.game.bus.emit('toast', { big: 'DOUBLOON INSPECTED', small: `Hint blip: ${best.name} - 60 s` }); } });
    }
    if (this.roundLeft > 0) {
      for (const ex of this.exhibits) {
        if (this.dist(ex.x, ex.z) < 4.5) {
          const lit = ex.id === this.exhibits[this.lit].id;
          interact.offer({ id: `museum-guide-${ex.id}`, x: ex.x, y: 1, z: ex.z, r: 4.5, priority: 6, label: `Guide visitor to ${ex.id} case - ${lit ? 'LIT' : 'dark -10s'} - ${this.clean}/${NEED}`, act: () => this.showGuide(ex) });
        }
      }
    }
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true; this.roundLeft = 0; this.pending = null;
    try { dropInteriors((r) => r.group === this.room.group); } catch { /* already gone */ }
    this.folk?.dispose(); this.folk = null;
    this.ring?.remove(); this.ring = null;
    if (this.room) {
      this.room.tick = undefined;
      for (const c of this.room.bodies) { try { this.game.world.removeCollider(c, false); } catch { /* already gone */ } }
    }
    this.game.gfx.scene.remove(this.root);
    const walk = (o: THREE.Object3D) => {
      if (o.userData.prop) return;
      const m = o as THREE.Mesh;
      if (m.isMesh) { m.geometry.dispose(); if ((m as THREE.InstancedMesh).isInstancedMesh) (m as THREE.InstancedMesh).dispose(); }
      for (const c of [...o.children]) walk(c);
    };
    walk(this.root);
    this.lampMat.dispose();
    this.hud.remove(); this.panel.remove();
    delete (this.game as any).museum;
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

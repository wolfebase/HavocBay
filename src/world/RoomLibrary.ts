/**
 * S3353 - Tidewater Public Library: 22 x 13 m walk-in library at block centre (41, 205),
 * north door at (41, 198.5) facing -z. Built on the Room / INTERIORS pattern (id 'library'),
 * so InteriorLife opens the door and portal-culls the room. Inside: 3 double bookstacks with
 * one instanced book per volume, 5 reading tables, a circulation desk, a research terminal,
 * a children's corner and a glassed archive vault in the south wall.
 *
 * The fun is: the hush lamp is the librarian. It dwells over one of the 6 shelf bays, then
 * sweeps to the next, on its own. Tap the circulation desk for a PAY.petty shift (120 s):
 * shelve only on the warm shelf. A cold-shelf shelve costs 10 s of shift. 6 clean (warm,
 * distinct) shelves can be banked at the desk for PAY.job.
 * Kept from before: the 3-step timing-bar dossier at the terminal, the hold-to-open archive
 * vault and its one-ledger-a-day theft (+1 wanted star), and hours 09:00-21:00.
 * debug() for the on-air test.
 */
import * as THREE from 'three';
import { mats } from '../render/Mats';
import type { Game, System } from '../core/Game';
import { Room, doorMaterial, pane, glowPanel } from './Interiors';
import { DressKit, sharedDressMaterial } from './DressKit';
import { roomShell } from './RoomShell';
import { props } from '../render/PropKit';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from '../systems/Bank';
import { charge } from '../core/Wallet';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = 41, CZ = 205;
const W = 22, D = 13, FY = 0.18, H = 3.8;
const HW = W / 2, HD = D / 2;
const WOOD = 0x7a5a38, WOOD_D = 0x543e24, TEAL = 0x1f8a96, GOLD = 0xd8a838;
const BOOK_COLS = [0x7a2f2f, 0x2f4a6d, 0x2e6b4a, 0xd9b24a, 0x4a3a6b, 0xb85a2a, 0x6b4a2a, 0x9a8a6a, 0x2f6b6b, 0x8a2f4a];
const TARGETS = [
  { name: 'JEWELRY STORE', x: 205, z: 123 }, { name: 'THE FENCE', x: -164, z: -82 },
  { name: 'IRONWORKS GYM', x: -123, z: 41 }, { name: 'HARBOR MARKET', x: -287, z: 41 },
];
const STACKS = [-9, 0, 9];
// Serpentine sweep order: west-north, east-north, east-mid, west-mid, west-south.
const TABLES: [number, number][] = [[-4.5, -3.2], [4.5, -3.2], [4.5, 0], [-4.5, 0], [-4.5, 3.2]];
// 6 shelf bays (east face of each of the 3 stacks), serpentine so the hush lamp walks the shelves.
const SHELVES: [number, number][] = [[-9, -2.2], [-9, 3.0], [0, 3.0], [0, -2.2], [9, -2.2], [9, 3.0]];
const DWELL = 3.0;          // seconds the hush lamp rests on a shelf (warm)
const SWEEP_SPEED = 3.5;    // m/s between shelves
const LIT_R = 1.9;          // lamp within this of a shelf warms it
const SHIFT_LEN = 120;      // seconds
const CLEAN_NEED = 6;
const FAR = 300;            // skip sweep / offer loops beyond this

interface Person { model: CharacterModel; phase: number; kind: 'librarian' | 'reader'; }

export class RoomLibrary implements System {
  static anchor = { x: CX, z: CZ, r: 55 };
  private room!: Room;
  private root!: THREE.Group;
  private hud: HTMLDivElement;
  private lastHud = '';
  private panel: HTMLDivElement;
  private pTitle: HTMLDivElement;
  private pBody: HTMLDivElement;
  private pFill: HTMLDivElement;
  private pMark: HTMLDivElement;
  private kitMat: THREE.MeshStandardMaterial | null = null;
  private glowMat!: THREE.MeshStandardMaterial;   // ONE unique emissive: lamp bulb, terminal, door lamp
  private people: Person[] = [];
  private readers: CharacterModel[] = [];
  private deskPos = { x: CX - 4.5, z: CZ - 5.4 };
  private termPos = { x: CX - 9.5, z: CZ - 5.2 };
  private keypadPos = { x: CX + 6.2, z: CZ + 5.2 };
  private ledgerPos = { x: CX + 7.5, z: CZ + 6.0 };
  private vaultDoor!: THREE.Mesh;
  private vaultLight!: THREE.Mesh;
  private vaultLightMat!: THREE.MeshStandardMaterial;
  private ledgerMesh!: THREE.Mesh;
  private vaultOpenAmt = 0;
  private vaultWant = 0;
  private research: { steps: number; phase: number; left: number } | null = null;
  private quietUntil = 0;
  private researchedUntil = 0;
  private researchedIdx = 0;
  private ledgerDay = -1;
  private dayCount = 0;
  private lastTod = 0;
  private visible = false;
  private dimmed = false;
  private lastBody = '';
  // Archive lamp sweep + Lit Borrow shift
  private lampGroup!: THREE.Group;
  private lampX = CX + SHELVES[0][0] + 0.9;
  private lampZ = CZ + SHELVES[0][1];
  private lampPhase = 0;
  private segDur: number[] = [];
  private cycleLen = 1;
  private warmIdx = -1;
  private car: import('../entities/Vehicle').Vehicle | null = null;
  private pool!: InstHandle;
  private ring!: InstHandle;
  private shiftLeft = 0;
  private clean = 0;
  private borrowedMask = 0;
  private blip = { x: CX, z: CZ, color: '#2ad8e8' };
  private hintBlip = { x: 0, z: 0, color: '#7fe8f0' };
  private myGeos: THREE.BufferGeometry[] = [];

  constructor(private game: Game) {
    (game as any).library = this;
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    this.panel = document.createElement('div');
    this.panel.style.cssText = 'position:fixed;left:50%;bottom:132px;transform:translateX(-50%);width:420px;background:rgba(12,16,20,.92);border:1px solid #1f8a96;border-radius:10px;padding:12px 16px;color:#d8f4ff;font-family:Rajdhani,sans-serif;z-index:35;display:none;box-shadow:0 0 26px rgba(31,138,150,.35)';
    this.pTitle = document.createElement('div');
    this.pTitle.style.cssText = 'font-size:22px;font-weight:800;letter-spacing:2px;color:#7fe8f0;text-align:center';
    this.pBody = document.createElement('div');
    this.pBody.style.cssText = 'font-size:16px;text-align:center;margin-top:4px;min-height:22px';
    this.pFill = document.createElement('div');
    this.pFill.style.cssText = 'height:100%;width:100%;background:linear-gradient(90deg,#1f8a96,#ffd76a)';
    this.pMark = document.createElement('div');
    this.pMark.style.cssText = 'position:absolute;top:-2px;bottom:-2px;width:4px;background:#fff;box-shadow:0 0 8px #fff';
    const bar = document.createElement('div');
    bar.style.cssText = 'position:relative;height:14px;margin-top:10px;background:#16232a;border:1px solid #1f8a96;border-radius:7px;overflow:hidden';
    bar.append(this.pFill, this.pMark);
    this.panel.append(this.pTitle, this.pBody, bar);
    (document.getElementById('ui') ?? document.body).appendChild(this.panel);
    for (let i = 0; i < SHELVES.length; i++) {
      const a = SHELVES[i], b = SHELVES[(i + 1) % SHELVES.length];
      this.segDur.push(DWELL + Math.hypot(b[0] - a[0], b[1] - a[1]) / SWEEP_SPEED);
    }
    this.cycleLen = this.segDur.reduce((s, d) => s + d, 0);
    this.build();
    this.buildPeople();
  }

  debug() {
    return {
      active: this.open() || this.shiftLeft > 0, visible: this.visible, x: CX, z: CZ,
      readers: this.readers.length, ledger: !this.ledgerTaken(),
      vaultOpen: this.vaultWant > 0.5, research: this.research?.steps ?? 0,
      quiet: this.game.time < this.quietUntil,
      hint: this.game.time < this.researchedUntil ? TARGETS[this.researchedIdx].name : '',
      tod: +this.game.gfx.timeOfDay.toFixed(2),
      shift: +this.shiftLeft.toFixed(1), clean: this.clean, warm: this.warmIdx,
      lamp: [Math.round(this.lampX * 10) / 10, Math.round(this.lampZ * 10) / 10],
    };
  }

  private ledgerTaken() { return this.ledgerDay >= 0 && this.ledgerDay === this.dayCount; }
  private X(u: number) { return CX + u; }
  private Z(v: number) { return CZ + v; }
  private open() { const h = this.game.gfx.timeOfDay; return h >= 9 && h < 21; }
  private dist(x: number, z: number) { const p = this.game.player.position; return Math.hypot(p.x - x, p.z - z); }
  private setHud(s: string) { if (s === this.lastHud) return; this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none'; }
  private inShift() { return this.shiftLeft > 0; }

  /** Lamp position for a sweep phase; returns shelf index it is resting on (warm), or -1 while travelling. */
  private lampAt(phase: number): { x: number; z: number; dwell: number } {
    let t = ((phase % this.cycleLen) + this.cycleLen) % this.cycleLen;
    for (let i = 0; i < SHELVES.length; i++) {
      const dur = this.segDur[i];
      if (t <= dur) {
        if (t < DWELL) return { x: this.X(SHELVES[i][0] + 0.9), z: this.Z(SHELVES[i][1]), dwell: i };
        const a = SHELVES[i], b = SHELVES[(i + 1) % SHELVES.length];
        const f = (t - DWELL) / Math.max(0.001, dur - DWELL);
        return { x: this.X(a[0] + 0.9 + (b[0] - a[0]) * f), z: this.Z(a[1] + (b[1] - a[1]) * f), dwell: -1 };
      }
      t -= dur;
    }
    return { x: this.X(SHELVES[0][0] + 0.9), z: this.Z(SHELVES[0][1]), dwell: 0 };
  }

  private build() {
    const root = new THREE.Group(); root.name = 'library-root'; this.root = root;
    this.game.gfx.scene.add(root);
    const r = new Room('Library', this.game.world, root, 0xffe8c8);
    this.room = r;
    const k = r.kit;
    // checkerboard wood floor
    for (let i = 0; i < 24; i++) for (let j = 0; j < 14; j++)
      k.box(this.X(-HW + 0.46 + i * 0.92), FY, this.Z(-HD + 0.46 + j * 0.92), 0.92, 0.02, 0.92, (i + j) % 2 ? 0xb09a72 : 0x9a8462, 0, 0, 4);
    // south wall, side walls, north wall with door gap + two window gaps
    k.box(CX, FY, this.Z(HD), W, H, 0.15, 0xd8cbb4);
    r.solid(CX, FY, this.Z(HD), HW, H / 2, 0.08);
    for (const s of [-1, 1]) { k.box(this.X(s * HW), FY, CZ, 0.15, H, D, 0xd8cbb4); r.solid(this.X(s * HW), FY, CZ, 0.08, H / 2, HD); }
    k.box(this.X(-6.15), FY, this.Z(-HD), 9.7, H, 0.15, 0xd8cbb4);
    k.box(this.X(6.15), FY, this.Z(-HD), 9.7, H, 0.15, 0xd8cbb4);
    k.box(CX, FY + 2.6, this.Z(-HD), 2.6, H - 2.6, 0.15, 0xd8cbb4);
    r.solid(this.X(-6.15), FY, this.Z(-HD), 4.85, H / 2, 0.08);
    r.solid(this.X(6.15), FY, this.Z(-HD), 4.85, H / 2, 0.08);
    r.solid(CX, FY + 2.6, this.Z(-HD), 1.3, (H - 2.6) / 2, 0.08);
    for (const s of [-1, 1]) {
      k.box(this.X(s * 4.4), FY, this.Z(-HD), 2.6, 1.1, 0.15, 0xd8cbb4);
      k.box(this.X(s * 4.4), FY + 2.5, this.Z(-HD), 2.6, H - 2.5, 0.15, 0xd8cbb4);
      pane(r.ext, this.X(s * 4.4), FY + 1.1, this.Z(-HD), 2.6, 1.4, 0.03, 'library-glass');
      r.window(this.X(s * 4.4), FY + 1.8, this.Z(-HD), 0, -1, 1.3);
      r.impostor(glowPanel(this.X(s * 4.4), FY + 1.1, this.Z(-HD - 0.25), 2.6, 1.4, 0.02, 0xffe8b8, 'library-impostor'));
    }
    r.ceiling(CX - HW, CZ - HD, CX + HW, CZ + HD, FY + H, 0xf0ead8, true);
    for (const u of [-8, -2.5, 3, 8.5]) for (const v of [-3, 3.4]) r.panel(this.X(u), FY + H, this.Z(v), 1.5, 0.7, 4.6);
    // ---- 3 double bookstacks, books as one InstancedMesh ----
    const shelves = [0.42, 0.92, 1.42, 1.92];
    let bookIdx = 0;
    const dummy = new THREE.Object3D();
    const bookGeo = new THREE.BoxGeometry(0.07, 0.26, 0.2);
    const bookMat = mats.std({ roughness: 0.7 });
    const books = new THREE.InstancedMesh(bookGeo, bookMat, 3 * 2 * 4 * 18);
    const col = new THREE.Color();
    for (const u of STACKS) {
      const x = this.X(u);
      k.box(x - 0.42, FY, this.Z(0.4), 0.08, 2.5, 9.2, 0x543e24);
      k.box(x + 0.42, FY, this.Z(0.4), 0.08, 2.5, 9.2, 0x543e24);
      for (const s of [-1, 1]) k.box(x + s * 0.28, FY + 2.42, this.Z(0.4), 0.6, 0.08, 9.2, WOOD);
      for (const sy of shelves) { k.box(x - 0.28, FY + sy, this.Z(0.4), 0.6, 0.04, 9.2, WOOD); k.box(x + 0.28, FY + sy, this.Z(0.4), 0.6, 0.04, 9.2, WOOD); }
      r.solid(x, FY, this.Z(0.4), 0.45, 1.25, 4.6);
      for (const s of [-1, 1]) for (const sy of shelves) {
        for (let i = 0; i < 18; i++) {
          const zz = this.Z(-3.9 + i * 0.5 + ((bookIdx * 37) % 10) * 0.012);
          dummy.position.set(x + s * 0.28, FY + sy + 0.17, zz);
          dummy.rotation.set(0, ((bookIdx * 13) % 10 - 5) * 0.012, 0);
          dummy.scale.setScalar(0.9 + ((bookIdx * 7) % 10) * 0.03);
          dummy.updateMatrix();
          books.setMatrixAt(bookIdx, dummy.matrix);
          books.setColorAt(bookIdx, col.setHex(BOOK_COLS[(bookIdx * 5 + i) % BOOK_COLS.length]));
          bookIdx++;
        }
      }
      r.look(x - 0.9, FY, this.Z(0), Math.PI / 2);
      r.look(x + 0.9, FY, this.Z(0), -Math.PI / 2);
    }
    books.name = 'library-books'; books.instanceMatrix.needsUpdate = true;
    if (books.instanceColor) books.instanceColor.needsUpdate = true;
    r.group.add(books);
    // ---- 5 reading tables with amber pendants ----
    for (const [u, v] of TABLES) {
      const x = this.X(u), z = this.Z(v);
      k.box(x, FY, z, 1.7, 0.05, 0.85, WOOD, 0, 0, 4);
      for (const [dx, dz] of [[-0.75, -0.35], [0.75, -0.35], [-0.75, 0.35], [0.75, 0.35]]) k.box(x + dx, FY, z + dz, 0.07, 0.72, 0.07, 0x543e24);
      k.box(x - 0.3, FY + 0.05, z, 0.45, 0.03, 0.32, 0xf4f0e0, -0.12);
      k.box(x + 0.35, FY + 0.05, z - 0.05, 0.4, 0.03, 0.3, 0x9ac8d8, 0.1);
      k.lump(x - 0.85, FY, z + 0.55, 0.22, 0.16, 0.22, 0x8a4a3a);
      r.solid(x, FY, z, 0.85, 0.4, 0.43);
      r.seat(x, FY, z + 0.8, Math.PI);
      r.pendant(x, FY + H, z, 0.9, 0x3a3428, 3.2);
    }
    // ---- circulation desk + research terminal ----
    k.box(this.deskPos.x, FY, this.deskPos.z, 3.4, 1.05, 0.8, TEAL);
    k.box(this.deskPos.x, FY + 1.05, this.deskPos.z, 3.6, 0.05, 0.95, WOOD);
    for (let i = 0; i < 5; i++) k.box(this.deskPos.x - 1.2 + i * 0.3, FY + 1.1, this.deskPos.z - 0.15, 0.22, 0.24, 0.18, BOOK_COLS[i % BOOK_COLS.length]);
    k.box(this.deskPos.x + 1.1, FY + 1.1, this.deskPos.z, 0.4, 0.22, 0.35, GOLD, 0, 1.0);
    r.solid(this.deskPos.x, FY, this.deskPos.z, 1.7, 0.52, 0.4);
    r.lamp(this.deskPos.x, FY + 2.2, this.deskPos.z, 3.5);
    k.box(this.termPos.x, FY, this.termPos.z, 1.1, 1.0, 0.6, 0x2a2e34);
    k.box(this.termPos.x, FY + 1.05, this.termPos.z + 0.3, 0.7, 0.02, 0.35, 0x1a1c20);
    r.solid(this.termPos.x, FY, this.termPos.z, 0.55, 0.5, 0.3);
    // ---- children's corner (south-west) ----
    k.box(this.X(-9.4), FY, this.Z(5.4), 4.2, 0.03, 3.2, 0xc84a5a, 0, 0, 4);
    k.box(this.X(-10.6), FY, this.Z(5.4), 0.6, 0.8, 3.0, WOOD);
    for (let i = 0; i < 4; i++) k.box(this.X(-10.6), FY + 0.3 + i * 0.2, this.Z(4.2 + i * 0.6), 0.5, 0.16, 0.5, [0xd8a838, 0x2f8a6b, 0x9a3a5a, 0x3a6ab8][i]);
    k.lump(this.X(-8.8), FY, this.Z(4.8), 0.45, 0.3, 0.45, 0x2f8a6b);
    k.lump(this.X(-8.6), FY, this.Z(5.9), 0.4, 0.28, 0.4, 0xd8a838);
    // ---- glassed archive vault, south wall east ----
    const vx = this.X(7.5);
    k.box(vx, FY, this.Z(5.9), 3.0, 2.2, 0.12, 0x3a3f46);
    k.box(vx, FY + 2.2, this.Z(5.9), 3.1, 0.1, 0.18, GOLD, 0, 1.0);
    r.glass(vx, FY, this.Z(5.45), 2.7, 1.9, 0.05);
    k.box(vx, FY, this.Z(6.15), 0.5, 0.8, 0.5, 0x4a4238);
    k.box(vx, FY + 0.8, this.Z(6.15), 0.6, 0.04, 0.55, GOLD);
    this.ledgerMesh = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.06, 0.3),
      mats.std({ color: 0x7a1f2a, roughness: 0.5, emissive: 0xd8a838, emissiveIntensity: 0.35 }));
    this.ledgerMesh.position.set(vx, FY + 0.86, this.Z(6.15)); this.ledgerMesh.name = 'library-ledger';
    r.group.add(this.ledgerMesh);
    this.vaultDoor = new THREE.Mesh(new THREE.BoxGeometry(2.7, 1.9, 0.06),
      mats.std({ color: 0x2c343c, roughness: 0.35, metalness: 0.7 }));
    this.vaultDoor.position.set(vx, FY + 0.95, this.Z(5.45)); this.vaultDoor.name = 'library-vault-door';
    r.group.add(this.vaultDoor);
    this.vaultLightMat = mats.unique({ color: 0x331111, emissive: 0xff3020, emissiveIntensity: 1.6 });
    const vlGeo = new THREE.BoxGeometry(0.18, 0.18, 0.06); this.myGeos.push(vlGeo);
    this.vaultLight = new THREE.Mesh(vlGeo, this.vaultLightMat);
    this.vaultLight.position.set(this.keypadPos.x, FY + 1.3, this.keypadPos.z); this.vaultLight.name = 'library-keypad';
    r.group.add(this.vaultLight);
    r.solid(vx, FY, this.Z(6.15), 0.3, 0.4, 0.3);
    // ---- ONE unique emissive material: archive-lamp bulb, terminal screen, door lamp ----
    this.glowMat = mats.unique({ color: 0x2a1c08, emissive: 0xffb84d, emissiveIntensity: 1.6 });
    const termGeo = new THREE.BoxGeometry(0.9, 0.55, 0.06); this.myGeos.push(termGeo);
    const termScreen = new THREE.Mesh(termGeo, this.glowMat);
    termScreen.position.set(this.termPos.x, FY + 1.06, this.termPos.z - 0.08); termScreen.rotation.x = -0.35;
    termScreen.name = 'library-terminal-screen'; r.group.add(termScreen);
    const doorGeo = new THREE.BoxGeometry(1.1, 0.12, 0.06); this.myGeos.push(doorGeo);
    const doorLamp = new THREE.Mesh(doorGeo, this.glowMat);
    doorLamp.position.set(CX, FY + 2.85, this.Z(-HD) - 0.14); doorLamp.name = 'library-door-lamp';
    r.ext.add(doorLamp);
    // archive lamp: cord + steel shade + glowing bulb, moved by the sweep
    this.lampGroup = new THREE.Group(); this.lampGroup.name = 'library-archive-lamp';
    const cordGeo = new THREE.BoxGeometry(0.03, 1.0, 0.03); this.myGeos.push(cordGeo);
    const cord = new THREE.Mesh(cordGeo, mats.std({ color: 0x1a1a1c, roughness: 0.6 }));
    cord.position.y = 0.5; this.lampGroup.add(cord);
    const shadeGeo = new THREE.CylinderGeometry(0.08, 0.4, 0.3, 10); this.myGeos.push(shadeGeo);
    const shade = new THREE.Mesh(shadeGeo, mats.std({ color: 0x2e3a42, roughness: 0.35, metalness: 0.8 }));
    this.lampGroup.add(shade);
    const bulbGeo = new THREE.SphereGeometry(0.13, 10, 8); this.myGeos.push(bulbGeo);
    const bulb = new THREE.Mesh(bulbGeo, this.glowMat);
    bulb.position.y = -0.22; this.lampGroup.add(bulb);
    this.lampGroup.position.set(this.lampX, FY + 2.0, this.lampZ);
    r.group.add(this.lampGroup);
    this.pool = inst.add('disc', { x: this.lampX, y: FY + 0.03, z: this.lampZ, scale: 1.6, color: 0xffb84d, owner: r.group });
    r.door('swing', CX, FY, this.Z(-HD), 0, -1, 2.4, 2.6, doorMaterial(), 0x1f8a96);
    r.tick = (t, dt) => this.tickRoom(t, dt);
    r.finish(new THREE.Vector3(CX - HW, FY, CZ - HD), new THREE.Vector3(CX + HW, FY + H, CZ + HD),
      { x: this.deskPos.x, y: FY, z: this.deskPos.z - 0.7, yaw: 0 }, { x: CX, z: this.Z(-HD), nx: 0, nz: -1, dist: 35 });
    this.room.group.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh && !this.kitMat && m.name.startsWith('interior-Library@')) this.kitMat = m.material as THREE.MeshStandardMaterial;
    });
    // exterior shell + glass-and-steel front + PropKit front (6 props)
    const ex = new DressKit(256);
    ex.box(CX, FY + H, CZ, W + 0.3, 0.12, D + 0.3, 0x6a5a44);
    for (const s of [-1, 1]) { ex.box(this.X(s * (HW + 0.05)), FY + H + 0.12, CZ, 0.2, 0.45, D + 0.3, TEAL); ex.box(CX, FY + H + 0.12, this.Z(s * (HD + 0.05)), W + 0.3, 0.45, 0.2, TEAL); }
    for (const s of [-1, 1]) ex.box(this.X(s * 4.4), FY + H / 2, this.Z(-HD) - 0.12, 0.12, H, 0.12, 0x3a4248);
    ex.box(CX, FY + H - 0.06, this.Z(-HD) - 0.12, W, 0.12, 0.12, 0x3a4248);
    roomShell(r, ex, 0x9a938a, false, 3); // stone front
    ex.flush(r.ext, 'library-shell', sharedDressMaterial(), 420, true);
    props.add(r.ext, 'neon', { x: CX, y: FY + H + 0.62, z: this.Z(-HD) - 0.3, rotY: Math.PI, text: 'LIBRARY', color: 0xffd76a });
    props.add(r.ext, 'lamp', { x: this.X(-8.5), z: this.Z(-HD - 1.4), color: 0xffd98a });
    props.add(r.ext, 'floodlight', { x: this.X(8.5), z: this.Z(-HD - 1.4), rotY: Math.PI, color: 0xfff2d8 });
    props.add(r.ext, 'stall', { x: this.X(6.2), z: this.Z(-HD - 1.3), rotY: Math.PI, text: 'NEW BOOKS', color: TEAL });
    props.add(r.ext, 'crates', { x: this.X(-5.5), z: this.Z(-HD - 2.2), rotY: Math.PI, color: 0x8a6a42 });
    props.add(r.ext, 'desk', { x: this.X(3.6), z: this.Z(-HD - 1.5), rotY: Math.PI, text: 'READING', color: TEAL });
    try { this.car = this.game.spawnVehicle('sedan', new THREE.Vector3(this.X(9.5), 0.9, this.Z(-HD - 3.2)), Math.PI / 2, 0x2a6fd8); this.car.input.handbrake = true; } catch { this.car = null; }
    this.ring = inst.add('ring', { x: this.deskPos.x, y: FY + 0.03, z: this.deskPos.z + 1.4, scale: 1.5, color: 0xffd98a, owner: r.ext });
  }

  private person(female: boolean, x: number, z: number, yaw: number, clip: 'idle' | 'sit', kind: Person['kind']): CharacterModel {
    const m = new CharacterModel(female ? MODELS.woman : MODELS.man);
    m.applyLook(randomLook('casual', female, () => 0.2 + this.people.length * 0.13));
    m.object.position.set(x, FY, z);
    m.object.rotation.y = yaw;
    m.object.visible = false;
    this.room.group.add(m.object);
    m.whenReady.then(() => m.play(clip, 0)).catch(() => {});
    this.people.push({ model: m, phase: this.people.length * 1.31, kind });
    return m;
  }

  private buildPeople() {
    this.person(false, this.deskPos.x + 0.2, this.deskPos.z - 0.9, 0, 'idle', 'librarian');
    TABLES.forEach(([u, v], i) => {
      this.readers.push(this.person(i % 2 === 1, this.X(u) + 0.45, this.Z(v) + 0.8, Math.PI, 'sit', 'reader'));
    });
  }

  private tickRoom(t: number, dt: number) {
    const open = this.open();
    for (const p of this.people) {
      p.model.object.visible = open;
      if (!open) continue;
      p.model.update(dt);
      if (p.kind === 'reader') p.model.object.rotation.y = Math.PI + Math.sin(t * 0.7 + p.phase) * 0.06;
      else p.model.object.rotation.y = Math.sin(t * 0.45 + p.phase) * 0.3;
    }
    this.vaultOpenAmt += (this.vaultWant - this.vaultOpenAmt) * Math.min(1, 5 * dt);
    this.vaultDoor.position.x = this.X(7.5) + this.vaultOpenAmt * 1.9;
    this.vaultDoor.rotation.y = this.vaultOpenAmt * 0.5;
    this.vaultLightMat.emissive.setHex(this.vaultWant > 0.5 ? 0x20ff60 : 0xff3020);
    this.ledgerMesh.visible = !this.ledgerTaken();
    if (!this.ledgerTaken()) this.ledgerMesh.rotation.y = Math.sin(t * 1.2) * 0.15;
    // hush lamp follows the sweep phase advanced in update()
    this.lampGroup.position.set(this.lampX, FY + 2.0, this.lampZ);
    this.pool.set(this.lampX, FY + 0.03, this.lampZ, 1.6);
    this.glowMat.emissiveIntensity = 1.35 + Math.sin(t * 2.2) * 0.35;
  }

  private showPanel(title: string, body: string, mark: boolean) {
    this.pTitle.textContent = title; this.lastBody = body; this.pBody.textContent = body;
    this.pMark.style.display = mark ? 'block' : 'none';
    this.panel.style.display = 'block';
  }

  private endResearch(ok: boolean) {
    this.panel.style.display = 'none'; this.research = null;
    if (ok) {
      this.researchedIdx = (this.researchedIdx + 1) % TARGETS.length;
      this.researchedUntil = this.game.time + 600;
      const t = TARGETS[this.researchedIdx];
      this.game.bus.emit('toast', { big: 'DOSSIER FOUND', small: `Next site: ${t.name} - hint blip for 10 min` });
    }
  }

  private updateResearch(dt: number) {
    if (!this.research) return;
    this.research.left -= dt;
    this.research.phase += dt * 0.9;
    const m = 0.5 - 0.5 * Math.cos(this.research.phase * Math.PI * 2);
    const hit = m > 0.62 && m < 0.78;
    this.pFill.style.width = `${this.research.left / 20 * 100}%`;
    this.pMark.style.left = `${m * 100}%`;
    this.pMark.style.background = hit ? '#7dff8a' : '#ffffff';
    if (this.lastBody !== `HIT E IN THE GREEN - ${this.research.steps}/3 - ${Math.ceil(this.research.left)} s`) {
      this.showPanel('RESEARCH DOSSIER', `HIT E IN THE GREEN - ${this.research.steps}/3 - ${Math.ceil(this.research.left)} s`, true);
    }
    if (this.game.input.pressed('KeyE')) {
      if (hit) { this.research.steps++; if (this.research.steps >= 3) this.endResearch(true); }
      else this.research.steps = 0;
    }
    if (this.research && this.research.left <= 0) this.endResearch(false);
  }

  private startShift() {
    if (this.inShift() || this.research) return;
    if (!charge(this.game, PAY.petty, 'lit borrow shift')) {
      this.game.bus.emit('toast', { big: 'CIRCULATION DESK', small: `${PAY.petty} dollars needed for a shift` });
      return;
    }
    this.shiftLeft = SHIFT_LEN; this.clean = 0; this.borrowedMask = 0;
    this.game.bus.emit('toast', { big: 'SHELVING SHIFT', small: `Shelve only on the warm shelf - ${CLEAN_NEED} clean shelves, ${SHIFT_LEN} s` });
  }

  private endShift(paid: boolean) {
    const n = this.clean;
    this.shiftLeft = 0; this.clean = 0; this.borrowedMask = 0;
    if (paid) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'lit borrow shift' });
      this.game.bus.emit('toast', { big: 'SHIFT BANKED', small: `+${PAY.job} dollars - ${n} clean borrows` });
    } else this.game.bus.emit('toast', { big: 'SHIFT OVER', small: `${n}/${CLEAN_NEED} clean borrows - no payout` });
  }

  private shelve(i: number) {
    if (!this.inShift()) return;
    const bit = 1 << i;
    if (this.borrowedMask & bit) { this.game.bus.emit('toast', { big: 'SHELF DONE', small: 'The lamp moves on - shelve a new shelf' }); return; }
    if (this.warmIdx === i) {
      this.borrowedMask |= bit; this.clean++;
      this.quietUntil = this.game.time + 300;
      this.game.bus.emit('toast', { big: 'WARM SHELF', small: `${this.clean}/${CLEAN_NEED} clean shelves` });
      if (this.clean >= CLEAN_NEED) this.game.bus.emit('toast', { big: 'BANK IT', small: `Tap the circulation desk for ${PAY.job} dollars` });
    } else {
      this.shiftLeft = Math.max(0, this.shiftLeft - 10);
      this.game.bus.emit('toast', { big: 'COLD SHELF', small: '-10 s - shelve only while the hush lamp is on that shelf' });
      if (this.shiftLeft <= 0) this.endShift(false);
    }
  }

  private offer(id: string, x: number, z: number, r: number, label: string, act: () => void, hold?: number) {
    (this.game as any).interact?.offer({ id, x, y: 1, z, r, priority: 4, label, act, ...(hold ? { hold } : {}) });
  }

  update(dt: number) {
    const p = this.game.player.position;
    this.visible = this.room.group.visible;
    const dCentre = Math.hypot(p.x - CX, p.z - CZ);
    if (dCentre < 150) this.game.frameBlips.push(this.blip);
    if (this.researchedUntil > this.game.time && dCentre < 600) {
      const t = TARGETS[this.researchedIdx];
      this.hintBlip.x = t.x; this.hintBlip.z = t.z;
      this.game.frameBlips.push(this.hintBlip);
    }
    const tod = this.game.gfx.timeOfDay;
    if (this.lastTod > tod + 12) { this.dayCount++; this.ledgerDay = -2; }
    this.lastTod = tod;
    if (this.ledgerDay === -2) this.ledgerDay = -1;
    const dim = !this.open();
    if (dim !== this.dimmed) {
      this.dimmed = dim;
      if (this.kitMat) this.kitMat.color.setScalar(dim ? 0.3 : 1);
    }
    if (this.research) { this.updateResearch(dt); return; }
    if (dCentre > FAR) { this.setHud(''); return; }
    // hush lamp sweep (always, when near) - the room's clock; first shelf is warm at once
    this.lampPhase += dt;
    const pos = this.lampAt(this.lampPhase);
    this.lampX = pos.x; this.lampZ = pos.z;
    this.warmIdx = pos.dwell;
    if (this.warmIdx < 0) {
      for (let i = 0; i < SHELVES.length; i++) {
        if (Math.hypot(pos.x - this.X(SHELVES[i][0] + 0.9), pos.z - this.Z(SHELVES[i][1])) <= LIT_R) { this.warmIdx = i; break; }
      }
    }
    // shift countdown
    if (this.inShift()) {
      this.shiftLeft -= dt;
      if (this.shiftLeft <= 0) { this.shiftLeft = 0; this.endShift(this.clean >= CLEAN_NEED); }
    }
    if (!this.open()) { this.setHud(''); return; }
    if (this.inShift()) {
      this.setHud(this.clean >= CLEAN_NEED
        ? `BANK AT DESK - ${PAY.job} dollars`
        : `SHELVE ${this.clean}/${CLEAN_NEED} - ${Math.ceil(this.shiftLeft)}s - ${this.warmIdx >= 0 ? 'SHELF WARM' : 'LAMP MOVING'}`);
    } else this.setHud('');
    if (this.game.player.vehicle || this.game.dead) return;
    const interact = (this.game as any).interact;
    if (!interact) return;
    // circulation desk: one offer starts / banks / ends the shift
    if (this.dist(this.deskPos.x, this.deskPos.z + 1.4) < 2.6) {
      if (!this.inShift()) this.offer('library-shift', this.deskPos.x, this.deskPos.z + 1.4, 2.6, `Start Shelving shift - ${PAY.petty} dollars`, () => this.startShift());
      else if (this.clean >= CLEAN_NEED) this.offer('library-bank', this.deskPos.x, this.deskPos.z + 1.4, 2.6, `Bank the shift - ${PAY.job} dollars`, () => this.endShift(true));
      else this.offer('library-end', this.deskPos.x, this.deskPos.z + 1.4, 2.6, `End shift - ${this.clean}/${CLEAN_NEED} clean shelves`, () => this.endShift(false));
    }
    // 6 shelf bays: shelve only on the warm shelf (during a shift)
    if (this.inShift()) {
      for (let i = 0; i < SHELVES.length; i++) {
        const x = this.X(SHELVES[i][0] + 0.9), z = this.Z(SHELVES[i][1]);
        if (this.dist(x, z) >= 2.6) continue;
        const done = (this.borrowedMask & (1 << i)) !== 0;
        const warm = this.warmIdx === i;
        this.offer(`library-shelve-${i}`, x, z, 2.6, done ? 'Shelf shelved' : warm ? `Shelve - warm shelf ${this.clean + 1}/${CLEAN_NEED}` : 'Shelve cold -10 s', () => this.shelve(i));
      }
    }
    // research terminal
    if (this.dist(this.termPos.x, this.termPos.z + 1) < 2.3) {
      this.offer('library-dossier', this.termPos.x, this.termPos.z + 1, 2.3, 'Research a dossier (3-step timing bar)', () => { this.research = { steps: 0, phase: 0, left: 20 }; });
    }
    // archive vault keypad (hold) and the one ledger a day
    if (this.dist(this.keypadPos.x, this.keypadPos.z + 0.6) < 2.2 && this.vaultWant < 0.5) {
      this.offer('library-vault', this.keypadPos.x, this.keypadPos.z + 0.6, 2.2, 'Hold - vault keypad (4 s)', () => {
        this.vaultWant = 1;
        this.game.bus.emit('toast', { big: 'VAULT OPEN', small: 'Take the city ledger - and be quiet about it' });
      }, 4);
    }
    if (this.vaultWant > 0.5 && !this.ledgerTaken() && this.dist(this.ledgerPos.x, this.ledgerPos.z - 0.8) < 2.2) {
      this.offer('library-ledger', this.ledgerPos.x, this.ledgerPos.z - 0.8, 2.2, 'Take the city ledger (750 dollars)', () => {
        this.ledgerDay = this.dayCount;
        this.vaultWant = 0;
        this.game.bus.emit('cash', { amount: 750, reason: 'city ledger' });
        this.game.bus.emit('crime', { kind: 'ledger theft', heat: 100, position: this.game.player.position.clone() });
        this.game.bus.emit('toast', { big: 'LEDGER STOLEN', small: '750 dollars - one wanted star. One per day.' });
      });
    }
  }

  dispose() {
    this.shiftLeft = 0; this.clean = 0; this.borrowedMask = 0;
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) this.game.removeVehicle(this.car);
    this.car = null;
    this.hud.remove(); this.panel.remove();
    this.pool?.remove(); this.ring?.remove();
    this.game.gfx.scene.remove(this.root);
    for (const g of this.myGeos) g.dispose();
    this.glowMat?.dispose();
    this.vaultLightMat?.dispose();
    delete (this.game as any).library;
  }
}

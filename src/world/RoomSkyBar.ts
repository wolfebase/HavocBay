/**
 * S79 — The Meridian Loft rooftop sky bar. A 17 x 10 m open-air deck on a hero
 * roof read at runtime from `city.baseJumpRoofs` (an exact "Gemini A" entry if
 * one ever appears, else Meridian Spire, else the first roof, else a ground
 * deck at block centre (41, -41)). The Room / INTERIORS pattern (id 'skybar')
 * portal-culls the deck; a street lift kiosk on the south sidewalk carries
 * the player up and down. Inside: string lights, 6 tables, a 4 m bar, a DJ
 * booth, a fire-pit ring, a glass balustrade and 10 guests (1 bartender,
 * 1 DJ, 8 seated / dancing / ordering). DO: E at the bar for a 12 dollar
 * cocktail (+20 HP, 30 s cooldown); E at the DJ booth for a 5 minute DJ
 * shift — a timing bar sweeps, hit E in the green zone 8 times for
 * 150-300 dollars, 3 misses end it unpaid. Open 18:00-02:00.
 */
import * as THREE from 'three';
import { mats } from '../render/Mats';
import type { Game, System } from '../core/Game';
import { Room, doorMaterial, pane, glowPanel } from './Interiors';
import { DressKit, sharedDressMaterial } from './DressKit';
import { dressPeople, type Crowd } from '../render/PeopleKit';
import { canvasTex, mergeGeos, tint } from './Materials';

const W = 17, D = 10, H = 3.4, HW = W / 2, HD = D / 2;
const WOOD = 0x8a6238, WOOD_D = 0x5a4020, TEAK = 0x6b4a26, STEEL = 0x8a98a4, STEEL_D = 0x4a545c;
const DECK_A = 0x4a3a30, DECK_B = 0x544231, BRASS = 0xc99a3f, NEON = 0xff3aa8, CYAN = 0x38e0ff, WARM = 0xffd9a0;
const COCKTAIL = 12, DJ_TIME = 300, DJ_HITS = 8, DJ_MAX_MISS = 3;

interface Guest { x: number; z: number; yaw: number; phase: number; kind: number; }
const GUEST_COLS = [0xff4a5a, 0x22a8ff, 0xffd23f, 0x3ee06a, 0xff7a1a, 0xb478ff, 0xf2f0e8, 0x22d8ff, 0xff3aa8, 0x59d8ff];

export class RoomSkyBar implements System {
  group = new THREE.Group();
  private room!: Room;
  private hint: HTMLDivElement;
  private panel: HTMLDivElement;
  private pTitle: HTMLDivElement;
  private pBody: HTMLDivElement;
  private pFill: HTMLDivElement;
  private pMark: HTMLDivElement;
  private signMat!: THREE.MeshStandardMaterial;
  private kioskMat!: THREE.MeshStandardMaterial;
  private guests!: THREE.InstancedMesh;
  private folk: Crowd | null = null; // real people, see docs/COOKBOOK.md R25
  private guestSpots: Guest[] = [];
  private flame!: THREE.Mesh;
  private flameInner!: THREE.Mesh;
  private cx = 41; private cz = -41; private fy = 0.18;
  private roofName = 'fallback deck';
  private barPos = { x: 0, z: 0 };
  private djPos = { x: 0, z: 0 };
  private streetPos = { x: 0, z: 0 };
  private cocktailUntil = 0;
  private djing = false;
  private djLeft = 0; private djHits = 0; private djMisses = 0;
  private djMarker = 0; private djDir = 1; private djZone = 0.5;
  private visible = false;
  private lastBody = '';
  private dummy = new THREE.Object3D();
  private col = new THREE.Color();

  constructor(private game: Game) {
    (game as any).skybar = this;
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffd9f4;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    this.panel = document.createElement('div');
    this.panel.style.cssText = 'position:fixed;left:50%;bottom:132px;transform:translateX(-50%);width:440px;background:rgba(28,8,28,.93);border:1px solid #ff3aa8;border-radius:10px;padding:12px 16px;color:#ffe8f6;font-family:Rajdhani,sans-serif;z-index:35;display:none;box-shadow:0 0 26px rgba(255,58,168,.35)';
    this.pTitle = document.createElement('div');
    this.pTitle.style.cssText = 'font-size:22px;font-weight:800;letter-spacing:2px;color:#ff8ac8;text-align:center';
    this.pBody = document.createElement('div');
    this.pBody.style.cssText = 'font-size:16px;text-align:center;margin-top:4px;min-height:22px';
    this.pFill = document.createElement('div');
    this.pFill.style.cssText = 'height:100%;width:0%;background:linear-gradient(90deg,#38e0ff,#ff3aa8)';
    this.pMark = document.createElement('div');
    this.pMark.style.cssText = 'position:absolute;top:-2px;bottom:-2px;width:32%;background:rgba(90,255,140,.35);border-left:1px solid #5aff8c;border-right:1px solid #5aff8c;pointer-events:none';
    const bar = document.createElement('div');
    bar.style.cssText = 'position:relative;height:14px;margin-top:10px;background:#2a1024;border:1px solid #ff3aa8;border-radius:7px;overflow:hidden';
    bar.append(this.pFill, this.pMark);
    this.panel.append(this.pTitle, this.pBody, bar);
    (document.getElementById('ui') ?? document.body).appendChild(this.panel);
    this.pickRoof();
    this.barPos = { x: this.cx - 2, z: this.cz - 4 };
    this.djPos = { x: this.cx - 7, z: this.cz + 3.6 };
    this.build();
  }

  debug() {
    return {
      active: this.open(), visible: this.visible, roof: this.roofName, roofY: +this.fy.toFixed(1),
      x: this.cx, z: this.cz, guests: this.guestSpots.length, djing: this.djing,
      djHits: this.djHits, djMisses: this.djMisses, tod: +this.game.gfx.timeOfDay.toFixed(2),
    };
  }

  private pickRoof() {
    const roofs = this.game.city.baseJumpRoofs ?? [];
    const pick = roofs.find((r) => /gemini\s*a/i.test(r.name)) ?? roofs.find((r) => /meridian/i.test(r.name)) ?? roofs[0];
    if (pick) { this.cx = pick.x; this.cz = pick.z; this.fy = pick.roofY + 0.12; this.roofName = pick.name; }
    else { this.cx = 41; this.cz = -41; this.fy = 0.18; }
    const roadZ = Math.floor(this.cz / 82) * 82;
    this.streetPos = { x: this.cx, z: roadZ + 14 };
  }

  private X(u: number) { return this.cx + u; }
  private Z(v: number) { return this.cz + v; }
  private open() { const h = this.game.gfx.timeOfDay; return h >= 18 || h < 2; }
  private d3(x: number, z: number) { const p = this.game.player.position; return Math.hypot(p.x - x, p.y - this.fy, p.z - z); }
  private dz(x: number, z: number) { const p = this.game.player.position; return Math.hypot(p.x - x, p.z - z); }

  private build() {
    const root = this.group; root.name = 'skybar-root'; this.game.gfx.scene.add(root);
    const r = new Room('Skybar', this.game.world, root, 0xffc8e8);
    this.room = r;
    const k = r.kit;
    // deck planking (checker) + floor collider
    for (let i = 0; i < 17; i++) for (let j = 0; j < 10; j++)
      k.box(this.X(-HW + 0.5 + i), this.fy - 0.02, this.Z(-HD + 0.5 + j), 1, 0.04, 1, (i + j) % 2 ? DECK_A : DECK_B, 0, 0, 4);
    r.solid(this.cx, this.fy - 0.04, this.cz, HW, 0.04, HD);
    // north wall with a door gap (u -1.1..1.1), bar back wall behind the counter
    k.box(this.X(-4.8), this.fy, this.Z(-HD), 7.4, 2.7, 0.15, 0x2a2430);
    k.box(this.X(4.8), this.fy, this.Z(-HD), 7.4, 2.7, 0.15, 0x2a2430);
    k.box(this.cx, this.fy + 2.6, this.Z(-HD), 2.2, H - 2.6, 0.15, 0x2a2430);
    r.solid(this.X(-4.8), this.fy, this.Z(-HD), 3.7, 1.35, 0.08);
    r.solid(this.X(4.8), this.fy, this.Z(-HD), 3.7, 1.35, 0.08);
    r.solid(this.cx, this.fy + 2.6, this.Z(-HD), 1.1, (H - 2.6) / 2, 0.08);
    // balustrade: low steel wall + glass on south / east / west
    for (const [u, v, w, d] of [[0, HD, W, 0.12], [HW, 0, 0.12, D], [-HW, 0, 0.12, D]] as [number, number, number, number][]) {
      k.box(this.X(u), this.fy, this.Z(v), w, 1.0, d, STEEL_D);
      k.box(this.X(u), this.fy + 1.0, this.Z(v), w, 0.08, d, BRASS);
      r.solid(this.X(u), this.fy, this.Z(v), Math.max(w, 0.06) / 2, 0.5, Math.max(d, 0.06) / 2);
    }
    pane(r.ext, this.cx, this.fy + 1.05, this.Z(HD), W - 0.4, 1.3, 0.03, 'skybar-south-glass');
    pane(r.ext, this.X(HW), this.fy + 1.05, this.cz, 0.03, 1.3, D - 0.4, 'skybar-east-glass');
    pane(r.ext, this.X(-HW), this.fy + 1.05, this.cz, 0.03, 1.3, D - 0.4, 'skybar-west-glass');
    r.window(this.cx, this.fy + 1.7, this.Z(HD), 0, 1, HW);
    r.window(this.X(HW), this.fy + 1.7, this.cz, 1, 0, HD);
    r.window(this.X(-HW), this.fy + 1.7, this.cz, -1, 0, HD);
    r.impostor(glowPanel(this.cx, this.fy + 1.05, this.Z(HD + 0.25), W - 0.4, 1.3, 0.02, 0xff9ad0, 'skybar-impostor'));
    // ---- bar: 4 m teak counter, bottle shelf, stools ----
    k.box(this.X(-2), this.fy, this.Z(-4), 4.2, 1.05, 0.7, TEAK);
    k.box(this.X(-2), this.fy + 1.05, this.Z(-4), 4.5, 0.06, 0.85, WOOD);
    for (let i = 0; i < 8; i++) k.lump(this.X(-3.8 + i * 0.52), this.fy + 1.11, this.Z(-4.3), 0.09, 0.28, 0.09, [0x3ee06a, 0x22a8ff, 0xff7a1a, 0xb478ff][i % 4], 0, 0.7);
    k.box(this.X(-2), this.fy + 1.9, this.Z(-4.55), 4.2, 0.05, 0.3, STEEL_D);
    r.solid(this.X(-2), this.fy, this.Z(-4), 2.1, 0.52, 0.35);
    r.lamp(this.X(-2), this.fy + 2.6, this.Z(-4), 4.6);
    for (let i = 0; i < 3; i++) k.prism(this.X(-3.2 + i * 1.2), this.fy, this.Z(-3.2), 0.16, 0.55, BRASS, 8);
    r.seat(this.X(-2), this.fy, this.Z(-3.2), Math.PI);
    // ---- DJ booth (south-west) ----
    k.box(this.X(-7), this.fy, this.Z(3.4), 3.4, 0.35, 1.6, STEEL_D);
    k.box(this.X(-7), this.fy + 0.35, this.Z(3.4), 3.4, 0.06, 1.6, STEEL);
    for (const [u, v] of [[-7.7, 3.4], [-6.3, 3.4]] as [number, number][]) { k.box(this.X(u), this.fy + 0.41, this.Z(v), 0.7, 0.12, 0.5, 0x14181e, 0, 0.9); k.lump(this.X(u), this.fy + 0.5, this.Z(v), 0.1, 0.1, 0.1, CYAN, 0, 1.4); }
    k.box(this.X(-7), this.fy + 1.0, this.Z(4.35), 3.4, 0.7, 0.08, 0x14181e, 0, 0.5);
    r.solid(this.X(-7), this.fy, this.Z(3.4), 1.7, 0.18, 0.8);
    r.lamp(this.X(-7), this.fy + 2.4, this.Z(3.6), 4.0);
    // ---- fire-pit ring (east) ----
    for (let i = 0; i < 10; i++) { const a = (i / 10) * Math.PI * 2; k.prism(this.X(6 + Math.cos(a) * 0.85), this.fy, this.Z(Math.sin(a) * 0.85), 0.22, 0.4, 0x6a655c, 6); }
    k.box(this.X(6), this.fy, this.cz, 1.0, 0.22, 1.0, 0x2a2a2e);
    r.solid(this.X(6), this.fy, this.cz, 1.0, 0.11, 1.0);
    r.lamp(this.X(6), this.fy + 1.2, this.cz, 5.0);
    this.flame = new THREE.Mesh(new THREE.ConeGeometry(0.42, 1.15, 10), mats.std({ color: 0xff7a1a, emissive: 0xff5a00, emissiveIntensity: 2.2, roughness: 0.4 }));
    this.flame.position.set(this.X(6), this.fy + 0.8, this.cz); this.flame.name = 'skybar-flame'; r.group.add(this.flame);
    this.flameInner = new THREE.Mesh(new THREE.ConeGeometry(0.22, 0.7, 8), mats.basic({ color: 0xffe9a0 }));
    this.flameInner.position.set(this.X(6), this.fy + 0.62, this.cz); this.flameInner.name = 'skybar-flame-inner'; r.group.add(this.flameInner);
    // ---- 6 tables + stools ----
    const tables: [number, number][] = [[-5, -1], [-3, 1.6], [0, 2], [2, -1.6], [4, 2.2], [6.2, -3.2]];
    for (const [u, v] of tables) {
      k.box(this.X(u), this.fy, this.Z(v), 1.2, 0.75, 1.2, WOOD);
      k.box(this.X(u), this.fy + 0.75, this.Z(v), 1.35, 0.05, 1.35, 0xf2e8d8, 0, 0.3);
      k.lump(this.X(u), this.fy + 0.8, this.Z(v), 0.12, 0.14, 0.12, 0xff9ad0, 0, 1.0);
      r.solid(this.X(u), this.fy, this.Z(v), 0.6, 0.37, 0.6);
      for (const s of [-1, 1]) { k.prism(this.X(u + s * 1.05), this.fy, this.Z(v), 0.16, 0.5, BRASS, 8); r.seat(this.X(u + s * 1.05), this.fy, this.Z(v), s > 0 ? -Math.PI / 2 : Math.PI / 2); }
    }
    // ---- string lights: poles + sagging bulb strings ----
    for (const [u, v] of [[-8.2, -4.4], [0, -4.4], [8.2, -4.4], [-8.2, 4.4], [0, 4.4], [8.2, 4.4]] as [number, number][]) {
      k.prism(this.X(u), this.fy, this.Z(v), 0.07, 3.2, STEEL_D, 6);
      k.lump(this.X(u), this.fy + 3.2, this.Z(v), 0.1, 0.12, 0.1, WARM, 0, 1.4);
    }
    for (const v of [-4.4, 0, 4.4]) for (let i = 0; i <= 8; i++) {
      const u = -8.2 + i * 2.05, sag = Math.sin((i / 8) * Math.PI) * 0.38;
      k.lump(this.X(u), this.fy + 3.05 - sag, this.Z(v), 0.09, 0.11, 0.09, [WARM, NEON, CYAN][(i + v) % 3], 0, 1.7);
    }
    for (const [u, v] of [[-4, -2], [4, -2], [-4, 2], [4, 2]] as [number, number][]) r.lamp(this.X(u), this.fy + 2.9, this.Z(v), 4.4);
    this.buildGuests(r);
    r.door('swing', this.cx, this.fy, this.Z(-HD), 0, -1, 2.2, 2.6, doorMaterial(), NEON);
    r.tick = (t, dt) => this.tickRoom(t, dt);
    r.finish(new THREE.Vector3(this.cx - HW, this.fy, this.cz - HD), new THREE.Vector3(this.cx + HW, this.fy + H, this.cz + HD),
      { x: this.X(-2), y: this.fy, z: this.Z(-4.6), yaw: 0 }, { x: this.cx, z: this.Z(HD), nx: 0, nz: 1, dist: 45 });
    this.buildStreetKiosk();
    this.buildSign();
  }

  private buildGuests(r: Room) {
    const spots: [number, number, number, number][] = [
      [-2, -4.75, 0, 0], // bartender behind the bar, facing the guests
      [-7, 3.95, Math.PI, 3], // DJ on the booth behind the decks, facing the floor
      // seated: the feet are 0.27 m in front of the middle of the stool
      [-2, -3.47, Math.PI, 1], [-4.22, -1, -Math.PI / 2, 1], [-3.78, 1.6, Math.PI / 2, 1],
      [0.78, 2, -Math.PI / 2, 1], [2.78, -1.6, -Math.PI / 2, 1], [6.98, -3.2, -Math.PI / 2, 1],
      [4.4, -1.4, -0.6, 2], [5.2, 1.4, 0.6, 2], // dancers by the fire
    ];
    for (const [u, v, yaw, kind] of spots) this.guestSpots.push({ x: this.X(u), z: this.Z(v), yaw, phase: this.guestSpots.length * 1.37, kind });
    const body = new THREE.CylinderGeometry(0.22, 0.3, 1.35, 8);
    const head = new THREE.SphereGeometry(0.17, 10, 8); head.translate(0, 0.9, 0);
    const mesh = new THREE.InstancedMesh(mergeGeos([tint(body, 0xffffff), tint(head, 0xf0c8a0)], true), mats.std({ vertexColors: true, roughness: 0.75 }), spots.length);
    mesh.name = 'skybar-guests';
    spots.forEach((_, i) => mesh.setColorAt(i, this.col.setHex(GUEST_COLS[i % GUEST_COLS.length])));
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    r.group.add(mesh);
    this.guests = mesh;
    this.folk = dressPeople(mesh, 'casual', { trial: true, owner: mesh, still: () => true, act: (i) => (['work', 'sitTalk', 'dance', 'dance', 'talk'] as const)[this.guestSpots[i].kind], look: () => ({ bag: null }) });
  }

  private buildStreetKiosk() {
    const ex = new DressKit(256);
    const { x, z } = this.streetPos;
    ex.box(x, 0.18, z, 2.6, 2.6, 1.2, 0x2a2430);
    ex.box(x, 0.18, z + 0.7, 2.0, 2.2, 0.08, NEON, 0, 1.2);
    ex.box(x, 2.85, z, 2.9, 0.12, 1.5, STEEL_D);
    ex.box(x - 1.25, 0.18, z, 0.15, 2.8, 1.3, BRASS);
    ex.box(x + 1.25, 0.18, z, 0.15, 2.8, 1.3, BRASS);
    ex.lump(x, 3.1, z, 0.14, 0.14, 0.14, WARM, 0, 1.6);
    ex.flush(this.room.ext, 'skybar-kiosk', sharedDressMaterial(), 420, true);
    const kTex = this.kioskTex();
    this.kioskMat = new THREE.MeshStandardMaterial({ map: kTex, emissiveMap: kTex, emissive: 0xffffff, emissiveIntensity: 1.4, roughness: 0.4 });
    const sign = new THREE.Mesh(new THREE.PlaneGeometry(2.2, 0.55), this.kioskMat);
    sign.position.set(x, 2.45, z + 0.68); sign.name = 'skybar-kiosk-sign'; this.room.ext.add(sign);
  }

  private kioskTex() {
    return canvasTex(512, 128, (g) => {
      g.fillStyle = '#180a18'; g.fillRect(0, 0, 512, 128);
      g.font = 'bold 44px Rajdhani, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.shadowColor = '#ff3aa8'; g.shadowBlur = 14; g.fillStyle = '#ffe8f6'; g.fillText('MERIDIAN LOFT — LIFT', 256, 66);
    });
  }

  private buildSign() {
    const tex = canvasTex(720, 88, (g) => {
      g.fillStyle = '#180a18'; g.fillRect(0, 0, 720, 88);
      g.font = 'bold 42px Rajdhani, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.shadowColor = '#ff3aa8'; g.shadowBlur = 16; g.fillStyle = '#ffe8f6'; g.fillText('MERIDIAN LOFT · SKY BAR', 360, 46);
    });
    this.signMat = new THREE.MeshStandardMaterial({ map: tex, emissiveMap: tex, emissive: 0xffffff, emissiveIntensity: 1.3, roughness: 0.4 });
    const sign = new THREE.Mesh(new THREE.PlaneGeometry(10, 1.22), this.signMat);
    sign.position.set(this.cx, this.fy + 2.2, this.Z(-HD) - 0.12); sign.rotation.y = Math.PI; sign.name = 'skybar-sign'; this.room.ext.add(sign);
  }

  private tickRoom(t: number, dt: number) {
    const open = this.open();
    this.guests.visible = open;
    if (open && Math.hypot(this.game.player.position.x - this.cx, this.game.player.position.z - this.cz) < 600) {
      for (let i = 0; i < this.guestSpots.length; i++) {
        const g = this.guestSpots[i];
        this.dummy.position.set(g.x, this.fy + (g.kind === 2 ? Math.abs(Math.sin(t * 3.2 + g.phase)) * 0.12 : g.kind === 3 ? 0.41 : 0), g.z);
        this.dummy.rotation.set(0, g.yaw + (g.kind === 2 ? Math.sin(t * 1.8 + g.phase) * 0.35 : Math.sin(t * 0.6 + g.phase) * 0.1), 0);
        this.dummy.scale.setScalar(1);
        this.dummy.updateMatrix();
        this.guests.setMatrixAt(i, this.dummy.matrix);
      }
      this.guests.instanceMatrix.needsUpdate = true;
    }
    const f = 1 + Math.sin(t * 9) * 0.12;
    this.flame.scale.set(f, 1 + Math.sin(t * 11) * 0.14, f);
    this.flameInner.scale.set(1 / f, 1 + Math.sin(t * 13) * 0.1, 1 / f);
    void dt;
  }

  private endDj(pay: boolean) {
    this.djing = false; this.panel.style.display = 'none';
    if (pay && this.djHits >= DJ_HITS) {
      const amount = Math.min(300, 180 + Math.ceil(this.djLeft));
      this.game.bus.emit('cash', { amount, reason: 'skybar DJ shift' });
      this.game.bus.emit('toast', { big: 'DJ SHIFT DONE', small: `${this.djHits} hits — the roof stays moving: +${amount} dollars` });
    } else if (pay) this.game.bus.emit('toast', { big: 'DJ SHIFT OVER', small: `${this.djHits}/${DJ_HITS} hits — no pay` });
    else this.game.bus.emit('toast', { big: 'DJ SHIFT ENDED', small: 'The floor empties — no pay' });
  }

  private updateDj(dt: number) {
    this.djLeft -= dt;
    if (this.djLeft <= 0) { this.endDj(true); return; }
    this.djMarker += this.djDir * dt * 0.85;
    if (this.djMarker > 1) { this.djMarker = 1; this.djDir = -1; }
    if (this.djMarker < 0) { this.djMarker = 0; this.djDir = 1; }
    if (this.game.input.pressed('KeyE')) {
      if (Math.abs(this.djMarker - this.djZone) <= 0.16) {
        this.djHits++;
        this.game.bus.emit('toast', { big: `BEAT HIT ${this.djHits}/${DJ_HITS}`, small: this.djHits >= DJ_HITS ? 'Set complete!' : 'Keep the floor moving' });
        this.djZone = 0.25 + Math.random() * 0.5;
        if (this.djHits >= DJ_HITS) { this.endDj(true); return; }
      } else {
        this.djMisses++;
        this.game.bus.emit('toast', { big: `MISS (${this.djMisses}/${DJ_MAX_MISS})`, small: 'Press E inside the green zone' });
        if (this.djMisses >= DJ_MAX_MISS) { this.endDj(false); return; }
      }
    }
    this.pFill.style.width = `${(this.djMarker * 100).toFixed(1)}%`;
    this.pMark.style.left = `${((this.djZone - 0.16) * 100).toFixed(1)}%`;
    const body = `HITS ${this.djHits}/${DJ_HITS} · MISSES ${this.djMisses}/${DJ_MAX_MISS} · ${Math.ceil(this.djLeft)} s left — press E in the green`;
    if (body !== this.lastBody) { this.pBody.textContent = body; this.lastBody = body; }
  }

  update(dt: number) {
    const p = this.game.player.position;
    this.visible = this.room.group.visible;
    this.signMat.emissiveIntensity = 1.2 + this.game.gfx.night * 0.5;
    if (Math.hypot(p.x - this.cx, p.z - this.cz) < 150) this.game.frameBlips.push({ x: this.cx, z: this.cz, color: '#ff3aa8' });
    if (this.djing) {
      if (Math.hypot(p.x - this.cx, p.z - this.cz) > 600 || this.game.player.vehicle || !this.open()) { this.endDj(false); return; }
      this.updateDj(dt);
      this.hint.style.opacity = '0';
      return;
    }
    if (this.game.player.vehicle) { this.hint.style.opacity = '0'; return; }
    // deck interactions (3D distance: the street below must never trigger them)
    if (this.d3(this.barPos.x, this.barPos.z) < 2.6) {
      this.hint.textContent = !this.open() ? 'MERIDIAN LOFT — CLOSED (18:00-02:00)' : this.game.time < this.cocktailUntil ? 'COCKTAIL — ON COOLDOWN' : `E — Cocktail · ${COCKTAIL} dollars · +20 HP`;
      this.hint.style.opacity = '1';
      if (this.game.input.pressed('KeyE') && this.game.time >= this.cocktailUntil && this.open()) {
        if (this.game.player.cash < COCKTAIL) this.game.bus.emit('toast', { big: 'MERIDIAN LOFT', small: `A cocktail is ${COCKTAIL} dollars` });
        else {
          this.game.bus.emit('cash', { amount: -COCKTAIL, reason: 'skybar cocktail' });
          this.game.player.health = Math.min((this.game.player as any).maxHealth ?? 100, this.game.player.health + 20);
          this.cocktailUntil = this.game.time + 30;
          this.game.bus.emit('toast', { big: 'COCKTAIL SERVED', small: '+20 HP — the city sparkles below' });
        }
      }
      return;
    }
    if (this.d3(this.djPos.x, this.djPos.z) < 2.6) {
      this.hint.textContent = this.open() ? 'E — DJ shift (5 min, 8 beats, 150-300 dollars)' : 'DJ BOOTH — CLOSED (18:00-02:00)';
      this.hint.style.opacity = '1';
      if (this.game.input.pressed('KeyE') && this.open()) {
        this.djing = true; this.djLeft = DJ_TIME; this.djHits = 0; this.djMisses = 0; this.djMarker = 0; this.djDir = 1; this.djZone = 0.5;
        this.pTitle.textContent = 'DJ SHIFT — MERIDIAN LOFT';
        this.panel.style.display = 'block';
        this.game.bus.emit('toast', { big: 'DJ SHIFT STARTED', small: 'Hit E in the green zone 8 times — 3 misses ends it' });
      }
      return;
    }
    if (p.y > this.fy - 3 && this.d3(this.cx, this.cz - 4) < 2.4) {
      this.hint.textContent = 'E — Take the lift down';
      this.hint.style.opacity = '1';
      if (this.game.input.pressed('KeyE')) {
        this.game.player.teleport(new THREE.Vector3(this.streetPos.x, 0.2, this.streetPos.z + 2.5));
        this.game.bus.emit('toast', { big: 'LIFT DOWN', small: 'Back on the street below the Meridian' });
      }
      return;
    }
    // street lift kiosk
    if (p.y < 5 && this.dz(this.streetPos.x, this.streetPos.z) < 2.6) {
      this.hint.textContent = this.open() ? 'E — Lift up to the Meridian Loft sky bar' : 'MERIDIAN LOFT — LIFT CLOSED (18:00-02:00)';
      this.hint.style.opacity = '1';
      if (this.game.input.pressed('KeyE') && this.open()) {
        this.game.player.teleport(new THREE.Vector3(this.cx, this.fy + 0.2, this.cz - 3.5));
        this.game.bus.emit('toast', { big: 'LIFT UP', small: `Welcome to the Meridian Loft — ${this.roofName}` });
      }
      return;
    }
    this.hint.style.opacity = '0';
  }
}

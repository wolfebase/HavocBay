/**
 * S363 — The Meridian Atrium: a 28 x 20 m three-floor tower at (287, 205). Ground floor marble
 * lobby with a check-in desk, floor 2 (9 m up) a casino with 4 blackjack tables, 2 roulette
 * wheels and 8 instanced slot machines, floor 3 (18 m up) a speakeasy roof bar with string
 * lights and a glass balustrade. A working elevator (press E at the call panel: 6 s ride,
 * player teleported with the car) cycles lobby -> casino -> roof. Play: blackjack (hit /
 * stand / double), roulette (37 pockets: numbers / red-black / odd-even) and slots (1-in-20
 * three-of-a-kind) from one DOM panel, stakes 10-500 dollars via the cash bus event; the
 * roof bar sells 12-dollar cocktails (+20 HP) and the speakeasy door takes the password
 * TIDE for 10 minutes of double payouts (3 wrong guesses lock it 60 s). One merged DressKit
 * mesh + one InstancedMesh for slots + one for patrons + a live elevator car and 2 wheels.
 * Open 12:00-02:00. debug() for the on-air test.
 */
import { mats } from '../render/Mats';
import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import type { Game, System } from '../core/Game';
import { DressKit, sharedDressMaterial } from './DressKit';
import { dressPeople, type Crowd } from '../render/PeopleKit';
import { canvasTex } from './Materials';

const CX = 287, CZ = 205, W = 28, D = 20, FY = 0.18;
const FLOORS = [FY, 9, 18];
const FH = 3.6;
const EX = CX - 11.5, EZ = CZ - 6, EW = 2.4, ED = 2.8;
const RIDE = 6;
const REDS = new Set([1, 3, 5, 7, 9, 12, 14, 16, 18, 19, 21, 23, 25, 27, 30, 32, 34, 36]);
const SYMBOLS = ['7', 'BAR', 'CROWN', 'DIAMOND', 'HEART', 'STAR'];
const STAKES = [10, 25, 50, 100, 250, 500];
const GOLD = 0xc9a227, MARBLE = 0xd8d2c4, MARBLE2 = 0xb8b0a0, CARPET = 0x3a1420, CARPET2 = 0x2a0f18,
  GREEN = 0x1f6b4a, WOOD = 0x6a4a2a, TEAL = 0x1f7a72, DARK = 0x1c1e22, WALL = 0x8a7a62, ROOFW = 0x2a2e36;

interface Station { kind: 'blackjack' | 'roulette' | 'slots'; x: number; y: number; z: number; label: string; }

export class RoomTowerAtrium implements System {
  private group = new THREE.Group();
  private hint: HTMLDivElement;
  private panel: HTMLDivElement;
  private panelTitle: HTMLDivElement;
  private panelBody: HTMLDivElement;
  private panelStatus: HTMLDivElement;
  private car = new THREE.Group();
  private wheels: THREE.Mesh[] = [];
  private doorPivot = new THREE.Group();
  private doorCol!: RAPIER.Collider;
  private doorOpen = 0;
  private speakPivot = new THREE.Group();
  private speakCol!: RAPIER.Collider;
  private speakOpen = 0;
  private blockers: RAPIER.Collider[] = [];
  private slots!: THREE.InstancedMesh;
  private patrons!: THREE.InstancedMesh;
  private folk: Crowd | null = null; // real people, see docs/COOKBOOK.md R25
  private patPos: [number, number, number, number, number][] = [];
  private casinoLight = new THREE.PointLight(0xffd9a0, 0, 22, 1.6);
  private roofLight = new THREE.PointLight(0xffc98a, 0, 22, 1.6);
  private signMat!: THREE.MeshStandardMaterial;
  private stations: Station[] = [];
  private openStation: Station | null = null;
  private stake = 50;
  private spinT = 0;
  private spinResult = 0;
  private spinWheel = -1;
  private pendingRoulette: { stake: number; bet: number | string } | null = null;
  private bjPlayer: number[] = []; private bjDealer: number[] = [];
  private bjPhase: 'bet' | 'play' | 'done' = 'bet'; private bjStake = 0; private bjDone = false;
  private slotT = 0; private slotPending = 0;
  private carFloor = 0; private riding = false; private rideT = 0; private fromFloor = 0; private rides = 0;
  private cocktailCdUntil = 0; private doubleUntil = 0; private speakWrong = 0; private speakLockUntil = 0;
  private sessionNet = 0;
  private visible = false;
  private _m = new THREE.Matrix4(); private _q = new THREE.Quaternion(); private _v = new THREE.Vector3(); private _s = new THREE.Vector3(1, 1, 1);

  constructor(private game: Game) {
    (game as any).atrium = this;
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffe9c4;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    this.panel = document.createElement('div');
    this.panel.style.cssText = 'position:fixed;left:50%;top:50%;transform:translate(-50%,-50%);width:430px;max-height:82vh;overflow:auto;background:rgba(14,10,16,.96);border:1px solid #c9a227;border-radius:10px;padding:16px 18px;color:#ffe9c4;font-family:Rajdhani,sans-serif;z-index:40;display:none;box-shadow:0 0 34px rgba(201,162,39,.35)';
    this.panelTitle = document.createElement('div');
    this.panelTitle.style.cssText = 'font-size:24px;font-weight:800;letter-spacing:2px;text-align:center;margin-bottom:6px;color:#ffd76a';
    this.panelBody = document.createElement('div');
    this.panelBody.style.cssText = 'font-size:17px;line-height:1.5;text-align:center;min-height:52px';
    this.panelStatus = document.createElement('div');
    this.panelStatus.style.cssText = 'font-size:14px;color:#ffb0a0;text-align:center;min-height:18px;margin-top:4px';
    const close = document.createElement('button');
    close.textContent = 'CLOSE';
    close.style.cssText = 'display:block;margin:12px auto 0;padding:7px 22px;background:#3a1420;color:#ffe9c4;border:1px solid #c9a227;border-radius:6px;font-family:Rajdhani,sans-serif;font-weight:700;cursor:pointer';
    close.addEventListener('click', () => this.closePanel());
    this.panel.append(this.panelTitle, this.panelBody, this.panelStatus, close);
    (document.getElementById('ui') ?? document.body).appendChild(this.panel);
    this.build();
    this.group.visible = false;
    this.game.gfx.scene.add(this.group);
  }

  debug() {
    const tod = this.game.gfx.timeOfDay;
    return { active: tod >= 12 || tod < 2, visible: this.visible, x: CX, z: CZ, floor: this.carFloor, riding: this.riding,
      rides: this.rides, players: this.patPos.length, slots: this.stations.filter((s) => s.kind === 'slots').length,
      doublePayout: this.game.time < this.doubleUntil, sessionNet: this.sessionNet, tod: +tod.toFixed(2) };
  }

  private X(u: number) { return CX + u; }
  private Z(v: number) { return CZ + v; }
  private open() { const t = this.game.gfx.timeOfDay; return t >= 12 || t < 2; }
  private doubled() { return this.game.time < this.doubleUntil; }
  private solid(x: number, y: number, z: number, hx: number, hy: number, hz: number) {
    return this.game.world.createCollider(RAPIER.ColliderDesc.cuboid(hx, hy, hz).setTranslation(x, y + hy, z).setFriction(0.8));
  }

  private build() {
    const k = new DressKit(256);
    const HW = W / 2, HD = D / 2;
    for (let f = 0; f < 3; f++) {
      const y = FLOORS[f];
      // floor slab (tiles: marble lobby, red carpet casino, wood roof deck)
      const tile = f === 0 ? 1.4 : 1.2;
      for (let x = -HW + tile / 2; x < HW - 0.1; x += tile) for (let z = -HD + tile / 2; z < HD - 0.1; z += tile) {
        const c = f === 0 ? ((Math.round((x + HW) / tile) + Math.round((z + HD) / tile)) % 2 ? MARBLE : MARBLE2)
          : f === 1 ? ((Math.round((x + HW) / tile) + Math.round((z + HD) / tile)) % 2 ? CARPET : CARPET2) : WOOD;
        k.box(x, y - 0.06, z, tile - 0.04, 0.06, tile - 0.04, c);
      }
      if (f > 0) this.solid(CX, y - 0.06, CZ, HW, 0.03, HD);
      // perimeter walls (north wall split for the ground door)
      for (const s of [-1, 1]) k.box(this.X(s * HW), y, CZ, 0.15, FH, D, f === 2 ? ROOFW : WALL);
      for (const s of [-1, 1]) k.box(this.X(s * 6.4), y, this.Z(-HD), 7.6, FH, 0.15, f === 2 ? ROOFW : WALL);
      k.box(CX, y + 2.6, this.Z(-HD), 2.4, FH - 2.6, 0.15, f === 2 ? ROOFW : WALL);
      if (f > 0) k.box(CX, y, this.Z(-HD), 12.8, FH, 0.15, f === 2 ? ROOFW : WALL);
      k.box(CX, y, this.Z(HD), W, FH, 0.15, f === 2 ? ROOFW : WALL);
      if (f > 0) { // ceiling = next floor slab base + a dark beam band
        k.box(CX, y + FH, CZ, W, 0.12, D, 0x4a4238);
      }
      this.solid(this.X(-HW), y, CZ, 0.08, FH / 2, HD);
      this.solid(this.X(HW), y, CZ, 0.08, FH / 2, HD);
      this.solid(this.X(-6.4), y, this.Z(-HD), 3.8, FH / 2, 0.08);
      this.solid(this.X(6.4), y, this.Z(-HD), 3.8, FH / 2, 0.08);
      if (f > 0) this.solid(CX, y, this.Z(-HD), 6.4, FH / 2, 0.08);
      this.solid(CX, y, this.Z(HD), HW, FH / 2, 0.08);
      // lamps: glowing strips along the walls
      for (const s of [-1, 1]) { k.box(this.X(s * (HW - 0.12)), y + 2.9, CZ, 0.03, 0.06, D - 0.6, 0xffd76a, 0, 1.5); }
      k.box(CX, y + 2.9, this.Z(-HD + 0.12), W - 0.4, 0.06, 0.03, f === 1 ? 0xff3aa8 : 0x36d8ff, 0, 1.4);
      if (f === 0) { // lobby: check-in desk, sofas, plants
        k.box(this.X(5), y, this.Z(HD - 1.1), 4.4, 1.05, 0.7, WOOD); k.box(this.X(5), y + 1.05, this.Z(HD - 1.1), 4.5, 0.05, 0.75, 0xe8dcc0);
        this.solid(this.X(5), y, this.Z(HD - 1.1), 2.2, 0.53, 0.36);
        for (const [u, v] of [[-4, -4], [4, -4], [-9, 5], [9, 5]] as [number, number][]) { k.box(this.X(u), y, this.Z(v), 2.4, 0.45, 0.9, TEAL); k.box(this.X(u), y + 0.45, this.Z(v), 2.4, 0.4, 0.9, 0x2f8a80); }
        for (const [u, v] of [[-10, -6], [10, -6], [-10, 6]] as [number, number][]) { k.prism(this.X(u), y, this.Z(v), 0.16, 0.7, 0x5a3a22, 6); k.lump(this.X(u), y + 0.75, this.Z(v), 0.5, 0.55, 0.5, 0x3a7a34, 0, 0); }
      }
      if (f === 1) { // casino: 4 blackjack tables (east), 2 roulette (west)
        for (let i = 0; i < 4; i++) {
          const u = 8.6, v = -6.6 + i * 4.4;
          k.box(this.X(u), y, this.Z(v), 3.6, 0.78, 1.5, 0x3a2618); k.prism(this.X(u), y + 0.78, this.Z(v), 1.5, 0.06, GREEN, 16);
          k.box(this.X(u - 1.3), y + 0.84, this.Z(v - 0.3), 0.35, 0.02, 0.5, 0xffffff); k.box(this.X(u + 1.3), y + 0.84, this.Z(v + 0.3), 0.35, 0.02, 0.5, 0xffffff);
          this.solid(this.X(u), y, this.Z(v), 1.8, 0.39, 0.75);
          this.stations.push({ kind: 'blackjack', x: this.X(u - 1.6), y, z: this.Z(v), label: `Blackjack ${i + 1}` });
          this.patPos.push([this.X(u), y, this.Z(v + 1.1), Math.PI, i * 1.7]);
        }
        for (let i = 0; i < 2; i++) {
          const u = -8.6, v = i ? 3.6 : -3.6;
          k.box(this.X(u), y, this.Z(v), 2.2, 0.8, 2.2, 0x4a2a18); k.prism(this.X(u), y + 0.8, this.Z(v), 1.15, 0.07, GREEN, 20);
          const wheel = new THREE.Mesh(new THREE.CylinderGeometry(0.52, 0.52, 0.18, 28), mats.std({ color: 0xd8d4c8, roughness: 0.3, metalness: 0.4 }));
          wheel.position.set(this.X(u), y + 0.95, this.Z(v)); wheel.name = 'atrium-wheel'; this.group.add(wheel); this.wheels.push(wheel);
          this.solid(this.X(u), y, this.Z(v), 1.1, 0.4, 1.1);
          this.stations.push({ kind: 'roulette', x: this.X(u + 1.5), y, z: this.Z(v), label: i ? 'Roulette 2' : 'Roulette 1' });
          this.patPos.push([this.X(u + 1.5), y, this.Z(v + 0.9), -Math.PI / 2, i * 2.3]); // beside the place where the player stands
        }
        // chip stacks on the tables (glow dots)
        for (const u of [-9.6, -7.6, 7.6, 9.6]) for (const v of [-6.6, -2.2, 2.2, 6.6]) k.prism(this.X(u), y + 0.85, this.Z(v), 0.13, 0.12, GOLD, 10);
      }
      if (f === 2) { // roof bar: 4 m bar (north), 6 tables, string lights, balustrade
        k.box(this.X(-4), y, this.Z(-HD + 1.1), 4.4, 1.05, 0.7, WOOD); k.box(this.X(-4), y + 1.05, this.Z(-HD + 1.1), 4.5, 0.05, 0.75, 0xe8dcc0);
        this.solid(this.X(-4), y, this.Z(-HD + 1.1), 2.2, 0.53, 0.36);
        for (let i = 0; i < 6; i++) {
          const u = -8 + (i % 3) * 8, v = i < 3 ? 1.5 : 6.5;
          k.prism(this.X(u), y, this.Z(v), 0.05, 0.72, DARK, 6); k.prism(this.X(u), y + 0.72, this.Z(v), 0.55, 0.05, 0xffffff, 12, 0.3);
          this.patPos.push([this.X(u + 0.8), y, this.Z(v), -Math.PI / 2, i * 1.3]);
        }
        for (let i = 0; i <= 12; i++) { const t = i / 12; k.box(this.X(-HW + 1 + t * (W - 2)), y + 3.2 - Math.sin(t * Math.PI) * 0.4, this.Z(-4), 0.06, 0.06, 0.06, 0xffd9a0, 0, 2.2); }
        for (let i = 0; i <= 12; i++) { const t = i / 12; k.box(this.X(-HW + 1 + t * (W - 2)), y + 3.2 - Math.sin(t * Math.PI) * 0.4, this.Z(4), 0.06, 0.06, 0.06, 0x36d8ff, 0, 1.6); }
        // speakeasy door in the north wall (east end), opens only via password
        k.box(this.X(11), y, this.Z(-HD), 1.8, FH, 0.15, GOLD, 0, 0.8);
        this.solid(this.X(11), y, this.Z(-HD), 0.9, FH / 2, 0.08);
      }
    }
    // exterior: tower shell above roof + parapet + beacon + sign
    k.box(CX, FLOORS[2] + FH, CZ, W + 0.3, 0.2, D + 0.3, 0x3a3a40);
    for (const s of [-1, 1]) { k.box(this.X(s * (HW + 0.06)), FLOORS[2] + FH + 0.2, CZ, 0.2, 0.5, D + 0.3, GOLD); k.box(CX, FLOORS[2] + FH + 0.2, this.Z(s * (HD + 0.06)), W + 0.3, 0.5, 0.2, GOLD); }
    k.prism(CX, FLOORS[2] + FH + 0.45, CZ, 0.1, 0.6, 0xff2233, 8, 2.0);
    // elevator shaft enclosure (south opening per floor) + call panels
    for (const s of [-1, 1]) { k.box(EX + s * EW / 2, FY, EZ, 0.12, FLOORS[2] + FH + 0.2, ED, 0x9aa4ac); this.solid(EX + s * EW / 2, FY, EZ, 0.07, (FLOORS[2] + FH + 0.2) / 2, ED / 2); }
    k.box(EX, FY, EZ - ED / 2, EW, FLOORS[2] + FH + 0.2, 0.12, 0x9aa4ac);
    this.solid(EX, FY, EZ - ED / 2, EW / 2, (FLOORS[2] + FH + 0.2) / 2, 0.07);
    for (const f of [0, 1, 2]) {
      k.box(EX, FLOORS[f] + 1.5, EZ + ED / 2 + 0.06, 0.4, 0.3, 0.03, 0xffd76a, 0, 1.8);
      const b = this.solid(EX, FLOORS[f], EZ + ED / 2, 0.85, 1.3, 0.06);
      this.blockers.push(b);
      if (f !== 0) k.box(EX - 0.85, FLOORS[f], EZ + ED / 2, 0.7, FH, 0.12, 0x9aa4ac);
      if (f !== 2) k.box(EX + 0.85, FLOORS[f], EZ + ED / 2, 0.7, FH, 0.12, 0x9aa4ac);
    }
    // slots: one InstancedMesh along the casino south wall
    const slotGeo = new THREE.BoxGeometry(1.4, 1.9, 0.8);
    const slotMat = mats.std({ roughness: 0.4, metalness: 0.3 });
    this.slots = new THREE.InstancedMesh(slotGeo, slotMat, 8);
    const col = new THREE.Color();
    for (let i = 0; i < 8; i++) {
      const u = -9.5 + i * 2.7, v = HD - 1.2;
      this._q.setFromEuler(new THREE.Euler(0, 0, 0));
      this._m.compose(this._v.set(this.X(u), FLOORS[1] + 0.95, this.Z(v)), this._q, this._s);
      this.slots.setMatrixAt(i, this._m);
      this.slots.setColorAt(i, col.setHex(i % 2 ? 0xff3aa8 : 0xffd76a));
      this.solid(this.X(u), FLOORS[1], this.Z(v), 0.7, 0.95, 0.4);
      this.stations.push({ kind: 'slots', x: this.X(u), y: FLOORS[1], z: this.Z(v - 1.2), label: `Slots ${i + 1}` });
    }
    if (this.slots.instanceColor) this.slots.instanceColor.needsUpdate = true;
    this.slots.name = 'atrium-slots'; this.group.add(this.slots);
    // lobby guests
    for (let i = 0; i < 6; i++) this.patPos.push([this.X(-8 + i * 3.2), FY, this.Z(-3 + (i % 2) * 5), i * 0.9, i * 1.1]);
    // patrons: one InstancedMesh of capsule figures
    this.patrons = new THREE.InstancedMesh(new THREE.CapsuleGeometry(0.32, 0.95, 3, 8), mats.std({ roughness: 0.8 }), this.patPos.length);
    const pcols = [0x2456a8, 0xc2262c, 0x1f6b4a, 0xd8c8a0, 0x4a2a6a, 0x8a5a34];
    for (let i = 0; i < this.patPos.length; i++) {
      const [x, y, z, yaw] = this.patPos[i];
      this._q.setFromEuler(new THREE.Euler(0, yaw, 0));
      this._m.compose(this._v.set(x, y + 0.85, z), this._q, this._s);
      this.patrons.setMatrixAt(i, this._m);
      this.patrons.setColorAt(i, col.setHex(pcols[i % pcols.length]));
    }
    if (this.patrons.instanceColor) this.patrons.instanceColor.needsUpdate = true;
    this.patrons.name = 'atrium-patrons'; this.group.add(this.patrons);
    this.folk = dressPeople(this.patrons, 'casual', { trial: true, owner: this.patrons, still: () => true, y: -0.85, act: (i) => (i % 3 ? 'talk' : 'stand'), look: () => ({ bag: null }) });
    // glass balustrade on the roof south edge (one transparent mesh)
    const glass = new THREE.Mesh(new THREE.BoxGeometry(W - 1, 1.0, 0.03), mats.std({ color: 0x9ab8c4, transparent: true, opacity: 0.25, roughness: 0.1, metalness: 0.5, depthWrite: false }));
    glass.position.set(CX, FLOORS[2] + 0.5, this.Z(HD - 0.4)); glass.name = 'atrium-balustrade'; this.group.add(glass);
    // elevator car (live mesh)
    const carMat = mats.std({ color: 0xb8bec4, roughness: 0.35, metalness: 0.6 });
    const body = new THREE.Mesh(new THREE.BoxGeometry(EW - 0.16, 2.3, ED - 0.16), carMat); body.position.y = 1.15; this.car.add(body);
    const doors = new THREE.Mesh(new THREE.BoxGeometry(1.6, 2.1, 0.06), mats.std({ color: 0xd8dde2, roughness: 0.3, metalness: 0.7 }));
    doors.position.set(0, 1.08, ED / 2 - 0.08); this.car.add(doors);
    const ceil = new THREE.Mesh(new THREE.BoxGeometry(1.6, 0.05, 1.9), mats.std({ color: 0xfff4d0, emissive: 0xffd9a0, emissiveIntensity: 1.4 }));
    ceil.position.y = 2.32; this.car.add(ceil);
    this.car.position.set(EX, FY, EZ); this.car.name = 'atrium-elevator'; this.group.add(this.car);
    // ground entrance door (north wall)
    const dg = new THREE.BoxGeometry(2.4, 2.58, 0.05).translate(1.2, 1.29, 0);
    this.doorPivot.add(new THREE.Mesh(dg, mats.std({ color: GOLD, roughness: 0.35, metalness: 0.5 })));
    this.doorPivot.position.set(this.X(-1.2), FY, this.Z(-HD));
    this.group.add(this.doorPivot);
    this.doorCol = this.solid(CX, FY, this.Z(-HD), 1.2, 1.3, 0.06);
    // speakeasy door leaf (roof, east of the bar)
    const sg = new THREE.BoxGeometry(1.6, 2.3, 0.05).translate(0.8, 1.15, 0);
    this.speakPivot.add(new THREE.Mesh(sg, mats.std({ color: 0x2a1a2a, roughness: 0.4, metalness: 0.3 })));
    this.speakPivot.position.set(this.X(10.2), FLOORS[2], this.Z(-HD));
    this.group.add(this.speakPivot);
    this.speakCol = this.solid(this.X(11), FLOORS[2], this.Z(-HD), 0.9, 1.15, 0.06);
    this.casinoLight.position.set(CX, FLOORS[1] + 3.2, CZ); this.roofLight.position.set(CX, FLOORS[2] + 3.2, CZ);
    this.group.add(this.casinoLight, this.roofLight);
    k.flush(this.group, 'meridian-atrium', sharedDressMaterial(), 420, true);
    const signTex = canvasTex(640, 80, (g) => {
      g.fillStyle = '#0a1018'; g.fillRect(0, 0, 640, 80);
      g.font = 'bold 46px Rajdhani, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.shadowColor = '#ffd76a'; g.shadowBlur = 16; g.fillStyle = '#fff3c4'; g.fillText('THE MERIDIAN ATRIUM', 320, 42);
    });
    this.signMat = new THREE.MeshStandardMaterial({ map: signTex, emissiveMap: signTex, emissive: 0xffffff, emissiveIntensity: 1.1, roughness: 0.4 });
    const sign = new THREE.Mesh(new THREE.PlaneGeometry(12, 1.5), this.signMat);
    sign.position.set(CX, FLOORS[2] + FH + 1.0, this.Z(-HD) - 0.15); sign.rotation.y = Math.PI;
    sign.name = 'atrium-sign'; this.group.add(sign);
  }

  private btn(label: string, fn: () => void) {
    const b = document.createElement('button');
    b.textContent = label;
    b.style.cssText = 'padding:7px 12px;margin:3px;background:#2a1420;color:#ffe9c4;border:1px solid #c9a227;border-radius:6px;font-family:Rajdhani,sans-serif;font-weight:700;cursor:pointer';
    b.addEventListener('click', fn);
    this.panelBody.appendChild(b);
    return b;
  }
  private takeStake(): boolean {
    if (this.game.player.cash < this.stake) { this.game.bus.emit('toast', { big: 'THE MERIDIAN', small: `You need ${this.stake} dollars` }); return false; }
    this.game.bus.emit('cash', { amount: -this.stake, reason: 'atrium stake' });
    this.sessionNet -= this.stake;
    return true;
  }
  private pay(amount: number, label: string) {
    if (amount > 0) this.game.bus.emit('cash', { amount, reason: 'atrium win' });
    this.sessionNet += amount;
    this.game.bus.emit('toast', { big: label, small: amount > 0 ? `You won ${amount} dollars` : 'The house takes it' });
  }
  private openPanel(st: Station) {
    this.openStation = st; this.bjPhase = 'bet'; this.bjDone = false;
    this.panel.style.display = 'block';
    this.panelBody.innerHTML = '';
    if (st.kind === 'roulette') {
      this.panelTitle.textContent = 'ROULETTE';
      this.showStakeRow();
      this.btn('RED (1:1)', () => this.spinRoulette('red')); this.btn('BLACK (1:1)', () => this.spinRoulette('black'));
      this.btn('ODD (1:1)', () => this.spinRoulette('odd')); this.btn('EVEN (1:1)', () => this.spinRoulette('even'));
      for (let n = 1; n <= 36; n++) this.btn(String(n), () => this.spinRoulette(n));
      this.panelStatus.textContent = `Pick a bet — stake ${this.stake} dollars is taken when the wheel spins${this.doubled() ? ' · DOUBLE PAYOUT' : ''}`;
    } else if (st.kind === 'blackjack') {
      this.panelTitle.textContent = 'BLACKJACK';
      this.showStakeRow();
      this.btn('DEAL', () => this.dealBlackjack());
      this.panelStatus.textContent = 'Deal, then hit, stand or double. Blackjack pays 3:2';
    } else {
      this.panelTitle.textContent = 'SLOTS';
      this.showStakeRow();
      this.btn('SPIN', () => this.spinSlots());
      this.panelStatus.textContent = `Three of a kind pays 12x, hits about 1 in 20${this.doubled() ? ' · DOUBLE PAYOUT' : ''}`;
    }
  }
  private showStakeRow() {
    this.panelBody.innerHTML = '';
    this.panelBody.appendChild(document.createTextNode('Stake: '));
    for (const s of STAKES) { const b = this.btn(`${s}`, () => { this.stake = s; if (this.openStation) this.openPanel(this.openStation); }); b.style.borderColor = s === this.stake ? '#ffd76a' : '#c9a227'; }
    this.panelBody.appendChild(document.createElement('br'));
    this.panelStatus.textContent = `Stake ${this.stake} dollars · session net ${this.sessionNet} dollars`;
  }
  private closePanel() { this.panel.style.display = 'none'; this.openStation = null; this.bjPhase = 'bet'; }
  private spinRoulette(bet: number | string) {
    if (this.spinT > 0 || !this.takeStake()) return;
    this.spinResult = 1 + Math.floor(Math.random() * 36);
    this.pendingRoulette = { stake: this.stake, bet };
    this.spinWheel = this.openStation?.label === 'Roulette 2' ? 1 : 0;
    this.spinT = 2.4; this.panelStatus.textContent = 'Wheel spinning...';
  }
  private settleRoulette() {
    const pr = this.pendingRoulette; if (!pr) return; this.pendingRoulette = null;
    const n = this.spinResult, isRed = REDS.has(n);
    let payout = 0;
    if (typeof pr.bet === 'number') payout = pr.bet === n ? pr.stake * 36 : 0;
    else if (pr.bet === 'red') payout = isRed ? pr.stake * 2 : 0;
    else if (pr.bet === 'black') payout = !isRed ? pr.stake * 2 : 0;
    else if (pr.bet === 'odd') payout = n % 2 === 1 ? pr.stake * 2 : 0;
    else payout = n % 2 === 0 ? pr.stake * 2 : 0;
    if (payout > 0 && this.doubled()) payout *= 2;
    this.panelBody.innerHTML = '';
    this.panelBody.appendChild(document.createTextNode(`The wheel lands on ${n} ${isRed ? 'RED' : 'BLACK'}`));
    this.panelBody.appendChild(document.createElement('br'));
    this.pay(payout, payout > 0 ? 'WINNER' : 'HOUSE TAKES IT');
    this.panelStatus.textContent = payout > 0 ? `Paid ${payout} dollars on ${pr.bet}` : `Lost ${pr.stake} dollars on ${pr.bet}`;
  }
  private cardVal(cards: number[]) { let v = 0, aces = 0; for (const c of cards) { v += c; if (c === 11) aces++; } while (v > 21 && aces > 0) { v -= 10; aces--; } return v; }
  private drawCard() { const r = Math.floor(Math.random() * 13) + 1; return r === 1 ? 11 : Math.min(r, 10); }
  private dealBlackjack() {
    if (this.bjPhase === 'play' || !this.takeStake()) return;
    this.bjStake = this.stake;
    this.bjPlayer = [this.drawCard(), this.drawCard()]; this.bjDealer = [this.drawCard(), this.drawCard()];
    this.bjPhase = this.cardVal(this.bjPlayer) === 21 ? 'done' : 'play';
    this.bjDone = false; this.renderBlackjack();
    if (this.cardVal(this.bjPlayer) === 21) this.finishBlackjack(true);
  }
  private renderBlackjack() {
    this.panelBody.innerHTML = '';
    this.panelBody.appendChild(document.createTextNode(`You: ${this.bjPlayer.join(' ')} = ${this.cardVal(this.bjPlayer)}`));
    this.panelBody.appendChild(document.createElement('br'));
    this.panelBody.appendChild(document.createTextNode(this.bjPhase === 'play' ? `Dealer: ${this.bjDealer[0]} ?` : `Dealer: ${this.bjDealer.join(' ')} = ${this.cardVal(this.bjDealer)}`));
    this.panelBody.appendChild(document.createElement('br'));
    if (this.bjPhase === 'play') { this.btn('HIT', () => { this.bjPlayer.push(this.drawCard()); if (this.cardVal(this.bjPlayer) > 21) this.finishBlackjack(false); else this.renderBlackjack(); });
      this.btn('STAND', () => this.finishBlackjack(false));
      this.btn('DOUBLE', () => { if (this.game.player.cash < this.bjStake) return; this.game.bus.emit('cash', { amount: -this.bjStake, reason: 'blackjack double' }); this.sessionNet -= this.bjStake; this.bjStake *= 2; this.bjPlayer.push(this.drawCard()); this.finishBlackjack(false); }); }
    else this.btn('DEAL AGAIN', () => { this.bjPhase = 'bet'; this.dealBlackjack(); });
  }
  private finishBlackjack(blackjack: boolean) {
    if (this.bjPhase === 'done' && this.bjDone) return;
    this.bjDone = true; this.bjPhase = 'done';
    while (this.cardVal(this.bjDealer) < 17) this.bjDealer.push(this.drawCard());
    const pv = this.cardVal(this.bjPlayer), dv = this.cardVal(this.bjDealer);
    let payout = 0;
    if (pv <= 21 && blackjack && pv === 21) payout = Math.floor(this.bjStake * 2.5);
    else if (pv <= 21 && (dv > 21 || pv > dv)) payout = this.bjStake * 2;
    else if (pv <= 21 && pv === dv) payout = this.bjStake;
    if (payout > this.bjStake && this.doubled()) payout *= 2;
    this.renderBlackjack();
    this.pay(payout, payout > this.bjStake ? 'BLACKJACK!' : payout === this.bjStake ? 'PUSH' : 'HOUSE TAKES IT');
    this.panelStatus.textContent = payout === 0 ? `Lost ${this.bjStake} dollars` : `Paid ${payout} dollars`;
  }
  private spinSlots() {
    if (this.slotT > 0 || !this.takeStake()) return;
    this.slotPending = this.stake; this.slotT = 0.9; this.panelStatus.textContent = 'Spinning...';
  }
  private settleSlots() {
    const win = Math.random() < 1 / 20;
    const sym = SYMBOLS[Math.floor(Math.random() * SYMBOLS.length)];
    const reels = win ? [sym, sym, sym] : [SYMBOLS[0], SYMBOLS[1], SYMBOLS[2]].sort(() => Math.random() - 0.5);
    let payout = win ? this.slotPending * 12 : 0;
    if (win && this.doubled()) payout *= 2;
    this.panelBody.innerHTML = '';
    this.panelBody.appendChild(document.createTextNode(`${reels[0]} | ${reels[1]} | ${reels[2]}`));
    this.panelBody.appendChild(document.createElement('br'));
    this.pay(payout, win ? 'JACKPOT!' : 'HOUSE TAKES IT');
    this.panelStatus.textContent = win ? `Three ${sym} — paid ${payout} dollars` : 'No match';
  }
  private startRide() {
    if (this.riding) return;
    this.fromFloor = this.carFloor;
    this.carFloor = (this.carFloor + 1) % 3;
    this.riding = true; this.rideT = 0; this.rides++;
    this.game.player.frozen = true;
    this.game.bus.emit('toast', { big: 'ELEVATOR', small: `Riding to floor ${['LOBBY', 'CASINO', 'ROOF BAR'][this.carFloor]} — 6 seconds` });
  }
  private endRide() {
    this.riding = false;
    this.game.player.teleport(new THREE.Vector3(EX + 1.9, FLOORS[this.carFloor], EZ + 2.1));
    this.game.player.frozen = false;
    this.game.bus.emit('toast', { big: ['LOBBY', 'CASINO FLOOR', 'ROOF BAR'][this.carFloor], small: 'Elevator doors open. Enjoy the view.' });
  }

  update(dt: number) {
    const p = this.game.player.position;
    const cam = this.game.gfx.camera.position;
    const nearCam = Math.hypot(cam.x - CX, cam.z - CZ) < 600;
    if (!nearCam) {
      if (this.visible) { this.visible = false; this.group.visible = false; this.hint.style.opacity = '0'; if (this.panel.style.display === 'block') this.closePanel(); }
      return;
    }
    if (!this.visible) { this.visible = true; this.group.visible = true; }
    if (Math.hypot(p.x - CX, p.z - CZ) < 150) this.game.frameBlips.push({ x: CX, z: CZ, color: '#ffd76a' });
    const night = this.game.gfx.night;
    this.casinoLight.intensity = 0.2 + night * 2.2; this.roofLight.intensity = 0.2 + night * 2.2;
    this.signMat.emissiveIntensity = 0.4 + night * 1.2;
    // elevator
    if (this.riding) {
      this.rideT += dt;
      const e = THREE.MathUtils.clamp(this.rideT / RIDE, 0, 1);
      const s = e * e * (3 - 2 * e);
      const y = FLOORS[this.fromFloor] + (FLOORS[this.carFloor] - FLOORS[this.fromFloor]) * s;
      this.car.position.y = y;
      this.game.player.teleport(new THREE.Vector3(EX, y, EZ));
      if (e >= 1) this.endRide();
    } else this.car.position.y = FLOORS[this.carFloor];
    for (let i = 0; i < this.blockers.length; i++) {
      const want = this.carFloor !== i;
      if (this.blockers[i].isEnabled() !== want) this.blockers[i].setEnabled(want);
    }
    // ground door + speakeasy door easing
    const dDoor = Math.hypot(p.x - CX, p.z - this.Z(-D / 2));
    this.doorOpen = THREE.MathUtils.clamp(this.doorOpen + ((dDoor < 2.4 && Math.abs(p.y - FY) < 2.5 ? 1 : -1)) * dt / 0.4, 0, 1);
    if (this.doorOpen > 0 && this.doorCol.isEnabled()) this.doorCol.setEnabled(false);
    if (this.doorOpen === 0 && !this.doorCol.isEnabled()) this.doorCol.setEnabled(true);
    this.doorPivot.rotation.y = -this.doorOpen * this.doorOpen * (3 - 2 * this.doorOpen) * 1.9;
    const dSpeak = Math.hypot(p.x - this.X(11), p.z - this.Z(-D / 2));
    const speakWant = this.doubled() && dSpeak < 2.4 && Math.abs(p.y - FLOORS[2]) < 2.5;
    this.speakOpen = THREE.MathUtils.clamp(this.speakOpen + ((speakWant ? 1 : -1)) * dt / 0.4, 0, 1);
    if (this.speakOpen > 0 && this.speakCol.isEnabled()) this.speakCol.setEnabled(false);
    if (this.speakOpen === 0 && !this.speakCol.isEnabled()) this.speakCol.setEnabled(true);
    this.speakPivot.rotation.y = -this.speakOpen * 1.9;
    // patrons bob (only when open and near)
    if (this.open()) {
      for (let i = 0; i < this.patPos.length; i++) {
        const [x, y, z, yaw, ph] = this.patPos[i];
        this._q.setFromEuler(new THREE.Euler(0, yaw + Math.sin(this.game.time * 1.2 + ph) * 0.12, 0));
        this._m.compose(this._v.set(x, y + 0.85 + Math.sin(this.game.time * 1.6 + ph) * 0.03, z), this._q, this._s);
        this.patrons.setMatrixAt(i, this._m);
      }
      this.patrons.instanceMatrix.needsUpdate = true;
    }
    // roulette spin animation + settlement
    if (this.spinT > 0) {
      this.spinT -= dt;
      const w = this.wheels[this.spinWheel];
      if (w) w.rotation.y += dt * (2 + this.spinT * 22);
      if (this.spinT <= 0 && this.pendingRoulette) this.settleRoulette();
    }
    if (this.slotT > 0) { this.slotT -= dt; if (this.slotT <= 0) this.settleSlots(); }
    if (this.panel.style.display === 'block' && (!this.openStation || Math.hypot(p.x - this.openStation.x, p.z - this.openStation.z) > 5 || Math.abs(p.y - this.openStation.y) > 3)) this.closePanel();
    // interactions
    const onFoot = !this.game.player.vehicle && !this.riding;
    const isOpen = this.open();
    let near: Station | null = null, nd = 2.3;
    if (onFoot) for (const s of this.stations) {
      const d = Math.hypot(p.x - s.x, p.z - s.z);
      if (d < nd && Math.abs(p.y - s.y) < 2.5) { nd = d; near = s; }
    }
    const atFloor = (y: number) => Math.abs(p.y - y) < 2.5;
    const dElev = onFoot ? Math.hypot(p.x - (EX + 1.6), p.z - (EZ + ED / 2 + 0.9)) : 99;
    const dBar = onFoot && atFloor(FLOORS[2]) ? Math.hypot(p.x - this.X(-4), p.z - this.Z(-D / 2 + 1.6)) : 99;
    const dDesk = onFoot && atFloor(FY) ? Math.hypot(p.x - this.X(5), p.z - this.Z(D / 2 - 2.2)) : 99;
    let text = '';
    if (this.riding) text = `ELEVATOR — ${['LOBBY', 'CASINO', 'ROOF BAR'][this.fromFloor]} -> ${['LOBBY', 'CASINO', 'ROOF BAR'][this.carFloor]} · ${Math.ceil(RIDE - this.rideT)}s`;
    else if (dElev < 2.2) text = `E — Ride elevator to ${['CASINO', 'ROOF BAR', 'LOBBY'][(this.carFloor + 1) % 3]} (6 s)`;
    else if (near && isOpen) text = `E — Play ${near.label} · stake ${this.stake} dollars${this.doubled() ? ' · DOUBLE PAYOUT' : ''}`;
    else if (near) text = `${near.label} — opens 12:00-02:00`;
    else if (dBar < 2.2 && isOpen) text = this.game.time < this.cocktailCdUntil ? `Cocktail — ready in ${Math.ceil(this.cocktailCdUntil - this.game.time)} s` : 'E — Cocktail · 12 dollars · +20 HP';
    else if (dSpeak < 2.2 && atFloor(FLOORS[2])) text = this.game.time < this.speakLockUntil ? 'SPEAKEASY — locked, wrong passwords' : this.doubled() ? 'SPEAKEASY — open · double payout active' : 'E — Speakeasy password';
    else if (dDesk < 2.2) text = 'E — Check-in desk';
    this.hint.textContent = text;
    this.hint.style.opacity = text ? '1' : '0';
    if (!onFoot || !this.game.input.pressed('KeyE')) return;
    if (dElev < 2.2) this.startRide();
    else if (near && isOpen) { if (this.panel.style.display === 'block') this.closePanel(); else this.openPanel(near); }
    else if (dBar < 2.2 && isOpen && this.game.time >= this.cocktailCdUntil) {
      if (this.game.player.cash < 12) { this.game.bus.emit('toast', { big: 'ROOF BAR', small: 'You need 12 dollars' }); return; }
      this.game.bus.emit('cash', { amount: -12, reason: 'cocktail' });
      this.game.player.health = Math.min(100, this.game.player.health + 20);
      this.cocktailCdUntil = this.game.time + 30;
      this.game.bus.emit('toast', { big: 'COCKTAIL', small: 'Champagne tide. +20 HP' });
    } else if (dSpeak < 2.2 && atFloor(FLOORS[2]) && this.game.time >= this.speakLockUntil) {
      const ans = window.prompt('SPEAKEASY — say the word');
      if (ans === null) return;
      if (ans.trim().toUpperCase() === 'TIDE') {
        this.doubleUntil = this.game.time + 600; this.speakWrong = 0;
        this.game.bus.emit('toast', { big: 'SPEAKEASY', small: 'The word is right. Double payouts for 10 minutes.' });
      } else if (++this.speakWrong >= 3) {
        this.speakWrong = 0; this.speakLockUntil = this.game.time + 60;
        this.game.bus.emit('toast', { big: 'SPEAKEASY', small: 'Three wrong words — locked for 60 seconds.' });
      } else this.game.bus.emit('toast', { big: 'SPEAKEASY', small: `Wrong word — ${3 - this.speakWrong} tries left` });
    } else if (dDesk < 2.2) this.game.bus.emit('toast', { big: 'THE MERIDIAN', small: 'Welcome. Casino on floor 2, roof bar on floor 3 — elevator at the west end.' });
  }
}

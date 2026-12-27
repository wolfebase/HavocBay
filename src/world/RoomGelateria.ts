/**
 * Scoop & Sail Gelateria: 16 x 11 m walk-in at block centre (123, 205), north
 * door at (123, 197) facing -z. Room / INTERIORS pattern (id 'gelateria').
 * The queue is the order: the head of the queue names the flavour, and you
 * scoop that tub (tap / E at the tub) - not whatever the board says. One offer
 * at the counter for PAY.petty starts a 120-second shift: serve 6 customers
 * in queue order; a wrong flavour resets that customer (new want). Six clean
 * scoops pay PAY.job. Warm-white pavilion front, coral shutters, lit GELATO
 * neon over the north door; queue lamp + counter glow share one unique
 * emissive material. Customers are one instanced PeopleKit crowd. Cone and
 * truck offers kept. Open 10:00-23:00. Procedural only.
 */
import * as THREE from 'three';
import type { Game, System } from '../core/Game';
import { Room, doorMaterial, pane, glowPanel, dropInteriors } from './Interiors';
import { DressKit, sharedDressMaterial } from './DressKit';
import { roomShell } from './RoomShell';
import { canvasTex } from './Materials';
import type { Vehicle } from '../entities/Vehicle';
import type { Driver } from '../ai/Driver';
import { mats } from '../render/Mats';
import { props } from '../render/PropKit';
import { crowd, type Crowd } from '../render/PeopleKit';
import { PAY } from '../systems/Bank';
import { charge } from '../core/Wallet';

const CX = 123, CZ = 205;
const W = 16, D = 16, FY = 0.18, H = 3.4; // D=16 puts the north door wall at z = 205-8 = 197
const HW = W / 2, HD = D / 2;
const PINK = 0xff4a9a, TEAL = 0x1fb8c8, CREAM = 0xf2ead8, MARBLE = 0xe8e6e0, WOOD = 0x8a5a34, WOOD_D = 0x5e3a20, STEEL = 0xb8c0c8, ICE = 0xcfeef8, GOLD = 0xd8a838;
const FLAVOURS = [
  { name: 'STRAWBERRY', color: 0xff5a7a }, { name: 'CHOCOLATE', color: 0x5a3418 },
  { name: 'LEMON SORBET', color: 0xf2e03a }, { name: 'MINT CHIP', color: 0x3ad88a },
  { name: 'SAILOR VANILLA', color: 0xf8f2e0 }, { name: 'BAYBERRY', color: 0x9a4ad8 },
  { name: 'COFFEE BEAN', color: 0x6a4a28 }, { name: 'SEA SALT CARAMEL', color: 0xd8a860 },
];
const TRUCK_COLORS = [0xff5a9a, 0x1fb8c8, 0xf2ead8];
// corners on real streets (multiples of 82; z -41 and 123 lay inside the blocks, the trucks stood in the lane facing a house)
const ROUTES: number[][][] = [
  [[82, -82], [164, -82], [164, 82], [82, 82]],
  [[164, 82], [328, 82], [328, -82], [164, -82]],
  [[-82, 164], [82, 164], [82, 246], [-82, 246]],
];
/** start: the right-hand lane halfway along the first street (all first legs run towards +x), away from the junction */
const startOf = (ri: number) => new THREE.Vector3((ROUTES[ri][0][0] + ROUTES[ri][1][0]) / 2 + 20, 0.9, ROUTES[ri][0][1] + 2.2);

interface Truck { v: Vehicle; driver: Driver | null; route: number; wp: number; respawnT: number; }
const SHIFT_LEN = 120, SHIFT_GOAL = 6;

export class RoomGelateria implements System {
  static anchor = { x: CX, z: CZ, r: 45 };
  private room!: Room;
  private root: THREE.Group | null = null;
  private hint: HTMLDivElement;
  private lastHud = '';
  private signMat!: THREE.MeshStandardMaterial;
  private signTex: THREE.CanvasTexture | null = null;
  private glowMat!: THREE.MeshStandardMaterial;
  private folk: Crowd | null = null;
  private trucks: Truck[] = [];
  private tubs: THREE.InstancedMesh | null = null;
  private counterPos = { x: CX, z: CZ - 3.8 };
  private boardPos = { x: CX - 6.2, z: CZ + 0.6 };
  /** flavours the queue wants, in queue order; index 0 is the head */
  private wants: number[] = [];
  private shift: { served: number; left: number } | null = null;
  private queuePlaced = -1;
  private coneCooldownUntil = 0;
  private truckCooldownUntil = 0;
  private visible = false;
  private disposed = false;

  constructor(private game: Game) {
    (game as any).gelateria = this;
    this.wants = Array.from({ length: SHIFT_GOAL }, () => Math.floor(Math.random() * FLAVOURS.length));
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd8ec;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hint);
    this.build();
    this.spawnTrucks();
    this.placeQueue();
  }

  busy() { return this.shift !== null; }

  debug() {
    return {
      active: this.shift !== null || this.open(), visible: this.visible, x: CX, z: CZ,
      customers: SHIFT_GOAL, trucks: this.trucks.filter((t) => this.game.vehicles.includes(t.v)).length,
      shift: this.shift ? `${this.shift.served}/${SHIFT_GOAL}` : '', headWants: FLAVOURS[this.wants[0]]?.name ?? '',
      cone: this.game.time < this.coneCooldownUntil, tod: +this.game.gfx.timeOfDay.toFixed(2),
    };
  }

  private setHud(s: string) {
    if (s === this.lastHud) return;
    this.lastHud = s; this.hint.textContent = s; this.hint.style.display = s ? '' : 'none';
  }

  private X(u: number) { return CX + u; }
  private Z(v: number) { return CZ + v; }
  private open() { const h = this.game.gfx.timeOfDay; return h >= 10 && h < 23; }
  private dist(x: number, z: number) { const p = this.game.player.position; return Math.hypot(p.x - x, p.z - z); }
  private heal(n: number) {
    this.game.player.health = Math.min((this.game.player as any).maxHealth ?? 100, this.game.player.health + n);
  }

  private build() {
    const root = new THREE.Group(); root.name = 'gelateria-root'; this.game.gfx.scene.add(root); this.root = root;
    const r = new Room('Gelateria', this.game.world, root, 0xffd9ec);
    this.room = r;
    const k = r.kit;
    // terrazzo floor: pale checker with pink accents
    for (let i = 0; i < W; i++) for (let j = 0; j < D; j++) {
      k.box(this.X(-HW + 0.5 + i), FY, this.Z(-HD + 0.5 + j), 1, 0.02, 1, (i + j) % 2 ? 0xe8e2d4 : 0xd8d0c0, 0, 0, 0);
    }
    // south + side walls
    k.box(CX, FY, this.Z(HD), W, H, 0.15, 0xf0e6e0);
    r.solid(CX, FY, this.Z(HD), HW, H / 2, 0.08);
    for (const s of [-1, 1]) { k.box(this.X(s * HW), FY, CZ, 0.15, H, D, 0xf0e6e0); r.solid(this.X(s * HW), FY, CZ, 0.08, H / 2, HD); }
    // north wall with door gap (door at z = CZ - HD = 199.5, facing -z)
    k.box(this.X(-5.2), FY, this.Z(-HD), 6.8, H, 0.15, 0xf0e6e0);
    k.box(this.X(5.2), FY, this.Z(-HD), 6.8, H, 0.15, 0xf0e6e0);
    k.box(CX, FY + 2.6, this.Z(-HD), 2.4, H - 2.6, 0.15, 0xf0e6e0);
    r.solid(this.X(-5.2), FY, this.Z(-HD), 3.4, H / 2, 0.08);
    r.solid(this.X(5.2), FY, this.Z(-HD), 3.4, H / 2, 0.08);
    r.solid(CX, FY + 2.6, this.Z(-HD), 1.2, (H - 2.6) / 2, 0.08);
    // two display windows either side of the door
    for (const s of [-1, 1]) {
      k.box(this.X(s * 4.4), FY, this.Z(-HD), 2.6, 1.1, 0.15, 0xf0e6e0);
      k.box(this.X(s * 4.4), FY + 2.5, this.Z(-HD), 2.6, H - 2.5, 0.15, 0xf0e6e0);
      pane(r.ext, this.X(s * 4.4), FY + 1.1, this.Z(-HD), 2.6, 1.4, 0.03, 'gelateria-glass');
      r.window(this.X(s * 4.4), FY + 1.8, this.Z(-HD), 0, -1, 1.3);
      r.impostor(glowPanel(this.X(s * 4.4), FY + 1.1, this.Z(-HD - 0.25), 2.6, 1.4, 0.02, 0xffd9ec, 'gelateria-impostor'));
    }
    r.ceiling(CX - HW, CZ - HD, CX + HW, CZ + HD, FY + H, 0xf8f4ee, true);
    for (const u of [-5, 0, 5]) for (const v of [-2, 2.5]) r.panel(this.X(u), FY + H, this.Z(v), 1.5, 0.7, 4.2);
    // ---- marble counter + 8 flavour tubs (InstancedMesh) ----
    k.box(this.counterPos.x, FY, this.counterPos.z, 13.4, 1.02, 1.1, MARBLE);
    k.box(this.counterPos.x, FY + 1.02, this.counterPos.z, 13.8, 0.05, 1.25, PINK);
    r.solid(this.counterPos.x, FY, this.counterPos.z, 6.7, 0.51, 0.56);
    const dummy = new THREE.Object3D(); const col = new THREE.Color();
    this.tubs = new THREE.InstancedMesh(new THREE.CylinderGeometry(0.34, 0.29, 0.36, 14), mats.std({ roughness: 0.25, metalness: 0.1 }), 8);
    FLAVOURS.forEach((f, i) => {
      const x = this.counterPos.x - 5.6 + i * 1.6;
      dummy.position.set(x, FY + 1.24, this.counterPos.z); dummy.rotation.set(0, 0, 0); dummy.scale.setScalar(1); dummy.updateMatrix();
      this.tubs!.setMatrixAt(i, dummy.matrix); this.tubs!.setColorAt(i, col.setHex(f.color));
      k.prism(x, FY + 1.4, this.counterPos.z, 0.2, 0.1, f.color, 10, 0.4); // scooped dome
      r.look(x, FY, this.counterPos.z + 1.1, Math.PI); // browse spots facing the counter
    });
    this.tubs.name = 'gelateria-tubs'; this.tubs.instanceMatrix.needsUpdate = true;
    if (this.tubs.instanceColor) this.tubs.instanceColor.needsUpdate = true;
    r.group.add(this.tubs);
    // topping shelf on the north-east wall
    for (const [i, c] of [0x9a5a2a, 0xd8a838, 0x3a8a5a, 0xd84a6a, 0x8a4ad8].entries()) {
      k.box(this.X(6.2), FY + 1.2 + (i % 2) * 0.5, this.Z(-HD + 0.35 + Math.floor(i / 2) * 0.5), 0.55, 0.04, 1.1, WOOD);
      k.lump(this.X(6.2), FY + 1.35 + (i % 2) * 0.5, this.Z(-HD + 0.35 + Math.floor(i / 2) * 0.5), 0.16, 0.09, 0.16, c, 0, 0.6);
    }
    r.solid(this.X(6.2), FY, this.Z(-HD + 0.35), 0.3, 0.9, 0.6);
    // ---- 4 tables with chairs ----
    for (const [u, v] of [[-4.5, 2.2], [-1.5, 2.2], [2.5, 2.2], [5, 2.2]] as [number, number][]) {
      const x = this.X(u), z = this.Z(v);
      k.boxC(x, FY + 0.74, z, 1.1, 0.05, 1.1, CREAM, 0, 0, 0, 0.25);
      k.prism(x, FY, z, 0.07, 0.74, STEEL, 6);
      for (const [dx, dz] of [[-0.9, 0], [0.9, 0], [0, -0.9], [0, 0.9]] as [number, number][]) {
        k.box(x + dx, FY, z + dz, 0.42, 0.05, 0.42, PINK); k.box(x + dx, FY, z + dz, 0.04, 0.45, 0.04, WOOD_D);
        r.seat(x + dx, FY, z + dz, Math.atan2(-dx, -dz));
      }
      r.solid(x, FY, z, 0.55, 0.37, 0.55);
    }
    // freezer chest (east wall)
    k.box(this.X(6.9), FY, this.Z(3.6), 1.5, 1.0, 1.2, ICE);
    k.box(this.X(6.9), FY + 1.0, this.Z(3.6), 1.55, 0.06, 1.25, TEAL);
    k.box(this.X(6.9), FY + 0.8, this.Z(2.95), 0.7, 0.06, 0.05, 0x2a4a5a);
    r.solid(this.X(6.9), FY, this.Z(3.6), 0.76, 0.5, 0.62);
    // dispatch board (west wall): menu + shift card
    k.box(this.boardPos.x - 0.9, FY + 1.9, this.Z(-1.2), 0.06, 1.5, 3.2, WOOD_D);
    k.box(this.boardPos.x - 0.9, FY + 2.25, this.Z(-1.2), 0.03, 1.1, 2.9, 0x1a2a3a, 0, 0, 1.2);
    for (let i = 0; i < 4; i++) k.boxC(this.boardPos.x - 0.86, FY + 1.7 + i * 0.28, this.Z(-2.1 + i * 0.55), 0.02, 0.1, 0.7, FLAVOURS[i * 2].color, 0, 0, 1.4);
    k.box(this.boardPos.x - 0.6, FY, this.Z(-1.2), 0.7, 0.85, 1.2, PINK);
    r.solid(this.boardPos.x - 0.6, FY, this.Z(-1.2), 0.36, 0.43, 0.62);
    // one unique emissive material: queue lamp above the head + counter glow strip
    this.glowMat = mats.unique({ color: 0xffd76a, emissive: 0xffb35a, emissiveIntensity: 1.2, roughness: 0.3 });
    const qLamp = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.16, 0.5), this.glowMat);
    qLamp.position.set(CX - 4.8, FY + 2.35, CZ - 2.4); qLamp.name = 'gelateria-queue-lamp'; qLamp.castShadow = false; r.group.add(qLamp);
    const strip = new THREE.Mesh(new THREE.BoxGeometry(13.8, 0.08, 0.06), this.glowMat);
    strip.position.set(this.counterPos.x, FY + 1.1, this.counterPos.z + 0.62); strip.name = 'gelateria-counter-glow'; strip.castShadow = false; r.group.add(strip);
    // instanced customers: 1 scooper behind the counter + 6 in the queue (queue order = x, head west)
    this.folk = crowd('casual', 7, { owner: r.group });
    // PropKit dress (6 max): desk at the board, stall + benches inside, neon + lamp + floodlight on the front
    props.add(r.group, 'desk', { x: this.X(-5.6), z: this.Z(1.2), rotY: Math.PI / 2, text: 'GELATO', color: PINK });
    props.add(r.group, 'stall', { x: this.X(3.2), z: this.Z(4.4), rotY: Math.PI, text: 'TOPPINGS', color: TEAL });
    props.add(r.group, 'bench', { x: this.X(-3.4), z: this.Z(4.6), rotY: 0, color: WOOD });
    props.add(r.ext, 'neon', { x: CX, y: FY + 2.95, z: this.Z(-HD) - 0.35, rotY: Math.PI, text: 'GELATO', color: 0xff5a9a });
    props.add(r.ext, 'lamp', { x: this.X(-6.4), z: this.Z(-HD) - 1.6, color: 0xffd76a });
    props.add(r.ext, 'floodlight', { x: this.X(6.4), z: this.Z(-HD) - 1.6, rotY: Math.PI, color: 0xffd76a });
    r.door('swing', CX, FY, this.Z(-HD), 0, -1, 2.4, 2.6, doorMaterial(), PINK);
    r.tick = (t, dt) => this.tickRoom(t, dt);
    r.finish(new THREE.Vector3(CX - HW, FY, CZ - HD), new THREE.Vector3(CX + HW, FY + H, CZ + HD),
      { x: CX, y: FY, z: CZ - 4.6, yaw: Math.PI }, { x: CX, z: this.Z(-HD), nx: 0, nz: -1, dist: 35 });
    // warm-white pavilion front: parapet, coral shutters by the windows, striped awning over the north door
    const ex = new DressKit(256);
    ex.box(CX, FY + H, CZ, W + 0.3, 0.12, D + 0.3, 0x6a5a44);
    for (const s of [-1, 1]) { ex.box(this.X(s * (HW + 0.05)), FY + H + 0.12, CZ, 0.2, 0.45, D + 0.3, PINK); ex.box(CX, FY + H + 0.12, this.Z(s * (HD + 0.05)), W + 0.3, 0.45, 0.2, PINK); }
    ex.boxC(CX, FY + H + 0.62, this.Z(-HD) - 0.18, W + 0.4, 0.75, 0.22, 0xf8f2e4); // parapet band
    ex.boxC(CX, FY + H + 0.32, this.Z(-HD) - 0.18, W + 0.4, 0.1, 0.3, 0xff7a5c); // coral trim
    for (const s of [-1, 1]) for (const dx of [-1.85, 1.85]) {
      ex.boxC(this.X(s * 4.4 + dx), FY + 1.15, this.Z(-HD) - 0.22, 0.5, 1.5, 0.08, 0xff7a5c); // coral shutters
      ex.boxC(this.X(s * 4.4 + dx), FY + 1.15, this.Z(-HD) - 0.28, 0.5, 0.1, 0.02, 0xd84a3a);
    }
    for (let i = 0; i < 5; i++) ex.boxC(CX - 2.6 + i * 1.3, FY + 3.05, this.Z(-HD) - 0.55 - i * 0.02, 1.3, 0.06, 1.7, i % 2 ? 0xff7a5c : 0xf8f2e4, 0, 0.5); // awning slats
    roomShell(r, ex, 0xf8f2e4, false, 3);
    ex.flush(r.ext, 'gelateria-shell', sharedDressMaterial(), 420, true);
    const signTex = canvasTex(720, 88, (g) => {
      g.fillStyle = '#2a0e20'; g.fillRect(0, 0, 720, 88);
      g.font = 'bold 40px Rajdhani, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.shadowColor = '#ff4a9a'; g.shadowBlur = 16; g.fillStyle = '#ffd8ec'; g.fillText('SCOOP & SAIL GELATERIA', 360, 46);
    });
    this.signTex = signTex;
    this.signMat = new THREE.MeshStandardMaterial({ map: signTex, emissiveMap: signTex, emissive: 0xffffff, emissiveIntensity: 1.2, roughness: 0.4 });
    const sign = new THREE.Mesh(new THREE.PlaneGeometry(12, 1.47), this.signMat);
    sign.position.set(CX, FY + H + 0.6, this.Z(-HD) - 0.12); sign.name = 'gelateria-sign';
    sign.rotation.y = Math.PI; r.ext.add(sign);
  }

  /** Place the instanced crowd: scooper behind the counter, queue in order, head west (slot 0). */
  private placeQueue() {
    if (!this.folk) return;
    this.folk.setAt(0, CX, FY, CZ - 4.6, Math.PI);
    const served = this.shift ? this.shift.served : 0;
    for (let i = 0; i < SHIFT_GOAL; i++) {
      const slot = i - served; // queue members already served leave the line
      if (slot < 0) this.folk.setAt(i + 1, CX - 4.8 + i * 1.9, FY, CZ - 4.6, Math.PI);
      else this.folk.setAt(i + 1, CX - 4.8 + slot * 1.9, FY, CZ - 2.4, Math.PI);
    }
    this.queuePlaced = served;
  }

  private spawnTrucks() {
    ROUTES.forEach((route, ri) => {
      const [nx, nz] = route[1];
      const v = this.game.spawnVehicle('delivery', startOf(ri), Math.PI / 2, TRUCK_COLORS[ri]);
      const d = this.game.traffic.adopt(v, 0);
      d.civilian = false; d.cruise = 9; d.obeySignals = true; d.fleet = true; d.goal = new THREE.Vector3(nx, 0, nz);
      const stripe = new THREE.Mesh(new THREE.BoxGeometry(2.4, 0.2, 7.5),
        mats.std({ color: TRUCK_COLORS[ri], emissive: TRUCK_COLORS[ri], emissiveIntensity: 0.4, roughness: 0.4 }));
      stripe.position.set(0, 2.6, 0); v.mesh.add(stripe);
      this.trucks.push({ v, driver: d, route: ri, wp: 1, respawnT: 0 });
    });
  }

  private respawnTruck(t: Truck) {
    const [nx, nz] = ROUTES[t.route][1], at = startOf(t.route);
    if (this.game.vehicles.some((v) => v !== t.v && Math.hypot(v.position.x - at.x, v.position.z - at.z) < 10)) { t.respawnT = 3; return; } // somebody stands there
    if (this.game.vehicles.includes(t.v)) this.game.removeVehicle(t.v);
    t.v = this.game.spawnVehicle('delivery', at, Math.PI / 2, TRUCK_COLORS[t.route]);
    t.driver = this.game.traffic.adopt(t.v, 0);
    t.driver.civilian = false; t.driver.cruise = 9; t.driver.obeySignals = true; t.driver.fleet = true;
    t.driver.goal = new THREE.Vector3(nx, 0, nz);
    t.wp = 1; t.respawnT = 0;
  }

  private tickRoom(t: number, _dt: number) {
    // queue lamp + counter glow: one unique emissive material, pulses while serving
    this.glowMat.emissiveIntensity = this.shift ? 1.4 + Math.sin(t * 5) * 0.45 : 0.8 + Math.sin(t * 1.6) * 0.2;
  }

  private startShift() {
    if (this.shift || !this.open()) return;
    if (!charge(this.game, PAY.petty, 'gelateria shift')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars to start the shift`);
      return;
    }
    this.wants = Array.from({ length: SHIFT_GOAL }, () => Math.floor(Math.random() * FLAVOURS.length));
    this.shift = { served: 0, left: SHIFT_LEN };
    this.queuePlaced = -1; this.placeQueue();
    this.game.bus.emit('toast', { big: 'QUEUE SCOOP SHIFT', small: `Scoop the head's flavour - ${SHIFT_GOAL} customers, ${SHIFT_LEN} seconds` });
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5, position: this.game.player.position });
  }

  private scoop(i: number) {
    if (!this.shift) return;
    const head = this.wants[this.shift.served];
    if (i === head) {
      this.shift.served++;
      this.game.bus.emit('toast', { big: `SCOOPED ${this.shift.served}/${SHIFT_GOAL}`, small: this.shift.served >= SHIFT_GOAL ? 'Last cone - shift complete' : `Next head wants ${FLAVOURS[this.wants[this.shift.served]].name}` });
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5, position: this.game.player.position });
      this.placeQueue();
      if (this.shift.served >= SHIFT_GOAL) this.endShift(true);
    } else {
      // wrong flavour: reset that customer - they change their mind
      this.wants[this.shift.served] = Math.floor(Math.random() * FLAVOURS.length);
      this.game.bus.emit('toast', { big: 'WRONG FLAVOUR', small: `Head now wants ${FLAVOURS[this.wants[this.shift.served]].name}` });
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5, position: this.game.player.position });
    }
  }

  private endShift(ok: boolean) {
    this.shift = null; this.queuePlaced = -1; this.placeQueue(); this.setHud('');
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'gelateria queue scoop shift' });
      this.game.bus.emit('toast', { big: 'SHIFT DONE', small: `Six clean scoops - ${PAY.job} dollars` });
    } else {
      this.game.bus.emit('toast', { big: 'SHIFT FAILED', small: 'The queue walked away - time ran out' });
    }
  }

  private cone(fromTruck: boolean) {
    const price = fromTruck ? 10 : 5;
    if (this.game.player.cash < price) { this.game.bus.emit('toast', { big: 'SCOOP & SAIL', small: `A cone is ${price} dollars` }); return; }
    this.game.bus.emit('cash', { amount: -price, reason: fromTruck ? 'ice-cream truck cone' : 'gelateria cone' });
    this.heal(10);
    this.game.bus.emit('toast', { big: 'SCOOPED!', small: `${price} dollars cone - +10 HP` });
  }

  update(dt: number) {
    if (this.disposed) return;
    const p = this.game.player.position;
    const d2 = (p.x - CX) * (p.x - CX) + (p.z - CZ) * (p.z - CZ);
    this.visible = this.room.group.visible;
    if (d2 < 150 * 150) this.game.frameBlips.push({ x: CX, z: CZ, color: '#ff4a9a' });
    this.signMat.emissiveIntensity = 1.1 + this.game.gfx.night * 0.5;
    // trucks only matter nearby; far = no work
    if (this.open() && d2 < 300 * 300) {
      for (const t of this.trucks) {
        if (t.respawnT > 0) { t.respawnT -= dt; if (t.respawnT <= 0) this.respawnTruck(t); continue; }
        if (t.v.destroyed || t.v.health <= 0 || !this.game.vehicles.includes(t.v)) { t.respawnT = 8; continue; }
        if (!t.driver) continue;
        const [gx, gz] = ROUTES[t.route][t.wp];
        if (Math.hypot(t.v.position.x - gx, t.v.position.z - gz) < 18) {
          t.wp = (t.wp + 1) % ROUTES[t.route].length;
          const [tx, tz] = ROUTES[t.route][t.wp];
          t.driver.goal = new THREE.Vector3(tx, 0, tz);
        }
      }
    }
    if (this.shift) {
      this.shift.left -= dt;
      if (this.shift.left <= 0) { this.endShift(false); return; }
    }
    if (d2 > 300 * 300 || this.game.player.vehicle) { if (this.shift) { this.setHud(`QUEUE ${this.shift.served}/${SHIFT_GOAL} - head wants ${FLAVOURS[this.wants[this.shift.served]].name} - ${Math.ceil(this.shift.left)}s`); } else this.setHud(''); return; }
    if (this.shift) {
      this.setHud(`QUEUE ${this.shift.served}/${SHIFT_GOAL} - head wants ${FLAVOURS[this.wants[this.shift.served]].name} - ${Math.ceil(this.shift.left)}s`);
      // one tap offer per tub: walk / tap to the flavour the queue head wants
      for (let i = 0; i < FLAVOURS.length; i++) {
        (this.game as any).interact?.offer({
          id: `gelateria-scoop-${i}`, x: this.counterPos.x - 5.6 + i * 1.6, y: 1, z: this.counterPos.z + 1.1, r: 1.9, priority: 4,
          label: `Scoop ${FLAVOURS[i].name}`,
          act: () => this.scoop(i),
        });
      }
      return;
    }
    // slow / parked truck nearby: street cone offer
    const nearTruck = this.trucks.find((t) => this.game.vehicles.includes(t.v) && Math.abs(t.v.speed) < 1.5 && this.dist(t.v.position.x, t.v.position.z) < 3.6);
    if (nearTruck) {
      (this.game as any).interact?.offer({
        id: 'gelateria-truck-cone', x: nearTruck.v.position.x, y: 1, z: nearTruck.v.position.z, r: 3.6, priority: 3,
        label: 'Cone from the truck (10 dollars)',
        act: () => { if (this.game.time < this.truckCooldownUntil) this.game.bus.emit('toast', { big: 'TRUCK', small: 'The scooper is mid-cone' }); else { this.truckCooldownUntil = this.game.time + 30; this.cone(true); } },
      });
      this.setHud(''); return;
    }
    if (!this.open()) { this.setHud(d2 < 60 * 60 ? 'SCOOP & SAIL - CLOSED (10:00-23:00)' : ''); return; }
    // counter: shift start (PAY.petty) + a plain cone
    const nearCounter = this.dist(this.counterPos.x, CZ - 2.2) < 4.5;
    if (nearCounter) {
      (this.game as any).interact?.offer({
        id: 'gelateria-shift', x: this.counterPos.x, y: 1, z: CZ - 2.2, r: 4.5, priority: 4,
        label: `Start queue shift - ${PAY.petty} dollars`,
        act: () => this.startShift(),
      });
      (this.game as any).interact?.offer({
        id: 'gelateria-cone', x: this.X(-5.6), y: 1, z: CZ - 2.2, r: 3, priority: 2,
        label: 'Cone at the counter (5 dollars)',
        act: () => { if (this.game.time < this.coneCooldownUntil) this.game.bus.emit('toast', { big: 'COUNTER', small: 'Give the tubs a moment' }); else { this.coneCooldownUntil = this.game.time + 30; this.cone(false); } },
      });
      this.setHud(`Queue head wants ${FLAVOURS[this.wants[0]].name}`);
    } else this.setHud('');
  }

  dispose() {
    if (this.disposed) return; this.disposed = true; this.shift = null;
    this.folk?.dispose(); this.folk = null;
    for (const t of this.trucks) if (!t.v.destroyed && this.game.player.vehicle !== t.v) { try { this.game.removeVehicle(t.v); } catch { /* already gone */ } }
    this.trucks.length = 0;
    try { dropInteriors((r) => r.group === this.room.group); } catch { /* already gone */ }
    if (this.room) for (const c of this.room.bodies) { try { this.game.world.removeCollider(c, false); } catch { /* already gone */ } }
    if (this.root) {
      this.game.gfx.scene.remove(this.root);
      const seen = new Set<THREE.BufferGeometry>();
      const walk = (o: THREE.Object3D) => {
        if ((o as any).userData?.prop) return; // PropKit geometry is shared: never dispose it
        const m = o as THREE.Mesh;
        if (m.isMesh && !seen.has(m.geometry)) { seen.add(m.geometry); m.geometry.dispose(); }
        for (const c of [...o.children]) walk(c);
      };
      walk(this.root);
      this.root = null;
    }
    if (this.tubs) { this.tubs.dispose(); this.tubs = null; }
    this.signMat?.dispose(); this.signTex?.dispose();
    this.glowMat?.dispose();
    this.hint?.remove(); this.setHud('');
    delete (this.game as any).gelateria;
  }
}

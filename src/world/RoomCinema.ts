/**
 * The Rialto Cinema (S3741): 24 x 14 m walk-in at block centre (205, -41), door on
 * the south wall (z = -34) facing +z. Crown Heights stone front in green and gold,
 * a CINEMA marquee whose lamps share the screen lamp material, one parked car at
 * the kerb, 12 m screen, 40 instanced seats, popcorn stand, ticket kiosk, usher
 * and patrons. The Seat Choice show (offer at the ticket desk, PAY.petty): pick
 * front (cheap, flicker breaks holds), middle (steady) or back (clears 25 heat),
 * then hold 1 s for 6 beats in 120 s - a flicker hold costs 10 s, 6 beats pay
 * PAY.job. Also: 10 dollar ticket + 90 s live-canvas films, popcorn (8 dollars,
 * +20 HP), 10 min usher shift (150-300 dollars). Open 10:00-23:00.
 */
import * as THREE from 'three';
import { mats } from '../render/Mats';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { Room, doorMaterial, glowPanel } from './Interiors';
import { DressKit, sharedDressMaterial } from './DressKit';
import { roomShell } from './RoomShell';
import { canvasTex } from './Materials';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { PAY } from '../systems/Bank';
import { charge } from '../core/Wallet';
import { props } from '../render/PropKit';
import { inst, type InstHandle } from '../render/SharedInst';
import { dropInteriors } from './Interiors';
import type { Vehicle } from '../entities/Vehicle';

const CX = 205, CZ = -41;
const W = 24, D = 14, FY = 0.18, H = 4.2, HW = W / 2, HD = D / 2;
const RED = 0x8a1f2e, TEAL = 0x1f6a6e, GOLD = 0xd9a83a, CREAM = 0xf2ead8, DARK = 0x1c1e26, WOOD = 0x7a5230;
const FILMS = ['BAY CHASE', 'ROBOT CAT', 'SUNSET HEIST'];
const TICKET = 10, POP_PRICE = 8, POP_HEAL = 20, FILM_LEN = 90;

interface Seat { x: number; z: number; y: number }
interface Task { kind: 'seat' | 'spill'; x: number; z: number; label: string }

export class RoomCinema implements System {
  static anchor = { x: CX, z: CZ, r: 60 };
  private disposed = false;
  private root: THREE.Group | null = null;
  private ring: InstHandle | null = null;
  private room!: Room;
  private hint: HTMLDivElement;
  private panel: HTMLDivElement;
  private pTitle: HTMLDivElement;
  private pBody: HTMLDivElement;
  private pFill: HTMLDivElement;
  private marqueeMat!: THREE.MeshStandardMaterial;
  private marqueeCanvas = document.createElement('canvas');
  private marqueeCtx: CanvasRenderingContext2D;
  private marqueeTex: THREE.CanvasTexture;
  private parkedCar: Vehicle | null = null;
  private seat: '' | 'front' | 'middle' | 'back' = '';
  private seatPicking = false;
  private beats = 0;
  private flicker = false;
  private flickerNext = 0;
  private kitMat: THREE.MeshStandardMaterial | null = null;
  private people: CharacterModel[] = [];
  private usher!: CharacterModel;
  private seats: Seat[] = [];
  private kiosk = { x: CX - 6, z: CZ + 5.2 };
  private popcornPos = { x: CX + 6, z: CZ + 5.2 };
  private desk = { x: CX + 9.6, z: CZ + 4.4 };
  private filmCanvas = document.createElement('canvas');
  private filmCtx: CanvasRenderingContext2D;
  private filmTex: THREE.CanvasTexture;
  private drawAcc = 0;
  private film = -1;
  private filmT = 0;
  private nextFilm = 0;
  private hasTicket = false;
  private lastPop = -999;
  private dim = 1;
  private glowMat!: THREE.MeshStandardMaterial; // one unique emissive: marquee lamps, kiosk lamp, door lamp, projector / screen lamp
  private showing = false;
  private showLeft = 0;
  private showT = 0;
  private showFilm = 0;
  private visible = false;
  private shifting = false;
  private shiftLeft = 0;
  private tasks: Task[] = [];
  private taskIdx = 0;

  constructor(private game: Game) {
    (game as any).cinema = this;
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffe9a8;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;text-align:center';
    game.hud.region('bc').appendChild(this.hint);
    const div = () => document.createElement('div');
    this.panel = div(); this.panel.style.cssText = 'position:fixed;left:50%;bottom:132px;transform:translateX(-50%);width:440px;background:rgba(20,10,6,.92);border:1px solid #d9a83a;border-radius:10px;padding:12px 16px;color:#ffe9a8;font-family:Rajdhani,sans-serif;z-index:35;display:none;box-shadow:0 0 26px rgba(217,168,58,.3)';
    this.pTitle = div(); this.pTitle.style.cssText = 'font-size:22px;font-weight:800;letter-spacing:2px;color:#ffd23f;text-align:center';
    this.pBody = div(); this.pBody.style.cssText = 'font-size:16px;text-align:center;margin-top:4px;min-height:22px';
    this.pFill = div(); this.pFill.style.cssText = 'height:100%;width:100%;background:linear-gradient(90deg,#8a1f2e,#d9a83a)';
    const bar = div(); bar.style.cssText = 'position:relative;height:12px;margin-top:10px;background:#2a1a12;border:1px solid #d9a83a;border-radius:6px;overflow:hidden';
    bar.append(this.pFill); this.panel.append(this.pTitle, this.pBody, bar);
    (document.getElementById('ui') ?? document.body).appendChild(this.panel);
    this.filmCanvas.width = 512; this.filmCanvas.height = 288;
    this.filmCtx = this.filmCanvas.getContext('2d')!;
    this.filmTex = new THREE.CanvasTexture(this.filmCanvas);
    this.filmTex.colorSpace = THREE.SRGBColorSpace;
    this.marqueeCanvas.width = 768; this.marqueeCanvas.height = 160;
    this.marqueeCtx = this.marqueeCanvas.getContext('2d')!;
    this.marqueeTex = new THREE.CanvasTexture(this.marqueeCanvas);
    this.marqueeTex.colorSpace = THREE.SRGBColorSpace;
    this.loadSeat();
    this.build();
    this.buildPeople();
    this.drawMarquee();
    this.spawnParkedCar();
    this.drawFilm(0, 0);
  }

  debug() {
    return { active: this.open() || this.film >= 0 || this.showing, visible: this.visible, film: this.film, patrons: this.people.length,
      ticket: this.hasTicket, shifting: this.shifting, task: this.taskIdx, showing: this.showing, seat: this.seat || 'none',
      beats: this.beats, flicker: this.flicker, showLeft: Math.ceil(this.showLeft), car: !!this.parkedCar,
      tod: +this.game.gfx.timeOfDay.toFixed(2) };
  }

  busy() { return this.showing || this.film >= 0 || this.shifting; }

  private X(u: number) { return CX + u; }
  private Z(v: number) { return CZ + v; }
  private open() { const h = this.game.gfx.timeOfDay; return h >= 10 && h < 23; }
  private dist(x: number, z: number) { const p = this.game.player.position; return Math.hypot(p.x - x, p.z - z); }

  private build() {
    const root = new THREE.Group(); root.name = 'cinema-root'; this.root = root; this.game.gfx.scene.add(root);
    const r = new Room('Rialto Cinema', this.game.world, root, 0xffe6b0);
    this.room = r;
    const k = r.kit;
    // carpet floor (red auditorium, cream lobby) + tiered risers
    for (let i = 0; i < 24; i++) for (let j = 0; j < 14; j++) { const v = -HD + 0.3 + j; k.box(this.X(-HW + 0.3 + i), FY, this.Z(v), 1, 0.02, 1, v > 2.5 ? CREAM : (i % 2 ? RED : 0x7a1a28), 0, 0, 4); }
    for (let row = 0; row < 4; row++) k.box(CX, FY, this.Z(-5.1 + row * 2.0), 20, 0.16 + row * 0.16, 1.7, 0x6a141f, 0, 0, 4);
    // walls: north (screen), sides, south with door gap at centre
    k.box(CX, FY, this.Z(-HD), W, H, 0.15, 0x2a2521);
    r.solid(CX, FY, this.Z(-HD), HW, H / 2, 0.08);
    for (const s of [-1, 1]) { k.box(this.X(s * HW), FY, CZ, 0.15, H, D, 0x3a2e26); r.solid(this.X(s * HW), FY, CZ, 0.08, H / 2, HD); }
    for (const s of [-1, 1]) { k.box(this.X(s * 6.1), FY, this.Z(HD), 5.8, H, 0.15, 0x4a3a2c); r.solid(this.X(s * 6.1), FY, this.Z(HD), 2.9, H / 2, 0.08); }
    k.box(CX, FY + 2.55, this.Z(HD), 2.2, H - 2.55, 0.15, 0x4a3a2c);
    r.solid(CX, FY + 2.55, this.Z(HD), 1.1, (H - 2.55) / 2, 0.08);
    r.ceiling(CX - HW, CZ - HD, CX + HW, CZ + HD, FY + H, 0x2e2a26, false);
    for (const u of [-8, -4, 0, 4, 8]) for (const v of [-4, 0, 4]) r.panel(this.X(u), FY + H, this.Z(v), 1.4, 0.7, 3.6);
    // screen (12 m, slightly curved look via a centre bulge strip) + frame
    k.box(CX, FY + 1.6, this.Z(-HD) + 0.12, 12.4, 4.0, 0.1, GOLD, 0, 1.2);
    const screen = new THREE.Mesh(new THREE.PlaneGeometry(12, 3.6), mats.basic({ map: this.filmTex }));
    screen.position.set(CX, FY + 1.9, this.Z(-HD) + 0.18); screen.name = 'rialto-screen';
    r.group.add(screen);
    k.box(CX - 6.4, FY, this.Z(-HD) + 0.3, 0.5, 4.2, 0.3, DARK);
    k.box(CX + 6.4, FY, this.Z(-HD) + 0.3, 0.5, 4.2, 0.3, DARK);
    // projector booth above the screen with a blinking lamp
    k.box(CX, FY + 3.0, this.Z(-HD) + 0.35, 4.2, 1.3, 0.7, 0x14161c);
    this.glowMat = mats.unique({ color: 0xfff2c8, emissive: 0xffc861, emissiveIntensity: 2, roughness: 0.4 });
    const lamp = new THREE.Mesh(new THREE.SphereGeometry(0.14, 10, 8), this.glowMat);
    lamp.position.set(CX - 1.7, FY + 3.3, this.Z(-HD) + 0.35); lamp.name = 'projector-lamp';
    r.group.add(lamp);
    // ---- 40 instanced seats: cushion + back merged into one geometry ----
    const cushion = new THREE.BoxGeometry(0.62, 0.12, 0.55).translate(0, 0.45, 0);
    const back = new THREE.BoxGeometry(0.62, 0.72, 0.12).translate(0, 0.86, 0.28);
    const seatGeo = mergeGeometries([cushion, back])!;
    const seatMesh = new THREE.InstancedMesh(seatGeo, mats.std({ color: 0x9a2436, roughness: 0.7 }), 40);
    const dummy = new THREE.Object3D();
    let si = 0;
    for (let row = 0; row < 4; row++) {
      const y = FY + 0.16 + row * 0.16, z = this.Z(-4.6 + row * 2.0);
      for (let c = 0; c < 10; c++) {
        const x = this.X(-8.1 + c * 1.8);
        this.seats.push({ x, z, y });
        dummy.position.set(x, y, z); dummy.rotation.set(0, 0, 0); dummy.scale.set(1, 1, 1); dummy.updateMatrix();
        seatMesh.setMatrixAt(si++, dummy.matrix);
        r.seat(x, y, z, Math.PI);
      }
      r.solid(CX, y, z, 9.5, 0.25, 0.35);
    }
    seatMesh.name = 'rialto-seats'; seatMesh.instanceMatrix.needsUpdate = true;
    r.group.add(seatMesh);
    // aisle carpet strips + star lamps on the side walls
    for (const s of [-1, 1]) for (let i = 0; i < 6; i++) {
      k.box(this.X(s * 10.6), FY, this.Z(-4.5 + i * 1.8), 0.5, 0.03, 0.9, GOLD, 0, 1.0);
      k.lump(this.X(s * 11.8), FY + 2.4, this.Z(-4.5 + i * 1.8), 0.16, 0.16, 0.16, 0xffd23f, 0, 1.6);
    }
    // ---- ticket kiosk (west lobby) ----
    k.box(this.kiosk.x, FY, this.kiosk.z, 2.6, 1.1, 1.0, WOOD);
    k.box(this.kiosk.x, FY + 1.1, this.kiosk.z, 2.8, 0.08, 1.1, GOLD, 0, 1.0);
    const klamp = new THREE.Mesh(new THREE.SphereGeometry(0.13, 10, 8), this.glowMat);
    klamp.position.set(this.kiosk.x - 0.7, FY + 1.28, this.kiosk.z); klamp.name = 'kiosk-lamp'; r.group.add(klamp);
    k.box(this.kiosk.x + 0.8, FY + 1.2, this.kiosk.z, 0.5, 0.5, 0.4, DARK);
    r.solid(this.kiosk.x, FY, this.kiosk.z, 1.3, 0.55, 0.5); r.look(this.kiosk.x, FY, this.kiosk.z - 1.2, Math.PI);
    // ---- popcorn stand (east lobby) ----
    k.box(this.popcornPos.x, FY, this.popcornPos.z, 2.8, 1.0, 1.1, RED);
    k.box(this.popcornPos.x, FY + 1.0, this.popcornPos.z, 3.0, 0.08, 1.2, GOLD, 0, 1.0);
    for (let i = 0; i < 4; i++) k.lump(this.popcornPos.x - 1.1 + i * 0.7, FY + 1.1, this.popcornPos.z, 0.22, 0.2, 0.22, 0xffe9b8, 0, 0.8);
    k.box(this.popcornPos.x, FY + 1.35, this.popcornPos.z, 0.9, 0.5, 0.9, TEAL);
    r.solid(this.popcornPos.x, FY, this.popcornPos.z, 1.4, 0.5, 0.55); r.look(this.popcornPos.x, FY, this.popcornPos.z - 1.2, Math.PI);
    // ---- usher desk ----
    k.box(this.desk.x, FY, this.desk.z, 2.2, 1.0, 0.9, WOOD);
    k.box(this.desk.x, FY + 1.0, this.desk.z, 2.4, 0.08, 1.0, GOLD, 0, 1.0);
    k.lump(this.desk.x, FY + 1.15, this.desk.z, 0.18, 0.12, 0.12, 0x9be8ff, 0, 1.4);
    r.solid(this.desk.x, FY, this.desk.z, 1.1, 0.5, 0.45); r.look(this.desk.x, FY, this.desk.z - 1.2, Math.PI);
    // ---- 4 poster boards on the side walls ----
    const posters = ['BAY CHASE', 'ROBOT CAT', 'SUNSET HEIST', 'MIDNIGHT DRIVE'];
    for (let i = 0; i < 4; i++) {
      const side = i % 2 ? 1 : -1, z = this.Z(-3.5 + Math.floor(i / 2) * 4.2);
      const tex = canvasTex(256, 384, (g) => {
        const hues = ['#1a6a9a', '#7a2f9a', '#c94a1a', '#1a4a2a'];
        g.fillStyle = hues[i]; g.fillRect(0, 0, 256, 384);
        g.fillStyle = '#ffd23f'; g.font = 'bold 44px Rajdhani, sans-serif'; g.textAlign = 'center';
        g.fillText(posters[i].split(' ')[0], 128, 90); g.fillText(posters[i].split(' ')[1] ?? '', 128, 140);
        g.fillStyle = '#ffffff'; g.font = 'bold 22px Rajdhani, sans-serif';
        g.fillText('RIALTO', 128, 340); g.fillStyle = '#ffd23f'; g.fillText('10:00 - 23:00', 128, 368);
      });
      const m = new THREE.Mesh(new THREE.PlaneGeometry(1.5, 2.25), mats.std({ map: tex, roughness: 0.8 }));
      m.position.set(this.X(side * (HW - 0.12)), FY + 1.35, z); m.rotation.y = side < 0 ? Math.PI / 2 : -Math.PI / 2;
      m.name = 'rialto-poster'; r.group.add(m);
    }
    // lobby curtain valance
    for (let i = 0; i < 12; i++) k.box(this.X(-11 + i * 2), FY + 3.7, this.Z(-6.7), 1.9, 0.7, 0.12, RED, 0, 0.6);
    r.door('swing', CX, FY, this.Z(HD), 0, 1, 2.2, 2.5, doorMaterial(), RED);
    r.tick = (t, dt) => this.tickRoom(t, dt);
    r.finish(new THREE.Vector3(CX - HW, FY, CZ - HD), new THREE.Vector3(CX + HW, FY + H, CZ + HD),
      { x: this.kiosk.x, y: FY, z: this.kiosk.z - 1.2, yaw: Math.PI }, { x: CX, z: this.Z(HD), nx: 0, nz: 1, dist: 32 });
    this.room.group.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh && !this.kitMat && m.name.startsWith('interior-Rialto')) this.kitMat = m.material as THREE.MeshStandardMaterial;
    });
    // exterior: Crown Heights stone front in green and gold, one lit forecourt
    const ex = new DressKit(256);
    ex.box(CX, FY + H, CZ, W + 0.3, 0.12, D + 0.3, 0x2a2521);
    for (const s of [-1, 1]) { ex.box(this.X(s * (HW + 0.05)), FY + H + 0.12, CZ, 0.2, 0.5, D + 0.3, GOLD); ex.box(CX, FY + H + 0.12, this.Z(s * (HD + 0.05)), W + 0.3, 0.5, 0.2, GOLD); }
    ex.box(CX, FY, this.Z(HD) + 3.2, 22, 0.06, 6.4, 0x3a3630); // forecourt slab, south of the door
    roomShell(r, ex, 0x9a6450, false, 3);
    ex.flush(r.ext, 'rialto-shell', sharedDressMaterial(), 420, true);
    const FZ = this.Z(HD) + 0.14;
    const STONE = 0x9a8f7d, GREEN = 0x1f5a44, GLASS = 0x1f4a4a, FRONT_DARK = 0x2a2521;
    const parts: THREE.BufferGeometry[] = [];
    const push = (w: number, h: number, d: number, x: number, y: number, z: number, hex: number) => {
      const g = new THREE.BoxGeometry(w, h, d).toNonIndexed(); g.translate(x, y, z);
      const c = new THREE.Color(hex), n = g.attributes.position.count, arr = new Float32Array(n * 3);
      for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
      g.setAttribute('color', new THREE.BufferAttribute(arr, 3)); parts.push(g);
    };
    for (const u of [-10.6, -5.5, -2.6, 2.6, 5.5, 10.6]) push(0.7, 4.3, 0.42, this.X(u), FY + 2.15, FZ, STONE); // stone pilasters, door gap at centre
    push(21.4, 0.55, 0.42, CX, FY + 0.28, FZ, FRONT_DARK); push(21.4, 0.3, 0.46, CX, FY + 3.55, FZ, GOLD);
    push(21.4, 0.85, 0.38, CX, FY + 3.95, FZ, GREEN);
    for (const [x0, x1] of [[-10.2, -5.9], [-5.1, -3.0], [3.0, 5.1], [5.9, 10.2]] as const) push(x1 - x0, 2.9, 0.12, (x0 + x1) / 2 + CX, FY + 1.85, FZ, GLASS);
    push(11.4, 1.8, 2.6, CX, FY + 4.55, this.Z(HD) + 1.25, GREEN); // projecting marquee
    push(11.6, 0.18, 2.8, CX, FY + 5.52, this.Z(HD) + 1.25, GOLD); push(11.6, 0.18, 2.8, CX, FY + 3.58, this.Z(HD) + 1.25, GOLD);
    const fgeo = mergeGeometries(parts, false); parts.forEach((g) => g.dispose());
    if (fgeo) { const m = new THREE.Mesh(fgeo, mats.std({ vertexColors: true, roughness: 0.8, metalness: 0.15 })); m.name = 'rialto-stone-front'; m.castShadow = false; r.ext.add(m); }
    this.marqueeMat = mats.unique({ map: this.marqueeTex, emissive: 0xffffff, emissiveIntensity: 1.25, roughness: 0.4 }); this.marqueeMat.emissiveMap = this.marqueeTex;
    const marquee = new THREE.Mesh(new THREE.PlaneGeometry(10.8, 1.44), this.marqueeMat);
    marquee.position.set(CX, FY + 4.55, this.Z(HD) + 2.58); marquee.name = 'rialto-marquee'; r.ext.add(marquee);
    for (let i = 0; i < 7; i++) { const bulb = new THREE.Mesh(new THREE.SphereGeometry(0.13, 10, 8), this.glowMat); bulb.position.set(CX - 5 + i * 1.66, FY + 3.42, this.Z(HD) + 2.5); bulb.name = 'marquee-lamp'; r.ext.add(bulb); }
    const dlamp = new THREE.Mesh(new THREE.SphereGeometry(0.16, 10, 8), this.glowMat);
    dlamp.position.set(CX, FY + 2.95, FZ + 0.1); dlamp.name = 'door-lamp'; r.ext.add(dlamp);
    props.add(r.ext, 'neon', { x: this.X(-8), y: FY + 3.1, z: FZ + 0.12, text: 'FILMS', color: 0xffc861 });
    props.add(r.ext, 'lamp', { x: this.X(-7.5), z: this.Z(HD) + 3.4 });
    props.add(r.ext, 'floodlight', { x: this.X(-10.8), z: this.Z(HD) + 1.6, rotY: Math.PI / 2, color: 0xffc861 });
    props.add(r.ext, 'desk', { x: this.X(-4), z: this.Z(HD) + 3.4, rotY: 0, text: 'TICKETS', color: 0xd9a83a });
    props.add(r.ext, 'stall', { x: this.X(4.6), z: this.Z(HD) + 3.2, rotY: 0, text: 'POPCORN', color: 0xd9a83a });
    props.add(r.ext, 'cones', { x: this.X(8.6), z: this.Z(HD) + 3.6, rotY: 0, color: 0xff7a2a });
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: this.Z(HD) + 2.2, scale: 2.8, color: 0xffc861, owner: root });
    r.impostor(glowPanel(CX, FY + 1.4, this.Z(HD) + 0.1, 6, 2.6, 0.1, 0xffd9a0, 'rialto-impostor'));
  }

  private person(def: typeof MODELS.man, female: boolean, x: number, y: number, z: number, yaw: number, clip: 'idle' | 'sit', usher = false): CharacterModel {
    const m = new CharacterModel(def); m.applyLook(randomLook('casual', female, () => 0.15 + this.people.length * 0.13));
    m.object.position.set(x, y, z); m.object.rotation.y = yaw; m.object.visible = false; this.room.group.add(m.object);
    m.whenReady.then(() => m.play(clip, 0)).catch(() => {}); if (usher) this.usher = m; else this.people.push(m); return m;
  }

  private buildPeople() {
    // 8 seated patrons on fixed seats (front + back rows, aisle-side gaps)
    const spots: [number, number][] = [[-6.3, -4.6], [-2.7, -4.6], [2.7, -4.6], [6.3, -4.6], [-6.3, -0.6], [-2.7, -0.6], [2.7, -0.6], [6.3, -0.6]];
    spots.forEach(([u, v], i) => { const s = this.seats[(v < -3 ? 0 : 2) * 10 + Math.round((u + 8.1) / 1.8)]; this.person(i % 2 ? MODELS.woman : MODELS.man, i % 2 === 1, s.x, s.y + 0.1, s.z, Math.PI, 'sit'); });
    this.person(MODELS.man, false, this.X(10.4), FY, this.Z(-1), Math.PI, 'idle', true);
  }

  private loadSeat() { try { const s = localStorage.getItem('havocbay-cinema-seat'); if (s === 'front' || s === 'middle' || s === 'back') this.seat = s; } catch { /* first run */ } }
  private saveSeat() { try { localStorage.setItem('havocbay-cinema-seat', this.seat); } catch { /* private mode */ } }
  private spawnParkedCar() {
    try {
      this.parkedCar = this.game.spawnVehicle('sedan', new THREE.Vector3(192, 0.9, -28.5), Math.PI / 2, 0x2a6fd8);
      this.parkedCar.input.handbrake = true;
    } catch { this.parkedCar = null; }
  }
  private seatSpot(): Seat | undefined {
    const row = this.seat === 'front' ? 0 : this.seat === 'back' ? 2 : 1;
    return this.seats[row * 10 + 5];
  }
  private drawMarquee() {
    const g = this.marqueeCtx;
    g.fillStyle = '#12351f'; g.fillRect(0, 0, 768, 160);
    g.strokeStyle = '#d9a83a'; g.lineWidth = 6; g.strokeRect(8, 8, 752, 144);
    g.textAlign = 'center'; g.textBaseline = 'middle';
    g.shadowColor = '#ffd23f'; g.shadowBlur = 18; g.fillStyle = '#ffe9a8';
    g.font = 'bold 62px Rajdhani, sans-serif'; g.fillText('★ CINEMA ★', 384, 58);
    g.shadowBlur = 0; g.fillStyle = '#ffd98a'; g.font = 'bold 34px Rajdhani, sans-serif';
    const line = this.showing ? `${this.seat.toUpperCase()} SEAT  BEATS ${this.beats}/6` : this.seat ? `LAST SEAT: ${this.seat.toUpperCase()}  ·  NOW: ${FILMS[this.nextFilm]}` : `NOW: ${FILMS[this.nextFilm]}  ·  PICK A SEAT`;
    g.fillText(line, 384, 124);
    this.marqueeTex.needsUpdate = true;
  }

  private tickRoom(t: number, dt: number) {
    const open = this.open();
    for (const m of this.people) { m.object.visible = open; if (open) m.update(dt); }
    if (this.usher) {
      this.usher.object.visible = open;
      if (open) { this.usher.update(dt); this.usher.object.rotation.y = Math.PI + Math.sin(t * 0.7) * 0.4; }
    }
    if (this.showing && this.flicker) this.glowMat.emissiveIntensity = Math.sin(t * 37) > 0 ? 2.6 : 0.15; // front-seat flicker: marquee and screen lamps stutter together
    else if (!this.showing) this.glowMat.emissiveIntensity = open && (this.film >= 0 || Math.sin(t * 3) > 0) ? 2.2 : 0.15;
  }

  private drawFilm(t: number, idx: number) {
    const g = this.filmCtx, Wd = 512, Ht = 288;
    if (idx === 0) {
      const sky = g.createLinearGradient(0, 0, 0, 180); sky.addColorStop(0, '#79c8e8'); sky.addColorStop(1, '#d8f2ff');
      g.fillStyle = sky; g.fillRect(0, 0, Wd, 180);
      g.fillStyle = '#1a7aa8'; g.fillRect(0, 180, Wd, 108); g.fillStyle = '#ffe9a8'; g.beginPath(); g.arc(90, 60, 30, 0, 7); g.fill();
      const carX = ((t * 55) % 620) - 40;
      g.fillStyle = '#e8323c'; g.fillRect(carX, 190, 90, 26); g.fillRect(carX + 14, 172, 52, 22);
      g.fillStyle = '#b8e8ff'; g.fillRect(carX + 18, 176, 44, 14);
      g.fillStyle = '#222'; g.beginPath(); g.arc(carX + 20, 216, 11, 0, 7); g.arc(carX + 70, 216, 11, 0, 7); g.fill();
      g.strokeStyle = 'rgba(255,255,255,.8)'; g.lineWidth = 3;
      for (let i = 0; i < 4; i++) { const y = 196 + i * 14; g.beginPath(); g.moveTo(carX - 26 - ((t * 90 + i * 22) % 40), y); g.lineTo(carX - 6, y); g.stroke(); }
      g.fillStyle = '#fff'; g.font = 'bold 26px sans-serif'; g.fillText('BAY CHASE', 24, 40);
    } else if (idx === 1) {
      g.fillStyle = '#141428'; g.fillRect(0, 0, Wd, Ht);
      g.strokeStyle = 'rgba(120,200,255,.35)'; g.lineWidth = 1;
      for (let x = 0; x < Wd; x += 32) { g.beginPath(); g.moveTo(x, 0); g.lineTo(x, Ht); g.stroke(); }
      for (let y = 0; y < Ht; y += 32) { g.beginPath(); g.moveTo(0, y); g.lineTo(Wd, y); g.stroke(); }
      const cx = 150 + Math.sin(t * 1.3) * 120, cy = 150 + Math.cos(t * 2.1) * 30;
      g.fillStyle = '#c9d4e0'; g.fillRect(cx - 34, cy - 18, 68, 44);
      g.fillStyle = '#8a9ab0'; g.beginPath(); g.moveTo(cx - 30, cy - 18); g.lineTo(cx - 14, cy - 48); g.lineTo(cx - 6, cy - 18); g.fill();
      g.beginPath(); g.moveTo(cx + 30, cy - 18); g.lineTo(cx + 14, cy - 48); g.lineTo(cx + 6, cy - 18); g.fill();
      g.fillStyle = '#ffd23f'; g.beginPath(); g.arc(cx - 12, cy - 2, 6, 0, 7); g.arc(cx + 12, cy - 2, 6, 0, 7); g.fill();
      g.fillStyle = '#2a2f3a'; g.fillRect(cx - 22, cy + 8, 44, 6);
      g.strokeStyle = '#ffd23f'; g.lineWidth = 4;
      g.beginPath(); g.moveTo(cx - 34, cy + 26); g.lineTo(cx - 34 - Math.sin(t * 6) * 8, cy + 52); g.moveTo(cx + 34, cy + 26); g.lineTo(cx + 34 + Math.sin(t * 6) * 8, cy + 52); g.stroke();
      g.fillStyle = '#fff'; g.font = 'bold 26px sans-serif'; g.fillText('ROBOT CAT', 24, 40);
    } else {
      const sky = g.createLinearGradient(0, 0, 0, Ht); sky.addColorStop(0, '#3a1a4a'); sky.addColorStop(0.55, '#c94a2a'); sky.addColorStop(1, '#ff9a3a');
      g.fillStyle = sky; g.fillRect(0, 0, Wd, Ht);
      g.fillStyle = '#ffe9a8'; g.beginPath(); g.arc(386, 110, 34, 0, 7); g.fill(); g.fillStyle = '#2a1c14'; g.fillRect(0, 230, Wd, 58);
      g.fillStyle = '#c9d4e0'; g.fillRect(80, 150, 90, 80); g.fillStyle = '#8a9ab0'; g.fillRect(104, 176, 42, 28);
      const fx = 200 + ((t * 18) % 260);
      g.fillStyle = '#14161c'; g.beginPath(); g.arc(fx, 168, 13, 0, 7); g.fill(); g.fillRect(fx - 8, 182, 16, 48);
      g.fillStyle = '#ffd23f'; g.fillRect(fx - 70, 216, 56, 16);
      g.fillStyle = '#fff'; g.font = 'bold 26px sans-serif'; g.fillText('SUNSET HEIST', 24, 40);
    }
    if (t < 3) {
      g.fillStyle = 'rgba(0,0,0,.75)'; g.fillRect(0, 0, Wd, Ht);
      g.fillStyle = '#ffd23f'; g.font = 'bold 44px sans-serif'; g.textAlign = 'center';
      g.fillText('NOW SHOWING', Wd / 2, 130); g.fillText(FILMS[idx], Wd / 2, 185);
      g.textAlign = 'left';
    }
    this.filmTex.needsUpdate = true;
  }

  private startFilm() {
    const s = this.seats[1];
    this.film = this.nextFilm; this.nextFilm = (this.nextFilm + 1) % 3; this.filmT = 0; this.drawAcc = 0;
    this.hasTicket = false;
    this.game.player.frozen = true;
    this.game.player.teleport(new THREE.Vector3(s.x, FY, s.z));
    this.game.player.facing = Math.PI;
    this.pTitle.textContent = `NOW SHOWING - ${FILMS[this.film]}`;
    this.panel.style.display = 'block';
    this.game.bus.emit('toast', { big: FILMS[this.film], small: 'Sit back - E to leave the auditorium' });
  }

  private endFilm() {
    this.film = -1;
    this.game.player.frozen = false; this.game.player.velocity.set(0, 0, 0);
    this.game.player.teleport(new THREE.Vector3(CX, FY, this.Z(1.5)));
    this.panel.style.display = 'none';
    this.game.bus.emit('toast', { big: 'INTERMISSION', small: 'Buy another ticket at the kiosk' });
  }

  private startShift() {
    this.shifting = true; this.shiftLeft = 600; this.taskIdx = 0; this.tasks = [];
    for (const s of this.seats.filter((_, i) => i % 5 === 0).slice(0, 5)) this.tasks.push({ kind: 'seat', x: s.x, z: s.z + 1.1, label: 'Usher a patron to their seat' });
    for (let i = 0; i < 3; i++) this.tasks.push({ kind: 'spill', x: this.X(-6 + i * 6), z: this.Z(-2 + i * 2), label: 'Clear a popcorn spill' });
    this.pTitle.textContent = 'USHER SHIFT'; this.panel.style.display = 'block';
    this.game.bus.emit('toast', { big: 'USHER SHIFT STARTED', small: 'Follow the task - 5 patrons, 3 spills, 10 minutes' });
  }

  private finishShift(pay: boolean) {
    const was = this.shifting;
    this.shifting = false; this.panel.style.display = 'none';
    if (was && pay) {
      const payAmt = 150 + Math.round(Math.random() * 150);
      this.game.bus.emit('cash', { amount: payAmt, reason: 'usher shift' });
      this.game.bus.emit('toast', { big: 'SHIFT COMPLETE', small: `Well worked - +${payAmt} dollars` });
    } else if (was) this.game.bus.emit('toast', { big: 'SHIFT OVER', small: 'The manager shakes his head' });
  }

  private buyPopcorn() {
    if (this.game.time - this.lastPop < 30) { this.game.bus.emit('toast', { big: 'POPCORN', small: 'One serving per 30 seconds' }); return; }
    if (this.game.player.cash < POP_PRICE) { this.game.bus.emit('toast', { big: 'POPCORN', small: `${POP_PRICE} dollars a bucket` }); return; }
    this.game.bus.emit('cash', { amount: -POP_PRICE, reason: 'popcorn' }); this.lastPop = this.game.time;
    this.game.player.health = Math.min(100, this.game.player.health + POP_HEAL);
    this.game.bus.emit('toast', { big: 'POPCORN!', small: `+${POP_HEAL} HP - crunchy and salty` });
  }

  private async startSeatChoice() {
    if (this.showing || this.film >= 0 || this.seatPicking || this.shifting) return;
    if (!this.open()) { this.game.bus.emit('toast', { big: 'RIALTO CLOSED', small: 'Seat Choice shows 10:00-23:00' }); return; }
    if (!charge(this.game, PAY.petty, 'seat choice show')) { this.game.bus.emit('toast', { big: 'SEAT CHOICE', small: `${PAY.petty} dollars at the ticket desk` }); return; }
    this.seatPicking = true;
    let pick: string | null = null;
    try {
      pick = await (this.game as any).dialogue?.play([
        { who: 'Usher', text: 'Front, middle or back? Pick once - the whole show follows your seat.',
          choice: [{ label: 'Front - flickery', value: 'front' }, { label: 'Middle - steady', value: 'middle' }, { label: 'Back - clears 25 heat', value: 'back' }] },
      ]);
    } catch { pick = null; }
    this.seatPicking = false;
    if (this.disposed) return;
    if (pick !== 'front' && pick !== 'middle' && pick !== 'back') { this.game.bus.emit('cash', { amount: PAY.petty, reason: 'seat choice refund' }); return; }
    this.seat = pick; this.saveSeat();
    if (pick === 'back') { try { this.game.wanted.addHeat(-25); } catch { /* wanted optional */ } }
    this.startShow();
  }

  private startShow() {
    this.showing = true; this.showLeft = 120; this.showT = 0; this.showFilm = this.nextFilm; this.nextFilm = (this.nextFilm + 1) % 3;
    this.beats = 0; this.flicker = false; this.flickerNext = 8;
    this.glowMat.emissiveIntensity = 2.2;
    this.drawMarquee();
    this.game.bus.emit('mission', { kind: 'start', id: 'rialto-seat-choice', text: `Seat Choice: ${this.seat} - hold for 6 beats` });
    this.game.bus.emit('toast', { big: `${this.seat.toUpperCase()} SEAT SHOW`, small: this.seat === 'front' ? 'Hold at your seat - flicker costs 10 s' : this.seat === 'back' ? 'Heat cleared - hold at your seat' : 'Steady show - hold at your seat for 6 beats' });
  }

  private bankBeat() {
    if (!this.showing) return;
    if (this.flicker && this.seat === 'front') {
      this.showLeft -= 10;
      this.game.bus.emit('toast', { big: 'FLICKER!', small: '-10 s - wait for the lamps to settle' });
      if (this.showLeft <= 0) this.endShow(false);
      return;
    }
    this.beats++;
    this.drawMarquee();
    this.game.bus.emit('toast', { big: `BEAT ${this.beats}/6`, small: this.beats >= 6 ? 'Show complete - paid!' : 'Keep holding at your seat' });
    if (this.beats >= 6) this.endShow(true);
  }

  private endShow(win: boolean) {
    if (!this.showing) return;
    this.showing = false; this.flicker = false;
    this.drawMarquee();
    if (win) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'seat choice show' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'rialto-seat-choice' });
      this.game.bus.emit('toast', { big: 'SHOW BANKED', small: `6 beats in the ${this.seat} seats - +${PAY.job} dollars` });
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'rialto-seat-choice' });
      this.game.bus.emit('toast', { big: 'SHOW OVER', small: 'The show ended - pick a seat again at the desk' });
    }
  }

  update(dt: number) {
    if (this.disposed) return;
    const p = this.game.player.position;
    this.visible = this.room.group.visible;
    if (Math.hypot(p.x - CX, p.z - CZ) < 150) this.game.frameBlips.push({ x: CX, z: CZ, color: '#ffd23f' });
    this.marqueeMat.emissiveIntensity = 1.1 + this.game.gfx.night * 0.4;
    const wantDim = this.film >= 0 ? 0.3 : this.open() ? 1 : 0.45;
    if (wantDim !== this.dim) {
      this.dim = wantDim;
      if (this.kitMat) this.kitMat.color.setScalar(wantDim);
    }
    if (this.showing) {
      const distC = Math.hypot(p.x - CX, p.z - CZ);
      this.showLeft -= dt; this.showT += dt;
      if (this.seat === 'front') { // flicker breaks holds: 4 s every ~12 s
        if (!this.flicker && this.showT >= this.flickerNext) { this.flicker = true; this.game.bus.emit('toast', { big: 'FLICKER', small: 'The lamps are stuttering - holds cost 10 s' }); }
        else if (this.flicker && this.showT >= this.flickerNext + 4) { this.flicker = false; this.flickerNext = this.showT + 12; }
      }
      if (!this.flicker) this.glowMat.emissiveIntensity = 1.8 + Math.sin(this.game.time * 6) * 0.5;
      this.drawAcc += dt;
      if (distC < 300 && this.drawAcc >= 1 / 12) { this.drawAcc = 0; this.drawFilm(this.showT, this.showFilm); }
      this.hint.textContent = `${this.seat.toUpperCase()} SEAT - BEATS ${this.beats}/6 - ${Math.max(0, Math.ceil(this.showLeft))} s${this.flicker ? ' - FLICKER!' : ''}`;
      this.hint.style.opacity = distC < 80 ? '1' : '0';
      if (distC < 300) {
        const s = this.seatSpot();
        if (s) (this.game as any).interact?.offer({ id: 'rialto-seat-beat', x: s.x, y: s.y + 1, z: s.z + 0.9, r: 2.6, priority: 5, hold: 1,
          label: this.flicker ? `FLICKER - hold costs 10 s` : `Hold - beat ${this.beats + 1}/6 (${this.seat} seat)`, act: () => this.bankBeat() });
      }
      if (this.showLeft <= 0) { this.endShow(false); return; }
      return;
    }
    if (Math.hypot(p.x - CX, p.z - CZ) > 300) { this.hint.style.opacity = '0'; return; }
    if (this.film >= 0) {
      this.filmT += dt; this.drawAcc += dt;
      if (Math.hypot(p.x - CX, p.z - CZ) < 600 && this.drawAcc >= 1 / 12) { this.drawAcc = 0; this.drawFilm(this.filmT, this.film); }
      this.pBody.textContent = `${FILMS[this.film]} - ${Math.ceil(FILM_LEN - this.filmT)} s left - E to leave`;
      this.pFill.style.width = `${(this.filmT / FILM_LEN) * 100}%`;
      if (this.game.input.pressed('KeyE') || this.filmT >= FILM_LEN) this.endFilm();
      return;
    }
    if (this.shifting) {
      this.shiftLeft -= dt;
      const task = this.tasks[this.taskIdx];
      this.pBody.textContent = task ? `${task.label} (${this.taskIdx + 1}/8) - ${Math.ceil(this.shiftLeft)} s left` : '';
      this.pFill.style.width = `${(this.shiftLeft / 600) * 100}%`;
      if (this.shiftLeft <= 0) { this.finishShift(false); return; }
      if (task && Math.hypot(p.x - task.x, p.z - task.z) < 2.6 && this.game.input.pressed('KeyE')) {
        this.taskIdx++;
        if (this.taskIdx >= this.tasks.length) this.finishShift(true);
        else this.game.bus.emit('toast', { big: task.kind === 'seat' ? 'SEATED!' : 'SPILL CLEARED!', small: `${this.taskIdx}/8 done` });
        return;
      }
    }
    if (Math.hypot(p.x - CX, p.z - CZ) > 600 || this.game.player.vehicle) { this.hint.style.opacity = '0'; return; }
    if (!this.open()) {
      this.hint.textContent = 'RIALTO CINEMA - CLOSED (10:00-23:00)';
      this.hint.style.opacity = Math.hypot(p.x - CX, p.z - CZ) < 60 ? '1' : '0';
      return;
    }
    if (!this.showing && !this.seatPicking && !this.game.player.vehicle && !this.shifting && this.dist(this.X(-4), this.Z(HD) + 3.4) < 12) {
      (this.game as any).interact?.offer({ id: 'rialto-seat-choice', x: this.X(-4), y: FY + 1, z: this.Z(HD) + 3.4, r: 4, priority: 4,
        label: `Seat Choice show - ${PAY.petty} dollars (pick front, middle or back)`, act: () => this.startSeatChoice() });
    }
    const nearKiosk = this.dist(this.kiosk.x, this.kiosk.z - 1.2) < 2.5;
    const nearPop = this.dist(this.popcornPos.x, this.popcornPos.z - 1.2) < 2.5;
    const nearDesk = this.dist(this.desk.x, this.desk.z - 1.2) < 2.5;
    let nearSeat: Seat | null = null;
    for (const s of this.seats) if (this.dist(s.x, s.z + 0.9) < 2.2) { nearSeat = s; break; }
    this.hint.textContent = nearKiosk ? (this.hasTicket ? 'TICKET IN HAND - take a seat' : `E - Ticket · ${TICKET} dollars`) :
      nearPop ? `E - Popcorn · ${POP_PRICE} dollars · +${POP_HEAL} HP` :
      nearDesk ? (this.shifting ? 'Shift in progress - follow the task' : 'E - Usher shift · 10 min · 150-300 dollars') :
      nearSeat ? (this.hasTicket ? `E - Watch ${FILMS[this.nextFilm]}` : 'E - No ticket: buy one at the kiosk') : '';
    this.hint.style.opacity = this.hint.textContent ? '1' : '0';
    if (this.showing) return; // frame seats are offers during a show
    if (!this.game.input.pressed('KeyE')) return;
    if (nearKiosk && !this.hasTicket) {
      if (this.game.player.cash < TICKET) this.game.bus.emit('toast', { big: 'TICKET', small: `${TICKET} dollars at the kiosk` });
      else { this.game.bus.emit('cash', { amount: -TICKET, reason: 'cinema ticket' }); this.hasTicket = true; this.game.bus.emit('toast', { big: 'TICKET!', small: `Next up: ${FILMS[this.nextFilm]} - pick a seat` }); }
    } else if (nearPop) this.buyPopcorn();
    else if (nearDesk && !this.shifting) this.startShift();
    else if (nearSeat && this.hasTicket) this.startFilm();
    else if (nearSeat) this.game.bus.emit('toast', { big: 'NO TICKET', small: 'Buy a ticket at the kiosk first' });
  }

  dispose() {
    if (this.disposed) return; this.disposed = true;
    this.showing = false; this.film = -1; this.shifting = false;
    this.panel.style.display = 'none';
    this.hint.remove(); this.panel.remove();
    this.ring?.remove(); this.ring = null;
    try { dropInteriors((r) => r.name === 'Rialto Cinema'); } catch { /* already gone */ }
    if (this.room) for (const c of this.room.bodies) { try { this.game.world.removeCollider(c, false); } catch { /* already gone */ } }
    if (this.parkedCar && !this.parkedCar.destroyed && this.game.player.vehicle !== this.parkedCar) { try { this.game.removeVehicle(this.parkedCar); } catch { /* already gone */ } }
    this.parkedCar = null;
    this.glowMat?.dispose(); this.marqueeMat?.dispose();
    this.filmTex.dispose(); this.marqueeTex.dispose();
    if (this.root) { this.game.gfx.scene.remove(this.root); this.root = null; }
    delete (this.game as any).cinema;
  }
}

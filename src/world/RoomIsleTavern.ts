/**
 * S3303 — The Isle Tavern, Puerto Fortuna rebuild: an 18 x 11 m whitewashed stucco
 * walk-in tavern at (-590, 1818), north door facing -z toward the quay. Built on the
 * Room / INTERIORS pattern (id 'tavern'), so InteriorLife opens the door and
 * portal-culls the room. Inside: a long west-wall bar with 6 stools, a dartboard on
 * the east wall, a fishing-rod rack on the south wall, a cook behind the bar and
 * 6 islanders. The tide bell over the quay door rings in and out on its own tide
 * cycle (10 s ringing, 14 s silent; rain shortens it); the bell and the quay
 * lantern pulse on one unique emissive material. The Tide Throw: one offer at the
 * dart board for PAY.petty starts a 90-second round — a throw only counts while
 * the bell rings, a silent-window throw costs 10 s, 5 ringing throws pay PAY.job.
 * Rod rental (10 dollars, 3 fish at the quay pays 60) and bar drinks (+20 HP)
 * stay. Open 10:00-23:00. debug() for the show.
 */
import * as THREE from 'three';
import { mats } from '../render/Mats';
import { props } from '../render/PropKit';
import type { Game, System } from '../core/Game';
import { PAY } from '../systems/Bank';
import { charge } from '../core/Wallet';
import { Room, doorMaterial, pane, glowPanel } from './Interiors';
import { DressKit, sharedDressMaterial } from './DressKit';
import { roomShell } from './RoomShell';
import { canvasTex } from './Materials';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = -590, CZ = 1818;
const W = 18, D = 11, H = 3.4;
const QUAY_X = -590, QUAY_Z = 1755;
const WOOD = 0x8a5f38, WOOD2 = 0x6e4a2c, WOOD3 = 0xa87a4c, DARK = 0x2a2018;
const PLASTER = 0xf7f0dd, TEAL = 0x2a6a70, RUST = 0xb04a2a, SAND = 0xdcc9a0;
const CORAL = 0xff6b4a, GOLD = 0xffd23f, CREAM = 0xf4ecd8;
const ROD_PRICE = 10, FISH_PAY = 60, DRINK_PRICE = 8, FISH_TIME = 300;
const TIDE_TIME = 90, TIDE_NEED = 5;

interface Person { model: CharacterModel; baseY: number; phase: number; kind: 'cook' | 'seated' | 'darter'; }

export class RoomIsleTavern implements System {
  static anchor = { x: CX, z: CZ, r: 40 };
  private room!: Room;
  private hint: HTMLDivElement;
  private panel: HTMLDivElement;
  private pTitle: HTMLDivElement;
  private pBody: HTMLDivElement;
  private pFill: HTMLDivElement;
  private pMark: HTMLDivElement;
  private tideMat = mats.unique({ color: 0x6b4a1a, emissive: 0xffc46a, emissiveIntensity: 1, roughness: 0.35, metalness: 0.6 });
  private bellPivot: THREE.Group | null = null;
  private wasRinging = false;
  private kitMat: THREE.MeshStandardMaterial | null = null;
  private people: Person[] = [];
  private patrons: CharacterModel[] = [];
  private dartPos = { x: CX + 8.2, z: CZ - 2 };
  private rodPos = { x: CX - 3, z: CZ + 4.8 };
  private barPos = { x: CX - 7.6, z: CZ + 1 };
  private fy = 1.7;
  private visible = false;
  private dimmed = false;
  private lastBody = '';
  private drinkCd = -1;
  private mode: 'none' | 'tide' | 'fishing' = 'none';
  private tideLeft = 0; private tideHits = 0;
  private fish = 0; private fishT = 0; private fishPhase = 0;
  private fishingUntil = -1;
  private dartLight = new THREE.Mesh(new THREE.SphereGeometry(0.12, 8, 6), this.tideMat);

  constructor(private game: Game) {
    (game as any).tavern = this;
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffe9b0;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;text-align:center';
    game.hud.region('bc').appendChild(this.hint);
    this.panel = document.createElement('div');
    this.panel.style.cssText = 'position:fixed;left:50%;bottom:132px;transform:translateX(-50%);width:420px;background:rgba(46,30,12,.92);border:1px solid #ffb43a;border-radius:10px;padding:12px 16px;color:#fff3d0;font-family:Rajdhani,sans-serif;z-index:35;display:none;box-shadow:0 0 26px rgba(255,180,58,.3)';
    this.pTitle = document.createElement('div');
    this.pTitle.style.cssText = 'font-size:22px;font-weight:800;letter-spacing:2px;color:#ffd23f;text-align:center';
    this.pBody = document.createElement('div');
    this.pBody.style.cssText = 'font-size:16px;text-align:center;margin-top:4px;min-height:22px';
    this.pFill = document.createElement('div');
    this.pFill.style.cssText = 'height:100%;width:100%;background:linear-gradient(90deg,#ffb43a,#ff5a3a)';
    this.pMark = document.createElement('div');
    this.pMark.style.cssText = 'position:absolute;top:-2px;bottom:-2px;width:4px;background:#fff;box-shadow:0 0 8px #fff';
    const bar = document.createElement('div');
    bar.style.cssText = 'position:relative;height:14px;margin-top:10px;background:#2a1c08;border:1px solid #ffb43a;border-radius:7px;overflow:hidden';
    bar.append(this.pFill, this.pMark);
    this.panel.append(this.pTitle, this.pBody, bar);
    (document.getElementById('ui') ?? document.body).appendChild(this.panel);
    try { const y = game.city.heightAt(CX, CZ); if (Number.isFinite(y)) this.fy = y; } catch { /* quay fallback */ }
    this.dartLight.visible = false;
    this.game.gfx.scene.add(this.dartLight);
    this.build();
    this.buildPeople();
  }

  debug() {
    return {
      active: this.open(), visible: this.visible, x: CX, z: CZ, fy: +this.fy.toFixed(2),
      patrons: this.patrons.length, tide: { ringing: this.ringingNow(), left: Math.ceil(Math.max(0, this.tideLeft)), hits: this.tideHits, need: TIDE_NEED },
      fishing: this.mode === 'fishing', fish: this.fish, mode: this.mode,
      tod: +this.game.gfx.timeOfDay.toFixed(2),
    };
  }

  busy() { return this.mode !== 'none'; }
  private X(u: number) { return CX + u; }
  private Z(v: number) { return CZ + v; }
  private open() { const h = this.game.gfx.timeOfDay; return h >= 10 && h < 23; }
  private dist(x: number, z: number) { const p = this.game.player.position; return Math.hypot(p.x - x, p.z - z); }

  private build() {
    const FY = this.fy;
    const root = new THREE.Group(); root.name = 'tavern-root'; this.game.gfx.scene.add(root);
    const r = new Room('Tavern', this.game.world, root, 0xffd9a0);
    this.room = r;
    const k = r.kit;
    const HW = W / 2, HD = D / 2;
    // weathered plank floor
    for (let i = 0; i < 30; i++) for (let j = 0; j < 18; j++)
      k.box(this.X(-HW + 0.3 + i * 0.6), FY, this.Z(-HD + 0.3 + j * 0.6), 0.6, 0.02, 0.6, (i + j) % 2 ? WOOD2 : WOOD3, 0, 0, 4);
    // north wall (z=-HD) with a door gap at u=0, south + side walls
    for (const s of [-1, 1]) {
      k.box(this.X(s * 5.75), FY, this.Z(-D / 2), 6.5, H, 0.15, PLASTER);
      r.solid(this.X(s * 5.75), FY, this.Z(-D / 2), 3.25, H / 2, 0.08);
    }
    k.box(CX, FY + 2.55, this.Z(-D / 2), 2.2, H - 2.55, 0.15, PLASTER);
    r.solid(CX, FY + 2.55, this.Z(-D / 2), 1.1, (H - 2.55) / 2, 0.08);
    k.box(CX, FY, this.Z(HD), W, H, 0.15, PLASTER);
    r.solid(CX, FY, this.Z(HD), HW, H / 2, 0.08);
    for (const s of [-1, 1]) {
      k.box(this.X(s * HW), FY, CZ, 0.15, H, D, PLASTER);
      r.solid(this.X(s * HW), FY, CZ, 0.08, H / 2, HD);
    }
    // timber framing + shutters on the north face
    for (const u of [-7.5, -4.5, 4.5, 7.5]) {
      k.box(this.X(u), FY, this.Z(-HD - 0.08), 0.22, H, 0.1, WOOD2);
      k.box(this.X(u), FY + 1.9, this.Z(-HD - 0.08), 2.4, 1.0, 0.1, CORAL);
      r.window(this.X(u), FY + 1.9, this.Z(-D / 2), 0, -1, 1.2);
      pane(r.ext, this.X(u), FY + 1.9, this.Z(-HD - 0.12), 2.4, 1.0, 0.03, 'tavern-glass');
      r.impostor(glowPanel(this.X(u), FY + 1.9, this.Z(-HD - 0.28), 2.4, 1.0, 0.02, 0xffc46a, 'tavern-impostor'));
    }
    k.box(CX, FY + 2.85, this.Z(-D / 2), W, 0.22, 0.2, WOOD2);
    r.ceiling(CX - HW, CZ - HD, CX + HW, CZ + HD, FY + H, 0x8a6a42, false);
    for (const u of [-6, -2, 2, 6]) for (const v of [-3, 2]) r.pendant(this.X(u), FY + H, this.Z(v), 0.55, DARK, 4.0);
    // ---- long bar along the west wall + 6 stools ----
    k.box(this.X(-8.3), FY, CZ, 0.9, 1.05, 9.6, WOOD);
    k.box(this.X(-8.25), FY + 1.05, CZ, 1.0, 0.07, 9.8, WOOD3);
    k.box(this.X(-8.3), FY + 1.12, CZ - 4.2, 0.7, 0.5, 1.6, DARK); // till
    k.lump(this.X(-8.3), FY + 1.37, CZ - 4.2, 0.22, 0.09, 0.14, 0x7fe8ff, 0, 1.6);
    for (let i = 0; i < 6; i++) {
      const z = this.Z(-4.2 + i * 1.7);
      k.prism(this.X(-7.45), FY, z, 0.06, 0.62, DARK, 6);
      k.prism(this.X(-7.45), FY + 0.62, z, 0.34, 0.07, RUST, 8);
      k.lump(this.X(-7.9), FY + 1.15, z, 0.09, 0.16, 0.09, 0xffd23f, 0, 1.4); // pint in front
      r.look(this.X(-6.9), FY, z, Math.PI / 2);
      r.seat(this.X(-7.45), FY + 0.7, z, Math.PI / 2);
    }
    r.solid(this.X(-8.3), FY, CZ, 0.45, 0.53, 4.8);
    // back-bar shelves + bottles on the west wall
    for (let row = 0; row < 2; row++) {
      k.box(this.X(-8.85), FY + 1.7 + row * 0.7, CZ, 0.3, 0.06, 8.6, WOOD2);
      for (let i = 0; i < 10; i++) {
        const z = this.Z(-4 + i * 0.9);
        k.lump(this.X(-8.85), FY + 1.78 + row * 0.7, z, 0.09, 0.3, 0.09, [0x2a8a3a, 0x8a3a2a, 0xd8a820, 0x2a6a8a, 0x6a2a6a][(i + row) % 5], 0, 0.9);
      }
    }
    // ---- dartboard on the east wall + oche ----
    const dz = this.Z(-2);
    k.box(this.X(8.85), FY + 1.75, dz, 0.12, 1.3, 1.3, WOOD2);
    const board = new THREE.Mesh(new THREE.CylinderGeometry(0.55, 0.55, 0.08, 20), mats.std({ color: 0x2a2018, roughness: 0.9 }));
    board.rotation.z = Math.PI / 2; board.position.set(this.X(8.8), FY + 1.75, dz); board.name = 'tavern-dartboard';
    r.group.add(board);
    const ring = new THREE.Mesh(new THREE.TorusGeometry(0.3, 0.035, 8, 18), this.tideMat);
    ring.rotation.y = Math.PI / 2; ring.position.set(this.X(8.78), FY + 1.75, dz); ring.name = 'tavern-bullseye';
    r.group.add(ring);
    k.box(this.X(6.9), FY, dz, 0.5, 0.04, 1.6, RUST, 0, 0, 8);
    r.solid(this.X(8.85), FY + 1.75, dz, 0.06, 0.65, 0.65);
    r.look(this.X(6.9), FY, dz, -Math.PI / 2);
    // ---- fishing-rod rack on the south wall ----
    for (let i = 0; i < 4; i++) {
      const x = this.X(-4.5 + i * 1.4);
      k.box(x, FY + 0.5, this.Z(5.35), 0.12, 1.1, 0.12, DARK);
      k.box(x, FY + 1.05, this.Z(5.35), 0.14, 0.07, 0.14, RUST);
      k.box(x, FY + 0.5, this.Z(5.35), 0.06, 1.6, 0.06, TEAL, 0.15);
    }
    k.box(this.X(-2.7), FY, this.Z(5.4), 6.4, 0.09, 0.5, WOOD2);
    r.solid(this.X(-2.7), FY, this.Z(5.4), 3.2, 0.05, 0.25);
    r.look(this.X(-2.7), FY, this.Z(4.4), 0);
    // ---- tables, benches, barrels, fire + notice board ----
    for (const [u, v] of [[1.5, 1.5], [4.5, -3.5], [-2, -3.5]] as [number, number][]) {
      k.box(this.X(u), FY, this.Z(v), 1.5, 0.75, 0.9, WOOD);
      k.box(this.X(u), FY + 0.75, this.Z(v), 1.6, 0.06, 1.0, WOOD3);
      k.lump(this.X(u + 0.3), FY + 0.81, this.Z(v), 0.09, 0.15, 0.09, 0xffd23f, 0, 1.3);
      r.solid(this.X(u), FY, this.Z(v), 0.75, 0.38, 0.45);
      r.look(this.X(u), FY, this.Z(v) + 1.1, Math.PI);
      r.seat(this.X(u), FY + 0.45, this.Z(v) + 1.1, Math.PI);
    }
    for (const [u, v] of [[-4.5, -2.5], [7.2, 3.5]]) {
      k.prism(this.X(u), FY, this.Z(v), 0.42, 0.95, WOOD, 10);
      k.prism(this.X(u), FY + 0.95, this.Z(v), 0.45, 0.06, DARK, 10);
      r.solid(this.X(u), FY, this.Z(v), 0.42, 0.48, 0.42);
    }
    k.box(this.X(2.5), FY, this.Z(-4.6), 1.2, 0.8, 0.5, WOOD2); // fireplace
    k.lump(this.X(2.5), FY + 0.3, this.Z(-4.6), 0.3, 0.25, 0.2, 0xff8a3a, 0, 2.2);
    r.solid(this.X(2.5), FY, this.Z(-4.6), 0.6, 0.4, 0.25);
    const notice = canvasTex(384, 256, (g) => {
      g.fillStyle = '#f4ecd8'; g.fillRect(0, 0, 384, 256);
      g.fillStyle = '#2a2018'; g.font = 'bold 30px Rajdhani, sans-serif'; g.textAlign = 'center';
      g.fillText('FORTUNA TAVERN', 192, 44);
      g.font = 'bold 22px Rajdhani, sans-serif'; g.fillStyle = '#b04a2a';
      g.fillText('DARTS 5 · FISH 10', 192, 92); g.fillText('DRINK 8 · OPEN 10-23', 192, 128);
      g.fillStyle = '#2a2018'; g.font = '18px Rajdhani, sans-serif';
      g.fillText('3 bullseyes = 50 dollars', 192, 170); g.fillText('3 fish at the quay = 60', 192, 198);
    });
    const boardMesh = new THREE.Mesh(new THREE.PlaneGeometry(1.8, 1.2), mats.std({ map: notice, roughness: 0.85 }));
    boardMesh.position.set(this.X(3.6), FY + 1.9, this.Z(-5.55)); boardMesh.name = 'tavern-notice';
    r.group.add(boardMesh);
    r.door('swing', CX, FY, this.Z(-D / 2), 0, -1, 2.2, 2.5, doorMaterial(), WOOD3);
    r.tick = (t, dt) => this.tickRoom(t, dt);
    r.finish(new THREE.Vector3(CX - HW, FY, CZ - HD), new THREE.Vector3(CX + HW, FY + H, CZ + HD),
      { x: this.barPos.x - 0.8, y: FY, z: this.barPos.z, yaw: -Math.PI / 2 },
      { x: CX, z: this.Z(-D / 2), nx: 0, nz: -1, dist: 35 });
    this.room.group.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh && !this.kitMat && m.name.startsWith('interior-Tavern@')) this.kitMat = m.material as THREE.MeshStandardMaterial;
    });
    // exterior thatch shell + sign
    const ex = new DressKit(256);
    for (const [u, v] of [[-8.6, -5.2], [8.6, -5.2], [-8.6, 5.2], [8.6, 5.2]] as [number, number][]) {
      ex.box(this.X(u), FY, this.Z(v), 0.3, H + 0.3, 0.3, WOOD2);
      ex.prism(this.X(u), FY + H + 0.3, this.Z(v), 0.34, 0.14, RUST, 8);
    }
    ex.boxC(CX, FY + H + 0.46, CZ, W + 1.4, 0.22, D + 1.4, 0x6b4e2c, 0, 0, 0, 0.4);
    for (const s of [-1, 1]) {
      ex.boxC(CX, FY + H + 0.62, this.Z(s * (HD + 0.5)), W + 1.4, 0.55, 0.35, 0x7a5a30, 0, s * 0.32, 0, 0.3);
      ex.boxC(this.X(s * (HW + 0.5)), FY + H + 0.62, CZ, 0.35, 0.55, D + 1.4, 0x7a5a30, 0, 0, s * 0.32, 0.3);
    }
    ex.boxC(CX, FY + H + 1.05, CZ, 4.4, 0.5, 4.4, 0x8a6a3c, 0, 0, 0, 0.25);
    for (let i = 0; i < 3; i++) ex.prism(this.X(-6 + i * 6), FY, this.Z(-6.6), 0.42, 0.95, WOOD, 10);
    roomShell(r, ex, 0xe8dcc0);
    ex.flush(r.ext, 'tavern-shell', sharedDressMaterial(), 420, true);
    // Tide bell over the quay door + quay lantern: both glow from the one tide material.
    const dark = mats.std({ color: DARK, roughness: 0.6, metalness: 0.4 });
    const bell = new THREE.Group(); bell.name = 'tavern-tide-bell';
    bell.position.set(CX, FY + H + 1.05, this.Z(-D / 2) - 0.45);
    const bellBody = new THREE.Mesh(new THREE.CylinderGeometry(0.22, 0.42, 0.55, 12), this.tideMat);
    bellBody.name = 'tavern-tide-bell-body'; bell.add(bellBody);
    const bellCap = new THREE.Mesh(new THREE.SphereGeometry(0.2, 10, 6, 0, Math.PI * 2, 0, Math.PI / 2), dark);
    bellCap.position.y = 0.3; bell.add(bellCap);
    const bellPivot = new THREE.Group(); bellPivot.position.set(CX, FY + H + 1.55, this.Z(-D / 2) - 0.45);
    bellPivot.add(bell); this.bellPivot = bellPivot;
    const arm = new THREE.Mesh(new THREE.BoxGeometry(1.6, 0.12, 0.12), dark); arm.position.y = 0.1; bellPivot.add(arm);
    r.ext.add(bellPivot);
    const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.06, 2.2, 8), dark);
    pole.position.set(CX - 2.4, FY + 1.1, this.Z(-D / 2) - 1.1); pole.name = 'tavern-lantern-pole'; r.ext.add(pole);
    const lantern = new THREE.Mesh(new THREE.SphereGeometry(0.22, 10, 8), this.tideMat);
    lantern.position.set(CX - 2.4, FY + 2.35, this.Z(-D / 2) - 1.1); lantern.name = 'tavern-quay-lantern'; r.ext.add(lantern);
    // PropKit front: lettered neon over the quay door + apron dressing (6 props).
    props.add(r.ext, 'neon', { x: CX, y: FY + H + 1.15, z: this.Z(-D / 2) - 0.35, rotY: Math.PI, text: 'TAVERN', color: 0xffb43a });
    props.add(r.ext, 'lamp', { x: CX + 5.2, y: FY, z: CZ + 8.2, color: 0xffc46a });
    props.add(r.ext, 'bench', { x: CX - 4.2, y: FY, z: CZ + 8.2, rotY: Math.PI, color: 0xa87a4c });
    props.add(r.ext, 'desk', { x: CX + 11.2, y: FY, z: CZ + 1.5, rotY: -Math.PI / 2, text: 'TIDE THROW', color: 0xffb43a });
    props.add(r.ext, 'stall', { x: CX - 11.2, y: FY, z: CZ + 1.5, rotY: Math.PI / 2, text: 'TAVERN ALE', color: CORAL });
    props.add(r.ext, 'floodlight', { x: CX - 11.2, y: FY, z: CZ + 8.2, rotY: Math.PI / 2, color: 0xfff0c0 });
    this.dartLight.position.set(this.X(8.4), FY + 2.5, dz);
  }

  private person(def: typeof MODELS.man, female: boolean, u: number, v: number, yaw: number, clip: 'idle' | 'walk', kind: Person['kind']): CharacterModel {
    const m = new CharacterModel(def);
    m.applyLook(randomLook('beach', female, () => 0.3 + this.people.length * 0.13));
    m.object.position.set(this.X(u), this.fy, this.Z(v));
    m.object.rotation.y = yaw;
    m.object.visible = false;
    this.room.group.add(m.object);
    m.whenReady.then(() => m.play(clip, 0)).catch(() => {});
    this.people.push({ model: m, baseY: this.fy, phase: this.people.length * 1.31, kind });
    return m;
  }

  private buildPeople() {
    this.person(MODELS.man, false, -8.7, 1, Math.PI / 2, 'idle', 'cook'); // behind the bar
    for (let i = 0; i < 4; i++) this.person(MODELS.man, i % 2 === 1, -7.45, -4.2 + i * 1.7, Math.PI / 2, 'idle', 'seated');
    this.person(MODELS.woman, true, 6.9, -2, -Math.PI / 2, 'idle', 'darter');
    this.person(MODELS.man, false, 6.9, -0.9, -Math.PI / 2, 'idle', 'darter');
    this.person(MODELS.woman, true, 4.5, -2.6, 0.6, 'walk', 'seated');
    this.patrons = this.people.slice(1).map((p) => p.model);
  }

  private tickRoom(t: number, dt: number) {
    const open = this.open();
    for (const p of this.people) {
      p.model.object.visible = open;
      if (!open) continue;
      p.model.update(dt);
      const o = p.model.object;
      if (p.kind === 'cook') o.rotation.y = Math.PI / 2 + Math.sin(t * 0.8 + p.phase) * 0.4;
      else if (p.kind === 'seated') o.position.y = p.baseY + Math.abs(Math.sin(t * 1.6 + p.phase)) * 0.02;
      else o.rotation.y = -Math.PI / 2 + Math.sin(t * 0.5 + p.phase) * 0.25; // darters: arm sway reads as throwing
    }
  }

  private pay(amount: number, reason: string) { this.game.bus.emit('cash', { amount, reason }); }

  private ringingNow() {
    const rain = (this.game as any).weather?.raining === true;
    return (this.game.time % (rain ? 20 : 24)) < (rain ? 8 : 10);
  }

  private tideVisual() {
    const ring = this.ringingNow();
    if (ring !== this.wasRinging) {
      this.wasRinging = ring;
      if (ring && this.dist(CX, this.Z(-D / 2)) < 180)
        (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/impactBell_heavy_002.ogg', { volume: 0.55, position: new THREE.Vector3(CX, this.fy + H + 1.5, this.Z(-D / 2)) });
    }
    this.tideMat.emissiveIntensity = ring ? 1.7 + Math.sin(this.game.time * 6) * 0.55 : 0.3 + this.game.gfx.night * 0.3;
    if (this.bellPivot) this.bellPivot.rotation.z = ring ? Math.sin(this.game.time * 6) * 0.16 : 0;
  }

  private startTide() {
    if (!charge(this.game, PAY.petty, 'tide throw')) { this.game.bus.emit('toast', { big: 'ISLE TAVERN', small: `Tide Throw is ${PAY.petty} dollars` }); return; }
    this.mode = 'tide'; this.tideLeft = TIDE_TIME; this.tideHits = 0;
    this.dartLight.visible = true;
    this.pTitle.textContent = 'TIDE THROW — throw on the bell';
    this.panel.style.display = 'block'; this.hint.style.opacity = '0';
    this.game.bus.emit('toast', { big: 'TIDE THROW!', small: `Throw only while the bell rings - ${TIDE_NEED} ringing throws pays ${PAY.job} dollars` });
  }

  private endTide(won: boolean) {
    this.mode = 'none'; this.dartLight.visible = false; this.panel.style.display = 'none'; this.lastBody = '';
    if (won) { this.pay(PAY.job, 'tide throw'); this.game.bus.emit('toast', { big: 'TIDE THROWN!', small: `${TIDE_NEED} ringing throws - +${PAY.job} dollars` }); }
    else this.game.bus.emit('toast', { big: 'TIDE OVER', small: `${this.tideHits}/${TIDE_NEED} ringing throws - the tide takes the rest` });
  }

  private throwTide() {
    if (this.mode !== 'tide') return;
    if (this.ringingNow()) {
      this.tideHits++;
      (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/impactSoft_heavy_001.ogg', { volume: 0.4, position: new THREE.Vector3(this.dartPos.x, this.fy + 1.75, this.dartPos.z) });
      this.game.bus.emit('toast', { big: 'RINGING THROW!', small: `${this.tideHits}/${TIDE_NEED} - bell still ringing` });
      if (this.tideHits >= TIDE_NEED) this.endTide(true);
    } else {
      this.tideLeft -= 10;
      this.game.bus.emit('toast', { big: 'SILENT WINDOW!', small: 'The bell is not ringing -10 seconds' });
      if (this.tideLeft <= 0) this.endTide(false);
    }
  }

  private updateTide(dt: number) {
    this.tideLeft -= dt;
    this.pFill.style.width = `${(Math.max(0, this.tideLeft) / TIDE_TIME * 100).toFixed(0)}%`;
    this.pMark.style.left = this.ringingNow() ? '10%' : '90%';
    const body = `TIDE THROW ${this.tideHits}/${TIDE_NEED} - ${Math.max(0, Math.ceil(this.tideLeft))}s left - bell ${this.ringingNow() ? 'RINGING' : 'SILENT'}`;
    if (body !== this.lastBody) { this.pBody.textContent = body; this.lastBody = body; }
    if (this.tideLeft <= 0) this.endTide(false);
  }

  private startFishing() {
    if (this.game.player.cash < ROD_PRICE) { this.game.bus.emit('toast', { big: 'FORTUNA TAVERN', small: `Rod rental is ${ROD_PRICE} dollars` }); return; }
    this.pay(-ROD_PRICE, 'rod rental');
    this.mode = 'fishing'; this.fish = 0; this.fishT = 0; this.fishPhase = 0;
    this.fishingUntil = this.game.time + FISH_TIME;
    this.game.player.frozen = true;
    try { const y = this.game.city.heightAt(QUAY_X, QUAY_Z); if (Number.isFinite(y)) this.game.player.teleport(new THREE.Vector3(QUAY_X, y + 0.2, QUAY_Z)); }
    catch { this.game.player.teleport(new THREE.Vector3(QUAY_X, 1.9, QUAY_Z)); }
    this.pTitle.textContent = 'FISHING THE QUAY';
    this.panel.style.display = 'block'; this.hint.style.opacity = '0';
    this.game.bus.emit('toast', { big: 'ROD OUT!', small: 'Press E when the marker is in the green - 3 fish pays 60 dollars' });
  }

  private endFishing(paid: boolean) {
    this.mode = 'none'; this.game.player.frozen = false; this.game.player.velocity.set(0, 0, 0);
    this.panel.style.display = 'none'; this.lastBody = '';
    this.game.player.teleport(new THREE.Vector3(CX, this.fy + 0.2, CZ - D / 2 - 2.5));
    if (paid) { this.pay(FISH_PAY, 'quay fishing'); this.game.bus.emit('toast', { big: 'CATCH OF THE DAY!', small: `3 fish landed - +${FISH_PAY} dollars` }); }
    else this.game.bus.emit('toast', { big: 'FISHING OVER', small: `${this.fish} fish - the tide takes the rest` });
  }

  private updateFishing(dt: number) {
    this.fishT += dt; this.fishPhase += dt * 1.4;
    const marker = 0.5 - 0.5 * Math.cos(this.fishPhase * 2); // 0..1 sweep
    const inGreen = marker >= 0.42 && marker <= 0.58;
    this.pFill.style.width = `${(marker * 100).toFixed(0)}%`;
    this.pMark.style.left = '50%';
    const body = `Press E in the green (42-58%) - fish: ${this.fish}/3 - ${Math.max(0, Math.ceil(this.fishingUntil - this.game.time))} s of rod left`;
    if (body !== this.lastBody) { this.pBody.textContent = body; this.lastBody = body; }
    if (this.game.input.pressed('KeyE')) {
      if (inGreen) {
        this.fish++; this.fishPhase = 0;
        this.game.bus.emit('toast', { big: 'HOOKED!', small: `Fish ${this.fish}/3 - reel it in` });
        if (this.fish >= 3) { this.endFishing(true); return; }
      } else this.game.bus.emit('toast', { big: 'SPLASH', small: 'The marker slipped past the green - try again' });
    }
    if (this.game.time >= this.fishingUntil) this.endFishing(false);
  }

  update(dt: number) {
    const p = this.game.player.position;
    this.visible = this.room.group.visible;
    if (Math.hypot(p.x - CX, p.z - CZ) < 150) this.game.frameBlips.push({ x: CX, z: CZ, color: '#ffb43a' });
    this.tideVisual();
    const dim = !this.open();
    if (dim !== this.dimmed) {
      this.dimmed = dim;
      if (this.kitMat) this.kitMat.color.setScalar(dim ? 0.32 : 1);
    }
    if (this.mode === 'fishing') { this.updateFishing(dt); return; }
    if (this.mode === 'tide') { this.updateTide(dt); }
    const dp = Math.hypot(p.x - CX, p.z - CZ);
    if (dp > 600) { this.hint.style.opacity = '0'; return; }
    if (!this.open()) {
      this.hint.textContent = 'ISLE TAVERN — CLOSED (10:00-23:00)';
      this.hint.style.opacity = dp < 60 ? '1' : '0';
      return;
    }
    if (this.game.player.vehicle) { this.hint.style.opacity = '0'; return; }
    const interact = (this.game as any).interact;
    if (interact && !this.game.dead) {
      if (this.mode === 'tide') {
        if (this.dist(this.dartPos.x - 1.3, this.dartPos.z) < 4)
          interact.offer({ id: 'isle-tavern-throw', x: this.dartPos.x - 1.3, y: this.fy + 1, z: this.dartPos.z, r: 4, priority: 6, label: `Throw a dart - bell ${this.ringingNow() ? 'RINGING' : 'SILENT'}`, act: () => this.throwTide() });
      } else {
        if (this.dist(this.dartPos.x - 1.3, this.dartPos.z) < 4)
          interact.offer({ id: 'isle-tavern-tide', x: this.dartPos.x - 1.3, y: this.fy + 1, z: this.dartPos.z, r: 4, priority: 5, label: `Tide Throw - ${PAY.petty} dollars - ${TIDE_NEED} ringing throws pays ${PAY.job} dollars`, act: () => this.startTide() });
        if (this.dist(this.rodPos.x, this.rodPos.z - 1.2) < 4)
          interact.offer({ id: 'isle-tavern-rod', x: this.rodPos.x, y: this.fy + 1, z: this.rodPos.z - 1.2, r: 4, priority: 4, label: `Rent a rod - ${ROD_PRICE} dollars - fish the quay`, act: () => this.startFishing() });
        if (this.dist(this.barPos.x + 1.2, this.barPos.z) < 4)
          interact.offer({ id: 'isle-tavern-drink', x: this.barPos.x + 1.2, y: this.fy + 1, z: this.barPos.z, r: 4, priority: 4, label: `Drink - ${DRINK_PRICE} dollars - +20 HP`, act: () => this.drink() });
      }
    }
    this.hint.style.opacity = '0';
  }

  private drink() {
    if (this.game.time <= this.drinkCd) return;
    if (!charge(this.game, DRINK_PRICE, 'tavern drink')) { this.game.bus.emit('toast', { big: 'ISLE TAVERN', small: `A drink is ${DRINK_PRICE} dollars` }); return; }
    this.game.player.health = Math.min(100, this.game.player.health + 20);
    this.drinkCd = this.game.time + 5;
    this.game.bus.emit('toast', { big: 'DRINK UP!', small: 'Islander ale - +20 HP' });
  }
}

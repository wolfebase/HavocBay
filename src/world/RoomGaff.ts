/**
 * S223 — The Gaff: a 20 x 12 m seafarers' pub in Rust Docks at (-451, -287), north door on the
 * north wall facing -z. Built on the Room / INTERIORS pattern (id 'gaff'), so InteriorLife opens
 * the door and portal-culls it. Inside: a west-wall bar with 6 instanced stools, a dartboard, a
 * storyteller stage with rope hammocks, a rope loft of 6 instanced haul crates, a fisherman's
 * table and a chalkboard of tall tales. Real play: E at the dartboard (5 dollars, 3 throws),
 * E at the storyteller for a 3-question pub quiz, E at the rope loft for a 5-minute deckhand
 * shift hauling 6 crates, E at the bar for an 8 dollar rum (+20 HP). Open 11:00-02:00.
 */
import * as THREE from 'three';
import { mats } from '../render/Mats';
import type { Game, System } from '../core/Game';
import { Room, doorMaterial, pane, glowPanel } from './Interiors';
import { DressKit, sharedDressMaterial } from './DressKit';
import { roomShell } from './RoomShell';
import { canvasTex } from './Materials';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = -451, CZ = -287;
const W = 20, D = 12, H = 3.4;
const WOOD = 0x8a5f38, WOOD2 = 0x6e4a2c, WOOD3 = 0xa87a4c, DARK = 0x2a2018;
const PLASTER = 0xd8cdb2, TEAL = 0x2a6a70, RUST = 0xb04a2a, SAND = 0xdcc9a0;
const GOLD = 0xffd23f, CREAM = 0xf4ecd8, ROPE = 0xc9b184;
const DART_PRICE = 5, DART_PAY = 50, RUM_PRICE = 8;
const CRATES: [number, number][] = [[-6, -4.3], [-4, -4.3], [-2, -4.3], [0, -4.3], [2, -4.3], [4, -4.3]];

interface Person { model: CharacterModel; baseY: number; phase: number; kind: 'barman' | 'teller' | 'seated' | 'darter' | 'listener'; }
interface QuizQ { q: string; opts: string[]; correct: number; }

const QUIZ: QuizQ[] = [
  { q: 'A sailor lights his storm lantern with what?', opts: ['kerosene', 'moonlight', 'chalk dust'], correct: 0 },
  { q: 'How many stools line the bar at The Gaff?', opts: ['six', 'four', 'nine'], correct: 0 },
  { q: 'Hauling crates in the rope loft is deckhand work, but what do they call a shore day off?', opts: ['shore leave', 'tidewatch', 'dead reckoning'], correct: 0 },
];

export class RoomGaff implements System {
  private room!: Room;
  private hint: HTMLDivElement;
  private panel: HTMLDivElement;
  private pTitle: HTMLDivElement;
  private pBody: HTMLDivElement;
  private pFill: HTMLDivElement;
  private pMark: HTMLDivElement;
  private signMat!: THREE.MeshStandardMaterial;
  private kitMat: THREE.MeshStandardMaterial | null = null;
  private people: Person[] = [];
  private sailors: CharacterModel[] = [];
  private crateMark = new THREE.Mesh(new THREE.TorusGeometry(0.9, 0.06, 8, 24), mats.basic({ color: 0xffd23f, transparent: true, opacity: 0.9 }));
  private dartLight = new THREE.Mesh(new THREE.SphereGeometry(0.12, 8, 6), mats.std({ color: 0xfff0c0, emissive: 0xffd23f, emissiveIntensity: 1.6, roughness: 0.4 }));
  private visible = false;
  private dimmed = false;
  private lastBody = '';
  private rumCd = -1;
  private mode: 'none' | 'darts' | 'quiz' | 'deckhand' = 'none';
  private dartsLeft = 0; private bullseyes = 0; private aim = 0; private target = 0; private power = 0; private powerDir = 1;
  private quiz: QuizQ[] = []; private quizIdx = 0; private quizSel = 0; private quizScore = 0;
  private haulIdx = 0; private hold = 0; private haulUntil = -1;
  private dartPos = { x: CX + 7.8, z: CZ - 2 };
  private barPos = { x: CX - 8.7, z: CZ + 1 };
  private tellerPos = { x: CX, z: CZ + 2.2 };
  private loftPos = { x: CX - 2, z: CZ - 3.4 };

  constructor(private game: Game) {
    (game as any).gaff = this;
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffe9b0;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    this.panel = document.createElement('div');
    this.panel.style.cssText = 'position:fixed;left:50%;bottom:132px;transform:translateX(-50%);width:460px;background:rgba(30,22,12,.94);border:1px solid #ffb43a;border-radius:10px;padding:12px 16px;color:#fff3d0;font-family:Rajdhani,sans-serif;z-index:35;display:none;box-shadow:0 0 26px rgba(255,180,58,.3)';
    this.pTitle = document.createElement('div');
    this.pTitle.style.cssText = 'font-size:22px;font-weight:800;letter-spacing:2px;color:#ffd23f;text-align:center';
    this.pBody = document.createElement('div');
    this.pBody.style.cssText = 'font-size:16px;text-align:center;margin-top:4px;min-height:22px;white-space:pre-line';
    this.pFill = document.createElement('div');
    this.pFill.style.cssText = 'height:100%;width:0%;background:linear-gradient(90deg,#ffb43a,#ff5a3a)';
    this.pMark = document.createElement('div');
    this.pMark.style.cssText = 'position:absolute;top:-2px;bottom:-2px;width:4px;background:#fff;box-shadow:0 0 8px #fff';
    const bar = document.createElement('div');
    bar.style.cssText = 'position:relative;height:14px;margin-top:10px;background:#2a1c08;border:1px solid #ffb43a;border-radius:7px;overflow:hidden';
    bar.append(this.pFill, this.pMark);
    this.panel.append(this.pTitle, this.pBody, bar);
    (document.getElementById('ui') ?? document.body).appendChild(this.panel);
    this.dartLight.visible = false; this.crateMark.visible = false;
    this.game.gfx.scene.add(this.dartLight, this.crateMark);
    this.build();
    this.buildPeople();
  }

  debug() {
    return {
      active: this.open(), visible: this.visible, x: CX, z: CZ,
      sailors: this.sailors.length, darts: this.mode === 'darts' ? { left: this.dartsLeft, bullseyes: this.bullseyes, aim: +this.aim.toFixed(1) } : null,
      mode: this.mode, quiz: this.mode === 'quiz' ? { idx: this.quizIdx, score: this.quizScore } : null,
      haul: this.mode === 'deckhand' ? { idx: this.haulIdx, hold: +this.hold.toFixed(2) } : null,
      tod: +this.game.gfx.timeOfDay.toFixed(2),
    };
  }

  private X(u: number) { return CX + u; }
  private Z(v: number) { return CZ + v; }
  private open() { const h = this.game.gfx.timeOfDay; return h >= 11 || h < 2; }
  private dist(x: number, z: number) { const p = this.game.player.position; return Math.hypot(p.x - x, p.z - z); }
  private pay(amount: number, reason: string) { this.game.bus.emit('cash', { amount, reason }); }
  private toast(big: string, small: string) { this.game.bus.emit('toast', { big, small }); }

  private build() {
    const FY = 0;
    const root = new THREE.Group(); root.name = 'gaff-root'; this.game.gfx.scene.add(root);
    const r = new Room('Gaff', this.game.world, root, 0xffd9a0);
    this.room = r;
    const k = r.kit;
    const HW = W / 2, HD = D / 2;
    for (let i = 0; i < 33; i++) for (let j = 0; j < 20; j++)
      k.box(this.X(-HW + 0.3 + i * 0.6), FY, this.Z(-HD + 0.3 + j * 0.6), 0.6, 0.02, 0.6, (i + j) % 2 ? WOOD2 : WOOD3, 0, 0, 4);
    for (const s of [-1, 1]) {
      k.box(this.X(s * 5.75), FY, this.Z(-HD), 6.5, H, 0.15, PLASTER);
      r.solid(this.X(s * 5.75), FY, this.Z(-HD), 3.25, H / 2, 0.08);
    }
    k.box(CX, FY + 2.55, this.Z(-HD), 2.2, H - 2.55, 0.15, PLASTER);
    r.solid(CX, FY + 2.55, this.Z(-HD), 1.1, (H - 2.55) / 2, 0.08);
    k.box(CX, FY, this.Z(HD), W, H, 0.15, PLASTER);
    r.solid(CX, FY, this.Z(HD), HW, H / 2, 0.08);
    for (const s of [-1, 1]) {
      k.box(this.X(s * HW), FY, CZ, 0.15, H, D, PLASTER);
      r.solid(this.X(s * HW), FY, CZ, 0.08, H / 2, HD);
    }
    for (const u of [-7.5, 7.5]) {
      k.box(this.X(u), FY, this.Z(-HD - 0.08), 0.22, H, 0.1, WOOD2);
      k.box(this.X(u), FY + 1.9, this.Z(-HD - 0.08), 2.4, 1.0, 0.1, TEAL);
      r.window(this.X(u), FY + 1.9, this.Z(-HD), 0, -1, 1.2);
      pane(r.ext, this.X(u), FY + 1.9, this.Z(-HD - 0.12), 2.4, 1.0, 0.03, 'gaff-glass');
      r.impostor(glowPanel(this.X(u), FY + 1.9, this.Z(-HD - 0.28), 2.4, 1.0, 0.02, 0xffc46a, 'gaff-impostor'));
    }
    k.box(CX, FY + 2.85, this.Z(-HD), W, 0.22, 0.2, WOOD2);
    r.ceiling(CX - HW, CZ - HD, CX + HW, CZ + HD, FY + H, 0x8a6a42, false);
    for (const u of [-6, -2, 2, 6]) for (const v of [-3, 2]) r.pendant(this.X(u), FY + H, this.Z(v), 0.55, DARK, 4.0);
    // ---- bar along west wall + instanced stools ----
    k.box(this.X(-9.3), FY, CZ, 0.9, 1.05, 10.4, WOOD);
    k.box(this.X(-9.25), FY + 1.05, CZ, 1.0, 0.07, 10.6, WOOD3);
    k.box(this.X(-9.3), FY + 1.12, CZ - 4.4, 0.7, 0.5, 1.6, DARK);
    k.lump(this.X(-9.3), FY + 1.37, CZ - 4.4, 0.22, 0.09, 0.14, 0x7fe8ff, 0, 1.6);
    for (let row = 0; row < 2; row++) {
      k.box(this.X(-9.85), FY + 1.7 + row * 0.7, CZ, 0.3, 0.06, 9.6, WOOD2);
      for (let i = 0; i < 10; i++)
        k.lump(this.X(-9.85), FY + 1.78 + row * 0.7, this.Z(-4 + i * 0.9), 0.09, 0.3, 0.09, [0x2a8a3a, 0x8a3a2a, 0xd8a820, 0x2a6a8a, 0x6a2a6a][(i + row) % 5], 0, 0.9);
    }
    r.solid(this.X(-9.3), FY, CZ, 0.45, 0.53, 5.2);
    const stoolGeo = new THREE.CylinderGeometry(0.32, 0.3, 0.1, 10);
    const stool = new THREE.InstancedMesh(stoolGeo, mats.std({ color: RUST, roughness: 0.7 }), 6);
    const m4 = new THREE.Matrix4();
    for (let i = 0; i < 6; i++) {
      const z = this.Z(-4.2 + i * 1.7);
      stool.setMatrixAt(i, m4.makeTranslation(this.X(-8.55), FY + 0.72, z));
      k.prism(this.X(-8.55), FY, z, 0.05, 0.68, DARK, 6);
      k.lump(this.X(-8.9), FY + 1.15, z, 0.09, 0.16, 0.09, 0xffd23f, 0, 1.4);
      r.seat(this.X(-8.55), FY + 0.72, z, Math.PI / 2);
      r.look(this.X(-7.9), FY, z, Math.PI / 2);
    }
    stool.instanceMatrix.needsUpdate = true; stool.name = 'gaff-stools'; r.group.add(stool);
    // ---- dartboard on east wall ----
    const dz = this.Z(-2);
    k.box(this.X(9.85), FY + 1.75, dz, 0.12, 1.3, 1.3, WOOD2);
    const board = new THREE.Mesh(new THREE.CylinderGeometry(0.55, 0.55, 0.08, 20), mats.std({ color: 0x2a2018, roughness: 0.9 }));
    board.rotation.z = Math.PI / 2; board.position.set(this.X(9.8), FY + 1.75, dz); board.name = 'gaff-dartboard'; r.group.add(board);
    const ring = new THREE.Mesh(new THREE.TorusGeometry(0.3, 0.035, 8, 18), mats.std({ color: GOLD, emissive: GOLD, emissiveIntensity: 0.9, roughness: 0.4 }));
    ring.rotation.y = Math.PI / 2; ring.position.set(this.X(9.78), FY + 1.75, dz); r.group.add(ring);
    k.box(this.X(7.8), FY, dz, 0.5, 0.04, 1.6, RUST, 0, 0, 8);
    r.solid(this.X(9.85), FY + 1.75, dz, 0.06, 0.65, 0.65);
    r.look(this.X(7.8), FY, dz, -Math.PI / 2);
    // ---- rope loft: instanced crates along north wall + hanging rope coils ----
    const crateGeo = new THREE.BoxGeometry(0.95, 0.95, 0.95);
    const crates = new THREE.InstancedMesh(crateGeo, mats.std({ color: WOOD3, roughness: 0.85 }), 6);
    CRATES.forEach(([u, v], i) => {
      crates.setMatrixAt(i, m4.makeTranslation(this.X(u), FY + 0.48, this.Z(v)));
      r.look(this.X(u), FY, this.Z(v + 1.1), Math.PI);
    });
    crates.instanceMatrix.needsUpdate = true; crates.name = 'gaff-crates'; r.group.add(crates);
    for (let i = 0; i < 4; i++) {
      const x = this.X(-3.5 + i * 2.2);
      const coil = new THREE.Mesh(new THREE.TorusGeometry(0.42, 0.09, 8, 16), mats.std({ color: ROPE, roughness: 1 }));
      coil.position.set(x, FY + 2.1, this.Z(-5.75)); coil.name = 'gaff-rope'; r.group.add(coil);
    }
    // ---- fisherman's table, storyteller stage, hammocks, chalkboard ----
    k.box(this.X(3.5), FY, this.Z(-1.2), 1.6, 0.75, 0.95, WOOD);
    k.box(this.X(3.5), FY + 0.75, this.Z(-1.2), 1.7, 0.06, 1.05, WOOD3);
    k.lump(this.X(3.2), FY + 0.81, this.Z(-1.2), 0.12, 0.08, 0.2, TEAL, 0, 0.6);
    r.solid(this.X(3.5), FY, this.Z(-1.2), 0.8, 0.38, 0.48);
    r.look(this.X(3.5), FY, this.Z(-0.2), Math.PI);
    k.box(CX, FY, this.Z(4.9), 7, 0.18, 1.9, WOOD2); // stage
    k.box(CX, FY + 0.18, this.Z(4.9), 7.2, 0.06, 2.0, WOOD3);
    r.solid(CX, FY, this.Z(4.9), 3.5, 0.09, 0.95);
    for (const u of [-4.2, 4.2]) { // hammocks
      k.box(this.X(u - 0.9), FY, this.Z(5.2), 0.1, 1.9, 0.1, DARK);
      k.box(this.X(u + 0.9), FY, this.Z(5.2), 0.1, 1.9, 0.1, DARK);
      k.box(this.X(u), FY + 1.55, this.Z(5.2), 1.9, 0.12, 0.55, ROPE, 0, 0, 8);
      r.solid(this.X(u), FY, this.Z(5.2), 0.95, 0.8, 0.28);
    }
    const chalk = canvasTex(512, 300, (g) => {
      g.fillStyle = '#243028'; g.fillRect(0, 0, 512, 300);
      g.fillStyle = '#f4ecd8'; g.font = 'bold 34px Rajdhani, sans-serif'; g.textAlign = 'center';
      g.fillText('TALL TALES', 256, 48);
      g.font = '22px Rajdhani, sans-serif';
      g.fillText('The night the tide', 256, 96); g.fillText('ran backwards', 256, 126);
      g.fillText('Darts 5 - 3 bullseyes = 50', 256, 176); g.fillText('Loft shift 5 min = 150-300', 256, 208);
      g.fillText('Rum 8 - open 11:00-02:00', 256, 240);
    });
    const chalkMesh = new THREE.Mesh(new THREE.PlaneGeometry(2.6, 1.5), mats.std({ map: chalk, roughness: 0.9 }));
    chalkMesh.position.set(this.X(-5), FY + 1.9, this.Z(-5.85)); chalkMesh.name = 'gaff-chalkboard'; r.group.add(chalkMesh);
    r.door('swing', CX, FY, this.Z(-HD), 0, -1, 2.2, 2.5, doorMaterial(), WOOD3);
    r.tick = (t, dt) => this.tickRoom(t, dt);
    r.finish(new THREE.Vector3(CX - HW, FY, CZ - HD), new THREE.Vector3(CX + HW, FY + H, CZ + HD),
      { x: this.barPos.x, y: FY, z: this.barPos.z, yaw: -Math.PI / 2 },
      { x: CX, z: this.Z(-HD), nx: 0, nz: -1, dist: 35 });
    this.room.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh && !this.kitMat && m.name.startsWith('interior-Gaff@')) this.kitMat = m.material as THREE.MeshStandardMaterial; });
    const ex = new DressKit(256);
    for (const [u, v] of [[-9.6, -5.6], [9.6, -5.6], [-9.6, 5.6], [9.6, 5.6]] as [number, number][]) {
      ex.box(this.X(u), FY, this.Z(v), 0.3, H + 0.3, 0.3, WOOD2);
      ex.prism(this.X(u), FY + H + 0.3, this.Z(v), 0.34, 0.14, RUST, 8);
    }
    ex.boxC(CX, FY + H + 0.46, CZ, W + 1.2, 0.22, D + 1.2, 0x6b4e2c, 0, 0, 0, 0.4);
    for (const s of [-1, 1]) {
      ex.boxC(CX, FY + H + 0.62, this.Z(s * (HD + 0.5)), W + 1.2, 0.55, 0.35, 0x7a5a30, 0, s * 0.32, 0, 0.3);
      ex.boxC(this.X(s * (HW + 0.5)), FY + H + 0.62, CZ, 0.35, 0.55, D + 1.2, 0x7a5a30, 0, 0, s * 0.32, 0, 0.3);
    }
    roomShell(r, ex, 0xd8cdb2);
    ex.flush(r.ext, 'gaff-shell', sharedDressMaterial(), 420, true);
    const signTex = canvasTex(768, 96, (g) => {
      g.fillStyle = '#3a1e08'; g.fillRect(0, 0, 768, 96);
      g.font = 'bold 52px Rajdhani, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.shadowColor = '#ffb43a'; g.shadowBlur = 16; g.fillStyle = '#ffe9b0'; g.fillText('THE GAFF', 384, 50);
    });
    this.signMat = new THREE.MeshStandardMaterial({ map: signTex, emissiveMap: signTex, emissive: 0xffffff, emissiveIntensity: 1.2, roughness: 0.4 });
    const sign = new THREE.Mesh(new THREE.PlaneGeometry(7, 0.9), this.signMat);
    sign.position.set(CX, FY + H + 1.15, this.Z(-HD) - 0.3); sign.rotation.y = Math.PI; sign.name = 'gaff-sign';
    r.ext.add(sign);
    this.dartLight.position.set(this.X(9.4), FY + 2.5, dz);
  }

  private person(def: typeof MODELS.man, female: boolean, u: number, v: number, yaw: number, clip: 'idle' | 'walk', kind: Person['kind']) {
    const m = new CharacterModel(def);
    m.applyLook(randomLook('beach', female, () => 0.3 + this.people.length * 0.13));
    m.object.position.set(this.X(u), 0, this.Z(v));
    m.object.rotation.y = yaw;
    m.object.visible = false;
    this.room.group.add(m.object);
    m.whenReady.then(() => m.play(clip, 0)).catch(() => {});
    this.people.push({ model: m, baseY: 0, phase: this.people.length * 1.31, kind });
    return m;
  }

  private buildPeople() {
    this.person(MODELS.man, false, -9.6, 1, Math.PI / 2, 'idle', 'barman');
    this.person(MODELS.man, false, 0, 4.4, Math.PI, 'idle', 'teller');
    for (let i = 0; i < 3; i++) this.person(MODELS.man, i === 1, -8.55, -4.2 + i * 1.7, Math.PI / 2, 'idle', 'seated');
    this.person(MODELS.woman, true, 7.8, -2, -Math.PI / 2, 'idle', 'darter');
    this.person(MODELS.man, false, 7.8, -0.9, -Math.PI / 2, 'idle', 'darter');
    for (const [u, v] of [[-2, 2.6], [0, 2.2], [2, 2.6]] as [number, number][]) this.person(MODELS.man, u < 0, u, v, 0, 'idle', 'listener');
    this.sailors = this.people.slice(1).map((p) => p.model);
  }

  private tickRoom(t: number, dt: number) {
    const open = this.open();
    if (!open) { for (const p of this.people) p.model.object.visible = false; return; }
    if (Math.hypot(this.game.player.position.x - CX, this.game.player.position.z - CZ) > 600) return;
    for (const p of this.people) {
      p.model.object.visible = true;
      p.model.update(dt);
      const o = p.model.object;
      if (p.kind === 'barman') o.rotation.y = Math.PI / 2 + Math.sin(t * 0.8 + p.phase) * 0.4;
      else if (p.kind === 'teller') o.rotation.y = Math.PI + Math.sin(t * 0.4 + p.phase) * 0.3;
      else if (p.kind === 'darter') o.rotation.y = -Math.PI / 2 + Math.sin(t * 0.5 + p.phase) * 0.25;
      else if (p.kind === 'listener') o.rotation.y = Math.sin(t * 0.6 + p.phase) * 0.15;
      else o.position.y = Math.abs(Math.sin(t * 1.6 + p.phase)) * 0.02;
    }
  }

  private startDarts() {
    if (this.game.player.cash < DART_PRICE) { this.toast('THE GAFF', `Darts are ${DART_PRICE} dollars`); return; }
    this.pay(-DART_PRICE, 'dartboard');
    this.mode = 'darts'; this.dartsLeft = 3; this.bullseyes = 0; this.aim = 0; this.power = 0; this.powerDir = 1;
    this.target = Math.round((Math.random() * 2 - 1) * 25);
    this.dartLight.visible = true;
    this.pTitle.textContent = 'DARTS - 5 dollars, 3 throws';
    this.panel.style.display = 'block'; this.hint.style.opacity = '0';
    this.toast('DARTS!', 'A/D to aim, hold E to charge and release for a bullseye');
  }

  private endDarts() {
    this.mode = 'none'; this.dartLight.visible = false; this.panel.style.display = 'none'; this.lastBody = '';
    if (this.bullseyes >= 3) { this.pay(DART_PAY, 'dartboard 3 bullseyes'); this.toast('THREE BULLSEYES!', `Perfect darts - +${DART_PAY} dollars`); }
    else this.toast('DARTS OVER', `${this.bullseyes} bullseye${this.bullseyes === 1 ? '' : 's'} - back to the bar`);
  }

  private throwDart() {
    const err = Math.abs(this.aim - this.target);
    const inGreen = this.power >= 0.55 && this.power <= 0.85;
    this.dartsLeft--;
    if (err < 4 && inGreen) { this.bullseyes++; this.toast('BULLSEYE!', `Aim ${Math.round(this.aim)} deg, power ${Math.round(this.power * 100)}% - ${this.bullseyes}/3`); }
    else if (err < 10) this.toast('CLOSE!', `${err < 6 ? 'Just wide of the bull' : 'A treble-ring hit'} - power ${Math.round(this.power * 100)}%`);
    else this.toast('MISS', `Off by ${Math.round(err)} degrees - power ${Math.round(this.power * 100)}%`);
    this.aim = 0; this.power = 0; this.powerDir = 1;
    this.target = Math.round((Math.random() * 2 - 1) * 25);
    if (this.dartsLeft <= 0) this.endDarts();
  }

  private updateDarts(dt: number) {
    if (this.game.input.down('KeyA')) this.aim -= 42 * dt;
    if (this.game.input.down('KeyD')) this.aim += 42 * dt;
    this.aim = THREE.MathUtils.clamp(this.aim, -30, 30);
    this.power += this.powerDir * 1.5 * dt;
    if (this.power >= 1) { this.power = 1; this.powerDir = -1; }
    if (this.power <= 0) { this.power = 0; this.powerDir = 1; }
    this.pFill.style.width = `${(this.power * 100).toFixed(0)}%`;
    this.pMark.style.left = `${((this.target + 30) / 60 * 100).toFixed(1)}%`;
    const body = `Aim ${Math.round(this.aim)} deg (target ${this.target} deg) - hold E to charge, release in the green - throws left: ${this.dartsLeft}`;
    if (body !== this.lastBody) { this.pBody.textContent = body; this.lastBody = body; }
    if (this.game.input.pressed('KeyE')) this.throwDart();
  }

  private startQuiz() {
    this.quiz = QUIZ.map((q) => {
      const order = q.opts.map((_, i) => i).sort(() => Math.random() - 0.5);
      return { q: q.q, opts: order.map((i) => q.opts[i]), correct: order.indexOf(q.correct) };
    });
    this.quizIdx = 0; this.quizSel = 0; this.quizScore = 0; this.mode = 'quiz';
    this.pTitle.textContent = 'TALL TALE QUIZ - 3 questions';
    this.panel.style.display = 'block'; this.hint.style.opacity = '0';
    this.toast('QUIZ TIME!', 'A/D to pick, E to answer - 2 correct pays 50-120 dollars');
  }

  private endQuiz() {
    this.mode = 'none'; this.panel.style.display = 'none'; this.lastBody = '';
    if (this.quizScore >= 2) { const pay = 50 + Math.round(Math.random() * 70); this.pay(pay, 'pub quiz'); this.toast('QUIZ WINNER!', `${this.quizScore}/3 correct - +${pay} dollars`); }
    else this.toast('QUIZ OVER', `${this.quizScore}/3 correct - the tale stands unchallenged`);
  }

  private updateQuiz() {
    if (this.game.input.pressed('KeyA')) this.quizSel = (this.quizSel + 2) % 3;
    if (this.game.input.pressed('KeyD')) this.quizSel = (this.quizSel + 1) % 3;
    const q = this.quiz[this.quizIdx];
    const body = `Q${this.quizIdx + 1}/3  ${q.q}\n${q.opts.map((o, i) => (i === this.quizSel ? '> ' : '  ') + o).join('   ')}  - A/D pick, E answer`;
    if (body !== this.lastBody) { this.pBody.textContent = body; this.lastBody = body; }
    this.pFill.style.width = `${(this.quizScore / 3 * 100).toFixed(0)}%`; this.pMark.style.left = '50%';
    if (this.game.input.pressed('KeyE')) {
      if (this.quizSel === q.correct) { this.quizScore++; this.toast('RIGHT!', q.opts[q.correct]); }
      else this.toast('WRONG!', `The answer was ${q.opts[q.correct]}`);
      this.quizIdx++; this.quizSel = 0;
      if (this.quizIdx >= this.quiz.length) this.endQuiz();
    }
  }

  private startHaul() {
    this.mode = 'deckhand'; this.haulIdx = 0; this.hold = 0;
    this.haulUntil = this.game.time + 300;
    this.crateMark.visible = true; this.moveCrateMark();
    this.pTitle.textContent = 'ROPE LOFT SHIFT - haul 6 crates';
    this.panel.style.display = 'block'; this.hint.style.opacity = '0';
    this.toast('DECKHAND SHIFT!', 'Hold E at each glowing crate for 2 s, in order - 5 minutes');
  }

  private moveCrateMark() {
    const [u, v] = CRATES[this.haulIdx];
    this.crateMark.position.set(this.X(u), 1.1, this.Z(v));
    this.crateMark.rotation.x = Math.PI / 2;
  }

  private endHaul(paid: boolean) {
    this.mode = 'none'; this.crateMark.visible = false; this.panel.style.display = 'none'; this.lastBody = '';
    if (paid) { const pay = 150 + Math.round(Math.random() * 150); this.pay(pay, 'rope loft haul'); this.toast('LOFT CLEARED!', `6 crates hauled - +${pay} dollars`); }
    else this.toast('SHIFT OVER', `${this.haulIdx} of 6 crates hauled - no pay`);
  }

  private updateHaul(dt: number) {
    const [u, v] = CRATES[this.haulIdx];
    const d = this.dist(this.X(u), this.Z(v));
    if (d < 2.4 && this.game.input.down('KeyE')) this.hold += dt;
    else if (d > 2.6 && this.hold > 0) { this.hold = 0; this.toast('SLIPPED!', 'Crate slipped - hold E steady at the crate'); }
    else if (d >= 2.4) this.hold = 0;
    if (this.hold >= 2) {
      this.hold = 0; this.haulIdx++;
      if (this.haulIdx >= CRATES.length) { this.endHaul(true); return; }
      this.moveCrateMark();
      this.toast('CRATE HAULED!', `${this.haulIdx}/6 - next crate glows gold`);
    }
    this.pFill.style.width = `${(this.hold / 2 * 100).toFixed(0)}%`; this.pMark.style.left = '100%';
    const body = `Crate ${this.haulIdx + 1}/6 at (${Math.round(this.X(u))}, ${Math.round(this.Z(v))}) - hold E for 2 s - ${Math.max(0, Math.ceil(this.haulUntil - this.game.time))} s left`;
    if (body !== this.lastBody) { this.pBody.textContent = body; this.lastBody = body; }
    this.game.frameBlips.push({ x: this.X(u), z: this.Z(v), color: '#ffd23f' });
    if (this.game.time >= this.haulUntil) this.endHaul(false);
  }

  update(dt: number) {
    const p = this.game.player.position;
    this.visible = this.room.group.visible;
    if (Math.hypot(p.x - CX, p.z - CZ) < 150) this.game.frameBlips.push({ x: CX, z: CZ, color: '#ffb43a' });
    this.signMat.emissiveIntensity = 1.1 + this.game.gfx.night * 0.5;
    const dim = !this.open();
    if (dim !== this.dimmed) {
      this.dimmed = dim;
      if (this.kitMat) this.kitMat.color.setScalar(dim ? 0.32 : 1);
    }
    if (this.mode === 'darts') { this.updateDarts(dt); return; }
    if (this.mode === 'quiz') { this.updateQuiz(); return; }
    if (this.mode === 'deckhand') { this.updateHaul(dt); return; }
    if (Math.hypot(p.x - CX, p.z - CZ) > 600 || this.game.player.vehicle) { this.hint.style.opacity = '0'; return; }
    if (!this.open()) {
      this.hint.textContent = 'THE GAFF - CLOSED (11:00-02:00)';
      this.hint.style.opacity = Math.hypot(p.x - CX, p.z - CZ) < 60 ? '1' : '0';
      return;
    }
    const nearDart = this.dist(this.dartPos.x, this.dartPos.z) < 2.6;
    const nearBar = this.dist(this.barPos.x + 1.2, this.barPos.z) < 2.4;
    const nearTeller = this.dist(this.tellerPos.x, this.tellerPos.z) < 3.2;
    const nearLoft = this.dist(this.loftPos.x, this.loftPos.z) < 3.2;
    this.hint.textContent = nearDart ? `E - Play darts - ${DART_PRICE} dollars - 3 bullseyes = ${DART_PAY} dollars` :
      nearTeller ? 'E - Tall tale quiz - 2 correct pays 50-120 dollars' :
      nearLoft ? 'E - Deckhand shift - haul 6 crates for 150-300 dollars' :
      nearBar ? `E - Rum - ${RUM_PRICE} dollars - +20 HP` : '';
    this.hint.style.opacity = this.hint.textContent ? '1' : '0';
    if (!this.game.input.pressed('KeyE')) return;
    if (nearDart) this.startDarts();
    else if (nearTeller) this.startQuiz();
    else if (nearLoft) this.startHaul();
    else if (nearBar && this.game.time > this.rumCd) {
      if (this.game.player.cash < RUM_PRICE) { this.toast('THE GAFF', `A rum is ${RUM_PRICE} dollars`); return; }
      this.pay(-RUM_PRICE, 'gaff rum');
      this.game.player.health = Math.min(100, this.game.player.health + 20);
      this.rumCd = this.game.time + 30;
      this.toast('DRINK UP!', 'Dock rum - +20 HP');
    }
  }
}

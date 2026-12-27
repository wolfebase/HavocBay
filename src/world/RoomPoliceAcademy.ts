/**
 * S388 - The Bayline Police Academy: a 24 x 13 m walk-in academy at block centre (-138, -188),
 * north door at (-138, -195) facing -z. Built on the Room / INTERIORS pattern (id 'policeacademy'),
 * so InteriorLife opens the door and portal-culls the room. Inside: 6 training lanes, a firing-range
 * wall with 8 paper targets, a pursuit-driving simulator, a law lecture room, a medal board and a
 * uniform issue desk. DO: press E at a lane to take one of 5 modules (driving, shooting, pursuit,
 * law quiz, first aid) - timing-bar runs and a DOM law quiz. Passing all 5 promotes the player
 * through Cadet, Constable, Officer, Detective, Sergeant and Chief (localStorage havocbay-academy).
 * Patrol shifts at the uniform desk pay by rank; perks: Detective hint blip, Sergeant extra wanted
 * decay, Chief free daily patrol shift. 1 instructor, 1 range officer and 8 trainees in one
 * InstancedMesh, targets in another. debug() for the on-air test.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { mats } from '../render/Mats';
import type { Game, System } from '../core/Game';
import { Room, doorMaterial, pane, glowPanel } from './Interiors';
import { DressKit, sharedDressMaterial } from './DressKit';
import { dressPeople, type Crowd } from '../render/PeopleKit';
import { roomShell } from './RoomShell';
import { canvasTex } from './Materials';
import { props } from '../render/PropKit';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from '../systems/Bank';
import { charge } from '../core/Wallet';

const CX = -138, CZ = -188;
const W = 24, D = 13, FY = 0.18, H = 4.4;
const HW = W / 2, HD = D / 2;
const NAVY = 0x24406e, NAVY_D = 0x16294a, GOLD = 0xd8a838, CREAM = 0xece6d8, WOOD = 0x6b4a2a, WOOD_D = 0x46301a;
const BLUE = 0x3a6ab8, RED = 0x8a2a2a, TEAL = 0x2a6a72, GREY = 0x8a8f96, FLOOR = 0x5a6a7a, WHITE = 0xf4f0e4;
const RANKS = ['Cadet', 'Constable', 'Officer', 'Detective', 'Sergeant', 'Chief'];
const DESK = { x: CX + 10.6, z: CZ - 3.4 };
const LANE_X = [-10, -6, -2, 2, 6, 10];
interface Mod { id: string; name: string; need: number; seconds: number; desc: string }
const MODS: Mod[] = [
  { id: 'driving', name: 'Driving', need: 6, seconds: 25, desc: 'Thread the cones: hit E in the green zone.' },
  { id: 'shooting', name: 'Shooting', need: 5, seconds: 20, desc: 'Range discipline: hit E in the green zone.' },
  { id: 'pursuit', name: 'Pursuit', need: 6, seconds: 30, desc: 'Shadow the suspect: hit E in the green zone.' },
  { id: 'law', name: 'Law Quiz', need: 0, seconds: 0, desc: 'Answer 2 of 3 questions with keys 1-3.' },
  { id: 'firstaid', name: 'First Aid', need: 4, seconds: 20, desc: 'Treat the casualty: hit E in the green zone.' },
];
const QUIZ = [
  { q: 'A suspect runs from a shop. What is the first academy rule?', opts: ['Chase at full speed', 'Note the description and radio it in', 'Take their photo first'], ans: 1 },
  { q: 'Your light and siren are on. A pedestrian steps into the road. You should:', opts: ['Sound the horn and keep speed', 'Slow down and give way', 'Swear at them and stop'], ans: 1 },
  { q: 'A citizen hands you a found wallet. Correct procedure?', opts: ['Keep it as evidence', 'Log it and return it to the owner', 'Sell it at the pawn shop'], ans: 1 },
];
interface Timing { type: 'module' | 'patrol'; idx: number; hits: number; need: number; left: number; t: number; zone: number; free: boolean }
interface QuizState { q: number; score: number }
const YARD_X = CX, YARD_Z = CZ + 9;
const MOVES = ['MARCH', 'STAND', 'CROUCH'] as const;
const MOVE_COL = [0xd8a838, 0x3a6ab8, 0xd8322a];
interface Drill { left: number; done: number; mistakes: number }
const _v3 = new THREE.Vector3();

export class RoomPoliceAcademy implements System {
  static anchor = { x: CX, z: CZ, r: 60 };
  private disposed = false;
  private yard = new THREE.Group(); // drill yard kit: only while a whistle drill is live
  private front = new THREE.Group(); // at rest: only the ACADEMY sign + 2.5 m ring
  private root: THREE.Group | null = null;
  private ring: InstHandle | null = null;
  private car: import('../entities/Vehicle').Vehicle | null = null;
  private whistleMat: THREE.MeshStandardMaterial | null = null;
  private southSignMat: THREE.MeshStandardMaterial | null = null;
  private southSignTex: THREE.Texture | null = null;
  private flag: THREE.Mesh | null = null;
  private lampHead: THREE.Mesh | null = null;
  private hud: HTMLDivElement | null = null; private lastHud = '';
  private drill: Drill | null = null;
  private callIdx = 0; private callLeft = 6; private callShown = -1;
  private room!: Room;
  private hint: HTMLDivElement; private panel: HTMLDivElement;
  private pTitle: HTMLDivElement; private pBody: HTMLDivElement; private pOpts: HTMLDivElement;
  private signMat: THREE.MeshStandardMaterial | null = null;
  private kitMat: THREE.MeshStandardMaterial | null = null;
  private people!: THREE.InstancedMesh;
  private folk: Crowd | null = null; // real people, see docs/COOKBOOK.md R25
  private pSpot: { x: number; z: number; yaw: number; phase: number }[] = [];
  private passed: string[] = [];
  private cooldown: Record<string, number> = {};
  private timing: Timing | null = null;
  private quiz: QuizState | null = null;
  private visible = false; private dimmed = false;
  private dummy = new THREE.Object3D();
  private dayIndex = 0; private prevTod = -1; private freeDay = -1;
  private hintUntil = 0; private sergeantAcc = 0;

  constructor(private game: Game) {
    (game as any).policeAcademy = this;
    this.load();
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffe9b8;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    this.panel = document.createElement('div');
    this.panel.style.cssText = 'position:fixed;left:50%;bottom:132px;transform:translateX(-50%);width:560px;background:rgba(12,18,32,.95);border:1px solid #3a6ab8;border-radius:10px;padding:12px 16px;color:#f4e6c0;font-family:Rajdhani,sans-serif;z-index:35;display:none;box-shadow:0 0 26px rgba(58,106,184,.45)';
    this.pTitle = document.createElement('div'); this.pTitle.style.cssText = 'font-size:22px;font-weight:800;letter-spacing:2px;color:#9ec8ff;text-align:center';
    this.pBody = document.createElement('div'); this.pBody.style.cssText = 'font-size:16px;text-align:center;margin-top:6px;line-height:1.4';
    this.pOpts = document.createElement('div'); this.pOpts.style.cssText = 'font-size:16px;text-align:left;margin-top:8px;line-height:1.7;color:#ffe9b8;white-space:pre-wrap';
    this.panel.append(this.pTitle, this.pBody, this.pOpts);
    (document.getElementById('ui') ?? document.body).appendChild(this.panel);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    this.build();
    this.buildYard();
  }

  busy() { return this.drill !== null || this.timing !== null || this.quiz !== null; }
  debug() {
    return { active: this.open() || this.timing !== null || this.quiz !== null || this.drill !== null, visible: this.visible, x: CX, z: CZ, rank: this.rankName(), rankIdx: this.rank(), modules: this.passed.length, modulesPassed: [...this.passed], tod: +this.game.gfx.timeOfDay.toFixed(2), drill: this.drill ? { ...this.drill, call: MOVES[this.callIdx] } : null, call: MOVES[this.callIdx] };
  }
  dispose() {
    this.disposed = true; this.drill = null; this.setHud('');
    if (this.car && this.game.player.vehicle !== this.car) { try { this.game.removeVehicle(this.car); } catch { /* already gone */ } }
    this.car = null;
    this.game.gfx.scene.remove(this.yard);
    this.game.gfx.scene.remove(this.front);
    this.flag?.geometry.dispose(); this.lampHead?.geometry.dispose();
    this.whistleMat?.dispose(); this.southSignMat?.dispose(); this.southSignTex?.dispose(); this.signMat?.dispose();
    this.ring?.remove(); this.hud?.remove(); this.hint?.remove(); this.panel?.remove();
    this.folk?.dispose();
    if (this.root) this.game.gfx.scene.remove(this.root);
    delete (this.game as any).policeAcademy;
  }
  private rank() { return Math.min(RANKS.length - 1, this.passed.length); }
  private rankName() { return RANKS[this.rank()]; }
  private open() { const h = this.game.gfx.timeOfDay; return h >= 7 && h < 18; }
  private dist(x: number, z: number) { const p = this.game.player.position; return Math.hypot(p.x - x, p.z - z); }
  private load() { try { const s = JSON.parse(localStorage.getItem('havocbay-academy') ?? '{}'); if (Array.isArray(s.passed)) this.passed = s.passed.filter((x: unknown) => typeof x === 'string'); this.dayIndex = typeof s.dayIndex === 'number' ? s.dayIndex : 0; this.freeDay = typeof s.freeDay === 'number' ? s.freeDay : -1; } catch { /* fresh cadet */ } }
  private save() { try { localStorage.setItem('havocbay-academy', JSON.stringify({ passed: this.passed, dayIndex: this.dayIndex, freeDay: this.freeDay })); } catch { /* storage full */ } }

  private build() {
    const root = new THREE.Group(); root.name = 'police-academy-root'; this.root = root; this.game.gfx.scene.add(root);
    const r = new Room('PoliceAcademy', this.game.world, root, 0xbcd4ff);
    this.room = r; const k = r.kit;
    const X = (u: number) => CX + u, Z = (v: number) => CZ + v;
    k.box(CX, FY, CZ, W, 0.02, D, FLOOR, 0, 0, 4);
    for (let i = 0; i < 6; i++) k.box(X(-10 + i * 4), FY + 0.01, CZ, 3.4, 0.015, D - 0.4, i % 2 ? 0x64748a : 0x52607a, 0, 0, 4);
    k.box(CX, FY, Z(-HD + 0.3), W, 0.03, 0.6, NAVY_D, 0, 0, 4); k.box(CX, FY, Z(HD - 0.3), W, 0.03, 0.6, NAVY_D, 0, 0, 4);
    k.box(CX, FY, Z(HD), W, H, 0.15, CREAM); r.solid(CX, FY, Z(HD), HW, H / 2, 0.08);
    for (const s of [-1, 1]) { k.box(X(s * HW), FY, CZ, 0.15, H, D, CREAM); r.solid(X(s * HW), FY, CZ, 0.08, H / 2, HD); }
    const nw = (cx: number, w: number, y0: number, h: number) => { k.box(cx, y0, Z(-HD), w, h, 0.15, CREAM); r.solid(cx, y0, Z(-HD), w / 2, h / 2, 0.08); };
    for (const s of [-1, 1]) {
      nw(X(s * 9.5), 5, FY, H); nw(X(s * 2.6), 1.8, FY, H);
      nw(X(s * 5.55), 2.9, FY, 1.1); nw(X(s * 5.55), 2.9, FY + 2.5, H - 2.5);
      r.solid(X(s * 5.55), FY + 1.1, Z(-HD), 1.45, 0.7, 0.05);
      pane(r.ext, X(s * 5.55), FY + 1.1, Z(-HD) - 0.09, 2.9, 1.4, 0.03, 'academy-glass');
      r.window(X(s * 5.55), FY + 1.8, Z(-HD), 0, -1, 1.45);
      r.impostor(glowPanel(X(s * 5.55), FY + 1.1, Z(-HD - 0.25), 2.9, 1.4, 0.02, 0xbcd4ff, 'academy-impostor'));
    }
    nw(CX, 2.8, FY + 2.7, H - 2.7);
    r.ceiling(X(-HW), Z(-HD), X(HW), Z(HD), FY + H, 0xe8ecf4, true);
    for (const u of [-9, -4.5, 0, 4.5, 9]) for (const v of [-3.6, 3.4]) r.panel(X(u), FY + H, Z(v), 1.6, 0.7, 5);
    // 6 training lanes along the south wall
    LANE_X.forEach((u, i) => {
      k.box(X(u), FY, Z(5.2), 2.6, 0.08, 1.0, i === 5 ? TEAL : WOOD); k.box(X(u), FY, Z(5.2), 0.1, 1.1, 0.1, WOOD_D);
      k.box(X(u), FY + 1.1, Z(5.2), 2.6, 0.08, 0.1, i === 5 ? GOLD : BLUE, 0, 1.2);
      k.box(X(u), FY, Z(4.5), 2.6, 0.05, 0.35, GOLD, 0, 1.4); r.solid(X(u), FY, Z(5.2), 1.3, 0.55, 0.55); r.seat(X(u), FY, Z(3.9), 0);
    });
    // pursuit simulator (west) + medal board
    k.box(X(-10.6), FY, Z(-2.5), 2.4, 1.1, 1.6, NAVY); k.box(X(-10.6), FY + 1.1, Z(-2.5), 2.6, 0.06, 1.8, NAVY_D);
    k.box(X(-10.6), FY + 1.2, Z(-3.2), 2.0, 0.7, 0.06, 0x1a2a44, 0, 0.9); r.solid(X(-10.6), FY, Z(-2.5), 1.2, 0.55, 0.8);
    k.box(X(-11.75), FY + 1.8, Z(-0.5), 0.06, 2.2, 4.2, NAVY_D); r.solid(X(-11.75), FY, Z(-0.5), 0.05, 1.1, 2.1);
    for (let i = 0; i < 6; i++) k.prism(X(-11.7), FY + 1.1, Z(-2.3 + i * 0.72), 0.14, 0.35, GOLD, 8, 0.8);
    // lecture room (east): podium, platform, seats
    k.box(X(10.5), FY, Z(-2.5), 1.4, 1.1, 1.2, WOOD); k.box(X(10.5), FY + 1.1, Z(-2.5), 1.6, 0.06, 1.4, WOOD_D);
    k.box(X(7.5), FY, Z(-4.8), 6, 0.18, 2.2, NAVY_D, 0, 0, 4); r.solid(X(7.5), FY, Z(-4.8), 3, 0.09, 1.1);
    for (let i = 0; i < 3; i++) for (let j = 0; j < 2; j++) { k.box(X(7.5 + (i - 1) * 1.8), FY, Z(-4.2 + j * 1.1), 1.2, 0.5, 0.9, BLUE); r.seat(X(7.5 + (i - 1) * 1.8), FY, Z(-4.2 + j * 1.1), Math.PI); }
    // uniform issue desk (east-north)
    k.box(DESK.x, FY, DESK.z, 2.4, 1.1, 1.2, WOOD); k.box(DESK.x, FY + 1.1, DESK.z, 2.6, 0.06, 1.4, WOOD_D);
    for (let i = 0; i < 4; i++) k.prism(DESK.x - 0.9 + i * 0.6, FY + 1.16, DESK.z, 0.16, 0.9, [NAVY, BLUE, NAVY_D, TEAL][i], 8, 0.3);
    r.solid(DESK.x, FY, DESK.z, 1.2, 0.55, 0.6);
    this.buildTargets(r); this.buildPeople(r);
    r.door('swing', CX, FY, Z(-HD), 0, -1, 2.8, 2.7, doorMaterial(), 0x24406e);
    r.tick = (t, dt) => this.tickRoom(t, dt);
    r.finish(new THREE.Vector3(X(-HW), FY, Z(-HD)), new THREE.Vector3(X(HW), FY + H, Z(HD)),
      { x: X(-9), y: FY, z: Z(-3), yaw: Math.PI / 2 }, { x: CX, z: Z(-HD), nx: 0, nz: -1, dist: 35 });
    this.room.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh && !this.kitMat && m.name.startsWith('interior-PoliceAcademy@')) this.kitMat = m.material as THREE.MeshStandardMaterial; });
    const ex = new DressKit(256);
    ex.box(CX, FY + H, CZ, W + 0.3, 0.12, D + 0.3, 0x4a5a70);
    for (const s of [-1, 1]) { ex.box(X(s * (HW + 0.05)), FY + H + 0.12, CZ, 0.2, 0.45, D + 0.3, GOLD); ex.box(CX, FY + H + 0.12, Z(s * (HD + 0.05)), W + 0.3, 0.45, 0.2, GOLD); }
    roomShell(r, ex, 0xece6d8, false, 3);
    ex.flush(r.ext, 'academy-shell', sharedDressMaterial(), 420, true);
    // No roof sign: at rest the only lettered sign is the ACADEMY sign on the front group.
  }

  private buildYard() {
    this.yard.name = 'academy-whistle-yard';
    this.yard.visible = false; // drill kit only while a drill is live
    this.game.gfx.scene.add(this.yard);
    this.front.name = 'academy-front';
    this.game.gfx.scene.add(this.front);
    const SZ = CZ + HD; // south wall face
    // Stone front: one merged stone slab + one merged gold trim (shared looks only).
    const stoneParts: THREE.BufferGeometry[] = [];
    const trimParts: THREE.BufferGeometry[] = [];
    const add = (arr: THREE.BufferGeometry[], w: number, h: number, d: number, x: number, y: number, z: number) => {
      const g = new THREE.BoxGeometry(w, h, d).toNonIndexed(); g.translate(x, y, z); arr.push(g);
    };
    add(stoneParts, 18, H, 0.35, CX, FY + H / 2, SZ + 0.18);
    add(stoneParts, 4, 0.18, 1.3, CX, 0.09, SZ + 0.85);
    for (const s of [-1, 1]) add(stoneParts, 0.7, H, 0.55, CX + s * 8.2, FY + H / 2, SZ + 0.25);
    add(trimParts, 18.4, 0.22, 0.45, CX, FY + H + 0.11, SZ + 0.2);
    add(trimParts, 18.4, 0.16, 0.45, CX, FY + 0.28, SZ + 0.22);
    const mk = (parts: THREE.BufferGeometry[], mat: THREE.Material) => {
      const geo = mergeGeometries(parts, false); parts.forEach((g) => g.dispose());
      if (!geo) return; const m = new THREE.Mesh(geo, mat); m.castShadow = false; m.receiveShadow = true; this.yard.add(m);
    };
    mk(stoneParts, mats.look('stone')); mk(trimParts, mats.look('gold'));
    // Gold ACADEMY sign facing south (the show spot looks north at it).
    const tex = canvasTex(760, 88, (g) => {
      g.fillStyle = '#101828'; g.fillRect(0, 0, 760, 88);
      g.font = 'bold 44px Rajdhani, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.shadowColor = '#d8a838'; g.shadowBlur = 14; g.fillStyle = '#ffd98a'; g.fillText('ACADEMY', 380, 46);
    });
    this.southSignTex = tex;
    this.southSignMat = new THREE.MeshStandardMaterial({ map: tex, emissiveMap: tex, emissive: 0xffffff, emissiveIntensity: 1.1, roughness: 0.4 });
    const sign = new THREE.Mesh(new THREE.PlaneGeometry(11, 1.28), this.southSignMat);
    sign.position.set(CX, FY + 3.7, SZ + 0.4); sign.name = 'academy-south-sign'; this.front.add(sign);
    this.ring = inst.add('ring', { x: CX, y: 0.05, z: CZ, scale: 2.5, color: 0xffd23f, owner: this.front });
    // Whistle flag + yard lamp head share ONE unique emissive material: the call colour.
    this.whistleMat = mats.unique({ color: 0xd8a838, emissive: 0xd8a838, emissiveIntensity: 1.2, roughness: 0.5 });
    this.flag = new THREE.Mesh(new THREE.BoxGeometry(1.5, 0.85, 0.05), this.whistleMat);
    this.flag.position.set(YARD_X - 5.3, 5.1, YARD_Z - 1); this.flag.name = 'whistle-flag'; this.yard.add(this.flag);
    this.lampHead = new THREE.Mesh(new THREE.BoxGeometry(0.55, 0.28, 0.55), this.whistleMat);
    this.lampHead.position.set(YARD_X + 6, 4.25, YARD_Z - 1); this.lampHead.name = 'yard-lamp-head'; this.yard.add(this.lampHead);
    inst.add('pole', { x: YARD_X - 6, y: 0, z: YARD_Z - 1, sx: 0.12, sy: 5.5, sz: 0.12, color: 0x3a3d42, owner: this.yard });
    inst.add('pole', { x: YARD_X + 6, y: 0, z: YARD_Z - 1, sx: 0.12, sy: 4.5, sz: 0.12, color: 0x3a3d42, owner: this.yard });
    // Five PropKit props, all on the park strip north of the road.
    props.add(this.yard, 'neon', { x: CX - 8, y: 3.8, z: SZ + 0.4, text: 'ACADEMY', color: 0xffd23f });
    props.add(this.yard, 'floodlight', { x: CX - 9, z: YARD_Z + 2.5, rotY: 0.3, color: 0x9ec8ff });
    props.add(this.yard, 'lamp', { x: CX + 9, z: YARD_Z + 2.5, color: 0xffd98a });
    props.add(this.yard, 'stall', { x: CX - 7, z: YARD_Z + 1, rotY: 0.3, text: 'CADETS', color: 0x24406e });
    props.add(this.yard, 'desk', { x: CX + 7, z: YARD_Z + 1, rotY: -0.4, text: 'DRILL', color: 0xd8a838 });
    props.add(this.yard, 'crates', { x: CX + 5, z: SZ + 1.2, rotY: 0.15, color: 0x6b4a2a });
    // One real parked car at the kerb of street z = -164 (6.5 m bay).
    this.car = this.game.spawnVehicle('police', new THREE.Vector3(CX + 10, 0.9, -171.5), -Math.PI / 2);
    this.car.input.handbrake = true;
  }
  private setHud(s: string) { if (s === this.lastHud || !this.hud) return; this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none'; }
  private nextCall() {
    let n = this.callIdx; while (n === this.callIdx) n = Math.floor(Math.random() * MOVES.length);
    this.callIdx = n; this.callLeft = 6;
    const c = MOVE_COL[this.callIdx];
    if (this.whistleMat) { this.whistleMat.color.setHex(c); this.whistleMat.emissive.setHex(c); }
    this.callShown = -1;
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/drop_002.ogg', { volume: 0.35, position: _v3.set(YARD_X, 2, YARD_Z) });
  }
  private startDrill() {
    if (this.drill || !this.open()) return;
    if (!charge(this.game, PAY.petty, 'whistle drill entry')) { this.game.bus.emit('toast', { big: 'NOT ENOUGH CASH', small: `${PAY.petty} dollars needed` }); return; }
    this.drill = { left: 120, done: 0, mistakes: 0 };
    this.nextCall();
    this.game.bus.emit('mission', { kind: 'start', id: 'academy-whistle-drill', text: 'Whistle drill: do the called move' });
    this.game.hud.toast('WHISTLE DRILL', `Do the called move - ${MOVES[this.callIdx]} - 6 moves`);
  }
  private doMove(m: number) {
    const d = this.drill; if (!d) return;
    if (m === this.callIdx) {
      d.done++;
      if (d.done >= 6) { this.finishDrill(true); return; }
      this.nextCall();
    } else {
      d.mistakes++; d.left = Math.max(0, d.left - 10);
      this.game.hud.toast('WRONG MOVE', `-10 seconds - called: ${MOVES[this.callIdx]}`);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.35, position: _v3.set(YARD_X, 2, YARD_Z) });
    }
  }
  private finishDrill(ok: boolean) {
    const d = this.drill; if (!d) return; this.drill = null; this.setHud('');
    if (!ok) { this.game.bus.emit('mission', { kind: 'fail', id: 'academy-whistle-drill' }); this.game.hud.toast('DRILL OVER', 'Time ran out'); return; }
    this.game.bus.emit('mission', { kind: 'pass', id: 'academy-whistle-drill' });
    this.game.bus.emit('cash', { amount: PAY.job, reason: 'whistle drill' });
    if (d.mistakes === 0 && this.game.wanted.heat > 0) this.game.wanted.heat = Math.max(0, this.game.wanted.heat - 25);
    this.game.hud.toast(d.mistakes === 0 ? 'CLEAN DRILL' : 'DRILL BANKED', `+${PAY.job} dollars${d.mistakes === 0 ? ' - 25 heat cleared' : ''}`);
  }
  private stepDrill(dt: number) {
    const cam = this.game.gfx.camera.position;
    if (cam.x - CX > 300 || cam.x - CX < -300 || cam.z - CZ > 300 || cam.z - CZ < -300) return;
    this.callLeft -= dt;
    if (this.callLeft <= 0) this.nextCall();
    if (this.flag) this.flag.rotation.z = Math.sin(this.game.time * 3) * 0.12;
    if (this.whistleMat) this.whistleMat.emissiveIntensity = 0.9 + this.game.gfx.night * 0.8;
    const d = this.drill;
    if (d) {
      d.left -= dt;
      if (d.left <= 0) { this.finishDrill(false); return; }
      const p = this.game.player.position;
      if (this.game.player.vehicle || this.game.dead || Math.hypot(p.x - YARD_X, p.z - YARD_Z) > 15) { this.drill = null; this.setHud(''); return; }
      this.setHud(`WHISTLE DRILL ${d.done}/6 - ${Math.ceil(d.left)}s - called: ${MOVES[this.callIdx]}`);
    }
    if (this.callShown !== this.callIdx) { this.callShown = this.callIdx; if (this.ring) this.ring.setColor(MOVE_COL[this.callIdx]); }
  }
  private buildTargets(r: Room) {
    const board = new THREE.BoxGeometry(0.7, 0.9, 0.04).translate(0, 1.6, 0);
    const ring = new THREE.BoxGeometry(0.42, 0.5, 0.02).translate(0, 1.6, 0.035);
    const bull = new THREE.BoxGeometry(0.2, 0.2, 0.02).translate(0, 1.6, 0.055);
    const geo = mergeGeo([board, ring, bull], [WHITE, RED, RED]);
    const mesh = new THREE.InstancedMesh(geo, mats.std({ vertexColors: true, roughness: 0.6 }), 8);
    mesh.name = 'academy-targets';
    const d = new THREE.Object3D();
    for (let i = 0; i < 8; i++) { d.position.set(CX - 10.5 + i * 3, FY, CZ - HD + 0.18); d.rotation.set(0, 0, 0); d.scale.setScalar(1); d.updateMatrix(); mesh.setMatrixAt(i, d.matrix); }
    r.group.add(mesh);
  }

  private buildPeople(r: Room) {
    const spots: { x: number; z: number; yaw: number; phase: number; c: number }[] = [
      { x: CX - 9, z: CZ - 3, yaw: Math.PI / 2, phase: 0, c: NAVY },       // instructor
      { x: CX, z: CZ - 4.8, yaw: Math.PI, phase: 0.7, c: NAVY_D },        // range officer
    ];
    for (const u of [-6, 2, 10]) spots.push({ x: CX + u, z: CZ + 3.9, yaw: 0, phase: 1.1 + u * 0.3, c: BLUE });
    spots.push({ x: CX - 4, z: CZ - 4, yaw: Math.PI, phase: 2.2, c: TEAL }, { x: CX + 4, z: CZ - 4, yaw: Math.PI, phase: 2.8, c: GREY });
    spots.push({ x: DESK.x - 1.4, z: CZ - 2.6, yaw: Math.PI / 2, phase: 3.4, c: BLUE }, { x: DESK.x - 1.4, z: CZ - 1.8, yaw: Math.PI / 2, phase: 4.0, c: TEAL }, { x: DESK.x - 1.4, z: CZ - 1.0, yaw: Math.PI / 2, phase: 4.6, c: GOLD });
    this.pSpot = spots;
    const body = new THREE.CylinderGeometry(0.22, 0.3, 1.35, 8);
    const head = new THREE.SphereGeometry(0.17, 10, 8); head.translate(0, 0.9, 0);
    const cap = new THREE.BoxGeometry(0.3, 0.09, 0.3).translate(0, 1.06, 0);
    const geo = mergeGeo([body, head, cap]);
    const mesh = new THREE.InstancedMesh(geo, mats.std({ vertexColors: true, roughness: 0.7 }), spots.length);
    mesh.name = 'academy-people';
    const col = new THREE.Color();
    spots.forEach((s, i) => mesh.setColorAt(i, col.setHex(s.c)));
    r.group.add(mesh); this.people = mesh;
    this.folk = dressPeople(mesh, 'casual', { trial: true, owner: mesh, still: () => true, alert: true, act: (i) => (i === 0 ? 'talk' : 'stand'), look: (i) => ({ bag: null, ...(i < 2 ? { top: NAVY, bottom: NAVY_D } : {}) }) });
  }

  private tickRoom(t: number, dt: number) {
    this.people.visible = this.open();
    if (!this.open() || Math.hypot(this.game.player.position.x - CX, this.game.player.position.z - CZ) > 600) return;
    const d = this.dummy;
    this.pSpot.forEach((s, i) => { if (i >= this.people.instanceMatrix.count) return; d.position.set(s.x, FY, s.z); d.rotation.set(0, s.yaw + Math.sin(t * 0.7 + s.phase) * 0.15, 0); d.scale.setScalar(1); d.updateMatrix(); this.people.setMatrixAt(i, d.matrix); });
    this.people.instanceMatrix.needsUpdate = true; void dt;
  }

  private barPos(t: number) { const ph = (t * 1.5) % 2; return ph < 1 ? ph : 2 - ph; }
  private renderTiming() {
    const s = this.timing!; const pos = this.barPos(s.t);
    let bar = '';
    for (let i = 0; i < 24; i++) { const f = i / 23; bar += Math.abs(f - pos) < 0.021 ? '|' : f >= s.zone && f < s.zone + 0.2 ? '*' : '-'; }
    this.pTitle.textContent = s.type === 'patrol' ? `PATROL SHIFT — ${s.hits}/${s.need}  ·  ${Math.ceil(s.left)}s` : `${MODS[s.idx].name.toUpperCase()} — ${s.hits}/${s.need}  ·  ${Math.ceil(s.left)}s`;
    this.pBody.textContent = s.type === 'patrol' ? `Rank ${this.rankName()} pays ${100 + this.rank() * 60} dollars. Hit E in the green zone.` : `${MODS[s.idx].desc} Rank ${this.rankName()}.`;
    this.pOpts.textContent = `  ${bar}`; this.panel.style.display = 'block';
  }
  private startTiming(type: 'module' | 'patrol', idx: number) {
    const free = type === 'patrol' && this.rank() === 5 && this.freeDay !== this.dayIndex;
    if (type === 'patrol' && !free) {
      if (this.game.player.cash < 10) { this.game.bus.emit('toast', { big: 'NOT ENOUGH CASH', small: 'Patrol shift costs 10 dollars' }); return; }
      this.game.bus.emit('cash', { amount: -10, reason: 'patrol shift fee' });
    }
    this.timing = { type, idx, hits: 0, need: type === 'patrol' ? 5 : MODS[idx].need, left: type === 'patrol' ? 25 : MODS[idx].seconds, t: 0, zone: 0.15 + Math.random() * 0.5, free };
    this.renderTiming();
  }
  private finishTiming(pass: boolean) {
    const s = this.timing!; this.timing = null; this.panel.style.display = 'none';
    if (!pass) {
      if (s.type === 'module') { this.cooldown[MODS[s.idx].id] = this.game.time + 600; this.game.bus.emit('cash', { amount: -10, reason: 'module failed' }); this.game.bus.emit('toast', { big: 'MODULE FAILED', small: `${MODS[s.idx].name} — 10 dollars lost, 10 minute cooldown` }); }
      else this.game.bus.emit('toast', { big: 'SHIFT FAILED', small: 'The precinct was not impressed' });
      return;
    }
    if (s.type === 'patrol') {
      if (s.free) { this.freeDay = this.dayIndex; this.save(); }
      const pay = 100 + this.rank() * 60;
      this.game.bus.emit('cash', { amount: pay, reason: 'patrol shift' });
      this.game.bus.emit('toast', { big: 'SHIFT COMPLETE', small: `${this.rankName()} — ${pay} dollars${s.free ? ' (Chief free shift)' : ''}` });
      return;
    }
    const m = MODS[s.idx]; const wasNew = !this.passed.includes(m.id); const before = this.rank();
    if (wasNew) { this.passed.push(m.id); this.save(); }
    this.game.bus.emit('cash', { amount: wasNew ? 40 : 25, reason: `module ${m.id}` });
    if (this.rank() > before) {
      this.game.bus.emit('toast', { big: `PROMOTED: ${this.rankName().toUpperCase()}`, small: `${this.passed.length}/5 modules — patrol pay up` });
      if (this.rank() === 3) this.hintUntil = this.game.time + 600;
    } else this.game.bus.emit('toast', { big: `${m.name.toUpperCase()} PASSED`, small: wasNew ? `${this.passed.length}/5 modules` : 'Retake bonus — 25 dollars' });
  }
  private answerQuiz(n: number) {
    const q = QUIZ[this.quiz!.q]; if (n !== q.ans) { /* wrong counts as miss */ }
    if (n === q.ans) this.quiz!.score++; this.quiz!.q++;
    if (this.quiz!.q >= QUIZ.length) {
      const ok = this.quiz!.score >= 2; const wasNew = !this.passed.includes('law'); const before = this.rank();
      this.quiz = null; this.panel.style.display = 'none';
      if (!ok) { this.cooldown.law = this.game.time + 600; this.game.bus.emit('cash', { amount: -10, reason: 'law quiz failed' }); this.game.bus.emit('toast', { big: 'LAW QUIZ FAILED', small: '10 dollars lost, 10 minute cooldown' }); return; }
      if (wasNew) this.passed.push('law');
      this.save(); this.game.bus.emit('cash', { amount: wasNew ? 40 : 25, reason: 'law module' });
      this.game.bus.emit('toast', { big: this.rank() > before ? `PROMOTED: ${this.rankName().toUpperCase()}` : 'LAW PASSED', small: wasNew ? `${this.passed.length}/5 modules` : 'Retake bonus — 25 dollars' });
      if (this.rank() === 3) this.hintUntil = this.game.time + 600;
    } else this.renderQuiz();
  }
  private renderQuiz() {
    const q = QUIZ[this.quiz!.q];
    this.pTitle.textContent = `LAW QUIZ — ${this.quiz!.q + 1}/3  ·  SCORE ${this.quiz!.score}`;
    this.pBody.textContent = q.q;
    this.pOpts.textContent = q.opts.map((o, i) => `  ${i + 1}. ${o}`).join('\n') + '\n  Keys 1-3 to answer · ESC to quit';
    this.panel.style.display = 'block';
  }

  update(dt: number) {
    if (this.disposed) return;
    const tod = this.game.gfx.timeOfDay;
    if (this.prevTod >= 0 && tod < this.prevTod - 12) { this.dayIndex++; this.save(); }
    this.prevTod = tod;
    this.visible = this.room.group.visible;
    const p = this.game.player.position;
    const dRoom = Math.hypot(p.x - CX, p.z - CZ);
    if (dRoom < 150) this.game.frameBlips.push({ x: CX, z: CZ, color: '#6ab0ff' });
    if (this.hintUntil > this.game.time) this.game.frameBlips.push({ x: 205, z: 123, color: '#4da6ff' });
    if (this.southSignMat) this.southSignMat.emissiveIntensity = 1.1 + this.game.gfx.night * 0.4;
    this.yard.visible = this.drill !== null;
    if (this.car && this.game.player.vehicle !== this.car) this.car.mesh.visible = this.drill !== null;
    const dim = !this.open();
    if (dim !== this.dimmed) { this.dimmed = dim; if (this.kitMat) this.kitMat.color.setScalar(dim ? 0.35 : 1); }
    // Sergeant perk: one extra wanted star decays every 5 real minutes.
    if (this.rank() >= 4) {
      const w = (this.game as any).wanted;
      if (w && w.heat > 0) { this.sergeantAcc += dt; if (this.sergeantAcc >= 300) { this.sergeantAcc = 0; w.heat = Math.max(0, w.heat - 100); this.game.bus.emit('toast', { big: 'SERGEANT PERK', small: 'Wanted heat eased by one star' }); } }
      else this.sergeantAcc = 0;
    }
    if (this.quiz) {
      this.hint.style.opacity = '0';
      if (this.game.input.pressed('Escape')) { this.quiz = null; this.panel.style.display = 'none'; return; }
      for (let i = 0; i < 3; i++) if (this.game.input.pressed(`Digit${i + 1}`)) this.answerQuiz(i);
      return;
    }
    if (this.timing) {
      this.hint.style.opacity = '0';
      const s = this.timing; s.t += dt; s.left -= dt;
      if (s.left <= 0) { this.finishTiming(false); return; }
      if (this.game.input.pressed('KeyE')) {
        const pos = this.barPos(s.t);
        if (pos >= s.zone && pos < s.zone + 0.2) s.hits++; else s.hits = Math.max(0, s.hits - 1);
        s.t = 0; s.zone = 0.15 + Math.random() * 0.5;
        if (s.hits >= s.need) { this.finishTiming(true); return; }
      }
      this.renderTiming(); return;
    }
    this.stepDrill(dt);
    if (!this.disposed && !this.game.player.vehicle && !this.game.dead && dRoom < 300) {
      const nearYard = this.dist(YARD_X, YARD_Z) < 5;
      if (this.drill && nearYard) {
        for (let i = 0; i < MOVES.length; i++) {
          (this.game as any).interact?.offer({ id: `whistle-${MOVES[i]}`, x: YARD_X - 4 + i * 4, y: 1, z: YARD_Z, r: 5, priority: 4, label: `${MOVES[i]}!`, act: () => this.doMove(i) });
        }
      } else if (nearYard && this.open()) {
        (this.game as any).interact?.offer({ id: 'whistle-drill', x: YARD_X, y: 1, z: YARD_Z, r: 5, priority: 5, label: `Whistle drill - ${PAY.petty} dollars, 6 moves, +${PAY.job}`, act: () => this.startDrill() });
      }
    }
    if (dRoom > 600 || this.game.player.vehicle) { this.hint.style.opacity = '0'; return; }
    let lane = -1; for (let i = 0; i < LANE_X.length; i++) if (this.dist(CX + LANE_X[i], CZ + 4.6) < 3.1) lane = i;
    const nearDesk = this.dist(DESK.x, DESK.z) < 3.0;
    if (!this.open()) this.hint.textContent = 'BAYLINE POLICE ACADEMY — CLOSED (07:00-18:00)';
    else if (lane >= 0 && lane < 5) {
      const cd = (this.cooldown[MODS[lane].id] ?? 0) > this.game.time;
      this.hint.textContent = cd ? `${MODS[lane].name.toUpperCase()} — COOLDOWN` : `E — ${MODS[lane].name} module (${this.passed.includes(MODS[lane].id) ? 'passed' : 'new'})`;
    } else if (lane === 5) this.hint.textContent = `E — Patrol briefing · ${this.rankName()} pays ${100 + this.rank() * 60} dollars`;
    else if (nearDesk) this.hint.textContent = `E — Uniform desk: patrol shift (${this.rankName()})`;
    else this.hint.textContent = '';
    this.hint.style.opacity = this.hint.textContent ? '1' : '0';
    if (!this.game.input.pressed('KeyE') || !this.open()) return;
    if (lane >= 0 && lane < 5) {
      if ((this.cooldown[MODS[lane].id] ?? 0) > this.game.time) return;
      if (MODS[lane].id === 'law') { this.quiz = { q: 0, score: 0 }; this.renderQuiz(); }
      else this.startTiming('module', lane);
    } else if (lane === 5 || nearDesk) this.startTiming('patrol', 0);
  }
}

function mergeGeo(parts: THREE.BufferGeometry[], colors?: number[]): THREE.BufferGeometry {
  const geo = new THREE.BufferGeometry();
  const pos: number[] = [], col: number[] = [];
  parts.forEach((g, pi) => {
    const gg = g.index ? g.toNonIndexed() : g;
    const p = gg.getAttribute('position');
    const c = new THREE.Color(colors?.[pi] ?? 0xffffff);
    for (let i = 0; i < p.count; i++) { pos.push(p.getX(i), p.getY(i), p.getZ(i)); col.push(c.r, c.g, c.b); }
  });
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  geo.computeVertexNormals();
  return geo;
}

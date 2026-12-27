/**
 * S59 — Pixel & Pixels: a 22 x 13 m walk-in arcade at block centre (123, -123),
 * west door at (115, -123) facing -x. Built on the Room / INTERIORS pattern
 * (id 'arcade'), so InteriorLife opens the door and portal-culls it. Inside: 12
 * instanced cabinets in 4 kinds (racer / shooter / puzzle / rhythm) with lit
 * marquees and glowing screens, a claw machine, a token machine, a prize
 * counter, a high-score board and a neon floor; 1 attendant + 6 players.
 * Real play: E at a cabinet (5 dollars) starts a 20 s DOM minigame - A/D aim,
 * hold E to charge, release to fire; 3 hits pays 10-30 dollars. E at the claw
 * (10 dollars) gives 3 timing throws, a green stop wins a plush (+5 tokens).
 * E at the token machine buys 4 tokens for 5 dollars; E at the prize counter
 * trades 20 tokens for 25 dollars. Open 10:00-02:00. debug() for the on-air test.
 * Token Chase (S3689): one tap offer at the exterior token machine starts a
 * 120 s chase. The rival light (one unique emissive material, shared with the
 * canopy, claw and door lamps) hunts the player across the floor; 8 token
 * rings light up. A take only counts clean while the light is elsewhere -
 * taking under its light costs 10 s and the ring stays. 6 clean tokens pay
 * PAY.job. Cabinet, claw, token and prize play keep their place.
 * Token Cascade (S3739): a glass peg-chain cabinet on the north face
 * (123, -137) under a gold ARCADE neon. The peg chain sways on its own;
 * one offer for PAY.petty starts a 120 s play - hold 1 s to drop a token
 * only while the chain leans (a dead-chain drop costs 10 s), 6 cascades
 * pay PAY.job. Chain and cabinet lamp share brightMat, the one unique
 * emissive material already breathing in this room.
 */
import * as THREE from 'three';
import { mats } from '../render/Mats';
import type { Game, System } from '../core/Game';
import { PAY } from '../systems/Bank';
import { charge, pay } from '../core/Wallet';
import { Room, doorMaterial, glowPanel, pane, dropInteriors } from './Interiors';
import { props } from '../render/PropKit';
import { inst, type InstHandle } from '../render/SharedInst';
import { DressKit, sharedDressMaterial } from './DressKit';
import { roomShell } from './RoomShell';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = 123, CZ = -123;
const W = 22, D = 13, FY = 0.18, H = 3.6, HW = W / 2, HD = D / 2;
const KINDS = [
  { name: 'RACER', color: 0x1f7a3a, screen: 0x7dff8a, mark: 'RACER' },
  { name: 'SHOOTER', color: 0x8a1f2e, screen: 0xff9a6a, mark: 'BLAST' },
  { name: 'PUZZLE', color: 0x1f4a8a, screen: 0x8ac8ff, mark: 'BLOCKS' },
  { name: 'RHYTHM', color: 0x6a2f8a, screen: 0xff8ad8, mark: 'BEATS' },
] as const;
const CAB_COST = 5, CLAW_COST = 10, TOKEN_COST = 5, TOKEN_GIVE = 4, TRADE_TOKENS = 20, TRADE_PAY = 25;

interface Cab { x: number; z: number; kind: number; facing: number; }
interface Person { model: CharacterModel; phase: number; kind: 'stand' | 'walk' | 'attendant'; from?: [number, number]; to?: [number, number]; t?: number; speed?: number; }

export class RoomArcade implements System {
  static anchor = { x: CX, z: CZ, r: 55 };
  private disposed = false;
  private root!: THREE.Group;
  private brightMat = mats.unique({ color: 0x2a1a00, emissive: 0xffb347, emissiveIntensity: 1.8, roughness: 0.4 });
  private brightMesh!: THREE.Mesh;
  private ring!: InstHandle;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private chase = false; private chaseT = 0; private clean = 0; private dirty = 0;
  private cascade = false; private cascadeT = 0; private cascades = 0; private lean = 0; private fallT = 0;
  private chainPivot!: THREE.Group; private fallToken!: THREE.Mesh;
  static readonly CASCADE_X = CX; static readonly CASCADE_Z = -137.2;
  private rivalX = CX - 8; private rivalZ = CZ - 3; private rivalDir = 0; private rivalBreath = 1; private rivalJukeT = 0; private patrol = 0;
  private pads: { x: number; z: number; taken: boolean; h: InstHandle }[] = [];
  private car: ReturnType<Game['spawnVehicle']> | null = null;
  private room!: Room;
  private hint: HTMLDivElement;
  private panel: HTMLDivElement;
  private pTitle: HTMLDivElement;
  private pBody: HTMLDivElement;
  private pFill: HTMLDivElement;
  private kitMat: THREE.MeshStandardMaterial | null = null;
  private scoreCanvas = document.createElement('canvas');
  private scoreCtx: CanvasRenderingContext2D;
  private scoreTex: THREE.CanvasTexture;
  private cabs: Cab[] = [];
  private people: Person[] = [];
  private clawArm!: THREE.Mesh;
  private phase: 'idle' | 'aim' | 'charge' | 'claw' = 'idle';
  private cab = 0; private aim = 0; private target = 0; private power = 0; private hits = 0; private timeLeft = 0; private wasE = false; private clawThrows = 0; private clawNeedle = 0; private clawDir = 1; private tokens = 0; private plushes = 0; private highScore = 0; private plays = 0; private visible = false;
  private dummy = new THREE.Object3D();

  constructor(private game: Game) {
    (game as any).arcade = this;
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffb347;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.hud.style.display = 'none';
    try { game.hud.region('bc').appendChild(this.hud); } catch { document.body.appendChild(this.hud); }
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.chase) this.endChase(false, true); });
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffe9a8;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    this.panel = document.createElement('div');
    this.panel.style.cssText = 'position:fixed;left:50%;bottom:132px;transform:translateX(-50%);width:480px;background:rgba(16,6,28,.92);border:1px solid #ff5ad8;border-radius:10px;padding:12px 16px;color:#ffe9a8;font-family:Rajdhani,sans-serif;z-index:35;display:none;box-shadow:0 0 26px rgba(255,90,216,.35)';
    this.pTitle = document.createElement('div');
    this.pTitle.style.cssText = 'font-size:22px;font-weight:800;letter-spacing:2px;color:#ff8ad8;text-align:center';
    this.pBody = document.createElement('div');
    this.pBody.style.cssText = 'font-size:16px;text-align:center;margin-top:4px;min-height:22px';
    const bar = document.createElement('div');
    bar.style.cssText = 'position:relative;height:14px;margin-top:10px;background:#2a1030;border:1px solid #ff5ad8;border-radius:6px;overflow:hidden';
    this.pFill = document.createElement('div');
    this.pFill.style.cssText = 'height:100%;width:0%;background:linear-gradient(90deg,#1f7a3a,#ffd23f,#c0283a)';
    bar.append(this.pFill);
    this.panel.append(this.pTitle, this.pBody, bar);
    (document.getElementById('ui') ?? document.body).appendChild(this.panel);
    this.scoreCanvas.width = 512; this.scoreCanvas.height = 128;
    this.scoreCtx = this.scoreCanvas.getContext('2d')!;
    this.scoreTex = new THREE.CanvasTexture(this.scoreCanvas);
    this.scoreTex.colorSpace = THREE.SRGBColorSpace;
    this.build();
    this.buildPeople();
    this.drawBoard();
    this.ring = inst.add('ring', { x: 111, y: 0.06, z: CZ, scale: 3, color: 0xffb347, owner: this.root });
  }

  busy() { return this.chase || this.cascade; }

  debug() {
    return { active: this.chase || this.open(), visible: this.visible, players: this.people.length, tokens: this.tokens,
      plushes: this.plushes, highScore: this.highScore, plays: this.plays, phase: this.phase, hits: this.hits,
      cab: this.cab, chase: this.chase, clean: this.clean, chaseT: Math.ceil(this.chaseT), dirty: this.dirty,
      rival: { x: Math.round(this.rivalX * 10) / 10, z: Math.round(this.rivalZ * 10) / 10 },
      padsTaken: this.pads.filter((p) => p.taken).length, tod: +this.game.gfx.timeOfDay.toFixed(2),
      cascade: this.cascade, cascades: this.cascades, cascadeT: Math.ceil(this.cascadeT), lean: Math.round(this.lean * 100) / 100 };
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private X(u: number) { return CX + u; }
  private Z(v: number) { return CZ + v; }
  private open() { const h = this.game.gfx.timeOfDay; return h >= 10 || h < 2; }
  private dist(x: number, z: number) { const p = this.game.player.position; return Math.hypot(p.x - x, p.z - z); }
  private pay(n: number, reason: string) { this.game.bus.emit('cash', { amount: n, reason }); }
  private toast(big: string, small = '') { this.game.bus.emit('toast', { big, small }); }
  private placeRival() {
    if (this.brightMesh) this.brightMesh.position.set(this.rivalX, FY + 0.09, this.rivalZ);
  }

  private build() {
    const root = new THREE.Group(); root.name = 'arcade-root'; this.root = root; this.game.gfx.scene.add(root);
    const r = new Room('Arcade', this.game.world, root, 0xffd9f2);
    this.room = r;
    const k = r.kit;
    // neon checker floor + glow rails
    for (let i = 0; i < 22; i++) for (let j = 0; j < 13; j++) {
      const u = -HW + 0.5 + i, v = -HD + 0.5 + j;
      const edge = Math.abs(u) > HW - 1 || Math.abs(v) > HD - 1;
      k.box(this.X(u), FY, this.Z(v), 1.0, 0.02, 1.0, edge ? 0x241a3a : ((i + j) % 2 ? 0x14101f : 0x1d1633), 0, edge ? 0.6 : 0, 4);
    }
    // walls: north / south / east solid, west with door gap at centre
    k.box(CX, FY, this.Z(-HD), W, H, 0.15, 0x241a3a);
    r.solid(CX, FY, this.Z(-HD), HW, H / 2, 0.08);
    k.box(CX, FY, this.Z(HD), W, H, 0.15, 0x241a3a);
    r.solid(CX, FY, this.Z(HD), HW, H / 2, 0.08);
    k.box(this.X(HW), FY, CZ, 0.15, H, D, 0x241a3a);
    r.solid(this.X(HW), FY, CZ, 0.08, H / 2, HD);
    k.box(this.X(-HW), FY, this.Z(-3.8), 0.15, H, 5.4, 0x241a3a);
    k.box(this.X(-HW), FY, this.Z(3.8), 0.15, H, 5.4, 0x241a3a);
    r.solid(this.X(-HW), FY, this.Z(-3.8), 0.08, H / 2, 2.7);
    r.solid(this.X(-HW), FY, this.Z(3.8), 0.08, H / 2, 2.7);
    k.box(this.X(-HW), FY + 2.55, CZ, 0.15, H - 2.55, 2.2, 0x241a3a);
    r.solid(this.X(-HW), FY + 2.55, CZ, 0.08, (H - 2.55) / 2, 1.1);
    r.ceiling(CX - HW, CZ - HD, CX + HW, CZ + HD, FY + H, 0x1a1230);
    for (const u of [-8, -4, 0, 4, 8]) for (const v of [-4, 4]) r.panel(this.X(u), FY + H, this.Z(v), 1.6, 0.8, 4.6);
    // cabinet rows: 6 north (facing +z), 6 south (facing -z)
    for (let i = 0; i < 6; i++) this.cabs.push({ x: this.X(-9 + i * 3.6), z: this.Z(-HD + 0.85), kind: (i + 0) % 4, facing: 1 });
    for (let i = 0; i < 6; i++) this.cabs.push({ x: this.X(-9 + i * 3.6), z: this.Z(HD - 0.85), kind: (i + 2) % 4, facing: -1 });
    // one InstancedMesh for cabinet bodies + one for glowing screens
    const bodyGeo = new THREE.BoxGeometry(1.15, 1.9, 0.75).translate(0, 0.95, 0);
    const bodies = new THREE.InstancedMesh(bodyGeo, mats.std({ roughness: 0.5, metalness: 0.3 }), this.cabs.length);
    bodies.name = 'arcade-cabinets'; bodies.castShadow = false;
    const scrGeo = new THREE.PlaneGeometry(0.85, 0.7).translate(0, 1.35, 0);
    const screens = new THREE.InstancedMesh(scrGeo, mats.basic({ color: 0xffffff }), this.cabs.length);
    screens.name = 'arcade-screens'; screens.frustumCulled = false;
    const col = new THREE.Color();
    this.cabs.forEach((c, i) => {
      this.dummy.position.set(c.x, FY, c.z); this.dummy.rotation.set(0, c.facing > 0 ? 0 : Math.PI, 0); this.dummy.scale.set(1, 1, 1);
      this.dummy.updateMatrix(); bodies.setMatrixAt(i, this.dummy.matrix);
      bodies.setColorAt(i, col.setHex(KINDS[c.kind].color));
      this.dummy.position.set(c.x, FY, c.z + c.facing * 0.39); this.dummy.updateMatrix(); screens.setMatrixAt(i, this.dummy.matrix);
      screens.setColorAt(i, col.setHex(KINDS[c.kind].screen));
      k.box(c.x, FY + 2.12, c.z, 1.25, 0.22, 0.8, KINDS[c.kind].screen, 0, 2.2, 4); // lit marquee
      r.solid(c.x, FY, c.z, 0.6, 0.95, 0.4);
      r.look(c.x, FY, c.z + c.facing * 1.3, c.facing > 0 ? 0 : Math.PI);
    });
    if (bodies.instanceColor) bodies.instanceColor.needsUpdate = true;
    if (screens.instanceColor) screens.instanceColor.needsUpdate = true;
    bodies.instanceMatrix.needsUpdate = true; screens.instanceMatrix.needsUpdate = true;
    r.group.add(bodies, screens);
    // The rival cabinet light: one floor pool on the shared bright material
    // (canopy, claw and door lamps pulse with it). It patrols the cabinet
    // rows, and during a Token Chase hunts the player across the floor.
    this.brightMesh = new THREE.Mesh(new THREE.BoxGeometry(1.7, 0.16, 1.7), this.brightMat);
    this.brightMesh.name = 'arcade-rival-light'; this.brightMesh.castShadow = false;
    this.placeRival();
    r.group.add(this.brightMesh);
    // Token Chase pads: 8 floor rings, lit only while a chase runs.
    const padXZ: [number, number][] = [[-8, -3.5], [-4, 0], [0, -3.5], [4, 0], [8, -3.5], [-8, 3.5], [0, 3.5], [4, 3.5]];
    for (const [u, v] of padXZ) {
      const x = this.X(u), z = this.Z(v);
      this.pads.push({ x, z, taken: false, h: inst.add('ring', { x, y: FY + 0.06, z, scale: 1.5, color: 0xffd23f, owner: r.group, visible: false }) });
    }
    // claw machine (east)
    const clawX = this.X(9.6), clawZ = this.Z(0);
    k.box(clawX, FY, clawZ, 2.2, 2.3, 2.0, 0x1f7a8a, 0, 0, 4);
    k.box(clawX, FY + 2.35, clawZ, 2.4, 0.18, 2.2, 0xff8ad8, 0, 2.0, 4);
    r.glass(clawX, FY + 0.35, clawZ, 2.0, 1.5, 1.8);
    for (let i = 0; i < 6; i++) k.lump(clawX - 0.7 + (i % 3) * 0.7, FY + 0.5, clawZ - 0.5 + Math.floor(i / 3) * 1.0, 0.22, 0.2, 0.22, [0xff5a8a, 0x7ae83a, 0x7fe8ff, 0xffd23f, 0xb07aff, 0xff8a5a][i], 0, 1.2);
    this.clawArm = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.9, 0.12), mats.std({ color: 0xd8d8e0, roughness: 0.3, metalness: 0.7 }));
    this.clawArm.position.set(clawX, FY + 2.1, clawZ); this.clawArm.name = 'claw-arm'; r.group.add(this.clawArm);
    const clawLamp = new THREE.Mesh(new THREE.BoxGeometry(0.55, 0.13, 0.55), this.brightMat);
    clawLamp.position.set(clawX, FY + 2.52, clawZ); clawLamp.name = 'claw-lamp'; clawLamp.castShadow = false; r.group.add(clawLamp);
    r.solid(clawX, FY, clawZ, 1.1, 1.15, 1.0);
    r.look(clawX, FY, clawZ - 1.8, Math.PI);
    // token machine + prize counter (west / east front)
    const tokX = this.X(-9.6), tokZ = this.Z(3.6);
    k.box(tokX, FY, tokZ, 1.2, 1.9, 0.9, 0xffd23f, 0, 0, 4);
    k.box(tokX, FY + 1.15, tokZ, 1.3, 0.3, 1.0, 0x14161c, 0, 1.0, 4);
    k.lump(tokX, FY + 1.4, tokZ, 0.14, 0.14, 0.14, 0xffd23f, 0, 1.6);
    r.solid(tokX, FY, tokZ, 0.6, 0.95, 0.45);
    const prizeX = this.X(9.6), prizeZ = this.Z(-4.6);
    k.box(prizeX, FY, prizeZ, 3.6, 1.05, 1.0, 0x6a2f8a, 0, 0, 4);
    k.box(prizeX, FY + 1.1, prizeZ, 3.8, 0.07, 1.1, 0xffd23f, 0, 1.2, 4);
    for (let i = 0; i < 5; i++) k.lump(prizeX - 1.4 + i * 0.7, FY + 1.3, prizeZ, 0.2, 0.24, 0.2, [0xff5a8a, 0x7ae83a, 0x7fe8ff, 0xffd23f, 0xb07aff][i], 0, 1.2);
    r.solid(prizeX, FY, prizeZ, 1.8, 0.52, 0.5);
    // high-score board on the south wall
    const board = new THREE.Mesh(new THREE.PlaneGeometry(6, 1.5), mats.basic({ map: this.scoreTex }));
    board.position.set(this.X(0), FY + 2.5, this.Z(HD) - 0.12); board.rotation.y = Math.PI; board.name = 'arcade-highscore';
    r.group.add(board);
    r.door('swing', this.X(-HW), FY, CZ, -1, 0, 2.2, 2.5, doorMaterial(), 0xff5ad8);
    r.tick = (t, dt) => this.tickRoom(t, dt);
    r.finish(new THREE.Vector3(CX - HW, FY, CZ - HD), new THREE.Vector3(CX + HW, FY + H, CZ + HD),
      { x: prizeX, y: FY, z: prizeZ - 1.2, yaw: 0 }, { x: this.X(-HW), z: CZ, nx: -1, nz: 0, dist: 32 });
    this.room.group.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh && !this.kitMat && m.name.startsWith('interior-Arcade')) this.kitMat = m.material as THREE.MeshStandardMaterial;
    });
    // Interior PropKit desk by the token machine (1 of at most 6).
    props.add(r.group, 'desk', { x: this.X(-8.3), z: this.Z(4.9), rotY: Math.PI / 2, text: 'TOKENS' });
    const ex = new DressKit(256);
    ex.box(CX, FY + H, CZ, W + 0.3, 0.12, D + 0.3, 0x1a1230);
    for (const s of [-1, 1]) { ex.box(this.X(s * (HW + 0.05)), FY + H + 0.12, CZ, 0.2, 0.5, D + 0.3, 0xff5ad8, 0, 1.5, 4); ex.box(CX, FY + H + 0.12, this.Z(s * (HD + 0.05)), W + 0.3, 0.5, 0.2, 0x7fe8ff, 0, 1.5, 4); }
    // Glass-and-steel west front: mullions + beam over the wall, glass panes in
    // the gaps, one lit forecourt slab, and the exterior token machine.
    ex.box(109.4, 0, CZ, 5.2, 0.14, 9.5, 0x2a2438, 0, 0, 4);
    ex.box(this.X(-HW) - 0.05, FY + 3.2, CZ, 0.16, 0.35, 13.2, 0x8a93a0);
    for (const dz of [-6.3, -3.8, -1.3, 1.3, 3.8, 6.3]) ex.box(this.X(-HW) - 0.05, FY, this.Z(dz), 0.18, H, 0.18, 0x8a93a0);
    ex.box(111.15, 0, this.Z(-3.2), 1.1, 1.9, 0.9, 0xffd23f, 0, 0, 4);
    ex.box(111.15, 1.15, this.Z(-3.2), 1.3, 0.3, 1.0, 0x14161c, 0, 1.0, 4);
    ex.lump(111.15, 1.4, this.Z(-3.2), 0.14, 0.14, 0.14, 0xffd23f, 0, 1.6);
    r.solid(111.15, 0, this.Z(-3.2), 0.6, 0.95, 0.45);
    roomShell(r, ex, 0x8a7a92, false, 1);
    ex.flush(r.ext, 'arcade-shell', sharedDressMaterial(), 420, true);
    pane(r.ext, this.X(-HW) - 0.1, FY, this.Z(-3.8), 0.06, 2.6, 4.6, 'arcade-front-glass-n');
    pane(r.ext, this.X(-HW) - 0.1, FY, this.Z(3.8), 0.06, 2.6, 4.6, 'arcade-front-glass-s');
    // Door lamp on the shared bright material, above the west door.
    const doorLamp = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.18, 1.6), this.brightMat);
    doorLamp.position.set(this.X(-HW) - 0.12, FY + 2.75, CZ); doorLamp.name = 'door-lamp'; doorLamp.castShadow = false; r.ext.add(doorLamp);
    // Neon canopy over the west forecourt, with lamps on the rival material.
    const canopy = new THREE.Mesh(new THREE.BoxGeometry(4.4, 0.14, 11.6), mats.std({ color: 0x241a3a, roughness: 0.6 }));
    canopy.position.set(110.2, FY + 3.45, CZ); canopy.name = 'arcade-canopy'; canopy.castShadow = false; r.ext.add(canopy);
    for (const dz of [-4.4, 0, 4.4]) {
      const lamp = new THREE.Mesh(new THREE.BoxGeometry(3.6, 0.1, 0.55), this.brightMat);
      lamp.position.set(110.2, FY + 3.36, CZ + dz); lamp.name = 'arcade-canopy-lamp'; lamp.castShadow = false; r.ext.add(lamp);
    }
    // Forecourt dressing (5 PropKit props total with the interior desk):
    // lamp, floodlight, lettered sign, cones - all west of the glass front.
    props.add(r.ext, 'lamp', { x: 109.8, z: this.Z(-4.7), color: 0xffb347 });
    props.add(r.ext, 'floodlight', { x: 109.8, z: this.Z(4.7), rotY: -Math.PI / 2, color: 0xffb347 });
    props.add(r.ext, 'sign', { x: 109.6, z: CZ, rotY: -Math.PI / 2, text: 'PIXEL\nARCADE', color: 0xffb347 });
    props.add(r.ext, 'cones', { x: 110.5, z: this.Z(-5.6), rotY: -Math.PI / 2, color: 0xffb347 });
    // Token Cascade cabinet (north face, facing -z toward the show spot):
    // stone body, green trim, glass front, gold peg chain. Four shared
    // materials only (stone / green / gold / glass); the lamp and the
    // falling token reuse brightMat, the room's one unique emissive.
    const cz = RoomArcade.CASCADE_Z, stone = mats.look('stone'), green = mats.std({ color: 0x1f7a3a, roughness: 0.5 }), gold = mats.look('gold'), glass = mats.look('glass');
    const cabBody = (w: number, h: number, d: number, x: number, y: number, z: number, m: THREE.Material) => {
      const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), m);
      mesh.position.set(x, y, z); mesh.castShadow = false; mesh.receiveShadow = true; r.ext.add(mesh); return mesh;
    };
    cabBody(3.2, 2.4, 1.2, CX, 1.2, cz, stone);
    cabBody(3.4, 0.18, 1.35, CX, 2.48, cz, green);
    cabBody(3.4, 0.14, 1.35, CX, 0.07, cz, green);
    const glassFront = new THREE.Mesh(new THREE.BoxGeometry(2.6, 1.7, 0.06), glass);
    glassFront.position.set(CX, 1.45, cz - 0.62); glassFront.castShadow = false; glassFront.name = 'cascade-glass'; r.ext.add(glassFront);
    cabBody(2.4, 0.12, 0.9, CX, 0.55, cz - 0.1, green); // prize shelf inside
    for (let i = 0; i < 3; i++) cabBody(0.3, 0.3, 0.3, CX - 0.7 + i * 0.7, 0.76, cz - 0.1, gold);
    const lamp = new THREE.Mesh(new THREE.BoxGeometry(0.7, 0.12, 0.2), this.brightMat);
    lamp.position.set(CX, 2.62, cz - 0.55); lamp.name = 'cascade-lamp'; lamp.castShadow = false; r.ext.add(lamp);
    this.chainPivot = new THREE.Group(); this.chainPivot.position.set(CX, 2.15, cz - 0.15); this.chainPivot.name = 'cascade-chain'; r.ext.add(this.chainPivot);
    const pegGeo = new THREE.SphereGeometry(0.09, 8, 6);
    for (let row = 0; row < 3; row++) for (let col = 0; col < 4; col++) {
      const peg = new THREE.Mesh(pegGeo, gold);
      peg.position.set(-0.9 + col * 0.6 + (row % 2 ? 0.3 : 0), -0.3 - row * 0.32, 0); peg.castShadow = false;
      this.chainPivot.add(peg);
    }
    this.fallToken = new THREE.Mesh(new THREE.CylinderGeometry(0.14, 0.14, 0.05, 12), this.brightMat);
    this.fallToken.position.set(CX, 2.1, cz - 0.3); this.fallToken.visible = false; this.fallToken.name = 'cascade-token'; r.ext.add(this.fallToken);
    r.solid(CX, 0, cz, 1.6, 1.2, 0.6);
    props.add(r.ext, 'neon', { x: CX, y: 3.15, z: cz - 0.7, rotY: Math.PI, text: 'ARCADE', color: 0xffd23f });
    r.impostor(glowPanel(this.X(-HW) - 0.1, FY + 1.4, CZ, 0.1, 2.6, 6, 0xff8ad8, 'arcade-impostor'));
    // One parked real car in the east kerb bay of the x = 82 street.
    try {
      this.car = this.game.spawnVehicle('sedan', new THREE.Vector3(88.5, 0.9, CZ), 0, 0xffb347);
      this.car.input.handbrake = true;
    } catch { this.car = null; }
  }

  private person(x: number, z: number, yaw: number, kind: Person['kind'], from?: [number, number], to?: [number, number]) {
    const female = this.people.length % 2 === 1;
    const m = new CharacterModel(female ? MODELS.woman : MODELS.man);
    m.applyLook(randomLook('casual', female, () => 0.21 + this.people.length * 0.13));
    m.object.position.set(x, FY, z);
    m.object.rotation.y = yaw;
    m.object.visible = false;
    this.room.group.add(m.object);
    m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
    this.people.push({ model: m, phase: this.people.length * 1.31, kind, from, to, t: Math.random(), speed: 0.8 + this.people.length * 0.07 });
  }

  private buildPeople() {
    this.person(this.X(9.6), this.Z(-3.4), Math.PI, 'attendant');
    for (let i = 0; i < 4; i++) { const c = this.cabs[i * 3]; this.person(c.x, c.z + c.facing * 1.35, c.facing > 0 ? 0 : Math.PI, 'stand'); }
    this.person(this.X(-6), this.Z(-4.5), 0.4, 'walk', [-6, -4.5], [6, 4.5]);
    this.person(this.X(3), this.Z(4.8), -0.5, 'walk', [3, 4.8], [-7, -4.6]);
  }

  private tickRoom(t: number, dt: number) {
    const open = this.open();
    for (const p of this.people) {
      p.model.object.visible = open;
      if (!open) continue;
      p.model.update(dt);
      if (p.kind === 'stand') p.model.object.rotation.y = (p.model.object.rotation.y > 1.5 ? Math.PI : 0) + Math.sin(t * 1.7 + p.phase) * 0.16;
      else if (p.kind === 'walk' && p.from && p.to) {
        p.t = (p.t ?? 0) + dt * (p.speed ?? 1) * 0.05;
        if (p.t! > 1) { p.t = 0; const f = p.from; p.from = p.to; p.to = f; }
        const x = p.from[0] + (p.to[0] - p.from[0]) * p.t!, z = p.from[1] + (p.to[1] - p.from[1]) * p.t!;
        p.model.object.position.set(this.X(x), FY, this.Z(z));
        p.model.object.rotation.y = Math.atan2(p.to[0] - p.from[0], p.to[1] - p.from[1]);
      }
    }
  }

  private drawBoard() {
    const g = this.scoreCtx;
    g.fillStyle = '#14081f'; g.fillRect(0, 0, 512, 128);
    g.fillStyle = '#ff8ad8'; g.font = 'bold 28px Rajdhani, sans-serif'; g.textAlign = 'left'; g.textBaseline = 'middle';
    g.fillText('HIGH SCORES', 18, 30);
    g.fillStyle = '#ffffff'; g.font = 'bold 22px Rajdhani, sans-serif';
    g.fillText(`BEST ${this.highScore} HITS  -  PLAYS ${this.plays}  -  TOKENS ${this.tokens}  -  PLUSH ${this.plushes}`, 18, 72);
    g.fillText(this.phase === 'aim' || this.phase === 'charge' ? `${KINDS[this.cab].name}  HIT ${this.hits}/3` : 'OPEN 10:00 - 02:00', 18, 104);
    this.scoreTex.needsUpdate = true;
  }

  private startChase() {
    if (this.chase) return;
    if (!this.open()) { this.toast('ARCADE CLOSED', 'Open 10:00-02:00'); return; }
    if (!charge(this.game, PAY.petty, 'token chase entry')) { this.toast('NEED ' + PAY.petty + ' DOLLARS', 'The token chase costs extra'); return; }
    this.chase = true; this.chaseT = 120; this.clean = 0; this.dirty = 0;
    for (const p of this.pads) { p.taken = false; p.h.setVisible(true); }
    this.rivalX = this.X(-9); this.rivalZ = this.Z(-4); this.rivalBreath = 1; this.rivalJukeT = 0;
    this.game.bus.emit('mission', { kind: 'start', id: 'arcade-token-chase', text: 'Take 6 tokens out of the rival light' });
    this.toast('TOKEN CHASE', `6 clean tokens, 120 s - outrun the rival light`);
  }

  private takeToken(i: number) {
    if (!this.chase || this.disposed) return;
    const p = this.pads[i]; if (!p || p.taken) return;
    const under = Math.hypot(this.game.player.position.x - this.rivalX, this.game.player.position.z - this.rivalZ) < 2.5;
    if (under) {
      this.dirty++; this.chaseT = Math.max(0, this.chaseT - 10);
      this.toast('UNDER THE LIGHT!', '-10 seconds - the ring stays, wait for it to move on');
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5 });
      if (this.chaseT <= 0) this.endChase(false);
      return;
    }
    p.taken = true; p.h.setVisible(false); this.clean++; this.tokens += 1; this.plays++;
    this.toast('TOKEN!', `${this.clean}/6 clean - the rival light is elsewhere`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5, position: new THREE.Vector3(p.x, 1, p.z) });
    this.drawBoard();
    if (this.clean >= 6) this.endChase(true);
  }

  private endChase(win: boolean, silent = false) {
    if (!this.chase) return;
    this.chase = false; this.setHud('');
    for (const p of this.pads) p.h.setVisible(false);
    this.game.bus.emit('mission', { kind: win ? 'pass' : 'fail', id: 'arcade-token-chase' });
    if (win) {
      pay(this.game, PAY.job, 'token chase');
      this.highScore = Math.max(this.highScore, this.clean * 100 + PAY.job);
      if (!silent) this.toast('TOKEN CHASE BANKED', `+${PAY.job} dollars - 6 clean tokens`);
      this.drawBoard();
    } else if (!silent) {
      this.toast('TOKEN CHASE OVER', `${this.clean}/6 clean - the rival light dims`);
    }
  }

  private startCascade() {
    if (this.cascade) return;
    if (!this.open()) { this.toast('ARCADE CLOSED', 'Open 10:00-02:00'); return; }
    if (!charge(this.game, PAY.petty, 'token cascade entry')) { this.toast('NEED ' + PAY.petty + ' DOLLARS', 'The cascade costs extra'); return; }
    this.cascade = true; this.cascadeT = 120; this.cascades = 0;
    this.game.bus.emit('mission', { kind: 'start', id: 'arcade-token-cascade', text: 'Drop 6 tokens while the chain leans' });
    this.toast('TOKEN CASCADE', '6 leaning drops, 120 s - dead drops cost 10 s');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/drop_002.ogg', { volume: 0.5, position: new THREE.Vector3(RoomArcade.CASCADE_X, 1, RoomArcade.CASCADE_Z) });
  }

  private dropCascade() {
    if (!this.cascade || this.disposed) return;
    if (Math.abs(this.lean) > 0.55) {
      this.cascades++; this.tokens += 1; this.fallT = 0.45;
      this.fallToken.visible = true;
      this.game.shake += 0.01;
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5, position: new THREE.Vector3(RoomArcade.CASCADE_X, 1, RoomArcade.CASCADE_Z) });
      if (this.cascades >= 6) this.endCascade(true);
      else this.toast('CASCADE!', `${this.cascades}/6 - chain knocked the next peg`);
    } else {
      this.cascadeT = Math.max(0, this.cascadeT - 10);
      this.game.shake += 0.03;
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5 });
      this.toast('DEAD CHAIN!', '-10 seconds - drop only while the chain leans');
      if (this.cascadeT <= 0) this.endCascade(false);
    }
  }

  private endCascade(win: boolean) {
    if (!this.cascade) return;
    this.cascade = false; this.fallToken.visible = false; this.setHud('');
    this.game.bus.emit('mission', { kind: win ? 'pass' : 'fail', id: 'arcade-token-cascade' });
    if (win) {
      this.pay(PAY.job, 'token cascade');
      this.highScore = Math.max(this.highScore, this.cascades * 100 + PAY.job);
      this.toast('CASCADE BANKED', `+${PAY.job} dollars - 6 leaning drops`);
      this.drawBoard();
    } else this.toast('CASCADE OVER', `${this.cascades}/6 cascades - the chain settles`);
  }

  // G5: the rival light hunts the player (chase) or patrols the rows (idle).
  private stepRival(dt: number) {
    const p = this.game.player.position;
    this.rivalJukeT -= dt;
    if (this.chase) {
      const dx = p.x - this.rivalX, dz = p.z - this.rivalZ, dist = Math.hypot(dx, dz);
      const chased = dist < 20 && Math.abs(p.x - CX) < HW && Math.abs(p.z - CZ) < HD;
      this.rivalBreath = Math.max(0, Math.min(1, this.rivalBreath + (chased ? -0.07 : 0.25) * dt));
      if (chased && dist > 0.01) {
        let want = Math.atan2(dx, dz);
        const ox = this.rivalX - CX, oz = this.rivalZ - CZ;
        if (ox * ox + oz * oz > 100) want = Math.atan2(-ox, -oz);
        if (dist < 4.5 && this.rivalJukeT <= 0) { this.rivalJukeT = 2.2; this.rivalDir += Math.random() < 0.5 ? 1.4 : -1.4; }
        const off = want - this.rivalDir;
        this.rivalDir += Math.atan2(Math.sin(off), Math.cos(off)) * Math.min(1, dt * 3);
      }
      const speed = chased ? 3.1 + this.rivalBreath * 2.4 : 0;
      this.rivalX += Math.sin(this.rivalDir) * speed * dt;
      this.rivalZ += Math.cos(this.rivalDir) * speed * dt;
    } else {
      const targets: [number, number][] = [[-9, -3.5], [9, -3.5], [9, 3.5], [-9, 3.5]];
      const t = targets[this.patrol % targets.length];
      const dx = this.X(t[0]) - this.rivalX, dz = this.Z(t[1]) - this.rivalZ;
      const d = Math.hypot(dx, dz);
      if (d < 1) this.patrol++;
      else { this.rivalX += dx / d * 1.6 * dt; this.rivalZ += dz / d * 1.6 * dt; }
    }
    this.rivalX = Math.max(this.X(-HW + 1), Math.min(this.X(HW - 1), this.rivalX));
    this.rivalZ = Math.max(this.Z(-HD + 1), Math.min(this.Z(HD - 1), this.rivalZ));
    this.placeRival();
  }

  private startCabinet(i: number) {
    if (this.game.player.cash < CAB_COST) { this.toast('NEED 5 DOLLARS', 'The attendant shakes a token'); return; }
    this.pay(-CAB_COST, 'arcade token'); this.tokens += 1; this.plays++;
    this.cab = i; this.phase = 'aim'; this.aim = 0; this.power = 0; this.hits = 0; this.timeLeft = 20;
    this.target = (Math.random() * 2 - 1);
    this.pTitle.textContent = `PIXEL & PIXELS - ${KINDS[this.cab].name}`;
    this.panel.style.display = 'block';
    this.toast(`${KINDS[this.cab].name} START`, 'A/D aim, hold E to charge, release to fire');
    this.drawBoard();
  }

  private endCabinet(win: boolean) {
    this.phase = 'idle'; this.panel.style.display = 'none';
    if (win) {
      const pay = 10 + Math.floor(Math.random() * 21);
      this.pay(pay, 'arcade win');
      this.highScore = Math.max(this.highScore, this.hits * 100 + pay);
      this.toast('3 HITS!', `+${pay} dollars - high score ${this.highScore}`);
    } else {
      this.toast('GAME OVER', `Hit ${this.hits}/3 - the cabinet keeps your token`);
    }
    this.drawBoard();
  }

  private fire() {
    const goodAim = Math.abs(this.aim - this.target) < 0.18;
    const goodPower = this.power > 0.55 && this.power < 0.92;
    if (goodAim && goodPower) {
      this.hits++; this.tokens += 2;
      this.toast('HIT!', `${this.hits}/3 - +2 tokens`);
      if (this.hits >= 3) { this.endCabinet(true); return; }
    } else this.toast('MISS', goodAim ? 'Power out of the green zone' : 'Aim off the target');
    this.phase = 'aim'; this.power = 0; this.target = (Math.random() * 2 - 1);
  }

  private startClaw() {
    if (this.game.player.cash < CLAW_COST) { this.toast('NEED 10 DOLLARS', 'Three throws, one plush'); return; }
    this.pay(-CLAW_COST, 'claw machine'); this.clawThrows = 3; this.phase = 'claw'; this.clawNeedle = 0; this.clawDir = 1;
    this.pTitle.textContent = 'CLAW MACHINE'; this.panel.style.display = 'block';
    this.toast('CLAW READY', 'Press E to stop the needle in the green');
  }

  private updateClaw(dt: number) {
    this.clawNeedle += this.clawDir * dt * 1.1;
    if (this.clawNeedle > 1) { this.clawNeedle = 1; this.clawDir = -1; }
    if (this.clawNeedle < 0) { this.clawNeedle = 0; this.clawDir = 1; }
    this.clawArm.position.y = FY + 2.1 - this.clawNeedle * 0.7;
    this.pBody.textContent = `Throw ${3 - this.clawThrows + 1} of 3 - needle ${Math.round(this.clawNeedle * 100)}% - green is 45-65`;
    this.pFill.style.width = `${this.clawNeedle * 100}%`;
    this.pFill.style.background = this.clawNeedle > 0.45 && this.clawNeedle < 0.65 ? '#39d0ff' : 'linear-gradient(90deg,#1f7a8a,#ffd23f,#c0283a)';
    if (this.game.input.pressed('KeyE')) {
      this.clawThrows--;
      if (this.clawNeedle > 0.45 && this.clawNeedle < 0.65) {
        this.plushes++; this.tokens += 5; this.phase = 'idle'; this.panel.style.display = 'none';
        this.clawArm.position.y = FY + 2.1;
        this.toast('PLUSH WON!', '+5 tokens - the prize counter is calling');
      } else if (this.clawThrows <= 0) {
        this.phase = 'idle'; this.panel.style.display = 'none'; this.clawArm.position.y = FY + 2.1;
        this.toast('NO LUCK', 'The claw drops the plush - try again');
      } else this.toast('MISSED', `${this.clawThrows} throws left`);
    }
  }

  private updateCabinet(dt: number) {
    this.timeLeft -= dt;
    if (this.phase === 'aim') {
      if (this.game.input.down('KeyA')) this.aim = Math.max(-1, this.aim - dt * 1.6);
      if (this.game.input.down('KeyD')) this.aim = Math.min(1, this.aim + dt * 1.6);
      this.pBody.textContent = `Aim ${Math.round(this.aim * 50 + 50)} - target ${Math.round(this.target * 50 + 50)} - hold E to charge - ${Math.ceil(this.timeLeft)}s`;
      this.pFill.style.width = `${(Math.max(0, this.timeLeft) / 20) * 100}%`;
      if (this.game.input.pressed('KeyE')) { this.phase = 'charge'; this.power = 0; }
    } else {
      this.power += dt * 1.4; if (this.power > 1) { this.power = 1; this.fire(); }
      this.pBody.textContent = `Power ${Math.round(this.power * 100)}% - release E in the green (55-92%) - hits ${this.hits}/3`;
      this.pFill.style.width = `${this.power * 100}%`;
      if (this.wasE && !this.game.input.down('KeyE')) this.fire();
    }
    this.wasE = this.game.input.down('KeyE');
    if (this.timeLeft <= 0 && this.phase !== 'idle') this.endCabinet(false);
  }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    if ((cam.x - CX) ** 2 + (cam.z - CZ) ** 2 > 600 * 600) { if (this.chase) this.endChase(false); if (this.cascade) this.endCascade(false); this.setHud(''); return; }
    const p = this.game.player.position;
    this.visible = this.room.group.visible;
    // One moving thing: the rival light (floor pool + canopy, claw and door
    // lamps on one unique emissive material) patrols, or hunts during a chase.
    this.stepRival(Math.min(dt, 0.05));
    this.brightMat.emissiveIntensity = 1.5 + Math.sin(this.game.time * 6) * 0.6 + (this.chase ? 0.7 : 0);
    // The peg chain always sways (rest state too); the lean is the timing window.
    this.lean = Math.sin(this.game.time * 1.1);
    if (this.chainPivot) this.chainPivot.rotation.z = this.lean * 0.32;
    if (this.fallT > 0) {
      this.fallT -= Math.min(dt, 0.05);
      if (this.fallToken) { this.fallToken.position.y = 2.1 - (0.45 - this.fallT) * 3.6; this.fallToken.position.x = RoomArcade.CASCADE_X + this.lean * 0.5; }
      if (this.fallT <= 0 && this.fallToken) this.fallToken.visible = false;
    }
    if (Math.hypot(p.x - CX, p.z - CZ) < 150) this.game.frameBlips.push({ x: CX, z: CZ, color: '#ffb347' });
    const dim = !this.open();
    if (dim !== (this as any)._dim) { (this as any)._dim = dim; if (this.kitMat) this.kitMat.color.setScalar(dim ? 0.3 : 1); }
    if (this.chase) {
      this.chaseT -= Math.min(dt, 0.05);
      if (this.chaseT <= 0) { this.endChase(false); }
      else this.setHud(`TOKEN CHASE ${this.clean}/6 - ${Math.ceil(this.chaseT)}s - outrun the rival light`);
    }
    if (this.cascade) {
      this.cascadeT -= Math.min(dt, 0.05);
      if (this.cascadeT <= 0) this.endCascade(false);
      else if (!this.chase) this.setHud(`CASCADE ${this.cascades}/6 - ${Math.ceil(this.cascadeT)}s - ${Math.abs(this.lean) > 0.55 ? (this.lean > 0 ? 'LEANING RIGHT - HOLD' : 'LEANING LEFT - HOLD') : 'CHAIN DEAD - WAIT'}`);
    }
    if (!this.game.dead && !this.game.player.vehicle && this.open()) {
      const inter = (this.game as any).interact;
      if (inter && typeof inter.offer === 'function') {
        // Exterior token machine: the one offer that starts a Token Chase.
        if (!this.chase && this.dist(111.15, this.Z(-3.2)) < 4) {
          inter.offer({ id: 'arcade-token-chase-start', x: 111.15, y: 1, z: this.Z(-3.2), r: 4, priority: 3,
            label: `TOKEN CHASE - ${PAY.petty} dollars - 6 clean tokens pays ${PAY.job}`, act: () => this.startChase() });
        }
        // Token Cascade cabinet (north face): start for PAY.petty, then hold
        // 1 s to drop - act() re-checks the lean at the moment of the drop.
        if (!this.cascade && !this.chase && this.dist(RoomArcade.CASCADE_X, RoomArcade.CASCADE_Z) < 3.5) {
          inter.offer({ id: 'arcade-cascade-start', x: RoomArcade.CASCADE_X, y: 1, z: RoomArcade.CASCADE_Z, r: 3.5, priority: 3,
            label: `TOKEN CASCADE - ${PAY.petty} dollars - 6 leaning drops pay ${PAY.job}`, act: () => this.startCascade() });
        }
        if (this.cascade && this.dist(RoomArcade.CASCADE_X, RoomArcade.CASCADE_Z) < 3.5) {
          const leaning = Math.abs(this.lean) > 0.55;
          inter.offer({ id: 'arcade-cascade-drop', x: RoomArcade.CASCADE_X, y: 1, z: RoomArcade.CASCADE_Z, r: 3.5, priority: 5, hold: 1,
            label: leaning ? `DROP TOKEN ${this.cascades + 1}/6 - chain leaning, hold to work` : `DROP TOKEN - chain dead, hold risks -10 s`, act: () => this.dropCascade() });
        }
        // Token takes are tap offers; taking under the rival light costs 10 s.
        if (this.chase) {
          for (let i = 0; i < this.pads.length; i++) {
            const pad = this.pads[i];
            if (pad.taken || this.dist(pad.x, pad.z) >= 2.6) continue;
            const under = Math.hypot(p.x - this.rivalX, p.z - this.rivalZ) < 2.5;
            inter.offer({ id: 'arcade-token-' + i, x: pad.x, y: 1, z: pad.z, r: 2.6, priority: 4,
              label: under ? 'TOKEN - UNDER THE RIVAL LIGHT, -10 s' : `TAKE TOKEN ${this.clean + 1}/6 - light is elsewhere`, act: () => this.takeToken(i) });
          }
        }
      }
    }
    if (this.phase === 'claw') { if (this.game.player.vehicle || Math.hypot(p.x - CX, p.z - CZ) > 300) { this.phase = 'idle'; this.panel.style.display = 'none'; } else this.updateClaw(dt); this.hint.style.opacity = '0'; return; }
    if (this.phase === 'aim' || this.phase === 'charge') {
      const c = this.cabs[this.cab];
      if (this.game.player.vehicle || Math.hypot(p.x - c.x, p.z - c.z) > 4.5 || !this.open()) { this.phase = 'idle'; this.panel.style.display = 'none'; this.hint.style.opacity = '0'; return; }
      this.updateCabinet(dt); this.hint.style.opacity = '0'; return;
    }
    if (Math.hypot(p.x - CX, p.z - CZ) > 300 || this.game.player.vehicle) { this.hint.style.opacity = '0'; return; }
    if (!this.open()) {
      this.hint.textContent = 'PIXEL & PIXELS - CLOSED (10:00-02:00)';
      this.hint.style.opacity = Math.hypot(p.x - CX, p.z - CZ) < 60 ? '1' : '0';
      return;
    }
    let nearCab = -1;
    for (let i = 0; i < this.cabs.length; i++) if (this.dist(this.cabs[i].x, this.cabs[i].z + this.cabs[i].facing * 1.3) < 2.4) { nearCab = i; break; }
    const nearClaw = this.dist(this.X(9.6), this.Z(-1.8)) < 2.6;
    const nearTok = this.dist(this.X(-9.6), this.Z(3.6)) < 2.4;
    const nearPrize = this.dist(this.X(9.6), this.Z(-3.4)) < 2.8;
    this.hint.textContent = this.chase ? '' : nearCab >= 0 ? `E - Play ${KINDS[this.cabs[nearCab].kind].name} - ${CAB_COST} dollars` :
      nearClaw ? `E - Claw machine - ${CLAW_COST} dollars, 3 throws` :
      nearTok ? `E - Token machine - ${TOKEN_COST} dollars for ${TOKEN_GIVE} tokens` :
      nearPrize ? `E - Prize counter - trade ${TRADE_TOKENS} tokens for ${TRADE_PAY} dollars` : '';
    this.hint.style.opacity = this.hint.textContent ? '1' : '0';
    if (!this.game.input.pressed('KeyE')) return;
    if (nearCab >= 0 && !this.chase) this.startCabinet(nearCab);
    else if (nearClaw) this.startClaw();
    else if (nearTok) {
      if (this.game.player.cash < TOKEN_COST) this.toast('NEED 5 DOLLARS', 'Tokens cost 5 dollars');
      else { this.pay(-TOKEN_COST, 'token machine'); this.tokens += TOKEN_GIVE; this.toast('TOKENS!', `+${TOKEN_GIVE} tokens - balance ${this.tokens}`); this.drawBoard(); }
    } else if (nearPrize) {
      if (this.tokens < TRADE_TOKENS) this.toast('NOT ENOUGH TOKENS', `You have ${this.tokens}/${TRADE_TOKENS}`);
      else { this.tokens -= TRADE_TOKENS; this.pay(TRADE_PAY, 'prize counter'); this.toast('TRADE!', `+${TRADE_PAY} dollars - tokens left ${this.tokens}`); this.drawBoard(); }
    }
  }

  dispose() {
    if (this.disposed) return; this.disposed = true;
    this.chase = false; this.cascade = false; this.setHud('');
    for (const p of this.pads) { try { p.h.remove(); } catch { /* already gone */ } }
    this.pads.length = 0;
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) { try { this.game.removeVehicle(this.car); } catch { /* gone */ } }
    this.car = null;
    this.hint?.remove(); this.panel?.remove(); this.hud?.remove(); this.hud = null;
    try { this.ring?.remove(); } catch { /* already gone */ }
    this.brightMat.dispose(); this.scoreTex.dispose();
    try { dropInteriors((r) => r.id === 'arcade'); } catch { /* no registry */ }
    if (this.room) for (const c of this.room.bodies) { try { this.game.world.removeCollider(c, false); } catch { /* gone */ } }
    this.game.gfx.scene.remove(this.root);
    delete (this.game as any).arcade;
  }
}

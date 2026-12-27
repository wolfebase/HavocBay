/**
 * S76 — The Drop Zone: a 26 x 14 m walk-in paintball + laser-tag arena at block centre (-369, -123),
 * north door at (-369, -131) facing -z. Built on the Room / INTERIORS pattern (id 'paintball'), so
 * InteriorLife opens the door and portal-culls it. West half: turf, 6 instanced inflatable bunkers,
 * netting and a hopper rack. East half: dark neon-grid laser-tag floor, 4 glowing sentry posts.
 * Real play: E at the shop counter for a 20 dollar 3-minute round — A picks red (paintball), D picks
 * blue (laser-tag) — then fight 5 AI opponents in the chosen arena: hold E to fire (3 hits eliminate,
 * respawn after 4 s at your bench), A/D strafe as usual, first team to 5 eliminations wins
 * (150-350 dollars, a loss pays 50). E at the gun rack rents a marker for 5 dollars (+10 HP).
 * Open 10:00-23:00. debug() for the on-air test.
 */
import * as THREE from 'three';
import { mats } from '../render/Mats';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { Room, doorMaterial, glowPanel } from './Interiors';
import { DressKit, sharedDressMaterial } from './DressKit';
import { roomShell } from './RoomShell';
import { canvasTex } from './Materials';

const CX = -369, CZ = -123;
const W = 26, D = 14, FY = 0.18, H = 4.2, HW = W / 2, HD = D / 2;
const TURF = 0x2e6b34, TURF2 = 0x2a6030, DARK = 0x14151c, PANEL = 0x23242e;
const RED = 0xd93a3a, BLUE = 0x3a7ad9, GOLD = 0xd9a83a, CREAM = 0xf2ead8, STEEL = 0x8a9096, CYAN = 0x35e0e8, PINK = 0xff4fd8;
const ROUND_COST = 20, ROUND_SECS = 180, WIN_TARGET = 5, RENT_COST = 5;
const BUNKERS: [number, number][] = [[-10, -4], [-6, 2], [-9, 3.5], [-4, -4.5], [-11, 0.5], [-6.5, -1]];
const SENTRY: [number, number][] = [[4, -4], [8, 3], [11, -3], [5, 4.5]];

interface Figure { x: number; z: number; yaw: number; team: 'red' | 'blue' | 'ref'; hp: number; alive: boolean; respawnT: number; shootT: number; wpT: number; wx: number; wz: number; phase: number; hitT: number; ambient: boolean; }

export class RoomPaintball implements System {
  private room!: Room;
  private hint: HTMLDivElement;
  private panel: HTMLDivElement;
  private pTitle: HTMLDivElement;
  private pBody: HTMLDivElement;
  private pFill: HTMLDivElement;
  private signMat!: THREE.MeshStandardMaterial;
  private kitMat: THREE.MeshStandardMaterial | null = null;
  private figures: Figure[] = [];
  private figMesh!: THREE.InstancedMesh;
  private tracer!: THREE.Line;
  private tracerT = 0;
  private scoreCanvas = document.createElement('canvas');
  private scoreCtx: CanvasRenderingContext2D;
  private scoreTex: THREE.CanvasTexture;
  private state: 'idle' | 'pick' | 'fight' = 'idle';
  private team: 'red' | 'blue' = 'red';
  private timeLeft = 0;
  private myScore = 0; private oppScore = 0;
  private vest = 3;
  private fireCd = 0; private rentCd = 0; private invuln = 0;
  private visible = false;
  private dummy = new THREE.Object3D();
  private counterPos = { x: CX - 9, z: CZ - 5.4 };
  private rackPos = { x: CX + 9, z: CZ - 5.4 };

  constructor(private game: Game) {
    (game as any).paintball = this;
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffe9a8;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    this.panel = document.createElement('div');
    this.panel.style.cssText = 'position:fixed;left:50%;bottom:132px;transform:translateX(-50%);width:480px;background:rgba(14,8,10,.92);border:1px solid #d93a3a;border-radius:10px;padding:12px 16px;color:#ffe9a8;font-family:Rajdhani,sans-serif;z-index:35;display:none;box-shadow:0 0 26px rgba(217,58,58,.35)';
    this.pTitle = document.createElement('div');
    this.pTitle.style.cssText = 'font-size:22px;font-weight:800;letter-spacing:2px;color:#ffd23f;text-align:center';
    this.pBody = document.createElement('div');
    this.pBody.style.cssText = 'font-size:16px;text-align:center;margin-top:4px;min-height:22px';
    const bar = document.createElement('div');
    bar.style.cssText = 'position:relative;height:12px;margin-top:10px;background:#2a1212;border:1px solid #d93a3a;border-radius:6px;overflow:hidden';
    this.pFill = document.createElement('div');
    this.pFill.style.cssText = 'height:100%;width:0%;background:linear-gradient(90deg,#d93a3a,#ffd23f,#3a7ad9)';
    bar.append(this.pFill);
    this.panel.append(this.pTitle, this.pBody, bar);
    (document.getElementById('ui') ?? document.body).appendChild(this.panel);
    this.scoreCanvas.width = 512; this.scoreCanvas.height = 128;
    this.scoreCtx = this.scoreCanvas.getContext('2d')!;
    this.scoreTex = new THREE.CanvasTexture(this.scoreCanvas);
    this.scoreTex.colorSpace = THREE.SRGBColorSpace;
    this.build();
    this.resetAmbient();
    this.drawScoreboard();
  }

  debug() {
    return { active: this.open(), visible: this.visible, players: this.figures.length,
      round: this.state, team: this.team, myScore: this.myScore, oppScore: this.oppScore, vest: this.vest,
      timeLeft: +this.timeLeft.toFixed(1), tod: +this.game.gfx.timeOfDay.toFixed(2) };
  }

  private X(u: number) { return CX + u; }
  private Z(v: number) { return CZ + v; }
  private open() { const h = this.game.gfx.timeOfDay; return h >= 10 && h < 23; }
  private dist(x: number, z: number) { const p = this.game.player.position; return Math.hypot(p.x - x, p.z - z); }

  private build() {
    const root = new THREE.Group(); root.name = 'paintball-root'; this.game.gfx.scene.add(root);
    const r = new Room('Drop Zone', this.game.world, root, 0xffd9a0);
    this.room = r;
    const k = r.kit;
    // floor: turf west (paintball), dark neon-grid east (laser-tag)
    for (let i = 0; i < 26; i++) for (let j = 0; j < 14; j++) {
      const u = -HW + 0.5 + i, v = -HD + 0.5 + j;
      k.box(this.X(u), FY, this.Z(v), 1, 0.02, 1, u < -1.5 ? ((i + j) % 2 ? TURF : TURF2) : ((i + j) % 2 ? DARK : 0x181923), 0, 0, 4);
    }
    for (let u = -12; u <= 12; u += 2) k.box(this.X(u), FY + 0.03, this.Z(-5), 0.06, 0.005, 12, u < -1.5 ? 0x7ac74f : CYAN, 0, 1.2);
    for (let v = -6; v <= 6; v += 2) k.box(this.X(11.5), FY + 0.03, this.Z(v), 12.5, 0.005, 0.06, PINK, 0, 1.2);
    // outer walls (north wall split for the door gap at u -1.1..1.1)
    k.box(this.X(-HW), FY, CZ, 0.15, H, D, 0x2e2a26); r.solid(this.X(-HW), FY, CZ, 0.08, H / 2, HD);
    k.box(this.X(HW), FY, CZ, 0.15, H, D, 0x2e2a26); r.solid(this.X(HW), FY, CZ, 0.08, H / 2, HD);
    k.box(this.X(-7.5), FY, this.Z(-HD), 9.2, H, 0.15, 0x2e2a26); k.box(this.X(7.5), FY, this.Z(-HD), 9.2, H, 0.15, 0x2e2a26);
    k.box(CX, FY + 2.55, this.Z(-HD), 2.4, H - 2.55, 0.15, 0x2e2a26);
    r.solid(this.X(-7.5), FY, this.Z(-HD), 4.6, H / 2, 0.08); r.solid(this.X(7.5), FY, this.Z(-HD), 4.6, H / 2, 0.08);
    r.solid(CX, FY + 2.55, this.Z(-HD), 1.2, (H - 2.55) / 2, 0.08);
    k.box(CX, FY, this.Z(HD), W, H, 0.15, 0x2e2a26); r.solid(CX, FY, this.Z(HD), HW, H / 2, 0.08);
    // divider between arenas, gaps at v -3..-1 and 1..3
    for (const [v0, v1] of [[-7, -3], [-1, 1], [3, 7]] as [number, number][]) {
      k.box(this.X(-1.5), FY, this.Z((v0 + v1) / 2), 0.12, H, v1 - v0, PANEL);
      r.solid(this.X(-1.5), FY, this.Z((v0 + v1) / 2), 0.06, H / 2, (v1 - v0) / 2);
    }
    r.ceiling(CX - HW, CZ - HD, CX + HW, CZ + HD, FY + H, 0xe8e0d0, true);
    for (const u of [-10, -4, 2, 8, 12]) for (const v of [-4.5, 4.5]) r.panel(this.X(u), FY + H, this.Z(v), 1.4, 0.7, 4.2);
    r.pendant(this.X(-7), FY + H, CZ, 0.5, 0x1a3a1c, 4); r.pendant(this.X(7), FY + H, CZ, 0.5, 0x1a1a3a, 4);
    // inflatable bunkers: one InstancedMesh, 6 instances
    const bGeo = mergeGeometries([new THREE.BoxGeometry(2.2, 1.05, 1.4).translate(0, 0.53, 0), new THREE.BoxGeometry(1.9, 0.3, 1.15).translate(0, 1.15, 0)])!;
    const bunkers = new THREE.InstancedMesh(bGeo, mats.std({ roughness: 0.85 }), BUNKERS.length);
    bunkers.name = 'paintball-bunkers'; bunkers.castShadow = false;
    const bCols = [RED, BLUE, GOLD, 0x3a9a4f, CREAM, PINK];
    BUNKERS.forEach(([u, v], i) => {
      this.dummy.position.set(this.X(u), FY, this.Z(v)); this.dummy.rotation.set(0, i % 2 ? 0.35 : -0.25, 0); this.dummy.scale.set(1, 1, 1);
      this.dummy.updateMatrix(); bunkers.setMatrixAt(i, this.dummy.matrix);
      bunkers.setColorAt(i, new THREE.Color(bCols[i]));
      r.solid(this.X(u), FY, this.Z(v), 1.05, 0.5, 0.65);
    });
    r.group.add(bunkers);
    // netting posts along the west half
    for (const u of [-12, -7, -2.5]) for (const v of [-6, 6]) {
      k.prism(this.X(u), FY, this.Z(v), 0.05, 2.6, STEEL, 5); k.box(this.X(u), FY + 2.6, this.Z(v), 0.4, 0.06, 0.4, CYAN, 0, 1.2);
    }
    // hopper rack
    k.box(this.X(-12.2), FY, this.Z(-2), 0.7, 1.1, 2.6, STEEL); k.box(this.X(-12.2), FY + 1.1, this.Z(-2), 0.8, 0.05, 2.7, GOLD, 0, 1.0);
    for (let i = 0; i < 5; i++) k.lump(this.X(-12.2), FY + 1.18, this.Z(-2.8 + i * 0.4), 0.09, 0.14, 0.09, [RED, BLUE, GOLD, CYAN, PINK][i], 0, 1.2);
    r.solid(this.X(-12.2), FY, this.Z(-2), 0.35, 0.55, 1.3);
    // laser sentry posts (east half): glowing heads + bases
    for (const [u, v] of SENTRY) {
      k.prism(this.X(u), FY, this.Z(v), 0.09, 2.2, 0x1c1c24, 6);
      k.lump(this.X(u), FY + 2.2, this.Z(v), 0.22, 0.18, 0.22, PINK, 0, 2.0);
      k.box(this.X(u), FY, this.Z(v), 0.5, 0.15, 0.5, CYAN, 0, 1.4);
      r.solid(this.X(u), FY, this.Z(v), 0.1, 1.1, 0.1);
    }
    // team benches on the south wall
    for (const [u, col] of [[-8, RED], [8, BLUE]] as [number, number][]) {
      k.box(this.X(u), FY, this.Z(5.6), 4.4, 0.45, 0.8, col); k.box(this.X(u), FY + 0.45, this.Z(5.6), 4.4, 0.08, 0.8, WOOD_OR(col));
      r.solid(this.X(u), FY, this.Z(5.6), 2.2, 0.22, 0.4);
    }
    // shop counter (north-west) + gun rack (north-east)
    k.box(this.counterPos.x, FY, this.counterPos.z, 3.4, 1.0, 0.9, 0x8a3a2a);
    k.box(this.counterPos.x, FY + 1.0, this.counterPos.z, 3.6, 0.06, 1.0, GOLD, 0, 1.0);
    for (let i = 0; i < 4; i++) k.lump(this.counterPos.x - 1.2 + i * 0.8, FY + 1.06, this.counterPos.z, 0.11, 0.2, 0.11, [RED, BLUE, GOLD, CYAN][i], 0, 1.2);
    r.solid(this.counterPos.x, FY, this.counterPos.z, 1.7, 0.5, 0.45);
    r.look(this.counterPos.x, FY, this.counterPos.z + 1.3, Math.PI);
    k.box(this.rackPos.x, FY, this.rackPos.z, 3.0, 1.6, 0.5, PANEL);
    for (let i = 0; i < 3; i++) { k.box(this.rackPos.x - 1 + i, FY + 0.8, this.rackPos.z + 0.3, 0.25, 0.7, 0.25, STEEL); k.lump(this.rackPos.x - 1 + i, FY + 1.35, this.rackPos.z + 0.3, 0.07, 0.12, 0.07, i === 1 ? RED : BLUE, 0, 1.0); }
    r.solid(this.rackPos.x, FY, this.rackPos.z, 1.5, 0.8, 0.25);
    r.look(this.rackPos.x, FY, this.rackPos.z + 1.2, Math.PI);
    // scoreboard on the north wall
    const board = new THREE.Mesh(new THREE.PlaneGeometry(6, 1.5), mats.basic({ map: this.scoreTex }));
    board.position.set(CX, FY + 2.7, this.Z(-HD) + 0.1); board.name = 'paintball-scoreboard';
    r.group.add(board);
    // tracer line (one pooled line, reused for every shot)
    const tg = new THREE.BufferGeometry();
    tg.setAttribute('position', new THREE.BufferAttribute(new Float32Array(6), 3));
    this.tracer = new THREE.Line(tg, new THREE.LineBasicMaterial({ color: 0xffd23f, transparent: true, opacity: 0.95 }));
    this.tracer.visible = false; this.tracer.name = 'paintball-tracer';
    r.group.add(this.tracer);
    // figures: one InstancedMesh for referee + 8 ambient players / AI opponents
    const fGeo = mergeGeometries([
      new THREE.BoxGeometry(0.42, 0.75, 0.24).translate(0, 1.02, 0),
      new THREE.SphereGeometry(0.14, 10, 8).translate(0, 1.55, 0),
      new THREE.BoxGeometry(0.36, 0.65, 0.22).translate(0, 0.33, 0),
      new THREE.BoxGeometry(0.1, 0.55, 0.12).translate(-0.28, 1.05, 0),
      new THREE.BoxGeometry(0.1, 0.55, 0.12).translate(0.28, 1.05, 0),
    ])!;
    this.figMesh = new THREE.InstancedMesh(fGeo, mats.std({ roughness: 0.7 }), 9);
    this.figMesh.name = 'paintball-players'; this.figMesh.castShadow = false;
    r.group.add(this.figMesh);
    r.door('swing', CX, FY, this.Z(-HD), 0, -1, 2.2, 2.5, doorMaterial(), RED);
    r.finish(new THREE.Vector3(CX - HW, FY, CZ - HD), new THREE.Vector3(CX + HW, FY + H, CZ + HD),
      { x: this.counterPos.x, y: FY, z: this.counterPos.z + 1.3, yaw: Math.PI }, { x: CX, z: this.Z(-HD), nx: 0, nz: -1, dist: 32 });
    this.room.group.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh && !this.kitMat && m.name.startsWith('interior-Drop')) this.kitMat = m.material as THREE.MeshStandardMaterial;
    });
    const ex = new DressKit(256);
    ex.box(CX, FY + H, CZ, W + 0.3, 0.12, D + 0.3, 0x2a2521);
    for (const s of [-1, 1]) { ex.box(this.X(s * (HW + 0.05)), FY + H + 0.12, CZ, 0.2, 0.5, D + 0.3, RED); ex.box(CX, FY + H + 0.12, this.Z(s * (HD + 0.05)), W + 0.3, 0.5, 0.2, RED); }
    roomShell(r, ex, 0x8a7a92, false, 3);
    ex.flush(r.ext, 'paintball-shell', sharedDressMaterial(), 420, true);
    const signTex = canvasTex(768, 96, (g) => {
      g.fillStyle = '#120608'; g.fillRect(0, 0, 768, 96);
      g.font = 'bold 54px Rajdhani, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.shadowColor = '#ff4f4f'; g.shadowBlur = 20; g.fillStyle = '#ffe9a8'; g.fillText('DROP ZONE', 384, 50);
    });
    this.signMat = new THREE.MeshStandardMaterial({ map: signTex, emissiveMap: signTex, emissive: 0xffffff, emissiveIntensity: 1.3, roughness: 0.4 });
    const sign = new THREE.Mesh(new THREE.PlaneGeometry(11, 1.38), this.signMat);
    sign.position.set(CX, FY + H + 0.7, this.Z(-HD) - 0.14); sign.rotation.y = Math.PI; sign.name = 'paintball-sign';
    r.ext.add(sign);
    r.impostor(glowPanel(CX, FY + 1.4, this.Z(-HD) - 0.1, 6, 2.6, 0.1, 0xff9a6a, 'paintball-impostor'));
  }

  private resetAmbient() {
    const spots: [number, number, number][] = [
      [0, 4.2, Math.PI], // referee, centre-south
      [-8, 4.6, Math.PI], [8, 4.6, Math.PI], [-11.5, 0, Math.PI / 2], [11.5, 0, -Math.PI / 2],
      [-9, -4, 0.4], [9, -4, -0.4], [-5, 5.4, Math.PI], [5, 5.4, Math.PI],
    ];
    this.figures = spots.map(([u, v, yaw], i) => ({
      x: this.X(u), z: this.Z(v), yaw, team: (i === 0 ? 'ref' : i % 2 ? 'blue' : 'red') as Figure['team'],
      hp: 3, alive: true, respawnT: 0, shootT: 1 + i * 0.3, wpT: 2 + i, wx: this.X(u), wz: this.Z(v),
      phase: i * 1.37, hitT: 0, ambient: true,
    }));
    this.refreshFigColors();
  }

  private refreshFigColors() {
    this.figures.forEach((f, i) => this.figMesh.setColorAt(i, new THREE.Color(f.team === 'red' ? RED : f.team === 'blue' ? BLUE : 0x3a3a44)));
    if (this.figMesh.instanceColor) this.figMesh.instanceColor.needsUpdate = true;
  }

  private drawScoreboard() {
    const g = this.scoreCtx;
    g.fillStyle = '#10101a'; g.fillRect(0, 0, 512, 128);
    g.fillStyle = '#ffd23f'; g.font = 'bold 28px Rajdhani, sans-serif'; g.textAlign = 'left'; g.textBaseline = 'middle';
    g.fillText('DROP ZONE', 18, 28);
    g.fillStyle = '#ff5a5a'; g.font = 'bold 34px Rajdhani, sans-serif';
    g.fillText(`RED ${this.state === 'fight' ? this.myScore : 0}`, 18, 78);
    g.fillStyle = '#5a9aff'; g.fillText(`BLUE ${this.state === 'fight' ? this.oppScore : 0}`, 270, 78);
    g.fillStyle = '#ffffff'; g.font = 'bold 24px Rajdhani, sans-serif';
    g.fillText(this.state === 'fight' ? `TIME ${Math.ceil(this.timeLeft)}s  VEST ${this.vest}` : 'OPEN 10:00 - 23:00', 18, 110);
    this.scoreTex.needsUpdate = true;
  }

  private shot(fromX: number, fromZ: number, toX: number, toZ: number, col: number) {
    const attr = this.tracer.geometry.getAttribute('position') as THREE.BufferAttribute;
    attr.setXYZ(0, fromX, FY + 1.35, fromZ); attr.setXYZ(1, toX, FY + 1.35, toZ);
    attr.needsUpdate = true;
    (this.tracer.material as THREE.LineBasicMaterial).color.setHex(col);
    this.tracer.visible = true; this.tracerT = 0.09;
  }

  private startPick() {
    if (this.game.player.cash < ROUND_COST) { this.game.bus.emit('toast', { big: 'SHOP', small: `A round costs ${ROUND_COST} dollars` }); return; }
    this.game.bus.emit('cash', { amount: -ROUND_COST, reason: 'paintball round' });
    this.state = 'pick';
    this.pTitle.textContent = 'DROP ZONE - PICK A TEAM';
    this.pBody.textContent = 'A = RED paintball (west)   D = BLUE laser-tag (east)';
    this.panel.style.display = 'block';
    this.game.bus.emit('toast', { big: 'ROUND BOOKED', small: 'A for red paintball, D for blue laser-tag' });
  }

  private startFight(team: 'red' | 'blue') {
    this.team = team; this.state = 'fight';
    this.timeLeft = ROUND_SECS; this.myScore = 0; this.oppScore = 0; this.vest = 3; this.fireCd = 0; this.invuln = 0;
    const west = team === 'red';
    this.game.player.teleport(new THREE.Vector3(this.X(west ? -11.5 : 11.5), FY, this.Z(0)));
    this.game.player.facing = west ? Math.PI / 2 : -Math.PI / 2;
    this.figures.forEach((f, i) => {
      if (i === 0) { f.ambient = true; f.alive = true; f.x = this.X(0); f.z = this.Z(4.2); f.yaw = Math.PI; return; }
      if (i <= 5) {
        f.ambient = false; f.alive = true; f.hp = 3; f.respawnT = 0; f.hitT = 0; f.shootT = 1.2 + i * 0.4; f.wpT = 2;
        f.team = team === 'red' ? 'blue' : 'red';
        const spots: [number, number][] = west ? [[-4, -4], [-6, 3], [-10, 4], [-3, 0], [-8, -5]] : [[3, -4], [6, 3], [10, 4], [4, 0], [9, -5]];
        f.x = this.X(spots[i - 1][0]); f.z = this.Z(spots[i - 1][1]);
        f.wx = f.x; f.wz = f.z;
      } else { f.ambient = false; f.alive = false; f.respawnT = 9999; }
    });
    this.refreshFigColors();
    this.pTitle.textContent = west ? 'RED - PAINTBALL' : 'BLUE - LASER-TAG';
    this.pBody.textContent = 'Hold E to fire - 3 hits eliminate - first team to 5 wins';
    this.panel.style.display = 'block';
    this.drawScoreboard();
    this.game.bus.emit('toast', { big: west ? 'RED PAINTBALL' : 'BLUE LASER-TAG', small: 'First to 5 eliminations - hold E to fire' });
  }

  private endRound(win: boolean, reason: string) {
    const state = this.state; this.state = 'idle';
    this.panel.style.display = 'none';
    if (state === 'fight') {
      if (win) {
        const pay = 150 + Math.floor(Math.random() * 201);
        this.game.bus.emit('cash', { amount: pay, reason: 'paintball round win' });
        this.game.bus.emit('toast', { big: 'ROUND WON!', small: `+${pay} dollars - ${reason}` });
      } else {
        this.game.bus.emit('cash', { amount: 50, reason: 'paintball round loss' });
        this.game.bus.emit('toast', { big: 'ROUND LOST', small: `+50 dollars - ${reason}` });
      }
    }
    this.resetAmbient();
    this.drawScoreboard();
  }

  private arenaBounds(): [number, number, number, number] {
    return this.team === 'red' ? [this.X(-12.8), this.Z(-6.5), this.X(-2.2), this.Z(6.5)] : [this.X(-0.8), this.Z(-6.5), this.X(12.8), this.Z(6.5)];
  }

  private updateFight(dt: number) {
    const p = this.game.player.position;
    this.timeLeft -= dt; this.fireCd -= dt; this.invuln -= dt; this.rentCd -= dt;
    const [x0, z0, x1, z1] = this.arenaBounds();
    this.pFill.style.width = `${Math.max(0, this.timeLeft / ROUND_SECS * 100)}%`;
    this.pBody.textContent = `RED ${this.myScore} - ${this.oppScore} BLUE - vest ${this.vest} - ${Math.ceil(this.timeLeft)}s - hold E to fire`;
    if (this.timeLeft <= 0) { this.endRound(this.myScore > this.oppScore, 'time expired'); return; }
    if (this.game.player.vehicle || p.x < x0 - 3 || p.x > x1 + 3 || p.z < z0 - 3 || p.z > z1 + 3) { this.endRound(false, 'you left the arena'); return; }
    // player firing
    if (this.game.input.down('KeyE') && this.fireCd <= 0) {
      this.fireCd = 0.35;
      const fx = Math.sin(this.game.player.facing), fz = Math.cos(this.game.player.facing);
      let best: Figure | null = null; let bd = 12;
      for (const f of this.figures) {
        if (f.ambient || !f.alive) continue;
        const d = Math.hypot(f.x - p.x, f.z - p.z);
        if (d < bd && (d < 4 || (fx * (f.x - p.x) + fz * (f.z - p.z)) / Math.max(d, 0.01) > 0.2)) { best = f; bd = d; }
      }
      if (best) {
        this.shot(p.x, p.z, best.x, best.z, 0xffd23f);
        best.hp--; best.hitT = 0.25;
        if (best.hp <= 0) {
          best.alive = false; best.respawnT = 4; this.myScore++;
          this.game.bus.emit('toast', { big: 'ELIMINATED!', small: `RED ${this.myScore} - ${this.oppScore} BLUE` });
          this.game.shake += 0.01;
        } else this.game.bus.emit('toast', { big: 'HIT!', small: `${best.hp} hit${best.hp === 1 ? '' : 's'} left on target` });
        if (this.myScore >= WIN_TARGET) { this.endRound(true, 'first to 5 eliminations'); return; }
      } else this.shot(p.x, p.z, p.x + fx * 8, p.z + fz * 8, 0x9ab8c4);
      this.drawScoreboard();
    }
    // AI opponents
    for (const f of this.figures) {
      if (f.ambient) continue;
      if (!f.alive) {
        if (f.respawnT < 9000) { f.respawnT -= dt; if (f.respawnT <= 0) { f.alive = true; f.hp = 3; f.x = this.X(this.team === 'red' ? -2.5 : 0.5); f.z = this.Z(5.4); f.wx = f.x; f.wz = f.z; } }
        continue;
      }
      f.hitT -= dt; f.wpT -= dt; f.shootT -= dt;
      const d = Math.hypot(p.x - f.x, p.z - f.z);
      if (d < 13) f.yaw = Math.atan2(p.x - f.x, p.z - f.z);
      if (f.wpT <= 0 || Math.hypot(f.wx - f.x, f.wz - f.z) < 0.6) {
        f.wpT = 2 + Math.random() * 2.5;
        f.wx = THREE.MathUtils.clamp(f.x + (Math.random() - 0.5) * 9, x0 + 0.8, x1 - 0.8);
        f.wz = THREE.MathUtils.clamp(f.z + (Math.random() - 0.5) * 8, z0 + 0.8, z1 - 0.8);
      }
      const dx = f.wx - f.x, dz = f.wz - f.z, dl = Math.hypot(dx, dz);
      if (dl > 0.1 && d > 3.5) { f.x += dx / dl * 1.7 * dt; f.z += dz / dl * 1.7 * dt; f.yaw = Math.atan2(dx, dz); }
      if (f.shootT <= 0 && d < 14) {
        f.shootT = 1.8 + Math.random() * 1.3;
        this.shot(f.x, f.z, p.x, p.z, f.team === 'blue' ? 0x5a9aff : 0xff5a5a);
        if (this.invuln <= 0 && Math.random() < 0.42) {
          this.vest--;
          if (this.vest <= 0) {
            this.oppScore++; this.vest = 3; this.invuln = 2;
            this.game.player.teleport(new THREE.Vector3(this.X(this.team === 'red' ? -8 : 8), FY, this.Z(4.6)));
            this.game.bus.emit('toast', { big: 'YOU ARE OUT!', small: `BLUE ${this.oppScore} - respawn at your bench` });
            if (this.oppScore >= WIN_TARGET) { this.endRound(false, 'blue reached 5 eliminations'); return; }
          } else this.game.bus.emit('toast', { big: 'HIT!', small: `vest ${this.vest} - get cover` });
        }
      }
    }
  }

  private updateFigures(dt: number) {
    if (!this.open()) { this.figMesh.count = 0; return; }
    this.figMesh.count = this.figures.length;
    this.figures.forEach((f, i) => {
      const fighting = this.state === 'fight' && !f.ambient;
      if (!f.alive && !f.ambient) { this.dummy.scale.set(0.001, 0.001, 0.001); }
      else {
        const bob = f.ambient ? Math.sin(this.game.time * 1.6 + f.phase) * 0.03 : Math.abs(Math.sin(this.game.time * 7 + f.phase)) * 0.05;
        this.dummy.position.set(f.x, FY + bob, f.z);
        this.dummy.rotation.set(0, f.yaw + (f.ambient ? Math.sin(this.game.time * 0.5 + f.phase) * 0.25 : 0), 0);
        const s = f.hitT > 0 ? 1.12 : 1;
        this.dummy.scale.set(s, s, s);
      }
      this.dummy.updateMatrix();
      this.figMesh.setMatrixAt(i, this.dummy.matrix);
    });
    this.figMesh.instanceMatrix.needsUpdate = true;
  }

  update(dt: number) {
    const p = this.game.player.position;
    this.rentCd -= dt;
    this.visible = this.room.group.visible;
    if (this.tracerT > 0) { this.tracerT -= dt; if (this.tracerT <= 0) this.tracer.visible = false; }
    this.signMat.emissiveIntensity = 1.1 + this.game.gfx.night * 0.4;
    const dim = !this.open();
    if (dim !== (this as any)._dim) { (this as any)._dim = dim; if (this.kitMat) this.kitMat.color.setScalar(dim ? 0.32 : 1); }
    if (this.state === 'pick') {
      if (this.game.input.pressed('KeyA')) { this.startFight('red'); return; }
      if (this.game.input.pressed('KeyD')) { this.startFight('blue'); return; }
      if (this.dist(this.counterPos.x, this.counterPos.z) > 4 || this.game.player.vehicle) { this.state = 'idle'; this.panel.style.display = 'none'; }
      return;
    }
    if (this.state === 'fight') { this.updateFight(dt); if (this.state === 'fight') this.updateFigures(dt); return; }
    if (Math.hypot(p.x - CX, p.z - CZ) > 600 || this.game.player.vehicle) { this.hint.style.opacity = '0'; return; }
    if (this.open() && Math.hypot(p.x - CX, p.z - CZ) < 150) this.game.frameBlips.push({ x: CX, z: CZ, color: '#d93a3a' });
    this.updateFigures(dt);
    if (!this.open()) {
      this.hint.textContent = 'DROP ZONE - CLOSED (10:00-23:00)';
      this.hint.style.opacity = Math.hypot(p.x - CX, p.z - CZ) < 60 ? '1' : '0';
      return;
    }
    const nearCounter = this.dist(this.counterPos.x, this.counterPos.z + 1.3) < 2.6;
    const nearRack = this.dist(this.rackPos.x, this.rackPos.z + 1.2) < 2.6;
    this.hint.textContent = nearCounter ? `E - Round · ${ROUND_COST} dollars · 3 min` : nearRack ? `E - Gun rental · ${RENT_COST} dollars · +10 HP` : '';
    this.hint.style.opacity = this.hint.textContent ? '1' : '0';
    if (!this.game.input.pressed('KeyE')) return;
    if (nearCounter) this.startPick();
    else if (nearRack) {
      if (this.rentCd > 0) { this.game.bus.emit('toast', { big: 'GUN RACK', small: 'Rental cooldown - come back in a moment' }); return; }
      if (this.game.player.cash < RENT_COST) { this.game.bus.emit('toast', { big: 'GUN RACK', small: `A rental is ${RENT_COST} dollars` }); return; }
      this.game.bus.emit('cash', { amount: -RENT_COST, reason: 'paintball gun rental' });
      this.game.player.health = Math.min(100, this.game.player.health + 10);
      this.rentCd = 30;
      this.game.bus.emit('toast', { big: 'MARKER RENTED', small: '+10 HP - see you at the counter' });
    }
  }
}

function WOOD_OR(col: number) { return col === RED ? 0x7a3a2a : 0x2a4a7a; }

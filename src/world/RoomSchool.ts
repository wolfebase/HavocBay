/**
 * S61 — Bayline Primary School: a 22 x 14 m walk-in school at block centre (-41, 123),
 * north door at (-41, 116) facing -z. Built on the Room / INTERIORS pattern (id 'school'),
 * so InteriorLife opens the door and portal-culls the room. Inside: two classrooms
 * (6 desks each, blackboard, alphabet strip), a hall, a lunch counter and a principal
 * office, one teacher and 10 instanced low-poly kids. Outside the north door: a playground
 * with 4 swings and a slide, and a crossing-guard post at (-41, 106).
 * DO: E at the guard post starts a 3 min shift — stay near the post and tap A/D while a
 * crossing window is open; 6 safe crossings pay 80-150 dollars. E at the lunch counter
 * buys an 8 dollar meal (+20 HP). Kids arrive in groups 07:00-09:00 and leave 15:00-16:30.
 * Open 07:00-17:00. debug() for the on-air test.
 */
import * as THREE from 'three';
import type { Game, System } from '../core/Game';
import { Room, doorMaterial, pane, glowPanel } from './Interiors';
import { DressKit, sharedDressMaterial } from './DressKit';
import { dressPeople, type Crowd } from '../render/PeopleKit';
import { roomShell } from './RoomShell';
import { mats } from '../render/Mats';
import { canvasTex, mergeGeos, tint } from './Materials';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = -41, CZ = 123;
const W = 22, D = 14, FY = 0.18, H = 3.6;
const HW = W / 2, HD = D / 2;
const WOOD = 0x9a6a42, WOOD_D = 0x6e4a28, CREAM = 0xf4f0e2, WALL = 0xdfe8e2, GREEN = 0x2e7a4a, RED = 0xc84040, BLUE = 0x2f6ab8, YELLOW = 0xe8b838;
const GUARD = { x: -41, z: 106 };
const KID_COLS = [0xe84a4a, 0x2f8ac8, 0xe8b838, 0x3aa86a, 0x8a5ac8, 0xe87a3a, 0x3ab8b0, 0xd84a9a, 0x7a8c2f, 0x4a6ad8];

export class RoomSchool implements System {
  private room!: Room;
  private hint: HTMLDivElement;
  private panel: HTMLDivElement;
  private pTitle: HTMLDivElement;
  private pBody: HTMLDivElement;
  private pFill: HTMLDivElement;
  private signMat!: THREE.MeshStandardMaterial;
  private kitMat: THREE.MeshStandardMaterial | null = null;
  private teacher: CharacterModel | null = null;
  private kids!: THREE.InstancedMesh;
  private folk: Crowd | null = null; // real people, see docs/COOKBOOK.md R25
  private kidHome: { sx: number; sz: number; qx: number; qz: number }[] = [];
  private kidCount = 0;
  private dummy = new THREE.Object3D();
  private col = new THREE.Color();
  private lunchPos = { x: CX, z: CZ + 5.1 };
  private lunchUntil = -1;
  private guardActive = false;
  private guardLeft = 0;
  private guardCrossings = 0;
  private guardNext = 0;
  private guardWindow = 0;
  private guardServed = false;
  private beacon: THREE.Mesh | null = null;
  private visible = false;
  private dimmed = false;
  private lastBody = '';

  constructor(private game: Game) {
    (game as any).school = this;
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffe9b8;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;text-align:center';
    game.hud.region('bc').appendChild(this.hint);
    this.panel = document.createElement('div');
    this.panel.style.cssText = 'position:fixed;left:50%;bottom:132px;transform:translateX(-50%);width:420px;background:rgba(10,26,18,.92);border:1px solid #3aa86a;border-radius:10px;padding:12px 16px;color:#d8ffe4;font-family:Rajdhani,sans-serif;z-index:35;display:none;box-shadow:0 0 26px rgba(58,168,106,.35)';
    this.pTitle = document.createElement('div');
    this.pTitle.style.cssText = 'font-size:22px;font-weight:800;letter-spacing:2px;color:#8af0b0;text-align:center';
    this.pBody = document.createElement('div');
    this.pBody.style.cssText = 'font-size:16px;text-align:center;margin-top:4px;min-height:22px';
    this.pFill = document.createElement('div');
    this.pFill.style.cssText = 'height:100%;width:100%;background:linear-gradient(90deg,#3aa86a,#ffd76a)';
    const bar = document.createElement('div');
    bar.style.cssText = 'position:relative;height:14px;margin-top:10px;background:#0c2214;border:1px solid #3aa86a;border-radius:7px;overflow:hidden';
    bar.append(this.pFill);
    this.panel.append(this.pTitle, this.pBody, bar);
    (document.getElementById('ui') ?? document.body).appendChild(this.panel);
    this.build();
    this.buildTeacher();
  }

  debug() {
    return {
      active: this.open(), visible: this.visible, x: CX, z: CZ,
      kids: this.kidCount, guard: this.guardCrossings, guardActive: this.guardActive,
      guardLeft: Math.max(0, Math.round(this.guardLeft)), lunch: this.game.time < this.lunchUntil,
      tod: +this.game.gfx.timeOfDay.toFixed(2),
    };
  }

  private X(u: number) { return CX + u; }
  private Z(v: number) { return CZ + v; }
  private open() { const h = this.game.gfx.timeOfDay; return h >= 7 && h < 17; }
  private dist(x: number, z: number) { const p = this.game.player.position; return Math.hypot(p.x - x, p.z - z); }

  private build() {
    const root = new THREE.Group(); root.name = 'school-root'; this.game.gfx.scene.add(root);
    const r = new Room('School', this.game.world, root, 0xffe8c8);
    this.room = r;
    const k = r.kit;
    // checkerboard classroom floor
    for (let i = 0; i < 24; i++) for (let j = 0; j < 16; j++)
      k.box(this.X(-HW + 0.46 + i * 0.92), FY, this.Z(-HD + 0.46 + j * 0.92), 0.92, 0.02, 0.92, (i + j) % 2 ? 0xe8e2cc : 0xd4cba8, 0, 0, 4);
    // south wall + ceiling
    k.box(CX, FY, this.Z(HD), W, H, 0.15, WALL); r.solid(CX, FY, this.Z(HD), HW, H / 2, 0.08);
    r.ceiling(CX - HW, CZ - HD, CX + HW, CZ + HD, FY + H, 0xf4f2ee, true);
    // north wall with door gap + windows
    k.box(this.X(-6.6), FY, this.Z(-HD), 7.8, H, 0.15, 0xbfd8c8); k.box(this.X(6.6), FY, this.Z(-HD), 7.8, H, 0.15, 0xbfd8c8);
    k.box(CX, FY + 2.6, this.Z(-HD), 2.2, H - 2.6, 0.15, 0xbfd8c8);
    r.solid(this.X(-6.6), FY, this.Z(-HD), 3.9, H / 2, 0.08); r.solid(this.X(6.6), FY, this.Z(-HD), 3.9, H / 2, 0.08);
    r.solid(CX, FY + 2.6, this.Z(-HD), 1.1, (H - 2.6) / 2, 0.08);
    // side walls with window openings (sill + header + side segments)
    for (const s of [-1, 1]) {
      k.box(this.X(s * HW), FY, this.Z(-4.6), 0.15, H, 3.2, WALL);
      k.box(this.X(s * HW), FY, this.Z(4.6), 0.15, H, 3.2, WALL);
      k.box(this.X(s * HW), FY, CZ, 0.15, 1.1, 6.4, WALL);
      k.box(this.X(s * HW), FY + 2.5, CZ, 0.15, H - 2.5, 6.4, WALL);
      r.solid(this.X(s * HW), FY, this.Z(-4.6), 0.08, H / 2, 1.6); r.solid(this.X(s * HW), FY, this.Z(4.6), 0.08, H / 2, 1.6);
      r.solid(this.X(s * HW), FY, CZ, 0.08, 1.1 / 2, 3.2);
      pane(r.ext, this.X(s * HW), FY + 1.1, CZ, 0.03, 1.4, 6.4, 'school-glass');
      r.window(this.X(s * HW), FY + 1.8, CZ, s, 0, 3.2);
      r.impostor(glowPanel(this.X(s * HW), FY + 1.1, CZ, 0.02, 1.4, 6.4, 0xffe8b8, 'school-impostor'));
    }
    for (const u of [-7, -3.5, 0, 3.5, 7]) for (const v of [-3.5, 3.5]) r.panel(this.X(u), FY + H, this.Z(v), 1.4, 0.7, 4.4);
    // classroom partitions (x = +/-3.5), z -7..3.2 with a 1.2 m doorway gap at z -1
    for (const u of [-3.5, 3.5]) {
      k.box(this.X(u), FY, this.Z(-4.3), 0.12, H, 4.4, 0xcfd8cc); k.box(this.X(u), FY, this.Z(1.15), 0.12, H, 4.3, 0xcfd8cc);
      k.box(this.X(u), FY + 2.6, this.Z(-1), 0.12, H - 2.6, 1.2, 0xcfd8cc);
      r.solid(this.X(u), FY, this.Z(-4.3), 0.06, H / 2, 2.2); r.solid(this.X(u), FY, this.Z(1.15), 0.06, H / 2, 2.15);
    }
    // ---- classrooms: blackboard + alphabet strip + 6 desks each ----
    for (const cu of [-7.25, 7.25]) {
      const boardTex = canvasTex(512, 192, (g) => {
        g.fillStyle = '#20583a'; g.fillRect(0, 0, 512, 192);
        g.strokeStyle = '#e8f4e8'; g.lineWidth = 4; g.strokeRect(6, 6, 500, 180);
        g.fillStyle = '#f4ffe8'; g.font = 'bold 44px Rajdhani, sans-serif'; g.textAlign = 'center';
        g.fillText(cu < 0 ? '2 + 2 = 4' : 'ABC 123', 256, 80);
        g.font = '30px Rajdhani, sans-serif'; g.fillStyle = '#d8e8d0';
        g.fillText(cu < 0 ? 'READ!  ·  WRITE!  ·  WONDER!' : 'THE BAY TODAY', 256, 145);
      });
      const board = new THREE.Mesh(new THREE.PlaneGeometry(4.2, 1.58), mats.std({ map: boardTex, roughness: 0.85 }));
      board.position.set(this.X(cu), FY + 1.95, this.Z(-HD + 0.09)); board.name = 'school-blackboard'; r.group.add(board);
      for (let i = 0; 10 > i; i++) k.box(this.X(cu - 2.7 + i * 0.6), FY + 1.05, this.Z(-HD + 0.06), 0.5, 0.5, 0.05, [RED, YELLOW, BLUE, GREEN, 0xe87a3a, 0xd84a9a][i % 6], 0, 0.4);
      for (const row of [-4.2, -1.6, 1.0]) for (const off of [-2.2, 0, 2.2]) {
        const dx = this.X(cu + off), dz = this.Z(row);
        k.box(dx, FY + 0.5, dz, 0.85, 0.04, 0.55, WOOD); k.box(dx, FY + 0.54, dz, 0.85, 0.03, 0.55, 0xb98a58, 0, 0, 4); // the top lay on the floor under its own legs
        for (const [lx, lz] of [[-0.36, -0.2], [0.36, -0.2], [-0.36, 0.2], [0.36, 0.2]] as const) k.box(dx + lx, FY, dz + lz, 0.05, 0.5, 0.05, WOOD_D);
        k.box(dx + 0.2, FY + 0.57, dz - 0.05, 0.32, 0.03, 0.24, 0xf4f0e0, -0.1);
        k.box(dx, FY, dz + 0.55, 0.34, 0.32, 0.34, [BLUE, RED, GREEN, YELLOW][Math.abs(Math.round((cu + off) * 3 + row)) % 4]);
        k.box(dx, FY + 0.32, dz + 0.55, 0.36, 0.04, 0.36, WOOD_D);
        r.solid(dx, FY, dz, 0.43, 0.22, 0.28);
        r.seat(dx, FY, dz + 0.62, Math.PI);
        if (this.kidHome.length < 10) this.kidHome.push({ sx: dx, sz: dz + 0.37, qx: this.X(-5 + this.kidHome.length * 1.1), qz: CZ + 4.35 });
      }
    }
    // teacher desk + bookshelf + plant (west classroom front)
    k.box(this.X(-7.25), FY, this.Z(-5.6), 1.8, 0.75, 0.7, WOOD_D); k.box(this.X(-7.25), FY + 0.75, this.Z(-5.6), 1.9, 0.05, 0.8, WOOD);
    k.box(this.X(-10.6), FY, this.Z(-4), 0.5, 2.1, 3.2, WOOD_D); k.box(this.X(-10.6), FY + 1.9, this.Z(-4), 0.55, 0.06, 3.3, WOOD);
    for (let sh = 0; 3 > sh; sh++) for (let i = 0; 6 > i; i++) k.box(this.X(-10.55), FY + 0.3 + sh * 0.6, this.Z(-5.2 + i * 0.5), 0.3, 0.42, 0.28, KID_COLS[(i + sh * 2) % 10]);
    k.lump(this.X(-9.4), FY, this.Z(-6), 0.3, 0.45, 0.3, 0x3aa86a); k.prism(this.X(-9.4), FY, this.Z(-6), 0.16, 0.35, 0xd84a3a, 8);
    // ---- hall: coat hooks, notice board, lunch tables ----
    for (const z of [-3, 0, 3]) { k.box(this.X(-3.2), FY + 1.5, this.Z(z), 0.06, 0.5, 0.06, 0x333333); k.box(this.X(3.2), FY + 1.5, this.Z(z), 0.06, 0.5, 0.06, 0x333333); }
    const noticeTex = canvasTex(384, 256, (g) => {
      g.fillStyle = '#f4ecd8'; g.fillRect(0, 0, 384, 256); g.strokeStyle = '#8a6a3a'; g.lineWidth = 8; g.strokeRect(4, 4, 376, 248);
      g.fillStyle = '#2a4a7a'; g.font = 'bold 30px Rajdhani, sans-serif'; g.textAlign = 'center';
      g.fillText('BAYLINE PRIMARY', 192, 50); g.fillText('SCHOOL', 192, 88);
      g.fillStyle = '#333'; g.font = '22px Rajdhani, sans-serif';
      g.fillText('LUNCH  12:00', 192, 140); g.fillText('PLAYTIME  14:30', 192, 178); g.fillText('HOME  15:30', 192, 216);
    });
    const notice = new THREE.Mesh(new THREE.PlaneGeometry(1.7, 1.13), mats.std({ map: noticeTex, roughness: 0.9 }));
    notice.position.set(this.X(3.42), FY + 1.7, this.Z(-5)); notice.rotation.y = -Math.PI / 2; notice.name = 'school-notice'; r.group.add(notice);
    for (const dx of [-1.6, 1.6]) {
      k.box(this.X(dx), FY, this.Z(5.6), 2.2, 0.04, 0.9, WOOD); k.box(this.X(dx), FY + 0.04, this.Z(5.6), 2.2, 0.02, 0.9, 0xb98a58, 0, 0, 4);
      for (const s of [-1, 1]) k.box(this.X(dx), FY, this.Z(5.6 + s * 0.65), 2.3, 0.42, 0.35, RED);
      r.solid(this.X(dx), FY, this.Z(5.6), 1.1, 0.22, 0.45);
    }
    // ---- lunch counter (south wall) ----
    k.box(CX, FY, this.Z(6.35), 7.5, 1.05, 0.85, 0xd8d8d0); k.box(CX, FY + 1.05, this.Z(6.35), 7.7, 0.05, 0.95, 0xb98a58);
    for (let i = 0; 5 > i; i++) { k.box(this.X(-2.8 + i * 1.4), FY + 1.1, this.Z(6.35), 0.9, 0.14, 0.5, [0xe8b838, 0x3aa86a, 0xe87a3a, 0xd84a9a, 0x4aa3b8][i]); k.box(this.X(-2.8 + i * 1.4), FY + 1.24, this.Z(6.35), 0.7, 0.05, 0.4, 0xf4f0e0); }
    k.box(this.X(3.6), FY, this.Z(6.35), 0.8, 1.9, 0.7, 0x8a8e92); // fridge
    r.solid(CX, FY, this.Z(6.35), 3.75, 0.52, 0.43);
    r.look(CX, FY, this.Z(5.1), 0);
    // ---- principal office (south-east) ----
    k.box(this.X(8.75), FY, this.Z(3.5), 4.5, H, 0.12, 0xd8cbb4); k.box(this.X(6.5), FY, this.Z(5.15), 0.12, H, 3.3, 0xd8cbb4);
    k.box(this.X(8.75), FY + 2.6, this.Z(3.5), 1.2, H - 2.6, 0.12, 0xd8cbb4);
    r.solid(this.X(8.75), FY, this.Z(3.5), 2.25, H / 2, 0.06); r.solid(this.X(6.5), FY, this.Z(5.15), 0.06, H / 2, 1.65);
    k.box(this.X(9.3), FY, this.Z(6.0), 2.0, 0.75, 0.8, WOOD_D); k.box(this.X(9.3), FY + 0.75, this.Z(6.0), 2.1, 0.05, 0.9, WOOD);
    k.box(this.X(10.6), FY, this.Z(5.6), 0.5, 1.4, 1.2, 0x5a6068); k.box(this.X(7.2), FY, this.Z(5.9), 0.5, 1.4, 1.2, 0x5a6068);
    k.box(this.X(8.9), FY, this.Z(4.2), 3.0, 0.03, 2.0, 0x8a2f2f, 0, 0, 4);
    const portraitTex = canvasTex(256, 320, (g) => {
      g.fillStyle = '#3a2a1a'; g.fillRect(0, 0, 256, 320); g.fillStyle = '#d8b88a';
      g.beginPath(); g.arc(128, 110, 52, 0, Math.PI * 2); g.fill();
      g.fillStyle = '#2f4a6d'; g.fillRect(58, 170, 140, 110); g.fillStyle = '#222'; g.fillRect(58, 260, 140, 12);
    });
    const portrait = new THREE.Mesh(new THREE.PlaneGeometry(0.7, 0.88), mats.std({ map: portraitTex, roughness: 0.8 }));
    portrait.position.set(this.X(9.3), FY + 2.0, this.Z(6.86)); portrait.rotation.y = Math.PI; portrait.name = 'school-portrait'; r.group.add(portrait);
    // ---- kids: one InstancedMesh, low-poly chibi ----
    const parts: THREE.BufferGeometry[] = [
      tint(new THREE.BoxGeometry(0.36, 0.34, 0.22).translate(0, 0.5, 0), 0xffffff),
      tint(new THREE.BoxGeometry(0.24, 0.26, 0.24).translate(0, 0.8, 0), 0xf0c8a0),
      tint(new THREE.BoxGeometry(0.13, 0.34, 0.15).translate(-0.09, 0.17, 0), 0x2a3040),
      tint(new THREE.BoxGeometry(0.13, 0.34, 0.15).translate(0.09, 0.17, 0), 0x2a3040),
      tint(new THREE.BoxGeometry(0.09, 0.3, 0.12).translate(-0.25, 0.5, 0), 0xffffff),
      tint(new THREE.BoxGeometry(0.09, 0.3, 0.12).translate(0.25, 0.5, 0), 0xffffff),
    ];
    this.kids = new THREE.InstancedMesh(mergeGeos(parts, true), mats.std({ vertexColors: true, roughness: 0.7 }), 10);
    this.kids.name = 'school-kids';
    for (let i = 0; 10 > i; i++) {
      this.dummy.position.set(0, -10, 0); this.dummy.rotation.set(0, 0, 0); this.dummy.scale.setScalar(1); this.dummy.updateMatrix();
      this.kids.setMatrixAt(i, this.dummy.matrix);
      this.kids.setColorAt(i, this.col.setHex(KID_COLS[i]));
    }
    this.kids.instanceMatrix.needsUpdate = true;
    if (this.kids.instanceColor) this.kids.instanceColor.needsUpdate = true;
    r.group.add(this.kids);
    this.folk = dressPeople(this.kids, 'casual', { trial: true, owner: this.kids, still: () => true, scale: 0.68, act: 'sit', look: () => ({ beard: false, jacket: null, tie: null, coat: false, bag: null, skirt: undefined, dress: false }) });
    r.door('swing', CX, FY, this.Z(-HD), 0, -1, 2.2, 2.5, doorMaterial(), GREEN);
    r.tick = (t, dt) => this.tickRoom(t, dt);
    r.finish(new THREE.Vector3(CX - HW, FY, CZ - HD), new THREE.Vector3(CX + HW, FY + H, CZ + HD),
      { x: this.X(-7.25), y: FY, z: this.Z(-5.2), yaw: 0 }, { x: CX, z: this.Z(-HD), nx: 0, nz: -1, dist: 35 });
    this.room.group.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh && !this.kitMat && m.name.startsWith('interior-School@')) this.kitMat = m.material as THREE.MeshStandardMaterial;
    });
    // exterior roof + sign
    const ex = new DressKit(256);
    ex.box(CX, FY + H, CZ, W + 0.3, 0.12, D + 0.3, 0x6a5a44);
    for (const s of [-1, 1]) { ex.box(this.X(s * (HW + 0.05)), FY + H + 0.12, CZ, 0.2, 0.45, D + 0.3, GREEN); ex.box(CX, FY + H + 0.12, this.Z(s * (HD + 0.05)), W + 0.3, 0.45, 0.2, GREEN); }
    roomShell(r, ex, 0xdfe8e2, false, 3);
    ex.flush(r.ext, 'school-shell', sharedDressMaterial(), 420, true);
    const signTex = canvasTex(1024, 96, (g) => {
      g.fillStyle = '#0e2a18'; g.fillRect(0, 0, 1024, 96);
      g.font = 'bold 52px Rajdhani, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.shadowColor = '#3ee88a'; g.shadowBlur = 16; g.fillStyle = '#eafff0'; g.fillText('BAYLINE PRIMARY SCHOOL', 512, 50);
    });
    this.signMat = new THREE.MeshStandardMaterial({ map: signTex, emissiveMap: signTex, emissive: 0xffffff, emissiveIntensity: 1.2, roughness: 0.4 });
    const sign = new THREE.Mesh(new THREE.PlaneGeometry(13, 1.22), this.signMat);
    sign.position.set(CX, FY + H + 0.65, this.Z(-HD) - 0.14); sign.rotation.y = Math.PI; sign.name = 'school-sign';
    r.ext.add(sign);
    this.buildPlayground(r);
    // guard beacon ring (world, pulsing during a shift)
    const beaconGeo = new THREE.TorusGeometry(1.4, 0.09, 8, 24);
    this.beacon = new THREE.Mesh(beaconGeo, mats.std({ color: 0xffd23f, emissive: 0xffd23f, emissiveIntensity: 1.4, roughness: 0.4 }));
    this.beacon.rotation.x = Math.PI / 2; this.beacon.position.set(GUARD.x, 0.3, GUARD.z); this.beacon.visible = false; this.beacon.name = 'school-guard-beacon';
    this.game.gfx.scene.add(this.beacon);
  }

  private buildPlayground(r: Room) {
    const ex = new DressKit(256);
    const sand = (x: number, z: number, w: number, d: number) => ex.box(x, 0.02, z, w, 0.03, d, 0xe8d9a8, 0, 0, 4);
    sand(CX, 109, 22, 11); sand(GUARD.x, GUARD.z, 4, 4);
    // fence: posts + rails along the playground edge
    for (let x = -52; x <= -30; x += 3.6) { ex.prism(x, 0, 104.5, 0.06, 0.85, 0x8a8e92, 6); }
    ex.box(-41, 0.7, 104.5, 22, 0.07, 0.07, 0x8a8e92);
    // two swing frames, 4 swings
    for (const fx of [-48, -36]) {
      for (const s of [-1.3, 1.3]) { ex.boxC(fx + s, 0.85, 109.5, 0.1, 1.8, 0.1, BLUE, 0, s > 0 ? 0.35 : -0.35); }
      ex.box(fx, 1.75, 109.5, 3.1, 0.1, 0.1, BLUE);
      for (const off of [-0.8, 0.8]) {
        ex.box(fx + off - 0.06, 0.95, 109.5, 0.03, 1.6, 0.03, 0x333333); ex.box(fx + off + 0.06, 0.95, 109.5, 0.03, 1.6, 0.03, 0x333333);
        ex.box(fx + off, 0.12, 109.5, 0.55, 0.05, 0.22, RED);
      }
      r.solid(fx, 0, 109.5, 1.6, 0.9, 0.1);
    }
    // slide with ladder
    ex.box(-30.5, 0, 111, 0.7, 1.2, 0.7, WOOD_D); ex.box(-30.5, 1.2, 111, 1.1, 0.08, 1.1, WOOD);
    ex.boxC(-30.5, 0.62, 112.1, 0.65, 0.05, 2.1, 0x35c1c9, 0, -0.62);
    ex.box(-30.5, 0.6, 110.1, 0.06, 1.2, 0.06, 0x333333); ex.box(-29.85, 0.6, 110.1, 0.06, 1.2, 0.06, 0x333333);
    r.solid(-30.5, 0, 111, 0.6, 0.6, 0.6);
    // guard post: pole, STOP sign, orange glow box
    ex.prism(GUARD.x, 0, GUARD.z, 0.06, 2.1, 0x333333, 6);
    ex.box(GUARD.x, 1.7, GUARD.z, 0.7, 0.7, 0.06, 0xe83a2a, 0, 1.0);
    ex.box(GUARD.x, 1.25, GUARD.z, 0.5, 0.3, 0.06, YELLOW, 0, 0.6);
    r.solid(GUARD.x, 0, GUARD.z, 0.1, 1.05, 0.1);
    ex.flush(r.ext, 'school-playground', sharedDressMaterial(), 420, true);
  }

  private buildTeacher() {
    const m = new CharacterModel(MODELS.woman);
    m.applyLook(randomLook('casual', true, () => 0.4));
    m.object.position.set(this.X(-7.25), FY, this.Z(-5.4));
    m.object.rotation.y = 0;
    m.object.visible = false;
    this.room.group.add(m.object);
    m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
    this.teacher = m;
  }

  private tickRoom(t: number, dt: number) {
    const open = this.open();
    if (this.teacher) {
      this.teacher.object.visible = open;
      if (open) { this.teacher.update(dt); this.teacher.object.rotation.y = Math.sin(t * 0.5) * 0.25; }
    }
    if (!open || this.dist(CX, CZ) > 600) { this.kidCount = 0; return; }
    const tod = this.game.gfx.timeOfDay;
    const lunch = tod >= 12 && tod < 13;
    for (let i = 0; i < this.kidHome.length; i++) this.folk?.act(i, lunch ? (i % 3 ? 'talk' : 'stand') : 'sit');
    let shown = 0;
    for (let i = 0; i < this.kidHome.length; i++) {
      const start = 7 + (i % 5) * 0.18, end = 15 + (i % 5) * 0.18;
      if (tod < start || tod >= end) { this.dummy.position.set(0, -10, 0); }
      else {
        shown++;
        const h = this.kidHome[i];
        const bob = lunch ? Math.abs(Math.sin(t * 2.2 + i * 1.7)) * 0.02 : 0;
        const sway = lunch ? Math.sin(t * 1.4 + i) * 0.06 : Math.sin(t * 0.7 + i * 1.31) * 0.04;
        this.dummy.position.set(lunch ? h.qx : h.sx, FY + bob, lunch ? h.qz : h.sz);
        this.dummy.rotation.set(0, (lunch ? 0 : Math.PI) + sway, lunch ? Math.sin(t * 2 + i) * 0.05 : 0);
        this.dummy.scale.setScalar(1);
      }
      this.dummy.updateMatrix();
      this.kids.setMatrixAt(i, this.dummy.matrix);
    }
    this.kidCount = shown;
    this.kids.instanceMatrix.needsUpdate = true;
  }

  private startGuard() {
    this.guardActive = true; this.guardLeft = 180; this.guardCrossings = 0; this.guardNext = 3; this.guardWindow = 0;
    this.pTitle.textContent = 'CROSSING GUARD SHIFT';
    this.panel.style.display = 'block';
    if (this.beacon) this.beacon.visible = true;
    this.game.bus.emit('toast', { big: 'GUARD SHIFT STARTED', small: 'Stay by the post - tap A/D as each kid crosses' });
  }

  private endGuard(ok: boolean, pay = 0) {
    this.guardActive = false; this.guardWindow = 0;
    this.panel.style.display = 'none';
    if (this.beacon) this.beacon.visible = false;
    if (ok) {
      this.game.bus.emit('cash', { amount: pay, reason: 'crossing guard shift' });
      this.game.bus.emit('toast', { big: 'SHIFT COMPLETE', small: `6 safe crossings - ${pay} dollars` });
    } else {
      this.game.bus.emit('toast', { big: 'SHIFT OVER', small: `Only ${this.guardCrossings} of 6 crossings - no pay` });
    }
  }

  private updateGuard(dt: number) {
    this.guardLeft -= dt;
    if (this.guardLeft <= 0) { this.endGuard(false); return; }
    if (this.guardWindow > 0) {
      this.guardWindow -= dt;
      if (this.game.input.pressed('KeyA') || this.game.input.pressed('KeyD')) this.guardServed = true;
      if (this.guardWindow <= 0) {
        if (this.guardServed) {
          this.guardCrossings++;
          this.game.bus.emit('toast', { big: 'SAFE CROSSING', small: `${this.guardCrossings} of 6 kids across` });
        }
        if (this.guardCrossings >= 6) { this.endGuard(true, 80 + Math.round(this.guardLeft / 180 * 70)); return; }
        this.guardNext = 6 + Math.random() * 3;
      }
    } else {
      this.guardNext -= dt;
      if (this.guardNext <= 0) { this.guardWindow = 4; this.guardServed = false; }
    }
    if (this.beacon) { const s = 1 + Math.sin(this.game.time * 5) * 0.1; this.beacon.scale.set(s, 1, s); }
    const body = `CROSSINGS ${this.guardCrossings}/6 - ${Math.ceil(this.guardLeft)} s - ${this.guardWindow > 0 ? (this.guardServed ? 'KID SAFE!' : 'TAP A/D NOW!') : 'wait for the next kid...'}`;
    if (body !== this.lastBody) { this.pBody.textContent = body; this.lastBody = body; }
    this.pFill.style.width = `${(this.guardLeft / 180 * 100).toFixed(1)}%`;
    this.hint.textContent = 'CROSSING GUARD SHIFT - stay by the post';
    this.hint.style.opacity = '1';
  }

  update(dt: number) {
    const p = this.game.player.position;
    this.visible = this.room.group.visible;
    if (Math.hypot(p.x - CX, p.z - CZ) < 150) this.game.frameBlips.push({ x: CX, z: CZ, color: '#3ee88a' });
    this.signMat.emissiveIntensity = 1.1 + this.game.gfx.night * 0.4;
    const dim = !this.open();
    if (dim !== this.dimmed) {
      this.dimmed = dim;
      if (this.kitMat) this.kitMat.color.setScalar(dim ? 0.3 : 1);
    }
    if (this.guardActive) { this.updateGuard(dt); return; }
    if (Math.hypot(p.x - CX, p.z - CZ) > 600 || this.game.player.vehicle) { this.hint.style.opacity = '0'; return; }
    if (!this.open()) {
      this.hint.textContent = 'BAYLINE PRIMARY — CLOSED (07:00-17:00)';
      this.hint.style.opacity = Math.hypot(p.x - CX, p.z - CZ) < 60 ? '1' : '0';
      return;
    }
    const nearGuard = this.dist(GUARD.x, GUARD.z) < 3.2;
    const nearLunch = this.dist(this.lunchPos.x, this.lunchPos.z) < 2.6;
    this.hint.textContent = nearGuard ? 'E — Crossing-guard shift (3 min, 6 crossings)' : nearLunch ? 'E — Lunch · 8 dollars · +20 HP' : '';
    this.hint.style.opacity = this.hint.textContent ? '1' : '0';
    if (!this.game.input.pressed('KeyE')) return;
    if (nearGuard) this.startGuard();
    else if (nearLunch) {
      if (this.game.time < this.lunchUntil) this.game.bus.emit('toast', { big: 'LUNCH COUNTER', small: 'Last meal was just a minute ago' });
      else if (this.game.player.cash < 8) this.game.bus.emit('toast', { big: 'LUNCH COUNTER', small: 'A meal is 8 dollars' });
      else {
        this.game.bus.emit('cash', { amount: -8, reason: 'school lunch' });
        this.game.player.health = Math.min(100, this.game.player.health + 20);
        this.lunchUntil = this.game.time + 60;
        this.game.bus.emit('toast', { big: 'SCHOOL LUNCH', small: '+20 HP - back to class!' });
      }
    }
  }
}

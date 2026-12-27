/**
 * S122 - The Bayline Community Hall: a 22 x 13 m walk-in youth hall at block centre (-41, -287) in Crown Heights,
 * north door at (-41, -295) facing -z. Built on the Room / INTERIORS pattern (id 'communityhall'), so InteriorLife
 * opens the door and portal-culls the room. Inside: a pool table, 2 homework tables with lamps, a stage with folding
 * chairs, a kitchen counter, a noticeboard wall and a coat rack; 1 warden and 8 teenagers.
 * DO: E at the pool table for a 3-ball timing run (A/D aim, hold E to charge, release to pot; 3 pots pays 30 dollars);
 * E at a homework table for a 5-minute tutoring shift (help 6 kids in order, hold E 2 s, wrong answer resets the kid,
 * pays 120-250 dollars); E at the kitchen counter for a 6 dollar snack restoring 10 HP. Open 14:00-22:00.
 * debug() for the on-air test.
 */
import * as THREE from 'three';
import type { Game, System } from '../core/Game';
import { Room, doorMaterial, pane, glowPanel } from './Interiors';
import { DressKit, sharedDressMaterial } from './DressKit';
import { roomShell } from './RoomShell';
import { canvasTex } from './Materials';
import { mats } from '../render/Mats';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = -41, CZ = -287;
const W = 22, D = 13, FY = 0.18, H = 3.6, HW = W / 2, HD = D / 2;
const WOOD = 0x7a5a38, WOOD_D = 0x543e24, CREAM = 0xf0e8d4, PALE = 0xd8cbb0, FELT = 0x2e7a4a, FELT_D = 0x1e5a34;
const RED = 0x9a3030, BLUE = 0x2f4a6d, GOLD = 0xc9a24a, TEAL = 0x2a6a6a, STEEL = 0x9aa2a8, PURPLE = 0x6a4a8a;
const ANSWERS = ['2 x 3 = 6', '7 + 5 = 12', '9 - 4 = 5', '3 x 4 = 12', '8 + 6 = 14', '5 x 5 = 25', '10 - 3 = 7', '6 + 6 = 12', '4 x 3 = 12'];
const SHIFT_TIME = 300, KIDS = 6;

interface Person { model: CharacterModel; phase: number; kind: 'warden' | 'pool' | 'homework' | 'stage'; }

export class RoomCommunityHall implements System {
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
  private teens: CharacterModel[] = [];
  private poolPos = { x: CX - 6.5, z: CZ - 1.5 };
  private homeSpots = [{ x: CX + 5.5, z: CZ - 3 }, { x: CX + 5.5, z: CZ + 2.5 }];
  private kidSpots: { x: number; z: number }[] = [];
  private kitchenPos = { x: CX - 5.5, z: CZ + HD - 1.6 };
  private balls: THREE.Mesh[] = [];
  private cue!: THREE.Mesh;
  private marker!: THREE.Mesh;
  private mode: 'none' | 'pool' | 'tutor' = 'none';
  private mLeft = 0;
  private idx = 0;
  private sel = 0;
  private targets: number[] = [];
  private holdT = 0;
  private startX = 0;
  private startZ = 0;
  private aim = 0;
  private power = 0;
  private powerDir = 1;
  private prevE = false;
  private pots = 0;
  private shots = 0;
  private ballTarget = 0;
  private tutored = 0;
  private snackReady = 0;
  private visible = false;
  private dimmed = false;
  private lastBody = '';

  constructor(private game: Game) {
    (game as any).communityHall = this;
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffe9b8;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    this.panel = document.createElement('div');
    this.panel.style.cssText = 'position:fixed;left:50%;bottom:132px;transform:translateX(-50%);width:460px;background:rgba(20,16,8,.92);border:1px solid #c9a24a;border-radius:10px;padding:12px 16px;color:#ffe9b8;font-family:Rajdhani,sans-serif;z-index:35;display:none;box-shadow:0 0 26px rgba(201,162,74,.35)';
    this.pTitle = document.createElement('div');
    this.pTitle.style.cssText = 'font-size:22px;font-weight:800;letter-spacing:2px;color:#f4d47a;text-align:center';
    this.pBody = document.createElement('div');
    this.pBody.style.cssText = 'font-size:16px;text-align:center;margin-top:4px;min-height:22px';
    this.pFill = document.createElement('div');
    this.pFill.style.cssText = 'height:100%;width:100%;background:linear-gradient(90deg,#8a6d2e,#f4d47a)';
    this.pMark = document.createElement('div');
    this.pMark.style.cssText = 'position:absolute;top:-2px;bottom:-2px;width:4px;background:#fff;box-shadow:0 0 8px #fff;display:none';
    const bar = document.createElement('div');
    bar.style.cssText = 'position:relative;height:14px;margin-top:10px;background:#332810;border:1px solid #c9a24a;border-radius:7px;overflow:hidden';
    bar.append(this.pFill, this.pMark);
    this.panel.append(this.pTitle, this.pBody, bar);
    (document.getElementById('ui') ?? document.body).appendChild(this.panel);
    this.build();
    this.buildPeople();
  }

  debug() {
    return {
      active: this.open(), visible: this.visible, x: CX, z: CZ, teens: this.teens.length,
      tutoring: this.mode === 'tutor', mode: this.mode, kid: this.idx, tutored: this.tutored,
      pots: this.pots, shots: this.shots, tod: +this.game.gfx.timeOfDay.toFixed(2),
    };
  }

  private X(u: number) { return CX + u; }
  private Z(v: number) { return CZ + v; }
  private open() { const h = this.game.gfx.timeOfDay; return h >= 14 && h < 22; }
  private dist(x: number, z: number) { const p = this.game.player.position; return Math.hypot(p.x - x, p.z - z); }

  private build() {
    const root = new THREE.Group(); root.name = 'communityhall-root'; this.game.gfx.scene.add(root);
    const r = new Room('Community Hall', this.game.world, root, 0xffe8c0);
    this.room = r;
    const k = r.kit;
    for (let i = 0; i < 22; i++) for (let j = 0; j < 13; j++)
      k.box(this.X(-HW + 0.5 + i), FY, this.Z(-HD + 0.5 + j), 1, 0.02, 1, (i + j) % 2 ? 0xb09a72 : 0x8f7a58, 0, 0, 4);
    k.box(CX, FY, this.Z(HD), W, H, 0.15, PALE);
    r.solid(CX, FY, this.Z(HD), HW, H / 2, 0.08);
    for (const s of [-1, 1]) { k.box(this.X(s * HW), FY, CZ, 0.15, H, D, PALE); r.solid(this.X(s * HW), FY, CZ, 0.08, H / 2, HD); }
    for (const s of [-1, 1]) {
      k.box(this.X(s * 7.4), FY, this.Z(-HD), 7.6, H, 0.15, PALE);
      r.solid(this.X(s * 7.4), FY, this.Z(-HD), 3.8, H / 2, 0.08);
      if (s > 0) { k.box(this.X(s * 7.4), FY + 1.05, this.Z(-HD), 3.2, 0.05, 0.05, GOLD, 0, 1.2); pane(r.ext, this.X(s * 7.4), FY + 1.1, this.Z(-HD), 3.2, 1.4, 0.03, 'hall-glass-n'); r.window(this.X(s * 7.4), FY + 1.8, this.Z(-HD), 0, -1, 1.6); }
    }
    k.box(CX, FY + 2.3, this.Z(-HD), 2.6, H - 2.3, 0.15, PALE);
    r.solid(CX, FY + 2.3, this.Z(-HD), 1.3, (H - 2.3) / 2, 0.08);
    r.window(this.X(-HW), FY + 2.3, this.Z(0), -1, 0, 1.3);
    pane(r.ext, this.X(-HW), FY + 1.6, this.Z(0), 0.05, 1.4, 2.6, 'hall-glass-w');
    r.impostor(glowPanel(this.X(-HW - 0.2), FY + 1.6, this.Z(0), 0.05, 1.4, 2.6, 0xffe0a0, 'hall-impostor'));
    r.ceiling(CX - HW, CZ - HD, CX + HW, CZ + HD, FY + H, 0xf4f0e0, true);
    for (const u of [-7, -2, 3, 8]) for (const v of [-3.5, 3.5]) r.panel(this.X(u), FY + H, this.Z(v), 1.6, 0.7, 4.4);
    for (const [u, v] of [[-6.5, -1.5], [5.5, -3], [5.5, 2.5], [-5.5, 4.5]] as [number, number][]) r.pendant(this.X(u), FY + H, this.Z(v), 0.55, WOOD_D, 3.6);
    this.buildPool(r);
    this.buildHomework(r);
    this.buildStage(r);
    this.buildKitchen(r);
    this.buildNoticeCoat(r);
    r.door('swing', CX, FY, this.Z(-HD), 0, -1, 2.4, 2.5, doorMaterial(), 0x2e7a4a);
    r.tick = (t, dt) => this.tickRoom(t, dt);
    r.finish(new THREE.Vector3(CX - HW, FY, CZ - HD), new THREE.Vector3(CX + HW, FY + H, CZ + HD),
      { x: this.X(-5), y: FY, z: this.Z(4), yaw: Math.PI }, { x: CX, z: this.Z(-HD), nx: 0, nz: -1, dist: 35 });
    this.room.group.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh && !this.kitMat && m.name.startsWith('interior-Community Hall@')) this.kitMat = m.material as THREE.MeshStandardMaterial;
    });
    const ex = new DressKit(256);
    ex.box(CX, FY + H, CZ, W + 0.3, 0.12, D + 0.3, 0x4a4238);
    for (const s of [-1, 1]) { ex.box(this.X(s * (HW + 0.05)), FY + H + 0.12, CZ, 0.2, 0.45, D + 0.3, WOOD_D); ex.box(CX, FY + H + 0.12, this.Z(s * (HD + 0.05)), W + 0.3, 0.45, 0.2, WOOD_D); }
    roomShell(r, ex, 0xd8cbb0, false, 2);
    ex.flush(r.ext, 'communityhall-shell', sharedDressMaterial(), 420, true);
    const signTex = canvasTex(640, 80, (g) => {
      g.fillStyle = '#1c2a1c'; g.fillRect(0, 0, 640, 80);
      g.font = 'bold 40px Rajdhani, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.shadowColor = '#7af0a8'; g.shadowBlur = 16; g.fillStyle = '#d8ffe8'; g.fillText('COMMUNITY HALL', 320, 42);
    });
    this.signMat = new THREE.MeshStandardMaterial({ map: signTex, emissiveMap: signTex, emissive: 0xffffff, emissiveIntensity: 1.3, roughness: 0.4 });
    const sign = new THREE.Mesh(new THREE.PlaneGeometry(10, 1.25), this.signMat);
    sign.position.set(CX, FY + H + 0.65, this.Z(-HD) - 0.12); sign.name = 'communityhall-sign';
    sign.rotation.y = Math.PI; r.ext.add(sign);
  }

  private buildPool(r: Room) {
    const k = r.kit, px = this.poolPos.x, pz = this.poolPos.z;
    k.box(px, FY, pz, 3.4, 0.85, 2, WOOD_D);
    k.box(px, FY + 0.85, pz, 3.4, 0.1, 2, FELT);
    for (const [dx, dz] of [[-1.55, -0.85], [1.55, -0.85], [-1.55, 0.85], [1.55, 0.85]] as [number, number][]) k.box(px + dx, FY + 0.92, pz + dz, 0.28, 0.12, 0.28, 0x111111);
    k.box(px, FY + 0.92, pz - 1.02, 3.4, 0.12, 0.1, WOOD); k.box(px, FY + 0.92, pz + 1.02, 3.4, 0.12, 0.1, WOOD);
    k.box(px - 1.72, FY + 0.92, pz, 0.1, 0.12, 2, WOOD); k.box(px + 1.72, FY + 0.92, pz, 0.1, 0.12, 2, WOOD);
    r.solid(px, FY, pz, 1.7, 0.45, 1);
    const cols = [0xffffff, RED, BLUE, GOLD];
    for (let i = 0; i < 3; i++) {
      const m = new THREE.Mesh(new THREE.SphereGeometry(0.11, 12, 8), mats.std({ color: cols[i], roughness: 0.3 }));
      m.position.set(px - 0.8 + i * 0.5, FY + 1.03, pz - 0.3 + (i % 2) * 0.35); m.name = `hall-ball-${i}`;
      this.room.group.add(m); this.balls.push(m);
    }
    this.cue = new THREE.Mesh(new THREE.CylinderGeometry(0.02, 0.03, 1.4, 8), mats.std({ color: WOOD, roughness: 0.5 }));
    this.cue.rotation.z = Math.PI / 2; this.cue.position.set(px - 2.6, FY + 1.0, pz + 0.6); this.cue.name = 'hall-cue';
    this.room.group.add(this.cue);
    this.marker = new THREE.Mesh(new THREE.TorusGeometry(0.5, 0.045, 8, 24), mats.std({ color: GOLD, emissive: GOLD, emissiveIntensity: 1.2, roughness: 0.4 }));
    this.marker.rotation.x = Math.PI / 2; this.marker.position.set(px, FY + 0.06, pz); this.marker.name = 'hall-marker';
    this.room.group.add(this.marker);
    r.look(px + 2.1, FY, pz, -Math.PI / 2);
  }

  private buildHomework(r: Room) {
    const k = r.kit;
    for (const s of this.homeSpots) {
      k.box(s.x, FY, s.z, 3.6, 0.08, 1.2, WOOD);
      for (const dx of [-1.6, 1.6]) for (const dz of [-0.45, 0.45]) k.box(s.x + dx, FY, s.z + dz, 0.09, 0.8, 0.09, WOOD_D);
      k.box(s.x + 0.9, FY + 0.08, s.z - 0.2, 0.6, 0.06, 0.45, 0xffe8b8, 0, 1.2);
      k.box(s.x - 1.1, FY + 0.08, s.z + 0.25, 0.5, 0.1, 0.4, 0xd8f0ff, 0, 0.8);
      r.solid(s.x, FY, s.z, 1.8, 0.45, 0.6);
      r.seat(s.x - 1.2, FY, s.z + 1.1, Math.PI); r.seat(s.x + 1.2, FY, s.z + 1.1, Math.PI);
      r.seat(s.x - 1.2, FY, s.z - 1.1, 0); r.seat(s.x + 1.2, FY, s.z - 1.1, 0);
      r.look(s.x + 2.2, FY, s.z, -Math.PI / 2);
    }
    const offsets: [number, number][] = [[-1.2, 1.3], [1.2, 1.3], [-1.2, -1.3], [1.2, -1.3], [0, 1.6], [0, -1.6]];
    let ki = 0;
    for (const s of this.homeSpots) for (const [ox, oz] of offsets.slice(0, 3)) this.kidSpots.push({ x: s.x + ox, z: s.z + oz });
    while (this.kidSpots.length < KIDS) this.kidSpots.push({ x: this.homeSpots[ki % 2].x, z: this.homeSpots[ki % 2].z + 1.7 }); ki++;
  }

  private buildStage(r: Room) {
    const k = r.kit, sx = this.X(6.5), sz = this.Z(-4.2);
    k.box(sx, FY, sz, 6, 0.25, 3.4, WOOD_D);
    for (const dx of [-2.6, 2.6]) k.box(sx + dx, FY + 0.25, sz - 1.5, 0.35, 2.2, 0.35, RED);
    k.box(sx, FY + 2.3, sz - 1.6, 6.2, 0.06, 0.06, GOLD, 0, 1.4);
    k.box(sx, FY + 1.6, sz - 1.6, 6.2, 1.3, 0.05, RED, 0, 0.5);
    for (let i = 0; i < 5; i++) { k.box(sx - 2.4 + i * 1.2, FY, sz + 2.3, 0.55, 0.5, 0.5, STEEL); k.box(sx - 2.4 + i * 1.2, FY + 0.5, sz + 2.3, 0.55, 0.05, 0.5, WOOD); }
    r.solid(sx, FY, sz, 3, 0.15, 1.7);
    r.look(sx, FY, sz + 1.9, Math.PI);
  }

  private buildKitchen(r: Room) {
    const k = r.kit, kx = this.kitchenPos.x, kz = this.kitchenPos.z;
    k.box(kx, FY, kz, 4.4, 0.95, 0.9, STEEL);
    k.box(kx, FY + 0.95, kz, 4.6, 0.06, 1.0, WOOD);
    k.box(kx - 1.4, FY + 1.05, kz, 0.5, 0.3, 0.4, RED); k.box(kx + 0.4, FY + 1.05, kz, 0.45, 0.25, 0.4, TEAL);
    k.box(kx + 1.5, FY + 1.05, kz, 0.6, 0.4, 0.5, PURPLE);
    k.prism(kx - 1.6, FY + 0.95, kz + 0.55, 0.16, 0.3, STEEL, 6);
    r.solid(kx, FY, kz, 2.2, 0.5, 0.45);
    for (let i = 0; i < 3; i++) { k.prism(kx - 1.5 + i * 1.5, FY, kz - 1.15, 0.18, 0.55, WOOD_D, 8); k.box(kx - 1.5 + i * 1.5, FY + 0.55, kz - 1.15, 0.4, 0.05, 0.4, WOOD); }
    r.seat(kx - 1.5, FY, kz - 1.15, Math.PI); r.look(kx + 2.6, FY, kz, -Math.PI / 2);
  }

  private buildNoticeCoat(r: Room) {
    const k = r.kit;
    for (let i = 0; i < 6; i++) {
      k.box(this.X(HW - 0.12), FY + 1.2 + (i % 3) * 0.7, this.Z(-3.5 + Math.floor(i / 3) * 3.4), 0.05, 0.55, 0.8, [0xffe8b8, 0xd8f0ff, 0xffd0c8, GOLD][i % 4], 0, 0.9);
      k.box(this.X(HW - 0.12), FY + 2.4, this.Z(-3.5 + Math.floor(i / 3) * 3.4), 0.05, 0.4, 1.4, WOOD_D);
    }
    const rx = this.X(-2.6), rz = this.Z(-HD + 0.7);
    k.box(rx, FY, rz, 0.12, 1.9, 0.12, WOOD_D); k.box(rx + 0.5, FY + 1.85, rz, 1.1, 0.08, 0.08, WOOD_D);
    for (let i = 0; i < 4; i++) { k.prism(rx - 0.4 + i * 0.3, FY + 1.1, rz, 0.16, 0.75, [BLUE, RED, GREEN0(), TEAL][i], 8); }
    r.solid(rx, FY, rz, 0.1, 0.95, 0.1);
    function GREEN0() { return 0x3f8a4a; }
  }

  private person(def: typeof MODELS.man, female: boolean, x: number, z: number, yaw: number, kind: Person['kind']): CharacterModel {
    const m = new CharacterModel(def);
    m.applyLook(randomLook('casual', female, () => 0.2 + this.people.length * 0.13));
    m.object.position.set(x, FY, z);
    m.object.rotation.y = yaw;
    m.object.visible = false;
    this.room.group.add(m.object);
    m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
    this.people.push({ model: m, phase: this.people.length * 1.37, kind });
    return m;
  }

  private buildPeople() {
    this.person(MODELS.man, false, this.kitchenPos.x + 2.2, this.kitchenPos.z - 1, -Math.PI / 2, 'warden');
    this.person(MODELS.man, false, this.poolPos.x + 2.1, this.poolPos.z, -Math.PI / 2, 'pool');
    this.person(MODELS.woman, true, this.poolPos.x - 2.1, this.poolPos.z, Math.PI / 2, 'pool');
    this.person(MODELS.woman, true, this.X(5.5), this.Z(-3) + 1.3, Math.PI, 'homework');
    this.person(MODELS.man, false, this.X(5.5), this.Z(-3) - 1.3, 0, 'homework');
    this.person(MODELS.woman, true, this.X(5.5), this.Z(2.5) + 1.3, Math.PI, 'homework');
    this.person(MODELS.man, false, this.X(5.5), this.Z(2.5) - 1.3, 0, 'homework');
    this.person(MODELS.man, false, this.X(6.5), this.Z(-2.6), Math.PI, 'stage');
    this.person(MODELS.woman, true, this.X(7.8), this.Z(-1.4), Math.PI, 'stage');
    this.teens = this.people.slice(1).map((p) => p.model);
  }

  private tickRoom(t: number, dt: number) {
    const open = this.open();
    for (const p of this.people) {
      p.model.object.visible = open;
      if (!open) continue;
      p.model.update(dt);
      const o = p.model.object;
      if (p.kind === 'pool') o.rotation.y = Math.sin(t * 1.1 + p.phase) * 0.15 + (p.phase > 2 ? -Math.PI / 2 : Math.PI / 2);
      else if (p.kind === 'homework') o.position.y = FY + Math.abs(Math.sin(t * 0.7 + p.phase)) * 0.02;
      else if (p.kind === 'stage') o.rotation.y = Math.PI + Math.sin(t * 0.5 + p.phase) * 0.3;
      else o.rotation.y = -Math.PI / 2 + Math.sin(t * 0.6 + p.phase) * 0.15;
    }
    if (this.marker) {
      if (this.mode === 'tutor') {
        const s = this.kidSpots[this.idx]; this.marker.position.set(s.x, FY + 0.06, s.z); this.marker.visible = true;
        const sc = 1 + Math.sin(t * 4) * 0.12; this.marker.scale.set(sc, sc, sc);
      } else if (this.mode === 'pool') { this.marker.position.set(this.poolPos.x + Math.cos(this.aim) * 1.1, FY + 1.02, this.poolPos.z + Math.sin(this.aim) * 0.55); this.marker.visible = true; }
      else this.marker.visible = false;
    }
    if (this.cue) this.cue.rotation.y = -this.aim;
  }

  private show(title: string, mark: boolean) {
    this.pTitle.textContent = title; this.pMark.style.display = mark ? 'block' : 'none';
    this.panel.style.display = 'block'; this.hint.style.opacity = '0';
  }
  private endMode(pay: boolean) {
    if (this.mode === 'tutor' && pay) {
      const gain = 120 + Math.round(130 * (this.mLeft / SHIFT_TIME));
      this.game.bus.emit('cash', { amount: gain, reason: 'community hall tutoring' });
      this.game.bus.emit('toast', { big: 'ALL SIX KIDS HELPED', small: `Shift done in ${Math.round(SHIFT_TIME - this.mLeft)} s - +${gain} dollars` });
    } else if (this.mode === 'tutor') {
      this.game.bus.emit('toast', { big: 'TUTORING ENDED', small: 'No pay - the kids are still stuck' });
    }
    this.mode = 'none'; this.lastBody = ''; this.panel.style.display = 'none';
  }

  private updatePool(dt: number) {
    const eNow = this.game.input.down('KeyE');
    if (this.game.input.pressed('KeyA')) this.aim += 0.35;
    if (this.game.input.pressed('KeyD')) this.aim -= 0.35;
    if (eNow && !this.prevE) { this.power = 0; this.powerDir = 1; }
    if (eNow) {
      this.power += this.powerDir * dt * 1.4;
      if (this.power >= 1) { this.power = 1; this.powerDir = -1; }
      if (this.power <= 0) { this.power = 0; this.powerDir = 1; }
    } else if (this.prevE && this.shots > 0 || (this.prevE && this.power > 0)) {
      this.fire();
    }
    this.prevE = eNow;
    if (this.shots >= 6 && this.pots < 3) {
      this.game.bus.emit('toast', { big: 'OUT OF BALLS', small: `Only ${this.pots} of 3 potted - no prize` });
      this.mode = 'none'; this.panel.style.display = 'none'; return;
    }
    const green = this.power >= 0.65 && this.power <= 0.9;
    const body = `BALL ${this.pots + 1}/3 POTTED - aim A/D, hold E to charge, release in the green (power ${Math.round(this.power * 100)}${green ? ' OK' : ''}) - shots ${this.shots}/6`;
    if (body !== this.lastBody) { this.pBody.textContent = body; this.lastBody = body; }
    this.pFill.style.width = `${(this.pots / 3 * 100).toFixed(1)}%`;
    this.pMark.style.left = `${(this.power * 100).toFixed(1)}%`;
  }

  private fire() {
    this.shots++;
    const diff = Math.abs(((this.aim - this.ballTarget + Math.PI * 3) % (Math.PI * 2)) - Math.PI);
    const goodPower = this.power >= 0.65 && this.power <= 0.9;
    if (diff < 0.32 && goodPower && this.pots < 3) {
      this.pots++;
      const b = this.balls[this.pots - 1];
      if (b) { b.position.set(this.poolPos.x + Math.cos(this.aim) * 1.4, FY + 1.03, this.poolPos.z + Math.sin(this.aim) * 0.85); }
      this.game.shake += 0.004;
      this.game.bus.emit('toast', { big: 'POTTED!', small: `${this.pots} of 3 balls down` });
      if (this.pots >= 3) {
        this.game.bus.emit('cash', { amount: 30, reason: 'community hall pool' });
        this.game.bus.emit('toast', { big: 'THREE DOWN', small: '+30 dollars - hall champion' });
        this.mode = 'none'; this.panel.style.display = 'none'; return;
      }
    } else {
      this.game.bus.emit('toast', { big: 'MISSED', small: diff < 0.32 ? 'Power was outside the green' : 'Aim was off the ball' });
    }
    this.ballTarget = Math.random() * Math.PI * 2;
    this.power = 0;
  }

  private updateTutor(dt: number) {
    this.mLeft -= dt;
    if (this.game.input.pressed('KeyA')) this.sel = (this.sel + 2) % 3;
    if (this.game.input.pressed('KeyD')) this.sel = (this.sel + 1) % 3;
    const spot = this.kidSpots[this.idx];
    if (spot && this.dist(spot.x, spot.z) < 2.8 && this.game.input.down('KeyE')) {
      this.holdT += dt;
      if (this.holdT >= 2) {
        this.holdT = 0;
        if (this.sel === this.targets[this.idx]) {
          this.idx++; this.tutored++;
          if (this.idx >= KIDS) { this.endMode(true); return; }
        } else {
          this.game.shake += 0.01;
          this.game.bus.emit('toast', { big: 'WRONG ANSWER', small: `That kid needed ${ANSWERS[this.targets[this.idx]]} - reset` });
        }
      }
    } else this.holdT = Math.max(0, this.holdT - dt * 2);
    const body = spot ? `KID ${this.idx + 1}/${KIDS} at (${Math.round(spot.x)}, ${Math.round(spot.z)}) - needs ${ANSWERS[this.targets[this.idx]]} (A/D pick: ${ANSWERS[this.sel]}${this.sel === this.targets[this.idx] ? ' OK' : ''}) - hold E ${Math.round(this.holdT * 50)}% - ${Math.max(0, Math.ceil(this.mLeft))} s left` : '';
    if (body !== this.lastBody) { this.pBody.textContent = body; this.lastBody = body; }
    this.pFill.style.width = `${(this.idx / KIDS * 100).toFixed(1)}%`;
    this.pMark.style.left = `${(this.holdT / 2 * 100).toFixed(1)}%`;
    if (this.mLeft <= 0 && this.mode === 'tutor') this.endMode(false);
  }

  private snack() {
    if (this.game.time < this.snackReady) return;
    if (this.game.player.cash < 6) {
      this.game.bus.emit('toast', { big: 'NOT ENOUGH CASH', small: 'The snack costs 6 dollars' });
      return;
    }
    this.game.bus.emit('cash', { amount: -6, reason: 'community hall snack' });
    this.game.player.health = Math.min(100, this.game.player.health + 10);
    this.snackReady = this.game.time + 30;
    this.game.bus.emit('toast', { big: 'SNACK TIME', small: '+10 HP - chips and juice' });
  }

  update(dt: number) {
    const p = this.game.player.position;
    this.visible = this.room.group.visible;
    if (Math.hypot(p.x - CX, p.z - CZ) < 150) this.game.frameBlips.push({ x: CX, z: CZ, color: '#7af0a8' });
    if (this.signMat) this.signMat.emissiveIntensity = 1.1 + this.game.gfx.night * 0.4;
    const dim = !this.open();
    if (dim !== this.dimmed) {
      this.dimmed = dim;
      if (this.kitMat) this.kitMat.color.setScalar(dim ? 0.35 : 1);
    }
    if (this.mode !== 'none') {
      if (!this.open() || Math.hypot(p.x - this.startX, p.z - this.startZ) > 8) { if (this.mode === 'tutor') this.endMode(false); else { this.mode = 'none'; this.panel.style.display = 'none'; } return; }
      if (this.mode === 'pool') this.updatePool(dt);
      else this.updateTutor(dt);
      return;
    }
    if (Math.hypot(p.x - CX, p.z - CZ) > 600 || this.game.player.vehicle) { this.hint.style.opacity = '0'; return; }
    if (!this.open()) {
      this.hint.textContent = 'COMMUNITY HALL - CLOSED (14:00-22:00)';
      this.hint.style.opacity = Math.hypot(p.x - CX, p.z - CZ) < 60 ? '1' : '0';
      return;
    }
    const nearPool = this.dist(this.poolPos.x, this.poolPos.z) < 3.4;
    const nearHome = this.homeSpots.find((s) => this.dist(s.x, s.z) < 3);
    const nearKitchen = this.dist(this.kitchenPos.x, this.kitchenPos.z) < 2.8;
    this.hint.textContent = nearPool ? 'E - Pool: 3 balls, pot them all for 30 dollars' : nearHome ? 'E - Tutoring shift: help 6 kids, 120-250 dollars' : nearKitchen ? (this.game.time < this.snackReady ? 'Kitchen snack cooling down...' : 'E - Kitchen snack: 6 dollars, +10 HP') : '';
    this.hint.style.opacity = this.hint.textContent ? '1' : '0';
    if (!this.game.input.pressed('KeyE')) return;
    if (nearPool) {
      this.mode = 'pool'; this.pots = 0; this.shots = 0; this.power = 0; this.prevE = false;
      this.ballTarget = Math.random() * Math.PI * 2; this.startX = this.poolPos.x; this.startZ = this.poolPos.z;
      for (const b of this.balls) b.visible = true;
      this.show('POOL - 3 BALLS', true); this.pBody.textContent = 'Aim with A/D, hold E to charge';
    } else if (nearHome) {
      this.mode = 'tutor'; this.mLeft = SHIFT_TIME; this.idx = 0; this.sel = 0; this.holdT = 0;
      this.startX = nearHome.x; this.startZ = nearHome.z;
      this.targets = []; for (let i = 0; i < KIDS; i++) this.targets.push(Math.floor(Math.random() * 3));
      this.show('TUTORING SHIFT', true); this.pBody.textContent = 'Help 6 kids in order';
    } else if (nearKitchen) this.snack();
  }
}

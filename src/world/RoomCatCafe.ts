/**
 * S156 - The Claw and Cat Cafe: a 16 x 12 m walk-in cafe at
 * (316, -520), north door at (316, -528) facing -z. Room / INTERIORS
 * pattern (id 'catcafe'), so InteriorLife opens the door and portal-culls.
 * Inside: 6 cat-condo shelves, a scratching-post corner, a sunny window
 * bench, a tea counter and an adoption desk, 12 instanced resident cats
 * (distinct coats, perch / floor idle, tail flicks) and 1 owner plus
 * 6 visitors. DO: E at the tea counter for an 8 dollar cat-tea (+15 HP);
 * E near a cat buys 5 dollars of treats and starts a feather-play round -
 * hold E for 3 s while it bats, 3 good plays in 2 minutes pays 40-80
 * dollars; E at the adoption desk meets a visiting cat for 10 dollars
 * (persisted in localStorage 'havocbay-cafecat'). Open 09:00-21:00.
 * debug() for the on-air test.
 */
import * as THREE from 'three';
import { mats } from '../render/Mats';
import type { Game, System } from '../core/Game';
import { Room, doorMaterial, pane, glowPanel } from './Interiors';
import { DressKit, sharedDressMaterial } from './DressKit';
import { roomShell } from './RoomShell';
import { canvasTex, mergeGeos } from './Materials';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { dress, type Herd } from '../render/AnimalKit';

const CX = 316, CZ = -520;
const W = 16, D = 12, FY = 0.18, H = 3.4;
const HW = W / 2, HD = D / 2;
const WOOD = 0x8a6a44, WOOD_D = 0x5f452a, CREAM = 0xf0e6d2, PAINT = 0xe8d8c0;
const TEAL = 0x2e7d7a, PINK = 0xe88aa0, GOLD = 0xd8a840;
const TEA_PRICE = 8, TREAT_PRICE = 5, ADOPT_PRICE = 10;
const PLAY_WINDOW = 120, PLAY_HOLD = 3;
const COATS = [0xe8873a, 0x23232a, 0x9aa4b0, 0xf4e8d4, 0xc98d4e, 0x6a5a48, 0x4a6a8a, 0xd8d0c0];
const NAMES = ['Miso', 'Pip', 'Sable', 'Noodle', 'Fig', 'Wren', 'Biscuit', 'Pesto', 'Maple', 'Inky', 'Toast', 'Yuzu'];

interface Person { model: CharacterModel; phase: number; kind: 'owner' | 'visitor'; s: number }
interface Cat { x: number; y: number; z: number; yaw: number; phase: number; perch: boolean }

export class RoomCatCafe implements System {
  private realHerd: Herd | null = null; // real animals, see docs/COOKBOOK.md R24
  private room!: Room;
  private hint: HTMLDivElement;
  private panel: HTMLDivElement;
  private pTitle: HTMLDivElement;
  private pBody: HTMLDivElement;
  private pFill: HTMLDivElement;
  private signMat!: THREE.MeshStandardMaterial;
  private kitMat: THREE.MeshStandardMaterial | null = null;
  private people: Person[] = [];
  private cats: Cat[] = [];
  private catMesh!: THREE.InstancedMesh;
  private tailMesh!: THREE.InstancedMesh;
  private feather!: THREE.Group;
  private featherPos = { x: CX, y: FY + 1, z: CZ };
  private counterPos = { x: CX + 6.4, z: CZ - 1.6 };
  private deskPos = { x: CX + 5.2, z: CZ - 5.0 };
  private teaCd = 0;
  private playOn = false;
  private playLeft = 0;
  private plays = 0;
  private holdT = 0;
  private visible = false;
  private dimmed = false;
  private lastBody = '';
  private dummy = new THREE.Object3D();
  private col = new THREE.Color();

  constructor(private game: Game) {
    (game as any).catCafe = this;
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffe9c8;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    this.panel = document.createElement('div');
    this.panel.style.cssText = 'position:fixed;left:50%;bottom:132px;width:420px;background:rgba(32,20,10,.92);border:1px solid #e8a840;border-radius:10px;padding:12px 16px;color:#ffe9c8;font-family:Rajdhani,sans-serif;z-index:35;display:none;box-shadow:0 0 26px rgba(232,168,64,.35)';
    this.pTitle = document.createElement('div');
    this.pTitle.style.cssText = 'font-size:22px;font-weight:800;letter-spacing:2px;color:#ffc86a;text-align:center';
    this.pBody = document.createElement('div');
    this.pBody.style.cssText = 'font-size:16px;text-align:center;margin-top:4px;min-height:22px';
    this.pFill = document.createElement('div');
    this.pFill.style.cssText = 'height:100%;width:100%;background:linear-gradient(90deg,#e88aa0,#ffd76a)';
    const bar = document.createElement('div');
    bar.style.cssText = 'position:relative;height:14px;margin-top:10px;background:#2a1a08;border:1px solid #e8a840;border-radius:7px;overflow:hidden';
    bar.appendChild(this.pFill);
    this.panel.append(this.pTitle, this.pBody, bar);
    (document.getElementById('ui') ?? document.body).appendChild(this.panel);
    this.build();
    this.buildPeople();
  }

  debug() {
    let adopted = '';
    try { adopted = localStorage.getItem('havocbay-cafecat') ?? ''; } catch { adopted = ''; }
    return { active: this.open(), visible: this.visible, x: CX, z: CZ, cats: this.cats.length, playing: this.playOn, plays: this.plays, adopted, tod: +this.game.gfx.timeOfDay.toFixed(2) };
  }

  private X(u: number) { return CX + u; }
  private Z(v: number) { return CZ + v; }
  private open() { const h = this.game.gfx.timeOfDay; return h >= 9 && h < 21; }
  private dist(x: number, z: number) { const p = this.game.player.position; return Math.hypot(p.x - x, p.z - z); }

  private build() {
    const root = new THREE.Group(); root.name = 'catcafe-root'; this.game.gfx.scene.add(root);
    const r = new Room('catcafe', this.game.world, root, 0xffe2b0);
    this.room = r;
    const k = r.kit;
    // warm plank floor
    for (let i = 0; i < 16; i++) for (let j = 0; j < 12; j++)
      k.box(this.X(-HW + 0.4 + i * 1.0), FY, this.Z(-HD + 0.4 + j * 1.0), 1.0, 0.02, 1.0, (i + j) % 3 === 0 ? 0xa8845c : 0xb89068, 0, 0, 4);
    // north wall with door gap + glass, south wall, side walls
    k.box(this.X(-5.4), FY, this.Z(-HD), 6.1, H, 0.15, PAINT);
    k.box(this.X(5.4), FY, this.Z(-HD), 6.1, H, 0.15, PAINT);
    k.box(CX, FY + 2.6, this.Z(-HD), 2.2, H - 2.6, 0.15, PAINT);
    r.solid(this.X(-5.4), FY, this.Z(-HD), 3.05, H / 2, 0.08);
    r.solid(this.X(5.4), FY, this.Z(-HD), 3.05, H / 2, 0.08);
    r.solid(CX, FY + 2.6, this.Z(-HD), 1.1, (H - 2.6) / 2, 0.08);
    for (const s of [-1, 1]) {
      k.box(this.X(s * 4.6), FY, this.Z(-HD), 2.2, 1.1, 0.15, PAINT);
      k.box(this.X(s * 4.6), FY + 2.4, this.Z(-HD), 2.2, H - 2.4, 0.15, PAINT);
      pane(r.ext, this.X(s * 4.6), FY + 1.1, this.Z(-HD), 2.2, 1.3, 0.03, 'catcafe-glass');
      r.window(this.X(s * 4.6), FY + 1.75, this.Z(-HD), 0, -1, 1.1);
      r.impostor(glowPanel(this.X(s * 4.6), FY + 1.1, this.Z(-HD - 0.25), 2.2, 1.3, 0.02, 0xffd9a0, 'catcafe-impostor'));
    }
    k.box(CX, FY, this.Z(HD), W, H, 0.15, PAINT);
    r.solid(CX, FY, this.Z(HD), HW, H / 2, 0.08);
    for (const s of [-1, 1]) {
      k.box(this.X(s * HW), FY, CZ, 0.15, H, D, PAINT);
      r.solid(this.X(s * HW), FY, CZ, 0.08, H / 2, HD);
    }
    r.wallX(-HW, HW, this.Z(HD) - 0.1, FY, FY + H, CREAM, -1, 0x6a5138);
    r.ceiling(-HW, -HD, HW, HD, FY + H, 0xf6efe2);
    for (const [u, v] of [[-6, -3], [-2, -3], [2, -3], [6, -3], [-6, 3], [-2, 3], [2, 3], [6, 3]] as [number, number][]) r.panel(this.X(u), FY + H, this.Z(v));
    // ---- 6 cat-condo shelves on the west wall ----
    for (let i = 0; i < 3; i++) for (let j = 0; j < 2; j++) {
      const x = this.X(-HW + 0.55), z = this.Z(-3.2 + j * 6.4);
      k.box(x, FY + 0.7 + i * 0.85, z, 0.85, 0.09, 2.6, WOOD);
      k.box(x - 0.4, FY + 0.7 + i * 0.85, z - 1.3, 0.85, 0.09, 0.1, WOOD_D);
      k.box(x - 0.4, FY + 0.7 + i * 0.85, z + 1.3, 0.85, 0.09, 0.1, WOOD_D);
      k.box(x - 0.4, FY + 1.1 + i * 0.85, z - 1.3, 0.85, 0.8, 0.1, WOOD_D);
      k.box(x - 0.4, FY + 1.1 + i * 0.85, z + 1.3, 0.85, 0.8, 0.1, WOOD_D);
      k.lump(x, FY + 0.78 + i * 0.85, z, 0.34, 0.09, 0.8, i % 2 ? PINK : TEAL, 0, 0.4);
      r.solid(x, FY + 0.7 + i * 0.85, z, 0.42, 0.05, 1.3);
    }
    // ---- scratching-post corner (south-west) ----
    const scx = this.X(-6.6), scz = this.Z(4.4);
    k.prism(scx, FY + 0.8, scz, 0.16, 1.6, 0xc9a86a, 8);
    k.box(scx, FY, scz, 0.7, 0.1, 0.7, WOOD_D);
    k.prism(scx + 1.1, FY + 0.45, scz, 0.13, 0.9, 0xc9a86a, 8);
    k.box(scx + 1.1, FY, scz, 0.6, 0.1, 0.6, WOOD_D);
    r.solid(scx, FY, scz, 0.35, 0.8, 0.35);
    r.solid(scx + 1.1, FY, scz, 0.3, 0.45, 0.3);
    // ---- sunny window bench along the south wall ----
    k.box(CX, FY + 0.35, this.Z(HD - 0.9), 10, 0.45, 1.6, WOOD);
    k.box(CX, FY + 0.6, this.Z(HD - 0.9), 10.2, 0.08, 1.7, PINK, 0, 0.35);
    for (let i = 0; i < 5; i++) k.lump(this.X(-4 + i * 2), FY + 0.68, this.Z(HD - 0.9), 0.45, 0.14, 0.5, [TEAL, GOLD, PINK, 0x9ab86a, CREAM][i], 0, 0.3);
    r.solid(CX, FY + 0.35, this.Z(HD - 0.9), 5, 0.22, 0.8);
    // ---- tea counter (east) with tubs, cups, kettle ----
    k.box(this.counterPos.x, FY + 0.55, this.counterPos.z, 1.1, 1.1, 6.4, WOOD);
    k.box(this.counterPos.x, FY + 1.12, this.counterPos.z, 1.3, 0.08, 6.6, TEAL, 0, 0.3);
    for (let i = 0; i < 5; i++) {
      k.lump(this.counterPos.x - 0.15, FY + 1.2, this.counterPos.z - 2.4 + i * 1.2, 0.16, 0.14, 0.16, [0xff8a5a, 0x5a9a4a, 0xe88aa0, 0xffd76a, 0x7ab8e8][i], 0, 0.5);
    }
    k.prism(this.counterPos.x - 0.2, FY + 1.35, this.counterPos.z + 1.4, 0.14, 0.35, 0xb8c0c8, 8);
    r.solid(this.counterPos.x, FY + 0.55, this.counterPos.z, 0.55, 0.55, 3.2);
    r.lamp(this.counterPos.x, FY + 2.4, this.counterPos.z, 4.0);
    // ---- adoption desk (north-east) ----
    k.box(this.deskPos.x, FY + 0.5, this.deskPos.z, 2.6, 1.0, 0.9, WOOD);
    k.box(this.deskPos.x, FY + 1.02, this.deskPos.z, 2.8, 0.06, 1.0, GOLD, 0, 0.4);
    k.box(this.deskPos.x + 0.9, FY + 1.15, this.deskPos.z, 0.5, 0.25, 0.35, 0x2a4a8a, 0, 0.8);
    k.lump(this.deskPos.x - 0.8, FY + 1.1, this.deskPos.z, 0.2, 0.12, 0.2, PINK, 0, 0.6);
    r.solid(this.deskPos.x, FY + 0.5, this.deskPos.z, 1.3, 0.5, 0.45);
    // litter bowls + plant pots
    for (const [u, v] of [[-2, 1.5], [1, 1.5], [4, 3.5], [-4, -1]] as [number, number][]) {
      k.prism(this.X(u), FY + 0.06, this.Z(v), 0.22, 0.12, 0x9ab8c4, 8);
      k.lump(this.X(u) + 1.6, FY + 0.3, this.Z(v), 0.28, 0.3, 0.28, 0x9a6a3a);
      k.lump(this.X(u) + 1.6, FY + 0.75, this.Z(v), 0.4, 0.35, 0.4, 0x4aa84e);
    }
    r.door('swing', CX, FY, this.Z(-HD), 0, -1, 2.2, 2.5, doorMaterial(), TEAL);
    r.tick = (t, dt) => this.tickRoom(t, dt);
    r.finish(new THREE.Vector3(CX - HW, FY, CZ - HD), new THREE.Vector3(CX + HW, FY + H, CZ + HD),
      { x: this.counterPos.x - 1.2, y: FY, z: this.counterPos.z, yaw: -Math.PI / 2 },
      { x: CX, z: this.Z(-HD), nx: 0, nz: -1, dist: 35 });
    this.room.group.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh && !this.kitMat && m.name.startsWith('interior-catcafe@')) this.kitMat = m.material as THREE.MeshStandardMaterial;
    });
    this.buildCats();
    // feather toy: stick + fluttering feather, shown while playing
    this.feather = new THREE.Group();
    const stick = new THREE.Mesh(new THREE.CylinderGeometry(0.015, 0.015, 0.9, 5), mats.std({ color: 0x8a6a44, roughness: 0.7 }));
    stick.position.y = 0.45;
    const plume = new THREE.Mesh(new THREE.ConeGeometry(0.09, 0.4, 6), mats.std({ color: 0xe88aa0, emissive: 0xe88aa0, emissiveIntensity: 0.7, roughness: 0.6 }));
    plume.position.y = 1.05; plume.rotation.z = 0.35;
    this.feather.add(stick, plume);
    this.feather.visible = false;
    this.game.gfx.scene.add(this.feather);
    // exterior shell + neon sign
    const ex = new DressKit(256);
    ex.box(CX, FY + H + 0.1, CZ, W + 0.3, 0.14, D + 0.3, WOOD_D);
    for (const s of [-1, 1]) { ex.box(this.X(s * (HW + 0.05)), FY + H + 0.17, CZ, 0.2, 0.4, D + 0.3, TEAL); ex.box(CX, FY + H + 0.17, this.Z(s * (HD + 0.05)), W + 0.3, 0.4, 0.2, TEAL); }
    roomShell(r, ex, 0xf2c8b8, true, 1);
    ex.flush(r.ext, 'catcafe-shell', sharedDressMaterial(), 420, true);
    const signTex = canvasTex(720, 88, (g) => {
      g.fillStyle = '#241014'; g.fillRect(0, 0, 720, 88);
      g.font = 'bold 42px Rajdhani, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.shadowColor = '#ff8ab0'; g.shadowBlur = 16; g.fillStyle = '#ffe9f2'; g.fillText('THE CLAW AND CAT CAFE', 360, 46);
    });
    this.signMat = mats.unique({ map: signTex, emissive: 0xffffff, emissiveIntensity: 1.2, roughness: 0.4 }); this.signMat.emissiveMap = signTex;
    const sign = new THREE.Mesh(new THREE.PlaneGeometry(11, 1.34), this.signMat);
    sign.position.set(CX, FY + H + 0.55, this.Z(-HD) - 0.12); sign.name = 'catcafe-sign';
    sign.rotation.y = Math.PI; r.ext.add(sign);
  }

  private buildCats() {
    const geo = mergeGeos([
      new THREE.SphereGeometry(0.24, 10, 8).scale(1, 0.78, 1.35).translate(0, 0.2, 0),
      new THREE.SphereGeometry(0.16, 10, 8).translate(0, 0.34, 0.3),
      new THREE.ConeGeometry(0.06, 0.14, 5).translate(-0.1, 0.5, 0.3),
      new THREE.ConeGeometry(0.06, 0.14, 5).translate(0.1, 0.5, 0.3),
    ]);
    this.catMesh = new THREE.InstancedMesh(geo, mats.std({ roughness: 0.9 }), 12);
    this.catMesh.name = 'catcafe-cats';
    const tailGeo = new THREE.BoxGeometry(0.05, 0.05, 0.42).translate(0, 0, -0.21);
    this.tailMesh = new THREE.InstancedMesh(tailGeo, mats.std({ roughness: 0.9 }), 12);
    this.tailMesh.name = 'catcafe-tails';
    const spots: [number, number, number, boolean][] = [];
    for (let i = 0; i < 3; i++) for (let j = 0; j < 2; j++) spots.push([-HW + 0.55, FY + 1.18 + i * 0.85, -3.2 + j * 6.4, true]);
    spots.push([-4.5, FY + 0.66, HD - 0.9, true], [0, FY + 0.66, HD - 0.9, true], [4, FY + 0.66, HD - 0.9, true]);
    const floorSpots: [number, number][] = [[-3, 0.5], [-0.5, -2], [2.5, 2], [-5.5, 2.5], [1.5, -4.5], [5.5, -4]];
    for (let i = 0; i < 12; i++) {
      if (i < spots.length) { const s = spots[i]; this.cats.push({ x: this.X(s[0]), y: s[1], z: this.Z(s[2]), yaw: i % 2 ? Math.PI / 2 : -Math.PI / 2, phase: i * 1.31, perch: s[3] }); }
      else { const s = floorSpots[i - spots.length]; this.cats.push({ x: this.X(s[0]), y: FY, z: this.Z(s[1]), yaw: (i * 47) % 6.28, phase: i * 1.31, perch: false }); }
      this.catMesh.setColorAt(i, this.col.setHex(COATS[i % COATS.length]));
      this.tailMesh.setColorAt(i, this.col.setHex(COATS[i % COATS.length]));
    }
    if (this.catMesh.instanceColor) this.catMesh.instanceColor.needsUpdate = true;
    if (this.tailMesh.instanceColor) this.tailMesh.instanceColor.needsUpdate = true;
    this.room.group.add(this.catMesh, this.tailMesh);
    this.realHerd = dress(this.catMesh, 'cat', { trial: true, owner: this.room.group, sit: true, also: [this.tailMesh] });
  }

  private person(female: boolean, x: number, z: number, yaw: number, clip: 'idle' | 'walk', kind: Person['kind'], s = 0): CharacterModel {
    const m = new CharacterModel(female ? MODELS.woman : MODELS.man);
    m.applyLook(randomLook('casual', female, () => 0.2 + this.people.length * 0.13));
    m.object.position.set(x, FY, z);
    m.object.rotation.y = yaw;
    m.object.visible = false;
    this.room.group.add(m.object);
    m.whenReady.then(() => m.play(clip, 0)).catch(() => {});
    this.people.push({ model: m, phase: this.people.length * 1.37, kind, s });
    return m;
  }

  private buildPeople() {
    this.person(false, this.counterPos.x - 1.1, this.counterPos.z + 1.5, -Math.PI / 2, 'idle', 'owner');
    for (let i = 0; i < 6; i++) this.person(i % 2 === 1, 0, 0, 0, 'walk', 'visitor', i * 3.6);
  }

  private pathPos(s: number, out: { x: number; z: number; yaw: number }) {
    const x0 = -5.4, x1 = 4.6, z0 = -1.8, z1 = 3.6;
    const L1 = x1 - x0, L2 = z1 - z0, per = 2 * L1 + 2 * L2;
    s = ((s % per) + per) % per;
    if (s < L1) { out.x = x0 + s; out.z = z0; out.yaw = Math.PI / 2; }
    else if (s < L1 + L2) { out.x = x1; out.z = z0 + (s - L1); out.yaw = 0; }
    else if (s < 2 * L1 + L2) { out.x = x1 - (s - L1 - L2); out.z = z1; out.yaw = -Math.PI / 2; }
    else { out.x = x0; out.z = z1 - (s - 2 * L1 - L2); out.yaw = Math.PI; }
  }

  private tickRoom(t: number, dt: number) {
    const open = this.open();
    const out = { x: 0, z: 0, yaw: 0 };
    for (const p of this.people) {
      p.model.object.visible = open;
      if (!open) continue;
      p.model.update(dt);
      if (p.kind === 'owner') p.model.object.rotation.y += Math.sin(t * 0.4 + p.phase) * 0.002;
      else {
        p.s += dt * 0.7;
        this.pathPos(p.s, out);
        p.model.object.position.set(this.X(out.x), FY, this.Z(out.z));
        p.model.object.rotation.y = out.yaw;
      }
    }
    const show = open && Math.hypot(this.game.player.position.x - CX, this.game.player.position.z - CZ) < 600;
    this.catMesh.visible = show; this.tailMesh.visible = show;
    if (!show) return;
    for (let i = 0; i < this.cats.length; i++) {
      const c = this.cats[i];
      const bat = this.playOn && this.featherCat() === i;
      const bob = bat ? Math.abs(Math.sin(t * 9 + c.phase)) * 0.12 : Math.sin(t * 1.6 + c.phase) * 0.015;
      const wander = c.perch ? 0 : Math.sin(t * 0.22 + c.phase) * 0.5;
      this.dummy.position.set(c.x + wander * 0.3, c.y + bob, c.z + wander * 0.2);
      this.dummy.rotation.set(0, c.yaw + Math.sin(t * 0.7 + c.phase) * 0.12, 0);
      this.dummy.scale.set(1, 1, 1);
      this.dummy.updateMatrix();
      this.catMesh.setMatrixAt(i, this.dummy.matrix);
      this.dummy.position.set(c.x + wander * 0.3, c.y + 0.28 + bob, c.z + wander * 0.2);
      this.dummy.rotation.set(0, c.yaw + Math.sin(t * (bat ? 9 : 2.2) + c.phase) * 0.7, 0);
      this.dummy.updateMatrix();
      this.tailMesh.setMatrixAt(i, this.dummy.matrix);
    }
    this.catMesh.instanceMatrix.needsUpdate = true;
    this.tailMesh.instanceMatrix.needsUpdate = true;
  }

  private featherCat() { return this.plays % this.cats.length; }

  private nearestCat(): number {
    let best = -1, bd = 2.3;
    for (let i = 0; i < this.cats.length; i++) {
      const d = Math.hypot(this.game.player.position.x - this.cats[i].x, this.game.player.position.z - this.cats[i].z);
      if (d < bd) { bd = d; best = i; }
    }
    return best;
  }

  private startPlay() {
    this.playOn = true; this.playLeft = PLAY_WINDOW; this.plays = 0; this.holdT = 0;
    this.pTitle.textContent = 'FEATHER PLAY';
    this.panel.style.display = 'block';
    this.game.bus.emit('toast', { big: 'TREATS OUT', small: 'Hold E for 3 s by a cat - 3 plays in 2 minutes pays 40-80 dollars' });
    const c = this.cats[0]; if (c) this.featherPos = { x: c.x + 0.5, y: c.y + 0.4, z: c.z };
  }

  private endPlay(pay: boolean) {
    this.playOn = false; this.holdT = 0; this.panel.style.display = 'none'; this.feather.visible = false;
    if (pay && this.plays >= 3) {
      const amount = 40 + 20 * (this.plays - 1);
      this.game.bus.emit('cash', { amount, reason: 'cat cafe feather play' });
      this.game.bus.emit('toast', { big: 'CATS DELIGHTED', small: `${this.plays} good plays: +${amount} dollars` });
    } else if (pay) this.game.bus.emit('toast', { big: 'PLAY OVER', small: `${this.plays}/3 plays - the cats yawn and curl up` });
    else this.game.bus.emit('toast', { big: 'PLAY ENDED', small: 'The feather is put away' });
  }

  private updatePlay(dt: number) {
    this.playLeft -= dt;
    if (this.playLeft <= 0) { this.endPlay(true); return; }
    const idx = this.featherCat();
    const c = this.cats[idx];
    if (c) { this.featherPos = { x: c.x + 0.55, y: c.y + 0.35 + Math.sin(this.game.time * 4) * 0.08, z: c.z }; this.feather.position.set(this.featherPos.x, this.featherPos.y, this.featherPos.z); this.feather.rotation.z = Math.sin(this.game.time * 3) * 0.15; }
    this.feather.visible = true;
    const near = c !== undefined && this.dist(c.x, c.z) < 2.3;
    if (near && this.game.input.down('KeyE')) {
      this.holdT += dt;
      this.pFill.style.width = `${(this.holdT / PLAY_HOLD * 100).toFixed(0)}%`;
      const label = `PLAYING WITH ${NAMES[idx % NAMES.length].toUpperCase()} - HOLD E ${(this.holdT / PLAY_HOLD * 100).toFixed(0)}% - ${this.plays}/3 - ${Math.ceil(this.playLeft)} s left`;
      if (label !== this.lastBody) { this.pBody.textContent = label; this.lastBody = label; }
      if (this.holdT >= PLAY_HOLD) {
        this.plays++; this.holdT = 0; this.pFill.style.width = '0%';
        if (this.plays >= 3) this.endPlay(true);
      }
    } else {
      this.holdT = Math.max(0, this.holdT - dt * 2);
      this.pFill.style.width = `${(this.holdT / PLAY_HOLD * 100).toFixed(0)}%`;
      const label = `GO TO ${NAMES[idx % NAMES.length].toUpperCase()} AND HOLD E - ${this.plays}/3 plays - ${Math.ceil(this.playLeft)} s left`;
      if (label !== this.lastBody) { this.pBody.textContent = label; this.lastBody = label; }
    }
  }

  update(dt: number) {
    const p = this.game.player.position;
    this.visible = this.room.group.visible;
    if (Math.hypot(p.x - CX, p.z - CZ) < 150) this.game.frameBlips.push({ x: CX, z: CZ, color: '#ff8ab0' });
    this.signMat.emissiveIntensity = 1.1 + this.game.gfx.night * 0.4;
    this.teaCd = Math.max(0, this.teaCd - dt);
    const dim = !this.open();
    if (dim !== this.dimmed) {
      this.dimmed = dim;
      if (this.kitMat) this.kitMat.color.setScalar(dim ? 0.32 : 1);
    }
    if (this.playOn) {
      if (Math.hypot(p.x - CX, p.z - CZ) > 600 || this.game.player.vehicle || !this.open()) { this.endPlay(false); this.hint.style.opacity = '0'; return; }
      if (this.game.input.pressed('KeyE') && this.dist(this.counterPos.x, this.counterPos.z) > 3 && this.nearestCat() < 0) { this.endPlay(false); this.hint.style.opacity = '0'; return; }
      this.updatePlay(dt);
      this.hint.style.opacity = '0';
      return;
    }
    if (Math.hypot(p.x - CX, p.z - CZ) > 600 || this.game.player.vehicle) { this.hint.style.opacity = '0'; return; }
    if (!this.open()) {
      this.hint.textContent = 'THE CLAW AND CAT CAFE - CLOSED (09:00-21:00)';
      this.hint.style.opacity = Math.hypot(p.x - CX, p.z - CZ) < 60 ? '1' : '0';
      return;
    }
    const nearCounter = this.dist(this.counterPos.x - 1.2, this.counterPos.z) < 2.4;
    const nearDesk = this.dist(this.deskPos.x, this.deskPos.z) < 2.4;
    const catIdx = this.nearestCat();
    this.hint.textContent = nearCounter ? `E - Cat-tea - ${TEA_PRICE} dollars - +15 HP` : nearDesk ? `E - Meet a visiting cat - ${ADOPT_PRICE} dollars` : catIdx >= 0 ? `E - Play with ${NAMES[catIdx % NAMES.length]} - ${TREAT_PRICE} dollars of treats` : '';
    this.hint.style.opacity = this.hint.textContent ? '1' : '0';
    if (!this.game.input.pressed('KeyE')) return;
    if (nearCounter) {
      if (this.teaCd > 0) this.game.bus.emit('toast', { big: 'CAT-TEA', small: 'The owner is just pouring - wait a moment' });
      else if (this.game.player.cash < TEA_PRICE) this.game.bus.emit('toast', { big: 'CAT-TEA', small: `Cat-tea is ${TEA_PRICE} dollars` });
      else {
        this.game.bus.emit('cash', { amount: -TEA_PRICE, reason: 'cat cafe tea' });
        this.game.player.health = Math.min(100, this.game.player.health + 15);
        this.teaCd = 30;
        this.game.bus.emit('toast', { big: 'CAT-TEA', small: '+15 HP - chamomile, with a whisker in it' });
      }
    } else if (nearDesk) {
      if (this.game.player.cash < ADOPT_PRICE) this.game.bus.emit('toast', { big: 'ADOPTION DESK', small: `Meeting a cat is ${ADOPT_PRICE} dollars` });
      else {
        let count = 0;
        try { count = Number(localStorage.getItem('havocbay-cafecat-count') ?? '0') || 0; } catch { count = 0; }
        const name = NAMES[count % NAMES.length];
        try { localStorage.setItem('havocbay-cafecat', name); localStorage.setItem('havocbay-cafecat-count', String(count + 1)); } catch { /* storage blocked */ }
        this.game.bus.emit('cash', { amount: -ADOPT_PRICE, reason: 'cat cafe adoption meeting' });
        this.game.bus.emit('toast', { big: 'MEET ' + name.toUpperCase(), small: 'A visiting cat, very judgemental, possibly available' });
      }
    } else if (catIdx >= 0) {
      if (this.game.player.cash < TREAT_PRICE) this.game.bus.emit('toast', { big: 'TREATS', small: `Treats are ${TREAT_PRICE} dollars` });
      else {
        this.game.bus.emit('cash', { amount: -TREAT_PRICE, reason: 'cat cafe treats' });
        this.startPlay();
      }
    }
  }
}

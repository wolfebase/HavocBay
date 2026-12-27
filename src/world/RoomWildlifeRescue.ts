/**
 * S72 — Sunset Wildlife Rescue: a 20 x 12 m walk-in rescue centre at (-153, -522)
 *, north door at (-153, -530) facing -z. Built on the Room / INTERIORS pattern
 * (id 'wildlife'), so InteriorLife opens the door and portal-culls the room. Inside: 8 cages
 * (rabbits, birds, an injured deer, a heron) in one InstancedMesh, a treatment table, feeding
 * trough, release pen and donation board; a vet and 6 volunteers. Real play: E at a cage starts a
 * 60 s rehabilitation minigame — A/D picks a treatment (bandage / food / rest) and holding E for
 * 2 s applies it; 3 correct treatments release the animal for 50-150 dollars, a wrong treatment
 * resets that animal. E at the adoption board adopts a rabbit for 60 dollars (persisted in
 * localStorage 'havocbay-rabbit') that follows the player for 5 real minutes. Open 08:00-19:00.
 */
import * as THREE from 'three';
import type { Game, System } from '../core/Game';
import { Room, doorMaterial, pane, glowPanel } from './Interiors';
import { DressKit, sharedDressMaterial } from './DressKit';
import { roomShell } from './RoomShell';
import { canvasTex, mergeGeos, tint } from './Materials';
import { mats } from '../render/Mats';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = -153, CZ = -522;
const W = 20, D = 12, FY = 0.18, H = 3.6;
const WALL = 0x9db98a, WALL2 = 0xd8e4c8, WOOD = 0x8a5a34, WOOD2 = 0xa8763f, STEEL = 0x8a9096;
const CREAM = 0xf2ead8, DARK = 0x2c3226, TEAL = 0x149e8f, PINK = 0xff7aa8, GOLD = 0xffd23f;
const ADOPT_PRICE = 60, REHAB_TIME = 60, HOLD_TIME = 2, TREATS_NEEDED = 3, FOLLOW_TIME = 300;

const TREATS = ['BANDAGE', 'FOOD', 'REST'] as const;
type Treat = typeof TREATS[number];
const SYMPTOMS: Record<Treat, string> = { BANDAGE: 'limping and bleeding', FOOD: 'hungry and weak', REST: 'shaken and exhausted' };

interface Cage { x: number; z: number; yaw: number; kind: string; color: number; size: number; done: number; needed: Treat; released: boolean; phase: number; }
interface Person { model: CharacterModel; phase: number; kind: 'vet' | 'vol'; }

const CAGE_DEFS: [string, number, number, number][] = [
  ['rabbit', 0xd8c8b8, 0.55, -4.2], ['rabbit', 0x9a8a7a, 0.55, -1.6], ['parrot', 0x2a9e4f, 0.5, 0.8],
  ['owl', 0x8a6a45, 0.5, 3.4], ['heron', 0xd8dee8, 0.8, -4.2], ['deer', 0xa8703e, 1.0, -1.6],
  ['rabbit', 0xe8e0f0, 0.55, 0.8], ['songbird', 0xd8a028, 0.45, 3.4],
];

export class RoomWildlifeRescue implements System {
  private room!: Room;
  private hint: HTMLDivElement;
  private panel: HTMLDivElement;
  private pTitle: HTMLDivElement;
  private pBody: HTMLDivElement;
  private pFill: HTMLDivElement;
  private signMat!: THREE.MeshStandardMaterial;
  private kitMat: THREE.MeshStandardMaterial | null = null;
  private people: Person[] = [];
  private cages: Cage[] = [];
  private cageMesh!: THREE.InstancedMesh;
  private animalMesh!: THREE.InstancedMesh;
  private rabbit: THREE.Group | null = null;
  private rabbitPos = new THREE.Vector3(CX, FY, CZ + 4);
  private adopted = false;
  private followLeft = 0;
  private nearT = 0;
  private healCd = 0;
  private rehab: { cage: Cage; left: number; pick: number; hold: number; startX: number; startZ: number } | null = null;
  private visible = false;
  private dimmed = false;
  private lastBody = '';
  private elapsed = 0;
  private dummy = new THREE.Object3D();

  constructor(private game: Game) {
    (game as any).wildlife = this;
    try { this.adopted = localStorage.getItem('havocbay-rabbit') === '1'; } catch { /* private mode */ }
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#d8ffcc;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    this.panel = document.createElement('div');
    this.panel.style.cssText = 'position:fixed;left:50%;bottom:132px;transform:translateX(-50%);width:460px;background:rgba(16,28,16,.92);border:1px solid #7fd94f;border-radius:10px;padding:12px 16px;color:#eaffe0;font-family:Rajdhani,sans-serif;z-index:35;display:none;box-shadow:0 0 26px rgba(127,217,79,.3)';
    this.pTitle = document.createElement('div');
    this.pTitle.style.cssText = 'font-size:22px;font-weight:800;letter-spacing:2px;color:#a8ec7a;text-align:center';
    this.pBody = document.createElement('div');
    this.pBody.style.cssText = 'font-size:16px;text-align:center;margin-top:4px;min-height:22px;line-height:1.35';
    this.pFill = document.createElement('div');
    this.pFill.style.cssText = 'height:100%;width:100%;background:linear-gradient(90deg,#7fd94f,#149e8f)';
    const bar = document.createElement('div');
    bar.style.cssText = 'height:14px;margin-top:10px;background:#1c3016;border:1px solid #7fd94f;border-radius:7px;overflow:hidden';
    bar.append(this.pFill);
    this.panel.append(this.pTitle, this.pBody, bar);
    (document.getElementById('ui') ?? document.body).appendChild(this.panel);
    this.build();
    this.buildPeople();
    this.buildRabbit();
  }

  debug() {
    return {
      active: this.open(), visible: this.visible, x: CX, z: CZ,
      animals: this.cages.filter((c) => !c.released).length, cages: this.cages.length,
      adopted: this.adopted, following: this.followLeft > 0, followLeft: +this.followLeft.toFixed(1),
      rehab: !!this.rehab, tod: +this.game.gfx.timeOfDay.toFixed(2),
    };
  }

  private X(u: number) { return CX + u; }
  private Z(v: number) { return CZ + v; }
  private open() { const h = this.game.gfx.timeOfDay; return h >= 8 && h < 19; }
  private dist(x: number, z: number) { const p = this.game.player.position; return Math.hypot(p.x - x, p.z - z); }
  private nearby(x: number, z: number, r: number) { return this.dist(x, z) < r; }

  private build() {
    const root = new THREE.Group(); root.name = 'wildlife-root'; this.game.gfx.scene.add(root);
    const r = new Room('Wildlife', this.game.world, root, 0xfff0c0);
    this.room = r;
    const k = r.kit;
    const HW = W / 2, HD = D / 2;
    // straw / sage floor tiles
    for (let i = 0; i < 20; i++) for (let j = 0; j < 12; j++)
      k.box(this.X(-HW + 0.5 + i), FY, this.Z(-HD + 0.5 + j), 1, 0.02, 1, (i + j) % 2 ? 0xcbb98a : 0xb8a674, 0, 0, 2);
    // north wall: door gap u=0, windows either side
    for (const s of [-1, 1]) {
      k.box(this.X(s * (HW / 2 + 1.1)), FY, this.Z(-HD), HW - 1.1, H, 0.15, WALL);
      r.solid(this.X(s * (HW / 2 + 1.1)), FY, this.Z(-HD), (HW - 1.1) / 2, H / 2, 0.08);
      k.box(this.X(s * 4.6), FY, this.Z(-HD), 2.6, 1.05, 0.16, WALL);
      k.box(this.X(s * 4.6), FY + 2.55, this.Z(-HD), 2.6, H - 2.55, 0.16, WALL);
      k.box(this.X(s * 4.6), FY + 1.05, this.Z(-HD - 0.05), 2.6, 0.05, 0.05, TEAL, 0, 1.4);
      r.window(this.X(s * 4.6), FY + 1.8, this.Z(-HD), 0, -1, 1.3);
      pane(r.ext, this.X(s * 4.6), FY + 1.05, this.Z(-HD), 2.6, 1.5, 0.03, 'wildlife-glass');
      r.impostor(glowPanel(this.X(s * 4.6), FY + 1.05, this.Z(-HD - 0.25), 2.6, 1.5, 0.02, 0xfff0c0, 'wildlife-impostor'));
    }
    k.box(this.X(0), FY + 2.55, this.Z(-HD), 2.2, H - 2.55, 0.15, WALL);
    r.solid(this.X(0), FY + 2.55, this.Z(-HD), 1.1, (H - 2.55) / 2, 0.08);
    // south wall with donation-board backing, east/west walls
    k.box(CX, FY, this.Z(HD), W, H, 0.15, WALL2);
    r.solid(CX, FY, this.Z(HD), HW, H / 2, 0.08);
    for (const s of [-1, 1]) {
      k.box(this.X(s * HW), FY, CZ, 0.15, H, D, WALL);
      r.solid(this.X(s * HW), FY, CZ, 0.08, H / 2, HD);
    }
    r.ceiling(CX - HW, CZ - HD, CX + HW, CZ + HD, FY + H, 0xf6f2e2, true);
    for (const u of [-7, -2, 3, 7]) for (const v of [-3.6, 3.6]) r.panel(this.X(u), FY + H, this.Z(v), 1.6, 0.7, 4.6);
    for (const [u, v] of [[-5, 0], [5, 0]] as [number, number][]) r.pendant(this.X(u), FY + H, this.Z(v), 0.55, 0x3a4a2e, 3.6);
    // 8 cages: two banks of 4, fronts facing the centre aisle (z=0)
    this.cages = [];
    for (let bank = 0; bank < 2; bank++) {
      for (let i = 0; i < 4; i++) {
        const def = CAGE_DEFS[bank * 4 + i];
        const x = this.X(-7.5 + i * 5), z = this.Z(bank === 0 ? -4.2 : 4.2);
        this.cages.push({ x, z, yaw: bank === 0 ? Math.PI : 0, kind: def[0], color: def[1], size: def[2], done: 0, needed: TREATS[(bank * 4 + i) % 3], released: false, phase: i * 1.7 + bank });
        r.solid(x, FY, z, 1.4, 1.0, 1.4);
        r.look(x, FY, z + (bank === 0 ? 1.9 : -1.9), bank === 0 ? Math.PI : 0);
      }
    }
    this.buildCages(r);
    this.buildAnimals(r);
    // treatment table (west), feeding trough (east), release pen (south-east), donation board (south wall)
    k.box(this.X(-8.6), FY, this.Z(0), 1.6, 0.9, 2.6, WOOD);
    k.box(this.X(-8.6), FY + 0.9, this.Z(0), 1.7, 0.06, 2.7, WOOD2);
    for (let i = 0; i < 5; i++) k.lump(this.X(-8.9 + (i % 2) * 0.5), FY + 1.0, this.Z(-0.9 + i * 0.45), 0.09, 0.09, 0.09, [0xd8453a, 0xf4f0e0, 0x2a9e4f, 0x3aa8d8, 0xffd23f][i], 0, 0.6);
    k.lump(this.X(-8.6), FY + 1.0, this.Z(1.1), 0.18, 0.12, 0.18, 0x8fd0ff, 0, 0.8);
    r.solid(this.X(-8.6), FY, this.Z(0), 0.8, 0.45, 1.3);
    k.box(this.X(8.6), FY, this.Z(0), 0.9, 0.55, 3.2, STEEL);
    k.box(this.X(8.6), FY + 0.55, this.Z(0), 1.0, 0.06, 3.3, 0x6a7a82);
    for (let i = 0; i < 6; i++) k.lump(this.X(8.6), FY + 0.62, this.Z(-1.3 + i * 0.52), 0.12, 0.07, 0.12, i % 2 ? GOLD : 0xe8c84a, 0, 0.7);
    r.solid(this.X(8.6), FY, this.Z(0), 0.45, 0.3, 1.6);
    for (let i = 0; i < 5; i++) {
      k.box(this.X(5.4 + i * 1.6), FY, this.Z(5.3), 0.06, 0.8, 0.06, WOOD);
      k.box(this.X(5.4 + i * 1.6), FY + 0.8, this.Z(5.3), 0.7, 0.05, 0.7, WOOD2);
    }
    k.box(this.X(7.6), FY, this.Z(5.3), 1.6, 0.7, 0.6, 0x9ac86e);
    k.lump(this.X(7.6), FY + 0.72, this.Z(5.3), 0.35, 0.16, 0.35, 0x6ac84a, 0, 0.4);
    r.solid(this.X(7.6), FY, this.Z(5.3), 0.8, 0.35, 0.3);
    k.box(this.X(-4), FY + 1.6, this.Z(HD - 0.1), 4.4, 1.1, 0.08, 0x2e4a2e);
    k.box(this.X(-4), FY + 2.35, this.Z(HD - 0.1), 4.6, 0.08, 0.12, GOLD, 0, 1.2);
    k.box(this.X(-4), FY + 0.95, this.Z(HD - 0.1), 4.6, 0.08, 0.12, TEAL, 0, 1.2);
    r.look(this.X(-4), FY, this.Z(HD - 1.4), Math.PI);
    r.door('swing', CX, FY, this.Z(-HD), 0, -1, 2.2, 2.5, doorMaterial(), TEAL);
    r.tick = (t, dt) => this.tickRoom(t, dt);
    r.finish(new THREE.Vector3(CX - HW, FY, CZ - HD), new THREE.Vector3(CX + HW, FY + H, CZ + HD),
      { x: this.X(-8.6), y: FY, z: this.Z(-1.2), yaw: Math.PI / 2 }, { x: CX, z: this.Z(-HD), nx: 0, nz: -1, dist: 35 });
    this.room.group.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh && !this.kitMat && m.name.startsWith('interior-Wildlife@')) this.kitMat = m.material as THREE.MeshStandardMaterial;
    });
    const ex = new DressKit(256);
    ex.box(CX, FY + H, CZ, W + 0.3, 0.12, D + 0.3, 0x3a4a32);
    for (const s of [-1, 1]) { ex.box(this.X(s * (HW + 0.05)), FY + H + 0.12, CZ, 0.2, 0.45, D + 0.3, TEAL); ex.box(CX, FY + H + 0.12, this.Z(s * (HD + 0.05)), W + 0.3, 0.45, 0.2, TEAL); }
    roomShell(r, ex, 0x9db98a, true, 3);
    ex.flush(r.ext, 'wildlife-shell', sharedDressMaterial(), 420, true);
    const signTex = canvasTex(896, 96, (g) => {
      g.fillStyle = '#14240f'; g.fillRect(0, 0, 896, 96);
      g.font = 'bold 46px Rajdhani, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.shadowColor = '#7fd94f'; g.shadowBlur = 16; g.fillStyle = '#eaffd8'; g.fillText('SUNSET WILDLIFE RESCUE', 448, 50);
    });
    this.signMat = new THREE.MeshStandardMaterial({ map: signTex, emissiveMap: signTex, emissive: 0xffffff, emissiveIntensity: 1.3, roughness: 0.4 });
    const sign = new THREE.Mesh(new THREE.PlaneGeometry(13, 1.4), this.signMat);
    sign.position.set(CX, FY + H + 0.62, this.Z(-HD) - 0.12); sign.rotation.y = Math.PI; sign.name = 'wildlife-sign';
    r.ext.add(sign);
  }

  private buildCages(r: Room) {
    const parts: THREE.BufferGeometry[] = [];
    parts.push(tint(new THREE.BoxGeometry(2.8, 0.08, 2.8).translate(0, 0.04, 0), 0x9a8a6a));
    for (const dx of [-1.3, 0, 1.3]) for (const dz of [-1.3, 1.3]) parts.push(tint(new THREE.BoxGeometry(0.07, 1.6, 0.07).translate(dx, 0.8, dz), STEEL));
    for (let i = 0; i < 5; i++) parts.push(tint(new THREE.BoxGeometry(0.05, 1.6, 0.05).translate(-1.2 + i * 0.6, 0.8, 1.31), STEEL));
    for (let i = 0; i < 5; i++) parts.push(tint(new THREE.BoxGeometry(0.05, 1.6, 0.05).translate(-1.2 + i * 0.6, 0.8, -1.31), STEEL));
    parts.push(tint(new THREE.BoxGeometry(2.8, 0.06, 2.8).translate(0, 1.64, 0), WOOD));
    parts.push(tint(new THREE.BoxGeometry(2.84, 0.18, 0.1).translate(0, 0.9, 1.36), TEAL));
    const mesh = new THREE.InstancedMesh(mergeGeos(parts, true), mats.std({ vertexColors: true, roughness: 0.5, metalness: 0.4 }), this.cages.length);
    this.cages.forEach((c, i) => {
      this.dummy.position.set(c.x, FY, c.z); this.dummy.rotation.set(0, c.yaw, 0); this.dummy.scale.set(1, 1, 1); this.dummy.updateMatrix();
      mesh.setMatrixAt(i, this.dummy.matrix);
    });
    mesh.name = 'wildlife-cages'; mesh.instanceMatrix.needsUpdate = true;
    r.group.add(mesh);
    this.cageMesh = mesh;
  }

  private buildAnimals(r: Room) {
    const parts: THREE.BufferGeometry[] = [];
    parts.push(tint(new THREE.BoxGeometry(0.42, 0.24, 0.62).translate(0, 0.22, 0), 0xffffff));
    parts.push(tint(new THREE.BoxGeometry(0.26, 0.26, 0.26).translate(0, 0.4, 0.4), 0xffffff));
    parts.push(tint(new THREE.BoxGeometry(0.08, 0.16, 0.06).translate(-0.09, 0.58, 0.4), 0xffffff));
    parts.push(tint(new THREE.BoxGeometry(0.08, 0.16, 0.06).translate(0.09, 0.58, 0.4), 0xffffff));
    parts.push(tint(new THREE.BoxGeometry(0.07, 0.07, 0.07).translate(0, 0.38, 0.56), 0x222222));
    parts.push(tint(new THREE.BoxGeometry(0.08, 0.18, 0.3).translate(0, 0.3, -0.45), 0xffffff));
    const mesh = new THREE.InstancedMesh(mergeGeos(parts, true), mats.std({ vertexColors: true, roughness: 0.8 }), this.cages.length);
    this.cages.forEach((c, i) => mesh.setColorAt(i, new THREE.Color(c.color)));
    mesh.name = 'wildlife-animals'; mesh.instanceMatrix.needsUpdate = true;
    r.group.add(mesh);
    this.animalMesh = mesh;
    this.refreshAnimals(0);
  }

  private refreshAnimals(t: number) {
    this.cages.forEach((c, i) => {
      const s = c.size;
      this.dummy.position.set(c.x + Math.sin(t * 0.9 + c.phase) * 0.45 * s, FY, c.z + Math.cos(t * 0.7 + c.phase) * 0.4 * s);
      this.dummy.rotation.set(0, Math.sin(t * 0.5 + c.phase) * 0.8, 0);
      const bob = c.released ? 0 : 1 + Math.sin(t * 3 + c.phase) * 0.04;
      this.dummy.scale.set(s * bob, s, s * bob);
      this.dummy.updateMatrix();
      this.animalMesh.setMatrixAt(i, this.dummy.matrix);
      this.animalMesh.setColorAt(i, new THREE.Color(c.color).multiplyScalar(c.released ? 0.15 : 1));
    });
    this.animalMesh.instanceMatrix.needsUpdate = true;
    if (this.animalMesh.instanceColor) this.animalMesh.instanceColor.needsUpdate = true;
  }

  private person(def: typeof MODELS.man, female: boolean, x: number, z: number, yaw: number, clip: 'idle' | 'walk', kind: Person['kind']) {
    const m = new CharacterModel(def);
    m.applyLook(randomLook('worker', female, () => 0.3 + this.people.length * 0.13));
    m.object.position.set(x, FY, z);
    m.object.rotation.y = yaw;
    m.object.visible = false;
    this.room.group.add(m.object);
    m.whenReady.then(() => m.play(clip, 0)).catch(() => {});
    this.people.push({ model: m, phase: this.people.length * 1.3, kind });
  }

  private buildPeople() {
    this.person(MODELS.man, false, this.X(-8.6), this.Z(-1.2), Math.PI / 2, 'idle', 'vet');
    this.person(MODELS.woman, true, this.X(-7.5), this.Z(-2.6), Math.PI, 'idle', 'vol');
    this.person(MODELS.man, false, this.X(8.6), this.Z(1.2), -Math.PI / 2, 'idle', 'vol');
    this.person(MODELS.woman, true, this.X(7.6), this.Z(4.2), 0, 'idle', 'vol');
    this.person(MODELS.man, false, this.X(0), this.Z(0.6), -0.4, 'idle', 'vol');
    this.person(MODELS.woman, true, this.X(-2), this.Z(-1.4), 0.5, 'idle', 'vol');
    this.person(MODELS.man, false, this.X(4), this.Z(-1.8), Math.PI, 'idle', 'vol');
  }

  private buildRabbit() {
    const g = new THREE.Group();
    const mat = (c: number) => mats.std({ color: c, roughness: 0.85 });
    const body = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.3, 0.55), mat(0xe8e0f0)); body.position.y = 0.22; body.name = 'rabbit-body';
    const head = new THREE.Mesh(new THREE.BoxGeometry(0.26, 0.24, 0.26), mat(0xe8e0f0)); head.position.set(0, 0.44, 0.34);
    const ear1 = new THREE.Mesh(new THREE.BoxGeometry(0.07, 0.26, 0.05), mat(0xd8b8c8)); ear1.position.set(-0.08, 0.66, 0.32);
    const ear2 = ear1.clone(); ear2.position.x = 0.08;
    const tail = new THREE.Mesh(new THREE.SphereGeometry(0.08, 8, 6), mat(0xffffff)); tail.position.set(0, 0.28, -0.3);
    g.add(body, head, ear1, ear2, tail);
    g.position.copy(this.rabbitPos); g.visible = false; g.name = 'adopted-rabbit';
    this.game.gfx.scene.add(g);
    this.rabbit = g;
  }

  private tickRoom(t: number, dt: number) {
    const open = this.open();
    for (const p of this.people) {
      p.model.object.visible = open;
      if (!open) continue;
      p.model.update(dt);
      const o = p.model.object;
      if (p.kind === 'vet') o.rotation.y = Math.PI / 2 + Math.sin(t * 0.7 + p.phase) * 0.2;
      else o.rotation.y += Math.sin(t * 0.45 + p.phase) * 0.004;
    }
    this.refreshAnimals(t);
  }

  private startRehab(c: Cage) {
    this.rehab = { cage: c, left: REHAB_TIME, pick: TREATS.indexOf(c.needed), hold: 0, startX: this.game.player.position.x, startZ: this.game.player.position.z };
    this.pTitle.textContent = `${c.kind.toUpperCase()} — REHAB`;
    this.panel.style.display = 'block'; this.hint.style.opacity = '0';
    this.game.bus.emit('toast', { big: 'REHAB STARTED', small: `A/D to pick a treatment, hold E to apply. It looks ${SYMPTOMS[c.needed]}.` });
  }

  private endRehab(success: boolean) {
    if (!this.rehab) return;
    const c = this.rehab.cage;
    this.rehab = null;
    this.panel.style.display = 'none';
    if (success) {
      c.released = true; c.done = 0;
      const pay = 50 + Math.floor(Math.random() * 101);
      this.game.bus.emit('cash', { amount: pay, reason: `released ${c.kind}` });
      this.game.bus.emit('toast', { big: 'RELEASED!', small: `The ${c.kind} hops free — +${pay} dollars` });
    } else {
      this.game.bus.emit('toast', { big: 'REHAB CANCELLED', small: `${c.kind} stays in its cage (${c.done}/${TREATS_NEEDED} treatments)` });
    }
  }

  private updateRehab(dt: number) {
    const rh = this.rehab!;
    const p = this.game.player.position;
    if (rh.left <= 0 || Math.hypot(p.x - rh.startX, p.z - rh.startZ) > 7 || !this.open()) { this.endRehab(false); return; }
    rh.left -= dt;
    if (this.game.input.pressed('KeyA')) rh.pick = (rh.pick + 2) % 3;
    if (this.game.input.pressed('KeyD')) rh.pick = (rh.pick + 1) % 3;
    if (this.game.input.down('KeyE')) {
      rh.hold += dt;
      if (rh.hold >= HOLD_TIME) {
        const picked = TREATS[rh.pick];
        if (picked === rh.cage.needed) {
          rh.cage.done++;
          rh.hold = 0;
          if (rh.cage.done >= TREATS_NEEDED) { this.endRehab(true); return; }
          rh.cage.needed = TREATS[(TREATS.indexOf(rh.cage.needed) + 1) % 3];
          this.game.bus.emit('toast', { big: 'TREATMENT OK', small: `${picked} applied (${rh.cage.done}/${TREATS_NEEDED}) — now it looks ${SYMPTOMS[rh.cage.needed]}` });
        } else {
          rh.cage.done = 0; rh.hold = 0;
          this.game.bus.emit('toast', { big: 'WRONG TREATMENT', small: `${picked} made it worse — progress reset. It looks ${SYMPTOMS[rh.cage.needed]}.` });
        }
      }
    } else rh.hold = Math.max(0, rh.hold - dt * 2);
    const body = `A/D: ${TREATS.map((t, i) => i === rh.pick ? `[${t}]` : t).join('  ·  ')} — hold E ${Math.max(0, HOLD_TIME - rh.hold).toFixed(1)}s · ${rh.cage.done}/${TREATS_NEEDED} done · ${Math.ceil(rh.left)} s left`;
    if (body !== this.lastBody) { this.pBody.textContent = body; this.lastBody = body; }
    this.pFill.style.width = `${Math.max(0, rh.left / REHAB_TIME * 100).toFixed(1)}%`;
    if (rh.left <= 0) this.endRehab(false);
  }

  private adopt() {
    if (this.adopted) { this.game.bus.emit('toast', { big: 'ADOPTION', small: 'You already have a rabbit. It is waiting for you.' }); return; }
    if (this.game.player.cash < ADOPT_PRICE) { this.game.bus.emit('toast', { big: 'ADOPTION', small: `Adoption is ${ADOPT_PRICE} dollars` }); return; }
    this.game.bus.emit('cash', { amount: -ADOPT_PRICE, reason: 'rabbit adoption' });
    this.adopted = true;
    try { localStorage.setItem('havocbay-rabbit', '1'); } catch { /* private mode */ }
    this.followLeft = FOLLOW_TIME;
    this.rabbitPos.set(this.X(-4), FY, this.Z(D / 2 - 1.6));
    this.game.bus.emit('toast', { big: 'ADOPTED!', small: 'A rescue rabbit joins you for 5 minutes — follow it on foot' });
  }

  private updateRabbit(dt: number) {
    if (!this.rabbit) return;
    this.healCd = Math.max(0, this.healCd - dt);
    if (!this.adopted || this.followLeft <= 0) { this.rabbit.visible = false; return; }
    this.followLeft -= dt;
    const p = this.game.player.position;
    const dx = p.x - this.rabbitPos.x, dz = p.z - this.rabbitPos.z;
    const d = Math.hypot(dx, dz);
    const want = Math.max(1.6, Math.min(3.6, d * 0.5));
    if (d > want && !this.game.player.vehicle) {
      const sp = Math.min(4.5, d * 1.6);
      this.rabbitPos.x += (dx / d) * sp * dt;
      this.rabbitPos.z += (dz / d) * sp * dt;
      this.rabbit.rotation.y = Math.atan2(dx, dz);
    } else if (this.game.player.vehicle) {
      this.rabbitPos.set(p.x + 1.2, FY, p.z + 1.2);
    }
    this.rabbitPos.y = FY + Math.sin(this.elapsed * 8) * (d > want ? 0.05 : 0.01);
    this.rabbit.position.copy(this.rabbitPos);
    this.rabbit.visible = this.dist(this.rabbitPos.x, this.rabbitPos.z) < 600;
    if (d < 2.5 && !this.game.player.vehicle) {
      this.nearT += dt;
      if (this.nearT >= 10 && this.healCd <= 0) {
        this.nearT = 0; this.healCd = 120;
        this.game.player.health = Math.min(100, this.game.player.health + 5);
        this.game.bus.emit('toast', { big: 'BUNNY CARE', small: 'Your rabbit grooms you — +5 HP' });
      }
    } else this.nearT = Math.max(0, this.nearT - dt);
  }

  update(dt: number) {
    this.elapsed += dt;
    const p = this.game.player.position;
    this.visible = this.room.group.visible;
    if (Math.hypot(p.x - CX, p.z - CZ) < 150) this.game.frameBlips.push({ x: CX, z: CZ, color: '#7fd94f' });
    this.signMat.emissiveIntensity = 1.1 + this.game.gfx.night * 0.5;
    const dim = !this.open();
    if (dim !== this.dimmed) {
      this.dimmed = dim;
      if (this.kitMat) this.kitMat.color.setScalar(dim ? 0.3 : 1);
    }
    this.updateRabbit(dt);
    if (this.rehab) {
      if (this.game.input.pressed('KeyE') && this.rehab.hold <= 0) { /* holding E applies; a fresh press with no hold progress does not cancel */ }
      if (this.game.input.pressed('Escape')) { this.endRehab(false); return; }
      this.updateRehab(dt);
      return;
    }
    if (Math.hypot(p.x - CX, p.z - CZ) > 600 || this.game.player.vehicle) { this.hint.style.opacity = '0'; return; }
    if (!this.open()) {
      this.hint.textContent = 'SUNSET WILDLIFE RESCUE — CLOSED (08:00-19:00)';
      this.hint.style.opacity = this.dist(CX, CZ) < 60 ? '1' : '0';
      return;
    }
    let near: Cage | null = null;
    for (const c of this.cages) if (!c.released && this.nearby(c.x, c.z + (c.yaw === Math.PI ? 1.9 : -1.9), 2.2)) { near = c; break; }
    const atBoard = this.nearby(this.X(-4), this.Z(D / 2 - 1.4), 2.2);
    this.hint.textContent = near
      ? `E — Rehab the ${near.kind} · ${near.done}/${TREATS_NEEDED} treatments · looks ${SYMPTOMS[near.needed]}`
      : atBoard ? `E — Adopt a rabbit · ${ADOPT_PRICE} dollars${this.adopted ? ' (already adopted)' : ''}` : '';
    this.hint.style.opacity = this.hint.textContent ? '1' : '0';
    if (!this.game.input.pressed('KeyE')) return;
    if (near) this.startRehab(near);
    else if (atBoard) this.adopt();
  }
}

/**
 * S63 — The Glasshouse: a 20 x 12 m walk-in glasshouse at block centre (205, 205),
 * north door at (205, 197) facing -z. Built on the Room / INTERIORS pattern
 * (id 'glasshouse'), so InteriorLife opens the door and portal-culls the room.
 * Inside: a glazed roof and glazed side walls, 30 instanced plants on 4 raised
 * beds, a 6 m koi pond, seedling benches, a watering station, 2 gardeners and
 * 6 visitors strolling the central path. DO: E at the watering station starts a
 * 5 min shift — hold E for 2 s on each of 8 marked plants in order (wilted
 * plants first pay a bonus) for 110-250 dollars; E at the pond buys 3 dollars
 * of koi feed (10 fish surge for 8 s); E at a seedling bench buys a 10 dollar
 * seedling that heals 10 HP when planted. Open 08:00-20:00.
 * debug() for the on-air test.
 */
import * as THREE from 'three';
import type { Game, System } from '../core/Game';
import { Room, doorMaterial, pane, glowPanel } from './Interiors';
import { DressKit, sharedDressMaterial } from './DressKit';
import { canvasTex, mergeGeos } from './Materials';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { mats } from '../render/Mats';

const CX = 205, CZ = 205;
const W = 20, D = 12, FY = 0.18, H = 3.6;
const HW = W / 2, HD = D / 2;
const WOOD = 0x7a5a38, WOOD_D = 0x543e24, TERRA = 0xb85a3a, SOIL = 0x3a2c1e, STONE = 0x9aa0a4;
const GREEN = 0x2e7a3a, GREEN2 = 0x4aa84e, LEAF = 0x6ab86a;
const SHIFT_TIME = 300, FEED_PRICE = 3, SEED_PRICE = 10;
const POND_X = 6.5, POND_Z = 0, POND_W = 6, POND_D = 3.2;

interface Person { model: CharacterModel; phase: number; kind: 'gardener' | 'visitor'; s: number; }
interface Koi { angle: number; radius: number; speed: number; y: number; }

export class RoomGlasshouse implements System {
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
  private visitors: CharacterModel[] = [];
  private koi: Koi[] = [];
  private koiMesh!: THREE.InstancedMesh;
  private markers: THREE.Mesh[] = [];
  private markerMat!: THREE.MeshStandardMaterial;
  private targets: { x: number; z: number; wilted: boolean; done: boolean }[] = [];
  private stationPos = { x: CX - 8.6, z: CZ };
  private benchPos = { x: CX - 3, z: CZ + 4.6 };
  private pondPos = { x: CX + POND_X - 2.4, z: CZ + POND_Z };
  private shiftOn = false;
  private shiftLeft = 0;
  private shiftNext = 0;
  private holdT = 0;
  private feedUntil = 0;
  private visible = false;
  private dimmed = false;
  private lastBody = '';
  private dummy = new THREE.Object3D();
  private col = new THREE.Color();

  constructor(private game: Game) {
    (game as any).glasshouse = this;
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#c8ffd0;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    this.panel = document.createElement('div');
    this.panel.style.cssText = 'position:fixed;left:50%;bottom:132px;transform:translateX(-50%);width:420px;background:rgba(10,26,14,.92);border:1px solid #4aa84e;border-radius:10px;padding:12px 16px;color:#d8ffd8;font-family:Rajdhani,sans-serif;z-index:35;display:none;box-shadow:0 0 26px rgba(74,168,78,.35)';
    this.pTitle = document.createElement('div');
    this.pTitle.style.cssText = 'font-size:22px;font-weight:800;letter-spacing:2px;color:#8aff9a;text-align:center';
    this.pBody = document.createElement('div');
    this.pBody.style.cssText = 'font-size:16px;text-align:center;margin-top:4px;min-height:22px';
    this.pFill = document.createElement('div');
    this.pFill.style.cssText = 'height:100%;width:100%;background:linear-gradient(90deg,#2e7a3a,#ffd76a)';
    this.pMark = document.createElement('div');
    this.pMark.style.cssText = 'position:absolute;top:-2px;bottom:-2px;width:4px;background:#fff;box-shadow:0 0 8px #fff;display:none';
    const bar = document.createElement('div');
    bar.style.cssText = 'position:relative;height:14px;margin-top:10px;background:#16281a;border:1px solid #4aa84e;border-radius:7px;overflow:hidden';
    bar.append(this.pFill, this.pMark);
    this.panel.append(this.pTitle, this.pBody, bar);
    (document.getElementById('ui') ?? document.body).appendChild(this.panel);
    this.build();
    this.buildPeople();
  }

  debug() {
    return {
      active: this.open(), visible: this.visible, x: CX, z: CZ,
      plants: 30, shift: this.shiftOn ? this.shiftNext : 0, shiftActive: this.shiftOn,
      feeding: this.game.time < this.feedUntil, koi: this.koi.length,
      visitors: this.visitors.length, tod: +this.game.gfx.timeOfDay.toFixed(2),
    };
  }

  private X(u: number) { return CX + u; }
  private Z(v: number) { return CZ + v; }
  private open() { const h = this.game.gfx.timeOfDay; return h >= 8 && h < 20; }
  private dist(x: number, z: number) { const p = this.game.player.position; return Math.hypot(p.x - x, p.z - z); }

  private build() {
    const root = new THREE.Group(); root.name = 'glasshouse-root'; this.game.gfx.scene.add(root);
    const r = new Room('Glasshouse', this.game.world, root, 0xd8ffd0);
    this.room = r;
    const k = r.kit;
    // gravel / stone floor with a central path
    for (let i = 0; i < 34; i++) for (let j = 0; j < 20; j++)
      k.box(this.X(-HW + 0.3 + i * 0.6), FY, this.Z(-HD + 0.3 + j * 0.6), 0.6, 0.02, 0.6, (i + j) % 2 ? 0xb8ac98 : 0xa89c84, 0, 0, 4);
    k.box(CX, FY + 0.02, CZ, 12, 0.02, 2.6, 0xcfc4ac, 0, 0, 4);
    // south wall (solid), north wall with door gap + glass panels
    k.box(CX, FY, this.Z(HD), W, H, 0.15, 0xd8d0b8);
    r.solid(CX, FY, this.Z(HD), HW, H / 2, 0.08);
    k.box(this.X(-6.2), FY, this.Z(-HD), 8.3, H, 0.15, 0xd8d0b8);
    k.box(this.X(6.2), FY, this.Z(-HD), 8.3, H, 0.15, 0xd8d0b8);
    k.box(CX, FY + 2.6, this.Z(-HD), 2.4, H - 2.6, 0.15, 0xd8d0b8);
    r.solid(this.X(-6.2), FY, this.Z(-HD), 4.15, H / 2, 0.08);
    r.solid(this.X(6.2), FY, this.Z(-HD), 4.15, H / 2, 0.08);
    r.solid(CX, FY + 2.6, this.Z(-HD), 1.2, (H - 2.6) / 2, 0.08);
    for (const s of [-1, 1]) {
      k.box(this.X(s * 4.5), FY, this.Z(-HD), 2.4, 1.1, 0.15, 0xd8d0b8);
      k.box(this.X(s * 4.5), FY + 2.5, this.Z(-HD), 2.4, H - 2.5, 0.15, 0xd8d0b8);
      pane(r.ext, this.X(s * 4.5), FY + 1.1, this.Z(-HD), 2.4, 1.4, 0.03, 'glasshouse-glass');
      r.window(this.X(s * 4.5), FY + 1.8, this.Z(-HD), 0, -1, 1.2);
      r.impostor(glowPanel(this.X(s * 4.5), FY + 1.1, this.Z(-HD - 0.25), 2.4, 1.4, 0.02, 0xc8ffd0, 'glasshouse-impostor'));
    }
    // glazed side walls: low timber wall + glass above + top beam
    for (const s of [-1, 1]) {
      k.box(this.X(s * HW), FY, CZ, 0.15, 1.1, D, WOOD);
      k.box(this.X(s * HW), FY + 3.4, CZ, 0.15, 0.2, D, WOOD_D);
      pane(r.ext, this.X(s * HW), FY + 1.1, CZ, 0.03, 2.3, D - 0.3, 'glasshouse-side-glass');
      r.window(this.X(s * HW), FY + 2.2, CZ, s, 0, D / 2);
      r.solid(this.X(s * HW), FY, CZ, 0.08, H / 2, HD);
    }
    // glazed roof: timber ribs + glass sheets
    for (let i = 0; i <= 10; i++) k.box(this.X(-HW + i * 2), FY + H, CZ, 0.18, 0.16, D + 0.2, WOOD_D);
    k.box(CX, FY + H, CZ, W + 0.2, 0.16, 0.18, WOOD_D);
    k.box(CX, FY + H, CZ, W + 0.2, 0.16, 0.18, WOOD_D, 0, 0, 0);
    for (let i = 0; i < 5; i++) r.glass(this.X(-8 + i * 4), FY + H - 0.08, CZ, 3.9, 0.05, D - 0.2);
    for (const [u, v] of [[-8, -4], [-3, -4], [3, -4], [8, -4], [-8, 4], [-3, 4], [3, 4], [8, 4]] as [number, number][]) r.lamp(this.X(u), FY + H - 0.3, this.Z(v), 4.5);
    // ---- 4 raised beds with 30 instanced plants ----
    const beds: [number, number, number, number][] = [[-8, -3, -3.8, 1.8], [-2, 2, -3.8, 1.8], [-8, -3, 3.8, 1.8], [-2, 2, 3.8, 1.8]];
    const plantGeo = mergeGeos([
      new THREE.CylinderGeometry(0.04, 0.06, 0.5, 5).translate(0, 0.25, 0),
      new THREE.ConeGeometry(0.42, 1.05, 6).translate(0, 0.95, 0),
      new THREE.ConeGeometry(0.3, 0.7, 6).translate(0, 1.45, 0),
    ]);
    const plants = new THREE.InstancedMesh(plantGeo, mats.std({ roughness: 0.8 }), 30);
    plants.name = 'glasshouse-plants';
    let pi = 0;
    const plantSpots: { x: number; z: number }[] = [];
    for (const [x0, x1, v, w] of beds) {
      k.box(this.X((x0 + x1) / 2), FY, this.Z(v), x1 - x0 + 0.3, 0.42, w + 0.3, TERRA);
      k.box(this.X((x0 + x1) / 2), FY + 0.42, this.Z(v), x1 - x0, 0.1, w, SOIL);
      r.solid(this.X((x0 + x1) / 2), FY, this.Z(v), (x1 - x0) / 2, 0.21, w / 2);
      const n = pi < 15 ? 8 : 7;
      for (let i = 0; i < n && pi < 30; i++) {
        const x = this.X(x0 + 0.6 + i * ((x1 - x0 - 1.2) / Math.max(1, n - 1)));
        const z = this.Z(v + (i % 2 ? 0.42 : -0.42));
        plantSpots.push({ x, z });
        this.dummy.position.set(x, FY + 0.52, z);
        this.dummy.rotation.set(0, (pi * 47) % 6, 0);
        this.dummy.scale.setScalar(0.85 + ((pi * 31) % 10) * 0.04);
        this.dummy.updateMatrix();
        plants.setMatrixAt(pi, this.dummy.matrix);
        plants.setColorAt(pi, this.col.setHex([GREEN, GREEN2, LEAF, 0x3f8a4a][pi % 4]));
        pi++;
      }
    }
    plants.instanceMatrix.needsUpdate = true;
    if (plants.instanceColor) plants.instanceColor.needsUpdate = true;
    r.group.add(plants);
    // ---- shift targets: 8 marked plants, wilted ones first in the order ----
    const orderIdx = [0, 7, 14, 22, 3, 10, 18, 26];
    this.markerMat = mats.std({ color: 0xffd23f, emissive: 0xffa020, emissiveIntensity: 1.6, roughness: 0.4 });
    for (let i = 0; i < 8; i++) {
      const spot = plantSpots[orderIdx[i] % plantSpots.length];
      const wilted = i < 4;
      this.targets.push({ x: spot.x, z: spot.z, wilted, done: false });
      const m = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.55, 0.1), this.markerMat);
      m.position.set(spot.x, FY + 0.8, spot.z);
      m.name = `glasshouse-marker-${i}`;
      r.group.add(m);
      this.markers.push(m);
    }
    // ---- koi pond (6 m) ----
    const px = this.X(POND_X), pz = this.Z(POND_Z);
    k.box(px, FY, pz, POND_W + 0.4, 0.28, POND_D + 0.4, STONE);
    k.box(px, FY + 0.28, pz, POND_W, 0.08, POND_D, 0x2a6ab8, 0, 0.7);
    k.box(px - POND_W / 2 + 0.15, FY + 0.28, pz, 0.3, 0.14, POND_D, 0xc8d8e0);
    r.solid(px, FY, pz, POND_W / 2, 0.14, POND_D / 2);
    const koiGeo = new THREE.SphereGeometry(0.22, 8, 6).scale(1, 0.38, 0.55);
    const koiMesh = new THREE.InstancedMesh(koiGeo, mats.std({ roughness: 0.5 }), 10);
    koiMesh.name = 'glasshouse-koi';
    for (let i = 0; i < 10; i++) {
      this.koi.push({ angle: i * 0.7, radius: 0.7 + (i % 3) * 0.7, speed: 0.35 + (i % 4) * 0.08, y: FY + 0.32 + (i % 3) * 0.03 });
      koiMesh.setColorAt(i, this.col.setHex(i % 3 ? 0xe87a20 : 0xf4e8d8));
    }
    if (koiMesh.instanceColor) koiMesh.instanceColor.needsUpdate = true;
    r.group.add(koiMesh);
    this.koiMesh = koiMesh;
    // ---- seedling benches ----
    for (const [u, v] of [[-5, 5.2], [0, 5.2]] as [number, number][]) {
      const x = this.X(u), z = this.Z(v);
      k.box(x, FY, z, 3.6, 0.85, 0.7, WOOD);
      k.box(x, FY + 0.85, z, 3.8, 0.06, 0.8, WOOD_D);
      for (let i = 0; i < 5; i++) {
        k.prism(x - 1.5 + i * 0.75, FY + 0.91, z, 0.11, 0.22, TERRA, 6);
        k.lump(x - 1.5 + i * 0.75, FY + 1.13, z, 0.12, 0.12, 0.12, [GREEN, LEAF, GREEN2][i % 3]);
      }
      r.solid(x, FY, z, 1.8, 0.42, 0.35);
      r.look(x, FY, z - 1.2, Math.PI);
    }
    // ---- watering station ----
    k.box(this.stationPos.x, FY, this.stationPos.z, 0.7, 1.3, 1.4, 0x3a6ab8);
    k.box(this.stationPos.x, FY + 1.3, this.stationPos.z, 0.9, 0.1, 1.6, 0x7fe8f0, 0, 1.0);
    k.box(this.stationPos.x + 0.45, FY + 0.5, this.stationPos.z, 0.3, 0.08, 0.3, 0x1a2a3a);
    r.solid(this.stationPos.x, FY, this.stationPos.z, 0.35, 0.65, 0.7);
    r.lamp(this.stationPos.x, FY + 1.8, this.stationPos.z, 3.2);
    // hanging vines from the roof
    for (let i = 0; i < 6; i++) k.prism(this.X(-8 + i * 3.2), FY + H - 0.9, this.Z(i % 2 ? 4.2 : -4.2), 0.09, 0.9, GREEN, 6);
    r.door('swing', CX, FY, this.Z(-HD), 0, -1, 2.2, 2.5, doorMaterial(), 0x4aa84e);
    r.tick = (t, dt) => this.tickRoom(t, dt);
    r.finish(new THREE.Vector3(CX - HW, FY, CZ - HD), new THREE.Vector3(CX + HW, FY + H, CZ + HD),
      { x: this.stationPos.x + 1, y: FY, z: this.stationPos.z, yaw: Math.PI / 2 }, { x: CX, z: this.Z(-HD), nx: 0, nz: -1, dist: 35 });
    this.room.group.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh && !this.kitMat && m.name.startsWith('interior-Glasshouse@')) this.kitMat = m.material as THREE.MeshStandardMaterial;
    });
    // exterior shell + sign
    const ex = new DressKit(256);
    ex.box(CX, FY + H + 0.1, CZ, W + 0.3, 0.14, D + 0.3, WOOD_D);
    for (const s of [-1, 1]) { ex.box(this.X(s * (HW + 0.05)), FY + H + 0.17, CZ, 0.2, 0.4, D + 0.3, GREEN); ex.box(CX, FY + H + 0.17, this.Z(s * (HD + 0.05)), W + 0.3, 0.4, 0.2, GREEN); }
    ex.flush(r.ext, 'glasshouse-shell', sharedDressMaterial(), 420, true);
    const signTex = canvasTex(720, 88, (g) => {
      g.fillStyle = '#0e2a12'; g.fillRect(0, 0, 720, 88);
      g.font = 'bold 44px Rajdhani, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.shadowColor = '#4ae86a'; g.shadowBlur = 16; g.fillStyle = '#d8ffe0'; g.fillText('THE GLASSHOUSE', 360, 46);
    });
    this.signMat = new THREE.MeshStandardMaterial({ map: signTex, emissiveMap: signTex, emissive: 0xffffff, emissiveIntensity: 1.2, roughness: 0.4 });
    const sign = new THREE.Mesh(new THREE.PlaneGeometry(11, 1.34), this.signMat);
    sign.position.set(CX, FY + H + 0.55, this.Z(-HD) - 0.12); sign.name = 'glasshouse-sign';
    sign.rotation.y = Math.PI; r.ext.add(sign);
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
    this.person(false, this.X(-5), this.Z(-2.2), Math.PI / 2, 'idle', 'gardener');
    this.person(true, this.X(3), this.Z(2.2), -Math.PI / 2, 'idle', 'gardener');
    for (let i = 0; i < 6; i++) this.visitors.push(this.person(i % 2 === 1, 0, 0, 0, 'walk', 'visitor', i * 4.2));
  }

  /** Visitor path: rectangle x -8.5..2.6, z -2.2..2.2 (between the beds). */
  private pathPos(s: number, out: { x: number; z: number; yaw: number }) {
    const x0 = -8.5, x1 = 2.6, z0 = -2.2, z1 = 2.2;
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
      if (p.kind === 'gardener') p.model.object.rotation.y += Math.sin(t * 0.4 + p.phase) * 0.002;
      else {
        p.s += dt * 0.75;
        this.pathPos(p.s, out);
        p.model.object.position.set(this.X(out.x), FY, this.Z(out.z));
        p.model.object.rotation.y = out.yaw;
      }
    }
    // koi: slow ellipses, surge to the front (west) edge while feeding
    const feeding = this.game.time < this.feedUntil;
    for (let i = 0; i < this.koi.length; i++) {
      const koi = this.koi[i];
      koi.angle += dt * koi.speed * (feeding ? 3.2 : 1);
      const cx = POND_X - (feeding ? 1.7 : 0), rx = feeding ? 0.7 : koi.radius;
      const x = cx + Math.cos(koi.angle) * rx, z = POND_Z + Math.sin(koi.angle) * koi.radius * 0.45;
      this.dummy.position.set(this.X(x), koi.y, this.Z(z));
      this.dummy.rotation.set(0, -koi.angle, 0);
      this.dummy.scale.set(1, 1, 1);
      this.dummy.updateMatrix();
      this.koiMesh.setMatrixAt(i, this.dummy.matrix);
    }
    this.koiMesh.instanceMatrix.needsUpdate = true;
    // shift markers: next target pulses, watered ones go green
    for (let i = 0; i < this.markers.length; i++) {
      const tg = this.targets[i], m = this.markers[i];
      m.visible = this.shiftOn || !tg.done;
      if (this.shiftOn && i === this.shiftNext && !tg.done) m.scale.setScalar(1.25 + Math.sin(t * 6) * 0.2);
      else m.scale.setScalar(1);
      m.material = this.markerMat;
    }
  }

  private startShift() {
    this.shiftOn = true; this.shiftLeft = SHIFT_TIME; this.shiftNext = 0; this.holdT = 0;
    for (const tg of this.targets) tg.done = false;
    this.pTitle.textContent = 'WATERING SHIFT'; this.pMark.style.display = 'none';
    this.panel.style.display = 'block';
    this.game.bus.emit('toast', { big: 'SHIFT STARTED', small: 'Water the 8 marked plants in order - wilted ones first' });
  }

  private endShift(pay: boolean) {
    const done = this.shiftNext;
    this.shiftOn = false; this.holdT = 0; this.panel.style.display = 'none';
    if (pay && done > 0) {
      const wilted = this.targets.slice(0, done).filter((tg) => tg.wilted).length;
      const amount = Math.min(250, 110 + 12 * done + 10 * wilted);
      this.game.bus.emit('cash', { amount, reason: 'glasshouse watering shift' });
      this.game.bus.emit('toast', { big: 'SHIFT DONE', small: `${done}/8 plants watered: +${amount} dollars` });
    } else if (pay) this.game.bus.emit('toast', { big: 'SHIFT OVER', small: 'No plants watered - no pay' });
    else this.game.bus.emit('toast', { big: 'SHIFT ABANDONED', small: 'The gardeners shake their heads' });
  }

  private updateShift(dt: number) {
    this.shiftLeft -= dt;
    if (this.shiftLeft <= 0) { this.endShift(true); return; }
    const tg = this.targets[this.shiftNext];
    if (!tg) { this.endShift(true); return; }
    const near = this.dist(tg.x, tg.z) < 2.2;
    if (near && this.game.input.down('KeyE')) {
      this.holdT += dt;
      this.pFill.style.width = `${(this.holdT / 2 * 100).toFixed(0)}%`;
      const label = `WATERING ${this.shiftNext + 1}/8${tg.wilted ? ' - WILTED (bonus)' : ''} - HOLD E ${(this.holdT / 2 * 100).toFixed(0)}% - ${Math.ceil(this.shiftLeft)} s left`;
      if (label !== this.lastBody) { this.pBody.textContent = label; this.lastBody = label; }
      if (this.holdT >= 2) {
        tg.done = true; this.holdT = 0; this.shiftNext++;
        this.pFill.style.width = '0%';
        if (this.shiftNext >= this.targets.length) this.endShift(true);
      }
    } else {
      this.holdT = Math.max(0, this.holdT - dt * 2);
      this.pFill.style.width = `${(this.holdT / 2 * 100).toFixed(0)}%`;
      const label = `NEXT PLANT ${this.shiftNext + 1}/8${tg.wilted ? ' (wilted)' : ''} - go to the pulsing marker - ${Math.ceil(this.shiftLeft)} s left`;
      if (label !== this.lastBody) { this.pBody.textContent = label; this.lastBody = label; }
    }
  }

  update(dt: number) {
    const p = this.game.player.position;
    this.visible = this.room.group.visible;
    if (Math.hypot(p.x - CX, p.z - CZ) < 150) this.game.frameBlips.push({ x: CX, z: CZ, color: '#4ae86a' });
    this.signMat.emissiveIntensity = 1.1 + this.game.gfx.night * 0.4;
    const dim = !this.open();
    if (dim !== this.dimmed) {
      this.dimmed = dim;
      if (this.kitMat) this.kitMat.color.setScalar(dim ? 0.32 : 1);
    }
    if (this.shiftOn) {
      if (Math.hypot(p.x - CX, p.z - CZ) > 600 || this.game.player.vehicle || !this.open()) { this.endShift(false); return; }
      if (this.game.input.pressed('KeyE') && this.dist(this.stationPos.x, this.stationPos.z) < 2.2) { this.endShift(false); return; }
      this.updateShift(dt);
      this.hint.style.opacity = '0';
      return;
    }
    if (Math.hypot(p.x - CX, p.z - CZ) > 600 || this.game.player.vehicle) { this.hint.style.opacity = '0'; return; }
    if (!this.open()) {
      this.hint.textContent = 'THE GLASSHOUSE — CLOSED (08:00-20:00)';
      this.hint.style.opacity = Math.hypot(p.x - CX, p.z - CZ) < 60 ? '1' : '0';
      return;
    }
    const nearStation = this.dist(this.stationPos.x + 1, this.stationPos.z) < 2.4;
    const nearPond = this.dist(this.pondPos.x, this.pondPos.z) < 2.4;
    const nearBench = this.dist(this.benchPos.x, this.benchPos.z - 1.2) < 2.6;
    this.hint.textContent = nearStation ? 'E — Start the watering shift (5 min, 8 plants)' : nearPond ? `E — Koi feed · ${FEED_PRICE} dollars · 8 s surge` : nearBench ? `E — Seedling · ${SEED_PRICE} dollars · +10 HP when planted` : '';
    this.hint.style.opacity = this.hint.textContent ? '1' : '0';
    if (!this.game.input.pressed('KeyE')) return;
    if (nearStation) this.startShift();
    else if (nearPond) {
      if (this.game.player.cash < FEED_PRICE) this.game.bus.emit('toast', { big: 'KOI POND', small: `Koi feed is ${FEED_PRICE} dollars` });
      else {
        this.game.bus.emit('cash', { amount: -FEED_PRICE, reason: 'koi feed' });
        this.feedUntil = this.game.time + 8;
        this.game.bus.emit('toast', { big: 'KOI FEED', small: 'The whole pond surges to the front - splashing!' });
      }
    } else if (nearBench) {
      if (this.game.player.cash < SEED_PRICE) this.game.bus.emit('toast', { big: 'SEEDLING BENCH', small: `A seedling is ${SEED_PRICE} dollars` });
      else {
        this.game.bus.emit('cash', { amount: -SEED_PRICE, reason: 'seedling' });
        this.game.player.health = Math.min((this.game.player as any).maxHealth ?? 100, this.game.player.health + 10);
        this.game.bus.emit('toast', { big: 'PLANTED', small: '+10 HP - fresh air and a new sprout' });
      }
    }
  }
}

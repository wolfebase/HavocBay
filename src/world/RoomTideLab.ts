/**
 * S259 — The Intertidal Lab: a 22 x 12 m walk-in marine lab at block centre
 * (-41, 205), north door at (-41, 199) facing -z. Built on the Room / INTERIORS
 * pattern (id 'tidelab'), so InteriorLife opens the door and portal-culls it.
 * Inside: 4 glass tide pools with living rockwork, 2 specimen tanks, a
 * microscope bench, a tide-chart wall, a drying rack and a sample fridge,
 * plus 1 marine scientist and 5 visitors. DO: E at the lab desk starts a
 * 5-minute survey shift — hold E for 2 s on each of 6 marked pools/tanks in
 * order (re-checking a done one resets it) for 120-250 dollars; E at a tide
 * pool buys 3 dollars of starfish feed (8 sea stars stir for 8 s); E at the
 * microscope buys a 5 dollar sample (+10 HP). Open 09:00-19:00.
 * debug() for the on-air test.
 */
import * as THREE from 'three';
import type { Game, System } from '../core/Game';
import { mats } from '../render/Mats';
import { Room, doorMaterial, pane, glowPanel } from './Interiors';
import { DressKit, sharedDressMaterial } from './DressKit';
import { roomShell } from './RoomShell';
import { canvasTex, mergeGeos } from './Materials';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = -41, CZ = 205;
const W = 22, D = 12, FY = 0.18, H = 3.6;
const HW = W / 2, HD = D / 2;
const SAND = 0xd8c9a0, SAND_D = 0xbfa87e, ROCK = 0x7a8288, ROCK_D = 0x565e64;
const TEAL = 0x1e7a86, TEAL_D = 0x14525e, WATER = 0x2a9ab8, GLASS = 0x9fd4dc;
const WHITE = 0xf0ece2, WOOD = 0x8a6a42, WOOD_D = 0x5e4630, CORAL = 0xe07a5a;
const SHIFT_TIME = 300, FEED_PRICE = 3, SAMPLE_PRICE = 5, HOLD = 2;
const POOLS: [number, number][] = [[-7.5, -3.2], [-3.4, -3.2], [-7.5, 3.2], [-3.4, 3.2]];
const TANKS: [number, number][] = [[7.5, -3.6], [7.5, 3.6]];

interface Person { model: CharacterModel; phase: number; kind: 'scientist' | 'visitor'; s: number; }
interface Star { pool: number; angle: number; radius: number; speed: number; yaw: number; }
interface Target { x: number; z: number; label: string; done: boolean; }

export class RoomTideLab implements System {
  private room!: Room;
  private hint: HTMLDivElement;
  private panel: HTMLDivElement;
  private pTitle: HTMLDivElement;
  private pBody: HTMLDivElement;
  private pFill: HTMLDivElement;
  private signMat!: THREE.MeshStandardMaterial;
  private kitMat: THREE.MeshStandardMaterial | null = null;
  private people: Person[] = [];
  private visitors: CharacterModel[] = [];
  private stars: Star[] = [];
  private critters!: THREE.InstancedMesh;
  private markers: THREE.Mesh[] = [];
  private markerMat!: THREE.MeshStandardMaterial;
  private targets: Target[] = [];
  private deskPos = { x: CX + 9.2, z: CZ - 4.6 };
  private microPos = { x: CX + 2.5, z: CZ + 4.6 };
  private feedPos = { x: CX - 7.5, z: CZ - 3.2 };
  private shiftOn = false;
  private shiftLeft = 0;
  private shiftNext = 0;
  private holdT = 0;
  private feedUntil = 0;
  private sampleCooldownUntil = 0;
  private visible = false;
  private dimmed = false;
  private lastBody = '';
  private dummy = new THREE.Object3D();
  private col = new THREE.Color();

  constructor(private game: Game) {
    (game as any).tideLab = this;
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#bdf3ff;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    this.panel = document.createElement('div');
    this.panel.style.cssText = 'position:fixed;left:50%;bottom:132px;transform:translateX(-50%);width:430px;background:rgba(8,30,38,.92);border:1px solid #2a9ab8;border-radius:10px;padding:12px 16px;color:#d8f6ff;font-family:Rajdhani,sans-serif;z-index:35;display:none;box-shadow:0 0 26px rgba(42,154,184,.35)';
    this.pTitle = document.createElement('div');
    this.pTitle.style.cssText = 'font-size:22px;font-weight:800;letter-spacing:2px;color:#7fe8ff;text-align:center';
    this.pBody = document.createElement('div');
    this.pBody.style.cssText = 'font-size:16px;text-align:center;margin-top:4px;min-height:22px';
    this.pFill = document.createElement('div');
    this.pFill.style.cssText = 'height:100%;width:100%;background:linear-gradient(90deg,#1e7a86,#7fe8ff)';
    const bar = document.createElement('div');
    bar.style.cssText = 'position:relative;height:14px;margin-top:10px;background:#0e2832;border:1px solid #2a9ab8;border-radius:7px;overflow:hidden';
    bar.append(this.pFill);
    this.panel.append(this.pTitle, this.pBody, bar);
    (document.getElementById('ui') ?? document.body).appendChild(this.panel);
    this.build();
    this.buildPeople();
  }

  debug() {
    return {
      active: this.open(), visible: this.visible, x: CX, z: CZ,
      visitors: this.visitors.length, stars: this.stars.length,
      surveying: this.shiftOn, surveyNext: this.shiftNext,
      feeding: this.game.time < this.feedUntil, tod: +this.game.gfx.timeOfDay.toFixed(2),
    };
  }

  private X(u: number) { return CX + u; }
  private Z(v: number) { return CZ + v; }
  private open() { const h = this.game.gfx.timeOfDay; return h >= 9 && h < 19; }
  private dist(x: number, z: number) { const p = this.game.player.position; return Math.hypot(p.x - x, p.z - z); }

  private build() {
    const root = new THREE.Group(); root.name = 'tidelab-root'; this.game.gfx.scene.add(root);
    const r = new Room('Intertidal Lab', this.game.world, root, 0xcfeeff);
    this.room = r;
    const k = r.kit;
    // wet sand-tile floor
    for (let i = 0; i < 44; i++) for (let j = 0; j < 24; j++)
      k.box(this.X(-HW + 0.3 + i * 0.5), FY, this.Z(-HD + 0.3 + j * 0.5), 0.5, 0.02, 0.5, (i + j) % 2 ? SAND : SAND_D, 0, 0, 4);
    // south wall solid, north wall with door gap (door at CZ-HD, facing -z)
    k.box(CX, FY, this.Z(HD), W, H, 0.15, WHITE);
    r.solid(CX, FY, this.Z(HD), HW, H / 2, 0.08);
    k.box(this.X(-9.9), FY, this.Z(-HD), 6.7, H, 0.15, WHITE);
    k.box(this.X(9.9), FY, this.Z(-HD), 6.7, H, 0.15, WHITE);
    k.box(CX, FY + 2.6, this.Z(-HD), 2.2, H - 2.6, 0.15, WHITE);
    r.solid(this.X(-9.9), FY, this.Z(-HD), 3.35, H / 2, 0.08);
    r.solid(this.X(9.9), FY, this.Z(-HD), 3.35, H / 2, 0.08);
    r.solid(CX, FY + 2.6, this.Z(-HD), 1.1, (H - 2.6) / 2, 0.08);
    for (const s of [-1, 1]) {
      k.box(this.X(s * 4.8), FY, this.Z(-HD), 2.6, 1.1, 0.15, WHITE);
      k.box(this.X(s * 4.8), FY + 2.5, this.Z(-HD), 2.6, H - 2.5, 0.15, WHITE);
      pane(r.ext, this.X(s * 4.8), FY + 1.1, this.Z(-HD), 2.6, 1.4, 0.03, 'tidelab-glass');
      r.window(this.X(s * 4.8), FY + 1.8, this.Z(-HD), 0, -1, 1.3);
      r.impostor(glowPanel(this.X(s * 4.8), FY + 1.1, this.Z(-HD - 0.25), 2.6, 1.4, 0.02, 0x9fd4dc, 'tidelab-impostor'));
    }
    // side walls + ceiling
    for (const s of [-1, 1]) {
      k.box(this.X(s * HW), FY, CZ, 0.15, H, D, TEAL_D);
      r.solid(this.X(s * HW), FY, CZ, 0.08, H / 2, HD);
    }
    k.box(CX, FY + H, CZ, W + 0.2, 0.12, D + 0.2, 0xd8e8ea);
    for (const [u, v] of [[-8, -4], [-4, -4], [0, -4], [4, -4], [8, -4], [-8, 4], [-4, 4], [0, 4], [4, 4], [8, 4]] as [number, number][])
      r.lamp(this.X(u), FY + H - 0.25, this.Z(v), 4.4);
    // ---- 4 glass tide pools with rockwork ----
    for (const [pu, pv] of POOLS) {
      const x = this.X(pu), z = this.Z(pv);
      k.box(x, FY, z, 3.6, 0.5, 2.8, ROCK);
      k.box(x, FY + 0.5, z, 3.3, 0.1, 2.5, WATER, 0, 0.6);
      k.box(x - 1.5, FY + 0.5, z, 0.5, 0.35, 2.3, ROCK_D);
      k.box(x + 1.4, FY + 0.5, z, 0.6, 0.3, 1.2, ROCK);
      k.lump(x - 0.9, FY + 0.62, z + 0.7, 0.4, 0.14, 0.4, CORAL);
      k.lump(x + 0.6, FY + 0.62, z - 0.6, 0.35, 0.12, 0.35, 0xe8b84a);
      k.prism(x + 1.1, FY + 0.5, z + 0.8, 0.18, 0.3, TEAL, 6);
      r.glass(x, FY + 0.55, z, 3.3, 0.35, 2.5);
      r.solid(x, FY, z, 1.8, 0.25, 1.4);
      r.lamp(x, FY + 2.4, z, 3.4);
      r.look(x + 2.1, FY, z, -Math.PI / 2);
    }
    // ---- 2 specimen tanks ----
    for (const [tu, tv] of TANKS) {
      const x = this.X(tu), z = this.Z(tv);
      k.box(x, FY, z, 2.6, 1.1, 1.8, TEAL);
      k.box(x, FY + 1.1, z, 2.4, 0.55, 1.6, WATER, 0, 0.7);
      k.lump(x - 0.6, FY + 1.7, z, 0.45, 0.18, 0.4, CORAL);
      k.lump(x + 0.5, FY + 1.7, z + 0.3, 0.35, 0.15, 0.35, 0x6ab86a);
      r.glass(x, FY + 1.1, z, 2.4, 0.6, 1.6);
      r.solid(x, FY, z, 1.3, 0.55, 0.9);
      r.lamp(x, FY + 2.3, z, 3.2);
    }
    // ---- lab desk, microscope bench, fridge, drying rack, tide-chart wall ----
    k.box(this.deskPos.x, FY, this.deskPos.z, 2.4, 0.85, 0.8, WOOD);
    k.box(this.deskPos.x, FY + 0.85, this.deskPos.z, 2.5, 0.06, 0.9, WOOD_D);
    k.lump(this.deskPos.x - 0.6, FY + 0.95, this.deskPos.z, 0.25, 0.12, 0.2, GLASS);
    k.prism(this.deskPos.x + 0.7, FY + 0.91, this.deskPos.z, 0.12, 0.35, ROCK, 6);
    r.solid(this.deskPos.x, FY, this.deskPos.z, 1.2, 0.42, 0.4);
    r.lamp(this.deskPos.x, FY + 2.2, this.deskPos.z, 3.4);
    r.look(this.deskPos.x, FY, this.deskPos.z - 1.2, Math.PI);
    k.box(this.microPos.x, FY, this.microPos.z, 2.8, 0.85, 0.8, WOOD);
    k.box(this.microPos.x, FY + 0.85, this.microPos.z, 2.9, 0.06, 0.9, 0xe8e2d0);
    k.prism(this.microPos.x - 0.7, FY + 0.91, this.microPos.z, 0.07, 0.5, ROCK_D, 6);
    k.box(this.microPos.x + 0.8, FY + 0.91, this.microPos.z, 0.5, 0.06, 0.4, TEAL);
    r.solid(this.microPos.x, FY, this.microPos.z, 1.4, 0.42, 0.4);
    r.lamp(this.microPos.x, FY + 2.2, this.microPos.z, 3.4);
    r.look(this.microPos.x, FY, this.microPos.z - 1.2, Math.PI);
    k.box(this.X(9.6), FY, this.Z(1.2), 1.0, 2.0, 1.6, GLASS);
    k.box(this.X(9.6), FY + 2.0, this.Z(1.2), 1.05, 0.08, 1.65, TEAL_D);
    r.solid(this.X(9.6), FY, this.Z(1.2), 0.5, 1.0, 0.8);
    for (let i = 0; i < 4; i++) {
      k.box(this.X(-2.2 + i * 0.55), FY + 2.2, this.Z(4.9), 0.06, 0.04, 1.4, ROCK_D);
      k.lump(this.X(-2.2 + i * 0.55), FY + 2.0, this.Z(4.9), 0.14, 0.18, 0.3, [CORAL, 0x6ab86a, 0xe8b84a, TEAL][i]);
    }
    k.box(this.X(-0.5), FY + 1.9, this.Z(HD - 0.1), 4.5, 1.1, 0.08, 0x2a4a66);
    k.box(this.X(-0.5), FY + 1.9, this.Z(HD - 0.18), 4.2, 0.9, 0.04, 0x7fe8f0, 0, 0.9);
    r.look(this.X(-0.5), FY, this.Z(HD - 1.2), Math.PI);
    r.seat(this.X(1.2), FY, this.Z(0), -Math.PI / 2);
    r.seat(this.X(1.2), FY, this.Z(-2), -Math.PI / 2);
    this.buildCritters(r);
    // survey targets: 4 pools then 2 tanks, in order
    const spots: [number, number, string][] = [
      [POOLS[0][0], POOLS[0][1], 'Pool 1'], [POOLS[1][0], POOLS[1][1], 'Pool 2'],
      [POOLS[2][0], POOLS[2][1], 'Pool 3'], [POOLS[3][0], POOLS[3][1], 'Pool 4'],
      [TANKS[0][0], TANKS[0][1], 'Tank A'], [TANKS[1][0], TANKS[1][1], 'Tank B'],
    ];
    this.markerMat = mats.std({ color: 0xffd23f, emissive: 0xffa020, emissiveIntensity: 1.6, roughness: 0.4 });
    for (const [u, v, label] of spots) {
      this.targets.push({ x: this.X(u), z: this.Z(v), label, done: false });
      const m = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.6, 0.12), this.markerMat);
      m.position.set(this.X(u), FY + 0.9, this.Z(v) - 1.55);
      m.name = `tidelab-marker-${label}`; r.group.add(m); this.markers.push(m);
    }
    r.door('swing', CX, FY, this.Z(-HD), 0, -1, 2.2, 2.5, doorMaterial(), 0x2a9ab8);
    r.tick = (t, dt) => this.tickRoom(t, dt);
    r.finish(new THREE.Vector3(CX - HW, FY, CZ - HD), new THREE.Vector3(CX + HW, FY + H, CZ + HD),
      { x: this.deskPos.x, y: FY, z: this.deskPos.z, yaw: Math.PI }, { x: CX, z: this.Z(-HD), nx: 0, nz: -1, dist: 35 });
    this.room.group.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh && !this.kitMat && m.name.startsWith('interior-Intertidal Lab@')) this.kitMat = m.material as THREE.MeshStandardMaterial;
    });
    // exterior shell + sign
    const ex = new DressKit(256);
    ex.box(CX, FY + H + 0.1, CZ, W + 0.3, 0.14, D + 0.3, TEAL_D);
    for (const s of [-1, 1]) { ex.box(this.X(s * (HW + 0.05)), FY + H + 0.17, CZ, 0.2, 0.4, D + 0.3, TEAL); ex.box(CX, FY + H + 0.17, this.Z(s * (HD + 0.05)), W + 0.3, 0.4, 0.2, TEAL); }
    roomShell(r, ex, 0xf0ece2, false, 2);
    ex.flush(r.ext, 'tidelab-shell', sharedDressMaterial(), 420, true);
    const signTex = canvasTex(720, 88, (g) => {
      g.fillStyle = '#082a34'; g.fillRect(0, 0, 720, 88);
      g.font = 'bold 42px Rajdhani, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.shadowColor = '#2ad4f0'; g.shadowBlur = 16; g.fillStyle = '#d8f6ff'; g.fillText('INTERTIDAL LAB', 360, 46);
    });
    this.signMat = new THREE.MeshStandardMaterial({ map: signTex, emissiveMap: signTex, emissive: 0xffffff, emissiveIntensity: 1.2, roughness: 0.4 });
    const sign = new THREE.Mesh(new THREE.PlaneGeometry(11, 1.34), this.signMat);
    sign.position.set(CX, FY + H + 0.55, this.Z(-HD) - 0.12); sign.name = 'tidelab-sign';
    sign.rotation.y = Math.PI; r.ext.add(sign);
  }

  /** One InstancedMesh: 8 sea stars + 8 anemone blobs, 4 per pool. */
  private buildCritters(r: Room) {
    const armGeos: THREE.BufferGeometry[] = [];
    for (let i = 0; i < 5; i++) {
      const g = new THREE.BoxGeometry(0.09, 0.05, 0.34);
      g.translate(0, 0, 0.13); g.rotateY((i / 5) * Math.PI * 2);
      armGeos.push(g);
    }
    const starGeo = mergeGeos(armGeos);
    this.critters = new THREE.InstancedMesh(starGeo, mats.std({ roughness: 0.7 }), 16);
    this.critters.name = 'tidelab-critters';
    const palette = [0xe87a5a, 0xe8b84a, 0x6ab86a, 0xb86ae8, 0xe86a6a, 0x5ab8e8];
    for (let i = 0; i < 16; i++) {
      const pool = i % 4;
      this.stars.push({ pool, angle: i * 0.9, radius: 0.5 + (i % 3) * 0.45, speed: 0.25 + (i % 4) * 0.07, yaw: i * 1.3 });
      this.critters.setColorAt(i, this.col.setHex(palette[i % palette.length]));
    }
    if (this.critters.instanceColor) this.critters.instanceColor.needsUpdate = true;
    r.group.add(this.critters);
  }

  private person(female: boolean, x: number, z: number, yaw: number, clip: 'idle' | 'walk', kind: Person['kind'], s = 0): CharacterModel {
    const m = new CharacterModel(female ? MODELS.woman : MODELS.man);
    m.applyLook(randomLook('casual', female, () => 0.15 + this.people.length * 0.13));
    m.object.position.set(x, FY, z);
    m.object.rotation.y = yaw;
    m.object.visible = false;
    this.room.group.add(m.object);
    m.whenReady.then(() => m.play(clip, 0)).catch(() => {});
    this.people.push({ model: m, phase: this.people.length * 1.37, kind, s });
    return m;
  }

  private buildPeople() {
    this.person(false, this.deskPos.x, this.deskPos.z - 1.1, Math.PI, 'idle', 'scientist');
    for (let i = 0; i < 5; i++) this.visitors.push(this.person(i % 2 === 1, 0, 0, 0, 'walk', 'visitor', i * 5.3));
  }

  /** Visitor loop: rectangle through the middle of the room, clear of pools/tanks. */
  private pathPos(s: number, out: { x: number; z: number; yaw: number }) {
    const x0 = -2.2, x1 = 5.4, z0 = -4.6, z1 = 3.4;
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
      if (p.kind === 'scientist') p.model.object.rotation.y += Math.sin(t * 0.35 + p.phase) * 0.002;
      else {
        p.s += dt * 0.8;
        this.pathPos(p.s, out);
        p.model.object.position.set(this.X(out.x), FY, this.Z(out.z));
        p.model.object.rotation.y = out.yaw;
      }
    }
    const feeding = this.game.time < this.feedUntil;
    for (let i = 0; i < this.stars.length; i++) {
      const st = this.stars[i];
      const [pu, pv] = POOLS[st.pool];
      st.angle += dt * st.speed * (feeding ? 4 : 1);
      const cx = pu + (feeding ? 1.1 : 0), rx = feeding ? 0.45 : st.radius;
      this.dummy.position.set(this.X(cx + Math.cos(st.angle) * rx), FY + 0.62 + Math.sin(t * 2 + i) * 0.015, this.Z(pv + Math.sin(st.angle) * st.radius * 0.5));
      this.dummy.rotation.set(0, st.yaw + (feeding ? t * 0.8 : 0), 0);
      this.dummy.scale.setScalar(i % 2 ? 1.15 : 0.85);
      this.dummy.updateMatrix();
      this.critters.setMatrixAt(i, this.dummy.matrix);
    }
    this.critters.instanceMatrix.needsUpdate = true;
    for (let i = 0; i < this.markers.length; i++) {
      const m = this.markers[i];
      m.visible = this.shiftOn && i === this.shiftNext;
      if (m.visible) m.scale.setScalar(1.25 + Math.sin(t * 6) * 0.2);
      else m.scale.setScalar(1);
      m.material = this.markerMat;
    }
  }

  private startShift() {
    this.shiftOn = true; this.shiftLeft = SHIFT_TIME; this.shiftNext = 0; this.holdT = 0;
    for (const tg of this.targets) tg.done = false;
    this.pTitle.textContent = 'SURVEY SHIFT'; this.panel.style.display = 'block';
    this.game.bus.emit('toast', { big: 'SURVEY STARTED', small: 'Hold E for 2 s on each of the 6 marked pools and tanks, in order' });
  }

  private endShift(pay: boolean) {
    const done = this.targets.filter((t) => t.done).length;
    this.shiftOn = false; this.holdT = 0; this.panel.style.display = 'none';
    if (pay && done > 0) {
      const amount = Math.min(250, 120 + 20 * done);
      this.game.bus.emit('cash', { amount, reason: 'tide lab survey shift' });
      this.game.bus.emit('toast', { big: 'SURVEY DONE', small: `${done}/6 surveyed: +${amount} dollars` });
    } else if (pay) this.game.bus.emit('toast', { big: 'SURVEY OVER', small: 'No pools surveyed - no pay' });
    else this.game.bus.emit('toast', { big: 'SURVEY ABANDONED', small: 'The scientist reshelves the charts' });
  }

  private updateShift(dt: number) {
    this.shiftLeft -= dt;
    if (this.shiftLeft <= 0) { this.endShift(true); return; }
    const tg = this.targets[this.shiftNext];
    if (!tg) { this.endShift(true); return; }
    // Re-checking an already-done pool/tank resets it: first undone becomes next.
    for (let i = 0; i < this.targets.length; i++) {
      const d = this.targets[i];
      if (!d.done || i === this.shiftNext) continue;
      if (this.dist(d.x, d.z) < 2.2 && this.game.input.down('KeyE')) {
        d.done = false;
        this.shiftNext = this.targets.findIndex((t) => !t.done);
        this.holdT = 0;
        this.game.bus.emit('toast', { big: 'RE-CHECKED', small: `${d.label} needs surveying again` });
        return;
      }
    }
    const near = this.dist(tg.x, tg.z) < 2.4;
    if (near && this.game.input.down('KeyE')) {
      this.holdT += dt;
      this.pFill.style.width = `${(this.holdT / HOLD * 100).toFixed(0)}%`;
      const label = `SURVEYING ${tg.label} ${this.shiftNext + 1}/6 - HOLD E ${(this.holdT / HOLD * 100).toFixed(0)}% - ${Math.ceil(this.shiftLeft)} s left`;
      if (label !== this.lastBody) { this.pBody.textContent = label; this.lastBody = label; }
      if (this.holdT >= HOLD) {
        tg.done = true; this.holdT = 0; this.shiftNext = this.targets.findIndex((t) => !t.done);
        this.pFill.style.width = '0%';
        if (this.shiftNext < 0) this.endShift(true);
      }
    } else {
      this.holdT = Math.max(0, this.holdT - dt * 2);
      this.pFill.style.width = `${(this.holdT / HOLD * 100).toFixed(0)}%`;
      const label = `NEXT: ${tg.label} ${this.shiftNext + 1}/6 - go to the pulsing marker - ${Math.ceil(this.shiftLeft)} s left`;
      if (label !== this.lastBody) { this.pBody.textContent = label; this.lastBody = label; }
    }
  }

  update(dt: number) {
    const p = this.game.player.position;
    this.visible = this.room.group.visible;
    if (Math.hypot(p.x - CX, p.z - CZ) < 150) this.game.frameBlips.push({ x: CX, z: CZ, color: '#7fe8ff' });
    this.signMat.emissiveIntensity = 1.1 + this.game.gfx.night * 0.4;
    const dim = !this.open();
    if (dim !== this.dimmed) {
      this.dimmed = dim;
      if (this.kitMat) this.kitMat.color.setScalar(dim ? 0.32 : 1);
    }
    if (this.shiftOn) {
      if (Math.hypot(p.x - CX, p.z - CZ) > 600 || this.game.player.vehicle || !this.open()) { this.endShift(false); return; }
      if (this.game.input.pressed('KeyE') && this.dist(this.deskPos.x, this.deskPos.z) < 2.4) { this.endShift(false); return; }
      this.updateShift(dt);
      this.hint.style.opacity = '0';
      return;
    }
    if (Math.hypot(p.x - CX, p.z - CZ) > 600 || this.game.player.vehicle) { this.hint.style.opacity = '0'; return; }
    if (!this.open()) {
      this.hint.textContent = 'THE INTERTIDAL LAB — CLOSED (09:00-19:00)';
      this.hint.style.opacity = Math.hypot(p.x - CX, p.z - CZ) < 60 ? '1' : '0';
      return;
    }
    const nearDesk = this.dist(this.deskPos.x, this.deskPos.z) < 2.4;
    const nearMicro = this.dist(this.microPos.x, this.microPos.z) < 2.4;
    const nearFeed = this.dist(this.feedPos.x, this.feedPos.z) < 2.6;
    this.hint.textContent = nearDesk ? 'E — Start the survey shift (5 min, 6 pools)' : nearMicro ? `E — Sample under the microscope · ${SAMPLE_PRICE} dollars · +10 HP` : nearFeed ? `E — Starfish feed · ${FEED_PRICE} dollars · 8 s stir` : '';
    this.hint.style.opacity = this.hint.textContent ? '1' : '0';
    if (!this.game.input.pressed('KeyE')) return;
    if (nearDesk) this.startShift();
    else if (nearMicro) {
      if (this.game.time < this.sampleCooldownUntil) { this.game.bus.emit('toast', { big: 'MICROSCOPE', small: 'Sample just prepared - give the bench a moment' }); return; }
      if (this.game.player.cash < SAMPLE_PRICE) this.game.bus.emit('toast', { big: 'MICROSCOPE', small: `A sample is ${SAMPLE_PRICE} dollars` });
      else {
        this.game.bus.emit('cash', { amount: -SAMPLE_PRICE, reason: 'tide lab sample' });
        this.game.player.health = Math.min((this.game.player as any).maxHealth ?? 100, this.game.player.health + 10);
        this.sampleCooldownUntil = this.game.time + 30;
        this.game.bus.emit('toast', { big: 'SAMPLE SLIDE', small: '+10 HP - a glittering plankton parade' });
      }
    } else if (nearFeed) {
      if (this.game.player.cash < FEED_PRICE) this.game.bus.emit('toast', { big: 'TIDE POOL', small: `Starfish feed is ${FEED_PRICE} dollars` });
      else {
        this.game.bus.emit('cash', { amount: -FEED_PRICE, reason: 'starfish feed' });
        this.feedUntil = this.game.time + 8;
        this.game.bus.emit('toast', { big: 'STARFISH FEED', small: 'All eight sea stars stir up to the front!' });
      }
    }
  }
}

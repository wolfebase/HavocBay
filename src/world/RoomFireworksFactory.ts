/**
 * S261 - The Bayline Fireworks Factory: 24 x 14 m walk-in pyrotechnics
 * workshop at block centre (-369, -287), north door at (-369, -279)
 * facing -z. Built on the Room / INTERIORS pattern (id 'fireworks'), so
 * InteriorLife opens the door and portal-culls it. Inside: 6 assembly
 * benches, a powder store, mortar racks, a drying room, a packing table
 * and a warning-lamp rig, plus 1 pyrotechnician and 4 apprentices.
 * DO: E at a bench starts a 5-minute assembly shift - build 6 rockets
 * in order (A/D to pick fuse / powder / star, hold E for 2 s, a wrong
 * part resets that rocket) for 150-300 dollars; E at the test rack
 * starts a volley - hit E in the green zone 3 times on a sweeping
 * timing bar to fire bursts from the fenced test yard for 100-200
 * dollars; E at the packing table buys a 5 dollar hot drink (+10 HP).
 * Open 09:00-21:00, red warning lamps at night. debug() for the test.
 */
import * as THREE from 'three';
import { mats } from '../render/Mats';
import type { Game, System } from '../core/Game';
import { Room, doorMaterial, pane, glowPanel } from './Interiors';
import { DressKit, sharedDressMaterial } from './DressKit';
import { roomShell } from './RoomShell';
import { canvasTex, mergeGeos } from './Materials';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = -369, CZ = -287;
const W = 24, D = 14, FY = 0.18, H = 3.6;
const HW = W / 2, HD = D / 2;
const WALL = 0x6a5a4a, WALL_D = 0x4a3a30, WOOD = 0x8a6a42, WOOD_D = 0x5e4630;
const COPPER = 0xb87333, BRASS = 0xd9a441, RED = 0xd83a3a, YELLOW = 0xffd23f;
const TEAL = 0x2ab8c8, PAPER = 0xe8e0cc, DARK = 0x222028;
const PARTS = ['FUSE', 'POWDER', 'STAR'];
const PART_COL = [0xff8a3a, 0x2ab8c8, 0xffd23f];
const ROCKET_COL = [0xd83a3a, 0xff8a3a, 0xffd23f, 0x2ab8c8, 0x9a4ad8, 0x3ad86a];
const BUILD_TIME = 300, VOLLEY_TIME = 180, HOLD_T = 2, DRINK_PRICE = 5;
const NPT = 1200;
const BENCH_X = [-9, -5.4, -1.8, 1.8, 5.4, 9];

interface Person { model: CharacterModel; phase: number; kind: 'tech' | 'apprentice'; s: number; }

export class RoomFireworksFactory implements System {
  private room!: Room;
  private hint: HTMLDivElement;
  private panel: HTMLDivElement;
  private pTitle: HTMLDivElement;
  private pBody: HTMLDivElement;
  private pFill: HTMLDivElement;
  private signMat!: THREE.MeshStandardMaterial;
  private lampMat!: THREE.MeshStandardMaterial;
  private kitMat: THREE.MeshStandardMaterial | null = null;
  private people: Person[] = [];
  private apprentices: CharacterModel[] = [];
  private rockets!: THREE.InstancedMesh;
  private mortars!: THREE.InstancedMesh;
  private markers: THREE.Mesh[] = [];
  private markerMat!: THREE.MeshStandardMaterial;
  private benchPos: { x: number; z: number }[] = BENCH_X.map((u) => ({ x: CX + u, z: CZ - 3.5 }));
  private testPos = { x: CX, z: CZ + 5 };
  private packPos = { x: CX - 9.5, z: CZ + 4.8 };
  private yard = { x: CX, z: CZ + HD + 14 };
  private buildOn = false;
  private buildLeft = 0;
  private buildIdx = 0;
  private buildStage = 0;
  private buildPick = 0;
  private buildHold = 0;
  private volleyOn = false;
  private volleyLeft = 0;
  private volleyHits = 0;
  private volleySweep = 0;
  private volleyDir = 1;
  private drinkUntil = 0;
  private visible = false;
  private dimmed = false;
  private lastBody = '';
  private dummy = new THREE.Object3D();
  private col = new THREE.Color();
  private geo!: THREE.BufferGeometry;
  private posArr = new Float32Array(NPT * 3);
  private colArr = new Float32Array(NPT * 3);
  private datArr = new Float32Array(NPT * 3);
  private vel = new Float32Array(NPT * 3);
  private life = new Float32Array(NPT);
  private maxLife = new Float32Array(NPT);
  private free = new Int32Array(NPT);
  private freeTop = NPT;
  private points!: THREE.Points;
  private ptsMat!: THREE.ShaderMaterial;
  private alive = 0;
  private burstCount = 0;

  constructor(private game: Game) {
    (game as any).fireworksFactory = this;
    for (let i = 0; i < NPT; i++) this.free[i] = NPT - 1 - i;
    for (let i = 0; i < NPT; i++) this.posArr[i * 3 + 1] = -999;
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffd9a0;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    this.panel = document.createElement('div');
    this.panel.style.cssText = 'position:fixed;left:50%;bottom:132px;transform:translateX(-50%);width:450px;background:rgba(50,25,10,.92);border:1px solid #ffb23a;border-radius:10px;padding:12px 16px;color:#fff0d8;font-family:Rajdhani,sans-serif;z-index:35;display:none;box-shadow:0 0 26px rgba(255,150,40,.35)';
    this.pTitle = document.createElement('div');
    this.pTitle.style.cssText = 'font-size:22px;font-weight:800;letter-spacing:2px;color:#ffd23f;text-align:center';
    this.pBody = document.createElement('div');
    this.pBody.style.cssText = 'font-size:16px;text-align:center;margin-top:4px;min-height:22px';
    this.pFill = document.createElement('div');
    this.pFill.style.cssText = 'height:100%;width:100%;background:linear-gradient(90deg,#ff8a3a,#ffd23f,#3ad86a)';
    const bar = document.createElement('div');
    bar.style.cssText = 'position:relative;height:14px;margin-top:10px;background:#2c1c10;border:1px solid #ffb23a;border-radius:7px;overflow:hidden';
    bar.append(this.pFill);
    this.panel.append(this.pTitle, this.pBody, bar);
    (document.getElementById('ui') ?? document.body).appendChild(this.panel);
    this.build();
    this.buildPeople();
    this.buildParticles();
  }

  debug() {
    return {
      active: this.open(), visible: this.visible, x: CX, z: CZ,
      apprentices: this.apprentices.length, building: this.buildOn, volley: this.volleyOn,
      rockets: this.buildIdx, hits: this.volleyHits, bursts: this.burstCount,
      tod: +this.game.gfx.timeOfDay.toFixed(2),
    };
  }

  private X(u: number) { return CX + u; }
  private Z(v: number) { return CZ + v; }
  private open() { const h = this.game.gfx.timeOfDay; return h >= 9 && h < 21; }
  private dist(x: number, z: number) { const p = this.game.player.position; return Math.hypot(p.x - x, p.z - z); }
  private setLabel(s: string) { if (s !== this.lastBody) { this.pBody.textContent = s; this.lastBody = s; } }

  private build() {
    const root = new THREE.Group(); root.name = 'fireworks-root'; this.game.gfx.scene.add(root);
    const r = new Room('Bayline Fireworks Factory', this.game.world, root, 0xffd9a0);
    this.room = r;
    const k = r.kit;
    // concrete floor with painted safety lines
    k.box(CX, FY, CZ, W, 0.06, D, 0x9a958c);
    for (const u of [-8, -4, 0, 4, 8]) k.box(this.X(u), FY + 0.04, CZ, 0.12, 0.015, D - 1, YELLOW, 0, 0.5);
    k.box(CX, FY + 0.04, this.Z(-4.2), W - 1, 0.015, 0.14, RED, 0, 0.5);
    // north wall with door gap (door at CZ-HD, facing -z) + windows
    k.box(this.X(-10.9), FY, this.Z(-HD), 6.6, H, 0.15, WALL);
    k.box(this.X(10.9), FY, this.Z(-HD), 6.6, H, 0.15, WALL);
    k.box(CX, FY + 2.6, this.Z(-HD), 2.2, H - 2.6, 0.15, WALL);
    r.solid(this.X(-10.9), FY, this.Z(-HD), 3.3, H / 2, 0.08);
    r.solid(this.X(10.9), FY, this.Z(-HD), 3.3, H / 2, 0.08);
    r.solid(CX, FY + 2.6, this.Z(-HD), 1.1, (H - 2.6) / 2, 0.08);
    for (const s of [-1, 1]) {
      k.box(this.X(s * 5), FY, this.Z(-HD), 2.4, 1.1, 0.15, WALL);
      k.box(this.X(s * 5), FY + 2.5, this.Z(-HD), 2.4, H - 2.5, 0.15, WALL);
      pane(r.ext, this.X(s * 5), FY + 1.1, this.Z(-HD), 2.4, 1.4, 0.03, 'fireworks-glass');
      r.window(this.X(s * 5), FY + 1.8, this.Z(-HD), 0, -1, 1.2);
      r.impostor(glowPanel(this.X(s * 5), FY + 1.1, this.Z(-HD - 0.25), 2.4, 1.4, 0.02, 0xffc47a, 'fireworks-impostor'));
    }
    // south wall (test-yard side), side walls, ceiling
    k.box(CX, FY, this.Z(HD), W, H, 0.15, WALL_D);
    r.solid(CX, FY, this.Z(HD), HW, H / 2, 0.08);
    for (const s of [-1, 1]) { k.box(this.X(s * HW), FY, CZ, 0.15, H, D, WALL_D); r.solid(this.X(s * HW), FY, CZ, 0.08, H / 2, HD); }
    k.box(CX, FY + H, CZ, W + 0.2, 0.12, D + 0.2, 0xd8d0c0);
    for (const [u, v] of [[-8, -4], [0, -4], [8, -4], [0, 4]] as [number, number][]) r.lamp(this.X(u), FY + H - 0.25, this.Z(v), 4.4);
    // ---- 6 assembly benches (north row) ----
    this.markerMat = mats.std({ color: YELLOW, emissive: 0xffa020, emissiveIntensity: 1.6, roughness: 0.4 });
    for (let i = 0; i < 6; i++) {
      const { x, z } = this.benchPos[i];
      k.box(x, FY, z, 2.6, 0.8, 0.9, WOOD);
      k.box(x, FY + 0.8, z, 2.7, 0.06, 1.0, WOOD_D);
      k.lump(x - 0.8, FY + 0.86, z, 0.16, 0.08, 0.16, PART_COL[i % 3], 0, 0.8);
      k.lump(x, FY + 0.86, z, 0.12, 0.12, 0.12, BRASS, 0, 1.0);
      k.lump(x + 0.8, FY + 0.86, z, 0.16, 0.08, 0.16, PART_COL[(i + 1) % 3], 0, 0.8);
      r.solid(x, FY, z, 1.3, 0.4, 0.45);
      r.lamp(x, FY + 2.3, z, 3.2);
      r.look(x, FY, z + 1.2, Math.PI);
      const m = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.6, 0.12), this.markerMat);
      m.position.set(x, FY + 1.0, z + 1.2); m.name = `fireworks-marker-${i}`; r.group.add(m); this.markers.push(m);
    }
    this.buildRockets(r);
    // ---- powder store (west): locked cabinet + barrels ----
    k.box(this.X(-11.3), FY, this.Z(-5.6), 1.6, 1.9, 1.2, COPPER);
    k.box(this.X(-11.3), FY + 1.9, this.Z(-5.6), 1.7, 0.08, 1.3, BRASS);
    k.lump(this.X(-11.3), FY + 1.9, this.Z(-5.6), 0.2, 0.06, 0.2, RED, 0, 1.4);
    r.solid(this.X(-11.3), FY, this.Z(-5.6), 0.8, 0.95, 0.6);
    for (let i = 0; i < 3; i++) { k.prism(this.X(-10.4), FY, this.Z(-5.8 + i * 0.85), 0.34, 0.85, i % 2 ? RED : YELLOW, 10); r.solid(this.X(-10.4), FY, this.Z(-5.8 + i * 0.85), 0.34, 0.42, 0.34); }
    // ---- mortar racks (east wall) ----
    for (let i = 0; i < 3; i++) {
      k.box(this.X(11.3), FY, this.Z(-5 + i * 3.4), 0.7, 1.5, 2.4, WOOD_D);
      for (let j = 0; j < 4; j++) k.prism(this.X(11.3), FY, this.Z(-5.8 + i * 3.4 + j * 0.55), 0.11, 0.65, DARK, 10);
      r.solid(this.X(11.3), FY, this.Z(-5 + i * 3.4), 0.35, 0.75, 1.2);
    }
    // ---- drying room (south-west corner): hanging rockets ----
    k.box(this.X(-9.5), FY, this.Z(5.2), 5, 1.5, 0.12, WALL, 0, 0.2);
    k.box(this.X(-9.5), FY + 1.5, this.Z(5.2), 5, 0.08, 0.12, BRASS);
    for (let i = 0; i < 5; i++) k.lump(this.X(-11.4 + i * 1.1), FY + 1.15, this.Z(5.0), 0.14, 0.3, 0.14, ROCKET_COL[i], 0, 0.9);
    // ---- packing table (south-west) + test rack (south centre) ----
    k.box(this.packPos.x, FY, this.packPos.z, 2.6, 0.85, 0.9, WOOD);
    k.box(this.packPos.x, FY + 0.85, this.packPos.z, 2.7, 0.06, 1.0, PAPER);
    for (let i = 0; i < 3; i++) k.lump(this.packPos.x - 0.8 + i * 0.8, FY + 0.91, this.packPos.z, 0.2, 0.09, 0.18, [0xd83a3a, 0x2ab8c8, 0xffd23f][i], 0, 1.0);
    r.solid(this.packPos.x, FY, this.packPos.z, 1.3, 0.42, 0.45);
    r.lamp(this.packPos.x, FY + 2.2, this.packPos.z, 3.4);
    k.box(this.testPos.x, FY, this.testPos.z, 3.2, 0.9, 0.9, WOOD_D);
    for (let i = 0; i < 3; i++) k.prism(this.X(-1 + i * 1), FY + 0.9, this.Z(5), 0.13, 0.7, COPPER, 10);
    r.solid(this.testPos.x, FY, this.testPos.z, 1.6, 0.45, 0.45);
    r.lamp(this.testPos.x, FY + 2.2, this.testPos.z, 3.4);
    // warning-lamp rig on the ceiling: red beacons over the benches
    this.lampMat = mats.unique({ color: 0x330000, emissive: RED, emissiveIntensity: 0.4, roughness: 0.4 });
    for (const u of [-6, 0, 6]) {
      const beacon = new THREE.Mesh(new THREE.SphereGeometry(0.16, 10, 8), this.lampMat);
      beacon.position.set(this.X(u), FY + H - 0.35, this.Z(-3.5)); beacon.name = `fireworks-beacon-${u}`; r.group.add(beacon);
    }
    r.door('swing', CX, FY, this.Z(-HD), 0, -1, 2.2, 2.5, doorMaterial(), 0xffb23a);
    r.tick = (t, dt) => this.tickRoom(t, dt);
    r.finish(new THREE.Vector3(CX - HW, FY, CZ - HD), new THREE.Vector3(CX + HW, FY + H, CZ + HD),
      { x: this.X(7.5), y: FY, z: this.Z(-1), yaw: Math.PI }, { x: CX, z: this.Z(-HD), nx: 0, nz: -1, dist: 35 });
    this.room.group.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh && !this.kitMat && m.name.startsWith('interior-Bayline Fireworks Factory@')) this.kitMat = m.material as THREE.MeshStandardMaterial;
    });
    // exterior shell + sign
    const ex = new DressKit(256);
    ex.box(CX, FY + H + 0.1, CZ, W + 0.3, 0.14, D + 0.3, WALL_D);
    for (const s of [-1, 1]) { ex.box(this.X(s * (HW + 0.05)), FY + H + 0.17, CZ, 0.2, 0.4, D + 0.3, RED); ex.box(CX, FY + H + 0.17, this.Z(s * (HD + 0.05)), W + 0.3, 0.4, 0.2, RED); }
    // fenced test yard south of the room: 5 mortars in a row + fence posts
    for (let i = 0; i < 5; i++) {
      const x = this.yard.x - 8 + i * 4;
      ex.prism(x, 0.18, this.yard.z, 0.5, 1.1, DARK, 10);
      ex.box(x, 0.18, this.yard.z, 0.9, 0.25, 0.9, WOOD_D);
      for (const dz of [-3, 3]) ex.box(x, 0.18, this.yard.z + dz, 0.14, 1.1, 0.14, WOOD_D);
    }
    ex.box(this.yard.x, 0.18, this.yard.z, 22, 0.1, 0.2, RED, 0, 0.6);
    ex.box(this.yard.x, 0.18, this.yard.z, 22, 0.1, 0.2, RED, 0, 0.6);
    roomShell(r, ex, 0x6a5a4a, false, 2);
    ex.flush(r.ext, 'fireworks-shell', sharedDressMaterial(), 420, true);
    const signTex = canvasTex(760, 88, (g) => {
      g.fillStyle = '#2c1c10'; g.fillRect(0, 0, 760, 88);
      g.font = 'bold 38px Rajdhani, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.shadowColor = '#ffb23a'; g.shadowBlur = 16; g.fillStyle = '#fff0d8'; g.fillText('BAYLINE FIREWORKS FACTORY', 380, 46);
    });
    this.signMat = mats.unique({ map: signTex, emissive: 0xffffff, emissiveIntensity: 1.2, roughness: 0.4 }); this.signMat.emissiveMap = signTex;
    const sign = new THREE.Mesh(new THREE.PlaneGeometry(12, 1.39), this.signMat);
    sign.position.set(CX, FY + H + 0.55, this.Z(-HD) - 0.12); sign.name = 'fireworks-sign';
    sign.rotation.y = Math.PI; r.ext.add(sign);
  }

  private buildRockets(r: Room) {
    const body = new THREE.CylinderGeometry(0.12, 0.12, 0.7, 8); body.translate(0, 0.35, 0);
    const nose = new THREE.ConeGeometry(0.12, 0.3, 8); nose.translate(0, 0.85, 0);
    this.rockets = new THREE.InstancedMesh(mergeGeos([body, nose]), mats.std({ roughness: 0.45 }), 6);
    this.rockets.name = 'fireworks-rockets';
    for (let i = 0; i < 6; i++) {
      const { x, z } = this.benchPos[i];
      this.dummy.position.set(x, FY + 0.86, z); this.dummy.rotation.set(0, 0, 0); this.dummy.scale.setScalar(1);
      this.dummy.updateMatrix();
      this.rockets.setMatrixAt(i, this.dummy.matrix);
      this.rockets.setColorAt(i, this.col.setHex(ROCKET_COL[i]));
    }
    if (this.rockets.instanceColor) this.rockets.instanceColor.needsUpdate = true;
    this.rockets.instanceMatrix.needsUpdate = true;
    r.group.add(this.rockets);
    // mortars rack display: one instanced set on the east rack
    const mg = new THREE.CylinderGeometry(0.12, 0.16, 0.55, 8); mg.translate(0, 0.27, 0);
    this.mortars = new THREE.InstancedMesh(mg, mats.std({ roughness: 0.5, metalness: 0.4 }), 12);
    this.mortars.name = 'fireworks-mortars';
    let mi = 0;
    for (let i = 0; i < 3 && mi < 12; i++) for (let j = 0; j < 4 && mi < 12; j++, mi++) {
      this.dummy.position.set(this.X(11.3), FY + 1.5, this.Z(-5.8 + i * 3.4 + j * 0.55));
      this.dummy.rotation.set(0, 0, 0); this.dummy.scale.setScalar(1); this.dummy.updateMatrix();
      this.mortars.setMatrixAt(mi, this.dummy.matrix);
      this.mortars.setColorAt(mi, this.col.setHex([COPPER, DARK, BRASS][mi % 3]));
    }
    if (this.mortars.instanceColor) this.mortars.instanceColor.needsUpdate = true;
    this.mortars.instanceMatrix.needsUpdate = true;
    r.group.add(this.mortars);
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
    this.person(false, this.X(7.5), this.Z(-1), Math.PI, 'idle', 'tech');
    for (let i = 0; i < 4; i++) this.apprentices.push(this.person(i % 2 === 1, 0, 0, 0, 'walk', 'apprentice', i * 7.3));
  }

  private tickRoom(t: number, dt: number) {
    const open = this.open();
    for (const p of this.people) {
      p.model.object.visible = open;
      if (!open) continue;
      p.model.update(dt);
      if (p.kind === 'tech') p.model.object.rotation.y += Math.sin(t * 0.4 + p.phase) * 0.003;
      else {
        // apprentices carry parts along the south aisle
        p.s += dt * 0.85;
        const span = 18, pos = ((p.s % (span * 2)) + span * 2) % (span * 2);
        const u = pos < span ? -9 + pos : 9 - (pos - span);
        p.model.object.position.set(this.X(u), FY, this.Z(2.4 + Math.sin(p.phase) * 0.4));
        p.model.object.rotation.y = pos < span ? Math.PI / 2 : -Math.PI / 2;
      }
    }
    // current-bench marker pulses only while building
    for (let i = 0; i < this.markers.length; i++) {
      const m = this.markers[i];
      m.visible = this.buildOn && i === this.buildIdx;
      if (m.visible) m.scale.setScalar(1.25 + Math.sin(t * 6) * 0.2); else m.scale.setScalar(1);
      m.material = this.markerMat;
    }
    this.lampMat.emissiveIntensity = this.open() ? 0.5 + Math.sin(t * 4) * 0.35 : 0.15;
  }

  private startBuild() {
    this.buildOn = true; this.buildLeft = BUILD_TIME; this.buildIdx = 0; this.buildStage = 0; this.buildPick = 0; this.buildHold = 0;
    this.pTitle.textContent = 'ASSEMBLY SHIFT'; this.panel.style.display = 'block';
    this.game.bus.emit('toast', { big: 'SHIFT STARTED', small: 'Build 6 rockets in order: A/D pick, hold E for 2 s' });
  }

  private endBuild(pay: boolean) {
    this.buildOn = false; this.buildHold = 0; this.panel.style.display = 'none';
    if (pay && this.buildIdx > 0) {
      const amount = Math.min(300, 150 + 25 * this.buildIdx);
      this.game.bus.emit('cash', { amount, reason: 'fireworks factory assembly shift' });
      this.game.bus.emit('toast', { big: 'SHIFT DONE', small: `${this.buildIdx}/6 rockets built: +${amount} dollars` });
    } else if (pay) this.game.bus.emit('toast', { big: 'SHIFT OVER', small: 'No rockets finished - no pay' });
    else this.game.bus.emit('toast', { big: 'SHIFT ABANDONED', small: 'The pyrotechnician shelves the parts' });
  }

  private updateBuild(dt: number) {
    this.buildLeft -= dt;
    if (this.buildLeft <= 0) { this.endBuild(true); return; }
    const bp = this.benchPos[this.buildIdx];
    if (!bp) { this.endBuild(true); return; }
    const near = this.dist(bp.x, bp.z) < 2.6;
    if (this.game.input.pressed('KeyA')) this.buildPick = (this.buildPick + 2) % 3;
    if (this.game.input.pressed('KeyD')) this.buildPick = (this.buildPick + 1) % 3;
    if (near && this.game.input.down('KeyE')) {
      this.buildHold += dt;
      this.pFill.style.width = `${(this.buildHold / HOLD_T * 100).toFixed(0)}%`;
      if (this.buildHold >= HOLD_T) {
        this.buildHold = 0;
        if (this.buildPick === this.buildStage) {
          this.buildStage++;
          this.game.shake += 0.004;
          if (this.buildStage >= 3) {
            this.buildStage = 0; this.buildPick = 0; this.buildIdx++;
            if (this.buildIdx >= 6) { this.endBuild(true); return; }
          }
        } else {
          this.buildStage = 0; this.buildPick = 0;
          this.game.shake += 0.015;
          this.game.bus.emit('toast', { big: 'WRONG PART', small: `Rocket ${this.buildIdx + 1} reset - fit FUSE, then POWDER, then STAR` });
        }
      }
    } else this.buildHold = Math.max(0, this.buildHold - dt * 2);
    this.pFill.style.width = `${(this.buildHold / HOLD_T * 100).toFixed(0)}%`;
    this.setLabel(`ROCKET ${Math.min(6, this.buildIdx + 1)}/6 - NEED: ${PARTS[this.buildStage]} (pick ${PARTS[this.buildPick]} with A/D) - HOLD E ${(this.buildHold / HOLD_T * 100).toFixed(0)}% - ${Math.ceil(this.buildLeft)} s left`);
  }

  private startVolley() {
    this.volleyOn = true; this.volleyLeft = VOLLEY_TIME; this.volleyHits = 0; this.volleySweep = 0; this.volleyDir = 1;
    this.pTitle.textContent = 'TEST VOLLEY'; this.panel.style.display = 'block';
    this.game.bus.emit('toast', { big: 'VOLLEY STARTED', small: 'Press E when the sweep marker is in the green zone - 3 good hits' });
  }

  private endVolley(pay: boolean) {
    this.volleyOn = false; this.panel.style.display = 'none';
    if (pay && this.volleyHits >= 3) {
      const amount = 100 + 25 * this.volleyHits;
      this.game.bus.emit('cash', { amount, reason: 'fireworks factory test volley' });
      this.game.bus.emit('toast', { big: 'VOLLEY DONE', small: `${this.volleyHits} good bursts: +${amount} dollars` });
    } else if (pay) this.game.bus.emit('toast', { big: 'VOLLEY OVER', small: `${this.volleyHits}/3 good bursts - no pay` });
    else this.game.bus.emit('toast', { big: 'VOLLEY ABANDONED', small: 'The test yard goes quiet' });
  }

  private updateVolley(dt: number) {
    this.volleyLeft -= dt;
    if (this.volleyLeft <= 0) { this.endVolley(true); return; }
    this.volleySweep += dt * this.volleyDir * 0.9;
    if (this.volleySweep > 1) { this.volleySweep = 1; this.volleyDir = -1; }
    else if (this.volleySweep < 0) { this.volleySweep = 0; this.volleyDir = 1; }
    if (this.game.input.pressed('KeyE')) {
      if (this.volleySweep >= 0.62 && this.volleySweep <= 0.86) {
        this.volleyHits++;
        this.fireBurst(this.yard.x - 8 + (this.volleyHits - 1) * 4, 18, this.yard.z, [0xffd23f, 0x2ab8c8, 0xd83a3a][this.volleyHits - 1]);
        this.game.shake += 0.03;
        this.game.bus.emit('firework', { pos: { x: this.yard.x, y: 18, z: this.yard.z }, kind: 'burst' });
        if (this.volleyHits >= 3) { this.endVolley(true); return; }
      } else {
        this.fireBurst(this.yard.x, 6, this.yard.z, 0x8a8a8a);
        this.game.bus.emit('toast', { big: 'FIZZLE', small: 'The mortar sputters - aim for the green zone' });
      }
    }
    this.pFill.style.width = `${(this.volleySweep * 100).toFixed(0)}%`;
    this.setLabel(`VOLLEY ${this.volleyHits}/3 - sweep ${Math.round(this.volleySweep * 100)}% (green 62-86%) - ${Math.ceil(this.volleyLeft)} s left`);
  }

  private buildParticles() {
    this.geo = new THREE.BufferGeometry();
    this.geo.setAttribute('position', new THREE.BufferAttribute(this.posArr, 3).setUsage(THREE.DynamicDrawUsage));
    this.geo.setAttribute('aCol', new THREE.BufferAttribute(this.colArr, 3).setUsage(THREE.DynamicDrawUsage));
    this.geo.setAttribute('aDat', new THREE.BufferAttribute(this.datArr, 3).setUsage(THREE.DynamicDrawUsage));
    this.ptsMat = new THREE.ShaderMaterial({
      uniforms: { uTime: { value: 0 } },
      vertexShader: `attribute vec3 aCol; attribute vec3 aDat; varying vec3 vC; varying float vL;
        void main(){ vec4 mv = modelViewMatrix * vec4(position,1.0); gl_Position = projectionMatrix * mv;
          gl_PointSize = clamp(aDat.y * 140.0 / max(1.0,-mv.z), 1.0, 26.0); vC = aCol; vL = aDat.x; }`,
      fragmentShader: `varying vec3 vC; varying float vL;
        void main(){ if (vL < 0.02) discard; float d = length(gl_PointCoord - 0.5) * 2.0;
          float a = smoothstep(1.0, 0.15, d) * smoothstep(0.0, 0.2, vL);
          gl_FragColor = vec4(vC * (0.4 + 1.6 * vL), a); }`,
      transparent: true, depthWrite: false, fog: false, blending: THREE.AdditiveBlending,
    });
    this.points = new THREE.Points(this.geo, this.ptsMat);
    this.points.name = 'fireworks-factory-bursts';
    this.points.frustumCulled = false; this.points.renderOrder = 10; this.points.visible = false;
    this.game.gfx.scene.add(this.points);
  }

  private spawnParticle(x: number, y: number, z: number, vx: number, vy: number, vz: number, life: number, size: number, hex: number) {
    if (this.freeTop <= 0) return;
    const i = this.free[--this.freeTop];
    this.posArr[i * 3] = x; this.posArr[i * 3 + 1] = y; this.posArr[i * 3 + 2] = z;
    this.vel[i * 3] = vx; this.vel[i * 3 + 1] = vy; this.vel[i * 3 + 2] = vz;
    this.col.setHex(hex);
    this.colArr[i * 3] = this.col.r; this.colArr[i * 3 + 1] = this.col.g; this.colArr[i * 3 + 2] = this.col.b;
    this.life[i] = life; this.maxLife[i] = life;
    this.datArr[i * 3 + 1] = size; this.datArr[i * 3 + 2] = 0;
    this.alive++;
  }

  private fireBurst(x: number, y: number, z: number, hex: number) {
    this.burstCount++;
    const n = hex === 0x8a8a8a ? 24 : 90;
    for (let k = 0; k < n; k++) {
      const a = Math.random() * Math.PI * 2, b = Math.acos(2 * Math.random() - 1);
      const sp = 4 + Math.random() * 9;
      this.spawnParticle(x, y, z, Math.sin(b) * Math.cos(a) * sp, Math.cos(b) * sp, Math.sin(b) * Math.sin(a) * sp,
        0.8 + Math.random() * 0.9, 1.4 + Math.random() * 1.6, hex);
    }
    if (this.burstCount > 1) {
      for (let k = 0; k < 12; k++) this.spawnParticle(x, y - 6, z, (Math.random() - 0.5) * 2, 6 + Math.random() * 4, (Math.random() - 0.5) * 2, 0.5, 1.2, YELLOW);
    }
  }

  private updateParticles(dt: number) {
    if (this.alive <= 0) { this.points.visible = false; return; }
    this.points.visible = true;
    this.ptsMat.uniforms.uTime.value += dt;
    for (let i = 0; i < NPT; i++) {
      if (this.life[i] <= 0) continue;
      this.life[i] -= dt;
      if (this.life[i] <= 0) {
        this.datArr[i * 3] = 0; this.posArr[i * 3 + 1] = -999;
        this.free[this.freeTop++] = i; this.alive--; continue;
      }
      this.vel[i * 3 + 1] -= 3.2 * dt;
      this.posArr[i * 3] += this.vel[i * 3] * dt;
      this.posArr[i * 3 + 1] += this.vel[i * 3 + 1] * dt;
      this.posArr[i * 3 + 2] += this.vel[i * 3 + 2] * dt;
      this.datArr[i * 3] = this.life[i] / this.maxLife[i];
    }
    (this.geo.getAttribute('position') as THREE.BufferAttribute).needsUpdate = true;
    (this.geo.getAttribute('aCol') as THREE.BufferAttribute).needsUpdate = true;
    (this.geo.getAttribute('aDat') as THREE.BufferAttribute).needsUpdate = true;
  }

  update(dt: number) {
    const p = this.game.player.position;
    this.visible = this.room.group.visible;
    if (Math.hypot(p.x - CX, p.z - CZ) < 150) this.game.frameBlips.push({ x: CX, z: CZ, color: '#ffb23a' });
    this.signMat.emissiveIntensity = 1.1 + this.game.gfx.night * 0.4;
    this.lampMat.emissiveIntensity = 0.4 + this.game.gfx.night * 0.9 + Math.sin(this.game.time * 4) * 0.2;
    const dim = !this.open();
    if (dim !== this.dimmed) {
      this.dimmed = dim;
      if (this.kitMat) this.kitMat.color.setScalar(dim ? 0.32 : 1);
    }
    this.updateParticles(dt);
    if (this.buildOn) {
      if (Math.hypot(p.x - CX, p.z - CZ) > 600 || this.game.player.vehicle || !this.open()) { this.endBuild(false); return; }
      this.updateBuild(dt);
      this.hint.style.opacity = '0';
      return;
    }
    if (this.volleyOn) {
      if (Math.hypot(p.x - CX, p.z - CZ) > 600 || this.game.player.vehicle || !this.open()) { this.endVolley(false); return; }
      this.updateVolley(dt);
      this.hint.style.opacity = '0';
      return;
    }
    if (Math.hypot(p.x - CX, p.z - CZ) > 600 || this.game.player.vehicle) { this.hint.style.opacity = '0'; return; }
    if (!this.open()) {
      this.hint.textContent = 'THE FIREWORKS FACTORY - CLOSED (09:00-21:00)';
      this.hint.style.opacity = Math.hypot(p.x - CX, p.z - CZ) < 60 ? '1' : '0';
      return;
    }
    const nearBench = this.benchPos.some((b) => this.dist(b.x, b.z) < 2.4);
    const nearTest = this.dist(this.testPos.x, this.testPos.z) < 2.4;
    const nearPack = this.dist(this.packPos.x, this.packPos.z) < 2.4;
    this.hint.textContent = nearBench ? 'E - Start the assembly shift (5 min, 6 rockets)' : nearTest ? 'E - Fire the test volley (3 good bursts)' : nearPack ? `E - Hot drink - ${DRINK_PRICE} dollars - +10 HP` : '';
    this.hint.style.opacity = this.hint.textContent ? '1' : '0';
    if (!this.game.input.pressed('KeyE')) return;
    if (nearBench) this.startBuild();
    else if (nearTest) this.startVolley();
    else if (nearPack) {
      if (this.game.time < this.drinkUntil) { this.game.bus.emit('toast', { big: 'PACKING TABLE', small: 'Drink just poured - give the kettle a moment' }); return; }
      if (this.game.player.cash < DRINK_PRICE) this.game.bus.emit('toast', { big: 'PACKING TABLE', small: `A hot drink is ${DRINK_PRICE} dollars` });
      else {
        this.game.bus.emit('cash', { amount: -DRINK_PRICE, reason: 'fireworks factory hot drink' });
        this.game.player.health = Math.min((this.game.player as any).maxHealth ?? 100, this.game.player.health + 10);
        this.drinkUntil = this.game.time + 30;
        this.game.bus.emit('toast', { big: 'HOT DRINK', small: '+10 HP - smells of gunpowder and cinnamon' });
      }
    }
  }
}

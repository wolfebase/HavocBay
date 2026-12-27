/**
 * S302 - The homing pigeon racing loft: a 16 x 10 m walk-in pavilion at block centre (-104, -120) in
 * Midline, north door on the z = -125 wall facing -z. Built on the Room / INTERIORS pattern (id
 * 'pigeonloft'), so InteriorLife opens the door and portal-culls the room. Inside: a roof coop of
 * 12 nest boxes, a racing line, a clocking-in desk, a seed store and a viewing perch; 1 fancier
 * and 5 visitors on 07:00-20:00 routines. DO: E at the clocking desk for a 10 dollar race entry -
 * 4 instanced racing pigeons are released 200 m north and home through 4 marked gates in 90 s;
 * 3+ home pays 150-350 dollars scaled by the fastest bird (a hawk may take one). E at the seed
 * store for a 5 dollar feed (+10 HP); E at a nest box to name a bird (persisted). debug() for the
 * on-air test.
 */
import * as THREE from 'three';
import { mats } from '../render/Mats';
import type { Game, System } from '../core/Game';
import { Room, doorMaterial, pane, glowPanel } from './Interiors';
import { DressKit, sharedDressMaterial } from './DressKit';
import { roomShell } from './RoomShell';
import { canvasTex, mergeGeos, tint } from './Materials';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = -104, CZ = -120;
const W = 16, D = 10, FY = 0.18, H = 3.2, HW = W / 2, HD = D / 2;
const WOOD = 0x7a5a38, WOOD_D = 0x4a3620, PALE = 0x9c8460, CREAM = 0xf0e6cc, WICKER = 0xb09a68;
const GREY = 0x8a8f96, DARK = 0x3c4046, WHITE = 0xe8e8e6, RED = 0x9a3030, GOLD = 0xc9a24a, TEAL = 0x2f6f6a;
const RELEASE = { x: -104, y: 19, z: -320 };
const GATES = [
  { x: -110, y: 20, z: -229 }, { x: -98, y: 21, z: -197 }, { x: -110, y: 20, z: -165 }, { x: -98, y: 18, z: -137 },
];
const HOME = { x: -104, y: 5, z: -125 };
const RACE_TIME = 90;

interface Person { model: CharacterModel; phase: number; kind: 'fancier' | 'visitor' | 'perch'; }
interface Racer { speed: number; t: number; gate: number; lost: boolean; homed: boolean; hawkAt: number; phase: number; }

export class RoomPigeonLoft implements System {
  private hint: HTMLDivElement;
  private panel: HTMLDivElement;
  private pTitle: HTMLDivElement;
  private pBody: HTMLDivElement;
  private pFill: HTMLDivElement;
  private signMat!: THREE.MeshStandardMaterial;
  private kitMat: THREE.MeshStandardMaterial | null = null;
  private roomRef!: THREE.Group;
  private people: Person[] = [];
  private deskPos = { x: CX + 6.2, z: CZ + 1.5 };
  private seedPos = { x: CX - 6.2, z: CZ + 1.5 };
  private nestSpots: { x: number; z: number }[] = [];
  private birds!: THREE.InstancedMesh;
  private gatesMesh!: THREE.InstancedMesh;
  private gateMat!: THREE.MeshStandardMaterial;
  private racing = false;
  private raceT = 0;
  private racers: Racer[] = [];
  private totalLen = 208;
  private homeCount = 0;
  private fastest = 0;
  private feedReady = 0;
  private visible = false;
  private dimmed = false;
  private lastBody = '';
  private named: { name: string; bird: number } | null = null;
  private readonly dummy = new THREE.Object3D();
  private readonly col = new THREE.Color();

  constructor(private game: Game) {
    (game as any).pigeonLoft = this;
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffe9b8;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    this.panel = document.createElement('div');
    this.panel.style.cssText = 'position:fixed;left:50%;bottom:132px;transform:translateX(-50%);width:460px;background:rgba(20,26,22,.92);border:1px solid #c9a24a;border-radius:10px;padding:12px 16px;color:#ffe9b8;font-family:Rajdhani,sans-serif;z-index:35;display:none;box-shadow:0 0 26px rgba(201,162,74,.35)';
    this.pTitle = document.createElement('div');
    this.pTitle.style.cssText = 'font-size:22px;font-weight:800;letter-spacing:2px;color:#f4d47a;text-align:center';
    this.pBody = document.createElement('div');
    this.pBody.style.cssText = 'font-size:16px;text-align:center;margin-top:4px;min-height:22px';
    this.pFill = document.createElement('div');
    this.pFill.style.cssText = 'height:100%;width:100%;background:linear-gradient(90deg,#2f6f6a,#f4d47a)';
    const bar = document.createElement('div');
    bar.style.cssText = 'position:relative;height:14px;margin-top:10px;background:#22302a;border:1px solid #c9a24a;border-radius:7px;overflow:hidden';
    bar.append(this.pFill);
    this.panel.append(this.pTitle, this.pBody, bar);
    (document.getElementById('ui') ?? document.body).appendChild(this.panel);
    try { this.named = JSON.parse(localStorage.getItem('havocbay-pigeon') ?? 'null'); } catch { this.named = null; }
    this.build();
    this.buildPeople();
    this.buildBirds();
  }

  debug() {
    return {
      active: this.open(), visible: this.visible, x: CX, z: CZ,
      birds: 16, racing: this.racing, home: this.homeCount, gates: GATES.length,
      named: this.named?.name ?? '', tod: +this.game.gfx.timeOfDay.toFixed(2),
    };
  }

  private X(u: number) { return CX + u; }
  private Z(v: number) { return CZ + v; }
  private open() { const h = this.game.gfx.timeOfDay; return h >= 7 && h < 20; }
  private dist(x: number, z: number) { const p = this.game.player.position; return Math.hypot(p.x - x, p.z - z); }

  private build() {
    const root = new THREE.Group(); root.name = 'pigeon-loft-root'; this.game.gfx.scene.add(root);
    const r = new Room('Pigeon Loft', this.game.world, root, 0xffe2b8);
    this.roomRef = r.group;
    const k = r.kit;
    for (let i = 0; i < 17; i++) for (let j = 0; j < 11; j++)
      k.box(this.X(-HW + 0.48 + i * 0.94), FY, this.Z(-HD + 0.46 + j * 0.92), 0.94, 0.02, 0.92, (i + j) % 2 ? 0x8a7a58 : 0xa88f62, 0, 0, 4);
    k.box(CX, FY, this.Z(HD), W, H, 0.15, PALE); r.solid(CX, FY, this.Z(HD), HW, H / 2, 0.08);
    for (const s of [-1, 1]) { k.box(this.X(s * HW), FY, CZ, 0.15, H, D, PALE); r.solid(this.X(s * HW), FY, CZ, 0.08, H / 2, HD); }
    for (const s of [-1, 1]) { k.box(this.X(s * 4.55), FY, this.Z(-HD), 6.9, H, 0.15, PALE); r.solid(this.X(s * 4.55), FY, this.Z(-HD), 3.45, H / 2, 0.08); }
    k.box(CX, FY + 2.5, this.Z(-HD), 2.2, H - 2.5, 0.15, PALE);
    r.solid(CX, FY + 2.5, this.Z(-HD), 1.1, (H - 2.5) / 2, 0.08);
    k.box(this.X(HW), FY + 2.3, this.Z(0), 0.15, H - 2.3, 3.2, PALE);
    pane(r.ext, this.X(HW), FY + 1.6, this.Z(0), 0.05, 1.4, 3.2, 'pigeon-glass');
    r.window(this.X(HW), FY + 2.3, this.Z(0), 1, 0, 1.6);
    r.impostor(glowPanel(this.X(HW + 0.2), FY + 1.6, this.Z(0), 0.05, 1.4, 3.2, 0xffd9a0, 'pigeon-impostor'));
    r.ceiling(CX - HW, CZ - HD, CX + HW, CZ + HD, FY + H, 0xefe6d0, true);
    for (const u of [-5, 0, 5]) for (const v of [-3, 3]) r.panel(this.X(u), FY + H, this.Z(v), 1.4, 0.7, 4.2);
    r.pendant(this.X(-2), FY + H, this.Z(-1), 0.55, WOOD_D, 3.4);
    r.pendant(this.X(2), FY + H, this.Z(1.5), 0.55, WOOD_D, 3.4);
    // racing line on the floor: dashed centre + gate ticks
    for (let i = 0; i < 9; i++) k.boxC(CX, FY + 0.02, this.Z(-4 + i * 1.05), 0.16, 0.015, 0.5, 0xf4d47a, 0, 0, 0, 0.7, 6);
    // clocking-in desk (east)
    const dx = this.deskPos.x, dz = this.deskPos.z;
    k.box(dx, FY, dz, 2.2, 0.08, 1.2, WOOD);
    for (const dx2 of [-1, 1]) for (const dz2 of [-0.5, 0.5]) k.box(dx + dx2, FY, dz + dz2, 0.09, 0.8, 0.09, WOOD_D);
    k.box(dx - 0.5, FY + 0.12, dz - 0.2, 0.7, 0.04, 0.5, 0x30333a, 0, 0, 0.4);
    k.box(dx + 0.4, FY + 0.12, dz + 0.25, 0.5, 0.3, 0.4, CREAM, 0, 0, 0.3);
    k.lump(dx + 0.4, FY + 0.12, dz - 0.3, 0.1, 0.25, 0.1, GOLD, 0, 0.8);
    r.solid(dx, FY, dz, 1.1, 0.45, 0.6); r.look(dx - 1.6, FY, dz, Math.PI / 2);
    // seed store (west): sacks + scoop
    const sx = this.seedPos.x, sz = this.seedPos.z;
    k.box(sx, FY, sz, 2.4, 0.5, 1.2, WICKER);
    for (let i = 0; i < 4; i++) {
      k.lump(sx - 0.85 + i * 0.57, FY + 0.5, sz - 0.2 + (i % 2) * 0.4, 0.22, 0.14, 0.22, [0xd8b46a, 0xa88a4a, 0xc9b060, 0x8a7a44][i], i * 0.6, 0.2);
      k.box(sx - 0.85 + i * 0.57, FY + 0.5, sz + 0.45, 0.3, 0.04, 0.18, WOOD_D);
    }
    k.box(sx + 1.15, FY, sz, 0.3, 0.9, 0.3, WOOD_D);
    r.solid(sx, FY, sz, 1.2, 0.3, 0.6); r.look(sx + 1.7, FY, sz, -Math.PI / 2);
    // viewing perch (south): rail + stools
    for (let i = 0; i < 4; i++) {
      const x = this.X(-4.5 + i * 3);
      k.box(x, FY, this.Z(4.2), 0.09, 0.95, 0.09, WOOD_D); r.seat(x + 0.5, FY, this.Z(4.2), Math.PI);
      k.lump(x, FY + 0.95, this.Z(4.2), 0.14, 0.1, 0.14, TEAL, i, 0.5);
    }
    k.box(CX, FY + 0.95, this.Z(4.2), 13, 0.07, 0.1, WOOD);
    // nest boxes along the west wall (12, two columns)
    for (let i = 0; i < 12; i++) {
      const z = this.Z(-4.2 + (i % 6) * 1.65), y = FY + 0.6 + Math.floor(i / 6) * 1.25;
      k.box(this.X(-HW + 0.35), y, z, 0.6, 0.85, 1.4, i % 3 ? WOOD : WICKER);
      k.box(this.X(-HW + 0.35), y + 0.47, z, 0.68, 0.06, 1.5, WOOD_D);
      k.lump(this.X(-HW + 0.65), y + 0.05, z, 0.08, 0.08, 0.08, i % 2 ? GREY : WHITE, i, 0.6);
      if (i < 6) this.nestSpots.push({ x: this.X(-HW + 1.1), z });
      r.solid(this.X(-HW + 0.35), y, z, 0.3, 0.45, 0.7);
    }
    r.look(this.X(-HW + 1.2), FY, this.Z(0), Math.PI / 2);
    // roof coop shell: 12 nest boxes + perches on the roof (exterior, always drawn)
    const ex = new DressKit(256);
    ex.box(CX, FY + H, CZ, W + 0.3, 0.12, D + 0.3, 0x5a4630);
    for (const s of [-1, 1]) { ex.box(this.X(s * (HW + 0.05)), FY + H + 0.12, CZ, 0.2, 0.45, D + 0.3, 0x6b5326); ex.box(CX, FY + H + 0.12, this.Z(s * (HD + 0.05)), W + 0.3, 0.45, 0.2, 0x6b5326); }
    for (let i = 0; i < 12; i++) {
      const x = this.X(-6.5 + (i % 6) * 2.6), z = this.Z(-3.6 + Math.floor(i / 6) * 7.2);
      ex.box(x, FY + H + 0.12, z, 1.3, 0.7, 1.1, i % 2 ? WOOD : WICKER);
      ex.box(x, FY + H + 0.5, z, 1.4, 0.06, 1.2, WOOD_D);
      ex.lump(x + 0.4, FY + H + 0.5, z, 0.1, 0.08, 0.1, i % 2 ? WHITE : GREY, i, 0.6);
    }
    const signTex = canvasTex(640, 80, (g) => {
      g.fillStyle = '#16201c'; g.fillRect(0, 0, 640, 80);
      g.font = 'bold 38px Rajdhani, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.shadowColor = '#7ad0a0'; g.shadowBlur = 16; g.fillStyle = '#e8ffe0'; g.fillText('PIGEON RACING LOFT', 320, 42);
    });
    this.signMat = new THREE.MeshStandardMaterial({ map: signTex, emissiveMap: signTex, emissive: 0xffffff, emissiveIntensity: 1.3, roughness: 0.4 });
    const sign = new THREE.Mesh(new THREE.PlaneGeometry(8, 1.0), this.signMat);
    sign.position.set(CX, FY + H + 0.6, this.Z(-HD) - 0.12); sign.name = 'pigeon-sign'; r.ext.add(sign);
    r.door('swing', CX, FY, this.Z(-HD), 0, -1, 2.2, 2.5, doorMaterial(), 0xc9a24a);
    r.tick = (t, dt) => this.tickRoom(t, dt);
    r.finish(new THREE.Vector3(CX - HW, FY, CZ - HD), new THREE.Vector3(CX + HW, FY + H, CZ + HD),
      { x: this.X(5.4), y: FY, z: this.Z(1.2), yaw: Math.PI / 2 }, { x: CX, z: this.Z(-HD), nx: 0, nz: -1, dist: 35 });
    roomShell(r, ex, 0x9c8460, false, 3);
    ex.flush(r.ext, 'pigeon-coop', sharedDressMaterial(), 420, true);
    r.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh && !this.kitMat && m.name.startsWith('interior-Pigeon')) this.kitMat = m.material as THREE.MeshStandardMaterial; });
  }

  private birdGeo(): THREE.BufferGeometry {
    const body = tint(new THREE.BoxGeometry(0.22, 0.12, 0.55).translate(0, 0, 0), GREY);
    const head = tint(new THREE.SphereGeometry(0.09, 8, 6).translate(0, 0.05, 0.32), WHITE);
    const tail = tint(new THREE.BoxGeometry(0.3, 0.03, 0.28).translate(0, 0.02, -0.42), DARK);
    const beak = tint(new THREE.ConeGeometry(0.03, 0.1, 6).rotateX(Math.PI / 2).translate(0, 0.05, 0.44), GOLD);
    return mergeGeos([body, head, tail, beak], true);
  }

  private buildBirds() {
    const mat = mats.std({ vertexColors: true, roughness: 0.6, metalness: 0.05, emissive: 0x222222, emissiveIntensity: 0.2 });
    this.birds = new THREE.InstancedMesh(this.birdGeo(), mat, 16);
    this.birds.name = 'pigeon-birds'; this.birds.frustumCulled = false;
    this.game.gfx.scene.add(this.birds);
    // resident coop birds: perched on the roof coop boxes (indices 0-11)
    for (let i = 0; i < 12; i++) this.birds.setColorAt(i, this.col.setHex(i % 3 ? GREY : WHITE));
    for (let i = 12; i < 16; i++) this.birds.setColorAt(i, this.col.setHex(i === 12 ? RED : i === 13 ? TEAL : i === 14 ? GOLD : DARK));
    if (this.birds.instanceColor) this.birds.instanceColor.needsUpdate = true;
    // 4 gate rings in the sky, release -> loft
    this.gateMat = mats.unique({ color: 0x222222, emissive: GOLD, emissiveIntensity: 1.2, roughness: 0.3, side: THREE.DoubleSide });
    this.gatesMesh = new THREE.InstancedMesh(new THREE.TorusGeometry(3.2, 0.18, 8, 24), this.gateMat, GATES.length);
    this.gatesMesh.name = 'pigeon-gates'; this.gatesMesh.frustumCulled = false;
    this.gatesMesh.visible = false; // only during a race: before the first one all four stood at (0, 0, 0), half in the crossing
    this.game.gfx.scene.add(this.gatesMesh);
  }

  private placeBird(idx: number, x: number, y: number, z: number, yaw: number, flap: number, scale = 1) {
    this.dummy.position.set(x, y + Math.sin(flap) * 0.04, z);
    this.dummy.rotation.set(0, yaw, Math.sin(flap * 0.5) * 0.06);
    this.dummy.scale.setScalar(scale); this.dummy.updateMatrix();
    this.birds.setMatrixAt(idx, this.dummy.matrix);
  }

  private person(def: typeof MODELS.man, female: boolean, x: number, z: number, yaw: number, kind: Person['kind']) {
    const m = new CharacterModel(def);
    m.applyLook(randomLook('casual', female, () => 0.2 + this.people.length * 0.11));
    m.object.position.set(x, FY, z); m.object.rotation.y = yaw; m.object.visible = false;
    this.roomRef.add(m.object);
    m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
    this.people.push({ model: m, phase: this.people.length * 1.37, kind });
  }

  private buildPeople() {
    this.person(MODELS.man, false, this.deskPos.x - 1.6, this.deskPos.z, Math.PI / 2, 'fancier');
    this.person(MODELS.woman, true, this.seedPos.x + 1.7, this.seedPos.z, -Math.PI / 2, 'visitor');
    this.person(MODELS.man, false, this.X(-5.5), this.Z(4.2), Math.PI, 'perch');
    this.person(MODELS.woman, true, this.X(-2), this.Z(4.2), Math.PI, 'perch');
    this.person(MODELS.man, false, this.X(2), this.Z(4.2), Math.PI, 'perch');
    this.person(MODELS.woman, true, this.X(-HW + 1.4), this.Z(0), Math.PI / 2, 'visitor');
  }

  private tickRoom(t: number, dt: number) {
    const open = this.open();
    for (const p of this.people) {
      p.model.object.visible = open;
      if (!open) continue;
      p.model.update(dt);
      const o = p.model.object;
      if (p.kind === 'fancier') o.rotation.y = Math.PI / 2 + Math.sin(t * 1.4 + p.phase) * 0.2;
      else if (p.kind === 'perch') o.rotation.y = Math.PI + Math.sin(t * 0.6 + p.phase) * 0.12;
      else o.rotation.y = (p.phase % 2 ? Math.PI / 2 : -Math.PI / 2) + Math.sin(t * 0.9 + p.phase) * 0.18;
    }
  }

  private startRace() {
    if (this.game.player.cash < 10) { this.game.bus.emit('toast', { big: 'NOT ENOUGH CASH', small: 'A race entry costs 10 dollars' }); return; }
    this.game.bus.emit('cash', { amount: -10, reason: 'pigeon race entry' });
    this.totalLen = 0;
    for (let s = 0; s < GATES.length + 1; s++) {
      const a = s === 0 ? RELEASE : GATES[s - 1], b = s < GATES.length ? GATES[s] : HOME;
      this.totalLen += Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z);
    }
    this.racing = true; this.raceT = 0; this.homeCount = 0; this.fastest = 0;
    this.racers = [];
    const hawk = Math.random() < 0.5 ? Math.floor(Math.random() * 4) : -1;
    for (let i = 0; i < 4; i++) this.racers.push({
      speed: 3.6 + Math.random() * 1.6, t: 0, gate: 0, lost: false, homed: false,
      hawkAt: hawk === i ? 0.35 + Math.random() * 0.3 : 0, phase: i * 1.7,
    });
    this.panel.style.display = 'block'; this.hint.style.opacity = '0';
    this.pTitle.textContent = 'PIGEON RACE - 4 BIRDS HOME';
    this.pBody.textContent = 'Released 200 m north - watch them through the gold gates';
    this.pFill.style.width = '0%';
    this.game.bus.emit('toast', { big: 'BIRDS RELEASED', small: '3 or more home in 90 s pays 150-350 dollars' });
  }

  private endRace(pay: boolean) {
    this.racing = false; this.panel.style.display = 'none'; this.lastBody = '';
    if (pay && this.homeCount >= 3) {
      const gain = 150 + Math.round(200 * Math.min(1, this.fastest / RACE_TIME));
      this.game.bus.emit('cash', { amount: gain, reason: 'pigeon race' });
      this.game.bus.emit('toast', { big: 'BIRDS HOME', small: `${this.homeCount}/4 home - +${gain} dollars` });
    } else {
      this.game.bus.emit('toast', { big: 'RACE LOST', small: `${this.homeCount}/4 home - the loft keeps the 10 dollars` });
    }
  }

  private updateRace(dt: number) {
    this.raceT += dt;
    // gate rings: pulse the next gate for every live racer's progress (max gate reached)
    const next = Math.min(...this.racers.filter((r) => !r.lost && !r.homed).map((r) => r.gate), GATES.length);
    for (let i = 0; i < GATES.length; i++) {
      this.dummy.position.set(GATES[i].x, GATES[i].y, GATES[i].z);
      this.dummy.rotation.set(0, 0, 0); this.dummy.scale.setScalar(i === next && this.racing ? 1 + Math.sin(this.raceT * 6) * 0.04 : 1);
      this.dummy.updateMatrix(); this.gatesMesh.setMatrixAt(i, this.dummy.matrix);
    }
    this.gatesMesh.instanceMatrix.needsUpdate = true;
    this.gateMat.emissiveIntensity = this.racing ? 1.4 + Math.sin(this.raceT * 6) * 0.5 : 0.8;
    const path: { x: number; y: number; z: number }[] = [RELEASE, ...GATES, HOME];
    for (let bi = 0; bi < 4; bi++) {
      const r = this.racers[bi];
      if (r.lost || r.homed) { this.placeBird(12 + bi, -9999, -9999, -9999, 0, 0); continue; }
      r.t += dt * r.speed;
      // hawk strike at a fraction of the route
      if (r.hawkAt > 0 && r.t / 200 > r.hawkAt) {
        r.lost = true; this.game.shake += 0.02;
        this.game.frameBlips.push({ x: RELEASE.x, z: RELEASE.z, color: '#ff5544' });
        this.game.bus.emit('toast', { big: 'HAWK!', small: 'A bird was taken - it pays nothing' });
        this.placeBird(12 + bi, -9999, -9999, -9999, 0, 0); continue;
      }
      // position along the polyline by arc distance
      let rem = r.t; let px = RELEASE.x, py = RELEASE.y, pz = RELEASE.z;
      for (let s = 0; s < path.length - 1; s++) {
        const a = path[s], b = path[s + 1];
        const len = Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z);
        if (rem <= len) { const f = len ? rem / len : 0; px = a.x + (b.x - a.x) * f; py = a.y + (b.y - a.y) * f; pz = a.z + (b.z - a.z) * f; break; }
        rem -= len; px = b.x; py = b.y; pz = b.z;
        if (s < GATES.length) r.gate = Math.max(r.gate, s + 1);
      }
      const yaw = Math.atan2(px - RELEASE.x, pz - RELEASE.z); // heading south (+z)
      this.placeBird(12 + bi, px + Math.sin(this.raceT * 2 + r.phase) * 0.8, py + Math.sin(this.raceT * 3 + r.phase) * 0.3, pz, yaw, this.raceT * 14 + r.phase);
      if (r.t >= this.totalLen) { r.homed = true; this.homeCount++; if (!this.fastest || this.raceT < this.fastest) this.fastest = this.raceT; }
    }
    this.birds.instanceMatrix.needsUpdate = true;
    const body = `${this.homeCount}/4 HOME - ${Math.max(0, Math.ceil(RACE_TIME - this.raceT))} s left - fastest ${this.fastest ? Math.round(this.fastest) + ' s' : '--'}`;
    if (body !== this.lastBody) { this.pBody.textContent = body; this.lastBody = body; }
    this.pFill.style.width = `${Math.min(100, (this.raceT / RACE_TIME) * 100).toFixed(1)}%`;
    if (this.raceT >= RACE_TIME || this.racers.every((r) => r.lost || r.homed)) this.endRace(true);
  }

  private buyFeed() {
    if (this.game.time < this.feedReady) { this.game.bus.emit('toast', { big: 'SEED LEFT OUT', small: 'The birds are still pecking' }); return; }
    if (this.game.player.cash < 5) { this.game.bus.emit('toast', { big: 'NOT ENOUGH CASH', small: 'A feed costs 5 dollars' }); return; }
    this.game.bus.emit('cash', { amount: -5, reason: 'pigeon seed feed' });
    this.game.player.health = Math.min(100, this.game.player.health + 10);
    this.feedReady = this.game.time + 30;
    this.game.bus.emit('toast', { big: 'SEED SHARED', small: '+10 HP - the coop approves' });
  }

  private nameBird() {
    if (this.game.player.cash < 5) { this.game.bus.emit('toast', { big: 'NOT ENOUGH CASH', small: 'Naming a bird costs 5 dollars' }); return; }
    const names = ['BLOSSOM', 'KIPPER', 'TIDEMARE', 'SABLE', 'WREN', 'HARBOUR', 'ZEPHYR', 'LOON'];
    const name = names[Math.floor(Math.random() * names.length)];
    const bird = Math.floor(Math.random() * 12);
    this.game.bus.emit('cash', { amount: -5, reason: 'pigeon naming' });
    this.named = { name, bird };
    try { localStorage.setItem('havocbay-pigeon', JSON.stringify(this.named)); } catch { /* storage unavailable */ }
    this.game.bus.emit('toast', { big: `NAMED: ${name}`, small: `Bird ${bird + 1} answers to ${name} now` });
  }

  update(dt: number) {
    const p = this.game.player.position;
    if (!this.roomRef) return;
    this.visible = this.roomRef.visible || this.racing;
    if (Math.hypot(p.x - CX, p.z - CZ) < 150) this.game.frameBlips.push({ x: CX, z: CZ, color: '#7ad0a0' });
    if (this.signMat) this.signMat.emissiveIntensity = 1.1 + this.game.gfx.night * 0.5;
    const dim = !this.open();
    if (dim !== this.dimmed) { this.dimmed = dim; if (this.kitMat) this.kitMat.color.setScalar(dim ? 0.35 : 1); }
    const nearLoft = Math.hypot(p.x - CX, p.z - CZ) < 600;
    // resident birds on the roof coop (idle bob), always when near
    if (nearLoft || this.racing) {
      const t = this.game.time;
      for (let i = 0; i < 12; i++) {
        const x = this.X(-6.5 + (i % 6) * 2.6) + 0.4, z = this.Z(-3.6 + Math.floor(i / 6) * 7.2);
        this.placeBird(i, x, FY + H + 0.6 + Math.sin(t * 2 + i) * 0.03, z, (i % 2) * Math.PI / 2, t * 6 + i * 1.3);
      }
      if (!this.racing) { for (let bi = 0; bi < 4; bi++) this.placeBird(12 + bi, -9999, -9999, -9999, 0, 0); this.birds.instanceMatrix.needsUpdate = true; }
    }
    this.birds.visible = nearLoft || this.racing;
    this.gatesMesh.visible = this.racing;
    if (this.racing) { this.updateRace(dt); return; }
    if (Math.hypot(p.x - CX, p.z - CZ) > 600 || this.game.player.vehicle) { this.hint.style.opacity = '0'; return; }
    if (!this.open()) {
      this.hint.textContent = 'PIGEON RACING LOFT - CLOSED (07:00-20:00)';
      this.hint.style.opacity = Math.hypot(p.x - CX, p.z - CZ) < 60 ? '1' : '0';
      return;
    }
    const nearDesk = this.dist(this.deskPos.x, this.deskPos.z) < 2.8;
    const nearSeed = this.dist(this.seedPos.x, this.seedPos.z) < 2.8;
    const nearNest = !!this.nestSpots.find((s) => this.dist(s.x, s.z) < 2.2);
    this.hint.textContent = nearDesk ? 'E - Race entry: 10 dollars, 4 birds, 90 s'
      : nearNest ? `E - Name a bird: 5 dollars${this.named ? ` (current: ${this.named.name})` : ''}`
      : nearSeed ? (this.game.time < this.feedReady ? 'Seed store - birds are pecking' : 'E - Seed feed: 5 dollars, +10 HP') : '';
    this.hint.style.opacity = this.hint.textContent ? '1' : '0';
    if (!this.game.input.pressed('KeyE')) return;
    if (nearDesk) this.startRace();
    else if (nearNest) this.nameBird();
    else if (nearSeed) this.buyFeed();
  }
}

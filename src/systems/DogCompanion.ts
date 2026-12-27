/**
 * S32 — Adopt a stray dog. A walk-in dog-shelter pavilion at (71, -519)
 *, south door at (71, -511) facing +z, built on the Room / INTERIORS
 * pattern (id 'dog-shelter'). Six kennels hold six distinct low-poly dogs. Press E at
 * a kennel to adopt for 100 dollars (one dog at a time, persisted in localStorage
 * 'havocbay-dog'). The adopted dog follows on foot within 3 m, steering around
 * sidewalk obstacles, jumps into the passenger seat on entering a vehicle, barks
 * (bus 'bark') when wanted rises or a vehicle crashes within 20 m, fetches a thrown
 * bone (E, 12 m ahead) for 10 dollars, and heals 5 HP after sitting beside the
 * player for 10 s (once per 2 min). Despawned to its kennel past 600 m.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { Room, doorMaterial, pane, glowPanel } from '../world/Interiors';
import { DressKit, sharedDressMaterial } from '../world/DressKit';
import { roomShell } from '../world/RoomShell';
import { canvasTex } from '../world/Materials';
import { sidewalkObstacles, OBST_CELL } from '../world/SidewalkObstacles';
import { BeltGround } from '../world/BeltGround';
import { mats } from '../render/Mats';

const CX = 71, CZ = -519;
const W = 16, D = 12, FY = 0.18, H = 3.4;
const PRICE = 100, BONE_PAY = 10, HEAL = 5, HEAL_TIME = 10, HEAL_CD = 120, MAX_DIST = 600;

interface DogDef { name: string; kind: string; coat: number; ear: number; scale: number; floppy: boolean; tail: number; }
const DOGS: DogDef[] = [
  { name: 'Biscuit', kind: 'pup', coat: 0xd9a05a, ear: 0x8a5a28, scale: 0.72, floppy: true, tail: 0.28 },
  { name: 'Pepper', kind: 'terrier', coat: 0x2b2b30, ear: 0x141418, scale: 0.95, floppy: false, tail: 0.34 },
  { name: 'Mango', kind: 'retriever', coat: 0xe8b13a, ear: 0xb07a1e, scale: 1.15, floppy: true, tail: 0.3 },
  { name: 'Rocky', kind: 'bulldog', coat: 0x9a8a76, ear: 0x5a4a38, scale: 1.25, floppy: false, tail: 0.12 },
  { name: 'Luna', kind: 'greyhound', coat: 0xcfd4dc, ear: 0x8a909c, scale: 1.1, floppy: false, tail: 0.45 },
  { name: 'Ziggy', kind: 'mixed', coat: 0xffffff, ear: 0x333333, scale: 0.9, floppy: true, tail: 0.38 },
];

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count, c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
const flat = (g: THREE.BufferGeometry) => { const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n; };

function dogGeo(d: DogDef): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const body = new THREE.SphereGeometry(0.34, 12, 9); body.scale(0.92, 0.88, 1.5); body.translate(0, 0.44, 0);
  parts.push(tint(flat(body), d.coat));
  const head = new THREE.SphereGeometry(0.23, 12, 9); head.translate(0, 0.66, 0.48);
  parts.push(tint(flat(head), d.coat));
  const snout = new THREE.BoxGeometry(0.19, 0.13, 0.24); snout.translate(0, 0.6, 0.72);
  parts.push(tint(flat(snout), d.ear));
  const nose = new THREE.SphereGeometry(0.05, 8, 6); nose.translate(0, 0.63, 0.85);
  parts.push(tint(flat(nose), 0x111111));
  for (const s of [-1, 1]) {
    const eye = new THREE.SphereGeometry(0.035, 6, 5); eye.translate(s * 0.11, 0.72, 0.66);
    parts.push(tint(flat(eye), 0x111111));
    if (d.floppy) { const e = new THREE.SphereGeometry(0.1, 8, 6); e.scale(0.55, 1.25, 0.9); e.translate(s * 0.2, 0.6, 0.45); parts.push(tint(flat(e), d.ear)); }
    else { const e = new THREE.ConeGeometry(0.09, 0.26, 8); e.translate(s * 0.16, 0.86, 0.44); parts.push(tint(flat(e), d.ear)); }
    for (const zz of [0.32, -0.32]) { const leg = new THREE.CylinderGeometry(0.055, 0.045, 0.44, 7); leg.translate(s * 0.17, 0.22, zz); parts.push(tint(flat(leg), d.coat)); }
  }
  const collar = new THREE.BoxGeometry(0.36, 0.09, 0.14); collar.translate(0, 0.62, 0.3);
  parts.push(tint(flat(collar), 0xd82e2e));
  const tail = new THREE.CylinderGeometry(0.035, 0.02, d.tail, 6); tail.rotateX(-0.7); tail.translate(0, 0.56, -0.52);
  parts.push(tint(flat(tail), d.ear));
  return mergeGeometries(parts, false)!;
}

function boneGeo(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const shaft = new THREE.CylinderGeometry(0.05, 0.05, 0.3, 8); shaft.rotateZ(Math.PI / 2);
  parts.push(tint(flat(shaft), 0xf2ead8));
  for (const s of [-1, 1]) { const knob = new THREE.SphereGeometry(0.09, 8, 6); knob.translate(s * 0.15, 0, 0); parts.push(tint(flat(knob), 0xf2ead8)); }
  return mergeGeometries(parts, false)!;
}

export class DogCompanion implements System {
  static spot = [68, 2, -503.5, 71, 2, -520];
  private belt: BeltGround | null = null;
  private idea: THREE.Mesh | null = null;
  private room!: Room;
  private hint: HTMLDivElement;
  private signMat!: THREE.MeshStandardMaterial;
  private kennelDogs: THREE.Group[] = [];
  private kennelPos: { x: number; z: number }[] = [];
  private dog!: THREE.Group; // adopted dog, own group in the scene
  private bone!: THREE.Mesh;
  private dogMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.85 });
  private adoptedIdx = -1;
  private present = false; // spawned near the player
  private riding = false;
  private fetching = false;
  private carrying = false;
  private boneT = 0; private boneFrom = new THREE.Vector3(); private boneTo = new THREE.Vector3();
  private pos = new THREE.Vector3(); private yaw = 0; private moving = 0;
  private sitTime = 0; private healReadyAt = 0;
  private barkCd = 0; private lastWanted = 0;
  private visible = false;

  constructor(private game: Game) {
    (game as any).dog = this;
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffe9c8;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    this.load();
    this.build();
    this.buildDogMesh();
    this.game.bus.on('wantedChanged', (e) => {
      if (e.level > this.lastWanted && this.adoptedIdx >= 0 && this.present) this.bark();
      this.lastWanted = e.level;
    });
    this.game.bus.on('impact', (e) => {
      if (this.adoptedIdx < 0 || !this.present || this.barkCd > 0) return;
      const p = e.point; const near = Math.hypot(p.x - this.pos.x, p.z - this.pos.z) < 20 || Math.hypot(p.x - this.game.player.position.x, p.z - this.game.player.position.z) < 20;
      if (near && e.force > 200) this.bark();
    });
    this.game.bus.on('playerEnterVehicle', () => { if (this.adoptedIdx >= 0) this.riding = true; });
    this.game.bus.on('playerExitVehicle', () => {
      if (this.adoptedIdx < 0 || !this.riding) return;
      this.riding = false;
      const p = this.game.player.position;
      this.pos.set(p.x + Math.sin(this.game.player.facing + 1.2) * 1.4, this.ground(p.x, p.z), p.z + Math.cos(this.game.player.facing + 1.2) * 1.4);
      this.present = true;
      this.game.bus.emit('toast', { big: DOGS[this.adoptedIdx].name, small: 'jumps down and trots beside you' });
    });
    this.buildHydrant();
    this.belt = new BeltGround(game.gfx.scene, { name: 'KENNELS', x0: 55, x1: 87, z0: -533, z1: -507, hole: [60, 82, -528, -510], gate: ['s', 71], path: [[71, -505.6]], floor: 'gravel', edge: 'fence', trees: [[62, -537], [80, -537]], tree: 'round', people: [[69, -508, 3], [73, -508, -1.6], [63, -508, 2.6], [61, -508, 1.6]] });
  }

  /** Red fire hydrant at (58, -510): 1 m, polished, with a small brass plate. One merged mesh. */
  private buildHydrant() {
    const x = 58, z = -510;
    const gy = this.ground(x, z);
    const p: THREE.BufferGeometry[] = [];
    p.push(tint(flat(new THREE.CylinderGeometry(0.28, 0.34, 0.25, 14).translate(x, gy + 0.12, z)), 0xc22a22));
    p.push(tint(flat(new THREE.CylinderGeometry(0.22, 0.26, 0.55, 14).translate(x, gy + 0.5, z)), 0xd63628));
    p.push(tint(flat(new THREE.SphereGeometry(0.23, 14, 10, 0, Math.PI * 2, 0, Math.PI / 2).translate(x, gy + 0.78, z)), 0xd63628));
    for (const s of [-1, 1]) {
      p.push(tint(flat(new THREE.CylinderGeometry(0.09, 0.09, 0.22, 10).rotateZ(Math.PI / 2).translate(x, gy + 0.55, z + s * 0.26)), 0xc22a22));
      p.push(tint(flat(new THREE.CylinderGeometry(0.11, 0.11, 0.06, 10).rotateX(Math.PI / 2).translate(x, gy + 0.55, z + s * 0.38)), 0x8a8a92));
    }
    p.push(tint(flat(new THREE.CylinderGeometry(0.09, 0.09, 0.2, 10).translate(x, gy + 0.95, z)), 0xc9a227));
    p.push(tint(flat(new THREE.BoxGeometry(0.22, 0.14, 0.03).translate(x, gy + 0.42, z + 0.245)), 0xc9a227));
    const geo = mergeGeometries(p, false); p.forEach((g) => g.dispose());
    if (!geo) return;
    this.idea = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.25, metalness: 0.55 }));
    this.idea.name = 'kennels-hydrant'; this.idea.castShadow = false;
    this.game.gfx.scene.add(this.idea);
  }

  dispose() {
    this.belt?.dispose(); this.belt = null;
    this.idea?.removeFromParent(); this.idea?.geometry.dispose(); this.idea = null;
    this.game.gfx.scene.remove(this.dog, this.bone);
    this.hint.remove();
    delete (this.game as any).dog;
  }

  debug() {
    return {
      active: this.adoptedIdx >= 0 && this.present, visible: this.visible || this.room.group.visible,
      adopted: this.adoptedIdx >= 0, name: this.adoptedIdx >= 0 ? DOGS[this.adoptedIdx].name : null,
      following: this.adoptedIdx >= 0 && this.present && !this.riding,
      riding: this.riding, fetching: this.fetching, kennels: this.kennelDogs.length,
      x: +this.pos.x.toFixed(1), y: +this.pos.y.toFixed(1), z: +this.pos.z.toFixed(1),
      tod: +this.game.gfx.timeOfDay.toFixed(2),
    };
  }

  private X(u: number) { return CX + u; }
  private Z(v: number) { return CZ + v; }
  private dist(x: number, z: number) { const p = this.game.player.position; return Math.hypot(p.x - x, p.z - z); }
  private ground(x: number, z: number) { try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* flat fallback */ } return FY; }

  private load() {
    try {
      const s = JSON.parse(localStorage.getItem('havocbay-dog') ?? 'null') as { idx?: number } | null;
      if (s && typeof s.idx === 'number' && s.idx >= 0 && s.idx < DOGS.length) this.adoptedIdx = s.idx;
    } catch { /* no saved dog */ }
  }
  private save() { try { localStorage.setItem('havocbay-dog', JSON.stringify({ idx: this.adoptedIdx, name: this.adoptedIdx >= 0 ? DOGS[this.adoptedIdx].name : null, kind: this.adoptedIdx >= 0 ? DOGS[this.adoptedIdx].kind : null })); } catch { /* storage unavailable */ } }

  private buildDogMesh() {
    this.dog = new THREE.Group();
    const def = DOGS[Math.max(0, this.adoptedIdx)];
    const mesh = new THREE.Mesh(dogGeo(def), this.dogMat);
    mesh.castShadow = true; mesh.scale.setScalar(def.scale);
    this.dog.add(mesh);
    this.dog.visible = false;
    this.dog.name = 'adopted-dog';
    this.game.gfx.scene.add(this.dog);
    this.bone = new THREE.Mesh(boneGeo(), this.dogMat);
    this.bone.visible = false;
    this.bone.name = 'dog-bone';
    this.game.gfx.scene.add(this.bone);
  }

  private build() {
    const root = new THREE.Group(); root.name = 'dog-shelter-root'; this.game.gfx.scene.add(root);
    const r = new Room('Dog Shelter', this.game.world, root, 0xffd9a0);
    this.room = r;
    const k = r.kit;
    const HW = W / 2, HD = D / 2;
    for (let i = 0; i < 27; i++) for (let j = 0; j < 20; j++)
      k.box(this.X(-HW + 0.3 + i * 0.6), FY, this.Z(-HD + 0.3 + j * 0.6), 0.6, 0.02, 0.6, (i + j) % 2 ? 0xb8a078 : 0xa08c62, 0, 0, 3);
    // north wall (windows), side walls, south wall with door gap at u=0
    for (const s of [-1, 1]) {
      k.box(this.X(s * 6.5), FY, this.Z(-HD), 5.6, 1.0, 0.15, 0x7a6a4a);
      k.box(this.X(s * 6.5), FY + 2.6, this.Z(-HD), 5.6, H - 2.6, 0.15, 0x7a6a4a);
      k.box(this.X(s * 6.5), FY + 1.0, this.Z(-HD - 0.05), 5.6, 0.05, 0.05, 0xffd9a0, 0, 1.2);
      r.window(this.X(s * 6.5), FY + 1.8, this.Z(-HD), 0, -1, 2.8);
      pane(r.ext, this.X(s * 6.5), FY + 1.0, this.Z(-HD), 5.6, 1.6, 0.03, 'shelter-glass');
      r.impostor(glowPanel(this.X(s * 6.5), FY + 1.0, this.Z(-HD - 0.25), 5.6, 1.6, 0.02, 0xffd9a0, 'shelter-impostor'));
      k.box(this.X(s * HW), FY, CZ, 0.15, H, D, 0x6a5c40);
      r.solid(this.X(s * HW), FY, CZ, 0.08, H / 2, HD);
      r.solid(this.X(s * 6.5), FY, this.Z(-HD), 2.8, H / 2, 0.08);
    }
    k.box(CX, FY, this.Z(-HD), 4.0, H, 0.15, 0x7a6a4a);
    r.solid(CX, FY, this.Z(-HD), 2.0, H / 2, 0.08);
    for (const s of [-1, 1]) { k.box(this.X(s * 7.25), FY, this.Z(HD), 8.5, H, 0.15, 0x6a5c40); r.solid(this.X(s * 7.25), FY, this.Z(HD), 4.25, H / 2, 0.08); }
    k.box(CX, FY + 2.6, this.Z(HD), 2.2, H - 2.6, 0.15, 0x6a5c40);
    r.solid(CX, FY + 2.6, this.Z(HD), 1.1, (H - 2.6) / 2, 0.08);
    r.ceiling(CX - HW, CZ - HD, CX + HW, CZ + HD, FY + H, 0xe8e0cc, true);
    for (const u of [-6, -2, 2, 6]) for (const v of [-3.5, 3.5]) r.panel(this.X(u), FY + H, this.Z(v), 1.4, 0.7, 4.2);
    for (const [u, v] of [[-4, 0], [4, 0], [0, 3]] as [number, number][]) r.pendant(this.X(u), FY + H, this.Z(v), 0.5, 0x3a2a10, 3.2);
    // six kennels along the north wall
    for (let i = 0; i < 6; i++) {
      const u = -6.25 + i * 2.5, x = this.X(u), z = this.Z(-4.5);
      this.kennelPos.push({ x, z });
      k.box(x, FY, this.Z(-3.6), 2.3, 0.5, 0.08, 0x9a8a68);
      k.box(x, FY, this.Z(-5.55), 2.3, 0.06, 0.3, 0xc9b488, 0, 0, 3);
      r.solid(x, FY, this.Z(-3.6), 1.15, 0.25, 0.08);
      const bowl = new THREE.CylinderGeometry(0.22, 0.18, 0.1, 10);
      k.prism(x + 0.7, FY, this.Z(-3.9), 0.22, 0.1, 0x4a8ac0, 10);
      void bowl;
      if (i > 0) { k.box(this.X(-7.5 + i * 2.5), FY, this.Z(-4.5), 0.08, 1.4, 2.1, 0x8a7a58); r.solid(this.X(-7.5 + i * 2.5), FY, this.Z(-4.5), 0.06, 0.7, 1.05); }
      const g = new THREE.Group();
      const mesh = new THREE.Mesh(dogGeo(DOGS[i]), this.dogMat);
      mesh.castShadow = true; mesh.scale.setScalar(DOGS[i].scale);
      g.add(mesh);
      g.position.set(x, FY, z); g.rotation.y = Math.PI;
      g.name = `kennel-dog-${DOGS[i].name}`;
      r.group.add(g);
      this.kennelDogs.push(g);
    }
    k.box(this.X(-7.5), FY, this.Z(-4.5), 0.08, 1.4, 2.1, 0x8a7a58);
    k.box(this.X(7.5), FY, this.Z(-4.5), 0.08, 1.4, 2.1, 0x8a7a58);
    // reception desk, adoption board, beds, toy balls
    const dx = this.X(5.5), dz = this.Z(4.2);
    k.box(dx, FY, dz, 3.4, 1.0, 0.8, 0x6a4a28);
    k.box(dx, FY + 1.0, dz, 3.6, 0.06, 0.95, 0xd8c8a8);
    k.box(dx - 1.1, FY + 1.06, dz, 0.5, 0.35, 0.4, 0x2a7ac0, 0, 1.2);
    k.box(dx + 1.1, FY + 1.06, dz, 0.5, 0.35, 0.4, 0xd84a3a, 0, 1.2);
    r.solid(dx, FY, dz, 1.7, 0.5, 0.4);
    r.look(dx, FY, dz - 1.3, Math.PI);
    k.box(this.X(-6.5), FY + 2.0, this.Z(-HD + 0.1), 3.2, 1.2, 0.06, 0xffd76a, 0, 0.9);
    for (let i = 0; i < 4; i++) { k.lump(this.X(-6.5 + (i - 1.5) * 0.7), FY + 2.0, this.Z(-HD + 0.14), 0.14, 0.14, 0.05, [0xd82e2e, 0x2a7ac0, 0x3ab05a, 0xe8b13a][i], 0, 0.8); }
    for (let i = 0; i < 3; i++) {
      const x = this.X(-5 + i * 2.2), z = this.Z(3.2);
      k.box(x, FY, z, 1.4, 0.12, 0.9, 0x7a9ac8, 0, 0, 2);
      k.lump(x + 0.4, FY + 0.12, z + 0.3, 0.09, 0.09, 0.09, [0xd82e2e, 0x2a7ac0, 0xe8b13a][i], 0, 0.6);
      r.solid(x, FY, z, 0.7, 0.08, 0.45);
    }
    r.door('swing', CX, FY, this.Z(HD), 0, 1, 2.0, 2.4, doorMaterial(), 0xffd9a0);
    r.finish(new THREE.Vector3(CX - HW, FY, CZ - HD), new THREE.Vector3(CX + HW, FY + H, CZ + HD),
      { x: dx, y: FY, z: dz - 1.0, yaw: Math.PI }, { x: CX, z: this.Z(HD), nx: 0, nz: 1, dist: 35 });
    if (this.adoptedIdx >= 0) this.kennelDogs[this.adoptedIdx].visible = false;
    const ex = new DressKit(256);
    ex.box(CX, FY + H, CZ, W + 0.3, 0.12, D + 0.3, 0x4a3a26);
    for (const s of [-1, 1]) { ex.box(this.X(s * (HW + 0.05)), FY + H + 0.12, CZ, 0.2, 0.45, D + 0.3, 0xffd76a); ex.box(CX, FY + H + 0.12, this.Z(s * (HD + 0.05)), W + 0.3, 0.45, 0.2, 0xffd76a); }
    roomShell(r, ex, 0xa8946a, true, 1);
    ex.flush(r.ext, 'shelter-shell', sharedDressMaterial(), 420, true);
    const signTex = canvasTex(720, 80, (g) => {
      g.fillStyle = '#241a0c'; g.fillRect(0, 0, 720, 80);
      g.font = 'bold 40px Rajdhani, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.shadowColor = '#ffd76a'; g.shadowBlur = 16; g.fillStyle = '#ffeec8'; g.fillText('HAVOC DOG SHELTER', 360, 42);
    });
    this.signMat = new THREE.MeshStandardMaterial({ map: signTex, emissiveMap: signTex, emissive: 0xffffff, emissiveIntensity: 1.3, roughness: 0.4 });
    const sign = new THREE.Mesh(new THREE.PlaneGeometry(10, 1.1), this.signMat);
    sign.position.set(CX, FY + H + 0.62, this.Z(HD) + 0.12); sign.name = 'shelter-sign';
    r.ext.add(sign);
    // If the player already has a dog, rebuild its mesh in the adopted kind and stage it near the player.
    if (this.adoptedIdx >= 0) {
      const mesh = new THREE.Mesh(dogGeo(DOGS[this.adoptedIdx]), this.dogMat);
      mesh.castShadow = true; mesh.scale.setScalar(DOGS[this.adoptedIdx].scale);
      this.dog.clear(); this.dog.add(mesh);
      const p = this.game.player.position;
      this.pos.set(p.x - Math.sin(this.game.player.facing) * 3, this.ground(p.x, p.z), p.z - Math.cos(this.game.player.facing) * 3);
    }
  }

  private bark() {
    if (this.barkCd > 0) return;
    this.barkCd = 3;
    this.game.bus.emit('bark', { text: 'WOOF! WOOF!', position: this.dog.getWorldPosition(new THREE.Vector3()), kind: 'dog' });
  }

  private adopt(i: number) {
    if (this.adoptedIdx >= 0) { this.game.bus.emit('toast', { big: DOGS[this.adoptedIdx].name, small: 'already has a home — one dog at a time' }); return; }
    if (this.game.player.cash < PRICE) { this.game.bus.emit('toast', { big: 'ADOPTION', small: `${DOGS[i].name} costs ${PRICE} dollars` }); return; }
    this.adoptedIdx = i;
    this.kennelDogs[i].visible = false;
    const mesh = new THREE.Mesh(dogGeo(DOGS[i]), this.dogMat);
    mesh.castShadow = true; mesh.scale.setScalar(DOGS[i].scale);
    this.dog.clear(); this.dog.add(mesh);
    const p = this.game.player.position;
    this.pos.set(p.x, this.ground(p.x, p.z), p.z + 2);
    this.present = true; this.dog.visible = true;
    this.game.bus.emit('cash', { amount: -PRICE, reason: `adopt ${DOGS[i].name}` });
    this.game.bus.emit('toast', { big: `${DOGS[i].name} IS YOURS`, small: `${DOGS[i].kind} — ${DOGS[i].name} will follow you everywhere` });
    this.bark();
    this.save();
  }

  private throwBone() {
    const p = this.game.player.position;
    this.boneFrom.set(p.x, p.y + 1.2, p.z);
    this.boneTo.set(p.x + Math.sin(this.game.player.facing) * 12, this.ground(p.x + Math.sin(this.game.player.facing) * 12, p.z + Math.cos(this.game.player.facing) * 12), p.z + Math.cos(this.game.player.facing) * 12);
    this.boneT = 0; this.fetching = true; this.carrying = false;
    this.bone.visible = true;
    this.game.bus.emit('toast', { big: 'FETCH!', small: `${DOGS[this.adoptedIdx].name} is on it` });
  }

  private steer(x: number, z: number): [number, number] {
    // push the candidate out of sidewalk obstacle circles (3x3 cells) and off water / steep drops
    let nx = x, nz = z;
    const cx = Math.floor(nx / OBST_CELL), cz = Math.floor(nz / OBST_CELL);
    for (let a = cx - 1; a <= cx + 1; a++) for (let b = cz - 1; b <= cz + 1; b++) {
      const arr = sidewalkObstacles(a, b);
      for (let i = 0; i < arr.length; i += 3) {
        const dx = nx - arr[i], dz = nz - arr[i + 1], r = arr[i + 2] + 0.45, d2 = dx * dx + dz * dz;
        if (d2 < r * r && d2 > 1e-6) { const d = Math.sqrt(d2); nx = arr[i] + (dx / d) * r; nz = arr[i + 1] + (dz / d) * r; }
      }
    }
    if (this.game.city.isWater(nx, nz) || Math.abs(this.ground(nx, nz) - this.ground(this.pos.x, this.pos.z)) > 1.6) {
      const mx = (nx + this.pos.x) / 2, mz = (nz + this.pos.z) / 2;
      if (!this.game.city.isWater(mx, mz)) { nx = mx; nz = mz; }
      else { nx = this.pos.x; nz = this.pos.z; }
    }
    return [nx, nz];
  }

  private moveToward(tx: number, tz: number, speed: number, dt: number) {
    let dx = tx - this.pos.x, dz = tz - this.pos.z;
    const d = Math.hypot(dx, dz);
    if (d < 0.2) { this.moving = 0; return; }
    dx /= d; dz /= d;
    const step = speed * dt;
    const [nx, nz] = this.steer(this.pos.x + dx * step, this.pos.z + dz * step);
    const moved = Math.hypot(nx - this.pos.x, nz - this.pos.z);
    this.pos.x = nx; this.pos.z = nz;
    this.moving = moved / Math.max(dt, 1e-4);
    const want = Math.atan2(dx, dz);
    let dy = want - this.yaw; dy = Math.atan2(Math.sin(dy), Math.cos(dy));
    this.yaw += dy * Math.min(1, 10 * dt);
  }

  fixedUpdate(dt: number) {
    this.barkCd = Math.max(0, this.barkCd - dt);
    if (this.adoptedIdx < 0) return;
    const p = this.game.player.position;
    const pd = Math.hypot(p.x - this.pos.x, p.z - this.pos.z);
    if (pd > MAX_DIST) { // despawn to kennel
      if (this.present) { this.present = false; this.dog.visible = false; this.fetching = false; this.bone.visible = false; }
      return;
    }
    if (!this.present) { // respawn beside the player
      this.present = true; this.dog.visible = true;
      this.pos.set(p.x - Math.sin(this.game.player.facing) * 3, this.ground(p.x, p.z), p.z - Math.cos(this.game.player.facing) * 3);
      return;
    }
    this.dog.visible = true;
    if (this.riding && this.game.player.vehicle) {
      const v = this.game.player.vehicle;
      const right = new THREE.Vector3(1, 0, 0).applyQuaternion(v.quaternion);
      this.pos.set(v.position.x + right.x * 0.45, v.position.y + 0.35, v.position.z + right.z * 0.45);
      this.yaw = v.yaw;
      this.moving = Math.abs(v.speed);
      this.dog.position.copy(this.pos);
      this.dog.rotation.set(0, this.yaw, 0);
      return;
    }
    if (this.fetching) {
      if (!this.carrying) {
        if (this.boneT < 1) {
          this.boneT = Math.min(1, this.boneT + dt * 1.4);
          const k = this.boneT;
          this.bone.position.set(this.boneFrom.x + (this.boneTo.x - this.boneFrom.x) * k, this.boneFrom.y + (this.boneTo.y - this.boneFrom.y) * k + Math.sin(k * Math.PI) * 3, this.boneFrom.z + (this.boneTo.z - this.boneFrom.z) * k);
          this.bone.rotation.y += dt * 8;
        } else {
          this.bone.position.set(this.boneTo.x, this.ground(this.boneTo.x, this.boneTo.z) + 0.1, this.boneTo.z);
          this.moveToward(this.boneTo.x, this.boneTo.z, 7.5, dt);
          if (Math.hypot(this.boneTo.x - this.pos.x, this.boneTo.z - this.pos.z) < 0.7) { this.carrying = true; this.bone.visible = false; }
        }
      } else {
        this.moveToward(p.x - Math.sin(this.game.player.facing) * 2, p.z - Math.cos(this.game.player.facing) * 2, 7.5, dt);
        if (Math.hypot(p.x - this.pos.x, p.z - this.pos.z) < 1.4) {
          this.fetching = false; this.carrying = false;
          this.game.bus.emit('cash', { amount: BONE_PAY, reason: 'fetch' });
          this.game.bus.emit('toast', { big: 'GOOD DOG!', small: `${DOGS[this.adoptedIdx].name} returned the bone — +${BONE_PAY} dollars` });
          this.bark();
        }
      }
      this.pos.y = this.ground(this.pos.x, this.pos.z);
      this.syncMesh(dt);
      return;
    }
    // on-foot follow: stay 3 m behind the player
    const tx = p.x - Math.sin(this.game.player.facing) * 3, tz = p.z - Math.cos(this.game.player.facing) * 3;
    const toD = Math.hypot(tx - this.pos.x, tz - this.pos.z);
    const speed = toD > 6 ? 8.5 : toD > 3.4 ? 5.5 : 0;
    if (speed > 0) this.moveToward(tx, tz, Math.max(speed, Math.min(8.5, this.game.player.moveSpeed)), dt);
    else { this.moving = 0; this.yaw += Math.atan2(Math.sin(this.game.player.facing - this.yaw), Math.cos(this.game.player.facing - this.yaw)) * Math.min(1, 4 * dt); }
    this.pos.y = this.ground(this.pos.x, this.pos.z);
    // sit-beside heal
    if (!this.game.player.vehicle && Math.hypot(p.x - this.pos.x, p.z - this.pos.z) < 2.2 && this.game.time >= this.healReadyAt && this.game.player.health < 100) {
      this.sitTime += dt;
      if (this.sitTime >= HEAL_TIME) {
        this.sitTime = 0; this.healReadyAt = this.game.time + HEAL_CD;
        this.game.player.health = Math.min(100, this.game.player.health + HEAL);
        this.game.bus.emit('toast', { big: `${DOGS[this.adoptedIdx].name} SITS BESIDE YOU`, small: `+${HEAL} health` });
      }
    } else this.sitTime = 0;
    this.syncMesh(dt);
  }

  private syncMesh(dt: number) {
    void dt;
    this.dog.position.set(this.pos.x, this.pos.y + (this.moving > 0.5 ? Math.abs(Math.sin(this.game.time * 9)) * 0.04 : 0), this.pos.z);
    this.dog.rotation.set(0, this.yaw, this.moving > 0.5 ? Math.sin(this.game.time * 9) * 0.05 : Math.sin(this.game.time * 2.2) * 0.04);
    this.visible = this.dog.visible;
  }

  update(dt: number) {
    this.belt?.tick(this.game);
    const p = this.game.player.position;
    this.visible = this.dog.visible;
    this.signMat.emissiveIntensity = 1.1 + this.game.gfx.night * 0.4;
    if (Math.hypot(p.x - CX, p.z - CZ) < 150) this.game.frameBlips.push({ x: CX, z: CZ, color: '#ffd76a' });
    if (this.room.group.visible) {
      for (let i = 0; i < this.kennelDogs.length; i++) {
        const g = this.kennelDogs[i];
        if (!g.visible) continue;
        g.position.y = FY + Math.abs(Math.sin(this.game.time * 2.4 + i * 1.3)) * 0.02;
        g.rotation.z = Math.sin(this.game.time * 3 + i * 1.7) * 0.06;
        g.rotation.y = Math.PI + Math.sin(this.game.time * 0.7 + i) * 0.12;
      }
    }
    if (this.game.player.vehicle || Math.hypot(p.x - CX, p.z - CZ) > 600 && this.adoptedIdx < 0) { this.hint.style.opacity = '0'; return; }
    const onFoot = !this.game.player.vehicle;
    let action = '';
    let nearest = -1, nd = 2.4;
    for (let i = 0; i < this.kennelPos.length; i++) {
      const d = this.dist(this.kennelPos[i].x, this.kennelPos[i].z + 1.2);
      if (d < nd) { nd = d; nearest = i; }
    }
    if (onFoot && nearest >= 0 && this.adoptedIdx < 0) action = `E — Adopt ${DOGS[nearest].name} (${DOGS[nearest].kind}) · ${PRICE} dollars`;
    else if (onFoot && this.adoptedIdx >= 0 && this.present && !this.riding && !this.fetching) action = `E — Throw a bone for ${DOGS[this.adoptedIdx].name}`;
    else if (onFoot && this.adoptedIdx >= 0 && this.present && this.sitTime > 0) action = `${DOGS[this.adoptedIdx].name} is settling beside you...`;
    else if (onFoot && this.adoptedIdx >= 0 && !this.present) action = `${DOGS[this.adoptedIdx].name} is back at the shelter`;
    this.hint.textContent = action;
    this.hint.style.opacity = action ? '1' : '0';
    if (!this.game.input.pressed('KeyE') || !onFoot) return;
    if (nearest >= 0 && this.adoptedIdx < 0) this.adopt(nearest);
    else if (this.adoptedIdx >= 0 && this.present && !this.riding && !this.fetching) this.throwBone();
  }
}

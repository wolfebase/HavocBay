/**
 * S344 — The Tidewater Puppet Theatre: 20 x 12 m walk-in puppet theatre at
 * (208, -522), north door facing -z. Room / INTERIORS pattern (id 'puppettheatre').
 * Raised stage with painted backdrop and 6 marionette rigs, 40 instanced seats in 4 rows,
 * prop cupboard, workshop bench and box office. DO: E at the stage for a 10 dollar 90 s
 * show — 3 hits on a sweeping timing bar pays 100-250 dollars; E at the workshop bench
 * for a 5-minute repair shift — fix 6 marionettes in order (A/D pick string / joint /
 * paint, hold E 2 s, a wrong fix resets the hold) for 150-300 dollars; E at the box
 * office for a 5 dollar programme (+10 HP, 30 s cooldown). Open 14:00-23:00.
 * Procedural only: no CC0 asset downloads this pass.
 */
import * as THREE from 'three';
import { mats } from '../render/Mats';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { Room, doorMaterial, pane, glowPanel } from './Interiors';
import { DressKit, sharedDressMaterial } from './DressKit';
import { roomShell } from './RoomShell';
import { canvasTex } from './Materials';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = 208, CZ = -522;
const W = 20, D = 12, FY = 0.18, H = 4.2;
const HW = W / 2, HD = D / 2;
const STAGE_Y = FY + 0.45;
const WOOD = 0x8a6844, WOOD_D = 0x5e452c, CURTAIN = 0x8a1e34, CURTAIN_D = 0x5e1424;
const FLOOR_A = 0x9a3a4a, FLOOR_B = 0x7a2e3c, WALL = 0xe8dcc0, WALL_D = 0xc9b895;
const GOLD = 0xd8a83a, PAPER = 0xf4e8c8, BACKDROP = 0x2a6a8a, STAGE_WOOD = 0xa67c4e;
const FIXES = ['STRING', 'JOINT', 'PAINT'];

interface Spot { x: number; z: number }
interface Person { model: CharacterModel; phase: number; kind: string }
interface Repair { idx: number; left: number; hold: number; want: number[]; pick: number }

function tint(g: THREE.BufferGeometry, c: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count, col = new THREE.Color(c), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = col.r; a[i * 3 + 1] = col.g; a[i * 3 + 2] = col.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
const flat = (g: THREE.BufferGeometry) => { const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n };

function puppetGeo(): THREE.BufferGeometry {
  const body = new THREE.BoxGeometry(0.34, 0.55, 0.24); body.translate(0, 0, 0);
  const head = new THREE.SphereGeometry(0.16, 8, 6); head.translate(0, 0.42, 0);
  const armL = new THREE.BoxGeometry(0.09, 0.09, 0.22); armL.translate(-0.22, 0.18, 0);
  const armR = new THREE.BoxGeometry(0.09, 0.09, 0.22); armR.translate(0.22, 0.18, 0);
  const legL = new THREE.BoxGeometry(0.11, 0.3, 0.11); legL.translate(-0.1, -0.42, 0);
  const legR = new THREE.BoxGeometry(0.11, 0.3, 0.11); legR.translate(0.1, -0.42, 0);
  return mergeGeometries([tint(flat(body), 0x3a6a9a), tint(flat(head), 0xf0d0a8), tint(flat(armL), 0x3a6a9a), tint(flat(armR), 0x3a6a9a), tint(flat(legL), 0x2a2a30), tint(flat(legR), 0x2a2a30)])!;
}
function seatGeo(): THREE.BufferGeometry {
  const base = new THREE.BoxGeometry(0.55, 0.09, 0.5); base.translate(0, 0.45, 0);
  const back = new THREE.BoxGeometry(0.55, 0.7, 0.09); back.translate(0, 0.85, 0.24);
  const legs = new THREE.BoxGeometry(0.5, 0.45, 0.45); legs.translate(0, 0.22, 0);
  return mergeGeometries([tint(flat(base), CURTAIN), tint(flat(back), CURTAIN), tint(flat(legs), WOOD_D)])!;
}

export class RoomPuppetTheatre implements System {
  private room!: Room;
  private hint: HTMLDivElement;
  private panel: HTMLDivElement;
  private pTitle: HTMLDivElement;
  private pBody: HTMLDivElement;
  private pFill: HTMLDivElement;
  private signMat!: THREE.MeshStandardMaterial;
  private kitMat: THREE.MeshStandardMaterial | null = null;
  private people: Person[] = [];
  private puppets!: THREE.InstancedMesh;
  private puppetSpots: Spot[] = [];
  private marker!: THREE.Mesh;
  private markerMat!: THREE.MeshStandardMaterial;
  private beams: THREE.Mesh[] = [];
  private stagePos = { x: CX, z: this.Z(-1.1) };
  private benchPos = { x: this.X(8.4), z: this.Z(0) };
  private officePos = { x: this.X(7.2), z: this.Z(4.4) };
  private repair: Repair | null = null;
  private show: { hits: number; left: number; sweep: number; dir: number } | null = null;
  private programmeUntil = 0;
  private visible = false;
  private dimmed = false;

  constructor(private game: Game) {
    (game as any).puppetTheatre = this;
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffd9a8;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    this.panel = document.createElement('div');
    this.panel.style.cssText = 'position:fixed;left:50%;bottom:132px;transform:translateX(-50%);width:440px;background:rgba(30,14,20,.92);border:1px solid #d8a83a;border-radius:10px;padding:12px 16px;color:#ffe8c8;font-family:Rajdhani,sans-serif;z-index:35;display:none;box-shadow:0 0 26px rgba(216,168,58,.35)';
    this.pTitle = document.createElement('div');
    this.pTitle.style.cssText = 'font-size:22px;font-weight:800;letter-spacing:2px;color:#ffd98a;text-align:center';
    this.pBody = document.createElement('div');
    this.pBody.style.cssText = 'font-size:16px;text-align:center;margin-top:4px;min-height:22px';
    this.pFill = document.createElement('div');
    this.pFill.style.cssText = 'height:100%;width:0%;background:linear-gradient(90deg,#d8a83a,#ffe8a8)';
    const bar = document.createElement('div');
    bar.style.cssText = 'position:relative;height:14px;margin-top:10px;background:#241a12;border:1px solid #d8a83a;border-radius:7px;overflow:hidden';
    bar.append(this.pFill);
    this.panel.append(this.pTitle, this.pBody, bar);
    (document.getElementById('ui') ?? document.body).appendChild(this.panel);
    this.build();
    this.buildPeople();
  }

  debug() {
    return { active: this.open(), visible: this.visible, x: CX, z: CZ, audience: this.people.length, performing: !!this.show, repairing: this.repair ? `${this.repair.idx + 1}/6` : '', puppets: 6, seats: 40, tod: +this.game.gfx.timeOfDay.toFixed(2) };
  }

  private X(u: number) { return CX + u; }
  private Z(v: number) { return CZ + v; }
  private open() { const h = this.game.gfx.timeOfDay; return h >= 14 && h < 23; }
  private dist(x: number, z: number) { const p = this.game.player.position; return Math.hypot(p.x - x, p.z - z); }

  private build() {
    const root = new THREE.Group(); root.name = 'puppettheatre-root'; this.game.gfx.scene.add(root);
    const r = new Room('PuppetTheatre', this.game.world, root, 0xffd9a0);
    this.room = r;
    const k = r.kit;
    // checkerboard auditorium floor
    for (let i = 0; i < 20; i++) for (let j = 0; j < 12; j++)
      k.box(this.X(-HW + 0.5 + i), FY, this.Z(-HD + 0.5 + j), 1, 0.02, 1, (i + j) % 2 ? FLOOR_A : FLOOR_B, 0, 0, 4);
    // south + side walls
    k.box(CX, FY, this.Z(HD), W, H, 0.15, WALL); r.solid(CX, FY, this.Z(HD), HW, H / 2, 0.08);
    for (const s of [-1, 1]) { k.box(this.X(s * HW), FY, CZ, 0.15, H, D, WALL); r.solid(this.X(s * HW), FY, CZ, 0.08, H / 2, HD); }
    // north wall: door gap at centre, windows either side
    k.box(this.X(-7.6), FY, this.Z(-HD), 7.4, H, 0.15, WALL);
    k.box(this.X(7.6), FY, this.Z(-HD), 7.4, H, 0.15, WALL);
    k.box(CX, FY + 2.8, this.Z(-HD), 3.2, H - 2.8, 0.15, WALL);
    r.solid(this.X(-7.6), FY, this.Z(-HD), 3.7, H / 2, 0.08);
    r.solid(this.X(7.6), FY, this.Z(-HD), 3.7, H / 2, 0.08);
    r.solid(CX, FY + 2.8, this.Z(-HD), 1.6, (H - 2.8) / 2, 0.08);
    for (const s of [-1, 1]) {
      k.box(this.X(s * 4.9), FY, this.Z(-HD), 2.6, 1.1, 0.15, WALL);
      k.box(this.X(s * 4.9), FY + 2.5, this.Z(-HD), 2.6, H - 2.5, 0.15, WALL);
      pane(r.ext, this.X(s * 4.9), FY + 1.1, this.Z(-HD), 2.6, 1.4, 0.03, 'puppettheatre-glass');
      r.window(this.X(s * 4.9), FY + 1.8, this.Z(-HD), 0, -1, 1.3);
      r.impostor(glowPanel(this.X(s * 4.9), FY + 1.1, this.Z(-HD - 0.25), 2.6, 1.4, 0.02, 0xffd9a0, 'puppettheatre-impostor'));
    }
    r.ceiling(CX - HW, CZ - HD, CX + HW, CZ + HD, FY + H, 0xefe6d0, true);
    for (const u of [-6, 0, 6]) r.panel(this.X(u), FY + H, this.Z(3), 1.7, 0.7, 4.6);
    // ---- raised stage (north), backdrop, proscenium curtains ----
    k.box(CX, FY, this.Z(-3.6), 17, 0.45, 4.6, STAGE_WOOD);
    k.box(CX, STAGE_Y, this.Z(-5.2), 16.6, 1.6, 0.12, BACKDROP);
    k.box(CX, STAGE_Y + 1.6, this.Z(-5.2), 16.6, 0.5, 0.12, BACKDROP);
    for (let i = 0; i < 6; i++) { const x = this.X(-7 + i * 2.8); k.box(x, STAGE_Y + 0.4, this.Z(-5.15), 0.35, 0.8, 0.08, [0xf4e8c8, 0xd8a83a, 0xc06090][i % 3], 0, 0.5); }
    k.lump(CX, STAGE_Y + 1.2, this.Z(-5.1), 1.4, 0.7, 0.25, PAPER, 0, 0.35);
    for (const s of [-1, 1]) { k.box(this.X(s * 8.9), STAGE_Y, this.Z(-3.6), 1.3, 2.6, 4.4, CURTAIN); k.box(this.X(s * 8.9), STAGE_Y + 2.6, this.Z(-3.6), 1.3, 0.25, 4.4, GOLD); }
    k.box(CX, FY + H, this.Z(-1.6), 18.6, 0.35, 0.3, CURTAIN_D);
    // rig bars + string drops above stage
    for (const u of [-7.5, -4.5, -1.5, 1.5, 4.5, 7.5]) {
      k.box(this.X(u), FY + 3.55, this.Z(-3.6), 0.12, 0.12, 3.6, WOOD_D);
      k.box(this.X(u), FY + 3.55, this.Z(-4.8), 0.1, 0.1, 0.1, GOLD);
    }
    // ---- 6 marionettes (instanced) ----
    this.puppets = new THREE.InstancedMesh(puppetGeo(), mats.std({ vertexColors: true, roughness: 0.6, metalness: 0.05 }), 6);
    const dummy = new THREE.Object3D();
    for (let i = 0; i < 6; i++) {
      const x = this.X(-7.5 + i * 3), z = this.Z(-3.6);
      this.puppetSpots.push({ x, z });
      dummy.position.set(x, STAGE_Y + 1.55, z); dummy.rotation.set(0, 0, 0); dummy.scale.setScalar(1); dummy.updateMatrix();
      this.puppets.setMatrixAt(i, dummy.matrix);
      k.box(x, FY + 2.55, z, 0.03, 1.0, 0.03, 0xd8d0c0);
    }
    this.puppets.name = 'puppettheatre-puppets'; this.puppets.instanceMatrix.needsUpdate = true;
    r.group.add(this.puppets);
    r.solid(CX, FY, this.Z(-3.6), 8.5, 0.22, 2.3);
    // spotlights: two soft additive cones sweeping the stage
    const beamMat = mats.basic({ color: 0xffe8b0, transparent: true, opacity: 0.16, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide });
    for (const s of [-1, 1]) {
      const cone = new THREE.Mesh(new THREE.ConeGeometry(1.5, 3.4, 12, 1, true), beamMat);
      cone.position.set(this.X(s * 5), FY + 2.6, this.Z(-3.2)); cone.name = `puppettheatre-beam-${s}`;
      r.group.add(cone); this.beams.push(cone);
      r.lamp(this.X(s * 5), FY + 3.4, this.Z(-3.2), 4.2);
    }
    // ---- 40 instanced seats, 4 rows of 10 ----
    const seats = new THREE.InstancedMesh(seatGeo(), mats.std({ vertexColors: true, roughness: 0.7, metalness: 0.02 }), 40);
    let si = 0;
    for (let row = 0; row < 4; row++) for (let c = 0; c < 10; c++) {
      dummy.position.set(this.X(-4.5 + c * 1.0), FY, this.Z(0.4 + row * 1.5)); dummy.rotation.set(0, Math.PI, 0); dummy.scale.setScalar(1); dummy.updateMatrix();
      seats.setMatrixAt(si++, dummy.matrix);
    }
    seats.name = 'puppettheatre-seats'; seats.instanceMatrix.needsUpdate = true; r.group.add(seats);
    // ---- prop cupboard (west wall) + workshop bench (east wall) ----
    k.box(this.X(-9.4), FY, this.Z(2.2), 1.2, 2.1, 3.4, WOOD_D);
    k.box(this.X(-9.4), FY + 2.15, this.Z(2.2), 1.24, 0.08, 3.44, GOLD);
    for (let i = 0; i < 3; i++) k.box(this.X(-9.4), FY + 0.5 + i * 0.6, this.Z(1.4 + i * 0.8), 0.9, 0.45, 0.5, [0xc06090, 0x3a6a9a, 0xd8a83a][i]);
    r.solid(this.X(-9.4), FY, this.Z(2.2), 0.6, 1.05, 1.7);
    k.box(this.benchPos.x, FY, this.benchPos.z, 1.1, 0.95, 4.4, WOOD);
    k.box(this.benchPos.x, FY + 0.95, this.benchPos.z, 1.3, 0.06, 4.6, STAGE_WOOD);
    for (let i = 0; i < 4; i++) { k.box(this.benchPos.x, FY + 1.02, this.Z(-1.8 + i * 1.2), 0.7, 0.28, 0.7, [0x8a8f96, 0xc06090, 0x3a6a9a, 0xd8a83a][i]); k.prism(this.benchPos.x, FY + 1.02, this.Z(-1.8 + i * 1.2), 0.12, 0.3, GOLD, 5); }
    k.box(this.benchPos.x - 0.6, FY + 2.2, this.Z(-1.6), 0.1, 1.2, 3.6, WOOD_D);
    r.solid(this.benchPos.x, FY, this.benchPos.z, 0.55, 0.48, 2.2);
    r.lamp(this.benchPos.x, FY + 2.2, this.benchPos.z, 3.5);
    // ---- box office (south-east) ----
    k.box(this.officePos.x, FY, this.officePos.z, 3.6, 1.1, 1.1, WOOD);
    k.box(this.officePos.x, FY + 1.1, this.officePos.z, 3.8, 0.06, 1.2, GOLD);
    k.prism(this.officePos.x - 1.2, FY + 1.13, this.officePos.z, 0.22, 0.3, 0xf4e8c8, 8);
    k.box(this.officePos.x + 1.2, FY + 1.13, this.officePos.z, 0.9, 0.25, 0.5, PAPER);
    r.solid(this.officePos.x, FY, this.officePos.z, 1.8, 0.55, 0.55);
    // marker + door + finish
    this.markerMat = mats.unique({ color: 0xffd98a, emissive: 0xd8a83a, emissiveIntensity: 1.6, roughness: 0.3 });
    this.marker = new THREE.Mesh(new THREE.BoxGeometry(0.55, 0.55, 0.55), this.markerMat);
    this.marker.name = 'puppettheatre-marker'; this.marker.visible = false; r.group.add(this.marker);
    r.door('swing', CX, FY, this.Z(-HD), 0, -1, 3.2, 2.8, doorMaterial(), WOOD_D);
    r.tick = (t, dt) => this.tickRoom(t, dt);
    r.finish(new THREE.Vector3(CX - HW, FY, CZ - HD), new THREE.Vector3(CX + HW, FY + H, CZ + HD),
      { x: this.officePos.x, y: FY, z: this.officePos.z - 1.0, yaw: 0 }, { x: CX, z: this.Z(-HD), nx: 0, nz: -1, dist: 35 });
    this.room.group.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh && !this.kitMat && m.name.startsWith('interior-PuppetTheatre@')) this.kitMat = m.material as THREE.MeshStandardMaterial;
    });
    const ex = new DressKit(256);
    ex.box(CX, FY + H, CZ, W + 0.3, 0.12, D + 0.3, 0x6a5a44);
    for (const s of [-1, 1]) { ex.box(this.X(s * (HW + 0.05)), FY + H + 0.12, CZ, 0.2, 0.5, D + 0.3, WOOD_D); ex.box(CX, FY + H + 0.12, this.Z(s * (HD + 0.05)), W + 0.3, 0.5, 0.2, WOOD_D); }
    roomShell(r, ex, 0x9a4a4a, true, 2);
    ex.flush(r.ext, 'puppettheatre-shell', sharedDressMaterial(), 420, true);
    const signTex = canvasTex(720, 88, (g) => {
      g.fillStyle = '#20101c'; g.fillRect(0, 0, 720, 88);
      g.font = 'bold 42px Rajdhani, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.shadowColor = '#ffd98a'; g.shadowBlur = 16; g.fillStyle = '#ffe8c8'; g.fillText('TIDEWATER PUPPET THEATRE', 360, 46);
    });
    this.signMat = new THREE.MeshStandardMaterial({ map: signTex, emissiveMap: signTex, emissive: 0xffffff, emissiveIntensity: 1.2, roughness: 0.4 });
    const sign = new THREE.Mesh(new THREE.PlaneGeometry(13, 1.59), this.signMat);
    sign.position.set(CX, FY + H + 0.7, this.Z(-HD) - 0.12); sign.name = 'puppettheatre-sign';
    sign.rotation.y = Math.PI; r.ext.add(sign);
  }

  private person(female: boolean, x: number, z: number, yaw: number, kind: string, seated = false) {
    const m = new CharacterModel(female ? MODELS.woman : MODELS.man);
    m.applyLook(randomLook('casual', female, () => 0.2 + this.people.length * 0.17));
    m.object.position.set(x, FY + (seated ? 0.45 : 0), z); m.object.rotation.y = yaw; m.object.visible = false;
    this.room.group.add(m.object);
    m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
    this.people.push({ model: m, phase: this.people.length * 1.37, kind });
  }

  private buildPeople() {
    this.person(false, this.X(-7.5), STAGE_Y, Math.PI, 'puppeteer');
    this.person(true, this.X(8.4), this.Z(2.4), -Math.PI / 2, 'stagehand');
    this.person(false, this.officePos.x - 1.0, this.officePos.z - 1.0, Math.PI, 'boxoffice');
    const seatSpots: [number, number][] = [[-4.5, 0.4], [-2.5, 0.4], [-0.5, 0.4], [2.5, 0.4], [4.5, 0.4], [-3.5, 1.9], [-1.5, 1.9], [0.5, 1.9], [3.5, 1.9], [-4.5, 3.4], [-1.5, 3.4], [2.5, 3.4]];
    seatSpots.forEach(([u, v], i) => this.person(i % 2 === 1, this.X(u), this.Z(v), Math.PI, 'audience', true));
  }

  private tickRoom(t: number, dt: number) {
    const open = this.open();
    for (const p of this.people) {
      p.model.object.visible = open;
      if (!open) continue;
      p.model.update(dt);
      if (p.kind === 'audience') {
        // applause cycle: bob hands / lean forward every 20 s
        const clap = Math.sin(t * 0.314 + p.phase) > 0.72;
        p.model.object.position.y = FY + 0.45 + (clap ? Math.abs(Math.sin(t * 14 + p.phase)) * 0.06 : 0);
        p.model.object.rotation.y = Math.PI + Math.sin(t * 0.5 + p.phase) * 0.03;
      } else if (p.kind === 'puppeteer') {
        p.model.object.position.y = STAGE_Y + Math.abs(Math.sin(t * 2 + p.phase)) * 0.03;
        p.model.object.rotation.y = Math.PI + Math.sin(t * 0.4) * 0.15;
      }
    }
    // marionette sway (idle when no show, livelier during one)
    const amp = this.show ? 0.14 : 0.04;
    const dummy = new THREE.Object3D();
    for (let i = 0; i < 6; i++) {
      const s = this.puppetSpots[i];
      dummy.position.set(s.x + Math.sin(t * 1.6 + i * 1.1) * amp, STAGE_Y + 1.55, s.z);
      dummy.rotation.set(Math.sin(t * 1.3 + i) * amp * 0.7, 0, Math.cos(t * 1.1 + i * 1.7) * amp);
      dummy.scale.setScalar(1); dummy.updateMatrix();
      this.puppets.setMatrixAt(i, dummy.matrix);
    }
    this.puppets.instanceMatrix.needsUpdate = true;
    for (let i = 0; i < this.beams.length; i++) this.beams[i].rotation.z = Math.sin(t * 0.7 + i * 2.1) * 0.35;
    if (this.repair && this.repair.idx < 6) {
      const tgt = this.puppetSpots[this.repair.idx];
      this.marker.visible = true;
      this.marker.position.set(tgt.x, STAGE_Y + 2.2 + Math.sin(t * 3) * 0.08, tgt.z);
      this.marker.rotation.y = t * 1.5;
      this.markerMat.emissiveIntensity = 1.2 + Math.sin(t * 6) * 0.5;
    } else this.marker.visible = false;
  }

  private endRepair(ok: boolean) {
    this.panel.style.display = 'none'; this.repair = null;
    if (ok) {
      const pay = 150 + Math.floor(Math.random() * 151);
      this.game.bus.emit('cash', { amount: pay, reason: 'puppet repair shift' });
      this.game.bus.emit('toast', { big: 'SHIFT DONE', small: `All 6 marionettes fixed - ${pay} dollars` });
    } else {
      this.game.bus.emit('toast', { big: 'SHIFT FAILED', small: 'Time ran out - the puppets keep their strings' });
    }
  }
  private startRepair() {
    const want: number[] = [];
    for (let i = 0; i < 6; i++) want.push(Math.floor(Math.random() * 3));
    this.repair = { idx: 0, left: 300, hold: 0, want, pick: 0 };
    this.game.bus.emit('toast', { big: 'REPAIR SHIFT', small: '6 marionettes, A/D pick STRING/JOINT/PAINT, hold E 2 s, 5 minutes' });
  }
  private startShow() {
    if (this.game.player.cash < 10) { this.game.bus.emit('toast', { big: 'PUPPET THEATRE', small: 'A show ticket is 10 dollars' }); return; }
    this.game.bus.emit('cash', { amount: -10, reason: 'puppet show ticket' });
    this.show = { hits: 0, left: 90, sweep: 0, dir: 1 };
    this.game.bus.emit('toast', { big: 'SHOW TIME', small: 'Hit E in the green zone (42-58%) 3 times - 90 seconds' });
  }
  private endShow(ok: boolean) {
    this.panel.style.display = 'none'; this.show = null;
    if (ok) {
      const pay = 100 + Math.floor(Math.random() * 151);
      this.game.bus.emit('cash', { amount: pay, reason: 'puppet show' });
      this.game.bus.emit('toast', { big: 'BRAVO', small: `The audience applauds - ${pay} dollars` });
    } else {
      this.game.bus.emit('toast', { big: 'SHOW FIZZLED', small: 'The puppets needed three good hits' });
    }
  }

  update(dt: number) {
    const p = this.game.player.position;
    this.visible = this.room.group.visible;
    if (Math.hypot(p.x - CX, p.z - CZ) < 150) this.game.frameBlips.push({ x: CX, z: CZ, color: '#ffd98a' });
    this.signMat.emissiveIntensity = 1.1 + this.game.gfx.night * 0.6;
    const dim = !this.open();
    if (dim !== this.dimmed) { this.dimmed = dim; if (this.kitMat) this.kitMat.color.setScalar(dim ? 0.3 : 1); }
    if (this.show) {
      const s = this.show;
      s.left -= dt;
      s.sweep += s.dir * dt * 0.85;
      if (s.sweep > 1) { s.sweep = 1; s.dir = -1; }
      if (s.sweep < 0) { s.sweep = 0; s.dir = 1; }
      if (this.game.input.pressed('KeyE')) {
        if (s.sweep >= 0.42 && s.sweep <= 0.58) {
          s.hits++;
          this.game.bus.emit('toast', { big: `HIT ${s.hits}/3`, small: 'Beautiful timing - the crowd leans in' });
          if (s.hits >= 3) { this.endShow(true); this.hint.style.opacity = '0'; return; }
        } else {
          this.game.bus.emit('toast', { big: 'OFF BEAT', small: 'Press E when the sweep is in the green zone' });
        }
        s.sweep = 0; s.dir = 1;
      }
      this.pTitle.textContent = `SHOW ${s.hits}/3`;
      this.pBody.textContent = `GREEN ZONE 42-58% - ${Math.ceil(s.left)} s left - press E in the zone`;
      this.pFill.style.width = `${Math.round(s.sweep * 100)}%`;
      this.panel.style.display = 'block';
      if (s.left <= 0) { this.endShow(false); this.hint.style.opacity = '0'; }
      return;
    }
    if (this.repair) {
      const rp = this.repair;
      rp.left -= dt;
      if (rp.left <= 0) { this.endRepair(false); this.hint.style.opacity = '0'; return; }
      const tgt = this.puppetSpots[rp.idx];
      const near = this.dist(tgt.x, tgt.z) < 2.8;
      if (near) {
        if (this.game.input.pressed('KeyA')) rp.pick = (rp.pick + 2) % 3;
        if (this.game.input.pressed('KeyD')) rp.pick = (rp.pick + 1) % 3;
      }
      if (near && this.game.input.down('KeyE')) {
        rp.hold += dt;
        this.pTitle.textContent = `REPAIR ${rp.idx + 1}/6`;
        this.pBody.textContent = `Need ${FIXES[rp.want[rp.idx]]} - picking ${FIXES[rp.pick]} - HOLD E - ${Math.ceil(rp.left)} s left`;
        this.panel.style.display = 'block';
        this.pFill.style.width = `${Math.min(100, rp.hold / 2 * 100)}%`;
        if (rp.hold >= 2) {
          if (rp.pick !== rp.want[rp.idx]) {
            rp.hold = 0;
            this.game.bus.emit('toast', { big: 'WRONG FIX', small: `Needed ${FIXES[rp.want[rp.idx]]} - the puppet resets` });
          } else {
            rp.idx++; rp.hold = 0; rp.pick = 0;
            this.game.bus.emit('toast', { big: `MARIONETTE ${rp.idx} FIXED`, small: rp.idx >= 6 ? 'Last one - shift complete' : 'Next puppet marked in gold' });
            if (rp.idx >= 6) this.endRepair(true);
          }
        }
      } else {
        rp.hold = Math.max(0, rp.hold - dt * 2);
        this.panel.style.display = 'none';
        this.hint.textContent = `REPAIR ${rp.idx + 1}/6 - A/D: ${FIXES[rp.pick]} - ${Math.ceil(rp.left)} s left - follow the gold marker`;
        this.hint.style.opacity = '1';
      }
      return;
    }
    if (Math.hypot(p.x - CX, p.z - CZ) > 600 || this.game.player.vehicle) { this.hint.style.opacity = '0'; return; }
    if (!this.open()) {
      this.hint.textContent = 'TIDEWATER PUPPET THEATRE - CLOSED (14:00-23:00)';
      this.hint.style.opacity = Math.hypot(p.x - CX, p.z - CZ) < 60 ? '1' : '0';
      return;
    }
    const nearStage = this.dist(this.stagePos.x, this.stagePos.z) < 3.0;
    const nearBench = this.dist(this.benchPos.x, this.benchPos.z) < 2.6;
    const nearOffice = this.dist(this.officePos.x, this.officePos.z) < 2.6;
    if (nearStage) {
      if (this.game.input.pressed('KeyE')) this.startShow();
      this.hint.textContent = 'E - Put on a show (10 dollars, 3 hits in 90 s)';
      this.hint.style.opacity = '1';
    } else if (nearBench) {
      if (this.game.input.pressed('KeyE')) this.startRepair();
      this.hint.textContent = 'E - Start marionette repair shift (5 min, 6 puppets)';
      this.hint.style.opacity = '1';
    } else if (nearOffice) {
      if (this.game.input.pressed('KeyE')) {
        if (this.game.time < this.programmeUntil) {
          this.game.bus.emit('toast', { big: 'BOX OFFICE', small: 'Give the programme a moment' });
        } else if (this.game.player.cash < 5) {
          this.game.bus.emit('toast', { big: 'BOX OFFICE', small: 'A programme is 5 dollars' });
        } else {
          this.programmeUntil = this.game.time + 30;
          this.game.bus.emit('cash', { amount: -5, reason: 'puppet theatre programme' });
          this.game.player.health = Math.min((this.game.player as any).maxHealth ?? 100, this.game.player.health + 10);
          this.game.bus.emit('toast', { big: 'PROGRAMME', small: '5 dollars - +10 HP' });
        }
      }
      this.hint.textContent = 'E - Buy a programme (5 dollars, +10 HP)';
      this.hint.style.opacity = '1';
    } else {
      this.hint.style.opacity = '0';
    }
  }
}

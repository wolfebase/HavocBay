/**
 * S207 — The Tidewater Detective Agency: a 20 x 12 m walk-in office at
 * (280, -522), north door facing -z, on the Room / INTERIORS pattern
 * (id 'detective'). Cork caseboard, 2 desks with magnifier lamps, tailing
 * chalkboard, filing cabinet, kettle corner and a safe. Press E at a desk
 * to pick one of 3 cases, tail the suspect around the block for 90 s of
 * close-but-not-too-close watching, then photograph 3 evidence markers in
 * order for 200-450 dollars. Kettle tea: 5 dollars, +10 HP. Open 09:00-21:00.
 */
import * as THREE from 'three';
import type { Game, System } from '../core/Game';
import { Room, doorMaterial, pane, glowPanel } from './Interiors';
import { DressKit, sharedDressMaterial } from './DressKit';
import { roomShell } from './RoomShell';
import { canvasTex, mergeGeos } from './Materials';
import { mats } from '../render/Mats';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = 280, CZ = -522, W = 20, D = 12, FY = 0.18, H = 3.6, HW = W / 2, HD = D / 2;
const WOOD = 0x8a6238, WOOD2 = 0x5e4126, CREAM = 0xe8ddc4, CORK = 0xb08d55, DARK = 0x2a2622;
const GOLD = 0xd9a83a, TEAL = 0x2f7a8a, RED = 0xc0283a, STEEL = 0x8a9096;
const TAIL_NEED = 90, TEA_COST = 5, TEA_HEAL = 10;
const DESKS: [number, number][] = [[-5, -1], [5, -1]];
const KETTLE = { x: -8.5, z: 2.6 };
const ROUTE: [number, number][] = [[-155, -319], [-91, -319], [-91, -255], [-155, -255]];
const CLIENT_SPOTS: [number, number, number][] = [
  [-5, -2.8, Math.PI], [5, -2.8, Math.PI], [-8.6, 4.2, 0], [-6.6, 4.2, 0],
  [8.4, 3.4, -Math.PI / 2], [-8.4, 0.6, Math.PI / 2],
];
interface CaseDef { name: string; suspect: string; reward: number; evidence: [number, number][] }
const CASES: CaseDef[] = [
  { name: 'The Missing Tide Pearl', suspect: 'Marlowe the pearl runner', reward: 300, evidence: [[-164, -320], [-91, -319], [-155, -255]] },
  { name: 'The Stolen Shop Sign', suspect: 'Vex the sign painter', reward: 380, evidence: [[-82, -320], [-164, -255], [-91, -255]] },
  { name: 'The Beach Plot Feud', suspect: 'Ada the plot heir', reward: 450, evidence: [[-164, -287], [-82, -287], [-123, -320]] },
];

export class RoomDetective implements System {
  private room!: Room;
  private hint: HTMLDivElement; private panel: HTMLDivElement; private pTitle: HTMLDivElement;
  private pBody: HTMLDivElement; private pFill: HTMLDivElement; private menu: HTMLDivElement;
  private signMat!: THREE.MeshStandardMaterial; private kitMat: THREE.MeshStandardMaterial | null = null;
  private detectives: CharacterModel[] = [];
  private clients!: THREE.InstancedMesh;
  private suspect!: THREE.Mesh;
  private ring!: THREE.Mesh;
  private phase: 'idle' | 'menu' | 'tail' | 'evidence' = 'idle';
  private menuSel = 0; private caseIdx = 0; private tail = 0; private evidenceIdx = 0; private hold = 0;
  private seg = 0; private segD = 0; private teaReadyAt = 0; private blownCd = 0;
  private susX = ROUTE[0][0]; private susZ = ROUTE[0][1]; private susDir = Math.PI / 2; private susTurnT = 10;
  private visible = false; private dummy = new THREE.Object3D(); private col = new THREE.Color();
  private lastLabel = '';

  constructor(private game: Game) {
    (game as any).detective = this;
    const mk = (css: string) => { const d = document.createElement('div'); d.style.cssText = css; (document.getElementById('ui') ?? document.body).appendChild(d); return d; };
    this.hint = mk('position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffe9a8;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center');
    this.panel = mk('position:fixed;left:50%;bottom:132px;transform:translateX(-50%);width:460px;background:rgba(24,16,8,.92);border:1px solid #d9a83a;border-radius:10px;padding:12px 16px;color:#ffe9a8;font-family:Rajdhani,sans-serif;z-index:35;display:none;box-shadow:0 0 26px rgba(217,168,58,.3);pointer-events:none');
    this.pTitle = document.createElement('div'); this.pTitle.style.cssText = 'font-size:22px;font-weight:800;letter-spacing:2px;color:#ffd23f;text-align:center';
    this.pBody = document.createElement('div'); this.pBody.style.cssText = 'font-size:16px;text-align:center;margin-top:4px;min-height:22px';
    const bar = document.createElement('div'); bar.style.cssText = 'position:relative;height:12px;margin-top:10px;background:#2a1a12;border:1px solid #d9a83a;border-radius:6px;overflow:hidden';
    this.pFill = document.createElement('div'); this.pFill.style.cssText = 'height:100%;width:0%;background:linear-gradient(90deg,#2f7a8a,#ffd23f)';
    bar.append(this.pFill); this.panel.append(this.pTitle, this.pBody, bar);
    this.menu = mk('position:fixed;left:50%;top:22%;transform:translateX(-50%);width:480px;background:rgba(24,16,8,.96);border:1px solid #d9a83a;border-radius:12px;padding:16px 18px;color:#ffe9a8;font-family:Rajdhani,sans-serif;z-index:40;display:none;box-shadow:0 0 30px rgba(217,168,58,.45)');
    const mt = document.createElement('div'); mt.style.cssText = 'font-size:24px;font-weight:800;letter-spacing:3px;color:#ffd23f;text-align:center;margin-bottom:10px';
    mt.textContent = 'PICK A CASE'; this.menu.append(mt);
    CASES.forEach((c, i) => {
      const b = document.createElement('button');
      b.style.cssText = 'display:block;width:100%;margin:6px 0;padding:10px 12px;background:#3a2a14;color:#ffe9a8;border:1px solid #d9a83a;border-radius:8px;font-family:Rajdhani,sans-serif;font-size:17px;font-weight:700;cursor:pointer;text-align:left';
      b.textContent = `${i + 1}. ${c.name} — ${c.suspect} · reward ${c.reward} dollars`;
      b.onclick = () => this.selectCase(i);
      this.menu.append(b);
    });
    const note = document.createElement('div'); note.style.cssText = 'font-size:13px;text-align:center;opacity:.8;margin-top:8px';
    note.textContent = 'A/D to browse, E to take the highlighted case'; this.menu.append(note);
    this.build(); this.buildPeople();
  }

  debug() {
    return { active: this.open(), visible: this.visible, case: this.phase === 'idle' ? -1 : this.caseIdx,
      evidence: this.evidenceIdx, phase: this.phase, tail: Math.round(this.tail), suspect: [Math.round(this.susX), Math.round(this.susZ)], clients: CLIENT_SPOTS.length,
      tod: +this.game.gfx.timeOfDay.toFixed(2) };
  }
  private X(u: number) { return CX + u; } private Z(v: number) { return CZ + v; }
  private open() { const h = this.game.gfx.timeOfDay; return h >= 9 && h < 21; }
  private dist(x: number, z: number) { const p = this.game.player.position; return Math.hypot(p.x - x, p.z - z); }
  private toast(big: string, small = '') { this.game.bus.emit('toast', { big, small }); }
  private pay(n: number, reason: string) { this.game.bus.emit('cash', { amount: n, reason }); }

  private build() {
    const root = new THREE.Group(); root.name = 'detective-root'; this.game.gfx.scene.add(root);
    const r = new Room('Detective', this.game.world, root, 0xffe2b8); this.room = r; const k = r.kit;
    for (let i = 0; i < 20; i++) for (let j = 0; j < 12; j++)
      k.box(this.X(-HW + 0.5 + i), FY, this.Z(-HD + 0.5 + j), 1, 0.02, 1, (i + j) % 2 ? 0x6e5130 : 0x7d5f38, 0, 0, 4);
    k.box(CX, FY + 0.02, CZ, 6, 0.02, 3, 0x5e2f22, 0, 0, 4); // centre rug
    // south + side walls, north wall with door gap and two windows
    k.box(this.X(-7.6), FY, this.Z(-HD), 4.4, H, 0.15, 0x4a4038); k.box(this.X(7.6), FY, this.Z(-HD), 4.4, H, 0.15, 0x4a4038);
    k.box(CX, FY + 2.6, this.Z(-HD), 2.4, H - 2.6, 0.15, 0x4a4038);
    k.box(CX, FY, this.Z(HD), W, H, 0.15, 0x54483c);
    r.solid(this.X(-7.6), FY, this.Z(-HD), 2.2, H / 2, 0.08); r.solid(this.X(7.6), FY, this.Z(-HD), 2.2, H / 2, 0.08);
    r.solid(CX, FY + 2.6, this.Z(-HD), 1.2, (H - 2.6) / 2, 0.08); r.solid(CX, FY, this.Z(HD), HW, H / 2, 0.08);
    for (const s of [-1, 1]) {
      k.box(this.X(s * HW), FY, CZ, 0.15, H, D, 0x54483c); r.solid(this.X(s * HW), FY, CZ, 0.08, H / 2, HD);
      k.box(this.X(s * 4.6), FY, this.Z(-HD), 2.4, 1.1, 0.15, 0x4a4038);
      k.box(this.X(s * 4.6), FY + 2.5, this.Z(-HD), 2.4, H - 2.5, 0.15, 0x4a4038);
      pane(r.ext, this.X(s * 4.6), FY + 1.1, this.Z(-HD), 2.4, 1.4, 0.03, 'detective-glass');
      r.window(this.X(s * 4.6), FY + 1.8, this.Z(-HD), 0, -1, 1.2);
      r.impostor(glowPanel(this.X(s * 4.6), FY + 1.1, this.Z(-HD - 0.25), 2.4, 1.4, 0.02, 0xffd9a0, 'detective-impostor'));
    }
    r.ceiling(-HW, -HD, HW, HD, FY + H, 0xe8e0d0);
    for (const u of [-8, -3, 3, 8]) r.panel(this.X(u), FY + H, CZ - 2, 1.4, 0.7, 4.2);
    // caseboard on the west wall: cork, pinned photos, string lines
    k.box(this.X(-HW) + 0.12, FY + 1.7, CZ, 0.06, 1.8, 5.5, CORK); r.solid(this.X(-HW) + 0.12, FY + 1.7, CZ, 0.03, 0.9, 2.75);
    const photoCols = [0x8a9096, 0x5a7a9a, 0xc0283a, 0x2f7a4a, 0xd9a83a, 0x9a5a8a];
    for (let i = 0; i < 6; i++) k.boxC(this.X(-HW) + 0.18, FY + 1.3 + (i % 2) * 0.9, CZ - 2.2 + i * 0.85, 0.03, 0.55, 0.7, photoCols[i], 0, 0, 0, 0.6, 63);
    for (let i = 0; i < 4; i++) k.boxC(this.X(-HW) + 0.2, FY + 2.1, CZ - 1.7 + i * 1.15, 0.02, 0.03, 0.8, RED, 0, 0, 0, 0.8, 63);
    r.look(this.X(-8.6), FY, CZ, Math.PI / 2);
    // 2 desks: tops, typewriters, papers, magnifier lamps, chairs
    for (const [u, v] of DESKS) {
      k.box(this.X(u), FY, this.Z(v), 3.2, 0.9, 1.2, WOOD); r.solid(this.X(u), FY, this.Z(v), 1.6, 0.45, 0.6);
      k.box(this.X(u), FY + 0.9, this.Z(v), 3.3, 0.05, 1.3, WOOD2, 0, 1.0);
      k.box(this.X(u - 0.7), FY + 0.95, this.Z(v), 0.55, 0.35, 0.4, DARK); // typewriter
      for (let i = 0; i < 3; i++) k.box(this.X(u + 0.5 + i * 0.3), FY + 0.96, this.Z(v - 0.2), 0.28, 0.02, 0.36, 0xe8e0c8);
      k.box(this.X(u + 1.1), FY + 0.95, this.Z(v - 0.35), 0.08, 0.5, 0.08, STEEL);
      k.lump(this.X(u + 1.1), FY + 1.5, this.Z(v - 0.35), 0.22, 0.12, 0.22, 0xffd23f, 0, 2.2);
      r.lamp(this.X(u + 1.1), FY + 1.5, this.Z(v - 0.35), 3.2);
      k.box(this.X(u), FY, this.Z(v + 1.5), 0.9, 0.45, 0.9, WOOD2); // chair
      k.box(this.X(u), FY + 0.45, this.Z(v + 1.95), 0.9, 0.8, 0.1, WOOD2);
    }
    // tailing chalkboard on the east wall
    k.box(this.X(HW) - 0.12, FY + 1.8, CZ, 0.06, 1.7, 5.2, 0x22302a); r.solid(this.X(HW) - 0.12, FY + 1.8, CZ, 0.03, 0.85, 2.6);
    for (let i = 0; i < 5; i++) k.boxC(this.X(HW) - 0.18, FY + 1.4 + (i % 2) * 0.7, CZ - 2 + i * 0.9, 0.03, 0.12, 0.9, 0xe8f4ee, 0, 0, 0, 0.5, 63);
    r.look(this.X(8.6), FY, CZ, -Math.PI / 2);
    // filing cabinet + safe on the south wall
    k.box(this.X(-8), FY, this.Z(HD - 0.6), 1.6, 1.5, 0.8, STEEL); r.solid(this.X(-8), FY, this.Z(HD - 0.6), 0.8, 0.75, 0.4);
    for (let i = 0; i < 3; i++) k.boxC(this.X(-8), FY + 0.35 + i * 0.45, this.Z(HD - 0.19), 1.3, 0.06, 0.03, DARK);
    k.box(this.X(8.2), FY, this.Z(HD - 0.7), 1.8, 1.7, 1.0, 0x3a3f44); r.solid(this.X(8.2), FY, this.Z(HD - 0.7), 0.9, 0.85, 0.5);
    k.prism(this.X(8.2), FY + 1.25, this.Z(HD - 0.18), 0.16, 0.16, GOLD, 8, 1.2);
    // kettle corner (south-west) + waiting chairs + plant
    k.box(this.X(-8.5), FY, this.Z(3.8), 2.4, 0.9, 1.1, WOOD); r.solid(this.X(-8.5), FY, this.Z(3.8), 1.2, 0.45, 0.55);
    k.lump(this.X(-8.5), FY + 1.0, this.Z(3.8), 0.18, 0.2, 0.18, STEEL, 0, 0.6);
    for (let i = 0; i < 3; i++) k.lump(this.X(-9.1 + i * 0.55), FY + 0.95, this.Z(3.8), 0.09, 0.07, 0.09, [RED, TEAL, GOLD][i]);
    k.prism(this.X(9.2), FY, this.Z(-4.6), 0.16, 0.6, WOOD2, 6);
    k.lump(this.X(9.2), FY + 0.7, this.Z(-4.6), 0.4, 0.5, 0.4, 0x2f7a3a, 0, 0.1);
    for (const u of [-3, 3]) { k.box(this.X(u), FY, this.Z(HD - 1.2), 0.9, 0.45, 0.9, 0x4a5a6a); k.box(this.X(u), FY + 0.45, this.Z(HD - 1.65), 0.9, 0.8, 0.1, 0x4a5a6a); }
    r.seat(this.X(-3), FY, this.Z(HD - 1.2), Math.PI); r.seat(this.X(3), FY, this.Z(HD - 1.2), Math.PI);
    r.door('swing', CX, FY, this.Z(-HD), 0, -1, 2.2, 2.5, doorMaterial(), GOLD);
    r.tick = (t, dt) => this.tickRoom(t, dt);
    r.finish(new THREE.Vector3(CX - HW, FY, CZ - HD), new THREE.Vector3(CX + HW, FY + H, CZ + HD),
      { x: DESKS[0][0] + CX, y: FY, z: DESKS[0][1] + CZ + 1.6, yaw: Math.PI }, { x: CX, z: this.Z(-HD), nx: 0, nz: -1, dist: 32 });
    this.room.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh && !this.kitMat && m.name.startsWith('interior-Detective')) this.kitMat = m.material as THREE.MeshStandardMaterial; });
    const ex = new DressKit(256);
    ex.box(CX, FY + H, CZ, W + 0.3, 0.12, D + 0.3, 0x2a2521);
    for (const s of [-1, 1]) { ex.box(this.X(s * (HW + 0.05)), FY + H + 0.12, CZ, 0.2, 0.5, D + 0.3, GOLD); ex.box(CX, FY + H + 0.12, this.Z(s * (HD + 0.05)), W + 0.3, 0.5, 0.2, GOLD); }
    roomShell(r, ex, 0x5a4a40, true, 4);
    ex.flush(r.ext, 'detective-shell', sharedDressMaterial(), 420, true);
    const signTex = canvasTex(896, 96, (g) => {
      g.fillStyle = '#120e06'; g.fillRect(0, 0, 896, 96);
      g.font = 'bold 52px Rajdhani, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.shadowColor = '#ffd23f'; g.shadowBlur = 18; g.fillStyle = '#ffe9a8'; g.fillText('TIDEWATER DETECTIVE AGENCY', 448, 50);
    });
    this.signMat = new THREE.MeshStandardMaterial({ map: signTex, emissiveMap: signTex, emissive: 0xffffff, emissiveIntensity: 1.3, roughness: 0.4 });
    const sign = new THREE.Mesh(new THREE.PlaneGeometry(12, 1.28), this.signMat);
    sign.position.set(CX, FY + H + 0.7, this.Z(-HD) - 0.14); sign.rotation.y = Math.PI; sign.name = 'detective-sign'; r.ext.add(sign);
    r.impostor(glowPanel(CX, FY + 1.4, this.Z(-HD) - 0.1, 6, 2.6, 0.1, 0xffd9a0, 'detective-impostor'));
    // suspect figure + evidence ring live in the world, not the portal room
    const figGeo = mergeGeos([new THREE.CylinderGeometry(0.24, 0.3, 0.85, 6).translate(0, 0.95, 0), new THREE.SphereGeometry(0.18, 7, 6).translate(0, 1.55, 0)]);
    this.suspect = new THREE.Mesh(figGeo, mats.std({ color: 0x7a2a3a, roughness: 0.8 }));
    this.suspect.name = 'detective-suspect'; this.suspect.visible = false; this.game.gfx.scene.add(this.suspect);
    this.ring = new THREE.Mesh(new THREE.TorusGeometry(1.2, 0.09, 6, 22), mats.std({ color: 0xffd23f, emissive: 0xffc040, emissiveIntensity: 2.2, roughness: 0.4 }));
    this.ring.rotation.x = Math.PI / 2; this.ring.name = 'detective-evidence'; this.ring.visible = false; this.game.gfx.scene.add(this.ring);
  }

  private buildPeople() {
    const mkDet = (i: number) => {
      const m = new CharacterModel(i ? MODELS.woman : MODELS.man);
      m.applyLook(randomLook('business', i === 1, () => 0.23 + i * 0.37));
      m.object.position.set(this.X(DESKS[i][0]), FY, this.Z(DESKS[i][1] - 0.4));
      m.object.rotation.y = Math.PI; m.object.visible = false; this.room.group.add(m.object);
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {}); this.detectives.push(m);
    };
    mkDet(0); mkDet(1);
    const figGeo = mergeGeos([new THREE.CylinderGeometry(0.24, 0.3, 0.85, 6).translate(0, 0.95, 0), new THREE.SphereGeometry(0.18, 7, 6).translate(0, 1.55, 0)]);
    this.clients = new THREE.InstancedMesh(figGeo, mats.std({ roughness: 0.8 }), CLIENT_SPOTS.length);
    this.clients.name = 'detective-clients';
    CLIENT_SPOTS.forEach((_, i) => this.clients.setColorAt(i, this.col.setHex([0x5a6a8a, 0x8a5a3a, 0x3a6a5a, 0x8a3a5a, 0x6a6a3a, 0x3a5a7a][i])));
    if (this.clients.instanceColor) this.clients.instanceColor.needsUpdate = true;
    this.room.group.add(this.clients);
  }

  private tickRoom(t: number, dt: number) {
    const open = this.open();
    for (const d of this.detectives) { d.object.visible = open; if (open) { d.update(dt); d.object.rotation.y = Math.PI + Math.sin(t * 0.4 + d.object.position.x) * 0.1; } }
    this.clients.visible = open;
    if (!open) return;
    CLIENT_SPOTS.forEach(([u, v, yaw], i) => {
      const seated = i < 2 || i === 2 || i === 3;
      this.dummy.position.set(this.X(u), FY + (seated ? 0.45 : 0) + Math.sin(t * 0.8 + i * 1.7) * 0.03, this.Z(v));
      this.dummy.rotation.set(0, yaw + Math.sin(t * 0.35 + i * 2.1) * 0.15, 0); this.dummy.scale.setScalar(1);
      this.dummy.updateMatrix(); this.clients.setMatrixAt(i, this.dummy.matrix);
    });
    this.clients.instanceMatrix.needsUpdate = true;
  }

  private moveSuspect(dt: number) {
    const p = this.game.player.position;
    this.susTurnT -= dt;
    if (this.susTurnT <= 0) { this.susTurnT = 8 + Math.random() * 4; this.susDir = Math.random() * Math.PI * 2; }
    const dx = this.susX - p.x, dz = this.susZ - p.z;
    const dist = Math.hypot(dx, dz);
    if (dist < 6) {
      const want = Math.atan2(dx, dz);
      const off = Math.atan2(Math.sin(want - this.susDir), Math.cos(want - this.susDir));
      this.susDir += off * Math.min(1, dt * 3.5);
    }
    if (this.susX < -180 || this.susX > -80 || this.susZ < -340 || this.susZ > -230) {
      const want = Math.atan2(-123 - this.susX, -285 - this.susZ);
      const off = Math.atan2(Math.sin(want - this.susDir), Math.cos(want - this.susDir));
      this.susDir += off * Math.min(1, dt * 3);
    }
    const speed = dist < 6 ? 3.6 : 2.4;
    this.susX += Math.sin(this.susDir) * speed * dt;
    this.susZ += Math.cos(this.susDir) * speed * dt;
    this.susX = Math.max(-185, Math.min(-75, this.susX));
    this.susZ = Math.max(-345, Math.min(-225, this.susZ));
    this.suspect.position.set(this.susX, FY, this.susZ);
    this.suspect.rotation.y = this.susDir;
  }

  private openMenu() { this.phase = 'menu'; this.menuSel = 0; this.menu.style.display = 'block'; this.panel.style.display = 'none'; }
  private closeMenu() { this.menu.style.display = 'none'; if (this.phase === 'menu') this.phase = 'idle'; }
  private selectCase(i: number) {
    this.closeMenu();
    this.caseIdx = i; this.tail = 0; this.evidenceIdx = 0; this.hold = 0; this.seg = 0; this.segD = 0;
    this.susX = ROUTE[0][0]; this.susZ = ROUTE[0][1]; this.susDir = Math.PI / 2; this.susTurnT = 8 + Math.random() * 4; this.blownCd = 0;
    this.suspect.position.set(this.susX, FY, this.susZ);
    this.phase = 'tail'; this.suspect.visible = true; this.ring.visible = false;
    this.pTitle.textContent = CASES[i].name.toUpperCase();
    this.panel.style.display = 'block';
    this.toast('CASE TAKEN', `${CASES[i].suspect} is on the block - stay 3-12 m behind`);
  }

  private showProgress(label: string, frac: number) {
    if (label !== this.lastLabel) { this.pBody.textContent = label; this.lastLabel = label; }
    this.pFill.style.width = `${Math.round(THREE.MathUtils.clamp(frac, 0, 1) * 100)}%`;
  }

  update(dt: number) {
    const p = this.game.player.position;
    this.visible = this.room.group.visible;
    this.blownCd = Math.max(0, this.blownCd - dt);
    if (Math.hypot(p.x - CX, p.z - CZ) < 150) this.game.frameBlips.push({ x: CX, z: CZ, color: '#ffd23f' });
    this.signMat.emissiveIntensity = 1.1 + this.game.gfx.night * 0.5;
    const dim = !this.open();
    if (dim !== (this as any)._dim) { (this as any)._dim = dim; if (this.kitMat) this.kitMat.color.setScalar(dim ? 0.32 : 1); }
    if (this.phase === 'menu') {
      if (this.game.input.pressed('KeyA')) this.menuSel = (this.menuSel + 2) % CASES.length;
      if (this.game.input.pressed('KeyD')) this.menuSel = (this.menuSel + 1) % CASES.length;
      if (this.game.input.pressed('KeyE')) this.selectCase(this.menuSel);
      this.hint.style.opacity = '0'; return;
    }
    if (this.phase === 'tail' || this.phase === 'evidence') {
      const near = Math.hypot(p.x - CX, p.z - CZ) < 600;
      if (near) this.moveSuspect(dt);
      this.game.frameBlips.push({ x: this.suspect.position.x, z: this.suspect.position.z, color: '#ff5a5a' });
      if (this.phase === 'tail') {
        const d = Math.hypot(p.x - this.suspect.position.x, p.z - this.suspect.position.z);
        if (d < 3) {
          if (this.blownCd <= 0) { this.tail = 0; this.blownCd = 3; this.toast('TAIL BLOWN', 'Too close - the suspect saw you, starting over'); }
        } else if (d <= 12) this.tail += dt;
        this.showProgress(`TAIL ${CASES[this.caseIdx].suspect} - ${Math.round(this.tail)}s / ${TAIL_NEED}s - ${d.toFixed(1)} m (stay 3-12 m)`, this.tail / TAIL_NEED);
        this.hint.textContent = d < 3 ? 'TOO CLOSE - BACK OFF!' : d > 12 ? 'TOO FAR - CLOSE IN' : 'TAIL CLEAN - KEEP IT UP';
        this.hint.style.opacity = '1';
        if (this.tail >= TAIL_NEED) {
          this.phase = 'evidence'; this.evidenceIdx = 0; this.hold = 0;
          const [ex, ez] = CASES[this.caseIdx].evidence[0];
          this.ring.position.set(ex, 0.3, ez); this.ring.visible = true;
          this.toast('TAIL COMPLETE', 'Now photograph the evidence, in order');
        }
      } else {
        const [ex, ez] = CASES[this.caseIdx].evidence[this.evidenceIdx];
        this.ring.position.set(ex, 0.3 + Math.sin(this.game.time * 3) * 0.08, ez);
        this.ring.scale.setScalar(1 + Math.sin(this.game.time * 3) * 0.08);
        const d = Math.hypot(p.x - ex, p.z - ez);
        this.game.frameBlips.push({ x: ex, z: ez, color: '#ffd23f' });
        if (d < 2.5 && this.game.input.down('KeyE')) this.hold += dt; else this.hold = 0;
        this.showProgress(`EVIDENCE ${this.evidenceIdx + 1}/3 - hold E at the ring (${Math.round(this.hold * 100)}%)`, (this.evidenceIdx + this.hold / 2) / 3);
        this.hint.textContent = d < 2.5 ? 'HOLD E - PHOTOGRAPHING...' : `EVIDENCE ${this.evidenceIdx + 1}/3 - GO TO THE RING (${d.toFixed(0)} m)`;
        this.hint.style.opacity = '1';
        if (this.hold >= 2) {
          this.hold = 0; this.evidenceIdx++;
          if (this.evidenceIdx >= 3) {
            this.phase = 'idle'; this.suspect.visible = false; this.ring.visible = false; this.panel.style.display = 'none';
            const reward = CASES[this.caseIdx].reward;
            this.pay(reward, CASES[this.caseIdx].name);
            this.toast('CASE CLOSED', `${CASES[this.caseIdx].name}: +${reward} dollars`);
          } else {
            const [nx, nz] = CASES[this.caseIdx].evidence[this.evidenceIdx];
            this.ring.position.set(nx, 0.3, nz);
            this.toast(`EVIDENCE ${this.evidenceIdx}/3`, 'Next marker');
          }
        }
      }
      return;
    }
    if (Math.hypot(p.x - CX, p.z - CZ) > 600 || this.game.player.vehicle) { this.hint.style.opacity = '0'; return; }
    if (!this.open()) {
      this.hint.textContent = 'TIDEWATER DETECTIVE AGENCY - CLOSED (09:00-21:00)';
      this.hint.style.opacity = Math.hypot(p.x - CX, p.z - CZ) < 60 ? '1' : '0'; return;
    }
    const nearDesk = DESKS.some(([u, v]) => this.dist(this.X(u), this.Z(v + 1.8)) < 2.8);
    const nearKettle = this.dist(this.X(KETTLE.x), this.Z(3.8)) < 2.4;
    this.hint.textContent = nearDesk ? 'E - Pick a case' : nearKettle ? `E - Tea (${TEA_COST} dollars, +${TEA_HEAL} HP)` : '';
    this.hint.style.opacity = this.hint.textContent ? '1' : '0';
    if (!this.game.input.pressed('KeyE')) return;
    if (nearDesk) this.openMenu();
    else if (nearKettle) {
      if (this.game.time < this.teaReadyAt) this.toast('KETTLE', 'One cup every 30 seconds');
      else if (this.game.player.cash < TEA_COST) this.toast('KETTLE', `A cup of tea is ${TEA_COST} dollars`);
      else { this.pay(-TEA_COST, 'detective tea'); this.game.player.health = Math.min(100, this.game.player.health + TEA_HEAL); this.teaReadyAt = this.game.time + 30; this.toast('TEA UP', `+${TEA_HEAL} HP - steady hands`); }
    }
  }
}

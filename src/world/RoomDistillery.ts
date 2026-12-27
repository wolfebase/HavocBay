/**
 * S3642 — The Fortuna Rum Distillery: a 20 x 12 m walk-in distillery on the
 * Isla Fortuna apron (id 'distillery'). Stone front, copper still visible
 * through the door arch, barrel-rack porch and a DISTILLERY sign.
 * The fun is: the still is the batch — a batch only proofs fast while its
 * copper still steams, so you proof on the steam, not on the pick.
 * Proofing shift: A/D pick copper / charcoal / sugar, hold 2 s on a steaming
 * still (10 s on a cold one), 6 batches pays PAY.job. Bottling line
 * (8 bottles, hold 2 s each) and the tasting bar keep their pay.
 * Open 09:00-23:00.
 */
import * as THREE from 'three';
import type { Game, System } from '../core/Game';
import { Room, doorMaterial, pane, glowPanel } from './Interiors';
import { DressKit, sharedDressMaterial } from './DressKit';
import { roomShell } from './RoomShell';
import { canvasTex } from './Materials';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { mats } from '../render/Mats';
import { props } from '../render/PropKit';
import { PAY } from '../systems/Bank';

const W = 20, D = 12, H = 3.9;
const COPPER = 0xb06a2e, COPPER2 = 0xd98a3e, WOOD = 0x7d5432, DARKWOOD = 0x4e3820;
const STONE = 0x8a8074, CREAM = 0xe8ddc4, TEAL = 0x2a6a6a, AMBER = 0xffb84d, GREEN = 0x3f9a4d;
const CHOICES = ['copper', 'charcoal', 'sugar'] as const;
const PROOF_TIME = 90, PROOF_GOAL = 6, BOTTLE_TIME = 300, BOTTLE_GOAL = 8, HOLD = 2, HOLD_COLD = 10;
const STEAM_PERIOD = 11, STEAM_ON = 7.5; // each still steams 7.5 s of every 11 s, staggered by 3.7 s

interface Person { model: CharacterModel; phase: number; role: 'distiller' | 'worker' | 'bar'; baseY: number; }
const _steamM = new THREE.Matrix4(), _steamC = new THREE.Color();

export class RoomDistillery implements System {
  static anchor = { x: -508, z: 1860, r: 55 };
  private room!: Room;
  private root!: THREE.Group;
  private hint: HTMLDivElement;
  private panel: HTMLDivElement;
  private pTitle: HTMLDivElement;
  private pBody: HTMLDivElement;
  private pFill: HTMLDivElement;
  private pMark: HTMLDivElement;
  private kitMat: THREE.MeshStandardMaterial | null = null;
  private steamMat: THREE.MeshStandardMaterial | null = null;
  private steamGeo: THREE.SphereGeometry | null = null;
  private steamMesh: THREE.InstancedMesh | null = null;
  private steamT = 0;
  private steaming: boolean[] = [true, false, false];
  private disposed = false;
  private people: Person[] = [];
  private stills: { x: number; z: number }[] = [];
  private linePos = { x: 0, z: 0 };
  private barPos = { x: 0, z: 0 };
  private cx = -508; private cz = 1860; private fy = 4;
  private visible = false; private dimmed = false;
  private shift: 'none' | 'proof' | 'bottle' = 'none';
  private shiftT = 0; private done = 0; private hold = 0; private choice = 0;
  private target = 0; private lastBody = '';
  private rumCdUntil = -1;
  private proofing = false;
  private nearStill = -1;
  private holdNeed = HOLD;
  private lastComplete = -10;

  constructor(private game: Game) {
    (game as any).distillery = this;
    const mk = (id: string, css: string) => { const d = document.createElement('div'); d.id = id; d.style.cssText = css; (document.getElementById('ui') ?? document.body).appendChild(d); return d; };
    this.hint = mk('distillery-hint', 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffd9a0;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center');
    this.panel = mk('distillery-panel', 'position:fixed;left:50%;bottom:132px;transform:translateX(-50%);width:460px;background:rgba(24,14,4,.93);border:1px solid #ffb84d;border-radius:10px;padding:12px 16px;color:#fff2d0;font-family:Rajdhani,sans-serif;z-index:35;display:none;box-shadow:0 0 26px rgba(255,184,77,.3)');
    this.pTitle = mk('', 'font-size:22px;font-weight:800;letter-spacing:2px;color:#ffcf7a;text-align:center'); this.panel.appendChild(this.pTitle);
    this.pBody = mk('', 'font-size:16px;text-align:center;margin-top:4px;min-height:22px'); this.panel.appendChild(this.pBody);
    const bar = document.createElement('div'); bar.style.cssText = 'position:relative;height:14px;margin-top:10px;background:#2a2010;border:1px solid #ffb84d;border-radius:7px;overflow:hidden';
    this.pFill = document.createElement('div'); this.pFill.style.cssText = 'height:100%;width:0%;background:linear-gradient(90deg,#b06a2e,#ffb84d)';
    this.pMark = document.createElement('div'); this.pMark.style.cssText = 'position:absolute;top:-2px;bottom:-2px;width:4px;background:#fff;box-shadow:0 0 8px #fff'; bar.append(this.pFill, this.pMark); this.panel.appendChild(bar);
    this.pickSpot();
    this.build(); this.buildPeople();
  }

  private pickSpot() {
    try {
      const y0 = this.game.city.heightAt(-508, 1860), yD = this.game.city.heightAt(-508, 1852);
      if (Number.isFinite(y0) && Number.isFinite(yD) && Math.abs(y0 - yD) <= 2) { this.cx = -508; this.fy = y0; }
      else { this.cx = -467; this.fy = this.game.city.heightAt(-467, 1860); }
      if (!Number.isFinite(this.fy)) this.fy = 4;
    } catch { this.fy = 4; }
  }
  private X(u: number) { return this.cx + u; }
  private Z(v: number) { return this.cz + v; }
  private open() { const h = this.game.gfx.timeOfDay; return h >= 9 && h < 23; }
  private dist(x: number, z: number) { const p = this.game.player.position; return Math.hypot(p.x - x, p.z - z); }
  private toast(big: string, small: string) { this.game.bus.emit('toast', { big, small }); }
  private pay(n: number, reason: string) { this.game.bus.emit('cash', { amount: n, reason }); }

  debug() {
    return { active: this.open(), visible: this.visible, x: this.cx, z: this.cz, y: +this.fy.toFixed(2),
      workers: this.people.length, proofing: this.proofing, shift: this.shift, done: this.done,
      stills: this.stills.length, steaming: [...this.steaming], nearStill: this.nearStill,
      tod: +this.game.gfx.timeOfDay.toFixed(2) };
  }
  busy() { return this.shift !== 'none'; }

  private updateSteam(dt: number) {
    this.steamT += dt;
    for (let i = 0; i < 3; i++) this.steaming[i] = ((this.steamT + i * 3.7) % STEAM_PERIOD) < STEAM_ON;
    const mesh = this.steamMesh; if (!mesh) return;
    const cam = this.game.gfx.camera.position;
    if (Math.hypot(cam.x - this.cx, cam.z - this.cz) > 600) return;
    const _m = _steamM, _c = _steamC;
    if (this.steamMat) this.steamMat.emissiveIntensity = 1 + Math.sin(this.steamT * 5) * 0.35 + (this.steaming[this.nearStill] ? 0.4 : 0);
    for (let i = 0; i < 3; i++) {
      const s = this.stills[i]; if (!s) continue;
      _m.makeScale(0.16 + Math.sin(this.steamT * 6 + i * 2) * 0.04, 0.16, 0.16);
      _m.setPosition(s.x, this.fy + 2.95, s.z); mesh.setMatrixAt(i, _m);
      mesh.setColorAt(i, _c.setHex(this.steaming[i] ? 0xffc86a : 0x554433));
      for (let k = 0; k < 4; k++) {
        const idx = 3 + i * 4 + k, cy = ((this.steamT * 0.55 + k * 0.27 + i * 0.13) % 1 + 1) % 1;
        if (!this.steaming[i]) { _m.makeScale(0.001, 0.001, 0.001); _m.setPosition(s.x, this.fy + 2.9, s.z); }
        else { const sc = 0.22 + cy * 0.5; _m.makeScale(sc, sc * 1.15, sc); _m.setPosition(s.x + Math.sin(this.steamT * 1.7 + k * 1.3 + i) * 0.22 * cy, this.fy + 3.0 + cy * 2.1, s.z); }
        mesh.setMatrixAt(idx, _m); mesh.setColorAt(idx, _c.setHex(0xfff2d0));
      }
    }
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
  }

  private build() {
    const root = new THREE.Group(); root.name = 'distillery-root'; this.game.gfx.scene.add(root); this.root = root;
    const r = new Room('Distillery', this.game.world, root, 0xffd9a0);
    this.room = r; const k = r.kit; const HW = W / 2, HD = D / 2, FY = this.fy;
    for (let i = 0; i < 20; i++) for (let j = 0; j < 12; j++)
      k.box(this.X(-HW + 0.5 + i), FY, this.Z(-HD + 0.5 + j), 1, 0.02, 1, (i + j) % 2 ? STONE : 0x7a7264, 0, 0, 3);
    // stone north front with a door arch at u=0 — the middle still sits just behind it
    for (const s of [-1, 1]) { k.box(this.X(s * 5.5), FY, this.Z(-HD), 4, H, 0.15, STONE); k.box(this.X(s * 1.35), FY, this.Z(-HD - 0.06), 0.7, H, 0.24, 0x6f6658); r.solid(this.X(s * 5.5), FY, this.Z(-HD), 2, H / 2, 0.08); }
    k.box(this.X(0), FY + 2.7, this.Z(-HD), 2.2, H - 2.7, 0.15, STONE); k.box(this.X(0), FY + 2.62, this.Z(-HD - 0.06), 2.9, 0.3, 0.26, COPPER); r.solid(this.X(0), FY + 2.7, this.Z(-HD), 1.1, (H - 2.7) / 2, 0.08);
    for (const s of [-1, 1]) { k.box(this.X(s * HW), FY, this.cz, 0.15, H, D, DARKWOOD); r.solid(this.X(s * HW), FY, this.cz, 0.08, H / 2, HD); }
    k.box(this.cx, FY, this.Z(HD), W, H, 0.15, 0x6a5a3e); r.solid(this.cx, FY, this.Z(HD), HW, H / 2, 0.08);
    r.ceiling(this.X(-HW), this.Z(-HD), this.X(HW), this.Z(HD), FY + H, 0xd8cdb2, true);
    for (const u of [-7, -3, 1, 5, 8]) r.pendant(this.X(u), FY + H, this.Z(-2), 0.5, 0x3a2410, 3.8);
    for (const u of [-5, 3]) r.panel(this.X(u), FY + H, this.Z(3.4), 1.6, 0.7, 4.4);
    // ---- 3 copper stills (one InstancedMesh of fat cylinders + kit swan necks) ----
    const stillGeo = new THREE.CylinderGeometry(0.85, 0.95, 2.2, 12);
    const stillMat = mats.std({ color: COPPER, metalness: 0.85, roughness: 0.32 });
    const stills = new THREE.InstancedMesh(stillGeo, stillMat, 3);
    const dummy = new THREE.Object3D();
    for (let i = 0; i < 3; i++) {
      const x = this.X(-7 + i * 3.4), z = this.Z(-3.6);
      this.stills.push({ x, z });
      dummy.position.set(x, FY + 1.1, z); dummy.rotation.set(0, 0, 0); dummy.scale.set(1, 1, 1); dummy.updateMatrix();
      stills.setMatrixAt(i, dummy.matrix);
      k.prism(x, FY + 2.35, z, 0.45, 0.9, COPPER2, 8);
      k.box(x + 0.9, FY + 2.3, z, 0.12, 1.1, 0.12, COPPER2);
      k.box(x + 0.9, FY + 2.85, z, 0.7, 0.1, 0.12, COPPER2);
      k.box(x, FY + 0.15, z, 1.9, 0.3, 1.9, STONE);
      r.solid(x, FY, z, 0.95, 1.1, 0.95); r.look(x, FY, z + 1.6, 0);
    }
    stills.name = 'distillery-stills'; stills.instanceMatrix.needsUpdate = true; r.group.add(stills);
    // steam + proofing lamps: ONE InstancedMesh, ONE unique emissive material (3 lamps + 3x4 puffs)
    this.steamMat = mats.unique({ color: 0xffe6b0, emissive: 0xffb84d, emissiveIntensity: 1.2, roughness: 0.4, transparent: true, opacity: 0.9 });
    this.steamGeo = new THREE.SphereGeometry(1, 10, 8);
    this.steamMesh = new THREE.InstancedMesh(this.steamGeo, this.steamMat, 15);
    this.steamMesh.name = 'distillery-steam'; this.steamMesh.frustumCulled = false;
    r.group.add(this.steamMesh);
    // mash tun + firebox
    k.prism(this.X(-2.2), FY, this.Z(-3.8), 1.1, 1.5, WOOD, 8); r.solid(this.X(-2.2), FY, this.Z(-3.8), 1.1, 0.75, 1.1);
    k.box(this.X(-2.2), FY + 1.5, this.Z(-3.8), 1.6, 0.12, 1.6, DARKWOOD);
    // ---- 8 barrel racks (one InstancedMesh) ----
    const barrelGeo = new THREE.CylinderGeometry(0.42, 0.42, 0.95, 10);
    const barrelMat = mats.std({ roughness: 0.8, metalness: 0.05 });
    const barrels = new THREE.InstancedMesh(barrelGeo, barrelMat, 8);
    const col = new THREE.Color();
    for (let i = 0; i < 8; i++) {
      const x = this.X(-8.6 + (i % 4) * 1.05), z = this.Z(4.6 + Math.floor(i / 4) * 1.1);
      dummy.position.set(x, FY + 0.48, z); dummy.rotation.set(Math.PI / 2, 0, 0); dummy.scale.set(1, 1, 1); dummy.updateMatrix();
      barrels.setMatrixAt(i, dummy.matrix); barrels.setColorAt(i, col.setHex(i % 2 ? 0x8a5f33 : 0x6e4a26));
    }
    barrels.name = 'distillery-barrels'; barrels.instanceMatrix.needsUpdate = true;
    if (barrels.instanceColor) barrels.instanceColor.needsUpdate = true; r.group.add(barrels);
    for (const u of [-8.1, -6.6]) { k.box(this.X(u), FY, this.Z(4.1), 0.1, 1.0, 2.4, DARKWOOD); }
    // ---- 4 proofing tanks (east wall) ----
    for (let i = 0; i < 4; i++) {
      const z = this.Z(-3.6 + i * 2.2);
      k.prism(this.X(8.6), FY, z, 0.7, 1.8, TEAL, 8);
      k.box(this.X(8.6), FY + 1.8, z, 1.0, 0.1, 1.0, AMBER, 0, 1.2);
      r.solid(this.X(8.6), FY, z, 0.7, 0.9, 0.7);
    }
    // ---- bottling line (centre-south) ----
    this.linePos = { x: this.X(2.5), z: this.Z(2.2) };
    k.box(this.linePos.x, FY, this.linePos.z, 6.5, 0.25, 0.9, DARKWOOD); r.solid(this.linePos.x, FY, this.linePos.z, 3.25, 0.13, 0.45);
    for (let i = 0; i < 8; i++) {
      const x = this.linePos.x - 2.8 + i * 0.8;
      k.prism(x, FY + 0.25, this.linePos.z, 0.09, 0.34, GREEN, 6);
      k.box(x, FY + 0.25, this.linePos.z + 0.35, 0.14, 0.34, 0.14, COPPER2);
    }
    r.look(this.linePos.x, FY, this.linePos.z - 1.4, 0);
    // ---- tasting bar (south-west) ----
    this.barPos = { x: this.X(-5.5), z: this.Z(3.4) };
    k.box(this.barPos.x, FY, this.barPos.z, 6, 1.05, 0.8, WOOD); r.solid(this.barPos.x, FY, this.barPos.z, 3, 0.53, 0.4);
    for (let i = 0; i < 6; i++) { const x = this.barPos.x - 2.5 + i * 1; k.prism(x, FY, this.barPos.z + 0.9, 0.16, 0.5, DARKWOOD, 8); k.lump(x, FY + 0.62, this.barPos.z + 0.9, 0.22, 0.1, 0.22, COPPER2, 0, 1.4); }
    for (let i = 0; i < 5; i++) k.prism(this.barPos.x - 2 + i * 1, FY + 1.05, this.barPos.z - 0.1, 0.09, 0.3, AMBER, 6);
    r.lamp(this.barPos.x, FY + 2.2, this.barPos.z, 5);
    r.look(this.barPos.x, FY, this.barPos.z - 1.3, 0);
    // proofing chart + crates
    const chart = canvasTex(512, 256, (g) => {
      g.fillStyle = '#2a1c0c'; g.fillRect(0, 0, 512, 256);
      g.fillStyle = '#ffb84d'; g.font = 'bold 40px Rajdhani, sans-serif'; g.textAlign = 'center';
      g.fillText('FORTUNA RUM', 256, 52); g.fillStyle = '#fff2d0'; g.font = '28px Rajdhani, sans-serif';
      g.fillText('COPPER  CHARCOAL  SUGAR', 256, 110); g.fillText('PROOF AT 94 - SERVE AT 38', 256, 160);
      g.fillStyle = '#7ac74f'; g.fillRect(60, 190, 392, 26);
    });
    const chartMesh = new THREE.Mesh(new THREE.PlaneGeometry(4.4, 2.2), mats.std({ map: chart, roughness: 0.9 }));
    chartMesh.position.set(this.X(4.5), FY + 2.1, this.Z(HD - 0.1)); chartMesh.name = 'distillery-chart'; r.group.add(chartMesh);
    for (let i = 0; i < 4; i++) k.box(this.X(6.4 + (i % 2) * 1.1), FY, this.Z(-4.6 + Math.floor(i / 2) * 1.1), 1, 0.55, 1, i % 2 ? WOOD : DARKWOOD);
    r.door('swing', this.X(0), FY, this.Z(-HD), 0, -1, 2.2, 2.6, doorMaterial(), COPPER);
    pane(r.ext, this.X(-5.5), FY + 1.1, this.Z(-HD), 4, 1.6, 0.03, 'distillery-glass-w');
    pane(r.ext, this.X(5.5), FY + 1.1, this.Z(-HD), 4, 1.6, 0.03, 'distillery-glass-e');
    r.impostor(glowPanel(this.X(0), FY + 1.1, this.Z(-HD - 0.25), 16, 1.6, 0.02, 0xffc98a, 'distillery-impostor'));
    r.window(this.X(-5.5), FY + 1.9, this.Z(-HD), 0, -1, 2); r.window(this.X(5.5), FY + 1.9, this.Z(-HD), 0, -1, 2);
    r.tick = (t, dt) => this.tickRoom(t, dt);
    r.finish(new THREE.Vector3(this.X(-HW), FY, this.Z(-HD)), new THREE.Vector3(this.X(HW), FY + H, this.Z(HD)),
      { x: this.X(8.2), y: FY, z: this.Z(1.2), yaw: -Math.PI / 2 }, { x: this.X(0), z: this.Z(-HD), nx: 0, nz: -1, dist: 35 });
    this.room.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh && !this.kitMat && m.name.startsWith('interior-Distillery@')) this.kitMat = m.material as THREE.MeshStandardMaterial; });
    const ex = new DressKit(256);
    ex.box(this.cx, FY + H, this.cz, W + 0.3, 0.12, D + 0.3, 0x4a4234);
    for (const s of [-1, 1]) { ex.box(this.X(s * (HW + 0.05)), FY + H + 0.12, this.cz, 0.2, 0.5, D + 0.3, COPPER); ex.box(this.cx, FY + H + 0.12, this.Z(s * (HD + 0.05)), W + 0.3, 0.5, 0.2, COPPER); }
    roomShell(r, ex, 0xe8ddc4);
    ex.flush(r.ext, 'distillery-shell', sharedDressMaterial(), 420, true);
    // Apron front (north of the door, facing -z): exactly 6 PropKit props.
    // Front is +z, so rotY PI turns the lettering toward the apron camera.
    const apron = this.Z(-HD - 1.8);
    props.add(r.ext, 'sign', { x: this.X(-5.2), y: FY, z: apron, rotY: Math.PI, text: 'DISTILLERY', color: 0xb06a2e });
    props.add(r.ext, 'lamp', { x: this.X(4.4), y: FY, z: apron + 0.2, color: 0xffb84d });
    props.add(r.ext, 'stall', { x: this.X(-8.2), y: FY, z: apron, rotY: Math.PI, text: 'RUM TASTING', color: 0xb06a2e });
    props.add(r.ext, 'desk', { x: this.X(7.4), y: FY, z: apron, rotY: Math.PI, text: 'PROOFING', color: 0x2a6a6a });
    props.add(r.ext, 'barrels', { x: this.X(-3.6), y: FY, z: apron, rotY: 0.2, color: 0xb06a2e });
    props.add(r.ext, 'cones', { x: this.X(2.6), y: FY, z: apron - 0.4, rotY: 0.1, color: 0xf0621c });
  }

  private person(def: typeof MODELS.man, female: boolean, x: number, z: number, yaw: number, role: Person['role']) {
    const m = new CharacterModel(def);
    m.applyLook(randomLook('casual', female, () => 0.2 + this.people.length * 0.11));
    m.object.position.set(x, this.fy, z); m.object.rotation.y = yaw; m.object.visible = false;
    this.room.group.add(m.object);
    m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
    this.people.push({ model: m, phase: this.people.length * 1.31, role, baseY: this.fy });
  }
  private buildPeople() {
    this.person(MODELS.man, false, this.stills[0].x, this.stills[0].z + 1.6, 0, 'distiller');
    this.person(MODELS.man, true, this.linePos.x - 2, this.linePos.z - 1.2, 0, 'worker');
    this.person(MODELS.man, false, this.linePos.x + 2, this.linePos.z - 1.2, 0, 'worker');
    this.person(MODELS.man, true, this.X(-8.6), this.Z(3.4), 0.5, 'worker');
    this.person(MODELS.man, false, this.X(8.2), this.Z(-1.4), -Math.PI / 2, 'worker');
    this.person(MODELS.man, true, this.barPos.x + 1.5, this.barPos.z - 1.2, 0, 'bar');
  }

  private tickRoom(t: number, dt: number) {
    const open = this.open();
    for (const p of this.people) {
      p.model.object.visible = open; if (!open) continue;
      p.model.update(dt);
      const o = p.model.object;
      if (p.role === 'distiller') o.position.y = p.baseY + Math.abs(Math.sin(t * 1.8 + p.phase)) * 0.04;
      else if (p.role === 'worker') o.rotation.y += Math.sin(t * 0.6 + p.phase) * 0.002;
      else o.position.y = p.baseY + Math.sin(t * 1.3 + p.phase) * 0.015;
    }
  }

  private nearStillIdx() { for (let i = 0; i < this.stills.length; i++) if (this.dist(this.stills[i].x, this.stills[i].z + 1.6) < 2.5) return i; return -1; }
  private startShift(kind: 'proof' | 'bottle') {
    if (this.shift !== 'none') return;
    if (this.game.player.vehicle) { this.toast('DISTILLERY', 'Step out of your vehicle first'); return; }
    this.shift = kind; this.shiftT = 0; this.done = 0; this.hold = 0; this.choice = 0; this.target = Math.floor(Math.random() * 3);
    this.pTitle.textContent = kind === 'proof' ? 'PROOFING SHIFT' : 'BOTTLING SHIFT';
    this.panel.style.display = 'block'; this.hint.style.opacity = '0';
    this.toast(kind === 'proof' ? 'PROOFING BEGUN' : 'BOTTLING BEGUN',
      kind === 'proof' ? 'Proof on the steam: hold 2 s steaming, 10 s on a cold still' : 'Hold E for 2 s per bottle, in order');
  }
  private endShift(ok: boolean) {
    const kind = this.shift; this.shift = 'none'; this.panel.style.display = 'none'; this.lastBody = '';
    if (!ok) { this.toast('SHIFT ENDED', 'Time ran out - no pay this round'); return; }
    if (kind === 'proof') { this.proofing = true; this.pay(PAY.job, 'rum proofing'); this.toast('PROOFED!', `6 steam proofs - +${PAY.job} dollars`); }
    else { const pay = 120 + Math.round(Math.random() * 130); this.pay(pay, 'rum bottling'); this.toast('BOTTLED!', `8 bottles - +${pay} dollars`); }
  }
  private completeHold() {
    if (this.disposed || this.shift === 'none' || this.game.time - this.lastComplete < 0.4) return;
    this.lastComplete = this.game.time; this.hold = 0;
    const isProof = this.shift === 'proof';
    if (isProof && this.choice !== this.target) { this.toast('WRONG PROOF', `${CHOICES[this.target].toUpperCase()} was needed - batch reset`); return; }
    this.done++;
    if (isProof) this.target = Math.floor(Math.random() * 3);
    this.game.shake = Math.max(this.game.shake, 0.12);
    if (this.done >= (isProof ? PROOF_GOAL : BOTTLE_GOAL)) this.endShift(true);
  }
  private updateShift(dt: number) {
    const isProof = this.shift === 'proof';
    this.nearStill = this.nearStillIdx();
    const near = isProof ? this.nearStill >= 0 : this.dist(this.linePos.x, this.linePos.z - 1.4) < 2.6;
    // The Steam Proof: 2 s while this still steams, 10 s on a cold still.
    this.holdNeed = isProof && this.nearStill >= 0 && !this.steaming[this.nearStill] ? HOLD_COLD : HOLD;
    this.shiftT += dt;
    if (isProof) {
      if (this.game.input.pressed('KeyA')) this.choice = (this.choice + 2) % 3;
      if (this.game.input.pressed('KeyD')) this.choice = (this.choice + 1) % 3;
    }
    // Tap / hold offer (phones + desktop): hold duration follows the steam.
    const sp = isProof && this.nearStill >= 0 ? this.stills[this.nearStill] : null;
    if (sp) (this.game as any).interact?.offer({ id: 'distillery-proof', x: sp.x, y: this.fy + 1, z: sp.z + 1.6, r: 3, priority: 5, hold: this.holdNeed,
      label: this.steaming[this.nearStill] ? `Proof on the steam - ${CHOICES[this.choice].toUpperCase()}` : `Cold still - ${this.holdNeed} s hold`, act: () => this.completeHold() });
    else if (!isProof && near) (this.game as any).interact?.offer({ id: 'distillery-bottle', x: this.linePos.x, y: this.fy + 1, z: this.linePos.z - 1.4, r: 3, priority: 5, hold: HOLD, label: 'Bottle', act: () => this.completeHold() });
    if (near && this.game.input.down('KeyE')) this.hold += dt;
    else if (this.hold > 0) this.hold = Math.max(0, this.hold - dt * 2);
    if (this.hold >= this.holdNeed) this.completeHold();
    if (this.shift === 'none') return;
    const total = isProof ? PROOF_TIME : BOTTLE_TIME, goal = isProof ? PROOF_GOAL : BOTTLE_GOAL;
    if (this.shiftT >= total) { this.endShift(false); return; }
    const body = isProof
      ? `${this.nearStill >= 0 ? (this.steaming[this.nearStill] ? 'STEAMING' : 'COLD') : 'NO STILL'} - ${CHOICES[this.choice].toUpperCase()} - need ${CHOICES[this.target].toUpperCase()} - ${this.done}/${goal} - ${Math.max(0, Math.ceil(total - this.shiftT))} s`
      : `Bottles ${this.done}/${goal} - ${Math.max(0, Math.ceil(total - this.shiftT))} s left`;
    if (body !== this.lastBody) { this.pBody.textContent = body; this.lastBody = body; }
    this.pFill.style.width = `${Math.min(100, (this.hold / this.holdNeed) * 100)}%`;
    this.pMark.style.left = `${this.hold >= this.holdNeed ? 100 : (this.hold / this.holdNeed) * 100}%`;
  }
  private taste() {
    if (this.game.time < this.rumCdUntil) { this.toast('TASTING BAR', 'Wait a moment before the next rum'); return; }
    if (this.game.player.cash < 8) { this.toast('TASTING BAR', 'A rum costs 8 dollars'); return; }
    this.pay(-8, 'rum tasting'); this.game.player.health = Math.min(100, this.game.player.health + 20);
    this.rumCdUntil = this.game.time + 30; this.toast('FORTUNA RUM', '+20 HP - proofed on the island');
  }

  update(dt: number) {
    const p = this.game.player.position;
    this.visible = this.room.group.visible;
    this.updateSteam(dt);
    if (Math.hypot(p.x - this.cx, p.z - this.cz) < 150) this.game.frameBlips.push({ x: this.cx, z: this.Z(-6), color: '#ffb84d' });
    const dim = !this.open();
    if (dim !== this.dimmed) { this.dimmed = dim; if (this.kitMat) this.kitMat.color.setScalar(dim ? 0.35 : 1); }
    if (this.shift !== 'none') { this.updateShift(dt); return; }
    if (Math.hypot(p.x - this.cx, p.z - this.cz) > 600 || this.game.player.vehicle) { this.hint.style.opacity = '0'; return; }
    if (!this.open()) { this.hint.textContent = 'FORTUNA RUM DISTILLERY - CLOSED (09:00-23:00)'; this.hint.style.opacity = Math.hypot(p.x - this.cx, p.z - this.cz) < 60 ? '1' : '0'; return; }
    this.nearStill = this.nearStillIdx();
    const nearLine = this.dist(this.linePos.x, this.linePos.z - 1.4) < 2.6, nearBar = this.dist(this.barPos.x, this.barPos.z - 1.3) < 2.4;
    // Tap offers (phones + desktop); KeyE fallback below for old bindings.
    const offer = (this.game as any).interact?.offer;
    if (offer && this.nearStill >= 0) { const s = this.stills[this.nearStill]; offer({ id: 'distillery-start-proof', x: s.x, y: this.fy + 1, z: s.z + 1.6, r: 3, priority: 4, label: `Proofing shift - ${PAY.job} dollars, 6 steam proofs`, act: () => this.startShift('proof') }); }
    else if (offer && nearLine) offer({ id: 'distillery-start-bottle', x: this.linePos.x, y: this.fy + 1, z: this.linePos.z - 1.4, r: 3, priority: 4, label: 'Bottling shift - 8 bottles', act: () => this.startShift('bottle') });
    else if (offer && nearBar) offer({ id: 'distillery-taste', x: this.barPos.x, y: this.fy + 1, z: this.barPos.z - 1.3, r: 3, priority: 4, label: 'Taste a rum - 8 dollars, +20 HP', act: () => this.taste() });
    this.hint.textContent = this.nearStill >= 0 ? (this.steaming[this.nearStill] ? 'STEAMING - Proofing shift, hold 2 s' : 'COLD STILL - Proofing shift, hold 10 s')
      : nearLine ? 'E - Bottling shift - 8 bottles, hold E 2 s each'
      : nearBar ? 'E - Taste a rum - 8 dollars, +20 HP' : '';
    this.hint.style.opacity = this.hint.textContent ? '1' : '0';
    if (!this.game.input.pressed('KeyE')) return;
    if (this.nearStill >= 0) this.startShift('proof');
    else if (nearLine) this.startShift('bottle');
    else if (nearBar) this.taste();
  }

  dispose() {
    if (this.disposed) return; this.disposed = true;
    this.shift = 'none'; this.panel.style.display = 'none'; this.hint.style.opacity = '0';
    this.hint.remove(); this.panel.remove();
    this.steamGeo?.dispose(); this.steamMat?.dispose();
    if (this.room) for (const c of this.room.bodies) { try { this.game.world.removeCollider(c, false); } catch { /* gone */ } }
    this.game.gfx.scene.remove(this.root);
    delete (this.game as any).distillery;
  }
}

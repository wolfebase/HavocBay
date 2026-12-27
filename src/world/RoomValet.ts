/**
 * S315 — Bayline Valet and Detail Garage: 22 x 13 m walk-in at block centre (218, 144),
 * north door at (218, 137) facing -z. Room / INTERIORS pattern (id 'valet').
 * 4 wash bays, vacuum wall, polish bench, valet desk, waiting benches, parts shelf.
 * DO: E at the detail desk for a 5 min detailing shift (6 cars in order, A/D picks
 * wash / wax / polish, hold E 2 s, wrong job resets that car, 180-350 dollars);
 * E at the valet desk for a 3 min valet run (park 4 cars in marked bays, slow or on
 * foot, hold E 2 s each, 120-250 dollars); E at the polish bench for a 6 dollar wax (+10 HP).
 * Open 08:00-23:00, neon sign and bay lamps at night. Procedural fallback only.
 */
import * as THREE from 'three';
import type { Game, System } from '../core/Game';
import { Room, doorMaterial, pane, glowPanel } from './Interiors';
import { DressKit, sharedDressMaterial } from './DressKit';
import { roomShell } from './RoomShell';
import { canvasTex } from './Materials';
import { mats } from '../render/Mats';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = 218, CZ = 144;
const W = 22, D = 13, FY = 0.18, H = 3.6;
const HW = W / 2, HD = D / 2;
const NAVY = 0x1d4f8a, TEAL = 0x1f9aa8, STEEL = 0xb8c0c8, STEEL_D = 0x6a747c, WHITE = 0xeef2f4, WOOD = 0x8a6844, WOOD_D = 0x5e452c, CREAM = 0xe8e2d4, GOLD = 0xd8a838, RED = 0xb03a3a, YELLOW = 0xd8b83a;
const CAR_COLS = [0xd8121f, 0x2a6ac8, 0xd8d8d8, 0x2a2a2e, 0x1f9a5a, 0xd8862a];
const JOBS = ['WASH', 'WAX', 'POLISH'] as const;

interface Person { model: CharacterModel; phase: number; kind: 'detailer' | 'valet' | 'customer'; }
interface Mode { kind: 'detail' | 'valet'; idx: number; left: number; hold: number; sel: number; }

export class RoomValet implements System {
  private room!: Room;
  private hint: HTMLDivElement;
  private panel: HTMLDivElement;
  private pTitle: HTMLDivElement;
  private pBody: HTMLDivElement;
  private pFill: HTMLDivElement;
  private signMat!: THREE.MeshStandardMaterial;
  private kitMat: THREE.MeshStandardMaterial | null = null;
  private people: Person[] = [];
  private carBodies!: THREE.InstancedMesh;
  private carCabs!: THREE.InstancedMesh;
  private marker!: THREE.Mesh;
  private markerMat!: THREE.MeshStandardMaterial;
  private deskPos = { x: CX - 7.5, z: CZ + 4.6 };
  private valetPos = { x: CX + 7.5, z: CZ + 4.6 };
  private benchPos = { x: CX + 7.5, z: CZ - 3.2 };
  private bayXs = [-8, -2.7, 2.7, 8];
  private valetBays = [-7, -2.3, 2.3, 7].map((u) => ({ x: CX + u, z: CZ + 1.4 }));
  private cars = CAR_COLS.map((c, i) => ({ x: CX + this.bayXs[i % 4], z: CZ - 4.5, yaw: 0, job: 0 as number, done: false, color: c }));
  private mode: Mode | null = null;
  private order: number[] = [];
  private waxCooldownUntil = 0;
  private dayCount = 0;
  private lastTod = 0;
  private visible = false;
  private dimmed = false;

  constructor(private game: Game) {
    (game as any).valet = this;
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#bfe4ff;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    this.panel = document.createElement('div');
    this.panel.style.cssText = 'position:fixed;left:50%;bottom:132px;transform:translateX(-50%);width:420px;background:rgba(10,18,28,.92);border:1px solid #1d4f8a;border-radius:10px;padding:12px 16px;color:#d8ecff;font-family:Rajdhani,sans-serif;z-index:35;display:none;box-shadow:0 0 26px rgba(29,79,138,.35)';
    this.pTitle = document.createElement('div');
    this.pTitle.style.cssText = 'font-size:22px;font-weight:800;letter-spacing:2px;color:#8ec8ff;text-align:center';
    this.pBody = document.createElement('div');
    this.pBody.style.cssText = 'font-size:16px;text-align:center;margin-top:4px;min-height:22px';
    this.pFill = document.createElement('div');
    this.pFill.style.cssText = 'height:100%;width:100%;background:linear-gradient(90deg,#1d4f8a,#ffd76a)';
    const bar = document.createElement('div');
    bar.style.cssText = 'position:relative;height:14px;margin-top:10px;background:#16232a;border:1px solid #1d4f8a;border-radius:7px;overflow:hidden';
    bar.append(this.pFill);
    this.panel.append(this.pTitle, this.pBody, bar);
    (document.getElementById('ui') ?? document.body).appendChild(this.panel);
    this.build();
    this.buildPeople();
  }

  debug() {
    return {
      active: this.open(), visible: this.visible, x: CX, z: CZ,
      cars: this.cars.length, detailing: this.mode ? `${this.mode.kind} ${this.mode.idx}/${this.mode.kind === 'detail' ? this.order.length : 4}` : '',
      people: this.people.length, tod: +this.game.gfx.timeOfDay.toFixed(2),
    };
  }

  private X(u: number) { return CX + u; }
  private Z(v: number) { return CZ + v; }
  private open() { const h = this.game.gfx.timeOfDay; return h >= 8 && h < 23; }
  private dist(x: number, z: number) { const p = this.game.player.position; return Math.hypot(p.x - x, p.z - z); }

  private build() {
    const root = new THREE.Group(); root.name = 'valet-root'; this.game.gfx.scene.add(root);
    const r = new Room('Valet', this.game.world, root, 0xcfe8ff);
    this.room = r;
    const k = r.kit;
    for (let i = 0; i < 22; i++) for (let j = 0; j < 13; j++) {
      k.box(this.X(-HW + 0.5 + i), FY, this.Z(-HD + 0.5 + j), 1, 0.02, 1, (i + j) % 2 ? 0xb9c2c8 : 0x9aa6ae, 0, 0, 4);
    }
    k.box(CX, FY, this.Z(HD), W, H, 0.15, 0xd8e0e4);
    r.solid(CX, FY, this.Z(HD), HW, H / 2, 0.08);
    for (const s of [-1, 1]) { k.box(this.X(s * HW), FY, CZ, 0.15, H, D, 0xd8e0e4); r.solid(this.X(s * HW), FY, CZ, 0.08, H / 2, HD); }
    k.box(this.X(-7.2), FY, this.Z(-HD), 10.6, H, 0.15, 0xd8e0e4);
    k.box(this.X(7.2), FY, this.Z(-HD), 10.6, H, 0.15, 0xd8e0e4);
    k.box(CX, FY + 2.6, this.Z(-HD), 2.4, H - 2.6, 0.15, 0xd8e0e4);
    r.solid(this.X(-7.2), FY, this.Z(-HD), 5.3, H / 2, 0.08);
    r.solid(this.X(7.2), FY, this.Z(-HD), 5.3, H / 2, 0.08);
    r.solid(CX, FY + 2.6, this.Z(-HD), 1.2, (H - 2.6) / 2, 0.08);
    for (const s of [-1, 1]) {
      k.box(this.X(s * 5.4), FY, this.Z(-HD), 2.4, 1.1, 0.15, 0xd8e0e4);
      k.box(this.X(s * 5.4), FY + 2.5, this.Z(-HD), 2.4, H - 2.5, 0.15, 0xd8e0e4);
      pane(r.ext, this.X(s * 5.4), FY + 1.1, this.Z(-HD), 2.4, 1.4, 0.03, 'valet-glass');
      r.window(this.X(s * 5.4), FY + 1.8, this.Z(-HD), 0, -1, 1.2);
      r.impostor(glowPanel(this.X(s * 5.4), FY + 1.1, this.Z(-HD - 0.25), 2.4, 1.4, 0.02, 0xcfe8ff, 'valet-impostor'));
    }
    r.ceiling(CX - HW, CZ - HD, CX + HW, CZ + HD, FY + H, 0xf0f2ee, true);
    for (const u of [-7, 0, 7]) for (const v of [-3, 3]) r.panel(this.X(u), FY + H, this.Z(v), 1.6, 0.7, 4.4);
    // wash bays: ramps, hose reels, bay lamps, floor lines
    for (let i = 0; i < 4; i++) {
      const x = this.X(this.bayXs[i]);
      k.box(x, FY, this.Z(-3.2), 3.4, 0.03, 0.25, YELLOW);
      k.box(x, FY, this.Z(-5.8), 3.4, 0.03, 0.25, YELLOW);
      k.lump(x + 1.6, FY + 0.9, this.Z(-5.9), 0.4, 0.4, 0.12, STEEL_D);
      k.box(x - 1.6, FY, this.Z(-5.9), 0.15, 1.5, 0.15, STEEL_D);
      r.lamp(x, FY + 2.8, this.Z(-4.5), 5);
      r.solid(x + 1.6, FY, this.Z(-5.9), 0.2, 0.4, 0.07);
    }
    // cars (instanced bodies + cabins) in the bays
    this.carBodies = new THREE.InstancedMesh(new THREE.BoxGeometry(1.8, 0.55, 4.2), mats.std({ roughness: 0.25, metalness: 0.7 }), this.cars.length);
    this.carCabs = new THREE.InstancedMesh(new THREE.BoxGeometry(1.6, 0.5, 2.1), mats.std({ color: 0x18222c, roughness: 0.15, metalness: 0.6 }), this.cars.length);
    const d = new THREE.Object3D(); const col = new THREE.Color();
    this.cars.forEach((c, i) => {
      d.position.set(c.x, FY + 0.55, c.z); d.rotation.set(0, c.yaw, 0); d.scale.setScalar(1); d.updateMatrix();
      this.carBodies.setMatrixAt(i, d.matrix); this.carBodies.setColorAt(i, col.setHex(c.color));
      d.position.set(c.x, FY + 1.05, c.z - 0.3); d.updateMatrix(); this.carCabs.setMatrixAt(i, d.matrix);
      r.solid(c.x, FY, c.z, 0.95, 0.55, 2.15);
    });
    this.carBodies.name = 'valet-cars'; this.carCabs.name = 'valet-cabins';
    this.carBodies.instanceMatrix.needsUpdate = true; this.carCabs.instanceMatrix.needsUpdate = true;
    if (this.carBodies.instanceColor) this.carBodies.instanceColor.needsUpdate = true;
    r.group.add(this.carBodies, this.carCabs);
    // vacuum wall (west), polish bench (east), parts shelf, waiting benches
    for (let i = 0; i < 6; i++) {
      const z = this.Z(-4 + i * 1.5);
      k.box(this.X(-10.35), FY, z, 0.25, 1.6, 0.7, STEEL);
      k.lump(this.X(-10.35), FY + 1.7, z, 0.3, 0.25, 0.3, RED);
    }
    r.solid(this.X(-10.35), FY, CZ, 0.13, 0.8, 5);
    k.box(this.benchPos.x, FY, this.benchPos.z, 4.4, 0.08, 1.0, WOOD);
    for (const [dx, dz] of [[-2, -0.4], [2, -0.4], [-2, 0.4], [2, 0.4]]) k.box(this.benchPos.x + dx, FY, this.benchPos.z + dz, 0.07, 0.75, 0.07, WOOD_D);
    for (let i = 0; i < 5; i++) k.box(this.benchPos.x - 1.6 + i * 0.8, FY + 0.14, this.benchPos.z + (i % 2 ? 0.25 : -0.25), 0.65, 0.08, 0.55, [TEAL, NAVY, GOLD, WHITE, RED][i]);
    r.solid(this.benchPos.x, FY, this.benchPos.z, 2.2, 0.45, 0.5);
    for (let i = 0; i < 4; i++) {
      k.box(this.X(9.8), FY, this.Z(-1 + i * 1.1), 0.5, 0.5, 0.85, [STEEL, GOLD, TEAL, NAVY][i]);
    }
    k.box(this.X(9.8), FY + 1.2, this.Z(0.65), 0.6, 0.06, 5.2, WOOD_D);
    r.solid(this.X(9.8), FY, this.Z(0.65), 0.35, 0.6, 2.6);
    // waiting benches (south)
    for (const u of [-4.5, 4.5]) {
      k.box(this.X(u), FY, this.Z(3.2), 3.2, 0.08, 0.6, NAVY);
      k.box(this.X(u), FY, this.Z(3.45), 3.2, 0.45, 0.08, NAVY);
      k.box(this.X(u - 1.4), FY, this.Z(3.2), 0.08, 0.75, 0.08, WOOD_D); k.box(this.X(u + 1.4), FY, this.Z(3.2), 0.08, 0.75, 0.08, WOOD_D);
      r.solid(this.X(u), FY, this.Z(3.2), 1.6, 0.4, 0.3);
    }
    // valet bay floor marks (south row)
    for (const b of this.valetBays) {
      k.box(b.x, FY, b.z - 2.2, 3.0, 0.03, 0.3, YELLOW); k.box(b.x, FY, b.z + 2.2, 3.0, 0.03, 0.3, YELLOW);
      k.box(b.x - 1.5, FY, b.z, 0.3, 0.03, 4.4, YELLOW); k.box(b.x + 1.5, FY, b.z, 0.3, 0.03, 4.4, YELLOW);
    }
    // desks
    for (const dp of [this.deskPos, this.valetPos]) {
      k.box(dp.x, FY, dp.z, 3.2, 1.05, 0.85, NAVY);
      k.box(dp.x, FY + 1.05, dp.z, 3.4, 0.05, 0.95, WOOD);
      k.box(dp.x - 1.1, FY + 1.1, dp.z - 0.2, 0.5, 0.35, 0.4, 0x22262a);
      k.box(dp.x + 1.1, FY + 1.1, dp.z, 0.4, 0.2, 0.3, GOLD, 0, 1.0);
      r.solid(dp.x, FY, dp.z, 1.6, 0.52, 0.43);
    }
    r.lamp(this.deskPos.x, FY + 2.2, this.deskPos.z, 3.5);
    r.lamp(this.valetPos.x, FY + 2.2, this.valetPos.z, 3.5);
    this.markerMat = mats.std({ color: 0xffd76a, emissive: 0xffb000, emissiveIntensity: 1.4, roughness: 0.3 });
    this.marker = new THREE.Mesh(new THREE.BoxGeometry(0.55, 0.55, 0.55), this.markerMat);
    this.marker.name = 'valet-marker'; this.marker.visible = false; r.group.add(this.marker);
    r.door('swing', CX, FY, this.Z(-HD), 0, -1, 2.4, 2.6, doorMaterial(), NAVY);
    r.tick = (t, dt) => this.tickRoom(t, dt);
    r.finish(new THREE.Vector3(CX - HW, FY, CZ - HD), new THREE.Vector3(CX + HW, FY + H, CZ + HD),
      { x: this.deskPos.x, y: FY, z: this.deskPos.z - 0.8, yaw: 0 }, { x: CX, z: this.Z(-HD), nx: 0, nz: -1, dist: 35 });
    this.room.group.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh && !this.kitMat && m.name.startsWith('interior-Valet@')) this.kitMat = m.material as THREE.MeshStandardMaterial;
    });
    const ex = new DressKit(256);
    ex.box(CX, FY + H, CZ, W + 0.3, 0.12, D + 0.3, 0x6a5a44);
    for (const s of [-1, 1]) { ex.box(this.X(s * (HW + 0.05)), FY + H + 0.12, CZ, 0.2, 0.45, D + 0.3, NAVY); ex.box(CX, FY + H + 0.12, this.Z(s * (HD + 0.05)), W + 0.3, 0.45, 0.2, NAVY); }
    roomShell(r, ex, 0xd8e0e4, false, 1);
    ex.flush(r.ext, 'valet-shell', sharedDressMaterial(), 420, true);
    const signTex = canvasTex(720, 88, (g) => {
      g.fillStyle = '#0e1c30'; g.fillRect(0, 0, 720, 88);
      g.font = 'bold 40px Rajdhani, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.shadowColor = '#4aa8ff'; g.shadowBlur = 16; g.fillStyle = '#d8ecff'; g.fillText('BAYLINE VALET & DETAIL', 360, 46);
    });
    this.signMat = new THREE.MeshStandardMaterial({ map: signTex, emissiveMap: signTex, emissive: 0xffffff, emissiveIntensity: 1.2, roughness: 0.4 });
    const sign = new THREE.Mesh(new THREE.PlaneGeometry(12, 1.47), this.signMat);
    sign.position.set(CX, FY + H + 0.6, this.Z(-HD) - 0.12); sign.name = 'valet-sign';
    sign.rotation.y = Math.PI; r.ext.add(sign);
  }

  private person(female: boolean, x: number, z: number, yaw: number, kind: Person['kind']): CharacterModel {
    const m = new CharacterModel(female ? MODELS.woman : MODELS.man);
    m.applyLook(randomLook('casual', female, () => 0.2 + this.people.length * 0.17));
    m.object.position.set(x, FY, z); m.object.rotation.y = yaw; m.object.visible = false;
    this.room.group.add(m.object);
    m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
    this.people.push({ model: m, phase: this.people.length * 1.37, kind });
    return m;
  }

  private buildPeople() {
    this.person(false, this.deskPos.x, this.deskPos.z - 0.9, 0, 'detailer');
    this.person(false, this.valetPos.x, this.valetPos.z - 0.9, 0, 'valet');
    this.person(true, this.X(-8), this.Z(-3.6), Math.PI, 'detailer');
    this.person(false, this.X(2.7), this.Z(-3.6), Math.PI, 'detailer');
    this.person(true, this.X(-4.5), this.Z(2.6), Math.PI, 'customer');
    this.person(false, this.X(4.5), this.Z(2.6), Math.PI, 'customer');
    this.person(true, this.X(-2), this.Z(-1), 1.2, 'customer');
    this.person(false, this.X(5), this.Z(-1), -1.2, 'customer');
    this.person(true, this.X(-6), this.Z(0), 0.6, 'customer');
  }

  private tickRoom(t: number, dt: number) {
    const open = this.open();
    for (const p of this.people) {
      p.model.object.visible = open;
      if (!open) continue;
      p.model.update(dt);
      p.model.object.rotation.y += Math.sin(t * 0.5 + p.phase) * 0.002;
    }
  }

  private startDetail() {
    this.order = this.cars.map((_, i) => i).sort(() => Math.random() - 0.5);
    for (const i of this.order) this.cars[i].job = Math.floor(Math.random() * 3);
    this.mode = { kind: 'detail', idx: 0, left: 300, hold: 0, sel: 0 };
    this.game.bus.emit('toast', { big: 'DETAILING SHIFT', small: '6 cars, A/D picks wash/wax/polish, hold E 2 s each' });
  }

  private startValet() {
    this.order = this.valetBays.map((_, i) => i).sort(() => Math.random() - 0.5);
    this.mode = { kind: 'valet', idx: 0, left: 180, hold: 0, sel: 0 };
    this.game.bus.emit('toast', { big: 'VALET RUN', small: 'Park 4 cars in the gold bays, hold E 2 s, under 10 km/h' });
  }

  private endMode(ok: boolean) {
    const kind = this.mode?.kind;
    this.panel.style.display = 'none'; this.hint.style.opacity = '0'; this.mode = null;
    if (ok && kind === 'detail') {
      const pay = 180 + Math.floor(Math.random() * 171);
      this.game.bus.emit('cash', { amount: pay, reason: 'valet detailing shift' });
      this.game.bus.emit('toast', { big: 'ALL SIX SHINING', small: `Detailing shift complete - ${pay} dollars` });
    } else if (ok && kind === 'valet') {
      const pay = 120 + Math.floor(Math.random() * 131);
      this.game.bus.emit('cash', { amount: pay, reason: 'valet parking run' });
      this.game.bus.emit('toast', { big: 'VALET RUN DONE', small: `Four cars parked - ${pay} dollars` });
    } else {
      this.game.bus.emit('toast', { big: 'SHIFT FAILED', small: 'Time ran out - the cars are still dirty' });
    }
  }

  update(dt: number) {
    const p = this.game.player.position;
    this.visible = this.room.group.visible;
    if (Math.hypot(p.x - CX, p.z - CZ) < 150) this.game.frameBlips.push({ x: CX, z: CZ, color: '#4aa8ff' });
    const tod = this.game.gfx.timeOfDay;
    if (this.lastTod > tod + 12) this.dayCount++;
    this.lastTod = tod;
    this.signMat.emissiveIntensity = 1.1 + this.game.gfx.night * 0.5;
    const dim = !this.open();
    if (dim !== this.dimmed) { this.dimmed = dim; if (this.kitMat) this.kitMat.color.setScalar(dim ? 0.3 : 1); }
    if (this.mode) {
      const m = this.mode;
      m.left -= dt;
      if (m.left <= 0) { this.endMode(false); return; }
      if (this.game.input.pressed('KeyA')) m.sel = (m.sel + 2) % 3;
      if (this.game.input.pressed('KeyD')) m.sel = (m.sel + 1) % 3;
      let tx = 0, tz = 0, label = '';
      if (m.kind === 'detail') {
        const car = this.cars[this.order[m.idx]];
        tx = car.x; tz = car.z; label = `CAR ${m.idx + 1}/6 - needs ${JOBS[car.job]} - you picked ${JOBS[m.sel]}`;
      } else {
        const b = this.valetBays[this.order[m.idx]];
        tx = b.x; tz = b.z; label = `BAY ${m.idx + 1}/4 - hold E to park`;
      }
      this.marker.visible = true;
      this.marker.position.set(tx, FY + 2.1 + Math.sin(this.game.time * 3) * 0.08, tz);
      this.marker.rotation.y = this.game.time * 1.5;
      const near = this.dist(tx, tz) < 2.6;
      const tooFast = !!this.game.player.vehicle && Math.abs(this.game.player.vehicle.speed ?? 0) > 2.8;
      if (near && this.game.input.down('KeyE') && !tooFast) {
        m.hold += dt;
        this.pTitle.textContent = m.kind === 'detail' ? 'DETAILING SHIFT' : 'VALET RUN';
        this.pBody.textContent = `${label} - ${Math.ceil(m.left)} s left`;
        this.panel.style.display = 'block';
        this.pFill.style.width = `${Math.min(100, m.hold / 2 * 100)}%`;
        if (m.hold >= 2) {
          if (m.kind === 'detail' && this.cars[this.order[m.idx]].job !== m.sel) {
            m.hold = 0;
            this.game.bus.emit('toast', { big: 'WRONG JOB', small: `That car needed ${JOBS[this.cars[this.order[m.idx]].job]} - try again` });
          } else {
            m.idx++; m.hold = 0;
            if (m.idx >= this.order.length) { this.endMode(true); return; }
          }
        }
      } else {
        m.hold = Math.max(0, m.hold - dt * 2);
        this.panel.style.display = 'none';
        this.hint.textContent = tooFast && near ? 'TOO FAST - park under 10 km/h' : `${label} - follow the gold marker - ${Math.ceil(m.left)} s`;
        this.hint.style.opacity = '1';
      }
      return;
    }
    this.marker.visible = false;
    if (Math.hypot(p.x - CX, p.z - CZ) > 600 || this.game.player.vehicle) { this.hint.style.opacity = '0'; return; }
    if (!this.open()) {
      this.hint.textContent = 'BAYLINE VALET - CLOSED (08:00-23:00)';
      this.hint.style.opacity = Math.hypot(p.x - CX, p.z - CZ) < 60 ? '1' : '0';
      return;
    }
    const nearDesk = this.dist(this.deskPos.x, this.deskPos.z + 1.2) < 2.5;
    const nearValet = this.dist(this.valetPos.x, this.valetPos.z + 1.2) < 2.5;
    const nearBench = this.dist(this.benchPos.x, this.benchPos.z) < 2.3;
    if (nearDesk) {
      if (this.game.input.pressed('KeyE')) this.startDetail();
      this.hint.textContent = 'E - Start detailing shift (5 min, 6 cars)';
      this.hint.style.opacity = '1';
    } else if (nearValet) {
      if (this.game.input.pressed('KeyE')) this.startValet();
      this.hint.textContent = 'E - Start valet run (3 min, 4 bays)';
      this.hint.style.opacity = '1';
    } else if (nearBench) {
      if (this.game.input.pressed('KeyE')) {
        if (this.game.time < this.waxCooldownUntil) this.game.bus.emit('toast', { big: 'BENCH BUSY', small: 'Give the last wax a moment' });
        else if (this.game.player.cash < 6) this.game.bus.emit('toast', { big: 'BAYLINE VALET', small: 'A wax is 6 dollars' });
        else {
          this.waxCooldownUntil = this.game.time + 30;
          this.game.bus.emit('cash', { amount: -6, reason: 'valet wax' });
          this.game.player.health = Math.min(100, this.game.player.health + 10);
          this.game.bus.emit('toast', { big: 'WAXED & POLISHED', small: '6 dollars wax - +10 HP' });
        }
      }
      this.hint.textContent = 'E - Wax & polish (6 dollars, +10 HP)';
      this.hint.style.opacity = '1';
    } else {
      this.hint.style.opacity = '0';
    }
  }
}

/**
 * S127 - The Midnight Oil garage: a 22 x 13 m walk-in night garage at block centre (-190, -142),
 * north door at (-190, -148.5) facing -z, open only 20:00-05:00. Built on the Room / INTERIORS pattern
 * (id 'nightgarage'), so InteriorLife opens the door and portal-culls the room. Inside: 2 lift bays
 * with a raised car prop, a parts rack with 12 instanced crates, a welding corner, an oil-stained
 * pit, a workbench and a locked parts cage, with 1 mechanic, 1 apprentice and 2 customers.
 * DO: E at a lift bay for a 5-minute repair shift - fix 6 jobs in order (A/D to pick brake / clutch
 * / cooling, hold E for 2 s, a wrong part resets that job) for 180-350 dollars; E at the parts cage
 * for a 10 dollar part run (+10 HP, +10% repair bonus for 10 min); E at the workbench for a 15 dollar
 * timing-bar tune that, on a clean run, repairs the nearest vehicle to full health. debug() for the
 * on-air test.
 */
import * as THREE from 'three';
import type { Game, System } from '../core/Game';
import { Room, doorMaterial, pane, glowPanel } from './Interiors';
import { DressKit, sharedDressMaterial } from './DressKit';
import { roomShell } from './RoomShell';
import { canvasTex } from './Materials';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = -190, CZ = -142;
const W = 22, D = 13, FY = 0.18, H = 3.4, HW = W / 2, HD = D / 2;
const STEEL = 0x9aa2a8, STEEL_D = 0x4a5058, DARK = 0x2c2f33, CONC = 0x6a6d70, CONC_D = 0x4c4e50;
const ORANGE = 0xe86a1e, AMBER = 0xffb84a, RED = 0xb03028, YELLOW = 0xe8c020, CREAM = 0xe8e0cc;
const PARTS = ['BRAKE', 'CLUTCH', 'COOLING'];
const SHIFT_TIME = 300, JOBS = 6;

interface Person { model: CharacterModel; phase: number; kind: 'mechanic' | 'apprentice' | 'customer'; }

export class RoomNightGarage implements System {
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
  private liftSpots: { x: number; z: number }[] = [];
  private cagePos = { x: CX + 8.2, z: CZ - 4.2 };
  private benchPos = { x: CX + 6.0, z: CZ + 4.4 };
  private mode: 'none' | 'repair' | 'tune' = 'none';
  private mLeft = 0;
  private idx = 0;
  private sel = 0;
  private targets: number[] = [];
  private holdT = 0;
  private startX = 0;
  private startZ = 0;
  private repaired = 0;
  private bonusUntil = 0;
  private cageReady = 0;
  private tuneT = 0;
  private tuneDir = 1;
  private tuneHits = 0;
  private tuneMisses = 0;
  private visible = false;
  private dimmed = true;
  private lastBody = '';

  constructor(private game: Game) {
    (game as any).nightGarage = this;
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffcf8a;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;text-align:center';
    game.hud.region('bc').appendChild(this.hint);
    this.panel = document.createElement('div');
    this.panel.style.cssText = 'position:fixed;left:50%;bottom:132px;transform:translateX(-50%);width:440px;background:rgba(24,14,6,.92);border:1px solid #e86a1e;border-radius:10px;padding:12px 16px;color:#ffcf8a;font-family:Rajdhani,sans-serif;z-index:35;display:none;box-shadow:0 0 26px rgba(232,106,30,.4)';
    this.pTitle = document.createElement('div');
    this.pTitle.style.cssText = 'font-size:22px;font-weight:800;letter-spacing:2px;color:#ff9a4a;text-align:center';
    this.pBody = document.createElement('div');
    this.pBody.style.cssText = 'font-size:16px;text-align:center;margin-top:4px;min-height:22px';
    this.pFill = document.createElement('div');
    this.pFill.style.cssText = 'height:100%;width:100%;background:linear-gradient(90deg,#8a3d10,#ffb84a)';
    this.pMark = document.createElement('div');
    this.pMark.style.cssText = 'position:absolute;top:-2px;bottom:-2px;width:4px;background:#fff;box-shadow:0 0 8px #fff;display:none';
    const bar = document.createElement('div');
    bar.style.cssText = 'position:relative;height:14px;margin-top:10px;background:#331c08;border:1px solid #e86a1e;border-radius:7px;overflow:hidden';
    bar.append(this.pFill, this.pMark);
    this.panel.append(this.pTitle, this.pBody, bar);
    (document.getElementById('ui') ?? document.body).appendChild(this.panel);
    this.build();
    this.buildPeople();
  }

  debug() {
    return {
      active: this.open(), visible: this.visible, x: CX, z: CZ,
      staff: this.people.length, repairing: this.mode === 'repair', mode: this.mode,
      job: this.idx, jobs: JOBS, repaired: this.repaired, bonus: this.game.time < this.bonusUntil,
      tuneHits: this.tuneHits, tod: +this.game.gfx.timeOfDay.toFixed(2),
    };
  }

  private X(u: number) { return CX + u; }
  private Z(v: number) { return CZ + v; }
  private open() { const h = this.game.gfx.timeOfDay; return h >= 20 || h < 5; }
  private dist(x: number, z: number) { const p = this.game.player.position; return Math.hypot(p.x - x, p.z - z); }

  private build() {
    const root = new THREE.Group(); root.name = 'nightgarage-root'; this.game.gfx.scene.add(root);
    const r = new Room('Midnight Oil', this.game.world, root, 0xffc080);
    this.room = r;
    const k = r.kit;
    for (let i = 0; i < 22; i++) for (let j = 0; j < 13; j++)
      k.box(this.X(-HW + 0.5 + i * 1.0), FY, this.Z(-HD + 0.5 + j * 1.0), 1.0, 0.02, 1.0, (i + j) % 2 ? CONC : CONC_D, 0, 0, 4);
    k.box(this.X(-HW + 2.5), FY, this.Z(0), 3.4, 0.02, 1.6, 0x2a2018, 0, 0, 4);
    k.box(this.X(HW - 2.5), FY, this.Z(0), 3.4, 0.02, 1.6, 0x2a2018, 0, 0, 4);
    k.box(CX, FY, this.Z(HD), W, H, 0.15, 0x5c5650);
    r.solid(CX, FY, this.Z(HD), HW, H / 2, 0.08);
    for (const s of [-1, 1]) { k.box(this.X(s * HW), FY, CZ, 0.15, H, D, 0x5c5650); r.solid(this.X(s * HW), FY, CZ, 0.08, H / 2, HD); }
    for (const s of [-1, 1]) {
      k.box(this.X(s * 6.1), FY, this.Z(-HD), 9.8, H, 0.15, 0x5c5650);
      r.solid(this.X(s * 6.1), FY, this.Z(-HD), 4.9, H / 2, 0.08);
      if (s < 0) {
        k.box(this.X(s * 6.1), FY + 1.05, this.Z(-HD), 4.4, 0.05, 0.05, STEEL, 0, 1.1);
        pane(r.ext, this.X(s * 6.1), FY + 1.1, this.Z(-HD), 4.4, 1.3, 0.03, 'nightgarage-glass');
        r.window(this.X(s * 6.1), FY + 1.8, this.Z(-HD), 0, -1, 2.2);
      }
    }
    k.box(CX, FY + 2.3, this.Z(-HD), 2.4, H - 2.3, 0.15, 0x5c5650);
    r.solid(CX, FY + 2.3, this.Z(-HD), 1.2, (H - 2.3) / 2, 0.08);
    r.window(this.X(HW), FY + 2.3, this.Z(0), 1, 0, 1.3);
    pane(r.ext, this.X(HW), FY + 1.6, this.Z(0), 0.05, 1.4, 2.6, 'nightgarage-glass');
    r.impostor(glowPanel(this.X(HW + 0.2), FY + 1.6, this.Z(0), 0.05, 1.4, 2.6, 0xff9a4a, 'nightgarage-impostor'));
    r.ceiling(CX - HW, CZ - HD, CX + HW, CZ + HD, FY + H, 0x4a463e, true);
    for (const u of [-8, -3, 2, 7]) for (const v of [-4, 4]) r.panel(this.X(u), FY + H, this.Z(v), 1.6, 0.7, 4.6);
    for (const [u, v] of [[-7, 0], [0, 0], [6, 0]] as [number, number][]) r.pendant(this.X(u), FY + H, this.Z(v), 0.7, STEEL_D, 3.6);
    this.buildBays(r);
    this.buildCrates(r);
    this.buildWelding(r);
    this.buildCage(r);
    this.buildBench(r);
    r.door('swing', CX, FY, this.Z(-HD), 0, -1, 2.2, 2.5, doorMaterial(), 0xe86a1e);
    r.tick = (t, dt) => this.tickRoom(t, dt);
    r.finish(new THREE.Vector3(CX - HW, FY, CZ - HD), new THREE.Vector3(CX + HW, FY + H, CZ + HD),
      { x: this.X(-7.5), y: FY, z: this.Z(-1), yaw: Math.PI / 2 }, { x: CX, z: this.Z(-HD), nx: 0, nz: -1, dist: 35 });
    this.room.group.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh && !this.kitMat && m.name.startsWith('interior-Midnight Oil@')) this.kitMat = m.material as THREE.MeshStandardMaterial;
    });
    const ex = new DressKit(256);
    ex.box(CX, FY + H, CZ, W + 0.3, 0.12, D + 0.3, 0x3a3835);
    for (const s of [-1, 1]) { ex.box(this.X(s * (HW + 0.05)), FY + H + 0.12, CZ, 0.2, 0.45, D + 0.3, STEEL_D); ex.box(CX, FY + H + 0.12, this.Z(s * (HD + 0.05)), W + 0.3, 0.45, 0.2, STEEL_D); }
    roomShell(r, ex, 0x5c5650);
    ex.flush(r.ext, 'nightgarage-shell', sharedDressMaterial(), 420, true);
    const signTex = canvasTex(720, 80, (g) => {
      g.fillStyle = '#180e04'; g.fillRect(0, 0, 720, 80);
      g.font = 'bold 42px Rajdhani, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.shadowColor = '#ff9a4a'; g.shadowBlur = 16; g.fillStyle = '#ffcf8a'; g.fillText('MIDNIGHT OIL', 360, 42);
    });
    this.signMat = new THREE.MeshStandardMaterial({ map: signTex, emissiveMap: signTex, emissive: 0xffffff, emissiveIntensity: 1.4, roughness: 0.4 });
    const sign = new THREE.Mesh(new THREE.PlaneGeometry(10, 1.12), this.signMat);
    sign.position.set(CX, FY + H + 0.62, this.Z(-HD) - 0.12); sign.name = 'nightgarage-sign';
    sign.rotation.y = Math.PI; r.ext.add(sign);
  }

  private buildBays(r: Room) {
    const k = r.kit;
    for (const [bi, bx] of [[0, -7.5], [1, -3.5]] as [number, number][]) {
      const bz = CZ - 1.0;
      this.liftSpots.push({ x: this.X(bx), z: bz + 3.2 });
      k.box(this.X(bx), FY, bz, 3.4, 0.08, 5.2, STEEL_D, 0, 0, 4);
      for (const dx of [-1.55, 1.55]) { k.prism(this.X(bx + dx), FY, bz - 2.4, 0.08, 1.5, STEEL_D, 6); k.prism(this.X(bx + dx), FY, bz + 2.4, 0.08, 1.5, STEEL_D, 6); }
      k.box(this.X(bx), FY + 1.5, bz, 3.4, 0.1, 0.5, STEEL_D);
      k.box(this.X(bx - 1.55), FY + 1.45, bz - 2.4, 0.18, 0.12, 0.3, STEEL); k.box(this.X(bx + 1.55), FY + 1.45, bz - 2.4, 0.18, 0.12, 0.3, STEEL);
      k.box(this.X(bx - 1.55), FY + 1.45, bz + 2.4, 0.18, 0.12, 0.3, STEEL); k.box(this.X(bx + 1.55), FY + 1.45, bz + 2.4, 0.18, 0.12, 0.3, STEEL);
      k.box(this.X(bx - 1.55), FY + 1.45, bz - 2.4, 0.08, 0.1, 4.8, STEEL);
      k.box(this.X(bx + 1.55), FY + 1.45, bz - 2.4, 0.08, 0.1, 4.8, STEEL);
      if (bi === 0) {
        const cy = FY + 1.75;
        k.box(this.X(bx), cy, bz, 1.8, 0.55, 4.2, ORANGE, 0, 0, 4);
        k.box(this.X(bx), cy + 0.55, bz - 0.4, 1.6, 0.5, 2.0, 0x202428, 0, 0, 4);
        for (const wx of [-0.75, 0.75]) for (const wz of [-1.5, 1.5]) k.prism(this.X(bx + wx), cy - 0.15, bz + wz, 0.32, 0.2, 0x111214, 10);
      }
      r.solid(this.X(bx), FY, bz, 1.7, 0.45, 2.6);
      r.look(this.X(bx), FY, bz + 3.2, Math.PI);
    }
  }

  private buildCrates(r: Room) {
    const k = r.kit;
    for (let i = 0; i < 3; i++) { k.box(this.X(HW - 0.6), FY, this.Z(-4 + i * 2.2), 1.0, 2.6, 1.8, STEEL_D); }
    const geo = new THREE.BoxGeometry(0.62, 0.45, 0.5);
    const mat = new THREE.MeshStandardMaterial({ roughness: 0.7, metalness: 0.15, emissive: 0xff9a4a, emissiveIntensity: 0.12 });
    const inst = new THREE.InstancedMesh(geo, mat, 12);
    const dummy = new THREE.Object3D(); const col = new THREE.Color();
    let i = 0;
    for (let row = 0; row < 2; row++) for (let j = 0; j < 6; j++) {
      dummy.position.set(this.X(HW - 0.55), FY + 0.25 + row * 0.55, this.Z(-5.2 + j * 1.65));
      dummy.rotation.set(0, j % 2 ? 0.12 : -0.08, 0); dummy.scale.setScalar(1); dummy.updateMatrix();
      inst.setMatrixAt(i, dummy.matrix); inst.setColorAt(i, col.setHex([0x8a6a3a, 0x5c6a7a, 0x7a4a3a, 0x6a7a4a][i % 4])); i++;
    }
    inst.name = 'nightgarage-crates'; inst.instanceMatrix.needsUpdate = true;
    if (inst.instanceColor) inst.instanceColor.needsUpdate = true;
    r.group.add(inst);
    r.solid(this.X(HW - 0.6), FY, this.Z(0), 0.55, 1.3, 5.6);
  }

  private buildWelding(r: Room) {
    const k = r.kit; const wx = this.X(8.2), wz = this.Z(-4.4);
    k.box(wx, FY, wz, 1.6, 0.95, 1.0, STEEL_D);
    k.box(wx, FY + 0.95, wz, 1.7, 0.05, 1.1, STEEL);
    k.lump(wx - 0.3, FY + 1.0, wz, 0.22, 0.3, 0.22, 0xe8e8e8, 0, 1.6);
    k.lump(wx + 0.35, FY + 1.0, wz + 0.15, 0.18, 0.15, 0.18, AMBER, 0, 2.0);
    for (let i = 0; i < 5; i++) k.box(wx - 0.5 + i * 0.25, FY + 1.05, wz - 0.3, 0.16, 0.08, 0.3, [RED, YELLOW, STEEL, ORANGE, CREAM][i]);
    k.box(this.X(6.6), FY, wz + 1.2, 0.4, 1.1, 0.4, 0x111214);
    r.solid(wx, FY, wz, 0.85, 0.5, 0.55);
  }

  private buildCage(r: Room) {
    const k = r.kit; const cxp = this.cagePos.x, czp = this.cagePos.z;
    k.box(cxp, FY, czp, 3.2, 0.12, 1.6, STEEL_D);
    for (const dx of [-1.5, 0, 1.5]) for (const dz of [-0.7, 0.7]) k.box(cxp + dx, FY, czp + dz, 0.08, 1.9, 0.08, STEEL);
    k.box(cxp, FY + 1.9, czp, 3.2, 0.08, 1.6, STEEL);
    for (let i = 0; i < 6; i++) { k.box(cxp - 1.3 + i * 0.52, FY + 0.5, czp + (i % 2 ? -0.35 : 0.35), 0.36, 0.4, 0.34, [0x8a6a3a, 0x5c6a7a, 0x7a4a3a, 0x6a7a4a, STEEL, RED][i]); }
    k.box(cxp - 1.6, FY + 1.1, czp, 0.08, 1.6, 0.08, YELLOW);
    k.box(cxp + 1.6, FY + 1.1, czp, 0.08, 1.6, 0.08, YELLOW);
    r.solid(cxp, FY, czp, 1.6, 1.0, 0.8);
    r.look(cxp, FY, czp + 1.4, Math.PI);
  }

  private buildBench(r: Room) {
    const k = r.kit; const bx = this.benchPos.x, bz = this.benchPos.z;
    k.box(bx, FY, bz, 3.4, 0.08, 1.2, STEEL_D);
    for (const dx of [-1.5, 1.5]) for (const dz of [-0.45, 0.45]) k.box(bx + dx, FY, bz + dz, 0.09, 0.8, 0.09, STEEL_D);
    k.box(bx - 0.8, FY + 0.08, bz, 0.6, 0.3, 0.4, 0x202428);
    k.box(bx + 0.2, FY + 0.08, bz, 0.5, 0.22, 0.35, AMBER, 0, 1.0);
    k.box(bx + 1.1, FY + 0.08, bz, 0.4, 0.18, 0.3, RED);
    k.lump(bx - 0.2, FY + 0.1, bz + 0.25, 0.12, 0.06, 0.12, CREAM, 0, 0.8);
    k.box(bx + 1.7, FY, bz, 0.14, 1.6, 0.14, STEEL_D);
    k.box(bx + 1.7, FY + 1.6, bz, 0.5, 0.12, 0.5, YELLOW, 0, 0.6);
    r.solid(bx, FY, bz, 1.7, 0.45, 0.6);
    r.look(bx, FY, bz - 1.4, 0);
  }

  private person(def: typeof MODELS.man, female: boolean, x: number, z: number, yaw: number, clip: 'idle' | 'walk', kind: Person['kind']) {
    const m = new CharacterModel(def);
    m.applyLook(randomLook('casual', female, () => 0.2 + this.people.length * 0.11));
    m.object.position.set(x, FY, z);
    m.object.rotation.y = yaw;
    m.object.visible = false;
    this.room.group.add(m.object);
    m.whenReady.then(() => m.play(clip, 0)).catch(() => {});
    this.people.push({ model: m, phase: this.people.length * 1.37, kind });
    return m;
  }

  private buildPeople() {
    this.person(MODELS.man, false, this.X(-7.5), this.Z(-1.0), Math.PI / 2, 'idle', 'mechanic');
    this.person(MODELS.man, false, this.X(-3.5), this.Z(-1.0), -Math.PI / 2, 'idle', 'apprentice');
    this.person(MODELS.woman, true, this.X(5.2), this.Z(3.0), 0.4, 'idle', 'customer');
    this.person(MODELS.man, false, this.X(6.4), this.Z(4.0), -0.5, 'walk', 'customer');
  }

  private tickRoom(t: number, dt: number) {
    const open = this.open();
    for (const p of this.people) {
      p.model.object.visible = open;
      if (!open) continue;
      p.model.update(dt);
      const o = p.model.object;
      if (p.kind === 'mechanic') o.rotation.y = Math.PI / 2 + Math.sin(t * 2.2 + p.phase) * 0.25;
      else if (p.kind === 'apprentice') o.rotation.y = -Math.PI / 2 + Math.sin(t * 1.6 + p.phase) * 0.3;
      else o.rotation.y += Math.sin(t * 0.4 + p.phase) * 0.003;
    }
    if (this.signMat) this.signMat.emissiveIntensity = 1.1 + this.game.gfx.night * 0.5 + Math.sin(t * 3) * 0.08;
  }

  private show(title: string, mark: boolean) {
    this.pTitle.textContent = title; this.pMark.style.display = mark ? 'block' : 'none';
    this.panel.style.display = 'block'; this.hint.style.opacity = '0';
  }
  private endMode(pay: boolean) {
    if (this.mode === 'repair') {
      if (pay) {
        let gain = 180 + Math.round(170 * (this.mLeft / SHIFT_TIME));
        if (this.game.time < this.bonusUntil) gain = Math.round(gain * 1.1);
        this.game.bus.emit('cash', { amount: gain, reason: 'nightgarage repair shift' });
        this.game.bus.emit('toast', { big: 'ALL SIX JOBS DONE', small: `Shift done in ${Math.round(SHIFT_TIME - this.mLeft)} s - +${gain} dollars` });
      } else this.game.bus.emit('toast', { big: 'SHIFT ENDED', small: 'No pay - the jobs stay broken' });
    }
    this.mode = 'none'; this.lastBody = ''; this.panel.style.display = 'none';
  }

  private updateRepair(dt: number) {
    this.mLeft -= dt;
    if (this.game.input.pressed('KeyA')) this.sel = (this.sel + 2) % 3;
    if (this.game.input.pressed('KeyD')) this.sel = (this.sel + 1) % 3;
    const nearBay = this.liftSpots.some((s) => this.dist(s.x, s.z) < 2.6);
    if (nearBay && this.game.input.down('KeyE')) {
      this.holdT += dt;
      if (this.holdT >= 2) {
        this.holdT = 0;
        if (this.sel === this.targets[this.idx]) {
          this.idx++; this.repaired++;
          if (this.idx >= JOBS) { this.endMode(true); return; }
        } else {
          this.game.shake += 0.01;
          this.game.bus.emit('toast', { big: 'WRONG PART', small: `That job needs ${PARTS[this.targets[this.idx]]} - reset` });
        }
      }
    } else this.holdT = Math.max(0, this.holdT - dt * 2);
    const body = `JOB ${this.idx + 1}/${JOBS} - needs ${PARTS[this.targets[this.idx]]} (A/D pick: ${PARTS[this.sel]}${this.sel === this.targets[this.idx] ? ' OK' : ''}) - hold E ${Math.round(this.holdT * 50)}% - ${Math.max(0, Math.ceil(this.mLeft))} s left`;
    if (body !== this.lastBody) { this.pBody.textContent = body; this.lastBody = body; }
    this.pFill.style.width = `${(this.idx / JOBS * 100).toFixed(1)}%`;
    this.pMark.style.left = `${(this.holdT / 2 * 100).toFixed(1)}%`;
    if (this.mLeft <= 0 && this.mode === 'repair') this.endMode(false);
  }

  private updateTune(dt: number) {
    this.tuneT += this.tuneDir * dt * 0.85;
    if (this.tuneT > 1) { this.tuneT = 1; this.tuneDir = -1; }
    if (this.tuneT < 0) { this.tuneT = 0; this.tuneDir = 1; }
    if (this.game.input.pressed('KeyE')) {
      if (this.tuneT >= 0.42 && this.tuneT <= 0.58) {
        this.tuneHits++;
        this.game.bus.emit('toast', { big: 'TUNE HIT', small: `${this.tuneHits}/3 - engine sings` });
        if (this.tuneHits >= 3) {
          let v: { health: number } | null = this.game.player.vehicle;
          if (!v) { let bd = 15; for (const c of this.game.vehicles) { const d = c.position.distanceTo(this.game.player.position); if (d < bd && !c.destroyed) { bd = d; v = c; } } }
          if (v) { v.health = 100; this.game.bus.emit('toast', { big: 'CLEAN TUNE', small: 'Vehicle repaired to full health' }); }
          else this.game.bus.emit('toast', { big: 'CLEAN TUNE', small: 'No vehicle near enough to repair' });
          this.mode = 'none'; this.panel.style.display = 'none'; return;
        }
      } else {
        this.tuneMisses++;
        if (this.tuneMisses >= 3) {
          this.game.bus.emit('toast', { big: 'ROUGH TUNE', small: '15 dollars gone - engine still groans' });
          this.mode = 'none'; this.panel.style.display = 'none';
        }
      }
    }
    const inGreen = this.tuneT >= 0.42 && this.tuneT <= 0.58;
    const body = `TUNE ${this.tuneHits}/3 HITS - misses ${this.tuneMisses}/3 - ${inGreen ? 'PRESS E NOW - GREEN' : 'wait for the green zone'}`;
    if (body !== this.lastBody) { this.pBody.textContent = body; this.lastBody = body; }
    this.pFill.style.width = `${(this.tuneT * 100).toFixed(1)}%`;
    this.pMark.style.left = `${(this.tuneT * 100).toFixed(1)}%`;
  }

  private buyPartRun() {
    if (this.game.time < this.cageReady) return;
    if (this.game.player.cash < 10) { this.game.bus.emit('toast', { big: 'NOT ENOUGH CASH', small: 'Part run costs 10 dollars' }); return; }
    this.game.bus.emit('cash', { amount: -10, reason: 'nightgarage part run' });
    this.game.player.health = Math.min(100, this.game.player.health + 10);
    this.bonusUntil = this.game.time + 600;
    this.cageReady = this.game.time + 30;
    this.game.bus.emit('toast', { big: 'PART RUN DONE', small: '+10 HP and +10% repair pay for 10 min' });
  }

  private startTune() {
    if (this.game.player.cash < 15) { this.game.bus.emit('toast', { big: 'NOT ENOUGH CASH', small: 'A tune costs 15 dollars' }); return; }
    this.game.bus.emit('cash', { amount: -15, reason: 'nightgarage tune' });
    this.mode = 'tune'; this.tuneT = 0; this.tuneDir = 1; this.tuneHits = 0; this.tuneMisses = 0;
    this.startX = this.benchPos.x; this.startZ = this.benchPos.z;
    this.show('WORKBENCH TUNE', true);
  }

  update(dt: number) {
    const p = this.game.player.position;
    this.visible = this.room.group.visible;
    if (Math.hypot(p.x - CX, p.z - CZ) < 150) this.game.frameBlips.push({ x: CX, z: CZ, color: '#ff9a4a' });
    const dim = !this.open();
    if (dim !== this.dimmed) {
      this.dimmed = dim;
      if (this.kitMat) this.kitMat.color.setScalar(dim ? 0.35 : 1);
    }
    if (this.mode !== 'none') {
      if (!this.open() || Math.hypot(p.x - this.startX, p.z - this.startZ) > 8) { this.endMode(false); return; }
      if (this.mode === 'repair') this.updateRepair(dt); else this.updateTune(dt);
      return;
    }
    if (Math.hypot(p.x - CX, p.z - CZ) > 600 || this.game.player.vehicle) { this.hint.style.opacity = '0'; return; }
    if (!this.open()) {
      this.hint.textContent = 'MIDNIGHT OIL - OPEN 20:00-05:00';
      this.hint.style.opacity = Math.hypot(p.x - CX, p.z - CZ) < 60 ? '1' : '0';
      return;
    }
    const nearBay = this.liftSpots.find((s) => this.dist(s.x, s.z) < 2.6);
    const nearCage = this.dist(this.cagePos.x, this.cagePos.z) < 2.6;
    const nearBench = this.dist(this.benchPos.x, this.benchPos.z) < 2.6;
    this.hint.textContent = nearBay ? 'E - Repair shift: fix 6 jobs, 180-350 dollars' : nearCage ? 'E - Part run: 10 dollars, +10 HP, +10% repair bonus' : nearBench ? 'E - Timing-bar tune: 15 dollars, repairs your vehicle' : '';
    this.hint.style.opacity = this.hint.textContent ? '1' : '0';
    if (!this.game.input.pressed('KeyE')) return;
    if (nearBay) {
      this.mode = 'repair'; this.mLeft = SHIFT_TIME; this.idx = 0; this.sel = 0; this.holdT = 0;
      this.startX = nearBay.x; this.startZ = nearBay.z;
      this.targets = []; for (let i = 0; i < JOBS; i++) this.targets.push(Math.floor(Math.random() * 3));
      this.show('REPAIR SHIFT', true); this.pBody.textContent = 'Fix 6 jobs in order';
    } else if (nearCage) this.buyPartRun();
    else if (nearBench) this.startTune();
  }
}

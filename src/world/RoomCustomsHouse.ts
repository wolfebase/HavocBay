/**
 * S176 — The Bayline Customs House: 24 x 14 m walk-in inspection hall at block
 * centre (-451, -205), north door at (-451, -213) facing -z. Room / INTERIORS
 * pattern (id 'customs'). Conveyor line with 4 X-ray scanners, manifest desk,
 * coffee counter and holding cage; 2 inspectors, 1 manifest clerk and 8 dockers.
 * DO: E at the manifest desk for a 5-minute inspection shift (8 crates in order,
 * A/D to pick genuine / contraband, hold E 2 s to scan); E at the yard crate
 * stack for a 3-hit timing-bar smuggle run; E at the coffee counter for a
 * 5-dollar coffee (+10 HP). Open 07:00-19:00, scanner lamps glow at night.
 * Procedural only; crates one InstancedMesh, hall one merged kit. debug() for
 * the on-air test.
 */
import * as THREE from 'three';
import { mats } from '../render/Mats';
import type { Game, System } from '../core/Game';
import { charge } from '../core/Wallet';
import { Room, doorMaterial, pane, glowPanel, INTERIORS } from './Interiors';
import { DressKit, sharedDressMaterial } from './DressKit';
import { roomShell } from './RoomShell';
import { canvasTex } from './Materials';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = -451, CZ = -205;
const W = 24, D = 14, FY = 0.18, H = 3.6;
const HW = W / 2, HD = D / 2;
const STEEL = 0xb8c0c8, STEEL_D = 0x6a747c, DARK = 0x2a2c30, CREAM = 0xd8cfb8;
const WOOD = 0x8a6844, WOOD_D = 0x5e452c, GREEN = 0x37d67a, AMBER = 0xffb347;
const CRATE_COLS = [0x8a6a44, 0x6a5a3a, 0x9a7a4a, 0x5e5a52, 0xa88a5a, 0x746a4a];
const SCANNERS = [-9, -6, -3, 0];
const DESK = { x: CX, z: CZ + 4.4 };
const COFFEE = { x: CX - 9, z: CZ + 4.6 };
const YARD = { x: CX - 6, z: CZ - 9.5 };

interface Person { model: CharacterModel; phase: number; kind: 'clerk' | 'inspector' | 'docker'; home: { x: number; z: number; yaw: number }; }
interface Shift { idx: number; done: number; pick: number; hold: number; timer: number; truth: number; }
interface Smuggle { hits: number; misses: number; marker: number; dir: number; hitHold: number; missHold: number; cool: number; }

export class RoomCustomsHouse implements System {
  private room!: Room;
  private hint: HTMLDivElement;
  private panel: HTMLDivElement;
  private pTitle: HTMLDivElement;
  private pBody: HTMLDivElement;
  private pFill: HTMLDivElement;
  private signMat!: THREE.MeshStandardMaterial;
  private kitMat: THREE.MeshStandardMaterial | null = null;
  private people: Person[] = [];
  private highlight!: THREE.Mesh;
  private highlightMat!: THREE.MeshStandardMaterial;
  private shift: Shift | null = null;
  private smuggle: Smuggle | null = null;
  private coffeeCd = 0;
  private smuggleLockUntil = 0;
  private visible = false;
  private dimmed = false;

  constructor(private game: Game) {
    (game as any).customs = this;
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffe9a8;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    this.panel = document.createElement('div');
    this.panel.style.cssText = 'position:fixed;left:50%;bottom:132px;transform:translateX(-50%);width:440px;background:rgba(20,26,18,.93);border:1px solid #37d67a;border-radius:10px;padding:12px 16px;color:#c8ffe0;font-family:Rajdhani,sans-serif;z-index:35;display:none;box-shadow:0 0 26px rgba(55,214,122,.3)';
    this.pTitle = document.createElement('div');
    this.pTitle.style.cssText = 'font-size:22px;font-weight:800;letter-spacing:2px;color:#7dffb0;text-align:center';
    this.pBody = document.createElement('div');
    this.pBody.style.cssText = 'font-size:16px;text-align:center;margin-top:4px;min-height:22px';
    this.pFill = document.createElement('div');
    this.pFill.style.cssText = 'height:100%;width:0%;background:linear-gradient(90deg,#37d67a,#c8ffe0)';
    const bar = document.createElement('div');
    bar.style.cssText = 'position:relative;height:14px;margin-top:10px;background:#14241a;border:1px solid #37d67a;border-radius:7px;overflow:hidden';
    bar.append(this.pFill);
    this.panel.append(this.pTitle, this.pBody, bar);
    (document.getElementById('ui') ?? document.body).appendChild(this.panel);
    this.build();
    this.buildPeople();
  }

  debug() {
    return {
      active: this.open(), visible: this.visible, x: CX, z: CZ,
      dockers: this.people.filter((p) => p.kind === 'docker').length,
      inspecting: this.shift ? this.shift.idx : 0, shift: !!this.shift, smuggle: !!this.smuggle,
      tod: +this.game.gfx.timeOfDay.toFixed(2),
    };
  }

  private X(u: number) { return CX + u; }
  private Z(v: number) { return CZ + v; }
  private open() { const h = this.game.gfx.timeOfDay; return h >= 7 && h < 19; }
  private dist(x: number, z: number) { const p = this.game.player.position; return Math.hypot(p.x - x, p.z - z); }

  private build() {
    const root = new THREE.Group(); root.name = 'customs-root'; this.game.gfx.scene.add(root);
    const r = new Room('Bayline Customs House', this.game.world, root, 0xd8ffe8);
    this.room = r;
    const k = r.kit;
    for (let i = 0; i < 24; i++) for (let j = 0; j < 14; j++) {
      k.box(this.X(-HW + 0.5 + i), FY, this.Z(-HD + 0.5 + j), 1, 0.02, 1, (i + j) % 2 ? 0x7a7c80 : 0x8e9094, 0, 0, 4);
    }
    k.box(CX, FY, this.Z(HD), W, H, 0.15, CREAM); r.solid(CX, FY, this.Z(HD), HW, H / 2, 0.08);
    for (const s of [-1, 1]) { k.box(this.X(s * HW), FY, CZ, 0.15, H, D, CREAM); r.solid(this.X(s * HW), FY, CZ, 0.08, H / 2, HD); }
    k.box(this.X(-8), FY, this.Z(-HD), 8, H, 0.15, CREAM); k.box(this.X(8), FY, this.Z(-HD), 8, H, 0.15, CREAM);
    k.box(CX, FY + 2.6, this.Z(-HD), 4.4, H - 2.6, 0.15, CREAM);
    r.solid(this.X(-8), FY, this.Z(-HD), 4, H / 2, 0.08); r.solid(this.X(8), FY, this.Z(-HD), 4, H / 2, 0.08);
    r.solid(CX, FY + 2.6, this.Z(-HD), 2.2, (H - 2.6) / 2, 0.08);
    for (const s of [-1, 1]) {
      k.box(this.X(s * 4.6), FY, this.Z(-HD), 2.4, 1.1, 0.15, CREAM);
      k.box(this.X(s * 4.6), FY + 2.5, this.Z(-HD), 2.4, H - 2.5, 0.15, CREAM);
      pane(r.ext, this.X(s * 4.6), FY + 1.1, this.Z(-HD), 2.4, 1.4, 0.03, 'customs-glass');
      r.window(this.X(s * 4.6), FY + 1.8, this.Z(-HD), 0, -1, 1.2);
      r.impostor(glowPanel(this.X(s * 4.6), FY + 1.1, this.Z(-HD - 0.25), 2.4, 1.4, 0.02, 0xd8ffe8, 'customs-impostor'));
    }
    r.ceiling(CX - HW, CZ - HD, CX + HW, CZ + HD, FY + H, 0xe8e6e0, true);
    for (const u of [-8, 0, 8]) for (const v of [-4, 3]) r.panel(this.X(u), FY + H, this.Z(v), 1.6, 0.7, 4.4);
    // Conveyor line along the west, belt + rollers + 4 X-ray scanner arches.
    const bz = this.Z(-3.2);
    k.box(this.X(-4.5), FY, bz, 10.4, 0.85, 1.2, STEEL_D);
    k.box(this.X(-4.5), FY + 0.85, bz, 10.4, 0.06, 1.1, 0x3a3d40);
    for (let i = 0; i < 10; i++) k.prism(this.X(-9.2 + i), FY + 0.9, bz, 0.28, 0.03, STEEL, 10);
    for (const s of [-1, 1]) k.box(this.X(-4.5), FY + 0.95, bz + s * 0.62, 10.4, 0.08, 0.05, STEEL, 0, 0.8);
    r.solid(this.X(-4.5), FY, bz, 5.2, 0.45, 0.6);
    for (const u of SCANNERS) {
      for (const s of [-1, 1]) k.box(this.X(u + s * 0.65), FY, bz, 0.12, 2.4, 0.12, STEEL);
      k.box(this.X(u), FY + 2.35, bz, 1.5, 0.18, 0.14, STEEL_D);
      k.box(this.X(u + 0.72), FY + 1.6, bz, 0.06, 0.7, 0.04, 0x10301c, 0, 1.6);
      k.box(this.X(u - 0.72), FY + 1.6, bz, 0.06, 0.7, 0.04, 0x10301c, 0, 1.6);
      k.box(this.X(u), FY + 2.5, bz, 0.5, 0.08, 0.08, GREEN, 0, 1.8);
      r.lamp(this.X(u), FY + 2.2, bz, 3.4);
      r.solid(this.X(u), FY, bz, 0.8, 1.2, 0.15);
    }
    // Highlight crate riding the conveyor while a shift runs.
    this.highlightMat = mats.unique({ color: WOOD, emissive: 0xff8a2a, emissiveIntensity: 0.9, roughness: 0.7 });
    this.highlight = new THREE.Mesh(new THREE.BoxGeometry(1.05, 0.85, 1.05), this.highlightMat);
    this.highlight.position.set(this.X(SCANNERS[0]), FY + 1.35, bz); this.highlight.visible = false; this.highlight.name = 'customs-shift-crate';
    r.group.add(this.highlight);
    // Manifest desk (south centre) + coffee counter (south-west).
    k.box(CX, FY, this.Z(5.2), 6.4, 1.05, 0.9, WOOD_D); k.box(CX, FY + 1.05, this.Z(5.2), 6.6, 0.06, 1.0, WOOD);
    for (let i = 0; i < 4; i++) k.box(this.X(-2.4 + i * 1.6), FY + 1.12, this.Z(5.2), 0.9, 0.03, 0.6, 0xf0ead8, 0, 0.4);
    k.box(this.X(-2.4), FY + 1.12, this.Z(5.2), 0.5, 0.3, 0.4, STEEL); r.solid(CX, FY, this.Z(5.2), 3.2, 0.52, 0.45);
    k.box(this.X(-9), FY, this.Z(5.2), 3.6, 1.0, 0.9, STEEL_D); k.box(this.X(-9), FY + 1.0, this.Z(5.2), 3.7, 0.06, 1.0, STEEL);
    k.box(this.X(-9.6), FY + 1.06, this.Z(5.2), 0.6, 0.55, 0.5, DARK); k.lump(this.X(-9.6), FY + 1.4, this.Z(5.2), 0.1, 0.08, 0.1, AMBER, 0, 1.6);
    r.solid(this.X(-9), FY, this.Z(5.2), 1.8, 0.5, 0.45);
    // Holding cage, east side: frame + bars + gate.
    k.box(this.X(10.4), FY, this.Z(1), 0.12, 2.4, 4.4, STEEL_D); k.box(this.X(10.4), FY + 2.35, this.Z(1), 0.12, 0.15, 4.4, STEEL_D);
    for (let i = 0; i <= 6; i++) k.box(this.X(10.4), FY, this.Z(-1.2 + i * 0.72), 0.05, 2.3, 0.05, STEEL);
    k.box(this.X(8.6), FY, this.Z(1), 0.1, 2.4, 0.1, STEEL_D);
    r.solid(this.X(10.4), FY, this.Z(1), 0.1, 1.2, 2.2);
    // Crate stacks inside: one InstancedMesh, deterministic west / south rows.
    const spots: [number, number, number][] = [];
    for (const v of [-1, 1, 3, 5]) for (let h = 0; h < 2; h++) spots.push([-10.6, h, v]);
    for (let u = -7; u <= 7; u += 2) for (let h = 0; h < 2; h++) if (Math.abs(u) > 4) spots.push([u, h, 6.1]);
    const crates = new THREE.InstancedMesh(new THREE.BoxGeometry(1.05, 0.95, 1.05), mats.std({ roughness: 0.8, metalness: 0.05 }), spots.length);
    const dummy = new THREE.Object3D(); const col = new THREE.Color();
    spots.forEach((s, i) => {
      dummy.position.set(this.X(s[0]), FY + 0.48 + s[1] * 1.0, this.Z(s[2])); dummy.rotation.y = (i % 3) * 0.04; dummy.scale.setScalar(1); dummy.updateMatrix();
      crates.setMatrixAt(i, dummy.matrix); crates.setColorAt(i, col.setHex(CRATE_COLS[i % CRATE_COLS.length]));
    });
    crates.name = 'customs-crates'; crates.instanceMatrix.needsUpdate = true;
    if (crates.instanceColor) crates.instanceColor.needsUpdate = true;
    r.group.add(crates);
    r.look(CX, FY, this.Z(4.2), Math.PI); r.look(this.X(-9), FY, this.Z(4.4), Math.PI);
    r.door('swing', CX, FY, this.Z(-HD), 0, -1, 2.6, 2.6, doorMaterial(), STEEL);
    r.tick = (t, dt) => this.tickRoom(t, dt);
    r.finish(new THREE.Vector3(CX - HW, FY, CZ - HD), new THREE.Vector3(CX + HW, FY + H, CZ + HD),
      { x: CX, y: FY, z: this.Z(5.9), yaw: Math.PI }, { x: CX, z: this.Z(-HD), nx: 0, nz: -1, dist: 35 });
    const entry = INTERIORS.find((e) => e.name === 'Bayline Customs House'); if (entry) entry.id = 'customs';
    this.room.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh && !this.kitMat && m.name.startsWith('interior-')) this.kitMat = m.material as THREE.MeshStandardMaterial; });
    // Exterior: roof parapet, sign and the yard crate stacks north of the door.
    const ex = new DressKit(256);
    ex.box(CX, FY + H, CZ, W + 0.3, 0.12, D + 0.3, 0x4a4238);
    for (const s of [-1, 1]) { ex.box(this.X(s * (HW + 0.05)), FY + H + 0.12, CZ, 0.2, 0.45, D + 0.3, STEEL_D); ex.box(CX, FY + H + 0.12, this.Z(s * (HD + 0.05)), W + 0.3, 0.45, 0.2, STEEL_D); }
    for (const u of [-7, -4, -1, 2, 5]) for (let h = 0; h < 2; h++) {
      ex.box(this.X(u), FY + h, this.Z(-9.6 - (h ? 0.3 : 0)), 1.3, 1.0, 1.3, CRATE_COLS[(u + 9) % CRATE_COLS.length]);
      ex.box(this.X(u + 0.2), FY + h, this.Z(-10.4), 1.2, 1.0, 1.2, CRATE_COLS[(u + 11) % CRATE_COLS.length]);
    }
    roomShell(r, ex, 0xd8cfb8, false, 1);
    ex.flush(r.ext, 'customs-shell', sharedDressMaterial(), 420, true);
    const signTex = canvasTex(760, 88, (g) => {
      g.fillStyle = '#0e1a12'; g.fillRect(0, 0, 760, 88);
      g.font = 'bold 42px Rajdhani, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.shadowColor = '#37d67a'; g.shadowBlur = 16; g.fillStyle = '#d8ffe8'; g.fillText('BAYLINE CUSTOMS', 380, 46);
    });
    this.signMat = mats.unique({ map: signTex, emissive: 0xffffff, emissiveIntensity: 1.2, roughness: 0.4 }); this.signMat.emissiveMap = signTex;
    const sign = new THREE.Mesh(new THREE.PlaneGeometry(13, 1.5), this.signMat);
    sign.position.set(CX, FY + H + 0.65, this.Z(-HD) - 0.12); sign.rotation.y = Math.PI; sign.name = 'customs-sign'; r.ext.add(sign);
  }

  private person(female: boolean, x: number, z: number, yaw: number, kind: Person['kind']) {
    const m = new CharacterModel(female ? MODELS.woman : MODELS.man);
    m.applyLook(randomLook('worker', female, () => 0.2 + this.people.length * 0.17));
    m.object.position.set(x, FY, z); m.object.rotation.y = yaw; m.object.visible = false;
    this.room.group.add(m.object);
    m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
    this.people.push({ model: m, phase: this.people.length * 1.37, kind, home: { x, z, yaw } });
  }

  private buildPeople() {
    this.person(false, CX, this.Z(5.9), Math.PI, 'clerk');
    this.person(false, this.X(-9), this.Z(-2.2), Math.PI, 'inspector');
    this.person(true, this.X(-3), this.Z(-2.2), Math.PI, 'inspector');
    const docks: [boolean, number, number, number][] = [
      [true, -7.5, -1.4, Math.PI / 2], [false, -4.5, 0.5, -Math.PI / 2], [true, 3, -1.2, Math.PI],
      [false, 6, 0.8, -Math.PI / 2], [true, 8.6, -1.6, -Math.PI / 2], [false, -10.6, -0.4, Math.PI / 2],
      [true, 2, 3.4, 0], [false, -5.5, 3.4, 0],
    ];
    for (const d of docks) this.person(d[0], this.X(d[1]), this.Z(d[2]), d[3], 'docker');
  }

  private tickRoom(t: number, dt: number) {
    const open = this.open();
    const near = Math.hypot(this.game.player.position.x - CX, this.game.player.position.z - CZ) < 600;
    for (const p of this.people) {
      p.model.object.visible = open;
      if (!open || !near) continue;
      p.model.update(dt);
      p.model.object.rotation.y = p.home.yaw + Math.sin(t * 0.4 + p.phase) * (p.kind === 'docker' ? 0.3 : 0.08);
      if (p.kind === 'docker') p.model.object.position.x = p.home.x + Math.sin(t * 0.2 + p.phase) * 0.25;
    }
  }

  private endShift() {
    const s = this.shift; this.shift = null; this.panel.style.display = 'none'; this.highlight.visible = false;
    if (!s) return;
    if (s.idx >= 8 && s.done >= 6) {
      const pay = Math.min(300, 150 + Math.round((s.done - 6) / 2 * 50) + Math.floor(Math.random() * 41));
      this.game.bus.emit('cash', { amount: pay, reason: 'customs inspection shift' });
      this.game.bus.emit('toast', { big: 'SHIFT COMPLETE', small: `${s.done}/8 crates right - ${pay} dollars` });
    } else {
      this.game.bus.emit('toast', { big: 'SHIFT FAILED', small: `Only ${s.done}/8 crates right - no payout` });
    }
  }

  private updateShift(dt: number) {
    const s = this.shift!; s.timer -= dt;
    if (s.timer <= 0) { this.game.bus.emit('toast', { big: 'SHIFT TIME UP', small: 'The next lorry is already waiting' }); this.endShift(); return; }
    if (this.game.input.pressed('KeyA')) s.pick = 0;
    if (this.game.input.pressed('KeyD')) s.pick = 1;
    const near = this.dist(DESK.x, DESK.z) < 2.6;
    if (near && this.game.input.down('KeyE')) s.hold += dt; else s.hold = Math.max(0, s.hold - dt * 2);
    if (s.hold >= 2) {
      s.hold = 0;
      const correct = s.pick === s.truth;
      if (correct) s.done++;
      else if (s.truth === 1) {
        this.game.bus.emit('crime', { kind: 'customs-missed-contraband', heat: 100, position: this.game.player.position.clone() });
        this.game.bus.emit('toast', { big: 'CONTRABAND MISSED!', small: 'That crate was contraband - +1 star' });
      }
      s.idx++;
      if (s.idx >= 8) { this.endShift(); return; }
      s.truth = Math.random() < 0.45 ? 1 : 0;
      this.highlight.position.x = this.X(SCANNERS[s.idx % SCANNERS.length]);
    }
    this.highlightMat.emissiveIntensity = 0.7 + Math.sin(this.game.time * 6) * 0.35;
    this.pTitle.textContent = 'INSPECTION SHIFT';
    this.pBody.textContent = `Crate ${s.idx + 1}/8 · A = GENUINE · D = CONTRABAND · picked: ${s.pick ? 'CONTRABAND' : 'GENUINE'} · hold E 2 s to scan · ${Math.ceil(s.timer)} s left`;
    this.panel.style.display = 'block'; this.pFill.style.width = `${Math.min(100, s.hold / 2 * 100)}%`;
  }

  private endSmuggle(ok: boolean) {
    const s = this.smuggle; this.smuggle = null; this.panel.style.display = 'none';
    if (!s) return;
    if (ok) {
      const pay = 200 + Math.floor(Math.random() * 201);
      this.game.bus.emit('cash', { amount: pay, reason: 'crate swap' });
      this.game.bus.emit('toast', { big: 'CRATE SWAPPED', small: `${pay} dollars - nobody saw a thing` });
    } else {
      this.smuggleLockUntil = this.game.time + 600;
      this.game.bus.emit('toast', { big: 'CAUGHT SWAPPING', small: 'Cooling off for 10 minutes' });
    }
  }

  private updateSmuggle(dt: number) {
    const s = this.smuggle!;
    if (this.dist(YARD.x, YARD.z) > 2.6) { this.smuggle = null; this.panel.style.display = 'none'; return; }
    s.marker += s.dir * dt * 1.3;
    if (s.marker > 1) { s.marker = 1; s.dir = -1; } if (s.marker < 0) { s.marker = 0; s.dir = 1; }
    const inGreen = s.marker >= 0.42 && s.marker <= 0.58;
    s.cool = Math.max(0, s.cool - dt);
    if (this.game.input.down('KeyE') && s.cool <= 0) {
      if (inGreen) { s.hitHold += dt; s.missHold = 0; if (s.hitHold >= 0.5) { s.hits++; s.hitHold = 0; s.cool = 0.3; } }
      else { s.missHold += dt; s.hitHold = 0; if (s.missHold >= 0.4) { s.misses++; s.missHold = 0; s.cool = 0.3; } }
    } else { s.hitHold = Math.max(0, s.hitHold - dt * 2); s.missHold = 0; }
    if (s.hits >= 3) { this.endSmuggle(true); return; }
    if (s.misses >= 3) { this.endSmuggle(false); return; }
    this.pTitle.textContent = 'CRATE SWAP';
    this.pBody.textContent = `Hits ${s.hits}/3 · misses ${s.misses}/3 · marker ${Math.round(s.marker * 100)}% · hold E in the green (42-58%)`;
    this.panel.style.display = 'block'; this.pFill.style.width = `${inGreen ? 100 : 0}%`;
  }

  update(dt: number) {
    const p = this.game.player.position;
    this.visible = this.room.group.visible;
    if (Math.hypot(p.x - CX, p.z - CZ) < 150) this.game.frameBlips.push({ x: CX, z: CZ, color: '#37d67a' });
    this.coffeeCd = Math.max(0, this.coffeeCd - dt);
    if (this.signMat) this.signMat.emissiveIntensity = 1.1 + this.game.gfx.night * 0.6;
    const dim = !this.open();
    if (dim !== this.dimmed) { this.dimmed = dim; if (this.kitMat) this.kitMat.color.setScalar(dim ? 0.3 : 1); }
    if (this.shift) { this.updateShift(dt); return; }
    if (this.smuggle) { this.updateSmuggle(dt); return; }
    if (Math.hypot(p.x - CX, p.z - CZ) > 600 || this.game.player.vehicle) { this.hint.style.opacity = '0'; return; }
    if (!this.open()) {
      this.hint.textContent = 'BAYLINE CUSTOMS - CLOSED (07:00-19:00)';
      this.hint.style.opacity = Math.hypot(p.x - CX, p.z - CZ) < 60 ? '1' : '0'; return;
    }
    const nearDesk = this.dist(DESK.x, DESK.z) < 2.6;
    const nearCoffee = this.dist(COFFEE.x, COFFEE.z) < 2.4;
    const nearYard = this.dist(YARD.x, YARD.z) < 2.6;
    if (nearCoffee) {
      this.hint.textContent = 'E — Coffee · 5 dollars · +10 HP';
      this.hint.style.opacity = '1';
      if (this.game.input.pressed('KeyE')) {
        if (this.coffeeCd > 0) this.game.bus.emit('toast', { big: 'COFFEE', small: 'Still brewing - wait a moment' });
        else if (this.game.player.cash < 5) this.game.bus.emit('toast', { big: 'COFFEE', small: 'A coffee is 5 dollars' });
        else { this.coffeeCd = 30; charge(this.game, 5, 'coffee'); this.game.player.health = Math.min(100, this.game.player.health + 10); this.game.bus.emit('toast', { big: 'COFFEE', small: 'Hot, strong, +10 HP' }); }
      }
    } else if (nearDesk) {
      this.hint.textContent = 'E — Inspection shift · 8 crates · 150-300 dollars';
      this.hint.style.opacity = '1';
      if (this.game.input.pressed('KeyE')) {
        this.shift = { idx: 0, done: 0, pick: 0, hold: 0, timer: 300, truth: Math.random() < 0.45 ? 1 : 0 };
        this.highlight.position.x = this.X(SCANNERS[0]); this.highlight.visible = true;
        this.game.bus.emit('toast', { big: 'INSPECTION SHIFT', small: 'A/D: genuine / contraband - hold E 2 s to scan' });
      }
    } else if (nearYard) {
      this.hint.textContent = 'E — Swap a crate · 200-400 dollars if clean';
      this.hint.style.opacity = '1';
      if (this.game.input.pressed('KeyE')) {
        if (this.game.time < this.smuggleLockUntil) this.game.bus.emit('toast', { big: 'COOLING OFF', small: 'The inspectors are still watching the yard' });
        else { this.smuggle = { hits: 0, misses: 0, marker: 0, dir: 1, hitHold: 0, missHold: 0, cool: 0 }; this.game.bus.emit('toast', { big: 'CRATE SWAP', small: 'Hold E in the green 3 times' }); }
      }
    } else this.hint.style.opacity = '0';
  }
}

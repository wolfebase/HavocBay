/**
 * S31 — Ironworks Gym: an 18 x 12 m walk-in gym at block centre (-123, 41) in Midline,
 * north door on the wall at z=35 facing -z. Built on the Room / INTERIORS pattern (id 'gym'),
 * so InteriorLife opens the door and portal-culls the room. Inside: 6 treadmills along the
 * west wall, 8 dumbbell racks along the east wall, 2 squat racks, a hanging punching bag, a
 * free-weights floor with benches, a juice counter, a trainer and 4 patrons (2 treadmill
 * walkers, 2 bench-press lifters on 4 s cycles). Real play: E at a treadmill starts a 60 s
 * run minigame (hold W, alternate A/D on the beat marker — 1 dollar per 100 m), E at the
 * bag starts a 30 s punch-combo counter (3 alternating inputs per hit, every 5 hits = 25
 * dollars), E at the juice counter buys a 15 dollar shake (full health, +20% max health for
 * 10 min). Open 05:00-23:00; the neon sign stays lit at night while the interior dims.
 * debug() for the on-air test.
 */
import * as THREE from 'three';
import type { Game, System } from '../core/Game';
import { Room, doorMaterial, pane, glowPanel } from './Interiors';
import { DressKit, sharedDressMaterial } from './DressKit';
import { roomShell } from './RoomShell';
import { canvasTex } from './Materials';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { mats } from '../render/Mats';

const CX = -123, CZ = 41;
const W = 18, D = 12, FY = 0.18, H = 3.6;
const STEEL = 0x8a9096, DARK = 0x1e2024, ORANGE = 0xff6a1a, RED = 0xb0202a, RUBBER = 0x2a2c30, RUBBER2 = 0x22242a;
const SHAKE_PRICE = 15, SHAKE_MAX = 120, SHAKE_TIME = 600;
const RUN_TIME = 60, PUNCH_TIME = 30, BEAT = 0.55;

interface Person { model: CharacterModel; baseY: number; phase: number; kind: 'trainer' | 'tread' | 'bench'; }

export class RoomGym implements System {
  private room!: Room;
  private hint: HTMLDivElement;
  private panel: HTMLDivElement;
  private pTitle: HTMLDivElement;
  private pBody: HTMLDivElement;
  private pBar: HTMLDivElement;
  private pFill: HTMLDivElement;
  private pMark: HTMLDivElement;
  private signMat!: THREE.MeshStandardMaterial;
  private kitMat: THREE.MeshStandardMaterial | null = null;
  private people: Person[] = [];
  private patrons: CharacterModel[] = [];
  private bagPivot = new THREE.Group();
  private bagSway = 0;
  private bagVel = 0;
  private treadmills: { x: number; z: number }[] = [];
  private bagPos = { x: CX + 6, z: CZ - 3.4 };
  private juicePos = { x: CX + 6.5, z: CZ + 4.2 };
  private workout: 'none' | 'run' | 'punch' = 'none';
  private wLeft = 0;
  private stamina = 100;
  private distance = 0;
  private speed = 2.5;
  private beatPhase = 0;
  private lastKey = '';
  private punchHits = 0;
  private punchSeq = 0;
  private punchLast = '';
  private startX = 0;
  private startZ = 0;
  private shakeUntil = 0;
  private shakeActive = false;
  private visible = false;
  private dimmed = false;
  private lastBody = '';

  constructor(private game: Game) {
    (game as any).gym = this;
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffd9b0;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;text-align:center';
    game.hud.region('bc').appendChild(this.hint);
    this.panel = document.createElement('div');
    this.panel.style.cssText = 'position:fixed;left:50%;bottom:132px;transform:translateX(-50%);width:420px;background:rgba(14,12,10,.92);border:1px solid #ff6a1a;border-radius:10px;padding:12px 16px;color:#ffe9d0;font-family:Rajdhani,sans-serif;z-index:35;display:none;box-shadow:0 0 26px rgba(255,106,26,.3)';
    this.pTitle = document.createElement('div');
    this.pTitle.style.cssText = 'font-size:22px;font-weight:800;letter-spacing:2px;color:#ffb36a;text-align:center';
    this.pBody = document.createElement('div');
    this.pBody.style.cssText = 'font-size:16px;text-align:center;margin-top:4px;min-height:22px';
    this.pBar = document.createElement('div');
    this.pBar.style.cssText = 'position:relative;height:14px;margin-top:10px;background:#2a2018;border:1px solid #ff6a1a;border-radius:7px;overflow:hidden';
    this.pFill = document.createElement('div');
    this.pFill.style.cssText = 'height:100%;width:100%;background:linear-gradient(90deg,#ff6a1a,#ffd76a)';
    this.pMark = document.createElement('div');
    this.pMark.style.cssText = 'position:absolute;top:-2px;bottom:-2px;width:4px;background:#fff;box-shadow:0 0 8px #fff;display:none';
    this.pBar.append(this.pFill, this.pMark);
    this.panel.append(this.pTitle, this.pBody, this.pBar);
    (document.getElementById('ui') ?? document.body).appendChild(this.panel);
    this.build();
    this.buildPeople();
  }

  debug() {
    return {
      active: this.open(), visible: this.visible, x: CX, z: CZ,
      patrons: this.patrons.length, workout: this.workout,
      distance: Math.round(this.distance), stamina: Math.round(this.stamina),
      hits: this.punchHits, shake: this.game.time < this.shakeUntil,
      tod: +this.game.gfx.timeOfDay.toFixed(2),
    };
  }

  private X(u: number) { return CX + u; }
  private Z(v: number) { return CZ + v; }
  private open() { const h = this.game.gfx.timeOfDay; return h >= 5 && h < 23; }
  private dist(x: number, z: number) { const p = this.game.player.position; return Math.hypot(p.x - x, p.z - z); }

  private build() {
    const root = new THREE.Group(); root.name = 'gym-root'; this.game.gfx.scene.add(root);
    const r = new Room('Gym', this.game.world, root, 0xffd9a0);
    this.room = r;
    const k = r.kit;
    const HW = W / 2, HD = D / 2;
    // rubber-tile floor + free-weights mat
    for (let i = 0; i < 30; i++) for (let j = 0; j < 20; j++)
      k.box(this.X(-HW + 0.3 + i * 0.6), FY, this.Z(-HD + 0.3 + j * 0.6), 0.6, 0.02, 0.6, (i + j) % 2 ? RUBBER : RUBBER2, 0, 0, 4);
    k.box(this.X(0.5), FY + 0.02, this.Z(0.8), 9, 0.03, 6, 0x3a1a14, 0, 0, 4);
    // south + side walls, north wall with door gap at u=0 and glass middles
    k.box(CX, FY, this.Z(HD), W, H, 0.15, 0x6a5a44);
    for (const s of [-1, 1]) {
      k.box(this.X(s * HW), FY, CZ, 0.15, H, D, 0x5a4c38);
      r.solid(this.X(s * HW), FY, CZ, 0.08, H / 2, HD);
      k.box(this.X(s * 5.6), FY, this.Z(-HD), 3.4, 1.05, 0.15, 0x4a3c2c);
      k.box(this.X(s * 5.6), FY + 2.55, this.Z(-HD), 3.4, H - 2.55, 0.15, 0x4a3c2c);
      k.box(this.X(s * 5.6), FY + 1.05, this.Z(-HD - 0.05), 3.4, 0.05, 0.05, ORANGE, 0, 1.4);
      r.window(this.X(s * 5.6), FY + 1.8, this.Z(-HD), 0, -1, 1.7);
      pane(r.ext, this.X(s * 5.6), FY + 1.05, this.Z(-HD), 3.4, 1.5, 0.03, 'gym-glass');
      r.impostor(glowPanel(this.X(s * 5.6), FY + 1.05, this.Z(-HD - 0.25), 3.4, 1.5, 0.02, 0xff8a3a, 'gym-impostor'));
      k.box(this.X(s * 3.7), FY, this.Z(-HD), 1.7, H, 0.15, 0x4a3c2c);
      k.box(this.X(s * 2.0), FY, this.Z(-HD), 1.8, H, 0.15, 0x4a3c2c);
      r.solid(this.X(s * 3.7), FY, this.Z(-HD), 0.85, H / 2, 0.08);
      r.solid(this.X(s * 2.0), FY, this.Z(-HD), 0.9, H / 2, 0.08);
      r.solid(this.X(s * 5.6), FY, this.Z(-HD), 1.7, H / 2, 0.08);
    }
    r.solid(CX, FY, this.Z(HD), HW, H / 2, 0.08);
    k.box(CX, FY + 2.55, this.Z(-HD), 2.2, H - 2.55, 0.15, 0x4a3c2c);
    r.solid(CX, FY + 2.55, this.Z(-HD), 1.1, (H - 2.55) / 2, 0.08);
    r.ceiling(CX - HW, CZ - HD, CX + HW, CZ + HD, FY + H, 0xd8d2c8, true);
    for (const u of [-7, -3, 1, 5, 8]) for (const v of [-3.5, 3.5]) r.panel(this.X(u), FY + H, this.Z(v), 1.4, 0.7, 4.4);
    for (const [u, v] of [[-6, 0], [0, -4], [3, 4]] as [number, number][]) r.pendant(this.X(u), FY + H, this.Z(v), 0.5, 0x2a2c30, 3.4);
    // ---- 6 treadmills along the west wall ----
    for (let i = 0; i < 6; i++) {
      const x = this.X(-8.1), z = this.Z(-4.4 + i * 1.75);
      this.treadmills.push({ x: x + 0.9, z });
      k.box(x, FY, z, 1.6, 0.22, 1.1, DARK);
      k.box(x, FY + 0.22, z, 1.3, 0.04, 0.9, 0x14161a, 0, 0.6);
      k.box(x + 0.72, FY + 0.22, z - 0.42, 0.08, 0.9, 0.9, STEEL);
      k.box(x + 0.72, FY + 1.12, z - 0.42, 0.1, 0.06, 1.0, ORANGE, 0, 1.2);
      k.box(x + 0.45, FY + 0.9, z - 0.42, 0.35, 0.02, 0.7, 0xd8dde2, 0, 0.8);
      r.solid(x, FY, z, 0.8, 0.12, 0.55);
      r.look(x + 1.1, FY, z, Math.PI / 2);
    }
    // ---- 8 dumbbell racks along the east wall ----
    for (let i = 0; i < 8; i++) {
      const x = this.X(8.15), z = this.Z(-4.6 + (i % 4) * 2.4), row = Math.floor(i / 4);
      k.box(x, FY, z, 0.55, 0.75, 1.3, STEEL);
      k.box(x, FY + 0.75, z, 0.6, 0.05, 1.35, DARK);
      for (let d = 0; d < 4; d++) {
        const dz = -0.48 + d * 0.32;
        k.box(x - 0.42, FY + 0.8, z + dz, 0.3, 0.16, 0.08, [0x222428, 0x8a9096, 0xffd76a, 0xff5a3a][d]);
        k.box(x + 0.42, FY + 0.8, z + dz, 0.3, 0.16, 0.08, [0x222428, 0x8a9096, 0xffd76a, 0xff5a3a][d]);
        k.prism(x, FY + 0.88, z + dz, 0.025, 0.2, STEEL, 6);
      }
      if (row) k.box(x, FY + 0.45, z, 0.06, 0.5, 1.3, ORANGE, 0, 0.7);
      r.solid(x, FY, z, 0.3, 0.38, 0.65);
    }
    // ---- 2 squat racks + free weights ----
    for (const u of [-4.6, -1.2]) {
      const x = this.X(u), z = this.Z(-3.4);
      for (const s of [-1, 1]) {
        k.box(x + s * 0.9, FY, z, 0.14, 2.1, 0.14, STEEL);
        k.box(x + s * 0.9, FY, z + 0.35, 0.14, 0.5, 0.14, STEEL);
        k.box(x + s * 0.9, FY + 1.55, z, 0.14, 0.06, 0.9, ORANGE, 0, 1.0);
      }
      k.box(x, FY + 1.55, z, 2.1, 0.06, 0.06, STEEL);
      for (const s of [-1, 1]) { k.prism(x + s * 1.05, FY + 1.35, z, 0.24, 0.5, 0x2a2c30, 10); k.prism(x + s * 1.05, FY + 1.35, z, 0.28, 0.14, DARK, 10); }
      r.solid(x, FY, z, 1.0, 1.05, 0.4);
      r.look(x, FY, z + 0.9, Math.PI);
    }
    // benches with barbells (lifters sit here)
    const benches: [number, number][] = [[-3.2, 1.6], [1.2, 2.2]];
    for (const [u, v] of benches) {
      const x = this.X(u), z = this.Z(v);
      k.box(x, FY, z, 1.8, 0.35, 0.5, RUBBER);
      k.box(x, FY + 0.35, z, 1.9, 0.12, 0.55, 0xd8c8a8);
      for (const s of [-1, 1]) k.box(x + s * 0.8, FY, z, 0.08, 0.35, 0.4, STEEL);
      k.box(x, FY + 0.75, z, 2.0, 0.05, 0.05, STEEL);
      for (const s of [-1, 1]) { k.prism(x + s * 1.0, FY + 0.5, z, 0.26, 0.5, RED, 10); k.prism(x + s * 1.0, FY + 0.5, z, 0.3, 0.12, DARK, 10); }
      r.solid(x, FY, z, 0.95, 0.24, 0.28);
      r.seat(x, FY, z, 0);
    }
    // loose dumbbells + plates on the free-weights floor
    for (let i = 0; i < 8; i++) {
      const x = this.X(-5.5 + (i % 4) * 2.2), z = this.Z(0.6 + Math.floor(i / 4) * 2.4);
      k.box(x, FY, z, 0.55, 0.14, 0.14, STEEL);
      for (const s of [-1, 1]) k.prism(x + s * 0.3, FY, z, 0.16, 0.22, [0x222428, 0x8a9096][i % 2], 10);
    }
    // ---- punching bag on a steel frame ----
    const bx = this.bagPos.x, bz = this.bagPos.z;
    for (const s of [-1, 1]) { k.box(bx + s * 1.1, FY, bz, 0.12, 2.3, 0.12, STEEL); k.box(bx + s * 1.1, FY, bz + 0.3, 0.12, 0.4, 0.12, STEEL); }
    k.box(bx, FY + 2.3, bz, 2.3, 0.12, 0.12, STEEL);
    k.box(bx, FY + 2.3, bz + 0.3, 2.3, 0.12, 0.12, STEEL);
    r.solid(bx, FY, bz, 1.15, 1.15, 0.15);
    this.bagPivot.position.set(bx, FY + 2.3, bz);
    const cord = new THREE.Mesh(new THREE.BoxGeometry(0.04, 0.35, 0.04), mats.std({ color: 0x222222, roughness: 0.8 }));
    cord.position.y = -0.17; this.bagPivot.add(cord);
    const bag = new THREE.Mesh(new THREE.CapsuleGeometry(0.26, 0.85, 4, 10), mats.std({ color: 0xb0202a, roughness: 0.55 }));
    bag.position.y = -0.72; bag.name = 'gym-punchbag'; this.bagPivot.add(bag);
    const cap = new THREE.Mesh(new THREE.CylinderGeometry(0.27, 0.27, 0.1, 10), mats.std({ color: 0x222222, roughness: 0.6 }));
    cap.position.y = -0.3; this.bagPivot.add(cap);
    r.group.add(this.bagPivot);
    r.look(bx, FY, bz + 1.2, Math.PI);
    // ---- juice counter along the south wall ----
    const jx = this.juicePos.x, jz = this.juicePos.z;
    k.box(jx, FY, jz, 4.2, 1.0, 0.8, 0x2e5a2a);
    k.box(jx, FY + 1.0, jz, 4.4, 0.06, 0.95, 0xd8c8a8);
    k.box(jx - 1.4, FY + 1.06, jz, 0.7, 0.55, 0.5, 0x2a2c30);
    k.box(jx - 1.4, FY + 1.61, jz, 0.72, 0.06, 0.52, ORANGE, 0, 1.2);
    for (let i = 0; i < 4; i++) k.lump(jx + 0.1 + i * 0.55, FY + 1.06, jz - 0.1, 0.12, 0.24, 0.12, [0xff7a3a, 0x7ae83a, 0xff5a8a, 0xffd76a][i], 0, 1.4);
    k.box(jx + 1.55, FY + 1.06, jz, 0.5, 0.4, 0.4, 0x1a6a9a);
    k.box(jx + 1.55, FY + 1.46, jz, 0.52, 0.04, 0.42, 0x7fe8ff, 0, 1.5);
    r.solid(jx, FY, jz, 2.1, 0.5, 0.4);
    r.look(jx, FY, jz - 1.3, Math.PI);
    r.door('swing', CX, FY, this.Z(-HD), 0, -1, 2.2, 2.5, doorMaterial(), 0xff6a1a);
    r.tick = (t, dt) => this.tickRoom(t, dt);
    r.finish(new THREE.Vector3(CX - HW, FY, CZ - HD), new THREE.Vector3(CX + HW, FY + H, CZ + HD),
      { x: jx, y: FY, z: jz - 1.0, yaw: Math.PI }, { x: CX, z: this.Z(-HD), nx: 0, nz: -1, dist: 35 });
    this.room.group.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh && !this.kitMat && m.name.startsWith('interior-Gym@')) this.kitMat = m.material as THREE.MeshStandardMaterial;
    });
    // exterior shell + neon sign (always lit)
    const ex = new DressKit(256);
    ex.box(CX, FY + H, CZ, W + 0.3, 0.12, D + 0.3, 0x3a352c);
    for (const s of [-1, 1]) { ex.box(this.X(s * (HW + 0.05)), FY + H + 0.12, CZ, 0.2, 0.45, D + 0.3, ORANGE); ex.box(CX, FY + H + 0.12, this.Z(s * (HD + 0.05)), W + 0.3, 0.45, 0.2, ORANGE); }
    roomShell(r, ex, 0xa88a5e, false, 2);
    ex.flush(r.ext, 'gym-shell', sharedDressMaterial(), 420, true);
    const signTex = canvasTex(640, 80, (g) => {
      g.fillStyle = '#1a0e06'; g.fillRect(0, 0, 640, 80);
      g.font = 'bold 44px Rajdhani, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.shadowColor = '#ff6a1a'; g.shadowBlur = 16; g.fillStyle = '#ffe2c8'; g.fillText('IRONWORKS', 320, 42);
    });
    this.signMat = new THREE.MeshStandardMaterial({ map: signTex, emissiveMap: signTex, emissive: 0xffffff, emissiveIntensity: 1.3, roughness: 0.4 });
    const sign = new THREE.Mesh(new THREE.PlaneGeometry(9, 1.12), this.signMat);
    sign.position.set(CX, FY + H + 0.62, this.Z(-HD) - 0.12); sign.name = 'gym-sign';
    sign.rotation.y = Math.PI; r.ext.add(sign);
  }

  private person(def: typeof MODELS.man, female: boolean, x: number, z: number, yaw: number, clip: 'idle' | 'walk' | 'sit', kind: Person['kind']): CharacterModel {
    const m = new CharacterModel(def);
    m.applyLook(randomLook('worker', female, () => 0.2 + this.people.length * 0.11));
    m.object.position.set(x, FY, z);
    m.object.rotation.y = yaw;
    m.object.visible = false;
    this.room.group.add(m.object);
    m.whenReady.then(() => m.play(clip, 0)).catch(() => {});
    this.people.push({ model: m, baseY: FY, phase: this.people.length * 1.37, kind });
    return m;
  }

  private buildPeople() {
    // trainer by the squat racks, 2 treadmill walkers, 2 bench-press lifters
    this.person(MODELS.man, false, this.X(-3), this.Z(-2.2), 0.4, 'idle', 'trainer');
    this.person(MODELS.woman, true, this.X(-7.35), this.Z(-2.6), Math.PI / 2, 'walk', 'tread');
    this.person(MODELS.man, false, this.X(-7.35), this.Z(-0.85), Math.PI / 2, 'walk', 'tread');
    this.person(MODELS.man, false, this.X(-3.2), this.Z(1.6), Math.PI, 'sit', 'bench');
    this.person(MODELS.woman, true, this.X(1.2), this.Z(2.2), Math.PI, 'sit', 'bench');
    this.patrons = this.people.slice(1).map((p) => p.model);
  }

  private tickRoom(t: number, dt: number) {
    const open = this.open();
    for (const p of this.people) {
      p.model.object.visible = open;
      if (!open) continue;
      p.model.update(dt);
      const o = p.model.object;
      if (p.kind === 'tread') o.position.y = FY + Math.abs(Math.sin(t * 5 + p.phase)) * 0.03;
      else if (p.kind === 'bench') { // 4 s press cycle: dip, drive up, rest
        const cyc = (t + p.phase) % 4;
        o.position.y = FY - (cyc < 1.2 ? cyc / 1.2 : cyc < 2.4 ? 2.4 - cyc : 0) * 0.07;
      } else o.rotation.y = 0.4 + Math.sin(t * 0.5 + p.phase) * 0.25;
    }
    // punching-bag spring sway
    this.bagVel += (-this.bagSway * 9 - this.bagVel * 1.6) * dt;
    this.bagSway += this.bagVel * dt;
    this.bagPivot.rotation.z = this.bagSway;
    this.bagPivot.rotation.x = this.bagSway * 0.35;
  }

  private endWorkout(pay: boolean) {
    if (this.workout === 'run' && pay) {
      const gain = Math.floor(this.distance / 100);
      if (gain > 0) {
        this.game.bus.emit('cash', { amount: gain, reason: 'gym run' });
        this.game.bus.emit('toast', { big: 'RUN COMPLETE', small: `${Math.round(this.distance)} m in 60 s: +${gain} dollars` });
      } else this.game.bus.emit('toast', { big: 'RUN OVER', small: `Only ${Math.round(this.distance)} m — no payout yet` });
    }
    if (this.workout === 'punch' && pay && this.punchHits > 0)
      this.game.bus.emit('toast', { big: 'PUNCH OUT', small: `${this.punchHits} hits landed. Keep the combo going!` });
    this.workout = 'none'; this.lastBody = '';
    this.panel.style.display = 'none';
  }

  private updateRun(dt: number) {
    this.wLeft -= dt;
    this.beatPhase += dt / BEAT;
    const holdW = this.game.input.down('KeyW');
    let key = '';
    if (this.game.input.pressed('KeyA')) key = 'A'; else if (this.game.input.pressed('KeyD')) key = 'D';
    const inWindow = this.beatPhase % 1 > 0.34 && this.beatPhase % 1 < 0.66;
    if (holdW) this.stamina = Math.max(0, this.stamina - dt * 2.6);
    else this.stamina = Math.min(100, this.stamina + dt * 5);
    if (key) {
      if (inWindow && key !== this.lastKey) { this.speed = Math.min(7.5, this.speed + 0.9); this.stamina = Math.max(0, this.stamina - 2); }
      else if (key === this.lastKey) { this.speed = Math.max(2, this.speed - 1.2); this.stamina = Math.max(0, this.stamina - 6); }
      else this.speed = Math.max(2, this.speed - 0.4);
      this.lastKey = key;
    } else this.speed = Math.max(2, this.speed - dt * 2.2);
    if (!holdW) this.speed = Math.max(2, this.speed - dt * 3);
    this.distance += this.speed * dt * (this.stamina > 0 ? 1 : 0.4);
    const body = `HOLD W · alternate A/D on the white tick — ${Math.round(this.distance)} m · ${Math.max(0, Math.ceil(this.wLeft))} s left`;
    if (body !== this.lastBody) { this.pBody.textContent = body; this.lastBody = body; }
    this.pFill.style.width = `${this.stamina.toFixed(1)}%`;
    this.pMark.style.left = `${((this.beatPhase % 1) * 100).toFixed(1)}%`;
    if (this.wLeft <= 0) this.endWorkout(true);
  }

  private updatePunch(dt: number) {
    this.wLeft -= dt;
    let key = '';
    if (this.game.input.pressed('KeyA')) key = 'A'; else if (this.game.input.pressed('KeyD')) key = 'D';
    if (key) {
      if (key === this.punchLast) this.punchSeq = 0;
      else {
        this.punchSeq++;
        if (this.punchSeq >= 3) {
          this.punchHits++; this.punchSeq = 0;
          this.bagVel += 2.4; this.game.shake += 0.006;
          if (this.punchHits % 5 === 0) {
            this.game.bus.emit('cash', { amount: 25, reason: 'gym punching bag' });
            this.game.bus.emit('toast', { big: 'COMBO!', small: `${this.punchHits} hits — +25 dollars` });
          }
        }
      }
      this.punchLast = key;
    }
    const pips = '●'.repeat(this.punchSeq) + '○'.repeat(3 - this.punchSeq);
    const body = `Alternate A/D — ${pips} · ${this.punchHits} hits · ${Math.max(0, Math.ceil(this.wLeft))} s left (5 hits = 25 dollars)`;
    if (body !== this.lastBody) { this.pBody.textContent = body; this.lastBody = body; }
    this.pFill.style.width = `${(this.wLeft / PUNCH_TIME * 100).toFixed(1)}%`;
    if (this.wLeft <= 0) this.endWorkout(true);
  }

  update(dt: number) {
    const p = this.game.player.position;
    this.visible = this.room.group.visible;
    if (Math.hypot(p.x - CX, p.z - CZ) < 150) this.game.frameBlips.push({ x: CX, z: CZ, color: '#ff6a1a' });
    this.signMat.emissiveIntensity = 1.1 + this.game.gfx.night * 0.4;
    // closed at night: dim the interior paint (aGlow panels keep glowing, sign stays lit)
    const dim = !this.open();
    if (dim !== this.dimmed) {
      this.dimmed = dim;
      if (this.kitMat) this.kitMat.color.setScalar(dim ? 0.32 : 1);
    }
    // protein-shake buff expiry
    if (this.shakeActive && this.game.time >= this.shakeUntil) {
      this.shakeActive = false;
      (this.game.player as any).maxHealth = 100;
      if (this.game.player.health > 100) this.game.player.health = 100;
    }
    if (this.workout !== 'none') {
      if (Math.hypot(p.x - this.startX, p.z - this.startZ) > 7 || !this.open()) { this.endWorkout(false); this.hint.style.opacity = '0'; return; }
      if (this.game.input.pressed('KeyE')) { this.endWorkout(true); this.hint.style.opacity = '0'; return; }
      if (this.workout === 'run') this.updateRun(dt); else this.updatePunch(dt);
      return;
    }
    if (Math.hypot(p.x - CX, p.z - CZ) > 600 || this.game.player.vehicle) { this.hint.style.opacity = '0'; return; }
    const open = this.open();
    if (!open) {
      this.hint.textContent = 'IRONWORKS — CLOSED (05:00-23:00)';
      this.hint.style.opacity = Math.hypot(p.x - CX, p.z - CZ) < 60 ? '1' : '0';
      return;
    }
    let nearTread = false;
    for (const t of this.treadmills) if (this.dist(t.x, t.z) < 2.3) { nearTread = true; break; }
    const nearBag = this.dist(this.bagPos.x, this.bagPos.z + 1.2) < 2.4;
    const nearJuice = this.dist(this.juicePos.x, this.juicePos.z - 1.2) < 2.4;
    this.hint.textContent = nearTread ? 'E — 60 s run: hold W, alternate A/D on the beat' : nearBag ? 'E — 30 s punch combo: alternate A/D' : nearJuice ? `E — Protein shake · ${SHAKE_PRICE} dollars · full health +20% max health` : '';
    this.hint.style.opacity = this.hint.textContent ? '1' : '0';
    if (!this.game.input.pressed('KeyE')) return;
    if (nearTread) {
      this.workout = 'run'; this.wLeft = RUN_TIME; this.stamina = 100; this.distance = 0; this.speed = 2.5; this.beatPhase = 0; this.lastKey = '';
      this.startX = p.x; this.startZ = p.z;
      this.pTitle.textContent = 'TREADMILL SPRINT'; this.pMark.style.display = 'block';
      this.panel.style.display = 'block'; this.hint.style.opacity = '0';
    } else if (nearBag) {
      this.workout = 'punch'; this.wLeft = PUNCH_TIME; this.punchHits = 0; this.punchSeq = 0; this.punchLast = '';
      this.startX = p.x; this.startZ = p.z;
      this.pTitle.textContent = 'PUNCHING BAG'; this.pMark.style.display = 'none';
      this.panel.style.display = 'block'; this.hint.style.opacity = '0';
    } else if (nearJuice) {
      if (this.game.player.cash < SHAKE_PRICE) this.game.bus.emit('toast', { big: 'JUICE BAR', small: `A shake is ${SHAKE_PRICE} dollars` });
      else {
        this.game.bus.emit('cash', { amount: -SHAKE_PRICE, reason: 'protein shake' });
        this.game.player.health = SHAKE_MAX;
        (this.game.player as any).maxHealth = SHAKE_MAX;
        this.shakeUntil = this.game.time + SHAKE_TIME; this.shakeActive = true;
        this.game.bus.emit('toast', { big: 'SHAKE DOWN', small: 'Full health, +20% max health for 10 min' });
      }
    }
  }
}

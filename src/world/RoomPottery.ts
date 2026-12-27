/**
 * S236 — Clay & Kiln: a 20 x 12 m pottery studio at (244, -520), north door facing -z.
 * Built on the Room / INTERIORS pattern (id 'pottery'), so InteriorLife opens the door and portal-culls it.
 * Inside: 6 throwing wheels, 2 kilns with glowing firing doors, a glaze shelf, 4 drying racks of instanced
 * pots, a sales counter and a south garden terrace with 2 olive trees. Real play: E at a wheel for a
 * 3-minute throwing minigame (A/D wheel speed, hold E to centre, release in the green, then pick a glaze),
 * E at a kiln for a 4-minute firing shift (hold E at 6 marked pots in order), E at the counter for tea.
 * Open 09:00-21:00, kiln glow at night.
 */
import * as THREE from 'three';
import type { Game, System } from '../core/Game';
import { Room, doorMaterial, pane, glowPanel } from './Interiors';
import { DressKit, sharedDressMaterial } from './DressKit';
import { roomShell } from './RoomShell';
import { mats } from '../render/Mats';
import { canvasTex } from './Materials';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = 244, CZ = -520;
const W = 20, D = 12, H = 3.4;
const CLAY = 0xc98a5a, CLAY2 = 0xa86f42, TERRA = 0xb45a33, PLASTER = 0xe6dcc4, WOOD = 0x8a5f38, WOOD2 = 0x6e4a2c, WOOD3 = 0xa87a4c;
const DARK = 0x2a2018, CREAM = 0xf4ecd8, BRICK = 0x8a4030, STEEL = 0x6a7078, LEAF = 0x5a7a3a, GOLD = 0xffd23f;
const TEA_PRICE = 8;
const WHEELS: [number, number][] = [[-7, -3.4], [-4.6, -3.4], [-2.2, -3.4], [2.2, -3.4], [4.6, -3.4], [7, -3.4]];
const RACKS: [number, number][] = [[-7.5, 3.6], [-4.5, 3.6], [-1.5, 3.6], [1.5, 3.6]];
const GLAZES = ['Terracotta', 'Seafoam', 'Midnight'];

interface Person { model: CharacterModel; baseY: number; phase: number; kind: 'thrower' | 'glazer' | 'browser' | 'carrier' | 'counter'; }

export class RoomPottery implements System {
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
  private wheelDiscs!: THREE.InstancedMesh;
  private kilnGlows: THREE.Mesh[] = [];
  private potMark = new THREE.Mesh(new THREE.TorusGeometry(0.7, 0.05, 8, 24), mats.basic({ color: 0xffd23f, transparent: true, opacity: 0.95 }));
  private visible = false;
  private dimmed = false;
  private lastBody = '';
  private teaCd = -1;
  private thrown = 0;
  private mode: 'none' | 'throw' | 'glaze' | 'firing' = 'none';
  private centres = 0; private needle = 0; private needleDir = 1; private speed = 1; private charge = 0; private wasE = false;
  private glazeSel = 0; private throwUntil = -1;
  private fireIdx = 0; private hold = 0; private fireUntil = -1;
  private wheelPos = { x: CX - 7, z: CZ - 3.4 };
  private kilnPos = { x: CX + 8.6, z: CZ - 1.2 };
  private counterPos = { x: CX + 3, z: CZ + 4.6 };
  private glazePos = { x: CX - 8.8, z: CZ - 1 };

  constructor(private game: Game) {
    (game as any).pottery = this;
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffe9b0;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    this.panel = document.createElement('div');
    this.panel.style.cssText = 'position:fixed;left:50%;bottom:132px;transform:translateX(-50%);width:480px;background:rgba(36,22,12,.94);border:1px solid #e8a04a;border-radius:10px;padding:12px 16px;color:#fff3d0;font-family:Rajdhani,sans-serif;z-index:35;display:none;box-shadow:0 0 26px rgba(232,160,74,.3)';
    this.pTitle = document.createElement('div');
    this.pTitle.style.cssText = 'font-size:22px;font-weight:800;letter-spacing:2px;color:#ffd23f;text-align:center';
    this.pBody = document.createElement('div');
    this.pBody.style.cssText = 'font-size:16px;text-align:center;margin-top:4px;min-height:22px;white-space:pre-line';
    this.pFill = document.createElement('div');
    this.pFill.style.cssText = 'height:100%;width:0%;background:linear-gradient(90deg,#e8a04a,#ff7a3a)';
    this.pMark = document.createElement('div');
    this.pMark.style.cssText = 'position:absolute;top:-2px;bottom:-2px;width:4px;background:#fff;box-shadow:0 0 8px #fff';
    const bar = document.createElement('div');
    bar.style.cssText = 'position:relative;height:14px;margin-top:10px;background:#2a1c08;border:1px solid #e8a04a;border-radius:7px;overflow:hidden';
    bar.append(this.pFill, this.pMark);
    this.panel.append(this.pTitle, this.pBody, bar);
    (document.getElementById('ui') ?? document.body).appendChild(this.panel);
    this.potMark.visible = false;
    this.game.gfx.scene.add(this.potMark);
    this.build();
    this.buildPeople();
  }

  debug() {
    return {
      active: this.open(), visible: this.visible, x: CX, z: CZ,
      customers: this.people.length - 1, thrown: this.thrown, mode: this.mode,
      centres: this.centres, speed: +this.speed.toFixed(2), glaze: this.mode === 'glaze' ? GLAZES[this.glazeSel] : null,
      firing: this.mode === 'firing' ? { idx: this.fireIdx, hold: +this.hold.toFixed(2) } : null,
      tod: +this.game.gfx.timeOfDay.toFixed(2),
    };
  }

  private X(u: number) { return CX + u; }
  private Z(v: number) { return CZ + v; }
  private open() { const h = this.game.gfx.timeOfDay; return h >= 9 && h < 21; }
  private dist(x: number, z: number) { const p = this.game.player.position; return Math.hypot(p.x - x, p.z - z); }
  private pay(amount: number, reason: string) { this.game.bus.emit('cash', { amount, reason }); }
  private toast(big: string, small: string) { this.game.bus.emit('toast', { big, small }); }

  private build() {
    const FY = 0;
    const root = new THREE.Group(); root.name = 'pottery-root'; this.game.gfx.scene.add(root);
    const r = new Room('Pottery', this.game.world, root, 0xffd9a0);
    this.room = r;
    const k = r.kit;
    const HW = W / 2, HD = D / 2;
    for (let i = 0; i < 33; i++) for (let j = 0; j < 20; j++)
      k.box(this.X(-HW + 0.3 + i * 0.6), FY, this.Z(-HD + 0.3 + j * 0.6), 0.6, 0.02, 0.6, (i + j) % 2 ? CLAY2 : CREAM, 0, 0, 4);
    for (const s of [-1, 1]) { // north wall with door gap at centre
      k.box(this.X(s * 5.75), FY, this.Z(-HD), 6.5, H, 0.15, PLASTER);
      r.solid(this.X(s * 5.75), FY, this.Z(-HD), 3.25, H / 2, 0.08);
    }
    k.box(CX, FY + 2.55, this.Z(-HD), 2.2, H - 2.55, 0.15, PLASTER);
    r.solid(CX, FY + 2.55, this.Z(-HD), 1.1, (H - 2.55) / 2, 0.08);
    k.box(CX, FY, this.Z(HD), W, H, 0.15, PLASTER);
    r.solid(CX, FY, this.Z(HD), HW, H / 2, 0.08);
    for (const s of [-1, 1]) {
      k.box(this.X(s * HW), FY, CZ, 0.15, H, D, PLASTER);
      r.solid(this.X(s * HW), FY, CZ, 0.08, H / 2, HD);
    }
    for (const [u, v, nx, nz] of [[-5.5, -HD, 0, -1], [5.5, -HD, 0, -1]] as const) { // north windows
      k.box(this.X(u), FY + 1.9, v, 2.2, 1.0, 0.1, WOOD2);
      k.box(this.X(u), FY + 1.9, v - 0.06, 2.0, 0.8, 0.05, 0xbfd8dd);
      r.window(this.X(u), FY + 1.9, v, nx, nz, 1.0);
      pane(r.ext, this.X(u), FY + 1.9, v - 0.1, 2.0, 0.8, 0.03, 'pottery-glass');
      r.impostor(glowPanel(this.X(u), FY + 1.9, v - 0.28, 2.0, 0.8, 0.02, 0xffc46a, 'pottery-impostor'));
    }
    r.ceiling(CX - HW, CZ - HD, CX + HW, CZ + HD, FY + H, 0xf4f2ee, false);
    for (const u of [-6, -2, 2, 6]) for (const v of [-3.4, 3.2]) r.pendant(this.X(u), FY + H, this.Z(v), 0.55, DARK, 4.0);
    // ---- throwing wheels: pedestals in the kit, spinning discs instanced ----
    const discGeo = new THREE.CylinderGeometry(0.28, 0.28, 0.05, 16);
    const discs = new THREE.InstancedMesh(discGeo, mats.std({ color: CLAY, roughness: 0.85 }), WHEELS.length);
    const m4 = new THREE.Matrix4();
    WHEELS.forEach(([u, v], i) => {
      k.box(this.X(u), FY, this.Z(v), 0.5, 0.85, 0.5, WOOD2);
      k.box(this.X(u), FY + 0.85, this.Z(v), 0.7, 0.06, 0.7, WOOD3);
      k.lump(this.X(u), FY + 0.95, this.Z(v), 0.09, 0.09, 0.09, 0xd8b898, 0, 0);
      discs.setMatrixAt(i, m4.makeTranslation(this.X(u), FY + 0.9, this.Z(v)));
      r.solid(this.X(u), FY, this.Z(v), 0.35, 0.45, 0.35);
      r.look(this.X(u), FY, this.Z(v + 1.0), Math.PI);
    });
    discs.instanceMatrix.needsUpdate = true; discs.name = 'pottery-wheels'; r.group.add(discs);
    this.wheelDiscs = discs;
    // ---- kilns on the east wall with glowing firing doors ----
    for (const v of [-3.6, 1.4]) {
      const x = this.X(9.2);
      k.box(x, FY, this.Z(v), 1.2, 1.7, 1.8, BRICK);
      k.box(x, FY + 1.7, this.Z(v), 1.3, 0.12, 1.9, DARK);
      const glow = new THREE.Mesh(new THREE.PlaneGeometry(0.7, 0.8), mats.unique({ color: 0x2a1000, emissive: 0xff6a18, emissiveIntensity: 1.4, roughness: 0.4 })); // pulsed below: own copy
      glow.position.set(x - 0.62, FY + 0.85, this.Z(v)); glow.rotation.y = -Math.PI / 2; glow.name = 'pottery-kiln-door';
      r.group.add(glow); this.kilnGlows.push(glow);
      k.lump(x - 0.65, FY + 1.85, this.Z(v), 0.18, 0.1, 0.18, 0xd8b898, 0, 0);
      r.solid(x, FY, this.Z(v), 0.6, 0.85, 0.9);
      r.look(x - 1.4, FY, this.Z(v), -Math.PI / 2);
    }
    // ---- glaze shelf on the west wall ----
    k.box(this.X(-9.65), FY + 1.0, CZ, 0.35, 0.06, 5.5, WOOD);
    k.box(this.X(-9.65), FY + 1.5, CZ, 0.35, 0.06, 5.5, WOOD);
    for (const s of [-1, 1]) k.box(this.X(-9.65), FY, this.Z(s * 2.5), 0.35, 1.55, 0.08, WOOD2);
    for (let i = 0; i < 9; i++) k.lump(this.X(-9.65), FY + 1.1 + (i % 2) * 0.5, this.Z(-2.2 + i * 0.55), 0.09, 0.13, 0.09, [TERRA, 0x4a9a8a, 0x2a3a6a, 0xd8c848, 0x9a4a7a][i % 5], 0, 0.4);
    r.solid(this.X(-9.65), FY, CZ, 0.2, 0.8, 2.8);
    r.look(this.X(-8.9), FY, CZ, Math.PI / 2);
    // ---- drying racks + instanced pots ----
    const potGeo = new THREE.CylinderGeometry(0.09, 0.12, 0.24, 10);
    const pots = new THREE.InstancedMesh(potGeo, mats.std({ roughness: 0.55 }), 24);
    const col = new THREE.Color();
    RACKS.forEach(([u, v], ri) => {
      k.box(this.X(u), FY, this.Z(v), 2.0, 0.06, 0.5, WOOD);
      for (const s of [-1, 1]) k.box(this.X(u + s * 0.95), FY, this.Z(v), 0.07, 0.85, 0.5, WOOD2);
      for (let i = 0; i < 6; i++) {
        const px = this.X(u - 0.75 + i * 0.3);
        pots.setMatrixAt(ri * 6 + i, m4.makeTranslation(px, FY + 0.72, this.Z(v)));
        pots.setColorAt(ri * 6 + i, col.setHSL(0.05 + ((ri * 6 + i) % 5) * 0.13, 0.55, 0.45 + ((ri * 6 + i) % 3) * 0.1));
        r.look(px, FY, this.Z(v - 0.7), Math.PI);
      }
      r.solid(this.X(u), FY, this.Z(v), 1.0, 0.45, 0.3);
    });
    pots.instanceMatrix.needsUpdate = true; if (pots.instanceColor) pots.instanceColor.needsUpdate = true;
    pots.name = 'pottery-pots'; r.group.add(pots);
    // ---- sales counter on the south wall ----
    k.box(this.X(3), FY, this.Z(5.2), 5.5, 1.05, 0.7, WOOD);
    k.box(this.X(3), FY + 1.05, this.Z(5.2), 5.7, 0.06, 0.8, WOOD3);
    for (let i = 0; i < 5; i++) k.lump(this.X(1.2 + i * 0.9), FY + 1.18, this.Z(5.2), 0.09, 0.1, 0.09, [TERRA, 0x4a9a8a, 0x2a3a6a, 0xd8c848, 0x9a4a7a][i], 0, 0.6);
    r.solid(this.X(3), FY, this.Z(5.2), 2.75, 0.53, 0.35);
    r.look(this.X(3), FY, this.Z(4.2), Math.PI);
    const menu = canvasTex(512, 300, (g) => {
      g.fillStyle = '#243028'; g.fillRect(0, 0, 512, 300);
      g.fillStyle = '#f4ecd8'; g.font = 'bold 34px Rajdhani, sans-serif'; g.textAlign = 'center';
      g.fillText('CLAY & KILN', 256, 48);
      g.font = '22px Rajdhani, sans-serif';
      g.fillText('Throw a pot: 3 centres', 256, 96);
      g.fillText('Glazes: terra, seafoam, midnight', 256, 126);
      g.fillText('Kiln shift 4 min = 120-250', 256, 176);
      g.fillText('Tea 8 - open 09:00-21:00', 256, 240);
    });
    const menuMesh = new THREE.Mesh(new THREE.PlaneGeometry(2.6, 1.5), mats.std({ map: menu, roughness: 0.9 }));
    menuMesh.position.set(this.X(-3), FY + 1.9, this.Z(-5.85)); menuMesh.name = 'pottery-menu'; r.group.add(menuMesh);
    r.door('swing', CX, FY, this.Z(-HD), 0, -1, 2.2, 2.5, doorMaterial(), WOOD3);
    r.tick = (t, dt) => this.tickRoom(t, dt);
    r.finish(new THREE.Vector3(CX - HW, FY, CZ - HD), new THREE.Vector3(CX + HW, FY + H, CZ + HD),
      { x: this.X(-8.9), y: FY, z: CZ, yaw: Math.PI / 2 },
      { x: CX, z: this.Z(-HD), nx: 0, nz: -1, dist: 35 });
    this.room.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh && !this.kitMat && m.name.startsWith('interior-Pottery@')) this.kitMat = m.material as THREE.MeshStandardMaterial; });
    // ---- exterior: roof shell, sign, south garden terrace with 2 olive trees ----
    const ex = new DressKit(256);
    for (const [u, v] of [[-9.6, -5.6], [9.6, -5.6], [-9.6, 5.6], [9.6, 5.6]] as [number, number][]) {
      ex.box(this.X(u), FY, this.Z(v), 0.3, H + 0.3, 0.3, WOOD2);
      ex.prism(this.X(u), FY + H + 0.3, this.Z(v), 0.34, 0.14, TERRA, 8);
    }
    ex.boxC(CX, FY + H + 0.46, CZ, W + 1.2, 0.22, D + 1.2, 0x6b4e2c, 0, 0, 0, 0.4);
    for (const s of [-1, 1]) {
      ex.boxC(CX, FY + H + 0.62, this.Z(s * (HD + 0.5)), W + 1.2, 0.55, 0.35, 0x7a5a30, 0, s * 0.32, 0, 0.3);
      ex.boxC(this.X(s * (HW + 0.5)), FY + H + 0.62, CZ, 0.35, 0.55, D + 1.2, 0x7a5a30, 0, 0, s * 0.32, 0, 0.3);
    }
    ex.box(this.X(0), FY, this.Z(8.2), 12, 0.14, 4.6, WOOD3); // terrace deck
    for (const u of [-4.5, 4.5]) {
      ex.prism(this.X(u), FY + 1.1, this.Z(8.2), 0.12, 2.2, 0x6a5138, 6);
      ex.lump(this.X(u), FY + 2.6, this.Z(8.2), 1.3, 0.9, 1.3, LEAF, 0, 0);
      ex.lump(this.X(u - 0.8), FY + 2.1, this.Z(8.2), 0.8, 0.6, 0.8, 0x6a8a42, 0, 0);
      ex.lump(this.X(u + 0.8), FY + 2.15, this.Z(8.2), 0.8, 0.6, 0.8, 0x6a8a42, 0, 0);
    }
    roomShell(r, ex, 0xd8b898, true, 3);
    ex.flush(r.ext, 'pottery-shell', sharedDressMaterial(), 420, true);
    const signTex = canvasTex(768, 96, (g) => {
      g.fillStyle = '#3a2412'; g.fillRect(0, 0, 768, 96);
      g.font = 'bold 52px Rajdhani, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.shadowColor = '#e8a04a'; g.shadowBlur = 16; g.fillStyle = '#ffe9b0'; g.fillText('CLAY & KILN', 384, 50);
    });
    this.signMat = new THREE.MeshStandardMaterial({ map: signTex, emissiveMap: signTex, emissive: 0xffffff, emissiveIntensity: 1.2, roughness: 0.4 });
    const sign = new THREE.Mesh(new THREE.PlaneGeometry(7, 0.9), this.signMat);
    sign.position.set(CX, FY + H + 1.15, this.Z(-HD) - 0.3); sign.rotation.y = Math.PI; sign.name = 'pottery-sign';
    r.ext.add(sign);
  }

  private person(def: typeof MODELS.man, female: boolean, u: number, v: number, yaw: number, clip: 'idle' | 'walk', kind: Person['kind']) {
    const m = new CharacterModel(def);
    m.applyLook(randomLook('beach', female, () => 0.3 + this.people.length * 0.13));
    m.object.position.set(this.X(u), 0, this.Z(v));
    m.object.rotation.y = yaw;
    m.object.visible = false;
    this.room.group.add(m.object);
    m.whenReady.then(() => m.play(clip, 0)).catch(() => {});
    this.people.push({ model: m, baseY: 0, phase: this.people.length * 1.31, kind });
    return m;
  }

  private buildPeople() {
    this.person(MODELS.man, false, -7, -2.4, Math.PI, 'idle', 'thrower');
    this.person(MODELS.woman, true, -8.9, CZ - CZ, Math.PI / 2, 'idle', 'glazer');
    this.person(MODELS.man, false, -4.5, 2.9, Math.PI, 'idle', 'browser');
    this.person(MODELS.woman, true, -1.5, 2.9, Math.PI, 'idle', 'browser');
    this.person(MODELS.man, false, 5, 3.6, -Math.PI / 2, 'walk', 'carrier');
    this.person(MODELS.woman, true, 3, 4.6, Math.PI, 'idle', 'counter');
  }

  private tickRoom(t: number, dt: number) {
    if (!this.open()) { for (const p of this.people) p.model.object.visible = false; return; }
    if (Math.hypot(this.game.player.position.x - CX, this.game.player.position.z - CZ) > 600) return;
    for (const p of this.people) {
      p.model.object.visible = true;
      p.model.update(dt);
      const o = p.model.object;
      if (p.kind === 'thrower') o.position.y = Math.abs(Math.sin(t * 2.2 + p.phase)) * 0.03;
      else if (p.kind === 'glazer') o.rotation.y = Math.PI / 2 + Math.sin(t * 0.9 + p.phase) * 0.3;
      else if (p.kind === 'carrier') { o.position.x = this.X(4.2 + Math.sin(t * 0.35 + p.phase) * 1.2); o.position.z = this.Z(3.2 + Math.cos(t * 0.28 + p.phase) * 0.6); }
      else o.rotation.y += Math.sin(t * 0.5 + p.phase) * 0.002;
    }
    const m4 = new THREE.Matrix4();
    for (let i = 0; i < WHEELS.length; i++) {
      const [u, v] = WHEELS[i];
      const spin = this.mode === 'throw' ? this.speed * 3 : 0.6;
      m4.makeRotationY(t * spin + i).setPosition(this.X(u), 0.9, this.Z(v));
      this.wheelDiscs.setMatrixAt(i, m4);
    }
    this.wheelDiscs.instanceMatrix.needsUpdate = true;
    const glow = 1.1 + Math.sin(t * 3.1) * 0.35 + this.game.gfx.night * 0.5;
    for (const g of this.kilnGlows) (g.material as THREE.MeshStandardMaterial).emissiveIntensity = glow;
  }

  private startThrow() {
    this.mode = 'throw'; this.centres = 0; this.needle = 0; this.needleDir = 1; this.speed = 1; this.charge = 0; this.wasE = false;
    this.throwUntil = this.game.time + 180;
    this.pTitle.textContent = 'THROWING - centre the clay 3 times';
    this.panel.style.display = 'block'; this.hint.style.opacity = '0';
    this.toast('THROWING!', 'A/D sets wheel speed - hold E to centre, release in the green zone');
  }

  private updateThrow(dt: number) {
    const eDown = this.game.input.down('KeyE');
    if (this.game.input.down('KeyA')) this.speed = Math.max(0.4, this.speed - dt * 0.6);
    if (this.game.input.down('KeyD')) this.speed = Math.min(1.8, this.speed + dt * 0.6);
    this.needle += this.needleDir * dt * (0.55 + this.speed * 0.5);
    if (this.needle >= 1) { this.needle = 1; this.needleDir = -1; }
    if (this.needle <= 0) { this.needle = 0; this.needleDir = 1; }
    if (eDown) this.charge = Math.min(1, this.charge + dt * 1.6);
    if (this.wasE && !eDown) { // released: judge the centre
      const inGreen = this.needle >= 0.42 && this.needle <= 0.58 && this.charge >= 0.5;
      if (inGreen) {
        this.centres++;
        this.toast('CENTRED!', `${this.centres}/3 - the clay holds its shape`);
        if (this.centres >= 3) { this.mode = 'glaze'; this.glazeSel = 0; this.pTitle.textContent = 'PICK A GLAZE'; this.toast('GLAZE IT!', 'A/D to pick a glaze, E to finish the pot'); }
      } else if (this.charge >= 0.5) this.toast('WOBBLY!', 'Needle or speed was off - keep the wheel near 1.0 and release in the green');
      this.charge = 0;
    }
    this.wasE = eDown;
    this.pFill.style.width = `${(this.charge * 100).toFixed(0)}%`;
    this.pMark.style.left = `${(this.needle * 100).toFixed(1)}%`;
    const body = this.mode === 'glaze' ? `Glaze: > ${GLAZES[this.glazeSel]} <  - A/D pick, E finish  (${Math.max(0, Math.ceil(this.throwUntil - this.game.time))} s left)` :
      `Centres ${this.centres}/3 - wheel speed ${this.speed.toFixed(2)} (A/D) - needle ${Math.round(this.needle * 100)}% - hold E, release in 42-58% - ${Math.max(0, Math.ceil(this.throwUntil - this.game.time))} s left`;
    if (body !== this.lastBody) { this.pBody.textContent = body; this.lastBody = body; }
    if (this.game.time >= this.throwUntil && this.mode === 'throw') { this.mode = 'none'; this.panel.style.display = 'none'; this.lastBody = ''; this.toast('TIME UP!', 'The clay dried - try another pot'); }
    if (this.mode === 'glaze') {
      if (this.game.input.pressed('KeyA')) this.glazeSel = (this.glazeSel + 2) % 3;
      if (this.game.input.pressed('KeyD')) this.glazeSel = (this.glazeSel + 1) % 3;
      if (this.game.input.pressed('KeyE')) {
        const pay = 30 + Math.round(Math.random() * 50) + Math.max(0, Math.round((this.throwUntil - this.game.time) / 30));
        this.pay(pay, `pottery ${GLAZES[this.glazeSel]} pot`); this.thrown++;
        this.mode = 'none'; this.panel.style.display = 'none'; this.lastBody = '';
        this.toast('POT SOLD!', `${GLAZES[this.glazeSel]} glaze - +${pay} dollars`);
      }
    }
  }

  private startFiring() {
    this.mode = 'firing'; this.fireIdx = 0; this.hold = 0;
    this.fireUntil = this.game.time + 240;
    this.potMark.visible = true; this.movePotMark();
    this.pTitle.textContent = 'FIRING SHIFT - load 6 pots in order';
    this.panel.style.display = 'block'; this.hint.style.opacity = '0';
    this.toast('FIRING SHIFT!', 'Hold E at each glowing pot for 2 s, in order - 4 minutes');
  }

  private movePotMark() {
    const [u, v] = RACKS[0];
    this.potMark.position.set(this.X(u + this.fireIdx * 0.3 - 0.75), 1.0, this.Z(v));
    this.potMark.rotation.x = Math.PI / 2;
  }

  private endFiring(paid: boolean) {
    this.mode = 'none'; this.potMark.visible = false; this.panel.style.display = 'none'; this.lastBody = '';
    if (paid) { const pay = 120 + Math.round(Math.random() * 130); this.pay(pay, 'kiln firing shift'); this.toast('KILNS LOADED!', `6 pots fired - +${pay} dollars`); }
    else this.toast('SHIFT OVER', `${this.fireIdx} of 6 pots loaded - no pay`);
  }

  private updateFiring(dt: number) {
    const [u, v] = RACKS[0];
    const px = this.X(u + this.fireIdx * 0.3 - 0.75);
    const d = this.dist(px, this.Z(v));
    if (d < 2.2 && this.game.input.down('KeyE')) this.hold += dt;
    else if (d > 2.4 && this.hold > 0) { this.hold = 0; this.toast('SLIPPED!', 'Pot slipped - hold E steady at the rack'); }
    else if (d >= 2.2) this.hold = 0;
    if (this.hold >= 2) {
      this.hold = 0;
      if (Math.random() < 0.22) { this.toast('CRACKED!', 'That pot cracked - try the next one'); this.fireIdx++; }
      else { this.fireIdx++; this.toast('POT LOADED!', `${Math.min(this.fireIdx, 6)}/6 - next pot glows gold`); }
      if (this.fireIdx >= 6) { this.endFiring(true); return; }
      this.movePotMark();
    }
    this.pFill.style.width = `${(this.hold / 2 * 100).toFixed(0)}%`; this.pMark.style.left = '100%';
    const body = `Pot ${Math.min(this.fireIdx + 1, 6)}/6 on the west drying rack - hold E for 2 s - ${Math.max(0, Math.ceil(this.fireUntil - this.game.time))} s left`;
    if (body !== this.lastBody) { this.pBody.textContent = body; this.lastBody = body; }
    this.game.frameBlips.push({ x: px, z: this.Z(v), color: '#ffd23f' });
    if (this.game.time >= this.fireUntil) this.endFiring(false);
  }

  update(dt: number) {
    const p = this.game.player.position;
    this.visible = this.room.group.visible;
    if (Math.hypot(p.x - CX, p.z - CZ) < 150) this.game.frameBlips.push({ x: CX, z: CZ, color: '#e8a04a' });
    this.signMat.emissiveIntensity = 1.1 + this.game.gfx.night * 0.5;
    const dim = !this.open();
    if (dim !== this.dimmed) {
      this.dimmed = dim;
      if (this.kitMat) this.kitMat.color.setScalar(dim ? 0.32 : 1);
    }
    if (this.mode === 'throw' || this.mode === 'glaze') { this.updateThrow(dt); return; }
    if (this.mode === 'firing') { this.updateFiring(dt); return; }
    if (Math.hypot(p.x - CX, p.z - CZ) > 600 || this.game.player.vehicle) { this.hint.style.opacity = '0'; return; }
    if (!this.open()) {
      this.hint.textContent = 'CLAY & KILN - CLOSED (09:00-21:00)';
      this.hint.style.opacity = Math.hypot(p.x - CX, p.z - CZ) < 60 ? '1' : '0';
      return;
    }
    let nearWheel = false;
    for (const [u, v] of WHEELS) if (this.dist(this.X(u), this.Z(v)) < 2.6) nearWheel = true;
    const nearKiln = this.dist(this.kilnPos.x, this.kilnPos.z) < 3.2;
    const nearCounter = this.dist(this.counterPos.x, this.counterPos.z) < 2.4;
    this.hint.textContent = nearWheel ? 'E - Throw a pot - centre 3 times, glaze it, sell for 30-80 dollars' :
      nearKiln ? 'E - Kiln shift - load 6 pots for 120-250 dollars' :
      nearCounter ? `E - Tea - ${TEA_PRICE} dollars - +10 HP` : '';
    this.hint.style.opacity = this.hint.textContent ? '1' : '0';
    if (!this.game.input.pressed('KeyE')) return;
    if (nearWheel) this.startThrow();
    else if (nearKiln) this.startFiring();
    else if (nearCounter && this.game.time > this.teaCd) {
      if (this.game.player.cash < TEA_PRICE) { this.toast('CLAY & KILN', `Tea is ${TEA_PRICE} dollars`); return; }
      this.pay(-TEA_PRICE, 'pottery tea');
      this.game.player.health = Math.min(100, this.game.player.health + 10);
      this.teaCd = this.game.time + 30;
      this.toast('TEA UP!', 'Olive-branch tea - +10 HP');
    }
  }
}

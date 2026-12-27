/**
 * S264 - The Bayline Street-Art Gallery: 20 x 12 m walk-in gallery at block
 * centre (-205, 287), north door at (-205, 279) facing -z. Built on the Room /
 * INTERIORS pattern (id 'graffiti'), so InteriorLife opens the door and
 * portal-culls it. Inside: 8 painted mural walls cycling through 4 original
 * murals, a spray booth, a stencil rack, a drying rail, a print counter and
 * a neon sign; 1 artist and 6 visitors.
 * DO: E at the spray booth starts a 5-minute mural shift - paint 6 walls in
 * order (A/D picks one of 4 colours, hold E for 2 s) for 150-300 dollars;
 * E at the stencil rack runs a 3-hit timing minigame (2 good hits pay
 * 50-100 dollars); E at the print counter buys a 5 dollar print (+10 HP).
 * Open 10:00-21:00. debug() for the on-air test.
 */
import * as THREE from 'three';
import { mats } from '../render/Mats';
import type { Game, System } from '../core/Game';
import { Room, doorMaterial, pane, glowPanel } from './Interiors';
import { DressKit, sharedDressMaterial } from './DressKit';
import { roomShell } from './RoomShell';
import { canvasTex, mergeGeos } from './Materials';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = -205, CZ = 287;
const W = 20, D = 12, FY = 0.18, H = 3.6;
const HW = W / 2, HD = D / 2;
const FLOOR = 0x2e2a33, FLOOR_D = 0x26222b, BRICK = 0x8a4a3a, BRICK_D = 0x6e3a2e;
const CONC = 0x9a938a, CONC_D = 0x7c766e, WOOD = 0x8a6a42, WOOD_D = 0x5e4630;
const NEON = 0xff5ad0, TEAL = 0x2ab8c8, GOLD = 0xffd23f, PINK = 0xff6a8a;
const COLOURS = [0xff4a5a, 0xffd23f, 0x2ab8c8, 0x8aff5a];
const COLOUR_NAMES = ['CRIMSON', 'GOLD', 'TEAL', 'LIME'];
const SHIFT_TIME = 300, HOLD_PAINT = 2, PRINT_PRICE = 5;
const MURALS = ['TIDE SUN', 'KRAKEN HARBOUR', 'STARLIGHT JETTY', 'WAVE BLOOM'];

interface Person { model: CharacterModel; phase: number; kind: 'artist' | 'visitor'; s: number }
interface Wall { x: number; z: number; yaw: number; mesh: THREE.Mesh; mat: THREE.MeshStandardMaterial; done: boolean; colour: number }

export class RoomGraffitiGallery implements System {
  private room!: Room;
  private hint: HTMLDivElement;
  private panel: HTMLDivElement;
  private pTitle: HTMLDivElement;
  private pBody: HTMLDivElement;
  private pFill: HTMLDivElement;
  private signMat!: THREE.MeshStandardMaterial;
  private kitMat: THREE.MeshStandardMaterial | null = null;
  private people: Person[] = [];
  private visitors: CharacterModel[] = [];
  private walls: Wall[] = [];
  private muralTex: THREE.CanvasTexture[] = [];
  private markers: THREE.Mesh[] = [];
  private markerMat!: THREE.MeshStandardMaterial;
  private boothPos = { x: CX + 8, z: CZ - 3.6 };
  private rackPos = { x: CX - 8.4, z: CZ + 1 };
  private printPos = { x: CX + 8, z: CZ + 3.6 };
  private paintOn = false;
  private paintLeft = 0;
  private paintNext = 0;
  private paintPick = 0;
  private paintHold = 0;
  private stencilOn = false;
  private stencilStep = 0;
  private stencilGood = 0;
  private stencilPos = 0;
  private stencilDir = 1;
  private stencilCd = 0;
  private printCdUntil = 0;
  private cycleT = 0;
  private visible = false;
  private dimmed = false;
  private lastBody = '';
  private dummy = new THREE.Object3D();
  private col = new THREE.Color();

  constructor(private game: Game) {
    (game as any).graffiti = this;
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffd9f5;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    this.panel = document.createElement('div');
    this.panel.style.cssText = 'position:fixed;left:50%;bottom:132px;transform:translateX(-50%);width:430px;background:rgba(40,20,50,.92);border:1px solid #ff5ad0;border-radius:10px;padding:12px 16px;color:#ffe8fb;font-family:Rajdhani,sans-serif;z-index:35;display:none;box-shadow:0 0 26px rgba(255,90,208,.35)';
    this.pTitle = document.createElement('div');
    this.pTitle.style.cssText = 'font-size:22px;font-weight:800;letter-spacing:2px;color:#ff9fe4;text-align:center';
    this.pBody = document.createElement('div');
    this.pBody.style.cssText = 'font-size:16px;text-align:center;margin-top:4px;min-height:22px';
    this.pFill = document.createElement('div');
    this.pFill.style.cssText = 'height:100%;width:100%;background:linear-gradient(90deg,#ff5ad0,#ffd23f)';
    const bar = document.createElement('div');
    bar.style.cssText = 'position:relative;height:14px;margin-top:10px;background:#2c1430;border:1px solid #ff5ad0;border-radius:7px;overflow:hidden';
    bar.append(this.pFill);
    this.panel.append(this.pTitle, this.pBody, bar);
    (document.getElementById('ui') ?? document.body).appendChild(this.panel);
    this.build();
    this.buildPeople();
  }

  debug() {
    return {
      active: this.open(), visible: this.visible, x: CX, z: CZ,
      visitors: this.visitors.length, walls: this.walls.length,
      painting: this.paintOn, stencil: this.stencilOn, paintNext: this.paintNext,
      tod: +this.game.gfx.timeOfDay.toFixed(2),
    };
  }

  private X(u: number) { return CX + u; }
  private Z(v: number) { return CZ + v; }
  private open() { const h = this.game.gfx.timeOfDay; return h >= 10 && h < 21; }
  private dist(x: number, z: number) { const p = this.game.player.position; return Math.hypot(p.x - x, p.z - z); }

  private muralTexture(i: number): THREE.CanvasTexture {
    return canvasTex(512, 320, (g) => {
      g.fillStyle = '#1c1a24'; g.fillRect(0, 0, 512, 320);
      if (i === 0) {
        const grad = g.createLinearGradient(0, 0, 0, 320); grad.addColorStop(0, '#ff9a3a'); grad.addColorStop(0.6, '#ff4a6a'); grad.addColorStop(1, '#2a1a4a');
        g.fillStyle = grad; g.fillRect(0, 0, 512, 320);
        g.fillStyle = '#ffd23f'; g.beginPath(); g.arc(256, 130, 52, 0, 7); g.fill();
        g.strokeStyle = '#2ab8c8'; g.lineWidth = 10;
        for (let r = 0; r < 3; r++) { g.beginPath(); g.moveTo(0, 225 + r * 32); g.quadraticCurveTo(128, 205 + r * 32, 256, 225 + r * 32); g.quadraticCurveTo(384, 245 + r * 32, 512, 225 + r * 32); g.stroke(); }
      } else if (i === 1) {
        g.fillStyle = '#16283a'; g.fillRect(0, 0, 512, 320);
        g.strokeStyle = '#ff5ad0'; g.lineWidth = 9; g.beginPath(); g.moveTo(256, 60); g.quadraticCurveTo(160, 160, 120, 280); g.moveTo(256, 60); g.quadraticCurveTo(352, 160, 392, 280); g.moveTo(256, 60); g.quadraticCurveTo(256, 180, 256, 300); g.stroke();
        g.fillStyle = '#ffd23f'; g.beginPath(); g.arc(256, 58, 34, 0, 7); g.fill();
        g.fillStyle = '#8aff5a'; g.fillRect(0, 272, 512, 10);
        g.fillStyle = '#ff6a8a'; for (let x = 40; x < 512; x += 64) g.fillRect(x, 288, 22, 22);
      } else if (i === 2) {
        g.fillStyle = '#101a3a'; g.fillRect(0, 0, 512, 320);
        g.fillStyle = '#ffd23f'; for (let k = 0; k < 40; k++) g.fillRect((k * 97) % 512, (k * 61) % 200, 4, 4);
        g.fillStyle = '#2ab8c8'; g.fillRect(0, 240, 512, 80);
        g.fillStyle = '#ff5ad0'; g.fillRect(60, 120, 60, 120); g.fillStyle = '#ffd23f'; g.fillRect(392, 120, 60, 120);
        g.fillStyle = '#fff0c0'; g.beginPath(); g.moveTo(256, 70); g.lineTo(280, 130); g.lineTo(232, 130); g.closePath(); g.fill();
      } else {
        const grad = g.createLinearGradient(0, 0, 512, 0); grad.addColorStop(0, '#2ab8c8'); grad.addColorStop(0.5, '#ff5ad0'); grad.addColorStop(1, '#ffd23f');
        g.fillStyle = grad; g.fillRect(0, 0, 512, 320);
        for (let r = 0; r < 5; r++) { g.fillStyle = r % 2 ? '#fff0c0' : '#ff4a5a'; g.beginPath(); g.arc(60 + r * 100, 150 + (r % 2 ? 40 : -40), 34, 0, 7); g.fill(); }
        g.fillStyle = '#1c1a24'; g.fillRect(0, 280, 512, 8);
      }
      g.fillStyle = '#ffffff'; g.font = 'bold 28px Rajdhani, sans-serif'; g.textAlign = 'center';
      g.fillText(MURALS[i], 256, 306);
    });
  }

  private build() {
    this.muralTex = [0, 1, 2, 3].map((i) => this.muralTexture(i));
    const root = new THREE.Group(); root.name = 'graffiti-root'; this.game.gfx.scene.add(root);
    const r = new Room('Bayline Street-Art Gallery', this.game.world, root, 0xffe8c8);
    this.room = r;
    const k = r.kit;
    for (let i = 0; i < 25; i++) for (let j = 0; j < 15; j++)
      k.box(this.X(-HW + 0.4 + i * 0.8), FY, this.Z(-HD + 0.4 + j * 0.8), 0.8, 0.02, 0.8, (i + j) % 3 ? FLOOR : FLOOR_D, 0, 0, 4);
    // north wall with door gap (door at CZ-HD facing -z)
    k.box(this.X(-5.5), FY, this.Z(-HD), 9, H, 0.15, BRICK);
    k.box(this.X(5.5), FY, this.Z(-HD), 9, H, 0.15, BRICK);
    k.box(CX, FY + 2.6, this.Z(-HD), 2.2, H - 2.6, 0.15, BRICK);
    r.solid(this.X(-5.5), FY, this.Z(-HD), 4.5, H / 2, 0.08);
    r.solid(this.X(5.5), FY, this.Z(-HD), 4.5, H / 2, 0.08);
    r.solid(CX, FY + 2.6, this.Z(-HD), 1.1, (H - 2.6) / 2, 0.08);
    for (const s of [-1, 1]) {
      k.box(this.X(s * 4.6), FY, this.Z(-HD), 2.4, 1.1, 0.15, BRICK);
      k.box(this.X(s * 4.6), FY + 2.5, this.Z(-HD), 2.4, H - 2.5, 0.15, BRICK);
      pane(r.ext, this.X(s * 4.6), FY + 1.1, this.Z(-HD), 2.4, 1.4, 0.03, 'graffiti-glass');
      r.window(this.X(s * 4.6), FY + 1.8, this.Z(-HD), 0, -1, 1.2);
      r.impostor(glowPanel(this.X(s * 4.6), FY + 1.1, this.Z(-HD - 0.25), 2.4, 1.4, 0.02, 0xff9fe4, 'graffiti-impostor'));
    }
    k.box(CX, FY, this.Z(HD), W, H, 0.15, BRICK_D);
    r.solid(CX, FY, this.Z(HD), HW, H / 2, 0.08);
    for (const s of [-1, 1]) {
      k.box(this.X(s * HW), FY, CZ, 0.15, H, D, CONC_D);
      r.solid(this.X(s * HW), FY, CZ, 0.08, H / 2, HD);
    }
    k.box(CX, FY + H, CZ, W + 0.2, 0.12, D + 0.2, CONC);
    for (const [u, v] of [[-6, 0], [0, 0], [6, 0], [-3, -4], [3, 4]] as [number, number][]) r.lamp(this.X(u), FY + H - 0.25, this.Z(v), 4.2);
    this.buildWalls(r);
    // ---- spray booth (north-east): hood, shelf, cans ----
    k.box(this.boothPos.x, FY, this.boothPos.z, 3.4, 2.2, 2.2, CONC);
    k.box(this.boothPos.x, FY + 2.2, this.boothPos.z, 3.6, 0.12, 2.4, TEAL);
    k.box(this.boothPos.x, FY + 1.3, this.boothPos.z, 3.0, 0.08, 1.8, WOOD);
    r.solid(this.boothPos.x, FY, this.boothPos.z, 1.7, 1.1, 1.1);
    r.lamp(this.boothPos.x, FY + 2.6, this.boothPos.z, 3.4);
    this.buildCans(r);
    // ---- stencil rack (west) ----
    k.box(this.rackPos.x, FY, this.rackPos.z, 1.0, 2.0, 3.4, WOOD_D);
    k.box(this.rackPos.x + 0.55, FY + 0.5, this.rackPos.z, 0.1, 0.1, 3.2, TEAL);
    k.box(this.rackPos.x + 0.55, FY + 1.3, this.rackPos.z, 0.1, 0.1, 3.2, TEAL);
    r.solid(this.rackPos.x, FY, this.rackPos.z, 0.5, 1.0, 1.7);
    this.buildStencils(r);
    // ---- drying rail (south) ----
    for (const u of [-4, 4]) k.prism(this.X(u), FY, this.Z(HD - 0.5), 0.05, 2.2, TEAL, 6);
    k.box(CX, FY + 2.15, this.Z(HD - 0.5), 9, 0.06, 0.06, GOLD);
    for (let i = 0; i < 5; i++) k.box(this.X(-3.6 + i * 1.8), FY + 1.2, this.Z(HD - 0.5), 0.9, 1.1, 0.03, [PINK, TEAL, GOLD, 0x8aff5a, 0xff4a5a][i], 0, 0.4);
    // ---- print counter (south-east) ----
    k.box(this.printPos.x, FY, this.printPos.z, 2.8, 0.85, 0.8, WOOD);
    k.box(this.printPos.x, FY + 0.85, this.printPos.z, 2.9, 0.06, 0.9, NEON);
    for (let i = 0; i < 3; i++) k.box(this.printPos.x - 0.8 + i * 0.8, FY + 0.91, this.printPos.z, 0.55, 0.02, 0.4, [0xffffff, 0xffd23f, 0x2ab8c8][i], 0, 0, 1.2);
    r.solid(this.printPos.x, FY, this.printPos.z, 1.4, 0.42, 0.4);
    r.lamp(this.printPos.x, FY + 2.2, this.printPos.z, 3.4);
    k.lump(CX, FY + 2.2, this.Z(HD - 0.1), 0.45, 0.35, 0.06, NEON, 0, 1.8);
    r.door('swing', CX, FY, this.Z(-HD), 0, -1, 2.2, 2.5, doorMaterial(), 0xff5ad0);
    r.tick = (t, dt) => this.tickRoom(t, dt);
    r.finish(new THREE.Vector3(CX - HW, FY, CZ - HD), new THREE.Vector3(CX + HW, FY + H, CZ + HD),
      { x: this.boothPos.x, y: FY, z: this.boothPos.z + 1.4, yaw: Math.PI }, { x: CX, z: this.Z(-HD), nx: 0, nz: -1, dist: 35 });
    this.room.group.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh && !this.kitMat && m.name.startsWith('interior-Bayline Street-Art Gallery@')) this.kitMat = m.material as THREE.MeshStandardMaterial;
    });
    const ex = new DressKit(256);
    ex.box(CX, FY + H + 0.1, CZ, W + 0.3, 0.14, D + 0.3, CONC_D);
    for (const s of [-1, 1]) { ex.box(this.X(s * (HW + 0.05)), FY + H + 0.17, CZ, 0.2, 0.4, D + 0.3, NEON); ex.box(CX, FY + H + 0.17, this.Z(s * (HD + 0.05)), W + 0.3, 0.4, 0.2, NEON); }
    roomShell(r, ex, 0x8a4a3a, false, 1);
    ex.flush(r.ext, 'graffiti-shell', sharedDressMaterial(), 420, true);
    const signTex = canvasTex(760, 88, (g) => {
      g.fillStyle = '#2c1430'; g.fillRect(0, 0, 760, 88);
      g.font = 'bold 38px Rajdhani, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.shadowColor = '#ff5ad0'; g.shadowBlur = 16; g.fillStyle = '#ffe8fb'; g.fillText('BAYLINE STREET-ART GALLERY', 380, 46);
    });
    this.signMat = mats.unique({ map: signTex, emissive: 0xffffff, emissiveIntensity: 1.2, roughness: 0.4 }); this.signMat.emissiveMap = signTex;
    const sign = new THREE.Mesh(new THREE.PlaneGeometry(12, 1.39), this.signMat);
    sign.position.set(CX, FY + H + 0.55, this.Z(-HD) - 0.12); sign.name = 'graffiti-sign';
    sign.rotation.y = Math.PI; r.ext.add(sign);
  }

  private buildWalls(r: Room) {
    const defs: [number, number, number][] = [
      [-6, -HD + 0.09, 0], [6, -HD + 0.09, 0],
      [-6, HD - 0.09, Math.PI], [6, HD - 0.09, Math.PI],
      [-HW + 0.09, -3, Math.PI / 2], [-HW + 0.09, 3, Math.PI / 2],
      [HW - 0.09, -3, -Math.PI / 2], [HW - 0.09, 3, -Math.PI / 2],
    ];
    this.markerMat = mats.std({ color: 0xffd23f, emissive: 0xffa020, emissiveIntensity: 1.6, roughness: 0.4 });
    for (let i = 0; i < defs.length; i++) {
      const [u, v, yaw] = defs[i];
      const tex = this.muralTex[i % 4];
      const mat = mats.unique({ map: tex, emissive: 0xffffff, emissiveIntensity: 0.55, roughness: 0.6 }); mat.emissiveMap = tex;
      const mesh = new THREE.Mesh(new THREE.PlaneGeometry(3.4, 2.2), mat);
      mesh.position.set(this.X(u), FY + 1.55, this.Z(v));
      mesh.rotation.y = yaw;
      mesh.name = `graffiti-wall-${MURALS[i % 4]}`;
      r.group.add(mesh);
      this.walls.push({ x: this.X(u), z: this.Z(v), yaw, mesh, mat, done: false, colour: 0xffffff });
      if (i < 6) {
        const m = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.6, 0.14), this.markerMat);
        m.position.set(this.X(u + Math.sin(yaw) * 1.8), FY + 0.3, this.Z(v + Math.cos(yaw) * 1.8));
        m.name = `graffiti-marker-${i}`; r.group.add(m); this.markers.push(m);
      }
    }
  }

  private buildCans(r: Room) {
    const geo = new THREE.CylinderGeometry(0.09, 0.09, 0.32, 10);
    const mesh = new THREE.InstancedMesh(geo, mats.std({ roughness: 0.4, metalness: 0.5 }), 12);
    mesh.name = 'graffiti-cans';
    const cols = [0xff4a5a, 0xffd23f, 0x2ab8c8, 0x8aff5a, 0xff5ad0, 0xffffff];
    for (let i = 0; i < 12; i++) {
      this.dummy.position.set(this.boothPos.x - 1.2 + (i % 6) * 0.48, FY + 1.48, this.boothPos.z + (i < 6 ? -0.5 : 0.5));
      this.dummy.rotation.set(0, i, 0); this.dummy.scale.setScalar(1); this.dummy.updateMatrix();
      mesh.setMatrixAt(i, this.dummy.matrix);
      mesh.setColorAt(i, this.col.setHex(cols[i % cols.length]));
    }
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    mesh.instanceMatrix.needsUpdate = true;
    r.group.add(mesh);
  }

  private buildStencils(r: Room) {
    const geo = new THREE.BoxGeometry(0.5, 0.35, 0.03);
    const mesh = new THREE.InstancedMesh(geo, mats.std({ roughness: 0.6 }), 12);
    mesh.name = 'graffiti-stencils';
    for (let i = 0; i < 12; i++) {
      this.dummy.position.set(this.rackPos.x + 0.6, FY + 0.35 + (i % 3) * 0.8, this.rackPos.z - 1.3 + Math.floor(i / 3) * 0.85);
      this.dummy.rotation.set(0, Math.PI / 2, 0); this.dummy.scale.setScalar(1); this.dummy.updateMatrix();
      mesh.setMatrixAt(i, this.dummy.matrix);
      mesh.setColorAt(i, this.col.setHex([0xffd23f, 0x2ab8c8, 0xff5ad0, 0x8aff5a][i % 4]));
    }
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    mesh.instanceMatrix.needsUpdate = true;
    r.group.add(mesh);
  }

  private person(female: boolean, x: number, z: number, yaw: number, clip: 'idle' | 'walk', kind: Person['kind'], s = 0): CharacterModel {
    const m = new CharacterModel(female ? MODELS.woman : MODELS.man);
    m.applyLook(randomLook('casual', female, () => 0.15 + this.people.length * 0.13));
    m.object.position.set(x, FY, z);
    m.object.rotation.y = yaw;
    m.object.visible = false;
    this.room.group.add(m.object);
    m.whenReady.then(() => m.play(clip, 0)).catch(() => {});
    this.people.push({ model: m, phase: this.people.length * 1.37, kind, s });
    return m;
  }

  private buildPeople() {
    this.person(false, this.boothPos.x, this.boothPos.z + 1.4, Math.PI, 'idle', 'artist');
    for (let i = 0; i < 6; i++) this.visitors.push(this.person(i % 2 === 1, 0, 0, 0, 'walk', 'visitor', i * 5.3));
  }

  private pathPos(s: number, out: { x: number; z: number; yaw: number }) {
    const x0 = -7, x1 = 7, z0 = -2.6, z1 = 2.6;
    const L1 = x1 - x0, L2 = z1 - z0, per = 2 * L1 + 2 * L2;
    s = ((s % per) + per) % per;
    if (s < L1) { out.x = x0 + s; out.z = z0; out.yaw = Math.PI / 2; }
    else if (s < L1 + L2) { out.x = x1; out.z = z0 + (s - L1); out.yaw = 0; }
    else if (s < 2 * L1 + L2) { out.x = x1 - (s - L1 - L2); out.z = z1; out.yaw = -Math.PI / 2; }
    else { out.x = x0; out.z = z1 - (s - 2 * L1 - L2); out.yaw = Math.PI; }
  }

  private tickRoom(t: number, dt: number) {
    const open = this.open();
    const out = { x: 0, z: 0, yaw: 0 };
    for (const p of this.people) {
      p.model.object.visible = open;
      if (!open) continue;
      p.model.update(dt);
      if (p.kind === 'artist') p.model.object.rotation.y = Math.PI + Math.sin(t * 0.8 + p.phase) * 0.15;
      else {
        p.s += dt * 0.9;
        this.pathPos(p.s, out);
        p.model.object.position.set(this.X(out.x), FY, this.Z(out.z));
        p.model.object.rotation.y = out.yaw;
      }
    }
    this.cycleT += dt;
    if (this.cycleT > 14) {
      this.cycleT = 0;
      for (let i = 0; i < this.walls.length; i++) {
        const w = this.walls[i];
        if (w.done) continue;
        const tex = this.muralTex[(i + 1) % 4];
        w.mat.map = tex; w.mat.emissiveMap = tex; w.mat.needsUpdate = true;
      }
    }
    for (let i = 0; i < this.markers.length; i++) {
      const m = this.markers[i];
      m.visible = this.paintOn && i === this.paintNext;
      if (m.visible) m.scale.setScalar(1.25 + Math.sin(t * 6) * 0.2); else m.scale.setScalar(1);
    }
  }

  private startPaint() {
    this.paintOn = true; this.paintLeft = SHIFT_TIME; this.paintNext = 0; this.paintPick = 0; this.paintHold = 0;
    for (const w of this.walls) { w.done = false; w.colour = 0xffffff; w.mat.color.setHex(0xffffff); w.mat.emissive.setHex(0xffffff); }
    this.pTitle.textContent = 'MURAL SHIFT'; this.panel.style.display = 'block';
    this.game.bus.emit('toast', { big: 'MURAL SHIFT', small: 'Paint 6 walls in order - A/D picks the colour, hold E for 2 s' });
  }

  private endPaint(pay: boolean) {
    const done = this.walls.slice(0, 6).filter((w) => w.done).length;
    this.paintOn = false; this.paintHold = 0; this.panel.style.display = 'none';
    if (pay && done > 0) {
      const amount = Math.min(300, 150 + 25 * done);
      this.game.bus.emit('cash', { amount, reason: 'graffiti mural shift' });
      this.game.bus.emit('toast', { big: 'MURAL DONE', small: `${done}/6 walls painted: +${amount} dollars` });
    } else if (pay) this.game.bus.emit('toast', { big: 'SHIFT OVER', small: 'No walls painted - no pay' });
    else this.game.bus.emit('toast', { big: 'SHIFT ABANDONED', small: 'The paint dries on the booth floor' });
  }

  private updatePaint(dt: number) {
    this.paintLeft -= dt;
    if (this.paintLeft <= 0) { this.endPaint(true); return; }
    const tg = this.walls[this.paintNext];
    if (!tg) { this.endPaint(true); return; }
    for (let i = 0; i < 6; i++) {
      const d = this.walls[i];
      if (!d.done || i === this.paintNext) continue;
      if (this.dist(d.x, d.z) < 2.4 && this.game.input.down('KeyE')) {
        d.done = false; d.colour = 0xffffff; d.mat.color.setHex(0xffffff); d.mat.emissive.setHex(0xffffff);
        this.paintNext = this.walls.slice(0, 6).findIndex((w) => !w.done);
        this.paintHold = 0;
        this.game.bus.emit('toast', { big: 'RE-PAINTED', small: 'A wall painted twice needs doing again' });
        return;
      }
    }
    if (this.game.input.pressed('KeyA')) this.paintPick = (this.paintPick + 3) % 4;
    if (this.game.input.pressed('KeyD')) this.paintPick = (this.paintPick + 1) % 4;
    const near = this.dist(tg.x, tg.z) < 2.6;
    if (near && this.game.input.down('KeyE')) {
      this.paintHold += dt;
      this.pFill.style.width = `${(this.paintHold / HOLD_PAINT * 100).toFixed(0)}%`;
      const label = `PAINTING WALL ${this.paintNext + 1}/6 - COLOUR: ${COLOUR_NAMES[this.paintPick]} (A/D) - HOLD E ${(this.paintHold / HOLD_PAINT * 100).toFixed(0)}% - ${Math.ceil(this.paintLeft)} s left`;
      if (label !== this.lastBody) { this.pBody.textContent = label; this.lastBody = label; }
      if (this.paintHold >= HOLD_PAINT) {
        tg.done = true; tg.colour = COLOURS[this.paintPick]; tg.mat.color.setHex(COLOURS[this.paintPick]); tg.mat.emissive.setHex(COLOURS[this.paintPick]);
        this.paintHold = 0;
        this.paintNext = this.walls.slice(0, 6).findIndex((w) => !w.done);
        this.pFill.style.width = '0%';
        if (this.paintNext < 0) this.endPaint(true);
      }
    } else {
      this.paintHold = Math.max(0, this.paintHold - dt * 2);
      this.pFill.style.width = `${(this.paintHold / HOLD_PAINT * 100).toFixed(0)}%`;
      const label = `NEXT: WALL ${this.paintNext + 1}/6 - go to the pulsing marker - COLOUR: ${COLOUR_NAMES[this.paintPick]} (A/D) - ${Math.ceil(this.paintLeft)} s left`;
      if (label !== this.lastBody) { this.pBody.textContent = label; this.lastBody = label; }
    }
  }

  private startStencil() {
    this.stencilOn = true; this.stencilStep = 0; this.stencilGood = 0; this.stencilPos = 0; this.stencilDir = 1;
    this.pTitle.textContent = 'STENCIL CUTTING'; this.panel.style.display = 'block';
    this.game.bus.emit('toast', { big: 'STENCIL CUTTING', small: 'Press E when the bar is in the green zone - 3 hits, 2 good pays' });
  }

  private endStencil() {
    this.stencilOn = false; this.panel.style.display = 'none';
    if (this.stencilGood >= 2) {
      const amount = 50 + 25 * this.stencilGood;
      this.game.bus.emit('cash', { amount, reason: 'graffiti stencil cutting' });
      this.game.bus.emit('toast', { big: 'STENCILS DONE', small: `${this.stencilGood}/3 good cuts: +${amount} dollars` });
    } else this.game.bus.emit('toast', { big: 'STENCILS FINISHED', small: `${this.stencilGood}/3 good cuts - the artist shakes a head` });
  }

  private updateStencil(dt: number) {
    if (this.dist(this.rackPos.x, this.rackPos.z) > 4.2) { this.stencilOn = false; this.panel.style.display = 'none'; return; }
    this.stencilPos += this.stencilDir * dt * 1.4;
    if (this.stencilPos > 1) { this.stencilPos = 1; this.stencilDir = -1; }
    if (this.stencilPos < 0) { this.stencilPos = 0; this.stencilDir = 1; }
    this.pFill.style.width = `${(this.stencilPos * 100).toFixed(0)}%`;
    if (this.game.input.pressed('KeyE')) {
      if (this.stencilPos >= 0.45 && this.stencilPos <= 0.6) this.stencilGood++;
      this.stencilStep++;
      if (this.stencilStep >= 3) { this.endStencil(); return; }
    }
    const label = `HIT ${this.stencilStep + 1}/3 - BAR ${(this.stencilPos * 100).toFixed(0)}% (green 45-60%) - PRESS E IN THE GREEN - ${this.stencilGood} good`;
    if (label !== this.lastBody) { this.pBody.textContent = label; this.lastBody = label; }
  }

  update(dt: number) {
    const p = this.game.player.position;
    this.visible = this.room.group.visible;
    if (Math.hypot(p.x - CX, p.z - CZ) < 150) this.game.frameBlips.push({ x: CX, z: CZ, color: '#ff9fe4' });
    this.signMat.emissiveIntensity = 1.1 + this.game.gfx.night * 0.4;
    const dim = !this.open();
    if (dim !== this.dimmed) {
      this.dimmed = dim;
      if (this.kitMat) this.kitMat.color.setScalar(dim ? 0.32 : 1);
    }
    if (this.paintOn) {
      if (Math.hypot(p.x - CX, p.z - CZ) > 600 || this.game.player.vehicle || !this.open()) { this.endPaint(false); return; }
      if (this.game.input.pressed('KeyE') && this.dist(this.boothPos.x, this.boothPos.z) < 2.4) { this.endPaint(false); return; }
      this.updatePaint(dt);
      this.hint.style.opacity = '0';
      return;
    }
    if (this.stencilOn) {
      if (this.game.player.vehicle || !this.open()) { this.stencilOn = false; this.panel.style.display = 'none'; this.hint.style.opacity = '0'; return; }
      this.updateStencil(dt);
      this.hint.style.opacity = '0';
      return;
    }
    if (Math.hypot(p.x - CX, p.z - CZ) > 600 || this.game.player.vehicle) { this.hint.style.opacity = '0'; return; }
    if (!this.open()) {
      this.hint.textContent = 'THE STREET-ART GALLERY - CLOSED (10:00-21:00)';
      this.hint.style.opacity = Math.hypot(p.x - CX, p.z - CZ) < 60 ? '1' : '0';
      return;
    }
    const nearBooth = this.dist(this.boothPos.x, this.boothPos.z) < 2.4;
    const nearRack = this.dist(this.rackPos.x, this.rackPos.z) < 2.4;
    const nearPrint = this.dist(this.printPos.x, this.printPos.z) < 2.4;
    this.hint.textContent = nearBooth ? 'E - Mural shift (5 min, 6 walls)' : nearRack ? 'E - Stencil cutting (3 hits)' : nearPrint ? `E - Print - ${PRINT_PRICE} dollars - +10 HP` : '';
    this.hint.style.opacity = this.hint.textContent ? '1' : '0';
    if (!this.game.input.pressed('KeyE')) return;
    if (nearBooth) this.startPaint();
    else if (nearRack) this.startStencil();
    else if (nearPrint) {
      if (this.game.time < this.printCdUntil) { this.game.bus.emit('toast', { big: 'PRINT COUNTER', small: 'The printer is still warm - give it a moment' }); return; }
      if (this.game.player.cash < PRINT_PRICE) this.game.bus.emit('toast', { big: 'PRINT COUNTER', small: `A print is ${PRINT_PRICE} dollars` });
      else {
        this.game.bus.emit('cash', { amount: -PRINT_PRICE, reason: 'street-art gallery print' });
        this.game.player.health = Math.min((this.game.player as any).maxHealth ?? 100, this.game.player.health + 10);
        this.printCdUntil = this.game.time + 30;
        this.game.bus.emit('toast', { big: 'FRESH PRINT', small: '+10 HP - an original gallery edition' });
      }
    }
  }
}

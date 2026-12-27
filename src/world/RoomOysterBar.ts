/**
 * S99 — The Cinder & Ember oyster house: 22 x 13 m walk-in at block centre
 * (26, -102) in Midline, north door at (26, -110) facing -z. Room / INTERIORS
 * pattern (id 'oysterbar'), so InteriorLife opens the door and portal-culls the
 * room. Inside: a long zinc raw bar with 10 stools, 4 display beds of oysters on
 * crushed ice (one InstancedMesh), a shucking station, a charcoal grill with a
 * rotating rotisserie, 6 tables, a drinks rail and a neon sign; 1 shucker, 1
 * chef and 8 diners. DO: E at the shucking station for a 60 s contest (A/D pick
 * the right shell, hold E to shuck, wrong shell costs 3 s, 8 clean oysters pay
 * 100-250 dollars); E at the raw bar for a 12 dollar dozen (+20 HP, 30 s
 * cooldown); E at the grill for a 4-minute service shift (plate 6 orders in
 * order, hold E 2 s each, wrong order resets that plate, 150-300 dollars).
 * Open 11:00-23:00. Procedural only, cheap: static instanced oysters, one
 * rotating spit mesh, no per-frame allocations in the room tick.
 */
import * as THREE from 'three';
import { mats } from '../render/Mats';
import type { Game, System } from '../core/Game';
import { Room, doorMaterial, pane, glowPanel } from './Interiors';
import { DressKit, sharedDressMaterial } from './DressKit';
import { roomShell } from './RoomShell';
import { canvasTex } from './Materials';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = 26, CZ = -102;
const W = 22, D = 13, FY = 0.18, H = 3.6;
const HW = W / 2, HD = D / 2;
const ZINC = 0x9aa4a8, ZINC_D = 0x6a7478, DARK = 0x26201c, WOOD = 0x7a4e28, WOOD_D = 0x4e3018,
  BRICK = 0x7a4230, TILE = 0x8f9892, TILE_D = 0x7c8580, ICE = 0xe8f2f2, EMBER = 0xff5a22, GOLD = 0xffd76a,
  CREAM = 0xf2e8d0, CHAR = 0x1c1c1e;
const SHELLS = ['BAY OYSTER', 'DEEP OYSTER', 'TIDE OYSTER', 'ROCK OYSTER'];
const DISHES = ['GRILLED', 'ROTISSERIE', 'SCALLOP', 'LEMON', 'GARLIC'];
const DOZEN_PRICE = 12, DOZEN_CD = 30;

interface Person { model: CharacterModel; phase: number; kind: 'shucker' | 'chef' | 'diner'; }

export class RoomOysterBar implements System {
  private room!: Room;
  private hint: HTMLDivElement;
  private panel: HTMLDivElement;
  private pTitle: HTMLDivElement;
  private pBody: HTMLDivElement;
  private pFill: HTMLDivElement;
  private signMat!: THREE.MeshStandardMaterial;
  private kitMat: THREE.MeshStandardMaterial | null = null;
  private people: Person[] = [];
  private spit: THREE.Mesh | null = null;
  private barPos = { x: CX, z: CZ + 4.9 };
  private shuckPos = { x: CX - 9.4, z: CZ - 1.5 };
  private grillPos = { x: CX + 9.4, z: CZ - 1.5 };
  private mode: 'shuck' | 'grill' | null = null;
  private left = 0;
  private step = 0;
  private sel = 0;
  private hold = 0;
  private targets: number[] = [];
  private dozenUntil = 0;
  private shucked = 0;
  private visible = false;
  private dimmed = false;
  private lastBody = '';

  constructor(private game: Game) {
    (game as any).oysterbar = this;
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffd9a0;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    this.panel = document.createElement('div');
    this.panel.style.cssText = 'position:fixed;left:50%;bottom:132px;transform:translateX(-50%);width:440px;background:rgba(20,10,6,.92);border:1px solid #ff7a3a;border-radius:10px;padding:12px 16px;color:#ffe9c8;font-family:Rajdhani,sans-serif;z-index:35;display:none;box-shadow:0 0 26px rgba(255,122,58,.35)';
    this.pTitle = document.createElement('div');
    this.pTitle.style.cssText = 'font-size:22px;font-weight:800;letter-spacing:2px;color:#ffcf6a;text-align:center';
    this.pBody = document.createElement('div');
    this.pBody.style.cssText = 'font-size:16px;text-align:center;margin-top:4px;min-height:22px';
    this.pFill = document.createElement('div');
    this.pFill.style.cssText = 'height:100%;width:100%;background:linear-gradient(90deg,#ff5a22,#ffd76a)';
    const bar = document.createElement('div');
    bar.style.cssText = 'position:relative;height:14px;margin-top:10px;background:#2a1408;border:1px solid #ff7a3a;border-radius:7px;overflow:hidden';
    bar.append(this.pFill);
    this.panel.append(this.pTitle, this.pBody, bar);
    (document.getElementById('ui') ?? document.body).appendChild(this.panel);
    this.build();
    this.buildPeople();
  }

  debug() {
    return {
      active: this.open(), visible: this.visible, x: CX, z: CZ,
      diners: this.people.filter((p) => p.kind === 'diner').length,
      shucked: this.shucked,
      mode: this.mode ? `${this.mode} ${this.step}` : '',
      tod: +this.game.gfx.timeOfDay.toFixed(2),
    };
  }

  private X(u: number) { return CX + u; }
  private Z(v: number) { return CZ + v; }
  private open() { const h = this.game.gfx.timeOfDay; return h >= 11 && h < 23; }
  private dist(x: number, z: number) { const p = this.game.player.position; return Math.hypot(p.x - x, p.z - z); }
  private heal(n: number) { this.game.player.health = Math.min((this.game.player as any).maxHealth ?? 100, this.game.player.health + n); }
  private setBody(s: string) { if (s !== this.lastBody) { this.pBody.textContent = s; this.lastBody = s; } }

  private build() {
    const root = new THREE.Group(); root.name = 'oysterbar-root'; this.game.gfx.scene.add(root);
    const r = new Room('Oysterbar', this.game.world, root, 0xffc080);
    this.room = r;
    const k = r.kit;
    // checker tile floor
    for (let i = 0; i < 22; i++) for (let j = 0; j < 13; j++)
      k.box(this.X(-HW + 0.5 + i), FY, this.Z(-HD + 0.5 + j), 1, 0.02, 1, (i + j) % 2 ? TILE : TILE_D, 0, 0, 4);
    // south + side walls
    k.box(CX, FY, this.Z(HD), W, H, 0.15, BRICK);
    r.solid(CX, FY, this.Z(HD), HW, H / 2, 0.08);
    for (const s of [-1, 1]) { k.box(this.X(s * HW), FY, CZ, 0.15, H, D, BRICK); r.solid(this.X(s * HW), FY, CZ, 0.08, H / 2, HD); }
    // north wall with door gap at u=0 and two display windows
    for (const s of [-1, 1]) {
      k.box(this.X(s * 4.4), FY, this.Z(-HD), 2.6, 1.05, 0.15, BRICK);
      k.box(this.X(s * 4.4), FY + 2.5, this.Z(-HD), 2.6, H - 2.5, 0.15, BRICK);
      pane(r.ext, this.X(s * 4.4), FY + 1.05, this.Z(-HD), 2.6, 1.45, 0.03, 'oysterbar-glass');
      r.window(this.X(s * 4.4), FY + 1.8, this.Z(-HD), 0, -1, 1.3);
      r.impostor(glowPanel(this.X(s * 4.4), FY + 1.05, this.Z(-HD - 0.25), 2.6, 1.45, 0.02, 0xffb070, 'oysterbar-impostor'));
      k.box(this.X(s * 8.6), FY, this.Z(-HD), 4.8, H, 0.15, BRICK);
      r.solid(this.X(s * 8.6), FY, this.Z(-HD), 2.4, H / 2, 0.08);
      r.solid(this.X(s * 4.4), FY, this.Z(-HD), 1.3, H / 2, 0.08);
    }
    k.box(CX, FY + 2.55, this.Z(-HD), 2.4, H - 2.55, 0.15, BRICK);
    r.solid(CX, FY + 2.55, this.Z(-HD), 1.2, (H - 2.55) / 2, 0.08);
    r.ceiling(CX - HW, CZ - HD, CX + HW, CZ + HD, FY + H, 0xe8e0d0, true);
    for (const u of [-8, -3, 2, 7]) for (const v of [-3.5, 3]) r.panel(this.X(u), FY + H, this.Z(v), 1.5, 0.7, 4.6);
    for (const [u, v] of [[-6, 0], [0, -3], [4, 0], [8, -3]] as [number, number][]) r.pendant(this.X(u), FY + H, this.Z(v), 0.55, CHAR, 3.6);
    // ---- zinc raw bar (south) with 10 stools, 4 display beds, drinks rail ----
    const barX = this.barPos.x, barZ = this.barPos.z;
    k.box(barX, FY, barZ, 16, 1.05, 1.15, ZINC);
    k.box(barX, FY + 1.05, barZ, 16.4, 0.06, 1.35, ZINC_D);
    k.box(barX, FY + 1.12, barZ + 0.55, 16, 0.04, 0.15, 0xcfd8da); // front trim
    for (let i = 0; i < 10; i++) {
      const tx = barX - 7.2 + i * 1.6;
      k.prism(tx, FY + 1.1, barZ, 0.05, 0.38, ZINC_D, 6);
      k.lump(tx, FY + 1.52, barZ, 0.17, 0.17, 0.17, [0xff5a3a, 0xffd76a, 0x3ad88a, 0x3a8ad8, 0xff7a9a][i % 5], 0, 0.7);
      k.box(tx, FY, barZ - 0.95, 0.55, 0.05, 0.55, WOOD_D);
      k.box(tx, FY, barZ - 0.95, 0.05, 0.5, 0.05, ZINC_D);
      r.solid(tx, FY, barZ - 0.95, 0.28, 0.25, 0.28);
      r.seat(tx, FY, barZ - 0.95, 0);
    }
    // 4 display beds on crushed ice along the bar top
    const dummy = new THREE.Object3D(); const col = new THREE.Color();
    const oysters = new THREE.InstancedMesh(new THREE.SphereGeometry(0.13, 8, 6), mats.std({ roughness: 0.35, metalness: 0.1 }), 4 * 9);
    let oi = 0;
    for (let b = 0; b < 4; b++) {
      const bx = barX - 6 + b * 4;
      k.box(bx, FY + 1.12, barZ, 2.8, 0.08, 1.0, 0xeaf4f4);
      for (let s = 0; s < 3; s++) k.lump(bx - 1.1 + s * 1.1, FY + 1.16, barZ, 0.5, 0.05, 0.4, ICE, s, 0.3);
      for (let n = 0; n < 9; n++) {
        dummy.position.set(bx - 1.1 + (n % 3) * 1.1 + ((n * 37) % 10 - 5) * 0.02, FY + 1.24, barZ - 0.3 + Math.floor(n / 3) * 0.3);
        dummy.rotation.set(0.4, n * 1.7, 0.3); dummy.scale.set(1.25, 0.55, 0.85); dummy.updateMatrix();
        oysters.setMatrixAt(oi, dummy.matrix); oysters.setColorAt(oi++, col.setHex([0xb8c4c0, 0x9aa8a4, 0xc8b8a8, 0x8a968e][b]));
      }
      r.look(bx, FY, barZ - 1.5, 0);
    }
    oysters.name = 'oysterbar-oysters'; oysters.instanceMatrix.needsUpdate = true;
    if (oysters.instanceColor) oysters.instanceColor.needsUpdate = true;
    r.group.add(oysters);
    // drinks rail on the south wall
    k.box(barX, FY + 1.9, this.Z(HD) - 0.12, 14, 0.08, 0.4, WOOD_D);
    for (let i = 0; i < 12; i++) k.prism(barX - 6.5 + i * 1.18, FY + 2.05, this.Z(HD) - 0.12, 0.07, 0.34, [0x2a8a4a, 0xd88a20, 0x8a2a3a, 0x3a6ad8][i % 4], 6);
    r.solid(barX, FY, barZ, 8, 0.53, 0.58); r.look(barX, FY, barZ - 1.8, 0);
    // chalk menu
    const menuTex = canvasTex(512, 256, (g) => {
      g.fillStyle = '#1e2a26'; g.fillRect(0, 0, 512, 256);
      g.fillStyle = '#ffe9c8'; g.font = 'bold 32px Rajdhani, sans-serif'; g.textAlign = 'center';
      g.fillText('CINDER & EMBER', 256, 46);
      g.font = '27px Rajdhani, sans-serif';
      ['DOZEN ON ICE  12', 'GRILL OF THE DAY  14', 'ROTISSERIE  16', 'SHUCKED TO ORDER  9'].forEach((s, i) => g.fillText(s, 256, 100 + i * 36));
    });
    const menu = new THREE.Mesh(new THREE.PlaneGeometry(4.4, 2.2), new THREE.MeshStandardMaterial({ map: menuTex, emissiveMap: menuTex, emissive: 0xffffff, emissiveIntensity: 0.55, roughness: 0.8 }));
    menu.position.set(barX - 3.4, FY + 2.3, this.Z(HD) - 0.1); menu.rotation.y = Math.PI; menu.name = 'oysterbar-menu'; r.group.add(menu);
    // ---- shucking station (west) ----
    const sx = this.shuckPos.x, sz = this.shuckPos.z;
    k.box(sx, FY, sz, 1.6, 0.95, 4.2, ZINC);
    k.box(sx, FY + 0.95, sz, 1.8, 0.05, 4.4, ZINC_D);
    k.box(sx, FY + 1.0, sz - 1.2, 0.9, 0.04, 1.2, WOOD); // shucking board
    for (let i = 0; i < 4; i++) k.lump(sx + 0.2, FY + 1.06, sz - 1.6 + i * 0.35, 0.12, 0.05, 0.12, 0xb8c4c0, i, 0.4);
    k.prism(sx, FY + 1.0, sz + 0.9, 0.05, 0.3, STEEL_SAFE, 6); // knife block post
    k.box(sx, FY, sz + 1.7, 1.0, 0.7, 0.8, WOOD_D);
    r.solid(sx, FY, sz, 0.8, 0.48, 2.1); r.look(sx + 1.6, FY, sz, Math.PI / 2);
    // ---- charcoal grill + rotisserie (east) ----
    const gx = this.grillPos.x, gz = this.grillPos.z;
    k.box(gx, FY, gz, 1.6, 1.0, 4.4, CHAR);
    k.box(gx, FY + 1.02, gz, 1.8, 0.08, 4.6, 0x3a3a3c);
    k.box(gx, FY + 1.06, gz - 1.2, 1.4, 0.05, 1.4, EMBER, 0, 1.4); // coal bed glow
    k.box(gx, FY + 1.06, gz + 0.6, 1.3, 0.06, 1.1, 0x2a2a2c);
    k.prism(gx, FY + 1.7, gz - 1.2, 0.07, 0.8, ZINC_D, 6);
    k.box(gx - 0.85, FY + 1.5, gz - 1.2, 0.12, 0.12, 2.6, ZINC_D); // spit rail
    const spitGeo = new THREE.CylinderGeometry(0.07, 0.07, 1.5, 8); spitGeo.rotateX(Math.PI / 2);
    this.spit = new THREE.Mesh(spitGeo, mats.std({ color: 0xa86838, roughness: 0.6 }));
    this.spit.position.set(gx - 0.85, FY + 1.5, gz - 1.2); this.spit.name = 'oysterbar-spit'; r.group.add(this.spit);
    k.box(gx, FY, gz + 1.9, 1.2, 0.6, 0.9, WOOD_D); // firewood stack
    r.solid(gx, FY, gz, 0.8, 0.5, 2.2); r.look(gx - 1.6, FY, gz, -Math.PI / 2);
    // ---- 6 tables ----
    for (const [u, v] of [[-6, -1], [-2.4, -1], [1.2, -1], [4.8, -1], [-4.2, 1.6], [2.4, 1.6]] as [number, number][]) {
      const tx = this.X(u), tz = this.Z(v);
      k.box(tx, FY + 0.72, tz, 1.4, 0.06, 1.1, WOOD);
      k.box(tx, FY, tz, 0.12, 0.72, 0.12, WOOD_D);
      k.lump(tx - 0.35, FY + 0.79, tz, 0.09, 0.14, 0.09, 0xff5a22, 0, 1.6); // candle
      k.lump(tx + 0.3, FY + 0.77, tz - 0.25, 0.12, 0.05, 0.12, 0xe8f2f2, 0, 0.2); // oyster plate
      r.solid(tx, FY, tz, 0.7, 0.35, 0.55);
      r.seat(tx - 1.15, FY, tz, Math.PI / 2); r.seat(tx + 1.15, FY, tz, -Math.PI / 2);
    }
    r.door('swing', CX, FY, this.Z(-HD), 0, -1, 2.4, 2.6, doorMaterial(), ZINC);
    r.tick = (t, dt) => this.tickRoom(t, dt);
    r.finish(new THREE.Vector3(CX - HW, FY, CZ - HD), new THREE.Vector3(CX + HW, FY + H, CZ + HD),
      { x: CX, y: FY, z: CZ - 4, yaw: Math.PI }, { x: CX, z: this.Z(-HD), nx: 0, nz: -1, dist: 35 });
    this.room.group.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh && !this.kitMat && m.name.startsWith('interior-Oysterbar@')) this.kitMat = m.material as THREE.MeshStandardMaterial;
    });
    const ex = new DressKit(256);
    ex.box(CX, FY + H, CZ, W + 0.3, 0.12, D + 0.3, 0x3a2a20);
    for (const s of [-1, 1]) { ex.box(this.X(s * (HW + 0.05)), FY + H + 0.12, CZ, 0.2, 0.45, D + 0.3, CHAR); ex.box(CX, FY + H + 0.12, this.Z(s * (HD + 0.05)), W + 0.3, 0.45, 0.2, CHAR); }
    roomShell(r, ex, 0x7a4230, false, 2);
    ex.flush(r.ext, 'oysterbar-shell', sharedDressMaterial(), 420, true);
    const signTex = canvasTex(760, 88, (g) => {
      g.fillStyle = '#160a06'; g.fillRect(0, 0, 760, 88);
      g.font = 'bold 40px Rajdhani, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.shadowColor = '#ff5a22'; g.shadowBlur = 16; g.fillStyle = '#ffe9c8'; g.fillText('CINDER & EMBER', 380, 46);
    });
    this.signMat = new THREE.MeshStandardMaterial({ map: signTex, emissiveMap: signTex, emissive: 0xffffff, emissiveIntensity: 1.2, roughness: 0.4 });
    const sign = new THREE.Mesh(new THREE.PlaneGeometry(12, 1.4), this.signMat);
    sign.position.set(CX, FY + H + 0.62, this.Z(-HD) - 0.12); sign.name = 'oysterbar-sign';
    sign.rotation.y = Math.PI; r.ext.add(sign);
  }

  private person(female: boolean, x: number, z: number, yaw: number, clip: 'idle' | 'sit', kind: Person['kind']) {
    const m = new CharacterModel(female ? MODELS.woman : MODELS.man);
    m.applyLook(randomLook('worker', female, () => 0.15 + this.people.length * 0.13));
    m.object.position.set(x, FY, z); m.object.rotation.y = yaw; m.object.visible = false;
    this.room.group.add(m.object);
    m.whenReady.then(() => m.play(clip, 0)).catch(() => {});
    this.people.push({ model: m, phase: this.people.length * 1.37, kind });
  }

  private buildPeople() {
    this.person(false, this.shuckPos.x + 1.6, this.shuckPos.z, Math.PI / 2, 'idle', 'shucker');
    this.person(false, this.grillPos.x - 1.6, this.grillPos.z, -Math.PI / 2, 'idle', 'chef');
    for (let i = 0; i < 5; i++) this.person(i % 2 === 0, this.barPos.x - 7.2 + i * 3.2, this.barPos.z - 0.95, 0, 'sit', 'diner');
    for (let i = 0; i < 3; i++) this.person(i % 2 === 1, this.X([-6, -2.4, 1.2][i]) - 1.15, this.Z(-1), Math.PI / 2, 'sit', 'diner');
  }

  private tickRoom(t: number, dt: number) {
    const open = this.open();
    if (this.spit) this.spit.rotation.y += dt * 1.8;
    for (const p of this.people) {
      p.model.object.visible = open;
      if (!open) continue;
      p.model.update(dt);
      if (p.kind === 'chef') p.model.object.rotation.y += Math.sin(t * 0.7 + p.phase) * 0.0015;
      else if (p.kind === 'diner') p.model.object.position.y = FY + Math.abs(Math.sin(t * 1.3 + p.phase)) * 0.02;
    }
  }

  private endMode() {
    this.panel.style.display = 'none'; this.mode = null; this.lastBody = '';
    this.game.bus.emit('toast', { big: 'CINDER & EMBER', small: 'Session ended - no payout' });
  }

  private finishMode() {
    const m = this.mode; this.panel.style.display = 'none'; this.mode = null; this.lastBody = '';
    if (m === 'shuck') {
      const pay = 100 + Math.floor(Math.random() * 151);
      this.game.bus.emit('cash', { amount: pay, reason: 'oyster shucking contest' });
      this.game.bus.emit('toast', { big: 'SHUCKED CLEAN', small: `8 oysters in time - +${pay} dollars` });
    } else {
      const pay = 150 + Math.floor(Math.random() * 151);
      this.game.bus.emit('cash', { amount: pay, reason: 'oyster grill shift' });
      this.game.bus.emit('toast', { big: 'GRILL SERVICE DONE', small: `6 orders plated - +${pay} dollars` });
    }
  }

  private updateMode(dt: number) {
    const p = this.game.player.position;
    this.left -= dt;
    const near = this.mode === 'shuck' ? this.dist(this.shuckPos.x, this.shuckPos.z) < 3.4 : this.dist(this.grillPos.x, this.grillPos.z) < 3.4;
    if (!near || !this.open() || Math.hypot(p.x - CX, p.z - CZ) > 600) { this.endMode(); this.hint.style.opacity = '0'; return; }
    if (this.left <= 0) { this.endMode(); this.hint.style.opacity = '0'; return; }
    const n = this.mode === 'shuck' ? 4 : 5;
    const need = this.mode === 'shuck' ? 1 : 2;
    if (this.game.input.pressed('KeyA')) this.sel = (this.sel + n - 1) % n;
    if (this.game.input.pressed('KeyD')) this.sel = (this.sel + 1) % n;
    if (this.game.input.down('KeyE')) {
      this.hold += dt;
      this.pTitle.textContent = this.mode === 'shuck' ? 'SHUCKING CONTEST' : 'GRILL SERVICE';
      this.setBody(this.mode === 'shuck'
        ? `Oyster ${this.step + 1}/8 - needs ${SHELLS[this.targets[this.step]]} - picked ${SHELLS[this.sel]} - HOLD E - ${Math.ceil(this.left)} s left`
        : `Order ${this.step + 1}/6 - needs ${DISHES[this.targets[this.step]]} - picked ${DISHES[this.sel]} - HOLD E - ${Math.ceil(this.left)} s left`);
      this.pFill.style.width = `${Math.min(100, this.hold / need * 100)}%`;
      this.panel.style.display = 'block';
      if (this.hold >= need) {
        this.hold = 0;
        if (this.sel === this.targets[this.step]) {
          this.step++;
          if (this.mode === 'shuck') this.shucked++;
          if (this.step >= (this.mode === 'shuck' ? 8 : 6)) this.finishMode();
        } else if (this.mode === 'shuck') {
          this.left = Math.max(0, this.left - 3);
          this.game.bus.emit('toast', { big: 'WRONG SHELL', small: `-3 seconds - it was a ${SHELLS[this.targets[this.step]]}` });
          this.game.shake += 0.02;
        } else {
          this.game.bus.emit('toast', { big: 'WRONG ORDER', small: `That plate needed ${DISHES[this.targets[this.step]]}` });
        }
      }
    } else {
      this.hold = Math.max(0, this.hold - dt * 2);
      this.panel.style.display = 'none';
      this.hint.textContent = this.mode === 'shuck'
        ? `SHUCKING ${this.step + 1}/8 - ${Math.ceil(this.left)} s - A/D shell, hold E`
        : `GRILL ${this.step + 1}/6 - ${Math.ceil(this.left)} s - A/D dish, hold E`;
      this.hint.style.opacity = '1';
    }
  }

  private dozen() {
    if (this.game.time < this.dozenUntil) { this.game.bus.emit('toast', { big: 'RAW BAR', small: 'The dozen is still settling' }); return; }
    if (this.game.player.cash < DOZEN_PRICE) { this.game.bus.emit('toast', { big: 'RAW BAR', small: `A dozen on ice is ${DOZEN_PRICE} dollars` }); return; }
    this.game.bus.emit('cash', { amount: -DOZEN_PRICE, reason: 'oyster dozen' });
    this.heal(20);
    this.dozenUntil = this.game.time + DOZEN_CD;
    this.game.bus.emit('toast', { big: 'DOZEN ON ICE', small: `${DOZEN_PRICE} dollars - +20 HP` });
  }

  update(dt: number) {
    const p = this.game.player.position;
    this.visible = this.room.group.visible;
    if (Math.hypot(p.x - CX, p.z - CZ) < 150) this.game.frameBlips.push({ x: CX, z: CZ, color: '#ff7a3a' });
    this.signMat.emissiveIntensity = 1.1 + this.game.gfx.night * 0.5;
    const dim = !this.open();
    if (dim !== this.dimmed) { this.dimmed = dim; if (this.kitMat) this.kitMat.color.setScalar(dim ? 0.32 : 1); }
    if (this.mode) { this.updateMode(dt); return; }
    if (Math.hypot(p.x - CX, p.z - CZ) > 600 || this.game.player.vehicle) { this.hint.style.opacity = '0'; return; }
    if (!this.open()) {
      this.hint.textContent = 'CINDER & EMBER - CLOSED (11:00-23:00)';
      this.hint.style.opacity = Math.hypot(p.x - CX, p.z - CZ) < 60 ? '1' : '0';
      return;
    }
    const nearShuck = this.dist(this.shuckPos.x, this.shuckPos.z) < 3.2;
    const nearGrill = this.dist(this.grillPos.x, this.grillPos.z) < 3.2;
    const nearBar = this.dist(this.barPos.x, this.barPos.z - 1.2) < 3.2;
    this.hint.textContent = nearShuck ? 'E - Shucking contest (60 s, 8 oysters)'
      : nearGrill ? 'E - Grill service shift (4 min, 6 orders)'
      : nearBar ? `E - Dozen on ice · ${DOZEN_PRICE} dollars · +20 HP` : '';
    this.hint.style.opacity = this.hint.textContent ? '1' : '0';
    if (!this.game.input.pressed('KeyE')) return;
    if (nearShuck) {
      this.mode = 'shuck'; this.left = 60; this.step = 0; this.sel = 0; this.hold = 0;
      this.targets = Array.from({ length: 8 }, () => Math.floor(Math.random() * 4));
      this.pTitle.textContent = 'SHUCKING CONTEST'; this.panel.style.display = 'block'; this.hint.style.opacity = '0';
      this.game.bus.emit('toast', { big: 'SHUCKING STARTED', small: 'A/D pick the right shell - hold E, wrong shell costs 3 s' });
    } else if (nearGrill) {
      this.mode = 'grill'; this.left = 240; this.step = 0; this.sel = 0; this.hold = 0;
      this.targets = Array.from({ length: 6 }, () => Math.floor(Math.random() * 5));
      this.pTitle.textContent = 'GRILL SERVICE'; this.panel.style.display = 'block'; this.hint.style.opacity = '0';
      this.game.bus.emit('toast', { big: 'GRILL SHIFT', small: 'A/D pick the dish - hold E 2 s, 6 orders' });
    } else if (nearBar) this.dozen();
  }
}

const STEEL_SAFE = 0x9aa2aa;

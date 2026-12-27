/**
 * S57 — Ink & Fade: a 14 x 10 m walk-in tattoo and barber parlour at block centre (123, -41),
 * north door at (123, -46) facing -z. Built on the Room / INTERIORS pattern (id 'tattoo'),
 * so InteriorLife opens the door and portal-culls the room. Inside: 2 tattoo stations and
 * 2 barber chairs in one InstancedMesh, a mirror wall, flash-art frames, a tattoo artist,
 * a barber and 4 clients. Real play: E at a tattoo chair opens a 3-design menu (heart anchor,
 * wave, star, 25 dollars, persisted in localStorage 'havocbay-tattoo'); E at a barber chair
 * starts a 20 s trim minigame (alternate A/D — clean cut +10 HP, shaky cut +5 HP, 10 dollars).
 * Open 10:00-22:00. debug() for the on-air test.
 */
import * as THREE from 'three';
import type { Game, System } from '../core/Game';
import { mats } from '../render/Mats';
import { Room, doorMaterial, pane, glowPanel } from './Interiors';
import { DressKit, sharedDressMaterial } from './DressKit';
import { roomShell } from './RoomShell';
import { canvasTex, mergeGeos, tint } from './Materials';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = 123, CZ = -41;
const W = 14, D = 10, FY = 0.18, H = 3.6;
const INK = 0x23202a, TEAL = 0x14a8a0, PINK = 0xff4aa8, GOLD = 0xffd23f, RED = 0xd8121f;
const WOOD = 0x8a5a34, WOOD2 = 0xa8763f, STEEL = 0x8a9096, DARK = 0x1c1e22, CREAM = 0xf2ead8;
const TAT_PRICE = 25, CUT_PRICE = 10, TRIM_TIME = 20, TRIM_GOAL = 14;
const DESIGNS = ['heart anchor', 'wave', 'star'] as const;
type Design = typeof DESIGNS[number];

interface Chair { x: number; z: number; kind: 'tattoo' | 'barber'; yaw: number; }
interface Person { model: CharacterModel; phase: number; kind: 'artist' | 'barber' | 'client' | 'browser'; }

const CHAIRS: Chair[] = [
  { x: CX - 4.6, z: CZ - 2.6, kind: 'tattoo', yaw: Math.PI / 2 },
  { x: CX - 4.6, z: CZ + 1.6, kind: 'tattoo', yaw: Math.PI / 2 },
  { x: CX + 4.6, z: CZ - 2.6, kind: 'barber', yaw: -Math.PI / 2 },
  { x: CX + 4.6, z: CZ + 1.6, kind: 'barber', yaw: -Math.PI / 2 },
];

export class RoomTattooBarber implements System {
  private room!: Room;
  private hint: HTMLDivElement;
  private panel: HTMLDivElement;
  private pTitle: HTMLDivElement;
  private pBody: HTMLDivElement;
  private pFill: HTMLDivElement;
  private menu: HTMLDivElement;
  private signMat!: THREE.MeshStandardMaterial;
  private kitMat: THREE.MeshStandardMaterial | null = null;
  private people: Person[] = [];
  private tattoo: Design | null = null;
  private menuOpen = false;
  private trimming = false;
  private trimLeft = 0;
  private trimHits = 0;
  private trimLast = '';
  private trimStartX = 0;
  private trimStartZ = 0;
  private visible = false;
  private dimmed = false;
  private lastBody = '';

  constructor(private game: Game) {
    (game as any).tattoo = this;
    try { const s = localStorage.getItem('havocbay-tattoo'); if (s && (DESIGNS as readonly string[]).includes(s)) this.tattoo = s as Design; } catch { /* private mode */ }
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffd9e8;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    this.panel = document.createElement('div');
    this.panel.style.cssText = 'position:fixed;left:50%;bottom:132px;transform:translateX(-50%);width:420px;background:rgba(20,10,18,.92);border:1px solid #ff4aa8;border-radius:10px;padding:12px 16px;color:#ffe9f2;font-family:Rajdhani,sans-serif;z-index:35;display:none;box-shadow:0 0 26px rgba(255,74,168,.3)';
    this.pTitle = document.createElement('div');
    this.pTitle.style.cssText = 'font-size:22px;font-weight:800;letter-spacing:2px;color:#ff8ab8;text-align:center';
    this.pBody = document.createElement('div');
    this.pBody.style.cssText = 'font-size:16px;text-align:center;margin-top:4px;min-height:22px';
    this.pFill = document.createElement('div');
    this.pFill.style.cssText = 'height:100%;width:100%;background:linear-gradient(90deg,#ff4aa8,#14a8a0)';
    const bar = document.createElement('div');
    bar.style.cssText = 'height:14px;margin-top:10px;background:#2a1020;border:1px solid #ff4aa8;border-radius:7px;overflow:hidden';
    bar.append(this.pFill);
    this.panel.append(this.pTitle, this.pBody, bar);
    (document.getElementById('ui') ?? document.body).appendChild(this.panel);
    this.menu = document.createElement('div');
    this.menu.style.cssText = 'position:fixed;left:50%;bottom:132px;transform:translateX(-50%);width:440px;background:rgba(20,10,18,.94);border:1px solid #14a8a0;border-radius:10px;padding:14px 18px;color:#eafffb;font-family:Rajdhani,sans-serif;z-index:35;display:none;text-align:center;box-shadow:0 0 26px rgba(20,168,160,.35)';
    this.menu.innerHTML = '<div style="font-size:22px;font-weight:800;letter-spacing:2px;color:#7fe8ff">PICK YOUR INK — 25 DOLLARS</div><div style="margin-top:10px;font-size:18px;line-height:1.8">1 · HEART ANCHOR<br>2 · WAVE<br>3 · STAR</div><div style="margin-top:8px;font-size:13px;opacity:.75">Press 1, 2 or 3 · E to step away</div>';
    (document.getElementById('ui') ?? document.body).appendChild(this.menu);
    this.build();
    this.buildPeople();
  }

  debug() {
    return {
      active: this.open(), visible: this.visible, x: CX, z: CZ,
      tattoo: this.tattoo ?? 'none', clients: this.people.length,
      trimming: this.trimming, trimHits: this.trimHits, trimLeft: +this.trimLeft.toFixed(1),
      menu: this.menuOpen, tod: +this.game.gfx.timeOfDay.toFixed(2),
    };
  }

  private X(u: number) { return CX + u; }
  private Z(v: number) { return CZ + v; }
  private open() { const h = this.game.gfx.timeOfDay; return h >= 10 && h < 22; }
  private dist(x: number, z: number) { const p = this.game.player.position; return Math.hypot(p.x - x, p.z - z); }

  private build() {
    const root = new THREE.Group(); root.name = 'tattoo-root'; this.game.gfx.scene.add(root);
    const r = new Room('Tattoo', this.game.world, root, 0xffd9e8);
    this.room = r;
    const k = r.kit;
    const HW = W / 2, HD = D / 2;
    // checker tile floor (ink-black / cream)
    for (let i = 0; i < 14; i++) for (let j = 0; j < 10; j++)
      k.box(this.X(-HW + 0.5 + i), FY, this.Z(-HD + 0.5 + j), 1, 0.02, 1, (i + j) % 2 ? INK : 0x4a4450, 0, 0, 4);
    // north wall: door gap at u=0, windows either side; south wall = mirror wall
    for (const s of [-1, 1]) {
      k.box(this.X(s * (HW / 2 + 1.1)), FY, this.Z(-HD), HW - 1.1, H, 0.15, 0x3a3340);
      r.solid(this.X(s * (HW / 2 + 1.1)), FY, this.Z(-HD), (HW - 1.1) / 2, H / 2, 0.08);
      k.box(this.X(s * 4.6), FY, this.Z(-HD), 2.6, 1.05, 0.16, 0x3a3340);
      k.box(this.X(s * 4.6), FY + 2.55, this.Z(-HD), 2.6, H - 2.55, 0.16, 0x3a3340);
      k.box(this.X(s * 4.6), FY + 1.05, this.Z(-HD - 0.05), 2.6, 0.05, 0.05, PINK, 0, 1.4);
      r.window(this.X(s * 4.6), FY + 1.8, this.Z(-HD), 0, -1, 1.3);
      pane(r.ext, this.X(s * 4.6), FY + 1.05, this.Z(-HD), 2.6, 1.5, 0.03, 'tattoo-glass');
      r.impostor(glowPanel(this.X(s * 4.6), FY + 1.05, this.Z(-HD - 0.25), 2.6, 1.5, 0.02, 0xffd9a0, 'tattoo-impostor'));
    }
    k.box(this.X(0), FY + 2.55, this.Z(-HD), 2.2, H - 2.55, 0.15, 0x3a3340);
    r.solid(this.X(0), FY + 2.55, this.Z(-HD), 1.1, (H - 2.55) / 2, 0.08);
    // mirror wall (south): bright reflective panels + thin frames
    for (let i = 0; i < 7; i++) {
      const x = this.X(-6 + i * 2);
      k.box(x, FY + 1.7, this.Z(HD), 1.7, 2.4, 0.06, 0xbfe8f0, 0, 0.5);
      k.box(x, FY + 0.85, this.Z(HD - 0.05), 1.9, 0.06, 0.06, GOLD, 0, 0.8);
      k.box(x, FY + 2.55, this.Z(HD - 0.05), 1.9, 0.06, 0.06, GOLD, 0, 0.8);
    }
    r.solid(CX, FY, this.Z(HD), HW, H / 2, 0.08);
    for (const s of [-1, 1]) {
      k.box(this.X(s * HW), FY, CZ, 0.15, H, D, 0x3a3340);
      r.solid(this.X(s * HW), FY, CZ, 0.08, H / 2, HD);
    }
    r.ceiling(CX - HW, CZ - HD, CX + HW, CZ + HD, FY + H, 0xefe8dc, true);
    for (const u of [-5, 0, 5]) for (const v of [-3.4, 3.4]) r.panel(this.X(u), FY + H, this.Z(v), 1.6, 0.7, 4.4);
    for (const [u, v] of [[-2.4, 0], [2.4, 0]] as [number, number][]) r.pendant(this.X(u), FY + H, this.Z(v), 0.55, DARK, 3.4);
    // ---- 4 chairs in ONE InstancedMesh (hydraulic base, seat, back, footrest) ----
    const parts: THREE.BufferGeometry[] = [];
    parts.push(tint(new THREE.CylinderGeometry(0.32, 0.38, 0.08, 10).translate(0, 0.04, 0), STEEL));
    parts.push(tint(new THREE.CylinderGeometry(0.06, 0.06, 0.35, 8).translate(0, 0.24, 0), STEEL));
    parts.push(tint(new THREE.BoxGeometry(0.62, 0.12, 0.58).translate(0, 0.46, 0), RED));
    parts.push(tint(new THREE.BoxGeometry(0.6, 0.85, 0.12).translate(0, 0.9, -0.26), RED));
    parts.push(tint(new THREE.BoxGeometry(0.5, 0.06, 0.45).translate(0, 0.14, 0.45), DARK));
    parts.push(tint(new THREE.BoxGeometry(0.1, 0.3, 0.06).translate(-0.3, 0.55, 0.1), STEEL));
    parts.push(tint(new THREE.BoxGeometry(0.1, 0.3, 0.06).translate(0.3, 0.55, 0.1), STEEL));
    const chairs = new THREE.InstancedMesh(mergeGeos(parts, true),
      mats.std({ vertexColors: true, roughness: 0.45, metalness: 0.4 }), CHAIRS.length);
    const dummy = new THREE.Object3D();
    CHAIRS.forEach((c, i) => {
      dummy.position.set(c.x, FY, c.z); dummy.rotation.set(0, c.yaw, 0); dummy.scale.set(1, 1, 1); dummy.updateMatrix();
      chairs.setMatrixAt(i, dummy.matrix);
      chairs.setColorAt(i, new THREE.Color(c.kind === 'tattoo' ? 0xffffff : 0xffd9d9));
      r.solid(c.x, FY, c.z, 0.35, 0.4, 0.35);
      r.seat(c.x, FY, c.z, c.yaw);
      r.look(c.x + Math.sin(c.yaw) * 1.1, FY, c.z + Math.cos(c.yaw) * 1.1, c.yaw + Math.PI);
    });
    chairs.name = 'tattoo-chairs'; chairs.instanceMatrix.needsUpdate = true;
    r.group.add(chairs);
    // ---- stations: supply carts, lamps, ink caps beside each chair ----
    CHAIRS.forEach((c, i) => {
      const sx = c.x + Math.cos(c.yaw) * 0.85, sz = c.z - Math.sin(c.yaw) * 0.85;
      k.box(sx, FY, sz, 0.7, 0.8, 0.45, WOOD);
      k.box(sx, FY + 0.8, sz, 0.76, 0.05, 0.5, WOOD2);
      for (let t = 0; t < 4; t++) k.lump(sx - 0.22 + (t % 2) * 0.44, FY + 0.85, sz - 0.1 + Math.floor(t / 2) * 0.2, 0.07, 0.07, 0.07, [PINK, TEAL, GOLD, RED][t], 0, 1.2);
      k.box(c.x - Math.sin(c.yaw) * 0.6, FY + 1.5, c.z - Math.cos(c.yaw) * 0.6, 0.08, 0.08, 0.5, STEEL);
      k.lump(c.x - Math.sin(c.yaw) * 0.6, FY + 1.45, c.z - Math.cos(c.yaw) * 0.9, 0.1, 0.06, 0.1, 0xfff0d0, 0, 1.6);
      if (i % 2 === 0) r.solid(sx, FY, sz, 0.35, 0.4, 0.22);
    });
    // ---- waiting bench + magazine rack along the east wall ----
    k.box(this.X(6.2), FY, this.Z(-3.6), 1.0, 0.45, 3.4, WOOD);
    k.box(this.X(6.2), FY + 0.45, this.Z(-3.6), 1.1, 0.08, 3.5, CREAM);
    for (let i = 0; i < 3; i++) k.lump(this.X(6.2), FY + 0.55, this.Z(-4.4 + i * 0.8), 0.5, 0.05, 0.6, [0x2a6ad8, 0xd83a6a, 0x3aa85a][i], 0, 0.4);
    r.solid(this.X(6.2), FY, this.Z(-3.6), 0.5, 0.24, 1.7);
    // ---- flash-art frames on the west wall (one canvas atlas, 3 designs) ----
    const flashTex = canvasTex(768, 256, (g) => {
      const draw = (cx: number, kind: number) => {
        g.fillStyle = '#f4ead8'; g.fillRect(cx - 120, 8, 240, 240);
        g.strokeStyle = '#222'; g.lineWidth = 5; g.strokeRect(cx - 120, 8, 240, 240);
        g.fillStyle = '#c81e3a'; g.strokeStyle = '#222';
        if (kind === 0) { // heart anchor
          g.beginPath(); g.moveTo(cx, 168); g.bezierCurveTo(cx - 70, 110, cx - 62, 62, cx - 32, 62); g.bezierCurveTo(cx - 12, 62, cx, 74, cx, 84); g.bezierCurveTo(cx, 74, cx + 12, 62, cx + 32, 62); g.bezierCurveTo(cx + 62, 62, cx + 70, 110, cx, 168); g.fill();
          g.lineWidth = 8; g.beginPath(); g.moveTo(cx, 120); g.lineTo(cx, 206); g.moveTo(cx - 44, 190); g.lineTo(cx + 44, 190); g.stroke();
        } else if (kind === 1) { // wave
          g.strokeStyle = '#14a8a0'; g.lineWidth = 10;
          for (let r = 0; r < 3; r++) { g.beginPath(); for (let x = 0; x <= 40; x++) g.lineTo(cx - 70 + x * 3.5, 110 + r * 34 - Math.sin(x / 4 + r) * 14); g.stroke(); }
        } else { // star
          g.beginPath();
          for (let p = 0; p < 10; p++) { const a = -Math.PI / 2 + p * Math.PI / 5, rad = p % 2 ? 26 : 68; g[p ? 'lineTo' : 'moveTo'](cx + Math.cos(a) * rad, 140 + Math.sin(a) * rad); }
          g.closePath(); g.fillStyle = '#ffb020'; g.fill(); g.stroke();
        }
      };
      draw(128, 0); draw(384, 1); draw(640, 2);
    });
    const frames: THREE.BufferGeometry[] = [];
    for (let i = 0; i < 3; i++) {
      const p = new THREE.PlaneGeometry(1.5, 1.5);
      const uv = p.getAttribute('uv');
      for (let v = 0; v < uv.count; v++) uv.setXY(v, uv.getX(v) * (1 / 3) + i * (1 / 3), uv.getY(v));
      p.applyMatrix4(new THREE.Matrix4().makeRotationY(Math.PI / 2).setPosition(this.X(-HW - 0.09), FY + 1.8, this.Z(-2.6 + i * 2.6)));
      frames.push(p);
    }
    const flash = new THREE.Mesh(mergeGeos(frames), new THREE.MeshStandardMaterial({ map: flashTex, emissiveMap: flashTex, emissive: 0xffffff, emissiveIntensity: 0.45, roughness: 0.7 }));
    flash.name = 'tattoo-flash'; r.group.add(flash);
    r.door('swing', CX, FY, this.Z(-HD), 0, -1, 2.2, 2.5, doorMaterial(), PINK);
    r.tick = (t, dt) => this.tickRoom(t, dt);
    r.finish(new THREE.Vector3(CX - HW, FY, CZ - HD), new THREE.Vector3(CX + HW, FY + H, CZ + HD),
      { x: CX - 4.6, y: FY, z: CZ - 3.8, yaw: Math.PI / 2 }, { x: CX, z: this.Z(-HD), nx: 0, nz: -1, dist: 35 });
    this.room.group.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh && !this.kitMat && m.name.startsWith('interior-Tattoo@')) this.kitMat = m.material as THREE.MeshStandardMaterial;
    });
    // exterior shell + neon sign
    const ex = new DressKit(256);
    ex.box(CX, FY + H, CZ, W + 0.3, 0.12, D + 0.3, 0x332c38);
    for (const s of [-1, 1]) { ex.box(this.X(s * (HW + 0.05)), FY + H + 0.12, CZ, 0.2, 0.45, D + 0.3, PINK); ex.box(CX, FY + H + 0.12, this.Z(s * (HD + 0.05)), W + 0.3, 0.45, 0.2, PINK); }
    roomShell(r, ex, 0x9a6450, false, 3);
    ex.flush(r.ext, 'tattoo-shell', sharedDressMaterial(), 420, true);
    const signTex = canvasTex(768, 96, (g) => {
      g.fillStyle = '#1a0a12'; g.fillRect(0, 0, 768, 96);
      g.font = 'bold 52px Rajdhani, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.shadowColor = '#ff4aa8'; g.shadowBlur = 18; g.fillStyle = '#ffe8f2'; g.fillText('INK & FADE', 384, 50);
    });
    this.signMat = new THREE.MeshStandardMaterial({ map: signTex, emissiveMap: signTex, emissive: 0xffffff, emissiveIntensity: 1.3, roughness: 0.4 });
    const sign = new THREE.Mesh(new THREE.PlaneGeometry(10, 1.25), this.signMat);
    sign.position.set(CX, FY + H + 0.62, this.Z(-HD) - 0.12); sign.rotation.y = Math.PI; sign.name = 'tattoo-sign';
    r.ext.add(sign);
  }

  private person(def: typeof MODELS.man, female: boolean, x: number, z: number, yaw: number, clip: 'idle' | 'walk' | 'sit', kind: Person['kind']) {
    const m = new CharacterModel(def);
    m.applyLook(randomLook('worker', female, () => 0.3 + this.people.length * 0.13));
    m.object.position.set(x, FY, z);
    m.object.rotation.y = yaw;
    m.object.visible = false;
    this.room.group.add(m.object);
    m.whenReady.then(() => m.play(clip, 0)).catch(() => {});
    this.people.push({ model: m, phase: this.people.length * 1.3, kind });
  }

  private buildPeople() {
    this.person(MODELS.man, false, this.X(-4.6), this.Z(-3.9), Math.PI / 2, 'idle', 'artist');
    this.person(MODELS.man, false, this.X(4.6), this.Z(-3.9), -Math.PI / 2, 'idle', 'barber');
    this.person(MODELS.woman, true, this.X(-4.6), this.Z(-2.6), -Math.PI / 2, 'sit', 'client');
    this.person(MODELS.man, false, this.X(4.6), this.Z(1.6), Math.PI / 2, 'sit', 'client');
    this.person(MODELS.man, false, this.X(0.5), this.Z(2.8), 0.4, 'idle', 'browser');
    this.person(MODELS.woman, true, this.X(6.2), this.Z(-3.6), -Math.PI / 2, 'sit', 'browser');
  }

  private tickRoom(t: number, dt: number) {
    const open = this.open();
    for (const p of this.people) {
      p.model.object.visible = open;
      if (!open) continue;
      p.model.update(dt);
      const o = p.model.object;
      if (p.kind === 'client') o.position.y = FY + Math.sin(t * 1.4 + p.phase) * 0.015;
      else if (p.kind === 'browser') o.rotation.y += Math.sin(t * 0.4 + p.phase) * 0.002;
      else o.rotation.y = (p.kind === 'artist' ? Math.PI / 2 : -Math.PI / 2) + Math.sin(t * 0.7 + p.phase) * 0.18;
    }
  }

  private pickDesign(d: Design) {
    if (this.game.player.cash < TAT_PRICE) { this.game.bus.emit('toast', { big: 'INK & FADE', small: `That design is ${TAT_PRICE} dollars` }); return; }
    this.game.bus.emit('cash', { amount: -TAT_PRICE, reason: 'tattoo' });
    this.tattoo = d;
    try { localStorage.setItem('havocbay-tattoo', d); } catch { /* private mode */ }
    this.game.bus.emit('toast', { big: 'INKED!', small: `${d} — fresh, bold, permanent (well, mostly)` });
    this.closeMenu();
  }

  private openMenu() {
    this.menuOpen = true; this.menu.style.display = 'block'; this.hint.style.opacity = '0';
    this.game.bus.emit('toast', { big: 'INK & FADE', small: 'Pick 1 heart anchor · 2 wave · 3 star — 25 dollars' });
  }
  private closeMenu() { this.menuOpen = false; this.menu.style.display = 'none'; }

  private endTrim() {
    this.trimming = false;
    this.panel.style.display = 'none';
    if (this.trimHits >= TRIM_GOAL) {
      this.game.player.health = Math.min(100, this.game.player.health + 10);
      this.game.bus.emit('toast', { big: 'CLEAN CUT!', small: `${this.trimHits} neat strokes — +10 HP` });
    } else {
      this.game.player.health = Math.min(100, this.game.player.health + 5);
      this.game.bus.emit('toast', { big: 'SHAKY CUT', small: `${this.trimHits} strokes — +5 HP, mind the mirror` });
    }
    this.lastBody = '';
  }

  private updateTrim(dt: number) {
    this.trimLeft -= dt;
    let key = '';
    if (this.game.input.pressed('KeyA')) key = 'A'; else if (this.game.input.pressed('KeyD')) key = 'D';
    if (key) {
      if (key !== this.trimLast) this.trimHits++;
      this.trimLast = key;
      if (this.trimHits >= TRIM_GOAL && this.trimLeft > 2) this.trimLeft = Math.min(this.trimLeft, 2);
    }
    const body = `Alternate A/D — ${this.trimHits}/${TRIM_GOAL} strokes · ${Math.max(0, Math.ceil(this.trimLeft))} s left`;
    if (body !== this.lastBody) { this.pBody.textContent = body; this.lastBody = body; }
    this.pFill.style.width = `${Math.max(0, this.trimLeft / TRIM_TIME * 100).toFixed(1)}%`;
    if (this.trimLeft <= 0) this.endTrim();
  }

  update(dt: number) {
    const p = this.game.player.position;
    this.visible = this.room.group.visible;
    if (Math.hypot(p.x - CX, p.z - CZ) < 150) this.game.frameBlips.push({ x: CX, z: CZ, color: '#ff4aa8' });
    this.signMat.emissiveIntensity = 1.1 + this.game.gfx.night * 0.5;
    const dim = !this.open();
    if (dim !== this.dimmed) {
      this.dimmed = dim;
      if (this.kitMat) this.kitMat.color.setScalar(dim ? 0.3 : 1);
    }
    if (this.menuOpen) {
      if (this.game.input.pressed('Digit1')) this.pickDesign('heart anchor');
      else if (this.game.input.pressed('Digit2')) this.pickDesign('wave');
      else if (this.game.input.pressed('Digit3')) this.pickDesign('star');
      else if (this.game.input.pressed('KeyE') || this.game.input.pressed('Escape')) this.closeMenu();
      return;
    }
    if (this.trimming) {
      if (Math.hypot(p.x - this.trimStartX, p.z - this.trimStartZ) > 7 || !this.open()) { this.endTrim(); this.hint.style.opacity = '0'; return; }
      if (this.game.input.pressed('KeyE')) { this.endTrim(); this.hint.style.opacity = '0'; return; }
      this.updateTrim(dt);
      return;
    }
    if (Math.hypot(p.x - CX, p.z - CZ) > 600 || this.game.player.vehicle) { this.hint.style.opacity = '0'; return; }
    if (!this.open()) {
      this.hint.textContent = 'INK & FADE — CLOSED (10:00-22:00)';
      this.hint.style.opacity = this.dist(CX, CZ) < 60 ? '1' : '0';
      return;
    }
    let near: Chair | null = null;
    for (const c of CHAIRS) if (this.dist(c.x + Math.sin(c.yaw) * 1.1, c.z + Math.cos(c.yaw) * 1.1) < 2.2) { near = c; break; }
    this.hint.textContent = near ? (near.kind === 'tattoo'
      ? `E — Pick a design · ${TAT_PRICE} dollars${this.tattoo ? ` · current: ${this.tattoo}` : ''}`
      : `E — Barber cut · ${CUT_PRICE} dollars · alternate A/D`) : '';
    this.hint.style.opacity = this.hint.textContent ? '1' : '0';
    if (!this.game.input.pressed('KeyE') || !near) return;
    if (near.kind === 'tattoo') this.openMenu();
    else {
      if (this.game.player.cash < CUT_PRICE) { this.game.bus.emit('toast', { big: 'INK & FADE', small: `A cut is ${CUT_PRICE} dollars` }); return; }
      this.game.bus.emit('cash', { amount: -CUT_PRICE, reason: 'barber cut' });
      this.trimming = true; this.trimLeft = TRIM_TIME; this.trimHits = 0; this.trimLast = '';
      this.trimStartX = p.x; this.trimStartZ = p.z;
      this.pTitle.textContent = 'THE TRIM'; this.pBody.textContent = `Alternate A/D — 0/${TRIM_GOAL} strokes`;
      this.panel.style.display = 'block'; this.hint.style.opacity = '0';
    }
  }
}

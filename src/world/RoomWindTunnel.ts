/**
 * S123 - The Vertical Wind Tunnel: a 20 x 13 m walk-in indoor skydiving hall at block centre
 * (288, -348) in Palm Flats, north door at (288, -356) facing -z. Built on the Room / INTERIORS
 * pattern (id 'windtunnel'), so InteriorLife opens the door and portal-culls the room. Inside: a
 * 3 m diameter x 12 m glass wind tunnel on a fan deck with a glowing green ring, a landing pad,
 * harness and suit rack, viewing-gallery rail, instructor desk and safety board; 1 instructor,
 * 2 spotters and 4 waiting flyers. DO: E at the tunnel for a 10 dollar 90 s flight - W/S climb
 * and sink, A/D lean, hold E for a power burst, stay inside the ring for 60 s to pay 100-250
 * dollars; E at the instructor desk for a 5-minute spotting shift (6 flyers, hold E 2 s each
 * when one leaves the ring) for 150-300 dollars. Open 10:00-22:00. debug() for the on-air test.
 */
import * as THREE from 'three';
import { mats } from '../render/Mats';
import type { Game, System } from '../core/Game';
import { Room, doorMaterial, pane, glowPanel } from './Interiors';
import { DressKit, sharedDressMaterial } from './DressKit';
import { roomShell } from './RoomShell';
import { canvasTex } from './Materials';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = 288, CZ = -348;
const W = 20, D = 13, FY = 0.18, H = 3.4, HW = W / 2, HD = D / 2;
const STEEL = 0x8a949e, STEEL_D = 0x4c545e, DARK = 0x2c3138, PALE = 0xc9ced4, YELLOW = 0xe8c020;
const GREEN = 0x2ee66a, ORANGE = 0xe88020, TEAL = 0x2ab8a8, SUIT = 0xcc4030, BLUE = 0x3088cc;
const FLIGHT_TIME = 90, SPOT_TIME = 300, SPOTS = 6;

interface Person { model: CharacterModel; phase: number; kind: 'instructor' | 'spotter' | 'flyer'; }

export class RoomWindTunnel implements System {
  private hint: HTMLDivElement;
  private panel: HTMLDivElement;
  private pTitle: HTMLDivElement;
  private pBody: HTMLDivElement;
  private pFill: HTMLDivElement;
  private signMat!: THREE.MeshStandardMaterial;
  private kitMat: THREE.MeshStandardMaterial | null = null;
  private people: Person[] = [];
  private roomRef!: THREE.Group;
  private tunnel = { u: -4.5, v: -1.5 };
  private deskPos = { x: CX + 6, z: CZ - 4.5 };
  private tube!: THREE.Mesh;
  private tubeMat!: THREE.MeshStandardMaterial;
  private ring!: THREE.Mesh;
  private ringMat!: THREE.MeshStandardMaterial;
  private flyer!: THREE.Group;
  private fanDisc!: THREE.Mesh;
  private mode: 'none' | 'flight' | 'spot' = 'none';
  private mLeft = 0;
  private alt = 3; private lean = 0; private insideT = 0; private ringY = 5; private ringLean = 0;
  private spotDone = 0; private holdT = 0;
  private startX = 0; private startZ = 0;
  private visible = false; private dimmed = false; private lastBody = '';

  constructor(private game: Game) {
    (game as any).windtunnel = this;
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#b8ffd0;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    this.panel = document.createElement('div');
    this.panel.style.cssText = 'position:fixed;left:50%;bottom:132px;transform:translateX(-50%);width:480px;background:rgba(8,20,14,.92);border:1px solid #2ee66a;border-radius:10px;padding:12px 16px;color:#b8ffd0;font-family:Rajdhani,sans-serif;z-index:35;display:none;box-shadow:0 0 26px rgba(46,230,106,.35)';
    this.pTitle = document.createElement('div');
    this.pTitle.style.cssText = 'font-size:22px;font-weight:800;letter-spacing:2px;color:#6fff9a;text-align:center';
    this.pBody = document.createElement('div');
    this.pBody.style.cssText = 'font-size:16px;text-align:center;margin-top:4px;min-height:22px';
    this.pFill = document.createElement('div');
    this.pFill.style.cssText = 'height:100%;width:100%;background:linear-gradient(90deg,#1a9a44,#6fff9a)';
    const bar = document.createElement('div');
    bar.style.cssText = 'position:relative;height:14px;margin-top:10px;background:#10301c;border:1px solid #2ee66a;border-radius:7px;overflow:hidden';
    bar.append(this.pFill);
    this.panel.append(this.pTitle, this.pBody, bar);
    (document.getElementById('ui') ?? document.body).appendChild(this.panel);
    this.build();
    this.buildPeople();
  }

  debug() {
    return { active: this.open(), visible: this.visible, x: CX, z: CZ, flying: this.mode === 'flight',
      flyers: this.people.filter((p) => p.kind === 'flyer').length, mode: this.mode,
      altitude: +this.alt.toFixed(1), inside: +this.insideT.toFixed(1), spotDone: this.spotDone,
      tod: +this.game.gfx.timeOfDay.toFixed(2) };
  }

  private X(u: number) { return CX + u; }
  private Z(v: number) { return CZ + v; }
  private open() { const h = this.game.gfx.timeOfDay; return h >= 10 && h < 22; }
  private dist(x: number, z: number) { const p = this.game.player.position; return Math.hypot(p.x - x, p.z - z); }

  private build() {
    const root = new THREE.Group(); root.name = 'windtunnel-root'; this.game.gfx.scene.add(root);
    const r = new Room('WindTunnel', this.game.world, root, 0xbfffd0);
    this.roomRef = r.group;
    const k = r.kit;
    for (let i = 0; i < 21; i++) for (let j = 0; j < 14; j++)
      k.box(this.X(-HW + 0.48 + i * 0.96), FY, this.Z(-HD + 0.46 + j * 0.92), 0.96, 0.02, 0.92, (i + j) % 2 ? 0x3a4048 : 0x4c545e, 0, 0, 0);
    for (const s of [-1, 1]) { k.box(this.X(s * HW), FY, CZ, 0.15, H, D, STEEL_D); r.solid(this.X(s * HW), FY, CZ, 0.08, H / 2, HD); }
    k.box(this.X(-5.4), FY, this.Z(-HD), 4.4, H, 0.15, STEEL_D); r.solid(this.X(-5.4), FY, this.Z(-HD), 2.2, H / 2, 0.08);
    k.box(this.X(5.4), FY, this.Z(-HD), 4.4, H, 0.15, STEEL_D); r.solid(this.X(5.4), FY, this.Z(-HD), 2.2, H / 2, 0.08);
    k.box(CX, FY + 2.3, this.Z(-HD), 1.6, H - 2.3, 0.15, STEEL_D); r.solid(CX, FY + 2.3, this.Z(-HD), 0.8, (H - 2.3) / 2, 0.08);
    for (const s of [-1, 1]) { k.box(this.X(s * 1.6), FY, this.Z(-HD), 1.6, 2.3, 0.15, STEEL_D); r.solid(this.X(s * 1.6), FY, this.Z(-HD), 0.8, 1.15, 0.08); }
    k.box(CX, FY, this.Z(HD), W, H, 0.15, STEEL_D); r.solid(CX, FY, this.Z(HD), HW, H / 2, 0.08);
    k.box(this.X(-2.1), FY + 2.3, this.Z(-HD), 4.2, H - 2.3, 0.15, STEEL_D); r.solid(this.X(-2.1), FY + 2.3, this.Z(-HD), 2.1, (H - 2.3) / 2, 0.08);
    k.box(this.X(2.1), FY + 2.3, this.Z(-HD), 4.2, H - 2.3, 0.15, STEEL_D); r.solid(this.X(2.1), FY + 2.3, this.Z(-HD), 2.1, (H - 2.3) / 2, 0.08);
    for (const u of [-7.5, -2.1, 2.1, 7.5]) r.ceiling(this.X(u - 2.9), this.Z(-HD), this.X(u + 2.9), this.Z(HD), FY + H, 0xd8dde2, false);
    for (const u of [-7.5, 7.5]) for (const v of [-4, 0, 4]) r.panel(this.X(u), FY + H, this.Z(v), 1.4, 0.7, 4.2);
    for (const v of [-4, 0, 4]) r.pendant(this.X(0), FY + H, this.Z(v), 0.55, DARK, 3.4);
    const tx = this.X(this.tunnel.u), tz = this.Z(this.tunnel.v);
    for (let i = 0; i < 12; i++) { const a = (i / 12) * Math.PI * 2; k.box(tx + Math.cos(a) * 2.1, FY, tz + Math.sin(a) * 2.1, 0.5, 0.5, 0.5, STEEL_D); }
    k.prism(tx, FY + 0.28, tz, 2.15, 0.5, STEEL_D, 12);
    this.fanDisc = new THREE.Mesh(new THREE.CylinderGeometry(1.9, 1.9, 0.08, 24), mats.std({ color: 0x2c3138, roughness: 0.5, metalness: 0.6 }));
    this.fanDisc.position.set(tx, FY + 0.55, tz); this.fanDisc.name = 'windtunnel-fan'; r.group.add(this.fanDisc);
    this.tubeMat = mats.std({ color: 0xbfe8ff, transparent: true, opacity: 0.22, roughness: 0.05, metalness: 0.3, depthWrite: false, side: THREE.DoubleSide });
    this.tube = new THREE.Mesh(new THREE.CylinderGeometry(1.5, 1.5, 11, 24, 1, true), this.tubeMat);
    this.tube.position.set(tx, FY + 6.1, tz); this.tube.name = 'windtunnel-tube'; this.tube.renderOrder = 2; r.group.add(this.tube);
    for (let i = 0; i < 4; i++) { const y = FY + 3 + i * 2.6; k.prism(tx, y, tz, 1.55, 0.14, STEEL, 24); }
    this.ringMat = mats.unique({ color: 0x0a2a14, emissive: GREEN, emissiveIntensity: 1.6, roughness: 0.3 });
    this.ring = new THREE.Mesh(new THREE.TorusGeometry(1.35, 0.07, 8, 28), this.ringMat);
    this.ring.rotation.x = Math.PI / 2; this.ring.position.set(tx, FY + 5, tz); this.ring.name = 'windtunnel-ring'; r.group.add(this.ring);
    this.flyer = new THREE.Group();
    const suit = mats.std({ color: SUIT, roughness: 0.6 });
    const body = new THREE.Mesh(new THREE.CapsuleGeometry(0.32, 0.9, 4, 10), suit); body.position.y = 0.8; body.name = 'windtunnel-flyer-body';
    const head = new THREE.Mesh(new THREE.SphereGeometry(0.2, 10, 8), mats.std({ color: 0xe8c39a, roughness: 0.7 })); head.position.y = 1.6;
    this.flyer.add(body, head); this.flyer.position.set(tx, FY + 0.6, tz); this.flyer.visible = false; r.group.add(this.flyer);
    const px = this.X(2.5), pz = this.Z(this.tunnel.v);
    k.box(px, FY, pz, 3.4, 0.08, 3.4, YELLOW, 0, 0.6); k.box(px, FY, pz, 3.0, 0.1, 3.0, DARK);
    for (const dx of [-1.4, 1.4]) for (const dz of [-1.4, 1.4]) k.prism(px + dx, FY + 0.5, pz + dz, 0.12, 1.0, STEEL, 6);
    r.solid(px, FY, pz, 1.5, 0.4, 1.5); r.look(px, FY, pz + 2.2, Math.PI);
    const hx = this.X(HW - 0.7), hz = CZ;
    for (let i = 0; i < 4; i++) { k.box(hx, FY + 0.9, hz - 2.2 + i * 1.4, 0.14, 1.8, 1.0, STEEL_D); k.lump(hx - 0.3, FY + 0.9, hz - 2.2 + i * 1.4, 0.22, 0.5, 0.14, i % 2 ? SUIT : BLUE, i * 0.4, 0.3); }
    r.look(hx - 1, FY, hz, -Math.PI / 2);
    for (let i = 0; i < 6; i++) { const x = this.X(-8 + i * 3.2); k.box(x, FY + 0.55, this.Z(HD - 0.5), 2.6, 0.08, 0.08, STEEL); k.box(x, FY, this.Z(HD - 0.5), 0.08, 1.1, 0.08, STEEL_D); }
    for (const gx of [-8.5, -5.5, -2.5, 0.5, 3.5, 6.5]) { k.box(gx + CX, FY + 0.5, this.Z(4.6), 0.12, 1.0, 0.12, YELLOW); r.seat(gx + CX, FY, this.Z(4.6), Math.PI); }
    const dx = this.deskPos.x, dz = this.deskPos.z;
    k.box(dx, FY, dz, 1.6, 0.08, 2.4, STEEL_D);
    for (const ddx of [-0.7, 0.7]) for (const ddz of [-1.05, 1.05]) k.box(dx + ddx, FY, dz + ddz, 0.09, 0.8, 0.09, DARK);
    k.lump(dx, FY + 0.1, dz, 0.3, 0.06, 0.4, ORANGE, 0, 1.4); k.box(dx + 0.4, FY + 0.12, dz - 0.4, 0.5, 0.14, 0.4, PALE);
    r.solid(dx, FY, dz, 0.8, 0.45, 1.2); r.look(dx, FY, dz + 1.5, Math.PI);
    const bx = this.X(6.5), bz = this.Z(-HD + 0.35);
    k.box(bx, FY + 1.4, bz, 4.2, 1.8, 0.1, TEAL);
    const boardTex = canvasTex(512, 220, (g) => {
      g.fillStyle = '#0e2a20'; g.fillRect(0, 0, 512, 220);
      g.fillStyle = '#6fff9a'; g.font = 'bold 34px Rajdhani, sans-serif'; g.textAlign = 'center';
      g.fillText('SAFETY BRIEFING', 256, 42); g.fillStyle = '#d8ffe4'; g.font = '24px Rajdhani, sans-serif';
      g.fillText('W / S climb and sink', 256, 92); g.fillText('A / D lean - stay in the ring', 256, 128); g.fillText('E power burst - glass is out!', 256, 164);
    });
    const boardMat = mats.unique({ map: boardTex, emissive: 0xffffff, emissiveIntensity: 0.7, roughness: 0.6 }); boardMat.emissiveMap = boardTex;
    const board = new THREE.Mesh(new THREE.PlaneGeometry(4.2, 1.8), boardMat);
    board.position.set(bx, FY + 1.4, bz + 0.06); board.name = 'windtunnel-board'; r.group.add(board);
    r.door('swing', CX, FY, this.Z(-HD), 0, -1, 1.6, 2.5, doorMaterial(), 0x2ee66a);
    r.tick = (t, dt) => this.tickRoom(t, dt);
    r.window(this.X(HW), FY + 2.3, this.Z(0), 1, 0, 1.3);
    r.finish(new THREE.Vector3(CX - HW, FY, CZ - HD), new THREE.Vector3(CX + HW, FY + H, CZ + HD),
      { x: dx, y: FY, z: dz, yaw: Math.PI }, { x: CX, z: this.Z(-HD), nx: 0, nz: -1, dist: 35 });
    r.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh && !this.kitMat && m.name.startsWith('interior-WindTunnel')) this.kitMat = m.material as THREE.MeshStandardMaterial; });
    const ex = new DressKit(256);
    ex.box(CX, FY + H, CZ, W + 0.3, 0.12, D + 0.3, 0x4c545e);
    for (const s of [-1, 1]) { ex.box(this.X(s * (HW + 0.05)), FY + H + 0.12, CZ, 0.2, 0.45, D + 0.3, 0x6b7280); ex.box(CX, FY + H + 0.12, this.Z(s * (HD + 0.05)), W + 0.3, 0.45, 0.2, 0x6b7280); }
    roomShell(r, ex, 0x4c545e, false, 1);
    ex.flush(r.ext, 'windtunnel-shell', sharedDressMaterial(), 420, true);
    const signTex = canvasTex(640, 80, (g) => {
      g.fillStyle = '#06180e'; g.fillRect(0, 0, 640, 80);
      g.font = 'bold 38px Rajdhani, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.shadowColor = '#2ee66a'; g.shadowBlur = 16; g.fillStyle = '#b8ffd0'; g.fillText('VERTICAL WIND TUNNEL', 320, 42);
    });
    this.signMat = mats.unique({ map: signTex, emissive: 0xffffff, emissiveIntensity: 1.3, roughness: 0.4 }); this.signMat.emissiveMap = signTex;
    const sign = new THREE.Mesh(new THREE.PlaneGeometry(9, 1.12), this.signMat);
    sign.position.set(CX, FY + H + 0.62, this.Z(-HD) - 0.12); sign.rotation.y = Math.PI; sign.name = 'windtunnel-sign'; r.ext.add(sign);
    pane(r.ext, this.X(HW), FY + 1.6, this.Z(0), 0.05, 1.4, 2.6, 'windtunnel-glass');
    r.impostor(glowPanel(this.X(HW + 0.2), FY + 1.6, this.Z(0), 0.05, 1.4, 2.6, 0xbfffd0, 'windtunnel-impostor'));
  }

  private person(def: typeof MODELS.man, female: boolean, x: number, z: number, yaw: number, kind: Person['kind']) {
    const m = new CharacterModel(def);
    m.applyLook(randomLook('casual', female, () => 0.2 + this.people.length * 0.11));
    m.object.position.set(x, FY, z); m.object.rotation.y = yaw; m.object.visible = false;
    this.roomRef.add(m.object);
    m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
    this.people.push({ model: m, phase: this.people.length * 1.37, kind });
  }
  private buildPeople() {
    this.person(MODELS.man, false, this.deskPos.x, this.deskPos.z + 1.4, Math.PI, 'instructor');
    this.person(MODELS.man, false, this.X(-6.5), this.Z(4.2), Math.PI, 'spotter');
    this.person(MODELS.woman, true, this.X(3.5), this.Z(4.2), Math.PI, 'spotter');
    this.person(MODELS.woman, true, this.X(2.5), this.Z(this.tunnel.v + 1.8), 0, 'flyer');
    this.person(MODELS.man, false, this.X(1.2), this.Z(this.tunnel.v + 1.8), 0, 'flyer');
    this.person(MODELS.man, false, this.X(-1.5), this.Z(this.tunnel.v + 1.8), 0, 'flyer');
    this.person(MODELS.woman, true, this.X(8.4), this.Z(2.2), -Math.PI / 2, 'flyer');
  }

  private tickRoom(t: number, dt: number) {
    const open = this.open();
    for (const p of this.people) {
      p.model.object.visible = open;
      if (!open) continue;
      p.model.update(dt);
      const o = p.model.object;
      if (p.kind === 'flyer') o.rotation.y = Math.sin(t * 0.6 + p.phase) * 0.3;
      else if (p.kind === 'spotter') o.rotation.y = Math.PI + Math.sin(t * 0.8 + p.phase) * 0.2;
      else o.rotation.y = Math.PI + Math.sin(t * 0.5 + p.phase) * 0.12;
    }
    if (this.fanDisc) this.fanDisc.rotation.y += dt * (this.mode === 'flight' ? 28 : 3);
    if (this.mode === 'flight') {
      this.ringY = 6 + Math.sin(this.mLeft * 0.35) * 2.4;
      this.ringLean = Math.sin(this.mLeft * 0.22) * 0.7;
      this.ring.position.set(this.X(this.tunnel.u) + this.ringLean, FY + this.ringY, this.Z(this.tunnel.v));
      this.ringMat.emissiveIntensity = 1.2 + (this.insideT > 0 ? 0.8 : 0.2) + Math.sin(t * 6) * 0.3;
      this.flyer.position.set(this.X(this.tunnel.u) + this.lean, FY + this.alt, this.Z(this.tunnel.v));
      this.flyer.rotation.z = -this.lean * 0.45;
    } else this.ring.position.y = FY + 6 + Math.sin(t * 0.7) * 0.4;
  }

  private show(title: string) { this.pTitle.textContent = title; this.panel.style.display = 'block'; this.hint.style.opacity = '0'; }
  private endMode(pay: boolean) {
    if (this.mode === 'flight' && pay) {
      const gain = 100 + Math.round(150 * (this.insideT / 60));
      this.game.bus.emit('cash', { amount: gain, reason: 'wind tunnel flight' });
      this.game.bus.emit('toast', { big: 'AIR TIME!', small: `${Math.round(this.insideT)} s in the ring - +${gain} dollars` });
    } else if (this.mode === 'spot' && pay) {
      const gain = 150 + Math.round(150 * (this.mLeft / SPOT_TIME));
      this.game.bus.emit('cash', { amount: gain, reason: 'wind tunnel spotting shift' });
      this.game.bus.emit('toast', { big: 'ALL FLYERS SAFE', small: `Spotting shift done - +${gain} dollars` });
    } else if (this.mode !== 'none') {
      this.game.bus.emit('toast', { big: this.mode === 'flight' ? 'FLIGHT OVER' : 'SHIFT ENDED', small: 'No pay this time - the air stays up' });
    }
    this.mode = 'none'; this.lastBody = ''; this.panel.style.display = 'none'; this.flyer.visible = false;
  }

  private updateFlight(dt: number) {
    this.mLeft -= dt;
    const burst = this.game.input.down('KeyE');
    if (this.game.input.down('KeyW')) this.alt += dt * (burst ? 4.4 : 3);
    if (this.game.input.down('KeyS')) this.alt -= dt * (burst ? 4.4 : 3);
    if (this.game.input.down('KeyA')) this.lean -= dt * 1.6;
    if (this.game.input.down('KeyD')) this.lean += dt * 1.6;
    const inside = Math.abs(this.alt - this.ringY) < 1.3 && Math.abs(this.lean - this.ringLean) < 0.65;
    if (inside) this.insideT += dt;
    if (this.alt > 12.5 || this.alt < 0.2 || Math.abs(this.lean) > 1.45) { this.game.shake += 0.03; this.endMode(false); return; }
    if (this.insideT >= 60) { this.endMode(true); return; }
    const body = `ALT ${this.alt.toFixed(1)} m  RING ${this.ringY.toFixed(1)} m  LEAN ${this.lean.toFixed(1)}  IN-RING ${Math.round(this.insideT)} s / 60 s  -  ${Math.max(0, Math.ceil(this.mLeft))} s`;
    if (body !== this.lastBody) { this.pBody.textContent = body; this.lastBody = body; }
    this.pFill.style.width = `${Math.min(100, (this.insideT / 60) * 100).toFixed(1)}%`;
    if (this.mLeft <= 0) this.endMode(false);
  }

  private updateSpot(dt: number) {
    this.mLeft -= dt;
    const near = this.dist(this.deskPos.x, this.deskPos.z) < 3;
    if (near && this.game.input.down('KeyE')) {
      this.holdT += dt;
      if (this.holdT >= 2) { this.holdT = 0; this.spotDone++; if (this.spotDone >= SPOTS) { this.endMode(true); return; } }
    } else this.holdT = Math.max(0, this.holdT - dt * 2);
    const body = `FLYER ${Math.min(SPOTS, this.spotDone + 1)}/${SPOTS} - ${near ? `hold E ${Math.round(this.holdT * 50)}%` : 'go to the instructor desk'} - ${Math.max(0, Math.ceil(this.mLeft))} s left`;
    if (body !== this.lastBody) { this.pBody.textContent = body; this.lastBody = body; }
    this.pFill.style.width = `${(this.spotDone / SPOTS * 100).toFixed(1)}%`;
    if (this.mLeft <= 0) this.endMode(false);
  }

  private payFor(cost: number, label: string) {
    if (this.game.player.cash < cost) { this.game.bus.emit('toast', { big: 'NOT ENOUGH CASH', small: `${label} costs ${cost} dollars` }); return false; }
    this.game.bus.emit('cash', { amount: -cost, reason: label }); return true;
  }

  update(dt: number) {
    const p = this.game.player.position;
    if (!this.roomRef) return;
    this.visible = this.roomRef.visible;
    if (Math.hypot(p.x - CX, p.z - CZ) < 150) this.game.frameBlips.push({ x: CX, z: CZ, color: '#2ee66a' });
    if (this.signMat) this.signMat.emissiveIntensity = 1.1 + this.game.gfx.night * 0.5;
    const dim = !this.open();
    if (dim !== this.dimmed) { this.dimmed = dim; if (this.kitMat) this.kitMat.color.setScalar(dim ? 0.35 : 1); }
    if (this.mode !== 'none') {
      if (!this.open() || Math.hypot(p.x - this.startX, p.z - this.startZ) > 9) { this.endMode(false); return; }
      if (this.mode === 'flight') this.updateFlight(dt); else this.updateSpot(dt);
      return;
    }
    if (Math.hypot(p.x - CX, p.z - CZ) > 600 || this.game.player.vehicle) { this.hint.style.opacity = '0'; return; }
    if (!this.open()) {
      this.hint.textContent = 'VERTICAL WIND TUNNEL - CLOSED (10:00-22:00)';
      this.hint.style.opacity = Math.hypot(p.x - CX, p.z - CZ) < 60 ? '1' : '0';
      return;
    }
    const nearTube = this.dist(this.X(this.tunnel.u), this.Z(this.tunnel.v)) < 3.4;
    const nearDesk = this.dist(this.deskPos.x, this.deskPos.z) < 3;
    this.hint.textContent = nearTube ? 'E - 90 s flight: 10 dollars, stay in the ring 60 s for 100-250 dollars'
      : nearDesk ? 'E - Spotting shift: watch 6 flyers, 150-300 dollars' : '';
    this.hint.style.opacity = this.hint.textContent ? '1' : '0';
    if (!this.game.input.pressed('KeyE')) return;
    if (nearTube) {
      if (!this.payFor(10, 'wind tunnel flight')) return;
      this.mode = 'flight'; this.mLeft = FLIGHT_TIME; this.alt = 3; this.lean = 0; this.insideT = 0; this.holdT = 0;
      this.startX = p.x; this.startZ = p.z; this.flyer.visible = true;
      this.show('WIND TUNNEL FLIGHT'); this.pBody.textContent = 'W/S climb and sink, A/D lean, E burst';
    } else if (nearDesk) {
      this.mode = 'spot'; this.mLeft = SPOT_TIME; this.spotDone = 0; this.holdT = 0;
      this.startX = p.x; this.startZ = p.z;
      this.show('SPOTTING SHIFT'); this.pBody.textContent = 'Hold E at the desk for 2 s when a flyer leaves the ring';
    }
  }
}

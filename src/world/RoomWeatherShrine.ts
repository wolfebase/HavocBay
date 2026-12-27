/**
 * S166 — The Weather Shrine: an 18 x 11 m walk-in shrine pavilion at block
 * centre (188, -382), north door on the wall at z = -387.5 facing -z. Built on
 * the Room / INTERIORS pattern (id 'weathershrine'), so InteriorLife opens the
 * door and portal-culls the room. Inside: a 6 m bronze rain-god statue with
 * glowing eyes, a storm bell on a frame, 3 offering bowls, rain jars, a mural
 * wall of clouds and a brazier; 1 priest, 4 acolytes and 6 worshippers.
 * Real play: E at an offering bowl starts a 10-dollar ritual — A/D choose rain,
 * storm or clear and hit E in the green zone 3 times to seal the bargain, which
 * sets the live weather for 3 real minutes and pays 100-250 dollars. E at the
 * storm bell tolls it for 5 dollars and restores 10 HP. Open 16:00-02:00.
 */
import * as THREE from 'three';
import { mats } from '../render/Mats';
import type { Game, System } from '../core/Game';
import { Room, doorMaterial, pane, glowPanel } from './Interiors';
import { DressKit, sharedDressMaterial } from './DressKit';
import { roomShell } from './RoomShell';
import { canvasTex } from './Materials';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = 188, CZ = -382;
const W = 18, D = 11, FY = 0.18, H = 3.9;
const STONE = 0x8a8074, STONE2 = 0x6e6455, BRONZE = 0x8a5f2a, BRONZE2 = 0xa8763a;
const TEAL = 0x2a7a7a, DEEP = 0x17323e, GOLD = 0xffc94d, PALE = 0xe8e0cc, WOOD = 0x7d5432, DARK = 0x22201c;
const RITUAL_COST = 10, RITUAL_TIME = 90, RITUAL_HITS = 3, BARGAIN_TIME = 180;
const BELL_COST = 5, BELL_CD = 30;
const CHOICES = ['rain', 'storm', 'clear'] as const;

interface Person { model: CharacterModel; phase: number; kind: 'priest' | 'acolyte' | 'worshipper'; baseY: number; }

export class RoomWeatherShrine implements System {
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
  private bowls: { x: number; z: number }[] = [];
  private bellPos = { x: CX + 6.8, z: CZ - 3.4 };
  private bellMesh = new THREE.Group();
  private flame = new THREE.Mesh();
  private eyeMat = mats.unique({ color: 0x332200, emissive: 0xffc94d, emissiveIntensity: 1.6, roughness: 0.4 });
  private ritual: 'none' | 'active' = 'none';
  private ritualT = 0;
  private hits = 0;
  private misses = 0;
  private choice = 0;
  private sweep = 0;
  private sweepDir = 1;
  private bellCdUntil = -1;
  private bargainUntil = -1;
  private bargainChoice = '';
  private visible = false;
  private dimmed = false;
  private lastBody = '';

  constructor(private game: Game) {
    (game as any).weathershrine = this;
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffe9b0;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;text-align:center';
    game.hud.region('bc').appendChild(this.hint);
    this.panel = document.createElement('div');
    this.panel.style.cssText = 'position:fixed;left:50%;bottom:132px;transform:translateX(-50%);width:440px;background:rgba(20,14,6,.92);border:1px solid #ffc94d;border-radius:10px;padding:12px 16px;color:#fff2d0;font-family:Rajdhani,sans-serif;z-index:35;display:none;box-shadow:0 0 26px rgba(255,201,77,.3)';
    this.pTitle = document.createElement('div');
    this.pTitle.style.cssText = 'font-size:22px;font-weight:800;letter-spacing:2px;color:#ffd97a;text-align:center';
    this.pBody = document.createElement('div');
    this.pBody.style.cssText = 'font-size:16px;text-align:center;margin-top:4px;min-height:22px';
    this.pFill = document.createElement('div');
    this.pFill.style.cssText = 'height:100%;width:100%;background:linear-gradient(90deg,#2a7a7a,#ffc94d)';
    this.pMark = document.createElement('div');
    this.pMark.style.cssText = 'position:absolute;top:-2px;bottom:-2px;width:4px;background:#fff;box-shadow:0 0 8px #fff';
    const bar = document.createElement('div');
    bar.style.cssText = 'position:relative;height:14px;margin-top:10px;background:#2a2010;border:1px solid #ffc94d;border-radius:7px;overflow:hidden';
    bar.append(this.pFill, this.pMark);
    this.panel.append(this.pTitle, this.pBody, bar);
    (document.getElementById('ui') ?? document.body).appendChild(this.panel);
    this.build();
    this.buildPeople();
  }

  debug() {
    const wx = (this.game as any).weather;
    return {
      active: this.open(), visible: this.visible, x: CX, z: CZ,
      worshippers: this.people.filter((p) => p.kind === 'worshipper').length,
      ritual: this.ritual, choice: this.ritual === 'active' ? CHOICES[this.choice] : '',
      hits: this.hits, bargain: this.game.time < this.bargainUntil,
      weather: wx?.name ?? 'unknown', tod: +this.game.gfx.timeOfDay.toFixed(2),
    };
  }

  private X(u: number) { return CX + u; }
  private Z(v: number) { return CZ + v; }
  private open() { const h = this.game.gfx.timeOfDay; return h >= 16 || h < 2; }
  private dist(x: number, z: number) { const p = this.game.player.position; return Math.hypot(p.x - x, p.z - z); }

  private build() {
    const root = new THREE.Group(); root.name = 'weather-shrine-root'; this.game.gfx.scene.add(root);
    const r = new Room('Weathershrine', this.game.world, root, 0xffd9a0);
    this.room = r;
    const k = r.kit;
    const HW = W / 2, HD = D / 2;
    // stone slab floor
    for (let i = 0; i < 18; i++) for (let j = 0; j < 11; j++)
      k.box(this.X(-HW + 0.5 + i * 1.0), FY, this.Z(-HD + 0.5 + j * 1.0), 1.0, 0.02, 1.0, (i + j) % 2 ? STONE : STONE2, 0, 0, 4);
    // altar steps + platform under the statue
    for (let i = 0; i < 3; i++) k.box(CX, FY + 0.06 + i * 0.09, this.Z(2.6), 7.5 - i * 0.6, 0.1, 3.6 - i * 0.4, STONE2);
    // north wall with door gap at u=0, side walls, south mural wall
    for (const s of [-1, 1]) { k.box(this.X(s * 5.5), FY, this.Z(-HD), 4.0, H, 0.15, TEAL); r.solid(this.X(s * 5.5), FY, this.Z(-HD), 2.0, H / 2, 0.08); }
    k.box(CX, FY + 2.7, this.Z(-HD), 2.2, H - 2.7, 0.15, TEAL);
    r.solid(CX, FY + 2.7, this.Z(-HD), 1.1, (H - 2.7) / 2, 0.08);
    for (const s of [-1, 1]) { k.box(this.X(s * HW), FY, CZ, 0.15, H, D, DEEP); r.solid(this.X(s * HW), FY, CZ, 0.08, H / 2, HD); }
    k.box(CX, FY, this.Z(HD), W, H, 0.15, 0x3d5a5a); r.solid(CX, FY, this.Z(HD), HW, H / 2, 0.08);
    k.box(CX, FY + 1.55, this.Z(HD), W, 1.1, 0.04, 0x5a6a72);
    r.ceiling(CX - HW, CZ - HD, CX + HW, CZ + HD, FY + H, 0xcfc4ac, true);
    for (const u of [-7, -2, 3, 7]) r.pendant(this.X(u), FY + H, this.Z(-3), 0.55, DARK, 3.6);
    for (const u of [-6, 0, 6]) r.panel(this.X(u), FY + H, this.Z(3.2), 1.4, 0.7, 4.2);
    // ---- 6 m bronze rain-god statue facing the door ----
    const sy = FY + 0.27;
    k.box(CX, sy, this.Z(-1.2), 2.6, 0.5, 2.2, STONE2);
    k.box(CX, sy + 0.5, this.Z(-1.2), 1.7, 1.1, 1.5, BRONZE2);
    k.prism(CX, sy + 1.6, this.Z(-1.2), 0.85, 3.0, BRONZE, 8); // torso
    k.lump(CX, sy + 3.4, this.Z(-1.2), 0.55, 0.5, 0.5, BRONZE, 0, 0); // shoulders
    k.lump(CX, sy + 4.35, this.Z(-1.2), 0.42, 0.5, 0.42, BRONZE2, 0, 0); // head
    k.box(CX, sy + 4.85, this.Z(-1.2), 0.9, 0.18, 0.9, GOLD, 0, 1.2); // crown
    for (const s of [-1, 1]) { // upraised arms, rain jars in hand
      k.box(this.X(s * 1.25), sy + 3.6, this.Z(-1.2), 0.3, 1.5, 0.3, BRONZE);
      k.prism(this.X(s * 1.35), sy + 4.5, this.Z(-1.2), 0.32, 0.6, TEAL, 8);
    }
    k.box(CX, sy + 3.2, this.Z(-0.45), 0.25, 0.25, 0.1, DARK, 0, 0); // mouth slot
    r.solid(CX, FY, this.Z(-1.2), 1.3, 2.8, 1.1);
    for (const s of [-1, 1]) { // glowing eyes (separate mesh so tick can pulse them)
      const eye = new THREE.Mesh(new THREE.SphereGeometry(0.09, 10, 8), this.eyeMat);
      eye.position.set(this.X(s * 0.2), sy + 4.45, this.Z(-0.62)); eye.name = 'rain-god-eye'; r.group.add(eye);
    }
    r.look(CX, FY, this.Z(0.5), 0);
    // ---- storm bell on a timber frame (north-east) ----
    const bx = this.bellPos.x, bz = this.bellPos.z;
    k.box(bx, FY, bz, 2.4, 0.15, 0.15, WOOD);
    for (const s of [-1, 1]) k.box(bx + s * 1.15, FY, bz, 0.15, 2.6, 0.15, WOOD);
    k.box(bx, FY + 2.6, bz, 2.5, 0.15, 0.2, WOOD);
    r.solid(bx - 1.15, FY, bz, 0.08, 1.3, 0.08); r.solid(bx + 1.15, FY, bz, 0.08, 1.3, 0.08);
    const bell = new THREE.Mesh(new THREE.ConeGeometry(0.55, 0.85, 10), mats.std({ color: BRONZE, metalness: 0.7, roughness: 0.35 }));
    bell.position.set(bx, FY + 2.25, bz); bell.name = 'storm-bell'; this.bellMesh.add(bell);
    const clapper = new THREE.Mesh(new THREE.SphereGeometry(0.12, 8, 8), mats.std({ color: DARK, metalness: 0.5, roughness: 0.5 }));
    clapper.position.set(bx, FY + 1.8, bz); this.bellMesh.add(clapper);
    r.group.add(this.bellMesh);
    r.look(bx, FY, bz + 1.2, Math.PI);
    // ---- 3 offering bowls + rain jars (one InstancedMesh) ----
    const jarGeo = new THREE.CylinderGeometry(0.3, 0.38, 0.55, 10);
    const jarMat = mats.std({ roughness: 0.4, metalness: 0.1 });
    const jars = new THREE.InstancedMesh(jarGeo, jarMat, 9);
    const dummy = new THREE.Object3D(), col = new THREE.Color();
    const jarCols = [0x2a7a7a, 0x3a5a9a, 0x7a4a8a, 0x2a6a8a, 0x4a8a6a, 0x8a6a2a];
    for (let i = 0; i < 3; i++) {
      const x = this.X(-6.4 + i * 1.5), z = this.Z(3.8);
      this.bowls.push({ x, z });
      k.box(x, FY, z + 0.4, 1.1, 0.7, 0.5, WOOD);
      dummy.position.set(x, FY + 1.02, z); dummy.rotation.set(0, 0, 0); dummy.scale.set(1.5, 0.55, 1.5); dummy.updateMatrix();
      jars.setMatrixAt(i, dummy.matrix); jars.setColorAt(i, col.setHex(GOLD));
      r.solid(x, FY, z + 0.4, 0.55, 0.35, 0.25); r.look(x, FY, z - 1.2, 0);
    }
    for (let i = 0; i < 6; i++) {
      dummy.position.set(this.X(-8.3), FY + 0.28, this.Z(-3.5 + i * 1.3)); dummy.scale.set(1, 1, 1); dummy.updateMatrix();
      jars.setMatrixAt(i + 3, dummy.matrix); jars.setColorAt(i + 3, col.setHex(jarCols[i]));
    }
    jars.name = 'rain-jars'; jars.instanceMatrix.needsUpdate = true;
    if (jars.instanceColor) jars.instanceColor.needsUpdate = true;
    r.group.add(jars);
    // ---- brazier (west wall) with flickering flame ----
    k.prism(this.X(-7.6), FY, this.Z(1.0), 0.55, 0.9, DARK, 8);
    k.lump(this.X(-7.6), FY + 0.95, this.Z(1.0), 0.4, 0.12, 0.4, 0xff7a2a, 0, 1.6);
    r.lamp(this.X(-7.6), FY + 1.3, this.Z(1.0), 4.5);
    this.flame = new THREE.Mesh(new THREE.ConeGeometry(0.32, 1.1, 8), mats.basic({ color: 0xffa83a, transparent: true, opacity: 0.85, depthWrite: false }));
    this.flame.position.set(this.X(-7.6), FY + 1.5, this.Z(1.0)); this.flame.name = 'brazier-flame'; r.group.add(this.flame);
    r.solid(this.X(-7.6), FY, this.Z(1.0), 0.55, 0.45, 0.55);
    // ---- kneeling mats + cloud mural on the south wall ----
    for (let i = 0; i < 5; i++) k.box(this.X(-5.5 + i * 2.7), FY, this.Z(4.2), 1.3, 0.04, 2.0, 0x5a4a6a, 0, 0.3);
    const mural = canvasTex(1024, 256, (g) => {
      const grad = g.createLinearGradient(0, 0, 0, 256); grad.addColorStop(0, '#1a3a4a'); grad.addColorStop(1, '#6a8a9a');
      g.fillStyle = grad; g.fillRect(0, 0, 1024, 256);
      g.fillStyle = 'rgba(240,240,235,0.85)';
      for (let i = 0; i < 9; i++) { const cx = 60 + i * 115, cy = 90 + (i % 3) * 36; g.beginPath(); g.ellipse(cx, cy, 62, 26, 0, 0, 7); g.ellipse(cx - 34, cy + 8, 38, 18, 0, 0, 7); g.ellipse(cx + 34, cy + 8, 40, 19, 0, 0, 7); g.fill(); }
      g.fillStyle = '#ffd97a'; g.font = 'bold 44px Rajdhani, sans-serif'; g.textAlign = 'center';
      g.fillText('THE RAIN GOD PROVIDES', 512, 235);
    });
    const muralMesh = new THREE.Mesh(new THREE.PlaneGeometry(16, 4), mats.std({ map: mural, roughness: 0.85 }));
    muralMesh.position.set(CX, FY + 2.2, this.Z(HD - 0.09)); muralMesh.name = 'cloud-mural'; r.group.add(muralMesh);
    r.door('swing', CX, FY, this.Z(-HD), 0, -1, 2.2, 2.6, doorMaterial(), TEAL);
    pane(r.ext, this.X(-5.5), FY + 1.1, this.Z(-HD), 4.0, 1.6, 0.03, 'shrine-glass-w');
    pane(r.ext, this.X(5.5), FY + 1.1, this.Z(-HD), 4.0, 1.6, 0.03, 'shrine-glass-e');
    r.impostor(glowPanel(CX, FY + 1.1, this.Z(-HD - 0.25), 16, 1.6, 0.02, 0xffd9a0, 'shrine-impostor'));
    r.window(this.X(-5.5), FY + 1.9, this.Z(-HD), 0, -1, 2.0);
    r.window(this.X(5.5), FY + 1.9, this.Z(-HD), 0, -1, 2.0);
    r.tick = (t, dt) => this.tickRoom(t, dt);
    r.finish(new THREE.Vector3(CX - HW, FY, CZ - HD), new THREE.Vector3(CX + HW, FY + H, CZ + HD),
      { x: this.X(6.8), y: FY, z: this.Z(-2.4), yaw: Math.PI }, { x: CX, z: this.Z(-HD), nx: 0, nz: -1, dist: 35 });
    this.room.group.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh && !this.kitMat && m.name.startsWith('interior-Weathershrine@')) this.kitMat = m.material as THREE.MeshStandardMaterial;
    });
    // exterior roof + sign
    const ex = new DressKit(256);
    ex.box(CX, FY + H, CZ, W + 0.3, 0.12, D + 0.3, 0x3a352c);
    for (const s of [-1, 1]) { ex.box(this.X(s * (HW + 0.05)), FY + H + 0.12, CZ, 0.2, 0.5, D + 0.3, TEAL); ex.box(CX, FY + H + 0.12, this.Z(s * (HD + 0.05)), W + 0.3, 0.5, 0.2, TEAL); }
    roomShell(r, ex, 0x2a7a7a, false, 3);
    ex.flush(r.ext, 'weathershrine-shell', sharedDressMaterial(), 420, true);
    const signTex = canvasTex(768, 96, (g) => {
      g.fillStyle = '#10242a'; g.fillRect(0, 0, 768, 96);
      g.font = 'bold 52px Rajdhani, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.shadowColor = '#ffc94d'; g.shadowBlur = 18; g.fillStyle = '#fff2d0'; g.fillText('WEATHER SHRINE', 384, 50);
    });
    this.signMat = mats.unique({ map: signTex, emissive: 0xffffff, emissiveIntensity: 1.3, roughness: 0.4 }); this.signMat.emissiveMap = signTex;
    const sign = new THREE.Mesh(new THREE.PlaneGeometry(11, 1.38), this.signMat);
    sign.position.set(CX, FY + H + 0.75, this.Z(-HD) - 0.14); sign.rotation.y = Math.PI; sign.name = 'weathershrine-sign';
    r.ext.add(sign);
  }

  private person(def: typeof MODELS.man, female: boolean, x: number, z: number, yaw: number, kind: Person['kind']): CharacterModel {
    const m = new CharacterModel(def);
    m.applyLook(randomLook('casual', female, () => 0.15 + this.people.length * 0.13));
    m.object.position.set(x, FY, z);
    m.object.rotation.y = yaw;
    m.object.visible = false;
    this.room.group.add(m.object);
    m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
    this.people.push({ model: m, phase: this.people.length * 1.37, kind, baseY: FY });
    return m;
  }

  private buildPeople() {
    this.person(MODELS.man, false, this.X(6.8), this.Z(-2.4), Math.PI, 'priest'); // priest at the bell
    const acolytes: [number, number, number][] = [[-7.2, 3.6, 0.4], [-6.4, -3.8, Math.PI / 2], [4.6, 4.0, Math.PI], [7.6, 2.2, -Math.PI / 2]];
    acolytes.forEach((p, i) => this.person(MODELS.man, i % 2 === 1, this.X(p[0]), this.Z(p[1]), p[2], 'acolyte'));
    for (let i = 0; i < 6; i++) this.person(MODELS.man, i % 2 === 1, this.X(-5.5 + (i % 3) * 2.7), this.Z(4.2), 0, 'worshipper');
  }

  private tickRoom(t: number, dt: number) {
    const open = this.open();
    for (const p of this.people) {
      p.model.object.visible = open;
      if (!open) continue;
      p.model.update(dt);
      const o = p.model.object;
      if (p.kind === 'priest') o.rotation.y = Math.PI + Math.sin(t * 0.7 + p.phase) * 0.3;
      else if (p.kind === 'acolyte') o.position.y = p.baseY + Math.abs(Math.sin(t * 2.2 + p.phase)) * 0.03;
      else o.position.y = p.baseY + Math.sin(t * 1.4 + p.phase) * 0.015; // kneeling sway
    }
    this.eyeMat.emissiveIntensity = 1.3 + Math.sin(t * 2.1) * 0.7 + this.game.gfx.night * 0.6;
    this.flame.scale.set(1 + Math.sin(t * 11) * 0.18, 1 + Math.sin(t * 9 + 1) * 0.22, 1 + Math.cos(t * 10) * 0.18);
    this.flame.rotation.y += dt * 1.5;
    this.bellMesh.rotation.x = Math.sin(t * 1.1) * 0.03;
  }

  private startRitual() {
    if (this.ritual !== 'none') return;
    if (this.game.player.cash < RITUAL_COST) { this.game.bus.emit('toast', { big: 'WEATHER SHRINE', small: `A ritual costs ${RITUAL_COST} dollars` }); return; }
    if (this.game.player.vehicle) { this.game.bus.emit('toast', { big: 'WEATHER SHRINE', small: 'Step out of your vehicle first' }); return; }
    this.game.bus.emit('cash', { amount: -RITUAL_COST, reason: 'shrine ritual' });
    this.ritual = 'active'; this.ritualT = 0; this.hits = 0; this.misses = 0; this.choice = 0; this.sweep = 0; this.sweepDir = 1;
    this.pTitle.textContent = 'RITUAL OF THE RAIN GOD';
    this.panel.style.display = 'block'; this.hint.style.opacity = '0';
    this.game.bus.emit('toast', { big: 'RITUAL BEGUN', small: 'A/D choose rain, storm or clear - hit E in the gold zone x3' });
  }

  private endRitual(success: boolean) {
    this.ritual = 'none'; this.panel.style.display = 'none'; this.lastBody = '';
    if (!success) {
      this.game.shake = Math.max(this.game.shake, 0.6);
      this.bellMesh.rotation.x = 0.35;
      this.game.bus.emit('toast', { big: 'THE GOD REFUSES', small: 'The bell tolls. No bargain was struck.' });
      return;
    }
    const choice = CHOICES[this.choice];
    const pay = 100 + Math.round(Math.random() * 150);
    const wx = (this.game as any).weather;
    this.bargainChoice = choice; this.bargainUntil = this.game.time + BARGAIN_TIME;
    if (wx?.setWeather) { wx.auto = false; wx.setWeather(choice); }
    this.game.bus.emit('cash', { amount: pay, reason: 'weather bargain' });
    this.game.bus.emit('toast', { big: 'BARGAIN SEALED', small: `${choice.toUpperCase()} for 3 minutes - +${pay} dollars` });
  }

  private updateRitual(dt: number) {
    this.ritualT += dt;
    this.sweep += this.sweepDir * dt / 2.2;
    if (this.sweep > 1) { this.sweep = 1; this.sweepDir = -1; }
    if (this.sweep < 0) { this.sweep = 0; this.sweepDir = 1; }
    if (this.game.input.pressed('KeyA')) this.choice = (this.choice + 2) % 3;
    if (this.game.input.pressed('KeyD')) this.choice = (this.choice + 1) % 3;
    if (this.game.input.pressed('KeyE')) {
      if (this.sweep >= 0.42 && this.sweep <= 0.58) {
        this.hits++;
        this.game.shake = Math.max(this.game.shake, 0.15);
        if (this.hits >= RITUAL_HITS) { this.endRitual(true); return; }
      } else {
        this.misses++;
        if (this.misses >= 3) { this.endRitual(false); return; }
      }
    }
    if (this.ritualT >= RITUAL_TIME) { this.endRitual(false); return; }
    const body = `${CHOICES[this.choice].toUpperCase()} - seals ${this.hits}/${RITUAL_HITS} - misses ${this.misses}/3 - ${Math.max(0, Math.ceil(RITUAL_TIME - this.ritualT))} s left`;
    if (body !== this.lastBody) { this.pBody.textContent = body; this.lastBody = body; }
    this.pFill.style.width = `${(1 - this.ritualT / RITUAL_TIME) * 100}%`;
    this.pMark.style.left = `${this.sweep * 100}%`;
  }

  private tollBell() {
    if (this.game.time < this.bellCdUntil) { this.game.bus.emit('toast', { big: 'STORM BELL', small: 'The bell still rings - wait a moment' }); return; }
    if (this.game.player.cash < BELL_COST) { this.game.bus.emit('toast', { big: 'STORM BELL', small: `A toll costs ${BELL_COST} dollars` }); return; }
    this.game.bus.emit('cash', { amount: -BELL_COST, reason: 'bell toll' });
    this.game.player.health = Math.min(100, this.game.player.health + 10);
    this.bellCdUntil = this.game.time + BELL_CD;
    this.bellMesh.rotation.x = 0.45;
    this.game.shake = Math.max(this.game.shake, 0.25);
    this.game.bus.emit('toast', { big: 'BELL TOLLED', small: '+10 HP - the god hears you' });
  }

  update(dt: number) {
    const p = this.game.player.position;
    this.visible = this.room.group.visible;
    if (Math.hypot(p.x - CX, p.z - CZ) < 150) this.frameBlip();
    this.signMat.emissiveIntensity = 1.1 + this.game.gfx.night * 0.5;
    const dim = !this.open();
    if (dim !== this.dimmed) {
      this.dimmed = dim;
      if (this.kitMat) this.kitMat.color.setScalar(dim ? 0.35 : 1);
    }
    if (this.bargainUntil > 0 && this.game.time >= this.bargainUntil) {
      this.bargainUntil = -1;
      const wx = (this.game as any).weather;
      if (wx?.setWeather) { wx.auto = true; wx.setWeather('clear'); }
      this.game.bus.emit('toast', { big: 'THE SKY RELENTS', small: `The ${this.bargainChoice || 'weather'} bargain has faded` });
    }
    if (this.ritual === 'active') { this.updateRitual(dt); return; }
    if (Math.hypot(p.x - CX, p.z - CZ) > 600 || this.game.player.vehicle) { this.hint.style.opacity = '0'; return; }
    if (!this.open()) {
      this.hint.textContent = 'WEATHER SHRINE - CLOSED (16:00-02:00)';
      this.hint.style.opacity = Math.hypot(p.x - CX, p.z - CZ) < 60 ? '1' : '0';
      return;
    }
    let nearBowl = false;
    for (const b of this.bowls) if (this.dist(b.x, b.z - 1.2) < 2.3) { nearBowl = true; break; }
    const nearBell = this.dist(this.bellPos.x, this.bellPos.z + 1.2) < 2.4;
    this.hint.textContent = nearBell ? `E - Toll the storm bell - ${BELL_COST} dollars, +10 HP` :
      nearBowl ? `E - Start a ritual - ${RITUAL_COST} dollars - choose rain, storm or clear` : '';
    this.hint.style.opacity = this.hint.textContent ? '1' : '0';
    if (!this.game.input.pressed('KeyE')) return;
    if (nearBell) this.tollBell();
    else if (nearBowl) this.startRitual();
  }

  private frameBlip() { this.game.frameBlips.push({ x: CX, z: CZ - D / 2, color: '#ffc94d' }); }
}

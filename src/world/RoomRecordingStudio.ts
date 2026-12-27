/**
 * S268 - The Bayline Recording Studio: a 22 x 13 m walk-in studio.
 * The spec pad (205, 287) is already taken by the Pet Hotel and (205, 123)
 * by the Jewel Heist, so this falls back to the nearest free pad, block
 * centre (123, 369), north door at (123, 362.5) facing -z. Room /
 * INTERIORS pattern (id 'recording'), so InteriorLife opens the door and
 * portal-culls it. Inside: 2 isolation booths, a mixing desk with 8
 * faders, a listening room with 6 seats, a piano corner, a rack of
 * original instruments and a producer desk; 1 producer and 4 artists.
 * DO: E at a booth runs a 90 s tracking session - a timing bar sweeps,
 * hit E in the green zone 8 times to record a take, 3 misses ends it
 * with no pay. E at the mixing desk runs a 5-minute mix shift - set
 * 6 faders in order (A/D to pick, hold E 1 s, a wrong fader resets it),
 * paying 150-300 dollars. E at the producer desk is a 10 dollar listen
 * (+10 HP). Open 10:00-23:00, desk lamps and booth glow at night.
 */
import * as THREE from 'three';
import { mats } from '../render/Mats';
import type { Game, System } from '../core/Game';
import { Room, doorMaterial, pane, glowPanel } from './Interiors';
import { DressKit, sharedDressMaterial } from './DressKit';
import { roomShell } from './RoomShell';
import { canvasTex } from './Materials';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
const CX = 123, CZ = 369;
const W = 22, D = 13, FY = 0.18, H = 3.6;
const HW = W / 2, HD = D / 2;
const DARK = 0x2a2c30, PANEL = 0x3a3f46, STEEL = 0x9aa4ac, STEEL_D = 0x5c646c;
const AMBER = 0xffb03a, CYAN = 0x2ad8e8, RED = 0xe83a3a, GREEN = 0x3ae07a, WOOD = 0x6a5236, CREAM = 0xe8ddc8;
const FADER_NAMES = ['KICK', 'VOX', 'GUITAR', 'BASS', 'DRUMS', 'PAD', 'SYNTH', 'CHORUS'];
const INSTR_COLORS = [0xc84040, 0x3a86c8, 0x3aa85a, 0xffb03a, 0x9a5ac8, 0xe8ddc8];
interface Person { model: CharacterModel; phase: number; kind: 'producer' | 'singer' | 'pianist' | 'listener'; }
interface Take { hits: number; misses: number; elapsed: number; left: number; zoneLo: number; zoneHi: number; }
interface MixShift { step: number; target: number; sel: number; hold: number; left: number; }
export class RoomRecordingStudio implements System {
  private hint: HTMLDivElement;
  private panel: HTMLDivElement;
  private pTitle: HTMLDivElement;
  private pBody: HTMLDivElement;
  private pFill: HTMLDivElement;
  private pZone: HTMLDivElement;
  private signMat!: THREE.MeshStandardMaterial;
  private kitMat: THREE.MeshStandardMaterial | null = null;
  private deskGlowMat!: THREE.MeshStandardMaterial;
  private boothGlowMat!: THREE.MeshStandardMaterial;
  private people: Person[] = [];
  private faderHandles: THREE.Mesh[] = [];
  private screenTex!: THREE.CanvasTexture;
  private screenCtx!: CanvasRenderingContext2D;
  private screenTimer = 0;
  private take: Take | null = null;
  private mix: MixShift | null = null;
  private listenCdUntil = 0;
  private lastBody = '';
  private visible = false;
  private dimmed = false;
  private room!: Room;
  private boothA = { x: CX - 8.5, z: CZ - 3.6 };
  private boothB = { x: CX - 8.5, z: CZ + 3.6 };
  private deskPos = { x: CX, z: CZ };
  private producerPos = { x: CX + 7.5, z: CZ - 4.6 };
  constructor(private game: Game) {
    (game as any).recording = this;
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffd76a;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    this.panel = document.createElement('div');
    this.panel.style.cssText = 'position:fixed;left:50%;bottom:132px;transform:translateX(-50%);width:460px;background:rgba(24,16,8,.94);border:1px solid #ffb03a;border-radius:10px;padding:12px 16px;color:#ffe8c0;font-family:Rajdhani,sans-serif;z-index:35;display:none;box-shadow:0 0 26px rgba(255,176,58,.4)';
    this.pTitle = document.createElement('div');
    this.pTitle.style.cssText = 'font-size:22px;font-weight:800;letter-spacing:2px;color:#ffd76a;text-align:center';
    this.pBody = document.createElement('div');
    this.pBody.style.cssText = 'font-size:16px;text-align:center;margin-top:4px;min-height:22px';
    this.pFill = document.createElement('div');
    this.pFill.style.cssText = 'height:100%;width:0%;background:#ffd76a;position:absolute;top:0;left:0';
    this.pZone = document.createElement('div');
    this.pZone.style.cssText = 'position:absolute;top:-2px;bottom:-2px;background:rgba(58,224,122,.55);border:1px solid #3ae07a;box-shadow:0 0 10px rgba(58,224,122,.7)';
    const bar = document.createElement('div');
    bar.style.cssText = 'position:relative;height:16px;margin-top:10px;background:#241a0c;border:1px solid #ffb03a;border-radius:7px;overflow:hidden';
    bar.append(this.pFill, this.pZone);
    this.panel.append(this.pTitle, this.pBody, bar);
    (document.getElementById('ui') ?? document.body).appendChild(this.panel);
    this.build();
    this.buildPeople();
  }
  debug() {
    return {
      active: this.open(), visible: this.visible, x: CX, z: CZ,
      artists: this.people.length, tracking: !!this.take, hits: this.take?.hits ?? 0, misses: this.take?.misses ?? 0,
      mixStep: this.mix ? this.mix.step : 0, tod: +this.game.gfx.timeOfDay.toFixed(2),
    };
  }
  private X(u: number) { return CX + u; }
  private Z(v: number) { return CZ + v; }
  private open() { const h = this.game.gfx.timeOfDay; return h >= 10 && h < 23; }
  private dist(x: number, z: number) { const p = this.game.player.position; return Math.hypot(p.x - x, p.z - z); }
  private build() {
    const root = new THREE.Group(); root.name = 'recording-root'; this.game.gfx.scene.add(root);
    const r = new Room('Recording Studio', this.game.world, root, 0xffd9a0);
    this.room = r;
    const k = r.kit;
    for (let i = 0; i < 22; i++) for (let j = 0; j < 13; j++)
      k.box(this.X(-HW + 0.5 + i), FY, this.Z(-HD + 0.5 + j), 1, 0.02, 1, (i + j) % 2 ? 0x3d3428 : 0x342c22, 0, 0, 4);
    k.box(CX, FY, this.Z(HD), W, H, 0.15, DARK);
    r.solid(CX, FY, this.Z(HD), HW, H / 2, 0.08);
    for (const s of [-1, 1]) { k.box(this.X(s * HW), FY, CZ, 0.15, H, D, DARK); r.solid(this.X(s * HW), FY, CZ, 0.08, H / 2, HD); }
    k.box(this.X(-7.8), FY, this.Z(-HD), 7.3, H, 0.15, DARK);
    k.box(this.X(7.8), FY, this.Z(-HD), 7.3, H, 0.15, DARK);
    k.box(CX, FY + 2.6, this.Z(-HD), 2.8, H - 2.6, 0.15, DARK);
    r.solid(this.X(-7.8), FY, this.Z(-HD), 3.65, H / 2, 0.08);
    r.solid(this.X(7.8), FY, this.Z(-HD), 3.65, H / 2, 0.08);
    r.solid(CX, FY + 2.6, this.Z(-HD), 1.4, (H - 2.6) / 2, 0.08);
    for (const s of [-1, 1]) {
      k.box(this.X(s * 5.4), FY, this.Z(-HD), 2.2, 1.1, 0.15, DARK);
      k.box(this.X(s * 5.4), FY + 2.5, this.Z(-HD), 2.2, H - 2.5, 0.15, DARK);
      pane(r.ext, this.X(s * 5.4), FY + 1.1, this.Z(-HD), 2.2, 1.4, 0.03, 'recording-glass');
      r.window(this.X(s * 5.4), FY + 1.8, this.Z(-HD), 0, -1, 1.1);
      r.impostor(glowPanel(this.X(s * 5.4), FY + 1.1, this.Z(-HD - 0.25), 2.2, 1.4, 0.02, 0xffd9a0, 'recording-impostor'));
    }
    r.ceiling(CX - HW, CZ - HD, CX + HW, CZ + HD, FY + H, 0xd8d2c8, true);
    for (const u of [-6, 0, 6]) for (const v of [-3.5, 3.5]) r.panel(this.X(u), FY + H, this.Z(v), 1.6, 0.7, 4.4);
    this.buildBooth(k, r, this.boothA, 'A');
    this.buildBooth(k, r, this.boothB, 'B');
    this.buildDesk(k, r);
    this.buildListening(k, r);
    this.buildPiano(k, r);
    this.buildInstrumentRack(k, r);
    this.buildProducerDesk(k, r);
    r.door('swing', CX, FY, this.Z(-HD), 0, -1, 2.4, 2.6, doorMaterial(), AMBER);
    r.tick = (t, dt) => this.tickRoom(t, dt);
    r.finish(new THREE.Vector3(CX - HW, FY, CZ - HD), new THREE.Vector3(CX + HW, FY + H, CZ + HD),
      { x: this.producerPos.x, y: FY, z: this.producerPos.z + 1.2, yaw: Math.PI }, { x: CX, z: this.Z(-HD), nx: 0, nz: -1, dist: 35 });
    r.group.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh && !this.kitMat && m.name.startsWith('interior-Recording Studio@')) this.kitMat = m.material as THREE.MeshStandardMaterial;
    });
    const ex = new DressKit(256);
    ex.box(CX, FY + H, CZ, W + 0.3, 0.12, D + 0.3, 0x3a322a);
    for (const s of [-1, 1]) { ex.box(this.X(s * (HW + 0.05)), FY + H + 0.12, CZ, 0.2, 0.45, D + 0.3, AMBER); ex.box(CX, FY + H + 0.12, this.Z(s * (HD + 0.05)), W + 0.3, 0.45, 0.2, AMBER); }
    roomShell(r, ex, 0xb59a74, false, 2);
    ex.flush(r.ext, 'recording-shell', sharedDressMaterial(), 420, true);
    const signTex = canvasTex(720, 88, (g) => {
      g.fillStyle = '#1a1208'; g.fillRect(0, 0, 720, 88);
      g.font = 'bold 40px Rajdhani, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.shadowColor = '#ffb03a'; g.shadowBlur = 16; g.fillStyle = '#fff0cc'; g.fillText('BAYLINE RECORDING', 360, 46);
    });
    this.signMat = mats.unique({ map: signTex, emissive: 0xffffff, emissiveIntensity: 1.2, roughness: 0.4 }); this.signMat.emissiveMap = signTex;
    const sign = new THREE.Mesh(new THREE.PlaneGeometry(11, 1.34), this.signMat);
    sign.position.set(CX, FY + H + 0.55, this.Z(-HD) - 0.12); sign.name = 'recording-sign';
    sign.rotation.y = Math.PI; r.ext.add(sign);
  }
  private buildBooth(k: DressKit, r: Room, b: { x: number; z: number }, label: string) {
    k.box(b.x, FY, b.z, 3.4, 0.1, 3.2, STEEL_D);
    k.box(b.x, FY + 1.1, b.z - 1.55, 3.4, 2.2, 0.1, PANEL);
    k.box(b.x - 1.65, FY + 1.1, b.z, 0.1, 2.2, 3.2, PANEL);
    k.box(b.x + 1.65, FY + 1.1, b.z, 0.1, 2.2, 3.2, PANEL);
    k.box(b.x, FY + 2.2, b.z, 3.4, 0.1, 3.2, PANEL);
    r.solid(b.x - 1.65, FY, b.z, 0.06, 1.1, 1.6);
    r.solid(b.x + 1.65, FY, b.z, 0.06, 1.1, 1.6);
    k.box(b.x, FY + 1.1, b.z - 1.55, 3.4, 0.5, 0.12, CYAN, 0, 0.6);
    k.box(b.x, FY, b.z + 0.6, 0.12, 1.5, 0.12, STEEL_D);
    k.prism(b.x, FY + 1.55, b.z + 0.6, 0.09, 0.22, 0x14181c, 8);
    k.box(b.x, FY + 0.45, b.z + 0.9, 0.5, 0.9, 0.5, WOOD);
    this.boothGlowMat = mats.unique({ color: 0x10242a, emissive: CYAN, emissiveIntensity: 0.8, roughness: 0.4 });
    const glow = new THREE.Mesh(new THREE.BoxGeometry(1.4, 0.05, 0.2), this.boothGlowMat);
    glow.position.set(b.x, FY + 2.05, b.z - 1.45); glow.name = `recording-booth-${label}-glow`; r.group.add(glow);
    r.lamp(b.x, FY + 2.2, b.z, 3.2);
    r.seat(b.x, FY, b.z + 0.9, Math.PI);
    r.look(b.x, FY, b.z + 1.9, 0);
  }
  private buildDesk(k: DressKit, r: Room) {
    const dx = this.deskPos.x, dz = this.deskPos.z;
    k.box(dx, FY, dz, 4.8, 1.05, 1.2, STEEL_D);
    k.box(dx, FY + 1.05, dz, 5.0, 0.06, 1.4, PANEL);
    r.solid(dx, FY, dz, 2.4, 0.52, 0.6);
    this.deskGlowMat = mats.unique({ color: 0x241a08, emissive: AMBER, emissiveIntensity: 0.8, roughness: 0.4 });
    const strip = new THREE.Mesh(new THREE.BoxGeometry(4.4, 0.06, 0.14), this.deskGlowMat);
    strip.position.set(dx, FY + 1.16, dz - 0.55); strip.name = 'recording-desk-glow'; r.group.add(strip);
    const faders = new THREE.InstancedMesh(new THREE.BoxGeometry(0.07, 0.05, 0.34), mats.std({ roughness: 0.5 }), 32);
    const dummy = new THREE.Object3D(); const col = new THREE.Color();
    for (let i = 0; i < 32; i++) {
      dummy.position.set(dx - 2.1 + (i % 8) * 0.6, FY + 1.12, dz + 0.3 + Math.floor(i / 8) * 0.06);
      dummy.rotation.set(0, 0, 0); dummy.scale.setScalar(1); dummy.updateMatrix();
      faders.setMatrixAt(i, dummy.matrix);
      faders.setColorAt(i, col.setHex(FADER_NAMES[i % 8].length > 4 ? AMBER : CYAN));
    }
    faders.name = 'recording-faders'; faders.instanceMatrix.needsUpdate = true;
    if (faders.instanceColor) faders.instanceColor.needsUpdate = true;
    r.group.add(faders);
    for (let i = 0; i < 8; i++) {
      const cap = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.09, 0.12), mats.std({ color: 0x1a1a1c, emissive: i % 2 ? AMBER : CYAN, emissiveIntensity: 0.9 }));
      cap.position.set(dx - 2.1 + i * 0.6, FY + 1.2, dz + 0.3); cap.name = `recording-cap-${i}`;
      r.group.add(cap); this.faderHandles.push(cap);
    }
    for (const s of [-1, 1]) {
      k.box(dx + s * 1.9, FY + 1.1, dz - 0.45, 0.5, 0.4, 0.35, WOOD);
      k.prism(dx + s * 1.9, FY + 1.42, dz - 0.45, 0.18, 0.12, 0x111820, 8);
      k.box(dx + s * 1.9, FY + 1.62, dz - 0.45, 0.55, 0.3, 0.08, 0x14181c);
    }
    this.screenTex = canvasTex(512, 288, () => {});
    const sm = mats.unique({ map: this.screenTex, emissive: 0xffffff, emissiveIntensity: 0.9, roughness: 0.4 }); sm.emissiveMap = this.screenTex;
    const scr = new THREE.Mesh(new THREE.PlaneGeometry(3.6, 2.0), sm);
    scr.position.set(dx, FY + 1.9, dz - 0.62); scr.name = 'recording-screen'; r.group.add(scr);
    this.screenCtx = this.screenTex.image.getContext('2d') as CanvasRenderingContext2D;
    this.drawScreen(0);
    r.lamp(dx, FY + 2.4, dz, 4.0);
    r.look(dx, FY, dz + 1.7, Math.PI);
  }
  private buildListening(k: DressKit, r: Room) {
    for (let row = 0; row < 2; row++) for (let i = 0; i < 3; i++) {
      const x = this.X(4.6 + i * 1.6), z = this.Z(1.8 + row * 1.7);
      k.box(x, FY, z, 1.3, 0.45, 0.9, 0x7a3a4a);
      k.box(x, FY + 0.45, z - 0.35, 1.3, 0.6, 0.22, 0x6a3040);
      r.seat(x, FY + 0.45, z, Math.PI);
    }
    for (const s of [-1, 1]) k.box(this.X(6.8), FY + 1.3, this.Z(s * 3.2), 0.5, 0.6, 0.4, WOOD);
    k.box(this.X(6.8), FY, this.Z(0), 0.9, 1.1, 6.2, PANEL);
    r.lamp(this.X(6.8), FY + 2.4, this.Z(0), 4.0);
    r.look(this.X(5.4), FY, this.Z(1.8), -Math.PI / 2);
  }
  private buildPiano(k: DressKit, r: Room) {
    const px = this.X(7.8), pz = this.Z(4.6);
    k.box(px, FY, pz, 1.5, 0.7, 2.6, 0x14161a);
    k.box(px, FY + 0.7, pz, 1.5, 0.08, 2.6, 0x1e2228);
    k.prism(px, FY + 0.85, pz - 0.9, 0.55, 0.35, 0x14161a, 4);
    for (let i = 0; i < 14; i++) k.box(px - 0.6 + i * 0.09, FY + 0.76, pz + 1.05, 0.07, 0.02, 0.35, i % 2 ? 0x22262c : CREAM);
    r.solid(px, FY, pz, 0.75, 0.35, 1.3);
    r.lamp(px, FY + 2.2, pz, 3.2);
    r.seat(px, FY, pz + 1.9, Math.PI);
    r.look(px, FY, pz + 2.1, Math.PI);
  }
  private buildInstrumentRack(k: DressKit, r: Room) {
    k.box(this.X(0), FY, this.Z(5.9), 11, 0.9, 0.4, WOOD);
    r.solid(this.X(0), FY, this.Z(5.9), 5.5, 0.45, 0.2);
    const inst = new THREE.InstancedMesh(new THREE.BoxGeometry(0.5, 1.0, 0.14), mats.std({ roughness: 0.55 }), 12);
    const dummy = new THREE.Object3D(); const col = new THREE.Color();
    for (let i = 0; i < 12; i++) {
      dummy.position.set(this.X(-5.0 + i * 0.9), FY + 1.45, this.Z(5.85));
      dummy.rotation.set(0, 0, (i % 3 - 1) * 0.05); dummy.scale.setScalar(1); dummy.updateMatrix();
      inst.setMatrixAt(i, dummy.matrix);
      inst.setColorAt(i, col.setHex(INSTR_COLORS[i % INSTR_COLORS.length]));
    }
    inst.name = 'recording-instruments'; inst.instanceMatrix.needsUpdate = true;
    if (inst.instanceColor) inst.instanceColor.needsUpdate = true;
    r.group.add(inst);
    for (const s of [-1, 1]) { k.prism(this.X(s * 5.2), FY + 2.2, this.Z(5.8), 0.3, 0.5, STEEL_D, 6); k.box(this.X(s * 5.2), FY + 2.2, this.Z(5.8), 0.6, 0.04, 0.4, 0x1a1a1c); }
    r.look(this.X(0), FY, this.Z(5.0), Math.PI);
  }
  private buildProducerDesk(k: DressKit, r: Room) {
    const px = this.producerPos.x, pz = this.producerPos.z;
    k.box(px, FY, pz, 3.2, 1.05, 0.9, WOOD);
    k.box(px, FY + 1.05, pz, 3.4, 0.05, 1.05, 0x8a6a42);
    for (let i = 0; i < 3; i++) k.box(px - 1.1 + i * 1.1, FY + 1.1, pz, 0.8, 0.03, 0.5, 0xf4f0e0, -0.12 * i);
    k.box(px + 1.2, FY + 1.1, pz, 0.3, 0.25, 0.25, RED, 0, 1.0);
    r.solid(px, FY, pz, 1.6, 0.52, 0.45);
    r.lamp(px, FY + 2.3, pz, 3.4);
    r.seat(px, FY, pz + 1.4, Math.PI);
    r.look(px, FY, pz + 1.6, Math.PI);
  }
  private person(female: boolean, x: number, z: number, yaw: number, clip: 'idle' | 'sit', kind: Person['kind']): CharacterModel {
    const m = new CharacterModel(female ? MODELS.woman : MODELS.man);
    m.applyLook(randomLook('casual', female, () => 0.2 + this.people.length * 0.13));
    m.object.position.set(x, FY, z); m.object.rotation.y = yaw; m.object.visible = false;
    this.room.group.add(m.object);
    m.whenReady.then(() => m.play(clip, 0)).catch(() => {});
    this.people.push({ model: m, phase: this.people.length * 1.31, kind });
    return m;
  }
  private buildPeople() {
    this.person(true, this.boothA.x, this.boothA.z + 0.9, Math.PI, 'sit', 'singer');
    this.person(false, this.boothB.x, this.boothB.z + 0.9, Math.PI, 'sit', 'singer');
    this.person(false, this.X(7.8), this.Z(6.5), Math.PI, 'idle', 'pianist');
    this.person(true, this.X(5.4), this.Z(1.8), Math.PI, 'sit', 'listener');
    this.person(true, this.producerPos.x, this.producerPos.z + 1.4, Math.PI, 'idle', 'producer');
  }
  private drawScreen(t: number) {
    const g = this.screenCtx; if (!g) return;
    g.fillStyle = '#0e1420'; g.fillRect(0, 0, 512, 288);
    g.fillStyle = '#ffd76a'; g.font = 'bold 28px monospace'; g.textAlign = 'left';
    g.fillText(this.take ? 'TRACKING - LIVE TAKE' : this.mix ? 'MIX SHIFT - FADERS' : 'BAYLINE RECORDING', 18, 38);
    g.font = '19px monospace';
    FADER_NAMES.forEach((n, i) => {
      const on = this.mix && this.mix.target === i;
      g.fillStyle = on ? '#ffd76a' : this.mix && i < this.mix.step ? '#3ae07a' : '#5a7a88';
      g.fillText(`${on ? '>> ' : '   '}${n}${this.mix && this.mix.sel === i ? '  [SEL]' : ''}`, 18, 76 + i * 20);
    });
    g.fillStyle = '#ff6a5a';
    g.fillText(this.take ? `hits ${this.take.hits}/8   misses ${this.take.misses}/3` : this.mix ? `fader ${this.mix.step + 1}/6 - hold ${Math.round(this.mix.hold * 100)}%` : '2 booths - 8 faders - 1 producer', 18, 272);
    void t;
    this.screenTex.needsUpdate = true;
  }
  private tickRoom(t: number, dt: number) {
    const open = this.open();
    const near = Math.hypot(this.game.player.position.x - CX, this.game.player.position.z - CZ) < 600;
    for (const p of this.people) {
      p.model.object.visible = open;
      if (!open || !near) continue;
      p.model.update(dt);
      if (p.kind === 'singer') p.model.object.rotation.y = Math.PI + Math.sin(t * 2.2 + p.phase) * 0.18;
      else if (p.kind === 'pianist') p.model.object.rotation.y = Math.PI + Math.sin(t * 1.1 + p.phase) * 0.1;
      else if (p.kind === 'producer') p.model.object.rotation.y = Math.PI + Math.sin(t * 0.7 + p.phase) * 0.15;
      else p.model.object.rotation.y += Math.sin(t * 0.4 + p.phase) * 0.0015;
    }
    const night = this.game.gfx.night;
    if (this.deskGlowMat) this.deskGlowMat.emissiveIntensity = 0.6 + night * 0.9 + (this.mix ? 0.6 : 0);
    if (this.boothGlowMat) this.boothGlowMat.emissiveIntensity = (0.5 + night * 1.1) * (this.take ? 1.6 : 1);
    if (near) for (let i = 0; i < this.faderHandles.length; i++)
      this.faderHandles[i].position.y = FY + 1.2 + Math.sin(t * 2 + i * 0.9) * 0.015;
    this.screenTimer -= dt;
    if (this.screenTimer <= 0 && near) { this.screenTimer = 0.5; this.drawScreen(t); }
  }
  private newZone() {
    if (!this.take) return;
    const w = 0.14 + Math.random() * 0.08;
    const lo = 0.15 + Math.random() * (0.7 - w);
    this.take.zoneLo = lo; this.take.zoneHi = lo + w;
  }
  private sweepPos(): number {
    if (!this.take) return 0;
    const ph = (this.take.elapsed * 0.55) % 2;
    return ph < 1 ? ph : 2 - ph;
  }
  private startTake() {
    this.take = { hits: 0, misses: 0, elapsed: 0, left: 90, zoneLo: 0.4, zoneHi: 0.58 };
    this.pTitle.textContent = 'TRACKING - BAYLINE STUDIO';
    this.panel.style.display = 'block';
    this.game.bus.emit('toast', { big: 'ROLLING - TRACKING', small: 'Hit E in the green zone 8 times - 3 misses ends the take' });
  }
  private endTake(ok: boolean) {
    this.panel.style.display = 'none'; this.hint.style.opacity = '0';
    if (ok && this.take) {
      const pay = 150 + Math.floor(Math.random() * 151);
      this.game.bus.emit('cash', { amount: pay, reason: 'tracking take' });
      this.game.bus.emit('toast', { big: 'TAKE KEPT', small: `8 hits - the producer loves it: ${pay} dollars` });
    } else if (this.take && this.take.misses >= 3) {
      this.game.bus.emit('toast', { big: 'TAKE SCRAPPED', small: 'Three misses - the booth goes quiet. No pay.' });
    } else if (this.take && this.take.hits > 0) {
      this.game.bus.emit('toast', { big: 'TAKE ENDED', small: `Only ${this.take.hits}/8 hits - no pay` });
    }
    this.take = null;
  }
  private startMix() {
    this.mix = { step: 0, target: Math.floor(Math.random() * 8), sel: 0, hold: 0, left: 300 };
    this.pTitle.textContent = 'MIX SHIFT - SET THE FADERS';
    this.panel.style.display = 'block';
    this.game.bus.emit('toast', { big: 'MIX SHIFT', small: `Set ${FADER_NAMES[this.mix.target]} first - A/D pick, hold E 1 s` });
  }
  private endMix(ok: boolean) {
    this.panel.style.display = 'none'; this.hint.style.opacity = '0';
    if (ok && this.mix) {
      const pay = 150 + Math.floor(Math.random() * 151);
      this.game.bus.emit('cash', { amount: pay, reason: 'mix shift' });
      this.game.bus.emit('toast', { big: 'MIX DELIVERED', small: `All 6 faders set: ${pay} dollars` });
    } else if (this.mix && this.mix.step > 0) {
      this.game.bus.emit('toast', { big: 'MIX SHIFT ENDED', small: `Only ${this.mix.step}/6 faders - no pay` });
    }
    this.mix = null;
  }
  private updateMix(dt: number) {
    if (!this.mix) return;
    if (this.game.input.pressed('KeyA')) this.mix.sel = (this.mix.sel + 7) % 8;
    if (this.game.input.pressed('KeyD')) this.mix.sel = (this.mix.sel + 1) % 8;
    const body = `FADER ${this.mix.step + 1}/6 - set: ${FADER_NAMES[this.mix.target]} - selected: ${FADER_NAMES[this.mix.sel]} - hold ${(this.mix.hold * 100).toFixed(0)}% - ${Math.ceil(this.mix.left)} s`;
    if (body !== this.lastBody) { this.pBody.textContent = body; this.lastBody = body; }
    this.pFill.style.width = `${Math.min(100, this.mix.hold * 100)}%`;
    this.pZone.style.display = 'none';
    if (this.game.input.down('KeyE')) {
      this.mix.hold += dt;
      if (this.mix.hold >= 1) {
        if (this.mix.sel === this.mix.target) {
          this.mix.step++;
          if (this.mix.step >= 6) { this.endMix(true); return; }
          this.mix.target = Math.floor(Math.random() * 8);
          this.mix.sel = 0; this.mix.hold = 0;
        } else {
          this.game.bus.emit('toast', { big: 'WRONG FADER', small: `${FADER_NAMES[this.mix.sel]} was not ${FADER_NAMES[this.mix.target]} - reset` });
          this.mix.hold = 0; this.mix.sel = 0;
        }
      }
    } else this.mix.hold = Math.max(0, this.mix.hold - dt * 2);
  }
  update(dt: number) {
    const p = this.game.player.position;
    const pd = Math.hypot(p.x - CX, p.z - CZ);
    this.visible = this.room.group.visible;
    if (pd < 150) this.game.frameBlips.push({ x: CX, z: CZ, color: '#ffb03a' });
    this.signMat.emissiveIntensity = 1.1 + this.game.gfx.night * 0.6;
    const dim = !this.open();
    if (dim !== this.dimmed) { this.dimmed = dim; if (this.kitMat) this.kitMat.color.setScalar(dim ? 0.3 : 1); }
    if (this.take) {
      const booth = this.dist(this.boothA.x, this.boothA.z + 1.9) < this.dist(this.boothB.x, this.boothB.z + 1.9) ? this.boothA : this.boothB;
      if (pd > 600 || this.game.player.vehicle || !this.open() || this.dist(booth.x, booth.z + 1.9) > 3.2) { this.endTake(false); return; }
      this.take.elapsed += dt; this.take.left -= dt;
      if (this.take.left <= 0) { this.endTake(false); return; }
      const pos = this.sweepPos();
      this.pFill.style.width = `${(pos * 100).toFixed(1)}%`;
      this.pZone.style.display = 'block';
      this.pZone.style.left = `${(this.take.zoneLo * 100).toFixed(1)}%`;
      this.pZone.style.width = `${((this.take.zoneHi - this.take.zoneLo) * 100).toFixed(1)}%`;
      const body = `hits ${this.take.hits}/8 - misses ${this.take.misses}/3 - ${Math.ceil(this.take.left)} s - E in the green`;
      if (body !== this.lastBody) { this.pBody.textContent = body; this.lastBody = body; }
      if (this.game.input.pressed('KeyE')) {
        if (pos >= this.take.zoneLo && pos <= this.take.zoneHi) {
          this.take.hits++; this.newZone();
          if (this.take.hits >= 8) { this.endTake(true); return; }
        } else {
          this.take.misses++;
          this.game.bus.emit('toast', { big: 'OFF MIC', small: `The sweep was at ${Math.round(pos * 100)}% - wait for the green` });
          if (this.take.misses >= 3) { this.endTake(false); return; }
        }
      }
      this.hint.style.opacity = '0';
      return;
    }
    if (this.mix) {
      if (pd > 600 || this.game.player.vehicle || !this.open() || this.dist(this.deskPos.x, this.deskPos.z + 1.7) > 3.2) {
        this.panel.style.display = 'none'; this.mix = null; this.hint.style.opacity = '0';
        this.game.bus.emit('toast', { big: 'MIX SHIFT DROPPED', small: 'You walked away from the desk' });
        return;
      }
      this.mix.left -= dt;
      if (this.mix.left <= 0) { this.endMix(false); return; }
      this.updateMix(dt);
      this.hint.style.opacity = '0';
      return;
    }
    if (pd > 600 || this.game.player.vehicle) { this.hint.style.opacity = '0'; return; }
    if (!this.open()) {
      this.hint.textContent = 'BAYLINE RECORDING - CLOSED (10:00-23:00)';
      this.hint.style.opacity = pd < 60 ? '1' : '0';
      return;
    }
    const nearBooth = this.dist(this.boothA.x, this.boothA.z + 1.9) < 2.8 || this.dist(this.boothB.x, this.boothB.z + 1.9) < 2.8;
    const nearDesk = this.dist(this.deskPos.x, this.deskPos.z + 1.7) < 2.8;
    const nearProducer = this.dist(this.producerPos.x, this.producerPos.z + 1.6) < 2.3;
    this.hint.textContent = nearBooth ? 'E - Track a take: 90 s, 8 hits, 150-300 dollars'
      : nearDesk ? 'E - Mix shift: 5 min, set 6 faders, 150-300 dollars'
      : nearProducer ? 'E - Producer listen: 10 dollars, +10 HP' : '';
    this.hint.style.opacity = this.hint.textContent ? '1' : '0';
    if (!this.game.input.pressed('KeyE')) return;
    if (nearBooth) this.startTake();
    else if (nearDesk) this.startMix();
    else if (nearProducer) {
      if (this.game.time < this.listenCdUntil) this.game.bus.emit('toast', { big: 'PRODUCER', small: 'The producer is listening to the last take - wait a moment' });
      else if (this.game.player.cash < 10) this.game.bus.emit('toast', { big: 'PRODUCER', small: 'A listen is 10 dollars' });
      else {
        this.listenCdUntil = this.game.time + 30;
        this.game.bus.emit('cash', { amount: -10, reason: 'producer listen' });
        this.game.player.health = Math.min((this.game.player as any).maxHealth ?? 100, this.game.player.health + 10);
        this.game.bus.emit('toast', { big: 'LISTEN IN', small: '+10 HP - great taste, producer' });
      }
    }
  }
}

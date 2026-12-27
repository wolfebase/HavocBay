/**
 * S198 — The Dream Lab: a 20 x 12 m walk-in nap clinic at (241, -559), south door
 * facing +z, on the Room / INTERIORS pattern (id 'dreamlab'). Six glowing nap
 * pods, a dream-lab bench, a sleep-mask rack, a waking lounge and a whiteboard
 * of dream symbols. Press E at a pod for a 10 dollar dream: the room dims and
 * the player dream-flies a skyline collecting 5 motes in order for 150-350
 * dollars. Mask rack: 5 dollars, +10 HP and a 5 minute lucid flag. Whiteboard:
 * a 3-step symbol quiz, 2 correct pays 50. Open 10:00-23:00.
 * Written with a north door; turnRoom() turns it round, so player positions go through turned().
 */
import * as THREE from 'three';
import type { Game, System } from '../core/Game';
import { Room, doorMaterial, pane, glowPanel } from './Interiors';
import { DressKit, sharedDressMaterial } from './DressKit';
import { roomShell } from './RoomShell';
import { turnRoom, turned } from './RoomTurn';
import { canvasTex, mergeGeos } from './Materials';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { mats } from '../render/Mats';

const CX = 241, CZ = -559, W = 20, D = 12, FY = 0.18, H = 3.6, HW = W / 2, HD = D / 2;
const DREAM_TIME = 180, POD_PRICE = 10, MASK_PRICE = 5;
const PODS: [number, number][] = [[-8.5, -3.2], [-5.5, -3.2], [-2.5, -3.2], [-8.5, 3.2], [-5.5, 3.2], [-2.5, 3.2]];
const EMPTY_POD = 2;
const SYMBOLS = ['MOON', 'WAVE', 'STAR', 'KEY', 'TIDE', 'ANCHOR'];
const QUIZ: { q: string; opts: string[]; ans: number }[] = [
  { q: 'Which symbol means a long sleep?', opts: ['STAR', 'MOON', 'KEY'], ans: 1 },
  { q: 'A WAVE in a dream means what?', opts: ['Trouble ahead', 'A tide is turning', 'Loud music'], ans: 1 },
  { q: 'Which symbol unlocks a door?', opts: ['TIDE', 'ANCHOR', 'KEY'], ans: 2 },
];
const MOTE_SPOTS: [number, number][] = [[-220, 150], [-80, 240], [60, 90], [190, 220], [0, 170]];

export class RoomDreamLab implements System {
  private hint: HTMLDivElement; private panel: HTMLDivElement; private pTitle: HTMLDivElement;
  private pBody: HTMLDivElement; private pFill: HTMLDivElement;
  private dream: HTMLDivElement; private dreamCv: HTMLCanvasElement; private dreamCtx: CanvasRenderingContext2D;
  private screenCv: HTMLCanvasElement; private screenCtx: CanvasRenderingContext2D; private screenTex: THREE.CanvasTexture;
  private room!: Room; private signMat!: THREE.MeshStandardMaterial; private kitMat: THREE.MeshStandardMaterial | null = null;
  private tech!: CharacterModel;
  private pods!: THREE.InstancedMesh; private sleepers!: THREE.InstancedMesh; private lounge!: THREE.InstancedMesh; private motes!: THREE.InstancedMesh;
  private podPos = { x: CX + PODS[EMPTY_POD][0], z: CZ + PODS[EMPTY_POD][1] };
  private maskPos = { x: CX - 9.4, z: CZ - 1.5 }; private boardPos = { x: CX + 5.5, z: CZ - 5.5 };
  private visible = false; private dimmed = false; private lastBody = '';
  private dreaming = false; private dreamLeft = 0; private moteIdx = 0; private dx = 0; private dy = 150; private drawAcc = 0;
  private quizOn = false; private quizStep = 0; private quizSel = 0; private quizGood = 0; private quizHold = 0;
  private lucidUntil = 0; private maskReadyAt = 0;
  private dummy = new THREE.Object3D(); private col = new THREE.Color();
  private towers: { x: number; w: number; h: number }[] = [];

  constructor(private game: Game) {
    (game as any).dreamlab = this;
    const mk = (css: string) => { const d = document.createElement('div'); d.style.cssText = css; (document.getElementById('ui') ?? document.body).appendChild(d); return d; };
    this.hint = mk('position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#cfe8ff;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center');
    this.panel = mk('position:fixed;left:50%;bottom:132px;transform:translateX(-50%);width:440px;background:rgba(16,12,42,.92);border:1px solid #7a6ae8;border-radius:10px;padding:12px 16px;color:#e8e4ff;font-family:Rajdhani,sans-serif;z-index:35;display:none;box-shadow:0 0 26px rgba(122,106,232,.4)');
    this.pTitle = document.createElement('div'); this.pTitle.style.cssText = 'font-size:22px;font-weight:800;letter-spacing:2px;color:#b8aaff;text-align:center';
    this.pBody = document.createElement('div'); this.pBody.style.cssText = 'font-size:16px;text-align:center;margin-top:4px;min-height:22px';
    this.pFill = document.createElement('div'); this.pFill.style.cssText = 'height:100%;width:100%;background:linear-gradient(90deg,#7a6ae8,#39d0ff)';
    const bar = document.createElement('div'); bar.style.cssText = 'position:relative;height:14px;margin-top:10px;background:#1a1440;border:1px solid #7a6ae8;border-radius:7px;overflow:hidden'; bar.append(this.pFill);
    this.panel.append(this.pTitle, this.pBody, bar);
    this.dream = mk('position:fixed;inset:0;background:rgba(4,2,18,.86);display:none;align-items:center;justify-content:center;z-index:40;pointer-events:none');
    this.dreamCv = document.createElement('canvas'); this.dreamCv.width = 640; this.dreamCv.height = 360;
    this.dreamCv.style.cssText = 'width:min(860px,92vw);border:2px solid #7a6ae8;border-radius:12px;box-shadow:0 0 60px rgba(122,106,232,.7)';
    this.dream.append(this.dreamCv); this.dreamCtx = this.dreamCv.getContext('2d')!;
    this.screenCv = document.createElement('canvas'); this.screenCv.width = 512; this.screenCv.height = 256;
    this.screenCtx = this.screenCv.getContext('2d')!;
    this.screenTex = new THREE.CanvasTexture(this.screenCv); this.screenTex.colorSpace = THREE.SRGBColorSpace;
    for (let i = 0; i < 22; i++) this.towers.push({ x: -320 + i * 30, w: 18 + (i * 37 % 14), h: 60 + (i * 53 % 120) });
    this.build(); this.buildTech();
    turnRoom(this.room, CX, CZ);
  }

  debug() {
    return { active: this.open(), visible: this.visible, x: CX, z: CZ, dreamers: this.dreaming ? 6 : 5,
      dreaming: this.dreaming, mote: this.moteIdx, dreamLeft: Math.ceil(this.dreamLeft),
      lucid: this.game.time < this.lucidUntil, quiz: this.quizOn ? this.quizStep : -1, tod: +this.game.gfx.timeOfDay.toFixed(2) };
  }
  private X(u: number) { return CX + u; } private Z(v: number) { return CZ + v; }
  private open() { const h = this.game.gfx.timeOfDay; return h >= 10 && h < 23; }
  private dist(x: number, z: number) { const p = turned(this.game.player.position, CX, CZ); return Math.hypot(p.x - x, p.z - z); }
  private heal(n: number) { this.game.player.health = Math.min((this.game.player as any).maxHealth ?? 100, this.game.player.health + n); }

  private build() {
    const root = new THREE.Group(); root.name = 'dreamlab-root'; this.game.gfx.scene.add(root);
    const r = new Room('Dream Lab', this.game.world, root, 0xcfe8ff); this.room = r; const k = r.kit;
    // floor: dark teal tiles, pod row carpet, lounge carpet
    for (let i = 0; i < 33; i++) for (let j = 0; j < 20; j++) k.box(this.X(-HW + 0.3 + i * 0.6), FY, this.Z(-HD + 0.3 + j * 0.6), 0.6, 0.02, 0.6, (i + j) % 2 ? 0x24304a : 0x1e283e, 0, 0, 4);
    k.box(this.X(-5.5), FY + 0.02, CZ, 8.4, 0.02, 8.6, 0x2c1e52, 0, 0, 4);
    k.box(this.X(6.5), FY + 0.02, CZ, 7.4, 0.02, 10.6, 0x4a2440, 0, 0, 4);
    // south wall + side walls
    k.box(CX, FY, this.Z(HD), W, H, 0.15, 0xd8d4e8); r.solid(CX, FY, this.Z(HD), HW, H / 2, 0.08);
    for (const s of [-1, 1]) {
      k.box(this.X(s * HW), FY, CZ, 0.15, H, D, 0xd8d4e8); r.solid(this.X(s * HW), FY, CZ, 0.08, H / 2, HD);
      k.box(this.X(s * HW), FY, CZ, 0.1, 1.2, D, 0x3a3458); // base trim
    }
    // north wall with door gap + glass panels
    k.box(this.X(-7.2), FY, this.Z(-HD), 5.6, H, 0.15, 0xd8d4e8); k.box(this.X(7.2), FY, this.Z(-HD), 5.6, H, 0.15, 0xd8d4e8);
    k.box(CX, FY + 2.6, this.Z(-HD), 2.4, H - 2.6, 0.15, 0xd8d4e8);
    r.solid(this.X(-7.2), FY, this.Z(-HD), 2.8, H / 2, 0.08); r.solid(this.X(7.2), FY, this.Z(-HD), 2.8, H / 2, 0.08);
    r.solid(CX, FY + 2.6, this.Z(-HD), 1.2, (H - 2.6) / 2, 0.08);
    for (const s of [-1, 1]) {
      k.box(this.X(s * 4.6), FY, this.Z(-HD), 2.4, 1.1, 0.15, 0xd8d4e8);
      k.box(this.X(s * 4.6), FY + 2.5, this.Z(-HD), 2.4, H - 2.5, 0.15, 0xd8d4e8);
      pane(r.ext, this.X(s * 4.6), FY + 1.1, this.Z(-HD), 2.4, 1.4, 0.03, 'dreamlab-glass');
      r.window(this.X(s * 4.6), FY + 1.8, this.Z(-HD), 0, -1, 1.2);
      r.impostor(glowPanel(this.X(s * 4.6), FY + 1.1, this.Z(-HD - 0.25), 2.4, 1.4, 0.02, 0x8a7aff, 'dreamlab-impostor'));
    }
    r.ceiling(-HW, -HD, HW, HD, FY + H, 0xe8e6f2);
    for (const [u, v] of [[-8, -4], [-4, -4], [0, -4], [4, -4], [8, -4], [-8, 4], [-4, 4], [0, 4], [4, 4], [8, 4]] as [number, number][]) r.panel(this.X(u), FY + H, this.Z(v));
    // ---- 6 nap pods (one InstancedMesh) ----
    const podGeo = mergeGeos([
      new THREE.BoxGeometry(2.2, 0.5, 1.3).translate(0, 0.25, 0),
      new THREE.CylinderGeometry(0.58, 0.68, 1.05, 8).translate(0, 1.0, 0),
      new THREE.SphereGeometry(0.58, 8, 6).translate(0, 1.52, 0),
    ]);
    this.pods = new THREE.InstancedMesh(podGeo, mats.std({ roughness: 0.35, metalness: 0.2, emissive: 0x5544aa, emissiveIntensity: 0.35 }), 6);
    this.pods.name = 'dreamlab-pods';
    const podCols = [0x6a5ae0, 0x2a8ac8, 0x7a4ac8, 0x2ac88a, 0xc85a8a, 0x4ac8c0];
    PODS.forEach(([u, v], i) => {
      this.dummy.position.set(this.X(u), FY, this.Z(v)); this.dummy.rotation.set(0, 0, 0); this.dummy.scale.setScalar(1);
      this.dummy.updateMatrix(); this.pods.setMatrixAt(i, this.dummy.matrix); this.pods.setColorAt(i, this.col.setHex(podCols[i]));
      k.boxC(this.X(u), FY + 2.35, this.Z(v), 1.4, 0.08, 0.5, 0xffe8a0, 0, 0, 0, 1.6); // glow strip above pod
      r.solid(this.X(u), FY, this.Z(v), 1.1, 1.2, 0.65);
    });
    this.pods.instanceMatrix.needsUpdate = true; if (this.pods.instanceColor) this.pods.instanceColor.needsUpdate = true;
    r.group.add(this.pods);
    // sleepers floating in 5 pods (one InstancedMesh: torso + head)
    const figGeo = mergeGeos([new THREE.CylinderGeometry(0.22, 0.28, 0.8, 6).translate(0, 0.5, 0), new THREE.SphereGeometry(0.17, 6, 5).translate(0, 1.08, 0)]);
    this.sleepers = new THREE.InstancedMesh(figGeo, mats.std({ roughness: 0.8 }), 5);
    this.sleepers.name = 'dreamlab-sleepers';
    const sleeperPods = [0, 1, 3, 4, 5];
    sleeperPods.forEach((pi, i) => this.sleepers.setColorAt(i, this.col.setHex([0xd8b090, 0x8a9ab8, 0xb8c8a0, 0xd8a8b8, 0xa8d8c8][i])));
    if (this.sleepers.instanceColor) this.sleepers.instanceColor.needsUpdate = true;
    r.group.add(this.sleepers);
    // ---- dream-lab bench + monitors ----
    k.box(this.X(0), FY, this.Z(-1), 4.4, 0.85, 1.0, 0x2a2a44); r.solid(this.X(0), FY, this.Z(-1), 2.2, 0.42, 0.5);
    for (let i = 0; i < 3; i++) { k.box(this.X(-1.4 + i * 1.4), FY + 0.85, this.Z(-1), 0.9, 0.6, 0.08, 0x101830); k.boxC(this.X(-1.4 + i * 1.4), FY + 1.15, this.Z(-1.05), 0.8, 0.5, 0.03, [0x39d0ff, 0x7a6ae8, 0x39ff9a][i], 0, 0, 0, 1.4); }
    r.lamp(this.X(0), FY + 2.4, this.Z(-1), 3.6);
    // ---- pod screen on south wall (live canvas) ----
    this.drawScreen();
    const screen = new THREE.Mesh(new THREE.PlaneGeometry(7, 2.6), new THREE.MeshStandardMaterial({ map: this.screenTex, emissiveMap: this.screenTex, emissive: 0xffffff, emissiveIntensity: 1.0, roughness: 0.4 }));
    screen.position.set(this.X(1), FY + 2.1, this.Z(HD) - 0.12); screen.rotation.y = Math.PI; screen.name = 'dreamlab-screen'; r.group.add(screen);
    k.box(this.X(1), FY + 2.1, this.Z(HD) - 0.06, 7.3, 2.9, 0.06, 0x141428);
    // ---- mask rack on west wall ----
    k.box(this.maskPos.x, FY, this.maskPos.z, 0.4, 1.9, 2.2, 0x4a3a7a); r.solid(this.maskPos.x, FY, this.maskPos.z, 0.2, 0.95, 1.1);
    for (let i = 0; i < 5; i++) k.lump(this.maskPos.x + 0.28, FY + 0.35 + i * 0.32, this.maskPos.z - 0.8 + (i % 2) * 1.6, 0.16, 0.08, 0.22, [0x1a1a2a, 0x2a2a44, 0x442a44][i % 3]);
    k.boxC(this.maskPos.x + 0.3, FY + 2.1, this.maskPos.z, 1.6, 0.3, 0.05, 0x39d0ff, 0, 0, 0, 1.2);
    // ---- whiteboard on north wall ----
    k.box(this.boardPos.x, FY + 1.8, this.boardPos.z, 4.4, 1.6, 0.08, 0xe8eef4); r.solid(this.boardPos.x, FY + 1.8, this.boardPos.z, 2.2, 0.8, 0.04);
    for (let i = 0; i < 6; i++) k.lump(this.X(4.2 + i * 0.72), FY + 2.1 + (i % 2) * 0.6, this.Z(-5.42), 0.2, 0.2, 0.04, [0x7a6ae8, 0x39d0ff, 0xffd23f, 0x39ff9a, 0xff7ab0, 0xffffff][i]);
    r.look(this.X(5.5), FY, this.Z(-4.2), 0);
    // ---- waking lounge: 4 chairs + 2 seated figures (one InstancedMesh) ----
    const chairGeo = mergeGeos([new THREE.BoxGeometry(0.9, 0.12, 0.85).translate(0, 0.45, 0), new THREE.BoxGeometry(0.9, 0.85, 0.12).translate(0, 0.85, -0.4), new THREE.BoxGeometry(0.9, 0.12, 0.85).translate(0, 0.15, 0)]);
    const chairs = new THREE.InstancedMesh(chairGeo, mats.std({ roughness: 0.7 }), 4);
    chairs.name = 'dreamlab-chairs';
    [[7.6, -4.2], [8.8, -4.2], [7.6, 4.2], [8.8, 4.2]].forEach(([u, v], i) => {
      this.dummy.position.set(this.X(u), FY, this.Z(v)); this.dummy.rotation.set(0, -Math.PI / 2, 0); this.dummy.scale.setScalar(1);
      this.dummy.updateMatrix(); chairs.setMatrixAt(i, this.dummy.matrix); chairs.setColorAt(i, this.col.setHex([0x8a3a5a, 0x2a5a8a, 0x5a3a8a, 0x2a8a6a][i]));
    });
    chairs.instanceMatrix.needsUpdate = true; if (chairs.instanceColor) chairs.instanceColor.needsUpdate = true; r.group.add(chairs);
    this.lounge = new THREE.InstancedMesh(figGeo, mats.std({ roughness: 0.8 }), 2);
    this.lounge.name = 'dreamlab-lounge';
    this.lounge.setColorAt(0, this.col.setHex(0xd8a890)); this.lounge.setColorAt(1, this.col.setHex(0x90a8d8));
    if (this.lounge.instanceColor) this.lounge.instanceColor.needsUpdate = true; r.group.add(this.lounge);
    k.box(this.X(6.2), FY, this.Z(0), 1.6, 0.45, 3.2, 0x3a2a44); // journal table
    r.solid(this.X(6.2), FY, this.Z(0), 0.8, 0.22, 1.6);
    for (let i = 0; i < 4; i++) k.box(this.X(6.2 - 0.5 + i * 0.32), FY + 0.45, this.Z(i % 2 ? 0.4 : -0.4), 0.24, 0.04, 0.32, [0xe8e0c8, 0xc8d8e8, 0xe8c8d8, 0xc8e8c8][i]);
    // ---- 5 floating dream motes (one InstancedMesh) ----
    this.motes = new THREE.InstancedMesh(new THREE.SphereGeometry(0.16, 8, 6), mats.std({ color: 0xffe8a0, emissive: 0xffc040, emissiveIntensity: 2.2 }), 5);
    this.motes.name = 'dreamlab-motes'; r.group.add(this.motes);
    r.door('swing', CX, FY, this.Z(-HD), 0, -1, 2.2, 2.5, doorMaterial(), 0x7a6ae8);
    r.tick = (t, dt) => this.tickRoom(t, dt);
    r.finish(new THREE.Vector3(CX - HW, FY, CZ - HD), new THREE.Vector3(CX + HW, FY + H, CZ + HD),
      { x: this.X(1), y: FY, z: this.Z(-1), yaw: Math.PI }, { x: CX, z: this.Z(-HD), nx: 0, nz: -1, dist: 35 });
    this.room.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh && !this.kitMat && m.name.startsWith('interior-Dream Lab@')) this.kitMat = m.material as THREE.MeshStandardMaterial; });
    // exterior shell + sign
    const ex = new DressKit(256);
    ex.box(CX, FY + H + 0.1, CZ, W + 0.3, 0.14, D + 0.3, 0x2a2444);
    for (const s of [-1, 1]) { ex.box(this.X(s * (HW + 0.05)), FY + H + 0.17, CZ, 0.2, 0.4, D + 0.3, 0x7a6ae8); ex.box(CX, FY + H + 0.17, this.Z(s * (HD + 0.05)), W + 0.3, 0.4, 0.2, 0x7a6ae8); }
    roomShell(r, ex, 0x8a86c0, true, 2);
    ex.flush(r.ext, 'dreamlab-shell', sharedDressMaterial(), 420, true);
    const signTex = canvasTex(720, 88, (g) => {
      g.fillStyle = '#120e2e'; g.fillRect(0, 0, 720, 88);
      g.font = 'bold 44px Rajdhani, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.shadowColor = '#7a6ae8'; g.shadowBlur = 16; g.fillStyle = '#e8e4ff'; g.fillText('THE DREAM LAB', 360, 46);
    });
    this.signMat = new THREE.MeshStandardMaterial({ map: signTex, emissiveMap: signTex, emissive: 0xffffff, emissiveIntensity: 1.2, roughness: 0.4 });
    const sign = new THREE.Mesh(new THREE.PlaneGeometry(11, 1.34), this.signMat);
    sign.position.set(CX, FY + H + 0.55, this.Z(-HD) - 0.12); sign.name = 'dreamlab-sign'; sign.rotation.y = Math.PI; r.ext.add(sign);
  }

  private buildTech() {
    this.tech = new CharacterModel(MODELS.man);
    this.tech.applyLook(randomLook('worker', false, () => 0.31));
    this.tech.object.position.set(this.X(1.2), FY, this.Z(-1)); this.tech.object.rotation.y = Math.PI;
    this.tech.object.visible = false; this.room.group.add(this.tech.object);
    this.tech.whenReady.then(() => this.tech.play('idle', 0)).catch(() => {});
  }

  private drawScreen() {
    const g = this.screenCtx; g.fillStyle = '#0a0820'; g.fillRect(0, 0, 512, 256);
    const grad = g.createLinearGradient(0, 0, 0, 256); grad.addColorStop(0, '#2a1a5e'); grad.addColorStop(0.6, '#0a0820'); grad.addColorStop(1, '#141428');
    g.fillStyle = grad; g.fillRect(0, 0, 512, 256);
    for (const t of this.towers) { const x = (t.x + 320) / 640 * 512; g.fillStyle = '#1c2450'; g.fillRect(x, 256 - t.h * 0.9, Math.max(4, t.w * 0.8), t.h * 0.9); }
    g.fillStyle = '#ffe8a0'; for (let i = 0; i < 40; i++) g.fillRect((i * 97) % 512, (i * 61) % 170 + 20, 3, 3);
    g.fillStyle = '#b8aaff'; g.font = 'bold 28px Rajdhani, sans-serif'; g.textAlign = 'center'; g.fillText('DREAM SCOPE', 256, 34);
    this.screenTex.needsUpdate = true;
  }

  private tickRoom(t: number, dt: number) {
    const open = this.open();
    this.tech.object.visible = open;
    if (open) { this.tech.update(dt); this.tech.object.rotation.y = Math.PI + Math.sin(t * 0.4) * 0.12; }
    // sleepers float in their pods, lounge sitters sway gently
    for (let i = 0; i < 5; i++) {
      const [u, v] = PODS[[0, 1, 3, 4, 5][i]];
      this.dummy.position.set(this.X(u), FY + 0.55 + Math.sin(t * 0.9 + i * 1.7) * 0.09, this.Z(v));
      this.dummy.rotation.set(0, Math.sin(t * 0.3 + i) * 0.2, Math.sin(t * 0.7 + i * 2) * 0.08); this.dummy.scale.setScalar(1);
      this.dummy.updateMatrix(); this.sleepers.setMatrixAt(i, this.dummy.matrix);
    }
    this.sleepers.instanceMatrix.needsUpdate = true;
    const seats: [number, number][] = [[7.6, -4.2], [8.8, 4.2]];
    seats.forEach(([u, v], i) => {
      this.dummy.position.set(this.X(u), FY + 0.45, this.Z(v)); this.dummy.rotation.set(0, -Math.PI / 2 + Math.sin(t * 0.5 + i) * 0.06, 0);
      this.dummy.scale.setScalar(1); this.dummy.updateMatrix(); this.lounge.setMatrixAt(i, this.dummy.matrix);
    });
    this.lounge.instanceMatrix.needsUpdate = true;
    for (let i = 0; i < 5; i++) {
      this.dummy.position.set(this.X(-4 + i * 2), FY + 2.2 + Math.sin(t * 1.3 + i * 1.3) * 0.15, this.Z(-3.4 + (i % 2) * 0.6));
      this.dummy.rotation.set(0, t * 0.8 + i, 0); this.dummy.scale.setScalar(i === this.moteIdx && this.dreaming ? 1.5 : 1);
      this.dummy.updateMatrix(); this.motes.setMatrixAt(i, this.dummy.matrix);
    }
    this.motes.instanceMatrix.needsUpdate = true;
  }

  private drawDream() {
    const g = this.dreamCtx, cw = 640, ch = 360;
    const grad = g.createLinearGradient(0, 0, 0, ch); grad.addColorStop(0, '#1a1048'); grad.addColorStop(0.65, '#0a0820'); grad.addColorStop(1, '#141428');
    g.fillStyle = grad; g.fillRect(0, 0, cw, ch);
    g.fillStyle = '#ffffff'; for (let i = 0; i < 60; i++) g.fillRect((i * 113) % cw, (i * 47) % 180, 2, 2);
    for (const t of this.towers) { const x = (t.x + 320) / 640 * cw; g.fillStyle = '#1c2450'; g.fillRect(x, ch - t.h * 0.85, Math.max(6, t.w * 0.8), t.h * 0.85); g.fillStyle = 'rgba(255,232,160,.8)'; for (let wy = 0; wy < 4; wy++) if ((wy * 7 + t.x) % 3 === 0) g.fillRect(x + 4, ch - t.h * 0.85 + 8 + wy * 22, 4, 5); }
    const px = (this.dx + 320) / 640 * cw, py = ch - this.dy / 300 * ch;
    if (this.moteIdx < MOTE_SPOTS.length) {
      const [mx, my] = MOTE_SPOTS[this.moteIdx];
      const sx = (mx + 320) / 640 * cw, sy = ch - my / 300 * ch;
      g.save(); g.translate(sx, sy); g.rotate(this.game.time * 2); g.strokeStyle = '#ffc040'; g.lineWidth = 3; g.beginPath(); g.arc(0, 0, 16 + Math.sin(this.game.time * 5) * 3, 0, Math.PI * 2); g.stroke(); g.restore();
      g.fillStyle = '#ffe8a0'; g.beginPath(); g.arc(sx, sy, 9, 0, Math.PI * 2); g.fill();
    }
    g.fillStyle = '#39d0ff'; g.beginPath(); g.arc(px, py, 11, 0, Math.PI * 2); g.fill();
    g.strokeStyle = '#ffffff'; g.lineWidth = 2; g.beginPath(); g.arc(px, py, 15, 0, Math.PI * 2); g.stroke();
    g.fillStyle = '#e8e4ff'; g.font = 'bold 22px Rajdhani, sans-serif'; g.textAlign = 'left';
    g.fillText(`MOTE ${Math.min(this.moteIdx + 1, 5)}/5  -  ${Math.ceil(this.dreamLeft)} s  -  WASD to fly`, 16, 32);
    g.textAlign = 'right'; g.fillText('E = wake early (forfeit)', cw - 16, 32);
  }

  private startDream() {
    if (this.game.player.cash < POD_PRICE) { this.game.bus.emit('toast', { big: 'DREAM LAB', small: `A dream is ${POD_PRICE} dollars` }); return; }
    this.game.bus.emit('cash', { amount: -POD_PRICE, reason: 'dream lab pod' });
    this.dreaming = true; this.dreamLeft = DREAM_TIME; this.moteIdx = 0; this.dx = -260; this.dy = 150; this.drawAcc = 0;
    this.dream.style.display = 'flex'; this.pTitle.textContent = 'DREAMING'; this.panel.style.display = 'block';
    this.game.bus.emit('toast', { big: 'DREAMING', small: 'Fly the skyline - collect 5 motes in order' });
  }
  private endDream(paid: boolean, why: string) {
    this.dreaming = false; this.dream.style.display = 'none'; this.panel.style.display = 'none'; this.hint.style.opacity = '0';
    if (paid) {
      const amount = Math.min(350, 160 + 30 * this.moteIdx + Math.round(this.dreamLeft / DREAM_TIME * 40));
      this.game.bus.emit('cash', { amount, reason: 'dream lab motes' });
      this.game.bus.emit('toast', { big: 'DREAM COMPLETE', small: `5 motes collected: +${amount} dollars` });
    } else this.game.bus.emit('toast', { big: 'WOKE UP', small: why });
  }

  private startQuiz() {
    this.quizOn = true; this.quizStep = 0; this.quizSel = 0; this.quizGood = 0; this.quizHold = 0;
    this.pTitle.textContent = 'DREAM SYMBOLS'; this.panel.style.display = 'block';
  }
  private endQuiz() {
    this.quizOn = false; this.panel.style.display = 'none';
    if (this.quizGood >= 2) { this.game.bus.emit('cash', { amount: 50, reason: 'dream symbol quiz' }); this.game.bus.emit('toast', { big: 'QUIZ WON', small: `${this.quizGood}/3 correct: +50 dollars` }); }
    else this.game.bus.emit('toast', { big: 'QUIZ OVER', small: `${this.quizGood}/3 correct - 2 needed for the prize` });
  }

  update(dt: number) {
    const p = turned(this.game.player.position, CX, CZ);
    this.visible = this.room.group.visible;
    if (Math.hypot(p.x - CX, p.z - CZ) < 150) this.game.frameBlips.push({ x: CX, z: CZ, color: '#7a6ae8' });
    this.signMat.emissiveIntensity = 1.1 + this.game.gfx.night * 0.4;
    const dim = !this.open();
    if (dim !== this.dimmed) { this.dimmed = dim; if (this.kitMat) this.kitMat.color.setScalar(dim ? 0.32 : 1); }
    if (this.dreaming) {
      this.dreamLeft -= dt;
      if (this.dreamLeft <= 0) { this.endDream(false, 'The dream faded before all 5 motes'); return; }
      const sp = 190;
      if (this.game.input.down('KeyW')) this.dy = Math.min(290, this.dy + sp * dt);
      if (this.game.input.down('KeyS')) this.dy = Math.max(30, this.dy - sp * dt);
      if (this.game.input.down('KeyA')) this.dx = Math.max(-310, this.dx - sp * dt);
      if (this.game.input.down('KeyD')) this.dx = Math.min(310, this.dx + sp * dt);
      if (this.moteIdx < MOTE_SPOTS.length) {
        const [mx, my] = MOTE_SPOTS[this.moteIdx];
        if (Math.hypot(this.dx - mx, this.dy - my) < 34) {
          this.moteIdx++;
          if (this.moteIdx >= MOTE_SPOTS.length) { this.endDream(true, ''); return; }
          this.game.bus.emit('toast', { big: `MOTE ${this.moteIdx}/5`, small: 'On to the next one' });
        }
      }
      this.drawAcc += dt; if (this.drawAcc > 0.08) { this.drawAcc = 0; this.drawDream(); }
      const label = `DREAMING - mote ${Math.min(this.moteIdx + 1, 5)}/5 - ${Math.ceil(this.dreamLeft)} s - WASD fly, E wake early`;
      if (label !== this.lastBody) { this.pBody.textContent = label; this.lastBody = label; }
      this.pFill.style.width = `${(this.dreamLeft / DREAM_TIME * 100).toFixed(0)}%`;
      if (this.game.input.pressed('KeyE')) this.endDream(false, 'You woke early - no pay');
      return;
    }
    if (this.quizOn) {
      const q = QUIZ[this.quizStep];
      if (this.game.input.pressed('KeyA')) this.quizSel = (this.quizSel + 2) % 3;
      if (this.game.input.pressed('KeyD')) this.quizSel = (this.quizSel + 1) % 3;
      if (this.game.input.down('KeyE')) {
        this.quizHold += dt;
        if (this.quizHold >= 1) {
          if (this.quizSel === q.ans) this.quizGood++;
          this.quizStep++; this.quizSel = 0; this.quizHold = 0;
          if (this.quizStep >= QUIZ.length) this.endQuiz();
        }
      } else this.quizHold = 0;
      const q2 = QUIZ[Math.min(this.quizStep, QUIZ.length - 1)];
      const label = this.quizStep < QUIZ.length ? `${q2.q}  [A/D] ${q2.opts.map((o, i) => i === this.quizSel ? `> ${o} <` : o).join('  ')}  hold E ${Math.min(100, Math.round(this.quizHold * 100))}%  (${this.quizStep + 1}/3)` : '';
      if (label !== this.lastBody) { this.pBody.textContent = label; this.lastBody = label; }
      this.pFill.style.width = `${(this.quizHold * 100).toFixed(0)}%`;
      return;
    }
    if (Math.hypot(p.x - CX, p.z - CZ) > 600 || this.game.player.vehicle) { this.hint.style.opacity = '0'; return; }
    if (!this.open()) {
      this.hint.textContent = 'THE DREAM LAB - CLOSED (10:00-23:00)';
      this.hint.style.opacity = Math.hypot(p.x - CX, p.z - CZ) < 60 ? '1' : '0'; return;
    }
    const nearPod = this.dist(this.podPos.x, this.podPos.z) < 2.6;
    const nearMask = this.dist(this.maskPos.x + 0.6, this.maskPos.z) < 2.4;
    const nearBoard = this.dist(this.boardPos.x, this.boardPos.z - 1.2) < 2.8;
    this.hint.textContent = nearPod ? `E - Dream in a pod (${POD_PRICE} dollars, 5 motes)` : nearMask ? `E - Sleep mask (${MASK_PRICE} dollars, +10 HP, lucid)` : nearBoard ? 'E - Dream-symbol quiz (2 correct = 50 dollars)' : '';
    this.hint.style.opacity = this.hint.textContent ? '1' : '0';
    if (!this.game.input.pressed('KeyE')) return;
    if (nearPod) this.startDream();
    else if (nearMask) {
      if (this.game.time < this.maskReadyAt) this.game.bus.emit('toast', { big: 'MASK RACK', small: 'One mask every 30 seconds' });
      else if (this.game.player.cash < MASK_PRICE) this.game.bus.emit('toast', { big: 'MASK RACK', small: `A sleep mask is ${MASK_PRICE} dollars` });
      else {
        this.game.bus.emit('cash', { amount: -MASK_PRICE, reason: 'sleep mask' });
        this.heal(10); this.lucidUntil = this.game.time + 300; this.maskReadyAt = this.game.time + 30;
        this.game.bus.emit('toast', { big: 'SLEEP MASK', small: '+10 HP - lucid dreams for 5 minutes' });
      }
    } else if (nearBoard) this.startQuiz();
  }
}

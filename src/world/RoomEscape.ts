/**
 * S81 — The Escape Room Co.: a 22 x 13 m walk-in escape centre at block centre (123, 287) on
 * Sunset Shore, north door at (123, 279) facing -z. Built on the Room / INTERIORS pattern (id
 * 'escape'), so InteriorLife opens the door and portal-culls the room. Three themed chambers
 * (sunken ship, tide vault, haunted lighthouse) joined by locked-door gaps, clue boards, a
 * padlock wall, a timer display and a prize cabinet; 1 host and 4 waiting guests.
 * DO: E at the host desk for a 15 dollar, 5-minute escape through 5 puzzles in order (timing
 * bar, colour sequence, weight guess, 4-digit code from the clue boards, final padlock), then
 * pay 200-500 dollars by time left; E at the prize cabinet for a 5 dollar souvenir (+10 HP).
 * Open 10:00-23:00. Padlocks are one InstancedMesh. debug() for the on-air test.
 */
import * as THREE from 'three';
import type { Game, System } from '../core/Game';
import { Room, doorMaterial, pane, glowPanel } from './Interiors';
import { DressKit, sharedDressMaterial } from './DressKit';
import { roomShell } from './RoomShell';
import { canvasTex } from './Materials';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';

const CX = 123, CZ = 287;
const W = 22, D = 13, FY = 0.18, H = 3.6;
const HW = W / 2, HD = D / 2;
const WOOD = 0x8a6238, WOOD_D = 0x5e4426, BRASS = 0xd8a83a, TEAL = 0x1e6a72, INK = 0x18222e, CREAM = 0xf2e6c8;
const COLOURS = ['RED', 'BLUE', 'GREEN', 'GOLD'];
const COL_HEX = ['#e84a4a', '#4a8ae8', '#4ae87a', '#f2c83a'];
const CODE = [4, 8, 2, 7]; // clue boards: ship bell, tide vault, lighthouse lamp, padlock
const STATIONS = [
  { x: CX - 7.5, z: CZ, name: 'SHIP WHEEL' },
  { x: CX, z: CZ, name: 'VAULT CONSOLE' },
  { x: CX, z: CZ + 4, name: 'CRATE SCALE' },
  { x: CX + 7, z: CZ - 4.5, name: 'CLUE BOARD' },
  { x: CX + 8.5, z: CZ + 4.5, name: 'PADLOCK WALL' },
];

interface Person { model: CharacterModel; phase: number; }

export class RoomEscape implements System {
  private room!: Room;
  private hint: HTMLDivElement;
  private panel: HTMLDivElement;
  private pTitle: HTMLDivElement;
  private pBody: HTMLDivElement;
  private pBar: HTMLDivElement;
  private pFill: HTMLDivElement;
  private signMat!: THREE.MeshStandardMaterial;
  private timerTex!: THREE.CanvasTexture;
  private timerCtx!: CanvasRenderingContext2D;
  private timerLeft = -1;
  private people: Person[] = [];
  private padlocks!: THREE.InstancedMesh;
  private hostPos = { x: CX - 8, z: CZ - 4.4 };
  private prizePos = { x: CX - 8.5, z: CZ + 5.4 };
  private escaping = false;
  private puzzle = 0;
  private left = 0;
  private seq: number[] = [];
  private seqStep = 0;
  private seqPick = 0;
  private weightTarget = 10;
  private weightGuess = 5;
  private holdT = 0;
  private digits: number[] = [];
  private digitIdx = 0;
  private codeTries = 0;
  private visible = false;
  private prizeCdUntil = 0;
  private cooldownUntil = 0;
  private lastBody = '';
  private lastTimer = -1;
  private doorRing: InstHandle | null = null;
  private dummy = new THREE.Object3D();

  constructor(private game: Game) {
    (game as any).escape = this;
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffe8a8;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;text-align:center';
    game.hud.region('bc').appendChild(this.hint);
    this.panel = document.createElement('div');
    this.panel.style.cssText = 'position:fixed;left:50%;top:50%;transform:translate(-50%,-50%);width:460px;max-height:82vh;overflow:auto;background:rgba(10,18,28,.97);border:1px solid #d8a83a;border-radius:10px;padding:16px 18px;color:#fff3d0;font-family:Rajdhani,sans-serif;z-index:40;display:none;box-shadow:0 0 34px rgba(216,168,58,.35)';
    this.pTitle = document.createElement('div');
    this.pTitle.style.cssText = 'font-size:24px;font-weight:800;letter-spacing:2px;text-align:center;margin-bottom:6px;color:#ffd76a';
    this.pBody = document.createElement('div');
    this.pBody.style.cssText = 'font-size:18px;line-height:1.55;text-align:center;min-height:56px;white-space:pre-line';
    this.pBar = document.createElement('div');
    this.pBar.style.cssText = 'position:relative;height:16px;margin-top:12px;background:#101820;border:1px solid #d8a83a;border-radius:8px;overflow:hidden;display:none';
    this.pFill = document.createElement('div');
    this.pFill.style.cssText = 'height:100%;width:0%;background:#e84a4a';
    this.pBar.appendChild(this.pFill);
    this.panel.append(this.pTitle, this.pBody, this.pBar);
    (document.getElementById('ui') ?? document.body).appendChild(this.panel);
    this.build();
    this.buildPeople();
  }

  debug() {
    return { active: this.open(), visible: this.visible, guests: this.people.length, escaping: this.escaping, puzzle: this.puzzle, tod: +this.game.gfx.timeOfDay.toFixed(2) };
  }

  private X(u: number) { return CX + u; }
  private Z(v: number) { return CZ + v; }
  private open() { const h = this.game.gfx.timeOfDay; return h >= 10 && h < 23; }
  private dist(x: number, z: number) { const p = this.game.player.position; return Math.hypot(p.x - x, p.z - z); }
  private setBody(s: string) { if (s !== this.lastBody) { this.pBody.textContent = s; this.lastBody = s; } }

  private drawTimer(text: string, colour: string) {
    const g = this.timerCtx;
    g.fillStyle = '#0a0e14'; g.fillRect(0, 0, 512, 128);
    g.strokeStyle = '#d8a83a'; g.lineWidth = 5; g.strokeRect(6, 6, 500, 116);
    g.font = 'bold 52px monospace'; g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillStyle = colour; g.fillText(text, 256, 68);
    this.timerTex.needsUpdate = true;
  }

  private build() {
    const root = new THREE.Group(); root.name = 'escape-root'; this.game.gfx.scene.add(root);
    const r = new Room('Escape', this.game.world, root, 0xffd9a0);
    this.room = r;
    const k = r.kit;
    // chamber floors: ship (teak), vault (dark stone), lighthouse (pale)
    k.box(this.X(-7.33), FY, CZ, 14.6, 0.02, D, 0x6a4a2a, 0, 0, 4);
    k.box(this.X(3.67), FY, CZ, 7.3, 0.02, D, 0x3a4450, 0, 0, 4);
    k.box(this.X(7.33), FY, CZ, 7.3, 0.02, D, 0xc8b890, 0, 0, 4);
    // north wall with door gap at u=0 (outward -z)
    for (const s of [-1, 1]) {
      k.box(this.X(s * 6.1), FY, this.Z(-HD), 10.8, H, 0.15, 0x24303e);
      r.solid(this.X(s * 6.1), FY, this.Z(-HD), 5.4, H / 2, 0.08);
      r.window(this.X(s * 6.1), FY + 1.8, this.Z(-HD), 0, -1, 3.2);
      pane(r.ext, this.X(s * 6.1), FY + 1.0, this.Z(-HD), 5.4, 1.6, 0.03, 'escape-glass');
      r.impostor(glowPanel(this.X(s * 6.1), FY + 1.0, this.Z(-HD - 0.25), 5.4, 1.6, 0.02, 0xffd9a0, 'escape-impostor'));
    }
    k.box(CX, FY + 2.6, this.Z(-HD), 2.2, H - 2.6, 0.15, 0x24303e);
    r.solid(CX, FY + 2.6, this.Z(-HD), 1.1, (H - 2.6) / 2, 0.08);
    // south + side walls
    k.box(CX, FY, this.Z(HD), W, H, 0.15, 0x2c3a4a);
    r.solid(CX, FY, this.Z(HD), HW, H / 2, 0.08);
    for (const s of [-1, 1]) { k.box(this.X(s * HW), FY, CZ, 0.15, H, D, 0x2c3a4a); r.solid(this.X(s * HW), FY, CZ, 0.08, H / 2, HD); }
    r.ceiling(CX - HW, CZ - HD, CX + HW, CZ + HD, FY + H, 0xd8d2c4, true);
    for (const u of [-8, 0, 8]) for (const v of [-4, 4]) r.panel(this.X(u), FY + H, this.Z(v), 1.4, 0.7, 4.2);
    // chamber dividers with a 2.2 m locked-door gap each
    for (const [du, gapV] of [[-3.67, -2.5], [3.67, 2.5]] as [number, number][]) {
      const x = this.X(du), gv = gapV;
      for (const s of [-1, 1]) {
        const z0 = gv + s * 1.1, z1 = s > 0 ? HD : -HD;
        k.box(x, FY, this.Z((z0 + z1) / 2), 0.15, H, Math.abs(z1 - z0) - 0.01, 0x3c4a5c);
        r.solid(x, FY, this.Z((z0 + z1) / 2), 0.08, H / 2, Math.abs(z1 - z0) / 2);
      }
      k.box(x, FY + 2.6, this.Z(gv), 0.15, H - 2.6, 2.2, 0x3c4a5c); // lintel over the gap
      r.solid(x, FY + 2.6, this.Z(gv), 0.08, (H - 2.6) / 2, 1.1);
      k.box(x, FY + 1.15, this.Z(gv), 0.1, 0.12, 2.2, 0xd8a83a, 0, 1.4); // warning strip
    }
    // ---- sunken ship: wheel, mast, crates, anchor ----
    k.prism(this.X(-7.5), FY + 1.0, CZ, 0.55, 0.12, WOOD_D, 12);
    k.box(this.X(-7.5), FY + 0.5, CZ, 0.12, 1.0, 0.12, WOOD_D);
    k.box(this.X(-9.5), FY + 2.4, CZ - 3.5, 0.14, 4.8, 0.14, 0x4a3420);
    k.prism(this.X(-9.5), FY + 4.9, CZ - 3.5, 0.7, 0.3, 0xf2e6c8, 8, 0.3);
    k.box(this.X(-4), FY, CZ + 3.4, 1.6, 1.0, 1.6, WOOD, 0.4);
    k.lump(this.X(-4), FY + 1.1, CZ + 3.4, 0.5, 0.4, 0.5, 0x8a6a3a, 0, 0.2);
    k.box(this.X(-10.2), FY + 0.5, CZ + 3.4, 0.8, 1.0, 0.8, TEAL);
    // ---- tide vault: big vault door, console, crates ----
    k.box(this.X(0), FY + 1.6, this.Z(-HD) + 0.2, 3.2, 3.2, 0.18, 0x6a7078, 0, 0.5);
    k.prism(this.X(0), FY + 1.6, this.Z(-HD) + 0.32, 0.55, 0.12, BRASS, 16, 0.8);
    k.box(CX, FY, CZ, 1.4, 0.9, 0.8, 0x24303e);
    k.box(CX, FY + 0.95, CZ, 1.5, 0.06, 0.9, 0x4ae87a, 0, 1.6);
    k.box(this.X(-2), FY, CZ + 4, 1.4, 0.9, 1.4, WOOD_D);
    k.box(this.X(2), FY, CZ + 4, 1.4, 0.9, 1.4, WOOD_D);
    // ---- haunted lighthouse: lamp tower, stairs prop, ring buoy ----
    k.prism(this.X(7), FY + 1.2, this.Z(-4.5), 0.8, 2.4, 0xb84a3a, 12);
    k.prism(this.X(7), FY + 2.9, this.Z(-4.5), 0.6, 0.5, 0xffe08a, 12, 2.2);
    k.lump(this.X(7), FY + 3.2, this.Z(-4.5), 0.35, 0.25, 0.35, 0xfff0c0, 0, 2.4);
    for (let i = 0; i < 4; i++) k.box(this.X(10.2), FY + i * 0.28, this.Z(-3.2 + i * 0.9), 0.9, 0.06, 0.6, 0x8a8070);
    k.prism(this.X(8.5), FY + 0.35, CZ + 1.5, 0.45, 0.12, 0xffffff, 10);
    // ---- host desk + timer display + prize cabinet ----
    k.box(this.hostPos.x, FY, this.hostPos.z, 3.2, 0.95, 0.9, WOOD_D);
    k.box(this.hostPos.x, FY + 0.95, this.hostPos.z, 3.4, 0.06, 1.0, BRASS, 0, 0.6);
    k.lump(this.hostPos.x + 0.8, FY + 1.1, this.hostPos.z, 0.14, 0.1, 0.14, 0xff6a4a, 0, 1.2);
    r.solid(this.hostPos.x, FY, this.hostPos.z, 1.6, 0.48, 0.45);
    const tCanvas = document.createElement('canvas'); tCanvas.width = 512; tCanvas.height = 128;
    this.timerCtx = tCanvas.getContext('2d')!;
    this.timerTex = new THREE.CanvasTexture(tCanvas);
    this.drawTimer('ESCAPE ROOM CO.', '#ffd76a');
    const timerMesh = new THREE.Mesh(new THREE.PlaneGeometry(4.6, 1.15), new THREE.MeshStandardMaterial({ map: this.timerTex, emissiveMap: this.timerTex, emissive: 0xffffff, emissiveIntensity: 0.9, roughness: 0.4 }));
    timerMesh.position.set(this.X(-8), FY + 2.35, this.Z(-HD) + 0.12); timerMesh.name = 'escape-timer';
    r.group.add(timerMesh);
    k.box(this.prizePos.x, FY, this.prizePos.z, 1.6, 1.5, 0.8, BRASS, 0, 0.5);
    k.box(this.prizePos.x, FY + 1.6, this.prizePos.z, 1.8, 0.08, 0.9, 0xffe08a, 0, 1.4);
    k.lump(this.prizePos.x, FY + 1.75, this.prizePos.z, 0.25, 0.2, 0.25, 0xff6ab8, 0, 1.2);
    r.solid(this.prizePos.x, FY, this.prizePos.z, 0.8, 0.75, 0.4);
    // clue boards (fixed codes: bell 4, vault 8, lamp 2, lock 7)
    const clues: [number, number, string][] = [
      [-7.5, -4.8, 'SHIP BELL  =  4'], [0, 4.9, 'TIDE VAULT  =  8'], [7, 4.9, 'LAMP  =  2'], [10.3, -1, 'PADLOCK  =  7'],
    ];
    for (const [u, v, txt] of clues) {
      const tex = canvasTex(512, 128, (g) => {
        g.fillStyle = '#14202e'; g.fillRect(0, 0, 512, 128);
        g.strokeStyle = '#d8a83a'; g.lineWidth = 5; g.strokeRect(6, 6, 500, 116);
        g.font = 'bold 40px monospace'; g.textAlign = 'center'; g.textBaseline = 'middle';
        g.fillStyle = '#ffe08a'; g.fillText(txt, 256, 66);
      });
      const m = new THREE.Mesh(new THREE.PlaneGeometry(2.6, 0.65), new THREE.MeshStandardMaterial({ map: tex, emissiveMap: tex, emissive: 0xffffff, emissiveIntensity: 0.55, roughness: 0.6 }));
      m.position.set(this.X(u), FY + 1.7, this.Z(v)); m.rotation.y = v < 0 ? 0 : Math.PI; m.name = `escape-clue-${u}`;
      if (Math.abs(u) > 10) m.rotation.y = -Math.PI / 2;
      r.group.add(m);
    }
    // padlock wall: one InstancedMesh, 12 brass padlocks on the east wall
    const lockGeo = new THREE.BoxGeometry(0.34, 0.42, 0.09);
    this.padlocks = new THREE.InstancedMesh(lockGeo, mats.std({ color: BRASS, metalness: 0.7, roughness: 0.35, emissive: 0x664d10, emissiveIntensity: 0.5 }), 12);
    for (let i = 0; i < 12; i++) {
      this.dummy.position.set(this.X(HW - 0.12), FY + 1.1 + (i % 3) * 0.6, this.Z(-4 + Math.floor(i / 3) * 2.6));
      this.dummy.rotation.set(0, -Math.PI / 2, 0); this.dummy.scale.setScalar(1); this.dummy.updateMatrix();
      this.padlocks.setMatrixAt(i, this.dummy.matrix);
    }
    this.padlocks.instanceMatrix.needsUpdate = true;
    this.padlocks.name = 'escape-padlocks'; this.padlocks.visible = false; // lock kit only while open / escaping (tickRoom)
    r.group.add(this.padlocks);
    r.door('swing', CX, FY, this.Z(-HD), 0, -1, 2.2, 2.5, doorMaterial(), WOOD_D);
    r.tick = (t, dt) => this.tickRoom(t, dt);
    r.finish(new THREE.Vector3(CX - HW, FY, CZ - HD), new THREE.Vector3(CX + HW, FY + H, CZ + HD),
      { x: this.hostPos.x, y: FY, z: this.hostPos.z, yaw: 0 }, { x: CX, z: this.Z(-HD), nx: 0, nz: -1, dist: 35 });
    const sk = new DressKit(256); // outside: the room itself is hidden at a distance
    sk.box(CX, FY + H, CZ, W + 0.3, 0.12, D + 0.3, 0x2c3a4a);
    roomShell(r, sk, 0x6f8a8c, false, 4);
    sk.flush(r.ext, 'escape-shell', sharedDressMaterial(), 420, true);
    // exterior sign on the north face
    const signTex = canvasTex(1024, 128, (g) => {
      g.fillStyle = '#14202e'; g.fillRect(0, 0, 1024, 128);
      g.strokeStyle = '#d8a83a'; g.lineWidth = 5; g.strokeRect(10, 10, 1004, 108);
      g.font = 'bold 52px Georgia, serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.fillStyle = '#ffd76a'; g.fillText('ESCAPE', 512, 66);
    });
    this.signMat = new THREE.MeshStandardMaterial({ map: signTex, emissiveMap: signTex, emissive: 0xffffff, emissiveIntensity: 0.9, roughness: 0.5 });
    const sign = new THREE.Mesh(new THREE.PlaneGeometry(12, 1.5), this.signMat);
    sign.position.set(CX, FY + H + 0.7, this.Z(-HD) - 0.12); sign.rotation.y = Math.PI; sign.name = 'escape-sign';
    r.ext.add(sign);
    // At rest the front is only this sign and one 2.5 m ring 2 m clear of the door;
    // guests and the padlock wall appear only while open / escaping (tickRoom).
    this.doorRing = inst.add('ring', { x: CX, y: 0.05, z: this.Z(-HD) - 2, scale: 2.5, color: 0xd8a83a, owner: r.ext });
  }

  private person(female: boolean, x: number, z: number, yaw: number, clip: 'idle' | 'walk'): Person {
    const m = new CharacterModel(female ? MODELS.woman : MODELS.man);
    m.applyLook(randomLook('casual', female, () => 0.2 + this.people.length * 0.13));
    m.object.position.set(x, FY, z);
    m.object.rotation.y = yaw;
    m.object.visible = false;
    this.room.group.add(m.object);
    m.whenReady.then(() => m.play(clip, 0)).catch(() => {});
    const p: Person = { model: m, phase: this.people.length * 1.37 };
    this.people.push(p);
    return p;
  }

  private buildPeople() {
    this.person(false, this.hostPos.x, this.hostPos.z + 0.9, Math.PI, 'idle'); // host behind the desk
    this.person(true, this.X(-1), this.Z(-4.6), 0, 'idle');
    this.person(false, this.X(2), this.Z(-4.6), Math.PI, 'idle');
    this.person(true, this.X(5), this.Z(-4.6), 0, 'idle');
    this.person(false, this.X(8), this.Z(-4.6), Math.PI, 'idle');
  }

  private tickRoom(t: number, dt: number) {
    const open = this.open();
    for (const p of this.people) {
      p.model.object.visible = open;
      if (!open) continue;
      p.model.update(dt);
      p.model.object.rotation.y += Math.sin(t * 0.6 + p.phase) * 0.002;
    }
    if (this.padlocks) { this.padlocks.rotation.y = 0; this.padlocks.visible = open || this.escaping; }
  }

  private startEscape() {
    if (this.game.time < this.cooldownUntil) {
      this.game.bus.emit('toast', { big: 'COOLING OFF', small: 'The host is resetting the chambers' });
      return;
    }
    if (this.game.player.cash < 15) {
      this.game.bus.emit('toast', { big: 'ESCAPE ROOM CO.', small: 'A 5-minute escape costs 15 dollars' });
      return;
    }
    this.game.bus.emit('cash', { amount: -15, reason: 'escape room entry' });
    this.escaping = true; this.puzzle = 0; this.left = 300; this.holdT = 0;
    this.seq = Array.from({ length: 4 }, () => Math.floor(Math.random() * 4));
    this.seqStep = 0; this.seqPick = 0;
    this.weightTarget = 6 + Math.floor(Math.random() * 13);
    this.weightGuess = 5;
    this.digits = []; this.digitIdx = 0; this.codeTries = 0;
    this.pBar.style.display = 'block';
    this.panel.style.display = 'block';
    this.game.bus.emit('toast', { big: 'ESCAPE STARTED', small: '5 puzzles, 5 minutes — work in order' });
    this.game.shake += 0.01;
  }

  private endEscape(pay: boolean) {
    this.escaping = false; this.holdT = 0;
    this.pBar.style.display = 'none';
    this.panel.style.display = 'none';
    this.lastBody = '';
    this.drawTimer('ESCAPE ROOM CO.', '#ffd76a');
    if (pay) {
      this.cooldownUntil = this.game.time + 600;
      const amount = 200 + Math.round(300 * Math.max(0, this.left) / 300);
      this.game.bus.emit('cash', { amount, reason: 'escape room solved' });
      this.game.bus.emit('toast', { big: 'ESCAPED!', small: `All 5 puzzles solved: +${amount} dollars · new puzzles in 10 minutes` });
    } else {
      this.game.bus.emit('toast', { big: 'LOCKED IN', small: 'Out of time — ask the host for another go' });
    }
  }

  private solve() {
    this.puzzle++;
    this.holdT = 0;
    if (this.puzzle >= STATIONS.length) { this.endEscape(true); return; }
    this.game.bus.emit('toast', { big: 'PUZZLE SOLVED', small: `Next: ${STATIONS[this.puzzle].name}` });
    this.game.shake += 0.008;
  }

  private updateEscape(dt: number) {
    this.left -= dt;
    if (this.left <= 0) { this.endEscape(false); return; }
    const st = STATIONS[this.puzzle];
    const near = this.dist(st.x, st.z) < 4.5;
    const t = this.game.time;
    this.pTitle.textContent = `ESCAPE ${this.puzzle + 1}/5 — ${st.name} · ${Math.ceil(this.left)} s`;
    if (Math.abs(t - this.lastTimer) > 0.25) {
      this.lastTimer = t;
      this.drawTimer(`ESCAPE  ${Math.ceil(this.left)} s`, this.left < 60 ? '#ff6a4a' : '#ffe08a');
    }
    if (!near) {
      this.setBody(`Go to the ${st.name} (chamber ${this.puzzle + 1}).\n${this.left < 60 ? 'Hurry — under a minute!' : ''}`);
      this.pFill.style.width = '0%';
      return;
    }
    if (this.puzzle === 0) {
      const m = Math.abs(((t * 1.3) % 2) - 1); // 0..1 ping-pong
      const inZone = m >= 0.45 && m <= 0.55;
      this.pFill.style.width = `${(m * 100).toFixed(0)}%`;
      this.pFill.style.background = inZone ? '#4ae87a' : '#e84a4a';
      this.setBody(`TIMING BAR — press E when the marker is in the green zone.\n(ship wheel, chamber 1)`);
      if (this.game.input.pressed('KeyE')) {
        if (inZone) this.solve();
        else { this.game.shake += 0.02; this.game.bus.emit('toast', { big: 'MISS', small: 'The wheel spins loose — try again' }); }
      }
    } else if (this.puzzle === 1) {
      this.pFill.style.width = `${((this.seqStep + 1) / this.seq.length * 100).toFixed(0)}%`;
      this.pFill.style.background = '#4a8ae8';
      this.setBody(`COLOUR SEQUENCE — repeat it:\n${this.seq.map((c) => COL_HEX[c] === '' ? '' : '●').join(' ')}\n${this.seq.map((c) => COLOURS[c]).join(' → ')}\nA/D pick · E lock · next: ${COLOURS[this.seqPick]} (${this.seqStep + 1}/4)`);
      if (this.game.input.pressed('KeyA')) this.seqPick = (this.seqPick + 3) % 4;
      if (this.game.input.pressed('KeyD')) this.seqPick = (this.seqPick + 1) % 4;
      if (this.game.input.pressed('KeyE')) {
        if (this.seqPick === this.seq[this.seqStep]) {
          this.seqStep++;
          if (this.seqStep >= this.seq.length) this.solve();
        } else {
          this.seqStep = 0;
          this.game.bus.emit('toast', { big: 'WRONG COLOUR', small: 'Start the sequence again' });
        }
      }
    } else if (this.puzzle === 2) {
      if (this.game.input.pressed('KeyA')) this.weightGuess = Math.max(1, this.weightGuess - 1);
      if (this.game.input.pressed('KeyD')) this.weightGuess = Math.min(20, this.weightGuess + 1);
      if (this.game.input.down('KeyE')) {
        this.holdT += dt;
        this.pFill.style.width = `${(this.holdT / 1.2 * 100).toFixed(0)}%`;
        this.pFill.style.background = '#f2c83a';
        this.setBody(`WEIGHT GUESS — the crate weighs 6-18 kg.\nA/D: ${this.weightGuess} kg — HOLD E to lock (${(this.holdT / 1.2 * 100).toFixed(0)}%)`);
        if (this.holdT >= 1.2) {
          this.holdT = 0;
          if (Math.abs(this.weightGuess - this.weightTarget) <= 1) this.solve();
          else this.game.bus.emit('toast', { big: 'TOO FAR OFF', small: 'The scale clunks — guess again' });
        }
      } else {
        this.holdT = Math.max(0, this.holdT - dt * 3);
        this.pFill.style.width = `${(this.holdT / 1.2 * 100).toFixed(0)}%`;
        this.setBody(`WEIGHT GUESS — the crate weighs 6-18 kg.\nA/D: ${this.weightGuess} kg — hold E to lock`);
      }
    } else if (this.puzzle === 3) {
      if (this.game.input.pressed('KeyA')) this.digits[this.digitIdx] = ((this.digits[this.digitIdx] ?? 0) + 9) % 10;
      if (this.game.input.pressed('KeyD')) this.digits[this.digitIdx] = ((this.digits[this.digitIdx] ?? 0) + 1) % 10;
      this.pFill.style.width = `${(this.digitIdx / 4 * 100).toFixed(0)}%`;
      this.pFill.style.background = '#b45ae8';
      const hint = this.codeTries >= 2 ? '\nClue boards: bell 4 · vault 8 · lamp 2 · lock 7' : '\nRead the clue boards in the three chambers.';
      this.setBody(`4-DIGIT CODE — A/D set digit, E locks it.\n${this.digits.map((d, i) => i === this.digitIdx ? `[${d ?? 0}]` : `${d ?? '_'} `).join(' ')}${hint}`);
      if (this.game.input.pressed('KeyE')) {
        if (this.digitIdx < 3) this.digitIdx++;
        else {
          if (this.digits.every((d, i) => d === CODE[i])) this.solve();
          else {
            this.codeTries++; this.digits = []; this.digitIdx = 0;
            this.game.bus.emit('toast', { big: 'WRONG CODE', small: this.codeTries >= 2 ? 'The clue boards list the digits' : 'The lock clicks empty' });
          }
        }
      }
    } else {
      if (this.game.input.down('KeyE')) {
        this.holdT += dt;
        this.pFill.style.width = `${(this.holdT / 2.5 * 100).toFixed(0)}%`;
        this.pFill.style.background = '#d8a83a';
        this.setBody(`FINAL PADLOCK — HOLD E to pick it (${(this.holdT / 2.5 * 100).toFixed(0)}%)`);
        if (this.holdT >= 2.5) this.solve();
      } else {
        this.holdT = Math.max(0, this.holdT - dt * 2);
        this.pFill.style.width = `${(this.holdT / 2.5 * 100).toFixed(0)}%`;
        this.setBody('FINAL PADLOCK — hold E for 2.5 s to pick it.');
      }
    }
  }

  update(dt: number) {
    const p = this.game.player.position;
    this.visible = this.room.group.visible;
    this.signMat.emissiveIntensity = 0.9 + this.game.gfx.night * 0.4;
    if (Math.hypot(p.x - CX, p.z - CZ) < 150) this.game.frameBlips.push({ x: CX, z: CZ, color: '#d8a83a' });
    if (this.escaping) {
      if (Math.hypot(p.x - CX, p.z - CZ) > 600 || this.game.player.vehicle) { this.endEscape(false); return; }
      this.updateEscape(dt);
      this.hint.style.opacity = '0';
      return;
    }
    this.hint.style.opacity = '0';
    if (Math.hypot(p.x - CX, p.z - CZ) > 600 || this.game.player.vehicle) return;
    if (!this.open()) {
      this.hint.textContent = 'ESCAPE ROOM CO. — CLOSED (10:00-23:00)';
      this.hint.style.opacity = Math.hypot(p.x - CX, p.z - CZ) < 60 ? '1' : '0';
      return;
    }
    const nearHost = this.dist(this.hostPos.x, this.hostPos.z + 0.9) < 2.8;
    const nearPrize = this.dist(this.prizePos.x, this.prizePos.z) < 2.4;
    this.hint.textContent = nearHost ? 'E — Start an escape · 15 dollars · 5 minutes' : nearPrize ? 'E — Souvenir · 5 dollars · +10 HP' : '';
    this.hint.style.opacity = this.hint.textContent ? '1' : '0';
    if (!this.game.input.pressed('KeyE')) return;
    if (nearHost) this.startEscape();
    else if (nearPrize) {
      if (this.game.time < this.prizeCdUntil) this.game.bus.emit('toast', { big: 'SOUVENIR', small: 'One per moment, please' });
      else if (this.game.player.cash < 5) this.game.bus.emit('toast', { big: 'SOUVENIR', small: 'A souvenir is 5 dollars' });
      else {
        this.game.bus.emit('cash', { amount: -5, reason: 'escape room souvenir' });
        this.game.player.health = Math.min((this.game.player as any).maxHealth ?? 100, this.game.player.health + 10);
        this.prizeCdUntil = this.game.time + 30;
        this.game.bus.emit('toast', { big: 'SOUVENIR', small: 'A brass padlock keyring — +10 HP' });
      }
    }
  }
}

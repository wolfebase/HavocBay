/**
 * S27 — The Crown's Edge Casino: a 20 x 16 m walk-in pavilion at block centre (123, 41),
 * north door at (123, 33) facing -z. Built on the Room / INTERIORS pattern (id 'casino'),
 * so InteriorLife opens the door and portal-culls the room. Inside: 2 roulette wheels,
 * 3 blackjack tables, 8 slot machines, a chip cage and a dealer podium, 6 seated patrons
 * plus a dealer, and a swivelling security camera. Real play: press E at a station for
 * a DOM minigame — blackjack (hit / stand / double), roulette (1-36 / red-black /
 * odd-even, 37 pockets) and slots (three matching pays, 1-in-20). Stakes 10-500 dollars,
 * wins / losses via the cash bus event, 3 straight losses = 60 s cooling-off lockout,
 * session loss over 2000 dollars raises wanted by one star. Neon sign + aGlow lamps
 * at night. debug() for the on-air test.
 */
import * as THREE from 'three';
import { mats } from '../render/Mats';
import type { Game, System } from '../core/Game';
import { Room, doorMaterial, pane, glowPanel } from './Interiors';
import { DressKit, sharedDressMaterial } from './DressKit';
import { roomShell } from './RoomShell';
import { canvasTex } from './Materials';
import { CharacterModel, MODELS, randomLook, type Look } from '../entities/CharacterModel';
import { PAY } from '../systems/Bank';
import { charge } from '../core/Wallet';
import { props } from '../render/PropKit';

const COUNT_T = 90, GLOW_CYCLE = 12, GLOW_ON = 7, COUNT_NEED = 5, DARK_COST = 10;
const CAGE_X = 114, CAGE_Z = 34;

const CX = 123, CZ = 41;
const W = 20, D = 16, FY = 0.18, H = 3.8;
const REDS = new Set([1, 3, 5, 7, 9, 12, 14, 16, 18, 19, 21, 23, 25, 27, 30, 32, 34, 36]);
const SYMBOLS = ['7', 'BAR', 'CROWN', 'DIAMOND', 'HEART', 'STAR'];
const STAKES = [10, 25, 50, 100, 250, 500];
const GOLD = 0xc9a227, DARKRED = 0x5a1016, CARPET = 0x3a1420, CARPET2 = 0x2a0f18, GREEN = 0x1f6b4a, CHROME = 0xc8ccd0, BLACK = 0x141416;

interface Station { kind: 'roulette' | 'blackjack' | 'slots'; x: number; z: number; label: string; }

export class RoomCasino implements System {
  private room!: Room;
  private hint: HTMLDivElement;
  private panel: HTMLDivElement;
  private panelTitle: HTMLDivElement;
  private panelBody: HTMLDivElement;
  private panelStatus: HTMLDivElement;
  private people: CharacterModel[] = [];
  private patrons: CharacterModel[] = [];
  private patronYaws: number[] = [];
  private wheels: THREE.Mesh[] = [];
  private camPivot = new THREE.Group();
  private signMat!: THREE.MeshStandardMaterial;
  private stations: Station[] = [];
  private openStation: Station | null = null;
  private stake = 50;
  private streak = 0;
  private lockoutUntil = 0;
  private sessionNet = 0;
  private heatRaised = false;
  private spinT = 0;
  private spinResult = 0;
  private pendingRoulette: { stake: number; bet: number | string } | null = null;
  private spinWheel = -1;
  private cageMat = mats.unique({ color: 0x332211, emissive: 0xffc94d, emissiveIntensity: 0.15, roughness: 0.4, metalness: 0.2 });
  private countHud: HTMLDivElement | null = null;
  private lastCountHud = '';
  private countActive = false;
  private countLeft = 0;
  private countElapsed = 0;
  private clean = 0;
  private pendingWins: number[] = [];
  private lastGlowIntensity = -1;
  private slotT = 0;
  private slotReels = ['7', '7', '7'];
  private slotPending = 0;
  private bjPlayer: number[] = [];
  private bjDealer: number[] = [];
  private bjPhase: 'bet' | 'play' | 'done' = 'bet';
  private bjStake = 0;
  private bjDone = false;
  private visible = false;

  constructor(private game: Game) {
    (game as any).casino = this;
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffe9c4;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    this.panel = document.createElement('div');
    this.panel.style.cssText = 'position:fixed;left:50%;top:50%;transform:translate(-50%,-50%);width:430px;max-height:82vh;overflow:auto;background:rgba(16,10,14,.96);border:1px solid #c9a227;border-radius:10px;padding:16px 18px;color:#ffe9c4;font-family:Rajdhani,sans-serif;z-index:40;display:none;box-shadow:0 0 34px rgba(201,162,39,.35)';
    this.panelTitle = document.createElement('div');
    this.panelTitle.style.cssText = 'font-size:24px;font-weight:800;letter-spacing:2px;text-align:center;margin-bottom:6px;color:#ffd76a';
    this.panelBody = document.createElement('div');
    this.panelBody.style.cssText = 'font-size:17px;line-height:1.5;text-align:center;min-height:52px';
    this.panelStatus = document.createElement('div');
    this.panelStatus.style.cssText = 'font-size:14px;color:#ffb0a0;text-align:center;min-height:18px;margin-top:4px';
    const close = document.createElement('button');
    close.textContent = 'CLOSE';
    close.style.cssText = 'display:block;margin:12px auto 0;padding:7px 22px;background:#5a1016;color:#ffe9c4;border:1px solid #c9a227;border-radius:6px;font-family:Rajdhani,sans-serif;font-weight:700;cursor:pointer';
    close.addEventListener('click', () => this.closePanel());
    this.panel.append(this.panelTitle, this.panelBody, this.panelStatus, close);
    (document.getElementById('ui') ?? document.body).appendChild(this.panel);
    this.countHud = document.createElement('div');
    this.countHud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.countHud);
    this.build();
    this.buildPeople();
  }

  debug() {
    return {
      active: this.visible, visible: this.visible, x: CX, z: CZ,
      players: this.patrons.length, bankroll: this.sessionNet,
      streak: this.streak, lockout: Math.max(0, +(this.lockoutUntil - this.game.time).toFixed(1)),
      station: this.openStation?.label ?? '', stake: this.stake, tod: +this.game.gfx.timeOfDay.toFixed(2),
      countActive: this.countActive, countLeft: Math.max(0, Math.ceil(this.countLeft)), clean: this.clean,
      heldWins: this.pendingWins.length, glowing: this.cageGlow(),
    };
  }

  private X(u: number) { return CX + u; }
  private Z(v: number) { return CZ + v; }
  private locked() { return this.game.time < this.lockoutUntil; }

  private build() {
    const root = new THREE.Group(); root.name = 'casino-root'; this.game.gfx.scene.add(root);
    const r = new Room('Casino', this.game.world, root, 0xffd9a0);
    this.room = r;
    const k = r.kit;
    const HW = W / 2, HD = D / 2;
    // carpet floor: dark red / purple checker with a gold border
    for (let i = 0; i < 33; i++) for (let j = 0; j < 27; j++) {
      const edge = i < 1 || j < 1 || i >= 32 || j >= 26;
      k.box(this.X(-HW + 0.3 + i * 0.6), FY, this.Z(-HD + 0.3 + j * 0.6), 0.6, 0.02, 0.6, edge ? GOLD : (i + j) % 2 ? CARPET : CARPET2, 0, 0, 4);
    }
    // north wall: sill + header + glass middles (door gap at u=0), sides, south wall
    for (const s of [-1, 1]) {
      k.box(this.X(s * 5.75), FY, this.Z(-HD), 7.5, 1.0, 0.15, DARKRED);
      k.box(this.X(s * 5.75), FY + 2.5, this.Z(-HD), 7.5, H - 2.5, 0.15, DARKRED);
      k.box(this.X(s * 5.75), FY + 1.0, this.Z(-HD - 0.05), 7.5, 0.05, 0.05, GOLD, 0, 1.2);
      r.window(this.X(s * 5.75), FY + 1.7, this.Z(-HD), 0, -1, 3.7);
      pane(r.ext, this.X(s * 5.75), FY + 1.0, this.Z(-HD), 7.5, 1.5, 0.03, 'casino-glass');
      r.impostor(glowPanel(this.X(s * 5.75), FY + 1.0, this.Z(-HD - 0.25), 7.5, 1.5, 0.02, 0xff8a5a, 'casino-impostor'));
      k.box(this.X(s * HW), FY, CZ, 0.15, H, D, 0x2a1a22);
      r.solid(this.X(s * HW), FY, CZ, 0.08, H / 2, HD);
      r.solid(this.X(s * 5.75), FY, this.Z(-HD), 3.75, H / 2, 0.08);
      r.solid(this.X(s * 5.75), FY, this.Z(-HD), 3.75, 0.5, 0.08);
    }
    k.box(CX, FY + 2.5, this.Z(-HD), 2.2, H - 2.5, 0.15, DARKRED);
    r.solid(CX, FY + 2.5, this.Z(-HD), 1.1, (H - 2.5) / 2, 0.08);
    k.box(CX, FY, this.Z(HD), W, H, 0.15, 0x2a1a22);
    r.solid(CX, FY, this.Z(HD), HW, H / 2, 0.08);
    // neon strips + ceiling, panels and pendants (<= 16 lamps)
    for (const s of [-1, 1]) { k.box(this.X(s * 9.85), FY + 3.2, CZ, 0.03, 0.06, D - 0.4, 0xff3aa8, 0, 1.8); k.box(this.X(s * 9.85), FY + 1.0, CZ, 0.03, 0.06, D - 0.4, 0x36d8ff, 0, 1.4); }
    k.box(CX, FY + 3.2, this.Z(-HD + 0.1), W - 0.4, 0.06, 0.03, GOLD, 0, 1.4);
    r.ceiling(CX - HW, CZ - HD, CX + HW, CZ + HD, FY + H, 0x1c1418, false);
    for (const u of [-7, -2.3, 2.3, 7]) for (const v of [-4, 4]) r.panel(this.X(u), FY + H, this.Z(v), 1.4, 0.7, 4.4);
    for (const [u, v] of [[-7.5, -4.5], [-7.5, 0.5], [6.5, -1.5], [6.5, 3.5]] as [number, number][]) r.pendant(this.X(u), FY + H, this.Z(v), 0.55, 0x3a2a10, 3.2);
    // roulette tables (west): felt top, rail, live wheel
    for (let i = 0; i < 2; i++) {
      const u = -7.5, v = i ? 0.5 : -4.5;
      k.box(this.X(u), FY, this.Z(v), 2.2, 0.8, 2.2, 0x4a2a18);
      k.prism(this.X(u), FY + 0.8, this.Z(v), 1.15, 0.07, GREEN, 20);
      k.prism(this.X(u), FY + 0.82, this.Z(v), 0.55, 0.07, BLACK, 20);
      const wheel = new THREE.Mesh(new THREE.CylinderGeometry(0.52, 0.52, 0.18, 28), mats.std({ color: 0xd8d4c8, roughness: 0.3, metalness: 0.4 }));
      wheel.position.set(this.X(u), FY + 0.95, this.Z(v)); wheel.name = 'casino-wheel'; r.group.add(wheel);
      this.wheels.push(wheel);
      k.box(this.X(u + 1.15), FY + 0.9, this.Z(v), 0.03, 0.2, 1.6, CHROME);
      r.solid(this.X(u), FY, this.Z(v), 1.1, 0.4, 1.1);
      this.stations.push({ kind: 'roulette', x: this.X(u + 1.4), z: this.Z(v), label: i ? 'Roulette 2' : 'Roulette 1' });
    }
    // blackjack tables (east): green oval-ish tops, rails, cards
    for (let i = 0; i < 3; i++) {
      const u = 6.5, v = -5.5 + i * 4.2;
      k.box(this.X(u), FY, this.Z(v), 3.4, 0.78, 1.5, 0x3a2618);
      k.prism(this.X(u), FY + 0.78, this.Z(v), 1.55, 0.06, GREEN, 16);
      k.box(this.X(u), FY + 0.84, this.Z(v), 3.2, 0.02, 1.3, 0xe8e4d8);
      k.box(this.X(u - 1.2), FY + 0.86, this.Z(v - 0.3), 0.35, 0.02, 0.5, 0xffffff); k.box(this.X(u + 1.2), FY + 0.86, this.Z(v + 0.3), 0.35, 0.02, 0.5, 0xffffff);
      r.solid(this.X(u), FY, this.Z(v), 1.7, 0.39, 0.75);
      this.stations.push({ kind: 'blackjack', x: this.X(u - 1.4), z: this.Z(v), label: `Blackjack ${i + 1}` });
    }
    // slot machines (south wall): 8 cabinets, glowing fronts
    for (let i = 0; i < 8; i++) {
      const u = -8.4 + i * 2.4, v = 7.1;
      k.box(this.X(u), FY, this.Z(v), 1.5, 1.85, 0.8, BLACK);
      k.box(this.X(u), FY + 1.05, this.Z(v - 0.42), 1.15, 0.55, 0.03, i % 2 ? 0xff3aa8 : 0xffd76a, 0, 1.6);
      k.box(this.X(u), FY + 0.55, this.Z(v - 0.42), 1.15, 0.35, 0.03, 0x36d8ff, 0, 1.2);
      k.lump(this.X(u), FY + 1.88, this.Z(v), 0.35, 0.12, 0.3, GOLD, 0, 1.2);
      r.solid(this.X(u), FY, this.Z(v), 0.75, 0.93, 0.4);
      this.stations.push({ kind: 'slots', x: this.X(u), z: this.Z(v - 1.1), label: `Slots ${i + 1}` });
    }
    // chip cage (north-west corner) and dealer podium (centre)
    k.box(this.X(-9), FY, this.Z(-7), 3.4, 1.05, 1.0, GOLD);
    k.box(this.X(-9), FY + 1.05, this.Z(-7), 3.5, 0.05, 1.05, 0xe8dcc0);
    k.box(this.X(-9), FY + 1.1, this.Z(-7.45), 3.2, 0.9, 0.03, 0x9ab8c4, 0, 0.4);
    for (let i = 0; i < 5; i++) k.prism(this.X(-10.2 + i * 0.6), FY + 1.1, this.Z(-7), 0.13, 0.1, [0xc2262c, 0x1f6b4a, 0x2456a8, 0x141416, GOLD][i], 12);
    r.solid(this.X(-9), FY, this.Z(-7), 1.7, 0.53, 0.5);
    k.box(this.X(-9), FY + 1.15, this.Z(-7), 0.08, 1.0, 0.08, CHROME);
    const cageLamp = new THREE.Mesh(new THREE.BoxGeometry(0.7, 0.18, 0.7), this.cageMat);
    cageLamp.position.set(CAGE_X, FY + 2.2, CAGE_Z); cageLamp.name = 'casino-cage-light'; r.group.add(cageLamp);
    const doorLamp = new THREE.Mesh(new THREE.BoxGeometry(1.4, 0.18, 0.25), this.cageMat);
    doorLamp.position.set(CX, FY + 2.65, this.Z(-HD) - 0.18); doorLamp.name = 'casino-door-lamp'; r.ext.add(doorLamp);
    k.prism(CX, FY, this.Z(-1.5), 0.7, 1.05, 0x4a2a18, 12);
    k.prism(CX, FY + 1.05, this.Z(-1.5), 0.85, 0.06, GOLD, 12);
    r.solid(CX, FY, this.Z(-1.5), 0.7, 0.53, 0.7);
    // chip stacks: one InstancedMesh over every table and the cage
    const chips = new THREE.InstancedMesh(new THREE.CylinderGeometry(0.07, 0.07, 0.035, 12), mats.std({ roughness: 0.4 }), 36);
    const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), col = new THREE.Color();
    const chipCols = [0xc2262c, 0x1f6b4a, 0x2456a8, 0x141416, GOLD];
    let ci = 0;
    const stack = (x: number, z: number) => { for (let s = 0; s < 4 && ci < 36; s++) { m4.compose(new THREE.Vector3(x + (s % 2) * 0.12, FY + 0.9 + s * 0.036, z), q, new THREE.Vector3(1, 1, 1)); chips.setMatrixAt(ci, m4); chips.setColorAt(ci, col.setHex(chipCols[ci % 5])); ci++; } };
    stack(this.X(-6.4), this.Z(-4.5)); stack(this.X(-6.4), this.Z(0.5));
    for (const v of [-5.5, -1.3, 2.9]) { stack(this.X(5.2), this.Z(v)); stack(this.X(7.8), this.Z(v)); }
    stack(this.X(-8.2), this.Z(-6.6)); stack(this.X(-9.8), this.Z(-6.6));
    chips.count = ci; if (chips.instanceColor) chips.instanceColor.needsUpdate = true;
    chips.name = 'casino-chips'; r.group.add(chips);
    // security camera on the ceiling centre
    this.camPivot.position.set(CX, FY + H - 0.25, CZ);
    const mount = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.14, 0.3), mats.std({ color: 0x22262a, metalness: 0.6, roughness: 0.4 }));
    mount.position.z = 0.12; this.camPivot.add(mount);
    const head = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.16, 0.42), mats.std({ color: 0xd8dde2, metalness: 0.6, roughness: 0.3 }));
    head.position.z = 0.45; this.camPivot.add(head);
    const lens = new THREE.Mesh(new THREE.SphereGeometry(0.05, 8, 8), mats.std({ color: 0x111111, emissive: 0xff2233, emissiveIntensity: 2 }));
    lens.position.z = 0.68; this.camPivot.add(lens);
    r.group.add(this.camPivot);
    r.door('swing', CX, FY, this.Z(-HD), 0, -1, 2.0, 2.5, doorMaterial(), GOLD);
    r.tick = (t, dt) => {
      for (let i = 0; i < this.patrons.length; i++) { const p = this.patrons[i]; p.object.visible = true; p.update(dt); p.object.rotation.y = (this.patronYaws[i] ?? 0) + Math.sin(t * 1.3 + p.object.position.x * 2.1) * 0.15; }
      for (const d of this.people.slice(0, 1)) d.update(dt);
      this.camPivot.rotation.y = Math.sin(t * 0.4) * 0.95;
      this.camPivot.rotation.x = Math.sin(t * 0.23) * 0.18;
      if (this.spinT > 0) {
        this.spinT -= dt;
        const w = this.wheels[this.spinWheel];
        if (w) w.rotation.y += dt * (2 + this.spinT * 22);
        if (this.spinT <= 0 && this.pendingRoulette) { const pr = this.pendingRoulette; this.pendingRoulette = null; this.settleRoulette(pr); }
      }
    };
    r.finish(new THREE.Vector3(CX - HW, FY, CZ - HD), new THREE.Vector3(CX + HW, FY + H, CZ + HD), { x: CX, y: FY, z: this.Z(-1.5), yaw: 0 },
      { x: CX, z: this.Z(-HD), nx: 0, nz: -1, dist: 35 });
    // exterior: parapet, roof, awning, gold sign — flushed after finish like the shops shell
    const ex = new DressKit(256);
    ex.box(CX, FY + H, CZ, W + 0.3, 0.12, D + 0.3, 0x2a1a22);
    for (const s of [-1, 1]) { ex.box(this.X(s * (HW + 0.05)), FY + H + 0.12, CZ, 0.2, 0.45, D + 0.3, GOLD); ex.box(CX, FY + H + 0.12, this.Z(s * (HD + 0.05)), W + 0.3, 0.45, 0.2, GOLD); }
    ex.box(CX, FY + 2.9, this.Z(-HD - 0.7), W - 1, 0.06, 1.4, 0x3a1420, 0, 1.2);
    ex.box(CX, FY + H + 0.08, this.Z(-HD) - 0.32, W + 1.2, 1.35, 0.28, 0xff3aa8, 0, 1.0);
    ex.box(CX, FY + H - 0.18, this.Z(-HD) - 0.3, W + 0.6, 0.38, 0.42, 0xfff2d8, 0, 1.0);
    for (const u of [-8.5, -4, 4, 8.5]) ex.box(this.X(u), FY, this.Z(-HD) - 0.24, 0.7, H + 0.2, 0.3, 0xfff2d8);
    roomShell(r, ex, 0xa8a49a, false, 4);
    ex.flush(r.ext, 'casino-shell', sharedDressMaterial(), 420, true);
    const signTex = canvasTex(640, 80, (g) => {
      g.fillStyle = '#14080c'; g.fillRect(0, 0, 640, 80);
      g.font = 'bold 44px Rajdhani, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.shadowColor = '#ff3aa8'; g.shadowBlur = 16; g.fillStyle = '#ffe9c4'; g.fillText("THE CROWN'S EDGE", 320, 42);
    });
    this.signMat = new THREE.MeshStandardMaterial({ map: signTex, emissiveMap: signTex, emissive: 0xffffff, emissiveIntensity: 1.1, roughness: 0.4 });
    const sign = new THREE.Mesh(new THREE.PlaneGeometry(9, 1.12), this.signMat);
    sign.position.set(CX, FY + H + 0.62, this.Z(-HD) - 0.6); sign.rotation.y = Math.PI;
    sign.name = 'casino-sign'; r.ext.add(sign);
    props.add(r.ext, 'neon', { x: 115, y: 3.4, z: 32.6, rotY: Math.PI, text: 'CASINO', color: 0xff3aa8 });
    props.add(r.ext, 'lamp', { x: 117, z: 30.2 });
    props.add(r.ext, 'floodlight', { x: 130, z: 30.2, rotY: Math.PI, color: 0xfff2d8 });
    props.add(r.ext, 'desk', { x: 130.2, z: 32.2, rotY: Math.PI, text: 'CAGE', color: GOLD });
    props.add(r.ext, 'stall', { x: 114.5, z: 30.2, rotY: 0.4, text: 'CHIPS', color: 0xff3aa8 });
    props.add(r.ext, 'crates', { x: 131.5, z: 28.8, rotY: -0.3 });
  }

  private person(def: typeof MODELS.man, look: Look, x: number, y: number, z: number, yaw: number, clip: 'idle' | 'sit'): CharacterModel {
    const m = new CharacterModel(def);
    m.applyLook(look);
    m.object.position.set(x, y, z); m.object.rotation.y = yaw;
    this.room.group.add(m.object);
    m.whenReady.then(() => m.play(clip, 0)).catch(() => {});
    this.people.push(m);
    return m;
  }

  private buildPeople() {
    const dealerLook = randomLook('business', false, () => 0.41); dealerLook.jacket = 0x1a1c22; dealerLook.top = 0xf0ece0;
    this.person(MODELS.man, dealerLook, CX, FY, this.Z(-2.3), 0, 'idle');
    const seats: [number, number, number][] = [
      [this.X(-6.4), this.Z(-4.5), Math.PI / 2], [this.X(-6.4), this.Z(0.5), Math.PI / 2],
      [this.X(5.2), this.Z(-5.5), Math.PI], [this.X(5.2), this.Z(-1.3), Math.PI],
      [this.X(5.2), this.Z(2.9), Math.PI], [this.X(-3.5), this.Z(6.0), 0],
    ];
    for (let i = 0; i < seats.length; i++) {
      const m = this.person(i % 2 ? MODELS.woman : MODELS.man, randomLook('casual', i % 2 === 1, () => 0.17 + i * 0.19), seats[i][0], FY, seats[i][1], seats[i][2], 'sit');
      this.patrons.push(m); this.patronYaws.push(seats[i][2]);
    }
  }

  private btn(label: string, fn: () => void) {
    const b = document.createElement('button');
    b.textContent = label;
    b.style.cssText = 'padding:7px 12px;margin:3px;background:#2a1420;color:#ffe9c4;border:1px solid #c9a227;border-radius:6px;font-family:Rajdhani,sans-serif;font-weight:700;cursor:pointer';
    b.addEventListener('click', fn);
    this.panelBody.appendChild(b);
    return b;
  }

  private takeStake(): boolean {
    if (this.locked()) { this.panelStatus.textContent = `Cooling off — ${Math.ceil(this.lockoutUntil - this.game.time)} s`; return false; }
    if (this.game.player.cash < this.stake) { this.game.bus.emit('toast', { big: 'THE CROWN', small: `You need ${this.stake} dollars` }); return false; }
    this.game.bus.emit('cash', { amount: -this.stake, reason: 'casino stake' });
    this.sessionNet -= this.stake;
    return true;
  }

  private cageGlow() { return this.countActive && (this.countElapsed % GLOW_CYCLE) < GLOW_ON; }
  private startCount() {
    if (this.countActive) return;
    if (!charge(this.game, PAY.petty, 'cage count')) { this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars needed`); return; }
    this.countActive = true; this.countLeft = COUNT_T; this.countElapsed = 0; this.clean = 0; this.pendingWins.length = 0;
    (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/impactBell_heavy_002.ogg', { volume: 0.5, position: new THREE.Vector3(CAGE_X, 1.5, CAGE_Z) });
    this.game.hud.toast('CAGE COUNT OPEN', `90 seconds - cash 5 wins while the cage glows for ${PAY.job} dollars`);
  }
  private cashIn() {
    if (!this.countActive || !this.pendingWins.length) return;
    const amount = this.pendingWins.shift()!;
    this.game.bus.emit('cash', { amount, reason: 'cage count cash-in' });
    if (this.cageGlow()) {
      this.clean++;
      this.game.hud.toast('CLEAN CASH-IN', `+${amount} dollars - ${this.clean}/5 clean`);
      if (this.clean >= COUNT_NEED) this.bankCount();
    } else {
      this.countLeft -= DARK_COST;
      this.game.hud.toast('DARK CASH-IN', `+${amount} dollars - the cage was dark, -10 s`);
      if (this.countLeft <= 0) this.expireCount();
    }
  }
  private bankCount() {
    this.countActive = false; this.pendingWins.length = 0; this.clean = 0;
    this.game.bus.emit('cash', { amount: PAY.job, reason: 'cage count banked' });
    this.game.hud.toast('COUNT BANKED', `+${PAY.job} dollars - five clean cash-ins`);
  }
  private expireCount() {
    const held = this.pendingWins.length;
    this.countActive = false; this.pendingWins.length = 0; this.clean = 0;
    this.game.hud.toast('COUNT ENDED', held ? `${held} held win${held > 1 ? 's' : ''} forfeited - the cage goes dark` : 'Time up - the cage goes dark');
  }
  private settle(amount: number, won: boolean, label: string, stakeUsed = this.stake) {
    const held = won && amount > stakeUsed && this.countActive;
    if (won) {
      this.streak = 0;
      if (held) {
        this.pendingWins.push(amount);
        this.game.bus.emit('toast', { big: label, small: `Win held ${amount} dollars - cash at the cage while it glows` });
      } else {
        if (amount > 0) this.game.bus.emit('cash', { amount, reason: 'casino win' });
        this.game.bus.emit('toast', { big: label, small: amount > 0 ? `You won ${amount} dollars` : 'Push — stake returned' });
      }
    } else {
      this.streak++;
      this.game.bus.emit('toast', { big: 'HOUSE TAKES IT', small: `You lost ${this.stake} dollars` });
      if (this.streak >= 3) { this.lockoutUntil = this.game.time + 60; this.streak = 0; this.game.bus.emit('toast', { big: 'COOLING OFF', small: 'Three straight losses — back in 60 seconds' }); }
    }
    this.sessionNet += amount;
    if (this.sessionNet <= -2000 && !this.heatRaised) {
      this.heatRaised = true;
      this.game.bus.emit('crime', { kind: 'casino-debt', heat: 100, position: this.game.player.position.clone() });
      this.game.bus.emit('toast', { big: 'DEBTS CALLED', small: 'The house sends word. Wanted +1 star.' });
    }
    if (this.sessionNet > -1000) this.heatRaised = false;
  }

  private openPanel(st: Station) {
    this.openStation = st; this.bjDone = false;
    this.panel.style.display = 'block';
    if (st.kind === 'roulette') { this.panelTitle.textContent = 'ROULETTE'; this.showStakeRow(); this.btn('RED (1:1)', () => this.spinRoulette('red')); this.btn('BLACK (1:1)', () => this.spinRoulette('black')); this.btn('ODD (1:1)', () => this.spinRoulette('odd')); this.btn('EVEN (1:1)', () => this.spinRoulette('even')); for (let n = 1; n <= 36; n++) this.btn(String(n), () => this.spinRoulette(n)); this.panelBody.appendChild(document.createElement('br')); this.panelStatus.textContent = 'Pick a bet — stake is taken when the wheel spins'; }
    else if (st.kind === 'blackjack') { this.panelTitle.textContent = 'BLACKJACK'; this.showStakeRow(); this.btn('DEAL', () => this.dealBlackjack()); this.panelBody.appendChild(document.createElement('br')); this.panelStatus.textContent = 'Deal, then hit, stand or double. Blackjack pays 3:2'; }
    else { this.panelTitle.textContent = 'SLOTS'; this.showStakeRow(); this.btn('SPIN', () => this.spinSlots()); this.panelBody.appendChild(document.createElement('br')); this.panelStatus.textContent = 'Three matching symbols pays 12x. Three of a kind hits about 1 in 20'; }
  }

  private showStakeRow() {
    this.panelBody.innerHTML = '';
    this.panelBody.appendChild(document.createTextNode('Stake: '));
    for (const s of STAKES) { const b = this.btn(`${s}`, () => { this.stake = s; this.refreshPanel(); }); b.style.borderColor = s === this.stake ? '#ffd76a' : '#c9a227'; }
    this.panelBody.appendChild(document.createElement('br'));
    this.panelStatus.textContent = `Stake ${this.stake} dollars · session net ${this.sessionNet} dollars`;
  }

  private refreshPanel() { if (this.openStation) this.openPanel(this.openStation); }

  private closePanel() { this.panel.style.display = 'none'; this.openStation = null; this.bjPhase = 'bet'; }

  private spinRoulette(bet: number | string) {
    if (this.spinT > 0 || !this.takeStake()) return;
    this.spinResult = 1 + Math.floor(Math.random() * 36);
    this.pendingRoulette = { stake: this.stake, bet };
    this.spinWheel = this.openStation && this.openStation.label === 'Roulette 2' ? 1 : 0;
    this.spinT = 2.4;
    this.panelStatus.textContent = 'Wheel spinning...';
  }

  private settleRoulette(pr: { stake: number; bet: number | string }) {
    const n = this.spinResult, isRed = REDS.has(n);
    let won = false, payout = 0;
    if (typeof pr.bet === 'number') { won = pr.bet === n; payout = won ? pr.stake * 36 : 0; }
    else if (pr.bet === 'red') { won = isRed; payout = won ? pr.stake * 2 : 0; }
    else if (pr.bet === 'black') { won = !isRed; payout = won ? pr.stake * 2 : 0; }
    else if (pr.bet === 'odd') { won = n % 2 === 1; payout = won ? pr.stake * 2 : 0; }
    else if (pr.bet === 'even') { won = n % 2 === 0; payout = won ? pr.stake * 2 : 0; }
    this.panelBody.innerHTML = '';
    this.panelBody.appendChild(document.createTextNode(`The wheel lands on ${n} ${isRed ? 'RED' : 'BLACK'}`));
    this.panelBody.appendChild(document.createElement('br'));
    this.settle(payout, payout > 0, payout > 0 ? 'WINNER' : 'HOUSE TAKES IT', pr.stake);
    if (payout === 0) this.panelStatus.textContent = `Lost ${pr.stake} dollars on ${pr.bet}`;
    else this.panelStatus.textContent = `Paid ${payout} dollars on ${pr.bet}`;
  }

  private cardVal(cards: number[]) { let v = 0, aces = 0; for (const c of cards) { v += c; if (c === 11) aces++; } while (v > 21 && aces > 0) { v -= 10; aces--; } return v; }
  private dealBlackjack() {
    if (this.bjPhase === 'play' || !this.takeStake()) return;
    this.bjStake = this.stake;
    this.bjPlayer = [this.drawCard(), this.drawCard()]; this.bjDealer = [this.drawCard(), this.drawCard()];
    this.bjPhase = this.cardVal(this.bjPlayer) === 21 ? 'done' : 'play';
    this.bjDone = false;
    this.renderBlackjack();
    if (this.cardVal(this.bjPlayer) === 21) this.finishBlackjack(true);
  }
  private drawCard() { const r = Math.floor(Math.random() * 13) + 1; return r === 1 ? 11 : Math.min(r, 10); }
  private renderBlackjack() {
    this.panelBody.innerHTML = '';
    this.panelBody.appendChild(document.createTextNode(`You: ${this.bjPlayer.join(' ')} = ${this.cardVal(this.bjPlayer)}`));
    this.panelBody.appendChild(document.createElement('br'));
    this.panelBody.appendChild(document.createTextNode(this.bjPhase === 'play' ? `Dealer: ${this.bjDealer[0]} ?` : `Dealer: ${this.bjDealer.join(' ')} = ${this.cardVal(this.bjDealer)}`));
    this.panelBody.appendChild(document.createElement('br'));
    if (this.bjPhase === 'play') { this.btn('HIT', () => this.hitBlackjack()); this.btn('STAND', () => this.finishBlackjack(false)); this.btn('DOUBLE', () => this.doubleBlackjack()); }
    else { this.btn('DEAL AGAIN', () => { this.bjPhase = 'bet'; this.dealBlackjack(); }); }
  }
  private hitBlackjack() { this.bjPlayer.push(this.drawCard()); if (this.cardVal(this.bjPlayer) > 21) this.finishBlackjack(false); else this.renderBlackjack(); }
  private doubleBlackjack() {
    if (this.game.player.cash < this.bjStake) { this.game.bus.emit('toast', { big: 'BLACKJACK', small: 'Not enough cash to double' }); return; }
    this.game.bus.emit('cash', { amount: -this.bjStake, reason: 'blackjack double' }); this.sessionNet -= this.bjStake;
    this.bjStake *= 2; this.bjPlayer.push(this.drawCard()); this.finishBlackjack(false);
  }
  private finishBlackjack(playerBlackjack: boolean) {
    if (this.bjPhase === 'done' && this.bjDone) return;
    this.bjDone = true; this.bjPhase = 'done';
    while (this.cardVal(this.bjDealer) < 17) this.bjDealer.push(this.drawCard());
    const pv = this.cardVal(this.bjPlayer), dv = this.cardVal(this.bjDealer);
    let payout = 0, won = false;
    if (pv > 21) { payout = 0; }
    else if (playerBlackjack && pv === 21) { payout = Math.floor(this.bjStake * 2.5); won = true; }
    else if (dv > 21 || pv > dv) { payout = this.bjStake * 2; won = true; }
    else if (pv === dv) { payout = this.bjStake; won = true; }
    this.renderBlackjack();
    this.settle(payout, payout > 0, payout > this.bjStake ? 'BLACKJACK!' : payout === this.bjStake ? 'PUSH' : 'HOUSE TAKES IT', this.bjStake);
    this.panelStatus.textContent = payout === 0 ? `Lost ${this.bjStake} dollars` : `Paid ${payout} dollars`;
  }

  private spinSlots() {
    if (this.slotT > 0 || !this.takeStake()) return;
    this.slotPending = this.stake;
    this.slotT = 0.9;
    this.panelStatus.textContent = 'Spinning...';
  }

  private settleSlots() {
    const win = Math.random() < 1 / 20;
    const sym = SYMBOLS[Math.floor(Math.random() * SYMBOLS.length)];
    this.slotReels = win ? [sym, sym, sym] : [SYMBOLS[0], SYMBOLS[1], SYMBOLS[2]].sort(() => Math.random() - 0.5);
    if (!win && this.slotReels[0] === this.slotReels[1] && this.slotReels[1] === this.slotReels[2]) this.slotReels[2] = SYMBOLS[(SYMBOLS.indexOf(sym) + 1) % SYMBOLS.length];
    this.panelBody.innerHTML = '';
    this.panelBody.appendChild(document.createTextNode(`${this.slotReels[0]} | ${this.slotReels[1]} | ${this.slotReels[2]}`));
    const payout = win ? this.slotPending * 12 : 0;
    this.settle(payout, win, win ? 'JACKPOT!' : 'HOUSE TAKES IT', this.slotPending);
    this.panelStatus.textContent = win ? `Three ${sym} — paid ${payout} dollars` : 'No match';
  }

  update(dt: number) {
    const p = this.game.player.position;
    const dist = Math.hypot(p.x - CX, p.z - CZ);
    this.visible = this.room.group.visible;
    if (dist < 150) this.game.frameBlips.push({ x: CX, z: CZ, color: '#ffd76a' });
    this.signMat.emissiveIntensity = 0.4 + this.game.gfx.night * 1.2;
    if (this.slotT > 0) {
      this.slotT -= dt;
      this.slotReels = [SYMBOLS[Math.floor(Math.random() * 6)], SYMBOLS[Math.floor(Math.random() * 6)], SYMBOLS[Math.floor(Math.random() * 6)]];
      if (this.slotT <= 0) this.settleSlots();
    }
    if (this.panel.style.display === 'block' && this.locked()) this.panelStatus.textContent = `Cooling off — ${Math.ceil(this.lockoutUntil - this.game.time)} s`;
    if (this.countActive) {
      this.countLeft -= dt; this.countElapsed += dt;
      if (this.countLeft <= 0) this.expireCount();
    }
    const glow = this.cageGlow();
    const glowI = this.countActive ? (glow ? 2.2 + Math.sin(this.game.time * 6) * 0.5 : 0.08) : 0.12 + this.game.gfx.night * 0.3;
    if (Math.abs(glowI - this.lastGlowIntensity) > 0.01) { this.lastGlowIntensity = glowI; this.cageMat.emissiveIntensity = glowI; }
    if (this.countHud) {
      const s = this.countActive ? `CAGE ${this.clean}/5 · ${Math.ceil(this.countLeft)}s · ${glow ? 'GLOW - cash now' : 'dark'} · ${this.pendingWins.length} held` : '';
      if (s !== this.lastCountHud) { this.lastCountHud = s; this.countHud.textContent = s; this.countHud.style.display = s ? '' : 'none'; }
    }
    if (dist > 300) { this.hint.style.opacity = '0'; if (this.panel.style.display === 'block') this.closePanel(); return; }
    const onFoot = !this.game.player.vehicle;
    if (onFoot && (p.x - CAGE_X) ** 2 + (p.z - CAGE_Z) ** 2 < 20) {
      if (this.countActive && this.pendingWins.length) (this.game as any).interact?.offer({ id: 'casino-cage-cashin', x: CAGE_X, y: 1.2, z: CAGE_Z, r: 3.5, priority: 5, label: `Cash in ${this.pendingWins[0]} dollars - ${glow ? 'glow, clean' : 'dark, -10 s'} (${this.clean}/5)`, act: () => this.cashIn() });
      else if (!this.countActive) (this.game as any).interact?.offer({ id: 'casino-cage-count', x: CAGE_X, y: 1.2, z: CAGE_Z, r: 3.5, priority: 4, label: `Start Cage Count - ${PAY.petty} dollars, 90 s, 5 clean cash-ins pay ${PAY.job} dollars`, act: () => this.startCount() });
    }
    let near: Station | null = null, nd = 2.3;
    if (onFoot) for (const s of this.stations) { const d = Math.hypot(p.x - s.x, p.z - s.z); if (d < nd) { nd = d; near = s; } }
    this.hint.textContent = near ? `E — Play ${near.label} · stake ${this.stake} dollars` : '';
    this.hint.style.opacity = near && !this.panel ? '1' : near ? '1' : '0';
    if (!onFoot) return;
    if (this.openStation && (!near || Math.hypot(p.x - this.openStation.x, p.z - this.openStation.z) > 5)) this.closePanel();
    if (this.game.input.pressed('KeyE')) {
      if (this.panel.style.display === 'block') this.closePanel();
      else if (near) this.openPanel(near);
    }
  }
}

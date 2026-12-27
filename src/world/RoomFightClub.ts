/**
 * S71 — The Ring at Sunset Shore: 20 x 12 m walk-in fight club at block centre
 * (-123, 287), north door on z = 281 facing -z. Room / INTERIORS pattern (id 'fightclub').
 * Raised ring with ropes and corner posts, 4 instanced spectator benches, a
 * changing room, drinks table and manager desk; 1 manager, 8 spectators and
 * 1 AI opponent in the ring. DO: E at the ring apron for a 3-round bout —
 * A/D to dodge, hold E to charge a punch and release to land it; 3 hits lost
 * ends the bout, winning pays 150-350 dollars (a draw pays 50, a win while
 * wanted adds a star); E at the drinks table for an 8 dollar drink (+20 HP,
 * 60 s cooldown). Open 18:00-02:00, dark and locked by day. Procedural only.
 */
import * as THREE from 'three';
import { mats } from '../render/Mats';
import type { Game, System } from '../core/Game';
import { Room, doorMaterial, glowPanel, pane } from './Interiors';
import { DressKit, sharedDressMaterial } from './DressKit';
import { roomShell } from './RoomShell';
import { canvasTex } from './Materials';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { inst, type InstHandle } from '../render/SharedInst';

const CX = -123, CZ = 287;
const W = 20, D = 12, FY = 0.18, H = 3.6;
const HW = W / 2, HD = D / 2;
const RED = 0xc82838, GOLD = 0xd8a838, WOOD = 0x7a4a28, WOOD_D = 0x4a2c18, STEEL = 0xb8c0c8;
const CANVAS = 0xc8b898, DARK = 0x2a2228, FLOOR_A = 0x3a2e30, FLOOR_B = 0x4a3a36;
const RING_X = CX, RING_Z = CZ - 1, RING_HALF = 3, RING_Y = FY + 0.5;
const DRINKS = { x: CX + 7.4, z: CZ + 3.6 };
const APRON = { x: CX, z: RING_Z + 4.2 };

interface Person { model: CharacterModel; phase: number; kind: 'manager' | 'spectator' | 'opponent'; }

export class RoomFightClub implements System {
  private room!: Room;
  private hint: HTMLDivElement;
  private panel: HTMLDivElement;
  private pTitle: HTMLDivElement;
  private pBody: HTMLDivElement;
  private pFill: HTMLDivElement;
  private signMat!: THREE.MeshStandardMaterial;
  private kitMat: THREE.MeshStandardMaterial | null = null;
  private people: Person[] = [];
  private opponent: Person | null = null;
  private marker!: THREE.Mesh;
  private markerMat!: THREE.MeshStandardMaterial;
  private bout: {
    round: number; won: number; lost: number; drawn: number;
    pHP: number; oHP: number; hits: number; left: number;
    charge: number; charging: boolean; wasDown: boolean;
    oppT: number; telegraph: number; dodgeT: number; flash: number;
  } | null = null;
  private drinkUntil = 0;
  private visible = false;
  private dimmed = false;
  private doorRing: InstHandle | null = null;

  constructor(private game: Game) {
    (game as any).fightClub = this;
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffd8a0;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    this.panel = document.createElement('div');
    this.panel.style.cssText = 'position:fixed;left:50%;bottom:132px;transform:translateX(-50%);width:460px;background:rgba(30,8,10,.93);border:1px solid #c82838;border-radius:10px;padding:12px 16px;color:#ffe4d0;font-family:Rajdhani,sans-serif;z-index:35;display:none;box-shadow:0 0 26px rgba(200,40,56,.4)';
    this.pTitle = document.createElement('div');
    this.pTitle.style.cssText = 'font-size:22px;font-weight:800;letter-spacing:2px;color:#ff8a90;text-align:center';
    this.pBody = document.createElement('div');
    this.pBody.style.cssText = 'font-size:16px;text-align:center;margin-top:4px;min-height:22px';
    this.pFill = document.createElement('div');
    this.pFill.style.cssText = 'height:100%;width:0%;background:linear-gradient(90deg,#c82838,#ffd76a)';
    const bar = document.createElement('div');
    bar.style.cssText = 'position:relative;height:14px;margin-top:10px;background:#2a1414;border:1px solid #c82838;border-radius:7px;overflow:hidden';
    bar.append(this.pFill);
    this.panel.append(this.pTitle, this.pBody, bar);
    (document.getElementById('ui') ?? document.body).appendChild(this.panel);
    this.build();
    this.buildPeople();
  }

  debug() {
    return {
      active: !!this.bout || this.open(), visible: this.visible, x: CX, z: CZ,
      bout: this.bout ? `round ${this.bout.round} you ${Math.ceil(this.bout.pHP)} opp ${Math.ceil(this.bout.oHP)} hits ${this.bout.hits}` : '',
      spectators: this.people.filter((p) => p.kind === 'spectator').length,
      opponent: !!this.opponent, tod: +this.game.gfx.timeOfDay.toFixed(2),
    };
  }

  private X(u: number) { return CX + u; }
  private Z(v: number) { return CZ + v; }
  private open() { const h = this.game.gfx.timeOfDay; return h >= 18 || h < 2; }
  private dist(x: number, z: number) { const p = this.game.player.position; return Math.hypot(p.x - x, p.z - z); }
  private heal(n: number) { this.game.player.health = Math.min((this.game.player as any).maxHealth ?? 100, this.game.player.health + n); }

  private build() {
    const root = new THREE.Group(); root.name = 'fightclub-root'; this.game.gfx.scene.add(root);
    const r = new Room('fightclub', this.game.world, root, 0xffc8a0);
    this.room = r;
    const k = r.kit;
    // checkerboard floor
    for (let i = 0; i < 20; i++) for (let j = 0; j < 12; j++) {
      k.box(this.X(-HW + 0.5 + i), FY, this.Z(-HD + 0.5 + j), 1, 0.02, 1, (i + j) % 2 ? FLOOR_A : FLOOR_B, 0, 0, 0);
    }
    // south + side walls
    k.box(CX, FY, this.Z(HD), W, H, 0.15, 0x6a4a3a);
    r.solid(CX, FY, this.Z(HD), HW, H / 2, 0.08);
    for (const s of [-1, 1]) { k.box(this.X(s * HW), FY, CZ, 0.15, H, D, 0x6a4a3a); r.solid(this.X(s * HW), FY, CZ, 0.08, H / 2, HD); }
    // north wall with door gap (door at z = CZ - HD = 281, facing -z)
    k.box(this.X(-5.6), FY, this.Z(-HD), 6.8, H, 0.15, 0x6a4a3a);
    k.box(this.X(5.6), FY, this.Z(-HD), 6.8, H, 0.15, 0x6a4a3a);
    k.box(CX, FY + 2.6, this.Z(-HD), 3.2, H - 2.6, 0.15, 0x6a4a3a);
    r.solid(this.X(-5.6), FY, this.Z(-HD), 3.4, H / 2, 0.08);
    r.solid(this.X(5.6), FY, this.Z(-HD), 3.4, H / 2, 0.08);
    r.solid(CX, FY + 2.6, this.Z(-HD), 1.6, (H - 2.6) / 2, 0.08);
    // small windows either side of the door, glowing at night
    for (const s of [-1, 1]) {
      k.box(this.X(s * 4.6), FY, this.Z(-HD), 2.4, 1.1, 0.15, 0x6a4a3a);
      k.box(this.X(s * 4.6), FY + 2.5, this.Z(-HD), 2.4, H - 2.5, 0.15, 0x6a4a3a);
      pane(r.ext, this.X(s * 4.6), FY + 1.1, this.Z(-HD), 2.4, 1.4, 0.03, 'fightclub-glass');
      r.window(this.X(s * 4.6), FY + 1.8, this.Z(-HD), 0, -1, 1.2);
      r.impostor(glowPanel(this.X(s * 4.6), FY + 1.1, this.Z(-HD - 0.25), 2.4, 1.4, 0.02, 0xff9a5a, 'fightclub-impostor'));
    }
    r.ceiling(CX - HW, CZ - HD, CX + HW, CZ + HD, FY + H, 0x3a3036, true);
    r.panel(this.X(-5), FY + H, this.Z(-3), 1.6, 0.7, 5);
    r.panel(this.X(5), FY + H, this.Z(-3), 1.6, 0.7, 5);
    r.panel(CX, FY + H, this.Z(3.5), 2.2, 0.8, 5);
    // ---- raised ring: platform, apron skirt, corner posts, 3 rope levels ----
    k.box(RING_X, FY, RING_Z, RING_HALF * 2 + 1.2, RING_Y - FY, RING_HALF * 2 + 1.2, WOOD_D);
    k.box(RING_X, RING_Y, RING_Z, RING_HALF * 2, 0.04, RING_HALF * 2, CANVAS, 0, 0, 0.3);
    for (const [dx, dz] of [[-1, -1], [1, -1], [-1, 1], [1, 1]] as [number, number][]) {
      k.prism(RING_X + dx * RING_HALF, RING_Y, RING_Z + dz * RING_HALF, 0.07, 1.35, STEEL, 8);
      const pad = [RED, GOLD, 0x2a6ad8, 0xeeeeee][(dx + dz + 2) / 2];
      k.box(RING_X + dx * (RING_HALF + 0.14), RING_Y + 0.55, RING_Z + dz * (RING_HALF + 0.14), 0.32, 0.5, 0.32, pad, 0, 0.7);
    }
    for (const lvl of [0.55, 0.9, 1.25]) {
      for (const [dx, dz] of [[-1, -1], [1, -1], [-1, 1], [1, 1]] as [number, number][]) {
        // rope along one axis from this corner
        k.boxC(RING_X, RING_Y + lvl, RING_Z + dz * RING_HALF, RING_HALF * 2, 0.05, 0.05, RED, 0, 0, 0, 0.5);
        k.boxC(RING_X + dx * RING_HALF, RING_Y + lvl, RING_Z, 0.05, 0.05, RING_HALF * 2, RED, 0, 0, 0, 0.5);
      }
    }
    r.solid(RING_X, FY, RING_Z, RING_HALF + 0.6, 0.25, RING_HALF + 0.6);
    // centre mat + referee mark
    k.boxC(RING_X, RING_Y + 0.03, RING_Z, 1.4, 0.02, 1.4, RED, 0, 0, 0, 0.4);
    // ---- 4 spectator benches (one InstancedMesh) ----
    const dummy = new THREE.Object3D();
    const benches = new THREE.InstancedMesh(new THREE.BoxGeometry(3.4, 0.45, 0.7), mats.std({ roughness: 0.8, metalness: 0.05 }), 4);
    const benchSpots: [number, number, number][] = [
      [RING_X - 5.4, RING_Z, Math.PI / 2], [RING_X + 5.4, RING_Z, -Math.PI / 2],
      [RING_X - 2.6, RING_Z + 5.2, Math.PI], [RING_X + 2.6, RING_Z + 5.2, Math.PI],
    ];
    benchSpots.forEach(([x, z, yaw], i) => {
      dummy.position.set(x, FY + 0.45, z); dummy.rotation.set(0, yaw, 0); dummy.scale.setScalar(1); dummy.updateMatrix();
      benches.setMatrixAt(i, dummy.matrix);
      k.prism(x, FY, z, 0.05, 0.45, WOOD_D, 4);
      r.solid(x, FY, z, 1.7, 0.23, 0.36);
      r.seat(x, FY, z, yaw + Math.PI);
    });
    benches.name = 'fightclub-benches'; benches.instanceMatrix.needsUpdate = true;
    r.group.add(benches);
    // ---- changing room: north-west partition, lockers, bench ----
    k.box(this.X(-7.4), FY, this.Z(-3.2), 5.2, 2.4, 0.12, 0x8a6a4a);
    k.box(this.X(-9.4), FY, this.Z(-4.8), 0.12, 2.4, 3.2, 0x8a6a4a);
    r.solid(this.X(-7.4), FY, this.Z(-3.2), 2.6, 1.2, 0.07);
    r.solid(this.X(-9.4), FY, this.Z(-4.8), 0.07, 1.2, 1.6);
    for (let i = 0; i < 4; i++) { k.box(this.X(-8.9), FY, this.Z(-5.4 + i * 0.85), 0.5, 1.9, 0.7, i % 2 ? STEEL : 0x7a8894); }
    k.box(this.X(-7.2), FY, this.Z(-4.6), 2.4, 0.4, 0.6, WOOD);
    r.solid(this.X(-7.2), FY, this.Z(-4.6), 1.2, 0.2, 0.3);
    // ---- drinks table (east): table, bottles, glasses ----
    k.boxC(DRINKS.x, FY + 0.78, DRINKS.z, 2.6, 0.06, 1.1, WOOD, 0, 0, 0, 0.2);
    k.box(DRINKS.x - 1.1, FY, DRINKS.z, 0.08, 0.76, 0.08, WOOD_D); k.box(DRINKS.x + 1.1, FY, DRINKS.z, 0.08, 0.76, 0.08, WOOD_D);
    for (let i = 0; i < 6; i++) k.prism(DRINKS.x - 1.0 + i * 0.4, FY + 0.82, DRINKS.z - 0.2, 0.07, 0.3, [0x3a8a3a, 0xc82838, 0xd8a838, 0x8a4ad8, 0x2a6ad8, 0xeeeeee][i], 8, 0.6);
    for (let i = 0; i < 4; i++) k.lump(DRINKS.x - 0.9 + i * 0.55, FY + 0.82, DRINKS.z + 0.28, 0.09, 0.07, 0.09, 0xf4f2ee, 0, 0.8);
    r.solid(DRINKS.x, FY, DRINKS.z, 1.3, 0.39, 0.56);
    r.look(DRINKS.x, FY, DRINKS.z + 1.2, Math.PI);
    // ---- manager desk (south-west): desk, register, lamp ----
    const desk = { x: this.X(-7.6), z: this.Z(4.2) };
    k.box(desk.x, FY, desk.z, 3.0, 1.0, 0.9, WOOD);
    k.box(desk.x, FY + 1.0, desk.z, 3.1, 0.05, 1.0, GOLD, 0, 0, 0.4);
    k.box(desk.x + 1.0, FY + 1.05, desk.z, 0.5, 0.35, 0.45, STEEL);
    k.prism(desk.x - 1.1, FY + 1.05, desk.z, 0.12, 0.25, 0x2a2a2a, 8, 1.0);
    k.lump(desk.x - 1.1, FY + 1.32, desk.z, 0.12, 0.1, 0.12, 0xfff0d0, 0, 1.6);
    r.solid(desk.x, FY, desk.z, 1.5, 0.5, 0.46);
    r.lamp(desk.x, FY + 1.4, desk.z, 3.2);
    // ---- glowing apron marker ----
    this.markerMat = mats.unique({ color: 0xffd76a, emissive: 0xffb000, emissiveIntensity: 1.4, roughness: 0.3 });
    this.marker = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.5, 0.5), this.markerMat);
    this.marker.name = 'fightclub-marker'; this.marker.visible = false; r.group.add(this.marker);
    r.door('swing', CX, FY, this.Z(-HD), 0, -1, 2.4, 2.6, doorMaterial(), RED);
    r.tick = (t, dt) => this.tickRoom(t, dt);
    r.finish(new THREE.Vector3(CX - HW, FY, CZ - HD), new THREE.Vector3(CX + HW, FY + H, CZ + HD),
      { x: desk.x, y: FY, z: desk.z - 1.2, yaw: 0 }, { x: CX, z: this.Z(-HD), nx: 0, nz: -1, dist: 35 });
    this.room.group.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh && !this.kitMat && m.name.startsWith('interior-fightclub@')) this.kitMat = m.material as THREE.MeshStandardMaterial;
    });
    // shell roof + neon sign outside
    const ex = new DressKit(256);
    ex.box(CX, FY + H, CZ, W + 0.3, 0.12, D + 0.3, 0x5a3a2a);
    for (const s of [-1, 1]) { ex.box(this.X(s * (HW + 0.05)), FY + H + 0.12, CZ, 0.2, 0.45, D + 0.3, RED); ex.box(CX, FY + H + 0.12, this.Z(s * (HD + 0.05)), W + 0.3, 0.45, 0.2, RED); }
    roomShell(r, ex, 0x6a4a3a, false, 4);
    ex.flush(r.ext, 'fightclub-shell', sharedDressMaterial(), 420, true);
    const signTex = canvasTex(720, 88, (g) => {
      g.fillStyle = '#200810'; g.fillRect(0, 0, 720, 88);
      g.font = 'bold 42px Rajdhani, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.shadowColor = '#ff3040'; g.shadowBlur = 18; g.fillStyle = '#ffd8d0'; g.fillText('RING', 360, 46);
    });
    this.signMat = mats.unique({ map: signTex, emissive: 0xffffff, emissiveIntensity: 1.2, roughness: 0.4 }); this.signMat.emissiveMap = signTex;
    const sign = new THREE.Mesh(new THREE.PlaneGeometry(12, 1.47), this.signMat);
    sign.position.set(CX, FY + H + 0.6, this.Z(-HD) - 0.12); sign.name = 'fightclub-sign';
    sign.rotation.y = Math.PI; r.ext.add(sign);
    // At rest the front is only this sign and one 2.5 m ring 2 m clear of the door;
    // opponents, spectators and the apron marker appear only while open (tickRoom).
    this.doorRing = inst.add('ring', { x: CX, y: 0.05, z: this.Z(-HD) - 2, scale: 2.5, color: 0xff5040, owner: r.ext });
  }

  private person(female: boolean, x: number, y: number, z: number, yaw: number, kind: Person['kind']): CharacterModel {
    const m = new CharacterModel(female ? MODELS.woman : MODELS.man);
    m.applyLook(randomLook('casual', female, () => 0.3 + this.people.length * 0.13));
    m.object.position.set(x, y, z); m.object.rotation.y = yaw; m.object.visible = false;
    this.room.group.add(m.object);
    m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
    const p: Person = { model: m, phase: this.people.length * 1.37, kind };
    this.people.push(p);
    if (kind === 'opponent') this.opponent = p;
    return m;
  }

  private buildPeople() {
    this.person(false, this.X(-7.6), FY, this.Z(3.2), Math.PI, 'manager'); // behind the desk
    const spots: [number, number, number][] = [
      [RING_X - 5.4, RING_Z - 1.4, Math.PI / 2], [RING_X - 5.4, RING_Z + 1.2, Math.PI / 2],
      [RING_X + 5.4, RING_Z - 1.2, -Math.PI / 2], [RING_X + 5.4, RING_Z + 1.4, -Math.PI / 2],
      [RING_X - 2.6, RING_Z + 5.2, Math.PI], [RING_X + 2.6, RING_Z + 5.2, Math.PI],
      [RING_X - 4.4, CZ + 4.6, Math.PI], [RING_X + 4.4, CZ + 4.6, Math.PI],
    ];
    spots.forEach(([x, z, yaw], i) => this.person(i % 3 === 0, x, FY, z, yaw, 'spectator'));
    this.person(false, RING_X + 1.2, RING_Y, RING_Z - 0.8, Math.PI, 'opponent'); // in the ring
  }

  private tickRoom(t: number, dt: number) {
    const open = this.open();
    for (const p of this.people) {
      p.model.object.visible = open;
      if (!open) continue;
      p.model.update(dt);
      if (p.kind === 'spectator' && this.bout) {
        p.model.object.position.y = FY + Math.abs(Math.sin(t * 7 + p.phase)) * 0.14;
        p.model.object.rotation.y += Math.sin(t * 2 + p.phase) * 0.01;
      } else if (p.kind === 'opponent') {
        p.model.object.position.y = RING_Y + Math.abs(Math.sin(t * 2.4 + p.phase)) * 0.05;
        const tel = this.bout && this.bout.telegraph > 0;
        p.model.object.rotation.y = Math.PI + (tel ? Math.sin(t * 18) * 0.08 : Math.sin(t * 0.8 + p.phase) * 0.3);
        if (tel) p.model.play('punch', 0.1);
      } else {
        p.model.object.rotation.y += Math.sin(t * 0.6 + p.phase) * 0.0015;
      }
    }
    this.marker.visible = open && !this.bout;
    if (this.marker.visible) {
      this.marker.position.set(APRON.x, FY + 1.1 + Math.sin(t * 3) * 0.08, APRON.z);
      this.marker.rotation.y = t * 1.5;
      this.markerMat.emissiveIntensity = 1 + Math.sin(t * 6) * 0.5;
    }
  }

  private endRound(win: boolean, draw: boolean) {
    const b = this.bout!;
    if (win) b.won++; else if (draw) b.drawn++; else b.lost++;
    if (b.round >= 3) { this.endBout(); return; }
    b.round++;
    b.pHP = 100; b.oHP = 100 + b.round * 15; b.hits = 0; b.left = 45;
    b.charge = 0; b.charging = false; b.oppT = 1.2 + Math.random(); b.telegraph = 0; b.flash = 0;
    this.game.bus.emit('toast', { big: win ? `ROUND ${b.round - 1} YOURS` : draw ? `ROUND ${b.round - 1} DRAW` : `ROUND ${b.round - 1} LOST`, small: `Round ${b.round} of 3 - reset, guards up` });
  }

  private endBout() {
    const b = this.bout!;
    this.bout = null;
    this.panel.style.display = 'none'; this.hint.style.opacity = '0';
    if (this.opponent) this.opponent.model.play('idle', 0.2);
    if (b.won === 3) {
      const pay = 250 + Math.floor(Math.random() * 101);
      this.game.bus.emit('cash', { amount: pay, reason: 'fight club - clean sweep' });
      const hot = this.game.wanted.level > 0;
      if (hot) this.game.wanted.addHeat(100);
      this.game.bus.emit('toast', { big: 'CHAMPION!', small: `${pay} dollars - 3 rounds clean${hot ? ' - the cops saw it, +1 star' : ''}` });
    } else if (b.won > b.lost) {
      const pay = 150;
      this.game.bus.emit('cash', { amount: pay, reason: 'fight club - bout won' });
      this.game.bus.emit('toast', { big: 'BOUT WON', small: `${b.won} rounds to ${b.lost} - ${pay} dollars` });
    } else if (b.won === b.lost) {
      this.game.bus.emit('cash', { amount: 50, reason: 'fight club - draw' });
      this.game.bus.emit('toast', { big: 'DRAW', small: 'Even fight - 50 dollars for the show' });
    } else {
      this.game.bus.emit('toast', { big: 'BOUT LOST', small: 'The crowd wants a rematch - come back after 18:00' });
    }
  }

  private drink() {
    if (this.game.player.cash < 8) { this.game.bus.emit('toast', { big: 'THE RING', small: 'A drink is 8 dollars' }); return; }
    this.game.bus.emit('cash', { amount: -8, reason: 'fight club drink' });
    this.heal(20);
    this.game.bus.emit('toast', { big: 'DRINK UP', small: '8 dollars - +20 HP' });
  }

  update(dt: number) {
    const p = this.game.player.position;
    this.visible = this.room.group.visible;
    if (Math.hypot(p.x - CX, p.z - CZ) < 150) this.game.frameBlips.push({ x: CX, z: CZ, color: '#ff5040' });
    this.signMat.emissiveIntensity = 1.1 + this.game.gfx.night * 0.5;
    const dim = !this.open();
    if (dim !== this.dimmed) { this.dimmed = dim; if (this.kitMat) this.kitMat.color.setScalar(dim ? 0.35 : 1); }
    if (this.bout) { this.updateBout(dt); return; }
    if (Math.hypot(p.x - CX, p.z - CZ) > 600 || this.game.player.vehicle) { this.hint.style.opacity = '0'; return; }
    if (!this.open()) {
      this.hint.textContent = 'THE RING - CLOSED (18:00-02:00)';
      this.hint.style.opacity = Math.hypot(p.x - CX, p.z - CZ) < 60 ? '1' : '0';
      return;
    }
    const nearApron = this.dist(APRON.x, APRON.z) < 3.4;
    const nearDrinks = this.dist(DRINKS.x, DRINKS.z) < 3.2;
    if (nearApron) {
      if (this.game.input.pressed('KeyE')) {
        this.bout = { round: 1, won: 0, lost: 0, drawn: 0, pHP: 100, oHP: 100, hits: 0, left: 45, charge: 0, charging: false, wasDown: false, oppT: 1.4, telegraph: 0, dodgeT: 0, flash: 0 };
        this.game.bus.emit('toast', { big: 'BELL! ROUND 1', small: 'A/D dodge - hold E, release to punch' });
      }
      this.hint.textContent = 'E - Enter the ring (3-round bout)';
      this.hint.style.opacity = '1';
    } else if (nearDrinks) {
      if (this.game.input.pressed('KeyE')) {
        if (this.game.time < this.drinkUntil) this.game.bus.emit('toast', { big: 'DRINKS', small: 'The barman needs a breather' });
        else { this.drinkUntil = this.game.time + 60; this.drink(); }
      }
      this.hint.textContent = 'E - Drink at the table (8 dollars, +20 HP)';
      this.hint.style.opacity = '1';
    } else {
      this.hint.style.opacity = '0';
    }
  }

  private updateBout(dt: number) {
    const b = this.bout!;
    b.left -= dt;
    b.dodgeT = Math.max(0, b.dodgeT - dt);
    b.flash = Math.max(0, b.flash - dt);
    if (b.left <= 0) { this.endRound(false, true); return; }
    // dodge: A/D step sideways and brief invulnerability
    if (this.game.input.pressed('KeyA') || this.game.input.pressed('KeyD')) {
      b.dodgeT = 0.9;
    }
    // charge punch: hold E, release to land it
    const down = this.game.input.down('KeyE');
    if (down) { b.charging = true; b.charge = Math.min(1, b.charge + dt * 1.5); }
    if (b.wasDown && !down && b.charging) {
      b.charging = false;
      if (b.charge < 0.25) {
        this.game.bus.emit('toast', { big: 'WHIFF', small: 'Charge the punch first - hold E' });
      } else {
        const dmg = Math.round(18 + 30 * b.charge);
        b.oHP -= dmg;
        this.game.shake += 0.02 + b.charge * 0.03;
        if (this.opponent) this.opponent.model.play('hit', 0.08);
        this.game.bus.emit('toast', { big: 'PUNCH!', small: `-${dmg} - opponent at ${Math.max(0, Math.ceil(b.oHP))} HP` });
        if (b.oHP <= 0) { this.endRound(true, false); return; }
      }
      b.charge = 0;
    }
    b.wasDown = down;
    // opponent: telegraph then strike, dodges are safe
    if (b.telegraph > 0) {
      b.telegraph -= dt;
      if (b.telegraph <= 0) {
        if (b.dodgeT > 0) {
          this.game.bus.emit('toast', { big: 'DODGED', small: 'Clean miss - counter now' });
        } else {
          b.pHP -= 18; b.hits++;
          this.game.shake += 0.08;
          this.game.bus.emit('toast', { big: 'HIT!', small: `You took a shot - ${b.hits}/3 hits ends the bout` });
          if (b.hits >= 3 || b.pHP <= 0) { this.endRound(false, false); return; }
        }
        b.oppT = 1.5 + Math.random() * 1.1;
      }
    } else {
      b.oppT -= dt;
      if (b.oppT <= 0) b.telegraph = 0.7;
    }
    const hot = b.telegraph > 0;
    this.pTitle.textContent = `ROUND ${b.round} OF 3 - ${Math.ceil(b.left)} s${hot ? '  - INCOMING!' : ''}`;
    this.pBody.textContent = `You ${Math.max(0, Math.ceil(b.pHP))} HP - Opponent ${Math.max(0, Math.ceil(b.oHP))} HP - hits taken ${b.hits}/3 - A/D dodge, hold E to charge, release to punch`;
    this.panel.style.display = 'block';
    this.pFill.style.width = `${b.charging ? b.charge * 100 : (hot ? 85 : 12)}%`;
    this.hint.textContent = b.charging ? `CHARGING ${Math.round(b.charge * 100)}% - RELEASE E TO PUNCH` : 'Hold E to charge - A/D dodge';
    this.hint.style.opacity = '1';
  }
}

/**
 * S318 — The Deep End. A hidden 18 x 11 m basement speakeasy 6 m below block
 * centre (-82, 205), reached through a street hatch at (-82, 197) (E teleports
 * down the neon stair tunnel; E at the flooded stair rail climbs back out).
 * The Room / INTERIORS pattern (id 'deepend') portal-culls the basement.
 * Inside: backlit bar with 6 stools, DJ booth, pulsing LED dance floor,
 * coat-check desk, flooded stair rail and ceiling pipes. 1 barkeep, 1 DJ and
 * 8 dancers on 19:00-05:00 routines. DO: E at the bar for a 12 dollar
 * cocktail (+20 HP, 30 s cooldown); E on the dance floor for a 3-minute beat
 * set (alternate A/D on the beat, 8 good steps pays 100-250 dollars); E at
 * the DJ booth for a 5-minute shift (8 timing-bar hits, 3 misses ends it).
 * Locked and dark by day. Procedural kit throughout (no external assets).
 */
import * as THREE from 'three';
import type { Game, System } from '../core/Game';
import { goThrough } from './belowGround';
import { Room, doorMaterial, glowPanel } from './Interiors';
import { DressKit, sharedDressMaterial } from './DressKit';
import { dressPeople, type Crowd } from '../render/PeopleKit';
import { canvasTex, mergeGeos, tint } from './Materials';
import { mats } from '../render/Mats';

const W = 18, D = 11, H = 2.8, HW = W / 2, HD = D / 2;
const CX = -82, CZ = 205, FY = -6;
const WOOD = 0x7a4f28, WOOD_D = 0x4e3318, STEEL = 0x8a98a4, STEEL_D = 0x3d454c;
const CONC = 0x5a5d60, CONC_D = 0x43464a, BRASS = 0xc99a3f;
const NEON = 0xff3aa8, CYAN = 0x38e0ff, WARM = 0xffd9a0, GREEN = 0x3ee06a;
const COCKTAIL = 12, DANCE_TIME = 180, DANCE_HITS = 8, DJ_TIME = 300, DJ_HITS = 8, DJ_MAX_MISS = 3;

interface Person { x: number; z: number; yaw: number; phase: number; kind: number; }
const PERSON_COLS = [0xff4a5a, 0x22a8ff, 0xffd23f, 0x3ee06a, 0xff7a1a, 0xb478ff, 0xf2f0e8, 0x22d8ff, 0xff3aa8, 0x59d8ff];

export class RoomDeepEnd implements System {
  group = new THREE.Group();
  private room!: Room;
  private hint: HTMLDivElement;
  private panel: HTMLDivElement;
  private pTitle: HTMLDivElement;
  private pBody: HTMLDivElement;
  private pFill: HTMLDivElement;
  private pMark: HTMLDivElement;
  private signMat!: THREE.MeshStandardMaterial;
  private hatchMat!: THREE.MeshStandardMaterial;
  private people!: THREE.InstancedMesh;
  private folk: Crowd | null = null; // real people, see docs/COOKBOOK.md R25
  private personSpots: Person[] = [];
  private floorMat!: THREE.MeshStandardMaterial;
  private barPos = { x: CX, z: CZ - 4 };
  private djPos = { x: CX - 7, z: CZ + 3.6 };
  private dancePos = { x: CX + 1, z: CZ };
  private railPos = { x: CX + 7.6, z: CZ - 4.2 };
  private hatchPos = { x: CX, z: 196.5 };
  private cocktailUntil = 0;
  private dancing = false; private danceLeft = 0; private danceHits = 0; private danceNext = 1; private danceBeat = 0; private danceWindow = false;
  private djing = false; private djLeft = 0; private djHits = 0; private djMisses = 0;
  private djMarker = 0; private djDir = 1; private djZone = 0.5;
  private visible = false;
  private lastBody = '';
  private dummy = new THREE.Object3D();
  private col = new THREE.Color();

  constructor(private game: Game) {
    (game as any).deepend = this;
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffd9f4;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    this.panel = document.createElement('div');
    this.panel.style.cssText = 'position:fixed;left:50%;bottom:132px;transform:translateX(-50%);width:440px;background:rgba(18,6,24,.93);border:1px solid #ff3aa8;border-radius:10px;padding:12px 16px;color:#ffe8f6;font-family:Rajdhani,sans-serif;z-index:35;display:none;box-shadow:0 0 26px rgba(255,58,168,.35)';
    this.pTitle = document.createElement('div');
    this.pTitle.style.cssText = 'font-size:22px;font-weight:800;letter-spacing:2px;color:#ff8ac8;text-align:center';
    this.pBody = document.createElement('div');
    this.pBody.style.cssText = 'font-size:16px;text-align:center;margin-top:4px;min-height:22px';
    this.pFill = document.createElement('div');
    this.pFill.style.cssText = 'height:100%;width:0%;background:linear-gradient(90deg,#38e0ff,#ff3aa8)';
    this.pMark = document.createElement('div');
    this.pMark.style.cssText = 'position:absolute;top:-2px;bottom:-2px;width:32%;background:rgba(90,255,140,.35);border-left:1px solid #5aff8c;border-right:1px solid #5aff8c;pointer-events:none';
    const bar = document.createElement('div');
    bar.style.cssText = 'position:relative;height:14px;margin-top:10px;background:#2a1024;border:1px solid #ff3aa8;border-radius:7px;overflow:hidden';
    bar.append(this.pFill, this.pMark);
    this.panel.append(this.pTitle, this.pBody, bar);
    (document.getElementById('ui') ?? document.body).appendChild(this.panel);
    this.build();
  }

  debug() {
    return {
      active: this.open(), visible: this.visible, dancers: this.personSpots.length,
      djing: this.djing, dancing: this.dancing, danceHits: this.danceHits, djHits: this.djHits,
      x: CX, z: CZ, tod: +this.game.gfx.timeOfDay.toFixed(2),
    };
  }

  private open() { const h = this.game.gfx.timeOfDay; return h >= 19 || h < 5; }
  private d3(x: number, z: number) { const p = this.game.player.position; return Math.hypot(p.x - x, p.y - FY, p.z - z); }
  private dz(x: number, z: number) { const p = this.game.player.position; return Math.hypot(p.x - x, p.z - z); }

  private build() {
    const root = this.group; root.name = 'deepend-root'; this.game.gfx.scene.add(root);
    const r = new Room('DeepEnd', this.game.world, root, 0xff9ad0);
    this.room = r;
    const k = r.kit;
    const X = (u: number) => CX + u;
    const Z = (v: number) => CZ + v;
    // wet concrete floor (checker darkening) + floor collider
    for (let i = 0; i < 18; i++) for (let j = 0; j < 11; j++)
      k.box(X(-HW + 0.5 + i), FY - 0.02, Z(-HD + 0.5 + j), 1, 0.04, 1, (i + j) % 2 ? CONC : CONC_D, 0, 0, 4);
    r.solid(CX, FY - 0.04, CZ, HW, 0.04, HD);
    // puddles: dark wet patches slightly above the floor
    for (const [u, v, w, d] of [[-3, 1.5, 3.4, 1.8], [5, -1, 2.4, 1.4], [-6.5, -1, 2, 1.2]] as [number, number, number, number][])
      k.box(X(u), FY + 0.02, Z(v), w, 0.02, d, 0x2a3d4a, 0, 0, 0.4);
    // walls (low ceiling) + ceiling
    k.box(X(0), FY + H / 2, Z(-HD), W, H, 0.15, 0x3d3336);
    k.box(X(0), FY + H / 2, Z(HD), W, H, 0.15, 0x3d3336);
    k.box(X(-HW), FY + H / 2, Z(0), 0.15, H, D, 0x3d3336);
    k.box(X(HW), FY + H / 2, Z(0), 0.15, H, D, 0x3d3336);
    r.solid(X(0), FY, Z(-HD), HW, H / 2, 0.08);
    r.solid(X(0), FY, Z(HD), HW, H / 2, 0.08);
    r.solid(X(-HW), FY, Z(0), 0.08, H / 2, HD);
    r.solid(X(HW), FY, Z(0), 0.08, H / 2, HD);
    r.ceiling(X(-HW), Z(-HD), X(HW), Z(HD), FY + H, 0x2c2c30, false);
    // ceiling pipes + hanging lamps
    k.box(X(-HW + 1), FY + H - 0.15, Z(-HD + 0.5), W - 2, 0.22, 0.22, STEEL_D);
    k.box(X(-HW + 1), FY + H - 0.15, Z(HD - 0.5), W - 2, 0.22, 0.22, STEEL_D);
    for (const [u, v] of [[-5, -2], [0, -2], [5, -2], [-5, 2], [0, 2], [5, 2]] as [number, number][]) r.pendant(X(u), FY + H, Z(v), 0.8, NEON, 4.2);
    // ---- bar (north wall): counter, backlit shelf, 6 stools ----
    k.box(X(0), FY, Z(-4), 6.4, 1.05, 0.7, WOOD);
    k.box(X(0), FY + 1.05, Z(-4), 6.8, 0.06, 0.85, WOOD_D);
    for (let i = 0; i < 10; i++) k.lump(X(-2.9 + i * 0.65), FY + 1.8, Z(-5.25), 0.09, 0.3, 0.09, [GREEN, CYAN, NEON, WARM, 0xff7a1a][i % 5], 0, 1.1);
    k.box(X(0), FY + 1.75, Z(-5.25), 6.4, 0.05, 0.3, STEEL_D);
    k.box(X(0), FY + 1.35, Z(-5.41), 6.4, 0.9, 0.04, NEON, 0, 0.9);
    r.solid(X(0), FY, Z(-4), 3.2, 0.52, 0.35);
    r.lamp(X(0), FY + 2.2, Z(-4), 5);
    for (let i = 0; i < 6; i++) { k.prism(X(-2.5 + i * 1.0), FY, Z(-3.1), 0.16, 0.55, BRASS, 8); r.seat(X(-2.5 + i * 1.0), FY, Z(-3.1), Math.PI); }
    // ---- DJ booth (south-west) ----
    k.box(X(-7), FY, Z(3.6), 3.4, 0.35, 1.6, STEEL_D);
    k.box(X(-7), FY + 0.35, Z(3.6), 3.4, 0.06, 1.6, STEEL);
    for (const [u, v] of [[-7.7, 3.6], [-6.3, 3.6]] as [number, number][]) { k.box(X(u), FY + 0.41, Z(v), 0.7, 0.12, 0.5, 0x14181e, 0, 0.9); k.lump(X(u), FY + 0.5, Z(v), 0.1, 0.1, 0.1, CYAN, 0, 1.4); }
    k.box(X(-7), FY + 1.0, Z(4.5), 3.4, 0.7, 0.08, 0x14181e, 0, 0.5);
    r.solid(X(-7), FY, Z(3.6), 1.7, 0.18, 0.8);
    r.lamp(X(-7), FY + 2.2, Z(3.6), 4.2);
    // ---- LED dance floor (centre) ----
    this.floorMat = mats.unique({ color: 0x1a1030, emissive: CYAN, emissiveIntensity: 0.9, roughness: 0.4 });
    const floor = new THREE.Mesh(new THREE.BoxGeometry(6, 0.06, 5), this.floorMat);
    floor.position.set(this.dancePos.x, FY + 0.03, this.dancePos.z); floor.name = 'deepend-floor'; r.group.add(floor);
    for (let i = 0; i < 4; i++) for (let j = 0; j < 3; j++) k.box(this.dancePos.x - 2.25 + i * 1.5, FY + 0.07, this.dancePos.z - 1.7 + j * 1.7, 1.2, 0.02, 1.4, [NEON, CYAN, WARM][(i + j) % 3], 0, 0.8);
    // ---- coat-check desk (east) ----
    k.box(X(7.6), FY, Z(0.5), 1.4, 1.0, 3.2, WOOD_D);
    k.box(X(7.6), FY + 1.0, Z(0.5), 1.5, 0.05, 3.4, WOOD);
    for (let i = 0; i < 4; i++) k.lump(X(7.6), FY + 1.1, Z(-0.7 + i * 0.8), 0.16, 0.4, 0.16, [0xff4a5a, 0x22a8ff, 0xffd23f, 0x3ee06a][i], 0, 0.2);
    r.solid(X(7.6), FY, Z(0.5), 0.7, 0.5, 1.6);
    r.lamp(X(7.6), FY + 2.3, Z(0.5), 3.6);
    // ---- flooded stair rail (north-east): steps up + rail, teleport exit ----
    for (let i = 0; i < 6; i++) k.box(X(7.6), FY + 0.2 + i * 0.32, Z(-4.6 + i * 0.5), 1.2, 0.2, 0.5, STEEL_D);
    k.box(X(7.6), FY + 2.2, Z(-3.2), 0.08, 0.08, 3.4, BRASS);
    k.box(X(8.2), FY + 1.1, Z(-4.4), 0.08, 2.2, 0.08, BRASS);
    r.solid(X(7.6), FY, Z(-4.2), 0.6, 0.4, 1.4);
    // hatch door in the north wall (visual leaf; entry is the street hatch)
    r.door('swing', X(0), FY, Z(-HD), 0, -1, 1.6, 2.2, doorMaterial(), NEON);
    this.buildPeople(r);
    r.tick = (t, dt) => this.tickRoom(t, dt);
    r.finish(new THREE.Vector3(X(-HW), FY, Z(-HD)), new THREE.Vector3(X(HW), FY + H, Z(HD)),
      { x: X(0), y: FY, z: Z(-4.6), yaw: 0 }, undefined);
    this.buildHatch();
    this.buildSign(r);
  }

  private buildPeople(r: Room) {
    const spots: [number, number, number, number][] = [
      [0, -4.75, 0, 0], // barkeep behind the bar, facing the guests
      [-7, 4.15, Math.PI, 3], // DJ on the booth behind the decks, facing the floor
      [-2.5, -3.37, Math.PI, 1], [-1.5, -3.37, Math.PI, 1], [-0.5, -3.37, Math.PI, 1], // seated at the bar (feet 0.27 m before the stool)
      [6.4, 0, Math.PI / 2, 4], [6.4, 1.1, Math.PI / 2, 4], // waiting at the coat check
      [-2, -0.5, 0.6, 2], [0.5, 1, -0.6, 2], [3, -1, 1.1, 2], // dancers
    ];
    for (const [u, v, yaw, kind] of spots) this.personSpots.push({ x: CX + u, z: CZ + v, yaw, phase: this.personSpots.length * 1.37, kind });
    const body = new THREE.CylinderGeometry(0.22, 0.3, 1.35, 8);
    const head = new THREE.SphereGeometry(0.17, 10, 8); head.translate(0, 0.9, 0);
    const mesh = new THREE.InstancedMesh(mergeGeos([tint(body, 0xffffff), tint(head, 0xf0c8a0)], true), mats.std({ vertexColors: true, roughness: 0.75 }), spots.length);
    mesh.name = 'deepend-people';
    spots.forEach((_, i) => mesh.setColorAt(i, this.col.setHex(PERSON_COLS[i % PERSON_COLS.length])));
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    r.group.add(mesh);
    this.people = mesh;
    this.folk = dressPeople(mesh, 'casual', { trial: true, owner: mesh, still: () => true, act: (i) => (['work', 'sitTalk', 'dance', 'dance', 'talk'] as const)[this.personSpots[i].kind], look: () => ({ bag: null }) });
  }

  private buildHatch() {
    const ex = new DressKit(256);
    const { x, z } = this.hatchPos;
    ex.box(x, 0.18, z, 2.4, 0.18, 2.0, STEEL_D);
    ex.box(x, 0.18, z + 0.4, 1.7, 0.16, 1.4, STEEL, 0, 0.4);
    ex.box(x - 0.9, 0.18, z + 0.4, 0.1, 0.1, 0.1, NEON, 0, 1.2);
    ex.box(x + 0.9, 0.18, z + 0.4, 0.1, 0.1, 0.1, NEON, 0, 1.2);
    ex.prism(x - 1.3, 0.18, z - 0.4, 0.08, 1.4, STEEL_D, 6);
    ex.prism(x + 1.3, 0.18, z - 0.4, 0.08, 1.4, STEEL_D, 6);
    ex.flush(this.room.ext, 'deepend-hatch', sharedDressMaterial(), 420, true);
    const tex = canvasTex(512, 96, (g) => {
      g.fillStyle = '#140a18'; g.fillRect(0, 0, 512, 96);
      g.font = 'bold 38px Rajdhani, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.shadowColor = '#ff3aa8'; g.shadowBlur = 14; g.fillStyle = '#ffd9f4'; g.fillText('THE DEEP END — STAIRS DOWN', 256, 50);
    });
    this.hatchMat = new THREE.MeshStandardMaterial({ map: tex, emissiveMap: tex, emissive: 0xffffff, emissiveIntensity: 1.3, roughness: 0.4 });
    const sign = new THREE.Mesh(new THREE.PlaneGeometry(3.4, 0.64), this.hatchMat);
    sign.position.set(x, 1.9, z - 0.5); sign.name = 'deepend-hatch-sign'; this.room.ext.add(sign);
  }

  private buildSign(r: Room) {
    const tex = canvasTex(720, 88, (g) => {
      g.fillStyle = '#140a18'; g.fillRect(0, 0, 720, 88);
      g.font = 'bold 42px Rajdhani, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.shadowColor = '#ff3aa8'; g.shadowBlur = 16; g.fillStyle = '#ffd9f4'; g.fillText('THE DEEP END · BASEMENT', 360, 46);
    });
    this.signMat = new THREE.MeshStandardMaterial({ map: tex, emissiveMap: tex, emissive: 0xffffff, emissiveIntensity: 1.3, roughness: 0.4 });
    const sign = new THREE.Mesh(new THREE.PlaneGeometry(9, 1.1), this.signMat);
    sign.position.set(CX, FY + 2.1, Z0(CZ, -HD) - 0.12); sign.rotation.y = Math.PI; sign.name = 'deepend-sign'; r.group.add(sign);
    r.impostor(glowPanel(CX, FY + 1.2, Z0(CZ, -HD) - 0.3, 6, 1.6, 0.02, 0xff9ad0, 'deepend-impostor'));
  }

  private tickRoom(t: number, dt: number) {
    const open = this.open();
    this.people.visible = open;
    if (open && Math.hypot(this.game.player.position.x - CX, this.game.player.position.z - CZ) < 600) {
      for (let i = 0; i < this.personSpots.length; i++) {
        const g = this.personSpots[i];
        this.dummy.position.set(g.x, FY + (g.kind === 2 ? Math.abs(Math.sin(t * 3.4 + g.phase)) * 0.14 : g.kind === 3 ? 0.41 : 0), g.z);
        this.dummy.rotation.set(0, g.yaw + (g.kind === 2 ? Math.sin(t * 2 + g.phase) * 0.4 : Math.sin(t * 0.6 + g.phase) * 0.1), 0);
        this.dummy.scale.setScalar(1);
        this.dummy.updateMatrix();
        this.people.setMatrixAt(i, this.dummy.matrix);
      }
      this.people.instanceMatrix.needsUpdate = true;
    }
    this.floorMat.emissive.setHex(Math.sin(t * 4) > 0 ? CYAN : NEON);
    this.floorMat.emissiveIntensity = 0.7 + 0.45 * Math.abs(Math.sin(t * 4));
    void dt;
  }

  private endDance(pay: boolean) {
    this.dancing = false; this.panel.style.display = 'none';
    if (pay && this.danceHits >= DANCE_HITS) {
      const amount = 100 + Math.min(150, Math.ceil(this.danceLeft) * 2);
      this.game.bus.emit('cash', { amount, reason: 'deepend dance set' });
      this.game.bus.emit('toast', { big: 'DANCE SET DONE', small: `${this.danceHits} good steps — the Deep End approves: +${amount} dollars` });
    } else if (pay) this.game.bus.emit('toast', { big: 'DANCE SET OVER', small: `${this.danceHits}/${DANCE_HITS} good steps — no pay` });
    else this.game.bus.emit('toast', { big: 'SET ENDED', small: 'The floor empties — no pay' });
  }

  private updateDance(dt: number) {
    this.danceLeft -= dt;
    if (this.danceLeft <= 0) { this.endDance(true); return; }
    this.danceBeat -= dt;
    if (this.danceBeat < -0.2) this.danceBeat = 0.5;
    this.danceWindow = Math.abs(this.danceBeat) <= 0.18;
    const press = this.game.input.pressed('KeyA') ? -1 : this.game.input.pressed('KeyD') ? 1 : 0;
    if (press !== 0 && this.danceWindow) {
      if (press === this.danceNext) {
        this.danceHits++; this.danceNext = -this.danceNext;
        this.game.bus.emit('toast', { big: `STEP ${this.danceHits}/${DANCE_HITS}`, small: this.danceHits >= DANCE_HITS ? 'Set complete!' : `Next: ${this.danceNext > 0 ? 'D' : 'A'}` });
        if (this.danceHits >= DANCE_HITS) { this.endDance(true); return; }
      } else this.game.bus.emit('toast', { big: 'OFF BEAT', small: `Alternate ${this.danceNext > 0 ? 'D' : 'A'} on the beat` });
      this.danceWindow = false;
    }
    this.pFill.style.width = `${Math.min(100, (1 - this.danceLeft / DANCE_TIME) * 100).toFixed(1)}%`;
    this.pMark.style.left = `${(this.danceBeat <= 0 && this.danceWindow ? 40 : 30)}%`;
    const body = `STEPS ${this.danceHits}/${DANCE_HITS} · ${Math.ceil(this.danceLeft)} s left · next: ${this.danceNext > 0 ? 'D' : 'A'} on the beat`;
    if (body !== this.lastBody) { this.pBody.textContent = body; this.lastBody = body; }
  }

  private endDj(pay: boolean) {
    this.djing = false; this.panel.style.display = 'none';
    if (pay && this.djHits >= DJ_HITS) {
      const amount = Math.min(300, 180 + Math.ceil(this.djLeft));
      this.game.bus.emit('cash', { amount, reason: 'deepend DJ shift' });
      this.game.bus.emit('toast', { big: 'DJ SHIFT DONE', small: `${this.djHits} hits — the basement stays moving: +${amount} dollars` });
    } else if (pay) this.game.bus.emit('toast', { big: 'DJ SHIFT OVER', small: `${this.djHits}/${DJ_HITS} hits — no pay` });
    else this.game.bus.emit('toast', { big: 'DJ SHIFT ENDED', small: 'The floor empties — no pay' });
  }

  private updateDj(dt: number) {
    this.djLeft -= dt;
    if (this.djLeft <= 0) { this.endDj(true); return; }
    this.djMarker += this.djDir * dt * 0.85;
    if (this.djMarker > 1) { this.djMarker = 1; this.djDir = -1; }
    if (this.djMarker < 0) { this.djMarker = 0; this.djDir = 1; }
    if (this.game.input.pressed('KeyE')) {
      if (Math.abs(this.djMarker - this.djZone) <= 0.16) {
        this.djHits++;
        this.game.bus.emit('toast', { big: `BEAT HIT ${this.djHits}/${DJ_HITS}`, small: this.djHits >= DJ_HITS ? 'Set complete!' : 'Keep the floor moving' });
        this.djZone = 0.25 + Math.random() * 0.5;
        if (this.djHits >= DJ_HITS) { this.endDj(true); return; }
      } else {
        this.djMisses++;
        this.game.bus.emit('toast', { big: `MISS (${this.djMisses}/${DJ_MAX_MISS})`, small: 'Press E inside the green zone' });
        if (this.djMisses >= DJ_MAX_MISS) { this.endDj(false); return; }
      }
    }
    this.pFill.style.width = `${(this.djMarker * 100).toFixed(1)}%`;
    this.pMark.style.left = `${((this.djZone - 0.16) * 100).toFixed(1)}%`;
    const body = `HITS ${this.djHits}/${DJ_HITS} · MISSES ${this.djMisses}/${DJ_MAX_MISS} · ${Math.ceil(this.djLeft)} s left — press E in the green`;
    if (body !== this.lastBody) { this.pBody.textContent = body; this.lastBody = body; }
  }

  update(dt: number) {
    const p = this.game.player.position;
    this.visible = this.room.group.visible;
    this.signMat.emissiveIntensity = 1.2 + this.game.gfx.night * 0.5;
    if (Math.hypot(p.x - CX, p.z - CZ) < 150) this.game.frameBlips.push({ x: CX, z: CZ, color: '#ff3aa8' });
    if (this.dancing) {
      if (this.d3(this.dancePos.x, this.dancePos.z) > 600 || this.game.player.vehicle || !this.open()) { this.endDance(false); return; }
      this.updateDance(dt);
      this.hint.style.opacity = '0';
      return;
    }
    if (this.djing) {
      if (this.d3(this.djPos.x, this.djPos.z) > 600 || this.game.player.vehicle || !this.open()) { this.endDj(false); return; }
      this.updateDj(dt);
      this.hint.style.opacity = '0';
      return;
    }
    if (this.game.player.vehicle) { this.hint.style.opacity = '0'; return; }
    // street hatch (above ground)
    if (p.y > -2 && this.dz(this.hatchPos.x, this.hatchPos.z) < 2.4) {
      this.hint.textContent = this.open() ? 'E — Down the hatch to The Deep End' : 'THE DEEP END — HATCH SHUT (19:00-05:00)';
      this.hint.style.opacity = '1';
      if (this.game.input.pressed('KeyE') && this.open()) {
        goThrough(this.game, new THREE.Vector3(CX, FY + 0.2, CZ - 3));
        this.game.bus.emit('toast', { big: 'THE DEEP END', small: 'Welcome down. Bar, dance floor and DJ booth' });
      }
      return;
    }
    // basement interactions (3D distance: the street above must never trigger them)
    if (this.d3(this.barPos.x, this.barPos.z) < 2.8) {
      this.hint.textContent = !this.open() ? 'THE DEEP END — CLOSED (19:00-05:00)' : this.game.time < this.cocktailUntil ? 'COCKTAIL — ON COOLDOWN' : `E — Cocktail · ${COCKTAIL} dollars · +20 HP`;
      this.hint.style.opacity = '1';
      if (this.game.input.pressed('KeyE') && this.game.time >= this.cocktailUntil && this.open()) {
        if (this.game.player.cash < COCKTAIL) this.game.bus.emit('toast', { big: 'THE DEEP END', small: `A cocktail is ${COCKTAIL} dollars` });
        else {
          this.game.bus.emit('cash', { amount: -COCKTAIL, reason: 'deepend cocktail' });
          this.game.player.health = Math.min((this.game.player as any).maxHealth ?? 100, this.game.player.health + 20);
          this.cocktailUntil = this.game.time + 30;
          this.game.bus.emit('toast', { big: 'COCKTAIL SERVED', small: '+20 HP — mind the floodwater' });
        }
      }
      return;
    }
    if (this.d3(this.dancePos.x, this.dancePos.z) < 3.2) {
      this.hint.textContent = this.open() ? 'E — Dance set (3 min, alternate A/D on the beat)' : 'DANCE FLOOR — CLOSED (19:00-05:00)';
      this.hint.style.opacity = '1';
      if (this.game.input.pressed('KeyE') && this.open()) {
        this.dancing = true; this.danceLeft = DANCE_TIME; this.danceHits = 0; this.danceNext = 1; this.danceBeat = 0.5; this.danceWindow = false;
        this.pTitle.textContent = 'DANCE SET — THE DEEP END';
        this.panel.style.display = 'block';
        this.game.bus.emit('toast', { big: 'DANCE SET STARTED', small: 'Alternate A/D on the beat — 8 good steps pays' });
      }
      return;
    }
    if (this.d3(this.djPos.x, this.djPos.z) < 2.8) {
      this.hint.textContent = this.open() ? 'E — DJ shift (5 min, 8 beats, 150-300 dollars)' : 'DJ BOOTH — CLOSED (19:00-05:00)';
      this.hint.style.opacity = '1';
      if (this.game.input.pressed('KeyE') && this.open()) {
        this.djing = true; this.djLeft = DJ_TIME; this.djHits = 0; this.djMisses = 0; this.djMarker = 0; this.djDir = 1; this.djZone = 0.5;
        this.pTitle.textContent = 'DJ SHIFT — THE DEEP END';
        this.panel.style.display = 'block';
        this.game.bus.emit('toast', { big: 'DJ SHIFT STARTED', small: 'Hit E in the green zone 8 times — 3 misses ends it' });
      }
      return;
    }
    if (this.d3(this.railPos.x, this.railPos.z) < 2.4) {
      this.hint.textContent = 'E — Climb the stair rail back up';
      this.hint.style.opacity = '1';
      if (this.game.input.pressed('KeyE')) {
        goThrough(this.game, new THREE.Vector3(this.hatchPos.x, 0.2, this.hatchPos.z + 1.5));
        this.game.bus.emit('toast', { big: 'BACK ABOVE', small: 'The Deep End keeps the lights on' });
      }
      return;
    }
    this.hint.style.opacity = '0';
  }
}

function Z0(cz: number, v: number) { return cz + v; }

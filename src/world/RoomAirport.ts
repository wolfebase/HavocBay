/**
 * S60 — Havoc Bay airport terminal: the west end of the existing terminal shell
 * (Landmarks.ts: box 30 x 13 x 150 centred (833, 200), runway x=700, taxiway +70)
 * hollowed into a 24 x 14 m walk-in room (x 818-842, z 193-207), west door at
 * (818, 200) facing -x. The shell's single solid cuboid is removed and replaced
 * with perimeter shell walls so the door is actually walkable. Inside: 4 check-in
 * desks, a baggage carousel with 10 instanced bags, 12 seats, a duty-free counter,
 * a live departure board and a jet bridge, with 2 staff and 8 travellers.
 * DO: E at the baggage desk starts a 5-minute sorting shift (A/D pick a belt, hold
 * E for 1 s to send the current bag; a wrong belt resets it) paying 150-350 dollars;
 * hold E for 4 s at a check-in desk for a 15-dollar boarding pass (+10 HP and a
 * 5-minute travel-well flag with a taxiway blip). Open 05:00-23:00. Fully
 * procedural — no CC0 airport models were needed; the Room pattern + InteriorLife
 * handle door and portal culling. debug() for the show.
 */
import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import type { Game, System } from '../core/Game';
import { mats } from '../render/Mats';
import { Room, doorMaterial, glowPanel } from './Interiors';
import { DressKit, sharedDressMaterial } from './DressKit';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = 830, CZ = 200;
const X0 = 818, X1 = 842, Z0 = 193, Z1 = 207;
const W = 24, D = 14, FY = 0.18, H = 4.6;
const TEAL = 0x1a7a8a, NAVY = 0x1c3a5e, GOLD = 0xd9a83a, CREAM = 0xeef0ea, WOOD = 0x8a5f36, DARK = 0x2a3038;
const DESKS = [-9, -3, 3, 9].map((u) => ({ x: CX + u, z: Z0 + 1.6 }));
const BELT_COLORS = [0x3aa86a, 0xd84a3a, 0x3a6ad8, 0xd9a83a];
const DESTS = ['PELICAN KEY', 'SANDPIPER BAY', 'LARKIN FALLS', 'TIDEWATER', 'KRAKEN SHORES', 'FORT ESPERANZA', 'ORCHID ISLE', 'BRINE POINT'];
const SHIFT_LEN = 300;

interface Person { m: CharacterModel; route: { x: number; z: number }[]; idx: number; speed: number; seated: boolean }

export class RoomAirport implements System {
  private room!: Room;
  private hint: HTMLDivElement;
  private panel: HTMLDivElement;
  private pTitle: HTMLDivElement;
  private pBody: HTMLDivElement;
  private pFill: HTMLDivElement;
  private signMat!: THREE.MeshStandardMaterial;
  private boardTex!: THREE.CanvasTexture;
  private boardCtx!: CanvasRenderingContext2D;
  private boardKey = -1;
  private visible = false;
  private people: Person[] = [];
  private bags!: THREE.InstancedMesh;
  private bagPhase = 0;
  private bagCols: THREE.Color[] = [];
  private sorting = false;
  private shiftLeft = 0;
  private bagDone = 0;
  private selBelt = 0;
  private holdT = 0;
  private checkHold = 0;
  private wellUntil = 0;
  private elapsed = 0;
  private dummy = new THREE.Object3D();

  constructor(private game: Game) {
    (game as any).airport = this;
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffe9a8;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    this.panel = document.createElement('div');
    this.panel.style.cssText = 'position:fixed;left:50%;bottom:132px;transform:translateX(-50%);width:460px;background:rgba(8,20,38,.92);border:1px solid #1a7a8a;border-radius:10px;padding:12px 16px;color:#d8f4ff;font-family:Rajdhani,sans-serif;z-index:35;display:none;box-shadow:0 0 26px rgba(26,122,138,.35)';
    this.pTitle = document.createElement('div');
    this.pTitle.style.cssText = 'font-size:22px;font-weight:800;letter-spacing:2px;color:#7fe8ff;text-align:center';
    this.pBody = document.createElement('div');
    this.pBody.style.cssText = 'font-size:16px;text-align:center;margin-top:4px;min-height:22px';
    this.pFill = document.createElement('div');
    this.pFill.style.cssText = 'height:100%;width:100%;background:linear-gradient(90deg,#1a7a8a,#d9a83a)';
    const bar = document.createElement('div');
    bar.style.cssText = 'position:relative;height:12px;margin-top:10px;background:#06121e;border:1px solid #1a7a8a;border-radius:6px;overflow:hidden';
    bar.append(this.pFill);
    this.panel.append(this.pTitle, this.pBody, bar);
    (document.getElementById('ui') ?? document.body).appendChild(this.panel);
    this.build();
    this.buildPeople();
  }

  debug() {
    return { active: this.open() || this.sorting, visible: this.visible, travellers: this.people.length,
      bags: this.bagDone, sorting: this.sorting, well: this.wellUntil > this.elapsed, tod: +this.game.gfx.timeOfDay.toFixed(2) };
  }

  private open() { const h = this.game.gfx.timeOfDay; return h >= 5 && h < 23; }
  private dist(x: number, z: number) { const p = this.game.player.position; return Math.hypot(p.x - x, p.z - z); }

  private person(female: boolean, x: number, y: number, z: number, yaw: number, staff = false): CharacterModel {
    const m = new CharacterModel(female ? MODELS.woman : MODELS.man);
    m.applyLook(randomLook(staff ? 'worker' : 'casual', female, () => 0.13 + this.people.length * 0.19));
    m.object.position.set(x, y, z);
    m.object.rotation.y = yaw;
    m.object.visible = false;
    this.room.group.add(m.object);
    m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
    return m;
  }

  /** the streamer takes the rest away; the terminal gets the solid block back that carveShell() removed */
  dispose() {
    if (!this.carved) return; this.carved = false;
    this.game.world.createCollider(RAPIER.ColliderDesc.cuboid(15, 7, 75).setTranslation(833, 7, 200).setFriction(0.9));
  }

  /** Remove the terminal's one solid cuboid and replace it with shell perimeter walls (door gap on the west). */
  private carved = false;
  private carveShell() {
    try {
      this.game.world.colliders.forEach((c: RAPIER.Collider) => {
        try {
          if (c.shape.type !== RAPIER.ShapeType.Cuboid) return;
          const t = c.translation(), h = c.halfExtents();
          if (!h || Math.abs(t.x - 833) > 0.5 || Math.abs(t.y - 7) > 0.5 || Math.abs(t.z - 200) > 0.5) return;
          if (Math.abs(h.x - 15) > 0.5 || Math.abs(h.y - 7) > 0.5 || Math.abs(h.z - 75) > 0.5) return;
          this.game.world.removeCollider(c, false); this.carved = true;
        } catch { /* keep the shell solid if it does not match */ }
      });
    } catch { /* perimeter walls below still fence the room */ }
    const wall = (x: number, y: number, z: number, hx: number, hy: number, hz: number) =>
      this.game.world.createCollider(RAPIER.ColliderDesc.cuboid(hx, hy, hz).setTranslation(x, y, z).setFriction(0.9));
    wall(817.9, 6.5, 160.9, 0.15, 6.5, 38.1); // west, south of door gap (z 122.8-199.0)
    wall(817.9, 6.5, 238.1, 0.15, 6.5, 36.9); // west, north of door gap (z 201.2-275.0)
    wall(817.9, 8.25, 200, 0.15, 5.25, 1.6); // west lintel above the door (y 3.0-13.5)
    wall(848.1, 6.5, 200, 0.15, 6.5, 75);
    wall(833, 6.5, 124.9, 15, 6.5, 0.15);
    wall(833, 6.5, 275.1, 15, 6.5, 0.15);
  }

  private build() {
    const root = new THREE.Group(); root.name = 'airport-root'; this.game.gfx.scene.add(root);
    this.carveShell();
    const r = new Room('Havoc Bay International', this.game.world, root, 0xc8ecff);
    this.room = r;
    const k = r.kit;
    // terrazzo floor + expansion joints
    k.box(CX, FY, CZ, W, 0.04, D, 0xd6d4cc);
    for (let x = X0 + 4; x < X1; x += 4) k.boxC(x, FY + 0.05, CZ, 0.04, 0.005, D, 0xb4b2aa);
    for (let z = Z0 + 3.5; z < Z1; z += 3.5) k.boxC(CX, FY + 0.05, z, W, 0.005, 0.04, 0xb4b2aa);
    // west wall with door gap (z 198.8-201.2), east / north / south walls
    for (const s of [-1, 1]) {
      k.box(X0, FY, CZ + s * 4.6, 0.15, H, 4.4, 0xe8e6e0);
      r.solid(X0, FY, CZ + s * 4.6, 0.08, H / 2, 2.2);
    }
    k.box(X0, FY + 2.6, CZ, 0.15, H - 2.6, 2.4, 0xe8e6e0);
    r.solid(X0, FY + 2.6, CZ, 0.08, (H - 2.6) / 2, 1.2);
    k.box(X1, FY, CZ, 0.15, H, D, 0xdfe4e8);
    r.solid(X1, FY, CZ, 0.08, H / 2, D / 2);
    k.box(CX, FY, Z0, W, H, 0.15, 0xe8e6e0);
    r.solid(CX, FY, Z0, W / 2, H / 2, 0.08);
    k.box(CX, FY, Z1, W, H, 0.15, 0xd8dde2);
    r.solid(CX, FY, Z1, W / 2, H / 2, 0.08);
    r.ceiling(X0, Z0, X1, Z1, FY + H, 0xf4f2ee);
    for (const u of [-9, -3, 3, 9]) for (const v of [-4, 4]) r.panel(CX + u, FY + H, CZ + v, 1.6, 0.8, 4.4);
    // 4 check-in desks on the north wall
    for (const d of DESKS) {
      k.box(d.x, FY, d.z, 3.2, 1.05, 0.9, TEAL);
      k.box(d.x, FY + 1.05, d.z, 3.4, 0.06, 1.0, DARK, 0, 0.8);
      k.lump(d.x - 0.9, FY + 1.2, d.z, 0.22, 0.12, 0.14, 0x7fe8ff, 0, 1.6);
      k.lump(d.x + 0.9, FY + 1.2, d.z, 0.2, 0.12, 0.14, 0xffd23f, 0, 1.4);
      r.solid(d.x, FY, d.z, 1.6, 0.55, 0.5);
      r.look(d.x, FY, d.z + 1.6, Math.PI);
    }
    // baggage carousel (south): belt + rollers + 10 instanced bags
    k.box(830, FY, Z1 - 1.6, 13, 0.7, 1.4, 0x39434e);
    k.box(830, FY + 0.7, Z1 - 1.6, 13.2, 0.08, 1.5, 0x9aa4ac, 0, 0.5);
    for (let i = 0; i < 13; i++) k.boxC(824 + i, FY + 0.82, Z1 - 1.6, 0.12, 0.02, 1.3, 0x6a7076);
    r.solid(830, FY, Z1 - 1.6, 6.6, 0.4, 0.75);
    this.bags = new THREE.InstancedMesh(new THREE.BoxGeometry(0.62, 0.46, 0.36), mats.std({ roughness: 0.55 }), 10);
    this.bags.name = 'airport-bags';
    const cols = [0x8a5f36, 0x3a6ad8, 0xd84a3a, 0x3aa86a, 0x9a5ad8, 0xd9a83a, 0x22262e, 0xe8e0d0, 0x2a7a8a, 0xc86a2a];
    for (let i = 0; i < 10; i++) this.bagCols.push(new THREE.Color(cols[i]));
    this.bags.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(30), 3);
    for (let i = 0; i < 10; i++) this.bags.setColorAt(i, this.bagCols[i]);
    if (this.bags.instanceColor) this.bags.instanceColor.needsUpdate = true;
    r.group.add(this.bags);
    // 12 seats: 3 rows of 4 in the middle, facing north
    for (let row = 0; row < 3; row++) for (let s = 0; s < 4; s++) {
      const x = 824 + s * 1.9, z = CZ + 1.2 + row * 1.7;
      k.box(x, FY, z, 0.8, 0.45, 0.7, s % 2 ? NAVY : TEAL);
      k.box(x, FY + 0.45, z - 0.42, 0.8, 0.9, 0.12, s % 2 ? NAVY : TEAL);
      r.solid(x, FY, z, 0.45, 0.5, 0.4);
      if (row === 0 && s < 4) r.seat(x, FY, z + 0.5, Math.PI);
    }
    // duty-free counter on the east wall
    k.box(X1 - 1.2, FY, Z0 + 3.5, 1.8, 1.05, 6.5, WOOD);
    k.box(X1 - 1.2, FY + 1.05, Z0 + 3.5, 2.0, 0.07, 6.7, GOLD, 0, 0.8);
    for (let i = 0; i < 8; i++) k.lump(X1 - 1.3, FY + 1.25, Z0 + 1.3 + i * 0.75, 0.09, 0.22, 0.09, i % 3 ? 0x3aa86a : 0xd84a3a, 0, 1.2);
    r.solid(X1 - 1.2, FY, Z0 + 3.5, 0.95, 0.55, 3.3);
    r.look(X1 - 2.6, FY, Z0 + 3.5, -Math.PI / 2);
    // departure board on the north wall (redrawn every 15 game-minutes)
    const bc = document.createElement('canvas'); bc.width = 1024; bc.height = 256;
    this.boardCtx = bc.getContext('2d')!;
    this.boardTex = new THREE.CanvasTexture(bc); this.boardTex.colorSpace = THREE.SRGBColorSpace; this.boardTex.anisotropy = 8;
    this.drawBoard();
    const board = new THREE.Mesh(new THREE.PlaneGeometry(8, 2), new THREE.MeshStandardMaterial({ map: this.boardTex, emissiveMap: this.boardTex, emissive: 0xffffff, emissiveIntensity: 1.0 }));
    board.position.set(CX, FY + 3.3, Z0 + 0.12); board.name = 'airport-board'; r.group.add(board);
    // door + impostor + finish (portal culling via InteriorLife)
    r.door('swing', X0, FY, CZ, -1, 0, 2.4, 2.5, doorMaterial(), TEAL);
    r.tick = (t, dt) => this.tickRoom(t, dt);
    r.finish(new THREE.Vector3(X0, FY, Z0), new THREE.Vector3(X1, FY + H, Z1),
      { x: DESKS[0].x, y: FY, z: DESKS[0].z + 1.6, yaw: Math.PI }, { x: X0, z: CZ, nx: -1, nz: 0, dist: 32 });
    r.impostor(glowPanel(X0 - 0.1, FY + 1.2, CZ, 0.1, 2.4, 7, 0xc8ecff, 'airport-impostor'));
    // exterior: sign + jet bridge (never rebuild the shell itself)
    const ex = new DressKit(256);
    ex.box(X0 - 0.1, FY + 4.4, CZ, 0.15, 0.5, 13, TEAL);
    ex.flush(r.ext, 'airport-ext', sharedDressMaterial(), 420, false);
    const signTex = (() => {
      const c = document.createElement('canvas'); c.width = 1024; c.height = 128;
      const g = c.getContext('2d')!;
      g.fillStyle = '#0e2c4a'; g.fillRect(0, 0, 1024, 128);
      g.font = 'bold 64px Rajdhani, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.shadowColor = '#7fe8ff'; g.shadowBlur = 20; g.fillStyle = '#eaf8ff';
      g.fillText('HAVOC BAY INTERNATIONAL', 512, 66);
      const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8; return t;
    })();
    this.signMat = new THREE.MeshStandardMaterial({ map: signTex, emissiveMap: signTex, emissive: 0xffffff, emissiveIntensity: 1.1, roughness: 0.4 });
    const sign = new THREE.Mesh(new THREE.PlaneGeometry(13, 1.63), this.signMat);
    sign.position.set(X0 - 0.2, FY + 4.4, CZ); sign.rotation.y = -Math.PI / 2; sign.name = 'airport-sign';
    r.ext.add(sign);
    const bridgeMat = mats.std({ color: 0x9aa4ac, roughness: 0.4, metalness: 0.6 });
    const tube = new THREE.Mesh(new THREE.CylinderGeometry(0.9, 0.9, 7, 12).rotateZ(Math.PI / 2), bridgeMat);
    tube.position.set(X1 + 3.5, FY + 1.5, CZ); tube.name = 'airport-jet-bridge'; r.ext.add(tube);
    const cab = new THREE.Mesh(new THREE.BoxGeometry(2.2, 2.4, 2.4), bridgeMat);
    cab.position.set(X1 + 7.2, FY + 1.2, CZ); r.ext.add(cab);
  }

  private drawBoard() {
    const g = this.boardCtx, tod = this.game.gfx.timeOfDay;
    const slot = Math.floor(tod * 4);
    if (slot === this.boardKey) return;
    this.boardKey = slot;
    g.fillStyle = '#06121e'; g.fillRect(0, 0, 1024, 256);
    g.font = 'bold 34px Rajdhani, sans-serif'; g.textAlign = 'left'; g.textBaseline = 'middle';
    g.fillStyle = '#7fe8ff'; g.fillText('DEPARTURES', 28, 36);
    g.fillStyle = '#d9a83a'; g.fillText(`GATE C${1 + (slot % 6)}`, 820, 36);
    g.fillStyle = '#9aa4ac'; g.fillText('DESTINATION', 28, 74); g.fillText('TIME', 620, 74); g.fillText('STATUS', 780, 74);
    for (let i = 0; i < 5; i++) {
      const dest = DESTS[(slot * 3 + i * 5) % DESTS.length];
      const hh = Math.floor(tod) + (i * 7 % 4), mm = (i * 13) % 60;
      g.fillStyle = i % 2 ? '#eaf8ff' : '#c8ecff';
      g.fillText(dest, 28, 122 + i * 28);
      g.fillText(`${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`, 620, 122 + i * 28);
      g.fillStyle = i === 0 ? '#7fe87f' : '#9aa4ac';
      g.fillText(i === 0 ? 'BOARDING' : 'ON TIME', 780, 122 + i * 28);
    }
    this.boardTex.needsUpdate = true;
  }

  private buildPeople() {
    for (const d of DESKS.slice(0, 2)) {
      const m = this.person(this.people.length % 2 === 1, d.x, FY, d.z + 1.6, Math.PI, true);
      this.people.push({ m, route: [{ x: d.x, z: d.z + 1.6 }], idx: 0, speed: 0, seated: false });
    }
    const loop = [{ x: 822, z: 195.5 }, { x: 838, z: 195.5 }, { x: 838, z: 203.5 }, { x: 822, z: 203.5 }];
    for (let i = 0; i < 4; i++) {
      const m = this.person(i % 2 === 1, loop[i].x, FY, loop[i].z, 0);
      this.people.push({ m, route: loop, idx: i, speed: 1.0 + i * 0.12, seated: false });
    }
    for (let i = 0; i < 4; i++) {
      const m = this.person(i % 2 === 0, 824 + i * 1.9, FY, CZ + 1.2, Math.PI);
      this.people.push({ m, route: [{ x: 824 + i * 1.9, z: CZ + 1.2 }], idx: 0, speed: 0, seated: true });
    }
  }

  private syncBags() {
    for (let i = 0; i < 10; i++) {
      const cur = this.sorting && i === this.bagDone;
      const x = this.sorting ? 824 + i * 1.2 : 824 + ((this.bagPhase + i * 1.2) % 12);
      this.dummy.position.set(x, FY + 0.98, Z1 - 1.6);
      this.dummy.scale.setScalar(cur ? 1.15 + Math.sin(this.elapsed * 6) * 0.06 : 1);
      this.dummy.rotation.set(0, 0, 0);
      this.dummy.updateMatrix();
      this.bags.setMatrixAt(i, this.dummy.matrix);
      this.bags.setColorAt(i, cur ? new THREE.Color(BELT_COLORS[this.selBelt]) : this.bagCols[i]);
    }
    this.bags.instanceMatrix.needsUpdate = true;
    if (this.bags.instanceColor) this.bags.instanceColor.needsUpdate = true;
  }

  private tickRoom(_t: number, dt: number) {
    const open = this.open();
    this.drawBoard();
    if (!this.sorting) this.bagPhase = (this.bagPhase + dt * 0.8) % 12;
    this.syncBags();
    const near = Math.hypot(this.game.player.position.x - CX, this.game.player.position.z - CZ) < 600;
    for (const p of this.people) {
      p.m.object.visible = open;
      if (!open || !near) continue;
      if (p.route.length >= 2) {
        const target = p.route[p.idx];
        const dx = target.x - p.m.object.position.x, dz = target.z - p.m.object.position.z;
        const d = Math.hypot(dx, dz);
        if (d < 0.3) p.idx = (p.idx + 1) % p.route.length;
        else {
          p.m.object.position.x += (dx / d) * p.speed * dt;
          p.m.object.position.z += (dz / d) * p.speed * dt;
          p.m.object.rotation.y = Math.atan2(dx, dz);
          p.m.play('walk', 0.1);
        }
      }
      p.m.update(dt);
    }
  }

  private startShift() {
    this.sorting = true; this.shiftLeft = SHIFT_LEN; this.bagDone = 0; this.selBelt = 0; this.holdT = 0;
    this.pTitle.textContent = 'BAGGAGE SORTING SHIFT';
    this.panel.style.display = 'block';
    this.game.bus.emit('toast', { big: 'SHIFT STARTED', small: 'A/D pick a belt - hold E for 1 s to send each bag - 5 minutes' });
  }

  private finishShift(pay: boolean) {
    const was = this.sorting;
    this.sorting = false; this.panel.style.display = 'none';
    if (was && pay) {
      const amt = 150 + Math.round(Math.random() * 200);
      this.game.bus.emit('cash', { amount: amt, reason: 'baggage sorting shift' });
      this.game.bus.emit('toast', { big: 'SHIFT COMPLETE', small: `All 10 bags sorted - +${amt} dollars` });
    } else if (was) this.game.bus.emit('toast', { big: 'SHIFT OVER', small: 'The carousel stops - no pay' });
  }

  private targetBelt(i: number) { return (i * 7 + 3) % 4; }

  update(dt: number) {
    this.elapsed += dt;
    this.visible = this.room.group.visible;
    const p = this.game.player.position;
    if (Math.hypot(p.x - CX, p.z - CZ) < 150) this.game.frameBlips.push({ x: CX, z: CZ, color: '#7fe8ff' });
    if (this.signMat) this.signMat.emissiveIntensity = 1.0 + this.game.gfx.night * 0.5;
    if (this.wellUntil > this.elapsed) this.game.frameBlips.push({ x: 763, z: 200, color: '#7fe87f' });
    if (this.sorting) {
      this.shiftLeft -= dt;
      const nearDesk = this.dist(830, Z1 - 1.6) < 3.2 && !this.game.player.vehicle;
      if (!nearDesk) this.holdT = 0;
      if (this.game.input.pressed('KeyA')) this.selBelt = (this.selBelt + 3) % 4;
      if (this.game.input.pressed('KeyD')) this.selBelt = (this.selBelt + 1) % 4;
      if (nearDesk && this.game.input.down('KeyE')) this.holdT += dt; else if (!this.game.input.down('KeyE')) this.holdT = 0;
      if (this.holdT >= 1) {
        this.holdT = 0;
        if (this.selBelt === this.targetBelt(this.bagDone)) {
          this.bagDone++;
          this.game.bus.emit('toast', { big: `BAG ${this.bagDone}/10`, small: `Sent to belt ${this.selBelt + 1}` });
          if (this.bagDone >= 10) { this.finishShift(true); return; }
        } else {
          this.game.bus.emit('toast', { big: 'WRONG BELT!', small: `Bag ${this.bagDone + 1} stays on the carousel` });
        }
      }
      this.pBody.textContent = nearDesk
        ? `Bag ${Math.min(this.bagDone + 1, 10)}/10 - belt ${this.selBelt + 1} of 4 (A/D) - hold E ${this.holdT.toFixed(1)}/1.0 s - ${Math.ceil(this.shiftLeft)} s left`
        : `BACK TO THE CAROUSEL - ${Math.ceil(this.shiftLeft)} s left`;
      this.pFill.style.width = `${Math.min(100, this.holdT * 100)}%`;
      if (this.shiftLeft <= 0) { this.finishShift(false); return; }
      return;
    }
    if (Math.hypot(p.x - CX, p.z - CZ) > 600 || this.game.player.vehicle) { this.hint.style.opacity = '0'; this.checkHold = 0; return; }
    if (!this.open()) {
      this.hint.textContent = 'HAVOC BAY INTERNATIONAL - CLOSED (05:00-23:00)';
      this.hint.style.opacity = Math.hypot(p.x - CX, p.z - CZ) < 60 ? '1' : '0';
      this.checkHold = 0;
      return;
    }
    const nearDesk = this.dist(830, Z1 - 1.6) < 3.2;
    const desk = DESKS.find((d) => this.dist(d.x, d.z + 1.6) < 2.8) ?? null;
    if (desk && this.game.input.down('KeyE')) {
      this.checkHold += dt;
      this.hint.textContent = `HOLD E ${this.checkHold.toFixed(1)}/4.0 s - BOARDING PASS · 15 dollars`;
      this.hint.style.opacity = '1';
      if (this.checkHold >= 4) {
        this.checkHold = 0;
        if (this.game.player.cash < 15) this.game.bus.emit('toast', { big: 'NEED 15 DOLLARS', small: 'The agent shakes their head' });
        else {
          this.game.bus.emit('cash', { amount: -15, reason: 'boarding pass' });
          this.game.player.health = Math.min(100, this.game.player.health + 10);
          this.wellUntil = this.elapsed + 300;
          this.game.bus.emit('toast', { big: 'BOARDING PASS!', small: '+10 HP, travel-well for 5 min - taxiway blip on' });
        }
      }
    } else {
      this.checkHold = 0;
      this.hint.textContent = nearDesk ? 'E - Baggage sorting shift · 5 min · 150-350 dollars'
        : desk ? 'Hold E 4 s - Boarding pass · 15 dollars · +10 HP' : '';
      this.hint.style.opacity = this.hint.textContent ? '1' : '0';
    }
    if (!this.game.input.pressed('KeyE') || this.checkHold > 0 || desk) return;
    if (nearDesk) this.startShift();
  }
}

/**
 * The Casino Boat below deck: one walk-in set for act 2's gala, act 3 and the Casino Boat heist. Dance floor with the
 * vault hatch, bar, card tables, slots and Corva's cabinet; corridor; Wren's safe room; crew lounge with the manifest
 * board. In and out by two doors on the pier: the gangway door and the crew stairs beside the speedboats. Open while the
 * boat lies at the pier (08:00-20:00) and always for a job that plays down here; the boat waits while somebody is below.
 * One merged room mesh + door leaves, hatch lid and cash (about 6 draws), drawn only while the camera is inside.
 */
import * as THREE from 'three';
import type { Game, System } from '../core/Game';
import { INTERIORS, Room, doorMaterial } from './Interiors';
import { goThrough } from './belowGround';
import { DressKit, sharedDressMaterial } from './DressKit';
import { mats } from '../render/Mats';
import { CX, CZ, DOORS, LADDERS, FY, H, PIER_Y, STACKS, U0, U1, V, isBelow, type CasinoBelow, type DoorId } from './casinoBelow';

const WALL = 0x1f3a44, WALL_D = 0x16282f, BRASS = 0xc9a227, WOOD = 0x5a3524, WOOD_D = 0x3a2218, CARPET = 0x5a1626, CARPET_D = 0x4a1020;
const FELT = 0x1f6b4a, STEEL = 0x6a747c, CREAM = 0xe8e0cc, TEAL = 0x3fd0d8, WARM = 0xffd9a0, PINK = 0xff5aa0;
const X = (u: number) => CX + u, Z = (v: number) => CZ + v;
const JOBS = /^act3-(invitation|two-doors|vault|tide-turns)$|^act2-invitation$/;

export class RoomCasinoBoat implements System, CasinoBelow {
  static anchor = { x: 300, z: 650, r: 260 };
  inside = false;
  private room: Room;
  private lid = new THREE.Group();
  private cash!: THREE.InstancedMesh;
  private vault = false; private lidT = 0;
  private m = new THREE.Matrix4(); private to = new THREE.Vector3();
  private ladders: { id: string; x: number; y: number; z: number; r: number; priority: number; label: string; act: () => void }[];
  private outDoor: { id: DoorId; offer: { id: string; x: number; y: number; z: number; r: number; priority: number; label: string; act: () => void } }[];
  private inDoor: RoomCasinoBoat['outDoor'];

  constructor(private game: Game) {
    (game as any).casinoBelow = this;
    this.room = new Room('Casino Boat Below', game.world, game.gfx.scene as unknown as THREE.Group, 0xffdcae);
    this.build();
    const ids: DoorId[] = ['fore', 'aft'];
    this.outDoor = ids.map((id) => ({ id, offer: { id: 'casino-below-' + id, x: DOORS[id].x, y: PIER_Y + 1, z: DOORS[id].z, r: 2.6, priority: 5, label: DOORS[id].label, act: () => this.enter(id) } }));
    this.ladders = LADDERS.map((l, i) => ({ id: 'casino-ladder-' + i, x: l.x + 0.5, y: 0, z: l.z, r: 3.2, priority: 6, label: 'Climb the ladder to the pier', act: () => {
      const g = this.game, sw = (g as any).swimming;
      g.player.teleport(this.to.set(l.x - 1, PIER_Y + 0.1, l.z)); if (sw) sw.swimming = false;
    } }));
    this.inDoor = ids.map((id) => ({ id, offer: { id: 'casino-up-' + id, x: DOORS[id].foot.x, y: FY + 1, z: DOORS[id].foot.z, r: 2.4, priority: 5, label: id === 'aft' ? 'Crew stairs - up to the speedboats' : 'Stairs - up to the pier', act: () => this.leave(id) } }));
  }

  /** a job is being played down here */
  private job(): boolean {
    const g = this.game as any;
    return JOBS.test(g.missions?.run?.def?.id ?? '') || g.casinoBoatHeist?.busy?.() === true;
  }
  busy() { return this.inside || this.job(); }
  open(): boolean { return this.job() || (this.game as any).casinoBoat?.debug?.().berthed === true; }

  enter(door: DoorId = 'fore') {
    const f = DOORS[door].foot, p = this.game.player;
    if (p.vehicle) return;
    goThrough(this.game, this.to.set(f.x, FY + 0.05, f.z));
    p.facing = door === 'fore' ? Math.PI / 2 : Math.PI;
    (this.game as any).camYaw = p.facing + Math.PI;
    this.inside = true;
  }
  leave(door: DoorId = 'fore') {
    const d = DOORS[door];
    goThrough(this.game, this.to.set(d.x - 1.6, PIER_Y + 0.1, d.z)); // `inside` follows in update()
  }

  setVault(open: boolean) { this.vault = open; this.cash.visible = open; for (let i = 0; i < 4; i++) this.stack(i, open); }
  takeStack(i: number) { this.stack(i, false); }
  private stack(i: number, on: boolean) {
    const s = STACKS[i];
    if (on) this.m.makeTranslation(s.x, FY + 0.18, s.z); else this.m.makeScale(0, 0, 0);
    this.cash.setMatrixAt(i, this.m); this.cash.instanceMatrix.needsUpdate = true;
  }

  debug() { return { active: this.inside, visible: this.room.group.visible, inside: this.inside, open: this.open(), vault: this.vault, x: CX, z: CZ }; }

  update(dt: number) {
    const g = this.game, p = g.player.position, boat = (g as any).casinoBoat, it = (g as any).interact;
    // both: a teleport moves the body now and `position` a frame later, and in that frame Swimming pulled the player up through the ceiling
    this.inside = isBelow(p) || isBelow(g.player.body.translation());
    for (const d of this.room.doors) for (const l of d.leaves) l.obj.visible = this.room.group.visible;
    if (boat) boat.hold = this.busy();
    if (this.vault && !this.inside && !this.job()) this.setVault(false);
    const want = this.vault ? 1 : 0;
    if (this.lidT !== want) { this.lidT = want > this.lidT ? Math.min(1, this.lidT + dt / 1.4) : 0; this.lid.rotation.z = this.lidT * this.lidT * (3 - 2 * this.lidT) * 1.75; }
    if (g.player.vehicle || (g as any).dead || !it?.offer) return;
    if (this.inside) { for (const d of this.inDoor) it.offer(d.offer); return; }
    if (p.y < 1 && Math.abs(p.x - 292) < 8 && p.z > 625 && p.z < 690) { for (const l of this.ladders) { l.y = p.y; it.offer(l); } }
    if (Math.abs(p.x - 290) > 12 || p.z < 615 || p.z > 700 || p.y < -2 || !this.open()) return;
    for (const d of this.outDoor) it.offer(d.offer);
  }

  // ------------------------------------------------------------------ set
  private wallU(u0: number, u1: number, v: number, y0 = 0, y1 = H) { // along x
    const r = this.room, w = u1 - u0;
    r.kit.box(X((u0 + u1) / 2), FY + y0, Z(v), w, y1 - y0, 0.16, WALL);
    r.solid(X((u0 + u1) / 2), FY + y0, Z(v), w / 2, (y1 - y0) / 2, 0.08);
  }
  private wallV(v0: number, v1: number, u: number, y0 = 0, y1 = H) { // along z
    const r = this.room, w = v1 - v0;
    r.kit.box(X(u), FY + y0, Z((v0 + v1) / 2), 0.16, y1 - y0, w, WALL);
    r.solid(X(u), FY + y0, Z((v0 + v1) / 2), 0.08, (y1 - y0) / 2, w / 2);
  }
  /** wainscot, brass rail and a row of portholes on the room side of a wall along x */
  private trim(u0: number, u1: number, v: number, n: number, ports: number[]) {
    const k = this.room.kit, w = u1 - u0, x = X((u0 + u1) / 2), z = Z(v) + n * 0.1;
    k.box(x, FY, z, w, 0.95, 0.04, WOOD); k.box(x, FY + 0.95, z, w, 0.06, 0.07, BRASS); k.box(x, FY + H - 0.25, z, w, 0.08, 0.06, BRASS);
    for (const u of ports) { k.box(X(u), FY + 1.5, z, 0.9, 0.9, 0.05, BRASS); k.box(X(u), FY + 1.6, z + n * 0.02, 0.7, 0.7, 0.05, TEAL, 0, 0.55); }
  }

  private stairs(u: number, v: number, du: number, dv: number) { // flight going up from (u, v) towards (du, dv), a lit door at its head
    const k = this.room.kit, along = du !== 0;
    for (let i = 0; i < 6; i++) {
      const o = 0.15 + i * 0.3, h = (i + 1) * 0.24;
      k.box(X(u + du * o), FY, Z(v + dv * o), along ? 0.3 : 2.2, h, along ? 2.2 : 0.3, i % 2 ? CARPET : CARPET_D);
      k.box(X(u + du * (o - 0.14)), FY + h - 0.03, Z(v + dv * (o - 0.14)), along ? 0.03 : 2.2, 0.04, along ? 2.2 : 0.03, BRASS);
    }
    for (const s of [-1.12, 1.12]) k.boxC(X(u + du * 0.9) + (along ? 0 : s), FY + 1.75, Z(v + dv * 0.9) + (along ? s : 0), along ? 2.2 : 0.06, 0.06, along ? 0.06 : 2.2, BRASS, 0, along ? 0 : -dv * 0.67, along ? du * 0.67 : 0);
    k.box(X(u + du * 1.86), FY + 1.44, Z(v + dv * 1.86), along ? 0.06 : 1.3, 1.9, along ? 1.3 : 0.06, CREAM);
    k.box(X(u + du * 1.84), FY + 2.2, Z(v + dv * 1.84), along ? 0.08 : 0.7, 0.6, along ? 0.7 : 0.08, WARM, 0, 1.1);
    this.room.solid(X(u + du * 0.95), FY, Z(v + dv * 0.95), along ? 0.95 : 1.12, 1.4, along ? 1.12 : 0.95);
    this.room.lamp(X(u - du * 0.6), FY + 2.6, Z(v - dv * 0.6), 4);
  }

  private build() {
    const r = this.room, k = r.kit, cu = (U0 + U1) / 2, w = U1 - U0;
    r.fill = 0.26;
    // floors: carpet in a brass-edged check, boards in the corridor, steel in the safe room
    r.solid(X(cu), FY - 0.4, CZ, w / 2 + 0.2, 0.2, V + 0.2);
    for (let i = 0; i < 12; i++) for (let j = 0; j < 8; j++) k.box(X(U0 + 1 + i * 2), FY - 0.05, Z(-V + 1 + j * 2), 2, 0.05, 2, (i + j) % 2 ? CARPET : CARPET_D, 0, 0, 4);
    for (let j = 0; j < 32; j++) k.box(X(11.3), FY - 0.05, Z(-V + 0.25 + j * 0.5), 2.6, 0.05, 0.5, j % 2 ? 0x7a5034 : 0x6c452c, 0, 0, 4);
    for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) {
      k.box(X(13.5 + i * 1.85), FY - 0.05, Z(-6.95 + j * 2.1), 1.85, 0.05, 2.1, (i + j) % 2 ? 0x5c646c : 0x525a62, 0, 0, 4);
      k.box(X(13.5 + i * 1.85), FY - 0.05, Z(1.35 + j * 1.9), 1.85, 0.05, 1.9, (i + j) % 2 ? 0x2f4a52 : 0x284048, 0, 0, 4);
    }
    r.ceiling(X(U0), Z(-V), X(U1), Z(V), FY + H, 0x20262c, false);
    r.solid(X(cu), FY + H, CZ, w / 2 + 0.2, 0.15, V + 0.2);
    // hull walls, partitions, door heads
    this.wallU(U0, U1, -V); this.wallU(U0, U1, V); this.wallV(-V, V, U0); this.wallV(-V, V, U1);
    this.wallV(-V, -5.7, 10); this.wallV(-4.3, V, 10); this.wallV(-5.7, -4.3, 10, 2.3);
    this.wallV(-V, -2.7, 12.6); this.wallV(-1.3, 1.6, 12.6); this.wallV(-2.7, -1.3, 12.6, 2.3); this.wallV(6.4, V, 12.6); this.wallV(1.6, 6.4, 12.6, 2.7);
    this.wallU(12.6, U1, 0.4);
    this.trim(U0, 10, -V, 1, [-12, -9]); this.trim(U0, 10, V, -1, [-12, -10, 5, 8]); this.trim(12.6, U1, V, -1, [14.5, 17, 19]);
    r.door('swing', X(10), FY, Z(-5), 1, 0, 1.4, 2.3, doorMaterial(), 0x7a2a34);
    r.door('swing', X(12.6), FY, Z(-2), 1, 0, 1.4, 2.3, doorMaterial(), 0x4a5a64);
    this.stairs(-12, 5, -1, 0); this.stairs(11.3, 6.1, 0, 1);
    this.buildHall(k);
    this.buildAft(k);
    // hatch lid and the cash that comes up with it
    const lm = mats.std({ color: BRASS, roughness: 0.35, metalness: 0.75 });
    const lid = new THREE.Mesh(new THREE.BoxGeometry(1.8, 0.05, 1.8).translate(0.9, 0.025, 0), lm);
    this.lid.add(lid); this.lid.position.set(X(-2.9), FY + 0.13, CZ); this.lid.name = 'casino-below-hatch'; r.group.add(this.lid);
    this.cash = new THREE.InstancedMesh(new THREE.BoxGeometry(0.7, 0.32, 0.45), mats.std({ color: 0x4f8f5a, roughness: 0.7, emissive: 0x1f6a34, emissiveIntensity: 0.4 }), 4);
    this.cash.name = 'casino-below-cash'; this.cash.frustumCulled = false; r.group.add(this.cash);
    this.setVault(false);
    r.finish(new THREE.Vector3(X(U0), FY, Z(-V)), new THREE.Vector3(X(U1), FY + H, Z(V)), { x: X(-3), y: FY, z: Z(-7.35), yaw: 0 });
    INTERIORS[INTERIORS.length - 1].windows = new Float32Array(0); // both doors lead from room to room: nothing outdoors to draw behind them
    this.buildPier();
  }

  private buildHall(k: DressKit) {
    const r = this.room;
    // dance floor 8 x 7 with the vault hatch in its middle
    k.box(X(-2), FY, CZ, 8.3, 0.03, 7.3, BRASS);
    for (let i = 0; i < 8; i++) for (let j = 0; j < 7; j++) {
      const c = [PINK, TEAL, 0x8a5aff, WARM][(i * 2 + j * 3) % 4];
      k.box(X(-5.5 + i), FY + 0.03, Z(-3 + j), 0.94, 0.02, 0.94, c, 0, 0.22 + 0.16 * ((i + j) % 3));
    }
    for (const s of [-1, 1]) { k.box(X(-2 + s * 0.95), FY + 0.05, CZ, 0.1, 0.08, 2, BRASS); k.box(X(-2), FY + 0.05, Z(s * 0.95), 2, 0.08, 0.1, BRASS); }
    k.box(X(-2), FY + 0.05, CZ, 1.8, 0.01, 1.8, 0x0c0e12);
    for (let i = 0; i < 4; i++) for (let j = 0; j < 3; j++) k.box(X(-2.6 + i * 0.4), FY + 0.06, Z(-0.45 + j * 0.45), 0.32, 0.05, 0.2, 0xffcf4a, 0, 0.7);
    // light ring over the floor
    for (let i = 0; i < 16; i++) { const a = (i / 16) * Math.PI * 2; k.boxC(X(-2 + Math.cos(a) * 2.6), FY + H - 0.22, Z(Math.sin(a) * 2.6), 1.04, 0.1, 0.1, i % 2 ? PINK : WARM, -a + Math.PI / 2, 0, 0, 1.2); }
    r.lamp(X(-2), FY + H - 0.4, CZ, 7);
    // bar on the north wall
    k.box(X(-3), FY, Z(-6.55), 7, 1.05, 0.7, WOOD); k.box(X(-3), FY + 1.05, Z(-6.55), 7.2, 0.06, 0.9, WOOD_D); k.box(X(-3), FY + 0.2, Z(-6.17), 7, 0.05, 0.05, BRASS);
    r.solid(X(-3), FY, Z(-6.55), 3.5, 0.55, 0.38);
    k.box(X(-3), FY + 1.2, Z(-7.82), 6.6, 1.4, 0.05, WARM, 0, 0.55);
    for (let s = 0; s < 3; s++) {
      k.box(X(-3), FY + 1.2 + s * 0.5, Z(-7.7), 6.8, 0.04, 0.3, WOOD_D);
      for (let i = 0; i < 16; i++) k.prism(X(-6.1 + i * 0.41), FY + 1.24 + s * 0.5, Z(-7.68), 0.055, 0.28 + ((i * 7 + s) % 3) * 0.04, [0x3a7a4a, 0x9a4a22, 0xc9d2da, 0x7a2a34, 0xd8a43a][(i + s * 2) % 5], 6, 0.15);
    }
    for (let i = 0; i < 6; i++) { const u = -5.8 + i * 1.12; k.prism(X(u), FY, Z(-5.7), 0.05, 0.68, STEEL, 6); k.prism(X(u), FY + 0.68, Z(-5.7), 0.2, 0.08, 0x7a2a34, 10); if (i === 1 || i === 4) r.seat(X(u), FY, Z(-5.7), Math.PI); }
    for (const u of [-4.8, -1.2]) r.pendant(X(u), FY + H, Z(-6.4), 0.7, BRASS, 3.6);
    // four card tables
    for (const [u, v] of [[-10, -3], [-10, 1.2], [6.2, -2], [6.2, 3]]) {
      k.prism(X(u), FY, Z(v), 0.4, 0.74, WOOD_D, 8); k.prism(X(u), FY + 0.74, Z(v), 1.15, 0.08, WOOD, 16); k.prism(X(u), FY + 0.82, Z(v), 1.02, 0.015, FELT, 16);
      for (let i = 0; i < 5; i++) k.boxC(X(u - 0.5 + i * 0.25), FY + 0.845, Z(v + 0.3), 0.14, 0.006, 0.2, CREAM, i * 0.2);
      for (let i = 0; i < 4; i++) k.prism(X(u - 0.4 + i * 0.22), FY + 0.835, Z(v - 0.35), 0.06, 0.04 + 0.03 * (i % 3), [0xd23a3a, 0x2a6ad2, 0xe8e0cc, 0x222428][i], 8);
      r.solid(X(u), FY, Z(v), 0.85, 0.42, 0.85);
      r.pendant(X(u), FY + H, Z(v), 0.95, FELT, 3.8);
    }
    // slots along the south wall, Corva's brass cabinet beside them
    for (let i = 0; i < 6; i++) {
      const x = X(-9 + i * 0.95), z = Z(7.45);
      k.box(x, FY, z, 0.72, 1.55, 0.7, [0x7a1f3a, 0x1f4a7a][i % 2]); k.box(x, FY + 0.95, z - 0.36, 0.56, 0.4, 0.03, [PINK, WARM, TEAL][i % 3], 0, 1.1); k.box(x, FY + 0.72, z - 0.42, 0.6, 0.06, 0.16, BRASS); k.box(x, FY + 1.55, z, 0.5, 0.2, 0.4, WARM, 0, 1.2);
    }
    r.solid(X(-6.62), FY, Z(7.45), 2.75, 0.85, 0.36);
    k.box(X(1), FY, Z(7.5), 1.7, 1.9, 0.6, WOOD_D); for (const s of [-0.42, 0.42]) { k.box(X(1 + s), FY + 0.12, Z(7.18), 0.78, 1.65, 0.05, WOOD); k.box(X(1 + s * 0.2), FY + 0.95, Z(7.14), 0.05, 0.25, 0.04, BRASS); }
    k.box(X(1), FY + 1.9, Z(7.5), 1.85, 0.08, 0.7, BRASS); k.box(X(1), FY + 1.98, Z(7.45), 0.5, 0.12, 0.35, 0x6a2030);
    r.solid(X(1), FY, Z(7.5), 0.86, 1, 0.32); r.lamp(X(1), FY + 2.6, Z(6.4), 3.6);
    r.look(X(-4.6), FY, Z(-1.2), 0.8); r.look(X(0.6), FY, Z(1.4), -2.2); r.look(X(-4.4), FY, Z(2.1), 2); r.look(X(0.9), FY, Z(-1.9), -0.9);
  }

  private buildAft(k: DressKit) {
    const r = this.room;
    // corridor: handrail, cabin doors, wall lamps
    for (const s of [-1, 1]) k.box(X(11.3 + s * 1.18), FY + 0.95, Z(s < 0 ? 1.9 : -6), 0.05, 0.06, s < 0 ? 11 : 3.4, BRASS);
    for (const v of [-1.6, 1.4, 4]) { k.box(X(10.11), FY, Z(v), 0.06, 2.15, 1, 0x7a2a34); k.box(X(10.16), FY + 1.02, Z(v + 0.38), 0.05, 0.05, 0.12, BRASS); k.box(X(10.15), FY + 1.55, Z(v), 0.02, 0.16, 0.22, BRASS, 0, 0.2); }
    for (const v of [-4.4, 1.6]) r.panel(X(11.3), FY + H, Z(v), 0.5, 1.6, 4.2);
    // Wren's safe room: the big round vault door, desk, locked drawers, shelves
    const vx = X(16.3), vz = Z(-7.86);
    k.box(vx, FY, vz, 3, 2.9, 0.08, STEEL);
    for (let i = 0; i < 12; i++) { const a = (i / 12) * Math.PI * 2; k.boxC(vx + Math.cos(a) * 1.05, FY + 1.45 + Math.sin(a) * 1.05, vz + 0.1, 0.58, 0.24, 0.14, 0x3c444c, 0, 0, a + Math.PI / 2); k.boxC(vx + Math.cos(a) * 1.05, FY + 1.45 + Math.sin(a) * 1.05, vz + 0.19, 0.09, 0.09, 0.05, BRASS, 0, 0, a); }
    k.boxC(vx, FY + 1.45, vz + 0.08, 1.7, 1.7, 0.1, 0x7c868e); k.boxC(vx, FY + 1.45, vz + 0.08, 1.7, 1.7, 0.1, 0x7c868e, 0, 0, Math.PI / 4);
    for (let i = 0; i < 3; i++) k.boxC(vx, FY + 1.45, vz + 0.2, 0.95, 0.07, 0.07, BRASS, 0, 0, (i / 3) * Math.PI);
    k.box(X(16.5), FY, Z(-5.5), 2.2, 0.76, 0.9, WOOD); k.box(X(16.5), FY + 0.76, Z(-5.5), 2.3, 0.05, 1, WOOD_D); r.solid(X(16.5), FY, Z(-5.5), 1.12, 0.42, 0.48);
    for (const [u, v, a] of [[16, -5.4, 0.2], [16.5, -5.6, -0.15], [17.1, -5.4, 0.4]]) k.boxC(X(u), FY + 0.82, Z(v), 0.3, 0.012, 0.42, CREAM, a);
    k.prism(X(17.35), FY + 0.81, Z(-5.75), 0.04, 0.36, BRASS, 6); k.box(X(17.35), FY + 1.17, Z(-5.75), 0.36, 0.1, 0.2, 0x2f7a52, 0, 0.8);
    for (let j = 0; j < 4; j++) { k.box(X(19.65), FY + j * 0.36, Z(-3.4), 0.56, 0.34, 2.4, 0x56606a); for (let i = 0; i < 3; i++) k.box(X(19.34), FY + 0.15 + j * 0.36, Z(-4.15 + i * 0.75), 0.04, 0.05, 0.24, BRASS); }
    r.solid(X(19.65), FY, Z(-3.4), 0.3, 0.74, 1.2);
    for (let s = 0; s < 3; s++) { k.box(X(14.6), FY + 0.9 + s * 0.6, Z(0.16), 3, 0.04, 0.34, WOOD_D); for (let i = 0; i < 9; i++) k.box(X(13.3 + i * 0.32), FY + 0.94 + s * 0.6, Z(0.16), 0.2, 0.3 + (i % 3) * 0.05, 0.24, [0x7a2a34, 0x2f5a6a, 0x8a7a4a, 0x3a5a3a][(i + s) % 4]); }
    r.panel(X(15), FY + H, Z(-4), 1.4, 0.7, 4.8); r.panel(X(18), FY + H, Z(-4), 1.4, 0.7, 4.8);
    // crew lounge: the manifest board, a table with the third page, sofa
    k.box(X(19.86), FY + 0.9, Z(4.2), 0.06, 1.5, 5.4, 0x8a5a34); k.box(X(19.84), FY + 2.4, Z(4.2), 0.1, 0.07, 5.5, BRASS); k.box(X(19.84), FY + 0.85, Z(4.2), 0.1, 0.07, 5.5, BRASS);
    for (let i = 0; i < 14; i++) k.boxC(X(19.81), FY + 1.3 + (i % 2) * 0.62, Z(1.9 + i * 0.35), 0.02, 0.42, 0.28, i === 1 || i === 12 ? 0xfff6c8 : CREAM, 0, (i % 3 - 1) * 0.06, 0, i === 1 || i === 12 ? 0.5 : 0);
    k.prism(X(15), FY, Z(3.2), 0.08, 0.7, STEEL, 6); k.prism(X(15), FY + 0.7, Z(3.2), 0.6, 0.05, WOOD, 12); k.boxC(X(15), FY + 0.76, Z(3.3), 0.3, 0.012, 0.42, 0xfff6c8, 0.3, 0, 0, 0.4); r.solid(X(15), FY, Z(3.2), 0.4, 0.37, 0.4);
    k.box(X(16), FY, Z(7.3), 3.4, 0.42, 0.95, 0x2f5a6a); k.box(X(16), FY + 0.42, Z(7.68), 3.4, 0.5, 0.2, 0x2f5a6a); r.solid(X(16), FY, Z(7.35), 1.7, 0.45, 0.5);
    r.panel(X(15), FY + H, Z(4), 1.4, 0.7, 4.6); r.panel(X(18.2), FY + H, Z(4), 1.4, 0.7, 4.6);
  }

  /** the two deck houses on the pier (always there, one small mesh) */
  private buildPier() {
    const k = new DressKit(100000);
    for (const id of ['fore', 'aft'] as DoorId[]) {
      const d = DOORS[id], x = d.x + 0.9, y = PIER_Y;
      k.box(x, y, d.z, 1.1, 2.5, 2.2, 0xe8e4d8); k.box(x, y + 2.5, d.z, 1.4, 0.12, 2.5, 0x7a1f3a); k.box(x, y, d.z, 1.14, 0.3, 2.24, WALL_D);
      k.box(x - 0.57, y, d.z, 0.05, 2.1, 1.2, WOOD); k.box(x - 0.6, y + 1.2, d.z, 0.04, 0.6, 0.6, WARM, 0, 1.1); k.box(x - 0.62, y + 1, d.z + 0.45, 0.06, 0.06, 0.14, BRASS);
      for (const s of [-0.66, 0.66]) k.box(x - 0.58, y, d.z + s, 0.07, 2.2, 0.1, BRASS);
      k.box(x - 0.6, y + 2.2, d.z, 0.06, 0.24, 1.6, 0xffd76a, 0, 1.3);
      this.room.solid(x, y, d.z, 0.55, 1.25, 1.1);
    }
    for (const l of LADDERS) { // steel ladder from the water up over the edge
      for (const s of [-0.32, 0.32]) { k.box(l.x + 0.1, -1.4, l.z + s, 0.07, 4.3, 0.07, 0xf2c230); k.box(l.x - 0.12, PIER_Y + 0.83, l.z + s, 0.5, 0.07, 0.07, 0xf2c230); }
      for (let i = 0; i < 10; i++) k.box(l.x + 0.1, -1.1 + i * 0.32, l.z, 0.06, 0.05, 0.62, 0xc8ccd0);
    }
    k.flush(this.room.ext, 'casino-below-doors', sharedDressMaterial(), 320, true);
  }
}

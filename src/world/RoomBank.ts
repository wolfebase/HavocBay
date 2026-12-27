/**
 * Midtown Bank at (-41, 41): glass-and-steel north front, bronze vault arch,
 * north door at (-41, 33) facing -z, teller hall, guard, cameras, ATM and vault.
 * Counterweight Lift: a stack only counts while the counterweight descends
 * (shutter rising); lifting on a rising weight costs 10 s. 6 clean lifts pay
 * PAY.job. Hold E on the vault keypad for 5 s to crack it (alarm, 3 stars).
 * Hidden beyond 600 m.
 */
import { mats } from '../render/Mats';
import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import type { Game, System } from '../core/Game';
import { DressKit, sharedDressMaterial } from './DressKit';
import { CharacterModel, MODELS, randomLook, type Look } from '../entities/CharacterModel';
import { props } from '../render/PropKit';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from '../systems/Bank';
import { charge } from '../core/Wallet';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';

const CX = -41, CZ = 41;
const W = 16, D = 12, FY = 0.18, H = 4.2;
// the vault is a room in the north-east corner of the hall (u 2.7..8, v -6..-3): behind the north wall stands a solid tower
const VAULT_X = 5.3, VAULT_V = -3, VAULT_W0 = 2.7; // door centre, door wall line, west wall of the vault
const KEYPAD_X = 3.35;
const CRACK_TIME = 5, STACK_VALUE = 250, MAX_STACKS = 5;
const MARBLE = 0xe8e2d2, MARBLE_D = 0xcac0a8, GOLD = 0xc9a227, GREEN = 0x1f6b4a, DARK = 0x23252a, WOOD = 0x6a4630, RED = 0xa02028;
// The whole bank uses only these three shared looks plus the one glowMat below.
const STEEL = mats.std({ color: 0x5a5e64, roughness: 0.45, metalness: 0.8 });
const GOLDM = mats.std({ color: 0xc9a227, roughness: 0.35, metalness: 0.8 });
const GLASSM = mats.std({ color: 0x6aa0c8, roughness: 0.1, metalness: 0.2, transparent: true, opacity: 0.45 });
const RUN_S = 90, CLEAN_NEEDED = 6;

export class RoomBank implements System {
  static anchor = { x: CX, z: CZ, r: 55 };
  private group = new THREE.Group();
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private shutter = new THREE.Group();
  private shutterOpen = 1;
  private shutterClock = 0;
  private cwGroup = new THREE.Group();
  private cwBlock = new THREE.Group();
  private cwCable: THREE.Mesh | null = null;
  private cwY = 3.05;
  private descending = true;
  private run = false;
  private runT = 0;
  private clean = 0;
  private ring!: InstHandle;
  private propObjs: THREE.Object3D[] = [];
  private car: Vehicle | null = null;
  private blip = { x: CX, z: CZ, color: '#ffd76a', size: 8 };
  private light = new THREE.PointLight(0xffe8c0, 0, 18, 1.6);
  private doorPivot = new THREE.Group();
  private doorCol!: RAPIER.Collider;
  private doorOpen = 0;
  private vaultPivot = new THREE.Group();
  private vaultCol!: RAPIER.Collider;
  private vaultOpen = 0;
  private vaultTarget = 0;
  private glowMat = mats.unique({ color: 0x3a2a08, emissive: 0xffb020, emissiveIntensity: 1.2, roughness: 0.4 });
  private cams: { pivot: THREE.Group; head: THREE.Mesh; phase: number }[] = [];
  private stacks: THREE.Mesh[] = [];
  private stackTaken: boolean[] = [];
  private people: CharacterModel[] = [];
  private guard!: CharacterModel;
  private gPos = new THREE.Vector3(CX + 2.2, FY, CZ + 3.6);
  private gTo = new THREE.Vector3(CX + 2.2, FY, CZ - 2.2);
  private gDir = 1;
  private queue: { m: CharacterModel; pos: THREE.Vector3; speed: number }[] = [];
  private visible = false;
  private disposed = false;
  private cols: RAPIER.Collider[] = [];
  private cracking = 0;
  private heist = false;
  private job = false;
  private heists = 0;
  private grabbed = 0;
  private withdrawCd = 0;

  constructor(private game: Game) {
    (game as any).bankRoom = this; // game.bank is the money system (systems/Bank.ts)
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.hud.style.display = 'none';
    game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.endRun(false); });
    this.build();
    this.buildPeople();
    this.light.position.set(CX, FY + H - 0.4, CZ);
    this.group.add(this.light);
    this.ring = inst.add('ring', { x: this.X(-W / 2 - 1.2), y: 0.06, z: CZ, scale: 2.5, color: 0xffb020, owner: this.group });
    try {
      const kind = 'sedan' in VEHICLE_SPECS ? 'sedan' : 'sedan';
      this.car = game.spawnVehicle(kind, new THREE.Vector3(CX, 0.9, 6.5), Math.PI / 2, 0xb08d2e);
      this.car.input.handbrake = true;
    } catch { this.car = null; }
    this.group.visible = false;
    this.game.gfx.scene.add(this.group);
  }

  busy() { return this.run || this.heist; }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  debug() {
    const p = this.game.player.position;
    return {
      active: this.visible, visible: this.visible, x: CX, z: CZ,
      doorOpen: +this.doorOpen.toFixed(2), vaultOpen: +this.vaultOpen.toFixed(2),
      heist: this.heist, heists: this.heists, grabbed: this.grabbed, stacksLeft: this.stackTaken.filter((t) => !t).length,
      cracking: +this.cracking.toFixed(2), cameras: this.cams.length, people: this.people.length,
      shutterOpen: +this.shutterOpen.toFixed(2), counterweightY: +this.cwY.toFixed(2), descending: this.descending, run: this.run, clean: this.clean, runT: Math.ceil(this.runT),
      playerDist: +Math.hypot(p.x - CX, p.z - CZ).toFixed(1), tod: +this.game.gfx.timeOfDay.toFixed(2),
    };
  }

  private X(u: number) { return CX + u; }
  private Z(v: number) { return CZ + v; }
  private solid(x: number, y: number, z: number, hx: number, hy: number, hz: number) {
    const c = this.game.world.createCollider(RAPIER.ColliderDesc.cuboid(hx, hy, hz).setTranslation(x, y + hy, z).setFriction(0.8));
    this.cols.push(c); return c;
  }

  private walkDispose(o: THREE.Object3D, skip: Set<THREE.Object3D>, seenG: Set<THREE.BufferGeometry>, seenM: Set<THREE.Material>) {
    if (skip.has(o)) return;
    const anyO = o as any;
    if (anyO.geometry && !seenG.has(anyO.geometry)) { seenG.add(anyO.geometry); anyO.geometry.dispose(); }
    const mlist = Array.isArray(anyO.material) ? anyO.material : anyO.material ? [anyO.material] : [];
    for (const m of mlist as THREE.Material[]) {
      if (seenM.has(m) || (m.userData as any)?.sharedMat || m === sharedDressMaterial()) continue;
      seenM.add(m);
      for (const k in m) { const v = (m as any)[k]; if (v?.isTexture && v.isCanvasTexture) v.dispose(); }
      m.dispose();
    }
    if (anyO.isInstancedMesh) anyO.dispose();
    for (const child of [...o.children]) this.walkDispose(child, skip, seenG, seenM);
  }

  dispose() {
    if (this.disposed) return; this.disposed = true;
    this.run = false;
    this.hud?.remove(); this.hud = null;
    this.ring?.remove();
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) { try { this.game.removeVehicle(this.car); } catch { /* gone */ } }
    this.car = null;
    delete (this.game as any).bankRoom;
    this.game.gfx.scene.remove(this.group);
    const skip = new Set<THREE.Object3D>([...this.people.map((m) => m.object), ...this.propObjs]);
    this.walkDispose(this.group, skip, new Set(), new Set());
    this.glowMat.dispose();
    for (const c of this.cols) { try { this.game.world.removeCollider(c, false); } catch { /* already gone */ } }
    this.cols.length = 0;
  }

  private build() {
    const k = new DressKit(256);
    // base + checker marble floor (dark / light with gold inlay border)
    k.box(CX, FY - 0.12, CZ, W + 0.6, 0.12, D + 0.6, 0x8a8a86);
    for (let i = 0; i < 32; i++) for (let j = 0; j < 24; j++) {
      const edge = i < 1 || j < 1 || i >= 31 || j >= 23;
      k.box(this.X(-W / 2 + 0.25 + i * 0.5), FY, this.Z(-D / 2 + 0.25 + j * 0.5), 0.5, 0.02, 0.5, edge ? GOLD : (i + j) % 2 ? MARBLE : MARBLE_D, 0, 0, 2);
    }
    // shell: north wall with a 3 m door gap at x -42.5..-39.5 (door -41, 33, facing -z),
    // solid south and west walls
    k.box(this.X(-45.75), FY, this.Z(-D / 2), 6.5, H, 0.15, MARBLE); // north, west of door
    k.box(this.X(-36.25), FY, this.Z(-D / 2), 6.5, H, 0.15, MARBLE); // north, east of door
    k.box(CX, FY + 2.6, this.Z(-D / 2), 3, H - 2.6, 0.15, MARBLE); // north door lintel
    k.box(this.X(W / 2), FY, CZ, 0.15, H, D, MARBLE); // east side
    k.box(this.X(-W / 2), FY, CZ, 0.15, H, D, MARBLE); // west wall, fully closed
    k.box(CX, FY, this.Z(D / 2), W, H, 0.15, MARBLE); // south wall, fully closed
    for (const s of [-1, 1]) { // north door sill / header trim
      k.box(CX, s < 0 ? FY + 1.05 : FY + 2.45, this.Z(-D / 2 - 0.08), 3.2, 0.06, 0.1, GOLD);
    }
    // roof, cornice and 2 visual storeys above so it reads as a bank building
    k.box(CX, FY + H, CZ, W + 0.3, 0.12, D + 0.3, 0x3a3a40);
    for (const s of [-1, 1]) { k.box(this.X(s * (W / 2 + 0.06)), FY + H + 0.12, CZ, 0.2, 0.45, D + 0.3, GOLD); k.box(CX, FY + H + 0.12, this.Z(s * (D / 2 + 0.06)), W + 0.3, 0.45, 0.2, GOLD); }
    for (let f = 0; f < 2; f++) {
      const y = FY + H + 0.3 + f * 3.2;
      for (const s of [-1, 1]) { k.box(this.X(s * W / 2), y, CZ, 0.12, 3.2, D, 0x9aa4ac); k.box(CX, y, this.Z(s * D / 2), W, 3.2, 0.12, 0x9aa4ac); }
      for (let i = 0; i < 6; i++) { const x = this.X(-6 + i * 2.4); k.box(x, y + 1.2, this.Z(D / 2 - 0.06), 1.3, 1.4, 0.03, i % 2 ? 0xffd9a0 : 0x24303a, 0, i % 3 === 0 ? 1.6 : 0); k.box(x, y + 1.2, this.Z(-D / 2 + 0.06), 1.3, 1.4, 0.03, 0x24303a); }
    }
    k.box(CX, FY + H + 6.9, CZ, W + 0.5, 0.2, D + 0.5, 0x3a3a40);
    // teller counter (north-west), 3 stations, glass screens + monitors
    for (let i = 0; i < 3; i++) {
      const x = this.X(-5.2 + i * 3.1); // shifted east: 1.35 m clear of the west wall, door-to-keypad lane stays open
      k.box(x, FY, this.Z(-3.1), 2.9, 1.05, 0.7, GREEN);
      k.box(x, FY + 1.05, this.Z(-3.1), 3.0, 0.05, 0.8, GOLD);
      k.box(x, FY + 1.1, this.Z(-3.45), 2.2, 0.9, 0.03, 0x9ab8c4, 0, 0.4);
      k.box(x + 0.7, FY + 1.08, this.Z(-3.3), 0.34, 0.26, 0.02, 0x101418, 0, 1.2);
      k.prism(x - 0.7, FY + 1.1, this.Z(-3.3), 0.12, 0.1, 0xf2c230, 8);
      this.solid(x, FY, this.Z(-3.1), 1.45, 0.53, 0.36);
    }
    // queue rails: posts + red velvet ropes along the customer lane
    for (let i = 0; i <= 6; i++) { const x = this.X(-6.4 + i * 1.28); k.prism(x, FY, this.Z(-1.1), 0.035, 0.95, GOLD, 8); k.prism(x, FY + 0.95, this.Z(-1.1), 0.06, 0.04, RED, 8); }
    k.box(this.X(-2.4), FY + 0.85, this.Z(-1.1), 7.6, 0.02, 0.02, RED);
    // marble columns, benches, planters, info board, ATM
    for (const [u, v] of [[4.2, 0.4], [-1.2, 2.6], [-6.8, -4.9]] as [number, number][]) {
      k.prism(this.X(u), FY, this.Z(v), 0.3, H, MARBLE_D, 10); k.prism(this.X(u), FY + H - 0.25, this.Z(v), 0.42, 0.25, GOLD, 10);
      this.solid(this.X(u), FY, this.Z(v), 0.3, H / 2, 0.3);
    }
    for (const v of [1.4, 3.2]) { k.box(this.X(5.6), FY, this.Z(v), 2.6, 0.42, 0.8, WOOD); k.box(this.X(5.6), FY + 0.42, this.Z(v), 2.7, 0.05, 0.85, GOLD); this.solid(this.X(5.6), FY, this.Z(v), 1.3, 0.22, 0.4); }
    for (const [u, v] of [[-6.8, 4.6], [6.8, 4.6]] as [number, number][]) { k.box(this.X(u), FY, this.Z(v), 0.9, 0.55, 0.9, MARBLE_D); k.lump(this.X(u), FY + 0.55, this.Z(v), 0.4, 0.5, 0.4, 0x3a7a34, 0, 0); this.solid(this.X(u), FY, this.Z(v), 0.45, 0.28, 0.45); }
    k.box(this.X(1.8), FY + 1.7, this.Z(D / 2 - 0.25), 2.2, 1.5, 0.05, DARK); k.box(this.X(1.8), FY + 1.7, this.Z(D / 2 - 0.3), 2.0, 1.3, 0.02, 0xffd76a, 0, 1.0); // info board against the south wall, out of the west-door lane
    const atm = new THREE.Mesh(new THREE.BoxGeometry(0.8, 1.7, 0.5), STEEL);
    atm.position.set(this.X(7.3), FY + 0.85, this.Z(0.6)); this.group.add(atm);
    const atmScr = new THREE.Mesh(new THREE.PlaneGeometry(0.6, 0.8), this.glowMat);
    atmScr.position.set(this.X(7.3) - 0.26, FY + 1.15, this.Z(0.6)); atmScr.rotation.y = -Math.PI / 2; this.group.add(atmScr);
    this.solid(this.X(7.3), FY, this.Z(0.6), 0.4, 0.85, 0.25);
    // hanging lamps + ceiling panels (glow at night)
    for (const [u, v] of [[-4, -0.5], [-1, -0.5], [2, -0.5], [5, -0.5], [-4, 2.8], [0, 2.8], [4, 2.8]] as [number, number][]) {
      k.box(this.X(u), FY + H - 0.4, this.Z(v), 0.015, 0.4, 0.015, DARK);
      k.prism(this.X(u), FY + H - 0.6, this.Z(v), 0.22, 0.24, GOLD, 10);
      k.lump(this.X(u), FY + H - 0.75, this.Z(v), 0.09, 0.09, 0.09, 0xfff0d0, 0, 1.8);
    }
    // vault room: steel lining, door wall with a 2.6 m gap, deposit boxes, a low table with the cash in full view
    const vz = this.Z(VAULT_V), vd = D / 2 + VAULT_V, vc = this.Z(-D / 2 + vd / 2), v0 = VAULT_W0, v1 = W / 2;
    const jl = VAULT_X - 1.3 - v0, jr = v1 - VAULT_X - 1.3;
    k.box(this.X(v0), FY, vc, 0.15, H, vd, MARBLE);
    k.box(this.X(v0 + jl / 2), FY, vz, jl, H, 0.15, MARBLE); k.box(this.X(v1 - jr / 2), FY, vz, jr, H, 0.15, MARBLE);
    k.box(this.X(VAULT_X), FY + 2.7, vz, 2.6, H - 2.7, 0.15, MARBLE);
    for (const s of [-1, 1]) k.box(this.X(VAULT_X + s * 1.36), FY, vz + 0.09, 0.12, 2.76, 0.05, GOLD);
    k.box(this.X(VAULT_X), FY + 2.7, vz + 0.09, 2.84, 0.1, 0.05, GOLD);
    k.box(this.X((v0 + v1) / 2), FY + 0.021, vc, v1 - v0 - 0.15, 0.01, vd - 0.15, 0x6a6a6e, 0, 0, 4);
    k.box(this.X(v0 + 0.1), FY, vc, 0.04, H, vd - 0.15, 0x4a4e56); k.box(this.X(v1 - 0.1), FY, vc, 0.04, H, vd - 0.15, 0x4a4e56);
    k.box(this.X((v0 + v1) / 2), FY, this.Z(-D / 2 + 0.1), v1 - v0 - 0.15, H, 0.04, 0x4a4e56);
    for (let i = 0; i < 9; i++) for (let j = 0; j < 5; j++) { // deposit boxes on the back wall
      const x = this.X(v0 + 0.45 + i * 0.55), y = FY + 1.0 + j * 0.34;
      k.box(x, y, this.Z(-D / 2 + 0.14), 0.5, 0.3, 0.05, (i + j) % 3 ? 0x8a929a : 0x9aa2aa); k.box(x + 0.14, y + 0.13, this.Z(-D / 2 + 0.175), 0.06, 0.05, 0.02, GOLD);
    }
    k.box(this.X(VAULT_X), FY, this.Z(-5.2), 3, 0.7, 0.7, 0x3a3a3e); k.box(this.X(VAULT_X), FY + 0.7, this.Z(-5.2), 3.1, 0.04, 0.8, GOLD);
    k.box(this.X(VAULT_X), FY + H - 0.1, vc, 2.4, 0.05, 0.4, 0xf4f8ff, 0, 1.4); // strip light
    this.solid(this.X(v0), FY, vc, 0.08, H / 2, vd / 2);
    this.solid(this.X(v0 + jl / 2), FY, vz, jl / 2, H / 2, 0.08); this.solid(this.X(v1 - jr / 2), FY, vz, jr / 2, H / 2, 0.08);
    this.solid(this.X(VAULT_X), FY + 2.7, vz, 1.3, (H - 2.7) / 2, 0.08);
    this.solid(this.X(VAULT_X), FY, this.Z(-5.2), 1.5, 0.37, 0.4);
    // glass display cases under the info board
    k.box(this.X(1.8), FY, this.Z(4.9), 2.6, 0.7, 0.7, WOOD); k.box(this.X(1.8), FY + 0.7, this.Z(4.9), 2.5, 0.35, 0.6, 0x9ab8c4, 0, 0.35); k.box(this.X(1.8), FY + 1.05, this.Z(4.9), 2.6, 0.04, 0.7, GOLD);
    for (let i = 0; i < 4; i++) k.lump(this.X(0.9 + i * 0.6), FY + 1.09, this.Z(4.9), 0.12, 0.08, 0.12, i % 2 ? 0x57e6ff : GOLD, i, 0.5);
    this.solid(this.X(1.8), FY, this.Z(4.9), 1.3, 0.55, 0.36);
    // shell colliders + entrance door leaf (north door, hinge at west jamb -42.5, 35)
    this.solid(this.X(-45.75), FY, this.Z(-D / 2), 3.25, H / 2, 0.08); // north, west of door
    this.solid(this.X(-36.25), FY, this.Z(-D / 2), 3.25, H / 2, 0.08); // north, east of door
    this.solid(CX, FY + 2.6, this.Z(-D / 2), 1.5, (H - 2.6) / 2, 0.08); // north door lintel
    this.solid(this.X(W / 2), FY, CZ, 0.08, H / 2, D / 2); // east side
    this.solid(this.X(-W / 2), FY, CZ, 0.08, H / 2, D / 2); // west wall, fully closed
    this.solid(CX, FY, this.Z(D / 2), W / 2, H / 2, 0.08); // south wall, fully closed
    const dg = new THREE.BoxGeometry(3, 2.58, 0.05).translate(1.5, 1.29, 0); // leaf runs +x from the west jamb
    this.doorPivot.add(new THREE.Mesh(dg, GOLDM));
    this.doorPivot.position.set(CX - 1.5, FY, this.Z(-D / 2));
    this.group.add(this.doorPivot);
    this.doorCol = this.solid(CX, FY, this.Z(-D / 2), 1.5, 1.3, 0.06);
    // vault door: steel disc with wheel, hinged at the west jamb, swings into the vault
    const vg = new THREE.Group();
    const disc = new THREE.Mesh(new THREE.CylinderGeometry(1.28, 1.28, 0.12, 24), STEEL);
    disc.rotation.x = Math.PI / 2; disc.position.set(1.3, 1.35, 0); vg.add(disc);
    const wheel = new THREE.Mesh(new THREE.TorusGeometry(0.42, 0.06, 8, 20), GOLDM);
    wheel.position.set(1.3, 1.35, 0.12); vg.add(wheel);
    const hub = new THREE.Mesh(new THREE.SphereGeometry(0.16, 12, 10), this.glowMat);
    hub.position.set(1.3, 1.35, 0.16); vg.add(hub);
    this.vaultPivot.add(vg);
    this.vaultPivot.position.set(this.X(VAULT_X - 1.3), FY, vz);
    this.group.add(this.vaultPivot);
    this.vaultCol = this.solid(this.X(VAULT_X), FY, vz, 1.3, 1.35, 0.07);
    // keypad beside the vault door (live so cracking can flash it red)
    const key = new THREE.Mesh(new THREE.BoxGeometry(0.22, 0.34, 0.06), this.glowMat);
    key.position.set(this.X(KEYPAD_X), FY + 1.35, vz + 0.11); this.group.add(key);
    // 5 cash stacks on the vault table (live meshes, hidden one by one)
    for (let i = 0; i < MAX_STACKS; i++) {
      const m = new THREE.Mesh(new THREE.BoxGeometry(0.45, 0.22, 0.32), GOLDM);
      m.position.set(this.X(VAULT_X - 1.1 + i * 0.55), FY + 0.85, this.Z(-5.15));
      m.rotation.y = (i % 2 ? 0.2 : -0.15);
      this.group.add(m); this.stacks.push(m);
    }
    // security cameras: ceiling / wall mounts, swivelling heads
    const spots: [number, number, number, number][] = [[-6, FY + H - 0.3, -4.5, Math.PI], [7.4, FY + H - 0.3, -2.4, Math.PI], [-6, FY + H - 0.3, 4.5, 0], [6, FY + H - 0.3, 4.5, 0]];
    for (let i = 0; i < spots.length; i++) {
      const [x, y, z, yaw] = [this.X(spots[i][0]), spots[i][1], this.Z(spots[i][2]), spots[i][3]];
      const pivot = new THREE.Group(); pivot.position.set(x, y, z); pivot.rotation.y = yaw;
      const mount = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.14, 0.3), STEEL);
      mount.position.z = 0.12; pivot.add(mount);
      const head = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.16, 0.42), GLASSM);
      head.position.z = 0.45; pivot.add(head);
      const lens = new THREE.Mesh(new THREE.SphereGeometry(0.05, 8, 8), this.glowMat);
      lens.position.set(0, 0, 0.68); pivot.add(lens);
      this.group.add(pivot);
      this.cams.push({ pivot, head, phase: i * 1.7 });
    }
    k.flush(this.group, 'bank', sharedDressMaterial(), 420, true);
    // north front: glass panes, steel mullions and a bronze vault arch over the door
    const nFrontZ = this.Z(-D / 2) - 0.12;
    for (const px of [-47.5, -44.7, -37.3, -34.5]) {
      const pane = new THREE.Mesh(new THREE.BoxGeometry(2.4, 2.3, 0.06), GLASSM);
      pane.position.set(this.X(px), FY + 1.35, nFrontZ); pane.castShadow = false; this.group.add(pane);
    }
    for (const px of [-46.1, -42.6, -39.4, -35.9]) {
      const mull = new THREE.Mesh(new THREE.BoxGeometry(0.14, 2.5, 0.1), STEEL);
      mull.position.set(this.X(px), FY + 1.35, nFrontZ); this.group.add(mull);
    }
    for (const px of [-42.6, -39.4]) {
      const pillar = new THREE.Mesh(new THREE.BoxGeometry(0.3, 3.3, 0.3), GOLDM);
      pillar.position.set(this.X(px), FY + 1.65, nFrontZ - 0.05); this.group.add(pillar);
    }
    const archBeam = new THREE.Mesh(new THREE.BoxGeometry(3.5, 0.35, 0.35), GOLDM);
    archBeam.position.set(CX, FY + 3.35, nFrontZ - 0.05); this.group.add(archBeam);
    const archTrim = new THREE.Mesh(new THREE.BoxGeometry(3.5, 0.1, 0.38), STEEL);
    archTrim.position.set(CX, FY + 3.12, nFrontZ - 0.05); this.group.add(archTrim);
    // counterweight: bronze block on a steel rail by the east wall, cable to the ceiling.
    // It falls for 6 s (shutter rises, lifts count) then rises for 6 s (lifts cost 10 s).
    const cwX = this.X(7.45), cwZ = this.Z(2.0);
    this.cwGroup.position.set(cwX, FY, cwZ);
    for (const dx of [-0.28, 0.28]) {
      const rail = new THREE.Mesh(new THREE.BoxGeometry(0.07, H, 0.07), STEEL);
      rail.position.set(dx, H / 2, 0); this.cwGroup.add(rail);
    }
    const cwBeam = new THREE.Mesh(new THREE.BoxGeometry(0.7, 0.12, 0.12), STEEL);
    cwBeam.position.y = H - 0.06; this.cwGroup.add(cwBeam);
    const cwGeo = new THREE.BoxGeometry(0.56, 1, 0.56).translate(0, 0.5, 0);
    this.cwCable = new THREE.Mesh(cwGeo, STEEL); this.cwGroup.add(this.cwCable);
    const cwBody = new THREE.Mesh(new THREE.BoxGeometry(0.62, 0.9, 0.5), GOLDM);
    cwBody.position.y = -0.45; this.cwBlock.add(cwBody);
    const cwBar = new THREE.Mesh(new THREE.BoxGeometry(0.64, 0.12, 0.52), this.glowMat);
    cwBar.position.y = -0.88; this.cwBlock.add(cwBar);
    this.cwBlock.position.y = this.cwY; this.cwGroup.add(this.cwBlock);
    this.group.add(this.cwGroup);
    // south front: glass and steel storefront facing the Show spot, amber BANK over it
    const frontZ = this.Z(D / 2) + 0.12;
    for (let i = 0; i < 5; i++) {
      const pane = new THREE.Mesh(new THREE.BoxGeometry(2.7, 2.3, 0.06), GLASSM);
      pane.position.set(this.X(-6.4 + i * 3.2), FY + 1.35, frontZ); pane.castShadow = false; this.group.add(pane);
      const mull = new THREE.Mesh(new THREE.BoxGeometry(0.14, 2.5, 0.1), STEEL);
      mull.position.set(this.X(-4.8 + i * 3.2), FY + 1.35, frontZ); this.group.add(mull);
    }
    const beam = new THREE.Mesh(new THREE.BoxGeometry(W, 0.3, 0.18), GOLDM);
    beam.position.set(CX, FY + 2.75, frontZ); this.group.add(beam);
    // teller shutter: steel slats, glowing amber bottom bar (the clock)
    const shZ = this.Z(-3.1) + 0.42;
    for (let i = 0; i < 5; i++) {
      const slat = new THREE.Mesh(new THREE.BoxGeometry(9.2, 0.32, 0.06), STEEL);
      slat.position.set(0, 0.18 + i * 0.36, 0); slat.castShadow = false; this.shutter.add(slat);
    }
    const bar = new THREE.Mesh(new THREE.BoxGeometry(9.2, 0.18, 0.09), this.glowMat);
    bar.position.set(0, 0.1, 0.02); this.shutter.add(bar);
    this.shutter.position.set(this.X(-2.6), FY + 0.15 + this.shutterOpen * 1.75, shZ);
    this.group.add(this.shutter);
    // 6 PropKit props on the north pavement (z 32.5, door lane at x -41 kept clear)
    const addProp = (kind: 'sign' | 'lamp' | 'floodlight' | 'desk' | 'stall' | 'cones', o: { x: number; z: number; rotY?: number; y?: number; text?: string; color?: number }) => {
      const obj = props.add(this.group, kind, o); this.propObjs.push(obj);
    };
    addProp('sign', { x: CX, z: 32.2, rotY: Math.PI, text: 'MIDTOWN\nBANK', color: 0xc9a227 });
    addProp('lamp', { x: this.X(-5), z: 32.5 });
    addProp('floodlight', { x: this.X(6.5), z: 32.5 });
    addProp('desk', { x: this.X(-8), z: 32.5, rotY: Math.PI, text: 'MIDTOWN' });
    addProp('stall', { x: this.X(6), z: 32.5, rotY: Math.PI, text: 'LOAN\nDESK', color: 0x1f6b4a });
    addProp('cones', { x: this.X(10.5), z: 32.5 });
  }

  private startRun() {
    if (this.run || this.heist) return;
    if (!charge(this.game, PAY.petty, 'counterweight lift')) { this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars needed`); return; }
    this.run = true; this.runT = RUN_S; this.clean = 0;
    this.game.bus.emit('mission', { kind: 'start', id: 'bank-counterweight-lift', text: 'Counterweight Lift: 6 clean lifts, 90 seconds' });
    this.game.bus.emit('toast', { big: 'COUNTERWEIGHT LIFT', small: `90 seconds - lift a stack only while the counterweight falls. 6 clean pays ${PAY.job} dollars.` });
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5, position: new THREE.Vector3(this.X(-2.6), FY + 1, this.Z(-2.2)) });
  }

  private cashIn() {
    if (!this.run) return;
    if (this.descending) {
      this.clean++;
      this.game.bus.emit('toast', { big: `CLEAN LIFT ${this.clean}/${CLEAN_NEEDED}`, small: 'Counterweight falling. Ride the fall.' });
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/drop_002.ogg', { volume: 0.5, position: new THREE.Vector3(this.game.player.position.x, 1, this.game.player.position.z) });
      if (this.clean >= CLEAN_NEEDED) this.endRun(true);
    } else {
      this.runT = Math.max(0, this.runT - 10);
      this.game.bus.emit('toast', { big: 'WEIGHT RISING', small: 'Lifting on a rising weight costs 10 seconds. Wait for the fall.' });
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5, position: new THREE.Vector3(this.game.player.position.x, 1, this.game.player.position.z) });
      if (this.runT <= 0) this.endRun(false);
    }
  }

  private endRun(win: boolean) {
    if (!this.run) return;
    this.run = false;
    this.game.bus.emit('mission', { kind: win ? 'pass' : 'fail', id: 'bank-counterweight-lift' });
    if (win) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'counterweight lift' });
      this.game.bus.emit('toast', { big: 'COUNTERWEIGHT LIFT BANKED', small: `6 clean lifts - +${PAY.job} dollars` });
    } else {
      this.game.bus.emit('toast', { big: 'COUNTERWEIGHT LIFT FAILED', small: 'The counterweight wins this time.' });
    }
  }

  private person(def: typeof MODELS.man, look: Look, x: number, y: number, z: number, yaw: number, clip: 'idle' | 'walk' | 'sit') {
    const m = new CharacterModel(def);
    m.applyLook(look);
    m.object.position.set(x, y, z);
    m.object.rotation.y = yaw;
    m.object.visible = false;
    this.group.add(m.object);
    m.whenReady.then(() => m.play(clip, 0)).catch(() => {});
    this.people.push(m);
    return m;
  }

  private buildPeople() {
    for (let i = 0; i < 3; i++) { // tellers behind the counter, facing the customers (south)
      const look = randomLook('casual', i % 2 === 1, () => 0.31 + i * 0.17); look.jacket = 0x1f6b4a; look.top = 0xf0ece0;
      this.person(i % 2 ? MODELS.woman : MODELS.man, look, this.X(-5.2 + i * 3.1), FY, this.Z(-4.15), 0, 'idle');
    }
    const gLook = randomLook('worker', false, () => 0.47); gLook.top = 0x23252a; gLook.jacket = 0x23252a;
    this.guard = this.person(MODELS.man, gLook, this.gPos.x, FY, this.gPos.z, Math.PI, 'walk');
    for (let i = 0; i < 4; i++) { // queue: slow shuffle along the customer lane, wrapping
      const m = this.person(i % 2 ? MODELS.woman : MODELS.man, randomLook('casual', i % 2 === 1, () => 0.2 + i * 0.13), this.X(-6 + i * 1.6), FY, this.Z(-1.7), 0, 'walk');
      this.queue.push({ m, pos: new THREE.Vector3(this.X(-6 + i * 1.6), FY, this.Z(-1.7)), speed: 0.35 + i * 0.06 });
    }
    for (const v of [1.4, 3.2]) this.person(MODELS.man, randomLook('casual', false, () => v), this.X(5.6), FY, this.Z(v) + 0.15, Math.PI, 'sit');
  }

  /** a job cracked the keypad itself: the door swings open without the alarm; it shuts again once the player has left */
  openVault() { if (!this.heist) this.job = true; this.heist = true; this.vaultTarget = 1; }

  private resetVault() {
    this.heist = false; this.job = false; this.vaultTarget = 0; this.cracking = 0; this.grabbed = 0;
    for (let i = 0; i < MAX_STACKS; i++) { this.stackTaken[i] = false; this.stacks[i].visible = true; }
  }

  update(dt: number) {
    if (this.disposed) return;
    const p = this.game.player.position;
    const cam = this.game.gfx.camera.position;
    const near = Math.hypot(cam.x - CX, cam.z - CZ) < 300;
    if (!near) { if (this.visible) { this.visible = false; this.group.visible = false; this.setHud(''); } return; }
    if (!this.visible) { this.visible = true; this.group.visible = true; }
    if (Math.hypot(p.x - CX, p.z - CZ) < 150) this.game.frameBlips.push(this.blip);
    this.withdrawCd = Math.max(0, this.withdrawCd - dt);
    this.light.intensity = 0.3 + this.game.gfx.night * 2.6;
    // counterweight is the clock: 6 s falling (shutter rises, lifts count), 6 s rising (lifts cost 10 s)
    this.shutterClock += dt;
    const phase = this.shutterClock % 12;
    this.descending = phase < 6;
    this.cwY = this.descending ? 3.05 - (phase / 6) * 1.9 : 1.15 + ((phase - 6) / 6) * 1.9;
    this.cwBlock.position.y = this.cwY;
    if (this.cwCable) { this.cwCable.position.y = this.cwY + 0.45; this.cwCable.scale.y = Math.max(0.1, H - 0.2 - (this.cwY + 0.45)); }
    const want = this.descending ? 1 : 0;
    this.shutterOpen = THREE.MathUtils.clamp(this.shutterOpen + Math.sign(want - this.shutterOpen) * dt / 2.5, 0, 1);
    this.shutter.position.y = FY + 0.15 + this.shutterOpen * 1.75;
    this.glowMat.emissiveIntensity = this.cracking > 0 && !this.heist ? (Math.sin(this.game.time * 20) > 0 ? 2.2 : 0.5) : 0.5 + (this.descending ? 1.3 : 0.2) + this.game.gfx.night * 0.3;
    if (this.run) {
      this.runT -= dt;
      if (this.runT <= 0) this.endRun(false);
      else if (Math.hypot(p.x - CX, p.z - CZ) > 22) this.endRun(false);
    }
    // entrance door (north door at -41, 33, facing -z)
    const dDoor = Math.hypot(p.x - CX, p.z - 33);
    this.doorOpen = THREE.MathUtils.clamp(this.doorOpen + ((dDoor < 2.4 && Math.abs(p.y - FY) < 2.5 ? 1 : -1)) * dt / 0.4, 0, 1);
    if (this.doorOpen > 0 && this.doorCol.isEnabled()) this.doorCol.setEnabled(false);
    if (this.doorOpen === 0 && !this.doorCol.isEnabled()) this.doorCol.setEnabled(true);
    this.doorPivot.rotation.y = -this.doorOpen * this.doorOpen * (3 - 2 * this.doorOpen) * 1.9;
    // vault door swing (into the vault, -z)
    this.vaultOpen = THREE.MathUtils.clamp(this.vaultOpen + (this.vaultTarget ? 1 : -1) * dt / 1.2, 0, 1);
    if (this.vaultOpen > 0.15 && this.vaultCol.isEnabled()) this.vaultCol.setEnabled(false);
    if (this.vaultOpen === 0 && !this.vaultCol.isEnabled()) this.vaultCol.setEnabled(true);
    this.vaultPivot.rotation.y = this.vaultOpen * this.vaultOpen * (3 - 2 * this.vaultOpen) * 1.85;
    // leaving the bank relocks and restocks the vault
    if (this.heist && Math.hypot(p.x - CX, p.z - CZ) > 22) { this.heists++; if (!this.job) this.game.bus.emit('toast', { big: 'VAULT RELOCKED', small: `You got away with ${this.grabbed * STACK_VALUE} dollars. The vault resets.` }); this.resetVault(); }
    // people
    const t = this.game.time;
    for (const m of this.people) { m.object.visible = true; m.update(dt); }
    for (const q of this.queue) {
      q.pos.x += q.speed * dt;
      if (q.pos.x > this.X(1.4)) q.pos.x = this.X(-6.2);
      q.m.object.position.copy(q.pos); q.m.object.rotation.y = Math.PI / 2;
    }
    // guard paces the lobby; during a heist he heads for the vault
    const alarm = this.heist && !this.job, gx = alarm ? this.X(VAULT_X) : this.gTo.x, gz = alarm ? this.Z(-1.4) : this.gTo.z;
    const ddx = gx - this.gPos.x, ddz = gz - this.gPos.z, gd = Math.hypot(ddx, ddz);
    if (gd < 0.2 && !alarm) { this.gDir *= -1; this.gTo.set(this.gPos.x, FY, this.gDir > 0 ? this.Z(3.6) : this.Z(-2.2)); }
    else if (gd >= 0.2) {
      const step = Math.min((alarm ? 2.4 : 1.1) * dt, gd);
      this.gPos.x += (ddx / gd) * step; this.gPos.z += (ddz / gd) * step;
      this.guard.object.position.copy(this.gPos); this.guard.object.rotation.y = Math.atan2(ddx, ddz);
    }
    // cameras sweep; keypad flashes while cracking, red while the alarm runs
    for (const c of this.cams) {
      c.pivot.rotation.y += Math.sin(t * 0.45 + c.phase) * dt * 0.9;
      c.head.rotation.x = Math.sin(t * 0.3 + c.phase * 2) * 0.22;
    }
    if (this.heist) this.glowMat.emissiveIntensity = Math.sin(t * 8) > 0 ? 2 : 0.6;
    // interactions (on foot only)
    const onFoot = !this.game.player.vehicle;
    const dKey = onFoot ? Math.hypot(p.x - this.X(KEYPAD_X), p.z - this.Z(VAULT_V + 0.5)) : 99;
    const dTeller = onFoot ? Math.min(...[-5.2, -2.1, 1.0].map((u) => Math.hypot(p.x - this.X(u), p.z - this.Z(-2.2)))) : 99;
    const dAtm = onFoot ? Math.hypot(p.x - this.X(6.6), p.z - this.Z(0.6)) : 99;
    let nearStack = -1, dStack = 2.4;
    if (onFoot && this.vaultOpen > 0.8) for (let i = 0; i < MAX_STACKS; i++) {
      if (this.stackTaken[i]) continue;
      const d = Math.hypot(p.x - this.stacks[i].position.x, p.z - this.stacks[i].position.z);
      if (d < dStack) { dStack = d; nearStack = i; }
    }
    let text = '';
    if (this.run) text = `COUNTERWEIGHT LIFT ${this.clean}/${CLEAN_NEEDED} - ${Math.ceil(this.runT)}s - ${this.descending ? 'FALLING' : 'RISING'}`;
    else if (this.heist && nearStack >= 0) text = 'E — Grab cash stack (250 dollars)';
    else if (dKey < 2.2 && !this.heist) text = this.cracking > 0 ? `HOLD E — CRACKING VAULT ${Math.round((this.cracking / CRACK_TIME) * 100)}%` : 'HOLD E — Crack the vault (5 s). Alarm + 3 stars!';
    else if (dKey < 2.2 && this.heist) text = 'VAULT OPEN — grab the stacks, then get out';
    else if (dTeller < 2.1 && !this.heist) text = `Counterweight Lift - ${PAY.petty} dollars, ${RUN_S} seconds`;
    else if (dAtm < 2.1) text = 'ATM — Midtown Bank (lift at the teller)';
    else if (dDoor < 2.4) text = 'MIDTOWN BANK — walk in';
    this.setHud(text);
    if (onFoot && dTeller < 2.1 && !this.heist) {
      if (this.run) (this.game as any).interact?.offer({ id: 'bank-counterweight-lift', x: this.X(-2.6), y: 1, z: this.Z(-2.2), r: 4, priority: 4, label: this.descending ? `Lift stack - falling (${this.clean}/${CLEAN_NEEDED})` : 'Lift stack - rising, -10 s', act: () => this.cashIn() });
      else (this.game as any).interact?.offer({ id: 'bank-counterweight-start', x: this.X(-2.6), y: 1, z: this.Z(-2.2), r: 4, priority: 4, label: `Counterweight Lift - ${PAY.petty} dollars, ${RUN_S} s, 6 clean pays ${PAY.job} dollars`, act: () => this.startRun() });
    }
    if (!onFoot) return;
    // hold-E cracking (progress decays when released / walking away)
    if (dKey < 2.2 && !this.heist) {
      if (this.game.input.down('KeyE')) {
        this.cracking += dt;
        if (this.cracking >= CRACK_TIME) {
          this.heist = true; this.vaultTarget = 1;
          this.game.shake += 0.12;
          this.game.bus.emit('crime', { kind: 'bank-heist', heat: 300, position: p.clone() });
          this.game.bus.emit('toast', { big: 'ALARM!', small: 'Vault open. 3 stars. Grab stacks and run.' });
          (this.game as any).fx?.emit?.('sparks', new THREE.Vector3(this.X(VAULT_X), FY + 1.4, this.Z(VAULT_V)), { count: 24, intensity: 1.2, color: 0xffd76a });
        }
      } else this.cracking = Math.max(0, this.cracking - dt * 2);
    } else if (!this.heist) this.cracking = Math.max(0, this.cracking - dt * 2);
    if (!this.game.input.pressed('KeyE') || dTeller < 2.1) return;
    if (nearStack >= 0) {
      this.stackTaken[nearStack] = true; this.stacks[nearStack].visible = false; this.grabbed++;
      this.game.bus.emit('cash', { amount: STACK_VALUE, reason: 'vault stack' });
      (this.game as any).floaters?.spawn?.(`+$${STACK_VALUE}`, p, '#8dff9a', 1.3);
      if (this.grabbed >= MAX_STACKS) this.game.bus.emit('toast', { big: 'VAULT CLEARED', small: 'All 5 stacks. Get out before the cops arrive.' });
    }
  }
}

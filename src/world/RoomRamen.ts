/**
 * S3672 - The Koi Noodle House: 18 x 11 m walk-in at block centre (164, 205),
 * north door at (164, 197) facing -z. Room / INTERIORS pattern (id 'ramen').
 * Lacquered red shopfront with a noren-curtain porch, a pink NOODLE neon
 * sign, one parked real car at the kerb bay and six PropKit props outside.
 * Each of the 3 broth kettles rattles its lid on its own 7 s cycle; the
 * kettles and the counter (steam) lamps share ONE unique emissive material
 * that flares while a lid rattles and dims when every kettle is quiet. The
 * Rattle Serve rush (PAY.petty entry, 120 s) counts only on a rattle - a
 * quiet-kettle serve costs 10 s. 6 serves pay PAY.job. Bowl (12 dollars,
 * +20 HP, 30 s cd) and spice-rail heat run (3 hits, 50 dollars) keep their
 * place. Open 11:00-22:00. Serves are tap offers (phones) / hold prompts.
 */
import * as THREE from 'three';
import { mats } from '../render/Mats';
import { props } from '../render/PropKit';
import { inst, type InstHandle } from '../render/SharedInst';
import { charge } from '../core/Wallet';
import type { Game, System } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import { Room, doorMaterial, pane, glowPanel, dropInteriors } from './Interiors';
import { PAY } from '../systems/Bank';
import { DressKit, sharedDressMaterial } from './DressKit';
import { roomShell } from './RoomShell';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = 164, CZ = 205;
const W = 18, D = 11, FY = 0.18, H = 3.6, HW = W / 2, HD = D / 2;
const WOOD = 0x8a5a30, WOOD_D = 0x5c3a1e, CREAM = 0xf4e8d0, RED = 0xc02838, RED_D = 0x7e1622;
const TEAL = 0x2a6a72, STEEL = 0xb8bcc0, STEEL_D = 0x5c646c, GOLD = 0xd8a838;
const BROTH = [0xe8b060, 0xc03a1e, 0x2a1a12];
const RUSH_TIME = 120, RUSH_N = 6, RATTLE_CYCLE = 7, RATTLE_ON = 3;

interface Person { model: CharacterModel; phase: number; kind: 'chef' | 'server' | 'diner'; }

export class RoomRamen implements System {
  static anchor = { x: CX, z: CZ, r: 55 };
  private room!: Room;
  private root!: THREE.Group;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private boilMat!: THREE.MeshStandardMaterial;
  private kitMat: THREE.MeshStandardMaterial | null = null;
  private ring: InstHandle | null = null;
  private kettleTops: THREE.Mesh[] = [];
  private car: Vehicle | null = null;
  private people: Person[] = [];
  private counterPos = { x: CX, z: CZ - 3.2 };
  private benchPos = { x: CX - 5.5, z: CZ - 1.2 };
  private spicePos = { x: CX + 6.5, z: CZ + 3.2 };
  private mode: 'none' | 'rush' | 'heat' = 'none';
  private mLeft = 0;
  private pulled = 0;
  private misses = 0;
  private hits = 0;
  private sweep = 0;
  private sweepDir = 1;
  private bowlCdUntil = 0;
  private visible = false;
  private dimmed = false;
  private disposed = false;
  private boilPulse = 0;
  private coldPulse = 0;

  constructor(private game: Game) {
    (game as any).ramen = this;
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffe9b8;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.hud.style.display = 'none';
    game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.endMode(); });
    this.build();
    this.buildPeople();
    try {
      this.car = game.spawnVehicle('sedan', new THREE.Vector3(CX - 6.5, 0.9, CZ - 10), Math.PI / 2, 0xc02838);
      this.car.input.handbrake = true;
    } catch { this.car = null; }
  }

  busy() { return this.mode !== 'none'; }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  debug() {
    return { active: this.mode !== 'none' || this.open(), visible: this.visible, x: CX, z: CZ, diners: this.people.filter((p) => p.kind === 'diner').length, rush: this.mode === 'rush', mode: this.mode, pulled: this.pulled, misses: this.misses, boiling: this.boiling(), mLeft: +this.mLeft.toFixed(1), tod: +this.game.gfx.timeOfDay.toFixed(2) };
  }

  private X(u: number) { return CX + u; }
  private Z(v: number) { return CZ + v; }
  private open() { const h = this.game.gfx.timeOfDay; return h >= 11 && h < 22; }
  private dist(x: number, z: number) { const p = this.game.player.position; return Math.hypot(p.x - x, p.z - z); }
  private kettleRattling(i: number) { return ((this.game.time + i * 2.3) % RATTLE_CYCLE) < RATTLE_ON; }
  private boiling() { return this.kettleRattling(0) || this.kettleRattling(1) || this.kettleRattling(2); }
  private boilSecs() { // seconds until the next lid starts rattling (0 while one rattles)
    let best = RATTLE_CYCLE;
    for (let i = 0; i < 3; i++) { const ph = (this.game.time + i * 2.3) % RATTLE_CYCLE; if (ph >= RATTLE_ON) best = Math.min(best, RATTLE_CYCLE - ph); }
    return this.boiling() ? 0 : best;
  }

  private build() {
    const root = new THREE.Group(); root.name = 'ramen-root'; this.game.gfx.scene.add(root);
    this.root = root;
    this.boilMat = mats.unique({ color: 0x2a1608, emissive: 0xff8a3a, emissiveIntensity: 1.4, roughness: 0.4, metalness: 0.4 });
    const r = new Room('Ramen', this.game.world, root, 0xffd9a0);
    this.room = r;
    const k = r.kit;
    for (let i = 0; i < 18; i++) for (let j = 0; j < 11; j++)
      k.box(this.X(-HW + 0.5 + i * 1.0), FY, this.Z(-HD + 0.5 + j * 1.0), 1.0, 0.02, 1.0, (i + j) % 2 ? 0xe8dcc0 : 0xd8c8a8, 0, 0, 4);
    k.box(CX, FY, this.Z(HD), W, H, 0.15, CREAM); r.solid(CX, FY, this.Z(HD), HW, H / 2, 0.08);
    for (const s of [-1, 1]) { k.box(this.X(s * HW), FY, CZ, 0.15, H, D, TEAL); r.solid(this.X(s * HW), FY, CZ, 0.08, H / 2, HD); }
    for (const s of [-1, 1]) {
      k.box(this.X(s * 3.9), FY, this.Z(-HD), 4.6, H, 0.15, CREAM);
      r.solid(this.X(s * 3.9), FY, this.Z(-HD), 2.3, H / 2, 0.08);
      k.box(this.X(s * 3.9), FY + 1.05, this.Z(-HD), 2.8, 0.05, 0.05, GOLD, 0, 1.2);
      pane(r.ext, this.X(s * 3.9), FY + 1.1, this.Z(-HD), 2.8, 1.4, 0.03, 'ramen-glass');
      r.window(this.X(s * 3.9), FY + 1.8, this.Z(-HD), 0, -1, 1.4);
    }
    k.box(CX, FY + 2.3, this.Z(-HD), 1.6, H - 2.3, 0.15, CREAM);
    r.solid(CX, FY + 2.3, this.Z(-HD), 0.8, (H - 2.3) / 2, 0.08);
    r.impostor(glowPanel(CX, FY + 1.1, this.Z(-HD - 0.25), 3.0, 1.4, 0.02, 0xffd9a0, 'ramen-impostor'));
    r.ceiling(CX - HW, CZ - HD, CX + HW, CZ + HD, FY + H, 0xf6ecd8, true);
    for (const u of [-6, -2, 2, 6]) for (const v of [-3.4, 3.4]) r.panel(this.X(u), FY + H, this.Z(v), 1.6, 0.7, 5);
    r.pendant(CX, FY + H, CZ, 0.7, RED, 4.5);
    this.buildCounter(k, r);
    this.buildKettles(k, r);
    this.buildBenchAndSpice(k, r);
    r.door('swing', CX, FY, this.Z(-HD), 0, -1, 2.6, 2.7, doorMaterial(), RED);
    r.tick = (t, dt) => this.tickRoom(t, dt);
    r.finish(new THREE.Vector3(CX - HW, FY, CZ - HD), new THREE.Vector3(CX + HW, FY + H, CZ + HD),
      { x: this.benchPos.x, y: FY, z: this.benchPos.z + 1.2, yaw: Math.PI }, { x: CX, z: this.Z(-HD), nx: 0, nz: -1, dist: 35 });
    this.room.group.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh && !this.kitMat && m.name.startsWith('interior-Ramen@')) this.kitMat = m.material as THREE.MeshStandardMaterial;
    });
    const ex = new DressKit(256);
    ex.box(CX, FY + H, CZ, W + 0.3, 0.12, D + 0.3, 0x4a3420);
    for (const s of [-1, 1]) { ex.box(this.X(s * (HW + 0.05)), FY + H + 0.12, CZ, 0.2, 0.45, D + 0.3, RED_D, 0, 1.2); ex.box(CX, FY + H + 0.12, this.Z(s * (HD + 0.05)), W + 0.3, 0.45, 0.2, RED_D, 0, 1.2); }
    roomShell(r, ex, 0xf4e8d0, false, 4);
    // Lacquered shopfront: red fascia, gold trim, pilasters, noren porch over the door.
    const FZ = this.Z(-HD) - 0.1;
    ex.box(CX, FY + 2.62, FZ, W + 0.3, 0.62, 0.16, RED_D, 0, 1.6);
    ex.box(CX, FY + 2.28, FZ, W + 0.3, 0.12, 0.2, GOLD, 0, 1.4);
    ex.box(CX, FY + 0.28, FZ, W + 0.3, 0.56, 0.14, RED, 0, 1.2);
    for (const u of [-HW + 0.55, -3.9, 3.9, HW - 0.55]) ex.box(this.X(u), FY, FZ, 0.7, H, 0.18, RED, 0, 1.4);
    for (let i = 0; i < 5; i++) ex.box(CX - 1.6 + i * 0.8, FY + 1.85, FZ - 0.14, 0.72, 1.15, 0.05, i % 2 ? RED : CREAM, 0, 0.4); // noren curtain
    ex.box(CX, FY + 2.94, FZ - 0.35, 4.2, 0.1, 1.4, WOOD_D, 0, 0.5); // porch roof over the noren
    ex.boxC(CX, FY + 3.02, FZ - 0.7, 4.4, 0.08, 1.8, RED, 0, 0.35, 0, 1.2);
    for (const s of [-1, 1]) { // window ledges with bowl stacks, readable from the street
      const wx = this.X(s * 3.9);
      ex.box(wx, FY + 1.05, FZ - 0.05, 2.9, 0.06, 0.35, WOOD);
      for (let i = 0; i < 4; i++) { ex.box(wx - 1.05 + i * 0.7, FY + 1.2, FZ - 0.12, 0.34, 0.1, 0.34, i % 2 ? TEAL : CREAM, 0, 0.9); ex.box(wx - 1.05 + i * 0.7, FY + 1.32, FZ - 0.12, 0.28, 0.08, 0.28, i % 2 ? CREAM : TEAL, 0, 0.9); }
    }
    ex.flush(r.ext, 'ramen-shell', sharedDressMaterial(), 420, true);
    // PropKit dressing (6 props, all on the pavements at x = CX +/- 11.5): pink NOODLE neon over the front.
    props.add(r.ext, 'neon', { x: CX, y: FY + H + 0.55, z: this.Z(-HD) - 0.3, rotY: Math.PI, text: 'NOODLE', color: 0xff5aa8 });
    props.add(r.ext, 'lamp', { x: CX + 11.5, z: CZ - HD - 1.2, color: 0xffd98a });
    props.add(r.ext, 'floodlight', { x: CX + 11, z: CZ - HD - 0.7, rotY: Math.PI, color: 0xffb060 });
    props.add(r.ext, 'stall', { x: CX - 11.5, z: CZ - HD - 1.4, rotY: Math.PI, text: 'FRESH NOODLES', color: RED });
    props.add(r.ext, 'barrier', { x: CX + 11.5, z: CZ - HD - 2.2, rotY: -Math.PI / 2, color: 0xff5aa8 });
    props.add(r.ext, 'cones', { x: CX - 11.5, z: CZ - HD - 3.2, rotY: Math.PI / 2, color: 0xd8572a });
    this.ring = inst.add('ring', { x: this.benchPos.x, y: FY + 0.06, z: this.benchPos.z, scale: 3, color: 0xff5aa8, owner: r.group });
  }

  private buildCounter(k: DressKit, r: Room) {
    const c = this.counterPos;
    k.box(c.x, FY, c.z, 10, 1.05, 1.1, WOOD_D);
    k.box(c.x, FY + 1.05, c.z, 10.1, 0.06, 1.2, WOOD);
    k.box(c.x, FY + 1.15, c.z + 0.5, 9.6, 0.04, 0.7, 0xf8f4e8, 0, 0.25);
    for (let i = 0; i < 8; i++) {
      const x = c.x - 4.25 + i * 1.21;
      k.lump(x, FY + 1.22, c.z + 0.35, 0.28, 0.06, 0.22, BROTH[i % 3], 0, 0.15);
      k.lump(x + 0.1, FY + 1.3, c.z + 0.35, 0.1, 0.05, 0.1, 0x6ab06a, 0, 0.2);
    }
    r.solid(c.x, FY, c.z, 5.0, 0.52, 0.55);
    r.lamp(c.x, FY + 2.1, c.z, 3.6);
    // Counter lamps share the one boilMat: they flare with the kettles.
    const lampGeo = new THREE.SphereGeometry(0.09, 8, 6);
    for (const dx of [-4.2, -1.4, 1.4, 4.2]) {
      const lamp = new THREE.Mesh(lampGeo, this.boilMat);
      lamp.position.set(c.x + dx, FY + 1.56, c.z - 0.25); lamp.castShadow = false; lamp.name = 'ramen-counter-lamp';
      r.group.add(lamp);
      k.box(c.x + dx, FY + 1.52, c.z - 0.35, 0.3, 0.08, 0.3, STEEL_D);
    }
    // 8 stools on the diners' side of the counter, one InstancedMesh.
    const seat = new THREE.CylinderGeometry(0.26, 0.3, 0.12, 8); seat.translate(0, 0.72, 0);
    const leg = new THREE.CylinderGeometry(0.05, 0.07, 0.72, 6);
    const geo = new THREE.BufferGeometry();
    const pos: number[] = [], col: number[] = []; const cc = new THREE.Color(0xffffff);
    for (const g of [seat, leg]) { const gg = g.index ? g.toNonIndexed() : g; const p = gg.getAttribute('position'); for (let i = 0; i < p.count; i++) { pos.push(p.getX(i), p.getY(i), p.getZ(i)); col.push(cc.r, cc.g, cc.b); } }
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    geo.computeVertexNormals();
    const mesh = new THREE.InstancedMesh(geo, mats.std({ vertexColors: true, roughness: 0.7 }), 8);
    mesh.name = 'ramen-stools';
    const dummy = new THREE.Object3D(), dcol = new THREE.Color();
    for (let i = 0; i < 8; i++) {
      dummy.position.set(c.x - 4.25 + i * 1.21, FY, c.z + 1.15);
      dummy.rotation.set(0, 0, 0); dummy.scale.setScalar(1); dummy.updateMatrix();
      mesh.setMatrixAt(i, dummy.matrix); mesh.setColorAt(i, dcol.setHex(i % 2 ? RED : TEAL));
    }
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    r.group.add(mesh);
    r.look(c.x - 2, FY, c.z + 1.2, Math.PI);
  }

  private buildKettles(k: DressKit, r: Room) {
    // 3 broth kettles on a back range along the south wall, all on the one boilMat.
    const topGeo = new THREE.CylinderGeometry(0.55, 0.55, 0.18, 12);
    for (let i = 0; i < 3; i++) {
      const x = this.X(-5 + i * 2.5), z = this.Z(4.6);
      k.box(x, FY, z, 1.8, 0.9, 1.2, STEEL_D);
      const top = new THREE.Mesh(topGeo, this.boilMat);
      top.position.set(x, FY + 1.0, z); top.name = `ramen-kettle-${i}`; top.castShadow = false;
      r.group.add(top); this.kettleTops.push(top);
      k.lump(x, FY + 1.18, z, 0.12, 0.08, 0.12, BROTH[i], 0, 0.5);
      r.solid(x, FY, z, 0.9, 0.45, 0.6);
      r.lamp(x, FY + 2.0, z + 0.6, 2.6);
    }
    // Steamer wall on the east wall: stacked bamboo steamers.
    for (let i = 0; i < 4; i++) {
      const z = this.Z(-3.6 + i * 1.8);
      k.prism(this.X(8.3), FY + 0.35, z, 0.42, 0.5, WOOD, 12);
      k.prism(this.X(8.3), FY + 0.75, z, 0.38, 0.5, 0xc8a060, 12);
      k.lump(this.X(8.3), FY + 1.05, z, 0.1, 0.06, 0.1, 0xffffff, 0, 0.5);
      r.solid(this.X(8.3), FY, z, 0.5, 0.5, 0.5);
    }
    r.look(this.X(6.5), FY, this.Z(-3.4), -Math.PI / 2);
  }

  private buildBenchAndSpice(k: DressKit, r: Room) {
    const b = this.benchPos;
    k.box(b.x, FY, b.z, 3.6, 1.0, 1.1, WOOD);
    k.box(b.x, FY + 1.0, b.z, 3.7, 0.05, 1.2, 0xf8f4e8);
    for (let i = 0; i < 5; i++) k.lump(b.x - 1.4 + i * 0.7, FY + 1.12, b.z, 0.16, 0.04, 0.09, i % 2 ? 0xe8e0c8 : 0xd8c8a0, 0, 0.2);
    k.prism(b.x + 2.1, FY + 1.0, b.z, 0.06, 0.45, STEEL, 6);
    r.solid(b.x, FY, b.z, 1.8, 0.5, 0.55);
    r.seat(b.x, FY, b.z + 1.2, Math.PI);
    r.lamp(b.x, FY + 2.1, b.z, 3.0);
    const s = this.spicePos;
    k.box(s.x, FY, s.z, 2.6, 0.95, 0.9, WOOD_D);
    k.box(s.x, FY + 0.95, s.z, 2.7, 0.05, 1.0, STEEL_D);
    const spices = [0xc02838, 0xe06850, 0xd8a838, 0x6ab06a, 0x2a6a72];
    for (let i = 0; i < 5; i++) k.lump(s.x - 1.05 + i * 0.52, FY + 1.08, s.z, 0.16, 0.14, 0.16, spices[i], 0, 0.35);
    r.solid(s.x, FY, s.z, 1.3, 0.47, 0.45);
    r.lamp(s.x, FY + 2.0, s.z, 2.8);
    r.look(s.x - 1.4, FY, s.z + 1.0, Math.PI);
  }

  private person(def: typeof MODELS.man, female: boolean, x: number, z: number, yaw: number, kind: Person['kind']): CharacterModel {
    const m = new CharacterModel(def);
    m.applyLook(randomLook(kind === 'chef' ? 'worker' : 'casual', female, () => 0.2 + this.people.length * 0.11));
    m.object.position.set(x, FY, z);
    m.object.rotation.y = yaw;
    m.object.visible = false;
    this.room.group.add(m.object);
    m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
    this.people.push({ model: m, phase: this.people.length * 1.37, kind });
    return m;
  }

  private buildPeople() {
    this.person(MODELS.man, false, CX, this.Z(-4.4), 0, 'chef');
    this.person(MODELS.woman, true, this.X(2.6), this.Z(-1.2), Math.PI, 'server');
    for (let i = 0; i < 4; i++) this.person(i % 2 ? MODELS.woman : MODELS.man, i % 2 === 1, this.counterPos.x - 3.6 + i * 2.4, this.counterPos.z + 1.35, Math.PI, 'diner');
  }

  private tickRoom(t: number, dt: number) {
    const open = this.open();
    for (const p of this.people) {
      p.model.object.visible = open;
      if (!open) continue;
      p.model.update(dt);
      p.model.object.rotation.y = (p.kind === 'diner' ? Math.PI : p.kind === 'chef' ? 0 : Math.PI) + Math.sin(t * (p.kind === 'chef' ? 1.6 : 0.5) + p.phase) * 0.22;
    }
  }

  private endMode() {
    if (this.mode === 'rush' && this.pulled >= RUSH_N) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'rattle serve rush' });
      this.game.bus.emit('toast', { big: 'RATTLE SERVE BANKED', small: `${RUSH_N} bowls served on the rattle - +${PAY.job} dollars` });
    } else if (this.mode === 'heat' && this.hits >= 3) {
      this.game.bus.emit('cash', { amount: 50, reason: 'spice rail heat run' });
      this.game.bus.emit('toast', { big: 'HEAT DONE', small: 'Three perfect hits - 50 dollars' });
    } else if (this.mode !== 'none') {
      this.game.bus.emit('toast', { big: 'SHIFT ENDED', small: this.mode === 'rush' ? `Only ${this.pulled}/${RUSH_N} rattle serves - no pay` : 'No pay - the heat is still waiting' });
    }
    this.mode = 'none'; this.setHud('');
  }

  private startRush() {
    if (!charge(this.game, PAY.petty, 'rattle serve rush')) { this.game.bus.emit('toast', { big: 'RATTLE SERVE', small: `${PAY.petty} dollars to start the rush` }); return; }
    this.mode = 'rush'; this.mLeft = RUSH_TIME; this.pulled = 0; this.misses = 0;
    this.game.bus.emit('toast', { big: 'RATTLE SERVE', small: `Serve only while a lid rattles - ${RUSH_N} bowls, ${RUSH_TIME} s, ${PAY.job} dollars` });
    this.setHud(`RATTLE SERVE ${this.pulled}/${RUSH_N} - ${this.boiling() ? 'A LID RATTLES - serve now!' : 'all kettles quiet'} - ${RUSH_TIME} s`);
  }

  private tryPull() {
    if (this.mode !== 'rush' || this.disposed) return;
    if (this.dist(this.benchPos.x, this.benchPos.z) > 2.8) return;
    if (this.boiling()) {
      this.pulled++; this.boilPulse = 1;
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5, position: new THREE.Vector3(this.benchPos.x, 1.5, this.benchPos.z) });
      if (this.pulled >= RUSH_N) { this.endMode(); return; }
    } else {
      this.misses++; this.mLeft -= 10; this.coldPulse = 1;
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5, position: new THREE.Vector3(this.benchPos.x, 1.5, this.benchPos.z) });
      this.game.bus.emit('toast', { big: 'QUIET KETTLE', small: `No lid is rattling - -10 s (${Math.max(0, Math.ceil(this.mLeft))} s left)` });
      if (this.mLeft <= 0) this.endMode();
    }
  }

  private startHeat() {
    this.mode = 'heat'; this.hits = 0; this.sweep = 0; this.sweepDir = 1;
    this.game.bus.emit('toast', { big: 'SPICE RAIL', small: 'Tap in the green zone. 3 hits pays 50 dollars.' });
    this.setHud('HEAT RUN 0/3 - wait for the green');
  }

  private tryHit() {
    if (this.mode !== 'heat' || this.disposed) return;
    if (this.dist(this.spicePos.x, this.spicePos.z) > 2.8) return;
    if (this.sweep >= 0.42 && this.sweep <= 0.58) {
      this.hits++; this.boilPulse = 1;
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5, position: new THREE.Vector3(this.spicePos.x, 1.5, this.spicePos.z) });
      if (this.hits >= 3) this.endMode();
    } else {
      this.game.bus.emit('toast', { big: 'OFF THE GREEN', small: `Marker at ${(this.sweep * 100).toFixed(0)}% - green is 42-58%` });
    }
  }

  private buyBowl() {
    if (this.game.time < this.bowlCdUntil) return;
    if (this.game.player.cash < 12) { this.game.bus.emit('toast', { big: 'BOWL', small: 'A bowl of noodles is 12 dollars' }); return; }
    this.game.bus.emit('cash', { amount: -12, reason: 'noodle bowl' });
    this.game.player.health = Math.min((this.game.player as any).maxHealth ?? 100, this.game.player.health + 20);
    this.bowlCdUntil = this.game.time + 30;
    this.game.bus.emit('toast', { big: 'NOODLES', small: 'Slurping away. +20 HP' });
  }

  private updateRush(dt: number) {
    this.mLeft -= dt;
    if (this.mLeft <= 0) { this.endMode(); return; }
    if (this.dist(this.benchPos.x, this.benchPos.z) > 4) { this.endMode(); return; }
    this.setHud(`RATTLE SERVE ${this.pulled}/${RUSH_N} - ${this.boiling() ? 'A LID RATTLES - serve now!' : `quiet ${this.boilSecs().toFixed(1)} s`} - ${Math.ceil(this.mLeft)} s`);
    if (this.dist(this.benchPos.x, this.benchPos.z) < 2.8) {
      (this.game as any).interact?.offer({
        id: 'ramen-rattle-serve', x: this.benchPos.x, y: 1, z: this.benchPos.z, r: 2.8, priority: 4,
        label: this.boiling() ? `SERVE ON THE RATTLE - ${this.pulled}/${RUSH_N}` : `ALL KETTLES QUIET - wait ${this.boilSecs().toFixed(1)} s`,
        hold: 1, act: () => this.tryPull(),
      });
    }
  }

  private updateHeat(dt: number) {
    this.sweep += this.sweepDir * dt * 1.25;
    if (this.sweep > 1) { this.sweep = 1; this.sweepDir = -1; } else if (this.sweep < 0) { this.sweep = 0; this.sweepDir = 1; }
    const inGreen = this.sweep >= 0.42 && this.sweep <= 0.58;
    this.setHud(`HEAT RUN ${this.hits}/3 - marker ${(this.sweep * 100).toFixed(0)}%${inGreen ? ' - GREEN!' : ''}`);
    if (this.dist(this.spicePos.x, this.spicePos.z) < 2.8) {
      (this.game as any).interact?.offer({
        id: 'ramen-heat-hit', x: this.spicePos.x, y: 1, z: this.spicePos.z, r: 2.8, priority: 4,
        label: inGreen ? `HIT THE GREEN - ${this.hits}/3` : `Wait for the green - ${this.hits}/3`,
        act: () => this.tryHit(),
      });
    }
  }

  update(dt: number) {
    if (this.disposed) return;
    const p = this.game.player.position;
    const dC = Math.hypot(p.x - CX, p.z - CZ);
    if (dC > 300) return;
    this.visible = this.room.group.visible;
    if (dC < 150) this.game.frameBlips.push({ x: CX, z: CZ, color: '#ff8a60' });
    const dim = !this.open();
    if (dim !== this.dimmed) { this.dimmed = dim; if (this.kitMat) this.kitMat.color.setScalar(dim ? 0.35 : 1); }
    // One emissive material for kettles + counter lamps: flare on the boil, dim when cold.
    if (this.coldPulse > 0) {
      this.coldPulse = Math.max(0, this.coldPulse - dt * 2);
      this.boilMat.emissive.setHex(0xff5544); this.boilMat.emissiveIntensity = 1.6;
      if (this.coldPulse === 0) this.boilMat.emissive.setHex(0xff8a3a);
    } else if (this.boilPulse > 0) {
      this.boilPulse = Math.max(0, this.boilPulse - dt * 3);
      this.boilMat.emissiveIntensity = this.open() ? 1.4 + this.boilPulse * 1.2 : 0.1;
    } else if (this.open()) {
      this.boilMat.emissiveIntensity = this.boiling() ? 1.5 + Math.sin(this.game.time * 9) * 0.35 : 0.18;
    } else if (this.boilMat.emissiveIntensity !== 0.08) this.boilMat.emissiveIntensity = 0.08;
    for (let i = 0; i < this.kettleTops.length; i++) {
      const top = this.kettleTops[i];
      const rattling = this.open() && this.kettleRattling(i);
      top.position.y = FY + 1.0 + (rattling ? Math.abs(Math.sin(this.game.time * 11 + i * 2.1)) * 0.06 : 0);
      top.rotation.z = rattling ? Math.sin(this.game.time * 17 + i * 2.1) * 0.08 : 0;
      top.rotation.x = rattling ? Math.cos(this.game.time * 13 + i * 1.3) * 0.08 : 0;
    }
    if (this.ring) this.ring.setColor(this.boiling() ? 0xff8a3a : 0xff5aa8);
    if (this.mode !== 'none') {
      if (!this.open()) { this.endMode(); return; }
      if (this.mode === 'rush') this.updateRush(dt); else this.updateHeat(dt);
      return;
    }
    if (this.game.player.vehicle || !this.open()) { this.setHud(''); return; }
    if (this.dist(this.benchPos.x, this.benchPos.z) < 2.8) {
      (this.game as any).interact?.offer({
        id: 'ramen-rush-start', x: this.benchPos.x, y: 1, z: this.benchPos.z, r: 2.8, priority: 4,
        label: `Rattle Serve rush - ${PAY.petty} dollars, ${RUSH_N} bowls, ${PAY.job} dollars, ${RUSH_TIME} s`,
        act: () => this.startRush(),
      });
    } else if (this.dist(this.counterPos.x, this.counterPos.z) < 2.8) {
      (this.game as any).interact?.offer({
        id: 'ramen-bowl', x: this.counterPos.x, y: 1, z: this.counterPos.z, r: 2.8, priority: 3,
        label: this.game.time < this.bowlCdUntil ? 'BOWL - the chef is ladling one' : 'Bowl of noodles: 12 dollars, +20 HP',
        act: () => this.buyBowl(),
      });
    } else if (this.dist(this.spicePos.x, this.spicePos.z) < 2.8) {
      (this.game as any).interact?.offer({
        id: 'ramen-heat-start', x: this.spicePos.x, y: 1, z: this.spicePos.z, r: 2.8, priority: 4,
        label: 'Spice rail heat run - 3 hits, 50 dollars',
        act: () => this.startHeat(),
      });
    }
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
    this.mode = 'none'; this.setHud('');
    this.hud?.remove(); this.hud = null;
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) { try { this.game.removeVehicle(this.car); } catch { /* gone */ } }
    this.car = null;
    try { dropInteriors((r) => r.group === this.room.group); } catch { /* no registry */ }
    this.game.gfx.scene.remove(this.root);
    const skip = new Set<THREE.Object3D>(this.people.map((pp) => pp.model.object));
    this.walkDispose(this.root, skip, new Set(), new Set());
    this.ring?.remove(); this.ring = null;
    try { this.boilMat?.dispose(); } catch { /* already gone */ }
    delete (this.game as any).ramen;
  }
}

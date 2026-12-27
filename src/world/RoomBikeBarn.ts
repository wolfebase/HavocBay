/**
 * S3836 - Neon Strip Bike Barn: 20 x 12 m walk-in at (164, 205), north door at
 * (164, 199) facing -z, ground y 0. Pink barn front on the west face with a
 * cyan BIKES neon sign, one parked real car at the circuit gate.
 * Inside: 6 work stands with tool wall, parts shelf, 4 display bikes and the
 * Spin Pump. Outside west: a 6-gate cone circuit in one inst batch.
 * DO: pay PAY.petty at the start ring for a 150-second Drift Gate race. Hold
 * the gate offer for 1 s while drifting wide on the outside of the gate to
 * take the inside line clean; a straight-line claim costs 10 seconds.
 * 6 clean gates pay PAY.job. Open 09:00-23:00. Procedural only.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import { mats } from '../render/Mats';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { Room, doorMaterial, pane, glowPanel, dropInteriors } from './Interiors';
import { DressKit, sharedDressMaterial } from './DressKit';
import { roomShell } from './RoomShell';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { Bike, BIKE_SPECS } from '../entities/Bike';
import { PAY } from '../systems/Bank';
import { charge } from '../core/Wallet';

const CX = 164, CZ = 205;
const W = 20, D = 12, FY = 0.18, H = 3.6;
const HW = W / 2, HD = D / 2;
const ORANGE = 0xff7a1a, DARK = 0x23272d, STEEL = 0xb8c0c8, WOOD = 0x8a6238, WOOD_D = 0x5e4426;
const CREAM = 0xf2e6c8, TEAL = 0x1fb8c8, RED = 0xd8352a, YEL = 0xf2c014, TIN = 0x9aa4ac;
const PINK = 0xff4f9a, PINK_D = 0xd63a7e, CYAN = 0x35e0ff;
const BIKE_COLS = [0xff7a1a, 0x1fb8c8, 0xd8352a, 0xf2c014];
// Six gates on the west / east edges of the circuit (12 m off the x=164 road), in running order.
const GATES: [number, number][] = [[144, 222], [144, 229], [144, 236], [184, 236], [184, 229], [184, 222]];
const GATE_OUT: [number, number][] = [[-1, 0], [-1, 0], [-1, 0], [1, 0], [1, 0], [1, 0]];
const _m = new THREE.Matrix4(), _fwd = new THREE.Vector3(), _right = new THREE.Vector3(), _lv = new THREE.Vector3();

interface Person { model: CharacterModel; phase: number; kind: 'mechanic' | 'rider'; home: { x: number; z: number; yaw: number }; }

function bikeGeometry(): THREE.BufferGeometry {
  const wheelF = new THREE.TorusGeometry(0.34, 0.07, 8, 14); wheelF.rotateY(Math.PI / 2); wheelF.translate(0, 0.34, 0.62);
  const wheelR = new THREE.TorusGeometry(0.34, 0.07, 8, 14); wheelR.rotateY(Math.PI / 2); wheelR.translate(0, 0.34, -0.62);
  const frame = new THREE.BoxGeometry(0.12, 0.12, 1.2).translate(0, 0.42, 0);
  const tank = new THREE.BoxGeometry(0.3, 0.2, 0.45).translate(0, 0.62, 0.18);
  const seat = new THREE.BoxGeometry(0.26, 0.08, 0.5).translate(0, 0.62, -0.35);
  const fork = new THREE.BoxGeometry(0.06, 0.6, 0.06); fork.rotateX(0.35); fork.translate(0, 0.5, 0.55);
  const g = mergeGeometries([wheelF, wheelR, frame, tank, seat, fork])!;
  g.computeBoundingSphere(); return g;
}

export class RoomBikeBarn implements System {
  static anchor = { x: CX, z: CZ, r: 55 };
  private disposed = false;
  private root!: THREE.Group;
  private room!: Room;
  private car: Vehicle | null = null;
  private hint: HTMLDivElement;
  private glowMat!: THREE.MeshStandardMaterial;
  private kitMat: THREE.MeshStandardMaterial | null = null;
  private people: Person[] = [];
  private needle: THREE.Group | null = null;
  private standPos = { x: CX - 7, z: CZ - 3.6 };
  private pumpPos = { x: CX + 7.4, z: CZ + 3.4 };
  private gatePos = { x: 146, z: 229 };
  private race: { left: number; gate: number; clean: number; until: number } | null = null;
  private raceBike: Bike | null = null;
  private pressure = 0.35; // Spin Pump: 0 soft .. 1 full
  private phase = 0;        // gauge needle spin
  private spinKick = 0;
  private driftLatch = 0;   // seconds left in which a drift was seen
  private wideLatch = 0;    // seconds left in which a drift was seen on the wide side
  private arc: THREE.Mesh | null = null;
  private gateLamp: THREE.Mesh | null = null;
  private gatePole: InstHandle | null = null;
  private ring: InstHandle | null = null;
  private cones: InstBatch | null = null;
  private shownGate = -1;
  private visible = false;
  private dimmed = false;
  private blip = { x: CX, z: CZ, color: '#ff4f9a', size: 8 };

  constructor(private game: Game) {
    (game as any).bikeBarn = this;
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffd8a8;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;text-align:center';
    game.hud.region('bc').appendChild(this.hint);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.endRace(false, 'Down - race called off'); });
    this.build();
    this.buildPeople();
  }

  busy() { return !!this.race; }

  debug() {
    return { active: this.open(), visible: this.visible, racing: !!this.race, gate: this.race?.gate ?? 0,
      clean: this.race?.clean ?? 0, left: this.race ? Math.ceil(this.race.left) : 0,
      drifting: this.driftLatch > 0, pressure: +this.pressure.toFixed(2),
      gaugeGreen: Math.cos(this.phase) > 0.55, tod: +this.game.gfx.timeOfDay.toFixed(2) };
  }

  private X(u: number) { return CX + u; }
  private Z(v: number) { return CZ + v; }
  private open() { const h = this.game.gfx.timeOfDay; return h >= 9 && h < 23; }
  private dist(x: number, z: number) { const p = this.game.player.position; return Math.hypot(p.x - x, p.z - z); }
  private gaugeGreen() { return Math.cos(this.phase) > 0.55; }

  private build() {
    // One unique emissive material shared by the pump gauge and every stand lamp.
    this.glowMat = mats.unique({ color: 0x2a1c08, emissive: 0xffb347, emissiveIntensity: 1.1, roughness: 0.4 });
    const root = new THREE.Group(); root.name = 'bikebarn-root'; this.root = root; this.game.gfx.scene.add(root);
    const r = new Room('Bike Barn', this.game.world, root, 0xffd9b0);
    this.room = r;
    const k = r.kit;
    for (let i = 0; i < 20; i++) for (let j = 0; j < 12; j++)
      k.box(this.X(-HW + 0.5 + i), FY, this.Z(-HD + 0.5 + j), 1, 0.02, 1, (i + j) % 2 ? 0x6a6f76 : 0x5c6168, 0, 0, 0);
    for (const u of [-6, 0, 6]) k.box(this.X(u), FY + 0.03, CZ, 0.24, 0.02, D - 0.4, ORANGE, 0, 0.5);
    k.box(CX, FY, this.Z(HD), W, H, 0.15, 0x8a6a4a); r.solid(CX, FY, this.Z(HD), HW, H / 2, 0.08);
    for (const s of [-1, 1]) { k.box(this.X(s * HW), FY, CZ, 0.15, H, D, 0x7a5c40); r.solid(this.X(s * HW), FY, CZ, 0.08, H / 2, HD); }
    k.box(this.X(-6.6), FY, this.Z(-HD), 7.2, H, 0.15, 0x8a6a4a);
    k.box(this.X(6.6), FY, this.Z(-HD), 7.2, H, 0.15, 0x8a6a4a);
    k.box(CX, FY + 2.7, this.Z(-HD), 2.4, H - 2.7, 0.15, 0x8a6a4a);
    r.solid(this.X(-6.6), FY, this.Z(-HD), 3.6, H / 2, 0.08);
    r.solid(this.X(6.6), FY, this.Z(-HD), 3.6, H / 2, 0.08);
    r.solid(CX, FY + 2.7, this.Z(-HD), 1.2, (H - 2.7) / 2, 0.08);
    for (const s of [-1, 1]) {
      k.box(this.X(s * 4.6), FY, this.Z(-HD), 2.6, 1.1, 0.15, 0x8a6a4a);
      k.box(this.X(s * 4.6), FY + 2.5, this.Z(-HD), 2.6, H - 2.5, 0.15, 0x8a6a4a);
      pane(r.ext, this.X(s * 4.6), FY + 1.1, this.Z(-HD), 2.6, 1.4, 0.03, 'bikebarn-glass');
      r.window(this.X(s * 4.6), FY + 1.8, this.Z(-HD), 0, -1, 1.3);
      r.impostor(glowPanel(this.X(s * 4.6), FY + 1.1, this.Z(-HD - 0.25), 2.6, 1.4, 0.02, 0xffd9b0, 'bikebarn-impostor'));
    }
    r.ceiling(CX - HW, CZ - HD, CX + HW, CZ + HD, FY + H, 0xe8e2d4, true);
    for (const u of [-6, 0, 6]) for (const v of [-2.5, 2.5]) r.panel(this.X(u), FY + H, this.Z(v), 1.5, 0.7, 4.4);
    // 6 work stands along the west wall, each with a lamp on the shared glow material
    for (let i = 0; i < 6; i++) {
      const x = this.X(-8.6), z = this.Z(-4.4 + i * 1.8);
      k.prism(x, FY, z, 0.09, 0.9, STEEL, 6);
      k.box(x + 0.35, FY + 0.92, z, 0.7, 0.08, 0.4, DARK);
      k.prism(x + 0.35, FY + 1.0, z, 0.05, 0.35, ORANGE, 6, 0.4);
      const lamp = new THREE.Mesh(new THREE.BoxGeometry(0.3, 0.05, 0.2), this.glowMat);
      lamp.position.set(x + 0.35, FY + 1.42, z); lamp.castShadow = false; lamp.name = 'bikebarn-stand-lamp'; r.group.add(lamp);
      r.solid(x, FY, z, 0.3, 0.45, 0.3);
    }
    r.look(this.standPos.x, FY, this.standPos.z, -Math.PI / 2);
    // tool wall (east) + parts shelf (north-east)
    for (let i = 0; i < 12; i++) {
      const z = this.Z(-4 + i * 0.75);
      k.box(this.X(HW - 0.12), FY + 1.4 + (i % 3) * 0.45, z, 0.05, 0.34, 0.1, i % 2 ? STEEL : RED, i % 3 ? 0.3 : 0);
    }
    r.solid(this.X(HW - 0.12), FY, CZ, 0.1, 1.1, 5);
    for (let i = 0; i < 4; i++) {
      const x = this.X(5.4 + i * 1.7), z = this.Z(-HD + 0.6);
      k.box(x, FY + 0.8 + Math.floor(i / 2) * 0.5, z, 1.4, 0.05, 0.6, WOOD_D);
      for (let d = 0; d < 3; d++) k.lump(x - 0.45 + d * 0.45, FY + 0.88 + Math.floor(i / 2) * 0.5, z, 0.12, 0.09, 0.12, [RED, YEL, TEAL][(i + d) % 3], 0, 0.5);
      k.box(x, FY, z, 0.12, 0.8, 0.12, WOOD_D);
    }
    // 4 display bikes along the south wall
    const dummy = new THREE.Object3D(); const col = new THREE.Color();
    const displayBikes = new THREE.InstancedMesh(bikeGeometry(), mats.std({ roughness: 0.35, metalness: 0.5 }), 4);
    for (let i = 0; i < 4; i++) {
      const x = this.X(-3.6 + i * 2.4), z = this.Z(HD - 1.1);
      dummy.position.set(x, FY, z); dummy.rotation.set(0, Math.PI, 0); dummy.scale.setScalar(1); dummy.updateMatrix();
      displayBikes.setMatrixAt(i, dummy.matrix); displayBikes.setColorAt(i, col.setHex(BIKE_COLS[i]));
      k.prism(x, FY, z + 0.8, 0.08, 0.5, STEEL, 6);
      r.seat(x, FY, z + 1.2, 0);
    }
    displayBikes.name = 'bikebarn-display'; displayBikes.instanceMatrix.needsUpdate = true;
    if (displayBikes.instanceColor) displayBikes.instanceColor.needsUpdate = true;
    r.group.add(displayBikes);
    // Spin Pump (south-east): body, bench, and the spinning gauge on the shared glow material
    k.box(this.pumpPos.x, FY, this.pumpPos.z, 0.5, 1.1, 0.35, RED);
    k.lump(this.pumpPos.x, FY + 1.15, this.pumpPos.z, 0.14, 0.1, 0.14, 0x222222, 0, 0.6);
    k.box(this.pumpPos.x - 1.6, FY, this.pumpPos.z, 2.2, 0.85, 0.8, WOOD);
    k.box(this.pumpPos.x - 1.6, FY + 0.85, this.pumpPos.z, 2.3, 0.06, 0.9, WOOD_D);
    r.solid(this.pumpPos.x - 1.6, FY, this.pumpPos.z, 1.1, 0.43, 0.4);
    const gauge = new THREE.Mesh(new THREE.CircleGeometry(0.24, 18), this.glowMat);
    gauge.position.set(this.pumpPos.x, FY + 1.45, this.pumpPos.z + 0.2); gauge.castShadow = false; gauge.name = 'bikebarn-gauge'; r.group.add(gauge);
    const needle = new THREE.Group(); needle.position.copy(gauge.position); r.group.add(needle); this.needle = needle;
    const needleMesh = new THREE.Mesh(new THREE.BoxGeometry(0.045, 0.36, 0.03), this.glowMat);
    needleMesh.position.y = 0.1; needleMesh.castShadow = false; needleMesh.name = 'bikebarn-needle'; needle.add(needleMesh);
    r.door('swing', CX, FY, this.Z(-HD), 0, -1, 2.4, 2.6, doorMaterial(), ORANGE);
    r.tick = (t, dt) => this.tickRoom(t, dt);
    r.finish(new THREE.Vector3(CX - HW, FY, CZ - HD), new THREE.Vector3(CX + HW, FY + H, CZ + HD),
      { x: this.standPos.x, y: FY, z: this.standPos.z, yaw: -Math.PI / 2 }, { x: CX, z: this.Z(-HD), nx: 0, nz: -1, dist: 35 });
    this.room.group.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh && !this.kitMat && m.name.startsWith('interior-Bike Barn@')) this.kitMat = m.material as THREE.MeshStandardMaterial;
    });
    const sk = new DressKit(256);
    sk.box(CX, FY + H, CZ, W + 0.3, 0.12, D + 0.3, 0x5a4630);
    roomShell(r, sk, 0x8a6a4a, false, 3);
    sk.flush(r.ext, 'bikebarn-shell', sharedDressMaterial(), 420, true);
    this.buildBarnFront(r);
    // Outdoor pad in one DressKit flush, then the whole cone circuit in one inst batch.
    const ex = new DressKit(256);
    ex.box(CX, FY + 0.01, 229, 44, 0.04, 20, 0x777c84, 0, 0, 0);
    ex.flush(root, 'bikebarn-pad', sharedDressMaterial(), 420, true);
    this.cones = inst.batch('cone', GATES.length * 4, { owner: root, color: 0xff6a1a, base: new THREE.Matrix4().makeScale(0.35, 0.75, 0.35) });
    const coneOff: [number, number][] = [[1.6, -1.3], [1.6, 1.3], [0.4, -1.8], [0.4, 1.8]];
    GATES.forEach(([gx, gz], gi) => {
      const [ox, oz] = GATE_OUT[gi], tx = -oz, tz = ox;
      for (let j = 0; j < coneOff.length; j++) {
        _m.makeTranslation(gx + ox * coneOff[j][0] + tx * coneOff[j][1], 0, gz + oz * coneOff[j][0] + tz * coneOff[j][1]);
        this.cones!.setMatrixAt(gi * 4 + j, _m);
      }
    });
    // One moving thing: a drift arc and a gate lamp on the one shared glow material.
    const arcGeo = new THREE.TorusGeometry(2.8, 0.12, 8, 20, Math.PI); arcGeo.rotateX(-Math.PI / 2);
    this.arc = new THREE.Mesh(arcGeo, this.glowMat);
    this.arc.name = 'bikebarn-drift-arc'; this.arc.castShadow = false; this.arc.visible = false;
    this.gateLamp = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.26, 0.42), this.glowMat);
    this.gateLamp.name = 'bikebarn-gate-lamp'; this.gateLamp.castShadow = false; this.gateLamp.visible = false;
    this.gatePole = inst.add('pole', { x: GATES[0][0], y: 0, z: GATES[0][1], sx: 0.12, sy: 2.2, sz: 0.12, color: STEEL, owner: root, visible: false });
    root.add(this.arc, this.gateLamp);
    // At rest: only the BIKES sign and one ring (3 m) at the start.
    this.ring = inst.add('ring', { x: this.gatePos.x, y: 0.05, z: this.gatePos.z, scale: 3, color: CYAN, owner: root });
    // Exactly 6 PropKit props, all on the west pavement, clear of the lanes.
    props.add(r.ext, 'neon', { x: CX - 10.8, y: 2.7, z: CZ, rotY: -Math.PI / 2, text: 'BIKES', color: CYAN });
    props.add(r.ext, 'floodlight', { x: CX - 12, z: 213, rotY: Math.PI / 2 });
    props.add(r.ext, 'lamp', { x: CX - 12, z: 217 });
    props.add(r.ext, 'stall', { x: CX - 12, z: 209, rotY: -Math.PI / 2, text: 'BIKE PARTS', color: PINK });
    props.add(r.ext, 'barrier', { x: CX - 12, z: 234, rotY: Math.PI / 2, color: PINK });
    props.add(r.ext, 'cones', { x: CX - 12, z: 195, rotY: 0.3, color: 0xd8322a });
    // One parked real car at the circuit gate.
    try {
      const v = this.game.spawnVehicle('sedan', new THREE.Vector3(CX - 14, 0.9, 220), 0, PINK);
      v.input.handbrake = true; this.car = v;
    } catch { this.car = null; }
  }

  /** Pink planks + cyan bands and X-braces, bike-rack porch on the west face (the show side). One merged mesh. */
  private buildBarnFront(r: Room) {
    const xf = this.X(-HW) - 0.1;
    const parts: THREE.BufferGeometry[] = [];
    const col = new THREE.Color();
    const part = (hex: number, x: number, y: number, z: number, w: number, h: number, d: number, rz = 0, rx = 0) => {
      const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
      if (rz) g.rotateZ(rz); if (rx) g.rotateX(rx);
      g.translate(x, y, z);
      const n = g.getAttribute('position').count;
      const arr = new Float32Array(n * 3); col.setHex(hex);
      for (let i = 0; i < n; i++) { arr[i * 3] = col.r; arr[i * 3 + 1] = col.g; arr[i * 3 + 2] = col.b; }
      g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
      parts.push(g);
    };
    for (let i = 0; i < 10; i++) part(i % 2 ? PINK : PINK_D, xf, FY + H / 2, this.Z(-9 + i * 2), 0.08, H, 1.9); // pink planks
    for (const y of [1.15, 2.3, 3.45]) part(CYAN, xf - 0.02, FY + y, CZ, 0.09, 0.34, D); // cyan bands
    for (const s of [-1, 1]) part(CYAN, xf - 0.03, FY + H / 2, this.Z(s * 5.9), 0.1, H, 0.4);
    part(CYAN, xf - 0.04, FY + 1.7, this.Z(-4.4), 0.06, 0.22, 3.4, 0, 0.6); // X-brace over the windows
    part(CYAN, xf - 0.04, FY + 1.7, this.Z(-4.4), 0.06, 0.22, 3.4, 0, -0.6);
    part(CYAN, xf - 0.04, FY + 1.7, this.Z(4.4), 0.06, 0.22, 3.4, 0, 0.6);
    part(CYAN, xf - 0.04, FY + 1.7, this.Z(4.4), 0.06, 0.22, 3.4, 0, -0.6);
    part(0x6a4a26, this.X(-HW) - 1.7, FY + 2.9, CZ, 3.4, 0.08, 6.4, -0.32); // porch roof, sloping west
    for (const z of [-8, -4, 0, 4, 8]) part(STEEL, this.X(-HW) - 2.2, FY + 0.55, this.Z(z), 0.1, 1.1, 0.1); // bike-rack uprights
    part(STEEL, this.X(-HW) - 2.2, FY + 0.55, CZ, 0.1, 0.1, 16.4); // lower rack rail
    part(STEEL, this.X(-HW) - 2.2, FY + 1.1, CZ, 0.1, 0.1, 16.4); // upper rack rail
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.75 }));
    mesh.name = 'bikebarn-front'; mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    r.ext.add(mesh);
  }

  private person(female: boolean, x: number, z: number, yaw: number, kind: Person['kind']): CharacterModel {
    const m = new CharacterModel(female ? MODELS.woman : MODELS.man);
    m.applyLook(randomLook('casual', female, () => 0.2 + this.people.length * 0.17));
    m.object.position.set(x, FY, z); m.object.rotation.y = yaw; m.object.visible = false;
    this.room.group.add(m.object);
    m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
    this.people.push({ model: m, phase: this.people.length * 1.37, kind, home: { x, z, yaw } });
    return m;
  }

  private buildPeople() {
    this.person(false, this.X(-8.6), this.Z(-3.2), Math.PI / 2, 'mechanic');
    this.person(true, this.X(-2.4), this.Z(-2.6), 0.4, 'rider');
    this.person(false, this.X(1.8), this.Z(2.4), -0.6, 'rider');
    this.person(true, this.X(5.6), this.Z(-3.4), Math.PI, 'rider');
    this.person(false, this.X(7.8), this.Z(3.6), Math.PI, 'rider');
  }

  private tickRoom(t: number, dt: number) {
    const open = this.open();
    const near = Math.hypot(this.game.player.position.x - CX, this.game.player.position.z - CZ) < 300;
    for (const p of this.people) {
      p.model.object.visible = open;
      if (!open || !near) continue;
      p.model.update(dt);
      if (p.kind === 'rider') p.model.object.rotation.y = p.home.yaw + Math.sin(t * 0.35 + p.phase) * 0.12;
      else p.model.object.rotation.y = p.home.yaw + Math.sin(t * 0.4 + p.phase) * 0.08;
    }
  }

  private pumpTyre() {
    if (this.disposed || !this.open()) return;
    if (this.gaugeGreen()) {
      this.pressure = Math.min(1, this.pressure + 0.35); this.spinKick = 3;
      this.game.bus.emit('toast', { big: 'GREEN PUMP', small: `Tyre at ${Math.round(this.pressure * 100)}% - two green pumps fill it` });
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5 });
    } else {
      this.pressure = Math.min(1, this.pressure + 0.08); this.spinKick = 1;
      this.game.bus.emit('toast', { big: 'OFF-SPIN PUMP', small: `Small gain - ${Math.round(this.pressure * 100)}% - pump on the spin, not the bell` });
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.4 });
    }
  }

  private drifting() {
    const v = this.game.player.vehicle;
    if (v && v.slip > 0.35 && v.speedKmh > 25) return true;
    const b = (this.game as any).bikes?.active as Bike | undefined;
    if (b && b.driver === 'player' && Math.abs(b.speed) > 6 && Math.abs(b.lean) > 0.1) {
      b.forward(_fwd); _right.set(_fwd.z, 0, -_fwd.x);
      _lv.copy(b.body.linvel());
      return Math.abs(_lv.x * _right.x + _lv.z * _right.z) > 2.2;
    }
    return false;
  }

  private showGate(i: number) {
    if (i === this.shownGate || !this.arc || !this.gateLamp) return;
    this.shownGate = i;
    const [gx, gz] = GATES[i], [ox, oz] = GATE_OUT[i];
    this.arc.position.set(gx, 0.06, gz);
    this.arc.rotation.y = Math.atan2(ox, oz) - Math.PI / 2;
    this.gateLamp.position.set(gx + ox * 1.8, 2.35, gz + oz * 1.8);
    this.arc.visible = true; this.gateLamp.visible = true;
    this.gatePole?.setTRS(gx + ox * 1.8, 0, gz + oz * 1.8, 0.12, 2.2, 0.12); this.gatePole?.setVisible(true);
  }

  private hideGate() {
    this.shownGate = -1;
    if (this.arc) this.arc.visible = false;
    if (this.gateLamp) this.gateLamp.visible = false;
    this.gatePole?.setVisible(false);
  }

  private startRace() {
    if (this.disposed || this.race || !this.open()) return;
    if (!charge(this.game, PAY.petty, 'bikebarn drift gate')) { this.game.bus.emit('toast', { big: 'BIKE BARN', small: `${PAY.petty} dollars needed` }); return; }
    if (!this.game.player.vehicle) { // on foot: rent the bike, in a car the race runs in it
      const bikes = (this.game as any).bikes as { bikes: Bike[] } | undefined;
      if (!this.raceBike || !this.raceBike.mesh.parent) {
        this.raceBike = new Bike(this.game, BIKE_SPECS.sport, new THREE.Vector3(this.gatePos.x, 0.18, this.gatePos.z + 1.5), 0, PINK);
        bikes?.bikes.push(this.raceBike);
      } else {
        this.raceBike.body.setTranslation({ x: this.gatePos.x, y: 1, z: this.gatePos.z + 1.5 }, true);
        this.raceBike.stand();
      }
    }
    this.driftLatch = 0; this.wideLatch = 0;
    this.race = { left: 150, gate: 0, clean: 0, until: this.game.time + 900 };
    this.showGate(0);
    this.game.bus.emit('toast', { big: 'DRIFT GATE', small: `Drift wide, hold the gate - 6 clean gates, 150 seconds` });
  }

  private claimGate() {
    const r = this.race; if (!r || this.disposed) return;
    if (this.driftLatch > 0 && this.wideLatch > 0) {
      r.clean++; r.gate++;
      this.driftLatch = 0; this.wideLatch = 0;
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5 });
      if (r.gate >= GATES.length) {
        this.game.bus.emit('cash', { amount: PAY.job, reason: 'bikebarn drift gates - 6 clean' });
        this.game.bus.emit('toast', { big: 'DRIFT BANKED!', small: `6 clean gates - +${PAY.job} dollars` });
        this.race = null; this.hideGate(); this.hint.style.opacity = '0'; return;
      }
      this.showGate(r.gate);
      this.game.bus.emit('toast', { big: `CLEAN GATE ${r.clean}/6`, small: `Inside taken - next gate, ${Math.ceil(r.left)} s left` });
    } else if (this.driftLatch <= 0) {
      r.left -= 10;
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.4 });
      this.game.bus.emit('toast', { big: 'STRAIGHT LINE', small: `-10 seconds - drift wide before you claim the inside` });
    } else {
      this.game.bus.emit('toast', { big: 'TOO FAR INSIDE', small: 'Drift wide on the outside, then claim the inside' });
    }
  }

  private endRace(_ok: boolean, reason: string) {
    if (!this.race) return;
    this.race = null; this.hideGate(); this.hint.style.opacity = '0';
    this.game.bus.emit('toast', { big: 'RACE OVER', small: reason });
  }

  update(dt: number) {
    if (this.disposed || !this.room) return;
    const p = this.game.player.position;
    const distC = Math.hypot(p.x - CX, p.z - CZ);
    if (distC > 300) { this.hint.style.opacity = '0'; return; }
    this.visible = this.room.group.visible;
    if (distC < 150) this.game.frameBlips.push(this.blip);
    // Spin Pump gauge: the needle keeps spinning; only the green arc fills the tyre.
    this.phase += dt * (2.4 + this.spinKick);
    this.spinKick = Math.max(0, this.spinKick - dt * 2);
    this.pressure = Math.max(0.12, this.pressure - dt * 0.006);
    if (this.needle) this.needle.rotation.z = -this.phase;
    const green = this.gaugeGreen();
    const dim = !this.open();
    if (dim !== this.dimmed) { this.dimmed = dim; if (this.kitMat) this.kitMat.color.setScalar(dim ? 0.3 : 1); }
    if (this.race) {
      const r = this.race;
      r.left -= dt;
      if (r.left <= 0) { this.endRace(false, 'Time up - the drift gates stayed shut'); return; }
      if (this.raceBike && (this.game as any).bikes?.active === this.raceBike && this.raceBike.upright < 0.25) {
        (this.game as any).bikes?.dismount(true, 8);
        this.endRace(false, 'Crash - rental costs you'); return;
      }
      this.driftLatch = Math.max(0, this.driftLatch - dt);
      this.wideLatch = Math.max(0, this.wideLatch - dt);
      if (this.drifting()) {
        this.driftLatch = 1.2;
        const [gx, gz] = GATES[r.gate], [ox, oz] = GATE_OUT[r.gate];
        if ((p.x - gx) * ox + (p.z - gz) * oz > 0.5) this.wideLatch = 1.2;
      }
      this.glowMat.emissiveIntensity = this.driftLatch > 0 ? 3.2 : 1.4;
      const [gx, gz] = GATES[r.gate];
      if (Math.hypot(p.x - gx, p.z - gz) < 4.5) {
        (this.game as any).interact?.offer({
          id: `bikebarn-drift-gate-${r.gate}`, x: gx, y: 1.2, z: gz, r: 4.5, priority: 7, hold: 1, vehicleOk: true,
          label: this.driftLatch > 0 ? `Take inside ${r.clean + 1}/6 - drifting wide! Hold` : `Take inside ${r.clean + 1}/6 - drift wide first`,
          act: () => this.claimGate(),
        });
      }
      this.hint.textContent = `${this.driftLatch > 0 ? 'DRIFTING WIDE' : 'DRIFT WIDE'} - GATE ${r.clean + 1}/6 - ${Math.ceil(r.left)} s`;
      this.hint.style.opacity = '1';
      return;
    }
    this.glowMat.emissiveIntensity = green ? 2.4 : 0.7 + this.game.gfx.night * 0.5;
    if (this.game.dead || !this.open()) {
      this.hint.textContent = !this.open() && distC < 60 ? 'THE BIKE BARN - CLOSED (09:00-23:00)' : '';
      this.hint.style.opacity = this.hint.textContent ? '1' : '0';
      return;
    }
    const nearPump = this.dist(this.pumpPos.x, this.pumpPos.z) < 3;
    const nearGate = this.dist(this.gatePos.x, this.gatePos.z) < 4.5;
    const nearStand = this.dist(this.standPos.x, this.standPos.z) < 3.4;
    if (nearPump) {
      (this.game as any).interact?.offer({
        id: 'bikebarn-pump', x: this.pumpPos.x, y: 1.2, z: this.pumpPos.z, r: 3, priority: 6,
        label: green ? `PUMP - GAUGE GREEN! Tyre ${Math.round(this.pressure * 100)}%` : `PUMP - gauge spinning - Tyre ${Math.round(this.pressure * 100)}%`,
        act: () => this.pumpTyre(),
      });
      this.hint.textContent = green ? `GAUGE GREEN - pump now! Tyre ${Math.round(this.pressure * 100)}%` : `Pump on the green spin - Tyre ${Math.round(this.pressure * 100)}%`;
    } else if (nearGate) {
      (this.game as any).interact?.offer({
        id: 'bikebarn-drift-start', x: this.gatePos.x, y: 1.2, z: this.gatePos.z, r: 4.5, priority: 5, vehicleOk: true,
        label: `Drift Gate race - ${PAY.petty} dollars, 6 clean gates pays ${PAY.job} dollars`,
        act: () => this.startRace(),
      });
      this.hint.textContent = 'Drift Gate race - drift wide, take the inside';
    } else if (nearStand) {
      (this.game as any).interact?.offer({
        id: 'bikebarn-fix', x: this.standPos.x, y: 1.2, z: this.standPos.z, r: 3.4, priority: 4,
        label: `Fix a bike - ${PAY.petty} dollars, pays ${PAY.job} dollars`,
        act: () => {
          if (!charge(this.game, PAY.petty, 'bikebarn fix')) { this.game.bus.emit('toast', { big: 'BIKE BARN', small: `${PAY.petty} dollars needed` }); return; }
          this.game.bus.emit('cash', { amount: PAY.job, reason: 'bikebarn bike fix' });
          this.game.bus.emit('toast', { big: 'BIKE FIXED', small: `+${PAY.job} dollars` });
        },
      });
      this.hint.textContent = 'Fix a bike at the stands';
    } else { this.hint.style.opacity = '0'; return; }
    this.hint.style.opacity = '1';
  }

  dispose() {
    if (this.disposed) return; this.disposed = true;
    this.race = null; this.needle = null;
    this.hint?.remove();
    this.cones?.dispose(); this.cones = null;
    this.ring?.remove(); this.ring = null;
    this.gatePole?.remove(); this.gatePole = null;
    if (this.arc) { this.arc.geometry.dispose(); this.arc = null; }
    if (this.gateLamp) { this.gateLamp.geometry.dispose(); this.gateLamp = null; }
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) { try { this.game.removeVehicle(this.car); } catch { /* gone */ } }
    this.car = null;
    if (this.raceBike) {
      try {
        const bikes = (this.game as any).bikes as { bikes: Bike[] } | undefined;
        const i = bikes?.bikes.indexOf(this.raceBike) ?? -1; if (i >= 0 && bikes) bikes.bikes.splice(i, 1);
        if (this.raceBike.mesh.parent) this.raceBike.dispose();
      } catch { /* gone */ }
      this.raceBike = null;
    }
    try { this.glowMat?.dispose(); } catch { /* already gone */ }
    if (this.room) {
      try { dropInteriors((r) => r.group === this.room.group); } catch { /* no registry */ }
      for (const c of this.room.bodies) { try { this.game.world.removeCollider(c, false); } catch { /* gone */ } }
    }
    if (this.root) this.game.gfx.scene.remove(this.root);
    delete (this.game as any).bikeBarn;
  }
}

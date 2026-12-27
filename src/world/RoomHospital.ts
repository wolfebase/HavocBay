/**
 * S230 — Bayline General Hospital: a 26 x 14 m walk-in pavilion at block centre
 * (205, -287), north door facing -z. Room / INTERIORS pattern (id 'hospital'), so
 * InteriorLife opens the door and portal-culls the room. Inside: triage desk with
 * 3 beds, an operating theatre behind glass, pharmacy counter, 12-seat waiting
 * room, ambulance bay door and a staff locker nook. DO: hold the red tag at the
 * triage desk for 2 s to open the glass door (the first patient is always the
 * red / critical one, shown on the sign above the desk); serve all 8 patients
 * in order (A/D grade low/medium/critical, hold E 2 s) for 150-300 dollars.
 * Serving before the door opens closes it for 10 s. E at the theatre glass for
 * a 30 s surgery timing bar (3 hits, 2 pays); E at the pharmacy for a 6 dollar
 * medicine (+25 HP). Open 07:00-23:00. debug() for the on-air test.
 */
import * as THREE from 'three';
import { mats } from '../render/Mats';
import type { Game, System } from '../core/Game';
import { Room, doorMaterial, pane, glowPanel, glassMaterial } from './Interiors';
import { DressKit, sharedDressMaterial } from './DressKit';
import { dressPeople, type Crowd } from '../render/PeopleKit';
import { roomShell } from './RoomShell';
import { canvasTex } from './Materials';
import { props } from '../render/PropKit';

const CX = 205, CZ = -287;
const W = 26, D = 14, FY = 0.18, H = 4.2;
const HW = W / 2, HD = D / 2;
const WALL = 0xe8ecee, FLOOR = 0xb8c4c8, TEAL = 0x1f7a8a, RED = 0xc8323a, WHITE = 0xf4f6f6;
const STEEL = 0x8a969c, WOOD = 0x6b4a2a, BLANKET = 0x2a6a9a, SKIN = 0xd8a878;

const _peopleDummy = new THREE.Object3D();

const GRADES = ['LOW', 'MEDIUM', 'CRITICAL'];
const GRADE_COL = [0x3aa45a, 0xe8a33a, 0xc8323a]; // green / amber / red

export class RoomHospital implements System {
  static anchor = { x: CX, z: CZ, r: 40 };
  private room!: Room;
  private root: THREE.Group | null = null;
  private hint: HTMLDivElement;
  private lastHint = '';
  private door: THREE.Mesh | null = null;
  private doorGeo!: THREE.BoxGeometry;
  private tagSign: THREE.Mesh | null = null;
  private tagMat!: THREE.MeshBasicMaterial; // material 3 of 4: triage tag (colour changes)
  private tagGeo!: THREE.PlaneGeometry;
  private doorOpen = false;
  private doorAnim = 0;
  private lastDoorY = NaN;
  private doorLock = 0;
  private tagShown = -1;
  private people!: THREE.InstancedMesh;
  private folk: Crowd | null = null; // real people, see docs/COOKBOOK.md R25
  private bedMesh: THREE.Mesh | null = null;
  private marker!: THREE.Mesh;
  private signMat!: THREE.MeshBasicMaterial; // material 4 of 4: sign (shared basic, map)
  private vcMat!: THREE.MeshStandardMaterial; // material 1 of 4: vertex-colour, beds + people
  private glowMat!: THREE.MeshStandardMaterial; // material 2 of 4: glow, cross + marker
  private lastGlow = NaN;
  private peopleVisible = false;
  private lastPeopleYaw: number[] = [];
  private markerPt = -1;
  private lastMarkerScale = NaN;
  private peopleSpot: { x: number; z: number; yaw: number; phase: number }[] = [];
  private triagePts: { x: number; z: number; grade: number }[] = [];
  private triage: { idx: number; left: number; sel: number; hold: number } | null = null;
  private surgery: { t: number; hits: number } | null = null;
  private medUntil = 0;
  private shiftsDone = 0;
  private visible = false;

  private triageDesk = { x: CX - 7, z: CZ - 4.5 };
  private theatre = { x: CX + 4.8, z: CZ - 3.5 };
  private pharmacy = { x: CX + 9.5, z: CZ + 4 };

  constructor(private game: Game) {
    (game as any).hospital = this;
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffe9b8;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center;white-space:pre-line';
    game.hud.region('bc').appendChild(this.hint);
    this.build();
  }

  debug() {
    return {
      active: this.open(), visible: this.visible, x: CX, z: CZ,
      patients: this.peopleSpot.length, triage: this.triage ? this.triage.idx + 1 : 0,
      triaging: !!this.triage, surgery: !!this.surgery, shifts: this.shiftsDone,
      doorOpen: this.doorOpen, doorLock: Math.max(0, this.doorLock), firstTag: this.triage ? GRADE_COL[this.triagePts[this.triage.idx]?.grade ?? 2] : 0,
      tod: +this.game.gfx.timeOfDay.toFixed(2),
    };
  }

  private X(u: number) { return CX + u; }
  private Z(v: number) { return CZ + v; }
  private open() { const h = this.game.gfx.timeOfDay; return h >= 7 && h < 23; }
  private dist(x: number, z: number) { const p = this.game.player.position; return Math.hypot(p.x - x, p.z - z); }

  private build() {
    this.vcMat = mats.std({ vertexColors: true, roughness: 0.5 });
    this.glowMat = mats.unique({ color: 0xff2222, emissive: 0xff2222, emissiveIntensity: 1.4, roughness: 0.4 });
    const root = new THREE.Group(); root.name = 'hospital-root'; this.root = root; this.game.gfx.scene.add(root);
    const r = new Room('Hospital', this.game.world, root, 0xdff2ff);
    this.room = r; const k = r.kit;
    // floor + walls (north wall split for the door, south wall split for the ambulance bay)
    k.box(CX, FY, CZ, W, 0.02, D, FLOOR, 0, 0, 4);
    k.box(this.X(-7.2), FY, this.Z(-HD), 9.6, H, 0.15, WALL);
    k.box(this.X(7.2), FY, this.Z(-HD), 9.6, H, 0.15, WALL);
    k.box(CX, FY + 2.7, this.Z(-HD), 2.8, H - 2.7, 0.15, WALL);
    r.solid(this.X(-7.2), FY, this.Z(-HD), 4.8, H / 2, 0.08);
    r.solid(this.X(7.2), FY, this.Z(-HD), 4.8, H / 2, 0.08);
    r.solid(CX, FY + 2.7, this.Z(-HD), 1.4, (H - 2.7) / 2, 0.08);
    for (const s of [-1, 1]) { k.box(this.X(s * HW), FY, CZ, 0.15, H, D, WALL); r.solid(this.X(s * HW), FY, CZ, 0.08, H / 2, HD); }
    k.box(this.X(-9.6), FY, this.Z(HD), 7.2, H, 0.15, WALL);
    k.box(this.X(6.6), FY, this.Z(HD), 7.6, H, 0.15, WALL);
    k.box(this.X(-2), FY + 2.7, this.Z(HD), 3.4, H - 2.7, 0.15, WALL);
    r.solid(this.X(-9.6), FY, this.Z(HD), 3.6, H / 2, 0.08);
    r.solid(this.X(6.6), FY, this.Z(HD), 3.8, H / 2, 0.08);
    r.solid(this.X(-2), FY + 2.7, this.Z(HD), 1.7, (H - 2.7) / 2, 0.08);
    // glass slits flanking the north door
    for (const s of [-1, 1]) {
      k.box(this.X(s * 4.4), FY, this.Z(-HD), 2.2, 1.1, 0.15, WALL);
      k.box(this.X(s * 4.4), FY + 2.5, this.Z(-HD), 2.2, H - 2.5, 0.15, WALL);
      pane(r.ext, this.X(s * 4.4), FY + 1.1, this.Z(-HD), 2.2, 1.4, 0.03, 'hospital-glass');
      r.window(this.X(s * 4.4), FY + 1.8, this.Z(-HD), 0, -1, 1.1);
      r.impostor(glowPanel(this.X(s * 4.4), FY + 1.1, this.Z(-HD - 0.25), 2.2, 1.4, 0.02, 0xcfe8ff, 'hospital-impostor'));
    }
    r.ceiling(CX - HW, CZ - HD, CX + HW, CZ + HD, FY + H, 0xf6f8f8, true);
    for (const u of [-10, -6, -2, 2, 6, 10]) for (const v of [-4.5, 0, 4.5]) r.panel(this.X(u), FY + H, this.Z(v), 1.6, 0.7, 5);
    // red floor guide lines: triage (west) -> theatre (east) -> pharmacy (south-east)
    k.box(this.X(-9.4), FY, CZ, 0.12, 0.015, D - 1, RED, 0, 0, 2);
    k.box(CX, FY, this.Z(-5.6), W - 1, 0.015, 0.12, RED, 0, 0, 2);
    this.buildTriage(k, r);
    this.buildTriageDoor(k, r);
    this.buildTheatre(k, r);
    this.buildPharmacy(k, r);
    this.buildWaiting(k, r);
    this.buildLockers(k, r);
    this.buildPeople(r);
    r.door('swing', CX, FY, this.Z(-HD), 0, -1, 2.8, 2.7, doorMaterial(), TEAL);
    r.door('swing', this.X(-2), FY, this.Z(HD), 0, 1, 3.4, 2.7, doorMaterial(), 0xd8d8d0);
    r.tick = (t, dt) => this.tickRoom(t, dt);
    r.finish(new THREE.Vector3(CX - HW, FY, CZ - HD), new THREE.Vector3(CX + HW, FY + H, CZ + HD),
      { x: this.triageDesk.x, y: FY, z: this.triageDesk.z + 1, yaw: 0 }, { x: CX, z: this.Z(-HD), nx: 0, nz: -1, dist: 35 });
    // current-patient marker (triage only)
    this.marker = new THREE.Mesh(new THREE.CylinderGeometry(0.75, 0.75, 0.06, 24), this.glowMat);
    this.marker.name = 'hospital-marker'; this.marker.visible = false; r.group.add(this.marker);
    // exterior shell + signage
    const ex = new DressKit(256);
    ex.box(CX, FY + H, CZ, W + 0.3, 0.12, D + 0.3, 0x9aa8ac);
    for (const s of [-1, 1]) { ex.box(this.X(s * (HW + 0.05)), FY + H + 0.12, CZ, 0.2, 0.45, D + 0.3, TEAL); ex.box(CX, FY + H + 0.12, this.Z(s * (HD + 0.05)), W + 0.3, 0.45, 0.2, TEAL); }
    roomShell(r, ex, 0xe8ecee, false, 1);
    ex.flush(r.ext, 'hospital-shell', sharedDressMaterial(), 420, true);
    const signTex = canvasTex(880, 96, (g) => {
      g.fillStyle = '#0e2a30'; g.fillRect(0, 0, 880, 96);
      g.font = 'bold 46px Rajdhani, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.shadowColor = '#7fe8ff'; g.shadowBlur = 14; g.fillStyle = '#eafcff'; g.fillText('BAYLINE GENERAL HOSPITAL', 440, 50);
    });
    this.signMat = mats.basic({ map: signTex });
    const sign = new THREE.Mesh(new THREE.PlaneGeometry(16, 1.75), this.signMat);
    sign.position.set(CX, FY + H + 0.7, this.Z(-HD) - 0.14); sign.rotation.y = Math.PI; sign.name = 'hospital-sign'; r.ext.add(sign);
    // red cross, one merged glow mesh (shares glowMat with the triage marker)
    const cross = new THREE.Mesh(mergeGeo([new THREE.BoxGeometry(1.1, 1.1, 0.12).translate(0, 0.32, 0), new THREE.BoxGeometry(0.38, 1.9, 0.12).translate(0, 0.32, 0)]), this.glowMat);
    cross.position.set(this.X(-4.4), FY + 2.9, this.Z(-HD) - 0.12); cross.rotation.y = Math.PI; cross.name = 'hospital-cross'; cross.matrixAutoUpdate = false; cross.updateMatrix();
    r.ext.add(cross);
  }

  private buildTriage(k: DressKit, r: Room) {
    const d = this.triageDesk;
    k.box(d.x, FY, d.z, 4.4, 1.05, 0.9, TEAL);
    k.box(d.x, FY + 1.05, d.z, 4.6, 0.05, 1.0, WHITE);
    for (let i = 0; i < 5; i++) k.box(d.x - 1.6 + i * 0.8, FY + 1.1, d.z - 0.2, 0.45, 0.35, 0.35, [RED, 0xffd76a, 0x2f8a6b, 0x3a6ab8, 0xffffff][i], 0, 0.6);
    r.solid(d.x, FY, d.z, 2.2, 0.52, 0.45);
    r.look(d.x, FY, d.z + 1.4, 0);
    // beds along the west wall (static: one merged vertex-colour mesh, 3 triage + 2 recovery by the theatre)
    const bedTpl = [
      tintedBox(0.95, 0.28, 2.1, 0, 0.28, 0, WHITE),
      tintedBox(0.9, 0.16, 1.9, 0, 0.5, -0.1, BLANKET),
      tintedBox(0.7, 0.12, 0.45, 0, 0.6, -0.8, WHITE),
      tintedBox(0.1, 0.7, 0.1, 0, 0.55, 1.05, STEEL),
      tintedBox(0.1, 0.7, 0.1, 0, 0.55, -1.05, STEEL),
    ];
    const beds: [number, number, number][] = [
      [this.X(-11.6), this.Z(-4), Math.PI / 2], [this.X(-11.6), this.Z(0), Math.PI / 2], [this.X(-11.6), this.Z(4), Math.PI / 2],
      [this.X(11.4), this.Z(-5.4), Math.PI / 2], [this.X(11.4), this.Z(-1.6), Math.PI / 2],
    ];
    const parts: THREE.BufferGeometry[] = [];
    for (const b of beds) {
      const m = new THREE.Matrix4().compose(new THREE.Vector3(b[0], FY, b[1]), new THREE.Quaternion().setFromEuler(new THREE.Euler(0, b[2], 0)), new THREE.Vector3(1, 1, 1));
      for (const t of bedTpl) parts.push(t.clone().applyMatrix4(m));
    }
    bedTpl.forEach((t) => t.dispose());
    this.bedMesh = new THREE.Mesh(mergeGeo(parts), this.vcMat);
    this.bedMesh.name = 'hospital-beds'; this.bedMesh.matrixAutoUpdate = false; this.bedMesh.updateMatrix();
    r.group.add(this.bedMesh);
    for (const b of beds) r.solid(b[0], FY, b[1], 1.1, 0.35, 0.55);
    // triage patient spots (beds + waiting + pharmacy queue) — randomised grades each shift
    this.triagePts = [
      { x: this.X(-11.6), z: this.Z(-4), grade: 0 }, { x: this.X(-11.6), z: this.Z(0), grade: 1 }, { x: this.X(-11.6), z: this.Z(4), grade: 2 },
      { x: this.X(-1.5), z: this.Z(3.4), grade: 1 }, { x: this.X(0.5), z: this.Z(3.4), grade: 0 }, { x: this.X(2.5), z: this.Z(3.4), grade: 2 },
      { x: this.X(8.6), z: this.Z(3.2), grade: 1 }, { x: this.X(10.4), z: this.Z(3.2), grade: 0 },
    ];
  }

  /** Glass triage door between desk and beds + severity sign above the desk. */
  private buildTriageDoor(k: DressKit, r: Room) {
    const dx = this.X(-9.2), dz = this.Z(-4.5);
    k.box(dx - 1.7, FY, dz, 0.12, 2.3, 0.12, STEEL); k.box(dx + 1.7, FY, dz, 0.12, 2.3, 0.12, STEEL);
    k.box(dx, FY + 2.3, dz, 3.5, 0.1, 0.12, STEEL);
    this.doorGeo = new THREE.BoxGeometry(3.3, 2.2, 0.05);
    this.door = new THREE.Mesh(this.doorGeo, glassMaterial()); // shared glass; door anim moves it only
    this.door.position.set(dx, FY + 1.1, dz); this.door.name = 'hospital-triage-door'; r.group.add(this.door);
    this.tagGeo = new THREE.PlaneGeometry(2.0, 0.55);
    this.tagMat = mats.uniqueBasic({ color: 0x888888 });
    this.tagSign = new THREE.Mesh(this.tagGeo, this.tagMat);
    this.tagSign.position.set(this.triageDesk.x, FY + 2.05, this.triageDesk.z + 0.55); this.tagSign.name = 'hospital-tag-sign'; r.group.add(this.tagSign);
  }

  private openDoor() {
    if (!this.triage || this.doorOpen || this.doorLock > 0) return;
    const first = this.triagePts[0];
    if (first && first.grade === 2) {
      this.doorOpen = true;
      this.game.bus.emit('toast', { big: 'RED TAG — DOOR OPEN', small: 'Serve the patients in order' });
    } else {
      this.doorLock = 10;
      this.game.bus.emit('toast', { big: 'NOT A RED TAG', small: 'The door stays shut for 10 s' });
    }
  }

  private refreshTag() {
    if (!this.triage) { if (this.tagShown !== -1) { this.tagShown = -1; this.tagMat.color.setHex(0x888888); } return; }
    const g = this.triagePts[this.triage.idx]?.grade ?? 2;
    if (g === this.tagShown) return;
    this.tagShown = g;
    this.tagMat.color.setHex(GRADE_COL[g]);
  }

  private buildTheatre(k: DressKit, r: Room) {
    // glass partition at u = 5 (visual only — the theatre is open for the interaction)
    r.glass(this.X(5), FY, this.Z(-3.5), 0.06, 2.6, 7);
    k.box(this.X(5), FY, this.Z(-6.9), 0.1, 2.7, 0.1, STEEL);
    k.box(this.X(5), FY, this.Z(-0.1), 0.1, 2.7, 0.1, STEEL);
    k.boxC(this.X(5), FY + 2.65, this.Z(-3.5), 0.1, 0.08, 7, STEEL);
    // operating table + overhead lamp rig
    k.box(this.theatre.x + 0.8, FY, this.theatre.z, 1.0, 0.85, 2.4, STEEL);
    k.box(this.theatre.x + 0.8, FY + 0.85, this.theatre.z, 1.05, 0.08, 2.5, WHITE);
    k.box(this.theatre.x + 0.8, FY + 1.7, this.theatre.z, 0.08, 1.7, 0.08, STEEL);
    k.boxC(this.theatre.x + 0.8, FY + 1.72, this.theatre.z, 1.6, 0.14, 1.2, 0xf4f8ff, 0, 0, 0, 1.4);
    r.lamp(this.theatre.x + 0.8, FY + 1.6, this.theatre.z, 4.5);
    for (const du of [-1.4, 1.4]) k.box(this.theatre.x + du, FY, this.theatre.z + 1.6, 0.5, 1.0, 0.5, TEAL); // instrument trolleys
    k.box(this.X(8.5), FY, this.Z(-5.8), 2.6, 1.05, 0.8, WHITE); r.solid(this.X(8.5), FY, this.Z(-5.8), 1.3, 0.52, 0.4); // scrub sink unit
    k.boxC(this.X(8.5), FY + 2.4, this.Z(-5.8), 2.4, 0.5, 0.06, 0x9fd8e8, 0, 0, 0, 1.0); // "THEATRE 1" header
    r.look(this.theatre.x, FY, this.theatre.z + 1.2, Math.PI);
  }

  private buildPharmacy(k: DressKit, r: Room) {
    const p = this.pharmacy;
    k.box(p.x, FY, p.z, 4.6, 1.05, 0.9, WHITE);
    k.box(p.x, FY + 1.05, p.z, 4.8, 0.05, 1.0, TEAL);
    for (let i = 0; i < 6; i++) k.box(p.x - 1.9 + i * 0.76, FY + 1.1, p.z - 0.15, 0.4, 0.3, 0.3, [RED, 0x2f8a6b, 0xffd76a, 0x3a6ab8, 0x8a2f4a, 0xffffff][i], 0, 0.5);
    r.solid(p.x, FY, p.z, 2.3, 0.52, 0.45);
    // medicine shelves along the east wall
    for (let row = 0; row < 4; row++) {
      const z = this.Z(1.6 + row * 1.3);
      k.box(this.X(12.4), FY, z, 0.5, 2.2, 1.1, WOOD);
      for (let s = 0; s < 4; s++) k.box(this.X(12.4), FY + 0.45 + s * 0.45, z, 0.42, 0.32, 0.9, [RED, 0x2f8a6b, 0xffd76a, 0x3a6ab8][(row + s) % 4], 0, 0.3);
    }
    r.solid(this.X(12.4), FY, this.Z(3.6), 0.3, 1.1, 2.7);
    k.boxC(p.x, FY + 2.6, p.z - 1.2, 3.4, 0.55, 0.08, 0x2f8a6b, 0, 0, 0, 1.2); // pharmacy header
    r.look(p.x, FY, p.z + 1.4, Math.PI);
  }

  private buildWaiting(k: DressKit, r: Room) {
    for (const v of [2.6, 4.2]) for (const u of [-2.6, -0.9, 0.8, 2.5]) {
      props.add(r.group, 'bench', { x: this.X(u), y: FY, z: this.Z(v), rotY: Math.PI, scale: 1.5 / 1.8 });
      k.box(this.X(u - 0.6), FY + 0.5, this.Z(v), 0.3, 0.08, 0.4, 0xffd76a, 0, 0, 0.5); // magazine
      r.solid(this.X(u), FY, this.Z(v), 0.75, 0.25, 0.3);
    }
    k.box(this.X(-1.2), FY, this.Z(0.6), 1.2, 1.0, 1.0, WOOD); // info stand
    k.boxC(this.X(-1.2), FY + 1.05, this.Z(0.6), 1.3, 0.04, 1.1, 0x9fd8e8, 0, 0, 0, 0.8);
  }

  private buildLockers(k: DressKit, r: Room) {
    for (let i = 0; i < 6; i++) {
      const x = this.X(-10.6 + i * 1.15);
      k.box(x, FY, this.Z(6.4), 1.0, 2.1, 0.45, [0x3a6ab8, 0x2f8a6b, 0x8a2a2a, 0x6b4a8a][i % 4]);
      k.box(x, FY + 1.15, this.Z(6.4), 0.8, 0.05, 0.05, 0xd8d8d0);
    }
    r.solid(this.X(-7.7), FY, this.Z(6.4), 3.6, 1.05, 0.25);
    k.boxC(this.X(-7.7), FY + 2.5, this.Z(6.15), 3.2, 0.5, 0.06, 0xffffff, 0, 0, 0, 0.8); // STAFF ONLY
  }

  private buildPeople(r: Room) {
    const spots: { u: number; v: number; yaw: number; color: number }[] = [
      { u: 6.6, v: -3.5, yaw: -Math.PI / 2, color: 0xffffff }, { u: -6, v: -3, yaw: 0.2, color: 0xffffff },       // doctors
      { u: -9.9, v: -3.9, yaw: -Math.PI / 2, color: 0x2aa8b8 }, { u: 0, v: 1, yaw: 0.4, color: 0x2aa8b8 },           // nurses
      { u: 9.5, v: 5, yaw: Math.PI, color: 0x2f8a6b },                                                        // pharmacist
      // three lie on the beds, three sit on the back benches (feet 0.27 m in front of the seat), two queue at the pharmacy
      ...this.triagePts.map((p, i) => ({ u: i > 2 && i < 6 ? -0.9 + (i - 3) * 1.7 : p.x - CX, v: i < 3 ? p.z - CZ : i < 6 ? 3.93 : 3, yaw: i < 3 ? Math.PI / 2 : i < 6 ? Math.PI : 0, color: [0xb85a2a, 0x4a4a52, 0x9a3a5a, 0x3a6ab8, 0x6b4a8a, 0x2f6b4a, 0xd8a838, 0x8a2a2a][i] })),
    ];
    const body = new THREE.CylinderGeometry(0.22, 0.3, 1.35, 8);
    const head = new THREE.SphereGeometry(0.17, 10, 8); head.translate(0, 0.9, 0);
    const geo = mergeGeo([body, head]);
    this.people = new THREE.InstancedMesh(geo, this.vcMat, spots.length);
    this.people.name = 'hospital-people';
    const col = new THREE.Color();
    spots.forEach((s, i) => {
      this.peopleSpot.push({ x: this.X(s.u), z: this.Z(s.v), yaw: s.yaw, phase: i * 1.31 });
      this.lastPeopleYaw[i] = NaN;
      this.people.setColorAt(i, col.setHex(s.color));
    });
    r.group.add(this.people);
    this.folk = dressPeople(this.people, 'casual', { trial: true, owner: this.people, still: () => true, act: (i) => (i < 5 ? (i === 3 ? 'talk' : 'work') : i < 8 ? 'lie' : i < 11 ? 'sit' : 'stand'), look: (i) => (i < 2 ? { top: 0xffffff, bag: null, coat: false } : i < 5 ? { top: i === 4 ? 0x2f8a6b : 0x2aa8b8, bottom: i === 4 ? 0x2a2a2e : 0x2aa8b8, bag: null, coat: false, jacket: null, tie: null } : { bag: null }) });
  }

  private tickRoom(t: number, dt: number) {
    void dt;
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ, d2 = dx * dx + dz * dz;
    if (d2 > 300 * 300) return; // far: no visibility or matrix writes at all
    const want = d2 <= 60 * 60 || this.open(); // never hide within 60 m of the camera
    if (want !== this.peopleVisible) { this.peopleVisible = want; this.people.visible = want; }
    if (!want) return;
    let dirty = false;
    for (let i = 0; i < this.peopleSpot.length; i++) {
      const s = this.peopleSpot[i];
      const q = Math.round(((i > 4 && i < 11) ? 0 : Math.sin(t * 0.5 + s.phase) * 0.1) / 0.02) * 0.02;
      if (q === this.lastPeopleYaw[i]) continue; // unchanged: no matrix write
      this.lastPeopleYaw[i] = q;
      _peopleDummy.position.set(s.x, FY + (i > 4 && i < 8 ? 0.58 : i > 7 && i < 11 ? -0.07 : 0), s.z);
      _peopleDummy.rotation.set(0, s.yaw + q, 0);
      _peopleDummy.scale.setScalar(1); _peopleDummy.updateMatrix();
      this.people.setMatrixAt(i, _peopleDummy.matrix);
      dirty = true;
    }
    if (dirty) this.people.instanceMatrix.needsUpdate = true;
  }

  private setHint(text: string) { if (text === this.lastHint) return; this.lastHint = text; this.hint.textContent = text; this.hint.style.display = text ? '' : 'none'; }

  private startTriage() {
    for (const p of this.triagePts) p.grade = Math.floor(Math.random() * 3);
    this.triagePts[0].grade = 2; // the most critical patient goes first — red is the ticket
    this.triage = { idx: 0, left: 300, sel: 1, hold: 0 };
    this.doorOpen = false; this.doorLock = 0; this.tagShown = -1; this.refreshTag();
    this.game.bus.emit('toast', { big: 'TRIAGE SHIFT', small: 'First patient is RED — hold the red tag at the desk for 2 s' });
  }

  private finishTriage(pay: number) {
    this.triage = null; if (this.marker.visible) this.marker.visible = false; this.doorOpen = false; this.tagShown = 999; this.refreshTag(); this.shiftsDone++;
    this.game.bus.emit('cash', { amount: pay, reason: 'triage shift' });
    this.game.bus.emit('toast', { big: 'TRIAGE DONE', small: `All 8 sorted — ${pay} dollars` });
  }

  private updateTriage(dt: number) {
    const tr = this.triage!;
    tr.left -= dt;
    this.doorLock = Math.max(0, this.doorLock - dt);
    this.refreshTag();
    if (tr.left <= 0) { this.triage = null; if (this.marker.visible) this.marker.visible = false; this.doorOpen = false; this.refreshTag(); this.game.bus.emit('toast', { big: 'SHIFT OVER', small: 'The queue grew too long — no pay' }); return; }
    const pt = this.triagePts[tr.idx];
    if (!this.marker.visible) this.marker.visible = true;
    if (this.markerPt !== tr.idx) { this.markerPt = tr.idx; this.marker.position.set(pt.x, FY + 0.04, pt.z); }
    const ms = Math.round((1 + 0.12 * Math.sin(this.game.time * 6)) * 100) / 100;
    if (ms !== this.lastMarkerScale) { this.lastMarkerScale = ms; this.marker.scale.setScalar(ms); }
    if (this.game.input.pressed('KeyA')) tr.sel = (tr.sel + 2) % 3;
    if (this.game.input.pressed('KeyD')) tr.sel = (tr.sel + 1) % 3;
    const near = this.dist(pt.x, pt.z) < 3.2 && !this.game.player.vehicle;
    const nearDesk = this.dist(this.triageDesk.x, this.triageDesk.z + 1.2) < 2.6;
    if (!this.doorOpen && this.doorLock <= 0 && nearDesk && !this.game.player.vehicle && !this.game.dead)
      (this.game as any).interact?.offer({ id: 'hospital-red-tag', x: this.triageDesk.x, y: FY + 1, z: this.triageDesk.z + 1.2, r: 3, priority: 4, hold: 2, label: `Hold red tag — open triage door (${GRADES[pt.grade]} first)`, act: () => this.openDoor() });
    if (near && !this.doorOpen) {
      // serving before the red tag opens the door shuts it again
      if (this.game.input.down('KeyE') && this.doorLock <= 0) {
        tr.hold += dt;
        if (tr.hold >= 1) { tr.hold = 0; this.doorLock = 10; this.game.bus.emit('toast', { big: pt.grade === 0 ? 'GREEN FIRST — DOOR SHUT' : 'DOOR SHUT', small: 'Hold the red tag at the desk first — 10 s' }); }
      } else tr.hold = 0;
    } else if (near && this.game.input.down('KeyE')) {
      tr.hold += dt;
      if (tr.hold >= 2) {
        tr.hold = 0;
        if (tr.sel === pt.grade) {
          tr.idx++;
          if (tr.idx >= this.triagePts.length) { this.finishTriage(150 + Math.round(tr.left * 0.5)); return; }
        } else this.game.bus.emit('toast', { big: 'WRONG GRADE', small: `Patient ${tr.idx + 1} needed ${GRADES[pt.grade]} — try again` });
      }
    } else tr.hold = Math.max(0, tr.hold - dt * 2);
    const bar = '█'.repeat(Math.min(10, Math.floor(tr.hold / 2 * 10))) + '░'.repeat(10 - Math.min(10, Math.floor(tr.hold / 2 * 10)));
    this.setHint(`TRIAGE ${tr.idx + 1}/8 · ${Math.ceil(tr.left)}s · ${GRADES[pt.grade]} next\n${this.doorLock > 0 ? `Door shut — ${Math.ceil(this.doorLock)}s` : !this.doorOpen ? 'Hold the red tag at the desk to open the door' : near ? `A/D grade: ${GRADES[tr.sel]}  ·  hold E [${bar}]` : 'Go to the highlighted patient'}`);
  }

  private updateSurgery(dt: number) {
    const s = this.surgery!;
    s.t += dt;
    const phase = (s.t * 0.9) % 2;
    const pos = phase < 1 ? phase : 2 - phase;
    const inGreen = pos >= 0.42 && pos <= 0.62;
    const bar = '─'.repeat(Math.floor(pos * 30)) + (inGreen ? '▣' : '◆') + '─'.repeat(30 - Math.floor(pos * 30));
    this.setHint(`SURGERY ${s.hits}/3 · ${Math.max(0, Math.ceil(30 - s.t))}s\n[${bar}]  ${inGreen ? 'E NOW!' : 'wait for green…'}`);
    if (this.game.input.pressed('KeyE')) {
      if (inGreen) {
        s.hits++;
        this.game.shake = Math.max(this.game.shake, 0.04);
        if (s.hits >= 3) { this.surgery = null; this.game.bus.emit('cash', { amount: 200, reason: 'surgery' }); this.game.bus.emit('toast', { big: 'SURGERY SUCCESS', small: 'Flawless — 200 dollars' }); return; }
      } else this.game.bus.emit('toast', { big: 'STEADY HANDS', small: 'That cut missed the mark' });
    }
    if (s.t >= 30) {
      this.surgery = null;
      if (s.hits >= 2) { const pay = 100 + (s.hits - 2) * 100; this.game.bus.emit('cash', { amount: pay, reason: 'surgery' }); this.game.bus.emit('toast', { big: 'SURGERY HELD', small: `${s.hits} good hits — ${pay} dollars` }); }
      else this.game.bus.emit('toast', { big: 'SURGERY FAILED', small: `${s.hits} good hits — the consultant steps in` });
    }
  }

  update(dt: number) {
    const p = this.game.player.position;
    const dx = p.x - CX, dz = p.z - CZ, d2 = dx * dx + dz * dz;
    if (d2 > 300 * 300 && !this.triage && !this.surgery) return; // far: no writes at all (running jobs keep ticking)
    const vis = this.room.group.visible; if (vis !== this.visible) this.visible = vis;
    const gr = Math.round((0.6 + this.game.gfx.night * 1.6) * 100) / 100;
    if (gr !== this.lastGlow) { this.lastGlow = gr; this.glowMat.emissiveIntensity = gr; }
    if (d2 < 150 * 150) this.game.frameBlips.push({ x: CX, z: CZ, color: '#ff5a5a' });
    const target = this.doorOpen ? 1 : 0;
    const nextAnim = Math.abs(target - this.doorAnim) < 0.002 ? target : this.doorAnim + (target - this.doorAnim) * Math.min(1, dt * 5);
    if (nextAnim !== this.doorAnim) {
      this.doorAnim = nextAnim;
      if (this.door) { const y = FY + 1.1 + nextAnim * 1.95; if (y !== this.lastDoorY) { this.lastDoorY = y; this.door.position.y = y; } }
    }
    if (this.triage) { this.updateTriage(dt); return; }
    if (this.surgery) { this.updateSurgery(dt); return; }
    if (d2 > 600 * 600 || this.game.player.vehicle) { this.setHint(''); return; }
    if (!this.open()) {
      const tod = this.game.gfx.timeOfDay;
      this.setHint(Math.hypot(p.x - CX, p.z - CZ) < 60 ? 'BAYLINE GENERAL HOSPITAL — CLOSED (07:00-23:00)' : '');
      void tod; return;
    }
    const nearDesk = this.dist(this.triageDesk.x, this.triageDesk.z + 1.2) < 2.6;
    const nearTheatre = this.dist(this.theatre.x, this.theatre.z) < 3.2;
    const nearPharm = this.dist(this.pharmacy.x, this.pharmacy.z + 1.4) < 2.6;
    const medReady = this.game.time >= this.medUntil;
    this.setHint(nearTheatre ? 'Surgery timing bar (30 s, 2 hits pays)' : nearPharm ? (medReady ? 'Medicine · 6 dollars · +25 HP' : 'MEDICINE — 30 s cooldown') : nearDesk ? 'Triage shift (8 patients, red tag first)' : '');
    if (!this.game.player.vehicle && !this.game.dead) {
      if (nearTheatre) (this.game as any).interact?.offer({ id: 'hospital-theatre', x: this.theatre.x, y: FY + 1, z: this.theatre.z, r: 3.2, priority: 3, label: 'Surgery timing bar (30 s, 2 hits pays)', act: () => { this.surgery = { t: 0, hits: 0 }; this.game.bus.emit('toast', { big: 'THEATRE 1', small: 'Hit E in the green zone — 3 hits' }); } });
      if (nearPharm && medReady) (this.game as any).interact?.offer({ id: 'hospital-pharmacy', x: this.pharmacy.x, y: FY + 1, z: this.pharmacy.z + 1.4, r: 3, priority: 3, label: 'Medicine · 6 dollars · +25 HP', act: () => {
        if (this.game.player.cash < 6) this.game.bus.emit('toast', { big: 'PHARMACY', small: 'Medicine is 6 dollars' });
        else { this.game.bus.emit('cash', { amount: -6, reason: 'medicine' }); this.game.player.health = Math.min(100, this.game.player.health + 25); this.medUntil = this.game.time + 30; this.game.bus.emit('toast', { big: 'MEDICINE', small: '+25 HP — feel better soon' }); }
      } });
      if (nearDesk) (this.game as any).interact?.offer({ id: 'hospital-triage-start', x: this.triageDesk.x, y: FY + 1, z: this.triageDesk.z + 1.2, r: 3, priority: 3, label: 'Triage shift — 8 patients, red tag first', act: () => this.startTriage() });
    }
  }

  busy() { return !!this.triage || !!this.surgery; }

  dispose() {
    this.triage = null; this.surgery = null;
    this.folk?.dispose(); this.folk = null;
    if (this.root) { this.game.gfx.scene.remove(this.root); this.root = null; }
    this.hint.remove();
    this.doorGeo?.dispose(); this.tagGeo?.dispose(); this.tagMat?.dispose();
    this.signMat?.dispose(); this.glowMat.dispose();
    this.bedMesh?.geometry.dispose(); this.people?.geometry.dispose(); this.marker?.geometry.dispose();
    this.bedMesh = null;
    delete (this.game as any).hospital;
  }
}

function tintedBox(w: number, h: number, d: number, x: number, y: number, z: number, color: number): THREE.BufferGeometry {
  const g = new THREE.BoxGeometry(w, h, d).translate(x, y, z);
  g.setAttribute('color', new THREE.BufferAttribute(new Float32Array(g.getAttribute('position').count * 3).fill(1), 3));
  const c = new THREE.Color(color);
  const col = g.getAttribute('color');
  for (let i = 0; i < col.count; i++) col.setXYZ(i, c.r, c.g, c.b);
  return g;
}

function mergeGeo(parts: THREE.BufferGeometry[]): THREE.BufferGeometry {
  const geo = new THREE.BufferGeometry();
  const pos: number[] = [], col: number[] = [];
  for (const g of parts) {
    const gg = g.index ? g.toNonIndexed() : g;
    const p = gg.getAttribute('position');
    for (let i = 0; i < p.count; i++) {
      pos.push(p.getX(i), p.getY(i), p.getZ(i));
      const c = gg.getAttribute('color');
      if (c) col.push(c.getX(i), c.getY(i), c.getZ(i)); else col.push(1, 1, 1);
    }
  }
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  geo.computeVertexNormals();
  return geo;
}

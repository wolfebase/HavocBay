/**
 * S256 — Tidewater Trauma Centre: a 28 x 16 m walk-in emergency department at block
 * centre (205, -205), north door at (205, -197) facing -z. Room / INTERIORS pattern
 * (id 'trauma'), so InteriorLife opens the door and portal-culls the room. Inside:
 * a triage desk, 6 curtained bays, a 2-bed surgery theatre behind glass, a pharmacy
 * window, a 12-seat waiting room and a vending wall, with an ambulance bay outside.
 * 2 doctors, 3 nurses, 1 porter and 8 patients cycle through on 24-hour routines.
 * DO: an ambulance arrives at the bay every 60 s; the bay sign shows its curtain
 * (red / amber / green) 10 s ahead — set the curtain at the bay (A/D or tap the
 * prompt) and a match pays PAY.petty and opens the surgery bay, a mismatch sends
 * the patient to the corridor and delays the next ambulance by 10 s. 6 matches
 * in a shift pays 180-350 dollars. E at a surgery bay (while open) for a 3-step
 * surgery minigame (scalpel / clamp / stitch, hold E 2 s); E at the vending wall
 * for a 5 dollar coffee (+10 HP, 30 s cooldown). debug() for the on-air test.
 */
import * as THREE from 'three';
import type { Game, System } from '../core/Game';
import { Room, doorMaterial, pane, glowPanel } from './Interiors';
import { DressKit, sharedDressMaterial } from './DressKit';
import { roomShell } from './RoomShell';
import { canvasTex } from './Materials';
import { mats } from '../render/Mats';
import { PAY } from '../systems/Bank';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';

const CX = 205, CZ = -205;
const W = 28, D = 16, FY = 0.18, H = 4.2;
const HW = W / 2, HD = D / 2;
const WHITE = 0xe8ecec, TEAL = 0x1f7a7a, RED = 0xc22e2e, AMBER = 0xe8a33a, GREEN = 0x3aa45a;
const GREY = 0x8a9296, DARK = 0x39424a, WOOD = 0x6b4a2a, FLOOR = 0xb8c4c8, CURTAIN = 0x5a8aa8;
const GRADES = ['red', 'amber', 'green'] as const;
const GRADE_COL: Record<string, number> = { red: RED, amber: AMBER, green: GREEN };
const TOOLS = ['scalpel', 'clamp', 'stitch'] as const;

interface Pat { x: number; z: number; yaw: number; stage: number; t: number; dur: number; phase: number }

export class RoomTraumaCentre implements System {
  static anchor = { x: CX, z: CZ, r: 45 };
  private room!: Room;
  private root: THREE.Group | null = null;
  private hint: HTMLDivElement;
  private lastHint = '';
  private signMat!: THREE.MeshStandardMaterial;
  private baySignMat!: THREE.MeshBasicMaterial;
  private baySignGeo!: THREE.PlaneGeometry;
  private bayStripMat!: THREE.MeshStandardMaterial;
  private bayStripGeo!: THREE.BoxGeometry;
  private beds!: THREE.InstancedMesh;
  private patients!: THREE.InstancedMesh;
  private pats: Pat[] = [];
  private surgery: { i: number; sel: number; hold: number; steps: string[] } | null = null;
  private coffeeUntil = 0;
  private visible = false;
  private dummy = new THREE.Object3D();
  private col = new THREE.Color();
  private cycleT = 8; // first announcement soon after boot
  private announce: { grade: number; t: number } | null = null;
  private sel = 0;
  private matches = 0;
  private penalty = 0;
  private bayOpenT = 0;
  private ambulance: Vehicle | null = null;
  private ambT = 0;

  private triagePos = { x: CX - 9, z: CZ - 5.6 };
  private surgeryPos = { x: CX + 9.5, z: CZ + 3.4 };
  private vendingPos = { x: CX + 12.4, z: CZ - 6.4 };
  private bayPos = { x: CX + 7, z: CZ - HD - 4 };

  constructor(private game: Game) {
    (game as any).trauma = this;
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#cfeeff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hint);
    this.build();
  }

  debug() {
    return {
      active: true, visible: this.visible, x: CX, z: CZ,
      patients: this.pats.length, surgery: !!this.surgery,
      matches: this.matches, curtain: this.announce ? GRADES[this.announce.grade] : null,
      picked: this.announce ? GRADES[this.sel] : null, bayOpen: this.bayOpenT > 0,
      nextIn: Math.max(0, Math.ceil(this.announce ? this.announce.t : this.cycleT)),
      tod: +this.game.gfx.timeOfDay.toFixed(2),
    };
  }

  private setHint(text: string) { if (text === this.lastHint) return; this.lastHint = text; this.hint.textContent = text; this.hint.style.display = text ? '' : 'none'; }

  private X(u: number) { return CX + u; }
  private Z(v: number) { return CZ + v; }
  private dist(x: number, z: number) { const p = this.game.player.position; return Math.hypot(p.x - x, p.z - z); }
  private pay(amount: number, reason: string) { this.game.bus.emit('cash', { amount, reason }); }

  private build() {
    const root = new THREE.Group(); root.name = 'trauma-root'; this.root = root; this.game.gfx.scene.add(root);
    const r = new Room('Trauma', this.game.world, root, 0xd8ecff);
    this.room = r;
    const k = r.kit;
    // vinyl floor + tile border
    k.box(CX, FY, CZ, W, 0.02, D, FLOOR, 0, 0, 4);
    k.box(CX, FY, this.Z(-HD + 0.3), W, 0.03, 0.6, TEAL, 0, 0, 4);
    k.box(CX, FY, this.Z(HD - 0.3), W, 0.03, 0.6, TEAL, 0, 0, 4);
    // south wall + side walls
    k.box(CX, FY, this.Z(HD), W, H, 0.15, WHITE);
    r.solid(CX, FY, this.Z(HD), HW, H / 2, 0.08);
    for (const s of [-1, 1]) { k.box(this.X(s * HW), FY, CZ, 0.15, H, D, WHITE); r.solid(this.X(s * HW), FY, CZ, 0.08, H / 2, HD); }
    // north wall: door gap (2.8 m) + two window gaps
    k.box(this.X(-9.9), FY, this.Z(-HD), 8.2, H, 0.15, WHITE);
    k.box(this.X(9.9), FY, this.Z(-HD), 8.2, H, 0.15, WHITE);
    k.box(CX, FY + 2.7, this.Z(-HD), 2.8, H - 2.7, 0.15, WHITE);
    r.solid(this.X(-9.9), FY, this.Z(-HD), 4.1, H / 2, 0.08);
    r.solid(this.X(9.9), FY, this.Z(-HD), 4.1, H / 2, 0.08);
    r.solid(CX, FY + 2.7, this.Z(-HD), 1.4, (H - 2.7) / 2, 0.08);
    for (const s of [-1, 1]) {
      k.box(this.X(s * 4.6), FY, this.Z(-HD), 2.6, 1.1, 0.15, WHITE);
      k.box(this.X(s * 4.6), FY + 2.5, this.Z(-HD), 2.6, H - 2.5, 0.15, WHITE);
      pane(r.ext, this.X(s * 4.6), FY + 1.1, this.Z(-HD), 2.6, 1.4, 0.03, 'trauma-glass');
      r.window(this.X(s * 4.6), FY + 1.8, this.Z(-HD), 0, -1, 1.3);
      r.impostor(glowPanel(this.X(s * 4.6), FY + 1.1, this.Z(-HD - 0.25), 2.6, 1.4, 0.02, 0xd8ecff, 'trauma-impostor'));
    }
    r.ceiling(CX - HW, CZ - HD, CX + HW, CZ + HD, FY + H, 0xf2f6f6, true);
    for (const u of [-10, -5, 0, 5, 10]) for (const v of [-5.2, 0, 5.2]) r.panel(this.X(u), FY + H, this.Z(v), 1.6, 0.7, 5.2);
    this.buildBays(k, r);
    this.buildTheatre(k, r);
    this.buildWaiting(k, r);
    this.buildServices(k, r);
    this.buildStaff(r);
    this.buildBeds(r);
    r.door('swing', CX, FY, this.Z(-HD), 0, -1, 2.8, 2.7, doorMaterial(), 0x1f7a7a);
    r.finish(new THREE.Vector3(CX - HW, FY, CZ - HD), new THREE.Vector3(CX + HW, FY + H, CZ + HD),
      { x: this.triagePos.x, y: FY, z: this.triagePos.z + 1, yaw: 0 }, { x: CX, z: this.Z(-HD), nx: 0, nz: -1, dist: 35 });
    this.buildExterior(r);
  }

  /** 6 curtained bays along the west wall: bed frame, pillow, curtain, monitor. */
  private buildBays(k: DressKit, r: Room) {
    for (let i = 0; i < 6; i++) {
      const z = CZ - 6 + i * 2.35;
      const x = CX - HW + 1.15;
      k.box(x, FY, z, 1.6, 0.5, 0.7, WHITE); // bed base
      k.box(x, FY + 0.55, z, 1.4, 0.12, 0.55, 0x9fc8d8); // mattress
      k.box(x + 0.55, FY + 0.62, z, 0.3, 0.1, 0.5, WHITE); // pillow
      k.box(x, FY + 0.5, z - 0.42, 0.1, 0.9, 0.08, GREY); // headboard
      k.box(x - 0.85, FY + 1.15, z, 0.08, 2.2, 1.5, CURTAIN, 0, 0.25); // curtain
      k.box(x + 0.9, FY + 1.3, z - 0.6, 0.45, 0.35, 0.06, 0x10222a, 0, 1.0); // monitor
      k.box(x + 0.9, FY + 0.95, z - 0.6, 0.05, 0.4, 0.05, DARK);
      r.solid(x, FY, z, 0.8, 0.3, 0.4);
      r.look(x + 1.6, FY, z, Math.PI / 2);
    }
  }

  /** Surgery theatre behind glass (east), 2 beds + instrument trolley. */
  private buildTheatre(k: DressKit, r: Room) {
    const x0 = CX + 6.2, x1 = CX + HW;
    k.box((x0 + x1) / 2, FY, this.Z(HD - 0.12), x1 - x0, H, 0.12, DARK);
    r.solid((x0 + x1) / 2, FY, this.Z(HD - 0.12), (x1 - x0) / 2, H / 2, 0.07);
    k.box(x0 - 0.06, FY + 1.1, CZ + 3.4, 0.12, 1.5, 7.2, GREY); // glass frame front
    r.glass(x0 - 0.06, FY + 1.1, CZ + 3.4, 0.06, 1.5, 7.2);
    k.box(x0 - 0.06, FY + 2.6, CZ + 3.4, 0.12, H - 2.6, 7.2, WHITE);
    for (let i = 0; i < 2; i++) {
      const z = CZ + 1.4 + i * 3.4;
      k.box(CX + 10.4, FY, z, 1.9, 0.55, 0.8, WHITE);
      k.box(CX + 10.4, FY + 0.6, z, 1.7, 0.12, 0.6, 0xd8a8a8);
      k.box(CX + 10.4, FY + 1.1, z - 0.5, 0.4, 0.3, 0.06, 0x10222a, 0, 1.2);
      r.solid(CX + 10.4, FY, z, 0.95, 0.3, 0.45);
    }
    k.box(CX + 8.2, FY, CZ + 5.6, 1.1, 0.9, 0.6, GREY); // trolley
    k.box(CX + 8.2, FY + 0.95, CZ + 5.6, 1.2, 0.05, 0.7, 0xd0d8dc);
    // surgery-bay open strip above the glass (glows when a curtain match opens the bay)
    this.bayStripGeo = new THREE.BoxGeometry(0.14, 0.22, 7.2);
    this.bayStripMat = mats.unique({ color: 0x222222, emissive: 0x33ff88, emissiveIntensity: 0.05, roughness: 0.4 });
    const strip = new THREE.Mesh(this.bayStripGeo, this.bayStripMat);
    strip.position.set(x0 - 0.06, FY + 2.9, CZ + 3.4); strip.name = 'trauma-bay-strip'; r.group.add(strip);
    r.look(CX + 5.4, FY, CZ + 3.4, Math.PI / 2);
  }

  /** Waiting room (south-west): 12 seats in 3 rows + magazine rack. */
  private buildWaiting(k: DressKit, r: Room) {
    for (let row = 0; row < 3; row++) for (let i = 0; i < 4; i++) {
      const x = CX - 11 + i * 1.5, z = CZ + 3.6 + row * 1.5;
      k.box(x, FY, z, 1.2, 0.45, 0.55, TEAL);
      k.box(x, FY + 0.5, z + 0.28, 1.2, 0.7, 0.12, TEAL);
      r.seat(x, FY, z, Math.PI);
      r.solid(x, FY, z, 0.6, 0.25, 0.3);
    }
    k.box(CX - 11, FY, CZ + 6.6, 3.2, 1.1, 0.4, WOOD); // rack
    for (let i = 0; i < 5; i++) k.box(CX - 12 + i * 0.55, FY + 1.15, CZ + 6.6, 0.45, 0.55, 0.03, [RED, AMBER, GREEN, 0x3a6ab8, 0x8a4ab8][i]);
  }

  /** Triage desk, pharmacy window, vending wall. */
  private buildServices(k: DressKit, r: Room) {
    const t = this.triagePos;
    k.box(t.x, FY, t.z, 4.4, 1.05, 0.9, TEAL);
    k.box(t.x, FY + 1.05, t.z, 4.6, 0.05, 1.0, WHITE);
    for (let i = 0; i < 3; i++) k.box(t.x - 1.3 + i * 1.3, FY + 1.1, t.z, 0.9, 0.5, 0.6, [RED, AMBER, GREEN][i], 0, 0.7);
    r.solid(t.x, FY, t.z, 2.2, 0.52, 0.45);
    // pharmacy window (north-east)
    const px = CX + 9.5, pz = CZ - 6.2;
    k.box(px, FY, pz, 3.6, 1.1, 0.5, WHITE);
    k.box(px, FY + 1.15, pz, 3.8, 0.06, 0.6, TEAL);
    for (let i = 0; i < 6; i++) k.box(px - 1.5 + i * 0.6, FY + 1.22, pz, 0.45, 0.35, 0.35, [0x3aa45a, 0xe8a33a, 0x3a6ab8, 0xc22e2e, 0x8a4ab8, 0x2f8a6b][i]);
    r.solid(px, FY, pz, 1.8, 0.55, 0.3);
    // vending wall (east wall)
    for (let i = 0; i < 3; i++) {
      const z = CZ - 6.4 + i * 1.6;
      k.box(CX + HW - 0.45, FY, z, 0.7, 1.8, 1.3, i === 1 ? RED : TEAL, 0, 0.5);
      k.box(CX + HW - 0.75, FY + 1.2, z, 0.1, 0.7, 1.0, 0xd8f0ff, 0, 0.8);
    }
    r.solid(CX + HW - 0.45, FY, CZ - 6.4, 0.35, 0.9, 2.2);
  }

  /** Staff: 2 doctors, 3 nurses, 1 porter — static instanced figures, gentle sway. */
  private buildStaff(r: Room) {
    const spots: [number, number, number][] = [
      [this.triagePos.x, this.triagePos.z - 1.1, 0], [CX - 4.5, CZ - 4.5, 0.6],
      [CX - HW + 2.6, CZ - 2.4, 1.2], [CX + 5.2, CZ + 1.8, 1.9], [CX - 3.5, CZ + 5.4, 3.0],
      [CX + 0.5, CZ + 6.4, -0.4],
    ];
    const body = new THREE.CylinderGeometry(0.22, 0.3, 1.35, 8);
    const head = new THREE.SphereGeometry(0.17, 10, 8); head.translate(0, 0.9, 0);
    const geo = new THREE.BufferGeometry();
    const pos: number[] = [], col: number[] = [];
    for (const g of [body, head]) {
      const gg = g.index ? g.toNonIndexed() : g; const p = gg.getAttribute('position');
      for (let i = 0; i < p.count; i++) { pos.push(p.getX(i), p.getY(i), p.getZ(i)); col.push(1, 1, 1); }
    }
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    geo.computeVertexNormals();
    const mesh = new THREE.InstancedMesh(geo, mats.std({ vertexColors: true, roughness: 0.7 }), spots.length);
    mesh.name = 'trauma-staff';
    const cols = [WHITE, TEAL, TEAL, WHITE, 0x3a6ab8, GREY];
    spots.forEach((s, i) => { this.dummy.position.set(s[0], FY, s[1]); this.dummy.rotation.set(0, s[2], 0); this.dummy.scale.setScalar(1); this.dummy.updateMatrix(); mesh.setMatrixAt(i, this.dummy.matrix); mesh.setColorAt(i, this.col.setHex(cols[i])); });
    mesh.instanceMatrix.needsUpdate = true;
    r.group.add(mesh);
  }

  /** Beds (6 bays + 2 theatre) as one InstancedMesh; patients as another, looping routes. */
  private buildBeds(r: Room) {
    const bedGeo = new THREE.BoxGeometry(1.6, 0.5, 0.7);
    const beds: [number, number][] = [];
    for (let i = 0; i < 6; i++) beds.push([CX - HW + 1.15, CZ - 6 + i * 2.35]);
    beds.push([CX + 10.4, CZ + 1.4], [CX + 10.4, CZ + 4.8]);
    this.beds = new THREE.InstancedMesh(bedGeo, mats.std({ color: 0xe8ecec, roughness: 0.6 }), beds.length);
    this.beds.name = 'trauma-beds';
    beds.forEach((b, i) => { this.dummy.position.set(b[0], FY + 0.25, b[1]); this.dummy.rotation.set(0, 0, 0); this.dummy.scale.setScalar(1); this.dummy.updateMatrix(); this.beds.setMatrixAt(i, this.dummy.matrix); });
    this.beds.instanceMatrix.needsUpdate = true;
    r.group.add(this.beds);
    const body = new THREE.CylinderGeometry(0.2, 0.28, 1.2, 8);
    const head = new THREE.SphereGeometry(0.16, 10, 8); head.translate(0, 0.8, 0);
    const geo = new THREE.BufferGeometry(); const pos: number[] = [], c: number[] = [];
    for (const g of [body, head]) { const gg = g.index ? g.toNonIndexed() : g; const p = gg.getAttribute('position'); for (let i = 0; i < p.count; i++) { pos.push(p.getX(i), p.getY(i), p.getZ(i)); c.push(1, 1, 1); } }
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); geo.setAttribute('color', new THREE.Float32BufferAttribute(c, 3)); geo.computeVertexNormals();
    this.patients = new THREE.InstancedMesh(geo, mats.std({ vertexColors: true, roughness: 0.7 }), 8);
    this.patients.name = 'trauma-patients';
    const pcols = [0xb85a2a, 0x3a6ab8, 0x9a3a5a, 0x2f8a6b, 0xd8a838, 0x6b4a8a, 0x4a4a52, 0x1f5a5a];
    for (let i = 0; i < 8; i++) {
      this.pats.push({ x: CX, z: this.Z(-HD + 1.2), yaw: 0, stage: 0, t: i * 45, dur: 45, phase: i * 1.7 });
      this.patients.setColorAt(i, this.col.setHex(pcols[i]));
    }
    r.group.add(this.patients);
  }

  /** Ambulance bay + floodlights + red-cross sign, always drawn outside the room. */
  private buildExterior(r: Room) {
    const ex = new DressKit(256);
    ex.box(CX, FY + H, CZ, W + 0.3, 0.12, D + 0.3, 0x6a7a7c);
    for (const s of [-1, 1]) { ex.box(this.X(s * (HW + 0.05)), FY + H + 0.12, CZ, 0.2, 0.45, D + 0.3, TEAL); ex.box(CX, FY + H + 0.12, this.Z(s * (HD + 0.05)), W + 0.3, 0.45, 0.2, TEAL); }
    for (const s of [-1, 1]) { // two ambulances, nose-in to the bay
      const ax = CX + s * 7, az = this.Z(-HD - 4);
      ex.box(ax, FY, az, 2.1, 1.6, 5.2, WHITE);
      ex.box(ax, FY + 0.8, az - 2.2, 1.9, 0.9, 1.8, 0x9fb8c4, 0, 0.4);
      ex.box(ax, FY + 1.7, az - 0.6, 1.5, 0.25, 2.2, RED, 0, 1.2);
      ex.box(ax, FY + 1.7, az - 0.6, 1.5, 0.25, 2.2, RED, 0, 1.2);
    }
    for (const s of [-1, 1]) { ex.prism(this.X(s * 12.5), FY + 3.2, this.Z(-HD - 3), 0.12, 6.4, GREY, 5); ex.lump(this.X(s * 12.5), FY + 6.6, this.Z(-HD - 3), 0.3, 0.2, 0.3, 0xfff0d0, 0, 1.6); }
    roomShell(r, ex, 0xe8ecec);
    ex.flush(r.ext, 'trauma-shell', sharedDressMaterial(), 420, true);
    const signTex = canvasTex(720, 96, (g) => {
      g.fillStyle = '#0d2e2e'; g.fillRect(0, 0, 720, 96);
      g.font = 'bold 44px Rajdhani, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.shadowColor = '#ff4444'; g.shadowBlur = 16; g.fillStyle = '#ffcccc'; g.fillText('TIDEWATER TRAUMA CENTRE  +', 360, 50);
    });
    this.signMat = new THREE.MeshStandardMaterial({ map: signTex, emissiveMap: signTex, emissive: 0xffffff, emissiveIntensity: 1.1, roughness: 0.4 });
    const sign = new THREE.Mesh(new THREE.PlaneGeometry(13, 1.73), this.signMat);
    sign.position.set(CX, FY + H + 0.85, this.Z(-HD) - 0.12); sign.name = 'trauma-sign'; sign.rotation.y = Math.PI; r.ext.add(sign);
    // curtain announcement sign over the ambulance bay (grey idle, grade colour when announced)
    this.baySignGeo = new THREE.PlaneGeometry(3.2, 0.85);
    this.baySignMat = mats.uniqueBasic({ color: 0x666666 });
    const baySign = new THREE.Mesh(this.baySignGeo, this.baySignMat);
    baySign.position.set(CX, FY + 3.1, this.Z(-HD) - 1.4); baySign.rotation.y = Math.PI; baySign.name = 'trauma-bay-sign'; r.ext.add(baySign);
  }

  private animPatients(dt: number) {
    // stages: 0 arrive at door, 1 wait (seat), 2 bay, 3 theatre, 4 leave. t counts down per stage.
    const seq: [number, number, number][] = [
      [CX, this.Z(-HD + 1.2), 0], [CX - 9.2, CZ + 4.4, Math.PI], [CX - HW + 2.6, CZ - 3.7, Math.PI / 2],
      [CX + 9.6, CZ + 3.4, Math.PI / 2], [CX, this.Z(-HD + 1.2), 0], [CX, this.Z(-HD - 1.5), 0],
    ];
    for (let i = 0; i < this.pats.length; i++) {
      const p = this.pats[i];
      p.t -= dt;
      if (p.t <= 0) { p.stage = (p.stage + 1) % 6; p.t = p.dur; p.dur = 18 + ((i * 37 + p.stage * 11) % 30); }
      const a = seq[p.stage], b = seq[(p.stage + 1) % 6];
      const f = Math.min(1, Math.max(0, 1 - p.t / p.dur));
      const ease = f < 0.15 ? f / 0.15 : 1; // walk in, then idle
      const x = a[0] + (b[0] - a[0]) * ease, z = a[1] + (b[1] - a[1]) * ease;
      this.dummy.position.set(x, FY, z);
      this.dummy.rotation.set(0, a[2] + Math.sin(this.game.time * 1.2 + p.phase) * 0.08, 0);
      this.dummy.scale.setScalar(1); this.dummy.updateMatrix();
      this.patients.setMatrixAt(i, this.dummy.matrix);
    }
    this.patients.instanceMatrix.needsUpdate = true;
  }

  private announceNext() {
    this.announce = { grade: Math.floor(Math.random() * 3), t: 10 };
    this.sel = (this.announce.grade + 1 + Math.floor(Math.random() * 2)) % 3; // never pre-set right
    this.baySignMat.color.setHex(GRADE_COL[GRADES[this.announce.grade]]);
    if (!this.ambulance || this.ambulance.destroyed) {
      const kind = 'van' in VEHICLE_SPECS ? 'van' : 'sedan';
      this.ambulance = this.game.spawnVehicle(kind, new THREE.Vector3(this.bayPos.x, 0.9, this.bayPos.z), Math.PI, 0xf2f2f2);
      this.ambulance.input.handbrake = true;
    }
    this.ambT = 13;
    this.game.bus.emit('toast', { big: 'AMBULANCE INCOMING', small: 'The bay sign shows its curtain — set yours before it arrives' });
  }

  private resolveCurtain() {
    const a = this.announce!; this.announce = null;
    this.baySignMat.color.setHex(0x666666);
    if (this.sel === a.grade) {
      this.matches++; this.bayOpenT = 20;
      this.pay(PAY.petty, 'curtain match');
      this.game.bus.emit('toast', { big: 'CURTAIN MATCH', small: `+${PAY.petty} dollars — surgery bay open, ${this.matches}/6` });
      if (this.matches >= 6) {
        const bonus = 180 + Math.floor(Math.random() * 171);
        this.matches = 0;
        this.pay(bonus, 'curtain shift'); this.bayOpenT = 30;
        this.game.bus.emit('toast', { big: 'SHIFT COMPLETE', small: `6 matches — +${bonus} dollars` });
      }
    } else {
      this.penalty = 10;
      this.game.bus.emit('toast', { big: 'WRONG CURTAIN', small: `Patient to the corridor — next ambulance +10 s` });
    }
    this.cycleT = 60 + this.penalty; this.penalty = 0;
  }

  private clearAmbulance() {
    if (this.ambulance && !this.ambulance.destroyed && this.game.player.vehicle !== this.ambulance) { try { this.game.removeVehicle(this.ambulance); } catch { /* gone */ } }
    this.ambulance = null;
  }

  private startSurgery() {
    const steps: string[] = [];
    for (let i = 0; i < 3; i++) steps.push(TOOLS[(i + Math.floor(this.game.time) % 3) % 3]);
    this.surgery = { i: 0, sel: 0, hold: 0, steps };
    this.game.bus.emit('toast', { big: 'SURGERY', small: `Step 1/3 — A/D pick ${TOOLS.join(' / ')}, hold E 2 s` });
  }

  update(dt: number) {
    const p = this.game.player.position;
    this.visible = this.room.group.visible;
    const dRoom = Math.hypot(p.x - CX, p.z - CZ);
    if (dRoom < 150) this.game.frameBlips.push({ x: CX, z: CZ, color: '#ff4444' });
    this.signMat.emissiveIntensity = 1.0 + this.game.gfx.night * 0.6;
    if (dRoom > 600 || this.game.player.vehicle) { this.setHint(''); return; }
    if (dRoom < 80) this.animPatients(dt);
    // ambulance cycle: 60 s between arrivals, curtain announced 10 s ahead
    this.bayOpenT = Math.max(0, this.bayOpenT - dt);
    this.bayStripMat.emissiveIntensity = this.bayOpenT > 0 ? 1.6 : 0.05;
    if (this.ambT > 0) { this.ambT -= dt; if (this.ambT <= 0) this.clearAmbulance(); }
    if (!this.announce) {
      this.cycleT -= dt;
      if (this.cycleT <= 0) this.announceNext();
    } else {
      this.announce.t -= dt;
      if (this.game.input.pressed('KeyA')) this.sel = (this.sel + 2) % 3;
      if (this.game.input.pressed('KeyD')) this.sel = (this.sel + 1) % 3;
      if (this.announce.t <= 0) this.resolveCurtain();
    }
    if (this.surgery) {
      const near = this.dist(this.surgeryPos.x, this.surgeryPos.z) < 3.2;
      if (!near) { this.surgery = null; }
      else {
        if (this.game.input.pressed('KeyA')) { this.surgery.sel = (this.surgery.sel + 2) % 3; this.surgery.hold = 0; }
        if (this.game.input.pressed('KeyD')) { this.surgery.sel = (this.surgery.sel + 1) % 3; this.surgery.hold = 0; }
        if (this.game.input.down('KeyE')) this.surgery.hold += dt; else this.surgery.hold = 0;
        if (this.surgery.hold >= 2) {
          this.surgery.hold = 0;
          if (TOOLS[this.surgery.sel] === this.surgery.steps[this.surgery.i]) {
            this.surgery.i++;
            if (this.surgery.i >= 3) {
              const pay = 150 + Math.floor(Math.random() * 151);
              this.pay(pay, 'surgery'); this.surgery = null;
              this.game.bus.emit('toast', { big: 'SURGERY COMPLETE', small: `Patient stable — +${pay} dollars` });
            } else this.game.bus.emit('toast', { big: 'STEP DONE', small: `Step ${this.surgery.i + 1}/3 — A/D pick, hold E` });
          } else this.game.bus.emit('toast', { big: 'WRONG TOOL', small: `Step ${this.surgery.i + 1} needs ${this.surgery.steps[this.surgery.i]} — try again` });
        }
      }
    }
    const nearSurg = this.dist(this.surgeryPos.x, this.surgeryPos.z) < 3.2;
    const nearVend = this.dist(this.vendingPos.x, this.vendingPos.z) < 3.0;
    const nearBay = this.dist(this.bayPos.x, this.bayPos.z) < 5.5;
    this.setHint(this.surgery ? `SURGERY ${this.surgery.i + 1}/3 — ${TOOLS[this.surgery.sel].toUpperCase()} — hold E ${Math.max(0, 2 - this.surgery.hold).toFixed(1)}s`
      : this.announce ? `AMBULANCE ${Math.ceil(this.announce.t)}s — curtain ${GRADES[this.sel].toUpperCase()} (A/D or tap to change) · ${this.matches}/6 matches`
      : nearSurg ? (this.bayOpenT > 0 ? 'Surgery bay open — 3 steps, hold E' : 'Surgery bay closed — match a curtain') : nearVend ? 'Coffee · 5 dollars · +10 HP' : nearBay ? 'Ambulance bay — next in ' + Math.ceil(this.cycleT) + 's' : '');
    if (!this.game.player.vehicle && !this.game.dead && !this.surgery) {
      if (this.announce && nearBay) (this.game as any).interact?.offer({ id: 'trauma-curtain', x: this.bayPos.x, y: FY + 1, z: this.bayPos.z, r: 5.5, priority: 4, label: `Curtain: ${GRADES[this.sel].toUpperCase()} — tap to change (${Math.ceil(this.announce.t)}s)`, act: () => { this.sel = (this.sel + 1) % 3; } });
      if (nearSurg) (this.game as any).interact?.offer({ id: 'trauma-surgery', x: this.surgeryPos.x, y: FY + 1, z: this.surgeryPos.z, r: 3.2, priority: 3, label: this.bayOpenT > 0 ? 'Surgery bay — 3 steps, hold E' : 'Surgery bay closed — match a curtain first', act: () => { if (this.bayOpenT > 0) this.startSurgery(); else this.game.bus.emit('toast', { big: 'BAY CLOSED', small: 'Match a curtain at the bay to open it' }); } });
      if (nearVend && this.game.time >= this.coffeeUntil) (this.game as any).interact?.offer({ id: 'trauma-vending', x: this.vendingPos.x, y: FY + 1, z: this.vendingPos.z, r: 3, priority: 3, label: 'Coffee · 5 dollars · +10 HP', act: () => {
        if (this.game.player.cash < 5) this.game.bus.emit('toast', { big: 'VENDING', small: 'A coffee is 5 dollars' });
        else { this.pay(-5, 'coffee'); this.coffeeUntil = this.game.time + 30; this.game.player.health = Math.min((this.game.player as any).maxHealth ?? 100, this.game.player.health + 10); this.game.bus.emit('toast', { big: 'COFFEE', small: '+10 HP — back to the wards' }); }
      } });
    }
  }

  busy() { return !!this.surgery || !!this.announce; }

  dispose() {
    this.surgery = null; this.announce = null;
    this.clearAmbulance();
    if (this.root) { this.game.gfx.scene.remove(this.root); this.root = null; }
    this.hint.remove();
    this.baySignGeo?.dispose(); this.baySignMat?.dispose();
    this.bayStripGeo?.dispose(); this.bayStripMat?.dispose();
    this.signMat?.dispose();
    delete (this.game as any).trauma;
  }
}

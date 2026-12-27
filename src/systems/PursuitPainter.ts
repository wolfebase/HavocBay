import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { prop } from '../render/PropInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';

const CX = 246; // road centre (x = multiple of 82)
const CZ = 123;
const POLE_X = 257; // sidewalk, 11 m off the road centre
const FRONT_Z = CZ - 8; // 115: at rest only a PAINT sign + one ring here
const LANE_X = CX - 2.2; // +z patrol lane
const KERB_X = CX + 7.75; // kerb bay: 7.75 m east of the x=246 avenue, parallel to it (yaw 0)
const IDLE_Z = [26, 56, 106]; // idle kerb places (17 m+ from the next crossing line)
const NEAR = 120;
const OPEN_H = 17;
const CLOSE_H = 23;
const RUN_TIME = 150;
const NEED = 3;
const GREY = 0x8a8d91; // road-grey paint

interface Patrol { v: Vehicle; target: number; painted: boolean; orig: number; }

const _m = new THREE.Matrix4();

export class PursuitPainter implements System {
  static anchor = { x: POLE_X, z: CZ - 8, r: 140 };
  private game: Game;
  private group = new THREE.Group();
  private ring!: InstHandle;
  private cones!: InstBatch;
  private canMesh: THREE.Mesh | null = null;
  private poleMesh: THREE.Mesh | null = null;
  private showCar: Vehicle | null = null;
  private showSetMesh: THREE.Mesh | null = null;
  private tip!: InstHandle;
  private lastTipColor = -1;
  private myGeos: THREE.BufferGeometry[] = [];
  private patrols: Patrol[] = [];
  private wrongPainted = new Set<Vehicle>();
  private blip: Blip = { x: POLE_X, z: CZ, color: '#ff9f2e', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private lastRingKey = '';
  private running = false;
  private disposed = false;
  private painted = 0;
  private timeLeft = 0;
  private hold = 0;
  private wrongHold = 0;
  private checkAcc = 0;
  private penaltyCd = 0;
  private tickAcc = 0;
  private startLevel = 0;

  constructor(game: Game) {
    this.game = game;
    (game as any).pursuitPainter = this;
    this.group.name = 'pursuit-painter';
    game.gfx.scene.add(this.group);
    this.build();
    this.tip = inst.add('orb', { x: POLE_X - 0.72, y: 2.86, z: CZ, scale: 0.07, color: 0xffd23f, owner: this.group });
    this.tip.setVisible(false);
    this.ring = inst.add('ring', { x: POLE_X, y: 0.06, z: FRONT_Z, scale: 3, color: 0xff3b8d, owner: this.group });
    this.cones = inst.batch(prop('coneUnit'), 5, { owner: this.group, base: new THREE.Matrix4().makeScale(0.4, 0.7, 0.4), color: 0xff6a1a });
    for (let i = 0; i < 5; i++) { _m.makeTranslation(POLE_X + 0.6, 0, CZ - 6 + i * 3); this.cones.setMatrixAt(i, _m); }
    this.cones.visible = false;
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
  }

  private static tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
    const ng = g.index ? g.toNonIndexed() : g;
    const c = new THREE.Color(hex), n = ng.attributes.position.count, a = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
    ng.setAttribute('color', new THREE.BufferAttribute(a, 3));
    return ng;
  }

  private build() {
    // At rest: only one lettered sign (257, 115) + the rest ring. No stall,
    // no show car / paint set, no parked patrols, no gantry over the lanes.
    props.add(this.group, 'sign', { x: POLE_X, z: FRONT_Z, rotY: -Math.PI / 2, text: 'PAINT', color: 0xff3b8d });
    const poleParts: THREE.BufferGeometry[] = [];
    const pole = PursuitPainter.tint(new THREE.CylinderGeometry(0.06, 0.08, 2.6, 8), 0x3a3f46); pole.translate(POLE_X, 1.3, CZ); poleParts.push(pole);
    const foot = PursuitPainter.tint(new THREE.BoxGeometry(0.7, 0.12, 0.7), 0x3a3f46); foot.translate(POLE_X, 0.06, CZ); poleParts.push(foot);
    const arm = PursuitPainter.tint(new THREE.BoxGeometry(0.7, 0.07, 0.07), 0x3a3f46); arm.translate(POLE_X - 0.32, 2.55, CZ); poleParts.push(arm);
    // Pole + arm are run only: separate mesh, hidden until a run starts.
    for (const p of poleParts) for (const k of Object.keys(p.attributes)) if (k !== 'position' && k !== 'normal' && k !== 'color') p.deleteAttribute(k);
    const poleGeo = mergeGeometries(poleParts, false);
    poleParts.forEach((p) => p.dispose());
    if (poleGeo) { this.myGeos.push(poleGeo); this.poleMesh = new THREE.Mesh(poleGeo, mats.std({ color: 0xffffff, vertexColors: true })); this.poleMesh.castShadow = false; this.poleMesh.visible = false; this.poleMesh.matrixAutoUpdate = false; this.poleMesh.updateMatrix(); this.group.add(this.poleMesh); }
    this.buildShowCarSet();
    const canGeo = new THREE.CylinderGeometry(0.09, 0.09, 0.3, 12);
    this.myGeos.push(canGeo);
    this.canMesh = new THREE.Mesh(canGeo, mats.unique({ color: 0xff7a1a, roughness: 0.35, metalness: 0.4 }));
    this.canMesh.position.set(POLE_X - 0.62, 2.72, CZ);
    this.canMesh.visible = false;
    this.group.add(this.canMesh);
  }

  private buildShowCarSet() {
    const parts: THREE.BufferGeometry[] = [];
    const box = (x: number, y: number, z: number, w: number, h: number, d: number, hex: number, rotZ = 0, rotX = 0) => {
      const g = PursuitPainter.tint(new THREE.BoxGeometry(w, h, d).toNonIndexed(), hex);
      if (rotZ) g.rotateZ(rotZ); if (rotX) g.rotateX(rotX); g.translate(x, y, z); parts.push(g);
    };
    const cyl = (x: number, y: number, z: number, r: number, len: number, hex: number, rotX = 0, rotZ = 0) => {
      const g = PursuitPainter.tint(new THREE.CylinderGeometry(r, r, len, 10), hex);
      if (rotX) g.rotateX(rotX); if (rotZ) g.rotateZ(rotZ); g.translate(x, y, z); parts.push(g);
    };
    // Two wooden trestles under the show car at (257,122).
    for (const dz of [-1.5, 1.5]) {
      box(256.3, 0.18, 122 + dz, 1.5, 0.12, 0.3, 0x6b4a33);
      box(256.35, 0.1, 122 + dz, 0.12, 0.2, 0.12, 0x6b4a33, 0.4); box(257.65, 0.1, 122 + dz, 0.12, 0.2, 0.12, 0x6b4a33, -0.4);
    }
    // Painted flowers and waves on the west flank (x 256.02, thin shapes).
    const flower = (z: number, hex: number) => {
      cyl(256.02, 0.85, z, 0.08, 0.03, 0xffd23f, 0, Math.PI / 2);
      for (let k = 0; k < 5; k++) { const a = (k / 5) * Math.PI * 2; box(256.02, 0.85 + Math.cos(a) * 0.13, z + Math.sin(a) * 0.13, 0.03, 0.09, 0.09, hex); }
    };
    flower(120.8, 0xd9705a); flower(122.0, 0x4f9a94); flower(123.2, 0xd9a441);
    for (let w = 0; w < 3; w++) for (let s = 0; s < 3; s++) box(256.02, 1.05 + w * 0.18, 120.4 + s * 0.5 + w * 0.1, 0.03, 0.07, 0.42, 0x4f9a94, 0, s % 2 ? 0.25 : -0.25);
    // Pyramid of nine paint pots at (257.5,118) with drips.
    const potCols = [0xd9705a, 0x4f9a94, 0xefe4cc, 0x8d4f3f, 0xffc27a, 0x3f5a47, 0xd9a441, 0xefe4cc, 0xd9705a];
    const potPos: [number, number, number][] = [[-0.35, 0.13, -0.35], [0.35, 0.13, -0.35], [-0.35, 0.13, 0.35], [0.35, 0.13, 0.35], [0, 0.39, -0.3], [0, 0.39, 0.3], [-0.3, 0.39, 0], [0.3, 0.39, 0], [0, 0.65, 0]];
    potPos.forEach(([dx, y, dz], i) => { cyl(257.5 + dx, y, 118 + dz, 0.16, 0.26, potCols[i]); box(257.5 + dx, y - 0.14, 118 + dz, 0.04, 0.1, 0.04, potCols[i]); });
    // Ladder and a man-tall roller leaning on the house.
    box(258.15, 1.3, 120.8, 0.08, 2.6, 0.08, 0x6b4a33, 0.28); box(258.35, 1.3, 121.4, 0.08, 2.6, 0.08, 0x6b4a33, 0.28);
    for (let i = 0; i < 4; i++) cyl(258.25, 0.5 + i * 0.55, 121.1, 0.02, 0.6, 0xb8924e, 0, Math.PI / 2);
    cyl(258.2, 1.0, 119.2, 0.03, 1.9, 0xb8924e, 0, 0.3);
    cyl(258.0, 1.95, 119.2, 0.09, 0.35, 0xefe4cc, 0, Math.PI / 2);
    const geo = mergeGeometries(parts, false);
    parts.forEach((p) => p.dispose());
    if (!geo) return;
    this.myGeos.push(geo);
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.8 }));
    mesh.castShadow = false; mesh.receiveShadow = true; mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    mesh.visible = false; // paint set is run only
    this.showSetMesh = mesh;
    this.group.add(mesh);
    // The show car itself: a real police car, no driver, held on the trestles.
    try {
      const kind = 'police' in VEHICLE_SPECS ? 'police' : 'sedan';
      this.showCar = this.game.spawnVehicle(kind, new THREE.Vector3(257, 1.25, 122), 0);
      this.showCar.input.handbrake = true; this.showCar.input.throttle = 0; this.showCar.input.steer = 0;
      (this.showCar as any).siren = false;
      this.setShowCar(false);
    } catch { this.showCar = null; }
  }

  private setShowCar(show: boolean) {
    if (this.showSetMesh) this.showSetMesh.visible = show;
    if (this.showCar && !this.showCar.destroyed) {
      if (this.showCar.mesh) this.showCar.mesh.visible = show;
      try { this.showCar.body.setEnabled(show); } catch { /* body gone */ }
    }
  }

  busy(): boolean { return this.running; }

  start() {
    if (this.running || this.disposed) return;
    this.running = true;
    this.painted = 0;
    this.timeLeft = RUN_TIME;
    this.hold = 0; this.wrongHold = 0; this.penaltyCd = 0;
    this.wrongPainted.clear();
    this.startLevel = this.wantedLevel();
    if (this.canMesh) this.canMesh.visible = true;
    if (this.poleMesh) this.poleMesh.visible = true;
    this.cones.visible = true;
    this.setShowCar(true);
    this.tip.setVisible(true); this.lastTipColor = -1;
    this.despawnPatrols();
    this.ensurePatrols(true); // into the lane only now that the player has started
    if (this.patrols.length === 0) this.game.hud.toast('PAINT STATION', 'No patrol cars on the road yet - try again soon');
    this.game.bus.emit('mission', { kind: 'start', id: 'pursuit-painter', text: `Paint ${NEED} patrol cars, match speed within 2 m/s` });
    this.game.hud.toast('PURSUIT PAINTER', `${NEED} patrol cars - match speed, hold alongside, spray!`);
  }

  stop() {
    if (!this.running) return;
    this.running = false;
    this.hold = 0; this.wrongHold = 0;
    if (this.canMesh) this.canMesh.visible = false;
    if (this.poleMesh) this.poleMesh.visible = false;
    this.cones.visible = false;
    this.setShowCar(false);
    this.tip.setVisible(false);
    this.ring.set(POLE_X, 0.06, FRONT_Z, 3); this.ring.setColor(0xff3b8d); this.ring.setVisible(true);
    this.setHud('');
    this.despawnPatrols(); // nothing parked at rest; patrols return only on start
  }

  private finish(ok: boolean) {
    if (!this.running) return;
    if (ok) {
      const w = (this.game as any).wanted;
      if (this.wantedLevel() > 0 && w && typeof w.addHeat === 'function') {
        try { w.addHeat(-100); } catch { /* heat optional */ }
        this.game.hud.toast('STAR CLEARED!', 'Patrols painted road-grey - heat dropped');
      } else {
        this.game.hud.toast('ALL PAINTED!', 'No star to lose - clean getaway');
      }
      this.game.bus.emit('cash', { amount: PAY.big, reason: 'pursuit painter' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'pursuit-painter', text: `${NEED} patrol cars painted - +${PAY.big} dollars` });
      this.game.hud.toast('PAINT JOB DONE', `+${PAY.big} dollars - 3 patrols greyed out`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'pursuit-painter', text: 'Out of time - patrols still black and white' });
      this.game.hud.toast('TIME UP', `Painted ${this.painted}/${NEED} - try again`);
    }
    this.stop();
  }

  private wantedLevel(): number {
    try { return (this.game as any).wanted?.level ?? this.game.wanted?.level ?? 0; } catch { return 0; }
  }

  private openHours(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= OPEN_H && h < CLOSE_H;
  }

  private ensurePatrols(inLane = false) {
    if (typeof this.game.spawnVehicle !== 'function') return; // fallback: pole prop only
    while (this.patrols.length < 3) {
      const kind = 'police' in VEHICLE_SPECS ? 'police' : 'sedan';
      const i = this.patrols.length;
      try {
        // Idle: kerb bay at KERB_X (7.75 m off the centre, handbrake on). In a run: the lane.
        const v = this.game.spawnVehicle(kind, new THREE.Vector3(inLane ? LANE_X : KERB_X, 0.9, inLane ? CZ - 120 + i * 50 : (IDLE_Z[i] ?? CZ - 120 + i * 50)), 0);
        v.driver = 'ai';
        (v as any).siren = true;
        v.input.handbrake = !inLane; v.input.throttle = 0; v.input.steer = 0;
        this.patrols.push({ v, target: 11.5 + i, painted: false, orig: v.bodyMat.color.getHex() });
      } catch { break; }
    }
  }

  private despawnPatrols() {
    for (const p of this.patrols) {
      try {
        if (!p.v.destroyed && this.game.player.vehicle !== p.v) {
          p.v.input.throttle = 0; p.v.input.steer = 0; p.v.input.handbrake = true;
          this.game.removeVehicle(p.v);
        }
      } catch { /* already gone */ }
    }
    this.patrols.length = 0;
  }

  private drivePatrols() {
    for (const p of this.patrols) {
      const v = p.v;
      if (v.destroyed || !v.body.isValid()) continue;
      try {
        const pos = v.position;
        if (pos.z > CZ + 140 || pos.z < CZ - 140) {
          const nz = pos.z > CZ + 140 ? CZ - 135 : CZ + 135;
          v.body.setTranslation({ x: LANE_X, y: 0.9, z: nz }, true);
          v.body.setLinvel({ x: 0, y: 0, z: p.target }, true);
          v.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
          if (p.painted) { p.painted = false; v.bodyMat.color.setHex(p.orig); (v as any).siren = true; }
        }
        const diff = p.target - Math.abs(v.speed);
        v.input.handbrake = false;
        v.input.steer = 0;
        v.input.throttle = diff > 0.7 ? 0.85 : diff < -0.7 ? -0.5 : 0.25;
      } catch { /* body gone */ }
    }
  }

  private paintPatrol(p: Patrol) {
    if (p.painted || p.v.destroyed) return;
    p.painted = true;
    try { p.v.bodyMat.color.setHex(GREY); (p.v as any).siren = false; } catch { /* gone */ }
    this.painted++;
    this.hold = 0;
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(POLE_X, 1, CZ) });
    this.game.hud.toast(`PATROL PAINTED ${this.painted}/${NEED}`, 'Road-grey! It blends into the street');
    if (this.painted >= NEED) this.finish(true);
  }

  private paintWrong(v: Vehicle) {
    if (this.wrongPainted.has(v) || v.destroyed) return;
    this.wrongPainted.add(v);
    try { v.bodyMat.color.setHex(GREY); } catch { /* gone */ }
    const w = (this.game as any).wanted;
    if (w && typeof w.addHeat === 'function') { try { w.addHeat(10); } catch { /* heat optional */ } }
    this.game.hud.toast('WRONG CAR!', 'You painted a civilian - +10 heat');
    this.wrongHold = 0;
  }

  private checkPaint() {
    const pv = this.game.player.vehicle;
    if (!pv || pv.destroyed) { this.hold = 0; this.wrongHold = 0; this.ring.setVisible(false); return; }
    const pp = pv.position;
    let best: Patrol | null = null; let bestD = 196;
    for (const p of this.patrols) {
      if (p.painted || p.v.destroyed) continue;
      const dx = p.v.position.x - pp.x, dz = p.v.position.z - pp.z;
      const d = dx * dx + dz * dz;
      if (d < bestD) { bestD = d; best = p; }
    }
    if (best) {
      const diff = Math.abs(Math.abs(pv.speed) - Math.abs(best.v.speed));
      if (diff <= 2) {
        this.hold += 0.1; this.wrongHold = 0;
        const bp = best.v.position;
        this.ring.set(bp.x, 0.06, bp.z, 3.2);
        this.ring.setColor(this.hold >= 0.3 ? 0x3cdc5a : 0xffd23f);
        this.ring.setVisible(true);
        if (this.hold >= 0.6) this.paintPatrol(best);
      } else {
        this.hold = 0;
        this.ring.setVisible(false);
        if (diff > 4 && this.penaltyCd <= 0) {
          this.penaltyCd = 3;
          this.timeLeft = Math.max(0, this.timeLeft - 10);
          this.game.hud.toast('SPEED MISMATCH!', `-10 seconds - match ${Math.round(Math.abs(best.v.speed))} m/s`);
        }
      }
      return;
    }
    this.ring.setVisible(false);
    this.hold = 0;
    // Wrong car: nearest non-police vehicle, speed-matched.
    let wrong: Vehicle | null = null; let wd = 196;
    for (const v of this.game.vehicles ?? []) {
      if (v === pv || v.destroyed || this.wrongPainted.has(v)) continue;
      if (this.patrols.some((p) => p.v === v)) continue;
      const dx = v.position.x - pp.x, dz = v.position.z - pp.z;
      const d = dx * dx + dz * dz;
      if (d < wd) { wd = d; wrong = v; }
    }
    if (wrong && wrong.kind !== 'police') {
      const diff = Math.abs(Math.abs(pv.speed) - Math.abs(wrong.speed));
      if (diff <= 2) {
        this.wrongHold += 0.1;
        if (this.wrongHold >= 0.6) this.paintWrong(wrong);
      } else if (diff > 4 && this.penaltyCd <= 0) {
        this.penaltyCd = 3;
        this.timeLeft = Math.max(0, this.timeLeft - 10);
        this.game.hud.toast('SPEED MISMATCH!', '-10 seconds - match the car ahead');
        this.wrongHold = 0;
      } else this.wrongHold = 0;
    } else this.wrongHold = 0;
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) return;
    if (this.running && this.showCar && !this.showCar.destroyed && this.game.player.vehicle !== this.showCar) {
      try { this.showCar.body.setTranslation({ x: 257, y: 1.25, z: 122 }, true); this.showCar.body.setLinvel({ x: 0, y: 0, z: 0 }, true); this.showCar.body.setAngvel({ x: 0, y: 0, z: 0 }, true); this.showCar.input.handbrake = true; } catch { /* body gone */ }
    }
    if (this.running) this.game.frameBlips.push(this.blip);
    else if (this.openHours()) this.game.frameBlips.push(this.blip);

    // 1 Hz: patrol fleet follows opening hours (showreel jumps the clock, so never treat a backwards hour as a new day).
    this.tickAcc += dt;
    if (this.tickAcc >= 1) {
      this.tickAcc = 0;
      if (!this.running && this.patrols.length) this.despawnPatrols();
    }
    if (this.running && this.patrols.length) this.drivePatrols();

    const p = this.game.player.position;
    const nearPole = (p.x - POLE_X) ** 2 + (p.z - FRONT_Z) ** 2 < 49;
    if (!this.running && this.openHours() && !this.game.dead && nearPole) {
      (this.game as any).interact?.offer({
        id: 'pursuit-painter-start', x: POLE_X, y: 1, z: FRONT_Z, r: 7, priority: 4, vehicleOk: true,
        label: `Paint the patrol - ${NEED} cars, match speed, finish +${PAY.big} dollars`,
        act: () => this.start(),
      });
    }

    if (!this.running) { this.setHud(nearPole && this.openHours() ? `PAINT PATROL - ${NEED} cars, match speed within 2 m/s` : ''); return; }

    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.finish(false); return; }
    if (this.penaltyCd > 0) this.penaltyCd -= dt;
    const tipColor = this.hold > 0 ? 0x3cdc5a : 0xffd23f;
    if (tipColor !== this.lastTipColor) { this.lastTipColor = tipColor; this.tip.setColor(tipColor); }

    // Speed check 10 Hz, only in a car.
    this.checkAcc += dt;
    if (this.checkAcc >= 0.1) { this.checkAcc = 0; this.checkPaint(); }

    const pv = this.game.player.vehicle;
    const spd = pv ? Math.round(Math.abs(pv.speed)) : 0;
    this.setHud(`PAINT ${this.painted}/${NEED} - ${Math.ceil(this.timeLeft)}s - your speed ${spd} m/s - match within 2`);
  }

  debug() {
    return {
      active: this.running,
      visible: this.group.visible,
      painted: this.painted,
      patrols: this.patrols.length,
      timeLeft: Math.ceil(this.timeLeft),
      open: this.openHours(),
      startLevel: this.startLevel,
    };
  }

  dispose() {
    this.disposed = true;
    this.stop();
    if (this.showCar && !this.showCar.destroyed && this.game.player.vehicle !== this.showCar) { try { this.game.removeVehicle(this.showCar); } catch { /* gone */ } }
    this.showCar = null;
    this.despawnPatrols();
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    this.tip.remove();
    this.ring.remove();
    this.cones.dispose();
    this.hud?.remove();
    delete (this.game as any).pursuitPainter;
  }
}

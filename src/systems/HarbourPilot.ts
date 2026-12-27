import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';

// Harbour Pilot - the Wake Board (S4221). One teal pilot front on the pavement
// east of the x=-328 street, a gangway over a wake rail. A pilot only boards
// while the pilot boat cuts the wake under the gangway: board on the wake and
// never on the whistle. Flat-water boards cost 10 s; 6 clean boards pay PAY.job.
// Start costs PAY.petty. Boat exists only while a run is live. One merged static
// mesh + one gangway mesh + one boat mesh, two materials of our own.
const CX = -328, CZ = -82;
const FAR = 300;
const RUN_S = 150, FLAT_COST = 10, CLEAN_GOAL = 6, BOAT_SPEED = 5.5, WAKE_HALF = 3.0;
const FRONT_X = -315.5, FRONT_Z = -82;          // pilot front, faces east (+x)
const GANG_X = -318.2, GANG_Z = -82;            // gangway foot / wake target
const RAIL_Z0 = -93, RAIL_Z1 = -71;              // wake rail run
const START_X = -317.2, START_Z = -82;          // boarding ring (scale 2.5)
const CAR_X = -315.5, CAR_Z = -70;

const _col = new THREE.Color();
const _m = new THREE.Matrix4();
const MERGED_MAT = mats.std({ vertexColors: true, roughness: 0.72, metalness: 0.25 });

function paint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.attributes.position.count;
  const arr = new Float32Array(n * 3);
  _col.setHex(hex);
  for (let i = 0; i < n; i++) { arr[i * 3] = _col.r; arr[i * 3 + 1] = _col.g; arr[i * 3 + 2] = _col.b; }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return g;
}

function merged(parts: THREE.BufferGeometry[]): THREE.Mesh | null {
  const geo = mergeGeometries(parts.map((p) => p.toNonIndexed()), false);
  parts.forEach((p) => p.dispose());
  if (!geo) return null;
  const mesh = new THREE.Mesh(geo, MERGED_MAT);
  mesh.castShadow = false;
  mesh.userData.noBatch = true;
  return mesh;
}

export class HarbourPilot implements System {
  static anchor = { x: CX, z: CZ, r: 120 };
  private group = new THREE.Group();
  private runGroup = new THREE.Group();
  private disposed = false;
  private active = false;
  private timeLeft = 0;
  private clean = 0;
  private boards = 0;
  private boatZ = RAIL_Z0;
  private boatDir = 1;
  private boardCd = 0;
  private sway = 1; // gangway sway amplitude, steadies to 0 on the wake
  private gangway: THREE.Group | null = null;
  private boat: THREE.Group | null = null;
  private lampMat: THREE.MeshStandardMaterial | null = null;
  private startRing: InstHandle | null = null;
  private wakeRing: InstHandle | null = null;
  private wakeDisc: InstHandle | null = null;
  private car: any = null;
  private blip: Blip = { x: START_X, z: START_Z, color: '#2fd8ff', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';

  constructor(private game: Game) {
    (game as any).harbourPilot = this;
    this.group.name = 'harbour-pilot';
    this.runGroup.name = 'harbour-pilot-run';
    this.group.add(this.runGroup);
    game.gfx.scene.add(this.group);
    this.buildFront();
    this.buildGangway();
    this.buildBoat();
    this.startRing = inst.add('ring', { x: START_X, y: 0.06, z: START_Z, scale: 2.5, color: 0x2fd8ff, owner: this.group });
    this.wakeRing = inst.add('ringThin', { x: GANG_X, y: 0.46, z: GANG_Z, scale: 3.2, color: 0xff8c1a, owner: this.runGroup });
    this.wakeDisc = inst.add('disc', { x: GANG_X, y: 0.45, z: RAIL_Z0, scale: 2.2, color: 0x2fd8ff, owner: this.runGroup });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.end(false, 'You went down'); });
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'harbourpilot', name: 'HARBOUR PILOT', glyph: 'P', bg: '#147a8a',
        rows: () => [{
          t: 'Wake Board',
          s: this.active ? `${this.clean}/${CLEAN_GOAL} clean boards - ${Math.ceil(this.timeLeft)}s left` : `Board on the wake - ${PAY.petty} dollars, 6 clean boards pay ${PAY.job} dollars`,
          act: () => this.startRun(),
        }],
      });
    } catch { /* phone optional */ }
    this.runGroup.visible = false;
    try {
      this.car = this.game.spawnVehicle('sedan', new THREE.Vector3(CAR_X, 0.9, CAR_Z), Math.PI / 2, 0x2a7f8a);
      if (this.car) this.car.input.handbrake = true;
    } catch { this.car = null; }
  }

  private box(parts: THREE.BufferGeometry[], w: number, h: number, d: number, x: number, y: number, z: number, hex: number) {
    const g = new THREE.BoxGeometry(w, h, d); g.translate(x, y, z); parts.push(paint(g, hex));
  }

  private buildFront() {
    // Teal pilot front + apron + wake rail: one merged mesh, rust trim.
    const parts: THREE.BufferGeometry[] = [];
    this.box(parts, 7, 0.3, 11, FRONT_X, 0.15, FRONT_Z, 0x9a9fa6);          // apron slab
    this.box(parts, 6.6, 0.12, 10.6, FRONT_X, 0.33, FRONT_Z, 0x6f757d);     // apron top
    this.box(parts, 4.6, 3.1, 5.4, FRONT_X, 1.85, FRONT_Z, 0x2a7f8a);        // teal front
    this.box(parts, 5.0, 0.35, 5.8, FRONT_X, 3.55, FRONT_Z, 0xe8e2d4);       // trim
    this.box(parts, 5.4, 0.5, 6.2, FRONT_X, 3.95, FRONT_Z, 0x44484e);        // roof
    this.box(parts, 0.18, 2.1, 1.0, FRONT_X + 2.35, 1.4, FRONT_Z, 0x5a1a15); // east door
    this.box(parts, 0.14, 1.0, 1.4, FRONT_X + 2.35, 2.6, FRONT_Z - 1.5, 0x9fd8e8);
    this.box(parts, 0.14, 1.0, 1.4, FRONT_X + 2.35, 2.6, FRONT_Z + 1.5, 0x9fd8e8);
    this.box(parts, 0.7, 1.4, 0.7, FRONT_X - 1.4, 4.7, FRONT_Z - 1.6, 0xc96a1e); // rust chimney
    this.box(parts, 0.16, 2.6, 0.16, FRONT_X - 1.8, 5.2, FRONT_Z + 1.8, 0x8a8f96); // flag pole
    this.box(parts, 0.06, 0.7, 1.1, FRONT_X - 2.35, 6.1, FRONT_Z + 1.8, 0x2fd8ff);
    // Wake rail: two rails + cross sleepers along the channel line.
    for (const dx of [-1.1, 1.1]) this.box(parts, 0.22, 0.5, RAIL_Z1 - RAIL_Z0, GANG_X + dx, 0.25, (RAIL_Z0 + RAIL_Z1) / 2, 0x8a4a2a);
    for (let z = RAIL_Z0 + 1; z < RAIL_Z1; z += 2.4) this.box(parts, 2.6, 0.14, 0.4, GANG_X, 0.07, z, 0x5a1a15);
    // Water strip under the boat run (dark teal sheet, not a street cover).
    this.box(parts, 3.4, 0.1, RAIL_Z1 - RAIL_Z0, GANG_X, 0.35, (RAIL_Z0 + RAIL_Z1) / 2, 0x1d5568);
    const m = merged(parts);
    if (m) { m.receiveShadow = true; this.group.add(m); }
    // Front lamp on the one unique emissive material (pulses in update).
    this.lampMat = mats.unique({ color: 0x111111, emissive: 0x2fd8ff, emissiveIntensity: 1.2, roughness: 0.4 });
    const lamp = new THREE.Mesh(new THREE.SphereGeometry(0.18, 10, 8), this.lampMat);
    lamp.position.set(FRONT_X + 2.45, 3.1, FRONT_Z + 2.3);
    lamp.castShadow = false;
    this.group.add(lamp);
    // Six PropKit props only.
    props.add(this.group, 'neon', { x: FRONT_X + 2.42, y: 2.9, z: FRONT_Z, rotY: Math.PI / 2, text: 'PILOT', color: 0x2fd8ff });
    props.add(this.group, 'lamp', { x: FRONT_X + 3.8, z: FRONT_Z - 10.2 });
    props.add(this.group, 'floodlight', { x: FRONT_X + 3.8, z: FRONT_Z + 10.2, rotY: Math.PI / 2, color: 0x2fd8ff });
    props.add(this.group, 'cones', { x: FRONT_X + 2.6, z: FRONT_Z + 10.6, rotY: Math.PI / 2 });
    props.add(this.group, 'crates', { x: FRONT_X + 4.4, z: FRONT_Z + 11.2, rotY: -0.3 });
    props.add(this.group, 'barrier', { x: FRONT_X + 2.2, z: FRONT_Z - 10.8, rotY: Math.PI / 2 });
  }

  private buildGangway() {
    // Gangway deck hinged at the front, foot over the wake rail: sways, steadies on the wake.
    const parts: THREE.BufferGeometry[] = [];
    this.box(parts, 4.6, 0.18, 1.1, 0, 0.35, 0, 0x8a6a40); // deck (local: x toward channel)
    for (const dz of [-0.48, 0.48]) {
      this.box(parts, 4.6, 0.12, 0.1, 0, 0.85, dz, 0x3b2a1c);
      for (let x = -2.1; x <= 2.1; x += 1.4) this.box(parts, 0.1, 0.65, 0.1, x, 0.6, dz, 0x3b2a1c);
    }
    const m = merged(parts);
    if (!m) return;
    const g = new THREE.Group();
    g.position.set(FRONT_X - 2.3, 0, GANG_Z);
    g.add(m);
    this.gangway = g;
    this.group.add(g);
  }

  private buildBoat() {
    const parts: THREE.BufferGeometry[] = [];
    this.box(parts, 3.2, 1.1, 7.4, 0, 0.55, 0, 0x2a7f8a);
    this.box(parts, 3.5, 0.35, 7.7, 0, 0.2, 0, 0x5a1a15);
    this.box(parts, 2.4, 1.3, 2.4, 0, 1.75, 1.4, 0xe8e2d4);
    this.box(parts, 2.6, 0.25, 2.7, 0, 2.5, 1.4, 0x2fd8ff);
    this.box(parts, 0.6, 1.5, 0.6, 0, 1.85, -1.6, 0xd8262c);
    this.box(parts, 0.18, 2.4, 0.18, 0, 3.3, 2.6, 0x8a8f96);
    const bow = new THREE.CylinderGeometry(0.35, 1.6, 1.1, 4); bow.rotateY(Math.PI / 4); bow.translate(0, 0.55, 4.15); parts.push(paint(bow, 0x2a7f8a));
    const m = merged(parts);
    if (!m) return;
    const g = new THREE.Group();
    g.name = 'pilot-boat';
    g.add(m);
    const lamp = new THREE.Mesh(new THREE.SphereGeometry(0.16, 8, 6), mats.basic({ color: 0xffe9a8 }));
    lamp.position.set(0, 4.55, 2.6);
    lamp.castShadow = false;
    g.add(lamp);
    this.boat = g;
    this.runGroup.add(g);
  }

  private wakeOn(): boolean { return Math.abs(this.boatZ - GANG_Z) <= WAKE_HALF; }

  private startRun() {
    if (this.active || this.disposed) return;
    if (this.game.player.vehicle || (this.game as any).flying) { this.game.hud.toast('STEP OUT FIRST', 'Leave your ride to board'); return; }
    if (!charge(this.game, PAY.petty, 'harbour pilot wake board')) { this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars to start the wake board`); return; }
    this.active = true;
    this.timeLeft = RUN_S; this.clean = 0; this.boards = 0;
    this.boatZ = RAIL_Z0; this.boatDir = 1; this.boardCd = 0; this.sway = 1;
    this.runGroup.visible = true;
    this.game.bus.emit('mission', { kind: 'start', id: 'harbour-pilot', text: 'Wake Board: board only while the boat cuts the wake under the gangway' });
    this.game.hud.toast('WAKE BOARD', `${PAY.petty} dollars - ${CLEAN_GOAL} clean boards pay ${PAY.job} dollars, flat water costs ${FLAT_COST}s`);
    this.playSfx('bong_001.ogg');
  }

  start() { this.startRun(); }
  stop() { if (this.active) this.end(false, 'Called off'); }
  cancel() { this.stop(); }
  abort() { this.stop(); }
  busy(): boolean { return this.active; }

  private board() {
    if (!this.active || this.boardCd > 0) return;
    this.boardCd = 1.5;
    this.boards++;
    if (this.wakeOn()) {
      this.clean++;
      this.playSfx('confirmation_001.ogg');
      if (this.clean >= CLEAN_GOAL) { this.end(true, ''); return; }
      this.game.hud.toast('CLEAN BOARD', `${this.clean}/${CLEAN_GOAL} - wake board!`);
    } else {
      this.timeLeft = Math.max(0, this.timeLeft - FLAT_COST);
      this.playSfx('error_001.ogg');
      this.game.hud.toast('FLAT WATER', `-${FLAT_COST}s - wait for the wake under the gangway`);
      if (this.timeLeft <= 0) this.end(false, 'Out of time - the tide window closed');
    }
  }

  private end(win: boolean, reason: string) {
    if (!this.active) return;
    this.active = false;
    this.runGroup.visible = false;
    this.setHud('');
    this.game.bus.emit('mission', { kind: win ? 'pass' : 'fail', id: 'harbour-pilot' });
    if (win) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'harbour pilot wake board' });
      this.game.hud.toast('WAKE BOARD DONE', `${CLEAN_GOAL} clean boards - ${PAY.job} dollars banked`);
    } else if (reason) this.game.hud.toast('WAKE BOARD FAILED', reason);
  }

  private playSfx(name: string) {
    try { (this.game as any).audio?.play?.(`/assets/audio/kenney-interface-sounds/${name}`, { volume: 0.5, position: new THREE.Vector3(CX, 2, CZ) }); } catch { /* sound optional */ }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    if (dx * dx + dz * dz > FAR * FAR) { this.group.visible = false; return; }
    this.group.visible = true;
    const t = this.game.time;
    // Front lamp pulses on its unique material (only while near).
    if (this.lampMat) this.lampMat.emissiveIntensity = 1.0 + Math.sin(t * 3) * 0.6;
    // Gangway: sways, steadies (amplitude -> 0) while the wake is under it.
    if (this.gangway) {
      this.sway += ((this.active && this.wakeOn() ? 0 : 1) - this.sway) * Math.min(1, d * 3);
      this.gangway.rotation.x = Math.sin(t * 1.4) * 0.03 * this.sway;
    }
    if (!this.active) { this.setHud(''); this.offerStart(); return; }
    this.boardCd = Math.max(0, this.boardCd - d);
    // Boat cuts the wake: ping-pong down the rail.
    this.boatZ += this.boatDir * BOAT_SPEED * d;
    if (this.boatZ > RAIL_Z1) { this.boatZ = RAIL_Z1; this.boatDir = -1; }
    else if (this.boatZ < RAIL_Z0) { this.boatZ = RAIL_Z0; this.boatDir = 1; }
    if (this.boat) {
      this.boat.position.set(GANG_X, 0.45 + Math.sin(t * 1.2) * 0.08, this.boatZ);
      this.boat.rotation.set(Math.sin(t * 0.9) * 0.02, this.boatDir > 0 ? 0 : Math.PI, Math.sin(t * 1.1) * 0.02);
    }
    this.wakeDisc?.set(GANG_X, 0.45, this.boatZ, 2.2);
    this.wakeRing?.setColor(this.wakeOn() ? 0x3cdc5a : 0xff8c1a);
    this.timeLeft -= d;
    if (this.timeLeft <= 0) { this.end(false, 'Out of time - the tide window closed'); return; }
    this.setHud(`WAKE BOARD ${this.clean}/${CLEAN_GOAL} - ${Math.ceil(this.timeLeft)}s - ${this.wakeOn() ? 'WAKE! BOARD NOW' : 'flat water'}`);
    this.blip.x = START_X; this.blip.z = START_Z;
    this.game.frameBlips.push(this.blip);
    const p = this.game.player.position;
    const near = (p.x - START_X) ** 2 + (p.z - START_Z) ** 2 < 25;
    const inter = (this.game as any).interact;
    if (near && inter && typeof inter.offer === 'function' && !this.game.dead && !this.game.player.vehicle && !(this.game as any).flying) {
      inter.offer({
        id: 'harbour-pilot-board', x: START_X, y: 1, z: START_Z, r: 5, priority: 4,
        label: this.wakeOn() ? `Board on the wake - ${this.clean}/${CLEAN_GOAL} clean` : `Board on flat water - costs ${FLAT_COST}s`,
        act: () => this.board(),
      });
    }
  }

  private offerStart() {
    const p = this.game.player.position;
    if ((p.x - START_X) ** 2 + (p.z - START_Z) ** 2 >= 25 || this.game.dead || this.game.player.vehicle || (this.game as any).flying) return;
    const inter = (this.game as any).interact;
    if (!inter || typeof inter.offer !== 'function') return;
    inter.offer({
      id: 'harbour-pilot-start', x: START_X, y: 1, z: START_Z, r: 5, priority: 4,
      label: `Start wake board - ${PAY.petty} dollars, ${CLEAN_GOAL} clean boards pay ${PAY.job} dollars`,
      act: () => this.startRun(),
    });
  }

  debug() {
    return { active: this.active, visible: this.group.visible, clean: this.clean, boards: this.boards, timeLeft: Math.ceil(this.timeLeft), wake: this.active ? this.wakeOn() : false, boatZ: Math.round(this.boatZ * 10) / 10 };
  }

  dispose() {
    if (this.active) this.end(false, '');
    this.disposed = true;
    this.active = false;
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) { try { this.game.removeVehicle(this.car); } catch { /* already gone */ } }
    this.car = null;
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.startRing?.remove(); this.startRing = null;
    this.wakeRing?.remove(); this.wakeRing = null;
    this.wakeDisc?.remove(); this.wakeDisc = null;
    this.lampMat?.dispose(); this.lampMat = null;
    this.setHud('');
    this.hud?.remove();
    this.hud = null;
    delete (this.game as any).harbourPilot;
  }
}

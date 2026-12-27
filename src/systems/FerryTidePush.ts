/**
 * S2090 - Tide Push Ferry: the tide pushes, the wheel only steers.
 * The ferry sails an eastbound channel from the (82, -164) dock through
 * 5 gates. A tide clock drives a current along AND sideways across the
 * channel (wind from weather veers it); the engine only holds a modest
 * forward drive and the wheel (A/D, or a steer offer) turns the bow, so
 * the player steers into the sideways push to stay between the piers.
 * Crossing a gate with the current pays PAY.job, against it pays
 * PAY.petty and costs 20 s of drift-lock (wheel jammed). All 5 gates
 * bank PAY.gig. Grounding on a sandbar costs 10 s; kissing a pier costs
 * 10 s. FerryFleet / weather are consulted with `?.` only; the ferry
 * itself is a local merged mesh so the run works on every tier.
 * Bow anchor (S2631): holding E drops a bow line to a blipped buoy for
 * up to 8 s - the sideways push is damped by 60% but forward drive is
 * capped at 2 m/s, so you anchor to line up a gate, then release to run
 * it. The buoy drifts with the (weather-fed) current and is checked
 * only at 10 Hz while a crossing is live.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { PAY } from './Bank';

const CX = 82, CZ = -164;                 // channel start / anchor
const DOCK_X = CX + 12, DOCK_Z = CZ - 16; // dock on free ground: 12 m off street x=82, 16 m off street z=-164
const OPEN = 8, CLOSE = 18;
const RUN_TIME = 240;                     // 4-minute crossing
const TIDE_PERIOD = 240;                  // seconds per full tide cycle
const TIDE_MAX = 1.6;                        // m/s, tide pushes along the channel, always slower than the engine (2.6)
const TIDE_LAT_MAX = 1.4;                   // m/s, tide pushes sideways between the piers
const DRIVE = 2.6;                          // m/s forward drive - constant, the wheel only steers
const TURN = 1.05;                          // rad/s wheel authority
const STEER_HOLD = 2;                       // s a phone steer offer holds the wheel
const PIER_CD = 2.5;                        // s between pier-kiss penalties
const ANCHOR_MAX = 8;                       // s a bow anchor holds
const ANCHOR_HOLD = 0.6;                    // s holding E to drop it
const ANCHOR_DRIVE = 2;                     // m/s forward-drive cap while anchored
const ANCHOR_LAT_KEEP = 0.4;                // sideways push left after 60% damping
const ANCHOR_CHECK_DT = 0.1;                // buoy / line check at 10 Hz, live crossings only
const BUOY_MAX = 30;                        // m bow-to-buoy before the line snaps
const FAR = 300;
const X_MIN = 84, X_MAX = 214, Z_MIN = -178, Z_MAX = -150;
const GATE_R = 6.5, BAR_R = 7;

interface Gate { x: number; z: number; done: boolean }
const GATES: { x: number; z: number }[] = [
  { x: 108, z: -164 }, { x: 134, z: -172 }, { x: 160, z: -156 },
  { x: 186, z: -172 }, { x: 212, z: -164 },
];
const BARS: { x: number; z: number }[] = [
  { x: 121, z: -176 }, { x: 147, z: -152 }, { x: 173, z: -176 }, { x: 199, z: -152 },
];
// Steer offers for phones (keyboard A/D do the same): dir -1 = port, +1 = starboard.
const STEERS: { dir: number; label: string }[] = [
  { dir: -1, label: 'Steer port (wheel left)' },
  { dir: 1, label: 'Steer starboard (wheel right)' },
];

const _m = new THREE.Matrix4();
const _c = new THREE.Color();
const _v = new THREE.Vector3();

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.attributes.position.count, c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) a.set([c.r, c.g, c.b], i * 3);
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}

export class FerryTidePush implements System {
  static anchor = { x: CX, z: CZ, r: 150 };

  private group = new THREE.Group();
  private ferry = new THREE.Group();
  private arrowMesh: THREE.Mesh | null = null;
  private arrowMat = mats.uniqueBasic({ color: 0x3cdc5a });
  private currentGroup = new THREE.Group();
  private pierMesh: THREE.Mesh | null = null;
  private currentSp = 0;
  private currentMat = mats.uniqueBasic({ color: 0x3ce8ff, transparent: true, opacity: 0.45, depthWrite: false });
  private gateBatch!: InstBatch;
  private barBatch!: InstBatch;
  private dockRing!: InstHandle;
  private anchorLine: THREE.Line | null = null;
  private anchorGeo: THREE.BufferGeometry | null = null;
  private buoy: InstHandle | null = null;
  private buoyRing: InstHandle | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private visible = false;
  private waterY = -0.6;

  private active = false;
  private fx = CX; private fz = CZ; private yaw = 0;
  private prevFx = CX; private prevFz = CZ;
  private timeLeft = RUN_TIME;
  private gates: Gate[] = GATES.map((g) => ({ ...g, done: false }));
  private barCd = new Float32Array(BARS.length);
  private tideSpeed = 0; private tideLat = 0; private tideState = 1; // 1 east, -1 west, 0 slack
  private windAlong = 0; private windLat = 0; private stormBoost = 1;
  private lastVx = 0; private lastVz = 0;
  private steerHoldDir = 0; private steerHoldT = 0;
  private pierCd = new Float32Array(2); // [north, south]
  private currentAng = 0;
  private steered = false; // a gate pays only when somebody steered since the last one
  private driftLock = 0; private stuckT = 0;
  private anchored = false; private anchorT = 0; private anchorCheckT = 0;
  private buoyX = CX; private buoyZ = CZ;
  private acc = 0;
  private fleetSeen = false;
  private runs = 0;
  private blip: { x: number; z: number; color: string; size?: number } = { x: DOCK_X, z: DOCK_Z, color: '#3ce8ff', size: 10 };
  private blipBuoy: { x: number; z: number; color: string; size?: number } = { x: DOCK_X, z: DOCK_Z, color: '#ff9f2a', size: 9 };

  constructor(private game: Game) {
    (game as any).ferryTidePush = this;
    this.group.name = 'ferry-tide-push';
    this.ferry.name = 'ferry-tide-push-ferry';
    try { const y = this.game.city.waterLevel(CX, CZ); if (y !== null && Number.isFinite(y)) this.waterY = y; } catch { /* sea fallback */ }
    this.group.add(this.ferry);
    this.currentGroup.name = 'ferry-tide-push-current';
    this.group.add(this.currentGroup);
    this.game.gfx.scene.add(this.group);
    this.buildFerry(); this.buildDock(); this.buildArrows(); this.buildPiers(); this.buildCurrent(); this.buildAnchor();
    const base = new THREE.Matrix4().makeScale(5, 5, 5);
    this.gateBatch = inst.batch('hoop', GATES.length, { owner: this.group, base });
    this.barBatch = inst.batch('disc', BARS.length, { owner: this.group, base: new THREE.Matrix4().makeScale(6, 1, 6) });
    for (let i = 0; i < GATES.length; i++) {
      _m.makeRotationY(Math.PI / 2); _m.setPosition(GATES[i].x, this.waterY + 1.2, GATES[i].z);
      this.gateBatch.setMatrixAt(i, _m); this.gateBatch.setColorAt(i, _c.setHex(0xffd23f));
    }
    for (let i = 0; i < BARS.length; i++) {
      _m.makeTranslation(BARS[i].x, this.waterY + 0.15, BARS[i].z);
      this.barBatch.setMatrixAt(i, _m); this.barBatch.setColorAt(i, _c.setHex(0xd9b46a));
    }
    this.dockRing = inst.add('ring', { x: DOCK_X, y: this.waterY + 0.15, z: DOCK_Z, scale: 3, color: 0x3ce8ff, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#9be9ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    try { this.game.hud.region('bc').appendChild(this.hud); } catch { document.body.appendChild(this.hud); }
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.end(false, 'You went down'); });
    const phone = (this.game as any).phone;
    if (phone && typeof phone.registerApp === 'function') phone.registerApp({
      key: 'tide-ferry', name: 'TIDE FERRY', glyph: 'F', bg: '#0e7a9b',
      rows: () => [
        { t: 'Tide Push Ferry', s: this.active ? `Crossing - ${this.doneCount()}/5 gates` : `Open ${OPEN}:00-${CLOSE}:00 - ride the current`, c: '#3ce8ff' },
        { t: 'Start a crossing', s: `5 gates, all pay ${PAY.gig} dollars`, act: () => this.start() },
      ],
    });
  }

  busy() { return this.active; }

  debug() {
    return { active: this.active, visible: this.visible, gates: this.doneCount(), timeLeft: Math.max(0, Math.round(this.timeLeft)),
      tide: Math.round(this.tideSpeed * 10) / 10, tideLat: Math.round(this.tideLat * 10) / 10,
      heading: Math.round(this.yaw * 100) / 100, x: Math.round(this.fx), z: Math.round(this.fz),
      fleet: this.fleetSeen, runs: this.runs, open: this.isOpen(),
      anchored: this.anchored, anchorLeft: Math.max(0, Math.round(this.anchorT * 10) / 10),
      buoy: this.anchored ? [Math.round(this.buoyX), Math.round(this.buoyZ)] : null };
  }

  private doneCount() { let n = 0; for (const g of this.gates) if (g.done) n++; return n; }
  private isOpen() { const h = this.game.gfx.timeOfDay; return h >= OPEN && h < CLOSE; }
  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }
  private groundY(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* fallback */ }
    return 0.2;
  }
  private ping(path: string) { try { (this.game as any).audio?.play(path, { volume: 0.45 }); } catch { /* no audio */ } }

  private buildFerry() {
    const parts: THREE.BufferGeometry[] = [];
    const box = (x: number, y: number, z: number, w: number, h: number, d: number, hex: number) => {
      const g = new THREE.BoxGeometry(w, h, d); g.translate(x, y, z); parts.push(tint(g.toNonIndexed(), hex));
    };
    box(0, 0.5, 0, 12, 1.2, 4.6, 0xb03030);          // hull (length along x)
    box(0, 1.35, 0, 10.4, 0.7, 3.8, 0x2a6f7a);      // deckhouse base
    box(-1.5, 2.2, 0, 3.4, 1.5, 3.2, 0xe8eef2);     // cabin
    box(-1.5, 2.95, 0, 3.8, 0.2, 3.5, 0xffd23f);    // cabin roof
    box(3.2, 2.1, 0, 1.1, 1.6, 1.1, 0x3a3c40);      // funnel
    box(3.2, 2.95, 0, 1.3, 0.25, 1.3, 0xd8262c);    // funnel cap
    box(-4.6, 2.0, 0, 0.2, 1.4, 0.2, 0x8a8f94);     // mast
    box(-4.6, 2.85, 0, 1.4, 0.2, 0.2, 0xffd23f);    // mast light bar
    const geo = mergeGeometries(parts, false); parts.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.7, metalness: 0.25 }));
    mesh.name = 'ferry-tide-push-boat'; mesh.castShadow = false; mesh.receiveShadow = true;
    this.ferry.add(mesh);
    this.ferry.userData.noBatch = true;
  }

  private buildDock() {
    const parts: THREE.BufferGeometry[] = [];
    const box = (x: number, y: number, z: number, w: number, h: number, d: number, hex: number) => {
      const g = new THREE.BoxGeometry(w, h, d); g.translate(x, y, z); parts.push(tint(g.toNonIndexed(), hex));
    };
    const gy = this.groundY(DOCK_X, DOCK_Z);
    box(DOCK_X, gy + 0.5, DOCK_Z, 8, 1, 3, 0x8a6a40);       // pier planks
    box(DOCK_X, gy + 1.3, DOCK_Z, 3, 2.4, 2.6, 0x7a3aa8);   // hut
    box(DOCK_X, gy + 2.6, DOCK_Z, 3.6, 0.25, 3.1, 0xffd23f);
    box(DOCK_X - 3.5, gy + 1, DOCK_Z + 1.5, 0.4, 2, 0.4, 0x3a3c40);
    box(DOCK_X + 3.5, gy + 1, DOCK_Z + 1.5, 0.4, 2, 0.4, 0x3a3c40);
    const geo = mergeGeometries(parts, false); parts.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85 }));
    mesh.name = 'ferry-tide-push-dock'; mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
  }

  private buildPiers() {
    // Pilings + rails along both channel edges (Z_MIN / Z_MAX) and a
    // destination pier at the east end. The ferry clamps to the channel
    // bounds, so a hull that reaches an edge is kissing these piers.
    const parts: THREE.BufferGeometry[] = [];
    const box = (x: number, y: number, z: number, w: number, h: number, d: number, hex: number) => {
      const g = new THREE.BoxGeometry(w, h, d); g.translate(x, y, z); parts.push(tint(g.toNonIndexed(), hex));
    };
    for (let x = 90; x <= 210; x += 15) {
      box(x, this.waterY + 1, Z_MIN - 2.5, 0.6, 2.6, 0.6, 0x6b4a2a);
      box(x, this.waterY + 1, Z_MAX + 2.5, 0.6, 2.6, 0.6, 0x6b4a2a);
    }
    box(150, this.waterY + 2.4, Z_MIN - 2.5, 132, 0.35, 0.5, 0x8a6a40); // north rail
    box(150, this.waterY + 2.4, Z_MAX + 2.5, 132, 0.35, 0.5, 0x8a6a40); // south rail
    for (let i = 0; i < 4; i++) box(X_MAX + 5, this.waterY + 0.5, CZ - 6 + i * 4, 5, 1, 0.6, 0x6b4a2a);
    box(X_MAX + 5, this.waterY + 1.1, CZ, 6, 0.3, 14, 0x8a6a40);        // east destination pier
    const geo = mergeGeometries(parts, false); parts.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85 }));
    mesh.name = 'ferry-tide-push-piers'; mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    mesh.visible = false; // channel piers: run only
    this.pierMesh = mesh;
    this.group.add(mesh);
  }

  private buildCurrent() {
    // Current streaks: thin boxes along the channel, one merged mesh whose
    // group is rotated each second to point along the live current.
    const parts: THREE.BufferGeometry[] = [];
    for (let i = 0; i < 8; i++) {
      const g = new THREE.BoxGeometry(7, 0.08, 0.35);
      g.translate(100 + i * 16, this.waterY + 0.18, -170 + (i % 3) * 6);
      parts.push(g);
    }
    const geo = mergeGeometries(parts, false); parts.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, this.currentMat);
    mesh.name = 'ferry-tide-push-current-streaks'; mesh.castShadow = false;
    this.currentGroup.add(mesh);
  }

  private buildArrows() {
    // One merged mesh of five east-pointing cones, one above each gate.
    const parts: THREE.BufferGeometry[] = [];
    for (const g of GATES) {
      const cone = new THREE.ConeGeometry(1.3, 3.2, 10);
      cone.rotateZ(-Math.PI / 2);           // point +x (east)
      cone.translate(g.x, this.waterY + 3.4, g.z);
      parts.push(cone);
      const shaft = new THREE.BoxGeometry(3.4, 0.5, 0.5);
      shaft.translate(g.x - 2.6, this.waterY + 3.4, g.z);
      parts.push(shaft);
    }
    const geo = mergeGeometries(parts, false); parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.arrowMesh = new THREE.Mesh(geo, this.arrowMat);
    this.arrowMesh.name = 'ferry-tide-push-arrows'; this.arrowMesh.castShadow = false;
    this.group.add(this.arrowMesh);
  }

  /** One line mesh + one shared-inst buoy/ring: the whole anchor rig. */
  private buildAnchor() {
    const pos = new Float32Array(6);
    this.anchorGeo = new THREE.BufferGeometry();
    this.anchorGeo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    this.anchorLine = new THREE.Line(this.anchorGeo, mats.basic({ color: 0xffd23f }));
    this.anchorLine.name = 'ferry-tide-push-anchor-line';
    this.anchorLine.frustumCulled = false; this.anchorLine.visible = false;
    this.group.add(this.anchorLine);
    this.buoy = inst.add('cone', { x: CX, y: this.waterY + 0.1, z: CZ, sx: 0.7, sy: 1.1, sz: 0.7, color: 0xff7a1a, owner: this.group, visible: false });
    this.buoyRing = inst.add('ring', { x: CX, y: this.waterY + 0.15, z: CZ, scale: 1.6, color: 0xffd23f, owner: this.group, visible: false });
  }

  private anchorOff() {
    this.anchored = false; this.anchorT = 0; this.anchorCheckT = 0;
    if (this.anchorLine) this.anchorLine.visible = false;
    this.buoy?.setVisible(false); this.buoyRing?.setVisible(false);
  }

  /** Hold E: drop the bow line to a buoy set up-current (against the side push). */
  private dropAnchor() {
    if (!this.active || this.anchored || this.disposed) return;
    const hx = Math.cos(this.yaw), hz = -Math.sin(this.yaw);
    this.buoyX = THREE.MathUtils.clamp(this.fx + hx * 4, X_MIN + 4, X_MAX - 4);
    this.buoyZ = THREE.MathUtils.clamp(this.fz + hz * 4 + (Math.abs(this.tideLat) > 0.4 ? -Math.sign(this.tideLat) * 6 : 0), Z_MIN + 3, Z_MAX - 3);
    this.anchored = true; this.anchorT = ANCHOR_MAX; this.anchorCheckT = 0;
    this.buoy?.set(this.buoyX, this.waterY + 0.1, this.buoyZ); this.buoy?.setVisible(true);
    this.buoyRing?.set(this.buoyX, this.waterY + 0.15, this.buoyZ); this.buoyRing?.setVisible(true);
    if (this.anchorLine) this.anchorLine.visible = true;
    this.game.hud.toast('ANCHOR DOWN', `Side push -60% for ${ANCHOR_MAX} s - drive capped at ${ANCHOR_DRIVE} m/s`);
    this.ping('/assets/audio/kenney-interface-sounds/bong_001.ogg');
  }

  private releaseAnchor(msg = '') {
    if (!this.anchored) return;
    this.anchorOff();
    if (msg) { this.game.hud.toast('ANCHOR UP', msg); this.ping('/assets/audio/kenney-interface-sounds/error_001.ogg'); }
  }

  /** 10 Hz only, live crossings: the buoy drifts with the weather-fed current; too far and the line snaps. */
  private checkAnchor() {
    if (!this.anchored) return;
    this.buoyX = THREE.MathUtils.clamp(this.buoyX + this.tideSpeed * 0.18 * ANCHOR_CHECK_DT, X_MIN + 2, X_MAX - 2);
    this.buoyZ = THREE.MathUtils.clamp(this.buoyZ + this.tideLat * 0.18 * ANCHOR_CHECK_DT, Z_MIN + 2, Z_MAX - 2);
    this.buoy?.set(this.buoyX, this.waterY + 0.1 + Math.sin(this.game.time * 2) * 0.05, this.buoyZ);
    this.buoyRing?.set(this.buoyX, this.waterY + 0.15, this.buoyZ);
    const dx = this.fx - this.buoyX, dz = this.fz - this.buoyZ;
    if (dx * dx + dz * dz > BUOY_MAX * BUOY_MAX) { this.releaseAnchor('Line snapped - buoy drifted away'); this.game.shake = Math.max(this.game.shake, 0.06); }
  }

  /** Redraw the single line mesh from bow to buoy (no allocation). */
  private drawAnchorLine() {
    if (!this.anchored || !this.anchorLine || !this.anchorGeo) return;
    const a = this.anchorGeo.attributes.position.array as Float32Array;
    a[0] = this.fx + Math.cos(this.yaw) * 6; a[1] = this.waterY + 1.1; a[2] = this.fz - Math.sin(this.yaw) * 6;
    a[3] = this.buoyX; a[4] = this.waterY + 0.3; a[5] = this.buoyZ;
    this.anchorGeo.attributes.position.needsUpdate = true;
  }

  start() {
    if (this.active || this.disposed) return;
    if (!this.isOpen()) { this.game.hud.toast('FERRY CLOSED', `Crossings run ${OPEN}:00-${CLOSE}:00`); return; }
    this.active = true; this.runs++; this.timeLeft = RUN_TIME;
    this.fx = CX; this.fz = CZ; this.yaw = 0; this.prevFx = CX; this.prevFz = CZ;
    this.gates = GATES.map((g) => ({ ...g, done: false }));
    this.barCd.fill(0); this.pierCd.fill(0); this.driftLock = 0; this.stuckT = 0;
    this.steerHoldDir = 0; this.steerHoldT = 0; this.windAlong = 0; this.windLat = 0; this.stormBoost = 1;
    this.anchorOff();
    this.updateGateColors();
    const p = this.game.player;
    p.teleport(_v.set(this.fx, this.waterY + 1.6, this.fz)); p.facing = Math.PI / 2;
    this.game.bus.emit('mission', { kind: 'start', id: 'ferry-tide-push', text: 'Ride the tide through 5 gates' });
    this.game.hud.toast('TIDE PUSH FERRY', 'The tide pushes sideways - steer the wheel against it');
    this.ping('/assets/audio/kenney-interface-sounds/bong_001.ogg');
  }
  stop() { this.end(false, 'Crossing cancelled'); }
  cancel() { this.stop(); }
  abort() { this.stop(); }

  private end(ok: boolean, msg: string) {
    if (!this.active) return;
    this.active = false; this.setHud(''); this.anchorOff();
    this.fx = CX; this.fz = CZ; this.yaw = 0;
    const p = this.game.player;
    p.teleport(_v.set(DOCK_X, this.groundY(DOCK_X, DOCK_Z), DOCK_Z)); p.facing = 0;
    this.gates = GATES.map((g) => ({ ...g, done: false }));
    this.updateGateColors();
    if (ok) {
      this.game.bus.emit('mission', { kind: 'pass', id: 'ferry-tide-push' });
      this.game.hud.toast('CROSSING COMPLETE', `${this.doneCount()} gates banked - all 5 paid the gig`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'ferry-tide-push' });
      this.game.hud.toast('CROSSING OVER', msg);
    }
  }

  private updateGateColors() {
    const done = this.doneCount();
    for (let i = 0; i < this.gates.length; i++) {
      this.gateBatch.setColorAt(i, _c.setHex(this.gates[i].done ? 0x3cdc5a : i === done ? 0x3ce8ff : 0xffd23f));
    }
  }

  /** Current from the tide clock + live wind (1 Hz wind cache, every-frame tide). */
  private computeCurrent() {
    const phase = (this.game.time / TIDE_PERIOD) * Math.PI * 2;
    this.tideSpeed = (Math.sin(phase) * TIDE_MAX + this.windAlong * 0.4) * this.stormBoost;
    // Lateral push is in quadrature: strongest as the along-tide turns slack.
    this.tideLat = Math.sin(phase + 1.1) * TIDE_LAT_MAX * this.stormBoost + this.windLat * 0.35;
  }

  private tick1Hz() {
    try {
      const w = (this.game as any).weather;
      if (w?.wind) {
        this.windAlong = THREE.MathUtils.clamp(Number(w.wind.x) || 0, -2, 2);
        this.windLat = THREE.MathUtils.clamp(Number(w.wind.z) || 0, -2, 2);
      }
      this.stormBoost = w?.name === 'storm' ? 1.15 : 1;
    } catch { /* weather not ready */ }
    this.computeCurrent();
    const state = this.tideSpeed > 0.5 ? 1 : this.tideSpeed < -0.5 ? -1 : 0;
    if (state !== this.tideState) {
      this.tideState = state;
      this.arrowMat.color.setHex(state > 0 ? 0x3cdc5a : state < 0 ? 0xff5a4a : 0x9aa7b0);
    }
    // Rotate the streak group along the current; hide it when slack.
    const sp = Math.hypot(this.tideSpeed, this.tideLat);
    this.currentSp = sp;
    if (sp > 0.4) {
      const ang = -Math.atan2(this.tideLat, this.tideSpeed);
      if (Math.abs(ang - this.currentAng) > 0.04) { this.currentAng = ang; this.currentGroup.rotation.y = ang; }
    }
    try { this.fleetSeen = !!this.game.feature('FerryFleet')?.debug?.(); } catch { /* fleet not streamed in */ }
  }

  /** Phone steer offer: hold the wheel one way for a few seconds. */
  private steer(dir: number) {
    if (!this.active) return;
    if (this.driftLock > 0) { this.game.hud.toast('WHEEL JAMMED', 'Drift-locked - wait for the tide to free you'); return; }
    this.steerHoldDir = dir; this.steerHoldT = STEER_HOLD;
  }

  private crossGate(i: number) {
    const g = this.gates[i]; g.done = true;
    if (!this.steered) { this.updateGateColors(); this.game.hud.toast(`GATE ${i + 1}/5`, 'Drifted through - steer to be paid'); return; }
    this.steered = false;
    const vx = this.lastVx;
    const withCurrent = (this.tideSpeed > 0.5 && vx > 0) || (this.tideSpeed < -0.5 && vx < 0);
    if (withCurrent) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'tide gate with current' });
      this.game.hud.toast(`GATE ${i + 1}/5 - WITH THE TIDE`, `+${PAY.job} dollars - free ride`);
      this.ping('/assets/audio/kenney-interface-sounds/bong_001.ogg');
    } else {
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'tide gate against current' });
      this.driftLock = 4;
      this.game.hud.toast(`GATE ${i + 1}/5 - AGAINST THE TIDE`, `+${PAY.petty} dollars - 4 s drift-lock`);
      this.ping('/assets/audio/kenney-interface-sounds/error_001.ogg');
    }
    this.updateGateColors();
    if (this.doneCount() === GATES.length) {
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'all five tide gates' });
      this.game.hud.toast('ALL FIVE GATES', `+${PAY.gig} dollars gig banked`);
      this.end(true, '');
    }
  }

  update(dt: number) {
    if (dt <= 0 || this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const camD2 = (cam.x - CX) * (cam.x - CX) + (cam.z - CZ) * (cam.z - CZ);
    this.visible = camD2 < FAR * FAR;
    this.group.visible = this.visible;
    // Channel course (gates, sandbars, piers, arrows, current): run only.
    const courseOn = this.visible && this.active;
    if (this.gateBatch) this.gateBatch.visible = courseOn;
    if (this.barBatch) this.barBatch.visible = courseOn;
    if (this.arrowMesh) this.arrowMesh.visible = courseOn;
    if (this.pierMesh) this.pierMesh.visible = courseOn;
    this.currentGroup.visible = courseOn && this.currentSp > 0.4;
    if (!this.visible && !this.active) return;

    this.acc += dt;
    if (this.acc >= 1) { this.acc = 0; this.tick1Hz(); }

    if (!this.active) {
      this.ferry.position.set(DOCK_X, this.waterY + 0.45 + Math.sin(this.game.time * 0.9) * 0.08, DOCK_Z);
      this.ferry.rotation.y = 0;
      const p = this.game.player;
      if (this.isOpen() && !this.game.dead && !p.vehicle && Math.hypot(p.position.x - DOCK_X, p.position.z - DOCK_Z) < 8) {
        this.blip.x = DOCK_X; this.blip.z = DOCK_Z; this.game.frameBlips.push(this.blip);
        (this.game as any).interact?.offer({
          id: 'ferry-tide-push-start', x: DOCK_X, y: 1, z: DOCK_Z, r: 8, priority: 4, vehicleOk: true,
          label: `Board the tide ferry - 5 gates, all 5 pays ${PAY.gig} dollars`,
          act: () => this.start(),
        });
      }
      return;
    }

    // --- active crossing: the tide pushes, the wheel only steers ---
    this.computeCurrent();
    if (this.driftLock > 0) this.driftLock -= dt;
    if (this.stuckT > 0) this.stuckT -= dt;
    if (this.pierCd[0] > 0) this.pierCd[0] -= dt;
    if (this.pierCd[1] > 0) this.pierCd[1] -= dt;
    if (this.steerHoldT > 0) this.steerHoldT -= dt;
    if (this.anchored) {
      this.anchorT -= dt;
      if (this.anchorT <= 0) this.releaseAnchor('Anchor timed out - drive is free again');
      else { this.anchorCheckT += dt; if (this.anchorCheckT >= ANCHOR_CHECK_DT) { this.anchorCheckT = 0; this.checkAnchor(); } }
    }
    // Wheel: A/D (or a phone steer offer) turn the bow; no throttle, no nudge.
    let steer = 0;
    if (this.driftLock <= 0) {
      steer = this.game.input.axis('KeyA', 'KeyD');
      if (this.steerHoldT > 0) steer += this.steerHoldDir;
      steer = THREE.MathUtils.clamp(steer, -1, 1);
    }
    if (steer !== 0) this.steered = true;
    if (steer !== 0) this.yaw += -steer * TURN * dt; // A (left) swings the bow north
    const damp = this.stuckT > 0 ? 0.15 : 1;
    const fwdX = Math.cos(this.yaw), fwdZ = -Math.sin(this.yaw);
    // Anchored: drive capped at ANCHOR_DRIVE, sideways tide cut to 40% (60% damped).
    const drive = this.anchored ? Math.min(DRIVE, ANCHOR_DRIVE) : DRIVE;
    const vx = (fwdX * drive + this.tideSpeed) * damp;
    const vz = (fwdZ * drive + (this.anchored ? this.tideLat * ANCHOR_LAT_KEEP : this.tideLat)) * damp;
    this.lastVx = vx; this.lastVz = vz;
    this.fx = THREE.MathUtils.clamp(this.fx + vx * dt, X_MIN, X_MAX);
    let nz = this.fz + vz * dt, kiss = 0;
    if (nz < Z_MIN) { nz = Z_MIN; if (vz < -0.3) kiss = -1; }
    else if (nz > Z_MAX) { nz = Z_MAX; if (vz > 0.3) kiss = 1; }
    this.fz = nz;
    if (kiss !== 0 && this.pierCd[kiss < 0 ? 0 : 1] <= 0) {
      // Kissed a pier instead of a flat reset: -10 s, bounce off the piles.
      this.pierCd[kiss < 0 ? 0 : 1] = PIER_CD;
      this.timeLeft -= 10;
      this.fz = kiss < 0 ? Z_MIN + 1.2 : Z_MAX - 1.2;
      this.game.hud.toast('PIER KISS!', `-10 s - steered into the ${kiss < 0 ? 'north' : 'south'} pier`);
      this.game.shake = Math.max(this.game.shake, 0.08);
      this.ping('/assets/audio/kenney-interface-sounds/error_001.ogg');
    }
    this.ferry.position.set(this.fx, this.waterY + 0.45 + Math.sin(this.game.time * 1.3) * 0.09, this.fz);
    this.ferry.rotation.set(Math.sin(this.game.time * 1.1) * 0.015, this.yaw, Math.sin(this.game.time * 0.9) * 0.02);
    this.drawAnchorLine();

    // Carry the player with the ferry (same delta trick as FerryDeckChase).
    const p = this.game.player;
    if (!p.vehicle) { p.position.x += this.fx - this.prevFx; p.position.z += this.fz - this.prevFz; }
    this.prevFx = this.fx; this.prevFz = this.fz;

    // Gates
    for (let i = 0; i < this.gates.length; i++) {
      const g = this.gates[i];
      if (g.done) continue;
      const dx = this.fx - g.x, dz = this.fz - g.z;
      if (dx * dx + dz * dz < GATE_R * GATE_R) this.crossGate(i);
      if (!this.active) return;
    }
    // Sandbars
    for (let i = 0; i < BARS.length; i++) {
      if (this.barCd[i] > 0) { this.barCd[i] -= dt; continue; }
      const dx = this.fx - BARS[i].x, dz = this.fz - BARS[i].z;
      if (dx * dx + dz * dz < BAR_R * BAR_R) {
        this.barCd[i] = 6; this.stuckT = 2; this.timeLeft -= 10;
        this.game.hud.toast('SANDBAR!', '-10 s - the ferry is stuck on mud');
        this.game.shake = Math.max(this.game.shake, 0.08);
      }
    }
    this.timeLeft -= dt;
    const next = this.gates.find((g) => !g.done);
    if (next) { this.blip.x = next.x; this.blip.z = next.z; this.game.frameBlips.push(this.blip); }
    if (this.anchored) { this.blipBuoy.x = this.buoyX; this.blipBuoy.z = this.buoyZ; this.game.frameBlips.push(this.blipBuoy); }
    // Anchor and steer share one prompt: anchor on most 1.5 s windows, steer
    // on the third - so a phone can drop, steer against the (damped) push,
    // then haul the anchor and run the gate. Keyboard A/D steers any time.
    if (Math.floor(this.game.time / 1.5) % 3 !== 2) {
      (this.game as any).interact?.offer(this.anchored ? {
        id: 'ferry-tide-push-anchor-up', x: this.fx, y: 1, z: this.fz, r: 18, priority: 7, hold: 0.4, vehicleOk: true,
        label: `Haul anchor - release (${Math.max(0, Math.ceil(this.anchorT))}s left, side -60%)`,
        act: () => this.releaseAnchor('Released - run the gate straight'),
      } : {
        id: 'ferry-tide-push-anchor', x: this.fx, y: 1, z: this.fz, r: 18, priority: 7, hold: ANCHOR_HOLD, vehicleOk: true,
        label: `Hold E - drop bow anchor (${ANCHOR_MAX} s, side -60%, drive ${ANCHOR_DRIVE} m/s)`,
        act: () => this.dropAnchor(),
      });
    } else {
      const st = STEERS[Math.floor(this.game.time / 2) % STEERS.length];
      (this.game as any).interact?.offer({
        id: 'ferry-tide-push-steer', x: this.fx, y: 1, z: this.fz, r: 18, priority: 6, vehicleOk: true,
        label: `${st.label} - tide pushes ${Math.round(this.tideLat * 10) / 10} m/s sideways`,
        act: () => this.steer(st.dir),
      });
    }
    const dir = this.tideState > 0 ? 'E' : this.tideState < 0 ? 'W' : 'slack';
    this.setHud(`TIDE FERRY ${this.doneCount()}/5 - ${Math.max(0, Math.ceil(this.timeLeft))}s - push ${dir} ${Math.abs(Math.round(this.tideSpeed * 10) / 10)} / side ${Math.round(this.tideLat * 10) / 10} m/s${this.anchored ? ` - ANCHORED ${Math.max(0, Math.ceil(this.anchorT))}s` : ''}${this.driftLock > 0 ? ` - WHEEL JAMMED ${Math.ceil(this.driftLock)}s` : ''}`);
    if (this.timeLeft <= 0) this.end(false, 'Out of time - the tide turned');
  }

  dispose() {
    this.disposed = true; this.active = false; this.setHud('');
    this.gateBatch?.dispose(); this.barBatch?.dispose(); this.dockRing?.remove();
    this.buoy?.remove(); this.buoyRing?.remove(); this.anchorGeo?.dispose(); this.anchorLine = null;
    this.hud?.remove();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.arrowMat.dispose();
    this.currentMat.dispose();
    delete (this.game as any).ferryTidePush;
  }
}

/**
 * S1924 - Reverse Ransom: back into trouble, forward into nowhere.
 * The fun is reverse as a weapon - the getaway car only scores in reverse, so
 * you back through a barricade line, nudging patrol cars out of the way, and
 * any forward driving burns the ransom clock instead of helping.
 * Road x=164 runs north-south (forward is +z, so reversing heads to -z).
 * Dressed spot is a telephone box on the sidewalk at (176, 106.5), door to the street. Hours 16:00-22:00.
 * Back 350 m through 4 barricades in 3 minutes pays PAY.gig. A forward burst
 * over 5 m/s costs 10 s; a barricade hit over 8 m/s adds 10 heat.
 * Show spot: 164,2,102,18,205,2,102.
 */
import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';
import { inst, type InstHandle } from '../render/SharedInst';
import { prop as realProp } from '../render/PropInst';
import { props } from '../render/PropKit';
import { mats } from '../render/Mats';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { PAY } from './Bank';

const ROAD_X = 164;
const SIDE_X = 176; // telephone box, 12 m off the road centre
const CZ = 106.5;
const LANE_X = ROAD_X - 6.4; // west driving lane
const GOAL_M = 350;
const RUN_S = 180;
const NEAR = 300;
const GATE_Z = [22, -58, -138, -218];
const PATROL_Z = [-20, -98, -178, -258];
const FINISH_Z = -248; // finish ring stays on the road at z -248
const _m = new THREE.Matrix4();

interface Gate { z: number; prop: THREE.Object3D; ring: InstHandle; cleared: boolean }

export class ReverseRansom implements System {
  static anchor = { x: 175, z: 102, r: 140 };
  private group = new THREE.Group();
  private runGroup = new THREE.Group(); // run-only dressing: hidden until start(), shown again only in a run
  private startRing!: InstHandle;
  private carRing!: InstHandle;
  private finishRing!: InstHandle;
  private beacons: ReturnType<typeof inst.batch> | null = null;
  private sideCones: ReturnType<typeof inst.batch> | null = null;
  private blip: Blip = { x: SIDE_X, z: CZ, color: '#ff4757', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private car: Vehicle | null = null;
  private patrols: Vehicle[] = [];
  private gates: Gate[] = [];
  private dist = 0;
  private timeLeft = RUN_S;
  private checkAcc = 0;
  private fwdCd = 0;
  private hitCd = 0;
  private onFootT = 0;
  private receiver: THREE.Mesh | null = null;
  private phoneBox: THREE.Group | null = null;

  constructor(private game: Game) {
    (game as any).reverseRansom = this;
    this.group.name = 'reverse-ransom';
    this.runGroup.visible = false;
    this.group.add(this.runGroup);
    this.game.gfx.scene.add(this.group);
    this.build();
    this.startRing = inst.add('ring', { x: SIDE_X, y: 0.06, z: CZ, scale: 3, color: 0xff4757, owner: this.group, visible: false });
    this.carRing = inst.add('ring', { x: ROAD_X - 7.75, y: 0.06, z: CZ, scale: 2.6, color: 0xff4757, owner: this.group, visible: false });
    this.finishRing = inst.add('ring', { x: LANE_X, y: 0.06, z: FINISH_Z, scale: 5, color: 0x3cdc5a, owner: this.group, visible: false });
    for (const z of GATE_Z) {
      const prop = props.add(this.group, 'barrier', { x: LANE_X, z, color: 0xff4757 }); // road: only during a run
      prop.visible = false;
      this.gates.push({ z, prop, ring: inst.add('ring', { x: LANE_X, y: 0.06, z, scale: 4, color: 0xff4757, owner: this.group, visible: false }), cleared: false });
    }
    // one beacon batch for the patrol cars, one cone batch for the sidewalk
    this.beacons = inst.batch('orb', 4, { owner: this.group, base: new THREE.Matrix4().makeScale(0.35, 0.35, 0.35), color: 0xff3333 });
    for (let i = 0; i < 4; i++) this.beacons.setMatrixAt(i, _m.makeScale(0.001, 0.001, 0.001));
    this.beacons.instanceMatrix.needsUpdate = true;
    this.sideCones = inst.batch(realProp('coneUnit'), 8, { owner: this.runGroup, base: new THREE.Matrix4().makeScale(0.35, 0.7, 0.35), color: 0xf0621c });
    for (let i = 0; i < 8; i++) {
      _m.makeTranslation(SIDE_X + 1.6, 0, CZ - 9 + i * 3.5);
      this.sideCones.setMatrixAt(i, _m);
    }
    this.sideCones.instanceMatrix.needsUpdate = true;
    this.spawnCar();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ff9aa6;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.endRun(false, 'You went down - ransom lost'); });
    try {
      const phone = (this.game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'reverse-ransom', name: 'RANSOM', glyph: 'R', bg: '#7a1020',
        rows: () => [
          { t: 'Reverse Ransom', s: this.active ? `${Math.floor(this.dist)} / ${GOAL_M} m - ${this.clearedCount()} / 4 barricades - ${Math.ceil(this.timeLeft)}s` : this.isOpen() ? `Back 350 m - ${PAY.gig} dollars` : 'Closed - opens 16:00', c: '#ff4757' },
          { t: 'Start a reverse run', s: this.active ? 'Run live' : `350 m in reverse, 3 min - ${PAY.gig} dollars`, act: () => this.start() },
        ],
      });
    } catch { /* phone optional */ }
  }

  private build() {
    // Run only: gantry / neon / cones / tyres / floodlight.
    props.add(this.runGroup, 'gantrywide', { x: ROAD_X, z: CZ, text: 'BACK IT UP', color: 0xff4757 });
    props.add(this.runGroup, 'neon', { x: SIDE_X, y: 4.2, z: CZ, rotY: -Math.PI / 2, text: 'BACK', color: 0xff4757 });
    props.add(this.runGroup, 'cones', { x: SIDE_X, z: CZ - 9, rotY: Math.PI / 2, color: 0xf0621c });
    props.add(this.runGroup, 'cones', { x: SIDE_X, z: CZ + 18, rotY: Math.PI / 2, color: 0xf0621c });
    props.add(this.runGroup, 'tyres', { x: SIDE_X + 1.5, z: CZ - 8, rotY: -0.2, color: 0xff4757 });
    props.add(this.runGroup, 'floodlight', { x: SIDE_X + 1.5, z: CZ - 9, rotY: Math.PI });
    this.buildPhoneBox();
  }

  /** Telephone box waiting for a call: dark red enamel, door to the street (-x), warm panes, phone + suitcase inside. */
  private buildPhoneBox() {
    const RED = 0x7d1f22, DARK = 0x3a1113, GLASS = 0xffc27a, BLACK = 0x15181c, LEATHER = 0x6b4a33, CREAM = 0xefe4cc;
    const parts: THREE.BufferGeometry[] = [];
    const put = (g: THREE.BufferGeometry, hex: number, x: number, y: number, z: number, ry = 0) => {
      if (ry) g.rotateY(ry); g.translate(SIDE_X + x, y, CZ + z);
      const n = g.toNonIndexed(); const cnt = n.attributes.position.count; const a = new Float32Array(cnt * 3); const c = new THREE.Color(hex);
      for (let i = 0; i < cnt; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
      n.setAttribute('color', new THREE.BufferAttribute(a, 3)); parts.push(n);
    };
    const W = 0.475, H = 2.4; // half-width, height: 0.95 x 0.95 x 2.4 m
    // corner posts + back (east) wall + side walls with pane insets (front -x open, door to street)
    for (const dz of [-W, W]) put(new THREE.BoxGeometry(0.09, H, 0.09), RED, -W, H / 2, dz);
    for (const dz of [-W, W]) put(new THREE.BoxGeometry(0.09, H, 0.09), RED, W, H / 2, dz);
    put(new THREE.BoxGeometry(0.06, H, 0.95), RED, W, H / 2, 0);
    for (const dz of [-W, W]) { put(new THREE.BoxGeometry(0.95, 0.5, 0.06), RED, 0, 0.25, dz); put(new THREE.BoxGeometry(0.95, 0.5, 0.06), RED, 0, H - 0.25, dz); put(new THREE.BoxGeometry(0.95, 0.08, 0.06), RED, 0, 1.25, dz); }
    for (const dz of [-W, W]) put(new THREE.BoxGeometry(0.55, 0.7, 0.03), GLASS, 0.05, 0.75, dz); // lower panes
    for (const dz of [-W, W]) put(new THREE.BoxGeometry(0.55, 0.7, 0.03), GLASS, 0.05, 1.7, dz); // upper panes
    put(new THREE.BoxGeometry(0.08, 0.7, 0.95), GLASS, -W, 1.7, 0); // upper front panes, door gap below
    put(new THREE.BoxGeometry(0.08, 0.55, 0.95), GLASS, -W, 0.78, 0); // lower front panes
    // rounded roof: slab + half-cylinder cap along z
    put(new THREE.BoxGeometry(1.08, 0.08, 1.08), DARK, 0, H + 0.04, 0);
    const cap = new THREE.CylinderGeometry(0.52, 0.52, 1.05, 12, 1, false, 0, Math.PI);
    cap.rotateZ(Math.PI / 2); cap.rotateY(Math.PI / 2); cap.translate(SIDE_X, H + 0.08, CZ);
    const capN = cap.toNonIndexed(); const cc = new Float32Array(capN.attributes.position.count * 3); const ccol = new THREE.Color(RED);
    for (let i = 0; i < capN.attributes.position.count; i++) { cc[i * 3] = ccol.r; cc[i * 3 + 1] = ccol.g; cc[i * 3 + 2] = ccol.b; }
    capN.setAttribute('color', new THREE.BufferAttribute(cc, 3)); parts.push(capN);
    // inside: shelf + black telephone, leather suitcase with a banknote sticking out
    put(new THREE.BoxGeometry(0.5, 0.04, 0.7), LEATHER, 0.15, 1.05, 0);
    put(new THREE.BoxGeometry(0.16, 0.3, 0.22), BLACK, 0.15, 1.22, 0.05);
    put(new THREE.BoxGeometry(0.55, 0.35, 0.4), LEATHER, 0.1, 0.18, 0.15, 0.15);
    put(new THREE.BoxGeometry(0.55, 0.06, 0.4), DARK, 0.1, 0.38, 0.15, 0.15);
    put(new THREE.BoxGeometry(0.16, 0.22, 0.1), CREAM, 0.08, 0.42, 0.12, 0.15); // banknote
    put(new THREE.BoxGeometry(0.06, 0.06, 0.3), 0xb8924e, 0.1, 0.38, 0.15); // handle
    const geo = mergeGeometries(parts, false); parts.forEach((g) => g.dispose());
    if (geo) {
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.45, metalness: 0.15 }));
      mesh.castShadow = false; mesh.receiveShadow = true; mesh.name = 'ransom-phone-box';
      this.group.add(mesh);
    }
    // receiver: the one animated part, trembles for a second every 20 s
    this.receiver = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.06, 0.3), mats.std({ color: BLACK, roughness: 0.5 }));
    this.receiver.position.set(SIDE_X + 0.15, 1.32, CZ + 0.05); this.receiver.castShadow = false;
    this.group.add(this.receiver);
    this.phoneBox = this.receiver.parent as THREE.Group;
  }

  private isOpen(): boolean { const h = this.game.gfx.timeOfDay; return h >= 16 && h < 22; }

  private spawnCar() {
    if (this.car && !this.car.destroyed) return;
    try {
      const kind = 'muscle' in VEHICLE_SPECS ? 'muscle' : 'sports' in VEHICLE_SPECS ? 'sports' : 'sedan';
      this.car = this.game.spawnVehicle(kind, new THREE.Vector3(ROAD_X - 7.75, 0.9, CZ), 0, 0xd8121f); // kerb bay, clear of the lanes
      this.car.input.handbrake = true; this.car.input.throttle = 0; this.car.input.steer = 0;
    } catch { this.car = null; }
  }

  private spawnPatrols() {
    for (const c of this.patrols) if (!c.destroyed && this.game.player.vehicle !== c) { try { this.game.removeVehicle(c); } catch { /* gone */ } }
    this.patrols.length = 0;
    try {
      const kind = 'police' in VEHICLE_SPECS ? 'police' : 'sedan';
      for (const z of PATROL_Z) {
        const v = this.game.spawnVehicle(kind, new THREE.Vector3(LANE_X, 0.9, z), 0, 0x2456c8);
        v.input.handbrake = true; v.input.throttle = 0; v.input.steer = 0;
        this.patrols.push(v);
      }
    } catch { /* patrols are decoration on failure */ }
  }

  private clearedCount(): number { let n = 0; for (const g of this.gates) if (g.cleared) n++; return n; }

  start() {
    if (this.active || this.disposed) return;
    this.spawnCar();
    this.spawnPatrols();
    this.runGroup.visible = true;
    this.startRing.setVisible(true); this.finishRing.setVisible(true);
    for (const g of this.gates) { g.cleared = false; g.prop.visible = true; g.ring.setVisible(true); g.ring.setColor(0xff4757); }
    if (this.game.player.vehicle !== this.car) this.game.hud.toast('RANSOM READY', this.car ? 'Get in the red car, then back up the road' : 'Get in any car, then back up the road');
    this.active = true;
    this.dist = 0; this.timeLeft = RUN_S; this.checkAcc = 0; this.fwdCd = 0; this.hitCd = 0; this.onFootT = 0;
    this.carRing.setVisible(true);
    this.game.bus.emit('mission', { kind: 'start', id: 'reverse-ransom', text: 'Back 350 m through 4 barricades - forward burns time' });
    this.game.hud.toast('BACK IT UP', 'Reverse only scores. Forward costs 10 s. Smash a barricade fast and heat rises.');
  }

  stop() { if (this.active) this.endRun(false, 'Run stopped'); }

  private endRun(won: boolean, why: string) {
    if (!this.active) return;
    this.active = false;
    this.runGroup.visible = false;
    this.carRing.setVisible(false); this.startRing.setVisible(false); this.finishRing.setVisible(false);
    for (const g of this.gates) { g.prop.visible = false; g.ring.setVisible(false); } // road: only during a run
    for (const c of this.patrols) if (!c.destroyed && this.game.player.vehicle !== c) { try { this.game.removeVehicle(c); } catch { /* gone */ } }
    this.patrols.length = 0;
    if (this.beacons) { for (let i = 0; i < 4; i++) this.beacons.setMatrixAt(i, _m.makeScale(0.001, 0.001, 0.001)); this.beacons.instanceMatrix.needsUpdate = true; }
    this.setHud('');
    if (won) {
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'reverse ransom run' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'reverse-ransom', text: `350 m backwards - +${PAY.gig} dollars` });
      this.game.hud.toast('RANSOM BANKED!', `350 m backwards - +${PAY.gig} dollars`);
      try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: this.game.player.position }); } catch { /* audio optional */ }
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'reverse-ransom', text: `${why} - ${Math.floor(this.dist)}/${GOAL_M} m, ${this.clearedCount()}/4 barricades` });
      this.game.hud.toast('RANSOM LOST', why);
    }
  }

  /** 10 Hz, only in a car: reverse scores, forward burns the clock, fast barricade hits add heat. */
  private reverseCheck() {
    const v = this.game.player.vehicle;
    if (!v || v.destroyed) return;
    if (v.speed < -0.5) this.dist += -v.speed * 0.1;
    if (this.fwdCd > 0) this.fwdCd -= 0.1;
    if (v.speed > 5 && this.fwdCd <= 0) {
      this.fwdCd = 5;
      this.timeLeft -= 10;
      this.game.hud.toast('FORWARD!', 'Forward burns the ransom clock - 10 s gone');
    }
    if (this.hitCd > 0) this.hitCd -= 0.1;
    if (Math.abs(v.speed) > 8 && this.hitCd <= 0) {
      for (const g of this.gates) {
        if (g.cleared) continue;
        const dx = v.position.x - LANE_X, dz = v.position.z - g.z;
        if (dx * dx + dz * dz < 12.25) {
          this.hitCd = 5;
          try { (this.game as any).wanted?.addHeat?.(10); } catch { /* wanted optional */ }
          this.game.hud.toast('BARRICADE SMASH', 'Hit over 8 m/s - +10 heat');
          try { (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/impactMetal_medium_000.ogg', { volume: 0.45, position: v.position }); } catch { /* audio optional */ }
          break;
        }
      }
    }
  }

  update(dt: number) {
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - ROAD_X, dz = cam.z - CZ;
    this.group.visible = dx * dx + dz * dz < NEAR * NEAR;
    if (!this.group.visible) return;
    if (this.receiver) { // ring every 20 s: tremble for a second
      const ph = this.game.time % 20;
      this.receiver.rotation.z = ph < 1 ? Math.sin(this.game.time * 40) * 0.12 : 0;
      this.receiver.position.y = 1.32 + (ph < 1 ? Math.abs(Math.sin(this.game.time * 40)) * 0.015 : 0);
    }
    if (this.active) {
      this.timeLeft -= d;
      if (this.timeLeft <= 0) { this.endRun(false, 'Time ran out'); return; }
      const pv = this.game.player.vehicle;
      if (!pv) {
        this.onFootT += d;
        this.setHud(`BACK ${Math.floor(this.dist)}/${GOAL_M} m - ${this.clearedCount()}/4 barricades - get back in a car - ${Math.ceil(this.timeLeft)}s`);
        if (this.onFootT > 15) { this.endRun(false, 'Out of the car too long'); return; }
      } else {
        this.onFootT = 0;
        // gates fall when the car passes their z; only ever backwards usefully
        for (const g of this.gates) {
          if (!g.cleared && pv.position.z < g.z - 2) {
            g.cleared = true; g.prop.visible = false; g.ring.setColor(0x3cdc5a);
            this.game.hud.toast('BARRICADE DOWN', `${this.clearedCount()} / 4 cleared - keep backing up`);
          }
        }
        this.checkAcc += d;
        if (this.checkAcc >= 0.1) { this.checkAcc = 0; this.reverseCheck(); }
        this.carRing.set(pv.position.x, 0.06, pv.position.z, pv.speed < -0.5 ? 3.2 : 2.6);
        this.carRing.setColor(pv.speed < -0.5 ? 0x3cdc5a : pv.speed > 5 ? 0xff3333 : 0xff4757);
        if (this.beacons) {
          for (let i = 0; i < this.patrols.length && i < 4; i++) {
            const c = this.patrols[i];
            if (!c.destroyed) this.beacons.setMatrixAt(i, _m.makeTranslation(c.position.x, c.position.y + 1.6, c.position.z));
          }
          this.beacons.instanceMatrix.needsUpdate = true;
        }
        this.setHud(`BACK ${Math.floor(this.dist)}/${GOAL_M} m - ${this.clearedCount()}/4 barricades${pv.speed > 5 ? ' - FORWARD BURNS TIME' : pv.speed < -0.5 ? ' - REVERSING' : ''} - ${Math.ceil(this.timeLeft)}s`);
        if (this.dist >= GOAL_M && this.clearedCount() >= 4) { this.endRun(true, ''); return; }
        if (this.dist >= GOAL_M) this.setHud(`BACK ${Math.floor(this.dist)}/${GOAL_M} m - clear the last barricades - ${Math.ceil(this.timeLeft)}s`);
      }
      this.game.frameBlips.push(this.blip);
      return;
    }
    if (this.car && !this.car.destroyed) this.startRing.setColor(this.isOpen() ? 0xff4757 : 0x666666);
    const p = this.game.player.position;
    const nearStart = (p.x - SIDE_X) ** 2 + (p.z - CZ) ** 2 < 100;
    this.setHud(nearStart && this.isOpen() ? `RANSOM - back 350 m, ${PAY.gig} dollars` : nearStart ? 'RANSOM - opens 16:00' : '');
    if (nearStart && !this.game.dead) {
      (this.game as any).interact?.offer({
        id: 'reverse-ransom-start', x: SIDE_X, y: 1, z: CZ, r: 7, priority: 3, vehicleOk: true,
        label: this.isOpen() ? `Reverse Ransom - back 350 m, ${PAY.gig} dollars` : 'Reverse Ransom - opens 16:00-22:00',
        act: () => { if (this.isOpen()) this.start(); else this.game.hud.toast('RANSOM CLOSED', 'Opens 16:00-22:00'); },
      });
    }
    if (this.isOpen() || this.car) this.game.frameBlips.push(this.blip);
  }

  busy(): boolean { return this.active; }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  debug() {
    return { active: this.active, visible: this.group.visible, dist: Math.floor(this.dist), goal: GOAL_M, cleared: this.clearedCount(), gates: this.gates.length, patrols: this.patrols.length, timeLeft: Math.max(0, Math.round(this.timeLeft)), open: this.isOpen(), hasCar: !!this.car && !this.car.destroyed, x: SIDE_X, z: CZ };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) {
      try { this.car.input.throttle = 0; this.car.input.steer = 0; this.car.input.handbrake = true; this.game.removeVehicle(this.car); } catch { /* gone */ }
    }
    this.car = null;
    for (const c of this.patrols) if (!c.destroyed && this.game.player.vehicle !== c) { try { this.game.removeVehicle(c); } catch { /* gone */ } }
    this.patrols.length = 0;
    this.game.gfx.scene.remove(this.group); // PropKit geometry is shared/cached: removing the group is enough
    this.startRing.remove(); this.carRing.remove(); this.finishRing.remove();
    for (const g of this.gates) g.ring.remove();
    this.beacons?.dispose(); this.beacons = null;
    this.sideCones?.dispose(); this.sideCones = null;
    this.hud?.remove();
    delete (this.game as any).reverseRansom;
  }
}

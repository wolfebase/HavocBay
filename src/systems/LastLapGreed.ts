import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { prop } from '../render/PropInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import type { Vehicle } from '../entities/Vehicle';

const CX = 173, CZ = 82;
const IDLE_X = 175, IDLE_Z = 71; // pavement of street z = 82 (11 m off the centre line), not on the road; 12 m west of SpeedTrapSprint
const NEAR = 300;
const OPEN_H = 11, CLOSE_H = 20;
const GATE_R = 15;

// 4-corner road loop: east on z=82, south on x=246, west on z=164, north on x=164.
const CORNERS: { x: number; z: number }[] = [
  { x: CX, z: CZ },
  { x: 246, z: 82 },
  { x: 246, z: 164 },
  { x: 164, z: 164 },
  { x: 164, z: 82 },
];
const _fwd = new THREE.Vector3();
const _m = new THREE.Matrix4();

interface Cop { v: Vehicle; cd: number }
const hourNight = (h: number) => h < 6.5 || h >= 18.5;

export class LastLapGreed implements System {
  static anchor = { x: IDLE_X, z: IDLE_Z, r: 140 };
  private group = new THREE.Group();
  private runGroup = new THREE.Group();
  private hand: THREE.Group | null = null;
  private faceMat = mats.unique({ color: 0xefe4cc, roughness: 0.6, emissive: 0xffe2b0, emissiveIntensity: 0.05 });
  private myGeos: THREE.BufferGeometry[] = [];
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private laps = 0;
  private pot = 0;
  private nextIdx = 1;
  private pinThisLap = false;
  private pinnedT = 0;
  private pinCd = 0;
  private acc = 0;
  private cops: Cop[] = [];
  private rings: InstHandle[] = [];
  private cones: InstBatch | null = null;
  private startRing: InstHandle | null = null;
  private idleRing: InstHandle | null = null;
  private shownNext = -1;
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 10 };

  constructor(private game: Game) {
    (game as any).lastLapGreed = this;
    this.group.name = 'last-lap-greed';
    this.game.gfx.scene.add(this.group);
    this.build();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.end(false, 'Wiped out on the lap'); });
  }

  private ni(g: THREE.BufferGeometry) { return g.index ? g.toNonIndexed() : g; }
  private mergeInto(parent: THREE.Object3D, parts: THREE.BufferGeometry[], mat: THREE.Material) {
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.myGeos.push(geo);
    const m = new THREE.Mesh(geo, mat); m.castShadow = false; m.receiveShadow = true;
    m.matrixAutoUpdate = false; m.updateMatrix();
    parent.add(m);
  }
  private buildStopwatch() {
    // Giant stopwatch at the idle front, facing the x=246 / z=82 streets. Run-only. Brass case 1.5 m, dark-green iron foot 0.9 m.
    const s = new THREE.Group(); s.position.set(IDLE_X, 0, IDLE_Z);
    const brass: THREE.BufferGeometry[] = [], dark: THREE.BufferGeometry[] = [], black: THREE.BufferGeometry[] = [], chalk: THREE.BufferGeometry[] = [];
    const box = (list: THREE.BufferGeometry[], w: number, h: number, d: number, x: number, y: number, z: number) => {
      const g = this.ni(new THREE.BoxGeometry(w, h, d)); g.translate(x, y, z); list.push(g);
    };
    box(dark, 0.7, 0.9, 0.7, 0, 0.45, 0); box(dark, 1.1, 0.12, 1.1, 0, 0.06, 0); box(dark, 0.16, 0.35, 0.16, 0.3, 1.05, 0);
    box(brass, 0.5, 0.18, 0.5, 0.35, 1.28, 0); // crown
    const ring = this.ni(new THREE.TorusGeometry(0.14, 0.035, 8, 16)); ring.translate(0.35, 1.48, 0); brass.push(ring);
    const rim = this.ni(new THREE.CylinderGeometry(0.75, 0.75, 0.22, 24)); rim.rotateZ(Math.PI / 2); brass.push(rim);
    this.mergeInto(s, brass, mats.std({ color: 0xb8924e, roughness: 0.32, metalness: 0.9 }));
    this.mergeInto(s, dark, mats.std({ color: 0x3f5a47, roughness: 0.55, metalness: 0.6 }));
    const faceGeo = this.ni(new THREE.CylinderGeometry(0.68, 0.68, 0.06, 24)); faceGeo.rotateZ(Math.PI / 2); faceGeo.translate(0.12, 1.65, 0);
    this.myGeos.push(faceGeo);
    const face = new THREE.Mesh(faceGeo, this.faceMat); face.castShadow = false; s.add(face);
    for (let i = 0; i < 12; i++) { // black face marks, on the east face
      const a = (i / 12) * Math.PI * 2;
      const g = this.ni(new THREE.BoxGeometry(0.03, i % 3 === 0 ? 0.14 : 0.08, 0.04)); g.translate(0.16, 1.65 + Math.cos(a) * 0.55, Math.sin(a) * 0.55); black.push(g);
    }
    this.mergeInto(s, black, mats.std({ color: 0x1a1c1e, roughness: 0.6 }));
    const hand = new THREE.Group(); hand.position.set(0.18, 1.65, 0); s.add(hand); this.hand = hand;
    const hg = this.ni(new THREE.BoxGeometry(0.03, 0.52, 0.05)); hg.translate(0, 0.26, 0); this.myGeos.push(hg);
    const hm = new THREE.Mesh(hg, mats.std({ color: 0xc23b2e, roughness: 0.5 })); hm.castShadow = false; hand.add(hm);
    box(chalk, 0.04, 0.07, 0.3, 0.32, 0.55, -0.45); box(chalk, 0.04, 0.07, 0.24, 0.32, 0.75, -0.45); box(chalk, 0.04, 0.07, 0.2, 0.32, 0.95, -0.45);
    const slate: THREE.BufferGeometry[] = []; box(slate, 0.08, 1.0, 0.6, 0.32, 0.5, -0.8); box(slate, 0.2, 0.06, 0.7, 0.32, 0.03, -0.8);
    this.mergeInto(s, slate, mats.std({ color: 0x3f4a4a, roughness: 0.8 }));
    this.mergeInto(s, chalk, mats.basic({ color: 0xefe4cc }));
    this.runGroup.add(s);
  }
  private build() {
    // All dressing below is run-only: hidden until start(), hidden again on end().
    this.runGroup.name = 'last-lap-run'; this.runGroup.visible = false; this.group.add(this.runGroup);
    // Rest front: one LAP sign on the pavement; the stopwatch joins the run-only set.
    props.add(this.group, 'sign', { x: IDLE_X, z: IDLE_Z, rotY: 0, text: 'LAP', color: 0xffd23f });
    this.buildStopwatch();
    props.add(this.runGroup, 'gantrywide', { x: CX, z: CZ, rotY: Math.PI / 2, text: 'LAST LAP', color: 0xffd23f });
    props.add(this.runGroup, 'neon', { x: CX, y: 4.2, z: 71, text: 'LAP', color: 0xffd23f });
    props.add(this.runGroup, 'lamp', { x: IDLE_X, z: IDLE_Z });
    props.add(this.runGroup, 'floodlight', { x: 153, z: 71, rotY: Math.PI });
    props.add(this.runGroup, 'barrier', { x: 258, z: 71, rotY: 0.08 });
    props.add(this.runGroup, 'barrier', { x: 258, z: 123, rotY: -Math.PI / 2 + 0.06 });
    props.add(this.runGroup, 'barrier', { x: 205, z: 175, rotY: 0.05 });
    props.add(this.runGroup, 'barrier', { x: 153, z: 123, rotY: Math.PI / 2 - 0.07 });
    props.add(this.runGroup, 'crates', { x: 258, z: 93, rotY: 0.3 });
    props.add(this.runGroup, 'barrels', { x: 153, z: 153, rotY: -0.15 });
    props.add(this.runGroup, 'tyres', { x: 205, z: 71, rotY: 0.2 });
    for (const c of CORNERS) {
      this.rings.push(inst.add('ring', { x: c.x, y: 0.06, z: c.z, scale: 3, color: 0x888888, owner: this.group, visible: false }));
    }
    this.startRing = inst.add('ring', { x: CX, y: 0.08, z: CZ, scale: 4.5, color: 0xffd23f, owner: this.group, visible: false });
    this.idleRing = inst.add('ring', { x: IDLE_X, y: 0.06, z: IDLE_Z, scale: 2.5, color: 0xffd23f, owner: this.group });
    // Cones line the circuit legs (kerbs and corners), so they only stand
    // while a run is on; idle, the streets stay clear.
    this.cones = inst.batch(prop('coneUnit'), 24, { owner: this.group, base: new THREE.Matrix4().makeScale(0.35, 0.7, 0.35), color: 0xff6a1a });
    this.cones.visible = false;
    let i = 0;
    const put = (x: number, z: number) => {
      if (i >= 24) return;
      _m.makeTranslation(x, 0, z);
      this.cones!.setMatrixAt(i++, _m);
    };
    for (let k = 0; k < 6; k++) put(192 + k * 11, 91); // east leg, south kerb
    for (let k = 0; k < 6; k++) put(255, 92 + k * 14); // south leg, east kerb
    for (let k = 0; k < 6; k++) put(236 - k * 11, 173); // west leg, south kerb
    for (let k = 0; k < 6; k++) put(155, 154 - k * 14); // north leg, west kerb
    this.cones.setColorAt(0, new THREE.Color(0xff6a1a));
  }

  busy(): boolean { return this.active; }

  start() {
    if (this.active || this.disposed) return;
    if (!this.game.player.vehicle && typeof this.game.spawnVehicle === 'function') {
      try {
        const v = this.game.spawnVehicle('sports', new THREE.Vector3(CX, 0.9, CZ), Math.PI / 2, 0xffd23f);
        v.input.handbrake = true;
        this.game.hud.toast('LAST LAP', 'A loan racer waits at the gate - get in and go');
      } catch { /* drive whatever you have */ }
    }
    this.active = true;
    this.runGroup.visible = true;
    if (this.cones) this.cones.visible = true;
    this.idleRing?.setVisible(false); this.startRing?.setVisible(true);
    for (const r of this.rings) r.setVisible(true);
    this.laps = 0; this.pot = 0; this.nextIdx = 1;
    this.pinThisLap = false; this.pinnedT = 0; this.pinCd = 0; this.acc = 0; this.shownNext = -1;
    this.clearCops();
    this.game.bus.emit('mission', { kind: 'start', id: 'last-lap-greed', text: 'Lap the circuit - bail before a cop pins you' });
    this.game.hud.toast('LAST LAP GREED', 'Every lap pays more and adds heat - bail rich at the gate');
    this.sound();
  }

  stop() { this.end(false, 'Called off'); }

  private lapPay(lap: number): number {
    const base = Math.round(PAY.job * (1 + (lap - 1) * 0.25));
    return this.pinThisLap ? Math.round(base * 0.6) : base;
  }

  private onCorner() {
    this.nextIdx++;
    if (this.nextIdx < CORNERS.length) return;
    this.laps++;
    this.nextIdx = 1;
    this.pot += this.lapPay(this.laps);
    try { this.game.wanted?.addHeat(10 + this.laps * 5); } catch { /* heat optional */ }
    this.game.hud.toast(`LAP ${this.laps} BANKED IN THE POT`, `+${this.lapPay(this.laps)} dollars - pot ${this.pot} - heat rising`);
    if (this.laps >= 1 && this.cops.length < 1) this.spawnCop();
    else if (this.laps >= 2 && this.cops.length < 2) this.spawnCop();
    this.sound();
  }

  private spawnCop() {
    if (typeof this.game.spawnVehicle !== 'function') return;
    const pv = this.game.player.vehicle;
    const p = pv ? pv.position : this.game.player.position;
    let bx = p.x, bz = p.z, yaw = 0;
    if (pv) { pv.forward(_fwd); bx = pv.position.x - _fwd.x * 24; bz = pv.position.z - _fwd.z * 24; yaw = pv.yaw; }
    try {
      const v = this.game.spawnVehicle('police', new THREE.Vector3(bx, 0.9, bz), yaw, 0x1a2a4a);
      v.driver = 'ai'; v.siren = true; v.input.handbrake = false;
      this.cops.push({ v, cd: 0 });
      this.game.hud.toast('POLICE ON THE LAP', `${this.cops.length} cop car${this.cops.length > 1 ? 's' : ''} hunting - bail before a pin`);
    } catch { /* cops are a bonus */ }
  }

  private steerCop(c: Cop, dt: number) {
    const v = c.v;
    if (!v || v.destroyed) return;
    if (this.pinnedT > 0) { v.input.throttle = 0; v.input.steer = 0; v.input.handbrake = true; return; }
    const pv = this.game.player.vehicle;
    const target = pv ? pv.position : this.game.player.position;
    const dx = target.x - v.position.x, dz = target.z - v.position.z;
    const dist = Math.hypot(dx, dz);
    const fwd = v.forward(_fwd);
    const ang = Math.atan2(fwd.x * dz - fwd.z * dx, fwd.x * dx + fwd.z * dz);
    const vmax = dist > 60 ? 26 : dist > 22 ? 22 : 15;
    let throttle = Math.abs(ang) > 2.2 && dist < 30 ? -0.7 : 1;
    v.input.steer = THREE.MathUtils.clamp((throttle < 0 ? -1 : 1) * ang * 2.2, -1, 1);
    if (v.speed > vmax && throttle > 0) throttle = -0.3;
    if (dist < 8) throttle = v.speed > 3 ? -0.5 : 0;
    v.input.throttle = throttle;
    v.input.handbrake = false;
  }

  private pinCheck() {
    if (this.pinnedT > 0 || this.pinCd > 0 || !this.game.player.vehicle) return;
    const pv = this.game.player.vehicle;
    for (const c of this.cops) {
      if (c.v.destroyed) continue;
      const dx = c.v.position.x - pv.position.x, dz = c.v.position.z - pv.position.z;
      if (dx * dx + dz * dz < 5.5 * 5.5) { this.pin(); return; }
    }
  }

  private pin() {
    this.pinnedT = 10; this.pinCd = 12; this.pinThisLap = true;
    this.nextIdx = 1; // back to the start leg: the pin costs the corner progress
    try { this.game.wanted?.addHeat(20); } catch { /* heat optional */ }
    this.game.hud.toast('PINNED!', '-10 s, +20 heat, corner progress lost - bail while you still can');
    this.sound();
  }

  private cornerCheck() {
    if (this.pinnedT > 0) return;
    const pv = this.game.player.vehicle;
    const p = pv ? pv.position : this.game.player.position;
    const c = CORNERS[this.nextIdx];
    const dx = p.x - c.x, dz = p.z - c.z;
    if (dx * dx + dz * dz < GATE_R * GATE_R) {
      this.onCorner();
      this.pinThisLap = false;
    }
    if (this.shownNext !== this.nextIdx) {
      this.shownNext = this.nextIdx;
      for (let i = 0; i < this.rings.length; i++) this.rings[i].setColor(i === this.nextIdx ? 0x3cdc5a : 0x888888);
      const n = CORNERS[this.nextIdx];
      this.blip.x = n.x; this.blip.z = n.z;
    }
  }

  private bail() {
    if (!this.active) return;
    const pot = this.pot;
    if (pot > 0) this.game.bus.emit('cash', { amount: pot, reason: 'last lap bail' });
    this.game.bus.emit('mission', { kind: 'pass', id: 'last-lap-greed' });
    this.game.hud.toast('BAILED RICH', pot > 0 ? `+${pot} dollars banked before the heat` : 'No laps banked - the pot was empty');
    this.end(false, '', true);
  }

  private end(_ok: boolean, why: string, bailed = false) {
    if (!this.active) return;
    this.active = false;
    if (!bailed) {
      if (this.pot > 0) this.game.hud.toast('POT LOST', `${this.pot} dollars gone - bail before a pin next time`);
      this.game.bus.emit('mission', { kind: 'fail', id: 'last-lap-greed' });
      if (why) this.game.hud.toast('LAST LAP LOST', why);
    }
    this.runGroup.visible = false;
    if (this.cones) this.cones.visible = false;
    this.idleRing?.setVisible(true); this.startRing?.setVisible(false);
    for (const r of this.rings) r.setVisible(false);
    this.clearCops();
    this.setHud('');
  }

  private clearCops() {
    for (const c of this.cops) {
      if (!c.v.destroyed && this.game.player.vehicle !== c.v) {
        try { c.v.input.throttle = 0; c.v.input.steer = 0; c.v.input.handbrake = true; this.game.removeVehicle(c.v); } catch { /* gone */ }
      }
    }
    this.cops.length = 0;
  }

  private sound() {
    try { (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.45, position: new THREE.Vector3(CX, 1, CZ) }); } catch { /* optional */ }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    if (this.disposed) return;
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const far = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 > NEAR * NEAR;
    this.group.visible = !far || this.active;
    if (far && !this.active) { this.setHud(''); return; }
    if (this.hand && (cam.x - IDLE_X) ** 2 + (cam.z - IDLE_Z) ** 2 < 120 * 120) {
      this.hand.rotation.x = -(Math.floor(this.game.time) % 60) * (Math.PI * 2 / 60);
      this.faceMat.emissiveIntensity = hourNight(this.game.gfx.timeOfDay) ? 0.55 : 0.05;
    }
    const p = this.game.player.position;
    const hour = this.game.gfx.timeOfDay;
    const open = hour >= OPEN_H && hour < CLOSE_H;
    const atGate = (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 144;
    if (!this.active) {
      const atIdle = (p.x - IDLE_X) ** 2 + (p.z - IDLE_Z) ** 2 < 36;
      if (open && this.game.player.vehicle && !this.game.dead && atIdle) {
        (this.game as any).interact?.offer({
          id: 'last-lap-start', x: IDLE_X, y: 1, z: IDLE_Z, r: 6, priority: 4, vehicleOk: true,
          label: `Start Last Lap Greed - first lap ${PAY.job} dollars, +25% each lap`,
          act: () => this.start(),
        });
      }
      this.setHud(open && atIdle ? 'LAST LAP GREED - lap the 4 corners, bail rich' : '');
      return;
    }
    this.pinnedT = Math.max(0, this.pinnedT - d);
    this.pinCd = Math.max(0, this.pinCd - d);
    const next = CORNERS[this.nextIdx];
    this.blip.x = next.x; this.blip.z = next.z;
    this.game.frameBlips.push(this.blip);
    this.acc += d;
    if (this.acc >= 1) { this.acc = 0; this.cornerCheck(); this.pinCheck(); }
    for (let i = this.cops.length - 1; i >= 0; i--) {
      const c = this.cops[i];
      if (c.v.destroyed) { this.cops.splice(i, 1); continue; }
      this.steerCop(c, d);
    }
    if (atGate && this.laps > 0 && !this.game.dead) {
      (this.game as any).interact?.offer({
        id: 'last-lap-bail', x: CX, y: 1, z: CZ, r: 12, priority: 5, vehicleOk: true,
        label: `Bail out - bank the pot (${this.pot} dollars)`,
        act: () => this.bail(),
      });
    }
    if (this.game.dead) { this.end(false, 'Wiped out on the lap'); return; }
    this.setHud(this.pinnedT > 0
      ? `PINNED ${Math.ceil(this.pinnedT)}s - pot ${this.pot} dollars`
      : `LAST LAP ${this.laps} lap${this.laps === 1 ? '' : 's'} - pot ${this.pot} dollars - next corner ${next.x},${next.z} - bail at the gate`);
  }

  debug() {
    return {
      active: this.active,
      visible: this.group.visible,
      laps: this.laps,
      pot: this.pot,
      cops: this.cops.length,
      nextIdx: this.nextIdx,
      open: this.game.gfx.timeOfDay >= OPEN_H && this.game.gfx.timeOfDay < CLOSE_H,
    };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.clearCops();
    for (const r of this.rings) r.remove();
    this.rings.length = 0;
    this.startRing?.remove();
    this.idleRing?.remove();
    this.cones?.dispose();
    this.hud?.remove();
    for (const g of this.myGeos) g.dispose();
    this.faceMat.dispose();
    this.game.gfx.scene.remove(this.group);
    delete (this.game as any).lastLapGreed;
  }
}

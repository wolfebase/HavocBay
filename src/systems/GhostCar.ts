/**
 * S1916 - Ghost Car: paint yourself out of the street.
 * The fun is a fading camouflage: road-grey spray makes the car melt into the
 * street at low speed, but accelerating or turning hard burns the paint off.
 * Creep north in the west lane past three patrol cars in plain sight instead
 * of outrunning them. Stay faded through all three gates for PAY.gig.
 * Anchor (205,-287) is the block centre; the dressed spot is the sidewalk
 * 11 m west of the road at x=246, z=-287. Hours 18:00-23:00.
 */
import { steerLane } from '../ai/steerTo';
import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { prop } from '../render/PropInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';

const CX = 246;          // road centre (3 * 82), runs north-south
const SIDE_X = CX - 11;  // 235: sidewalk 11 m off the road centre
const CZ = -287;         // dressed spot
const LANE_X = CX - 6.4; // west driving lane
const PATROL_X = CX + 6.4; // east driving lane
const GATE_Z = [-304, -287, -270];
const RUN_S = 150;
const NEAR = 300;
const _m = new THREE.Matrix4();

interface Patrol { v: Vehicle; dir: 1 | -1; phase: number }

export class GhostCar implements System {
  static anchor = { x: 205, z: -287, r: 140 };
  private group = new THREE.Group();
  private startRing!: InstHandle;
  private gateRings: InstHandle[] = [];
  private gateBeams: InstHandle[] = [];
  private carRing!: InstHandle;
  private cones: ReturnType<typeof inst.batch> | null = null;
  private shell: THREE.Mesh;
  private shellMat: THREE.MeshBasicMaterial;
  private blip: Blip = { x: SIDE_X, z: CZ, color: '#9fb4c8', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private ghost: Vehicle | null = null;
  private patrols: Patrol[] = [];
  private paint = 0;
  private passed = 0;
  private timeLeft = 0;
  private fadeAcc = 0;
  private prevZ = 0;
  private spotCd = 0;
  private onFootT = 0;
  private raining = false;
  private lastPaintShown = -1;

  constructor(private game: Game) {
    (game as any).ghostCar = this;
    this.group.name = 'ghost-car';
    this.game.gfx.scene.add(this.group);
    this.shellMat = mats.uniqueBasic({ color: 0x6b7076, transparent: true, opacity: 0, depthWrite: false });
    this.shell = new THREE.Mesh(new THREE.BoxGeometry(2.1, 1.5, 4.6), this.shellMat);
    this.shell.castShadow = false; this.shell.visible = false;
    this.group.add(this.shell);
    this.build();
    this.startRing = inst.add('ring', { x: SIDE_X, y: 0.06, z: CZ, scale: 3, color: 0x9fb4c8, owner: this.group });
    this.carRing = inst.add('ring', { x: CX - 7.75, y: 0.06, z: -315, scale: 2.6, color: 0x9fb4c8, owner: this.group, visible: false });
    for (const gz of GATE_Z) {
      this.gateRings.push(inst.add('ring', { x: LANE_X, y: 0.06, z: gz, scale: 3.2, color: 0xffc833, owner: this.group }));
      this.gateBeams.push(inst.add('beam', { x: LANE_X, y: 0, z: gz, sx: 0.8, sy: 12, sz: 0.8, color: 0xffc833, owner: this.group, visible: false }));
    }
    // one cone batch on the sidewalk only - never across a lane
    this.cones = inst.batch(prop('coneUnit'), 8, { owner: this.group, base: new THREE.Matrix4().makeScale(0.35, 0.7, 0.35), color: 0xf0621c });
    for (let i = 0; i < 8; i++) {
      _m.makeTranslation(SIDE_X - 1.2 + (i % 2) * 2.4, 0, CZ - 14 + i * 4);
      this.cones.setMatrixAt(i, _m);
    }
    this.cones.instanceMatrix.needsUpdate = true;
    this.spawnGhost();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#c8d6e6;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.endRun(false, 'You went down - paint gone'); });
    try {
      const phone = (this.game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'ghost-car', name: 'GHOST CAR', glyph: 'G', bg: '#3a454f',
        rows: () => [
          { t: 'Ghost Car', s: this.active ? `Gate ${this.passed}/3 - paint ${Math.round(this.paint * 100)}% - ${Math.ceil(this.timeLeft)}s` : this.isOpen() ? `Creep faded past 3 patrols - ${PAY.gig} dollars` : 'Closed - opens 18:00', c: '#9fb4c8' },
          { t: 'Start a ghost run', s: this.active ? 'Run live' : `3 gates, finish pays ${PAY.gig} dollars`, act: () => this.start() },
        ],
      });
    } catch { /* phone optional */ }
  }

  private build() {
    props.add(this.group, 'gantrywide', { x: CX, z: CZ, text: 'GHOST CAR', color: 0x9fb4c8 });
    props.add(this.group, 'neon', { x: SIDE_X, y: 4.2, z: CZ, rotY: -Math.PI / 2, text: 'GHOST', color: 0x9fb4c8 });
    props.add(this.group, 'stall', { x: SIDE_X, z: CZ + 9, rotY: Math.PI / 2, text: 'GHOST PAINT', color: 0x6b7076 });
    props.add(this.group, 'crates', { x: SIDE_X - 2.5, z: CZ + 5, rotY: 0.3 });
    props.add(this.group, 'barrels', { x: SIDE_X + 2.5, z: CZ - 9, rotY: -0.2 });
    props.add(this.group, 'lamp', { x: SIDE_X, z: CZ - 13 });
  }

  private isOpen(): boolean { const h = this.game.gfx.timeOfDay; return h >= 18 && h < 23; }

  private rainingNow(): boolean {
    try {
      const w = (this.game as any).weather;
      if (!w) return false;
      return w.raining === true || w.name === 'rain' || w.name === 'storm' || (typeof w.cur?.rain === 'number' && w.cur.rain > 0.3);
    } catch { return false; }
  }

  private spawnGhost() {
    if (this.ghost && !this.ghost.destroyed) return;
    try {
      const kind = 'sedan' in VEHICLE_SPECS ? 'sedan' : 'van';
      this.ghost = this.game.spawnVehicle(kind, new THREE.Vector3(CX - 7.75, 0.9, -315), 0, 0x8a9098); // kerb bay, clear of the lanes
      this.ghost.input.handbrake = true; this.ghost.input.throttle = 0; this.ghost.input.steer = 0;
    } catch { this.ghost = null; }
  }

  start() {
    if (this.active || this.disposed) return;
    this.spawnGhost();
    if (!this.ghost) { this.game.hud.toast('NO GHOST CAR', 'Get in any car and creep north'); return; }
    if (this.game.player.vehicle !== this.ghost) {
      this.game.hud.toast('GHOST CAR READY', 'Get in the grey car, then creep north faded');
    }
    for (const p of this.patrols) this.removePatrol(p);
    this.patrols.length = 0;
    try {
      for (let i = 0; i < 3; i++) {
        const v = this.game.spawnVehicle('police' in VEHICLE_SPECS ? 'police' : 'sedan', new THREE.Vector3(PATROL_X, 0.9, -322 + i * 45), 0, 0x2244aa);
        v.driver = 'ai'; v.input.handbrake = false;
        this.patrols.push({ v, dir: i % 2 ? -1 : 1, phase: i * 1.7 });
      }
    } catch { /* patrols are optional dressing */ }
    this.active = true; this.paint = 0; this.passed = 0; this.timeLeft = RUN_S;
    this.fadeAcc = 0; this.spotCd = 0; this.onFootT = 0; this.lastPaintShown = -1;
    const pv = this.game.player.vehicle;
    this.prevZ = pv ? pv.position.z : -315;
    for (let i = 0; i < this.gateRings.length; i++) {
      this.gateRings[i].setColor(0xffc833); this.gateBeams[i].setVisible(false);
    }
    this.carRing.setVisible(true);
    this.game.bus.emit('mission', { kind: 'start', id: 'ghost-car', text: 'Creep faded past 3 patrols' });
    this.game.hud.toast('GHOST RUN', 'Slow + straight builds paint. Fast burns it off.');
  }

  private removePatrol(p: Patrol) {
    try { if (!p.v.destroyed && this.game.player.vehicle !== p.v) { p.v.input.throttle = 0; p.v.input.steer = 0; p.v.input.handbrake = true; this.game.removeVehicle(p.v); } } catch { /* gone */ }
  }

  stop() { if (this.active) this.endRun(false, 'Run stopped'); }

  private endRun(won: boolean, why: string) {
    if (!this.active) return;
    this.active = false;
    for (const p of this.patrols) this.removePatrol(p);
    this.patrols.length = 0;
    this.carRing.setVisible(false);
    this.shell.visible = false;
    this.setHud('');
    if (won) {
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'ghost car run' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'ghost-car', text: `3 patrols faded - +${PAY.gig} dollars` });
      this.game.hud.toast('GHOST BANKED!', `3 patrols faded - +${PAY.gig} dollars`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'ghost-car', text: `${why} - ${this.passed}/3 gates` });
      this.game.hud.toast('GHOST EXPOSED', why);
    }
  }

  busy(): boolean { return this.active; }

  private fadeCheck() {
    const v = this.game.player.vehicle;
    if (!v || v.destroyed) return;
    const speed = Math.abs(v.speed);
    const steer = Math.abs(v.input.steer);
    const wasFaded = this.paint >= 0.65;
    if (speed <= 4.5 && steer <= 0.55) {
      this.paint += this.raining ? 0.06 : 0.045;
    } else if (speed > 8) {
      this.paint -= 0.18;
      if (wasFaded && this.paint < 0.65) {
        this.timeLeft -= 10;
        this.game.hud.toast('PAINT BURNED OFF', 'Over 8 m/s - 10 s lost');
      }
    } else if (steer > 0.7 && speed > 3) {
      this.paint -= 0.09;
    } else {
      this.paint -= 0.03;
    }
    this.paint = Math.max(0, Math.min(1, this.paint));
    if (wasFaded && this.paint < 0.65 && speed <= 8) this.paint = Math.min(this.paint, 0.64);
    // patrol sight, 10 Hz only
    if (this.spotCd > 0) this.spotCd -= 0.1;
    if (this.paint < 0.65 && this.spotCd <= 0) {
      for (const p of this.patrols) {
        if (p.v.destroyed) continue;
        const dx = v.position.x - p.v.position.x, dz = v.position.z - p.v.position.z;
        if (dx * dx + dz * dz < 20 * 20) {
          this.spotCd = 4; this.paint = 0;
          try { (this.game as any).wanted?.addHeat?.(15); } catch { /* wanted optional */ }
          this.game.hud.toast('PATROL SPOTTED YOU', '+15 heat - get faded again');
          break;
        }
      }
    }
  }

  update(dt: number) {
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - 205, dz = cam.z - CZ;
    this.group.visible = dx * dx + dz * dz < NEAR * NEAR;
    if (!this.group.visible) return;
    this.raining = this.rainingNow();
    if (this.active) {
      this.timeLeft -= d;
      const pv = this.game.player.vehicle;
      if (!pv) { this.onFootT += d; if (this.onFootT > 15) { this.endRun(false, 'Out of the car too long'); return; } }
      else this.onFootT = 0;
      if (this.timeLeft <= 0) { this.endRun(false, 'Time ran out'); return; }
      // patrols crawl the east lane
      for (const p of this.patrols) {
        if (p.v.destroyed) continue;
        const z = p.v.position.z;
        if (z > -252) p.dir = -1; else if (z < -322) p.dir = 1;
        const kmh = Math.abs(p.v.speed) * 3.6;
        p.v.input.steer = steerLane(p.v, 'x', PATROL_X);
        p.v.input.throttle = kmh < 12 ? p.dir : kmh > 17 ? -p.dir * 0.4 : 0;
      }
      // gates: crossing north while faded counts
      if (pv && !pv.destroyed && Math.abs(pv.position.x - LANE_X) < 9) {
        for (let i = 0; i < GATE_Z.length; i++) {
          if (i === this.passed && this.prevZ < GATE_Z[i] && pv.position.z >= GATE_Z[i]) {
            if (this.paint >= 0.65) {
              this.passed = i + 1;
              this.gateRings[i].setColor(0x3cdc5a); this.gateBeams[i].setVisible(true);
              this.game.hud.toast(`GATE ${this.passed}/3 FADED`, this.passed === 3 ? 'Banking the gig...' : 'Stay faded - next patrol ahead');
              if (this.passed >= 3) { this.endRun(true, ''); return; }
            } else {
              this.paint = 0;
              try { (this.game as any).wanted?.addHeat?.(15); } catch { /* wanted optional */ }
              this.game.hud.toast('UNFADED AT THE GATE', '+15 heat - build paint first');
            }
          }
        }
        this.prevZ = pv.position.z;
      }
      // fade check 10 Hz, only in a car
      if (pv) {
        this.fadeAcc += d;
        if (this.fadeAcc >= 0.1) { this.fadeAcc = 0; this.fadeCheck(); }
      }
      if (pv) {
        this.carRing.set(pv.position.x, 0.06, pv.position.z, 2.6);
        this.carRing.setColor(this.paint >= 0.65 ? 0x3cdc5a : this.paint > 0.25 ? 0xffc833 : 0xff5555);
        this.shell.visible = this.paint > 0.02;
        this.shell.position.copy(pv.position); this.shell.position.y += 0.55;
        this.shell.quaternion.copy(pv.mesh.quaternion);
        this.shellMat.opacity = this.paint * 0.38;
      } else this.shell.visible = false;
      const paintPct = Math.round(this.paint * 100);
      if (paintPct !== this.lastPaintShown) this.lastPaintShown = paintPct;
      if (!pv) this.setHud(`GHOST CAR - get in the grey car, ${Math.max(0, Math.ceil(15 - this.onFootT))}s`);
      else this.setHud(`GHOST ${this.passed}/3 - PAINT ${paintPct}% - ${Math.ceil(this.timeLeft)}s${this.paint < 0.65 ? ' - creep slowly to fade (65%)' : ' - faded, through the gate'}${this.raining ? ' - wet street' : ''}`);
    } else {
      this.shell.visible = false;
      if (this.ghost && !this.ghost.destroyed) {
        this.startRing.setColor(this.isOpen() ? 0x9fb4c8 : 0x666666);
      }
      const p = this.game.player.position;
      const nearStart = (p.x - SIDE_X) ** 2 + (p.z - CZ) ** 2 < 100;
      this.setHud(nearStart && this.isOpen() ? `GHOST CAR - ${PAY.gig} dollars for 3 faded gates` : nearStart ? 'GHOST CAR - opens 18:00' : '');
      if (nearStart && !this.game.dead) {
        (this.game as any).interact?.offer({
          id: 'ghost-car-start', x: SIDE_X, y: 1, z: CZ, r: 7, priority: 3, vehicleOk: true,
          label: this.isOpen() ? `Ghost Car - 3 faded gates, ${PAY.gig} dollars` : 'Ghost Car - opens 18:00',
          act: () => { if (this.isOpen()) this.start(); else this.game.hud.toast('GHOST CAR CLOSED', 'Opens 18:00-23:00'); },
        });
      }
      if (this.isOpen() || this.ghost) this.game.frameBlips.push(this.blip);
    }
    if (this.active) { // the map leads to the grey car, then to the next gate
      const on = !!this.game.player.vehicle, g = this.ghost;
      this.blip.x = on || !g ? LANE_X : g.position.x; this.blip.z = on || !g ? GATE_Z[Math.min(2, this.passed)] : g.position.z;
      this.game.frameBlips.push(this.blip);
    } else { this.blip.x = SIDE_X; this.blip.z = CZ; }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  debug() {
    return { active: this.active, visible: this.group.visible, paint: Math.round(this.paint * 100) / 100, passed: this.passed, gates: GATE_Z.length, patrols: this.patrols.length, open: this.isOpen(), raining: this.raining, x: SIDE_X, z: CZ };
  }

  dispose() {
    this.disposed = true;
    if (this.active) { this.active = false; }
    for (const p of this.patrols) this.removePatrol(p);
    this.patrols.length = 0;
    if (this.ghost && !this.ghost.destroyed && this.game.player.vehicle !== this.ghost) {
      try { this.ghost.input.throttle = 0; this.ghost.input.steer = 0; this.ghost.input.handbrake = true; this.game.removeVehicle(this.ghost); } catch { /* gone */ }
    }
    this.ghost = null;
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh && m.geometry && m !== this.shell) m.geometry.dispose(); });
    this.shell.geometry.dispose(); this.shellMat.dispose();
    this.startRing.remove(); this.carRing.remove();
    for (const r of this.gateRings) r.remove();
    for (const b of this.gateBeams) b.remove();
    this.hud?.remove();
    delete (this.game as any).ghostCar;
  }
}

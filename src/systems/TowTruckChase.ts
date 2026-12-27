/**
 * S1091 - Tow Truck Chase: steal the flatbed, ditch the hook.
 * Steal the parked depot flatbed at (104, -259) and run 4 blipped wreck
 * checkpoints in order: 4 minutes overall, 45 s per leg. Speed over
 * 12 m/s on entry pays double, wanted pays +25%, finishing pays PAY.big.
 * A pursuing tow driver re-hooks you within 3 m (costs 10 s); a second
 * pursuer joins after 60 s. The rival learns: the same corner taken clean
 * three times on the same line is cut by him next time (inner lane, faster
 * through the arc, goal re-planned to the exit lane); a new line on that
 * corner wipes his memory of it. Hours 08:00-20:00. Flatbeds use the
 * 'truck-flat' kind from TowFleet, falling back to 'truck' (R10).
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';
import { PAY } from './Bank';

const CX = 102, CZ = -267;
const FLATBED = { x: 104.2, z: -259, yaw: Math.PI / 2 };
const NEAR = 320;
const RUN_S = 240;
const LEG_S = 60;
const HOOK_R = 3;
const HOOK_COST = 6;
const FAST_MS = 12;
const HAUL_R = 11;
const ALIGN = 0.15;
const HOOK_DROP = 10;
const PITCH = 82;             // road spacing: intersections sit on multiples of this
const CORNER_R = 20;          // entry radius: a corner take is sampled inside this
const CORNER_EXIT = 24;       // a take is finalised once the player leaves this
const LEARN_N = 3;            // clean takes on one line before the rival cuts it
const MEM_N = 24;             // fixed corner-memory table (no allocation in update)
const CUT_PLYR = 55;          // rival starts the cut when the player is this close
const CUT_RIVAL = 75;          // ... and the rival himself is this close to the corner
const _fwd = new THREE.Vector3(); // scratch: player forward, reused every frame

interface CornerMem { ix: number; iz: number; inDir: number; outDir: number; band: number; count: number; learned: boolean }
const POOL: { x: number; z: number }[] = [
  { x: 82, z: -246 }, { x: 82, z: -369 }, { x: -41, z: -287 }, { x: 164, z: -287 },
  { x: 0, z: -164 }, { x: 246, z: -287 }, { x: -164, z: -328 }, { x: 123, z: -287 },
  { x: 41, z: -328 }, { x: -82, z: -246 }, { x: 205, z: -369 }, { x: -205, z: -287 },
  { x: 82, z: -205 }, { x: -41, z: -164 }, { x: 164, z: -205 }, { x: 41, z: -369 },
];

function wreckGeo(): THREE.BufferGeometry | null {
  const parts: THREE.BufferGeometry[] = [];
  const add = (w: number, h: number, d: number, x: number, y: number, z: number) => {
    const g = new THREE.BoxGeometry(w, h, d).toNonIndexed(); g.translate(x, y, z); parts.push(g);
  };
  add(1.9, 0.7, 4.4, 0, 0.55, 0);
  add(1.7, 0.55, 2.2, 0, 1.15, -0.3);
  add(1.95, 0.35, 4.5, 0, 0.15, 0);
  add(1.9, 0.25, 1.1, 0, 0.95, 1.6);
  return mergeGeometries(parts, false);
}

export class TowTruckChase implements System {
  static anchor = { x: CX, z: CZ, r: 90 };
  private group = new THREE.Group();
  private runGroup = new THREE.Group(); // barrels and cones: visible only during a run
  private ring!: InstHandle;
  private hookDot!: InstHandle;
  private rig = new THREE.Group();
  private pivot = new THREE.Group();
  private hookMat = mats.unique({ color: 0xff9c2a, roughness: 0.4, metalness: 0.6, emissive: 0xff7700, emissiveIntensity: 0.8 });
  private swingPhase = 0;
  private swingSide = 0;
  private swingFwd = 0;
  private haulCd = 0;
  private hookFlash = 0;
  private wrecks: THREE.Mesh[] = [];
  private flatbed: Vehicle | null = null;
  private pursuers: { v: Vehicle; driver: any; hookCd: number; holdT: number; cutT: number; cutIx: number; cutIz: number; cutOut: number; cutGoal: THREE.Vector3; lastCutIx: number; lastCutIz: number; lastCutIn: number; lastCutOut: number }[] = [];
  private mem: CornerMem[] = [];
  private memCursor = 0;
  private pcActive = false; private pcIx = 0; private pcIz = 0; private pcIn = 0; private pcBand = 0; private pcT = 0;
  private active = false;
  private idx = 0;
  private targets: { x: number; z: number }[] = [];
  private timeLeft = 0;
  private legLeft = 0;
  private elapsed = 0;
  private secondSpawned = false;
  private footT = 0;
  private goalAcc = 0;
  private respawnAcc = 0;
  private disposed = false;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ffb13a', size: 9 };
  private chases = 0;
  private best = 0;

  constructor(private game: Game) {
    (game as any).towTruckChase = this;
    this.group.name = 'tow-truck-chase';
    this.runGroup.name = 'tow-truck-chase-run';
    this.runGroup.visible = false;
    this.group.add(this.runGroup);
    this.game.gfx.scene.add(this.group);
    for (let i = 0; i < MEM_N; i++) this.mem.push({ ix: 0, iz: 0, inDir: 0, outDir: 0, band: 0, count: 0, learned: false });
    const geo = wreckGeo();
    if (geo) {
      for (let i = 0; i < 4; i++) {
        const m = new THREE.Mesh(geo, mats.std({ color: 0x7a7f86, roughness: 0.8, metalness: 0.3 }));
        m.castShadow = false; m.receiveShadow = true; m.visible = false; m.name = `tow-wreck-${i}`;
        this.group.add(m); this.wrecks.push(m);
      }
    }
    this.ring = inst.add('ring', { x: CX, y: 0.05, z: CZ, scale: 3, color: 0xffb13a, owner: this.group, visible: false });
    props.add(this.group, 'crates', { x: 111, z: -267, rotY: 0.2, color: 0xffc93a });
    props.add(this.runGroup, 'barrels', { x: 110.5, z: -272, rotY: -0.3, color: 0xffc93a });
    props.add(this.group, 'lamp', { x: 110.5, z: -261, color: 0xffc93a });
    props.add(this.runGroup, 'cones', { x: 109, z: -276, rotY: Math.PI / 2, color: 0xffb13a });
    this.buildHook();
    this.hookDot = inst.add('orb', { x: FLATBED.x, y: 0.25, z: FLATBED.z, scale: 0.35, color: 0xffb13a, owner: this.group });
    this.hookDot.setVisible(false);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.finish(false, 'You went down'); });
    this.spawnFlatbed();
    try {
      this.game.feature('TowFleet'); // depot fleet exists; our flatbed is the stealable spare
    } catch { /* TowFleet optional - own flatbed still spawns */ }
  }

  private buildHook() {
    this.rig.name = 'tow-hook-rig'; this.rig.visible = false;
    const boom = new THREE.Mesh(new THREE.BoxGeometry(0.28, 0.28, 2.6).toNonIndexed(), mats.std({ color: 0x3a3f46, roughness: 0.5, metalness: 0.7 }));
    boom.position.set(0, 2.3, -1.2); boom.castShadow = false; this.rig.add(boom);
    const winch = new THREE.Mesh(new THREE.CylinderGeometry(0.35, 0.35, 0.7, 10).toNonIndexed(), mats.std({ color: 0xffc93a, roughness: 0.5, metalness: 0.4 }));
    winch.rotation.z = Math.PI / 2; winch.position.set(0, 2.3, -0.1); this.rig.add(winch);
    this.pivot.position.set(0, 2.3, -2.4);
    const cableParts: THREE.BufferGeometry[] = [];
    const c = new THREE.BoxGeometry(0.08, 2.0, 0.08).toNonIndexed(); c.translate(0, -1.0, 0); cableParts.push(c);
    const geo = mergeGeometries(cableParts, false);
    if (geo) { const cable = new THREE.Mesh(geo, mats.std({ color: 0x222222, roughness: 0.6, metalness: 0.8 })); cable.castShadow = false; this.pivot.add(cable); }
    const hookParts: THREE.BufferGeometry[] = [];
    const add = (w: number, h: number, d: number, x: number, y: number, z: number) => { const g = new THREE.BoxGeometry(w, h, d).toNonIndexed(); g.translate(x, y, z); hookParts.push(g); };
    add(0.14, 0.55, 0.14, 0, -2.25, 0);
    add(0.55, 0.13, 0.13, 0.2, -2.55, 0);
    add(0.13, 0.4, 0.13, 0.45, -2.38, 0);
    const hgeo = mergeGeometries(hookParts, false);
    if (hgeo) { const hook = new THREE.Mesh(hgeo, this.hookMat); hook.castShadow = false; this.pivot.add(hook); }
    this.rig.add(this.pivot); this.group.add(this.rig);
  }

  private aligned(): boolean { return Math.abs(this.swingSide) < ALIGN && Math.abs(this.swingFwd) < ALIGN; }

  private stepHook(dt: number) {
    if (this.hookFlash > 0) this.hookFlash -= dt;
    this.hookMat.emissiveIntensity = this.hookFlash > 0 ? 2.2 : this.aligned() && this.active ? 1.6 : 0.7 + Math.sin(this.game.time * 3) * 0.2;
    if (!this.flatbed || this.flatbed.destroyed) { this.rig.visible = false; this.hookDot?.setVisible(false); return; }
    const fv = this.flatbed;
    const driving = this.game.player.vehicle === fv;
    const speed = driving ? Math.abs(fv.speed) : 0;
    const steer = driving ? (fv.input?.steer ?? 0) : 0;
    this.swingPhase += dt * (1.7 + speed * 0.11);
    const amp = 0.16 + Math.min(0.34, speed * 0.022) + Math.abs(steer) * 0.22;
    this.swingSide = Math.sin(this.swingPhase) * amp;
    this.swingFwd = Math.sin(this.swingPhase * 0.63 + 1.1) * amp * 0.45 - steer * Math.min(0.18, speed * 0.008);
    this.pivot.rotation.z = this.swingSide; this.pivot.rotation.x = this.swingFwd;
    this.rig.visible = true;
    this.rig.position.copy(fv.position); this.rig.position.y = Math.max(0, fv.position.y - 0.9);
    this.rig.rotation.y = fv.yaw;
    if (this.active) {
      const lx = 2 * Math.sin(this.swingSide), lz = -2.4 - 2 * Math.sin(this.swingFwd);
      const cy = Math.cos(fv.yaw), sy = Math.sin(fv.yaw);
      this.hookDot.set(fv.position.x + lx * cy + lz * sy, 0.25, fv.position.z - lx * sy + lz * cy, this.aligned() ? 0.55 : 0.35);
      this.hookDot.setColor(this.aligned() ? 0x3cdc5a : 0xffb13a);
      this.hookDot.setVisible(true);
    } else this.hookDot?.setVisible(false);
  }

  private tryHaul() {
    if (!this.active || this.haulCd > 0) return;
    const t = this.targets[this.idx]; if (!t) return;
    const v = this.game.player.vehicle; if (!v) return;
    const d = Math.hypot(v.position.x - t.x, v.position.z - t.z);
    if (d > HAUL_R) return;
    this.haulCd = 2; this.hookFlash = 0.6;
    if (this.aligned()) {
      const fast = Math.abs(v.speed) > FAST_MS;
      const wanted = this.game.wanted?.level > 0;
      let pay = PAY.job * (fast ? 2 : 1);
      if (wanted) pay = Math.round(pay * 1.25);
      this.game.bus.emit('cash', { amount: pay, reason: 'tow haul' });
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5 });
      const w = this.wrecks[this.idx]; if (w) w.visible = false;
      this.game.hud.toast(`WRECK ${this.idx + 1}/4 HAULED`, `+${pay} dollars - hook aligned${fast ? ' - speed bonus' : ''}${wanted ? ' - wanted +25%' : ''}`);
      this.idx++;
      if (this.idx >= this.targets.length) { this.finish(true, ''); return; }
      this.legLeft = LEG_S;
    } else {
      this.timeLeft -= HOOK_DROP; this.legLeft -= HOOK_DROP; this.swingPhase += 1.4;
      this.game.hud.toast('DROPPED LOAD', `Hook swung wide - ${HOOK_DROP}s lost`);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_002.ogg', { volume: 0.5 });
    }
  }

  private static dirOf(fx: number, fz: number): number { return Math.abs(fx) >= Math.abs(fz) ? (fx >= 0 ? 0 : 1) : (fz >= 0 ? 2 : 3); }
  // right-hand offset from the road centre: lane 2.2 reads ~1, lane 6.4 reads 2
  private static bandOf(dir: number, x: number, z: number, ix: number, iz: number): number {
    const r = dir === 0 ? z - iz : dir === 1 ? iz - z : dir === 2 ? ix - x : x - ix;
    return r < 1 ? 0 : r < 4.5 ? 1 : 2;
  }
  private recordCorner(ix: number, iz: number, inDir: number, outDir: number, band: number) {
    for (let i = 0; i < MEM_N; i++) {
      const m = this.mem[i];
      if (m.count === 0 || m.ix !== ix || m.iz !== iz || m.inDir !== inDir || m.outDir !== outDir) continue;
      if (m.band !== band) { // a new line wipes what he knew about this corner
        const was = m.learned;
        m.band = band; m.count = 1; m.learned = false;
        if (was) this.game.hud.toast('NEW LINE - RIVAL UNLEARNED', 'He forgot this corner - take it again');
      } else {
        m.count++;
        if (m.count === LEARN_N) { m.learned = true; this.game.hud.toast('RIVAL LEARNED THIS CORNER', 'Same line, third time - he will cut it next time'); }
      }
      return;
    }
    const m = this.mem[this.memCursor]; this.memCursor = (this.memCursor + 1) % MEM_N;
    m.ix = ix; m.iz = iz; m.inDir = inDir; m.outDir = outDir; m.band = band; m.count = 1; m.learned = false;
  }
  // Corner-only memory check: sample the entry line, finalise on exit. No allocations.
  private trackCorner(dt: number, v: Vehicle) {
    v.forward(_fwd);
    const ix = Math.round(v.position.x / PITCH) * PITCH, iz = Math.round(v.position.z / PITCH) * PITCH;
    const d = Math.hypot(v.position.x - ix, v.position.z - iz);
    if (!this.pcActive) {
      if (d < CORNER_R && Math.abs(v.speed) > 5) {
        const dir = TowTruckChase.dirOf(_fwd.x, _fwd.z);
        this.pcActive = true; this.pcIx = ix; this.pcIz = iz; this.pcIn = dir;
        this.pcBand = TowTruckChase.bandOf(dir, v.position.x, v.position.z, ix, iz); this.pcT = 0;
      }
      return;
    }
    this.pcT += dt;
    if (this.pcT > 5 || d > CORNER_EXIT) {
      const done = this.pcActive && this.pcT <= 5 && d > CORNER_EXIT;
      this.pcActive = false;
      if (done) {
        const out = TowTruckChase.dirOf(_fwd.x, _fwd.z);
        // clean turn: changed axis, still moving. Straight, U-turn and crawls teach nothing.
        if ((this.pcIn < 2) !== (out < 2) && Math.abs(v.speed) > 6) this.recordCorner(this.pcIx, this.pcIz, this.pcIn, out, this.pcBand);
      }
    }
  }
  private cutGoalFor(ix: number, iz: number, outDir: number, out: THREE.Vector3) {
    // exit lane, 32 m past the junction on the right-hand side
    if (outDir === 0) out.set(ix + 32, 0, iz + 2.2);
    else if (outDir === 1) out.set(ix - 32, 0, iz - 2.2);
    else if (outDir === 2) out.set(ix - 2.2, 0, iz + 32);
    else out.set(ix + 2.2, 0, iz - 32);
  }

  busy() { return this.active; }

  private hoursOpen(): boolean { const h = this.game.gfx.timeOfDay; return h >= 8 && h < 20; }

  private pickKind(): string {
    if ('truck-flat' in VEHICLE_SPECS) return 'truck-flat';
    if ('truck' in VEHICLE_SPECS) return 'truck';
    return 'van' in VEHICLE_SPECS ? 'van' : 'sedan';
  }

  private spawnFlatbed() {
    if (this.flatbed && !this.flatbed.destroyed && this.game.vehicles.includes(this.flatbed)) return;
    try {
      const v = this.game.spawnVehicle(this.pickKind(), new THREE.Vector3(FLATBED.x, 0.9, FLATBED.z), FLATBED.yaw, 0xffc93a);
      v.input.handbrake = true; this.flatbed = v;
    } catch { this.flatbed = null; }
  }

  private spawnPursuer() {
    if (this.pursuers.length >= 2 || !this.game.player.vehicle) return;
    const pv = this.game.player.vehicle;
    const back = pv.forward().multiplyScalar(-26);
    const pos = new THREE.Vector3(pv.position.x + back.x, 0.9, pv.position.z + back.z);
    try {
      const v = this.game.spawnVehicle(this.pickKind(), pos, pv.yaw, 0x2f9e5a);
      let driver: any = null;
      try {
        driver = this.game.traffic.adopt(v, 0.7);
        driver.civilian = false; driver.obeySignals = false; driver.hold = false; driver.cruise = 26;
      } catch { driver = null; }
      this.pursuers.push({ v, driver, hookCd: 0, holdT: 0, cutT: 0, cutIx: 0, cutIz: 0, cutOut: 0, cutGoal: new THREE.Vector3(), lastCutIx: 999999, lastCutIz: 0, lastCutIn: -1, lastCutOut: -1 });
    } catch { /* no pursuer this time */ }
  }

  private start() {
    if (this.active || !this.hoursOpen() || this.game.dead) return;
    if (!this.flatbed || this.flatbed.destroyed || this.game.player.vehicle !== this.flatbed) {
      this.game.hud.toast('STEAL THE FLATBED', 'Get in the yellow flatbed first');
      return;
    }
    const pool = POOL.slice(); this.targets = [];
    let px = FLATBED.x, pz = FLATBED.z;
    while (this.targets.length < 4 && pool.length) {
      const i = Math.floor(Math.random() * pool.length);
      const c = pool.splice(i, 1)[0];
      if (this.targets.length && Math.hypot(c.x - px, c.z - pz) < 55) continue;
      this.targets.push(c); px = c.x; pz = c.z;
    }
    if (this.targets.length < 4) { this.game.hud.toast('NO WRECKS', 'No wreck checkpoints available'); return; }
    this.active = true; this.idx = 0; this.timeLeft = RUN_S; this.legLeft = LEG_S;
    this.elapsed = 0; this.secondSpawned = false; this.footT = 0;
    for (let i = 0; i < this.wrecks.length; i++) {
      const w = this.wrecks[i]; if (!w) continue;
      if (this.targets[i]) { w.position.set(this.targets[i].x, 0, this.targets[i].z); w.rotation.y = Math.random() * Math.PI; w.visible = true; }
      else w.visible = false;
    }
    this.spawnPursuer();
    this.game.wanted?.addHeat(100);
    this.game.bus.emit('mission', { kind: 'start', id: 'tow-truck-chase', text: 'Steal the flatbed - hit 4 wreck checkpoints' });
    this.game.bus.emit('toast', { big: 'FLATBED STOLEN', small: '4 wrecks - 240s - a tow driver is chasing you' });
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5 });
  }

  private endChase() {
    this.active = false; this.pcActive = false; this.setHud('');
    this.ring.setVisible(false); this.runGroup.visible = false;
    for (const w of this.wrecks) w.visible = false;
    for (const p of this.pursuers) {
      if (p.driver) { try { p.driver.goal = null; p.driver.hold = true; } catch { /* gone */ } }
      if (!p.v.destroyed && this.game.player.vehicle !== p.v) { try { this.game.removeVehicle(p.v); } catch { /* gone */ } }
    }
    this.pursuers.length = 0;
  }

  private finish(ok: boolean, why: string) {
    const wasActive = this.active;
    this.endChase();
    if (!wasActive) return;
    this.game.bus.emit('mission', { kind: ok ? 'pass' : 'fail', id: 'tow-truck-chase' });
    if (ok) {
      this.chases++; this.best = Math.max(this.best, this.chases);
      this.game.bus.emit('cash', { amount: PAY.big, reason: 'tow truck chase' });
      this.game.hud.toast('CHASE CLEARED', `Banked ${PAY.big} dollars - the hook never held`);
    } else this.game.hud.toast('CHASE FAILED', why);
  }

  private updatePursuers(dt: number) {
    const pv = this.game.player.vehicle;
    if (!pv) return;
    this.goalAcc += dt;
    for (let i = this.pursuers.length - 1; i >= 0; i--) {
      const p = this.pursuers[i];
      if (!p.v || p.v.destroyed || !this.game.vehicles.includes(p.v)) { this.pursuers.splice(i, 1); continue; }
      if (p.hookCd > 0) p.hookCd -= dt;
      if (p.holdT > 0) { p.holdT -= dt; if (p.driver && p.holdT <= 0) p.driver.hold = false; }
      if (p.cutT > 0) {
        p.cutT -= dt;
        const along = p.cutOut === 0 ? p.v.position.x - p.cutIx : p.cutOut === 1 ? p.cutIx - p.v.position.x : p.cutOut === 2 ? p.v.position.z - p.cutIz : p.cutIz - p.v.position.z;
        if (p.cutT <= 0 || along > 26) { // past the cut: back to chasing the flatbed
          p.cutT = 0; if (p.driver) { try { p.driver.cruise = 26; p.driver.aggression = 0.7; } catch { /* gone */ } }
        }
      } else if (p.driver) {
        if (Math.hypot(pv.position.x - p.lastCutIx, pv.position.z - p.lastCutIz) > 75) p.lastCutIn = -1; // fresh approach next time round
        // a learned corner the player is near: cut it - inner lane, faster arc, re-decide toward the exit
        for (let mi = 0; mi < MEM_N; mi++) {
          const m = this.mem[mi];
          if (!m.learned) continue;
          if (m.ix === p.lastCutIx && m.iz === p.lastCutIz && m.inDir === p.lastCutIn && m.outDir === p.lastCutOut) continue;
          if (Math.hypot(pv.position.x - m.ix, pv.position.z - m.iz) > CUT_PLYR) continue;
          if (Math.hypot(p.v.position.x - m.ix, p.v.position.z - m.iz) > CUT_RIVAL) continue;
          p.lastCutIx = m.ix; p.lastCutIz = m.iz; p.lastCutIn = m.inDir; p.lastCutOut = m.outDir;
          p.cutIx = m.ix; p.cutIz = m.iz; p.cutOut = m.outDir; p.cutT = 6;
          this.cutGoalFor(m.ix, m.iz, m.outDir, p.cutGoal);
          try {
            p.driver.goal = p.cutGoal; p.driver.replan(); p.driver.setLane(2.2); p.driver.cruise = 32; p.driver.aggression = 0.95;
          } catch { /* gone */ }
          if (i === this.pursuers.length - 1) this.game.hud.toast('HE IS CUTTING THE CORNER', 'He learned your line - vary it or pay the re-hook');
          break;
        }
      }
      if (p.driver && this.goalAcc >= 0.2 && p.cutT <= 0) {
        try { p.driver.goal = pv.position; } catch { /* gone */ }
      }
      if (pv && p.hookCd <= 0 && Math.hypot(p.v.position.x - pv.position.x, p.v.position.z - pv.position.z) < HOOK_R) {
        p.hookCd = 8; p.holdT = 2;
        if (p.driver) p.driver.hold = true;
        this.timeLeft -= HOOK_COST; this.legLeft -= HOOK_COST;
        this.game.hud.toast('RE-HOOKED', `The hook caught - ${HOOK_COST}s lost`);
        (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_002.ogg', { volume: 0.5 });
      }
    }
    if (this.goalAcc >= 0.2) this.goalAcc = 0;
  }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const nearCam = Math.hypot(cam.x - CX, cam.z - CZ) < NEAR;
    this.group.visible = nearCam || this.active;
    this.runGroup.visible = this.active;
    if (!nearCam && !this.active) { this.setHud(''); return; }
    const p = this.game.player.position;
    const inCar = !!this.game.player.vehicle;

    if (!this.active) {
      this.respawnAcc += dt;
      if (this.respawnAcc >= 1) { this.respawnAcc = 0; this.spawnFlatbed(); }
      if (!this.hoursOpen()) {
        this.stepHook(dt);
        if (Math.hypot(p.x - CX, p.z - CZ) < 40) this.setHud('TOW TRUCK CHASE - 08:00-20:00');
        else this.setHud('');
        return;
      }
      if (this.flatbed && !this.flatbed.destroyed && Math.hypot(p.x - FLATBED.x, p.z - FLATBED.z) < 10 && !this.game.dead) {
        const inter = (this.game as any).interact;
        if (inter) inter.offer({
          id: 'tow-steal-flatbed', x: FLATBED.x, y: 1, z: FLATBED.z, r: 10, priority: 5, vehicleOk: true,
          label: `Steal the flatbed - tow chase - 4 wrecks - bank ${PAY.big} dollars`,
          act: () => this.start(),
        });
        this.setHud(this.game.player.vehicle === this.flatbed ? 'Flatbed stolen - starting the chase' : 'TOW TRUCK CHASE - get in the yellow flatbed');
      } else this.setHud(Math.hypot(p.x - CX, p.z - CZ) < 40 ? `TOW TRUCK CHASE - bank ${PAY.big} dollars - chases: ${this.chases}` : '');
      this.stepHook(dt);
      return;
    }

    this.elapsed += dt; this.timeLeft -= dt; this.legLeft -= dt;
    if (this.haulCd > 0) this.haulCd -= dt;
    this.stepHook(dt);
    if (!this.secondSpawned && this.elapsed >= 60) { this.secondSpawned = true; this.spawnPursuer(); }
    if (!inCar) {
      this.footT += dt;
      if (this.footT > 6) { this.finish(false, 'You abandoned the flatbed'); return; }
      this.setHud(`TOW CHASE ${this.idx + 1}/4 - GET BACK IN THE FLATBED - ${Math.ceil(this.timeLeft)}s`);
      this.updatePursuers(dt);
      return;
    }
    this.footT = 0;
    if (this.timeLeft <= 0) { this.finish(false, 'Out of time - the depot won'); return; }
    if (this.legLeft <= 0) { this.finish(false, 'Too slow - 60 seconds for each wreck'); return; }
    const t = this.targets[this.idx];
    if (!t) { this.finish(true, ''); return; }
    this.blip.x = t.x; this.blip.z = t.z;
    this.game.frameBlips.push(this.blip);
    this.ring.set(t.x, 0.05, t.z, 3 + Math.sin(this.game.time * 4) * 0.4);
    this.ring.setVisible(true);
    const veh = this.game.player.vehicle!;
    this.trackCorner(dt, veh);
    const vp = veh.position;
    const d = Math.hypot(vp.x - t.x, vp.z - t.z);
    const ok = this.aligned();
    if (d <= HAUL_R && this.haulCd <= 0 && !this.game.dead) {
      const inter = (this.game as any).interact;
      if (inter) inter.offer({
        id: 'tow-haul-wreck', x: t.x, y: 1, z: t.z, r: HAUL_R, priority: 6, vehicleOk: true,
        label: ok ? `HAUL WRECK - hook aligned - +${PAY.job} dollars` : 'HAUL WRECK - wait for the hook to swing back',
        act: () => this.tryHaul(),
      });
    }
    this.setHud(`TOW CHASE ${this.idx + 1}/4 - ${Math.ceil(this.timeLeft)}s - leg ${Math.ceil(this.legLeft)}s - ${Math.round(d)}m - HOOK ${ok ? 'ALIGNED' : 'SWINGING'}${this.game.wanted?.level > 0 ? ' - wanted +25%' : ''}${this.pursuers.length ? ` - ${this.pursuers.length} pursuer${this.pursuers.length > 1 ? 's' : ''}` : ''}`);
    this.updatePursuers(dt);
  }

  debug() {
    return {
      active: this.active, visible: this.group.visible,
      idx: this.idx, targets: this.targets.length,
      timeLeft: Math.max(0, Math.ceil(this.timeLeft)),
      pursuers: this.pursuers.length, flatbed: !!this.flatbed && !this.flatbed.destroyed,
      learned: this.mem.filter((m) => m.learned).length, corner: this.pcActive ? `${this.pcIx},${this.pcIz}` : '',
      chases: this.chases,
    };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    for (const p of this.pursuers) {
      if (!p.v.destroyed && this.game.player.vehicle !== p.v) { try { this.game.removeVehicle(p.v); } catch { /* gone */ } }
    }
    this.pursuers.length = 0;
    if (this.flatbed && !this.flatbed.destroyed && this.game.player.vehicle !== this.flatbed) {
      try { this.game.removeVehicle(this.flatbed); } catch { /* gone */ }
    }
    this.flatbed = null;
    this.ring?.remove(); this.hookDot?.remove();
    this.hookMat.dispose();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).towTruckChase;
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }
}

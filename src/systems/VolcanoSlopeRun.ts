/**
 * S1324 - Volcano Slope Run: drive the ridge, dodge the lava.
 * The Fortuna Volcano (src/world/Volcano.ts, at -430,1990) has no lava/flow
 * query API - verified: its debug() only reports eruption/vents - so this
 * feature falls back to its own local lava channel at (1150, -720) and only
 * consults game.feature('Volcano')?.debug()?.eruption as an extra flow cue.
 * Ground is sampled from game.city.heightAt with a flat fallback.
 * 08:00-18:00, in your own car: a 4-minute descent over 4 slope gates in
 * order. Hold to brake on the ash at each gate (1.5 s, PAY.petty, double if
 * the gate is cleared in under 40 s). Lava flows every 25 s: clearing a gate
 * mid-flow costs 10 s. A rival driver descends the same slope; being
 * overtaken costs 10 s. Finish at the bottom for PAY.big.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import { VEHICLE_SPECS } from '../entities/Vehicle';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';

const CX = 1150, CZ = -720, NEAR = 320;
const RUN_S = 240, HOLD_S = 1.5, GATE_R = 8, FINISH_R = 9;
const FLOW_EVERY = 25, FLOW_LEN = 6, PENALTY_S = 10, FAST_GATE_S = 40;
const OPEN_H = 8, CLOSE_H = 18;

const START = { x: 1150, z: -720 };
const GATES: { x: number; z: number }[] = [
  { x: 1128, z: -695 }, { x: 1172, z: -668 }, { x: 1132, z: -641 }, { x: 1170, z: -614 },
];
const FINISH = { x: 1150, z: -592 };

const tint = (g: THREE.BufferGeometry, hex: number) => {
  const c = new THREE.Color(hex);
  const n = g.attributes.position.count;
  const a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
};
const box = (x: number, y: number, z: number, w: number, h: number, d: number, hex: number, ry = 0) => {
  const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
  if (ry) g.rotateY(ry);
  g.translate(x, y, z);
  return tint(g, hex);
};

export class VolcanoSlopeRun implements System {
  static anchor = { x: CX, z: CZ, r: 160 };
  private group = new THREE.Group();
  private blip: Blip = { x: START.x, z: START.z, color: '#ff7a1a', size: 10 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private gate = 0;
  private gateStart = 0;
  private timeLeft = 0;
  private rival: Vehicle | null = null;
  private parked: Vehicle | null = null;
  private rivalGate = 0;
  private rivalFinished = false;
  private overtakenFor = -1;
  private flowing = false;
  private flowAcc = 0;
  private flowLeft = 0;
  private hz = 0;
  private ring: InstHandle;
  private gateBeam: InstHandle;
  private finishRing: InstHandle;
  private lavaMat = mats.uniqueBasic({ color: 0xff5500 });
  private lavaMesh: THREE.Mesh | null = null;
  private baseY = 2;
  private best = 0;

  constructor(private game: Game) {
    (game as any).volcanoSlopeRun = this;
    try { const y = game.city.heightAt(CX, CZ); if (Number.isFinite(y)) this.baseY = y; } catch { /* flat fallback */ }
    try { this.best = Math.max(0, Number(JSON.parse(localStorage.getItem('havocbay-volcano-slope') ?? '{}').best) || 0); } catch { /* first run */ }
    this.group.name = 'volcano-slope-run';
    game.gfx.scene.add(this.group);
    this.build();
    this.ring = inst.add('ring', { x: START.x, y: this.baseY + 0.1, z: START.z, scale: 4, color: 0xffd23f, owner: this.group });
    this.gateBeam = inst.add('beam', { x: GATES[0].x, y: this.baseY, z: GATES[0].z, sx: 3, sy: 14, sz: 3, color: 0xff7a1a, owner: this.group });
    this.gateBeam.setVisible(false);
    this.finishRing = inst.add('ring', { x: FINISH.x, y: this.baseY + 0.1, z: FINISH.z, scale: 5, color: 0x3cdc5a, owner: this.group });
    this.finishRing.setVisible(false);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.end(false, 'Wiped out on the slope'); });
  }

  private ground(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* flat */ }
    return this.baseY;
  }
  private hoursOpen(): boolean { const h = this.game.gfx.timeOfDay; return h >= OPEN_H && h < CLOSE_H; }

  private build() {
    const parts: THREE.BufferGeometry[] = [];
    // Ash track: slabs between start, gates and finish, plus rock dressing.
    const path = [START, ...GATES, FINISH];
    for (let i = 0; i < path.length - 1; i++) {
      const a = path[i], b = path[i + 1];
      const mx = (a.x + b.x) / 2, mz = (a.z + b.z) / 2;
      const len = Math.hypot(b.x - a.x, b.z - a.z);
      const ry = Math.atan2(b.x - a.x, b.z - a.z);
      const y = (this.ground(a.x, a.z) + this.ground(b.x, b.z)) / 2;
      parts.push(box(mx, y + 0.05, mz, 11, 0.14, len + 3, 0x6b5a4c, ry));
      parts.push(box(mx - Math.cos(ry) * 6.4, y + 0.3, mz + Math.sin(ry) * 6.4, 1, 0.6, len + 3, 0x4a3a33, ry));
      parts.push(box(mx + Math.cos(ry) * 6.4, y + 0.3, mz - Math.sin(ry) * 6.4, 1, 0.6, len + 3, 0x4a3a33, ry));
    }
    // Obsidian rocks and ash cones along the ridge.
    const rngSeed = 1324; let seed = rngSeed;
    const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
    for (let i = 0; i < 16; i++) {
      const t = i / 15;
      const x = START.x + (FINISH.x - START.x) * t + (rnd() - 0.5) * 26;
      const z = START.z + (FINISH.z - START.z) * t + (rnd() - 0.5) * 12;
      const y = this.ground(x, z);
      const g = new THREE.OctahedronGeometry(0.8 + rnd() * 1.1, 0).toNonIndexed();
      g.rotateY(rnd() * 3); g.translate(x, y + 0.6, z);
      parts.push(tint(g, 0x1c1424));
    }
    for (const p of GATES) {
      const y = this.ground(p.x, p.z);
      parts.push(box(p.x - 5, y + 2.6, p.z, 0.5, 5.2, 0.5, 0xff7a1a));
      parts.push(box(p.x + 5, y + 2.6, p.z, 0.5, 5.2, 0.5, 0xff7a1a));
      parts.push(box(p.x, y + 5.4, p.z, 11, 0.6, 0.6, 0xff7a1a));
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((p) => p.dispose());
    if (geo) {
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.95 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    // One local lava mesh: a channel on the east side of the ridge.
    const lavaParts: THREE.BufferGeometry[] = [];
    for (let i = 0; i < 5; i++) {
      const z = CZ - 4 + i * 33;
      const g = new THREE.CircleGeometry(4.2, 12).toNonIndexed();
      g.rotateX(-Math.PI / 2);
      g.translate(CX + 24, this.ground(CX + 24, z) + 0.35, z);
      lavaParts.push(g);
    }
    const lgeo = mergeGeometries(lavaParts, false);
    lavaParts.forEach((p) => p.dispose());
    if (lgeo) {
      this.lavaMesh = new THREE.Mesh(lgeo, this.lavaMat);
      this.lavaMesh.name = 'volcano-slope-lava';
      this.lavaMesh.castShadow = false;
      this.group.add(this.lavaMesh);
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private spawnSlopeCars() {
    const kind = 'sports' in VEHICLE_SPECS ? 'sports' : 'sedan';
    try {
      this.rival = this.game.spawnVehicle(kind, new THREE.Vector3(START.x - 6, this.ground(START.x - 6, START.z) + 0.9, START.z - 2), 0, 0x2fa84f);
      this.rival.driver = 'ai';
    } catch { this.rival = null; }
    try {
      this.parked = this.game.spawnVehicle('sedan' in VEHICLE_SPECS ? 'sedan' : kind, new THREE.Vector3(START.x + 7, this.ground(START.x + 7, START.z) + 0.9, START.z + 2), Math.PI / 2, 0xd8121f);
      this.parked.input.handbrake = true;
    } catch { this.parked = null; }
  }

  private clearCars() {
    for (const v of [this.rival, this.parked]) {
      if (v && !v.destroyed && this.game.player.vehicle !== v) {
        try { v.input.throttle = 0; v.input.steer = 0; v.input.handbrake = true; this.game.removeVehicle(v); } catch { /* gone */ }
      }
    }
    this.rival = null; this.parked = null;
  }

  private start() {
    if (this.active || this.disposed || this.game.dead) return;
    if (!this.hoursOpen()) { this.game.hud.toast('SLOPE RUN CLOSED', `Open ${OPEN_H}:00-${CLOSE_H}:00`); return; }
    if (!this.game.player.vehicle) { this.game.hud.toast('NEED A CAR', 'Drive to the start ring to run the slope'); return; }
    this.active = true; this.gate = 0; this.timeLeft = RUN_S; this.gateStart = this.game.time;
    this.rivalGate = 0; this.rivalFinished = false; this.overtakenFor = -1;
    this.flowing = false; this.flowAcc = 0; this.flowLeft = 0; this.hz = 0;
    this.spawnSlopeCars();
    this.gateBeam.setVisible(true);
    this.game.bus.emit('mission', { kind: 'start', id: 'volcano-slope-run', text: 'Volcano Slope Run - 4 gates down the ridge' });
    this.game.hud.toast('SLOPE RUN', `4 gates - ${RUN_S / 60} minutes - finish ${PAY.big} dollars`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
  }

  private penalty(what: string) {
    this.timeLeft -= PENALTY_S;
    this.game.hud.toast(what, `-${PENALTY_S}s - ${Math.max(0, Math.ceil(this.timeLeft))}s left`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/impactMetal_medium_001.ogg', { volume: 0.4 }); } catch { /* optional */ }
  }

  private clearGate() {
    const g = GATES[this.gate];
    const dt = this.game.time - this.gateStart;
    const fast = dt < FAST_GATE_S;
    const pay = PAY.petty * (fast ? 2 : 1);
    this.game.bus.emit('cash', { amount: pay, reason: 'slope gate brake' });
    if (this.flowing) this.penalty(`GATE ${this.gate + 1} MID-FLOW`);
    this.game.hud.toast(`GATE ${this.gate + 1} BRAKED`, `+${pay} dollars${fast ? ' - under 40s, double' : ''}`);
    this.gate++;
    this.gateStart = this.game.time;
    if (this.gate >= GATES.length) { this.finishRing.setVisible(true); this.gateBeam.setVisible(false); }
    else this.gateBeam.set(GATES[this.gate].x, this.ground(GATES[this.gate].x, GATES[this.gate].z), GATES[this.gate].z, 3);
  }

  private end(ok: boolean, why: string) {
    if (!this.active) return;
    this.active = false;
    this.gateBeam.setVisible(false); this.finishRing.setVisible(false);
    this.clearCars();
    this.setHud('');
    this.game.bus.emit('mission', { kind: ok ? 'pass' : 'fail', id: 'volcano-slope-run' });
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.big, reason: 'volcano slope run complete' });
      if (this.best === 0 || this.timeLeft > this.best) { this.best = Math.ceil(this.timeLeft); try { localStorage.setItem('havocbay-volcano-slope', JSON.stringify({ best: this.best })); } catch { /* private */ } }
      this.game.hud.toast('RIDGE CLEARED', `Beat the lava and the rival - ${PAY.big} dollars`);
    } else this.game.hud.toast('SLOPE RUN FAILED', why);
  }

  private driveRival(dt: number) {
    const r = this.rival;
    if (!r || r.destroyed) return;
    const target = this.rivalFinished ? null : (this.rivalGate < GATES.length ? GATES[this.rivalGate] : FINISH);
    if (!target) { r.input.throttle = 0; r.input.steer = 0; r.input.handbrake = true; return; }
    const dx = target.x - r.position.x, dz = target.z - r.position.z;
    const dist = Math.hypot(dx, dz);
    if (dist < 8) {
      if (this.rivalGate < GATES.length) this.rivalGate++;
      else { this.rivalFinished = true; r.input.throttle = 0; r.input.steer = 0; r.input.handbrake = true; this.end(false, 'The rival took the ridge first'); }
      return;
    }
    const want = Math.atan2(dx, dz);
    const ang = Math.atan2(Math.sin(want - r.yaw), Math.cos(want - r.yaw));
    r.input.steer = THREE.MathUtils.clamp(-ang * 2.2, -1, 1);
    r.input.throttle = Math.abs(ang) > 1.9 && dist < 25 ? -0.6 : (Math.abs(ang) > 0.6 && Math.abs(r.speed) > 16 ? 0.1 : 0.5);
    r.input.handbrake = false;
    void dt;
  }

  private flowTick() {
    // 1 Hz: lava cycle plus any real eruption reported by the Volcano feature.
    let eruption = false;
    try { eruption = this.game.feature<{ debug?: () => { eruption?: boolean } }>('Volcano')?.debug?.().eruption === true; } catch { /* feature absent */ }
    if (this.flowing) {
      this.flowLeft--;
      if (this.flowLeft <= 0) { this.flowing = false; this.flowAcc = 0; }
    } else {
      this.flowAcc++;
      if (eruption || this.flowAcc >= FLOW_EVERY) { this.flowing = true; this.flowLeft = FLOW_LEN; this.flowAcc = 0; this.game.hud.toast('LAVA FLOW', 'The channel is running - gates are hot'); }
    }
  }

  busy() { return this.active; }

  update(dt: number) {
    if (this.disposed || dt <= 0) return;
    const cam = this.game.gfx.camera.position;
    const nearCam = Math.hypot(cam.x - CX, cam.z - CZ) < NEAR;
    this.group.visible = nearCam || this.active;
    if (!nearCam && !this.active) { this.setHud(''); return; }
    const p = this.game.player.position;
    const v = this.game.player.vehicle;
    const open = this.hoursOpen();
    const interact = (this.game as any).interact;

    if (!this.active) {
      this.ring.setVisible(open && !!v && nearCam);
      if (open && v && Math.hypot(p.x - START.x, p.z - START.z) < 12) {
        this.blip.x = START.x; this.blip.z = START.z; this.game.frameBlips.push(this.blip);
        interact?.offer({
          id: 'volcano-slope-start', x: START.x, y: 1, z: START.z, r: 12, priority: 5, vehicleOk: true,
          label: `Start slope run - 4 gates, finish ${PAY.big} dollars`,
          act: () => this.start(),
        });
      }
      this.setHud(open ? `VOLCANO SLOPE RUN - 4 gates - lava every ${FLOW_EVERY}s - best ${this.best ? `${this.best}s left` : 'none'}` : `VOLCANO SLOPE RUN - closed, open ${OPEN_H}:00-${CLOSE_H}:00`);
      return;
    }

    // Live run.
    if (!v || this.game.dead) { this.end(false, 'Out of the car - run over'); return; }
    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.end(false, 'Out of time - the lava won'); return; }
    this.hz += dt;
    if (this.hz >= 1) { this.hz = 0; this.flowTick(); }
    if (this.lavaMesh) this.lavaMesh.visible = true;
    if (this.flowing) this.lavaMat.color.setHex(0xffcc33); else if (this.lavaMat.color.getHex() !== 0xff5500) this.lavaMat.color.setHex(0xff5500);

    this.driveRival(dt);
    if (!this.active) return; // rival may have finished the run

    const target = this.gate < GATES.length ? GATES[this.gate] : FINISH;
    const gy = this.ground(target.x, target.z);
    this.blip.x = target.x; this.blip.z = target.z;
    this.blip.color = this.gate < GATES.length ? (this.flowing ? '#ff3333' : '#ff7a1a') : '#3cdc5a';
    this.game.frameBlips.push(this.blip);

    if (this.gate < GATES.length) {
      if (Math.hypot(v.position.x - target.x, v.position.z - target.z) < GATE_R) {
        interact?.offer({
          id: `volcano-slope-gate-${this.gate}`, x: target.x, y: gy + 1, z: target.z, r: GATE_R, priority: 8, vehicleOk: true, hold: HOLD_S,
          label: `Hold to brake on the ash - gate ${this.gate + 1}/4 - ${PAY.petty} dollars${this.flowing ? ' (lava hot: -10s)' : ''}`,
          act: () => { if (this.active && this.gate < GATES.length) this.clearGate(); },
        });
      }
      if (this.rivalGate > this.gate && this.overtakenFor !== this.rivalGate) {
        this.overtakenFor = this.rivalGate;
        this.penalty(`OVERTAKEN - rival at gate ${this.rivalGate + 1}`);
      }
      this.setHud(`SLOPE RUN - gate ${this.gate + 1}/4 - ${Math.ceil(this.timeLeft)}s - rival gate ${Math.min(4, this.rivalGate + 1)}/4${this.flowing ? ' - LAVA FLOWING' : ''}`);
    } else {
      if (Math.hypot(v.position.x - target.x, v.position.z - target.z) < FINISH_R) { this.end(true, ''); return; }
      this.setHud(`SLOPE RUN - finish! - ${Math.ceil(this.timeLeft)}s - rival ${this.rivalFinished ? 'finished' : `gate ${this.rivalGate + 1}/4`}`);
    }
  }

  debug() {
    return { active: this.active, visible: this.group.visible, gate: this.gate, rivalGate: this.rivalGate,
      timeLeft: Math.ceil(Math.max(0, this.timeLeft)), flowing: this.flowing, hoursOpen: this.hoursOpen(), best: this.best };
  }

  dispose() {
    this.disposed = true;
    this.clearCars();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.ring.remove(); this.gateBeam.remove(); this.finishRing.remove();
    this.lavaMat.dispose();
    this.hud?.remove();
    delete (this.game as any).volcanoSlopeRun;
  }
}

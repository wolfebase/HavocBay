/**
 * S2215 - Banana Peel Grand Prix: peel the rival, not the track.
 * Start arch (-272, 28), hours 12:00-17:00. An interact offer
 * (vehicleOk) starts a 4-minute race in your own vehicle: drive 5
 * checkpoints in order, then back to the start, against 3 rival cars
 * driving the same route. You carry 5 peels; hold to work 1 s behind
 * a rival to drop one on his line - he hits it, spins and loses 5 s
 * (PAY.petty, golden peels 20% pay double). Peels never hurt you.
 * Dropping a peel on the start line wastes it and costs 10 s. First
 * home wins PAY.gig. One blip, at most 5 discs, skip when on foot or
 * the camera is beyond 600 m.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import { mats } from '../render/Mats';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { PAY } from '../systems/Bank';

const CX = -272, CZ = 28;
const ROUND_T = 240, PADS = 5, PEELS = 5, HOLD_T = 1;
const GOLD_P = 0.2, OPEN_H = 12, CLOSE_H = 17, NEAR = 600;
const SPIN_T = 5, START_COST = 10, DROP_RANGE = 16, START_R = 4.5;
// Checkpoints on the ring roads around the block west of the start arch
// (roads x -328/-246, z 0/82); cones sit on the nearest sidewalk (offset
// 12 m off a road line), never in a driving lane.
const PADS_XZ: [number, number][] = [[-246, 28], [-246, 82], [-272, 82], [-328, 82], [-328, 28]];
const RIVAL_KINDS = ['muscle', 'sports', 'sedan'];
const RIVAL_NAMES = ['Rex', 'Vex', 'Ivy'];
const RIVAL_SPEED = [12.5, 10.5, 9.5]; // m/s cruise caps, leader first

function paint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex);
  const n = g.attributes.position.count;
  const a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}

interface Rival { v: Vehicle | null; name: string; wp: number; spinT: number; }
interface Peel { x: number; z: number; golden: boolean; alive: boolean; }

export class BananaPeelGrandPrix implements System {
  static anchor = { x: CX, z: CZ, r: 60 };
  private group = new THREE.Group();
  private padMesh: THREE.Mesh | null = null; // cones + buckets: only while a run is live or the player is within 60 m
  private discs!: InstBatch;
  private ring!: InstHandle;
  private beam!: InstHandle;
  private arrow!: InstHandle;
  private blip: Blip = { x: CX, z: CZ, color: '#f7d117', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private visible = false;
  private active = false;
  private idx = 0; // checkpoints passed
  private spins = 0;
  private peelsLeft = PEELS;
  private left = 0;
  private rounds = 0;
  private rivals: Rival[] = [];
  private peels: Peel[] = [];
  private _m = new THREE.Matrix4();
  private _c = new THREE.Color();

  constructor(private game: Game) {
    (game as any).bananaPeelGrandPrix = this;
    this.group.name = 'banana-peel-grand-prix';
    this.group.userData.hero = true;
    game.gfx.scene.add(this.group);
    this.buildKit();
    this.discs = inst.batch('disc', PEELS, { owner: this.group, base: new THREE.Matrix4().makeScale(1.15, 1, 1.15) });
    this.ring = inst.add('ring', { x: CX, y: 0.08, z: CZ, scale: 3, color: 0xf7d117, owner: this.group });
    this.beam = inst.add('beam', { x: CX, y: 0, z: CZ, scale: 1.4, color: 0xf7d117, owner: this.group });
    this.beam.setVisible(false);
    this.arrow = inst.add('arrow', { x: CX, y: 3, z: CZ, scale: 1.2, color: 0xf7d117, owner: this.group });
    this.arrow.setVisible(false);
    this.clearPeels();
    this.load();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffe97a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed) this.end(false, 'You went down mid-race'); });
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'banana-peel', name: 'PEELS', glyph: 'P', bg: '#8a6d1a',
        rows: () => [
          { t: 'Banana Peel Grand Prix', s: this.active ? `Checkpoint ${this.idx}/${PADS} - ${this.peelsLeft} peels - ${Math.ceil(this.left)}s left` : this.open() ? `Beat 3 rivals, 5 peels, finish pays ${PAY.gig} dollars` : `Closed - ${OPEN_H}:00-${CLOSE_H}:00`, c: '#ffe97a' },
          { t: 'Start the peel race', s: this.active ? 'Race live' : `In your vehicle at the start arch - finish pays ${PAY.gig} dollars`, act: () => this.start() },
        ],
      });
    } catch { /* phone optional */ }
  }

  private open(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= OPEN_H && h < CLOSE_H;
  }

  private clearPeels() {
    this.peels = [];
    this.syncDiscs();
  }

  private buildKit() {
    const parts: THREE.BufferGeometry[] = [];
    const padParts: THREE.BufferGeometry[] = []; // pad cones + buckets, gated separately below
    const box = (x: number, y: number, z: number, sx: number, sy: number, sz: number, hex: number, ry = 0) => {
      const g = new THREE.BoxGeometry(sx, sy, sz);
      if (ry) g.rotateY(ry);
      parts.push(paint(g.translate(x, y, z), hex));
    };
    const cyl = (x: number, y: number, z: number, rT: number, rB: number, h: number, hex: number, seg = 10) => {
      parts.push(paint(new THREE.CylinderGeometry(rT, rB, h, seg).translate(x, y, z), hex));
    };
    // Start arch over the square, peel crates and cones at each pad.
    for (const dx of [-4, 4]) {
      cyl(CX + dx, 2.2, CZ - 1, 0.14, 0.16, 4.4, 0x6a4a22, 6);
      box(CX + dx, 4.5, CZ - 1, 0.35, 0.35, 0.35, 0xf7d117);
    }
    box(CX, 4.2, CZ - 1, 9.2, 1, 0.14, 0xffe97a);
    box(CX, 4.2, CZ - 1, 9.2, 0.22, 0.16, 0xd81f2a);
    box(CX - 2.6, 0.35, CZ + 2.4, 1.4, 0.7, 1.4, 0x8a5a2a);
    box(CX - 2.6, 0.78, CZ + 2.4, 1.2, 0.16, 1.2, 0xf7d117);
    box(CX + 2.6, 0.35, CZ + 2.4, 1.4, 0.7, 1.4, 0x8a5a2a);
    box(CX + 2.6, 0.78, CZ + 2.4, 1.2, 0.16, 1.2, 0xf7d117);
    // Checkpoint cones on the sidewalk beside each ring road (12 m off a
    // road line), never in a driving lane; the ring marker stays on road.
    const padCyl = (x: number, y: number, z: number, rT: number, rB: number, h: number, hex: number) => {
      padParts.push(paint(new THREE.CylinderGeometry(rT, rB, h, 8).translate(x, y, z), hex));
    };
    for (const [x, z] of PADS_XZ) {
      const sx = x % 82 === 0 ? x - 12 : x; // x-road: west sidewalk
      const sz = z % 82 === 0 ? z - 12 : z; // z-road: north sidewalk
      for (const [dx, dz] of [[-2.2, -2.2], [2.2, -2.2], [-2.2, 2.2], [2.2, 2.2]] as const) {
        padCyl(sx + dx, 0.45, sz + dz, 0.001, 0.3, 0.9, 0xff7a1a); // cone
      }
      padCyl(sx, 0.3, sz, 0.45, 0.55, 0.6, 0x9a7a2a); // peel bucket
    }
    const geo = mergeGeometries(parts.map((g) => (g.index ? g.toNonIndexed() : g)), false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.8, metalness: 0.05 }));
      mesh.name = 'banana-peel-kit';
      mesh.castShadow = false; mesh.receiveShadow = true;
      this.group.add(mesh);
    }
    const padGeo = mergeGeometries(padParts.map((g) => (g.index ? g.toNonIndexed() : g)), false);
    padParts.forEach((g) => g.dispose());
    if (padGeo) {
      this.padMesh = new THREE.Mesh(padGeo, mats.std({ vertexColors: true, roughness: 0.8, metalness: 0.05 }));
      this.padMesh.name = 'banana-peel-pads';
      this.padMesh.castShadow = false; this.padMesh.receiveShadow = true;
      this.padMesh.visible = false;
      this.group.add(this.padMesh);
    }
  }

  private start() {
    if (this.disposed || this.active || this.game.dead) return;
    if (!this.open()) { this.game.hud.toast('BANANA PEEL GRAND PRIX', `Closed - ${OPEN_H}:00-${CLOSE_H}:00`); return; }
    if (!this.game.player.vehicle) { this.game.hud.toast('BANANA PEEL GRAND PRIX', 'Get in a vehicle first - this is a driving race'); return; }
    const p = this.game.player.position;
    if (Math.hypot(p.x - CX, p.z - CZ) > 12) { this.game.hud.toast('BANANA PEEL GRAND PRIX', 'Drive to the start arch first'); return; }
    this.active = true; this.idx = 0; this.spins = 0; this.peelsLeft = PEELS; this.left = ROUND_T;
    this.clearPeels();
    this.spawnRivals();
    this.game.bus.emit('mission', { kind: 'start', id: 'banana-peel-grand-prix', text: 'Beat 3 rivals around the ring roads' });
    this.game.hud.toast('BANANA PEEL GRAND PRIX', `5 checkpoints, then home - drop peels behind rivals, finish pays ${PAY.gig} dollars`);
    this.sound('/assets/audio/kenney-interface-sounds/select_001.ogg', 0.5);
  }

  private spawnRivals() {
    this.rivals = [];
    for (let i = 0; i < RIVAL_KINDS.length; i++) {
      try {
        const v = this.game.spawnVehicle(RIVAL_KINDS[i], new THREE.Vector3(CX + 8 + i * 5, 0.9, CZ), Math.PI / 2, 0xd81f2a);
        v.input.handbrake = true;
        this.rivals.push({ v, name: RIVAL_NAMES[i], wp: 0, spinT: 0 });
      } catch { /* rival optional */ }
    }
  }

  private dropRivals() {
    for (const r of this.rivals) {
      const v = r.v; r.v = null;
      if (v && !v.destroyed && this.game.player.vehicle !== v) { try { this.game.removeVehicle(v); } catch { /* already gone */ } }
    }
    this.rivals = [];
  }

  // Current target: next checkpoint, or the start line once all 5 are done.
  private target(): { x: number; z: number; finish: boolean } {
    if (this.idx < PADS) { const c = PADS_XZ[this.idx]; return { x: c[0], z: c[1], finish: false }; }
    return { x: CX, z: CZ, finish: true };
  }

  private dropPeel(r: Rival) {
    if (!this.active || !r.v || r.v.destroyed || this.peelsLeft <= 0) return;
    const v = r.v;
    const fx = Math.sin(v.yaw), fz = Math.cos(v.yaw);
    const px = v.position.x - fx * 2.4, pz = v.position.z - fz * 2.4; // on the rival's line, just behind him
    this.peelsLeft--;
    if (Math.hypot(px - CX, pz - CZ) < START_R) {
      // Start line: the peel is wasted and the race clock takes the hit.
      this.left -= START_COST;
      this.game.hud.toast('START LINE!', `Peel dropped on the start line - -${START_COST}s`);
      this.sound('/assets/audio/kenney-interface-sounds/error_001.ogg', 0.55);
      if (this.left <= 0) this.end(false, 'Out of time after a start-line peel');
      return;
    }
    const golden = Math.random() < GOLD_P;
    this.peels.push({ x: px, z: pz, golden, alive: true });
    this.game.hud.toast(golden ? `GOLDEN PEEL DOWN BEHIND ${r.name.toUpperCase()}` : `PEEL DOWN BEHIND ${r.name.toUpperCase()}`,
      golden ? 'Golden peel on his line - spin pays double' : 'On his line - wait for the spin');
    this.sound('/assets/audio/kenney-interface-sounds/select_001.ogg', 0.5);
    this.syncDiscs();
  }

  private steerRival(r: Rival, d: number) {
    const v = r.v;
    if (!v || v.destroyed) return;
    if (r.spinT > 0) {
      r.spinT -= d;
      v.input.throttle = 0; v.input.steer = 0; v.input.handbrake = true;
      try { v.body.setAngvel({ x: 0, y: 2.4, z: 0 }, true); } catch { /* body gone */ }
      return;
    }
    const t = r.wp < PADS ? PADS_XZ[r.wp] : [CX, CZ] as const;
    const dx = t[0] - v.position.x, dz = t[1] - v.position.z;
    const dist = Math.hypot(dx, dz);
    if (dist < 4.5) {
      r.wp++;
      if (r.wp > PADS) { this.rivalWon(r); return; }
    }
    const off = Math.atan2(dx, dz) - v.yaw;
    v.input.steer = Math.max(-1, Math.min(1, -Math.atan2(Math.sin(off), Math.cos(off)) * 1.6));
    v.input.throttle = Math.abs(v.speed) > RIVAL_SPEED[Math.min(this.rivals.indexOf(r), RIVAL_SPEED.length - 1)] ? 0 : 0.9;
    v.input.handbrake = false;
  }

  private rivalWon(r: Rival) {
    this.active = false; this.dropRivals();
    this.game.wanted.addHeat(20);
    this.game.bus.emit('mission', { kind: 'fail', id: 'banana-peel-grand-prix', text: `${r.name} came home first` });
    this.game.hud.toast('BEATEN!', `${r.name} crossed the start line first - heat up`);
    this.sound('/assets/audio/kenney-interface-sounds/error_001.ogg', 0.6);
    this.setHud('');
  }

  private checkPeels() {
    for (const r of this.rivals) {
      const v = r.v;
      if (!v || v.destroyed || r.spinT > 0) continue;
      for (const peel of this.peels) {
        if (!peel.alive) continue;
        if ((v.position.x - peel.x) ** 2 + (v.position.z - peel.z) ** 2 < 6.5) {
          peel.alive = false; r.spinT = SPIN_T; this.spins++;
          const pay = peel.golden ? PAY.petty * 2 : PAY.petty;
          this.game.bus.emit('cash', { amount: pay, reason: peel.golden ? 'golden peel spin' : 'rival spun on a peel' });
          this.game.hud.toast(peel.golden ? `GOLDEN SPIN! ${r.name.toUpperCase()}` : `RIVAL SPUN! ${r.name.toUpperCase()}`,
            `${r.name} loses ${SPIN_T}s - +${pay} dollars`);
          this.sound('/assets/audio/kenney-interface-sounds/success_001.ogg', 0.65);
          this.syncDiscs();
          break;
        }
      }
    }
  }

  private finish() {
    this.active = false; this.dropRivals(); this.rounds++;
    this.game.bus.emit('cash', { amount: PAY.gig, reason: 'banana peel grand prix complete' });
    this.game.bus.emit('mission', { kind: 'pass', id: 'banana-peel-grand-prix', text: `First home in ${SPIN_T}s spins - +${PAY.gig} dollars` });
    this.game.hud.toast('GRAND PRIX BANKED!', `First home with ${this.spins} spin(s) - +${PAY.gig} dollars`);
    this.sound('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', 0.6);
    this.save();
    this.setHud('');
  }

  private end(ok: boolean, why: string) {
    if (!this.active) return;
    this.active = false; this.dropRivals();
    if (!ok) {
      this.game.bus.emit('mission', { kind: 'fail', id: 'banana-peel-grand-prix', text: why });
      this.game.hud.toast('RACE OVER', why);
    }
    this.setHud('');
  }

  private sound(path: string, volume: number) {
    try { (this.game as any).audio?.play(path, { volume }); } catch { /* optional */ }
  }

  private load() { try { const s = JSON.parse(localStorage.getItem('havocbay-banana-peel') ?? '{}'); this.rounds = Number(s.rounds) || 0; } catch { /* first run */ } }
  private save() { try { localStorage.setItem('havocbay-banana-peel', JSON.stringify({ rounds: this.rounds })); } catch { /* private mode */ } }

  private syncDiscs() {
    for (let i = 0; i < PEELS; i++) {
      const peel = this.peels[i];
      if (!peel || !peel.alive) { this._m.makeScale(0.001, 0.001, 0.001); this.discs.setMatrixAt(i, this._m); continue; }
      this._m.makeTranslation(peel.x, 0.06, peel.z);
      this.discs.setMatrixAt(i, this._m);
      this._c.setHex(peel.golden ? 0xffd23f : 0xf7d117);
      this.discs.setColorAt(i, this._c);
    }
    this.discs.visible = true;
    this.discs.count = PEELS;
  }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const near = Math.hypot(cam.x - CX, cam.z - CZ) < NEAR;
    this.visible = near;
    this.group.visible = near;
    if (!near) { this.setHud(''); return; }
    const p = this.game.player.position;
    if (this.padMesh) this.padMesh.visible = this.active || Math.hypot(p.x - CX, p.z - CZ) < 60;
    const inVehicle = !!this.game.player.vehicle;

    if (!this.active) {
      this.beam.setVisible(false); this.arrow.setVisible(false);
      this.ring.set(CX, 0.08, CZ, 3.4 + Math.sin(this.game.time * 3) * 0.3);
      this.ring.setColor(this.open() ? 0xf7d117 : 0x5a6a72);
      this.ring.setVisible(true);
      this.syncDiscs();
      this.blip.x = CX; this.blip.z = CZ; this.blip.color = '#f7d117'; this.blip.size = 8;
      if (Math.hypot(p.x - CX, p.z - CZ) < 40) this.game.frameBlips.push(this.blip);
      if (!this.game.dead && inVehicle && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 144) {
        (this.game as any).interact?.offer({
          id: 'banana-peel-start', x: CX, y: 1, z: CZ, r: 12, priority: 4, vehicleOk: true,
          label: this.open() ? `Start peel grand prix - 3 rivals, ${PEELS} peels, finish pays ${PAY.gig} dollars` : `Banana Peel Grand Prix (closed - ${OPEN_H}:00-${CLOSE_H}:00)`,
          act: () => this.start(),
        });
      }
      this.setHud(this.open()
        ? `BANANA PEEL GRAND PRIX - drive to the start arch, beat 3 rivals, ${PEELS} peels, finish ${PAY.gig} dollars${this.rounds ? ` - wins ${this.rounds}` : ''}`
        : `BANANA PEEL GRAND PRIX - closed (open ${OPEN_H}:00-${CLOSE_H}:00) - hour ${Math.floor(this.game.gfx.timeOfDay)}:00 - come back in a car`);
      return;
    }

    this.left -= dt;
    if (this.left <= 0) { this.end(false, `Out of time at checkpoint ${Math.min(this.idx + 1, PADS)} of ${PADS}`); return; }
    for (const r of this.rivals) this.steerRival(r, dt);
    if (!this.active) return; // a rival came home first
    this.checkPeels();

    const t = this.target();
    const pulse = 3 + Math.sin(this.game.time * 4) * 0.35;
    this.ring.set(t.x, 0.08, t.z, pulse);
    this.ring.setColor(t.finish ? 0xffd23f : 0xf7d117);
    this.ring.setVisible(true);
    this.beam.setTRS(t.x, 0, t.z, 1.5, 14, 1.5, 0);
    this.beam.setColor(0xf7d117);
    this.beam.setVisible(true);
    this.arrow.set(t.x, 3 + Math.sin(this.game.time * 4) * 0.4, t.z, 1.2);
    this.arrow.setColor(0xf7d117);
    this.arrow.setVisible(true);
    this.blip.x = t.x; this.blip.z = t.z; this.blip.color = '#f7d117'; this.blip.size = 10;
    this.game.frameBlips.push(this.blip);

    const dist2 = (p.x - t.x) ** 2 + (p.z - t.z) ** 2;
    if (dist2 < (t.finish ? 25 : 16)) {
      if (t.finish) { this.finish(); return; }
      this.idx++;
      this.game.hud.toast(`CHECKPOINT ${this.idx}/${PADS}`, this.idx < PADS ? 'Next ring road - keep chasing' : 'Last lap - home to the start line!');
      this.sound('/assets/audio/kenney-interface-sounds/success_001.ogg', 0.5);
    }

    // Drop a peel behind the nearest rival who is ahead of the player.
    if (!this.game.dead && inVehicle && this.peelsLeft > 0) {
      let best: Rival | null = null; let bestD = DROP_RANGE * DROP_RANGE;
      for (const r of this.rivals) {
        const v = r.v;
        if (!v || v.destroyed || r.spinT > 0) continue;
        const dx = v.position.x - p.x, dz = v.position.z - p.z;
        const d2 = dx * dx + dz * dz;
        if (d2 < bestD && (dx * Math.sin(v.yaw) + dz * Math.cos(v.yaw)) > 0.3) { bestD = d2; best = r; }
      }
      if (best && best.v) {
        (this.game as any).interact?.offer({
          id: `banana-peel-drop-${best.name}`, x: best.v.position.x, y: 1.4, z: best.v.position.z, r: DROP_RANGE, priority: 5, hold: HOLD_T, vehicleOk: true,
          label: `Drop peel behind ${best.name} - hold to work, ${this.peelsLeft} peels left`,
          act: () => this.dropPeel(best!),
        });
      }
    }
    const mins = Math.floor(Math.max(0, this.left) / 60), secs = Math.floor(Math.max(0, this.left) % 60);
    this.setHud(t.finish
      ? `HOME STRETCH - ${mins}:${String(secs).padStart(2, '0')} left - ${this.peelsLeft} peels - ${this.spins} spins`
      : `CHECKPOINT ${this.idx + 1}/${PADS} - ${mins}:${String(secs).padStart(2, '0')} left - ${Math.round(Math.hypot(p.x - t.x, p.z - t.z))}m - ${this.peelsLeft} peels${inVehicle ? '' : ' - GET BACK IN A CAR'}`);
  }

  busy(): boolean { return this.active; }

  debug() {
    return {
      active: this.active, visible: this.visible, idx: this.idx, spins: this.spins, peelsLeft: this.peelsLeft,
      timeLeft: Math.max(0, Math.round(this.left * 10) / 10),
      rivals: this.rivals.length, spinning: this.rivals.some((r) => r.spinT > 0),
      peelsLive: this.peels.filter((p) => p.alive).length, open: this.open(), rounds: this.rounds, x: CX, z: CZ,
    };
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.dropRivals();
    this.setHud('');
    this.hud?.remove(); this.hud = null;
    try { this.discs.dispose(); this.ring.remove(); this.beam.remove(); this.arrow.remove(); } catch { /* already gone */ }
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    delete (this.game as any).bananaPeelGrandPrix;
  }
}

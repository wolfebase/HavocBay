// clearing: 24
/** Bee Hive Lift - carry it slow, set it down slow. A hive sways with every step and the bees
 *  agitate with every jolt, so a slow careful carry beats a fast one. Lift hives from the stand
 *  (08:00-18:00), carry them with W/S (A/D steadies the sway), and set each down on an empty slot.
 *  4 hives moved pays PAY.job; all 4 with peak agitation under 40% pays PAY.score. */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge, takeUpTo } from '../core/Wallet';

const CX = 360, CZ = -1690, NEAR = 300;
const RUN_TIME = 240; // seconds
const SLOT_DX = [-11, 11, -11, 11], SLOT_DZ = [-7, -7, 7, 7];
const _m = new THREE.Matrix4();
const _c = new THREE.Color();

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex), n = g.attributes.position.count, arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return g;
}
function boxPart(w: number, h: number, d: number, x: number, y: number, z: number, hex: number): THREE.BufferGeometry {
  const g = new THREE.BoxGeometry(w, h, d).toNonIndexed(); g.translate(x, y, z); return tint(g, hex);
}

export class BeeHiveLift implements System {
  static anchor = { x: CX, z: CZ, r: 90 };
  private group = new THREE.Group();
  private hive!: THREE.Mesh;
  private hiveGeo!: THREE.BufferGeometry;
  private slotBatch!: InstBatch;
  private beeBatch!: InstBatch;
  private rings: ReturnType<typeof inst.add>[] = [];
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 9 };
  private gy = 97.3;
  private disposed = false;

  private running = false;
  private carrying = false;
  private timeLeft = 0;
  private moved = 0;
  private filled: boolean[] = [false, false, false, false];
  private peaks: number[] = []; // peak agitation per delivered hive
  private hx = CX; private hz = CZ; // hive position (world)
  private lean = 0; private leanV = 0; private agitation = 0; private peakNow = 0;
  private prevHx = CX; private prevHz = CZ; private prevSpeed = 0;
  private swayAcc = 0; private joltPaid = false;
  private beeT = 0;

  constructor(private game: Game) {
    (game as any).beeHiveLift = this;
    this.group.name = 'bee-hive-lift';
    game.gfx.scene.add(this.group);
    try { const y = game.city.heightAt(CX, CZ); if (Number.isFinite(y)) this.gy = y; } catch { /* flat fallback */ }
    this.build();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
  }

  private build() {
    // Hive: one merged, vertex-coloured mesh (stacked boxes + 4-sided roof).
    const parts: THREE.BufferGeometry[] = [
      boxPart(0.95, 0.22, 0.95, 0, 0.11, 0, 0x6b4a26),
      boxPart(0.84, 0.32, 0.84, 0, 0.38, 0, 0xd99a2b),
      boxPart(0.84, 0.32, 0.84, 0, 0.70, 0, 0xe8b13a),
      boxPart(0.84, 0.32, 0.84, 0, 1.02, 0, 0xd99a2b),
      boxPart(0.2, 0.08, 0.2, 0, 1.22, 0.3, 0x3a2a14),
    ];
    const roof = new THREE.ConeGeometry(0.68, 0.38, 4).toNonIndexed(); roof.rotateY(Math.PI / 4); roof.translate(0, 1.37, 0);
    parts.push(tint(roof, 0x8a5a2e));
    this.hiveGeo = mergeGeometries(parts, false)!;
    parts.forEach((g) => g.dispose());
    this.hive = new THREE.Mesh(this.hiveGeo, mats.std({ vertexColors: true, roughness: 0.75 }));
    this.hive.castShadow = false;
    this.hive.position.set(CX, this.gy + 1.0, CZ);
    this.group.add(this.hive);

    // Stand: one merged wooden platform on four legs.
    const stand: THREE.BufferGeometry[] = [boxPart(1.7, 0.14, 1.7, 0, 0.93, 0, 0x7a5230)];
    for (const sx of [-0.72, 0.72]) for (const sz of [-0.72, 0.72]) stand.push(boxPart(0.14, 0.93, 0.14, sx, 0.46, sz, 0x5d3d22));
    const sg = mergeGeometries(stand, false)!; stand.forEach((g) => g.dispose());
    const standMesh = new THREE.Mesh(sg, mats.std({ vertexColors: true, roughness: 0.85 }));
    standMesh.position.set(CX, this.gy, CZ); standMesh.receiveShadow = true;
    this.group.add(standMesh);

    // 4 hive slots: one InstBatch of boxes (platform low, raised hive when filled).
    this.slotBatch = inst.batch('box', 4, { owner: this.group, color: 0x9a7a45 });
    for (let i = 0; i < 4; i++) this.rings.push(inst.add('ring', { x: CX + SLOT_DX[i], y: this.gy + 0.06, z: CZ + SLOT_DZ[i], scale: 1.6, color: 0xffd23f, owner: this.group }));
    for (let i = 0; i < 4; i++) this.placeSlot(i, false);

    // Bees: one InstBatch of orbs orbiting the hive while carried.
    this.beeBatch = inst.batch('orb', 12, { owner: this.group, base: new THREE.Matrix4().makeScale(0.09, 0.09, 0.09), color: 0xffe27a });
    this.beeBatch.visible = false;

    props.add(this.group, 'stall', { x: CX - 6, y: this.gy, z: CZ + 4, rotY: 0.25, text: 'HONEY LIFT', color: 0xd99a2b });
    props.add(this.group, 'lamp', { x: CX + 5, y: this.gy, z: CZ - 4, color: 0xffd98a });
    props.add(this.group, 'floodlight', { x: CX - 5, y: this.gy, z: CZ - 5, rotY: 0.7, color: 0xfff2c0 });
    props.add(this.group, 'tent', { x: CX + 7, y: this.gy, z: CZ + 6, rotY: -0.4, color: 0xd99a2b });
    props.add(this.group, 'crates', { x: CX - 8, y: this.gy, z: CZ - 2, rotY: 0.3, color: 0xc9a35a });
  }

  private placeSlot(i: number, filled: boolean) {
    const y = filled ? this.gy + 0.55 : this.gy + 0.12;
    _m.makeScale(1.5, filled ? 1.0 : 0.24, 1.4);
    _m.setPosition(CX + SLOT_DX[i], y, CZ + SLOT_DZ[i]);
    this.slotBatch?.setMatrixAt(i, _m);
    _c.setHex(filled ? 0xe8b13a : 0x9a7a45);
    this.slotBatch?.setColorAt(i, _c);
    this.rings[i]?.setColor(filled ? 0x3cdc5a : 0xffd23f);
  }

  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= 8 && h < 18; }

  /** On-air test entry: start without the entry charge. */
  start() { this.begin(false); }
  stop() { this.endRun(false); }

  private begin(chargeEntry: boolean) {
    if (this.running || this.disposed) return;
    if (chargeEntry && !charge(this.game, PAY.petty, 'bee hive lift')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars needed to lift`); return;
    }
    this.running = true; this.carrying = false;
    this.timeLeft = RUN_TIME; this.moved = 0; this.peaks.length = 0;
    this.filled = [false, false, false, false];
    this.lean = 0; this.leanV = 0; this.agitation = 0; this.peakNow = 0; this.joltPaid = false;
    this.hx = CX; this.hz = CZ; this.prevHx = CX; this.prevHz = CZ; this.prevSpeed = 0;
    for (let i = 0; i < 4; i++) this.placeSlot(i, false);
    this.beeBatch.visible = false;
    this.game.bus.emit('mission', { kind: 'start', id: 'bee-hive-lift', text: 'Move 4 hives, keep the bees calm' });
    this.game.hud.toast('BEE HIVE LIFT', 'Pick a hive from the stand - slow and steady');
  }

  private endRun(done: boolean) {
    if (!this.running) { this.carrying = false; this.setHud(''); return; }
    this.running = false; this.carrying = false;
    this.beeBatch.visible = false;
    this.hive.position.set(CX, this.gy + 1.0, CZ); this.hive.rotation.set(0, 0, 0);
    this.hx = CX; this.hz = CZ;
    if (!done) this.setHud('');
  }

  private pickUp() {
    if (!this.running || this.carrying) return;
    this.carrying = true; this.agitation = 0; this.peakNow = 0; this.lean = 0; this.leanV = 0; this.joltPaid = false;
    this.beeBatch.visible = true;
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: { x: CX, y: this.gy + 1, z: CZ } });
    this.setHud('Carrying - W/S moves, A/D steadies, set it down slow');
  }

  private nearestEmptySlot(): number {
    let best = -1, bd = 2.4 * 2.4;
    for (let i = 0; i < 4; i++) {
      if (this.filled[i]) continue;
      const dx = this.hx - (CX + SLOT_DX[i]), dz = this.hz - (CZ + SLOT_DZ[i]), d2 = dx * dx + dz * dz;
      if (d2 < bd) { bd = d2; best = i; }
    }
    return best;
  }

  private setDown(i: number) {
    if (!this.carrying || this.filled[i]) return;
    this.filled[i] = true; this.placeSlot(i, true);
    this.peaks.push(this.peakNow); this.moved++;
    this.carrying = false; this.beeBatch.visible = false;
    this.hx = CX; this.hz = CZ; this.lean = 0; this.leanV = 0; this.agitation = 0;
    const gentle = this.peakNow < 40;
    this.game.hud.toast(gentle ? 'GENTLE SET-DOWN' : 'HIVE SET DOWN', gentle ? `Peak calm - hive ${this.moved}/4` : `Agitation ${Math.round(this.peakNow)}% - hive ${this.moved}/4`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: { x: CX + SLOT_DX[i], y: this.gy + 1, z: CZ + SLOT_DZ[i] } });
    if (this.moved >= 4) {
      const calm = this.peaks.every((p) => p < 40);
      this.game.bus.emit('cash', { amount: calm ? PAY.score : PAY.job, reason: 'bee hive lift' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'bee-hive-lift' });
      this.game.hud.toast(calm ? 'CALM CARRIER' : 'SHIFT DONE', `+${calm ? PAY.score : PAY.job} dollars`);
      this.endRun(true);
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near && !this.carrying) { if (this.running) this.setHud(''); return; }
    if (!near) return; // carrying but camera far: keep hive pose, do no offers
    const d = Math.min(dt, 0.05);
    const p = this.game.player.position;
    const hourOpen = this.open();

    // Offers (every frame while near).
    if (!this.game.dead && !this.game.player.vehicle) {
      if (this.running && !this.carrying && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 20) {
        (this.game as any).interact?.offer({ id: 'bee-hive-lift-pick', x: CX, y: this.gy + 1, z: CZ, r: 4, priority: 3,
          label: `Lift a hive - ${this.moved}/4 moved`, act: () => this.pickUp() });
      } else if (this.running && this.carrying) {
        const slot = this.nearestEmptySlot();
        if (slot >= 0) (this.game as any).interact?.offer({ id: 'bee-hive-lift-set', x: CX + SLOT_DX[slot], y: this.gy + 1, z: CZ + SLOT_DZ[slot], r: 3, priority: 3,
          label: `Set hive down - agitation ${Math.round(this.agitation)}%`, act: () => this.setDown(slot) });
      } else if (!this.running && hourOpen && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 20) {
        (this.game as any).interact?.offer({ id: 'bee-hive-lift-start', x: CX, y: this.gy + 1, z: CZ, r: 4, priority: 3,
          label: `Start hive lift - ${PAY.petty} dollars entry`, act: () => this.begin(true) });
      }
    }
    if (near && hourOpen && !this.running) this.game.frameBlips.push(this.blip);

    if (!this.running) { this.setHud(''); return; }

    this.timeLeft -= d;
    if (this.timeLeft <= 0) {
      this.game.bus.emit('mission', { kind: 'fail', id: 'bee-hive-lift' });
      this.game.hud.toast('TIME UP', `Moved ${this.moved}/4 hives`);
      this.endRun(false); return;
    }

    if (this.carrying) this.stepCarry(d);
    else {
      this.hive.position.set(CX, this.gy + 1.0, CZ);
      this.hive.rotation.set(0, 0, 0);
      this.setHud(`Hive lift ${this.moved}/4 - ${Math.ceil(this.timeLeft)}s left - lift a hive from the stand`);
    }
    if (this.carrying) {
      this.setHud(`Hive ${this.moved}/4 - agitation ${Math.round(this.agitation)}% - ${Math.ceil(this.timeLeft)}s`);
      this.stepBees(d);
    }
  }

  private stepCarry(d: number) {
    const p = this.game.player.position;
    const fwd = this.game.input.axis('KeyS', 'KeyW'); // W forward, S back
    const steer = this.game.input.axis('KeyA', 'KeyD'); // A/D steadies the sway
    const facing = this.game.player.facing;
    // Target: in front of the player, pushed by W/S (clamped so the hive stays carryable).
    const push = Math.max(-3, Math.min(3, fwd * 3));
    const tx = p.x + Math.sin(facing) * (1.2 + push);
    const tz = p.z + Math.cos(facing) * (1.2 + push);
    const nx = this.hx + (tx - this.hx) * Math.min(1, d * 4.5);
    const nz = this.hz + (tz - this.hz) * Math.min(1, d * 4.5);
    const speed = Math.hypot(nx - this.prevHx, nz - this.prevHz) / Math.max(d, 0.001);
    const accel = speed - this.prevSpeed;
    this.prevHx = this.hx; this.prevHz = this.hz; this.hx = nx; this.hz = nz; this.prevSpeed = speed;

    // Pendulum sway (G2): spring + damping, A/D counter-pushes, movement jolts excite it.
    this.leanV += (-this.lean * 7 - this.leanV * 1.1 - steer * 2.4 + Math.max(-1.6, Math.min(1.6, accel * 0.55)) + Math.sin(this.game.time * 1.7) * 0.12) * d;
    this.lean += this.leanV * d;
    if (this.lean > 0.9) { this.lean = 0.9; this.leanV = 0; } // tipped, but not dropped - agitation pays instead
    if (this.lean < -0.9) { this.lean = -0.9; this.leanV = 0; }

    // Agitation: rises with sway, falls when calm. 10 Hz jolt check.
    const target = Math.max(0, Math.min(100, Math.abs(this.lean) * 95 + Math.abs(this.leanV) * 11));
    this.agitation += (target > this.agitation ? (target - this.agitation) * Math.min(1, d * 5) : (target - this.agitation) * Math.min(1, d * 1.6));
    if (this.agitation > this.peakNow) this.peakNow = this.agitation;
    this.swayAcc += d;
    if (this.swayAcc >= 0.1) {
      this.swayAcc = 0;
      if (this.agitation > 60 && !this.joltPaid) {
        this.joltPaid = true;
        const took = takeUpTo(this.game, PAY.petty, 'jolted hive');
        this.game.hud.toast('JOLTED!', took > 0 ? `-${took} dollars - go slower` : 'Bees furious - go slower');
      }
      if (this.agitation < 45) this.joltPaid = false;
    }

    this.hive.position.set(this.hx, this.gy + 1.15 + Math.abs(this.lean) * 0.12, this.hz);
    this.hive.rotation.z = -this.lean * 0.55;
    this.hive.rotation.x = this.lean * 0.2;
  }

  private stepBees(d: number) {
    this.beeT += d * (1.2 + this.agitation / 22);
    for (let i = 0; i < 12; i++) {
      const a = this.beeT * 1.6 + (i / 12) * Math.PI * 2;
      const r = 0.55 + (i % 3) * 0.22 + this.agitation / 90;
      _m.makeTranslation(this.hx + Math.cos(a) * r, this.gy + 1.3 + Math.sin(this.beeT * 2.3 + i) * 0.18, this.hz + Math.sin(a) * r);
      this.beeBatch.setMatrixAt(i, _m);
    }
  }

  busy() { return this.running; }

  debug() {
    return { active: this.running, carrying: this.carrying, visible: this.group.visible, moved: this.moved, agitation: Math.round(this.agitation), timeLeft: Math.max(0, Math.ceil(this.timeLeft)) };
  }

  dispose() {
    this.disposed = true;
    this.running = false; this.carrying = false;
    this.group.visible = false;
    this.hud?.remove();
    this.rings.forEach((r) => r.remove());
    this.slotBatch?.dispose(); this.beeBatch?.dispose();
    this.hiveGeo?.dispose();
    this.game.gfx.scene.remove(this.group);
    delete (this.game as any).beeHiveLift;
  }
}

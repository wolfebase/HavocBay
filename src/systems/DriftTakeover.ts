/**
 * S889 - Drift Takeover: cones, rivals, and a closing sky.
 * Takeover lot at (204, 316) on the pavement of street z = 328, hours 19:00-23:00. A vehicleOk interact offer
 * starts a 4-minute takeover: 5 drift gates in order. One shared drift pot
 * grows while either your car or a rival slides near the current gate, and
 * whoever threads the gate first banks it. A rival threading first banks
 * only half the pot: you keep the current gate and chain, but the pot
 * stops growing until you thread that gate clean (on slip). Threading a
 * gate requires arriving on slip (Vehicle.slip). Finishing all 5 pays
 * PAY.score (plus a clean-drift bonus). Two rival cars steer to block the
 * current gate. At 120 s police arrive: heat +50 (0.5 star) only if the
 * pot is over PAY.job, so a quiet run can finish clean.
 * One blip, at most 2 rivals, skip outside hours / when far.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import { mats } from '../render/Mats';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { prop } from '../render/PropInst';
import { PAY } from '../systems/Bank';
import { props } from '../render/PropKit';

const CX = 204, CZ = 316;
const ROUND_T = 240, COP_T = 120, GATE_R = 7, APPROACH_R = 24;
const OPEN_H = 19, CLOSE_H = 23, NEAR = 320;
const GATES: [number, number][] = [[180, 316], [192, 316], [204, 316], [216, 316], [228, 316]];

function paint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex);
  const n = g.attributes.position.count;
  const a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}

export class DriftTakeover implements System {
  static anchor = { x: CX, z: CZ, r: 45 };
  private group = new THREE.Group();
  private hoops: InstHandle[] = [];
  private cones!: InstBatch;
  private ring!: InstHandle;
  private beam!: InstHandle;
  private arrow!: InstHandle;
  private bannerMat = mats.unique({ color: 0x1a0a2e, emissive: 0xff2d78, emissiveIntensity: 1, roughness: 0.6 });
  private blip: Blip = { x: CX, z: CZ, color: '#ff2d78', size: 10 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private visible = false;
  private active = false;
  private idx = 0;
  private left = 0;
  private elapsed = 0;
  private copsCalled = false;
  private heatApplied = false;
  private potFrozen = false;
  private driftScore = 0;
  private pot = 0;
  private chain = 0;
  private rivalBanks = 0;
  private rivalGateT = 0;
  private gateSlipPeak = 0;
  private blockedWarnCd = 0;
  private wins = 0;
  private rivals: Vehicle[] = [];
  private rivalPhase = [0, Math.PI];
  private _m = new THREE.Matrix4();
  private _c = new THREE.Color();

  constructor(private game: Game) {
    (game as any).driftTakeover = this;
    this.group.name = 'drift-takeover';
    this.group.userData.hero = true;
    game.gfx.scene.add(this.group);
    this.buildLot();
    for (const [x, z] of GATES) this.hoops.push(inst.add('hoop', { x, y: 2.4, z, scale: 5.5, color: 0xff2d78, owner: this.group }));
    this.cones = inst.batch(prop('coneUnit'), GATES.length * 4, { owner: this.group, base: new THREE.Matrix4().makeScale(0.45, 1, 0.45) });
    this.syncCones();
    this.ring = inst.add('ring', { x: CX, y: 0.08, z: CZ, scale: 4, color: 0xff2d78, owner: this.group });
    this.beam = inst.add('beam', { x: CX, y: 0, z: CZ, scale: 1.6, color: 0xff2d78, owner: this.group });
    this.beam.setVisible(false);
    this.arrow = inst.add('arrow', { x: CX, y: 3, z: CZ, scale: 1.4, color: 0xff2d78, owner: this.group });
    this.arrow.setVisible(false);
    this.load();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffb3d9;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed) this.end(false, 'You went down mid-takeover'); });
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'drift-takeover', name: 'DRIFT', glyph: 'D', bg: '#8a1040',
        rows: () => [
          { t: 'Drift Takeover', s: this.active ? `Pot ${Math.round(this.pot)} dollars - gate ${this.idx + 1}/${GATES.length} - ${Math.ceil(this.left)}s - chain ${this.chain}` : this.open() ? `Shared drift pot, first to thread a gate banks it, finish ${PAY.score} dollars` : `Closed - ${OPEN_H}:00-${CLOSE_H}:00`, c: '#ff8ab8' },
          { t: 'Start takeover', s: this.active ? 'Takeover live' : `In a car at the lot (204, 316) - slide to build the pot`, act: () => this.start() },
        ],
      });
    } catch { /* phone optional */ }
  }

  private open(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= OPEN_H && h < CLOSE_H;
  }

  private buildLot() {
    const parts: THREE.BufferGeometry[] = [];
    const box = (x: number, y: number, z: number, sx: number, sy: number, sz: number, hex: number, ry = 0) => {
      const g = new THREE.BoxGeometry(sx, sy, sz);
      if (ry) g.rotateY(ry);
      parts.push(paint(g.translate(x, y, z), hex));
    };
    const cyl = (x: number, y: number, z: number, rT: number, rB: number, h: number, hex: number, seg = 8) => {
      parts.push(paint(new THREE.CylinderGeometry(rT, rB, h, seg).translate(x, y, z), hex));
    };
    // Start arch over the lot entrance.
    for (const dx of [-6, 6]) cyl(CX + dx, 3, CZ, 0.18, 0.22, 6, 0x222833);
    box(CX, 6.2, CZ, 13.4, 0.9, 0.3, 0x1a0a2e);
    // Floodlight poles at the ends of the pavement line.
    for (const dx of [-12, 12]) {
      cyl(CX + dx, 4, CZ, 0.14, 0.18, 8, 0x3a4152);
      box(CX + dx, 8.2, CZ, 1.8, 0.6, 0.4, 0xffe9a8);
    }
    const geo = mergeGeometries(parts.map((g) => (g.index ? g.toNonIndexed() : g)), false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85, metalness: 0.1 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    this.group.add(mesh);
    // Emissive banner face on the arch - pulses harder as the sky "closes".
    const banner = new THREE.Mesh(new THREE.BoxGeometry(11, 0.7, 0.12), this.bannerMat);
    banner.position.set(CX, 6.2, CZ + 0.2);
    banner.castShadow = false;
    this.group.add(banner);
    props.add(this.group, 'tyres', { x: CX - 6, z: CZ, color: 0xff2d78 });
    props.add(this.group, 'tyres', { x: CX + 6, z: CZ, color: 0xff2d78 });
    props.add(this.group, 'lamp', { x: CX - 12, z: CZ });
    props.add(this.group, 'lamp', { x: CX + 12, z: CZ });
  }

  private syncCones() {
    let i = 0;
    for (const [x, z] of GATES) {
      for (const [dx, dz] of [[-5, -1], [5, -1], [-5, 1], [5, 1]] as const) {
        this._m.makeTranslation(x + dx, 0, z + dz);
        this.cones.setMatrixAt(i, this._m);
        this._c.setHex(0xff7a1a);
        this.cones.setColorAt(i, this._c);
        i++;
      }
    }
    this.cones.count = GATES.length * 4;
    this.cones.visible = true;
  }

  private start() {
    if (this.disposed || this.active || this.game.dead) return;
    if (!this.open()) { this.game.hud.toast('DRIFT TAKEOVER', `Closed - ${OPEN_H}:00-${CLOSE_H}:00`); return; }
    if (!this.game.player.vehicle) { this.game.hud.toast('DRIFT TAKEOVER', 'Get in a vehicle first - this is a drifting takeover'); return; }
    const p = this.game.player.position;
    if (Math.hypot(p.x - CX, p.z - CZ) > 14) { this.game.hud.toast('DRIFT TAKEOVER', 'Drive to the takeover lot first'); return; }
    this.active = true; this.idx = 0; this.left = ROUND_T; this.elapsed = 0;
    this.copsCalled = false; this.heatApplied = false; this.potFrozen = false; this.driftScore = 0; this.pot = 0; this.chain = 0; this.rivalBanks = 0; this.rivalGateT = 0; this.gateSlipPeak = 0; this.blockedWarnCd = 0;
    this.spawnRivals();
    this.game.bus.emit('mission', { kind: 'start', id: 'drift-takeover', text: 'Build the shared drift pot, bank it first' });
    this.game.hud.toast('DRIFT TAKEOVER', `Shared pot: slide near a gate to build it - first to thread banks it, a rival steal only halves it`);
    this.sound('/assets/audio/kenney-interface-sounds/select_001.ogg', 0.5);
  }

  private spawnRivals() {
    this.dropRivals();
    const kinds = ['muscle', 'sports'];
    for (let i = 0; i < 2; i++) {
      try {
        const [gx, gz] = GATES[0];
        const v = this.game.spawnVehicle(kinds[i], new THREE.Vector3(gx - 14 + i * 16, 0.9, gz), Math.PI / 4, i ? 0x2a6fd8 : 0xd8121f);
        v.driver = 'ai';
        v.input.handbrake = false;
        this.rivals.push(v);
      } catch { /* no rival this round */ }
    }
  }

  private dropRivals() {
    for (const v of this.rivals) {
      if (!v.destroyed && this.game.player.vehicle !== v) { try { this.game.removeVehicle(v); } catch { /* already gone */ } }
    }
    this.rivals.length = 0;
  }

  private driveRival(v: Vehicle, i: number, dt: number) {
    if (v.destroyed) return;
    const [gx, gz] = GATES[this.idx];
    const pp = this.game.player.position;
    const playerNear = Math.hypot(pp.x - gx, pp.z - gz) < 16;
    // Rivals hug the gate when the player is close (a block), else patrol a ring.
    const target = playerNear
      ? { x: gx + Math.cos(this.rivalPhase[i] + this.elapsed * 0.4) * 2.5, z: gz + Math.sin(this.rivalPhase[i] + this.elapsed * 0.4) * 2.5 }
      : { x: gx + Math.cos(this.rivalPhase[i] + this.game.time * 0.25) * 10, z: gz + Math.sin(this.rivalPhase[i] + this.game.time * 0.25) * 10 };
    const dx = target.x - v.position.x, dz = target.z - v.position.z;
    const d = Math.hypot(dx, dz);
    if (d < 2.5) { v.input.throttle = 0; v.input.steer = 0; v.input.handbrake = true; return; }
    const f = v.forward(); f.y = 0;
    const ang = Math.atan2(f.z * dx - f.x * dz, f.x * dx + f.z * dz);
    v.input.steer = THREE.MathUtils.clamp(-ang * 2.4, -1, 1);
    v.input.throttle = Math.abs(ang) > 1.1 ? -0.4 : d < 6 ? 0.3 : 0.75;
    v.input.handbrake = false;
  }

  private rivalBlocking(gx: number, gz: number): boolean {
    for (const v of this.rivals) if (!v.destroyed && Math.hypot(v.position.x - gx, v.position.z - gz) < 9) return true;
    return false;
  }

  private bankGate() {
    const blocked = this.rivalBlocking(GATES[this.idx][0], GATES[this.idx][1]);
    if (this.gateSlipPeak < 0.25) {
      if (this.blockedWarnCd <= 0) {
        this.blockedWarnCd = 1.2;
        this.game.hud.toast(blocked ? 'RIVAL BLOCKING!' : 'NOT SLIDING!', 'Thread the gate on a slide - keep slip up to bank the pot!');
        this.sound('/assets/audio/kenney-interface-sounds/error_001.ogg', 0.45);
      }
      return;
    }
    const amount = Math.round(this.pot);
    this.chain++; this.pot = 0; this.potFrozen = false; this.rivalGateT = 0; this.gateSlipPeak = 0;
    if (amount >= 1) this.game.bus.emit('cash', { amount, reason: `drift pot gate ${this.idx + 1}` });
    this.game.hud.toast(`POT BANKED - GATE ${this.idx + 1}/${GATES.length}`, amount >= 1 ? `+${amount} dollars${blocked ? ' through the block' : ''} - chain ${this.chain} - build the next pot!` : 'No pot yet - slide near the next gate first');
    this.sound('/assets/audio/kenney-interface-sounds/success_001.ogg', 0.6);
    this.idx++;
    if (this.idx >= GATES.length) this.finish();
  }

  private rivalBank() {
    const total = Math.round(this.pot);
    const rivalShare = Math.floor(total / 2);
    const kept = total - rivalShare;
    this.rivalBanks++; this.pot = kept; this.potFrozen = true; this.rivalGateT = 0; this.gateSlipPeak = 0;
    this.game.hud.toast('RIVAL BANKED HALF THE POT!', total >= 1 ? `Rival took ${rivalShare} dollars - you keep gate ${this.idx + 1} and ${kept} dollars - thread it clean to re-grow the pot` : `Rival threaded gate ${this.idx + 1} first - pot was empty, thread it clean to re-grow it`);
    this.sound('/assets/audio/kenney-interface-sounds/error_001.ogg', 0.55);
  }

  private finish() {
    this.active = false; this.dropRivals(); this.wins++;
    const bonus = this.driftScore >= 200 ? PAY.petty : 0;
    const total = PAY.score + bonus;
    this.game.bus.emit('cash', { amount: total, reason: 'drift takeover complete' });
    this.game.bus.emit('mission', { kind: 'pass', id: 'drift-takeover', text: `All 5 gates threaded - +${total} dollars` });
    this.game.hud.toast('TAKEOVER BANKED!', `All 5 gates - +${total} dollars${bonus ? ' (clean-drift bonus included)' : ''} - wins ${this.wins}`);
    this.sound('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', 0.6);
    this.save();
    this.setHud('');
  }

  private end(ok: boolean, why: string) {
    if (!this.active) return;
    this.active = false; this.dropRivals();
    if (!ok) {
      this.game.bus.emit('mission', { kind: 'fail', id: 'drift-takeover', text: why });
      this.game.hud.toast('TAKEOVER OVER', why);
    }
    this.setHud('');
  }

  private sound(path: string, volume: number) {
    try { (this.game as any).audio?.play(path, { volume }); } catch { /* optional */ }
  }

  private load() { try { const s = JSON.parse(localStorage.getItem('havocbay-drift-takeover') ?? '{}'); this.wins = Number(s.wins) || 0; } catch { /* first run */ } }
  private save() { try { localStorage.setItem('havocbay-drift-takeover', JSON.stringify({ wins: this.wins })); } catch { /* private mode */ } }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const near = Math.hypot(cam.x - CX, cam.z - CZ) < NEAR;
    this.visible = near;
    this.group.visible = near;
    if (!near) { this.setHud(''); return; }
    // Closing sky: banner pulses faster / brighter as the takeover clock runs down.
    const urgency = this.active ? 1 - Math.max(0, this.left) / ROUND_T : 0;
    this.bannerMat.emissiveIntensity = this.active ? 0.8 + urgency * 1.6 + Math.sin(this.game.time * (2 + urgency * 5)) * 0.3 : 0.8 + Math.sin(this.game.time * 2) * 0.25;
    const p = this.game.player.position;
    const inVehicle = !!this.game.player.vehicle;
    const veh = this.game.player.vehicle;

    if (!this.active) {
      this.beam.setVisible(false); this.arrow.setVisible(false);
      for (const h of this.hoops) h.setVisible(this.open());
      this.ring.set(CX, 0.08, CZ, 4.4 + Math.sin(this.game.time * 3) * 0.4);
      this.ring.setColor(this.open() ? 0xff2d78 : 0x5a6a72);
      this.ring.setVisible(true);
      this.blip.x = CX; this.blip.z = CZ; this.blip.color = '#ff2d78'; this.blip.size = 9;
      if (Math.hypot(p.x - CX, p.z - CZ) < 60) this.game.frameBlips.push(this.blip);
      if (!this.game.dead && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 196) {
        (this.game as any).interact?.offer({
          id: 'drift-takeover-start', x: CX, y: 1, z: CZ, r: 14, priority: 4, vehicleOk: true,
          label: this.open() ? `Start drift takeover - 5 gates, finish pays ${PAY.score} dollars` : `Drift Takeover (closed - ${OPEN_H}:00-${CLOSE_H}:00)`,
          act: () => this.start(),
        });
      }
      this.setHud(this.open()
        ? `DRIFT TAKEOVER - shared pot: slide to build it, first to thread a gate banks it, finish ${PAY.score} dollars${this.wins ? ` - wins ${this.wins}` : ''}`
        : `DRIFT TAKEOVER - closed (open ${OPEN_H}:00-${CLOSE_H}:00) - hour ${Math.floor(this.game.gfx.timeOfDay)}:00 - bring a car`);
      return;
    }

    this.left -= dt; this.elapsed += dt;
    if (this.blockedWarnCd > 0) this.blockedWarnCd -= dt;
    if (this.left <= 0) { this.end(false, `Out of time on gate ${this.idx + 1} of ${GATES.length}`); return; }
    if (!this.copsCalled && this.elapsed >= COP_T) {
      this.copsCalled = true;
      if (this.pot > PAY.job) {
        this.heatApplied = true;
        try { this.game.wanted.addHeat(50); } catch { /* wanted not ready */ }
        this.game.hud.toast('POLICE ARRIVING!', 'Pot over the heat line - 0.5 star. Finish the gates!');
        this.sound('/assets/audio/kenney-interface-sounds/error_001.ogg', 0.5);
      } else {
        this.game.hud.toast('QUIET RUN', `Pot under ${PAY.job} dollars - police did not notice. Finish the gates clean`);
      }
    }
    const [gx, gz] = GATES[this.idx];
    const dist = Math.hypot(p.x - gx, p.z - gz);
    // Shared pot: either car sliding near the current gate feeds it.
    const potMult = 1 + this.chain * 0.25;
    if (veh && !veh.destroyed && dist < APPROACH_R && veh.slip > 0.4 && veh.speedKmh > 20) {
      if (!this.potFrozen) this.pot += veh.slip * (6 + veh.speedKmh * 0.18) * potMult * dt;
      this.driftScore += Math.round(veh.slip * dt * 40 * 10) / 10;
      if (veh.slip > this.gateSlipPeak) this.gateSlipPeak = veh.slip;
    }
    if (!this.potFrozen) for (const v of this.rivals) {
      if (!v.destroyed && Math.hypot(v.position.x - gx, v.position.z - gz) < APPROACH_R && v.slip > 0.4 && v.speedKmh > 20) {
        this.pot += v.slip * (6 + v.speedKmh * 0.18) * 0.8 * dt;
      }
    }
    for (let i = 0; i < this.rivals.length; i++) this.driveRival(this.rivals[i], i, dt);
    // Rival race: only while you are closing in, a rival sitting on the gate
    // gets a few seconds of dwell, then it threads first and banks the pot.
    let rivalOnGate = false;
    for (const v of this.rivals) {
      if (!v.destroyed && Math.hypot(v.position.x - gx, v.position.z - gz) < 9) { rivalOnGate = true; break; }
    }
    if (dist < APPROACH_R && rivalOnGate && !this.potFrozen) this.rivalGateT += dt; else this.rivalGateT = 0;
    if (this.rivalGateT > 3.5) {
      for (const v of this.rivals) {
        if (!v.destroyed && Math.hypot(v.position.x - gx, v.position.z - gz) < 5.5 && Math.abs(v.speed) > 4) { this.rivalBank(); break; }
      }
      if (!this.active) return;
      if (this.rivalGateT <= 3.5) return; // a rival banked (idx reset, timer cleared)
    }
    if (dist < GATE_R && veh && !veh.destroyed && Math.abs(veh.speed) > 3) this.bankGate();
    if (!this.active) return; // finish() may have fired

    const pulse = 5.5 + Math.sin(this.game.time * 4) * 0.4;
    this.hoops.forEach((h, i) => {
      h.setVisible(i === this.idx);
      if (i === this.idx) { h.set(gx, 2.4, gz, pulse); h.setColor(this.rivalBlocking(gx, gz) ? 0xff5a3a : 0xff2d78); }
    });
    this.ring.set(gx, 0.08, gz, 3.4 + Math.sin(this.game.time * 4) * 0.35);
    this.ring.setColor(0xff2d78);
    this.ring.setVisible(true);
    this.beam.setTRS(gx, 0, gz, 1.6, 14, 1.6, 0);
    this.beam.setVisible(true);
    this.arrow.set(gx, 3 + Math.sin(this.game.time * 4) * 0.4, gz, 1.4);
    this.arrow.setVisible(true);
    this.blip.x = gx; this.blip.z = gz; this.blip.color = this.rivalBlocking(gx, gz) ? '#ff5a3a' : '#ff2d78'; this.blip.size = 11;
    this.game.frameBlips.push(this.blip);
    const mins = Math.floor(Math.max(0, this.left) / 60), secs = Math.floor(Math.max(0, this.left) % 60);
    this.setHud(`POT ${Math.round(this.pot)} - GATE ${this.idx + 1}/${GATES.length} ${Math.round(dist)}m - ${mins}:${String(secs).padStart(2, '0')} - chain ${this.chain}${this.potFrozen ? ' - POT FROZEN, THREAD CLEAN' : ''}${this.heatApplied ? ' - POLICE HERE' : ''}${inVehicle ? '' : ' - GET BACK IN A CAR'}`);
  }

  busy(): boolean { return this.active; }

  debug() {
    return {
      active: this.active, visible: this.visible, gate: this.active ? this.idx + 1 : 0,
      timeLeft: Math.max(0, Math.round(this.left * 10) / 10), driftScore: Math.round(this.driftScore),
      pot: Math.round(this.pot), chain: this.chain, rivalBanks: this.rivalBanks, potFrozen: this.potFrozen,
      slipPeak: Math.round(this.gateSlipPeak * 100) / 100, rivals: this.rivals.length,
      copsCalled: this.copsCalled, heatApplied: this.heatApplied, open: this.open(), wins: this.wins, x: CX, z: CZ,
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
    try { for (const h of this.hoops) h.remove(); this.cones.dispose(); this.ring.remove(); this.beam.remove(); this.arrow.remove(); } catch { /* already gone */ }
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.bannerMat.dispose();
    delete (this.game as any).driftTakeover;
  }
}

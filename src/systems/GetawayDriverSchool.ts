/**
 * S789 - Getaway Driver School: wheel time, clean exits.
 * At the safehouse garage (properties.respawnPoint, else the HeistPlanner
 * board, else fallback (-41, -205)) a hold-free interact.offer in your own
 * vehicle starts a 3-minute getaway drill: 5 exit gates in order, each a
 * hold-1s offer while driving through the blip. Each gate pays PAY.petty.
 * A patrol car (35% per gate, forced on gate 3) blocks the exit: hold 1s to
 * slip past or lose the gate when the 12s window lapses. A clean exit
 * (20% per gate, no patrol) pays double. Clearing all 5 pays PAY.score.
 * HeistPlanner / DrivingAcademy are read only through game.feature(...)?.:
 * planner board helps locate the garage, academy passes add up to 30s.
 * One blip, one patrol car, skip when on foot.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';
import { mats } from '../render/Mats';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';

const FALLBACK = { x: -41, z: -205 };
const ROUND_SECONDS = 180;
const NEAR = 340;
const BLOCK_WINDOW = 12;
const GATE_OFFSETS: { dx: number; dz: number }[] = [
  { dx: 0, dz: 41 }, { dx: 18, dz: 82 }, { dx: -18, dz: 123 }, { dx: 18, dz: 164 }, { dx: 0, dz: 205 },
];
const STORE_KEY = 'havocbay-getaway-driver-school';

interface Gate { x: number; z: number; y: number }

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.attributes.position.count;
  const c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  return g;
}
function box(list: THREE.BufferGeometry[], w: number, h: number, d: number, x: number, y: number, z: number, hex: number) {
  const g = new THREE.BoxGeometry(w, h, d); g.translate(x, y, z); list.push(tint(g.toNonIndexed(), hex));
}

export class GetawayDriverSchool implements System {
  static anchor = { x: FALLBACK.x, z: FALLBACK.z, r: 130 };
  private group = new THREE.Group();
  private hoops!: InstBatch;
  private beam!: InstHandle;
  private padRing!: InstHandle;
  private blip: Blip = { x: FALLBACK.x, z: FALLBACK.z, color: '#ffd23f', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private home = { ...FALLBACK };
  private homeAcc = 0;
  private gates: Gate[] = [];
  private idx = 0;
  private timeLeft = 0;
  private cleared = 0;
  private missed = 0;
  private slips = 0;
  private cleans = 0;
  private kind: 'normal' | 'blocked' | 'clean' = 'normal';
  private blockLeft = 0;
  private drillCar: Vehicle | null = null;
  private patrol: Vehicle | null = null;
  private outT = 0;
  private drills = 0;
  private tmpM = new THREE.Matrix4();
  private tmpC = new THREE.Color();

  constructor(private game: Game) {
    (game as any).getawayDriverSchool = this;
    this.group.name = 'getaway-driver-school';
    this.game.gfx.scene.add(this.group);
    this.load();
    this.refreshHome();
    this.buildPad();
    this.hoops = inst.batch('hoop', GATE_OFFSETS.length, {
      owner: this.group, base: new THREE.Matrix4().makeScale(3.2, 3.2, 3.2), color: 0x6a7078,
    });
    this.hoops.visible = false;
    this.beam = inst.add('beam', { x: FALLBACK.x, y: 0, z: FALLBACK.z, sx: 1.6, sy: 16, sz: 1.6, color: 0xffd23f, owner: this.group, visible: false });
    this.padRing = inst.add('ring', { x: FALLBACK.x, y: 0.06, z: FALLBACK.z, scale: 4, color: 0xffd23f, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffe9a8;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.endDrill(false, 'You went down mid-drill'); });
    try {
      const phone = (this.game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'getaway', name: 'GETAWAY', glyph: 'G', bg: '#7a1f1f',
        rows: () => [
          { t: 'Getaway Drill', s: this.active ? `Gate ${this.idx + 1}/5 - ${Math.ceil(this.timeLeft)}s left` : `5 gates in 3 minutes, finish pays ${PAY.score} dollars`, c: '#ffd23f' },
          { t: 'Start a drill', s: this.active ? 'Drill live' : `Drive to the safehouse garage, each gate ${PAY.petty} dollars`, act: () => this.startDrill() },
        ],
      });
    } catch { /* phone optional */ }
  }

  busy(): boolean { return this.active; }

  debug() {
    return {
      active: this.active, visible: this.group.visible, gate: this.active ? this.idx + 1 : 0,
      cleared: this.cleared, missed: this.missed, slips: this.slips, cleans: this.cleans,
      kind: this.kind, blocked: this.kind === 'blocked', timeLeft: Math.max(0, Math.round(this.timeLeft * 10) / 10),
      drills: this.drills, patrol: !!this.patrol, home: { x: Math.round(this.home.x), z: Math.round(this.home.z) },
      planner: !!this.game.feature('HeistPlanner'), academy: !!this.game.feature('DrivingAcademy'),
      x: FALLBACK.x, z: FALLBACK.z,
    };
  }

  private load() {
    try { const s = JSON.parse(localStorage.getItem(STORE_KEY) ?? '{}'); this.drills = Math.max(0, Number(s.drills) || 0); } catch { /* first run */ }
  }
  private save() {
    try { localStorage.setItem(STORE_KEY, JSON.stringify({ drills: this.drills })); } catch { /* private mode */ }
  }

  private ground(x: number, z: number) {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* flat */ }
    return 0;
  }

  private refreshHome() {
    try {
      const p = (this.game as any).properties?.respawnPoint?.() as { x?: number; z?: number } | null | undefined;
      if (p && typeof p.x === 'number' && typeof p.z === 'number') { this.home = { x: p.x, z: p.z }; return; }
    } catch { /* fall through */ }
    try {
      const d = this.game.feature('HeistPlanner')?.debug?.() as { board?: { x?: number; z?: number } } | undefined;
      if (d?.board && typeof d.board.x === 'number' && typeof d.board.z === 'number') { this.home = { x: d.board.x, z: d.board.z }; return; }
    } catch { /* fall through */ }
    this.home = { ...FALLBACK };
  }

  private academyBonus(): number {
    try {
      const d = this.game.feature('DrivingAcademy')?.debug?.() as { passes?: number; active?: boolean } | undefined;
      if (d?.active) return 0;
      return Math.min(30, Math.max(0, Number(d?.passes) || 0) * 10);
    } catch { return 0; }
  }

  private buildPad() {
    const y = this.ground(FALLBACK.x, FALLBACK.z);
    const p: THREE.BufferGeometry[] = [];
    box(p, 12, 0.3, 12, FALLBACK.x, y - 0.15, FALLBACK.z, 0x8d929b);
    box(p, 12.4, 0.08, 12.4, FALLBACK.x, y + 0.02, FALLBACK.z, 0xc2c6cd);
    box(p, 10, 0.08, 0.8, FALLBACK.x, y + 0.08, FALLBACK.z - 5, 0xffffff);
    box(p, 0.22, 3.4, 0.22, FALLBACK.x - 3.5, y + 1.7, FALLBACK.z - 5, 0x3a3f4a);
    box(p, 0.22, 3.4, 0.22, FALLBACK.x + 3.5, y + 1.7, FALLBACK.z - 5, 0x3a3f4a);
    box(p, 8, 0.5, 0.3, FALLBACK.x, y + 3.5, FALLBACK.z - 5, 0xffc93c);
    box(p, 8.4, 0.6, 0.5, FALLBACK.x, y + 4, FALLBACK.z - 5, 0x1f6f3a);
    for (let i = 0; i < 5; i++) box(p, 0.16, 0.9, 0.16, FALLBACK.x - 5 + i * 2.5, y + 0.45, FALLBACK.z + 4, i % 2 ? 0xffd23f : 0x3a3f4a);
    const geo = mergeGeometries(p, false);
    p.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85 }));
    mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
  }

  private makeGates() {
    this.gates = GATE_OFFSETS.map((o) => {
      const x = this.home.x + o.dx, z = this.home.z + o.dz;
      return { x, z, y: this.ground(x, z) };
    });
  }

  private startDrill() {
    if (this.disposed || this.active || this.game.dead) return;
    const car = this.game.player.vehicle;
    if (!car || car.destroyed) { this.game.hud.toast('GETAWAY DRILL', 'Get into your own vehicle first'); return; }
    const p = this.game.player.position;
    if (Math.hypot(p.x - this.home.x, p.z - this.home.z) > 9) { this.game.hud.toast('GETAWAY DRILL', 'Pull into the safehouse garage first'); return; }
    const bonus = this.academyBonus();
    this.makeGates();
    this.active = true; this.idx = 0; this.cleared = 0; this.missed = 0; this.slips = 0; this.cleans = 0;
    this.timeLeft = ROUND_SECONDS + bonus; this.outT = 0; this.drillCar = car; this.patrol = null;
    this.hoops.visible = true;
    this.game.bus.emit('mission', { kind: 'start', id: 'getaway-driver-school', text: `Getaway drill: 5 exit gates${bonus ? ` (+${bonus}s academy bonus)` : ''}` });
    this.game.hud.toast('GETAWAY DRILL', `5 exit gates in ${Math.ceil(this.timeLeft)}s - each ${PAY.petty} dollars, finish pays ${PAY.score} dollars`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    this.armCurrent();
  }

  private armCurrent() {
    if (this.idx >= this.gates.length) { this.finishDrill(); return; }
    const forced = this.idx === 2;
    this.blockLeft = BLOCK_WINDOW;
    if (forced || Math.random() < 0.35) {
      this.kind = 'blocked';
      this.spawnPatrol();
      this.game.hud.toast('PATROL BLOCK!', 'A patrol car blocks this exit - hold to slip past');
    } else if (Math.random() < 0.2) {
      this.kind = 'clean';
      this.game.hud.toast('CLEAN EXIT!', 'No patrol - this gate pays double');
    } else this.kind = 'normal';
    const g = this.gates[this.idx];
    this.blip.x = g.x; this.blip.z = g.z;
    this.blip.color = this.kind === 'blocked' ? '#ff5050' : this.kind === 'clean' ? '#3cdc5a' : '#ffd23f';
    this.beam.setTRS(g.x, g.y, g.z, 1.8, 16, 1.8);
    this.beam.setColor(this.kind === 'blocked' ? 0xff5050 : this.kind === 'clean' ? 0x3cdc5a : 0xffd23f);
    this.beam.setVisible(true);
    this.refreshHoops();
  }

  private spawnPatrol() {
    this.clearPatrol();
    if (!this.active) return;
    const g = this.gates[this.idx];
    const kind = 'police' in VEHICLE_SPECS ? 'police' : 'sedan';
    try {
      this.patrol = this.game.spawnVehicle(kind, new THREE.Vector3(g.x + 7, g.y + 1.1, g.z + 2), Math.PI / 2, 0x223344);
      this.patrol.input.handbrake = true;
    } catch { this.patrol = null; this.kind = this.kind === 'blocked' ? 'normal' : this.kind; }
  }

  private clearPatrol() {
    if (this.patrol && !this.patrol.destroyed && this.game.player.vehicle !== this.patrol) {
      try { this.game.removeVehicle(this.patrol); } catch { /* already gone */ }
    }
    this.patrol = null;
  }

  private refreshHoops() {
    if (!this.gates.length) return;
    for (let i = 0; i < this.gates.length; i++) {
      const g = this.gates[i];
      this.tmpM.makeTranslation(g.x, g.y + 1.6, g.z);
      this.hoops.setMatrixAt(i, this.tmpM);
      const hex = i < this.idx ? 0x3cdc5a : i === this.idx
        ? (this.kind === 'blocked' ? 0xff5050 : this.kind === 'clean' ? 0x3cdc5a : 0xffd23f)
        : 0x6a7078;
      this.hoops.setColorAt(i, this.tmpC.setHex(hex));
    }
  }

  private slipPast() {
    if (!this.active || this.kind !== 'blocked') return;
    this.clearPatrol();
    this.slips++;
    this.cleared++;
    this.game.bus.emit('cash', { amount: PAY.petty, reason: 'getaway: slipped patrol' });
    try { this.game.wanted.addHeat(25); } catch { /* wanted optional */ }
    this.game.bus.emit('crime', { kind: 'getaway-slip', heat: 25, position: this.game.player.position.clone() });
    this.game.hud.toast(`SLIPPED PAST ${this.cleared}/5`, `Patrol evaded - +${PAY.petty} dollars`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/success_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    this.idx++;
    this.armCurrent();
  }

  private clearGate() {
    if (!this.active || this.kind === 'blocked') return;
    const pay = this.kind === 'clean' ? PAY.petty * 2 : PAY.petty;
    if (this.kind === 'clean') this.cleans++;
    this.cleared++;
    this.game.bus.emit('cash', { amount: pay, reason: `getaway: gate ${this.idx + 1}` });
    this.game.hud.toast(`GATE CLEARED ${this.cleared}/5`, `Exit ${this.idx + 1} - +${pay} dollars${this.kind === 'clean' ? ' (clean exit, double)' : ''}`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/success_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    this.idx++;
    this.armCurrent();
  }

  private loseGate(why: string) {
    this.missed++;
    this.clearPatrol();
    this.game.hud.toast('GATE LOST', `Exit ${this.idx + 1} - ${why}`);
    this.idx++;
    this.armCurrent();
  }

  private finishDrill() {
    if (!this.active) return;
    this.active = false;
    this.hoops.visible = false; this.beam.setVisible(false); this.setHud('');
    if (this.cleared >= GATE_OFFSETS.length) {
      this.drills++; this.save();
      this.game.bus.emit('cash', { amount: PAY.score, reason: 'getaway driver school complete' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'getaway-driver-school', text: `All 5 gates - +${PAY.score} dollars` });
      this.game.hud.toast('DRILL BANKED!', `All 5 gates, ${this.slips} slips, ${this.cleans} clean - +${PAY.score} dollars`);
      try {
        const skills: any = (this.game as any).skills;
        if (skills && typeof skills.award === 'function') skills.award('driving', 5);
      } catch { /* skills optional */ }
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'getaway-driver-school', text: `${this.cleared} of 5 gates` });
      this.game.hud.toast('DRILL OVER', `${this.cleared} of 5 gates, ${this.missed} lost - no score payout`);
    }
    this.drillCar = null;
  }

  private endDrill(passed: boolean, why: string) {
    if (!this.active) return;
    this.active = false;
    this.clearPatrol();
    this.hoops.visible = false; this.beam.setVisible(false); this.setHud('');
    this.game.bus.emit('mission', { kind: passed ? 'pass' : 'fail', id: 'getaway-driver-school', text: why });
    this.game.hud.toast('DRILL OVER', why);
    this.drillCar = null;
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    if (this.disposed || dt <= 0) return;
    this.homeAcc += dt;
    if (this.homeAcc >= 0.5) { this.homeAcc = 0; this.refreshHome(); }
    const cam = this.game.gfx.camera.position;
    const camFar = Math.hypot(cam.x - this.home.x, cam.z - this.home.z) > NEAR;
    if (camFar && !this.active) { this.group.visible = false; this.padRing.setVisible(false); return; }
    this.group.visible = true;
    const p = this.game.player.position;
    if (!this.active) {
      this.padRing.set(this.home.x, this.ground(this.home.x, this.home.z) + 0.06, this.home.z, 4 * (1 + Math.sin(this.game.time * 4) * 0.06));
      this.padRing.setVisible(true);
      this.blip.x = this.home.x; this.blip.z = this.home.z; this.blip.color = '#ffd23f';
      this.game.frameBlips.push(this.blip);
      if (!this.game.dead && this.game.player.vehicle && Math.hypot(p.x - this.home.x, p.z - this.home.z) < 9) {
        (this.game as any).interact?.offer({
          id: 'getaway-driver-school-start', x: this.home.x, y: 1, z: this.home.z, r: 9, priority: 4, vehicleOk: true,
          label: `Start getaway drill - 5 gates, finish pays ${PAY.score} dollars${this.drills ? ` (${this.drills} banked)` : ''}`,
          act: () => this.startDrill(),
        });
      }
      this.setHud('');
      return;
    }
    // active drill: timer, car tracking, current gate
    const car = this.drillCar;
    if (!car || car.destroyed) { this.endDrill(false, 'The drill car was wrecked'); return; }
    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.endDrill(false, `Out of time on gate ${this.idx + 1} of 5`); return; }
    if (this.game.player.vehicle !== car) {
      this.outT += dt;
      if (this.outT > 5) { this.endDrill(false, 'You left the drill car'); return; }
    } else this.outT = 0;
    const gate = this.gates[this.idx];
    if (!gate) { this.finishDrill(); return; }
    if (this.kind === 'blocked') {
      this.blockLeft -= dt;
      if (this.blockLeft <= 0) { this.loseGate('the patrol held the exit'); return; }
    }
    this.game.frameBlips.push(this.blip);
    this.beam.setTRS(gate.x, gate.y, gate.z, 1.8 + Math.sin(this.game.time * 5) * 0.3, 16, 1.8 + Math.sin(this.game.time * 5) * 0.3);
    this.refreshHoops();
    const dist = Math.hypot(p.x - gate.x, p.z - gate.z);
    if (this.game.player.vehicle === car && !this.game.dead && dist < 9) {
      if (this.kind === 'blocked') {
        (this.game as any).interact?.offer({
          id: 'getaway-driver-school-slip', x: gate.x, y: 1.2, z: gate.z, r: 9, priority: 7, hold: 1, vehicleOk: true,
          label: `Slip past the patrol - gate ${this.idx + 1}/5 - hold to work, +${PAY.petty} dollars, ${Math.ceil(this.blockLeft)}s left`,
          act: () => this.slipPast(),
        });
      } else {
        (this.game as any).interact?.offer({
          id: 'getaway-driver-school-gate', x: gate.x, y: 1.2, z: gate.z, r: 9, priority: 6, hold: 1, vehicleOk: true,
          label: `Clear exit gate ${this.idx + 1}/5 - hold to work, +${this.kind === 'clean' ? PAY.petty * 2 : PAY.petty} dollars${this.kind === 'clean' ? ' (clean exit, double)' : ''}`,
          act: () => this.clearGate(),
        });
      }
    }
    const mins = Math.floor(Math.max(0, this.timeLeft) / 60), secs = Math.floor(Math.max(0, this.timeLeft) % 60);
    this.setHud(this.kind === 'blocked'
      ? `PATROL BLOCK - GATE ${this.idx + 1}/5 - SLIP PAST - ${Math.ceil(this.blockLeft)}s - ${this.cleared}/5 cleared - ${mins}:${String(secs).padStart(2, '0')} left`
      : `${this.kind === 'clean' ? 'CLEAN EXIT (DOUBLE PAY) - ' : ''}EXIT GATE ${this.idx + 1}/5 - ${this.cleared}/5 cleared - ${mins}:${String(secs).padStart(2, '0')} left - ${Math.round(dist)}m away`);
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.clearPatrol();
    try { this.hoops.dispose(); this.beam.remove(); this.padRing.remove(); } catch { /* already gone */ }
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).getawayDriverSchool;
  }
}

import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { prop } from '../render/PropInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';

const START = { x: -44, z: -58 };
const GATES = [
  { x: -50, z: -48 },
  { x: -38, z: -38 },
  { x: -50, z: -28 },
];
const LOOP = [
  { x: -58, z: -18 },
  { x: -30, z: -18 },
  { x: -30, z: -62 },
  { x: -58, z: -62 },
  { x: START.x, z: START.z },
];
const CONES = [
  { x: -55.2, z: -48 }, { x: -44.8, z: -48 },
  { x: -43.2, z: -38 }, { x: -32.8, z: -38 },
  { x: -55.2, z: -28 }, { x: -44.8, z: -28 },
  { x: -62, z: -14 }, { x: -26, z: -14 },
  { x: -26, z: -66 }, { x: -62, z: -66 },
];
const SLALOM_T = 180;
const LOOP_T = 60;
const NEAR = 300;
const STORE_KEY = 'havocbay-academy-pro';
const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _p = new THREE.Vector3();
const _s = new THREE.Vector3();
const _c = new THREE.Color();

export class DrivingAcademyPro implements System {
  static anchor = { x: -44, z: -41, r: 45 };
  private group = new THREE.Group();
  private rings!: InstBatch;
  private cones!: InstBatch;
  private startRing!: InstHandle;
  private blip: Blip = { x: START.x, z: START.z, color: '#35e0ff', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private phase: 'slalom' | 'loop' = 'slalom';
  private gate = 0;
  private loopIdx = 0;
  private timeLeft = 0;
  private prevZ = 0;
  private outT = 0;
  private car: Vehicle | null = null;
  private coneDown: boolean[] = [];
  private wide = 0;
  private hits = 0;
  private bestGrade = '';
  private passes = 0;

  constructor(private game: Game) {
    (game as any).drivingAcademyPro = this;
    this.group.name = 'driving-academy-pro';
    this.load();
    this.buildDressing();
    this.rings = inst.batch('ring', GATES.length + LOOP.length, {
      owner: this.group, base: new THREE.Matrix4().makeScale(3.2, 3.2, 3.2), color: 0x35e0ff,
    });
    this.cones = inst.batch(prop('coneUnit'), CONES.length, {
      owner: this.group, base: new THREE.Matrix4().makeScale(0.38, 0.8, 0.38), color: 0xff6a00,
    });
    this.startRing = inst.add('ring', { x: START.x, y: 0.06, z: START.z, scale: 3, color: 0x35e0ff, owner: this.group });
    this.refreshAll(this.game.time);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#9df0ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    this.setHud('');
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'academypro', name: 'PRO EXAM', glyph: 'P', bg: '#0f6f8f',
        rows: () => [
          { t: 'Driving Academy Pro', s: this.active ? `Exam running - ${this.phase} · ${Math.ceil(this.timeLeft)}s` : `3 slalom gates + 60 s night loop${this.bestGrade ? ` · best ${this.bestGrade}` : ''}`, c: '#35e0ff' },
          { t: 'Start the Pro exam', s: `${PAY.score} dollars if perfect, ${PAY.job} dollars to pass`, act: () => this.startExam() },
        ],
      });
    } catch { /* phone optional */ }
  }

  busy(): boolean { return this.active; }

  debug() {
    return { active: this.active, visible: this.group.visible, phase: this.phase, gate: this.gate, loop: this.loopIdx, timeLeft: Math.ceil(this.timeLeft), hits: this.hits, wide: this.wide, passes: this.passes, bestGrade: this.bestGrade };
  }

  private load() {
    try { const s = JSON.parse(localStorage.getItem(STORE_KEY) ?? '{}'); this.passes = Math.max(0, Number(s.passes) || 0); this.bestGrade = typeof s.grade === 'string' ? s.grade : ''; } catch { /* first run */ }
  }
  private save() {
    try { localStorage.setItem(STORE_KEY, JSON.stringify({ passes: this.passes, grade: this.bestGrade })); } catch { /* private mode */ }
  }

  private buildDressing() {
    props.add(this.group, 'sign', { x: -58, z: -54, rotY: Math.PI / 2, text: 'PRO\nEXAM', color: 0x35e0ff });
    props.add(this.group, 'floodlight', { x: -63, z: -66, rotY: Math.PI / 2, color: 0x9df0ff });
    props.add(this.group, 'floodlight', { x: -26, z: -14, rotY: -Math.PI / 2, color: 0x9df0ff });
    props.add(this.group, 'lamp', { x: -58, z: -58, color: 0xffd23f });
    props.add(this.group, 'lamp', { x: -30, z: -58, color: 0xffd23f });
    props.add(this.group, 'tyres', { x: -55, z: -63, rotY: 0.4, color: 0x35e0ff });
    props.add(this.group, 'barrier', { x: -63, z: -41, rotY: Math.PI / 2, color: 0x35e0ff });
    props.add(this.group, 'barrier', { x: -25, z: -41, rotY: -Math.PI / 2, color: 0x35e0ff });
    props.add(this.group, 'crates', { x: -30, z: -64, rotY: -0.3, color: 0x8a6a40 });
  }

  private refreshAll(t: number) {
    for (let i = 0; i < GATES.length; i++) {
      const on = this.active && this.phase === 'slalom' && i === this.gate;
      _q.identity(); _p.set(GATES[i].x, 0.06, GATES[i].z);
      _s.setScalar(on ? 1 + Math.sin(t * 6) * 0.12 : 1);
      _m.compose(_p, _q, _s);
      this.rings.setMatrixAt(i, _m);
      _c.setHex(i < this.gate ? 0x3cdc5a : on ? 0x35e0ff : 0x2a6f86);
      this.rings.setColorAt(i, _c);
    }
    for (let i = 0; i < LOOP.length; i++) {
      const on = this.active && this.phase === 'loop' && i === this.loopIdx;
      _q.identity(); _p.set(LOOP[i].x, 0.06, LOOP[i].z);
      _s.setScalar(on ? 1 + Math.sin(t * 6) * 0.12 : 1);
      _m.compose(_p, _q, _s);
      this.rings.setMatrixAt(GATES.length + i, _m);
      _c.setHex(i < this.loopIdx ? 0x3cdc5a : on ? 0xffd23f : 0x8a6a00);
      this.rings.setColorAt(GATES.length + i, _c);
    }
    this.rings.visible = this.active;
    for (let i = 0; i < CONES.length; i++) {
      const down = this.coneDown[i] === true;
      _q.identity(); _p.set(CONES[i].x, 0, CONES[i].z);
      _s.setScalar(down ? 0.01 : 1);
      _m.compose(_p, _q, _s);
      this.cones.setMatrixAt(i, _m);
      _c.setHex(down ? 0xff2244 : 0xff6a00);
      this.cones.setColorAt(i, _c);
    }
    this.cones.visible = this.active;
  }

  private startExam() {
    if (this.active || this.game.dead) return;
    const other = this.game.feature<{ debug(): { active?: boolean } }>('DrivingAcademy');
    if (other && other.debug().active) { this.game.hud.toast('ACADEMY BUSY', 'Finish the standard test first'); return; }
    const kind = (['sedan', 'hatchback-sports', 'sports', 'van'] as const).find((k) => k in VEHICLE_SPECS) ?? 'sedan';
    let car: Vehicle | null = null;
    try { car = this.game.spawnVehicle(kind, new THREE.Vector3(START.x, 1.1, START.z), 0, 0x35e0ff); } catch { car = null; }
    if (!car || car.destroyed) { this.game.hud.toast('NO EXAM CAR', 'Step back and try again'); return; }
    this.car = car;
    this.active = true;
    this.phase = 'slalom';
    this.gate = 0;
    this.loopIdx = 0;
    this.timeLeft = SLALOM_T;
    this.prevZ = car.position.z;
    this.outT = 0;
    this.wide = 0;
    this.hits = 0;
    this.coneDown = CONES.map(() => false);
    this.refreshAll(this.game.time);
    this.game.bus.emit('mission', { kind: 'start', id: 'driving-academy-pro', text: 'Pro exam: slalom, then the 60 s night loop' });
    this.game.hud.toast('PRO EXAM', 'Weave through 3 gates, then loop the rectangle in 60 s. Cones cost 10 s.');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5 });
  }

  private endExam(passed: boolean, reason: string) {
    if (!this.active) return;
    this.active = false;
    this.game.bus.emit('mission', { kind: passed ? 'pass' : 'fail', id: 'driving-academy-pro' });
    if (passed) {
      const perfect = this.hits === 0 && this.wide === 0;
      const grade = perfect ? 'PERFECT' : this.hits === 0 ? 'CLEAN' : 'PASS';
      this.passes++;
      if (perfect || !this.bestGrade) this.bestGrade = grade;
      else if (grade === 'CLEAN' && this.bestGrade === 'PASS') this.bestGrade = grade;
      this.save();
      this.awardDriving(perfect ? 15 : this.hits === 0 ? 10 : 5);
      const pay = perfect ? PAY.score : PAY.job;
      this.game.bus.emit('cash', { amount: pay, reason: `Driving Academy Pro ${grade}` });
      this.game.hud.toast(`PRO EXAM: ${grade}`, `+${pay} dollars, driving skill up. Passes: ${this.passes}`);
    } else {
      this.game.hud.toast('PRO EXAM FAILED', reason);
    }
    this.setHud('');
    this.refreshAll(this.game.time);
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) {
      try { this.game.removeVehicle(this.car); } catch { /* already gone */ }
    }
    this.car = null;
  }

  private awardDriving(n: number) {
    const skills: any = (this.game as any).skills;
    if (!skills) return;
    try { skills.award('driving', n); return; } catch { /* fall through */ }
    if (typeof skills.driving === 'number') { try { skills.driving = Math.min(100, skills.driving + n); } catch { /* not ready */ } }
  }

  private step(dt: number) {
    const car = this.car;
    if (!car || car.destroyed) { this.endExam(false, 'The exam car was wrecked'); return; }
    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.endExam(false, this.phase === 'slalom' ? 'Slalom time is up' : 'The night loop ran out of time'); return; }
    if (this.game.player.vehicle !== car) {
      this.outT += dt;
      if (this.outT > 6) { this.endExam(false, 'You left the exam car'); return; }
    } else this.outT = 0;
    const p = car.position;
    for (let i = 0; i < CONES.length; i++) {
      if (this.coneDown[i]) continue;
      const dx = p.x - CONES[i].x, dz = p.z - CONES[i].z;
      if (dx * dx + dz * dz < 1) {
        this.coneDown[i] = true;
        this.hits++;
        this.timeLeft = Math.max(1, this.timeLeft - 10);
        this.game.hud.toast('CONE DOWN', `-10 s. ${this.hits} cone${this.hits === 1 ? '' : 's'} hit`);
        this.refreshAll(this.game.time);
      }
    }
    if (this.phase === 'slalom') {
      const g = GATES[this.gate];
      if ((this.prevZ - g.z) * (p.z - g.z) < 0) {
        if (Math.abs(p.x - g.x) <= 3.2) {
          this.game.hud.toast(`GATE ${this.gate + 1} CLEAN`, `+${PAY.petty} dollars`);
          this.game.bus.emit('cash', { amount: PAY.petty, reason: 'Academy Pro clean gate' });
        } else {
          this.wide++;
          this.game.hud.toast(`GATE ${this.gate + 1} WIDE`, 'Thread the ring next time');
        }
        this.gate++;
        if (this.gate >= GATES.length) {
          this.phase = 'loop';
          this.timeLeft = LOOP_T;
          this.game.hud.toast('NIGHT LOOP', '60 seconds: hit all 5 blue rings, headlights on at night');
        }
        this.refreshAll(this.game.time);
      }
    } else {
      const t = LOOP[this.loopIdx];
      if (Math.hypot(p.x - t.x, p.z - t.z) < 4.5) {
        this.loopIdx++;
        if (this.loopIdx >= LOOP.length) { this.endExam(true, ''); return; }
        this.game.hud.toast(`LOOP RING ${this.loopIdx}/5`, `${Math.ceil(this.timeLeft)} s left`);
        this.refreshAll(this.game.time);
      }
    }
    this.prevZ = p.z;
    const tgt = this.phase === 'slalom' ? GATES[this.gate] : LOOP[this.loopIdx];
    if (tgt) { this.blip.x = tgt.x; this.blip.z = tgt.z; this.game.frameBlips.push(this.blip); }
    this.startRing.setVisible(false);
    const secs = Math.max(0, Math.ceil(this.timeLeft));
    this.setHud(this.phase === 'slalom'
      ? `PRO EXAM  Gate ${Math.min(this.gate + 1, 3)}/3  ·  ${secs}s left`
      : `NIGHT LOOP  Ring ${this.loopIdx + 1}/5  ·  ${secs}s left`);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    if (dt <= 0 || this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const near = Math.hypot(cam.x + 44, cam.z + 41) < NEAR;
    this.group.visible = near || this.active;
    if (!near && !this.active) return;
    if (this.active) { this.step(dt); return; }
    this.refreshAll(this.game.time);
    this.startRing.setVisible(true);
    this.startRing.set(START.x, 0.06, START.z, 3 + Math.sin(this.game.time * 4) * 0.25);
    this.blip.x = START.x; this.blip.z = START.z; this.game.frameBlips.push(this.blip);
    const p = this.game.player.position;
    if (!this.game.player.vehicle && !this.game.dead && Math.hypot(p.x - START.x, p.z - START.z) < 7) {
      (this.game as any).interact?.offer({
        id: 'driving-academy-pro', x: START.x, y: 1, z: START.z, r: 7, priority: 3,
        label: `Take the Pro exam${this.passes ? ` (${this.passes} passed)` : ''} - ${PAY.score} dollars if perfect`,
        act: () => this.startExam(),
      });
    }
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) {
      try { this.game.removeVehicle(this.car); } catch { /* already gone */ }
    }
    this.car = null;
    this.rings?.dispose();
    this.cones?.dispose();
    this.startRing?.remove();
    this.hud?.remove();
    this.hud = null;
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    delete (this.game as any).drivingAcademyPro;
  }
}

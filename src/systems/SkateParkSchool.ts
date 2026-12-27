/**
 * S728 - Skate Park Trick School. A 3-minute coaching lesson at the (82, 82)
 * fallback lot (the Crown Heights park in src/world/SkatePark.ts has no public
 * ramp API, so this builds its own four training ramps and only probes the
 * original park with `?.`): coach 4 ramps in order, each hold-to-work pays
 * PAY.petty. Each ramp keeps its own skill (0..3, saved): a clean attempt
 * raises it, a dust-off recovery raises it, an unrecovered bail lowers it,
 * and the bail chance falls 40% -> 30% -> 20% -> 10% as skill rises. A bail
 * stays on the same ramp to retry - practice pays, luck does not. A perfect
 * trick pays double, finishing all four pays PAY.job. One blip, one student
 * ped. Phone tier: every action is an interact offer.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = 82, CZ = 82;
const DESK_X = 70, DESK_Z = 70;
const NEAR = 280;
const LESSON = 180;
const BAIL_WINDOW = 15;
const MAX_SKILL = 3; // skill 0..3 -> bail chance 40, 30, 20, 10
const SKILL_KEY = 'havocbay-skate-park-school';
const RAMPS: { name: string; trick: string; x: number; z: number; ry: number; color: number }[] = [
  { name: 'OLLIE PAD', trick: 'ollie', x: CX - 10, z: CZ, ry: Math.PI / 2, color: 0xffd23f },
  { name: 'THE BANK', trick: 'bank turn', x: CX, z: CZ - 10, ry: Math.PI, color: 0x3cdc5a },
  { name: 'QUARTER', trick: 'quarter drop', x: CX + 10, z: CZ, ry: -Math.PI / 2, color: 0xff7a1a },
  { name: 'RAIL RUN', trick: 'rail ollie', x: CX, z: CZ + 10, ry: 0, color: 0x26c6d9 },
];

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count;
  const c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
function part(g: THREE.BufferGeometry, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0, hex = 0xffffff): THREE.BufferGeometry {
  g.rotateX(rx); g.rotateY(ry); g.rotateZ(rz); g.translate(x, y, z);
  return tint(g.toNonIndexed(), hex);
}

export class SkateParkSchool implements System {
  static anchor = { x: CX, z: CZ, r: 70 };
  private group = new THREE.Group();
  private readonly set = new THREE.Group();
  private rings: InstHandle[] = [];
  private deskRing!: InstHandle;
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 8 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private live = false;
  private idx = 0;
  private left = 0;
  private bail = false;
  private bailT = 0;
  private earned = 0;
  private lessons = 0;
  private skill: number[] = [0, 0, 0, 0]; // per ramp, persists across lessons (R13)
  private student: CharacterModel | null = null;
  private tx = CX; private tz = CZ;
  private moving = false;

  constructor(private game: Game) {
    (game as any).skateParkSchool = this;
    this.group.name = 'skate-park-school';
    this.group.userData.noBatch = true;
    this.game.gfx.scene.add(this.group);
    this.group.add(this.set);
    this.buildKit();
    this.deskRing = inst.add('ring', { x: DESK_X, y: 0.06, z: DESK_Z, scale: 2.2, color: 0xffd23f, owner: this.group });
    for (const r of RAMPS) this.rings.push(inst.add('ring', { x: r.x, y: 0.06, z: r.z, scale: 3, color: r.color, owner: this.set, visible: false }));
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.endLesson(false, 'You went down'); });
    this.loadSkill();
    this.set.visible = false;
  }

  private bailChance(i: number): number {
    const s = i >= 0 && i < this.skill.length ? this.skill[i] : 0;
    return Math.max(10, 40 - s * 10);
  }
  private loadSkill() {
    try {
      const s = JSON.parse(localStorage.getItem(SKILL_KEY) ?? '{}');
      if (Array.isArray(s.skill)) for (let i = 0; i < RAMPS.length && i < s.skill.length; i++) this.skill[i] = Math.max(0, Math.min(MAX_SKILL, Math.floor(Number(s.skill[i]) || 0)));
    } catch { /* first run */ }
  }
  private saveSkill() {
    try { localStorage.setItem(SKILL_KEY, JSON.stringify({ skill: this.skill })); } catch { /* private mode */ }
  }

  private buildKit() {
    const parts: THREE.BufferGeometry[] = [];
    parts.push(part(new THREE.BoxGeometry(3.4, 1.1, 1.4), CX, 0.55, CZ, 0, 0, 0, 0xff7a1a)); // coach desk
    parts.push(part(new THREE.BoxGeometry(3.6, 0.12, 0.12), CX, 1.35, CZ - 0.7, 0, 0, 0, 0x333845));
    for (const r of RAMPS) {
      const alongX = Math.abs(r.ry) === Math.PI / 2;
      parts.push(part(new THREE.BoxGeometry(alongX ? 6 : 4, 0.22, alongX ? 4 : 6), r.x, 0.45, r.z, 0, 0, 0, 0x7f7f86));
      parts.push(part(new THREE.BoxGeometry(alongX ? 5 : 4, 0.9, alongX ? 4 : 0.3), r.x, 0.45, r.z, 0, 0, 0, 0x6a6f7a));
      // sloped face: a tilted slab on the approach side
      const sx = r.x - Math.sin(r.ry) * 2.6, sz = r.z - Math.cos(r.ry) * 2.6;
      parts.push(part(new THREE.BoxGeometry(alongX ? 5.4 : 0.25, 0.18, alongX ? 0.25 : 5.4), sx, 0.55, sz, alongX ? 0 : -0.42, 0, alongX ? 0.42 : 0, 0x9a9aa0));
      parts.push(part(new THREE.CylinderGeometry(0.07, 0.07, 4, 8), r.x + Math.sin(r.ry) * 2.2, 1.05, r.z + Math.cos(r.ry) * 2.2, 0, 0, Math.PI / 2, 0xd8d8dc));
    }
    // sign: TRICK SCHOOL board on two posts
    parts.push(part(new THREE.BoxGeometry(4.6, 1.1, 0.15), CX, 2.3, CZ - 5.4, 0, 0, 0, 0xffd23f));
    parts.push(part(new THREE.BoxGeometry(0.14, 2.4, 0.14), CX - 2, 1.2, CZ - 5.4, 0, 0, 0, 0x333845));
    parts.push(part(new THREE.BoxGeometry(0.14, 2.4, 0.14), CX + 2, 1.2, CZ - 5.4, 0, 0, 0, 0x333845));
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.9 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    this.set.add(mesh);
  }

  private spawnStudent() {
    if (this.student) return;
    const m = new CharacterModel(MODELS[(Math.random() * 2) | 0 ? 'woman' : 'man']);
    m.applyLook(randomLook('casual', Math.random() < 0.5, Math.random));
    m.object.position.set(this.tx, 0, this.tz);
    m.object.rotation.y = Math.PI / 2;
    m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
    this.set.add(m.object);
    this.student = m;
  }
  private dropStudent() {
    if (this.student) { this.set.remove(this.student.object); this.student = null; }
  }

  private startLesson() {
    this.set.visible = true;
    if (this.live || this.game.dead || this.game.player.vehicle) { this.set.visible = false; return; }
    const park: any = this.game.feature?.('SkatePark');
    if (park && typeof park.debug === 'function') {
      try { if (park.debug()?.riding) { this.set.visible = false; this.game.hud.toast('SKATE PARK BUSY', 'Hop off the board first, then take a lesson'); return; } } catch { /* probe only */ }
    }
    this.live = true; this.idx = 0; this.left = LESSON; this.bail = false; this.earned = 0;
    this.tx = RAMPS[0].x; this.tz = RAMPS[0].z; this.moving = false;
    this.spawnStudent();
    this.game.bus.emit('mission', { kind: 'start', id: 'skate-park-school', text: 'Trick School: coach 4 ramps in 3 minutes' });
    this.game.hud.toast('TRICK SCHOOL', 'Coach all 4 ramps in 3 minutes - hold to work at each ramp');
  }

  private resolveTrick() {
    const r = RAMPS[this.idx];
    // Clean attempt: practice pays - skill up (checked on attempt only),
    // so the next try at this ramp bails less and lands perfects more often.
    const perfect = Math.random() < 0.2 + this.skill[this.idx] * 0.1;
    this.skill[this.idx] = Math.min(MAX_SKILL, this.skill[this.idx] + 1);
    this.saveSkill();
    const pay = perfect ? PAY.petty * 2 : PAY.petty;
    this.earned += pay;
    this.game.bus.emit('cash', { amount: pay, reason: 'Skate Park Trick School' });
    this.game.hud.toast(perfect ? 'PERFECT TRICK!' : `${r.trick.toUpperCase()} LANDED`, `${r.name} - +${pay} dollars${perfect ? ' (double)' : ''}`);
    const sk: any = (this.game as any).skills;
    try { sk?.award?.('stamina', 1); } catch { /* award is private in Skills: toast only */ }
    if (!sk || typeof sk.award !== 'function') this.game.hud.toast('STAMINA UP', 'Coaching burns energy - stamina rising');
    this.advance();
  }

  private advance() {
    this.bail = false;
    this.idx++;
    if (this.idx >= RAMPS.length) { this.endLesson(true, 'All four tricks coached'); return; }
    this.tx = RAMPS[this.idx].x; this.tz = RAMPS[this.idx].z;
    this.moving = true;
  }

  private endLesson(done: boolean, why: string) {
    if (!this.live) return;
    this.set.visible = false;
    this.live = false; this.bail = false; this.dropStudent();
    if (done) {
      this.lessons++;
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'Trick School lesson complete' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'skate-park-school' });
      this.game.hud.toast('LESSON COMPLETE', `All 4 ramps - +${PAY.job} dollars job payout`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'skate-park-school' });
      this.game.hud.toast('LESSON OVER', `${why} - kept ${this.earned} dollars`);
    }
    this.setHud('');
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private updateStudent(dt: number) {
    const m = this.student; if (!m) return;
    const o = m.object;
    if (this.moving) {
      const dx = this.tx - o.position.x, dz = this.tz - o.position.z, d = Math.hypot(dx, dz);
      if (d < 0.4) { this.moving = false; if (!this.bail) m.play('idle', 0.15); }
      else {
        const step = Math.min(d, 4.2 * dt);
        o.position.x += (dx / d) * step; o.position.z += (dz / d) * step;
        o.rotation.y = Math.atan2(dx, dz);
        m.play('walk', 0.1);
      }
    }
    if (this.bail) { m.play('fall', 0.1); o.rotation.z = 0.5; }
    else if (!this.moving) o.rotation.z = 0;
    m.update(dt);
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const near = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < NEAR * NEAR;
    this.group.visible = near;
    this.deskRing.setVisible(near && !this.live);
    if (!near) { this.setHud(''); return; }
    const p = this.game.player.position;
    const pp = this.game.player;
    if (!this.live) {
      if (!pp.vehicle && !this.game.dead && (p.x - DESK_X) ** 2 + (p.z - DESK_Z) ** 2 < 36) {
        (this.game as any).interact?.offer({ id: 'skate-school-start', x: DESK_X, y: 1, z: DESK_Z, r: 4, priority: 4,
          label: 'Start Trick School lesson - 4 ramps, 3 minutes', act: () => this.startLesson() });
      }
      return; // idle: no per-frame work beyond the offer
    }
    this.left -= dt;
    if (this.left <= 0) { this.endLesson(false, 'Time ran out'); return; }
    if (this.bail) {
      this.bailT -= dt;
      if (this.bailT <= 0) {
        // Unrecovered bail: skill down, ramp lost - the cost of rushing.
        this.skill[this.idx] = Math.max(0, this.skill[this.idx] - 1);
        this.saveSkill();
        this.game.hud.toast('BAIL LOST', `${RAMPS[this.idx].name} - skill down, bail chance now ${this.bailChance(this.idx)}%`);
        this.advance(); return;
      }
    }
    const r = RAMPS[this.idx];
    this.blip.x = r.x; this.blip.z = r.z; this.blip.color = this.bail ? '#ff4444' : '#ffd23f';
    this.game.frameBlips.push(this.blip);
    for (let i = 0; i < this.rings.length; i++) {
      this.rings[i].setVisible(i === this.idx);
      if (i === this.idx) { this.rings[i].set(r.x, 0.06, r.z, this.bail ? 3.4 : 2.6 + Math.sin(this.game.time * 5) * 0.35); this.rings[i].setColor(this.bail ? 0xff4444 : r.color); }
    }
    const chance = this.bailChance(this.idx);
    if (!pp.vehicle && !this.game.dead) {
      if (this.bail) {
        (this.game as any).interact?.offer({ id: 'skate-school-dustoff', x: r.x, y: 1, z: r.z, r: 5, priority: 7, hold: 1,
          label: `Dust off student - ${Math.ceil(this.bailT)} s left`, act: () => {
            if (!this.live || !this.bail) return;
            // Dust-off is coaching too: skill up, so the retry on THIS ramp
            // bails less than the attempt that just fell. No pay, no advance.
            this.bail = false; this.moving = false;
            this.skill[this.idx] = Math.min(MAX_SKILL, this.skill[this.idx] + 1);
            this.saveSkill();
            this.game.hud.toast('BACK UP', `${RAMPS[this.idx].name} - skill up, bail chance now ${this.bailChance(this.idx)}% - coach it again`);
          } });
      } else if (!this.moving) {
        (this.game as any).interact?.offer({ id: 'skate-school-coach', x: r.x, y: 1, z: r.z, r: 5, priority: 5, hold: 1,
          label: `Coach ${r.trick} at ${r.name} - bail ${chance}% - +${PAY.petty} dollars`, act: () => {
            if (!this.live || this.bail || this.moving) return;
            if (Math.random() < this.bailChance(this.idx) / 100) {
              this.bail = true; this.bailT = BAIL_WINDOW;
              this.game.hud.toast('BAIL!', `${r.name} - bail chance was ${chance}% - dust them off fast to learn from it`);
            } else this.resolveTrick();
          } });
      }
    }
    this.updateStudent(dt);
    const mm = Math.floor(Math.max(0, this.left) / 60), ss = String(Math.floor(Math.max(0, this.left) % 60)).padStart(2, '0');
    this.setHud(this.bail
      ? `DUST OFF THE STUDENT  ·  ${this.idx + 1}/4  ·  bail chance ${chance}%  ·  ${mm}:${ss} left`
      : `COACH ${r.name} - ${r.trick.toUpperCase()}  ·  ${this.idx + 1}/4  ·  bail ${chance}%  ·  ${mm}:${ss} left  ·  earned ${this.earned} dollars`);
  }

  busy(): boolean { return this.live; }

  debug() {
    return { active: this.live, visible: this.group.visible, lesson: this.idx, left: +Math.max(0, this.left).toFixed(1), bail: this.bail, earned: this.earned, lessons: this.lessons, skill: [...this.skill], bailChance: this.idx < RAMPS.length ? this.bailChance(this.idx) : 40 };
  }

  dispose() {
    this.disposed = true;
    this.set.visible = false;
    this.dropStudent();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.deskRing.remove();
    for (const r of this.rings) r.remove();
    this.hud?.remove();
    delete (this.game as any).skateParkSchool;
  }
}

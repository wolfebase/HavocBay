/**
 * S799 [K1] Shooting Skill Ladder - targets, streaks, skill pay.
 * At the shooting range on the west pavement at (70, -193), 09:00-21:00, an interact.offer
 * starts a 3-minute ladder: 5 blipped target bays in order, hold to
 * work 1 s to clear each, each pays PAY.petty, finishing all five pays
 * PAY.score and raises shooting. A moving target (40% per bay) shifts
 * side to side - hold to work 1 s to track it within 12 s or lose the
 * bay; a bullseye (20% per bay) pays double. Extends
 * ShootingRangeCoachPro only through game.feature(...).debug()/busy()
 * (?. guards) and game.skills through a tried public gain hook, real
 * 'shot' hit events (Skills grants a level per 10) and a field-bump
 * fallback. One blip, one InstancedMesh (<= 3 target meshes), idle
 * outside hours or when no ladder is live.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';
import { props } from '../render/PropKit';
import { TapBar } from '../ui/TapBar';

const CX = 70, CZ = -193;
const NEAR = 260;
const LADDER_TIME = 180;
const HOLD = 1;
const MOVE_WINDOW = 12;
const TARGETS: { x: number; z: number }[] = [
  { x: CX, z: -199 }, { x: CX, z: -204 }, { x: CX, z: -209 }, { x: CX, z: -214 }, { x: CX, z: -219 },
]; // north-south bays on the west pavement, 12 m from the x=82 centre line
const GOLD = 0xffd23f, HIT = 0x39d854, PENDING = 0x9a958a, MOVING = 0xff4444, STEEL = 0x6a7078, ACCENT = 0xff7a1a;

function tinted(geo: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const g = geo.toNonIndexed();
  const c = new THREE.Color(hex);
  const n = g.getAttribute('position').count;
  const arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return g;
}

export class ShootingSkillLadder implements System {
  static anchor = { x: CX, z: CZ, r: 70 };
  private group = new THREE.Group();
  private runGroup = new THREE.Group();
  private targets!: THREE.InstancedMesh;
  private ring!: InstHandle;
  private hoop!: InstHandle;
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 10 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private index = 0;
  private phase: 'clear' | 'moving' = 'clear';
  private timeLeft = 0;
  private moveLeft = 0;
  private bullseye = false;
  private cleared = 0;
  private lost = 0;
  private streak = 0;
  private ladders = 0;
  private bestLeft = 0;
  private tmp = new THREE.Object3D();
  private col = new THREE.Color();
  private bar!: TapBar;
  private barActive = false;

  constructor(private game: Game) {
    this.bar = new TapBar(game);
    (game as any).shootingSkillLadder = this;
    this.group.name = 'shooting-skill-ladder';
    this.runGroup.name = 'shooting-skill-ladder-run';
    this.runGroup.userData.noBatch = true;
    this.runGroup.visible = false;
    this.game.gfx.scene.add(this.group);
    this.game.gfx.scene.add(this.runGroup);
    this.load();
    this.build();
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 2.4, color: GOLD, owner: this.group, visible: false });
    this.hoop = inst.add('hoop', { x: CX, y: 1.5, z: CZ, scale: 1.3, color: GOLD, owner: this.group, visible: false });
    try {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      this.game.hud.region('bc').appendChild(this.hud);
    } catch { /* HUD is a nicety */ }
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.endLadder(false, 'ladder called - you went down'); });
  }

  private addParts(parts: THREE.BufferGeometry[], parent: THREE.Object3D) {
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.8 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    parent.add(mesh);
  }
  private boxInto(parts: THREE.BufferGeometry[], x: number, y: number, z: number, w: number, h: number, d: number, hex: number) {
    const g = new THREE.BoxGeometry(w, h, d);
    g.translate(x, y, z);
    parts.push(tinted(g, hex));
  }
  private build() {
    // Permanent fairground gallery: counter under a painted arch, two rows of
    // tin ducks on chains behind it, three prize shelves with soft toys.
    const parts: THREE.BufferGeometry[] = [];
    const CREAM = 0xefe4cc, BRICK = 0x8d4f3f, BRASS = 0xb8924e, WALNUT = 0x6b4a33, GREEN = 0x3f5a47;
    // counter (walnut, east face towards the street) + brass top
    this.boxInto(parts, CX, 0.55, CZ, 1.1, 1.1, 6.4, WALNUT);
    this.boxInto(parts, CX, 1.13, CZ, 1.3, 0.08, 6.7, BRASS);
    this.boxInto(parts, CX, 0.06, CZ, 1.4, 0.12, 6.8, 0x3a2c1e);
    // painted arch over the counter: brick posts, cream beam, brass stars
    for (const dz of [-3.3, 3.3]) {
      this.boxInto(parts, CX, 1.6, CZ + dz, 0.55, 3.2, 0.55, BRICK);
      this.boxInto(parts, CX, 3.28, CZ + dz, 0.7, 0.16, 0.7, CREAM);
    }
    this.boxInto(parts, CX, 3.35, CZ, 0.6, 0.35, 7.2, CREAM);
    this.boxInto(parts, CX, 3.35, CZ, 0.66, 0.12, 7.2, BRICK);
    for (let i = -2; i <= 2; i++) {
      const star = new THREE.OctahedronGeometry(0.16, 0);
      star.scale(1, 1, 0.5);
      star.translate(CX + 0.36, 3.35, CZ + i * 1.35);
      parts.push(tinted(star, BRASS));
    }
    // sign board on the arch (painted, not neon)
    this.boxInto(parts, CX + 0.34, 2.55, CZ, 0.1, 0.9, 3.4, 0x2a3a33);
    this.boxInto(parts, CX + 0.4, 2.55, CZ, 0.04, 0.78, 3.2, CREAM);
    // duck rails: two chains running north-south behind the counter
    for (const dx of [-1.6, -2.6]) {
      this.boxInto(parts, CX + dx, 1.05, CZ, 0.08, 0.08, 7.4, STEEL);
      this.boxInto(parts, CX + dx, 0.55, CZ - 3.5, 0.12, 1.1, 0.12, STEEL);
      this.boxInto(parts, CX + dx, 0.55, CZ + 3.5, 0.12, 1.1, 0.12, STEEL);
      // tin ducks gliding on the chain (body, head, beak, tail)
      for (let i = 0; i < 4; i++) {
        const dz = -2.8 + i * 1.85 + (dx < -2 ? 0.9 : 0);
        const body = new THREE.SphereGeometry(0.34, 10, 8);
        body.scale(1, 0.85, 1.5);
        body.translate(CX + dx, 1.25, CZ + dz);
        parts.push(tinted(body, i % 2 ? 0xd8c9a8 : 0x9fb8c8));
        const head = new THREE.SphereGeometry(0.17, 8, 6);
        head.translate(CX + dx + 0.28, 1.5, CZ + dz + 0.35);
        parts.push(tinted(head, i % 2 ? 0xd8c9a8 : 0x9fb8c8));
        this.boxInto(parts, CX + dx + 0.52, 1.48, CZ + dz + 0.35, 0.2, 0.08, 0.1, 0xe8a21c);
        this.boxInto(parts, CX + dx - 0.3, 1.32, CZ + dz - 0.45, 0.12, 0.18, 0.3, 0x8a8578);
      }
    }
    // three prize shelves east of the counter, soft toys in rows
    for (let s = 0; s < 3; s++) {
      const z = CZ - 2.6 + s * 2.6;
      this.boxInto(parts, CX + 2.6, 0.9, z, 0.9, 1.8, 1.6, WALNUT);
      this.boxInto(parts, CX + 2.6, 0.05, z, 1.0, 0.1, 1.7, 0x3a2c1e);
      this.boxInto(parts, CX + 2.6, 1.85, z, 1.0, 0.08, 1.7, BRASS);
      const toyCols = [0xc8322f, 0x2f7a5a, 0x3a6bb0, 0xe8a21c];
      for (let k = 0; k < 3; k++) {
        const tx = CX + 2.35 + k * 0.28, ty = 1.12 + (k % 2) * 0.42;
        const body = new THREE.SphereGeometry(0.17, 8, 6);
        body.scale(1, 1.15, 1);
        body.translate(tx, ty, z);
        parts.push(tinted(body, toyCols[(s * 3 + k) % 4]));
        const head = new THREE.SphereGeometry(0.11, 8, 6);
        head.translate(tx, ty + 0.2, z);
        parts.push(tinted(head, toyCols[(s * 3 + k + 1) % 4]));
        this.boxInto(parts, tx - 0.09, ty + 0.28, z, 0.07, 0.1, 0.06, 0xefe4cc);
        this.boxInto(parts, tx + 0.09, ty + 0.28, z, 0.07, 0.1, 0.06, 0xefe4cc);
      }
    }
    // striped awning over the counter front
    for (let i = 0; i < 6; i++) this.boxInto(parts, CX + 0.95, 2.35 - i * 0.02, CZ - 3 + i * 1.2, 1.1, 0.05, 1.2, i % 2 ? CREAM : BRICK);
    this.addParts(parts, this.group);
    props.add(this.group, 'sign', { x: CX + 0.8, z: CZ - 4.4, rotY: Math.PI / 2, text: 'SKILL LADDER', color: BRICK });
    props.add(this.group, 'lamp', { x: CX - 4.5, z: CZ + 3 });
    // Run only: back wall, neon and the five target bays.
    const run: THREE.BufferGeometry[] = [];
    this.boxInto(run, CX, 2.1, -222.5, 6, 4.2, 0.5, 0x3c4048);
    this.boxInto(run, CX, 0.15, -222.5, 6, 0.3, 0.7, 0x1c1e22);
    this.boxInto(run, CX, 4.35, -222.5, 6, 0.18, 0.18, GOLD);
    for (let i = 0; i < TARGETS.length; i++) {
      const t = TARGETS[i];
      this.boxInto(run, t.x, 0.75, t.z + 0.55, 0.12, 1.5, 0.12, STEEL);
      this.boxInto(run, t.x, 1.55, t.z + 0.55, 1.3, 0.08, 0.08, STEEL);
      this.boxInto(run, t.x, 0.1, t.z + 1.2, 1.6, 0.2, 0.9, 0x8a8578);
    }
    this.addParts(run, this.runGroup);
    const tGeo = new THREE.BoxGeometry(0.9, 1.15, 0.06);
    this.targets = new THREE.InstancedMesh(tGeo, mats.std({ color: 0xffffff, roughness: 0.8 }), TARGETS.length);
    this.targets.name = 'skill-ladder-targets';
    this.paintTargets();
    this.runGroup.add(this.targets);
    props.add(this.runGroup, 'neon', { x: CX, y: 3.1, z: -222.2, text: 'SKILL LADDER', color: GOLD });
  }

  private moveOffset(): number {
    if (!this.active || this.phase !== 'moving') return 0;
    return Math.sin(this.game.time * 2.4) * 1.4;
  }

  private paintTargets() {
    if (!this.targets) return;
    const off = this.moveOffset();
    TARGETS.forEach((t, i) => {
      this.tmp.position.set(t.x + (i === this.index ? off : 0), 1.5, t.z);
      this.tmp.rotation.set(0, 0, 0); this.tmp.scale.setScalar(1);
      this.tmp.updateMatrix();
      this.targets.setMatrixAt(i, this.tmp.matrix);
      let hex = PENDING;
      if (this.active) {
        if (i < this.index) hex = HIT;
        else if (i === this.index) hex = this.phase === 'moving' ? MOVING : GOLD;
      }
      this.targets.setColorAt(i, this.col.setHex(hex));
    });
    this.targets.instanceMatrix.needsUpdate = true;
    if (this.targets.instanceColor) this.targets.instanceColor.needsUpdate = true;
  }

  private coachBusy(): boolean {
    try {
      const rc = this.game.feature<{ debug(): { active?: boolean; live?: boolean }; busy?: () => boolean }>('ShootingRangeCoachPro');
      if (typeof rc?.busy === 'function' && rc.busy()) return true;
      const d = rc?.debug?.();
      return d?.active === true || d?.live === true;
    } catch { return false; }
  }

  private openHours(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= 9 && h < 21;
  }

  private rollBay() {
    const r = Math.random();
    this.bullseye = false;
    if (r < 0.4) { this.phase = 'moving'; this.moveLeft = MOVE_WINDOW; }
    else { this.phase = 'clear'; if (r < 0.6) this.bullseye = true; }
    this.paintTargets();
  }

  private startLadder() {
    if (this.active || this.game.dead || this.game.player.vehicle) return;
    if (!this.openHours()) { this.game.hud.toast('RANGE CLOSED', 'Skill ladder runs 09:00-21:00'); return; }
    if (this.coachBusy()) { this.game.hud.toast('COACH RUNNING', 'Finish the Coach Pro drill first'); return; }
    this.active = true; this.barActive = false; this.index = 0; this.cleared = 0; this.lost = 0; this.streak = 0; this.timeLeft = LADDER_TIME;
    this.rollBay();
    this.game.bus.emit('mission', { kind: 'start', id: 'shooting-skill-ladder', text: 'Skill ladder: 5 target bays in order' });
    this.game.hud.toast('SKILL LADDER START', 'Clear 5 bays in 3 minutes - hold to work - finish pays score money');
    this.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', 0.45);
  }

  private fireShots(t: { x: number; z: number }, hits: number) {
    for (let i = 0; i < hits; i++) {
      this.game.bus.emit('shot', {
        from: new THREE.Vector3(this.game.player.position.x, 1.4, this.game.player.position.z),
        to: new THREE.Vector3(t.x, 1.5, t.z), weapon: 'pistol', byPlayer: true, hit: true,
      });
    }
  }

  private raiseShooting() {
    const s = (this.game as any).skills;
    let done = false;
    try {
      if (typeof s?.award === 'function') { s.award('shooting', 1); done = true; }
      else if (typeof s?.gain === 'function') { s.gain('shooting', 1); done = true; }
      else if (typeof s?.addSkill === 'function') { s.addSkill('shooting', 1); done = true; }
      else if (typeof s?.add === 'function') { s.add('shooting', 1); done = true; }
    } catch { done = false; }
    if (!done && typeof s?.shooting === 'number') {
      try { s.shooting = Math.min(100, s.shooting + 1); } catch { /* toast only */ }
    }
    this.game.hud.toast('SHOOTING UP', 'Ladder complete - accuracy rising');
  }

  private advance(win: boolean) {
    this.index++; this.cleared++; this.streak++;
    if (this.index >= TARGETS.length) { this.endLadder(win, `all five bays cleared, best streak ${this.streak}`); return; }
    this.rollBay();
  }

  private startBar() {
    if (!this.active || this.barActive || this.index >= TARGETS.length) return;
    const t = TARGETS[this.index];
    this.barActive = true;
    this.bar.start({
      hits: this.bullseye ? 5 : 4, misses: 3, label: `Bay ${this.index + 1}`, x: t.x, y: 1.5, z: t.z,
      speed: this.phase === 'moving' ? 1.4 : 1,
      done: (ok) => {
        this.barActive = false;
        if (ok) this.clearBay();
        else this.loseBay();
      },
    });
  }

  private clearBay() {
    if (!this.active || this.index >= TARGETS.length) return;
    const t = TARGETS[this.index];
    const pay = this.bullseye ? PAY.petty * 2 : PAY.petty;
    this.fireShots(t, this.bullseye ? 2 : 1);
    this.game.bus.emit('cash', { amount: pay, reason: this.bullseye ? 'skill ladder bullseye' : 'skill ladder bay' });
    this.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', 0.55);
    if (this.bullseye) this.game.hud.toast('BULLSEYE', `Bay ${this.index + 1}/5 - double pay +${pay} dollars`);
    else if (this.streak >= 2) this.game.hud.toast('STREAK', `Bay ${this.index + 1}/5 cleared - ${this.streak} in a row, +${pay} dollars`);
    else this.game.hud.toast(`BAY ${this.index + 1}/5 CLEARED`, `+${pay} dollars`);
    this.advance(true);
  }

  private loseBay() {
    if (!this.active) return;
    this.lost++; this.streak = 0;
    this.game.hud.toast('TARGET LOST', `Bay ${this.index + 1}/5 lost - the mover slipped away`);
    this.index++;
    if (this.index >= TARGETS.length) { this.endLadder(false, `${this.cleared}/5 bays cleared`); return; }
    this.rollBay();
  }

  stop() {
    this.bar.stop();
    this.barActive = false;
    if (this.active) this.endLadder(false, 'ladder stopped');
  }

  private endLadder(win: boolean, why: string) {
    if (!this.active) return;
    this.active = false;
    this.bar.stop();
    this.barActive = false;
    this.ring?.setVisible(false); this.hoop?.setVisible(false);
    this.paintTargets();
    if (win) {
      this.ladders++;
      if (this.timeLeft > this.bestLeft) this.bestLeft = Math.round(this.timeLeft);
      this.save();
      this.fireShots(TARGETS[TARGETS.length - 1], 5);
      this.game.bus.emit('cash', { amount: PAY.score, reason: 'skill ladder complete' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'shooting-skill-ladder', text: `Skill ladder - ${this.cleared}/5 bays, ${Math.ceil(this.timeLeft)}s to spare` });
      this.game.hud.toast('LADDER BANKED', `${this.cleared}/5 bays - +${PAY.score} dollars bonus`);
      this.raiseShooting();
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'shooting-skill-ladder', text: why });
      this.game.hud.toast('LADDER OVER', `${why} - ${this.cleared}/5 cleared`);
    }
    this.setHud('');
  }

  busy(): boolean { return this.active; }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const near = Math.hypot(cam.x - CX, cam.z - CZ) < NEAR;
    this.group.visible = near || this.active;
    this.runGroup.visible = this.active;
    if (!near && !this.active) return;
    const p = this.game.player.position;
    if (this.active) {
      this.timeLeft -= dt;
      if (this.timeLeft <= 0) { this.endLadder(false, 'time up'); return; }
      if (this.game.dead || this.game.player.vehicle || Math.hypot(p.x - CX, p.z - CZ) > 90) {
        this.endLadder(false, this.game.player.vehicle ? 'you got in a car' : 'you left the range'); return;
      }
      if (this.barActive && !this.bar.tick(dt)) this.barActive = false;
      if (this.phase === 'moving') {
        this.moveLeft -= dt;
        this.paintTargets();
        if (this.moveLeft <= 0) { this.bar.stop(); this.barActive = false; this.loseBay(); return; }
      }
      const t = TARGETS[this.index];
      this.blip.x = t.x; this.blip.z = t.z; this.blip.color = this.phase === 'moving' ? '#ff4444' : '#ffd23f'; this.blip.size = 10;
      this.game.frameBlips.push(this.blip);
      const pulse = 1.25 + Math.sin(this.game.time * 5) * 0.12;
      this.hoop.set(t.x, 1.5, t.z, pulse); this.hoop.setColor(this.phase === 'moving' ? MOVING : GOLD); this.hoop.setVisible(true);
      this.ring.set(t.x, 0.06, t.z + 1.2, 2 + Math.sin(this.game.time * 5) * 0.3); this.ring.setVisible(true);
      if (!this.barActive && !this.game.dead && !this.game.player.vehicle && (p.x - t.x) ** 2 + (p.z - t.z) ** 2 < 12.25) {
        (this.game as any).interact?.offer({
          id: 'skill-ladder-bay', x: t.x, y: 1.5, z: t.z, r: 3.5, priority: 5, hold: HOLD,
          label: this.phase === 'moving'
            ? `Time the moving target - bay ${this.index + 1}/5 - hold to start, ${Math.ceil(this.moveLeft)}s left`
            : this.bullseye ? `Time bullseye bay ${this.index + 1}/5 - hold to start, double pay +${PAY.petty * 2} dollars` : `Time bay ${this.index + 1}/5 - hold to start, +${PAY.petty} dollars`,
          act: () => this.startBar(),
        });
      }
      const m = Math.floor(this.timeLeft / 60), s = Math.floor(this.timeLeft % 60);
      const state = this.phase === 'moving' ? `MOVING on bay ${this.index + 1} - track in ${Math.ceil(this.moveLeft)}s` : `bay ${this.index + 1}/5${this.bullseye ? ' - bullseye in play' : ''}`;
      this.setHud(`SKILL LADDER ${this.cleared}/5 cleared - streak ${this.streak} - ${m}:${String(s).padStart(2, '0')} left - ${state} - ${Math.round(Math.hypot(p.x - t.x, p.z - t.z))}m to bay`);
      return;
    }
    this.ring.set(CX, 0.06, CZ, 2.4 + Math.sin(this.game.time * 3) * 0.3);
    this.ring.setVisible(near && Math.hypot(p.x - CX, p.z - CZ) < 40);
    this.hoop.setVisible(false);
    if (!this.openHours()) {
      if (near && Math.hypot(p.x - CX, p.z - CZ) < 40) this.setHud('SKILL LADDER CLOSED - runs 09:00-21:00 - come back in range hours');
      else this.setHud('');
      return;
    }
    if (!this.game.dead && !this.game.player.vehicle && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 16) {
      (this.game as any).interact?.offer({
        id: 'skill-ladder-start', x: CX, y: 1, z: CZ, r: 4, priority: 4,
        label: `Start skill ladder - 5 bays, 3 minutes, finish pays ${PAY.score} dollars`,
        act: () => this.startLadder(),
      });
    }
    this.setHud(`SKILL LADDER - 5 bays, each ${PAY.petty} dollars, bullseyes double, finish pays ${PAY.score} dollars`);
  }

  debug() {
    return {
      active: this.active, visible: this.group.visible, live: this.active, index: this.index,
      phase: this.phase, cleared: this.cleared, lost: this.lost, streak: this.streak,
      timeLeft: Math.max(0, Math.round(this.timeLeft * 10) / 10), ladders: this.ladders,
      bestLeft: this.bestLeft, open: this.openHours(), x: CX, z: CZ,
    };
  }

  private play(path: string, volume: number) {
    try { (this.game as any).audio?.play(path, { volume, position: new THREE.Vector3(CX, 1, CZ) }); } catch { /* no audio */ }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private load() {
    try { const s = JSON.parse(localStorage.getItem('havocbay-shooting-skill-ladder') ?? '{}'); this.ladders = Number(s.ladders) || 0; this.bestLeft = Number(s.bestLeft) || 0; } catch { /* first run */ }
  }
  private save() {
    try { localStorage.setItem('havocbay-shooting-skill-ladder', JSON.stringify({ ladders: this.ladders, bestLeft: this.bestLeft })); } catch { /* private mode */ }
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.bar.dispose();
    try { this.ring?.remove(); } catch { /* already gone */ }
    try { this.hoop?.remove(); } catch { /* already gone */ }
    this.hud?.remove(); this.hud = null;
    this.game.gfx.scene.remove(this.group);
    this.game.gfx.scene.remove(this.runGroup);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    delete (this.game as any).shootingSkillLadder;
  }
}

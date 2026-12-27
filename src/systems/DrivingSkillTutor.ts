import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { prop } from '../render/PropInst';
import { PAY } from './Bank';

// S780 Driving Skill Tutor: 5-cone curve drill in the player's own car.
// DrivingAcademy exposes no cone/lap position API (its debug() returns only
// counts), so this uses the pavement spot (-70, 110) - 12 m east of the
// x = -82 avenue, off every street centre line - and reads the academy's
// pass count via game.feature('DrivingAcademy')?.debug() when present.
// Skills.award is private in TS but reachable via any (same as DrivingAcademy);
// fall back to a direct driving field bump, else toast only.
const CX = -70, CZ = 110;
const NEAR = 300;
const DRILL_TIME = 180;
const HOLD_T = 1;
const BUMP_CHANCE = 0.4;
const CLEAN_CHANCE = 0.2;
const RESET_WINDOW = 12;
const STORE_KEY = 'havocbay-driving-tutor';

const CONES: { x: number; z: number }[] = [
  { x: CX - 2, z: CZ + 2 }, { x: CX + 2, z: CZ - 8 },
  { x: CX - 2, z: CZ - 18 }, { x: CX + 2, z: CZ - 28 },
  { x: CX, z: CZ - 38 },
];

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count;
  const c = new THREE.Color(hex);
  const a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
function part(g: THREE.BufferGeometry, x: number, y: number, z: number, hex: number): THREE.BufferGeometry {
  const ng = g.index ? g.toNonIndexed() : g;
  ng.deleteAttribute('uv');
  ng.translate(x, y, z);
  return tint(ng, hex);
}

export class DrivingSkillTutor implements System {
  static anchor = { x: CX, z: CZ, r: 55 };
  private group = new THREE.Group();
  private cones!: InstBatch;
  private ring!: InstHandle;
  private beam!: InstHandle;
  private blip: Blip = { x: CX, z: CZ, color: '#2fa84f', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private base = 0;
  private disposed = false;
  private active = false;
  private visible = false;
  private idx = 0;
  private timeLeft = 0;
  private bumped = false;
  private bumpLeft = 0;
  private threaded = 0;
  private clean = 0;
  private lost = 0;
  private bumpedCount = 0;
  private resets = 0;
  private drills = 0;
  private best = 0;
  private mat = new THREE.Matrix4();
  private quat = new THREE.Quaternion();
  private euler = new THREE.Euler();
  private pos = new THREE.Vector3();
  private scl = new THREE.Vector3();
  private tmpColor = new THREE.Color();

  constructor(private game: Game) {
    (game as any).drivingSkillTutor = this;
    this.group.name = 'driving-skill-tutor';
    try { const y = game.city.heightAt(CX, CZ); if (Number.isFinite(y)) this.base = y; } catch { /* flat */ }
    this.load();
    this.buildPad();
    this.game.gfx.scene.add(this.group);
    this.cones = inst.batch(prop('coneUnit'), CONES.length, {
      owner: this.group, base: new THREE.Matrix4().makeScale(0.42, 0.9, 0.42), color: 0xff6a00,
    });
    this.ring = inst.add('ring', { x: CX, y: this.base + 0.06, z: CZ, scale: 4, color: 0x2fa84f, owner: this.group });
    this.beam = inst.add('beam', { x: CX, y: this.base, z: CZ, sx: 1.4, sy: 12, sz: 1.4, color: 0x2fa84f, owner: this.group });
    this.beam.setVisible(false);
    this.refreshCones();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#a8ffb0;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    this.setHud('');
  }

  busy(): boolean { return this.active; }

  debug() {
    return {
      active: this.active, visible: this.visible, cone: this.idx, threaded: this.threaded,
      clean: this.clean, lost: this.lost, bumped: this.bumped, bumpLeft: Math.max(0, Math.round(this.bumpLeft * 10) / 10),
      timeLeft: Math.max(0, Math.round(this.timeLeft)), drills: this.drills, best: this.best, x: CX, z: CZ,
    };
  }

  private load() {
    try { const s = JSON.parse(localStorage.getItem(STORE_KEY) ?? '{}'); this.drills = Math.max(0, Number(s.drills) || 0); this.best = Math.max(0, Number(s.best) || 0); } catch { /* first run */ }
  }
  private save() {
    try { localStorage.setItem(STORE_KEY, JSON.stringify({ drills: this.drills, best: this.best })); } catch { /* private mode */ }
  }

  private buildPad() {
    const b = this.base;
    const parts: THREE.BufferGeometry[] = [
      part(new THREE.BoxGeometry(6, 0.3, 48), CX, b - 0.15, CZ - 18, 0x8f929a),
      part(new THREE.BoxGeometry(6.4, 0.08, 48.4), CX, b + 0.02, CZ - 18, 0xb8bcc4),
      part(new THREE.BoxGeometry(6, 0.08, 1), CX, b + 0.08, CZ + 2, 0xffffff),
      part(new THREE.BoxGeometry(0.22, 3.4, 0.22), CX - 2.5, b + 1.7, CZ + 3, 0x3a3f4a),
      part(new THREE.BoxGeometry(0.22, 3.4, 0.22), CX + 2.5, b + 1.7, CZ + 3, 0x3a3f4a),
      part(new THREE.BoxGeometry(5.6, 0.5, 0.3), CX, b + 3.6, CZ + 3, 0x2fa84f),
      part(new THREE.BoxGeometry(6, 0.6, 0.5), CX, b + 4.1, CZ + 3, 0x2456d6),
    ];
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85 }));
    mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false;
    mesh.updateMatrix();
    this.group.add(mesh);
  }

  private refreshCones() {
    for (let i = 0; i < CONES.length; i++) {
      const done = this.active && i < this.idx;
      const current = this.active && i === this.idx;
      const pulse = current ? 1 + Math.sin(this.game.time * 6) * 0.15 : 1;
      const tilt = current && this.bumped ? 0.5 : 0;
      this.euler.set(tilt, current ? this.game.time * 0.4 : 0, tilt * 0.6);
      this.quat.setFromEuler(this.euler);
      this.pos.set(CONES[i].x, this.base, CONES[i].z);
      this.scl.set(pulse, pulse, pulse);
      this.mat.compose(this.pos, this.quat, this.scl);
      this.cones.setMatrixAt(i, this.mat);
      this.tmpColor.setHex(done ? 0x3cdc5a : current ? (this.bumped ? 0xff2244 : 0x2fa84f) : 0xff6a00);
      this.cones.setColorAt(i, this.tmpColor);
    }
    this.cones.visible = this.active;
    this.cones.instanceMatrix.needsUpdate = true;
    if (this.cones.instanceColor) this.cones.instanceColor.needsUpdate = true;
  }

  private academyPasses(): number {
    try {
      const d = this.game.feature<{ debug(): { passes?: number } }>('DrivingAcademy')?.debug();
      return Math.max(0, Number(d?.passes) || 0);
    } catch { return 0; }
  }

  private startDrill() {
    if (this.active || this.game.dead || !this.game.player.vehicle) return;
    this.active = true;
    this.idx = 0; this.timeLeft = DRILL_TIME;
    this.threaded = 0; this.clean = 0; this.lost = 0;
    this.bumpedCount = 0; this.resets = 0;
    this.bumped = false; this.bumpLeft = 0;
    this.refreshCones();
    this.game.bus.emit('mission', { kind: 'start', id: 'driving-skill-tutor', text: 'Cone drill: thread 5 cones in order' });
    this.game.hud.toast('CONE DRILL', 'Thread 5 cones in 3 minutes. Watch for bumps - reset a cone before time runs out.');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5 });
  }

  private threadCone() {
    if (!this.active || this.bumped || this.idx >= CONES.length) return;
    if (Math.random() < BUMP_CHANCE) {
      this.bumped = true;
      this.bumpLeft = RESET_WINDOW;
      this.bumpedCount++;
      this.refreshCones();
      this.game.hud.toast('CONE BUMPED!', `Reset it before ${RESET_WINDOW}s runs out, or lose cone ${this.idx + 1}.`);
      (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/impactMetal_light_000.ogg', { volume: 0.4 });
      return;
    }
    const isClean = Math.random() < CLEAN_CHANCE;
    const pay = isClean ? PAY.petty * 2 : PAY.petty;
    if (isClean) this.clean++;
    this.threaded++;
    this.game.bus.emit('cash', { amount: pay, reason: 'Cone threaded' });
    this.game.hud.toast(isClean ? 'CLEAN THREAD!' : 'CONE THREADED', `+${pay} dollars${isClean ? ' (clean, double pay)' : ''} - ${this.threaded}/5`);
    this.advance();
  }

  private resetCone() {
    if (!this.active || !this.bumped) return;
    this.bumped = false;
    this.bumpLeft = 0;
    this.resets++;
    this.refreshCones();
    this.game.hud.toast('CONE RESET', 'Back in line - thread it now.');
  }

  private loseCone() {
    this.bumped = false;
    this.bumpLeft = 0;
    this.lost++;
    this.game.hud.toast('CONE LOST', `Too slow to reset cone ${this.idx + 1}. On to the next.`);
    this.advance();
  }

  private advance() {
    this.idx++;
    this.bumped = false;
    this.bumpLeft = 0;
    if (this.idx >= CONES.length) this.finish(true);
    else this.refreshCones();
  }

  private awardDriving(points: number) {
    const skills: any = (this.game as any).skills;
    if (skills && typeof skills.award === 'function') {
      try { skills.award('driving', points); return; } catch { /* fall through */ }
    }
    if (skills && typeof skills.driving === 'number') {
      try { skills.driving = Math.min(100, skills.driving + points); this.game.hud.toast('DRIVING SKILL UP', `Driving +${points}`); } catch { /* not ready */ }
    } else {
      this.game.hud.toast('DRILL COMPLETE', `Driving skill +${points} (skills not loaded yet)`);
    }
  }

  private finish(passed: boolean) {
    if (!this.active) return;
    this.active = false;
    this.bumped = false;
    this.beam.setVisible(false);
    this.game.bus.emit('mission', { kind: passed ? 'pass' : 'fail', id: 'driving-skill-tutor' });
    this.refreshCones();
    if (!passed) {
      this.game.hud.toast('DRILL FAILED', 'Out of time - the cones stay up for another run.');
      this.setHud('');
      return;
    }
    this.drills++;
    const cleanBonus = this.clean * PAY.petty;
    this.best = Math.max(this.best, this.threaded * 100 + cleanBonus);
    this.save();
    if (this.threaded >= 3) {
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'Cone drill finished' });
      this.awardDriving(15);
      this.game.hud.toast('DRILL COMPLETE!', `${this.threaded}/5 threaded, ${this.clean} clean, ${this.resets} reset. +${PAY.gig} dollars, driving +15.`);
    } else {
      this.game.hud.toast('DRILL COMPLETE', `${this.threaded}/5 threaded - thread at least 3 for the score payout.`);
    }
    this.setHud('');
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
    const near = Math.hypot(cam.x - CX, cam.z - CZ) < NEAR;
    this.visible = near || this.active;
    this.group.visible = this.visible;
    if (!near && !this.active) { this.setHud(''); return; }

    const p = this.game.player.position;
    const inVehicle = !!this.game.player.vehicle;
    const passes = this.academyPasses();

    if (!this.active) {
      this.ring.set(CX, this.base + 0.06, CZ, 4 + Math.sin(this.game.time * 3) * 0.3);
      this.ring.setColor(0x2fa84f);
      this.ring.setVisible(true);
      this.blip.x = CX; this.blip.z = CZ; this.blip.color = '#2fa84f';
      if (Math.hypot(p.x - CX, p.z - CZ) < 40) this.game.frameBlips.push(this.blip);
      if (!this.game.dead && inVehicle && Math.hypot(p.x - CX, p.z - CZ) < 12) {
        (this.game as any).interact?.offer({
          id: 'driving-skill-tutor-start', x: CX, y: this.base + 1, z: CZ, r: 12, priority: 4, vehicleOk: true,
          label: `Start cone drill - 5 cones, finish pays ${PAY.gig} dollars${passes ? ` (academy passes: ${passes})` : ''}`,
          act: () => this.startDrill(),
        });
      }
      this.setHud(`CONE DRILL - drive in, thread 5 cones in 3 minutes, each ${PAY.petty} dollars, clean double, finish ${PAY.gig} dollars${this.drills ? ` - drills done ${this.drills}` : ''}`);
      return;
    }

    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.finish(false); return; }
    if (this.bumped) {
      this.bumpLeft -= dt;
      if (this.bumpLeft <= 0) { this.loseCone(); return; }
    }
    if (!inVehicle) {
      this.setHud(`CONE DRILL - GET BACK IN A CAR - ${Math.floor(this.timeLeft / 60)}:${String(Math.floor(this.timeLeft % 60)).padStart(2, '0')} left`);
      return;
    }
    const target = CONES[this.idx];
    if (!target) { this.finish(true); return; }
    this.ring.set(target.x, this.base + 0.06, target.z, 3 + Math.sin(this.game.time * 5) * 0.3);
    this.ring.setColor(this.bumped ? 0xff2244 : 0x2fa84f);
    this.ring.setVisible(true);
    this.beam.setTRS(target.x, this.base, target.z, 1.4, 12, 1.4, 0);
    this.beam.setColor(this.bumped ? 0xff2244 : 0x2fa84f);
    this.beam.setVisible(true);
    this.blip.x = target.x; this.blip.z = target.z;
    this.blip.color = this.bumped ? '#ff2244' : '#2fa84f';
    this.game.frameBlips.push(this.blip);
    this.refreshCones();

    const dist = Math.hypot(p.x - target.x, p.z - target.z);
    if (!this.game.dead && dist < 5) {
      if (this.bumped) {
        (this.game as any).interact?.offer({
          id: 'driving-skill-tutor-reset', x: target.x, y: this.base + 1, z: target.z, r: 5, priority: 6, hold: HOLD_T, vehicleOk: true,
          label: `Reset cone ${this.idx + 1} - hold to work, ${Math.ceil(this.bumpLeft)}s left`,
          act: () => this.resetCone(),
        });
      } else {
        (this.game as any).interact?.offer({
          id: 'driving-skill-tutor-thread', x: target.x, y: this.base + 1, z: target.z, r: 5, priority: 6, hold: HOLD_T, vehicleOk: true,
          label: `Thread cone ${this.idx + 1}/5 - hold to work, +${PAY.petty} dollars`,
          act: () => this.threadCone(),
        });
      }
    }
    const mins = Math.floor(Math.max(0, this.timeLeft) / 60);
    const secs = Math.floor(Math.max(0, this.timeLeft) % 60);
    this.setHud(this.bumped
      ? `CONE ${this.idx + 1}/5 BUMPED - RESET IT - ${Math.ceil(this.bumpLeft)}s left - ${mins}:${String(secs).padStart(2, '0')}`
      : `CONE ${this.idx + 1}/5 - ${mins}:${String(secs).padStart(2, '0')} left - ${Math.round(dist)}m - threaded ${this.threaded} clean ${this.clean} lost ${this.lost}`);
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.setHud('');
    this.hud?.remove();
    this.hud = null;
    try { this.cones?.dispose(); this.ring.remove(); this.beam.remove(); } catch { /* already gone */ }
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    delete (this.game as any).drivingSkillTutor;
  }
}

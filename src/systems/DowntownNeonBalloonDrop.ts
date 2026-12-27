import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';

/**
 * Downtown Neon Balloon Drop - the crowd is the fuse.
 * Four crowd peds on the pavement west of street x=246 watch a cyan balloon
 * front. Every few seconds all four heads turn up together: only then does a
 * tap burst a balloon. A burst while the crowd is only half up costs 10 s.
 * Six bursts in 120 s (entry PAY.petty) bank PAY.job; a penalty-free drop
 * also clears 25 heat. Four balloons hang on strings in one merged mesh;
 * a popped slot refills after a breath so six bursts stay reachable.
 */
const CX = 234, CZ = -176;
const NEAR = 300;
const RUN_S = 120;
const NEED = 6;
const SLOTS = 4;
const BALLOON_X = 236;
const BALLOON_Y = 10.5;
const SLOT_Z = [-182, -178, -174, -170];
const COLOURS = [0x35e0ff, 0xff3b8d, 0xff9d2e, 0xffd23f];
const CYCLE_S = 6;       // down -> rising -> all up -> down
const RISE_S = 0.9;
const UP_S = 3.2;
const REFILL_S = 1.4;

const _c = new THREE.Color();
const _p = new THREE.Vector3();

function tint(geo: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const g = geo.toNonIndexed();
  const n = g.attributes.position.count;
  const arr = new Float32Array(n * 3);
  _c.setHex(hex);
  for (let i = 0; i < n; i++) { arr[i * 3] = _c.r; arr[i * 3 + 1] = _c.g; arr[i * 3 + 2] = _c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return g;
}

export class DowntownNeonBalloonDrop implements System {
  static anchor = { x: CX, z: CZ, r: 60 };
  private group = new THREE.Group();
  private disposed = false;
  private balloons: THREE.Mesh | null = null;
  private lampHead: THREE.Mesh | null = null;
  private lampMat = mats.unique({ color: 0x2a1c08, emissive: 0xff9d2e, emissiveIntensity: 0.35 });
  private vertMat = mats.std({ vertexColors: true, roughness: 0.45, metalness: 0.35 });
  private ring: InstHandle;
  private crowd: { model: CharacterModel; wrap: THREE.Group }[] = [];
  private car: Vehicle | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#35e0ff', size: 8, job: true };

  private active = false;
  private timeLeft = 0;
  private bursts = 0;
  private penalties = 0;
  private alive: boolean[] = [true, true, true, true];
  private refill: number[] = [0, 0, 0, 0];
  private cycleT = 0;
  private lookUp = 0;        // 0 heads down, 1 every head up
  private allUp = false;
  private rising = false;
  private best = 0;

  constructor(private game: Game) {
    (game as any).downtownNeonBalloonDrop = this;
    this.group.name = 'downtown-neon-balloon-drop';
    this.game.gfx.scene.add(this.group);
    this.build();
    this.ring = inst.add('ring', { x: BALLOON_X, y: 0.05, z: SLOT_Z[0], scale: 2.5, color: 0x35e0ff, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    try { this.best = Number(localStorage.getItem('havocbay-balloon-drop') ?? 0) || 0; } catch { /* first run */ }
    const phone = (this.game as any).phone;
    if (phone && typeof phone.registerApp === 'function') phone.registerApp({
      key: 'balloondrop', name: 'BALLOON DROP', glyph: 'B', bg: '#ff3b8d',
      rows: () => [{ t: 'Neon Balloon Drop', s: this.active ? `Drop live - ${this.bursts}/${NEED} bursts, ${Math.ceil(this.timeLeft)}s left` : `Entry ${PAY.petty} dollars - 6 bursts pay ${PAY.job} dollars`, act: () => { if (!this.active) this.start(); } }],
    });
  }

  private build() {
    // Exactly six PropKit props. Neon BALLOON faces the street (+x); the
    // front lamp hangs off the frame post at the east end of the set.
    props.add(this.group, 'neon', { x: 238.5, y: 4.2, z: -176, rotY: Math.PI / 2, text: 'BALLOON', color: 0x35e0ff });
    props.add(this.group, 'lamp', { x: 232, z: -184.5 });
    props.add(this.group, 'floodlight', { x: 231, z: -174.5, rotY: -0.5 });
    props.add(this.group, 'sign', { x: 232.5, z: -154, rotY: Math.PI / 2, text: 'DROP', color: 0xff9d2e });
    props.add(this.group, 'stall', { x: 231, z: -179.5, rotY: Math.PI / 2, text: 'BALLOONS', color: 0xff3b8d });
    props.add(this.group, 'cones', { x: 236, z: -154.5, rotY: Math.PI / 2 });

    // One merged frame: post, arm, cage, base, plus a low kerb rail.
    const frame: THREE.BufferGeometry[] = [];
    const post = new THREE.BoxGeometry(0.18, 4.6, 0.18).toNonIndexed();
    post.translate(237.8, 2.3, -176);
    frame.push(tint(post, 0x5a5e64));
    const arm = new THREE.BoxGeometry(1.6, 0.16, 0.16).toNonIndexed();
    arm.translate(237.0, 4.55, -176);
    frame.push(tint(arm, 0x5a5e64));
    const cage = new THREE.BoxGeometry(0.9, 0.7, 0.9).toNonIndexed();
    cage.translate(236.3, 4.2, -176);
    frame.push(tint(cage, 0x6aa0c8));
    const base = new THREE.CylinderGeometry(0.45, 0.55, 0.3, 10).toNonIndexed();
    base.translate(237.8, 0.15, -176);
    frame.push(tint(base, 0x3a3d42));
    const rail = new THREE.BoxGeometry(0.12, 0.7, 22).toNonIndexed();
    rail.translate(237.2, 0.35, -176);
    frame.push(tint(rail, 0x3a3d42));
    const geo = mergeGeometries(frame, false);
    frame.forEach((g) => g.dispose());
    if (geo) {
      const mesh = new THREE.Mesh(geo, this.vertMat);
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    this.lampHead = new THREE.Mesh(new THREE.BoxGeometry(0.62, 0.5, 0.62), this.lampMat);
    this.lampHead.position.set(236.3, 4.2, -176);
    this.lampHead.castShadow = false;
    this.group.add(this.lampHead);

    this.rebuildBalloons();
    // Four crowd peds face east (+x) at the balloons. Each sits in a wrapper
    // so the whole crew leans back together when every head turns up.
    for (let i = 0; i < SLOTS; i++) {
      const m = new CharacterModel(i % 2 ? MODELS.woman : MODELS.man);
      m.applyLook(randomLook('casual', i % 2 === 1, () => 0.17 + i * 0.19));
      m.whenReady.then(() => { if (!this.disposed) m.play('idle', 0); }).catch(() => {});
      const wrap = new THREE.Group();
      wrap.position.set(232.5, 0, SLOT_Z[i]);
      m.object.rotation.y = Math.PI / 2;
      wrap.add(m.object);
      this.group.add(wrap);
      this.crowd.push({ model: m, wrap });
    }
  }

  private rebuildBalloons() {
    if (this.balloons) { this.group.remove(this.balloons); this.balloons.geometry.dispose(); this.balloons = null; }
    const parts: THREE.BufferGeometry[] = [];
    for (let i = 0; i < SLOTS; i++) {
      if (!this.alive[i]) continue;
      const z = SLOT_Z[i];
      const bob = Math.sin(this.cycleT * 0.8 + i * 1.1) * 0.4;
      const y = BALLOON_Y + bob;
      const front = i === 0; // cyan front balloon reads first from the street
      const body = new THREE.SphereGeometry(front ? 1.15 : 0.9, 12, 9);
      body.scale(1, 1.25, 1);
      body.translate(BALLOON_X, y, z);
      parts.push(tint(body, front ? 0x35e0ff : COLOURS[i]));
      const knot = new THREE.ConeGeometry(0.18, 0.35, 8);
      knot.translate(BALLOON_X, y - (front ? 1.55 : 1.25), z);
      parts.push(tint(knot, 0x2a2d33));
      const str = new THREE.CylinderGeometry(0.02, 0.02, y - 1.4, 5);
      str.translate(BALLOON_X, (y - 1.4) / 2, z);
      parts.push(tint(str, 0xd8a63a));
    }
    if (!parts.length) return;
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, this.vertMat);
    mesh.castShadow = false;
    this.balloons = mesh;
    this.group.add(mesh);
  }

  private currentIndex(): number {
    for (let i = 0; i < SLOTS; i++) if (this.alive[i]) return i;
    return -1;
  }

  start() {
    if (this.active || this.disposed) return;
    if (!charge(this.game, PAY.petty, 'neon balloon drop')) { this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars to drop`); return; }
    this.active = true;
    this.timeLeft = RUN_S;
    this.bursts = 0;
    this.penalties = 0;
    this.cycleT = 0;
    this.lookUp = 0; this.allUp = false; this.rising = false;
    this.alive = [true, true, true, true];
    this.refill = [0, 0, 0, 0];
    this.rebuildBalloons();
    this.markCurrent();
    this.spawnCar();
    this.game.bus.emit('mission', { kind: 'start', id: 'downtown-neon-balloon-drop', text: 'Burst 6 balloons only while all 4 heads look up' });
    this.game.hud.toast('BALLOON DROP', `Wait for all 4 heads up - ${NEED} bursts pay ${PAY.job} dollars`);
  }

  stop() { this.end(false); }

  private spawnCar() {
    this.clearCar();
    const kind = 'sedan' in VEHICLE_SPECS ? 'sedan' : 'taxi';
    try {
      const v = this.game.spawnVehicle(kind, new THREE.Vector3(239.5, 0.9, -180), Math.PI, 0xff3b8d);
      v.input.handbrake = true;
      this.car = v;
    } catch { this.car = null; }
  }

  private clearCar() {
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) this.game.removeVehicle(this.car);
    this.car = null;
  }

  private markCurrent() {
    const i = this.currentIndex();
    if (i < 0) { this.ring.setVisible(false); return; }
    this.ring.setVisible(true);
    this.ring.set(BALLOON_X, 0.05, SLOT_Z[i], 2.5);
  }

  private burst() {
    if (!this.active) return;
    const i = this.currentIndex();
    if (i < 0) return;
    if (!this.allUp) {
      this.penalties++;
      this.timeLeft = Math.max(1, this.timeLeft - 10);
      this.game.hud.toast(this.rising || this.lookUp > 0.05 ? 'HALF CROWD' : 'NOT LOOKING UP', 'Every head must be up - 10 seconds gone');
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.4, position: _p.set(CX, 1, CZ) });
      return;
    }
    this.alive[i] = false;
    this.refill[i] = REFILL_S;
    this.bursts++;
    this.game.bus.emit('explosion', { position: _p.set(BALLOON_X, BALLOON_Y, SLOT_Z[i]), radius: 2 });
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/impactBell_heavy_002.ogg', { volume: 0.5, position: _p.set(CX, 1, CZ) });
    this.game.hud.toast(`BALLOON ${this.bursts}/${NEED}`, 'Popped while all four heads were up');
    if (this.bursts >= NEED) { this.end(true); return; }
    this.rebuildBalloons();
    this.markCurrent();
  }

  private end(won: boolean) {
    if (!this.active) return;
    this.active = false;
    this.lookUp = 0; this.allUp = false; this.rising = false;
    this.clearCar();
    this.setHud('');
    if (won) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'neon balloon drop' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'downtown-neon-balloon-drop' });
      if (this.penalties === 0) {
        try { this.game.wanted?.addHeat(-25); } catch { /* heat is a bonus */ }
        this.game.hud.toast('CLEAN DROP', `+${PAY.job} dollars - 25 heat cleared`);
      } else {
        this.game.hud.toast('DROP BANKED', `+${PAY.job} dollars - ${this.penalties} early burst${this.penalties === 1 ? '' : 's'}`);
      }
      if (this.bursts > this.best) { this.best = this.bursts; try { localStorage.setItem('havocbay-balloon-drop', String(this.best)); } catch { /* private mode */ } }
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'downtown-neon-balloon-drop' });
      this.game.hud.toast('DROP OVER', `${this.bursts}/${NEED} balloons popped`);
    }
    this.alive = [true, true, true, true];
    this.refill = [0, 0, 0, 0];
    this.rebuildBalloons();
    this.markCurrent();
  }

  busy(): boolean { return this.active; }

  /** Crowd fuse: one shared phase, so the four heads rise and fall together. */
  private stepCrowd(dt: number) {
    const ph = this.cycleT % CYCLE_S;
    const want = ph < RISE_S ? ph / RISE_S : ph < RISE_S + UP_S ? 1 : Math.max(0, 1 - (ph - RISE_S - UP_S) / 0.7);
    this.lookUp += (want - this.lookUp) * Math.min(1, dt * 8);
    this.rising = want > 0 && want < 1;
    this.allUp = this.lookUp > 0.95;
    for (const c of this.crowd) {
      if (Math.abs(c.wrap.rotation.z - this.lookUp * 0.38) > 0.01) c.wrap.rotation.z = this.lookUp * 0.38;
    }
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { this.setHud(''); return; }
    const d = Math.min(dt, 0.05);
    this.cycleT += d;
    this.stepCrowd(d);
    if (this.active) {
      this.timeLeft -= d;
      if (this.timeLeft <= 0) { this.end(false); return; }
      for (let i = 0; i < SLOTS; i++) {
        if (!this.alive[i] && this.refill[i] > 0) {
          this.refill[i] -= d;
          if (this.refill[i] <= 0) { this.alive[i] = true; this.rebuildBalloons(); this.markCurrent(); }
        }
      }
      this.game.frameBlips.push(this.blip);
      const p = this.game.player.position;
      const inRange = !this.game.player.vehicle && !this.game.dead && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 49;
      if (inRange) {
        const i = this.currentIndex();
        if (i >= 0) (this.game as any).interact?.offer({
          id: 'downtown-neon-balloon-drop-burst', x: BALLOON_X, y: 1, z: SLOT_Z[i], r: 6, priority: 6,
          label: this.allUp ? `Burst balloon ${this.bursts + 1}/${NEED} - all heads up` : this.rising ? `Burst balloon ${this.bursts + 1}/${NEED} - crowd half up, wait` : `Burst balloon ${this.bursts + 1}/${NEED} - wait for all heads up`,
          act: () => this.burst(),
        });
      }
      this.setHud(`BALLOON DROP ${this.bursts}/${NEED} - ${Math.max(0, Math.ceil(this.timeLeft))}s left${this.allUp ? ' - ALL HEADS UP' : this.rising ? ' - HEADS RISING' : ''}`);
    } else {
      const p = this.game.player.position;
      if (!this.game.player.vehicle && !this.game.dead && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 49) {
        (this.game as any).interact?.offer({
          id: 'downtown-neon-balloon-drop-start', x: CX, y: 1, z: CZ, r: 6, priority: 5,
          label: `Start the balloon drop - ${PAY.petty} dollars, 6 bursts pay ${PAY.job} dollars`,
          act: () => this.start(),
        });
        this.setHud(`BALLOON DROP - 6 bursts pay ${PAY.job} dollars`);
      } else this.setHud('');
    }
    if (dx * dx + dz * dz < 120 * 120) for (const c of this.crowd) c.model.update(d);
    const pulse = this.active && this.allUp ? 2.4 + Math.sin(this.cycleT * 10) * 0.8 : this.active ? 1.0 : 0.35;
    if (Math.abs(this.lampMat.emissiveIntensity - pulse) > 0.05) this.lampMat.emissiveIntensity = pulse;
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  debug() {
    return { active: this.active, visible: this.group.visible, bursts: this.bursts, allUp: this.allUp, lookUp: Math.round(this.lookUp * 100) / 100, timeLeft: Math.max(0, Math.round(this.timeLeft)), penalties: this.penalties, best: this.best };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.clearCar();
    this.game.gfx.scene.remove(this.group);
    if (this.balloons) { this.balloons.geometry.dispose(); this.balloons = null; }
    if (this.lampHead) { this.lampHead.geometry.dispose(); this.lampHead = null; }
    this.lampMat.dispose();
    this.ring.remove();
    this.hud?.remove();
    this.setHud('');
    delete (this.game as any).downtownNeonBalloonDrop;
  }
}

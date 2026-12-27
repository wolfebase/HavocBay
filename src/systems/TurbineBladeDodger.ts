/**
 * S2043 - Turbine Blade Dodger. The blade is a clock: four ridge turbines
 * sweep at one steady beat, so you sprint between the poles in the gaps and
 * let the rhythm carry you across. Cross 4 gaps in 3 minutes for PAY.gig;
 * a blade clip or a pole stumble costs 10 s. Hours 16:00-19:00, on foot on
 * Turbine Ridge. Phone tier: crossings are tap offers, blades run hands-free.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = 800, CZ = -1288;
const TRACK_Z = -1276;                 // 14 m off the -1290 Ridge Track road line
const START_X = 770;
const GATES = [776, 788, 800, 812];    // turbine masts, west to east
const POLES = [782, 794, 806, 818];    // stumble poles, 3 m north of the track
const HUB_Y = 9;                       // hub height above local ground
const SPEED = 0.9;                     // rad/s - one steady, readable beat (~7 s)
const OPEN = 16, CLOSE = 19;
const ROUND_T = 180, NEED = 4, PENALTY = 10, NEAR2 = 300 * 300;
const SAFE_DANGER = 0.38;              // rad from horizontal = blade in the crossing path
const BLADE = 0xd8dee6, BLADE_SAFE = 0x7fe88a, BLADE_DANGER = 0xff5544;

const _m = new THREE.Matrix4();
const _c = new THREE.Color();

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count;
  const c = new THREE.Color(hex);
  const a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
function part(g: THREE.BufferGeometry, x: number, y: number, z: number, ry: number, hex: number): THREE.BufferGeometry {
  const n = g.index ? g.toNonIndexed() : g;
  n.deleteAttribute('uv');
  n.rotateY(ry); n.translate(x, y, z);
  return tint(n, hex);
}

export class TurbineBladeDodger implements System {
  static anchor = { x: CX, z: CZ, r: 140 };

  private group = new THREE.Group();
  private blades!: InstBatch;
  private gateRings: InstHandle[] = [];
  private startRing!: InstHandle;
  private poleBatch!: InstBatch;
  private runner: CharacterModel | null = null;
  private disposed = false;
  private gy = 35;

  private running = false;
  private counted: boolean[] = [false, false, false, false];
  private crossed = 0;
  private timeLeft = 0;
  private invuln = 0;                  // seconds after a clip before another clip can land
  private poleCd: number[] = [0, 0, 0, 0];
  private prevX = 0;
  private checkAcc = 0;                 // 10 Hz blade / pole check
  private lastSafe: boolean[] = [true, true, true, true];
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: START_X, z: TRACK_Z, color: '#ffd23f', size: 9 };
  private best = 0;

  constructor(private game: Game) {
    (game as any).turbineBladeDodger = this;
    this.gy = this.ground(CX, CZ);
    this.group.name = 'turbine-blade-dodger';
    this.group.userData.hero = true;
    game.gfx.scene.add(this.group);
    this.build();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    try { this.best = Number(JSON.parse(localStorage.getItem('havocbay-turbine-blade-dodger') ?? '{}').best) || 0; } catch { /* first run */ }
  }

  private ground(x: number, z: number): number {
    try { const y = (this.game as any).city?.heightAt?.(x, z); if (typeof y === 'number' && Number.isFinite(y)) return y; } catch { /* fallback */ }
    return 35; // Turbine Ridge
  }

  private build() {
    const gy = this.gy;
    props.add(this.group, 'stall', { x: START_X, z: TRACK_Z, rotY: Math.PI / 2, text: 'BLADE DODGE', color: 0xff9a2e });
    props.add(this.group, 'lamp', { x: START_X + 2, y: gy, z: TRACK_Z + 4, color: 0xffd27a });
    props.add(this.group, 'neon', { x: START_X + 1, y: gy + 4.2, z: TRACK_Z - 4.5, rotY: Math.PI / 2, text: 'BLADES', color: 0xff9a2e });
    props.add(this.group, 'crates', { x: START_X - 4, y: gy, z: TRACK_Z + 3, rotY: 0.25 });
    props.add(this.group, 'cones', { x: START_X + 6, y: gy, z: TRACK_Z + 4, rotY: 0.2 });

    // Towers, hubs, bases and the track edge - one merged mesh.
    const parts: THREE.BufferGeometry[] = [];
    for (const gx of GATES) {
      parts.push(part(new THREE.CylinderGeometry(0.45, 0.9, HUB_Y, 10), gx, gy + HUB_Y / 2, TRACK_Z, 0, 0x9aa4ae));
      parts.push(part(new THREE.SphereGeometry(0.85, 12, 8), gx, gy + HUB_Y, TRACK_Z, 0, 0x5b646d));
      parts.push(part(new THREE.CylinderGeometry(2.4, 2.8, 0.5, 14), gx, gy + 0.25, TRACK_Z, 0, 0x6d7278));
      parts.push(part(new THREE.BoxGeometry(0.5, 0.4, 0.5), gx, gy + 0.2, TRACK_Z + 2.2, 0, 0xff9a2e));
      parts.push(part(new THREE.BoxGeometry(0.5, 0.4, 0.5), gx, gy + 0.2, TRACK_Z - 2.2, 0, 0xff9a2e));
    }
    parts.push(part(new THREE.BoxGeometry(56, 0.25, 1.2), 794, gy + 0.12, TRACK_Z + 3.2, 0, 0x8a8f96)); // kerb line
    parts.push(part(new THREE.BoxGeometry(56, 0.25, 1.2), 794, gy + 0.12, TRACK_Z - 3.2, 0, 0x8a8f96));
    const merged = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (merged) {
      const mesh = new THREE.Mesh(merged, mats.std({ vertexColors: true, roughness: 0.8, metalness: 0.35 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }

    // One blade batch: 4 turbines x 3 blades, geometry rooted at the hub.
    if (!inst.hasKind('turbine-blade')) {
      const bg = new THREE.BoxGeometry(0.4, 6.8, 0.14);
      bg.translate(0, 3.4, 0);
      inst.defineKind('turbine-blade', bg, mats.std({ color: 0xffffff, roughness: 0.45, metalness: 0.5 }));
    }
    this.blades = inst.batch('turbine-blade', GATES.length * 3, { owner: this.group, color: BLADE });
    for (let i = 0; i < GATES.length; i++) {
      this.gateRings.push(inst.add('ring', { x: GATES[i], y: gy + 0.1, z: TRACK_Z, scale: 2.4, color: 0xffd23f, owner: this.group }));
    }
    this.startRing = inst.add('ring', { x: START_X, y: gy + 0.1, z: TRACK_Z, scale: 2.2, color: 0xffd23f, owner: this.group });

    // Four stumble poles, set once.
    this.poleBatch = inst.batch('pole', POLES.length, { owner: this.group, color: 0xff9a2e });
    for (let i = 0; i < POLES.length; i++) {
      _m.makeScale(0.45, 3.4, 0.45).setPosition(POLES[i], gy, TRACK_Z + 3);
      this.poleBatch.setMatrixAt(i, _m);
    }

    // Runner ped watching the beat from the stall.
    try {
      const m = new CharacterModel(MODELS.man ?? MODELS.woman);
      m.applyLook(randomLook('worker', false, () => 0.31));
      m.object.position.set(START_X + 2.5, gy, TRACK_Z + 1.5);
      m.object.rotation.y = Math.PI / 2;
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.group.add(m.object);
      this.runner = m;
    } catch { /* blades alone still play */ }
  }

  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= OPEN && h < CLOSE; }
  busy(): boolean { return this.running; }

  start() { if (!this.running) this.startRun(true); }
  stop() { this.endRun(false); }
  cancel() { this.endRun(false); }

  private startRun(force = false) {
    if (this.running || this.game.dead || this.game.player.vehicle) return;
    if (!force && !this.open()) { this.game.hud.toast('TURBINE BLADES', `Open ${OPEN}:00 - ${CLOSE}:00 - read the beat`); return; }
    this.running = true;
    this.counted = [false, false, false, false];
    this.crossed = 0; this.timeLeft = ROUND_T; this.invuln = 0; this.poleCd = [0, 0, 0, 0];
    this.prevX = this.game.player.position.x;
    this.game.bus.emit('mission', { kind: 'start', id: 'turbine-blade-dodger', text: 'Cross 4 gaps in the blade beat' });
    this.game.hud.toast('BLADE DODGE', `Cross ${NEED} gaps in ${ROUND_T / 60} min - cross when a blade stands vertical`);
    this.say('/assets/audio/kenney-interface-sounds/bong_001.ogg');
  }

  private endRun(ok: boolean) {
    if (!this.running) return;
    this.running = false; this.setHud('');
    if (ok) {
      this.game.bus.emit('mission', { kind: 'pass', id: 'turbine-blade-dodger' });
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'turbine blade dodger' });
      this.game.hud.toast('ALL FOUR GAPS CROSSED', `+${PAY.gig} dollars - you read the clock`);
      const left = Math.round(this.timeLeft);
      if (left > this.best) { this.best = left; try { localStorage.setItem('havocbay-turbine-blade-dodger', JSON.stringify({ best: this.best })); } catch { /* private */ } }
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'turbine-blade-dodger' });
      this.game.hud.toast('SHIFT OVER', 'The rotors keep their beat - run it again');
    }
  }

  private penalty(big: string, small: string) {
    this.timeLeft = Math.max(0, this.timeLeft - PENALTY);
    this.game.hud.toast(big, small);
    this.say('/assets/audio/kenney-interface-sounds/error_001.ogg');
  }

  private angle(i: number): number { return this.game.time * SPEED + i * 0.7; }

  /** Safe when no blade lies near horizontal (the crossing path). */
  private bladeSafe(i: number): boolean {
    const a = this.angle(i);
    for (let k = 0; k < 3; k++) {
      const b = a + (k * Math.PI * 2) / 3;
      const d = Math.abs(Math.atan2(Math.sin(b), Math.cos(b))); // 0 = horizontal
      if (d < SAFE_DANGER) return false;
    }
    return true;
  }

  private countGap(i: number) {
    if (this.counted[i]) return;
    this.counted[i] = true; this.crossed++;
    this.say('/assets/audio/kenney-interface-sounds/confirmation_001.ogg');
    if (this.crossed >= NEED) { this.endRun(true); return; }
    this.game.hud.toast(`GAP CROSSED ${this.crossed}/${NEED}`, 'Next rotor - watch its beat');
  }

  private clip(i: number) {
    if (this.invuln > 0) return;
    this.invuln = 2;
    this.penalty('BLADE CLIP', `The rotor caught you - ${PENALTY} s lost, wait for the vertical gap`);
    const p = this.game.player.position;
    p.x = GATES[i] - 4; // knocked back to the safe side
  }

  /** Tap crossing at a gate: only the gap pays, the blade punishes. */
  private crossGate(i: number) {
    if (!this.running) { this.startRun(); return; }
    if (this.counted[i]) return;
    if (this.bladeSafe(i)) {
      const p = this.game.player.position;
      p.x = GATES[i] + 3; p.z = TRACK_Z;
      this.countGap(i);
    } else this.clip(i);
  }

  private say(path: string) {
    try { (this.game as any).audio?.play(path, { volume: 0.5 }); } catch { /* no audio */ }
  }

  /** 10 Hz: blade clips and pole stumbles, only near the ridge. */
  private check10Hz() {
    if (!this.running) return;
    const p = this.game.player.position;
    const dz = Math.abs(p.z - TRACK_Z);
    if (dz > 6) return;
    for (let i = 0; i < GATES.length; i++) {
      if (this.counted[i]) continue;
      const dx = p.x - GATES[i];
      if (Math.abs(dx) < 3 && !this.bladeSafe(i) && this.invuln <= 0) { this.clip(i); return; }
    }
    for (let i = 0; i < POLES.length; i++) {
      if (this.poleCd[i] > 0) continue;
      const dx = p.x - POLES[i], dzz = p.z - (TRACK_Z + 3);
      if (dx * dx + dzz * dzz < 1.7) {
        this.poleCd[i] = 3;
        this.penalty('POLE STUMBLE', `Tripped on a pole - ${PENALTY} s lost`);
        p.z = TRACK_Z + 1; // staggered back onto the track
        return;
      }
    }
  }

  update(dt: number) {
    if (this.disposed) return;
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR2;
    this.group.visible = near;
    if (!near) return;

    const gy = this.gy;
    // Blades spin on the same beat whether or not a round is live.
    for (let i = 0; i < GATES.length; i++) {
      const a = this.angle(i);
      const safe = this.bladeSafe(i);
      for (let k = 0; k < 3; k++) {
        _m.makeRotationZ(a + (k * Math.PI * 2) / 3);
        _m.setPosition(GATES[i], gy + HUB_Y, TRACK_Z);
        this.blades.setMatrixAt(i * 3 + k, _m);
      }
      if (safe !== this.lastSafe[i]) {
        this.lastSafe[i] = safe;
        const col = _c.setHex(safe ? BLADE_SAFE : BLADE_DANGER);
        for (let k = 0; k < 3; k++) this.blades.setColorAt(i * 3 + k, col);
      }
    }
    if (this.runner && dx * dx + dz * dz < 120 * 120) this.runner.update(dt);

    const p = this.game.player.position;
    const onFoot = !this.game.player.vehicle && !this.game.dead;
    const nearStart = onFoot && (p.x - START_X) ** 2 + (p.z - TRACK_Z) ** 2 < 36;

    if (this.running) {
      this.timeLeft -= d;
      if (this.timeLeft <= 0) { this.timeLeft = 0; this.endRun(false); return; }
      if (this.invuln > 0) this.invuln -= d;
      for (let i = 0; i < 4; i++) if (this.poleCd[i] > 0) this.poleCd[i] -= d;

      // Sprinting through a gate in the gap counts, as does a tap crossing.
      for (let i = 0; i < GATES.length; i++) {
        if (!this.counted[i] && this.prevX < GATES[i] - 0.5 && p.x >= GATES[i] - 0.5 && Math.abs(p.z - TRACK_Z) < 3) {
          if (this.bladeSafe(i)) this.countGap(i);
          else if (this.invuln <= 0) this.clip(i);
        }
      }
      this.prevX = p.x;

      this.checkAcc += d;
      if (this.checkAcc >= 0.1) { this.checkAcc = 0; this.check10Hz(); }
      const mins = Math.floor(this.timeLeft / 60), secs = Math.floor(this.timeLeft % 60);
      const next = this.counted.findIndex((c) => !c);
      this.setHud(`BLADES ${this.crossed}/${NEED} - ${mins}:${String(secs).padStart(2, '0')} - ${next >= 0 && this.bladeSafe(next) ? 'GAP OPEN - GO' : 'WAIT FOR THE BEAT'}`);
      this.blip.x = next >= 0 ? GATES[next] : START_X; this.blip.z = TRACK_Z;
      this.game.frameBlips.push(this.blip);
    } else {
      this.setHud(nearStart ? (this.open() ? `BLADE DODGE - cross ${NEED} gaps, ${PAY.gig} dollars` : `Opens ${OPEN}:00 - ${CLOSE}:00`) : '');
      if (nearStart && this.open()) this.game.frameBlips.push(this.blip);
    }

    const it = (this.game as any).interact;
    if (!it || typeof it.offer !== 'function' || !onFoot) return;
    if (!this.running && nearStart) {
      it.offer({
        id: 'turbine-blade-dodger-start', x: START_X, y: gy + 1, z: TRACK_Z, r: 6, priority: 3,
        label: this.open() ? `Start blade dodge - ${NEED} gaps, ${PAY.gig} dollars` : `Opens ${OPEN}:00 - ${CLOSE}:00`,
        act: () => this.startRun(),
      });
      return;
    }
    if (this.running) {
      for (let i = 0; i < GATES.length; i++) {
        if (this.counted[i]) continue;
        if ((p.x - GATES[i]) ** 2 + (p.z - TRACK_Z) ** 2 < 36) {
          const safe = this.bladeSafe(i);
          it.offer({
            id: `turbine-blade-dodger-gate-${i}`, x: GATES[i], y: gy + 1, z: TRACK_Z, r: 6, priority: 3,
            label: safe ? `Cross the gap ${this.crossed + 1}/${NEED} - GAP OPEN` : `Cross the gap - blade in the way`,
            act: () => this.crossGate(i),
          });
          return;
        }
      }
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  debug() {
    return {
      active: this.running, visible: this.group.visible,
      crossed: this.crossed, timeLeft: Math.round(this.timeLeft),
      safe: [0, 1, 2, 3].map((i) => this.bladeSafe(i)), open: this.open(), gy: this.gy, best: this.best,
    };
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.running = false;
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.blades?.dispose();
    for (const h of this.gateRings) h.remove();
    this.poleBatch?.dispose();
    this.startRing?.remove();
    this.hud?.remove();
    delete (this.game as any).turbineBladeDodger;
  }
}

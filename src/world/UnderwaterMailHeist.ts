/**
 * S1182 - Underwater Mail Heist. A sunken post wreck on the reef at
 * (320, 780), 18:00-23:00. Swim down (or dive in the submersible) and
 * start a 4-minute heist: lift 4 blipped mail sacks in order (hold 1.5 s
 * each, PAY.petty each, +25% while wanted), mind the current that shifts
 * every 25 s (a lift during a shift costs 10 s), and dodge the diver ped
 * patrolling the reef (a catch costs 10 s). Finish pays PAY.heist.
 * Perf: one merged reef kit + one instanced coral reef, 4 shared-geometry
 * sack meshes, one ped, one blip. Skipped outside hours / camera > 350 m.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from '../systems/Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = 320, CZ = 780;
const BED = -9.5;                 // seabed height at the reef
const SACK_Y = BED + 1.3;
const START_H = 18, END_H = 23;
const NEAR = 350;
const HEIST_T = 240;              // 4 minutes
const SHIFT_EVERY = 25;
const SHIFT_WINDOW = 4;           // seconds after a shift when lifts cost time
const HOLD_TIME = 1.5;
const SACK_OFFSETS: [number, number][] = [[-18, -12], [14, -16], [20, 14], [-16, 16]];
const CURRENT_NAMES = ['N', 'E', 'S', 'W'];
const CURRENT_VEC: [number, number][] = [[0, -1], [1, 0], [0, 1], [-1, 0]];

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex);
  const n = g.attributes.position.count;
  const a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}

export class UnderwaterMailHeist implements System {
  static anchor = { x: CX, z: CZ, r: 110 };

  private group = new THREE.Group();
  private kitGeo: THREE.BufferGeometry | null = null;
  private reefGeo: THREE.BufferGeometry | null = null;
  private sackGeo: THREE.BufferGeometry | null = null;
  private reef: THREE.InstancedMesh | null = null;
  private sacks: THREE.Mesh[] = [];
  private ring: InstHandle;
  private arrow: InstHandle;
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;

  private active = false;
  private lifted = 0;
  private timeLeft = 0;
  private shiftTimer = SHIFT_EVERY;
  private shiftWindow = 0;
  private currentDir = 0;
  private catchCd = 0;
  private phase = 0;
  private lastRingSack = -1;
  private lastArrowDir = -1;
  private lastArrowVis = false;

  private ped: CharacterModel | null = null;
  private pedX = CX; private pedZ = CZ;
  private pedWp = 0;
  private readonly pedWps: [number, number][] = [[-22, -14], [22, -10], [24, 18], [-20, 20], [-26, 0]];

  private mat = new THREE.Matrix4();
  private quat = new THREE.Quaternion();
  private euler = new THREE.Euler();
  private pos = new THREE.Vector3();
  private scl = new THREE.Vector3();
  private tmpCol = new THREE.Color();

  constructor(private game: Game) {
    (game as any).underwaterMailHeist = this;
    this.group.name = 'underwater-mail-heist';
    this.group.visible = false;
    this.buildKit();
    this.buildReef();
    this.buildSacks();
    this.ring = inst.add('ring', { x: CX, y: SACK_Y + 0.1, z: CZ, scale: 2.4, color: 0xffd23f, owner: this.group });
    this.ring.setVisible(false);
    this.arrow = inst.add('arrow', { x: CX, y: BED + 2.4, z: CZ, scale: 2, color: 0x39e6ff, owner: this.group });
    this.arrow.setVisible(false);
    game.gfx.scene.add(this.group);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.hud.style.display = 'none';
    game.hud.region('bc').appendChild(this.hud);
  }

  busy(): boolean { return this.active; }

  private buildKit() {
    const parts: THREE.BufferGeometry[] = [];
    // Seabed platform, sunken post wreck and crate stacks.
    parts.push(tint(new THREE.BoxGeometry(30, 0.6, 24).translate(CX, BED + 0.3, CZ), 0x5a4a38));
    parts.push(tint(new THREE.BoxGeometry(30.6, 0.15, 24.6).translate(CX, BED + 0.65, CZ), 0x8a7a5c));
    parts.push(tint(new THREE.BoxGeometry(12, 3.2, 6).translate(CX - 4, BED + 2.2, CZ - 5).rotateY(0.18), 0x3a4a58));
    parts.push(tint(new THREE.BoxGeometry(12.4, 0.5, 6.4).translate(CX - 4, BED + 3.9, CZ - 5).rotateY(0.18), 0x2a343e));
    parts.push(tint(new THREE.BoxGeometry(5, 2.6, 2.2).translate(CX + 9, BED + 1.9, CZ + 3), 0x7a5230));
    parts.push(tint(new THREE.BoxGeometry(5.4, 0.25, 2.6).translate(CX + 9, BED + 3.3, CZ + 3), 0xb88a50));
    for (const [dx, dz] of [[-8, 8], [-6.5, 8.5], [-7.2, 6.8], [6, -9], [7.5, -8.5]] as const) {
      parts.push(tint(new THREE.BoxGeometry(1.4, 1.4, 1.4).translate(CX + dx, BED + 1.35, CZ + dz).rotateY(dx * 0.2), 0x9a6a3a));
    }
    // Mail sign board and a surface buoy mast (visible from the air).
    parts.push(tint(new THREE.BoxGeometry(7, 1.4, 0.2).translate(CX, BED + 3.6, CZ + 9), 0xffd23e));
    parts.push(tint(new THREE.CylinderGeometry(0.15, 0.2, 3.2, 8).translate(CX, 1.6, CZ), 0xc2262c));
    parts.push(tint(new THREE.SphereGeometry(0.55, 10, 8).translate(CX, 3.4, CZ), 0xffd23f));
    parts.push(tint(new THREE.TorusGeometry(1.1, 0.12, 6, 20).rotateX(Math.PI / 2).translate(CX, 0.3, CZ), 0xffe9b0));
    const geo = mergeGeometries(parts.map((p) => p.toNonIndexed()), false);
    if (!geo) return;
    this.kitGeo = geo;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85, metalness: 0.08 }));
    mesh.name = 'underwater-mail-heist-kit';
    mesh.castShadow = false; mesh.receiveShadow = true;
    this.group.add(mesh);
  }

  private buildReef() {
    // One merged coral/kelp frond, instanced around the reef.
    const parts: THREE.BufferGeometry[] = [];
    parts.push(tint(new THREE.ConeGeometry(0.35, 1.6, 7).translate(0, 0.8, 0), 0xff6a8a));
    for (const [dx, dz, h] of [[-0.5, 0.2, 1.2], [0.5, -0.2, 1.4], [0.1, 0.4, 1.0]] as const) {
      const c = new THREE.ConeGeometry(0.24, h, 6); c.translate(dx, h / 2, dz); parts.push(tint(c, 0xff9a5a));
    }
    const blade = new THREE.BoxGeometry(0.18, 3.2, 0.05); blade.translate(0.7, 1.6, 0); parts.push(tint(blade, 0x2e9e5b));
    const geo = mergeGeometries(parts.map((p) => p.toNonIndexed()), false);
    if (!geo) return;
    this.reefGeo = geo;
    this.reef = new THREE.InstancedMesh(geo, mats.std({ vertexColors: true, roughness: 0.7, metalness: 0.05 }), 40);
    this.reef.name = 'underwater-mail-heist-reef';
    this.reef.frustumCulled = false;
    let seed = 1182;
    const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
    for (let i = 0; i < 40; i++) {
      const a = rnd() * Math.PI * 2, r = 14 + rnd() * 24;
      this.euler.set((rnd() - 0.5) * 0.3, rnd() * Math.PI * 2, (rnd() - 0.5) * 0.3);
      this.quat.setFromEuler(this.euler);
      const s = 0.9 + rnd() * 1.5;
      this.scl.set(s, s, s);
      this.mat.compose(this.pos.set(CX + Math.cos(a) * r, BED + 0.6, CZ + Math.sin(a) * r * 0.85), this.quat, this.scl);
      this.reef.setMatrixAt(i, this.mat);
      this.tmpCol.setHSL(0.85 + rnd() * 0.2, 0.7, 0.55);
      this.reef.setColorAt(i, this.tmpCol);
    }
    if (this.reef.instanceColor) this.reef.instanceColor.needsUpdate = true;
    this.group.add(this.reef);
  }

  private buildSacks() {
    const parts: THREE.BufferGeometry[] = [];
    parts.push(tint(new THREE.BoxGeometry(1.2, 0.85, 0.75).translate(0, 0.45, 0), 0xd8a84a));
    parts.push(tint(new THREE.BoxGeometry(1.3, 0.22, 0.85).translate(0, 0.95, 0), 0xb8892f));
    parts.push(tint(new THREE.BoxGeometry(0.16, 0.9, 0.78).translate(-0.3, 0.45, 0), 0x8a5a24));
    parts.push(tint(new THREE.BoxGeometry(0.16, 0.9, 0.78).translate(0.3, 0.45, 0), 0x8a5a24));
    const geo = mergeGeometries(parts.map((p) => p.toNonIndexed()), false);
    if (!geo) return;
    this.sackGeo = geo;
    const mat = mats.std({ vertexColors: true, roughness: 0.75, emissive: 0x554400, emissiveIntensity: 0.5 });
    for (let i = 0; i < SACK_OFFSETS.length; i++) {
      const m = new THREE.Mesh(geo, mat);
      m.name = `mail-sack-${i}`;
      m.castShadow = false; m.receiveShadow = true;
      m.position.set(CX + SACK_OFFSETS[i][0], SACK_Y, CZ + SACK_OFFSETS[i][1]);
      m.visible = false;
      this.group.add(m);
      this.sacks.push(m);
    }
  }

  private inWater(): boolean {
    const p = this.game.player;
    if ((this.game as any).swimming?.swimming === true) return true;
    if (p.position.y < -2) return true; // deep: submersible dive drives the player
    try { if ((this.game as any).submersible?.debug?.().active === true) return true; } catch { /* no sub */ }
    return false;
  }

  private startHeist() {
    if (this.active) return;
    this.active = true;
    this.lifted = 0;
    this.timeLeft = HEIST_T;
    this.shiftTimer = SHIFT_EVERY;
    this.shiftWindow = 0;
    this.currentDir = (Math.random() * 4) | 0;
    this.catchCd = 0;
    this.lastRingSack = -1;
    for (const s of this.sacks) s.visible = true;
    this.spawnDiver();
    this.game.bus.emit('mission', { kind: 'start', id: 'underwater-mail-heist', text: 'Lift 4 mail sacks' });
    this.game.bus.emit('toast', { big: 'MAIL HEIST!', small: 'Lift 4 sacks in 4 minutes - watch the current' });
    this.lastHud = '';
  }

  private endHeist(ok: boolean, why: string) {
    if (!this.active) return;
    this.active = false;
    this.removeDiver();
    for (const s of this.sacks) s.visible = false;
    this.ring.setVisible(false);
    this.arrow.setVisible(false);
    this.lastArrowVis = false; this.lastRingSack = -1;
    this.setHud('');
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.heist, reason: 'Underwater mail heist' });
      this.game.bus.emit('crime', { kind: 'mail-heist', heat: 80, position: this.game.player.position.clone() });
      this.game.bus.emit('mission', { kind: 'pass', id: 'underwater-mail-heist' });
      this.game.bus.emit('toast', { big: 'HEIST BANKED!', small: `${PAY.heist} dollars - the post office notices` });
      (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.6, position: this.game.player.position });
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'underwater-mail-heist' });
      this.game.bus.emit('toast', { big: 'HEIST FAILED', small: why });
    }
  }

  private liftSack() {
    if (!this.active || this.lifted >= this.sacks.length) return;
    const idx = this.lifted;
    if (this.shiftWindow > 0) {
      this.timeLeft -= 10;
      this.game.bus.emit('toast', { big: 'CURRENT SHIFT!', small: 'Lifted mid-shift: -10 seconds' });
    }
    const wanted = this.game.wanted?.level ?? 0;
    const pay = wanted > 0 ? Math.round(PAY.petty * 1.25) : PAY.petty;
    this.game.bus.emit('cash', { amount: pay, reason: 'Stolen mail sack' });
    this.game.bus.emit('toast', { big: `SACK ${idx + 1} OF 4`, small: wanted > 0 ? `+${pay} dollars (wanted bonus)` : `+${pay} dollars` });
    (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: this.game.player.position });
    this.sacks[idx].visible = false;
    this.lifted++;
    if (this.lifted >= this.sacks.length) { this.endHeist(true, ''); return; }
    this.lastRingSack = -1;
  }

  private spawnDiver() {
    this.removeDiver();
    this.ped = new CharacterModel(MODELS.man);
    this.ped.applyLook(randomLook('worker', false, () => 0.31));
    this.ped.whenReady.then(() => { if (!this.disposed && this.ped) this.ped.play('walk', 0); }).catch(() => {});
    this.pedX = CX - 22; this.pedZ = CZ - 14; this.pedWp = 1;
    this.ped.object.position.set(this.pedX, BED + 0.6, this.pedZ);
    this.group.add(this.ped.object);
  }

  private removeDiver() {
    if (this.ped) { this.group.remove(this.ped.object); this.ped = null; }
  }

  private updateDiver(dt: number) {
    if (!this.ped) return;
    const wp = this.pedWps[this.pedWp];
    const tx = CX + wp[0] + CURRENT_VEC[this.currentDir][0] * 2;
    const tz = CZ + wp[1] + CURRENT_VEC[this.currentDir][1] * 2;
    const dx = tx - this.pedX, dz = tz - this.pedZ;
    const d = Math.hypot(dx, dz);
    if (d < 1.5) { this.pedWp = (this.pedWp + 1) % this.pedWps.length; return; }
    const sp = 3.1;
    this.pedX += (dx / d) * sp * dt;
    this.pedZ += (dz / d) * sp * dt;
    this.ped.object.position.set(this.pedX, BED + 0.6 + Math.sin(this.phase * 2.2) * 0.15, this.pedZ);
    this.ped.object.rotation.y = Math.atan2(dx, dz);
    this.ped.update(dt);
    // Caught by the diver.
    this.catchCd -= dt;
    const p = this.game.player.position;
    if (this.catchCd <= 0 && Math.hypot(p.x - this.pedX, p.z - this.pedZ) < 3) {
      this.catchCd = 8;
      this.timeLeft -= 10;
      this.game.wanted?.addHeat(25);
      this.game.bus.emit('toast', { big: 'CAUGHT BY THE DIVER!', small: '-10 seconds - break away' });
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    if (dt <= 0 || this.disposed) return;
    this.phase += dt;
    const cam = this.game.gfx.camera.position;
    const camDist = Math.hypot(cam.x - CX, cam.z - CZ);
    const tod = this.game.gfx.timeOfDay;
    const open = tod >= START_H && tod < END_H;
    const near = camDist <= NEAR;

    if (!open && !this.active) { this.group.visible = false; this.setHud(''); return; }
    this.group.visible = near;
    if (!near && !this.active) return;

    // Heist clock runs even if the camera drifts (cheap, no visuals).
    if (this.active) {
      if (this.game.dead) { this.endHeist(false, 'You went down'); return; }
      this.timeLeft -= dt;
      this.shiftTimer -= dt;
      if (this.shiftTimer <= 0) {
        this.shiftTimer = SHIFT_EVERY;
        this.currentDir = (this.currentDir + 1) % 4;
        this.shiftWindow = SHIFT_WINDOW;
        this.game.bus.emit('toast', { big: 'CURRENT SHIFTS', small: `Now running ${CURRENT_NAMES[this.currentDir]} - lifts cost 10 s for ${SHIFT_WINDOW} s` });
      }
      if (this.shiftWindow > 0) this.shiftWindow -= dt;
      if (this.timeLeft <= 0) { this.endHeist(false, 'The tide turned - time ran out'); return; }
      // Next sack: blip, ring, bob.
      const idx = this.lifted;
      if (idx < this.sacks.length) {
        const s = this.sacks[idx];
        if (s) {
          this.blip.x = s.position.x; this.blip.z = s.position.z;
          this.game.frameBlips.push(this.blip);
          s.position.y = SACK_Y + Math.sin(this.phase * 2 + idx * 1.3) * 0.18;
          s.rotation.y = this.phase * 0.7 + idx;
          if (this.lastRingSack !== idx) {
            this.lastRingSack = idx;
            this.ring.set(s.position.x, SACK_Y + 0.1, s.position.z, 2.4);
            this.ring.setColor(0xffd23f);
            this.ring.setVisible(true);
          }
        }
      }
      if (this.lastArrowVis !== true || this.lastArrowDir !== this.currentDir) {
        this.lastArrowVis = true; this.lastArrowDir = this.currentDir;
        this.arrow.set(CX, BED + 2.4, CZ, 2, Math.atan2(CURRENT_VEC[this.currentDir][0], CURRENT_VEC[this.currentDir][1]));
        this.arrow.setVisible(true);
      }
      if (near) this.updateDiver(dt);
      const secs = Math.max(0, Math.ceil(this.timeLeft));
      this.setHud(`MAIL HEIST - sack ${this.lifted}/4 - ${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')} - current ${CURRENT_NAMES[this.currentDir]}${this.shiftWindow > 0 ? ' (SHIFT!)' : ` (shift in ${Math.ceil(this.shiftTimer)}s)`}`);
      if (!near) return;
      // Lift the next sack (hold 1.5 s). vehicleOk: a submersible counts.
      if (this.inWater() && idx < this.sacks.length) {
        const s = this.sacks[idx];
        const wanted = this.game.wanted?.level ?? 0;
        (this.game as any).interact?.offer({
          id: `mail-sack-${idx}`, x: s.position.x, y: SACK_Y, z: s.position.z, r: 9, priority: 4, hold: HOLD_TIME, vehicleOk: true,
          label: wanted > 0 ? `Lift mail sack ${idx + 1} of 4 - wanted bonus` : `Lift mail sack ${idx + 1} of 4`,
          act: () => this.liftSack(),
        });
      }
      return;
    }

    // Idle: only offer a start while open, in the water, near the reef.
    if (!open || !near) return;
    const p = this.game.player.position;
    if (this.inWater() && Math.hypot(p.x - CX, p.z - CZ) < 32) {
      (this.game as any).interact?.offer({
        id: 'mail-heist-start', x: CX, y: BED + 2, z: CZ, r: 12, priority: 3, vehicleOk: true,
        label: `Steal the mail sacks - 4 sacks, ${HEIST_T / 60} minutes`,
        act: () => this.startHeist(),
      });
    }
  }

  debug() {
    return {
      active: this.active, visible: this.group.visible, busy: this.active,
      lifted: this.lifted, timeLeft: Math.max(0, Math.round(this.timeLeft)),
      current: CURRENT_NAMES[this.currentDir], tod: +this.game.gfx.timeOfDay.toFixed(2),
    };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.removeDiver();
    this.game.gfx.scene.remove(this.group);
    this.ring.remove();
    this.arrow.remove();
    for (const g of [this.kitGeo, this.reefGeo, this.sackGeo]) g?.dispose();
    this.hud?.remove();
    delete (this.game as any).underwaterMailHeist;
  }
}

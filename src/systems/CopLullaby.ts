import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import { VEHICLE_SPECS } from '../entities/Vehicle';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { prop } from '../render/PropInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { keyHint } from '../ui/KeyHint';

const CX = 11, CZ = 328;
const NEAR = 300;
const BEAT = 2; // seconds between honks on the lull beat
const RUN_TIME = 240;
const LULL_AT = 0.8;
const POINTS: { x: number; z: number }[] = [
  { x: CX, z: CZ }, { x: 82, z: CZ }, { x: 82, z: 246 }, { x: 0, z: 246 }, { x: 0, z: 410 },
];
const _m = new THREE.Matrix4();
const _v = new THREE.Vector3();
const _c = new THREE.Color();

function wrapPi(a: number): number { return Math.atan2(Math.sin(a), Math.cos(a)); }
function nearRoad(v: number): number { return Math.round(v / 82) * 82; }

export class CopLullaby implements System {
  static anchor = { x: CX, z: CZ, r: 140 };
  private group = new THREE.Group();
  private arch: THREE.Object3D | null = null;
  private ring!: InstHandle;
  private zzz!: InstHandle;
  private cones!: InstBatch;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#7ee8ff', size: 9 };
  private disposed = false;

  private active = false;
  private cop: Vehicle | null = null;
  private wagon: Vehicle | null = null;
  private fallback: THREE.Group | null = null;
  private cx = CX + 18; private cz = CZ; private cyaw = 0;
  private drowsy = 0;
  private timeLeft = 0;
  private startT = 0;
  private pointIdx = 0;
  private done: boolean[] = [];
  private wokeT = 0; // seconds left of woken boost
  private wakeCd = 0;
  private beatAcc = 0;
  private lastBeatShown = -1;
  private myGeos: THREE.BufferGeometry[] = [];

  constructor(private game: Game) {
    (game as any).copLullaby = this;
    this.group.name = 'cop-lullaby';
    this.game.gfx.scene.add(this.group);
    this.build();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#aee9ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.hud.style.display = 'none';
    try { game.hud.region('bc').appendChild(this.hud); } catch { /* HUD region optional */ }
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.stop(false, 'WIPED OUT', 'The cop woke up to an empty street'); });
  }

  private build() {
    // Arch over the z=328 road, hidden until a run starts; LULL sign 11.5 m off the road centre on the pavement.
    const arch = props.add(this.group, 'gantry', { x: 0, y: 0, z: CZ, rotY: Math.PI / 2, text: 'LULL', color: 0x35c8ff });
    arch.userData.noBatch = true; arch.visible = false; this.arch = arch;
    props.add(this.group, 'sign', { x: CX, z: CZ + 11.5, rotY: Math.PI, text: 'LULL', color: 0x35c8ff });
    props.add(this.group, 'lamp', { x: CX, z: CZ + 9 });
    props.add(this.group, 'stall', { x: CX, z: CZ - 10, rotY: -Math.PI / 2, text: 'NIGHT OWL', color: 0x35c8ff });
    // One cone batch on the sidewalk only (x=11, clear of the 6.4 m lanes);
    // the 5 places with z within 9.5 m of CZ (328) are left out, so 4 cones remain.
    this.cones = inst.batch(prop('coneUnit'), 4, { owner: this.group, base: new THREE.Matrix4().makeScale(0.35, 0.75, 0.35), color: 0xff7722 });
    for (let i = 0; i < 4; i++) { _m.makeTranslation(CX, 0, CZ + [-14, -10.5, 10.5, 14][i]); this.cones.setMatrixAt(i, _m); }
    this.ring = inst.add('ring', { x: CX, y: 0.05, z: CZ, scale: 5, color: 0x7ee8ff, owner: this.group, visible: false });
    this.zzz = inst.add('orb', { x: CX, y: 3.2, z: CZ, scale: 0.45, color: 0x9df2ff, owner: this.group, visible: false });
  }

  private canSpawn(): boolean { return typeof (this.game as any).spawnVehicle === 'function'; }

  private makeFallbackCop() {
    const parts: THREE.BufferGeometry[] = [];
    const body = new THREE.BoxGeometry(2, 0.7, 4.4).toNonIndexed(); body.translate(0, 0.7, 0); parts.push(body);
    const cabin = new THREE.BoxGeometry(1.8, 0.65, 2.2).toNonIndexed(); cabin.translate(0, 1.35, -0.3); parts.push(cabin);
    const light = new THREE.BoxGeometry(1.6, 0.18, 0.5).toNonIndexed(); light.translate(0, 1.75, -0.3); parts.push(light);
    const geo = mergeGeometries(parts, false); parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.myGeos.push(geo);
    const g = new THREE.Group();
    const m1 = new THREE.Mesh(geo, mats.std({ color: 0x1c2f6e, roughness: 0.35, metalness: 0.4 }));
    m1.castShadow = false; g.add(m1);
    this.fallback = g; this.group.add(g);
  }

  start() {
    if (this.active) return;
    const h = this.game.gfx.timeOfDay;
    if (h < 17 || h >= 23) { this.game.hud.toast('TOO EARLY', 'The lull shift runs 17:00-23:00'); return; }
    const p = this.game.player.position;
    this.cx = p.x + 16; this.cz = p.z; this.cyaw = Math.atan2(p.x - this.cx, p.z - this.cz);
    this.active = true; if (this.arch) this.arch.visible = true; this.timeLeft = RUN_TIME; this.startT = this.game.time;
    this.pointIdx = 0; this.done = POINTS.map(() => false);
    this.drowsy = 0; this.wokeT = 0; this.wakeCd = 0; this.beatAcc = 0;
    const spawn = (this.game as any).spawnVehicle as Game['spawnVehicle'] | undefined;
    if (spawn && 'police' in VEHICLE_SPECS) {
      try { this.cop = spawn.call(this.game, 'police', _v.set(this.cx, 0.9, this.cz), this.cyaw, 0x1c2f6e); this.cop.input.handbrake = false; } catch { this.cop = null; }
    }
    if (!this.cop) { if (!this.fallback) this.makeFallbackCop(); }
    if (spawn && 'sedan' in VEHICLE_SPECS) {
      try { this.wagon = spawn.call(this.game, 'sedan', _v.set(CX, 0.9, CZ + 18), Math.PI, 0x35c8ff); this.wagon.input.handbrake = true; } catch { this.wagon = null; }
    }
    this.game.bus.emit('mission', { kind: 'start', id: 'cop-lullaby', text: 'Lull the cop at 5 points' });
    this.game.hud.toast('LULL THE COP', `Honk on the 2 s beat - ${keyHint('E', true)} to honk`);
    this.sound('select_001.ogg', 0.5);
    this.ring.setVisible(true);
  }

  stop(ok: boolean, big: string, small: string) {
    if (!this.active) return;
    this.active = false; if (this.arch) this.arch.visible = false;
    if (this.cop && !this.cop.destroyed && this.game.player.vehicle !== this.cop) { try { this.game.removeVehicle(this.cop); } catch { /* already gone */ } }
    this.cop = null;
    if (this.wagon && !this.wagon.destroyed && this.game.player.vehicle !== this.wagon) { try { this.game.removeVehicle(this.wagon); } catch { /* already gone */ } }
    this.wagon = null;
    if (this.fallback) { this.group.remove(this.fallback); this.fallback = null; }
    this.ring.setVisible(false); this.zzz.setVisible(false);
    this.setHud('');
    this.game.hud.toast(big, small);
    this.game.bus.emit('mission', { kind: ok ? 'pass' : 'fail', id: 'cop-lullaby' });
    this.sound(ok ? 'success_001.ogg' : 'error_001.ogg', 0.55);
  }

  private honk() {
    if (!this.active || this.disposed) return;
    const now = this.game.time;
    const phase = ((now - this.startT) % BEAT + BEAT) % BEAT;
    const off = Math.min(phase, BEAT - phase);
    const p = this.game.player.position;
    const near = this.copPosDist(p);
    if (near > 90) { this.game.hud.toast('TOO FAR', 'Get within earshot of the cop'); return; }
    if (off <= 0.35) {
      this.drowsy = Math.min(1, this.drowsy + 0.18);
      this.sound('bong_001.ogg', 0.6);
      this.game.hud.toast('ON THE BEAT', `Drowsy ${Math.round(this.drowsy * 100)}%`);
      this.ring.setColor(0x3cdc5a);
    } else {
      const was = this.drowsy;
      this.drowsy = Math.max(0, this.drowsy - 0.35);
      this.sound('error_001.ogg', 0.5);
      if (was >= 0.3 && this.wakeCd <= 0) { // fully woken penalty
        this.wakeCd = 8; this.wokeT = 6; this.timeLeft = Math.max(0, this.timeLeft - 10);
        try { this.game.wanted.addHeat(15); } catch { /* heat optional */ }
        this.game.hud.toast('HE WOKE UP', '-10 s and +15 heat');
      } else this.game.hud.toast('OFF BEAT', 'The cop perks up');
      this.ring.setColor(0xff5544);
    }
  }

  private copPosDist(p: THREE.Vector3): number {
    if (this.cop && !this.cop.destroyed) return Math.hypot(this.cop.position.x - p.x, this.cop.position.z - p.z);
    return Math.hypot(this.cx - p.x, this.cz - p.z);
  }

  private sound(file: string, vol: number) {
    try { (this.game as any).audio?.play(`/assets/audio/kenney-interface-sounds/${file}`, { volume: vol, position: _v.set(this.cx, 1, this.cz) }); } catch { /* audio optional */ }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  busy(): boolean { return this.active; }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    if (dx * dx + dz * dz > NEAR * NEAR && !this.active) { this.group.visible = false; return; }
    this.group.visible = true;
    if (this.disposed) return;
    const d = Math.min(dt, 0.05);
    const h = this.game.gfx.timeOfDay;
    const open = h >= 17 && h < 23;
    const p = this.game.player.position;

    if (!this.active) {
      this.setHud('');
      if (open && !this.game.dead && p.distanceToSquared(_v.set(CX, 0, CZ)) < 49) {
        (this.game as any).interact?.offer({ id: 'cop-lullaby-start', x: CX, y: 1, z: CZ, r: 7, priority: 3, vehicleOk: true, label: `Start the lull - ${PAY.job} dollars a point`, act: () => this.start() });
      }
      return;
    }

    this.timeLeft -= d;
    this.wokeT = Math.max(0, this.wokeT - d);
    this.wakeCd = Math.max(0, this.wakeCd - d);
    this.drowsy = Math.max(0, this.drowsy - d * 0.02);
    if (this.timeLeft <= 0) { this.stop(false, 'TIME UP', 'The cop stays awake'); return; }

    // Chase: steer to the player, but snap through the road grid so he stays drivable.
    const target = this.steerTarget(p);
    this.driveCop(d, target.x, target.z);
    this.syncCop();

    // Beat check at 10 Hz, only near the cop: flash the ring on the beat.
    this.beatAcc += d;
    if (this.beatAcc >= 0.1) {
      this.beatAcc = 0;
      if (this.copPosDist(p) < 80) {
        const beatIdx = Math.floor((this.game.time - this.startT) / BEAT);
        if (beatIdx !== this.lastBeatShown) { this.lastBeatShown = beatIdx; this.ring.setColor(this.drowsy >= LULL_AT ? 0x3cdc5a : 0x7ee8ff); }
      }
    }
    // Ring on the next point, pulsing with the beat.
    const pt = POINTS[this.pointIdx];
    if (pt && !this.done[this.pointIdx]) {
      const phase = ((this.game.time - this.startT) % BEAT + BEAT) % BEAT;
      this.ring.set(pt.x, 0.05, pt.z, 4.5 + (1 - phase / BEAT) * 1.5);
      this.blip.x = pt.x; this.blip.z = pt.z;
      this.game.frameBlips.push(this.blip);
      if (p.distanceToSquared(_v.set(pt.x, 0, pt.z)) < 100) {
        if (this.drowsy >= LULL_AT) {
          this.done[this.pointIdx] = true; this.drowsy = 0.35;
          this.game.bus.emit('cash', { amount: PAY.job, reason: 'cop lullaby' });
          this.game.bus.emit('mission', { kind: 'checkpoint', id: 'cop-lullaby', text: `Lulled ${this.pointIdx + 1}/5` });
          this.game.hud.toast('LULLED', `+${PAY.job} dollars - ${this.pointIdx + 1}/5`);
          this.sound('success_001.ogg', 0.55);
          this.pointIdx++;
          if (this.pointIdx >= POINTS.length) {
            this.game.bus.emit('cash', { amount: PAY.gig, reason: 'cop lullaby gig' });
            this.stop(true, 'COP ASLEEP', `All 5 lulled - +${PAY.gig} dollars gig bonus`);
            return;
          }
        } else this.setHud(`Need 80% drowsy - ${Math.round(this.drowsy * 100)}% - honk on the beat`);
      }
    }
    // Honk offer while driving or on foot, near the cop.
    if (this.copPosDist(p) < 70) {
      (this.game as any).interact?.offer({ id: 'cop-lullaby-honk', x: this.cx, y: 1, z: this.cz, r: 70, priority: 5, vehicleOk: true, label: 'Honk on the beat', act: () => this.honk() });
    }
    // Zzz marker over a drowsy cop.
    this.zzz.set(this.cx, 3.2, this.cz, 0.3 + this.drowsy * 0.3);
    this.zzz.setVisible(this.drowsy > 0.25);
    const remain = Math.max(0, Math.ceil(this.timeLeft));
    const nextBeat = BEAT - (((this.game.time - this.startT) % BEAT + BEAT) % BEAT);
    this.setHud(`LULL ${this.pointIdx}/5  drowsy ${Math.round(this.drowsy * 100)}%  ${remain}s  beat ${nextBeat.toFixed(1)}s`);
  }

  private steerTarget(p: THREE.Vector3): { x: number; z: number } {
    const ex = this.cx, ez = this.cz;
    const offX = Math.abs(ex - nearRoad(ex)), offZ = Math.abs(ez - nearRoad(ez));
    if (offX < 3 && offZ < 3) return { x: p.x, z: p.z }; // already on the grid
    return offX < offZ ? { x: nearRoad(ex), z: ez } : { x: ex, z: nearRoad(ez) };
  }

  private driveCop(d: number, tx: number, tz: number) {
    const dx = tx - this.cx, dz = tz - this.cz;
    const dist = Math.hypot(dx, dz);
    const wantYaw = Math.atan2(dx, dz);
    const diff = wrapPi(wantYaw - this.cyaw);
    const speedFactor = this.wokeT > 0 ? 1.35 : 1;
    const wantSpeed = THREE.MathUtils.lerp(17, 6.5, this.drowsy) * speedFactor;
    if (this.cop && !this.cop.destroyed) {
      const fx = Math.sin(this.cop.yaw), fz = Math.cos(this.cop.yaw);
      const ang = Math.atan2(fz * dx - fx * dz, fx * dx + fz * dz);
      this.cop.input.steer = THREE.MathUtils.clamp(-ang * 2.2, -1, 1);
      let th = THREE.MathUtils.clamp((wantSpeed - this.cop.speed) * 0.45, -1, 1);
      if (th < 0 && this.cop.speed < 0.8) th = 0;
      if (Math.abs(ang) > 2 && dist < 30) th = -0.7;
      this.cop.input.throttle = th;
      this.cop.input.handbrake = false;
    } else {
      // Fallback: kinematic cop, still slowed by drowsiness.
      const turn = THREE.MathUtils.clamp(diff * 2.4, -1, 1) * Math.min(1, d * 4);
      this.cyaw += turn * d * 2.2;
      const sp = wantSpeed * Math.min(1, Math.abs(Math.cos(diff)) + 0.2);
      this.cx += Math.sin(this.cyaw) * sp * d;
      this.cz += Math.cos(this.cyaw) * sp * d;
    }
  }

  private syncCop() {
    if (this.cop && !this.cop.destroyed) {
      const cp = this.cop.position;
      this.cx = cp.x; this.cz = cp.z; this.cyaw = this.cop.yaw;
    } else if (this.fallback) {
      this.fallback.position.set(this.cx, 0, this.cz);
      this.fallback.rotation.y = this.cyaw;
      this.fallback.visible = this.active;
    }
  }

  debug() {
    return { active: this.active, visible: this.group.visible, drowsy: Math.round(this.drowsy * 100), point: this.pointIdx, timeLeft: Math.max(0, Math.ceil(this.timeLeft)), cop: !!this.cop, fallback: !!this.fallback };
  }

  dispose() {
    this.disposed = true;
    if (this.active) this.stop(false, 'ENDED', 'Cop Lullaby closed');
    if (this.cop && !this.cop.destroyed && this.game.player.vehicle !== this.cop) { try { this.game.removeVehicle(this.cop); } catch { /* gone */ } }
    if (this.wagon && !this.wagon.destroyed && this.game.player.vehicle !== this.wagon) { try { this.game.removeVehicle(this.wagon); } catch { /* gone */ } }
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    for (const g of this.myGeos) g.dispose();
    this.ring?.remove(); this.zzz?.remove(); this.cones?.dispose();
    this.hud?.remove();
    delete (this.game as any).copLullaby;
  }
}

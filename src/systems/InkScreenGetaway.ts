/**
 * S1090 Ink Screen Getaway - blind the sirens, vanish in the cloud.
 * At (-164, -287), 19:00-02:00. In your own car, start a 4-minute getaway:
 * 4 blipped checkpoints in order, hold 1 s at each to burst one ink screen
 * that drops 0.5 star and hides you for 20 s. A patrol car shadows you and
 * re-spots you 25 s after a burst. Finishing banks PAY.heist; checkpoints
 * burst while wanted pay +25%.
 * SeaMonster's ink is a shader Points pool (src/world/SeaMonster.ts:153);
 * here one merged, mats.unique sphere-cluster mesh does the same job cheaply.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';

const CX = -135, CZ = -273; // 29 m off street x=-164 (yard, not the lane)
const NEAR = 400;
const DURATION = 240;
const HOLD_S = 1;
const CHECK_R = 5;
const START_R = 7;
const HIDE_S = 20;
const RESPOT_S = 25;
const INK_LIFE = 20;
const OPEN_H = 19, CLOSE_H = 2;
const COOLDOWN = 20;

const CHECKPOINTS: readonly (readonly [number, number])[] = [
  [-148, -232],
  [-135, -260],
  [-222, -280],
  [-135, -314],
];

export class InkScreenGetaway implements System {
  static anchor = { x: CX, z: CZ, r: 90 };

  private group = new THREE.Group();
  private dynGroup = new THREE.Group();
  private ring: InstHandle;
  private cpRing: InstHandle;
  private cpBeam: InstHandle;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#7a3cff', size: 10 };
  private inkMat!: THREE.MeshStandardMaterial;
  private ink!: THREE.Mesh;
  private inkGeo!: THREE.BufferGeometry;
  private inkAge = 99;
  private patrol: Vehicle | null = null;
  private state: 'idle' | 'active' = 'idle';
  private idx = 0;
  private timeLeft = 0;
  private cooldown = 0;
  private hiddenUntil = -1;
  private respotAt = -1;
  private respotted = true;
  private burstCount = 0;
  private disposed = false;
  private tmp = new THREE.Vector3();

  constructor(private game: Game) {
    (game as any).inkScreenGetaway = this;
    this.group.name = 'ink-screen-getaway';
    this.dynGroup.name = 'ink-screen-getaway-dyn';
    this.dynGroup.visible = false;
    this.buildKit();
    this.buildInk();
    this.game.gfx.scene.add(this.group);
    this.game.gfx.scene.add(this.dynGroup);
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 4, color: 0x7a3cff, owner: this.group });
    this.cpRing = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 4, color: 0x7a3cff, owner: this.dynGroup, visible: false });
    this.cpBeam = inst.add('beam', { x: CX, y: 0, z: CZ, sx: 2.4, sy: 26, sz: 2.4, color: 0x7a3cff, owner: this.dynGroup, visible: false });
    if (this.game.hud?.region) {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#c9b8ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      this.game.hud.region('bc').appendChild(this.hud);
    }
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.state === 'active') this.finish(false, 'Busted - the ink faded'); });
  }

  busy(): boolean { return this.state === 'active'; }

  debug() {
    return {
      active: this.state === 'active',
      visible: this.group.visible || this.dynGroup.visible,
      state: this.state,
      checkpoint: this.idx,
      bursts: this.burstCount,
      timeLeft: this.state === 'active' ? Math.ceil(this.timeLeft) : 0,
      hidden: this.isHidden(),
      hoursOpen: this.hoursOpen(),
      patrolLive: !!this.patrol && !this.patrol.destroyed,
    };
  }

  private hoursOpen() {
    const h = this.game.gfx.timeOfDay;
    return h >= OPEN_H || h < CLOSE_H;
  }

  private isHidden() { return this.state === 'active' && this.game.time < this.hiddenUntil; }

  private buildKit() {
    const parts: THREE.BufferGeometry[] = [];
    const box = (w: number, h: number, d: number, x: number, y: number, z: number, yaw = 0) => {
      const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
      if (yaw) g.rotateY(yaw);
      g.translate(x, y, z);
      parts.push(g);
    };
    const cyl = (r: number, h: number, x: number, y: number, z: number, yaw = 0) => {
      const g = new THREE.CylinderGeometry(r, r, h, 14).toNonIndexed();
      if (yaw) g.rotateY(yaw);
      g.translate(x, y, z);
      parts.push(g);
    };
    box(12, 0.25, 7, CX, 0.12, CZ); // ink-yard pad
    cyl(1.5, 3.4, CX - 3.6, 1.7, CZ - 1.6); // ink tank
    cyl(1.1, 2.6, CX - 3.6, 1.3, CZ + 1.4); // spare tank
    cyl(0.7, 2.2, CX + 3.6, 1.1, CZ - 1.2); // pump barrel
    box(2.2, 1.2, 1.2, CX + 4.6, 0.6, CZ + 1.8, 0.3);
    box(1.8, 1.0, 1.0, CX + 3.2, 0.5, CZ + 2.6, -0.4);
    box(2.6, 0.5, 1.6, CX - 0.5, 0.25, CZ + 2.2); // launch sled
    cyl(0.25, 3.2, CX, 1.6, CZ - 2.6); // beacon pole
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ color: 0x241a3d, roughness: 0.55, metalness: 0.45 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
    // purple glow strip so the yard reads at night
    const strip = new THREE.Mesh(new THREE.BoxGeometry(11, 0.12, 0.5), mats.basic({ color: 0x7a3cff }));
    strip.position.set(CX, 0.3, CZ + 3.1);
    strip.castShadow = false; strip.matrixAutoUpdate = false; strip.updateMatrix();
    this.group.add(strip);
    this.group.userData.stripGeo = strip.geometry;
  }

  private buildInk() {
    const parts: THREE.BufferGeometry[] = [];
    const puff = (r: number, x: number, y: number, z: number) => {
      const g = new THREE.SphereGeometry(r, 12, 9).toNonIndexed();
      g.translate(x, y, z);
      parts.push(g);
    };
    puff(3.2, 0, 0, 0);
    puff(2.1, -3.4, -0.6, 1.2); puff(2.1, 3.4, -0.5, -1.0);
    puff(1.8, -1.2, 1.8, 2.6); puff(1.8, 1.4, 1.6, -2.6);
    puff(1.6, 0.4, -1.4, 3.4); puff(1.6, -0.5, -1.2, -3.4);
    puff(1.3, 2.8, 1.4, 1.8); puff(1.3, -2.8, 1.2, -1.8);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    this.inkGeo = geo ?? new THREE.SphereGeometry(3, 12, 9);
    this.inkMat = mats.unique({ color: 0x12081f, roughness: 0.35, transparent: true, opacity: 0, depthWrite: false });
    this.ink = new THREE.Mesh(this.inkGeo, this.inkMat);
    this.ink.name = 'ink-screen-cloud';
    this.ink.castShadow = false;
    this.ink.visible = false;
    this.ink.renderOrder = 6;
    this.dynGroup.add(this.ink);
  }

  private patrolKind(): string {
    if ('police' in VEHICLE_SPECS) return 'police';
    for (const k of ['interceptor', 'sedan', 'hatchback']) if (k in VEHICLE_SPECS) return k;
    return 'sedan';
  }

  private startGetaway() {
    if (this.state !== 'idle' || !this.game.player.vehicle) return;
    this.state = 'active';
    this.idx = 0;
    this.burstCount = 0;
    this.timeLeft = DURATION;
    this.hiddenUntil = -1;
    this.respotAt = -1;
    this.respotted = true;
    this.dynGroup.visible = true;
    this.game.wanted?.addHeat(150);
    const p = this.game.player.position;
    const patrol = this.game.spawnVehicle(this.patrolKind(), new THREE.Vector3(p.x + 30, 0.9, p.z + 18), 0, 0x223366);
    patrol.driver = 'ai';
    patrol.siren = true;
    this.patrol = patrol;
    this.game.bus.emit('mission', { kind: 'start', id: 'ink-screen-getaway', text: 'Ink Screen Getaway - burst 4 ink screens' });
    this.game.bus.emit('toast', { big: 'INK GETAWAY', small: `4 ink screens - ${DURATION}s - heat +150` });
  }

  private burst() {
    if (this.state !== 'active' || this.idx >= CHECKPOINTS.length) return;
    const p = this.game.player.position;
    const wasWanted = (this.game.wanted?.level ?? 0) > 0;
    this.ink.position.set(p.x, 3.2, p.z);
    this.ink.scale.setScalar(0.4);
    this.ink.visible = true;
    this.inkAge = 0;
    this.hiddenUntil = this.game.time + HIDE_S;
    this.respotAt = this.game.time + RESPOT_S;
    this.respotted = false;
    this.burstCount++;
    this.game.wanted?.addHeat(-50);
    const pay = wasWanted ? Math.round(PAY.petty * 1.25) : PAY.petty;
    this.game.bus.emit('cash', { amount: pay, reason: 'ink screen checkpoint' });
    this.game.bus.emit('mission', { kind: 'checkpoint', id: 'ink-screen-getaway' });
    this.game.hud.toast('INK SCREEN!', wasWanted ? `Heat -0.5 star, +${pay} dollars (wanted bonus)` : `Heat -0.5 star, +${pay} dollars - hidden ${HIDE_S}s`);
    this.idx++;
    if (this.idx >= CHECKPOINTS.length) this.finish(true, 'Clean getaway');
  }

  private finish(ok: boolean, why: string) {
    if (this.state !== 'active') return;
    this.state = 'idle';
    this.cooldown = COOLDOWN;
    this.clearPatrol();
    this.dynGroup.visible = false;
    this.ink.visible = false;
    this.inkAge = 99;
    this.game.bus.emit('mission', { kind: ok ? 'pass' : 'fail', id: 'ink-screen-getaway' });
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.heist, reason: 'ink screen getaway' });
      this.game.hud.toast('GETAWAY COMPLETE', `Banked ${PAY.heist} dollars - the sirens blinked`);
    } else {
      this.game.hud.toast('GETAWAY FAILED', why);
    }
  }

  private clearPatrol() {
    if (this.patrol && !this.patrol.destroyed && this.game.player.vehicle !== this.patrol) this.game.removeVehicle(this.patrol);
    this.patrol = null;
  }

  private updateInk(dt: number) {
    if (this.inkAge >= INK_LIFE || !this.ink.visible) return;
    this.inkAge += dt;
    const t = Math.min(1, this.inkAge / INK_LIFE);
    const grow = Math.min(1, this.inkAge / 1.2);
    this.ink.scale.setScalar(0.4 + grow * 2.6);
    this.inkMat.opacity = 0.92 * (1 - t * t) * Math.min(1, this.inkAge * 5);
    this.ink.position.y = 3.2 + Math.sin(this.inkAge * 1.4) * 0.35;
    if (t >= 1) this.ink.visible = false;
  }

  private updatePatrol(dt: number) {
    const car = this.patrol;
    if (!car || car.destroyed) { this.patrol = null; return; }
    if (this.state !== 'active') { this.clearPatrol(); return; }
    if (!this.respotted && this.game.time >= this.respotAt) {
      this.respotted = true;
      this.game.hud.toast('RE-SPOTTED', 'The patrol found your trail - run again');
      this.game.wanted?.addHeat(20);
    }
    if (this.isHidden() && !this.respotted) {
      car.input.throttle = 0;
      car.input.steer = 0;
      car.input.handbrake = true;
      return;
    }
    const p = this.game.player.position;
    this.tmp.set(p.x - car.position.x, 0, p.z - car.position.z);
    const dist = this.tmp.length();
    if (dist < 0.001) return;
    const f = car.forward(); f.y = 0;
    const ang = Math.atan2(f.z * this.tmp.x - f.x * this.tmp.z, f.x * this.tmp.x + f.z * this.tmp.z);
    const sp = Math.abs(car.speed);
    let steer = THREE.MathUtils.clamp(-ang * 2.4, -1, 1);
    let throttle = Math.abs(ang) > 1.9 && dist < 25 ? -0.7 : 1;
    if (throttle < 0) steer = -steer;
    if (Math.abs(ang) > 0.6 && sp > 16) throttle = 0.1;
    if (dist < 10 && sp > 8) throttle = 0.25;
    car.input.throttle = throttle;
    car.input.steer = steer;
    car.input.handbrake = Math.abs(ang) > 1.1 && sp > 12 && throttle > 0;
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const camFar = Math.hypot(cam.x - CX, cam.z - CZ) > NEAR;
    const p = this.game.player.position;
    if (this.cooldown > 0) this.cooldown -= dt;
    if (this.state === 'active') {
      this.timeLeft -= dt;
      if (this.timeLeft <= 0) { this.finish(false, 'Out of time - the cloud thinned'); return; }
      const [lx, lz] = CHECKPOINTS[this.idx];
      const hidden = this.isHidden();
      this.setHud(`INK ${this.idx + 1}/4 - ${Math.ceil(this.timeLeft)}s left${hidden ? ' - HIDDEN' : (this.game.wanted?.level ?? 0) > 0 ? ' - wanted +25%' : ''}`);
      this.blip.x = lx; this.blip.z = lz;
      this.game.frameBlips.push(this.blip);
      this.cpRing.set(lx, 0.06, lz, 4 + Math.sin(this.game.time * 3) * 0.5);
      this.cpRing.setVisible(true);
      this.cpBeam.set(lx, 0, lz);
      this.cpBeam.setVisible(true);
      this.updateInk(dt);
      this.updatePatrol(dt);
      if (!camFar && this.game.player.vehicle && !this.game.dead) {
        const inter = (this.game as any).interact;
        if (inter && Math.hypot(p.x - lx, p.z - lz) < CHECK_R) {
          const wanted = (this.game.wanted?.level ?? 0) > 0;
          inter.offer({
            id: `ink-screen-${this.idx}`, x: lx, y: 1, z: lz, r: CHECK_R, priority: 9,
            vehicleOk: true, hold: HOLD_S,
            label: `Hold to burst ink screen ${this.idx + 1}/4${wanted ? ' - wanted bonus' : ''}`,
            act: () => this.burst(),
          });
        }
      }
      return;
    }
    if (camFar) { this.group.visible = false; this.setHud(''); return; }
    this.group.visible = true;
    if (this.cooldown > 0 || !this.hoursOpen() || this.game.dead) {
      this.setHud(this.hoursOpen() ? `INK YARD - refilling (${Math.ceil(this.cooldown)}s)` : `INK GETAWAYS ${OPEN_H}:00-${CLOSE_H}:00`);
      const inter = (this.game as any).interact;
      if (inter && Math.hypot(p.x - CX, p.z - CZ) < START_R && !this.hoursOpen()) {
        inter.offer({
          id: 'ink-screen-closed', x: CX, y: 1, z: CZ, r: START_R, priority: 3, vehicleOk: true,
          label: `Ink getaways ${OPEN_H}:00-${CLOSE_H}:00`,
          act: () => this.game.hud.toast('INK YARD CLOSED', `Getaways run ${OPEN_H}:00-${CLOSE_H}:00`),
        });
      }
      return;
    }
    this.setHud(`INK GETAWAY - drive in, burst 4 screens, bank ${PAY.heist} dollars`);
    const inter = (this.game as any).interact;
    if (inter && this.game.player.vehicle && Math.hypot(p.x - CX, p.z - CZ) < START_R) {
      inter.offer({
        id: 'ink-screen-start', x: CX, y: 1, z: CZ, r: START_R, priority: 7, vehicleOk: true,
        label: `Start ink getaway - 4 screens, ${PAY.heist} dollars`,
        act: () => this.startGetaway(),
      });
    }
  }

  dispose() {
    this.disposed = true;
    if (this.state === 'active') { this.state = 'idle'; }
    this.clearPatrol();
    this.game.gfx.scene.remove(this.group);
    this.game.gfx.scene.remove(this.dynGroup);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.dynGroup.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh && m !== this.ink) m.geometry.dispose(); });
    this.inkGeo.dispose();
    this.inkMat.dispose();
    this.ring.remove(); this.cpRing.remove(); this.cpBeam.remove();
    this.hud?.remove();
    delete (this.game as any).inkScreenGetaway;
  }
}

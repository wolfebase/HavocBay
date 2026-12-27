import * as THREE from 'three';
import type { Game, System } from '../core/Game';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';

// Start ring / offer / ghost spawn on the pavement of street z=-82, outside CloudKitchen.
const AX = 287, AZ = -94;
const DURATION = 240;
const HOLD_RADIUS = 20;
const HOLD_TIME = 5;
const HOLD_NEED = 1.5;
const LOSE_DIST = 30;
const LOSE_TIME = 5;
const BASE_SPEED = 17;
const SPEED_PER_POINT = 1;
const GHOST_OPACITY = 0.3;

// Four fade points on the road grid around the anchor, visited in order.
const POINTS: ReadonlyArray<{ x: number; z: number }> = [
  { x: AX + 82, z: AZ },
  { x: AX + 82, z: AZ - 82 },
  { x: AX, z: AZ - 82 },
  { x: AX - 82, z: AZ - 82 },
];

function inHours(h: number): boolean { return h >= 19 || h < 1; }
function dist2D(a: { x: number; z: number }, b: { x: number; z: number }): number {
  const dx = a.x - b.x, dz = a.z - b.z;
  return Math.hypot(dx, dz);
}

export class GhostCarChase implements System {
  static anchor = { x: AX, z: AZ, r: 90 };

  private group = new THREE.Group();
  private ring: InstHandle;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip = { x: AX, z: AZ, color: '#c86bff', size: 9 };
  private disposed = false;
  private ghost: Vehicle | null = null;
  private ghostMats: THREE.Material[] = [];
  private state: 'idle' | 'chase' = 'idle';
  private timeLeft = 0;
  private point = 0;
  private holdT = 0;
  private holdInside = 0;
  private holdPaid = false;
  private held = 0; // fade points held: 3 of 4 are needed
  private loseT = 0;
  private gx = AX;
  private gz = AZ;
  private heading = 0;
  private ghostSpeed = BASE_SPEED;
  private opacity = 1;

  constructor(private game: Game) {
    (game as any).ghostCarChase = this;
    this.group.name = 'ghost-car-chase';
    this.game.gfx.scene.add(this.group);
    this.ring = inst.add('ring', { x: AX, y: 0.05, z: AZ, scale: 6, color: 0xc86bff, owner: this.group });
    this.ring.setVisible(false);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#e6c6ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.state === 'chase') this.end(false, 'WIPED OUT'); });
  }

  busy(): boolean { return this.state === 'chase'; }

  debug() {
    return { active: this.state === 'chase', visible: this.ring.visible || this.state === 'chase', point: this.point, timeLeft: Math.round(this.timeLeft) };
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private pay(amount: number, reason: string) {
    const bonus = this.game.wanted.level > 0;
    const total = bonus ? Math.round(amount * 1.25) : amount;
    this.game.bus.emit('cash', { amount: total, reason });
    this.game.hud.toast('GHOST POINT', `+${total} dollars${bonus ? ' (wanted bonus)' : ''}`);
    return total;
  }

  private start() {
    if (this.state === 'chase' || !this.game.player.vehicle) return;
    const kind = ('race' in VEHICLE_SPECS ? 'race' : 'sports' in VEHICLE_SPECS ? 'sports' : 'sedan') as string;
    let ghost: Vehicle;
    try {
      ghost = this.game.spawnVehicle(kind, new THREE.Vector3(AX, 0.9, AZ), 0, 0xc86bff);
    } catch {
      return;
    }
    ghost.driver = 'ai';
    ghost.input.handbrake = true;
    this.ghost = ghost;
    this.state = 'chase';
    this.timeLeft = DURATION;
    this.point = 0;
    this.holdT = 0;
    this.holdInside = 0;
    this.holdPaid = false;
    this.loseT = 0; this.held = 0;
    this.gx = AX; this.gz = AZ;
    this.ghostSpeed = BASE_SPEED;
    this.opacity = 1;
    this.aimAt(POINTS[0]);
    this.makeGhostly(ghost);
    this.game.bus.emit('mission', { kind: 'start', id: 'ghost-car-chase', text: 'Ghost Car Chase - stay within 20 m at 3 of the 4 fade points' });
    this.game.hud.toast('GHOST CAR CHASE', 'Stay within 20 m of the ghost');
    this.setHud('GHOST CAR CHASE - point 1 of 4');
  }

  private aimAt(p: { x: number; z: number }) {
    this.heading = Math.atan2(p.x - this.gx, p.z - this.gz);
  }

  private makeGhostly(v: Vehicle) {
    this.ghostMats = [];
    v.mesh.traverse((o) => {
      const m = o as THREE.Mesh;
      if (!m.isMesh || Array.isArray(m.material)) return;
      const mat = mats.own(m, 'ghost-car-chase') as THREE.MeshStandardMaterial & { transparent: boolean; opacity: number; depthWrite: boolean };
      mat.transparent = true;
      mat.depthWrite = false;
      mat.opacity = 1;
      this.ghostMats.push(mat);
    });
  }

  private setGhostOpacity(v: number) {
    if (Math.abs(v - this.opacity) < 0.01) return;
    this.opacity = v;
    for (const m of this.ghostMats) (m as THREE.MeshStandardMaterial).opacity = v;
  }

  private moveGhost(dt: number) {
    const g = this.ghost;
    if (!g || g.destroyed) return;
    const target = POINTS[this.point];
    const dx = target.x - this.gx, dz = target.z - this.gz;
    const dist = Math.hypot(dx, dz);
    const want = Math.atan2(dx, dz);
    let dh = want - this.heading;
    while (dh > Math.PI) dh -= Math.PI * 2;
    while (dh < -Math.PI) dh += Math.PI * 2;
    this.heading += dh * Math.min(1, dt * 2.2);
    const step = this.ghostSpeed * dt;
    if (step < dist) {
      this.gx += Math.sin(this.heading) * step;
      this.gz += Math.cos(this.heading) * step;
    } else {
      this.gx = target.x; this.gz = target.z;
    }
    const half = this.heading / 2;
    g.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
    g.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
    g.body.setRotation({ x: 0, y: Math.sin(half), z: 0, w: Math.cos(half) }, true);
    g.body.setTranslation({ x: this.gx, y: 0.9, z: this.gz }, true);
    g.body.wakeUp();
    g.speed = this.ghostSpeed;
  }

  private endChase(emitAbandon = false) {
    if (this.ghost && !this.ghost.destroyed && this.game.player.vehicle !== this.ghost) {
      this.game.removeVehicle(this.ghost);
    }
    this.ghost = null;
    this.ghostMats = [];
    this.state = 'idle';
    this.setHud('');
    if (emitAbandon && this.state === 'idle') this.game.bus.emit('mission', { kind: 'abandon', id: 'ghost-car-chase' });
  }

  private end(ok: boolean, why: string) {
    if (this.state !== 'chase') return;
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.heist, reason: 'ghost car chase' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'ghost-car-chase', text: 'Ghost caught - heist payout banked' });
      this.game.hud.toast('GHOST CAUGHT', `+${PAY.heist} dollars`);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.6 });
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'ghost-car-chase', text: why });
      this.game.hud.toast('GHOST LOST', why);
    }
    this.endChase();
  }

  private updateChase(dt: number) {
    const g = this.ghost;
    const p = this.game.player;
    if (!g || g.destroyed || !p.vehicle) { this.end(false, 'You left your car'); return; }
    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.end(false, 'The ghost slipped away'); return; }

    const playerPos = p.vehicle.position;
    const playerDist = dist2D(playerPos, { x: this.gx, z: this.gz });
    const target = POINTS[this.point];
    const ghostDist = dist2D({ x: this.gx, z: this.gz }, target);

    if (this.holdT > 0) {
      // Holding a fade point: the ghost hovers here, fading back in.
      this.holdT -= dt;
      if (playerDist <= HOLD_RADIUS) this.holdInside += dt;
      if (!this.holdPaid && this.holdInside >= HOLD_NEED) {
        this.holdPaid = true; this.held++;
        this.pay(PAY.petty, `ghost fade point ${this.point + 1}`);
        this.game.bus.emit('mission', { kind: 'checkpoint', id: 'ghost-car-chase', text: `Fade point ${this.point + 1} held` });
        (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5 });
      }
      this.setGhostOpacity(1);
      this.loseT = 0;
      if (this.holdT <= 0) {
        if (!this.holdPaid) {
          this.game.hud.toast('POINT MISSED', 'Too far from the ghost');
          this.game.bus.emit('mission', { kind: 'checkpoint', id: 'ghost-car-chase', text: `Fade point ${this.point + 1} missed` });
        }
        this.point++;
        if (this.point >= POINTS.length) { this.end(this.held >= 3, `You held ${this.held} of 4 points - 3 are needed`); return; }
        this.ghostSpeed = BASE_SPEED + this.point * SPEED_PER_POINT;
        this.aimAt(POINTS[this.point]);
      }
    } else {
      this.setGhostOpacity(GHOST_OPACITY);
      this.moveGhost(dt);
      if (ghostDist < 10) {
        this.holdT = HOLD_TIME;
        this.holdInside = 0;
        this.holdPaid = false;
        this.setHud(`HOLD THE GHOST - point ${this.point + 1} of 4`);
      } else {
        // Dropping more than 30 m behind the ghost ends the chase.
        const behind = (playerPos.x - this.gx) * Math.sin(this.heading) + (playerPos.z - this.gz) * Math.cos(this.heading);
        if (behind < -LOSE_DIST && playerDist > LOSE_DIST) {
          this.loseT += dt;
          if (this.loseT >= LOSE_TIME) { this.end(false, 'You fell too far behind'); return; }
        } else this.loseT = 0;
      }
    }

    this.blip.x = this.gx; this.blip.z = this.gz;
    this.game.frameBlips.push(this.blip);
    this.setHud(`GHOST CAR CHASE - point ${Math.min(this.point + 1, 4)} of 4 - ${Math.ceil(this.timeLeft)}s - ${Math.round(playerDist)} m${this.holdT > 0 ? ' - HOLD!' : ''}`);
  }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const camFar = (cam.x - AX) ** 2 + (cam.z - AZ) ** 2 > 420 * 420;
    if (this.state === 'chase') {
      if (camFar && !this.busy()) return;
      this.updateChase(dt);
      return;
    }
    // Idle: only offer near the anchor, in a car, at night.
    const hour = this.game.gfx.timeOfDay;
    const p = this.game.player;
    const near = !camFar && (p.position.x - AX) ** 2 + (p.position.z - AZ) ** 2 < 25 * 25;
    const open = inHours(hour);
    this.ring.setVisible(near && open && !!p.vehicle && !this.game.dead);
    this.ring.set(AX, 0.05, AZ, 6 + Math.sin(this.game.time * 3) * 0.6);
    if (near && open && p.vehicle && !this.game.dead) {
      (this.game as any).interact?.offer({
        id: 'ghost-car-chase-start', x: AX, y: 1, z: AZ, r: 25, priority: 3, vehicleOk: true,
        label: 'Chase the ghost car - 4 fade points',
        act: () => this.start(),
      });
    } else if (near && !open) {
      this.setHud(`Ghost Car Chase - returns 19:00-01:00 (now ${Math.floor(hour)}:00)`);
    } else this.setHud('');
  }

  dispose() {
    this.disposed = true;
    this.endChase();
    this.ring.remove();
    this.hud?.remove();
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.game.gfx.scene.remove(this.group);
    delete (this.game as any).ghostCarChase;
  }
}

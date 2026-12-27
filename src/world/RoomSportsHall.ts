/**
 * S3760 - Sports Hall return-ball rebuild at block centre (369, 123), Palm Flats.
 * Sand-stucco front with a coral SPORTS neon, a futsal court in front of the
 * north wall with goals at both ends, a parked car at the kerb, and a walk-in
 * hall behind the door. The fun is the return: the ball rolls down the court,
 * off the back wall and back toward you, so you shoot and then defend your
 * own rebound. Start at the east goal for PAY.petty: 120 seconds, hold to
 * work 1 s to shoot only while the ball is rolling back, a shot off the back
 * wall costs 10 s, 6 returns pay PAY.job. Open 08:00-22:00. Snack counter
 * inside still sells drinks. At rest only the front, one ring and the car.
 */
import * as THREE from 'three';
import type { Game, System } from '../core/Game';
import { Room } from './Interiors';
import { DressKit } from './DressKit';
import { roomShell } from './RoomShell';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { charge } from '../core/Wallet';
import { PAY } from '../systems/Bank';

const CX = 369, CZ = 123;
const W = 24, D = 14, FY = 0.18, H = 4.2, HW = W / 2, HD = D / 2;
const SAND = 0xe8d9b0, CORAL = 0xff6a4a, TEAL = 0x1fb6c9, COURT = 0x2e8a6a, COURT2 = 0x277a5c;
const LINE = 0xf4f2ee, WOOD = 0x9a6b3a, WOOD2 = 0x77542c, GOLD = 0xffd23f, DARK = 0x23242a;
// Front court: 18 x 12 m north of the wall (z 116), goals at both ends, centre line z 109.
const CZC = 109, X0 = 360.5, X1 = 377.5, Z0 = 103.5, Z1 = 114.5, MOUTH = 1.1;
const GOAL_X = 377.5, GOAL_Z = CZC;
const SNACK_PRICE = 8, NEED = 6, MATCH_S = 120;

export class RoomSportsHall implements System {
  static anchor = { x: CX, z: CZ, r: 40 };
  private root = new THREE.Group();
  private room!: Room;
  private hud: HTMLDivElement;
  private lastHud = '';
  private lampMat = mats.unique({ color: 0x221108, emissive: CORAL, emissiveIntensity: 1.4, roughness: 0.4 });
  private vcMat = mats.std({ vertexColors: true, roughness: 0.62, metalness: 0.05 });
  private ball: THREE.Mesh;
  private lamp!: THREE.Mesh;
  private restRing: InstHandle | null = null;
  private car: import('../entities/Vehicle').Vehicle | null = null;
  private visible = false;
  private disposed = false;
  private match = false;
  private matchUntil = -1;
  private returns = 0;
  private bx = CX; private bz = CZC; private bvx = 0; private bvz = 0;
  private shot = false; // ball was shot west, so a west-wall hit costs 10 s
  private snackCd = -1;
  private lastBallX = NaN; private lastBallZ = NaN;
  private lampPulse = 0;

  constructor(private game: Game) {
    (game as any).sportsHall = this;
    this.root.name = 'sports-hall';
    this.game.gfx.scene.add(this.root);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    this.ball = new THREE.Mesh(new THREE.SphereGeometry(0.22, 14, 10), this.lampMat);
    this.ball.name = 'sportshall-return-ball';
    this.ball.position.set(CX, 0.22, CZC);
    this.game.gfx.scene.add(this.ball);
    this.build();
    this.buildFront();
    this.spawnCar();
  }

  debug() {
    return { active: this.match, visible: this.visible, x: CX, z: CZ, returns: this.returns, need: NEED,
      left: this.match ? Math.max(0, Math.round(this.matchUntil - this.game.time)) : 0, tod: +this.game.gfx.timeOfDay.toFixed(2) };
  }

  busy() { return this.match; }

  private X(u: number) { return CX + u; }
  private Z(v: number) { return CZ + v; }
  private open() { const h = this.game.gfx.timeOfDay; return h >= 8 && h < 22; }
  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private build() {
    const r = new Room('Sports Hall', this.game.world, this.root, 0xffe2b8);
    this.room = r;
    const k = r.kit;
    for (let i = 0; i < 12; i++) for (let j = 0; j < 7; j++) {
      const u = -HW + 1 + i * 2, v = -HD + 1 + j * 2;
      k.box(this.X(u), FY, this.Z(v), 2, 0.02, 2, (i + j) % 2 ? WOOD : WOOD2, 0, 0, 4);
    }
    // indoor futsal lines, goals and snack counter
    for (const v of [-5, 3]) k.box(this.X(-4), FY + 0.035, this.Z(v), 14, 0.01, 0.1, LINE, 0, 0, 6);
    for (const u of [-11, 3]) k.box(this.X(u), FY + 0.035, this.Z(-1), 0.1, 0.01, 2.2, LINE, 0, 0, 6);
    k.box(this.X(-8.5), FY, this.Z(6.3), 4, 1.0, 0.9, TEAL);
    k.box(this.X(-8.5), FY + 1.0, this.Z(6.3), 4.2, 0.06, 1.0, GOLD, 0, 1.0);
    r.solid(this.X(-8.5), FY, this.Z(6.3), 2, 0.5, 0.45);
    k.box(this.X(-6.5), FY, this.Z(-HD), 11, H, 0.15, SAND);
    k.box(this.X(6.5), FY, this.Z(-HD), 11, H, 0.15, SAND);
    k.box(CX, FY + 3.05, this.Z(-HD), 2.2, H - 3.05, 0.15, SAND);
    k.box(CX, FY, this.Z(HD), W, H, 0.15, SAND);
    for (const s of [-1, 1]) { k.box(this.X(s * HW), FY, CZ, 0.15, H, D, SAND); r.solid(this.X(s * HW), FY, CZ, 0.08, H / 2, HD); }
    r.solid(this.X(-6.5), FY, this.Z(-HD), 5.5, H / 2, 0.08);
    r.solid(this.X(6.5), FY, this.Z(-HD), 5.5, H / 2, 0.08);
    r.solid(CX, FY + 3.05, this.Z(-HD), 1.1, (H - 3.05) / 2, 0.08);
    r.solid(CX, FY, this.Z(HD), HW, H / 2, 0.08);
    r.ceiling(CX - HW, CZ - HD, CX + HW, CZ + HD, FY + H, 0xf4f2ee, true);
    r.door('swing', CX, FY, this.Z(-HD), 0, -1, 2.2, 2.5, this.vcMat, TEAL);
    r.finish(new THREE.Vector3(CX - HW, FY, CZ - HD), new THREE.Vector3(CX + HW, FY + H, CZ + HD),
      { x: this.X(10.5), y: FY, z: this.Z(-5.4), yaw: Math.PI }, { x: CX, z: this.Z(-HD), nx: 0, nz: -1, dist: 32 });
    const ex = new DressKit(256);
    ex.box(CX, FY + H, CZ, W + 0.3, 0.12, D + 0.3, DARK);
    for (const s of [-1, 1]) { ex.box(this.X(s * (HW + 0.05)), FY + H + 0.12, CZ, 0.2, 0.5, D + 0.3, TEAL); ex.box(CX, FY + H + 0.12, this.Z(s * (HD + 0.05)), W + 0.3, 0.5, 0.2, TEAL); }
    ex.box(CX, FY + 1.4, this.Z(-HD) - 0.1, 6, 2.6, 0.1, 0xffe0b0, 0, 1.4); // lit window panel while portal-culled
    ex.box(CX - 6, FY + 3.9, this.Z(-HD) - 0.08, 3, 0.35, 0.12, CORAL);
    ex.box(CX + 6, FY + 3.9, this.Z(-HD) - 0.08, 3, 0.35, 0.12, CORAL);
    roomShell(r, ex, SAND, false, 1);
    ex.flush(r.ext, 'sportshall-shell', this.vcMat, 420, true);
    // score lamp above the front court, on the ball's one unique emissive material
    this.lamp = new THREE.Mesh(new THREE.BoxGeometry(1.6, 0.5, 0.18), this.lampMat);
    this.lamp.position.set(CX, 5.1, this.Z(-HD) - 0.16);
    r.ext.add(this.lamp);
    this.restRing = inst.add('ring', { x: CX, y: 0.06, z: this.Z(-HD) - 2.5, scale: 2.6, color: CORAL, owner: r.ext });
  }

  private buildFront() {
    const ex = new DressKit(256);
    // court slab, checker stripes and lines, all in one vertex-colour flush
    for (let i = 0; i < 9; i++) for (let j = 0; j < 6; j++)
      ex.box(X0 + 1 + i * 2, 0, Z0 + 1 + j * 2, 2, 0.08, 2, (i + j) % 2 ? COURT : COURT2, 0, 0, 8);
    for (const z of [Z0, Z1]) ex.box((X0 + X1) / 2, 0.09, z, X1 - X0, 0.02, 0.12, LINE, 0, 0, 8);
    ex.box((X0 + X1) / 2, 0.09, CZC, 0.12, 0.02, Z1 - Z0, LINE, 0, 0, 8);
    // goals: posts and crossbar at both ends, low back walls either side of the mouth
    for (const gx of [X0, X1]) {
      for (const s of [-1, 1]) {
        ex.box(gx, 0, CZC + s * MOUTH, 0.14, 1.3, 0.14, TEAL);
        ex.box(gx - s * 0, 0, CZC + s * (MOUTH + 2.4), 0.14, 0.8, 4.6, TEAL);
      }
      ex.box(gx, 1.3, CZC, 0.14, 0.12, MOUTH * 2 + 0.14, TEAL);
    }
    ex.flush(this.root, 'sportshall-court', this.vcMat, 420, false);
    // at most 6 PropKit props: neon, lamp, floodlight, desk, cones (5 calls)
    props.add(this.game.gfx.scene, 'neon', { x: CX, y: 3.6, z: this.Z(-HD) - 0.35, rotY: Math.PI, text: 'SPORTS', color: CORAL });
    props.add(this.game.gfx.scene, 'lamp', { x: CX - 6.5, z: this.Z(-HD) - 1.6, color: 0xffd98a });
    props.add(this.game.gfx.scene, 'floodlight', { x: X1 - 1, z: Z0 - 1.4, rotY: Math.PI / 2, color: TEAL });
    props.add(this.game.gfx.scene, 'desk', { x: X1 - 1.2, z: Z0 - 1.6, rotY: Math.PI, text: 'SCORE' });
    props.add(this.game.gfx.scene, 'cones', { x: X0 + 1, z: Z1 + 1.2, rotY: Math.PI / 2, color: CORAL });
  }

  private spawnCar() {
    try {
      const v = this.game.spawnVehicle('sedan', new THREE.Vector3(384, 0.9, 93), Math.PI / 2, TEAL);
      v.input.handbrake = true;
      this.car = v;
    } catch { this.car = null; }
  }

  private startMatch() {
    if (this.match || !this.open()) return;
    if (!charge(this.game, PAY.petty, 'return ball match')) { this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars to play`); return; }
    this.match = true; this.returns = 0; this.matchUntil = this.game.time + MATCH_S;
    this.bx = X0 + 0.6; this.bz = CZC + (Math.random() * 2 - 1) * 2; this.bvx = 4.6; this.bvz = (Math.random() - 0.5) * 3; this.shot = false;
    this.game.bus.emit('mission', { kind: 'start', id: 'sportshall-return-ball', text: 'Return ball - 6 returns' });
    this.game.hud.toast('RETURN BALL!', `${PAY.petty} dollars - shoot only while the ball rolls back`);
  }

  private endMatch(paid: boolean) {
    this.match = false; this.shot = false;
    if (paid) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'return ball match' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'sportshall-return-ball' });
      this.game.hud.toast('MATCH BANKED!', `6 returns - +${PAY.job} dollars`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'sportshall-return-ball' });
      this.game.hud.toast('MATCH OVER', `${this.returns}/${NEED} returns - no pay`);
    }
    this.bx = CX; this.bz = CZC; this.bvx = 0; this.bvz = 0;
    this.ball.position.set(CX, 0.22, CZC);
    this.setHud('');
  }

  private shoot() {
    if (!this.match || this.bvx <= 0 || GOAL_X - this.bx > 5.5) return; // only on the return, near your goal
    const dx = X0 - this.bx, dz = CZC + (this.bz - CZC) * 0.55 - this.bz, len = Math.max(0.001, Math.hypot(dx, dz));
    this.bvx = dx / len * 9; this.bvz = dz / len * 9; this.shot = true;
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.4, position: new THREE.Vector3(this.bx, 1, this.bz) });
  }

  private stepBall(dt: number) {
    const damp = Math.exp(-0.25 * dt);
    this.bvx *= damp; this.bvz *= damp;
    this.bx += this.bvx * dt; this.bz += this.bvz * dt;
    if (this.bz < Z0 + 0.3) { this.bz = Z0 + 0.3; this.bvz = Math.abs(this.bvz) * 0.85; }
    if (this.bz > Z1 - 0.3) { this.bz = Z1 - 0.3; this.bvz = -Math.abs(this.bvz) * 0.85; }
    if (this.bx <= X0 + 0.3) {
      if (this.shot && Math.abs(this.bz - CZC) < MOUTH) {
        this.returns++;
        this.shot = false;
        this.game.hud.toast('RETURN!', `${this.returns}/${NEED} - ball comes back`);
        if (this.returns >= NEED) { this.endMatch(true); return; }
        // relaunched east: the return run begins again
        this.bx = X0 + 0.6; this.bvx = Math.min(7, 4.6 + this.returns * 0.3); this.bvz = (Math.random() - 0.5) * 3;
      } else {
        if (this.shot) { this.shot = false; this.matchUntil -= 10; this.game.hud.toast('OFF THE BACK WALL!', 'Shot missed the mouth - 10 seconds gone'); }
        this.bx = X0 + 0.3; this.bvx = Math.abs(this.bvx) * 0.85 || 4.6;
      }
    }
    if (this.bx >= X1 - 0.3) { this.bx = X1 - 0.3; this.shot = false; this.bvx = -Math.abs(this.bvx) * 0.85 || -4.6; }
    if (this.bx !== this.lastBallX || this.bz !== this.lastBallZ) {
      this.lastBallX = this.bx; this.lastBallZ = this.bz;
      this.ball.position.set(this.bx, 0.22, this.bz);
      this.ball.rotation.x += this.bvx * dt * 3; this.ball.rotation.z -= this.bvz * dt * 3;
    }
  }

  private buySnack() {
    if (this.game.time < this.snackCd) { this.game.hud.toast('SNACK BAR', 'Drink cooldown - 30 s'); return; }
    if (!charge(this.game, SNACK_PRICE, 'sports hall snack')) { this.game.hud.toast('SNACK BAR', `A drink is ${SNACK_PRICE} dollars`); return; }
    this.game.player.health = Math.min(100, this.game.player.health + 20);
    this.snackCd = this.game.time + 30;
    this.game.hud.toast('DRINK DOWN', '+20 HP - stay hydrated');
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const cdx = cam.x - CX, cdz = cam.z - CZ;
    if (cdx * cdx + cdz * cdz > 300 * 300) return;
    this.visible = this.room.group.visible;
    const p = this.game.player.position;
    const near = (x: number, z: number, r: number) => (p.x - x) ** 2 + (p.z - z) ** 2 < r * r;
    // score lamp pulses while a match runs, steady coral at rest (ball shares the material)
    this.lampPulse += dt;
    const target = this.match ? 1.6 + Math.sin(this.lampPulse * 6) * 0.8 : 1.2;
    if (Math.abs(this.lampMat.emissiveIntensity - target) > 0.05) this.lampMat.emissiveIntensity = target;
    if (this.match) {
      if (!this.open() || this.game.player.vehicle || Math.hypot(p.x - CX, p.z - CZ) > 150) this.endMatch(false);
      else {
        this.stepBall(Math.min(dt, 0.05));
        if (this.match) {
          const left = Math.max(0, Math.ceil(this.matchUntil - this.game.time));
          this.setHud(this.bvx > 0 && GOAL_X - this.bx <= 5.5 ? `Returns ${this.returns}/${NEED} - ${left}s - ball returning, hold the shot` : `Returns ${this.returns}/${NEED} - ${left}s - wait for the return`);
          if (this.game.time >= this.matchUntil) this.endMatch(false);
          // shoot only on the return: ball rolling back toward the east goal, near it
          if (!this.game.player.vehicle && !this.game.dead && near(GOAL_X, GOAL_Z, 4.5) && this.bvx > 0 && GOAL_X - this.bx <= 5.5) {
            (this.game as any).interact?.offer({ id: 'sportshall-shoot', x: GOAL_X, y: 1, z: GOAL_Z, r: 4.5, priority: 5, hold: 1,
              label: 'Shoot the return - hold 1 second', act: () => this.shoot() });
          }
        }
      }
    }
    if (!this.match && this.open() && !this.game.player.vehicle && !this.game.dead) {
      if (near(GOAL_X, GOAL_Z, 4.5)) (this.game as any).interact?.offer({ id: 'sportshall-match', x: GOAL_X, y: 1, z: GOAL_Z, r: 4.5, priority: 4,
        label: `Return Ball match - ${PAY.petty} dollars, 6 returns win ${PAY.job}`, act: () => this.startMatch() });
      if (near(this.X(-8.5), this.Z(5.4), 3)) (this.game as any).interact?.offer({ id: 'sportshall-snack', x: this.X(-8.5), y: 1, z: this.Z(5.4), r: 3, priority: 3,
        label: `Drink - ${SNACK_PRICE} dollars - +20 HP`, act: () => this.buySnack() });
    }
    if (!this.match) this.setHud(this.open() && near(GOAL_X, GOAL_Z, 4.5) ? 'Return Ball - start at the east goal' : '');
  }

  dispose() {
    this.disposed = true; this.match = false;
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) this.game.removeVehicle(this.car);
    this.car = null;
    this.game.gfx.scene.remove(this.ball);
    this.ball.geometry.dispose();
    this.lampMat.dispose();
    this.restRing?.remove();
    this.hud?.remove();
    this.game.gfx.scene.remove(this.root);
    delete (this.game as any).sportsHall;
  }
}

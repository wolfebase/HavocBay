import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import { inst, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';

const CX = 392, CZ = 196; // free yard south of street z = 164; bumps run south along x = 392
const NEAR = 180;
const MIN_SPEED = 8;
const HIT_R = 5;
const MIN_AIR = 0.35;
const HARD_VY = -10;
const STORE_KEY = 'havocbay-speed-bump-sprint';

interface Bump { x: number; z: number; yaw: number }

const BUMPS: Bump[] = [
  { x: 392, z: 184, yaw: Math.PI / 2 },
  { x: 392, z: 192, yaw: Math.PI / 2 },
  { x: 392, z: 200, yaw: Math.PI / 2 },
  { x: 392, z: 208, yaw: Math.PI / 2 },
];

function travelDir(i: number): { x: number; z: number } {
  // Straight line south: the last bump keeps the previous leg's direction.
  const a = BUMPS[i], b = i === BUMPS.length - 1 ? { x: BUMPS[i].x, z: BUMPS[i].z + 1 } : BUMPS[i + 1];
  const dx = b.x - a.x, dz = b.z - a.z, len = Math.hypot(dx, dz) || 1;
  return { x: dx / len, z: dz / len };
}

const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _p = new THREE.Vector3();
const _s = new THREE.Vector3();
const _up = new THREE.Vector3(0, 1, 0);

function wrapAng(a: number): number {
  while (a > Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return a;
}

export class SpeedBumpSprint implements System {
  static anchor = { x: CX, z: CZ, r: 55 };

  private group = new THREE.Group();
  private bumps: InstBatch;
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private cones: THREE.Object3D | null = null;
  private disposed = false;

  private active = false;
  private idx = 0;
  private pot = 0;
  private best = 0;
  private airTime = 0;
  private wasAir = false;
  private jumpPot = 0;
  private hangTicks = 0;
  private airTickAcc = 0;
  private takeoffSp = 0;
  private takeoffX = 0;
  private takeoffZ = 0;
  private takeoffY = 0;
  private peakY = 0;
  private overBump = false;
  private jumpedObstacle = false;
  private flatHintUntil = -1;
  private rivalIdx = 0;
  private rival: Vehicle | null = null;
  private van: Vehicle | null = null;
  private cars: Vehicle[] = [];

  constructor(private game: Game) {
    (game as any).speedBumpSprint = this;
    this.group.name = 'speed-bump-sprint';
    this.game.gfx.scene.add(this.group);
    this.bumps = inst.batch('box', 8, { owner: this.group, color: 0xff8a3d });
    props.add(this.group, 'sign', { x: CX, z: CZ, rotY: Math.PI / 2, text: 'BUMP\nSPRINT', color: 0xff8a3d });
    props.add(this.group, 'lamp', { x: CX, z: CZ + 4 });
    this.cones = props.add(this.group, 'cones', { x: CX - 6, z: CZ, rotY: Math.PI / 2, color: 0xff8a3d });
    this.cones.visible = false; // cones are run only
    this.layoutBumps();
    this.loadBest();
    this.game.bus.on('impact', (e) => this.onImpact(e.vehicle, e.force));
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.end(false); });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
  }

  private loadBest() {
    try { const s = JSON.parse(localStorage.getItem(STORE_KEY) ?? '{}'); this.best = Math.max(0, Math.floor(Number(s.best) || 0)); } catch { /* first run */ }
  }

  private saveBest() {
    if (this.pot > this.best) { this.best = this.pot; try { localStorage.setItem(STORE_KEY, JSON.stringify({ best: this.best })); } catch { /* private mode */ } }
  }

  private onImpact(v: Vehicle | undefined, force: number) {
    if (this.disposed || !this.active || !v || v !== this.game.player.vehicle) return;
    if (force < v.spec.mass * 60) return;
    this.wipePot('CRASH!');
  }

  private wipePot(big: string) {
    if (this.pot <= 0 && this.jumpPot <= 0) return;
    const lost = this.pot + this.jumpPot;
    this.pot = 0; this.jumpPot = 0;
    this.game.hud.toast(big, `Pot wiped - ${lost} dollars gone`);
  }

  private layoutBumps() {
    for (let i = 0; i < BUMPS.length; i++) {
      const b = BUMPS[i];
      const px = Math.cos(b.yaw) * 1.2;
      const pz = -Math.sin(b.yaw) * 1.2;
      for (let side = 0; side < 2; side++) {
        const off = side === 0 ? -1.25 : 1.25;
        _p.set(b.x + px * off, 0.18, b.z + pz * off);
        _q.setFromAxisAngle(_up, b.yaw);
        _s.set(2.4, 0.36, 1.3);
        _m.compose(_p, _q, _s);
        this.bumps.setMatrixAt(i * 2 + side, _m);
      }
    }
    this.bumps.visible = true;
    this.refreshColors();
  }

  private refreshColors() {
    for (let i = 0; i < BUMPS.length; i++) {
      const c = i < this.idx ? 0x3cdc5a : i === this.idx && this.active ? 0xffd23f : 0xff8a3d;
      this.bumps.setColorAt(i * 2, new THREE.Color(c));
      this.bumps.setColorAt(i * 2 + 1, new THREE.Color(c));
    }
  }

  busy(): boolean { return this.active; }

  debug() {
    return { active: this.active, visible: this.group.visible, idx: this.idx, pot: this.pot, best: this.best, airTime: Math.round(this.airTime * 100) / 100 };
  }

  private start() {
    if (this.active) return;
    if (!this.game.player.vehicle) { this.game.hud.toast('NEED A CAR', 'Drive to the start marker first'); return; }
    this.active = true;
    if (this.cones) this.cones.visible = true;
    this.idx = 0;
    this.pot = 0;
    this.airTime = 0;
    this.wasAir = false;
    this.jumpPot = 0;
    this.hangTicks = 0;
    this.airTickAcc = 0;
    this.overBump = false;
    this.rivalIdx = 0;
    this.spawnCars();
    this.refreshColors();
    const b = BUMPS[0];
    this.blip.x = b.x; this.blip.z = b.z; this.blip.color = '#ff8a3d';
    this.game.bus.emit('mission', { kind: 'start', id: 'speed-bump-sprint', text: 'Speed Bump Sprint - fly all 4 bumps clean and bank the airtime pot' });
    this.game.hud.toast('SPEED BUMP SPRINT', 'Jump every bump clean - airtime grows the pot, crashes wipe it');
  }

  private spawnCars() {
    this.clearCars();
    try {
      const r = this.game.spawnVehicle('sports', new THREE.Vector3(CX, 0.9, CZ - 14), 0, 0x2a6fd8);
      r.driver = 'ai';
      this.rival = r;
      this.cars.push(r);
    } catch { this.rival = null; }
    try {
      const v = this.game.spawnVehicle('van', new THREE.Vector3(CX, 0.9, CZ + 14), 0, 0xd8d8d8);
      v.input.handbrake = true;
      this.van = v;
      this.cars.push(v);
      this.relocateVanTo(0);
    } catch { this.van = null; }
  }

  private clearCars() {
    for (const c of this.cars) {
      if (c.destroyed) continue;
      if (this.game.player.vehicle === c) continue;
      try { this.game.removeVehicle(c); } catch { /* already gone */ }
    }
    this.cars.length = 0;
    this.rival = null;
    this.van = null;
  }

  private end(ok: boolean) {
    this.active = false;
    if (this.cones) this.cones.visible = false;
    this.airTime = 0;
    this.wasAir = false;
    this.jumpPot = 0;
    this.clearCars();
    this.refreshColors();
    if (ok) {
      if (this.pot > 0) this.game.bus.emit('cash', { amount: this.pot, reason: 'speed bump airtime pot' });
      this.game.bus.emit('cash', { amount: PAY.big, reason: 'speed bump sprint finish' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'speed-bump-sprint', text: 'All 4 bumps jumped clean' });
      this.game.hud.toast('SPRINT COMPLETE', `Pot ${this.pot} dollars + finish ${PAY.big} dollars - best pot ${this.best} dollars`);
      this.pot = 0;
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'speed-bump-sprint' });
      this.game.hud.toast('SPRINT ABANDONED', `Cleared ${this.idx} of 4 bumps - pot lost`);
      this.pot = 0;
    }
    this.setHud('');
  }

  private onLanding(pv: Vehicle) {
    const air = this.airTime, peak = Math.max(0, this.peakY - this.takeoffY);
    const jump = this.jumpPot;
    this.airTime = 0; this.jumpPot = 0; this.hangTicks = 0; this.airTickAcc = 0;
    if (!this.overBump || air < MIN_AIR) {
      if (this.overBump && air < MIN_AIR) this.game.hud.toast('TOO SHORT', 'Stay airborne over the bump - commit to the jump');
      return;
    }
    const b = BUMPS[this.idx], d = travelDir(this.idx);
    const rx = pv.position.x - b.x, rz = pv.position.z - b.z;
    const along = rx * d.x + rz * d.z;
    const lateral = Math.abs(rx * -d.z + rz * d.x);
    let vy = 0;
    try { vy = pv.body.linvel().y; } catch { /* body gone */ }
    const hard = vy < HARD_VY || pv.upright < 0.55;
    if (hard) { this.wipePot('HARD LANDING!'); return; }
    if (along < 0.5 || along > 18 || lateral > 4.5 || Math.abs(pv.speed) < 6) {
      this.game.hud.toast('NOT THE FAR SIDE', along < 0.5 ? 'You landed short of the bump' : 'Land past the bump, in the lane');
      return;
    }
    const award = jump + 40 + Math.round(air * 60) + Math.round(peak * 25);
    this.pot += award;
    this.saveBest();
    this.idx++;
    this.game.hud.toast(`CLEAN JUMP ${this.idx}/4`, `+${award} dollars pot - ${air.toFixed(1)}s air${peak > 0.3 ? `, ${peak.toFixed(1)}m high` : ''}`);
    if (this.idx >= BUMPS.length) { this.end(true); return; }
    const next = BUMPS[this.idx];
    this.blip.x = next.x; this.blip.z = next.z; this.blip.color = '#ff8a3d';
    this.refreshColors();
    this.relocateVanTo(this.idx);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private relocateVanTo(idx: number) {
    if (!this.van || this.van.destroyed) return;
    const b = BUMPS[idx], d = travelDir(idx);
    this.van.body.setTranslation({ x: b.x - d.x * 2 + -d.z * 3.4, y: 0.9, z: b.z - d.z * 2 + d.x * 3.4 }, true);
    this.van.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
    this.van.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
    try {
      const q = new THREE.Quaternion().setFromAxisAngle(_up, Math.atan2(d.x, d.z));
      this.van.body.setRotation({ x: q.x, y: q.y, z: q.z, w: q.w }, true);
    } catch { /* keep old heading */ }
    this.van.input.handbrake = true;
  }

  private driveRival(dt: number) {
    const r = this.rival;
    if (!r || r.destroyed || this.rivalIdx >= BUMPS.length) {
      if (r && !r.destroyed) { r.input.throttle = 0; r.input.steer = 0; r.input.handbrake = true; }
      return;
    }
    const t = BUMPS[this.rivalIdx];
    const dx = t.x - r.position.x, dz = t.z - r.position.z;
    const dist = Math.hypot(dx, dz);
    if (dist < 5) {
      this.rivalIdx++;
      if (this.rivalIdx >= BUMPS.length) { r.input.throttle = 0; r.input.handbrake = true; return; }
      return;
    }
    const diff = wrapAng(Math.atan2(dx, dz) - r.yaw);
    r.input.handbrake = false;
    r.input.steer = THREE.MathUtils.clamp(-diff * 1.6, -1, 1);
    r.input.throttle = Math.abs(diff) > 1.9 && dist < 25 ? -0.6 : dist < 8 ? 0.35 : 0.85;
    void dt;
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const near = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < NEAR * NEAR;
    this.group.visible = near;
    if (!near) return;

    const interact = (this.game as any).interact as { offer?: (o: any) => void } | undefined;

    if (!this.active) {
      const p = this.game.player.position;
      const atStart = !this.game.dead && this.game.player.vehicle && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 144;
      if (atStart) {
        interact?.offer?.({
          id: 'speed-bump-start', x: CX, y: 1, z: CZ, r: 12, priority: 4, vehicleOk: true,
          label: `Start Speed Bump Sprint - jump 4 bumps, finish pays ${PAY.big} dollars${this.best > 0 ? `, best pot ${this.best} dollars` : ''}`,
          act: () => this.start(),
        });
        this.setHud(this.best > 0 ? `SPEED BUMP SPRINT - best pot ${this.best} dollars` : 'SPEED BUMP SPRINT - jump all 4 bumps clean');
      } else this.setHud('');
      this.blip.x = CX; this.blip.z = CZ; this.blip.color = '#ffd23f';
      this.game.frameBlips.push(this.blip);
      return;
    }

    const pv = this.game.player.vehicle;
    if (!pv || pv.destroyed) {
      this.wasAir = false; this.airTime = 0; this.jumpPot = 0;
      this.setHud(`SPEED BUMP ${this.idx}/4  POT ${this.pot} dollars - get back in a car`);
      this.game.frameBlips.push(this.blip);
      this.driveRival(dt);
      return;
    }

    const p = this.game.player.position;
    if (!this.game.dead && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 144) {
      interact?.offer?.({
        id: 'speed-bump-abandon', x: CX, y: 1, z: CZ, r: 12, priority: 4, vehicleOk: true,
        label: 'Abandon Speed Bump Sprint', act: () => this.end(false),
      });
    }

    const air = pv.grounded === 0;
    const sp = Math.abs(pv.speed);
    if (air && !this.wasAir) {
      this.takeoffSp = sp;
      this.takeoffX = pv.position.x; this.takeoffZ = pv.position.z; this.takeoffY = pv.position.y;
      this.peakY = pv.position.y;
      this.airTime = 0; this.jumpPot = 0; this.hangTicks = 0; this.airTickAcc = 0;
      this.overBump = false; this.jumpedObstacle = false;
    }
    if (air) {
      this.airTime += dt;
      if (pv.position.y > this.peakY) this.peakY = pv.position.y;
      this.airTickAcc += dt;
      if (this.airTickAcc >= 1) {
        this.airTickAcc -= 1; this.hangTicks++;
        if (this.takeoffSp >= MIN_SPEED) this.jumpPot += 30 * this.hangTicks;
      }
      if (this.takeoffSp >= MIN_SPEED && this.idx < BUMPS.length) {
        const b = BUMPS[this.idx];
        if ((pv.position.x - b.x) ** 2 + (pv.position.z - b.z) ** 2 < HIT_R * HIT_R) {
          if (!this.overBump) { this.overBump = true; this.game.hud.toast('AIR!', `Bump ${this.idx + 1} - land past it, clean`); }
        }
        if (!this.jumpedObstacle) {
          const obs = this.van && !this.van.destroyed ? this.van : this.rival && !this.rival.destroyed ? this.rival : null;
          if (obs && (pv.position.x - obs.position.x) ** 2 + (pv.position.z - obs.position.z) ** 2 < 16) {
            this.jumpedObstacle = true;
            this.jumpPot += 20;
            this.game.hud.toast(obs === this.van ? 'JUMPED THE VAN!' : 'JUMPED THE RIVAL!', '+20 dollars to the jump');
          }
        }
      }
    } else if (this.wasAir && this.airTime > 0.1 && this.takeoffSp >= MIN_SPEED) {
      this.onLanding(pv);
      if (!this.active) return;
    } else if (this.wasAir) {
      this.airTime = 0; this.jumpPot = 0;
    }
    this.wasAir = air;

    if (!air && this.idx < BUMPS.length) {
      const b = BUMPS[this.idx];
      if ((pv.position.x - b.x) ** 2 + (pv.position.z - b.z) ** 2 < HIT_R * HIT_R && this.game.time > this.flatHintUntil) {
        this.flatHintUntil = this.game.time + 4;
        this.game.hud.toast('TOO FLAT', sp <= MIN_SPEED ? `Need over ${MIN_SPEED} m/s` : 'Ride it airborne - over the bump, not through it');
      }
    }

    if (this.idx < BUMPS.length) {
      const b = BUMPS[this.idx];
      this.blip.x = b.x; this.blip.z = b.z; this.blip.color = '#ff8a3d';
      this.game.frameBlips.push(this.blip);
    }
    this.driveRival(dt);
    const cur = BUMPS[Math.min(this.idx, BUMPS.length - 1)];
    this.setHud(air
      ? `SPEED BUMP ${Math.min(this.idx + 1, BUMPS.length)}/4  AIR ${this.airTime.toFixed(1)}s  JUMP +${this.jumpPot}  POT ${this.pot} dollars`
      : `SPEED BUMP ${this.idx}/4 cleared  POT ${this.pot} dollars${this.best > 0 ? `  BEST ${this.best}` : ''}  next ${Math.round(Math.hypot(pv.position.x - cur.x, pv.position.z - cur.z))}m  ${Math.round(sp)} m/s`);
  }

  dispose() {
    this.disposed = true;
    this.clearCars();
    this.bumps.dispose();
    this.game.gfx.scene.remove(this.group);
    this.hud?.remove();
    delete (this.game as any).speedBumpSprint;
  }
}

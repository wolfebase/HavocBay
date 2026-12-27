import type { Game, System } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import { FEEL } from '../physics/DriveFeel';

interface ClassProfile {
  floor: number;
  assist: number;
}

const SPORT: ClassProfile = { floor: 0.5, assist: 0.12 };
const MUSCLE: ClassProfile = { floor: 0.42, assist: 0.08 };
const HEAVY: ClassProfile = { floor: 0.36, assist: 0.2 };
const STANDARD: ClassProfile = { floor: 0.42, assist: 0.12 };
const SPORT_KINDS = new Set(['sports', 'race', 'race-future', 'sedan-sports', 'hatchback-sports', 'police']);
const MUSCLE_KINDS = new Set(['muscle']);
const HEAVY_KINDS = new Set(['delivery', 'delivery-flat', 'truck', 'truck-flat', 'garbage-truck', 'firetruck', 'bus', 'tractor', 'tractor-police', 'tractor-shovel', 'ambulance']);

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function profileFor(v: Vehicle): ClassProfile {
  if (SPORT_KINDS.has(v.kind)) return SPORT;
  if (MUSCLE_KINDS.has(v.kind)) return MUSCLE;
  if (HEAVY_KINDS.has(v.kind) || v.spec.mass >= 3800) return HEAVY;
  return STANDARD;
}

export class HandlingAssist implements System {
  private game: Game;
  assist = true;
  private holdT = 0;
  private holdLatched = false;
  private cur: Vehicle | null = null;
  private rawSteer = 0;
  private scaledSteer = 0;
  private hasScaled = false;
  private airT = 0;
  private prevAirborne = false;
  private prevHandbrake = false;
  private _impulse = { x: 0, y: 0, z: 0 };
  private _vel = { x: 0, y: 0, z: 0 };
  private corrections = 0;
  private kicks = 0;
  private landings = 0;
  private chip: HTMLDivElement | null = null;
  private chipState = '';

  constructor(game: Game) {
    this.game = game;
    (game as any).handling = this;
    this.assist = this.loadSetting();
    this.buildChip();
  }

  private buildChip() {
    this.chip = document.createElement('div');
    this.chip.id = 'handling-chip';
    this.chip.style.cssText =
      'position:fixed;left:50%;bottom:120px;transform:translateX(-50%);z-index:60;pointer-events:none;' +
      'font:600 12px/1.4 system-ui,sans-serif;letter-spacing:.12em;color:#d8ffe8;' +
      'background:rgba(8,32,20,.72);border:1px solid rgba(110,230,160,.6);border-radius:999px;padding:6px 13px;';
    this.chip.style.display = 'none';
    (document.getElementById('chips') ?? document.getElementById('ui') ?? document.body).appendChild(this.chip);
  }

  private setChip(text: string) {
    if (!this.chip || text === this.chipState) return;
    this.chipState = text;
    if (text === '') {
      this.chip.style.display = 'none';
      return;
    }
    this.chip.textContent = text;
    this.chip.style.display = '';
  }

  private profileName(v: Vehicle): string {
    if (SPORT_KINDS.has(v.kind)) return 'SPORT';
    if (MUSCLE_KINDS.has(v.kind)) return 'MUSCLE';
    if (HEAVY_KINDS.has(v.kind) || v.spec.mass >= 3800) return 'HEAVY';
    return 'STANDARD';
  }

  private loadSetting(): boolean {
    try {
      const profile = (this.game as any).profile;
      if (profile && typeof profile.get === 'function') return profile.get('settings', 'handlingAssist', true) !== false;
    } catch { /* fall through to the local fallback */ }
    try {
      const raw = localStorage.getItem('havocbay-handling-assist');
      if (raw !== null) return raw !== '0';
    } catch { /* storage unavailable */ }
    return true;
  }

  private saveSetting(): void {
    try {
      const profile = (this.game as any).profile;
      if (profile && typeof profile.set === 'function') {
        profile.set('settings', 'handlingAssist', this.assist);
        return;
      }
    } catch { /* fall through to the local fallback */ }
    try { localStorage.setItem('havocbay-handling-assist', this.assist ? '1' : '0'); } catch { /* storage unavailable */ }
  }

  debug() {
    const v = this.game.player.vehicle;
    return {
      active: true,
      visible: this.chipState !== '',
      assist: this.assist,
      airborne: this.airT > 0.25,
      slip: v ? v.slip : 0,
      profile: v ? this.profileName(v) : '',
      corrections: this.corrections,
      kicks: this.kicks,
      landings: this.landings,
    };
  }

  update(dt: number) {
    const g = this.game;
    if (!g.player.vehicle) {
      this.holdT = 0;
      this.holdLatched = false;
      this.setChip('');
      return;
    }
    this.setChip(this.assist ? 'ASSIST · ' + this.profileName(g.player.vehicle) : '');
    if (g.input.down('KeyH') && Math.abs(g.player.vehicle.speed) < 1) { // standing still only: H is also the horn, a long honk used to switch the assist off
      if (this.holdLatched) return;
      this.holdT += dt;
      if (this.holdT >= 1) {
        this.holdLatched = true;
        this.holdT = 0;
        this.assist = !this.assist;
        this.hasScaled = false;
        this.saveSetting();
        g.hud?.toast?.(this.assist ? 'ASSIST ON' : 'ASSIST OFF', 'handling assist');
      }
    } else {
      this.holdT = 0;
      this.holdLatched = false;
    }
  }

  fixedUpdate(dt: number) {
    const g = this.game;
    const v = g.player.vehicle;
    FEEL.assist = this.assist;
    if (!v || !this.assist || (g as any).autopilot?.active || v.destroyed || v.health <= 0) {
      if (this.cur !== v || !this.assist) { this.cur = v ?? null; this.hasScaled = false; this.airT = 0; this.prevAirborne = false; this.prevHandbrake = false; }
      return;
    }
    if (typeof v.ctrl?.wheelIsInContact !== 'function' || !v.spec || typeof v.spec.topSpeed !== 'number') return;
    if (this.cur !== v) { this.cur = v; this.hasScaled = false; this.airT = 0; this.prevAirborne = false; this.prevHandbrake = false; }
    const profile = profileFor(v);
    const own = v.feel !== null; // physics/DriveFeel.ts already limits the wheel, catches slides and turns on the handbrake: only air and landings are left to do here
    const rawSteer = own ? v.input.steer : this.hasScaled && v.input.steer === this.scaledSteer ? this.rawSteer : v.input.steer;
    const ratio = clamp(Math.abs(v.speed) / Math.max(1, v.spec.topSpeed), 0, 1);
    const factor = 1 + (profile.floor - 1) * ratio;
    const scaled = clamp(rawSteer * factor, -1, 1);
    if (!own) v.input.steer = scaled;
    this.rawSteer = rawSteer;
    this.scaledSteer = scaled;
    this.hasScaled = !own;

    let grounded = 0;
    for (let i = 0; i < 4; i++) if (v.ctrl.wheelIsInContact(i)) grounded++;
    const airborne = grounded === 0;
    if (airborne) this.airT += dt; else this.airT = 0;

    const body = v.body;
    const mass = v.spec.mass;
    const hx = v.spec.hx, hy = v.spec.hy, hz = v.spec.hz;
    const iy = (mass / 3) * (hx * hx + hz * hz) * 1.1;
    const ix = (mass / 3) * (hy * hy + hz * hz) * 1.6;
    const iz = (mass / 3) * (hx * hx + hy * hy) * 2.6;

    if (!own && grounded >= 2 && v.slip > 0.35 && !v.input.handbrake && rawSteer !== 0) {
      const av = body.angvel();
      if (Math.abs(av.y) > 0.15 && rawSteer * av.y > 0) {
        const k = 0.02 * (profile.assist / 0.12);
        this._impulse.x = 0;
        this._impulse.y = -av.y * mass * k * dt * 60;
        this._impulse.z = 0;
        body.applyTorqueImpulse(this._impulse, true);
        this.corrections++;
      }
    }

    if (this.prevAirborne && grounded >= 2) {
      const lv = body.linvel();
      if (lv.y < -14) {
        this._vel.x = lv.x; this._vel.y = -14; this._vel.z = lv.z;
        body.setLinvel(this._vel, true);
        this.landings++;
      }
    }

    if (!own && v.input.handbrake && !this.prevHandbrake && grounded >= 2 && Math.abs(v.speed) > 8 && rawSteer !== 0) {
      this._impulse.x = 0;
      this._impulse.y = iy * -Math.sign(rawSteer) * 0.35;
      this._impulse.z = 0;
      body.applyTorqueImpulse(this._impulse, true);
      this.kicks++;
    }
    this.prevHandbrake = v.input.handbrake;

    if (airborne && this.airT > 0.25) {
      const pitch = -clamp(v.input.throttle, -1, 1) * 0.6 * ix * dt;
      const roll = clamp(rawSteer, -1, 1) * 0.6 * iz * dt;
      if (pitch !== 0 || roll !== 0) {
        this._impulse.x = pitch;
        this._impulse.y = 0;
        this._impulse.z = roll;
        body.applyTorqueImpulse(this._impulse, true);
      }
    }
    this.prevAirborne = airborne;
  }
}

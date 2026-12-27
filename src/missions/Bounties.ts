import * as THREE from 'three';
import type { Game, System } from '../core/Game';
import { City } from '../world/City';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';
import { offerCompat } from '../systems/InteractCompat';

const NAMES = [
  'Vex Holloway', 'Scarlet Marlowe', 'Dutch Vane', 'Petra Quinn', 'Milo Brandt',
  'Ruby Kestrel', 'Hugo Dray', 'Noor Calder', 'Felix Wren', 'Tess Marlowe',
  'Silas Crowe', 'Ivy Larkspur',
];
const KINDS = ['sports', 'muscle', 'race', 'sedan-sports', 'suv-luxury', 'hatchback-sports'];
const ESCAPE_S = 150;
const FIRST_DELAY = 75;
const STREAK_KEY = 'havocbay-bounty-streak-v1';
const STREAK_WINDOW_MS = 180000;

/** Bounty targets: every ~3 min a marked AI car (aggression 0.6, red blip) cruises the grid.
 *  Wreck it for $800-$2000 before it escapes after 2.5 min. Consecutive pays within
 *  3 min raise the next reward by 25% each (cap 3x); wrecking while wanted adds a star. */
export class Bounties implements System {
  private root: HTMLDivElement;
  private titleEl: HTMLDivElement;
  private bodyEl: HTMLDivElement;
  private idleEl: HTMLDivElement;
  private idleKey = '';
  private target: Vehicle | null = null;
  private name = '';
  private reward = 0;
  private timeLeft = 0;
  private nextSpawn = FIRST_DELAY + Math.random() * 30;
  private retargetT = 0;
  private nearMissT = 0;
  private streak = 0;
  private lastPayAt = 0;
  private rewardMult = 1;
  private readonly _goal = new THREE.Vector3();

  constructor(private game: Game) {
    this.root = document.createElement('div');
    this.root.id = 'bounty';
    this.root.innerHTML = `<div id="bounty-title">BOUNTY</div><div id="bounty-body"></div>`;
    const ui = document.getElementById('ui');
    if (ui) ui.appendChild(this.root);
    const style = document.createElement('style');
    style.textContent = `
      #bounty { position:absolute; left:50%; top:195px; transform:translateX(-50%); min-width:300px; text-align:center;
        background:rgba(20,6,8,.78); border:1px solid rgba(255,70,60,.7); border-radius:10px; padding:8px 16px 10px;
        pointer-events:none; opacity:0; transition:opacity .2s; box-shadow:0 4px 24px rgba(0,0,0,.55); }
      #bounty.on { opacity:1; }
      #bounty-title { font-family:'Bebas Neue'; font-size:22px; letter-spacing:5px; color:#ff6b5e; text-shadow:0 2px 8px rgba(0,0,0,.9); }
      #bounty-body { font-family:'Bebas Neue'; font-size:19px; letter-spacing:2px; color:#fff; text-shadow:0 2px 6px rgba(0,0,0,.9); line-height:1.35; }
      #bounty-body .low { color:#ff6b6b; }
      #bounty-body .streak { font-size:15px; letter-spacing:3px; color:rgba(255,220,140,.75); margin-top:2px; }
      #bounty-body .streak.low { color:#ff8a7a; }
      #bounty-streak-idle.low { color:#ff8a7a !important; border:1px solid rgba(255,90,74,.7) !important; background:rgba(40,8,6,.55) !important; }`;
    document.head.appendChild(style);
    this.idleEl = document.createElement('div');
    this.idleEl.id = 'bounty-streak-idle';
    this.idleEl.style.display = 'none';
    (document.getElementById('chips') ?? document.getElementById('ui') ?? document.body).appendChild(this.idleEl);
    this.titleEl = this.root.querySelector('#bounty-title')!;
    this.bodyEl = this.root.querySelector('#bounty-body')!;

    this.game.bus.on('vehicleDestroyed', (e) => {
      if (!this.target || e.vehicle !== this.target) return;
      if (e.byPlayer !== false && e.vehicle.position.distanceTo(this.game.player.position) < 90) this.pay(e.vehicle.position);
      else this.end(false, `${this.name} was wrecked by somebody else`); // somebody else, or far away: not the player's work, no pay and no star
    });
    this.game.bus.on('playerEnterVehicle', (e) => {
      if (this.target && e.vehicle === this.target) this.end(false, `${this.name} got away in the car`);
    });
    this.game.bus.on('playerDied', () => this.end(false, ''));
    this.loadStreak();
  }

  private loadStreak() {
    try {
      const d = JSON.parse(localStorage.getItem(STREAK_KEY) ?? 'null') as { streak?: unknown; lastPayAt?: unknown } | null;
      if (!d || typeof d.streak !== 'number' || typeof d.lastPayAt !== 'number' || d.streak < 1 || Date.now() - d.lastPayAt > STREAK_WINDOW_MS) {
        this.streak = 0; this.lastPayAt = 0; this.rewardMult = 1; return;
      }
      this.streak = d.streak; this.lastPayAt = d.lastPayAt;
      this.rewardMult = Math.min(3, 1 + 0.25 * this.streak);
    } catch { this.streak = 0; this.lastPayAt = 0; this.rewardMult = 1; }
  }

  private saveStreak() {
    try {
      if (this.streak > 0 && this.lastPayAt > 0) localStorage.setItem(STREAK_KEY, JSON.stringify({ streak: this.streak, lastPayAt: this.lastPayAt }));
      else localStorage.removeItem(STREAK_KEY);
    } catch { /* storage unavailable */ }
  }

  private spawn(): boolean {
    const spot = this.game.traffic.pickSpot(90, 200, true);
    if (!spot) return false;
    const kind = KINDS[Math.floor(Math.random() * KINDS.length)];
    if (!(kind in VEHICLE_SPECS)) return false;
    const v = this.game.spawnVehicle(kind, spot.pos, spot.yaw);
    const d = this.game.traffic.adopt(v, 0.6);
    d.setLane(spot.lane);
    d.cruise = 21 + Math.random() * 3;
    d.civilian = false;
    d.obeySignals = false;
    const f = v.forward();
    v.body.setLinvel({ x: f.x * 12, y: 0, z: f.z * 12 }, true);
    this.target = v;
    this.name = NAMES[Math.floor(Math.random() * NAMES.length)];
    this.streakRemainingS(); // clears an expired streak (and its saved state) before pricing
    this.rewardMult = Math.min(3, 1 + 0.25 * this.streak);
    this.reward = Math.round((800 + Math.floor(Math.random() * 1201)) * this.rewardMult);
    this.timeLeft = ESCAPE_S;
    this.retargetT = 0;
    this.nearMissT = 0;
    this.setGoal(d);
    (this.game as any).bounty = { vehicle: v, name: this.name, reward: this.reward };
    this.game.bus.emit('mission', { kind: 'start', id: 'bounty', text: `${this.name} · $${this.reward}` });
    this.game.hud?.toast('BOUNTY', `Wreck the ${v.spec.name} — ${this.name} · $${this.reward}${this.rewardMult > 1 ? ` · STREAK x${this.rewardMult.toFixed(2)}` : ''}`, 4);
    return true;
  }

  /** Keep the target roaming road points 90-220 m from the player, so it stays
   *  in Traffic's 330 m despawn range while still moving aggressively. */
  private setGoal(d: ReturnType<Game['traffic']['adopt']>) {
    const pp = this.game.player.position;
    const horiz = Math.random() < 0.5;
    const dist = 90 + Math.random() * 130;
    const sign = Math.random() < 0.5 ? -1 : 1;
    const E = City.EXTENT - 20;
    if (horiz) {
      this._goal.set(THREE.MathUtils.clamp(pp.x + sign * dist, -E, E), 0, City.snapRoad(pp.z + (Math.random() - 0.5) * 420));
    } else {
      this._goal.set(City.snapRoad(pp.x + (Math.random() - 0.5) * 420), 0, THREE.MathUtils.clamp(pp.z + sign * dist, -E, E));
    }
    d.goal = this._goal.clone();
    this.retargetT = 20 + Math.random() * 10;
  }

  private pay(pos: THREE.Vector3) {
    const reward = this.reward, name = this.name;
    const now = Date.now();
    this.streak = now - this.lastPayAt <= STREAK_WINDOW_MS ? this.streak + 1 : 1;
    this.lastPayAt = now;
    this.saveStreak();
    const wanted: any = (this.game as any).wanted;
    const heatAdded = !!(!(this.game as any).missions?.run && wanted && wanted.level > 0 && wanted.level < 5 && typeof wanted.addHeat === 'function');
    if (heatAdded) wanted.addHeat(100);
    this.game.bus.emit('mission', { kind: 'pass', id: 'bounty', text: `${name} · $${reward}` });
    this.game.bus.emit('cash', { amount: reward, reason: `bounty: ${name}` });
    this.game.hud?.toast(`BOUNTY PAID +$${reward}`, `${name}${heatAdded ? ' · HEAT +1★' : ''}${this.streak > 1 ? ` · STREAK x${this.streak}` : ''}`, 4);
    this.game.shake = Math.max(this.game.shake, 0.03);
    (this.game as any).floaters?.spawn(`BOUNTY +$${reward}`, pos, '#ff6b5e', 1.6);
    this.end(true);
  }

  private end(_paid: boolean, msg = '') {
    if (!this.target) return;
    const v = this.target;
    const wasAi = v.driver === 'ai';
    this.game.traffic.release(v);
    if (!this.game.vehicles.includes(v)) { this.target = null; this.after(); return; }
    if (!v.destroyed && wasAi) this.game.removeVehicle(v);
    this.target = null;
    if (msg) {
      this.game.bus.emit('mission', { kind: 'fail', id: 'bounty', text: msg });
      this.game.hud?.toast('BOUNTY ESCAPED', msg, 3);
    }
    this.after();
  }

  private after() {
    (this.game as any).bounty = undefined;
    this.root.classList.remove('on');
    this.nextSpawn = 180 + Math.random() * 60;
  }

  /** Seconds left on the 3 min streak window, or 0 if none. Clears the streak on expiry. */
  private streakRemainingS(): number {
    if (this.streak <= 0 || this.lastPayAt <= 0) return 0;
    const rem = Math.ceil((STREAK_WINDOW_MS - (Date.now() - this.lastPayAt)) / 1000);
    if (rem <= 0) {
      const pp = this.game.player.position;
      this.game.bus.emit('ping', { kind: 'bounty-streak-expired', threshold: 0, distance: 0, position: new THREE.Vector3(pp.x, pp.y, pp.z) });
      this.streak = 0; this.lastPayAt = 0; this.rewardMult = 1; this.saveStreak(); return 0;
    }
    return rem;
  }

  /** L612: idle streak line under the minimap, only between bounties. */
  private renderIdleStreak(rem: number) {
    const show = !this.target && rem > 0 && this.streak > 0;
    const key = show ? `${this.streak}|${rem}` : '';
    if (key === this.idleKey) return;
    this.idleKey = key;
    if (!show) { this.idleEl.style.display = 'none'; this.idleEl.textContent = ''; return; }
    this.idleEl.style.display = '';
    this.idleEl.classList.toggle('low', rem <= 60);
    this.idleEl.textContent = `STREAK x${this.streak} · ${rem}s`;
  }

  update(dt: number) {
    const g = this.game;
    if (!this.target) {
      if (g.dead) { this.renderIdleStreak(0); return; }
      const rem = this.streakRemainingS(); // expiry resets streak/lastPayAt/rewardMult cleanly
      this.nextSpawn -= dt;
      if (this.nextSpawn <= 0 && !this.spawn()) { this.nextSpawn = 5; this.renderIdleStreak(rem); }
      else if (this.nextSpawn > 0) this.renderIdleStreak(rem);
      else this.renderIdleStreak(0); // spawned: main bounty panel owns the streak line
      return;
    }
    this.renderIdleStreak(0);
    const v = this.target;
    if (!g.vehicles.includes(v) || v.position.y < -5) { this.end(false, `${this.name} escaped`); return; }
    if (v.destroyed) return; // vehicleDestroyed handler pays out
    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.end(false, `${this.name} got away`); return; }
    const d = g.traffic.drivers.get(v);
    if (!d) { this.target = null; this.after(); return; }
    this.retargetT -= dt;
    if (this.nearMissT > 0) this.nearMissT -= dt;
    const pp = g.player.position;
    const toPlayer = Math.hypot(v.position.x - pp.x, v.position.z - pp.z);
    const pv = g.player.vehicle;
    if (pv && pv !== v && toPlayer < 5 && Math.abs(pv.speed) > 20 && this.nearMissT <= 0) {
      this.nearMissT = 3;
      const closeCall = Math.abs(pv.speed) > 30;
      g.shake = Math.max(g.shake, closeCall ? 0.02 : 0.015);
      if (closeCall) g.bus.emit('cash', { amount: 50, reason: `bounty close call: ${this.name}` });
      g.hud?.toast('SO CLOSE — FINISH IT!', `${this.name} · $${this.reward}${closeCall ? ' · CLOSE CALL +$50' : ''}`, 2);
      (g as any).floaters?.spawn(closeCall ? 'CLOSE CALL +$50' : 'SO CLOSE!', v.position, closeCall ? '#ffd45a' : '#ff6b5e', closeCall ? 1.5 : 1.4);
    }
    if (toPlayer < 6) offerCompat(g, { id: 'bounty-' + this.name, x: v.position.x, y: 1, z: v.position.z, r: 6, label: `Bounty — ${this.name} · $${this.reward}`, act: () => g.hud?.toast('BOUNTY', `Wreck the ${v.spec.name} — ${this.name} · $${this.reward}`, 2) });
    if (d.goal && (this.retargetT <= 0 || Math.hypot(d.goal.x - v.position.x, d.goal.z - v.position.z) < 25 || toPlayer > 280)) this.setGoal(d);
    if (toPlayer < 400) g.frameBlips.push({ x: v.position.x, z: v.position.z, color: '#ff4040' });
    const low = this.timeLeft < 20 ? ' class="low"' : '';
    const streakRem = this.streakRemainingS();
    this.root.classList.add('on');
    this.titleEl.textContent = `BOUNTY — ${this.name.toUpperCase()}`;
    this.bodyEl.innerHTML = `${v.spec.name.toUpperCase()} · $${this.reward}${this.rewardMult > 1 ? ` · x${this.rewardMult.toFixed(2)} STREAK` : ''} · ${Math.round(toPlayer)} m · <span${low}>${Math.ceil(this.timeLeft)}s</span> to escape` +
      (streakRem > 0 && this.streak > 0 ? `<div class="streak${streakRem <= 60 ? ' low' : ''}">STREAK x${this.streak} · ${streakRem}s</div>` : '');
  }
}

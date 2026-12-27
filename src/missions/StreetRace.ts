import * as THREE from 'three';
import { beamCalm, IDLE_H, IDLE_R } from '../render/BeamCalm';
import type { Game, System } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import { PAY } from '../systems/Bank';

type Pt = { x: number; z: number };
interface Route { name: string; color: number; points: Pt[]; }
interface Rival { v: Vehicle; next: number; done: boolean; base: number; nearPaid: boolean; gap: number; closing: boolean; hasGap: boolean; trend: number;
  defendT: number; defendSide: number; lastDefendEnd: number; boxStreak: number; openT: number;
  feintStage: number; feintT: number; feintLeg: number;
  reactFactor: number; passArmed: boolean; passActive: boolean; passDirty: boolean; passBehind: boolean; }

const P = 82; // City.PITCH
const ROUTES: Route[] = [
  { name: 'HARBOUR LOOP', color: 0x2ee6ff, points: [{ x: -P, z: -P }, { x: P, z: -P }, { x: P, z: P }, { x: -P, z: P }, { x: -P, z: -P }] },
  { name: 'DOWNTOWN DASH', color: 0xff4fd8, points: [{ x: -2 * P, z: -2 * P }, { x: 0, z: -2 * P }, { x: 2 * P, z: -2 * P }, { x: 2 * P, z: 2 * P }, { x: 0, z: 2 * P }, { x: -2 * P, z: 2 * P }, { x: -2 * P, z: -2 * P }] },
  { name: 'COASTAL CIRCUIT', color: 0xffc62e, points: [{ x: -4 * P, z: -4 * P }, { x: 4 * P, z: -4 * P }, { x: 4 * P, z: 4 * P }, { x: -4 * P, z: 4 * P }, { x: -4 * P, z: -4 * P }] },
];
const RIVALS: { kind: string; cruise: number }[] = [
  { kind: 'sports', cruise: 22 },
  { kind: 'muscle', cruise: 20 },
  { kind: 'sedan-sports', cruise: 19 },
];
const PRIZES = [1500, 800, 400, 150];
const CP_R = 15;
const TIME_LIMIT = 300;
const RECORD_KEY = 'havocbay-race-bests';
const STREAK_KEY = 'havocbay-race-near-streaks';
const REMATCH_WINDOW = 20;
const REMATCH_STREAK_BONUS = 0.25; // second consecutive rematch win on one route
const RUBBER_PAUSE = 3; // seconds after a heavy player crash with no cruise nudge
const SPIN_PAUSE = 5; // grace when a heavy crash also spins the car (>50% speed loss)
const SPIN_WINDOW = 0.5; // seconds after a heavy crash to watch for the speed drop
const SPIN_MIN_SPEED = 10; // m/s the pre-crash speed must exceed for a spin to count
const HEAVY_SEVERITY = 120; // force/mass at/above the Damage hp threshold
const NEAR_MISS_WINDOW = 10; // seconds between near-misses to keep a streak
const DRAFT_DIST = 6; // metres behind a rival counts as drafting
const DRAFT_TIME = 3; // seconds in tow before the surge fires
const DRAFT_SPEED = 20; // m/s the player must be travelling
const DRAFT_BOOST = 4.2; // m/s of forward impulse granted
const DRAFT_FX_DUR = 0.4; // seconds of side speed-line bursts after a DRAFT! surge
const DRAFT_FX_INTERVAL = 0.08; // seconds between side-burst pairs
const WRONG_WAY_TIME = 2; // seconds opposing the leg before warning
const WRONG_MIN_SPEED = 5; // m/s of travel required
const WRONG_DOT = -0.5; // travel direction more than 120° off the leg
const WRONG_WOBBLE_GRACE = 0.3; // s of correct heading that keeps the wrong-way timer
const DEFEND_DIST = 14; // player this far behind / alongside a rival (m) triggers a defend
const DEFEND_T = 2.2; // s a rival holds his door shut
const FEINT_BRAKE_T = 0.7; // s the rival dips cruise before the corner
const FEINT_SURGE_T = 1.4; // s the rival surges back after the feint
const FEINT_DIST = 50; // rival within this of the corner checkpoint may feint
const OPEN_GAP_T = 2.6; // s a boxed rival lifts off and opens a gap
const PASS_CONTACT = 3.1; // centres closer than this while passing = contact, no clean pay
const CLEAN_TARGET = 3; // clean overtakes that pay PAY.gig

/** Street races: pull up to a glowing gate in any car, press X, beat 3 AI rivals
 *  around a road-grid loop. Countdown, checkpoint pursuit, live position, cash prizes. */
export class StreetRace implements System {
  private root: HTMLDivElement;
  private titleEl: HTMLDivElement;
  private bodyEl: HTMLDivElement;
  private gates: THREE.Group[] = [];
  private gateMats: THREE.MeshBasicMaterial[] = [];
  private gateRingMats: THREE.MeshBasicMaterial[] = [];
  private gateColors: number[] = [];
  private highlightIdx = -1;
  private highlightUntil = -1;
  private prevStatsOpen = false;
  private cpBeam: THREE.Group;
  private cpMat: THREE.MeshBasicMaterial;
  private cpRingMat: THREE.MeshBasicMaterial;
  private phase: 'idle' | 'countdown' | 'racing' | 'done' = 'idle';
  private route: Route | null = null;
  private next = 1;
  private rivals: Rival[] = [];
  private raceTime = 0;
  private countT = 0;
  private lastCount = 4;
  private bests: Record<string, number> = {};
  private nearStreakBests: Record<string, number> = {};
  private lastFinish: { idx: number; at: number } | null = null;
  private wasRematch = false;
  private rematchFlashUntil = -1;
  private rematchWasRematch = false;
  private rematchStreak = 0;
  private rematchStreakIdx = -1;
  private chainResetIdx = -1; // route whose streak bonus just paid (L646); shown until the window lapses or a race starts
  private rubberPauseUntil = -1;
  private spinWatchUntil = -1;
  private spinBaseline = 0;
  private spinCrashAt = -1;
  private spinExtended = false;
  private lastPvSpeed = 0;
  private nearStreak = 0;
  private lastNearMiss = -Infinity;
  private nearPopUntil = -1; // brief title scale-pop window on x2+ near-misses
  private draftT = 0;
  private draftUsedNext = -1; // checkpoint leg the surge was already spent on
  private draftFxUntil = -1; // side speed-line bursts run until this game.time
  private draftFxNext = -1; // next burst-pair time while the window is live
  private wrongT = 0;
  private wrongActive = false;
  private wrongNextShake = -1;
  private wrongGoodT = 0;
  private cleanOvertakes = 0;
  private gigPaid = false;
  private reactNote = '';
  private reactNoteUntil = -1;
  private readonly _v = new THREE.Vector3();
  private readonly _fwd = new THREE.Vector3();
  private readonly _side = new THREE.Vector3();
  private readonly _dir = new THREE.Vector3();

  constructor(private game: Game) {
    (game as any).streetRace = this;
    this.root = document.createElement('div');
    this.root.id = 'street-race';
    this.root.innerHTML = `<div id="sr-title">STREET RACE</div><div id="sr-body"></div>`;
    const ui = document.getElementById('ui');
    if (ui) ui.appendChild(this.root);
    const style = document.createElement('style');
    style.textContent = `
      #street-race { position:absolute; left:50%; top:152px; transform:translateX(-50%); min-width:280px; text-align:center;
        background:rgba(8,10,14,.72); border:1px solid rgba(46,230,255,.65); border-radius:10px; padding:8px 16px 10px;
        pointer-events:none; opacity:0; transition:opacity .2s; box-shadow:0 4px 24px rgba(0,0,0,.55); }
      #street-race.on { opacity:1; }
      #sr-title { font-family:'Bebas Neue'; font-size:22px; letter-spacing:5px; color:#2ee6ff; text-shadow:0 2px 8px rgba(0,0,0,.9); transform-origin:center; transition:transform .12s ease-out, color .15s; }
      #street-race.near-pop #sr-title { transform:scale(1.35); }
      #street-race.near-gold #sr-title { color:#ffd700; text-shadow:0 0 12px rgba(255,215,0,.9), 0 2px 8px rgba(0,0,0,.9); }
      #street-race.rematch-urgent #sr-title { color:#ffd700; text-shadow:0 0 14px rgba(255,215,0,.95), 0 2px 8px rgba(0,0,0,.9); animation:rematch-pulse .45s ease-in-out infinite alternate; }
      @keyframes rematch-pulse { from { opacity:.55; } to { opacity:1; } }
      #street-race.rematch-expired { border-color:rgba(255,215,0,.95); }
      #street-race.rematch-expired #sr-title { color:#ffd700; text-shadow:0 0 14px rgba(255,215,0,.95), 0 2px 8px rgba(0,0,0,.9); animation:rematch-expired-flash .3s steps(2, end) 4; }
      @keyframes rematch-expired-flash { from { opacity:.25; } to { opacity:1; } }
      #sr-body { font-family:'Bebas Neue'; font-size:20px; letter-spacing:2px; color:#fff; text-shadow:0 2px 6px rgba(0,0,0,.9); line-height:1.35; }
      #sr-body .big { font-size:44px; }
      #street-race.wrongway { border-color:rgba(255,64,64,.9); }
      #street-race.held { border-color:rgba(46,230,255,.25); }
      #street-race.held #sr-title { color:#7fa8b0; }
      #sr-body .heldline { color:#8fbcc4; font-size:15px; letter-spacing:3px; }
      #sr-body .streakline { color:#cbb96a; font-size:15px; letter-spacing:3px; }
      #sr-body .chainreset { color:#7d929c; font-size:15px; letter-spacing:3px; opacity:.85; }
      #sr-body .wrong { color:#ff4040; font-size:32px; letter-spacing:4px; }
      #sr-body .draftwrap { display:block; font-size:13px; letter-spacing:3px; color:#38b6ff; margin-top:4px; }
      #sr-body .drafttrack { display:inline-block; width:140px; height:8px; border:1px solid rgba(56,182,255,.8); border-radius:4px; vertical-align:middle; margin-left:8px; overflow:hidden; background:rgba(56,182,255,.12); }
      #sr-body .draftfill { display:block; height:100%; background:linear-gradient(90deg,#38b6ff,#ffe95a); }
      #sr-body .draftused { display:block; font-size:13px; letter-spacing:3px; color:#6e8a99; margin-top:4px; }
      #sr-body .turnaround { display:block; font-size:15px; letter-spacing:3px; color:#9aa8b0; opacity:.75; }
      #sr-body .reactline { display:block; font-size:15px; letter-spacing:3px; color:#ffb03a; }`;
    document.head.appendChild(style);
    this.titleEl = this.root.querySelector('#sr-title')!;
    this.bodyEl = this.root.querySelector('#sr-body')!;

    ROUTES.forEach((r, i) => {
      const { beamMat, ringMat, group } = this.makeBeam(r.color, beamCalm);
      group.position.set(r.points[0].x, 0, r.points[0].z);
      this.gateMats.push(beamMat); this.gateRingMats.push(ringMat); this.gateColors.push(r.color);
      this.gates.push(group);
      this.game.gfx.scene.add(group);
      void i;
    });
    const cp = this.makeBeam(0xffe95a);
    this.cpMat = cp.beamMat; this.cpRingMat = cp.ringMat;
    this.cpBeam = cp.group; this.cpBeam.visible = false;
    this.game.gfx.scene.add(this.cpBeam);

    this.game.bus.on('playerDied', () => this.abort(false));
    this.game.bus.on('playerExitVehicle', () => this.abort(false));
    this.game.bus.on('vehicleDestroyed', (e) => { if (this.game.player.vehicle === e.vehicle) this.abort(false); });
    this.game.bus.on('impact', (e) => {
      if (this.phase !== 'racing') return;
      if (e.other) for (const r of this.rivals) if (r.passActive && (r.v === e.other || r.v === e.vehicle)) r.passDirty = true;
      if (e.vehicle !== this.game.player.vehicle || !e.vehicle.spec.mass) return;
      if (e.force / e.vehicle.spec.mass >= HEAVY_SEVERITY) {
        this.rubberPauseUntil = this.game.time + RUBBER_PAUSE;
        // Watch for a spin: speed sampled on the previous frame is pre-crash
        // (impact fires after the physics step), so a >50% fall within 0.5 s
        // means the car kept losing momentum — extend the grace to 5 s.
        this.spinCrashAt = this.game.time;
        this.spinBaseline = this.lastPvSpeed > 0 ? this.lastPvSpeed : Math.abs(e.vehicle.speed);
        this.spinWatchUntil = this.game.time + SPIN_WINDOW;
        this.spinExtended = false;
        this.draftFxUntil = -1; this.draftFxNext = -1; // L657: a heavy crash cancels the remaining DRAFT side bursts
        this.draftT = 0;
        this.nearStreak = 0;
        this.lastNearMiss = -Infinity;
      }
    });
    try {
      const saved = JSON.parse(localStorage.getItem(RECORD_KEY) ?? '{}') as Record<string, unknown>;
      for (const [k, v] of Object.entries(saved)) if (typeof v === 'number' && Number.isFinite(v) && v > 0) this.bests[k] = v;
    } catch { /* records unavailable */ }
    try {
      const saved = JSON.parse(localStorage.getItem(STREAK_KEY) ?? '{}') as Record<string, unknown>;
      for (const [k, v] of Object.entries(saved)) if (typeof v === 'number' && Number.isFinite(v) && v > 0) this.nearStreakBests[k] = Math.floor(v);
    } catch { /* streak records unavailable */ }
  }

  private saveBests() {
    try { localStorage.setItem(RECORD_KEY, JSON.stringify(this.bests)); } catch { /* storage unavailable */ }
  }

  private saveNearStreakBests() {
    try { localStorage.setItem(STREAK_KEY, JSON.stringify(this.nearStreakBests)); } catch { /* storage unavailable */ }
  }

  /** Clear stored per-route near-miss streak bests (cheat `reset nearstreaks`); returns how many were cleared. */
  resetNearStreaks(): number {
    const cleared = Object.keys(this.nearStreakBests).length;
    this.nearStreakBests = {};
    try { localStorage.removeItem(STREAK_KEY); } catch { /* storage unavailable */ }
    return cleared;
  }

  private makeBeam(color: number, idle = false) {
    const beamMat = new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.18, side: THREE.DoubleSide, blending: THREE.AdditiveBlending, depthWrite: false });
    const ringMat = new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.9, side: THREE.DoubleSide, blending: THREE.AdditiveBlending, depthWrite: false });
    const beam = new THREE.Mesh(idle ? new THREE.CylinderGeometry(IDLE_R, IDLE_R, IDLE_H, 10, 1, true) : new THREE.CylinderGeometry(2.4, 2.7, 36, 20, 1, true), beamMat);
    beam.position.y = idle ? IDLE_H / 2 : 18;
    const ring = new THREE.Mesh(new THREE.RingGeometry(2.7, 3.8, 32), ringMat);
    ring.rotation.x = -Math.PI / 2; ring.position.y = 0.15;
    const group = new THREE.Group(); group.add(beam, ring); group.renderOrder = 3;
    return { beamMat, ringMat, group };
  }

  /** Index of the route with the fastest stored best, or -1 when no bests exist. */
  private fastestRouteIdx(): number {
    let bestIdx = -1, bestSecs = Infinity;
    ROUTES.forEach((r, i) => {
      const v = this.bests[r.name];
      if (typeof v === 'number' && v < bestSecs) { bestSecs = v; bestIdx = i; }
    });
    return bestIdx;
  }

  /** L645: live rematch-streak chain for the KeyP panel (route + count), or null when no chain is live. */
  rematchStreakInfo(): { name: string; count: number; secsLeft: number | null } | null {
    if (this.rematchStreak < 1 || this.rematchStreakIdx < 0 || this.rematchStreakIdx >= ROUTES.length) return null;
    if (this.phase === 'idle') {
      const f = this.lastFinish;
      if (!f || f.idx !== this.rematchStreakIdx) return null;
      const left = REMATCH_WINDOW - (this.game.time - f.at);
      if (left <= 0) return null;
      return { name: ROUTES[this.rematchStreakIdx].name, count: this.rematchStreak, secsLeft: Math.ceil(left) };
    }
    return { name: ROUTES[this.rematchStreakIdx].name, count: this.rematchStreak, secsLeft: null };
  }

  private nearGate(): number {
    const pv = this.game.player.vehicle;
    if (!pv || pv.destroyed || this.game.dead || this.game.autopilot.active) return -1;
    for (let i = 0; i < ROUTES.length; i++) {
      const p = ROUTES[i].points[0];
      if (Math.hypot(pv.position.x - p.x, pv.position.z - p.z) < 14) return i;
    }
    return -1;
  }

  private start(routeIdx: number) {
    this.highlightIdx = -1; this.highlightUntil = -1;
    const g = this.game, route = ROUTES[routeIdx];
    const start = route.points[0], second = route.points[1];
    const dx = second.x - start.x, dz = second.z - start.z;
    const len = Math.hypot(dx, dz) || 1;
    const yaw = Math.atan2(dx / len, dz / len);
    // Rematch inside the window: short 1.0 s count + 0.5 s GO hold = 1.5 s total.
    const isRematch = this.lastFinish?.idx === routeIdx && g.time - this.lastFinish.at < REMATCH_WINDOW;
    this.rematchWasRematch = isRematch;
    if (!isRematch) { this.rematchStreak = 0; this.rematchStreakIdx = -1; }
    this.chainResetIdx = -1;
    this.route = route; this.next = 1; this.phase = 'countdown'; this.countT = isRematch ? 1.0 : 3.6; this.lastCount = isRematch ? 1 : 4;
    this.raceTime = 0; this.lastFinish = null; this.rubberPauseUntil = -1;
    this.spinWatchUntil = -1; this.spinBaseline = 0; this.spinCrashAt = -1; this.spinExtended = false; this.lastPvSpeed = 0;
    this.nearStreak = 0; this.lastNearMiss = -Infinity; this.nearPopUntil = -1;
      this.root.classList.remove('near-pop', 'near-gold', 'rematch-urgent');
      this.draftT = 0; this.draftUsedNext = -1; this.draftFxUntil = -1; this.draftFxNext = -1;
      this.wrongT = 0; this.wrongActive = false; this.wrongNextShake = -1; this.wrongGoodT = 0;
      this.rivals = [];
      this.cleanOvertakes = 0; this.gigPaid = false; this.reactNote = ''; this.reactNoteUntil = -1;
    RIVALS.forEach((r, i) => {
      const back = 9 + i * 7;
      const px = -dz / len, pz = dx / len; // lateral unit
      const side = i % 2 === 0 ? 3.5 : -3.5;
      const pos = new THREE.Vector3(start.x - (dx / len) * back + px * side, 0.9, start.z - (dz / len) * back + pz * side);
      const v = g.spawnVehicle(r.kind, pos, yaw);
      v.input.handbrake = true;
      this.rivals.push({ v, next: 1, done: false, base: r.cruise, nearPaid: false, gap: 0, closing: false, hasGap: false, trend: 0,
        defendT: 0, defendSide: 0, lastDefendEnd: -10, boxStreak: 0, openT: 0, feintStage: 0, feintT: 0, feintLeg: -1,
        reactFactor: 1, passArmed: true, passActive: false, passDirty: false, passBehind: false });
    });
    this.gates.forEach((gt) => (gt.visible = false));
    this.cpBeam.visible = false;
    g.bus.emit('mission', { kind: 'start', id: 'street-race', text: route.name });
    g.hud?.toast(isRematch ? 'REMATCH!' : 'STREET RACE', `${route.name} · ${route.points.length - 1} checkpoints${isRematch ? ' · quick restart' : ''}`, 3);
  }

  private launch() {
    this.phase = 'racing';
    for (const r of this.rivals) {
      if (r.v.destroyed || !this.game.vehicles.includes(r.v)) continue;
      const d = this.game.traffic.adopt(r.v, 0.9);
      d.cruise = r.base;
      d.setLane(2.2);
      d.obeySignals = false;
      const cp = this.route!.points[r.next];
      d.goal = new THREE.Vector3(cp.x, 0, cp.z);
    }
    const cp = this.route!.points[this.next];
    this.cpBeam.position.set(cp.x, 0, cp.z);
    this.cpBeam.visible = true;
  }

  private finish() {
    const g = this.game, route = this.route!;
    const done = this.rivals.filter((r) => r.done).length;
    const pos = Math.min(done + 1, PRIZES.length);
    const prize = PRIZES[pos - 1];
    const timeBonus = this.raceTime < 120 ? 250 : 0;
    let total = prize + timeBonus;
    const idx = ROUTES.indexOf(route);
    let streakBonus = 0;
    if (this.rematchWasRematch && pos === 1) {
      if (this.rematchStreakIdx !== idx) { this.rematchStreak = 1; this.rematchStreakIdx = idx; }
      else this.rematchStreak++;
      if (this.rematchStreak >= 2) {
        streakBonus = Math.round(total * REMATCH_STREAK_BONUS);
        total += streakBonus;
        this.rematchStreak = 0; this.rematchStreakIdx = -1;
        this.chainResetIdx = idx;
      }
    } else if (this.rematchWasRematch) {
      this.rematchStreak = 0; this.rematchStreakIdx = -1;
    }
    const prev = this.bests[route.name];
    const isRecord = prev === undefined || this.raceTime < prev;
    if (isRecord) { this.bests[route.name] = this.raceTime; this.saveBests(); }
    this.lastFinish = { idx, at: g.time };
    let nearestGap: number | null = null;
    for (const r of this.rivals) {
      if (r.v.destroyed || !g.vehicles.includes(r.v) || !r.hasGap) continue;
      if (nearestGap === null || Math.abs(r.gap) < Math.abs(nearestGap)) nearestGap = r.gap;
    }
    const gapText = nearestGap === null ? '' : nearestGap >= 0 ? ` · RIVAL ${Math.round(nearestGap)} m BACK` : ` · RIVAL ${Math.round(-nearestGap)} m AHEAD`;
    g.bus.emit('mission', { kind: 'pass', id: 'street-race', text: `${route.name} — ${pos}${pos === 1 ? 'st' : pos === 2 ? 'nd' : pos === 3 ? 'rd' : 'th'} in ${this.raceTime.toFixed(1)}s` });
    g.bus.emit('cash', { amount: total, reason: 'street race prize' });
    g.shake = Math.max(g.shake, 0.02);
    g.hud?.toast(pos === 1 ? `YOU WIN +$${total}` : `RACE FINISHED +$${total}`, `${pos}${pos === 1 ? 'st' : pos === 2 ? 'nd' : pos === 3 ? 'rd' : 'th'} · ${route.name} · ${this.raceTime.toFixed(1)}s${timeBonus ? ' · speed bonus +$250' : ''}${isRecord ? ' · NEW RECORD!' : ''}${streakBonus ? ` · REMATCH STREAK! +$${streakBonus}` : ''}${this.cleanOvertakes ? ` · ${this.cleanOvertakes} CLEAN OVERTAKE${this.cleanOvertakes > 1 ? 'S' : ''}` : ''}${gapText}`, 4);
    if (streakBonus && g.player.vehicle) (g as any).floaters?.spawn(`REMATCH STREAK! +$${streakBonus}`, g.player.vehicle.position, '#ffd700', 1.3);
    this.cleanup();
  }

  private fail(reason: string) {
    this.lastFinish = null; this.rematchStreak = 0; this.rematchStreakIdx = -1; this.chainResetIdx = -1;
    this.game.bus.emit('mission', { kind: 'fail', id: 'street-race', text: reason });
    this.game.hud?.toast('RACE FAILED', reason, 2.5);
    this.cleanup();
  }

  private abort(announce: boolean) {
    if (this.phase === 'idle' || this.phase === 'done') return;
    this.lastFinish = null; this.rematchStreak = 0; this.rematchStreakIdx = -1; this.chainResetIdx = -1;
    if (announce) this.game.hud?.toast('RACE CANCELLED', '', 2);
    this.cleanup();
  }

  private cleanup() {
    this.phase = 'idle'; this.route = null; this.next = 1; this.raceTime = 0; this.rubberPauseUntil = -1; this.rematchWasRematch = false;
    this.spinWatchUntil = -1; this.spinBaseline = 0; this.spinCrashAt = -1; this.spinExtended = false; this.lastPvSpeed = 0;
    this.nearStreak = 0; this.lastNearMiss = -Infinity; this.nearPopUntil = -1;
    this.draftT = 0; this.draftUsedNext = -1; this.draftFxUntil = -1; this.draftFxNext = -1;
    this.wrongT = 0; this.wrongActive = false; this.wrongNextShake = -1; this.wrongGoodT = 0;
    this.cleanOvertakes = 0; this.gigPaid = false; this.reactNote = ''; this.reactNoteUntil = -1;
      this.root.classList.remove('wrongway', 'near-pop', 'near-gold', 'rematch-urgent', 'rematch-expired');
    this.root.classList.remove('held');
    for (const r of this.rivals) {
      this.game.traffic.release(r.v);
      if (this.game.vehicles.includes(r.v)) this.game.removeVehicle(r.v);
    }
    this.rivals = [];
    this.cpBeam.visible = false;
    this.gates.forEach((gt) => (gt.visible = true));
    this.root.classList.remove('on');
  }

  /** Route distance travelled: completed legs plus fraction of the current leg. */
  private progress(next: number, x: number, z: number): number {
    const pts = this.route!.points;
    let done = 0;
    for (let i = 1; i < next; i++) done += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].z - pts[i - 1].z);
    const from = pts[next - 1], to = pts[next];
    const leg = Math.hypot(to.x - from.x, to.z - from.z) || 1;
    return done + leg * Math.min(1, Math.max(0, 1 - Math.hypot(to.x - x, to.z - z) / leg));
  }

  private updateRivals(dt: number) {
    const route = this.route!;
    for (const r of this.rivals) {
      if (r.done) continue;
      if (r.v.destroyed || !this.game.vehicles.includes(r.v)) { r.done = true; continue; }
      const cp = route.points[r.next];
      if (Math.hypot(cp.x - r.v.position.x, cp.z - r.v.position.z) < CP_R) {
        if (r.next >= route.points.length - 1) r.done = true;
        else {
          r.next++; r.feintLeg = -1; r.feintStage = 0; r.feintT = 0;
          const d = this.game.traffic.drivers.get(r.v);
          if (d) d.goal = new THREE.Vector3(route.points[r.next].x, 0, route.points[r.next].z);
        }
      }
    }
    // Rubber-band: nudge cruise only (never teleport) so a rival far behind
    // gains a little pace and one far ahead eases off, keeping finishes close.
    const pv = this.game.player.vehicle;
    if (!pv || pv.destroyed) return;
    this.reactRivals(dt, pv);
    const playerProg = this.progress(this.next, pv.position.x, pv.position.z);
    for (const r of this.rivals) {
      if (r.done || r.v.destroyed || !this.game.vehicles.includes(r.v)) continue;
      const d = this.game.traffic.drivers.get(r.v);
      if (!d) continue;
      const gap = playerProg - this.progress(r.next, r.v.position.x, r.v.position.z);
      // L647: trend vs last frame's |gap| — 1 shrinking (closing), -1 growing, 0 stable/first sample.
      r.trend = !r.hasGap ? 0 : Math.abs(gap) < Math.abs(r.gap) - 0.05 ? 1 : Math.abs(gap) > Math.abs(r.gap) + 0.05 ? -1 : 0;
      r.closing = r.trend === 1;
      r.gap = gap; r.hasGap = true;
      // After a heavy crash, hold cruise for 3 s: rivals keep their pace (gap
      // tracking above still feeds the minimap blips) instead of surging past.
      if (this.game.time < this.rubberPauseUntil) continue;
      if (r.reactFactor !== 1 || r.defendT > 0) { d.cruise += (r.base * r.reactFactor - d.cruise) * Math.min(1, dt * 4); continue; }
      const target = Math.abs(gap) < 12 ? r.base : r.base * (1 + Math.max(-0.12, Math.min(0.22, gap * 0.0035)));
      d.cruise += (target - d.cruise) * Math.min(1, dt * 2);
    }
  }

  private setReactNote(s: string) { this.reactNote = s; this.reactNoteUntil = this.game.time + 2.2; }

  private payCleanOvertake(r: Rival) {
    this.cleanOvertakes++; r.boxStreak = 0; r.lastDefendEnd = -10;
    const pv = this.game.player.vehicle!;
    this.game.bus.emit('cash', { amount: PAY.petty, reason: 'clean overtake' });
    (this.game as any).floaters?.spawn(`CLEAN OVERTAKE +$${PAY.petty}`, pv.position, '#3dff7a', 1.3);
    this.setReactNote(`CLEAN OVERTAKE ${this.cleanOvertakes}/${CLEAN_TARGET} +${PAY.petty}`);
    if (this.cleanOvertakes >= CLEAN_TARGET && !this.gigPaid) {
      this.gigPaid = true;
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'three clean overtakes' });
      this.game.hud?.toast('THREE CLEAN OVERTAKES', `+${PAY.gig} dollars - pick your pass, not your checkpoint`, 3);
      (this.game as any).floaters?.spawn(`THREE CLEAN! +$${PAY.gig}`, pv.position, '#ffd700', 1.6);
    }
  }

  /** Rivals that react: defend their line alongside, brake-feint before corners, and open a gap after boxing twice. */
  private reactRivals(dt: number, pv: Vehicle) {
    const route = this.route!;
    for (const r of this.rivals) {
      if (r.done || r.v.destroyed || !this.game.vehicles.includes(r.v)) continue;
      const d = this.game.traffic.drivers.get(r.v); if (!d) continue;
      const rv = r.v;
      rv.forward(this._fwd);
      const dx = pv.position.x - rv.position.x, dz = pv.position.z - rv.position.z;
      const along = dx * this._fwd.x + dz * this._fwd.z;
      const side = dx * -this._fwd.z + dz * this._fwd.x; // >0: player on rival's right
      const dist = Math.hypot(dx, dz);
      if (r.passActive && dist < PASS_CONTACT) r.passDirty = true;
      // Pass window: player behind/side of rival, resolved once he is clearly ahead.
      if (along < -12) { r.passArmed = true; r.passActive = false; }
      if (r.passArmed && along > -12 && along < 12 && Math.abs(side) < 5.5 && dist < 16) { r.passActive = true; r.passBehind = false; }
      if (r.passActive && along < -2) r.passBehind = true;
      if (r.passActive && along >= 4.5 && Math.abs(side) < 6) {
        r.passArmed = false; r.passActive = false;
        if (!r.passBehind) r.passDirty = false;
        else if (r.passDirty) { r.passDirty = false; this.setReactNote('CONTACT - NO CLEAN PAY'); (this.game as any).floaters?.spawn('DIRTY PASS', pv.position, '#ff4040', 1.2); }
        else this.payCleanOvertake(r);
      }
      // Feint timers run even when the player is not alongside.
      r.reactFactor = 1;
      if (r.feintStage === 1 || r.feintStage === 2) {
        r.feintT -= dt;
        r.reactFactor = r.feintStage === 1 ? 0.55 : 1.14;
        if (r.feintT <= 0) { if (r.feintStage === 1) { r.feintStage = 2; r.feintT = FEINT_SURGE_T; d.lane = 2.2; } else { r.feintStage = 0; } }
      }
      if (r.openT > 0) { r.openT -= dt; r.reactFactor = 0.5; }
      else if (r.defendT > 0) {
        r.defendT -= dt;
        if (r.defendT <= 0) r.lastDefendEnd = this.game.time;
        else r.reactFactor = 1.06;
      }
      if (dist > 60 && r.defendT <= 0 && r.openT <= 0) continue;
      // Brake-feint: only before a real corner on this rival's next leg.
      if (r.feintStage === 0 && r.feintLeg !== r.next && r.next >= 1 && r.next < route.points.length - 1 && along > -30 && along < 12) {
        const a = route.points[r.next - 1], b = route.points[r.next], c = route.points[r.next + 1];
        const l1x = b.x - a.x, l1z = b.z - a.z, l2x = c.x - b.x, l2z = c.z - b.z;
        const dot = (l1x * l2x + l1z * l2z) / ((Math.hypot(l1x, l1z) || 1) * (Math.hypot(l2x, l2z) || 1));
        if (dot < 0.7 && Math.hypot(b.x - rv.position.x, b.z - rv.position.z) < FEINT_DIST) {
          r.feintLeg = r.next; r.feintStage = 1; r.feintT = FEINT_BRAKE_T; r.reactFactor = 0.55;
          this.setReactNote('RIVAL FEINTS!'); (this.game as any).floaters?.spawn('FEINT!', rv.position, '#ffb03a', 1.2);
        }
      }
      // Defend: player pulling alongside from behind.
      if (r.feintStage === 0 && r.openT <= 0 && r.defendT <= 0 && along > -DEFEND_DIST && along < 4 && Math.abs(side) < 5 && dist < 16 && Math.abs(pv.speed) > 8) {
        const s = side !== 0 ? Math.sign(side) : r.defendSide || 1;
        if (r.boxStreak > 0 && this.game.time - r.lastDefendEnd < 6) r.boxStreak++; else r.boxStreak = 1;
        if (r.boxStreak >= 2) {
          r.boxStreak = 0; r.reactFactor = 0.5; r.openT = OPEN_GAP_T; r.defendSide = -s;
          d.lane = s > 0 ? 0.2 : 6.4; // away from the player: the door opens
          this.setReactNote('RIVAL BOXED YOU TWICE - GAP OPEN!'); (this.game as any).floaters?.spawn('GAP OPEN!', rv.position, '#3dff7a', 1.3);
        } else {
          r.defendT = DEFEND_T; r.defendSide = s; r.reactFactor = 1.06;
          d.lane = s > 0 ? 6.4 : 0.2; // close the door on the player's side
          this.setReactNote('RIVAL DEFENDING!'); (this.game as any).floaters?.spawn('DEFENDING!', rv.position, '#ff6a1f', 1.2);
        }
      }
    }
  }

  private checkNearMisses(pv: Vehicle) {
    for (const r of this.rivals) {
      if (r.done || r.v.destroyed || !this.game.vehicles.includes(r.v)) continue;
      const d = Math.hypot(pv.position.x - r.v.position.x, pv.position.z - r.v.position.z);
      if (d > 4.5) r.nearPaid = false; // re-arm once clearly past / clear of the rival
      if (r.nearPaid || d > 2.5 || Math.abs(pv.speed) <= 15 || Math.abs(r.v.speed) < 4) continue;
      r.nearPaid = true;
      this.nearStreak = this.game.time - this.lastNearMiss <= NEAR_MISS_WINDOW ? this.nearStreak + 1 : 1;
      this.lastNearMiss = this.game.time;
      if (this.route && this.nearStreak > (this.nearStreakBests[this.route.name] ?? 0)) {
        const prevBest = this.nearStreakBests[this.route.name] ?? 0;
        this.nearStreakBests[this.route.name] = this.nearStreak;
        this.saveNearStreakBests();
        if (prevBest > 0) this.game.hud?.toast(`NEW NEAR STREAK x${this.nearStreak}`, `${this.route.name} · previous best x${prevBest}`, 3);
      }
      if (this.nearStreak >= 2) this.nearPopUntil = this.game.time + 0.35;
      const amount = this.nearStreak === 1 ? 50 : this.nearStreak === 2 ? 75 : 100;
      this.game.bus.emit('cash', { amount, reason: 'race near-miss' });
      (this.game as any).floaters?.spawn(this.nearStreak > 1 ? `NEAR MISS x${this.nearStreak}! +$${amount}` : `NEAR MISS! +$${amount}`, this._v.set((pv.position.x + r.v.position.x) / 2, 1.5, (pv.position.z + r.v.position.z) / 2), '#ffe95a', 1.2);
      this.game.shake = Math.max(this.game.shake, 0.008);
    }
  }

  /** Extend the current crash grace to SPIN_PAUSE total once, if the car
   *  spun: speed fell >50% below the pre-crash sample within SPIN_WINDOW. */
  private checkSpinExtension(pv: Vehicle) {
    if (this.spinWatchUntil < 0 || this.spinExtended) return;
    if (this.game.time > this.spinWatchUntil) { this.spinWatchUntil = -1; return; }
    if (this.spinBaseline > SPIN_MIN_SPEED && Math.abs(pv.speed) <= this.spinBaseline * 0.5) {
      this.spinExtended = true;
      this.rubberPauseUntil = Math.max(this.rubberPauseUntil, this.spinCrashAt + SPIN_PAUSE);
      pv.forward(this._fwd);
      this._v.copy(pv.position).addScaledVector(this._fwd, -(pv.spec.hz + 0.4)); this._v.y = Math.max(0.15, this._v.y - 0.35);
      (this.game as any).fx?.emit?.('dust', this._v, { count: 4, intensity: 1, color: 0x9a9a9a });
    }
  }

  private checkDraft(pv: Vehicle, dt: number) {
    if (this.draftUsedNext === this.next || pv.grounded < 2 || pv.speed <= DRAFT_SPEED) { this.draftT = 0; return; }
    pv.forward(this._fwd);
    let drafting = false;
    for (const r of this.rivals) {
      if (r.done || r.v.destroyed || !this.game.vehicles.includes(r.v) || Math.abs(r.v.speed) < 4) continue;
      const dx = r.v.position.x - pv.position.x, dz = r.v.position.z - pv.position.z;
      if (dx * dx + dz * dz > DRAFT_DIST * DRAFT_DIST) continue;
      const along = dx * this._fwd.x + dz * this._fwd.z;
      const lateral = Math.abs(dx * -this._fwd.z + dz * this._fwd.x);
      if (along <= 1 || lateral > 3) continue; // must be in tow, not alongside
      drafting = true; break;
    }
    if (!drafting) { this.draftT = 0; return; }
    this.draftT += dt;
    if (this.draftT < DRAFT_TIME) return;
    this.draftT = 0;
    this.draftUsedNext = this.next;
    pv.forward(this._fwd);
    pv.body.applyImpulse({ x: this._fwd.x * pv.spec.mass * DRAFT_BOOST, y: 0, z: this._fwd.z * pv.spec.mass * DRAFT_BOOST }, true);
    this._v.copy(pv.position).addScaledVector(this._fwd, -(pv.spec.hz + 0.4)); this._v.y += 0.45;
    (this.game as any).fx?.emit?.('sparks', this._v, { intensity: 0.8 });
    (this.game as any).floaters?.spawn('DRAFT!', pv.position, '#38b6ff', 1.3);
    this.game.shake = Math.max(this.game.shake, 0.012);
    this.draftFxUntil = this.game.time + DRAFT_FX_DUR;
    this.draftFxNext = this.game.time;
  }

  /** Speed-line sparks trailing along both flanks for DRAFT_FX_DUR after a surge.
   *  L656: heat scales with live speed from DRAFT_SPEED to the car's top speed —
   *  brighter (whiter) colour, higher intensity (faster streak velocity) and
   *  more sparks per flank, spawned a touch further back, so a near-top-speed
   *  surge reads faster than one at the drafting threshold. */
  private emitDraftFx(pv: Vehicle) {
    if (this.game.time >= this.draftFxUntil || this.game.time < this.draftFxNext) return;
    this.draftFxNext = this.game.time + DRAFT_FX_INTERVAL;
    pv.forward(this._fwd);
    this._side.set(-this._fwd.z, 0, this._fwd.x);
    this._dir.copy(this._fwd).negate();
    const fx = (this.game as any).fx;
    if (!fx?.emit) return;
    const top = pv.spec.topSpeed > DRAFT_SPEED ? pv.spec.topSpeed : DRAFT_SPEED + 25;
    const heat = Math.min(1, Math.max(0, (Math.abs(pv.speed) - DRAFT_SPEED) / (top - DRAFT_SPEED)));
    // Warm orange at threshold -> pale cyan-white at top speed (packed, no alloc).
    const r = Math.round(255 - (255 - 224) * heat), g = Math.round(160 + (255 - 160) * heat), b = Math.round(46 + (255 - 46) * heat);
    const color = heat > 0.2 ? (r << 16) | (g << 8) | b : undefined;
    for (const s of [1, -1]) {
      this._v.copy(pv.position).addScaledVector(this._side, s * (pv.spec.hx + 0.35 + 0.15 * heat)).addScaledVector(this._fwd, -0.5 - 0.6 * heat);
      this._v.y += 0.45;
      fx.emit('sparks', this._v, { intensity: 0.55 + 0.85 * heat, count: Math.round(6 + 8 * heat), dir: this._dir, color });
    }
  }

  private checkWrongWay(pv: Vehicle, dt: number): boolean {
    const pts = this.route!.points;
    const from = pts[this.next - 1], to = pts[this.next];
    const dx = to.x - from.x, dz = to.z - from.z;
    const len = Math.hypot(dx, dz) || 1;
    pv.forward(this._fwd);
    let dot = (this._fwd.x * dx + this._fwd.z * dz) / len;
    if (pv.speed < 0) dot = -dot; // reversing: travel heading is opposite the nose
    if (Math.abs(pv.speed) > WRONG_MIN_SPEED && dot < WRONG_DOT) {
      this.wrongGoodT = 0;
      this.wrongT += dt;
      if (this.wrongT >= WRONG_WAY_TIME && !this.wrongActive) {
        this.wrongActive = true;
        this.wrongNextShake = this.game.time + 0.8;
        this.game.shake = Math.max(this.game.shake, 0.012);
      }
    } else {
      // Brief correct-heading wobbles (<0.3 s) keep the timer/warning alive;
      // only a sustained correction clears them.
      this.wrongGoodT += dt;
      if (this.wrongGoodT >= WRONG_WOBBLE_GRACE) {
        this.wrongT = 0;
        this.wrongActive = false;
      }
    }
    if (this.wrongActive && this.game.time >= this.wrongNextShake) {
      this.wrongNextShake = this.game.time + 0.8;
      this.game.shake = Math.max(this.game.shake, 0.008);
    }
    return this.wrongActive;
  }

  private position(): number {
    // Rank by checkpoint progress, then closeness to the next checkpoint.
    const pv = this.game.player.vehicle!;
    let ahead = 0;
    for (const r of this.rivals) {
      if (r.done) { ahead++; continue; }
      if (r.v.destroyed || !this.game.vehicles.includes(r.v)) continue;
      const pCp = this.route!.points[this.next];
      const rCp = this.route!.points[r.next];
      const pd = Math.hypot(pCp.x - pv.position.x, pCp.z - pv.position.z);
      const rd = Math.hypot(rCp.x - r.v.position.x, rCp.z - r.v.position.z);
      if (r.next > this.next || (r.next === this.next && rd < pd)) ahead++;
    }
    return ahead + 1;
  }

  update(dt: number) {
    const g = this.game;
    if (this.phase === 'idle') {
      const idx = this.nearGate();
      if (g.input.pressed('KeyX') && idx >= 0) this.start(idx);
      const statsOpen = g.input.down('KeyP');
      // L639: a fresh KeyP press re-arms the gold highlight for a full 2 s,
      // even while it is still running — not only on the first panel open.
      if (g.input.pressed('KeyP') || (statsOpen && !this.prevStatsOpen)) {
        const fastest = this.fastestRouteIdx();
        if (fastest >= 0) { this.highlightIdx = fastest; this.highlightUntil = g.time + 2; }
      }
      this.prevStatsOpen = statsOpen;
      const highlighted = this.highlightIdx >= 0 && g.time < this.highlightUntil;
      const pulse = 0.55 + Math.sin(g.time * 5) * 0.25;
      this.gateMats.forEach((m, i) => {
        if (highlighted && i === this.highlightIdx) { m.color.setHex(0xffd700); m.opacity = 0.38; }
        else { m.color.setHex(this.gateColors[i]); m.opacity = 0.12 + pulse * 0.1; }
      });
      this.gateRingMats.forEach((m, i) => {
        if (highlighted && i === this.highlightIdx) { m.color.setHex(0xffd700); m.opacity = 1; }
        else { m.color.setHex(this.gateColors[i]); m.opacity = 0.7 + pulse * 0.3; }
      });
      this.root.classList.toggle('on', idx >= 0);
      this.root.classList.remove('rematch-urgent');
      if (idx < 0) this.wasRematch = false;
      this.root.classList.toggle('rematch-expired', idx >= 0 && g.time < this.rematchFlashUntil);
      if (idx >= 0) {
        const rematch = this.lastFinish?.idx === idx && g.time - this.lastFinish.at < REMATCH_WINDOW;
        if (!rematch && this.wasRematch) this.rematchFlashUntil = g.time + 1.2;
        this.wasRematch = rematch;
        const rematchSecs = rematch ? Math.max(0, Math.ceil(REMATCH_WINDOW - (g.time - this.lastFinish!.at))) : 0;
        if (this.lastFinish && !rematch) {
          if (this.rematchStreakIdx === this.lastFinish.idx) { this.rematchStreak = 0; this.rematchStreakIdx = -1; }
          if (this.chainResetIdx === this.lastFinish.idx) this.chainResetIdx = -1;
          this.lastFinish = null;
        }
        const best = this.bests[ROUTES[idx].name];
        const nearBest = this.nearStreakBests[ROUTES[idx].name];
        this.titleEl.textContent = ROUTES[idx].name;
        if (rematch && rematchSecs <= 5) this.root.classList.add('rematch-urgent');
        const streakHint = rematch && this.rematchStreak === 1 && this.rematchStreakIdx === idx ? ' · STREAK 1/2 — WIN AGAIN +25%' : '';
        const prompt = `${rematch ? `X — REMATCH · ${rematchSecs}s` : 'X — START RACE'} · 3 rivals · cash prize${best !== undefined ? ` · BEST ${best.toFixed(1)}s` : ''}${nearBest ? ` · NEAR STREAK x${nearBest}` : ''}${streakHint}`;
        if (rematch && this.chainResetIdx === idx) this.bodyEl.innerHTML = `${prompt} <span class="chainreset">· CHAIN RESET — 2 WINS NEEDED</span>`;
        else this.bodyEl.textContent = prompt;
        const gp = ROUTES[idx].points[0];
        (this.game as any).interact?.offer({ id: `street-race-${idx}`, x: gp.x, y: 1, z: gp.z, r: 14, priority: 4, vehicleOk: true, label: `Start ${ROUTES[idx].name} - 3 rivals, clean overtakes pay`, act: () => this.start(idx) });
      }
      return;
    }
    if (g.input.pressed('KeyX')) { this.abort(true); return; }
    const pv = g.player.vehicle;
    if (!pv || pv.destroyed || g.dead) { this.abort(false); return; }

    if (this.phase === 'countdown') {
      this.countT -= dt;
      const n = Math.ceil(this.countT);
      if (n !== this.lastCount && n >= 0) { this.lastCount = n; if (n > 0) g.shake = Math.max(g.shake, 0.008); }
      this.root.classList.add('on');
      this.titleEl.textContent = this.route!.name;
      this.bodyEl.innerHTML = this.countT > 0 ? `<span class="big">${n}</span>` : `<span class="big">GO!</span>`;
      if (this.countT <= -0.5) this.launch();
      return;
    }

    this.raceTime += dt;
    if (this.raceTime > TIME_LIMIT) { this.fail('out of time'); return; }
    this.updateRivals(dt);
    this.checkSpinExtension(pv);
    this.checkNearMisses(pv);
    this.checkDraft(pv, dt);
    this.emitDraftFx(pv);
    const cp = this.route!.points[this.next];
    if (Math.hypot(cp.x - pv.position.x, cp.z - pv.position.z) < CP_R) {
      if (this.next >= this.route!.points.length - 1) { this.finish(); return; }
      const draftReArmed = this.draftUsedNext === this.next; // L658: surge was spent on the leg just cleared
      this.next++;
      this.draftT = 0;
      if (draftReArmed) {
        this.draftUsedNext = -1;
        g.bus.emit('ping', { kind: 'draft-rearm', threshold: 0, distance: 0, position: new THREE.Vector3(pv.position.x, pv.position.y + 1, pv.position.z) });
      }
      this.wrongT = 0; this.wrongActive = false; this.wrongNextShake = -1; this.wrongGoodT = 0;
      const nextCp = this.route!.points[this.next];
      this.cpBeam.position.set(nextCp.x, 0, nextCp.z);
      g.bus.emit('mission', { kind: 'checkpoint', id: 'street-race', text: `Checkpoint ${this.next}/${this.route!.points.length - 1}` });
      (g as any).fx?.emit?.('exhaust', this._v.set(cp.x, 1, cp.z), { intensity: 0.6 });
    }
    const wrongWay = this.checkWrongWay(pv, dt);
    this.lastPvSpeed = Math.abs(pv.speed); // pre-crash baseline for the next impact
    const pulse = 0.55 + Math.sin(g.time * 5) * 0.25;
    this.cpMat.opacity = 0.14 + pulse * 0.12;
    this.cpRingMat.opacity = 0.7 + pulse * 0.3;
    const d = Math.hypot(cp.x - pv.position.x, cp.z - pv.position.z);
    if (d < 300) g.frameBlips.push({ x: cp.x, z: cp.z, color: '#ffe95a' });
    // One blip per live rival so a rubber-banded rival closing in reads on the
    // minimap before it reaches you: orange/white blink when gaining, red when
    // already ahead, route colour otherwise. Done/wrecked/removed rivals are skipped.
    const blink = Math.floor(g.time * 4) % 2 === 0;
    for (const r of this.rivals) {
      if (r.done || r.v.destroyed || !g.vehicles.includes(r.v)) continue;
      const dist = Math.hypot(pv.position.x - r.v.position.x, pv.position.z - r.v.position.z);
      if (dist >= 300) continue;
      const color = r.closing ? (blink ? '#ffffff' : '#ff6a1f') : r.gap < 0 ? '#ff4040' : `#${this.route!.color.toString(16).padStart(6, '0')}`;
      // Closing rivals grow as they approach (11 at the 300 m edge, capped at 16
      // up close) so a gaining rival reads bigger before it reaches you; other
      // rivals keep the HUD default radius of 8. The size also pulses ±2 on the
      // same 4 Hz blink as the colour, so the growth visibly breathes. Rivals
      // already ahead (gap < 0, not closing) get a modest fixed 10 so the red
      // ahead state reads apart from route-colour rivals at the default 8.
      const size = r.closing ? Math.max(9, Math.min(18, 11 + (300 - dist) / 30 + (blink ? 2 : -2))) : r.gap < 0 ? 10 : undefined;
      g.frameBlips.push({ x: r.v.position.x, z: r.v.position.z, color, size });
    }
    const pos = this.position();
    const suffix = pos === 1 ? 'st' : pos === 2 ? 'nd' : pos === 3 ? 'rd' : 'th';
    const heldSecs = this.rubberPauseUntil > g.time ? Math.ceil(this.rubberPauseUntil - g.time) : 0;
    // Near-miss streak window (L116): drop silently once 10 s pass with no
    // near-miss — the next one restarts at x1, no penalty toast.
    if (this.nearStreak > 0 && g.time - this.lastNearMiss > NEAR_MISS_WINDOW) { this.nearStreak = 0; this.lastNearMiss = -Infinity; }
    const streakSecs = this.nearStreak > 0 ? Math.max(0, Math.ceil(NEAR_MISS_WINDOW - (g.time - this.lastNearMiss))) : 0;
    // L652: in the last 3 s, alternate gold/red once per second so expiry reads
    // at a glance; the streak still drops silently once the window lapses.
    const streakLow = streakSecs > 0 && streakSecs <= 3;
    const streakStyle = streakLow ? ` style="color:${Math.floor(g.time) % 2 === 0 ? '#ffd700' : '#ff4040'}"` : '';
    const streakHtml = streakSecs > 0 ? `<br><span class="streakline"${streakStyle}>STREAK x${this.nearStreak} · ${streakSecs}s</span>` : '';
    // Draft build-up: draftT only rises while checkDraft finds a rival in tow
    // (it resets on any break), so >0 means the surge is charging.
    const draftPct = this.draftT > 0 ? Math.min(100, Math.round((this.draftT / DRAFT_TIME) * 100)) : 0;
    const draftHtml = draftPct > 0 ? `<span class="draftwrap">DRAFT<span class="drafttrack"><span class="draftfill" style="width:${draftPct}%"></span></span></span>` : '';
    const draftUsedHtml = this.draftUsedNext === this.next ? `<span class="draftused">DRAFT USED</span>` : '';
    // Building toward WRONG WAY! but not yet flashing: dim pre-warning.
    const turnaroundHtml = !wrongWay && this.wrongT > 0 ? `<br><span class="turnaround">TURN AROUND… ${Math.max(1, Math.ceil(WRONG_WAY_TIME - this.wrongT))}s</span>` : '';
    const reactHtml = this.game.time < this.reactNoteUntil && this.reactNote ? `<br><span class="reactline">${this.reactNote}</span>` : '';
    const overtakeHtml = this.cleanOvertakes > 0 ? `<br><span class="reactline">CLEAN OVERTAKES ${this.cleanOvertakes}/${CLEAN_TARGET}${this.gigPaid ? ' - GIG BANKED' : ''}</span>` : '';
    this.root.classList.toggle('near-pop', g.time < this.nearPopUntil);
    this.root.classList.toggle('near-gold', this.nearStreak >= 3 && streakSecs > 0);
    this.root.classList.add('on');
    this.root.classList.toggle('wrongway', wrongWay);
    this.root.classList.toggle('held', heldSecs > 0);
    this.titleEl.textContent = this.route!.name;
    // Nearest live rival by tracked progress gap: gap>0 means the player is
    // ahead of that rival (rival behind), gap<0 means the rival leads.
    let nearestGap: number | null = null;
    let nearestTrend = 0;
    for (const r of this.rivals) {
      if (r.done || !r.hasGap || r.v.destroyed || !g.vehicles.includes(r.v)) continue;
      if (nearestGap === null || Math.abs(r.gap) < Math.abs(nearestGap)) { nearestGap = r.gap; nearestTrend = r.trend; }
    }
    // L647: ▲ when the gap is shrinking (rival closing), ▼ when it is growing, no arrow when stable.
    const gapArrow = nearestGap === null ? '' : nearestTrend === 1 ? '▲ ' : nearestTrend === -1 ? '▼ ' : '';
    const gapInner = nearestGap === null ? '' : nearestGap >= 0
      ? ` · ${gapArrow}RIVAL ${Math.round(nearestGap)} m BACK`
      : ` · ${gapArrow}RIVAL ${Math.round(-nearestGap)} m AHEAD`;
    // L648: green when leading by >15 m, red when trailing by >15 m, neutral inside.
    const gapColor = nearestGap === null ? '' : nearestGap > 15 ? '#3dff7a' : nearestGap < -15 ? '#ff4040' : '';
    const gapHtml = gapInner ? (gapColor ? `<span style="color:${gapColor}">${gapInner}</span>` : gapInner) : '';
    const statusBase = `${pos}${suffix} / 4 · checkpoint ${this.next}/${this.route!.points.length - 1} · ${Math.round(d)} m · ${this.raceTime.toFixed(1)}s`;
    const status = `${statusBase}${gapHtml} · X to abort`;
    // L650: a spin-extended grace (5 s total from the crash) labels itself as
    // a spin reward, counting down the remaining grace like the plain hold.
    const heldLine = heldSecs > 0 ? `<span class="heldline">RIVALS HELD · ${this.spinExtended ? `SPIN ${heldSecs}s` : `${heldSecs}s`}</span>` : '';
    if (wrongWay) {
      const flash = Math.floor(g.time * 4) % 2 === 0;
      this.bodyEl.innerHTML = `<span class="wrong" style="opacity:${flash ? 1 : 0.25}">WRONG WAY!</span><br>${status}${heldLine ? `<br>${heldLine}` : ''}${streakHtml}${draftHtml ? `<br>${draftHtml}` : ''}${draftUsedHtml ? `<br>${draftUsedHtml}` : ''}${reactHtml}${overtakeHtml}`;
    } else if (heldSecs > 0) {
      this.bodyEl.innerHTML = `${heldLine}<br>${status}${turnaroundHtml}${streakHtml}${draftHtml ? `<br>${draftHtml}` : ''}${draftUsedHtml ? `<br>${draftUsedHtml}` : ''}${reactHtml}${overtakeHtml}`;
    } else if (streakHtml || draftHtml || draftUsedHtml || turnaroundHtml || reactHtml || overtakeHtml) {
      this.bodyEl.innerHTML = `${status}${turnaroundHtml}${streakHtml}${draftHtml ? `<br>${draftHtml}` : ''}${draftUsedHtml ? `<br>${draftUsedHtml}` : ''}${reactHtml}${overtakeHtml}`;
    } else if (gapHtml) {
      this.bodyEl.innerHTML = status;
    } else {
      this.bodyEl.textContent = `${statusBase} · X to abort`;
    }
  }
}

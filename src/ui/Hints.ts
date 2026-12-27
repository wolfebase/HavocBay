import type { Game, System } from '../core/Game';
import { City } from '../world/City';

/** Context tutorial tips: a small bottom-centre card, each tip shown once ever
 *  (localStorage `havocbay-hints-seen`). Unseen triggers queue FIFO and each
 *  card stays up 6 s, with a shrinking progress bar. Exposes
 *  `(game as any).hints.show(id, title, body)` for other systems. */
const KEY = 'havocbay-hints-seen';
const ATTEMPTS_KEY = 'havocbay-hints-job-attempts';
const SHOW_S = 6;

// Mission ids emitted by SideJobs/OddJobs -> the built-in hint id for that job.
// A fail on the very first start of a job re-queues the tip as `<id>-again`.
const JOB_HINT_BY_MISSION_ID: Record<string, string> = {
  'sidejob-vigilante': 'vigilante',
  'sidejob-paramedic': 'paramedic',
  'sidejob-firefighter': 'firefighter',
  'oddjob-delivery': 'deliveryJob',
  'oddjob-truck': 'freightJob',
  'oddjob-garbage': 'garbageJob',
};
const AGAIN_BODIES: Record<string, string> = {
  vigilante: 'Press J again in a police car: stay in the car and wreck the marked fleeing suspects before the timer runs out.',
  paramedic: 'Press J again in an ambulance: stay in it, hit every marked casualty spot, then reach the hospital before time runs out.',
  firefighter: 'Press J again in a firetruck: stay in it, park beside the burning wreck and hold position to fight the fire.',
  deliveryJob: 'Press J again in a delivery van: stay in it and hit each marked DROP in order before the timer ends.',
  freightJob: 'Press J again in a truck: stay in it and haul to each marked DROP — keep the cargo meter green.',
  garbageJob: 'Press J again in a garbage truck: stay in it, sweep every green kerb BIN first, then hit the dump drops.',
};

interface Hint { id: string; title: string; body: string; }

const HINTS: Record<string, Omit<Hint, 'id'>> = {
  nearCar: { title: 'A CAR, RIGHT THERE', body: 'Press F to steal it. WASD to drive.' },
  driving: { title: 'YOU\'RE DRIVING', body: 'SPACE handbrake · SHIFT nitro · Q/E radio' },
  wanted: { title: 'THE COPS WANT YOU', body: 'Outrun them, lose sight of them, or lose the heat in a shop.' },
  weapon: { title: 'GUNS DRAW ATTENTION', body: '1–6 pick weapons · R reload · shooting raises your wanted level.' },
  night: { title: 'NIGHT FALLS', body: 'Neon, headlights and longer shadows. Taxi fares pay a night surge.' },
  airborne: { title: 'AIRBORNE!', body: 'Land it and Stunts pays out — flips and big air score big.' },
  pickup: { title: 'PICKUP', body: 'Glowing rings on sidewalks give cash, health, armor, ammo and repairs. Drive over them.' },
  taxi: { title: 'TAXI WORK', body: 'Press G to take a fare: pick up the passenger, then drop them off fast for a speed bonus and a tip.' },
  raceGate: { title: 'STREET RACE', body: 'A glowing gate! Press X to race 3 rivals around the loop — checkpoints, cash prizes, best times.' },
  shop: { title: 'SPRAY & REPAIR', body: 'Roll in under 10 km/h: full repair, fresh paint and your wanted heat wiped — if no cop is watching. X previews paint.' },
  vigilante: { title: 'VIGILANTE SHIFT', body: 'In a police car press J: wreck the marked fleeing suspects before the timer runs out. Leveled and timed — leaving the car fails the shift.' },
  paramedic: { title: 'PARAMEDIC SHIFT', body: 'In an ambulance press J: hit every marked casualty spot, then reach the hospital. Leveled and timed — leaving the ambulance fails the shift.' },
  firefighter: { title: 'FIRE CREW SHIFT', body: 'In a firetruck press J: park beside the burning wreck and hold position to fight the fire. Leveled and timed — leaving the truck fails the shift.' },
  deliveryJob: { title: 'DELIVERY RUN', body: 'In a delivery van press J: hit each marked DROP in order before the timer ends. Slow down to unload — rough driving damages cargo and costs pay.' },
  freightJob: { title: 'FREIGHT HAUL', body: 'In a truck press J: haul big loads to each marked DROP, heavy and slow. Keep the cargo meter green — impacts damage the load and cut your payout.' },
  garbageJob: { title: 'GARBAGE ROUTE', body: 'In a garbage truck press J: sweep every green kerb BIN first (more bins at higher levels), then hit the dump drops. Fast sweeps add time; leaving the truck fails the route.' },
};

// Start points of StreetRace.ROUTES (first point of each loop) and the 4 Shops
// pads, mirrored here so first-approach tips fire before the systems' own
// prompts take over. Keep in sync with those files.
const GATE_POINTS: [number, number][] = [[-City.PITCH, -City.PITCH], [-2 * City.PITCH, -2 * City.PITCH], [-4 * City.PITCH, -4 * City.PITCH]];
const SHOP_SPOTS: [number, number][] = [
  [City.PITCH + 6.4, City.PITCH / 2],
  [2 * City.PITCH + 6.4, 1.5 * City.PITCH],
  [-5 * City.PITCH + 6.4, -City.PITCH / 2],
  [-City.PITCH + 6.4, 4.5 * City.PITCH],
];
const GATE_R = 14;
const SHOP_R = 12;

export class Hints implements System {
  private card: HTMLDivElement;
  private titleEl: HTMLDivElement;
  private bodyEl: HTMLDivElement;
  private barEl: HTMLDivElement;
  private countEl: HTMLDivElement;
  private queue: Hint[] = [];
  private current: Hint | null = null;
  private remaining = 0;
  private replayTotal = 0;
  private replayShown = 0;
  private replayRemaining = 0;
  private replaying = false;
  private seen = new Set<string>();
  private pollTimer = 0;
  private airTime = 0;
  private wasNight = false;
  private attempts = new Map<string, number>();

  /** player HUD: true during a mission, a chase or the first goal. A tip that comes up then is not used up: it comes back another time. */
  hold: (() => boolean) | null = null;

  constructor(private game: Game) {
    this.loadSeen();
    this.loadAttempts();
    this.card = document.createElement('div');
    this.card.id = 'hint-card';
    this.card.innerHTML = '<div id="hint-count"></div><div id="hint-title"></div><div id="hint-body"></div><div id="hint-bar-wrap"><div id="hint-bar"></div></div>';
    (document.getElementById('ui') ?? document.body).appendChild(this.card);
    const style = document.createElement('style');
    style.textContent = `
      #hint-card { position:absolute; left:50%; bottom:182px; transform:translateX(-50%); width:min(560px,86vw);
        box-sizing:border-box; padding:10px 16px 12px; border-radius:10px; pointer-events:none; opacity:0;
        background:rgba(6,10,16,.88); border:1px solid rgba(255,212,90,.55); box-shadow:0 8px 28px rgba(0,0,0,.55);
        text-align:center; transition:opacity .3s; }
      #hint-card.on { opacity:1; }
      #hint-count { position:absolute; top:6px; right:10px; font-family:Rajdhani,sans-serif; font-size:12px; letter-spacing:1px; color:rgba(255,226,122,.75); transition:color .3s, text-shadow .3s; }
      #hint-title { font-family:'Bebas Neue',sans-serif; font-size:22px; letter-spacing:3px; color:#ffe27a; line-height:1; }
      #hint-body { font-family:Rajdhani,sans-serif; font-size:16px; line-height:1.35; color:#dff6ff; margin-top:4px; }
      #hint-bar-wrap { height:4px; margin-top:9px; background:rgba(255,255,255,.14); border-radius:2px; overflow:hidden; }
      #hint-bar { height:100%; width:100%; background:#ffd25a; }`;
    document.head.appendChild(style);
    this.titleEl = this.card.querySelector('#hint-title')!;
    this.bodyEl = this.card.querySelector('#hint-body')!;
    this.barEl = this.card.querySelector('#hint-bar')!;
    this.countEl = this.card.querySelector('#hint-count')!;
    this.hideCount();

    (game as any).hints = this;
    game.bus.on('playerEnterVehicle', () => this.show('driving'));
    game.bus.on('wantedChanged', (e) => { if (e.level >= 1) this.show('wanted'); });
    game.bus.on('shot', (e) => { if (e.byPlayer) this.show('weapon'); });
    game.bus.on('pickup', () => this.show('pickup'));
    game.bus.on('mission', (e) => {
      const hintId = JOB_HINT_BY_MISSION_ID[e.id];
      if (!hintId) return;
      if (e.kind === 'start') {
        this.attempts.set(hintId, (this.attempts.get(hintId) ?? 0) + 1);
        this.saveAttempts();
      } else if (e.kind === 'fail' && this.attempts.get(hintId) === 1) {
        // Very first attempt failed: re-teach once under a distinct id.
        const againId = `${hintId}-again`;
        if (!this.seen.has(againId)) this.show(againId, `${HINTS[hintId].title} — TRY AGAIN`, AGAIN_BODIES[hintId]);
      }
    });
  }

  /** Queue a tip by id (built-in) or push a one-off custom tip. No-ops if seen. */
  show(id: string, title?: string, body?: string): boolean {
    if (!this.replaying && this.hold?.()) return false;
    if (title !== undefined || body !== undefined) {
      if (!id || this.seen.has(id)) return false;
      this.markSeen(id);
      this.enqueue({ id, title: title ?? id.toUpperCase(), body: body ?? '' });
      return true;
    }
    const hint = HINTS[id];
    if (!hint || this.seen.has(id)) return false;
    this.markSeen(id);
    this.enqueue({ id, ...hint });
    return true;
  }

  /** Forget every seen tip (localStorage + in-memory) so the queue replays,
   *  and immediately re-queue the tip matching the player's current state. */
  reset() {
    this.seen.clear();
    this.queue.length = 0;
    this.current = null;
    this.remaining = 0;
    this.replayTotal = 0;
    this.replayShown = 0;
    this.replayRemaining = 0;
    this.replaying = false;
    this.airTime = 0;
    this.wasNight = false;
    this.barEl.style.width = '100%';
    this.hideCount();
    this.card.classList.remove('on');
    try { localStorage.removeItem(KEY); } catch { /* storage unavailable */ }
    this.clearAttempts();
    if (this.game.player.vehicle) this.show('driving');
    else if (this.game.nearestVehicle(4.2)) this.show('nearCar');
  }

  /** Abandon an in-progress `hintreset all` replay: drop the current and
   *  every queued tip without wiping seen state, so unshown tips still
   *  trigger naturally later. Returns false when no replay is active. */
  stopReplay(): boolean {
    if (!this.replaying) return false;
    this.queue.length = 0;
    this.current = null;
    this.remaining = 0;
    this.replayTotal = 0;
    this.replayShown = 0;
    this.replayRemaining = 0;
    this.replaying = false;
    this.barEl.style.width = '100%';
    this.hideCount();
    this.card.classList.remove('on');
    return true;
  }

  /** Clear seen state and queue every built-in tip in definition order,
   *  so the full tutorial plays back in sequence (6 s each). */
  replayAll() {
    this.seen.clear();
    this.queue.length = 0;
    this.current = null;
    this.remaining = 0;
    this.replayTotal = Object.keys(HINTS).length;
    this.replayShown = 0;
    this.replayRemaining = this.replayTotal;
    this.replaying = true;
    this.airTime = 0;
    this.wasNight = false;
    this.barEl.style.width = '100%';
    this.hideCount();
    this.card.classList.remove('on');
    try { localStorage.removeItem(KEY); } catch { /* storage unavailable */ }
    this.clearAttempts();
    for (const id of Object.keys(HINTS)) this.show(id);
  }

  private enqueue(hint: Hint) {
    if (this.queue.some((h) => h.id === hint.id)) return;
    this.queue.push(hint);
    this.next();
  }

  private next() {
    if (this.current) return;
    const hint = this.queue.shift();
    if (!hint) { this.card.classList.remove('on'); this.hideCount(); this.replaying = false; return; }
    this.current = hint;
    this.remaining = SHOW_S;
    this.titleEl.textContent = hint.title;
    this.bodyEl.textContent = hint.body;
    this.barEl.style.width = '100%';
    this.card.classList.add('on');
    if (this.replayRemaining > 0 && HINTS[hint.id]) {
      // Replay hints are enqueued first (FIFO), so the first replayTotal
      // built-ins shown after replayAll() are exactly the replay queue:
      // show position n/total, not the L257 remaining count.
      this.replayRemaining--;
      this.replayShown++;
      this.setCount(`${this.replayShown}/${this.replayTotal}`, this.replayShown === this.replayTotal);
    } else if (HINTS[hint.id]) {
      const left = this.remainingBuiltIn();
      this.setCount(`${left}/${Object.keys(HINTS).length}`, left === 1);
    } else {
      // One-off custom tips (incl. `-again` re-teaches): keep tutorial
      // progress visible as a dimmed remaining count instead of hiding it.
      const left = this.remainingBuiltIn();
      if (left > 0) this.setCount(`· ${left} LEFT`, false, true);
      else this.hideCount();
    }
  }

  /** Built-in tips still to display, counting the current and queued ones
   *  (show() marks them seen at enqueue time, so `seen` alone undercounts). */
  private remainingBuiltIn() {
    let n = Object.keys(HINTS).filter((id) => !this.seen.has(id)).length;
    if (this.current && HINTS[this.current.id]) n++;
    n += this.queue.filter((h) => HINTS[h.id]).length;
    return n;
  }

  /** Show the corner count; the last built-in/replay tip goes green for
   *  its display only, then hideCount() restores the gold default.
   *  `dim` renders the custom-tip `· N LEFT` count at reduced opacity. */
  private setCount(text: string, last: boolean, dim = false) {
    this.countEl.textContent = text;
    this.countEl.style.display = '';
    this.countEl.style.color = last ? '#7dff9a' : dim ? 'rgba(255,226,122,.45)' : '';
    this.countEl.style.textShadow = last ? '0 0 8px rgba(125,255,154,.8)' : '';
  }

  private hideCount() {
    this.countEl.style.display = 'none';
    this.countEl.style.color = '';
    this.countEl.style.textShadow = '';
  }

  private markSeen(id: string) {
    this.seen.add(id);
    try { localStorage.setItem(KEY, JSON.stringify([...this.seen])); } catch { /* storage unavailable */ }
  }

  private loadSeen() {
    try {
      const raw = localStorage.getItem(KEY);
      if (raw) for (const id of JSON.parse(raw) as string[]) if (typeof id === 'string') this.seen.add(id);
    } catch { /* corrupted / unavailable storage: tips show again this session */ }
  }

  private loadAttempts() {
    try {
      const raw = localStorage.getItem(ATTEMPTS_KEY);
      if (!raw) return;
      for (const [id, n] of Object.entries(JSON.parse(raw) as Record<string, unknown>)) {
        if (typeof n === 'number' && Number.isFinite(n) && n > 0) this.attempts.set(id, Math.floor(n));
      }
    } catch { /* corrupted / unavailable storage: first-attempt tracking restarts */ }
  }

  private saveAttempts() {
    try { localStorage.setItem(ATTEMPTS_KEY, JSON.stringify(Object.fromEntries(this.attempts))); } catch { /* storage unavailable */ }
  }

  private clearAttempts() {
    this.attempts.clear();
    try { localStorage.removeItem(ATTEMPTS_KEY); } catch { /* storage unavailable */ }
  }

  update(dt: number) {
    if (this.current) {
      this.remaining -= dt;
      this.barEl.style.width = `${Math.max(0, (this.remaining / SHOW_S) * 100).toFixed(1)}%`;
      const id = this.current.id, inCar = !!this.game.player.vehicle;
      if (this.remaining <= 0 || (!this.replaying && (inCar ? id === 'nearCar' : id === 'driving'))) { this.current = null; this.next(); } // also when it no longer fits
    }
    if (!this.game.started || this.game.dead) return;

    // Poll cheap triggers on a slow timer so nearestVehicle isn't scanned per frame.
    this.pollTimer -= dt;
    if (this.pollTimer <= 0) {
      this.pollTimer = 0.25;
      if (!this.game.player.vehicle && !this.seen.has('nearCar') && this.game.nearestVehicle(4.2)) this.show('nearCar');
      // First-approach mission/shop tips. Skip while the autopilot demo
      // drives, so the one-time tips are still fresh for the player.
      const pv = this.game.player.vehicle;
      if (pv && !pv.destroyed && !this.game.autopilot.active) {
        if (pv.kind === 'taxi' && !this.seen.has('taxi')) this.show('taxi');
        const sideJobId = pv.kind === 'police' ? 'vigilante' : pv.kind === 'ambulance' ? 'paramedic' : pv.kind === 'firetruck' ? 'firefighter' : null;
        if (sideJobId && !this.seen.has(sideJobId)) this.show(sideJobId);
        const oddJobId = pv.kind === 'delivery' || pv.kind === 'delivery-flat' || pv.kind === 'van' ? 'deliveryJob' : pv.kind === 'truck' || pv.kind === 'truck-flat' ? 'freightJob' : pv.kind === 'garbage-truck' ? 'garbageJob' : null;
        if (oddJobId && !this.seen.has(oddJobId)) this.show(oddJobId);
        if (!this.seen.has('raceGate') && GATE_POINTS.some(([x, z]) => Math.hypot(pv.position.x - x, pv.position.z - z) < GATE_R)) this.show('raceGate');
        if (!this.seen.has('shop') && SHOP_SPOTS.some(([x, z]) => Math.hypot(pv.position.x - x, pv.position.z - z) < SHOP_R)) this.show('shop');
      }
    }

    // Night: fire once when the sun drops (edge, not every frame while dark).
    const night = this.game.gfx.night > 0.75;
    if (night && !this.wasNight) this.show('night');
    this.wasNight = night;

    // Airborne: 0.35 s off the ground on the player's vehicle.
    const pv = this.game.player.vehicle;
    if (pv && !pv.destroyed && pv.grounded === 0 && Math.abs(pv.speed) > 4) {
      this.airTime += dt;
      if (this.airTime > 0.35) { this.airTime = 0; this.show('airborne'); }
    } else {
      this.airTime = 0;
    }
  }
}

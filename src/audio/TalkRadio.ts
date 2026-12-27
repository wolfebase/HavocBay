import type { Game, System } from '../core/Game';

/**
 * BAYTALK 1290 (S438) — the radio is talking about you.
 * Radio exposes no station hook (Q/E just cycles 9 music stations + off), so
 * this runs as an overlay: whenever any station is playing, a news break
 * fires every 90-150 s. Bulletins are templates filled with live game data
 * collected from the bus (pursuits, wrecks, missions, big hauls, weather,
 * online headcount). Text-only, shown 8 s in the DJ-line style, with a
 * band-passed news sting synthesised from the audio engine.
 */

const CSS = `
#baytalk{margin:0 auto;text-align:center;pointer-events:none;opacity:0;transition:opacity .4s;color:#fff;
 text-shadow:0 2px 6px rgba(0,0,0,.9),0 0 2px rgba(0,0,0,.9);z-index:5;max-width:680px}
#baytalk.on{opacity:1;transition:opacity .15s}
#baytalk .bt-h{font-family:'Bebas Neue','Rajdhani',sans-serif;font-size:26px;letter-spacing:4px;color:#7df0ff;line-height:1}
#baytalk .bt-b{font-family:'Rajdhani',sans-serif;font-weight:600;font-style:italic;font-size:17px;letter-spacing:.5px;
 color:#ffe2a8;margin-top:4px;line-height:1.35}
`;

interface Pursuit { stars: number; district: string; clock: string; }
interface Haul { amount: string; reason: string; }

/** Templates with {district} {stars} {clock} {weather} {destroyed} {peds} {kills} {mission} {amount} {players} {hour} */
const PURSUIT: string[] = [
  'A {stars} pursuit tore through {district} at {clock} — police say the suspect "drove like rent was due".',
  'Witnesses in {district} saw a {stars} chase at {clock}. One bystander called it "the most committed U-turn ever".',
  'At {clock}, {district} got a {stars} escort it did not ask for. The suspect is described as "unbothered".',
  'Traffic on the {district} avenues is still recovering from the {stars} pursuit at {clock}. Officers declined to comment on the drift angles.',
  'BAYTALK confirms a {stars} pursuit through {district} at {clock}. The suspect reportedly waved at every camera.',
  'Police in {district} chased a {stars} suspect at {clock} and lost them to a very ordinary-looking parked car. Nobody is saying more.',
  'A {stars} pursuit lit up {district} at {clock}. Local gulls were seen taking notes.',
  'Highway cameras caught a {stars} chase in {district} at {clock}. The lead car had its hazards on. Allegedly.',
  'The {district} {stars} pursuit at {clock} ended with the suspect buying groceries. In broad daylight. On camera.',
  'Dispatch calls it "the {district} express": a {stars} pursuit at {clock} that outran two coffee runs and a pigeon.',
  'At {clock} the {stars} suspect through {district} reportedly apologised to a traffic light before passing it.',
  'Officers following the {stars} suspect in {district} at {clock} have requested a longer lunch break and a bigger coffee.',
];
const WEATHER: string[] = [
  'Weather desk: {weather} over Havoc Bay. {hour} says bring a jacket, a towel, and low expectations.',
  'The sky over Havoc Bay is {weather} today. Forecasters call it "the usual, with commitment".',
  'BAYTALK weather: {weather} and holding. Drivers are advised to test their brakes before the next red light.',
  'It is {weather} across the bay. The seagulls have filed a formal complaint and are still out.',
  'Current conditions: {weather}. The harbour master calls it "moody, but employable".',
  'Weather update: {weather}. If your windshield wipers are decorative, today is their day off.',
];
const WRECK: string[] = [
  'The wreck desk reports {destroyed} vehicles written off in the bay so far. The scrapyard sends its regards.',
  '{destroyed} cars have met their maker today. Insurance adjusters are reportedly "stretching".',
  'Counting the damage: {destroyed} destroyed vehicles and not one of them was insured properly, we assume.',
  'Auto salvage is having a season. {destroyed} wrecks logged, and the paint colours were "bold".',
];
const PED: string[] = [
  'The city desk notes {peds} pedestrians have been clipped by traffic so far. Crossing guards everywhere are breathing through their mouths.',
  'Foot traffic update: {peds} peds down, {kills} of them not getting up. Walkers, mind the paint jobs.',
  'BAYTALK traffic safety tip: {peds} pedestrians have tested the new cars today. Results are pending.',
];
const MISSION: string[] = [
  'Mission control confirms a clean pass on {mission}. The city exhales. Briefly.',
  'BAYTALK salutes a job well done: {mission} just went through clean. The desk is taking bets on the encore.',
  'Breaking: {mission} passed. Traffic in the area is already pretending it did not see anything.',
  'A source inside mission control says {mission} was "handled like a library book". The desk is unconvinced.',
];
const HAUL: string[] = [
  'Money moves: a {amount} haul just changed hands ({reason}). The bank says "no comment". The till says otherwise.',
  'BAYTALK finance desk: {amount} moved on {reason}. Economists call it "a good day for somebody".',
  'A {amount} payday on {reason} has the whole harbour talking. The harbour is mostly gulls.',
];
const ONLINE: string[] = [
  'Online desk: {players} players are live in Havoc Bay right now. The chat is, as ever, undefeated.',
  '{players} players online and causing trouble. The city is fully staffed and fully unprepared.',
  'Server report: {players} drivers online. Police units are asking for reinforcements and snacks.',
];
const GENERIC: string[] = [
  'City desk: the pigeons of Crown Heights have unionised. Demands include more crumbs and fewer ravens.',
  'Harbour report: a boat came in with more gulls than cargo. Nobody was fined. Nobody was thanked either.',
  'BAYTALK reminds listeners: the pier parade is cancelled until further notice. The kraken float was seen leaving early.',
  'A local man was seen teaching a traffic cone to walk. The cone declined to comment.',
  'The gulls have opened a second account at Bay Mutual. The bank calls it "a diversified portfolio".',
  'Sunset Shore weather-watching: the tide is doing its best impression of a metronome.',
  'BAYTALK traffic tip: if a car is driving backwards, it is not a stunt. It is a decision.',
  'The lighthouse keeper has reported seeing a light. It was a light. The report stands.',
  'Rust Docks crane operators report the cranes are "restless". The union has been notified in rhyme.',
  'A busker on the Neon Strip played the same chord forty times. The crowd calls it "a masterpiece".',
  'The museum reports a visitor tried to take a dinosaur home. The dinosaur was fine with it.',
  'BAYTALK: somebody painted a zebra crossing on the sidewalk. The zebra is unharmed and unbothered.',
  'Ferry desk: the morning sailing was delayed by a seagull standing on the horn. The seagull got the window seat.',
  'A fisherman in the Rust Docks reports catching a boot, a kettle, and one very confused boot.',
  'The skate park has issued a statement: the ramps are "feeling themselves". All twelve skaters agree.',
  'Local cats have taken over three stoops and one entire beach towel. Eviction proceedings are "feline".',
  'The parade floats are reportedly rehearsing. The cola can is "in great shape".',
  'A traffic light in Midline blinked twice at a car. The city engineer has filed it under "weather".',
  'BAYTALK reminds drivers: honking at a parade float will not make it move faster. It is a float.',
  'The pier carousel has been playing the same tune since morning. The horses are union members now.',
  'Breaking: a shopper was seen carrying forty bags of groceries and one small dog. The dog was wearing a hat.',
  'The fog this week is so thick the GPS is apologising in writing.',
  'Rust Docks announces a new export: "sand, but make it fancy". Trade talks continue.',
  'The museum gift shop sold out of replica coins. The museum calls it "a golden age".',
  'A local parrot has learned one sentence. It repeats it at every red light. The sentence is legally classified.',
  'BAYTALK weather desk addendum: the clouds are "wearing their Sunday best", per the harbour camera.',
  'A cyclist was seen riding a bicycle with both hands free. Witnesses describe it as "a miracle, briefly".',
  'The beach lifeguard has rescued the same inflatable ring three times this week. The ring is fine. The ring is smug.',
  'A downtown fountain has been running backwards for a day. Plumbers call it "a bold choice". The pigeons call it "home".',
  'BAYTALK traffic desk: the avenue is clear, the drivers are not. Please keep your hands on the wheel and your stories to yourself.',
  'A harbour cat has been promoted to harbour supervisor. The gulls accept the decision. The seagulls do not.',
  'The city announces a new jogging lane. It is a lane. It is for jogging. There will be no debates.',
  'A local chess table has survived forty years of rain and one entire thunderstorm. The pieces have seen things.',
  'The night market opened early because the lanterns "felt like it". The vendors are not complaining.',
  'A man in Palm Flats has been feeding the pigeons exclusively in interpretive dance. The pigeons are thrilled.',
  'The city has confirmed: the mystery smell near the docks was just fish. Again.',
];

/** 20 ad reads across the fictional billboard brands. */
const ADS: string[] = [
  'FIZZ BAY: taste the tide. Two for one, because one tide is never enough.',
  'VOLT RUSH: zero sleep, all go. Now in a flavour that hums.',
  'KRAKEN KOLA: unleash the deep. Ice cold, tentacle approved.',
  'BAY MUTUAL: we cover the chaos. If it dents, we pay. If it haunts, we pay more.',
  'KOI NOODLE BAR: slurp responsibly. The broth of the day is judging you. Politely.',
  'SUNSET GELATO: twenty-four flavours of summer. Pick one. Regret nothing.',
  'CLUB MAREA: Fridays, Isla Fortuna. Live DJ, dead quiet parking, loud dance floor.',
  'HOTEL FORTUNA: suites from ninety-nine. The island escape that does not require a boat licence.',
  'NEON RECORDS: vinyl, tapes, beats. Buy, sell, trade. No refunds on regret.',
  'TIDEWATER COFFEE: roasted on the pier. Free refill, free seagull supervision.',
  'GULL PHARMACY: open late, walk-ins welcome. The gulls have a discount card.',
  'BAYLINE BAIL BONDS: stuck? We post bail faster than you can say "officer".',
  'TIDEWATER TOWING: we pull you out. Slowly, professionally, and only slightly smugly.',
  'GULL WATCH REPAIR: water-proofed, gull-proofed, deadline-proofed. Since forever.',
  'NEON NAILS: chrome, gloss, and one very confident colour palette.',
  'SNEAKER CAVE: drop alert. If you blink, they are gone. That is the entire sales pitch.',
  'PIXEL PIER: arcade, claw machine, and a high-score board that remembers everything.',
  'BAY BOOKS: a book for every escape. Including the literal ones.',
  'GOLDEN TACOS: three dollars, one napkin, zero apologies.',
  'STARLITE DINER: coffee that refills itself. The jukebox plays only bangers. And one waltz.',
  'PELICAN PANTRY: hot dogs, nachos, and a slushie machine with opinions.',
  'LUCKY GULL LOTTO: one ticket, one gull, one very unlikely jackpot.',
  'HARBOUR KETTLES: the kettle that never boils. Boils eventually. That is the whole review.',
  'MIDLINE MARKET: fresh produce, older gossip. Both are free with purchase.',
  'KRAKEN SHORES TOURS: see the deep. The deep sees you first. Book early, swim later.',
];

export class TalkRadio implements System {
  private game: Game;
  private el: HTMLDivElement; private headEl: HTMLDivElement; private bodyEl: HTMLDivElement;
  private timer = 45 + Math.random() * 30;
  private hideT = 0;
  private bulletins = 0;
  private lastTemplate = '';
  private queued: string | null = null;
  private destroyed = 0; private pedHits = 0; private pedKills = 0;
  private missionsPassed = 0; private lastMission = '';
  private pursuit: Pursuit | null = null;
  private haul: Haul | null = null;

  constructor(game: Game) {
    this.game = game;
    (game as any).talkRadio = this;
    const st = document.createElement('style'); st.textContent = CSS; document.head.appendChild(st);
    this.el = document.createElement('div'); this.el.id = 'baytalk';
    this.headEl = document.createElement('div'); this.headEl.className = 'bt-h';
    this.bodyEl = document.createElement('div'); this.bodyEl.className = 'bt-b';
    this.el.append(this.headEl, this.bodyEl);
    try { game.hud.region('tc').appendChild(this.el); } catch { document.body.appendChild(this.el); }
    game.bus.on('wantedChanged', (e) => {
      if (e.level >= 3) {
        this.pursuit = { stars: e.level, district: this.districtAtPlayer(), clock: this.clock() };
        this.queued = 'pursuit';
        if (this.radioPlaying()) this.timer = Math.min(this.timer, 20);
      }
    });
    game.bus.on('vehicleDestroyed', () => { this.destroyed++; });
    game.bus.on('pedHit', (e) => { this.pedHits++; if (e.killed) this.pedKills++; });
    game.bus.on('mission', (e) => {
      if (e.kind === 'pass') { this.missionsPassed++; this.lastMission = e.id || 'a job'; this.queued = 'mission'; if (this.radioPlaying()) this.timer = Math.min(this.timer, 25); }
    });
    game.bus.on('cash', (e) => {
      if (e.amount > 2000) { this.haul = { amount: this.money(e.amount), reason: e.reason || 'a big score' }; this.queued = 'haul'; }
    });
  }

  debug() {
    return { active: this.radioPlaying(), visible: this.hideT > 0, bulletins: this.bulletins, lastTemplate: this.lastTemplate };
  }

  /** Force a break now (tests / showreel). Returns the text shown. */
  force(): string {
    const text = this.nextBreak();
    this.show(text);
    return text;
  }

  update(dt: number) {
    if (this.hideT > 0) { this.hideT -= dt; if (this.hideT <= 0) this.el.classList.remove('on'); }
    if (!this.radioPlaying()) { if (this.timer < 45) this.timer = 45 + Math.random() * 30; return; }
    this.timer -= dt;
    if (this.timer <= 0) {
      this.timer = 90 + Math.random() * 60;
      this.show(this.nextBreak());
    }
  }

  private radioPlaying(): boolean {
    const r = (this.game as any).audio?.radio;
    return !!(r && r.want && typeof r.stationIndex === 'number' && r.stationIndex > 0);
  }

  private nextBreak(): string {
    // One ad in three, unless a priority story is queued.
    if (!this.queued && this.bulletins > 0 && this.bulletins % 3 === 2) {
      this.lastTemplate = 'ad:' + Math.floor(Math.random() * ADS.length);
      return 'AD — ' + ADS[Number(this.lastTemplate.split(':')[1])];
    }
    let pool: string[] = GENERIC; let kind = 'generic';
    const q = this.queued; this.queued = null;
    if (q === 'pursuit' && this.pursuit) { pool = PURSUIT; kind = 'pursuit'; }
    else if (q === 'mission' && this.lastMission) { pool = MISSION; kind = 'mission'; }
    else if (q === 'haul' && this.haul) { pool = HAUL; kind = 'haul'; }
    else {
      const r = Math.random();
      if (this.pursuit && r < 0.22) { pool = PURSUIT; kind = 'pursuit'; }
      else if (this.destroyed > 0 && r < 0.4) { pool = WRECK; kind = 'wreck'; }
      else if (this.pedHits > 0 && r < 0.55) { pool = PED; kind = 'ped'; }
      else if (this.lastMission && r < 0.68) { pool = MISSION; kind = 'mission'; }
      else if (this.haul && r < 0.78) { pool = HAUL; kind = 'haul'; }
      else if ((this.game as any).net?.online && r < 0.88) { pool = ONLINE; kind = 'online'; }
      else if (r < 0.94) { pool = WEATHER; kind = 'weather'; }
    }
    const idx = Math.floor(Math.random() * pool.length);
    this.lastTemplate = kind + ':' + idx;
    return this.fill(pool[idx]);
  }

  private fill(t: string): string {
    const p = this.pursuit;
    const weather = (this.game as any).weather?.name ?? 'clear';
    const online = (this.game as any).net?.players?.size ?? 0;
    return t
      .replaceAll('{stars}', p ? '★'.repeat(p.stars) : '★')
      .replaceAll('{district}', p?.district ?? this.districtAtPlayer())
      .replaceAll('{clock}', p?.clock ?? this.clock())
      .replaceAll('{weather}', weather)
      .replaceAll('{hour}', this.clock())
      .replaceAll('{destroyed}', String(this.destroyed))
      .replaceAll('{peds}', String(this.pedHits))
      .replaceAll('{kills}', String(this.pedKills))
      .replaceAll('{mission}', this.lastMission || 'a job')
      .replaceAll('{amount}', this.haul?.amount ?? 'a tidy sum')
      .replaceAll('{players}', String(Math.max(1, online)));
  }

  private show(text: string) {
    this.bulletins++;
    this.headEl.textContent = text.startsWith('AD — ') ? 'BAYTALK 1290 · AD READ' : 'BAYTALK 1290 · NEWS BREAK';
    this.bodyEl.textContent = text;
    this.el.classList.add('on');
    this.hideT = 8;
    this.sting();
  }

  /** Band-passed news sting: filtered noise crackle + a two-tone ding. Safe before audio unlock. */
  private sting() {
    try {
      const eng = (this.game as any).audio?.eng;
      if (!eng?.ready || !eng.ctx) return;
      const ctx = eng.ctx, t = ctx.currentTime;
      const dest = eng.bus('sfx');
      const nb = eng.noise();
      if (nb) {
        const s = ctx.createBufferSource(); s.buffer = nb; s.loop = true;
        const bp = ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = 1800; bp.Q.value = 1.2;
        const g = ctx.createGain(); g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(0.22, t + 0.03); g.gain.exponentialRampToValueAtTime(0.0001, t + 0.32);
        s.connect(bp); bp.connect(g); g.connect(dest); s.start(t, Math.random()); s.stop(t + 0.36);
        s.onended = () => { try { g.disconnect(); } catch { /* ignore */ } };
      }
      for (let i = 0; i < 2; i++) {
        const o = ctx.createOscillator(); o.type = 'sine'; o.frequency.value = i === 0 ? 880 : 1174;
        const g = ctx.createGain(); const t0 = t + 0.05 + i * 0.14;
        g.gain.setValueAtTime(0.0001, t0); g.gain.exponentialRampToValueAtTime(0.14, t0 + 0.02); g.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.18);
        o.connect(g); g.connect(dest); o.start(t0); o.stop(t0 + 0.2);
        o.onended = () => { try { g.disconnect(); } catch { /* ignore */ } };
      }
    } catch { /* ignore */ }
  }

  private clock(): string {
    const h = Math.floor(this.game.gfx.timeOfDay % 24);
    const m = Math.floor((this.game.gfx.timeOfDay % 1) * 60);
    return String(h).padStart(2, '0') + ':' + String(m).padStart(2, '0');
  }

  private districtAtPlayer(): string {
    try { const p = this.game.player.position; return this.game.city.districtAt(p.x, p.z).name; } catch { return 'Crown Heights'; }
  }

  private money(n: number): string {
    return n.toLocaleString('en-US') + ' dollars';
  }
}

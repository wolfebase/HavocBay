import * as THREE from 'three';
import type { Game, System } from '../core/Game';
import { Actors, type Gunman } from '../missions/Actors';
import { TargetRegistry } from '../missions/Targets';
import { offerCompat } from './InteractCompat';
import { PAY } from './Bank';
import { mats } from '../render/Mats';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import type { Vehicle } from '../entities/Vehicle';

const KEY = 'havocbay-gangs-v1';
const GOAL = 10;
const WAVE_TIME = 180;
const INCOME_PER = 60; // per owned district, per in-game day
const KILL_CASH = 50;
const FLIP_BASE = 1200;
const TRIGGER_R = 14;
const BLIP_R = 160;
const DEFENCE_TIME = 60;
const DEFENCE_QUOTA = 8;
const DEFENCE_REWARD = 500;
const DEFENCE_STREAK_BONUS = 250; // extra per defence held when streak >= 2 (L368)
const DEFENCE_STREAK_BONUS_HIGH = 400; // L694: streak >= 4 (once, capped)
const SWEEP_BONUS = 5000; // L372: all 6 districts flipped in one in-game day
const DEFENCE_MIN_DELAY = 180;
const DEFENCE_MAX_DELAY = 300;
const BREACH_MAX = 3;
const BREACH_R = 6;
const BREACH_ADVANCE = 0.8; // m/s gunmen converge on the marker during a defence
const TELEGRAPH_R = 12; // L690: gunmen inside this radius telegraph an incoming breach on the minimap
const HOLD_LINE_R = 8; // L691: kills inside this radius of the marker earn a HOLD THE LINE! floater (no breach restore)
const PRICE_MS = 30 * 60 * 1000; // won corner keeps its street price for 30 minutes
const RESPECT_START = 100; // rival crew respect; a retake costs PAY.petty

interface CrewDef { id: string; name: string; color: string; tint: number; }
interface Territory { key: string; name: string; x: number; z: number; crew: CrewDef; }

const CREWS: Record<string, CrewDef> = {
  downtown: { id: 'red-kings', name: 'Red Kings', color: '#ff3344', tint: 0x7a1a1a },
  midtown: { id: 'blue-scorpions', name: 'Blue Scorpions', color: '#3377ff', tint: 0x1a2a7a },
  neon: { id: 'violet-vipers', name: 'Violet Vipers', color: '#c44aff', tint: 0x4a1a7a },
  docks: { id: 'rust-hammers', name: 'Rust Hammers', color: '#ff8a3d', tint: 0x7a3a1a },
  suburbs: { id: 'palm-runners', name: 'Palm Runners', color: '#2ee6a0', tint: 0x1a5a3a },
  beach: { id: 'coral-kings', name: 'Coral Kings', color: '#ff5aa8', tint: 0x7a1a44 },
};

const PLAYER_COLOR = '#ffd45a';
const PLAYER_TINT = 0xffd45a;

/** Turf centres: block centres verified against `city.districtAt` at runtime. */
const TURFS: Array<[string, number, number]> = [
  ['downtown', 41, 41],
  ['midtown', -123, -123],
  ['neon', 123, 123],
  ['docks', -369, 41],
  ['suburbs', 369, -123],
  ['beach', 41, 369],
];

interface Wave { terr: Territory; gunmen: Set<Gunman>; spawned: number; timeLeft: number; batchDelay: number; }
interface Defence { terr: Territory; gunmen: Set<Gunman>; spawned: number; timeLeft: number; batchDelay: number; breaches: number; car?: Vehicle; }
interface Marker { terr: Territory; icon: THREE.Mesh; ringMat: THREE.MeshBasicMaterial; beaconMat: THREE.MeshBasicMaterial; group: THREE.Group; lampMat: THREE.MeshStandardMaterial; ped: CharacterModel; shownOwner: string; }

function rgba(hex: string, a: number): string {
  const n = parseInt(hex.slice(1), 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
}

/**
 * Gang territories: every district is held by a rival crew. Stand near a crew's
 * turf marker and press U to start a wave — gunmen spawn in batches around the
 * turf; 10 kills flips the district to your crew, paying cash and a daily
 * income bonus per owned district. Ownership persists in localStorage and
 * tints the BigMap (via `mapTint`).
 */
export class GangTerritories implements System {
  private actors: Actors;
  private territories: Territory[] = [];
  private markers: Marker[] = [];
  private owners = new Map<string, string>(); // district key -> 'player' | crew id
  private prices = new Map<string, { price: number; until: number }>(); // district key -> street price (epoch ms)
  private respect = new Map<string, number>(); // crew id -> respect; retaking costs PAY.petty
  private disposed = false;
  private kills = new Map<string, number>(); // district key -> kills banked toward the flip
  private wave: Wave | null = null;
  private defence: Defence | null = null;
  private defenceDelay = DEFENCE_MIN_DELAY;
  private prevTod: number;
  private daySeq = 0;
  private streakDay = -1;
  private streakCount = 0;
  private streakEndFlash = 0; // L777: seconds left of the one-time midnight streak-expiry prompt flash
  private streakEndShownFor = -1; // daySeq the expiry flash was already shown for
  private sweepExpiryShownFor = -1; // L780: new daySeq the sweep-expiry toast was already shown for
  private defenceStreak = 0;
  private holdLineAt = -10; // L691: last HOLD THE LINE! floater (game.time), throttled
  private breachFlash = 0; // L689: seconds left of the red breach pulse on the defence marker
  private breachFlashKey = '';
  private sweepDay = -1; // daySeq in which sweepFlips were collected
  private sweepFlips: string[] = []; // distinct district keys flipped on sweepDay
  private sweepPaidDay = -1; // daySeq the all-6 sweep bonus was last paid
  private prompt: HTMLDivElement;
  private promptTitle: HTMLDivElement;
  private promptSub: HTMLDivElement;
  private waveEl: HTMLDivElement;
  private waveTitle: HTMLDivElement;
  private waveBody: HTMLDivElement;
  private waveStreak: HTMLDivElement;
  private lastWaveTitle = ''; private lastWaveBody = ''; private lastWaveStreak = '';
  private lastPromptTitle = ''; private lastPromptSub = '';
  private setText(el: HTMLDivElement, cache: string, s: string): string { if (s !== cache) { el.textContent = s; return s; } return cache; }

  constructor(private game: Game) {
    (game as any).gangTerritories = this;
    this.prevTod = game.gfx.timeOfDay;
    // Actors needs the shared TargetRegistry; fall back to creating one if Activities has not run yet.
    if (!(game as any).targets) (game as any).targets = new TargetRegistry();
    this.actors = new Actors(game, (game as any).targets);
    this.load();
    for (const [key, x, z] of TURFS) {
      const terr: Territory = { key, name: game.city.districtAt(x, z).name, x, z, crew: CREWS[key] };
      this.territories.push(terr);
      if (!this.owners.has(key)) this.owners.set(key, terr.crew.id);
      if (!this.kills.has(key)) this.kills.set(key, 0);
      this.buildMarker(terr);
    }
    this.prompt = document.createElement('div');
    this.prompt.id = 'gang-prompt';
    this.promptTitle = document.createElement('div');
    this.promptTitle.id = 'gang-prompt-title';
    this.promptSub = document.createElement('div');
    this.promptSub.id = 'gang-prompt-sub';
    this.prompt.append(this.promptTitle, this.promptSub);
    this.waveEl = document.createElement('div');
    this.waveEl.id = 'gang-wave';
    this.waveTitle = document.createElement('div');
    this.waveTitle.id = 'gang-wave-title';
    this.waveBody = document.createElement('div');
    this.waveBody.id = 'gang-wave-body';
    this.waveStreak = document.createElement('div');
    this.waveStreak.id = 'gang-wave-streak';
    this.waveEl.append(this.waveTitle, this.waveBody, this.waveStreak);
    try { this.game.hud.region('bc').appendChild(this.prompt); } catch { const ui = document.getElementById('ui'); if (ui) ui.appendChild(this.prompt); }
    const ui = document.getElementById('ui');
    if (ui) ui.appendChild(this.waveEl);
    const style = document.createElement('style');
    style.textContent = `
      #gang-prompt { pointer-events:none; opacity:0; transition:opacity .2s; text-align:center; width:fit-content; max-width:100%; margin:0 auto; }
      #gang-prompt.on { opacity:1; }
      #gang-prompt-title { font-family:'Bebas Neue'; font-size:24px; letter-spacing:3px; color:#ffd45a; text-shadow:0 2px 8px rgba(0,0,0,.9); }
      #gang-prompt-sub { font-family:'Bebas Neue'; font-size:16px; letter-spacing:2px; color:#fff2c4; text-shadow:0 2px 6px rgba(0,0,0,.9); }
      #gang-prompt.streak-flash #gang-prompt-title { color:#ff9d3d; animation:gang-streak-flash .5s ease-in-out infinite alternate; }
      @keyframes gang-streak-flash { from { opacity:.65; } to { opacity:1; } }
      #gang-wave { position:absolute; left:50%; top:150px; transform:translateX(-50%); min-width:320px; text-align:center;
        background:rgba(24,6,10,.8); border:1px solid rgba(255,60,80,.7); border-radius:10px; padding:8px 18px 10px;
        pointer-events:none; opacity:0; transition:opacity .2s; }
      #gang-wave.on { opacity:1; }
      #gang-wave-title { font-family:'Bebas Neue'; font-size:22px; letter-spacing:4px; color:#ff6b5e; text-shadow:0 2px 8px rgba(0,0,0,.9); }
      #gang-wave-body { font-family:'Bebas Neue'; font-size:18px; letter-spacing:2px; color:#fff; text-shadow:0 2px 6px rgba(0,0,0,.9); }
      #gang-wave-streak { font-family:'Bebas Neue'; font-size:15px; letter-spacing:3px; color:#ffd45a; text-shadow:0 2px 6px rgba(0,0,0,.9); min-height:18px; }`;
    document.head.appendChild(style);
    this.game.bus.on('playerDied', () => { if (!this.disposed) { this.endWave('You went down — the crew held on'); if (this.defence) this.failDefence('You went down'); } });
    const phone = (this.game as any).phone;
    if (phone && typeof phone.registerApp === 'function') phone.registerApp({
      key: 'gangs', name: 'TURF', glyph: 'G', bg: '#5a1420',
      rows: () => this.territories.map((t) => ({ t: `${t.name} - ${this.isPlayerOwned(t.key) ? 'YOURS' : t.crew.name}`, s: this.priceFor(t.key) ? `Street price ${this.priceFor(t.key)} dollars for ${Math.max(0, Math.ceil((this.prices.get(t.key)!.until - Date.now()) / 60000))} more min` : `Respect ${this.respectFor(t.crew.id)}`, c: this.isPlayerOwned(t.key) ? PLAYER_COLOR : t.crew.color })),
    });
  }

  private respectFor(id: string): number { return this.respect.get(id) ?? RESPECT_START; }
  private priceFor(key: string): number | null {
    const p = this.prices.get(key);
    if (!p) return null;
    if (p.until <= Date.now() || !this.isPlayerOwned(key)) { this.prices.delete(key); return null; }
    return p.price;
  }
  private setPrice(terr: Territory) {
    const price = 80 + Math.floor(Math.random() * 81) + 20 * (this.ownedCount() - 1);
    this.prices.set(terr.key, { price, until: Date.now() + PRICE_MS });
    this.persist();
  }
  private collectCut(terr: Territory) {
    const price = this.priceFor(terr.key);
    if (!price) return;
    this.prices.delete(terr.key);
    this.persist();
    this.game.bus.emit('cash', { amount: price, reason: `gang corner cut: ${terr.name}` });
    this.game.bus.emit('toast', { big: 'CORNER CUT COLLECTED', small: `+${price} dollars · ${terr.name} stays yours` });
  }
  private clearRivalCar(d: Defence) {
    if (d.car && !d.car.destroyed && this.game.player.vehicle !== d.car) { try { this.game.removeVehicle(d.car); } catch { /* already gone */ } }
    d.car = undefined;
  }

  private load() {
    try {
      const d = JSON.parse(localStorage.getItem(KEY) ?? 'null') as { owners?: Record<string, unknown>; kills?: Record<string, unknown>; daySeq?: unknown; streakDay?: unknown; streakCount?: unknown; defenceStreak?: unknown; sweepDay?: unknown; sweepFlips?: unknown; sweepPaidDay?: unknown; prices?: Record<string, unknown>; respect?: Record<string, unknown> } | null;
      if (!d || typeof d !== 'object') return;
      for (const [k, v] of Object.entries(d.owners ?? {})) {
        if (CREWS[k] && typeof v === 'string' && (v === 'player' || Object.values(CREWS).some((c) => c.id === v))) this.owners.set(k, v);
      }
      for (const [k, v] of Object.entries(d.kills ?? {})) {
        if (CREWS[k] && typeof v === 'number' && Number.isFinite(v)) this.kills.set(k, Math.max(0, Math.min(GOAL - 1, Math.floor(v))));
      }
      if (typeof d.daySeq === 'number' && Number.isFinite(d.daySeq) && d.daySeq >= 0) this.daySeq = Math.floor(d.daySeq);
      if (typeof d.streakDay === 'number' && Number.isFinite(d.streakDay)) this.streakDay = Math.floor(d.streakDay);
      if (typeof d.streakCount === 'number' && Number.isFinite(d.streakCount)) this.streakCount = Math.max(0, Math.floor(d.streakCount));
      if (typeof d.defenceStreak === 'number' && Number.isFinite(d.defenceStreak)) this.defenceStreak = Math.max(0, Math.floor(d.defenceStreak));
      if (typeof d.sweepDay === 'number' && Number.isFinite(d.sweepDay)) this.sweepDay = Math.floor(d.sweepDay);
      if (typeof d.sweepPaidDay === 'number' && Number.isFinite(d.sweepPaidDay)) this.sweepPaidDay = Math.floor(d.sweepPaidDay);
      if (Array.isArray(d.sweepFlips)) this.sweepFlips = d.sweepFlips.filter((k): k is string => typeof k === 'string' && CREWS[k] && this.sweepDay === this.daySeq);
      for (const [k, v] of Object.entries(d.prices ?? {})) {
        if (CREWS[k] && v && typeof v === 'object') { const p = v as { price?: unknown; until?: unknown }; if (typeof p.price === 'number' && typeof p.until === 'number' && p.until > Date.now()) this.prices.set(k, { price: Math.max(0, Math.floor(p.price)), until: p.until }); }
      }
      for (const [k, v] of Object.entries(d.respect ?? {})) if (typeof v === 'number' && Number.isFinite(v)) this.respect.set(k, Math.max(0, Math.floor(v)));
    } catch { /* storage unavailable: fresh turf */ }
  }

  private persist() {
    try { localStorage.setItem(KEY, JSON.stringify({ owners: Object.fromEntries(this.owners), kills: Object.fromEntries(this.kills), prices: Object.fromEntries(this.prices), respect: Object.fromEntries(this.respect), daySeq: this.daySeq, streakDay: this.streakDay, streakCount: this.streakCount, defenceStreak: this.defenceStreak, sweepDay: this.sweepDay, sweepFlips: this.sweepFlips, sweepPaidDay: this.sweepPaidDay })); } catch { /* keep playing */ }
  }

  private buildMarker(terr: Territory) {
    const group = new THREE.Group();
    const ringMat = new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.9, side: THREE.DoubleSide, blending: THREE.AdditiveBlending, depthWrite: false });
    const ring = new THREE.Mesh(new THREE.RingGeometry(3.7, 4.3, 36), ringMat);
    ring.rotation.x = -Math.PI / 2; ring.position.y = 0.08;
    const beaconMat = new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.14, side: THREE.DoubleSide, blending: THREE.AdditiveBlending, depthWrite: false });
    const beacon = new THREE.Mesh(new THREE.CylinderGeometry(0.5, 0.5, 6, 12, 1, true), beaconMat);
    beacon.position.y = 3;
    const icon = new THREE.Mesh(
      new THREE.OctahedronGeometry(0.7),
      new THREE.MeshStandardMaterial({ color: 0xffffff, emissive: 0xffffff, emissiveIntensity: 1.6, roughness: 0.4 }),
    );
    icon.position.y = 1.6;
    group.add(ring, beacon, icon);
    const lampMat = mats.unique({ color: 0x332211, emissive: 0x888888, emissiveIntensity: 1.4, roughness: 0.5 });
    const poleGeo = new THREE.CylinderGeometry(0.07, 0.09, 2.6, 6);
    const headGeo = new THREE.SphereGeometry(0.24, 10, 8);
    const poleMat = mats.std({ color: 0x222222, roughness: 0.7, metalness: 0.5 });
    for (const [ox, oz] of [[-4.5, -3.5], [4.5, 3.5]] as const) {
      const pole = new THREE.Mesh(poleGeo, poleMat); pole.position.set(ox, 1.3, oz); pole.castShadow = false;
      const head = new THREE.Mesh(headGeo, lampMat); head.position.set(ox, 2.7, oz); head.castShadow = false;
      group.add(pole, head);
    }
    const idx = this.markers.length;
    const ped = new CharacterModel(MODELS[idx % 2 ? 'woman' : 'man']);
    try { ped.applyLook(randomLook('gang', idx % 2 === 1, () => 0.2 + idx * 0.1)); } catch { /* default look */ }
    ped.object.position.set(4, 0, 3);
    ped.object.rotation.y = Math.atan2(-4, -3);
    ped.whenReady.then(() => { if (!this.disposed) { try { ped.play('idle', 0); } catch { /* clip optional */ } } }).catch(() => {});
    group.add(ped.object);
    group.position.set(terr.x, 0.18, terr.z);
    this.game.gfx.scene.add(group);
    const m: Marker = { terr, icon, ringMat, beaconMat, group, lampMat, ped, shownOwner: '' };
    this.markers.push(m);
    this.refreshMarker(m);
  }

  /** L372: sweep paid today — every turf marker stays gold until the day wraps. */
  private sweepGold(): boolean { return this.sweepPaidDay === this.daySeq && this.sweepPaidDay >= 0; }

  private refreshMarker(m: Marker) {
    const mine = this.isPlayerOwned(m.terr.key);
    const hex = this.sweepGold() || mine ? PLAYER_TINT : m.terr.crew.tint;
    m.ringMat.color.setHex(hex);
    m.beaconMat.color.setHex(hex);
    (m.icon.material as THREE.MeshStandardMaterial).color.setHex(hex);
    (m.icon.material as THREE.MeshStandardMaterial).emissive.setHex(hex);
    const owner = mine ? 'player' : m.terr.crew.id;
    if (owner !== m.shownOwner) {
      m.shownOwner = owner;
      m.lampMat.color.setHex(hex); m.lampMat.emissive.setHex(hex);
      try { m.ped.setTint(hex); } catch { /* model still loading */ }
    }
  }

  /** Live defence state for the Stats panel (L370); null when no defence is running. */
  defenceInfo(): { key: string; breaches: number; maxBreaches: number; timeLeft: number } | null {
    if (!this.defence) return null;
    return { key: this.defence.terr.key, breaches: this.defence.breaches, maxBreaches: BREACH_MAX, timeLeft: this.defence.timeLeft };
  }

  /** Consecutive defences held (L368); resets when a district is lost. */
  defenceStreakCount(): number { return this.defenceStreak; }
  /** L368/L694: streak bonus for a win at `streak` — $250 at 2+, capped $400 at 4+. */
  private streakBonus(streak: number): number { return streak >= 4 ? DEFENCE_STREAK_BONUS_HIGH : streak >= 2 ? DEFENCE_STREAK_BONUS : 0; }
  /** L371: same-day takeover-streak hint, or null once the day has rolled over. */
  private streakHint(): string | null {
    if (this.streakCount < 1 || this.streakDay !== this.daySeq) return null;
    const next = this.streakCount >= 2 ? 2 : 1.5;
    return `STREAK x${this.streakCount} TODAY · NEXT FLIP ${next}x`;
  }
  isPlayerOwned(key: string): boolean { return this.owners.get(key) === 'player'; }
  ownedCount(): number { let n = 0; for (const v of this.owners.values()) if (v === 'player') n++; return n; }
  killsFor(key: string): number { return this.kills.get(key) ?? 0; }
  /** Translucent BigMap fill for a district block, or null. Player turf glows gold. */
  mapTint(key: string): string | null {
    const terr = this.territories.find((t) => t.key === key);
    if (!terr) return null;
    if (this.wave?.terr.key === key) return rgba(terr.crew.color, 0.38);
    if (this.defence?.terr.key === key) return rgba('#ff2222', 0.42);
    if (this.sweepGold()) return rgba(PLAYER_COLOR, 0.38);
    return this.isPlayerOwned(key) ? rgba(PLAYER_COLOR, 0.26) : rgba(terr.crew.color, 0.14);
  }

  private spawnBatch(n: number, target: Wave | Defence, quota: number) {
    for (let i = 0; i < n && target.spawned < quota; i++) {
      const a = target.spawned * 2.4 + 0.6;
      const r = 9 + (target.spawned % 3) * 3.5;
      const gm = this.actors.spawnGunman(target.terr.x + Math.cos(a) * r, target.terr.z + Math.sin(a) * r, {
        hostile: true, tint: target.terr.crew.tint, accuracy: 0.35, range: 55, health: 100, strafe: 2.5,
      });
      gm.onDeath = (g) => this.onGunmanDeath(g);
      target.gunmen.add(gm);
      target.spawned++;
    }
  }

  private startWave(terr: Territory) {
    if (this.wave || this.isPlayerOwned(terr.key)) return;
    this.wave = { terr, gunmen: new Set(), spawned: 0, timeLeft: WAVE_TIME, batchDelay: 0 };
    this.spawnBatch(4, this.wave, GOAL);
    this.game.bus.emit('mission', { kind: 'start', id: 'gang', text: `${terr.name} · ${terr.crew.name}` });
    this.game.bus.emit('toast', { big: `TAKE ${terr.name.toUpperCase()}`, small: `Wipe out the ${terr.crew.name} — ${GOAL} kills · +$${KILL_CASH} each` });
  }

  private onGunmanDeath(gm: Gunman) {
    const d = this.defence;
    if (d && d.gunmen.has(gm)) {
      d.gunmen.delete(gm);
      this.game.bus.emit('cash', { amount: KILL_CASH, reason: `gang defence: ${d.terr.name}` });
      (this.game as any).floaters?.spawn(`+$${KILL_CASH}`, gm.position.clone().add(new THREE.Vector3(0, 2, 0)), '#ff6b5e', 1.1);
      if (Math.hypot(gm.position.x - d.terr.x, gm.position.z - d.terr.z) <= HOLD_LINE_R && this.game.time - this.holdLineAt >= 0.8) {
        this.holdLineAt = this.game.time;
        (this.game as any).floaters?.spawn('HOLD THE LINE!', new THREE.Vector3(d.terr.x, 3.5, d.terr.z), PLAYER_COLOR, 1.6);
      }
      if (d.spawned >= DEFENCE_QUOTA && d.gunmen.size === 0) this.winDefence();
      return;
    }
    const w = this.wave;
    if (!w || !w.gunmen.has(gm)) return;
    w.gunmen.delete(gm);
    const kills = Math.min(GOAL, (this.kills.get(w.terr.key) ?? 0) + 1);
    this.kills.set(w.terr.key, kills);
    this.persist();
    this.game.bus.emit('cash', { amount: KILL_CASH, reason: `gang: ${w.terr.name}` });
    (this.game as any).floaters?.spawn(`+$${KILL_CASH}`, gm.position.clone().add(new THREE.Vector3(0, 2, 0)), '#ff6b5e', 1.1);
    if (kills >= GOAL) this.flip(w.terr);
  }

  private flip(terr: Territory) {
    this.owners.set(terr.key, 'player');
    this.kills.set(terr.key, 0);
    // Takeover streak: flips on the same in-game day escalate 1x -> 1.5x -> 2x (capped).
    if (this.streakDay !== this.daySeq) { this.streakDay = this.daySeq; this.streakCount = 1; }
    else this.streakCount++;
    const mult = this.streakCount >= 3 ? 2 : this.streakCount === 2 ? 1.5 : 1;
    // L372: distinct districts flipped today; all six in one day pays once.
    if (this.sweepDay !== this.daySeq) { this.sweepDay = this.daySeq; this.sweepFlips = []; }
    if (!this.sweepFlips.includes(terr.key)) this.sweepFlips.push(terr.key);
    const swept = this.sweepFlips.length >= TURFS.length && this.sweepPaidDay !== this.daySeq;
    if (swept) this.sweepPaidDay = this.daySeq;
    this.setPrice(terr); // corner keeps your colours and a street price for 30 minutes
    this.persist();
    const reward = Math.round((FLIP_BASE + 250 * (this.ownedCount() - 1)) * mult);
    this.resetDefenceDelay();
    const wasWave = this.wave;
    this.wave = null;
    if (wasWave) for (const gm of [...wasWave.gunmen]) this.actors.despawnGunman(gm);
    this.waveEl.classList.remove('on');
    const m = this.markers.find((x) => x.terr === terr);
    if (m) this.refreshMarker(m);
    this.game.bus.emit('cash', { amount: reward, reason: `gang turf: ${terr.name}` });
    this.game.bus.emit('mission', { kind: 'pass', id: 'gang', text: terr.name });
    const price = this.priceFor(terr.key);
    if (mult > 1) {
      this.game.bus.emit('toast', { big: `CREW RISING! ${terr.name.toUpperCase()} IS YOURS`, small: `Flip #${this.streakCount} today · ${mult}x bonus · +$${reward} · street price ${price} dollars for 30 min` });
      (this.game as any).floaters?.spawn('CREW RISING!', new THREE.Vector3(terr.x, 4.5, terr.z), '#ff9d3d', 1.8);
    } else {
      this.game.bus.emit('toast', { big: `${terr.name.toUpperCase()} IS YOURS`, small: `+$${reward} · street price ${price} dollars for 30 min · +$${INCOME_PER}/day income` });
    }
    (this.game as any).floaters?.spawn('TURF TAKEN!', new THREE.Vector3(terr.x, 3, terr.z), PLAYER_COLOR, 1.6);
    (this.game as any).fx?.emit?.('sparks', new THREE.Vector3(terr.x, 1.2, terr.z), { count: 20, intensity: 1.2 });
    this.game.shake = Math.max(this.game.shake, mult > 1 ? 0.05 : 0.03);
    if (swept) {
      for (const mk of this.markers) this.refreshMarker(mk);
      this.game.bus.emit('cash', { amount: SWEEP_BONUS, reason: 'gang turf: CITY TAKEN' });
      this.game.bus.emit('toast', { big: 'CITY TAKEN!', small: `All 6 districts in one day · +$${SWEEP_BONUS} · turf markers gold until midnight` });
      (this.game as any).floaters?.spawn('CITY TAKEN!', new THREE.Vector3(terr.x, 4.5, terr.z), PLAYER_COLOR, 2.2);
      (this.game as any).fx?.emit?.('sparks', new THREE.Vector3(terr.x, 1.2, terr.z), { count: 36, intensity: 1.8 });
      this.game.shake = Math.max(this.game.shake, 0.08);
    }
  }

  private endWave(msg: string) {
    if (!this.wave) return;
    const w = this.wave;
    this.wave = null;
    for (const gm of [...w.gunmen]) this.actors.despawnGunman(gm);
    this.waveEl.classList.remove('on');
    if (msg) this.game.bus.emit('toast', { big: 'WAVE FAILED', small: `${msg} · ${this.kills.get(w.terr.key) ?? 0}/${GOAL} kills banked` });
  }

  private resetDefenceDelay() { this.defenceDelay = DEFENCE_MIN_DELAY + Math.random() * (DEFENCE_MAX_DELAY - DEFENCE_MIN_DELAY); }

  private startDefence(terr: Territory) {
    if (this.wave || this.defence || !this.isPlayerOwned(terr.key)) return;
    this.defence = { terr, gunmen: new Set(), spawned: 0, timeLeft: DEFENCE_TIME, batchDelay: 0, breaches: 0 };
    try { const car = this.game.spawnVehicle('sedan', new THREE.Vector3(terr.x + 10, 0.9, terr.z + 8), -Math.PI / 4, terr.crew.tint); car.input.handbrake = true; this.defence.car = car; } catch { /* rival crew on foot */ }
    this.spawnBatch(3, this.defence, DEFENCE_QUOTA);
    this.game.bus.emit('mission', { kind: 'start', id: 'gang-defence', text: `${terr.name} · ${terr.crew.name}` });
    this.game.bus.emit('toast', { big: `DEFEND ${terr.name.toUpperCase()}!`, small: `The ${terr.crew.name} are counter-attacking — wipe them out in ${DEFENCE_TIME}s · ${BREACH_MAX} breaches lose it` });
    this.game.shake = Math.max(this.game.shake, 0.03);
  }

  /** A gunman reached the marker: cost a breach point and remove it. 3 breaches flip the turf early. */
  private registerBreach(gm: Gunman) {
    const d = this.defence;
    if (!d || !d.gunmen.has(gm)) return;
    d.gunmen.delete(gm);
    d.breaches++;
    this.breachFlash = 1.1;
    this.breachFlashKey = d.terr.key;
    this.actors.despawnGunman(gm);
    const at = new THREE.Vector3(d.terr.x, 3, d.terr.z);
    (this.game as any).floaters?.spawn(`BREACH ${d.breaches}/${BREACH_MAX}!`, at, '#ff4444', 1.6);
    (this.game as any).fx?.emit?.('sparks', new THREE.Vector3(d.terr.x, 1.2, d.terr.z), { count: 14, intensity: 1.1 });
    this.game.shake = Math.max(this.game.shake, 0.04);
    if (d.breaches >= BREACH_MAX) { this.failDefence('Breach — the crew took the marker'); return; }
    this.game.bus.emit('toast', { big: `BREACH ${d.breaches}/${BREACH_MAX}`, small: `A ${d.terr.crew.name} gunman hit the marker — drive them off it` });
    if (d.spawned >= DEFENCE_QUOTA && d.gunmen.size === 0) this.winDefence();
  }

  private winDefence() {
    const d = this.defence;
    if (!d) return;
    this.defence = null;
    this.clearRivalCar(d);
    this.defenceStreak++;
    const bonus = this.streakBonus(this.defenceStreak);
    this.persist();
    this.resetDefenceDelay();
    this.waveEl.classList.remove('on');
    const m = this.markers.find((x) => x.terr === d.terr);
    if (m) this.refreshMarker(m);
    this.game.bus.emit('cash', { amount: DEFENCE_REWARD + bonus, reason: `gang defence: ${d.terr.name}` });
    this.game.bus.emit('mission', { kind: 'pass', id: 'gang-defence', text: d.terr.name });
    this.game.bus.emit('toast', { big: `${d.terr.name.toUpperCase()} HELD`, small: bonus > 0 ? `Counter-attack repelled · +$${DEFENCE_REWARD} +$${bonus} streak x${this.defenceStreak}` : `Counter-attack repelled · +$${DEFENCE_REWARD}` });
    const onFire = this.defenceStreak >= 4;
    (this.game as any).floaters?.spawn(onFire ? 'DEFENCE ON FIRE!' : bonus > 0 ? `DEFENCE STREAK x${this.defenceStreak}!` : 'DEFENCE HELD!', new THREE.Vector3(d.terr.x, 3, d.terr.z), PLAYER_COLOR, onFire ? 1.9 : 1.6);
    (this.game as any).fx?.emit?.('sparks', new THREE.Vector3(d.terr.x, 1.2, d.terr.z), { count: onFire ? 36 : bonus > 0 ? 28 : 20, intensity: onFire ? 1.8 : bonus > 0 ? 1.5 : 1.2 });
  }

  private failDefence(msg: string) {
    const d = this.defence;
    if (!d) return;
    this.defence = null;
    this.resetDefenceDelay();
    this.clearRivalCar(d);
    for (const gm of [...d.gunmen]) this.actors.despawnGunman(gm);
    this.owners.set(d.terr.key, d.terr.crew.id);
    this.kills.set(d.terr.key, 0);
    this.prices.delete(d.terr.key); // retaken: your price and colours go with the corner
    this.respect.set(d.terr.crew.id, Math.max(0, this.respectFor(d.terr.crew.id) - PAY.petty)); // retaking costs the rival respect
    const lostStreak = this.defenceStreak; // L693: capture before reset so a broken >=2 streak reads in the toast
    this.defenceStreak = 0;
    this.persist();
    this.waveEl.classList.remove('on');
    const m = this.markers.find((x) => x.terr === d.terr);
    if (m) this.refreshMarker(m);
    this.game.bus.emit('mission', { kind: 'fail', id: 'gang-defence', text: d.terr.name });
    this.game.bus.emit('toast', { big: `${d.terr.name.toUpperCase()} RETAKEN`, small: `${msg}${lostStreak >= 2 ? ` · STREAK x${lostStreak} LOST` : ''} · ${d.terr.crew.name} respect -${PAY.petty} (${this.respectFor(d.terr.crew.id)} left) — retake it with U` });
    (this.game as any).floaters?.spawn('TURF LOST!', new THREE.Vector3(d.terr.x, 3, d.terr.z), d.terr.crew.color, 1.6);
  }

  fixedUpdate(dt: number) { this.actors.fixedUpdate(dt); }

  update(dt: number) {
    const g = this.game;
    this.actors.update(dt);
    // Passive income: once per in-game day (clock wraps past midnight).
    const tod = g.gfx.timeOfDay;
    const wrapped = tod < this.prevTod - 12;
    if (wrapped) {
      // L777: a same-day streak that ages past midnight resets to 1x silently
      // in streakHint(); flash it once so the lost 1.5x/2x chase reads.
      const hadStreak = this.streakCount >= 1 && this.streakDay === this.daySeq;
      const hadSweep = this.sweepPaidDay === this.daySeq && this.sweepPaidDay >= 0; // L780: capture before the wrap ends the gold day
      this.daySeq++; this.sweepFlips = [];
      if (hadStreak && this.streakEndShownFor !== this.daySeq) {
        this.streakEndShownFor = this.daySeq;
        this.streakEndFlash = 3;
      }
      if (hadSweep && this.sweepExpiryShownFor !== this.daySeq) {
        this.sweepExpiryShownFor = this.daySeq;
        for (const mk of this.markers) this.refreshMarker(mk); // gold tint ends with the day
        g.bus.emit('toast', { big: 'CITY TAKEN EXPIRED — sweep again tomorrow', small: 'Turf markers are no longer gold · flip all 6 again for the $5,000 sweep bonus' });
      }
    }
    if (wrapped && this.ownedCount() > 0) {
      const total = INCOME_PER * this.ownedCount();
      g.bus.emit('cash', { amount: total, reason: 'gang turf income' });
      g.bus.emit('toast', { big: 'TURF INCOME', small: `+$${total} · ${this.ownedCount()} district${this.ownedCount() === 1 ? '' : 's'} held` });
    }
    this.prevTod = tod;

    if (this.breachFlash > 0) this.breachFlash = Math.max(0, this.breachFlash - dt);
    let reduceMotion = false;
    if (this.breachFlash > 0) { try { const v = localStorage.getItem('havocbay-reduce-motion'); reduceMotion = !!v && v !== '0' && v !== 'false'; } catch { /* storage unavailable */ } }
    const cam = g.gfx.camera.position;
    for (const m of this.markers) {
      if ((cam.x - m.terr.x) ** 2 + (cam.z - m.terr.z) ** 2 < 120 * 120) m.ped.update(dt);
      m.icon.rotation.y += dt * 1.8;
      m.icon.position.y = 1.6 + Math.sin(g.time * 2.2 + m.terr.x * 0.1) * 0.14;
      const underAttack = this.defence?.terr === m.terr;
      const pulse = 0.5 + 0.5 * Math.sin(g.time * 10);
      const flashing = this.breachFlash > 0 && m.terr.key === this.breachFlashKey;
      if (flashing) {
        // L689: each breach pulses the marker ring (and beacon) red, even after a losing 3rd breach.
        m.ringMat.color.setHex(0xff2222);
        m.beaconMat.color.setHex(0xff2222);
        m.ringMat.opacity = reduceMotion ? 1 : 0.55 + 0.45 * Math.sin(g.time * 18);
        m.beaconMat.opacity = reduceMotion ? 0.6 : 0.45 + 0.35 * Math.sin(g.time * 18);
      } else {
        if (m.terr.key === this.breachFlashKey) this.refreshMarker(m); // undo the red tint once the pulse ends
        m.ringMat.opacity = underAttack ? 0.4 + 0.6 * pulse : this.sweepGold() ? 0.6 + 0.3 * pulse : 0.9;
        m.beaconMat.opacity = underAttack ? 0.35 + 0.45 * pulse : this.sweepGold() ? 0.28 : 0.14;
      }
      const d2 = (g.player.position.x - m.terr.x) ** 2 + (g.player.position.z - m.terr.z) ** 2;
      if (d2 < BLIP_R * BLIP_R) g.frameBlips.push({ x: m.terr.x, z: m.terr.z, color: underAttack ? '#ff2222' : this.sweepGold() || this.isPlayerOwned(m.terr.key) ? PLAYER_COLOR : m.terr.crew.color });
    }

    if (this.wave) {
      const w = this.wave;
      if (g.dead) { this.endWave(''); return; }
      w.timeLeft -= dt;
      if (w.timeLeft <= 0) { this.endWave('The crew regrouped'); return; }
      w.batchDelay -= dt;
      if (w.spawned < GOAL && w.gunmen.size <= 1 && w.batchDelay <= 0) { this.spawnBatch(Math.min(3, GOAL - w.spawned), w, GOAL); w.batchDelay = 1.5; }
      if (Math.hypot(g.player.position.x - w.terr.x, g.player.position.z - w.terr.z) < 200) {
        g.frameBlips.push({ x: w.terr.x, z: w.terr.z, color: w.terr.crew.color });
      }
      this.lastWaveTitle = this.setText(this.waveTitle, this.lastWaveTitle, `${w.terr.name.toUpperCase()} — ${w.terr.crew.name.toUpperCase()}`);
      this.lastWaveBody = this.setText(this.waveBody, this.lastWaveBody, `${this.kills.get(w.terr.key) ?? 0}/${GOAL} KILLS · ${w.gunmen.size} LEFT · ${Math.ceil(w.timeLeft)}s`);
      this.lastWaveStreak = this.setText(this.waveStreak, this.lastWaveStreak, this.streakHint() ?? '');
      this.waveEl.classList.add('on');
      this.prompt.classList.remove('on');
      return;
    }

    if (this.defence) {
      const d = this.defence;
      if (g.dead) { this.failDefence('You went down'); return; }
      d.timeLeft -= dt;
      if (d.timeLeft <= 0) { this.failDefence('Time ran out'); return; }
      d.batchDelay -= dt;
      if (d.spawned < DEFENCE_QUOTA && d.gunmen.size <= 1 && d.batchDelay <= 0) { this.spawnBatch(Math.min(3, DEFENCE_QUOTA - d.spawned), d, DEFENCE_QUOTA); d.batchDelay = 1.5; }
      // Gunmen converge on the marker; reaching BREACH_R costs a breach point.
      for (const gm of d.gunmen) {
        if (!gm.alive) { d.gunmen.delete(gm); continue; }
        const dx = d.terr.x - gm.position.x, dz = d.terr.z - gm.position.z;
        const dist = Math.hypot(dx, dz);
        if (dist <= BREACH_R) { this.registerBreach(gm); if (!this.defence) return; continue; }
        const step = Math.min(BREACH_ADVANCE * dt, dist - BREACH_R);
        if (step > 0) {
          const ux = dx / dist, uz = dz / dist;
          gm.position.x += ux * step; gm.position.z += uz * step;
          gm.anchor.x += ux * step; gm.anchor.z += uz * step;
        }
        // L690: telegraph the incoming breach on the gunman itself before it lands.
        if (dist <= TELEGRAPH_R) g.frameBlips.push({ x: gm.position.x, z: gm.position.z, color: d.terr.crew.color, size: 12 + (TELEGRAPH_R - dist) * 0.4 + Math.sin(g.time * 10) * 2 });
      }
      if (Math.hypot(g.player.position.x - d.terr.x, g.player.position.z - d.terr.z) < 200) {
        g.frameBlips.push({ x: d.terr.x, z: d.terr.z, color: '#ff2222' });
      }
      this.lastWaveTitle = this.setText(this.waveTitle, this.lastWaveTitle, `DEFEND ${d.terr.name.toUpperCase()} — ${d.terr.crew.name.toUpperCase()}`);
      // L689: once any breach lands, its count reads red, not plain white.
      const bodyKey = `${d.spawned - d.gunmen.size}/${DEFENCE_QUOTA} REPELLED · ${d.gunmen.size} LEFT · ${Math.ceil(d.timeLeft)}s · ${d.breaches > 0 ? 'R' : 'W'}${d.breaches}/${BREACH_MAX}`;
      if (bodyKey !== this.lastWaveBody) {
        this.lastWaveBody = bodyKey;
        if (d.breaches > 0) this.waveBody.innerHTML = `${d.spawned - d.gunmen.size}/${DEFENCE_QUOTA} REPELLED · ${d.gunmen.size} LEFT · ${Math.ceil(d.timeLeft)}s · <span style="color:#ff4444">BREACHES ${d.breaches}/${BREACH_MAX}</span>`;
        else this.waveBody.textContent = `${d.spawned - d.gunmen.size}/${DEFENCE_QUOTA} REPELLED · ${d.gunmen.size} LEFT · ${Math.ceil(d.timeLeft)}s · BREACHES ${d.breaches}/${BREACH_MAX}`;
      }
      // L692: a held defence so far means this win banks the streak bonus (winDefence pays it once the incremented streak reaches 2).
      const ds = this.defenceStreakCount();
      this.lastWaveStreak = this.setText(this.waveStreak, this.lastWaveStreak, ds >= 1 ? `STREAK x${ds} · +$${this.streakBonus(ds + 1)} NEXT` : (this.streakHint() ?? ''));
      this.waveEl.classList.add('on');
      this.prompt.classList.remove('on');
      return;
    }

    if (!g.started || g.dead || (g as any).photoMode?.active || (g as any).pauseMenu?.isOpen) { this.prompt.classList.remove('on'); return; }

    if (this.ownedCount() > 0) {
      this.defenceDelay -= dt;
      if (this.defenceDelay <= 0) {
        const owned = this.territories.filter((t) => this.isPlayerOwned(t.key));
        if (owned.length) this.startDefence(owned[Math.floor(Math.random() * owned.length)]);
        this.resetDefenceDelay();
      }
    }
    let near: Territory | null = null;
    for (const t of this.territories) {
      if ((g.player.position.x - t.x) ** 2 + (g.player.position.z - t.z) ** 2 < TRIGGER_R * TRIGGER_R) { near = t; break; }
    }
    if (near && !this.isPlayerOwned(near.key)) {
      offerCompat(g, { id: 'gang-' + near.key, x: near.x, y: 1, z: near.z, r: TRIGGER_R, label: `Challenge the ${near.crew.name}`, act: () => this.startWave(near) });
      if (g.input.pressed('KeyU')) this.startWave(near);
    }
    if (this.streakEndFlash > 0) {
      // Tick only while the idle prompt can show, so a wave/defence at
      // midnight does not burn the flash before the player can see it.
      this.streakEndFlash -= dt;
      if (this.streakEndFlash <= 0) { this.streakEndFlash = 0; this.prompt.classList.remove('streak-flash'); }
      else {
        // L777: one-time flash wherever the player is; U still starts a wave above.
        this.lastPromptTitle = this.setText(this.promptTitle, this.lastPromptTitle, 'STREAK ENDED');
        this.lastPromptSub = this.setText(this.promptSub, this.lastPromptSub, 'NEXT FLIP 1x · streak reset at midnight');
        this.prompt.classList.add('streak-flash', 'on');
        return;
      }
    }
    this.prompt.classList.remove('streak-flash');
    if (!near) { this.prompt.classList.remove('on'); return; }
    if (this.isPlayerOwned(near.key)) {
      const price = this.priceFor(near.key);
      if (price) offerCompat(g, { id: 'gang-cut-' + near.key, x: near.x, y: 1, z: near.z, r: TRIGGER_R, label: `Collect corner cut - ${price} dollars`, act: () => this.collectCut(near) });
      this.lastPromptTitle = this.setText(this.promptTitle, this.lastPromptTitle, `${near.name.toUpperCase()} · YOUR TURF`);
      this.lastPromptSub = this.setText(this.promptSub, this.lastPromptSub, price ? `Street price ${price} dollars - collect before it expires` : `+$${INCOME_PER}/DAY · colours hold until retaken`);
    } else {
      const kills = this.kills.get(near.key) ?? 0;
      this.lastPromptTitle = this.setText(this.promptTitle, this.lastPromptTitle, `CHALLENGE THE ${near.crew.name.toUpperCase()}?`);
      const hint = this.streakHint();
      this.lastPromptSub = this.setText(this.promptSub, this.lastPromptSub, `U — wipe them out · ${kills}/${GOAL} kills banked${hint ? ` · ${hint}` : ''}`);
    }
    this.prompt.classList.add('on');
  }

  dispose() {
    this.disposed = true;
    if (this.defence) this.clearRivalCar(this.defence);
    for (const m of this.markers) {
      m.ped.object.parent?.remove(m.ped.object);
      this.game.gfx.scene.remove(m.group);
      m.group.traverse((o) => { const mesh = o as THREE.Mesh; if (mesh.isMesh) mesh.geometry?.dispose(); });
      m.ringMat.dispose(); m.beaconMat.dispose(); m.lampMat.dispose();
      const im = m.icon.material; if (Array.isArray(im)) im.forEach((x) => x.dispose()); else im.dispose();
    }
    this.markers.length = 0;
    this.prompt.remove(); this.waveEl.remove();
    delete (this.game as any).gangTerritories;
  }
}

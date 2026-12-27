/**
 * S619 — Curb Party. The player's own night-time car-stereo party (19:00–03:00):
 * stop a car with the radio on, open the doors, and nearby pedestrians walk
 * over and dance in a ring around the car while the station leaks outside at
 * full level. Tips of PAY.petty arrive every 20 s for 2 minutes; stay past
 * 90 s with a clean record and a cop shows up (+1 star). Walk / drive away
 * to bail. Distinct from the daytime BlockParty festival (S122) — skipped
 * while that is running nearby.
 *
 * Dancers are real Pedestrians peds: goTo() walks them to a ring slot, then
 * beh.setAct('stand') holds them and CharacterModel.dance(k, bpm) grooves
 * them (dance falls back to the idle clip on models without a dance clip).
 * One shared inst disc + ring, no new lights. Registered on game.curbParty.
 */
import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import type { MusicBus } from '../audio/MusicBus';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from '../systems/Bank';

const DURATION = 120;
const TIP_EVERY = 20;
const COP_AFTER = 90;
const COP_WARN = 60;
const MAX_DANCERS = 10;
const TARGET = 8;
const SEARCH_R = 48;
const RING_R = 4.1;
const BAIL_M = 12;
const BPM = 118;
const PITCH = 82; // road centre lines at multiples of 82 (City.PITCH)
const KERB_MIN = 7; // kerb-parking / inner sidewalk: 7 m off a road centre ...
const KERB_MAX = 11.5; // ... up to 11.5 m (road half-width 9 + sidewalk 4.5)
const CROWD_R = 15; // people must be within this of the car
const CROWD_MIN = 3;
const OFFER_WINDOW = 15; // s the offer stays up once earned
const OFFER_COOLDOWN = 600; // s between offers (10 minutes)
const CROWD_SCAN = 0.25; // s between crowd recounts
// BlockParty festival streets (src/systems/BlockParty.ts): skip while it is
// running within reach of one of these.
const FESTIVAL: [number, number][] = [[0, 0], [164, 20], [100, 369]];

interface Dancer { ped: any; angle: number; k: number; arrived: boolean; nudgeT: number }

export class CurbParty implements System {
  private group = new THREE.Group();
  private disc: InstHandle;
  private ring: InstHandle;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: 0, z: 0, color: '#ff4dd8', size: 10 };
  private disposed = false;
  private active = false;
  private gen = 0;
  private elapsed = 0;
  private tipT = 0;
  private tips = 0;
  private copWarned = false;
  private copFired = false;
  private car: Vehicle | null = null;
  private center = new THREE.Vector3();
  private station = '';
  private stationName = '';
  private colour = 0xff4dd8;
  private prevVoicing: 'full' | 'car' | 'outside' = 'car';
  private dancers: Dancer[] = [];
  private offerWindow = 0;
  private offerCooldown = 0;
  private crowdScanT = 0;
  private crowdCount = 0;

  constructor(private game: Game) {
    (game as any).curbParty = this;
    this.group.name = 'curb-party';
    this.group.visible = false;
    this.game.gfx.scene.add(this.group);
    this.disc = inst.add('disc', { x: 0, y: 0.06, z: 0, scale: 4.4, color: this.colour, owner: this.group, visible: false });
    this.ring = inst.add('ring', { x: 0, y: 0.08, z: 0, scale: 4.8, color: 0xffffff, owner: this.group, visible: false });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center;letter-spacing:1px';
    this.hud.style.display = 'none';
    try { this.game.hud.region('bc').appendChild(this.hud); } catch { document.body.appendChild(this.hud); }
  }

  private music(): MusicBus | undefined { return (this.game as any).music as MusicBus | undefined; }

  private isNight(): boolean { const h = this.game.gfx.timeOfDay; return h >= 19 || h < 3; }

  private festivalNearby(): boolean {
    const bp = (this.game as any).blockParty;
    let on = false;
    try { on = bp?.debug?.().active === true; } catch { on = false; }
    if (!on) return false;
    const p = this.game.player.position;
    for (const [x, z] of FESTIVAL) if ((p.x - x) ** 2 + (p.z - z) ** 2 < 300 * 300) return true;
    return false;
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private eligible(): Vehicle | null {
    if (this.active || this.disposed || this.game.dead || !this.isNight() || this.festivalNearby()) return null;
    const v = this.game.player.vehicle;
    if (!v || v.destroyed || v.kind === 'police' || Math.abs(v.speed) > 0.6 || this.offerCooldown > 0 || !this.atKerb(v)) return null;
    const m = this.music();
    if (!m?.playing) return null;
    return v;
  }

  /** Car centre in the kerb-parking / inner-sidewalk band beside a road, not out in a lane or deep in a block. */
  private atKerb(v: Vehicle): boolean {
    const dx = Math.abs(v.position.x - Math.round(v.position.x / PITCH) * PITCH);
    const dz = Math.abs(v.position.z - Math.round(v.position.z / PITCH) * PITCH);
    return (dx >= KERB_MIN && dx <= KERB_MAX) || (dz >= KERB_MIN && dz <= KERB_MAX);
  }

  private recountCrowd(v: Vehicle) {
    let n = 0;
    const all: any[] = (this.game as any).pedestrians?.peds ?? [];
    for (const p of all) {
      if (!p?.alive || p.state === 'dead' || p.state === 'down' || p.state === 'tumble' || p.state === 'flee') continue;
      if ((p.position.x - v.position.x) ** 2 + (p.position.z - v.position.z) ** 2 <= CROWD_R * CROWD_R) n++;
    }
    this.crowdCount = n;
  }

  /** End a live offer window and start the 10-minute cooldown (expiry, conditions lost, or party started). */
  private closeWindow() {
    if (this.offerWindow > 0) this.offerCooldown = OFFER_COOLDOWN;
    this.offerWindow = 0;
  }

  private start(v: Vehicle) {
    const m = this.music();
    if (!m?.playing) return;
    const gen = ++this.gen;
    this.offerWindow = 0;
    this.offerCooldown = OFFER_COOLDOWN;
    this.active = true;
    this.elapsed = 0; this.tipT = 0; this.tips = 0;
    this.copWarned = false; this.copFired = false;
    this.car = v;
    this.center.copy(v.position);
    const np = m.nowPlaying();
    this.station = np?.station ?? m.station ?? '';
    this.stationName = np?.name ?? this.station.toUpperCase();
    this.prevVoicing = (typeof m.getVoicing === 'function' ? m.getVoicing() : 'car') as 'full' | 'car' | 'outside';
    if (/^#[0-9a-f]{6}$/i.test(np?.colour ?? '')) this.colour = new THREE.Color(np!.colour).getHex();
    try { m.setVoicing('outside'); m.level = 1; } catch { /* bus not ready */ }
    this.group.visible = true;
    this.disc.setVisible(true); this.ring.setVisible(true);
    this.disc.setColor(this.colour);
    this.blip.x = this.center.x; this.blip.z = this.center.z;
    this.gather(gen);
    this.game.bus.emit('mission', { kind: 'start', id: 'curb-party', text: `Curb party to ${this.stationName}` });
    this.game.bus.emit('toast', { big: 'CURB PARTY', small: `Doors open — dancing to ${this.stationName} · tips every 20 s` });
    this.game.hud.toast('CURB PARTY', `Dancing to ${this.stationName}`);
  }

  private gather(gen: number) {
    const pedsSys: any = (this.game as any).pedestrians;
    const all: any[] = pedsSys?.peds ?? [];
    const near: any[] = [];
    for (const p of all) {
      if (!p?.alive || p.state === 'dead' || p.state === 'down' || p.state === 'tumble' || p.state === 'flee') continue;
      const d2 = (p.position.x - this.center.x) ** 2 + (p.position.z - this.center.z) ** 2;
      if (d2 > SEARCH_R * SEARCH_R) continue;
      if (p.act && p.act !== 'none') continue;
      near.push(p);
    }
    near.sort((a, b) => {
      const da = (a.position.x - this.center.x) ** 2 + (a.position.z - this.center.z) ** 2;
      const db = (b.position.x - this.center.x) ** 2 + (b.position.z - this.center.z) ** 2;
      return da - db;
    });
    this.dancers = [];
    for (const p of near.slice(0, TARGET)) this.addDancer(p, gen);
    // Top up with fresh spawns so a thin street still gets a crowd.
    if (pedsSys?.spawnAt && this.dancers.length < 6) {
      let tries = 0;
      while (this.dancers.length < 6 && tries < 6) {
        tries++;
        const a = (this.dancers.length * 1.7 + tries * 2.3) % (Math.PI * 2);
        const r = 14 + tries * 2;
        let sx = this.center.x + Math.cos(a) * r, sz = this.center.z + Math.sin(a) * r;
        try { if (pedsSys.walkable) { const w = pedsSys.walkable(sx, sz); sx = w.x; sz = w.z; } } catch { /* raw point */ }
        const p = pedsSys.spawnAt(sx, sz, a, 'casual', (q: any) => { q.speed = 1.4; });
        if (p) this.addDancer(p, gen);
      }
    }
  }

  private addDancer(p: any, gen: number) {
    if (!p || this.dancers.length >= MAX_DANCERS) return;
    const idx = this.dancers.length;
    const angle = (idx / Math.max(1, TARGET)) * Math.PI * 2 + 0.3;
    const k = 2 + (idx % 3); // groove / hands-up / club bounce
    const d: Dancer = { ped: p, angle, k, arrived: false, nudgeT: 0 };
    this.dancers.push(d);
    const tx = this.center.x + Math.cos(angle) * RING_R;
    const tz = this.center.z + Math.sin(angle) * RING_R;
    const arrive = (q: any) => {
      if (gen !== this.gen || !this.active || q !== p) return;
      d.arrived = true;
      try {
        (this.game as any).pedestrians?.beh?.setAct?.(q, 'stand', 9999, Math.atan2(this.center.x - q.position.x, this.center.z - q.position.z));
        q.hands = false; q.dnK = k; q.dnT = 9999;
        q.model?.dance?.(k, BPM);
      } catch { /* ped system shape changed: ring position still reads */ }
    };
    try {
      const ps: any = (this.game as any).pedestrians;
      if (ps?.goTo) ps.goTo(p, tx, tz, arrive, 2.2);
      else arrive(p);
    } catch { arrive(p); }
  }

  private releaseDancers() {
    const ps: any = (this.game as any).pedestrians;
    for (const d of this.dancers) {
      const p = d.ped;
      if (!p) continue;
      try {
        if (p.model?.dancing) p.model.dance(0);
        p.dnK = 0; p.dnT = 0; p.hands = false;
        ps?.beh?.interrupt?.(p);
        ps?.resume?.(p);
      } catch { /* ped already recycled */ }
    }
    this.dancers = [];
  }

  private end(reason: 'time' | 'bail' | 'radio' | 'heat' | 'dispose') {
    if (!this.active) return;
    this.active = false;
    this.gen++;
    this.releaseDancers();
    const m = this.music();
    if (m) {
      try {
        m.level = 1;
        if (!this.station || !m.station || m.station === this.station) {
          m.setVoicing(this.playerInCar() ? 'car' : 'full');
        }
      } catch { /* bus gone */ }
    }
    this.group.visible = false;
    this.disc.setVisible(false); this.ring.setVisible(false);
    this.car = null;
    this.setHud('');
    if (reason === 'dispose') return;
    const small = reason === 'time' ? `Party over — ${this.tips} tip payouts`
      : reason === 'heat' ? 'A cop showed up — one star'
      : reason === 'radio' ? 'The radio cut out'
      : `You bailed — ${this.tips} tip payouts`;
    this.game.bus.emit('mission', { kind: reason === 'heat' || reason === 'radio' ? 'fail' : 'pass', id: 'curb-party', text: small });
    this.game.bus.emit('toast', { big: reason === 'heat' ? 'COP AT THE CURB' : 'CURB PARTY OVER', small });
  }

  private playerInCar(): boolean { return !!this.car && this.game.player.vehicle === this.car; }

  update(dt: number) {
    if (this.disposed || !Number.isFinite(dt) || dt <= 0) return;
    if (!this.active) {
      if (this.offerCooldown > 0) this.offerCooldown = Math.max(0, this.offerCooldown - dt);
      const v = this.eligible();
      if (!v) { this.crowdScanT = 0; this.closeWindow(); return; }
      // Crowd gate, recounted on a slow tick: at least 3 people within 15 m.
      this.crowdScanT -= dt;
      if (this.crowdScanT <= 0) { this.crowdScanT = CROWD_SCAN; this.recountCrowd(v); }
      if (this.crowdCount < CROWD_MIN) { this.closeWindow(); return; }
      if (this.offerWindow <= 0) this.offerWindow = OFFER_WINDOW;
      this.offerWindow = Math.max(0, this.offerWindow - dt);
      if (this.offerWindow <= 0) { this.closeWindow(); return; }
      const m = this.music();
      const np = m?.nowPlaying();
      (this.game as any).interact?.offer({
        id: 'curb-party', x: v.position.x, y: v.position.y + 1, z: v.position.z, r: 5,
        priority: 1, vehicleOk: true,
        label: `Start a curb party — ${np?.name ?? 'radio'} outside, tips every 20 s`,
        act: () => this.start(v),
      });
      return;
    }
    this.elapsed += dt;
    const m = this.music();
    // Bail / radio / heat checks.
    const p = this.game.player.position;
    const playerMoved = (p.x - this.center.x) ** 2 + (p.z - this.center.z) ** 2 > BAIL_M * BAIL_M;
    const carMoved = this.car && !this.car.destroyed &&
      ((this.car.position.x - this.center.x) ** 2 + (this.car.position.z - this.center.z) ** 2 > BAIL_M * BAIL_M || Math.abs(this.car.speed) > 2.5);
    if (playerMoved && !this.playerInCar()) { this.end('bail'); return; }
    if (carMoved) { this.end('bail'); return; }
    if (!m?.playing) { this.end('radio'); return; }
    if (this.elapsed >= DURATION) { this.end('time'); return; }
    if (this.elapsed >= COP_AFTER && !this.copFired) {
      this.copFired = true;
      if (this.game.wanted?.level === 0) { try { this.game.wanted.addHeat(100); } catch { /* wanted not ready */ } this.end('heat'); return; }
    }
    if (this.elapsed >= COP_WARN && !this.copWarned) {
      this.copWarned = true;
      this.game.bus.emit('toast', { big: 'HEADS UP', small: 'A cop could show up any second — bail soon' });
    }
    // Tips every 20 s (first payout at 20 s).
    this.tipT += dt;
    if (this.tipT >= TIP_EVERY) {
      this.tipT = 0; this.tips++;
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'curb party tips' });
      this.game.bus.emit('toast', { big: 'TIP', small: `+${PAY.petty} dollars from the crowd` });
    }
    // Dancers: keep the ring dancing, prune peds that left / got recycled.
    const keep: Dancer[] = [];
    for (const d of this.dancers) {
      const q = d.ped;
      if (!q?.alive || q.state === 'dead' || q.state === 'down' || q.state === 'tumble' || q.state === 'flee') {
        try { if (q?.model?.dancing) q.model.dance(0); } catch { /* recycled */ }
        continue;
      }
      if (d.arrived) {
        try {
          if (!q.model?.dancing) { q.dnK = d.k; q.dnT = 9999; q.model?.dance?.(d.k, BPM); }
          q.yaw = Math.atan2(this.center.x - q.position.x, this.center.z - q.position.z);
        } catch { /* ped recycled */ }
      } else {
        d.nudgeT -= dt;
        if (d.nudgeT <= 0) {
          d.nudgeT = 2;
          if (q.state === 'idle') {
            const tx = this.center.x + Math.cos(d.angle) * RING_R, tz = this.center.z + Math.sin(d.angle) * RING_R;
            try { (this.game as any).pedestrians?.goTo?.(q, tx, tz, (r: any) => { if (r === q && this.active) { d.arrived = true; try { (this.game as any).pedestrians?.beh?.setAct?.(r, 'stand', 9999, Math.atan2(this.center.x - r.position.x, this.center.z - r.position.z)); r.hands = false; r.dnK = d.k; r.dnT = 9999; r.model?.dance?.(d.k, BPM); } catch { /* recycled */ } } }, 2.2); } catch { /* recycled */ }
          }
        }
      }
      keep.push(d);
    }
    this.dancers = keep;
    // Visuals: one pulsing disc + ring, coloured by the station.
    const pulse = 4.4 + Math.sin(this.game.time * 3.2) * 0.25;
    this.disc.set(this.center.x, 0.06, this.center.z, pulse);
    this.ring.set(this.center.x, 0.08, this.center.z, pulse + 0.5, this.game.time * 0.25);
    this.blip.color = '#' + this.colour.toString(16).padStart(6, '0');
    this.game.frameBlips.push(this.blip);
    const left = Math.max(0, DURATION - this.elapsed);
    const cop = this.copFired ? 'cops: already wanted' : this.game.wanted?.level === 0 ? `cops in ${Math.max(0, COP_AFTER - this.elapsed).toFixed(0)}s` : 'wanted already';
    this.setHud(`CURB PARTY · ${this.stationName.toUpperCase()} · ${this.dancers.length} dancing · ${left.toFixed(0)}s left · tips ${this.tips} · ${cop}`);
  }

  busy(): boolean { return this.active; }

  debug() {
    return { active: this.active, visible: this.active && this.group.visible, dancers: this.dancers.length, tips: this.tips, station: this.station, elapsed: +this.elapsed.toFixed(1), offerWindow: +this.offerWindow.toFixed(1), offerCooldown: Math.ceil(this.offerCooldown), crowd: this.crowdCount };
  }

  dispose() {
    this.disposed = true;
    this.offerWindow = 0;
    this.offerCooldown = 0;
    if (this.active) this.end('dispose');
    this.disc.remove();
    this.ring.remove();
    this.game.gfx.scene.remove(this.group);
    this.hud?.remove();
    this.hud = null;
    delete (this.game as any).curbParty;
  }
}

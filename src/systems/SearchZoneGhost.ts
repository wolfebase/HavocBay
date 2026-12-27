import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';

const RUN_S = 240;
const POINTS = 5;
const HOLD_S = 1;
const RING_R = 7;
const WATCHER_CHANCE = 0.35;
const WATCHER_S = 12;
const CLEAN_FOR_DOUBLE = 3;
const LIMIT = 440;
const OFFER_S = 12;
const COOLDOWN_S = 180;

interface Pt { x: number; z: number; name: string }
interface ZoneDebug { active: boolean; radius: number; anchor: { x: number; z: number }; dist: number; seen: boolean }
interface PursuitDebug { active: boolean; visible: boolean; radius: number; roles: { chase: number; cut: number; block: number; watch: number } }
interface WantedLike { level: number; units?: { sees?: boolean; car?: { destroyed?: boolean } }[]; addHeat(h: number): void }

const NAMES = ['Hollow', 'Lantern', 'Cinder', 'Moth', 'Vigil'];

/**
 * S815 - Search Zone Ghost. At 2+ stars, a 4-minute stay-unseen drill on foot:
 * 5 shadow points in order, inside the SearchZone circle (read via debug(),
 * never re-tiered here), each a 1s hold that sheds 0.5 star. A watcher may
 * spot you between points - break its line of sight with a 1s hold or take
 * +0.5 star. Finishing clears the last star and pays PAY.job, double when
 * at least 3 points were clean shadows (never seen, no watcher).
 */
export class SearchZoneGhost implements System {
  private group = new THREE.Group();
  private ring: InstHandle;
  private beam: InstHandle;
  private watchRing: InstHandle;
  private blip: Blip = { x: 0, z: 0, color: '#7ee0ff', size: 10 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private pollAcc = 0;
  private disposed = false;
  private eligible = false;
  private active = false;
  private visible = false;
  private points: Pt[] = [];
  private idx = 0;
  private left = 0;
  private clean = 0;
  private seenDuring = false;
  private zoneRadius = 0;
  private watcher: { x: number; z: number; until: number } | null = null;
  private prevZoneActive: boolean | null = null;
  private offerUntil = 0;
  private nextOfferAt = 0;

  constructor(private game: Game) {
    (game as any).searchZoneGhost = this;
    this.group.name = 'search-zone-ghost';
    game.gfx.scene.add(this.group);
    this.ring = inst.add('ring', { x: 0, y: 0.06, z: 0, scale: RING_R, color: 0x7ee0ff, owner: this.group });
    this.beam = inst.add('beam', { x: 0, y: 0, z: 0, sx: 0.7, sy: 13, sz: 0.7, color: 0x7ee0ff, owner: this.group });
    this.watchRing = inst.add('ring', { x: 0, y: 0.06, z: 0, scale: 5, color: 0xff3344, owner: this.group });
    this.ring.setVisible(false);
    this.beam.setVisible(false);
    this.watchRing.setVisible(false);
    try {
      const el = document.createElement('div');
      el.id = 'search-zone-ghost-line';
      el.style.cssText = 'font:700 15px Rajdhani,sans-serif;color:#aee8ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center;letter-spacing:1px';
      game.hud.region('bc').appendChild(el);
      this.hud = el;
    } catch { this.hud = null; }
    game.bus.on('playerDied', () => { if (!this.disposed) this.end(false, true); });
  }

  private zone(): ZoneDebug | undefined {
    try { return this.game.feature<{ debug(): ZoneDebug }>('SearchZone')?.debug?.(); } catch { return undefined; }
  }
  private pursuit(): PursuitDebug | undefined {
    try { return this.game.feature<{ debug(): PursuitDebug }>('PursuitTiers')?.debug?.(); } catch { return undefined; }
  }
  private wanted(): WantedLike | undefined {
    return (this.game as any).wanted as WantedLike | undefined;
  }
  private anySees(): boolean {
    const units = this.wanted()?.units;
    if (!units) return this.zone()?.seen === true;
    for (const u of units) if (u && !u.car?.destroyed && u.sees) return true;
    return false;
  }
  private addHeat(h: number): void {
    try { this.wanted()?.addHeat(h); } catch { /* wanted not ready */ }
  }

  private makePoints(): Pt[] {
    const pp = this.game.player.position;
    const z = this.zone();
    const p = this.pursuit();
    const anchor = z?.active ? z.anchor : { x: pp.x, z: pp.z };
    const radius = (z?.active && z.radius > 0 ? z.radius : 0) || (p?.active && p.radius > 0 ? p.radius : 0);
    this.zoneRadius = radius;
    const out: Pt[] = [];
    if (radius > 0) {
      let ang = Math.hypot(pp.x - anchor.x, pp.z - anchor.z) > 1
        ? Math.atan2(pp.z - anchor.z, pp.x - anchor.x) : Math.random() * Math.PI * 2;
      const frac = [0.85, 0.68, 0.5, 0.35, 0.2];
      for (let i = 0; i < POINTS; i++) {
        out.push({ x: Math.max(-LIMIT, Math.min(LIMIT, anchor.x + Math.cos(ang) * radius * frac[i])), z: Math.max(-LIMIT, Math.min(LIMIT, anchor.z + Math.sin(ang) * radius * frac[i])), name: NAMES[i] });
        ang += 0.7 + Math.random() * 0.3;
      }
      return out;
    }
    let ang = Math.random() * Math.PI * 2;
    for (let i = 0; i < POINTS; i++) {
      out.push({ x: Math.max(-LIMIT, Math.min(LIMIT, pp.x + Math.cos(ang) * (42 + i * 7))), z: Math.max(-LIMIT, Math.min(LIMIT, pp.z + Math.sin(ang) * (42 + i * 7))), name: NAMES[i] });
      ang += 0.75 + Math.random() * 0.3;
    }
    return out;
  }

  private start(): void {
    if (this.active || this.game.dead || this.game.player.vehicle || (this.wanted()?.level ?? 0) < 2) return;
    this.points = this.makePoints();
    if (this.points.length < POINTS) return;
    this.idx = 0; this.left = RUN_S; this.clean = 0; this.seenDuring = false; this.watcher = null;
    this.offerUntil = 0; this.nextOfferAt = this.game.time + COOLDOWN_S;
    this.active = true; this.visible = true;
    this.game.bus.emit('mission', { kind: 'start', id: 'search-zone-ghost', text: 'Ghost drill - stay unseen at 5 shadow points' });
    this.game.hud.toast('GHOST DRILL', `5 shadow points - ${RUN_S / 60} minutes, stay unseen`);
    this.setHud(`GHOST · point 1/${POINTS} - ${this.points[0].name} - hold to stay unseen`);
  }

  private slip(): void {
    if (!this.active || this.disposed || this.game.dead || this.watcher) return;
    const pt = this.points[this.idx];
    if (!pt) return;
    const isClean = !this.seenDuring;
    if (isClean) this.clean++;
    this.addHeat(-50);
    this.game.hud.toast(isClean ? `CLEAN SHADOW ${this.idx + 1}/${POINTS}` : `SHADOW ${this.idx + 1}/${POINTS}`, isClean ? 'Unseen - half a star shed' : 'Half a star shed - but they glimpsed you');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.45, position: this.game.player.position.clone() });
    this.idx++;
    this.seenDuring = false;
    if (this.idx >= POINTS) { this.finish(); return; }
    if (Math.random() < WATCHER_CHANCE) this.spawnWatcher();
    const nxt = this.points[this.idx];
    this.setHud(this.watcher ? `WATCHER SPOTTED YOU · break line of sight - ${nxt?.name ?? ''} next` : `GHOST · point ${this.idx + 1}/${POINTS} - ${nxt?.name ?? ''} - hold to stay unseen`);
  }

  private spawnWatcher(): void {
    const pp = this.game.player.position;
    const nxt = this.points[this.idx];
    const ang = nxt ? Math.atan2(nxt.z - pp.z, nxt.x - pp.x) : Math.random() * Math.PI * 2;
    this.watcher = { x: pp.x + Math.cos(ang) * 34, z: pp.z + Math.sin(ang) * 34, until: this.game.time + WATCHER_S };
    const watchers = this.pursuit()?.roles.watch ?? 0;
    this.game.hud.toast('WATCHER SPOTTED YOU', watchers > 0 ? `${watchers} watcher car(s) on you - hold to break line of sight` : 'Hold to break line of sight');
  }

  private breakLos(): void {
    if (!this.watcher || this.disposed) return;
    this.watcher = null;
    this.watchRing.setVisible(false);
    this.game.hud.toast('LINE OF SIGHT BROKEN', 'The watcher lost you');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.4, position: this.game.player.position.clone() });
    const pt = this.points[this.idx];
    if (this.active && pt) this.setHud(`GHOST · point ${this.idx + 1}/${POINTS} - ${pt.name} - hold to stay unseen`);
  }

  private watcherExpired(): void {
    this.watcher = null;
    this.watchRing.setVisible(false);
    this.addHeat(50);
    this.game.hud.toast('WATCHER FOUND YOU', '+half a star of heat');
    const pt = this.points[this.idx];
    if (this.active && pt) this.setHud(`GHOST · point ${this.idx + 1}/${POINTS} - ${pt.name} (${Math.max(0, Math.ceil(this.left))}s left)`);
  }

  private finish(): void {
    const before = this.wanted()?.level ?? 0;
    if (before > 0) this.addHeat(-100); // clears the last star
    const dbl = this.clean >= CLEAN_FOR_DOUBLE;
    const pay = dbl ? PAY.job * 2 : PAY.job;
    this.game.bus.emit('cash', { amount: pay, reason: 'ghost drill' });
    this.game.bus.emit('mission', { kind: 'pass', id: 'search-zone-ghost' });
    this.game.hud.toast(dbl ? 'CLEAN GHOST' : 'GHOST DRILL DONE', `+${pay} dollars - ${this.clean}/${POINTS} clean shadows${dbl ? ' - double pay' : ''}`);
    this.end(false, true);
  }

  private end(_ok: boolean, quiet: boolean): void {
    if (!this.active && !this.watcher) return;
    this.watcher = null;
    if (!quiet && this.active) {
      this.game.bus.emit('mission', { kind: 'fail', id: 'search-zone-ghost' });
      this.game.hud.toast('GHOST DRILL FAILED', 'Out of time - the circle holds');
    }
    this.active = false; this.visible = false; this.points = []; this.idx = 0;
    this.setHud('');
    this.ring.setVisible(false); this.beam.setVisible(false); this.watchRing.setVisible(false);
  }

  private poll(): void {
    const zoneActive = this.zone()?.active === true;
    if (zoneActive && (this.prevZoneActive === null || !this.prevZoneActive) && !this.active && this.game.time >= this.nextOfferAt) this.offerUntil = this.game.time + OFFER_S;
    this.prevZoneActive = zoneActive;
    this.eligible = !this.game.dead && !this.game.player.vehicle && (this.wanted()?.level ?? 0) >= 2;
    if (!this.eligible && !this.active) this.setHud('');
    if (this.active && this.anySees()) this.seenDuring = true;
  }

  private setHud(s: string): void {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number): void {
    if (this.disposed) return;
    if (this.game.dead && this.active) { this.end(false, true); return; }
    this.pollAcc += dt;
    if (this.pollAcc >= 1) { this.pollAcc = 0; this.poll(); }

    const interact = (this.game as any).interact;
    if (!this.active) {
      if (this.offerUntil > 0 && this.game.time > this.offerUntil) { this.offerUntil = 0; this.nextOfferAt = this.game.time + COOLDOWN_S; }
      if (this.eligible && this.offerUntil > 0 && interact?.offer) {
        const pp = this.game.player.position;
        interact.offer({ id: 'szg-start', x: pp.x, y: 1, z: pp.z, r: 6, priority: 1, label: `Ghost drill - 5 shadow points, ${PAY.job} dollars (clean run pays double)`, act: () => this.start() });
      }
      if (this.visible) { this.visible = false; this.ring.setVisible(false); this.beam.setVisible(false); this.watchRing.setVisible(false); }
      return;
    }

    this.left -= dt;
    if (this.left <= 0) { this.end(false, false); return; }

    const pt = this.points[this.idx];
    if (!pt) { this.end(false, true); return; }
    const pp = this.game.player.position;
    const d2 = (pp.x - pt.x) ** 2 + (pp.z - pt.z) ** 2;

    this.blip.x = pt.x; this.blip.z = pt.z;
    this.game.frameBlips.push(this.blip);
    const pulse = RING_R + Math.sin(this.game.time * 4) * 0.5;
    this.ring.set(pt.x, 0.06, pt.z, pulse);
    this.beam.setTRS(pt.x, 0, pt.z, 0.7, 13, 0.7);
    this.ring.setVisible(true); this.beam.setVisible(true); this.visible = true;

    if (this.watcher) {
      const w = this.watcher;
      this.watchRing.set(w.x, 0.06, w.z, 5 + Math.sin(this.game.time * 6) * 0.5);
      this.watchRing.setVisible(true);
      if (this.game.time >= w.until) this.watcherExpired();
      else if (interact?.offer) interact.offer({ id: 'szg-break-los', x: pp.x, y: 1, z: pp.z, r: 6, priority: 6, hold: HOLD_S, label: `Break line of sight (${Math.ceil(w.until - this.game.time)}s)`, act: () => this.breakLos() });
    } else if (interact?.offer && !this.game.player.vehicle && d2 <= RING_R * RING_R) {
      interact.offer({ id: 'szg-shadow', x: pt.x, y: 1, z: pt.z, r: RING_R, priority: 4, hold: HOLD_S, label: `Stay unseen at ${pt.name} (${this.idx + 1}/${POINTS}) - hold still`, act: () => this.slip() });
    }

    if (this.pollAcc === 0) {
      const dist = Math.round(Math.hypot(pp.x - pt.x, pp.z - pt.z));
      this.setHud(this.watcher ? `WATCHER · break line of sight (${Math.ceil(this.watcher.until - this.game.time)}s) - ${Math.max(0, Math.ceil(this.left))}s left` : `GHOST · point ${this.idx + 1}/${POINTS} - ${pt.name} (${dist}m) - ${Math.max(0, Math.ceil(this.left))}s left`);
    }
  }

  busy(): boolean { return this.active; }

  debug(): { active: boolean; visible: boolean; eligible: boolean; index: number; clean: number; left: number; watcher: boolean; level: number; zoneRadius: number; point: { x: number; z: number; name: string } | null } {
    const pt = this.points[this.idx];
    return { active: this.active, visible: this.visible, eligible: this.eligible, index: this.idx, clean: this.clean, left: Math.max(0, Math.ceil(this.left)), watcher: !!this.watcher, level: this.wanted()?.level ?? 0, zoneRadius: this.zoneRadius, point: pt ? { x: Math.round(pt.x), z: Math.round(pt.z), name: pt.name } : null };
  }

  dispose(): void {
    this.disposed = true;
    this.active = false; this.visible = false; this.watcher = null; this.points = [];
    this.ring.remove(); this.beam.remove(); this.watchRing.remove();
    this.game.gfx.scene.remove(this.group);
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).searchZoneGhost;
  }
}

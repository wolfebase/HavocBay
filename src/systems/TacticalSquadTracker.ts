import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import { City } from '../world/City';
import { PAY } from './Bank';
import { inst, type InstHandle } from '../render/SharedInst';
import type { Vehicle } from '../entities/Vehicle';

const DURATION = 240; // 4-minute breakaway
const TOTAL = 5;
const MARK_HEAT = -50; // 0.5 star per marked unit
const VAN_CHANCE = 0.35;
const VAN_GRACE = 15; // seconds before an unflanked van raises heat
const SHOW_X = -41, SHOW_Z = -82;

interface Target { x: number; z: number; marked: boolean; vanDone: boolean; }

/** PursuitTiers debug() shape (game.feature('PursuitTiers')) - only used with ?. */
interface PursuitDebug { active: boolean; visible: boolean; level: number; radius: number; roles: { chase: number; cut: number; block: number; watch: number }; debug(): PursuitDebug }

/**
 * Halberd Squad Tracker - at 4-5 stars, mark the tactical squad in order and
 * break away: 5 squad markers, each hold-to-mark drops 0.5 star of heat, an
 * armoured van sometimes blocks the route. Finish clears the last star.
 */
export class TacticalSquadTracker implements System {
  static anchor = { x: SHOW_X, z: SHOW_Z, r: 450 };
  private group = new THREE.Group();
  private rings: InstHandle[] = [];
  private beam: InstHandle | null = null;
  private blip: Blip = { x: SHOW_X, z: SHOW_Z, color: '#ff5a3c', size: 10 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;

  private active = false;
  private targets: Target[] = [];
  private idx = 0;
  private timeLeft = 0;
  private cooldown = 0;
  private van: Vehicle | null = null;
  private vanT = 0;
  private vanFailures = 0;
  private vansFlanked = 0;
  private pollAcc = 0;
  private cachedLevel = 0;
  private pulse = 0;

  constructor(private game: Game) {
    (game as any).tacticalSquadTracker = this;
    this.group.name = 'halberd-squad-tracker';
    this.group.visible = false;
    game.gfx.scene.add(this.group);
    for (let i = 0; i < TOTAL; i++) {
      this.rings.push(inst.add('ring', { x: SHOW_X, y: 0.06, z: SHOW_Z, scale: 3, color: 0xff5a3c, owner: this.group, visible: false }));
    }
    this.beam = inst.add('beam', { x: SHOW_X, y: 0, z: SHOW_Z, sx: 1.2, sy: 22, sz: 1.2, color: 0xff5a3c, owner: this.group, visible: false });
    try {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#ff9a7a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      game.hud.region('bc').appendChild(this.hud);
    } catch { this.hud = null; }
    const phone = (game as any).phone;
    if (phone && typeof phone.registerApp === 'function') {
      phone.registerApp({
        key: 'halberd', name: 'HALBERD', glyph: 'H', bg: '#5a1d12',
        rows: () => this.phoneRows(),
      });
    }
    game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.abort('Busted - breakaway lost'); });
  }

  // ---------- phone ----------
  private phoneRows() {
    const w = this.game.wanted;
    const p = this.game.feature<PursuitDebug>('PursuitTiers')?.debug?.();
    const squad = p ? `Chase ${p.roles.chase} Cut ${p.roles.cut} Block ${p.roles.block} Watch ${p.roles.watch}` : 'no pursuit feed';
    if (this.active) {
      const t = this.targets[this.idx];
      const d = t ? Math.round(Math.hypot(this.game.player.position.x - t.x, this.game.player.position.z - t.z)) : 0;
      return [
        { t: `Breakaway ${this.idx}/${TOTAL} - ${Math.ceil(this.timeLeft)}s left`, s: `heat ${Math.round(w?.heat ?? 0)} · ${this.cachedLevel} stars`, c: '#ff9a7a' },
        { t: this.van ? 'Armoured van blocking the route' : `Next squad unit - ${d} m`, s: this.van ? 'hold to flank it' : 'hold to mark it', c: '#ffd23f' },
        { t: 'Squad feed', s: squad, c: '#9fd0ff' },
        { t: 'Abandon breakaway', s: 'drop the tracker', act: () => this.abort('Breakaway abandoned') },
      ];
    }
    return [
      { t: 'Halberd squad tracker', s: w?.level >= 4 ? `${w.level} stars - the squad is on you` : `needs 4+ stars (now ${w?.level ?? 0})`, c: w?.level >= 4 ? '#ff9a7a' : '#9aa' },
      { t: 'Squad feed', s: squad, c: '#9fd0ff' },
      { t: w?.level >= 4 ? `Start breakaway - ${TOTAL} marks, ${DURATION}s` : 'Unavailable below 4 stars', s: `finish pays ${PAY.score} dollars`, act: () => this.start() },
    ];
  }

  // ---------- flow ----------
  private start() {
    if (this.active || this.disposed || this.game.dead) return;
    const level = this.game.wanted?.level ?? 0;
    if (level < 4) { this.game.hud.toast('NEED 4 STARS', 'the Halberd squad only deploys at 4-5 stars'); return; }
    if (this.cooldown > 0) { this.game.hud.toast('TRACKER COOLING', `${Math.ceil(this.cooldown)}s before the next breakaway`); return; }
    this.targets = this.makeTargets();
    if (this.targets.length < TOTAL) return;
    this.idx = 0; this.timeLeft = DURATION; this.vanFailures = 0; this.vansFlanked = 0;
    this.active = true;
    this.group.visible = true;
    this.syncMarkers();
    this.maybeSpawnVan();
    this.game.bus.emit('mission', { kind: 'start', id: 'halberd-breakaway', text: 'Mark the Halberd squad' });
    this.game.hud.toast('BREAKAWAY STARTED', `mark ${TOTAL} squad units in ${DURATION / 60} minutes`);
    this.ping(SHOW_X, SHOW_Z);
  }

  private makeTargets(): Target[] {
    const out: Target[] = [];
    const pp = this.game.player.position;
    let ang = Math.random() * Math.PI * 2;
    let x = pp.x, z = pp.z;
    for (let i = 0; i < TOTAL; i++) {
      let placed = false;
      for (let tries = 0; tries < 12 && !placed; tries++) {
        ang += (Math.random() - 0.5) * 1.1;
        const step = 55 + Math.random() * 30;
        const horiz = Math.random() < 0.5;
        const nx = THREE.MathUtils.clamp(horiz ? x + Math.cos(ang) * step : City.snapRoad(x + Math.cos(ang) * step), -City.EXTENT + 30, City.EXTENT - 30);
        const nz = THREE.MathUtils.clamp(horiz ? City.snapRoad(z + Math.sin(ang) * step) : z + Math.sin(ang) * step, -City.EXTENT + 30, City.EXTENT - 30);
        if (this.game.city.isWater(nx, nz)) continue;
        if (out.length && Math.hypot(nx - out[out.length - 1].x, nz - out[out.length - 1].z) < 38) continue;
        x = nx; z = nz; placed = true;
      }
      if (!placed) return out; // caller checks length
      out.push({ x, z, marked: false, vanDone: false });
    }
    return out;
  }

  private syncMarkers() {
    for (let i = 0; i < this.rings.length; i++) {
      const t = this.targets[i];
      if (!t) { this.rings[i].setVisible(false); continue; }
      const h = this.rings[i];
      if (t.marked) { h.set(t.x, 0.06, t.z, 2.2); h.setColor(0x3cdc5a); h.setVisible(true); }
      else if (i === this.idx) { h.set(t.x, 0.06, t.z, 3 + Math.sin(this.pulse * 5) * 0.5); h.setColor(0xff5a3c); h.setVisible(true); }
      else { h.set(t.x, 0.06, t.z, 2.4); h.setColor(0xff9a4a); h.setVisible(true); }
    }
    if (this.beam && this.targets[this.idx]) {
      this.beam.setTRS(this.targets[this.idx].x, 0, this.targets[this.idx].z, 1.2, 22, 1.2);
      this.beam.setColor(0xff5a3c);
      this.beam.setVisible(true);
    } else if (this.beam) this.beam.setVisible(false);
  }

  private maybeSpawnVan() {
    const t = this.targets[this.idx];
    if (!t || this.van || Math.random() >= VAN_CHANCE) return;
    // Park the armoured van on the road just short of the current target.
    const pp = this.game.player.position;
    const horiz = Math.abs(t.x - pp.x) >= Math.abs(t.z - pp.z);
    const vx = horiz ? City.snapRoad(t.x) : t.x;
    const vz = horiz ? t.z : City.snapRoad(t.z);
    if (this.game.city.isWater(vx, vz)) return;
    if (this.game.vehicles.some((v) => v.position.distanceTo(new THREE.Vector3(vx, 0, vz)) < 12)) return;
    const yaw = horiz ? (t.x > vx ? Math.PI / 2 : -Math.PI / 2) : (t.z > vz ? 0 : Math.PI);
    const car = this.game.spawnVehicle('van', new THREE.Vector3(vx, 0.9, vz), yaw, 0x1d232b);
    car.driver = 'ai'; car.health = 250; car.siren = true;
    car.input.throttle = 0; car.input.steer = 0; car.input.handbrake = true;
    this.van = car; this.vanT = VAN_GRACE;
    this.game.hud.toast('ARMOURED VAN', 'blocking the route - flank it or heat rises');
  }

  private flankVan() {
    if (!this.van) return;
    this.removeVan();
    this.vansFlanked++;
    const t = this.targets[this.idx];
    if (t) t.vanDone = true;
    this.game.hud.toast('VAN FLANKED', 'route clear - mark the unit');
    this.ping(this.game.player.position.x, this.game.player.position.z);
  }

  private vanTimeout() {
    if (!this.van) return;
    this.removeVan();
    this.vanFailures++;
    this.game.wanted?.addHeat(50);
    this.game.hud.toast('VAN HELD THE ROUTE', '+0.5 star - heat rising');
  }

  private removeVan() {
    if (this.van && !this.van.destroyed && this.game.player.vehicle !== this.van) this.game.removeVehicle(this.van);
    this.van = null; this.vanT = 0;
  }

  private markCurrent() {
    const t = this.targets[this.idx];
    if (!t || t.marked || this.van) return;
    t.marked = true;
    this.game.wanted?.addHeat(MARK_HEAT);
    this.game.hud.toast(`UNIT MARKED ${this.idx + 1}/${TOTAL}`, '-0.5 star - heat falling');
    this.ping(t.x, t.z);
    if (this.idx >= TOTAL - 1) { this.finish(); return; }
    this.idx++;
    this.syncMarkers();
    this.maybeSpawnVan();
  }

  private finish() {
    const clean = this.vanFailures === 0;
    const double = clean && Math.random() < 0.2;
    const pay = PAY.score * (double ? 2 : 1);
    this.removeVan();
    this.active = false; this.group.visible = false;
    this.setHud('');
    for (const h of this.rings) h.setVisible(false);
    if (this.beam) this.beam.setVisible(false);
    // Finishing clears the last star: 5 marks drop 2.5 stars, so stand the
    // whole response down rather than leaving a tail on the player.
    this.game.wanted?.clear?.();
    this.game.bus.emit('cash', { amount: pay, reason: 'halberd breakaway' });
    this.game.bus.emit('mission', { kind: 'pass', id: 'halberd-breakaway' });
    this.game.hud.toast(double ? 'CLEAN BREAK - DOUBLE PAY' : 'BREAKAWAY COMPLETE', `+${pay} dollars - heat lost`);
    this.cooldown = 15;
  }

  private abort(why: string) {
    if (!this.active) return;
    this.removeVan();
    this.active = false; this.group.visible = false; this.setHud('');
    for (const h of this.rings) h.setVisible(false);
    if (this.beam) this.beam.setVisible(false);
    this.game.bus.emit('mission', { kind: 'fail', id: 'halberd-breakaway' });
    this.game.hud.toast('BREAKAWAY LOST', why);
    this.cooldown = 20;
  }

  // ---------- per-frame ----------
  update(dt: number) {
    this.pulse += dt;
    this.cachedLevel = this.game.wanted?.level ?? 0;
    if (this.cooldown > 0) this.cooldown = Math.max(0, this.cooldown - dt);
    // 1 Hz poll: eligibility / HUD refresh (see R14)
    this.pollAcc += dt;
    if (this.pollAcc >= 1) {
      this.pollAcc = 0;
      if (!this.active && this.cachedLevel < 4) this.setHud('');
    }
    if (!this.active) {
      if (this.cachedLevel >= 4 && !this.game.dead && this.cooldown <= 0) {
        const p = this.game.player.position;
        (this.game as any).interact?.offer({
          id: 'halberd-breakaway-start', x: p.x, y: 1, z: p.z, r: 8, priority: 4,
          label: `Breakaway - mark ${TOTAL} squad units, ${PAY.score} dollars`,
          act: () => this.start(),
        });
      }
      return;
    }
    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.abort('out of time - the squad regrouped'); return; }
    if (this.van) {
      this.vanT -= dt;
      if (this.vanT <= 0) this.vanTimeout();
      else if (!this.van.destroyed) {
        this.van.input.throttle = 0; this.van.input.handbrake = true;
        (this.game as any).interact?.offer({
          id: 'halberd-flank', x: this.van.position.x, y: 1, z: this.van.position.z, r: 6, priority: 6,
          label: `Flank the armoured van (${Math.ceil(this.vanT)}s)`, hold: 1, vehicleOk: true,
          act: () => this.flankVan(),
        });
      }
    }
    const t = this.targets[this.idx];
    if (t && !this.van) {
      this.blip.x = t.x; this.blip.z = t.z;
      this.blip.color = Math.floor(this.pulse * 4) % 2 ? '#ff5a3c' : '#ffd23f';
      this.game.frameBlips.push(this.blip);
      (this.game as any).interact?.offer({
        id: `halberd-mark-${this.idx}`, x: t.x, y: 1, z: t.z, r: 5, priority: 6,
        label: `Mark squad unit ${this.idx + 1}/${TOTAL} -0.5 star`, hold: 1, vehicleOk: true,
        act: () => this.markCurrent(),
      });
    }
    this.syncMarkers();
    const dist = t ? Math.round(Math.hypot(this.game.player.position.x - t.x, this.game.player.position.z - t.z)) : 0;
    this.setHud(`HALBERD BREAKAWAY  ${this.idx}/${TOTAL} marked  ·  ${Math.ceil(this.timeLeft)}s  ·  ${this.van ? `VAN ${Math.ceil(this.vanT)}s` : `next ${dist}m`}  ·  ${this.cachedLevel} stars`);
  }

  busy(): boolean { return this.active; }

  debug() {
    return {
      active: this.active,
      visible: this.group.visible,
      marked: this.targets.filter((t) => t.marked).length,
      total: TOTAL,
      timeLeft: Math.max(0, Math.ceil(this.timeLeft)),
      level: this.cachedLevel,
      van: !!this.van,
      vansFlanked: this.vansFlanked,
      vanFailures: this.vanFailures,
    };
  }

  dispose() {
    this.disposed = true;
    this.removeVan();
    for (const h of this.rings) h.remove();
    this.beam?.remove();
    this.beam = null;
    this.setHud('');
    this.hud?.remove(); this.hud = null;
    this.game.gfx.scene.remove(this.group);
    delete (this.game as any).tacticalSquadTracker;
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private ping(x: number, z: number) {
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.45, position: new THREE.Vector3(x, 1, z) });
  }
}

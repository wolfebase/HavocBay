/** Getaway: the second half of a heist. The loot is paid only when it has been brought to all stops of a route through the streets.
 *  A helper, not a System: a heist makes one in its constructor, calls start(won, lost) after its last stage, and begins update() with
 *  `if (this.getaway.tick(dt)) return;`. busy() must be true while `on`; dispose() calls dispose().
 *  At each stop hold the button for 2 s. On foot or by car. What makes it hard is the KIND; it follows from the name of the loot (table KINDS below):
 *  doors = a lookout walks round each stop with a red circle; hot = running makes noise and people near the stops hear it; phone = a partner names each
 *  stop only when the last one is done, and one of them is a trap; car = a getaway car waits at stop 1; swap = somebody follows until you change clothes at stop 1. */
import * as THREE from 'three';
import type { Game, Blip } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import { inst, type InstHandle } from '../render/SharedInst';
import { crowd, type Crowd } from '../render/PeopleKit';
import { randomLook } from '../entities/CharacterModel';
import { Outfits } from '../entities/Outfits';

export type Stop = [x: number, z: number, name: string];
export type GetawayKind = 'doors' | 'hot' | 'phone' | 'car' | 'swap';
const ALL: GetawayKind[] = ['doors', 'hot', 'phone', 'car', 'swap'];
/** loot -> kind, chosen so that two heists close to each other differ. A name that is not here gets a kind from its letters (always the same one) */
const KINDS: Record<string, GetawayKind> = {
  'antenna parts': 'doors', 'car': 'doors', 'cargo': 'car', 'cash bags': 'car', 'cash boxes': 'phone', 'chalk bag': 'swap',
  'claim papers': 'car', 'coin boxes': 'doors', 'coins': 'phone', 'copied keys': 'hot', 'copper': 'phone', 'crates': 'phone',
  'decoded message': 'doors', 'detonator': 'swap', 'disguise kits': 'car', 'film': 'hot', 'float keys': 'hot', 'frames': 'doors',
  'fruit crates': 'doors', 'fuses': 'doors', 'garage takings': 'hot', 'golf club': 'car', 'heirlooms': 'swap', 'hot chips': 'swap',
  'key ring': 'car', 'last parcel': 'phone', 'lift goods': 'car', 'lock parts': 'doors', 'locker box': 'phone', 'loot': 'hot',
  'maps': 'phone', 'museum lamps': 'phone', 'museum pieces': 'doors', 'neon transformers': 'hot', 'news tape': 'doors', 'painting': 'swap',
  'paintings': 'doors', 'parcels': 'car', 'pill boxes': 'swap', 'printing beds': 'hot', 'printing plates': 'hot', 'prisoner list': 'hot',
  'radio parts': 'swap', 'raincoats': 'swap', 'real jewels': 'phone', 'seed pods': 'hot', 'silver': 'swap', 'spray cans': 'phone',
  'stage jewels': 'car', 'star charts': 'hot', 'storm bottles': 'swap', 'swapped cargo': 'phone', 'tape': 'swap', 'ticket stubs': 'car',
  'toll bags': 'car', 'vault boxes': 'doors', 'vault money': 'hot', 'wallets': 'phone', 'wheels': 'swap', 'window goods': 'car',
  'auction crates': 'hot', 'diamonds': 'phone', 'envelopes': 'doors', 'convoy boxes': 'car', 'comics': 'swap', 'tower takings': 'doors',
  'seeds': 'phone', 'vault papers': 'hot', 'rigging': 'doors', 'beacon lenses': 'car', 'kites': 'swap', 'tow hooks': 'hot',
  'blimp cargo': 'phone', 'wine': 'car', 'film reels': 'swap', 'boat goods': 'swap', 'breakers': 'doors', 'crown': 'hot',
  'pool safes': 'phone', 'brass fittings': 'car', 'pearls': 'doors', 'till money': 'hot', 'fuel cans': 'phone', 'real frames': 'car',
  'light cells': 'swap', 'honey': 'doors', 'coral crowns': 'hot', 'wreck chests': 'phone', 'mirrors': 'car', 'cape lens': 'swap',
  'signal parts': 'doors', 'lifted safes': 'hot',
};
const ROUND_R = 8, SEE_R = 4, HOLD_S = 2, LOST_S = 5; // the lookout
const QUIET_R = 1.5, LOUD_R = 8;                      // hot: how far a witness hears you
const TRAP_D = 40, TRAP_S = 5, TRAP_R = 14, TRAP_LOST = 10; // phone
const CHASE_V = 5.2, CHASE_D = 24, CATCH_R = 1.8, CATCH_S = 8, CALM_S = 20; // swap: slower than a run, faster than a walk
const SFX = '/assets/audio/', UI = SFX + 'kenney-interface-sounds/', DIGI = SFX + 'kenney-digital-audio/';
const RULE: Record<GetawayKind, string> = {
  doors: 'Keep out of the red circles', hot: 'The bag rattles: walk past people, run where nobody is', phone: 'Your partner names one place at a time',
  car: 'A car with the keys in it waits at the first place', swap: 'Somebody follows you: change clothes at the first place',
};
const SOUND: Record<GetawayKind, string> = { doors: UI + 'bong_001.ogg', hot: UI + 'glass_004.ogg', phone: DIGI + 'twoTone1.ogg', car: SFX + 'kenney-impact-sounds/impactMetal_light_003.ogg', swap: SFX + 'kenney-impact-sounds/footstep_concrete_002.ogg' };

export class Getaway {
  on = false;
  readonly kind: GetawayKind;
  private i = 0; private left = 0; private t = 0; private calm = 0; private last = '';
  private ring: InstHandle; private reds: InstHandle[] = []; private beam: InstHandle;
  private hud: HTMLElement | null = null;
  private blip: Blip = { x: 0, z: 0, color: '#3cdc5a', size: 10 };
  private won: (() => void) | null = null; private lost: (() => void) | null = null;
  private noise = 0; private px = 0; private pz = 0;
  private folk: Crowd | null = null; private folkGroup: THREE.Group | null = null;
  private trap = -1; private boom = 0; private trapAt: Stop | null = null;
  private car: Vehicle | null = null;
  private trail: [number, number][] = []; private cx = 0; private cz = 0; private hidden = 0; private rest = 0; private dressed = false;

  /** seconds: for the whole route; heat: what the start of the getaway costs; kind: only when a plan wants a certain one */
  constructor(private game: Game, private stops: Stop[], private seconds: number, private what = 'loot', private heat = 60, o: { kind?: GetawayKind } = {}) {
    let h = 7; for (const c of what) h = (h * 31 + c.charCodeAt(0)) % 9973;
    this.kind = stops.length < 2 ? 'doors' : o.kind ?? KINDS[what] ?? ALL[h % ALL.length];
    const [x, z] = stops[0];
    this.ring = inst.add('ring', { x, y: 0.07, z, scale: 3, color: 0x3cdc5a, visible: false });
    for (let i = 0; i < (this.kind === 'hot' ? 3 : 1); i++) this.reds.push(inst.add('ring', { x, y: 0.08, z, scale: SEE_R, color: 0xff3b30, visible: false }));
    this.beam = inst.add('beam', { x, y: 0, z, scale: 1, sy: 24, color: 0x3cdc5a, visible: false });
  }

  start(won: () => void, lost: () => void) {
    if (this.on) return;
    this.dropCar();
    const p = this.game.player.position;
    this.on = true; this.i = 0; this.left = this.seconds; this.t = 0; this.calm = 0; this.won = won; this.lost = lost;
    this.noise = 0; this.px = p.x; this.pz = p.z; this.boom = 0; this.trapAt = null; this.trail = [[p.x, p.z]]; this.cx = p.x; this.cz = p.z; this.hidden = 0; this.rest = 4;
    this.trap = this.kind === 'phone' ? this.stops.length - 2 : -1;
    if (!this.hud && typeof document !== 'undefined') { this.hud = document.createElement('div'); this.hud.className = 'hud-chip'; this.hud.style.cssText = 'padding:6px 14px;border-radius:10px;background:rgba(10,14,22,.78);color:#fff;font:600 16px Rajdhani,sans-serif;'; this.game.hud.region('bc').appendChild(this.hud); }
    if (this.heat > 0) this.game.wanted?.addHeat?.(this.heat);
    if (this.kind === 'hot' || this.kind === 'swap') {
      this.folkGroup = new THREE.Group(); this.folkGroup.name = 'getaway-people'; this.game.gfx.scene.add(this.folkGroup);
      this.folk = crowd(this.kind === 'hot' ? 'casual' : 'business', this.reds.length, { owner: this.folkGroup, alert: this.kind === 'swap' });
    }
    if (this.kind === 'car') this.parkCar();
    this.sound(SOUND[this.kind]);
    this.game.hud.toast('NOW GET AWAY', this.kind === 'phone' ? `Your partner calls: take the ${this.what} to ${this.stops[0][2]} first` : `Bring the ${this.what} to ${this.stops.length} places. ${RULE[this.kind]}`);
  }

  /** true while the getaway runs: the heist itself must do nothing then */
  tick(dt: number): boolean {
    if (!this.on) return false;
    this.t += dt; this.left -= dt; this.calm = Math.max(0, this.calm - dt);
    if (this.game.dead || this.left <= 0) { const f = this.lost; this.stop(); f?.(); return true; }
    const p = this.game.player.position, speed = Math.min(40, Math.hypot(p.x - this.px, p.z - this.pz) / Math.max(dt, 0.001)); this.px = p.x; this.pz = p.z;
    let hint = '';
    if (this.kind === 'phone') hint = this.phone(dt, p, speed);
    const [x, z, name] = this.stops[this.i], y = this.game.city.heightAt(x, z), d = Math.hypot(p.x - x, p.z - z);
    this.ring.set(x, y + 0.07, z, 3); this.ring.setVisible(true); this.beam.setTRS(x, y, z, 1, 24, 1); this.beam.setVisible(d > 25);
    this.blip.x = x; this.blip.z = z; this.game.frameBlips.push(this.blip);
    if (this.kind === 'doors' || (this.kind === 'car' && this.i > 0)) hint = this.lookout(p, x, z, d);
    else if (this.kind === 'hot') hint = this.listeners(dt, p, speed, x, z, d);
    else if (this.kind === 'swap') hint = this.follower(dt, p, x, z, d);
    if (this.kind === 'car') hint = this.offerCar(p) || hint;
    if (d < 3.5) (this.game as any).interact?.offer({ id: 'getaway-stop', x, y: y + 1, z, r: 4, priority: 9, hold: HOLD_S, vehicleOk: true, label: this.kind === 'swap' && this.i === 0 ? `Change clothes at ${name} - 1/${this.stops.length}` : `Hide the ${this.what} at ${name} - ${this.i + 1}/${this.stops.length}`, act: () => this.reached() });
    this.say(`GETAWAY ${this.i + 1}/${this.stops.length} - ${Math.max(0, Math.ceil(this.left))}s - bring the ${this.what} to ${name}, ${Math.round(d)} m${hint ? ' - ' + hint : ''}`);
    return true;
  }

  // ---- the kinds: each returns the words that the player needs now
  private lookout(p: THREE.Vector3, x: number, z: number, d: number): string {
    const a = this.t * 0.22, lx = x + Math.cos(a) * ROUND_R, lz = z + Math.sin(a) * ROUND_R;
    this.red(0, lx, lz, SEE_R);
    if (this.calm <= 0 && Math.hypot(p.x - lx, p.z - lz) < SEE_R) this.punish('THE LOOKOUT SAW YOU', LOST_S, 'wait until the red circle has passed');
    return d < 25 ? 'keep out of the red circle' : '';
  }

  private listeners(dt: number, p: THREE.Vector3, speed: number, x: number, z: number, d: number): string {
    const loud = speed > (this.game.player.vehicle ? 9 : 4.6);
    this.noise = Math.max(0, Math.min(1, this.noise + (loud ? 1.2 : -0.9) * dt));
    const [ux, uz] = this.along(x, z), r = QUIET_R + (LOUD_R - QUIET_R) * this.noise; let near = 99;
    [-13, 9, 17].forEach((s, i) => {
      const w = s + Math.sin(this.t * 0.35 + i * 2) * 1.5, wx = x + ux * w, wz = z + uz * w, q = Math.hypot(p.x - wx, p.z - wz); near = Math.min(near, q);
      this.red(i, wx, wz, r); this.folk?.setAt(i, wx, this.game.city.heightAt(wx, wz), wz, q < LOUD_R + 4 ? Math.atan2(p.x - wx, p.z - wz) : Math.atan2(ux, uz) + i * 2);
      if (this.calm <= 0 && this.noise > 0.5 && q < r) this.punish('THEY HEARD THE BAG', LOST_S, 'walk when people are near', 20);
    });
    return near < 18 ? (loud ? 'TOO LOUD: walk past the people' : 'quiet, good: keep walking') : d < 45 ? 'people ahead' : 'nobody here: run';
  }

  private phone(dt: number, p: THREE.Vector3, speed: number): string {
    if (this.i === this.trap && this.boom <= 0) {
      const s = this.stops[this.i], d = Math.hypot(p.x - s[0], p.z - s[1]);
      if (d < Math.max(TRAP_D, Math.min(70, speed * 5))) { // told in time: turn round, the next place is the right one
        this.trapAt = s; this.boom = TRAP_S; this.i++; this.sound(DIGI + 'lowThreeTone.ogg');
        this.game.hud.toast('IT IS A TRAP', `Your partner: police at ${s[2]} in ${TRAP_S} seconds! Stay away, go to ${this.stops[this.i][2]}`);
      }
    }
    if (!this.trapAt) return this.i < this.stops.length - 1 ? 'the next place is named when this one is done' : '';
    this.red(0, this.trapAt[0], this.trapAt[1], TRAP_R);
    if (this.boom > 0) {
      this.boom -= dt;
      if (this.boom <= 0) {
        this.boom = 0; const near = Math.hypot(p.x - this.trapAt[0], p.z - this.trapAt[1]) < TRAP_R; this.sound(DIGI + 'zapThreeToneDown.ogg');
        if (near) this.punish('IN THE TRAP', TRAP_LOST, 'you should have turned round', 60); else this.game.hud.toast('TRAP MISSED', 'They found an empty street');
        this.trapAt = null; this.trap = -1; this.reds[0].setVisible(false); return '';
      }
      return `TRAP at ${this.trapAt[2]}: police in ${Math.ceil(this.boom)}`;
    }
    return '';
  }

  private follower(dt: number, p: THREE.Vector3, x: number, z: number, d: number): string {
    const city = this.game.city; this.hidden = Math.max(0, this.hidden - dt); this.rest = Math.max(0, this.rest - dt);
    if (this.hidden > 0) { this.folk?.setVisible(0, false); this.reds[0].setVisible(false); if (this.hidden <= dt) this.wait(x, z); return `new clothes: nobody follows for ${Math.ceil(this.hidden)}s`; }
    const wait = this.i > 0, v = wait ? 2.4 : CHASE_V; let tx = p.x, tz = p.z, go = this.rest <= 0;
    if (wait) go = go && d < 22; // he stands on the other side of the place and comes when he sees you
    else { // he walks in your footsteps, so never through a house
      const l = this.trail.at(-1)!; if (Math.hypot(p.x - l[0], p.z - l[1]) > 1.5) this.trail.push([p.x, p.z]);
      while (this.trail.length > 1 && Math.hypot(this.trail[0][0] - this.cx, this.trail[0][1] - this.cz) < 1) this.trail.shift();
      [tx, tz] = this.trail[0];
    }
    const g = Math.hypot(tx - this.cx, tz - this.cz), s = go ? Math.min(g, v * dt) : 0;
    if (g > 0.01) { this.cx += (tx - this.cx) / g * s; this.cz += (tz - this.cz) / g * s; }
    this.red(0, this.cx, this.cz, CATCH_R); this.folk?.setAt(0, this.cx, city.heightAt(this.cx, this.cz), this.cz, Math.atan2(tx - this.cx, tz - this.cz), s / Math.max(dt, 0.001));
    const gap = Math.hypot(p.x - this.cx, p.z - this.cz);
    if (go && gap < CATCH_R) { this.rest = 6; this.calm = 0; this.punish('HE HAS YOUR SLEEVE', CATCH_S, 'you tore loose, he needs 6 seconds to get up'); }
    return wait ? (d < 30 ? 'he waits on the other side: lead him away, then run back' : '') : `the follower is ${Math.round(gap)} m behind`;
  }
  /** the follower comes from the other side: he stands beyond the next place */
  private wait(x: number, z: number) {
    const [ux, uz] = this.along(x, z), p = this.game.player.position, s = (p.x - x) * ux + (p.z - z) * uz > 0 ? -1 : 1;
    this.cx = x + ux * s * 15; this.cz = z + uz * s * 15; this.rest = 0; this.sound(SOUND.swap);
    this.game.hud.toast('HE IS BACK', `He waits on the other side of ${this.stops[this.i][2]}`);
  }

  private offerCar(p: THREE.Vector3): string {
    const c = this.car; if (!c || c.destroyed) return ''; const q = c.position;
    if (this.i > 0 && !this.game.player.vehicle && Math.hypot(p.x - q.x, p.z - q.z) < 7) (this.game as any).interact?.offer({ id: 'getaway-car', x: q.x, y: q.y, z: q.z, r: 7, priority: 8, label: 'Take the getaway car', act: () => this.getIn() });
    return this.i > 0 && !this.game.player.vehicle ? 'the getaway car is faster' : '';
  }
  private getIn() {
    if (!this.on || !this.car || this.car.destroyed || this.game.player.vehicle) return;
    try { this.car.input.handbrake = false; this.game.player.enter(this.car); this.game.bus.emit('playerEnterVehicle', { vehicle: this.car }); } catch { /* on foot is fine */ }
  }
  /** in the parking bay at the kerb beside stop 1, never in a lane */
  private parkCar() {
    const [x, z] = this.stops[0], [ux, uz, ox, oz] = this.along(x, z); let k = 0;
    const at = (s: number) => new THREE.Vector3(ox + ux * s, 0, oz + uz * s);
    for (const s of [0, 7, -7, 14]) { k = s; const q = at(s); if (!this.game.vehicles.some((v) => !v.destroyed && Math.hypot(v.position.x - q.x, v.position.z - q.z) < 5.5)) break; }
    const q = at(k); q.y = this.game.city.heightAt(q.x, q.z) + 0.9;
    try { this.car = this.game.spawnVehicle('sedan', q, Math.atan2(ux, uz), 0x2f3a45); this.car.input.handbrake = true; } catch { this.car = null; }
  }
  private dropCar() { const c = this.car; if (!c) return; if (this.game.player.vehicle === c) return; this.car = null; if (!c.destroyed) try { this.game.removeVehicle(c); } catch { /* gone */ } }

  /** direction of the street beside a stop (as the traffic on that side drives), and the parking bay there */
  private along(x: number, z: number): [number, number, number, number] {
    if (Math.max(Math.abs(x), Math.abs(z)) > 510) return [1, 0, x, z + 5]; // no streets out there
    const lx = Math.round(x / 82) * 82, lz = Math.round(z / 82) * 82, dx = x - lx, dz = z - lz;
    return Math.abs(dx) <= Math.abs(dz) ? [0, dx > 0 ? -1 : 1, lx + Math.sign(dx || 1) * 6.5, z] : [dz > 0 ? 1 : -1, 0, x, lz + Math.sign(dz || 1) * 6.5];
  }

  private punish(big: string, s: number, small: string, heat = 0) {
    this.calm = 4; this.left -= s; if (heat) this.game.wanted?.addHeat?.(heat);
    this.sound(UI + 'error_004.ogg'); this.game.hud.toast(big, `${s} seconds lost - ${small}`);
  }
  private red(i: number, x: number, z: number, r: number) { this.reds[i]?.set(x, this.game.city.heightAt(x, z) + 0.08, z, r); this.reds[i]?.setVisible(true); }
  private sound(url: string) { try { (this.game as any).audio?.play(url, { volume: 0.5 }); } catch { /* optional */ } }

  private reached() {
    if (!this.on) return;
    this.i++;
    if (this.i >= this.stops.length) { const f = this.won; this.stop(); f?.(); return; }
    const next = this.stops[this.i][2];
    if (this.kind === 'swap' && this.i === 1) {
      this.hidden = CALM_S; this.sound(SFX + 'kenney-impact-sounds/footstep_carpet_001.ogg');
      this.dressed = true; try { this.game.player.applyLook(randomLook('casual', false)); } catch { /* as you were */ }
      this.game.hud.toast('NEW CLOTHES', `Nobody knows you for ${CALM_S} seconds - now to ${next}`);
    } else if (this.kind === 'phone') { this.sound(SOUND.phone); this.game.hud.toast('YOUR PARTNER CALLS', `Good. Now to ${next}`); }
    else if (this.kind === 'car' && this.i === 1 && this.car) { this.sound(SOUND.car); this.game.hud.toast('THE KEYS ARE IN IT', `The car at the kerb is yours - ${this.stops.length - 1} to go`); }
    else { this.sound(UI + 'confirmation_001.ogg'); this.game.hud.toast('PART OF IT IS SAFE', `${this.stops.length - this.i} to go`); }
  }
  private say(s: string) { if (!this.hud || s === this.last) return; this.last = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none'; }
  stop() {
    this.on = false; this.won = this.lost = null; this.trapAt = null; this.trail.length = 0; this.say('');
    for (const h of [this.ring, this.beam, ...this.reds]) h.setVisible(false);
    this.folk?.dispose(); this.folk = null; this.folkGroup?.removeFromParent(); this.folkGroup = null;
    if (this.dressed) { this.dressed = false; try { this.game.player.applyLook(Outfits.look(Outfits.load())); } catch { /* as you were */ } }
    this.dropCar(); // the car you sit in stays yours
  }
  dispose() { this.stop(); this.car = null; for (const h of [this.ring, this.beam, ...this.reds]) h.remove(); this.hud?.remove(); this.hud = null; }
}

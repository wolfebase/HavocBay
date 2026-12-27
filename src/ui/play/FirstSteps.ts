import * as THREE from 'three';
import type { Game } from '../../core/Game';
import { IS_TOUCH } from '../../core/Tier';
import { START, START_YAW, fromStart } from '../../core/Start';
import { PAD, padSymbol } from '../../core/PadMap';

/** One goal line for a brand-new player (#hb-first, top centre): how to look, how to move, then the way to the first job, then how to take it.
 *  The first-visit rules end once a mission is done or after SHOW_S seconds of play. The line itself goes on
 *  after each of the first GUIDE_JOBS jobs with the way to the next one; out of the way while a job runs. */
const KEY = 'hb.first';
const SHOW_S = 300;
const GUIDE_JOBS = 5;   // after this many jobs the player knows the map
const GUIDE_S = 240;    // how long the way to a job stays up

const take = () => (PAD.on ? `Hold ${padSymbol('KeyE')} to take the job` : IS_TOUCH ? 'Hold the button below to take the job' : 'Hold E to take the job');

export class FirstSteps {
  readonly el = document.createElement('div');
  private over = false;
  private back = false; // was here before this visit
  private t = 0;
  private tick = 0;
  private walked = 0;
  private lx = NaN; private lz = NaN;
  private gps = false;
  private look = 0; private yaw = NaN; private lookT = 0;
  private car = false;
  private doneN = -1; private guideT = 0; private goal = '';
  private text = '';
  private aimId = '';
  private aim: { x: number; z: number } | null = null; // the yellow arrow with the metres, as in a job

  constructor(private game: Game) {
    this.el.id = 'hb-first';
    (game as any).firstSteps = this;
    try { this.over = this.back = localStorage.getItem(KEY) === '1'; } catch { /* private mode: shown again next visit */ }
  }

  private finish() {
    this.over = true; this.set('');
    try { localStorage.setItem(KEY, '1'); } catch { /* ignore */ }
  }

  private set(s: string) {
    if (!s && this.aim) { this.aim = null; (this.game as any).missions?.hud?.pointAt(null); }
    if (s === this.text) return;
    this.text = s; this.el.textContent = s;
    this.el.classList.toggle('on', !!s);
  }

  /** the way to the next job: starts as soon as the payout card is gone (or when the first visit ran out of time without a job) */
  private guide(ms: any, n: number) {
    if (n !== this.doneN) { this.guideT = this.doneN < 0 && n ? 1e9 : 0; this.doneN = n; } // a returning player finds their own way
    const g = this.game as any, p = this.game.player;
    if (g.hud?.calm?.paying) { this.set(''); return; }
    this.guideT += 0.25;
    if (this.guideT > GUIDE_S || n > GUIDE_JOBS || ms.retryDef) { this.set(''); return; }
    const x = p.position.x, z = p.position.z;
    let next: any = null, bd = 1e9;
    for (const d of ms.available?.() ?? []) {
      if (!ms.announce(d)) continue;
      const m = Math.hypot(d.giver.x - x, d.giver.z - z) + (d.contact === 'vex' ? 0 : 400); // Vex's line first: it teaches the game
      if (d.id === this.goal) { next = d; break; }
      if (m < bd) { bd = m; next = d; }
    }
    if (!next) { this.set(''); return; }
    if (next.id !== this.goal) { this.goal = next.id; if (!g.waypoint || g.waypoint.auto) g.waypoint = { x: next.giver.x, z: next.giver.z, auto: true }; }
    const m = Math.hypot(x - next.giver.x, z - next.giver.z);
    this.aim = g.wanted?.level > 0 ? null : next.giver; this.aimId = next.id;
    this.set(g.wanted?.level > 0 ? `Lose the cops, then: ${next.title}` : m < 3.4 ? take() : `Next job: ${next.title}, ${Math.round(m)} m`);
  }

  /** a car of their own at the kerb beside the Start Corner, on the first visit */
  private parkCar(x: number, z: number) {
    if (Math.hypot(x - START.x, z - START.z) > 12) return;
    for (const ahead of [6, 12, -4, 18]) {
      const c = fromStart(ahead, 3.75); // the kerb is on the player's left, the lane goes the way they look
      if (this.game.vehicles.some((v) => Math.hypot(v.position.x - c.x, v.position.z - c.z) < 6)) continue;
      const v = this.game.spawnVehicle('muscle', new THREE.Vector3(c.x, 0.9, c.z), START_YAW + Math.PI);
      v.input.handbrake = true;
      return;
    }
  }

  /** a first visit that has not finished a job yet (at most SHOW_S seconds of play); police and others may go easy on them */
  get newcomer() { return !this.over; }

  /** the first SHOW_S seconds of play of the first visit, also after a job is done: activities do not announce themselves */
  get early() { return !this.back && this.t < SHOW_S; }

  /** the goal line is up: the HUD keeps feature invitations away meanwhile */
  get active() { return !!this.text; }

  /** dt: real seconds; playing: the plain play HUD is up (no menu, phone, map or death screen) */
  update(dt: number, playing: boolean) {
    if (!playing) return;
    const ar = (this.game as any).missions; if (this.aim && ar && !ar.run) ar.hud.pointAt(this.aim, undefined, 4);
    if (ar) ar.goal = this.aim ? this.aimId : '';
    this.t += dt; this.tick -= dt;
    if (this.tick > 0) return;
    this.tick = 0.25;
    const g = this.game as any, ms = g.missions, p = this.game.player;
    if (!ms) return;
    if (ms.run) { this.goal = ''; this.aim = null; this.set(''); return; }
    const n = ms.progress?.done?.size ?? 0;
    if (!this.over && !n) this.doneN = 0; // seen before the first job: its payout then counts as new, not as a returning player
    if (!this.over && (n || this.t > SHOW_S)) this.finish();
    if (this.over) { this.guide(ms, n); return; }
    const x = p.position.x, z = p.position.z;
    if (!Number.isNaN(this.lx)) { const d = Math.hypot(x - this.lx, z - this.lz); if (d < 15) this.walked += d; }
    this.lx = x; this.lz = z;
    if (!this.car) { this.car = true; this.parkCar(x, z); }
    if (!Number.isNaN(this.yaw)) this.look += Math.abs(Math.atan2(Math.sin(g.camYaw - this.yaw), Math.cos(g.camYaw - this.yaw)));
    this.yaw = g.camYaw; this.lookT += 0.25;
    if (this.look < 0.6 && this.walked < 6 && this.lookT < 12) { this.set(PAD.on ? 'Right stick: look around' : IS_TOUCH ? 'Drag on the right to look around' : 'Move the mouse to look around'); return; }
    if (this.walked < 6) { this.set(PAD.on ? 'Left stick: walk' : IS_TOUCH ? 'Drag on the left to walk' : 'Walk with W A S D'); return; }
    const first = ms.available?.()?.find((d: any) => d.kind !== 'trial');
    if (!first) { this.set(''); return; }
    if (!this.gps) { this.gps = true; if (!g.waypoint) g.waypoint = { x: first.giver.x, z: first.giver.z, auto: true }; }
    this.aim = g.wanted?.level > 0 ? null : first.giver; this.aimId = first.id;
    if (!this.aim) { ms.hud.pointAt(null); this.set('Lose the cops, then take your first job'); return; }
    const m = Math.hypot(x - first.giver.x, z - first.giver.z);
    this.set(m < 3.4 ? take() : `First job: ${p.vehicle ? 'drive to' : 'walk into'} the pink beacon, ${Math.round(m)} m`);
  }
}

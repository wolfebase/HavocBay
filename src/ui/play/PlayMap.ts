// Play-HUD minimap: a round, rotating map drawn into a small canvas. Redrawn at 12-30 Hz (slower on phones and on
// foot); between redraws the canvas is CSS-rotated by the camera yaw delta (compositor only, no layout).
import type { Blip, Game } from '../../core/Game';
import { City } from '../../world/City';
import { MAP_H, MAP_HALF, getMapLayers } from '../MapTerrain';
import { HB } from './tokens';

/** what the small map shows besides jobs, police, shops and people: the nearest few. Everything is on the big map. */
const MAX_DOTS = 12, DOT_R = 330;
/** other players and the police (heli, roadblocks) push these colours */
const ALWAYS = new Set(['#ffffff', '#fff', '#3377ff', '#ff3344']);

export class PlayMap {
  private near: Blip[] = [];
  private nearD = new Float64Array(MAX_DOTS);
  readonly el: HTMLDivElement;
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private size = 0;
  private acc = 1;
  private yaw0: number | null = null;
  private lastRot = '';
  private lastCss = 0;
  private cssSize = 100;
  private lastN = '';
  private yawCss = NaN;
  private redrawn = false;
  private zoom = 1;

  constructor(private game: Game, private mobile: boolean) {
    this.el = document.createElement('div');
    this.el.id = 'hb-map';
    this.canvas = document.createElement('canvas');
    this.el.appendChild(this.canvas);
    const n = document.createElement('i'); n.className = 'hb-map-n'; n.textContent = 'N';
    this.el.appendChild(n);
    this.north = n;
    this.ctx = this.canvas.getContext('2d', { alpha: false })!;
  }
  private north: HTMLElement;

  /** CSS size changes only on resize; read it at most once a second (no layout read per frame). */
  private fit(now: number) {
    if (now - this.lastCss < 1000 && this.size) return;
    this.lastCss = now;
    const css = this.el.clientWidth || 100;
    this.cssSize = css;
    const px = Math.round(css * Math.min(devicePixelRatio || 1, this.mobile ? 2 : 2.5));
    if (px !== this.size && px > 0) { this.size = px; this.canvas.width = px; this.canvas.height = px; this.yaw0 = null; }
  }

  update(dt: number, now: number) {
    this.fit(now);
    const g = this.game, v = g.player.vehicle;
    const slow = !v && (g.player.moveSpeed ?? 0) < 3;
    const hz = this.mobile ? (slow ? 8 : 15) : (slow ? 15 : 30);
    this.acc += dt;
    if (this.acc >= 1 / hz || this.yaw0 === null) { this.acc = 0; this.yaw0 = g.camYaw; this.draw(); this.redrawn = true; }
    if (g.camYaw === this.yawCss && !this.redrawn) return; // camera did not turn: nothing to write (no strings built)
    this.yawCss = g.camYaw; this.redrawn = false;
    const d = g.camYaw - (this.yaw0 as number);
    const rot = `rotate(${d.toFixed(3)}rad)`;
    if (rot !== this.lastRot) { this.lastRot = rot; this.canvas.style.transform = rot; }
    // north marker on the rim (crisp DOM text), follows the live camera yaw
    const r = this.cssSize * 0.39, h = this.cssSize / 2;
    const nt = `translate(-50%,-50%) translate(${(h + Math.sin(g.camYaw) * r).toFixed(1)}px,${(h - Math.cos(g.camYaw) * r).toFixed(1)}px)`;
    if (nt !== this.lastN) { this.lastN = nt; this.north.style.transform = nt; }
  }

  private dot(x: number, z: number, r: number, color: string) { const c = this.ctx; c.fillStyle = color; c.beginPath(); c.arc(x, z, r, 0, 7); c.fill(); }

  /** keeps the MAX_DOTS nearest of all lists in `near`, sorted by distance */
  private pickNear(list: Blip[], px: number, pz: number) {
    const N = this.near, D = this.nearD;
    for (const b of list) {
      if (b.job || ALWAYS.has(b.color) || (b.size ?? 0) > 60) continue; // (areas are no dots: the search circle has its own drawing)
      const d = (b.x - px) ** 2 + (b.z - pz) ** 2;
      if (!(d < DOT_R * DOT_R) || (N.length === MAX_DOTS && d >= D[MAX_DOTS - 1])) continue;
      let i = N.length < MAX_DOTS ? N.length : MAX_DOTS - 1;
      while (i > 0 && D[i - 1] > d) { D[i] = D[i - 1]; N[i] = N[i - 1]; i--; }
      D[i] = d; N[i] = b;
    }
  }

  private draw() {
    const c = this.ctx, g = this.game, S = this.size;
    if (!S) return;
    const px = g.player.position.x, pz = g.player.position.z, yaw = g.camYaw;
    // while they search, the map draws back until the edge of the circle is on it (at five stars it is 300 m away)
    const ci = (g as any).pursuit?.circle, base = (S / 230) * (g.player.vehicle ? 0.34 : 0.46);
    const fit = ci?.on ? Math.max(0.55, Math.min(1, (S * 0.45) / (Math.abs(ci.r - Math.hypot(px - ci.x, pz - ci.z)) + 60) / base)) : 1;
    this.zoom += (fit - this.zoom) * 0.15;
    const scale = base * this.zoom;
    c.fillStyle = '#0b2236';
    c.fillRect(0, 0, S, S);
    c.save();
    c.translate(S / 2, S / 2);
    c.rotate(yaw);
    c.scale(scale, scale);
    c.translate(-px, -pz);
    const E = City.EXTENT, P = City.PITCH;
    const L = getMapLayers(g.city);
    c.imageSmoothingEnabled = true;
    c.globalAlpha = 0.85;
    c.drawImage(L.terrain, -MAP_HALF, -MAP_HALF, 2 * MAP_HALF, MAP_H);
    c.globalAlpha = 1;
    c.fillStyle = '#4a515b'; c.fillRect(-E - 12, -E - 12, 2 * E + 24, 2 * E + 24);
    c.drawImage(L.roads, -MAP_HALF, -MAP_HALF, 2 * MAP_HALF, MAP_H);
    c.fillStyle = '#1e242c';
    const span = 260 / this.zoom;
    const i0 = Math.max(-City.HALF, Math.floor((px - span) / P)), i1 = Math.min(City.HALF - 1, Math.floor((px + span) / P));
    const j0 = Math.max(-City.HALF, Math.floor((pz - span) / P)), j1 = Math.min(City.HALF - 1, Math.floor((pz + span) / P));
    for (let i = i0; i <= i1; i++) for (let j = j0; j <= j1; j++) c.fillRect(i * P + City.ROAD / 2, j * P + City.ROAD / 2, City.BLOCK, City.BLOCK);
    const G = g as any, sc = G.pursuit?.circle;
    if (sc?.on) { // where they search: blue while the player is inside, green once out of it. For newcomers too
      c.beginPath(); c.arc(sc.x, sc.z, sc.r, 0, 7);
      c.fillStyle = sc.out ? 'rgba(62,224,143,.16)' : 'rgba(90,169,255,.26)'; c.fill();
      c.lineWidth = 3 * (S / 110) / scale; c.strokeStyle = HB.ink; c.stroke();
      c.lineWidth = 1.8 * (S / 110) / scale; c.strokeStyle = sc.out ? HB.good : '#9fd0ff'; c.stroke();
    }
    const blink = Math.floor(performance.now() / 250) % 2 === 1;
    for (const v of g.vehicles) {
      if (v === g.player.vehicle || v.kind !== 'police') continue; // only cops: civilian traffic is noise on a small map
      c.fillStyle = v.siren && blink ? HB.danger : HB.info;
      c.fillRect(v.position.x - 5, v.position.z - 5, 10, 10);
    }
    if (g.wanted?.level > 0) for (const u of g.wanted.units) if (u.sees && !u.car.destroyed) { c.beginPath(); c.arc(u.car.position.x, u.car.position.z, 13, 0, 7); c.lineWidth = 4; c.strokeStyle = HB.danger; c.stroke(); } // a red ring: this one sees you
    for (const s of G.shops?.shops ?? []) this.dot(s.x, s.z, 9, '#22e6d9');
    // a new player: only the job, the shops, the police and people. Later also the nearest dozen of the rest.
    if (!G.firstSteps?.newcomer) {
      this.near.length = 0;
      this.pickNear(g.blips, px, pz); this.pickNear(g.frameBlips, px, pz);
      for (const b of this.near) this.dot(b.x, b.z, Math.min(9, b.size ?? 8), b.color);
    }
    // jobs and people last, on top: ringed so they stand out
    for (const b of g.frameBlips) if (b.job || ALWAYS.has(b.color)) { this.dot(b.x, b.z, b.job ? 11 : b.size ?? 8, b.color); c.strokeStyle = HB.ink; c.lineWidth = 3; c.stroke(); }
    // whoever is phoning the police about the player: a red dot in a white ring that beats. For newcomers too
    const wi = G.witnesses?.witnesses; if (wi?.length) { const k = S / 110 / scale, R = 4.6 * k * (1 + 0.22 * Math.sin(g.time * 7)); for (const w of wi) { const q = w.ped.position; this.dot(q.x, q.z, R + 2.6 * k, HB.ink); this.dot(q.x, q.z, R + 1.6 * k, '#ffffff'); this.dot(q.x, q.z, R, '#ff2f45'); } }
    c.restore();
    // player arrow (centre)
    const pf = g.player.vehicle ? g.player.vehicle.yaw : g.player.facing;
    const k = S / 110;
    c.save();
    c.translate(S / 2, S / 2);
    c.rotate(yaw - pf + Math.PI);
    c.fillStyle = HB.accent; c.strokeStyle = HB.ink; c.lineWidth = 1.6 * k;
    c.beginPath(); c.moveTo(0, -7 * k); c.lineTo(5 * k, 6 * k); c.lineTo(0, 3 * k); c.lineTo(-5 * k, 6 * k); c.closePath(); c.fill(); c.stroke();
    c.restore();
  }
}

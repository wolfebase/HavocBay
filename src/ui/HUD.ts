import type { Game } from '../core/Game';
import { City } from '../world/City';
import { MAP_H, MAP_HALF, getMapLayers } from './MapTerrain';

import { HudArbiter, isInternal } from './HudArbiter';
import { LocalModelPanel } from './LocalModelPanel';
import { setAttr, setClass, setDisplay, setHtml, setStyle, setText } from './dom';

const elCache = new Map<string, HTMLElement>();
const el = (id: string) => { let e = elCache.get(id); if (!e) { e = document.getElementById(id)!; if (e) elCache.set(id, e); } return e; };

export type HudMode = 'play' | 'dead' | 'menu' | 'map' | 'phone' | 'cinematic';
export type RegionName = 'tl' | 'tc' | 'tr' | 'rm' | 'br' | 'bl' | 'bc';
type FeedState = 'auto' | 'full' | 'compact' | 'hidden';
type Ctx = 'foot' | 'aim' | 'drive' | 'fly' | 'boat' | 'bike' | 'plane' | 'chute';

/** Element id (created by any system) -> region (or sub-container id) it is moved into on first sight. */
const ADOPT: [string, string][] = [
  ['devfeed', 'tl'],
  ['autopilot', 'tc'], ['mh-obj', 'tc'], ['mh-aband', 'tc'], ['street-race', 'tc'], ['bounty', 'tc'], ['taxi-job', 'tc'], ['radio-widget', 'tc'], ['toast', 'tc'],
  ['hud-tr', 'tr'],
  ['stunts', 'rm'], ['ticker-filter', 'rm'], ['ticker', 'rm'],
  ['weapon-hud', 'br'], ['heli-hud', 'br'], ['craft-hud', 'br'], ['speedo', 'br'],
  ['challenge-tags', 'chips'], ['unique-jumps-counter', 'chips'],
  ['hint-card', 'bc'], ['garage-panel', 'bc'], ['shop-hint', 'bc'], ['prompt', 'bc'], ['heli-prompt', 'bc'], ['craft-prompt', 'bc'], ['mh-offer', 'bc'], ['mh-cap', 'bc'], ['dialogue-card', 'bc'], ['controls', 'bc'],
];
/** These collapse out of the flow (after their fade) when fully transparent, so stacks have no phantom gaps. */
const COLLAPSE = new Set(['mh-obj', 'mh-aband', 'street-race', 'bounty', 'taxi-job', 'radio-widget', 'toast', 'stunts', 'ticker', 'hint-card', 'garage-panel',
  'shop-hint', 'prompt', 'heli-prompt', 'craft-prompt', 'mh-offer', 'mh-cap', 'challenge-tags']);

const OWN_IDS = new Set(ADOPT.map((a) => a[0]));

const kb = (k: string, t: string) => `<span><b>${k}</b>${t}</span>`;
const CTX: Record<Ctx, string[]> = {
  foot: [kb('WASD', 'Move'), kb('Shift', 'Sprint'), kb('Space', 'Jump'), kb('F', 'Enter'), kb('RMB', 'Aim'), kb('LMB', 'Fire'), kb('G', 'Grenade'), kb('Hold Q', 'Weapon wheel'), kb('V', 'Kick'), kb('1-6', 'Weapons'), kb('R', 'Reload')],
  aim: [kb('WASD', 'Move'), kb('LMB', 'Fire'), kb('RMB', 'Hold to aim'), kb('R', 'Reload'), kb('G', 'Grenade'), kb('1-6', 'Weapons'), kb('Hold Q', 'Weapon wheel'), kb('V', 'Kick')],
  drive: [kb('W/S/A/D', 'Drive'), kb('Space', 'Handbrake'), kb('Shift', 'Nitro'), kb('H', 'Horn'), kb('Q/E', 'Radio'), kb('F', 'Exit')],
  fly: [kb('W/S/A/D', 'Fly'), kb('Space', 'Climb'), kb('C', 'Descend'), kb('Shift', 'Boost'), kb('F', 'Exit')],
  plane: [kb('W/S', 'Throttle'), kb('↑/↓ · mouse', 'Pitch'), kb('A/D', 'Bank'), kb('←/→', 'Roll'), kb('Q/E', 'Rudder'), kb('Space', 'Brake'), kb('Shift', 'Boost'), kb('LMB', 'Cannon (Arrow)'), kb('F', 'Exit / bail')],
  chute: [kb('WASD', 'Drift / steer'), kb('Space', 'Open parachute'), kb('S', 'Flare')],
  boat: [kb('W/S', 'Throttle'), kb('A/D', 'Rudder'), kb('Space', 'Brake'), kb('Shift', 'Boost'), kb('F', 'Leave')],
  bike: [kb('W/S', 'Throttle / brake'), kb('A/D', 'Steer'), kb('Space', 'Brake'), kb('R', 'Stand up'), kb('F', 'Dismount')],
};
const GLOBAL = [kb('Tab', 'Map'), kb('↑ / Z', 'Phone'), kb('O', 'Weather'), kb('T', 'Time-lapse'), kb('Esc', 'Pause'), kb('F2', 'Autopilot'), kb('F3', 'Feed'), kb('F1', 'Show controls')].join('');

const ARC = (r: number) => {
  const a0 = (150 * Math.PI) / 180, a1 = (390 * Math.PI) / 180;
  const p = (a: number) => `${(100 + r * Math.cos(a)).toFixed(2)} ${(100 + r * Math.sin(a)).toFixed(2)}`;
  return `M ${p(a0)} A ${r} ${r} 0 1 1 ${p(a1)}`;
};

/** DOM HUD: layout regions (tl/tc/tr/rm/br/bl/bc), cash, wanted, clock, gauge speedo, minimap, prompts, toasts, controls strip and the live DEV FEED. */
export class HUD {
  private map: CanvasRenderingContext2D;
  private toastTimer = 0;
  private fpsAcc = 0;
  private fpsN = 0;
  private lastDistrict = '';
  private regions = {} as Record<RegionName, HTMLElement>;
  private chips!: HTMLElement;
  private arbiter!: HudArbiter;
  private mode: HudMode = 'play';
  private adopted = new Set<string>();
  private scanT = 0;
  private hideAt = new Map<string, number>();
  // dev feed
  private feedState: FeedState = 'auto';
  private lmp: LocalModelPanel;
  private expandUntil = performance.now() + 20000;
  // gauge
  private rpm = 0;
  private gaugeRefs!: { rev: SVGPathElement; nit: SVGPathElement; num: SVGTextElement; gear: SVGTextElement; dmg: SVGRectElement; dmgl: SVGTextElement };
  private lastSpeed = -1;
  // controls strip
  private ctx: Ctx | '' = '';
  private ctxAt = 0;
  private f1 = false;
  private lastHp = 100;
  private mapAcc = 0;
  private mapYaw: number | null = null;
  private mapCanvas!: HTMLCanvasElement;
  private stSig = ''; private stAt = 0; private chSig = ''; private chAt = 0;

  constructor(private game: Game) {
    el('ui').innerHTML = `
      <div class="rg" id="rg-tl"><div id="devfeed"></div></div>
      <div class="rg" id="rg-tc"><div class="panel" id="autopilot">● AUTOPILOT DEMO — press any key to take over</div><div class="panel" id="toast" style="opacity:0"></div></div>
      <div class="rg" id="rg-tr"><div class="panel" id="hud-tr">
        <div id="cash">$0</div><div id="stars"></div><div id="clockrow"><div id="clock"></div><div id="district"></div></div><div id="elev"></div>
        <div id="bars"><div class="bar" id="hp"><i></i></div><div class="bar" id="ar"><i></i></div></div>
      </div></div>
      <div class="rg" id="rg-rm"></div>
      <div class="rg" id="rg-br"><div class="panel" id="speedo"><div id="carname"></div><div id="gauge">
        <svg viewBox="0 0 200 156">
          <path class="g-track" d="${ARC(80)}" pathLength="100"/>
          <path class="g-rev" id="g-rev" d="${ARC(80)}" pathLength="100" stroke-dasharray="0 100"/>
          <path class="g-trk2" d="${ARC(66)}" pathLength="100"/>
          <path class="g-nit" id="g-nit" d="${ARC(66)}" pathLength="100" stroke-dasharray="0 100"/>
          ${Array.from({ length: 13 }, (_, i) => { const a = ((150 + i * 20) * Math.PI) / 180; return `<line class="g-tick" x1="${(100 + 90 * Math.cos(a)).toFixed(1)}" y1="${(100 + 90 * Math.sin(a)).toFixed(1)}" x2="${(100 + 95 * Math.cos(a)).toFixed(1)}" y2="${(100 + 95 * Math.sin(a)).toFixed(1)}"/>`; }).join('')}
          <text class="g-gear" id="g-gear" x="100" y="62">N</text>
          <text class="g-num" id="g-num" x="100" y="108">0</text>
          <text class="g-unit" x="100" y="124">KM/H</text>
          <rect class="g-dmgt" x="62" y="136" width="76" height="5" rx="2.5"/>
          <rect class="g-dmg" id="g-dmg" x="62" y="136" width="76" height="5" rx="2.5"/>
          <text class="g-dmglbl" id="g-dmglbl" x="100" y="152">HULL 100%</text>
        </svg></div></div></div>
      <div class="rg" id="rg-bl"><div id="mapwrap"><div class="panel" id="minimap"><canvas width="230" height="230"></canvas></div><div id="map-district"></div></div><div id="chips"></div></div>
      <div class="rg" id="rg-bc"><div class="panel" id="prompt"></div><div class="panel" id="controls"></div></div>
      <div class="panel" id="fps"></div>
      <div class="panel" id="title"><h1>HAVOC BAY</h1><div class="tagline">Open-world crime sandbox</div><p>CLICK TO PLAY</p></div>`;
    for (const n of ['tl', 'tc', 'tr', 'rm', 'br', 'bl', 'bc'] as RegionName[]) this.regions[n] = el('rg-' + n);
    this.chips = el('chips');
    document.body.classList.add('hud-stream');
    const R = this.regions, slot = (host: HTMLElement, cap: number) => ({ host, cap });
    this.arbiter = new HudArbiter(game, [slot(R.bc, 3), slot(R.tc, 1), slot(R.tr, 2), slot(R.br, 1), slot(R.rm, 1), slot(R.tl, 0)], R.bc, R.tc,
      (e) => e.classList.contains('adopted') || OWN_IDS.has(e.id));
    for (const id of ['devfeed', 'autopilot', 'hud-tr', 'speedo', 'prompt', 'controls']) { el(id).classList.add('adopted'); this.adopted.add(id); }
    el('minimap').classList.add('adopted'); this.adopted.add('minimap');
    this.mapCanvas = el('minimap').querySelector('canvas') as HTMLCanvasElement;
    this.map = this.mapCanvas.getContext('2d')!;
    const q = (s: string) => el('speedo').querySelector(s) as any;
    this.gaugeRefs = { rev: q('#g-rev'), nit: q('#g-nit'), num: q('#g-num'), gear: q('#g-gear'), dmg: q('#g-dmg'), dmgl: q('#g-dmglbl') };
    window.addEventListener('keydown', (e) => { if (e.code === 'F1') { e.preventDefault(); this.f1 = true; } });
    window.addEventListener('keyup', (e) => { if (e.code === 'F1') { e.preventDefault(); this.f1 = false; } });
    this.lmp = new LocalModelPanel(game, el('devfeed'), () => { this.expandUntil = performance.now() + 8000; });
    if (/[?&]auto\b/.test(location.search)) this.feedState = 'full'; // the live-stream page keeps the full showcase up
  }

  get localPanel() { return this.lmp; }

  /** Layout region container; other systems may append their own HUD elements here. HudArbiter shows only the few that matter now. */
  region(name: RegionName): HTMLElement { return this.regions[name]; }
  /** Game.addSystem / FeatureStreamer seam: the HUD elements this system just appended are its own (HudArbiter). */
  claim(name: string, sys: unknown) { this.arbiter.claim(name, sys); }

  setMode(m: HudMode) {
    if (m === this.mode && el('ui').dataset.mode === m) return;
    this.mode = m;
    el('ui').dataset.mode = m;
  }

  hideTitle() {
    const t = el('title');
    t.style.opacity = '0';
    setTimeout(() => (t.style.display = 'none'), 1000);
  }

  /** Cycle dev feed display: auto -> full -> compact -> hidden -> auto (F3). */
  cycleFeed() {
    const order: FeedState[] = ['auto', 'full', 'compact', 'hidden'];
    this.feedState = order[(order.indexOf(this.feedState) + 1) % order.length];
    this.applyFeed();
  }
  get feedLabel() { return this.feedState.toUpperCase(); }
  /** Force the controls strip visible for a while (pause menu button). */
  showControls(secs = 10) { this.ctxAt = performance.now() - 10000 + secs * 1000; }

  toast(big: string, small = '', secs = 3) {
    if (isInternal(big) || isInternal(small)) return; // engine chatter: ?debug only
    const t = el('toast');
    if (!this.adopted.has('toast')) this.adoptAll();
    t.innerHTML = `${big}<small>${small}</small>`;
    t.style.fontSize = big.length > 16 ? `calc(var(--fs-l) * ${Math.max(0.5, 16 / big.length).toFixed(2)})` : '';
    t.style.opacity = '1';
    t.classList.remove('hud-hid');
    this.toastTimer = secs;
  }

  prompt(text: string) {
    const p = el('prompt');
    if (p.textContent !== text) p.textContent = text;
    p.style.opacity = text ? '1' : '0';
  }

  private applyFeed() {
    const f = el('devfeed');
    const now = performance.now();
    let s: 'full' | 'compact' | 'hidden';
    if (this.feedState === 'auto') s = now < this.expandUntil ? 'full' : 'compact';
    else s = this.feedState;
    setClass(f, 'compact', s === 'compact');
    setClass(f, 'feed-hidden', s === 'hidden');
    if (f.style.display !== '') f.style.display = ''; // Game.ts F3 flips this; reset
  }

  /** Move elements created by other systems into their layout regions (runs at ~4 Hz until everything is found). */
  private adoptAll() {
    for (const [id, target] of ADOPT) {
      if (this.adopted.has(id)) continue;
      const e = document.getElementById(id);
      if (!e) continue;
      const host = target === 'chips' ? this.chips : this.regions[target as RegionName];
      // keep the prompt/controls placeholders where they are; they already live in bc
      host.appendChild(e);
      e.classList.add('adopted');
      this.adopted.add(id);
    }
  }

  /** Collapse fully transparent flow items after their fade-out so they leave no phantom gap. */
  private collapseScan(now: number) {
    for (const id of COLLAPSE) {
      const e = document.getElementById(id);
      if (!e || !e.classList.contains('adopted')) continue;
      const cs = getComputedStyle(e);
      const transparent = parseFloat(cs.opacity) < 0.02;
      if (!transparent) { this.hideAt.delete(id); e.classList.remove('hud-hid'); continue; }
      const t0 = this.hideAt.get(id);
      if (t0 === undefined) this.hideAt.set(id, now);
      else if (now - t0 > 600) e.classList.add('hud-hid');
    }
  }

  private computeMode(): HudMode {
    const g = this.game as any;
    if (!g.started || g.pauseMenu?.isOpen) return 'menu';
    if (g.dead) return 'dead';
    if (g.phone?.open) return 'phone';
    if (g.input.down('Tab')) return 'map';
    if (g.autopilot?.active || g.photoMode?.active) return 'cinematic';
    return 'play';
  }

  private computeCtx(): Ctx {
    const g = this.game as any;
    if (g.flying) return g.boating ? 'boat' : g.bikeRide ? 'bike' : g.planes?.flying ? 'plane' : 'fly';
    if (g.parachute && (g.parachute.state === 'free' || g.parachute.state === 'chute')) return 'chute';
    if (g.player.vehicle) return 'drive';
    if (g.weapons?.aiming) return 'aim';
    return 'foot';
  }

  private updateControls(now: number) {
    const c = this.computeCtx();
    if (c !== this.ctx) {
      this.ctx = c; this.ctxAt = now;
      el('controls').innerHTML = `<div class="row">${CTX[c].join('')}</div><div class="row g">${GLOBAL}</div>`;
    }
    setClass(el('controls'), 'on', this.f1 || now - this.ctxAt < 10000);
  }

  private updateGauge(dt: number, v: NonNullable<Game['player']['vehicle']>) {
    const r = this.gaugeRefs, kmh = v.speedKmh;
    const maxKmh = Math.max(60, v.spec.topSpeed * 3.6);
    const f = Math.min(1.2, kmh / maxKmh);
    const gf = Math.min(4.999, f * 5), gear = Math.floor(gf);
    const reverse = v.speed < -0.6, idle = kmh < 1;
    const thr = Math.max(0, v.input.throttle);
    const target = idle ? 0.16 + thr * 0.3 : Math.min(1, 0.26 + 0.66 * (gf - gear) + 0.07 * thr + (v.slip > 0.4 ? 0.1 : 0));
    this.rpm += (target - this.rpm) * Math.min(1, 9 * dt);
    setAttr(r.rev, 'stroke-dasharray', `${(Math.round(this.rpm * 200) / 2).toFixed(1)} 100`);
    setClass(r.rev, 'red', this.rpm > 0.86);
    setText(r.num, String(Math.round(kmh)));
    setText(r.gear, reverse ? 'R' : idle ? 'N' : String(gear + 1));
    const nb = el('nitro-bar'), nroot = el('nitro');
    const tank = nb ? parseFloat(nb.style.width) || 0 : 0;
    setAttr(r.nit, 'stroke-dasharray', `${tank.toFixed(0)} 100`);
    setClass(r.nit, 'active', !!nroot?.classList.contains('active'));
    const hp = Math.max(0, Math.min(100, v.health));
    setAttr(r.dmg, 'width', String(Math.round((76 * hp) / 100)));
    const fill = hp < 30 ? '#ff4b3a' : hp < 60 ? '#ffb347' : '';
    if (r.dmg.style.fill !== fill) r.dmg.style.fill = fill;
    setText(r.dmgl, `HULL ${Math.round(hp)}%`);
  }

  update(dt: number) {
    const g = this.game, p = g.player, v = p.vehicle, now = performance.now();
    this.setMode(this.computeMode());
    const ui = el('ui'), st = g.started ? '1' : '0';
    if (ui.dataset.started !== st) ui.dataset.started = st;
    if (g.input.pressed('F3')) this.cycleFeed(); // Game.ts also flips display; applyFeed() resets it this same frame
    this.applyFeed();
    this.scanT -= dt;
    if (this.scanT <= 0 || this.adopted.size < ADOPT.length + 1 && this.scanT < -0.5) {
      this.scanT = 0.25;
      if (this.adopted.size < ADOPT.length + 1) this.adoptAll();
      this.collapseScan(now);
      this.autoFade(now);
      this.arbiter.scan(now);
    }
    setText(el('cash'), '$' + Math.floor(p.cash).toLocaleString());
    const w = g.wanted?.level ?? 0;
    const flash = g.wanted?.evading && Math.floor(now / 300) % 2 === 0;
    setHtml(el('stars'), [1, 2, 3, 4, 5].map((i) => `<span class="${i <= w && !flash ? 'on' : 'off'}">★</span>`).join(''));
    setClass(el('minimap'), 'wanted', w > 0);
    const h = Math.floor(g.gfx.timeOfDay), m = Math.floor((g.gfx.timeOfDay % 1) * 60);
    setText(el('clock'), `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`);
    const dn = g.city.districtAt(p.position.x, p.position.z).name;
    if (dn !== this.lastDistrict) {
      el('district').textContent = dn; el('map-district').textContent = dn;
      el('district').style.fontSize = dn.length > 13 ? `calc(var(--fs-s) * ${(13 / dn.length).toFixed(2)})` : '';
      el('map-district').style.fontSize = dn.length > 14 ? `calc(var(--fs-xs) * ${Math.max(0.7, 14 / dn.length).toFixed(2)})` : '';
      if (this.lastDistrict) this.toast(dn.toUpperCase(), 'entering district', 2.2);
      this.lastDistrict = dn;
    }
    setStyle(el('hp').firstElementChild as HTMLElement, 'width', Math.max(0, Math.round(p.health)) + '%');
    setStyle(el('ar').firstElementChild as HTMLElement, 'width', Math.max(0, Math.round(p.armor)) + '%');
    const ground = g.city.heightAt(p.position.x, p.position.z);
    const elevOn = ground > 40;
    if (elevOn) setText(el('elev'), `ELEV ${Math.round(Math.max(ground, p.position.y))} m`);
    setClass(el('elev'), 'on', elevOn);
    setClass(el('hp'), 'low', p.health < 30);
    setDisplay(el('ar'), p.armor > 0 ? '' : 'none');
    setDisplay(el('speedo'), v ? 'block' : 'none');
    if (v) {
      setText(el('carname'), v.spec.name);
      this.updateGauge(dt, v);
    }
    setDisplay(el('autopilot'), g.autopilot?.active ? 'block' : 'none');
    if (this.toastTimer > 0) { this.toastTimer -= dt; if (this.toastTimer <= 0) el('toast').style.opacity = '0'; }
    this.updateControls(now);
    this.fpsAcc += dt; this.fpsN++;
    if (this.fpsAcc > 0.5) {
      const info = g.gfx.renderer.info.render, dr = g.gfx.dynRes;
      el('fps').textContent = `${Math.round(this.fpsN / this.fpsAcc)} fps · ${info.calls} dr · ${(info.triangles / 1000).toFixed(0)}k tri · ${g.vehicles.length} cars · ${Math.round(dr.scale * 100)}%${dr.cpuBound ? ' cpu' : ''}`;
      this.fpsAcc = 0; this.fpsN = 0;
    }
    // minimap: redraw at 30 Hz (20 Hz on foot, slow); the canvas is CSS-rotated by the yaw delta in between
    this.mapAcc += dt;
    const slow = !v && (p.moveSpeed ?? 0) < 3;
    if ((this.mapAcc >= (slow ? 0.05 : 0.0333) && !document.body.classList.contains('show')) || this.mapYaw === null) { // (the stream show has no minimap)
      this.mapAcc = 0; this.mapYaw = g.camYaw; this.drawMap(); }
    const mc = this.mapCanvas;
    setStyle(mc, 'transform', `rotate(${(g.camYaw - (this.mapYaw as number)).toFixed(4)}rad)`);
  }

  /** Auto-hide the idle stunt "ALL-TIME BEST" panel after 6 s; collapse the daily-challenge stack after 8 s unless something changes. */
  private autoFade(now: number) {
    const st = document.getElementById('stunts');
    if (st) {
      const sig = st.textContent ?? '';
      if (sig !== this.stSig) { this.stSig = sig; this.stAt = now; }
      setClass(st, 'hud-fade', now - this.stAt > 6000);
    }
    const ch = el('chips');
    const sig = ch.textContent ?? '';
    if (sig !== this.chSig) { this.chSig = sig; this.chAt = now; }
    setClass(ch, 'chips-collapsed', now - this.chAt > 8000);
  }

  private drawMap() {
    const c = this.map, g = this.game, S = 230, scale = 0.42;
    const px = g.player.position.x, pz = g.player.position.z, yaw = g.camYaw;
    c.fillStyle = '#1a2a1e';
    c.fillRect(0, 0, S, S);
    c.save();
    c.translate(S / 2, S / 2);
    c.rotate(yaw);
    c.scale(scale, scale);
    c.translate(-px, -pz);
    const E = City.EXTENT, P = City.PITCH;
    const L = getMapLayers(g.city);
    c.fillStyle = '#0a304e'; c.fillRect(-MAP_HALF - 600, -MAP_HALF - 600, 2 * MAP_HALF + 1200, MAP_H + 1200);
    c.imageSmoothingEnabled = true;
    c.drawImage(L.terrain, -MAP_HALF, -MAP_HALF, 2 * MAP_HALF, MAP_H);
    c.fillStyle = '#3a3f46'; c.fillRect(-E - 12, -E - 12, 2 * E + 24, 2 * E + 24);
    c.drawImage(L.roads, -MAP_HALF, -MAP_HALF, 2 * MAP_HALF, MAP_H);
    c.fillStyle = '#242a31';
    const i0 = Math.max(-City.HALF, Math.floor((px - 320) / P)), i1 = Math.min(City.HALF - 1, Math.floor((px + 320) / P));
    const j0 = Math.max(-City.HALF, Math.floor((pz - 320) / P)), j1 = Math.min(City.HALF - 1, Math.floor((pz + 320) / P));
    for (let i = i0; i <= i1; i++) for (let j = j0; j <= j1; j++) c.fillRect(i * P + City.ROAD / 2, j * P + City.ROAD / 2, City.BLOCK, City.BLOCK);
    const R = (S / 2) / scale * 1.42 + 12; // perf: skip anything outside the (rotating) map square - features push hundreds of blips a frame
    for (const v of g.vehicles) {
      if (v === g.player.vehicle) continue;
      if (Math.abs(v.position.x - px) > R || Math.abs(v.position.z - pz) > R) continue;
      c.fillStyle = v.kind === 'police' ? (v.siren && Math.floor(performance.now() / 250) % 2 ? '#f33' : '#39f') : '#aab';
      c.fillRect(v.position.x - 4, v.position.z - 4, 8, 8);
    }
    for (const b of g.frameBlips) { const br = R + (b.size ?? 8); if (Math.abs(b.x - px) > br || Math.abs(b.z - pz) > br) continue; c.fillStyle = b.color; c.beginPath(); c.arc(b.x, b.z, b.size ?? 8, 0, 7); c.fill(); }
    for (const b of g.blips) { if (Math.abs(b.x - px) > R || Math.abs(b.z - pz) > R) continue; c.fillStyle = b.color; c.beginPath(); c.arc(b.x, b.z, 9, 0, 7); c.fill(); }
    c.restore();
    // north marker (world -Z) on the rim, rotating with the map
    const nr = S / 2 - 15, nx = S / 2 + Math.sin(yaw) * nr, ny = S / 2 - Math.cos(yaw) * nr;
    c.fillStyle = 'rgba(0,0,0,.65)'; c.beginPath(); c.arc(nx, ny, 11, 0, 7); c.fill();
    c.fillStyle = '#ff5a4a'; c.font = "700 16px 'Bebas Neue', sans-serif"; c.textAlign = 'center'; c.textBaseline = 'middle'; c.fillText('N', nx, ny + 1);
    // player arrow (always centre, pointing along facing relative to camera)
    const pf = (g.player.vehicle ? g.player.vehicle.yaw : g.player.facing);
    c.save();
    c.translate(S / 2, S / 2);
    c.rotate(yaw - pf + Math.PI);
    c.fillStyle = '#fff'; c.strokeStyle = '#000'; c.lineWidth = 1.5;
    c.beginPath(); c.moveTo(0, -9); c.lineTo(6, 7); c.lineTo(0, 3); c.lineTo(-6, 7); c.closePath(); c.fill(); c.stroke();
    c.restore();
  }
}

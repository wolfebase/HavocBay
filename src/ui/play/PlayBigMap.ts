/**
 * The player's big map, one calm page: map over the whole screen, a filter button, a close button and one line at the bottom with one button.
 * Drag, pinch or wheel; a tap on a symbol (or anywhere) names it and offers "Go there". Desktop also has + / - and "More": find a place, starred places.
 * What is shown and where the names go: MapLayout.ts. The stream page keeps src/ui/BigMap.ts. Open while the MAP button, the pad or Tab says so
 * (a virtual or held `Tab`); a short press of Tab keeps it open until the next one, Esc or the close button.
 */
import type { Blip, Game } from '../../core/Game';
import { City } from '../../world/City';
import { DISTRICTS } from '../../world/Layout';
import { IS_TOUCH } from '../../core/Tier';
import { MAP_H, MAP_HALF, MAP_Z1, drawRoads, drawSites, getMapLayers, outskirtsPois } from '../MapTerrain';
import { FILTERS, far, layout, plain, under, type Filter, type Item, type Placed, type Rect } from './MapLayout';
import { HB } from './tokens';

const VIEW = 620, ZMIN = 0.3, ZMAX = 6, STARS = 'havocbay-saved-waypoints', MAX_STARS = 8, SHOP_C = '#22e6d9', JOB_C = '#ff4fa3', GAME_C = '#b58cff', PLACE_C = '#d5dde6', GOAL_C = HB.accent;
const LABEL: Record<Filter, string> = { All: 'Show: all', Jobs: 'Show: jobs', Shops: 'Show: shops', Games: 'Show: games' };
/** other players and the police push these colours */
const SEEN = new Set(['#ffffff', '#fff', '#3377ff', '#ff3344']);
const ANCHOR: Record<string, [number, number]> = { downtown: [0, 0], midtown: [-150, -150], neon: [150, 150], docks: [-350, 0], suburbs: [350, -150], beach: [0, 350] };
type V = { x: number; z: number };

const CSS = `
#bigmap{position:fixed;inset:0;z-index:64;display:none;background:#0a304e;touch-action:none;user-select:none;-webkit-user-select:none;font:600 var(--hb-fs-m)/1.25 var(--hb-font);color:var(--hb-text)}
#bigmap.on{display:block}
#bigmap canvas{position:absolute;inset:0;width:100%;height:100%;touch-action:none;cursor:grab}
#bigmap button{min-width:48px;min-height:48px;box-sizing:border-box;border:1px solid var(--hb-line);border-radius:24px;background:var(--hb-panel-strong);color:var(--hb-text);font:700 var(--hb-fs-m)/1 var(--hb-font);padding:0 16px;touch-action:manipulation;cursor:pointer}
#bigmap button:active{background:rgba(70,80,92,.95)} #bigmap button:focus-visible{outline:3px solid var(--hb-accent)}
#bm-filter,#bm-more{position:absolute;top:calc(var(--hb-safe-t) + 10px);left:calc(var(--hb-safe-l) + 12px)}
#bm-x{position:absolute;top:calc(var(--hb-safe-t) + 10px);right:calc(var(--hb-safe-r) + 12px);padding:0!important;font-size:22px!important}
#bm-side{position:absolute;right:calc(var(--hb-safe-r) + 12px);bottom:calc(var(--hb-safe-b) + 14px);display:flex;flex-direction:column;gap:8px} #bm-side button{padding:0;font-size:24px}
#bm-bar{position:absolute;left:50%;bottom:calc(var(--hb-safe-b) + 14px);transform:translateX(-50%);display:flex;align-items:center;gap:12px;min-height:48px;max-width:min(560px,calc(100vw - var(--hb-safe-l) - var(--hb-safe-r) - 152px));box-sizing:border-box;padding:0 0 0 18px;border-radius:26px;background:var(--hb-panel-strong);border:1px solid var(--hb-line)}
#bm-bar[hidden]{display:none} #bm-bar span{white-space:nowrap;overflow:hidden;text-overflow:ellipsis;min-width:0} #bm-bar.tap{cursor:pointer;padding-right:18px} #bm-bar.tap #bm-go{display:none}
#bm-go{flex:none;background:var(--hb-accent)!important;color:var(--hb-accent-ink)!important;border:0!important} #bm-go.off{background:rgba(255,255,255,.14)!important;color:var(--hb-text)!important}
#bm-panel{position:absolute;top:calc(var(--hb-safe-t) + 68px);left:calc(var(--hb-safe-l) + 12px);width:300px;max-height:calc(100vh - 160px);overflow-y:auto;box-sizing:border-box;padding:10px;border-radius:16px;background:var(--hb-panel-strong);border:1px solid var(--hb-line)}
#bm-panel[hidden]{display:none} #bm-panel input{width:100%;height:44px;box-sizing:border-box;border-radius:12px;border:1px solid var(--hb-line);background:rgba(255,255,255,.08);color:inherit;font:600 16px var(--hb-font);padding:0 12px;user-select:text}
#bm-panel button{display:block;width:100%;margin-top:6px;border-radius:12px;text-align:left}
#bigmap:not(.desk) :is(#bm-more,.zoom){display:none}
body.hb-pad #bigmap.on::after{content:'';position:absolute;left:50%;top:50%;width:22px;height:22px;margin:-14px 0 0 -14px;border:3px solid var(--hb-accent);border-radius:50%;pointer-events:none}
body.hb-map-on :is(#hb-touch-top,#hb-touch-btns,#hb-touch-ctx,#hb-stick,#hb-stick-hint,#hb-hud,#phone-buzz,#toast){visibility:hidden!important}`;

export class PlayBigMap {
  private root = document.createElement('div');
  private canvas: HTMLCanvasElement; private ctx: CanvasRenderingContext2D;
  private base = document.createElement('canvas'); private bctx: CanvasRenderingContext2D;
  private bView = { cx: 0, cy: 0, scale: 1, at: 0 };
  private on = false; private latched = false; private shut = false; private tabAt = -1e9; private locked = false;
  private W = 0; private H = 0; private dpr = 1; private fit = 1; private zoom = 2; private vx = 0; private vz = 0; private scale = 1; private cx = 0; private cy = 0;
  private dirty = true; private moved = true; private sized = true; private acc = 1; private listT = 0;
  private fixed: Item[] = []; private live: Item[] = []; private placed: Placed[] = []; private taken: Rect[] = []; private police: Item[] = [];
  private filter: Filter = 'All'; private pick: Item | null = null; private barKey = '';
  private ptr = new Map<number, { x: number; y: number }>(); private down: { x: number; y: number; t: number } | null = null; private drag = false; private gap = 0;
  private stars: { name: string; x: number; z: number; at?: number; renamed?: boolean }[] = [];
  private tw = new Map<string, number>();
  private bar: HTMLElement; private text: HTMLElement; private go: HTMLButtonElement; private panel: HTMLElement; private q: HTMLInputElement; private found: HTMLElement; private filterBtn: HTMLButtonElement;

  constructor(private game: Game) {
    const st = document.createElement('style'); st.textContent = CSS; document.head.append(st);
    const r = this.root; r.id = 'bigmap'; if (!IS_TOUCH) r.classList.add('desk');
    r.innerHTML = `<canvas></canvas><button id="bm-filter" type="button"></button><button id="bm-more" type="button">More</button><button id="bm-x" type="button" aria-label="Close the map">✕</button>
      <div id="bm-side"><button class="zoom" data-z="1.5" type="button" aria-label="Closer">+</button><button class="zoom" data-z="0.667" type="button" aria-label="Farther">−</button><button id="bm-me" type="button" aria-label="Show where I am">◎</button></div>
      <div id="bm-bar" hidden><span></span><button id="bm-go" type="button"></button></div>
      <div id="bm-panel" hidden><input placeholder="Find a place" autocomplete="off" spellcheck="false"><div></div></div>`;
    document.body.append(r);
    const $ = <T extends HTMLElement>(s: string) => r.querySelector(s) as T;
    this.canvas = $('canvas'); this.ctx = this.canvas.getContext('2d')!; this.bctx = this.base.getContext('2d')!;
    this.bar = $('#bm-bar'); this.text = $('#bm-bar span'); this.go = $('#bm-go'); this.panel = $('#bm-panel'); this.q = $('#bm-panel input'); this.found = $('#bm-panel div'); this.filterBtn = $('#bm-filter'); this.filterBtn.textContent = LABEL.All;
    this.filterBtn.onclick = () => { this.filter = FILTERS[(FILTERS.indexOf(this.filter) + 1) % FILTERS.length]; this.filterBtn.textContent = LABEL[this.filter]; this.pick = null; this.sized = true; };
    $('#bm-x').onclick = () => this.close();
    $('#bm-me').onclick = () => { this.pick = null; const p = this.game.player.position; this.vx = p.x; this.vz = p.z; this.view(); };
    for (const b of r.querySelectorAll<HTMLElement>('.zoom')) b.onclick = () => this.zoomAt(this.W / 2, this.H / 2, Number(b.dataset.z));
    this.bar.onclick = (e) => { if (this.bar.classList.contains('tap') || e.target === this.go) this.press(); };
    $('#bm-more').onclick = () => { this.panel.hidden = !this.panel.hidden; this.sized = true; if (!this.panel.hidden) { this.list(); this.q.focus(); } };
    this.q.oninput = () => this.list();
    this.q.addEventListener('keydown', (e) => { if (e.code === 'Escape' || e.code === 'Tab') return; e.stopPropagation(); if (e.key === 'Enter') this.found.querySelector('button')?.click(); }); // letters must not drive the car
    window.addEventListener('keydown', (e) => { if (this.on && e.code === 'Escape') { e.preventDefault(); e.stopImmediatePropagation(); this.close(); } }, true);
    window.addEventListener('resize', () => { this.sized = true; });
    const c = this.canvas;
    c.addEventListener('pointerdown', (e) => { c.setPointerCapture?.(e.pointerId); this.ptr.set(e.pointerId, { x: e.clientX, y: e.clientY }); this.drag = this.ptr.size > 1; this.down = { x: e.clientX, y: e.clientY, t: performance.now() }; this.gap = this.spread(); });
    c.addEventListener('pointermove', (e) => this.move(e));
    const up = (e: PointerEvent) => { if (!this.ptr.delete(e.pointerId)) return; this.gap = this.spread(); if (e.type === 'pointerup' && !this.ptr.size && !this.drag && this.down && performance.now() - this.down.t < 600) this.tap(e.clientX, e.clientY); if (!this.ptr.size) this.dirty = true; };
    c.addEventListener('pointerup', up); c.addEventListener('pointercancel', up);
    c.addEventListener('wheel', (e) => { e.preventDefault(); this.zoomAt(e.clientX, e.clientY, Math.exp(-Math.sign(e.deltaY) * 0.2)); }, { passive: false });
    (game as any).bigMap = this;
  }

  // ---------------------------------------------------------------- open and close
  private wantOpen(): boolean {
    const g = this.game as any, inp = this.game.input, v = inp.virtual;
    if (!g.started || g.dead || g.phone?.open || g.hud?.sheet?.isOpen || g.pauseMenu?.isOpen || g.gunShop?.isOpen || g.wardrobe?.isOpen || g.creator?.isOpen || g.chat?.isOpen || g.photoMode?.active) { if (this.latched) this.close(); return false; }
    if (inp.pressed('Tab') && !inp.down('ShiftLeft')) {
      if (this.latched) { this.close(); return false; }
      if (!v.has('Tab')) this.tabAt = performance.now();
    }
    const held = inp.down('Tab');
    if (this.shut) { if (!held) this.shut = false; return false; }
    if (held) return !inp.down('ShiftLeft') || this.on;
    if (this.on && performance.now() - this.tabAt < 350) { // a short press: stays open, with the mouse free
      this.latched = true; this.tabAt = -1e9; v.add('Tab'); if (!g.playerMenu?.pinned) g.playerMenu?.close?.();
      this.locked = !!document.pointerLockElement; if (this.locked) document.exitPointerLock?.();
      return true;
    }
    return false;
  }
  /** the MAP button and the pad see that their Tab is gone and let go of it */
  close() {
    this.game.input.virtual.delete('Tab'); this.shut = true; this.latched = false; this.hide();
    if (this.locked) { this.locked = false; try { (this.game.gfx.renderer.domElement.requestPointerLock?.() as unknown as Promise<void> | undefined)?.catch?.(() => { /* the next click does it */ }); } catch { /* the next click does it */ } }
  }
  private hide() { if (!this.on) return; this.on = this.latched = false; this.pick = null; this.ptr.clear(); this.panel.hidden = true; this.q.blur(); this.root.classList.remove('on'); document.body.classList.remove('hb-map-on'); }
  private show() {
    this.on = true; this.root.classList.add('on'); document.body.classList.add('hb-map-on'); this.sized = true; this.listT = 0;
    try { const s = JSON.parse(localStorage.getItem(STARS) ?? '[]'); this.stars = Array.isArray(s) ? s.filter((q) => typeof q?.x === 'number' && typeof q?.z === 'number').slice(0, MAX_STARS) : []; } catch { this.stars = []; }
    this.collectFixed(); this.collectLive(); this.resize();
    // the player and where they are going, both on the page
    const p = this.game.player.position, t = this.target(); this.vx = p.x; this.vz = p.z; this.zoom = 2;
    if (t && Math.hypot(t.x - p.x, t.z - p.z) < 1500) { this.vx = (p.x + t.x) / 2; this.vz = (p.z + t.z) / 2; this.zoom = Math.max(0.5, Math.min(2, (this.W * 0.7) / (Math.abs(t.x - p.x) + 1) / this.fit, (this.H * 0.5) / (Math.abs(t.z - p.z) + 1) / this.fit)); }
    this.view();
  }

  // ---------------------------------------------------------------- what there is
  private collectFixed() {
    const g = this.game as any, l: Item[] = [], add = (name: string, kind: Item['kind'], x: number, z: number, color: string, big = false) => { if (Number.isFinite(x) && Number.isFinite(z)) l.push({ name, kind, x, z, color, big }); };
    for (const d of Object.values(DISTRICTS)) { const a = ANCHOR[d.key]; if (a) add(d.name, 'district', a[0], a[1], '#fff'); }
    add('Isla Fortuna', 'district', -430, 1858, '#fff');
    for (const s of g.shops?.shops ?? []) add('Spray and repair', 'shop', s.x, s.z, SHOP_C);
    for (const s of g.vendors?.places ?? []) add(plain(s.name), 'shop', s.x, s.z, SHOP_C);
    for (const s of g.modShop?.shops ?? []) add('Car tuning', 'shop', s.x, s.z, SHOP_C);
    if (g.dealership?.at) add('Car dealer', 'shop', g.dealership.at.x, g.dealership.at.z, SHOP_C);
    for (const s of g.streetRace?.gates ?? []) add('Street race', 'game', s.position.x, s.position.z, GAME_C);
    const seen = new Set<string>(), place = (n: unknown, x: number, z: number, big: boolean) => { const s = String(n ?? ''); if (!s || seen.has(s) || /helipad|hangar/i.test(s)) return; seen.add(s); add(plain(s), 'place', x, z, PLACE_C, big); };
    for (const p of outskirtsPois(this.game.city)) if (p.kind !== 'island') place(p.name, p.x, p.z, p.kind !== 'jump');
    for (const m of (g.city.landmarks ?? []) as { name: string; position?: V }[]) if (m.position) place(m.name, m.position.x, m.position.z, false);
    for (const s of this.stars) add(s.name || 'Starred place', 'star', s.x, s.z, GOAL_C);
    this.fixed = l;
  }
  private collectLive() {
    const g = this.game as any, ms = g.missions, l: Item[] = []; this.live = l;
    if (ms?.run) { const t = ms.hud?.at as V | null; if (t) l.push({ name: ms.run.def.title, kind: 'goal', x: t.x, z: t.z, color: GOAL_C }); }
    else {
      const all = (ms?.available?.() ?? []) as { id: string; title: string; kind?: string; giver: V }[]; let next = all.find((d) => d.id === ms.goal && d.kind !== 'trial') ?? null, bd = 1e9;
      if (!next) for (const d of all) if (d.kind !== 'trial' && ms.announce?.(d) !== false) { const m = this.dist(d.giver); if (m < bd) { bd = m; next = d; } }
      for (const d of all) l.push({ name: d.title, kind: d === next ? 'next' : d.kind === 'trial' ? 'game' : 'job', x: d.giver.x, z: d.giver.z, color: d.kind === 'trial' ? GAME_C : JOB_C });
    }
    if (this.pick && this.pick.kind !== 'spot') this.pick = [...this.fixed, ...l].find((i) => i.name === this.pick!.name && i.kind === this.pick!.kind && Math.hypot(i.x - this.pick!.x, i.z - this.pick!.z) < 1) ?? { ...this.pick, kind: 'spot' };
  }
  private dist(p: V) { const q = this.game.player.position; return Math.hypot(p.x - q.x, p.z - q.z); }
  private wp(): V | null { return (this.game as any).waypoint ?? null; }
  private target(): Item | null { return this.live.find((i) => i.kind === 'goal' || i.kind === 'next') ?? null; }
  private nameAt(p: V): string { let n = '', d = 25; for (const i of [...this.live, ...this.fixed]) if (i.kind !== 'district') { const m = Math.hypot(i.x - p.x, i.z - p.z); if (m < d) { d = m; n = i.name; } } return n || 'Marked spot'; }

  // ---------------------------------------------------------------- the one line at the bottom
  private setBar() {
    const w = this.wp(), t = this.target(); let text = '', btn = '', tap = false;
    if (this.pick) { text = `${this.pick.name}, ${far(this.dist(this.pick))}`; btn = 'Go there'; }
    else if (w) { text = `${this.nameAt(w)}, ${far(this.dist(w))}`; btn = 'Stop route'; }
    else if (t) { text = `${t.name}, ${far(this.dist(t))}, ${IS_TOUCH ? 'tap' : 'click'} to set the route`; tap = true; }
    const key = text + '|' + btn; if (key === this.barKey) return; const size = this.barKey.replace(/\d+/g, '').length !== key.replace(/\d+/g, '').length; this.barKey = key;
    this.bar.hidden = !text; this.text.textContent = text; this.go.textContent = btn; this.go.classList.toggle('off', btn === 'Stop route'); this.bar.classList.toggle('tap', tap);
    if (size) this.measure();
  }
  private press() {
    const g = this.game as any, t = this.pick ?? (this.wp() ? null : this.target());
    g.waypoint = t ? { x: t.x, z: t.z } : undefined; this.pick = null; this.moved = true;
  }

  // ---------------------------------------------------------------- hands
  private spread() { if (this.ptr.size !== 2) return 0; const [a, b] = [...this.ptr.values()]; return Math.hypot(a.x - b.x, a.y - b.y); }
  private move(e: PointerEvent) {
    const p = this.ptr.get(e.pointerId); if (!p) return;
    const dx = e.clientX - p.x, dy = e.clientY - p.y;
    if (!this.drag && this.down && Math.hypot(e.clientX - this.down.x, e.clientY - this.down.y) < 9) return; // a finger is never quite still
    this.drag = true; p.x = e.clientX; p.y = e.clientY; const n = this.ptr.size;
    this.vx -= dx / n / this.scale; this.vz -= dy / n / this.scale; this.view();
    if (n === 2) { const [a, b] = [...this.ptr.values()], d = this.spread(); if (this.gap > 10 && d > 10) this.zoomAt((a.x + b.x) / 2, (a.y + b.y) / 2, d / this.gap); this.gap = d; }
  }
  private tap(x: number, y: number) {
    const wx = (x - this.cx) / this.scale, wz = (y - this.cy) / this.scale;
    this.pick = under(this.placed, x, y) ?? { name: 'Marked spot', kind: 'spot', x: Math.max(-MAP_HALF, Math.min(MAP_HALF, wx)), z: Math.max(-MAP_HALF, Math.min(MAP_Z1, wz)), color: '#fff' }; this.moved = true;
  }
  /** controller (PadControls): move the view, zoom, or A = name what is in the middle, A again = go there */
  pad(dx: number, dy: number, act: '' | 'in' | 'out' | 'mark') {
    if (!this.on) return;
    if (dx || dy) { this.pick = null; this.vx += dx / this.scale; this.vz += dy / this.scale; this.view(); }
    if (act === 'mark') { if (this.pick) this.press(); else this.tap(this.W / 2, this.H / 2); } else if (act) this.zoomAt(this.W / 2, this.H / 2, act === 'in' ? 1.4 : 1 / 1.4);
  }
  private zoomAt(x: number, y: number, f: number) {
    const wx = (x - this.cx) / this.scale, wz = (y - this.cy) / this.scale; this.zoom = Math.max(ZMIN, Math.min(ZMAX, this.zoom * f));
    const s = this.fit * this.zoom; this.vx = wx - (x - this.W / 2) / s; this.vz = wz - (y - this.H / 2) / s; this.view();
  }
  private view() {
    this.vx = Math.max(-MAP_HALF, Math.min(MAP_HALF, this.vx)); this.vz = Math.max(-MAP_HALF, Math.min(MAP_Z1, this.vz));
    this.scale = this.fit * this.zoom; this.cx = this.W / 2 - this.vx * this.scale; this.cy = this.H / 2 - this.vz * this.scale; this.dirty = this.moved = true;
  }

  // ---------------------------------------------------------------- "More" on desktop
  private list() {
    const q = this.q.value.trim().toLowerCase(), f = this.found; f.textContent = '';
    const btn = (t: string, act: () => void) => { const b = document.createElement('button'); b.type = 'button'; b.textContent = t; b.onclick = act; f.append(b); };
    const show = (i: Item) => () => { this.pick = i; this.vx = i.x; this.vz = i.z; this.zoom = Math.max(this.zoom, 2); this.view(); };
    if (q) { for (const i of [...this.live, ...this.fixed].filter((i) => i.name.toLowerCase().includes(q)).sort((a, b) => this.dist(a) - this.dist(b)).slice(0, 6)) btn(`${i.name}, ${far(this.dist(i))}`, show(i)); if (!f.childElementCount) f.textContent = 'Nothing found'; return; }
    const at = this.pick ?? this.wp(), old = at ? this.stars.findIndex((s) => Math.hypot(s.x - at.x, s.z - at.z) < 5) : -1;
    if (at && old >= 0) btn('★ Remove the star here', () => { this.stars.splice(old, 1); this.saveStars(); });
    else if (at && this.stars.length < MAX_STARS) btn('☆ Star this place', () => { this.stars.push({ name: this.pick && this.pick.kind !== 'spot' ? this.pick.name : this.nameAt(at), x: at.x, z: at.z, at: Date.now() }); this.saveStars(); });
    for (const i of this.fixed) if (i.kind === 'star') btn(`★ ${i.name}, ${far(this.dist(i))}`, show(i));
    if (!f.childElementCount) f.textContent = 'Click a place on the map, then star it here.';
  }
  private saveStars() { try { localStorage.setItem(STARS, JSON.stringify(this.stars)); } catch { /* private mode */ } this.collectFixed(); this.moved = true; this.list(); }

  // ---------------------------------------------------------------- drawing
  private resize() {
    this.W = innerWidth; this.H = innerHeight; this.dpr = Math.min(2, devicePixelRatio || 1); this.sized = false;
    for (const c of [this.canvas, this.base]) { const w = Math.round(this.W * this.dpr), h = Math.round(this.H * this.dpr); if (c.width !== w || c.height !== h) { c.width = w; c.height = h; } }
    this.fit = (Math.min(this.W, this.H) / (2 * VIEW)) * 0.96; this.measure(); this.view();
  }
  /** names keep clear of the buttons */
  private measure() {
    this.taken = []; for (const e of this.root.querySelectorAll<HTMLElement>('#bm-filter,#bm-more,#bm-x,#bm-side,#bm-bar,#bm-panel')) { const b = e.getBoundingClientRect(); if (b.width) this.taken.push({ x: b.left - 4, y: b.top - 4, w: b.width + 8, h: b.height + 8 }); }
    const f = this.filterBtn.getBoundingClientRect(), m = this.root.querySelector('#bm-more') as HTMLElement; if (f.width) m.style.left = `${Math.round(f.right + 8)}px`; this.moved = true;
  }
  /** land, streets and blocks: only when the view has come to rest, or five times a second while it moves (between that the last one is shifted and scaled) */
  private drawBase(now: number) {
    const c = this.bctx, S = this.scale, k = this.dpr, { PITCH, HALF, ROAD, BLOCK, EXTENT } = City, out = EXTENT + ROAD / 2 + City.SIDEWALK, city = this.game.city;
    c.setTransform(k, 0, 0, k, 0, 0); c.fillStyle = '#0a304e'; c.fillRect(0, 0, this.W, this.H);
    c.setTransform(k * S, 0, 0, k * S, k * this.cx, k * this.cy); c.imageSmoothingQuality = 'high';
    c.drawImage(getMapLayers(city).terrain, -MAP_HALF, -MAP_HALF, 2 * MAP_HALF, MAP_H);
    c.fillStyle = '#b5a888'; c.fillRect(-out, out, 2 * out, 590 - out); c.fillStyle = '#5d5247'; c.fillRect(-645, -out, 645 - out, 2 * out);
    c.fillStyle = '#59616b'; c.fillRect(-out, -out, 2 * out, 2 * out);
    const tint = (this.game as any).gangTerritories?.mapTint as ((k: string) => string | null) | undefined;
    for (let i = -HALF; i < HALF; i++) for (let j = -HALF; j < HALF; j++) {
      const d = city.districtAt((i + 0.5) * PITCH, (j + 0.5) * PITCH), x = i * PITCH + ROAD / 2, z = j * PITCH + ROAD / 2, own = tint?.call((this.game as any).gangTerritories, d.key);
      c.fillStyle = `#${d.palette[0].toString(16).padStart(6, '0')}`; c.fillRect(x, z, BLOCK, BLOCK); c.fillStyle = 'rgba(22,28,36,.68)'; c.fillRect(x, z, BLOCK, BLOCK); // the district's colour, quiet
      if (own) { c.globalAlpha = 0.45; c.fillStyle = own; c.fillRect(x, z, BLOCK, BLOCK); c.globalAlpha = 1; }
    }
    drawRoads(c, city.rural?.roads ?? [], 1.6 / S, 6 / S); drawSites(c, city, 1.6 / S);
    c.setTransform(k, 0, 0, k, 0, 0); c.fillStyle = 'rgba(8,14,22,.22)'; c.fillRect(0, 0, this.W, this.H);
    const b = this.bView; b.cx = this.cx; b.cy = this.cy; b.scale = S; b.at = now; this.dirty = false;
  }
  private px(p: V): [number, number] { return [this.cx + p.x * this.scale, this.cy + p.z * this.scale]; }
  private dot(x: number, y: number, r: number, fill: string) { const c = this.ctx; c.beginPath(); c.arc(x, y, r, 0, 7); c.fillStyle = fill; c.fill(); c.lineWidth = 2; c.strokeStyle = HB.ink; c.stroke(); }
  private width = (t: string) => { let w = this.tw.get(t); if (w === undefined) { this.ctx.font = `700 14px ${HB.font}`; w = this.ctx.measureText(t).width; this.tw.set(t, w); } return w; };

  private draw(now: number) {
    const g = this.game as any, c = this.ctx, k = this.dpr, b = this.bView, w = this.wp();
    if (this.dirty && (!this.ptr.size || now - b.at > 200)) this.drawBase(now);
    c.setTransform(k, 0, 0, k, 0, 0); const s = this.scale / b.scale;
    if (s !== 1 || b.cx !== this.cx || b.cy !== this.cy) { c.fillStyle = '#0a304e'; c.fillRect(0, 0, this.W, this.H); }
    c.drawImage(this.base, this.cx - b.cx * s, this.cy - b.cy * s, this.W * s, this.H * s);
    // where they search (PursuitTiers): the same circle as on the small map
    const sc = g.pursuit?.circle as { on: boolean; x: number; z: number; r: number; out: boolean } | undefined;
    if (sc?.on) { const [x, y] = this.px(sc); c.beginPath(); c.arc(x, y, sc.r * this.scale, 0, 7); c.fillStyle = sc.out ? 'rgba(62,224,143,.16)' : 'rgba(90,169,255,.24)'; c.fill(); c.lineWidth = 3; c.strokeStyle = sc.out ? HB.good : '#9fd0ff'; c.stroke(); }
    if (w) {
      const pts = g.gpsRoute?.points as V[] | undefined, last = pts?.[pts.length - 1], live = !!pts && pts.length > 1 && !!last && Math.hypot(last.x - w.x, last.z - w.z) < 25;
      c.beginPath(); (live ? pts! : [this.game.player.position, w]).forEach((p, i) => { const [x, y] = this.px(p); if (i) c.lineTo(x, y); else c.moveTo(x, y); });
      c.lineJoin = 'round'; c.setLineDash(live ? [] : [10, 8]); c.lineWidth = 7; c.strokeStyle = HB.ink; c.stroke(); c.lineWidth = 4; c.strokeStyle = GOAL_C; c.stroke(); c.setLineDash([]);
    }
    this.police.length = 0;
    for (const u of g.wanted?.units ?? []) { const car = u.car ?? u; if (car?.position && !car.destroyed) this.police.push({ name: '', kind: 'police', x: car.position.x, z: car.position.z, color: HB.danger }); }
    for (const q of g.frameBlips as Blip[]) if ((q.job || SEEN.has(q.color)) && (q.size ?? 0) < 60 && ![...this.live].some((i) => Math.hypot(i.x - q.x, i.z - q.z) < 4)) { const [x, y] = this.px(q); this.dot(x, y, 5, q.color); } // other players, helicopter, the job's people
    const p = this.game.player, pp = p.position, items = [{ name: '', kind: 'you', x: pp.x, z: pp.z, color: '#fff' } as Item, ...this.police, ...this.live, ...this.fixed];
    if (w && !this.live.some((i) => Math.hypot(i.x - w.x, i.z - w.z) < 25)) items.push({ name: this.nameAt(w), kind: 'goal', x: w.x, z: w.z, color: GOAL_C });
    if (this.pick && !items.includes(this.pick)) items.push(this.pick);
    this.placed = layout(items, { cx: this.cx, cy: this.cy, scale: this.scale, zoom: this.zoom, W: this.W, H: this.H, filter: this.filter, taken: this.taken, width: this.width, pick: this.pick });
    c.textAlign = 'center'; c.textBaseline = 'middle'; c.lineJoin = 'round';
    const blink = Math.floor(now / 250) % 2;
    for (let i = this.placed.length - 1; i >= 0; i--) { // the important ones last, on top
      const { it, sx, sy, lx, ly } = this.placed[i], kd = it.kind;
      if (kd === 'police') this.dot(sx, sy, 6, blink ? HB.danger : HB.info);
      else if (kd === 'goal' || kd === 'next') { this.dot(sx, sy, 9, it.color); c.beginPath(); c.arc(sx, sy, 3, 0, 7); c.fillStyle = '#fff'; c.fill(); }
      else if (kd === 'star') { c.font = `700 20px ${HB.font}`; c.lineWidth = 3; c.strokeStyle = HB.ink; c.strokeText('★', sx, sy); c.fillStyle = it.color; c.fillText('★', sx, sy); }
      else if (kd !== 'you' && kd !== 'district') this.dot(sx, sy, kd === 'place' ? 4.5 : 7, it.color);
      if (it === this.pick) { c.beginPath(); c.arc(sx, sy, 14, 0, 7); c.lineWidth = 3; c.strokeStyle = '#fff'; c.stroke(); }
      if (Number.isNaN(lx)) continue;
      c.font = `700 14px ${HB.font}`; c.lineWidth = 3.5; c.strokeStyle = 'rgba(6,10,16,.9)'; c.strokeText(it.name, lx, ly); c.fillStyle = kd === 'district' ? 'rgba(255,255,255,.72)' : kd === 'goal' ? GOAL_C : '#fff'; c.fillText(it.name, lx, ly);
    }
    const [x, y] = this.px(pp), yaw = p.vehicle ? p.vehicle.yaw : p.facing; c.save(); c.translate(x, y); c.rotate(Math.PI - yaw); c.beginPath(); c.moveTo(0, -13); c.lineTo(9, 10); c.lineTo(0, 5); c.lineTo(-9, 10); c.closePath(); c.fillStyle = GOAL_C; c.fill(); c.lineWidth = 2; c.strokeStyle = HB.ink; c.stroke(); c.restore();
  }

  /** from PlayHud, real seconds, after all features have pushed their dots; before the small map is drawn */
  update(dt: number, now: number) {
    const w = this.wp(); if (w) this.game.frameBlips.push({ x: w.x, z: w.z, color: '#ffd45a' });
    if (!this.wantOpen()) { this.hide(); return; }
    if (!this.on) this.show(); else if (this.sized) this.resize();
    this.listT -= dt; if (this.listT <= 0) { this.listT = 0.5; this.collectLive(); this.setBar(); }
    this.acc += dt; if (!this.moved && this.acc < 1 / 12) return;
    if (this.moved) this.setBar();
    this.acc = 0; this.moved = false; this.draw(now); if (this.dirty) this.moved = true;
  }
  debug() { return { active: this.on, visible: this.on, latched: this.latched, zoom: +this.zoom.toFixed(2), filter: this.filter, names: this.placed.filter((p) => !Number.isNaN(p.lx)).map((p) => p.it.name), symbols: this.placed.length, bar: this.barKey, pick: this.pick?.name ?? null }; }
}

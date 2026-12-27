import * as THREE from 'three';
import type { Game, System } from '../core/Game';
import { City } from '../world/City';
import { IS_TOUCH } from '../core/Tier';
import { DISTRICTS } from '../world/Layout';
import { MAP_H, MAP_HALF, MAP_Z1, POI_STYLE, drawRoads, drawSites, getMapLayers, outskirtsPois } from './MapTerrain';

/** Representative world point per district (same spots as the static labels). */
const DISTRICT_ANCHORS: Record<string, [number, number]> = {
  'Crown Heights': [0, 0], Midline: [-150, -150], 'Neon Strip': [150, 150],
  'Rust Docks': [-350, 0], 'Palm Flats': [350, -150], 'Sunset Shore': [0, 350],
};

/** Half-extent (m) of the square world shown on the map; the city plus coast margin. */
const VIEW = 620;
/** Zoom-out limit: whole +-1700 m world fits on screen. */
const MIN_ZOOM = 0.3;

interface SearchHit { name: string; kind: 'district' | 'landmark' | 'saved' | 'recent'; x: number; z: number; at?: number }
interface SavedWaypoint { name: string; x: number; z: number; at?: number; renamed?: boolean }
const SAVED_KEY = 'havocbay-saved-waypoints';
const MAX_SAVED = 8;
const RECENT_KEY = 'havocbay-recent-waypoints';
const FOLLOW_ZOOM_KEY = 'havocbay-follow-zoom';

/** Full-screen map held with Tab. Static grid/blocks/districts are cached to an offscreen
 *  canvas; only the player, police, landmarks and waypoint are redrawn per frame.
 *  Click sets (game as any).waypoint = {x, z} for the GPS system (L4). */
export class BigMap implements System {
  private root: HTMLDivElement;
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private staticCanvas = document.createElement('canvas');
  private staticCtx: CanvasRenderingContext2D;
  private open = false;
  private dirty = true;
  private needResize = true;
  private scale = 1;
  private baseScale = 1;
  private cx = 0;
  private cy = 0;
  private dpr = 1;
  private zoom = 1;
  private viewX = 0;
  private viewZ = 0;
  private pointers = new Map<number, { x: number; y: number }>();
  private saved: SavedWaypoint[] = BigMap.loadSaved();
  private recents: SavedWaypoint[] = BigMap.loadRecents();
  private starState = '';
  private dragStart: { x: number; y: number; t: number } | null = null;
  private pendingClick: { clientX: number; clientY: number; button: number; timer: ReturnType<typeof setTimeout> } | null = null;
  private lastClickAt = 0;
  private lastClickX = 0;
  private lastClickY = 0;
  private panned = false;
  private pinchDist = 0;
  private lastCompass = '';
  private lastEtaSample: { eta: number; at: number; wx: number; wz: number } | null = null;
  private trafficFlashUntil = -1;
  private trafficDelta = 0;
  private lastClosedTrafficToastAt = -9999;
  private lastClosedClearingToastAt = -9999;
  private etaPeak = -1;
  private etaPeakUntil = -1;
  private peakDecayUntil = -1;
  private clearingFlashUntil = -1;
  private clearingDelta = 0;
  private hover: { x: number; z: number } | null = null;
  private highlight: { x: number; z: number; start: number; name?: string; kind?: 'landmark' | 'district' | 'saved' | 'recent'; dur?: number; gps?: boolean } | null = null;
  private followPlayer = false;
  private clampTimer: ReturnType<typeof setTimeout> | null = null;
  private followPulseTimer: ReturnType<typeof setTimeout> | null = null;
  private lastFollowRecenterPulseAt = -9999;
  private lastWheelClampFlashAt = -9999;
  private trafficChip: HTMLDivElement | null = null;
  private trafficChipShown = false;
  private trafficChipText = '';
  private lastSuggestRefresh = -Infinity;

  constructor(private game: Game) {
    this.root = document.createElement('div');
    this.root.id = 'bigmap';
    this.root.innerHTML = `
      <canvas id="bigmap-canvas"></canvas>
      <div id="bigmap-legend">
        <h4>HAVOC BAY</h4>
        <div><i style="background:#fff"></i>You</div>
        <div><i style="background:linear-gradient(90deg,#ff3344 50%,#3377ff 50%)"></i>Police</div>
        <div><i style="background:rgba(90,169,255,.3);border:2px solid #9fd0ff;border-radius:50%;box-sizing:border-box"></i>Police search here: get out of it</div>
        <div><i style="background:#ffd45a"></i>GPS waypoint</div>
        <div><i class="ring"></i>Arrival ring (12 m) — arrives inside</div>
        <div><i class="ring green"></i>Arrival ring — green within 30 m · clears inside 12 m</div>
        <div><i style="background:#ff4fa3;border-radius:50%"></i>Job to start</div>
        <div><i style="background:#4dd8ff"></i>Landmark</div>
        <div><i style="background:#ffd25a"></i>Garage · <i style="background:#ffa030"></i>near-full 6–7/8 · <i style="background:#ff4040"></i>full 8/8</div>
        <div><i style="background:#0e3a55"></i>Sea / reservoir</div>
        <div><i style="background:#f0d77a"></i>Highway · <i style="background:#9b7a52"></i>Dirt</div>
        <div><i style="background:#c9d2dc"></i>Bridge · <i style="background:#5a5f68"></i>Airstrip</div>
        <div><i style="background:#ffd9a0"></i>Skyline tower</div>
        <div><i style="background:rgba(255,212,90,.6)"></i>Your turf</div>
        <div><i style="background:rgba(255,51,68,.55)"></i>Rival turf</div>
        <p>Blocks are tinted by district; turf tint overlays crew control.</p>
      </div>
      <div id="bigmap-search"><div id="bigmap-search-head"><input id="bigmap-q" placeholder="Jump to district or landmark…" autocomplete="off" spellcheck="false"><span id="bigmap-star-count" title="Favourites stored">★ 0/8</span></div><button type="button" id="bigmap-star" disabled>★ STAR WAYPOINT (S)</button><div id="bigmap-suggest"></div>
      <div id="bigmap-compass" hidden><span id="bigmap-bearing-arrow">▲</span><span id="bigmap-bearing-text"></span></div>
      <div id="bigmap-zoom" role="group" aria-label="Map zoom">
        <div id="bigmap-follow-chip" hidden>◎ FOLLOWING YOU<span id="bigmap-follow-stop" title="Stop following — click the ◎ button">◎ STOP</span></div>
        <button type="button" id="bigmap-zoom-in" title="Zoom in (+)">+</button>
        <button type="button" id="bigmap-zoom-out" title="Zoom out (−)">−</button>
        <button type="button" id="bigmap-zoom-reset" title="Reset view: whole city, centred on you (0)">⟲</button>
        <button type="button" id="bigmap-follow" title="Follow player (F) · Shift+F re-centres at saved zoom">◎</button>
        <button type="button" id="bigmap-help" title="More key hints (?)">?</button>
        <div id="bigmap-zoom-label">100%</div>
      </div>
      <div id="bigmap-hint">CLICK set GPS &nbsp;·&nbsp; RIGHT-CLICK clear &nbsp;·&nbsp; WHEEL zoom &nbsp;·&nbsp; DRAG pan &nbsp;·&nbsp; S star &nbsp;·&nbsp; F follow &nbsp;·&nbsp; ? more<span id="bigmap-hint-more" hidden> &nbsp;·&nbsp; HOLD TAB &nbsp;·&nbsp; HOVER preview &nbsp;·&nbsp; CLICK set GPS waypoint &nbsp;·&nbsp; S star it &nbsp;·&nbsp; × / DEL on ★ removes it &nbsp;·&nbsp; × / DEL on ↩ removes it &nbsp;·&nbsp; DOUBLE-CLICK ★ = rename &nbsp;·&nbsp; RIGHT-CLICK clear &nbsp;·&nbsp; WHEEL / + − zoom &nbsp;·&nbsp; 0 reset &nbsp;·&nbsp; F follow &nbsp;·&nbsp; F AGAIN re-centre &nbsp;·&nbsp; SHIFT+F re-centre + saved zoom &nbsp;·&nbsp; DRAG pan &nbsp;·&nbsp; DOUBLE-CLICK zoom (SHIFT = out · ALT = two steps · ALT+SHIFT = two steps out · CTRL = half-step · CTRL+SHIFT = half-step out) &nbsp;·&nbsp; DOUBLE-CLICK DISTRICT / LANDMARK = GPS &nbsp;·&nbsp; TYPE a district or landmark</span></div>`;
    const ui = document.getElementById('ui');
    if (ui) ui.appendChild(this.root);
    if (IS_TOUCH) { // fingers, not a mouse; layout: play.css (#bigmap on touch)
      this.root.querySelector('#bigmap-hint')!.textContent = 'TAP sets the route · DRAG moves · PINCH zooms · MAP closes';
      this.root.querySelector<HTMLInputElement>('#bigmap-q')!.placeholder = 'Find a place';
    }
    const style = document.createElement('style');
    style.textContent = `
      #bigmap { position:fixed; inset:0; background:rgba(5,10,16,.88); display:none; pointer-events:auto; z-index:30; }
      #bigmap.on { display:block; }
      #bigmap-canvas { position:absolute; inset:0; width:100%; height:100%; cursor:crosshair; }
      #bigmap-legend { position:fixed; top:20px; right:22px; max-height:calc(100vh - 300px); overflow-y:auto; background:rgba(6,10,16,.82); border:1px solid rgba(120,200,255,.35); border-radius:10px; padding:clamp(6px,1.2vh,10px) 14px; font-size:clamp(11px,1.9vh,14px); text-shadow:none; z-index:2; }
      #bigmap-legend h4 { margin:0 0 6px; font-family:'Bebas Neue'; letter-spacing:3px; font-size:20px; color:#ffe27a; }
      #bigmap-legend div { display:flex; align-items:center; gap:8px; line-height:1.6; }
      #bigmap-legend i { width:12px; height:12px; border-radius:3px; flex:none; }
      #bigmap-legend i.ring { width:16px; height:16px; border-radius:50%; background:transparent; border:2px dashed rgba(255,212,90,.9); box-sizing:border-box; }
      #bigmap-legend i.ring.green { border-color:rgba(80,255,140,.9); }
      #bigmap-legend p { margin:6px 0 0; opacity:.65; font-size:12.5px; }
      #bigmap-hint-more[hidden] { display:none; }
      #bigmap-hint { position:fixed; left:50%; bottom:18px; transform:translateX(-50%); box-sizing:border-box; width:max-content; max-width:calc(100vw - 200px); text-align:center; line-height:1.35; font-size:clamp(10px,1.7vh,14px); font-weight:700; letter-spacing:1px; background:rgba(0,0,0,.6); padding:5px 14px; border-radius:8px; white-space:normal; pointer-events:none; z-index:2; }
      #bigmap-suggest button[data-kind="landmark"] { border-left:3px solid #4dd8ff; }
      #bigmap-search { position:fixed; top:20px; left:22px; width:clamp(190px,18vw,250px); max-height:calc(100vh - 130px); overflow-y:auto; overflow-x:hidden; z-index:2; }
      #bigmap-search-head { display:flex; align-items:center; gap:6px; }
      #bigmap-q { flex:1 1 auto; min-width:0; box-sizing:border-box; background:rgba(6,10,16,.85); border:1px solid rgba(120,200,255,.45); border-radius:8px; color:#fff; padding:9px 12px; font-size:15px; font-family:Rajdhani,sans-serif; letter-spacing:1px; outline:none; }
      #bigmap-star-count { flex:none; font-family:Rajdhani,sans-serif; font-size:14px; font-weight:700; letter-spacing:1px; color:#ffe27a; background:rgba(6,10,16,.85); border:1px solid rgba(255,212,90,.5); border-radius:8px; padding:9px 8px; }
      #bigmap-q:focus { border-color:#ffd45a; }
      #bigmap-star { margin-top:6px; width:100%; box-sizing:border-box; background:rgba(6,10,16,.85); border:1px solid rgba(255,212,90,.5); border-radius:8px; color:#ffe27a; padding:7px 12px; font-size:14px; font-family:Rajdhani,sans-serif; font-weight:700; letter-spacing:1px; cursor:pointer; }
      #bigmap-star:disabled { opacity:.35; cursor:default; }
      #bigmap-star.saved { background:rgba(255,212,90,.25); }
      #bigmap-star.full { background:rgba(255,160,48,.22); border-color:#ffa030; color:#ffc266; box-shadow:0 0 10px rgba(255,160,48,.45); }
      #bigmap-suggest { margin-top:6px; display:none; max-height:calc(100vh - 240px); overflow-y:auto; }
      #bigmap-suggest.on { display:block; }
      #bigmap-suggest button { display:block; width:100%; text-align:left; background:rgba(6,10,16,.85); border:1px solid rgba(120,200,255,.25); border-bottom:none; color:#dff6ff; padding:7px 12px; font-size:14px; font-family:Rajdhani,sans-serif; cursor:pointer; }
      #bigmap-suggest button:last-child { border-bottom:1px solid rgba(120,200,255,.25); border-radius:0 0 8px 8px; }
      #bigmap-suggest button:hover { background:rgba(255,212,90,.25); }
      #bigmap-suggest button[data-kind="recent"] { border-left:3px solid #4dd8ff; }
      #bigmap-suggest button[data-prefix="1"] { border-left:3px solid #ffd45a; }
      #bigmap-suggest button .prefix-tier { display:inline-block; color:#ffd45a; font-weight:700; margin-right:6px; text-shadow:0 0 6px rgba(255,212,90,.8); }
      #bigmap-suggest button[data-clear-recents] { text-align:center; color:#ff9a7a; border-top:1px dashed rgba(255,154,122,.5); }
      #bigmap-suggest button[data-clear-recents]:hover { background:rgba(255,85,68,.25); color:#fff; }
      #bigmap-suggest button[data-kind="saved"] [data-delete], #bigmap-suggest button[data-kind="recent"] [data-delete] { float:right; font-size:16px; line-height:1; color:#ff9a7a; padding:0 2px; }
      #bigmap-suggest button[data-kind="saved"] [data-delete]:hover, #bigmap-suggest button[data-kind="recent"] [data-delete]:hover { color:#fff; }
      #bigmap-compass { position:fixed; top:20px; z-index:2; max-width:calc(100vw - 2 * (clamp(190px,18vw,250px) + 40px)); left:50%; transform:translateX(-50%); display:flex; align-items:center; gap:8px; background:rgba(6,10,16,.82); border:1px solid rgba(255,212,90,.5); border-radius:20px; padding:6px 16px; font-size:16px; font-weight:700; letter-spacing:2px; color:#ffe27a; }
      #bigmap-compass[hidden] { display:none; }
      #bigmap-zoom { position:fixed; right:22px; bottom:18px; display:flex; flex-direction:column; align-items:stretch; gap:6px; z-index:2; }
      #bigmap-follow-chip { text-align:center; font-family:'Bebas Neue',sans-serif; font-size:15px; letter-spacing:2px; color:#ffe27a; background:rgba(255,212,90,.18); border:1px solid rgba(255,212,90,.7); border-radius:8px; padding:5px 4px; box-shadow:0 0 10px rgba(255,212,90,.45); }
      #bigmap-follow-chip[hidden] { display:none; }
      #bigmap-follow-stop { display:inline-block; margin-left:9px; padding-left:9px; border-left:1px solid rgba(255,212,90,.45); font-size:12px; letter-spacing:1px; color:#c7d6e2; opacity:.65; }
      #bigmap-follow-chip.pulse { animation: bigmap-follow-pulse .55s ease-out; }
      @keyframes bigmap-follow-pulse { 0% { transform:scale(1.12); background:rgba(255,226,122,.45); box-shadow:0 0 22px rgba(255,226,122,.95); } 100% { transform:scale(1); } }
      #bigmap-zoom button { width:clamp(34px,6vh,46px); height:clamp(34px,6vh,46px); margin:0; padding:0; background:rgba(6,10,16,.88); border:1px solid rgba(255,212,90,.55); border-radius:10px; color:#ffe27a; font-family:'Bebas Neue',sans-serif; font-size:26px; line-height:1; cursor:pointer; }
      #bigmap-zoom button:hover:not(:disabled) { background:rgba(255,212,90,.28); color:#fff; }
      #bigmap-zoom button:disabled { opacity:.35; cursor:default; }
      #bigmap-follow.active { background:rgba(255,212,90,.45); color:#fff; box-shadow:0 0 10px rgba(255,212,90,.6); }
      #bigmap-zoom-label { text-align:center; font-size:12px; font-weight:700; letter-spacing:1px; color:#dff6ff; background:rgba(6,10,16,.82); border:1px solid rgba(120,200,255,.3); border-radius:8px; padding:4px 0; }
      #bigmap-zoom-label.clamp-in { color:#ffd45a; border-color:#ffd45a; box-shadow:0 0 10px rgba(255,212,90,.7); }
      #bigmap-zoom-label.clamp-out { color:#ff7a6b; border-color:#ff5544; box-shadow:0 0 10px rgba(255,85,68,.7); }
      #bigmap-zoom-label.clamp-two { font-size:13px; }
      #bigmap-bearing-arrow { display:inline-block; transition:none; }`;
    document.head.appendChild(style);
    // L426: closed-map traffic chip, stacked just above the speedo in #rg-br.
    const br = document.getElementById('rg-br');
    if (br) {
      this.trafficChip = document.createElement('div');
      this.trafficChip.id = 'bigmap-traffic-chip';
      this.trafficChip.style.display = 'none';
      const speedo = br.querySelector('#speedo');
      if (speedo) br.insertBefore(this.trafficChip, speedo); else br.appendChild(this.trafficChip);
      const chipStyle = document.createElement('style');
      chipStyle.textContent = `
        #bigmap-traffic-chip { align-self:flex-end; font-family:'Bebas Neue',sans-serif; font-size:clamp(14px,2vh,19px); letter-spacing:2px;
          color:#ff9a7a; background:rgba(60,8,8,.88); border:1px solid rgba(255,90,60,.8); border-radius:8px;
          padding:3px 12px; box-shadow:0 0 12px rgba(255,90,60,.35); text-align:center; }`;
      document.head.appendChild(chipStyle);
    }
    this.canvas = this.root.querySelector('#bigmap-canvas')!;
    (this.game as any).bigMap = this;
    this.ctx = this.canvas.getContext('2d')!;
    this.staticCtx = this.staticCanvas.getContext('2d')!;
    this.canvas.addEventListener('pointerdown', (e) => this.onPointerDown(e));
    this.canvas.addEventListener('pointermove', (e) => this.onPointerMove(e));
    this.canvas.addEventListener('pointerup', (e) => this.onPointerUp(e));
    this.canvas.addEventListener('pointercancel', () => { this.pointers.clear(); this.dragStart = null; this.pinchDist = 0; this.hover = null; this.clearPendingClick(); });
    this.canvas.addEventListener('pointerleave', () => { this.hover = null; });
    this.canvas.addEventListener('wheel', (e) => { e.preventDefault(); this.onWheel(e); }, { passive: false });
    this.canvas.addEventListener('contextmenu', (e) => e.preventDefault());
    window.addEventListener('resize', () => { this.needResize = true; });
    const q = this.root.querySelector<HTMLInputElement>('#bigmap-q')!;
    const suggest = this.root.querySelector<HTMLDivElement>('#bigmap-suggest')!;
    q.addEventListener('input', () => this.renderSuggest(q.value, suggest));
    q.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        const hit = this.matches(q.value)[0];
        if (hit) hit.kind === 'saved' ? this.selectSaved(hit) : hit.kind === 'recent' ? this.selectRecent(hit) : this.jumpToHit(hit);
        else this.game.bus.emit('toast', { big: 'NO MATCH', small: q.value });
      }
      if (e.key === 'Escape') q.blur();
    });
    const hitFromBtn = (btn: HTMLButtonElement): SearchHit => ({ name: btn.dataset.name!, kind: (btn.dataset.kind === 'landmark' || btn.dataset.kind === 'saved' || btn.dataset.kind === 'recent' ? btn.dataset.kind : 'district') as SearchHit['kind'], x: Number(btn.dataset.x), z: Number(btn.dataset.z) });
    suggest.addEventListener('mousedown', (e) => {
      if ((e.target as HTMLElement).closest('[data-clear-recents]')) {
        e.preventDefault();
        this.clearRecents();
        this.renderSuggest(q.value, suggest);
        return;
      }
      const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('[data-name]');
      if (!btn) return;
      e.preventDefault();
      const hit = hitFromBtn(btn);
      // L184: × on a ★ suggestion deletes the favourite instead of selecting it.
      // L421: × on a ↩ Recent suggestion deletes that recent entry instead of selecting it.
      if ((e.target as HTMLElement).closest('[data-delete]') && hit.kind === 'saved') {
        this.deleteSaved(hit);
        this.renderSuggest(q.value, suggest);
        return;
      }
      if ((e.target as HTMLElement).closest('[data-delete]') && hit.kind === 'recent') {
        this.deleteRecent(hit);
        this.renderSuggest(q.value, suggest);
        return;
      }
      if (hit.kind === 'saved') this.selectSaved(hit); else if (hit.kind === 'recent') this.selectRecent(hit); else this.jumpToHit(hit);
      q.value = hit.name; this.renderSuggest(q.value, suggest);
    });
    suggest.addEventListener('keydown', (e) => {
      if ((e.key === 'Enter' || e.key === ' ') && (e.target as HTMLElement).closest?.('[data-clear-recents]')) {
        e.preventDefault();
        this.clearRecents();
        this.renderSuggest(q.value, suggest);
        return;
      }
      // L184: Delete on a focused ★ suggestion removes the favourite.
      // L421: Delete on a focused ↩ Recent suggestion removes that recent entry.
      if (e.key !== 'Delete') return;
      const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('[data-name]');
      if (!btn || (btn.dataset.kind !== 'saved' && btn.dataset.kind !== 'recent')) return;
      e.preventDefault();
      if (btn.dataset.kind === 'recent') this.deleteRecent(hitFromBtn(btn));
      else this.deleteSaved(hitFromBtn(btn));
      this.renderSuggest(q.value, suggest);
    });
    // L183/L417/L419: double-clicking a landmark or district suggestion sets GPS
    // too and re-arms the highlight ring (gold, 3 s). Fires after the two mousedown
    // jumps, so the GPS set lands on top.
    // L185: double-clicking a ★ suggestion prompts for a custom name instead.
    suggest.addEventListener('dblclick', (e) => {
      const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('[data-name]');
      if (!btn) return;
      const hit = hitFromBtn(btn);
      if (hit.kind === 'saved') {
        if (this.renameSaved(hit)) this.renderSuggest(q.value, suggest);
        return;
      }
      // L875: double-clicking a ↩ Recent suggestion renames it in place.
      if (hit.kind === 'recent') {
        if (this.renameRecent(hit)) this.renderSuggest(q.value, suggest);
        return;
      }
      if (hit.kind !== 'landmark' && hit.kind !== 'district') return;
      this.jumpToHit(hit, true);
      q.value = hit.name; this.renderSuggest(q.value, suggest);
    });
    this.root.querySelector<HTMLButtonElement>('#bigmap-star')!.addEventListener('click', () => this.starWaypoint());
    const toggleHelp = () => { if (IS_TOUCH) { this.root.classList.toggle('legend'); return; } const m = this.root.querySelector<HTMLElement>('#bigmap-hint-more')!; m.hidden = !m.hidden; };
    this.root.querySelector<HTMLButtonElement>('#bigmap-help')!.addEventListener('click', toggleHelp);
    window.addEventListener('keydown', (e) => { if (this.open && (e.key === '?' || (e.key === '/' && e.shiftKey)) && (e.target as HTMLElement)?.tagName !== 'INPUT') toggleHelp(); });
    this.root.querySelector<HTMLButtonElement>('#bigmap-zoom-in')!.addEventListener('click', () => this.zoomBy(1.4));
    this.root.querySelector<HTMLButtonElement>('#bigmap-zoom-out')!.addEventListener('click', () => this.zoomBy(1 / 1.4));
    this.root.querySelector<HTMLButtonElement>('#bigmap-zoom-reset')!.addEventListener('click', () => this.resetView());
    this.root.querySelector<HTMLButtonElement>('#bigmap-follow')!.addEventListener('click', () => this.setFollow(!this.followPlayer));
    window.addEventListener('keydown', (e) => {
      if (!this.open) return;
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA')) return;
      if (e.key === '0') { e.preventDefault(); this.resetView(); }
      else if (e.key === '+' || e.key === '=') { e.preventDefault(); this.zoomBy(1.4); }
      else if (e.key === '-' || e.key === '_') { e.preventDefault(); this.zoomBy(1 / 1.4); }
      else if (e.key === 's' || e.key === 'S') { e.preventDefault(); this.starWaypoint(); }
      else if (e.key === 'f' || e.key === 'F') { e.preventDefault(); if (this.followPlayer) { if (e.shiftKey) this.recenterFollowZoom(); else this.recenterFollow(); } else this.setFollow(true); }
      else if (e.key === 'Delete' && !(target as HTMLElement).closest?.('[data-name]')) {
        // L184: Delete with a starred waypoint active removes that favourite
        // (focused suggestions are handled by their own keydown listener).
        const wp = (this.game as any).waypoint as { x: number; z: number } | undefined;
        if (wp && this.savedNear(wp.x, wp.z)) { e.preventDefault(); this.deleteSaved({ name: '', kind: 'saved', x: wp.x, z: wp.z }); }
      }
    });
  }

  private toScreen(x: number, z: number): [number, number] {
    return [this.cx + x * this.scale, this.cy + z * this.scale];
  }

  private toWorld(sx: number, sy: number): [number, number] {
    return [(sx - this.cx) / this.scale, (sy - this.cy) / this.scale];
  }

  private onPointerDown(e: PointerEvent) {
    this.hover = null;
    this.canvas.setPointerCapture?.(e.pointerId);
    const r = this.canvas.getBoundingClientRect();
    this.pointers.set(e.pointerId, { x: e.clientX - r.left, y: e.clientY - r.top });
    if (this.pointers.size === 1) { this.dragStart = { x: e.clientX - r.left, y: e.clientY - r.top, t: performance.now() }; this.panned = false; }
    if (this.pointers.size === 2) {
      const [a, b] = [...this.pointers.values()];
      this.pinchDist = Math.hypot(a.x - b.x, a.y - b.y);
      this.dragStart = null;
    }
  }

  private onPointerMove(e: PointerEvent) {
    if (!this.pointers.has(e.pointerId)) {
      // Hover preview (L49/L190): ghost road-grid route + ETA, no waypoint set yet.
      const r = this.canvas.getBoundingClientRect();
      const [hx, hz] = this.toWorld(e.clientX - r.left, e.clientY - r.top);
      this.hover = { x: Math.max(-MAP_HALF, Math.min(MAP_HALF, hx)), z: Math.max(-MAP_HALF, Math.min(MAP_Z1, hz)) };
      return;
    }
    const p = this.pointers.get(e.pointerId);
    if (!p) return;
    const r = this.canvas.getBoundingClientRect();
    const nx = e.clientX - r.left, ny = e.clientY - r.top;
    p.x = nx; p.y = ny;
    if (this.pointers.size === 2 && this.pinchDist > 0) {
      const [a, b] = [...this.pointers.values()];
      const d = Math.hypot(a.x - b.x, a.y - b.y);
      if (d > 0) { this.zoomAt((a.x + b.x) / 2, (a.y + b.y) / 2, d / this.pinchDist); this.pinchDist = d; }
      return;
    }
    if (this.dragStart) {
      const dx = nx - this.dragStart.x, dy = ny - this.dragStart.y;
      if (Math.hypot(dx, dy) > 5) { this.panned = true; this.setFollow(false); }
      if (this.panned) {
        this.viewX -= dx / this.scale; this.viewZ -= dy / this.scale;
        this.applyView();
        this.dragStart = { x: nx, y: ny, t: performance.now() };
      }
    }
  }

  private clearPendingClick() {
    if (this.pendingClick) { clearTimeout(this.pendingClick.timer); this.pendingClick = null; }
  }

  private onPointerUp(e: PointerEvent) {
    const wasSingle = this.pointers.size === 1;
    this.pointers.delete(e.pointerId);
    if (this.pointers.size < 2) this.pinchDist = 0;
    if (!wasSingle || this.panned || !this.dragStart || performance.now() - this.dragStart.t > 400) { this.dragStart = null; this.clearPendingClick(); return; }
    this.dragStart = null;
    // Defer a click so a second press within 350 ms becomes a double-click
    // zoom instead of setting the waypoint twice (L178).
    const now = performance.now();
    if (e.button === 0 && this.pendingClick && now - this.lastClickAt < 350 &&
        Math.hypot(e.clientX - this.lastClickX, e.clientY - this.lastClickY) <= 12) {
      this.clearPendingClick();
      this.lastClickAt = 0;
      // L409: Alt double-click zooms two steps (1.4^2) instead of one.
      // L854: Ctrl double-click zooms one half-step (sqrt(1.4)) instead.
      // Shift still flips direction; Alt squares whatever step Ctrl chose,
      // so Ctrl+Alt lands on a full step and Ctrl+Shift halves outward.
      // L855: Alt+Shift squares the 1/1.4 out-step to 1/1.4^2 (two steps out).
      const halfStep = Math.sqrt(1.4);
      const step = e.ctrlKey ? (e.shiftKey ? 1 / halfStep : halfStep) : (e.shiftKey ? 1 / 1.4 : 1.4);
      const factor = e.altKey ? step * step : step;
      // L408: a double-click that cannot move the zoom (already at a limit)
      // flashes the zoom label instead of feeling dead.
      const beforeZoom = this.zoom;
      const clamped = Math.max(MIN_ZOOM, Math.min(6, beforeZoom * factor));
      const hitLimit = Math.abs(clamped - beforeZoom * factor) > 1e-9;
      const r = this.canvas.getBoundingClientRect();
      this.zoomAt(e.clientX - r.left, e.clientY - r.top, factor);
      // L853: an Alt (two-step) double-click that lands on a limit — even a
      // partial clamp from e.g. 4x — flashes the two-step factor, not a
      // plain one-step clamp. Single-step keeps the L408 no-move flash.
      if (e.altKey && hitLimit && Math.abs(factor - 1) > 1e-9) this.flashZoomClamp(factor, true);
      else if (Math.abs(clamped - beforeZoom) < 1e-9 && Math.abs(factor - 1) > 1e-9) this.flashZoomClamp(factor);
      return;
    }
    this.clearPendingClick();
    this.lastClickAt = now; this.lastClickX = e.clientX; this.lastClickY = e.clientY;
    const entry = { clientX: e.clientX, clientY: e.clientY, button: e.button, timer: 0 as unknown as ReturnType<typeof setTimeout> };
    entry.timer = setTimeout(() => { if (this.pendingClick === entry) this.pendingClick = null; this.onClick(entry.clientX, entry.clientY, entry.button); }, 260);
    this.pendingClick = entry;
  }

  private onWheel(e: WheelEvent) {
    const factor = Math.exp(-Math.sign(e.deltaY) * 0.18);
    // L836: a wheel tick at a zoom limit cannot move the zoom — flash the
    // label (gold in / red out) instead of feeling dead, throttled to
    // once per 300 ms so a wheel spin does not strobe.
    const clamped = Math.max(MIN_ZOOM, Math.min(6, this.zoom * factor));
    if (Math.abs(clamped - this.zoom) < 1e-9 && Math.abs(factor - 1) > 1e-9) {
      const now = performance.now();
      if (now - this.lastWheelClampFlashAt >= 300) {
        this.lastWheelClampFlashAt = now;
        this.flashZoomClamp(factor);
      }
      return;
    }
    // Zoom anchored on the player's screen position, so the player stays put.
    const [px, py] = this.toScreen(this.game.player.position.x, this.game.player.position.z);
    this.zoomAt(px, py, factor);
  }

  private static loadFollowZoom(): number | null {
    try {
      const v = Number(localStorage.getItem(FOLLOW_ZOOM_KEY));
      return Number.isFinite(v) && v >= MIN_ZOOM && v <= 6 ? v : null;
    } catch { return null; }
  }

  private saveFollowZoom() {
    try { localStorage.setItem(FOLLOW_ZOOM_KEY, String(this.zoom)); } catch { /* storage unavailable */ }
  }

  /** L413: chip shows follow state only; follow stays locked while the player is
   *  still (no auto-unlock timer) — pan/zoom/reset/jump still unlock via setFollow(false). */
  private syncFollowChip() {
    const chip = this.root.querySelector<HTMLElement>('#bigmap-follow-chip');
    if (chip && chip.hidden === this.followPlayer) chip.hidden = !this.followPlayer;
  }

  private setFollow(on: boolean) {
    if (this.followPlayer === on && on) { this.syncFollowChip(); return; }
    const wasFollowing = this.followPlayer;
    this.followPlayer = on;
    const btn = this.root.querySelector<HTMLButtonElement>('#bigmap-follow');
    if (btn) btn.classList.toggle('active', on);
    this.syncFollowChip();
    if (on) {
      // L412: restore the last follow-mode zoom instead of whatever zoom
      // the map happened to be at (often whole-city) when F is pressed.
      const saved = BigMap.loadFollowZoom();
      let restored = false;
      if (saved !== null && Math.abs(saved - this.zoom) > 1e-9) { this.zoom = saved; restored = true; }
      else if (saved === null) this.saveFollowZoom();
      this.viewX = this.game.player.position.x; this.viewZ = this.game.player.position.z;
      this.applyView();
      // L862: a persisted follow zoom other than 100% flashes gold so the
      // restore reads at a glance, not only in the toast below.
      if (saved !== null && Math.abs(saved - 1) > 1e-9) this.flashFollowZoomRestore();
      this.game.bus.emit('toast', { big: 'MAP FOLLOWING YOU', small: restored ? `${Math.round(this.zoom * 100)}% · F re-centres · ◎ to stop` : 'F re-centres · ◎ to stop · pan/zoom unlocks' });
    } else if (wasFollowing) {
      this.clearFollowPulse();
      this.saveFollowZoom();
    }
  }

  private clearFollowPulse() {
    if (this.followPulseTimer) { clearTimeout(this.followPulseTimer); this.followPulseTimer = null; }
    const chip = this.root.querySelector<HTMLElement>('#bigmap-follow-chip');
    if (chip) chip.classList.remove('pulse');
  }

  /** L863: pulse the FOLLOWING chip on a follow re-centre (throttled to 1/s). */
  private flashFollowChip() {
    const now = performance.now();
    if (now - this.lastFollowRecenterPulseAt < 1000) return;
    this.lastFollowRecenterPulseAt = now;
    const chip = this.root.querySelector<HTMLElement>('#bigmap-follow-chip');
    if (!chip) return;
    chip.classList.remove('pulse');
    void chip.offsetWidth;
    chip.classList.add('pulse');
    if (this.followPulseTimer) clearTimeout(this.followPulseTimer);
    this.followPulseTimer = setTimeout(() => { chip.classList.remove('pulse'); this.followPulseTimer = null; }, 550);
  }

  /** L414: F while already following re-centres on the player instead of toggling
   *  follow off; the ◎ button and pan/zoom remain the ways to unlock follow. */
  private recenterFollow() {
    if (!this.followPlayer) return;
    this.viewX = this.game.player.position.x; this.viewZ = this.game.player.position.z;
    this.applyView();
    this.syncFollowChip();
    this.flashFollowChip();
  }

  /** L865: Shift+F while following re-centres and restores the L412 saved
   *  follow zoom (zoom changes unlock follow, so the saved value may differ
   *  from the current zoom if follow was re-armed); follow stays locked. */
  private recenterFollowZoom() {
    if (!this.followPlayer) return;
    const saved = BigMap.loadFollowZoom();
    if (saved !== null && Math.abs(saved - this.zoom) > 1e-9) this.zoom = saved;
    else if (saved === null) this.saveFollowZoom();
    this.viewX = this.game.player.position.x; this.viewZ = this.game.player.position.z;
    this.applyView();
    this.syncFollowChip();
    this.flashFollowChip();
    if (saved !== null && Math.abs(saved - 1) > 1e-9) this.flashFollowZoomRestore();
  }

  private flashZoomClamp(factor: number, twoStep = false) {
    const label = this.root.querySelector<HTMLElement>('#bigmap-zoom-label');
    if (!label) return;
    label.classList.remove('clamp-in', 'clamp-out', 'clamp-two');
    void label.offsetWidth;
    label.classList.add(factor > 1 ? 'clamp-in' : 'clamp-out');
    // L853: two-step (Alt) clamps show the denied factor, e.g. "600% ×1.96"
    // or "30% ×0.51", so the clamp reads as two steps denied, not one.
    if (twoStep) { label.classList.add('clamp-two'); label.textContent = `${Math.round(this.zoom * 100)}% ×${factor.toFixed(2)}`; }
    if (this.clampTimer) clearTimeout(this.clampTimer);
    this.clampTimer = setTimeout(() => { label.classList.remove('clamp-in', 'clamp-out', 'clamp-two'); label.textContent = `${Math.round(this.zoom * 100)}%`; this.clampTimer = null; }, 650);
  }

  /** L862: flash the zoom label gold at the restored follow zoom for 0.8 s,
   *  reusing the L408 clamp-flash timer so a clamp flash cannot overlap it. */
  private flashFollowZoomRestore() {
    const label = this.root.querySelector<HTMLElement>('#bigmap-zoom-label');
    if (!label) return;
    label.classList.remove('clamp-in', 'clamp-out', 'clamp-two');
    void label.offsetWidth;
    label.classList.add('clamp-in');
    label.textContent = `${Math.round(this.zoom * 100)}%`;
    if (this.clampTimer) clearTimeout(this.clampTimer);
    this.clampTimer = setTimeout(() => { label.classList.remove('clamp-in', 'clamp-out', 'clamp-two'); label.textContent = `${Math.round(this.zoom * 100)}%`; this.clampTimer = null; }, 800);
  }

  private zoomAt(sx: number, sy: number, factor: number) {
    const wasFollowing = this.followPlayer;
    this.setFollow(false);
    const [wx, wz] = this.toWorld(sx, sy);
    this.zoom = Math.max(MIN_ZOOM, Math.min(6, this.zoom * factor));
    this.applyView();
    this.viewX = wx - (sx - this.canvas.clientWidth / 2) / this.scale;
    this.viewZ = wz - (sy - this.canvas.clientHeight / 2) / this.scale;
    this.applyView();
    // L412: a zoom made while following is the new follow-mode zoom.
    if (wasFollowing) this.saveFollowZoom();
  }

  private onClick(clientX: number, clientY: number, button: number) {
    const g = this.game as any;
    if (button === 2) {
      if (g.waypoint) { g.waypoint = undefined; this.game.bus.emit('toast', { big: 'WAYPOINT CLEARED' }); }
      return;
    }
    if (button !== 0) return;
    const r = this.canvas.getBoundingClientRect();
    const [x, z] = this.toWorld(clientX - r.left, clientY - r.top);
    const wx = Math.max(-MAP_HALF, Math.min(MAP_HALF, x));
    const wz = Math.max(-MAP_HALF, Math.min(MAP_Z1, z));
    g.waypoint = { x: wx, z: wz };
    this.recordRecent(wx, wz);
    const d = Math.hypot(wx - this.game.player.position.x, wz - this.game.player.position.z);
    this.game.bus.emit('toast', { big: 'WAYPOINT SET', small: `${Math.round(d)} m away` });
  }

  /** Controller (PadControls): move the view by px, step the zoom or set the mark at the middle of the screen. */
  pad(dx: number, dy: number, act: '' | 'in' | 'out' | 'mark') {
    if (!this.open || this.canvas.clientWidth === 0) return;
    const cx = this.canvas.clientWidth / 2, cy = this.canvas.clientHeight / 2;
    if (dx || dy) { this.setFollow(false); this.viewX += dx / this.scale; this.viewZ += dy / this.scale; this.applyView(); }
    if (act === 'mark') { const r = this.canvas.getBoundingClientRect(); this.onClick(r.left + cx, r.top + cy, 0); }
    else if (act) this.zoomAt(cx, cy, act === 'in' ? 1.4 : 1 / 1.4);
  }

  private zoomBy(factor: number) {
    if (!this.open || this.canvas.clientWidth === 0) return;
    const [px, py] = this.toScreen(this.game.player.position.x, this.game.player.position.z);
    this.zoomAt(px, py, factor);
  }

  private resetView() {
    this.setFollow(false);
    this.viewX = this.game.player.position.x;
    this.viewZ = this.game.player.position.z;
    this.zoom = 1;
    this.applyView();
  }

  private applyView() {
    this.viewX = Math.max(-MAP_HALF, Math.min(MAP_HALF, this.viewX));
    this.viewZ = Math.max(-MAP_HALF, Math.min(MAP_Z1, this.viewZ));
    this.scale = this.baseScale * this.zoom;
    this.cx = this.canvas.clientWidth / 2 - this.viewX * this.scale;
    this.cy = this.canvas.clientHeight / 2 - this.viewZ * this.scale;
    this.dirty = true;
    const label = this.root.querySelector<HTMLElement>('#bigmap-zoom-label');
    if (label) label.textContent = `${Math.round(this.zoom * 100)}%`;
    const zoomIn = this.root.querySelector<HTMLButtonElement>('#bigmap-zoom-in');
    if (zoomIn) zoomIn.disabled = this.zoom >= 6;
    const zoomOut = this.root.querySelector<HTMLButtonElement>('#bigmap-zoom-out');
    if (zoomOut) zoomOut.disabled = this.zoom <= MIN_ZOOM;
  }

  private resize() {
    const w = this.canvas.clientWidth || window.innerWidth;
    const h = this.canvas.clientHeight || window.innerHeight;
    this.dpr = Math.min(2, window.devicePixelRatio || 1);
    for (const c of [this.canvas, this.staticCanvas]) {
      c.width = Math.round(w * this.dpr);
      c.height = Math.round(h * this.dpr);
    }
    this.baseScale = (Math.min(w, h) / (2 * VIEW)) * 0.96;
    this.ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    this.staticCtx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    this.needResize = false;
    this.applyView();
    this.drawStatic();
    this.dirty = false;
  }

  private drawStatic() {
    const c = this.staticCtx;
    const { PITCH, HALF, ROAD, BLOCK, EXTENT } = City;
    const outer = EXTENT + ROAD / 2 + City.SIDEWALK;
    // Sea, then the landmass and its beaches / quay aprons.
    c.fillStyle = '#0a304e';
    c.fillRect(0, 0, this.canvas.width / this.dpr, this.canvas.height / this.dpr);
    {
      const [tx, ty] = this.toScreen(-MAP_HALF, -MAP_HALF), tw = 2 * MAP_HALF * this.scale, th = MAP_H * this.scale;
      c.imageSmoothingEnabled = true; c.imageSmoothingQuality = 'high';
      c.drawImage(getMapLayers(this.game.city).terrain, tx, ty, tw, th);
    }
    let [x0, y0] = this.toScreen(-outer, -outer);
    let [x1, y1] = this.toScreen(outer, outer);
    c.fillStyle = '#3a3f46';
    c.fillRect(x0, y0, x1 - x0, y1 - y0);
    c.fillStyle = '#d9c9a8'; // sand south of the boardwalk
    c.fillRect(x0, y1, x1 - x0, this.toScreen(0, 590)[1] - y1);
    c.fillStyle = '#6b5a48'; // docks apron west of the quay
    c.fillRect(this.toScreen(-645, 0)[0], y0, x0 - this.toScreen(-645, 0)[0], y1 - y0);
    c.strokeStyle = 'rgba(240,230,200,.75)';
    c.lineWidth = 2;
    c.strokeRect(x0, y0, x1 - x0, y1 - y0);

    // Blocks tinted by district (road strips stay asphalt).
    for (let bi = -HALF; bi < HALF; bi++) {
      for (let bj = -HALF; bj < HALF; bj++) {
        const cx = (bi + 0.5) * PITCH, cz = (bj + 0.5) * PITCH;
        const dist = this.game.city.districtAt(cx, cz);
        const [bx, by] = this.toScreen(bi * PITCH + ROAD / 2, bj * PITCH + ROAD / 2);
        const [bx1, by1] = this.toScreen(bi * PITCH + ROAD / 2 + BLOCK, bj * PITCH + ROAD / 2 + BLOCK);
        c.fillStyle = `#${dist.palette[0].toString(16).padStart(6, '0')}`;
        c.fillRect(bx, by, bx1 - bx, by1 - by);
        c.strokeStyle = 'rgba(0,0,0,.35)';
        c.lineWidth = 1;
        c.strokeRect(bx, by, bx1 - bx, by1 - by);
      }
    }
    // Road centre lines, dashed per block run.
    c.strokeStyle = 'rgba(255,210,90,.55)';
    c.lineWidth = 1.5;
    c.setLineDash([6, 6]);
    for (let k = -HALF; k <= HALF; k++) {
      for (let s = -HALF; s < HALF; s++) {
        const [ax, ay] = this.toScreen(k * PITCH, s * PITCH + ROAD / 2);
        const [bx, by] = this.toScreen(k * PITCH, (s + 1) * PITCH - ROAD / 2);
        c.beginPath(); c.moveTo(ax, ay); c.lineTo(bx, by); c.stroke();
        const [cx2, cy2] = this.toScreen(s * PITCH + ROAD / 2, k * PITCH);
        const [dx, dy] = this.toScreen((s + 1) * PITCH - ROAD / 2, k * PITCH);
        c.beginPath(); c.moveTo(cx2, cy2); c.lineTo(dx, dy); c.stroke();
      }
    }
    c.setLineDash([]);
    // District names at representative points (see City.districtAt rules).
    c.fillStyle = 'rgba(255,255,255,.88)';
    c.font = "700 16px Rajdhani, sans-serif";
    c.textAlign = 'center';
    c.shadowColor = 'rgba(0,0,0,.8)'; c.shadowBlur = 4;
    const labels: [number, number, string][] = [
      [0, 0, 'CROWN HEIGHTS'], [-150, -150, 'MIDLINE'], [150, 150, 'NEON STRIP'],
      [-350, 0, 'RUST DOCKS'], [350, -150, 'PALM FLATS'], [0, 350, 'SUNSET SHORE'],
    ];
    this.rects = []; // label collision rects (screen px), priority order: districts > outskirts POIs > landmarks (dynamic)
    for (const [lx, lz, name] of labels) {
      const [sx, sy] = this.toScreen(lx, lz);
      if (this.placeLabel(c, name, sx, sy - 5, 16, this.rects)) c.fillText(name, sx, sy);
    }
    c.shadowBlur = 0;
    c.font = "700 20px Rajdhani, sans-serif";
    c.fillStyle = 'rgba(180,220,255,.65)';
    if (this.zoom >= 1) { const [ex, ey] = this.toScreen(0, VIEW - 24); if (this.placeLabel(c, 'S E A', ex, ey - 6, 20, this.rects)) c.fillText('S E A', ex, ey); }
    this.drawOutskirts(c);
  }

  private rects: { x: number; y: number; w: number; h: number }[] = [];
  private tw = new Map<string, number>();
  /** Reserve a label's screen rect (text centred at cx, vertical centre cy); false if it would hit an already placed one. */
  private placeLabel(c: CanvasRenderingContext2D, text: string, cx: number, cy: number, size: number, placed: { x: number; y: number; w: number; h: number }[]): boolean {
    const key = c.font + '|' + text;
    let w = this.tw.get(key);
    if (w === undefined) { w = c.measureText(text).width; this.tw.set(key, w); }
    const r = { x: cx - w / 2 - 3, y: cy - size / 2 - 3, w: w + 6, h: size + 6 };
    if (r.x > this.canvas.clientWidth || r.y > this.canvas.clientHeight || r.x + r.w < 0 || r.y + r.h < 0) return false;
    for (const q of placed) if (r.x < q.x + q.w && r.x + r.w > q.x && r.y < q.y + q.h && r.y + r.h > q.y) return false;
    placed.push(r);
    return true;
  }

  /** Rural roads (true width) + outskirts POIs with labels, drawn into the static layer. */
  private drawOutskirts(c: CanvasRenderingContext2D) {
    const city = this.game.city, S = this.scale;
    c.save();
    c.translate(this.cx, this.cy);
    c.scale(S, S);
    drawRoads(c, city.rural?.roads ?? [], 1.6 / S, 6 / S);
    drawSites(c, city, 1.6 / S);
    c.fillStyle = 'rgba(255,255,255,.85)';
    if (this.zoom >= 0.6) for (const m of city.rural?.moorings ?? []) { c.beginPath(); c.arc(m.x, m.z, 2.2 / S, 0, 7); c.fill(); }
    c.restore();
    const W = this.canvas.clientWidth, H = this.canvas.clientHeight;
    c.textAlign = 'center'; c.textBaseline = 'middle';
    // hero skyline towers: small skyline icon, label from 80% zoom
    c.font = '700 13px Rajdhani, sans-serif';
    for (const t of (city as any).baseJumpRoofs ?? []) {
      const [sx, sy] = this.toScreen(t.x, t.z);
      if (sx < -40 || sy < -40 || sx > W + 40 || sy > H + 40) continue;
      c.fillStyle = '#ffd9a0';
      c.fillRect(sx - 6, sy - 2, 3, 9); c.fillRect(sx - 2, sy - 8, 4, 15); c.fillRect(sx + 3, sy - 4, 3, 11);
      if (this.zoom >= 0.8) { c.shadowColor = 'rgba(0,0,0,.9)'; c.shadowBlur = 4; c.fillStyle = '#ffe9c4'; c.textBaseline = 'alphabetic'; if (this.placeLabel(c, t.name, sx, sy - 16, 13, this.rects)) c.fillText(t.name, sx, sy - 12); c.shadowBlur = 0; c.textBaseline = 'middle'; }
    }
    let badgeDone = false;
    for (const p of outskirtsPois(city)) {
      const [sx, sy] = this.toScreen(p.x, p.z);
      if (sx < -40 || sy < -40 || sx > W + 40 || sy > H + 40) continue;
      if (p.kind === 'island') { // region label
        c.font = '700 22px Rajdhani, sans-serif'; c.shadowColor = 'rgba(0,0,0,.9)'; c.shadowBlur = 6; c.fillStyle = 'rgba(255,245,210,.92)';
        const [lx, ly] = this.toScreen(-620, 1670); // north of the island, over open sea
        if (this.placeLabel(c, 'I S L A   F O R T U N A', lx, ly, 22, this.rects)) c.fillText('I S L A   F O R T U N A', lx, ly);
        c.shadowBlur = 0; continue;
      }
      if (/helipad|hangar/i.test(p.name)) continue;
      if (p.z > 1700 && this.zoom < 0.6) { // cluster island pins into one count badge
        if (!badgeDone) {
          badgeDone = true;
          const isl = outskirtsPois(city).filter((q) => q.z > 1700 && q.kind !== 'island' && !/helipad|hangar/i.test(q.name));
          const [bx, by] = this.toScreen(-430, 1930);
          c.fillStyle = 'rgba(6,10,16,.85)'; c.strokeStyle = '#ffe27a'; c.lineWidth = 2;
          c.beginPath(); c.arc(bx, by, 14, 0, Math.PI * 2); c.fill(); c.stroke();
          c.fillStyle = '#ffe27a'; c.font = '700 15px Rajdhani, sans-serif'; c.fillText(String(isl.length), bx, by + 1);
        }
        continue;
      }
      const [ch, col] = POI_STYLE[p.kind] ?? ['●', '#fff'];
      const r = p.kind === 'jump' ? 8 : 10;
      c.fillStyle = 'rgba(6,10,16,.78)'; c.strokeStyle = col; c.lineWidth = 1.5;
      c.beginPath(); c.arc(sx, sy, r, 0, Math.PI * 2); c.fill(); c.stroke();
      c.fillStyle = col; c.font = '700 12px sans-serif';
      c.fillText(ch, sx, sy + 1);
      if (this.zoom >= (p.kind === 'jump' ? 1.2 : 0.45)) {
        c.font = '700 13px Rajdhani, sans-serif';
        c.shadowColor = 'rgba(0,0,0,.9)'; c.shadowBlur = 4;
        c.fillStyle = '#eaf6ff';
        if (this.placeLabel(c, p.name, sx, sy - r - 7, 13, this.rects)) c.fillText(p.name, sx, sy - r - 7);
        c.shadowBlur = 0;
      }
    }
    c.textBaseline = 'alphabetic';
  }

  private static loadSaved(): SavedWaypoint[] {
    try {
      const d = JSON.parse(localStorage.getItem(SAVED_KEY) ?? '[]') as unknown;
      if (!Array.isArray(d)) return [];
      return d.filter((v): v is SavedWaypoint => !!v && typeof v.name === 'string' && Number.isFinite(v.x) && Number.isFinite(v.z)).slice(0, 8);
    } catch { return []; }
  }

  private persistSaved() {
    try { localStorage.setItem(SAVED_KEY, JSON.stringify(this.saved)); } catch { /* storage unavailable */ }
  }

  private static loadRecents(): SavedWaypoint[] {
    try {
      const d = JSON.parse(localStorage.getItem(RECENT_KEY) ?? '[]') as unknown;
      if (!Array.isArray(d)) return [];
      const recents = d.filter((v): v is SavedWaypoint => !!v && typeof v.name === 'string' && Number.isFinite(v.x) && Number.isFinite(v.z));
      // L411: newest first when timestamps exist; legacy entries keep stored order.
      if (recents.some((r) => Number.isFinite(r.at))) recents.sort((a, b) => (b.at ?? 0) - (a.at ?? 0));
      return recents.slice(0, 5);
    } catch { return []; }
  }

  private persistRecents() {
    try { localStorage.setItem(RECENT_KEY, JSON.stringify(this.recents)); } catch { /* storage unavailable */ }
  }

  private clearRecents(): boolean {
    if (!this.recents.length) return false;
    const n = this.recents.length;
    this.recents = [];
    this.persistRecents();
    this.game.bus.emit('toast', { big: 'RECENTS CLEARED', small: `${n} recent waypoint${n === 1 ? '' : 's'} wiped` });
    return true;
  }

  /** Newest-first, deduped within 5 m; re-clicking a spot moves it to the front. */
  private recordRecent(x: number, z: number, name?: string) {
    const i = this.recents.findIndex((r) => Math.hypot(r.x - x, r.z - z) <= 5);
    if (i >= 0) {
      const [found] = this.recents.splice(i, 1);
      found.at = Date.now();
      this.recents.unshift(found);
    } else {
      this.recents.unshift({ name: name ?? this.nameFor(x, z), x, z, at: Date.now() });
    }
    this.recents = this.recents.slice(0, 5);
    this.persistRecents();
  }

  private selectRecent(hit: SearchHit) {
    if (!Number.isFinite(hit.x) || !Number.isFinite(hit.z)) return;
    (this.game as any).waypoint = { x: hit.x, z: hit.z };
    this.recordRecent(hit.x, hit.z, hit.name);
    this.setFollow(false);
    this.viewX = hit.x; this.viewZ = hit.z; this.zoom = 3.5;
    this.armHighlight(hit, true); // L876: selecting a ↩ Recent arms the 1.2 s gold ring at its 3.5x view (L869)
    this.applyView();
    this.game.bus.emit('toast', { big: hit.name, small: 'Recent · GPS waypoint set' });
  }

  private savedNear(x: number, z: number): SavedWaypoint | undefined {
    return this.saved.find((s) => Math.hypot(s.x - x, s.z - z) <= 5);
  }

  private deleteSaved(hit: SearchHit): boolean {
    let i = this.saved.findIndex((s) => s.x === hit.x && s.z === hit.z);
    if (i < 0) i = this.saved.findIndex((s) => Math.hypot(s.x - hit.x, s.z - hit.z) <= 5 && (!hit.name || s.name === hit.name));
    if (i < 0) return false;
    const [removed] = this.saved.splice(i, 1);
    this.persistSaved();
    this.refreshStar();
    this.game.bus.emit('toast', { big: '★ REMOVED', small: removed.name });
    return true;
  }

  private deleteRecent(hit: SearchHit): boolean {
    let i = this.recents.findIndex((r) => r.x === hit.x && r.z === hit.z);
    if (i < 0) i = this.recents.findIndex((r) => Math.hypot(r.x - hit.x, r.z - hit.z) <= 5 && (!hit.name || r.name === hit.name));
    if (i < 0) return false;
    const [removed] = this.recents.splice(i, 1);
    this.persistRecents();
    this.game.bus.emit('toast', { big: '↩ REMOVED', small: removed.name });
    return true;
  }

  private renameSaved(hit: SearchHit): boolean {
    let i = this.saved.findIndex((s) => s.x === hit.x && s.z === hit.z);
    if (i < 0) i = this.saved.findIndex((s) => Math.hypot(s.x - hit.x, s.z - hit.z) <= 5 && (!hit.name || s.name === hit.name));
    if (i < 0) return false;
    const oldName = this.saved[i].name;
    const input = window.prompt('Rename saved waypoint:', oldName);
    if (input === null) return false; // cancelled — keep the old name
    const name = input.trim().replace(/\s+/g, ' ').slice(0, 40);
    if (!name) { this.game.bus.emit('toast', { big: '★ NAME KEPT', small: oldName }); return false; }
    if (name === oldName) return false;
    if (this.saved.some((s, j) => j !== i && s.name.toLowerCase() === name.toLowerCase())) {
      this.game.bus.emit('toast', { big: '★ NAME TAKEN', small: name });
      return false;
    }
    this.saved[i].name = name;
    this.saved[i].renamed = true;
    this.persistSaved();
    this.refreshStar();
    this.game.bus.emit('toast', { big: '★ RENAMED', small: name });
    return true;
  }

  // L875: mirror of renameSaved for ↩ Recent entries; sets `renamed` so
  // later star-label work (L878) can tell a custom name from a generated one.
  private renameRecent(hit: SearchHit): boolean {
    let i = this.recents.findIndex((r) => r.x === hit.x && r.z === hit.z);
    if (i < 0) i = this.recents.findIndex((r) => Math.hypot(r.x - hit.x, r.z - hit.z) <= 5 && (!hit.name || r.name === hit.name));
    if (i < 0) return false;
    const oldName = this.recents[i].name;
    const input = window.prompt('Rename recent waypoint:', oldName);
    if (input === null) return false; // cancelled — keep the old name
    const name = input.trim().replace(/\s+/g, ' ').slice(0, 40);
    if (!name) { this.game.bus.emit('toast', { big: '↩ NAME KEPT', small: oldName }); return false; }
    if (name === oldName) return false;
    if (this.recents.some((r, j) => j !== i && r.name.toLowerCase() === name.toLowerCase())) {
      this.game.bus.emit('toast', { big: '↩ NAME TAKEN', small: name });
      return false;
    }
    this.recents[i].name = name;
    this.recents[i].renamed = true;
    this.persistRecents();
    this.game.bus.emit('toast', { big: '↩ RENAMED', small: name });
    return true;
  }

  private starWaypoint() {
    const wp = (this.game as any).waypoint as { x: number; z: number } | undefined;
    if (!wp || !Number.isFinite(wp.x) || !Number.isFinite(wp.z)) return;
    // L184: when starred, the star button (and S) is a × — remove the favourite.
    if (this.savedNear(wp.x, wp.z)) { this.deleteSaved({ name: '', kind: 'saved', x: wp.x, z: wp.z }); return; }
    const name = this.nameFor(wp.x, wp.z);
    const evicted = this.saved.length >= MAX_SAVED ? this.saved[this.saved.length - 1] : undefined;
    this.saved.unshift({ name, x: wp.x, z: wp.z, renamed: false });
    this.saved = this.saved.slice(0, MAX_SAVED);
    this.persistSaved();
    this.refreshStar();
    this.game.bus.emit('toast', { big: '★ WAYPOINT SAVED', small: evicted ? `${name} · OLDEST REMOVED: ${evicted.name}` : name });
  }

  private selectSaved(hit: SearchHit) {
    if (!Number.isFinite(hit.x) || !Number.isFinite(hit.z)) return;
    (this.game as any).waypoint = { x: hit.x, z: hit.z };
    this.setFollow(false);
    this.viewX = hit.x; this.viewZ = hit.z; this.zoom = 3.5;
    this.armHighlight(hit, true); // L869: 1.2 s gold ring at the 3.5x saved view
    this.applyView();
    this.game.bus.emit('toast', { big: '★ ' + hit.name, small: 'GPS waypoint set' });
  }

  private refreshStar() {
    const wp = (this.game as any).waypoint as { x: number; z: number } | undefined;
    const starred = !!wp && !!this.savedNear(wp.x, wp.z);
    const oldest = this.saved.length >= MAX_SAVED ? this.saved[this.saved.length - 1] : undefined;
    const state = `${!!wp}|${starred}|${this.saved.length}|${oldest?.name ?? ''}|${oldest?.x ?? ''}|${oldest?.z ?? ''}`;
    if (state === this.starState) return;
    this.starState = state;
    const count = this.root.querySelector('#bigmap-star-count');
    if (count) count.textContent = `★ ${this.saved.length}/${MAX_SAVED}`;
    const btn = this.root.querySelector<HTMLButtonElement>('#bigmap-star');
    if (!btn) return;
    btn.disabled = !wp;
    const full = !starred && !!oldest;
    btn.classList.toggle('saved', starred);
    btn.classList.toggle('full', full);
    btn.textContent = `${starred ? '★ STARRED ×' : IS_TOUCH ? '★ SAVE WAYPOINT' : '★ STAR WAYPOINT (S)'} · ${this.saved.length}/${MAX_SAVED}${full ? ' · FULL' : ''}`;
    // L873: at cap, hover names the oldest favourite starring would evict.
    btn.title = starred ? 'Starred — press to remove this favourite'
      : oldest ? `FULL — starring evicts oldest favourite: ${oldest.name} (${Math.round(oldest.x)}, ${Math.round(oldest.z)})`
      : !wp ? 'Set a waypoint first' : 'Star this waypoint (S)';
  }

  private nameFor(x: number, z: number): string {
    const landmarks: any[] = Array.isArray((this.game.city as any).landmarks) ? (this.game.city as any).landmarks : [];
    let best: { name: string; d: number } | null = null;
    for (const lm of landmarks) {
      const lx = lm.x ?? lm.position?.x ?? lm.pos?.x, lz = lm.z ?? lm.position?.z ?? lm.pos?.z;
      const name = lm.name ?? lm.label ?? lm.title;
      if (typeof lx === 'number' && typeof lz === 'number' && typeof name === 'string') {
        const d = Math.hypot(lx - x, lz - z);
        if (d <= 40 && (!best || d < best.d)) best = { name, d };
      }
    }
    if (best) return best.name;
    try { return `${this.game.city.districtAt(x, z).name} ${Math.round(x)}, ${Math.round(z)}`; } catch { return `Point ${Math.round(x)}, ${Math.round(z)}`; }
  }

  private matches(q: string): SearchHit[] {
    const needle = q.trim().toLowerCase();
    const hits: SearchHit[] = [];
    const seen = new Set<string>();
    const push = (hit: SearchHit) => { const k = hit.name.toLowerCase(); if (!seen.has(k)) { seen.add(k); hits.push(hit); } };
    for (const r of this.recents) if (!needle || r.name.toLowerCase().includes(needle)) push({ name: r.name, kind: 'recent', x: r.x, z: r.z, at: r.at });
    for (const s of this.saved) if (!needle || s.name.toLowerCase().includes(needle)) push({ name: s.name, kind: 'saved', x: s.x, z: s.z });
    for (const d of Object.values(DISTRICTS)) {
      if (!needle || d.name.toLowerCase().includes(needle)) { const a = DISTRICT_ANCHORS[d.name]; if (a) push({ name: d.name, kind: 'district', x: a[0], z: a[1] }); }
    }
    if (!needle) return hits.slice(0, 8); // starred first, then districts
    const landmarks: any[] = Array.isArray((this.game.city as any).landmarks) ? (this.game.city as any).landmarks : [];
    for (const lm of landmarks) {
      const name = lm.name ?? lm.label ?? lm.title; if (typeof name !== 'string') continue;
      if (!name.toLowerCase().includes(needle)) continue;
      const x = lm.x ?? lm.position?.x ?? lm.pos?.x, z = lm.z ?? lm.position?.z ?? lm.pos?.z;
      if (typeof x === 'number' && typeof z === 'number') push({ name, kind: 'landmark', x, z });
    }
    for (const p of outskirtsPois(this.game.city)) if (p.name.toLowerCase().includes(needle)) push({ name: p.name, kind: 'landmark', x: p.x, z: p.z });
    // Prefix matches outrank substring matches (L182); stable within each tier
    // so category order (saved, recent, district, landmark) is preserved.
    const ranked = hits
      .map((h, i) => ({ h, i, prefix: h.name.toLowerCase().startsWith(needle) ? 0 : 1 }))
      .sort((a, b) => a.prefix - b.prefix || a.i - b.i)
      .map((e) => e.h);
    return ranked.slice(0, 8);
  }

  /** L411: human age for a recent waypoint; '' for legacy entries without a timestamp. */
  private static ageHint(at?: number): string {
    if (!Number.isFinite(at)) return '';
    const mins = Math.max(0, Math.floor((Date.now() - (at as number)) / 60000));
    if (mins < 1) return ' · just now';
    if (mins < 60) return ` · ${mins}m ago`;
    const h = Math.floor(mins / 60);
    return h < 24 ? ` · ${h}h ago` : ` · ${Math.floor(h / 24)}d ago`;
  }

  /** L861: stale age hints (>= 1 h) dim further to .35 so fresh recents stand out. */
  private static ageOpacity(at?: number): number {
    return Number.isFinite(at) && Date.now() - (at as number) >= 3600000 ? 0.35 : 0.5;
  }

  private renderSuggest(q: string, suggest: HTMLDivElement) {
    const hits = this.matches(q);
    const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    const needle = q.trim().toLowerCase();
    const clearRow = this.recents.length ? `<button type="button" data-clear-recents="1">Clear recents · ${this.recents.length}</button>` : '';
    suggest.innerHTML = hits.map((h) => { const prefix = !!needle && h.name.toLowerCase().startsWith(needle); const age = h.kind === 'recent' ? BigMap.ageHint(h.at) : ''; return `<button type="button" data-name="${esc(h.name)}" data-kind="${h.kind}" data-x="${h.x}" data-z="${h.z}"${prefix ? ' data-prefix="1"' : ''}>${prefix ? '<span class="prefix-tier" title="Starts with your search">^</span>' : ''}${h.kind === 'saved' ? '<span data-delete="1" title="Delete saved waypoint" aria-label="Delete saved waypoint">×</span>' : ''}${h.kind === 'recent' ? '<span data-delete="1" title="Delete recent waypoint" aria-label="Delete recent waypoint">×</span>' : ''}${esc(h.name)} <span style="opacity:.6;font-size:12px">${h.kind === 'saved' ? '★ SAVED' : h.kind === 'recent' ? '↩ RECENT' : h.kind === 'landmark' ? '◆ LANDMARK' : 'DISTRICT'}</span>${age ? `<span style="opacity:${BigMap.ageOpacity(h.at)};font-size:12px">${age}</span>` : ''}</button>`; }).join('') + clearRow;
    suggest.classList.toggle('on', hits.length > 0 || !!clearRow);
  }

  /** Arm the jump ring fresh on every jump. L546a: a single-click (plain) jump
   *  always resets `start` — even for the same landmark while a ring is still
   *  live — so the cyan L181 ring never keeps a stale, nearly-expired life from
   *  a prior jump. L417: double-click (setGps) arms it longer, in GPS gold. */
  private armHighlight(hit: SearchHit, setGps: boolean) {
    if (hit.kind === 'landmark') this.highlight = { x: hit.x, z: hit.z, start: this.game.time, name: hit.name, kind: 'landmark', dur: setGps ? 3 : 2, gps: setGps };
    else if (hit.kind === 'district') this.highlight = { x: hit.x, z: hit.z, start: this.game.time, name: hit.name, kind: 'district', dur: setGps ? 3 : 1.2, gps: setGps }; // L416: shorter gold ring at 2.5x; L419: GPS sets get the 3 s landmark treatment
    else if (hit.kind === 'saved' || hit.kind === 'recent') this.highlight = { x: hit.x, z: hit.z, start: this.game.time, name: hit.name, kind: hit.kind, dur: 1.2, gps: true }; // L869/L876: saved/recent selections ring gold for 1.2 s at their 3.5x view; re-arming resets `start` so re-selecting refreshes the ring
  }

  private jumpToHit(hit: SearchHit, setGps = false) {
    if (!Number.isFinite(hit.x) || !Number.isFinite(hit.z)) return;
    if (setGps) {
      (this.game as any).waypoint = { x: hit.x, z: hit.z };
      this.recordRecent(hit.x, hit.z, hit.name);
    }
    this.setFollow(false);
    this.viewX = hit.x; this.viewZ = hit.z;
    this.zoom = hit.kind === 'landmark' ? 3.5 : 2.5;
    this.armHighlight(hit, setGps);
    this.applyView();
    this.game.bus.emit('toast', { big: hit.name, small: setGps ? `${hit.kind === 'landmark' ? 'Landmark' : 'District'} · GPS waypoint set` : `${hit.kind === 'landmark' ? 'Landmark' : 'District'} · Map jumped` });
  }

  private updateCompass(wp: { x: number; z: number } | undefined) {
    const el = this.root.querySelector<HTMLDivElement>('#bigmap-compass')!;
    if (!wp) { el.hidden = true; this.lastCompass = ''; return; }
    el.hidden = false;
    const dx = wp.x - this.game.player.position.x;
    const dz = wp.z - this.game.player.position.z;
    const deg = Math.round(((Math.atan2(dx, -dz) * 180 / Math.PI) + 360) % 360);
    const dirs = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
    const key = `${deg}|${Math.round(Math.hypot(dx, dz))}`;
    if (key === this.lastCompass) return;
    this.lastCompass = key;
    this.root.querySelector('#bigmap-bearing-arrow')!.textContent = '▲';
    (this.root.querySelector<HTMLElement>('#bigmap-bearing-arrow') as HTMLElement).style.transform = `rotate(${deg}deg)`;
    this.root.querySelector('#bigmap-bearing-text')!.textContent =
      `GPS ${String(deg).padStart(3, '0')}° ${dirs[Math.round(deg / 45) % 8]} · ${Math.round(Math.hypot(dx, dz))} m`;
  }

  update() {
    const g = this.game;
    const wp = (g as any).waypoint as { x: number; z: number } | undefined;
    if (!wp) this.resetEtaTracking();
    if (wp) g.frameBlips.push({ x: wp.x, z: wp.z, color: '#ffd45a' });

    const wantOpen = g.input.down('Tab');
    if (!wantOpen) {
      // L187: keep ETA-spike detection running with the map closed; sampleEta
      // toasts (throttled) instead of only flashing the route label.
      if (wp) {
        const speed = this.currentSpeed();
        if (speed >= 2) this.sampleEta(wp, this.routeLength(wp) / speed);
      }
      if (this.open) {
        this.open = false;
        this.clearPendingClick();
        this.hover = null;
        this.highlight = null;
        this.root.classList.remove('on');
        this.root.querySelector<HTMLInputElement>('#bigmap-q')!.blur();
        this.root.querySelector<HTMLDivElement>('#bigmap-compass')!.hidden = true;
      }
      this.syncTrafficChip();
      return;
    }
    if (!this.open) {
      this.open = true;
      this.root.classList.add('on');
      this.viewX = g.player.position.x; this.viewZ = g.player.position.z;
      this.needResize = true;
      const q = this.root.querySelector<HTMLInputElement>('#bigmap-q')!;
      this.lastSuggestRefresh = g.time; // L860: re-render on open, then refresh ages every 60 s
      this.renderSuggest(q.value, this.root.querySelector<HTMLDivElement>('#bigmap-suggest')!);
      if (!document.body.classList.contains('hb-touch')) q.focus({ preventScroll: true }); // phones: no surprise keyboard
    }
    // L860: refresh recent `· Nm ago` hints while Tab is held, so a long
    // map session does not keep stale ages. Only when suggestions are shown;
    // the input itself is untouched, so typing is not disturbed.
    if (this.open && g.time - this.lastSuggestRefresh >= 60) {
      this.lastSuggestRefresh = g.time;
      const suggest = this.root.querySelector<HTMLDivElement>('#bigmap-suggest');
      if (suggest?.classList.contains('on')) this.renderSuggest(this.root.querySelector<HTMLInputElement>('#bigmap-q')!.value, suggest);
    }
    this.syncFollowChip();
    if (this.followPlayer && Math.hypot(g.player.position.x - this.viewX, g.player.position.z - this.viewZ) > 0.5) {
      this.viewX = g.player.position.x; this.viewZ = g.player.position.z;
      this.applyView();
    }
    if (this.needResize) this.resize();
    else if (this.dirty) { this.drawStatic(); this.dirty = false; }
    const c = this.ctx;
    c.clearRect(0, 0, this.canvas.width / this.dpr, this.canvas.height / this.dpr);
    c.drawImage(this.staticCanvas, 0, 0, this.canvas.width / this.dpr, this.canvas.height / this.dpr);
    this.drawDynamic(wp);
    this.updateCompass(wp);
    this.refreshStar();
    this.syncTrafficChip();
  }

  /** Road-grid route preview (L190): mirrors Gps.computeRoute — snap both ends to the
   *  nearest intersection, travel the x-road then the z-road, then approach the point. */
  private previewRoute(from: { x: number; z: number }, to: { x: number; z: number }): { x: number; z: number }[] {
    const snap = (v: number) => Math.max(-City.HALF, Math.min(City.HALF, Math.round(v / City.PITCH))) * City.PITCH;
    const lim = City.EXTENT + City.ROAD;
    if (Math.abs(from.x) > lim || Math.abs(from.z) > lim || Math.abs(to.x) > lim || Math.abs(to.z) > lim) return [{ x: from.x, z: from.z }, { x: to.x, z: to.z }];
    const out: { x: number; z: number }[] = [];
    const push = (x: number, z: number) => { const last = out[out.length - 1]; if (!last || Math.hypot(x - last.x, z - last.z) > 0.5) out.push({ x, z }); };
    const sx = snap(from.x), sz = snap(from.z);
    const ex = snap(to.x), ez = snap(to.z);
    push(from.x, from.z);
    if (Math.abs(from.x - sx) <= Math.abs(from.z - sz)) push(sx, from.z); else push(from.x, sz);
    push(sx, sz);
    push(ex, sz);
    push(ex, ez);
    push(to.x, ez);
    push(to.x, to.z);
    return out;
  }

  private routeLength(wp: { x: number; z: number }): number {
    const route = (this.game as any).gpsRoute as { points?: { x: number; z: number }[]; length?: number } | undefined;
    const last = route?.points?.[route.points.length - 1];
    if (route && typeof route.length === 'number' && route.length > 0 && last && Math.hypot(last.x - wp.x, last.z - wp.z) < 2) return route.length;
    return Math.hypot(wp.x - this.game.player.position.x, wp.z - this.game.player.position.z);
  }

  private currentSpeed(): number {
    const p = this.game.player;
    return p.vehicle ? Math.abs(p.vehicle.speed) : Math.abs(p.moveSpeed ?? 0);
  }

  private resetEtaTracking() {
    this.lastEtaSample = null;
    this.lastClosedTrafficToastAt = -9999;
    this.lastClosedClearingToastAt = -9999;
    this.trafficFlashUntil = -1;
    this.etaPeak = -1;
    this.etaPeakUntil = -1;
    this.peakDecayUntil = -1;
    this.clearingFlashUntil = -1;
    this.clearingDelta = 0;
  }

  /** Sample ETA every 2 s while moving; a >30 s rise vs the previous sample
   *  flags a traffic flash under the route label. Within 15 s of that spike,
   *  track the peak ETA: a fall >15 s below it fires one green clearing flash
   *  (L186), then the episode ends so normal approach shrinkage never retriggers. */
  private sampleEta(wp: { x: number; z: number }, etaSec: number) {
    const prev = this.lastEtaSample;
    const changed = !prev || prev.wx !== wp.x || prev.wz !== wp.z;
    if (changed || this.game.time - prev!.at < 2) {
      if (changed) {
        this.resetEtaTracking();
        this.lastEtaSample = { eta: etaSec, at: this.game.time, wx: wp.x, wz: wp.z };
      }
      return;
    }
    if (etaSec - prev.eta > 30) {
      this.trafficDelta = Math.round(etaSec - prev.eta);
      this.trafficFlashUntil = this.game.time + 3;
      if (!this.open && this.game.time - this.lastClosedTrafficToastAt >= 10) {
        this.lastClosedTrafficToastAt = this.game.time;
        this.game.bus.emit('toast', { big: 'TRAFFIC', small: `ETA +${this.trafficDelta}s` });
      }
      this.etaPeak = Math.max(prev.eta, etaSec);
      this.etaPeakUntil = this.game.time + 15;
      this.peakDecayUntil = -1;
    } else if (this.etaPeak >= 0 && this.game.time <= this.etaPeakUntil) {
      this.etaPeak = Math.max(this.etaPeak, etaSec);
      if (this.etaPeak - etaSec > 15) {
        this.clearingDelta = Math.round(this.etaPeak - etaSec);
        this.clearingFlashUntil = this.game.time + 3;
        // L425: with the map closed the green label never renders, so toast the
        // recovery once — same 10 s throttle as the closed-map spike toast (L187).
        if (!this.open && this.game.time - this.lastClosedClearingToastAt >= 10) {
          this.lastClosedClearingToastAt = this.game.time;
          this.game.bus.emit('toast', { big: 'TRAFFIC CLEARING', small: `ETA −${this.clearingDelta}s` });
        }
        this.game.bus.emit('ping', { kind: 'eta-clearing', threshold: 0, distance: 0, position: new THREE.Vector3(wp.x, this.game.player.position.y, wp.z) });
        this.etaPeak = -1;
        this.etaPeakUntil = -1;
      }
    } else if (this.etaPeak >= 0) {
      // Peak window lapsed without a >15 s clearing: flag a brief decay
      // dim on the route label instead of dropping the peak silently (L424).
      this.peakDecayUntil = this.game.time + 3;
      this.etaPeak = -1;
      this.etaPeakUntil = -1;
    }
    this.lastEtaSample = { eta: etaSec, at: this.game.time, wx: wp.x, wz: wp.z };
  }

  /** L426: show the TRAFFIC +Ns chip only while the map is closed and the
   *  3 s spike flash is live; hide on expiry, open, or waypoint clear. */
  private syncTrafficChip() {
    if (!this.trafficChip) return;
    const text = `TRAFFIC +${this.trafficDelta}s`;
    const show = !this.open && this.game.time < this.trafficFlashUntil && this.trafficDelta > 0;
    if (show === this.trafficChipShown && (!show || text === this.trafficChipText)) return;
    this.trafficChipShown = show;
    this.trafficChipText = text;
    if (show) this.trafficChip.textContent = text;
    this.trafficChip.style.display = show ? '' : 'none';
  }

  private static formatDist(m: number): string {
    return m >= 1000 ? `${(m / 1000).toFixed(2)} km` : `${Math.round(m)} m`;
  }

  private static formatEta(sec: number): string {
    const s = Math.max(0, Math.round(sec));
    const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), ss = s % 60;
    return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${String(ss).padStart(2, '0')}` : `${m}:${String(ss).padStart(2, '0')}`;
  }

  private drawDynamic(wp: { x: number; z: number } | undefined) {
    const g = this.game;
    const c = this.ctx;
    // Gang-territory tint overlay (L65): translucent per-block fill by crew control.
    const gangs = (g as any).gangTerritories as { mapTint?: (key: string) => string | null } | undefined;
    if (gangs?.mapTint) {
      const { PITCH, HALF, ROAD, BLOCK } = City;
      for (let bi = -HALF; bi < HALF; bi++) for (let bj = -HALF; bj < HALF; bj++) {
        const cx = (bi + 0.5) * PITCH, cz = (bj + 0.5) * PITCH;
        const tint = gangs.mapTint(g.city.districtAt(cx, cz).key);
        if (!tint) continue;
        const [bx, by] = this.toScreen(bi * PITCH + ROAD / 2, bj * PITCH + ROAD / 2);
        const [bx1, by1] = this.toScreen(bi * PITCH + ROAD / 2 + BLOCK, bj * PITCH + ROAD / 2 + BLOCK);
        c.fillStyle = tint;
        c.fillRect(bx, by, bx1 - bx, by1 - by);
      }
    }
    // Landmarks (optional city data, flexible shape).
    const landmarks: any[] = Array.isArray((g.city as any).landmarks) ? (g.city as any).landmarks : [];
    c.font = "700 13px Rajdhani, sans-serif";
    c.textAlign = 'center';
    const placed = this.rects.slice();
    const showMinor = this.zoom >= 0.7;
    for (const lm of landmarks) {
      const x = lm.x ?? lm.position?.x ?? lm.pos?.x;
      const z = lm.z ?? lm.position?.z ?? lm.pos?.z;
      if (typeof x !== 'number' || typeof z !== 'number') continue;
      if ((this.zoom < 0.5 && Math.abs(x) < 520 && Math.abs(z) < 520) || (this.zoom < 0.6 && z > 1700)) continue; // de-clutter low zoom
      const [sx, sy] = this.toScreen(x, z);
      c.fillStyle = '#4dd8ff';
      c.beginPath();
      c.moveTo(sx, sy - 7); c.lineTo(sx + 7, sy); c.lineTo(sx, sy + 7); c.lineTo(sx - 7, sy);
      c.closePath(); c.fill();
      const name = lm.name ?? lm.label ?? lm.title;
      if (name && showMinor && this.placeLabel(c, String(name), sx, sy - 12, 13, placed)) { c.fillStyle = '#dff6ff'; c.fillText(String(name), sx, sy - 12); }
    }
    // Jump highlight (L181 landmark: 2 s cyan; L416 district: 1.2 s gold at 2.5x).
    if (this.highlight) {
      const dur = this.highlight.dur ?? 2;
      const elapsed = g.time - this.highlight.start;
      if (elapsed >= dur) this.highlight = null;
      else {
        const district = this.highlight.kind === 'district';
        const gpsJump = !!this.highlight.gps;
        const [r, gg, b] = district || gpsJump ? [255, 212, 90] : [77, 216, 255];
        const [hx, hy] = this.toScreen(this.highlight.x, this.highlight.z);
        const fade = 1 - elapsed / dur;
        // L545a: a GPS-jump chip holds full opacity, then fades only in the last 0.5 s.
        const chipFade = gpsJump ? Math.min(1, (dur - elapsed) / 0.5) : fade;
        const phase = (g.time * 2) % 1;
        c.fillStyle = `rgba(${r},${gg},${b},${0.12 * fade})`;
        c.beginPath(); c.arc(hx, hy, 14 + Math.sin(g.time * 8) * 3, 0, Math.PI * 2); c.fill();
        c.strokeStyle = `rgba(${r},${gg},${b},${0.9 * fade * (1 - phase * 0.5)})`;
        c.lineWidth = 2.5;
        c.beginPath(); c.arc(hx, hy, 14 + phase * 22, 0, Math.PI * 2); c.stroke();
        c.strokeStyle = `rgba(255,255,255,${0.85 * fade})`;
        c.lineWidth = 2;
        c.beginPath(); c.arc(hx, hy, 12 + Math.sin(g.time * 8) * 3, 0, Math.PI * 2); c.stroke();
        // L415: name chip above the ring so the jump target is named, not just located.
        if (this.highlight.name) {
          c.font = "700 14px Rajdhani, sans-serif";
          c.textAlign = 'center'; c.textBaseline = 'alphabetic';
          let chipY = hy - 54;
          // L544a GPS jumps and L867 all jumps: live player distance under the name.
          const distLine = `· ${Math.round(Math.hypot(this.highlight.x - g.player.position.x, this.highlight.z - g.player.position.z))} m`;
          const nameW = c.measureText(this.highlight.name).width;
          let w = nameW;
          if (distLine) {
            c.font = "700 11px Rajdhani, sans-serif";
            w = Math.max(nameW, c.measureText(distLine).width);
            c.font = "700 14px Rajdhani, sans-serif";
          }
          // L866: clamp the chip (not the ring) inside the canvas so edge jumps stay on-screen.
          const ch = distLine ? 36 : 22;
          const W = this.canvas.clientWidth, H = this.canvas.clientHeight, M = 8;
          const half = w / 2 + 8;
          let cx = hx;
          if (W > 2 * half + 2 * M) cx = Math.max(half + M, Math.min(W - half - M, hx));
          else cx = W / 2;
          const minY = 16 + M, maxY = H - M - (ch - 16);
          if (maxY >= minY) chipY = Math.max(minY, Math.min(maxY, chipY));
          c.fillStyle = `rgba(6,10,16,${0.82 * chipFade})`;
          c.fillRect(cx - w / 2 - 8, chipY - 16, w + 16, ch);
          // L868: district chip border pulses with the ring phase (bright/thick at phase 0, dim/thin as ring expands).
          const borderPulse = district ? 0.45 + 0.55 * (1 - phase) : 0.7;
          c.strokeStyle = `rgba(${r},${gg},${b},${chipFade * borderPulse})`;
          c.lineWidth = district ? 1 + (1 - phase) * 1.5 : 1;
          c.strokeRect(cx - w / 2 - 8, chipY - 16, w + 16, ch);
          c.fillStyle = `rgba(${district || gpsJump ? '255,226,122' : '223,246,255'},${chipFade})`;
          c.fillText(this.highlight.name, cx, chipY);
          if (distLine) {
            c.font = "700 11px Rajdhani, sans-serif";
            c.fillStyle = `rgba(255,226,122,${0.75 * chipFade})`;
            c.fillText(distLine, cx, chipY + 14);
          }
        }
      }
    }
    // Off-screen island hint at the south edge (e.g. in the default city-centred view)
    {
      const [ix, iy] = this.toScreen(-430, 1858), W = this.canvas.clientWidth, H = this.canvas.clientHeight;
      if (iy > H - 10 && this.zoom >= 0.5) {
        const dkm = (Math.hypot(-430 - g.player.position.x, 1858 - g.player.position.z) / 1000).toFixed(1);
        c.font = '700 15px Rajdhani, sans-serif'; c.textAlign = 'center'; c.textBaseline = 'alphabetic';
        const t = `Isla Fortuna ↓ ${dkm} km`, tx = Math.max(110, Math.min(W - 110, ix)), tw = c.measureText(t).width;
        c.fillStyle = 'rgba(6,10,16,.8)'; c.strokeStyle = 'rgba(255,245,210,.6)';
        c.beginPath(); c.roundRect(tx - tw / 2 - 10, H - 96, tw + 20, 24, 12); c.fill(); c.stroke();
        c.fillStyle = '#fff5d2'; c.fillText(t, tx, H - 79);
      }
    }
    // Where they search (PursuitTiers): the same circle as on the small map.
    const sc = (g as any).pursuit?.circle as { on: boolean; x: number; z: number; r: number; out: boolean } | undefined;
    if (sc?.on) {
      const [cx, cy] = this.toScreen(sc.x, sc.z);
      c.beginPath(); c.arc(cx, cy, sc.r * this.scale, 0, Math.PI * 2);
      c.fillStyle = sc.out ? 'rgba(62,224,143,.14)' : 'rgba(90,169,255,.22)'; c.fill();
      c.strokeStyle = sc.out ? '#3ee08f' : '#9fd0ff'; c.lineWidth = 3; c.stroke();
    }
    // Police units.
    const units = g.wanted?.units ?? [];
    for (const u of units) {
      const car: any = u.car ?? u;
      if (!car?.position) continue;
      const [sx, sy] = this.toScreen(car.position.x, car.position.z);
      c.fillStyle = Math.floor(g.time * 4) % 2 ? '#ff3344' : '#3377ff';
      c.beginPath(); c.arc(sx, sy, 6, 0, Math.PI * 2); c.fill();
      c.strokeStyle = 'rgba(255,255,255,.85)'; c.lineWidth = 1.5; c.stroke();
    }
    // Story jobs that can be started now: pink rings with the title of the next one.
    const jobs = (this.game as any).missions?.available?.() as { kind?: string; title: string; giver: { x: number; z: number } }[] | undefined;
    if (jobs) {
      let named = false;
      for (const d of jobs) {
        if (d.kind === 'trial') continue;
        const [jx, jy] = this.toScreen(d.giver.x, d.giver.z);
        c.beginPath(); c.arc(jx, jy, 8, 0, Math.PI * 2); c.fillStyle = '#ff4fa3'; c.fill(); c.strokeStyle = '#fff'; c.lineWidth = 2; c.stroke();
        if (named) continue;
        named = true;
        c.font = '700 13px system-ui,sans-serif'; c.textAlign = 'center'; c.lineWidth = 3.5; c.strokeStyle = 'rgba(0,0,0,.85)';
        c.strokeText(`JOB: ${d.title}`, jx, jy + 23); c.fillText(`JOB: ${d.title}`, jx, jy + 23);
      }
    }
    // Starred waypoints: small gold stars.
    c.textAlign = 'center';
    c.textBaseline = 'alphabetic';
    // L877: rects of renamed labels already drawn this frame, so a second
    // label overlapping the first is dropped (star still shows).
    const drawnLabels: { x: number; y: number; w: number; h: number }[] = [];
    for (const s of this.saved) {
      if (wp && Math.hypot(s.x - wp.x, s.z - wp.z) <= 5) continue;
      const [sx, sy] = this.toScreen(s.x, s.z);
      if (sx < -20 || sy < -20 || sx > this.canvas.clientWidth + 20 || sy > this.canvas.clientHeight + 20) continue;
      c.fillStyle = '#ffd45a';
      c.font = "700 13px Rajdhani, sans-serif";
      c.fillText('★', sx, sy - 8);
      // L422: renamed favourites get a small gold name label beside the star
      // at street-level zoom only; legacy entries without the flag fall back
      // to comparing against the auto-generated name.
      const renamed = s.renamed === true || (s.renamed === undefined && s.name !== this.nameFor(s.x, s.z));
      if (!renamed || this.zoom < 2.5) continue;
      c.font = "700 12px Rajdhani, sans-serif";
      const w = c.measureText(s.name).width;
      const lx = sx + 12, ly = sy - 14, lw = w + 10, lh = 17;
      // L877: keep only the first label when two would overlap.
      if (drawnLabels.some((r) => lx < r.x + r.w && lx + lw > r.x && ly < r.y + r.h && ly + lh > r.y)) continue;
      drawnLabels.push({ x: lx, y: ly, w: lw, h: lh });
      c.fillStyle = 'rgba(6,10,16,.82)';
      c.fillRect(lx, ly, w + 10, 17);
      c.strokeStyle = 'rgba(255,212,90,.7)';
      c.lineWidth = 1;
      c.strokeRect(lx, ly, w + 10, 17);
      c.fillStyle = '#ffe27a';
      c.textAlign = 'left';
      c.fillText(s.name, lx + 5, ly + 13);
      c.textAlign = 'center';
    }
    // L878: recent waypoints get a cyan ↩ marker; renamed ones get the same
    // small gold name label as favourites (L422), only at zoom >= 2.5 and
    // only when the `renamed` flag is set (landmark-named recents keep
    // no label). Shared drawnLabels keeps recent/saved labels from stacking.
    for (const r of this.recents) {
      if (wp && Math.hypot(r.x - wp.x, r.z - wp.z) <= 5) continue;
      if (this.saved.some((s) => Math.hypot(s.x - r.x, s.z - r.z) <= 5)) continue;
      const [sx, sy] = this.toScreen(r.x, r.z);
      if (sx < -20 || sy < -20 || sx > this.canvas.clientWidth + 20 || sy > this.canvas.clientHeight + 20) continue;
      c.fillStyle = '#4dd8ff';
      c.font = "700 13px Rajdhani, sans-serif";
      c.fillText('↩', sx, sy - 8);
      if (r.renamed !== true || this.zoom < 2.5) continue;
      c.font = "700 12px Rajdhani, sans-serif";
      const w = c.measureText(r.name).width;
      const lx = sx + 12, ly = sy - 14, lw = w + 10, lh = 17;
      if (drawnLabels.some((d) => lx < d.x + d.w && lx + lw > d.x && ly < d.y + d.h && ly + lh > d.y)) continue;
      drawnLabels.push({ x: lx, y: ly, w: lw, h: lh });
      c.fillStyle = 'rgba(6,10,16,.82)';
      c.fillRect(lx, ly, w + 10, 17);
      c.strokeStyle = 'rgba(255,212,90,.7)';
      c.lineWidth = 1;
      c.strokeRect(lx, ly, w + 10, 17);
      c.fillStyle = '#ffe27a';
      c.textAlign = 'left';
      c.fillText(r.name, lx + 5, ly + 13);
      c.textAlign = 'center';
    }
    // GPS route to the waypoint: the live Gps route when it ends at the waypoint, else a straight dashed fallback.
    if (wp) {
      const route = (g as any).gpsRoute as { points?: { x: number; z: number }[] } | undefined;
      const pts = route?.points;
      const last = pts?.[pts.length - 1];
      const live = !!pts && pts.length > 1 && !!last && Math.hypot(last.x - wp.x, last.z - wp.z) < 25;
      c.save();
      c.strokeStyle = 'rgba(255,212,90,.9)'; c.lineWidth = 3; c.lineJoin = 'round';
      c.setLineDash(live ? [] : [10, 8]);
      c.beginPath();
      if (live) pts!.forEach((pt, i) => { const [sx, sy] = this.toScreen(pt.x, pt.z); i ? c.lineTo(sx, sy) : c.moveTo(sx, sy); });
      else { const [ax, ay] = this.toScreen(g.player.position.x, g.player.position.z), [bx, by] = this.toScreen(wp.x, wp.z); c.moveTo(ax, ay); c.lineTo(bx, by); }
      c.stroke();
      c.restore();
    }
    // Waypoint: pulsing gold marker + distance.
    if (wp) {
      const [sx, sy] = this.toScreen(wp.x, wp.z);
      // Arrival ring: the 12 m GPS clear radius (L4), in world metres so it scales with zoom.
      // Green inside 30 m of the waypoint ("almost there"), gold beyond (L188).
      const near = Math.hypot(wp.x - g.player.position.x, wp.z - g.player.position.z) <= 30;
      c.fillStyle = near ? 'rgba(80,255,140,.08)' : 'rgba(255,212,90,.06)';
      c.beginPath(); c.arc(sx, sy, 12 * this.scale, 0, Math.PI * 2); c.fill();
      // L427: inside 30 m the green stroke pulses at 4 Hz (alpha .25-.95) so
      // "almost there" reads in motion; the gold ring beyond stays steady.
      const ringAlpha = near ? 0.6 + 0.35 * Math.sin(g.time * Math.PI * 8) : 0.4;
      c.strokeStyle = near ? `rgba(80,255,140,${ringAlpha.toFixed(3)})` : 'rgba(255,212,90,.4)';
      c.lineWidth = 1.5;
      c.setLineDash([4, 4]);
      c.beginPath(); c.arc(sx, sy, 12 * this.scale, 0, Math.PI * 2); c.stroke();
      c.setLineDash([]);
      const r = 11 + Math.sin(g.time * 4) * 3;
      c.strokeStyle = '#ffd45a'; c.lineWidth = 2;
      c.beginPath(); c.arc(sx, sy, r, 0, Math.PI * 2); c.stroke();
      c.fillStyle = '#ffd45a';
      c.beginPath();
      c.moveTo(sx, sy - 8); c.lineTo(sx + 8, sy); c.lineTo(sx, sy + 8); c.lineTo(sx - 8, sy);
      c.closePath(); c.fill();
      const d = Math.round(Math.hypot(wp.x - g.player.position.x, wp.z - g.player.position.z));
      c.font = "700 15px Rajdhani, sans-serif";
      c.fillStyle = '#ffe27a';
      c.fillText(`${d} m`, sx, sy - r - 6);
      const len = this.routeLength(wp);
      const speed = this.currentSpeed();
      const etaSec = speed >= 2 ? len / speed : NaN;
      if (speed >= 2) this.sampleEta(wp, etaSec);
      const decaying = g.time < this.peakDecayUntil;
      const eta = Number.isFinite(etaSec) ? ` · ETA ~${BigMap.formatEta(etaSec)}` : ' · ETA —';
      const label = `ROUTE ${BigMap.formatDist(len)}${eta}${decaying ? ' · STILL SLOW' : ''}`;
      c.font = "700 14px Rajdhani, sans-serif";
      const w = c.measureText(label).width;
      c.fillStyle = decaying ? 'rgba(6,10,16,.55)' : 'rgba(6,10,16,.82)';
      c.fillRect(sx - w / 2 - 7, sy + r + 4, w + 14, 22);
      c.strokeStyle = decaying ? 'rgba(255,212,90,.25)' : 'rgba(255,212,90,.5)';
      c.lineWidth = 1;
      c.strokeRect(sx - w / 2 - 7, sy + r + 4, w + 14, 22);
      c.fillStyle = decaying ? '#9a9a8a' : '#ffe27a';
      c.fillText(label, sx, sy + r + 20);
      const trafficActive = g.time < this.trafficFlashUntil && Math.floor(g.time * 2) % 2 === 0;
      if (trafficActive) {
        const warn = `TRAFFIC — ETA +${this.trafficDelta}s`;
        const ww = c.measureText(warn).width;
        c.fillStyle = 'rgba(60,8,8,.88)';
        c.fillRect(sx - ww / 2 - 7, sy + r + 30, ww + 14, 22);
        c.strokeStyle = 'rgba(255,90,60,.8)';
        c.strokeRect(sx - ww / 2 - 7, sy + r + 30, ww + 14, 22);
        c.fillStyle = '#ff9a7a';
        c.fillText(warn, sx, sy + r + 46);
      }
      if (g.time < this.clearingFlashUntil) {
        const clear = `TRAFFIC CLEARING — ETA −${this.clearingDelta}s`;
        const cw = c.measureText(clear).width;
        const cy = sy + r + (trafficActive ? 56 : 30);
        c.fillStyle = 'rgba(6,40,18,.88)';
        c.fillRect(sx - cw / 2 - 7, cy, cw + 14, 22);
        c.strokeStyle = 'rgba(80,255,140,.8)';
        c.strokeRect(sx - cw / 2 - 7, cy, cw + 14, 22);
        c.fillStyle = '#7dff9a';
        c.fillText(clear, sx, cy + 16);
      }
    }
    // Hover preview (L49/L190): ghost road-grid polyline + route distance/ETA before click sets the waypoint.
    // L431: with a waypoint already set, keep the ghost in a dimmer blue (not the
    // live gold route) so a second target can be compared before replacing it;
    // hovering the current waypoint itself would just duplicate the live route.
    if (this.hover && !this.panned && !(wp && Math.hypot(this.hover.x - wp.x, this.hover.z - wp.z) <= 12)) {
      const replacing = !!wp;
      const lineCol = replacing ? 'rgba(80,160,255,.42)' : 'rgba(255,212,90,.55)';
      const dotCol = replacing ? 'rgba(80,160,255,.55)' : 'rgba(255,212,90,.8)';
      const diamondCol = replacing ? '#6ab0ff' : '#ffd45a';
      const borderCol = replacing ? 'rgba(80,160,255,.45)' : 'rgba(255,212,90,.5)';
      const textCol = replacing ? '#9ec8ff' : '#ffe27a';
      const [hx, hy] = this.toScreen(this.hover.x, this.hover.z);
      const route = this.previewRoute(g.player.position, this.hover);
      c.strokeStyle = lineCol;
      c.lineWidth = 2;
      c.setLineDash([6, 4]);
      c.beginPath();
      route.forEach((pt, i) => { const [sx, sy] = this.toScreen(pt.x, pt.z); i === 0 ? c.moveTo(sx, sy) : c.lineTo(sx, sy); });
      c.stroke();
      c.setLineDash([]);
      // Corner dots so the snapped turns read, not just the line.
      c.fillStyle = dotCol;
      for (const pt of route.slice(1, -1)) { const [cx, cy] = this.toScreen(pt.x, pt.z); c.beginPath(); c.arc(cx, cy, 3, 0, Math.PI * 2); c.fill(); }
      // L432: faint square on the snapped destination intersection (same snap
      // previewRoute uses), so the ribbon visibly ends via the road grid.
      // Grid-only inside the city limits; outside, previewRoute is a straight
      // fallback with no snapped intersection to mark.
      if (Math.abs(g.player.position.x) <= City.EXTENT + City.ROAD && Math.abs(g.player.position.z) <= City.EXTENT + City.ROAD && Math.abs(this.hover.x) <= City.EXTENT + City.ROAD && Math.abs(this.hover.z) <= City.EXTENT + City.ROAD) {
        const snap = (v: number) => Math.max(-City.HALF, Math.min(City.HALF, Math.round(v / City.PITCH))) * City.PITCH;
        const [sqx, sqy] = this.toScreen(snap(this.hover.x), snap(this.hover.z));
        const half = Math.max(9 * this.scale, 11);
        c.strokeStyle = replacing ? 'rgba(80,160,255,.45)' : 'rgba(255,212,90,.45)';
        c.lineWidth = 1;
        c.setLineDash([4, 3]);
        c.strokeRect(sqx - half, sqy - half, half * 2, half * 2);
        c.setLineDash([]);
      }
      c.strokeStyle = diamondCol;
      c.beginPath();
      c.moveTo(hx, hy - 8); c.lineTo(hx + 8, hy); c.lineTo(hx, hy + 8); c.lineTo(hx - 8, hy);
      c.closePath(); c.stroke();
      let d = 0;
      for (let i = 1; i < route.length; i++) d += Math.hypot(route[i].x - route[i - 1].x, route[i].z - route[i - 1].z);
      const speed = this.currentSpeed();
      const etaSec = speed >= 2 ? d / speed : NaN;
      // L430: count interior corners where the route changes axis (x-road <-> z-road).
      let turns = 0;
      for (let i = 1; i < route.length - 1; i++) {
        const ax = route[i].x - route[i - 1].x, az = route[i].z - route[i - 1].z;
        const bx = route[i + 1].x - route[i].x, bz = route[i + 1].z - route[i].z;
        if ((Math.abs(ax) > 0.5) !== (Math.abs(bx) > 0.5)) turns++;
      }
      const label = `${replacing ? 'NEW PREVIEW' : 'PREVIEW'} ${BigMap.formatDist(d)} · ETA ${Number.isFinite(etaSec) ? '~' + BigMap.formatEta(etaSec) : '—'}${turns > 0 ? ` · ${turns} TURN${turns === 1 ? '' : 'S'}` : ''}`;
      c.font = "700 14px Rajdhani, sans-serif";
      c.textAlign = 'center';
      const w = c.measureText(label).width;
      const cy = Math.max(22, hy - 26);
      c.fillStyle = 'rgba(6,10,16,.82)';
      c.fillRect(hx - w / 2 - 7, cy - 16, w + 14, 22);
      c.strokeStyle = borderCol;
      c.lineWidth = 1;
      c.strokeRect(hx - w / 2 - 7, cy - 16, w + 14, 22);
      c.fillStyle = textCol;
      c.fillText(label, hx, cy);
    }
    // Player arrow.
    const p = g.player;
    const yaw = p.vehicle ? p.vehicle.yaw : p.facing;
    const [sx, sy] = this.toScreen(p.position.x, p.position.z);
    c.fillStyle = 'rgba(0,0,0,.35)';
    c.beginPath(); c.arc(sx, sy, 15, 0, Math.PI * 2); c.fill();
    c.save();
    c.translate(sx, sy);
    c.rotate(Math.atan2(Math.sin(yaw), -Math.cos(yaw)));
    c.fillStyle = '#fff';
    c.strokeStyle = 'rgba(0,0,0,.7)'; c.lineWidth = 1.5;
    c.beginPath();
    c.moveTo(0, -13); c.lineTo(8, 10); c.lineTo(0, 5); c.lineTo(-8, 10);
    c.closePath(); c.fill(); c.stroke();
    c.restore();
  }
}

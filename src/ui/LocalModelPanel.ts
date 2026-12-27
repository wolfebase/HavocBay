import type { Game } from '../core/Game';
import { setClass, setText } from './dom';

/** /__devfeed payload (docs/devfeed.json). Shared by every lane that reads the feed. */
export interface DevFeedItem {
  t: string; at?: number;
  kind: 'ship' | 'test' | 'steer' | 'note';
  by?: 'local' | 'claude';
  text: string;
  /** system this ship belongs to (feed.mjs also writes it as show.sys) */
  sys?: string;
  look?: number[] | { sys?: string };
  show?: { x: number; y: number; z: number; tod?: number; sys?: string; look?: number[] | { sys?: string } };
}
/** Per-pass token breakdown (tools/loop.ps1): tokIn = prompt tokens, tokCache = the part of tokIn served from the prefix cache,
 *  tokens = generated (output incl. reasoning), tokReason = the reasoning part of tokens, tokTotal = tokIn + tokens. */
export interface LoopLast { pass: number; task: string; durS: number; tokens: number; files: string[]; tscClean: boolean; endedAt: number; tokIn?: number; tokCache?: number; tokReason?: number; tokTotal?: number }
export interface LoopTotals {
  pass: number; shipped: number; /** all-time generated tokens */ tokens: number; files: number; since: string;
  tokIn?: number; tokCache?: number; /** estimated part of tokCache */ tokCacheEst?: number; tokReason?: number; tokCacheWrite?: number; /** tokIn + tokens */ tokTotal?: number;
}
export interface LoopInfo {
  state: 'working' | 'idle' | 'offline'; model: string; pass: number; task: string; startedAt: number; passTokens?: number; at: number;
  /** live prompt / prefix-cache-hit tokens of the running pass */ passIn?: number; passCache?: number;
  totals: LoopTotals; last?: LoopLast;
  /** last line of the local model's live console (ASCII, <=110 chars) */ activity?: string;
  /** last <=60 output lines of the local model's run (ASCII, <=150 chars) */ stream?: string[];
  /** total lines emitted this pass (monotonic within a pass) */ streamSeq?: number;
  /** showcase batch progress */ batch?: { done: number; total: number; next?: string[] };
}
export interface DevFeed { now: string; nowBy?: 'local' | 'claude'; updated?: number; items: DevFeedItem[]; loop?: LoopInfo }

const POLL_MS = 2000;
const SHIP_MS = 6000;
const CHIP_MS = 4500;
const MAX_LINES = 2; // the model-output pane gets the room
const STREAM_KEY = 'havocbay-lm-stream-v1';
const DOM_CAP = 40, VISIBLE_SEED = 14;

/** Strip path noise, prefixes and length so nothing raw reaches the stream. */
export function cleanText(s: string, max = 150): string {
  let t = String(s ?? '').replace(/^\s*Local model\s*[:\-—–]?\s*/i, '').replace(/\s+/g, ' ').trim();
  t = t.replace(/[^\s"'`()]*[\\/][^\s"'`()]*/g, (m) => (m.length > 40 ? m.split(/[\\/]/).filter(Boolean).pop() ?? '' : m));
  t = t.replace(/[^\s]{46,}/g, (m) => m.slice(0, 40) + '…');
  return t.length > max ? t.slice(0, max - 1).trimEnd() + '…' : t;
}
const baseName = (f: string) => { const b = String(f).split(/[\\/]/).filter(Boolean).pop() ?? ''; return b.length > 28 ? b.slice(0, 27) + '…' : b; };
/** File name for a system name: first letter upper case + .ts (ferryQueueSlip -> FerryQueueSlip.ts). Null for a malformed name. */
const sysFileName = (sys: string): string | null => {
  const name = String(sys).trim().replace(/\.ts$/i, '').split(/[\\/]/).filter(Boolean).pop() ?? '';
  return /^[A-Za-z][\w-]*$/.test(name) ? name.charAt(0).toUpperCase() + name.slice(1) + '.ts' : null;
};
/** The system a feed item names, wherever feed.mjs / the loop put it. */
const itemSys = (i: DevFeedItem): string | undefined => {
  const looks: (string | undefined)[] = [i.sys, i.show?.sys, Array.isArray(i.look) ? undefined : i.look?.sys, Array.isArray(i.show?.look) ? undefined : i.show?.look?.sys];
  for (const s of looks) if (typeof s === 'string' && s.trim()) return s;
  return undefined;
};
export function prettyModel(m: string | undefined): string {
  if (!m) return 'Local model · RTX 5090';
  const r = /^([A-Za-z]+)[-_ ]([A-Za-z]+)[-_ ]([\d.]+)[-_ ](\d+B)/i.exec(m);
  return r ? `${r[1]} ${r[2]} ${r[3]} · ${r[4].toUpperCase()} · RTX 5090` : `${m.replace(/[-_]+/g, ' ')} · RTX 5090`;
}
const fmtTime = (ms: number) => {
  const s = Math.max(0, Math.floor(ms / 1000)), h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), r = s % 60;
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}` : `${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}`;
};
const fmtNum = (n: number) => (n >= 1e7 ? `${(n / 1e6).toFixed(1)}M` : Math.round(n).toLocaleString('en-US'));
/** 3.66M / 12.4K / 980 */
const fmtCompact = (n: number) => (n >= 1e9 ? `${(n / 1e9).toFixed(n >= 1e10 ? 1 : 2)}B` : n >= 1e7 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e6 ? `${(n / 1e6).toFixed(2)}M` : n >= 1e4 ? `${(n / 1e3).toFixed(1)}K` : Math.round(n).toLocaleString('en-US'));
const cleanActivity = (s: string | undefined) => cleanText(String(s ?? '').replace(/[^\x20-\x7e]/g, ' ').replace(/^[\s|│┃╎├└─┌┐┘┤╭╰>•*\-:]+/, ''), 110);
const itemBy = (i: DevFeedItem): 'local' | 'claude' => i.by ?? (/^\s*Local model/i.test(i.text) ? 'local' : 'claude');
const itemKey = (i: DevFeedItem) => `${i.at ?? i.t}|${i.kind}|${i.text}`;

const STORE_KEY = 'havocbay-lm-panel-v3'; // v3 adds the token breakdown; v2 (generated-only hero) is migrated on read
const STORE_V2 = 'havocbay-lm-panel-v2'; // v1 held a bad odometer value
/** Last displayed values, persisted so a page reload shows real numbers on the first frame.
 *  allTok is the hero odometer: total tokens (mode 'total') or, before the loop published a breakdown, generated tokens (mode 'gen'). */
interface Persist { savedAt: number; allTok: number; items: number; files: number; passes: number; passTok: number; passNum: number; tps: number; task: string; sub: string; pass: string; model: string; since: string; state: string; startedAt: number
  mode?: 'gen' | 'total'; kIn?: number; kCache?: number; kOut?: number; kRsn?: number; passIn?: number }
function loadPersist(): Persist | null {
  let best: Persist | null = null;
  for (const key of [STORE_KEY, STORE_V2]) {
    for (const st of [sessionStorage, localStorage]) {
      try { const v = JSON.parse(st.getItem(key) ?? 'null') as Persist | null; if (v && typeof v.allTok === 'number' && (!best || v.savedAt > best.savedAt)) best = key === STORE_V2 ? { ...v, mode: 'gen' } : v; } catch { /* unavailable */ }
    }
    if (best) break; // a v3 record wins over any v2 one
  }
  return best;
}

interface Tween { cur: number; to: number; raf: number; el: HTMLElement }

/** Broadcast "LOCAL MODEL" showcase that lives inside #devfeed (card + totals + lines) plus the "just shipped" lower-third. */
export class LocalModelPanel {
  private feed: DevFeed | null = null;
  private seen = new Set<string>();
  private firstPoll = true;
  private tw = new Map<string, Tween>();
  private ref: Record<string, HTMLElement> = {};
  private stack: HTMLElement;
  private shipQ: { item: DevFeedItem; pass: number; files: string[] }[] = [];
  private shipBusy = false;
  private listKeys = '';
  // live token estimate
  private tokBase = 0; private tokBaseAt = 0; private rate = 0; private prevTok = -1; private prevAt = 0; private prevPass = -1;
  private shown = '';
  private saved: Persist | null = loadPersist();
  private passShown = 0; private tokSrc = ''; private dbg: Record<string, number | string> = { feedTotals: 0, feedPass: 0, est: 0, shown: 0, passShown: 0, passText: '', rate: 0 };
  private tpsEma = 0; private tpsHas = false; private tpsStale = false; private passNum = -1; private lastSave = '';
  /** hero mode: 'total' once the loop publishes totals.tokTotal, 'gen' (generated only) before that */
  private heroMode: 'gen' | 'total' = this.saved?.mode ?? 'gen'; private passIn = 0;

  constructor(private game: Game, private root: HTMLElement, private onNew: () => void) {
    root.innerHTML = `
      <div class="lm-card" id="lm-card">
        <div class="lm-top"><span class="lm-live"><i></i><b id="lm-state">LIVE</b></span><span class="lm-src">LOCAL MODEL<span class="lm-long"> · ON THIS PC</span><span class="lm-short"> · THIS PC</span></span></div>
        <div class="lm-row"><div class="lm-model" id="lm-model"></div><span class="lm-pass" id="lm-pass"></span></div>
        <div class="lm-task" id="lm-task">connecting…</div>
        <div class="lm-sub" id="lm-sub"></div>
        <div class="lm-meta">
          <div><b id="lm-elapsed">--:--</b><small id="lm-elapsed-l">ELAPSED</small></div>
          <div class="pp"><b id="lm-tok">—</b><small id="lm-tok-l">THIS PASS</small></div>
          <div><b id="lm-tps">—</b><small>TOK/S</small></div>
        </div>
        <div class="lm-sweep"><i></i></div>
      </div>
      <div class="lm-totals" id="lm-totals">
        <div class="hero"><b id="lm-t-tok">0</b><small id="lm-t-tok-l">TOKENS GENERATED</small></div><div><b id="lm-t-ship">0</b><small>ITEMS DONE</small></div>
        <div><b id="lm-t-files">0</b><small>FILES</small></div><div><b id="lm-t-pass">0</b><small>PASSES</small></div>
        <span class="lm-since" id="lm-since"></span>
        <div class="lm-tk" id="lm-tk" style="display:none"><span><small>IN</small><b id="lm-k-in">0</b></span><span class="of"><small>CACHED</small><b id="lm-k-cache">0</b></span><span><small>OUT</small><b id="lm-k-out">0</b></span><span class="of"><small>REASONING</small><b id="lm-k-rsn">0</b></span></div>
      </div>
      <div class="lm-batch" id="lm-batch" style="display:none"><div class="h"><b id="lm-b-h"></b><span id="lm-b-n"></span><em id="lm-tests"></em></div><div class="ticks" id="lm-b-t"></div></div>
      <div class="lm-out" id="lm-out"><div class="hd"><b>MODEL OUTPUT · LIVE</b><em id="lm-out-tok"></em><span id="lm-out-st"><i></i><u></u></span></div><div class="vp"><div class="lines" id="lm-out-lines"><div class="ln cur" id="lm-out-cur"><i></i></div></div></div></div>
      <div class="lm-list" id="lm-list"></div>`;
    for (const id of ['state', 'pass', 'model', 'task', 'sub', 'elapsed', 'elapsed-l', 'tok', 'tps', 't-ship', 't-tok', 't-tok-l', 'tok-l', 't-files', 't-pass', 'since', 'list', 'card', 'batch', 'b-h', 'b-n', 'b-t', 'out', 'out-lines', 'out-st', 'out-tok', 'out-cur', 'tests', 'tk', 'k-in', 'k-cache', 'k-out', 'k-rsn']) this.ref[id] = root.querySelector('#lm-' + id) as HTMLElement;
    this.stack = document.createElement('div');
    this.stack.id = 'lm-stack';
    this.stack.innerHTML = `<div id="lm-ship"><div class="k"></div><div class="x"></div><div class="f"></div></div>`;
    (document.getElementById('ui') ?? document.body).appendChild(this.stack);
    this.seed();
    (window as any).__lmPanel = this;
    this.poll();
    this.restoreStream();
    this.initTests();
    const loop = () => { void this.poll().finally(() => setTimeout(loop, this.feed?.loop?.state === 'working' ? 500 : POLL_MS)); }; // 1 s while the model works
    setTimeout(loop, 1000);
    setInterval(() => this.tick(), 1000);
  }

  private seedCount(id: string, v: number, compact = false) {
    const el = this.ref[id], n = Math.max(0, Math.round(v || 0));
    this.tw.set(id, { cur: n, to: n, raf: 0, el });
    setText(el, compact ? fmtCompact(n) : n.toLocaleString('en-US'));
    if (id !== 't-tok' && id !== 'tok' && !id.startsWith('k-')) setClass(el.parentElement!, 'zero', !(n > 0));
  }

  /** Hero label + breakdown row visibility follow the hero mode. */
  private paintMode() {
    const total = this.heroMode === 'total';
    setText(this.ref['t-tok-l'], total ? 'TOTAL TOKENS' : 'TOKENS GENERATED');
    this.ref.tk.style.display = total ? '' : 'none';
  }

  /** THIS PASS cell: prompt in / generated out once the breakdown exists, else generated only. */
  private paintPass() {
    setText(this.ref.tok, this.heroMode === 'total' ? `${fmtCompact(this.passIn)} / ${fmtCompact(this.passShown)}` : fmtCompact(this.passShown));
  }

  /** Paint the last known numbers synchronously so a reload never flashes zeros or "connecting…". */
  private seed() {
    const S = this.saved, R = this.ref;
    if (!S) return;
    R.task.textContent = S.task || 'connecting…';
    this.shown = S.sub; R.sub.textContent = S.sub;
    setText(R.pass, S.pass); setText(R.model, S.model); setText(R.since, S.since ? `SINCE ${S.since.split(' ')[0]}` : '');
        this.seedCount('t-tok', S.allTok); this.seedCount('t-ship', S.items); this.seedCount('t-files', S.files); this.seedCount('t-pass', S.passes);
    if (this.heroMode === 'total') { this.seedCount('k-in', S.kIn ?? 0, true); this.seedCount('k-cache', S.kCache ?? 0, true); this.seedCount('k-out', S.kOut ?? 0, true); this.seedCount('k-rsn', S.kRsn ?? 0, true); }
    this.paintMode();
    this.passShown = Math.max(0, Math.round(S.passTok || 0)); this.passIn = Math.max(0, Math.round(S.passIn || 0)); this.paintPass();
    this.passNum = S.passNum;
    this.tpsEma = S.tps; this.tpsHas = S.tps > 0; this.tpsStale = true;
    setText(R.tps, this.tpsHas ? String(Math.round(S.tps)) : '—');
    const working = S.state.startsWith('working'), idle = S.state.startsWith('idle'), off = S.state.startsWith('offline');
    setClass(R.card, 'working', working); setClass(R.card, 'idle', idle && S.state.endsWith('L')); setClass(R.card, 'offline', off);
    setText(R.state, off ? 'OFFLINE' : idle && S.state.endsWith('L') ? 'STANDBY' : 'LIVE');
    setClass(R.sub, 'act', working);
    if (working && S.startedAt) setText(R.elapsed, fmtTime(Date.now() - S.startedAt));
  }

  private async poll() {
    try {
      const r = await fetch('/__devfeed', { cache: 'no-store' });
      const d = (await r.json()) as DevFeed;
      d.items = Array.isArray(d.items) ? d.items : [];
      this.ingest(d);
    } catch { /* production build: no feed */ }
  }

  private ingest(d: DevFeed) {
    const prev = this.feed;
    this.feed = d;
    // new items -> lower-thirds / chips (never replay history on first load)
    const fresh: DevFeedItem[] = [];
    for (const it of d.items) { const k = itemKey(it); if (!this.seen.has(k)) { this.seen.add(k); fresh.push(it); } }
    if (this.firstPoll) this.firstPoll = false;
    else if (fresh.length) {
      this.onNew();
      for (const it of fresh.slice().reverse()) if (it.kind === 'ship') this.queueShip(it);
    }
    // token rate: instantaneous for the odometer, 30 s EMA for the tok/s readout
    const L = d.loop;
    if (L && L.passTokens !== undefined && (L.at !== this.prevAt || L.pass !== this.prevPass)) {
      const pt = L.passTokens;
      if (L.pass === this.prevPass && this.prevTok >= 0 && L.at > this.prevAt && pt >= this.prevTok) {
        const dtS = (L.at - this.prevAt) / 1000, inst = (pt - this.prevTok) / dtS;
        if (inst > 0) {
          const alpha = 1 - Math.exp(-dtS / 30);
          this.tpsEma = this.tpsEma > 0 ? this.tpsEma + alpha * (inst - this.tpsEma) : inst; this.tpsHas = true; this.tpsStale = false;
          this.rate = this.rate > 0 ? this.rate * 0.5 + inst * 0.5 : inst;
        } else { this.tpsStale = true; this.rate = 0; } // reading/thinking: hold the last tok/s, dimmed
      } else {
        const r0 = pt / Math.max(1, (L.at - L.startedAt) / 1000);
        this.rate = r0; if (r0 > 0 && !this.tpsHas) { this.tpsEma = r0; this.tpsHas = true; } this.tpsStale = false;
      }
      this.tokBase = pt; this.tokBaseAt = Date.now();
      this.prevTok = pt; this.prevAt = L.at; this.prevPass = L.pass;
    }
    void prev;
    this.ingestStream(d);
    this.render();
    this.tick();
  }

  private status(): 'working' | 'idle' | 'offline' {
    const d = this.feed!, L = d.loop, now = Date.now();
    if (L) {
      if (L.state === 'offline') return 'offline';
      if (L.state === 'working' && now - L.at > 150000) return 'offline'; // heartbeat lost
      return L.state;
    }
    return d.nowBy === 'local' && d.updated && now - d.updated < 120000 ? 'working' : 'idle';
  }

  private idleLong(): boolean {
    const L = this.feed?.loop;
    return this.status() === 'idle' && Date.now() - (L?.last?.endedAt ?? L?.at ?? this.feed?.updated ?? 0) > 60000;
  }

  private render() {
    const d = this.feed!, L = d.loop, st = this.status(), R = this.ref;
    const card = R.card;
    const standby = this.idleLong();
    setClass(card, 'working', st === 'working'); setClass(card, 'idle', standby); setClass(card, 'offline', st === 'offline');
    setText(R.state, st === 'offline' ? 'OFFLINE' : standby ? 'STANDBY' : 'LIVE');
    setText(R.pass, L ? `PASS #${L.pass}` : '');
    setText(R.model, prettyModel(L?.model));
    let task: string, sub = '';
    if (st === 'offline') { task = 'MODEL OFFLINE — WAITING'; sub = L?.last ? `last: ${cleanText(L.last.task, 70)}` : ''; }
    else if (st === 'idle') {
      const l = L?.last, nx = L?.batch?.next?.[0];
      task = l ? `✓ ${cleanText(l.task, 100)}` : cleanText(d.now || this.saved?.task || 'ready', 100);
      sub = nx ? `next: ${cleanText(nx, 90)}` : l ? `${fmtTime(l.durS * 1000)} · ${fmtNum(l.tokens)} tok · ${l.files.length} files${l.tscClean ? ' · ✓ type-check' : ''}` : '';
    } else {
      task = cleanText(L?.task || d.now || 'working…', 110);
      const act = cleanActivity(L?.activity);
      sub = !act || act.toLowerCase() === task.toLowerCase() ? 'thinking…' : act;
    }
    setClass(R.sub, 'act', st === 'working');
    setText(R.task, task);
    if (this.shown !== sub) { // crossfade on change
      this.shown = sub; R.sub.textContent = sub;
      R.sub.classList.remove('swap'); void R.sub.offsetWidth; R.sub.classList.add('swap');
    }
    this.renderBatch(L);
    if (L) {
      this.count('t-ship', L.totals.shipped, false, true); this.count('t-files', L.totals.files, false, true); this.count('t-pass', L.totals.pass, false, true);
      for (const [id, v] of [['t-ship', L.totals.shipped], ['t-files', L.totals.files], ['t-pass', L.totals.pass]] as [string, number][]) setClass(R[id].parentElement!, 'zero', !(v > 0) && (this.tw.get(id)?.to ?? 0) <= 0);
      setText(R.since, `SINCE ${L.totals.since.split(' ')[0]}`);
    }
    setText(R['elapsed-l'], st === 'working' ? 'ELAPSED' : 'LAST PASS');
    setText(R['tok-l'], (st === 'working' ? 'THIS PASS' : 'LAST PASS') + (this.heroMode === 'total' ? ' · IN / OUT' : ''));
    this.renderList();
  }

  /** Per-second: elapsed clock, odometer + token estimate, persistence. DOM writes only when text changes. */
  private tick() {
    const R = this.ref, now = Date.now();
    if (!this.feed) {
      const S = this.saved;
      if (S && S.state.startsWith('working') && S.startedAt) setText(R.elapsed, fmtTime(now - S.startedAt));
      return;
    }
    const d = this.feed, L = d.loop, st = this.status(), key = st + (this.idleLong() ? 'L' : '');
    if (key !== (R.card.dataset.s ?? '')) { R.card.dataset.s = key; this.render(); }
    let spot = false;
    try { spot = (this.game as any).showreel?.debug?.()?.shot === 'spot'; } catch { /* showreel not present */ }
    setClass(this.root, 'spot', spot);
    if (L && L.pass !== this.passNum) this.passNum = L.pass;
    // per-pass counter: restarts whenever its source changes (new pass, or working <-> showing the last finished pass)
    const src = st === 'working' ? `w${L?.pass}` : `l${L?.last?.pass}`;
    if (src !== this.tokSrc) { this.tokSrc = src; this.passShown = 0; this.passIn = 0; } // per-pass counters restart only when their source changes
    const hasTot = !!L && typeof L.totals?.tokTotal === 'number' && L.totals.tokTotal > 0;
    if (hasTot && this.heroMode !== 'total') { this.heroMode = 'total'; this.paintMode(); this.render(); } // breakdown arrived: the hero counts up from generated to total
    let allTok = this.tw.get('t-tok')?.to ?? 0, est = 0, inLive = 0, cacheLive = 0;
    if (st === 'working' && L) {
      setText(R.elapsed, fmtTime(now - L.startedAt));
      if (L.passTokens !== undefined) {
        // bounded extrapolation: never more than ~8 s past the last poll
        est = this.tokBase + Math.min(this.rate * Math.min(8, (now - this.tokBaseAt) / 1000), this.rate * 8);
        est = Math.max(est, L.passTokens);
        this.passShown = Math.max(this.passShown, Math.round(est));
        allTok = L.totals.tokens + est;
      } else allTok = L.totals.tokens;
      this.passIn = Math.max(this.passIn, Math.round(L.passIn ?? 0)); // prompt tokens arrive in per-request bursts: no extrapolation
      inLive = this.passIn; cacheLive = Math.min(inLive, Math.max(0, L.passCache ?? 0));
    } else if (L) {
      setText(R.elapsed, L.last ? fmtTime(L.last.durS * 1000) : '--:--');
      if (L.last) { this.passShown = Math.max(this.passShown, L.last.tokens); this.passIn = Math.max(this.passIn, Math.round(L.last.tokIn ?? 0)); }
      allTok = L.totals.tokens;
    }
    if (L) {
      const T = L.totals, total = this.heroMode === 'total', working = st === 'working', cur = this.tw.get('t-tok');
      this.paintPass();
      const gen = allTok, tIn = T.tokIn ?? Math.max(0, (T.tokTotal ?? 0) - T.tokens);
      const truth = total ? (T.tokTotal ?? 0) + (working ? (L.passIn ?? 0) + (L.passTokens ?? 0) : 0) : T.tokens + (working ? L.passTokens ?? 0 : 0);
      if (total && !hasTot) { /* feed lost its breakdown (an older loop is running): hold every odometer where it is */ }
      else {
        if (total) allTok = tIn + inLive + gen; // TOTAL = all prompt tokens + all generated tokens
        if (cur && cur.to > truth * (total ? 1.01 : 1) + 5000) { cancelAnimationFrame(cur.raf); this.seedCount('t-tok', allTok); } // stale/bad value: snap silently
        else this.count('t-tok', allTok, false, true);
        if (total) {
          this.count('k-in', tIn + inLive, true, true); this.count('k-cache', (T.tokCache ?? 0) + cacheLive, true, true);
          this.count('k-out', gen, true, true); this.count('k-rsn', T.tokReason ?? 0, true, true);
        }
      }
      this.dbg = { feedTotals: T.tokens, feedPass: L.passTokens ?? 0, est: Math.round(est), shown: this.tw.get('t-tok')?.to ?? 0, passShown: this.passShown, passText: R.tok.textContent ?? '', rate: Math.round(this.rate * 10) / 10,
        mode: this.heroMode, truth: Math.round(truth), feedTotal: T.tokTotal ?? 0, feedIn: T.tokIn ?? 0, feedCache: T.tokCache ?? 0, feedReason: T.tokReason ?? 0, passIn: this.passIn, feedPassIn: L.passIn ?? 0, feedPassCache: L.passCache ?? 0,
        kIn: this.tw.get('k-in')?.to ?? 0, kCache: this.tw.get('k-cache')?.to ?? 0, kOut: this.tw.get('k-out')?.to ?? 0, kRsn: this.tw.get('k-rsn')?.to ?? 0 };
    }
    if (this.tpsHas) setText(R.tps, String(Math.round(this.tpsEma)));
    setClass(R.tps.parentElement!, 'dim', this.tpsStale || st !== 'working');
    this.persist(st, key);
    this.fitOut();
    this.streamStatus(st);
    this.saveStream();
  }

  // ---- MODEL OUTPUT stream pane ------------------------------------------
  private lastCls = ''; private q: string[] = []; private lastSeq = -1; private streamPass = -1; private relT = 0; private lastLineAt = 0; private streamSave = ''; private lh = 0;

  private static usable(raw: string): string {
    const t = String(raw ?? '').replace(/[^\x20-\x7e]/g, ' ').replace(/\s+$/, '');
    if (!t.trim()) return '';
    if (/^[\W_]+$/.test(t.trim()) && !t.trim().startsWith('@@')) return '';
    return t.length > 150 ? t.slice(0, 149) + '…' : t;
  }

  private mkLine(raw: string): HTMLElement {
    const el = document.createElement('div');
    const verb = /^(Read|Edit|Write|Glob|Grep|Bash|Task|List|Patch|Fetch|Search|TodoWrite)\b\s*(.*)$/.exec(raw);
    let cls = 'think', head = '', rest = raw;
    if (raw.startsWith('── ')) cls = 'div';
    else if (raw.startsWith('$ ')) { cls = 'sh'; head = '$'; rest = raw.slice(2); }
    else if (verb) { cls = 'tool'; head = verb[1]; rest = verb[2]; }
    else if (/error\s+TS\d+|\berror:|\bERROR\b/.test(raw)) cls = 'err';
    else if (raw.startsWith('@@')) cls = 'hunk';
    else if (raw.startsWith('+') && !raw.startsWith('+++')) cls = 'add';
    else if (raw.startsWith('-') && !raw.startsWith('---')) cls = 'del';
    else if (/^ \S/.test(raw)) cls = 'o'; // diff context
    else if (raw.startsWith('  ') && this.lastCls === 'think') cls = 'think'; // wrapped continuation of a reasoning line
    if (cls === 'think') { const m = /^(Thinking|Reasoning|Thought)\b[:\s]*/i.exec(raw); if (m) { head = m[0].trim(); rest = raw.slice(m[0].length); } }
    this.lastCls = cls;
    el.className = 'ln ' + cls;
    if (head) { const b = document.createElement('b'); b.textContent = head; el.appendChild(b); }
    el.appendChild(document.createTextNode(head ? ' ' + rest : rest));
    return el;
  }

  private paint(raw: string, animate: boolean) {
    const lines = this.ref['out-lines'], cur = this.ref['out-cur'];
    const el = this.mkLine(raw);
    lines.insertBefore(el, cur);
    while (lines.childElementCount > DOM_CAP + 1) lines.firstElementChild!.remove();
    if (!animate) return;
    this.lh = el.offsetHeight || this.lh;
    if (typeof lines.animate === 'function') {
      lines.animate([{ transform: `translateY(${this.lh}px)` }, { transform: 'none' }], { duration: 80, easing: 'ease-out' }); // older lines scroll up
      el.animate([{ clipPath: 'inset(0 100% 0 0)' }, { clipPath: 'inset(0 0 0 0)' }], { duration: 60, easing: 'linear' }); // quick type-in
    }
  }

  private release() {
    this.relT = 0;
    if (!this.q.length) return;
    const n = this.q.length > 80 ? 3 : this.q.length > 40 ? 2 : 1; // catch up faster when far behind
    for (let i = 0; i < n && this.q.length; i++) this.paint(this.q.shift()!, i === n - 1 || !this.q.length);
    this.lastLineAt = Date.now();
    if (this.q.length) this.relT = window.setTimeout(() => this.release(), Math.min(120, Math.max(16, Math.round(1000 / (this.q.length + 1)))));
  }

  private ingestStream(d: DevFeed) {
    const L = d.loop, arr = L?.stream;
    if (!L || !Array.isArray(arr) || typeof L.streamSeq !== 'number') return;
    const seq = L.streamSeq;
    const lines = this.ref['out-lines'];
    const fresh = lines.childElementCount <= 1;
    if (L.pass !== this.streamPass || seq < this.lastSeq) {
      // new pass: clear and start over with a divider
      const had = this.streamPass !== -1 || !fresh;
      for (const c of Array.from(lines.children)) if (c !== this.ref['out-cur']) c.remove();
      this.q.length = 0; clearTimeout(this.relT); this.relT = 0;
      this.streamPass = L.pass;
      const take = arr.slice(-Math.min(arr.length, seq)).map(LocalModelPanel.usable).filter(Boolean);
      if (had) this.q.push(`── PASS #${L.pass} · ${cleanText(L.task, 60)} ──`);
      // backlog we missed: show the most recent lines instantly instead of flooding the queue
      const seed = take.slice(-VISIBLE_SEED); if (!had) for (const t of seed) this.paint(t, false); else this.q.push(...seed);
      this.lastSeq = seq;
    } else if (seq > this.lastSeq) {
      const n = this.lastSeq < 0 ? Math.min(arr.length, VISIBLE_SEED) : Math.min(arr.length, seq - this.lastSeq);
      const take = arr.slice(-n).map(LocalModelPanel.usable).filter(Boolean);
      if (this.lastSeq < 0 && fresh) for (const t of take) this.paint(t, false); else this.q.push(...take);
      this.lastSeq = seq;
    }
    if (this.q.length > 300) this.q.splice(0, this.q.length - 300);
    if (this.q.length && !this.relT) this.relT = window.setTimeout(() => this.release(), 16);
  }

  private restoreStream() {
    try {
      const v = JSON.parse(sessionStorage.getItem(STREAM_KEY) ?? 'null') as { pass: number; seq: number; lines: string[] } | null;
      if (!v || !Array.isArray(v.lines)) return;
      for (const t of v.lines.slice(-VISIBLE_SEED)) this.paint(t, false);
      this.streamPass = v.pass; this.lastSeq = v.seq;
    } catch { /* unavailable */ }
  }

  private saveStream() {
    const lines = Array.from(this.ref['out-lines'].children).filter((c) => c !== this.ref['out-cur']).slice(-VISIBLE_SEED).map((c) => c.textContent ?? '');
    const json = JSON.stringify({ pass: this.streamPass, seq: this.lastSeq, lines });
    if (json === this.streamSave) return;
    this.streamSave = json;
    try { sessionStorage.setItem(STREAM_KEY, json); } catch { /* unavailable */ }
  }

  private fitLines = 0;
  /** Reduce the visible output lines so the whole stack stays above the minimap block (bottom-left). */
  private fitOut() {
    const vp = this.ref.out.querySelector('.vp') as HTMLElement, bl = document.getElementById('rg-bl');
    const H = window.innerHeight, want = H >= 1200 ? 18 : 12;
    if (!vp || !vp.offsetHeight) return;
    const lines = this.fitLines || want;
    const lineH = vp.offsetHeight / lines, top = this.root.getBoundingClientRect().top;
    const fixed = this.root.offsetHeight - vp.offsetHeight;
    const limit = (bl ? bl.getBoundingClientRect().top + 12 : H - 260) - Math.max(8, H * 0.012);
    const n = Math.max(5, Math.min(want, Math.floor((limit - top - fixed) / lineH)));
    if (n !== this.fitLines) { this.fitLines = n; this.root.style.setProperty('--out-lines', String(n)); }
  }

  private streamStatus(st: string) {
    const R = this.ref, out = R.out, live = st === 'working';
    setClass(out, 'off', !live);
    const thinking = live && !this.q.length && Date.now() - this.lastLineAt > 1500;
    const t = st === 'offline' ? 'offline' : !live ? '✓ pass done' : this.tpsHas ? `${Math.round(this.tpsEma)} tok/s` : thinking ? 'thinking' : 'live';
    setClass(R['out-st'], 'think', thinking);
    setClass(R['out-st'], 'idle', !live);
    setText(R['out-st'].querySelector('u') as HTMLElement, t);
    setText(R['out-tok'], live && this.passShown > 0 ? `+${this.passShown.toLocaleString('en-US')} tok this pass` : '');
  }

  // ---- on-air test counter (bus 'streamTest') -----------------------------
  private tests = { p: 0, f: 0 };
  private initTests() {
    // the last 30 results under the current test rule (src/dev/StreamTests.ts keeps them; the all-time count mixed two rules)
    try { const v = JSON.parse(localStorage.getItem('havocbay-tests-recent-v2') ?? '[]'); if (Array.isArray(v)) { const p = v.filter((x) => x).length; this.tests = { p, f: v.length - p }; } } catch { /* unavailable */ }
    this.paintTests(false);
    try {
      (this.game.bus as any).on('streamTest', (r: { pass?: boolean; tally?: { p: number; f: number } }) => {
        if (r?.tally) this.tests = { p: r.tally.p, f: r.tally.f };
        this.renderBatch(this.feed?.loop);
        this.paintTests(true, !!r?.pass);
      });
    } catch { /* bus unavailable */ }
  }
  private paintTests(flash: boolean, ok = true) {
    const el = this.ref.tests, n = this.tests.p + this.tests.f;
    setText(el, n ? `LAST ${n} TESTS ✓ ${this.tests.p} passed · ✗ ${this.tests.f} failed` : '');
    if (flash) { el.classList.remove('ok', 'bad'); void el.offsetWidth; el.classList.add(ok ? 'ok' : 'bad'); }
  }

  /** Read-only snapshot for on-stream diagnosis. */
  debug() { return { ...this.dbg, streamSeq: this.lastSeq, queued: this.q.length, lines: this.ref['out-lines'].childElementCount - 1, tokSrc: this.tokSrc, tps: Math.round(this.tpsEma) }; }

  private persist(st: string, key: string) {
    const R = this.ref, L = this.feed?.loop, n = (id: string) => this.tw.get(id)?.to ?? 0;
    const o: Persist = { savedAt: Date.now(), allTok: n('t-tok'), items: n('t-ship'), files: n('t-files'), passes: n('t-pass'), passTok: this.passShown, passNum: this.passNum, tps: this.tpsEma,
      task: R.task.textContent ?? '', sub: this.shown, pass: R.pass.textContent ?? '', model: R.model.textContent ?? '', since: L?.totals.since ?? this.saved?.since ?? '', state: key || st, startedAt: L?.startedAt ?? 0,
      mode: this.heroMode, kIn: n('k-in'), kCache: n('k-cache'), kOut: n('k-out'), kRsn: n('k-rsn'), passIn: this.passIn };
    if (!(o.allTok > 0) && this.saved) return;
    const sig = JSON.stringify({ ...o, savedAt: 0 });
    if (sig === this.lastSave) return;
    this.lastSave = sig;
    const json = JSON.stringify(o);
    try { sessionStorage.setItem(STORE_KEY, json); } catch { /* unavailable */ }
    try { localStorage.setItem(STORE_KEY, json); } catch { /* unavailable */ }
  }

  /** Animated count-up; only runs a short rAF tween when the target changes. */
  private count(id: string, to: number, compact = false, mono = false) {
    const el = this.ref[id];
    let t = this.tw.get(id);
    if (!t) { t = { cur: -1, to, raf: 0, el }; this.tw.set(id, t); }
    to = Math.max(0, Math.round(to));
    if (mono && t.cur >= 0) to = Math.max(to, t.to); // odometers never go down
    const fmt = (n: number) => (compact ? fmtCompact(n) : Math.round(n).toLocaleString('en-US'));
    if (t.cur < 0) { t.cur = to; t.to = to; setText(el, fmt(to)); return; }
    if (to === t.to) return;
    t.to = to;
    const from = t.cur, t0 = performance.now(), dur = 900;
    cancelAnimationFrame(t.raf);
    const step = (ts: number) => {
      const k = Math.min(1, (ts - t0) / dur), e = 1 - (1 - k) * (1 - k);
      t!.cur = from + (to - from) * e;
      setText(el, fmt(t!.cur));
      if (k < 1) t!.raf = requestAnimationFrame(step);
    };
    t.raf = requestAnimationFrame(step);
  }

  private lines(): { by: 'local' | 'claude'; kind: string; t: string; text: string; key: string }[] {
    const out: { by: 'local' | 'claude'; kind: string; t: string; text: string; key: string }[] = [];
    let lastTest = false;
    for (const it of this.feed!.items) {
      const by = itemBy(it);
      if (by !== 'local') continue; // the stream shows only the local model
      if (it.kind === 'test') {
        if (lastTest) continue; // collapse consecutive test lines
        lastTest = true;
        const ok = /tsc|type.?check|clean|pass/i.test(it.text);
        out.push({ by, kind: 'test', t: it.t, text: ok ? '✓ type-check passed' : cleanText(it.text, 70), key: itemKey(it) });
      } else {
        lastTest = false;
        const text = cleanText(it.text);
        if (text) out.push({ by, kind: it.kind, t: it.t, text, key: itemKey(it) });
      }
      if (out.length >= MAX_LINES) break;
    }
    return out;
  }

  private batchSig = '';
  private renderBatch(L: LoopInfo | undefined) {
    const b = L?.batch, R = this.ref;
    if (!b || !(b.total > 0)) {
      const tests = this.tests.p + this.tests.f > 0; // no batch: keep the rail only as the test-counter row
      const sig = tests ? 'tests' : '';
      if (sig !== this.batchSig) { this.batchSig = sig; R.batch.style.display = tests ? '' : 'none'; R['b-h'].textContent = ''; R['b-n'].textContent = ''; R['b-t'].textContent = ''; }
      return;
    }
    const next = b.next?.[0] ? cleanText(b.next[0], 60) : '';
    const sig = `${b.done}/${b.total}|${next}`;
    if (sig === this.batchSig) return;
    this.batchSig = sig;
    R.batch.style.display = '';
    R['b-h'].textContent = `SHOWCASE ${b.done}/${b.total}`;
    R['b-n'].textContent = next ? `NEXT: ${next}` : '';
    const t = R['b-t'], n = Math.min(40, b.total);
    if (t.childElementCount !== n) { t.textContent = ''; for (let i = 0; i < n; i++) t.appendChild(document.createElement('i')); }
    const done = Math.round((b.done / b.total) * n);
    Array.from(t.children).forEach((c, i) => c.classList.toggle('d', i < done));
  }

  private renderList() {
    const ls = this.lines(), sig = ls.map((l) => l.key).join('¦');
    if (sig === this.listKeys) return;
    const old = new Set(this.listKeys.split('¦'));
    this.listKeys = sig;
    const list = this.ref.list;
    list.textContent = '';
    for (const l of ls) {
      const row = document.createElement('div');
      row.className = `lm-it ${l.by} ${l.kind}${old.has(l.key) ? '' : ' new'}`;
      const badge = document.createElement('span'); badge.className = 'by'; badge.textContent = l.kind === 'steer' ? 'STEER' : l.by === 'local' ? 'LOCAL' : 'CLAUDE';
      const tm = document.createElement('span'); tm.className = 't'; tm.textContent = l.t;
      const x = document.createElement('span'); x.className = 'x'; x.textContent = l.text;
      row.append(badge, tm, x);
      list.appendChild(row);
    }
  }

  // ---- lower-third / chip -------------------------------------------------
  private queueShip(item: DevFeedItem) {
    if (itemBy(item) !== 'local') return; // Claude-lane ships are shown only as a list badge (the stream is about the local model)
    const L = this.feed?.loop, last = L?.last;
    // A ship posted mid-pass names its own system; never borrow the previous pass's files.
    const sys = itemSys(item);
    const sysFile = sys ? sysFileName(sys) : null;
    let files: string[] = [];
    if (sysFile) files = [sysFile];
    else if (last && Array.isArray(last.files) && typeof item.at === 'number' && typeof last.endedAt === 'number' && last.endedAt > item.at)
      files = [...new Set(last.files.map(baseName).filter(Boolean))].slice(0, 6);
    // The running pass when the item came during it, else the finished pass that ended after it.
    const during = !!L && L.state === 'working' && (typeof item.at !== 'number' || (typeof L.startedAt === 'number' && item.at >= L.startedAt));
    const pass = during ? L!.pass : last?.pass ?? L?.pass ?? 0;
    (this.game.bus as any).emit('localShip', item);
    this.shipQ.push({ item, pass, files });
    this.nextShip();
  }

  /** Anchor the lower-third bottom-left above the whole minimap block (measured), but never over the feed stack. */
  private place(el: HTMLElement) {
    const bl = document.getElementById('rg-bl'), feed = this.root;
    const H = window.innerHeight;
    const gap = Math.max(8, H * 0.012);
    const blTop = bl ? bl.getBoundingClientRect().top + 12 : H - 260; // region has 12px paint padding
    let bottom = Math.max(8, H - blTop + gap);
    const h = el.offsetHeight + 20, feedB = feed.getBoundingClientRect().bottom;
    if (H - bottom - h < feedB + gap) bottom = Math.max(8, H - (feedB + gap) - h); // squeeze below the feed stack if there is no room
    const cap = this.reelCaption();
    if (cap) bottom = Math.max(bottom, H * 0.09 + cap.offsetHeight + gap); // the showreel caption (bottom: 9%) has the lower third
    this.stack.style.bottom = `${Math.round(bottom)}px`;
  }

  /** the showreel's caption card while it is up (none on the reload cover's panel page) */
  private reelCaption(): HTMLElement | null {
    const c = (this.game as any).showreel?.caption as HTMLElement | undefined;
    return c && c.style.opacity === '1' ? c : null;
  }
  private shipWait = 0;

  /** the card waits (at most 30 s) for a showreel caption to finish; one that appears while the card is up lifts it */
  private nextShip() {
    if (this.shipBusy || !this.shipQ.length) return;
    if (this.reelCaption() && this.shipWait < 30) {
      this.shipWait++; this.shipBusy = true;
      setTimeout(() => { this.shipBusy = false; this.nextShip(); }, 1000);
      return;
    }
    this.shipWait = 0;
    const q = this.shipQ.shift()!;
    this.shipBusy = true;
    const el = this.stack.querySelector('#lm-ship') as HTMLElement;
    (el.querySelector('.k') as HTMLElement).textContent = `★ JUST SHIPPED · BUILT BY THE LOCAL MODEL${q.pass ? ` · PASS ${q.pass}` : ''}`;
    (el.querySelector('.x') as HTMLElement).textContent = cleanText(q.item.text, 120);
    const f = el.querySelector('.f') as HTMLElement;
    f.textContent = '';
    for (const n of q.files) { const c = document.createElement('span'); c.textContent = n; f.appendChild(c); }
    f.style.display = q.files.length ? '' : 'none';
    el.style.display = 'block';
    this.place(el);
    void el.offsetWidth;
    el.classList.add('on');
    let lifted = !!this.reelCaption();
    const watch = setInterval(() => { if (!lifted && this.reelCaption()) { lifted = true; this.place(el); } }, 200);
    setTimeout(() => { clearInterval(watch); el.classList.remove('on'); setTimeout(() => { el.style.display = ''; this.shipBusy = false; this.nextShip(); }, 700); }, SHIP_MS);
  }
}

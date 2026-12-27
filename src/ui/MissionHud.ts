import { adoptFaces } from './Faces';
import { setDisplay, setText } from './dom';
import * as THREE from 'three';
import { playerPos } from '../missions/Craft';
import type { Game } from '../core/Game';
import { touchText } from './play/touchText';
import { IS_TOUCH } from '../core/Tier';
import { IS_STREAM } from './play/mode';

const CSS = `
#mh-obj{left:50%;top:58px;transform:translateX(-50%);min-width:380px;max-width:760px;text-align:center;opacity:0;transition:opacity .3s}
#mh-obj .tag{display:inline-block;font-family:'Bebas Neue';font-size:17px;letter-spacing:3px;padding:1px 10px;border-radius:3px;color:#000;margin-bottom:4px;text-shadow:none}
#mh-obj .txt{font-size:25px;font-weight:700;letter-spacing:1px;line-height:1.15;background:linear-gradient(90deg,transparent,rgba(0,0,0,.55) 15%,rgba(0,0,0,.55) 85%,transparent);padding:5px 40px}
#mh-obj .txt.flash{animation:mhflash .7s ease-out}
@keyframes mhflash{0%{transform:scale(1.18);color:#ffe27a}100%{transform:scale(1);color:#fff}}
#mh-obj .row{display:flex;gap:14px;justify-content:center;align-items:center;margin-top:5px}
#mh-obj .timer{font-family:'Bebas Neue';font-size:34px;letter-spacing:2px;line-height:1}
#mh-obj .timer.low{color:#ff4b4b;animation:blink .5s steps(2) infinite}
#mh-obj .meter{width:240px}
#mh-obj .meter .l{font-size:13px;letter-spacing:2px;opacity:.85;font-weight:700}
#mh-obj .meter .b{height:8px;background:rgba(0,0,0,.55);border-radius:4px;overflow:hidden;margin-top:2px}
#mh-obj .meter .b i{display:block;height:100%;transition:width .15s;border-radius:4px}
#mh-cap{left:50%;bottom:168px;transform:translateX(-50%);max-width:900px;text-align:center;font-size:24px;font-weight:600;background:rgba(0,0,0,.5);padding:6px 18px;border-radius:6px;opacity:0;transition:opacity .25s}
#mh-cap b{font-family:'Bebas Neue';letter-spacing:2px;font-size:26px;margin-right:8px}
#mh-arrow{left:0;top:0;width:0;height:0;display:none}
#mh-arrow .a{position:absolute;left:-16px;top:-16px;width:32px;height:32px;filter:drop-shadow(0 0 6px rgba(0,0,0,.8))}
#mh-arrow .d{position:absolute;left:-40px;top:20px;width:80px;text-align:center;font-family:'Bebas Neue';font-size:20px;letter-spacing:1px}
#mh-banner{left:50%;top:21%;transform:translateX(-50%);text-align:center;opacity:0;transition:opacity .4s;pointer-events:none}
#mh-banner h2{margin:0;font-family:'Bebas Neue';font-size:120px;letter-spacing:10px;line-height:.9}
#mh-banner.pass h2{color:#ffe680;-webkit-text-stroke:3px #2a1a00;paint-order:stroke fill;text-shadow:0 3px 0 #2a1a00,0 6px 14px rgba(0,0,0,.6)}
#mh-banner.fail h2{color:#ff3b3b;text-shadow:0 0 40px rgba(120,0,0,.9)}
#mh-banner.show h2{animation:mhpop .6s cubic-bezier(.2,1.6,.4,1)}
@keyframes mhpop{0%{transform:scale(2.2);opacity:0}100%{transform:scale(1);opacity:1}}
#mh-banner .sub{font-size:28px;letter-spacing:4px;font-weight:700;margin-top:6px}
#mh-banner .sub span{margin:0 12px}
#mh-banner .rank{margin-top:10px;font-family:'Bebas Neue';font-size:30px;letter-spacing:4px;color:#7dd8ff}
#mh-banner .rk{width:320px;height:8px;margin:6px auto 0;background:rgba(0,0,0,.55);border-radius:4px;overflow:hidden}
#mh-banner .rk i{display:block;height:100%;background:linear-gradient(90deg,#3d9bdc,#9ae6ff)}
#mh-offer{left:50%;bottom:205px;transform:translateX(-50%);text-align:center;font-size:22px;font-weight:700;letter-spacing:2px;background:rgba(0,0,0,.55);padding:7px 20px 9px;border-radius:8px;opacity:0;transition:opacity .2s;white-space:nowrap}
#mh-offer .hb-face{display:inline-flex;vertical-align:middle;width:44px;height:44px;margin:0 10px 0 -8px}#mh-banner .hb-face{width:92px;height:92px;margin:0 auto 8px;font-size:40px;border:3px solid rgba(255,255,255,.85);box-shadow:0 4px 18px rgba(0,0,0,.5)}
body.hb-calm.hb-moving #mh-banner .hb-face{display:none}
#mh-offer .bar{height:4px;background:rgba(255,255,255,.15);margin-top:6px;border-radius:2px;overflow:hidden}
#mh-offer .bar i{display:block;height:100%;width:0}
#mh-aband{left:50%;top:150px;transform:translateX(-50%);font-size:18px;font-weight:700;letter-spacing:3px;color:#ff8080;opacity:0;text-align:center}
#mh-aband .bar{width:220px;height:5px;background:rgba(0,0,0,.5);margin:4px auto 0;border-radius:3px;overflow:hidden}
#mh-aband .bar i{display:block;height:100%;background:#ff5050}
#mh-arrow .h{position:absolute;left:-60px;top:42px;width:120px;text-align:center;font-family:'Bebas Neue';font-size:17px;letter-spacing:2px;color:#9fe3ff}
.mh-lb{position:fixed;left:0;right:0;height:0;background:#000;z-index:40;transition:height .45s ease;pointer-events:none}
.mh-lb.t{top:0}.mh-lb.b{bottom:0}.mh-lb.on{height:11vh}
.mh-fade{position:fixed;inset:0;background:#000;opacity:0;transition:opacity .4s ease;pointer-events:none;z-index:45}.mh-fade.on{opacity:1}
#mh-banner table.bd{margin:12px auto 0;border-collapse:collapse;font-size:20px;font-weight:700;letter-spacing:2px;background:rgba(0,0,0,.45);border-radius:8px}
#mh-banner table.bd td{padding:3px 18px;text-align:left}#mh-banner table.bd td+td{text-align:right;color:#7dff8a}
#mh-banner .medal{display:inline-block;margin-top:10px;font-family:'Bebas Neue';font-size:34px;letter-spacing:5px;padding:2px 22px;border-radius:30px;color:#000}
#mh-card{left:50%;top:29%;transform:translateX(-50%);text-align:center;opacity:0;transition:opacity .25s;pointer-events:none}
#mh-card.show .big{animation:mhpop .5s cubic-bezier(.2,1.6,.4,1)}
#mh-card .big{font-family:'Bebas Neue';font-size:110px;letter-spacing:6px;line-height:.9;color:#fff;text-shadow:0 6px 30px rgba(0,0,0,.8)}
#mh-card .sub{font-size:24px;font-weight:700;letter-spacing:4px;margin-top:4px;text-shadow:0 2px 8px #000}
#mh-card .pg{position:relative;width:420px;height:10px;margin:10px auto 0;background:rgba(0,0,0,.6);border-radius:5px;overflow:visible}
#mh-card .pg i{display:block;height:100%;border-radius:5px;background:linear-gradient(90deg,#ffc93a,#fff19a)}
#mh-card .pg b{position:absolute;top:-4px;width:3px;height:18px;border-radius:2px}
`;

/** Mission HUD: objective line, timer, meter, captions, objective edge arrow, pass/fail banner, start-offer prompt. */
export class MissionHud {
  private obj: HTMLElement; private txt: HTMLElement; private tag: HTMLElement; private timer: HTMLElement; private meter: HTMLElement;
  private cap: HTMLElement; private arrow: HTMLElement; private arrowA: HTMLElement; private arrowD: HTMLElement;
  private banner: HTMLElement; private offerEl: HTMLElement; private aband: HTMLElement;
  private lastText = ''; private capT = 0; private bannerT = 0; private capQueue: [string, string, string, number][] = [];
  private v = new THREE.Vector3();
  private lastMeter = ''; private lastTimer = '';
  private fadeEl!: HTMLElement;
  private cardEl!: HTMLElement; private cardT = 0;
  private arrowH!: HTMLElement; private lbT!: HTMLElement; private lbB!: HTMLElement; private lastH = '';

  constructor(private game: Game) {
    const st = document.createElement('style');
    st.textContent = CSS;
    document.head.appendChild(st);
    const ui = document.getElementById('ui')!;
    const mk = (id: string, html = '') => { const e = document.createElement('div'); e.id = id; e.className = 'panel'; e.innerHTML = html; ui.appendChild(e); return e; };
    this.obj = mk('mh-obj', '<div class="tag"></div><div class="txt"></div><div class="row"><div class="timer"></div><div class="meter"></div></div>');
    this.tag = this.obj.querySelector('.tag')!; this.txt = this.obj.querySelector('.txt')!;
    this.timer = this.obj.querySelector('.timer')!; this.meter = this.obj.querySelector('.meter')!;
    this.cap = mk('mh-cap');
    this.arrow = mk('mh-arrow', '<svg class="a" viewBox="0 0 32 32"><path d="M16 2 L30 28 L16 21 L2 28 Z" fill="currentColor" stroke="#000" stroke-width="1.5"/></svg><div class="d"></div>');
    this.arrowA = this.arrow.querySelector('.a')!; this.arrowD = this.arrow.querySelector('.d')!;
    this.arrowH = document.createElement('div'); this.arrowH.className = 'h'; this.arrow.appendChild(this.arrowH);
    this.lbT = document.createElement('div'); this.lbT.className = 'mh-lb t';
    this.lbB = document.createElement('div'); this.lbB.className = 'mh-lb b';
    this.fadeEl = document.createElement('div'); this.fadeEl.className = 'mh-fade';
    document.body.append(this.lbT, this.lbB, this.fadeEl);
    this.banner = mk('mh-banner');
    this.offerEl = mk('mh-offer');
    this.cardEl = mk('mh-card');
    this.aband = mk('mh-aband', 'HOLD BACKSPACE TO ABANDON<div class="bar"><i></i></div>');
  }

  setObjective(tag: string | null, color: string, text: string) {
    if (!text) { this.obj.style.opacity = '0'; this.lastText = ''; return; }
    this.obj.style.opacity = '1';
    setDisplay(this.tag, tag ? 'inline-block' : 'none');
    if (tag) { this.tag.textContent = tag; this.tag.style.background = color; }
    if (text !== this.lastText) {
      const flash = this.lastText.split('  ·  ')[0] !== text.split('  ·  ')[0];
      this.txt.textContent = touchText(text);
      if (flash) { this.txt.classList.remove('flash'); void this.txt.offsetWidth; this.txt.classList.add('flash'); }
      this.lastText = text;
    }
  }

  setTimer(sec: number | null) {
    const s = sec == null ? '' : `${Math.floor(sec / 60)}:${String(Math.floor(sec % 60)).padStart(2, '0')}`;
    if (s === this.lastTimer) return;
    this.lastTimer = s;
    this.timer.textContent = s;
    this.timer.classList.toggle('low', sec != null && sec < 10);
  }

  setMeter(m: { v: number; label: string; danger?: boolean } | null) {
    const key = m ? `${m.label}|${Math.round(m.v * 100)}|${m.danger}` : '';
    if (key === this.lastMeter) return;
    this.lastMeter = key;
    if (!m) { this.meter.innerHTML = ''; return; }
    const col = m.danger ? 'linear-gradient(90deg,#ff3b3b,#ff9a5a)' : 'linear-gradient(90deg,#ffc93a,#fff19a)';
    this.meter.innerHTML = `<div class="l">${m.label}</div><div class="b"><i style="width:${Math.max(0, Math.min(1, m.v)) * 100}%;background:${col}"></i></div>`;
  }

  /** Subtitle caption from a contact. Queued so lines never overlap. */
  caption(who: string, color: string, line: string, secs = 3.6) {
    this.capQueue.push([who, color, touchText(line), secs]);
    if (this.capT <= 0) this.nextCaption();
  }
  /** the name of the contact whose caption is up (Contacts.ts: their hands move) */
  voice = '';
  private nextCaption() {
    const c = this.capQueue.shift(); this.voice = c ? c[0] : '';
    document.body.classList.toggle('mh-cap-on', !!c);
    if (!c) { this.cap.style.opacity = '0'; return; }
    this.cap.innerHTML = `${c[0] ? `<b style="color:${c[1]}">${c[0]}</b>` : ''}${c[2]}`;
    this.cap.style.opacity = '1';
    this.capT = c[3];
  }
  clearCaptions() { document.body.classList.remove('mh-cap-on'); this.capQueue.length = 0; this.capT = 0; this.voice = ''; this.cap.style.opacity = '0'; }

  /** Point at a world position: on-screen diamond with distance, or an edge arrow when off-screen. */
  /** what the arrow points at (the player's big map shows it) */
  at: { x: number; z: number } | null = null;
  pointAt(t: { x: number; y?: number; z: number } | null, color = '#ffd84a', near = 14) {
    this.at = t;
    if (!t) { setDisplay(this.arrow, 'none'); return; }
    const g = this.game, cam = g.gfx.camera, pp = playerPos(g);
    const d = Math.hypot(t.x - pp.x, t.z - pp.z);
    // sky / altitude targets: climb / descend hint
    const dy = t.y != null && t.y > 6 && (g as any).flying ? t.y - pp.y : 0;
    const h = dy > 18 ? `▲ CLIMB ${Math.round(dy)} M` : dy < -18 ? `▼ DESCEND ${Math.round(-dy)} M` : '';
    if (h !== this.lastH) { this.lastH = h; this.arrowH.textContent = h; }
    const ty = t.y ?? (Math.max(Math.abs(t.x), Math.abs(t.z)) < 505 ? 0 : Math.max(0, g.city.heightAt(t.x, t.z)));
    const v = this.v.set(t.x, ty + 2.2, t.z).project(cam);
    const W = window.innerWidth, H = window.innerHeight;
    const behind = v.z > 1;
    let sx = (v.x * 0.5 + 0.5) * W, sy = (-v.y * 0.5 + 0.5) * H;
    if (behind) { sx = W - sx; sy = H - sy; }
    const m = 60;
    const on = !behind && sx > m && sx < W - m && sy > m && sy < H - m;
    setDisplay(this.arrow, 'block');
    this.arrow.style.color = color;
    setText(this.arrowD, d > 999 ? `${(d / 1000).toFixed(1)} KM` : `${Math.round(d)} M`);
    if (on) {
      if (d < near && !h) { setDisplay(this.arrow, 'none'); return; }
      this.arrow.style.transform = `translate(${sx}px,${sy}px)`;
      this.arrowA.style.transform = 'rotate(180deg) scale(.8)';
    } else {
      const cx = W / 2, cy = H / 2;
      let dx = sx - cx, dy = sy - cy;
      if (behind && Math.abs(dy) < 1) dy = 1;
      const mx = IS_TOUCH && W > H ? (dx > 0 ? 300 : 190) : m; // touch: not on top of FIRE and GAS (right), QUIT JOB (left)
      const k = Math.min((cx - mx) / Math.max(1e-3, Math.abs(dx)), (cy - m) / Math.max(1e-3, Math.abs(dy)));
      dx *= k; dy *= k;
      this.arrow.style.transform = `translate(${cx + dx}px,${cy + dy}px)`;
      this.arrowA.style.transform = `rotate(${Math.atan2(dx, -dy)}rad)`;
    }
  }

  /** full-screen fade to black (0.4 s CSS transition) */
  fade(on: boolean) { this.fadeEl.classList.toggle('on', on); }

  /** cinematic bars for mission intros */
  letterbox(on: boolean) { this.lbT.classList.toggle('on', on); this.lbB.classList.toggle('on', on); }

  /** the result card is on the screen (its half-second fade included) */
  get bannerUp(): boolean { return this.bannerT > 0 || performance.now() - this.bannerOff < 500; }
  private bannerOff = -1e9;

  showBanner(kind: 'pass' | 'fail', title: string, sub: string, extra = '', secs = 5, face = '') {
    this.banner.className = `panel ${kind}`;
    this.banner.innerHTML = `${face}<h2>${title}</h2><div class="sub">${sub}</div>${extra}`; if (face) adoptFaces(this.banner);
    void this.banner.offsetWidth;
    this.banner.classList.add('show');
    this.banner.style.opacity = '1';
    this.bannerT = secs; this.fitBanner();
  }

  private fitT = 0;
  /** never on the prompt button: a tall card (face, table, medal) gets smaller until it ends above it (or above the place where it comes up) */
  private fitBanner() {
    this.fitT = 0.5;
    const b = this.banner; if (IS_TOUCH) return; // touch has its own small card (play.css)
    let end = window.innerHeight * 0.84;
    for (const id of ['hb-prompt', 'prompt']) { const r = document.getElementById(id)?.getBoundingClientRect(); if (r && r.height > 4 && r.top > window.innerHeight / 2) end = Math.min(end, r.top); }
    b.style.zoom = '';
    const h = b.offsetHeight, room = end - 12 - b.offsetTop, k = h > room ? Math.max(0.45, Math.floor(room / h * 50) / 50) : 1;
    b.style.zoom = k < 1 ? String(k) : '';
  }

  /** Big centre result card (e.g. a jump distance) with an optional progress bar + tick marks (frac 0..1, colours). */
  card(big: string, sub: string, color = '#ffd45a', bar?: { v: number; ticks: [number, string][] }, secs = 2.4) {
    const ticks = bar ? bar.ticks.map(([t, c]) => `<b style="left:${Math.min(100, t * 100)}%;background:${c}"></b>`).join('') : '';
    this.cardEl.innerHTML = `<div class="big">${big}</div><div class="sub" style="color:${color}">${sub}</div>${bar ? `<div class="pg"><i style="width:${Math.max(0, Math.min(1, bar.v)) * 100}%"></i>${ticks}</div>` : ''}`;
    this.cardEl.classList.remove('show'); void this.cardEl.offsetWidth; this.cardEl.classList.add('show');
    this.cardEl.style.opacity = '1';
    this.cardT = secs;
  }

  private offerKey = '';
  offer(text: string | null, color = '#fff', frac = 0) {
    const key = text ? `${text}|${Math.round(frac * 50)}` : '';
    if (key === this.offerKey) return;
    this.offerKey = key;
    if (!text) { this.offerEl.style.opacity = '0'; return; }
    this.offerEl.style.opacity = '1';
    this.offerEl.innerHTML = `${text}<div class="bar"><i style="width:${frac * 100}%;background:${color}"></i></div>`; adoptFaces(this.offerEl);
  }

  abandon(frac: number) {
    this.aband.style.opacity = frac > 0 ? '1' : '0';
    if (frac > 0) (this.aband.querySelector('i') as HTMLElement).style.width = `${frac * 100}%`;
  }

  private lastNow = performance.now();
  /** dt is ignored: captions/banners run on real time so slow-mo (death) doesn't stretch them */
  update(_dt: number) {
    const now = performance.now(), dt = Math.min(0.1, (now - this.lastNow) / 1000);
    this.lastNow = now;
    const wait = (this.game as any).dialogue?.playing; // one voice at a time: style.css and play.css hide this row while the dialogue card is up
    if (this.capT > 0 && !wait) { this.capT -= dt; if (this.capT <= 0) this.nextCaption(); }
    if (this.bannerT > 0 && (this.fitT -= dt) <= 0) this.fitBanner(); // the button came up, or the card changed its size (standing / moving)
    if (this.bannerT > 0) { this.bannerT -= dt; if (this.bannerT <= 0) { this.banner.style.opacity = '0'; this.bannerOff = now; } }
    if (this.cardT > 0) { this.cardT -= dt; if (this.cardT <= 0) this.cardEl.style.opacity = '0'; }
  }
}

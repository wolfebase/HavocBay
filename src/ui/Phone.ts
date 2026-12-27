import { adoptFaces, faceTag, warmFaces } from './Faces';
import { IS_PLAY } from './play/mode';
import { messageHtml, phoneTouch, rowHtml, ROWS, type PhoneRow } from './play/PhoneRows';
import { POI_STYLE, outskirtsPois } from './MapTerrain';
import * as THREE from 'three';
import type { Game, System } from '../core/Game';
import { IS_TOUCH } from '../core/Tier';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';
import { Actors } from '../missions/Actors';
import { TargetRegistry } from '../missions/Targets';
import { dist2, type Vec } from '../missions/Geo';
import { CONTACTS, IDLE_TEXTS } from '../missions/content/contacts';
import { PLACES } from '../missions/content/places';
import { fmtScore, medalColor, medalName, type Missions } from '../missions/Missions';
import { ACE } from '../missions/content/airPlaces';

const CSS = `
#phone{right:300px;bottom:0;width:290px;height:560px;transform:translateY(110%);transition:transform .35s cubic-bezier(.2,.9,.3,1.1);text-shadow:none;pointer-events:none}
#phone.open{transform:translateY(-24px)}
#phone .frame{position:absolute;inset:0;border-radius:38px;background:linear-gradient(160deg,#1c1f2a,#07080c);border:2px solid #3a4050;box-shadow:0 20px 60px rgba(0,0,0,.7),inset 0 0 0 6px #0b0d12;padding:16px 14px;display:flex;flex-direction:column}
#phone .notch{width:90px;height:20px;border-radius:12px;background:#000;margin:0 auto 6px}
#phone .status{display:flex;justify-content:space-between;font-size:13px;font-weight:700;letter-spacing:1px;opacity:.75;padding:0 8px 6px}
#phone .screen{flex:1;border-radius:22px;overflow:hidden;background:radial-gradient(ellipse at top,#25304a,#0c0f18 70%);padding:12px;position:relative}
#phone .hint{font-size:11px;letter-spacing:2px;text-align:center;opacity:.5;padding-top:7px}
#phone h3{margin:0 0 8px;font-family:'Bebas Neue';font-size:30px;letter-spacing:3px;font-weight:400}
#phone .grid{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:14px 8px;margin-top:10px}
#phone .app{overflow-wrap:anywhere;text-align:center;font-size:12px;font-weight:700;letter-spacing:1px}
#phone .app i{display:flex;align-items:center;justify-content:center;width:58px;height:58px;margin:0 auto 5px;border-radius:17px;font-style:normal;font-family:'Bebas Neue';font-size:30px;color:#fff;box-shadow:0 4px 12px rgba(0,0,0,.5);position:relative}
#phone .app.sel i{outline:3px solid #fff;outline-offset:3px;transform:scale(1.08)}
#phone .app b{position:absolute;top:-5px;right:-5px;min-width:18px;height:18px;border-radius:9px;background:#ff2d55;font-family:Rajdhani;font-size:12px;line-height:18px}
#phone .clock{font-family:'Bebas Neue';font-size:64px;text-align:center;line-height:1;margin-top:6px;letter-spacing:2px}
#phone .date{text-align:center;font-size:13px;letter-spacing:3px;opacity:.7}
#phone .list{display:flex;flex-direction:column;gap:6px;max-height:405px;overflow:hidden}
#phone .it{background:rgba(255,255,255,.06);border-radius:10px;padding:7px 10px;border-left:4px solid var(--c,#888);font-size:14px;line-height:1.2}
#phone .it.sel{background:rgba(255,255,255,.2);box-shadow:0 0 0 2px rgba(255,255,255,.6)}
#phone .it{overflow:hidden;flex:none}.hb-face{flex:none;display:flex;align-items:center;justify-content:center;border-radius:50%;background-size:cover;background-position:center;color:#0a0d12;font:700 18px/1 system-ui,-apple-system,'Segoe UI',sans-serif;text-shadow:none}
#phone .hb-face{float:left;width:38px;height:38px;margin:0 9px 0 0}#phone-buzz .hb-face{float:left;width:42px;height:42px;margin:0 10px 0 0}
#phone .it .t{font-weight:700;font-size:16px}
#phone .it .s{opacity:.7;font-size:12.5px}
#phone .it.dim{opacity:.45}
#phone .stat{display:flex;justify-content:space-between;font-size:16px;padding:5px 2px;border-bottom:1px solid rgba(255,255,255,.08)}
#phone .stat b{font-family:'Bebas Neue';font-size:22px;letter-spacing:1px;font-weight:400}
#phone .rk{height:8px;background:rgba(0,0,0,.5);border-radius:4px;overflow:hidden;margin:4px 0 10px}
#phone .rk i{display:block;height:100%;background:linear-gradient(90deg,#3d9bdc,#9ae6ff)}
#phone-buzz{right:300px;bottom:30px;width:290px;background:rgba(10,12,18,.88);border-radius:14px;padding:9px 12px;font-size:15px;border-left:5px solid #fff;opacity:0;transform:translateY(20px);transition:opacity .25s,transform .25s;text-shadow:none}
#phone-buzz.on{opacity:1;transform:none;animation:pbuzz .45s 2}
@keyframes pbuzz{0%,100%{margin-right:0}25%{margin-right:5px}75%{margin-right:-5px}}
`;

// (string & {}) admits apps added through registerApp() (docs/MULTIPLAYER.md 5.6); the built-in keys are unchanged
type AppKey = 'home' | 'jobs' | 'msgs' | 'map' | 'stats' | 'garage' | 'sos' | 'camera' | (string & {});
const APPS: { key: AppKey; name: string; glyph: string; bg: string; rows?: () => Row[] }[] = [
  { key: 'jobs', name: 'JOBS', glyph: '$', bg: 'linear-gradient(135deg,#ffb02e,#ff5e3a)' },
  { key: 'msgs', name: 'CONTACTS', glyph: '✉', bg: 'linear-gradient(135deg,#5dff8f,#18b45a)' },
  { key: 'map', name: 'MAP', glyph: '⌖', bg: 'linear-gradient(135deg,#4dd8ff,#2a6cff)' },
  { key: 'stats', name: 'STATS', glyph: '★', bg: 'linear-gradient(135deg,#c38bff,#6a3dff)' },
  { key: 'garage', name: 'GARAGE', glyph: 'G', bg: 'linear-gradient(135deg,#ff3df0,#9b1fff)' },
  { key: 'sos', name: 'SOS', glyph: '✚', bg: 'linear-gradient(135deg,#ff4b4b,#b5121b)' },
  { key: 'camera', name: 'CAMERA', glyph: '◉', bg: 'linear-gradient(135deg,#9aa3b5,#4a5368)' },
];
const GARAGE_FEE = 250;

type Row = PhoneRow;
const key = (s: string) => (IS_PLAY ? '' : s); // which key does it: the stream page only, a player's row has a button

/**
 * "Pulse OS" in-game smartphone. ArrowUp / Z to open; arrows + Enter to navigate; Backspace back.
 * Uses only arrow keys / Enter / Backspace while open, so WASD driving is never blocked.
 */
export class Phone implements System {
  open = false;
  private el: HTMLElement;
  private screen: HTMLElement;
  private statusT: HTMLElement;
  private buzz: HTMLElement;
  private app: AppKey = 'home';
  private sel = 0;
  /** a message opened to read it whole */
  private reading: { who: string | null; text: string } | null = null;
  private dirty = true;
  private clockT = 0;
  private lastUnread = 0;
  private buzzT = 0;
  private rows: Row[] = [];
  private actors: Actors;
  private delivered: Vehicle | null = null;
  private responders: { car: Vehicle; t: number; arrived: number }[] = [];
  private sosCd = 0;

  constructor(private game: Game) {
    (game as any).phone = this;
    const st = document.createElement('style');
    st.textContent = CSS;
    document.head.appendChild(st);
    const ui = document.getElementById('ui')!;
    this.el = document.createElement('div');
    this.el.id = 'phone'; this.el.className = 'panel';
    this.el.innerHTML = '<div class="frame"><div class="notch"></div><div class="status"><span>PULSE</span><span class="st"></span></div><div class="screen"></div><div class="hint">' + (IS_TOUCH ? 'PAD MOVE · OK SELECT · BACK · PHONE CLOSES' : '↑↓←→ MOVE · ENTER SELECT · ⌫ BACK · Z CLOSE') + '</div></div>';
    this.screen = this.el.querySelector('.screen')!;
    this.statusT = this.el.querySelector('.st')!;
    if (IS_PLAY) phoneTouch(this.screen, {
      pick: (i) => { this.sel = i; this.dirty = true; }, go: (i) => { this.sel = i; this.rows[i]?.act?.(); this.dirty = true; }, app: (i) => { if (APPS[i]) this.go(APPS[i].key); },
      scroll: (n) => { if (this.app !== 'home' && !this.reading) { this.sel = Math.max(0, Math.min(this.rows.length - 1, this.sel + n)); this.dirty = true; } },
    });
    this.buzz = document.createElement('div');
    this.buzz.id = 'phone-buzz'; this.buzz.className = 'panel';
    ui.append(this.el, this.buzz);
    const targets = (game as any).targets ?? new TargetRegistry();
    (game as any).targets = targets;
    this.actors = new Actors(game, targets);
  }

  private get missions(): Missions | undefined { return (this.game as any).missions; }

  /** Seam (docs/MULTIPLAYER.md 5.6): add a home-screen app tile. rows() builds its list (t title, s subtitle, c colour, dim, act on Enter).
   *  Nothing calls this by default, so the phone is unchanged until a feature registers an app. Same key twice = ignored. */
  registerApp(app: { key: string; name: string; glyph: string; bg: string; rows: () => Row[] }) {
    if (APPS.some((a) => a.key === app.key)) return;
    APPS.push(app); this.dirty = true;
  }

  private toggle(on = !this.open) {
    this.open = on;
    this.el.classList.toggle('open', on);
    if (on) { this.app = 'home'; this.sel = 0; this.dirty = true; this.buzzOff(); }
    this.game.bus.emit('mission', { kind: 'phone', id: on ? 'open' : 'close' });
  }

  private go(app: AppKey) {
    this.app = app; this.sel = 0; this.dirty = true; this.reading = null;
    if (app === 'msgs' && this.missions) this.missions.unread = 0;
  }

  // ------------------------------------------------------------------ actions
  private notify(big: string, small: string) { this.game.bus.emit('toast', { big, small }); }

  private setWp(p: Vec, label: string) { (this.game as any).waypoint = { x: p.x, z: p.z }; this.notify('GPS SET', label); }

  private deliverCar(kind: string) {
    const g = this.game, p = g.player;
    if (p.cash < GARAGE_FEE) { this.notify('NOT ENOUGH CASH', `delivery costs $${GARAGE_FEE}`); return; }
    if (this.delivered && this.delivered.driver !== 'player' && g.vehicles.includes(this.delivered)) this.actors.releaseCar(this.delivered);
    const s = this.actors.freeSpot(p.position.x, p.position.z, 18, 40);
    g.bus.emit('cash', { amount: -GARAGE_FEE, reason: 'garage delivery' });
    this.delivered = this.actors.spawnCar(kind, s, { parked: true });
    this.actors.releaseCar(this.delivered); // owned by the world now; only lingers until you drive away
    (g as any).waypoint = { x: s.x, z: s.z };
    this.notify('CAR DELIVERED', `${VEHICLE_SPECS[kind]?.name ?? kind} parked nearby  ·  -$${GARAGE_FEE}`);
    this.toggle(false);
  }

  private sos(kind: 'ambulance' | 'firetruck' | 'police') {
    const g = this.game;
    if (this.sosCd > 0) { this.notify('LINE BUSY', `try again in ${Math.ceil(this.sosCd)} s`); return; }
    this.sosCd = 25;
    const pp = g.player.position;
    const n = kind === 'police' ? 2 : 1;
    for (let i = 0; i < n; i++) {
      const s = this.actors.freeSpot(pp.x, pp.z, 110, 170);
      const car = this.actors.spawnCar(kind, s, { siren: true, drive: { goal: pp.clone(), cruise: 20, aggression: 0.6, launch: 10 } });
      this.responders.push({ car, t: 0, arrived: -1 });
    }
    if (kind === 'police') { g.wanted.addHeat(30); this.notify('PRANK CALL', 'they traced it. obviously.'); }
    else this.notify(kind === 'ambulance' ? 'AMBULANCE DISPATCHED' : 'FIRE CREW DISPATCHED', 'sirens incoming');
    this.toggle(false);
  }

  // ------------------------------------------------------------------ screens
  private buildRows(): Row[] {
    const g = this.game, m = this.missions, pp = g.player.position;
    switch (this.app) {
      case 'jobs': {
        if (!m) return [{ t: 'No signal' }];
        const rows: Row[] = m.available().filter((d) => d.kind !== 'trial').map((d) => ({
          t: d.title, c: CONTACTS[d.contact].color, who: d.contact,
          s: `${CONTACTS[d.contact].name} · $${d.reward.cash.toLocaleString()} · ${Math.round(dist2(pp, d.giver))} m${key(' — ENTER: GPS')}`, go: 'way',
          act: () => m.setGps(d),
        }));
        if (!rows.length) rows.push({ t: m.active ? 'Job in progress' : 'No new jobs', s: 'replays below', dim: true });
        for (const d of m.available().filter((x) => x.kind === 'trial')) {
          const md = m.progress.medals[d.id] ?? 0, best = m.progress.best[d.id];
          rows.push({
            t: `${key('◆ ')}${d.title}`, go: 'play', c: md ? medalColor(md) : '#7fe8ff',
            s: `${d.tag ?? 'CHALLENGE'} · ${md ? medalName(md) : 'no medal'}${best !== undefined && d.medals ? ` · best ${fmtScore(best, d.medals.unit)}` : ''}${key(' — ENTER: go now')}`,
            act: () => { this.toggle(false); m.play(d); },
          });
        }
        for (const d of m.replayable()) rows.push({ t: `${key('↻ ')}${d.title}`, go: 'play', c: CONTACTS[d.contact].color, dim: true, s: `replay · best ${fmt(m.progress.best[d.id] ?? 0)}${key(' — ENTER: go now')}`, act: () => { this.toggle(false); m.play(d); } });
        return rows;
      }
      case 'msgs': {
        if (!m) return [{ t: 'No signal', dim: true }];
        const known = new Set(m.defs.filter((d) => m.unlocked(d)).map((d) => d.contact));
        const rows: Row[] = Object.values(CONTACTS).filter((c) => known.has(c.key)).map((c) => ({
          t: `${key('☎ ')}${c.name}`, s: IS_PLAY ? c.role.split(' · ')[0] : `${c.role} — ENTER: call`, go: 'call', c: c.color, who: c.key,
          act: () => { const lines = IDLE_TEXTS[c.key]; m.bark(c.key, lines[Math.floor(Math.random() * lines.length)]); },
        }));
        for (const x of m.messages.slice(0, 14)) rows.push({ t: x.who ? CONTACTS[x.who].name : 'UNKNOWN', s: x.text, c: x.who ? CONTACTS[x.who].color : '#888', who: x.who ?? undefined, go: 'read', act: IS_PLAY ? () => { this.reading = x; } : undefined });
        return rows;
      }
      case 'map': {
        const rows: Row[] = [];
        const near = m?.available().filter((d) => d.kind !== 'trial').sort((a, b) => dist2(pp, a.giver) - dist2(pp, b.giver))[0];
        if (near) rows.push({ t: 'Nearest job', s: `${near.title} · ${Math.round(dist2(pp, near.giver))} m`, c: CONTACTS[near.contact].color, go: 'way', act: () => m!.setGps(near) });
        const poi: [string, Vec, string][] = [
          ["Vex's garage", PLACES.vexGarage, CONTACTS.vex.color], ["Brisk's yard", PLACES.briskYard, CONTACTS.brisk.color],
          ["Doc's clinic", PLACES.docClinic, CONTACTS.doc.color], ['Crown Mutual Trust', PLACES.luxBank, CONTACTS.lux.color], ['Pier Nine', PLACES.boat, '#9ae6ff'],
          ["Ace's hangar", ACE.giver, CONTACTS.ace.color],
        ];
        for (const [n, p, c] of poi) rows.push({ t: n, s: `${Math.round(dist2(pp, p))} m`, c, go: 'way', act: () => this.setWp(p, n) });
        const spots = ((g as any).parachute?.spots ?? []) as { x: number; z: number; roofY: number }[];
        spots.forEach((sp, i) => rows.push({ t: `Base jump ${i + 1}`, s: `${Math.round(sp.roofY)} m roof · ${Math.round(dist2(pp, sp))} m`, c: '#ffe066', go: 'way', act: () => this.setWp(sp, `Base jump ${i + 1} — get to the roof and leap`) }));
        rows.push({ t: 'Clear GPS', c: '#888', act: () => { (g as any).waypoint = undefined; this.notify('GPS CLEARED', ''); } });
        if (!IS_PLAY) rows.push({ t: 'Full map', s: 'hold TAB', c: '#888', dim: true });
        rows.push({ t: '— OUT OF TOWN —', c: '#6cf', dim: true });
        const pois = outskirtsPois(g.city).filter((o) => !/helipad|hangar/i.test(o.name)).sort((u, v) => dist2(pp, u) - dist2(pp, v));
        const addPoi = (o: { name: string; x: number; z: number; kind: string }) => rows.push({ t: o.name, s: `${o.kind} · ${(dist2(pp, o) / 1000).toFixed(1)} km`, c: POI_STYLE[o.kind]?.[1] ?? '#9ae6ff', go: 'way', act: () => this.setWp(o, o.name) });
        for (const o of pois) if (o.z <= 1700) addPoi(o);
        rows.push({ t: '— ISLA FORTUNA —', c: '#ffe27a', dim: true });
        const key = ['Hotel Fortuna', 'Puerto Fortuna', 'Club Marea', 'Fort Esperanza', 'Radar Hill', 'Fortuna Airstrip'];
        for (const n of key) { const o = pois.find((q) => q.name === n); if (o) addPoi(o); }
        for (const o of pois) if (o.z > 1700 && !key.includes(o.name)) addPoi(o);
        return rows;
      }
      case 'garage': {
        const kinds = m?.progress.garage ?? ['sedan'];
        return kinds.filter((k) => k in VEHICLE_SPECS).map((k) => ({ t: VEHICLE_SPECS[k].name, s: `${k} · deliver for $${GARAGE_FEE}`, c: '#ff3df0', act: () => this.deliverCar(k) }));
      }
      case 'sos':
        return [
          { t: 'Ambulance', s: 'Lifeline paramedics, sirens on', c: '#ff5050', act: () => this.sos('ambulance') },
          { t: 'Fire crew', s: 'Cinder 9 engine, big and loud', c: '#ff8a2e', act: () => this.sos('firetruck') },
          { t: 'Police (prank)', s: 'what could go wrong?', c: '#4a8aff', act: () => this.sos('police') },
        ];
      case 'camera':
        return [{ t: 'Camera', s: 'Lens module offline. Use Photo Mode (F5) for shots.', c: '#9aa3b5', dim: true }];
      default: return APPS.find((a) => a.key === this.app)?.rows?.() ?? [];
    }
  }

  private render() {
    const g = this.game, m = this.missions;
    const h = Math.floor(g.gfx.timeOfDay), mi = Math.floor((g.gfx.timeOfDay % 1) * 60);
    const clock = `${String(h).padStart(2, '0')}:${String(mi).padStart(2, '0')}`;
    this.statusT.textContent = `${clock}  ▮▮▮▯  ${Math.round(80 + 20 * Math.sin(g.time * 0.01))}%`;
    if (this.app === 'home') {
      this.rows = [];
      this.screen.innerHTML = `<div class="clock">${clock}</div><div class="date">HAVOC BAY</div><div class="grid">${APPS.map((a, i) =>
        `<div class="app${i === this.sel ? ' sel' : ''}" data-i="${i}"><i style="background:${a.bg}">${a.glyph}${a.key === 'msgs' && m?.unread ? `<b>${m.unread}</b>` : ''}</i>${a.name}</div>`).join('')}</div>`;
      return;
    }
    if (this.app === 'stats') {
      this.rows = [];
      const pr = m?.progress, rk = pr?.rank();
      this.screen.innerHTML = `<h3>STATS</h3>${rk ? `<div class="stat"><span>Rank</span><b style="color:#9ae6ff">${rk.name.toUpperCase()}</b></div><div class="rk"><i style="width:${rk.frac * 100}%"></i></div>` : ''}
        <div class="stat"><span>Cash</span><b style="color:#7dff8a">$${Math.floor(g.player.cash).toLocaleString()}</b></div>
        <div class="stat"><span>Respect</span><b>${pr?.respect ?? 0}</b></div>
        <div class="stat"><span>Missions passed</span><b>${pr?.done.size ?? 0} / ${m?.defs.length ?? 0}</b></div>
        <div class="stat"><span>Attempts failed</span><b>${pr?.fails ?? 0}</b></div>
        <div class="stat"><span>Street events won</span><b>${pr?.activities ?? 0}</b></div>
        <div class="stat"><span>Garage</span><b>${pr?.garage.length ?? 1} cars</b></div>
        <div class="stat"><span>Wanted</span><b>${'★'.repeat(g.wanted.level) || '—'}</b></div>`;
      return;
    }
    if (this.reading) {
      const c = this.reading.who ? (CONTACTS as Record<string, { name: string; color: string }>)[this.reading.who] : null;
      this.screen.innerHTML = messageHtml(c?.name ?? 'UNKNOWN', c?.color ?? '#fff', this.reading.text, this.face(this.reading.who ?? undefined)); adoptFaces(this.screen); return;
    }
    this.rows = this.buildRows();
    if (this.sel >= this.rows.length) this.sel = Math.max(0, this.rows.length - 1);
    const n = IS_PLAY ? ROWS : 7, start = Math.max(0, Math.min(this.sel - (n >> 1), this.rows.length - n));
    const title = APPS.find((a) => a.key === this.app)?.name ?? '';
    this.screen.innerHTML = `<h3>${title}</h3><div class="list">${this.rows.slice(start, start + n).map((r, i) => IS_PLAY ? rowHtml(r, i + start, i + start === this.sel, this.face(r.who)) :
      `<div class="it${i + start === this.sel ? ' sel' : ''}${r.dim ? ' dim' : ''}" style="--c:${r.c ?? '#888'}">${this.face(r.who)}<div class="t">${r.t}</div>${r.s ? `<div class="s">${r.s}</div>` : ''}</div>`).join('')}</div>`;
    adoptFaces(this.screen);
  }
  private face(who?: string) { const c = who ? (CONTACTS as Record<string, { name: string; avatar: string; color: string }>)[who] : null; return c ? faceTag(who!, c.avatar, c.color) : ''; }

  private buzzOff() { this.buzz.classList.remove('on'); this.buzzT = 0; }

  // ------------------------------------------------------------------ System
  fixedUpdate(dt: number) { this.actors.fixedUpdate(dt); }

  update(dt: number) {
    const g = this.game, inp = g.input, m = this.missions;
    this.actors.update(dt);
    this.sosCd -= dt;
    // responders: once on scene (or after 45 s) they rejoin traffic
    for (let i = this.responders.length - 1; i >= 0; i--) {
      const r = this.responders[i];
      r.t += dt;
      if (r.car.destroyed || !g.vehicles.includes(r.car) || r.t > 50 || (r.arrived >= 0 && r.t - r.arrived > 8)) { this.actors.releaseCar(r.car); this.responders.splice(i, 1); continue; }
      const d = r.car.position.distanceTo(g.player.position);
      if (d < 16 && r.arrived < 0) { r.arrived = r.t; this.actors.stopDriving(r.car); }
      else if (r.arrived < 0 && Math.floor(r.t * 2) !== Math.floor((r.t - dt) * 2)) {
        const drv = this.actors.drivers.get(r.car);
        if (drv) drv.goal = new THREE.Vector3(g.player.position.x, 0, g.player.position.z);
      }
    }

    // message buzz
    if (m && m.unread > this.lastUnread && !this.open && m.messages[0]) {
      const x = m.messages[0], c = x.who ? CONTACTS[x.who] : null;
      this.buzz.style.borderLeftColor = c?.color ?? '#fff';
      this.buzz.innerHTML = `${this.face(x.who ?? undefined)}<b style="color:${c?.color ?? '#fff'}">● ${c?.name ?? 'UNKNOWN'}</b> &nbsp;<span style="opacity:.6;font-size:12px">${IS_TOUCH ? 'tap PHONE to read' : 'ARROW UP to read'}</span><br>${x.text.length > 90 ? x.text.slice(0, 88) + '…' : x.text}`;
      adoptFaces(this.buzz); this.buzz.classList.remove('on'); void this.buzz.offsetWidth; this.buzz.classList.add('on');
      this.buzzT = 4.5;
    }
    if (m) this.lastUnread = m.unread;
    if (this.buzzT > 0) { this.buzzT -= dt; if (this.buzzT <= 0) this.buzzOff(); }

    if (IS_PLAY && m && g.started) warmFaces(dt, g, () => m.defs.filter((d) => m.unlocked(d)).map((d) => d.contact)); // the list's faces, before it is opened
    if (g.autopilot.active) { if (this.open) this.toggle(false); return; }
    // arrow keys fly planes / steer boat cameras: only Z opens the phone while aboard a craft
    if (inp.pressed('KeyZ') || (!this.open && inp.pressed('ArrowUp') && !(g as any).flying)) { this.toggle(); return; }
    if (!this.open) return;

    const prevApp = this.app, prevSel = this.sel;
    if (this.app === 'home') {
      const n = APPS.length;
      if (inp.pressed('ArrowRight')) this.sel = (this.sel + 1) % n;
      if (inp.pressed('ArrowLeft')) this.sel = (this.sel + n - 1) % n;
      if (inp.pressed('ArrowDown')) this.sel = Math.min(n - 1, this.sel + 3);
      if (inp.pressed('ArrowUp')) this.sel = Math.max(0, this.sel - 3);
      if (inp.pressed('Enter')) this.go(APPS[this.sel].key);
      if (inp.pressed('Backspace')) { this.toggle(false); return; }
    } else {
      if (inp.pressed('ArrowDown')) this.sel = Math.min(Math.max(0, this.rows.length - 1), this.sel + 1);
      if (inp.pressed('ArrowUp')) this.sel = Math.max(0, this.sel - 1);
      if (this.reading) { if (inp.pressed('Enter') || inp.pressed('Backspace') || inp.pressed('ArrowLeft')) { this.reading = null; this.dirty = true; inp.consume('Enter'); inp.consume('Backspace'); inp.consume('ArrowLeft'); } }
      else if (inp.pressed('Enter')) { this.rows[this.sel]?.act?.(); this.dirty = true; }
      if (inp.pressed('Backspace') || inp.pressed('ArrowLeft')) { const k = this.app; this.go('home'); this.sel = Math.max(0, APPS.findIndex((a) => a.key === k)); }
    }
    if (prevApp !== this.app || prevSel !== this.sel) this.dirty = true;
    this.clockT -= dt;
    if (this.clockT <= 0) { this.clockT = 1; this.dirty = true; }
    if (this.dirty && this.open) { this.dirty = false; this.render(); }
  }
}

function fmt(s: number) { return s ? `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}` : '—'; }

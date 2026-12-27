import * as THREE from 'three';
import type { Game, System } from '../core/Game';
import { charge } from '../core/Wallet';
import { WEAPONS } from '../systems/Weapons';
import { interiorSpots } from '../world/Interiors';
import { Assets } from '../render/Assets';
import { HELD } from '../entities/HeldWeapons';
import { hasInteract, offerOrLegacy } from '../systems/InteractCompat';

/** Data-driven upgrade table (cash sink). Effects live in Weapons: extmag -> magOf(), suppressor -> gunfire heat x0.3 + no muzzle flash,
 *  laser -> hip spread x0.6, vest -> respawn with 50 armour. Missions can grant with `game.weapons.unlockUpgrade(key)`. */
export const UPGRADES: { key: string; name: string; desc: string; price: number }[] = [
  { key: 'extmag', name: 'Extended mags', desc: 'all guns hold 50% more', price: 900 },
  { key: 'suppressor', name: 'Suppressor', desc: 'gunfire draws 70% less heat', price: 1100 },
  { key: 'laser', name: 'Laser sight', desc: 'hip-fire spread -40%', price: 700 },
  { key: 'vest', name: 'Kevlar vest', desc: 'start each life with 50 armour', price: 1500 },
];
const TABS = ['WEAPONS', 'AMMO', 'GEAR', 'UPGRADES'];
const MELEE: Record<string, { name: string; price: number; desc: string }> = { bat: { name: 'Louisville bat', price: 250, desc: 'heavy swing, big knockback' }, knife: { name: 'Combat knife', price: 180, desc: 'fast, quiet, short reach' } };
const GUN_PRICE: Record<string, number> = { pistol: 350, smg: 1200, shotgun: 1500, rifle: 2800, rpg: 6500 };
const PACK: Record<string, [number, number]> = { pistol: [30, 60], smg: [60, 120], shotgun: [12, 90], rifle: [60, 180], rpg: [2, 600] };

type Spot = ReturnType<typeof interiorSpots>[number];
interface Row { id: string; section: string; label: string; sub: string; price: number; block: () => string | null; buy: () => void }

const CSS = `
#gunshop-prompt{position:absolute;left:50%;bottom:150px;transform:translateX(-50%);padding:6px 16px;border-radius:8px;background:rgba(12,14,20,.72);border:1px solid rgba(255,255,255,.18);color:#fff;font:700 18px Rajdhani,sans-serif;letter-spacing:2px;display:none;pointer-events:none;text-shadow:0 2px 6px #000}
#gunshop{position:absolute;left:50%;top:50%;transform:translate(-50%,-50%);width:760px;max-height:80vh;overflow:hidden;padding:16px 18px;border-radius:12px;background:rgba(10,12,18,.84);backdrop-filter:blur(10px);border:1px solid rgba(255,255,255,.16);color:#fff;font-family:Rajdhani,sans-serif;display:none;box-shadow:0 20px 60px rgba(0,0,0,.6)}
#gunshop .body{display:flex;gap:16px;margin-top:8px}
#gunshop .list{flex:1;min-width:0;max-height:52vh;overflow-y:auto;scrollbar-width:thin;scrollbar-color:#c9a227 rgba(255,255,255,.06)}
#gunshop .list::-webkit-scrollbar{width:6px}
#gunshop .list::-webkit-scrollbar-track{background:rgba(255,255,255,.06);border-radius:3px}
#gunshop .list::-webkit-scrollbar-thumb{background:#c9a227;border-radius:3px}
#gunshop .list::-webkit-scrollbar-button{display:none;width:0;height:0}
#gunshop .side{width:250px;flex:none}
#gunshop .side img{width:250px;height:125px;object-fit:contain;display:block;border-radius:8px;background:radial-gradient(circle at 50% 40%,rgba(255,255,255,.1),rgba(0,0,0,.25))}
#gunshop .stat{margin:7px 0 0;font:700 12px Rajdhani;letter-spacing:2px;color:rgba(255,255,255,.65)}
#gunshop .bar{position:relative;height:7px;margin-top:2px;background:rgba(255,255,255,.1);border-radius:4px}
#gunshop .bar i{position:absolute;left:0;top:0;bottom:0;border-radius:4px;background:#ffd45a}
#gunshop .bar u{position:absolute;top:-3px;bottom:-3px;width:2px;background:#6fd3ff}
#gunshop .tabs{display:flex;gap:6px;margin-top:6px}
#gunshop .tab{padding:3px 12px;border-radius:6px;border:1px solid rgba(255,255,255,.18);font:700 14px Rajdhani;letter-spacing:2px;cursor:pointer;opacity:.6}
#gunshop .tab.on{opacity:1;border-color:#ffd45a;color:#ffd45a}
#gunshop h2{margin:0 0 2px;font:34px 'Bebas Neue',sans-serif;letter-spacing:4px;color:#ffd45a}
#gunshop .cash{position:absolute;right:20px;top:20px;font:700 22px Rajdhani;color:#8dff9a}
#gunshop .row{display:flex;justify-content:space-between;align-items:center;padding:6px 10px;border-radius:6px;border:1px solid transparent;cursor:pointer;font-size:17px;font-weight:600}
#gunshop .row small{display:block;opacity:.6;font-size:13px;font-weight:500}
#gunshop .row.sel{border-color:#ffd45a;background:rgba(255,212,90,.1)}
#gunshop .row.off{opacity:.38;cursor:default}
#gunshop .row b{font-weight:700;color:#8dff9a}
#gunshop .msg{min-height:20px;margin-top:10px;color:#ff9a6a;font-weight:700;letter-spacing:1px}
#gunshop .foot{margin-top:8px;font-size:12px;opacity:.5;letter-spacing:1px}`;

/** Brass & Barrel counter: E to browse, buy weapons / ammo / gear / upgrades; hold a gun on the clerk for 3 s to rob the till. */
export class GunShop implements System {
  isOpen = false;
  /** game-hours until the shop reopens after a robbery (0 = open) */
  closedHours = 0;
  /** game-hours of 10% discount left (set by clearing gang turf) */
  discountHours = 0;
  private panel: HTMLElement;
  private prompt: HTMLElement;
  private rows: Row[] = [];
  private sel = 0;
  private tab = 'WEAPONS';
  private previews = new Map<string, string>();
  private pr: THREE.WebGLRenderer | null = null;
  private msg = '';
  private openedFrame = -1;
  private holdT = 0;
  private lastRender = '';

  constructor(private game: Game) {
    (game as any).gunShop = this;
    const st = document.createElement('style'); st.textContent = CSS; document.head.appendChild(st);
    this.panel = document.createElement('div'); this.panel.id = 'gunshop';
    this.prompt = document.createElement('div'); this.prompt.id = 'gunshop-prompt';
    const ui = document.getElementById('ui')!;
    ui.append(this.panel, this.prompt);
    window.addEventListener('keydown', (e) => {
      if (!this.isOpen) return;
      if (e.code === 'Escape') this.close();
      else if (e.code === 'ArrowDown') { this.move(1); e.preventDefault(); }
      else if (e.code === 'ArrowUp') { this.move(-1); e.preventDefault(); }
      else if (e.code === 'ArrowRight' || e.code === 'Tab') { this.setTab(TABS[(TABS.indexOf(this.tab) + 1) % 4]); e.preventDefault(); }
      else if (e.code === 'ArrowLeft') { this.setTab(TABS[(TABS.indexOf(this.tab) + 3) % 4]); e.preventDefault(); }
      else if (e.code === 'Enter' || e.code === 'NumpadEnter') { this.buyRow(this.sel); e.preventDefault(); }
    });
    this.panel.addEventListener('click', (e) => {
      const t = (e.target as HTMLElement).closest('.tab') as HTMLElement | null;
      if (t) { this.setTab(t.dataset.t!); return; }
      const r = (e.target as HTMLElement).closest('.row') as HTMLElement | null;
      if (r) { this.sel = +r.dataset.i!; this.buyRow(this.sel); }
    });
    this.panel.addEventListener('mousemove', (e) => {
      const r = (e.target as HTMLElement).closest('.row') as HTMLElement | null;
      if (r && +r.dataset.i! !== this.sel) { this.sel = +r.dataset.i!; this.render(true); }
    });
  }

  private get spot() { return interiorSpots().find((s) => s.name === 'Brass & Barrel' && s.buy) ?? interiorSpots().find((s) => s.buy); }
  private get weapons(): any { return (this.game as any).weapons; }

  private nearBuy(r = 2.4, facing = true): boolean {
    const s = this.spot;
    if (!s?.buy) return false;
    const p = this.game.player.position;
    if (this.game.player.vehicle || Math.hypot(p.x - s.buy[0], p.z - s.buy[2]) >= r || Math.abs(p.y - s.buy[1]) > 2.5) return false;
    if (!facing) return true;
    // the counter lies ahead of the buy spot (yaw = facing direction): look towards it
    const cd = this.game.gfx.camera.getWorldDirection(new THREE.Vector3());
    const tx = s.buy[0] + Math.sin(s.buy[3]) * 1.2 - p.x, tz = s.buy[2] + Math.cos(s.buy[3]) * 1.2 - p.z, tl = Math.hypot(tx, tz) || 1;
    return (cd.x * tx + cd.z * tz) / (tl * (Math.hypot(cd.x, cd.z) || 1)) > 0.25;
  }

  get closed() { return this.closedHours > 0; }

  debug() { return { open: this.isOpen, closed: this.closed, closedHours: +this.closedHours.toFixed(2), closedUntil: this.closed ? +((this.game.gfx.timeOfDay + this.closedHours) % 24).toFixed(2) : null, stock: this.buildRows().map((r) => ({ id: r.id, price: r.price, blocked: r.block() })), spot: this.spot?.buy ?? null }; }

  // ------------------------------------------------------------------------------------------- catalogue
  private buildRows(): Row[] {
    const g = this.game, w = this.weapons, p = g.player, rows: Row[] = [];
    if (!w) return rows;
    const hot = () => (g.wanted.level >= 2 ? "Not while you're hot" : null);
    const money = (price: number) => (p.cash < price ? 'Not enough cash' : null);
    for (let i = 1; i < WEAPONS.length; i++) {
      const sp = WEAPONS[i], price = GUN_PRICE[sp.key];
      rows.push({ id: 'gun:' + sp.key, section: 'WEAPONS', label: sp.name, sub: `${sp.pellets > 1 ? sp.pellets + ' pellets' : sp.damage ? sp.damage + ' dmg' : 'explosive'} · mag ${sp.mag}${w.owned[i] ? ' · OWNED' : ''}`, price,
        block: () => hot() ?? (w.owned[i] ? 'Already owned' : money(price)), buy: () => { w.grant(sp.key, PACK[sp.key][0] * 2); } });
    }
    const ml = (g as any).melee;
    for (const k of Object.keys(MELEE)) {
      const m = MELEE[k];
      rows.push({ id: 'melee:' + k, section: 'WEAPONS', label: m.name, sub: (ml?.owned?.has(k) ? 'OWNED · ' : '') + m.desc + ' · B cycles', price: m.price,
        block: () => hot() ?? (ml?.owned?.has(k) ? 'Already owned' : money(m.price)), buy: () => { ml?.give?.(k); } });
    }
    for (let i = 1; i < WEAPONS.length; i++) {
      const sp = WEAPONS[i], [n, price] = PACK[sp.key];
      rows.push({ id: 'ammo:' + sp.key, section: 'AMMO', label: `${sp.name} ammo`, sub: `+${n} rounds · have ${w.reserve[i]}`, price,
        block: () => hot() ?? (!w.owned[i] ? 'You need the gun' : money(price)), buy: () => { w.give(sp.key, n); } });
    }
    rows.push({ id: 'gren', section: 'GEAR', label: 'Frag grenades x3', sub: `have ${w.grenades.count}`, price: 150, block: () => hot() ?? (w.grenades.count >= 12 ? 'Carrying max' : money(150)), buy: () => { w.grenades.count = Math.min(12, w.grenades.count + 3); } });
    rows.push({ id: 'armor', section: 'GEAR', label: 'Armour plate +50', sub: `armour ${Math.round(p.armor)}`, price: 250, block: () => hot() ?? (p.armor >= 100 ? 'Armour full' : money(250)), buy: () => { p.armor = Math.min(100, p.armor + 50); } });
    for (const u of UPGRADES) {
      rows.push({ id: 'up:' + u.key, section: 'UPGRADES', label: u.name, sub: w.upgrades.has(u.key) ? 'INSTALLED' : u.desc, price: u.price,
        block: () => hot() ?? (w.upgrades.has(u.key) ? 'Installed' : money(u.price)), buy: () => { w.unlockUpgrade(u.key); if (u.key === 'vest') p.armor = Math.max(p.armor, 50); } });
    }
    if (this.discountHours > 0) {
      for (const r of rows) {
        r.price = Math.round(r.price * 0.9);
        r.sub = r.sub + ' · -10%';
      }
    }
    return rows;
  }

  /** buy by row id from the console / missions, ignoring proximity */
  buy(id: string): string { const i = this.buildRows().findIndex((r) => r.id === id); if (i < 0) return 'no such item'; this.rows = this.buildRows(); return this.buyRow(i) ?? 'ok'; }

  private buyRow(i: number): string | null {
    this.rows = this.buildRows();
    const r = this.rows[i];
    if (!r) return null;
    const why = r.block();
    if (why) { this.msg = why; this.render(true); return why; }
    if (!charge(this.game, r.price, 'gun shop')) return null; // the row's price is the only place that takes money
    r.buy();
    this.msg = `Bought ${r.label}`;
    const a = (this.game as any).audio;
    try { a?.play?.('coin', { volume: 0.6 }); } catch { /* optional */ }
    this.render(true);
    return null;
  }

  // ------------------------------------------------------------------------------------------- UI
  open() { if (this.closed) return; this.isOpen = true; this.sel = 0; this.msg = ''; this.openedFrame = this.game.frame; document.exitPointerLock?.(); this.panel.style.display = 'block'; this.render(true); }
  close() { if (!this.isOpen) return; this.isOpen = false; this.panel.style.display = 'none'; (document.getElementById('game') ?? document.querySelector('canvas'))?.requestPointerLock?.(); }
  private move(d: number) { const v = this.vis(); if (!v.length) return; const k = v.indexOf(this.sel); this.sel = v[(k + d + v.length) % v.length]; this.render(true); }

  private setTab(t: string) { this.tab = t; this.sel = this.vis()[0] ?? 0; this.render(true); }
  private vis(): number[] { const o: number[] = []; this.rows.forEach((r, i) => { if (r.section === this.tab) o.push(i); }); return o; }

  /** one-off 3D thumbnail of a blaster-kit GLB (cached as a data URL) */
  private preview(key: string): string {
    const c = this.previews.get(key);
    if (c !== undefined) return c;
    this.previews.set(key, '');
    const def = HELD[key];
    if (!def) return '';
    Assets.clone('assets/weapons/kenney-blaster-kit/' + def.file).then(({ scene }) => {
      this.pr ??= new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true });
      const r = this.pr; r.setSize(500, 250); r.setClearColor(0x000000, 0);
      const sc = new THREE.Scene(); sc.add(new THREE.HemisphereLight(0xffffff, 0x445566, 2.2)); const dl = new THREE.DirectionalLight(0xfff0d0, 3); dl.position.set(2, 3, 4); sc.add(dl);
      const box = new THREE.Box3().setFromObject(scene), ctr = box.getCenter(new THREE.Vector3()), size = box.getSize(new THREE.Vector3());
      scene.position.sub(ctr); scene.rotation.y = -Math.PI / 2; const g = new THREE.Group(); g.add(scene); sc.add(g);
      const L = Math.max(size.z, size.y * 1.5, 0.3);
      const cam = new THREE.PerspectiveCamera(30, 2, 0.01, 50); cam.position.set(0, 0.05 * L, L * 2.3); cam.lookAt(0, 0, 0);
      r.render(sc, cam);
      this.previews.set(key, r.domElement.toDataURL('image/png'));
      this.render(true);
    }).catch(() => {});
    return '';
  }

  private bars(id: string): string {
    const w = this.weapons;
    const key = id.startsWith('gun:') || id.startsWith('ammo:') ? id.split(':')[1] : '';
    const i = WEAPONS.findIndex((x) => x.key === key);
    if (i < 1) return '';
    const sp = WEAPONS[i], cur = WEAPONS[w?.current ?? 1];
    const stats = (x: typeof sp) => [x.projectile ? 150 : x.damage * x.pellets, x.rate, Math.min(x.range, 220), x.mag === Infinity ? 0 : x.mag];
    const mx = [120, 14, 220, 40], names = ['DAMAGE', 'RATE OF FIRE', 'RANGE', 'MAGAZINE'];
    const a = stats(sp), b = stats(cur);
    return `<img src="${this.preview(key) || 'data:image/gif;base64,R0lGODlhAQABAAAAACH5BAEKAAEALAAAAAABAAEAAAICTAEAOw=='}">` + names.map((n, k) => `<div class="stat">${n}</div><div class="bar"><i style="width:${Math.min(100, (a[k] / mx[k]) * 100)}%"></i>${cur.key !== 'fists' ? `<u style="left:${Math.min(99, (b[k] / mx[k]) * 100)}%"></u>` : ''}</div>`).join('') + `<div class="stat" style="opacity:.5">gold = this · blue tick = ${cur.name}</div>`;
  }

  private render(force = false) {
    this.rows = this.buildRows();
    const p = this.game.player, vis = this.vis();
    if (!vis.includes(this.sel)) this.sel = vis[0] ?? 0;
    let html = `<h2>BRASS &amp; BARREL</h2><div class="cash">$${p.cash.toLocaleString('en-US')}</div><div class="tabs">${TABS.map((t) => `<div class="tab${t === this.tab ? ' on' : ''}" data-t="${t}">${t}</div>`).join('')}</div><div class="body"><div class="list">`;
    for (const i of vis) {
      const r = this.rows[i], off = !!r.block();
      html += `<div class="row${i === this.sel ? ' sel' : ''}${off ? ' off' : ''}" data-i="${i}"><span>${r.label}<small>${r.sub}</small></span><b>$${r.price.toLocaleString('en-US')}</b></div>`;
    }
    const cur = this.rows[this.sel];
    html += `</div><div class="side">${cur ? this.bars(cur.id) : ''}</div></div>`;
    html += `<div class="msg">${this.game.wanted.level >= 2 ? "Not while you're hot." : this.msg}</div><div class="foot">↑ ↓ select · ← → tabs · ENTER / click buy · E or ESC close</div>`;
    if (force || html !== this.lastRender) {
      this.lastRender = html;
      const sc = (this.panel.querySelector('.list') as HTMLElement | null)?.scrollTop ?? 0;
      this.panel.innerHTML = html;
      const l = this.panel.querySelector('.list') as HTMLElement | null;
      if (l) { l.scrollTop = sc; l.querySelector('.sel')?.scrollIntoView({ block: 'nearest' }); }
    }
  }

  // ------------------------------------------------------------------------------------------- per frame
  update(dt: number) {
    const g = this.game, inp = g.input, p = g.player, s = this.spot;
    if (this.discountHours > 0) this.discountHours = Math.max(0, this.discountHours - dt * g.gfx.timeScale);
    if (this.closedHours > 0) this.closedHours = Math.max(0, this.closedHours - dt * g.gfx.timeScale);
    if (!s?.buy) { this.prompt.style.display = 'none'; if (this.isOpen) this.close(); return; }
    const near = this.nearBuy();
    if (this.isOpen) {
      if (!this.nearBuy(3.6, false) || g.dead || this.closed) this.close();
      else if (inp.pressed('KeyE') && g.frame !== this.openedFrame) this.close();
      else if (g.frame % 15 === 0) this.render();
    } else if (near && !g.dead && g.started) {
      if (this.closed) { this.prompt.textContent = 'CLOSED'; this.prompt.style.display = 'block'; }
      else {
        this.prompt.style.display = hasInteract(g) ? 'none' : 'block';
        if (this.prompt.style.display === 'block') this.prompt.textContent = 'E — Browse Brass & Barrel';
        if (s.buy && offerOrLegacy(g, { id: 'gunshop', x: s.buy[0], y: s.buy[1], z: s.buy[2], r: 2.4, priority: 8, label: 'Browse Brass & Barrel', act: () => this.open() })) this.open();
      }
    } else this.prompt.style.display = 'none';
    if (this.isOpen) this.prompt.style.display = 'none';
    this.robbery(dt, s);
  }

  /** aim a gun at the clerk for 3 s inside the shop: till money, 2 stars, shop shuts for 10 game-hours */
  private robbery(dt: number, s: Spot) {
    const g = this.game, w = this.weapons, p = g.player;
    const b = s.bounds, pp = p.position;
    const inside = pp.x > b[0] && pp.x < b[3] && pp.z > b[2] && pp.z < b[5] && pp.y > b[1] - 1 && pp.y < b[4];
    let aimed = false;
    if (inside && !this.closed && !g.dead && w?.aiming && w.current > 0 && !this.isOpen) {
      const cam = g.gfx.camera, dir = cam.getWorldDirection(new THREE.Vector3());
      const c = new THREE.Vector3(s.clerk[0], s.clerk[1] + 1.4, s.clerk[2]);
      const to = c.clone().sub(cam.position), along = to.dot(dir);
      if (along > 0.5 && along < 16 && to.addScaledVector(dir, -along).length() < 0.7) aimed = true;
    }
    if (aimed) {
      if (this.holdT === 0) g.bus.emit('bark', { text: "Easy, easy! Don't shoot!", position: new THREE.Vector3(s.clerk[0], s.clerk[1] + 2.1, s.clerk[2]) });
      this.holdT += dt;
      this.prompt.textContent = `HOLD UP… ${Math.max(0, 3 - this.holdT).toFixed(1)}s`;
      this.prompt.style.display = 'block';
      if (this.holdT >= 3) this.rob(s);
    } else this.holdT = Math.max(0, this.holdT - dt * 2);
  }

  /** run the robbery payout immediately (also used for QA: `game.gunShop.rob()`) */
  rob(s = this.spot) {
    if (!s || this.closed) return;
    const g = this.game, take = 200 + Math.floor(Math.random() * 401);
    this.holdT = 0;
    g.bus.emit('cash', { amount: take, reason: 'robbery' });
    g.bus.emit('bark', { text: 'Take it! Just take it!', position: new THREE.Vector3(s.clerk[0], s.clerk[1] + 2.1, s.clerk[2]) });
    g.wanted.addHeat(200);
    g.bus.emit('toast', { big: 'ROBBED', small: `$${take} from the till` });
    this.closedHours = 10;
    this.close();
  }
}

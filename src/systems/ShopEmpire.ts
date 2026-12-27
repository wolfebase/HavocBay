/**
 * S389 — The Shop Empire: buy 6 shuttered street shops, run them rich.
 * Each shop has a price, daily upkeep, stock and a price slider. At 06:00
 * daily revenue settles from level, stock, price, staff, district footfall
 * and rain (rain hurts non-food shops, lifts food shops). Manage through a
 * DOM menu: hire staff (25 dollars/day), set stock and price, upgrade
 * stall -> kiosk -> boutique. Ranks: Corner Shop / Street Trader /
 * District Baron / City Mogul. Persisted in localStorage havocbay-empire.
 * Perf: one merged kit mesh + one InstancedMesh of sign panels; the only
 * per-frame work is 6 distance checks. debug() for the on-air test.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { charge as chargeCash } from '../core/Wallet';

const KEY = 'havocbay-empire';
const TRIGGER_R = 5.5;
const LEVEL_NAMES = ['Stall', 'Kiosk', 'Boutique'];
const UPGRADE_COST = [300, 900]; // to kiosk, to boutique
const LEVEL_MULT = [1, 1.6, 2.4];

interface ShopDef {
  id: string; name: string; kind: 'food' | 'clothes' | 'retail';
  x: number; z: number; price: number; upkeep: number; base: number;
}
interface ShopState { owned: boolean; level: number; stock: number; price: number; staff: boolean; unpaid: number; }

function flat(g: THREE.BufferGeometry): THREE.BufferGeometry {
  const n = g.index ? g.toNonIndexed() : g;
  n.deleteAttribute('uv');
  return n;
}
function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex), n = g.getAttribute('position').count, a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
function part(parts: THREE.BufferGeometry[], g: THREE.BufferGeometry, hex: number, x: number, y: number, z: number, ry = 0) {
  if (ry) g.rotateY(ry);
  g.translate(x, y, z);
  parts.push(tint(flat(g), hex));
}

export class ShopEmpire implements System {
  private shops: ShopDef[] = [];
  private state = new Map<string, ShopState>();
  private totalProfit = 0;
  private settledDays = 0;
  private prevTod = 16;
  private near: ShopDef | null = null;
  private panelOpen = false;
  private visible = false;
  private signs!: THREE.InstancedMesh;
  private signMat = new THREE.MeshBasicMaterial({ color: 0xffffff });
  private hint: HTMLDivElement;
  private panel: HTMLDivElement;
  private pTitle: HTMLDivElement;
  private pBody: HTMLDivElement;
  private pActions: HTMLDivElement;
  private dummy = new THREE.Object3D();
  private tmpCol = new THREE.Color();

  constructor(private game: Game) {
    (game as any).shopEmpire = this;
    this.prevTod = game.gfx.timeOfDay;
    // Frontage points sit on the sidewalk strip of each given block centre
    // (28 m toward the nearest road), so no existing room is rebuilt.
    const defs: ShopDef[] = [
      { id: 'tidefood', name: 'Tidewater Treats', kind: 'food', x: 41, z: 13, price: 500, upkeep: 15, base: 85 },
      { id: 'midclothes', name: 'Midline Threads', kind: 'clothes', x: -123, z: -151, price: 900, upkeep: 20, base: 120 },
      { id: 'shoregoods', name: 'Shorefront Goods', kind: 'retail', x: 135, z: 259, price: 1400, upkeep: 25, base: 170 },
      { id: 'docksfood', name: 'Rusty Kettle Eats', kind: 'food', x: -205, z: -69, price: 2000, upkeep: 30, base: 230 },
      { id: 'palmboutique', name: 'Palm Flats Picks', kind: 'retail', x: 287, z: 177, price: 3200, upkeep: 35, base: 320 },
      { id: 'dockclothes', name: 'Docks Denim Co', kind: 'clothes', x: -369, z: 259, price: 5000, upkeep: 40, base: 430 },
    ];
    for (const d of defs) {
      this.shops.push(d);
      this.state.set(d.id, { owned: false, level: 0, stock: 50, price: 1.0, staff: false, unpaid: 0 });
    }
    this.load();
    this.buildKit();
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffe9b8;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center;white-space:nowrap';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    this.panel = document.createElement('div');
    this.panel.style.cssText = 'position:fixed;left:50%;top:12%;transform:translateX(-50%);width:460px;background:rgba(36,24,10,.96);border:1px solid #ffd23e;border-radius:12px;padding:14px 18px;color:#ffe9b8;font-family:Rajdhani,sans-serif;z-index:40;display:none;box-shadow:0 0 30px rgba(255,210,62,.35)';
    this.pTitle = document.createElement('div');
    this.pTitle.style.cssText = 'font-size:24px;font-weight:800;letter-spacing:2px;color:#ffd76a;text-align:center';
    this.pBody = document.createElement('div');
    this.pBody.style.cssText = 'font-size:16px;text-align:center;margin-top:6px;line-height:1.45;min-height:44px';
    this.pActions = document.createElement('div');
    this.pActions.style.cssText = 'display:flex;flex-wrap:wrap;gap:6px;justify-content:center;margin-top:10px';
    this.panel.append(this.pTitle, this.pBody, this.pActions);
    (document.getElementById('ui') ?? document.body).appendChild(this.panel);
    this.refreshSigns();
  }

  debug() {
    return {
      active: this.visible || this.panelOpen || this.near !== null,
      visible: this.visible, owned: this.ownedCount(), profit: Math.round(this.totalProfit),
      rank: this.rank(), days: this.settledDays, tod: +this.game.gfx.timeOfDay.toFixed(2),
    };
  }

  private ownedCount(): number { let n = 0; for (const s of this.state.values()) if (s.owned) n++; return n; }
  private rank(): string {
    const n = this.ownedCount();
    return n >= 6 ? 'City Mogul' : n >= 5 ? 'District Baron' : n >= 3 ? 'Street Trader' : n >= 1 ? 'Corner Shop' : 'No shops yet';
  }
  private st(d: ShopDef): ShopState { return this.state.get(d.id)!; }

  private load() {
    try {
      const d = JSON.parse(localStorage.getItem(KEY) ?? 'null') as { shops?: Record<string, Partial<ShopState>>; profit?: unknown; days?: unknown } | null;
      if (!d || typeof d !== 'object') return;
      for (const s of this.shops) {
        const v = d.shops?.[s.id]; if (!v) continue;
        const st = this.st(s);
        if (typeof v.owned === 'boolean') st.owned = v.owned;
        if (typeof v.level === 'number') st.level = Math.max(0, Math.min(2, Math.floor(v.level)));
        if (typeof v.stock === 'number') st.stock = Math.max(0, Math.min(100, v.stock));
        if (typeof v.price === 'number') st.price = Math.max(0.8, Math.min(1.6, v.price));
        if (typeof v.staff === 'boolean') st.staff = v.staff;
      }
      if (typeof d.profit === 'number') this.totalProfit = d.profit;
      if (typeof d.days === 'number') this.settledDays = Math.floor(d.days);
    } catch { /* start fresh */ }
  }
  private persist() {
    try {
      const shops: Record<string, ShopState> = {};
      for (const s of this.shops) shops[s.id] = this.st(s);
      localStorage.setItem(KEY, JSON.stringify({ shops, profit: Math.round(this.totalProfit), days: this.settledDays }));
    } catch { /* keep playing */ }
  }

  private buildKit() {
    const parts: THREE.BufferGeometry[] = [];
    const kindCol = { food: 0xff8c3a, clothes: 0x3ec8ff, retail: 0xb45cff };
    for (const d of this.shops) {
      const y = this.game.city.heightAt(d.x, d.z);
      const col = kindCol[d.kind];
      // shuttered shopfront, facing -z toward the road
      part(parts, new THREE.BoxGeometry(4.2, 2.7, 0.22), 0x8a8f96, d.x, y + 1.35, d.z);
      part(parts, new THREE.BoxGeometry(3.6, 1.9, 0.08), 0xd7dde3, d.x, y + 1.05, d.z - 0.16);
      part(parts, new THREE.BoxGeometry(4.8, 0.28, 1.1), col, d.x, y + 2.95, d.z - 0.4);
      part(parts, new THREE.BoxGeometry(4.8, 0.28, 1.1), 0xf2ead8, d.x, y + 2.62, d.z - 0.4);
      part(parts, new THREE.BoxGeometry(0.14, 2.9, 0.14), 0x4a4238, d.x - 2.3, y + 1.45, d.z - 0.45);
      part(parts, new THREE.BoxGeometry(0.14, 2.9, 0.14), 0x4a4238, d.x + 2.3, y + 1.45, d.z - 0.45);
      part(parts, new THREE.BoxGeometry(4.6, 0.08, 0.7), 0xffd23e, d.x, y + 0.04, d.z - 0.55);
      // crates by the shutter
      part(parts, new THREE.BoxGeometry(0.7, 0.7, 0.7), 0x9a6a3c, d.x - 3.1, y + 0.35, d.z - 0.3);
      part(parts, new THREE.BoxGeometry(0.6, 0.6, 0.6), 0xb07830, d.x + 3.1, y + 0.3, d.z - 0.3);
    }
    const merged = mergeGeometries(parts, false);
    if (!merged) return;
    const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.85 });
    const mesh = new THREE.Mesh(merged, mat);
    mesh.name = 'shop-empire-kit';
    mesh.castShadow = false;
    this.game.gfx.scene.add(mesh);
    this.signs = new THREE.InstancedMesh(new THREE.BoxGeometry(2.6, 0.7, 0.12), this.signMat, this.shops.length);
    this.signs.castShadow = false;
    for (let i = 0; i < this.shops.length; i++) {
      this.dummy.position.set(this.shops[i].x, this.game.city.heightAt(this.shops[i].x, this.shops[i].z) + 3.35, this.shops[i].z - 0.3);
      this.dummy.rotation.set(0, 0, 0);
      this.dummy.scale.set(1, 1, 1);
      this.dummy.updateMatrix();
      this.signs.setMatrixAt(i, this.dummy.matrix);
    }
    this.game.gfx.scene.add(this.signs);
  }

  private refreshSigns() {
    if (!this.signs) return;
    for (let i = 0; i < this.shops.length; i++) {
      const st = this.st(this.shops[i]);
      this.tmpCol.setHex(!st.owned ? 0xffd23e : st.level === 2 ? 0xb45cff : st.level === 1 ? 0xff8c3a : 0x2ee6a0);
      this.signs.setColorAt(i, this.tmpCol);
    }
    if (this.signs.instanceColor) this.signs.instanceColor.needsUpdate = true;
  }

  private dailyRevenue(d: ShopDef): number {
    const st = this.st(d);
    const rain = this.game.gfx.wx.rain > 0.3;
    const wx = rain ? (d.kind === 'food' ? 1.15 : 0.7) : 1;
    const priceF = 0.55 + st.price * 0.6; // 1.03 at 1.0, 1.51 at 1.6, 1.03 at 0.8
    const stockF = st.stock / 100;
    const staffF = st.staff ? 1.25 : 1;
    return d.base * LEVEL_MULT[st.level] * stockF * priceF * staffF * wx;
  }

  private settleDay() {
    this.settledDays++;
    let netTotal = 0;
    for (const d of this.shops) {
      const st = this.st(d); if (!st.owned) continue;
      const gross = this.dailyRevenue(d);
      const upkeep = d.upkeep + (st.staff ? 25 : 0);
      const net = gross - upkeep;
      netTotal += net;
      if (gross < upkeep) {
        st.unpaid++;
        if (st.unpaid >= 2) {
          st.owned = false; st.level = 0; st.staff = false; st.unpaid = 0;
          this.game.bus.emit('toast', { big: 'SHOP REPOSSESSED', small: `${d.name} — upkeep went unpaid 2 days` });
        }
      } else st.unpaid = 0;
    }
    this.totalProfit += netTotal;
    this.persist();
    this.refreshSigns();
    if (this.ownedCount() > 0) {
      this.game.bus.emit('cash', { amount: Math.round(netTotal), reason: 'shop empire daily settlement' });
      this.game.bus.emit('toast', { big: 'SHOP EMPIRE — DAILY', small: `${netTotal >= 0 ? '+' : ''}${Math.round(netTotal)} dollars · ${this.ownedCount()} shops · ${this.rank()}` });
    }
  }

  private charge(amount: number, reason: string): boolean {
    if (!chargeCash(this.game, amount, `shop empire: ${reason}`)) { this.game.bus.emit('toast', { big: 'NOT ENOUGH CASH', small: `${reason} costs ${amount} dollars` }); return false; }
    return true;
  }

  private buy(d: ShopDef) {
    if (!this.charge(d.price, d.name)) return;
    const st = this.st(d); st.owned = true; st.stock = 60; st.unpaid = 0;
    this.persist(); this.refreshSigns(); this.renderPanel(d);
    this.game.bus.emit('toast', { big: 'SHOP BOUGHT', small: `${d.name} · ${d.kind} · upkeep ${d.upkeep}/day` });
    this.game.bus.emit('mission', { kind: 'pass', id: 'shop-empire', text: d.name });
  }
  private upgrade(d: ShopDef) {
    const st = this.st(d); if (!st.owned || st.level >= 2) return;
    if (!this.charge(UPGRADE_COST[st.level], `${LEVEL_NAMES[st.level + 1]} upgrade`)) return;
    st.level++; this.persist(); this.refreshSigns(); this.renderPanel(d);
    this.game.bus.emit('toast', { big: 'SHOP UPGRADED', small: `${d.name} is now a ${LEVEL_NAMES[st.level]}` });
  }
  private hire(d: ShopDef) {
    const st = this.st(d); if (!st.owned || st.staff) return;
    if (!this.charge(25, 'staff hire')) return;
    st.staff = true; this.persist(); this.renderPanel(d);
    this.game.bus.emit('toast', { big: 'STAFF HIRED', small: `${d.name} · +25% revenue · 25 dollars/day` });
  }

  private btn(label: string, fn: () => void) {
    const b = document.createElement('button');
    b.textContent = label;
    b.style.cssText = 'background:#ffd23e;border:none;border-radius:7px;padding:7px 12px;font-family:Rajdhani,sans-serif;font-size:15px;font-weight:800;letter-spacing:1px;color:#241a04;cursor:pointer';
    b.addEventListener('click', fn);
    this.pActions.appendChild(b);
  }
  private openPanel(d: ShopDef) { this.panelOpen = true; this.panel.style.display = 'block'; this.renderPanel(d); }
  private closePanel() { this.panelOpen = false; this.panel.style.display = 'none'; this.pActions.innerHTML = ''; }

  private renderPanel(d: ShopDef) {
    if (!this.panelOpen) return;
    const st = this.st(d);
    this.pTitle.textContent = `${d.name.toUpperCase()} — ${d.kind.toUpperCase()}`;
    if (!st.owned) {
      this.pBody.textContent = `Shuttered. Buy for ${d.price} dollars. Upkeep ${d.upkeep}/day. Base sales ${d.base}/day at full stock. Keys: 1 buy, Esc close.`;
      this.pActions.innerHTML = '';
      this.btn(`BUY — ${d.price}`, () => this.buy(d));
      this.btn('CLOSE', () => this.closePanel());
      return;
    }
    const gross = Math.round(this.dailyRevenue(d));
    const upkeep = d.upkeep + (st.staff ? 25 : 0);
    this.pBody.innerHTML = `Level: ${LEVEL_NAMES[st.level]} · Stock: ${st.stock}% · Price: ${st.price.toFixed(1)}x · Staff: ${st.staff ? 'yes' : 'no'}<br>Est. sales ${gross}/day · upkeep ${upkeep}/day · net ${gross - upkeep}/day · empire profit ${Math.round(this.totalProfit)}<br>Keys: 2 upgrade, 3 staff, 4 stock +, 5 stock -, 6 price +, 7 price -, Esc close.`;
    this.pActions.innerHTML = '';
    if (st.level < 2) this.btn(`UPGRADE ${UPGRADE_COST[st.level]}`, () => this.upgrade(d));
    if (!st.staff) this.btn('HIRE STAFF 25', () => this.hire(d));
    this.btn('STOCK +20', () => { st.stock = Math.min(100, st.stock + 20); this.persist(); this.renderPanel(d); });
    this.btn('STOCK -20', () => { st.stock = Math.max(0, st.stock - 20); this.persist(); this.renderPanel(d); });
    this.btn('PRICE +0.1', () => { st.price = Math.min(1.6, +(st.price + 0.1).toFixed(1)); this.persist(); this.renderPanel(d); });
    this.btn('PRICE -0.1', () => { st.price = Math.max(0.8, +(st.price - 0.1).toFixed(1)); this.persist(); this.renderPanel(d); });
    this.btn('CLOSE', () => this.closePanel());
  }

  update() {
    const g = this.game;
    // 06:00 settlement: detect the clock wrapping through dawn.
    const tod = g.gfx.timeOfDay;
    if (this.prevTod > tod && tod < 6.5 && this.prevTod >= 6.5) this.settleDay();
    this.prevTod = tod;
    const pp = g.player.position;
    this.near = null;
    this.visible = false;
    for (const d of this.shops) {
      const dx = pp.x - d.x, dz = pp.z - d.z, dist2 = dx * dx + dz * dz;
      if (dist2 < 600 * 600) this.visible = true;
      if (dist2 < 150 * 150) g.frameBlips.push({ x: d.x, z: d.z, color: this.st(d).owned ? '#2ee6a0' : '#ffd23e' });
      if (!this.near && dist2 < TRIGGER_R * TRIGGER_R) this.near = d;
    }
    if (!g.started || g.dead || g.player.vehicle) {
      this.hint.style.opacity = '0';
      if (this.panelOpen) this.closePanel();
      return;
    }
    if (this.panelOpen && this.near) {
      const st = this.st(this.near);
      if (g.input.pressed('Escape') || g.input.pressed('KeyQ')) this.closePanel();
      else if (!st.owned && g.input.pressed('Digit1')) this.buy(this.near);
      else if (st.owned) {
        if (g.input.pressed('Digit2')) this.upgrade(this.near);
        else if (g.input.pressed('Digit3')) this.hire(this.near);
        else if (g.input.pressed('Digit4')) { st.stock = Math.min(100, st.stock + 20); this.persist(); this.renderPanel(this.near); }
        else if (g.input.pressed('Digit5')) { st.stock = Math.max(0, st.stock - 20); this.persist(); this.renderPanel(this.near); }
        else if (g.input.pressed('Digit6')) { st.price = Math.min(1.6, +(st.price + 0.1).toFixed(1)); this.persist(); this.renderPanel(this.near); }
        else if (g.input.pressed('Digit7')) { st.price = Math.max(0.8, +(st.price - 0.1).toFixed(1)); this.persist(); this.renderPanel(this.near); }
      }
      this.hint.style.opacity = '0';
      return;
    }
    if (this.panelOpen && !this.near) this.closePanel();
    if (!this.near) { this.hint.style.opacity = '0'; return; }
    const st = this.st(this.near);
    this.hint.textContent = st.owned
      ? `E — MANAGE ${this.near.name.toUpperCase()} · ${LEVEL_NAMES[st.level].toUpperCase()} · STOCK ${st.stock}% · ${this.rank().toUpperCase()}`
      : `E — BUY ${this.near.name.toUpperCase()} · ${this.near.price} DOLLARS`;
    this.hint.style.opacity = '1';
    if (g.input.pressed('KeyE')) this.openPanel(this.near);
  }
}

/**
 * S387 - The Bayline Stock Exchange: a 24 x 13 m walk-in trading floor at block centre (56, -144),
 * north door at (56, -150.5) facing -z. Built on the Room / INTERIORS pattern (id 'stockexchange'),
 * so InteriorLife opens the door and portal-culls the room. Inside: a 12 m canvas ticker wall,
 * 8 trading desks in one InstancedMesh, a bell podium, a broker's booth and a chart board.
 * The machine sets the pace: the bell rings every 30 s and prices move only on a ring - rain
 * lifts Tidewater Fish, a wanted spike drops Havoc Motors, a festival lifts Neon Cola. Trades
 * (10-500 shares, at the last rung price) are only accepted in the 8 s window after a ring;
 * between rings they are rejected. Holdings and lifetime profit persist in localStorage.
 * Press E at the bell for a 3-hit timing-bar tip run.
 * One head broker, 2 clerks and 10 traders in one InstancedMesh. debug() for the on-air test.
 */
import * as THREE from 'three';
import type { Game, System } from '../core/Game';
import { Room, doorMaterial, pane, glowPanel } from './Interiors';
import { DressKit, sharedDressMaterial } from './DressKit';
import { roomShell } from './RoomShell';
import { canvasTex } from './Materials';
import { mats } from '../render/Mats';

const CX = 56, CZ = -144;
const W = 24, D = 13, FY = 0.18, H = 4.4;
const HW = W / 2, HD = D / 2;
const WOOD = 0x6b4a2a, WOOD_D = 0x46301a, MARBLE = 0xd8d4cc, CREAM = 0xece6d8, GOLD = 0xd8a838, BRASS = 0x9a7434, NAVY = 0x24406e, RED = 0x8a2a2a, TEAL = 0x2a6a72, GREEN = 0x2f8a4a;
const BELL = { x: CX + 9.5, z: CZ + 4.8 };
const DESKS: { x: number; z: number }[] = [];
for (const v of [-2, 2]) for (const u of [-9, -3, 3, 9]) DESKS.push({ x: CX + u, z: CZ + v });

interface Company { sym: string; name: string; price: number; base: number; boostUntil: number; boost: number }
const COMPS: Company[] = [
  { sym: 'TIDE', name: 'Tidewater Fish', price: 42, base: 42, boostUntil: 0, boost: 1 },
  { sym: 'HVMC', name: 'Havoc Motors', price: 88, base: 88, boostUntil: 0, boost: 1 },
  { sym: 'NKOL', name: 'Neon Cola', price: 15, base: 15, boostUntil: 0, boost: 1 },
  { sym: 'FRTA', name: 'Fortuna Shipping', price: 120, base: 120, boostUntil: 0, boost: 1 },
  { sym: 'BRLN', name: 'Bayline Rail', price: 64, base: 64, boostUntil: 0, boost: 1 },
  { sym: 'PELN', name: 'Pelican Pantry', price: 27, base: 27, boostUntil: 0, boost: 1 },
];

export class RoomStockExchange implements System {
  private room!: Room;
  private hint: HTMLDivElement;
  private panel: HTMLDivElement;
  private pTitle: HTMLDivElement;
  private pBody: HTMLDivElement;
  private pOpts: HTMLDivElement;
  private signMat!: THREE.MeshStandardMaterial;
  private kitMat: THREE.MeshStandardMaterial | null = null;
  private people!: THREE.InstancedMesh;
  private pSpot: { x: number; z: number; yaw: number; phase: number }[] = [];
  private tickCanvas = document.createElement('canvas');
  private tickTex!: THREE.CanvasTexture;
  private bellAcc = 0;
  private windowLeft = 0; // seconds left to trade after a ring
  private ringCount = 0;
  private pendingHeat = false;
  private tradeQty = 10;
  private holdings: Record<string, { qty: number; cost: number }> = {};
  private lifetimeProfit = 0;
  private menuOpen = false;
  private bell: { hits: number; t: number; zone: number } | null = null;
  private visible = false;
  private dimmed = false;
  private dummy = new THREE.Object3D();
  private prevWanted = 0;
  private trades = 0;

  constructor(private game: Game) {
    (game as any).stockExchange = this;
    this.load();
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffe9b8;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    this.panel = document.createElement('div');
    this.panel.style.cssText = 'position:fixed;left:50%;bottom:132px;transform:translateX(-50%);width:560px;background:rgba(12,14,20,.95);border:1px solid #d8a838;border-radius:10px;padding:12px 16px;color:#f4e6c0;font-family:Rajdhani,sans-serif;z-index:35;display:none;box-shadow:0 0 26px rgba(216,168,56,.35)';
    this.pTitle = document.createElement('div');
    this.pTitle.style.cssText = 'font-size:22px;font-weight:800;letter-spacing:2px;color:#ffd76a;text-align:center';
    this.pBody = document.createElement('div');
    this.pBody.style.cssText = 'font-size:16px;text-align:center;margin-top:6px;line-height:1.4';
    this.pOpts = document.createElement('div');
    this.pOpts.style.cssText = 'font-size:16px;text-align:left;margin-top:8px;line-height:1.7;color:#ffe9b8;white-space:pre-wrap';
    this.panel.append(this.pTitle, this.pBody, this.pOpts);
    (document.getElementById('ui') ?? document.body).appendChild(this.panel);
    game.bus.on('wantedChanged', (e) => {
      // A wanted spike only marks the market: Havoc Motors drops on the NEXT bell ring.
      if (e.level > this.prevWanted) this.pendingHeat = true;
      this.prevWanted = e.level;
    });
    this.build();
  }

  debug() {
    let shares = 0; for (const h of Object.values(this.holdings)) shares += h.qty;
    return { active: this.open(), visible: this.visible, x: CX, z: CZ, holdings: shares, profit: Math.round(this.lifetimeProfit), rank: this.rank(), trades: this.trades, bell: this.bell !== null, rings: this.ringCount, bellIn: Math.max(0, Math.round(30 - this.bellAcc)), tradeWindow: Math.max(0, Math.round(this.windowLeft)), qty: this.tradeQty, tod: +this.game.gfx.timeOfDay.toFixed(2) };
  }
  private rank() { return this.lifetimeProfit >= 25000 ? 'Whale' : this.lifetimeProfit >= 5000 ? 'Fund Manager' : this.lifetimeProfit >= 1000 ? 'Trader' : 'Broker'; }
  private open() { const h = this.game.gfx.timeOfDay; return h >= 9 && h < 17; }
  private dist(x: number, z: number) { const p = this.game.player.position; return Math.hypot(p.x - x, p.z - z); }
  private load() { try { const s = JSON.parse(localStorage.getItem('havocbay-stocks') ?? '{}'); if (s.holdings && typeof s.holdings === 'object') this.holdings = s.holdings; this.lifetimeProfit = typeof s.lifetimeProfit === 'number' ? s.lifetimeProfit : 0; } catch { /* fresh portfolio */ } }
  private save() { try { localStorage.setItem('havocbay-stocks', JSON.stringify({ holdings: this.holdings, lifetimeProfit: this.lifetimeProfit })); } catch { /* storage full */ } }

  private build() {
    const root = new THREE.Group(); root.name = 'stock-exchange-root'; this.game.gfx.scene.add(root);
    const r = new Room('StockExchange', this.game.world, root, 0xffe8c8);
    this.room = r;
    const k = r.kit;
    const X = (u: number) => CX + u, Z = (v: number) => CZ + v;
    k.box(CX, FY, CZ, W, 0.02, D, MARBLE, 0, 0, 4);
    k.box(CX, FY, Z(-HD + 0.3), W, 0.03, 0.6, WOOD_D, 0, 0, 4);
    k.box(CX, FY, Z(HD - 0.3), W, 0.03, 0.6, WOOD_D, 0, 0, 4);
    k.box(CX, FY, Z(HD), W, H, 0.15, CREAM); r.solid(CX, FY, Z(HD), HW, H / 2, 0.08);
    for (const s of [-1, 1]) { k.box(X(s * HW), FY, CZ, 0.15, H, D, CREAM); r.solid(X(s * HW), FY, CZ, 0.08, H / 2, HD); }
    const nw = (cx: number, w: number, y0: number, h: number) => { k.box(cx, y0, Z(-HD), w, h, 0.15, CREAM); r.solid(cx, y0, Z(-HD), w / 2, h / 2, 0.08); };
    for (const s of [-1, 1]) {
      nw(X(s * 9.5), 5, FY, H); nw(X(s * 2.6), 1.8, FY, H);
      nw(X(s * 5.55), 2.9, FY, 1.1); nw(X(s * 5.55), 2.9, FY + 2.5, H - 2.5);
      r.solid(X(s * 5.55), FY + 1.1, Z(-HD), 1.45, 0.7, 0.05);
      pane(r.ext, X(s * 5.55), FY + 1.1, Z(-HD) - 0.09, 2.9, 1.4, 0.03, 'exchange-glass');
      r.window(X(s * 5.55), FY + 1.8, Z(-HD), 0, -1, 1.45);
      r.impostor(glowPanel(X(s * 5.55), FY + 1.1, Z(-HD - 0.25), 2.9, 1.4, 0.02, 0xffe8b8, 'exchange-impostor'));
    }
    nw(CX, 2.8, FY + 2.7, H - 2.7);
    r.ceiling(X(-HW), Z(-HD), X(HW), Z(HD), FY + H, 0xf4f0e4, true);
    for (const u of [-9, -4.5, 0, 4.5, 9]) for (const v of [-3.6, 3.4]) r.panel(X(u), FY + H, Z(v), 1.6, 0.7, 5);
    // ticker wall (north, inside) + chart board (west)
    this.tickCanvas.width = 1024; this.tickCanvas.height = 96;
    this.tickTex = new THREE.CanvasTexture(this.tickCanvas);
    this.tickTex.colorSpace = THREE.SRGBColorSpace;
    const tickMesh = new THREE.Mesh(new THREE.PlaneGeometry(12, 1.125), new THREE.MeshStandardMaterial({ map: this.tickTex, emissiveMap: this.tickTex, emissive: 0xffffff, emissiveIntensity: 1.1, roughness: 0.4 }));
    tickMesh.position.set(CX, FY + 3.3, Z(-HD) + 0.12); tickMesh.name = 'exchange-ticker'; r.group.add(tickMesh);
    k.box(X(-10.6), FY + 3.3, Z(-4.6), 3.4, 1.5, 0.08, NAVY, 0, 0.6);
    for (let i = 0; i < 5; i++) k.box(X(-11.6 + i * 0.5), FY + 2.7 + (i % 2) * 0.5, Z(-4.55), 0.3, 0.3, 0.04, [TEAL, GOLD, GREEN, RED, BRASS][i], 0, 0.5);
    // broker booth (west)
    k.box(X(-10.6), FY, Z(3.6), 2.2, 1.1, 1.2, WOOD); k.box(X(-10.6), FY + 1.1, Z(3.6), 2.4, 0.06, 1.4, WOOD_D);
    k.box(X(-10.6), FY, Z(2.6), 2.2, 2.4, 0.06, BRASS, 0, 0.4); r.solid(X(-10.6), FY, Z(3.6), 1.1, 0.55, 0.6);
    // bell podium (east)
    k.box(BELL.x, FY, BELL.z, 1.4, 1.0, 1.4, GOLD); k.box(BELL.x, FY + 1.0, BELL.z, 1.6, 0.06, 1.6, BRASS);
    k.prism(BELL.x, FY + 1.06, BELL.z, 0.22, 0.35, GOLD, 10, 1.0); r.solid(BELL.x, FY, BELL.z, 0.7, 0.5, 0.7);
    this.buildDesks(r); this.buildPeople(r);
    r.door('swing', CX, FY, Z(-HD), 0, -1, 2.8, 2.7, doorMaterial(), 0x24406e);
    r.tick = (t, dt) => this.tickRoom(t, dt);
    r.finish(new THREE.Vector3(X(-HW), FY, Z(-HD)), new THREE.Vector3(X(HW), FY + H, Z(HD)),
      { x: X(-10.6), y: FY, z: Z(4.4), yaw: Math.PI }, { x: CX, z: Z(-HD), nx: 0, nz: -1, dist: 35 });
    this.room.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh && !this.kitMat && m.name.startsWith('interior-StockExchange@')) this.kitMat = m.material as THREE.MeshStandardMaterial; });
    const ex = new DressKit(256);
    ex.box(CX, FY + H, CZ, W + 0.3, 0.12, D + 0.3, 0x6a5a44);
    for (const s of [-1, 1]) { ex.box(X(s * (HW + 0.05)), FY + H + 0.12, CZ, 0.2, 0.45, D + 0.3, BRASS); ex.box(CX, FY + H + 0.12, Z(s * (HD + 0.05)), W + 0.3, 0.45, 0.2, BRASS); }
    roomShell(r, ex, 0xece6d8, false, 3);
    ex.flush(r.ext, 'exchange-shell', sharedDressMaterial(), 420, true);
    const signTex = canvasTex(720, 88, (g) => {
      g.fillStyle = '#101828'; g.fillRect(0, 0, 720, 88);
      g.font = 'bold 40px Rajdhani, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.shadowColor = '#ffd76a'; g.shadowBlur = 16; g.fillStyle = '#ffe9b8'; g.fillText('BAYLINE STOCK EXCHANGE', 360, 46);
    });
    this.signMat = new THREE.MeshStandardMaterial({ map: signTex, emissiveMap: signTex, emissive: 0xffffff, emissiveIntensity: 1.2, roughness: 0.4 });
    const sign = new THREE.Mesh(new THREE.PlaneGeometry(12, 1.47), this.signMat);
    sign.position.set(CX, FY + H + 0.6, Z(-HD) - 0.12); sign.name = 'exchange-sign';
    sign.rotation.y = Math.PI; r.ext.add(sign);
    this.drawTicker();
  }

  private buildDesks(r: Room) {
    const top = new THREE.BoxGeometry(3.4, 0.08, 1.2).translate(0, 1.02, 0);
    const leg = new THREE.BoxGeometry(0.12, 1.02, 1.1).translate(-1.5, 0.51, 0);
    const leg2 = leg.clone().translate(3.0, 0, 0);
    const screen = new THREE.BoxGeometry(1.4, 0.6, 0.05).translate(0, 1.35, -0.45);
    const geo = mergeGeo([top, leg, leg2, screen], [0x6b4a2a, 0x46301a, 0x46301a, 0x2a6a72]);
    const mesh = new THREE.InstancedMesh(geo, mats.std({ vertexColors: true, roughness: 0.6 }), DESKS.length);
    mesh.name = 'exchange-desks';
    const d = new THREE.Object3D();
    DESKS.forEach((s, i) => { d.position.set(s.x, FY, s.z); d.rotation.set(0, s.z < CZ ? Math.PI : 0, 0); d.scale.setScalar(1); d.updateMatrix(); mesh.setMatrixAt(i, d.matrix); r.solid(s.x, FY, s.z, 1.7, 0.5, 0.6); r.seat(s.x, FY, s.z + (s.z < CZ ? 1.2 : -1.2), s.z < CZ ? Math.PI : 0); });
    r.group.add(mesh);
  }

  private buildPeople(r: Room) {
    const spots: { x: number; z: number; yaw: number; phase: number; c: number }[] = [
      { x: CX - 10.6, z: CZ + 4.6, yaw: Math.PI, phase: 0, c: NAVY }, // head broker
      { x: CX - 9, z: CZ + 5.6, yaw: Math.PI, phase: 1.2, c: TEAL }, { x: CX + 9, z: CZ + 5.6, yaw: Math.PI, phase: 2.1, c: BRASS },
    ];
    DESKS.forEach((s, i) => this.pSpot.push({ x: s.x, z: s.z + (s.z < CZ ? -1.3 : 1.3), yaw: s.z < CZ ? Math.PI : 0, phase: i * 0.8 + 1 }));
    const body = new THREE.CylinderGeometry(0.22, 0.3, 1.35, 8);
    const head = new THREE.SphereGeometry(0.17, 10, 8); head.translate(0, 0.9, 0);
    const geo = mergeGeo([body, head]);
    const mesh = new THREE.InstancedMesh(geo, mats.std({ vertexColors: true, roughness: 0.7 }), 11);
    mesh.name = 'exchange-people';
    const col = new THREE.Color();
    for (const s of spots) { this.pSpot.push(s); mesh.setColorAt(this.pSpot.length - 1, col.setHex(s.c)); }
    [RED, GREEN, TEAL, GOLD, 0x2f6b4a, 0x8a2f4a, 0x3a6ab8, 0x6b4a8a].forEach((c, i) => mesh.setColorAt(3 + i, col.setHex(c)));
    r.group.add(mesh);
    this.people = mesh;
  }

  private tickRoom(t: number, dt: number) {
    const open = this.open();
    this.people.visible = open;
    if (!open || Math.hypot(this.game.player.position.x - CX, this.game.player.position.z - CZ) > 600) return;
    const d = this.dummy;
    this.pSpot.forEach((s, i) => { if (i >= this.people.instanceMatrix.count) return; d.position.set(s.x, FY, s.z); d.rotation.set(0, s.yaw + Math.sin(t * 0.6 + s.phase) * 0.14, 0); d.scale.setScalar(1); d.updateMatrix(); this.people.setMatrixAt(i, d.matrix); });
    this.people.instanceMatrix.needsUpdate = true;
    void dt;
  }

  private drawTicker() {
    const g = this.tickCanvas.getContext('2d'); if (!g) return;
    g.fillStyle = '#071018'; g.fillRect(0, 0, 1024, 96);
    g.font = 'bold 34px Rajdhani, sans-serif'; g.textBaseline = 'middle';
    let x = 12;
    for (const c of COMPS) {
      const up = c.price >= c.base;
      g.fillStyle = up ? '#5ae08a' : '#ff7a6a';
      g.fillText(`${c.sym} ${c.price.toFixed(2)}`, x, 36);
      g.fillStyle = '#ffe9b8';
      g.fillText(`${up ? '▲' : '▼'}${Math.abs(((c.price / c.base - 1) * 100)).toFixed(1)}%`, x + 150, 36);
      x += 168;
    }
    g.font = 'bold 22px Rajdhani, sans-serif'; g.fillStyle = '#8fb8d8';
    g.fillText(`BAYLINE INDEX ${COMPS.reduce((s, c) => s + c.price / c.base, 0).toFixed(2)}  ·  ${this.rank().toUpperCase()} PORTFOLIO`, 12, 74);
    this.tickTex.needsUpdate = true;
  }

  private festivalLive(): boolean {
    for (const key of ['kites', 'harvestFest', 'winterFest', 'murals']) {
      try { const d = (this.game as any)[key]?.debug?.(); if (d && d.active === true) return true; } catch { /* streamed out */ }
    }
    return false;
  }
  private ringBell() {
    this.bellAcc = 0; this.ringCount++; this.windowLeft = 8;
    const wx = (this.game as any).weather as { name?: string; cur?: { rain?: number } } | undefined;
    const raining = wx?.name === 'rain' || wx?.name === 'storm' || (typeof wx?.cur?.rain === 'number' && wx.cur.rain > 0.3);
    const festival = this.festivalLive();
    const heat = this.pendingHeat; this.pendingHeat = false;
    const notes: string[] = [];
    for (const c of COMPS) {
      let drift = (Math.random() - 0.5) * 0.04;
      if (c.sym === 'TIDE' && raining) { drift += 0.06; notes.push('rain lifts Tidewater Fish'); }
      if (c.sym === 'NKOL' && festival) { drift += 0.05; notes.push('festival lifts Neon Cola'); }
      if (c.sym === 'HVMC' && heat) { drift -= 0.12; notes.push('wanted spike drops Havoc Motors'); }
      if (this.game.time < c.boostUntil) drift += (c.boost - 1) * 0.5;
      c.price = Math.max(2, c.price * (1 + drift));
    }
    this.drawTicker();
    try { (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/impactBell_heavy_002.ogg', { volume: 0.6, position: new THREE.Vector3(BELL.x, 1.5, BELL.z) }); } catch { /* optional */ }
    this.game.bus.emit('toast', { big: 'BELL - PRICES RUNG', small: notes.length ? notes[0] : 'Trade window open - 8 seconds' });
  }

  private showMenu() {
    this.pTitle.textContent = `TRADING DESK — ${this.rank().toUpperCase()}`;
    this.pBody.textContent = `Trade window ${Math.max(0, Math.ceil(this.windowLeft))} s left - last rung prices - size ${this.tradeQty} shares.`;
    this.pOpts.textContent = COMPS.map((c, i) => `${i + 1}. ${c.name} (${c.sym})  ${c.price.toFixed(2)} dollars  ·  holding ${this.holdings[c.sym]?.qty ?? 0}`).join('\n')
      + `\n  Cash: ${Math.round(this.game.player.cash)} dollars  ·  Lifetime profit: ${Math.round(this.lifetimeProfit)} dollars`;
    this.panel.style.display = 'block';
  }

  private trade(idx: number, sell: boolean) {
    if (this.windowLeft <= 0) {
      this.game.bus.emit('toast', { big: 'TRADE REJECTED', small: `Between rings - wait ${Math.max(0, Math.ceil(30 - this.bellAcc))} s for the bell` });
      return;
    }
    const c = COMPS[idx]; const qty = this.tradeQty;
    if (!sell) {
      const cost = c.price * qty;
      if (this.game.player.cash < cost) { this.game.bus.emit('toast', { big: 'NOT ENOUGH CASH', small: `${c.name} x${qty} needs ${Math.round(cost)} dollars` }); return; }
      const h = this.holdings[c.sym] ?? { qty: 0, cost: 0 };
      h.cost = (h.cost * h.qty + c.price * qty) / (h.qty + qty); h.qty += qty; this.holdings[c.sym] = h;
      this.game.bus.emit('cash', { amount: -cost, reason: `buy ${c.sym}` }); this.trades++;
      this.game.bus.emit('toast', { big: 'BOUGHT', small: `${c.name} x${qty} at ${c.price.toFixed(2)} dollars` });
    } else {
      const h = this.holdings[c.sym];
      if (!h || h.qty < qty) { this.game.bus.emit('toast', { big: 'NO SHARES', small: `Hold at least ${qty} of ${c.name} to sell` }); return; }
      const gain = (c.price - h.cost) * qty; this.lifetimeProfit += gain; h.qty -= qty;
      if (h.qty === 0) delete this.holdings[c.sym];
      this.game.bus.emit('cash', { amount: c.price * qty, reason: `sell ${c.sym}` });
      this.game.bus.emit('toast', { big: gain >= 0 ? 'SOLD FOR A PROFIT' : 'SOLD AT A LOSS', small: `${c.name} x${qty} — ${Math.round(gain)} dollars (${this.rank()})` });
      this.trades++;
    }
    this.save(); this.showMenu();
  }

  private startBell() { this.bell = { hits: 0, t: 0, zone: 0.15 + Math.random() * 0.5 }; this.renderBell(); }
  private bellPos() { const ph = (this.bell!.t * 1.4) % 2; return ph < 1 ? ph : 2 - ph; }
  private renderBell() {
    if (!this.bell) return;
    const pos = this.bellPos(), z = this.bell.zone;
    let bar = '';
    for (let i = 0; i < 24; i++) { const f = i / 23; bar += Math.abs(f - pos) < 0.021 ? '|' : f >= z && f < z + 0.2 ? '*' : '-'; }
    this.pTitle.textContent = `THE BELL — TIP ${this.bell.hits + 1}/3`;
    this.pBody.textContent = 'Press E when the marker is in the green (*) zone. 1 in 4 tips is real.';
    this.pOpts.textContent = `  ${bar}`;
    this.panel.style.display = 'block';
  }
  private answerBell() {
    if (!this.bell) return;
    const pos = this.bellPos();
    if (pos >= this.bell.zone && pos < this.bell.zone + 0.2) this.bell.hits++; else this.bell.hits = Math.max(0, this.bell.hits - 1);
    this.bell.t = 0; this.bell.zone = 0.15 + Math.random() * 0.5;
    if (this.bell.hits >= 3) {
      const real = Math.random() < 0.25; const c = COMPS[Math.floor(Math.random() * COMPS.length)];
      c.boostUntil = this.game.time + 60; c.boost = real ? 1.12 : 0.95;
      if (real) { const pay = 50 + Math.floor(Math.random() * 101); this.game.bus.emit('cash', { amount: pay, reason: 'insider tip' }); this.game.bus.emit('toast', { big: 'REAL TIP', small: `${c.name} spikes 60 s — ${pay} dollars` }); }
      else this.game.bus.emit('toast', { big: 'DUD TIP', small: `${c.name} drifts on bad news for 60 s` });
      this.bell = null; this.panel.style.display = 'none'; return;
    }
    this.renderBell();
  }

  update(dt: number) {
    const p = this.game.player.position;
    this.visible = this.room.group.visible;
    const nearRoom = Math.hypot(p.x - CX, p.z - CZ) < 150;
    if (nearRoom) this.game.frameBlips.push({ x: CX, z: CZ, color: '#ffd76a' });
    this.signMat.emissiveIntensity = 1.1 + this.game.gfx.night * 0.4;
    const dim = !this.open();
    if (dim !== this.dimmed) { this.dimmed = dim; if (this.kitMat) this.kitMat.color.setScalar(dim ? 0.35 : 1); }
    const near = Math.hypot(p.x - CX, p.z - CZ) < 600;
    if (near && this.open()) {
      this.bellAcc += dt;
      if (this.bellAcc >= 30) this.ringBell();
      if (this.windowLeft > 0) this.windowLeft -= dt;
      if (this.windowLeft <= 0 && this.menuOpen && !this.bell) { this.menuOpen = false; this.panel.style.display = 'none'; }
    }
    if (this.bell) {
      this.hint.style.opacity = '0'; this.bell.t += dt; this.renderBell();
      if (!this.game.player.vehicle && !this.game.dead && this.dist(BELL.x, BELL.z) < 3.2) {
        (this.game as any).interact?.offer({
          id: 'exchange-bell-hit', x: BELL.x, y: 1, z: BELL.z, r: 3.2, priority: 4,
          label: `Bell tip ${this.bell.hits + 1}/3 - hit the green`, act: () => this.answerBell(),
        });
      }
      return;
    }
    if (this.menuOpen) {
      this.hint.style.opacity = '0';
      if (this.game.input.pressed('Escape')) { this.menuOpen = false; this.panel.style.display = 'none'; return; }
      const sell = this.game.input.down('ShiftLeft') || this.game.input.down('ShiftRight');
      for (let i = 0; i < 6; i++) if (this.game.input.pressed(`Digit${i + 1}`)) this.trade(i, sell);
      if (this.windowLeft > 0 && !this.game.player.vehicle && !this.game.dead) {
        let desk = DESKS[0];
        let best = this.dist(desk.x, desk.z);
        for (const d of DESKS) { const dd = this.dist(d.x, d.z); if (dd < best) { best = dd; desk = d; } }
        const interact = (this.game as any).interact;
        if (interact?.offer && best < 3.2) {
          const sizes = [10, 50, 100, 250, 500];
          interact.offer({
            id: 'exchange-qty', x: desk.x, y: 1, z: desk.z, r: 3.2, priority: 1,
            label: `Trade size ${this.tradeQty} - tap to change`, act: () => { this.tradeQty = sizes[(sizes.indexOf(this.tradeQty) + 1) % sizes.length]; this.showMenu(); },
          });
          COMPS.forEach((c, i) => {
            interact.offer({
              id: `exchange-buy-${c.sym}`, x: desk.x, y: 1, z: desk.z, r: 3.2, priority: 5,
              label: `Buy ${this.tradeQty} ${c.sym} at ${c.price.toFixed(2)}`, act: () => this.trade(i, false),
            });
            interact.offer({
              id: `exchange-sell-${c.sym}`, x: desk.x, y: 1, z: desk.z, r: 3.2, priority: 5,
              label: `Sell ${this.tradeQty} ${c.sym} at ${c.price.toFixed(2)}`, act: () => this.trade(i, true),
            });
          });
          interact.offer({
            id: 'exchange-close', x: desk.x, y: 1, z: desk.z, r: 3.2, priority: 1,
            label: 'Close desk', act: () => { this.menuOpen = false; this.panel.style.display = 'none'; },
          });
        }
      }
      return;
    }
    if (!near || this.game.player.vehicle || this.game.dead) { this.hint.style.opacity = '0'; return; }
    const nearDesk = DESKS.some((d) => this.dist(d.x, d.z) < 3.2);
    const nearBell = this.dist(BELL.x, BELL.z) < 2.6;
    if (!this.open()) this.hint.textContent = nearBell ? 'THE BELL — market closed (09:00-17:00)' : 'BAYLINE STOCK EXCHANGE — CLOSED (09:00-17:00)';
    else this.hint.textContent = '';
    this.hint.style.opacity = this.hint.textContent ? '1' : '0';
    if (!this.open() || !(this.game as any).interact?.offer) return;
    if (nearDesk) {
      let desk = DESKS[0];
      for (const d of DESKS) if (this.dist(d.x, d.z) < this.dist(desk.x, desk.z)) desk = d;
      (this.game as any).interact.offer({
        id: 'exchange-desk', x: desk.x, y: 1, z: desk.z, r: 3.2, priority: 4,
        label: this.windowLeft > 0 ? `Trade at the desk - window ${Math.ceil(this.windowLeft)} s` : `Desk - bell in ${Math.max(0, Math.ceil(30 - this.bellAcc))} s`,
        act: () => {
          if (this.windowLeft <= 0) {
            this.game.bus.emit('toast', { big: 'BETWEEN RINGS', small: `No trades until the bell - ${Math.max(0, Math.ceil(30 - this.bellAcc))} s` });
            return;
          }
          this.menuOpen = true; this.showMenu();
        },
      });
    } else if (nearBell) {
      (this.game as any).interact.offer({
        id: 'exchange-bell', x: BELL.x, y: 1, z: BELL.z, r: 2.6, priority: 4,
        label: 'Ring the bell for a tip', act: () => this.startBell(),
      });
    }
  }
}

function mergeGeo(parts: THREE.BufferGeometry[], colors?: number[]): THREE.BufferGeometry {
  const geo = new THREE.BufferGeometry();
  const pos: number[] = [], col: number[] = [];
  parts.forEach((g, pi) => {
    const gg = g.index ? g.toNonIndexed() : g;
    const p = gg.getAttribute('position');
    const c = new THREE.Color(colors?.[pi] ?? 0xffffff);
    for (let i = 0; i < p.count; i++) { pos.push(p.getX(i), p.getY(i), p.getZ(i)); col.push(c.r, c.g, c.b); }
  });
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  geo.computeVertexNormals();
  return geo;
}

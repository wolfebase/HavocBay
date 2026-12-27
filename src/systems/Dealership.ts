import * as THREE from 'three';
import type { Game, System } from '../core/Game';
import { charge } from '../core/Wallet';
import { VEHICLE_SPECS } from '../entities/Vehicle';
import { offerCompat } from './InteractCompat';
import { mats } from '../render/Mats';

const PAD_KEY = 'havocbay-dealer-pad-v1';
const TESTED_KEY = 'havocbay-dealer-tested-v1';
const SALES_PRO_KEY = 'havocbay-dealer-sales-pro-v1';
const SALES_PRO_REWARD = 500;
const PAINT_KEY = 'havocbay-dealer-paint-v1';
const PAINTS = [0xd8121f, 0xf5c518, 0x1f6fd8, 0x111318, 0xff7a1a, 0x22d3ee, 0xf2f2f2, 0x00c853, 0x9c27b0, 0x00bfa5, 0xff4081, 0x8d6e63];
const TEST_SECONDS = 60;
const TEST_DISCOUNT = 100;
const RETURN_BONUS = 50;
const FORFEIT_SECONDS = 300;
const TRADE_RATE_MIN = 0.3;
const TRADE_RATE_MAX = 0.5;
const MAX_TRADE_KMH = 30;
const X = 11.4; // on the east pavement of the x=0 road, Crown Heights; a car in the kerb lane is still inside TRIGGER_R
const LANE = 6.4; // delivered cars stand in the kerb lane
const Z = -41;
const TRIGGER_R = 6.5;
const MARK_R = 1.9; // drawn: a thin ring on the pavement, nothing on the road
const BLIP_R = 150;
const PAD_X = 12; // safehouse garage pad (Garage.ts)
const PAD_Z = 40;
const PAD_SPOTS: [number, number][] = [[PAD_X, PAD_Z + 6], [PAD_X + 6, PAD_Z], [PAD_X, PAD_Z - 6], [PAD_X - 6, PAD_Z]];
const MAX_PAD = 4;
const SPOT_R = 3.2;

interface Listing { kind: string; price: number; color: number; }
interface ParkedCar { kind: string; color?: number; health?: number; powerScale?: number; }

const LISTINGS: Listing[] = [
  { kind: 'sedan', price: 800, color: 0xd8121f },
  { kind: 'hatchback-sports', price: 1500, color: 0xf5c518 },
  { kind: 'suv', price: 2800, color: 0x1f6fd8 },
  { kind: 'muscle', price: 3200, color: 0x111318 },
  { kind: 'sports', price: 3500, color: 0xff7a1a },
  { kind: 'race', price: 9000, color: 0x22d3ee },
];

const isNum = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n);

/** Crown Heights dealership: on foot press Y to browse 6 priced cars, 1-6 (or
 *  click) to buy — it spawns at a free spot by the marker. Also autosaves any
 *  car left parked on the safehouse pad (12, 40) and respawns it after reload. */
export class Dealership implements System {
  openFlag = false;
  private icon!: THREE.Mesh;
  private ring!: THREE.Mesh;
  private hint: HTMLDivElement;
  private testChip: HTMLDivElement;
  private testChipText!: HTMLSpanElement;
  private testChipBar!: HTMLDivElement;
  private testChipBarFill!: HTMLDivElement;
  private lastTestChipSec = -1;
  private lastTestDist = -1;
  private menu: HTMLDivElement;
  private head!: HTMLDivElement;
  private salesPro = false;
  private rows: HTMLDivElement[] = [];
  private warnUntil = 0;
  private syncT = 0;
  private lastPadKey = '';
  private lastGfxScale = 1 / 60;
  private selected = 0;
  private testCar: import('../entities/Vehicle').Vehicle | null = null;
  private testUntil = 0;
  private tested = new Set<string>();
  private forfeitUntil = new Map<string, number>();
  private paints = new Map<string, number>();

  private loadTested() {
    try {
      const d = JSON.parse(localStorage.getItem(TESTED_KEY) ?? '[]') as unknown;
      if (Array.isArray(d)) for (const k of d) if (typeof k === 'string' && k in VEHICLE_SPECS) this.tested.add(k);
    } catch { /* fresh set */ }
  }

  private saveTested() {
    try { localStorage.setItem(TESTED_KEY, JSON.stringify([...this.tested])); } catch { /* keep playing */ }
  }

  private loadSalesPro() {
    try { this.salesPro = localStorage.getItem(SALES_PRO_KEY) === '1'; } catch { this.salesPro = false; }
  }

  private renderHead() {
    if (!this.head) return;
    const base = `HAVOC MOTORS · ${this.game.city.districtAt(X, Z).name.toUpperCase()} · Y TO CLOSE · HOVER + T TEST-DRIVE · HOVER + C PAINT · SHIFT+C FACTORY PAINT`;
    const testedCount = LISTINGS.filter((l) => this.tested.has(l.kind)).length;
    this.head.textContent = this.salesPro ? `★ SALES PRO ★  ${base}` : `${base} · TESTED ${testedCount}/${LISTINGS.length}`;
    this.head.classList.toggle('sales-pro', this.salesPro);
  }

  private checkSalesPro(pos: THREE.Vector3) {
    if (this.salesPro || !LISTINGS.every((l) => this.tested.has(l.kind))) return;
    this.salesPro = true;
    try { localStorage.setItem(SALES_PRO_KEY, '1'); } catch { /* keep playing */ }
    this.renderHead();
    (this.game as any).fx?.emit?.('sparks', pos.clone().setY(1.2), { count: 24, intensity: 1.4 });
    this.game.bus.emit('cash', { amount: SALES_PRO_REWARD, reason: 'SALES PRO: all six test drives' });
    this.game.bus.emit('toast', { big: '★ SALES PRO ★', small: `all 6 test drives · +$${SALES_PRO_REWARD} bonus` });
  }

  private loadPaints() {
    try {
      const d = JSON.parse(localStorage.getItem(PAINT_KEY) ?? '{}') as unknown;
      if (!d || typeof d !== 'object') return;
      for (const [kind, hex] of Object.entries(d as Record<string, unknown>)) {
        if (kind in VEHICLE_SPECS && isNum(hex) && PAINTS.includes(hex)) this.paints.set(kind, hex);
      }
    } catch { /* fresh map */ }
  }

  private savePaints() {
    try { localStorage.setItem(PAINT_KEY, JSON.stringify(Object.fromEntries(this.paints))); } catch { /* keep playing */ }
  }

  private paintFor(l: Listing) { return this.paints.get(l.kind) ?? l.color; }

  private isTestLive(kind: string): boolean {
    const v = this.testCar;
    return !!v && v.kind === kind && !v.destroyed && this.game.vehicles.includes(v) && this.game.time < this.testUntil;
  }

  private cyclePaint() {
    const l = LISTINGS[this.selected] ?? LISTINGS[0];
    if (!l || VEHICLE_SPECS[l.kind]?.fixedPaint) return;
    const next = PAINTS[(PAINTS.indexOf(this.paintFor(l)) + 1) % PAINTS.length];
    this.paints.set(l.kind, next);
    this.savePaints();
    this.refreshRows();
    this.game.bus.emit('toast', { big: 'PAINT SELECTED', small: `${VEHICLE_SPECS[l.kind].name} · #${next.toString(16).padStart(6, '0').toUpperCase()} — applies on buy / test drive` });
  }

  private resetPaint() {
    const l = LISTINGS[this.selected] ?? LISTINGS[0];
    if (!l || VEHICLE_SPECS[l.kind]?.fixedPaint) return;
    const hadCustom = this.paints.delete(l.kind);
    if (hadCustom) this.savePaints();
    this.refreshRows();
    this.game.bus.emit('toast', { big: hadCustom ? 'PAINT RESET' : 'FACTORY PAINT', small: `${VEHICLE_SPECS[l.kind].name} · #${l.color.toString(16).padStart(6, '0').toUpperCase()}${hadCustom ? ' · saved paint cleared' : ' · already factory'}` });
  }

  private forfeitLeft(kind: string): number { return Math.max(0, Math.ceil((this.forfeitUntil.get(kind) ?? 0) - this.game.time)); }
  private discountActive(kind: string): boolean { return this.tested.has(kind) && this.forfeitLeft(kind) <= 0; }
  private priceFor(l: Listing) { return Math.max(0, l.price - (this.discountActive(l.kind) ? TEST_DISCOUNT : 0)); }

  private tradeCondition(v: import('../entities/Vehicle').Vehicle): number {
    const hp = THREE.MathUtils.clamp(isNum(v.health) ? v.health : 100, 1, 100) / 100;
    const pwRaw = (v as any).powerScale;
    const pw = isNum(pwRaw) ? THREE.MathUtils.clamp(pwRaw, 0.1, 1) : 1;
    return (hp + pw) / 2;
  }

  private tradeRate(v: import('../entities/Vehicle').Vehicle): number {
    return TRADE_RATE_MIN + (TRADE_RATE_MAX - TRADE_RATE_MIN) * this.tradeCondition(v);
  }

  private tradeValue(l: Listing, v: import('../entities/Vehicle').Vehicle) { return Math.round(l.price * this.tradeRate(v)); }

  private tradeIn() {
    const g = this.game;
    const v = g.player.vehicle;
    if (!v) return;
    if (v === this.testCar) { this.warn('TEST DRIVE ONLY', 'return the test car — it is not yours to trade'); return; }
    const l = LISTINGS.find((x) => x.kind === v.kind);
    if (!l) { this.warn('NOT A LISTING CAR', `${VEHICLE_SPECS[v.kind].name} is not sold at Havoc Motors`); return; }
    if (v.destroyed) { this.warn('CANNOT TRADE A WRECK', 'bring a drivable car to the marker'); return; }
    if (Math.abs(v.speedKmh) >= MAX_TRADE_KMH) { this.warn('TOO FAST', `slow under ${MAX_TRADE_KMH} km/h to trade in`); return; }
    const payout = this.tradeValue(l, v);
    const condPct = Math.round(this.tradeCondition(v) * 100);
    const ratePct = Math.round(this.tradeRate(v) * 100);
    const name = VEHICLE_SPECS[l.kind].name;
    const pos = v.position.clone().setY(1.2);
    g.player.exit();
    g.removeVehicle(v);
    this.syncPadCars();
    g.shake = Math.max(g.shake, 0.02);
    (g as any).fx?.emit?.('sparks', pos, { count: 16, intensity: 1 });
    g.bus.emit('cash', { amount: payout, reason: `trade-in: ${l.kind}` });
    g.bus.emit('toast', { big: 'TRADE-IN ACCEPTED', small: `${name} · +$${payout.toLocaleString()} (${ratePct}% of list · COND ${condPct}%) · delivery pad freed` });
  }

  constructor(private game: Game) {
    (game as any).dealership = this; (this as any).at = { x: X, z: Z }; // the big map
    this.loadTested();
    this.loadPaints();
    this.loadSalesPro();

    const group = new THREE.Group();
    this.ring = new THREE.Mesh(
      new THREE.RingGeometry(MARK_R - 0.12, MARK_R, 40),
      mats.basic({ color: 0xff4fa3, transparent: true, opacity: 0.9, side: THREE.DoubleSide, blending: THREE.AdditiveBlending, depthWrite: false }),
    );
    this.ring.rotation.x = -Math.PI / 2; this.ring.position.y = 0.08;
    this.icon = new THREE.Mesh(
      new THREE.OctahedronGeometry(0.55),
      mats.std({ color: 0xff4fa3, emissive: 0xff4fa3, emissiveIntensity: 2, roughness: 0.3 }),
    );
    this.icon.position.y = 1.6;
    group.name = 'dealership'; group.add(this.ring, this.icon);
    group.position.set(X, 0, Z);
    game.gfx.scene.add(group);

    this.restorePadCars();

    this.hint = document.createElement('div');
    this.hint.id = 'dealer-hint';
    try { this.game.hud.region('bc').appendChild(this.hint); }
    catch { (document.getElementById('ui') ?? document.body).appendChild(this.hint); }

    this.testChip = document.createElement('div');
    this.testChip.id = 'dealer-test-chip';
    this.testChipText = document.createElement('span');
    this.testChipText.className = 'dealer-test-text';
    this.testChipBar = document.createElement('div');
    this.testChipBar.className = 'dealer-test-bar';
    this.testChipBarFill = document.createElement('div');
    this.testChipBarFill.className = 'dealer-test-bar-fill';
    this.testChipBar.appendChild(this.testChipBarFill);
    this.testChip.append(this.testChipText, this.testChipBar);
    // Flowed under the speedo in the bottom-right region, so the countdown
    // pushes the gauge up instead of overlapping it.
    try { this.game.hud.region('br').appendChild(this.testChip); }
    catch { (document.getElementById('ui') ?? document.body).appendChild(this.testChip); }

    this.menu = document.createElement('div');
    this.menu.id = 'dealer-menu';
    const head = document.createElement('div');
    head.id = 'dealer-head';
    this.head = head;
    this.renderHead();
    this.menu.appendChild(head);
    LISTINGS.forEach((l, i) => {
      const row = document.createElement('div');
      row.className = 'dealer-row';
      const spec = VEHICLE_SPECS[l.kind];
      row.innerHTML = `<span class="dealer-key">${i + 1}</span><span class="dealer-swatch" title="Press C to change paint"></span><span class="dealer-name">${spec.name}</span><span class="dealer-top">${Math.round(spec.topSpeed * 3.6)} KM/H</span><span class="dealer-price">$${l.price.toLocaleString()}</span>`;
      row.addEventListener('click', () => this.buy(l));
      row.addEventListener('mouseenter', () => { this.selected = i; this.refreshRows(); });
      this.menu.appendChild(row);
      this.rows.push(row);
    });
    (document.getElementById('ui') ?? document.body).appendChild(this.menu);

    const style = document.createElement('style');
    style.textContent = `
      #dealer-hint { pointer-events:none; opacity:0; transition:opacity .2s; font-family:'Bebas Neue'; font-size:22px; letter-spacing:3px; color:#ff8fc2; text-shadow:0 2px 8px rgba(0,0,0,.9), 0 0 14px rgba(255,79,163,.7); text-align:center; }
      #dealer-hint.on { opacity:1; }
      .dealer-hint-pro { color:#ffd25a; text-shadow:0 2px 8px rgba(0,0,0,.9), 0 0 16px rgba(255,210,90,.9); }
      #dealer-test-chip { display:none; align-self:flex-end; text-align:right; font-family:'Bebas Neue'; font-size:18px; letter-spacing:3px; color:#ffd25a; background:rgba(10,8,16,.88); border:1px solid #ff4fa3; border-radius:6px; padding:4px 12px; box-shadow:0 0 16px rgba(255,79,163,.35); }
      #dealer-test-chip.on { display:block; }
      #dealer-test-chip.low { color:#ff6a5a; border-color:#ff5a4a; animation:dealerTestLow .5s steps(2) infinite; }
      .dealer-test-bar { height:3px; margin-top:5px; background:rgba(255,255,255,.15); border-radius:2px; overflow:hidden; }
      .dealer-test-bar-fill { height:100%; width:100%; background:#ffd25a; border-radius:2px; }
      #dealer-test-chip.low .dealer-test-bar-fill { background:#ff5a4a; }
      @keyframes dealerTestLow { 50% { opacity:.55; } }
      #dealer-menu { position:absolute; left:50%; top:50%; transform:translate(-50%,-50%); min-width:420px; padding:14px 16px 10px; background:rgba(10,8,16,.88); border:1px solid #ff4fa3; border-radius:10px; box-shadow:0 0 32px rgba(255,79,163,.35); display:none; z-index:40; pointer-events:auto; }
      #dealer-menu.on { display:block; }
      #dealer-head { font-family:'Bebas Neue'; font-size:20px; letter-spacing:3px; color:#fff; margin-bottom:8px; }
      #dealer-head.sales-pro { color:#ffd25a; text-shadow:0 0 14px rgba(255,210,90,.85); }
      .dealer-row { display:flex; align-items:center; gap:12px; padding:8px 10px; border-radius:6px; cursor:pointer; font-family:'Bebas Neue'; letter-spacing:1px; color:#ffe3f0; }
      .dealer-row:hover { background:rgba(255,79,163,.22); }
      .dealer-row.sel { outline:1px solid #ffd25a; }
      .dealer-row.cant { opacity:.45; }
      .dealer-key { width:22px; height:22px; display:grid; place-items:center; border:1px solid #ff4fa3; border-radius:4px; color:#ff8fc2; }
      .dealer-swatch { width:20px; height:20px; border-radius:4px; border:1px solid rgba(255,255,255,.5); background:#888; flex:none; }
      .dealer-row.testing .dealer-swatch { animation:dealerSwatchFlash .6s steps(2) infinite; border-color:#ffd25a; box-shadow:0 0 10px rgba(255,210,90,.9); }
      @keyframes dealerSwatchFlash { 50% { filter:brightness(1.8); transform:scale(1.25); } }
      .dealer-name { flex:1; font-size:19px; }
      .dealer-top { font-size:14px; color:#ffd25a; }
      .dealer-price { font-size:18px; color:#7df9a8; }`;
    document.head.appendChild(style);
  }

  private loadPad(): ParkedCar[] {
    try {
      const d = JSON.parse(localStorage.getItem(PAD_KEY) ?? '[]') as unknown;
      if (!Array.isArray(d)) return [];
      const out: ParkedCar[] = [];
      for (const e of d) {
        if (out.length >= MAX_PAD || !e || typeof e !== 'object') continue;
        const { kind, color, health, powerScale } = e as Partial<ParkedCar>;
        if (typeof kind !== 'string' || !(kind in VEHICLE_SPECS)) continue;
        const car: ParkedCar = { kind };
        if (isNum(color) && !VEHICLE_SPECS[kind].fixedPaint) car.color = color;
        if (isNum(health)) car.health = THREE.MathUtils.clamp(health, 1, 100);
        if (isNum(powerScale)) car.powerScale = THREE.MathUtils.clamp(powerScale, 0.1, 1);
        out.push(car);
      }
      return out;
    } catch { return []; }
  }

  private restorePadCars() {
    this.loadPad().forEach((car, i) => {
      const spot = PAD_SPOTS[i];
      if (!spot) return;
      const pos = new THREE.Vector3(spot[0], 0.9, spot[1]);
      if (this.game.vehicles.some((v) => v.position.distanceTo(pos) < 4.5)) return;
      const v = this.game.spawnVehicle(car.kind, pos, 0, car.color);
      v.input.handbrake = true;
      if (car.health) v.health = car.health;
      if (car.powerScale) (v as any).powerScale = car.powerScale;
    });
  }

  private syncPadCars() {
    const cars: ParkedCar[] = [];
    for (const v of this.game.vehicles) {
      if (cars.length >= MAX_PAD || v.destroyed || v.driver !== null || Math.abs(v.speed) >= 1) continue;
      const onSpot = PAD_SPOTS.some(([sx, sz]) => {
        const dx = v.position.x - sx, dz = v.position.z - sz;
        return dx * dx + dz * dz < SPOT_R * SPOT_R;
      });
      if (!onSpot) continue;
      const car: ParkedCar = { kind: v.kind };
      if (!v.spec.fixedPaint && isNum(v.bodyMat?.color.getHex())) car.color = v.bodyMat.color.getHex();
      car.health = Math.round(v.health);
      const ps = (v as any).powerScale;
      if (isNum(ps)) car.powerScale = Math.round(ps * 100) / 100;
      cars.push(car);
    }
    const key = JSON.stringify(cars);
    if (key !== this.lastPadKey) {
      this.lastPadKey = key;
      try { localStorage.setItem(PAD_KEY, key); } catch { /* keep playing */ }
    }
  }

  private warn(big: string, small: string) {
    if (this.game.time < this.warnUntil) return;
    this.warnUntil = this.game.time + 2;
    this.game.bus.emit('toast', { big, small });
  }

  private nearMarker(): boolean {
    const dx = this.game.player.position.x - X, dz = this.game.player.position.z - Z;
    return dx * dx + dz * dz < TRIGGER_R * TRIGGER_R;
  }

  private open() {
    if (this.openFlag) return;
    this.openFlag = true;
    this.menu.classList.add('on');
    this.testChip.classList.remove('on', 'low');
  }

  private close() {
    this.openFlag = false;
    this.menu.classList.remove('on');
    this.lastTestChipSec = -1;
    this.lastTestDist = -1;
  }

  private freeSpot(): [number, number, number] | null {
    for (const spot of [[LANE, Z + 7, 0], [LANE, Z - 7, 0], [-LANE, Z, Math.PI], [LANE, Z + 11, 0], [LANE, Z - 11, 0], [-LANE, Z + 7, Math.PI]] as [number, number, number][]) {
      const [x, z] = spot;
      if (!this.game.vehicles.some((v) => v.position.distanceTo(new THREE.Vector3(x, 0.9, z)) < 4.5)) return spot;
    }
    return null;
  }

  buy(l: Listing) {
    const g = this.game;
    const price = this.priceFor(l);
    if (g.player.cash < price) { this.warn('NOT ENOUGH CASH', `${VEHICLE_SPECS[l.kind].name} costs $${price.toLocaleString()}`); return; }
    const spot = this.freeSpot();
    if (!spot) { this.warn('NO SPACE TO DELIVER', 'clear a spot by the dealership first'); return; }
    const [x, z, yaw] = spot;
    const pos = new THREE.Vector3(x, 0.9, z);
    if (!charge(g, price, 'dealership')) return;
    const v = g.spawnVehicle(l.kind, pos, yaw, this.paintFor(l));
    v.input.handbrake = true;
    g.shake = Math.max(g.shake, 0.02);
    (g as any).fx?.emit?.('sparks', pos.clone().setY(1.2), { count: 16, intensity: 1 });
    g.bus.emit('toast', { big: `${VEHICLE_SPECS[l.kind].name.toUpperCase()} YOURS`, small: `-$${price.toLocaleString()}${this.discountActive(l.kind) ? ' · test-drive discount applied' : ''} · press F to drive it` });
    g.bus.emit('mission', { kind: 'pass', id: 'dealership', text: VEHICLE_SPECS[l.kind].name });
    this.refreshRows();
  }

  testDrive(l: Listing) {
    const g = this.game;
    if (this.testCar && g.vehicles.includes(this.testCar)) { this.warn('TEST DRIVE ALREADY RUNNING', 'finish or wait for the current test car to expire'); return; }
    const spot = this.freeSpot();
    if (!spot) { this.warn('NO SPACE FOR TEST DRIVE', 'clear a spot by the dealership first'); return; }
    const [x, z, yaw] = spot;
    const pos = new THREE.Vector3(x, 0.9, z);
    const v = g.spawnVehicle(l.kind, pos, yaw, this.paintFor(l));
    v.input.handbrake = true;
    (v as any).testDrive = true;
    this.testCar = v;
    this.testUntil = g.time + TEST_SECONDS;
    this.tested.add(l.kind);
    this.saveTested();
    this.renderHead();
    g.shake = Math.max(g.shake, 0.02);
    (g as any).fx?.emit?.('sparks', pos.clone().setY(1.2), { count: 16, intensity: 1 });
    g.bus.emit('toast', { big: `TEST DRIVE: ${VEHICLE_SPECS[l.kind].name.toUpperCase()}`, small: `${TEST_SECONDS}s free · press F to drive it · ${this.forfeitLeft(l.kind) > 0 ? `discount forfeited · ${this.forfeitLeft(l.kind)}s left` : '$100 off if you buy'}` });
    this.refreshRows();
    this.checkSalesPro(pos);
  }

  private forfeitDiscount(kind: string) {
    this.forfeitUntil.set(kind, this.game.time + FORFEIT_SECONDS);
    this.refreshRows();
    this.game.bus.emit('toast', { big: 'TEST CAR WRECKED', small: `${VEHICLE_SPECS[kind].name} · $100 discount lost for ${FORFEIT_SECONDS / 60} min` });
  }

  private returnTestCar() {
    const g = this.game;
    const v = this.testCar;
    if (!v || !g.vehicles.includes(v) || v.destroyed || g.player.vehicle !== v || g.time >= this.testUntil) return;
    if (Math.abs(v.speedKmh) >= MAX_TRADE_KMH) { this.warn('TOO FAST TO RETURN', `slow under ${MAX_TRADE_KMH} km/h to hand the test car back`); return; }
    const undamaged = v.health >= 100;
    const name = VEHICLE_SPECS[v.kind].name;
    const pos = v.position.clone().setY(1.2);
    g.player.exit();
    g.removeVehicle(v);
    this.testCar = null;
    this.lastTestChipSec = -1;
    this.lastTestDist = -1;
    this.testChip.classList.remove('on', 'low');
    (g as any).fx?.emit?.('sparks', pos, { count: 16, intensity: 1 });
    if (undamaged) {
      g.bus.emit('cash', { amount: RETURN_BONUS, reason: `test-drive return: ${v.kind}` });
      g.bus.emit('toast', { big: 'TEST CAR RETURNED', small: `${name} · undamaged · +$${RETURN_BONUS} goodwill` });
    } else {
      g.bus.emit('toast', { big: 'TEST CAR RETURNED', small: `${name} · damaged · no goodwill bonus` });
    }
  }

  private syncTestChip() {
    const g = this.game;
    const testCar = this.testCar;
    const live = !!testCar && g.vehicles.includes(testCar) && !testCar.destroyed && g.time < this.testUntil && g.started && !g.dead && !this.openFlag;
    if (!live || !testCar) {
      if (this.lastTestChipSec !== -1) { this.testChip.classList.remove('on', 'low'); this.lastTestChipSec = -1; this.lastTestDist = -1; }
      return;
    }
    const secs = Math.ceil(this.testUntil - g.time);
    const frac = THREE.MathUtils.clamp((this.testUntil - g.time) / TEST_SECONDS, 0, 1);
    this.testChipBarFill.style.width = `${frac * 100}%`;
    const distM = Math.round(Math.hypot(testCar.position.x - X, testCar.position.z - Z));
    if (secs === this.lastTestChipSec && distM === this.lastTestDist) return;
    this.lastTestChipSec = secs;
    this.lastTestDist = distM;
    const name = VEHICLE_SPECS[testCar.kind]?.name ?? testCar.kind;
    this.testChipText.textContent = `TEST DRIVE · ${name.toUpperCase()} · ${secs}s · ${distM} M TO HAVOC MOTORS`;
    this.testChip.classList.add('on');
    this.testChip.classList.toggle('low', secs <= 10);
  }

  private expireTest() {
    const g = this.game;
    if (!this.testCar) return;
    if (this.testCar.destroyed) { const kind = this.testCar.kind; this.testCar = null; this.forfeitDiscount(kind); return; }
    if (!g.vehicles.includes(this.testCar)) { this.testCar = null; return; }
    if (g.time < this.testUntil) return;
    const kind = this.testCar.kind;
    if (g.player.vehicle === this.testCar) g.player.exit();
    const pos = this.testCar.position.clone().setY(1.2);
    g.removeVehicle(this.testCar);
    this.testCar = null;
    (g as any).fx?.emit?.('sparks', pos, { count: 16, intensity: 1 });
    g.bus.emit('toast', { big: 'TEST DRIVE OVER', small: this.forfeitLeft(kind) > 0 ? `the car has been collected · discount forfeited for ${this.forfeitLeft(kind)}s` : 'the car has been collected · $100 off still applies' });
  }

  private refreshRows() {
    const cash = this.game.player.cash;
    this.rows.forEach((row, i) => {
      const l = LISTINGS[i];
      row.classList.toggle('cant', cash < this.priceFor(l));
      row.classList.toggle('sel', i === this.selected);
      row.classList.toggle('testing', this.isTestLive(l.kind));
      const priceEl = row.lastElementChild;
      if (priceEl) priceEl.textContent = this.discountActive(l.kind) ? `$${this.priceFor(l).toLocaleString()} (-$${TEST_DISCOUNT})` : `$${l.price.toLocaleString()}`;
      const swatch = row.children[1] as HTMLElement | undefined;
      if (swatch) swatch.style.background = `#${this.paintFor(l).toString(16).padStart(6, '0')}`;
    });
  }

  update(dt: number) {
    const g = this.game;
    if (!g.input.pressed('KeyT')) this.lastGfxScale = g.gfx.timeScale;
    this.expireTest();
    this.syncTestChip();
    this.icon.rotation.y += dt * 2.2;
    this.icon.position.y = 1.6 + Math.sin(g.time * 2.4) * 0.16;
    const pulse = 1 + Math.sin(g.time * 3) * 0.08;
    this.ring.scale.set(pulse, pulse, 1);

    const pdx = g.player.position.x - X, pdz = g.player.position.z - Z;
    if (pdx * pdx + pdz * pdz < BLIP_R * BLIP_R) g.frameBlips.push({ x: X, z: Z, color: '#ff4fa3' });

    this.syncT += dt;
    if (this.syncT >= 0.5) { this.syncT = 0; this.syncPadCars(); }

    if (!g.started || g.dead || (g as any).photoMode?.active || (g as any).pauseMenu?.isOpen || (g as any).phone?.open || (g as any).save?.mode) {
      if (this.openFlag) this.close();
      this.hint.classList.remove('on');
      return;
    }
    if (g.player.vehicle) {
      if (this.openFlag) this.close();
      const near = this.nearMarker();
      this.hint.classList.toggle('on', near);
      if (near) {
        if (g.player.vehicle === this.testCar) {
          this.hint.textContent = Math.abs(g.player.vehicle.speedKmh) >= MAX_TRADE_KMH
            ? 'HAVOC MOTORS · SLOW UNDER 30 KM/H TO RETURN TEST CAR'
            : `HAVOC MOTORS · V — RETURN TEST CAR${g.player.vehicle.health >= 100 ? ` · +$${RETURN_BONUS} GOODWILL` : ' · DAMAGED, NO BONUS'}`;
          if (g.input.pressed('KeyV')) this.returnTestCar();
        } else {
          const l = LISTINGS.find((x) => x.kind === g.player.vehicle!.kind);
          this.hint.textContent = l
            ? `HAVOC MOTORS · V — TRADE IN ${VEHICLE_SPECS[l.kind].name.toUpperCase()} FOR $${this.tradeValue(l, g.player.vehicle!).toLocaleString()} · COND ${Math.round(this.tradeCondition(g.player.vehicle!) * 100)}% (${Math.round(this.tradeRate(g.player.vehicle!) * 100)}% OF LIST)${Math.abs(g.player.vehicle!.speedKmh) >= MAX_TRADE_KMH ? ` · SLOW UNDER ${MAX_TRADE_KMH} KM/H` : ''}`
            : 'HAVOC MOTORS · THIS CAR CANNOT BE TRADED IN';
          if (g.input.pressed('KeyV')) this.tradeIn();
        }
      }
      return;
    }
    const near = this.nearMarker();
    if (!this.openFlag) {
      this.hint.classList.toggle('on', near);
      if (near) this.hint.innerHTML = this.salesPro ? 'HAVOC MOTORS · BROWSE CARS <span class="dealer-hint-pro">· ★ SALES PRO</span>' : 'HAVOC MOTORS · BROWSE CARS';
      if (near) offerCompat(g, { id: 'dealership', x: X, y: 1, z: Z, r: TRIGGER_R, label: 'Browse cars', act: () => this.open() });
      if (near && g.input.pressed('KeyY')) this.open();
      return;
    }
    if (!near) { this.close(); this.hint.classList.remove('on'); return; }
    this.hint.classList.remove('on');
    if (g.input.pressed('KeyY')) { this.close(); return; }
    // Game's global KeyT hotkey toggles gfx.timeScale first; undo it while browsing so T only test-drives.
    if (g.input.pressed('KeyT')) { g.gfx.timeScale = this.lastGfxScale; this.testDrive(LISTINGS[this.selected] ?? LISTINGS[0]); return; }
    if (g.input.pressed('KeyC')) { if (g.input.down('ShiftLeft') || g.input.down('ShiftRight')) this.resetPaint(); else this.cyclePaint(); return; }
    LISTINGS.forEach((l, i) => { if (g.input.pressed(`Digit${i + 1}`)) this.buy(l); });
    this.refreshRows();
  }
}

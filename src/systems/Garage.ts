import * as THREE from 'three';
import { mats } from '../render/Mats';
import type { Game, System } from '../core/Game';
import { charge } from '../core/Wallet';
import { VEHICLE_SPECS } from '../entities/Vehicle';
import { offerCompat } from './InteractCompat';
import { IS_TOUCH } from '../core/Tier';
import { keyHint } from '../ui/KeyHint';

const KEY = 'havocbay-garage-v1';
const PAD_X = 12;
const PAD_Z = 40;
const MAX = 8;
const STORE_R = 8;
const BROWSE_R = 6;
const MAX_STORE_KMH = 30;
const REPAIR_COST = 200;

interface Stored { kind: string; color?: number; health?: number; powerScale?: number; }

const isNum = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n);

/** Safehouse garage at (12, 40): drive in and store a car (kind + paint
 *  + health/powerScale, max 8, persisted); on foot at the pad, browse stored cars
 *  and take one back out (keys on desktop, the GARAGE phone app / prompt on touch). */
export class Garage implements System {
  private cars: Stored[] = [];
  private sel = 0;
  private icon!: THREE.Mesh;
  private ring!: THREE.Mesh;
  private beacon!: THREE.Mesh;
  private panel: HTMLDivElement;
  private title: HTMLDivElement;
  private sub: HTMLDivElement;
  private lastTitle = '';
  private lastSub = '';
  private warnUntil = 0;
  private sellArmUntil = 0;
  private sellArmSel = -1;
  private delArmUntil = 0;
  private delArmSel = -1;
  private repairArmUntil = 0;
  private repairArmSel = -1;
  private sparkleTimer = 0;

  constructor(private game: Game) {
    (game as any).garage = this;
    this.load();

    const group = new THREE.Group();
    const pad = new THREE.Mesh(
      new THREE.CircleGeometry(3.4, 28),
      mats.basic({ color: 0xffd25a, transparent: true, opacity: 0.28, blending: THREE.AdditiveBlending, depthWrite: false }),
    );
    pad.rotation.x = -Math.PI / 2; pad.position.y = 0.06;
    this.ring = new THREE.Mesh(
      new THREE.RingGeometry(3.15, 3.4, 32),
      mats.uniqueBasic({ color: 0xffd25a, transparent: true, opacity: 0.95, side: THREE.DoubleSide, blending: THREE.AdditiveBlending, depthWrite: false }),
    );
    this.ring.rotation.x = -Math.PI / 2; this.ring.position.y = 0.08;
    this.icon = new THREE.Mesh(
      new THREE.TorusGeometry(0.4, 0.13, 8, 18),
      mats.unique({ color: 0xffd25a, emissive: 0xffd25a, emissiveIntensity: 2, roughness: 0.3 }),
    );
    this.icon.position.y = 1.7;
    this.beacon = new THREE.Mesh(
      new THREE.CylinderGeometry(0.12, 0.12, 4.2, 8, 1, true),
      mats.uniqueBasic({ color: 0xffd25a, transparent: true, opacity: 0.16, side: THREE.DoubleSide, blending: THREE.AdditiveBlending, depthWrite: false }),
    );
    this.beacon.position.y = 2.1;
    group.add(pad, this.ring, this.icon, this.beacon);
    group.position.set(PAD_X, 0, PAD_Z);
    this.game.gfx.scene.add(group);

    this.panel = document.createElement('div');
    this.panel.id = 'garage-panel';
    this.title = document.createElement('div');
    this.title.id = 'garage-title';
    this.sub = document.createElement('div');
    this.sub.id = 'garage-sub';
    this.panel.append(this.title, this.sub);
    (document.getElementById('ui') ?? document.body).appendChild(this.panel);
    const style = document.createElement('style');
    style.textContent = `
      #garage-panel { position:absolute; left:50%; bottom:96px; transform:translateX(-50%); pointer-events:none; opacity:0; transition:opacity .2s; text-align:center; }
      #garage-panel.on { opacity:1; }
      #garage-title { font-family:'Bebas Neue'; font-size:24px; letter-spacing:3px; color:#ffd25a; text-shadow:0 2px 8px rgba(0,0,0,.9), 0 0 14px rgba(255,210,90,.7); }
      #garage-sub { font-family:'Bebas Neue'; font-size:16px; letter-spacing:2px; color:#fff2c4; text-shadow:0 2px 6px rgba(0,0,0,.9); }`;
    document.head.appendChild(style);
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'garage', name: 'GARAGE', glyph: 'G', bg: '#8a5a2b',
        rows: () => [
          { t: 'Stored cars', s: this.cars.length ? `${this.sel + 1}/${this.cars.length} ${VEHICLE_SPECS[this.cars[this.sel].kind].name}` : 'No cars stored', c: '#ffd25a' },
          { t: 'Browse: previous', s: 'Show the previous stored car', act: () => { if (this.cars.length) { this.sel = (this.sel + this.cars.length - 1) % this.cars.length; this.clearSellArm(); this.clearDelArm(); this.clearRepairArm(); } } },
          { t: 'Browse: next', s: 'Show the next stored car', act: () => { if (this.cars.length) { this.sel = (this.sel + 1) % this.cars.length; this.clearSellArm(); this.clearDelArm(); this.clearRepairArm(); } } },
          { t: 'Take out stored car', s: this.cars.length ? 'Drive the selected car out' : 'Nothing stored', act: () => { this.clearSellArm(); this.clearDelArm(); this.clearRepairArm(); this.takeOut(); } },
          { t: 'Repair stored car', s: this.cars.length ? `Repair for $${this.repairCost(this.cars[this.sel])}` : 'Nothing stored', act: () => this.repairSelected() },
          { t: 'Sell stored car', s: this.cars.length ? `Sell for $${this.sellValue(this.cars[this.sel])} (tap twice to confirm)` : 'Nothing stored', act: () => { if (!this.cars.length) return; if (this.sellArmSel === this.sel && this.game.time < this.sellArmUntil) this.removeSelected(true); else { this.clearDelArm(); this.clearRepairArm(); this.sellArmUntil = this.game.time + 3; this.sellArmSel = this.sel; } } },
          { t: 'Discard stored car', s: this.cars.length ? 'Remove for nothing (tap twice to confirm)' : 'Nothing stored', act: () => { if (!this.cars.length) return; if (this.delArmSel === this.sel && this.game.time < this.delArmUntil) this.removeSelected(false); else { this.clearSellArm(); this.clearRepairArm(); this.delArmUntil = this.game.time + 3; this.delArmSel = this.sel; } } },
        ],
      });
    } catch { /* phone optional */ }
  }

  private load() {
    try {
      const d = JSON.parse(localStorage.getItem(KEY) ?? '[]') as unknown;
      if (!Array.isArray(d)) return;
      for (const e of d) {
        if (this.cars.length >= MAX) break;
        if (!e || typeof e !== 'object') continue;
        const { kind, color, health, powerScale } = e as Partial<Stored>;
        if (typeof kind !== 'string' || !(kind in VEHICLE_SPECS)) continue;
        const entry: Stored = { kind };
        if (isNum(color) && !VEHICLE_SPECS[kind].fixedPaint) entry.color = color;
        if (isNum(health)) entry.health = THREE.MathUtils.clamp(Math.round(health), 1, 100);
        if (isNum(powerScale)) entry.powerScale = Math.round(THREE.MathUtils.clamp(powerScale, 0.1, 1) * 100) / 100;
        this.cars.push(entry);
      }
    } catch { /* storage unavailable: garage starts empty */ }
    this.sel = Math.min(this.sel, Math.max(0, this.cars.length - 1));
  }

  private persist() {
    try { localStorage.setItem(KEY, JSON.stringify(this.cars)); } catch { /* keep playing */ }
  }

  private showPanel(title: string, sub: string) {
    if (title !== this.lastTitle) { this.lastTitle = title; this.title.textContent = title; }
    if (sub !== this.lastSub) { this.lastSub = sub; this.sub.textContent = sub; }
    this.title.style.color = title === 'GARAGE EMPTY'
      ? (Math.sin(this.game.time * 4) >= 0 ? '#ffffff' : '#ffd25a')
      : '';
    this.panel.classList.add('on');
  }

  private hidePanel() {
    this.panel.classList.remove('on');
    this.title.style.color = '';
    this.lastTitle = ''; this.lastSub = '';
  }

  private warn(big: string, small: string) {
    if (this.game.time < this.warnUntil) return;
    this.warnUntil = this.game.time + 2;
    this.game.bus.emit('toast', { big, small });
  }

  private store(v: NonNullable<Game['player']['vehicle']>) {
    if (Math.abs(v.speedKmh) > MAX_STORE_KMH) { this.warn('TOO FAST', 'slow under 30 km/h to store'); return; }
    if (this.cars.length >= MAX) { this.warn('GARAGE FULL', `max ${MAX} cars stored — take one out first`); return; }
    const entry: Stored = { kind: v.kind, health: THREE.MathUtils.clamp(Math.round(v.health), 1, 100) };
    if (!v.spec.fixedPaint && isNum(v.bodyMat?.color.getHex())) entry.color = v.bodyMat.color.getHex();
    const ps = (v as any).powerScale;
    if (isNum(ps)) entry.powerScale = Math.round(THREE.MathUtils.clamp(ps, 0.1, 1) * 100) / 100;
    this.game.player.exit();
    this.game.removeVehicle(v);
    this.cars.push(entry);
    this.sel = this.cars.length - 1;
    this.persist();
    this.game.shake = Math.max(this.game.shake, 0.015);
    (this.game as any).fx?.emit?.('sparks', new THREE.Vector3(PAD_X, 1, PAD_Z), { count: 12, intensity: 0.9 });
    this.game.bus.emit('toast', { big: 'CAR STORED', small: `${entry.kind} · ${this.cars.length}/${MAX} in garage` });
    this.showPanel('CAR STORED', `${VEHICLE_SPECS[entry.kind].name} · ${this.cars.length}/${MAX}`);
  }

  private sellCondition(entry: Stored): number {
    const hp = isNum(entry.health) ? THREE.MathUtils.clamp(entry.health, 1, 100) / 100 : 1;
    const pw = isNum(entry.powerScale) ? THREE.MathUtils.clamp(entry.powerScale, 0.1, 1) : 1;
    return (hp + pw) / 2;
  }

  private sellValue(entry: Stored): number {
    const base = 200 + Math.round(VEHICLE_SPECS[entry.kind].topSpeed * 10);
    return Math.max(25, Math.round(base * (0.5 + 0.5 * this.sellCondition(entry))));
  }

  private clearSellArm() { this.sellArmUntil = 0; this.sellArmSel = -1; }
  private clearDelArm() { this.delArmUntil = 0; this.delArmSel = -1; }
  private clearRepairArm() { this.repairArmUntil = 0; this.repairArmSel = -1; }
  private repairArmed() { return this.repairArmSel === this.sel && this.game.time < this.repairArmUntil; }

  private removeSelected(sell: boolean) {
    const entry = this.cars[this.sel];
    if (!entry) return;
    this.clearSellArm(); this.clearDelArm(); this.clearRepairArm();
    this.cars.splice(this.sel, 1);
    this.sel = Math.min(this.sel, Math.max(0, this.cars.length - 1));
    this.persist();
    if (sell) {
      const price = this.sellValue(entry);
      const mint = this.sellValue({ kind: entry.kind, health: 100, powerScale: 1 });
      this.game.bus.emit('cash', { amount: price, reason: `garage sale: ${entry.kind}` });
      this.game.bus.emit('toast', { big: 'CAR SOLD', small: `${VEHICLE_SPECS[entry.kind].name} · +$${price}` });
      if (mint > price) (this.game as any).floaters?.spawn?.(`COND ${Math.round(this.sellCondition(entry) * 100)}% · -$${mint - price} VS MINT ($${mint})`, new THREE.Vector3(PAD_X, 1.5, PAD_Z), '#ffb13d', 1.2);
    } else {
      this.game.bus.emit('toast', { big: 'CAR DISCARDED', small: VEHICLE_SPECS[entry.kind].name });
    }
    this.hidePanel();
  }

  private repairCost(entry: Stored): number {
    return Math.max(10, Math.ceil(REPAIR_COST * (1 - this.sellCondition(entry))));
  }

  private isMint(entry: Stored): boolean {
    return (entry.health ?? 100) >= 100 && (entry.powerScale ?? 1) >= 1;
  }

  private repairSelected() {
    const entry = this.cars[this.sel];
    if (!entry) return;
    if (this.isMint(entry)) { this.warn('ALREADY MINT', `${VEHICLE_SPECS[entry.kind].name} needs no repair`); return; }
    const cost = this.repairCost(entry);
    if (this.game.player.cash < cost) { this.warn(`NEED $${cost}`, 'stored car repair is not free'); return; }
    if (this.sellCondition(entry) < 0.25 && !this.repairArmed()) {
      this.clearSellArm(); this.clearDelArm();
      this.repairArmUntil = this.game.time + 3; this.repairArmSel = this.sel;
      return;
    }
    this.clearSellArm(); this.clearDelArm(); this.clearRepairArm();
    if (!charge(this.game, cost, 'stored car repair')) return;
    entry.health = 100;
    entry.powerScale = 1;
    this.persist();
    this.game.shake = Math.max(this.game.shake, 0.015);
    (this.game as any).fx?.emit?.('sparks', new THREE.Vector3(PAD_X, 1, PAD_Z), { count: 12, intensity: 0.9 });
    (this.game as any).floaters?.spawn?.('REPAIRED', new THREE.Vector3(PAD_X, 1.5, PAD_Z), '#8dff9a', 1.2);
    this.game.bus.emit('toast', { big: 'STORED CAR REPAIRED', small: `${VEHICLE_SPECS[entry.kind].name} · HP 100% · PWR 100% · -$${cost}` });
  }

  private takeOut() {
    const entry = this.cars[this.sel];
    if (!entry) return;
    const spots: [number, number][] = [[PAD_X, PAD_Z + 6], [PAD_X + 6, PAD_Z], [PAD_X, PAD_Z - 6], [PAD_X - 6, PAD_Z]];
    for (const [x, z] of spots) {
      const pos = new THREE.Vector3(x, 0.9, z);
      if (this.game.vehicles.some((v) => v.position.distanceTo(pos) < 4.5)) continue;
      this.cars.splice(this.sel, 1);
      this.sel = Math.min(this.sel, Math.max(0, this.cars.length - 1));
      this.persist();
      const v = this.game.spawnVehicle(entry.kind, pos, 0, entry.color);
      if (isNum(entry.health)) v.health = THREE.MathUtils.clamp(Math.round(entry.health), 1, 100);
      if (isNum(entry.powerScale)) (v as any).powerScale = THREE.MathUtils.clamp(entry.powerScale, 0.1, 1);
      v.input.handbrake = false;
      this.game.player.enter(v);
      this.game.bus.emit('playerEnterVehicle', { vehicle: v });
      this.game.shake = Math.max(this.game.shake, 0.015);
      (this.game as any).fx?.emit?.('sparks', v.position, { count: 12, intensity: 0.9 });
      this.game.bus.emit('toast', { big: 'TAKEN OUT', small: VEHICLE_SPECS[entry.kind].name });
      this.hidePanel();
      return;
    }
    this.warn('PAD BLOCKED', 'clear a spot next to the pad first');
  }

  update(dt: number) {
    const g = this.game;
    this.icon.rotation.y += dt * 2.2;
    this.icon.position.y = 1.7 + Math.sin(g.time * 2.4) * 0.16;
    const nearFull = this.cars.length >= MAX - 2 && this.cars.length < MAX;
    const empty = this.cars.length === 0;
    const oneCar = this.cars.length === 1;
    const sellArmed = this.sellArmSel >= 0 && g.time < this.sellArmUntil;
    if (this.sellArmSel >= 0 && !sellArmed) this.clearSellArm();
    if (this.repairArmSel >= 0 && g.time >= this.repairArmUntil) this.clearRepairArm();
    const pulse = sellArmed
      ? 1 + Math.sin(g.time * 10) * 0.18
      : 1 + Math.sin(g.time * (empty ? 1.6 : oneCar ? 2.2 : nearFull ? 7 : 3)) * (empty ? 0.18 : oneCar ? 0.12 : nearFull ? 0.14 : 0.08);
    this.ring.scale.set(pulse, pulse, 1);
    const ringMat = this.ring.material as THREE.MeshBasicMaterial;
    const tierColor = sellArmed ? 0xff3030 : this.cars.length >= MAX ? 0xff4040 : nearFull ? 0xffa030 : 0xffd25a;
    ringMat.color.setHex(tierColor);
    const beaconMat = this.beacon.material as THREE.MeshBasicMaterial;
    beaconMat.color.setHex(tierColor);
    const iconMat = this.icon.material as THREE.MeshStandardMaterial;
    iconMat.color.setHex(tierColor);
    iconMat.emissive.setHex(tierColor);
    ringMat.opacity = sellArmed ? 0.55 + 0.45 * (0.5 + 0.5 * Math.sin(g.time * 10)) : empty ? 0.7 + 0.3 * (0.5 + 0.5 * Math.sin(g.time * 1.6)) : oneCar ? 0.82 + 0.18 * (0.5 + 0.5 * Math.sin(g.time * 2.2)) : 0.95;
    const pdx = g.player.position.x - PAD_X, pdz = g.player.position.z - PAD_Z;
    if (empty && pdx * pdx + pdz * pdz <= 60 * 60) {
      this.sparkleTimer -= dt;
      if (this.sparkleTimer <= 0) {
        this.sparkleTimer = 1.4;
        (g as any).fx?.emit?.('sparks', new THREE.Vector3(PAD_X, 0.4, PAD_Z), { count: 6, color: 0xffd25a, intensity: 0.7 });
      }
    } else this.sparkleTimer = 0;
    if (pdx * pdx + pdz * pdz < 150 * 150) {
      const full = this.cars.length >= MAX;
      g.frameBlips.push({ x: PAD_X, z: PAD_Z, color: full ? '#ff4040' : nearFull ? '#ffa030' : '#ffd25a', size: full ? 11 + Math.sin(g.time * 6) * 3.5 : undefined });
    }

    if (!g.started || g.dead || (g as any).phone?.open || (g as any).photoMode?.active || (g as any).pauseMenu?.isOpen) {
      this.clearSellArm(); this.clearDelArm(); this.clearRepairArm(); this.hidePanel();
      return;
    }
    const v = g.player.vehicle;
    if (v && v.driver === 'player' && !v.destroyed) {
      this.clearSellArm(); this.clearDelArm(); this.clearRepairArm();
      const dx = v.position.x - PAD_X, dz = v.position.z - PAD_Z;
      if (dx * dx + dz * dz > STORE_R * STORE_R) { this.hidePanel(); return; }
      this.showPanel(
        this.cars.length >= MAX ? 'GARAGE FULL' : `GARAGE · ${keyHint('B').toUpperCase()} TO STORE ${v.spec.name.toUpperCase()}`,
        this.cars.length >= MAX ? `${MAX}/${MAX} stored — take one out first`
          : nearFull ? `ALMOST FULL ${this.cars.length}/${MAX} · ${MAX - this.cars.length} SLOT${MAX - this.cars.length === 1 ? '' : 'S'} LEFT`
          : `${this.cars.length}/${MAX} stored`,
      );
      if (this.cars.length < MAX) offerCompat(g, { id: 'garage-store', x: PAD_X, y: 1, z: PAD_Z, r: STORE_R, vehicleOk: true, label: `Store ${v.spec.name}`, act: () => this.store(v) });
      if (g.input.pressed('KeyB')) this.store(v);
      return;
    }
    if (!v && pdx * pdx + pdz * pdz > BROWSE_R * BROWSE_R) { this.clearSellArm(); this.clearDelArm(); this.clearRepairArm(); this.hidePanel(); return; }
    if (!v && !this.cars.length) {
      this.clearSellArm(); this.clearDelArm(); this.clearRepairArm();
      this.showPanel('GARAGE EMPTY', `drive a car onto the pad and ${keyHint('B')} to store it`);
      return;
    }
    if (!v) {
      if (g.input.pressed('ArrowLeft')) { this.sel = (this.sel + this.cars.length - 1) % this.cars.length; this.clearSellArm(); this.clearDelArm(); this.clearRepairArm(); }
      if (g.input.pressed('ArrowRight')) { this.sel = (this.sel + 1) % this.cars.length; this.clearSellArm(); this.clearDelArm(); this.clearRepairArm(); }
      if (g.input.pressed('Enter')) { this.clearSellArm(); this.clearDelArm(); this.clearRepairArm(); this.takeOut(); }
      if (g.input.pressed('KeyR')) this.repairSelected();
      if (g.input.pressed('KeyX')) {
        if (this.sellArmSel === this.sel && g.time < this.sellArmUntil) this.removeSelected(true);
        else { this.clearDelArm(); this.clearRepairArm(); this.sellArmUntil = g.time + 3; this.sellArmSel = this.sel; }
      }
      if (g.input.pressed('Delete')) {
        if (this.delArmSel === this.sel && g.time < this.delArmUntil) this.removeSelected(false);
        else { this.clearSellArm(); this.clearRepairArm(); this.delArmUntil = g.time + 3; this.delArmSel = this.sel; }
      }
      if (this.cars.length) offerCompat(g, { id: 'garage-takeout', x: PAD_X, y: 1, z: PAD_Z, r: BROWSE_R, label: 'Take out stored car', act: () => { this.clearSellArm(); this.clearDelArm(); this.clearRepairArm(); this.takeOut(); } });
      const e = this.cars[this.sel];
      if (e) {
        if (this.sellArmSel !== this.sel || g.time >= this.sellArmUntil) this.clearSellArm();
        if (this.delArmSel !== this.sel || g.time >= this.delArmUntil) this.clearDelArm();
        if (this.repairArmSel !== this.sel || g.time >= this.repairArmUntil) this.clearRepairArm();
        const cond = isNum(e.health) || isNum(e.powerScale) ? `HP ${Math.round(e.health ?? 100)}% · PWR ${Math.round((e.powerScale ?? 1) * 100)}% · ` : '';
        const full = this.cars.length >= MAX ? ` · GARAGE FULL ${this.cars.length}/${MAX}` : '';
        const topKmh = Math.round(VEHICLE_SPECS[e.kind].topSpeed * 3.6);
        const sub = IS_TOUCH
          ? this.repairArmSel === this.sel && g.time < this.repairArmUntil
            ? `TAP REPAIR IN THE GARAGE PHONE APP AGAIN · ${VEHICLE_SPECS[e.kind].name} · $${this.repairCost(e)} · ${Math.ceil(this.repairArmUntil - g.time)}s`
            : this.delArmSel === this.sel && g.time < this.delArmUntil
            ? `TAP DISCARD IN THE GARAGE PHONE APP AGAIN · ${VEHICLE_SPECS[e.kind].name} · ${Math.ceil(this.delArmUntil - g.time)}s`
            : this.sellArmSel === this.sel && g.time < this.sellArmUntil
            ? `SELL? TAP SELL IN THE GARAGE PHONE APP AGAIN · ${VEHICLE_SPECS[e.kind].name} $${this.sellValue(e)} · ${Math.ceil(this.sellArmUntil - g.time)}s`
            : `${cond}COND ${Math.round(this.sellCondition(e) * 100)}% · TAP PROMPT TO TAKE OUT · GARAGE PHONE APP TO BROWSE, SELL, REPAIR, DISCARD${full}`
          : this.repairArmSel === this.sel && g.time < this.repairArmUntil
          ? `R AGAIN TO REPAIR · ${VEHICLE_SPECS[e.kind].name} · $${this.repairCost(e)} · COND ${Math.round(this.sellCondition(e) * 100)}% · ${Math.ceil(this.repairArmUntil - g.time)}s`
          : this.delArmSel === this.sel && g.time < this.delArmUntil
          ? `DEL AGAIN TO DISCARD · ${VEHICLE_SPECS[e.kind].name} · ${Math.ceil(this.delArmUntil - g.time)}s`
          : this.sellArmSel === this.sel && g.time < this.sellArmUntil
          ? `SELL? X AGAIN · ${VEHICLE_SPECS[e.kind].name} $${this.sellValue(e)} · COND ${Math.round(this.sellCondition(e) * 100)}%${this.isMint(e) ? ' · MINT +FULL PRICE' : ''} · ${topKmh} KM/H · ${Math.ceil(this.sellArmUntil - g.time)}s`
          : `${cond}COND ${Math.round(this.sellCondition(e) * 100)}% · ← → BROWSE · ENTER TAKE OUT · X SELL $${this.sellValue(e)} · ${topKmh} KM/H · DEL DISCARD${this.isMint(e) ? ' · MINT +FULL PRICE' : ` · R REPAIR $${this.repairCost(e)}`}${full}`;
        this.showPanel(`GARAGE ${this.sel + 1}/${this.cars.length} · ${VEHICLE_SPECS[e.kind].name.toUpperCase()}`, sub);
      }
    }
  }
}

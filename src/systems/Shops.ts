import * as THREE from 'three';
import { mats } from '../render/Mats';
import type { Game, System } from '../core/Game';
import { charge } from '../core/Wallet';
import type { Vehicle } from '../entities/Vehicle';
import { City } from '../world/City';
import { offerCompat } from './InteractCompat';

const COST = 300;
const TRIGGER_R = 3.4;
const SLOW_KMH = 10;
const PAINTS = [0xd8121f, 0x1f6fd8, 0xf5c518, 0x19c37d, 0xff7a1a, 0xb14aed, 0xe8e8ec, 0x111318, 0x22d3ee, 0xff4fa3];
const PAINT_NAMES = ['CRIMSON', 'COBALT', 'SUNSET YELLOW', 'VERDE', 'TANGERINE', 'ULTRAVIOLET', 'GHOST WHITE', 'MIDNIGHT', 'CYAN RUSH', 'BUBBLEGUM'];
const LAST_PAINT_KEY = 'havocbay-shop-lastpaint';
const LOYALTY_KEY = 'havocbay-shop-loyalty';

interface Shop {
  x: number; z: number; district: string;
  icon: THREE.Mesh; ring: THREE.Mesh; pad: THREE.Mesh;
  cooldownUntil: number; warnUntil: number;
}

interface Service { shop: Shop; vehicle: Vehicle; t: number; applied: boolean; }

/** Drive-in spray & repair garages: roll in under 10 km/h with $300 and the shop
 *  repairs, repaints and (unless a cop is watching) wipes your heat. */
export class Shops implements System {
  private shops: Shop[] = [];
  private service: Service | null = null;
  private preview: { vehicle: Vehicle; idx: number; original: number; graceUntil: number } | null = null;
  private cancelHold = false;
  private visits = 0;
  private sessionVisits = 0;
  private restoreHintPending = false;
  private restoreHintUntil = 0;
  private lastBoughtIdx: number | null = null;
  private hint: HTMLDivElement;
  private fade: HTMLDivElement;
  private iconGeo = new THREE.TorusGeometry(0.34, 0.12, 8, 18);
  private iconMat = mats.std({ color: 0x22e6d9, emissive: 0x22e6d9, emissiveIntensity: 2, roughness: 0.3 });

  constructor(private game: Game) {
    (game as any).shops = this;
    try { const n = Number(localStorage.getItem(LAST_PAINT_KEY)); if (Number.isInteger(n) && n >= 0 && n < PAINTS.length) this.lastBoughtIdx = n; } catch { /* storage unavailable */ }
    try { const v = Number(localStorage.getItem(LOYALTY_KEY)); if (Number.isInteger(v) && v >= 0) this.visits = v; } catch { /* storage unavailable */ }
    this.restoreHintPending = this.visits >= 3;
    // One pad per district, in a road lane 6.4 m off a road centre (roads at k*PITCH).
    const P = City.PITCH;
    const spots: [number, number][] = [
      [P + 6.4, P / 2],          // Crown Heights (downtown)
      [2 * P + 6.4, 1.5 * P],    // Neon Strip
      [-5 * P + 6.4, -P / 2],    // Rust Docks
      [-P + 6.4, 4.5 * P],       // Sunset Shore
    ];
    for (const [x, z] of spots) {
      const group = new THREE.Group();
      const pad = new THREE.Mesh(
        new THREE.CircleGeometry(TRIGGER_R, 28),
        mats.basic({ color: 0x1fb8a6, transparent: true, opacity: 0.32, blending: THREE.AdditiveBlending, depthWrite: false }),
      );
      pad.rotation.x = -Math.PI / 2; pad.position.y = 0.06;
      const ring = new THREE.Mesh(
        new THREE.RingGeometry(TRIGGER_R - 0.25, TRIGGER_R, 32),
        mats.basic({ color: 0x2ee6d9, transparent: true, opacity: 0.9, side: THREE.DoubleSide, blending: THREE.AdditiveBlending, depthWrite: false }),
      );
      ring.rotation.x = -Math.PI / 2; ring.position.y = 0.08;
      const icon = new THREE.Mesh(this.iconGeo, this.iconMat);
      icon.position.y = 1.6;
      const beacon = new THREE.Mesh(
        new THREE.CylinderGeometry(0.12, 0.12, 4.2, 8, 1, true),
        mats.basic({ color: 0x2ee6d9, transparent: true, opacity: 0.16, side: THREE.DoubleSide, blending: THREE.AdditiveBlending, depthWrite: false }),
      );
      beacon.position.y = 2.1;
      group.add(pad, ring, icon, beacon);
      group.position.set(x, 0, z);
      this.game.gfx.scene.add(group);
      this.shops.push({ x, z, district: this.game.city.districtAt(x, z).name, icon, ring, pad, cooldownUntil: 0, warnUntil: 0 });
    }
    this.hint = document.createElement('div');
    this.hint.id = 'shop-hint';
    this.hint.textContent = 'SPRAY & REPAIR · $300 — SLOW TO UNDER 10 KM/H';
    const ui = document.getElementById('ui');
    if (ui) ui.appendChild(this.hint);
    this.fade = document.createElement('div');
    this.fade.id = 'shop-fade';
    document.body.appendChild(this.fade);
    const style = document.createElement('style');
    style.textContent = `
      #shop-hint { position:absolute; left:50%; bottom:96px; transform:translateX(-50%); pointer-events:none; opacity:0; transition:opacity .2s; font-family:'Bebas Neue'; font-size:20px; letter-spacing:3px; color:#7df9e8; text-shadow:0 2px 8px rgba(0,0,0,.9), 0 0 14px rgba(46,230,217,.7); }
      #shop-hint.on { opacity:1; }
      #shop-fade { position:fixed; inset:0; background:#000; opacity:0; pointer-events:none; z-index:90; }`;
    document.head.appendChild(style);
  }

  private price(): number { return this.visits >= 8 ? 100 : this.visits >= 5 ? 150 : this.visits >= 3 ? 200 : COST; }

  /** L549: live loyalty state for the KeyP Stats panel (persisted total + this page-load count). */
  loyaltyInfo(): { visits: number; sessionVisits: number; price: number } {
    return { visits: this.visits, sessionVisits: this.sessionVisits, price: this.price() };
  }

  private loyaltyLabel(): string {
    if (this.visits >= 8) return 'LOYALTY MAX';
    if (this.visits >= 5) return `LOYALTY · ${this.visits}/8 VISITS`;
    if (this.visits >= 3) return `LOYALTY · ${this.visits}/5 VISITS`;
    return `${this.visits}/3 VISITS`;
  }

  private copNear(x: number, z: number): boolean {
    const w = this.game.wanted;
    if (!w) return false;
    for (const u of w.units) {
      const dx = u.car.position.x - x, dz = u.car.position.z - z;
      if (dx * dx + dz * dz < 40 * 40) return true;
    }
    return false;
  }

  private warn(shop: Shop, big: string, small: string) {
    if (this.game.time < shop.warnUntil) return;
    shop.warnUntil = this.game.time + 3;
    this.game.bus.emit('toast', { big, small });
  }

  private startService(shop: Shop, v: Vehicle) {
    this.service = { shop, vehicle: v, t: 0, applied: false };
    shop.cooldownUntil = this.game.time + 5;
  }

  private restorePreview() {
    if (!this.preview) return;
    if (!this.preview.vehicle.destroyed) this.preview.vehicle.bodyMat.color.setHex(this.preview.original);
    this.preview = null;
  }

  private rememberVisits() {
    try { localStorage.setItem(LOYALTY_KEY, String(this.visits)); } catch { /* storage unavailable */ }
  }

  resetLastPaint() {
    this.lastBoughtIdx = null;
    try { localStorage.removeItem(LAST_PAINT_KEY); } catch { /* storage unavailable */ }
  }

  resetLoyalty() {
    this.visits = 0;
    this.sessionVisits = 0;
    this.restoreHintPending = false;
    this.restoreHintUntil = 0;
    try { localStorage.removeItem(LOYALTY_KEY); } catch { /* storage unavailable */ }
  }

  private rememberBought(idx: number) {
    this.lastBoughtIdx = idx;
    try { localStorage.setItem(LAST_PAINT_KEY, String(idx)); } catch { /* storage unavailable */ }
  }

  private cyclePreview(v: Vehicle, dir = 1) {
    const step = (idx: number) => (idx + dir + PAINTS.length) % PAINTS.length;
    if (!this.preview || this.preview.vehicle !== v) {
      const original = v.bodyMat.color.getHex();
      let idx: number;
      if (this.lastBoughtIdx !== null) idx = step(this.lastBoughtIdx);
      else { const cur = PAINTS.indexOf(original); idx = cur >= 0 ? step(cur) : dir >= 0 ? 0 : PAINTS.length - 1; }
      this.preview = { vehicle: v, idx, original, graceUntil: this.game.time + 1 };
    } else {
      this.preview.idx = step(this.preview.idx);
      this.preview.graceUntil = this.game.time + 1;
    }
    v.bodyMat.color.setHex(PAINTS[this.preview.idx]);
  }

  private applyService(s: Service) {
    const { vehicle: v, shop } = s;
    const g = this.game;
    if (v.destroyed || v.driver !== 'player') return;
    const cost = this.price();
    if (g.player.cash < cost) { this.warn(shop, `NEED $${cost}`, 'spray & repair is not free'); return; }
    if (!charge(g, cost, 'spray and repair')) return;
    this.visits++;
    this.sessionVisits++;
    this.rememberVisits();
    const tierUp = this.price() < cost ? ` · LOYALTY TIER · NOW $${this.price()}` : '';
    v.health = 100;
    (v as any).powerScale = 1;
    if (this.preview?.vehicle === v) {
      v.bodyMat.color.setHex(PAINTS[this.preview.idx]);
      this.rememberBought(this.preview.idx);
      this.preview = null;
    } else {
      const cur = v.bodyMat.color.getHex();
      let paint = cur;
      for (let i = 0; i < PAINTS.length && paint === cur; i++) paint = PAINTS[Math.floor(Math.random() * PAINTS.length)];
      v.bodyMat.color.setHex(paint);
    }
    const seen = this.copNear(shop.x, shop.z);
    if (!seen && g.wanted?.level) g.wanted.clear();
    g.shake = Math.max(g.shake, 0.02);
    (g as any).fx?.emit?.('sparks', v.position.clone().setY(v.position.y + 1), { count: 14, intensity: 0.9 });
    g.bus.emit('toast', seen
      ? { big: 'COPS SAW YOU GO IN', small: `repaired & resprayed · -$${cost} · heat kept${tierUp}` }
      : { big: 'SPIC AND SPAN', small: `repaired, resprayed & heat wiped · -$${cost}${this.visits >= 3 ? ' · LOYALTY' : ''}${tierUp}` });
  }

  update(dt: number) {
    const g = this.game;
    const v = g.player.vehicle;
    const driving = !!v && !v.destroyed && v.driver === 'player' && v.grounded >= 2;
    // Fade-in/out service: apply halfway through, abort if the driver speeds off.
    if (this.service) {
      const s = this.service;
      s.t += dt;
      const k = s.t / 0.9; // 0.45 s in, hold, 0.45 s out
      this.fade.style.opacity = String(Math.min(1, Math.min(k, 2 - k) * 2.2));
      if (k >= 0.5 && !s.applied) { s.applied = true; this.applyService(s); }
      if (s.vehicle !== v || Math.abs(s.vehicle.speedKmh) > SLOW_KMH || k >= 1) {
        this.fade.style.opacity = '0';
        this.service = null;
      }
    }
    let nearShop: Shop | null = null;
    if (driving && v) {
      for (const s of this.shops) {
        const dx = v.position.x - s.x, dz = v.position.z - s.z;
        if (dx * dx + dz * dz < 150 * 150) g.frameBlips.push({ x: s.x, z: s.z, color: '#2ee6d9' });
        if (dx * dx + dz * dz < TRIGGER_R * TRIGGER_R) nearShop = s;
      }
      if (this.cancelHold && (!nearShop || Math.abs(v.speedKmh) > SLOW_KMH)) this.cancelHold = false;
      if (nearShop && this.restoreHintPending) { this.restoreHintPending = false; this.restoreHintUntil = g.time + 4; }
      if (nearShop && !this.service && this.preview?.vehicle === v && g.input.pressed('KeyC')) {
        const oi = PAINTS.indexOf(this.preview.original);
        this.restorePreview();
        this.cancelHold = true;
        g.bus.emit('toast', { big: 'PREVIEW CANCELLED', small: oi >= 0 ? `original paint restored: ${PAINT_NAMES[oi]} — drive off or X to preview again` : 'original paint restored — drive off or X to preview again' });
      } else if (nearShop && !this.service && g.input.pressed('KeyX')) { this.cyclePreview(v, g.input.down('ShiftLeft') || g.input.down('ShiftRight') ? -1 : 1); this.cancelHold = false; }
      if (nearShop && !this.service) offerCompat(g, { id: 'shop-preview-' + nearShop.x + ',' + nearShop.z, x: nearShop.x, y: 1, z: nearShop.z, r: TRIGGER_R, vehicleOk: true, label: 'Preview next paint', act: () => { this.cyclePreview(v, 1); this.cancelHold = false; } });
      if (this.preview && this.preview.vehicle !== v) this.restorePreview();
      else if (this.preview && nearShop) {
        // Keep the preview while cycling: hold the charge for 1 s after each X so
        // paints can be sampled at a standstill; a slow stop after the grace buys it.
        if (g.time >= this.preview.graceUntil && Math.abs(v.speedKmh) <= SLOW_KMH && g.time >= nearShop.cooldownUntil) {
          if (g.player.cash < this.price()) this.warn(nearShop, `NEED ${this.price()}`, `spray & repair costs ${this.price()}`);
          else this.startService(nearShop, v);
        }
      } else if (this.preview && !nearShop) {
        // Left the pad without buying: revert once well clear of every pad.
        const d2 = Math.min(...this.shops.map((s) => (v.position.x - s.x) ** 2 + (v.position.z - s.z) ** 2));
        if (d2 > TRIGGER_R * TRIGGER_R * 2.25) this.restorePreview();
      }
      if (!this.preview && !this.cancelHold && nearShop && !this.service && g.time >= nearShop.cooldownUntil) {
        if (Math.abs(v.speedKmh) <= SLOW_KMH) {
          if (g.player.cash < this.price()) this.warn(nearShop, `NEED ${this.price()}`, `spray & repair costs ${this.price()}`);
          else if (v.health >= 99.5 && ((v as any).powerScale ?? 1) >= 0.99) this.warn(nearShop, 'ALREADY SPIC AND SPAN', 'no charge — drive away');
          else this.startService(nearShop, v);
        } else this.warn(nearShop, 'TOO FAST', 'roll in under 10 km/h — X previews paint');
      }
    } else { this.cancelHold = false; if (this.preview) this.restorePreview(); }
    const restore = !!nearShop && g.time < this.restoreHintUntil;
    const restorePrefix = restore ? `LOYALTY RESTORED · $${this.price()} — ` : '';
    if (this.cancelHold && nearShop && !this.service) {
      this.hint.textContent = 'DRIVE OFF / X TO PREVIEW AGAIN';
    } else if (restore) {
      this.hint.textContent = `${restorePrefix}SPRAY & REPAIR · $${this.price()} · ${this.loyaltyLabel()} — SLOW TO UNDER 10 KM/H`;
    } else if (this.preview && nearShop && !this.service) {
      this.hint.textContent = `${restorePrefix}PREVIEW: ${PAINT_NAMES[this.preview.idx]} · X NEXT · SHIFT+X PREVIOUS · C CANCEL · STOP <10 KM/H TO BUY $${this.price()} · ${this.loyaltyLabel()}`;
    } else if (nearShop && !this.service) {
      this.hint.textContent = `${restorePrefix}SPRAY & REPAIR · $${this.price()} · ${this.loyaltyLabel()} — X PREVIEW PAINT (SHIFT+X PREVIOUS)${this.lastBoughtIdx !== null ? ` · NEXT: ${PAINT_NAMES[(this.lastBoughtIdx + 1) % PAINTS.length]}` : ''} · SLOW TO UNDER 10 KM/H`;
    }
    const p = this.price();
    const hintColor = p <= 100 ? '#22d3ee' : p <= 150 ? '#f5c518' : '';
    if (this.hint.style.color !== hintColor) this.hint.style.color = hintColor;
    this.hint.classList.toggle('on', restore || (this.cancelHold && nearShop && !this.service
      ? Math.floor(g.time * 2) % 2 === 0
      : !!nearShop && !this.service));
    for (const s of this.shops) {
      s.icon.rotation.y += dt * 2.2;
      s.icon.position.y = 1.6 + Math.sin(g.time * 2.4 + s.x) * 0.16;
      const pulse = 1 + Math.sin(g.time * 3 + s.z) * 0.08;
      s.ring.scale.set(pulse, pulse, 1);
    }
  }
}

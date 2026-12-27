/**
 * S526 [E5] - Vehicle insurance: wreck it, get it back.
 *
 * Extends the existing safehouse garage only (pad at (12, 40), cars stored in
 * localStorage `havocbay-garage-v1` by src/systems/Garage.ts - no garage API
 * exists, so the stored list is read the same way Garage.load() reads it).
 * An interact offer at the pad opens a phone-friendly panel (hud.region('bc'),
 * buttons only, no key names): pay PAY.job for 3 in-game days of cover on one
 * stored car kind. When a player-driven car of a covered kind is destroyed
 * (bus `vehicleDestroyed`), a claim is filed that becomes collectable after
 * 10 real minutes at the pad for a PAY.petty excess - the replacement spawns
 * at the pad with full health. A wrecked player car with no cover can only be
 * recovered for PAY.score. Cover lapses if wanted reaches 5 stars.
 * State lives in the game.profile `insurance` ns. Zero draws, event-driven.
 */
import * as THREE from 'three';
import type { Game, System } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import { VEHICLE_SPECS } from '../entities/Vehicle';
import { PAY } from './Bank';

const NS = 'insurance';
const GARAGE_KEY = 'havocbay-garage-v1';
const PAD_X = 12;
const PAD_Z = 40;
const OFFER_R = 6;
const PREMIUM = PAY.job;
const EXCESS = PAY.petty;
const RECOVERY = PAY.score;
const COVER_DAYS = 3;
const CLAIM_WAIT = 600; // real seconds before an insured claim is collectable
const MAX_UNINSURED = 4;

interface StoredCar { kind: string; color?: number; health?: number; powerScale?: number; }
interface Policy { kind: string; color?: number; powerScale?: number; expiresDay: number; }
interface Claim { kind: string; color?: number; powerScale?: number; insured: boolean; readyAt: number; }
interface Stats { claims: number; excess: number; recovered: number; }

const isNum = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n);

export class VehicleInsurance implements System {
  private policies: Policy[] = [];
  private claims: Claim[] = [];
  private stats: Stats = { claims: 0, excess: 0, recovered: 0 };
  private daySeq = 0;
  private prevTod: number;
  private prevWanted = 0;
  private lastPlayerVehicle: Vehicle | null = null;
  private panel: HTMLDivElement | null = null;
  private panelBody: HTMLDivElement | null = null;
  private panelSig = '';
  private refreshT = 0;

  constructor(private game: Game) {
    (game as any).insurance = this;
    this.prevTod = game.gfx.timeOfDay;
    game.bus.on('vehicleDestroyed', (e) => this.onDestroyed(e.vehicle));
    this.load();
  }

  // --------------------------------------------------------------- persistence
  private load(): void {
    try {
      const raw = (this.game as any).profile?.get(NS, 'state', null) as {
        policies?: Array<Policy & { daysLeft?: number }>; claims?: Array<Claim & { readyIn?: number }>; stats?: Stats;
      } | null;
      if (!raw || typeof raw !== 'object') return;
      if (Array.isArray(raw.policies)) {
        for (const p of raw.policies) {
          if (!p || typeof p.kind !== 'string' || !(p.kind in VEHICLE_SPECS)) continue;
          const daysLeft = isNum(p.daysLeft) ? Math.max(0, Math.floor(p.daysLeft)) : COVER_DAYS;
          this.policies.push({ kind: p.kind, color: isNum(p.color) ? p.color : undefined,
            powerScale: isNum(p.powerScale) ? p.powerScale : undefined, expiresDay: this.daySeq + daysLeft });
        }
      }
      if (Array.isArray(raw.claims)) {
        for (const c of raw.claims.slice(0, 8)) {
          if (!c || typeof c.kind !== 'string' || !(c.kind in VEHICLE_SPECS)) continue;
          this.claims.push({ kind: c.kind, color: isNum(c.color) ? c.color : undefined,
            powerScale: isNum(c.powerScale) ? c.powerScale : undefined, insured: !!c.insured,
            readyAt: this.game.time + Math.max(0, isNum(c.readyIn) ? c.readyIn : 0) });
        }
      }
      if (raw.stats && isNum(raw.stats.claims) && isNum(raw.stats.excess) && isNum(raw.stats.recovered)) this.stats = { ...raw.stats };
    } catch { /* profile optional: start clean */ }
  }

  private save(): void {
    try {
      (this.game as any).profile?.set?.(NS, 'state', {
        policies: this.policies.map((p) => ({ ...p, daysLeft: Math.max(0, p.expiresDay - this.daySeq) })),
        claims: this.claims.map((c) => ({ ...c, readyIn: Math.max(0, Math.ceil(c.readyAt - this.game.time)) })),
        stats: { ...this.stats },
      });
    } catch { /* keep playing */ }
  }

  // ------------------------------------------------------------------- garage
  private storedCars(): StoredCar[] {
    try {
      const d = JSON.parse(localStorage.getItem(GARAGE_KEY) ?? '[]') as unknown;
      if (!Array.isArray(d)) return [];
      const out: StoredCar[] = [];
      for (const e of d.slice(0, 8)) {
        if (!e || typeof e !== 'object') continue;
        const { kind, color, health, powerScale } = e as Partial<StoredCar>;
        if (typeof kind !== 'string' || !(kind in VEHICLE_SPECS)) continue;
        const entry: StoredCar = { kind };
        if (isNum(color) && !VEHICLE_SPECS[kind].fixedPaint) entry.color = color;
        if (isNum(health)) entry.health = health;
        if (isNum(powerScale)) entry.powerScale = powerScale;
        out.push(entry);
      }
      return out;
    } catch { return []; }
  }

  private policyFor(kind: string): Policy | undefined { return this.policies.find((p) => p.kind === kind); }

  private insure(car: StoredCar): void {
    if (this.policyFor(car.kind)) { this.game.hud.toast('ALREADY COVERED', `${VEHICLE_SPECS[car.kind].name} already has cover`); return; }
    if (this.game.player.cash < PREMIUM) {
      this.game.hud.toast('NOT ENOUGH CASH', `Cover costs ${PREMIUM} dollars - you have ${Math.floor(this.game.player.cash)}`);
      return;
    }
    this.game.bus.emit('cash', { amount: -PREMIUM, reason: `insurance-premium:${car.kind}` });
    this.policies.push({ kind: car.kind, color: car.color, powerScale: car.powerScale, expiresDay: this.daySeq + COVER_DAYS });
    this.save();
    this.game.hud.toast('COVER STARTED', `${VEHICLE_SPECS[car.kind].name} - ${COVER_DAYS} days for ${PREMIUM} dollars, excess ${EXCESS}`);
    this.refreshPanel(true);
  }

  // ------------------------------------------------------------------- claims
  private onDestroyed(v: Vehicle): void {
    if (!v || v.destroyed === false) return;
    const playerDriven = v.driver === 'player' || v === this.lastPlayerVehicle;
    if (!playerDriven) return; // traffic wrecks are not the player's claim
    const idx = this.policies.findIndex((p) => p.kind === v.kind);
    // Damage zeroes powerScale before emitting vehicleDestroyed, so a
    // non-positive value means "destroyed", not "10% engine" - fall back.
    const rawPs = (v as any).powerScale;
    const ps = isNum(rawPs) && rawPs > 0.05 ? rawPs : undefined;
    if (idx >= 0) {
      const [policy] = this.policies.splice(idx, 1);
      this.claims.push({ kind: v.kind, color: policy.color, powerScale: ps ?? policy.powerScale,
        insured: true, readyAt: this.game.time + CLAIM_WAIT });
      this.save();
      this.game.hud.toast('CLAIM FILED', `${VEHICLE_SPECS[v.kind].name} - collectable at the garage pad in 10 minutes for a ${EXCESS} dollar excess`);
    } else {
      this.claims = this.claims.filter((c) => c.insured);
      this.claims.push({ kind: v.kind, color: undefined, powerScale: ps, insured: false, readyAt: this.game.time });
      while (this.claims.filter((c) => !c.insured).length > MAX_UNINSURED) {
        const at = this.claims.findIndex((c) => !c.insured);
        if (at < 0) break;
        this.claims.splice(at, 1);
      }
      this.save();
      this.game.hud.toast('WRECKED - NO COVER', `${VEHICLE_SPECS[v.kind].name} - recover it at the garage pad for ${RECOVERY} dollars`);
    }
    if (this.lastPlayerVehicle === v) this.lastPlayerVehicle = null;
    this.refreshPanel(true);
  }

  private freeSpot(): { x: number; z: number } | null {
    for (const [ox, oz] of [[0, 6], [6, 0], [0, -6], [-6, 0]] as const) {
      const pos = new THREE.Vector3(PAD_X + ox, 0.9, PAD_Z + oz);
      if (!this.game.vehicles.some((other) => other.position.distanceTo(pos) < 4.5)) return { x: pos.x, z: pos.z };
    }
    return null;
  }

  private payClaim(claim: Claim): void {
    if (claim.insured && this.game.time < claim.readyAt) return;
    const cost = claim.insured ? EXCESS : RECOVERY;
    if (this.game.player.cash < cost) {
      this.game.hud.toast('NOT ENOUGH CASH', `Recovery costs ${cost} dollars - you have ${Math.floor(this.game.player.cash)}`);
      return;
    }
    const spot = this.freeSpot();
    if (!spot) { this.game.hud.toast('PAD BLOCKED', 'Clear a spot next to the garage pad first'); return; }
    this.game.bus.emit('cash', { amount: -cost, reason: claim.insured ? `insurance-claim:${claim.kind}` : `uninsured-recovery:${claim.kind}` });
    let spawned: Vehicle | null = null;
    try {
      spawned = this.game.spawnVehicle(claim.kind, new THREE.Vector3(spot.x, 0.9, spot.z), 0, claim.color);
      spawned.health = 100;
      if (isNum(claim.powerScale)) (spawned as any).powerScale = THREE.MathUtils.clamp(claim.powerScale, 0.1, 1);
      spawned.input.handbrake = false;
    } catch {
      this.game.bus.emit('cash', { amount: cost, reason: `insurance-refund:${claim.kind}` });
      this.game.hud.toast('RECOVERY FAILED', 'The replacement did not spawn - money returned');
      return;
    }
    this.claims.splice(this.claims.indexOf(claim), 1);
    if (claim.insured) { this.stats.claims++; this.stats.excess += EXCESS; }
    else this.stats.recovered++;
    this.save();
    if (!this.game.player.vehicle) {
      this.game.player.enter(spawned);
      this.game.bus.emit('playerEnterVehicle', { vehicle: spawned });
    }
    this.game.hud.toast(claim.insured ? 'CLAIM PAID' : 'RECOVERED',
      `${VEHICLE_SPECS[claim.kind].name} back at the pad, full health - ${cost} dollars`);
    this.refreshPanel(true);
  }

  // --------------------------------------------------------------------- panel
  private openPanel(): void {
    if (!this.panel) this.buildPanel();
    if (!this.panel) return;
    this.panel.style.display = 'block';
    this.refreshPanel(true);
  }

  private closePanel(): void { if (this.panel) this.panel.style.display = 'none'; }

  private buildPanel(): void {
    let host: HTMLElement | null = null;
    try { host = this.game.hud.region('bc'); } catch { host = null; }
    if (!host) return;
    const panel = document.createElement('div');
    panel.setAttribute('style', 'display:none;box-sizing:border-box;width:min(92vw,460px);margin:8px auto;padding:14px;border-radius:14px;background:rgba(10,14,20,0.94);border:2px solid #f5c542;color:#f2f2f2;font:14px/1.45 system-ui,sans-serif;text-align:center;z-index:40;');
    const title = document.createElement('div');
    title.textContent = 'VEHICLE INSURANCE';
    title.setAttribute('style', 'font-weight:900;letter-spacing:2px;font-size:18px;margin-bottom:4px;');
    panel.appendChild(title);
    const hint = document.createElement('div');
    hint.textContent = `Cover a stored car for ${COVER_DAYS} days. A wrecked covered car comes back in 10 minutes for a ${EXCESS} dollar excess. Uncovered wrecks cost ${RECOVERY} dollars. Cover lapses at 5 stars.`;
    hint.setAttribute('style', 'opacity:0.85;margin-bottom:10px;');
    panel.appendChild(hint);
    const body = document.createElement('div');
    panel.appendChild(body);
    const row = document.createElement('div');
    row.setAttribute('style', 'display:flex;gap:8px;justify-content:center;margin-top:10px;');
    const close = document.createElement('button');
    close.type = 'button'; close.textContent = 'Close';
    close.setAttribute('style', 'min-height:44px;padding:10px 18px;border-radius:10px;border:2px solid #888;background:transparent;color:#fff;font-weight:900;');
    close.addEventListener('click', () => this.closePanel());
    row.appendChild(close);
    panel.appendChild(row);
    host.appendChild(panel);
    this.panel = panel;
    this.panelBody = body;
  }

  private refreshPanel(force = false): void {
    if (!this.panel || !this.panelBody || this.panel.style.display === 'none') return;
    const stored = this.storedCars();
    const sig = stored.map((c) => c.kind).join(',') + '|'
      + this.policies.map((p) => `${p.kind}:${p.expiresDay}`).join(',')
      + '|' + this.claims.map((c) => `${c.kind}:${c.insured ? 1 : 0}:${c.insured ? Math.ceil(Math.max(0, c.readyAt - this.game.time)) : 0}`).join(',')
      + '|' + (this.game.player.cash >= PREMIUM ? 1 : 0) + (this.game.player.cash >= RECOVERY ? 1 : 0);
    if (!force && sig === this.panelSig) return;
    this.panelSig = sig;
    while (this.panelBody.firstChild) this.panelBody.removeChild(this.panelBody.firstChild);
    const btn = (label: string, fn: () => void, disabled: boolean, accent: boolean): HTMLButtonElement => {
      const b = document.createElement('button');
      b.type = 'button'; b.textContent = label; b.disabled = disabled;
      b.setAttribute('style', `min-height:44px;padding:10px 12px;border-radius:10px;border:2px solid ${accent ? '#f5c542' : '#888'};background:${accent ? '#f5c542' : 'transparent'};color:${accent ? '#111' : '#fff'};font-weight:800;cursor:${disabled ? 'not-allowed' : 'pointer'};`);
      b.addEventListener('click', fn);
      return b;
    };
    if (stored.length === 0) {
      const empty = document.createElement('div');
      empty.textContent = 'No stored cars yet. Store a car at this pad first, then insure it here.';
      this.panelBody.appendChild(empty);
    }
    for (const car of stored) {
      const covered = this.policyFor(car.kind);
      const head = document.createElement('div');
      head.textContent = covered
        ? `${VEHICLE_SPECS[car.kind].name.toUpperCase()} - COVERED, ${Math.max(0, covered.expiresDay - this.daySeq + 1)} day(s) left`
        : `${VEHICLE_SPECS[car.kind].name.toUpperCase()}`;
      head.setAttribute('style', 'font-weight:900;letter-spacing:1px;margin:10px 0 6px;');
      this.panelBody.appendChild(head);
      if (!covered) {
        const row = document.createElement('div');
        row.appendChild(btn(`Insure for ${PREMIUM} dollars`, () => this.insure(car), this.game.player.cash < PREMIUM, true));
        this.panelBody.appendChild(row);
      }
    }
    if (this.claims.length > 0) {
      const head = document.createElement('div');
      head.textContent = 'CLAIMS';
      head.setAttribute('style', 'font-weight:900;letter-spacing:1px;margin:14px 0 6px;');
      this.panelBody.appendChild(head);
      for (const claim of this.claims) {
        const ready = !claim.insured || this.game.time >= claim.readyAt;
        const left = Math.max(0, Math.ceil(claim.readyAt - this.game.time));
        const row = document.createElement('div');
        row.setAttribute('style', 'display:flex;gap:8px;justify-content:center;flex-wrap:wrap;align-items:center;');
        const label = claim.insured
          ? (ready ? `Collect ${VEHICLE_SPECS[claim.kind].name} (excess ${EXCESS} dollars)` : `${VEHICLE_SPECS[claim.kind].name} - ready in ${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}`)
          : `Recover ${VEHICLE_SPECS[claim.kind].name} (${RECOVERY} dollars)`;
        row.appendChild(btn(label, () => this.payClaim(claim), !ready || this.game.player.cash < (claim.insured ? EXCESS : RECOVERY), ready));
        this.panelBody.appendChild(row);
      }
    }
  }

  // -------------------------------------------------------------------- update
  update(dt: number): void {
    const tod = this.game.gfx.timeOfDay;
    if (this.prevTod < 6 && tod >= 6 && tod - this.prevTod < 2) {
      this.daySeq++;
      const before = this.policies.length;
      this.policies = this.policies.filter((p) => this.daySeq < p.expiresDay);
      if (this.policies.length !== before) {
        this.save();
        this.game.hud.toast('COVER LAPSED', 'A policy ran out its 3 days');
      }
    }
    this.prevTod = tod;

    const wanted = this.game.wanted?.level ?? 0;
    if (wanted >= 5 && this.prevWanted < 5 && this.policies.length > 0) {
      this.policies = [];
      this.save();
      this.game.hud.toast('COVER LAPSED', 'Cover lapses at 5 stars');
    }
    this.prevWanted = wanted;

    const p = this.game.player;
    if (!p) return;
    if (p.vehicle) this.lastPlayerVehicle = p.vehicle;

    if (this.panel && this.panel.style.display !== 'none') {
      this.refreshT -= dt;
      if (this.refreshT <= 0) { this.refreshT = 1; this.refreshPanel(); }
    }

    if (p.vehicle || this.game.dead) return;
    const dx = p.position.x - PAD_X, dz = p.position.z - PAD_Z;
    if (dx * dx + dz * dz > OFFER_R * OFFER_R) return;
    const interact = (this.game as any).interact;
    if (!interact || typeof interact.offer !== 'function') return;
    interact.offer({ id: 'vehicle-insurance', x: PAD_X, y: 1, z: PAD_Z, r: OFFER_R, priority: 4,
      label: 'Insurance office - cover a stored car', act: () => this.openPanel() });
  }

  debug() {
    const p = this.game.player;
    const nearPad = !!p && Math.hypot(p.position.x - PAD_X, p.position.z - PAD_Z) < 600;
    return {
      active: true,
      visible: nearPad || this.policies.length > 0 || this.claims.length > 0,
      insured: this.policies.length,
      claims: this.claims.length,
      ready: this.claims.filter((c) => !c.insured || this.game.time >= c.readyAt).length,
      excess: this.stats.excess,
      day: this.daySeq,
    };
  }
}

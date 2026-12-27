import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import { PAY } from './Bank';
import { PITCH, ROAD } from '../world/Layout';
import { inst, type InstHandle } from '../render/SharedInst';

interface PhoneRow { t: string; s?: string; c?: string; dim?: boolean; act?: () => void }

type Stage = 'open' | 'targeted' | 'ticketed' | 'tow' | 'locked';

interface Slot {
  veh: Vehicle | null;
  x: number; z: number;
  reason: string;
  stage: Stage;
  lockedUntil: number;
  dist: number;
}

const SLOTS = 3;
const HOLD_S = 1.5;
const WORK_R = 6;          // offer radius around the blip
const FALSE_R = 5;         // car must be within this of the blip or the call is false
const LOCK_S = 60;
const EMERGENCY = new Set(['police', 'ambulance', 'firetruck', 'bus', 'tractor-police', 'garbage-truck']);

export class ParkingEnforcerApp implements System {
  private disposed = false;
  private group = new THREE.Group();
  private ring: InstHandle | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: 0, z: 0, color: '#ffd23f', size: 9 };
  private slots: Slot[] = [];
  private acc = 1;
  private wasOpen = false;
  private opens = 0;
  private tickets = 0;
  private tows = 0;
  private earned = 0;

  constructor(private game: Game) {
    (game as any).parkingEnforcerApp = this;
    this.group.name = 'parking-enforcer';
    game.gfx.scene.add(this.group);
    for (let i = 0; i < SLOTS; i++) this.slots.push({ veh: null, x: 0, z: 0, reason: '', stage: 'open', lockedUntil: 0, dist: 0 });
    try {
      const d = document.createElement('div');
      d.style.cssText = 'font:700 16px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center;display:none';
      this.game.hud.region('bc').appendChild(d);
      this.hud = d;
    } catch { this.hud = null; }
    try { this.ring = inst.add('ring', { x: 0, y: 0.06, z: 0, scale: 2.2, color: 0xffd23f, owner: this.group, visible: false }); } catch { this.ring = null; }
    const phone = (game as any).phone;
    if (phone && typeof phone.registerApp === 'function') {
      try {
        phone.registerApp({ key: 'parking', name: 'PARKING', glyph: 'P', bg: '#8a6d1f', rows: () => this.rows() });
      } catch { /* phone app is optional */ }
    }
  }

  private addHeat(h: number) { try { this.game.wanted?.addHeat?.(h); } catch { /* wanted optional */ } }
  private pay(amount: number, reason: string) { try { this.game.bus.emit('cash', { amount, reason }); } catch { /* bus optional */ } }
  private toast(big: string, small: string) { try { this.game.hud.toast(big, small); } catch { /* hud optional */ } }
  private sound() { try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/select_001.ogg', { volume: 0.5 }); } catch { /* no audio */ } }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private activeSlot(): Slot | null {
    for (const s of this.slots) if (s.stage === 'targeted' || s.stage === 'ticketed' || s.stage === 'tow') return s;
    return null;
  }

  /** Why a parked car counts as illegal: wrong side of the road, over a line, angled, or in a no-standing box. */
  private offence(v: Vehicle, px: number, pz: number): string | null {
    if (v.destroyed || v.driver || v.speed > 0.5 || EMERGENCY.has(v.kind)) return null;
    if (v.health <= 0 || this.game.player.vehicle === v) return null;
    const dxRoad = Math.abs(px - Math.round(px / PITCH) * PITCH);
    const dzRoad = Math.abs(pz - Math.round(pz / PITCH) * PITCH);
    const onRoad = Math.min(dxRoad, dzRoad) <= ROAD / 2 + 1.5;
    if (!onRoad) return null;
    const alongX = dzRoad < dxRoad; // road runs along x when closer to a z = k*PITCH road
    const offset = alongX ? pz - Math.round(pz / PITCH) * PITCH : px - Math.round(px / PITCH) * PITCH;
    const f = v.forward();
    const fAlong = alongX ? f.x : f.z;
    // right-hand side vector = forward x up = (-fz, fx) in (x, z); take its perp component
    const right = alongX ? f.x : -f.z;
    if (Math.abs(fAlong) < 0.55) return 'Angled across the white line';
    if (Math.abs(offset) < 4.5) return 'Over the centre line';
    if (right * offset < 0) return 'Wrong side of the road';
    const along = alongX ? px : pz;
    if (Math.abs(along - Math.round(along / PITCH) * PITCH) < 6) return 'Hanging over a junction box';
    return 'No-standing kerb box';
  }

  private refreshSlots() {
    const pp = this.game.player.position;
    const used = new Set<Vehicle>();
    for (const s of this.slots) if (s.veh && !s.veh.destroyed) used.add(s.veh);
    const illegal: { v: Vehicle; x: number; z: number; reason: string; dist: number }[] = [];
    const parked: { v: Vehicle; x: number; z: number; reason: string; dist: number }[] = [];
    const list = this.game.vehicles ?? [];
    for (const v of list) {
      if (!v || v.destroyed || used.has(v)) continue;
      let x = 0, z = 0;
      try { x = v.position.x; z = v.position.z; } catch { continue; }
      const dist = Math.hypot(x - pp.x, z - pp.z);
      if (dist > 260) continue;
      const reason = this.offence(v, x, z);
      if (!reason) continue;
      const entry = { v, x, z, reason, dist };
      const real = reason === 'Wrong side of the road' || reason === 'Over the centre line' || reason === 'Angled across the white line';
      if (real) illegal.push(entry); else parked.push(entry);
    }
    illegal.sort((a, b) => a.dist - b.dist);
    parked.sort((a, b) => a.dist - b.dist);
    const pool = [...illegal, ...parked];
    for (const s of this.slots) {
      if (s.stage !== 'open') {
        // keep a targeted car current; drop the slot if the car vanished or drove off
        if (s.veh && (!s.veh.destroyed && (this.game.vehicles ?? []).includes(s.veh) && s.veh.speed <= 2)) {
          try { s.x = s.veh.position.x; s.z = s.veh.position.z; } catch { /* stale */ }
          s.dist = Math.hypot(s.x - pp.x, s.z - pp.z);
        } else if (s.stage !== 'locked') {
          s.veh = null; s.stage = 'open';
        }
        continue;
      }
      const next = pool.shift();
      if (!next) { s.veh = null; s.reason = ''; s.dist = 0; continue; }
      s.veh = next.v; s.x = next.x; s.z = next.z; s.reason = next.reason; s.dist = next.dist;
    }
  }

  private setTarget(slot: Slot) {
    if (slot.stage === 'locked' || !slot.veh || slot.veh.destroyed) return;
    slot.stage = 'targeted';
    this.blip.x = slot.x; this.blip.z = slot.z; this.blip.color = '#ffd23f';
    this.toast('PARKING ENFORCER', `${slot.reason} - ${Math.round(slot.dist)} m, go on foot and hold to ticket`);
    this.sound();
  }

  private clearSlot(slot: Slot, msg?: string) {
    slot.veh = null; slot.stage = 'open'; slot.reason = ''; slot.dist = 0;
    if (msg) this.toast('PARKING ENFORCER', msg);
  }

  private falseCall(slot: Slot) {
    slot.veh = null; slot.stage = 'locked'; slot.lockedUntil = this.game.time + LOCK_S; slot.reason = ''; slot.dist = 0;
    this.toast('FALSE CALL', `No car within ${FALSE_R} m - slot locked for ${LOCK_S} s`);
    this.addHeat(10);
  }

  /** Called by the hold offer. Validates the car is still at the blip, then tickets or tows. */
  private work(slot: Slot) {
    if (this.disposed) return;
    const tow = slot.stage === 'tow';
    const veh = slot.veh;
    let bad = !veh || veh.destroyed || !(this.game.vehicles ?? []).includes(veh);
    if (!bad && veh) {
      try {
        const dBlip = Math.hypot(veh.position.x - this.blip.x, veh.position.z - this.blip.z);
        const dPlayer = Math.hypot(veh.position.x - this.game.player.position.x, veh.position.z - this.game.player.position.z);
        if (dBlip > FALSE_R || dPlayer > 7) bad = true;
      } catch { bad = true; }
    }
    if (bad) { this.falseCall(slot); return; }
    if (!tow) {
      slot.stage = 'ticketed';
      this.tickets++; this.earned += PAY.job;
      this.pay(PAY.job, 'parking ticket');
      this.blip.color = '#4dd8ff';
      this.toast('TICKET ISSUED', `+${PAY.job} dollars - tap the slot again to tow it`);
      this.sound();
      return;
    }
    // tow: remove the car, pay the gig, add heat
    const name = veh?.spec?.name ?? veh?.kind ?? 'car';
    if (veh && this.game.player.vehicle !== veh) {
      try { this.game.removeVehicle(veh); } catch { /* already gone */ }
    }
    this.tows++; this.earned += PAY.gig;
    this.pay(PAY.gig, 'parking tow');
    this.addHeat(25);
    this.toast('TOWED', `${name} hauled away - +${PAY.gig} dollars`);
    this.sound();
    slot.veh = null; slot.stage = 'open'; slot.reason = ''; slot.dist = 0;
  }

  private rows(): PhoneRow[] {
    if (this.disposed) return [{ t: 'Enforcer closed', dim: true }];
    const rows: PhoneRow[] = [
      { t: `Shift: ${this.tickets} tickets · ${this.tows} tows`, s: `${this.earned} dollars earned - tap a car, walk there, hold to work`, c: '#ffd23f' },
    ];
    for (let i = 0; i < this.slots.length; i++) {
      const s = this.slots[i];
      const label = `Slot ${i + 1}`;
      if (s.stage === 'locked') {
        rows.push({ t: `${label} - LOCKED`, s: `False call - ${Math.max(0, Math.ceil(s.lockedUntil - this.game.time))} s left`, c: '#ff6b6b', dim: true });
        continue;
      }
      if (!s.veh) {
        rows.push({ t: `${label} - scanning`, s: 'No illegal parker in range yet', c: '#888', dim: true });
        continue;
      }
      const name = s.veh.spec?.name ?? s.veh.kind ?? 'car';
      if (s.stage === 'open') {
        rows.push({ t: `${label} - ${name}`, s: `${s.reason} · ${Math.round(s.dist)} m - tap to drop blip`, c: '#ffd23f', act: () => this.setTarget(s) });
      } else if (s.stage === 'targeted') {
        rows.push({ t: `${label} - BLIP ON`, s: `${s.reason} · ${Math.round(s.dist)} m - hold at the blip to ticket for ${PAY.job} dollars`, c: '#ffd23f', act: () => this.clearSlot(s, 'Blip cleared') });
      } else if (s.stage === 'ticketed') {
        rows.push({ t: `${label} - TICKETED`, s: `${name} · ${Math.round(s.dist)} m - tap again to tow for ${PAY.gig} dollars`, c: '#4dd8ff', act: () => { s.stage = 'tow'; this.blip.color = '#ff6b6b'; this.toast('TOW MODE', 'Hold at the blip to tow it'); } });
      } else if (s.stage === 'tow') {
        rows.push({ t: `${label} - TOW MODE`, s: `${name} · ${Math.round(s.dist)} m - hold at the blip to tow`, c: '#ff6b6b', act: () => { s.stage = 'ticketed'; this.blip.color = '#4dd8ff'; } });
      }
    }
    return rows;
  }

  update(dt: number) {
    if (this.disposed) return;
    const phone = (gamePhone(this.game) as any);
    const open = !!phone?.open && phone?.app === 'parking';
    if (open && !this.wasOpen) this.opens++;
    this.wasOpen = open;

    // 1 Hz rotation + lock expiry
    this.acc += dt;
    if (this.acc >= 1) {
      this.acc = 0;
      for (const s of this.slots) if (s.stage === 'locked' && this.game.time >= s.lockedUntil) { s.stage = 'open'; s.veh = null; }
      this.refreshSlots();
    }

    const slot = this.activeSlot();
    if (!slot || !slot.veh) {
      if (this.ring) this.ring.setVisible(false);
      this.setHud('');
      return;
    }
    try { slot.x = slot.veh.position.x; slot.z = slot.veh.position.z; } catch { /* stale car handled at 1 Hz */ }
    this.blip.x = slot.x; this.blip.z = slot.z;
    this.blip.color = slot.stage === 'tow' ? '#ff6b6b' : slot.stage === 'ticketed' ? '#4dd8ff' : '#ffd23f';
    this.game.frameBlips.push(this.blip);
    if (this.ring) {
      this.ring.set(slot.x, 0.06, slot.z, slot.stage === 'tow' ? 2.8 : 2.2);
      this.ring.setColor(slot.stage === 'tow' ? 0xff6b6b : slot.stage === 'ticketed' ? 0x4dd8ff : 0xffd23f);
      this.ring.setVisible(true);
    }
    const pp = this.game.player.position;
    const dist = Math.hypot(slot.x - pp.x, slot.z - pp.z);
    const onFoot = !this.game.player.vehicle && !this.game.dead;
    if (slot.stage === 'targeted') {
      this.setHud(onFoot ? `ENFORCER - ticket the ${slot.veh.spec?.name ?? 'car'} - ${Math.round(dist)} m` : 'ENFORCER - get out of the vehicle first');
    } else if (slot.stage === 'ticketed') {
      this.setHud('ENFORCER - ticketed - open PARKING again to tow it');
    } else {
      this.setHud(onFoot ? `ENFORCER - tow the ${slot.veh.spec?.name ?? 'car'} - ${Math.round(dist)} m` : 'ENFORCER - get out of the vehicle first');
    }
    if (onFoot && dist <= WORK_R) {
      (this.game as any).interact?.offer({
        id: 'parking-enforcer-work',
        x: slot.x, y: 1, z: slot.z, r: WORK_R, priority: 4, hold: HOLD_S,
        label: slot.stage === 'tow'
          ? `Hold to tow - +${PAY.gig} dollars (heat +25)`
          : `Hold to ticket - +${PAY.job} dollars`,
        act: () => this.work(slot),
      });
    }
  }

  busy(): boolean { return this.activeSlot() !== null; }

  debug() {
    return {
      active: this.activeSlot() !== null || this.slots.some((s) => s.veh),
      visible: this.wasOpen || this.activeSlot() !== null,
      opens: this.opens,
      tickets: this.tickets,
      tows: this.tows,
      earned: this.earned,
      slots: this.slots.map((s) => ({ stage: s.stage, reason: s.reason, dist: Math.round(s.dist) })),
      blip: this.activeSlot() !== null,
    };
  }

  dispose() {
    this.disposed = true;
    if (this.ring) { try { this.ring.remove(); } catch { /* already gone */ } this.ring = null; }
    this.hud?.remove(); this.hud = null;
    try { this.game.gfx.scene.remove(this.group); } catch { /* scene gone */ }
    for (const s of this.slots) { s.veh = null; s.stage = 'open'; }
    delete (this.game as any).parkingEnforcerApp;
  }
}

function gamePhone(g: Game): any { return (g as any).phone; }

import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';
import { props } from '../render/PropKit';

/**
 * S1290 Heat Launder Front - wash the stars out through the shop.
 *
   * A laundromat front at (-136, -176), open 09:00-21:00, on foot. Phone app
 * FRONT WASH (and the counter offer): spend 40 dollars to queue a 90-second
 * wash cycle that drains 20 heat when it finishes, hands-free, up to 3
 * cycles deep, only while at least 1 star is showing. Each cycle rolls a 25%
 * audit: the cycle freezes for 12 s, +25 heat, 20 dollars. A finished cycle
 * that takes the player to zero stars pays PAY.gig once per in-game day.
 * One merged counter mesh, one phone app, 1 Hz logic, no per-frame work
 * while idle. wanted access is via ?. so a missing Wanted is survivable.
 */

const CX = -136, CZ = -176; // pavement of z=-164: 12 m off the street, lanes free
const OPEN_H = 9, CLOSE_H = 21;
const COST = 40, AUDIT_COST = 20, CYCLE_S = 90, DRAIN = 20;
const AUDIT_HEAT = 25, AUDIT_CHANCE = 0.25, AUDIT_HOLD_S = 12;
const MAX_QUEUE = 3, NEAR_M = 300, OFFER_M = 6;
const DAY_H = 6; // new in-game day rolls at 06:00 (game.time guard, R14)

interface PhoneRow { t: string; s?: string; c?: string; dim?: boolean; act?: () => void }
interface Cycle { remaining: number; frozenLeft: number; audited: boolean }

export class HeatLaunderFront implements System {
  static anchor = { x: CX, z: CZ, r: 120 };

  private group = new THREE.Group();
  private disposed = false;
  private ring: InstHandle | null = null;
  private blip: Blip = { x: CX, z: CZ, color: '#57d8ff', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private geos: THREE.BufferGeometry[] = [];
  private signMat: THREE.Material | null = null;
  private signColor = -1;

  private active: Cycle | null = null;
  private queue = 0;
  private stopped = false;
  private acc = 1; // first tick at once
  private prevH = -1;
  private lastDayReset = -1e9;
  private gigPaidToday = false;
  private washes = 0;
  private audits = 0;
  private wasOpenPhone = false;
  private lastRingColor = -1;

  constructor(private game: Game) {
    (game as any).heatLaunderFront = this;
    this.group.name = 'heat-launder-front';
    this.game.gfx.scene.add(this.group);
    this.build();
    try {
      this.ring = inst.add('ring', { x: CX, y: 0.05, z: CZ, scale: 2.2, color: 0x57d8ff, owner: this.group });
    } catch { this.ring = null; }
    try {
      const d = document.createElement('div');
      d.style.cssText = 'font:700 16px Rajdhani,sans-serif;color:#7de8ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center;display:none';
      this.game.hud.region('bc').appendChild(d);
      this.hud = d;
    } catch { this.hud = null; }
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') {
        phone.registerApp({ key: 'frontwash', name: 'FRONT WASH', glyph: 'W', bg: '#0e5f7a', rows: () => this.rows() });
      }
    } catch { /* phone app is optional */ }
  }

  private build(): void {
    const parts: THREE.BufferGeometry[] = [];
    const add = (w: number, h: number, d: number, x: number, y: number, z: number, rx = 0) => {
      const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
      if (rx) g.rotateX(rx);
      g.translate(x, y, z);
      parts.push(g);
    };
    add(4.6, 1.1, 1.3, CX, 0.55, CZ); // counter
    add(4.6, 3.4, 0.35, CX, 1.7, CZ - 1.1); // back wall / shop front
    add(5.4, 0.18, 1.9, CX, 3.45, CZ - 0.6, -0.28); // awning
    add(1.2, 1.2, 1.2, CX - 3.4, 0.6, CZ + 0.4); // crate stack
    add(0.9, 0.9, 0.9, CX - 3.4, 1.65, CZ + 0.4);
    add(1.1, 1.5, 1.1, CX + 3.4, 0.75, CZ + 0.3); // wash drum
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      this.geos.push(geo);
      const mesh = new THREE.Mesh(geo, mats.std({ color: 0x3d6b7d, roughness: 0.75 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    props.add(this.group, 'neon', { x: CX, y: 2.55, z: CZ - 0.9, text: 'FRONT WASH', color: 0x57d8ff });
    props.add(this.group, 'lamp', { x: CX + 4.2, z: CZ + 0.6, color: 0x7de8ff });
    props.add(this.group, 'crates', { x: CX - 4.2, z: CZ + 0.6, color: 0x3d6b7d });
  }

  private wanted(): { level: number; heat: number; addHeat?: (h: number) => void } | undefined {
    const w = (this.game as any).wanted;
    return w && typeof w.level === 'number' && typeof w.heat === 'number' ? w : undefined;
  }
  private level(): number { return this.wanted()?.level ?? 0; }
  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= OPEN_H && h < CLOSE_H; }
  private totalPending(): number { return (this.active ? 1 : 0) + this.queue; }
  private busy(): boolean { return this.active !== null; }
  private snd(path: string, vol = 0.5): void {
    try { (this.game as any).audio?.play(path, { volume: vol }); } catch { /* audio optional */ }
  }
  private setHud(s: string): void {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private signState(): number {
    if (this.active && this.active.frozenLeft > 0) return 0xff4444;
    if (this.active) return 0xffb02e;
    if (this.queue > 0) return 0x9be15d;
    return this.open() ? 0x57d8ff : 0x445566;
  }
  private paintSign(): void {
    const c = this.signState();
    if (c === this.signColor) return;
    this.signColor = c;
    if (this.lastRingColor !== c) {
      this.lastRingColor = c;
      try { this.ring?.setColor(c); } catch { /* marker optional */ }
    }
  }

  stop(): void {
    if (!this.active && this.queue <= 0) return;
    this.stopped = true;
    this.active = null;
    this.queue = 0;
    this.setHud('');
    this.paintSign();
  }

  private buyCycle(): void {
    if (this.disposed) return;
    if (!this.open()) { this.game.hud.toast('FRONT WASH CLOSED', `open ${OPEN_H}:00-${CLOSE_H}:00`); this.snd('/assets/audio/kenney-interface-sounds/error_001.ogg'); return; }
    const w = this.wanted();
    if (!w || this.level() <= 0) { this.game.hud.toast('NO HEAT TO WASH', 'you need at least 1 star showing'); this.snd('/assets/audio/kenney-interface-sounds/error_001.ogg'); return; }
    if (this.totalPending() >= MAX_QUEUE) { this.game.hud.toast('WASH QUEUE FULL', `max ${MAX_QUEUE} cycles deep`); this.snd('/assets/audio/kenney-interface-sounds/error_001.ogg'); return; }
    if (this.game.player.cash < COST) { this.game.hud.toast('SHORT ON CASH', `${COST} dollars needed`); this.snd('/assets/audio/kenney-interface-sounds/error_001.ogg'); return; }
    this.stopped = false;
    this.game.bus.emit('cash', { amount: -COST, reason: 'front wash cycle' });
    if (this.active) this.queue++;
    else this.startCycle();
    this.snd('/assets/audio/kenney-interface-sounds/select_001.ogg');
    this.game.hud.toast('WASH QUEUED', `${COST} dollars - ${this.totalPending()} of ${MAX_QUEUE} in line, ${CYCLE_S} s each`);
  }

  private startCycle(): void {
    this.active = { remaining: CYCLE_S, frozenLeft: 0, audited: false };
    if (Math.random() < AUDIT_CHANCE) this.triggerAudit();
  }

  private triggerAudit(): void {
    if (!this.active || this.active.audited) return;
    this.active.audited = true;
    this.active.frozenLeft = AUDIT_HOLD_S;
    this.audits++;
    const w = this.wanted();
    if (w && typeof w.addHeat === 'function') w.addHeat(AUDIT_HEAT);
    if (this.game.player.cash >= AUDIT_COST) {
      this.game.bus.emit('cash', { amount: -AUDIT_COST, reason: 'front wash audit fee' });
      this.game.hud.toast('AUDIT!', `+${AUDIT_HEAT} heat, ${AUDIT_COST} dollars - cycle frozen ${AUDIT_HOLD_S} s`);
    } else {
      this.game.hud.toast('AUDIT!', `+${AUDIT_HEAT} heat - cycle frozen ${AUDIT_HOLD_S} s, fee waived (broke)`);
    }
    this.snd('/assets/audio/kenney-interface-sounds/error_001.ogg', 0.6);
  }

  private finishCycle(): void {
    const w = this.wanted();
    const heatBefore = w?.heat ?? 0;
    if (w && typeof w.addHeat === 'function' && heatBefore > 0) w.addHeat(-Math.min(DRAIN, heatBefore));
    this.washes++;
    if (heatBefore > 0 && this.level() <= 0) {
      this.game.hud.toast('CLEAN', `wash drained ${Math.min(DRAIN, heatBefore)} heat - all stars out`);
      if (!this.gigPaidToday) {
        this.gigPaidToday = true;
        this.game.bus.emit('cash', { amount: PAY.gig, reason: 'front wash clean' });
        this.game.hud.toast('CLEAN PAY', `+${PAY.gig} dollars - front bonus, once a day`);
      }
      this.snd('/assets/audio/kenney-interface-sounds/success_001.ogg', 0.6);
    } else {
      this.game.hud.toast('WASH DONE', `${Math.min(DRAIN, heatBefore)} heat drained - ${'★'.repeat(Math.max(0, this.level())) || 'clean'} still showing`);
      this.snd('/assets/audio/kenney-interface-sounds/success_001.ogg', 0.5);
    }
    this.active = null;
  }

  private refundQueue(): void {
    if (this.queue <= 0) return;
    const n = this.queue;
    this.queue = 0;
    this.game.bus.emit('cash', { amount: COST * n, reason: 'front wash queue refund' });
    this.game.hud.toast('QUEUE REFUNDED', `${n} cycle${n > 1 ? 's' : ''} - ${COST * n} dollars back (no stars)`);
  }

  private cancelQueue(): void {
    if (this.queue <= 0) { this.game.hud.toast('QUEUE EMPTY', 'no queued cycles to cancel'); return; }
    this.refundQueue();
    this.snd('/assets/audio/kenney-interface-sounds/select_001.ogg');
  }

  private tick(): void {
    // Day roll at 06:00 forward only, game.time guard so showreel jumps are not a new day (R14).
    const h = this.game.gfx.timeOfDay;
    if (this.prevH >= 0 && this.prevH < DAY_H && h >= DAY_H && this.game.time - this.lastDayReset > 300) {
      this.lastDayReset = this.game.time;
      this.gigPaidToday = false;
    }
    this.prevH = h;

    if (!this.active) {
      if (this.queue > 0) {
        if (this.level() <= 0) this.refundQueue();
        else { this.queue--; this.startCycle(); }
      }
    } else if (this.active.frozenLeft > 0) {
      this.active.frozenLeft--;
    } else {
      this.active.remaining--;
      if (this.active.remaining <= 0) {
        this.finishCycle();
        if (!this.active && this.queue > 0) {
          if (this.level() <= 0) this.refundQueue();
          else { this.queue--; this.startCycle(); }
        }
      }
    }
    this.paintSign();
    this.refreshHud();
  }

  private refreshHud(): void {
    if (this.stopped && !this.active && this.queue <= 0) { this.setHud(''); return; }
    if (!this.busy() && this.queue <= 0 && this.level() <= 0) { this.setHud(''); return; }
    if (this.active && this.active.frozenLeft > 0) {
      this.setHud(`FRONT WASH AUDIT - frozen ${this.active.frozenLeft} s - ${this.queue} queued`);
      return;
    }
    if (this.active) {
      const pct = Math.round((1 - this.active.remaining / CYCLE_S) * 100);
      this.setHud(`FRONT WASH - ${this.active.remaining} s left (${pct}%) - ${'★'.repeat(Math.max(0, this.level())) || 'clean'} - ${this.queue} queued`);
      return;
    }
    this.setHud(`FRONT WASH - ${this.queue} queued, next starts soon - ${'★'.repeat(Math.max(0, this.level()))}`);
  }

  private rows(): PhoneRow[] {
    if (this.disposed) return [{ t: 'Front Wash closed', dim: true }];
    const rows: PhoneRow[] = [];
    const lvl = this.level();
    rows.push({
      t: lvl > 0 ? `${'★'.repeat(lvl)} Wanted - heat ${this.wanted()?.heat ?? 0}` : 'Clean - no heat',
      s: this.open() ? `open ${OPEN_H}:00-${CLOSE_H}:00` : `closed - open ${OPEN_H}:00-${CLOSE_H}:00`,
      c: lvl > 0 ? '#ff6b6b' : '#57d8ff',
    });
    if (this.active) {
      rows.push({
        t: this.active.frozenLeft > 0 ? `AUDIT - frozen ${this.active.frozenLeft} s` : `Washing - ${this.active.remaining} s left`,
        s: `drains ${DRAIN} heat on finish - ${this.queue} queued`,
        c: this.active.frozenLeft > 0 ? '#ff5555' : '#ffb02e',
      });
    } else {
      rows.push({ t: `Queue - ${this.queue} of ${MAX_QUEUE}`, s: this.queue > 0 ? 'next cycle starts hands-free' : 'no cycles running', c: '#9be15d' });
    }
    rows.push({
      t: `Start a wash - ${COST} dollars`,
      s: lvl <= 0 ? 'needs at least 1 star' : !this.open() ? `closed - open ${OPEN_H}:00-${CLOSE_H}:00` : `${CYCLE_S} s, drains ${DRAIN} heat, 25% audit risk`,
      c: '#57d8ff', dim: lvl <= 0 || !this.open() || this.totalPending() >= MAX_QUEUE,
      act: () => this.buyCycle(),
    });
    rows.push({
      t: 'Cancel queued cycles',
      s: this.queue > 0 ? `refund ${COST * this.queue} dollars` : 'nothing queued',
      c: '#ffd166', dim: this.queue <= 0,
      act: () => this.cancelQueue(),
    });
    rows.push({ t: 'Go to the shop', s: `${CX}, ${CZ} - counter, on foot`, c: '#ffd23f', act: () => {
      this.blip.x = CX; this.blip.z = CZ;
      this.game.hud.toast('FRONT WASH', `head to ${CX}, ${CZ}`);
    } });
    rows.push({ t: 'House rules', s: `audit: +${AUDIT_HEAT} heat, ${AUDIT_COST} dollars, freeze ${AUDIT_HOLD_S} s - clean bonus ${PAY.gig} dollars once a day`, dim: true });
    return rows;
  }

  update(dt: number): void {
    if (this.disposed) return;
    const phone = (this.game as any).phone;
    const phoneOpen = !!phone?.open && phone?.app === 'frontwash';
    if (phoneOpen && !this.wasOpenPhone) this.paintSign();
    this.wasOpenPhone = phoneOpen;

    this.acc += dt;
    if (this.acc >= 1) { this.acc = 0; this.tick(); }

    const cam = this.game.gfx.camera.position;
    const near = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < NEAR_M * NEAR_M;
    this.group.visible = near;
    if (!near) return;

    if (this.busy() || this.queue > 0) {
      this.blip.x = CX; this.blip.z = CZ;
      this.game.frameBlips.push(this.blip);
    }

    const p = this.game.player.position;
    if (!this.game.player.vehicle && !this.game.dead && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < OFFER_M * OFFER_M) {
      (this.game as any).interact?.offer({
        id: 'front-wash-counter', x: CX, y: 1, z: CZ, r: OFFER_M, priority: 3,
        label: this.active ? `Front wash - ${this.active.remaining} s left` : `Start a wash - ${COST} dollars`,
        act: () => this.buyCycle(),
      });
    }
  }

  debug() {
    return {
      active: this.busy(),
      visible: this.group.visible || this.wasOpenPhone,
      queue: this.queue,
      pending: this.totalPending(),
      remaining: this.active?.remaining ?? 0,
      frozen: this.active?.frozenLeft ?? 0,
      audited: this.active?.audited ?? false,
      level: this.level(),
      heat: this.wanted()?.heat ?? 0,
      open: this.open(),
      washes: this.washes,
      audits: this.audits,
      gigPaidToday: this.gigPaidToday,
    };
  }

  dispose(): void {
    this.disposed = true;
    this.active = null;
    this.queue = 0;
    this.game.gfx.scene.remove(this.group);
    for (const g of this.geos) g.dispose();
    this.geos.length = 0;
    if (this.signMat) { this.signMat.dispose(); this.signMat = null; }
    try { this.ring?.remove(); } catch { /* marker optional */ }
    this.ring = null;
    this.hud?.remove();
    this.hud = null;
    delete (this.game as any).heatLaunderFront;
  }
}

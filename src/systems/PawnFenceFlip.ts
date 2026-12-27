import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';

const CX = 123, CZ = 95;          // pawn shop on the pavement, 13 m south of street z=82 (no RoomPawnShop feature exists)
const NEAR = 260;                 // metres: beyond this update() returns at once
const OPEN_H = 9, CLOSE_H = 21;   // shop hours
const TRACE_CHANCE = 0.3;          // per sale
const TRACE_S = 90;               // seconds to clear the district
const CLEAR_M = 55;               // metres from the shop = out of the district
const HOLD_S = 1;

interface LotDef { id: string; name: string; pay: number; emoji: string }
type LotState = 'in' | 'fenced' | 'lost';

const LOTS: LotDef[] = [
  { id: 'watch', name: 'Stolen watch', pay: PAY.petty, emoji: '⌚' },
  { id: 'guitar', name: 'Stolen guitar', pay: PAY.petty * 2, emoji: '🎸' },
  { id: 'chain', name: 'Gold chain', pay: PAY.petty * 3, emoji: '⛓️' },
];

/** S907 Pawn Fence Flip - fence 3 stolen lots at the counter (hold 1 s each),
 *  bank a PAY.petty bonus for all 3. A traced lot (30% per sale) brings a cop car:
 *  leave the district (55 m) in 90 s or lose the lot and take half a star. */
export class PawnFenceFlip implements System {
  static anchor = { x: CX, z: CZ, r: 50 };
  private group = new THREE.Group();
  private disposed = false;
  private geos: THREE.BufferGeometry[] = [];
  private signMat = mats.unique({ color: 0x1a1206, emissive: 0xffc93c, emissiveIntensity: 1.2 });
  private ring: InstHandle;
  private lotMarks: InstHandle[] = [];
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 9 };
  private states: LotState[] = LOTS.map(() => 'in');
  private fenced = 0;
  private traced = false;
  private traceLeft = 0;
  private tracedLot = -1;
  private tracedPay = 0;
  private cop: import('../entities/Vehicle').Vehicle | null = null;
  private restockAt = -1;
  private phoneOpen = false;
  private missionStarted = false;
  private acc = 0;

  constructor(private game: Game) {
    (game as any).pawnFenceFlip = this;
    this.group.name = 'pawn-fence-flip';
    this.game.gfx.scene.add(this.group);
    this.build();
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ + 1.5, scale: 3.2, color: 0xffd23f, owner: this.group });
    LOTS.forEach((_, i) => {
      this.lotMarks.push(inst.add('box', { x: CX - 1.6 + i * 1.6, y: 1.35, z: CZ + 1, sx: 0.4, sy: 0.4, sz: 0.4, color: 0xffd23f, owner: this.group }));
    });
    try {
      const d = document.createElement('div');
      d.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center;display:none';
      this.game.hud.region('bc').appendChild(d);
      this.hud = d;
    } catch { this.hud = null; }
    const phone = (game as any).phone;
    if (phone && typeof phone.registerApp === 'function') {
      try {
        // rows delegate to the live instance: registerApp dedupes by key, so a
        // streamed-out then back-in feature must not keep a dead closure.
        phone.registerApp({
          key: 'pawn-fence', name: 'PAWN FENCE', glyph: '💰', bg: '#7a5a16',
          rows: () => (game as any).pawnFenceFlip?.rows?.() ?? [{ t: 'Pawn shop closed', dim: true }],
        });
      } catch { /* phone app is optional */ }
    }
  }

  private isOpen(): boolean { const h = this.game.gfx.timeOfDay; return h >= OPEN_H && h < CLOSE_H; }
  private nearCounter(m = 6): boolean {
    const p = this.game.player.position;
    return Math.abs(p.x - CX) < m && Math.abs(p.z - (CZ + 1)) < m;
  }

  private build() {
    const parts: { g: THREE.BufferGeometry; c: number }[] = [];
    const box = (x: number, y: number, z: number, sx: number, sy: number, sz: number, c: number) => {
      const g = new THREE.BoxGeometry(sx, sy, sz).toNonIndexed();
      g.translate(x, y, z); parts.push({ g, c });
    };
    // storefront: back wall, side walls, awning, counter, shelves, pedestals
    box(CX, 2.2, CZ - 1.6, 9, 4.4, 0.4, 0x6b4a2e);       // back wall
    box(CX - 4.5, 2.2, CZ + 0.6, 0.4, 4.4, 4.6, 0x5a3d26);
    box(CX + 4.5, 2.2, CZ + 0.6, 0.4, 4.4, 4.6, 0x5a3d26);
    box(CX, 4.6, CZ + 0.6, 9.6, 0.3, 5, 0x2e2013);       // roof slab
    box(CX, 3.9, CZ + 2.4, 9.6, 0.25, 1.4, 0xc0392b);    // awning
    box(CX, 1.05, CZ + 1, 6.4, 0.9, 1.1, 0x8a6a3a);      // counter
    box(CX, 0.55, CZ + 1.9, 6.4, 0.1, 0.5, 0x4a351e);    // counter front lip
    for (const sx of [-2.6, 2.6]) {                      // shelves
      box(CX + sx, 2.0, CZ - 1.25, 2.2, 0.12, 0.5, 0x4a351e);
      box(CX + sx, 2.9, CZ - 1.25, 2.2, 0.12, 0.5, 0x4a351e);
      box(CX + sx - 0.7, 2.35, CZ - 1.25, 0.5, 0.35, 0.35, 0xd8c9a3);
      box(CX + sx + 0.7, 3.2, CZ - 1.25, 0.45, 0.3, 0.35, 0x7fb3d5);
    }
    // lot pedestals + icons on the counter (watch / guitar / chain)
    for (let i = 0; i < 3; i++) box(CX - 1.6 + i * 1.6, 1.08, CZ + 1, 0.55, 0.06, 0.55, 0x222222);
    const watch = new THREE.CylinderGeometry(0.22, 0.22, 0.08, 14).toNonIndexed();
    watch.rotateX(Math.PI / 2); watch.translate(CX - 1.6, 1.32, CZ + 1); parts.push({ g: watch, c: 0xffd700 });
    box(CX - 0.8, 1.32, CZ + 1, 0.45, 0.28, 0.07, 0x8a5a2a);        // guitar body
    box(CX - 0.8, 1.55, CZ + 1, 0.08, 0.45, 0.06, 0x5a3a1a);        // guitar neck
    const chain = new THREE.TorusGeometry(0.2, 0.05, 8, 18).toNonIndexed();
    chain.translate(CX + 0.8, 1.35, CZ + 1); parts.push({ g: chain, c: 0xffd700 });
    const geos: THREE.BufferGeometry[] = [];
    for (const { g, c } of parts) {
      const col = new THREE.Color(c);
      const n = g.attributes.position.count;
      const arr = new Float32Array(n * 3);
      for (let i = 0; i < n; i++) { arr[i * 3] = col.r; arr[i * 3 + 1] = col.g; arr[i * 3 + 2] = col.b; }
      g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
      geos.push(g); this.geos.push(g);
    }
    const merged = mergeGeometries(geos, false);
    geos.forEach((g) => g.dispose()); this.geos.length = 0;
    if (!merged) return;
    this.geos.push(merged);
    const mesh = new THREE.Mesh(merged, mats.std({ vertexColors: true, roughness: 0.85 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
    // glowing PAWN sign (separate so its emissive can pulse)
    const sign = new THREE.Mesh(new THREE.BoxGeometry(4.6, 0.9, 0.18), this.signMat);
    sign.position.set(CX, 3.9, CZ + 2.9); sign.castShadow = false;
    this.group.add(sign); this.geos.push(sign.geometry);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private fenceLot(i: number) {
    if (this.disposed || this.states[i] !== 'in' || !this.isOpen()) return;
    if (this.traced) { this.game.hud.toast('TRACED', 'Clear the district first'); return; }
    if (!this.nearCounter()) { this.game.hud.toast('PAWN FENCE', 'Hold at the counter to fence this lot'); return; }
    const lot = LOTS[i];
    this.states[i] = 'fenced'; this.fenced++;
    this.game.bus.emit('cash', { amount: lot.pay, reason: `pawn fence: ${lot.name}` });
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/select_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
    if (!this.missionStarted) {
      this.missionStarted = true;
      this.game.bus.emit('mission', { kind: 'start', id: 'pawn-fence-flip', text: 'Fence the stolen lots' });
    }
    if (this.fenced >= LOTS.length) {
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'pawn fence: full house bonus' });
      this.game.hud.toast('FULL HOUSE', `All 3 fenced - +${PAY.petty} dollars bonus`);
      this.game.bus.emit('mission', { kind: 'pass', id: 'pawn-fence-flip' });
      this.missionStarted = false;
      this.restockAt = this.game.time + 120;
    } else {
      this.game.hud.toast('FENCED', `${lot.emoji} ${lot.name} - +${lot.pay} dollars`);
    }
    if (Math.random() < TRACE_CHANCE) this.startTrace(i, lot.pay);
  }

  private startTrace(i: number, pay: number) {
    this.traced = true; this.traceLeft = TRACE_S; this.tracedLot = i; this.tracedPay = pay;
    this.game.hud.toast('TRACED LOT!', 'Cop car inbound - clear the district in 90 s');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.6, position: new THREE.Vector3(CX, 1, CZ) });
    try {
      const v = this.game.spawnVehicle('police', new THREE.Vector3(CX + 16, 0.9, CZ + 12), -0.6);
      v.input.handbrake = true; this.cop = v;
    } catch { this.cop = null; }
  }

  private endTrace(ok: boolean) {
    const pay = this.tracedPay, i = this.tracedLot;
    this.traced = false; this.traceLeft = 0;
    if (this.cop && !this.cop.destroyed && this.game.player.vehicle !== this.cop) { try { this.game.removeVehicle(this.cop); } catch { /* already gone */ } }
    this.cop = null;
    if (ok) {
      this.game.hud.toast('CLEAN GETAWAY', 'Out of the district - lot kept');
      return;
    }
    // busted: claw the payout back, the lot is confiscated, half a star of heat
    this.game.bus.emit('cash', { amount: -pay, reason: 'pawn fence: traced lot confiscated' });
    this.states[i] = 'lost';
    this.game.wanted.addHeat(50);
    this.game.hud.toast('BUSTED', `Traced lot lost - ${pay} dollars clawed back, heat up`);
    this.game.bus.emit('mission', { kind: 'fail', id: 'pawn-fence-flip' });
    this.missionStarted = false;
    if (this.states.every((s) => s !== 'in')) this.restockAt = this.game.time + 120;
  }

  rows(): { t: string; s?: string; c?: string; dim?: boolean; act?: () => void }[] {
    if (this.disposed) return [{ t: 'Pawn shop closed', dim: true }];
    const open = this.isOpen();
    const out: { t: string; s?: string; c?: string; dim?: boolean; act?: () => void }[] = [
      { t: open ? 'PAWN SHOP OPEN 09:00-21:00' : 'PAWN SHOP CLOSED 09:00-21:00', s: this.traced ? `TRACED - ${Math.ceil(this.traceLeft)} s to clear the district` : `${this.fenced} of ${LOTS.length} lots fenced`, c: this.traced ? '#ff5555' : '#ffd23f' },
    ];
    LOTS.forEach((lot, i) => {
      const st = this.states[i];
      out.push({
        t: `${lot.emoji} ${lot.name}`,
        s: st === 'in' ? `${lot.pay} dollars · ${open ? 'hold 1 s at the counter' : 'opens 09:00'}` : st === 'fenced' ? 'fenced' : 'confiscated',
        c: st === 'in' ? '#ffd23f' : '#9aa3ad', dim: st !== 'in',
        act: () => { if (st === 'in' && open && this.nearCounter()) this.fenceLot(i); else if (st === 'in') this.game.hud.toast('PAWN FENCE', 'Go to the counter at the pawn shop'); },
      });
    });
    out.push({ t: 'Full house bonus', s: `Fence all ${LOTS.length} lots for +${PAY.petty} dollars`, dim: true });
    return out;
  }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    this.phoneOpen = !!(this.game as any).phone?.open && (this.game as any).phone?.app === 'pawn-fence';
    if (!near && !this.traced && !this.phoneOpen) { this.setHud(''); return; }

    this.acc += dt;
    if (this.acc >= 1) {
      this.acc = 0;
      if (this.restockAt > 0 && this.game.time >= this.restockAt) {
        this.states = LOTS.map(() => 'in'); this.fenced = 0; this.restockAt = -1;
        this.game.hud.toast('NEW LOOT', 'Fresh stolen goods at the pawn shop');
      }
    }

    // sign pulse + lot markers + ring state
    this.signMat.emissiveIntensity = this.isOpen() ? 1.1 + Math.sin(this.game.time * 3) * 0.4 : 0.15;
    this.lotMarks.forEach((h, i) => h.setVisible(this.states[i] === 'in'));
    const pulse = this.traced ? 3.2 + Math.sin(this.game.time * 8) * 0.5 : 3.2;
    this.ring.set(CX, 0.06, CZ + 1.5, pulse);
    this.ring.setColor(this.traced ? 0xff4444 : this.fenced >= LOTS.length ? 0x3cdc5a : 0xffd23f);

    // traced timer: clear the district (55 m) before it runs out
    if (this.traced) {
      this.traceLeft -= dt;
      const p = this.game.player.position;
      if (Math.hypot(p.x - CX, p.z - CZ) > CLEAR_M) { this.endTrace(true); }
      else if (this.traceLeft <= 0) { this.endTrace(false); }
    }

    // blip: traced cop car / shop while traced, else the shop for a player out of range
    if (this.traced) {
      this.blip.x = CX + CLEAR_M + 7; this.blip.z = CZ; // the way out: along the pavement, out of the district
      this.blip.color = '#3cdc5a';
      this.game.frameBlips.push(this.blip);
    } else if (this.isOpen() && this.states.some((s) => s === 'in') && dx * dx + dz * dz > 60 * 60) {
      this.blip.x = CX; this.blip.z = CZ; this.blip.color = '#ffd23f';
      this.game.frameBlips.push(this.blip);
    }

    // HUD: only while traced or standing at the counter
    if (this.traced) {
      this.setHud(`TRACED - clear the district (${CLEAR_M} m) · ${Math.max(0, Math.ceil(this.traceLeft))} s left`);
    } else if (this.nearCounter() && !this.game.player.vehicle && !this.game.dead) {
      const next = LOTS.findIndex((_, i) => this.states[i] === 'in');
      this.setHud(!this.isOpen() ? 'PAWN SHOP CLOSED 09:00-21:00' : next >= 0 ? `FENCE ${LOTS[next].name.toUpperCase()} - ${LOTS[next].pay} dollars` : this.fenced >= LOTS.length ? 'ALL LOTS FENCED - NEW LOOT SOON' : 'NOTHING LEFT TO FENCE');
    } else this.setHud('');

    // hold-to-fence offer at the counter, one per remaining lot
    if (this.isOpen() && !this.traced && !this.game.player.vehicle && !this.game.dead && !this.phoneOpen) {
      const p = this.game.player.position;
      if ((p.x - CX) ** 2 + (p.z - (CZ + 1)) ** 2 < 36) {
        LOTS.forEach((lot, i) => {
          if (this.states[i] !== 'in') return;
          (this.game as any).interact?.offer({
            id: `pawn-fence-${lot.id}`, x: CX, y: 1, z: CZ + 1, r: 4, priority: 4, hold: HOLD_S,
            label: `Fence ${lot.name} - ${lot.pay} dollars`,
            act: () => this.fenceLot(i),
          });
        });
      }
    }
  }

  busy(): boolean { return this.traced; }

  debug() {
    return {
      active: this.traced || this.states.some((s) => s === 'in'),
      visible: this.group.visible || this.phoneOpen,
      traced: this.traced, traceLeft: Math.max(0, this.traceLeft),
      fenced: this.fenced, open: this.isOpen(), cop: !!this.cop, phoneOpen: this.phoneOpen,
    };
  }

  dispose() {
    this.disposed = true;
    if (this.cop && !this.cop.destroyed && this.game.player.vehicle !== this.cop) { try { this.game.removeVehicle(this.cop); } catch { /* already gone */ } }
    this.cop = null;
    this.game.gfx.scene.remove(this.group);
    for (const g of this.geos) g.dispose();
    this.signMat.dispose();
    this.ring.remove();
    for (const h of this.lotMarks) h.remove();
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).pawnFenceFlip;
  }
}

import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';

const CX = -390, CZ = -99;
const NEAR = 260;
const OPEN_H = 20; // 20:00-24:00
const HOLD_S = 1;
const COOLDOWN_S = 20;

interface LotDef { kind: string; name: string; color: number }
interface LotState { rival: number; cooldownAt: number; lastResult: string }

const LOTS: LotDef[] = [
  { kind: 'race', name: 'Meteor R1', color: 0x22d3ee },
  { kind: 'race-future', name: 'Photon X', color: 0xb388ff },
  { kind: 'suv-luxury', name: 'Aurelian', color: 0xffd23f },
];
const BID_TIERS = [PAY.petty, PAY.job, PAY.job + 60, PAY.gig - 60, PAY.gig];
const SPOTS: [number, number, number][] = [
  [CX + 7, CZ + 7, Math.PI / 2], [CX + 7, CZ - 7, Math.PI / 2],
  [CX - 7, CZ + 7, Math.PI / 2], [CX - 7, CZ - 7, Math.PI / 2],
  [CX, CZ + 11, 0], [CX, CZ - 11, 0],
];

export class UndergroundCarAuction implements System {
  static anchor = { x: CX, z: CZ, r: 60 };
  private group = new THREE.Group();
  private disposed = false;
  private geos: THREE.BufferGeometry[] = [];
  private signMat = mats.unique({ color: 0x140a06, emissive: 0xff8c1a, emissiveIntensity: 1.2 });
  private ring: InstHandle;
  private pads: InstHandle[] = [];
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ff8c1a', size: 9 };
  private states: LotState[] = LOTS.map(() => this.rollLot());
  private pendingCar = -1;
  private pendingBid = 0;
  private wonCar: Vehicle | null = null;
  private phoneOpen = false;
  private missionStarted = false;
  private acc = 0;

  constructor(private game: Game) {
    (game as any).undergroundCarAuction = this;
    this.group.name = 'underground-car-auction';
    this.game.gfx.scene.add(this.group);
    this.build();
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 5, color: 0xff8c1a, owner: this.group });
    SPOTS.slice(0, 3).forEach((s, i) => {
      this.pads.push(inst.add('disc', { x: s[0], y: 0.05, z: s[1], scale: 2.4, color: LOTS[i].color, owner: this.group }));
    });
    try {
      const d = document.createElement('div');
      d.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#ffb27a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center;display:none';
      this.game.hud.region('bc').appendChild(d);
      this.hud = d;
    } catch { this.hud = null; }
    const phone = (game as any).phone;
    if (phone && typeof phone.registerApp === 'function') {
      try {
        phone.registerApp({
          key: 'under-auction', name: 'UNDER AUCTION', glyph: '🔑', bg: '#3a1c05',
          rows: () => (game as any).undergroundCarAuction?.rows?.() ?? [{ t: 'Under-lot offline', dim: true }],
        });
      } catch { /* phone app is optional */ }
    }
  }

  private rollLot(): LotState {
    return { rival: Math.round(PAY.gig * (0.4 + Math.random() * 0.3)), cooldownAt: 0, lastResult: '' };
  }

  private isOpen(): boolean { return this.game.gfx.timeOfDay >= OPEN_H; }

  private nearLot(m = 6): boolean {
    const p = this.game.player.position;
    return Math.abs(p.x - CX) < m && Math.abs(p.z - CZ) < m;
  }

  private build() {
    const parts: { g: THREE.BufferGeometry; c: number }[] = [];
    const box = (x: number, y: number, z: number, sx: number, sy: number, sz: number, c: number) => {
      const g = new THREE.BoxGeometry(sx, sy, sz).toNonIndexed();
      g.translate(x, y, z); parts.push({ g, c });
    };
    box(CX, 2.4, CZ - 6, 18, 4.8, 0.4, 0x1c2026);        // back wall
    box(CX - 9, 2.4, CZ, 0.4, 4.8, 12, 0x232830);        // side walls
    box(CX + 9, 2.4, CZ, 0.4, 4.8, 12, 0x232830);
    box(CX, 4.9, CZ, 18.8, 0.3, 12.8, 0x101216);         // roof slab
    box(CX, 1.2, CZ, 2.4, 2.4, 2.4, 0x2c3440);            // podium desk
    box(CX, 3.2, CZ - 5.7, 10, 0.9, 0.25, 0x1a1206);     // sign board (emissive sign sits in front)
    for (let i = -2; i <= 2; i++) box(CX + i * 3.4, 0.35, CZ + 4.6, 0.35, 0.7, 0.35, 0xff8c1a); // bollards
    for (const s of SPOTS.slice(0, 3)) box(s[0], 0.15, s[1], 5, 0.3, 2.6, 0x2b2f36); // display pads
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
    if (merged) {
      this.geos.push(merged);
      const mesh = new THREE.Mesh(merged, mats.std({ vertexColors: true, roughness: 0.85 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    const sign = new THREE.Mesh(new THREE.BoxGeometry(9.6, 0.7, 0.15), this.signMat);
    sign.position.set(CX, 3.2, CZ - 5.5); sign.castShadow = false;
    this.group.add(sign); this.geos.push(sign.geometry);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private live(i: number): boolean {
    return this.states[i].cooldownAt <= this.game.time;
  }

  private freeSpot(): [number, number, number] | null {
    for (const [x, z, yaw] of SPOTS) {
      if (!this.game.vehicles.some((v) => Math.hypot(v.position.x - x, v.position.z - z) < 4.5)) return [x, z, yaw];
    }
    return null;
  }

  private placeBid() {
    const i = this.pendingCar, bid = this.pendingBid;
    if (this.disposed || i < 0 || !bid || !this.isOpen() || !this.live(i)) return;
    if (this.game.player.cash < bid) { this.game.hud.toast('NOT ENOUGH CASH', `${bid} dollars needed for the sealed bid`); return; }
    const spot = this.freeSpot();
    if (!spot) { this.game.hud.toast('NO SPACE TO DELIVER', 'Clear a spot by the under-lot first'); return; }
    const lot = LOTS[i], st = this.states[i];
    const rival = st.rival;
    const wasWanted = this.game.wanted.level > 0;
    this.pendingCar = -1; this.pendingBid = 0;
    st.cooldownAt = this.game.time + COOLDOWN_S;
    this.game.bus.emit('cash', { amount: -bid, reason: `under-auction bid: ${lot.name}` });
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/select_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
    if (!this.missionStarted) {
      this.missionStarted = true;
      this.game.bus.emit('mission', { kind: 'start', id: 'underground-car-auction', text: 'Sealed bid placed' });
    }
    if (bid > rival) {
      st.lastResult = `WON ${bid} vs ${rival}`;
      if (this.wonCar && !this.wonCar.destroyed && this.game.player.vehicle !== this.wonCar) {
        try { this.game.removeVehicle(this.wonCar); } catch { /* already gone */ }
      }
      const [x, z, yaw] = spot;
      let v: Vehicle | null = null;
      try { v = this.game.spawnVehicle(lot.kind, new THREE.Vector3(x, 0.9, z), yaw, lot.color); } catch { v = null; }
      if (!v) {
        this.game.bus.emit('cash', { amount: bid, reason: 'under-auction: delivery failed, refund' });
        this.game.hud.toast('DELIVERY FAILED', 'Bid refunded - try again');
        return;
      }
      v.input.handbrake = true;
      this.wonCar = v;
      this.game.shake = Math.max(this.game.shake, 0.02);
      (this.game as any).fx?.emit?.('sparks', new THREE.Vector3(x, 1.2, z), { count: 20, intensity: 1.2 });
      if (wasWanted) {
        const rebate = Math.round(bid * 0.25);
        this.game.bus.emit('cash', { amount: rebate, reason: `under-auction: dirty premium ${lot.name}` });
        this.game.hud.toast(`CLEAN TITLE: ${lot.name.toUpperCase()}`, `Won ${bid} vs ${rival} · +${rebate} dollars dirty premium · no heat`);
      } else {
        this.game.hud.toast(`${lot.name.toUpperCase()} YOURS`, `Won ${bid} vs ${rival} · clean title · drive it away`);
      }
      this.game.bus.emit('mission', { kind: 'pass', id: 'underground-car-auction' });
      this.missionStarted = false;
    } else {
      st.lastResult = `OUTBID ${bid} vs ${rival}`;
      this.game.hud.toast('OUTBID', `${lot.name}: rival sealed ${rival} dollars · your ${bid} dollars are gone`);
      this.game.bus.emit('mission', { kind: 'fail', id: 'underground-car-auction' });
      this.missionStarted = false;
    }
  }

  rows(): { t: string; s?: string; c?: string; dim?: boolean; act?: () => void }[] {
    if (this.disposed) return [{ t: 'Under-lot offline', dim: true }];
    const open = this.isOpen();
    const out: { t: string; s?: string; c?: string; dim?: boolean; act?: () => void }[] = [
      { t: open ? 'UNDER-LOT OPEN 20:00-24:00' : 'UNDER-LOT CLOSED 20:00-24:00', s: open ? 'Sealed bids · rival bid is hidden' : 'Pick a bid, then hold 1 s at the lot to place it', c: open ? '#ff8c1a' : '#9aa3ad' },
    ];
    if (this.pendingCar >= 0) {
      const lot = LOTS[this.pendingCar];
      out.push({ t: `BID ON ${lot.name.toUpperCase()}`, s: `Pick ${PAY.petty}-${PAY.gig} dollars · then hold 1 s at the under-lot`, c: '#ffd23f' });
      for (const bid of BID_TIERS) {
        out.push({
          t: `Bid ${bid} dollars`,
          s: bid >= PAY.gig ? 'locks a win (rival tops at 210)' : this.game.player.cash < bid ? 'not enough cash' : `sealed · ${this.game.wanted.level > 0 ? 'wanted: +25% premium if you win' : 'no premium while clean'}`,
          c: this.pendingBid === bid ? '#3cdc5a' : '#ffd23f', dim: this.game.player.cash < bid,
          act: () => {
            if (!open) { this.game.hud.toast('UNDER-LOT CLOSED', 'Opens 20:00'); return; }
            if (this.game.player.cash < bid) { this.game.hud.toast('NOT ENOUGH CASH', `${bid} dollars needed`); return; }
            this.pendingBid = bid;
            this.game.hud.toast('SEALED BID READY', `${lot.name} · ${bid} dollars · hold at the under-lot to place it`);
          },
        });
      }
      out.push({ t: 'Change car', s: 'Back to the lot list', act: () => { this.pendingCar = -1; this.pendingBid = 0; } });
      return out;
    }
    LOTS.forEach((lot, i) => {
      const spec = VEHICLE_SPECS[lot.kind];
      const live = this.live(i);
      out.push({
        t: `${lot.name}`,
        s: !open ? 'opens 20:00' : live ? `${Math.round(spec.topSpeed * 3.6)} KM/H · ${spec.drive.toUpperCase()} · tap to bid ${PAY.petty}-${PAY.gig}` : this.states[i].lastResult || 'relisting soon',
        c: live && open ? '#ffd23f' : '#9aa3ad', dim: !live || !open,
        act: () => {
          if (!open) { this.game.hud.toast('UNDER-LOT CLOSED', 'Opens 20:00'); return; }
          if (!live) { this.game.hud.toast('RELISTING', `${lot.name} returns in ${Math.ceil(this.states[i].cooldownAt - this.game.time)} s`); return; }
          this.pendingCar = i; this.pendingBid = 0;
          this.game.hud.toast('PICK A BID', `${lot.name} · ${PAY.petty} to ${PAY.gig} dollars`);
        },
      });
    });
    out.push({ t: 'House rules', s: 'Win and the title is clean - no heat. Lose and the bid is gone.', dim: true });
    return out;
  }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    this.phoneOpen = !!(this.game as any).phone?.open && (this.game as any).phone?.app === 'under-auction';
    if (!near && !this.phoneOpen) { this.setHud(''); return; }

    this.acc += dt;
    if (this.acc >= 1) {
      this.acc = 0;
      for (let i = 0; i < this.states.length; i++) {
        if (this.states[i].cooldownAt > 0 && this.game.time >= this.states[i].cooldownAt && this.states[i].cooldownAt !== -1) {
          // keep lastResult until next pick; fresh rival for the next round
          if (this.pendingCar !== i) this.states[i] = this.rollLot();
        }
      }
    }

    this.signMat.emissiveIntensity = this.isOpen() ? 1.1 + Math.sin(this.game.time * 3) * 0.4 : 0.15;
    this.ring.setColor(this.pendingCar >= 0 ? 0x3cdc5a : this.isOpen() ? 0xff8c1a : 0x555f6a);
    this.pads.forEach((h, i) => h.setVisible(this.live(i)));

    if (this.isOpen() && dx * dx + dz * dz > 60 * 60) {
      this.blip.x = CX; this.blip.z = CZ; this.blip.color = '#ff8c1a';
      this.game.frameBlips.push(this.blip);
    }

    const onFoot = !this.game.player.vehicle && !this.game.dead;
    if (this.pendingCar >= 0 && this.pendingBid && onFoot && this.nearLot()) {
      const lot = LOTS[this.pendingCar];
      this.setHud(`PLACE SEALED BID - ${lot.name.toUpperCase()} · ${this.pendingBid} DOLLARS`);
      (this.game as any).interact?.offer({
        id: 'under-auction-place', x: CX, y: 1, z: CZ, r: 6, priority: 4, hold: HOLD_S,
        label: `Place sealed bid - ${lot.name} ${this.pendingBid} dollars`,
        act: () => this.placeBid(),
      });
    } else if (this.nearLot() && onFoot) {
      this.setHud(!this.isOpen() ? 'UNDER-LOT CLOSED 20:00-24:00' : this.pendingCar >= 0 ? `PICK A BID ON THE PHONE - ${LOTS[this.pendingCar].name.toUpperCase()}` : 'UNDER-LOT OPEN - PICK A BID ON THE PHONE');
    } else {
      this.setHud(this.phoneOpen && this.pendingCar >= 0 ? `BID ${this.pendingBid || '...'} DOLLARS - HOLD AT THE LOT TO PLACE` : '');
    }
  }

  busy(): boolean { return this.pendingCar >= 0 && this.pendingBid > 0; }

  debug() {
    return {
      active: this.isOpen() || this.pendingCar >= 0 || !!this.wonCar,
      visible: this.group.visible || this.phoneOpen,
      open: this.isOpen(), pendingCar: this.pendingCar, pendingBid: this.pendingBid,
      won: !!this.wonCar, phoneOpen: this.phoneOpen,
    };
  }

  dispose() {
    this.disposed = true;
    if (this.wonCar && !this.wonCar.destroyed && this.game.player.vehicle !== this.wonCar) {
      try { this.game.removeVehicle(this.wonCar); } catch { /* already gone */ }
    }
    this.wonCar = null;
    this.game.gfx.scene.remove(this.group);
    for (const g of this.geos) g.dispose();
    this.signMat.dispose();
    this.ring.remove();
    for (const h of this.pads) h.remove();
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).undergroundCarAuction;
  }
}

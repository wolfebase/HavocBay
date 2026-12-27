import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';

const CX = 94, CZ = -70;         // fixer signpost on the pavement, 12 m from streets x=82 and z=-82
const NEAR = 260;               // metres: beyond this the signpost is hidden
const COP_REFUSE_M = 20;         // a cop car closer than this refuses a deal
const FREEZE_S = 60;
const PRICE_RISE = 1.25;        // +25% per use of a deal
const RESET_H = 6;              // prices reset at 06:00
const SAVE_KEY = 'havocbay-heat-broker';

interface Deal { id: 'star1' | 'star2' | 'freeze'; name: string; blurb: string; base: number; stars: number }
const DEALS: Deal[] = [
  { id: 'star1', name: 'Drop 1 star', blurb: 'The fixer buries one charge', base: PAY.job, stars: 1 },
  { id: 'star2', name: 'Drop 2 stars', blurb: 'A clean slate, two stars gone', base: PAY.gig, stars: 2 },
  { id: 'freeze', name: 'Freeze the heat', blurb: '60 s - no new heat can stick', base: PAY.petty, stars: 0 },
];

interface PhoneRow { t: string; s?: string; c?: string; dim?: boolean; act?: () => void }

/** S916 Heat Broker App - pay the fixer on the phone, drop wanted stars.
 *  Drop 1 star for PAY.job, 2 for PAY.gig, or freeze new heat for 60 s for PAY.petty.
 *  Each deal costs 25% more per use and resets at 06:00; a cop car within 20 m
 *  refuses the deal. Worldwide phone app (no anchor, like RadioApp): the only
 *  3D piece is a small neon signpost at (94, -70) on the pavement so the stream can see it. */
export class HeatBrokerApp implements System {
  private disposed = false;
  private group = new THREE.Group();
  private geos: THREE.BufferGeometry[] = [];
  private signMat = mats.unique({ color: 0x140a20, emissive: 0xff2d78, emissiveIntensity: 1.2 });
  private ring: InstHandle;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private uses: Record<Deal['id'], number> = { star1: 0, star2: 0, freeze: 0 };
  private freezeLeft = 0;
  private freezeCeil = 0;       // heat may never rise above this while frozen
  private acc = 0;              // 1 Hz accumulator
  private prevH = -1;
  private lastDayReset = -1e9;  // game.time of last 06:00 reset (showreel-jump guard)
  private opens = 0;
  private wasInApp = false;
  private dealsDone = 0;

  constructor(private game: Game) {
    (game as any).heatBrokerApp = this;
    this.group.name = 'heat-broker';
    this.game.gfx.scene.add(this.group);
    this.buildSignpost();
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ + 2, scale: 2.6, color: 0xff2d78, owner: this.group });
    try {
      const d = document.createElement('div');
      d.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#ffb3d1;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center;display:none';
      this.game.hud.region('bc').appendChild(d);
      this.hud = d;
    } catch { this.hud = null; }
    this.load();
    const phone = (game as any).phone;
    if (phone && typeof phone.registerApp === 'function') {
      try {
        phone.registerApp({
          key: 'heat-broker', name: 'HEAT BROKER', glyph: '★', bg: '#ff2d78',
          rows: () => (game as any).heatBrokerApp?.rows?.() ?? [{ t: 'Fixer unreachable', dim: true }],
        });
      } catch { /* phone app is optional */ }
    }
  }

  private wanted() { return this.game.wanted; }

  private price(deal: Deal): number {
    return Math.round(deal.base * Math.pow(PRICE_RISE, this.uses[deal.id]));
  }

  private load() {
    try {
      const s = JSON.parse(localStorage.getItem(SAVE_KEY) ?? '{}') as Partial<Record<Deal['id'], unknown>>;
      for (const d of DEALS) { const v = Number(s[d.id]); if (Number.isFinite(v) && v > 0) this.uses[d.id] = Math.floor(v); }
    } catch { /* first run / private mode */ }
  }

  private save() {
    try { localStorage.setItem(SAVE_KEY, JSON.stringify(this.uses)); } catch { /* private mode */ }
  }

  private resetPrices() {
    if (this.uses.star1 === 0 && this.uses.star2 === 0 && this.uses.freeze === 0) return;
    this.uses = { star1: 0, star2: 0, freeze: 0 };
    this.save();
    this.game.hud.toast('FIXER PRICES RESET', 'Fresh rates from 06:00 - the broker is feeling generous');
  }

  private nearestCopM(): number {
    const p = this.game.player.position;
    let best = Infinity;
    for (const v of this.game.vehicles) {
      if (v.destroyed || v.kind !== 'police' || this.game.player.vehicle === v) continue;
      const d = Math.hypot(v.position.x - p.x, v.position.z - p.z);
      if (d < best) best = d;
    }
    return best;
  }

  private copTooClose(): boolean { return this.nearestCopM() < COP_REFUSE_M; }

  private pay(deal: Deal): boolean {
    const price = this.price(deal);
    if (this.game.player.cash < price) {
      this.game.hud.toast('NOT ENOUGH CASH', `${price} dollars needed for ${deal.name.toLowerCase()}`);
      return false;
    }
    this.game.bus.emit('cash', { amount: -price, reason: `heat broker: ${deal.name}` });
    return true;
  }

  private done() {
    this.dealsDone++;
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/select_001.ogg', { volume: 0.5, position: this.game.player.position.clone() });
  }

  private refuseCop(deal: Deal): boolean {
    if (!this.copTooClose()) return false;
    this.game.hud.toast('FIXER REFUSED', `A cop car is within ${COP_REFUSE_M} m - move first`);
    return true;
  }

  private buy(deal: Deal) {
    if (this.disposed) return;
    const w = this.wanted();
    if (!w || w.level < 1) { this.game.hud.toast('NO HEAT', 'You have no wanted stars to trade'); return; }
    if (deal.id === 'star2' && w.level < 2) { this.game.hud.toast('ONLY ONE STAR', 'Drop 2 stars needs two stars on you'); return; }
    if (deal.id === 'freeze' && this.freezeLeft > 0) { this.game.hud.toast('ALREADY FROZEN', `${Math.ceil(this.freezeLeft)} s of freeze left`); return; }
    if (this.refuseCop(deal)) return;
    if (!this.pay(deal)) return;
    this.uses[deal.id]++;
    this.save();
    if (deal.id === 'star1' || deal.id === 'star2') {
      const before = w.level;
      w.addHeat(-100 * deal.stars);
      this.game.hud.toast('HEAT DROPPED', `${'★'.repeat(before)} -> ${'★'.repeat(w.level)} - ${deal.name.toLowerCase()} done`);
    } else {
      this.freezeLeft = FREEZE_S;
      this.freezeCeil = w.heat;
      this.game.hud.toast('HEAT FROZEN', '60 s - new heat cannot stick');
    }
    this.done();
  }

  rows(): PhoneRow[] {
    const w = this.wanted();
    const level = w?.level ?? 0;
    const frozen = this.freezeLeft > 0;
    const cop = this.copTooClose();
    const out: PhoneRow[] = [{
      t: level > 0 ? `${'★'.repeat(level)} Wanted` : 'No heat',
      s: frozen ? `Frozen - ${Math.ceil(this.freezeLeft)} s left, heat capped` : cop ? `Cop car within ${COP_REFUSE_M} m - deals refused` : level > 0 ? 'Pick a deal - prices rise 25% per use, reset 06:00' : 'Commit a crime, then come back to the fixer',
      c: level > 0 ? '#ff2d78' : '#9aa3ad',
    }];
    for (const deal of DEALS) {
      const ok = level >= 1 && (deal.id !== 'star2' || level >= 2) && !(deal.id === 'freeze' && frozen);
      out.push({
        t: `${deal.name} - ${this.price(deal)} dollars`,
        s: deal.blurb + (cop ? ' · cop too close' : ` · used ${this.uses[deal.id]}x today`),
        c: ok ? '#ffb3d1' : '#9aa3ad', dim: !ok,
        act: () => this.buy(deal),
      });
    }
    out.push({ t: 'Cash on hand', s: `${this.game.player.cash} dollars · ${this.dealsDone} deal(s) taken`, dim: true });
    return out;
  }

  private buildSignpost() {
    // Two posts, a glowing HEAT sign and a small booth block, one merged mesh.
    const parts: { g: THREE.BufferGeometry; c: number }[] = [];
    const box = (x: number, y: number, z: number, sx: number, sy: number, sz: number, c: number) => {
      const g = new THREE.BoxGeometry(sx, sy, sz).toNonIndexed();
      g.translate(x, y, z); parts.push({ g, c });
    };
    box(CX - 1.4, 1.5, CZ + 1, 0.18, 3, 0.18, 0x2b2f3a);   // posts
    box(CX + 1.4, 1.5, CZ + 1, 0.18, 3, 0.18, 0x2b2f3a);
    box(CX, 3.15, CZ + 1, 3.4, 0.7, 0.15, 0xff2d78);     // sign board
    box(CX, 0.55, CZ + 1, 3.2, 1.1, 1.2, 0x241a30);      // booth block
    box(CX, 1.25, CZ + 1, 3.4, 0.12, 1.4, 0x3a2a4a);     // booth roof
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
    const mesh = new THREE.Mesh(merged, mats.std({ vertexColors: true, roughness: 0.8 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
    // Separate glowing face so its pulse is visible from the street.
    const face = new THREE.Mesh(new THREE.BoxGeometry(3.1, 0.5, 0.06), this.signMat);
    face.position.set(CX, 3.15, CZ + 1.12); face.castShadow = false;
    this.group.add(face); this.geos.push(face.geometry);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const near = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < NEAR * NEAR;
    this.group.visible = near;
    if (near) {
      this.signMat.emissiveIntensity = 1.1 + Math.sin(this.game.time * 3) * 0.4;
      this.ring.setColor(this.wanted()?.level ? 0xff2d78 : 0x9aa3ad);
    }
    const phone = (this.game as any).phone;
    const inApp = !!phone?.open && phone?.app === 'heat-broker';
    if (inApp && !this.wasInApp) this.opens++;
    this.wasInApp = inApp;

    // Freeze: cheap per-frame clamp only; countdown + HUD refresh at 1 Hz below.
    const w = this.wanted();
    if (this.freezeLeft > 0 && w) {
      if (w.heat < this.freezeCeil) this.freezeCeil = w.heat;   // decay is welcome
      if (w.heat > this.freezeCeil) w.addHeat(this.freezeCeil - w.heat); // new heat bounces off
    }

    this.acc += dt;
    if (this.acc < 1) return;
    this.acc = 0;
    if (this.freezeLeft > 0) {
      this.freezeLeft = Math.max(0, this.freezeLeft - 1);
      if (this.freezeLeft === 0) this.game.hud.toast('FREEZE LIFTED', 'The heat can stick again');
    }
    this.setHud(this.freezeLeft > 0 ? `HEAT FROZEN - ${Math.ceil(this.freezeLeft)} s · no new heat` : '');
    // 06:00 price reset (hour going backwards is a showreel jump, not a new day).
    const h = this.game.gfx.timeOfDay;
    if (h >= RESET_H && this.prevH >= 0 && this.prevH < RESET_H && this.game.time - this.lastDayReset > 300) {
      this.lastDayReset = this.game.time;
      this.resetPrices();
    }
    this.prevH = h;
  }

  busy(): boolean { return this.freezeLeft > 0; }

  debug() {
    return {
      active: this.freezeLeft > 0 || (this.wanted()?.level ?? 0) > 0,
      visible: this.group.visible || this.wasInApp,
      wanted: this.wanted()?.level ?? 0,
      freezeLeft: Math.ceil(this.freezeLeft),
      uses: { ...this.uses },
      opens: this.opens, deals: this.dealsDone,
    };
  }

  dispose() {
    this.disposed = true;
    this.setHud('');
    this.game.gfx.scene.remove(this.group);
    for (const g of this.geos) g.dispose();
    this.signMat.dispose();
    this.ring.remove();
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).heatBrokerApp;
  }
}

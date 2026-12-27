import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';

const CX = 41, CZ = 41;          // neon signpost at the show spot
const NEAR = 320;                // metres: beyond this the signpost is hidden
const FEE = 20;                  // dollars to file a tip
const VERIFY_M = 5;              // a cop / ped must be this close to the blip
const CONFIRM_R = 4.5;           // offer radius at the blip
const ACTIVE_TTL_S = 90;         // filed tips expire after this
const LOCK_S = 60;               // false tips lock their kind for this long
const SAVE_KEY = 'havocbay-snitchline';

type TipKind = 'cop' | 'patrol' | 'rival';

interface Tip { kind: TipKind; label: string; x: number; z: number; dist: number; }
interface PhoneRow { t: string; s?: string; c?: string; dim?: boolean; act?: () => void }

const KIND_COLOR: Record<TipKind, string> = { cop: '#4db8ff', patrol: '#ffd23f', rival: '#ff5e6e' };
const KIND_LABEL: Record<TipKind, string> = { cop: 'Cop car', patrol: 'Patrol officer', rival: 'Rival crew' };

/** S997 SnitchLine - sell the heat, buy the quiet.
 *  A phone-wide app (no anchor): while wanted, it lists 3 live tips - a cop car,
 *  a patrol officer and a rival crew. Filing one costs 20 dollars and drops a
 *  blip; on foot, hold 1.5 s at the blip to confirm the sighting for PAY.job
 *  and -50 heat (half a star). A false tip pays nothing and locks its kind
 *  for 60 s. 1 Hz tip scan, one blip, DOM only in the phone / HUD line. */
export class SnitchLineApp implements System {
  private disposed = false;
  private group = new THREE.Group();
  private geos: THREE.BufferGeometry[] = [];
  private signMat = mats.unique({ color: 0x160a18, emissive: 0xff3d81, emissiveIntensity: 1.2 });
  private ring: InstHandle;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private tips: Tip[] = [];
  private active: (Tip & { filedAt: number }) | null = null;
  private locks: Record<TipKind, number> = { cop: 0, patrol: 0, rival: 0 };
  private acc = 1; // refresh tips on the first update
  private wasInApp = false;
  private opens = 0;
  private filed = 0;
  private confirmed = 0;
  private falseTips = 0;
  private blip: Blip = { x: 0, z: 0, color: '#ff3d81', size: 9 };

  constructor(private game: Game) {
    (game as any).snitchLineApp = this;
    this.group.name = 'snitchline';
    this.game.gfx.scene.add(this.group);
    this.buildSignpost();
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ + 2, scale: 2.6, color: 0xff3d81, owner: this.group });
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
        phone.registerApp({ key: 'snitchline', name: 'SNITCHLINE', glyph: '!', bg: '#ff3d81', rows: () => this.rows() });
      } catch { /* phone app is optional */ }
    }
  }

  // ------------------------------------------------------------------ state
  private wanted() { return (this.game as any).wanted as { level: number; heat: number; addHeat(h: number): void } | undefined; }

  private load() {
    try {
      const s = JSON.parse(localStorage.getItem(SAVE_KEY) ?? '{}');
      this.filed = Number(s.filed) || 0; this.confirmed = Number(s.confirmed) || 0; this.falseTips = Number(s.falseTips) || 0;
    } catch { /* first run / private mode */ }
  }

  private save() {
    try { localStorage.setItem(SAVE_KEY, JSON.stringify({ filed: this.filed, confirmed: this.confirmed, falseTips: this.falseTips })); } catch { /* private mode */ }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private distTo(x: number, z: number): number {
    const p = this.game.player.position;
    return Math.hypot(p.x - x, p.z - z);
  }

  // ------------------------------------------------------------------ tip scan (1 Hz)
  private nearestCopCar(minD: number, maxD: number): { x: number; z: number } | null {
    const p = this.game.player.position;
    let best: { x: number; z: number } | null = null, bd = Infinity;
    for (const v of this.game.vehicles) {
      if (v.destroyed || v.kind !== 'police' || this.game.player.vehicle === v) continue;
      const d = Math.hypot(v.position.x - p.x, v.position.z - p.z);
      if (d >= minD && d <= maxD && d < bd) { bd = d; best = { x: v.position.x, z: v.position.z }; }
    }
    return best;
  }

  private nearestPed(pred: (p: any) => boolean, minD: number, maxD: number): { x: number; z: number } | null {
    const peds: any[] = (this.game as any).pedestrians?.peds ?? [];
    const p = this.game.player.position;
    let best: { x: number; z: number } | null = null, bd = Infinity;
    for (const ped of peds) {
      if (!ped?.alive || ped.state === 'dead' || ped.room >= 0 || !pred(ped)) continue;
      const d = Math.hypot(ped.position.x - p.x, ped.position.z - p.z);
      if (d >= minD && d <= maxD && d < bd) { bd = d; best = { x: ped.position.x, z: ped.position.z }; }
    }
    return best;
  }

  private nearestFootCop(minD: number, maxD: number): { x: number; z: number } | null {
    const cops: any[] = (this.game as any).footCops?.cops ?? [];
    const p = this.game.player.position;
    let best: { x: number; z: number } | null = null, bd = Infinity;
    for (const c of cops) {
      if (!c?.alive) continue;
      const d = Math.hypot(c.position.x - p.x, c.position.z - p.z);
      if (d >= minD && d <= maxD && d < bd) { bd = d; best = { x: c.position.x, z: c.position.z }; }
    }
    return best;
  }

  private refreshTips() {
    const out: Tip[] = [];
    const add = (kind: TipKind, spot: { x: number; z: number } | null, label: string) => {
      if (!spot || this.game.time < this.locks[kind]) return;
      out.push({ kind, label, x: spot.x, z: spot.z, dist: this.distTo(spot.x, spot.z) });
    };
    let cop = this.nearestCopCar(25, 300);
    if (!cop) {
      const u = ((this.game as any).wanted?.units ?? [])[0]?.car;
      if (u && !u.destroyed) cop = { x: u.position.x, z: u.position.z };
    }
    add('cop', cop, 'Cop car holding a beat');
    add('patrol', this.nearestPed((p: any) => p.kind === 'police', 15, 250) ?? this.nearestFootCop(15, 250), 'Officer on foot patrol');
    add('rival', this.nearestPed((p: any) => p.kind === 'gang', 25, 250) ?? this.nearestPed(() => true, 40, 180), 'Rival crew on the corner');
    this.tips = out;
  }

  // ------------------------------------------------------------------ filing / confirming
  private fileTip(tip: Tip) {
    if (this.disposed) return;
    if (this.active) { this.game.hud.toast('TIP ALREADY LIVE', 'Confirm or cancel the current sighting first'); return; }
    if ((this.wanted()?.level ?? 0) <= 0) { this.game.hud.toast('NO HEAT TO SELL', 'Get wanted first - then snitch'); return; }
    if (this.game.player.vehicle) { this.game.hud.toast('GET ON FOOT', 'File tips on foot - the hold needs your boots'); return; }
    if (this.game.dead) return;
    if (this.game.time < this.locks[tip.kind]) { this.game.hud.toast('TIP LOCKED', `${KIND_LABEL[tip.kind]} locked for ${Math.ceil(this.locks[tip.kind] - this.game.time)} s after a false tip`); return; }
    if (this.game.player.cash < FEE) { this.game.hud.toast('NOT ENOUGH CASH', `${FEE} dollars needed to file a tip`); return; }
    this.game.bus.emit('cash', { amount: -FEE, reason: 'snitchline filing fee' });
    this.filed++;
    this.active = { ...tip, filedAt: this.game.time };
    this.blip.x = tip.x; this.blip.z = tip.z; this.blip.color = KIND_COLOR[tip.kind];
    this.game.hud.toast('TIP FILED', `${KIND_LABEL[tip.kind]} - ${Math.round(tip.dist)} m · hold 1.5 s at the blip, ${FEE} dollars paid`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/select_001.ogg', { volume: 0.5, position: this.game.player.position.clone() });
    this.save();
  }

  private verifyNearBlip(tip: Tip): boolean {
    const near = (x: number, z: number) => Math.hypot(x - tip.x, z - tip.z) <= VERIFY_M;
    if (tip.kind === 'cop') {
      for (const v of this.game.vehicles) if (!v.destroyed && v.kind === 'police' && near(v.position.x, v.position.z)) return true;
      return false;
    }
    if (tip.kind === 'patrol') {
      for (const ped of ((this.game as any).pedestrians?.peds ?? []) as any[]) {
        if (ped?.alive && ped.kind === 'police' && near(ped.position.x, ped.position.z)) return true;
      }
      for (const c of ((this.game as any).footCops?.cops ?? []) as any[]) {
        if (c?.alive && near(c.position.x, c.position.z)) return true;
      }
      return false;
    }
    for (const ped of ((this.game as any).pedestrians?.peds ?? []) as any[]) {
      if (ped?.alive && ped.room < 0 && near(ped.position.x, ped.position.z)) return true;
    }
    return false;
  }

  private confirmTip() {
    const tip = this.active;
    if (!tip || this.disposed) return;
    this.active = null;
    if (this.verifyNearBlip(tip)) {
      this.confirmed++;
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'snitchline confirmed sighting' });
      const w = this.wanted();
      if (w && w.heat > 0) w.addHeat(-Math.min(50, w.heat));
      this.game.hud.toast('SIGHTING CONFIRMED', `+${PAY.job} dollars - half a star melted away`);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: this.game.player.position.clone() });
    } else {
      this.falseTips++;
      this.locks[tip.kind] = this.game.time + LOCK_S;
      this.game.hud.toast('FALSE TIP', `No ${tip.kind === 'cop' ? 'cop car' : 'person'} within ${VERIFY_M} m - no pay, ${LOCK_S} s lock`);
    }
    this.save();
    this.acc = 1; // rescan tips right away
  }

  private cancelTip() {
    if (!this.active) return;
    this.active = null;
    this.game.hud.toast('TIP CANCELLED', 'Fee kept - the line does not refund');
  }

  // ------------------------------------------------------------------ phone
  rows(): PhoneRow[] {
    if (this.disposed) return [{ t: 'SnitchLine closed', dim: true }];
    const level = this.wanted()?.level ?? 0;
    const out: PhoneRow[] = [{
      t: level > 0 ? `${'★'.repeat(level)} Wanted - sell the heat` : 'Clean - no heat to sell',
      s: level > 0 ? 'File a tip for 20 dollars - confirm it on the street for a job payout and -0.5 star' : 'Commit a crime, then come back to the line',
      c: level > 0 ? '#ff8fb3' : '#9aa3ad',
    }];
    if (this.active) {
      out.push({ t: `LIVE - ${KIND_LABEL[this.active.kind]}`, s: `${Math.round(this.distTo(this.active.x, this.active.z))} m - hold 1.5 s at the blip`, c: KIND_COLOR[this.active.kind] });
      out.push({ t: 'Cancel tip', s: 'Fee is not refunded', dim: true, act: () => this.cancelTip() });
    } else {
      for (const tip of this.tips) {
        const locked = this.game.time < this.locks[tip.kind];
        out.push({
          t: `${KIND_LABEL[tip.kind]} - ${Math.round(tip.dist)} m`,
          s: locked ? `Locked ${Math.ceil(this.locks[tip.kind] - this.game.time)} s` : `${tip.label} - file for ${FEE} dollars`,
          c: locked ? '#9aa3ad' : KIND_COLOR[tip.kind], dim: locked,
          act: () => this.fileTip(tip),
        });
      }
      if (!this.tips.length) out.push({ t: 'No live tips nearby', s: level > 0 ? 'Waiting for a cop, officer or crew to wander in' : 'Tips appear while you are wanted', dim: true });
    }
    out.push({ t: 'Record', s: `${this.filed} filed - ${this.confirmed} confirmed - ${this.falseTips} false`, dim: true });
    return out;
  }

  // ------------------------------------------------------------------ signpost (show spot)
  private buildSignpost() {
    const parts: THREE.BufferGeometry[] = [];
    const box = (x: number, y: number, z: number, sx: number, sy: number, sz: number) => {
      const g = new THREE.BoxGeometry(sx, sy, sz).toNonIndexed();
      g.translate(x, y, z); parts.push(g);
    };
    box(CX - 1.3, 1.5, CZ + 1, 0.18, 3, 0.18);
    box(CX + 1.3, 1.5, CZ + 1, 0.18, 3, 0.18);
    box(CX, 3.15, CZ + 1, 3.6, 0.7, 0.15);
    box(CX, 0.55, CZ + 1, 3.2, 1.1, 1.2);
    const merged = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!merged) return;
    this.geos.push(merged);
    const mesh = new THREE.Mesh(merged, mats.std({ color: 0x2a1224, roughness: 0.8 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
    const face = new THREE.Mesh(new THREE.BoxGeometry(3.2, 0.5, 0.06), this.signMat);
    face.position.set(CX, 3.15, CZ + 1.12); face.castShadow = false;
    this.group.add(face); this.geos.push(face.geometry);
  }

  // ------------------------------------------------------------------ loop
  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const near = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < NEAR * NEAR;
    this.group.visible = near;
    if (near) this.signMat.emissiveIntensity = 1.1 + Math.sin(this.game.time * 3) * 0.4;

    const phone = (this.game as any).phone;
    const inApp = !!phone?.open && phone?.app === 'snitchline';
    if (inApp && !this.wasInApp) this.opens++;
    this.wasInApp = inApp;

    const level = this.wanted()?.level ?? 0;
    if (!this.active && level <= 0) { this.setHud(''); return; }

    // Expire a filed tip.
    if (this.active && this.game.time - this.active.filedAt > ACTIVE_TTL_S) {
      this.active = null;
      this.game.hud.toast('TIP EXPIRED', 'Too slow - the sighting went cold');
      this.acc = 1;
    }

    // 1 Hz: rescan tips (only when nothing is filed yet) and refresh HUD.
    this.acc += dt;
    if (this.acc >= 1) {
      this.acc = 0;
      if (!this.active && level > 0) this.refreshTips();
      if (this.active) {
        this.setHud(`SNITCHLINE - Confirm ${KIND_LABEL[this.active.kind].toUpperCase()} - ${Math.round(this.distTo(this.active.x, this.active.z))} m`);
      } else {
        this.setHud(level > 0 ? `SNITCHLINE - ${'★'.repeat(level)} - open the phone, file a tip` : '');
      }
    }

    if (!this.active) return;
    this.blip.x = this.active.x; this.blip.z = this.active.z; this.blip.color = KIND_COLOR[this.active.kind];
    this.game.frameBlips.push(this.blip);
    const p = this.game.player.position;
    if (!this.game.player.vehicle && !this.game.dead && (p.x - this.active.x) ** 2 + (p.z - this.active.z) ** 2 <= CONFIRM_R * CONFIRM_R) {
      (this.game as any).interact?.offer({
        id: 'snitchline-confirm', x: this.active.x, y: 1, z: this.active.z, r: CONFIRM_R, priority: 4, hold: 1.5,
        label: `Confirm ${KIND_LABEL[this.active.kind].toLowerCase()} - ${PAY.job} dollars, -0.5 star`,
        act: () => this.confirmTip(),
      });
    }
  }

  busy(): boolean { return !!this.active; }

  debug() {
    return {
      active: !!this.active || (this.wanted()?.level ?? 0) > 0,
      visible: this.group.visible || this.wasInApp || !!this.active,
      wanted: this.wanted()?.level ?? 0,
      tips: this.tips.length,
      live: !!this.active,
      filed: this.filed, confirmed: this.confirmed, falseTips: this.falseTips, opens: this.opens,
    };
  }

  dispose() {
    this.disposed = true;
    this.active = null;
    this.setHud('');
    this.game.gfx.scene.remove(this.group);
    for (const g of this.geos) g.dispose();
    this.signMat.dispose();
    this.ring.remove();
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).snitchLineApp;
  }
}

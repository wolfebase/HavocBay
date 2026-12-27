import type { Game, System, Blip } from '../core/Game';
import { alleyList } from '../world/Alleys';

/**
 * S647 [W4] Alibi App - lie low without leaving the boat.
 *
 * Pulse OS phone app (key 'alibi'): the nearest hiding places from
 * LieLow (alleys, the car-park garage deck, under Fortuna Bridge and
 * walk-in venues), a Blip act that pins a frame blip on a spot until
 * you arrive, and a Lawyer row that only delegates to game.lieLow's
 * own call hook - the cost and cooldown stay LieLow's, never duplicated
 * here. While wanted, a bc HUD line shows the stars and the nearest spot.
 * DOM exists only in the HUD line; phone rows build only while open.
 */

interface PhoneRow { t: string; s?: string; c?: string; dim?: boolean; act?: () => void }

interface Spot { kind: 'alley' | 'garage' | 'venue' | 'bridge'; name: string; x: number; z: number; d: number; }

const LAWYER = { x: 0, z: -95 };
const GARAGE = { x: 205, z: -123 };
const BRIDGE_X = -410, BRIDGE_Z0 = 642, BRIDGE_Z1 = 1718;
const LAWYER_COST = 1500, LAWYER_CD_S = 600;
const BLIP_TTL_S = 90, ARRIVE_M = 12, MAX_ROWS = 5;

const KIND_LABEL: Record<Spot['kind'], string> = {
  alley: 'Alley', garage: 'Garage deck', venue: 'Venue', bridge: 'Under bridge',
};
const KIND_COLOR: Record<Spot['kind'], string> = {
  alley: '#8ef2ff', garage: '#ffd166', venue: '#ff8ad8', bridge: '#7cff6b',
};

export class AlibiApp implements System {
  private disposed = false;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private acc = 1; // first update refreshes spots at once
  private spots: Spot[] = [];
  private target: Spot | null = null;
  private targetUntil = 0;
  private blip: Blip = { x: 0, z: 0, color: '#8ef2ff', size: 9 };
  private wasOpen = false;
  private opens = 0;

  constructor(private game: Game) {
    (game as any).alibiApp = this;
    try {
      const d = document.createElement('div');
      d.style.cssText = 'font:700 16px Rajdhani,sans-serif;color:#8ef2ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center;display:none';
      this.game.hud.region('bc').appendChild(d);
      this.hud = d;
    } catch { this.hud = null; }
    const phone = (game as any).phone;
    if (phone && typeof phone.registerApp === 'function') {
      try {
        phone.registerApp({ key: 'alibi', name: 'ALIBI', glyph: 'A', bg: '#123f4d', rows: () => this.rows() });
      } catch { /* phone app is optional */ }
    }
  }

  private wantedLevel(): number {
    const w = (this.game as any).wanted;
    return w && typeof w.level === 'number' ? w.level : 0;
  }

  private lieLow(): any { return (this.game as any).lieLow; }

  private lawyerCooldown(): number {
    try {
      const d = this.lieLow()?.debug?.();
      return d && typeof d.cooldown === 'number' ? Math.max(0, d.cooldown) : 0;
    } catch { return 0; }
  }

  private lyingLow(): boolean {
    const ll = this.lieLow();
    return !!ll && ll.factor === 2;
  }

  private refreshSpots(): void {
    const pp = this.game.player.position;
    const out: Spot[] = [];
    const push = (kind: Spot['kind'], name: string, x: number, z: number) => {
      const dx = x - pp.x, dz = z - pp.z;
      out.push({ kind, name, x, z, d: Math.hypot(dx, dz) });
    };
    try {
      for (const a of alleyList()) push('alley', `Alley ${a.axis === 'z' ? 'N-S' : 'E-W'}`, (a.x0 + a.x1) / 2, (a.z0 + a.z1) / 2);
    } catch { /* alleys not planned yet */ }
    push('garage', 'Car park deck', GARAGE.x, GARAGE.z);
    push('bridge', 'Fortuna Bridge underdeck', BRIDGE_X, Math.min(BRIDGE_Z1, Math.max(BRIDGE_Z0, pp.z)));
    const venues = (this.game as any).venues;
    try {
      const list = venues && typeof venues.list === 'function' ? venues.list() : [];
      for (const v of list) {
        if (v && typeof v.cx === 'number' && typeof v.cz === 'number' && typeof v.name === 'string') {
          push('venue', v.name, v.cx, v.cz);
        }
      }
    } catch { /* venues not scanned yet */ }
    out.sort((a, b) => a.d - b.d);
    this.spots = out;
  }

  private setHud(s: string): void {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private refreshHud(): void {
    const level = this.wantedLevel();
    if (level <= 0) { this.setHud(''); return; }
    const stars = '★'.repeat(level);
    const nearest = this.spots[0];
    let s = `${stars}  ALIBI`;
    if (this.target) s += `  BLIP ${KIND_LABEL[this.target.kind].toUpperCase()} ${Math.round(this.target.d)}m`;
    else if (nearest) s += `  NEAREST ${KIND_LABEL[nearest.kind].toUpperCase()} ${Math.round(nearest.d)}m`;
    if (this.lyingLow()) s += '  ·  LYING LOW x2';
    this.setHud(s);
  }

  private setTarget(spot: Spot): void {
    this.target = spot;
    this.targetUntil = this.game.time + BLIP_TTL_S;
    this.blip.x = spot.x; this.blip.z = spot.z; this.blip.color = KIND_COLOR[spot.kind];
    this.game.hud.toast('ALIBI BLIP', `${KIND_LABEL[spot.kind]} - ${Math.round(spot.d)} m, stay unseen there`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/select_001.ogg', { volume: 0.5 });
  }

  private callLawyer(): void {
    const ll = this.lieLow();
    const hook = ll && typeof ll.callLawyer === 'function' ? ll.callLawyer
      : ll && typeof ll.callLawyerPublic === 'function' ? ll.callLawyerPublic
      : ll && typeof ll.lawyer === 'function' ? ll.lawyer : null;
    if (hook) {
      try { hook.call(ll); return; } catch { /* fall through to the booth blip */ }
    }
    this.target = { kind: 'alley', name: 'Lawyer booth', x: LAWYER.x, z: LAWYER.z, d: Math.hypot(LAWYER.x - this.game.player.position.x, LAWYER.z - this.game.player.position.z) };
    this.targetUntil = this.game.time + BLIP_TTL_S;
    this.blip.x = LAWYER.x; this.blip.z = LAWYER.z; this.blip.color = '#ffd166';
    this.game.hud.toast('LAWYER BOOTH', `Head to ${LAWYER.x}, ${LAWYER.z} - ${LAWYER_COST} dollars, -1 star`);
  }

  private rows(): PhoneRow[] {
    if (this.disposed) return [{ t: 'Alibi closed', dim: true }];
    if (!this.spots.length) this.refreshSpots();
    const level = this.wantedLevel();
    const rows: PhoneRow[] = [];
    rows.push(level > 0
      ? { t: `${'★'.repeat(level)} Wanted`, s: this.lyingLow() ? 'Lying low - search timer halved' : 'Stand still unseen in a hiding place to halve the search timer', c: '#ff6b6b' }
      : { t: 'Clean - no heat', s: 'Spots below only matter when you are wanted', c: '#8ef2ff', dim: true });
    if (this.target && this.game.time < this.targetUntil) {
      rows.push({ t: `BLIP ON - ${this.target.name}`, s: `${Math.round(this.target.d)} m · tap to clear`, c: '#ffd23f', act: () => { this.target = null; this.game.hud.toast('ALIBI', 'Blip cleared'); } });
    }
    for (const spot of this.spots.slice(0, MAX_ROWS)) {
      rows.push({
        t: `${KIND_LABEL[spot.kind]} - ${spot.name}`,
        s: `${Math.round(spot.d)} m · tap to blip`,
        c: KIND_COLOR[spot.kind],
        act: () => this.setTarget(spot),
      });
    }
    if (!this.spots.length) rows.push({ t: 'No hiding places known yet', s: 'The city map is still loading', dim: true });
    const cd = this.lawyerCooldown();
    rows.push({
      t: 'Lawyer',
      s: cd > 0 ? `Cooling off - ${cd} s left` : `${LAWYER_COST} dollars · -1 star · ${LAWYER_CD_S} s cooldown`,
      c: '#ffd166', dim: cd > 0,
      act: () => this.callLawyer(),
    });
    rows.push({ t: 'Plate kiosks', s: 'Roadside, in a car - swap plates to drop a star', dim: true });
    return rows;
  }

  update(dt: number): void {
    if (this.disposed) return;
    const phone = (this.game as any).phone;
    const open = !!phone?.open && phone?.app === 'alibi';
    if (open && !this.wasOpen) this.opens++;
    this.wasOpen = open;
    this.acc += dt;
    if (this.acc >= 1) {
      this.acc = 0;
      this.refreshSpots();
      this.refreshHud();
    }
    if (!this.target) return;
    if (this.game.time >= this.targetUntil || this.wantedLevel() <= 0) { this.target = null; return; }
    const pp = this.game.player.position;
    if (Math.hypot(pp.x - this.target.x, pp.z - this.target.z) <= ARRIVE_M) {
      this.target = null;
      if (this.wantedLevel() > 0) this.game.hud.toast('LIED LOW', 'Stay still and unseen - the search timer halves');
      return;
    }
    this.blip.x = this.target.x; this.blip.z = this.target.z;
    this.game.frameBlips.push(this.blip);
  }

  busy(): boolean { return !!this.target; }

  debug() {
    return {
      active: this.wantedLevel() > 0 || !!this.target,
      visible: this.wasOpen || !!this.target,
      opens: this.opens,
      wanted: this.wantedLevel(),
      spots: this.spots.length,
      blip: !!this.target,
      lyingLow: this.lyingLow(),
    };
  }

  dispose(): void {
    this.disposed = true;
    this.target = null;
    this.hud?.remove();
    this.hud = null;
    delete (this.game as any).alibiApp;
  }
}

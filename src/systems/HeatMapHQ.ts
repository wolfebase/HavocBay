import type { Game, System, Blip } from '../core/Game';
import { districtAt, EXTENT, type District } from '../world/Layout';

/**
 * Heat Map HQ (S1071) - see the patrols before they see you.
 *
 * A phone-wide Pulse OS app (key 'heatmap', no static anchor, like ScannerApp):
 * a scan costs 25 dollars and refreshes a 1 Hz snapshot of game.wanted.units
 * grouped by district. The top 4 districts by unit count show the count and
 * the nearest unit's distance; tapping one drops a single one-frame blip
 * (R8) on the safest exit 100-200 m from the player - the snapped road point
 * whose nearest wanted unit is farthest away, in a thin district. Reaching
 * that blip while wanted clears half a star via game.wanted.addHeat(-50).
 * Re-scans have a 60 s cooldown. No DOM of its own: the phone renders the
 * rows only while the app is open, and update() does nothing but re-push
 * the exit blip and a 1 Hz tick.
 */

interface PhoneRow { t: string; s?: string; c?: string; dim?: boolean; act?: () => void }
interface DistrictHeat { key: District['key']; name: string; count: number; nearest: number }
interface UnitPos { x: number; z: number }

const SCAN_COST = 25;
const COOLDOWN = 60;
const EXIT_MIN = 100;
const EXIT_MAX = 200;
const EXIT_RADIUS = 8;
const EXIT_LIFETIME = 180;
const HEAT_CLEAR = -50;

export class HeatMapHQ implements System {
  private disposed = false;
  private acc = 0;
  private lastScan = -1e9;
  private scanCd = 0;
  private level = 0;
  private unitCount = 0;
  private scanned = false;
  private districts: DistrictHeat[] = [];
  private units: UnitPos[] = [];
  private exit: { x: number; z: number; district: string; until: number } | null = null;
  private blip: Blip = { x: 0, z: 0, color: '#3dffa0', size: 12 };

  constructor(private game: Game) {
    (game as any).heatMapHQ = this;
    this.refresh();
    const phone = (game as any).phone;
    if (phone && typeof phone.registerApp === 'function') {
      try {
        phone.registerApp({ key: 'heatmap', name: 'HEAT MAP HQ', glyph: '◉', bg: '#8a1f1f', rows: () => this.rows() });
      } catch { /* phone app is optional */ }
    }
  }

  // ------------------------------------------------------------ wanted data

  private wanted(): any { return (this.game as any).wanted; }

  /** 1 Hz snapshot: group live wanted units by district, keep top 4. */
  private refresh() {
    const w = this.wanted();
    this.level = Number(w?.level) || 0;
    this.unitCount = 0;
    this.units.length = 0;
    this.districts.length = 0;
    const list: any[] = Array.isArray(w?.units) ? w.units : [];
    const byKey = new Map<string, DistrictHeat>();
    for (const u of list) {
      const car = u?.car;
      if (!car || car.destroyed || !car.position) continue;
      const x = Number(car.position.x), z = Number(car.position.z);
      if (!Number.isFinite(x) || !Number.isFinite(z)) continue;
      this.units.push({ x, z });
      const d = this.district(x, z);
      let row = byKey.get(d.key);
      if (!row) { row = { key: d.key, name: d.name, count: 0, nearest: Infinity }; byKey.set(d.key, row); }
      row.count++;
      const dist = this.distToPlayer(x, z);
      if (dist < row.nearest) row.nearest = dist;
    }
    this.unitCount = this.units.length;
    this.districts = Array.from(byKey.values())
      .sort((a, b) => b.count - a.count || a.nearest - b.nearest)
      .slice(0, 4);
    for (const d of this.districts) if (!Number.isFinite(d.nearest)) d.nearest = 0;
  }

  private district(x: number, z: number): District {
    try { return this.game.city.districtAt(x, z); } catch { return districtAt(x, z); }
  }

  private distToPlayer(x: number, z: number): number {
    const p = this.game.player?.position;
    if (!p) return 0;
    return Math.hypot(x - p.x, z - p.z);
  }

  // ------------------------------------------------------------ scanning

  private scan() {
    if (this.disposed) return;
    if (this.scanCd > 0) {
      this.game.hud.toast('SCAN COOLDOWN', `${Math.ceil(this.scanCd)}s before the next scan`);
      return;
    }
    if ((this.game.player?.cash ?? 0) < SCAN_COST) {
      this.game.hud.toast('NOT ENOUGH CASH', `${SCAN_COST} dollars needed for a scan`);
      return;
    }
    this.game.bus.emit('cash', { amount: -SCAN_COST, reason: 'heat map scan' });
    this.refresh();
    this.scanned = true;
    this.lastScan = this.game.time;
    this.scanCd = COOLDOWN;
    this.exit = null;
    (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.4 });
    if (this.unitCount === 0) this.game.hud.toast('SCAN COMPLETE', 'All quiet - no patrols on the street');
    else this.game.hud.toast('SCAN COMPLETE', `${this.unitCount} unit${this.unitCount === 1 ? '' : 's'} - hottest: ${this.districts[0]?.name ?? '?'}`);
  }

  // ------------------------------------------------------------ safest exit

  /** Snapped road point 100-200 m out whose nearest unit is farthest away. */
  private safestExit(): { x: number; z: number } | null {
    const p = this.game.player?.position;
    if (!p) return null;
    const lim = EXTENT - 24;
    let best: { x: number; z: number } | null = null;
    let bestScore = -Infinity;
    for (const r of [130, 160, 190]) {
      for (let i = 0; i < 12; i++) {
        const a = (i / 12) * Math.PI * 2;
        let x = this.snap(p.x + Math.cos(a) * r);
        let z = this.snap(p.z + Math.sin(a) * r);
        x = Math.max(-lim, Math.min(lim, x));
        z = Math.max(-lim, Math.min(lim, z));
        const d = Math.hypot(x - p.x, z - p.z);
        if (d < EXIT_MIN || d > EXIT_MAX + 12) continue;
        let minUnit = Infinity;
        for (const u of this.units) {
          const du = Math.hypot(x - u.x, z - u.z);
          if (du < minUnit) minUnit = du;
        }
        if (this.units.length === 0) minUnit = 999;
        // Prefer a district with fewer units than the tapped one, tie-break
        // toward the middle of the 100-200 m band.
        const here = this.district(x, z).key;
        let districtUnits = 0;
        for (const dd of this.districts) if (dd.key === here) districtUnits = dd.count;
        const score = minUnit - districtUnits * 18 - Math.abs(d - 150) * 0.1;
        if (score > bestScore) { bestScore = score; best = { x, z }; }
      }
    }
    return best;
  }

  private snap(v: number): number {
    return Math.round(v / 82) * 82; // City.PITCH (82 m grid), clamped by caller
  }

  private dropExit(name: string) {
    const spot = this.safestExit();
    if (!spot) { this.game.hud.toast('NO SAFE EXIT', 'No clear road 100-200 m away - try again'); return; }
    this.exit = { x: spot.x, z: spot.z, district: name, until: this.game.time + EXIT_LIFETIME };
    this.game.hud.toast('SAFEST EXIT MARKED', `${Math.round(this.distToPlayer(spot.x, spot.z))} m - follow the green blip`);
  }

  // ------------------------------------------------------------ phone rows

  private rows(): PhoneRow[] {
    if (this.disposed) return [{ t: 'Heat Map HQ closed', dim: true }];
    const stars = this.level > 0 ? '★'.repeat(this.level) : 'no stars';
    const rows: PhoneRow[] = [
      {
        t: this.scanCd > 0 ? `Scan ready in ${Math.ceil(this.scanCd)}s` : `Scan patrols - ${SCAN_COST} dollars`,
        s: this.scanned
          ? `Last scan ${Math.max(0, Math.floor(this.game.time - this.lastScan))}s ago · ${stars} · ${this.unitCount} unit${this.unitCount === 1 ? '' : 's'}`
          : `No scan yet · ${stars} · re-scans wait ${COOLDOWN}s`,
        c: this.scanCd > 0 ? '#8a94a8' : '#ffd23f',
        dim: this.scanCd > 0,
        act: () => this.scan(),
      },
    ];
    if (!this.scanned) {
      rows.push({ t: 'Run a scan to see patrols', s: 'Then tap a district for its safest exit', dim: true });
      return rows;
    }
    if (this.unitCount === 0) {
      rows.push({ t: 'All quiet', s: 'No wanted units on the street right now', c: '#5dff8a', dim: true });
      if (this.exit) rows.push({ t: 'Exit blip live', s: `${this.exit.district} · reach it for a heat drop`, c: '#3dffa0' });
      return rows;
    }
    for (const d of this.districts) {
      rows.push({
        t: d.name,
        s: `${d.count} unit${d.count === 1 ? '' : 's'} · nearest ${Math.round(d.nearest)} m · tap for safest exit`,
        c: d.count >= 3 ? '#ff4b3a' : d.count === 2 ? '#ffd23f' : '#8fd6ff',
        act: () => this.dropExit(d.name),
      });
    }
    if (this.exit) rows.push({ t: 'Exit blip live', s: `${this.exit.district} · ${Math.round(this.distToPlayer(this.exit.x, this.exit.z))} m away`, c: '#3dffa0' });
    return rows;
  }

  // ------------------------------------------------------------ loop

  update(dt: number) {
    if (this.disposed) return;
    // One blip, one frame only (R8) - re-pushed while an exit is live.
    if (this.exit) {
      this.blip.x = this.exit.x; this.blip.z = this.exit.z;
      this.game.frameBlips.push(this.blip);
    }
    this.acc += dt;
    if (this.acc < 1) return;
    this.acc = 0;
    if (this.scanCd > 0) this.scanCd = Math.max(0, this.scanCd - 1);
    this.refresh();
    if (!this.exit) return;
    if (this.game.time > this.exit.until) {
      this.exit = null;
      this.game.hud.toast('EXIT EXPIRED', 'Scan again for a fresh safest exit');
      return;
    }
    if (this.distToPlayer(this.exit.x, this.exit.z) > EXIT_RADIUS) return;
    const w = this.wanted();
    const heat = Number(w?.heat) || 0;
    const wasWanted = this.level > 0 || heat > 0;
    this.exit = null;
    if (wasWanted && typeof w?.addHeat === 'function') {
      w.addHeat(HEAT_CLEAR);
      this.game.hud.toast('HEAT LOST', 'Half a star dropped at the exit');
    } else {
      this.game.hud.toast('EXIT REACHED', 'No heat to drop - you were already clean');
    }
  }

  busy(): boolean { return this.exit !== null; }

  debug() {
    const phone = (this.game as any).phone;
    return {
      active: this.scanned || this.exit !== null || this.unitCount > 0,
      visible: !!phone?.open && phone?.app === 'heatmap',
      scanned: this.scanned,
      cooldown: Math.ceil(this.scanCd),
      districts: this.districts.map((d) => ({ name: d.name, count: d.count, nearest: Math.round(d.nearest) })),
      units: this.unitCount,
      level: this.level,
      exit: this.exit ? { x: this.exit.x, z: this.exit.z, district: this.exit.district } : null,
    };
  }

  dispose() {
    this.disposed = true;
    this.exit = null;
    delete (this.game as any).heatMapHQ;
  }
}

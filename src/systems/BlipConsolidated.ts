import type { Blip, Game, System } from '../core/Game';
/**
 * S1555 [no-sys] Blip Consolidation - one minimap pass, no flickering dots.
 * Replaces BlipDiet, FarBlipSleep, BlipBudgetDiet, BlipBudgetDiet2.
 * Folded rules: FarBlipSleep 400/340 size>=12; budget diets cap nearest,
 * dedupe 2m, gold/wanted protected; BlipDiet 300/350, 60m near guard.
 * Kept: 350 hide / 300 full, broadest protection (big, gold, wanted red).
 * One cached list, one 1 Hz decision pass vs camera. Between scans apply()
 * only replays cached decisions (single-pass entry lookup, write only when
 * size actually changes) + a per-frame 60m / ride re-check: fades once
 * out, returns once inside 300m. Overflow cap 24 non-exempt (tightest
 * folded budget cap), deduped 2m, kept nearest first. Sole owner: the
 * duplicate diets (BlipDiet, BlipBudgetDiet, BlipBudgetDiet2,
 * FarBlipSleep) are removed; nothing else touches game.frameBlips.
 * Never dieted: critical (size >= 12, mission gold, wanted red while
 * stars are up - i.e. the current objective), within 60m of
 * camera/player, within 12m of ride (player.vehicle ?? flying).
 */
const FULL_R = 300; // inside: full strength
const HIDE_R = 350; // beyond: hidden (return only inside FULL_R)
const NEAR_R = 60; // never fade/drop within this of camera/player
const FULL_R2 = FULL_R * FULL_R; const HIDE_R2 = HIDE_R * HIDE_R; const NEAR_R2 = NEAR_R * NEAR_R;
const FADE_MIN = 0.35; const PROTECTED_SIZE = 12; const SCAN_S = 1;
const MOVE_R2 = 30 * 30; const GRACE_SCANS = 3; const POOL_START = 256;
const CAP = 24; const DUP_R2 = 2 * 2; const RIDE_R2 = 12 * 12; const CAP_POOL_START = 128;
const FULL = 0; const FADED = 1; const HIDDEN = 2;
interface Entry { ref: Blip | null; x: number; z: number; color: string; size: number; state: number; fade: number; misses: number; }
interface CapSlot { blip: Blip; d2: number; idx: number; keep: boolean; exempt: boolean; }
// Module-level scratch (made once, reused every scan/frame): camera/player
// reference point and the distance-sorted cap selection. No allocation in
// update() after warm-up.
let _cx = 0, _cz = 0, _px = 0, _pz = 0;
const _kept: CapSlot[] = [];
export class BlipConsolidated implements System {
  private disposed = false;
  private scanAcc = SCAN_S;
  private entries: Entry[] = [];
  private capSlots: CapSlot[] = [];
  private anyFadedOrHidden = false;
  private scans = 0;
  private hidden = 0; private faded = 0; private filteredLast = 0; private filteredTotal = 0;
  private cappedLast = false; private capDroppedLast = 0; private capDroppedTotal = 0;
  private scannedLast = 0; private fadedLast = 0; private capPeak = 0;
  private capDupLast = 0; private capDupTotal = 0; private capExemptLast = 0;
  private rideX = 0; private rideZ = 0; private hasRide = false;
  constructor(public game: Game) {
    (game as any).blipConsolidated = this;
    for (let i = 0; i < POOL_START; i++) this.entries.push({ ref: null, x: 0, z: 0, color: '', size: 8, state: FULL, fade: 1, misses: 0 });
    for (let i = 0; i < CAP_POOL_START; i++) this.capSlots.push({ blip: { x: 0, z: 0, color: '' }, d2: 0, idx: 0, keep: false, exempt: false });
  }
  update(dt: number) {
    if (this.disposed) return;
    const pile = this.game.frameBlips;
    if (!pile) return;
    if (pile.length > this.capPeak) this.capPeak = pile.length;
    this.scanAcc += dt;
    if (this.scanAcc >= SCAN_S) {
      // The one decision pass. It compacts the pile itself, so replaying
      // the same rules again this frame would only rewrite identical sizes.
      this.scanAcc = 0;
      try { this.scan(pile); } catch { /* next scan retries */ }
      return;
    }
    // Idle path: replay cached decisions only when something is dieted.
    // No allocations, no traverse, single-pass lookup, write on change.
    if (this.anyFadedOrHidden && pile.length > 0) {
      try { this.apply(pile); } catch { /* pile as-is this frame */ }
    }
    if (pile.length > CAP) {
      try { this.cap(pile); } catch { /* pile as-is this frame */ }
    }
  }
  /** Resolve camera/player reference point + ride into module scratch. */
  private resolveRefs(): boolean {
    const cam = this.game.gfx?.camera?.position ?? this.game.player?.position;
    if (!cam) return false;
    _cx = cam.x; _cz = cam.z;
    const pp = this.game.player?.position;
    _px = pp ? pp.x : _cx; _pz = pp ? pp.z : _cz;
    this.resolveRide();
    return true;
  }
  private scan(pile: Blip[]) {
    const list = this.entries;
    for (let i = 0; i < list.length; i++) list[i].misses++;
    if (pile.length === 0) {
      this.prune();
      return;
    }
    if (!this.resolveRefs()) return;
    this.scannedLast = pile.length;
    this.filteredLast = 0; this.cappedLast = false;
    this.capDroppedLast = 0; this.capDupLast = 0; this.capExemptLast = 0;
    this.fadedLast = 0;
    let hidden = 0;
    let faded = 0;
    let w = 0;
    for (let i = 0; i < pile.length; i++) {
      const blip = pile[i];
      const idx = this.findEntry(blip, false);
      const e = idx >= 0 ? list[idx] : this.takeEntry();
      const orig = idx >= 0 ? e.size : blip.size ?? 8;
      const dx = blip.x - _cx;
      const dz = blip.z - _cz;
      const d2 = Number.isFinite(dx) && Number.isFinite(dz) ? dx * dx + dz * dz : Infinity;
      e.ref = blip;
      e.x = blip.x;
      e.z = blip.z;
      e.color = blip.color;
      e.size = orig;
      e.misses = 0;
      // Nearest rule wins, in order: critical/objective, then near/ride
      // guard, then distance with HIDE/FULL hysteresis. Only write the
      // blip's size when it actually changes; drop hidden ones here.
      if (this.isCritical(blip) || d2 <= FULL_R2 || this.nearGuard(blip.x, blip.z, _cx, _cz, _px, _pz) || this.isRideBlip(blip.x, blip.z)) {
        e.state = FULL;
        e.fade = 1;
        if (blip.size !== orig) blip.size = orig;
      } else if (d2 > HIDE_R2) {
        e.state = HIDDEN;
        e.fade = 1;
        hidden++;
        continue; // dropped: no write-index slot
      } else if (e.state === HIDDEN) {
        // Hysteresis: a hidden blip stays hidden until inside FULL_R.
        e.fade = 1;
        hidden++;
        continue;
      } else {
        e.state = FADED;
        e.fade = 1 - (1 - FADE_MIN) * ((Math.sqrt(d2) - FULL_R) / (HIDE_R - FULL_R));
        faded++;
        const ns = Math.max(2, orig * e.fade);
        if (blip.size !== ns) blip.size = ns;
      }
      if (w !== i) pile[w] = blip;
      w++;
    }
    if (w !== pile.length) {
      pile.length = w;
      this.filteredLast = hidden;
      this.filteredTotal += hidden;
    }
    this.hidden = hidden;
    this.faded = faded;
    this.fadedLast = faded;
    this.anyFadedOrHidden = hidden > 0 || faded > 0;
    if (pile.length > CAP) this.cap(pile);
    this.prune();
    this.scans++;
  }
  private apply(pile: Blip[]) {
    if (!this.resolveRefs()) return;
    let w = 0;
    let dropped = 0;
    let faded = 0;
    for (let i = 0; i < pile.length; i++) {
      const blip = pile[i];
      const idx = this.findEntry(blip, true);
      if (idx < 0) {
        if (w !== i) pile[w] = blip;
        w++;
        continue;
      }
      const e = this.entries[idx];
      if (this.isCritical(blip) || this.nearGuard(blip.x, blip.z, _cx, _cz, _px, _pz) || this.isRideBlip(blip.x, blip.z)) {
        if (blip.size !== e.size) blip.size = e.size;
        if (w !== i) pile[w] = blip;
        w++;
        continue;
      }
      if (e.state === HIDDEN) {
        dropped++;
        continue;
      }
      if (e.state === FADED) { const ns = Math.max(2, e.size * e.fade); if (blip.size !== ns) blip.size = ns; faded++; }
      else if (blip.size !== e.size) blip.size = e.size;
      if (w !== i) pile[w] = blip;
      w++;
    }
    if (dropped > 0) {
      pile.length = w;
      this.filteredLast = dropped;
      this.filteredTotal += dropped;
    }
    this.fadedLast = faded;
  }
  private cap(pile: Blip[]) {
    const n = pile.length;
    if (!this.resolveRefs()) return;
    const slots = this.capSlots;
    if (n > slots.length) {
      for (let i = slots.length; i < n; i++) {
        slots.push({ blip: { x: 0, z: 0, color: '' }, d2: 0, idx: 0, keep: false, exempt: false });
      }
    }
    let exempt = 0;
    for (let i = 0; i < n; i++) {
      const b = pile[i];
      const s = slots[i];
      s.blip = b;
      s.idx = i;
      const dx = b.x - _cx;
      const dz = b.z - _cz;
      s.d2 = Number.isFinite(dx) && Number.isFinite(dz) ? dx * dx + dz * dz : Infinity;
      s.exempt = this.isCritical(b) || this.nearGuard(b.x, b.z, _cx, _cz, _px, _pz) || this.isRideBlip(b.x, b.z);
      if (s.exempt) exempt++;
      s.keep = false;
    }
    this.capExemptLast = exempt;
    // Distance-sorted selection into module scratch via insertion (n is
    // the overflow pile, typically tens). slots[] stays in pile order, so
    // the write-back below preserves push order - no second sort.
    _kept.length = 0;
    for (let i = 0; i < n; i++) {
      const s = slots[i];
      let j = _kept.length;
      while (j > 0 && (_kept[j - 1].d2 > s.d2 || (_kept[j - 1].d2 === s.d2 && _kept[j - 1].idx > s.idx))) {
        _kept[j] = _kept[j - 1];
        j--;
      }
      _kept[j] = s;
    }
    let kept = 0;
    let dups = 0;
    for (let k = 0; k < _kept.length; k++) {
      const s = _kept[k];
      if (s.exempt) {
        s.keep = true;
        continue;
      }
      if (kept >= CAP) continue;
      let dup = false;
      for (let j = 0; j < k && !dup; j++) {
        if (!_kept[j].keep) continue;
        const dx = s.blip.x - _kept[j].blip.x;
        const dz = s.blip.z - _kept[j].blip.z;
        if (dx * dx + dz * dz <= DUP_R2) dup = true;
      }
      if (dup) { dups++; continue; }
      s.keep = true;
      kept++;
    }
    this.capDupLast = dups;
    this.capDupTotal += dups;
    let w = 0;
    for (let i = 0; i < n; i++) {
      if (slots[i].keep) {
        if (w !== i) pile[w] = slots[i].blip;
        w++;
      }
    }
    pile.length = w;
    this.capDroppedLast = n - w;
    if (this.capDroppedLast > 0) {
      this.cappedLast = true;
      this.capDroppedTotal += this.capDroppedLast;
    }
  }
  private nearGuard(x: number, z: number, cx: number, cz: number, px: number, pz: number): boolean {
    const dcx = x - cx;
    const dcz = z - cz;
    if (dcx * dcx + dcz * dcz <= NEAR_R2) return true;
    const dpx = x - px;
    const dpz = z - pz;
    return dpx * dpx + dpz * dpz <= NEAR_R2;
  }
  private resolveRide(): void {
    const ride: any = this.game.player?.vehicle ?? (this.game as any).flying ?? null;
    const pos = ride?.position ?? ride?.mesh?.position ?? ride?.root?.position ?? ride?.model?.group?.position;
    if (pos && Number.isFinite(pos.x) && Number.isFinite(pos.z)) {
      this.rideX = pos.x;
      this.rideZ = pos.z;
      this.hasRide = true;
    } else {
      this.hasRide = false;
    }
  }
  private isRideBlip(x: number, z: number): boolean {
    if (!this.hasRide) return false;
    const dx = x - this.rideX;
    const dz = z - this.rideZ;
    return dx * dx + dz * dz <= RIDE_R2;
  }
  private isCritical(blip: Blip): boolean {
    if ((blip.size ?? 0) >= PROTECTED_SIZE) return true;
    const c = blip.color;
    if (!c || c.length < 7 || c.charCodeAt(0) !== 35) return false; // '#rrggbb'
    const r = parseInt(c.slice(1, 3), 16);
    const g = parseInt(c.slice(3, 5), 16);
    const b = parseInt(c.slice(5, 7), 16);
    if (!Number.isFinite(r) || !Number.isFinite(g) || !Number.isFinite(b)) return false;
    if (r >= 240 && g >= 170 && b <= 120) return true; // mission gold
    if (r >= 200 && g <= 115 && b <= 115 && (this.game.wanted?.level ?? 0) > 0) return true; // wanted red
    return false;
  }
  private findEntry(blip: Blip, proximity: boolean): number {
    // One pass over the entry cache: identity first, then exact
    // position+color+size, then a faded-size match at the same spot,
    // then (replay only) a nearby moved match. Was four full passes.
    const list = this.entries;
    const size = blip.size ?? 8;
    let best = -1;
    let bestPrio = 0; // 1 = same spot, smaller size; 2 = nearby
    for (let i = 0; i < list.length; i++) {
      const e = list[i];
      if (e.ref === blip) return i;
      if (e.x === blip.x && e.z === blip.z && e.color === blip.color) {
        if (e.size === size) return i;
        if (size < e.size && bestPrio !== 1) { best = i; bestPrio = 1; }
        continue;
      }
      if (proximity && bestPrio === 0 && e.color === blip.color && size <= e.size) {
        const dx = e.x - blip.x;
        const dz = e.z - blip.z;
        if (dx * dx + dz * dz <= MOVE_R2) { best = i; bestPrio = 2; }
      }
    }
    return best;
  }
  private takeEntry(): Entry {
    const list = this.entries;
    if (list.length < 1024) {
      const e: Entry = { ref: null, x: 0, z: 0, color: '', size: 8, state: FULL, fade: 1, misses: 0 };
      list.push(e);
      return e;
    }
    let stalest = 0;
    for (let i = 1; i < list.length; i++) if (list[i].misses > list[stalest].misses) stalest = i;
    return list[stalest];
  }
  private prune() {
    const list = this.entries;
    for (let i = list.length - 1; i >= 0; i--) {
      if (list[i].misses > GRACE_SCANS) {
        list[i] = list[list.length - 1];
        list.length--;
      }
    }
  }
  debug() {
    return {
      active: !this.disposed,
      visible: !this.disposed,
      blips: this.game.frameBlips?.length ?? 0,
      entries: this.entries.length,
      hidden: this.hidden,
      faded: this.faded,
      fadedLast: this.fadedLast,
      filtered: this.filteredLast,
      filteredTotal: this.filteredTotal,
      scans: this.scans,
      scannedLast: this.scannedLast,
      fullRadius: FULL_R,
      hideRadius: HIDE_R,
      nearRadius: NEAR_R,
      hysteresis: HIDE_R - FULL_R,
      protectedSize: PROTECTED_SIZE,
      cap: CAP,
      capped: this.cappedLast,
      capDropped: this.capDroppedLast,
      capDroppedLast: this.capDroppedLast,
      capDroppedTotal: this.capDroppedTotal,
      capDuplicates: this.capDupLast,
      capDuplicatesTotal: this.capDupTotal,
      capExempt: this.capExemptLast,
      capPeak: this.capPeak,
      hasRide: this.hasRide,
      wanted: this.game.wanted?.level ?? 0,
    };
  }
  dispose() {
    this.disposed = true;
    this.entries.length = 0;
    this.capSlots.length = 0;
    delete (this.game as any).blipConsolidated;
  }
}

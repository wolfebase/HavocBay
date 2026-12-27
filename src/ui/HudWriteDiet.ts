/**
 * [P11] HUD write diet - identical text, zero DOM churn.
 *
 * DomDedupe (src/render/DomDedupe.ts) already makes an identical
 * textContent write a no-op by checking the live DOM child. That check
 * runs on every write, for every element, forever. This system layers a
 * cheaper, id-keyed audit *on top* of DomDedupe - it never replaces it:
 *
 *  - It wraps the setter DomDedupe installed (guarded, once), so the
 *    native -> DomDedupe -> this chain still owns the final write.
 *  - Per element id it caches the last string actually accepted. An
 *    identical repeat is dropped here, before DomDedupe even runs.
 *  - Non-urgent widgets (fps, clock, minimap district labels) are
 *    throttled to 4 Hz: attempts inside the 250 ms window are dropped
 *    without updating the cache, so the writer's next attempt (every
 *    frame) lands the fresh value as soon as the window opens.
 *    Toasts, prompts, hull/damage text and everything else stay
 *    immediate - urgency is the default, throttling is opt-in by id.
 *  - A 1 Hz audit rolls a per-id write counter and flags any element
 *    written more than 20 times in a second as a hotspot, for debug().
 *
 * Only id-bearing elements are tracked; elements with child elements
 * fall straight through (their textContent is not a plain leaf).
 * Never writes innerHTML or style.cssText per frame: the only DOM it
 * touches is a status chip, once per second and only when its string
 * changed. String compare only, no per-frame allocation in the hot
 * path (Map entry created once per id).
 */
import type { Game } from '../core/Game';

const THROTTLE_S = 0.25; // 4 Hz
const HOTSPOT_PER_SEC = 20;
const AUDIT_S = 1;

/** Throttled to 4 Hz. Toasts, prompts, damage/hull text stay immediate. */
const THROTTLED = new Set([
  'fps', 'clock', 'map-district', 'district', 'elev',
]);

interface Slot {
  last: string;
  lastWriteAt: number; // performance.now() seconds
  writes: number; // writes in the current audit window
}

export class HudWriteDiet {
  private installed = false;
  private writes = 0;
  private skipped = 0;
  private throttledSkips = 0;
  private accepted = 0;
  private slots = new Map<string, Slot>();
  private auditTimer = AUDIT_S;
  private auditWrites = 0;
  private auditSkipped = 0;
  private hotspots: { id: string; perSec: number }[] = [];
  private chip: HTMLElement | null = null;
  private lastChip = '';

  constructor(private game: Game) {
    (game as any).hudDiet = this;
    try {
      if (new URLSearchParams(location.search).get('huddiet') === '0') return;
    } catch { /* default on */ }
    this.install();
    this.makeChip();
  }

  /** Wrap the current textContent setter (DomDedupe's, if installed). */
  private install(): void {
    if (typeof Node === 'undefined') return;
    const P = Node.prototype as any;
    if (P.__hbHudDiet) return;
    const desc = Object.getOwnPropertyDescriptor(Node.prototype, 'textContent');
    if (!desc || !desc.set || !desc.get || !desc.configurable) return;
    const prevSet = desc.set;
    const self = this;
    Object.defineProperty(Node.prototype, 'textContent', {
      configurable: true,
      enumerable: desc.enumerable,
      get: desc.get,
      set(this: Node, v: unknown) {
        self.auditWrite(this, v, prevSet);
      },
    });
    P.__hbHudDiet = true;
    this.installed = true;
  }

  private auditWrite(node: Node, v: unknown, prevSet: (this: Node, v: unknown) => void): void {
    if (node.nodeType !== 1) { prevSet.call(node, v); return; }
    const el = node as Element;
    const id = el.id;
    if (!id) { prevSet.call(node, v); return; }
    const s = v == null ? '' : String(v);
    // Non-leaf (child elements): not a plain text write - let DomDedupe decide.
    const f = node.firstChild;
    if (f && f.nodeType !== 3) { prevSet.call(node, v); return; }
    this.writes++;
    let slot = this.slots.get(id);
    if (!slot) {
      slot = { last: '\u0000', lastWriteAt: -1e9, writes: 0 };
      this.slots.set(id, slot);
    }
    slot.writes++;
    if (slot.last === s) { this.skipped++; return; }
    if (THROTTLED.has(id)) {
      const now = performance.now() / 1000;
      if (now - slot.lastWriteAt < THROTTLE_S) { this.throttledSkips++; this.skipped++; return; }
      slot.lastWriteAt = now;
    }
    slot.last = s;
    this.accepted++;
    prevSet.call(node, v);
  }

  /** Status chip in the HUD top-left region: 1 Hz, changed strings only. */
  private makeChip(): void {
    try {
      const host: HTMLElement | null =
        (this.game as any).hud?.region?.('tl') ?? document.getElementById('ui');
      if (!host || document.getElementById('hud-diet')) return;
      const chip = document.createElement('div');
      chip.id = 'hud-diet';
      chip.className = 'panel';
      // One-time style only; never touched again.
      chip.style.fontSize = '11px';
      chip.style.opacity = '0.75';
      chip.style.pointerEvents = 'none';
      host.appendChild(chip);
      this.chip = chip;
    } catch { /* HUD not ready: audit still runs, chip is cosmetic */ }
  }

  private rollAudit(): void {
    this.auditWrites = 0;
    this.auditSkipped = this.skipped;
    this.hotspots.length = 0;
    for (const [id, slot] of this.slots) {
      this.auditWrites += slot.writes;
      if (slot.writes > HOTSPOT_PER_SEC) this.hotspots.push({ id, perSec: slot.writes });
      slot.writes = 0;
    }
    this.hotspots.sort((a, b) => b.perSec - a.perSec);
    if (this.hotspots.length > 8) this.hotspots.length = 8;
  }

  update(dt: number): void {
    this.auditTimer -= dt;
    if (this.auditTimer > 0) return;
    this.auditTimer = AUDIT_S;
    if (!this.installed) return;
    this.rollAudit();
    if (!this.chip) return;
    const chip = `HUD DIET ${this.auditWrites}/s skipped ${this.skipped} hot ${this.hotspots.length}`;
    if (chip !== this.lastChip) {
      this.lastChip = chip;
      this.chip.textContent = chip;
    }
  }

  /** Immediate, deduped write for HUD owners that want the diet explicitly. */
  write(el: HTMLElement | null | undefined, text: string): void {
    if (el) el.textContent = text;
  }

  debug(): {
    active: boolean; visible: boolean; writes: number; skipped: number;
    accepted: number; throttledSkips: number; tracked: number;
    hotspots: { id: string; perSec: number }[];
    domDedupeWrites: number; domDedupeSkipped: number;
  } {
    const dd = (globalThis as any).__domDedupe;
    return {
      active: this.installed,
      visible: !!this.chip,
      writes: this.writes,
      skipped: this.skipped,
      accepted: this.accepted,
      throttledSkips: this.throttledSkips,
      tracked: this.slots.size,
      hotspots: this.hotspots.map((h) => ({ ...h })),
      domDedupeWrites: dd ? dd.writes : 0,
      domDedupeSkipped: dd ? dd.skipped : 0,
    };
  }
}

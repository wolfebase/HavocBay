// Generic per-frame DOM write diet (perf). Imported for its side effect at the top of Game.ts.
//
// ~480 feature files set `el.textContent = …` from their update(), most of them every frame with the same string. Even an
// identical textContent write replaces the element's text node: a childList mutation that dirties style + layout for
// the frame (paid by the browser outside game.prof). This makes an identical write a no-op, but ONLY when it is
// exactly equivalent: the element's sole child is a text node holding the same string (or it has no children and the
// new value is empty). Anything else (child elements, different text) goes through the native setter unchanged.
//
// Flag: ?domdedupe=0 disables it (bypass=true at runtime for A/B). Stats: (globalThis as any).__domDedupe {writes, skipped}.
export const domDedupe = { enabled: false, bypass: false, writes: 0, skipped: 0 };

(function install() {
  try {
    if (typeof Node === 'undefined') return;
    try { if (new URLSearchParams(location.search).get('domdedupe') === '0') return; } catch { /* default on */ }
    const P = Node.prototype as any;
    if (P.__domDedupe) return;
    const desc = Object.getOwnPropertyDescriptor(Node.prototype, 'textContent');
    if (!desc || !desc.set || !desc.get || !desc.configurable) return;
    const nativeSet = desc.set;
    Object.defineProperty(Node.prototype, 'textContent', {
      configurable: true,
      enumerable: desc.enumerable,
      get: desc.get,
      set(this: Node, v: unknown) {
        domDedupe.writes++;
        if (this.nodeType === 1 && !domDedupe.bypass) {
          const s = v == null ? '' : String(v);
          const f = this.firstChild;
          if (f ? (f === this.lastChild && f.nodeType === 3 && (f as Text).data === s) : s === '') { domDedupe.skipped++; return; }
        }
        nativeSet.call(this, v);
      },
    });
    P.__domDedupe = true;
    domDedupe.enabled = true;
  } catch (e) { console.warn('[DomDedupe] not installed', e); }
})();

(globalThis as any).__domDedupe = domDedupe;

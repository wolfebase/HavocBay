/** Tiny write-on-change DOM helpers: no DOM read/write when the value is unchanged (keeps per-frame HUD cost near zero). */
const last = new WeakMap<object, Record<string, unknown>>();
const slot = (e: object) => { let m = last.get(e); if (!m) { m = {}; last.set(e, m); } return m; };

export function setText(e: HTMLElement | SVGElement, s: string) { const m = slot(e); if (m.t !== s) { m.t = s; e.textContent = s; } }
export function setHtml(e: HTMLElement, s: string) { const m = slot(e); if (m.h !== s) { m.h = s; e.innerHTML = s; } }
export function setDisplay(e: HTMLElement, v: string) { const m = slot(e); if (m.d !== v) { m.d = v; e.style.display = v; } }
export function setStyle(e: HTMLElement, prop: 'width' | 'opacity' | 'fontSize' | 'transform', v: string) { const m = slot(e); if (m[prop] !== v) { m[prop] = v; e.style[prop] = v; } }
export function setClass(e: Element, cls: string, on: boolean) { const m = slot(e); const k = 'c:' + cls; if (m[k] !== on) { m[k] = on; e.classList.toggle(cls, on); } }
export function setAttr(e: Element, name: string, v: string) { const m = slot(e); const k = 'a:' + name; if (m[k] !== v) { m[k] = v; e.setAttribute(name, v); } }

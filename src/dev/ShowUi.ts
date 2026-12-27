import '../ui/show.css';
/**
 * What the stream show writes on the picture: one line of text at a time (lower third, right of the LOCAL MODEL panel), a small
 * station mark, and the before / after wipe for new work. The class `show` on <body> clears everything else off the picture
 * (rules in src/ui/show.css); mission tests take it off for their own HUD. Off with ?show=0.
 */
export class ShowUi {
  private box = document.createElement('div');
  private over = document.createElement('b'); private head = document.createElement('h2'); private sub = document.createElement('p');
  private till = 0; private wait = 0;
  private wipe: { el: HTMLCanvasElement; line: HTMLElement; tag: HTMLElement } | null = null;

  constructor(private canvas: HTMLElement) {
    this.box.id = 'hb-show-title'; this.box.className = 'show-on'; this.box.append(this.over, this.head, this.sub);
    const bug = document.createElement('div'); bug.id = 'hb-show-bug'; bug.className = 'show-on'; bug.textContent = 'HAVOC BAY';
    document.body.append(this.box, bug);
    document.body.classList.add('show-lm');
    this.on(true);
  }
  on(v: boolean) { document.body.classList.toggle('show', v); document.body.classList.remove('show-mission'); }
  /** a mission scene: its objective on top, its subtitle below, the map; nothing of other activities */
  mission() { this.on(false); document.body.classList.add('show-mission'); }

  title(over: string, head: string, sub: string, secs: number) {
    this.over.textContent = over; this.head.textContent = head; this.sub.textContent = sub;
    this.box.classList.toggle('long', head.length > 26);
    this.box.classList.remove('up'); void this.box.offsetWidth;
    clearTimeout(this.wait); this.wait = window.setTimeout(() => this.box.classList.add('up'), 550); // when the last picture has dissolved
    this.till = performance.now() + 550 + secs * 1000;
  }
  private mark: HTMLElement | null = null;
  /** the small REPLAY sign */
  replay(on: boolean) {
    if (!this.mark) { if (!on) return; this.mark = document.createElement('div'); this.mark.id = 'hb-show-replay'; this.mark.className = 'show-on'; this.mark.textContent = 'REPLAY'; document.body.append(this.mark); }
    if (on) this.hide(); this.mark.classList.toggle('up', on);
  }
  hide() { this.till = 0; clearTimeout(this.wait); this.box.classList.remove('up'); }
  tick() { if (this.till && performance.now() > this.till) this.hide(); }

  /** lay the picture without the new work over the live one; go() wipes it away */
  before(c: HTMLCanvasElement) {
    this.clear();
    const line = document.createElement('i'), tag = document.createElement('span');
    c.className = 'show-before show-on'; line.id = 'hb-show-line'; tag.id = 'hb-show-tag'; // hb-*: LayoutGuard leaves them alone
    line.className = 'show-line show-on'; tag.className = 'show-tag show-on'; tag.textContent = 'BEFORE';
    this.canvas.parentElement!.insertBefore(c, this.canvas.nextSibling);
    document.body.append(line, tag);
    this.wipe = { el: c, line, tag };
  }
  go() {
    const w = this.wipe; if (!w) return;
    w.el.classList.add('go'); w.line.classList.add('go'); w.tag.classList.add('go');
    setTimeout(() => { if (this.wipe === w) this.clear(); }, 1300);
  }
  clear() { const w = this.wipe; if (!w) return; this.wipe = null; w.el.remove(); w.line.remove(); w.tag.remove(); w.el.width = w.el.height = 1; }
}

/** a feed line -> a short name and the rest. "Fossil Dig Layer: hold to dig four strata, ..." */
export function splitText(t: string): [string, string] {
  const s = t.replace(/\s+/g, ' ').trim(), m = /^(.{4,42}?)(?: is live)?(?:: | [-–—] |, | now | in the | at the )(.*)$/i.exec(s);
  let head = m ? m[1] : s, rest = m ? m[2] : '';
  if (!m && head.length > 42) {
    // no comma or colon to cut at: before a joining word if there is one, else at 40 letters, and never leave "... bursts on the" standing
    const j = /^(.{12,42}?) (?=(?:with|where|that|which|from|on|and|for|so|to|moved|folded) )/i.exec(head), k = j ? j[1].length : head.lastIndexOf(' ', 40);
    rest = head.slice(k + 1); head = head.slice(0, k);
    for (let e; (e = / (?:the|an?|of|on|in|to|with|and|for|at|from|by|its|your|is|are)$/i.exec(head));) { rest = e[0].trim() + ' ' + rest; head = head.slice(0, e.index); }
  }
  if (m) head = head.replace(/ (?:is|are|has|have)$/i, ''); if (/^live[.!]?$/i.test(rest)) rest = '';
  if (rest.length > 92) { const k = rest.lastIndexOf(' ', 90); rest = rest.slice(0, k > 40 ? k : 90).replace(/[,;:\- ]+$/, '') + '…'; }
  return [head, rest ? rest.charAt(0).toUpperCase() + rest.slice(1) : ''];
}

/** share of the picture that differs between two canvases (64 x 36 samples), 0-1 */
export function difference(a: HTMLCanvasElement, b: HTMLCanvasElement): number {
  const W = 64, H = 36, c = document.createElement('canvas'); c.width = W; c.height = H * 2;
  const x = c.getContext('2d', { willReadFrequently: true }); if (!x) return 0;
  x.drawImage(a, 0, 0, W, H); x.drawImage(b, 0, H, W, H);
  const d = x.getImageData(0, 0, W, H * 2).data, n = W * H * 4; let k = 0;
  for (let i = 0; i < n; i += 4) if (Math.abs(d[i] - d[i + n]) + Math.abs(d[i + 1] - d[i + n + 1]) + Math.abs(d[i + 2] - d[i + n + 2]) > 40) k++;
  return k / (W * H);
}

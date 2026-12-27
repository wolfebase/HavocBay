import type { Game } from '../core/Game';

/**
 * Showreel cuts without black. The last rendered picture is copied onto a canvas that lies over the game and under the HUD,
 * slowly pushing in, while the showreel teleports, streams and tries camera positions behind it; then it dissolves into the
 * new shot. A wall-clock watchdog (own timer, so it survives exceptions in the frame loop) caps both this still and the old
 * black fade.
 */
export const BLACK_MS = 1500, STILL_MS = 8000;

export class StillCut {
  /** the still covers the game picture right now */
  up = false;
  /** caps that were hit, newest first (goes out with the health report, src/main.ts) */
  caps: { at: number; what: string }[] = [];
  longest = 0;
  private el = document.createElement('canvas');
  private ctx: CanvasRenderingContext2D | null = null;
  private wanted = false;
  private since = 0;
  private timer = 0;
  private blackAt = 0;

  constructor(private game: Game, private fade: HTMLElement, private stuck: () => void) {
    this.el.style.cssText = 'position:fixed;inset:0;width:100%;height:100%;pointer-events:none;opacity:0;display:none;';
    const src = game.gfx.renderer.domElement;
    src.parentElement?.insertBefore(this.el, src.nextSibling);
    const gfx = game.gfx as any, orig = gfx.render.bind(gfx);
    gfx.render = (dt: number) => { orig(dt); if (this.wanted) this.grab(src); if (this.shots.length) this.shoot(src); }; // the drawing buffer is only readable in the task that drew it
    setInterval(() => this.watch(), 200);
  }

  get age() { return this.up ? performance.now() - this.since : 0; }

  /** cover the picture with the frame that is rendered next (a still that is already up stays) */
  want() { if (!this.up) this.wanted = true; }

  private shots: { w: number; cb: (c: HTMLCanvasElement) => void }[] = [];
  /** a copy of the next rendered picture, `w` pixels wide */
  snap(w: number, cb: (c: HTMLCanvasElement) => void) { this.shots.push({ w, cb }); }
  private shoot(src: HTMLCanvasElement) {
    for (const s of this.shots.splice(0)) {
      try {
        const c = document.createElement('canvas'); c.width = Math.min(s.w, src.width); c.height = Math.round(c.width * src.height / src.width);
        c.getContext('2d', { alpha: false })!.drawImage(src, 0, 0, c.width, c.height); s.cb(c);
      } catch (e) { console.warn('[showreel] snap', e); }
    }
  }

  private grab(src: HTMLCanvasElement) {
    this.wanted = false;
    try {
      if (this.el.width !== src.width || this.el.height !== src.height) { this.el.width = src.width; this.el.height = src.height; }
      this.ctx ??= this.el.getContext('2d', { alpha: false });
      if (!this.ctx) return;
      this.ctx.drawImage(src, 0, 0);
    } catch (e) { console.warn('[showreel] no still, hard cut', e); return; }
    clearTimeout(this.timer);
    const s = this.el.style;
    s.transition = 'none'; s.transform = 'scale(1)'; s.opacity = '1'; s.display = 'block';
    void this.el.offsetWidth;
    s.transition = `transform ${STILL_MS}ms linear`; s.transform = 'scale(1.09)';
    this.up = true; this.since = performance.now();
  }

  /** dissolve into the live picture after `delay` ms (lets the new place stream in first) */
  release(delay = 0) {
    this.wanted = false;
    if (!this.up) return;
    this.longest = Math.max(this.longest, this.age); this.up = false;
    clearTimeout(this.timer);
    this.timer = window.setTimeout(() => {
      this.el.style.transition = `opacity .45s ease, transform ${STILL_MS}ms linear`; this.el.style.opacity = '0';
      this.timer = window.setTimeout(() => { this.el.style.display = 'none'; }, 500);
    }, delay);
  }

  private watch() {
    const now = performance.now();
    if (this.fade.style.opacity !== '1' || !(this.game as any).started) this.blackAt = 0;
    else if (!this.blackAt) this.blackAt = now;
    else if (now - this.blackAt > BLACK_MS) { this.cap(`black fade up for ${Math.round(now - this.blackAt)} ms`); this.fade.style.opacity = '0'; this.blackAt = 0; }
    if (this.age > STILL_MS) { this.cap(`still up for ${Math.round(this.age)} ms`); this.release(); try { this.stuck(); } catch (e) { console.warn('[showreel] recovery', e); } }
  }

  private cap(what: string) {
    console.warn('[showreel] cap hit: ' + what);
    this.caps.unshift({ at: Date.now(), what }); if (this.caps.length > 10) this.caps.length = 10;
  }
}

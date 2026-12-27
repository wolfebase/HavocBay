import * as THREE from 'three';
import type { Game } from '../core/Game';
import { CONTACTS } from './content/contacts';

/** A small quiet name over the head of a waiting contact, within 12 m; not during a talk, not behind a wall of other text (the show's title). */
const FAR = 12, _v = new THREE.Vector3();
interface Tag { el: HTMLElement; key: string; on: boolean; x: number; y: number; w: number }

export class ContactTags {
  private tags: Tag[] = [];
  private title: HTMLElement | null = null; private box: DOMRect | null = null; private t = 0; private arrow: DOMRect | null = null;

  private make(): Tag {
    const el = document.createElement('div'); el.className = 'hb-name-tag';
    el.style.cssText = 'position:fixed;left:0;top:0;z-index:12;pointer-events:none;white-space:nowrap;opacity:0;transition:opacity .25s;font:600 clamp(12px,1.9vmin,20px)/1.2 var(--hb-font,var(--f-body,system-ui,sans-serif));letter-spacing:.02em;color:#fff;padding:.15em .6em;border-radius:1em;background:rgba(8,12,18,.5);text-shadow:0 1px 3px rgba(0,0,0,.8)';
    (document.getElementById('ui') ?? document.body).append(el);
    const t = { el, key: '', on: false, x: -1, y: -1, w: 0 }; this.tags.push(t); return t;
  }

  update(g: Game, people: { key: string; x: number; y: number; z: number }[], talking: boolean, dt: number) {
    if (!people.length && !this.tags.length) return;
    this.t -= dt;
    if (this.t <= 0) { this.t = 0.3; this.title = document.getElementById('hb-show-title'); this.box = this.title?.classList.contains('up') ? this.title.getBoundingClientRect() : null;
      const a = document.getElementById('mh-arrow'), n = a && a.style.display !== 'none' ? a.querySelector('.d') : null; this.arrow = n ? n.getBoundingClientRect() : null; }
    const pp = g.player.position, cam = g.gfx.camera, W = innerWidth, H = innerHeight;
    for (let i = 0; i < people.length || i < this.tags.length; i++) {
      const p = people[i], t = this.tags[i] ?? this.make(); let on = false;
      const name = p ? (CONTACTS as Record<string, { name: string }>)[p.key]?.name : undefined;
      if (p && name && !talking && !g.dead && Math.hypot(p.x - pp.x, p.z - pp.z) < FAR && Math.hypot(p.x - cam.position.x, p.z - cam.position.z) < FAR + 8) {
        if (t.key !== p.key) { t.key = p.key; t.el.textContent = name; t.w = t.el.offsetWidth; t.x = -1; }
        _v.set(p.x, p.y + 2.02, p.z).project(cam);
        const x = (_v.x + 1) / 2 * W, b = this.box, a = this.arrow; let y = (1 - _v.y) / 2 * H;
        if (a && x + t.w / 2 > a.left && x - t.w / 2 < a.right && y > a.top - 38 && y - 24 < a.bottom) y = a.top - 42; // above the yellow arrow and its metres
        on = _v.z < 1 && x > t.w && x < W - t.w && y > H * 0.12 && y < H * 0.8 && !(b && x + t.w / 2 > b.left - 8 && x - t.w / 2 < b.right + 8 && y > b.top - 8 && y - 30 < b.bottom);
        if (on && (Math.abs(x - t.x) > 0.4 || Math.abs(y - t.y) > 0.4)) { t.x = x; t.y = y; t.el.style.transform = `translate(${x.toFixed(1)}px,${y.toFixed(1)}px) translate(-50%,-100%)`; }
      }
      if (on !== t.on) { t.on = on; t.el.style.opacity = on ? '1' : '0'; }
    }
  }
}

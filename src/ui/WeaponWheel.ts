import type { Game } from '../core/Game';
import { WEAPONS } from '../systems/Weapons';

const R = 128;

/** Hold KeyQ on foot: radial weapon selector, slow-mo 0.3, mouse direction picks the slot, release to equip. */
export class WeaponWheel {
  open = false;
  private root: HTMLElement;
  private slots: HTMLElement[] = [];
  private label: HTMLElement;
  private cx = 0;
  private cy = 0;
  private sel = -1;
  private slowed = false;

  constructor(private game: Game) {
    this.root = document.createElement('div');
    this.root.style.cssText = 'position:absolute;inset:0;pointer-events:none;display:none;background:radial-gradient(circle at 50% 50%,rgba(0,0,0,.55),rgba(0,0,0,.15) 60%);';
    const ring = document.createElement('div');
    ring.style.cssText = 'position:absolute;left:50%;top:50%;width:0;height:0;';
    const n = WEAPONS.length;
    for (let i = 0; i < n; i++) {
      const a = (i / n) * Math.PI * 2 - Math.PI / 2;
      const el = document.createElement('div');
      el.style.cssText = `position:absolute;left:${Math.cos(a) * R - 54}px;top:${Math.sin(a) * R - 26}px;width:108px;height:52px;border:2px solid rgba(255,255,255,.35);border-radius:10px;background:rgba(10,12,18,.72);color:#fff;font:700 15px Rajdhani,sans-serif;letter-spacing:1px;display:flex;flex-direction:column;align-items:center;justify-content:center;text-transform:uppercase;transition:transform .08s,border-color .08s;`;
      ring.appendChild(el);
      this.slots.push(el);
    }
    this.label = document.createElement('div');
    this.label.style.cssText = "position:absolute;left:-120px;top:-14px;width:240px;text-align:center;color:#ffd45a;font:34px 'Bebas Neue',sans-serif;letter-spacing:3px;";
    ring.appendChild(this.label);
    this.root.appendChild(ring);
    document.getElementById('ui')!.appendChild(this.root);
  }

  update(dt: number, allowed: boolean, current: number, ammo: number[], reserve: number[], owned?: boolean[]): number {
    const g = this.game, inp = g.input;
    const want = allowed && inp.down('KeyQ');
    let pick = -1;
    if (want && !this.open) {
      this.open = true; this.cx = 0; this.cy = 0; this.sel = current;
      this.root.style.display = 'block';
    }
    if (this.open && want) {
      this.cx += inp.mouseDX; this.cy += inp.mouseDY;
      const l = Math.hypot(this.cx, this.cy);
      if (l > 150) { this.cx *= 150 / l; this.cy *= 150 / l; }
      inp.mouseDX = 0; inp.mouseDY = 0; // keep the camera still while choosing
      if (l > 28) {
        const a = Math.atan2(this.cy, this.cx) + Math.PI / 2;
        this.sel = Math.round(((a + Math.PI * 2) % (Math.PI * 2)) / (Math.PI * 2) * WEAPONS.length) % WEAPONS.length;
      }
      if (!g.dead && g.timeScale > 0.31) { g.timeScale = 0.3; this.slowed = true; }
      this.slots.forEach((el, i) => {
        const w = WEAPONS[i], on = i === this.sel;
        el.style.borderColor = on ? '#ffd45a' : i === current ? 'rgba(120,220,255,.8)' : 'rgba(255,255,255,.35)';
        el.style.transform = on ? 'scale(1.18)' : 'scale(1)';
        el.style.opacity = !owned || owned[i] ? '1' : '0.3';
        const rounds = w.mag === Infinity ? '' : `${ammo[i]} / ${reserve[i]}`;
        el.innerHTML = `<span>${w.name}</span><span style="opacity:.6;font-size:12px">${rounds}</span>`;
      });
      this.label.textContent = WEAPONS[this.sel].name;
    }
    if (this.open && !want) {
      this.open = false;
      this.root.style.display = 'none';
      pick = this.sel;
      if (this.slowed) { if (!g.dead) g.timeScale = 1; this.slowed = false; }
    }
    void dt;
    return pick;
  }
}

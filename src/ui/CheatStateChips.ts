import type { Game, System } from '../core/Game';

/** Small "GOD ON" / "SLOW-MO 0.3x" chips under the minimap, visible only while
 *  the `god` / `slowmo` cheats are active. Cheats sets the flags directly
 *  with no bus event, so poll them each frame and only touch the DOM on change. */
export class CheatStateChips implements System {
  private godChip: HTMLDivElement;
  private slowmoChip: HTMLDivElement;
  private godShown = false;
  private slowmoShown = false;

  constructor(private game: Game) {
    const parent = document.getElementById('chips') ?? document.getElementById('ui') ?? document.body;
    this.godChip = document.createElement('div');
    this.godChip.id = 'god-chip';
    this.godChip.textContent = 'GOD ON';
    this.godChip.style.display = 'none';
    parent.appendChild(this.godChip);
    this.slowmoChip = document.createElement('div');
    this.slowmoChip.id = 'slowmo-chip';
    this.slowmoChip.textContent = 'SLOW-MO 0.3x';
    this.slowmoChip.style.display = 'none';
    parent.appendChild(this.slowmoChip);
    const style = document.createElement('style');
    style.textContent = `
      #god-chip { color:#8aff9a !important; border:1px solid rgba(110,255,140,.7); border-radius:12px;
        background:rgba(6,40,12,.55); box-shadow:0 0 12px rgba(60,220,110,.35); }
      #slowmo-chip { color:#7ad7ff !important; border:1px solid rgba(90,190,255,.7); border-radius:12px;
        background:rgba(6,30,48,.55); box-shadow:0 0 12px rgba(60,170,255,.35); }`;
    document.head.appendChild(style);
  }

  update() {
    const god = (this.game as any).god === true;
    if (god !== this.godShown) {
      this.godShown = god;
      this.godChip.style.display = god ? '' : 'none';
    }
    const slowmo = (this.game as any).slowmo === true;
    if (slowmo !== this.slowmoShown) {
      this.slowmoShown = slowmo;
      this.slowmoChip.style.display = slowmo ? '' : 'none';
    }
  }
}

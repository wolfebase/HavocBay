import type { Game, System } from '../core/Game';

/** Small "POLICE FIRE OFF" chip under the minimap, visible only while the
 *  `fire` cheat has disabled police shooting. Cheats sets the flag directly
 *  with no bus event, so poll it each frame and only touch the DOM on change. */
export class PoliceFireChip implements System {
  private chip: HTMLDivElement;
  private shown = false;
  private visible = false;
  private flashToken = 0;

  constructor(private game: Game) {
    this.chip = document.createElement('div');
    this.chip.id = 'police-fire-chip';
    this.chip.textContent = 'POLICE FIRE OFF';
    this.chip.style.display = 'none';
    (document.getElementById('chips') ?? document.getElementById('ui') ?? document.body).appendChild(this.chip);
    const style = document.createElement('style');
    style.textContent = `
      #police-fire-chip { color:#ff9a8a !important; border:1px solid rgba(255,90,74,.7); border-radius:12px;
        background:rgba(40,8,6,.55); box-shadow:0 0 12px rgba(255,60,40,.35); }
      #police-fire-chip.flash { animation:police-fire-flash .25s ease-in-out 4; }
      @keyframes police-fire-flash {
        0%,100% { border-color:rgba(255,90,74,.7); box-shadow:0 0 12px rgba(255,60,40,.35); }
        50% { border-color:#ffd9d2; box-shadow:0 0 26px rgba(255,80,55,.95), 0 0 44px rgba(255,60,40,.6); } }`;
    document.head.appendChild(style);
    this.sync(false);
  }

  update() { this.sync(true); }

  private sync(flashOnOff: boolean) {
    const off = (this.game as any).policeFire === false;
    const wasOff = this.shown;
    this.shown = off;
    // PhotoMode hides #ui, but the chip may fall back to #ui/body; hide it
    // explicitly too so cheat state never leaks into a clean screenshot.
    const show = off && !(this.game as any).photoMode?.active;
    if (show !== this.visible) {
      this.visible = show;
      this.chip.style.display = show ? '' : 'none';
    }
    // Flash only on a genuine off transition while actually visible; a toggle
    // made inside photo mode stays quiet and restores plainly on exit.
    if (!off || !flashOnOff || wasOff || !show) return;
    this.chip.classList.remove('flash');
    void this.chip.offsetWidth; // restart the keyframes if already flashing
    this.chip.classList.add('flash');
    const token = ++this.flashToken;
    setTimeout(() => { if (token === this.flashToken) this.chip.classList.remove('flash'); }, 1000);
  }
}

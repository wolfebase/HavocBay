import type { Game, System } from '../core/Game';

/** Splash polish for the existing `#title` overlay (owned by HUD — found by id,
 *  never edited). Adds a rotating tip line under "CLICK TO PLAY" and a subtle
 *  animated gradient layer behind the title text. Stops once HUD hides the
 *  title (`display:none`). The rotation is seeded on the first frame after the
 *  save loads (frame >= 2) with a one-time tip for the player's current
 *  district, inserted as the second tip; each district is shown once ever
 *  (localStorage `havocbay-splash-districts`), then it drops out of the cycle.
 *  When a save restores a vehicle, a one-time tip naming that car is seeded
 *  right after the district tip, shown once ever per kind
 *  (localStorage `havocbay-splash-vehicles`), then it drops out too. The
 *  dots under the tip are clickable: clicking one jumps the rotation to
 *  that tip and restarts its window. Hovering the tip or the dots pauses
 *  the rotation (timer and dot fill freeze) and resumes on leave. A
 *  one-time dot dims as soon as its tip is shown this boot, so any other
 *  still-unshown one-time dot stays bright. While the title is up,
 *  Left/Right arrows step the rotation the same way as clicking a dot.
 *  Hovering a dot shows a small tooltip previewing that tip's first few
 *  words above the dot, so the rotation can be previewed before jumping. */
const TIPS = [
  'TIP · Press F next to any car to steal it — WASD drives.',
  'TIP · Hold SHIFT while driving for nitro. The tank refills over time.',
  'TIP · Drifts, big air and near-misses build a stunt combo. Bank it before you crash.',
  'TIP · Spray & repair shops respray, repair and clear your heat — if no cop is watching.',
  'TIP · Glowing pickups on sidewalks give cash, health, armor, ammo and wrenches.',
  'TIP · Hold TAB for the big map. Click it to set a GPS waypoint.',
  'TIP · Taxi fares pay night surge — and VIP fares pay 3x if you hurry.',
  'TIP · Golden tags hide in odd places. 30 of them. Find them all.',
  'TIP · SPACE is handbrake (and jump on foot). Q / E change the radio.',
  'TIP · Press F5 for photo mode — 1-4 frame presets, Enter saves a PNG.',
];

const DISTRICT_TIPS: Record<string, string> = {
  downtown: 'TIP · Crown Heights: skyscrapers and dense traffic — rooftop stunt jumps and big-air landings pay the best combos.',
  midtown: 'TIP · Midline: mid-rise blocks and busy intersections — drift through the cross traffic and bank the combo before the cops spot you.',
  neon: 'TIP · Neon Strip: bright after dark, and taxi fares surge at night — grab a taxi here and chase the gold VIP beams.',
  docks: 'TIP · Rust Docks: containers make good cover — wreck trucks for cash drops and use the crates to break police sight.',
  suburbs: 'TIP · Palm Flats: quiet streets and low houses — perfect for a first drift or a low-profile getaway when the heat is on.',
  beach: 'TIP · Sunset Shore: the boardwalk and pier run straight and fast — nitro on the open beach road is hard to beat.',
};

const DISTRICTS_KEY = 'havocbay-splash-districts';
const VEHICLES_KEY = 'havocbay-splash-vehicles';
const ROTATE_S = 4;
const FADE_S = 0.3;

export class Splash implements System {
  private tipEl: HTMLDivElement | null = null;
  private dotsEl: HTMLDivElement | null = null;
  private tooltipEl: HTMLSpanElement | null = null;
  private dotEls: HTMLSpanElement[] = [];
  private pendingDotRebuild = false;
  private dotProgress = -1;
  private tips: string[] = [...TIPS];
  private index = 0;
  private timer = ROTATE_S;
  private swapDelay = 0;
  private nextIndex = 0;
  private seeded = false;
  private districtIndex = -1;
  private districtKey = '';
  private hovered = false;
  private shownDistrictKeysThisBoot = new Set<string>();
  private shownVehicleKindsThisBoot = new Set<string>();
  private vehicleIndex = -1;
  private vehicleKind = '';

  constructor(private game: Game) {
    const title = document.getElementById('title');
    if (!title || title.querySelector('#splash-tip')) return;

    // Animated gradient layer, behind the existing h1/p (which are lifted above it).
    const glow = document.createElement('div');
    glow.id = 'splash-glow';
    title.prepend(glow);
    for (const child of Array.from(title.children)) {
      if (child !== glow) {
        (child as HTMLElement).style.position = 'relative';
        (child as HTMLElement).style.zIndex = '1';
      }
    }

    const tip = document.createElement('div');
    tip.id = 'splash-tip';
    tip.textContent = TIPS[0];
    title.appendChild(tip);
    this.tipEl = tip;

    const dots = document.createElement('div');
    dots.id = 'splash-dots';
    dots.setAttribute('aria-label', 'Splash tips');
    title.appendChild(dots);
    this.dotsEl = dots;
    this.buildDots();
    const setHover = (v: boolean) => { this.hovered = v; };
    tip.addEventListener('pointerenter', () => setHover(true));
    tip.addEventListener('pointerleave', () => setHover(false));
    dots.addEventListener('pointerenter', () => setHover(true));
    dots.addEventListener('pointerleave', () => setHover(false));
    window.addEventListener('keydown', (e) => {
      if (e.repeat) return;
      if (e.code !== 'ArrowLeft' && e.code !== 'ArrowRight') return;
      if (!this.stepTip(e.code === 'ArrowRight' ? 1 : -1)) return;
      e.preventDefault();
      e.stopPropagation();
    });
    (game as any).splash = this;

    const style = document.createElement('style');
    style.textContent = `
      #splash-glow { position:absolute; inset:0; z-index:0; pointer-events:none;
        background: linear-gradient(135deg, rgba(255,61,110,.16), rgba(255,179,71,.13), rgba(46,230,255,.13), rgba(125,255,138,.10));
        background-size: 300% 300%; animation: splash-drift 14s ease-in-out infinite alternate; }
      @keyframes splash-drift { from { background-position: 0% 30%; } to { background-position: 100% 70%; } }
      #splash-tip { margin-top: 26px; font-family:'Rajdhani',sans-serif; font-size:20px; font-weight:700;
        letter-spacing:3px; color:#bfeaff; opacity:1; transition: opacity ${FADE_S}s ease; text-shadow: 0 2px 10px rgba(0,0,0,.9); }
      #splash-dots { position:relative; display:flex; justify-content:center; gap:8px; margin-top:14px; pointer-events:auto; }
      #splash-dots .splash-dot { position:relative; width:8px; height:8px; border-radius:50%; border:1px solid rgba(191,234,255,.5); cursor:pointer;
        background:rgba(191,234,255,.22); transition: background .3s ease, transform .3s ease, box-shadow .3s ease; }
      #splash-dots .splash-dot::after { content:''; position:absolute; inset:-5px; }
      #splash-dots .splash-dot:hover { border-color:#ffdd66; }
      #splash-dots .splash-dot.active { background:#ffdd66; border-color:#ffdd66; transform:scale(1.45);
        box-shadow:0 0 10px rgba(255,221,102,.9); }
      #splash-dots .splash-dot.seen { opacity:.35; border-color:rgba(191,234,255,.25);
        background:rgba(191,234,255,.08); box-shadow:none; }
      #splash-dots .splash-dot.pulse { animation: splash-dot-pulse .3s ease-out; }
      @keyframes splash-dot-pulse { 0% { transform: scale(2.1); } 100% { transform: scale(1.45); } }
      #splash-dots .splash-dot-tip { position:absolute; left:50%; bottom:calc(100% + 10px); transform:translateX(-50%) translateY(2px);
        font-family:'Rajdhani',sans-serif; font-size:14px; font-weight:700; letter-spacing:1px; color:#fff; white-space:nowrap;
        padding:4px 10px; border:1px solid rgba(255,221,102,.55); border-radius:5px; background:rgba(5,10,16,.88);
        box-shadow:0 4px 14px rgba(0,0,0,.6); opacity:0; pointer-events:none; transition:opacity .15s ease, transform .15s ease; z-index:5; }
      #splash-dots .splash-dot-tip.show { opacity:1; transform:translateX(-50%) translateY(0); }`;
    document.head.appendChild(style);
  }

  /** First few content words of a tip (past the `TIP ·` lead), so a dot
   *  tooltip previews the tip without showing the whole line. */
  private static tipPreview(tip: string): string {
    const words = tip.replace(/^TIP\s*·\s*/, '').split(/\s+/).filter(Boolean);
    const head = words.slice(0, 5).join(' ');
    return words.length > 5 ? `${head} …` : head;
  }

  /** Rebuild one dot per tip, marking the currently displayed tip. */
  private buildDots() {
    if (!this.dotsEl) return;
    this.dotProgress = -1;
    this.dotsEl.replaceChildren();
    this.dotEls = this.tips.map((tip, i) => {
      const dot = document.createElement('span');
      dot.className = 'splash-dot' + (i === this.index ? ' active' : '') + (this.isSeenOneTime(i) ? ' seen' : '');
      dot.setAttribute('role', 'button');
      dot.setAttribute('aria-label', `Show tip ${i + 1}`);
      dot.addEventListener('pointerenter', () => {
        if (!this.tooltipEl) return;
        this.tooltipEl.textContent = Splash.tipPreview(tip);
        this.tooltipEl.style.left = `${dot.offsetLeft + dot.offsetWidth / 2}px`;
        this.tooltipEl.classList.add('show');
      });
      dot.addEventListener('pointerleave', () => this.tooltipEl?.classList.remove('show'));
      dot.addEventListener('pointerdown', (e) => {
        // Don't let the click that starts the game fire on a tip jump.
        e.stopPropagation();
        this.tooltipEl?.classList.remove('show');
        if (this.jumpToTip(i)) this.pulseDot(i);
      });
      this.dotsEl!.appendChild(dot);
      return dot;
    });
    // Shared tooltip (a sibling, not a dot child, so the active dot's scale
    // transform does not distort the preview text).
    const tooltip = document.createElement('span');
    tooltip.className = 'splash-dot-tip';
    this.dotsEl.appendChild(tooltip);
    this.tooltipEl = tooltip;
  }

  /** Step the rotation one tip forward (dir 1) or back (dir -1), wrapping.
   *  Returns false when the title is down, seeding has not run, or there
   *  is nothing to step between, so the keydown handler leaves the event
   *  alone for the rest of the game. */
  private stepTip(dir: 1 | -1): boolean {
    if (!this.seeded || !this.tipEl || this.tips.length < 2) return false;
    const title = document.getElementById('title');
    if (!title || title.style.display === 'none' || title.style.opacity === '0') return false;
    this.jumpToTip((this.index + dir + this.tips.length) % this.tips.length);
    return true;
  }

  /** Jump the rotation straight to tip `i`, restarting its display window.
   *  One-time district/vehicle tips are marked shown on arrival, as when
   *  the rotation reaches them; they still drop out after this showing. */
  private jumpToTip(i: number): boolean {
    if (!this.seeded || !this.tipEl || i < 0 || i >= this.tips.length) return false;
    this.swapDelay = 0;
    this.index = i;
    this.timer = ROTATE_S;
    this.tipEl.textContent = this.tips[this.index];
    this.tipEl.style.opacity = '1';
    this.updateDots();
    this.dotProgress = -1;
    this.applyDotProgress(0);
    if (this.index === this.districtIndex) this.markDistrictShown();
    if (this.index === this.vehicleIndex) this.markVehicleShown();
    return true;
  }

  /** One-shot scale pulse on a clicked dot, decaying to the active scale. */
  private pulseDot(i: number) {
    const dot = this.dotEls[i];
    if (!dot) return;
    dot.classList.remove('pulse');
    void dot.offsetWidth; // restart the animation on a re-click
    dot.classList.add('pulse');
    const clear = () => dot.classList.remove('pulse');
    dot.addEventListener('animationend', clear, { once: true });
    window.setTimeout(clear, 350); // fallback if animationend is missed
  }

  private updateDots() {
    if (this.pendingDotRebuild) {
      this.pendingDotRebuild = false;
      this.buildDots();
      this.dotProgress = -1;
      this.applyDotProgress(0);
      return;
    }
    this.dotEls.forEach((dot, i) => {
      dot.classList.toggle('active', i === this.index);
      dot.classList.toggle('seen', this.isSeenOneTime(i));
      if (i !== this.index) dot.style.background = '';
    });
  }

  /** A one-time tip already shown this boot: its dot dims for the rest of
   *  its showing (it drops out of the rotation afterwards), leaving the
   *  still-unshown one-time dot(s) bright. */
  private isSeenOneTime(i: number): boolean {
    return (i === this.districtIndex && !!this.districtKey && this.shownDistrictKeysThisBoot.has(this.districtKey))
      || (i === this.vehicleIndex && !!this.vehicleKind && this.shownVehicleKindsThisBoot.has(this.vehicleKind));
  }

  /** Fill the active dot with a gold conic sweep, proportional to the
   *  elapsed share of its ROTATE_S window (quantised to 1% to avoid
   *  per-frame DOM churn). A full sweep reads as "fade imminent". */
  private applyDotProgress(p: number) {
    const q = Math.round(Math.min(1, Math.max(0, p)) * 100) / 100;
    if (q === this.dotProgress) return;
    this.dotProgress = q;
    const dot = this.dotEls[this.index];
    if (!dot) return;
    if (q <= 0) { dot.style.background = ''; return; }
    if (q >= 1) { dot.style.background = '#ffdd66'; return; }
    const deg = q * 360;
    dot.style.background = `conic-gradient(#ffdd66 ${deg}deg, rgba(191,234,255,.22) ${deg}deg)`;
  }

  /** Re-insert the current district's one-time tip now and jump to it, for
   *  `hintreset` while the title is still up (storage already cleared by
   *  Cheats). Capped to one showing per boot (in-memory): a district tip
   *  already shown this boot is never re-inserted, so clearing the storage
   *  key mid-session cannot loop the same tip — the next boot seed covers
   *  it. Returns false when the title is gone, seeding has not run yet,
   *  the district has no tip, or the per-boot cap is hit. */
  reseedDistrictTip(): boolean {
    if (!this.seeded || !this.tipEl) return false;
    const title = document.getElementById('title');
    if (!title || title.style.display === 'none' || title.style.opacity === '0') return false;
    if (this.districtIndex >= 0) {
      if (this.districtKey && this.shownDistrictKeysThisBoot.has(this.districtKey)) return false;
      this.jumpToTip(this.districtIndex); return true;
    }
    let key = '';
    try { key = this.game.city.districtAt(this.game.player.position.x, this.game.player.position.z).key; } catch { return false; }
    if (!key || this.shownDistrictKeysThisBoot.has(key)) return false;
    const tip = DISTRICT_TIPS[key];
    if (!tip) return false;
    if (this.index >= 1) this.index++;
    if (this.nextIndex >= 1) this.nextIndex++;
    if (this.vehicleIndex >= 1) this.vehicleIndex++;
    this.tips.splice(1, 0, tip);
    this.districtIndex = 1;
    this.districtKey = key;
    this.buildDots();
    this.jumpToTip(1);
    return true;
  }

  /** Insert the current district's one-time tip as the second rotation entry.
   *  Deferred to frame >= 2 so Save's first-frame restore has moved the player
   *  to their saved district before it is sampled. Also seeds a one-time tip
   *  naming the restored car when Save respawned the player in a vehicle. */
  private seedDistrictTip() {
    this.seeded = true;
    let key = '';
    try { key = this.game.city.districtAt(this.game.player.position.x, this.game.player.position.z).key; } catch { key = ''; }
    const tip = key ? DISTRICT_TIPS[key] : undefined;
    if (tip && !this.loadShownDistricts().has(key)) {
      this.tips.splice(1, 0, tip);
      this.districtIndex = 1;
      this.districtKey = key;
    }
    this.seedSavedVehicleTip();
    this.buildDots();
  }

  /** Insert a one-time tip naming the restored vehicle (player is seated in it
   *  only when Save respawned them), right after the district tip if present. */
  private seedSavedVehicleTip() {
    const vehicle = this.game.player.vehicle;
    if (!vehicle || !vehicle.kind || this.loadShownVehicles().has(vehicle.kind)) return;
    const name = (vehicle as any).spec?.name || vehicle.kind.replace(/-/g, ' ').toUpperCase();
    this.vehicleKind = vehicle.kind;
    this.tips.splice(this.districtIndex >= 0 ? 2 : 1, 0,
      `TIP · Your saved ${name} was restored — you are already in it. WASD drives, SHIFT nitro.`);
    this.vehicleIndex = this.districtIndex >= 0 ? 2 : 1;
  }

  private loadShownVehicles(): Set<string> {
    try {
      const raw = localStorage.getItem(VEHICLES_KEY);
      if (raw) return new Set((JSON.parse(raw) as unknown[]).filter((k): k is string => typeof k === 'string'));
    } catch { /* corrupted / unavailable storage: show the vehicle tip again */ }
    return new Set();
  }

  private markVehicleShown() {
    if (!this.vehicleKind) return;
    this.shownVehicleKindsThisBoot.add(this.vehicleKind);
    this.dotEls[this.vehicleIndex]?.classList.add('seen');
    const shown = this.loadShownVehicles();
    if (shown.has(this.vehicleKind)) return;
    shown.add(this.vehicleKind);
    try { localStorage.setItem(VEHICLES_KEY, JSON.stringify([...shown])); } catch { /* storage unavailable */ }
  }

  private loadShownDistricts(): Set<string> {
    try {
      const raw = localStorage.getItem(DISTRICTS_KEY);
      if (raw) return new Set((JSON.parse(raw) as unknown[]).filter((k): k is string => typeof k === 'string'));
    } catch { /* corrupted / unavailable storage: show the district tip again */ }
    return new Set();
  }

  private markDistrictShown() {
    if (this.districtKey) this.shownDistrictKeysThisBoot.add(this.districtKey);
    this.dotEls[this.districtIndex]?.classList.add('seen');
    const shown = this.loadShownDistricts();
    let key = '';
    try { key = this.game.city.districtAt(this.game.player.position.x, this.game.player.position.z).key; } catch { return; }
    if (key) this.shownDistrictKeysThisBoot.add(key);
    if (!key || shown.has(key)) return;
    shown.add(key);
    try { localStorage.setItem(DISTRICTS_KEY, JSON.stringify([...shown])); } catch { /* storage unavailable */ }
  }

  update(dt: number) {
    if (!this.tipEl) return;
    const title = document.getElementById('title');
    if (!title || title.style.display === 'none' || title.style.opacity === '0') return;
    if (!this.seeded) {
      if (this.game.frame < 2) return;
      this.seedDistrictTip();
    }
    if (this.hovered) return; // freeze timer, dot fill and any pending fade-swap

    if (this.swapDelay > 0) {
      this.applyDotProgress(1);
      this.swapDelay -= dt;
      if (this.swapDelay <= 0) {
        this.index = this.nextIndex;
        this.tipEl.textContent = this.tips[this.index];
        this.tipEl.style.opacity = '1';
        this.updateDots();
        if (this.index === this.districtIndex) this.markDistrictShown();
        if (this.index === this.vehicleIndex) this.markVehicleShown();
      }
      return;
    }

    this.timer -= dt;
    this.applyDotProgress(1 - this.timer / ROTATE_S);
    if (this.timer <= 0) {
      this.timer = ROTATE_S;
      if (this.index === this.districtIndex) {
        // One-time: drop the district tip after its single showing; the tip
        // that followed it now sits at the same index, so point at that.
        this.tips.splice(this.districtIndex, 1);
        this.nextIndex = this.districtIndex;
        if (this.vehicleIndex > this.districtIndex) this.vehicleIndex--;
        this.districtIndex = -1;
        this.districtKey = '';
        this.pendingDotRebuild = true;
      } else if (this.index === this.vehicleIndex) {
        // One-time: same drop-out as the district tip, for the saved car.
        this.tips.splice(this.vehicleIndex, 1);
        this.nextIndex = this.vehicleIndex;
        this.vehicleIndex = -1;
        this.pendingDotRebuild = true;
      } else {
        this.nextIndex = (this.index + 1) % this.tips.length;
      }
      this.tipEl.style.opacity = '0';
      this.swapDelay = FADE_S;
    }
  }
}

import * as THREE from 'three';
import type { Game, System } from '../core/Game';
import { City } from '../world/City';

/** Photo mode: F5 freezes the world and free-flies the camera. Enter saves a PNG.
 *  Game.updateCamera runs after system updates, so camera pose is applied by
 *  wrapping gfx.render (the last step of the tick) while photo mode is active. */
export class PhotoMode implements System {
  active = false;
  /** Exposed for the test harness. */
  private pos = new THREE.Vector3();
  private yaw = 0;
  private pitch = 0;
  private fov = 62;
  /** KeyK director mode: timeScale 0, unlocked cursor for sliders, rollable. */
  private director = false;
  private roll = 0;
  private prevTod = 0;
  private dragDX = 0;
  private dragDY = 0;
  private dragLastX = 0;
  private dragLastY = 0;
  private panel!: HTMLDivElement;
  private fovSlider!: HTMLInputElement;
  private rollSlider!: HTMLInputElement;
  private todSlider!: HTMLInputElement;
  private fovVal!: HTMLSpanElement;
  private rollVal!: HTMLSpanElement;
  private todVal!: HTMLSpanElement;
  private prevTimeScale = 1;
  private prevUiDisplay = '';
  private lastNow = 0;
  private hint: HTMLDivElement;
  private tmpFwd = new THREE.Vector3();
  private tmpRight = new THREE.Vector3();
  private tmpMove = new THREE.Vector3();
  private tmpLook = new THREE.Vector3();
  private tmpUp = new THREE.Vector3(0, 1, 0);
  private tmpSubject = new THREE.Vector3();
  private tmpDir = new THREE.Vector3();
  private tmpSide = new THREE.Vector3();
  private tmpTarget = new THREE.Vector3();
  private presetFlashUntil = 0;
  private orbiting = false;
  private orbitAngle = 0;
  private orbitSpeed = 0.28;
  private orbitRadius = 8;
  private orbitHeight = 2.4;
  private orbitDir = 1;
  /** Capture boundaries sit on orbitCaptureBase + k*PI (k = orbitCaptureK); even k = full rev, any k = half rev. */
  private orbitCaptureBase = 0;
  private orbitCaptureK = 2;
  /** Capture-angle: advances with the orbit only while grounded, so airborne
   *  time does not consume boundaries (L504). Exposed for the test harness. */
  private orbitCaptureAngle = 0;
  orbitCapturePaused = false;
  private hintDefault = '';
  /** H: hide player + their vehicle. J: hide pedestrians. I: hide traffic + aircraft/boats (not the player's craft). B cycles grade: 0 off, 1 warm, 2 cool. */
  private hidden = false;
  private hidePeds = false;
  private hideTraffic = false;
  private grade = 0;
  /** Prefs cleared via Shift+H/J/B: omitted from persistPrefs until a plain toggle re-saves them. */
  private forgottenPrefs = new Set<'hidden' | 'hidePeds' | 'grade' | 'preset' | 'fov'>();
  private lastPreset = 0;
  private lastFov = 0;
  private shots = PhotoMode.loadShots();
  private static readonly PREFS_KEY = 'havocbay-photo-prefs-v1';
  private static readonly SHOTS_KEY = 'havocbay-photo-shots';
  private static readonly LAST_SHOT_KEY = 'havocbay-photo-last-shot-v1';

  private static loadShots(): number {
    try {
      const n = Number(localStorage.getItem(PhotoMode.SHOTS_KEY));
      return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
    } catch { return 0; }
  }

  private persistShots() {
    try { localStorage.setItem(PhotoMode.SHOTS_KEY, String(this.shots)); } catch { /* storage unavailable */ }
  }

  private persistLastShot(fov: number, roll: number, tod: number, grade: number) {
    try { localStorage.setItem(PhotoMode.LAST_SHOT_KEY, JSON.stringify({ fov, roll, tod, grade: Number.isInteger(grade) && grade >= 0 && grade <= 2 ? grade : 0 })); } catch { /* storage unavailable */ }
  }

  private loadLastShot(): { fov: number; roll: number; tod: number; grade: number } | null {
    try {
      const p = JSON.parse(localStorage.getItem(PhotoMode.LAST_SHOT_KEY) ?? 'null') as { fov?: unknown; roll?: unknown; tod?: unknown; grade?: unknown } | null;
      if (!p || typeof p.fov !== 'number' || typeof p.roll !== 'number' || typeof p.tod !== 'number'
        || !Number.isFinite(p.fov) || !Number.isFinite(p.roll) || !Number.isFinite(p.tod)) return null;
      return {
        fov: THREE.MathUtils.clamp(Math.round(p.fov), 30, 110),
        roll: THREE.MathUtils.clamp(p.roll, THREE.MathUtils.degToRad(-45), THREE.MathUtils.degToRad(45)),
        tod: THREE.MathUtils.clamp(p.tod, 0, 24),
        grade: typeof p.grade === 'number' && Number.isInteger(p.grade) && p.grade >= 0 && p.grade <= 2 ? p.grade : 0,
      };
    } catch { return null; }
  }

  private lastShotLabel(shot: { fov: number; roll: number; tod: number; grade?: number }): string {
    const hh = String(Math.floor(shot.tod)).padStart(2, '0');
    const mm = String(Math.floor((shot.tod % 1) * 60)).padStart(2, '0');
    const gradeName = shot.grade === 1 ? 'WARM' : shot.grade === 2 ? 'COOL' : 'NATURAL';
    return `FOV ${shot.fov} · ROLL ${Math.round(THREE.MathUtils.radToDeg(shot.roll))}° · TIME ${hh}:${mm} · GRADE ${gradeName}`;
  }

  /** Digit0 in director mode: re-apply the last successfully saved shot's FOV/roll/time, keeping camera position and aim. */
  private recallLastShot() {
    const shot = this.loadLastShot();
    if (!shot) { this.flash('NO SAVED SHOT YET — SAVE ONE WITH ENTER, THEN 0 RECALLS IT'); return; }
    this.orbiting = false;
    this.fov = shot.fov;
    this.roll = shot.roll;
    this.game.gfx.timeOfDay = shot.tod;
    this.forgottenPrefs.delete('grade');
    this.grade = shot.grade ?? 0;
    this.persistPrefs();
    this.applyGrade();
    this.applyCamera();
    if (this.director) this.syncPanel();
    this.flash(`LAST SHOT — ${this.lastShotLabel(shot)} · 0 TO RE-APPLY`);
  }

  /** Shift+0 in director mode: forget the saved last shot (L383) without touching the live framing. */
  private clearLastShot() {
    let had = false;
    try {
      had = localStorage.getItem(PhotoMode.LAST_SHOT_KEY) != null;
      localStorage.removeItem(PhotoMode.LAST_SHOT_KEY);
    } catch { /* storage unavailable */ }
    if (!had) { this.flash('NO SAVED SHOT TO CLEAR — ENTER SAVES ONE, THEN SHIFT+0 FORGETS IT'); return; }
    this.flash('LAST SHOT CLEARED — 0 NO LONGER RECALLS IT · LIVE FRAMING UNCHANGED · ENTER SAVES A FRESH ONE');
    this.game.bus.emit('toast', { big: 'LAST SHOT CLEARED', small: '0 no longer recalls it — ENTER saves a fresh shot' });
  }
  private origRender: (dt: number) => void;

  constructor(private game: Game) {
    (game as any).photoMode = this;
    this.origRender = game.gfx.render.bind(game.gfx);
    const gfx = game.gfx;
    gfx.render = (dt: number) => {
      if (this.active) { this.applyCamera(); this.applyHide(); this.applyGrade(); }
      this.origRender(dt);
    };
    this.hint = document.createElement('div');
    this.hint.id = 'photo-hint';
    this.hint.style.display = 'none';
    document.body.appendChild(this.hint);
    const style = document.createElement('style');
    style.textContent = `
      #photo-hint { position:fixed; left:50%; bottom:28px; transform:translateX(-50%); z-index:50;
        padding:10px 18px; border-radius:999px; background:rgba(4,8,12,.78); border:1px solid rgba(255,210,90,.55);
        color:#ffe9b0; font-family:'Bebas Neue', sans-serif; font-size:20px; letter-spacing:2px; text-align:center; pointer-events:none; }
      #photo-hint .dist-close { color:#ffd25a; text-shadow:0 0 8px rgba(255,210,90,.85); }
      #photo-hint .dist-far { color:#8a93a0; }`;
    document.head.appendChild(style);
    // F5 would reload the page — capture it before the browser does.
    window.addEventListener('keydown', (e) => {
      if (e.code !== 'F5') return;
      e.preventDefault(); e.stopPropagation();
      if (!e.repeat) this.toggle();
    }, true);
    // KeyK = director photo mode (frozen world, slider panel, no pointer lock).
    window.addEventListener('keydown', (e) => {
      if (e.code !== 'KeyK' || e.repeat) return;
      if (this.active) this.exit(); else this.enter(true);
    }, true);
    // Orbit preset 5: R slows / F speeds the dolly, N resets its speed, Z/C shrink/grow its radius, V reverses direction, T/G raise/lower its eye height.
    // Capture-phase + stopPropagation so the keys never reach Input — Game would
    // exit the vehicle on F, Weapons would reload on R, and director mode would
    // centre on C before PhotoMode.update() could consume them.
    window.addEventListener('keydown', (e) => {
      if (!this.active || !this.orbiting || e.repeat || (e.code === 'KeyC' && (e.shiftKey || e.altKey))
        || (e.code !== 'KeyR' && e.code !== 'KeyF' && e.code !== 'KeyN' && e.code !== 'KeyZ' && e.code !== 'KeyC' && e.code !== 'KeyV' && e.code !== 'KeyT' && e.code !== 'KeyG')) return;
      e.preventDefault(); e.stopPropagation();
      if (e.code === 'KeyV') {
        this.orbitDir *= -1;
        // Re-anchor to the nearest PI boundary in the new travel direction.
        const rel = (this.orbitCaptureAngle - this.orbitCaptureBase) / Math.PI;
        this.orbitCaptureK = this.orbitDir > 0 ? Math.floor(rel) + 1 : Math.ceil(rel) - 1;
        if (!(e.shiftKey && e.altKey) && this.orbitCaptureK % 2 !== 0) this.orbitCaptureK += this.orbitDir;
      } else if (e.code === 'KeyN') {
        this.orbitSpeed = 0.28;
      } else if (e.code === 'KeyZ' || e.code === 'KeyC') {
        this.orbitRadius = THREE.MathUtils.clamp(this.orbitRadius + (e.code === 'KeyC' ? 1 : -1), 5, 14);
      } else if (e.code === 'KeyT' || e.code === 'KeyG') {
        this.orbitHeight = THREE.MathUtils.clamp(this.orbitHeight + (e.code === 'KeyT' ? 0.5 : -0.5), 0.5, 12);
      } else {
        this.orbitSpeed = THREE.MathUtils.clamp(this.orbitSpeed + (e.code === 'KeyF' ? 0.06 : -0.06), 0.12, 0.6);
      }
      this.persistPrefs();
      this.flash(`ORBIT ${this.orbitRadius.toFixed(1)} M · HEIGHT ${this.orbitHeight.toFixed(1)} M · ${this.orbitSpeed.toFixed(2)} RAD/S · ${this.orbitDir < 0 ? 'REV' : 'FWD'} · V REVERSE · Z IN · C OUT · T UP · G DOWN · R SLOW · F SPEED · N DEFAULT · WASD/MOUSE TO TAKE OVER`);
    }, true);
    this.buildPanel();
    window.addEventListener('mousedown', (e) => {
      if (!this.active || !this.director || this.game.input.locked) return;
      if ((e.target as Element | null)?.closest?.('#photo-panel, input')) return;
      this.dragLastX = e.clientX; this.dragLastY = e.clientY;
    });
    window.addEventListener('mousemove', (e) => {
      if (!this.active || !this.director || this.game.input.locked || !this.game.input.mouseDown[0]) return;
      if ((e.target as Element | null)?.closest?.('#photo-panel, input')) return;
      this.dragDX += e.clientX - this.dragLastX;
      this.dragDY += e.clientY - this.dragLastY;
      this.dragLastX = e.clientX; this.dragLastY = e.clientY;
    });
  }

  private buildPanel() {
    const mk = (label: string, min: number, max: number, step: number) => {
      const row = document.createElement('label');
      row.textContent = label + ' ';
      const input = document.createElement('input');
      input.type = 'range'; input.min = String(min); input.max = String(max); input.step = String(step);
      const val = document.createElement('span');
      row.append(input, val);
      return { row, input, val };
    };
    const fov = mk('FOV', 30, 110, 1);
    const roll = mk('ROLL', -45, 45, 1);
    const tod = mk('TIME', 0, 24, 0.1);
    this.panel = document.createElement('div');
    this.panel.id = 'photo-panel';
    this.panel.style.display = 'none';
    this.panel.append(fov.row, roll.row, tod.row);
    document.body.appendChild(this.panel);
    this.fovSlider = fov.input; this.fovVal = fov.val;
    this.rollSlider = roll.input; this.rollVal = roll.val;
    this.todSlider = tod.input; this.todVal = tod.val;
    this.fovSlider.addEventListener('input', () => { this.fov = Number(this.fovSlider.value); this.forgottenPrefs.delete('fov'); this.persistPrefs(); this.syncPanel(); });
    this.rollSlider.addEventListener('input', () => { this.roll = THREE.MathUtils.degToRad(Number(this.rollSlider.value)); this.syncPanel(); });
    this.todSlider.addEventListener('input', () => { this.game.gfx.timeOfDay = Number(this.todSlider.value); this.syncPanel(); });
    const s = document.createElement('style');
    s.textContent = `#photo-panel { position:fixed; right:18px; top:50%; transform:translateY(-50%); z-index:50; display:none;
      flex-direction:column; gap:12px; padding:14px 16px; border-radius:12px; background:rgba(4,8,12,.82);
      border:1px solid rgba(255,210,90,.55); color:#ffe9b0; font-family:'Bebas Neue', sans-serif; font-size:18px;
      letter-spacing:1px; } #photo-panel label { display:flex; align-items:center; gap:8px; } #photo-panel input { width:150px; }`;
    document.head.appendChild(s);
  }

  private syncPanel() {
    if (!this.panel) return;
    this.panel.style.display = this.director && this.active ? 'flex' : 'none';
    this.fovSlider.value = String(Math.round(this.fov));
    this.fovVal.textContent = String(Math.round(this.fov));
    this.rollSlider.value = String(Math.round(THREE.MathUtils.radToDeg(this.roll)));
    this.rollVal.textContent = `${Math.round(THREE.MathUtils.radToDeg(this.roll))}°`;
    this.todSlider.value = String(this.game.gfx.timeOfDay);
    this.todVal.textContent = `${String(Math.floor(this.game.gfx.timeOfDay)).padStart(2, '0')}:${String(Math.floor((this.game.gfx.timeOfDay % 1) * 60)).padStart(2, '0')}`;
  }

  private loadPrefs() {
    this.forgottenPrefs.clear();
    this.hidden = false;
    this.hidePeds = false;
    this.hideTraffic = false;
    this.grade = 0;
    this.orbitSpeed = 0.28;
    this.orbitRadius = 8;
    this.orbitHeight = 2.4;
    this.orbitDir = 1;
    this.lastPreset = 0;
    this.lastFov = 0;
    try {
      const p = JSON.parse(localStorage.getItem(PhotoMode.PREFS_KEY) ?? 'null') as { hidden?: unknown; hidePeds?: unknown; hideTraffic?: unknown; grade?: unknown; orbitSpeed?: unknown; orbitRadius?: unknown; orbitHeight?: unknown; orbitDir?: unknown; preset?: unknown; fov?: unknown } | null;
      if (p) {
        if (typeof p.hidden === 'boolean') this.hidden = p.hidden;
        if (typeof p.hidePeds === 'boolean') this.hidePeds = p.hidePeds;
        if (typeof p.hideTraffic === 'boolean') this.hideTraffic = p.hideTraffic;
        if (typeof p.grade === 'number' && Number.isInteger(p.grade) && p.grade >= 0 && p.grade <= 2) this.grade = p.grade;
        if (typeof p.orbitSpeed === 'number' && Number.isFinite(p.orbitSpeed)) this.orbitSpeed = THREE.MathUtils.clamp(p.orbitSpeed, 0.12, 0.6);
        if (typeof p.orbitRadius === 'number' && Number.isFinite(p.orbitRadius)) this.orbitRadius = THREE.MathUtils.clamp(p.orbitRadius, 5, 14);
        if (typeof p.orbitHeight === 'number' && Number.isFinite(p.orbitHeight)) this.orbitHeight = THREE.MathUtils.clamp(p.orbitHeight, 0.5, 12);
        if (p.orbitDir === -1 || p.orbitDir === 1) this.orbitDir = p.orbitDir;
        if (typeof p.preset === 'number' && Number.isInteger(p.preset) && p.preset >= 1 && p.preset <= 5) this.lastPreset = p.preset;
        if (typeof p.fov === 'number' && Number.isFinite(p.fov)) this.lastFov = THREE.MathUtils.clamp(Math.round(p.fov), 30, 110);
      }
    } catch { /* prefs unavailable */ }
  }

  private persistPrefs() {
    const prefs: Record<string, unknown> = {};
    if (!this.forgottenPrefs.has('hidden')) prefs.hidden = this.hidden;
    if (!this.forgottenPrefs.has('hidePeds')) prefs.hidePeds = this.hidePeds;
    if (!this.forgottenPrefs.has('grade')) prefs.grade = this.grade;
    prefs.hideTraffic = this.hideTraffic;
    prefs.orbitSpeed = this.orbitSpeed;
    prefs.orbitRadius = this.orbitRadius;
    prefs.orbitHeight = this.orbitHeight;
    prefs.orbitDir = this.orbitDir;
    if (!this.forgottenPrefs.has('preset')) prefs.preset = this.lastPreset;
    if (!this.forgottenPrefs.has('fov')) prefs.fov = Math.round(this.fov);
    try { localStorage.setItem(PhotoMode.PREFS_KEY, JSON.stringify(prefs)); } catch { /* prefs unavailable */ }
  }

  /** Shift+H/J/B: drop only this field from the stored prefs, leaving the live
   *  setting (and every other pref) untouched; forgottenPrefs keeps later
   *  persistPrefs() calls from resurrecting it until a plain toggle re-saves it. */
  private clearPersistedPref(key: 'hidden' | 'hidePeds' | 'grade', label: string) {
    this.forgottenPrefs.add(key);
    try {
      const p = JSON.parse(localStorage.getItem(PhotoMode.PREFS_KEY) ?? 'null') as Record<string, unknown> | null;
      if (p && key in p) { delete p[key]; localStorage.setItem(PhotoMode.PREFS_KEY, JSON.stringify(p)); }
    } catch { /* prefs unavailable */ }
    this.flash(`${label} PREF FORGOTTEN — NEXT ENTRY USES DEFAULT · LIVE SETTING UNCHANGED`);
  }

  /** `photoreset` cheat: drop only the saved preset/FOV (L227), keeping hide/grade/orbit prefs and the live framing. */
  resetPresetFov() {
    this.lastPreset = 0;
    this.lastFov = 0;
    this.forgottenPrefs.add('preset');
    this.forgottenPrefs.add('fov');
    try {
      const p = JSON.parse(localStorage.getItem(PhotoMode.PREFS_KEY) ?? 'null') as Record<string, unknown> | null;
      if (p) { delete p.preset; delete p.fov; localStorage.setItem(PhotoMode.PREFS_KEY, JSON.stringify(p)); }
    } catch { /* prefs unavailable */ }
    if (this.active) this.flash('SAVED PRESET + FOV CLEARED — NEXT ENTRY USES LIVE CAMERA · HIDE/GRADE/ORBIT KEPT');
  }

  /** Manual free-fly (WASD/Q/E) after a preset: drop only the saved preset so
   *  the next entry uses the live camera instead of re-jumping to the old
   *  framing. FOV is untouched (L227 still restores it); forgottenPrefs keeps
   *  persistPrefs() from resurrecting the preset until a preset is picked. */
  private clearSavedPreset() {
    if (!this.lastPreset) return;
    this.lastPreset = 0;
    this.forgottenPrefs.add('preset');
    this.persistPrefs();
  }

  private toggle() {
    if (this.active) this.exit(); else this.enter();
  }

  private enter(director = false) {
    const g = this.game;
    this.active = true;
    this.director = director;
    this.roll = 0;
    this.prevTod = g.gfx.timeOfDay;
    this.loadPrefs();
    this.prevTimeScale = g.timeScale;
    this.orbiting = false;
    this.pos.copy(g.gfx.camera.position);
    this.yaw = g.camYaw;
    this.pitch = THREE.MathUtils.clamp(g.camPitch, -1.4, 1.4);
    this.fov = g.gfx.camera.fov;
    if (this.lastPreset >= 1 && this.lastPreset <= 5) {
      this.applyPreset(this.lastPreset as 1 | 2 | 3 | 4 | 5);
      if (this.lastFov) { this.fov = this.lastFov; if (this.director) this.syncPanel(); this.applyCamera(); this.persistPrefs(); }
    } else if (this.lastFov) {
      this.fov = this.lastFov;
    }
    this.lastNow = performance.now();
    const ui = document.getElementById('ui');
    if (ui) { this.prevUiDisplay = ui.style.display; ui.style.display = 'none'; }
    this.hint.style.display = 'block';
    this.hintDefault = director
      ? 'DIRECTOR — WASD + DRAG/L MOUSE FLY · Q/E DOWN/UP · C CENTRE · SHIFT+C HALF · ALT+C DOUBLE · SLIDERS FOV/ROLL/TIME · 0 LAST SHOT · SHIFT+0 CLEAR · H HIDE · J PEDS · I CRAFT · B GRADE · ENTER SAVE · K EXIT'
      : 'PHOTO MODE — WASD + MOUSE FLY · Q/E DOWN/UP · WHEEL FOV · C CENTRE · SHIFT+C HALF · ALT+C DOUBLE · 1-5 PRESETS · H HIDE · J PEDS · I CRAFT · B GRADE · ENTER SAVE · F5 EXIT';
    if (!this.lastPreset && !(this.hidden || this.hidePeds || this.hideTraffic || this.grade !== 0 || this.lastFov)) this.hint.textContent = this.hintDefault;
    const restoredParts: string[] = [];
    if (this.hidden || this.hidePeds || this.hideTraffic || this.grade !== 0) {
      const gradeName = this.grade === 1 ? 'WARM' : this.grade === 2 ? 'COOL' : 'NATURAL';
      restoredParts.push(`${this.hidden ? 'SUBJECT HIDDEN' : 'SUBJECT SHOWN'} · ${this.hidePeds ? 'PEDESTRIANS HIDDEN' : 'PEDESTRIANS SHOWN'} · ${this.hideTraffic ? 'TRAFFIC + AIRCRAFT/BOATS HIDDEN' : 'TRAFFIC + AIRCRAFT/BOATS SHOWN'} · GRADE ${gradeName}`);
    }
    if (this.lastPreset) restoredParts.push(`PRESET ${this.lastPreset}`);
    if (this.lastPreset === 5) restoredParts.push(`ORBIT ${this.orbitSpeed.toFixed(2)} RAD/S · HEIGHT ${this.orbitHeight.toFixed(1)} M`);
    if (this.lastFov) restoredParts.push(`FOV ${Math.round(this.fov)}`);
    if (director) {
      const lastShot = this.loadLastShot();
      if (lastShot) restoredParts.push(`LAST SHOT ${this.lastShotLabel(lastShot)} · 0 TO RECALL`);
    }
    if (restoredParts.length && this.shots > 0) restoredParts.push(`SHOTS ${this.shots}`);
    if (restoredParts.length) {
      this.hint.textContent = `RESTORED: ${restoredParts.join(' · ')} — H/J/I/B TO CHANGE`;
      this.presetFlashUntil = performance.now() + 1400;
    }
    g.input.virtual.clear();
    if (director) { this.syncPanel(); } else {
      this.panel.style.display = 'none';
      g.gfx.renderer.domElement.requestPointerLock?.();
    }
    g.timeScale = director ? 0 : 0.0001;
    this.applyCamera();
  }

  private exit() {
    const g = this.game;
    this.persistPrefs();
    this.active = false;
    this.orbiting = false;
    this.orbitCapturePaused = false;
    this.hidden = false;
    // Lod re-culls far peds within a few frames; restoring here only matters
    // for peds Lod happened to have hidden while the toggle was on.
    if (this.hidePeds) {
      const peds = (g as any).pedestrians?.peds as { model?: { object?: THREE.Object3D } }[] | undefined;
      if (peds) for (const p of peds) if (p.model?.object) p.model.object.visible = true;
    }
    this.hidePeds = false;
    if (this.hideTraffic) {
      // Lod re-culls far cars within a few frames; restoring here only matters
      // for cars Lod happened to have shown while the toggle was on.
      for (const v of g.vehicles) if (v !== g.player.vehicle) v.mesh.visible = true;
      this.restoreCrafts();
    }
    this.hideTraffic = false;
    this.grade = 0;
    // Restore visibility exactly as Player.update / Lod would: on foot the
    // character shows, in a car the character hides and the car shows.
    // Grade needs no restore: Gfx/PostStack recompute it before the next render.
    g.player.mesh.visible = !g.player.vehicle;
    if (g.player.vehicle) g.player.vehicle.mesh.visible = true;
    if (this.director) g.gfx.timeOfDay = this.prevTod;
    this.director = false;
    this.roll = 0;
    this.dragDX = 0; this.dragDY = 0;
    g.timeScale = this.prevTimeScale;
    this.panel.style.display = 'none';
    const ui = document.getElementById('ui');
    if (ui) ui.style.display = this.prevUiDisplay;
    this.hint.style.display = 'none';
    document.exitPointerLock?.();
    g.bus.emit('toast', { big: 'PHOTO MODE OFF', small: '' });
  }

  /** Undo applyHide's craft pass. Owners only re-show on spawn/transition, so
   *  toggling I off (or exiting) must restore explicitly, unlike cars (Lod). */
  private restoreCrafts() {
    const g = this.game;
    const planes = (g as any).planes?.planes as { model?: { group?: THREE.Object3D }; state?: string }[] | undefined;
    if (planes) for (const c of planes) if (c.state !== 'gone' && c.model?.group) c.model.group.visible = true;
    const ph = (g as any).playerHeli as { crafts?: { model?: { group?: THREE.Object3D }; state?: string }[] } | undefined;
    if (ph?.crafts) for (const c of ph.crafts) if (c.state !== 'gone' && c.model?.group) c.model.group.visible = true;
    const bs = (g as any).boats as { boats?: { root?: THREE.Object3D }[] } | undefined;
    if (bs?.boats) for (const b of bs.boats) if (b.root) b.root.visible = true;
    const helis = (g as any).policeHeli?.helis as { model?: { group?: THREE.Object3D }; beam?: { visible: boolean }; state?: string }[] | undefined;
    if (helis) for (const h of helis) { if (h.model?.group) h.model.group.visible = true; if (h.beam) h.beam.visible = h.state === 'fly'; }
    const at = (g as any).airTraffic as { blimp?: { group?: THREE.Object3D }; news?: { m?: { group?: THREE.Object3D } }; jet?: { g?: THREE.Object3D } } | undefined;
    if (at?.blimp?.group) at.blimp.group.visible = true;
    if (at?.news?.m?.group) at.news.m.group.visible = true;
    if (at?.jet?.g) at.jet.g.visible = true;
    const al = (g as any).airportLife as { dep?: { state?: string; m?: { group?: THREE.Object3D } }; arr?: { state?: string; m?: { group?: THREE.Object3D } } } | undefined;
    if (al?.dep?.state !== 'wait' && al?.dep?.m?.group) al.dep.m.group.visible = true;
    if (al?.arr?.state !== 'wait' && al?.arr?.m?.group) al.arr.m.group.visible = true;
  }

  /** Applied in the render wrapper (after Player.update/Lod), so H/J win this frame and capture() too.
   *  Lod re-shows near peds every 6 frames and Pedestrians.activate shows new spawns, so
   *  hiding here (the last step of the tick) is the only place that cannot be undone. */
  private applyHide() {
    if (this.hidden) {
      this.game.player.mesh.visible = false;
      const v = this.game.player.vehicle;
      if (v) v.mesh.visible = false;
    }
    if (this.hidePeds) {
      const peds = (this.game as any).pedestrians?.peds as { model?: { object?: THREE.Object3D } }[] | undefined;
      if (peds) for (const p of peds) if (p.model?.object) p.model.object.visible = false;
    }
    if (this.hideTraffic) {
      const pv = this.game.player.vehicle;
      for (const v of this.game.vehicles) if (v !== pv) v.mesh.visible = false;
      // Seated driver models are separate objects re-shown every update; hide
      // theirs too so no driver floats where their car was.
      const slots = (this.game as any).visibleDrivers?.slots as { veh?: unknown; model?: { object?: THREE.Object3D } }[] | undefined;
      if (slots) for (const s of slots) if (s.veh && s.veh !== pv && s.model?.object) s.model.object.visible = false;
      // Planes, flyable helis, boats, police helis and ambient air (blimp,
      // news heli, jet, airport airliners) — except the craft the player
      // is riding. Each owner's update only re-shows on spawn/transition,
      // so hiding here (last step of the tick) wins for this frame.
      const planesSys = (this.game as any).planes as { flying?: unknown; planes?: { model?: { group?: THREE.Object3D } }[] } | undefined;
      if (planesSys?.planes) for (const c of planesSys.planes) if (c !== planesSys.flying && c.model?.group) c.model.group.visible = false;
      const ph = (this.game as any).playerHeli as { flying?: unknown; crafts?: { model?: { group?: THREE.Object3D } }[] } | undefined;
      if (ph?.crafts) for (const c of ph.crafts) if (c !== ph.flying && c.model?.group) c.model.group.visible = false;
      const bs = (this.game as any).boats as { active?: unknown; boats?: { root?: THREE.Object3D }[] } | undefined;
      if (bs?.boats) for (const b of bs.boats) if (b !== bs.active && b.root) b.root.visible = false;
      const helis = (this.game as any).policeHeli?.helis as { model?: { group?: THREE.Object3D }; beam?: { visible: boolean } }[] | undefined;
      if (helis) for (const h of helis) { if (h.model?.group) h.model.group.visible = false; if (h.beam) h.beam.visible = false; }
      const at = (this.game as any).airTraffic as { blimp?: { group?: THREE.Object3D }; news?: { m?: { group?: THREE.Object3D } }; jet?: { g?: THREE.Object3D } } | undefined;
      if (at?.blimp?.group) at.blimp.group.visible = false;
      if (at?.news?.m?.group) at.news.m.group.visible = false;
      if (at?.jet?.g) at.jet.g.visible = false;
      const al = (this.game as any).airportLife as { dep?: { m?: { group?: THREE.Object3D } }; arr?: { m?: { group?: THREE.Object3D } } } | undefined;
      if (al?.dep?.m?.group) al.dep.m.group.visible = false;
      if (al?.arr?.m?.group) al.arr.m.group.visible = false;
    }
  }

  /** Warm/cool grade on the existing post stack, re-applied after Gfx/PostStack recompute their baselines. */
  private applyGrade() {
    if (this.grade === 0) return;
    const post = this.game.gfx.post;
    const ft = post.film.uniforms;
    if (this.grade === 1) {
      ft.get('uShadowTint')!.value.set(-0.01, 0, 0.005);
      ft.get('uHighTint')!.value.set(0.11, 0.045, -0.07);
      post.film.split = 1.2;
      post.grade.saturation = 0.16 - 0.34 * this.game.gfx.wx.overcast + 0.1;
    } else {
      ft.get('uShadowTint')!.value.set(-0.05, 0, 0.08);
      ft.get('uHighTint')!.value.set(-0.02, 0.01, 0.05);
      post.film.split = 1.1;
      post.grade.saturation = 0.16 - 0.34 * this.game.gfx.wx.overcast - 0.07;
    }
  }

  /** Idle hint while the orbit dolly is live, so R/F (and the other orbit keys) stay discoverable after the preset flash expires. */
  private orbitHint(): string {
    return `ORBIT DOLLY — ${this.orbitRadius.toFixed(1)} M · HEIGHT ${this.orbitHeight.toFixed(1)} M · ${this.orbitSpeed.toFixed(2)} RAD/S · ${this.orbitDir < 0 ? 'REV' : 'FWD'} · V REVERSE · Z IN · C OUT · T UP · G DOWN · R SLOW · F SPEED · N DEFAULT · HOLD SHIFT AUTO-CAPTURE · ALT+SHIFT HALF-REV · WASD/MOUSE TO TAKE OVER`;
  }

  /** While Shift is held in preset 5, show the running shot count and what the next boundary is. */
  private showOrbitCaptureHint() {
    if (!this.active || !this.orbiting || this.presetFlashUntil) return;
    const input = this.game.input;
    if (!input.down('ShiftLeft') && !input.down('ShiftRight')) return;
    const half = input.down('AltLeft') || input.down('AltRight');
    this.hint.textContent = this.orbitCapturePaused
      ? `SHOT ${this.shots} · AUTO-CAPTURE PAUSED — AIRBORNE · NEXT ${half ? 'HALF-REV' : 'REV'} · HOLD ${half ? 'ALT+SHIFT' : 'SHIFT'} AUTO-CAPTURE · ${this.orbitHint()}`
      : `SHOT ${this.shots} · NEXT ${half ? 'HALF-REV' : 'REV'} · HOLD ${half ? 'ALT+SHIFT' : 'SHIFT'} AUTO-CAPTURE · ${this.orbitHint()}`;
  }

  private flash(msg: string) {
    this.presetFlashUntil = performance.now() + 1400;
    this.hint.textContent = msg;
  }

  /** Director only, outside flash windows: append the live camera-to-subject distance to the hint bar. */
  private refreshDistanceHint() {
    if (!this.active || !this.director || this.presetFlashUntil) return;
    this.tmpTarget.copy(this.game.player.position).setY(this.game.player.position.y + 1.2);
    const dist = this.tmpLook.subVectors(this.tmpTarget, this.pos).length();
    const cls = dist < 5 ? 'dist-close' : dist > 40 ? 'dist-far' : '';
    this.hint.innerHTML = `${this.orbiting ? this.orbitHint() : this.hintDefault} · <span class="${cls}">DIST ${dist.toFixed(1)} M</span>`;
  }

  /** Frame the player (or their car) from a fixed vantage: 1 ground, 2 low hero, 3 rooftop, 4 skyline, 5 orbit dolly. */
  private applyPreset(n: 1 | 2 | 3 | 4 | 5) {
    const g = this.game;
    const p = g.player;
    this.tmpSubject.copy(p.position);
    const yaw = p.vehicle ? p.vehicle.yaw : p.facing;
    this.tmpDir.set(Math.sin(yaw), 0, Math.cos(yaw));
    this.tmpSide.set(-this.tmpDir.z, 0, this.tmpDir.x);
    const s = this.tmpSubject;
    const names = ['', 'GROUND', 'LOW HERO', 'ROOFTOP', 'SKYLINE', 'ORBIT DOLLY'];
    this.lastPreset = n;
    this.forgottenPrefs.delete('preset');
    this.forgottenPrefs.delete('fov');
    if (n === 5) {
      this.orbiting = true;
      this.orbitAngle = yaw;
      this.orbitCaptureAngle = yaw;
      this.orbitCaptureBase = yaw;
      this.orbitCaptureK = this.orbitDir > 0 ? 2 : -2;
      this.orbitCapturePaused = false;
      this.fov = 55;
      this.persistPrefs();
      this.updateOrbit(0);
      if (this.director) this.syncPanel();
      this.presetFlashUntil = performance.now() + 1400;
      this.hint.textContent = `PRESET 5 — ${names[n]} · ${this.orbitRadius.toFixed(1)} M · HEIGHT ${this.orbitHeight.toFixed(1)} M · ${this.orbitSpeed.toFixed(2)} RAD/S · ${this.orbitDir < 0 ? 'REV' : 'FWD'} · V REVERSE · Z IN · C OUT · T UP · G DOWN · R SLOW · F SPEED · N DEFAULT · HOLD SHIFT AUTO-CAPTURE/REV · ALT+SHIFT HALF-REV · WASD/MOUSE TO TAKE OVER · ENTER SAVE · 1-5 TO CHANGE`;
      return;
    }
    this.orbiting = false;
    this.orbitCapturePaused = false;
    if (n === 1) {
      this.pos.copy(s).addScaledVector(this.tmpDir, -7).setY(Math.max(1.7, s.y + 1.7));
      this.tmpTarget.copy(s).setY(s.y + 1.2);
      this.fov = 55;
    } else if (n === 2) {
      this.pos.copy(s).addScaledVector(this.tmpDir, 4.5).addScaledVector(this.tmpSide, 3.5).setY(Math.max(0.7, s.y + 0.7));
      this.tmpTarget.copy(s).setY(s.y + 1.1);
      this.fov = 50;
    } else if (n === 3) {
      this.pos.copy(s).addScaledVector(this.tmpDir, -14).setY(s.y + 20);
      this.tmpTarget.copy(s).setY(s.y + 1.2);
      this.fov = 55;
    } else {
      this.pos.copy(s).addScaledVector(this.tmpDir, -35).addScaledVector(this.tmpSide, 18).setY(s.y + 55);
      this.tmpTarget.copy(s).setY(s.y + 2);
      this.fov = 68;
    }
    this.pos.y = THREE.MathUtils.clamp(this.pos.y, 0.35, 200);
    const lim = City.EXTENT + 600;
    this.pos.x = THREE.MathUtils.clamp(this.pos.x, -lim, lim);
    this.pos.z = THREE.MathUtils.clamp(this.pos.z, -lim, lim);
    // Derive yaw/pitch from the camera->target delta in applyCamera's convention.
    this.tmpLook.subVectors(this.tmpTarget, this.pos);
    const horiz = Math.hypot(this.tmpLook.x, this.tmpLook.z);
    this.yaw = Math.atan2(-this.tmpLook.x, -this.tmpLook.z);
    this.pitch = Math.atan2(-this.tmpLook.y, horiz);
    this.roll = 0;
    this.persistPrefs();
    if (this.director) this.syncPanel();
    this.presetFlashUntil = performance.now() + 1400;
    this.hint.textContent = `PRESET ${n} — ${names[n]} · ENTER SAVE · 1-5 TO CHANGE`;
    this.applyCamera();
  }

  /** Re-aim at the player (or their car) from the current camera position, keeping its exact distance, FOV and roll.
   *  factor != 1 (Shift+C half / Alt+C double) re-steps the camera along the subject direction, clamped 2–80 m. */
  private centreOnSubject(factor = 1) {
    this.tmpTarget.copy(this.game.player.position).setY(this.game.player.position.y + 1.2);
    this.tmpLook.subVectors(this.tmpTarget, this.pos);
    const dist = this.tmpLook.length();
    const oldDist = dist;
    let clampMsg = '';
    if (dist < 0.001) {
      if (factor === 1) return;
      this.tmpFwd.set(-Math.sin(this.yaw) * Math.cos(this.pitch), -Math.sin(this.pitch), -Math.cos(this.yaw) * Math.cos(this.pitch));
      this.pos.copy(this.tmpTarget).addScaledVector(this.tmpFwd, -THREE.MathUtils.clamp(8 * factor, 2, 80));
    } else if (factor !== 1) {
      const raw = dist * factor;
      const desired = THREE.MathUtils.clamp(raw, 2, 80);
      if (desired !== raw) clampMsg = raw < 2 ? 'MIN 2 M' : 'MAX 80 M';
      this.tmpLook.normalize();
      this.pos.copy(this.tmpTarget).addScaledVector(this.tmpLook, -desired);
    }
    this.tmpLook.subVectors(this.tmpTarget, this.pos);
    const horiz = Math.hypot(this.tmpLook.x, this.tmpLook.z);
    this.yaw = Math.atan2(-this.tmpLook.x, -this.tmpLook.z);
    this.pitch = Math.atan2(-this.tmpLook.y, horiz);
    this.orbiting = false;
    this.applyCamera();
    const step = factor !== 1 ? `${oldDist.toFixed(1)} M → ${this.tmpLook.length().toFixed(1)} M` : `${this.tmpLook.length().toFixed(1)} M`;
    this.flash(`${clampMsg ? `${clampMsg} · ` : ''}CENTRED ON SUBJECT · ${step} — SHIFT+C HALF · ALT+C DOUBLE · ${this.director ? 'DRAG TO ORBIT' : 'MOUSE TO ORBIT'} · ENTER SAVE`);
  }

  /** Orbit preset 5: orbitRadius around the subject, gentle rise/fall, always looking at it. */
  private updateOrbit(dt: number) {
    // Airborne = in a vehicle with no wheels touching (grounded===0), or on
    // foot while jumping. The camera keeps orbiting, but the capture-angle
    // (and therefore its boundaries) pauses until the subject lands.
    const pv = this.game.player.vehicle;
    const airborne = pv ? pv.grounded === 0 : !this.game.player.grounded;
    this.orbitCapturePaused = airborne;
    if (dt > 0) {
      this.orbitAngle += dt * this.orbitSpeed * this.orbitDir;
      if (!airborne) this.orbitCaptureAngle += dt * this.orbitSpeed * this.orbitDir;
    }
    this.tmpSubject.copy(this.game.player.position);
    const s = this.tmpSubject;
    this.pos.set(
      s.x + Math.sin(this.orbitAngle) * this.orbitRadius,
      Math.max(0.35, s.y + this.orbitHeight + Math.sin(this.orbitAngle * 1.5) * 1.1),
      s.z + Math.cos(this.orbitAngle) * this.orbitRadius,
    );
    this.tmpTarget.copy(s).setY(s.y + 1.2);
    this.tmpLook.subVectors(this.tmpTarget, this.pos);
    const horiz = Math.hypot(this.tmpLook.x, this.tmpLook.z);
    this.yaw = Math.atan2(-this.tmpLook.x, -this.tmpLook.z);
    this.pitch = Math.atan2(-this.tmpLook.y, horiz);
    this.roll = 0;
    this.applyCamera();
    // Holding Shift while orbiting: one PNG per full revolution (any PI boundary
    // with Alt+Shift). Boundaries advance even when Shift is released, so
    // re-pressing never fires instantly; full mode skips odd (half) boundaries.
    // While airborne the boundary check is skipped entirely: the frozen
    // capture-angle cannot cross, so no frame is burned mid-air and the
    // next capture still waits a full rev/half-rev after landing.
    const shift = this.game.input.down('ShiftLeft') || this.game.input.down('ShiftRight');
    const half = shift && (this.game.input.down('AltLeft') || this.game.input.down('AltRight'));
    if (!airborne && shift && !half && this.orbitCaptureK % 2 !== 0) this.orbitCaptureK += this.orbitDir;
    const crossed = () => this.orbitDir > 0
      ? this.orbitCaptureAngle >= this.orbitCaptureBase + this.orbitCaptureK * Math.PI
      : this.orbitCaptureAngle <= this.orbitCaptureBase + this.orbitCaptureK * Math.PI;
    while (!airborne && crossed()) {
      if (shift) this.capture();
      this.orbitCaptureK += this.orbitDir * (half ? 1 : 2);
    }
  }

  private applyCamera() {
    const cam = this.game.gfx.camera;
    // Match Game.updateCamera's offset convention: forward is the opposite of the offset direction.
    this.tmpFwd.set(
      -Math.sin(this.yaw) * Math.cos(this.pitch),
      -Math.sin(this.pitch),
      -Math.cos(this.yaw) * Math.cos(this.pitch),
    );
    cam.position.copy(this.pos);
    this.tmpLook.copy(this.pos).add(this.tmpFwd);
    cam.lookAt(this.tmpLook);
    if (this.roll !== 0) cam.rotateZ(this.roll);
    if (Math.abs(cam.fov - this.fov) > 0.01) { cam.fov = this.fov; cam.updateProjectionMatrix(); }
  }

  private capture() {
    const canvas = this.game.gfx.renderer.domElement;
    // Render synchronously, then toBlob in the same task: the drawing buffer is
    // still valid even without preserveDrawingBuffer.
    this.game.gfx.render(0);
    const name = `havocbay-${new Date().toISOString().replace(/[:.]/g, '-')}.png`;
    // Snapshot the framing now: the blob callback is async, and the hint
    // expiry in update() must not wipe the shot log before it is read.
    const tod = this.game.gfx.timeOfDay;
    const shotFov = Math.round(this.fov);
    const shotRoll = this.roll;
    const shot = `${name} · FOV ${shotFov} · ROLL ${Math.round(THREE.MathUtils.radToDeg(shotRoll))}° · ${String(Math.floor(tod)).padStart(2, '0')}:${String(Math.floor((tod % 1) * 60)).padStart(2, '0')}`;
    this.presetFlashUntil = performance.now() + 4000;
    this.hint.textContent = `SAVING ${shot}`;
    canvas.toBlob((blob) => {
      if (!blob) { this.presetFlashUntil = performance.now() + 4000; this.hint.textContent = 'PHOTO SAVE FAILED'; return; }
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = name;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 4000);
      this.shots += 1;
      this.persistShots();
      this.persistLastShot(shotFov, shotRoll, tod, this.grade);
      this.presetFlashUntil = performance.now() + 4000;
      this.hint.textContent = `SAVED ${shot} · SHOT ${this.shots} — ENTER AGAIN FOR ANOTHER SHOT`;
    }, 'image/png');
  }

  update() {
    const g = this.game;
    if (!this.active) return;
    // Re-assert: other systems (e.g. Cheats slow-mo) run before this one.
    g.timeScale = this.director ? 0 : 0.0001;
    if (this.director && g.input.pressed('KeyL')) {
      if (g.input.locked) document.exitPointerLock?.();
      else g.gfx.renderer.domElement.requestPointerLock?.();
    }
    if (g.input.pressed('Enter')) { this.capture(); return; }
    if (g.input.pressed('Escape')) { this.exit(); return; }
    if (g.input.pressed('Digit1')) this.applyPreset(1);
    else if (g.input.pressed('Digit2')) this.applyPreset(2);
    else if (g.input.pressed('Digit3')) this.applyPreset(3);
    else if (g.input.pressed('Digit4')) this.applyPreset(4);
    else if (g.input.pressed('Digit5')) this.applyPreset(5);
    if (this.director && g.input.pressed('Digit0')) {
      if (g.input.down('ShiftLeft') || g.input.down('ShiftRight')) this.clearLastShot();
      else this.recallLastShot();
    }
    // Plain C while orbiting is already swallowed by the capture handler
    // above (radius out); Shift/Alt+C fall through to centre here, in both
    // director and F5 modes.
    if (g.input.pressed('KeyC')) {
      g.input.consume('KeyC');
      const factor = g.input.down('AltLeft') || g.input.down('AltRight') ? 2 : g.input.down('ShiftLeft') || g.input.down('ShiftRight') ? 0.5 : 1;
      this.centreOnSubject(factor);
    }
    const shiftHeld = g.input.down('ShiftLeft') || g.input.down('ShiftRight');
    if (g.input.pressed('KeyH')) {
      if (shiftHeld) { this.clearPersistedPref('hidden', 'SUBJECT HIDE'); }
      else {
        this.forgottenPrefs.delete('hidden');
        this.hidden = !this.hidden;
        this.persistPrefs();
        this.flash(this.hidden ? 'SUBJECT HIDDEN — H TO SHOW · J PEDS · I CRAFT · B GRADE · ENTER SAVE' : 'SUBJECT SHOWN — H TO HIDE · J PEDS · I CRAFT · B GRADE · ENTER SAVE');
      }
    }
    if (g.input.pressed('KeyJ')) {
      // PhotoMode runs before SideJobs/OddJobs: swallow the press so J does not start/cancel a job.
      g.input.consume('KeyJ');
      if (shiftHeld) { this.clearPersistedPref('hidePeds', 'PEDESTRIAN HIDE'); }
      else {
        this.forgottenPrefs.delete('hidePeds');
        this.hidePeds = !this.hidePeds;
        this.persistPrefs();
        this.flash(this.hidePeds ? 'PEDESTRIANS HIDDEN — J TO SHOW · H SUBJECT · I CRAFT · ENTER SAVE' : 'PEDESTRIANS SHOWN — J TO HIDE · H SUBJECT · I CRAFT · ENTER SAVE');
      }
    }
    if (g.input.pressed('KeyI')) {
      g.input.consume('KeyI');
      this.hideTraffic = !this.hideTraffic;
      this.persistPrefs();
      if (!this.hideTraffic) this.restoreCrafts();
      this.flash(this.hideTraffic ? 'TRAFFIC + AIRCRAFT/BOATS HIDDEN — I TO SHOW · H SUBJECT · J PEDS · ENTER SAVE' : 'TRAFFIC + AIRCRAFT/BOATS SHOWN — I TO HIDE · H SUBJECT · J PEDS · ENTER SAVE');
    }
    if (g.input.pressed('KeyB')) {
      if (shiftHeld) { this.clearPersistedPref('grade', 'GRADE'); }
      else {
        this.forgottenPrefs.delete('grade');
        this.grade = (this.grade + 1) % 3;
        this.persistPrefs();
        this.flash(this.grade === 1 ? 'GRADE: WARM — B FOR COOL · ENTER SAVE' : this.grade === 2 ? 'GRADE: COOL — B FOR NATURAL · ENTER SAVE' : 'GRADE: NATURAL — B FOR WARM · ENTER SAVE');
      }
    }

    const now = performance.now();
    if (this.presetFlashUntil && now > this.presetFlashUntil) {
      this.presetFlashUntil = 0;
      if (this.director) this.refreshDistanceHint(); else this.hint.textContent = this.orbiting ? this.orbitHint() : this.hintDefault;
    }
    const dt = Math.min(0.1, (now - this.lastNow) / 1000);
    this.lastNow = now;
    const input = g.input;

    // Any fly input hands the camera back from the orbit dolly.
    if (this.orbiting && (input.down('KeyW') || input.down('KeyA') || input.down('KeyS') || input.down('KeyD')
      || input.down('KeyQ') || input.down('KeyE') || (input.locked && (input.mouseDX || input.mouseDY))
      || this.dragDX || this.dragDY)) this.orbiting = false;

    // Mouse look (Input accumulates movement only while pointer-locked).
    if (input.locked && (input.mouseDX || input.mouseDY)) {
      this.yaw -= input.mouseDX * 0.0024;
      this.pitch = THREE.MathUtils.clamp(this.pitch + input.mouseDY * 0.002, -1.5, 1.5);
    }
    if (this.director && (this.dragDX || this.dragDY)) {
      this.yaw -= this.dragDX * 0.005;
      this.pitch = THREE.MathUtils.clamp(this.pitch + this.dragDY * 0.004, -1.5, 1.5);
    }
    this.dragDX = 0; this.dragDY = 0;
    if (input.wheel) { this.fov = THREE.MathUtils.clamp(this.fov + input.wheel * 3, 30, 110); this.forgottenPrefs.delete('fov'); this.persistPrefs(); if (this.director) this.syncPanel(); }

    if (input.down('KeyW') || input.down('KeyA') || input.down('KeyS') || input.down('KeyD')
      || input.down('KeyQ') || input.down('KeyE')) this.clearSavedPreset();

    // WASD + Q/E free-fly. dt here is real (unscaled) time — update() gets scaled dt.
    this.tmpFwd.set(
      -Math.sin(this.yaw) * Math.cos(this.pitch),
      -Math.sin(this.pitch),
      -Math.cos(this.yaw) * Math.cos(this.pitch),
    );
    this.tmpRight.crossVectors(this.tmpFwd, this.tmpUp).normalize();
    const speed = (input.down('ShiftLeft') || input.down('ShiftRight') ? 45 : 18);
    this.tmpMove.set(0, 0, 0)
      .addScaledVector(this.tmpFwd, input.axis('KeyS', 'KeyW') * speed * dt)
      .addScaledVector(this.tmpRight, input.axis('KeyA', 'KeyD') * speed * dt);
    if (input.down('KeyE')) this.tmpMove.y += speed * dt;
    if (input.down('KeyQ')) this.tmpMove.y -= speed * dt;
    this.pos.add(this.tmpMove);
    this.pos.y = THREE.MathUtils.clamp(this.pos.y, 0.35, 200);
    const lim = City.EXTENT + 600;
    this.pos.x = THREE.MathUtils.clamp(this.pos.x, -lim, lim);
    this.pos.z = THREE.MathUtils.clamp(this.pos.z, -lim, lim);
    if (this.orbiting) this.updateOrbit(dt);
    this.refreshDistanceHint();
    this.showOrbitCaptureHint();
  }
}

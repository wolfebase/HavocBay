/**
 * S1399 - Rare skies. Some evenings stop you: a blood-orange sunset, a violet
 * storm edge, high rippled cloud lit from below, a double sun halo, or a huge
 * low moon. ONE sky, one owner: no domes or sheets - the looks are five
 * uniforms in Atmosphere.patchSky (hbBlood / hbViolet / hbRipple / hbHalo /
 * hbMoon, applied before the horizon haze so the sky still meets the fog),
 * plus drives into game.gfx.wx (cloud / overcast) and game.gfx.celestial
 * (moon scale + full phase, sun scale). One roll per game day at 18:00
 * (evening looks) and 20:30 (moon); fades in over a game hour, toast tells
 * the player to look up. At full strength an interact offer pays to log it
 * (bonus while the NightPhoto contest is open). Zero draw calls, zero meshes.
 * debug().force / start(look) / stop() for the on-air test.
 */
import * as THREE from 'three';
import type { Game, System } from '../core/Game';
import { skyUniforms } from '../render/Atmosphere';

export type RareLook = 'blood' | 'violet' | 'ripple' | 'halo' | 'moon';
export const RARE_LOOKS: RareLook[] = ['blood', 'violet', 'ripple', 'halo', 'moon'];
const EVENING: RareLook[] = ['blood', 'violet', 'ripple', 'halo'];
const LABEL: Record<RareLook, string> = {
  blood: 'BLOOD SUNSET', violet: 'VIOLET STORM EDGE', ripple: 'RIPPLED SKY', halo: 'DOUBLE SUN HALO', moon: 'HUGE LOW MOON',
};
const WX: Record<RareLook, { cloud: number; overcast: number }> = {
  blood: { cloud: 0.38, overcast: 0.05 },
  violet: { cloud: 0.88, overcast: 0.45 },
  ripple: { cloud: 0.62, overcast: 0.08 },
  halo: { cloud: 0.28, overcast: 0 },
  moon: { cloud: 0.22, overcast: 0 },
};
const _dir = new THREE.Vector3();

export class RareSkies implements System {
  private look: RareLook | null = null;
  private intent = false;
  private forced = false;
  private strength = 0;
  private announced = false;
  private captured = false;
  private prevTod = 0;
  private day = 0;
  private rolledEvening = -1;
  private rolledMoon = -1;
  private moonTouched = false;
  private savedPhase = 0.62;
  private sunTouched = false;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';

  constructor(private game: Game) {
    (game as any).rareSkies = this;
    this.prevTod = game.gfx.timeOfDay;
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
  }

  /** True when this look is visible at the current sun height: evening looks need the sun above or close to the horizon, the moon needs dark. */
  private fitsLook(look: RareLook | null, elev = this.game.gfx.elev): boolean {
    if (!look) return false;
    return look === 'moon' ? elev < -0.1 : elev >= -0.1 && elev < 0.32;
  }

  /** Force a look (no arg: a look that fits the current sun height). The on-air test calls this when inactive. */
  start(look?: RareLook) {
    this.forced = true;
    this.intent = true;
    this.look = look && this.fitsLook(look) ? look
      : this.fitsLook('moon') ? 'moon'
      : this.fitsLook('blood') ? 'blood'
      : look ?? (this.game.gfx.elev < -0.08 ? 'moon' : 'blood');
    this.announced = false;
    this.captured = false;
  }
  force(look: RareLook) { this.start(look); }
  stop() { this.forced = false; this.intent = false; this.look = null; }
  busy() { return this.strength > 0.05; }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private capture() {
    const g = this.game;
    if (!this.fitsLook(this.look)) return; // clock left the window: no pay for a sky you cannot see
    g.gfx.camera.getWorldDirection(_dir);
    if (_dir.y < 0.12) {
      g.hud.toast('LOOK UP FIRST', 'Turn the camera into the sky, then log it');
      return;
    }
    const photo = (g as any).nightPhoto?.debug?.() as { active?: boolean } | undefined;
    const pay = photo?.active ? 300 : 200;
    this.captured = true;
    g.bus.emit('cash', { amount: pay, reason: 'rare sky logged' });
    g.hud.toast('RARE SKY LOGGED', `+${pay} dollars${photo?.active ? ' - NightPhoto bonus' : ''}`);
    g.shake += 0.1;
  }

  private applyCelestial() {
    const cel = this.game.gfx.celestial;
    if (this.look === 'moon' && this.strength > 0.01) {
      if (!this.moonTouched) { this.moonTouched = true; this.savedPhase = cel.moonPhase; }
      cel.moonPhase = 0.5;
      cel.moon.scale.setScalar(300 * (1 + 1.25 * this.strength));
    } else if (this.moonTouched && this.strength <= 0.001) {
      this.moonTouched = false;
      cel.moonPhase = this.savedPhase;
      cel.moon.scale.setScalar(300);
    }
    if (this.look === 'halo' && this.strength > 0.01) {
      this.sunTouched = true;
      cel.sun.scale.setScalar(80 * (1 + 0.12 * this.strength));
    } else if (this.sunTouched && this.strength <= 0.001) {
      this.sunTouched = false;
      cel.sun.scale.setScalar(80);
    }
  }

  update(dt: number) {
    const g = this.game, tod = g.gfx.timeOfDay, was = this.prevTod;
    this.prevTod = tod;
    if (was > tod) this.day++;
    if (!this.forced && !this.intent) {
      if (was < 18 && tod >= 18 && this.rolledEvening !== this.day) {
        this.rolledEvening = this.day;
        if (Math.random() < 0.35) {
          this.intent = true;
          this.look = EVENING[Math.floor(Math.random() * EVENING.length)];
          this.announced = false; this.captured = false;
        }
      }
      if (was < 20.5 && tod >= 20.5 && this.rolledMoon !== this.day && !this.intent) {
        this.rolledMoon = this.day;
        if (Math.random() < 0.3) {
          this.intent = true; this.look = 'moon';
          this.announced = false; this.captured = false;
        }
      }
    }
    if (!this.forced && this.intent && this.look) {
      if (this.look === 'moon' ? tod >= 5.2 : tod >= 21.2) this.intent = false; // look stays until strength drains
    }
    // a look only shows in its sun-height window: the showreel jumps the clock, so a sunset look must not
    // colour a dark sky, nor a big moon the day. Leaving the window (by drift or jump) cancels at once and
    // fades fast; HUD, toast and pay below all re-check fits.
    const fits = this.fitsLook(this.look, g.gfx.elev);
    if (this.look && !fits) { this.forced = false; this.intent = false; }
    const target = this.intent && this.look && fits ? 1 : 0;
    const rate = target > this.strength ? (this.forced ? 0.45 : 1 / 60) : !fits ? 0.75 : (this.forced ? 0.45 : 1 / 30);
    this.strength += Math.sign(target - this.strength) * Math.min(Math.abs(target - this.strength), rate * Math.min(dt, 0.1));
    if (this.strength <= 0.001 && !this.intent) this.look = null;

    skyUniforms.hbBlood.value = this.look === 'blood' ? this.strength : 0;
    skyUniforms.hbViolet.value = this.look === 'violet' ? this.strength : 0;
    skyUniforms.hbRipple.value = this.look === 'ripple' ? this.strength : 0;
    skyUniforms.hbHalo.value = this.look === 'halo' ? this.strength : 0;
    skyUniforms.hbMoon.value = this.look === 'moon' ? this.strength : 0;

    if (this.strength > 0.01 && this.look) {
      const w = g.gfx.wx, t = WX[this.look];
      w.cloud += (t.cloud - w.cloud) * this.strength;
      w.overcast += (t.overcast - w.overcast) * this.strength;
      this.applyCelestial();
      if (fits && this.strength >= 0.35 && !this.announced) {
        this.announced = true;
        const photo = (g as any).nightPhoto?.debug?.() as { active?: boolean } | undefined;
        g.hud.toast(LABEL[this.look], photo?.active ? 'Look up - NightPhoto pays double for it' : 'Look up, rare sky tonight');
      }
    } else {
      this.applyCelestial();
    }
    if (fits && this.strength >= 0.5 && this.look && !this.captured && !g.dead) {
      const photo = (g as any).nightPhoto?.debug?.() as { active?: boolean } | undefined;
      const p = g.player.position;
      (g as any).interact?.offer({
        id: 'rare-sky-log', x: p.x, y: 1, z: p.z, r: 4, priority: 4,
        label: `Log the rare sky - ${photo?.active ? 300 : 200} dollars`,
        act: () => this.capture(),
      });
    }
    this.setHud(fits && this.strength > 0.05 && this.look ? `RARE SKY: ${LABEL[this.look]} - look up!` : '');
  }

  debug() {
    return {
      active: this.strength > 0.05, visible: this.strength > 0.05,
      look: this.look, fits: this.fitsLook(this.look), strength: +this.strength.toFixed(3), forced: this.forced,
      intent: this.intent, tod: +this.game.gfx.timeOfDay.toFixed(2), elev: +this.game.gfx.elev.toFixed(3),
      looks: RARE_LOOKS, wxCloud: +this.game.gfx.wx.cloud.toFixed(2),
      moonScale: +this.game.gfx.celestial.moon.scale.x.toFixed(1), captured: this.captured, day: this.day,
    };
  }

  dispose() {
    this.stop();
    this.strength = 0;
    skyUniforms.hbBlood.value = 0; skyUniforms.hbViolet.value = 0;
    skyUniforms.hbRipple.value = 0; skyUniforms.hbHalo.value = 0; skyUniforms.hbMoon.value = 0;
    this.applyCelestial();
    this.setHud('');
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).rareSkies;
  }
}

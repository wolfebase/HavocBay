import type { Game } from '../core/Game';
import { IS_PLAY } from '../ui/play/mode';

/**
 * A third one, on foot or by car: the helicopter has them, a roof helps.
 * Two short tips on how to shake off the police by car, each once per profile: the first with two stars or more in a car and in sight of the police, the second
 * once the player is out of sight (or 25 s on). They use the slim caption line (radio, contacts), so phones get them too and a new one never covers another;
 * they wait for a conversation, for other captions and for a fresh objective, and count as read only once they were really shown. Never on the stream page.
 */
const KEY = 'hb.tips.chase', WHO = 'TIP';
const ROOF_KEY = 'hb.tips.roof', ROOF = 'Get under a roof: the helicopter cannot see you there';
const TEXT = ['Turn off and get out of sight', 'Park in an alley or change cars where nobody sees you'];

export class ChaseTips {
  private n = 9;
  private roof = true; private heliT = 0;
  private t = 0;
  private poll = 0;

  constructor(private game: Game) {
    if (!IS_PLAY) return;
    this.n = 0; this.roof = false;
    try { this.roof = !!localStorage.getItem(ROOF_KEY); } catch { /* private mode */ }
    try { this.n = Number(localStorage.getItem(KEY)) || 0; } catch { /* private mode: shown again next visit */ }
  }

  update(dt: number) {
    if (this.n >= TEXT.length && this.roof && this.poll <= 0) return;
    if ((this.poll -= dt) > 0) return;
    this.poll = 0.25;
    const g = this.game as any, w = g.wanted, hud = g.missions?.hud;
    if (!hud) return;
    const talk = !!g.dialogue?.playing;
    if (hud.voice === WHO) { if (talk) hud.capT = Math.min(hud.capT, 0.01); return; } // a conversation begins: the tip makes room
    if (!this.roof && g.started && !g.dead && !g.autopilot?.active && w?.level > 0) {
      let on = false; for (const h of g.policeHeli?.helis ?? []) on ||= h.sees; this.heliT = on ? this.heliT + 0.25 : 0;
      if (this.heliT > 4 && !talk && !(hud.capT > 0) && !hud.capQueue?.length && !((g.hud?.calm?.stepAge?.() ?? 99) < 5)) { hud.caption(WHO, '#ffd84a', ROOF, 5); this.roof = true; try { localStorage.setItem(ROOF_KEY, '1'); } catch { /* ignore */ } return; }
    } else this.heliT = 0;
    if (this.n >= TEXT.length) { this.poll = 0; return; }
    if (!g.started || g.dead || g.autopilot?.active || !g.player.vehicle || !(w?.level >= 2)) { this.t = 0; return; }
    this.t += 0.25;
    if (this.n === 0 ? this.t < 2 || w.unseen > 2 : this.t < 10 || (w.unseen < 1.5 && this.t < 25)) return;
    if (talk || hud.capT > 0 || hud.capQueue?.length || (g.hud?.calm?.stepAge?.() ?? 99) < 5) return;
    hud.caption(WHO, '#ffd84a', TEXT[this.n], 5);
    this.n++; this.t = 0;
    try { localStorage.setItem(KEY, String(this.n)); } catch { /* ignore */ }
  }
}

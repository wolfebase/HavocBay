import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { groundY } from '../ai/PedTypes';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';

/**
 * S1219 Bust Negotiation - talk your way out of the handcuffs.
 *
 * Wanted only busts at 1-2 stars (Wanted.bustTimer, 3.2 s boxed in). At 3+
 * stars it never busts you, so this feature keeps its own local bust timer:
 * a unit car within 6 m on foot charges it, and once it trips (or Wanted's
 * own bustTimer is running) one officer ped steps out and offers a talk.
 * Accepting opens a 3-minute, 4-beat dialogue: bribe (50-200 dollars,
 * escalating), make a promise, or bluff (only lands once the officer has
 * backed more than 12 m away - he keeps drifting off while you talk).
 * 3 good beats walk away with half the heat and PAY.gig; fewer and the
 * cuffs stay on. Every beat is a tap choice, so phones get the whole loop.
 */

const NEAR_M = 8; // offer range to the officer
const UNIT_M = 6; // unit car distance that charges the local bust timer
const BLUFF_M = 12; // officer must be beyond this for a bluff to land
const TRIP_S = 2.5; // local bust timer needed before the offer appears
const NEGOTIATE_S = 180; // 3 minutes
const BRIBE_COSTS = [50, 100, 150, 200];
const RETREAT_MPS = 1.6; // officer backing away while talking
const MAX_RETREAT = 24; // do not let him walk off the street

interface Beat {
  officer: string;
  promise: string;
  bluff: string;
}

const BEATS: Beat[] = [
  {
    officer: 'Hands up. You have been a busy person, and this street has cameras.',
    promise: 'I will stay clear of this district. Word of honour - and I mean it.',
    bluff: 'I swear I was just passing through. No one here knows my face.',
  },
  {
    officer: 'Passing through? I have your description from three incidents this week.',
    promise: 'Give me one clean shot at turning it around. I will report in, every day.',
    bluff: 'Then you are chasing the wrong man. That jacket belongs to a friend.',
  },
  {
    officer: 'Your friend is on his way home, and he is going to be very surprised.',
    promise: 'Fine - I will help you find whoever set me up. On your terms, officer.',
    bluff: 'My lawyer is already on the phone. This conversation is over.',
  },
  {
    officer: 'Last chance. I can cuff you here, or I can let you walk and forget this street.',
    promise: 'Walk me to the station and I will tell you everything. Just not in handcuffs.',
    bluff: 'You do not have a warrant. Walk away and this never happened.',
  },
];

export class BustNegotiation implements System {
  static anchor = { x: 0, z: 0, r: 120 };

  private disposed = false;
  private group = new THREE.Group();
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private ring: InstHandle | null = null;
  private officer: CharacterModel | null = null;
  private ox = 0;
  private oz = 0;
  private hasOfficer = false;
  private ringX = NaN;
  private ringZ = NaN;
  private ringColor = 0xff3344;
  private blip: Blip = { x: 0, z: 0, color: '#ff3344', size: 11 };
  private bustT = 0;
  private threat = false;
  private talking = false;
  private beat = 0;
  private good = 0;
  private deadline = 0;
  private cooldownUntil = 0;

  constructor(private game: Game) {
    (game as any).bustNegotiation = this;
    this.group.name = 'bust-negotiation';
    this.game.gfx.scene.add(this.group);
    try {
      const d = document.createElement('div');
      d.style.cssText = 'font:700 16px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center;display:none';
      this.game.hud.region('bc').appendChild(d);
      this.hud = d;
    } catch { this.hud = null; }
    try {
      this.ring = inst.add('ring', { x: 0, y: 0.08, z: 0, scale: 2.2, color: 0xff3344, owner: this.group, visible: false });
    } catch { this.ring = null; }
  }

  // ------------------------------------------------------------ helpers

  private wanted(): { level: number; heat: number; bustTimer: number; units: { car: { position: THREE.Vector3; destroyed?: boolean } }[]; addHeat: (h: number) => void } | undefined {
    const w = (this.game as any).wanted;
    return w && typeof w.level === 'number' ? w : undefined;
  }

  private level(): number { return this.wanted()?.level ?? 0; }

  private nearestUnitDist(): number {
    const w = this.wanted();
    if (!w || !Array.isArray(w.units)) return Infinity;
    const p = this.game.player.position;
    let best = Infinity;
    for (const u of w.units) {
      const c = u?.car;
      if (!c || c.destroyed || !c.position) continue;
      const d = Math.hypot(c.position.x - p.x, c.position.z - p.z);
      if (d < best) best = d;
    }
    return best;
  }

  private officerDist(): number {
    if (!this.hasOfficer) return Infinity;
    const p = this.game.player.position;
    return Math.hypot(this.ox - p.x, this.oz - p.z);
  }

  private snd(path: string, vol = 0.5) {
    try { (this.game as any).audio?.play(path, { volume: vol }); } catch { /* audio optional */ }
  }

  private setHud(s: string): void {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private setRingColor(color: number) {
    if (color === this.ringColor) return;
    this.ringColor = color;
    try { this.ring?.setColor(color); } catch { /* marker optional */ }
  }

  private setRingVisible(v: boolean) {
    if (!this.ring) return;
    try { this.ring.setVisible(v); } catch { /* marker optional */ }
  }

  private removeOfficer() {
    if (this.officer) {
      this.group.remove(this.officer.object);
      this.officer = null;
    }
    this.hasOfficer = false;
    this.ringX = NaN; this.ringZ = NaN;
  }

  private spawnOfficer() {
    if (this.hasOfficer) return;
    const p = this.game.player.position;
    const fx = Math.sin(this.game.player.facing), fz = Math.cos(this.game.player.facing);
    this.ox = p.x + fx * 5;
    this.oz = p.z + fz * 5;
    try {
      const m = new CharacterModel(MODELS.man);
      m.applyLook(randomLook('police', false));
      m.object.position.set(this.ox, groundY(this.ox, this.oz), this.oz);
      m.object.rotation.y = Math.atan2(p.x - this.ox, p.z - this.oz);
      m.whenReady.then(() => {
        if (!this.disposed && this.officer === m) { try { m.play('idle', 0); } catch { /* clip optional */ } }
      }).catch(() => {});
      this.group.add(m.object);
      this.officer = m;
      this.hasOfficer = true;
    } catch { this.officer = null; this.hasOfficer = false; }
  }

  private resetBust() {
    this.bustT = 0;
    this.threat = false;
    const w = this.wanted();
    if (w) { try { w.bustTimer = 0; } catch { /* read-only elsewhere */ } }
  }

  // ------------------------------------------------------------ negotiation

  private async negotiate(): Promise<void> {
    if (this.disposed || this.talking) return;
    const dlg = (this.game as any).dialogue as { play(lines: unknown[], opts?: unknown): Promise<string | null> } | undefined;
    if (!dlg || typeof dlg.play !== 'function') { await this.fallbackNegotiate(); return; }
    this.talking = true;
    this.beat = 0;
    this.good = 0;
    this.deadline = this.game.time + NEGOTIATE_S;
    this.setRingColor(0xffd23f);
    this.snd('/assets/audio/kenney-interface-sounds/select_001.ogg', 0.5);
    try {
      this.game.bus.emit('mission', { kind: 'start', id: 'bust-negotiation', text: 'Talk the officer down - 4 beats, 3 minutes' });
      for (let i = 0; i < BEATS.length; i++) {
        if (this.disposed || this.game.dead) break;
        if (this.game.time >= this.deadline) break;
        this.beat = i + 1;
        const b = BEATS[i];
        const pick = await dlg.play([
          { who: 'officer', text: b.officer },
          { who: 'player', text: 'Easy, officer. Let us talk this through.', choice: [
            { label: `Pay a bribe - ${BRIBE_COSTS[i]} dollars`, value: 'bribe' },
            { label: `Promise: ${b.promise}`, value: 'promise' },
            { label: `Bluff: ${b.bluff}`, value: 'bluff' },
          ] },
        ], { letterbox: true, at: { x: this.ox, z: this.oz }, lookAt: { x: this.game.player.position.x, z: this.game.player.position.z } });
        if (this.disposed || this.game.dead) break;
        if (this.game.time >= this.deadline) break;
        this.applyPick(pick, i);
      }
      if (!this.disposed && !this.game.dead) {
        if (this.game.time < this.deadline && this.good >= 3) this.win();
        else this.fail(this.game.time >= this.deadline ? 'The clock ran out - the cuffs come out.' : 'Not convincing enough. The cuffs come out.');
      }
    } catch { /* dialogue torn down mid-talk (stream / phone unload) */ }
    finally {
      this.talking = false;
      this.beat = 0;
      this.removeOfficer();
      this.setRingVisible(false);
      this.resetBust();
      this.setHud('');
    }
  }

  private applyPick(pick: string | null, i: number): void {
    if (pick === 'bribe') {
      const cost = BRIBE_COSTS[i];
      if (this.game.player.cash < cost) {
        this.game.hud.toast('SHORT ON CASH', `${cost} dollars needed - that beat is blown`);
        this.snd('/assets/audio/kenney-interface-sounds/error_001.ogg', 0.5);
        return;
      }
      this.game.bus.emit('cash', { amount: -cost, reason: 'bust negotiation bribe' });
      this.good++;
      this.game.hud.toast('BRIBE ACCEPTED', `${cost} dollars - beat ${i + 1} won`);
      this.snd('/assets/audio/kenney-interface-sounds/success_001.ogg', 0.55);
    } else if (pick === 'promise') {
      this.good++;
      this.game.hud.toast('PROMISE MADE', `beat ${i + 1} won - the officer marks it down`);
      this.snd('/assets/audio/kenney-interface-sounds/success_001.ogg', 0.55);
    } else if (pick === 'bluff') {
      const d = this.officerDist();
      if (d > BLUFF_M) {
        this.good++;
        this.game.hud.toast('BLUFF LANDED', `officer ${Math.round(d)} m away - beat ${i + 1} won`);
        this.snd('/assets/audio/kenney-interface-sounds/success_001.ogg', 0.55);
      } else {
        this.deadline -= 10;
        this.wanted()?.addHeat(50);
        this.game.hud.toast('BLUFF CALLED', `officer only ${Math.round(d)} m away - minus 10 s, plus heat`);
        this.snd('/assets/audio/kenney-interface-sounds/error_001.ogg', 0.55);
      }
    } else {
      // Esc / skip resolves to the first choice in Dialogue, but be safe.
      this.game.hud.toast('NO ANSWER', 'silence reads as guilt');
    }
  }

  private win() {
    const w = this.wanted();
    const before = w?.heat ?? 0;
    if (w && before > 0) {
      try { w.addHeat(-Math.ceil(before / 2)); } catch { /* heat is best-effort */ }
    }
    this.game.bus.emit('mission', { kind: 'pass', id: 'bust-negotiation' });
    this.game.bus.emit('cash', { amount: PAY.gig, reason: 'walked free - bust negotiation' });
    this.cooldownUntil = this.game.time + 20;
    this.snd('/assets/audio/kenney-interface-sounds/success_001.ogg', 0.6);
    this.game.hud.toast('YOU WALK AWAY', `heat halved (${before} to ${Math.floor(before / 2)}) - +${PAY.gig} dollars`);
  }

  private fail(reason: string) {
    this.game.bus.emit('mission', { kind: 'fail', id: 'bust-negotiation' });
    this.cooldownUntil = this.game.time + 15;
    this.game.hud.toast('BUSTED', reason);
    this.snd('/assets/audio/kenney-interface-sounds/error_001.ogg', 0.55);
  }

  /** No dialogue system: toast-only promises, still pays the same way. */
  private async fallbackNegotiate(): Promise<void> {
    if (this.disposed || this.talking) return;
    this.talking = true;
    this.game.hud.toast('TALKING IT THROUGH', 'no dialogue desk - promising your way out');
    await new Promise((r) => setTimeout(r, 1200));
    if (!this.disposed && !this.game.dead) this.win();
    this.talking = false;
    this.removeOfficer();
    this.setRingVisible(false);
    this.resetBust();
    this.setHud('');
  }

  // ------------------------------------------------------------ loop

  update(dt: number): void {
    if (this.disposed) return;
    const p = this.game.player;
    const onFoot = !p.vehicle;
    const w = this.wanted();

    if (this.talking) {
      // Officer keeps backing away while you talk: early bluffs fail, late ones land.
      if (this.hasOfficer && this.officerDist() < MAX_RETREAT) {
        const dx = this.ox - p.position.x, dz = this.oz - p.position.z;
        const d = Math.hypot(dx, dz) || 1;
        this.ox += (dx / d) * RETREAT_MPS * dt;
        this.oz += (dz / d) * RETREAT_MPS * dt;
        this.officer!.object.position.set(this.ox, groundY(this.ox, this.oz), this.oz);
        this.officer!.object.rotation.y = Math.atan2(p.position.x - this.ox, p.position.z - this.oz);
        try { this.officer!.play('walk', 0); } catch { /* clip optional */ }
      }
      if (this.officer && this.game.gfx.camera.position.distanceTo(this.officer.object.position) < 120) {
        try { this.officer.update(dt); } catch { /* anim optional */ }
      }
      this.blip.x = this.ox; this.blip.z = this.oz;
      this.game.frameBlips.push(this.blip);
      const left = Math.max(0, Math.ceil(this.deadline - this.game.time));
      this.setHud(`NEGOTIATION - beat ${this.beat}/4 - good ${this.good}/3 - ${left} s - officer ${Math.round(this.officerDist())} m${this.officerDist() > BLUFF_M ? ' (bluff ready)' : ''}`);
      if (this.ringX !== this.ox || this.ringZ !== this.oz) {
        this.ringX = this.ox; this.ringZ = this.oz;
        try { this.ring?.set(this.ox, groundY(this.ox, this.oz) + 0.08, this.oz, 2.2); } catch { /* marker optional */ }
      }
      this.setRingVisible(this.hasOfficer);
      return;
    }

    // Not negotiating: build / clear the bust threat. Skip entirely at zero heat.
    if (!w || w.level <= 0 || !onFoot || this.game.dead || this.game.time < this.cooldownUntil) {
      if (this.threat) { this.threat = false; this.removeOfficer(); this.setRingVisible(false); this.setHud(''); }
      if (!onFoot || this.game.dead) this.bustT = Math.max(0, this.bustT - dt * 2);
      return;
    }

    const slow = p.moveSpeed < 0.5;
    const nearUnit = this.nearestUnitDist() <= UNIT_M;
    const wantedBust = (w.bustTimer ?? 0) > 0;
    if ((nearUnit && slow && w.level >= 3) || wantedBust) this.bustT += dt;
    else this.bustT = Math.max(0, this.bustT - dt * 2);

    if (this.bustT >= TRIP_S || wantedBust) {
      this.threat = true;
      this.spawnOfficer();
      this.setRingColor(0xff3344);
      this.setRingVisible(this.hasOfficer);
      if (this.officer && this.game.gfx.camera.position.distanceTo(this.officer.object.position) < 120) {
        try { this.officer.update(dt); } catch { /* anim optional */ }
      }
      const d = Math.hypot(p.position.x - this.ox, p.position.z - this.oz);
      if (!p.vehicle && !this.game.dead && d <= NEAR_M) {
        (this.game as any).interact?.offer({
          id: 'bust-negotiation', x: this.ox, y: 1, z: this.oz, r: NEAR_M, priority: 5,
          label: `Talk your way out - ${Math.ceil(this.bustT)} s into a bust`, act: () => void this.negotiate(),
        });
      }
      this.blip.x = this.ox; this.blip.z = this.oz;
      this.game.frameBlips.push(this.blip);
      if (this.ringX !== this.ox || this.ringZ !== this.oz) {
        this.ringX = this.ox; this.ringZ = this.oz;
        try { this.ring?.set(this.ox, groundY(this.ox, this.oz) + 0.08, this.oz, 2.2); } catch { /* marker optional */ }
      }
      this.setHud(`BUST INCOMING - talk to the officer (${Math.round(d)} m) before the cuffs`);
    } else if (this.threat) {
      this.threat = false;
      this.removeOfficer();
      this.setRingVisible(false);
      this.setHud('');
    }
  }

  busy(): boolean { return this.talking || this.threat; }

  debug() {
    return {
      active: this.talking || this.threat,
      visible: this.hasOfficer || this.threat || this.talking,
      talking: this.talking,
      threat: this.threat,
      beat: this.beat,
      good: this.good,
      bustT: this.bustT,
      officerDist: this.hasOfficer ? this.officerDist() : -1,
      wanted: this.level(),
      left: this.talking ? Math.max(0, Math.ceil(this.deadline - this.game.time)) : 0,
    };
  }

  dispose(): void {
    this.disposed = true;
    this.talking = false;
    this.threat = false;
    this.removeOfficer();
    try { this.ring?.remove(); } catch { /* already gone */ }
    this.ring = null;
    this.game.gfx.scene.remove(this.group);
    this.hud?.remove();
    this.hud = null;
    delete (this.game as any).bustNegotiation;
  }
}

import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import { PAY } from './Bank';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';
import { inst, type InstHandle } from '../render/SharedInst';

const CX = 82, CZ = 82;
const OPEN_H = 8, CLOSE_H = 23;
const COST = 20;
const TAUNT_PERIOD = 60;
const TAUNT_WINDOW = 15;
const CATCH_R = 20;
const PENALTY_S = 10;
const NEAR = 420;
const RIVAL_X = CX + 7.75; // kerb bay: 7.75 m east of the x=82 avenue, parallel to it (yaw 0)
const RIVAL_Z = CZ + 14; // 14 m off the z=82 street, so clear of both roads
const STILL_SPEED = 1; // m/s: car counts as standing still below this
const STILL_FOR = 3; // s still before the offer may appear
const OFFER_WINDOW = 15; // s the offer stays up once earned
const OFFER_COOLDOWN = 600; // s between offers (10 minutes)

interface Topic {
  id: string;
  label: string;
  engine: string;
  heat: boolean;
}

const TOPICS: Topic[] = [
  { id: 'tune', label: 'Tune it up', engine: 'I hum sharper than I did this morning. Give me a tune and I will pull like a champion.', heat: false },
  { id: 'wash', label: 'Wash me clean', engine: 'Dust on my flanks. Birds think I am a billboard. Wash me and I will shine for the whole bay.', heat: false },
  { id: 'bribe', label: 'Bribe the meter', engine: 'The meter man is circling. I know a whisper that makes his ticket book close itself.', heat: true },
  { id: 'confessional', label: 'Confessional', engine: 'You have been wanted, driven wrong, parked rude. Confess to the engine. Engines do not talk to cops.', heat: true },
];

const TAUNTS = [
  'Rival engine: nice car. Shame about the driver.',
  'Rival engine: I saw your last overtake. Everyone did.',
  'Rival engine: My owner pays cash. Yours pays fines.',
  'Rival engine: Tune that and I will still outrun you.',
];

export class CarTalksBack implements System {
  static anchor = { x: CX, z: CZ, r: NEAR };
  private group = new THREE.Group();
  private ring: InstHandle | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ff4fd8', size: 9 };
  private done = new Uint8Array(4);
  private talking = false;
  private stillT = 0;
  private offerWindow = 0;
  private offerCooldown = 0;
  private lockout = 0;
  private rival: Vehicle | null = null;
  private tauntTimer = TAUNT_PERIOD;
  private tauntWindow = 0;
  private tauntArmed = false;
  private tauntIdx = 0;
  private acc = 0;
  private wantedBonus = false;
  private completions = 0;
  private disposed = false;

  constructor(private game: Game) {
    (game as any).carTalksBack = this;
    this.group.name = 'car-talks-back';
    this.game.gfx.scene.add(this.group);
    try {
      this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 4, color: 0xff4fd8, owner: this.group });
    } catch { this.ring = null; }
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 16px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
  }

  private nextIndex(): number {
    for (let i = 0; i < TOPICS.length; i++) if (!this.done[i]) return i;
    return -1;
  }

  private doneCount(): number {
    let n = 0;
    for (let i = 0; i < 4; i++) if (this.done[i]) n++;
    return n;
  }

  private open(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= OPEN_H && h < CLOSE_H;
  }

  private wantedLevel(): number {
    try { return this.game.wanted?.level ?? 0; } catch { return 0; }
  }

  private addHeat(h: number) {
    try { this.game.wanted?.addHeat?.(h); } catch { /* wanted optional */ }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private bark(big: string, small = '') {
    this.game.hud.toast(big, small);
    (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.4 });
  }

  private ensureRival() {
    if (this.rival && !this.rival.destroyed) return;
    this.rival = null;
    const v = this.game.player.vehicle;
    if (!v || !this.open()) return;
    // Kerb bay only, never ahead of a moving car: spawn fixed at (RIVAL_X, RIVAL_Z),
    // parallel to the x=82 avenue, and only while the player is standing still.
    if (Math.abs(v.speed) >= STILL_SPEED) return;
    const kind = 'sports' in VEHICLE_SPECS ? 'sports' : 'sedan' in VEHICLE_SPECS ? 'sedan' : 'van';
    try {
      const rival = this.game.spawnVehicle(kind, new THREE.Vector3(RIVAL_X, 0.9, RIVAL_Z), 0, 0xd81f8a);
      rival.input.handbrake = true;
      this.rival = rival;
    } catch { this.rival = null; }
  }

  private despawnRival() {
    const r = this.rival;
    this.rival = null;
    if (r && !r.destroyed && this.game.player.vehicle !== r) {
      try { this.game.removeVehicle(r); } catch { /* already gone */ }
    }
  }

  private fireTaunt() {
    const text = TAUNTS[this.tauntIdx % TAUNTS.length];
    this.tauntIdx++;
    this.tauntWindow = TAUNT_WINDOW;
    this.tauntArmed = true;
    this.tauntTimer = TAUNT_PERIOD;
    this.bark('RIVAL TAUNT', text);
    this.checkCatch();
  }

  private checkCatch() {
    if (!this.tauntArmed || !this.rival || this.rival.destroyed) return;
    const p = this.game.player.position;
    const d = Math.hypot(p.x - this.rival.position.x, p.z - this.rival.position.z);
    if (d < CATCH_R) {
      this.tauntArmed = false;
      this.lockout = PENALTY_S;
      this.bark('CAUGHT BY THE RIVAL', `The engine is distracted for ${PENALTY_S} seconds`);
    }
  }

  private tick() {
    const inCar = !!this.game.player.vehicle && !this.game.dead;
    if (!inCar || !this.open()) {
      this.despawnRival();
      this.tauntTimer = TAUNT_PERIOD;
      this.tauntWindow = 0;
      this.tauntArmed = false;
      this.setHud(inCar ? 'THE ENGINE IS ASLEEP - 08:00 to 23:00' : '');
      return;
    }
    this.ensureRival();
    if (this.rival && !this.rival.destroyed) {
      this.blip.x = this.rival.position.x;
      this.blip.z = this.rival.position.z;
    }
    if (this.tauntWindow > 0) {
      this.tauntWindow--;
      this.checkCatch();
    } else if (this.tauntTimer > 0) {
      this.tauntTimer--;
      if (this.tauntTimer === 0) this.fireTaunt();
    }
  }

  private applyTopic(idx: number): boolean {
    const t = TOPICS[idx];
    const wanted = this.wantedLevel() > 0;
    if (t.heat && wanted) {
      this.addHeat(-50);
      this.bark(t.label.toUpperCase(), 'Half a star melted off. The engine keeps secrets.');
    } else {
      if (this.game.player.cash < COST) {
        this.bark('NOT ENOUGH CASH', `${COST} dollars needed`);
        return false;
      }
      this.game.bus.emit('cash', { amount: -COST, reason: `car talks back: ${t.id}` });
      this.bark(t.label.toUpperCase(), `${COST} dollars - the engine purrs approvingly.`);
    }
    this.done[idx] = 1;
    if (wanted) this.wantedBonus = true;
    if (this.doneCount() === TOPICS.length) this.payGig();
    return true;
  }

  private payGig() {
    const amount = Math.round(PAY.gig * (this.wantedBonus ? 1.25 : 1));
    this.completions++;
    this.game.bus.emit('cash', { amount, reason: 'car talks back gig' });
    this.game.bus.emit('mission', { kind: 'pass', id: 'car-talks-back' });
    this.bark('ALL FOUR DONE', `+${amount} dollars${this.wantedBonus ? ' - wanted bonus included' : ''}`);
    this.done.fill(0);
    this.wantedBonus = false;
  }

  private async startTalk() {
    if (this.talking) return;
    this.talking = true;
    this.stillT = 0;
    this.offerWindow = 0;
    this.offerCooldown = OFFER_COOLDOWN;
    try {
      const dialogue = (this.game as any).dialogue as { play(lines: unknown[]): Promise<string | null> } | undefined;
      if (!dialogue || typeof dialogue.play !== 'function') {
        const idx = this.nextIndex();
        if (idx >= 0) {
          this.bark('THE ENGINE RUMBLES', TOPICS[idx].engine);
          this.applyTopic(idx);
        }
        return;
      }
      while (!this.disposed && this.game.player.vehicle && !this.game.dead) {
        const idx = this.nextIndex();
        if (idx < 0) break;
        const t = TOPICS[idx];
        const pick = await dialogue.play([
          { who: 'engine', text: t.engine },
          { who: 'player', text: 'Well? What do you want first?', choice: [
            { label: `${t.label} - ${t.heat ? 'clear half a star' : COST + ' dollars'}`, value: t.id },
            { label: 'Not yet', value: 'skip' },
          ] },
          { who: 'engine', text: 'Vroom. Fair enough. I will keep the opinions warm.' },
        ]);
        if (this.disposed || pick === null || pick === 'skip') break;
        if (pick !== t.id) break;
        if (!this.applyTopic(idx)) break;
        if (this.doneCount() === 0) break;
      }
    } catch { /* dialogue must never break the car */ }
    this.talking = false;
  }

  update(dt: number) {
    if (this.disposed) return;
    if (this.offerCooldown > 0) this.offerCooldown = Math.max(0, this.offerCooldown - dt);
    if (this.lockout > 0) this.lockout = Math.max(0, this.lockout - dt);
    const cam = this.game.gfx.camera.position;
    const nearShow = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < NEAR * NEAR;
    this.group.visible = nearShow;
    const inCar = !!this.game.player.vehicle && !this.game.dead;
    if (!inCar) {
      if (this.rival) this.despawnRival();
      this.stillT = 0;
      if (this.offerWindow > 0) { this.offerWindow = 0; this.offerCooldown = OFFER_COOLDOWN; }
      this.setHud('');
      return;
    }
    this.acc += dt;
    if (this.acc >= 1) {
      this.acc = 0;
      this.tick();
    }
    if (this.rival && !this.rival.destroyed && this.open()) {
      this.game.frameBlips.push(this.blip);
    }
    if (this.lockout > 0 || !this.open()) {
      this.stillT = 0;
      if (this.offerWindow > 0) { this.offerWindow = 0; this.offerCooldown = OFFER_COOLDOWN; }
      this.setHud(this.lockout > 0
        ? `RIVAL DISTRACTION - ${Math.ceil(this.lockout)}s`
        : 'THE ENGINE IS ASLEEP - 08:00 to 23:00');
      return;
    }
    const v = this.game.player.vehicle!;
    const still = Math.abs(v.speed) < STILL_SPEED;
    if (!still) {
      // Driving (incl. 50 km/h) never earns or keeps the offer.
      this.stillT = 0;
      if (this.offerWindow > 0) { this.offerWindow = 0; this.offerCooldown = OFFER_COOLDOWN; }
      this.setHud('');
      return;
    }
    this.stillT += dt;
    if (this.offerWindow > 0) {
      this.offerWindow = Math.max(0, this.offerWindow - dt);
      if (this.offerWindow <= 0) { this.offerCooldown = OFFER_COOLDOWN; this.setHud(''); return; }
    } else if (!this.talking && this.stillT >= STILL_FOR && this.offerCooldown <= 0) {
      this.offerWindow = OFFER_WINDOW;
    }
    if (this.offerWindow <= 0) { this.setHud(''); return; }
    const idx = this.nextIndex();
    const label = idx < 0
      ? 'Engine: start the four again'
      : `Talk to the engine - next: ${TOPICS[idx].label}`;
    if (!this.talking) {
      (this.game as any).interact?.offer({
        id: 'car-talks-back', x: v.position.x, y: 1, z: v.position.z, r: 6, priority: 1,
        label, vehicleOk: true, act: () => void this.startTalk(),
      });
    }
    this.setHud(`ENGINE ${this.doneCount()}/4 - ${idx < 0 ? 'all done, gig banked' : 'next: ' + TOPICS[idx].label}${this.wantedBonus ? ' - wanted bonus' : ''} - offer ${Math.ceil(this.offerWindow)}s`);
  }

  busy(): boolean {
    return this.talking || this.lockout > 0;
  }

  debug() {
    return {
      active: this.talking || !!this.rival || !!this.game.player.vehicle,
      visible: this.group.visible || !!this.rival,
      talking: this.talking,
      done: this.doneCount(),
      next: this.nextIndex() >= 0 ? TOPICS[this.nextIndex()].id : 'all',
      rival: !!this.rival,
      lockout: Math.ceil(this.lockout),
      offerWindow: +this.offerWindow.toFixed(1),
      offerCooldown: Math.ceil(this.offerCooldown),
      still: +this.stillT.toFixed(1),
      completions: this.completions,
    };
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.talking = false;
    this.despawnRival();
    this.setHud('');
    this.hud?.remove();
    this.hud = null;
    this.ring?.remove();
    this.ring = null;
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    delete (this.game as any).carTalksBack;
  }
}

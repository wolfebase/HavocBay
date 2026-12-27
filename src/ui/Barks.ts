import * as THREE from 'three';
import type { Game, System } from '../core/Game';
import { spread } from './Spread';

/** Crowd barks: short original one-liner speech bubbles projected over nearby
 *  pedestrians reacting to gunfire, explosions, fast cars whipping past and
 *  the player loitering too close. Max 2 visible, 2.5 s each. Ped positions
 *  are read live from `(game as any).pedestrians.peds` (no direct import). */
const MAX = 2;
const LIFE = 2.5;
const MAX_DIST = 45;
const BARK_SOUND_DIST = 110; // bus 'bark' (audio) only within this of camera/player
const PED_COOLDOWN = 8; // s between bubbles from the same ped
const GLOBAL_COOLDOWN = 0.6; // s between any two bubbles
const AUDIO_COOLDOWN = 2.5; // s between bark *sounds* from the same ped (shorter than the bubble cooldown)
const AUDIO_GLOBAL_COOLDOWN = 0.4; // s between any two bark sounds
const SOUND_ONLY_CAP = 2; // consecutive sound-only barks per ped before a bubble is required
const NEAR_MISS_SPEED = 15; // m/s
const NEAR_MISS_DIST = 4;

type BarkKind = 'shot' | 'explosion' | 'nearMiss' | 'close' | 'wanted' | 'flee' | 'night' | 'rain' | 'calm' | 'escaped' | 'fog' | 'storm';

const LINES: Record<BarkKind, string[]> = {
  shot: [
    'Hey! What the—? Back away from me!',
    'Gunfire! Everybody down!',
    'Did somebody just shoot?!',
    'I saw that. I saw everything!',
    'Get away from me, freak!',
    'Was that a gun? It was a gun!',
    'Hands up! Hands up!',
    'My ears! My ears!',
    'Freeze! Police! ...wait, no.',
    'That bullet missed me by a hair!',
    'Call the cops — no, run!',
    'I did not see anything. Nothing!',
    'Scaredy-cat in the street!',
    'Keep your fire down, will ya?',
    'I got a kid in my sights? No, I saw a guy!',
    'That bang rattled my fillings!',
  ],
  explosion: [
    'WHOA! What blew up?!',
    'Fire! Somebody call for water!',
    'My windows just shook!',
    'Earthquake? No — bigger!',
    'Oh, that was NOT a fireworks show!',
    'Run for it — the whole block!',
    'I am going to have a heart attack!',
    'That car is on FIRE!',
    'Did you drop a bomb or something?!',
    'Everything is burning! Everything!',
    'Lord have mercy, that was loud!',
    'My bag flew ten feet!',
    'Smoke everywhere — breathe through your sleeves!',
    'That could have been my building!',
    'Holy smokes, the street is melting!',
    'I need a drink after that one!',
  ],
  nearMiss: [
    'Watch where you are driving!',
    'You nearly took my legs off!',
    'Slow down, speed demon!',
    'I was three inches from the curb!',
    'That wind almost blew me over!',
    'New record: fastest taxi ever!',
    'My shoes are still warm from that pass!',
    'Drive like that again and I will park on your hood!',
    'I live here! I have a right of way!',
    'That is not a road, that is a racetrack!',
    'I counted your wheels. You had four. Lucky!',
    'One more like that and I am filing a formal complaint!',
    'Who gave you a license, a lottery ticket?!',
    'I have seen turtles drive faster!',
    'Step on it again and hear it from me, not the radio!',
    'Did you even see me standing here?!',
  ],
  close: [
    'Pardon me, you are in my personal space.',
    'You have been following me for a while.',
    'Is there something on my face?',
    'Personal space, friend. Two feet, minimum.',
    'Excuse me, I need to get past.',
    'You look like trouble. Good trouble? No?',
    'Do I know you from somewhere?',
    'I am just going to keep walking, okay?',
    'Can I help you? Probably not, but ask anyway.',
    'You have been staring a little long.',
    'This is a public sidewalk, not a stage.',
    'I am not a tourist attraction!',
    'Step back. Please. For my blood pressure.',
    'Why are you standing so close to me?',
    'Okay, this is getting weird now.',
    'I have places to be. You have places to be too.',
  ],
  wanted: [
    'Cop heat! Run, run, run!',
    'Cops are coming for you — good luck!',
    'Heat! Heat! Everybody scatter!',
    'Sirens already? This is your problem now!',
    'The whole precinct is after you!',
    'Cop heat rising — I am staying clear!',
    'You messed up big time, buddy!',
    'Do not let them catch you. Or me!',
    'Stars on your head? You are in trouble!',
    'Hide! The cops just rolled in!',
    'Run! They are not here for me!',
    'This street is about to get very loud!',
  ],
  flee: [
    'Help! Help! I am out of here!',
    'Stay away from me!',
    'I did not see anything — let me go!',
    'Too fast! Too scary! Too much!',
    'Please, not me! I am innocent!',
    'I am running! I am running!',
    'Keep your distance, please!',
    'That was way too close!',
    'I want to go home now!',
    'My heart is pounding!',
    'Do not follow me!',
    'I am scared! Stop chasing me!',
  ],
  night: [
    'Still out this late? Mind the dark corners.',
    'I should be home by now. I should.',
    'Neon looks nice, but my feet are tired.',
    'Night shift home. One more block, please.',
    'Keep your head up out here after dark.',
    'The lamps do not reach everywhere, friend.',
    'I am only waiting for the last bus. Maybe.',
    'City gets loud when the sun goes down.',
    'Tired eyes, tired feet, same old walk home.',
  ],
  rain: [
    'My umbrella is doing its best. That is the problem.',
    'Rain again. My shoes are soaked through.',
    'Hold your own umbrella, will you? I am getting wet.',
    'Puddles everywhere — mind the worst ones.',
    'This rain never quits in this town.',
    'I should have brought a heavier coat.',
    'Splashed again! The gutter owed me that one.',
    'Wet pavement, dry hopes. Same as always.',
    'Thunder soon, I can feel it in my bones.',
  ],
  fog: [
    'Can barely see my own shoes out here.',
    'Fog like this, the street could be empty. It is not.',
    'I am walking with my eyes and my elbows.',
    'Somewhere out there is a bus stop. Somewhere.',
    'This fog eats headlights for breakfast.',
    'Two steps ahead is a mystery. Three is worse.',
    'Keep left — I think. Probably left.',
    'The lamps make halos and nothing else.',
    'If a car sneaks up, I will never know.',
  ],
  storm: [
    'Lightning! Everybody get inside — now!',
    'That thunder was right on top of us!',
    'Storm of the year, and I am in it. Why?',
    'Wind is pushing me sideways, folks!',
    'Rain so hard the road is a river!',
    'Hear that? That is the sky falling, politely.',
    'I am soaked, blown and a little bit heroic.',
    'Lightning again! Do not stand where I am standing.',
    'My shoes are full. My heart is full.',
  ],
  calm: [
    'You got away — thank goodness for that!',
    'They gave up! I can breathe again.',
    'Heat is gone. Normal street, normal day.',
    'Phew. That one ended without a chase.',
    'You slipped the cops! Wild, but safe.',
    'Sirens fading — I am putting my heart back in place.',
    'All clear, all clear. Go on, lucky one.',
    'No more stars. The block can relax now.',
    'You beat the heat — do not make a habit of it!',
    'Whew. My legs are still shaking, but we are fine.',
  ],
  escaped: [
    'You outran the whole precinct! Impossible!',
    'Three stars and you vanished? Hero stuff, that!',
    'I saw the sirens turn around — the whole block gasped!',
    'That was not a getaway, that was a miracle!',
    'They gave up the chase! I cannot believe my eyes!',
    'You slipped the entire precinct like smoke!',
    'From three stars to nothing — did that really just happen?!',
    'My heart stopped, then started again. Twice!',
    'Legend status. Tell that story again, please!',
    'The cops just... left. Left! Take a bow, lucky one!',
  ],
};

interface Bark {
  el: HTMLDivElement;
  ped: { position: THREE.Vector3; alive: boolean; state: string } | null;
  pos: THREE.Vector3; // fallback world position (used if ped ref drops)
  age: number;
  active: boolean;
  kind: BarkKind;
  w: number; h: number; // size of this line on screen, measured once
}

export class Barks implements System {
  /** Per-ped bark-sound cooldown (s), exposed for the audio lane / HUD debug. */
  readonly audioCooldown = AUDIO_COOLDOWN;
  private pool: Bark[] = [];
  private lastGlobalAt = -99;
  private lastByPed = new WeakMap<object, number>();
  private lastSoundByPed = new WeakMap<object, number>();
  private soundOnlyStreak = new WeakMap<object, number>();
  private lastSoundAt = -99;
  private lastLineIdx: Record<BarkKind, number> = { shot: -1, explosion: -1, nearMiss: -1, close: -1, wanted: -1, flee: -1, night: -1, rain: -1, calm: -1, escaped: -1, fog: -1, storm: -1 };
  private lastWantedLevel = -1;
  private pollTimer = 0;
  private closeTimer = 0;
  private ambientTimer = 2;
  private readonly _proj = new THREE.Vector3();
  private readonly _fwd = new THREE.Vector3();

  constructor(private game: Game) {
    const root = document.createElement('div');
    root.id = 'barks';
    (document.getElementById('ui') ?? document.body).appendChild(root);
    const style = document.createElement('style');
    style.textContent = `
      #barks { position:absolute; inset:0; overflow:hidden; pointer-events:none; }
      .bark { position:absolute; left:0; top:0; transform:translate(-50%,-100%); display:none;
        font-family:'Bebas Neue',sans-serif; font-size:19px; letter-spacing:1px; color:#111;
        background:#fff6d8; border:2px solid #111; border-radius:10px; padding:4px 10px 5px;
        box-shadow:0 4px 14px rgba(0,0,0,.45); white-space:nowrap; max-width:42vw;
        overflow:hidden; text-overflow:ellipsis; will-change:transform,opacity; }
      .bark::after { content:''; position:absolute; left:50%; bottom:-9px; margin-left:-7px;
        border:7px solid transparent; border-top-color:#fff6d8; border-bottom:0; }
      .bark.night { background:#d6e4ff; }
      .bark.night::after { border-top-color:#d6e4ff; }
      .bark.rain { background:#ececea; }
      .bark.rain::after { border-top-color:#ececea; }
      .bark.fog { background:#b9c6d3; }
      .bark.fog::after { border-top-color:#b9c6d3; }
      .bark.storm { background:#5c5f63; color:#f2f2f2; border-color:#c0392b; }
      .bark.storm::after { border-top-color:#5c5f63; }
      .bark.calm { background:#d9efa6; border-color:#b8860b; }
      .bark.calm::after { border-top-color:#d9efa6; }
      .bark.panic { background:#ffb340; color:#221100; border-color:#7a4a00; }
      .bark.panic::after { border-top-color:#ffb340; }`;
    document.head.appendChild(style);
    for (let i = 0; i < MAX; i++) {
      const el = document.createElement('div');
      el.className = 'bark';
      root.appendChild(el);
      this.pool.push({ el, ped: null, pos: new THREE.Vector3(), age: 0, active: false, kind: 'close', w: 0, h: 0 });
    }
    (game as any).barks = this;
    game.bus.on('shot', (e) => this.onShot(e.from, e.to));
    game.bus.on('explosion', (e) => this.onExplosion(e.position, e.radius));
    game.bus.on('wantedChanged', (e) => this.onWantedChanged(e.level));
  }

  /** Force a bark at a world position (public hook for other systems / tests). */
  barkAt(pos: THREE.Vector3, kind: BarkKind): boolean {
    if (!this.canBark(null)) return false;
    return this.show(null, pos, kind);
  }

  update(dt: number) {
    const cam = this.game.gfx.camera;
    const w = window.innerWidth;
    const h = window.innerHeight;
    const peds = this.peds();
    for (let i = 0; i < this.pool.length; i++) {
      const b = this.pool[i];
      spread.drop(1 + i);
      if (!b.active) continue;
      b.age += dt;
      if (b.age >= LIFE) { this.hide(b); continue; }
      if (b.ped) {
        // Ped left the crowd / went down: drop the bubble rather than float it.
        if (!b.ped.alive || b.ped.state === 'dead' || b.ped.state === 'down' || !peds.includes(b.ped as never)) { this.hide(b); continue; }
        this._proj.copy(b.ped.position);
      } else {
        this._proj.copy(b.pos);
      }
      this._proj.y += 2.1 + Math.sin(b.age * 6) * 0.04;
      if (this._proj.distanceTo(cam.position) > MAX_DIST) { b.el.style.display = 'none'; continue; }
      cam.getWorldDirection(this._fwd);
      const dx = this._proj.x - cam.position.x, dy = this._proj.y - cam.position.y, dz = this._proj.z - cam.position.z;
      if (dx * this._fwd.x + dy * this._fwd.y + dz * this._fwd.z <= 0) { b.el.style.display = 'none'; continue; }
      this._proj.project(cam);
      if (this._proj.z > 1 || this._proj.z < -1) { b.el.style.display = 'none'; continue; }
      b.el.style.display = 'block';
      this.syncTint(b.el, b.kind);
      if (!b.w) { b.w = b.el.offsetWidth; b.h = b.el.offsetHeight; }
      const sx = (this._proj.x * 0.5 + 0.5) * w;
      b.el.style.left = `${sx.toFixed(1)}px`;
      b.el.style.top = `${spread.put(1 + i, sx, (-this._proj.y * 0.5 + 0.5) * h, b.w, b.h).toFixed(1)}px`;
      const pop = b.age < 0.14 ? 0.7 + 0.3 * (b.age / 0.14) : 1;
      const fade = b.age > LIFE - 0.5 ? Math.max(0, (LIFE - b.age) / 0.5) : 1;
      b.el.style.transform = `translate(-50%,-100%) scale(${pop.toFixed(3)})`;
      b.el.style.opacity = fade.toFixed(3);
    }
    if (!this.game.started || this.game.dead || this.game.timeScale < 0.01) return;
    this.pollTimer -= dt;
    if (this.pollTimer <= 0) { this.pollTimer = 0.2; this.pollNearMiss(); }
    this.closeTimer -= dt;
    if (this.closeTimer <= 0) { this.closeTimer = 0.6; this.pollClose(); }
    this.ambientTimer -= dt;
    if (this.ambientTimer <= 0) { this.ambientTimer = 3; this.pollAmbient(); }
  }

  private peds(): any[] {
    return (this.game as any).pedestrians?.peds ?? [];
  }

  private canBark(ped: object | null): boolean {
    if (this.game.time - this.lastGlobalAt < GLOBAL_COOLDOWN) return false;
    if (ped && this.lastByPed.get(ped) !== undefined && this.game.time - this.lastByPed.get(ped)! < PED_COOLDOWN) return false;
    return true;
  }

  /** Audio gate: shorter than the bubble gate, so a ped can be heard again
   *  (sound only, no new bubble) before its next bubble is allowed. */
  private canSound(ped: object | null): boolean {
    if (this.game.time - this.lastSoundAt < AUDIO_GLOBAL_COOLDOWN) return false;
    if (ped && this.lastSoundByPed.get(ped) !== undefined && this.game.time - this.lastSoundByPed.get(ped)! < AUDIO_COOLDOWN) return false;
    return true;
  }

  /** Sound-only is a bridge over the bubble cooldown, not a replacement:
   *  at most SOUND_ONLY_CAP in a row per ped, then a bubble must show (which
   *  clears the streak) before that ped can be heard sound-only again. */
  private canSoundOnly(ped: object | null): boolean {
    if (!ped || !this.canSound(ped)) return false;
    return (this.soundOnlyStreak.get(ped) ?? 0) < SOUND_ONLY_CAP;
  }

  private poolFull(): boolean {
    return this.pool.every((b) => b.active);
  }

  private pickLine(kind: BarkKind): string {
    const lines = LINES[kind];
    let idx = Math.floor(Math.random() * lines.length);
    if (lines.length > 1 && idx === this.lastLineIdx[kind]) idx = (idx + 1) % lines.length;
    this.lastLineIdx[kind] = idx;
    return lines[idx];
  }

  /** Emit the 'bark' sound hook only if within range and the audio cooldown
   *  passed; records the sound time on success. Returns whether it fired. */
  private emitSound(ped: any | null, pos: THREE.Vector3, kind: BarkKind, text: string): boolean {
    if (!this.canSound(ped)) return false;
    const cam = this.game.gfx?.camera?.position;
    const pl = this.game.player?.position;
    const near = (p: { x: number; y: number; z: number } | undefined) =>
      p ? Math.hypot(pos.x - p.x, pos.y - p.y, pos.z - p.z) <= BARK_SOUND_DIST : false;
    // Photo mode flies the camera far from a parked/hidden player, so the
    // player position must not keep distant barks audible: camera only.
    if ((this.game as any).photoMode?.active ? !near(cam) : (!near(cam) && !near(pl))) return false;
    this.game.bus.emit('bark', { text, position: pos.clone().setY(pos.y + 2.1), kind, bubble: true } as any); // bubble: already on screen, no floating copy
    this.lastSoundAt = this.game.time;
    if (ped) this.lastSoundByPed.set(ped, this.game.time);
    return true;
  }

  /** Sound-only bark for a ped whose bubble is still on cooldown. */
  private soundOnly(ped: any, kind: BarkKind): boolean {
    if (!ped || !this.canSoundOnly(ped)) return false;
    const resolved = this.kindFor(ped, kind);
    if (!this.emitSound(ped, ped.position, resolved, this.pickLine(resolved))) return false;
    this.soundOnlyStreak.set(ped, (this.soundOnlyStreak.get(ped) ?? 0) + 1);
    return true;
  }

  private show(ped: any | null, pos: THREE.Vector3, kind: BarkKind): boolean {
    if (!ped && !pos) return false;
    // Never steal a live bubble: with every slot busy, callers fall back to
    // sound-only so the oldest visible line stays up.
    const b = this.pool.find((slot) => !slot.active);
    if (!b) return false;
    b.ped = ped;
    b.pos.copy(ped ? ped.position : pos);
    b.kind = kind;
    b.age = 0;
    b.active = true;
    const text = this.pickLine(kind);
    b.el.textContent = text; b.w = 0;
    this.syncTint(b.el, kind);
    b.el.style.display = 'block';
    this.lastGlobalAt = this.game.time;
    if (ped) { this.lastByPed.set(ped, this.game.time); this.soundOnlyStreak.delete(ped); }
    // Bubble is visual-only beyond sound range; in range, the bus event is
    // still subject to the (shorter) audio cooldown.
    this.emitSound(ped, b.pos, kind, text);
    return true;
  }

  private hide(b: Bark) {
    b.active = false;
    b.ped = null;
    b.el.style.display = 'none';
    b.el.style.opacity = '';
    b.el.classList.remove('night', 'rain', 'fog', 'storm', 'calm', 'panic');
  }

  /** Fog > storm > rain > night: grey-blue fill in fog, dark red-edged
   *  fill in a storm, grey in rain, blue fill at night. */
  private tintClass(): 'night' | 'rain' | 'fog' | 'storm' | '' {
    const fog = (this.game as any).gfx?.wx?.fog ?? (this.game as any).weather?.cur?.fog ?? 0;
    if (fog > 0.6) return 'fog';
    const rain = (this.game as any).gfx?.wx?.rain ?? (this.game as any).weather?.cur?.rain ?? 0;
    if (rain > 0.6) return 'storm';
    if (rain > 0.3) return 'rain';
    if ((this.game as any).gfx?.night > 0.6) return 'night';
    return '';
  }

  private syncTint(el: HTMLDivElement, kind?: BarkKind) {
    // Relief always reads green/gold, whatever the weather or hour.
    if (kind === 'calm' || kind === 'escaped') {
      el.classList.add('calm');
      el.classList.remove('night', 'rain', 'fog', 'storm', 'panic');
      return;
    }
    // Panic always reads warm amber, whatever the weather or hour.
    if (kind === 'wanted' || kind === 'flee') {
      el.classList.add('panic');
      el.classList.remove('night', 'rain', 'fog', 'storm', 'calm');
      return;
    }
    el.classList.remove('calm', 'panic');
    const t = this.tintClass();
    el.classList.toggle('night', t === 'night');
    el.classList.toggle('rain', t === 'rain');
    el.classList.toggle('fog', t === 'fog');
    el.classList.toggle('storm', t === 'storm');
  }

  private nearestPed(pos: THREE.Vector3, radius: number, kind: BarkKind): any | null {
    if (!this.poolFull()) {
      let best: any = null;
      let bd = radius;
      for (const p of this.peds()) {
        if (!p.alive || p.state === 'dead' || p.state === 'down' || p.state === 'tumble') continue;
        const d = Math.hypot(p.position.x - pos.x, p.position.z - pos.z);
        if (d < bd && this.canBark(p)) { bd = d; best = p; }
      }
      if (best) { this.show(best, best.position, this.kindFor(best, kind)); return best; }
    }
    // Pool full (or no bubble-eligible ped nearby): prefer sound-only over
    // stealing a live bubble, keeping the oldest visible line up. A ped may
    // still be heard (sound only) once its shorter audio cooldown has passed.
    let snd: any = null;
    let sd = radius;
    for (const p of this.peds()) {
      if (!p.alive || p.state === 'dead' || p.state === 'down' || p.state === 'tumble') continue;
      const d = Math.hypot(p.position.x - pos.x, p.position.z - pos.z);
      if (d < sd && this.canSoundOnly(p)) { sd = d; snd = p; }
    }
    if (snd) this.soundOnly(snd, kind);
    return snd;
  }

  /** Fleeing peds are already panicking: scared lines beat generic ones. */
  private kindFor(ped: any, kind: BarkKind): BarkKind {
    if (kind === 'calm' || kind === 'escaped') return kind; // relief stays relief, even for a fleeing ped
    if (ped?.state === 'flee') return 'flee';
    if (kind === 'close' || kind === 'nearMiss') return this.mood() ?? kind;
    return kind;
  }

  /** Storm > fog > rain > night: the most specific weather mood wins. Null in dry daylight. */
  private mood(): 'storm' | 'fog' | 'rain' | 'night' | null {
    const rain = (this.game as any).gfx?.wx?.rain ?? (this.game as any).weather?.cur?.rain ?? 0;
    if (rain > 0.6) return 'storm';
    const fog = (this.game as any).gfx?.wx?.fog ?? (this.game as any).weather?.cur?.fog ?? 0;
    if (fog > 0.6) return 'fog';
    if (rain > 0.3) return 'rain';
    if ((this.game as any).gfx?.night > 0.6) return 'night';
    return null;
  }

  /** Ambient mood bark so night/rain crowds feel different even when idle. */
  private pollAmbient() {
    const mood = this.mood();
    if (!mood || !this.pool.some((b) => !b.active)) return;
    this.nearestPed(this.game.player.position, 14, mood);
  }

  private onWantedChanged(level: number) {
    const prev = this.lastWantedLevel;
    const rising = level > prev;
    this.lastWantedLevel = level;
    if (!this.game.started || this.game.dead) return;
    if (level === 0 && prev >= 1) { this.nearestPed(this.game.player.position, 35, prev >= 3 ? 'escaped' : 'calm'); return; }
    if (!rising || level < 1) return;
    this.nearestPed(this.game.player.position, 35, 'wanted');
  }

  private onShot(from: THREE.Vector3, to: THREE.Vector3) {
    if (!this.game.started) return;
    this._proj.lerpVectors(from, to, 0.5);
    this.nearestPed(this._proj, 32, 'shot');
  }

  private onExplosion(pos: THREE.Vector3, radius: number) {
    if (!this.game.started) return;
    this.nearestPed(pos, radius + 18, 'explosion');
  }

  private pollNearMiss() {
    const peds = this.peds();
    if (!peds.length) return;
    for (const v of this.game.vehicles) {
      if (v.destroyed || Math.abs(v.speed) < NEAR_MISS_SPEED) continue;
      for (const p of peds) {
        if (!p.alive || p.state === 'dead' || p.state === 'down' || p.state === 'tumble') continue;
        const dx = p.position.x - v.position.x, dz = p.position.z - v.position.z;
        if (dx * dx + dz * dz < NEAR_MISS_DIST * NEAR_MISS_DIST) {
          if (!this.poolFull() && this.canBark(p)) { this.show(p, p.position, this.kindFor(p, 'nearMiss')); return; }
          if (this.canSoundOnly(p)) { this.soundOnly(p, 'nearMiss'); return; }
        }
      }
    }
  }

  private pollClose() {
    const pv = this.game.player.vehicle;
    if (pv) return; // only when standing on foot, staring at people
    const player = this.game.player.position;
    for (const p of this.peds()) {
      if (!p.alive || p.state === 'dead' || p.state === 'down' || p.state === 'tumble') continue;
      const dx = p.position.x - player.x, dz = p.position.z - player.z;
      if (dx * dx + dz * dz < 2.2 * 2.2) {
        if (!this.poolFull() && this.canBark(p)) { this.show(p, p.position, this.kindFor(p, 'close')); return; }
        if (this.canSoundOnly(p)) { this.soundOnly(p, 'close'); return; }
      }
    }
  }
}

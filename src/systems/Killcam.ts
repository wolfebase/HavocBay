import * as THREE from 'three';
import type { Game, System } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';

/** Replay killcam: on a WRECKED death, orbit the death position in 0.25x
 *  slow-mo for 3 real seconds, then hand the camera back to the chase cam
 *  while Lifecycle's fade/respawn (5 s) finishes. Camera pose is applied by
 *  wrapping gfx.render (the last step of the tick), same as PhotoMode, so it
 *  always wins over Game.updateCamera. BUSTED arrests get no orbit.
 *  Any key or click skips the orbit to the fade; R on the WRECKED overlay
 *  replays the same orbit once, shortened to 1.5 s (clamped to the time
 *  left before respawn) so it finishes before the fade. Skipping cuts
 *  briefly to a stable behind-subject framing (camYaw/camPitch snapped to
 *  the subject's yaw — the death yaw on foot) so the chase cam inherits a clean pose instead of
 *  drifting in from wherever the orbit left it. When the player's
 *  own vehicle is destroyed
 *  (even if the player survives), the wreck gets a shorter 2 s orbit instead
 *  of the chase cam, tracked live as it tumbles; a death during it upgrades
 *  to the full 3 s death orbit. If the wreck is still burning when a
 *  wreck-only orbit ends, one R press replays that 2 s orbit once. */
const DURATION = 3;
const REPLAY_DURATION = 1.5;
const RESPAWN_WINDOW = 5; // Lifecycle's death timer, in real seconds
const WRECK_DURATION = 2;
const WRECK_OFFER_WINDOW = 25; // scaled wreckAge seconds the second-pass offer survives
const CUT_DURATION = 0.45; // real seconds of stable behind-vehicle framing after a wreck-only skip
const DEATH_CUT_DURATION = 0.6; // death orbits run longer, so their skip hand-off settles a touch longer
const SLOWMO = 0.25;
const OMEGA = 1.15; // rad/s — ~200° over the 3 s, cinematic without spinning sick

export class Killcam implements System {
  active = false;
  private readonly center = new THREE.Vector3();
  private readonly camPos = new THREE.Vector3();
  private startYaw = 0;
  private radius = 8;
  private startedAt = 0;
  private deathStartedAt = 0;
  private duration = DURATION;
  private omega = OMEGA;
  private isDeath = false;
  private deathYaw = 0;
  private deathOnFoot = false;
  private followWreck: Vehicle | null = null;
  private pendingWreck: Vehicle | null = null;
  private pendingWreckAt = 0;
  private origRender: (dt: number) => void;
  private hint: HTMLDivElement;
  private hintText = '';
  private shown = false;
  private replayed = false;
  private wreckOffer = false;
  private wreckReplayed = false;
  private wreckAge = 0; // scaled seconds since the wreck orbit started, proxying Damage's wreckT
  private skipPending = false;
  private replayPending = false;
  private cutUntil = 0;
  private cutReassertPending = false; // on-foot skip cut: re-assert cutYaw once after cutUntil expires
  private cutYaw = 0;
  private cutPitch = 0.2;
  private cutVehicle: Vehicle | null = null;
  private readonly cutTarget = new THREE.Vector3();
  private readonly cutOff = new THREE.Vector3();
  private glowNext = 0;
  private readonly glowPos = new THREE.Vector3();
  private readonly glowFwd = new THREE.Vector3();

  constructor(private game: Game) {
    (game as any).killcam = this;
    this.origRender = game.gfx.render.bind(game.gfx);
    const gfx = game.gfx;
    gfx.render = (dt: number) => {
      if (this.active) this.applyCamera();
      else if (performance.now() < this.cutUntil) this.applyCutCamera();
      this.origRender(dt);
    };
    this.hint = document.createElement('div');
    this.hint.style.cssText = "position:absolute;left:50%;bottom:15%;transform:translateX(-50%);display:none;pointer-events:none;font-family:'Bebas Neue';font-size:22px;letter-spacing:4px;color:#ffe9b0;text-shadow:0 0 14px rgba(0,0,0,.9);white-space:nowrap;";
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    window.addEventListener('keydown', (e) => {
      if (e.repeat) return;
      if (this.active) this.skipPending = true;
      else if (e.code === 'KeyR') this.replayPending = true;
    });
    window.addEventListener('mousedown', () => { if (this.active) this.skipPending = true; });
    // seam (docs/MULTIPLAYER.md 5.6): no slow-mo cams online (game.net is absent offline, so single-player is unchanged)
    game.bus.on('playerDied', (e) => { if (!(game as any).net?.online) this.start(e.cause); });
    game.bus.on('vehicleDestroyed', (e) => { if (!(game as any).net?.online) this.onWreck(e.vehicle); });
  }

  /** The player's vehicle was just blown up (Damage exits the player before
   *  emitting, so on-foot + close is the tell). Remember it for a death that
   *  follows, and orbit it briefly even if the player walks away alive. */
  private onWreck(v: Vehicle) {
    const g = this.game;
    if (g.player.vehicle || g.player.position.distanceTo(v.position) > 7.5) return;
    if ((g as any).photoMode?.active || (g as any).pauseMenu?.isOpen) return;
    this.cutReassertPending = false;
    this.pendingWreck = v;
    this.pendingWreckAt = performance.now();
    // Death may already have fired from the explosion's hurtPlayer (before
    // this emit): point the running death orbit at the wreck instead.
    if (this.active && this.isDeath && g.dead) { this.followWreck = v; return; }
    if (this.active || g.dead) return;
    this.followWreck = v;
    this.wreckOffer = false;
    this.wreckReplayed = false;
    this.wreckAge = 0;
    this.center.copy(v.position);
    this.radius = 9;
    this.startYaw = g.camYaw;
    this.startedAt = performance.now();
    this.duration = WRECK_DURATION;
    this.omega = OMEGA;
    this.isDeath = false;
    this.active = true;
    g.timeScale = SLOWMO;
  }

  private start(cause: string) {
    const g = this.game;
    if (cause === 'busted' || !g.dead || (g as any).photoMode?.active) return;
    this.cutReassertPending = false;
    const wreck = this.pendingWreck && performance.now() - this.pendingWreckAt < 5000 ? this.pendingWreck : null;
    const v = g.player.vehicle ?? wreck;
    if (this.active) {
      // Death landed inside a wreck orbit: upgrade it to the death orbit.
      this.followWreck = wreck ?? this.followWreck;
      this.deathOnFoot = !g.player.vehicle && !this.followWreck;
      this.deathYaw = (g.player.vehicle ?? this.followWreck)?.yaw ?? g.player.facing;
      this.duration = DURATION;
      this.isDeath = true;
      this.shown = true;
      this.replayed = false;
      this.wreckOffer = false;
      this.startedAt = performance.now();
      this.deathStartedAt = performance.now();
      this.omega = OMEGA;
      g.timeScale = SLOWMO;
      return;
    }
    this.shown = false;
    this.replayed = false;
    this.wreckOffer = false;
    this.skipPending = false;
    this.replayPending = false;
    this.center.copy(v ? v.position : g.player.position);
    this.followWreck = wreck;
    this.deathOnFoot = !v;
    this.deathYaw = v ? v.yaw : g.player.facing;
    this.radius = v ? 9 : 6.5;
    this.startYaw = g.camYaw;
    this.startedAt = performance.now();
    this.deathStartedAt = performance.now();
    this.duration = DURATION;
    this.omega = OMEGA;
    this.isDeath = true;
    this.active = true;
    this.shown = true;
    g.timeScale = SLOWMO;
  }

  private replay() {
    const g = this.game;
    if (this.active || this.replayed || !this.shown || !g.dead || !this.isDeath) return;
    if ((g as any).photoMode?.active || (g as any).pauseMenu?.isOpen) return;
    // Same centre and radius as the first orbit, but shortened so it
    // finishes inside the remaining respawn window instead of being cut
    // short by Lifecycle's fade. An on-foot replay opens behind the
    // player (deathYaw + PI, as the skip cut does) instead of from the
    // stale startYaw captured at death.
    if (this.deathOnFoot) this.startYaw = this.deathYaw + Math.PI;
    const remaining = RESPAWN_WINDOW - (performance.now() - this.deathStartedAt) / 1000;
    if (remaining <= 0.3) return;
    this.cutReassertPending = false;
    this.replayed = true;
    this.duration = Math.min(REPLAY_DURATION, remaining);
    this.omega = (OMEGA * DURATION) / this.duration;
    this.startedAt = performance.now();
    this.active = true;
    g.timeScale = SLOWMO;
  }

  /** One second pass over a still-burning wreck after its first orbit ends.
   *  Same centre tracking and radius as the first pass, but starts PI opposite
   *  so it covers the side the first sweep missed; only the offer (set on
   *  natural expiry) and the burn check gate it, so a skip, a dead player or
   *  a stolen replacement car never replays the wreck. */
  private replayWreck() {
    const g = this.game;
    if (this.active || this.wreckReplayed || !this.wreckOffer || !this.followWreck || g.dead) return;
    if (this.wreckAge >= WRECK_OFFER_WINDOW || !this.followWreck.destroyed || !g.vehicles.includes(this.followWreck)) return;
    if (g.player.vehicle && g.player.vehicle !== this.followWreck) return;
    if ((g as any).photoMode?.active || (g as any).pauseMenu?.isOpen) return;
    this.cutReassertPending = false;
    this.wreckReplayed = true;
    this.wreckOffer = false;
    this.startYaw += Math.PI;
    this.duration = WRECK_DURATION;
    this.omega = OMEGA;
    this.startedAt = performance.now();
    this.active = true;
    g.timeScale = SLOWMO;
  }

  /** Snap the chase-cam heading to behind the subject and hold a stable
   *  behind-vehicle framing (CUT_DURATION for wreck-only, DEATH_CUT_DURATION
   *  for death orbits), so the orbit hand-off is a deliberate cut rather than
   *  a drift from the last orbit pose. */
  private beginSkipCut() {
    const g = this.game;
    const v = g.player.vehicle ?? this.followWreck;
    this.cutVehicle = v;
    this.center.copy(v ? v.position : g.player.position);
    this.cutYaw = v ? v.yaw + Math.PI + (v.speed < -2 ? Math.PI : 0) : this.deathYaw + Math.PI;
    this.cutPitch = 0.2;
    g.camYaw = this.cutYaw;
    g.camPitch = this.cutPitch;
    this.cutUntil = performance.now() + (this.isDeath ? DEATH_CUT_DURATION : CUT_DURATION) * 1000;
    // On foot there is no vehicle for the chase cam to auto-centre behind,
    // so re-assert the death-yaw once the cut lapses (see update()).
    this.cutReassertPending = !v;
  }

  private applyCutCamera() {
    const g = this.game;
    if (performance.now() >= this.cutUntil) { this.cutUntil = 0; return; }
    g.camYaw = this.cutYaw;
    g.camPitch = this.cutPitch;
    const v = this.cutVehicle;
    if (v) this.center.copy(v.position);
    const sp = v ? Math.abs(v.speed) : 0;
    const dist = v ? g.camDist - 0.9 + v.spec.hz * 0.9 + sp * 0.03 : g.camDist * 0.62;
    const height = v ? 1.05 + v.spec.hy : 1.6;
    this.cutTarget.copy(this.center);
    this.cutTarget.y += height;
    this.cutOff.set(0, 0, 1).applyEuler(new THREE.Euler(-this.cutPitch, this.cutYaw, 0, 'YXZ'));
    const cam = g.gfx.camera;
    cam.position.copy(this.cutTarget).addScaledVector(this.cutOff, dist);
    if (cam.position.y < 0.35) cam.position.y = 0.35;
    cam.lookAt(this.cutTarget);
    const fov = 62 + (v ? Math.min(26, sp * 0.42) : 0);
    if (Math.abs(cam.fov - fov) > 0.05) { cam.fov = fov; cam.updateProjectionMatrix(); }
  }

  /** While orbiting a wreck, top up its fire/smoke: Damage's wreck emitter
   *  runs on scaled dt, so at 0.25x slow-mo the burning car would otherwise
   *  look quiet behind the camera. Throttled to real time, ~20 Hz. */
  private boostWreckGlow() {
    const now = performance.now();
    if (now < this.glowNext) return;
    this.glowNext = now + 50;
    const v = this.followWreck!;
    const fx = (this.game as any).fx as { emit?: (type: string, pos: THREE.Vector3, o?: object) => void } | undefined;
    if (!fx?.emit || v.health > 0) return;
    this.glowFwd.copy(v.forward(this.glowFwd));
    this.glowPos.copy(v.position).addScaledVector(this.glowFwd, v.spec.hz * 0.3);
    this.glowPos.y += 0.5;
    fx.emit('fire', this.glowPos, { intensity: 2.2 });
    fx.emit('engineSmoke', this.glowPos, { damage: 1, intensity: 1.4 });
  }

  private stop() {
    const wasDeath = this.isDeath;
    this.active = false;
    this.glowNext = 0;
    this.skipPending = false;
    this.replayPending = false;
    if (!wasDeath && !this.game.dead) this.game.timeScale = 1; // wreck-only: hand slow-mo back
    // Death orbits leave timeScale at SLOWMO: Lifecycle owns it until respawn
    // sets it to 1. (Restoring here would kill the death slow-mo for the fade.)
  }

  private syncHint() {
    const g = this.game;
    let text = this.active ? 'ANY KEY / CLICK — SKIP KILLCAM'
      : g.dead && this.shown && !this.replayed ? 'R — REPLAY KILLCAM'
      : this.wreckOffer ? 'R — REPLAY WRECK' : '';
    if (text === 'R — REPLAY KILLCAM') {
      const remaining = Math.max(0, RESPAWN_WINDOW - (performance.now() - this.deathStartedAt) / 1000);
      text = `R — REPLAY KILLCAM · ${remaining.toFixed(1)}s LEFT`;
    } else if (text === 'R — REPLAY WRECK') {
      text = `R — REPLAY WRECK · ${Math.max(0, Math.ceil(WRECK_OFFER_WINDOW - this.wreckAge))}s`;
    }
    if (text === this.hintText) return;
    this.hintText = text;
    this.hint.textContent = text;
    this.hint.style.display = text ? 'block' : 'none';
  }

  private applyCamera() {
    const cam = this.game.gfx.camera;
    if (this.followWreck) this.center.copy(this.followWreck.position);
    const elapsed = (performance.now() - this.startedAt) / 1000;
    const angle = this.startYaw + elapsed * this.omega;
    // Wreck orbits sit a touch lower so the burning car fills the frame
    // instead of the empty street above it.
    const wreckOrbit = !!this.followWreck;
    this.camPos.set(
      this.center.x + Math.sin(angle) * this.radius,
      Math.max(0.35, this.center.y + (wreckOrbit ? 1.35 : 2.2) + Math.sin(elapsed * 1.8) * (wreckOrbit ? 0.35 : 0.5)),
      this.center.z + Math.cos(angle) * this.radius,
    );
    cam.position.copy(this.camPos);
    cam.lookAt(this.center.x, this.center.y + (wreckOrbit ? 0.85 : 1.2), this.center.z);
    if (wreckOrbit && this.followWreck) this.boostWreckGlow();
    if (Math.abs(cam.fov - 55) > 0.05) { cam.fov = 55; cam.updateProjectionMatrix(); }
  }

  update(dt: number) {
    const g = this.game;
    // Systems update before Game.updateCamera, so re-asserting here gives the
    // chase cam the death-yaw cut as its base instead of letting the last
    // updateCamera during the cut leave a drifted yaw behind. Once only.
    if (this.cutReassertPending && performance.now() >= this.cutUntil) {
      g.camYaw = this.cutYaw;
      g.camPitch = this.cutPitch;
      this.cutReassertPending = false;
      this.cutUntil = 0;
    }
    if (this.followWreck && (this.active || this.wreckOffer)) this.wreckAge += dt;
    if (this.skipPending) {
      this.skipPending = false;
      if (this.active) {
        this.wreckOffer = false;
        if (!(g as any).photoMode?.active && !(g as any).pauseMenu?.isOpen) this.beginSkipCut();
        this.stop();
      }
    }
    if (this.replayPending || (!this.active && g.input.pressed('KeyR'))) {
      this.replayPending = false;
      if (!this.active) { if (this.wreckOffer) this.replayWreck(); else this.replay(); }
    }
    if (!this.active) {
      // The second-pass offer dies with the burn, the wreck, or a fresh car.
      if (this.wreckOffer && (this.wreckAge >= WRECK_OFFER_WINDOW || !this.followWreck || !this.followWreck.destroyed
        || !g.vehicles.includes(this.followWreck) || g.dead
        || (g.player.vehicle && g.player.vehicle !== this.followWreck))) this.wreckOffer = false;
      this.syncHint(); return;
    }
    if ((g as any).photoMode?.active || (g as any).pauseMenu?.isOpen) { this.wreckOffer = false; this.stop(); this.syncHint(); return; }
    if (this.isDeath && !g.dead) { this.stop(); this.syncHint(); return; }
    if (!this.isDeath && g.dead) { this.wreckOffer = false; this.isDeath = true; this.shown = true; this.deathOnFoot = !g.player.vehicle; this.deathYaw = g.player.vehicle ? g.player.vehicle.yaw : g.player.facing; this.duration = DURATION; this.omega = OMEGA; this.startedAt = performance.now(); this.deathStartedAt = performance.now(); }
    if ((performance.now() - this.startedAt) / 1000 >= this.duration) {
      // Natural end only (a skip already returned above): second pass if
      // the wreck is still burning, i.e. scaled wreck age under DMG.wreckBurn.
      if (!this.isDeath && this.followWreck && !this.wreckReplayed && this.wreckAge < WRECK_OFFER_WINDOW
        && this.followWreck.destroyed && g.vehicles.includes(this.followWreck) && !g.dead) this.wreckOffer = true;
      this.stop(); this.syncHint(); return;
    }
    // Lifecycle sets 0.25 on death; re-assert in case another system took it over.
    if (Math.abs(g.timeScale - SLOWMO) > 0.001) g.timeScale = SLOWMO;
    this.syncHint();
  }
}

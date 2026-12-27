import * as THREE from 'three';
import type { Game, System } from '../core/Game';
import { onTheHouse, takeUpTo } from '../core/Wallet';
import { City } from '../world/City';
import { IS_PLAY } from '../ui/play/mode';
import { START_YAW, fromStart } from '../core/Start';

/** Player death ("WRECKED"), arrest ("BUSTED"), slow-mo fade and respawn; passive health regen. */
export class Lifecycle implements System {
  private overlay: HTMLElement;
  private timer = 0;
  private cause = '';
  private sinceHurt = 99;
  private lastHealth = 100;
  private freeRides = 0;

  constructor(private game: Game) {
    this.overlay = document.createElement('div');
    this.overlay.style.cssText = "position:absolute;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center;background:rgba(0,0,0,0);opacity:0;transition:opacity .6s,background 2.5s;font-family:'Bebas Neue';pointer-events:none;";
    if (IS_PLAY) this.overlay.id = 'hb-lc-overlay'; // the play HUD draws its own death card (src/ui/play/PlayOverlays.ts)
    document.getElementById('ui')!.appendChild(this.overlay);
    game.bus.on('playerDied', (e) => this.die(e.cause));
  }

  private die(cause: string) {
    const g = this.game;
    if (g.dead) return;
    g.dead = true;
    this.cause = cause;
    this.timer = 5;
    g.timeScale = 0.25;
    const busted = cause === 'busted';
    this.overlay.innerHTML = `<div style="font-size:190px;letter-spacing:16px;color:${busted ? '#4aa3ff' : '#ff3b3b'};text-shadow:0 0 60px ${busted ? '#024' : '#400'}">${busted ? 'BUSTED' : 'WRECKED'}</div><div style="font-family:Rajdhani;font-size:28px;letter-spacing:6px;opacity:.85">${cause.toUpperCase()}</div>`;
    this.overlay.style.opacity = '1';
    this.overlay.style.background = 'rgba(0,0,0,0.75)';
    if (g.player.vehicle) g.player.vehicle.input = { throttle: 0, steer: 0, handbrake: true };
  }

  private respawn() {
    const g = this.game, p = g.player;
    const busted = this.cause === 'busted';
    if (p.vehicle) { const v = p.vehicle; p.exit(); g.bus.emit('playerExitVehicle', { vehicle: v }); }
    // Hospital (downtown) or police station (midtown) - sidewalk corners.
    const P = City.PITCH, c = City.ROAD / 2 + 3;
    const spot = busted ? new THREE.Vector3(2 * P + c, 0.25, -2 * P + c) : new THREE.Vector3(-P + c, 0.25, P + c);
    // arrested or wrecked before the first finished job: nothing to pay, and back beside that job's beacon, which offers it again
    const missions = (g as any).missions;
    const rookie = onTheHouse(g);
    if (rookie) { const s = fromStart(22); spot.set(s.x, 0.25, s.z); (g as any).camYaw = START_YAW; }
    p.teleport(spot);
    p.health = 100;
    p.armor = 0;
    const fee = rookie ? 0 : takeUpTo(g, busted ? 400 : 250, busted ? 'bail' : 'hospital bill');
    g.wanted.clear?.();
    g.dead = false;
    g.timeScale = 1;
    this.overlay.style.opacity = '0';
    this.overlay.style.background = 'rgba(0,0,0,0)';
    if (rookie) {
      const job = missions?.available?.()?.find((d: any) => d.kind !== 'trial');
      if (job) (g as any).waypoint = { x: job.giver.x, z: job.giver.z };
      g.hud.toast(busted ? 'RELEASED' : 'PATCHED UP', this.freeRides++ ? `Vex paid again. Finish your first job and ${busted ? 'bail' : 'the hospital'} is on you.`
        : `First time? ${busted ? 'Bail' : 'The hospital'} is on Vex. After your first job it costs you.`, 5);
      return;
    }
    g.hud.toast(busted ? 'RELEASED' : 'PATCHED UP', `-$${fee} ${busted ? 'bail' : 'hospital bill'}`);
  }

  update(dt: number) {
    const g = this.game, p = g.player;
    if (g.dead) {
      this.timer -= dt / Math.max(0.05, g.timeScale); // real-time countdown
      if (this.timer <= 0) this.respawn();
      return;
    }
    if (p.health <= 0) { g.bus.emit('playerDied', { cause: 'wasted away' }); return; }
    // Falling out of the world safety net.
    if (p.position.y < -30) { p.teleport(new THREE.Vector3(City.ROAD / 2 + 3, 0.5, 20)); }
    // Regen to 60 after 6 s without damage.
    if (p.health < this.lastHealth) this.sinceHurt = 0;
    this.sinceHurt += dt;
    if (this.sinceHurt > 6 && p.health < 60) p.health = Math.min(60, p.health + dt * 4);
    this.lastHealth = p.health;
    // Driving a burning wreck hurts.
    if (p.vehicle && p.vehicle.destroyed) g.hurtPlayer(40 * dt, 'burned');
  }
}

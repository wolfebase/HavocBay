/**
 * S575 [B1] - Business Guard: hold the door when the rival crew shows.
 *
 * When the player owns at least one front, a rival crew of 4 peds raids the
 * nearest owned front every 15-25 in-game minutes (1 real second = 1 in-game
 * minute at the default clock speed, so the wait is 15-25 real seconds).
 * A warning toast, blip and door ring arrive first; an interact offer at the
 * front door starts a 180 s guard shift. Stand within 8 m of the door, face
 * the nearest attacker and hold to work 1 s per attacker to clear them.
 * Clear all 4 and the day's income is protected for PAY.job; let all 4 slip
 * in and it costs PAY.job plus one wanted star. Owned fronts are read
 * defensively from game.businesses.owned (private on Businesses, same as
 * BusinessStaff does) with a game.profile fallback, so this works even when
 * Businesses is streamed out. At most 4 CharacterModels are ever pooled.
 */
import * as THREE from 'three';
import type { Game, System } from '../core/Game';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

interface FrontDef { id: string; name: string; dx: number; dz: number; income: number; }

const DEFS: FrontDef[] = [
  { id: 'laundromat', name: 'Tide & Spin Laundromat', dx: -142, dz: 93, income: 700 },
  { id: 'carwash', name: 'Spray & Repair Car Wash', dx: 88.4, dz: 41, income: 900 },
  { id: 'arcade', name: 'Pixel & Pixels Arcade', dx: 115, dz: -123, income: 1300 },
  { id: 'bowling', name: 'Strike & Gutter Bowling', dx: -123, dz: 131, income: 1250 },
  { id: 'cinema', name: 'Rialto Cinema', dx: 205, dz: -33, income: 1650 },
  { id: 'club', name: 'Club Marea', dx: -141, dz: 1918, income: 1700 },
];

const CREW = 4;
const SHIFT_S = 180;
const WARN_S = 45;
const DOOR_RANGE = 8;
const BREACH_WARN = 14;
const BREACH_SHIFT = 9;
const NEAR_M = 600;

interface Attacker {
  model: CharacterModel;
  x: number; z: number;
  speed: number;
  breach: number; // seconds left at the door before slipping in; -1 while walking
  alive: boolean;
}

export class BusinessGuard implements System {
  private group = new THREE.Group();
  private defs: FrontDef[] = DEFS.map((d) => ({ ...d }));
  private owned = new Set<string>();
  private pool: Attacker[] = [];
  private ring: InstHandle;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private refreshT = 0;
  private nextRaidIn = 18;
  private phase: 'idle' | 'warn' | 'shift' = 'idle';
  private target: FrontDef | null = null;
  private left = 0;
  private cleared = 0;
  private inside = 0;
  private protectedFronts = new Set<string>();
  private blip = { x: 0, z: 0, color: '#ff3344', size: 12 };
  private tmp = new THREE.Vector3();

  constructor(private game: Game) {
    (game as any).businessGuard = this;
    this.group.name = 'business-guard';
    this.game.gfx.scene.add(this.group);
    this.ring = inst.add('ring', { x: 0, y: 0.06, z: 0, scale: 8, color: 0xffd23f, owner: this.group, visible: false });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 16px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.refreshOwned();
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.phase !== 'idle') this.endRaid(false, 'You went down'); });
  }

  // ------------------------------------------------------------ owned fronts
  private refreshOwned(): void {
    const next = new Set<string>();
    let synced = false;
    try {
      const b = (this.game as any).businesses;
      if (Array.isArray(b?.defs)) {
        for (const d of b.defs) {
          const mine = this.defs.find((x) => x.id === d.id);
          if (mine && typeof d.dx === 'number' && typeof d.dz === 'number') { mine.dx = d.dx; mine.dz = d.dz; synced = true; }
        }
      }
      const owned = b?.owned as Map<string, unknown> | undefined;
      if (owned && typeof owned.has === 'function') { for (const id of owned.keys()) next.add(id); synced = true; }
    } catch { /* fall through to profile */ }
    if (!synced) {
      try {
        const raw = (this.game as any).profile?.get('business', 'owned', {}) as Record<string, unknown> | undefined;
        if (raw && typeof raw === 'object') for (const id of Object.keys(raw)) next.add(id);
      } catch { /* no owned fronts known */ }
    }
    this.owned = next;
  }

  private nearestOwned(): FrontDef | null {
    const p = this.game.player.position;
    let best: FrontDef | null = null;
    let bestD = Infinity;
    for (const d of this.defs) {
      if (!this.owned.has(d.id)) continue;
      const dist = Math.hypot(p.x - d.dx, p.z - d.dz);
      if (dist < bestD) { bestD = dist; best = d; }
    }
    return best;
  }

  // ------------------------------------------------------------------ peds
  private acquire(x: number, z: number): Attacker {
    const free = this.pool.find((a) => !a.alive);
    if (free) { free.x = x; free.z = z; free.breach = -1; free.alive = true; free.speed = 1.7 + Math.random() * 0.5; free.model.object.position.set(x, 0, z); free.model.play('walk', 0); return free; }
    if (this.pool.length >= CREW) return null as unknown as Attacker; // hard cap: at most 4 models
    const female = Math.random() < 0.4;
    const model = new CharacterModel(female ? MODELS.woman : MODELS.man);
    model.applyLook(randomLook('gang', female, () => 0.1 + Math.random() * 0.8));
    model.object.position.set(x, 0, z);
    model.whenReady.then(() => model.play('walk', 0)).catch(() => {});
    this.group.add(model.object);
    const a: Attacker = { model, x, z, speed: 1.7 + Math.random() * 0.5, breach: -1, alive: true };
    this.pool.push(a);
    return a;
  }

  private startRaid(def: FrontDef): void {
    this.target = def;
    this.phase = 'warn';
    this.left = WARN_S;
    this.cleared = 0;
    this.inside = 0;
    for (let i = 0; i < CREW; i++) {
      const ang = (i / CREW) * Math.PI * 2 + Math.random() * 0.5;
      const r = 22 + Math.random() * 4;
      this.acquire(def.dx + Math.cos(ang) * r, def.dz + Math.sin(ang) * r);
    }
    this.game.hud.toast('RIVAL CREW INCOMING!', `${def.name} - get to the door and start your guard shift`);
    this.game.bus.emit('mission', { kind: 'objective', id: 'business-guard', text: `Guard ${def.name} - hold the door` });
  }

  private clearNearest(): void {
    if (this.phase !== 'shift' || !this.target) return;
    const p = this.game.player;
    if (p.vehicle || this.game.dead) return;
    if (Math.hypot(p.position.x - this.target.dx, p.position.z - this.target.dz) > DOOR_RANGE) return;
    let best: Attacker | null = null;
    let bestD = Infinity;
    for (const a of this.pool) {
      if (!a.alive) continue;
      const d = Math.hypot(a.x - p.position.x, a.z - p.position.z);
      if (d < bestD) { bestD = d; best = a; }
    }
    if (!best || bestD > 12) { this.game.hud.toast('NO ATTACKER IN RANGE', 'Get facing an attacker'); return; }
    // Face check: the attacker must be roughly in front of the player.
    const want = Math.atan2(best.x - p.position.x, best.z - p.position.z);
    let d = want - p.facing;
    d = Math.atan2(Math.sin(d), Math.cos(d));
    if (Math.abs(d) > 0.9) { this.game.hud.toast('FACE THE ATTACKER', 'Turn toward the nearest raider, then hold'); return; }
    best.alive = false;
    best.model.play('punch', 0, true);
    this.group.remove(best.model.object);
    this.cleared++;
    (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/thud_001.ogg', { volume: 0.5, position: this.tmp.set(best.x, 1, best.z) });
    this.game.hud.toast('ATTACKER CLEARED', `${this.cleared} of ${CREW} - ${CREW - this.cleared} to go`);
    if (this.cleared >= CREW) this.endRaid(true, 'All attackers cleared');
  }

  private endRaid(win: boolean, why: string): void {
    if (this.phase === 'idle') return;
    const def = this.target;
    this.phase = 'idle';
    this.target = null;
    for (const a of this.pool) {
      if (a.alive) { a.alive = false; this.group.remove(a.model.object); }
    }
    this.setHud('');
    if (!def) return;
    if (win) {
      this.protectedFronts.add(def.id);
      this.game.bus.emit('cash', { amount: PAY.job, reason: `business-guard:${def.id}` });
      this.game.bus.emit('mission', { kind: 'pass', id: 'business-guard' });
      this.game.hud.toast('DOOR HELD!', `${def.name} - +${PAY.job} dollars, today's income protected`);
    } else {
      this.game.bus.emit('cash', { amount: -PAY.job, reason: `business-guard-breach:${def.id}` });
      this.game.bus.emit('mission', { kind: 'fail', id: 'business-guard' });
      this.game.hud.toast('CREW BROKE IN', `${why} - lost ${PAY.job} dollars at ${def.name}`);
    }
    this.nextRaidIn = 15 + Math.random() * 10;
  }

  // ------------------------------------------------------------------ HUD
  private setHud(s: string): void {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  // ---------------------------------------------------------------- update
  update(dt: number): void {
    const cam = this.game.gfx.camera.position;
    this.refreshT -= dt;
    if (this.refreshT <= 0) { this.refreshT = 0.5; this.refreshOwned(); }

    const front = this.phase === 'idle' ? this.nearestOwned() : this.target;
    const active = this.owned.size > 0 && !!front;
    const nearDoor = active && Math.hypot(cam.x - front!.dx, cam.z - front!.dz) < NEAR_M;

    if (this.phase === 'idle') {
      this.ring.setVisible(nearDoor);
      if (nearDoor) {
        const pulse = 8 + Math.sin(this.game.time * 3) * 0.6;
        this.ring.set(front!.dx, 0.06, front!.dz, pulse);
        this.ring.setColor(0xffd23f);
      }
      this.setHud(active && nearDoor ? `Guard shift pays ${PAY.job} dollars - a rival crew is due in ${Math.ceil(this.nextRaidIn)} game-min` : '');
      if (!active || !this.game.player || this.game.dead || this.game.player.vehicle) return;
      // Schedule: only while some owned front is within 600 m of the player.
      const p = this.game.player.position;
      if (front && Math.hypot(p.x - front.dx, p.z - front.dz) > NEAR_M) return;
      this.nextRaidIn -= dt;
      if (this.nextRaidIn <= 0) this.startRaid(front!);
      return;
    }

    const def = this.target!;
    this.ring.setVisible(true);
    this.ring.set(def.dx, 0.06, def.dz, 8 + Math.sin(this.game.time * 5) * 0.8);
    this.ring.setColor(this.phase === 'shift' ? 0xff5533 : 0xffd23f);
    this.blip.x = def.dx; this.blip.z = def.dz;
    this.game.frameBlips.push(this.blip);

    const p = this.game.player;
    const playerNear = p && !p.vehicle && Math.hypot(p.position.x - def.dx, p.position.z - def.dz) <= DOOR_RANGE;
    const interact = (this.game as any).interact;
    if (this.phase === 'warn' && interact?.offer && playerNear) {
      interact.offer({ id: `business-guard-${def.id}`, x: def.dx, y: 1, z: def.dz, r: DOOR_RANGE, priority: 8,
        label: `START GUARD SHIFT - ${def.name} - ${CREW} raiders coming`, hold: 1,
        act: () => { if (this.phase === 'warn') { this.phase = 'shift'; this.left = SHIFT_S; this.game.hud.toast('GUARD SHIFT STARTED', `Hold the door - ${SHIFT_S} s, clear all ${CREW} raiders`); } } });
    }
    if (this.phase === 'shift' && interact?.offer && playerNear && this.cleared < CREW) {
      interact.offer({ id: 'business-guard-clear', x: def.dx, y: 1, z: def.dz, r: DOOR_RANGE, priority: 9,
        label: `HOLD TO CLEAR ATTACKER - ${this.cleared}/${CREW} cleared`, hold: 1, act: () => this.clearNearest() });
    }

    this.left -= dt;
    const breachLimit = this.phase === 'shift' ? BREACH_SHIFT : BREACH_WARN;
    const camNear = Math.hypot(cam.x - def.dx, cam.z - def.dz) < 120;
    for (const a of this.pool) {
      if (!a.alive) continue;
      const dx = def.dx - a.x, dz = def.dz - a.z;
      const dist = Math.hypot(dx, dz);
      if (dist > 3.4) {
        a.breach = -1;
        const step = Math.min(dist - 3.4, a.speed * dt);
        a.x += (dx / dist) * step;
        a.z += (dz / dist) * step;
        a.model.object.position.set(a.x, 0, a.z);
        a.model.object.rotation.y = Math.atan2(dx, dz);
        if (camNear) a.model.update(dt);
      } else {
        if (a.breach < 0) { a.breach = breachLimit; a.model.play('idle', 0); }
        a.breach -= dt;
        if (camNear) a.model.update(dt);
        if (a.breach <= 0) {
          a.alive = false;
          this.group.remove(a.model.object);
          this.inside++;
          this.game.hud.toast('RAIDER SLIPPED IN', `${this.inside} of ${CREW} inside ${def.name}`);
        }
      }
    }

    if (this.phase === 'shift') {
      const left8 = playerNear ? '' : ' - GET BACK WITHIN 8 m OF THE DOOR';
      this.setHud(`GUARD SHIFT ${Math.ceil(this.left)} s - cleared ${this.cleared}/${CREW} - inside ${this.inside}/${CREW} - face the nearest raider, hold to clear${left8}`);
    } else {
      this.setHud(`RIVAL CREW APPROACHING ${def.name} - ${Math.ceil(this.left)} s - get to the door and start your guard shift`);
    }

    if (this.inside >= CREW) this.endRaid(false, 'All 4 raiders got in');
    else if (this.phase === 'warn' && this.left <= 0) this.endRaid(false, 'No guard shift started');
    else if (this.phase === 'shift' && this.left <= 0) this.endRaid(this.cleared >= CREW, 'The shift ran out');
  }

  debug() {
    return { active: this.phase !== 'idle', visible: this.ring.visible, raiding: this.phase === 'warn' || this.phase === 'shift', fronts: this.owned.size, phase: this.phase, cleared: this.cleared, inside: this.inside, protected: [...this.protectedFronts] };
  }

  dispose(): void {
    this.disposed = true;
    for (const a of this.pool) { a.alive = false; this.group.remove(a.model.object); }
    this.pool.length = 0;
    this.ring.remove();
    this.setHud('');
    this.hud?.remove();
    this.hud = null;
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    delete (this.game as any).businessGuard;
  }
}

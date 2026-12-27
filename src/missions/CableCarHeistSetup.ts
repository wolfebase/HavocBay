/**
 * S818 - Cable Car Heist Setup. Pick the cable, cut the wire.
 * A 4-minute setup round at the cable station (pavement at -70, 225, 12 m east of the x=-82 road): rig 4 stops
 * in order - cable, power, guard, getaway - hold 2 s at each for PAY.petty.
 * A guard (35% per stop) patrols the line; hold 1 s to duck or lose that stop.
 * A quiet rig (20% per stop) pays double. Finishing pays PAY.job and arms the
 * cable finale: CableHeist itself is never re-run blind - if it is already
 * active we leave it alone, and a HeistPlanner board entry is only registered
 * when a matching mission definition actually exists.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from '../systems/Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const SX = -70, SZ = 225;
const NEAR = 260;
const ROUND = 240;
const GUARD_CHANCE = 0.35;
const QUIET_CHANCE = 0.2;

interface Stop { name: string; x: number; z: number; rigged: boolean; lost: boolean; quiet: boolean; guard: boolean; ducked: boolean; }

const STOPS: { name: string; dz: number }[] = [
  { name: 'CABLE', dz: -8 },
  { name: 'POWER', dz: -18 },
  { name: 'GUARD POST', dz: -28 },
  { name: 'GETAWAY', dz: -38 },
];

function coloured(geo: THREE.BufferGeometry, color: number): THREE.BufferGeometry {
  const c = new THREE.Color(color);
  const n = geo.attributes.position.count;
  const arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  geo.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return geo;
}

export class CableCarHeistSetup implements System {
  static anchor = { x: SX, z: SZ, r: 50 };
  private group = new THREE.Group();
  private ring: InstHandle;
  private stationRing: InstHandle;
  private signMat = mats.unique({ color: 0x14181e, emissive: 0xffc23a, emissiveIntensity: 0.7 });
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: SX, z: SZ - 8, color: '#ffc23a', size: 9 };
  private disposed = false;
  private active = false;
  private armed = false;
  private armedAt = -1;
  private timeLeft = 0;
  private idx = 0;
  private stops: Stop[] = [];
  private rigged = 0;
  private cooldownUntil = -1;
  private guard: CharacterModel | null = null;
  private guardZ = SZ;
  private guardDir = -1;
  private guardLo = SZ - 38;
  private guardHi = SZ;
  private lookout: CharacterModel | null = null;
  private spotAcc = 0;
  private plannerRegistered = false;

  constructor(private game: Game) {
    (game as any).cableCarHeistSetup = this;
    this.group.name = 'cable-car-heist-setup';
    game.gfx.scene.add(this.group);
    this.build();
    this.ring = inst.add('ring', { x: SX, y: 0.06, z: SZ - 8, scale: 2.4, color: 0xffc23a, owner: this.group, visible: false });
    this.stationRing = inst.add('ring', { x: SX, y: 0.06, z: SZ, scale: 2.6, color: 0x22d8ff, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.end(false, 'Busted'); });
  }

  private build() {
    const parts: THREE.BufferGeometry[] = [];
    const box = (x: number, y: number, z: number, w: number, h: number, d: number, c: number) =>
      parts.push(coloured(new THREE.BoxGeometry(w, h, d).translate(x, y, z), c));
    const cyl = (x: number, y: number, z: number, r: number, h: number, c: number, seg = 8) =>
      parts.push(coloured(new THREE.CylinderGeometry(r, r, h, seg).translate(x, y, z), c));
    // Station kiosk + hut at the fallback station.
    box(SX - 2.4, 1.3, SZ + 2, 3.2, 2.6, 2.4, 0x39424a);
    box(SX - 2.4, 2.85, SZ + 2, 3.8, 0.25, 3.0, 0xc9a227);
    box(SX + 2.4, 0.9, SZ + 2, 2.6, 1.8, 2.2, 0x5a6a55);
    box(SX + 2.4, 2.0, SZ + 2, 3.0, 0.2, 2.8, 0x39424a);
    // Cable pylons marching north, with cross-arms.
    for (let i = 0; i <= 5; i++) {
      const z = SZ - i * 8;
      cyl(SX - 2.2, 3.2, z, 0.16, 6.4, 0x8a939c);
      cyl(SX + 2.2, 3.2, z, 0.16, 6.4, 0x8a939c);
      box(SX, 6.3, z, 5.2, 0.22, 0.22, 0x5a6a55);
    }
    // Stop props: cable reel, power box, guard booth, getaway crate stack.
    cyl(SX + 1.4, 0.45, SZ - 8, 0.45, 0.5, 0xc9a227);
    box(SX - 1.4, 0.75, SZ - 18, 1.4, 1.5, 0.6, 0xffd23f);
    box(SX - 1.4, 1.7, SZ - 18, 1.7, 0.2, 0.9, 0x22262e);
    box(SX + 1.4, 0.9, SZ - 28, 1.8, 1.8, 1.8, 0x3a4149);
    box(SX + 1.4, 1.95, SZ - 28, 2.1, 0.2, 2.1, 0x22d8ff);
    box(SX - 1.4, 0.55, SZ - 38, 1.2, 1.1, 1.2, 0x6b4a2e);
    box(SX - 1.4, 1.65, SZ - 38, 1.0, 1.1, 1.0, 0x8a5a3a);
    // Cable line: a sagging series of short segments between pylon tops.
    for (let i = 0; i < 5; i++) {
      const z0 = SZ - i * 8, z1 = z0 - 8;
      const seg = new THREE.BoxGeometry(0.06, 0.06, 8).translate(0, 6.1, (z0 + z1) / 2);
      parts.push(coloured(seg, 0x22262e));
    }
    const merged = mergeGeometries(parts.map((p) => p.toNonIndexed()), false);
    if (merged) {
      const mesh = new THREE.Mesh(merged, mats.std({ vertexColors: true, roughness: 0.6, metalness: 0.35 }));
      mesh.castShadow = false; mesh.receiveShadow = true; mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    // Glowing sign plate over the kiosk (own material so it can pulse).
    const sign = new THREE.Mesh(new THREE.BoxGeometry(3.4, 0.7, 0.12), this.signMat);
    sign.position.set(SX - 2.4, 3.4, SZ + 2.9); sign.castShadow = false;
    this.group.add(sign);
  }

  private cableDebug(): { active?: boolean; visible?: boolean; phase?: string } | undefined {
    try { return this.game.feature('CableHeist')?.debug?.(); } catch { return undefined; }
  }

  private planner(): { register?: (d: unknown) => boolean; list?: () => { id: string }[]; modifiers?: (id: string) => { guardWaves?: number }; planFor?: (id: string) => unknown } | undefined {
    try { return this.game.feature('HeistPlanner') as never; } catch { return undefined; }
  }

  private stationBlocked(): boolean {
    const d = this.cableDebug();
    return !!d && (d.active === true || (typeof d.phase === 'string' && d.phase !== 'idle'));
  }

  private startRound() {
    if (this.active || this.disposed) return;
    if (this.stationBlocked()) { this.game.hud.toast('FINALE RUNNING', 'The cable heist is already on - leave it alone'); return; }
    if (this.game.time < this.cooldownUntil) { this.game.hud.toast('TOO SOON', 'The crew needs a breather'); return; }
    this.stops = STOPS.map((s) => ({ name: s.name, x: SX, z: SZ + s.dz, rigged: false, lost: false, quiet: false, guard: false, ducked: false }));
    this.idx = 0; this.rigged = 0; this.timeLeft = ROUND; this.active = true;
    this.rollStop();
    this.spawnPeds();
    this.game.bus.emit('mission', { kind: 'start', id: 'cable-car-heist-setup', text: 'Cable heist setup - rig 4 stops' });
    this.game.hud.toast('SETUP ROUND', `4 stops, ${ROUND / 60} minutes - rig in order`);
    (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.4 });
  }

  private rollStop() {
    const s = this.stops[this.idx];
    if (!s) return;
    s.quiet = Math.random() < QUIET_CHANCE;
    let chance = GUARD_CHANCE;
    try { if ((this.planner()?.modifiers?.('cable-car')?.guardWaves ?? 0) < 0) chance = 0.2; } catch { /* no plan */ }
    s.guard = Math.random() < chance;
    s.ducked = false;
    if (s.guard) {
      this.game.hud.toast('GUARD PATROL', `A guard is walking the line near ${s.name} - duck if he gets close`);
    } else if (s.quiet) {
      this.game.hud.toast('QUIET STOP', `${s.name} looks unguarded - a quiet rig pays double`);
    }
  }

  private spawnPeds() {
    if (this.disposed) return;
    this.clearPeds();
    // Lookout at the station (second ped, idle).
    this.lookout = new CharacterModel(MODELS.woman);
    this.lookout.applyLook(randomLook('worker', true, () => 0.3));
    this.lookout.object.position.set(SX + 2.4, 0, SZ + 3.4);
    this.lookout.whenReady.then(() => { try { this.lookout?.play('idle', 0); } catch { /* not ready */ } }).catch(() => {});
    this.group.add(this.lookout.object);
    // Guard only exists while a stop actually rolls a patrol.
    if (this.stops[this.idx]?.guard) this.spawnGuard();
  }

  private spawnGuard() {
    if (this.guard || this.disposed) return;
    this.guard = new CharacterModel(MODELS.man);
    this.guard.applyLook(randomLook('police', false, () => 0.45));
    const stop = this.stops[this.idx];
    this.guardHi = Math.min(SZ, (stop?.z ?? SZ) + 12);
    this.guardLo = Math.max(SZ - 44, this.guardHi - 18);
    this.guardZ = this.guardHi; this.guardDir = -1;
    this.guard.object.position.set(SX, 0, this.guardZ);
    this.guard.whenReady.then(() => { try { this.guard?.play('walk', 0); } catch { /* not ready */ } }).catch(() => {});
    this.group.add(this.guard.object);
  }

  private clearPeds() {
    for (const m of [this.guard, this.lookout]) if (m?.object.parent) m.object.parent.remove(m.object);
    this.guard = null; this.lookout = null;
  }

  private rigStop() {
    const s = this.stops[this.idx];
    if (!s || s.rigged || s.lost) return;
    s.rigged = true; this.rigged++;
    const pay = s.quiet ? PAY.petty * 2 : PAY.petty;
    this.game.bus.emit('cash', { amount: pay, reason: `cable setup: ${s.name.toLowerCase()}${s.quiet ? ' (quiet)' : ''}` });
    this.game.hud.toast(s.quiet ? 'QUIET RIG' : 'STOP RIGGED', `${s.name} +${pay} dollars - ${this.rigged}/4`);
    (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.45 });
    this.advance();
  }

  private advance() {
    this.idx++;
    if (this.idx >= this.stops.length) { this.finish(true); return; }
    this.rollStop();
    this.clearGuard();
    if (this.stops[this.idx]?.guard) this.spawnGuard();
  }

  private clearGuard() {
    if (this.guard?.object.parent) this.guard.object.parent.remove(this.guard.object);
    this.guard = null;
  }

  private duck() {
    const s = this.stops[this.idx];
    if (!s || !s.guard) return;
    s.ducked = true; s.guard = false;
    this.clearGuard();
    this.game.hud.toast('DUCKED', 'Out of the guard patrol - keep rigging');
    this.game.bus.emit('crime', { kind: 'cable-setup-duck', heat: 15, position: this.game.player.position.clone() });
  }

  private loseStop() {
    const s = this.stops[this.idx];
    if (!s || s.rigged || s.lost) return;
    s.lost = true; s.guard = false;
    this.clearGuard();
    this.game.hud.toast('STOP LOST', `The guard spotted you - ${s.name} is blown`);
    this.game.bus.emit('crime', { kind: 'cable-setup-spotted', heat: 60, position: this.game.player.position.clone() });
    this.game.shake += 0.08;
    this.advance();
  }

  private finish(ok: boolean) {
    const wasActive = this.active;
    this.active = false;
    this.clearPeds();
    this.ring.setVisible(false);
    this.setHud('');
    if (!wasActive) return;
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'cable heist setup complete' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'cable-car-heist-setup', text: `Setup complete +${PAY.job}` });
      this.armFinale();
      this.cooldownUntil = this.game.time + 20;
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'cable-car-heist-setup', text: 'Setup round failed' });
      this.cooldownUntil = this.game.time + 10;
    }
  }

  private end(ok: boolean, why: string) {
    if (!this.active) return;
    this.game.hud.toast(ok ? 'SETUP DONE' : 'SETUP FAILED', why);
    this.finish(ok);
  }

  private armFinale() {
    this.armed = true; this.armedAt = this.game.time;
    // Never disturb a live finale.
    if (this.stationBlocked()) {
      this.game.hud.toast('FINALE ARMED', 'The gondola heist is already running - board at the cable station');
      return;
    }
    // Register a board entry only when a real mission definition backs it.
    const planner = this.planner();
    const missionDefs: { id: string }[] | undefined = (() => {
      try { const m = (this.game as any).missions; return Array.isArray(m?.defs) ? m.defs : undefined; } catch { return undefined; }
    })();
    if (planner?.register && !this.plannerRegistered && missionDefs?.some((d) => d.id === 'cable-heist')) {
      const ok = (() => {
        try {
          return planner.register({
            id: 'cable-car', title: 'The Cable Car', blurb: 'Setup rigged: the gondola line is yours to take.',
            setups: [], finale: 'cable-heist', take: [PAY.big, PAY.heist],
            approaches: ['quiet', 'loud'],
            crew: [
              { role: 'driver', options: [{ name: 'Dusty Malone', cut: 8, skill: 2 }] },
              { role: 'hacker', options: [{ name: 'Bit by Bit', cut: 8, skill: 2 }] },
              { role: 'gunman', options: [{ name: 'Tidewater Tom', cut: 8, skill: 2 }] },
            ],
          });
        } catch { return false; }
      })();
      if (ok) this.plannerRegistered = true;
    }
    this.game.bus.emit('mission', { kind: 'checkpoint', id: 'cable-car-heist-setup', text: 'Cable finale armed' });
    this.game.hud.toast('FINALE ARMED', 'Cable car heist ready - use the station offer to plan the gondola run');
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const nearCam = Math.hypot(cam.x - SX, cam.z - SZ) < NEAR;
    this.group.visible = nearCam || this.active;
    if (!nearCam && !this.active) { this.setHud(''); return; }
    this.signMat.emissiveIntensity = this.armed ? 1.4 + Math.sin(this.game.time * 4) * 0.5 : this.active ? 1.0 : 0.7;
    this.stationRing.set(SX, 0.06, SZ, this.armed ? 3.0 + Math.sin(this.game.time * 3) * 0.3 : 2.6);
    this.stationRing.setColor(this.armed ? 0xffc23a : 0x22d8ff);
    const p = this.game.player.position;
    const onFoot = !this.game.player.vehicle && !this.game.dead;

    if (!this.active) {
      this.spotAcc += dt;
      if (this.spotAcc >= 1) {
        this.spotAcc = 0;
        if (this.armed && this.game.time - this.armedAt > 120) this.armed = false;
      }
      if (onFoot && Math.hypot(p.x - SX, p.z - SZ) < 4) {
        if (this.armed) {
          (this.game as any).interact?.offer({
            id: 'cable-setup-armed', x: SX, y: 1, z: SZ, r: 4, priority: 4,
            label: 'Cable finale armed - start the gondola heist at the station offer',
            act: () => this.game.hud.toast('FINALE ARMED', 'Plan the gondola run with the cable station offer'),
          });
        } else {
          (this.game as any).interact?.offer({
            id: 'cable-setup-start', x: SX, y: 1, z: SZ, r: 4, priority: 4,
            label: `Cable car heist setup - 4 stops in ${ROUND / 60} min, finish pays ${PAY.job} dollars`,
            act: () => this.startRound(),
          });
        }
      }
      return;
    }

    // Active round only - skip all of this when idle.
    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.end(false, 'Out of time - the line went hot'); return; }
    const s = this.stops[this.idx];
    if (!s) { this.finish(false); return; }
    this.blip.x = s.x; this.blip.z = s.z;
    this.blip.color = s.guard ? '#ff5555' : s.quiet ? '#3cdc5a' : '#ffc23a';
    this.game.frameBlips.push(this.blip);
    this.ring.setVisible(true);
    this.ring.set(s.x, 0.06, s.z, 2.4 + Math.sin(this.game.time * 5) * 0.25);
    this.ring.setColor(s.guard ? 0xff5555 : 0xffc23a);

    // Guard patrols between the station and the getaway stop.
    if (s.guard && this.guard) {
      this.guardZ += this.guardDir * dt * 2.6;
      if (this.guardZ <= this.guardLo) { this.guardZ = this.guardLo; this.guardDir = 1; }
      if (this.guardZ >= this.guardHi) { this.guardZ = this.guardHi; this.guardDir = -1; }
      this.guard.object.position.set(SX, 0, this.guardZ);
      this.guard.object.rotation.y = this.guardDir < 0 ? Math.PI : 0;
      try { this.guard.update(dt); } catch { /* not ready */ }
      // Too close to the stop and no duck yet: lose it unless the player ducks first.
      if (Math.abs(this.guardZ - s.z) < 3.5) { this.loseStop(); return; }
    }
    if (this.lookout) { try { this.lookout.update(dt); } catch { /* not ready */ } }

    const dist = Math.hypot(p.x - s.x, p.z - s.z);
    if (onFoot && dist < 3.5) {
      if (s.guard) {
        (this.game as any).interact?.offer({
          id: 'cable-setup-duck', x: s.x, y: 1.2, z: s.z, r: 3.5, priority: 8, hold: 1,
          label: `Guard patrolling - hold to duck - ${Math.ceil(this.timeLeft)}s left`,
          act: () => this.duck(),
        });
      } else {
        (this.game as any).interact?.offer({
          id: `cable-setup-stop-${this.idx}`, x: s.x, y: 1.2, z: s.z, r: 3.5, priority: 6, hold: 2,
          label: `Rig ${s.name} ${this.idx + 1}/4 - hold to work - +${s.quiet ? PAY.petty * 2 : PAY.petty} dollars${s.quiet ? ' (quiet: double)' : ''}`,
          act: () => this.rigStop(),
        });
      }
    }
    const mins = Math.floor(Math.max(0, this.timeLeft) / 60), secs = Math.floor(Math.max(0, this.timeLeft) % 60);
    this.setHud(`${s.name} ${this.idx + 1}/4 - ${this.rigged} rigged${s.quiet ? ' - QUIET: DOUBLE PAY' : ''}${s.guard ? ' - GUARD PATROL' : ''} - ${mins}:${String(secs).padStart(2, '0')} - ${Math.round(dist)}m`);
  }

  busy(): boolean { return this.active; }

  debug() {
    return {
      active: this.active, visible: this.group.visible, armed: this.armed,
      stop: this.idx, rigged: this.rigged, timeLeft: Math.max(0, Math.round(this.timeLeft * 10) / 10),
      guard: !!this.guard, finale: this.stationBlocked() ? 'running' : this.armed ? 'armed' : 'idle',
      station: { x: SX, z: SZ },
    };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.clearPeds();
    this.ring.remove(); this.stationRing.remove();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.signMat.dispose();
    this.hud?.remove();
    delete (this.game as any).cableCarHeistSetup;
  }
}

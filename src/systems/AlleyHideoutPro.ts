/**
 * S851 Alley Hideout Pro - hide, wait, walk out clean.
 * Built on LieLowAlleyPro (its debug().active gates stacking; its search-timer
 * halving stays untouched here) and LieLow (public `factor` reports whether the
 * player is currently lying low unseen). At wanted level 2+ on foot, start a
 * 180 s hideout: slip (hold 1 s) into 5 blipped alley mouths in order, each
 * dropping heat 0.5 star via game.wanted.addHeat(-50). After a mouth a patrol
 * sweep (35%) walks the alley: freeze (hold 1 s) or heat rises 0.5 star.
 * Finishing clears the last star and pays PAY.job; a clean hide (20%) pays double.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { PAY } from './Bank';

const AX = -140, AZ = 280;
const HIDE_S = 180;
const SWEEP_CHANCE = 0.35;
const CLEAN_CHANCE = 0.2;
const SWEEP_WINDOW_S = 10;
const START_RANGE = 240;
const SPOT_NAMES = ['Alley mouth', 'Garage shade', 'Service lane', 'Dead end', 'Bridge shadow'];
const OFFER_S = 12;
const COOLDOWN_S = 180;

interface Spot { x: number; z: number; label: string }
interface WantedLike { level: number; heat: number; units?: { car?: { position: { x: number; z: number }; destroyed?: boolean } }[]; addHeat(h: number): void }
interface DebugLike { debug(): { active: boolean } }

function coloured(geo: THREE.BufferGeometry, color: number): THREE.BufferGeometry {
  const c = new THREE.Color(color);
  const n = geo.attributes.position.count;
  const arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  geo.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return geo;
}

export class AlleyHideoutPro implements System {
  static anchor = { x: AX, z: AZ, r: 160 };
  private group = new THREE.Group();
  private ring!: InstHandle;
  private sweepRing!: InstHandle;
  private blip: Blip = { x: AX, z: AZ, color: '#7be3ff', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private state: 'idle' | 'hiding' | 'sweep' = 'idle';
  private spots: Spot[] = [];
  private idx = 0;
  private timeLeft = 0;
  private clean = false;
  private sweepT = 0;
  private patrol: CharacterModel | null = null;
  private patrolSpot: Spot | null = null;
  private pollAcc = 0;
  private disposed = false;
  private offerUntil = 0;
  private nextOfferAt = 0;
  private placeWas = false;

  constructor(private game: Game) {
    (game as any).alleyHideoutPro = this;
    this.group.name = 'alley-hideout-pro';
    this.game.gfx.scene.add(this.group);
    this.buildDressing();
    this.ring = inst.add('ring', { x: AX, y: 0.06, z: AZ, scale: 2.4, color: 0x7be3ff, owner: this.group, visible: false });
    this.sweepRing = inst.add('ring', { x: AX, y: 0.06, z: AZ, scale: 1.6, color: 0xff4444, owner: this.group, visible: false });
    try {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 15px Rajdhani,sans-serif;color:#9fe8ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      this.hud.style.display = 'none';
      game.hud.region('bc').appendChild(this.hud);
    } catch { this.hud = null; }
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.endHide(false); });
  }

  private wanted(): WantedLike | undefined { return (this.game as any).wanted as WantedLike | undefined; }

  private officerWithin(m: number): boolean {
    const units = this.wanted()?.units;
    if (!units) return false;
    const p = this.game.player.position;
    for (const u of units) {
      const c = u?.car;
      if (!c || c.destroyed) continue;
      const dx = c.position.x - p.x, dz = c.position.z - p.z;
      if (dx * dx + dz * dz < m * m) return true;
    }
    return false;
  }

  private otherHideActive(): boolean {
    try {
      if (this.game.feature<DebugLike>('LieLowAlleyPro')?.debug?.().active === true) return true;
      if (this.game.feature<DebugLike>('LieLowPro')?.debug?.().active === true) return true;
      if ((this.game as any).lieLowAlleyPro?.debug?.().active === true) return true;
    } catch { /* a missing feature must never block hiding */ }
    return false;
  }

  private baseFactor(): number {
    try { return this.game.feature<{ factor: number }>('LieLow')?.factor ?? (this.game as any).lieLow?.factor ?? 1; }
    catch { return 1; }
  }

  private buildDressing(): void {
    const parts: THREE.BufferGeometry[] = [];
    const add = (w: number, h: number, d: number, x: number, y: number, z: number, color: number) => {
      const g = coloured(new THREE.BoxGeometry(w, h, d).toNonIndexed(), color);
      g.translate(x, y, z);
      parts.push(g);
    };
    add(2.2, 1.2, 1.2, AX - 7, 0.78, AZ - 5, 0x2f6a3a);
    add(0.1, 1.3, 1.3, AX - 5.8, 0.83, AZ - 5, 0x1c262d);
    add(1.3, 1.3, 1.3, AX + 6, 0.83, AZ + 4, 0x8a6a42);
    add(1.2, 1.2, 1.2, AX + 6.3, 1.98, AZ + 4.2, 0x9a7a50);
    add(1.0, 1.1, 1.0, AX - 5, 0.73, AZ + 7, 0x2a4a7a);
    add(1.0, 1.1, 1.0, AX - 3.8, 0.73, AZ + 7.4, 0x7a2a22);
    add(0.9, 0.9, 0.9, AX + 2, 0.63, AZ - 8, 0x3a4a55);
    add(8, 0.9, 0.4, AX + 1, 0.63, AZ - 9, 0x4a4f55);
    add(0.4, 0.9, 7, AX - 11, 0.63, AZ + 1, 0x4a4f55);
    add(3, 2.4, 0.3, AX + 9, 1.2, AZ - 2, 0x37424e);
    const merged = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!merged) return;
    const mesh = new THREE.Mesh(merged, mats.std({ vertexColors: true, roughness: 0.8 }));
    mesh.castShadow = false;
    mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false;
    mesh.updateMatrix();
    mesh.name = 'alley-hideout-pro-dressing';
    this.group.add(mesh);
  }

  private makeSpots(ex: number, ez: number): Spot[] {
    const base = Math.atan2(ez - AZ, ex - AX) || 0;
    const defs: [number, number][] = [[18, -0.6], [26, 0.7], [20, 2.0], [32, 1.2], [24, -2.4]];
    return defs.map(([dist, da], i) => ({
      x: ex + Math.cos(base + da) * dist,
      z: ez + Math.sin(base + da) * dist,
      label: SPOT_NAMES[i],
    }));
  }

  private startHide(): void {
    const w = this.wanted();
    if (!w || w.level < 2 || this.state !== 'idle' || this.game.player.vehicle || this.game.dead || this.otherHideActive()) return;
    const p = this.game.player.position;
    if ((p.x - AX) ** 2 + (p.z - AZ) ** 2 > START_RANGE * START_RANGE) return;
    this.spots = this.makeSpots(p.x, p.z);
    this.idx = 0;
    this.offerUntil = 0; this.nextOfferAt = this.game.time + COOLDOWN_S; this.placeWas = false;
    this.timeLeft = HIDE_S;
    this.clean = Math.random() < CLEAN_CHANCE;
    this.state = 'hiding';
    this.game.bus.emit('mission', { kind: 'start', id: 'alley-hideout-pro', text: `Hideout - 5 alley mouths, ${HIDE_S} seconds` });
    this.game.hud.toast('HIDEOUT', this.clean ? 'Clean hide: double payout - slip into each blip' : 'Slip into each blip - shed heat mouth by mouth');
    this.sound(0.45);
    this.syncRing();
  }

  private slipSpot(): void {
    if (this.state !== 'hiding' || !this.spots.length) return;
    const w = this.wanted();
    if (w) w.addHeat(-50); // 0.5 star per mouth
    this.game.hud.toast('HIDDEN', `${this.spots[this.idx].label} - heat down 0.5 star`);
    this.sound(0.55);
    if (Math.random() < SWEEP_CHANCE) this.spawnSweep();
    else this.advance();
  }

  private advance(): void {
    this.idx++;
    if (this.idx >= this.spots.length) this.finishHide();
    else this.syncRing();
  }

  private spawnSweep(): void {
    const spot = this.spots[this.idx];
    this.patrolSpot = spot;
    this.sweepT = SWEEP_WINDOW_S;
    this.state = 'sweep';
    const ang = Math.random() * Math.PI * 2;
    const wx = spot.x + Math.cos(ang) * 8;
    const wz = spot.z + Math.sin(ang) * 8;
    this.patrol = new CharacterModel(MODELS.man);
    this.patrol.applyLook(randomLook('police', Math.random() < 0.5));
    this.patrol.object.position.set(wx, 0.18, wz);
    this.patrol.object.rotation.y = Math.atan2(spot.x - wx, spot.z - wz);
    this.patrol.whenReady.then(() => { if (this.patrol) this.patrol!.play('walk', 0); }).catch(() => {});
    this.group.add(this.patrol.object);
    this.sweepRing.set(wx, 0.06, wz, 1.6);
    this.sweepRing.setColor(0xff4444);
    this.sweepRing.setVisible(true);
    this.game.hud.toast('PATROL SWEEP!', 'Freeze behind cover - hold the prompt still');
    this.sound(0.7);
  }

  private freezeSweep(): void {
    if (this.state !== 'sweep') return;
    this.game.hud.toast('FROZEN', 'Patrol walked past - keep slipping');
    this.sound(0.5);
    this.removePatrol();
    this.state = 'hiding';
    this.advance();
  }

  private failSweep(): void {
    if (this.state !== 'sweep') return;
    const w = this.wanted();
    if (w) w.addHeat(50); // 0.5 star
    this.game.hud.toast('FLUSHED', 'Patrol found you - heat up 0.5 star');
    this.removePatrol();
    this.state = 'hiding';
    this.advance();
  }

  private removePatrol(): void {
    if (this.patrol) { this.group.remove(this.patrol.object); this.patrol = null; }
    this.sweepRing.setVisible(false);
    this.patrolSpot = null;
  }

  private finishHide(): void {
    this.state = 'idle';
    const w = this.wanted();
    if (w && w.level > 0) w.addHeat(-100); // finishing clears the last star
    const pay = this.clean ? PAY.job * 2 : PAY.job;
    this.game.bus.emit('cash', { amount: pay, reason: 'alley hideout' });
    this.game.bus.emit('mission', { kind: 'pass', id: 'alley-hideout-pro' });
    this.game.hud.toast('WALKED OUT CLEAN', `Last star gone - ${pay} dollars${this.clean ? ' (clean hide double)' : ''}`);
    this.ring.setVisible(false);
    this.setHud('');
  }

  private endHide(ok: boolean): void {
    if (this.state === 'idle') return;
    this.state = 'idle';
    this.removePatrol();
    this.ring.setVisible(false);
    this.setHud('');
    if (!ok) this.game.bus.emit('mission', { kind: 'fail', id: 'alley-hideout-pro' });
  }

  private syncRing(): void {
    const s = this.spots[this.idx];
    if (!s) { this.ring.setVisible(false); return; }
    this.ring.set(s.x, 0.06, s.z, 2.4);
    this.ring.setColor(0x7be3ff);
    this.ring.setVisible(true);
    this.blip.x = s.x; this.blip.z = s.z;
  }

  private sound(vol: number): void {
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: vol });
  }

  private setHud(s: string): void {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number): void {
    const cam = this.game.gfx.camera.position;
    const far = (cam.x - AX) ** 2 + (cam.z - AZ) ** 2 > 320 * 320;
    const level = this.wanted()?.level ?? 0;
    if (far && this.state === 'idle') { this.setHud(''); this.group.visible = false; return; }
    this.group.visible = true;
    const p = this.game.player.position;
    if (this.state !== 'idle' && (this.game.player.vehicle || this.game.dead)) { this.endHide(false); return; }

    // 1 Hz poll: hideout / sweep clocks
    this.pollAcc += dt;
    if (this.pollAcc >= 1) {
      this.pollAcc = 0;
      if (this.state !== 'idle') {
        this.timeLeft -= 1;
        if (this.timeLeft <= 0) {
          this.game.hud.toast('EXPOSED', 'Out of time - the hideout fell apart');
          this.endHide(false);
        } else if (this.state === 'sweep') {
          this.sweepT -= 1;
          const dSpot = this.patrolSpot ? Math.hypot(p.x - this.patrolSpot.x, p.z - this.patrolSpot.z) : 0;
          if (this.sweepT <= 0 || dSpot > 12) this.failSweep();
        }
      }
    }

    if (this.state !== 'idle') {
      const spot = this.spots[this.idx];
      if (spot) { this.blip.x = spot.x; this.blip.z = spot.z; this.game.frameBlips.push(this.blip); }
      if (this.patrol && (cam.x - this.patrol.object.position.x) ** 2 + (cam.z - this.patrol.object.position.z) ** 2 < 120 * 120) {
        const target = this.state === 'sweep' && spot ? spot : this.patrol.object.position;
        const dx = target.x - this.patrol.object.position.x;
        const dz = target.z - this.patrol.object.position.z;
        const d = Math.hypot(dx, dz);
        if (d > 0.4) {
          this.patrol.object.position.x += (dx / d) * 2.2 * dt;
          this.patrol.object.position.z += (dz / d) * 2.2 * dt;
          this.patrol.object.rotation.y = Math.atan2(dx, dz);
        }
        this.patrol.update(dt);
        if (this.state === 'sweep' && Math.hypot(p.x - this.patrol.object.position.x, p.z - this.patrol.object.position.z) < 3.5) this.failSweep();
      }
      const interact = (this.game as any).interact;
      if (interact && typeof interact.offer === 'function' && !this.game.player.vehicle && !this.game.dead) {
        if (this.state === 'hiding' && spot) {
          interact.offer({ id: 'alley-hideout-pro-slip', x: spot.x, y: 1, z: spot.z, r: 3.5, priority: 6, hold: 1,
            label: `Slip into ${spot.label} (${this.idx + 1}/5)`, act: () => this.slipSpot() });
        } else if (this.state === 'sweep' && spot) {
          interact.offer({ id: 'alley-hideout-pro-freeze', x: spot.x, y: 1, z: spot.z, r: 4.5, priority: 7, hold: 1,
            label: 'Freeze - patrol sweeping!', act: () => this.freezeSweep() });
        }
      }
      const left = Math.max(0, Math.ceil(this.timeLeft));
      this.setHud(this.state === 'sweep'
        ? `PATROL SWEEP - freeze now - ${left}s left`
        : `HIDEOUT ${this.idx + 1}/5 - ${spot?.label ?? ''} - ${left}s${this.clean ? ' - clean x2' : ''}${this.baseFactor() === 2 ? ' - unseen x2' : ''}`);
      return;
    }

    const placeOk = level >= 2 && !this.game.player.vehicle && !this.game.dead && (p.x - AX) ** 2 + (p.z - AZ) ** 2 <= START_RANGE * START_RANGE && !this.otherHideActive() && !this.officerWithin(25);
    if (placeOk && !this.placeWas && this.game.time >= this.nextOfferAt) this.offerUntil = this.game.time + OFFER_S;
    this.placeWas = placeOk;
    if (this.offerUntil > 0 && this.game.time > this.offerUntil) { this.offerUntil = 0; this.nextOfferAt = this.game.time + COOLDOWN_S; }
    if (this.offerUntil > 0) {
      const interact = (this.game as any).interact;
      if (interact && typeof interact.offer === 'function') {
        interact.offer({ id: 'alley-hideout-pro-start', x: p.x, y: 1, z: p.z, r: 5, priority: 1, hold: 1,
          label: `Alley hideout - 5 mouths, ${HIDE_S} s, ${PAY.job} dollars`, act: () => this.startHide() });
      }
      this.setHud('Wanted 2+ - alley hideout: slip through 5 mouths, shed the heat');
    } else {
      this.setHud('');
    }
  }

  busy(): boolean { return this.state !== 'idle'; }

  debug() {
    return {
      active: this.state !== 'idle',
      visible: this.group.visible,
      state: this.state,
      spot: this.idx + 1,
      timeLeft: Math.max(0, Math.ceil(this.timeLeft)),
      clean: this.clean,
      sweep: this.state === 'sweep',
      wanted: this.wanted()?.level ?? 0,
    };
  }

  dispose(): void {
    this.disposed = true;
    this.endHide(false);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.game.gfx.scene.remove(this.group);
    this.ring?.remove();
    this.sweepRing?.remove();
    this.hud?.remove();
    delete (this.game as any).alleyHideoutPro;
  }
}

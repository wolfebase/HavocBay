/**
 * S792 Lie Low Alley Pro - hide deep, shed the search.
 * Deeper than LieLow / LieLowPro: in an alley, garage or under a bridge with
 * wanted >= 1, start a 180 s deep-hide drill - settle (hold 1 s) at each of 4
 * blipped spots in order. Each settle halves the remaining drill (search)
 * time - the base LieLow x2 timerScale still owns the pursuit timer, so this
 * never duplicates that halving. After a spot a patrol sweep (35%) may flush
 * the alley: freeze (hold 1 s) or heat rises 0.5 star. Finish clears one star
 * and pays PAY.job; a deep hide (20%) pays double.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { alleys } from '../world/Alleys';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { PAY } from './Bank';
import { props } from '../render/PropKit';

const AX = -82, AZ = 82;
const DX = -70, DZ = 70; // dressing pocket: 12 m off both street lines (pavement, not the lane)
const DRILL_S = 180;
const SWEEP_CHANCE = 0.35;
const DEEP_CHANCE = 0.2;
const SWEEP_WINDOW_S = 10;
const SPOT_NAMES = ['Alley mouth', 'Garage shade', 'Dead end', 'Bridge shadow'];
const OFFER_S = 12;
const COOLDOWN_S = 180;

interface Spot { x: number; z: number; label: string }
interface WantedLike { level: number; heat: number; units?: { car?: { position: { x: number; z: number }; destroyed?: boolean } }[]; addHeat(h: number): void }
interface BaseLike { factor: number }

function coloured(geo: THREE.BufferGeometry, color: number): THREE.BufferGeometry {
  const c = new THREE.Color(color);
  const n = geo.attributes.position.count;
  const arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  geo.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return geo;
}

export class LieLowAlleyPro implements System {
  static anchor = { x: DX, z: DZ, r: 120 };
  private group = new THREE.Group();
  private liveGroup = new THREE.Group();
  private ring!: InstHandle;
  private sweepRing!: InstHandle;
  private blip: Blip = { x: DX, z: DZ, color: '#ff9f2e', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private state: 'idle' | 'hiding' | 'sweep' = 'idle';
  private spots: Spot[] = [];
  private idx = 0;
  private timeLeft = 0;
  private deep = false;
  private sweepT = 0;
  private patrol: CharacterModel | null = null;
  private patrolSpot: Spot | null = null;
  private pollAcc = 0;
  private hideZone = false;
  private disposed = false;
  private offerUntil = 0;
  private nextOfferAt = 0;
  private placeWas = false;

  constructor(private game: Game) {
    (game as any).lieLowAlleyPro = this;
    this.group.name = 'lie-low-alley-pro';
    this.game.gfx.scene.add(this.group);
    this.liveGroup.name = 'alley-live-cover';
    this.liveGroup.visible = false;
    this.group.add(this.liveGroup);
    this.buildDressing();
    this.ring = inst.add('ring', { x: DX, y: 0.06, z: DZ, scale: 2.5, color: 0xff9f2e, owner: this.group, visible: true });
    this.sweepRing = inst.add('ring', { x: DX, y: 0.06, z: DZ, scale: 1.6, color: 0xff4444, owner: this.group, visible: false });
    try {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 15px Rajdhani,sans-serif;color:#ffc46b;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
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
  private baseFactor(): number {
    return this.game.feature<BaseLike>('LieLow')?.factor ?? (this.game as any).lieLow?.factor ?? 1;
  }
  private proActive(): boolean {
    try { return (this.game as any).lieLowPro?.debug?.().active === true; } catch { return false; }
  }

  private buildDressing(): void {
    // At rest: one LOW sign only; alley cover is live-only.
    props.add(this.group, 'sign', { x: DX, y: 0, z: DZ, text: 'LOW', color: 0xff9f2e, rotY: Math.PI });
    const parts: THREE.BufferGeometry[] = [];
    const add = (w: number, h: number, d: number, x: number, y: number, z: number, color: number) => {
      const g = coloured(new THREE.BoxGeometry(w, h, d).toNonIndexed(), color);
      g.translate(x, y, z);
      parts.push(g);
    };
    add(2.0, 1.1, 1.1, DX - 2, 0.73, DZ - 2, 0x2f5a3a);
    add(0.1, 1.2, 1.2, DX - 1.1, 0.78, DZ - 2, 0x1c262d);
    add(1.2, 1.2, 1.2, DX + 2, 0.78, DZ + 2, 0x8a6a42);
    add(1.1, 1.1, 1.1, DX + 2.2, 1.85, DZ + 2.1, 0x9a7a50);
    add(0.9, 1.1, 0.9, DX - 2, 0.73, DZ + 2, 0x2a4a7a);
    add(0.9, 1.1, 0.9, DX - 0.9, 0.73, DZ + 2.2, 0x7a2a22);
    add(5, 0.9, 0.4, DX, 0.63, DZ - 3.2, 0x4a4f55);
    add(0.4, 0.9, 4, DX - 3, 0.63, DZ, 0x4a4f55);
    const merged = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!merged) return;
    const mesh = new THREE.Mesh(merged, mats.std({ vertexColors: true, roughness: 0.8 }));
    mesh.castShadow = false;
    mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false;
    mesh.updateMatrix();
    mesh.name = 'lie-low-alley-pro-dressing';
    this.liveGroup.add(mesh);
  }

  private inAlley(x: number, z: number): boolean {
    const packed = alleys();
    for (let i = 0; i + 4 < packed.length; i += 5) {
      const x0 = packed[i], z0 = packed[i + 1], x1 = packed[i + 2], z1 = packed[i + 3], w = packed[i + 4];
      const half = w / 2 + 0.5;
      if (x < Math.min(x0, x1) - half || x > Math.max(x0, x1) + half || z < Math.min(z0, z1) - half || z > Math.max(z0, z1) + half) continue;
      const dx = x1 - x0, dz = z1 - z0;
      const len2 = dx * dx + dz * dz;
      const t = len2 > 0 ? Math.min(1, Math.max(0, ((x - x0) * dx + (z - z0) * dz) / len2)) : 0;
      const px = x0 + dx * t, pz = z0 + dz * t;
      if ((x - px) * (x - px) + (z - pz) * (z - pz) <= half * half) return true;
    }
    return false;
  }

  private inHideZone(x: number, y: number, z: number): boolean {
    if (Math.abs(x + 410) <= 10 && z >= 642 && z <= 1718 && y < 12) return true; // under Fortuna Bridge
    if (Math.abs(x - 205) <= 26 && Math.abs(z + 123) <= 26 && y <= 14) return true; // car park decks
    if ((this.game as any).venues?.current) return true;
    if (this.inAlley(x, z)) return true;
    const dx = x - AX, dz = z - AZ;
    return dx * dx + dz * dz <= 50 * 50; // show-block alley / garage pocket
  }

  private makeSpots(ex: number, ez: number): Spot[] {
    const base = Math.atan2(ez - AZ, ex - AX) || 0;
    const defs: [number, number][] = [[16, -0.7], [27, 0.9], [19, 2.5], [31, 1.9]];
    return defs.map(([dist, da], i) => ({
      x: ex + Math.cos(base + da) * dist,
      z: ez + Math.sin(base + da) * dist,
      label: SPOT_NAMES[i],
    }));
  }

  private startHide(): void {
    const w = this.wanted();
    if (!w || w.level < 1 || this.state !== 'idle' || this.game.player.vehicle || this.game.dead || this.proActive()) return;
    const p = this.game.player.position;
    this.spots = this.makeSpots(p.x, p.z);
    this.idx = 0;
    this.offerUntil = 0; this.nextOfferAt = this.game.time + COOLDOWN_S; this.placeWas = false;
    this.timeLeft = DRILL_S;
    this.deep = Math.random() < DEEP_CHANCE;
    this.state = 'hiding';
    this.game.bus.emit('mission', { kind: 'start', id: 'lie-low-alley-pro', text: `Deep hide - 4 spots, ${DRILL_S} seconds` });
    this.game.hud.toast('DEEP HIDE', this.deep ? 'Deep hide: double payout - settle at each blip' : 'Settle at each blip - halve the search');
    this.sound(0.45);
    this.syncRing();
  }

  private settleSpot(): void {
    if (this.state !== 'hiding' || !this.spots.length) return;
    this.timeLeft = Math.max(1, Math.ceil(this.timeLeft / 2)); // halve remaining search time (base x2 timer untouched)
    this.game.hud.toast('SETTLED', `${this.spots[this.idx].label} - search halved, ${this.timeLeft}s left`);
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
    const wx = spot.x + Math.cos(ang) * 7;
    const wz = spot.z + Math.sin(ang) * 7;
    this.patrol = new CharacterModel(MODELS.man);
    this.patrol.applyLook(randomLook('police', Math.random() < 0.5));
    this.patrol.object.position.set(wx, 0.18, wz);
    this.patrol.object.rotation.y = Math.atan2(spot.x - wx, spot.z - wz);
    this.patrol.whenReady.then(() => { if (this.patrol) this.patrol!.play('idle', 0); }).catch(() => {});
    this.group.add(this.patrol.object);
    this.sweepRing.set(wx, 0.06, wz, 1.6);
    this.sweepRing.setColor(0xff4444);
    this.sweepRing.setVisible(true);
    this.game.hud.toast('PATROL SWEEP!', 'Freeze behind cover - do not move');
    this.sound(0.7);
  }

  private freezeSweep(): void {
    if (this.state !== 'sweep') return;
    this.game.hud.toast('FROZEN', 'Patrol walked past - keep moving');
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
    if (w && w.level > 0) w.addHeat(-100); // finishing clears one star
    const pay = this.deep ? PAY.job * 2 : PAY.job;
    this.game.bus.emit('cash', { amount: pay, reason: 'deep hide' });
    this.game.bus.emit('mission', { kind: 'pass', id: 'lie-low-alley-pro' });
    this.game.hud.toast('SEARCH SHED', `One star gone - ${pay} dollars${this.deep ? ' (deep hide double)' : ''}`);
    this.showRestRing();
    this.setHud('');
  }

  private showRestRing(): void {
    this.ring.set(DX, 0.06, DZ, 2.5);
    this.ring.setColor(0xff9f2e);
    this.ring.setVisible(true);
  }

  private endHide(ok: boolean): void {
    if (this.state === 'idle') return;
    this.state = 'idle';
    this.removePatrol();
    this.showRestRing();
    this.setHud('');
    if (!ok) this.game.bus.emit('mission', { kind: 'fail', id: 'lie-low-alley-pro' });
  }

  private syncRing(): void {
    const s = this.spots[this.idx];
    if (!s) { this.ring.setVisible(false); return; }
    this.ring.set(s.x, 0.06, s.z, 2.5);
    this.ring.setColor(0xff9f2e);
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
    const w = this.wanted();
    const level = w?.level ?? 0;
    if (far && this.state === 'idle') { this.setHud(''); this.group.visible = false; return; }
    this.group.visible = true;
    this.liveGroup.visible = this.state !== 'idle';
    const p = this.game.player.position;
    if (level === 0 && this.state !== 'idle') { this.endHide(false); return; }

    // 1 Hz poll: hide-zone cache + drill / sweep clocks
    this.pollAcc += dt;
    if (this.pollAcc >= 1) {
      this.pollAcc = 0;
      this.hideZone = this.inHideZone(p.x, p.y, p.z);
      if (this.state !== 'idle') {
        this.timeLeft -= 1;
        if (this.timeLeft <= 0) {
          this.game.hud.toast('EXPOSED', 'Out of time - the deep hide fell apart');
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
        this.patrol.update(dt);
      }
      const interact = (this.game as any).interact;
      if (interact && typeof interact.offer === 'function' && !this.game.player.vehicle && !this.game.dead) {
        if (this.state === 'hiding' && spot) {
          interact.offer({ id: 'lie-low-alley-pro-settle', x: spot.x, y: 1, z: spot.z, r: 3.5, priority: 6, hold: 1,
            label: `Settle in - ${spot.label} (${this.idx + 1}/4)`, act: () => this.settleSpot() });
        } else if (this.state === 'sweep' && spot) {
          interact.offer({ id: 'lie-low-alley-pro-freeze', x: spot.x, y: 1, z: spot.z, r: 4.5, priority: 7, hold: 1,
            label: 'Freeze - patrol sweeping!', act: () => this.freezeSweep() });
        }
      }
      const left = Math.max(0, Math.ceil(this.timeLeft));
      this.setHud(this.state === 'sweep'
        ? `PATROL SWEEP - freeze now - ${left}s left`
        : `DEEP HIDE ${this.idx + 1}/4 - ${spot?.label ?? ''} - ${left}s${this.deep ? ' - deep x2' : ''}${this.baseFactor() === 2 ? ' - unseen x2' : ''}`);
      return;
    }

    const placeOk = level >= 1 && !this.game.player.vehicle && !this.game.dead && this.hideZone && !this.proActive() && !this.officerWithin(25);
    if (placeOk && !this.placeWas && this.game.time >= this.nextOfferAt) this.offerUntil = this.game.time + OFFER_S;
    this.placeWas = placeOk;
    if (this.offerUntil > 0 && this.game.time > this.offerUntil) { this.offerUntil = 0; this.nextOfferAt = this.game.time + COOLDOWN_S; }
    if (this.offerUntil > 0) {
      const interact = (this.game as any).interact;
      if (interact && typeof interact.offer === 'function') {
        interact.offer({ id: 'lie-low-alley-pro-start', x: p.x, y: 1, z: p.z, r: 5, priority: 1, hold: 2,
          label: `Deep hide - 4 spots, ${DRILL_S} s, ${PAY.job} dollars`, act: () => this.startHide() });
      }
      this.setHud('Wanted - deep hide in an alley, garage or under a bridge');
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
      deep: this.deep,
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
    delete (this.game as any).lieLowAlleyPro;
  }
}

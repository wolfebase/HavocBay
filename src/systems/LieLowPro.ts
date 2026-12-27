/**
 * S746 Lie Low Pro - alleys, garages and the long unseen.
 * When wanted >= 1, in an alley / car park / under a bridge (or around the
 * -115,-70 hide pavement), start a 60 s hide: settle (hold 1 s) at each of 3
 * blipped spots in order, each -50 heat. A witness ped may spot you after a
 * spot (35%): duck (hold 1 s) or take +50 heat. Finishing clears the last star.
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

const AX = -115, AZ = -70; // 12 m north of the z=-82 street: pavement, not a lane
const HIDE_S = 60;
const WITNESS_CHANCE = 0.35;
const WITNESS_WINDOW_S = 10;
const SPOT_NAMES = ['Alley mouth', 'Garage shade', 'Dead end'];
const OFFER_S = 12;
const COOLDOWN_S = 180;

interface Spot { x: number; z: number; label: string }
interface WantedLike { level: number; units?: { car?: { position: { x: number; z: number }; destroyed?: boolean } }[]; addHeat(h: number): void }
interface LieLowLike { factor: number }

function coloured(geo: THREE.BufferGeometry, color: number): THREE.BufferGeometry {
  const c = new THREE.Color(color);
  const n = geo.attributes.position.count;
  const arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  geo.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return geo;
}

export class LieLowPro implements System {
  static anchor = { x: AX, z: AZ, r: 90 };
  private group = new THREE.Group();
  private ring!: InstHandle;
  private witnessRing!: InstHandle;
  private blip: Blip = { x: AX, z: AZ, color: '#39e6ff', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private state: 'idle' | 'hiding' | 'witness' = 'idle';
  private spots: Spot[] = [];
  private idx = 0;
  private timeLeft = 0;
  private witnessT = 0;
  private witness: CharacterModel | null = null;
  private witnessSpot: Spot | null = null;
  private pollAcc = 0;
  private disposed = false;
  private lastWanted = 0;
  private offerUntil = 0;
  private nextOfferAt = 0;
  private placeWas = false;

  constructor(private game: Game) {
    (game as any).lieLowPro = this;
    this.group.name = 'lie-low-pro';
    this.game.gfx.scene.add(this.group);
    this.buildDressing();
    this.ring = inst.add('ring', { x: AX, y: 0.06, z: AZ, scale: 2.4, color: 0x39e6ff, owner: this.group, visible: false });
    this.witnessRing = inst.add('ring', { x: AX, y: 0.06, z: AZ, scale: 1.6, color: 0xff4444, owner: this.group, visible: false });
    try {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 15px Rajdhani,sans-serif;color:#8ef2ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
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

  private lieLow(): LieLowLike | undefined {
    return this.game.feature<LieLowLike>('LieLow') ?? (this.game as any).lieLow as LieLowLike | undefined;
  }

  private buildDressing(): void {
    // Static hide dressing around the show block: dumpster, crates, barrels, low wall. One merged mesh.
    const parts: THREE.BufferGeometry[] = [];
    const add = (w: number, h: number, d: number, x: number, y: number, z: number, color: number) => {
      const g = coloured(new THREE.BoxGeometry(w, h, d).toNonIndexed(), color);
      g.translate(x, y, z);
      parts.push(g);
    };
    add(2.0, 1.1, 1.1, AX - 5, 0.73, AZ, 0x2f5a3a); // dumpster
    add(0.1, 1.2, 1.2, AX - 3.9, 0.78, AZ, 0x1c262d);
    add(1.2, 1.2, 1.2, AX + 2, 0.78, AZ + 0.8, 0x8a6a42); // crates
    add(1.1, 1.1, 1.1, AX + 2.2, 1.85, AZ + 0.9, 0x9a7a50);
    add(0.9, 1.1, 0.9, AX + 5, 0.73, AZ - 0.8, 0x2a4a7a); // barrels
    add(0.9, 1.1, 0.9, AX + 6, 0.73, AZ - 0.6, 0x7a2a22);
    add(7, 0.9, 0.4, AX + 1, 0.63, AZ + 1, 0x4a4f55); // low wall
    add(0.4, 0.9, 2.4, AX - 9, 0.63, AZ, 0x4a4f55); // all parts stay in the z -71..-69 pavement strip
    const merged = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!merged) return;
    const mesh = new THREE.Mesh(merged, mats.std({ vertexColors: true, roughness: 0.8 }));
    mesh.castShadow = false;
    mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false;
    mesh.updateMatrix();
    mesh.name = 'lie-low-pro-dressing';
    this.group.add(mesh);
    props.add(this.group, 'crates', { x: AX + 8, z: AZ, rotY: 0.2, color: 0x8a6a42 });
    props.add(this.group, 'barrels', { x: AX - 8, z: AZ, rotY: -0.15, color: 0x2a4a7a });
    props.add(this.group, 'bench', { x: AX + 1, z: AZ - 1.2, rotY: 0, color: 0x4a4f55 });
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
    const venues = (this.game as any).venues;
    if (venues?.current) return true;
    if (this.inAlley(x, z)) return true;
    const dx = x - AX, dz = z - AZ;
    return dx * dx + dz * dz <= 50 * 50; // show-block alley/garage pocket
  }

  private makeSpots(ex: number, ez: number): Spot[] {
    const base = Math.atan2(ez - AZ, ex - AX) || 0;
    const defs: [number, number][] = [[16, -0.7], [27, 0.9], [19, 2.5]];
    return defs.map(([dist, da], i) => {
      const a = base + da;
      return { x: ex + Math.cos(a) * dist, z: ez + Math.sin(a) * dist, label: SPOT_NAMES[i] };
    });
  }

  private startHide(): void {
    const w = this.wanted();
    if (!w || w.level < 1 || this.state !== 'idle' || this.game.player.vehicle || this.game.dead) return;
    const p = this.game.player.position;
    this.spots = this.makeSpots(p.x, p.z);
    this.idx = 0;
    this.offerUntil = 0; this.nextOfferAt = this.game.time + COOLDOWN_S; this.placeWas = false;
    this.timeLeft = HIDE_S;
    this.state = 'hiding';
    this.game.bus.emit('mission', { kind: 'start', id: 'lie-low-pro', text: 'Lie low - 3 hide spots, 60 seconds' });
    this.game.hud.toast('LYING LOW', 'Settle at each blip - do not be seen');
    this.sound(0.45);
    this.syncRing();
  }

  private settleSpot(): void {
    if (this.state !== 'hiding' || !this.spots.length) return;
    const w = this.wanted();
    if (w) w.addHeat(-50);
    this.game.hud.toast('SETTLED', `${this.spots[this.idx].label} - heat down`);
    this.sound(0.55);
    if (Math.random() < WITNESS_CHANCE) this.spawnWitness();
    else this.advance();
  }

  private advance(): void {
    this.idx++;
    if (this.idx >= this.spots.length) this.finishHide();
    else this.syncRing();
  }

  private spawnWitness(): void {
    const spot = this.spots[this.idx];
    this.witnessSpot = spot;
    this.witnessT = WITNESS_WINDOW_S;
    this.state = 'witness';
    const ang = Math.random() * Math.PI * 2;
    const wx = spot.x + Math.cos(ang) * 7;
    const wz = spot.z + Math.sin(ang) * 7;
    this.witness = new CharacterModel(MODELS.man);
    this.witness.applyLook(randomLook('casual', Math.random() < 0.5));
    this.witness.object.position.set(wx, 0.18, wz);
    this.witness.object.rotation.y = Math.atan2(spot.x - wx, spot.z - wz);
    this.witness.whenReady.then(() => { if (this.witness) this.witness!.play('idle', 0); }).catch(() => {});
    this.group.add(this.witness.object);
    this.witnessRing.set(wx, 0.06, wz, 1.6);
    this.witnessRing.setColor(0xff4444);
    this.witnessRing.setVisible(true);
    this.game.hud.toast('WITNESS!', 'Seen! Duck behind cover now');
    this.sound(0.7);
  }

  private duckWitness(): void {
    if (this.state !== 'witness') return;
    this.game.hud.toast('DUCKED', 'Witness lost you - keep moving');
    this.sound(0.5);
    this.removeWitness();
    this.state = 'hiding';
    this.advance();
  }

  private failWitness(): void {
    if (this.state !== 'witness') return;
    const w = this.wanted();
    if (w) w.addHeat(50);
    this.game.hud.toast('SPOTTED', 'The witness called it in - heat up');
    this.removeWitness();
    this.state = 'hiding';
    this.advance();
  }

  private removeWitness(): void {
    if (this.witness) {
      this.group.remove(this.witness.object);
      this.witness = null;
    }
    this.witnessRing.setVisible(false);
    this.witnessSpot = null;
  }

  private finishHide(): void {
    this.state = 'idle';
    const w = this.wanted();
    if (w && w.level > 0) w.addHeat(-100); // finishing clears the last star
    this.game.bus.emit('cash', { amount: PAY.petty, reason: 'clean getaway' });
    this.game.bus.emit('mission', { kind: 'pass', id: 'lie-low-pro' });
    this.game.hud.toast('CLEAN', 'All clear - getaway bonus ' + PAY.petty + ' dollars');
    this.ring.setVisible(false);
    this.setHud('');
    this.lieLow(); // base Lie Low still owns the unseen timer
  }

  private endHide(ok: boolean): void {
    if (this.state === 'idle') return;
    this.state = 'idle';
    this.removeWitness();
    this.ring.setVisible(false);
    this.setHud('');
    if (!ok) this.game.bus.emit('mission', { kind: 'fail', id: 'lie-low-pro' });
  }

  private syncRing(): void {
    const s = this.spots[this.idx];
    if (!s) { this.ring.setVisible(false); return; }
    this.ring.set(s.x, 0.06, s.z, 2.4);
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
    const farFromAnchor = (cam.x - AX) ** 2 + (cam.z - AZ) ** 2 > 320 * 320;
    const w = this.wanted();
    if (farFromAnchor && this.state === 'idle') {
      this.setHud('');
      this.group.visible = false;
      return;
    }
    this.group.visible = true;
    const p = this.game.player.position;
    const level = w?.level ?? 0;
    if (level === 0 && this.state !== 'idle') this.endHide(false);
    if (level === 0 && this.lastWanted > 0) this.setHud('');
    this.lastWanted = level;

    if (this.state !== 'idle') {
      const spot = this.spots[this.idx];
      if (spot) { this.blip.x = spot.x; this.blip.z = spot.z; }
      this.game.frameBlips.push(this.blip);
      if (this.witness && (cam.x - this.witness.object.position.x) ** 2 + (cam.z - this.witness.object.position.z) ** 2 < 120 * 120) {
        this.witness.update(dt);
      }
      // 1 Hz poll: hide clock + witness window
      this.pollAcc += dt;
      if (this.pollAcc >= 1) {
        this.pollAcc = 0;
        this.timeLeft -= 1;
        if (this.timeLeft <= 0) {
          this.game.hud.toast('EXPOSED', 'Out of time - the hide fell apart');
          this.endHide(false);
        } else if (this.state === 'witness') {
          this.witnessT -= 1;
          const dSpot = this.witnessSpot ? Math.hypot(p.x - this.witnessSpot.x, p.z - this.witnessSpot.z) : 0;
          if (this.witnessT <= 0 || dSpot > 12) this.failWitness();
        }
      }
      const interact = (this.game as any).interact;
      if (interact && typeof interact.offer === 'function' && !this.game.player.vehicle && !this.game.dead) {
        if (this.state === 'hiding' && spot) {
          interact.offer({
            id: 'lie-low-pro-settle', x: spot.x, y: 1, z: spot.z, r: 3.5, priority: 6, hold: 1,
            label: `Settle in - ${spot.label} (${this.idx + 1}/3)`,
            act: () => this.settleSpot(),
          });
        } else if (this.state === 'witness' && spot) {
          interact.offer({
            id: 'lie-low-pro-duck', x: spot.x, y: 1, z: spot.z, r: 4.5, priority: 7, hold: 1,
            label: 'Duck behind cover - witness saw you!',
            act: () => this.duckWitness(),
          });
        }
      }
      const left = Math.max(0, Math.ceil(this.timeLeft));
      this.setHud(this.state === 'witness'
        ? `WITNESS! Duck now - ${left}s left`
        : `LYING LOW ${this.idx + 1}/3 - ${this.spots[this.idx]?.label ?? ''} - ${left}s`);
      return;
    }

    // idle: start offer only when wanted and in a hiding place, on foot
    const placeOk = level >= 1 && !this.game.player.vehicle && !this.game.dead && this.inHideZone(p.x, p.y, p.z) && !this.officerWithin(25);
    if (placeOk && !this.placeWas && this.game.time >= this.nextOfferAt) this.offerUntil = this.game.time + OFFER_S;
    this.placeWas = placeOk;
    if (this.offerUntil > 0 && this.game.time > this.offerUntil) { this.offerUntil = 0; this.nextOfferAt = this.game.time + COOLDOWN_S; }
    if (this.offerUntil > 0) {
      const interact = (this.game as any).interact;
      if (interact && typeof interact.offer === 'function') {
        interact.offer({
          id: 'lie-low-pro-start', x: p.x, y: 1, z: p.z, r: 5, priority: 1,
          label: 'Lie low - 3 hide spots, 60 seconds',
          act: () => this.startHide(),
        });
      }
      this.setHud('Wanted - hide in an alley, garage or under a bridge');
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
      witness: this.state === 'witness',
      wanted: this.wanted()?.level ?? 0,
    };
  }

  dispose(): void {
    this.disposed = true;
    this.endHide(false);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.game.gfx.scene.remove(this.group);
    this.ring?.remove();
    this.witnessRing?.remove();
    this.hud?.remove();
    delete (this.game as any).lieLowPro;
  }
}

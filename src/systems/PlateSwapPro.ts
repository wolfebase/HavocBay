/**
 * S835 Plate Swap Pro - new plates, no questions.
 * At a plate kiosk (fallback -82,-82) in a car while wanted, start a
 * 3-minute round: drive to 4 blipped kiosks in order, hold 1 s to swap
 * plates at each (+PAY.petty; 20% clean swaps pay double). A watcher
 * (35% per stop, 15% while LieLow is lying low) looks over your
 * shoulder: hold 1 s to stall them, or drive away and take +0.5 star.
 * Finish all 4 for PAY.job and, when unseen, one star is shed via
 * wanted.addHeat(-100) - the same heat step LieLow uses, not a copy
 * of PlateSwapKiosk's private star rule. The kiosk's own single swaps
 * stay untouched; Pro only uses the player's car and the wanted level.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { PAY } from './Bank';

const KIOSKS: readonly (readonly [number, number])[] = [
  [12.6, 30], [-123, -49], [123, 287], [205, 410], [262, 620], [-369, -41],
];
const FALLBACK: readonly [number, number] = [-82, -82];
const ROUND_S = 180;
const STOPS = 4;
const OFFER_DIST = 6;
const WATCH_DIST = 20;
const COP_DIST = 30;
const PLATE_LETTERS = 'ABCDEFGHJKLMNPRSTUVWXYZ';

interface WantedLike {
  level: number; heat?: number; unseen?: number; evading?: boolean;
  units: { car: { position: THREE.Vector3 }; sees: boolean }[];
  addHeat(h: number): void;
}
interface LieLowLike { factor: number }

export class PlateSwapPro implements System {
  static anchor = { x: -82, z: -82, r: 400 };
  private group = new THREE.Group();
  private ring: InstHandle;
  private blip: Blip = { x: 0, z: 0, color: '#ffd166', size: 10 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private phase: 'idle' | 'run' = 'idle';
  private stops: [number, number][] = [];
  private idx = 0;
  private timeLeft = 0;
  private watcher: 'none' | 'active' | 'stalled' = 'none';
  private watcherModel: CharacterModel | null = null;
  private acc = 0;
  private prevH = -1;
  private lastDay = -1e9;
  private rounds = 0;

  constructor(private game: Game) {
    (game as any).plateSwapPro = this;
    this.group.name = 'plate-swap-pro';
    this.build();
    game.gfx.scene.add(this.group);
    this.ring = inst.add('ring', { x: FALLBACK[0], y: 0.06, z: FALLBACK[1], scale: 2.4, color: 0xffd166, owner: this.group });
    this.ring.setVisible(false);
    try {
      const d = document.createElement('div');
      d.style.cssText = 'font:700 16px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      game.hud.region('bc').appendChild(d);
      this.hud = d;
    } catch { this.hud = null; }
    game.bus.on('playerDied', () => { if (!this.disposed && this.phase === 'run') this.endRun(false, 'busted'); });
  }

  private build(): void {
    const parts: THREE.BufferGeometry[] = [];
    const [x, z] = FALLBACK;
    const add = (w: number, h: number, d: number, lx: number, ly: number, lz: number, color: number) => {
      const g = new THREE.BoxGeometry(w, h, d);
      const c = new THREE.Color(color);
      const n = g.attributes.position.count;
      const arr = new Float32Array(n * 3);
      for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
      g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
      g.translate(lx, ly, lz);
      g.translate(x, 0, z);
      parts.push(g);
    };
    add(1.5, 0.22, 1.1, 0, 0.11, 0, 0x3a4046);
    add(0.95, 1.7, 0.6, 0, 1.07, 0, 0x2b3a42);
    add(1.15, 0.2, 0.78, 0, 2.0, 0, 0x1c262d);
    add(1.15, 0.09, 0.78, 0, 1.92, 0, 0xffd166);
    add(0.62, 0.72, 0.05, 0, 1.28, 0.34, 0x39e6ff);
    const merged = mergeGeometries(parts.map((p) => p.toNonIndexed()), false);
    if (!merged) return;
    const mesh = new THREE.Mesh(merged, mats.std({ vertexColors: true, roughness: 0.55, metalness: 0.35 }));
    mesh.castShadow = false; mesh.receiveShadow = true; mesh.name = 'plate-swap-pro-kiosk';
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
  }

  private wanted(): WantedLike | undefined { return this.game.feature<WantedLike>('Wanted') ?? (this.game as any).wanted; }
  private lieLow(): LieLowLike | undefined { return this.game.feature<LieLowLike>('LieLow') ?? (this.game as any).lieLow; }

  private unseen(): boolean {
    const w = this.wanted(); if (!w) return true;
    const pp = this.game.player.position;
    for (const u of w.units) {
      if (u.sees) return false;
      const dx = u.car.position.x - pp.x, dz = u.car.position.z - pp.z;
      if (dx * dx + dz * dz < COP_DIST * COP_DIST) return false;
    }
    for (const v of this.game.vehicles) {
      if (v.kind !== 'police' || v.destroyed) continue;
      const dx = v.position.x - pp.x, dz = v.position.z - pp.z;
      if (dx * dx + dz * dz < COP_DIST * COP_DIST) return false;
    }
    return true;
  }

  private newPlate(): string {
    return 'HB·' + Math.floor(100 + Math.random() * 900) + '·'
      + PLATE_LETTERS[Math.floor(Math.random() * PLATE_LETTERS.length)]
      + PLATE_LETTERS[Math.floor(Math.random() * PLATE_LETTERS.length)]
      + PLATE_LETTERS[Math.floor(Math.random() * PLATE_LETTERS.length)];
  }

  private startRound(): void {
    const w = this.wanted();
    if (this.phase !== 'idle' || this.game.dead || !this.game.player.vehicle || !w || w.level <= 0) return;
    const pp = this.game.player.position;
    let first = 0, best = Infinity;
    for (let i = 0; i < KIOSKS.length; i++) {
      const d = (pp.x - KIOSKS[i][0]) ** 2 + (pp.z - KIOSKS[i][1]) ** 2;
      if (d < best) { best = d; first = i; }
    }
    const rest = KIOSKS.map((_, i) => i).filter((i) => i !== first);
    for (let i = rest.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [rest[i], rest[j]] = [rest[j], rest[i]];
    }
    this.stops = [KIOSKS[first], ...rest.slice(0, STOPS - 1).map((i) => KIOSKS[i])].map(([x, z]) => [x, z] as [number, number]);
    this.idx = 0; this.timeLeft = ROUND_S; this.phase = 'run';
    this.armWatcher();
    this.game.bus.emit('mission', { kind: 'start', id: 'plate-swap-pro', text: 'Swap 4 plates' });
    this.game.hud.toast('PLATE SWAP PRO', `4 kiosks - ${ROUND_S} seconds`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: pp });
  }

  private armWatcher(): void {
    const chance = this.lieLow()?.factor === 2 ? 0.15 : 0.35;
    this.watcher = Math.random() < chance ? 'active' : 'none';
    if (this.watcher === 'active') this.placeWatcher();
  }

  private placeWatcher(): void {
    const stop = this.stops[this.idx]; if (!stop) return;
    if (!this.watcherModel) {
      const m = new CharacterModel(MODELS[Math.random() < 0.5 ? 'woman' : 'man']);
      m.applyLook(randomLook('worker', Math.random() < 0.5, () => Math.random()));
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.game.gfx.scene.add(m.object);
      this.watcherModel = m;
    }
    this.watcherModel.object.position.set(stop[0] + 2.2, 0, stop[1] + 2.2);
    this.watcherModel.object.rotation.y = Math.atan2(stop[0] - (stop[0] + 2.2), stop[1] - (stop[1] + 2.2));
    this.watcherModel.object.visible = true;
  }

  private stallWatcher(): void {
    if (this.phase !== 'run' || this.watcher !== 'active') return;
    this.watcher = 'stalled';
    if (this.watcherModel) this.watcherModel.object.visible = false;
    this.game.hud.toast('WATCHER STALLED', 'They looked away - swap now');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/positive_001.ogg', { volume: 0.5, position: this.game.player.position });
  }

  private doSwap(): void {
    if (this.phase !== 'run') return;
    const v = this.game.player.vehicle;
    if (!v || v.destroyed || this.game.dead) return;
    if (Math.abs(v.speed) > 3) { this.game.hud.toast('PLATE SWAP', 'Slow down first'); return; }
    if (this.watcher === 'active') { this.game.hud.toast('WATCHER', 'Stall them first'); return; }
    const plate = this.newPlate();
    v.userData.plate = plate;
    const clean = this.watcher === 'none' && Math.random() < 0.2;
    const pay = clean ? PAY.petty * 2 : PAY.petty;
    this.game.bus.emit('cash', { amount: pay, reason: 'plate swap pro' });
    this.game.hud.toast(clean ? 'CLEAN SWAP' : 'PLATES SWAPPED', `${plate} +${pay} dollars`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: v.position });
    this.idx++;
    if (this.idx >= STOPS) this.finish();
    else { this.watcher = 'none'; this.armWatcher(); }
  }

  private finish(): void {
    const w = this.wanted();
    this.game.bus.emit('cash', { amount: PAY.job, reason: 'plate swap pro round' });
    const shed = !!w && w.level > 0 && this.unseen();
    if (shed) w!.addHeat(-100);
    this.rounds++;
    this.game.bus.emit('mission', { kind: 'pass', id: 'plate-swap-pro' });
    this.game.hud.toast('ROUND COMPLETE', shed ? `+${PAY.job} dollars - one star gone` : `+${PAY.job} dollars (seen - no star shed)`);
    this.endRun(true, shed ? 'star shed' : 'done');
  }

  private endRun(ok: boolean, _why: string): void {
    if (this.phase !== 'run') return;
    this.phase = 'idle'; this.idx = 0; this.timeLeft = 0; this.watcher = 'none'; this.stops = [];
    if (!ok) this.game.bus.emit('mission', { kind: 'fail', id: 'plate-swap-pro' });
    this.ring.setVisible(false);
    if (this.watcherModel) this.watcherModel.object.visible = false;
  }

  private setHud(s: string): void {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private offer(o: Record<string, unknown>): void {
    const interact = (this.game as any).interact;
    if (interact && typeof interact.offer === 'function') interact.offer(o);
  }

  update(dt: number): void {
    const cam = this.game.gfx.camera.position;
    const nearFallback = (cam.x - FALLBACK[0]) ** 2 + (cam.z - FALLBACK[1]) ** 2 < 320 * 320;
    this.group.visible = nearFallback || this.phase === 'run';
    if (this.watcherModel && this.watcher === 'active' && this.phase === 'run'
      && (cam.x - this.game.player.position.x) ** 2 + (cam.z - this.game.player.position.z) ** 2 < 150 * 150) {
      this.watcherModel.update(dt);
    }
    // 1 Hz poll: day rollover + watcher giving up when the player drives off
    this.acc += dt;
    if (this.acc >= 1) {
      this.acc = 0;
      const h = this.game.gfx.timeOfDay;
      if (this.prevH >= 0 && this.prevH < 6 && h >= 6 && this.game.time - this.lastDay > 300) this.lastDay = this.game.time;
      this.prevH = h;
      if (this.phase === 'run' && this.watcher === 'active') {
        const stop = this.stops[this.idx];
        const v = this.game.player.vehicle;
        const pp = this.game.player.position;
        const away = stop && ((pp.x - stop[0]) ** 2 + (pp.z - stop[1]) ** 2 > WATCH_DIST * WATCH_DIST);
        if (away) {
          this.watcher = 'none';
          if (this.watcherModel) this.watcherModel.object.visible = false;
          this.wanted()?.addHeat(50);
          this.game.hud.toast('WATCHER SPOTTED YOU', 'Heat rose half a star');
        }
      }
    }
    const p = this.game.player;
    const w = this.wanted();
    if (this.phase === 'idle') {
      // Skip polling offers on foot or at 0 wanted - the round is a heat shed.
      if (this.game.dead || !p.vehicle || !w || w.level <= 0) { this.setHud(''); return; }
      const pp = p.position;
      let label = '';
      for (const [x, z] of [...KIOSKS, FALLBACK]) {
        if ((pp.x - x) ** 2 + (pp.z - z) ** 2 < OFFER_DIST * OFFER_DIST) {
          label = `Start plate round - 4 stops - ${ROUND_S} s`;
          this.offer({ id: 'plate-swap-pro-start', x, y: 1.3, z, r: OFFER_DIST, priority: 4, hold: 1, vehicleOk: true, label, act: () => this.startRound() });
          break;
        }
      }
      this.setHud(label ? `Wanted ${w.level} star${w.level === 1 ? '' : 's'} - plate round can shed one` : '');
      return;
    }
    // Running
    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.game.hud.toast('TOO SLOW', 'Plate round timed out'); this.endRun(false, 'timeout'); this.setHud(''); return; }
    const stop = this.stops[this.idx];
    if (!stop) { this.endRun(false, 'empty'); return; }
    this.blip.x = stop[0]; this.blip.z = stop[1];
    this.game.frameBlips.push(this.blip);
    this.ring.set(stop[0], 0.06, stop[1], 2.4 + Math.sin(this.game.time * 5) * 0.25);
    this.ring.setVisible(true);
    const pp = p.position;
    const inRange = (pp.x - stop[0]) ** 2 + (pp.z - stop[1]) ** 2 < OFFER_DIST * OFFER_DIST;
    if (inRange && !this.game.dead && p.vehicle) {
      if (this.watcher === 'active') {
        this.offer({ id: 'plate-swap-pro-stall', x: stop[0], y: 1.3, z: stop[1], r: OFFER_DIST, priority: 6, hold: 1, vehicleOk: true, label: 'Stall the watcher', act: () => this.stallWatcher() });
      } else {
        this.offer({ id: 'plate-swap-pro-swap', x: stop[0], y: 1.3, z: stop[1], r: OFFER_DIST, priority: 5, hold: 1, vehicleOk: true, label: `Swap plate ${this.idx + 1}/${STOPS} - ${PAY.petty} dollars`, act: () => this.doSwap() });
      }
    }
    this.setHud(`PLATES ${this.idx + 1}/${STOPS} - ${Math.ceil(this.timeLeft)}s${this.watcher === 'active' ? ' - WATCHER!' : ''}`);
  }

  debug() {
    return { active: this.phase === 'run', visible: this.group.visible, stops: this.idx, timeLeft: Math.max(0, Math.ceil(this.timeLeft)), rounds: this.rounds };
  }

  busy(): boolean { return this.phase === 'run'; }

  dispose(): void {
    this.disposed = true;
    this.phase = 'idle';
    this.ring.remove();
    if (this.watcherModel) this.game.gfx.scene.remove(this.watcherModel.object);
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.hud?.remove();
    this.hud = null;
    delete (this.game as any).plateSwapPro;
  }
}

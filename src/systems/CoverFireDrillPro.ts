/**
 * S839 - Cover Fire Drill Pro: hug the wall, peek and punish.
 * Old town plaza (-123, -123), 10:00-20:00. A 4-minute drill through 5 cover
 * walls in order: hold to work 1 s to take cover and fire each wall (+PAY.petty).
 * A flank (35% per wall) knocks you off cover - hold to work 1 s to re-snap
 * within 6 s or lose that wall. A clean peek (20%, or a real PlayerCover slide)
 * pays double. Clearing all 5 pays PAY.gig.
 * Builds on PlayerCover (game.feature('PlayerCover'): inCover / slides polled
 * with ?. - it has no public snap method, only the V toggle, so this drill
 * pins the player itself and never replaces the snap) and CoverDrillPro
 * (game.feature('CoverDrillPro') debug()?.active blocks a concurrent drill).
 * One blip, at most 2 peds, 1 Hz eligibility poll, skip in a vehicle.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = -123, CZ = -123;
const NEAR = 300;
const DRILL_SECONDS = 240;
const WALL_R = 3.5;
const FLANK_WINDOW = 6;
const FLANK_CHANCE = 0.35;
const PEEK_CHANCE = 0.2;
const OPEN_H = 10, CLOSE_H = 20;
// Walls in order, ending on the show spot (-123, -123).
const WALLS: readonly [number, number][] = [
  [-133, -133], [-113, -133], [-113, -113], [-133, -113], [-123, -123],
];

export class CoverFireDrillPro implements System {
  static anchor = { x: CX, z: CZ, r: 55 };
  private group = new THREE.Group();
  private startRing!: InstHandle;
  private wallRing!: InstHandle;
  private wallBeam!: InstHandle;
  private blip: Blip = { x: CX, z: CZ, color: '#ff9f43', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private running = false;
  private phase: 'approach' | 'flanked' = 'approach';
  private index = 0;
  private timeLeft = 0;
  private flankT = 0;
  private cleared = 0;
  private drills = 0;
  private slideBase = 0;
  private peeked = false;
  private acc = 0;
  private coach: CharacterModel | null = null;
  private flankPed: CharacterModel | null = null;

  constructor(private game: Game) {
    (game as any).coverFireDrillPro = this;
    this.group.name = 'cover-fire-drill-pro';
    this.game.gfx.scene.add(this.group);
    this.buildDressing();
    this.startRing = inst.add('ring', { x: CX, y: 0.06, z: CZ + 4, scale: 3, color: 0xff9f43, owner: this.group });
    this.wallRing = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 2, color: 0xff9f43, owner: this.group, visible: false });
    this.wallBeam = inst.add('beam', { x: CX, y: 0, z: CZ, sx: 0.5, sy: 7, sz: 0.5, color: 0xff9f43, owner: this.group, visible: false });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd9b0;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.endDrill(false, 'Down in the drill - drill over'); });
    try {
      const phone = (this.game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'cover-fire-drill-pro', name: 'COVER FIRE', glyph: 'F', bg: '#7a3c0d',
        rows: () => [
          { t: 'Cover Fire Drill Pro', s: this.running ? `Wall ${this.index + 1}/5 - ${Math.ceil(this.timeLeft)}s left` : '10:00-20:00, 5 walls, flanked 35% of the time', c: '#ff9f43' },
          { t: 'Start drill', s: this.running ? 'Drill live' : `Plaza at -123, -123 - finish pays ${PAY.gig} dollars`, act: () => this.startDrill() },
        ],
      });
    } catch { /* phone optional */ }
  }

  private coverApi(): { inCover?: boolean; slides?: number } | undefined {
    return (this.game.feature<any>('PlayerCover') ?? (this.game as any).cover ?? undefined) as any;
  }
  private drillApi(): { debug?: () => { active?: boolean } } | undefined {
    return this.game.feature<any>('CoverDrillPro') ?? undefined;
  }
  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= OPEN_H && h < CLOSE_H; }
  private wallPos(i: number) { const w = WALLS[i] ?? WALLS[0]; return { x: w[0], z: w[1] }; }

  private buildDressing() {
    const walls: THREE.BufferGeometry[] = [];
    const crates: THREE.BufferGeometry[] = [];
    const add = (list: THREE.BufferGeometry[], x: number, y: number, z: number, w: number, h: number, d: number, ry = 0) => {
      const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
      if (ry) g.rotateY(ry);
      g.translate(x, y, z); list.push(g);
    };
    for (const [x, z] of WALLS) {
      add(walls, x, 1.1, z, 5.4, 2.2, 0.7);
      add(crates, x - 1.6, 0.6, z + 1.6, 1.8, 1.2, 1.8, 0.2);
      add(crates, x + 1.7, 0.6, z + 1.5, 1.6, 1.2, 1.6, -0.15);
    }
    add(walls, CX, 1.1, CZ + 6, 4.4, 2.2, 0.7);
    const mk = (parts: THREE.BufferGeometry[], mat: THREE.Material, name: string) => {
      const geo = mergeGeometries(parts, false);
      parts.forEach((g) => g.dispose());
      if (!geo) return;
      const mesh = new THREE.Mesh(geo, mat);
      mesh.name = name; mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    };
    mk(walls, mats.std({ color: 0x6b7f8c, roughness: 0.75, metalness: 0.25 }), 'cfd-walls');
    mk(crates, mats.std({ color: 0x8a6a38, roughness: 0.85 }), 'cfd-crates');
  }

  private spawnCoach() {
    if (this.coach) return;
    const m = new CharacterModel(MODELS.man);
    try { m.applyLook(randomLook('worker', false, () => 0.41)); } catch { /* default look */ }
    m.object.position.set(CX, 0, CZ + 8);
    m.object.rotation.y = Math.PI;
    this.group.add(m.object);
    m.whenReady.then(() => { try { m.play('idle', 0); } catch { /* optional */ } }).catch(() => {});
    this.coach = m;
  }
  private spawnFlankPed(x: number, z: number) {
    if (this.flankPed) { this.flankPed.object.position.set(x, 0, z); this.flankPed.object.rotation.y = Math.PI; return; }
    const m = new CharacterModel(MODELS.woman);
    try { m.applyLook(randomLook('gang', true, () => 0.77)); } catch { /* default look */ }
    m.object.position.set(x, 0, z);
    m.object.rotation.y = Math.PI;
    this.group.add(m.object);
    m.whenReady.then(() => { try { m.play('idle', 0); } catch { /* optional */ } }).catch(() => {});
    this.flankPed = m;
  }
  private dropFlankPed() {
    if (this.flankPed) { this.group.remove(this.flankPed.object); this.flankPed = null; }
  }

  private startDrill() {
    if (this.disposed || this.running || this.game.dead || this.game.player.vehicle) return;
    if (!this.open()) { this.game.hud.toast('COVER FIRE DRILL', `Open ${OPEN_H}:00-${CLOSE_H}:00 - come back in daylight`); return; }
    if (this.drillApi()?.debug?.()?.active) { this.game.hud.toast('COVER DRILL BUSY', 'The other cover drill is running - finish that first'); return; }
    const p = this.game.player.position;
    if (Math.hypot(p.x - CX, p.z - CZ) > 7) { this.game.hud.toast('COVER FIRE DRILL', 'Go to the plaza first'); return; }
    this.running = true; this.phase = 'approach'; this.index = 0; this.timeLeft = DRILL_SECONDS; this.cleared = 0;
    this.spawnCoach();
    this.game.bus.emit('mission', { kind: 'start', id: 'cover-fire-drill-pro', text: 'Hug 5 walls and fire - peek for double pay' });
    this.game.hud.toast('COVER FIRE DRILL', `5 walls in ${DRILL_SECONDS / 60} minutes - each ${PAY.petty} dollars, finish pays ${PAY.gig} dollars`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/select_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    this.showWall();
  }

  private showWall() {
    const w = this.wallPos(this.index);
    this.wallRing.set(w.x, 0.06, w.z, 2); this.wallRing.setVisible(true);
    this.wallBeam.set(w.x, 0, w.z, 1); this.wallBeam.setVisible(true);
    this.blip.x = w.x; this.blip.z = w.z; this.blip.color = '#ff9f43'; this.blip.size = 9;
    this.slideBase = this.coverApi()?.slides ?? 0;
    this.peeked = false;
  }

  private pinToWall(w: { x: number; z: number }) {
    const p = this.game.player;
    // Respect a real PlayerCover snap: never un-pin a player already in cover.
    if (this.coverApi()?.inCover) { p.crouch = true; return; }
    p.teleport(new THREE.Vector3(w.x, p.position.y, w.z + 1.4));
    p.velocity.set(0, 0, 0);
    p.crouch = true;
    p.facing = Math.PI; // face the wall (north)
  }

  private fireWall() {
    if (!this.running || this.phase !== 'approach') return;
    const w = this.wallPos(this.index);
    this.pinToWall(w);
    const rolled = Math.random() < PEEK_CHANCE;
    const peek = rolled || this.peeked;
    const pay = peek ? PAY.petty * 2 : PAY.petty;
    this.game.bus.emit('cash', { amount: pay, reason: 'cover fire drill wall' });
    if (peek) this.game.hud.toast(`CLEAN PEEK AT WALL ${this.index + 1}/5`, `Double pay +${pay} dollars`);
    else this.game.hud.toast(`COVER FIRED ${this.index + 1}/5`, `+${pay} dollars`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/success_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    if (Math.random() < FLANK_CHANCE) {
      this.phase = 'flanked'; this.flankT = FLANK_WINDOW;
      // Flank pushes the player off cover.
      const p = this.game.player;
      p.crouch = false;
      p.teleport(new THREE.Vector3(w.x + 4, p.position.y, w.z + 4.5));
      p.velocity.set(0, 0, 0);
      this.spawnFlankPed(w.x - 4, w.z + 3);
      this.game.hud.toast('FLANKED!', 'You were knocked off cover - re-snap before time runs out');
      try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    } else {
      this.cleared++;
      this.advance();
    }
  }

  private reSnap() {
    if (!this.running || this.phase !== 'flanked') return;
    const w = this.wallPos(this.index);
    this.pinToWall(w);
    this.dropFlankPed();
    this.cleared++;
    this.game.hud.toast(`RE-SNAPPED ${this.index + 1}/5`, 'Back in cover - wall cleared');
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    this.advance();
  }

  private loseWall() {
    this.dropFlankPed();
    this.game.hud.toast(`WALL ${this.index + 1}/5 LOST`, 'Too slow to re-snap - next wall');
    this.advance();
  }

  private advance() {
    this.phase = 'approach'; this.index++;
    if (this.index >= WALLS.length) this.finishDrill();
    else this.showWall();
  }

  private finishDrill() {
    if (this.cleared >= WALLS.length) {
      this.drills++;
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'cover fire drill complete' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'cover-fire-drill-pro', text: `All 5 walls cleared - +${PAY.gig} dollars` });
      this.game.hud.toast('DRILL COMPLETE!', `All 5 walls - +${PAY.gig} dollars (drills ${this.drills})`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'cover-fire-drill-pro', text: `Cleared ${this.cleared} of 5 walls - no score payout` });
      this.game.hud.toast('DRILL OVER', `Cleared ${this.cleared} of 5 walls - re-snap through every flank for the score pay`);
    }
    this.endDrill(true);
  }

  private endDrill(ok = false, why = '') {
    if (!this.running) return;
    this.running = false; this.phase = 'approach';
    this.wallRing.setVisible(false); this.wallBeam.setVisible(false);
    this.dropFlankPed();
    this.setHud('');
    if (!ok && why) this.game.hud.toast('DRILL OVER', why);
  }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const camNear = Math.hypot(cam.x - CX, cam.z - CZ) < NEAR;
    this.group.visible = camNear || this.running;
    if (!camNear && !this.running) { this.startRing.setVisible(false); return; }
    // 1 Hz eligibility poll: hours, vehicle, death.
    this.acc += dt;
    if (this.acc >= 1) {
      this.acc = 0;
      if (this.running && (!this.open() || this.game.player.vehicle || this.game.dead)) {
        this.endDrill(false, this.game.player.vehicle ? 'Got in a vehicle - drill over' : this.game.dead ? 'Down in the drill - drill over' : 'The drill closed for the night');
        return;
      }
    }
    if (!this.running) {
      this.startRing.set(CX, 0.06, CZ + 4, 3 + Math.sin(this.game.time * 3) * 0.3);
      this.startRing.setVisible(camNear);
      this.blip.x = CX; this.blip.z = CZ; this.blip.color = '#ff9f43'; this.blip.size = 8;
      if (camNear) this.game.frameBlips.push(this.blip);
      const p = this.game.player.position;
      if (!this.game.dead && !this.game.player.vehicle && this.open()
        && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 49) {
        (this.game as any).interact?.offer({
          id: 'cover-fire-drill-pro-plaza', x: CX, y: 1, z: CZ, r: 4.5, priority: 4,
          label: `Start cover fire drill - 5 walls, finish pays ${PAY.gig} dollars`,
          act: () => this.startDrill(),
        });
      }
      this.setHud(this.open()
        ? `COVER FIRE DRILL - 5 walls, ${DRILL_SECONDS / 60} minutes, peek for double pay - drills ${this.drills}`
        : `COVER FIRE DRILL - open ${OPEN_H}:00-${CLOSE_H}:00, 5 walls at the plaza`);
      return;
    }
    this.timeLeft -= dt;
    if (this.timeLeft <= 0) {
      this.game.bus.emit('mission', { kind: 'fail', id: 'cover-fire-drill-pro', text: `Time up on wall ${this.index + 1}/5` });
      this.game.hud.toast('TIME UP', `Out of time on wall ${this.index + 1} of 5`);
      this.endDrill(false);
      return;
    }
    const cov = this.coverApi();
    if (cov && typeof cov.slides === 'number' && cov.slides > this.slideBase) this.peeked = true;
    const w = this.wallPos(this.index);
    this.wallRing.set(w.x, 0.06, w.z, 2 + Math.sin(this.game.time * 5) * 0.35);
    this.blip.x = w.x; this.blip.z = w.z;
    this.game.frameBlips.push(this.blip);
    const p = this.game.player.position;
    const nearWall = !this.game.dead && !this.game.player.vehicle
      && (p.x - w.x) ** 2 + (p.z - w.z) ** 2 < WALL_R * WALL_R;
    if (this.phase === 'approach' && nearWall) {
      (this.game as any).interact?.offer({
        id: 'cover-fire-drill-pro-fire', x: w.x, y: 1, z: w.z, r: WALL_R, priority: 5, hold: 1,
        label: `Take cover and fire wall ${this.index + 1}/5 - hold to work, +${PAY.petty} dollars (clean peek pays double)`,
        act: () => this.fireWall(),
      });
    }
    if (this.phase === 'flanked') {
      this.flankT -= dt;
      if (this.flankT <= 0) { this.loseWall(); return; }
      if (nearWall) {
        (this.game as any).interact?.offer({
          id: 'cover-fire-drill-pro-resnap', x: w.x, y: 1, z: w.z, r: WALL_R, priority: 6, hold: 1,
          label: `Re-snap to wall ${this.index + 1}/5 - hold to work, ${Math.ceil(this.flankT)}s left`,
          act: () => this.reSnap(),
        });
      }
    }
    const mins = Math.floor(this.timeLeft / 60), secs = Math.floor(this.timeLeft % 60);
    this.setHud(`WALL ${this.index + 1}/5${this.phase === 'flanked' ? ` - FLANKED, RE-SNAP IN ${Math.ceil(this.flankT)}s` : cov?.inCover ? ' - IN COVER' : ' - GET TO THE MARKER'} - ${mins}:${String(secs).padStart(2, '0')} left - ${Math.round(Math.hypot(p.x - w.x, p.z - w.z))}m - cleared ${this.cleared}/5 - finish pays ${PAY.gig} dollars`);
  }

  busy(): boolean { return this.running; }

  debug() {
    return {
      active: this.running, visible: this.group.visible, running: this.running,
      phase: this.phase, index: this.index, cleared: this.cleared,
      timeLeft: Math.max(0, Math.round(this.timeLeft * 10) / 10),
      flankT: Math.max(0, Math.round(this.flankT * 10) / 10),
      drills: this.drills, plazaX: CX, plazaZ: CZ, open: this.open(),
    };
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  dispose() {
    this.disposed = true;
    this.running = false;
    if (this.coach) { this.group.remove(this.coach.object); this.coach = null; }
    this.dropFlankPed();
    try { this.startRing.remove(); this.wallRing.remove(); this.wallBeam.remove(); } catch { /* already gone */ }
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).coverFireDrillPro;
  }
}

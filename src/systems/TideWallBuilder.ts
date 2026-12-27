import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';

// Tide Wall Builder: a 5-section sand wall on a spit off the south-west
// coast (-670, 880), open 10:00-18:00 on foot. Each wave grades the wall:
// it floods any section shorter than the wave number, then eats the lowest
// section first - so you raise the LOW section, not the tall one. Hold all
// 5 sections through 4 waves in 4 minutes for PAY.gig. A flooded section
// costs 10 s, a storm surge costs 10 s. Raising is one tap offer, waves
// come hands-free. Weather (storm wind) drives surges; rain makes waves
// bite a touch sooner.
const CX = -670, CZ = 880;          // stall / show-spot centre
const WALL_Z = 868;                 // waterline: wall line, 12 m north of the stall
const NEAR = 300;
const OPEN_H = 10, CLOSE_H = 18;
const RUN_TIME = 240;
const WAVES = 4;
const FIRST_WAVE = 45, WAVE_GAP = 55;
const MAX_H = 4, STEP_H = 0.55;
const SEC_X = [-682, -676, -670, -664, -658];
const DEMO_H = [2, 1, 3, 1, 2];
const _m = new THREE.Matrix4();
const _c = new THREE.Color();

export class TideWallBuilder implements System {
  static anchor = { x: CX, z: CZ, r: 150 };
  private group = new THREE.Group();
  private disposed = false;
  private base = 0.35; // sand-spit top; heightAt here is seabed, so clamp up
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 9 };
  private wall!: InstBatch;
  private lowRing: InstHandle | null = null;
  private foam: InstHandle | null = null;
  private wave!: THREE.Mesh;
  private waveMat = mats.uniqueBasic({ color: 0x35c8e8, transparent: true, opacity: 0.5, depthWrite: false, side: THREE.DoubleSide });
  private geos: THREE.BufferGeometry[] = [];
  private active = false;
  private runT = 0;
  private heights = [...DEMO_H];
  private shown: number[] = [-1, -1, -1, -1, -1];
  private waves = 0;
  private waveIn = FIRST_WAVE;
  private surgeAcc = 0;
  private recedeT = 0;
  private hz = 0; // 1 Hz accumulator
  private wind = 0;
  private wins = 0;

  constructor(private game: Game) {
    (game as any).tideWallBuilder = this;
    this.group.name = 'tide-wall-builder';
    this.game.gfx.scene.add(this.group);
    try {
      const y = this.game.city?.heightAt?.(CX, CZ);
      if (typeof y === 'number' && Number.isFinite(y) && y > 0.2) this.base = y;
    } catch { /* sand-spit fallback */ }
    this.buildSpit();
    this.buildDressing();
    this.buildWave();
    this.wall = inst.batch('box', 5, { owner: this.group });
    this.lowRing = inst.add('ring', { x: SEC_X[0], y: this.base + 0.06, z: WALL_Z, scale: 2.6, color: 0xffc833, owner: this.group });
    this.foam = inst.add('ringThin', { x: CX, y: this.base + 0.05, z: WALL_Z - 5, scale: 16, color: 0x7fe8ff, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    try { this.game.hud?.region?.('bc').appendChild(this.hud); } catch { /* hud optional */ }
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.stop(); });
    this.refreshWall();
  }

  private open(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= OPEN_H && h < CLOSE_H;
  }

  private box(w: number, h: number, d: number, x: number, y: number, z: number, ry = 0): THREE.BufferGeometry {
    const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
    if (ry) { g.rotateY(ry); }
    g.translate(x, y, z);
    this.geos.push(g);
    return g;
  }

  private merge(parts: THREE.BufferGeometry[], mat: THREE.Material) {
    const geo = mergeGeometries(parts, false);
    if (!geo) return;
    this.geos.push(geo);
    const mesh = new THREE.Mesh(geo, mat);
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
  }

  private buildSpit() {
    // A raised sand spit in the shallows: flat top at this.base, wet edge
    // toward the waterline, a few rocks. Merged into 2 meshes.
    const sand: THREE.BufferGeometry[] = [];
    sand.push(this.box(38, 0.7, 38, CX, this.base - 0.35, CZ));
    sand.push(this.box(38, 0.3, 4, CX, this.base - 0.12, WALL_Z - 3.2)); // wet shore strip
    sand.push(this.box(30, 0.22, 3, CX, this.base + 0.05, CZ + 15, 0.03)); // dune lip
    this.merge(sand, mats.std({ color: 0xd9c08a, roughness: 1 }));
    const rock: THREE.BufferGeometry[] = [];
    rock.push(this.box(1.6, 1.1, 1.4, CX - 14, this.base + 0.45, CZ - 12, 0.5));
    rock.push(this.box(1.1, 0.8, 1.2, CX + 13, this.base + 0.3, CZ - 10, 0.2));
    rock.push(this.box(2.2, 0.5, 1.6, CX + 15, this.base + 0.2, CZ + 13, -0.4));
    this.merge(rock, mats.std({ color: 0x8a8f96, roughness: 0.95 }));
  }

  private buildDressing() {
    props.add(this.group, 'stall', { x: -676, y: this.base, z: 884, rotY: Math.PI / 2, text: 'TIDE WALL', color: 0x35c8e8 });
    props.add(this.group, 'tent', { x: -664, y: this.base, z: 884, rotY: -0.2, color: 0xffc833 });
    props.add(this.group, 'neon', { x: -658, y: this.base + 1.4, z: 880, rotY: -Math.PI / 2, text: 'TIDE', color: 0x35e0ff });
    props.add(this.group, 'lamp', { x: -672, y: this.base, z: 872 });
    props.add(this.group, 'crates', { x: -680, y: this.base, z: 888, rotY: 0.4 });
    props.add(this.group, 'bench', { x: -660, y: this.base, z: 888, rotY: Math.PI });
  }

  private buildWave() {
    const geo = new THREE.PlaneGeometry(34, 7).rotateX(-Math.PI / 2);
    this.geos.push(geo);
    this.wave = new THREE.Mesh(geo, this.waveMat);
    this.wave.castShadow = false;
    this.wave.position.set(CX, this.base + 0.4, WALL_Z - 26);
    this.wave.userData.noBatch = true;
    this.group.add(this.wave);
  }

  start() {
    if (this.active || this.disposed || this.game.dead) return;
    if (!this.open()) { this.game.hud?.toast('TIDE WALL CLOSED', `Open ${OPEN_H}:00-${CLOSE_H}:00`); return; }
    this.active = true;
    this.runT = RUN_TIME;
    this.waves = 0;
    this.waveIn = FIRST_WAVE;
    this.surgeAcc = 0;
    this.recedeT = 0;
    this.heights = [1, 1, 2, 1, 1]; // one tall section: the trap - do not raise it
    this.game.bus.emit('mission', { kind: 'start', id: 'tide-wall-builder', text: 'Hold the wall through 4 waves' });
    this.game.hud?.toast('TIDE WALL', `Raise the LOW section before each wave - ${PAY.gig} dollars for 4 waves`);
    this.refreshWall();
  }

  stop() {
    if (!this.active) return;
    this.active = false;
    this.recedeT = 0;
    this.heights = [...DEMO_H];
    this.setHud('');
    this.refreshWall();
  }

  private finish(win: boolean) {
    if (win) {
      this.wins++;
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'tide wall builder' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'tide-wall-builder' });
      this.game.hud?.toast('WALL HOLDS!', `+${PAY.gig} dollars - the sea gives up for today`);
      try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) }); } catch { /* optional */ }
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'tide-wall-builder' });
      this.game.hud?.toast('WALL DOWN', `${this.waves} of ${WAVES} waves held`);
    }
    this.stop();
  }

  private penalty(big: string, small: string) {
    this.runT = Math.max(0, this.runT - 10);
    this.game.hud?.toast(big, `${small} -10 s`);
  }

  private lowestIndex(): number {
    let best = 0;
    for (let i = 1; i < 5; i++) if (this.heights[i] < this.heights[best]) best = i;
    return best;
  }

  private raiseLowest() {
    if (!this.active) return;
    const i = this.lowestIndex();
    if (this.heights[i] >= MAX_H) { this.game.hud?.toast('LOW SECTION IS MAX', 'Raise another section next wave'); return; }
    this.heights[i]++;
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.35, position: new THREE.Vector3(SEC_X[i], 1, WALL_Z) }); } catch { /* optional */ }
    this.refreshWall();
  }

  private resolveWave() {
    const need = this.waves + 1;
    let flooded = 0;
    for (let i = 0; i < 5; i++) if (this.heights[i] < need) { this.heights[i] = 0; flooded++; }
    this.waves++;
    this.recedeT = 1.4;
    if (flooded > 0) {
      if (this.waves >= WAVES) { this.refreshWall(); this.finish(false); return; }
      this.penalty('SECTION FLOODED', `${flooded} section${flooded > 1 ? 's' : ''} under wave ${this.waves} - rebuilt from 0`);
      this.waveIn = WAVE_GAP;
      this.refreshWall();
      return;
    }
    if (this.waves >= WAVES) { this.refreshWall(); this.finish(true); return; }
    // The wave eats the lowest section first.
    const i = this.lowestIndex();
    this.heights[i] = Math.max(0, this.heights[i] - 1);
    this.game.hud?.toast(`WAVE ${this.waves} SURVIVED`, `It ate section ${i + 1} - raise the low one before wave ${this.waves + 1}`);
    this.waveIn = WAVE_GAP;
    this.refreshWall();
  }

  private resolveSurge() {
    const i = this.lowestIndex();
    this.heights[i] = Math.max(0, this.heights[i] - 1);
    this.penalty('WAVE SURGE', `Storm wind shoved section ${i + 1} down`);
    this.refreshWall();
  }

  // 1 Hz: wave countdown, surge check, weather read.
  private tick1Hz() {
    let w: any = null;
    try { w = (this.game as any).weather; } catch { /* no weather */ }
    if (w) {
      if (w.wind && typeof w.wind.x === 'number') this.wind = Math.hypot(w.wind.x, w.wind.z);
      else if (typeof w.cur?.wind === 'number') this.wind = w.cur.wind * 9;
    } else this.wind = 0;
    this.blip.color = this.wind > 6.5 ? '#ff7a4d' : '#ffd23f';
    if (!this.active) return;
    this.surgeAcc++;
    if (this.wind > 6.5 && this.surgeAcc >= 30) { this.surgeAcc = 0; this.resolveSurge(); return; }
    this.waveIn--;
    if (this.waveIn <= 0) this.resolveWave();
  }

  private refreshWall() {
    let changed = false;
    for (let i = 0; i < 5; i++) if (this.shown[i] !== this.heights[i]) { changed = true; break; }
    if (!changed) return;
    for (let i = 0; i < 5; i++) {
      const h = Math.max(0.12, this.heights[i] * STEP_H);
      _m.makeScale(3.2, h, 1.3);
      _m.setPosition(SEC_X[i], this.base + h / 2, WALL_Z);
      this.wall.setMatrixAt(i, _m);
      const col = this.heights[i] === 0 ? 0xff5544 : this.heights[i] <= 1 ? 0xffc833 : this.heights[i] >= 3 ? 0x35c8e8 : 0x3cdc5a;
      this.wall.setColorAt(i, _c.setHex(col));
      this.shown[i] = this.heights[i];
    }
    const li = this.lowestIndex();
    this.lowRing?.set(SEC_X[li], this.base + 0.06, WALL_Z, 2.6);
    this.lowRing?.setColor(this.active ? 0xffc833 : 0x888888);
  }

  private offer() {
    const p = this.game.player.position;
    if (this.game.player.vehicle || this.game.dead) return;
    const nearStall = (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 49;
    const nearWall = Math.abs(p.z - WALL_Z) < 9 && p.x > -690 && p.x < -650;
    if (!this.active) {
      if (nearStall) (this.game as any).interact?.offer({
        id: 'tide-wall-start', x: CX, y: 1, z: CZ, r: 4, priority: 3,
        label: this.open() ? `Build the tide wall - 4 waves, ${PAY.gig} dollars` : `Tide wall opens ${OPEN_H}:00`,
        act: () => this.start(),
      });
      return;
    }
    if (nearWall) {
      const li = this.lowestIndex();
      (this.game as any).interact?.offer({
        id: 'tide-wall-raise', x: SEC_X[li], y: 1, z: WALL_Z, r: 4, priority: 4,
        label: `Raise low section ${li + 1} (${this.heights[li]}/${MAX_H})`,
        act: () => this.raiseLowest(),
      });
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const near = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { this.setHud(''); return; }
    this.hz += d;
    if (this.hz >= 1) { this.hz = 0; this.tick1Hz(); }
    // Wave mesh: approach in the last 6 s, then recede after a hit.
    if (this.recedeT > 0) {
      this.recedeT -= d;
      this.wave.position.z = WALL_Z + 4 - (1.4 - Math.max(0, this.recedeT)) * 6;
      this.waveMat.opacity = 0.45;
    } else if (this.active && this.waveIn <= 6) {
      const t = 1 - Math.max(0, this.waveIn) / 6;
      this.wave.position.z = WALL_Z - 26 + t * 26;
      this.waveMat.opacity = 0.55 + t * 0.35;
    } else {
      this.wave.position.z = WALL_Z - 26 + Math.sin(this.game.time * 0.9) * 1.5;
      this.waveMat.opacity = 0.45 + Math.sin(this.game.time * 1.7) * 0.07;
    }
    this.wave.position.y = this.base + 0.4 + Math.sin(this.game.time * 2.1) * 0.08;
    this.foam?.set(CX, this.base + 0.05, WALL_Z - 5 + Math.sin(this.game.time * 1.3) * 1.2, 16);
    this.foam?.setColor(this.active && this.waveIn <= 6 ? 0xff5544 : 0x7fe8ff);
    this.lowRing?.setVisible(this.active || this.heights.some((h) => h <= 1));
    this.game.frameBlips.push(this.blip);
    const p = this.game.player.position;
    if (!this.active) {
      const nearStall = (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 64;
      this.setHud(nearStall ? (this.open() ? 'TIDE WALL - raise the low section before each wave' : `TIDE WALL - opens ${OPEN_H}:00`) : '');
      this.offer();
      return;
    }
    if (!this.open()) { this.stop(); return; }
    this.runT -= d;
    if (this.runT <= 0) { this.finish(false); return; }
    const li = this.lowestIndex();
    this.setHud(`WALL ${this.heights.join('-')} LOW ${li + 1} - wave ${this.waves + 1} in ${Math.max(0, Math.ceil(this.waveIn))}s - ${Math.ceil(this.runT)}s`);
    this.offer();
  }

  busy(): boolean { return this.active; }

  debug() {
    return {
      active: this.active, visible: this.group.visible, waves: this.waves, goal: WAVES,
      heights: [...this.heights], timeLeft: Math.max(0, Math.round(this.runT)),
      waveIn: this.active ? Math.max(0, Math.ceil(this.waveIn)) : 0,
      open: this.open(), wind: Math.round(this.wind * 10) / 10, wins: this.wins, x: CX, z: CZ,
    };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.setHud('');
    this.game.gfx.scene.remove(this.group);
    for (const g of this.geos) g.dispose();
    this.waveMat.dispose();
    this.wall?.dispose();
    this.lowRing?.remove(); this.foam?.remove();
    this.hud?.remove();
    delete (this.game as any).tideWallBuilder;
  }
}

import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';

const CX = 176, CZ = -348;
const NEAR = 300;
// Rest front: one SWEEP sign + 2.5 m ring at the sweep bay (176, -340), on the x=164 pavement.
const START_X = 176, START_Z = -340;
const SHIFT_LEN = 180;
const CLEAN_KMH = 12, SCATTER_KMH = 20;
const PILES: [number, number][] = [[176, -348], [176, -332], [176, -316], [176, -300], [176, -284]];
const CHUNKS_PER_PILE = 5;
const LITTER_COLORS = [0x8a5a3a, 0xd8d2c0, 0x3a6b4a, 0x2f6fd8, 0xd8b13a, 0x7a4a8a];

const _m = new THREE.Matrix4();
const _col = new THREE.Color();

interface Pile { x: number; z: number; state: 0 | 1 | 2; ring: InstHandle; lastScatter: number; }

export class StreetSweeper implements System {
  static anchor = { x: CX, z: CZ, r: 140 };
  private group = new THREE.Group();
  private disposed = false;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private piles: Pile[] = [];
  private litter!: InstBatch;
  private startRing!: InstHandle;
  private blip: Blip = { x: START_X, z: START_Z, color: '#ffd23f', size: 9 };
  private sweeper: Vehicle | null = null;
  private fallback: THREE.Group | null = null;
  private brush: THREE.Group | null = null;
  private fallbackGeos: THREE.BufferGeometry[] = [];
  private active = false;
  private timeLeft = 0;
  private cleaned = 0;
  private scatters = 0;
  private speedKmh = 0;
  private acc = 0;
  private lastHudKey = '';

  constructor(private game: Game) {
    (game as any).streetSweeper = this;
    this.group.name = 'street-sweeper';
    this.game.gfx.scene.add(this.group);
    this.buildSign();
    this.buildPiles();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.endShift(false, 'wiped out'); });
  }

  private open(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= 6 && h < 12;
  }

  private buildSign() {
    // At rest: only the SWEEP sign (offset 1.8 m east of the ring so the bay stays walkable).
    props.add(this.group, 'sign', { x: START_X + 1.8, z: START_Z, rotY: Math.PI / 2, text: 'SWEEP', color: 0xf2c21b });
  }

  private setRunVisible(v: boolean) {
    this.litter.visible = v;
    for (const p of this.piles) p.ring.setVisible(v); // startRing stays visible at rest and during a run
  }

  private spawnSweeper() {
    if (this.sweeper || this.fallback) return;
    const spawn = (this.game as any).spawnVehicle;
    if (typeof spawn === 'function' && 'garbage-truck' in VEHICLE_SPECS) {
      try {
        this.sweeper = spawn.call(this.game, 'garbage-truck', new THREE.Vector3(START_X, 0.9, START_Z), 0, 0xf2c21b);
        if (this.sweeper) { this.sweeper.input.handbrake = true; this.attachBrush(this.sweeper); return; }
      } catch { this.sweeper = null; }
    }
    this.buildFallbackSweeper();
  }

  private attachBrush(v: Vehicle) {
    const brush = new THREE.Group();
    brush.position.set(0, 0.45, 3.4);
    const drumGeo = new THREE.CylinderGeometry(0.5, 0.5, 1.5, 10);
    drumGeo.rotateZ(Math.PI / 2);
    const drum = new THREE.Mesh(drumGeo, mats.std({ color: 0x9aa3ad, metalness: 0.7, roughness: 0.35 }));
    drum.castShadow = false;
    brush.add(drum);
    for (let i = 0; i < 3; i++) {
      const spoke = new THREE.Mesh(new THREE.BoxGeometry(0.08, 1.05, 0.08), mats.std({ color: 0xf2c21b, roughness: 0.6 }));
      spoke.rotation.x = (i * Math.PI * 2) / 3;
      spoke.castShadow = false;
      brush.add(spoke);
    }
    v.mesh.add(brush);
    this.brush = brush;
  }

  private buildFallbackSweeper() {
    const parts: THREE.BufferGeometry[] = [];
    const yellow: THREE.BufferGeometry[] = [];
    const dark: THREE.BufferGeometry[] = [];
    const push = (list: THREE.BufferGeometry[], w: number, h: number, d: number, x: number, y: number, z: number) => {
      const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
      g.translate(x, y, z);
      list.push(g);
    };
    push(yellow, 1.9, 1.3, 4.6, 0, 1.05, 0);
    push(yellow, 1.7, 1.15, 1.5, 0, 2.25, 1.55);
    push(dark, 1.8, 0.5, 0.3, 0, 0.45, 2.45);
    push(dark, 1.6, 0.4, 0.15, 0, 2.25, 2.28);
    for (const [wx, wz] of [[-0.95, 1.5], [0.95, 1.5], [-0.95, -1.5], [0.95, -1.5]] as const) {
      const wheel = new THREE.CylinderGeometry(0.42, 0.42, 0.3, 12).rotateZ(Math.PI / 2).toNonIndexed();
      wheel.translate(wx, 0.42, wz);
      dark.push(wheel);
    }
    const mk = (list: THREE.BufferGeometry[], mat: THREE.Material) => {
      const geo = mergeGeometries(list, false);
      list.forEach((g) => g.dispose());
      if (!geo) return;
      this.fallbackGeos.push(geo);
      const mesh = new THREE.Mesh(geo, mat);
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.fallback!.add(mesh);
    };
    this.fallback = new THREE.Group();
    this.fallback.position.set(START_X, 0, START_Z);
    this.fallback.userData.hero = true;
    mk(yellow, mats.std({ color: 0xf2c21b, roughness: 0.5, metalness: 0.3 }));
    mk(dark, mats.std({ color: 0x23262b, roughness: 0.8 }));
    this.group.add(this.fallback);
  }

  private buildPiles() {
    this.litter = inst.batch('box', PILES.length * CHUNKS_PER_PILE, { owner: this.group, base: new THREE.Matrix4().makeScale(0.42, 0.2, 0.42) });
    this.startRing = inst.add('ring', { x: START_X, y: 0.06, z: START_Z, scale: 2.5, color: 0xffd23f, owner: this.group });
    for (let i = 0; i < PILES.length; i++) {
      const [x, z] = PILES[i];
      const ring = inst.add('ring', { x, y: 0.06, z, scale: 2.6, color: 0xffd23f, owner: this.group });
      this.piles.push({ x, z, state: 0, ring, lastScatter: -99 });
      this.layoutPile(i, false);
    }
    this.setRunVisible(false);
  }

  private layoutPile(pi: number, scattered: boolean) {
    const p = this.piles[pi];
    for (let k = 0; k < CHUNKS_PER_PILE; k++) {
      const i = pi * CHUNKS_PER_PILE + k;
      const ox = ((pi * 37 + k * 53) % 100) / 100 - 0.5;
      const oz = ((pi * 19 + k * 71) % 100) / 100 - 0.5;
      const s = scattered ? 2.2 : 1;
      const x = p.x + ox * 3.4 * s, z = p.z + oz * 2.6 * s;
      _m.makeScale(1, 1, 1);
      _m.setPosition(x, 0.14, z);
      this.litter.setMatrixAt(i, _m);
      this.litter.setColorAt(i, _col.setHex(LITTER_COLORS[(pi + k) % LITTER_COLORS.length]));
    }
    this.litter.instanceMatrix.needsUpdate = true;
  }

  private hidePile(pi: number) {
    for (let k = 0; k < CHUNKS_PER_PILE; k++) {
      _m.makeScale(0.001, 0.001, 0.001);
      _m.setPosition(this.piles[pi].x, 0.1, this.piles[pi].z);
      this.litter.setMatrixAt(pi * CHUNKS_PER_PILE + k, _m);
    }
    this.litter.instanceMatrix.needsUpdate = true;
  }

  private resetPiles() {
    for (let i = 0; i < this.piles.length; i++) {
      const p = this.piles[i];
      p.state = 0; p.lastScatter = -99;
      p.ring.setVisible(true);
      p.ring.setColor(0xffd23f);
      this.layoutPile(i, false);
    }
  }

  private startShift() {
    if (this.active || !this.open()) return;
    this.active = true;
    this.spawnSweeper(); // vehicle appears only while a run is live
    this.timeLeft = SHIFT_LEN;
    this.cleaned = 0;
    this.scatters = 0;
    this.acc = 0;
    this.resetPiles();
    this.setRunVisible(true);
    this.game.bus.emit('mission', { kind: 'start', id: 'street-sweeper', text: 'Sweep the five litter piles - slow, under 12 km/h' });
    this.game.hud.toast('SWEEP SHIFT', `5 piles - creep under ${CLEAN_KMH} km/h, over ${SCATTER_KMH} scatters`);
  }

  private dropSweeper() {
    if (this.brush && this.brush.parent) this.brush.parent.remove(this.brush);
    this.brush = null;
    if (this.sweeper && !this.sweeper.destroyed && this.game.player.vehicle !== this.sweeper) {
      try { this.game.removeVehicle(this.sweeper); } catch { /* already gone */ }
    }
    this.sweeper = null;
    if (this.fallback) { this.group.remove(this.fallback); this.fallback = null; }
  }

  private endShift(pass: boolean, why: string) {
    if (!this.active) return;
    this.active = false;
    this.dropSweeper(); // vehicle disappears when the run ends
    this.setRunVisible(false);
    this.setHud('');
    this.game.bus.emit('mission', { kind: pass ? 'pass' : 'fail', id: 'street-sweeper' });
    if (pass) {
      if (this.scatters === 0) {
        this.game.bus.emit('cash', { amount: PAY.gig, reason: 'flawless sweep' });
        this.game.hud.toast('CLEAN BLOCK', `All 5 piles, no scatters - +${PAY.gig} dollars`);
      } else {
        this.game.hud.toast('BLOCK DONE', `${this.cleaned}/5 piles swept`);
      }
      try { if (this.game.wanted.level > 0) this.game.wanted.addHeat(-25); } catch { /* wanted optional */ }
    } else {
      this.game.hud.toast('SHIFT OVER', `${why} - ${this.cleaned}/5 piles`);
    }
  }

  private collect(pi: number) {
    const p = this.piles[pi];
    p.state = 2;
    p.ring.setColor(0x3cdc5a);
    this.hidePile(pi);
    this.cleaned++;
    this.game.bus.emit('cash', { amount: PAY.job, reason: 'pile swept' });
    this.game.hud.toast('PILE CLEAN', `+${PAY.job} dollars - ${this.cleaned}/5`);
    (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(p.x, 1, p.z) });
    if (this.cleaned >= PILES.length) this.endShift(true, 'all piles clean');
  }

  private scatter(pi: number) {
    const p = this.piles[pi];
    p.state = 1;
    p.lastScatter = this.game.time;
    p.ring.setColor(0xff4444);
    this.layoutPile(pi, true);
    this.scatters++;
    this.timeLeft = Math.max(1, this.timeLeft - 10);
    this.game.hud.toast('SCATTERED!', 'Too fast - minus 10 seconds, re-sweep slow');
    (this.game as any).audio?.play?.('/assets/audio/kenney-impact-sounds/impactMetal_medium_001.ogg', { volume: 0.5, position: new THREE.Vector3(p.x, 1, p.z) });
  }

  private speedTick() {
    const v = this.game.player.vehicle;
    if (!v || (this.sweeper && v !== this.sweeper)) { this.speedKmh = 0; return; }
    this.speedKmh = v.speedKmh;
    const pp = this.game.player.position;
    for (let i = 0; i < this.piles.length; i++) {
      if (!this.active) return;
      const p = this.piles[i];
      if (p.state === 2) continue;
      const dx = pp.x - p.x, dz = pp.z - p.z;
      if (dx * dx + dz * dz > 4.5 * 4.5) continue;
      if (this.speedKmh < CLEAN_KMH) this.collect(i);
      else if (this.speedKmh > SCATTER_KMH && p.state === 0 && this.game.time - p.lastScatter > 3) this.scatter(i);
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { this.setHud(''); return; }

    const p = this.game.player.position;
    if (this.active) {
      this.timeLeft -= dt;
      if (this.timeLeft <= 0) { this.endShift(false, 'time up'); }
      else {
        this.acc += dt;
        if (this.acc >= 1) { this.acc = 0; this.speedTick(); }
        const next = this.piles.find((q) => q.state !== 2);
        if (next) { this.blip.x = next.x; this.blip.z = next.z; }
        this.game.frameBlips.push(this.blip);
        const band = this.speedKmh < CLEAN_KMH ? 'CLEAN BAND' : this.speedKmh > SCATTER_KMH ? 'SCATTERING!' : 'TOO FAST TO COLLECT';
        const key = `${this.cleaned}|${Math.ceil(this.timeLeft)}|${Math.round(this.speedKmh)}|${band}`;
        if (key !== this.lastHudKey) {
          this.lastHudKey = key;
          this.setHud(`SWEEP ${this.cleaned}/5 - ${Math.ceil(this.timeLeft)}s - ${Math.round(this.speedKmh)} km/h ${band}`);
        }
        if (this.brush && this.speedKmh > 0.5) this.brush.rotation.x += dt * 9;
      }
    } else {
      this.game.frameBlips.push(this.blip);
      if (!this.game.dead && this.open() && (p.x - START_X) ** 2 + (p.z - START_Z) ** 2 < 64) {
        (this.game as any).interact?.offer({
          id: 'street-sweeper-shift', x: START_X, y: 1, z: START_Z, r: 6, priority: 3, vehicleOk: true,
          label: `Start sweep shift - 5 piles, ${PAY.job} dollars each`,
          act: () => this.startShift(),
        });
        this.setHud('SWEEP YARD - get in the sweeper, start the shift');
      } else if ((p.x - START_X) ** 2 + (p.z - START_Z) ** 2 < 64) {
        this.setHud('SWEEP - opens 06:00 to 12:00');
      } else {
        this.setHud('');
      }
    }
  }

  start() { this.startShift(); }
  stop() { this.endShift(false, 'shift ended'); }

  busy(): boolean { return this.active; }

  debug() {
    return { active: this.active, visible: this.group.visible, cleaned: this.cleaned, scatters: this.scatters, timeLeft: Math.ceil(this.timeLeft), open: this.open(), speedKmh: Math.round(this.speedKmh) };
  }

  dispose() {
    this.disposed = true;
    this.dropSweeper();
    for (const p of this.piles) p.ring.remove();
    this.piles.length = 0;
    this.startRing?.remove();
    this.litter?.dispose();
    this.game.gfx.scene.remove(this.group);
    for (const g of this.fallbackGeos) g.dispose();
    this.fallbackGeos.length = 0;
    this.hud?.remove();
    delete (this.game as any).streetSweeper;
  }
}

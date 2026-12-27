/**
 * S1900 - Simon Lights: remember the colours, drive the order.
 * Start gantry on road x=-328 at z=176 (sidewalk 12 m off at x=-340).
 * Six colour cones loop the roads around the block. Coloured lights flash a
 * growing sequence on the HUD and on the cones themselves; after every flash
 * the flashed cone slides to another cone's spot, so only the colour can be
 * remembered, never the place. Drive to the matching colours in that exact
 * order. A wrong cone costs 10 s and restarts the sequence at one. Completing
 * a 6-colour sequence from colour memory alone pays PAY.big.
 * A hard crash over 8 m/s adds 10 heat. Hours 12:00-20:00, 150 s a run.
 */
import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { prop } from '../render/PropInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';

const ROAD_X = -328;
const START_Z = 176;
const NEAR = 300;
const RUN_SECONDS = 150;
const HIT_R = 3.6;
const FLASH_ON = 0.55;
const FLASH_OFF = 0.55;
const SWAP_TIME = 0.45;
const _m = new THREE.Matrix4();
const _c = new THREE.Color();

const COLOURS: { name: string; hex: number; blip: string }[] = [
  { name: 'RED', hex: 0xff3344, blip: '#ff3344' },
  { name: 'GREEN', hex: 0x33dd55, blip: '#33dd55' },
  { name: 'BLUE', hex: 0x3388ff, blip: '#3388ff' },
  { name: 'YELLOW', hex: 0xffcc22, blip: '#ffcc22' },
  { name: 'PINK', hex: 0xff55cc, blip: '#ff55cc' },
  { name: 'ORANGE', hex: 0xff7722, blip: '#ff7722' },
];
// Loop around the block between roads x=-328/-410 and z=164/246: east, south, west, north.
const CONES: { x: number; z: number }[] = [
  { x: -331, z: 205 },
  { x: -369, z: 167 },
  { x: -407, z: 205 },
  { x: -369, z: 243 },
  { x: -331, z: 167 },
  { x: -407, z: 243 },
];

export class SimonLights implements System {
  static anchor = { x: ROAD_X - 12, z: START_Z, r: 140 }; // sidewalk props at x=-340
  private group = new THREE.Group();
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private phase: 'idle' | 'flash' | 'drive' = 'idle';
  private seq: number[] = [];
  private progress = 0;
  private flashIdx = 0;
  private flashT = 0;
  private flashOn = false;
  private timeLeft = 0;
  private checkAcc = 0;
  private checkCd = 0;
  private heatCd = 0;
  private wrongs = 0;
  // Colour id -> current (animated) position and target slot in CONES.
  private curX = CONES.map((c) => c.x);
  private curZ = CONES.map((c) => c.z);
  private slotOf = [0, 1, 2, 3, 4, 5];
  private animA = -1; private animB = -1; private animT = 1;
  private animFromX = [0, 0]; private animFromZ = [0, 0];
  private _near = false;
  private cones: InstBatch | null = null;
  private rings: InstBatch | null = null;
  private startRing!: InstHandle;
  private car: Vehicle | null = null;
  private blip: Blip = { x: ROAD_X, z: START_Z, color: '#ffd23f', size: 10 };

  constructor(private game: Game) {
    (game as any).simonLights = this;
    this.group.name = 'simon-lights';
    this.game.gfx.scene.add(this.group);
    this.build();
    this.game.bus.on('impact', (e) => {
      if (this.disposed || this.phase === 'idle' || !this.game.player.vehicle) return;
      if (e.vehicle !== this.game.player.vehicle || this.heatCd > 0) return;
      if (Math.abs(e.vehicle.speed) > 8 && e.force > e.vehicle.spec.mass * 50) {
        this.heatCd = 3;
        try { this.game.wanted?.addHeat(10); } catch { /* wanted optional */ }
        this.game.hud.toast('HARD CRASH', '+10 heat - drive it smooth');
      }
    });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.hud.style.display = 'none';
    game.hud.region('bc').appendChild(this.hud);
  }

  private build() {
    props.add(this.group, 'gantry', { x: ROAD_X, z: START_Z, text: 'SIMON\nLIGHTS', color: 0xff3344 });
    props.add(this.group, 'neon', { x: ROAD_X - 12, y: 4.2, z: START_Z, rotY: Math.PI / 2, text: 'GO', color: 0x33dd55 });
    props.add(this.group, 'cones', { x: ROAD_X - 12, z: START_Z + 4, rotY: Math.PI / 2, color: 0xff7722 });
    props.add(this.group, 'cones', { x: ROAD_X - 12, z: START_Z + 12, rotY: Math.PI / 2, color: 0xff7722 });
    props.add(this.group, 'lamp', { x: ROAD_X - 12, z: START_Z + 9 });
    props.add(this.group, 'crates', { x: ROAD_X - 12, z: START_Z + 11 });
    props.add(this.group, 'stall', { x: ROAD_X - 12, z: START_Z + 20, rotY: Math.PI / 2, text: 'SIMON', color: 0xff3344 });
    this.startRing = inst.add('ring', { x: ROAD_X, y: 0.05, z: START_Z, scale: 3, color: 0xffd23f, owner: this.group });
    this.cones = inst.batch(prop('coneUnit'), CONES.length, {
      owner: this.group, base: new THREE.Matrix4().makeScale(0.45, 0.9, 0.45), color: 0xffffff,
    });
    this.rings = inst.batch('ring', CONES.length, { owner: this.group, base: new THREE.Matrix4().makeScale(2.2, 2.2, 2.2), color: 0xffffff });
    this.layout(true);
    // Course cones sit in driving lanes by design: hidden until a run starts.
    if (this.cones) this.cones.visible = false;
    if (this.rings) this.rings.visible = false;
  }

  private open(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= 12 && h < 20;
  }

  private layout(force = false) {
    if (!this.cones || !this.rings) return;
    for (let i = 0; i < CONES.length; i++) {
      // i is a colour id; the cone carrying it may now sit at any slot.
      const flashing = this.phase === 'flash' && this.flashOn && this.seq[this.flashIdx] === i;
      _m.makeTranslation(this.curX[i], 0, this.curZ[i]);
      this.cones.setMatrixAt(i, _m);
      this.cones.setColorAt(i, _c.setHex(COLOURS[i].hex));
      _m.makeTranslation(this.curX[i], 0.06, this.curZ[i]);
      this.rings.setMatrixAt(i, _m);
      this.rings.setColorAt(i, _c.setHex(flashing ? 0xffffff : COLOURS[i].hex));
      if ((force || flashing) && this.phase !== 'idle') this.rings.handles[i]?.setVisible(true);
    }
  }

  private resetPositions() {
    for (let i = 0; i < CONES.length; i++) { this.curX[i] = CONES[i].x; this.curZ[i] = CONES[i].z; this.slotOf[i] = i; }
    this.animA = -1; this.animB = -1; this.animT = 1;
  }

  // The just-flashed colour slides to a random other cone's spot (and vice
  // versa), so the next flash - and the drive phase - show colours in new
  // places. Only the colour, never the position, stays true.
  private swapAfterFlash() {
    if (this.animT < 1) { this.animT = 1; this.snapSwap(); }
    const a = this.seq[this.flashIdx] !== undefined ? this.seq[this.flashIdx] : Math.floor(Math.random() * COLOURS.length);
    let b = Math.floor(Math.random() * COLOURS.length);
    if (b === a) b = (a + 1) % COLOURS.length;
    this.animA = a; this.animB = b; this.animT = 0;
    this.animFromX[0] = this.curX[a]; this.animFromZ[0] = this.curZ[a];
    this.animFromX[1] = this.curX[b]; this.animFromZ[1] = this.curZ[b];
    const sa = this.slotOf[a]; this.slotOf[a] = this.slotOf[b]; this.slotOf[b] = sa;
  }

  private snapSwap() {
    if (this.animA < 0 || this.animB < 0) return;
    this.curX[this.animA] = CONES[this.slotOf[this.animA]].x; this.curZ[this.animA] = CONES[this.slotOf[this.animA]].z;
    this.curX[this.animB] = CONES[this.slotOf[this.animB]].x; this.curZ[this.animB] = CONES[this.slotOf[this.animB]].z;
  }

  private stepSwap(d: number) {
    if (this.animT >= 1 || this.animA < 0) return;
    this.animT = Math.min(1, this.animT + d / SWAP_TIME);
    if (this.animT >= 1) { this.snapSwap(); }
    else {
      const t = this.animT * this.animT * (3 - 2 * this.animT); // smoothstep
      this.curX[this.animA] = this.animFromX[0] + (CONES[this.slotOf[this.animA]].x - this.animFromX[0]) * t;
      this.curZ[this.animA] = this.animFromZ[0] + (CONES[this.slotOf[this.animA]].z - this.animFromZ[0]) * t;
      this.curX[this.animB] = this.animFromX[1] + (CONES[this.slotOf[this.animB]].x - this.animFromX[1]) * t;
      this.curZ[this.animB] = this.animFromZ[1] + (CONES[this.slotOf[this.animB]].z - this.animFromZ[1]) * t;
    }
    this.layout();
  }

  private refreshFlash() {
    if (!this.rings) return;
    for (let i = 0; i < CONES.length; i++) {
      const on = this.phase === 'flash' && this.flashOn && this.seq[this.flashIdx] === i;
      this.rings.setColorAt(i, _c.setHex(on ? 0xffffff : COLOURS[i].hex));
    }
  }

  private start() {
    if (this.phase !== 'idle' || this.disposed) return;
    if (!this.open()) { this.game.hud.toast('SIMON LIGHTS CLOSED', 'Open 12:00-20:00'); return; }
    const kind = 'sedan' in VEHICLE_SPECS ? 'sedan' : 'sports';
    let spawned: Vehicle | null = null;
    try { spawned = this.game.spawnVehicle?.(kind, new THREE.Vector3(ROAD_X, 0.9, START_Z + 8), Math.PI, 0xff3344); } catch { spawned = null; }
    this.car = spawned;
    this.timeLeft = RUN_SECONDS;
    this.progress = 0;
    this.wrongs = 0;
    this.checkAcc = 0; this.checkCd = 0; this.heatCd = 0;
    if (this.cones) this.cones.visible = true;
    if (this.rings) this.rings.visible = true;
    this.beginRound(true);
    this.game.bus.emit('mission', { kind: 'start', id: 'simon-lights', text: 'Watch the colours - the cones move, drive by colour' });
    this.game.hud.toast('SIMON LIGHTS', 'Watch the colours - cones swap after each flash');
  }

  private beginRound(fresh: boolean) {
    if (fresh) this.seq = [Math.floor(Math.random() * COLOURS.length)];
    else this.seq.push(Math.floor(Math.random() * COLOURS.length));
    this.resetPositions();
    this.progress = 0;
    this.phase = 'flash';
    this.flashIdx = 0;
    this.flashT = 0;
    this.flashOn = true;
    this.layout(true);
    this.refreshFlash();
  }

  private nextStep() {
    if (this.progress >= this.seq.length) {
      if (this.seq.length >= 6) this.finish(true);
      else { this.game.hud.toast(`ROUND ${this.seq.length} CLEAR`, 'Watch the next, longer sequence'); this.beginRound(false); }
    }
  }

  private finish(ok: boolean) {
    const wasActive = this.phase !== 'idle';
    this.phase = 'idle';
    this.setHud('');
    this.layout(true);
    if (this.cones) this.cones.visible = false;
    if (this.rings) this.rings.visible = false;
    if (!wasActive) return;
    this.releaseCar();
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.big, reason: 'simon lights from memory' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'simon-lights' });
      this.game.hud.toast('SEQUENCE COMPLETE', `+${PAY.big} dollars - 6 colours from memory`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'simon-lights' });
      this.game.hud.toast('RUN OVER', this.timeLeft <= 0 ? 'Out of time' : 'Left the car');
    }
  }

  private releaseCar() {
    const c = this.car; this.car = null;
    if (c && !c.destroyed && this.game.player.vehicle !== c) {
      try { this.game.removeVehicle(c); } catch { /* already gone */ }
    }
  }

  private onCone(i: number) {
    this.checkCd = 0.8;
    if (this.progress >= this.seq.length || this.seq[this.progress] !== i) {
      this.wrongs++;
      this.timeLeft = Math.max(0, this.timeLeft - 10);
      this.game.hud.toast(`WRONG CONE - ${COLOURS[i].name}`, 'Sequence restarts at one -10 seconds');
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.5, position: new THREE.Vector3(this.curX[i], 1, this.curZ[i]) });
      if (this.timeLeft <= 0) { this.finish(false); return; }
      this.beginRound(true);
      return;
    }
    this.progress++;
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(this.curX[i], 1, this.curZ[i]) });
    this.game.hud.toast(`${COLOURS[i].name} - ${this.progress}/${this.seq.length}`, this.progress >= this.seq.length ? 'Round clear' : 'Next colour in the sequence');
    if (this.progress >= this.seq.length) this.nextStep();
    else this.layout(true);
  }

  private check10Hz() {
    if (this.phase !== 'drive') return;
    const v = this.game.player.vehicle;
    if (!v) return;
    if (this.checkCd > 0) return;
    for (let i = 0; i < CONES.length; i++) {
      const dx = v.position.x - this.curX[i], dz = v.position.z - this.curZ[i];
      if (dx * dx + dz * dz < HIT_R * HIT_R) { this.onCone(i); return; }
    }
  }

  update(dt: number) {
    if (this.disposed) return;
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - ROAD_X, dz = cam.z - START_Z;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    if (near !== this._near) {
      this._near = near;
      this.group.visible = near;
      if (this.cones) this.cones.visible = near && this.phase !== 'idle';
      if (this.rings) this.rings.visible = near && this.phase !== 'idle';
    }
    if (!near) return;
    if (this.heatCd > 0) this.heatCd -= d;
    if (this.checkCd > 0) this.checkCd -= d;

    if (this.phase === 'idle') {
      this.setHud('');
      if (this.open() && !this.game.dead) {
        const p = this.game.player.position;
        if (Math.abs(p.x - ROAD_X) < 14 && Math.abs(p.z - START_Z) < 14) {
          this.game.frameBlips.push(this.blip);
          (this.game as any).interact?.offer({
            id: 'simon-lights-start', x: ROAD_X, y: 1, z: START_Z, r: 12, priority: 3, vehicleOk: true,
            label: `Start SIMON - remember colours, ${PAY.big} dollars`,
            act: () => this.start(),
          });
        }
      }
      return;
    }

    // Live run: countdown, no-car bail, flash playback, then drive input.
    this.timeLeft -= d;
    if (this.timeLeft <= 0) { this.timeLeft = 0; this.finish(false); return; }
    const v = this.game.player.vehicle;
    if (!v) {
      this.setHud('SIMON - get back in the car');
      this.checkAcc += d;
      if (this.checkAcc > 5) { this.checkAcc = 0; this.finish(false); }
      return;
    }
    this.checkAcc = 0;
    this.stepSwap(d);

    if (this.phase === 'flash') {
      this.flashT -= d;
      if (this.flashT <= 0) {
        if (this.flashOn) { this.flashOn = false; this.flashT = FLASH_OFF; this.swapAfterFlash(); this.refreshFlash(); }
        else {
          this.flashIdx++;
          if (this.flashIdx >= this.seq.length) {
            this.phase = 'drive';
            this.setHud(`DRIVE ${this.progress}/${this.seq.length} - ${Math.ceil(this.timeLeft)}s`);
            this.layout(true);
            this.game.hud.toast('YOUR TURN', 'Drive the colours in order - find them by colour');
          } else {
            this.flashOn = true; this.flashT = FLASH_ON; this.refreshFlash();
          }
        }
      }
      const cur = this.flashOn && this.seq[this.flashIdx] !== undefined ? COLOURS[this.seq[this.flashIdx]].name : '...';
      this.setHud(`WATCH: ${cur}  ${this.flashIdx + 1}/${this.seq.length} - ${Math.ceil(this.timeLeft)}s`);
      if (this.flashIdx < this.seq.length) {
        this.blip.x = this.curX[this.seq[this.flashIdx]]; this.blip.z = this.curZ[this.seq[this.flashIdx]];
        this.blip.color = COLOURS[this.seq[this.flashIdx]].blip;
        this.game.frameBlips.push(this.blip);
      }
    } else {
      // No blip, no ring highlight, no colour name: find the next colour by
      // memory alone among the (possibly swapped) cones.
      this.setHud(`SIMON ${this.progress}/${this.seq.length} - ${Math.ceil(this.timeLeft)}s - wrong ${this.wrongs}`);
      this.checkAcc += d;
      if (this.checkAcc >= 0.1) { this.checkAcc = 0; this.check10Hz(); }
    }
  }

  busy(): boolean { return this.phase !== 'idle'; }

  stop() { if (this.phase !== 'idle') this.finish(false); }

  debug() {
    return {
      active: this.phase !== 'idle', visible: this.group.visible && this._near,
      phase: this.phase, length: this.seq.length, progress: this.progress,
      timeLeft: Math.round(this.timeLeft), wrongs: this.wrongs, open: this.open(),
    };
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  dispose() {
    this.disposed = true;
    this.phase = 'idle';
    this.setHud('');
    this.releaseCar();
    this.cones?.dispose(); this.cones = null;
    this.rings?.dispose(); this.rings = null;
    this.startRing?.remove();
    this.game.gfx.scene.remove(this.group);
    this.hud?.remove();
    delete (this.game as any).simonLights;
  }
}

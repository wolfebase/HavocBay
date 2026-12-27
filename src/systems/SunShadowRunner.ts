import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { PAY } from './Bank';

const CX = -308, CZ = 93;          // start sidewalk, 20 m east of the x=-328 road
const SX = -308, SZ = 93;          // start sidewalk
const NEAR = 300;
const OPEN_H = 9, CLOSE_H = 17;
const SWEEP = 20;                  // seconds for the shadow band to cross the street
const BAND_X0 = -328, BAND_X1 = -150;
const GATES: ReadonlyArray<readonly [number, number]> = [
  [-280, 93], [-252, 71], [-224, 93], [-196, 71], [-168, 93],
];
const _m = new THREE.Matrix4();
const _c = new THREE.Color();

interface ShadowPed { model: CharacterModel; hx: number; hz: number; phase: number; }

export class SunShadowRunner implements System {
  static anchor = { x: CX, z: CZ, r: 140 };
  private group = new THREE.Group();
  private disposed = false;
  private state: 'idle' | 'run' = 'idle';
  private nextGate = 0;
  private spot = 0;                // 0..1 sunlight exposure
  private spottedT = 0;            // seconds of lockout after a full spot meter
  private sweepT = 0;
  private bandX = BAND_X0;
  private open = false;
  private acc = 0;
  private cityPeds = 0;
  private startRing: InstHandle;
  private band: InstHandle;
  private nextBeam: InstHandle;
  private gateRings!: InstBatch;
  private blip: Blip = { x: GATES[0][0], z: GATES[0][1], color: '#7df9ff', size: 9 };
  private peds: ShadowPed[] = [];
  private car: unknown = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';

  constructor(private game: Game) {
    (game as any).sunShadowRunner = this;
    this.group.name = 'sun-shadow-runner';
    this.group.userData.hero = true;
    game.gfx.scene.add(this.group);
    this.build();
    this.startRing = inst.add('ring', { x: SX, y: 0.05, z: SZ, scale: 3, color: 0x35e0ff, owner: this.group });
    this.band = inst.add('shadow', { x: BAND_X0, y: 0.06, z: CZ, color: 0x05070c, owner: this.group });
    this.nextBeam = inst.add('beam', { x: GATES[0][0], y: 0, z: GATES[0][1], sx: 1.4, sy: 14, sz: 1.4, color: 0x35e0ff, owner: this.group });
    this.gateRings = inst.batch('ring', GATES.length, { owner: this.group, base: new THREE.Matrix4().makeScale(3.2, 1, 3.2) });
    for (let i = 0; i < GATES.length; i++) {
      _m.makeTranslation(GATES[i][0], 0.05, GATES[i][1]);
      this.gateRings.setMatrixAt(i, _m);
      this.gateRings.setColorAt(i, _c.setHex(0x3a5a66));
    }
    this.makePeds();
    try {
      this.car = this.game.spawnVehicle('sedan', new THREE.Vector3(-298, 0.9, 95.5), Math.PI / 2, 0x2244aa);
      (this.car as { input?: { handbrake: boolean } }).input!.handbrake = true;
    } catch { this.car = null; }
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#9ef3ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stopRun(false); });
  }

  private build() {
    props.add(this.group, 'tent', { x: SX, z: SZ, rotY: Math.PI, color: 0x35e0ff, text: 'SHADOW' });
    props.add(this.group, 'neon', { x: SX, y: 4.2, z: SZ - 1.4, rotY: Math.PI, text: 'SHADOW', color: 0x35e0ff });
    props.add(this.group, 'lamp', { x: SX + 3.4, z: SZ - 1, rotY: Math.PI });
    props.add(this.group, 'lamp', { x: SX - 3.4, z: SZ + 1.6, rotY: 0 });
    props.add(this.group, 'crates', { x: SX + 4.6, z: SZ + 1.2, rotY: 0.3 });
    props.add(this.group, 'bench', { x: SX - 4.8, z: SZ + 0.6, rotY: Math.PI / 2 });
    props.add(this.group, 'barrels', { x: SX + 5.4, z: SZ - 2.2, color: 0x2f8f5b });
    props.add(this.group, 'cones', { x: SX + 2.2, z: SZ + 3.4, rotY: Math.PI / 2 });
    props.add(this.group, 'stall', { x: -294, z: 71, rotY: 0, text: 'SHADE', color: 0x35e0ff });
    props.add(this.group, 'floodlight', { x: -264, z: 71, rotY: 0 });
    props.add(this.group, 'floodlight', { x: -208, z: 93, rotY: Math.PI });
  }

  private makePeds() {
    const spots: Array<[number, number]> = [
      [SX - 5, SZ + 2], [SX + 6, SZ - 1], [-286, 93], [-244, 71], [-216, 93], [-184, 71],
    ];
    for (let i = 0; i < spots.length; i++) {
      const m = new CharacterModel(MODELS[i % 2 ? 'woman' : 'man']);
      m.applyLook(randomLook(i % 3 === 0 ? 'worker' : 'casual', i % 2 === 1, () => 0.2 + i * 0.13));
      m.object.position.set(spots[i][0], 0, spots[i][1]);
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.group.add(m.object);
      this.peds.push({ model: m, hx: spots[i][0], hz: spots[i][1], phase: i * 1.31 });
    }
  }

  busy(): boolean { return this.state === 'run'; }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private inShade(px: number, pz: number): boolean {
    if (Math.abs(px - this.bandX) < 7.5 && pz > 69 && pz < 117) return true;
    for (let i = 0; i < GATES.length; i++) {
      const dx = px - GATES[i][0], dz = pz - GATES[i][1];
      if (dx * dx + dz * dz < 4.2 * 4.2) return true;
    }
    return false;
  }

  private startRun() {
    if (this.state !== 'idle' || this.disposed) return;
    if (!this.open) { this.game.hud.toast('SHADOW CLOSED', `Runs ${OPEN_H}:00-${CLOSE_H}:00`); return; }
    if (this.game.player.vehicle) { this.game.hud.toast('ON FOOT', 'Park the car and run in the shade'); return; }
    this.state = 'run'; this.nextGate = 0; this.spot = 0; this.spottedT = 0;
    this.refreshGates();
    this.game.bus.emit('mission', { kind: 'start', id: 'sun-shadow-runner', text: 'Cross 5 shadow gates in the shade' });
    this.game.hud.toast('SHADOW RUN', 'Stay in shade - sunlight fills the spot meter');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(SX, 1, SZ) });
  }

  private refreshGates() {
    for (let i = 0; i < GATES.length; i++) {
      this.gateRings.setColorAt(i, _c.setHex(i < this.nextGate ? 0x3cdc5a : i === this.nextGate ? 0x35e0ff : 0x3a5a66));
    }
    if (this.nextGate < GATES.length) {
      const g = GATES[this.nextGate];
      this.blip.x = g[0]; this.blip.z = g[1];
      this.nextBeam.setTRS(g[0], 0, g[1], 1.4, 14, 1.4);
      this.nextBeam.setVisible(true);
    } else this.nextBeam.setVisible(false);
  }

  private finishRun() {
    this.state = 'idle'; this.nextGate = 0; this.spot = 0; this.spottedT = 0;
    this.refreshGates();
    this.game.bus.emit('mission', { kind: 'pass', id: 'sun-shadow-runner' });
    this.game.bus.emit('cash', { amount: PAY.gig, reason: 'shadow run' });
    this.game.hud.toast('SHADOW RUN CLEAR', `+${PAY.gig} dollars - never lit up`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.6, position: new THREE.Vector3(SX, 1, SZ) });
  }

  private stopRun(toast: boolean) {
    if (this.state !== 'run') return;
    this.state = 'idle'; this.nextGate = 0; this.spot = 0; this.spottedT = 0;
    this.refreshGates();
    if (toast) { this.game.bus.emit('mission', { kind: 'abandon', id: 'sun-shadow-runner' }); this.game.hud.toast('RUN ABANDONED', 'Back to the tent'); }
  }

  private takeGate(i: number) {
    if (this.state !== 'run' || i !== this.nextGate) return;
    const p = this.game.player.position;
    if (this.spottedT > 0) { this.game.hud.toast('SPOTTED', 'Wait out the lockout'); return; }
    if (!this.inShade(p.x, p.z)) { this.game.hud.toast('IN SUNLIGHT', 'Wait for the shadow band or a gate disc'); return; }
    this.nextGate++;
    this.game.hud.toast(`GATE ${this.nextGate}/5`, this.nextGate >= GATES.length ? 'All gates clear' : 'Next gate in the shade');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.45, position: new THREE.Vector3(GATES[i][0], 1, GATES[i][1]) });
    if (this.nextGate >= GATES.length) this.finishRun(); else this.refreshGates();
  }

  private onSpotted() {
    this.spottedT = 10; this.spot = 0;
    try { this.game.wanted.addHeat(15); } catch { /* wanted not ready */ }
    this.game.hud.toast('LIT UP', 'Spot meter full: +15 heat, 10 s lockout');
    this.game.bus.emit('toast', { big: 'LIT UP', small: 'Too much sunlight - heat rises' });
  }

  update(dt: number) {
    if (this.disposed) return;
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const near = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { this.setHud(''); return; }
    const p = this.game.player.position;
    const onFoot = !this.game.player.vehicle && !this.game.dead;

    this.acc += d;
    if (this.acc >= 1) {
      this.acc = 0;
      const h = this.game.gfx.timeOfDay;
      this.open = h >= OPEN_H && h < CLOSE_H;
      const peds = (this.game as any).pedestrians?.peds;
      this.cityPeds = Array.isArray(peds) ? peds.length : 0;
    }
    if (this.open) {
      this.sweepT = (this.sweepT + d) % SWEEP;
      this.bandX = BAND_X0 + (this.sweepT / SWEEP) * (BAND_X1 - BAND_X0);
      this.band.setTRS(this.bandX, 0.06, CZ, 15, 1, 44);
      this.band.setVisible(true);
    } else this.band.setVisible(false);

    if (this.state === 'run') {
      this.game.frameBlips.push(this.blip);
      if (this.spottedT > 0) {
        this.spottedT -= d;
        this.setHud(`SPOTTED ${Math.max(0, Math.ceil(this.spottedT))}s - gates locked`);
      } else if (onFoot) {
        const shade = this.inShade(p.x, p.z);
        this.spot = shade ? Math.max(0, this.spot - d / 6) : Math.min(1, this.spot + d / 10);
        if (this.spot >= 1) this.onSpotted();
        else this.setHud(`SHADOW ${this.nextGate + 1}/5  SPOT ${Math.round(this.spot * 100)}%  ${shade ? 'SHADE' : 'SUN!'}`);
      } else this.setHud(`SHADOW ${this.nextGate + 1}/5  SPOT ${Math.round(this.spot * 100)}%`);
      if (this.nextGate < GATES.length && onFoot && (p.x - GATES[this.nextGate][0]) ** 2 + (p.z - GATES[this.nextGate][1]) ** 2 < 36) {
        const gi = this.nextGate;
        (this.game as any).interact?.offer({
          id: 'sun-shadow-gate', x: GATES[gi][0], y: 1, z: GATES[gi][1], r: 5, priority: 4,
          label: `Slip through shadow gate ${gi + 1}/5`, act: () => this.takeGate(gi),
        });
      }
    } else if (onFoot && (p.x - SX) ** 2 + (p.z - SZ) ** 2 < 36) {
      (this.game as any).interact?.offer({
        id: 'sun-shadow-start', x: SX, y: 1, z: SZ, r: 5, priority: 3,
        label: this.open ? `Shadow run - ${PAY.gig} dollars` : 'SHADOW run - closed',
        act: () => this.startRun(),
      });
      this.setHud(this.open ? `SHADOW RUN - 5 gates in the shade - ${PAY.gig} dollars` : `SHADOW runs ${OPEN_H}:00-${CLOSE_H}:00`);
    } else this.setHud('');

    const camNear = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < 120 * 120;
    if (camNear) {
      for (const s of this.peds) {
        s.model.object.position.set(s.hx + Math.sin(this.game.time * 0.25 + s.phase) * 3, 0, s.hz);
        s.model.object.rotation.y = Math.cos(this.game.time * 0.25 + s.phase) > 0 ? Math.PI / 2 : -Math.PI / 2;
        s.model.locomote(1.0);
        s.model.update(d);
      }
    }
  }

  debug() {
    return {
      active: this.state === 'run', visible: this.group.visible, state: this.state,
      gate: this.nextGate, spot: +this.spot.toFixed(2), spottedT: +this.spottedT.toFixed(1),
      bandX: Math.round(this.bandX), open: this.open, hour: +this.game.gfx.timeOfDay.toFixed(2),
      cityPeds: this.cityPeds, localPeds: this.peds.length, busy: this.busy(),
    };
  }

  dispose() {
    this.disposed = true;
    this.stopRun(false);
    if (this.car && this.game.player.vehicle !== this.car) { try { this.game.removeVehicle(this.car as never); } catch { /* gone */ } }
    this.car = null;
    this.startRing.remove(); this.band.remove(); this.nextBeam.remove();
    this.gateRings?.dispose();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).sunShadowRunner;
  }
}

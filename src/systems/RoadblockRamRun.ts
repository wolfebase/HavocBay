/**
 * S1075 - Roadblock Ram Run: smash the barriers, not the cops.
 * Night only (18:00-02:00). From the barricade pad at (424, -12), in your own
 * car, start a 4-minute run: 4 blipped roadblocks in order along the nearest
 * road line. Ram a barricade at over 10 m/s to smash it (+PAY.petty, double
 * over 15 m/s, +25% while wanted); a slow hit costs 10 s. Each block has a
 * 35% spike strip offset to one side - dodge it or pay PAY.petty. Finish all
 * 4 for PAY.heist and +100 heat. RoadblockRunner (the weave version) is only
 * probed via game.feature(...) - it may be streamed out on phones.
 */
import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { City } from '../world/City';

const CX = 424, CZ = -12;
const NEAR = 320;
const RUN_SECONDS = 240;
const COUNT = 4;
const SPACING = 55;
const SPIKE_CHANCE = 0.35;
const SMASH_SPEED = 10;
const DOUBLE_SPEED = 15;
const HIT_DIST = 3.4;

interface Gate {
  x: number; z: number; dirX: number; dirZ: number;
  spike: boolean; spiked: boolean; slowCd: number;
  stripX: number; stripZ: number;
}

export class RoadblockRamRun implements System {
  static anchor = { x: CX, z: CZ, r: 90 };
  private group = new THREE.Group();
  private roadGroup = new THREE.Group();
  private homeRing!: InstHandle;
  private gateRing!: InstHandle;
  private gateBeam!: InstHandle;
  private boards!: InstBatch;
  private strips!: InstBatch;
  private blip: Blip = { x: CX, z: CZ, color: '#ff3344', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private running = false;
  private index = 0;
  private timeLeft = 0;
  private runs = 0;
  private gates: Gate[] = [];
  private offFootT = 0;
  private poll = 0;
  private runnerBusy = false;

  constructor(private game: Game) {
    (game as any).roadblockRamRun = this;
    this.group.name = 'roadblock-ram-run';
    this.game.gfx.scene.add(this.group);
    this.roadGroup.name = 'roadblock-ram-run-road';
    this.roadGroup.visible = false;
    this.group.add(this.roadGroup);
    this.buildHome();
    this.homeRing = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 3.5, color: 0xff3344, owner: this.group });
    this.gateRing = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 3, color: 0xffd23f, owner: this.group, visible: false });
    this.gateBeam = inst.add('beam', { x: CX, y: 0, z: CZ, sx: 0.5, sy: 10, sz: 0.5, color: 0xffd23f, owner: this.group, visible: false });
    this.boards = inst.batch('box', COUNT, { owner: this.group, color: new THREE.Color(0xff6a1a) });
    this.strips = inst.batch('box', COUNT, { owner: this.group, color: new THREE.Color(0x2a2d31) });
    this.setAllBoards(false);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.endRun(false, 'Busted - run over'); });
    try {
      const phone = (this.game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'ramrun', name: 'RAM RUN', glyph: 'R', bg: '#5a1016',
        rows: () => [
          { t: 'Roadblock Ram Run', s: this.running ? `Barricade ${this.index + 1}/${COUNT} - ${Math.ceil(this.timeLeft)}s left` : this.open() ? `In your car near ${CX}, ${CZ} - finish pays ${PAY.heist} dollars` : 'Open 18:00-02:00, in your car', c: '#ff3344' },
        ],
      });
    } catch { /* phone optional */ }
  }

  private wantedLevel(): number { try { return this.game.wanted?.level ?? 0; } catch { return 0; } }
  private addHeat(h: number) { try { this.game.wanted?.addHeat?.(h); } catch { /* wanted optional */ } }
  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= 18 || h < 2; }
  private runnerLive(): boolean {
    try {
      const r = this.game.feature?.<any>('RoadblockRunner');
      if (r && typeof r.debug === 'function') { const d = r.debug(); this.runnerBusy = !!(d && d.running); }
    } catch { /* streamed out */ }
    return this.runnerBusy;
  }
  private sound(path: string) {
    try { (this.game as any).audio?.play(path, { volume: 0.5 }); } catch { /* optional */ }
  }

  private buildHome() {
    // Pavement east of street x = 410 (road edge x = 419): stall centre x = 423
    // (13 m from the centre line, west edge ~421, leaving a 2 m walk strip to
    // the curb), cone lines at x = 422.5 and 424.5 (west ends >= 421.5), 2 m clear of the stall.
    // Barriers and cones are road props: roadGroup shows only while a run is on.
    props.add(this.group, 'stall', { x: 423, z: -21.2, rotY: 0.2, text: 'RAM RUN', color: 0xff6a1a });
    props.add(this.group, 'lamp', { x: CX + 5.5, z: CZ - 3.4, color: 0xffd23f });
    props.add(this.roadGroup, 'barrier', { x: CX, z: CZ, color: 0xff6a1a });
    props.add(this.roadGroup, 'barrier', { x: 425, z: CZ - 3.4, color: 0xff6a1a });
    props.add(this.roadGroup, 'cones', { x: 422.5, z: -14.5, rotY: Math.PI / 2, color: 0xff6a1a });
    props.add(this.roadGroup, 'cones', { x: 424.5, z: -10.8, color: 0xff6a1a });
  }

  private setAllBoards(show: boolean) {
    for (let i = 0; i < COUNT; i++) {
      this.boards.handles[i]?.setVisible(show);
      this.strips.handles[i]?.setVisible(false);
    }
  }

  private startRun() {
    if (this.disposed || this.running || this.game.dead || !this.game.player.vehicle || !this.open()) return;
    const p = this.game.player.position;
    const axis: 'x' | 'z' = Math.abs(p.x - CX) >= Math.abs(p.z - CZ) ? 'x' : 'z';
    const dir: 1 | -1 = axis === 'x' ? (p.x >= CX ? 1 : -1) : (p.z >= CZ ? 1 : -1);
    const road = axis === 'x' ? City.snapRoad(CZ) : City.snapRoad(CX);
    const base = axis === 'x' ? CX : CZ;
    this.gates = [];
    for (let i = 0; i < COUNT; i++) {
      const along = base + dir * (18 + i * SPACING);
      const x = axis === 'x' ? along : road;
      const z = axis === 'x' ? road : along;
      const perpX = axis === 'x' ? 0 : 2.6, perpZ = axis === 'x' ? 2.6 : 0;
      this.gates.push({
        x, z, dirX: axis === 'x' ? dir : 0, dirZ: axis === 'z' ? dir : 0,
        spike: Math.random() < SPIKE_CHANCE, spiked: false, slowCd: 0,
        stripX: x + perpX, stripZ: z + perpZ,
      });
    }
    for (let i = 0; i < COUNT; i++) {
      const g = this.gates[i];
      const yaw = g.dirX !== 0 ? 0 : Math.PI / 2;
      const m = new THREE.Matrix4().makeRotationY(yaw);
      m.scale(new THREE.Vector3(6, 0.45, 0.3)); m.setPosition(g.x, 0.75, g.z);
      this.boards.setMatrixAt(i, m);
      this.boards.handles[i].setVisible(true);
      this.boards.handles[i].setColor(0xff6a1a);
      if (g.spike) {
        const sm = new THREE.Matrix4().makeRotationY(yaw);
        sm.scale(new THREE.Vector3(4, 0.1, 0.7)); sm.setPosition(g.stripX, 0.07, g.stripZ);
        this.strips.setMatrixAt(i, sm);
        this.strips.handles[i].setVisible(true);
        this.strips.handles[i].setColor(0x33363d);
      } else this.strips.handles[i].setVisible(false);
    }
    this.running = true; this.index = 0; this.timeLeft = RUN_SECONDS; this.offFootT = 0;
    this.game.bus.emit('mission', { kind: 'start', id: 'roadblock-ram-run', text: 'Ram 4 barricades over 10 m/s' });
    this.game.hud.toast('RAM RUN!', `4 barricades in ${RUN_SECONDS / 60} minutes - finish pays ${PAY.heist} dollars`);
    this.sound('/assets/audio/kenney-interface-sounds/select_001.ogg');
  }

  private pay(amount: number, reason: string) {
    this.game.bus.emit('cash', { amount, reason });
  }

  private smash(g: Gate, speed: number) {
    const base = speed > DOUBLE_SPEED ? PAY.petty * 2 : PAY.petty;
    const pay = this.wantedLevel() > 0 ? Math.round(base * 1.25) : base;
    this.pay(pay, 'barricade ram');
    this.game.hud.toast(`SMASHED ${this.index + 1}/${COUNT}!`, `+${pay} dollars${speed > DOUBLE_SPEED ? ' - double speed' : ''}${this.wantedLevel() > 0 ? ' - wanted bonus' : ''}`);
    this.sound('/assets/audio/kenney-interface-sounds/success_001.ogg');
    this.boards.handles[this.index]?.setVisible(false);
    this.strips.handles[this.index]?.setVisible(false);
    this.index++;
    if (this.index >= COUNT) this.finishRun();
  }

  private slowHit(g: Gate) {
    g.slowCd = 2;
    this.timeLeft -= 10;
    this.game.hud.toast('TOO SLOW!', 'Under 10 m/s - 10 seconds gone. Floor it!');
    this.sound('/assets/audio/kenney-interface-sounds/error_001.ogg');
  }

  private hitSpike(g: Gate) {
    g.spiked = true; g.spike = false;
    this.strips.handles[this.index]?.setVisible(false);
    this.pay(-PAY.petty, 'spike strip tyre fee');
    this.game.hud.toast('SPIKE STRIP!', `${PAY.petty} dollar tyre fee - dodge the offset strip next time`);
    this.sound('/assets/audio/kenney-interface-sounds/error_001.ogg');
  }

  private finishRun() {
    this.runs++;
    this.pay(PAY.heist, 'roadblock ram run complete');
    this.addHeat(100);
    this.game.bus.emit('mission', { kind: 'pass', id: 'roadblock-ram-run', text: `All 4 smashed - +${PAY.heist} dollars` });
    this.game.hud.toast('HEIST PAYOUT!', `All 4 barricades - +${PAY.heist} dollars and the cops are on you`);
    this.sound('/assets/audio/kenney-interface-sounds/success_001.ogg');
    this.endRun(true);
  }

  private endRun(ok = false, why = '') {
    if (!this.running) return;
    this.running = false;
    this.gates = [];
    this.setAllBoards(false);
    this.gateRing.setVisible(false); this.gateBeam.setVisible(false);
    this.setHud('');
    if (!ok && why) this.game.hud.toast('RAM RUN OVER', why);
  }

  private onTimeout() {
    this.game.bus.emit('mission', { kind: 'fail', id: 'roadblock-ram-run', text: `Time up on barricade ${this.index + 1}/${COUNT}` });
    this.game.hud.toast('TIME UP', `Out of time on barricade ${this.index + 1} of ${COUNT}`);
    this.endRun(false);
  }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const camNear = Math.hypot(cam.x - CX, cam.z - CZ) < NEAR || this.running;
    this.group.visible = camNear;
    this.roadGroup.visible = this.running;
    this.homeRing.setVisible(camNear && !this.running);
    if (!camNear && !this.running) { this.setHud(''); return; }
    this.poll -= dt;
    if (this.poll <= 0) { this.poll = 1; this.runnerLive(); }
    const p = this.game.player.position;

    if (!this.running) {
      const nearHome = (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 144;
      if (!this.open()) {
        if (nearHome) this.setHud('RAM RUN - open 18:00-02:00, in your car');
        else this.setHud('');
      } else if (nearHome && this.game.player.vehicle && !this.game.dead && !this.runnerBusy) {
        this.setHud('');
        (this.game as any).interact?.offer({
          id: 'roadblock-ram-run-start', x: CX, y: 1, z: CZ, r: 12, priority: 4, vehicleOk: true,
          label: `Ram Run - smash 4 barricades, finish pays ${PAY.heist} dollars`,
          act: () => this.startRun(),
        });
      } else this.setHud(this.open() && nearHome ? 'RAM RUN - hop in a car to start' : '');
      return;
    }

    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.onTimeout(); return; }
    if (!this.game.player.vehicle) {
      this.offFootT += dt;
      if (this.offFootT > 3) { this.endRun(false, 'Out of the car - run over'); return; }
    } else this.offFootT = 0;
    const g = this.gates[this.index];
    if (!g) { this.endRun(false, 'Run over'); return; }
    for (const gate of this.gates) if (gate.slowCd > 0) gate.slowCd -= dt;

    this.blip.x = g.x; this.blip.z = g.z; this.blip.color = g.spike && !g.spiked ? '#ffd23a' : '#ff3344'; this.blip.size = 9;
    this.game.frameBlips.push(this.blip);
    const pulse = 3 + Math.sin(this.game.time * 5) * 0.3;
    this.gateRing.set(g.x, 0.06, g.z, pulse);
    this.gateBeam.set(g.x, 0, g.z, 1);
    this.gateRing.setVisible(true); this.gateBeam.setVisible(true);

    const v = this.game.player.vehicle;
    const speed = v && !v.destroyed ? Math.abs(v.speed) : 0;
    if (g.spike && !g.spiked && Math.hypot(p.x - g.stripX, p.z - g.stripZ) < 1.9) this.hitSpike(g);
    if (v && !v.destroyed && Math.hypot(p.x - g.x, p.z - g.z) < HIT_DIST) {
      if (speed >= SMASH_SPEED) this.smash(g, speed);
      else if (g.slowCd <= 0) this.slowHit(g);
    }
    const mins = Math.floor(Math.max(0, this.timeLeft) / 60), secs = Math.floor(Math.max(0, this.timeLeft) % 60);
    this.setHud(`BARRICADE ${this.index + 1}/${COUNT}${g.spike && !g.spiked ? ' - SPIKE STRIP OFFSET!' : ''} - ${mins}:${String(secs).padStart(2, '0')} left - ${Math.round(speed)} m/s - ${Math.round(Math.hypot(p.x - g.x, p.z - g.z))}m`);
  }

  busy(): boolean { return this.running; }

  debug() {
    return {
      active: this.running, visible: this.group.visible, running: this.running,
      index: this.index, gates: this.gates.length, timeLeft: Math.max(0, Math.round(this.timeLeft * 10) / 10),
      runs: this.runs, open: this.open(), wanted: this.wantedLevel(),
    };
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  dispose() {
    this.disposed = true;
    this.running = false;
    this.gates = [];
    try { this.homeRing.remove(); this.gateRing.remove(); this.gateBeam.remove(); this.boards.dispose(); this.strips.dispose(); } catch { /* already gone */ }
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).roadblockRamRun;
  }
}

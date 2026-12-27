/**
 * S1552 - Traffic Light Grand Prix: chase the green wave, do not sprint.
 * A wave (and a pace car) travels the 4-junction loop around (-116, -384) at
 * 30 km/h. Gate phases are re-checked once a second from the wave's
 * position: green only while the wave is at / just past the gate, amber
 * while it is close, red while it is far away. Arrive on green and the pot
 * grows by PAY.job; arrive red and the pot resets and 10 s are docked;
 * amber pays nothing and keeps the pot. Clearing all 4 gates on green
 * banks the pot plus PAY.gig. Hours 12:00-20:00. One inst lamp batch,
 * one wave car, one blip, 1 Hz wave check.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import { mats } from '../render/Mats';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';

const CX = -116, CZ = -384;
const ROUND_T = 180, OPEN_H = 12, CLOSE_H = 20, NEAR = 400;
const CROSS_R = 7, RED_COST = 10, RED_HEAT = 25;
const WAVE_SPEED = 30 / 3.6; // 30 km/h in m/s
const LOOP = 164; // 4 x 41 m legs
const GREEN_AHEAD = 12, GREEN_BEHIND = 4, AMBER_AHEAD = 28, AMBER_BEHIND = 12;
// Start (-116,-384) -> 4 junctions -> back to start. Gate i is at 41*(i+1) m.
const PATH: [number, number][] = [[-116, -384], [-116, -343], [-75, -343], [-75, -384], [-116, -384]];
const JUNCTIONS: [number, number][] = [[-116, -343], [-75, -343], [-75, -384], [-116, -384]];

type Phase = 'green' | 'amber' | 'red';

export class TrafficLightGrandPrix implements System {
  static anchor = { x: CX, z: CZ, r: 100 };
  private group = new THREE.Group();
  private lamps!: InstBatch;
  private ring!: InstHandle;
  private beam!: InstHandle;
  private blip: Blip = { x: CX, z: CZ, color: '#3cdc5a', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private visible = false;
  private active = false;
  private idx = 0;
  private left = 0;
  private taken = 0;
  private greens = 0;
  private pot = 0;
  private waveCar: Vehicle | null = null;
  private waveDist = 0; // metres travelled by the wave (unwrapped)
  private waveAcc = 1; // >=1 triggers the 1 Hz wave check
  private wavePhase: Phase[] = ['red', 'red', 'red', 'red'];
  private lampKey = '';
  private wins = 0;
  private _m = new THREE.Matrix4();
  private _c = new THREE.Color();
  private _q = new THREE.Quaternion();
  private _up = new THREE.Vector3(0, 1, 0);

  constructor(private game: Game) {
    (game as any).trafficLightGrandPrix = this;
    this.group.name = 'traffic-light-grand-prix';
    this.group.userData.hero = true;
    game.gfx.scene.add(this.group);
    this.buildKit();
    // One inst batch: 3 lamps per junction (red / amber / green, stacked).
    this.lamps = inst.batch('orb', JUNCTIONS.length * 3, { owner: this.group, base: new THREE.Matrix4().makeScale(0.32, 0.32, 0.32) });
    for (let j = 0; j < JUNCTIONS.length; j++) {
      const [x, z] = JUNCTIONS[j];
      const px = x + (j === 1 || j === 2 ? 5.5 : j % 2 === 0 ? 5.5 : -5.5), pz = z + (j < 2 ? -5.5 : 5.5);
      for (let k = 0; k < 3; k++) this.lamps.setMatrixAt(j * 3 + k, this._m.makeTranslation(px, 3.6 - k * 0.75, pz));
    }
    this.ring = inst.add('ring', { x: CX, y: 0.08, z: CZ, scale: 3, color: 0x3cdc5a, owner: this.group });
    this.beam = inst.add('beam', { x: CX, y: 0, z: CZ, scale: 1.4, color: 0x3cdc5a, owner: this.group });
    this.beam.setVisible(false);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#8dff9a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed) this.end(false, 'You went down mid-race'); });
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'traffic-gp', name: 'TRAFFIC GP', glyph: 'T', bg: '#1e7a34',
        rows: () => [
          { t: 'Traffic Light Grand Prix', s: this.active ? `Junction ${this.idx + 1}/4 - ${Math.ceil(this.left)}s left - pot ${this.pot} dollars` : this.open() ? `Chase the 30 km/h green wave - green +${PAY.job} dollars to pot, all 4 green pays ${PAY.gig} dollars` : `Closed - ${OPEN_H}:00-${CLOSE_H}:00`, c: '#8dff9a' },
          { t: 'Start the race', s: this.active ? 'Race live' : `In your vehicle at ${CX}, ${CZ}`, act: () => this.start() },
        ],
      });
    } catch { /* phone optional */ }
  }

  private open(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= OPEN_H && h < CLOSE_H;
  }

  /** Metres the wave still has to travel (forward, 0..LOOP) to reach gate j. */
  private waveAhead(j: number): number {
    const gate = 41 * (j + 1);
    return (((gate - (this.waveDist % LOOP)) % LOOP) + LOOP) % LOOP;
  }

  private phaseFor(j: number): Phase {
    const d = this.waveAhead(j);
    if (d <= GREEN_AHEAD || d >= LOOP - GREEN_BEHIND) return 'green';
    if (d <= AMBER_AHEAD || d >= LOOP - AMBER_BEHIND) return 'amber';
    return 'red';
  }

  /** 1 Hz wave check: refresh every gate phase from the wave position. */
  private checkWave() {
    for (let j = 0; j < JUNCTIONS.length; j++) this.wavePhase[j] = this.phaseFor(j);
  }

  private phaseOf(j: number): Phase { return this.wavePhase[j] ?? 'red'; }

  private buildKit() {
    const parts: THREE.BufferGeometry[] = [];
    const paint = (g: THREE.BufferGeometry, hex: number) => {
      const c = new THREE.Color(hex), n = g.attributes.position.count, a = new Float32Array(n * 3);
      for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
      g.setAttribute('color', new THREE.BufferAttribute(a, 3));
      return g;
    };
    const box = (x: number, y: number, z: number, sx: number, sy: number, sz: number, hex: number) => {
      parts.push(paint(new THREE.BoxGeometry(sx, sy, sz).translate(x, y, z), hex));
    };
    const cyl = (x: number, y: number, z: number, r: number, h: number, hex: number, seg = 8) => {
      parts.push(paint(new THREE.CylinderGeometry(r, r * 1.15, h, seg).translate(x, y, z), hex));
    };
    // Light posts + housings at each junction, start banner arch, roadside cones.
    for (let j = 0; j < JUNCTIONS.length; j++) {
      const [x, z] = JUNCTIONS[j];
      const px = x + (j === 1 || j === 2 ? 5.5 : j % 2 === 0 ? 5.5 : -5.5), pz = z + (j < 2 ? -5.5 : 5.5);
      cyl(px, 2.1, pz, 0.14, 4.2, 0x2b343d, 6);
      box(px, 3.6, pz, 0.7, 2.6, 0.5, 0x1c2229);
      box(px, 2.55, pz, 0.9, 0.18, 0.66, 0xffd23f);
      for (const [dx, dz] of [[-4.5, -4.5], [4.5, -4.5], [-4.5, 4.5], [4.5, 4.5]] as const) {
        if ((j === 1 || j === 2) && dx === -4.5) continue; // keep cones off the x = -82 street
        cyl(x + dx, 0.45, z + dz, 0.3, 0.9, 0xff7a1a, 8);
      }
    }
    for (const dx of [-4.5, 4.5]) cyl(CX + dx, 2.6, CZ + 6, 0.16, 5.2, 0x2b343d, 6);
    box(CX, 5.3, CZ + 6, 10.4, 0.9, 0.18, 0x1e7a34);
    box(CX, 5.3, CZ + 6, 10.4, 0.22, 0.2, 0xffd23f);
    const geo = mergeGeometries(parts.map((g) => (g.index ? g.toNonIndexed() : g)), false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.75, metalness: 0.1 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
  }

  private start() {
    if (this.disposed || this.active || this.game.dead) return;
    if (!this.open()) { this.game.hud.toast('TRAFFIC LIGHT GRAND PRIX', `Closed - ${OPEN_H}:00-${CLOSE_H}:00`); return; }
    if (!this.game.player.vehicle) { this.game.hud.toast('TRAFFIC LIGHT GRAND PRIX', 'Get in a vehicle first - this is a driving race'); return; }
    const p = this.game.player.position;
    if (Math.hypot(p.x - CX, p.z - CZ) > 14) { this.game.hud.toast('TRAFFIC LIGHT GRAND PRIX', 'Drive to the start arch first'); return; }
    // A real TrafficLights system, when one appears, owns the light cycle;
    // this feature still races its own fallback loop either way.
    const lights = this.game.feature<{ debug?: () => unknown }>('TrafficLights');
    void lights;
    this.active = true; this.idx = 0; this.left = ROUND_T; this.taken = 0; this.greens = 0;
    this.pot = 0; this.waveDist = 0; this.waveAcc = 1;
    this.checkWave();
    this.spawnWaveCar();
    this.game.bus.emit('mission', { kind: 'start', id: 'traffic-light-grand-prix', text: 'Chase the 30 km/h green wave through 4 junctions' });
    this.game.hud.toast('TRAFFIC LIGHT GRAND PRIX', `Match the wave at 30 km/h - green +${PAY.job} dollars to the pot, red resets the pot and -10s, all 4 green banks ${PAY.gig} dollars`);
    this.sound('/assets/audio/kenney-interface-sounds/select_001.ogg', 0.5);
  }

  private spawnWaveCar() {
    this.dropWaveCar();
    try {
      this.waveCar = this.game.spawnVehicle('muscle', new THREE.Vector3(CX, 0.9, CZ), 0, 0xd81f2a);
      this.waveCar.driver = 'ai';
      this.waveCar.input.handbrake = true;
    } catch { this.waveCar = null; }
  }

  private dropWaveCar() {
    const v = this.waveCar; this.waveCar = null;
    if (v && !v.destroyed && this.game.player.vehicle !== v) { try { this.game.removeVehicle(v); } catch { /* already gone */ } }
  }

  /** Position along the closed loop for a travelled distance. */
  private pointAt(dist: number): { x: number; z: number; yaw: number } {
    let d = ((dist % LOOP) + LOOP) % LOOP;
    for (let i = 0; i < PATH.length - 1; i++) {
      const [ax, az] = PATH[i], [bx, bz] = PATH[i + 1];
      const len = Math.hypot(bx - ax, bz - az);
      if (d <= len) return { x: ax + (bx - ax) * (d / len), z: az + (bz - az) * (d / len), yaw: Math.atan2(bx - ax, bz - az) };
      d -= len;
    }
    return { x: CX, z: CZ, yaw: 0 };
  }

  private moveWaveCar() {
    const v = this.waveCar;
    if (!v || v.destroyed) return;
    const pt = this.pointAt(this.waveDist);
    try {
      v.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
      v.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
      v.body.setTranslation({ x: pt.x, y: 0.9, z: pt.z }, true);
      v.body.setRotation(this._q.setFromAxisAngle(this._up, pt.yaw), true);
    } catch { /* body gone */ }
  }

  private cross() {
    const j = JUNCTIONS[this.idx];
    if (!j) return;
    const phase = this.phaseOf(this.idx);
    if (phase === 'green') {
      this.greens++;
      this.pot += PAY.job;
      this.game.hud.toast(`GREEN! JUNCTION ${this.idx + 1}/4`, `On the wave - pot +${PAY.job} dollars (pot ${this.pot})`);
      this.sound('/assets/audio/kenney-interface-sounds/success_001.ogg', 0.6);
    } else if (phase === 'amber') {
      this.game.hud.toast(`AMBER - JUNCTION ${this.idx + 1}/4`, 'Wave close but not green - no pay, pot kept');
      this.sound('/assets/audio/kenney-interface-sounds/select_001.ogg', 0.4);
    } else {
      this.pot = 0;
      this.left -= RED_COST;
      this.game.wanted.addHeat(RED_HEAT);
      this.game.hud.toast(`RED LIGHT - JUNCTION ${this.idx + 1}/4`, `Wave missed - pot reset, -${RED_COST}s and +${RED_HEAT} heat`);
      this.sound('/assets/audio/kenney-interface-sounds/error_001.ogg', 0.6);
    }
    this.taken++;
    this.idx++;
    if (this.idx >= JUNCTIONS.length) this.finish();
  }

  private finish() {
    this.active = false; this.dropWaveCar();
    if (this.greens >= JUNCTIONS.length) {
      this.wins++;
      this.game.bus.emit('cash', { amount: this.pot + PAY.gig, reason: 'traffic light grand prix - all 4 green' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'traffic-light-grand-prix', text: `All 4 gates on green - pot ${this.pot} + ${PAY.gig} gig bonus` });
      this.game.hud.toast('GREEN WAVE BANKED!', `All 4 gates on green - +${this.pot + PAY.gig} dollars (pot ${this.pot} + gig ${PAY.gig})`);
      this.sound('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', 0.6);
    } else if (this.pot > 0) {
      this.game.bus.emit('cash', { amount: this.pot, reason: 'traffic light grand prix pot' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'traffic-light-grand-prix', text: `${this.greens}/4 gates on green - pot banked` });
      this.game.hud.toast('POT BANKED', `${this.greens}/4 gates on green - +${this.pot} dollars (missed the gig)`);
      this.sound('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', 0.6);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'traffic-light-grand-prix', text: 'No green gates banked' });
      this.game.hud.toast('WAVE MISSED', 'No pot banked - ride the wave at 30 km/h next time');
    }
    this.pot = 0;
    this.setHud('');
  }

  private end(ok: boolean, why: string) {
    if (!this.active) return;
    this.active = false; this.dropWaveCar();
    if (!ok) {
      this.game.bus.emit('mission', { kind: 'fail', id: 'traffic-light-grand-prix', text: why });
      this.game.hud.toast('RACE OVER', why);
    }
    this.setHud('');
  }

  private syncLamps() {
    const key = this.wavePhase.join(',');
    if (key === this.lampKey) return;
    this.lampKey = key;
    for (let j = 0; j < JUNCTIONS.length; j++) {
      const ph = this.phaseOf(j);
      const lit = ph === 'green' ? 2 : ph === 'amber' ? 1 : 0;
      for (let k = 0; k < 3; k++) {
        const on = k === lit;
        this.lamps.setColorAt(j * 3 + k, this._c.setHex(k === 0 ? (on ? 0xff3b30 : 0x5a1a16) : k === 1 ? (on ? 0xffb020 : 0x5a4316) : (on ? 0x2ee86b : 0x164a2a)));
      }
    }
    this.lamps.visible = true;
  }

  private sound(path: string, volume: number) {
    try { (this.game as any).audio?.play(path, { volume }); } catch { /* optional */ }
  }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const near = Math.hypot(cam.x - CX, cam.z - CZ) < NEAR;
    this.visible = near;
    this.group.visible = near;
    if (!near) { this.setHud(''); return; }
    // Wave advances smoothly; gate phases refresh on the 1 Hz check below.
    if (this.active) this.waveDist += dt * WAVE_SPEED;
    else this.waveDist = this.game.time * WAVE_SPEED;
    this.waveAcc += dt;
    if (this.waveAcc >= 1) { this.waveAcc = 0; this.checkWave(); }
    this.syncLamps();
    const p = this.game.player.position;
    const inVehicle = !!this.game.player.vehicle;

    if (!this.active) {
      this.beam.setVisible(false);
      this.ring.set(CX, 0.08, CZ, 3.4 + Math.sin(this.game.time * 3) * 0.3);
      this.ring.setColor(this.open() ? 0x3cdc5a : 0x5a6a72);
      this.ring.setVisible(true);
      this.blip.x = CX; this.blip.z = CZ; this.blip.color = this.open() ? '#3cdc5a' : '#5a6a72'; this.blip.size = 8;
      if (Math.hypot(p.x - CX, p.z - CZ) < 40) this.game.frameBlips.push(this.blip);
      if (!this.game.dead && inVehicle && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 196) {
        (this.game as any).interact?.offer({
          id: 'traffic-gp-start', x: CX, y: 1, z: CZ, r: 14, priority: 4, vehicleOk: true,
          label: this.open() ? `Start Traffic Light Grand Prix - chase the 30 km/h green wave, all 4 green pays ${PAY.gig} dollars` : `Traffic Light Grand Prix (closed - ${OPEN_H}:00-${CLOSE_H}:00)`,
          act: () => this.start(),
        });
      }
      this.setHud(this.open()
        ? `TRAFFIC LIGHT GRAND PRIX - match the wave at 30 km/h: green +${PAY.job} to pot, red resets pot -10s, all 4 green banks ${PAY.gig}${this.wins ? ` - waves banked ${this.wins}` : ''}`
        : `TRAFFIC LIGHT GRAND PRIX - closed (open ${OPEN_H}:00-${CLOSE_H}:00) - hour ${Math.floor(this.game.gfx.timeOfDay)}:00`);
      return;
    }

    this.left -= dt;
    if (this.left <= 0) { this.end(false, `Out of time on junction ${this.idx + 1} of 4`); return; }
    if (!inVehicle) { this.end(false, 'You left your vehicle mid-race'); return; }
    this.moveWaveCar();
    const j = JUNCTIONS[this.idx];
    if (!j) { this.finish(); return; }
    const ph = this.phaseOf(this.idx);
    const pulse = 3 + Math.sin(this.game.time * 4) * 0.35;
    this.ring.set(j[0], 0.08, j[1], pulse);
    this.ring.setColor(ph === 'green' ? 0x2ee86b : ph === 'amber' ? 0xffb020 : 0xff3b30);
    this.ring.setVisible(true);
    this.beam.setTRS(j[0], 0, j[1], 1.5, 14, 1.5, 0);
    this.beam.setColor(ph === 'green' ? 0x2ee86b : ph === 'amber' ? 0xffb020 : 0xff3b30);
    this.beam.setVisible(true);
    this.blip.x = j[0]; this.blip.z = j[1];
    this.blip.color = ph === 'green' ? '#2ee86b' : ph === 'amber' ? '#ffb020' : '#ff3b30';
    this.blip.size = 10;
    this.game.frameBlips.push(this.blip);
    if ((p.x - j[0]) ** 2 + (p.z - j[1]) ** 2 < CROSS_R * CROSS_R) this.cross();
    const mins = Math.floor(Math.max(0, this.left) / 60), secs = Math.floor(Math.max(0, this.left) % 60);
    this.setHud(`GATE ${this.idx + 1}/4 - ${ph.toUpperCase()} - wave ${Math.round(this.waveAhead(this.idx))}m away - ${Math.round(Math.hypot(p.x - j[0], p.z - j[1]))}m to gate - pot ${this.pot} dollars (${this.greens}/4 green) - ${mins}:${String(secs).padStart(2, '0')} left`);
  }

  busy(): boolean { return this.active; }

  debug() {
    return {
      active: this.active, visible: this.visible, idx: this.idx, taken: this.taken, greens: this.greens, pot: this.pot,
      timeLeft: Math.max(0, Math.round(this.left * 10) / 10), phase: this.active ? this.phaseOf(this.idx) : null,
      waveDist: Math.round(this.waveDist * 10) / 10, waveSpeedKmh: 30, waveAhead: this.active ? Math.round(this.waveAhead(this.idx)) : null,
      open: this.open(), wins: this.wins, x: CX, z: CZ,
    };
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.dropWaveCar();
    this.setHud('');
    this.hud?.remove(); this.hud = null;
    try { this.lamps.dispose(); this.ring.remove(); this.beam.remove(); } catch { /* already gone */ }
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    delete (this.game as any).trafficLightGrandPrix;
  }
}

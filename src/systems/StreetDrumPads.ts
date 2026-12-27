/**
 * S1894 - Street Drum Pads: play the beat with your wheels.
 * 12:00-20:00 at the x=82 road, z=328. Twenty-four coloured pads run north
 * along the lanes. While a run is live one pad is lit and pulses on the beat
 * (0.55 s): driving over it inside the beat window plays its drum and banks
 * the groove; hitting it between beats is a flat thud, costs 10 s and breaks
 * the combo. Twenty on-beat hits in 3 minutes pays PAY.gig; a crash over
 * 8 m/s adds 10 heat. One car, one pad batch, one blip, pad check at 10 Hz.
 * Show spot: 93,2,305,14,93,2,305.
 * IDLE: only the pavement dressing and round drum skins with wooden rims at
 * (93, 305). The road gantry and the start-line beam (underside 6.75 m) are
 * run only, in dynGroup.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';

const CX = 82, CZ = 328;          // road centre / start line
const SX = 93, SZ = 305;          // sidewalk dressing, 23 m south of the start line: 11 m off both road lines
const NEAR = 300;
const N = 24, NEED = 20, DURATION = 180;
const OPEN_H = 12, CLOSE_H = 20;
const BEAT = 0.55, BEAT_WIN = 0.18; // 109 BPM, +/-0.18 s counts as on the beat
const _m = new THREE.Matrix4();
const _c = new THREE.Color();
const _pos = new THREE.Vector3();

interface Drum { name: string; color: number; sound: string }
const DRUMS: Drum[] = [
  { name: 'KICK', color: 0xff3355, sound: '/assets/audio/kenney-impact-sounds/impactMetal_heavy_000.ogg' },
  { name: 'SNARE', color: 0xff9a1f, sound: '/assets/audio/kenney-impact-sounds/impactWood_heavy_000.ogg' },
  { name: 'HAT', color: 0xffd23f, sound: '/assets/audio/kenney-impact-sounds/impactGeneric_light_000.ogg' },
  { name: 'TOM', color: 0x35e0ff, sound: '/assets/audio/kenney-impact-sounds/impactWood_medium_000.ogg' },
];
const THUD = '/assets/audio/kenney-impact-sounds/impactMetal_light_000.ogg';

export class StreetDrumPads implements System {
  static anchor = { x: CX, z: CZ, r: 140 };

  private group = new THREE.Group();
  private dynGroup = new THREE.Group();
  private pads!: InstBatch;
  private startRing!: InstHandle;
  private blip: Blip = { x: CX, z: CZ, color: '#ff3355', size: 10 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private timeLeft = 0;
  private runT = 0;
  private prevPhase = 0;
  private hits = 0;
  private combo = 0;
  private target = 0;
  private padLock = 0;
  private checkAcc = 0;
  private cooldown = 0;
  private runs = 0;
  private car: Vehicle | null = null;
  private fallbackCar: THREE.Mesh | null = null;
  private fallbackGeo: THREE.BufferGeometry | null = null;
  private done: boolean[] = new Array(N).fill(false);
  private dimColors: THREE.Color[] = [];
  private brightColors: THREE.Color[] = [];

  constructor(private game: Game) {
    (game as any).streetDrumPads = this;
    this.group.name = 'street-drum-pads';
    this.dynGroup.name = 'street-drum-pads-dyn'; // pads + run car: hidden until a groove starts
    this.build();
    this.game.gfx.scene.add(this.group);
    this.game.gfx.scene.add(this.dynGroup);
    this.dynGroup.visible = false;
    this.startRing = inst.add('ring', { x: SX, y: 0.06, z: SZ, scale: 3, color: 0xff3355, owner: this.group });
    this.pads = inst.batch('disc', N, { owner: this.dynGroup, base: new THREE.Matrix4().makeScale(2.4, 1, 2.4) });
    for (let i = 0; i < N; i++) {
      const col = DRUMS[i % DRUMS.length].color;
      this.dimColors.push(new THREE.Color(col).multiplyScalar(0.28));
      this.brightColors.push(new THREE.Color(col));
    }
    this.placePads();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
    this.game.bus.on('impact', (e: any) => this.onImpact(e));
    try {
      const phone = (this.game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'drum-pads', name: 'DRUM PADS', glyph: 'D', bg: '#8a1f3a',
        rows: () => [
          { t: 'Street Drum Pads', s: this.active ? `${this.hits}/${NEED} on the beat - ${Math.ceil(Math.max(0, this.timeLeft))}s left` : `${OPEN_H}:00-${CLOSE_H}:00 - ${NEED} pads on the beat, +${PAY.gig} dollars`, c: '#ff3355' },
          { t: 'Start the groove', s: this.active ? 'Groove live' : 'Drive the tempo', act: () => this.start() },
        ],
      });
    } catch { /* phone optional */ }
  }

  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= OPEN_H && h < CLOSE_H; }
  private padPos(i: number): [number, number] { return [CX + (i % 2 === 0 ? -3.4 : 3.4), CZ - 14 - i * 14]; }

  private build() {
    // Run only: the road gantry and the start-line beam live in dynGroup.
    props.add(this.dynGroup, 'gantry', { x: CX, z: CZ, text: 'DRUM PADS', color: 0xff3355 });
    props.add(this.group, 'neon', { x: SX, y: 4.2, z: SZ, rotY: -Math.PI / 2, text: 'DRUM', color: 0xff3355 });
    props.add(this.group, 'cones', { x: SX, z: SZ - 6, rotY: Math.PI / 2, color: 0xff9a1f });
    props.add(this.group, 'cones', { x: SX, z: SZ + 6, rotY: -Math.PI / 2, color: 0xff9a1f });
    props.add(this.group, 'stall', { x: SX, z: SZ - 14, rotY: -Math.PI / 2, text: 'DRUM CREW', color: 0xff9a1f });
    props.add(this.group, 'lamp', { x: SX, z: SZ + 12 });
    props.add(this.group, 'crates', { x: SX, z: SZ - 20, rotY: 0.3 });
    props.add(this.group, 'floodlight', { x: CX + 12, z: SZ - 8, rotY: -0.4 });
    // Run only: merged sign posts flanking the start line, beam underside
    // 6.75 m above the street (was 4.1 m).
    const parts: THREE.BufferGeometry[] = [];
    const push = (g: THREE.BufferGeometry, hex: number, x: number, y: number, z: number) => { g.translate(x, y, z); parts.push(this.tint(g.toNonIndexed(), hex)); };
    push(new THREE.BoxGeometry(0.3, 7.2, 0.3), 0x2a2f36, CX - 5, 3.6, SZ + 2);
    push(new THREE.BoxGeometry(0.3, 7.2, 0.3), 0x2a2f36, CX + 5, 3.6, SZ + 2);
    push(new THREE.BoxGeometry(10.4, 0.3, 0.3), 0x181c22, CX, 6.9, SZ + 2);
    push(new THREE.BoxGeometry(10.4, 0.12, 0.12), 0xff3355, CX, 6.62, SZ + 1.8);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.6, metalness: 0.4 }));
      mesh.name = 'drum-pads-frame'; mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.dynGroup.add(mesh);
    }
    this.buildDayDrums();
  }

  private buildDayDrums() {
    // All-day pavement dressing: four round drum skins with wooden rims,
    // one merged mesh, on the pavement east of the road (x=93).
    const parts: THREE.BufferGeometry[] = [];
    const push = (g: THREE.BufferGeometry, hex: number, x: number, y: number, z: number) => { g.translate(x, y, z); parts.push(this.tint(g.toNonIndexed(), hex)); };
    const skins = [0xf3e6c8, 0xd97b3f, 0x5a8a5a, 0xc9ced6];
    for (let i = 0; i < 4; i++) {
      const x = SX + (i % 2 ? 1.6 : -1.6), z = SZ - 4 + i * 3.4, r = 0.55 + (i % 2) * 0.15;
      push(new THREE.CylinderGeometry(r, r * 0.85, 0.55, 16), 0x6b4a33, x, 0.28, z); // wooden shell
      push(new THREE.CylinderGeometry(r + 0.06, r + 0.06, 0.06, 16), skins[i], x, 0.58, z); // drum skin
      push(new THREE.CylinderGeometry(r + 0.1, r + 0.1, 0.07, 16), 0x8a5a2e, x, 0.5, z); // wooden rim
      push(new THREE.CylinderGeometry(r * 0.18, r * 0.18, 0.1, 10), 0x8a5a2e, x, 0.62, z); // centre boss
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.8, metalness: 0 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
  }

  private tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
    const n = g.attributes.position.count, arr = new Float32Array(n * 3), c = new THREE.Color(hex);
    for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
    g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
    return g;
  }

  private placePads() {
    for (let i = 0; i < N; i++) {
      const [x, z] = this.padPos(i);
      _m.makeTranslation(x, 0.05, z);
      this.pads.setMatrixAt(i, _m);
      this.pads.setColorAt(i, this.dimColors[i] ?? new THREE.Color(0x555555));
    }
  }

  private snd(path: string, vol: number, x: number, z: number) {
    try { (this.game as any).audio?.play(path, { volume: vol, position: _pos.set(x, 1, z) }); } catch { /* optional */ }
  }

  private carKind(): string { return 'sports' in VEHICLE_SPECS ? 'sports' : 'sedan'; }

  private spawnCar(): void {
    this.clearCar();
    const spawn = (this.game as any).spawnVehicle as ((k: string, p: THREE.Vector3, y: number, c: number) => Vehicle) | undefined;
    if (typeof spawn === 'function') {
      try {
        const v = spawn.call(this.game, this.carKind(), new THREE.Vector3(CX, 0.9, CZ + 12), Math.PI, 0xff3355);
        v.input.handbrake = true;
        this.car = v;
        return;
      } catch { /* fall through to the local drum car */ }
    }
    if (!this.fallbackGeo) {
      const parts: THREE.BufferGeometry[] = [];
      const push = (g: THREE.BufferGeometry, hex: number, px: number, py: number, pz: number) => { g.translate(px, py, pz); parts.push(this.tint(g.toNonIndexed(), hex)); };
      push(new THREE.BoxGeometry(1.8, 0.55, 4.3), 0xff3355, 0, 0.55, 0);
      push(new THREE.BoxGeometry(1.6, 0.5, 2.1), 0x181c22, 0, 1.05, -0.2);
      push(new THREE.BoxGeometry(1.9, 0.18, 4.5), 0x0d0f12, 0, 0.25, 0);
      const geo = mergeGeometries(parts, false);
      parts.forEach((g) => g.dispose());
      if (geo) this.fallbackGeo = geo;
    }
    if (this.fallbackGeo) {
      this.fallbackCar = new THREE.Mesh(this.fallbackGeo, mats.std({ vertexColors: true, roughness: 0.5, metalness: 0.3 }));
      this.fallbackCar.position.set(CX, 0, CZ + 12);
      this.fallbackCar.rotation.y = Math.PI;
      this.fallbackCar.castShadow = false;
      this.dynGroup.add(this.fallbackCar);
    }
  }

  private clearCar() {
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) {
      try { this.game.removeVehicle(this.car); } catch { /* already gone */ }
    }
    this.car = null;
    if (this.fallbackCar) { this.dynGroup.remove(this.fallbackCar); this.fallbackCar = null; }
  }

  start() { this.startRun(); }

  private startRun() {
    if (this.disposed || this.active || this.cooldown > 0 || this.game.dead) return;
    if (!this.open()) { this.game.hud.toast('DRUM PADS CLOSED', `Street Drum Pads run ${OPEN_H}:00-${CLOSE_H}:00`); return; }
    this.active = true;
    this.timeLeft = DURATION; this.runT = 0; this.prevPhase = 0;
    this.hits = 0; this.combo = 0; this.target = 0; this.padLock = 0; this.checkAcc = 0;
    this.done.fill(false);
    this.dynGroup.visible = true;
    if (!this.game.player.vehicle) this.spawnCar();
    this.placePads();
    this.game.bus.emit('mission', { kind: 'start', id: 'street-drum-pads', text: `Drive ${NEED} drum pads on the beat` });
    this.game.hud.toast('GROOVE STARTED!', `Hit ${NEED} pads on the beat - ${PAY.gig} dollars`);
    this.snd('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', 0.5, SX, SZ);
  }

  private onBeat(phase: number): boolean { return phase <= BEAT_WIN || phase >= BEAT - BEAT_WIN; }

  private hitPad(i: number, phase: number) {
    const [x, z] = this.padPos(i);
    if (this.onBeat(phase)) {
      this.hits++; this.combo++;
      this.done[i] = true;
      this.pads.setColorAt(i, new THREE.Color(0x3cdc5a));
      this.snd(DRUMS[i % DRUMS.length].sound, 0.65, x, z);
      if (this.combo > 1) this.game.hud.toast(`${DRUMS[i % DRUMS.length].name}!`, `${this.hits}/${NEED} - combo x${this.combo}`);
      if (this.hits >= NEED) { this.finish(true); return; }
      this.target++;
      if (this.target >= N) { this.target = 0; this.done.fill(false); this.placePads(); }
      this.padLock = 0.8;
    } else {
      this.timeLeft = Math.max(0, this.timeLeft - 10);
      this.combo = 0;
      this.padLock = 0.7;
      this.game.hud.toast('OFF BEAT!', '-10 s - thud, not a drum. Wait for the pulse.');
      this.snd(THUD, 0.6, x, z);
      if (this.timeLeft <= 0) this.finish(false);
    }
  }

  private onImpact(e: any) {
    if (this.disposed || !this.active || e?.vehicle !== this.game.player.vehicle) return;
    const v = this.game.player.vehicle;
    if (v && Math.abs(v.speed) > 8) {
      try { this.game.wanted?.addHeat(10); } catch { /* heat optional */ }
      this.game.hud.toast('CRASH!', '+10 heat - the crowd scatters');
    }
  }

  private finish(ok: boolean) {
    this.runs++;
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'street drum pads groove' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'street-drum-pads', text: `${this.hits}/${NEED} pads on the beat, +${PAY.gig} dollars` });
      this.game.hud.toast('GROOVE BANKED!', `${this.hits}/${NEED} pads - +${PAY.gig} dollars`);
      this.snd('/assets/audio/kenney-interface-sounds/success_001.ogg', 0.6, SX, SZ);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'street-drum-pads', text: `Out of time - ${this.hits}/${NEED} pads on the beat` });
      this.game.hud.toast('BEAT LOST', `${this.hits}/${NEED} pads - needed ${NEED}`);
      this.snd('/assets/audio/kenney-interface-sounds/error_001.ogg', 0.5, SX, SZ);
    }
    this.stop();
  }

  stop() {
    if (!this.active) return;
    this.active = false;
    this.clearCar();
    this.dynGroup.visible = false;
    this.placePads();
    this.setHud('');
    this.cooldown = 10;
  }

  busy(): boolean { return this.active; }

  debug() {
    return {
      active: this.active, visible: this.group.visible || this.dynGroup.visible,
      open: this.open(), hits: this.hits, need: NEED, total: N,
      target: this.target, combo: this.combo,
      timeLeft: this.active ? Math.max(0, Math.round(this.timeLeft * 10) / 10) : 0,
      runs: this.runs, hasCar: !!this.car, fallbackCar: !!this.fallbackCar, x: CX, z: CZ,
    };
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    if (this.disposed) return;
    if (this.cooldown > 0) this.cooldown -= dt;
    const cam = this.game.gfx.camera.position;
    if (Math.hypot(cam.x - CX, cam.z - CZ) >= NEAR) {
      this.group.visible = false;
      this.dynGroup.visible = false;
      if (!this.active) this.setHud('');
      return;
    }
    this.group.visible = true;
    const p = this.game.player.position;
    const nearStart = Math.hypot(p.x - SX, p.z - SZ) < 7.5;
    if (!this.active) {
      this.startRing.set(SX, 0.06, SZ, 3 + Math.sin(this.game.time * 3) * 0.3);
      this.startRing.setColor(this.open() ? 0xff3355 : 0x666666);
      this.startRing.setVisible(true);
      this.blip.x = SX; this.blip.z = SZ; this.blip.color = this.open() ? '#ff3355' : '#888888'; this.blip.size = 10;
      this.game.frameBlips.push(this.blip);
      if (!this.game.dead && nearStart) {
        if (this.open() && this.cooldown <= 0) {
          (this.game as any).interact?.offer({
            id: 'street-drum-pads-start', x: SX, y: 1, z: SZ, r: 7.5, priority: 4, vehicleOk: true,
            label: `Start the groove - ${NEED} pads on the beat, +${PAY.gig} dollars`,
            act: () => this.startRun(),
          });
        } else if (this.cooldown > 0) this.setHud(`DRUM PADS - next groove in ${Math.ceil(Math.max(0, this.cooldown))}s`);
        else this.setHud(`DRUM PADS - ${OPEN_H}:00-${CLOSE_H}:00 - the beat starts on the hour`);
      } else this.setHud('');
      return;
    }
    this.dynGroup.visible = true;
    this.timeLeft -= dt;
    this.runT += dt;
    if (this.padLock > 0) this.padLock -= dt;
    if (this.timeLeft <= 0) { this.finish(false); return; }
    const phase = this.runT % BEAT;
    if (phase < this.prevPhase) this.snd('/assets/audio/kenney-interface-sounds/click_001.ogg', 0.12, SX, SZ); // metronome tick
    this.prevPhase = phase;
    // Pulse the target pad on the beat, keep the rest dim.
    const pulse = this.onBeat(phase) ? 1 : 0.55;
    _m.makeTranslation(this.padPos(this.target)[0], 0.06, this.padPos(this.target)[1]);
    this.pads.setMatrixAt(this.target, _m);
    this.pads.setColorAt(this.target, _c.copy(this.brightColors[this.target]).multiplyScalar(pulse));
    this.blip.x = this.padPos(this.target)[0]; this.blip.z = this.padPos(this.target)[1];
    this.blip.color = '#ff3355'; this.blip.size = 10;
    this.game.frameBlips.push(this.blip);
    // Pad check at 10 Hz, only while driving.
    this.checkAcc += dt;
    if (this.checkAcc >= 0.1) {
      this.checkAcc = 0;
      const v = this.game.player.vehicle;
      if (v && !v.destroyed && this.padLock <= 0) {
        const [x, z] = this.padPos(this.target);
        const dx = p.x - x, dz = p.z - z;
        if (dx * dx + dz * dz < 7.3) this.hitPad(this.target, phase);
      }
    }
    if (!this.active) return;
    const mins = Math.floor(Math.max(0, this.timeLeft) / 60), secs = Math.floor(Math.max(0, this.timeLeft) % 60);
    const drum = DRUMS[this.target % DRUMS.length].name;
    this.setHud(`DRUMS ${this.hits}/${NEED} - ${mins}:${String(secs).padStart(2, '0')} - next ${drum}${this.combo > 1 ? ` - combo x${this.combo}` : ''}`);
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.clearCar();
    try { this.startRing.remove(); this.pads.dispose(); } catch { /* already gone */ }
    this.game.gfx.scene.remove(this.group);
    this.game.gfx.scene.remove(this.dynGroup);
    if (this.fallbackGeo) { this.fallbackGeo.dispose(); this.fallbackGeo = null; }
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).streetDrumPads;
  }
}

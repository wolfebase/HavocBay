/**
 * S1028 - Meter Max Heist: run the meter into the red, ditch the fare.
 * At the (82, 41) taxi rank, hours 12:00-23:00, a vehicleOk offer starts a
 * 4-minute fare: 4 blipped detour stops in order, hold 1.5 s at each to run
 * the meter up (PAY.petty each, +25% while wanted), finishing pays PAY.big.
 * A fare-chaser ped follows the route; caught within 3 m costs 10 s. The
 * real Bayline Taxi HQ is at (-123, -287) - this rank is its midline stop,
 * so the heist works at the show spot. One taxi car, one ped, one blip.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';
import { props } from '../render/PropKit';

const CX = 82, CZ = 41;
const PARK_X = CX + 11.5, PARK_Z = CZ; // waiting taxi on the pavement east of the x=82 street, parallel to it
const RUN_SECONDS = 240;
const COUNT = 4;
const HOLD = 1.5;
const CATCH_RANGE = 3;
const CATCH_COST = 10;
const NEAR = 300;
const START_R = 12;
const STOP_R = 5;
const CHASER_SPEED = 5.4;
const OFFSETS: readonly (readonly [number, number])[] = [[0, 41], [41, 0], [-41, 0], [0, -41]];

export class MeterMaxHeist implements System {
  static anchor = { x: CX, z: CZ, r: 90 };
  private group = new THREE.Group();
  private homeRing!: InstHandle;
  private stopRing!: InstHandle;
  private stopBeam!: InstHandle;
  private chaserDot!: InstHandle;
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private running = false;
  private index = 0;
  private timeLeft = 0;
  private earned = 0;
  private runs = 0;
  private meter = 0;
  private catchCd = 0;
  private catches = 0;
  private points: { x: number; z: number }[] = [];
  private taxi: Vehicle | null = null;
  private taxiKind: string;
  private chaser: CharacterModel | null = null;
  private chaserPos = new THREE.Vector3(CX, 0, CZ + 8);
  private chaserYaw = 0;
  private barrierMesh: THREE.Mesh | null = null; // lane barrier: run-only, never idle across the x=82 road
  private rankMeshes: THREE.Mesh[] = []; // kerb stripes + sign post on the road: run-only, never idle in a lane

  constructor(private game: Game) {
    (game as any).meterMaxHeist = this;
    this.group.name = 'meter-max-heist';
    game.gfx.scene.add(this.group);
    this.taxiKind = 'taxi' in VEHICLE_SPECS ? 'taxi' : this.pickKind(['sedan', 'van', 'suv']);
    this.buildRank();
    this.homeRing = inst.add('ring', { x: PARK_X, y: 0.06, z: PARK_Z, scale: 4.5, color: 0xffd23f, owner: this.group });
    this.stopRing = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 3, color: 0xff3355, owner: this.group, visible: false });
    this.stopBeam = inst.add('beam', { x: CX, y: 0, z: CZ, sx: 0.6, sy: 9, sz: 0.6, color: 0xff3355, owner: this.group, visible: false });
    this.chaserDot = inst.add('orb', { x: CX, y: 1.6, z: CZ, scale: 0.35, color: 0xff3355, owner: this.group, visible: false });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.endRun(false, 'Busted - fare over'); });
    this.spawnTaxi();
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'meter-max', name: 'METER MAX HEIST', glyph: 'M', bg: '#7a5a00',
        rows: () => [
          { t: 'Meter Max Heist', s: this.running ? `Detour ${this.index + 1}/${COUNT} - ${Math.ceil(this.timeLeft)}s left` : this.isOpen() ? 'Open 12:00-23:00 - drive to the rank' : 'Closed - opens 12:00', c: '#ffd23f' },
          { t: 'Start a fare', s: this.running ? 'Fare live' : `4 detours - finish pays ${PAY.big} dollars`, act: () => { if (!this.running && this.isOpen()) this.startRun(); } },
        ],
      });
    } catch { /* phone optional */ }
  }

  private pickKind(prefs: string[]): string {
    for (const k of prefs) if (k in VEHICLE_SPECS) return k;
    return Object.keys(VEHICLE_SPECS)[0] ?? 'sedan';
  }
  private isOpen(): boolean { const h = this.game.gfx.timeOfDay; return h >= 12 && h < 23; }
  private addHeat(h: number) { try { this.game.wanted?.addHeat?.(h); } catch { /* wanted optional */ } }
  private wantedLevel(): number { try { return this.game.wanted?.level ?? 0; } catch { return 0; } }

  private buildRank() {
    const yellow: THREE.BufferGeometry[] = []; const dark: THREE.BufferGeometry[] = [];
    const add = (list: THREE.BufferGeometry[], x: number, y: number, z: number, w: number, h: number, d: number) => {
      const g = new THREE.BoxGeometry(w, h, d).toNonIndexed(); g.translate(x, y, z); list.push(g);
    };
    // Road dressing (kerb stripes + sign post): shown only while a fare runs.
    // Idle they would stand in the x=82 lanes, so the rank is dressed on the
    // pavement instead (PropKit sign below, taxi ring at PARK_X).
    for (let i = 0; i < 4; i++) add(yellow, CX - 4.5, 0.08, CZ - 2.5 + i * 1.4, 3, 0.16, 0.5);
    add(dark, CX + 5.5, 1.2, CZ, 0.3, 2.4, 0.3);
    const mk = (parts: THREE.BufferGeometry[], mat: THREE.Material): THREE.Mesh | null => {
      const geo = mergeGeometries(parts, false); parts.forEach((g) => g.dispose());
      if (!geo) return null;
      const mesh = new THREE.Mesh(geo, mat); mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix(); this.group.add(mesh);
      return mesh;
    };
    for (const m of [mk(yellow, mats.std({ color: 0xf2c531, roughness: 0.6 })), mk(dark, mats.std({ color: 0x22242a, roughness: 0.6 }))]) {
      if (m) { m.visible = false; this.rankMeshes.push(m); }
    }
    // Idle dressing on the pavement east of the street (11.5 m off the lane).
    props.add(this.group, 'sign', { x: PARK_X, z: PARK_Z + 5, rotY: Math.PI, text: 'METER MAX', color: 0xffd23f });
    // Yellow/black lane barrier: built separately and shown ONLY while a fare
    // runs - idle it must not block the x=82 carriageway at (81, 40).
    const by: THREE.BufferGeometry[] = []; const bd: THREE.BufferGeometry[] = [];
    add(by, CX, 1.4, CZ - 4.5, 7, 0.35, 0.3);
    add(by, CX - 3.2, 0.7, CZ - 4.5, 0.25, 1.4, 0.25); add(by, CX + 3.2, 0.7, CZ - 4.5, 0.25, 1.4, 0.25);
    add(bd, CX - 2.4, 1.4, CZ - 4.5, 0.9, 0.4, 0.32); add(bd, CX, 1.4, CZ - 4.5, 0.9, 0.4, 0.32); add(bd, CX + 2.4, 1.4, CZ - 4.5, 0.9, 0.4, 0.32);
    const paint = (list: THREE.BufferGeometry[], hex: number) => {
      const c = new THREE.Color(hex);
      for (const g of list) {
        const n = g.attributes.position.count;
        const arr = new Float32Array(n * 3);
        for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
        g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
      }
    };
    paint(by, 0xf2c531); paint(bd, 0x22242a);
    const parts: THREE.BufferGeometry[] = [...by, ...bd];
    const geo = mergeGeometries(parts, false); parts.forEach((g) => g.dispose());
    if (geo) {
      // One vertex-coloured merge keeps the yellow/black stripes in one mesh.
      this.barrierMesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.6 }));
      this.barrierMesh.castShadow = false; this.barrierMesh.receiveShadow = true;
      this.barrierMesh.matrixAutoUpdate = false; this.barrierMesh.updateMatrix();
      this.barrierMesh.visible = false;
      this.group.add(this.barrierMesh);
    }
  }

  private spawnTaxi() {
    if (this.taxi && !this.taxi.destroyed) return;
    this.taxi = null;
    try {
      const v = this.game.spawnVehicle(this.taxiKind, new THREE.Vector3(PARK_X, 0.9, PARK_Z), 0, 0xf2c531);
      v.input.handbrake = true; v.input.throttle = 0; v.input.steer = 0;
      this.taxi = v;
    } catch { /* no taxi this load - the fare still runs in any car */ }
  }
  private clearTaxi() {
    if (this.taxi && !this.taxi.destroyed && this.game.player.vehicle !== this.taxi) {
      try { this.taxi.input.handbrake = true; this.game.removeVehicle(this.taxi); } catch { /* gone */ }
    }
    this.taxi = null;
  }

  private startRun() {
    if (this.disposed || this.running || this.game.dead || !this.isOpen()) return;
    if (!this.taxi || this.taxi.destroyed) this.spawnTaxi();
    this.points = OFFSETS.map(([dx, dz]) => ({ x: CX + dx + (Math.random() - 0.5) * 8, z: CZ + dz + (Math.random() - 0.5) * 8 }));
    this.running = true; this.barrierMesh && (this.barrierMesh.visible = true); this.index = 0; this.timeLeft = RUN_SECONDS;
    this.earned = 0; this.meter = 0; this.catches = 0; this.catchCd = 0;
    this.chaserPos.set(CX, 0, CZ + 10);
    this.makeChaser();
    this.addHeat(30);
    this.game.bus.emit('mission', { kind: 'start', id: 'meter-max-heist', text: 'Run the meter through 4 detours - finish pays big' });
    this.game.hud.toast('METER MAX HEIST', `4 detours in 4 minutes - finish pays ${PAY.big} dollars, wanted pays +25%`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/select_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
  }

  private makeChaser() {
    if (this.chaser) return;
    const m = new CharacterModel(MODELS.man);
    m.applyLook(randomLook('gang', true, () => 0.31));
    m.object.position.copy(this.chaserPos);
    this.group.add(m.object);
    m.whenReady.then(() => { if (!this.disposed) m.play('run', 0); }).catch(() => {});
    this.chaser = m;
  }
  private dropChaser() {
    if (this.chaser) { this.group.remove(this.chaser.object); this.chaser = null; }
  }

  private workStop() {
    const pt = this.points[this.index]; if (!pt) return;
    const wanted = this.wantedLevel() > 0;
    const pay = wanted ? Math.round(PAY.petty * 1.25) : PAY.petty;
    this.meter += pay; this.earned += pay;
    this.game.bus.emit('cash', { amount: pay, reason: wanted ? 'meter detour (wanted bonus)' : 'meter detour' });
    this.game.hud.toast(`DETOUR ${this.index + 1}/${COUNT} - METER UP`, `+${pay} dollars${wanted ? ' - wanted bonus' : ''} - meter ${this.meter} dollars`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/success_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    this.addHeat(10);
    this.index++;
    if (this.index >= COUNT) this.finishRun();
  }

  private finishRun() {
    this.runs++;
    this.game.bus.emit('cash', { amount: PAY.big, reason: 'meter max heist complete' });
    this.game.bus.emit('mission', { kind: 'pass', id: 'meter-max-heist', text: `All 4 detours - +${PAY.big} dollars` });
    this.game.hud.toast('FARE BANKED!', `All 4 detours - +${PAY.big} dollars - meter ran ${this.meter} dollars`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/success_001.ogg', { volume: 0.6 }); } catch { /* optional */ }
    this.endRun(true);
  }

  private endRun(ok = false, why = '') {
    if (!this.running) return;
    this.running = false;
    if (this.barrierMesh) this.barrierMesh.visible = false;
    this.stopRing.setVisible(false); this.stopBeam.setVisible(false); this.chaserDot.setVisible(false);
    this.dropChaser();
    this.setHud('');
    if (!ok && why) { this.game.bus.emit('mission', { kind: 'fail', id: 'meter-max-heist', text: why }); this.game.hud.toast('FARE OVER', why); }
    if (!ok) this.spawnTaxi();
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    if (this.disposed) return;
    if (this.barrierMesh) this.barrierMesh.visible = this.running;
    for (const m of this.rankMeshes) m.visible = this.running;
    const cam = this.game.gfx.camera.position;
    const camNear = Math.hypot(cam.x - CX, cam.z - CZ) < NEAR || this.running;
    this.group.visible = camNear;
    this.homeRing.setVisible(camNear && !this.running);
    if (!camNear && !this.running) { this.setHud(this.isOpen() ? '' : 'METER MAX HEIST - opens 12:00-23:00'); return; }
    const p = this.game.player.position;
    if (!this.running) {
      if (!this.isOpen()) { this.setHud('METER MAX HEIST - opens 12:00-23:00 (taxi rank)'); return; }
      if (!this.taxi || this.taxi.destroyed) this.spawnTaxi();
      else if (this.game.player.vehicle !== this.taxi && Math.hypot(this.taxi.position.x - PARK_X, this.taxi.position.z - PARK_Z) > 25) { this.clearTaxi(); this.spawnTaxi(); }
      this.blip.x = PARK_X; this.blip.z = PARK_Z; this.blip.color = '#ffd23f'; this.blip.size = 9;
      this.game.frameBlips.push(this.blip);
      if (!this.game.dead && (p.x - PARK_X) ** 2 + (p.z - PARK_Z) ** 2 < START_R * START_R) {
        (this.game as any).interact?.offer({
          id: 'meter-max-start', x: PARK_X, y: 1, z: PARK_Z, r: START_R, priority: 4, vehicleOk: true,
          label: `Meter Max Heist - 4 detours, finish pays ${PAY.big} dollars`,
          act: () => this.startRun(),
        });
      }
      this.setHud('');
      return;
    }
    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.game.hud.toast('TIME UP', `Out of time on detour ${this.index + 1} of ${COUNT}`); this.endRun(false, `Time up on detour ${this.index + 1} of ${COUNT}`); return; }
    this.catchCd = Math.max(0, this.catchCd - dt);
    const pt = this.points[this.index];
    if (!pt) { this.endRun(false, 'Fare over'); return; }
    this.blip.x = pt.x; this.blip.z = pt.z; this.blip.color = '#ff3355'; this.blip.size = 9;
    this.game.frameBlips.push(this.blip);
    const pulse = 3 + Math.sin(this.game.time * 5) * 0.3;
    this.stopRing.set(pt.x, 0.06, pt.z, pulse); this.stopRing.setVisible(true);
    this.stopBeam.setTRS(pt.x, 0, pt.z, 0.6, 9, 0.6); this.stopBeam.setVisible(true);
    const dist = Math.hypot(p.x - pt.x, p.z - pt.z);
    if (!this.game.dead && dist < STOP_R) {
      (this.game as any).interact?.offer({
        id: `meter-max-stop-${this.index}`, x: pt.x, y: 1, z: pt.z, r: STOP_R, priority: 5, hold: HOLD, vehicleOk: true,
        label: `Run the meter - hold to work, detour ${this.index + 1}/${COUNT}${this.wantedLevel() > 0 ? ' (wanted: +25%)' : ''}`,
        act: () => this.workStop(),
      });
    }
    // Fare-chaser ped follows the player along the route.
    if (this.chaser) {
      const dx = p.x - this.chaserPos.x, dz = p.z - this.chaserPos.z;
      const d = Math.hypot(dx, dz);
      if (d > 60) { // keep pressure without a cross-map walk
        this.chaserPos.set(p.x - dx / Math.max(d, 1) * 25, 0, p.z - dz / Math.max(d, 1) * 25);
      } else if (d > 0.5) {
        const step = Math.min(CHASER_SPEED * dt, d);
        this.chaserPos.x += dx / d * step; this.chaserPos.z += dz / d * step;
        this.chaserYaw = Math.atan2(dx, dz);
      }
      this.chaser.object.position.set(this.chaserPos.x, 0, this.chaserPos.z);
      this.chaser.object.rotation.y = this.chaserYaw;
      this.chaser.update(dt);
      this.chaserDot.set(this.chaserPos.x, 1.6, this.chaserPos.z, 0.35 + Math.sin(this.game.time * 6) * 0.08);
      this.chaserDot.setVisible(true);
      if (d < CATCH_RANGE && this.catchCd <= 0) {
        this.catchCd = 4; this.catches++;
        this.timeLeft = Math.max(1, this.timeLeft - CATCH_COST);
        this.addHeat(20);
        this.game.hud.toast('FARE-CHASER CAUGHT YOU!', `-${CATCH_COST} seconds - shake the chaser`);
        // Drop the chaser back behind the player so a grab is not an instant re-grab.
        this.chaserPos.set(p.x - Math.sin(this.chaserYaw) * 20, 0, p.z - Math.cos(this.chaserYaw) * 20);
      }
    }
    const mins = Math.floor(this.timeLeft / 60), secs = Math.floor(this.timeLeft % 60);
    this.setHud(`DETOUR ${this.index + 1}/${COUNT} - ${mins}:${String(secs).padStart(2, '0')} left - ${Math.round(dist)}m - meter ${this.meter} dollars - chaser ${Math.round(Math.hypot(p.x - this.chaserPos.x, p.z - this.chaserPos.z))}m`);
  }

  busy(): boolean { return this.running; }

  debug() {
    return {
      active: this.running, visible: this.group.visible, running: this.running,
      index: this.index, meter: this.meter, earned: this.earned, runs: this.runs,
      catches: this.catches, taxiKind: this.taxiKind, hasTaxi: !!(this.taxi && !this.taxi.destroyed),
      hasChaser: !!this.chaser, timeLeft: Math.max(0, Math.round(this.timeLeft * 10) / 10),
      open: this.isOpen(), wanted: this.wantedLevel(),
    };
  }

  dispose() {
    this.disposed = true;
    this.running = false;
    this.dropChaser();
    this.clearTaxi();
    try { this.homeRing.remove(); this.stopRing.remove(); this.stopBeam.remove(); this.chaserDot.remove(); } catch { /* already gone */ }
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).meterMaxHeist;
  }
}

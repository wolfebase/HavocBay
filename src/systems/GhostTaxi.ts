/**
 * S4336 - Ghost Taxi, meter rebuild: the ghost IS the meter.
 * A fare only takes while the ghost meter is still climbing, so you ride
 * the climb and never the flat. One offer starts a 150-second shift for
 * PAY.petty; drive to the blipped ghost and tap to ride - climbing banks
 * a clean ride (+PAY.petty, six clean rides pay PAY.job), a flat-meter
 * ride costs 10 s, and a rider who ghosts out (patience runs out)
 * raises heat. Set at (257, 177) on the pavement east of the x=246
 * avenue (ground y 0, flat): a 3.4 m dark taxi totem with a warm-white
 * TAXI neon, a lit kerb shelter, one parked taxi, and a meter hand.
 * At rest only the TAXI sign glows and one 1.5 m ring marks the spot.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { charge } from '../core/Wallet';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';

const HX = 257, HZ = 177; // pavement east of x=246, 13 m off z=164
const NEAR = 300;
const SHIFT_SECONDS = 150;
const RIDES_FOR_JOB = 6;
const PICKUP_R = 5.5;
const BOUND = 440;
const MIN_FARE_DIST = 30, MAX_FARE_DIST = 50;
const CLIMB_S = 5.5, CYCLE_S = 9, PATIENCE_S = 16;
const PINK = 0xff3fa0, CYAN = 0x35e0ff, WARM = 0xfff2d0;

type Phase = 'idle' | 'seek' | 'waiting';

export class GhostTaxi implements System {
  static anchor = { x: HX, z: HZ, r: 60 };
  private group = new THREE.Group();
  private hubRing!: InstHandle;
  private targetRing!: InstHandle;
  private targetBeam!: InstHandle;
  private targetOrb!: InstHandle;
  private lampMat: THREE.MeshStandardMaterial | null = null;
  private handPivot: THREE.Group | null = null;
  private ownGeos: THREE.BufferGeometry[] = [];
  private blip: Blip = { x: HX, z: HZ, color: '#35e0ff', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private phase: Phase = 'idle';
  private rides = 0;
  private timeLeft = 0;
  private waitT = 0;
  private patience = 0;
  private meterT = 0;
  private lastClimb = false;
  private pickup = { x: HX + 40, z: HZ };
  private cab: Vehicle | null = null;
  private ghostPed: CharacterModel | null = null;
  private shiftsDone = 0;

  constructor(private game: Game) {
    (game as any).ghostTaxi = this;
    this.group.name = 'ghost-taxi';
    game.gfx.scene.add(this.group);
    this.buildHub();
    this.hubRing = inst.add('ring', { x: HX, y: 0.06, z: HZ, scale: 1.5, color: CYAN, owner: this.group });
    this.targetRing = inst.add('ring', { x: HX, y: 0.06, z: HZ, scale: 2.4, color: CYAN, owner: this.group, visible: false });
    this.targetBeam = inst.add('beam', { x: HX, y: 0, z: HZ, sx: 0.9, sy: 18, sz: 0.9, color: CYAN, owner: this.group, visible: false });
    this.targetOrb = inst.add('orb', { x: HX, y: 4.5, z: HZ, scale: 0.5, color: WARM, owner: this.group, visible: false });
    this.makeGhost();
    this.spawnCab();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#bfe9ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.endShift(false, 'You went down - shift over'); });
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'ghost-taxi', name: 'GHOST TAXI', glyph: 'G', bg: '#2a1030',
        rows: () => [
          { t: 'Ghost Taxi rank', s: this.active ? `${this.rides}/${RIDES_FOR_JOB} clean rides - ${Math.ceil(this.timeLeft)}s - meter ${this.climbing() ? 'CLIMBING' : 'FLAT'}` : `Shift ${SHIFT_SECONDS}s for ${PAY.petty} dollars`, c: '#35e0ff' },
          { t: 'Start a shift', s: this.active ? 'Shift live' : `6 clean rides pay ${PAY.job} dollars`, act: () => { if (!this.active) this.start(); } },
        ],
      });
    } catch { /* phone optional */ }
  }

  private climbing(): boolean { return (this.meterT % CYCLE_S) < CLIMB_S; }
  private meterValue(): number { const t = this.meterT % CYCLE_S; return t < CLIMB_S ? t / CLIMB_S : 1; }

  private buildHub() {
    const tint = (g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry => {
      const ng = g.index ? g.toNonIndexed() : g;
      const c = new THREE.Color(hex), n = ng.attributes.position.count, a = new Float32Array(n * 3);
      for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
      ng.setAttribute('color', new THREE.BufferAttribute(a, 3));
      return ng;
    };
    const parts: THREE.BufferGeometry[] = [];
    const box = (x: number, y: number, z: number, w: number, h: number, d: number, hex: number) => { const g = tint(new THREE.BoxGeometry(w, h, d).toNonIndexed(), hex); g.translate(x, y, z); parts.push(g); };
    // Dark totem: body, pink trim, cyan dial plate on the west face, top cap.
    box(HX, 1.7, HZ, 0.6, 3.4, 1.2, 0x14151c);
    box(HX - 0.31, 1.7, HZ, 0.04, 3.4, 0.08, PINK);
    box(HX - 0.31, 1.7, HZ - 0.52, 0.04, 3.4, 0.08, PINK);
    box(HX - 0.31, 2.0, HZ, 0.05, 1.15, 1.15, 0x0a3a44); // dial plate
    box(HX, 3.5, HZ, 0.8, 0.12, 1.4, 0x1e2028);
    box(HX, 0.09, HZ, 1.0, 0.18, 1.6, 0x2a2d36); // foot
    // Kerb shelter west of the totem: posts, slatted roof, bench.
    for (const px of [HX - 3.6, HX - 1.2]) for (const pz of [HZ - 1.1, HZ + 1.1]) {
      const p = tint(new THREE.CylinderGeometry(0.05, 0.06, 2.3, 8), 0x15171a); p.translate(px, 1.15, pz); parts.push(p);
    }
    for (let i = 0; i < 4; i++) box(HX - 2.4, 2.35, HZ - 1.2 + i * 0.8, 3.0, 0.08, 0.55, 0x39404d);
    box(HX - 2.4, 0.45, HZ, 2.6, 0.08, 0.45, 0x8a6a4a);
    box(HX - 2.4, 0.22, HZ - 0.35, 2.6, 0.44, 0.08, 0x3b2a1c);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.ownGeos.push(geo);
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.7, metalness: 0.3 }));
    mesh.castShadow = false; mesh.receiveShadow = true; mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
    // One unique emissive material for the meter hand and the totem lamp.
    this.lampMat = mats.unique({ color: 0x111111, emissive: CYAN, emissiveIntensity: 0.6 });
    const lampGeo = new THREE.SphereGeometry(0.13, 12, 10);
    this.ownGeos.push(lampGeo);
    const lamp = new THREE.Mesh(lampGeo, this.lampMat);
    lamp.position.set(HX, 3.68, HZ); lamp.castShadow = false; lamp.userData.noBatch = true;
    this.group.add(lamp);
    this.handPivot = new THREE.Group();
    this.handPivot.position.set(HX - 0.35, 2.0, HZ);
    const handGeo = new THREE.BoxGeometry(0.05, 1.0, 0.08);
    this.ownGeos.push(handGeo);
    const hand = new THREE.Mesh(handGeo, this.lampMat);
    hand.position.y = 0.45; hand.castShadow = false; hand.userData.noBatch = true;
    this.handPivot.add(hand);
    this.group.add(this.handPivot);
    // Six PropKit props: warm-white TAXI neon, lamp, floodlight, stall, sign, crates.
    props.add(this.group, 'neon', { x: HX - 0.4, y: 2.95, z: HZ, rotY: -Math.PI / 2, text: 'TAXI', color: WARM });
    props.add(this.group, 'lamp', { x: 256.5, z: HZ + 2.6, rotY: -Math.PI / 2, color: PINK });
    props.add(this.group, 'floodlight', { x: 259.5, z: HZ - 3.2, rotY: -Math.PI / 2, color: CYAN });
    props.add(this.group, 'stall', { x: 257.5, z: HZ + 3.6, rotY: -Math.PI / 2, text: 'GHOST TAXI', color: PINK });
    props.add(this.group, 'sign', { x: 259.5, z: HZ - 1.4, rotY: -Math.PI / 2, text: 'METER UP', color: CYAN });
    props.add(this.group, 'crates', { x: 259, z: HZ + 2.2, rotY: 0.3, color: PINK });
  }

  private makeGhost() {
    this.ghostPed = new CharacterModel(MODELS.woman);
    this.ghostPed.applyLook(randomLook('business', true, () => 0.3));
    this.ghostPed.object.visible = false;
    this.ghostPed.whenReady.then(() => { if (!this.disposed) this.ghostPed?.play('idle', 0); }).catch(() => {});
    this.group.add(this.ghostPed.object);
  }

  private spawnCab() {
    const kind = 'taxi' in VEHICLE_SPECS ? 'taxi' : ('sedan' in VEHICLE_SPECS ? 'sedan' : null);
    if (!kind || this.cab) return;
    try {
      const v = this.game.spawnVehicle(kind, new THREE.Vector3(HX, 0.9, HZ + 7), Math.PI, 0xffd23f);
      v.input.handbrake = true;
      this.cab = v;
    } catch { this.cab = null; }
  }

  start() {
    if (this.disposed || this.active || this.game.dead) return;
    if (!charge(this.game, PAY.petty, 'ghost taxi shift')) { this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars needed`); return; }
    this.active = true;
    this.rides = 0;
    this.timeLeft = SHIFT_SECONDS;
    this.waitT = 0.6;
    this.phase = 'waiting';
    this.game.bus.emit('mission', { kind: 'start', id: 'ghost-taxi', text: `Ghost Taxi shift - ride the climbing meter, ${RIDES_FOR_JOB} clean rides pay ${PAY.job} dollars` });
    this.game.hud.toast('GHOST TAXI SHIFT', `Ride only while the meter climbs - ${RIDES_FOR_JOB} clean rides, ${SHIFT_SECONDS}s`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/select_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
  }

  stop() { this.endShift(false, '', true); }
  cancel() { this.stop(); }
  abort() { this.stop(); }
  busy(): boolean { return this.active; }

  private onRoad(x: number, z: number): boolean {
    return Math.abs(((x % 82) + 82) % 82 - 41) > 32 || Math.abs(((z % 82) + 82) % 82 - 41) > 32;
  }

  private nextGhost() {
    for (let i = 0; i < 8; i++) {
      const a = Math.random() * Math.PI * 2, d = MIN_FARE_DIST + Math.random() * (MAX_FARE_DIST - MIN_FARE_DIST);
      const x = THREE.MathUtils.clamp(HX + Math.cos(a) * d, -BOUND, BOUND);
      const z = THREE.MathUtils.clamp(HZ + Math.sin(a) * d, -BOUND, BOUND);
      if (!this.onRoad(x, z)) { this.pickup.x = x; this.pickup.z = z; break; }
      if (i === 7) { this.pickup.x = x; this.pickup.z = z; }
    }
    this.phase = 'seek';
    this.patience = PATIENCE_S;
    if (this.ghostPed) {
      this.ghostPed.object.position.set(this.pickup.x, 0.15, this.pickup.z);
      this.ghostPed.object.rotation.y = Math.random() * Math.PI * 2;
      this.ghostPed.object.visible = true;
    }
    this.targetRing.set(this.pickup.x, 0.06, this.pickup.z, 2.4); this.targetRing.setVisible(true);
    this.targetBeam.setTRS(this.pickup.x, 0, this.pickup.z, 0.9, 18, 0.9); this.targetBeam.setVisible(true);
    this.targetOrb.set(this.pickup.x, 4.5, this.pickup.z, 0.5); this.targetOrb.setVisible(true);
    this.blip.x = this.pickup.x; this.blip.z = this.pickup.z;
  }

  private hideTarget() {
    this.targetRing.setVisible(false); this.targetBeam.setVisible(false); this.targetOrb.setVisible(false);
    if (this.ghostPed) this.ghostPed.object.visible = false;
  }

  private tryRide() {
    if (this.phase !== 'seek') return;
    if (this.climbing()) {
      this.rides++;
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'ghost taxi clean ride' });
      this.game.hud.toast(`CLEAN RIDE ${this.rides}/${RIDES_FOR_JOB}`, `Meter climbing - +${PAY.petty} dollars`);
      try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
      this.hideTarget();
      if (this.rides >= RIDES_FOR_JOB) {
        this.game.bus.emit('cash', { amount: PAY.job, reason: 'ghost taxi shift complete' });
        this.game.bus.emit('mission', { kind: 'pass', id: 'ghost-taxi', text: `${RIDES_FOR_JOB} clean rides - +${PAY.job} dollars` });
        this.game.hud.toast('SHIFT COMPLETE', `${RIDES_FOR_JOB} clean rides - +${PAY.job} dollars`);
        this.endShift(true, '');
        return;
      }
      this.phase = 'waiting'; this.waitT = 0.8;
    } else {
      this.timeLeft = Math.max(0, this.timeLeft - 10);
      this.patience = Math.max(this.patience, 12); // a flat ride keeps the ghost, for now
      this.game.hud.toast('FLAT METER', 'No climb - flat ride costs 10 s');
      try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5 }); } catch { /* optional */ }
    }
  }

  private ghostOut() {
    this.hideTarget();
    this.game.hud.toast('GHOSTED OUT', 'The rider vanished - heat rises');
    try { this.game.wanted?.addHeat(35); } catch { /* wanted optional */ }
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5 }); } catch { /* optional */ }
    this.phase = 'waiting'; this.waitT = 1.5;
  }

  private endShift(ok: boolean, why: string, silent = false) {
    if (!this.active) return;
    this.active = false;
    this.phase = 'idle';
    this.hideTarget();
    this.setHud('');
    if (ok) this.shiftsDone++;
    if (!silent && !ok && why) {
      this.game.bus.emit('mission', { kind: 'fail', id: 'ghost-taxi', text: why });
      this.game.hud.toast('SHIFT OVER', why);
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private near(x: number, z: number, r: number): boolean {
    const p = this.game.player.position;
    return (p.x - x) * (p.x - x) + (p.z - z) * (p.z - z) < r * r;
  }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - HX, dz = cam.z - HZ;
    this.group.visible = dx * dx + dz * dz < NEAR * NEAR;
    if (!this.group.visible) return;
    const d = Math.min(dt, 0.05);
    this.meterT += d;
    if (this.handPivot) this.handPivot.rotation.x = -1.15 + this.meterValue() * 2.3;
    const climb = this.climbing();
    if (this.lampMat && climb !== this.lastClimb) {
      this.lastClimb = climb;
      this.lampMat.emissive.setHex(climb ? PINK : CYAN);
    }
    if (this.lampMat) this.lampMat.emissiveIntensity = climb ? 1.5 + Math.sin(this.meterT * 8) * 0.35 : 0.45;
    if (this.cab?.destroyed) this.cab = null;
    if (!this.cab && dx * dx + dz * dz > 60 * 60) this.spawnCab();

    const p = this.game.player.position;
    const inCar = !!this.game.player.vehicle;
    if (!this.active && !this.game.dead && this.near(HX, HZ, 6)) {
      (this.game as any).interact?.offer({
        id: 'ghost-taxi-shift', x: HX, y: 1, z: HZ, r: 6, priority: 3, vehicleOk: true,
        label: `Start ghost taxi shift - ${SHIFT_SECONDS}s, ${PAY.petty} dollars`,
        act: () => this.start(),
      });
    }
    if (!this.active) { this.setHud(''); return; }

    this.timeLeft -= d;
    if (this.timeLeft <= 0) { this.endShift(false, `Shift over - ${this.rides}/${RIDES_FOR_JOB} clean rides`); return; }

    if (this.phase === 'waiting') {
      this.waitT -= d;
      if (this.waitT <= 0) this.nextGhost();
    } else if (this.phase === 'seek') {
      this.game.frameBlips.push(this.blip);
      this.patience -= d;
      if (this.patience <= 0) { this.ghostOut(); return; }
      if (inCar && this.near(this.pickup.x, this.pickup.z, PICKUP_R)) {
        (this.game as any).interact?.offer({
          id: 'ghost-taxi-ride', x: this.pickup.x, y: 1, z: this.pickup.z, r: PICKUP_R, priority: 4, vehicleOk: true,
          label: climb ? 'Ride the ghost - meter CLIMBING' : 'Ride the ghost - meter FLAT (-10s)',
          act: () => this.tryRide(),
        });
      }
      if (this.ghostPed?.object.visible) {
        this.ghostPed.object.position.y = 0.15 + Math.sin(this.meterT * 2) * 0.06;
        this.ghostPed.update(d);
      }
    }
    this.setHud(`GHOST TAXI ${this.rides}/${RIDES_FOR_JOB} - ${Math.ceil(this.timeLeft)}s - ${climb ? 'CLIMBING' : 'FLAT'}`);
  }

  debug() {
    return { active: this.active, visible: this.group.visible, phase: this.phase, rides: this.rides, timeLeft: Math.max(0, Math.ceil(this.timeLeft)), climbing: this.climbing(), meter: +this.meterValue().toFixed(2), shiftsDone: this.shiftsDone, x: HX, z: HZ };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    if (this.cab && !this.cab.destroyed && this.game.player.vehicle !== this.cab) {
      try { this.game.removeVehicle(this.cab); } catch { /* gone */ }
    }
    this.cab = null;
    if (this.ghostPed) { this.group.remove(this.ghostPed.object); this.ghostPed = null; }
    this.lampMat?.dispose();
    this.game.gfx.scene.remove(this.group);
    for (const g of this.ownGeos) g.dispose();
    this.ownGeos.length = 0;
    this.hubRing.remove(); this.targetRing.remove(); this.targetBeam.remove(); this.targetOrb.remove();
    this.hud?.remove();
    delete (this.game as any).ghostTaxi;
  }
}

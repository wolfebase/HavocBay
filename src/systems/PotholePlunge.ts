import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import { mats } from '../render/Mats';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';

const CX = -41, CZ = 246;
const NEAR = 300;
const RUN_T = 240;
const OPEN_H = 10, CLOSE_H = 18;
// west -> east along the z=246 road; pad is 19 m east of its pothole.
const HOLES = [
  { x: -96, padX: -77 }, { x: -64, padX: -45 }, { x: -32, padX: -13 },
  { x: 0, padX: 19 }, { x: 32, padX: 51 },
];
const HERO = { x: -41, z: 246 }; // extra display crater, shown only while a run is on
const MIN_SPEED = 8; // m/s before a pothole can launch
const _m = new THREE.Matrix4();
const _imp = { x: 0, y: 0, z: 0 };

interface HoleState { done: boolean; launched: boolean; airborne: boolean; chain: number }

export class PotholePlunge implements System {
  static anchor = { x: -41, z: 246, r: 140 };
  private group = new THREE.Group();
  private runGroup = new THREE.Group(); // craters, pads and target marks: visible only while a run is on
  private disposed = false;
  private active = false;
  private left = 0;
  private idx = 0; // next pothole to hit
  private scored = 0;
  private chain = 0;
  private states: HoleState[] = [];
  private car: Vehicle | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private potholes!: InstBatch;
  private pads!: InstBatch;
  private targetBeam!: InstHandle;
  private targetArrow!: InstHandle;
  private heroRing!: InstHandle;
  private blip: Blip = { x: HOLES[0].x, z: CZ, color: '#ff9f1c', size: 10 };
  private pulse = 0;

  constructor(private game: Game) {
    (game as any).potholePlunge = this;
    this.group.name = 'pothole-plunge';
    this.runGroup.name = 'pothole-plunge-run';
    this.runGroup.visible = false;
    this.group.add(this.runGroup);
    this.game.gfx.scene.add(this.group);
    for (let i = 0; i < HOLES.length; i++) this.states.push({ done: false, launched: false, airborne: false, chain: 0 });
    this.build();
    this.potholes = inst.batch('disc', HOLES.length + 1, { owner: this.runGroup, base: new THREE.Matrix4().makeScale(2.4, 1, 2.4), color: 0x14161a });
    this.pads = inst.batch('ring', HOLES.length, { owner: this.runGroup, base: new THREE.Matrix4().makeScale(3.2, 1, 3.2), color: 0x35e06a });
    for (let i = 0; i < HOLES.length; i++) {
      _m.makeTranslation(HOLES[i].x, 0.06, CZ);
      this.potholes.setMatrixAt(i, _m);
      _m.makeTranslation(HOLES[i].padX, 0.06, CZ);
      this.pads.setMatrixAt(i, _m);
      this.pads.setColorAt(i, new THREE.Color(0x35e06a));
    }
    _m.makeTranslation(HERO.x, 0.06, HERO.z);
    this.potholes.setMatrixAt(HOLES.length, _m);
    this.targetBeam = inst.add('beam', { x: HOLES[0].x, y: 0, z: CZ, sx: 1.2, sy: 16, sz: 1.2, color: 0xff9f1c, owner: this.runGroup });
    this.targetArrow = inst.add('arrow', { x: HOLES[0].x, y: 5, z: CZ, scale: 1.4, color: 0xff9f1c, owner: this.runGroup });
    this.heroRing = inst.add('ring', { x: HERO.x, y: 0.07, z: HERO.z, scale: 4.2, color: 0xffd23f, owner: this.runGroup });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.spawnShowCar();
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.stop('You went down'); });
  }

  busy(): boolean { return this.active; }

  private spawnShowCar() {
    if (typeof (this.game as any).spawnVehicle !== 'function') return;
    try {
      const v = this.game.spawnVehicle('sports', new THREE.Vector3(-112, 0.9, CZ - 7.75), Math.PI / 2, 0xff7a1a); // kerb bay, 7.75 m north of the z=246 centre line, parallel to the street
      if (v) { v.input.handbrake = true; this.car = v; }
    } catch { /* local fallback: markers alone still read as a course */ }
  }

  private build() {
    // cranked crater rims: dark lips around each pothole, merged into one mesh
    const parts: THREE.BufferGeometry[] = [];
    const spots = [...HOLES.map((h) => ({ x: h.x, z: CZ })), HERO];
    for (const s of spots) {
      const rim = new THREE.CylinderGeometry(2.9, 3.2, 0.22, 18);
      rim.translate(s.x, 0.1, s.z);
      parts.push(rim);
      const inner = new THREE.CylinderGeometry(2.3, 2.1, 0.3, 18);
      inner.translate(s.x, -0.02, s.z);
      parts.push(inner);
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((p) => p.dispose());
    if (geo) {
      const mesh = new THREE.Mesh(geo, mats.std({ color: 0x2b2e33, roughness: 1 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      mesh.userData.noBatch = true;
      this.runGroup.add(mesh);
    }
    props.add(this.runGroup, 'gantrywide', { x: HERO.x, z: HERO.z, rotY: Math.PI / 2, text: 'POTHOLE PLUNGE', color: 0xff9f1c });
    props.add(this.runGroup, 'neon', { x: HERO.x + 8, y: 4.2, z: CZ + 6, text: 'DIP\nLAUNCH', color: 0xff9f1c });
    props.add(this.group, 'stall', { x: -112, z: CZ + 11, text: 'START HERE', color: 0xff9f1c });
    for (let i = 0; i < 3; i++) props.add(this.group, 'cones', { x: -112 + i * 6, z: CZ + 12.5, color: 0xff6a1a });
    props.add(this.group, 'lamp', { x: -112, z: CZ + 10 });
    props.add(this.group, 'lamp', { x: 58, z: CZ + 10 });
    props.add(this.group, 'barrels', { x: 62, z: CZ - 11, color: 0xff9f1c });
  }

  private inHours(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= OPEN_H && h < CLOSE_H;
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private start() {
    if (this.active || !this.inHours()) return;
    this.active = true;
    this.runGroup.visible = true;
    this.left = RUN_T;
    this.idx = 0;
    this.scored = 0;
    this.chain = 0;
    for (const s of this.states) { s.done = false; s.launched = false; s.airborne = false; s.chain = 0; }
    for (let i = 0; i < HOLES.length; i++) this.pads.setColorAt(i, new THREE.Color(0x35e06a));
    this.blip.x = HOLES[0].x; this.blip.z = CZ;
    this.game.bus.emit('mission', { kind: 'start', id: 'pothole-plunge', text: 'Hit 5 potholes at speed, land on the pads' });
    this.game.hud.toast('POTHOLE PLUNGE', 'Hit a pothole fast, land on its pad');
  }

  private stop(reason: string) {
    if (!this.active) return;
    this.active = false;
    this.runGroup.visible = false;
    this.setHud('');
    this.game.bus.emit('mission', { kind: this.scored >= HOLES.length ? 'pass' : 'fail', id: 'pothole-plunge' });
    if (reason) this.game.hud.toast('POTHOLE PLUNGE OVER', reason);
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { this.setHud(''); return; }
    const p = this.game.player.position;
    const playerNear = (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 170 * 170;
    if (this.active) {
      this.left -= dt;
      if (this.left <= 0) { this.stop('Time up'); return; }
      const h = HOLES[this.idx];
      if (h) {
        this.blip.x = h.x; this.blip.z = CZ;
        this.game.frameBlips.push(this.blip);
        this.targetBeam.setTRS(h.x, 0, CZ, 1.2, 16, 1.2);
        this.targetArrow.set(h.x, 5, CZ, 1.4);
        this.setHud(`POTHOLE ${this.scored + 1}/5 - ${Math.ceil(this.left)}s left - hit the blipped pothole, land on the pad`);
      }
    } else if (playerNear && !this.game.dead && this.inHours() && Math.abs(p.z - CZ) < 14 && p.x > -120 && p.x < 66) {
      this.setHud(`POTHOLE PLUNGE ${OPEN_H}:00-${CLOSE_H}:00 - hit a pothole at speed, launch, land on the pad`);
      (this.game as any).interact?.offer({
        id: 'pothole-plunge-start', x: p.x, y: 1, z: p.z, r: 16, priority: 3, vehicleOk: true,
        label: `Start Pothole Plunge - 5 launches, ${PAY.job} dollars each`,
        act: () => this.start(),
      });
    } else this.setHud('');
    this.runGroup.visible = this.active;
    if (this.active) { // hero ring pulses only while the run is on
      this.pulse += dt;
      const s = 4.2 + Math.sin(this.pulse * 2.4) * 0.35;
      this.heroRing.set(HERO.x, 0.07, HERO.z, s);
    }
  }

  fixedUpdate(dt: number) {
    if (!this.active || this.disposed) return;
    const v = this.game.player.vehicle;
    if (!v || v.destroyed) return;
    const pos = v.position;
    const speed = Math.abs(v.speed);
    const air = v.grounded === 0 && pos.y > 1.1;
    // landing: was airborne from a launch, now back on the road
    const st = this.states[this.idx];
    if (st && st.airborne && !air && v.grounded > 0) {
      st.airborne = false;
      st.launched = false;
      const h = HOLES[this.idx];
      const dPad = Math.hypot(pos.x - h.padX, pos.z - CZ);
      if (dPad < 5.5) {
        st.done = true;
        this.scored++;
        this.game.bus.emit('cash', { amount: PAY.job, reason: 'pothole pad' });
        this.game.hud.toast('PAD LANDED', `+${PAY.job} dollars`);
        this.pads.setColorAt(this.idx, new THREE.Color(0x35e06a));
        this.idx++;
        if (this.idx >= HOLES.length) {
          this.game.bus.emit('cash', { amount: PAY.gig, reason: 'pothole plunge all five' });
          this.game.hud.toast('ALL FIVE!', `+${PAY.gig} dollars gig`);
          this.stop('All five pads banked');
          return;
        }
        this.blip.x = HOLES[this.idx].x;
      } else {
        this.left = Math.max(0, this.left - 10);
        this.game.hud.toast('FLAT LANDING', '-10 seconds');
      }
      return;
    }
    // pothole trigger: current target, or the next one mid-air (chain: second dip doubles the air)
    if (speed < MIN_SPEED) return;
    for (let j = this.idx; j < Math.min(this.idx + 2, HOLES.length); j++) {
      const hj = HOLES[j], sj = this.states[j];
      if (sj.done || (sj.launched && !air)) continue;
      if (Math.hypot(pos.x - hj.x, pos.z - CZ) > 2.6) continue;
      const vel = v.body.linvel();
      const mass = v.body.mass();
      const chained = j > this.idx;
      const up = chained ? 11 + speed * 0.28 : 7.5 + speed * 0.22;
      _imp.x = vel.x * 0.12 * mass;
      _imp.y = up * mass;
      _imp.z = vel.z * 0.12 * mass;
      v.body.applyImpulse(_imp, true);
      sj.launched = true; sj.airborne = true;
      if (chained) { this.chain++; this.idx = j; this.game.hud.toast('CHAINED!', 'Second dip mid-air - double air'); }
      (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/whoosh_001.ogg', { volume: 0.5, position: pos });
      return;
    }
  }

  debug() {
    return { active: this.active, visible: this.group.visible, scored: this.scored, left: Math.ceil(this.left), idx: this.idx, chain: this.chain };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.setHud('');
    this.hud?.remove();
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) {
      try { this.game.removeVehicle(this.car); } catch { /* already gone */ }
    }
    this.car = null;
    this.potholes?.dispose();
    this.pads?.dispose();
    this.targetBeam?.remove();
    this.targetArrow?.remove();
    this.heroRing?.remove();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    delete (this.game as any).potholePlunge;
  }
}

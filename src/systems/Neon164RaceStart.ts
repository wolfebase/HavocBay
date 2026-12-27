import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = 176, CZ = 52;
const STREET_X = 164;
const NEAR = 300;
const NEED = 6, DURATION = 150, PERIOD = 3.4, LOW = 0.3; // LOW: |sin| below this = low arc
const _col = new THREE.Color();

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count, c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
const flat = (g: THREE.BufferGeometry) => { const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n; };
function part(parts: THREE.BufferGeometry[], g: THREE.BufferGeometry, hex: number, x: number, y: number, z: number) {
  g.translate(x, y, z); parts.push(tint(flat(g), hex));
}

/** Neon Strip 164 race start: the lantern swing is the starter - the lights only drop while the
 *  lantern swings through the low arc. Launch low: 6 clean launches bank PAY.job in 150 s.
 *  Launch on the high arc: -10 s and heat. Start costs PAY.petty. */
export class Neon164RaceStart implements System {
  static anchor = { x: CX, z: CZ, r: 40 };
  private group = new THREE.Group();
  private liveGroup = new THREE.Group();
  private ring: InstHandle | null = null;
  private cars: Vehicle[] = [];
  private starter: CharacterModel | null = null;
  private mergedMesh: THREE.Mesh | null = null;
  private lanternPivot = new THREE.Group();
  private lanternMesh: THREE.Mesh | null = null;
  private lampMesh: THREE.Mesh | null = null;
  private lanternMat = mats.unique({ color: 0x332211, emissive: 0x35e0ff, emissiveIntensity: 0.5, roughness: 0.5 });
  private disposed = false;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#35e0ff', size: 9 };
  private running = false;
  private left = DURATION;
  private launches = 0;
  private cooldown = 0;
  private tickAcc = 0;
  private lurch = 0;
  private wasLow = false;

  constructor(private game: Game) {
    (game as any).neon164RaceStart = this;
    this.group.name = 'neon-164-race-start';
    this.liveGroup.name = 'neon-164-race-start-live';
    this.liveGroup.visible = false;
    this.game.gfx.scene.add(this.group);
    this.game.gfx.scene.add(this.liveGroup);
    this.build();
    this.ring = inst.add('ring', { x: CX, y: 0.05, z: CZ, scale: 3, color: 0xff35c8, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
  }

  /** lantern phase: 0..1 through one swing; low = near the bottom of the arc */
  private swingSin(): number { return Math.sin(this.game.time * (Math.PI * 2 / PERIOD)); }
  private isLow(): boolean { return Math.abs(this.swingSin()) < LOW; }

  private build() {
    const parts: THREE.BufferGeometry[] = [];
    // dark start front facing the street (-x), with pink/cyan trim
    part(parts, new THREE.BoxGeometry(0.45, 3.2, 7.4), 0x14161c, CX - 0.4, 1.6, CZ);
    part(parts, new THREE.BoxGeometry(0.55, 0.3, 7.4), 0xff35c8, CX - 0.4, 3.35, CZ);
    part(parts, new THREE.BoxGeometry(0.55, 0.22, 7.4), 0x35e0ff, CX - 0.4, 0.15, CZ);
    for (const dz of [-3.4, 3.4]) {
      part(parts, new THREE.BoxGeometry(0.7, 0.5, 0.7), 0x2a2e35, CX - 0.4, 0.25, CZ + dz);
      part(parts, new THREE.BoxGeometry(0.35, 3.6, 0.35), 0x23262c, CX - 0.4, 1.8, CZ + dz);
    }
    // lantern mast + start rail (one merged mesh with the front)
    part(parts, new THREE.BoxGeometry(0.5, 0.5, 0.5), 0x23262c, CX - 1.1, 0.25, CZ);
    part(parts, new THREE.CylinderGeometry(0.11, 0.14, 4.7, 8), 0x3a3f45, CX - 1.1, 2.35, CZ);
    part(parts, new THREE.BoxGeometry(0.22, 0.22, 4.6), 0x9aa2ac, CX - 1.1, 4.55, CZ); // cross arm
    for (let i = 0; i < 5; i++) part(parts, new THREE.BoxGeometry(0.7, 0.16, 0.18), 0x35e0ff, CX + 0.8, 0.12, CZ - 2.4 + i * 1.2); // start rail
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85, metalness: 0.2 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.mergedMesh = mesh; this.group.add(mesh);
    }
    // swinging lantern on the mast: rope + cage, pivot at the cross arm
    this.lanternPivot.position.set(CX - 1.1, 4.5, CZ);
    const rope = new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.03, 3.2, 6), mats.std({ color: 0x8a8f96, roughness: 0.7 }));
    rope.position.y = -1.6; rope.castShadow = false; rope.matrixAutoUpdate = false; rope.updateMatrix();
    this.lanternPivot.add(rope);
    this.lanternMesh = new THREE.Mesh(new THREE.BoxGeometry(0.55, 0.7, 0.55), this.lanternMat);
    this.lanternMesh.position.y = -3.45; this.lanternMesh.castShadow = false;
    this.lanternPivot.add(this.lanternMesh);
    this.group.add(this.lanternPivot);
    // start lamp on the front, same unique material so it pulses with the lantern
    this.lampMesh = new THREE.Mesh(new THREE.BoxGeometry(0.18, 0.5, 0.5), this.lanternMat);
    this.lampMesh.position.set(CX - 0.68, 1.9, CZ); this.lampMesh.castShadow = false;
    this.group.add(this.lampMesh);
    // the cyan LIGHTS sign always shows; dressing only while a run is live
    props.add(this.group, 'neon', { x: CX - 0.35, y: 2.5, z: CZ, rotY: -Math.PI / 2, text: 'LIGHTS', color: 0x35e0ff });
    props.add(this.liveGroup, 'lamp', { x: CX + 2.5, z: CZ + 6.5, rotY: Math.PI, color: 0xffe0a0 });
    props.add(this.liveGroup, 'floodlight', { x: CX + 2.5, z: CZ - 6.5, rotY: Math.PI, color: 0x35e0ff });
    props.add(this.liveGroup, 'cones', { x: CX + 2, z: CZ + 7.5, rotY: 0, color: 0xff7a1e });
    // the starter, facing the street
    try {
      const m = new CharacterModel(MODELS['man'] ?? MODELS.man);
      m.applyLook(randomLook('worker', false, () => 0.35));
      m.object.position.set(CX + 1.2, 0, CZ);
      m.object.rotation.y = -Math.PI / 2;
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.starter = m; this.group.add(m.object);
    } catch { /* starter stays absent; lantern and lamp still carry the start */ }
  }

  private dropCars() {
    for (const c of this.cars) {
      if (c.destroyed || this.game.player.vehicle === c) continue;
      try { c.driver = null; c.input.throttle = 0; c.input.steer = 0; c.input.handbrake = true; this.game.removeVehicle(c); } catch { /* gone */ }
    }
    this.cars.length = 0;
  }

  start() {
    if (this.running || this.disposed) return;
    if (!charge(this.game, PAY.petty, 'neon 164 race start')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars to enter the start`); return;
    }
    this.running = true; this.left = DURATION; this.launches = 0;
    this.cooldown = 0; this.tickAcc = 0; this.lurch = 0;
    this.dropCars();
    const kinds = ['race' in VEHICLE_SPECS ? 'race' : 'sports', 'race-future' in VEHICLE_SPECS ? 'race-future' : 'sports'];
    const cols = [0xff35c8, 0x35e0ff];
    for (let i = 0; i < 2; i++) {
      try {
        const v = this.game.spawnVehicle(kinds[i], new THREE.Vector3(STREET_X, 0.9, CZ - 7 + i * 14), 0, cols[i]);
        if (v) { v.input.handbrake = true; v.input.throttle = 0; v.input.steer = 0; this.cars.push(v); }
      } catch { /* no car: launches still bank on the swing */ }
    }
    this.liveGroup.visible = true;
    this.game.bus.emit('mission', { kind: 'start', id: 'neon-164-race-start', text: 'Launch on the low swing - 6 clean launches' });
    this.game.hud.toast('NEON STRIP 164', 'Launch only while the lantern swings LOW');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.45, position: new THREE.Vector3(CX, 1, CZ) });
  }

  stop() { this.endRun(false, 'Start over'); }

  private endRun(ok: boolean, why: string) {
    if (!this.running) return;
    this.running = false; this.setHud(''); this.liveGroup.visible = false;
    this.dropCars();
    if (ok) {
      this.game.bus.emit('mission', { kind: 'pass', id: 'neon-164-race-start' });
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'neon strip 164 clean start' });
      this.game.hud.toast('START BANKED', `6 clean launches - ${PAY.job} dollars`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'neon-164-race-start' });
      this.game.hud.toast('NEON STRIP 164', why);
    }
  }

  private launch() {
    if (!this.running || this.cooldown > 0) return;
    this.cooldown = 1.2;
    if (this.isLow()) {
      this.launches++; this.lurch = 0.9;
      for (const c of this.cars) if (!c.destroyed) { c.input.handbrake = false; c.input.throttle = 1; }
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
      if (this.launches >= NEED) { this.endRun(true, ''); return; }
      this.game.hud.toast(`CLEAN LAUNCH ${this.launches}/${NEED}`, 'Low arc - wait for the next swing');
    } else {
      this.left -= 10;
      try { this.game.wanted.addHeat(25); } catch { /* heat optional */ }
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
      this.game.hud.toast('JUMP START', 'High arc -10 seconds, police are watching');
      if (this.left <= 0) this.endRun(false, 'Out of time');
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    if (dx * dx + dz * dz >= NEAR * NEAR) { this.group.visible = false; this.liveGroup.visible = false; return; }
    this.group.visible = true;
    this.liveGroup.visible = this.running;
    const d = Math.min(dt, 0.05);
    const s = this.swingSin();
    this.lanternPivot.rotation.z = -s * 0.95; // bottom of the arc = low, ends = high
    const low = Math.abs(s) < LOW;
    this.lanternMat.emissiveIntensity = low ? 1.7 + Math.sin(this.game.time * 11) * 0.4 : 0.45 + Math.sin(this.game.time * 3) * 0.12;
    if (low !== this.wasLow) {
      this.wasLow = low;
      if (this.ring) this.ring.setColor(low ? 0x35e0ff : 0xff35c8);
    }
    if (this.starter && dx * dx + dz * dz < 120 * 120) this.starter.update(d);
    if (!this.game.dead) {
      const p = this.game.player.position;
      if ((p.x - CX) ** 2 + (p.z - CZ) ** 2 < 144) {
        if (!this.running) {
          (this.game as any).interact?.offer({
            id: 'neon-164-race-start', x: CX, y: 1, z: CZ, r: 12, priority: 3,
            label: `Neon Strip 164 start - ${PAY.petty} dollars - launch on the low swing`,
            act: () => this.start(),
          });
        } else {
          (this.game as any).interact?.offer({
            id: 'neon-164-race-launch', x: CX, y: 1, z: CZ, r: 12, priority: 5,
            label: low ? `LAUNCH - lantern low ${this.launches}/${NEED}` : `Wait for the low swing - ${this.launches}/${NEED}`,
            act: () => this.launch(),
          });
        }
        this.game.frameBlips.push(this.blip);
      }
    }
    if (!this.running) { this.setHud(''); return; }
    this.tickAcc += d;
    if (this.tickAcc >= 0.1) {
      this.tickAcc = 0;
      this.left -= 0.1; this.cooldown = Math.max(0, this.cooldown - 0.1);
      if (this.lurch > 0) { this.lurch -= 0.1; if (this.lurch <= 0) for (const c of this.cars) if (!c.destroyed) c.input.handbrake = true; }
      if (this.game.dead || this.left <= 0) { this.endRun(false, 'Out of time'); return; }
      this.setHud(`SWING ${this.launches}/${NEED} - ${Math.ceil(Math.max(0, this.left))}s - ${low ? 'LANTERN LOW - LAUNCH' : 'HIGH ARC'}`);
    }
  }

  busy(): boolean { return this.running; }

  debug() {
    return { active: this.running, visible: this.group.visible, launches: this.launches, left: Math.ceil(this.left), low: this.isLow(), cars: this.cars.filter((c) => !c.destroyed).length };
  }

  dispose() {
    this.disposed = true;
    this.running = false;
    this.dropCars();
    this.ring?.remove(); this.ring = null;
    this.hud?.remove(); this.hud = null;
    this.game.gfx.scene.remove(this.group);
    this.game.gfx.scene.remove(this.liveGroup);
    this.mergedMesh?.geometry.dispose();
    this.lanternMesh?.geometry.dispose();
    this.lampMesh?.geometry.dispose();
    this.lanternMat.dispose();
    delete (this.game as any).neon164RaceStart;
  }
}

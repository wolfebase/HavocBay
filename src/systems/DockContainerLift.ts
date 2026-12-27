/**
 * S3548 - Dock Container Lift, now a gate gantry over the south field.
 * The gate light is the key: a crate only lifts clean while the light is
 * green, so you lift on the green, not on the horn. One offer starts a
 * 120-second shift; hold 1 s to lift a crate. Green lifts pay PAY.petty and
 * count - 6 clean lifts bank PAY.job. A red-light lift still moves the crate
 * but costs 10 s and does not count. The low gate gantry, the weathered
 * container on its flatbed and the rust-red hut stand in the field at rest,
 * and the gate light cycles on its own while the gantry lamp breathes.
 * Yard merge: every standing part (container stacks, crane, gantry, hut,
 * yard props) is vertex-coloured into one mesh, the gate lights into one
 * glow mesh and the signs into one sign mesh; only the hook and crate move.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import { mats } from '../render/Mats';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { PAY } from '../systems/Bank';

const CX = -560, CZ = 483; // south field x -645..-505, z 456..510, ground y 0
const NEAR = 300;
const GATE = { x: -560, z: 464 }; // offer point, just behind the gate gantry
const SHIFT_S = 120, NEED = 6, RED_COST = 10;
const CYCLE = 8; // seconds: 4 green, 1 amber, 3 red
const _m = new THREE.Matrix4();
const _p = new THREE.Vector3();
const _q = new THREE.Quaternion();
const _s = new THREE.Vector3();
const _c = new THREE.Color();

export class DockContainerLift implements System {
  static anchor = { x: CX, z: CZ, r: 55 };

  private group = new THREE.Group();
  private ring!: InstHandle;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: GATE.x, z: GATE.z, color: '#35c86a', size: 9 };
  private disposed = false;
  private visible = false;

  private lampMat = mats.unique({ color: 0x111111, emissive: 0x35c86a, emissiveIntensity: 2.2 });
  private signMat = mats.unique({ color: 0x18202c, emissive: 0x2fd8ff, emissiveIntensity: 0.9 });
  private staticMat = mats.std({ vertexColors: true, roughness: 0.7, metalness: 0.35 });
  private lastGlow = -1;
  private lampState = -1; // -1 unknown, 0 green, 1 amber, 2 red
  private phase = 0; // own clock: the showreel jumps game.time around
  private geos: THREE.BufferGeometry[] = [];
  private liftBatch: InstBatch | null = null;
  private lastLiftY = NaN;
  private crateY = 1.75;
  private liftAnim = 0; // 0..1 while the crate goes up and back down
  private cars: Vehicle[] = [];

  private running = false;
  private left = 0;
  private clean = 0;

  constructor(private game: Game) {
    (game as any).dockContainerLift = this;
    this.group.name = 'dock-container-lift';
    this.group.visible = false;
    game.gfx.scene.add(this.group);
    this.buildStatic();
    this.buildLamps();
    this.buildSigns();
    this.buildLift();
    this.ring = inst.add('ring', { x: GATE.x, y: 0.06, z: GATE.z, scale: 2.5, color: 0x35c86a, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed) this.stop(false); });
    this.spawnCars();
    const phone = (game as any).phone;
    if (phone && typeof phone.registerApp === 'function') phone.registerApp({
      key: 'docklift', name: 'DOCK LIFT', glyph: 'L', bg: '#8a3b1e',
      rows: () => [
        { t: 'Green Gate Lift', s: this.running ? `${this.clean}/${NEED} clean - ${Math.ceil(this.left)}s left` : `6 clean lifts pay ${PAY.job}`, c: '#ffd23f' },
        { t: 'Start a shift', s: this.running ? 'Shift running' : 'Lift only on green', act: () => this.start() },
        { t: 'Lift a crate', s: this.running ? (this.green() ? 'GREEN - hold to lift' : 'Wait for green') : 'Start a shift first', act: () => this.lift() },
      ],
    });
  }

  debug() { return { active: this.running, visible: this.visible, green: this.green(), clean: this.clean, left: Math.ceil(this.left) }; }
  busy() { return this.running; }

  private tint(list: THREE.BufferGeometry[], g: THREE.BufferGeometry, hex: number, x: number, y: number, z: number, ry = 0) {
    if (ry) g.rotateY(ry);
    g.translate(x, y, z);
    const c = new THREE.Color(hex), n = g.attributes.position.count;
    const a = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) a.set([c.r, c.g, c.b], i * 3);
    g.setAttribute('color', new THREE.BufferAttribute(a, 3));
    list.push(g.toNonIndexed());
  }

  private part(list: THREE.BufferGeometry[], hex: number, w: number, h: number, d: number, x: number, y: number, z: number, ry = 0) {
    this.tint(list, new THREE.BoxGeometry(w, h, d), hex, x, y, z, ry);
  }

  private barrel(list: THREE.BufferGeometry[], hex: number, x: number, z: number) {
    this.tint(list, new THREE.CylinderGeometry(0.36, 0.36, 1.1, 10), hex, x, 0.55, z);
    this.part(list, 0x22262a, 0.74, 0.08, 0.74, x, 0.9, z);
  }

  private cone(list: THREE.BufferGeometry[], x: number, z: number) {
    this.tint(list, new THREE.ConeGeometry(0.28, 0.7, 10), 0xd83a26, x, 0.35, z);
    this.part(list, 0x22262a, 0.45, 0.06, 0.45, x, 0.03, z);
  }

  private stack(list: THREE.BufferGeometry[], x: number, z: number, hex: number, n: number, ry = 0) {
    for (let i = 0; i < n; i++) {
      const y = 1.35 + i * 2.7;
      this.part(list, hex, 6, 2.6, 2.4, x, y, z, ry);
      for (let r = 0; r < 5; r++) this.part(list, 0x22262a, 0.22, 2.6, 2.5, x - 2.2 + r * 1.1, y, z, ry);
      this.part(list, 0x8a3b22, 6.1, 0.25, 2.5, x, y + 1.35, z, ry);
    }
  }

  private buildStatic() {
    const p: THREE.BufferGeometry[] = [];
    // Field pad under the gantry, hut and flatbed.
    this.part(p, 0x6f6d66, 40, 0.22, 36, CX, 0.11, 480);
    this.part(p, 0x8a7a3a, 40, 0.04, 0.4, CX, 0.24, 462);
    // Low gate gantry: two rust posts, cross beam, braces, teal trim.
    for (const px of [-568.5, -551.5]) {
      this.part(p, 0x5a4632, 0.7, 0.5, 0.7, px, 0.25, GATE.z);
      this.part(p, 0x8a3b22, 0.55, 4.4, 0.55, px, 2.2, GATE.z);
      this.part(p, 0x39424a, 0.65, 0.4, 0.65, px, 4.45, GATE.z);
      this.part(p, 0x6e2f1a, 0.55, 3.6, 0.18, px, 2.0, GATE.z + 0.36);
    }
    this.part(p, 0x8a3b22, 17.6, 0.7, 0.6, CX, 4.55, GATE.z);
    this.part(p, 0x2fd8ff, 17.6, 0.18, 0.66, CX, 4.95, GATE.z);
    this.part(p, 0x39424a, 0.35, 0.35, 0.35, -564.5, 4.55, GATE.z);
    this.part(p, 0x39424a, 0.35, 0.35, 0.35, -555.5, 4.55, GATE.z);
    // Gate light housing under the beam, centre of the gate.
    this.part(p, 0x22262a, 1.3, 0.9, 0.35, CX, 3.85, GATE.z + 0.15);
    this.part(p, 0x39424a, 0.16, 0.5, 0.16, CX, 4.3, GATE.z);
    // Flatbed deck and wheels.
    this.part(p, 0x4a4f55, 17, 0.28, 2.6, CX, 1.05, 475);
    this.part(p, 0x39424a, 17, 0.18, 2.3, CX, 0.85, 475);
    for (const wx of [-567, -553]) for (const wz of [474, 476]) this.part(p, 0x1c1c1e, 0.9, 0.9, 0.5, wx, 0.45, wz);
    // Weathered teal container on the flatbed, with corrugation ribs and rust.
    this.part(p, 0x2a5a63, 12, 2.6, 2.4, -564, 2.5, 475);
    for (let i = 0; i < 11; i++) this.part(p, 0x234e56, 0.22, 2.6, 2.5, -569.2 + i * 1.05, 2.5, 475);
    this.part(p, 0x8a3b22, 12.1, 0.35, 2.5, -564, 3.95, 475);
    this.part(p, 0x39424a, 0.3, 1.6, 0.2, -558.5, 2.5, 477.25);
    // Rust-red hut: walls, roof, dark door, trim, foot.
    this.part(p, 0x6e6a5e, 4.6, 0.25, 4.1, -575, 0.13, 478);
    this.part(p, 0x8a3b22, 4.4, 2.5, 3.8, -575, 1.35, 478);
    this.part(p, 0x6e2f1a, 4.5, 0.25, 3.9, -575, 2.68, 478);
    this.part(p, 0x39424a, 5.2, 0.22, 4.5, -575, 2.85, 478, 0.04);
    this.part(p, 0x2a2d30, 1.1, 2.0, 0.12, -575, 1.05, 476.12);
    this.part(p, 0xffd23f, 4.45, 0.18, 0.08, -575, 2.35, 476.12);
    this.part(p, 0x2a2d30, 0.9, 0.9, 0.12, -576.6, 1.6, 476.12);
    // Container stacks on free ground (kept clear of the x -574 / z 492 road lines).
    this.stack(p, -632, 468, 0x2a5a63, 3);
    this.stack(p, -622, 474, 0xb0502a, 2, 0.06);
    this.stack(p, -602, 465, 0x3a6a8a, 2, -0.05);
    this.stack(p, -540, 469, 0x6a7a3a, 1);
    this.stack(p, -536, 475, 0x8a3b22, 1, 0.04);
    // Crane: static tower and boom; the hook and crate move in buildLift().
    this.part(p, 0x8a3b22, 0.8, 0.5, 0.8, -588, 0.25, 470);
    this.part(p, 0x39424a, 0.7, 6, 0.7, -588, 3.1, 470);
    this.part(p, 0x39424a, 0.55, 6, 0.55, -587.1, 3.1, 470);
    this.part(p, 0x8a3b22, 11, 0.6, 0.6, -582.5, 6.2, 470);
    this.part(p, 0x2fd8ff, 11, 0.16, 0.66, -582.5, 6.6, 470);
    this.part(p, 0x6e2f1a, 1.4, 1.2, 1.0, -589.4, 5.6, 470);
    this.part(p, 0x39424a, 0.16, 5.6, 0.16, -587.2, 3.0, 470.35);
    // Yard props: lamp poles, barrels, pallets and cones, all in the same batch.
    this.part(p, 0x39424a, 0.22, 4.2, 0.22, -548, 2.1, 470);
    this.part(p, 0x39424a, 0.5, 0.25, 0.5, -548, 4.3, 470);
    this.part(p, 0x39424a, 0.22, 4.6, 0.22, -573, 2.3, 478);
    this.part(p, 0x39424a, 0.5, 0.25, 0.5, -573, 4.7, 478);
    this.barrel(p, 0x8a3b22, -545.5, 468); this.barrel(p, 0x39424a, -544.5, 468.6); this.barrel(p, 0x2a5a63, -545, 469.6);
    this.part(p, 0x8a6a3a, 1.4, 0.14, 1.4, -545, 0.12, 472); this.part(p, 0x8a6a3a, 1.4, 0.14, 1.4, -543.4, 0.12, 472);
    for (const cx of [-563, -561, -559, -557]) this.cone(p, cx, 458.5);
    this.part(p, 0x39424a, 0.7, 0.7, 0.7, -548, 0.35, 482); this.part(p, 0x6e2f1a, 0.7, 0.5, 0.7, -548, 1.0, 482);
    const geo = mergeGeometries(p, false);
    p.forEach((g) => g.dispose());
    if (!geo) return;
    this.geos.push(geo);
    const mesh = new THREE.Mesh(geo, this.staticMat);
    mesh.name = 'dock-lift-gantry'; mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
  }

  private buildLamps() {
    // One unique glow material and one merged mesh: gate light, gantry lamp
    // and flood heads. The colour cycles, the intensity breathes.
    const parts: THREE.BufferGeometry[] = [];
    const gate = new THREE.SphereGeometry(0.34, 12, 10); gate.translate(CX, 3.85, GATE.z + 0.4); parts.push(gate);
    const lamp = new THREE.BoxGeometry(0.5, 0.25, 0.5); lamp.translate(-564.5, 4.15, GATE.z); parts.push(lamp);
    const head1 = new THREE.BoxGeometry(0.5, 0.25, 0.5); head1.translate(-548, 4.3, 470); parts.push(head1);
    const head2 = new THREE.BoxGeometry(0.5, 0.25, 0.5); head2.translate(-573, 4.7, 478); parts.push(head2);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.geos.push(geo);
    const mesh = new THREE.Mesh(geo, this.lampMat);
    mesh.name = 'dock-gate-light'; mesh.castShadow = false; mesh.receiveShadow = false;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
  }

  private buildSigns() {
    const parts: THREE.BufferGeometry[] = [];
    const lift = new THREE.BoxGeometry(2.6, 0.8, 0.15); lift.translate(-575, 2.2, 476.3); parts.push(lift);
    const gate = new THREE.BoxGeometry(3.2, 0.8, 0.15); gate.translate(-568, 2.2, 478.6); parts.push(gate);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.geos.push(geo);
    const mesh = new THREE.Mesh(geo, this.signMat);
    mesh.name = 'dock-lift-signs'; mesh.castShadow = false; mesh.receiveShadow = false;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
  }

  private buildLift() {
    // The only moving parts: one SharedInst batch - crate, hook stem, hook bar.
    this.liftBatch = inst.batch('box', 3, { owner: this.group });
    this.liftBatch.setColorAt(0, _c.setHex(0xc98a3a));
    this.liftBatch.setColorAt(1, _c.setHex(0x22262a));
    this.liftBatch.setColorAt(2, _c.setHex(0x22262a));
    this.placeLift(this.crateY);
  }

  private placeLift(y: number) {
    const b = this.liftBatch;
    if (!b || y === this.lastLiftY) return;
    this.lastLiftY = y;
    _m.compose(_p.set(-552, y, 475), _q, _s.set(1.1, 1.1, 1.1)); b.setMatrixAt(0, _m);
    _m.compose(_p.set(-552, y + 1.15, 475), _q, _s.set(0.18, 1.0, 0.18)); b.setMatrixAt(1, _m);
    _m.compose(_p.set(-552, y + 1.7, 475), _q, _s.set(0.5, 0.14, 0.14)); b.setMatrixAt(2, _m);
  }

  private spawnCars() {
    if (this.cars.length) return;
    try {
      const truck = this.game.spawnVehicle('truck-flat', new THREE.Vector3(-548, 0.9, 501), 0, 0x2a4a7a);
      truck.input.handbrake = true;
      this.cars.push(truck);
    } catch { /* no truck this load */ }
  }

  private green() { return this.phase % CYCLE < 4; }
  private state(): number { const ph = this.phase % CYCLE; return ph < 4 ? 0 : ph < 5 ? 1 : 2; }

  private setLamp(state: number) {
    if (state === this.lampState) return;
    this.lampState = state;
    this.lampMat.emissive.setHex(state === 0 ? 0x35c86a : state === 1 ? 0xffc833 : 0xff4433);
    this.ring.setColor(state === 0 ? 0x35c86a : state === 1 ? 0xffc833 : 0xff4433);
  }

  private sound(path: string, vol = 0.5) {
    try { (this.game as any).audio?.play(path, { volume: vol, position: new THREE.Vector3(CX, 1.5, 480) }); } catch { /* no audio */ }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private start() {
    if (this.disposed || this.running) return;
    this.running = true; this.left = SHIFT_S; this.clean = 0;
    this.game.bus.emit('mission', { kind: 'start', id: 'dock-container-lift', text: 'Green Gate Lift - 6 clean lifts' });
    this.game.hud.toast('SHIFT STARTED!', `Lift ${NEED} crates only on green - ${SHIFT_S} seconds`, 4);
    this.sound('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', 0.55);
  }

  private stop(won: boolean) {
    if (!this.running) return;
    this.running = false;
    this.liftAnim = 0;
    this.placeLift(this.crateY);
    if (won) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'dock container lift - 6 clean lifts' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'dock-container-lift' });
      this.game.hud.toast('SHIFT BANKED!', `+${PAY.job} dollars - ${NEED} clean lifts`, 5);
      this.sound('/assets/audio/kenney-interface-sounds/confirmation_002.ogg', 0.55);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'dock-container-lift' });
      this.game.hud.toast('SHIFT OVER', `${this.clean}/${NEED} clean lifts - no pay`, 4);
      this.sound('/assets/audio/kenney-interface-sounds/error_004.ogg', 0.45);
    }
  }

  private lift() {
    if (this.disposed || !this.running || this.liftAnim > 0) return;
    this.liftAnim = 0.001;
    if (this.green()) {
      this.clean++;
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'dock container lift - green lift' });
      this.game.hud.toast(`GREEN LIFT ${this.clean}/${NEED}`, `+${PAY.petty} dollars - clean, on green`, 2);
      this.sound('/assets/audio/kenney-interface-sounds/drop_002.ogg', 0.5);
      if (this.clean >= NEED) this.stop(true);
    } else {
      this.left = Math.max(0, this.left - RED_COST);
      this.game.hud.toast('RED-LIGHT LIFT!', `-${RED_COST} seconds - wait for green`, 3);
      this.sound('/assets/audio/kenney-interface-sounds/error_004.ogg', 0.45);
      if (this.left <= 0) this.stop(false);
    }
  }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const ride = this.game.player.vehicle ?? (this.game as any).flying;
    const rp = ride?.position ?? this.game.player.position;
    if ((cam.x - CX) ** 2 + (cam.z - CZ) ** 2 > NEAR * NEAR && (rp.x - CX) ** 2 + (rp.z - CZ) ** 2 > 60 * 60) {
      if (this.visible) { this.visible = false; this.group.visible = false; }
      this.setHud('');
      return;
    }
    if (!this.visible) { this.visible = true; this.group.visible = true; }
    const d = Math.min(dt, 0.05);
    this.phase += d;
    this.setLamp(this.state());
    const glow = 1.8 + Math.sin(this.phase * 5) * 0.55;
    if (Math.abs(glow - this.lastGlow) > 0.02) { this.lastGlow = glow; this.lampMat.emissiveIntensity = glow; }
    if (this.liftAnim > 0) {
      this.liftAnim += d / 0.7;
      if (this.liftAnim >= 1) { this.liftAnim = 0; this.placeLift(this.crateY); }
      else this.placeLift(this.crateY + Math.sin(this.liftAnim * Math.PI) * 2.0);
    }
    if (this.running) {
      this.left -= d;
      if (this.left <= 0) { this.left = 0; this.stop(false); }
    }
    const p = this.game.player.position;
    const atGate = !this.game.player.vehicle && !this.game.dead && (p.x - GATE.x) ** 2 + (p.z - GATE.z) ** 2 < 20.25;
    if (atGate) {
      this.game.frameBlips.push(this.blip);
      if (this.running) {
        (this.game as any).interact?.offer({
          id: 'dock-lift-crate', x: GATE.x, y: 1, z: GATE.z, r: 4.5, priority: 6, hold: 1,
          label: this.green() ? `Lift a crate - GREEN ${this.clean}/${NEED}` : `Lift a crate - RED, costs ${RED_COST}s`,
          act: () => this.lift(),
        });
      } else {
        (this.game as any).interact?.offer({
          id: 'dock-lift-shift', x: GATE.x, y: 1, z: GATE.z, r: 4.5, priority: 5,
          label: `Start a lift shift - ${NEED} clean lifts pay ${PAY.job}`,
          act: () => this.start(),
        });
      }
    }
    if (this.running) {
      this.setHud(`GREEN GATE LIFT ${this.clean}/${NEED} - ${Math.ceil(this.left)}s - ${this.green() ? 'GREEN - lift now' : 'wait for green'}`);
    } else {
      this.setHud(atGate ? `Green Gate Lift - ${NEED} clean lifts pay ${PAY.job}` : '');
    }
  }

  dispose() {
    this.disposed = true;
    this.running = false;
    for (const c of this.cars) if (!c.destroyed && this.game.player.vehicle !== c) { try { this.game.removeVehicle(c); } catch { /* gone */ } }
    this.cars.length = 0;
    this.lampMat.dispose();
    this.signMat.dispose();
    for (const g of this.geos) g.dispose();
    this.geos.length = 0;
    this.ring?.remove();
    this.liftBatch?.dispose();
    this.liftBatch = null;
    this.hud?.remove();
    this.game.gfx.scene.remove(this.group);
    delete (this.game as any).dockContainerLift;
  }
}

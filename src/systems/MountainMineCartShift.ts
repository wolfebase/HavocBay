import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';

// S4324: the drum is the tow. A cart only rolls while the rail drum turns
// toward the shaft (north); a wrong-way roll costs 10 s. One stone mine
// front, one drum hut and the rail merge into a single vertex-colour mesh;
// the drum wheel and the front lamp are the only moving things. Six good
// drum rolls in 150 s pay PAY.job. Ground y 28.3 at (500,-900).
const CX = 500, CZ = -900;
const TOP_Z = -932, BOT_Z = -868;               // shaft (north) to apron (south)
const DRUM_X = 507, DRUM_Z = -900;              // drum hut / offer point
const NEAR = 300;
const RUN_S = 150, NEED = 6;
const CYCLE_S = 7, TOWARD_S = 4;                // drum toward shaft 4 s, away 3 s

const _col = new THREE.Color();
const _m = new THREE.Matrix4();

function paint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.attributes.position.count;
  const arr = new Float32Array(n * 3);
  _col.setHex(hex);
  for (let i = 0; i < n; i++) { arr[i * 3] = _col.r; arr[i * 3 + 1] = _col.g; arr[i * 3 + 2] = _col.b; }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return g;
}
function box(parts: THREE.BufferGeometry[], w: number, h: number, d: number, x: number, y: number, z: number, hex: number, ry = 0) {
  const g = new THREE.BoxGeometry(w, h, d);
  if (ry) g.rotateY(ry);
  g.translate(x, y, z);
  parts.push(paint(g, hex));
}
function cyl(parts: THREE.BufferGeometry[], r: number, h: number, seg: number, x: number, y: number, z: number, hex: number, axisX = false) {
  const g = new THREE.CylinderGeometry(r, r, h, seg);
  if (axisX) g.rotateZ(Math.PI / 2);
  g.translate(x, y, z);
  parts.push(paint(g, hex));
}
function merged(parts: THREE.BufferGeometry[], mat: THREE.Material): THREE.Mesh | null {
  const geo = mergeGeometries(parts.map((p) => p.toNonIndexed()), false);
  parts.forEach((p) => p.dispose());
  if (!geo) return null;
  const mesh = new THREE.Mesh(geo, mat);
  mesh.castShadow = false;
  return mesh;
}

export class MountainMineCartShift implements System {
  static anchor = { x: CX, z: CZ, r: 70 };
  private group = new THREE.Group();
  private disposed = false;
  private running = false;
  private rolls = 0;
  private timeLeft = 0;
  private cool = 0;
  private drumT = 0;                            // seconds into the 7 s drum cycle
  private drumGroup = new THREE.Group();
  private cartGroup = new THREE.Group();
  private parked: VehicleType | null = null;
  private ring: InstBatch | null = null;
  private lampMat = mats.unique({ color: 0x442200, emissive: 0xffb52e, emissiveIntensity: 0.4, roughness: 0.5 });
  private bodyMat = mats.std({ vertexColors: true, roughness: 0.8, metalness: 0.2 });
  private blip: Blip = { x: DRUM_X, z: DRUM_Z, color: '#ffd23f', size: 8 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private lastPulse = -1;
  private lastRing = -1;

  constructor(private game: Game) {
    (game as any).mountainMineCartShift = this;
    this.group.name = 'mountain-mine-cart-shift';
    game.gfx.scene.add(this.group);
    this.buildStanding();
    this.buildDrum();
    this.buildCart();
    this.buildRing();
    this.spawnParked();
    props.add(this.group, 'neon', { x: CX, y: this.ground(CX, TOP_Z - 1) + 5.2, z: TOP_Z - 0.8, text: 'MINECART', color: 0xffc832 });
    props.add(this.group, 'lamp', { x: 512, z: -906 });
    props.add(this.group, 'floodlight', { x: 512, z: -894, rotY: -Math.PI / 2 });
    props.add(this.group, 'crates', { x: 509, z: -904, rotY: 0.3 });
    props.add(this.group, 'cones', { x: 508, z: -895, rotY: Math.PI / 2 });
    props.add(this.group, 'stall', { x: 514, z: -902, rotY: -0.4, text: 'MINE SHOP', color: 0xffc832 });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
  }

  private ground(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* flat fallback */ }
    return 28.3;
  }
  private toward(): boolean { return this.drumT < TOWARD_S; }

  // Stone front (north), drum hut (east) and rail: ONE merged mesh.
  private buildStanding() {
    const parts: THREE.BufferGeometry[] = [];
    const fy = this.ground(CX, TOP_Z);
    // Stone front: two piers + lintel, arch opening in the middle.
    for (const dx of [-4.6, 4.6]) {
      box(parts, 3.4, 6.4, 1.2, CX + dx, fy + 3.2, TOP_Z, 0x8a8f96);
      box(parts, 3.8, 0.5, 1.5, CX + dx, fy + 6.5, TOP_Z, 0x6f747c);
      box(parts, 3.8, 0.4, 1.5, CX + dx, fy + 0.2, TOP_Z, 0x5d3a1e);
    }
    box(parts, 12.6, 1.1, 1.3, CX, fy + 6.6, TOP_Z, 0x9aa0a8);          // lintel
    box(parts, 12.8, 0.45, 1.5, CX, fy + 7.3, TOP_Z, 0xffc832);          // gold trim
    box(parts, 2.2, 4.6, 1.0, CX, fy + 2.3, TOP_Z + 0.4, 0x14100c);       // shaft mouth
    box(parts, 12.8, 0.35, 2.2, CX, fy + 0.18, TOP_Z + 0.3, 0x8a8f96);    // foot
    box(parts, 1.0, 1.0, 1.0, CX - 2.2, fy + 0.5, TOP_Z + 1.4, 0xb03030);
    box(parts, 1.0, 1.0, 1.0, CX + 2.2, fy + 0.5, TOP_Z + 1.4, 0xb03030);
    // Drum hut east of the track.
    const hy = this.ground(DRUM_X + 2, DRUM_Z);
    box(parts, 5.4, 3.4, 4.6, DRUM_X + 2.4, hy + 1.7, DRUM_Z, 0x8a8f96);
    box(parts, 5.8, 0.4, 5.0, DRUM_X + 2.4, hy + 3.5, DRUM_Z, 0x5d3a1e);
    box(parts, 6.0, 0.35, 5.2, DRUM_X + 2.4, hy + 3.8, DRUM_Z, 0x6b4423, 0.04);
    box(parts, 1.4, 2.2, 0.2, DRUM_X + 2.4, hy + 1.1, DRUM_Z - 2.4, 0x2a1f14);
    box(parts, 1.0, 1.6, 0.2, DRUM_X + 0.2, hy + 0.8, DRUM_Z - 1.4, 0x3a3f46);
    box(parts, 0.5, 0.5, 0.5, DRUM_X - 0.6, hy + 2.6, DRUM_Z, 0xffc832);
    box(parts, 0.5, 0.5, 0.5, DRUM_X - 0.6, hy + 1.4, DRUM_Z, 0xb03030);
    // Rail: sleepers + two steel rails down the gentle slope.
    for (let z = TOP_Z + 2; z <= BOT_Z - 2; z += 4) {
      const y = this.ground(CX, z);
      box(parts, 3.4, 0.18, 0.55, CX, y + 0.09, z, 0x4a2d16);
      for (const sx of [-1, 1]) box(parts, 0.18, 0.22, 8.2, CX + sx * 0.75, this.ground(CX, z + 4) + 0.31, z + 4, 0x5a5e64);
    }
    const head = merged(parts, this.bodyMat);
    if (head) { head.receiveShadow = true; head.matrixAutoUpdate = false; head.updateMatrix(); this.group.add(head); }
    // Front lamp: one unique emissive mesh, pulsing with the drum.
    const lg = new THREE.SphereGeometry(0.28, 12, 10);
    const lamp = new THREE.Mesh(lg, this.lampMat);
    lamp.position.set(CX - 2.2, fy + 5.2, TOP_Z + 0.9);
    lamp.castShadow = false;
    this.group.add(lamp);
  }

  private buildDrum() {
    const parts: THREE.BufferGeometry[] = [];
    cyl(parts, 1.55, 0.55, 18, 0, 0, 0, 0x8a3a1e, true);                // rust drum
    cyl(parts, 1.62, 0.18, 18, -0.3, 0, 0, 0xffc832, true);             // gold rim
    cyl(parts, 1.62, 0.18, 18, 0.3, 0, 0, 0xffc832, true);
    cyl(parts, 0.3, 0.9, 10, 0, 0, 0, 0x3a3f46, true);                   // axle
    for (let i = 0; i < 4; i++) {                                      // spokes
      const a = (i * Math.PI) / 2;
      const g = new THREE.BoxGeometry(0.14, 2.9, 0.14);
      g.rotateX(a);
      parts.push(paint(g, 0x3a3f46));
    }
    const drum = merged(parts, this.bodyMat);
    if (drum) this.drumGroup.add(drum);
    this.drumGroup.position.set(DRUM_X, this.ground(DRUM_X, DRUM_Z) + 2.0, DRUM_Z);
    this.group.add(this.drumGroup);
  }

  private buildCart() {
    const parts: THREE.BufferGeometry[] = [];
    box(parts, 1.7, 0.5, 2.6, 0, 0.65, 0, 0x8a6a2f);
    box(parts, 1.7, 0.45, 2.6, 0, 1.05, 0, 0xb03030);
    box(parts, 0.12, 0.5, 2.5, -0.8, 0.65, 0, 0x4a2d16);
    box(parts, 0.12, 0.5, 2.5, 0.8, 0.65, 0, 0x4a2d16);
    for (const sx of [-0.8, 0.8]) for (const sz of [-1.0, 1.0]) cyl(parts, 0.3, 0.16, 10, sx, 0.3, sz, 0x3a3f46, true);
    const cart = merged(parts, this.bodyMat);
    if (cart) this.cartGroup.add(cart);
    this.placeCart(0);
    this.group.add(this.cartGroup);
  }

  private placeCart(step: number) {
    const z = BOT_Z + ((TOP_Z - BOT_Z) / NEED) * step;
    this.cartGroup.position.set(CX, this.ground(CX, z) + 0.35, z);
  }

  private buildRing() {
    this.ring = inst.batch('ring', 1, { owner: this.group });
    if (this.ring) {
      _m.makeTranslation(DRUM_X, this.ground(DRUM_X, DRUM_Z) + 0.15, DRUM_Z);
      this.ring.setMatrixAt(0, _m);
      this.ring.setColorAt(0, _col.setHex(0xffd23f));
    }
  }

  private spawnParked() {
    try {
      const v = this.game.spawnVehicle('sedan', new THREE.Vector3(517, this.ground(517, -897) + 0.9, -897), Math.PI / 2, 0x2a6fd8);
      if (v) { v.input.handbrake = true; this.parked = v; }
    } catch { this.parked = null; }
  }

  start() {
    if (this.running || this.disposed) return;
    if (!charge(this.game, PAY.petty, 'mine cart drum shift')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars needed for the shift`);
      return;
    }
    this.running = true; this.rolls = 0; this.timeLeft = RUN_S; this.cool = 0;
    this.placeCart(0);
    this.game.bus.emit('mission', { kind: 'start', id: 'mountain-mine-cart-shift', text: `Drum rolls: ${NEED} good rolls in ${RUN_S}s` });
    this.game.hud.toast('DRUM SHIFT', `Roll only while the drum turns toward the shaft - ${PAY.petty} dollars`);
    this.playSfx('confirmation_001.ogg');
  }
  stop() {
    if (!this.running) return;
    this.running = false; this.setHud('');
    this.game.bus.emit('mission', { kind: 'fail', id: 'mountain-mine-cart-shift' });
    this.game.hud.toast('SHIFT CALLED OFF', `${this.rolls}/${NEED} drum rolls`);
  }
  cancel() { this.stop(); }
  abort() { this.stop(); }
  busy(): boolean { return this.running; }

  private endRun(win: boolean) {
    if (!this.running) return;
    this.running = false; this.setHud('');
    if (win) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'mine cart drum shift' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'mountain-mine-cart-shift' });
      this.game.hud.toast('SHIFT DONE', `${NEED} drum rolls - +${PAY.job} dollars`);
      this.playSfx('confirmation_001.ogg');
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'mountain-mine-cart-shift' });
      this.game.hud.toast('OUT OF TIME', `${this.rolls}/${NEED} drum rolls`);
    }
  }

  private tryRoll() {
    if (!this.running || this.cool > 0) return;
    this.cool = 1;
    if (this.toward()) {
      this.rolls++;
      this.placeCart(this.rolls);
      this.game.hud.toast(`DRUM ROLL ${this.rolls}/${NEED}`, 'With the drum - cart toward the shaft');
      this.playSfx('confirmation_001.ogg');
      if (this.rolls >= NEED) this.endRun(true);
    } else {
      this.timeLeft = Math.max(0, this.timeLeft - 10);
      this.game.hud.toast('WRONG WAY', 'Drum turns away from the shaft - -10 seconds');
      this.playSfx('error_001.ogg');
    }
  }

  private playSfx(name: string) {
    try { (this.game as any).audio?.play?.(`/assets/audio/kenney-interface-sounds/${name}`, { volume: 0.5, position: new THREE.Vector3(CX, this.ground(CX, CZ) + 2, CZ) }); } catch { /* sound optional */ }
  }
  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    if ((cam.x - CX) ** 2 + (cam.z - CZ) ** 2 > NEAR * NEAR) { if (this.group.visible) this.group.visible = false; return; }
    if (!this.group.visible) this.group.visible = true;
    const d = Math.min(dt, 0.05);
    // The drum always turns; toward the shaft it pulls, away it idles back.
    this.drumT = (this.drumT + d) % CYCLE_S;
    this.drumGroup.rotation.x += (this.toward() ? 1 : -1) * 2.4 * d;
    const pulse = Math.round((this.toward() ? 1.6 + Math.sin(this.game.time * 8) * 0.5 : 0.35) * 20) / 20;
    if (pulse !== this.lastPulse) { this.lastPulse = pulse; this.lampMat.emissiveIntensity = pulse; }
    if (this.running) {
      this.cool = Math.max(0, this.cool - d);
      this.timeLeft -= d;
      if (this.timeLeft <= 0) { this.endRun(false); return; }
    }
    if (this.ring) {
      const scale = this.running ? (this.toward() ? 3 : 1.6) : 3;
      if (scale !== this.lastRing) {
        this.lastRing = scale;
        _m.makeScale(scale, 1, scale); _m.setPosition(DRUM_X, this.ground(DRUM_X, DRUM_Z) + 0.15, DRUM_Z);
        this.ring.setMatrixAt(0, _m);
      }
    }
    const inter = (this.game as any).interact;
    const p = this.game.player.position;
    const nearDrum = (p.x - DRUM_X) ** 2 + (p.z - DRUM_Z) ** 2 < 36 && !this.game.dead && !this.game.player.vehicle;
    if (!nearDrum) { this.setHud(this.running ? this.runHud() : ''); return; }
    if (!this.running) {
      this.setHud(`Mine Cart - drum ${this.toward() ? 'TOWARD shaft' : 'turning away'} - shift pays ${PAY.job} dollars`);
      if (inter && typeof inter.offer === 'function') inter.offer({
        id: 'mine-cart-shift-start', x: DRUM_X, y: this.ground(DRUM_X, DRUM_Z) + 1, z: DRUM_Z, r: 6, priority: 4,
        label: `Start drum shift - ${PAY.petty} dollars, ${NEED} rolls pay ${PAY.job} dollars`,
        act: () => this.start(),
      });
    } else {
      this.setHud(this.runHud());
      if (inter && typeof inter.offer === 'function') inter.offer({
        id: 'mine-cart-shift-roll', x: DRUM_X, y: this.ground(DRUM_X, DRUM_Z) + 1, z: DRUM_Z, r: 6, priority: 4,
        label: this.toward() ? 'Roll with the drum - toward the shaft' : 'Roll - drum turning away',
        act: () => this.tryRoll(),
      });
    }
    if (this.running) this.game.frameBlips.push(this.blip);
  }

  private runHud(): string {
    return `DRUM ${this.rolls}/${NEED} - ${Math.ceil(this.timeLeft)}s - ${this.toward() ? 'ROLL NOW - toward shaft' : 'wait - drum away'}`;
  }

  debug() {
    return { active: this.running, visible: this.group.visible, running: this.running, rolls: this.rolls, timeLeft: Math.max(0, Math.ceil(this.timeLeft)), toward: this.toward(), hasParked: !!this.parked };
  }

  dispose() {
    this.disposed = true;
    this.running = false;
    if (this.parked && !this.parked.destroyed && this.game.player.vehicle !== this.parked) {
      try { this.game.removeVehicle(this.parked); } catch { /* already gone */ }
    }
    this.parked = null;
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh && m.geometry) m.geometry.dispose(); });
    this.lampMat.dispose();
    this.ring?.dispose(); this.ring = null;
    this.setHud('');
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).mountainMineCartShift;
  }
}

type VehicleType = import('../entities/Vehicle').Vehicle;

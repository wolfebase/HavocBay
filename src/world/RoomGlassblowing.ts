/**
 * S3425 - Palm Flats glass studio front at block centre (369, -369), ground y 0.
 * The bellows sets the pressure: the gauge swings on its own, so a blow only
 * counts while the needle is in the green band. One desk offer starts a
 * 120-second Green Blow session for PAY.petty: 6 clean green blows pay
 * PAY.job; a red-gauge blow costs 10 seconds. Exterior front only.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from '../systems/Bank';
import { charge } from '../core/Wallet';

const CX = 369, CZ = -369;
const FRONT_Z = CZ + 7; // -362, facade faces +z (south, toward the show spot)
const BENCH_X = CX, BENCH_Z = FRONT_Z + 1.6;
const GREEN_LO = 0.38, GREEN_HI = 0.62;
const SESSION = 120, NEED = 6, RED_COST = 10;
const NEAR = 300;

const _col = new THREE.Color();

function tinted(geo: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const g = geo.toNonIndexed();
  const n = g.getAttribute('position').count;
  const arr = new Float32Array(n * 3);
  _col.setHex(hex);
  for (let i = 0; i < n; i++) { arr[i * 3] = _col.r; arr[i * 3 + 1] = _col.g; arr[i * 3 + 2] = _col.b; }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return g;
}
function box(parts: THREE.BufferGeometry[], w: number, h: number, d: number, x: number, y: number, z: number, hex: number, ry = 0) {
  const g = tinted(new THREE.BoxGeometry(w, h, d), hex);
  if (ry) g.rotateY(ry);
  g.translate(x, y, z);
  parts.push(g);
}

export class RoomGlassblowing implements System {
  static anchor = { x: CX, z: CZ, r: 60 };
  private group = new THREE.Group();
  private ring: InstHandle;
  private glow = mats.unique({ color: 0xff6a2a, emissive: 0xff5a1a, emissiveIntensity: 2, roughness: 0.3 });
  private needle!: THREE.Mesh;
  private needleGeo!: THREE.BufferGeometry;
  private myGeos: THREE.BufferGeometry[] = [];
  private mergedGeo!: THREE.BufferGeometry;
  private hud: HTMLDivElement;
  private lastHud = '';
  private disposed = false;
  private running = false;
  private left = 0;
  private clean = 0;
  private reds = 0;
  private pressure = 0.5;
  private phase = 0;
  private blowCd = 0;
  private car: import('../entities/Vehicle').Vehicle | null = null;
  private blip = { x: CX, z: BENCH_Z, color: '#ff9a3a', size: 8 };

  constructor(private game: Game) {
    (game as any).glassblowing = this;
    this.group.name = 'glassblowing';
    this.game.gfx.scene.add(this.group);
    this.buildFront();
    props.add(this.group, 'neon', { x: CX, y: 3.4, z: FRONT_Z + 0.3, text: 'GLASS', color: 0x2ad8c8 });
    props.add(this.group, 'desk', { x: BENCH_X, z: BENCH_Z, rotY: 0, text: 'BLOW', color: 0xff9a3a });
    props.add(this.group, 'stall', { x: CX - 7, z: FRONT_Z + 1.2, rotY: 0.15, text: 'GLASS', color: 0x2ad8c8 });
    props.add(this.group, 'lamp', { x: CX + 6.5, z: FRONT_Z + 1.4, color: 0xffd98a });
    props.add(this.group, 'floodlight', { x: CX - 8.5, z: FRONT_Z - 0.6, rotY: 0, color: 0xffd98a });
    props.add(this.group, 'barrels', { x: CX + 8.2, z: FRONT_Z + 1.3, rotY: 0.4, color: 0xb87333 });
    this.ring = inst.add('ring', { x: BENCH_X, y: 0.06, z: BENCH_Z, scale: 3, color: 0xff9a3a, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.running) this.endSession(false, 'The glass cools while you are down.'); });
    try {
      this.car = this.game.spawnVehicle('sedan', new THREE.Vector3(401.5, 0.9, CZ), 0, 0x2ad8c8);
      if (this.car) this.car.input.handbrake = true;
    } catch { this.car = null; }
  }

  private buildFront() {
    const P: THREE.BufferGeometry[] = [];
    // Palm Flats sand apron
    box(P, 26, 0.12, 18, CX, 0.06, FRONT_Z + 5, 0xd9b87f);
    box(P, 22, 0.08, 3, CX, 0.04, FRONT_Z + 2.2, 0xc9a86e);
    // Stucco studio: front, sides, back, roof, coral parapet trim
    box(P, 20, 4.2, 0.4, CX, 2.1, FRONT_Z, 0xf2e6d0);
    box(P, 0.4, 4.2, 12, CX - 10, 2.1, CZ + 1, 0xe8d8bc);
    box(P, 0.4, 4.2, 12, CX + 10, 2.1, CZ + 1, 0xe8d8bc);
    box(P, 20, 4.2, 0.4, CX, 2.1, CZ - 5, 0xe8d8bc);
    box(P, 20.6, 0.35, 12.6, CX, 4.35, CZ + 1, 0x8a6a4a);
    box(P, 20.8, 0.45, 0.5, CX, 4.65, FRONT_Z, 0xff6a4a);
    box(P, 0.5, 0.45, 12.8, CX - 10.2, 4.65, CZ + 1, 0xff6a4a);
    box(P, 0.5, 0.45, 12.8, CX + 10.2, 4.65, CZ + 1, 0xff6a4a);
    // Turquoise awning stripes over the front
    for (let i = 0; i < 5; i++) box(P, 3.6, 0.14, 2.2, CX - 8 + i * 4, 3.15, FRONT_Z + 1.1, i % 2 ? 0x2ad8c8 : 0xf2e6d0, 0.18);
    // Door + turquoise windows
    box(P, 2, 2.6, 0.2, CX + 5.5, 1.3, FRONT_Z + 0.15, 0x5e4630);
    box(P, 2.2, 0.18, 0.5, CX + 5.5, 2.72, FRONT_Z + 0.2, 0xff6a4a);
    box(P, 3, 1.6, 0.15, CX - 5.5, 2.2, FRONT_Z + 0.15, 0x2ad8c8);
    box(P, 3, 1.6, 0.15, CX + 1, 2.2, FRONT_Z + 0.15, 0x2ad8c8);
    box(P, 0.12, 1.6, 0.2, CX - 5.5, 2.2, FRONT_Z + 0.22, 0xf2e6d0);
    box(P, 0.12, 1.6, 0.2, CX + 1, 2.2, FRONT_Z + 0.22, 0xf2e6d0);
    // Copper furnace mouth (left of the bench, on the facade)
    box(P, 2.6, 2, 0.9, CX - 6.5, 1.15, FRONT_Z + 0.45, 0xb87333);
    box(P, 3, 0.3, 1.1, CX - 6.5, 2.25, FRONT_Z + 0.45, 0x8a4f22);
    box(P, 0.8, 1.4, 0.8, CX - 6.5, 3.6, FRONT_Z - 0.4, 0x9a938a); // chimney
    // Bellows on the bench: two boards + cloth, facing the player
    box(P, 1.8, 0.12, 0.9, BENCH_X, 1.25, BENCH_Z, 0x8a6a42, 0.3);
    box(P, 1.8, 0.12, 0.9, BENCH_X, 1.55, BENCH_Z - 0.55, 0x8a6a42, -0.35);
    box(P, 1.4, 0.35, 0.7, BENCH_X, 1.42, BENCH_Z - 0.25, 0xd8cfc0, 0.1);
    // Coral steps + turquoise trim at the base
    box(P, 20.4, 0.22, 0.8, CX, 0.11, FRONT_Z + 0.5, 0xff6a4a);
    // Bellows gauge dial (merged): face, green band, rim
    const dial = tinted(new THREE.CircleGeometry(0.48, 24), 0x12303a);
    dial.translate(CX - 2.6, 2.35, FRONT_Z + 0.25); P.push(dial);
    const band = tinted(new THREE.RingGeometry(0.34, 0.45, 20, 1, Math.PI / 2 - 0.29, 0.58), 0x3cdc5a);
    band.translate(CX - 2.6, 2.35, FRONT_Z + 0.27); P.push(band);
    const rim = tinted(new THREE.RingGeometry(0.48, 0.54, 24, 1), 0xb87333);
    rim.translate(CX - 2.6, 2.35, FRONT_Z + 0.26); P.push(rim);
    const geo = mergeGeometries(P, false);
    P.forEach((g) => g.dispose());
    if (!geo) return;
    this.mergedGeo = geo;
    const front = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85 }));
    front.receiveShadow = true;
    this.group.add(front);
    // Furnace mouth + lamp share the one unique emissive material
    const mouthGeo = new THREE.PlaneGeometry(1.6, 1.2); this.myGeos.push(mouthGeo);
    const mouth = new THREE.Mesh(mouthGeo, this.glow);
    mouth.position.set(CX - 6.5, 1.05, FRONT_Z + 0.92);
    this.group.add(mouth);
    const lampGeo = new THREE.SphereGeometry(0.22, 12, 10); this.myGeos.push(lampGeo);
    const lamp = new THREE.Mesh(lampGeo, this.glow);
    lamp.position.set(CX - 6.5, 2.55, FRONT_Z + 0.6);
    this.group.add(lamp);
    // Gauge needle (pivots on the dial)
    this.needleGeo = new THREE.BoxGeometry(0.07, 0.42, 0.05).translate(0, 0.2, 0);
    this.needle = new THREE.Mesh(this.needleGeo, this.glow);
    this.needle.position.set(CX - 2.6, 2.35, FRONT_Z + 0.3);
    this.group.add(this.needle);
  }

  private get green() { return this.pressure >= GREEN_LO && this.pressure <= GREEN_HI; }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private startSession() {
    if (this.running) return;
    if (!charge(this.game, PAY.petty, 'glassblowing Green Blow session')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars for a session`);
      return;
    }
    this.running = true; this.left = SESSION; this.clean = 0; this.reds = 0; this.blowCd = 0;
    this.game.bus.emit('mission', { kind: 'start', id: 'glassblowing-green-blow', text: 'Green Blow: 6 clean pieces' });
    this.game.hud.toast('GREEN BLOW', 'Blow only while the gauge is green');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5 });
  }

  private endSession(pay: boolean, why: string) {
    if (!this.running) return;
    this.running = false;
    if (pay && this.clean >= NEED) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'glassblowing Green Blow' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'glassblowing-green-blow' });
      this.game.hud.toast('SESSION BANKED', `6 clean pieces: +${PAY.job} dollars`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'glassblowing-green-blow' });
      this.game.hud.toast('SESSION OVER', `${why} (${this.clean}/${NEED} clean)`);
    }
    this.setHud('');
  }

  private blow() {
    if (!this.running || this.blowCd > 0) return;
    this.blowCd = 1;
    if (this.green) {
      this.clean++;
      this.game.hud.toast('CLEAN BLOW', `${this.clean}/${NEED} pieces - gauge green`);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5 });
      if (this.clean >= NEED) this.endSession(true, '');
    } else {
      this.reds++;
      this.left -= RED_COST;
      this.game.hud.toast('RED GAUGE', `Pressure too ${this.pressure < GREEN_LO ? 'low' : 'high'} -10 seconds`);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5 });
      if (this.left <= 0) this.endSession(false, 'Time ran out');
    }
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    this.group.visible = dx * dx + dz * dz < NEAR * NEAR;
    if (!this.group.visible) { this.setHud(''); return; }
    this.phase += dt;
    // Bellows breath: pressure swings in and out on its own, green windows recur.
    this.pressure = 0.5 + 0.46 * Math.sin(this.phase * 0.9 + 0.6 * Math.sin(this.phase * 0.37));
    this.needle.rotation.z = (0.5 - this.pressure) * 2.4;
    this.glow.emissiveIntensity = 1.3 + this.pressure * 2.4;
    this.ring.setVisible(this.running);
    const p = this.game.player.position;
    const pd2 = (p.x - CX) ** 2 + (p.z - BENCH_Z) ** 2;
    if (pd2 < 150 * 150) this.game.frameBlips.push(this.blip);
    if (!this.running) {
      if (!this.game.player.vehicle && !this.game.dead && pd2 < 36) {
        (this.game as any).interact?.offer({
          id: 'glassblowing-start', x: BENCH_X, y: 1, z: BENCH_Z, r: 4, priority: 3,
          label: `Green Blow session - ${PAY.petty} dollars`,
          act: () => this.startSession(),
        });
        this.setHud('');
      } else this.setHud('');
      return;
    }
    this.left -= dt;
    this.blowCd = Math.max(0, this.blowCd - dt);
    if (this.left <= 0) { this.endSession(false, 'Time ran out'); return; }
    if (this.game.player.vehicle || this.game.dead) { this.endSession(false, 'You left the bench'); return; }
    if (pd2 < 36) {
      (this.game as any).interact?.offer({
        id: 'glassblowing-blow', x: BENCH_X, y: 1, z: BENCH_Z, r: 4, priority: 4,
        label: this.green ? 'Blow - GREEN!' : 'Blow - red gauge -10s',
        act: () => this.blow(),
      });
    }
    this.setHud(`GREEN BLOW ${this.clean}/${NEED} - ${Math.ceil(this.left)}s - ${this.green ? 'GREEN' : 'red gauge'}`);
  }

  busy() { return this.running; }

  debug() {
    return { active: this.running, visible: this.group.visible, clean: this.clean, left: Math.ceil(this.left), pressure: +this.pressure.toFixed(2), green: this.green, x: CX, z: CZ };
  }

  dispose() {
    this.disposed = true;
    this.running = false;
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) this.game.removeVehicle(this.car);
    this.car = null;
    this.ring.remove();
    this.game.gfx.scene.remove(this.group);
    this.mergedGeo?.dispose();
    this.needleGeo?.dispose();
    for (const g of this.myGeos) g.dispose();
    this.glow.dispose();
    this.hud?.remove();
    delete (this.game as any).glassblowing;
  }
}

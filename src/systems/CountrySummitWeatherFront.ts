import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';
import type { Vehicle } from '../entities/Vehicle';

// The fun is: the front only moves when you feed it - push the wall over the ridge,
// and between feeds it pushes back. Feed only while it is advancing.
const CX = -900;
const CZ = -974;
const GY = 215.5;
const NEAR = 300;
const NEED = 6;
const DURATION = 150;
const WEST = -15;
const EAST = 15;
const ADV_SPEED = 4.5;
const BACK_SPEED = 1.4;
const _c = new THREE.Color();
const _v = new THREE.Vector3();

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.attributes.position.count;
  const arr = new Float32Array(n * 3);
  _c.setHex(hex);
  for (let i = 0; i < n; i++) { arr[i * 3] = _c.r; arr[i * 3 + 1] = _c.g; arr[i * 3 + 2] = _c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return g;
}

export class CountrySummitWeatherFront implements System {
  static anchor = { x: CX, z: CZ, r: 40 };

  private group = new THREE.Group();
  private frontGroup = new THREE.Group();
  private ring: InstHandle;
  private beaconMat = mats.unique({ color: 0xbfd9ff, emissive: 0x66b6ff, emissiveIntensity: 0.6, roughness: 0.4 });
  private mergedMat = mats.std({ vertexColors: true, roughness: 0.85, metalness: 0.12 });
  private myGeos: THREE.BufferGeometry[] = [];
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip = { x: CX, z: CZ, color: '#ffd23f', size: 9, job: true };
  private disposed = false;
  private car: Vehicle | null = null;

  private live = false;
  private timeLeft = 0;
  private pushes = 0;
  private pos = WEST;
  private boostT = 0;
  private advancing = false;

  constructor(private game: Game) {
    (game as any).countrySummitWeatherFront = this;
    this.group.name = 'country-summit-weather-front';
    game.gfx.scene.add(this.group);
    this.build();
    this.ring = inst.add('ring', { x: CX, y: GY + 0.08, z: CZ + 2, scale: 3, color: 0xffd23f, owner: this.group });
    this.spawnCar();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffe9a8;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    const phone = (game as any).phone;
    if (phone && typeof phone.registerApp === 'function') {
      phone.registerApp({
        key: 'summitfront', name: 'WEATHER FRONT', glyph: 'F', bg: '#7a5a12',
        rows: () => [
          { t: 'Front wall', s: this.live ? `${this.pushes}/${NEED} pushes - ${this.advancing ? 'ADVANCING - feed it' : 'retreating'} - ${Math.ceil(this.timeLeft)}s` : `Start for ${PAY.petty} dollars, ${NEED} pushes pay ${PAY.job} dollars`, c: '#ffe9a8' },
          { t: 'Start the front', s: `${DURATION}s front`, act: () => { if (!this.live) this.start(); } },
        ],
      });
    }
  }

  private spawnCar() {
    try {
      const v = this.game.spawnVehicle('suv', _v.set(CX + 13, GY + 0.9, CZ + 8), -0.45, 0xb5651d);
      this.car = v;
      const tr = (this.game as any).traffic;
      if (tr?.drivers) tr.drivers.delete(v);
    } catch { this.car = null; }
  }

  private build() {
    props.add(this.group, 'sign', { x: CX, y: GY, z: CZ + 5, rotY: Math.PI, text: 'WEATHER', color: 0xd9a832 });
    props.add(this.group, 'lamp', { x: CX - 7.5, y: GY, z: CZ + 5 });
    props.add(this.group, 'floodlight', { x: CX + 6.5, y: GY, z: CZ - 4.5, rotY: -0.7 });
    props.add(this.group, 'stall', { x: CX - 9, y: GY, z: CZ + 2, rotY: 0.35, text: 'FRONT FEED', color: 0xd9a832 });
    props.add(this.group, 'desk', { x: CX + 4.5, y: GY, z: CZ + 5.5, rotY: -0.4, text: 'FEED' });
    props.add(this.group, 'cones', { x: CX + 6, y: GY, z: CZ + 7, rotY: -Math.PI / 2 });

    // Stone summit hut: one merged vertex-coloured mesh, rust roof, gold trim.
    const parts: THREE.BufferGeometry[] = [];
    const put = (g: THREE.BufferGeometry, x: number, y: number, z: number, hex: number) => { g.translate(x, y, z); parts.push(tint(g, hex)); };
    put(new THREE.BoxGeometry(5.6, 0.4, 4.4).toNonIndexed(), 0, 0.2, 0, 0x7a7468);
    put(new THREE.BoxGeometry(4.8, 2.4, 0.24).toNonIndexed(), 0, 1.6, 2.1, 0x8d8a80);
    put(new THREE.BoxGeometry(4.8, 2.4, 0.24).toNonIndexed(), 0, 1.6, -2.1, 0x82807a);
    put(new THREE.BoxGeometry(0.24, 2.4, 4.2).toNonIndexed(), -2.4, 1.6, 0, 0x8d8a80);
    put(new THREE.BoxGeometry(0.24, 2.4, 4.2).toNonIndexed(), 2.4, 1.6, 0, 0x82807a);
    put(new THREE.BoxGeometry(1.15, 2.05, 0.14).toNonIndexed(), 1.3, 1.45, 2.18, 0x6b4423);
    put(new THREE.BoxGeometry(1.05, 1.05, 0.14).toNonIndexed(), -1.25, 2.15, 2.18, 0xffd98a);
    put(new THREE.BoxGeometry(1.05, 1.05, 0.14).toNonIndexed(), -1.25, 2.15, -2.18, 0x9fb4c4);
    put(new THREE.BoxGeometry(5.2, 0.24, 0.24).toNonIndexed(), 0, 3.0, 2.2, 0xd9a832);
    put(new THREE.BoxGeometry(0.7, 1.7, 0.7).toNonIndexed(), -1.7, 4.0, -1.2, 0x9a958a);
    for (const s of [-1, 1]) {
      const roof = new THREE.BoxGeometry(5.4, 0.2, 2.7).toNonIndexed();
      roof.rotateX(s * 0.52);
      roof.translate(0, 3.55, s > 0 ? -2.35 : 2.35);
      parts.push(tint(roof, 0xa85a2c));
      const cap = new THREE.BoxGeometry(5.2, 0.16, 1.3).toNonIndexed();
      cap.rotateX(s * 0.52);
      cap.translate(0, 3.88, s > 0 ? -2.15 : 2.15);
      parts.push(tint(cap, 0xd9a832));
    }
    for (const sx of [-2.6, 2.6]) for (const sz of [-2.2, 2.2]) put(new THREE.BoxGeometry(0.3, 0.7, 0.3).toNonIndexed(), sx, 0.1, sz, 0x5d5548);
    const hutGeo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (hutGeo) {
      this.myGeos.push(hutGeo);
      const hut = new THREE.Mesh(hutGeo, this.mergedMat);
      hut.position.set(CX, GY, CZ);
      hut.receiveShadow = true;
      this.group.add(hut);
    }

    // Front wall + beacon mast: one merged mesh that slides with the front.
    const fp: THREE.BufferGeometry[] = [];
    const fput = (g: THREE.BufferGeometry, x: number, y: number, z: number, hex: number) => { g.translate(x, y, z); fp.push(tint(g, hex)); };
    const heights = [6.2, 7.6, 8.6, 7.4, 6.0];
    for (let i = 0; i < heights.length; i++) {
      const z = -6.4 + i * 3.2;
      fput(new THREE.BoxGeometry(0.9, heights[i], 2.9).toNonIndexed(), 0, heights[i] / 2, z, i % 2 ? 0x43566e : 0x3a4a5e);
      fput(new THREE.BoxGeometry(1.1, 0.28, 3.0).toNonIndexed(), 0, heights[i] + 0.14, z, 0xd9a832);
      fput(new THREE.BoxGeometry(0.7, 0.7, 2.6).toNonIndexed(), 0, heights[i] + 0.55, z, 0xdfe9f2);
    }
    fput(new THREE.BoxGeometry(1.1, 0.5, 14.6).toNonIndexed(), 0, 0.25, 0, 0x8d8a80);
    fput(new THREE.BoxGeometry(0.3, 10.2, 0.3).toNonIndexed(), -0.45, 5.1, -5.5, 0x4a4a4a);
    fput(new THREE.BoxGeometry(2.2, 0.18, 0.18).toNonIndexed(), -0.45, 8.6, -5.5, 0xd9a832);
    fput(new THREE.BoxGeometry(1.4, 0.18, 0.18).toNonIndexed(), -0.45, 9.4, -5.5, 0xd9a832);
    fput(new THREE.BoxGeometry(0.9, 0.6, 0.9).toNonIndexed(), -0.45, 9.9, -5.5, 0x2e3a48);
    for (const s of [-1, 1]) fput(new THREE.BoxGeometry(0.24, 3.2, 0.24).toNonIndexed(), s * 1.1, 1.6, -5.5, 0xa85a2c);
    const frontGeo = mergeGeometries(fp, false);
    fp.forEach((g) => g.dispose());
    this.frontGroup.name = 'weather-front-wall';
    this.frontGroup.visible = false;
    this.frontGroup.position.set(CX + WEST, GY, CZ - 2);
    if (frontGeo) {
      this.myGeos.push(frontGeo);
      const wall = new THREE.Mesh(frontGeo, this.mergedMat);
      wall.castShadow = false; wall.receiveShadow = true;
      this.frontGroup.add(wall);
    }
    const bg = new THREE.SphereGeometry(0.34, 12, 9);
    this.myGeos.push(bg);
    const beacon = new THREE.Mesh(bg, this.beaconMat);
    beacon.position.set(-0.45, 10.55, -5.5);
    beacon.castShadow = false;
    this.frontGroup.add(beacon);
    this.group.add(this.frontGroup);
  }

  start() {
    if (this.live || this.disposed) return;
    if (!charge(this.game, PAY.petty, 'weather front')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars needed to feed the front`);
      return;
    }
    this.live = true;
    this.timeLeft = DURATION;
    this.pushes = 0;
    this.pos = WEST;
    this.boostT = 4;
    this.advancing = true;
    this.frontGroup.visible = true;
    this.frontGroup.position.set(CX + this.pos, GY, CZ - 2);
    this.ring.setColor(0xffd23f);
    this.game.bus.emit('mission', { kind: 'start', id: 'summit-weather-front', text: `Feed the front - ${NEED} pushes over the ridge` });
    this.game.hud.toast('WEATHER FRONT FED', `Feed it while it advances - ${NEED} pushes pay ${PAY.job} dollars`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.45, position: _v.set(CX, GY + 1, CZ) });
  }

  stop() {
    if (!this.live) return;
    this.live = false;
    this.advancing = false;
    this.boostT = 0;
    this.frontGroup.visible = false;
    this.beaconMat.emissiveIntensity = 0.5;
    this.ring.setColor(0xffd23f);
    this.setHud('');
  }

  private feed() {
    if (!this.live) return;
    if (!this.advancing) {
      this.timeLeft = Math.max(0, this.timeLeft - 10);
      this.game.hud.toast('FRONT RETREATING', '-10 seconds - wait until it advances');
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.4, position: _v.set(CX, GY + 1, CZ) });
      if (this.timeLeft <= 0) this.fail();
      return;
    }
    this.pushes++;
    this.boostT = 3.5;
    this.game.hud.toast(`PUSH ${this.pushes}/${NEED}`, this.pos > 4 ? 'Over the ridge - keep feeding!' : 'The front surges forward');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/whoosh_001.ogg', { volume: 0.45, position: _v.set(CX + this.pos, GY + 2, CZ) });
    if (this.pushes >= NEED) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'weather front pushed over the ridge' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'summit-weather-front' });
      this.game.hud.toast('FRONT BANKED', `+${PAY.job} dollars - the ridge is yours`);
      this.stop();
    }
  }

  private fail() {
    this.game.bus.emit('mission', { kind: 'fail', id: 'summit-weather-front' });
    this.game.hud.toast('FRONT DIED OUT', 'The wall slipped back down the summit - feed it again');
    this.stop();
  }

  busy(): boolean { return this.live; }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private playerNear(r: number): boolean {
    const p = this.game.player.position;
    return !this.game.player.vehicle && !this.game.dead && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < r * r;
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    if (dx * dx + dz * dz > NEAR * NEAR) { this.group.visible = false; return; }
    this.group.visible = true;
    const d = Math.min(dt, 0.05);
    if (!this.live) {
      this.beaconMat.emissiveIntensity = 0.5 + Math.sin(this.game.time * 2) * 0.15;
      if (this.playerNear(6)) {
        (this.game as any).interact?.offer({
          id: 'summit-weather-front-start', x: CX, y: GY + 1, z: CZ + 2, r: 6, priority: 4,
          label: `Feed the front - ${PAY.petty} dollars, ${NEED} pushes pay ${PAY.job} dollars`,
          act: () => this.start(),
        });
      }
      return;
    }
    this.timeLeft -= d;
    if (this.timeLeft <= 0) { this.fail(); return; }
    this.boostT -= d;
    this.advancing = this.boostT > 0;
    this.pos += (this.advancing ? ADV_SPEED : -BACK_SPEED) * d;
    if (this.pos >= EAST) {
      this.pos = -8;
      this.boostT = 2;
      try { this.game.wanted.addHeat(35); } catch { /* heat optional */ }
      this.game.hud.toast('FRONT INTO THE LANE', 'Heat up - the wall bounced back to the clearing');
    } else if (this.pos <= WEST) {
      this.pos = WEST;
      this.boostT = 0;
    }
    this.frontGroup.position.x = CX + this.pos;
    this.beaconMat.emissiveIntensity = this.advancing ? 1.8 + Math.sin(this.game.time * 12) * 0.6 : 0.4 + Math.sin(this.game.time * 2) * 0.15;
    this.setHud(`WEATHER FRONT ${this.pushes}/${NEED} - ${this.advancing ? 'ADVANCING - feed it!' : 'retreating - feed costs 10s'} - ${Math.ceil(this.timeLeft)}s`);
    this.game.frameBlips.push(this.blip);
    if (this.playerNear(7)) {
      (this.game as any).interact?.offer({
        id: 'summit-weather-front-feed', x: CX, y: GY + 1, z: CZ, r: 7, priority: 6,
        label: this.advancing ? `Feed the front - push ${this.pushes}/${NEED}` : `Feed in retreat - costs 10 s (${this.pushes}/${NEED})`,
        act: () => this.feed(),
      });
    }
  }

  debug() {
    return { active: this.live, visible: this.group.visible, advancing: this.advancing, pushes: this.pushes, pos: Math.round(this.pos), timeLeft: Math.ceil(this.timeLeft), car: !!this.car };
  }

  dispose() {
    this.disposed = true;
    this.live = false;
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) {
      try { this.game.removeVehicle(this.car); } catch { /* already gone */ }
      this.car = null;
    }
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    this.myGeos.length = 0;
    this.beaconMat.dispose();
    this.ring.remove();
    this.hud?.remove();
    delete (this.game as any).countrySummitWeatherFront;
  }
}

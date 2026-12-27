import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import { mats } from '../render/Mats';
import { inst } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';

const CX = 504, CZ = -180;
const NEAR = 300;
const DURATION = 180;
const NEED = 6;
const CORAL = 0xff6a5a, TURQ = 0x2fd8c8, SAND = 0xe8d0a8, SAND_D = 0xcbb090;
const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _up = new THREE.Vector3(0, 1, 0);
const _dir = new THREE.Vector3();
const _mid = new THREE.Vector3();
const _c = new THREE.Color();
const _v = new THREE.Vector3();

function tint(geo: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = geo.attributes.position.count;
  const r = ((hex >> 16) & 255) / 255, g = ((hex >> 8) & 255) / 255, b = (hex & 255) / 255;
  const cols = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { cols[i * 3] = r; cols[i * 3 + 1] = g; cols[i * 3 + 2] = b; }
  geo.setAttribute('color', new THREE.BufferAttribute(cols, 3));
  return geo;
}

interface Kite {
  group: THREE.Group;
  string: THREE.Mesh;
  ax: number; az: number;
  trim: number; sail: number; phase: number;
  x: number; y: number; z: number; sing: boolean; orbL: number; orbR: number;
}

export class SunsetNeonKiteWar implements System {
  static anchor = { x: CX, z: CZ, r: 50 };
  private group = new THREE.Group();
  private ring = inst.add('ring', { x: CX, y: 0.05, z: CZ, scale: 4.5, color: CORAL, owner: this.group });
  private kites: Kite[] = [];
  private marshal: CharacterModel;
  private car: Vehicle | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private live = false;
  private left = 0;
  private duels = 0;
  private clean = true;
  private singAcc = 0;
  private duelCd = 0;
  private paid = false;
  private blip = { x: CX, z: CZ, color: '#ff6a5a', size: 8, job: true };

  constructor(private game: Game) {
    (game as any).sunsetNeonKiteWar = this;
    this.group.name = 'sunset-neon-kite-war';
    this.game.gfx.scene.add(this.group);
    this.buildPad();
    this.buildRack();
    props.add(this.group, 'neon', { x: CX + 4, y: 3.4, z: CZ - 5, text: 'KITE WAR', color: CORAL });
    props.add(this.group, 'lamp', { x: CX + 2, z: CZ - 5, color: TURQ });
    props.add(this.group, 'floodlight', { x: CX + 6, z: CZ + 5, rotY: Math.PI, color: CORAL });
    props.add(this.group, 'sign', { x: CX - 4, z: CZ + 5, rotY: 0.3, text: 'DUEL ON\nTHE SONG', color: TURQ });
    this.kites = [this.makeKite(0, CORAL, 0xffe0c0, CX - 4, CZ - 3, 0), this.makeKite(1, TURQ, 0xd8fff2, CX + 4, CZ + 3, 2.1)];
    this.marshal = new CharacterModel(MODELS.man);
    this.marshal.applyLook(randomLook('beach', true, () => 0.53));
    this.marshal.object.position.set(CX - 5, 0, CZ + 1);
    this.marshal.object.rotation.y = Math.PI / 2;
    this.marshal.whenReady.then(() => this.marshal.play('idle', 0)).catch(() => {});
    this.group.add(this.marshal.object);
    try {
      this.car = this.game.spawnVehicle('sedan', _v.set(498.6, 0.9, CZ - 7), 0, CORAL);
      this.car.input.handbrake = true; this.car.input.throttle = 0; this.car.input.steer = 0;
    } catch { this.car = null; }
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
  }

  private buildPad() {
    const parts: THREE.BufferGeometry[] = [];
    const add = (hex: number, w: number, h: number, d: number, x: number, y: number, z: number) => {
      parts.push(tint(new THREE.BoxGeometry(w, h, d).toNonIndexed(), hex));
      parts[parts.length - 1].translate(x, y, z);
    };
    add(SAND, 13, 0.12, 13, CX, 0, CZ);
    add(SAND_D, 11, 0.08, 11, CX, -0.02, CZ);
    for (let i = 0; i < 5; i++) add(i % 2 ? TURQ : CORAL, 0.14, 0.06, 12.2, CX - 4.8 + i * 2.4, 0.09, CZ);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.95 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
  }

  private buildRack() {
    const parts: THREE.BufferGeometry[] = [];
    const add = (hex: number, w: number, h: number, d: number, x: number, y: number, z: number, ry = 0) => {
      const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
      if (ry) g.rotateY(ry);
      g.translate(x, y, z);
      parts.push(tint(g, hex));
    };
    add(0x6b4a2e, 3.4, 0.18, 0.9, CX - 5, 0.95, CZ + 4);
    add(0x6b4a2e, 0.16, 1.05, 0.16, CX - 6.5, 0.5, CZ + 3.7);
    add(0x6b4a2e, 0.16, 1.05, 0.16, CX - 3.5, 0.5, CZ + 4.3);
    add(0x6b4a2e, 0.16, 1.05, 0.16, CX - 6.5, 0.5, CZ + 4.3);
    add(0x6b4a2e, 0.16, 1.05, 0.16, CX - 3.5, 0.5, CZ + 3.7);
    add(CORAL, 2.6, 0.05, 0.5, CX - 5, 1.1, CZ + 4, 0.12);
    add(TURQ, 2.6, 0.05, 0.5, CX - 5, 1.16, CZ + 3.85, -0.1);
    add(0x2a2d33, 0.5, 0.06, 0.3, CX - 6, 1.2, CZ + 4, 0.2);
    add(0x2a2d33, 0.5, 0.06, 0.3, CX - 4, 1.2, CZ + 4.1, -0.15);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    this.group.add(mesh);
  }

  private makeKite(idx: number, trim: number, sail: number, ax: number, az: number, phase: number): Kite {
    const parts: THREE.BufferGeometry[] = [];
    const add = (hex: number, w: number, h: number, d: number, x: number, y: number, z: number, ry = 0, rz = 0) => {
      const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
      if (ry) g.rotateY(ry);
      if (rz) g.rotateZ(rz);
      g.translate(x, y, z);
      parts.push(tint(g, hex));
    };
    add(sail, 3.4, 0.07, 2.3, 0, 0, 0, 0.5);
    add(sail, 3.0, 0.07, 2.1, 0, 0.04, 0, -0.5);
    add(trim, 3.6, 0.1, 0.12, 0, 0, 1.2, 0.5);
    add(trim, 3.6, 0.1, 0.12, 0, 0, -1.2, 0.5);
    add(trim, 0.12, 0.1, 2.5, 1.7, 0, 0, 0.5);
    add(trim, 0.12, 0.1, 2.5, -1.7, 0, 0, 0.5);
    add(0x8a6a4a, 0.1, 0.08, 3.6, 0, 0.03, 0);
    add(0x8a6a4a, 3.6, 0.08, 0.1, 0, 0.03, 0);
    for (let i = 0; i < 5; i++) add(i % 2 ? trim : 0xffe8b0, 0.7, 0.05, 0.45, 0, -0.15 - i * 0.55, -1.9 - i * 0.4, 0.3);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    const group = new THREE.Group();
    group.name = idx === 0 ? 'kite-coral' : 'kite-turquoise';
    if (geo) {
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.7 }));
      mesh.castShadow = false;
      group.add(mesh);
    }
    const tipMat = mats.uniqueBasic({ color: trim });
    for (const sx of [-1.8, 1.8]) {
      const tip = new THREE.Mesh(new THREE.SphereGeometry(0.16, 8, 6), tipMat);
      tip.position.set(sx, 0, 0); tip.castShadow = false;
      group.add(tip);
    }
    const string = new THREE.Mesh(new THREE.BoxGeometry(0.035, 1, 0.035), mats.std({ color: 0xf0e8d0, roughness: 0.9 }));
    string.castShadow = false;
    this.group.add(group);
    this.group.add(string);
    return { group, string, ax, az, trim, sail, phase, x: ax, y: 13, z: az, sing: false, orbL: 0, orbR: 0 };
  }

  start() {
    if (this.live || this.disposed) return;
    if (!charge(this.game, PAY.petty, 'kite war')) { this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars needed`); return; }
    this.live = true; this.left = DURATION; this.duels = 0; this.clean = true; this.paid = false; this.singAcc = 0; this.duelCd = 0;
    this.ring.setColor(0xffe08a);
    this.game.hud.toast('KITE WAR', `Duel only while a string sings - ${NEED} clean duels win`);
    this.game.bus.emit('mission', { kind: 'start', id: 'sunset-kite-war', text: 'Neon kite war' });
  }

  stop() {
    if (!this.live) return;
    this.live = false;
    this.setHud('');
    this.ring.setColor(CORAL);
  }

  busy(): boolean { return this.live; }

  private duel(k: Kite) {
    if (!this.live || this.duelCd > 0) return;
    this.duelCd = 1;
    const name = k.trim === CORAL ? 'coral' : 'turquoise';
    if (!k.sing) {
      this.left = Math.max(0, this.left - 10);
      this.clean = false;
      this.game.hud.toast('SILENT STRING', `${name} kite - silent duel costs 10 seconds`);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5, position: _v.set(CX, 1, CZ) });
      return;
    }
    this.duels++;
    this.game.hud.toast('STRING SINGS', `${name} kite cut - ${this.duels} of ${NEED}`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5, position: _v.set(CX, 1, CZ) });
    if (this.duels >= NEED && !this.paid) this.bank();
  }

  private bank() {
    this.paid = true;
    this.game.bus.emit('cash', { amount: PAY.gig, reason: 'kite war' });
    if (this.clean) {
      const w = (this.game as any).wanted;
      if (w && typeof w.addHeat === 'function' && (w.heat ?? 0) > 0) { try { w.addHeat(-25); } catch { /* heat optional */ } }
      this.game.hud.toast('WAR BANKED', `${PAY.gig} dollars and 25 heat cleared`);
    } else {
      this.game.hud.toast('WAR BANKED', `${PAY.gig} dollars - dirty war, heat stays`);
    }
    this.game.bus.emit('mission', { kind: 'pass', id: 'sunset-kite-war' });
    this.stop();
  }

  private sampleSing() {
    const w = (this.game as any).weather;
    const wind = w?.wind as THREE.Vector3 | undefined;
    const gust = wind ? Math.min(1.5, Math.max(0.4, Math.hypot(wind.x, wind.z) / 5)) : 1;
    for (const k of this.kites) k.sing = Math.sin(this.game.time * 0.9 * gust + k.phase) > 0.15;
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    this.group.visible = dx * dx + dz * dz < NEAR * NEAR;
    if (!this.group.visible) return;
    const t = this.game.time;
    for (const k of this.kites) {
      const a = t * 0.35 + k.phase;
      k.x = CX + Math.cos(a) * 6; k.z = CZ + Math.sin(a) * 4;
      k.y = 13 + Math.sin(t * 0.8 + k.phase) * 1.6;
      k.group.position.set(k.x, k.y, k.z);
      k.group.rotation.set(Math.sin(t * 1.1 + k.phase) * 0.25, a + Math.PI / 2, Math.cos(t * 0.9 + k.phase) * 0.15);
      _dir.set(k.x - k.ax, k.y - 0.3, k.z - k.az);
      const len = _dir.length() || 1;
      _q.setFromUnitVectors(_up, _dir.normalize());
      _mid.set((k.x + k.ax) / 2, (k.y + 0.3) / 2, (k.z + k.az) / 2);
      _m.compose(_mid, _q, _v.set(1, len, 1));
      k.string.matrixAutoUpdate = false;
      k.string.matrix.copy(_m);
    }
    if (dx * dx + dz * dz < 120 * 120) this.marshal.update(dt);
    const p = this.game.player.position;
    const nearPlayer = !this.game.player.vehicle && !this.game.dead && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 100;
    if (!this.live) {
      if (nearPlayer) (this.game as any).interact?.offer({
        id: 'kite-war-start', x: CX - 5, y: 1, z: CZ + 4, r: 5, priority: 3,
        label: `Start kite war - ${PAY.petty} dollars`,
        act: () => this.start(),
      });
      return;
    }
    this.left -= dt; this.duelCd = Math.max(0, this.duelCd - dt);
    this.game.frameBlips.push(this.blip);
    if (this.left <= 0) {
      this.game.bus.emit('mission', { kind: 'fail', id: 'sunset-kite-war' });
      this.game.hud.toast('WAR OVER', `${this.duels} of ${NEED} clean duels`);
      this.stop();
      return;
    }
    this.singAcc += dt;
    if (this.singAcc >= 0.1) { this.singAcc = 0; this.sampleSing(); }
    this.setHud(`KITE WAR ${this.duels}/${NEED} - ${this.kites.some((k) => k.sing) ? 'a string is singing' : 'all strings silent'} - ${Math.ceil(this.left)}s`);
    if (!nearPlayer) return;
    for (const k of this.kites) {
      const d2 = (p.x - k.ax) ** 2 + (p.z - k.az) ** 2;
      if (d2 > 25) continue;
      const name = k.trim === CORAL ? 'coral' : 'turquoise';
      (this.game as any).interact?.offer({
        id: `kite-duel-${name}`, x: k.ax, y: 1, z: k.az, r: 5, priority: 4,
        label: k.sing ? `Duel ${name} kite - string singing!` : `Duel ${name} kite - string silent`,
        act: () => this.duel(k),
      });
    }
  }

  debug() {
    return {
      active: this.live, visible: this.group.visible, duels: this.duels, need: NEED,
      left: Math.max(0, Math.ceil(this.left)), clean: this.clean,
      singing: this.kites.map((k) => k.sing),
    };
  }

  dispose() {
    this.disposed = true;
    this.stop();
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) {
      try { this.car.input.throttle = 0; this.car.input.handbrake = true; this.game.removeVehicle(this.car); } catch { /* gone */ }
    }
    this.car = null;
    this.ring.remove();
    this.hud?.remove();
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.game.gfx.scene.remove(this.group);
    delete (this.game as any).sunsetNeonKiteWar;
  }
}

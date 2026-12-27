/**
 * S3907 - Crown Heights Kite Armada: the gust is the lift.
 * A stone kite front on the pavement east of street x=328. One offer
 * starts a 180 s armada for PAY.petty; a tap launches a kite only
 * while a gust holds the line - a calm launch costs 10 s, a kite that
 * sinks to the ground is lost and raises heat. Six clean lifts bank
 * PAY.gig. Gusts are a local cycle biased by game.weather.wind.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { charge } from '../core/Wallet';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import type { Vehicle } from '../entities/Vehicle';

const CX = 340, CZ = -296;
const NEAR = 300, DURATION = 180, N = 6, CLEAN_HEIGHT = 13;
const GUST_MIN = 0.55;
const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _q2 = new THREE.Quaternion();
const _e = new THREE.Euler();
const _v = new THREE.Vector3();
const _dir = new THREE.Vector3();
const _up = new THREE.Vector3(0, 1, 0);
const _mid = new THREE.Vector3();
const _s = new THREE.Vector3(1, 1, 1);

interface Kite { ax: number; az: number; y: number; vy: number; state: 'idle' | 'flying' | 'done'; phase: number; }

export class CrownKiteArmada implements System {
  static anchor = { x: CX, z: CZ, r: 60 };
  private group = new THREE.Group();
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private ring!: InstHandle;
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 8 };

  private active = false;
  private timeLeft = 0;
  private clean = 0;
  private launchCd = 0;
  private gust = 0.2;
  private lampMat: THREE.MeshStandardMaterial | null = null;
  private kiteMesh: THREE.Mesh | null = null;
  private kiteGeo: THREE.BufferGeometry | null = null;
  private frontGeo: THREE.BufferGeometry | null = null;
  private lampGeo: THREE.SphereGeometry | null = null;
  private bodyBase: Float32Array | null = null;
  private strBase: Float32Array | null = null;
  private bodyCount = 0;
  private car: Vehicle | null = null;
  private kites: Kite[] = [];

  constructor(private game: Game) {
    (game as any).crownKiteArmada = this;
    this.group.name = 'crown-kite-armada';
    game.gfx.scene.add(this.group);
    for (let i = 0; i < N; i++) this.kites.push({ ax: 339.2, az: CZ - 6 + i * 2.4, y: 2.2, vy: 0, state: 'idle', phase: i * 1.37 });
    this.build();
    this.ring = inst.add('ring', { x: CX, y: 0.05, z: CZ, scale: 3, color: 0xffd23f, owner: this.group });
    try {
      this.car = this.game.spawnVehicle('sedan', new THREE.Vector3(334.5, 0.9, -302), 0, 0x1f8f4a);
      this.car.input.handbrake = true;
    } catch { this.car = null; }
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'crownkites', name: 'KITE ARMADA', glyph: 'K', bg: '#c0392b',
        rows: () => [
          { t: 'Crown Kite Armada', s: this.active ? `${this.clean}/6 clean lifts - ${Math.ceil(this.timeLeft)}s - ${this.gust >= GUST_MIN ? 'GUST HOLDS' : 'calm'}` : `${PAY.petty} entry, 6 clean lifts pay ${PAY.gig}`, c: '#ffd23f' },
          { t: this.active ? (this.gust >= GUST_MIN ? 'Launch a kite on the gust' : 'Wait for a gust') : 'Start an armada', s: this.active ? 'Tap only while a gust holds' : '180 seconds, ride the weather', act: () => { if (!this.active) this.start(); else this.launch(); } },
        ],
      });
    } catch { /* phone optional */ }
  }

  private part(parts: THREE.BufferGeometry[], geo: THREE.BufferGeometry, x: number, y: number, z: number, rx: number, ry: number, rz: number, hex: number) {
    const g = geo.index ? geo.toNonIndexed() : geo;
    g.rotateX(rx); g.rotateY(ry); g.rotateZ(rz); g.translate(x, y, z);
    const n = g.attributes.position.count;
    const col = new Float32Array(n * 3);
    const c = new THREE.Color(hex);
    for (let i = 0; i < n; i++) { col[i * 3] = c.r; col[i * 3 + 1] = c.g; col[i * 3 + 2] = c.b; }
    g.setAttribute('color', new THREE.BufferAttribute(col, 3));
    parts.push(g);
  }

  private build() {
    // Stone kite front: one merged mesh, vertex colours (stone / green / gold).
    const parts: THREE.BufferGeometry[] = [];
    const STONE = 0xb8b0a0, STONE2 = 0x8f887b, GREEN = 0x1f8f4a, GOLD = 0xffd23f, DARK = 0x3a352c;
    const sized = (w: number, h: number, d: number, x: number, y: number, z: number, hex: number) => {
      const g = new THREE.BoxGeometry(w, h, d);
      this.part(parts, g, x, y, z, 0, 0, 0, hex);
    };
    sized(0.7, 3.8, 12, CX + 0.2, 1.9, CZ, STONE);          // wall
    sized(0.7, 3.8, 1.2, CX + 0.2, 1.9, CZ - 5.4, STONE2);  // piers
    sized(0.7, 3.8, 1.2, CX + 0.2, 1.9, CZ + 5.4, STONE2);
    sized(1.2, 0.5, 12.8, CX + 0.2, 0.25, CZ, STONE2);      // plinth
    sized(1.4, 0.4, 12.8, CX + 0.2, 3.95, CZ, STONE2);      // roof slab
    sized(0.14, 0.45, 12, CX - 0.18, 2.95, CZ, GREEN);      // green band on west face
    sized(0.14, 0.18, 12, CX - 0.18, 3.55, CZ, GOLD);       // gold trim
    sized(0.14, 0.18, 12, CX - 0.18, 0.75, CZ, GOLD);
    sized(0.14, 1.6, 0.18, CX - 0.18, 2.0, CZ - 4.6, GOLD); // gold frame posts
    sized(0.14, 1.6, 0.18, CX - 0.18, 2.0, CZ + 4.6, GOLD);
    sized(0.3, 0.3, 0.3, CX - 0.18, 1.1, CZ - 4.6, DARK);
    sized(0.3, 0.3, 0.3, CX - 0.18, 1.1, CZ + 4.6, DARK);
    // Kite-diamond emblem on the west face (flat octahedron).
    const emb = new THREE.OctahedronGeometry(0.85, 0);
    emb.scale(0.22, 1.25, 1);
    this.part(parts, emb, CX - 0.3, 2.0, CZ, 0, 0, 0, GOLD);
    // Flag pole + flag at the west end of the roof.
    const pole = new THREE.CylinderGeometry(0.07, 0.09, 6.5, 6);
    this.part(parts, pole, CX - 0.4, 3.25, CZ - 6.4, 0, 0, 0, DARK);
    sized(1.5, 0.9, 0.06, CX - 1.15, 5.9, CZ - 6.4, GREEN);
    sized(0.12, 0.12, 0.12, CX - 0.4, 6.55, CZ - 6.4, GOLD);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      this.frontGeo = geo;
      const front = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85 }));
      front.castShadow = false; front.receiveShadow = true;
      front.matrixAutoUpdate = false; front.updateMatrix();
      this.group.add(front);
    }
    // Breathing lamp: one unique emissive material.
    this.lampMat = mats.unique({ color: 0x442e00, emissive: 0xffd23f, emissiveIntensity: 1 });
    this.lampGeo = new THREE.SphereGeometry(0.24, 10, 8);
    const lamp = new THREE.Mesh(this.lampGeo, this.lampMat);
    lamp.position.set(CX - 0.3, 4.35, CZ);
    lamp.castShadow = false;
    this.group.add(lamp);
    // Six kites on strings in one merged mesh (bodies + one string each).
    const body = new THREE.OctahedronGeometry(1.15, 0);
    body.scale(1, 1.35, 0.18);
    const bodyGeo = body.index ? body.toNonIndexed() : body;
    this.bodyBase = Float32Array.from(bodyGeo.attributes.position.array as Float32Array);
    this.bodyCount = bodyGeo.attributes.position.count;
    bodyGeo.dispose();
    const strGeo = new THREE.BoxGeometry(0.06, 1, 0.06).toNonIndexed();
    this.strBase = Float32Array.from(strGeo.attributes.position.array as Float32Array);
    strGeo.dispose();
    const kiteGeo = new THREE.BufferGeometry();
    const total = N * (this.bodyCount + this.strBase.length / 3);
    const pos = new Float32Array(total * 3);
    const col = new Float32Array(total * 3);
    const cols = [0xffd23f, 0x1f8f4a, 0xff4d5e, 0x35d6ff, 0xffd23f, 0x1f8f4a];
    let o = 0;
    for (let i = 0; i < N; i++) {
      const c = new THREE.Color(cols[i]);
      for (let v = 0; v < this.bodyCount; v++) { col[o * 3] = c.r; col[o * 3 + 1] = c.g; col[o * 3 + 2] = c.b; o++; }
      for (let v = 0; v < this.strBase.length / 3; v++) { col[o * 3] = 0.85; col[o * 3 + 1] = 0.8; col[o * 3 + 2] = 0.65; o++; }
    }
    kiteGeo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    kiteGeo.setAttribute('color', new THREE.BufferAttribute(col, 3));
    kiteGeo.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(total * 3), 3));
    (kiteGeo.getAttribute('position') as THREE.BufferAttribute).setUsage(THREE.DynamicDrawUsage);
    this.kiteGeo = kiteGeo;
    this.kiteMesh = new THREE.Mesh(kiteGeo, mats.std({ vertexColors: true, roughness: 0.6, side: THREE.DoubleSide }));
    this.kiteMesh.frustumCulled = false;
    this.kiteMesh.castShadow = false;
    this.kiteMesh.visible = false;
    this.group.add(this.kiteMesh);
    // At most 6 PropKit props: neon, sign, stall, lamp, floodlight, cones.
    props.add(this.group, 'neon', { x: CX - 0.55, y: 3.2, z: CZ, rotY: -Math.PI / 2, text: 'KITE', color: 0xffd23f });
    props.add(this.group, 'sign', { x: CX + 1, z: CZ - 5.5, rotY: -Math.PI / 2, text: 'KITE ARMADA', color: 0x1f8f4a });
    props.add(this.group, 'stall', { x: CX + 2, z: CZ - 6.5, rotY: -Math.PI / 2, text: 'KITE RIGS', color: 0x1f8f4a });
    props.add(this.group, 'lamp', { x: CX - 1.2, z: CZ - 3.8 });
    props.add(this.group, 'floodlight', { x: CX + 2, z: CZ + 3.5, rotY: -Math.PI / 2, color: 0xffd23f });
    props.add(this.group, 'cones', { x: CX + 1, z: CZ + 4.8, rotY: -Math.PI / 2, color: 0xffd23f });
  }

  busy(): boolean { return this.active; }

  start() {
    if (this.active || this.disposed) return;
    if (!charge(this.game, PAY.petty, 'kite armada entry')) { this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars to fly the armada`); return; }
    this.active = true; this.timeLeft = DURATION; this.clean = 0; this.launchCd = 0;
    for (const k of this.kites) { k.y = 2.2; k.vy = 0; k.state = 'idle'; }
    if (this.kiteMesh) this.kiteMesh.visible = true;
    this.game.hud.toast('KITE ARMADA', 'Launch only while a gust holds the line');
    this.game.bus.emit('mission', { kind: 'start', id: 'crown-kite-armada', text: 'Ride the gusts - six clean lifts' });
    this.playSound('bong_001');
  }

  stop() { if (this.active) this.end(false); }

  private launch() {
    if (!this.active || this.launchCd > 0 || this.disposed) return;
    const k = this.kites.find((x) => x.state === 'idle');
    if (!k) { this.game.hud.toast('ALL KITES UP', 'Wait for a kite to land clean'); return; }
    this.launchCd = 1;
    k.state = 'flying'; k.vy = 0;
    if (this.gust < GUST_MIN) {
      this.timeLeft -= 10;
      this.game.hud.toast('CALM LAUNCH', '-10 s - wait for a gust next time');
      this.playSound('error_004');
    } else {
      this.game.hud.toast('GUST LIFT', 'Kite on the line - hold the gust');
      this.playSound('confirmation_001');
    }
  }

  private end(banked: boolean) {
    this.active = false; this.setHud('');
    if (this.kiteMesh) this.kiteMesh.visible = false;
    for (const k of this.kites) { k.state = 'idle'; k.y = 2.2; k.vy = 0; }
    if (banked) {
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'kite armada - six clean lifts' });
      this.game.hud.toast('ARMADA BANKED', `+${PAY.gig} dollars - six clean lifts`);
      this.game.bus.emit('mission', { kind: 'pass', id: 'crown-kite-armada' });
      this.playSound('confirmation_002');
    } else {
      this.game.hud.toast('ARMADA OVER', `${this.clean}/6 clean lifts`);
      this.game.bus.emit('mission', { kind: 'fail', id: 'crown-kite-armada' });
    }
  }

  private playSound(name: string) {
    (this.game as any).audio?.play(`/assets/audio/kenney-interface-sounds/${name}.ogg`, { volume: 0.5, position: _v.set(CX, 2, CZ) });
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private updateGust(dt: number) {
    const phase = (this.game.time % 22) / 22;
    let target = phase < 0.4 ? 1 : 0.15;
    const w = (this.game as any).weather?.wind as THREE.Vector3 | undefined;
    if (w) { const mag = Math.hypot(w.x, w.z); if (mag > 4.5) target = Math.min(1, target + 0.15); else if (mag < 2) target = Math.max(0.1, target - 0.1); }
    this.gust += (target - this.gust) * Math.min(1, dt * 0.9);
  }

  private stepKites(dt: number, t: number) {
    for (const k of this.kites) {
      if (k.state === 'idle') { k.y += (2.2 - k.y) * Math.min(1, dt * 3); continue; }
      if (k.state === 'done') { k.y += (2.2 - k.y) * Math.min(1, dt * 2); if (k.y < 2.6) k.state = 'idle'; continue; }
      if (this.gust >= GUST_MIN) k.vy = Math.min(6, k.vy + (this.gust * 14 - 3) * dt);
      else k.vy = Math.max(-5, k.vy - 6 * dt);
      k.y += k.vy * dt;
      if (k.y >= CLEAN_HEIGHT) {
        k.state = 'done'; k.vy = 0; this.clean++;
        this.game.hud.toast(`CLEAN LIFT ${this.clean}/6`, this.clean >= 6 ? 'Armada banked!' : 'Held the gust');
        this.playSound('confirmation_001');
        if (this.clean >= 6) { this.end(true); return; }
      } else if (k.y <= 1.0) {
        k.state = 'idle'; k.y = 1; k.vy = 0;
        try { this.game.wanted.addHeat(40); } catch { /* heat optional */ }
        this.game.hud.toast('KITE LOST', 'It sank in the calm - heat rising');
        this.playSound('error_004');
      }
    }
  }

  private drawKites(t: number) {
    if (!this.kiteGeo || !this.bodyBase || !this.strBase) return;
    const pos = this.kiteGeo.attributes.position as THREE.BufferAttribute;
    const arr = pos.array as Float32Array;
    let o = 0;
    for (let i = 0; i < N; i++) {
      const k = this.kites[i];
      const sway = Math.sin(t * 1.6 + k.phase) * 0.5;
      const kx = k.ax - Math.max(0, k.y - 2.2) * 0.32 + sway * 0.3;
      const ky = Math.max(1.1, k.y);
      const kz = k.az + sway * 0.4;
      _e.set(Math.sin(t * 1.4 + k.phase) * 0.18, Math.sin(t * 0.9 + k.phase) * 0.3, 0.25);
      _q.setFromEuler(_e);
      for (let v = 0; v < this.bodyCount; v++) {
        _v.set(this.bodyBase[v * 3], this.bodyBase[v * 3 + 1], this.bodyBase[v * 3 + 2]).applyQuaternion(_q);
        arr[o * 3] = kx + _v.x; arr[o * 3 + 1] = ky + _v.y; arr[o * 3 + 2] = kz + _v.z; o++;
      }
      _dir.set(kx - k.ax, ky - 1.0, kz - k.az);
      const len = Math.max(0.1, _dir.length()); _dir.multiplyScalar(1 / len);
      _mid.set((kx + k.ax) / 2, (ky + 1.0) / 2, (kz + k.az) / 2);
      _q2.setFromUnitVectors(_up, _dir);
      _m.compose(_mid, _q2, _v.set(1, len, 1));
      for (let v = 0; v < this.strBase.length / 3; v++) {
        _v.set(this.strBase[v * 3], this.strBase[v * 3 + 1], this.strBase[v * 3 + 2]).applyMatrix4(_m);
        arr[o * 3] = _v.x; arr[o * 3 + 1] = _v.y; arr[o * 3 + 2] = _v.z; o++;
      }
    }
    pos.needsUpdate = true;
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    if (dx * dx + dz * dz >= NEAR * NEAR) { this.group.visible = false; return; }
    this.group.visible = true;
    const d = Math.min(dt, 0.05);
    const t = this.game.time;
    if (this.lampMat) this.lampMat.emissiveIntensity = 0.7 + Math.sin(t * 2.4) * 0.45 + (this.gust >= GUST_MIN ? 0.5 : 0);
    this.updateGust(d);
    if (this.launchCd > 0) this.launchCd -= d;
    const p = this.game.player.position;
    const pNear = (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 49 && !this.game.player.vehicle && !this.game.dead;
    if (this.active) {
      this.timeLeft -= d;
      this.stepKites(d, t);
      if (!this.active) return; // end(true) inside stepKites
      if (this.timeLeft <= 0) { this.end(false); return; }
      if (this.kiteMesh) this.drawKites(t);
      this.setHud(this.gust >= GUST_MIN ? `GUST HOLDS - launch! ${this.clean}/6 - ${Math.ceil(this.timeLeft)}s` : `Calm - wait for a gust ${this.clean}/6 - ${Math.ceil(this.timeLeft)}s`);
      if (pNear) (this.game as any).interact?.offer({
        id: 'crown-kite-launch', x: CX, y: 1, z: CZ, r: 7, priority: 5,
        label: this.gust >= GUST_MIN ? `Launch a kite - gust holds, ${this.clean}/6` : `Launch in the calm - -10 s, ${this.clean}/6`,
        act: () => this.launch(),
      });
    } else {
      this.setHud(pNear ? `Kite armada - ${PAY.petty} dollars entry` : '');
      if (pNear) (this.game as any).interact?.offer({
        id: 'crown-kite-start', x: CX, y: 1, z: CZ, r: 7, priority: 5,
        label: `Start the kite armada - ${PAY.petty} dollars`,
        act: () => this.start(),
      });
    }
    this.game.frameBlips.push(this.blip);
  }

  debug() {
    return { active: this.active, visible: this.group.visible, gust: Math.round(this.gust * 100) / 100, clean: this.clean, timeLeft: Math.max(0, Math.round(this.timeLeft)) };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    if (this.car && this.game.player.vehicle !== this.car && !this.car.destroyed) { try { this.game.removeVehicle(this.car); } catch { /* already gone */ } }
    this.car = null;
    this.game.gfx.scene.remove(this.group);
    this.kiteGeo?.dispose();
    this.frontGeo?.dispose();
    this.lampGeo?.dispose();
    this.lampMat?.dispose();
    this.ring?.remove();
    this.hud?.remove();
    delete (this.game as any).crownKiteArmada;
  }
}

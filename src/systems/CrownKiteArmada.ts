/**
 * S4408 - Crown Heights Kite Armada: the chain is the armada.
 * A stone kite front on the pavement east of street x=328, with one
 * chain rail merged into the front. One offer starts a 150 s armada
 * for PAY.petty. Tug only at the chain head: the head kite is pulled
 * in along the rail and the next kite becomes the head. A tug on a
 * mid-chain (already pulled) kite costs 10 s. Six clean chain starts
 * bank PAY.job.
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
const NEAR = 300, DURATION = 150, N = 6, PULL_TIME = 1.6;
const RAIL_X = 339.3, RAIL_Y = 3.5;
const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _q2 = new THREE.Quaternion();
const _e = new THREE.Euler();
const _v = new THREE.Vector3();
const _dir = new THREE.Vector3();
const _up = new THREE.Vector3(0, 1, 0);
const _mid = new THREE.Vector3();

interface Kite { station: number; prog: number; phase: number; }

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
  private pullT = 0;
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
    for (let i = 0; i < N; i++) this.kites.push({ station: CZ - 5 + i * 2, prog: 0, phase: i * 1.37 });
    this.build();
    this.ring = inst.add('ring', { x: CX, y: 0.05, z: CZ, scale: 3, color: 0xffd23f, owner: this.group });
    try {
      this.car = this.game.spawnVehicle('sedan', new THREE.Vector3(338.8, 0.9, -303.5), 0, 0x1f8f4a);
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
          { t: 'Crown Kite Armada', s: this.active ? `${this.clean}/6 chain starts - ${Math.ceil(this.timeLeft)}s - tug the head only` : `${PAY.petty} entry, 6 chain starts pay ${PAY.job}`, c: '#ffd23f' },
          { t: this.active ? 'Tug the chain head' : 'Start an armada', s: this.active ? 'Mid-chain tugs cost 10 s' : '150 seconds, run the chain down the rail', act: () => { if (!this.active) this.start(); else this.tugHead(); } },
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
    // Chain rail: one bar + six station posts, merged into the front.
    sized(0.18, 0.18, 12.4, RAIL_X, RAIL_Y, CZ, GOLD);
    sized(0.14, 0.14, 12.4, RAIL_X, RAIL_Y - 0.28, CZ, DARK);
    for (let i = 0; i < N; i++) {
      const z = CZ - 5 + i * 2;
      sized(0.14, RAIL_Y, 0.14, RAIL_X, RAIL_Y / 2, z, DARK);
      sized(0.3, 0.08, 0.3, RAIL_X, RAIL_Y + 0.14, z, GREEN);
    }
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
    // At most 6 PropKit props: neon, stall, lamp, floodlight, cones, barrier.
    props.add(this.group, 'neon', { x: CX - 0.55, y: 3.2, z: CZ, rotY: -Math.PI / 2, text: 'KITE', color: 0xffd23f });
    props.add(this.group, 'stall', { x: CX + 2, z: CZ - 6.5, rotY: -Math.PI / 2, text: 'KITE RIGS', color: 0x1f8f4a });
    props.add(this.group, 'lamp', { x: CX - 1.2, z: CZ + 2.8 });
    props.add(this.group, 'floodlight', { x: CX + 2, z: CZ + 3.5, rotY: -Math.PI / 2, color: 0xffd23f });
    props.add(this.group, 'cones', { x: CX + 1, z: CZ + 4.8, rotY: -Math.PI / 2, color: 0xffd23f });
    props.add(this.group, 'barrier', { x: CX - 1.2, z: CZ - 4.5, rotY: Math.PI / 2, color: 0x1f8f4a });
  }

  busy(): boolean { return this.active; }

  start() {
    if (this.active || this.disposed) return;
    if (!charge(this.game, PAY.petty, 'kite armada entry')) { this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars to run the chain`); return; }
    this.active = true; this.timeLeft = DURATION; this.clean = 0; this.pullT = 0;
    for (const k of this.kites) k.prog = 0;
    if (this.kiteMesh) this.kiteMesh.visible = true;
    this.game.hud.toast('KITE ARMADA', 'Tug the chain head - the next kite follows');
    this.game.bus.emit('mission', { kind: 'start', id: 'crown-kite-armada', text: 'Tug the chain head - six clean starts' });
    this.playSound('bong_001');
  }

  stop() { if (this.active) this.end(false); }

  private headIndex(): number { for (let i = 0; i < N; i++) if (this.kites[i].prog < 1) return i; return -1; }

  private tugHead() {
    if (!this.active || this.pullT > 0 || this.disposed) return;
    const hi = this.headIndex();
    if (hi < 0) return;
    this.pullT = PULL_TIME;
    this.playSound('whoosh_001');
  }

  private tugMid() {
    if (!this.active || this.pullT > 0 || this.disposed) return;
    this.timeLeft -= 10;
    this.game.hud.toast('MID-CHAIN TUG', '-10 s - tug the head only');
    this.playSound('error_004');
  }

  private end(banked: boolean) {
    this.active = false; this.setHud(''); this.pullT = 0;
    if (this.kiteMesh) this.kiteMesh.visible = false;
    for (const k of this.kites) k.prog = 0;
    if (banked) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'kite armada - six clean chain starts' });
      this.game.hud.toast('ARMADA BANKED', `+${PAY.job} dollars - six clean chain starts`);
      this.game.bus.emit('mission', { kind: 'pass', id: 'crown-kite-armada' });
      this.playSound('confirmation_002');
    } else {
      this.game.hud.toast('ARMADA OVER', `${this.clean}/6 clean chain starts`);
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

  private stepChain(dt: number) {
    if (this.pullT <= 0) return;
    const hi = this.headIndex();
    if (hi < 0) { this.pullT = 0; return; }
    this.pullT -= dt;
    const k = this.kites[hi];
    const remaining = Math.max(0, this.pullT) / PULL_TIME;
    k.prog = 1 - remaining * remaining * (3 - 2 * remaining);
    if (this.pullT <= 0) {
      k.prog = 1;
      this.clean++;
      this.game.hud.toast(`CHAIN START ${this.clean}/6`, this.clean >= 6 ? 'Armada banked!' : 'The next kite is the head');
      this.playSound('confirmation_001');
      if (this.clean >= 6) this.end(true);
    }
  }

  private drawKites(t: number) {
    if (!this.kiteGeo || !this.bodyBase || !this.strBase) return;
    const pos = this.kiteGeo.attributes.position as THREE.BufferAttribute;
    const arr = pos.array as Float32Array;
    let o = 0;
    for (let i = 0; i < N; i++) {
      const k = this.kites[i];
      const sway = Math.sin(t * 1.6 + k.phase) * (1 - k.prog) * 0.4;
      const kx = RAIL_X - 0.1 - k.prog * 0.7 + sway * 0.3;
      const ky = 2.2 + k.prog * 1.3 + Math.sin(t * 2 + k.phase) * 0.08 * (1 - k.prog);
      const kz = k.station + sway * 0.4;
      _e.set(Math.sin(t * 1.4 + k.phase) * 0.18 * (1 - k.prog), Math.sin(t * 0.9 + k.phase) * 0.3 * (1 - k.prog), 0.25);
      _q.setFromEuler(_e);
      for (let v = 0; v < this.bodyCount; v++) {
        _v.set(this.bodyBase[v * 3], this.bodyBase[v * 3 + 1], this.bodyBase[v * 3 + 2]).applyQuaternion(_q);
        arr[o * 3] = kx + _v.x; arr[o * 3 + 1] = ky + _v.y; arr[o * 3 + 2] = kz + _v.z; o++;
      }
      _dir.set(kx - RAIL_X, ky - RAIL_Y, kz - k.station);
      const len = Math.max(0.1, _dir.length()); _dir.multiplyScalar(1 / len);
      _mid.set((kx + RAIL_X) / 2, (ky + RAIL_Y) / 2, (kz + k.station) / 2);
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
    if (this.lampMat) this.lampMat.emissiveIntensity = 0.7 + Math.sin(t * 2.4) * 0.45 + (this.active ? 0.5 : 0);
    const p = this.game.player.position;
    const onFoot = !this.game.player.vehicle && !this.game.dead;
    const pNear = onFoot && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 49;
    if (this.active) {
      this.timeLeft -= d;
      this.stepChain(d);
      if (!this.active) return; // end(true) inside stepChain
      if (this.timeLeft <= 0) { this.end(false); return; }
      if (this.kiteMesh) this.drawKites(t);
      this.setHud(`Tug the chain head - ${this.clean}/6 - ${Math.ceil(this.timeLeft)}s`);
      const hi = this.headIndex();
      if (onFoot && hi >= 0) {
        const head = this.kites[hi];
        (this.game as any).interact?.offer({
          id: 'crown-kite-head', x: RAIL_X, y: 1, z: head.station, r: 3.5, priority: 6,
          label: this.pullT > 0 ? 'Chain is pulling...' : `Tug the chain head - ${this.clean}/6`,
          act: () => this.tugHead(),
        });
      }
      for (let i = 0; i < N; i++) {
        if (this.kites[i].prog < 1) continue;
        (this.game as any).interact?.offer({
          id: `crown-kite-mid-${i}`, x: RAIL_X, y: 1, z: this.kites[i].station, r: 3, priority: 3,
          label: 'Tug mid-chain - -10 s',
          act: () => this.tugMid(),
        });
      }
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
    return { active: this.active, visible: this.group.visible, clean: this.clean, head: this.headIndex(), timeLeft: Math.max(0, Math.round(this.timeLeft)) };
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

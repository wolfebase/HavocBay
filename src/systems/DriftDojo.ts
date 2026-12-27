import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';

const CX = 176, CZ = -123; // dojo front, pavement east of street x = 164, ground y 0
const NEAR = 300;
const START_X = 176, START_Z = -140;
const RUN_TIME = 150, NEED = 6;
const AMBER = 0xffb703;

const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _s = new THREE.Vector3();
const _p = new THREE.Vector3();
const _c = new THREE.Color();

interface Gate { x: number; z: number; wide: number }

export class DriftDojo implements System {
  static anchor = { x: CX, z: CZ, r: 60 };
  private group = new THREE.Group();
  private gates: Gate[] = [];
  private cones!: InstBatch;
  private ring: ReturnType<typeof inst.add> | null = null;
  private arc: THREE.Mesh | null = null;
  private lampMesh: THREE.Mesh | null = null;
  private glowMat = mats.unique({ color: 0x331a00, emissive: AMBER, emissiveIntensity: 1 });
  private frontGeo: THREE.BufferGeometry | null = null;
  private car: Vehicle | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: START_X, z: START_Z, color: '#ffb703', size: 9 };
  private disposed = false;
  private running = false;
  private timeLeft = 0;
  private next = 0;
  private clean = 0;
  private wideLatch = 0; // seconds left where a wide drift still counts
  private shownGate = -1;
  private pulse = 0;
  private wins = 0;

  constructor(private game: Game) {
    (game as any).driftDojo = this;
    this.group.name = 'drift-dojo';
    this.game.gfx.scene.add(this.group);
    for (let i = 0; i < NEED; i++) this.gates.push({ x: i % 2 ? 177.4 : 174.6, z: START_Z + 6.4 * i, wide: i % 2 ? 1 : -1 });
    this.buildFront();
    this.buildCones();
    this.buildArc();
    this.ring = inst.add('ring', { x: START_X, y: 0.06, z: START_Z, scale: 3, color: AMBER, owner: this.group });
    this.spawnShowCar();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffe9a8;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    try { this.game.hud.region('bc').appendChild(this.hud); } catch { document.body.appendChild(this.hud); }
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.running) this.stop(false, 'WIPED OUT', 'The Wide Gate session is over'); });
  }

  private vpart(src: THREE.BufferGeometry[], geo: THREE.BufferGeometry, hex: number, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0) {
    const g = geo.toNonIndexed();
    g.applyMatrix4(new THREE.Matrix4().compose(new THREE.Vector3(x, y, z), new THREE.Quaternion().setFromEuler(new THREE.Euler(rx, ry, rz)), new THREE.Vector3(1, 1, 1)));
    const c = new THREE.Color(hex), n = g.attributes.position.count, arr = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
    g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
    src.push(g);
  }

  private buildFront() {
    const parts: THREE.BufferGeometry[] = [];
    this.vpart(parts, new THREE.BoxGeometry(1.8, 0.4, 9.4), 0x6b7076, CX + 0.6, 0.2, CZ);
    this.vpart(parts, new THREE.BoxGeometry(1.4, 5.6, 9), 0x3a4048, CX + 0.6, 2.8, CZ);
    this.vpart(parts, new THREE.BoxGeometry(0.15, 2.2, 2.6), 0x7fb6c9, CX - 0.25, 2.0, CZ - 2.2);
    this.vpart(parts, new THREE.BoxGeometry(0.15, 2.2, 2.6), 0x7fb6c9, CX - 0.25, 2.0, CZ + 2.2);
    this.vpart(parts, new THREE.BoxGeometry(0.15, 1.0, 7.5), 0x9fd0e2, CX - 0.25, 4.4, CZ);
    this.vpart(parts, new THREE.BoxGeometry(0.15, 2.2, 1.6), 0x5d8aa0, CX - 0.25, 2.0, CZ);
    for (const dz of [-4.4, 0, 4.4]) this.vpart(parts, new THREE.BoxGeometry(0.5, 5.6, 0.5), 0x9aa2ac, CX - 0.2, 2.8, CZ + dz);
    this.vpart(parts, new THREE.BoxGeometry(0.2, 0.25, 9.2), AMBER, CX - 0.3, 5.65, CZ);
    this.vpart(parts, new THREE.BoxGeometry(0.2, 0.25, 9.2), 0x8a5a1a, CX - 0.3, 0.35, CZ);
    this.vpart(parts, new THREE.BoxGeometry(2.2, 0.35, 10), 0x23272d, CX + 0.6, 5.8, CZ);
    this.vpart(parts, new THREE.BoxGeometry(2.4, 0.12, 7), 0x8a5a1a, CX - 1.1, 3.3, CZ, 0, 0, 0.18);
    for (const dz of [-4.5, 4.5]) this.vpart(parts, new THREE.BoxGeometry(0.4, 3.4, 0.4), 0x7d8288, CX + 1.4, 1.7, CZ + dz);
    const geo = mergeGeometries(parts, false);
    parts.forEach((p) => p.dispose());
    if (!geo) return;
    this.frontGeo = geo;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.55, metalness: 0.6 }));
    mesh.castShadow = false; mesh.receiveShadow = true; mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
    props.add(this.group, 'neon', { x: CX - 0.5, y: 4.55, z: CZ, rotY: -Math.PI / 2, text: 'DRIFT', color: AMBER });
    props.add(this.group, 'floodlight', { x: CX + 2.6, z: CZ - 7, rotY: -Math.PI / 2 });
    props.add(this.group, 'lamp', { x: CX - 2.2, z: CZ + 5 });
    props.add(this.group, 'barrier', { x: CX - 1.8, z: CZ - 12, rotY: Math.PI / 2, color: AMBER });
    props.add(this.group, 'cones', { x: CX + 2.4, z: CZ + 13, rotY: 0, color: 0xff7a1a });
    props.add(this.group, 'stall', { x: CX + 2.6, z: CZ - 2, rotY: -Math.PI / 2, text: 'WIDE GATE', color: AMBER });
  }

  private buildCones() {
    const spots: [number, number][] = [];
    for (const g of this.gates) { spots.push([g.x, g.z - 1.3], [g.x, g.z + 1.3]); }
    for (let i = 0; i < this.gates.length - 1; i++) {
      const a = this.gates[i], b = this.gates[i + 1];
      for (const t of [0.33, 0.66]) {
        const x = a.x + (b.x - a.x) * t, z = a.z + (b.z - a.z) * t;
        spots.push([x + 1.3, z], [x - 1.3, z]);
      }
    }
    this.cones = inst.batch('cone', spots.length, { owner: this.group, base: new THREE.Matrix4().makeScale(0.35, 0.7, 0.35) });
    this.cones.visible = false;
    for (let i = 0; i < spots.length; i++) {
      _p.set(Math.min(178.6, Math.max(173.6, spots[i][0])), 0, spots[i][1]);
      _q.identity(); _s.set(1, 1, 1); _m.compose(_p, _q, _s);
      this.cones.setMatrixAt(i, _m);
      this.cones.setColorAt(i, _c.setHex(0xff7a1a));
    }
  }

  private buildArc() {
    const geo = new THREE.TorusGeometry(1.6, 0.09, 8, 24, Math.PI).rotateX(-Math.PI / 2);
    this.arc = new THREE.Mesh(geo, this.glowMat);
    this.arc.position.set(START_X, 0.12, START_Z);
    this.arc.visible = false;
    this.group.add(this.arc);
    const lampGeo = new THREE.SphereGeometry(0.22, 12, 10);
    this.lampMesh = new THREE.Mesh(lampGeo, this.glowMat);
    this.lampMesh.position.set(CX - 0.45, 2.9, CZ);
    this.group.add(this.lampMesh);
  }

  private spawnShowCar() {
    try {
      const kind = 'sports' in VEHICLE_SPECS ? 'sports' : 'sedan';
      this.car = this.game.spawnVehicle(kind, new THREE.Vector3(START_X, 0.9, START_Z), 0, AMBER);
    } catch { this.car = null; }
  }

  private start() {
    if (this.disposed || this.running) return;
    if (!charge(this.game, PAY.petty, 'drift dojo wide gate')) { this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars to open the Wide Gate`); return; }
    this.running = true; this.timeLeft = RUN_TIME; this.next = 0; this.clean = 0; this.wideLatch = 0; this.shownGate = -1;
    this.cones.visible = true;
    if (this.arc) this.arc.visible = true;
    this.game.bus.emit('mission', { kind: 'start', id: 'drift-dojo', text: 'Drift wide, take the inside gates' });
    this.game.hud.toast('WIDE GATE', `Drift wide, then hold inside. 6 clean gates pay ${PAY.job} dollars`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5 });
  }

  private stop(win = false, big = '', small = '') {
    if (!this.running) return;
    this.running = false;
    this.cones.visible = false;
    if (this.arc) this.arc.visible = false;
    if (big) this.game.hud.toast(big, small);
    this.game.bus.emit('mission', { kind: win ? 'pass' : 'fail', id: 'drift-dojo' });
    if (win) {
      this.wins++;
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'drift dojo wide gate' });
      this.game.hud.toast('WIDE GATE BANKED', `+${PAY.job} dollars - 6 clean gates`);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5 });
    }
    this.setHud('');
  }

  cancel() { this.stop(false, 'DOJO ABORTED', ''); }
  busy() { return this.running; }

  private claim() {
    if (!this.running || this.next >= NEED) return;
    const g = this.gates[this.next];
    if (this.wideLatch > 0 && (this.game.player.position.x - CX) * g.wide > 1.0) {
      this.clean++;
      this.game.hud.toast(`GATE ${this.clean}/${NEED} CLEAN`, 'Drift wide, inside taken');
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/drop_002.ogg', { volume: 0.5 });
      this.next++;
      if (this.next >= NEED) this.stop(true);
    } else {
      this.timeLeft -= 10;
      this.game.hud.toast('STRAIGHT LINE', 'No drift, no wide - 10 seconds gone');
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5 });
    }
    void g;
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    if (dx * dx + dz * dz > NEAR * NEAR) { this.group.visible = false; this.setHud(''); return; }
    this.group.visible = true;
    const p = this.game.player?.position;
    if (!p) return;
    this.pulse += d;
    const v = this.game.player?.vehicle ?? null;
    const drifting = !!v && !v.destroyed && v.slip >= 0.35 && v.speedKmh >= 20;
    if (drifting) this.wideLatch = 1.2; else this.wideLatch = Math.max(0, this.wideLatch - d);
    if (!this.running) {
      this.glowMat.emissiveIntensity = 0.7 + Math.sin(this.pulse * 2.2) * 0.25;
      if (!this.game.dead && (p.x - START_X) ** 2 + (p.z - START_Z) ** 2 < 36) {
        (this.game as any).interact?.offer({
          id: 'drift-dojo-start', x: START_X, y: 1, z: START_Z, r: 6, priority: 4, vehicleOk: true,
          label: `Wide Gate - ${PAY.petty} dollars, 6 clean gates pay ${PAY.job} dollars`,
          act: () => this.start(),
        });
        this.setHud(`WIDE GATE - drift wide, take the inside - ${PAY.petty} dollars`);
      } else this.setHud(this.wins ? `DRIFT DOJO - ${this.wins} wide sessions banked` : '');
      this.blip.x = START_X; this.blip.z = START_Z;
      this.game.frameBlips.push(this.blip);
      return;
    }
    const g = this.gates[this.next];
    if (!g) { this.stop(true); return; }
    if (this.shownGate !== this.next && this.arc) {
      this.shownGate = this.next;
      this.arc.position.set(g.x, 0.12, g.z);
      this.arc.rotation.y = g.wide > 0 ? 0 : Math.PI;
    }
    const wide = (p.x - CX) * g.wide > 1.0;
    const hot = this.wideLatch > 0 && wide;
    this.glowMat.emissiveIntensity = hot ? 2.4 : drifting ? 1.4 : 0.35;
    this.timeLeft -= d;
    if (this.timeLeft <= 0) { this.stop(false, 'TIME UP', 'Drift wide again - 6 clean gates pay'); return; }
    this.blip.x = g.x; this.blip.z = g.z;
    this.game.frameBlips.push(this.blip);
    if (drifting && wide && (p.x - g.x) ** 2 + (p.z - g.z) ** 2 < 30.25) {
      (this.game as any).interact?.offer({
        id: `drift-dojo-gate-${this.next}`, x: g.x, y: 1, z: g.z, r: 5.5, priority: 5, vehicleOk: true, hold: 1,
        label: `Gate ${this.next + 1}/${NEED} - hold, drifting wide!`,
        act: () => this.claim(),
      });
    } else if ((p.x - g.x) ** 2 + (p.z - g.z) ** 2 < 30.25) {
      (this.game as any).interact?.offer({
        id: `drift-dojo-gate-${this.next}`, x: g.x, y: 1, z: g.z, r: 5.5, priority: 5, vehicleOk: true, hold: 1,
        label: `Gate ${this.next + 1}/${NEED} - hold straight: -10s, drift wide first`,
        act: () => this.claim(),
      });
    }
    this.setHud(`WIDE GATE ${this.clean}/${NEED} clean - ${Math.ceil(this.timeLeft)}s - ${hot ? 'DRIFTING WIDE' : drifting ? 'drift to the wide side' : 'drift to open the inside'}`);
  }

  debug() {
    return { active: this.running, visible: this.group.visible, clean: this.clean, next: this.next, timeLeft: Math.max(0, Math.ceil(this.timeLeft)), wins: this.wins };
  }

  dispose() {
    this.disposed = true;
    this.running = false;
    if (this.car && !this.car.destroyed && this.game.player?.vehicle !== this.car) {
      try { this.game.removeVehicle(this.car); } catch { /* already gone */ }
    }
    this.car = null;
    this.cones?.dispose();
    this.ring?.remove();
    this.arc?.geometry.dispose();
    this.lampMesh?.geometry.dispose();
    this.frontGeo?.dispose();
    this.glowMat.dispose();
    this.game.gfx.scene.remove(this.group);
    this.hud?.remove();
    delete (this.game as any).driftDojo;
  }
}

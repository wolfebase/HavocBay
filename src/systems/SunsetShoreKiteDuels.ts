/**
 * S4291 - Sunset Shore Kite Duels, payout rebuild. The payout is the win: a
 * kite only wins while its string is still paying out. Start a duel for
 * PAY.petty, fly only while the string pays out (slack costs 10 s), and 6
 * clean flies bank PAY.job. One fly per payout cycle.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';

const CX = 160, CZ = 560, GY = -0.2;
const NEAR = 300, NEED = 6, DUEL_TIME = 150;
const CYCLE = 5.2, PAYOUT = 2.8;
const CORAL = 0xff6a5c, TURQ = 0x2fd8c8, DARK = 0x2b3a42;
const _m = new THREE.Matrix4(), _q = new THREE.Quaternion(), _e = new THREE.Euler(), _p = new THREE.Vector3(), _s = new THREE.Vector3(1, 1, 1);
const _a = new THREE.Vector3(), _b = new THREE.Vector3(), _d = new THREE.Vector3();
const UP = new THREE.Vector3(0, 1, 0);

function tint(geo: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = geo.attributes.position.count, col = new Float32Array(n * 3), c = new THREE.Color(hex);
  for (let i = 0; i < n; i++) { col[i * 3] = c.r; col[i * 3 + 1] = c.g; col[i * 3 + 2] = c.b; }
  geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
  return geo;
}

export class SunsetShoreKiteDuels implements System {
  static anchor = { x: CX, z: CZ, r: 40 };
  private group = new THREE.Group();
  private disposed = false;
  private live = false;
  private clean = 0;
  private timeLeft = 0;
  private elapsed = 0;
  private paying = false;
  private flewThisPayout = false;
  private kite: InstBatch | null = null;
  private ring: InstHandle | null = null;
  private lampMat: THREE.MeshStandardMaterial | null = null;
  private stringMesh: THREE.Mesh | null = null;
  private car: Vehicle | null = null;
  private lastRingColor = -1;
  private lastHud = '';
  private hud: HTMLDivElement | null = null;
  private blip: Blip = { x: CX, z: CZ, color: '#ff6a5c', size: 9 };
  private myGeos: THREE.BufferGeometry[] = [];
  private myMats: THREE.Material[] = [];

  constructor(private game: Game) {
    (game as any).sunsetShoreKiteDuels = this;
    this.group.name = 'sunset-shore-kite-duels';
    this.game.gfx.scene.add(this.group);
    this.buildFront();
    this.buildKite();
    this.ring = inst.add('ring', { x: CX, y: GY + 0.06, z: CZ, scale: 3, color: TURQ, owner: this.group });
    props.add(this.group, 'neon', { x: CX - 0.4, y: GY + 5.4, z: CZ, rotY: -Math.PI / 2, text: 'DUEL', color: TURQ });
    props.add(this.group, 'lamp', { x: CX - 6, y: GY, z: CZ + 5 });
    props.add(this.group, 'floodlight', { x: CX + 5, y: GY, z: CZ + 5, rotY: Math.PI });
    props.add(this.group, 'stall', { x: CX - 8, y: GY, z: CZ - 3, rotY: Math.PI / 2, text: 'KITE DUELS', color: CORAL });
    props.add(this.group, 'cones', { x: CX - 6, y: GY, z: CZ + 7 });
    props.add(this.group, 'barrier', { x: CX - 4, y: GY, z: CZ - 6, rotY: Math.PI / 2 });
    this.spawnCar();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'kiteduels', name: 'KITE DUELS', glyph: 'K', bg: '#c0392b',
        rows: () => [
          { t: 'Sunset Shore Kite Duels', s: this.live ? `${this.clean}/${NEED} clean - ${this.paying ? 'PAYING OUT - fly now' : 'slack - wait'}` : `${PAY.petty} dollars entry - 6 clean flies pay ${PAY.job} dollars`, c: '#ff6a5c' },
          { t: this.live ? 'Duel live' : 'Start payout duel', s: this.live ? 'Tap to fly while the string pays out' : 'Fly only while the string pays out', act: () => { if (!this.live) this.start(); } },
        ],
      });
    } catch { /* phone optional */ }
  }

  private spawnCar() {
    if (this.car) return;
    const v = this.game.spawnVehicle('sedan', new THREE.Vector3(170, GY + 1.1, CZ - 12), Math.PI / 2, CORAL);
    v.input.handbrake = true;
    this.car = v;
  }

  private buildFront() {
    const parts: THREE.BufferGeometry[] = [];
    const part = (geo: THREE.BufferGeometry, hex: number, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0) => {
      const g = geo.toNonIndexed();
      if (rx) g.rotateX(rx); if (ry) g.rotateY(ry); if (rz) g.rotateZ(rz);
      g.translate(x, y, z);
      parts.push(tint(g, hex));
    };
    // coral front facing west (show spot): posts along z, crossbar, spool, sand feet
    part(new THREE.BoxGeometry(0.32, 9, 0.32), CORAL, CX, GY + 4.5, CZ - 2.6);
    part(new THREE.BoxGeometry(0.32, 9, 0.32), CORAL, CX, GY + 4.5, CZ + 2.6);
    part(new THREE.BoxGeometry(0.24, 0.24, 5.8), CORAL, CX, GY + 8.7, CZ);
    part(new THREE.BoxGeometry(0.14, 0.14, 0.14), DARK, CX, GY + 4.5, CZ, 0, 0, 0.7);
    part(new THREE.BoxGeometry(1.1, 0.9, 1.1), DARK, CX, GY + 0.45, CZ - 2.6);
    part(new THREE.BoxGeometry(1.1, 0.9, 1.1), DARK, CX, GY + 0.45, CZ + 2.6);
    // payout rail: turquoise beam along x with end posts and the spool drum
    part(new THREE.BoxGeometry(14, 0.22, 0.3), TURQ, CX, GY + 0.35, CZ + 3.2);
    part(new THREE.BoxGeometry(0.3, 1.1, 0.3), DARK, CX - 7, GY + 0.55, CZ + 3.2);
    part(new THREE.BoxGeometry(0.3, 1.1, 0.3), DARK, CX + 7, GY + 0.55, CZ + 3.2);
    part(new THREE.CylinderGeometry(0.16, 0.16, 0.6, 10), CORAL, CX, GY + 0.75, CZ + 3.2, Math.PI / 2);
    // duel line: coral dashes the kite's string tracks, on the rail line
    for (let i = 0; i < 5; i++) part(new THREE.BoxGeometry(1.2, 0.08, 0.14), CORAL, CX - 5 + i * 2.5, GY + 0.5, CZ + 3.2);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.myGeos.push(geo);
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.7, metalness: 0.25 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
    const lampGeo = new THREE.SphereGeometry(0.36, 12, 10);
    this.myGeos.push(lampGeo);
    this.lampMat = mats.unique({ color: 0x0c2a30, emissive: TURQ, emissiveIntensity: 1.4, roughness: 0.4 });
    this.myMats.push(this.lampMat);
    const lamp = new THREE.Mesh(lampGeo, this.lampMat);
    lamp.position.set(CX - 0.3, GY + 9.1, CZ);
    lamp.castShadow = false;
    this.group.add(lamp);
    const stringGeo = new THREE.CylinderGeometry(0.03, 0.03, 1, 6);
    this.myGeos.push(stringGeo);
    this.stringMesh = new THREE.Mesh(stringGeo, mats.basic({ color: 0xffffff }));
    this.stringMesh.visible = false;
    this.stringMesh.castShadow = false;
    this.group.add(this.stringMesh);
  }

  private buildKite() {
    if (!inst.hasKind('sunset-kite')) {
      const pos = new Float32Array([0, 1.3, 0, -1.3, 0, 0, 1.3, 0, 0, 0, -1.3, 0, 0, -1.1, 0]);
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
      geo.setIndex([0, 1, 2, 0, 2, 3]);
      geo.computeVertexNormals();
      this.myGeos.push(geo);
      inst.defineKind('sunset-kite', geo, mats.std({ color: 0xffffff, roughness: 0.85, side: THREE.DoubleSide }));
    }
    this.kite = inst.batch('sunset-kite', 1, { owner: this.group });
    this.kite.setColorAt(0, new THREE.Color(CORAL));
    this.kite.visible = false;
  }

  busy(): boolean { return this.live; }

  start() {
    if (this.live || this.disposed) return;
    if (!charge(this.game, PAY.petty, 'kite duel entry')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars entry needed`);
      return;
    }
    this.live = true;
    this.clean = 0;
    this.elapsed = 0;
    this.paying = false;
    this.flewThisPayout = false;
    this.timeLeft = DUEL_TIME;
    this.game.bus.emit('mission', { kind: 'start', id: 'sunset-shore-kite-duels', text: `Payout duel: 6 clean flies pay ${PAY.job} dollars` });
    this.game.hud.toast('PAYOUT DUEL', 'Fly only while the string pays out');
  }

  stop() {
    if (!this.live) return;
    this.live = false;
    this.paying = false;
    this.kite && (this.kite.visible = false);
    if (this.stringMesh) this.stringMesh.visible = false;
    this.setHud('');
    this.game.bus.emit('mission', { kind: 'fail', id: 'sunset-shore-kite-duels', text: `Duel over - ${this.clean}/${NEED} clean flies` });
  }

  private fly() {
    if (!this.live || this.disposed || this.flewThisPayout) return;
    this.flewThisPayout = true;
    if (this.paying) {
      this.clean++;
      this.game.hud.toast(`CLEAN FLY ${this.clean}/${NEED}`, 'Won while the string paid out');
      try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.45, position: { x: CX, y: 1, z: CZ } }); } catch { /* optional */ }
      if (this.clean >= NEED) {
        this.game.bus.emit('cash', { amount: PAY.job, reason: 'sunset shore kite duel - 6 clean flies' });
        this.game.hud.toast('DUEL BANKED', `+${PAY.job} dollars - six clean flies`);
        this.game.bus.emit('mission', { kind: 'pass', id: 'sunset-shore-kite-duels', text: `6 clean flies - +${PAY.job} dollars` });
        this.live = false; this.paying = false;
        this.kite && (this.kite.visible = false);
        if (this.stringMesh) this.stringMesh.visible = false;
        this.setHud('');
      }
    } else {
      this.timeLeft = Math.max(0, this.timeLeft - 10);
      this.game.hud.toast('SLACK STRING', '-10 s - fly only while it pays out');
      try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.4, position: { x: CX, y: 1, z: CZ } }); } catch { /* optional */ }
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const dxc = cam.x - CX, dzc = cam.z - CZ;
    this.group.visible = dxc * dxc + dzc * dzc <= NEAR * NEAR;
    if (!this.group.visible) return;
    const p = this.game.player.position;
    const pNear = (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 6400;
    if (pNear) this.game.frameBlips.push(this.blip);
    if (this.live) {
      this.elapsed += d;
      this.timeLeft -= d;
      if (this.timeLeft <= 0) { this.timeLeft = 0; this.game.hud.toast('TIME UP', `${this.clean}/${NEED} clean flies`); this.stop(); return; }
      const phase = this.elapsed % CYCLE;
      const wasPaying = this.paying;
      this.paying = phase < PAYOUT;
      if (this.paying && !wasPaying) this.flewThisPayout = false;
      if (!this.game.player.vehicle && !this.game.dead && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 100) {
        (this.game as any).interact?.offer({
          id: 'sunset-kite-duel-fly', x: CX, y: 1, z: CZ, r: 8, priority: 6,
          label: this.paying ? (this.flewThisPayout ? 'String paying out' : 'Fly the payout - clean') : 'Fly slack string -10 s',
          act: () => this.fly(),
        });
        this.setHud(`PAYOUT ${this.clean}/${NEED} - ${this.paying ? 'FLY NOW' : 'SLACK - WAIT'} - ${Math.ceil(this.timeLeft)}s`);
      } else this.setHud('');
      this.poseKite(phase);
    } else {
      if (this.kite && this.kite.visible) this.kite.visible = false;
      if (this.stringMesh && this.stringMesh.visible) this.stringMesh.visible = false;
      if (!this.game.player.vehicle && !this.game.dead && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 64) {
        (this.game as any).interact?.offer({
          id: 'sunset-kite-duel-join', x: CX, y: 1, z: CZ, r: 7, priority: 5,
          label: `Start payout duel - ${PAY.petty} dollars entry, 6 clean flies pay ${PAY.job} dollars`,
          act: () => this.start(),
        });
        this.setHud(`Payout duel - 6 clean flies pay ${PAY.job} dollars`);
      } else this.setHud('');
    }
    const wantRing = this.live ? (this.paying ? CORAL : DARK) : TURQ;
    if (this.ring && wantRing !== this.lastRingColor) { this.ring.setColor(wantRing); this.lastRingColor = wantRing; }
    if (this.lampMat) {
      const t = this.game.time;
      this.lampMat.emissive.setHex(this.paying ? CORAL : TURQ);
      this.lampMat.emissiveIntensity = this.paying ? 1.6 + Math.sin(t * 10) * 0.7 : 1.1 + Math.sin(t * 3) * 0.25;
    }
  }

  private poseKite(phase: number) {
    if (!this.kite || !this.stringMesh) return;
    this.kite.visible = true;
    this.stringMesh.visible = true;
    const t = this.game.time;
    const frac = this.paying ? phase / PAYOUT : 1 - (phase - PAYOUT) / (CYCLE - PAYOUT);
    const fx = CX + 1 + frac * 6 + Math.sin(t * 0.8) * 0.4;
    const fy = GY + 4.2 + frac * 5.2 + Math.sin(t * 1.3) * 0.3;
    const fz = CZ - 2 + Math.cos(t * 0.6) * 0.5;
    _e.set(this.paying ? 0.18 : 0.75, 0.3, Math.sin(t * 0.9) * 0.12);
    _q.setFromEuler(_e);
    _p.set(fx, fy, fz);
    _m.compose(_p, _q, _s);
    this.kite.setMatrixAt(0, _m);
    _a.set(CX, GY + 9.1, CZ);
    _b.set(fx, fy, fz);
    _d.subVectors(_b, _a);
    const len = _d.length();
    if (len > 0.01) {
      _q.setFromUnitVectors(UP, _d.divideScalar(len));
      _p.lerpVectors(_a, _b, 0.5);
      this.stringMesh.position.copy(_p);
      this.stringMesh.quaternion.copy(_q);
      this.stringMesh.scale.set(1, len, 1);
    }
  }

  debug() {
    return { active: this.live, visible: this.group.visible, clean: this.clean, paying: this.paying, timeLeft: Math.ceil(this.timeLeft) };
  }

  dispose() {
    this.disposed = true;
    this.live = false; this.paying = false;
    this.kite?.dispose(); this.kite = null;
    this.ring?.remove(); this.ring = null;
    this.hud?.remove(); this.hud = null;
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) this.game.removeVehicle(this.car);
    this.car = null;
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    this.myGeos.length = 0;
    for (const m of this.myMats) m.dispose();
    this.myMats.length = 0;
    this.lampMat = null;
    delete (this.game as any).sunsetShoreKiteDuels;
  }
}

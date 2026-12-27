/**
 * S3978 - Isla Radar Summit Lift, drum rebuild. The drum is the lift: the
 * cable cage only rises while the drum turns toward the summit (up-stroke),
 * and only falls on the down-stroke. One PAY.petty offer starts a 120 s
 * Drum Ride: tap to ride only on an up-stroke, a wrong-way ride costs 10 s,
 * 6 rides bank PAY.job. Radar pad of Isla Fortuna (-330, 1870), ground y 37.
 * At rest: gold SUMMIT neon, stone radar front, cable-drum hut, one parked
 * car and a 2.5 m ring; the drum keeps turning slowly.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';

const CX = -330, CZ = 1870, GY = 37;
const NEAR = 300, TOTAL_S = 120, CYCLE = 8, UP_END = 3.5, DOWN_END = 6.5, NEED = 6;
const DRUM_X = CX - 4.5, DRUM_Z = CZ - 6, CAGE_X = DRUM_X, CAGE_Z = DRUM_Z;
const _c = new THREE.Color();
const _v = new THREE.Vector3();
const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _p = new THREE.Vector3();
const _s = new THREE.Vector3();

function coloured(geo: THREE.BufferGeometry, color: number): THREE.BufferGeometry {
  const c = new THREE.Color(color);
  const n = geo.attributes.position.count;
  const a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  geo.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return geo;
}

type Put = (geo: THREE.BufferGeometry, color: number, x: number, y: number, z: number, rx?: number, ry?: number, rz?: number) => void;

export class RadarSummitLift implements System {
  static anchor = { x: CX, z: CZ, r: 60 };
  private group = new THREE.Group();
  private liveGroup = new THREE.Group();
  private ring: InstHandle | null = null;
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 9 };
  private myGeos: THREE.BufferGeometry[] = [];
  private myMats: THREE.Material[] = [];
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private left = TOTAL_S;
  private cycleT = 0;
  private drumAngle = 0;
  private drumDir = 0;
  private cageY = GY + 1.2;
  private rides = 0;
  private wrongWay = 0;
  private rodeUp = false;
  private lastPhase = '';
  private staticMat: THREE.MeshStandardMaterial | null = null;
  private drumMat: THREE.MeshStandardMaterial | null = null;
  private drumBatch: ReturnType<typeof inst.batch> | null = null;
  private drumLamp: InstHandle | null = null;
  private cage: THREE.Mesh | null = null;
  private cable: THREE.Mesh | null = null;
  private lastDrumAngle = NaN;
  private lastCageY = NaN;
  private lastCableLen = NaN;
  private lastPulse = NaN;
  private lastGroupVisible: boolean | null = null;
  private lastLiveVisible: boolean | null = null;
  private car: Vehicle | null = null;
  private gustAcc = 0;
  private gust = 0.5;

  constructor(private game: Game) {
    (game as any).radarSummitLift = this;
    this.group.name = 'radar-summit-lift';
    this.game.gfx.scene.add(this.group);
    this.liveGroup.name = 'radar-summit-lift-live';
    this.liveGroup.visible = false;
    this.group.add(this.liveGroup);
    props.add(this.group, 'neon', { x: CX, y: GY + 4.4, z: CZ + 8.6, text: 'SUMMIT', color: 0xf0b01c });
    this.buildStatic();
    this.buildDrumAndCage();
    this.buildLiveProps();
    try {
      this.car = this.game.spawnVehicle('sedan', _v.set(CX + 9, GY + 0.9, CZ + 4), Math.PI / 2, 0xd8a02a);
      this.car.input.handbrake = true;
    } catch { this.car = null; }
    this.ring = inst.add('ring', { x: CX, y: GY + 0.08, z: CZ, scale: 2.5, color: 0xf0b01c, owner: this.group });
    if (this.game.hud?.region) {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      this.game.hud.region('bc').appendChild(this.hud);
    }
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.end(false, 'You went down mid-lift'); });
    const phone = (this.game as any).phone;
    if (phone && typeof phone.registerApp === 'function') phone.registerApp({
      key: 'radar-summit', name: 'SUMMIT', glyph: 'S', bg: '#8a5a1c',
      rows: () => [
        { t: 'Radar Summit Lift', s: this.active ? `${this.rides}/${NEED} rides - ${Math.ceil(this.left)}s left` : `Entry ${PAY.petty} dollars, 6 rides pay ${PAY.job} dollars`, c: '#ffd23f' },
        { t: 'Start a drum ride', s: this.active ? 'Lift live' : 'Ride the drum', act: () => { if (!this.active) this.start(); } },
      ],
    });
  }

  busy(): boolean { return this.active; }
  stop() { if (this.active) this.end(false, 'Lift called off'); }
  debug() {
    return { active: this.active, visible: this.group.visible, rides: this.rides, wrongWay: this.wrongWay, timeLeft: Math.max(0, Math.ceil(this.left)), drumDir: this.drumDir, drumAngle: Math.round(this.drumAngle * 100) / 100, cageY: Math.round((this.cageY - GY) * 10) / 10, phase: this.phase() };
  }

  private mat(): THREE.MeshStandardMaterial {
    return (this.staticMat ??= mats.std({ vertexColors: true, roughness: 0.75, metalness: 0.25 }));
  }
  private setGroupVisible(v: boolean) { if (this.lastGroupVisible !== v) { this.lastGroupVisible = v; this.group.visible = v; } }
  private setLiveVisible(v: boolean) { if (this.lastLiveVisible !== v) { this.lastLiveVisible = v; this.liveGroup.visible = v; } }

  private phase(): string {
    if (!this.active) return 'idle';
    if (this.cycleT < UP_END) return 'up';
    if (this.cycleT < DOWN_END) return 'down';
    return 'pause';
  }

  private buildStatic() {
    const parts: THREE.BufferGeometry[] = [];
    const put: Put = (geo, color, x, y, z, rx = 0, ry = 0, rz = 0) => {
      if (rx || ry || rz) geo.rotateX(rx), geo.rotateY(ry), geo.rotateZ(rz);
      parts.push(coloured(geo.toNonIndexed(), color).translate(x, y, z));
    };
    put(new THREE.CylinderGeometry(6, 6.4, 0.5, 20), 0x9a958a, CX, GY + 0.25, CZ);
    put(new THREE.CylinderGeometry(5.2, 5.2, 0.18, 20), 0x2f8f8f, CX, GY + 0.55, CZ);
    // Stone radar front facing south (+z, toward the show spot).
    put(new THREE.BoxGeometry(14, 5, 1.2), 0x8d867a, CX, GY + 2.5, CZ + 7);
    put(new THREE.BoxGeometry(14.6, 0.5, 1.6), 0xb8860b, CX, GY + 5.1, CZ + 7);
    put(new THREE.BoxGeometry(14.6, 0.4, 1.6), 0x5a4a34, CX, GY + 0.2, CZ + 7);
    put(new THREE.BoxGeometry(3.2, 2.6, 0.3), 0x4a3d2e, CX - 4, GY + 1.3, CZ + 7.7);
    put(new THREE.BoxGeometry(3.2, 2.6, 0.3), 0x4a3d2e, CX + 4, GY + 1.3, CZ + 7.7);
    put(new THREE.BoxGeometry(2.2, 1.1, 0.35), 0xf0b01c, CX, GY + 3.6, CZ + 7.7);
    put(new THREE.CylinderGeometry(0.28, 0.34, 4.4, 8), 0x6a655a, CX, GY + 7.2, CZ + 6.4);
    put(new THREE.CylinderGeometry(2.3, 2.3, 0.22, 20), 0xd8dde2, CX, GY + 9.3, CZ + 6.4, 0.45, 0, 0);
    put(new THREE.CylinderGeometry(0.35, 0.35, 0.6, 8), 0xb8860b, CX, GY + 9.6, CZ + 6.4);
    put(new THREE.CylinderGeometry(0.5, 0.5, 0.3, 8), 0xf0b01c, CX - 6.2, GY + 5.3, CZ + 7.6);
    put(new THREE.CylinderGeometry(0.5, 0.5, 0.3, 8), 0xf0b01c, CX + 6.2, GY + 5.3, CZ + 7.6);
    // Cable-drum hut, merged stone and rust.
    put(new THREE.BoxGeometry(6, 3.2, 4), 0x8d867a, CX - 8, GY + 1.6, DRUM_Z);
    put(new THREE.BoxGeometry(6.6, 0.4, 4.6), 0x8a4a2a, CX - 8, GY + 3.35, DRUM_Z);
    put(new THREE.BoxGeometry(1.4, 2.4, 0.25), 0x4a3d2e, CX - 8, GY + 1.2, DRUM_Z + 2.1);
    put(new THREE.BoxGeometry(5.4, 0.3, 0.3), 0xb8860b, CX - 8, GY + 2.9, DRUM_Z + 2.05);
    put(new THREE.CylinderGeometry(0.18, 0.18, 2.2, 8), 0x6a655a, CX - 8, GY + 4.5, DRUM_Z - 1);
    put(new THREE.BoxGeometry(1.1, 1.1, 1.1), 0x9a958a, CX - 8, GY + 5.7, DRUM_Z - 1);
    put(new THREE.BoxGeometry(2, 0.9, 1.4), 0xd8dde2, CX - 4.8, GY + 0.45, DRUM_Z + 3, 0, 0.4, 0);
    const merged = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!merged) return;
    this.myGeos.push(merged);
    const mesh = new THREE.Mesh(merged, this.mat());
    mesh.castShadow = false; mesh.receiveShadow = true;
    this.group.add(mesh);
  }

  private buildDrumAndCage() {
    this.drumMat = mats.unique({ color: 0xb8860b, roughness: 0.45, metalness: 0.6, emissive: 0xffb52e, emissiveIntensity: 0.7 });
    this.myMats.push(this.drumMat);
    if (!inst.hasKind('summit-drum')) {
      const parts: THREE.BufferGeometry[] = [];
      const drum = new THREE.CylinderGeometry(1.15, 1.15, 1.7, 18).rotateZ(Math.PI / 2).toNonIndexed();
      parts.push(drum);
      for (const fx of [-0.85, 0.85]) parts.push(new THREE.CylinderGeometry(1.32, 1.32, 0.12, 18).rotateZ(Math.PI / 2).translate(fx, 0, 0).toNonIndexed());
      parts.push(new THREE.CylinderGeometry(0.22, 0.22, 2.5, 10).rotateZ(Math.PI / 2).toNonIndexed());
      for (let i = 0; i < 3; i++) parts.push(new THREE.BoxGeometry(0.18, 2.2, 0.18).rotateX(i * Math.PI / 3).toNonIndexed());
      const drumGeo = mergeGeometries(parts, false) ?? drum;
      parts.forEach((g) => { if (g !== drumGeo) g.dispose(); });
      inst.defineKind('summit-drum', drumGeo, this.drumMat);
    }
    this.drumBatch = inst.batch('summit-drum', 1, { owner: this.group, color: 0xffffff });
    this.writeDrumMatrix();
    this.drumLamp = inst.add('orb', { x: DRUM_X, y: GY + 4.6, z: DRUM_Z, scale: 0.42, color: 0xffc94d, owner: this.group });
    const parts: THREE.BufferGeometry[] = [];
    const put: Put = (geo, color, x, y, z, rx = 0, ry = 0, rz = 0) => {
      if (rx || ry || rz) geo.rotateX(rx), geo.rotateY(ry), geo.rotateZ(rz);
      parts.push(coloured(geo.toNonIndexed(), color).translate(x, y, z));
    };
    put(new THREE.BoxGeometry(1.5, 1.5, 1.5), 0xc23a2e, 0, 0, 0);
    put(new THREE.BoxGeometry(1.7, 0.18, 1.7), 0x2a2a2a, 0, 0.85, 0);
    put(new THREE.BoxGeometry(1.7, 0.18, 1.7), 0x2a2a2a, 0, -0.85, 0);
    put(new THREE.BoxGeometry(0.18, 1.5, 0.18), 0x2a2a2a, -0.75, 0, -0.75);
    put(new THREE.BoxGeometry(0.18, 1.5, 0.18), 0x2a2a2a, 0.75, 0, -0.75);
    put(new THREE.BoxGeometry(0.18, 1.5, 0.18), 0x2a2a2a, -0.75, 0, 0.75);
    put(new THREE.BoxGeometry(0.18, 1.5, 0.18), 0x2a2a2a, 0.75, 0, 0.75);
    put(new THREE.CylinderGeometry(0.3, 0.3, 0.5, 8), 0xffd23f, 0, 1.05, 0);
    const cageGeo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!cageGeo) return;
    this.myGeos.push(cageGeo);
    this.cage = new THREE.Mesh(cageGeo, this.mat());
    this.cage.castShadow = false;
    this.cage.position.set(CAGE_X, this.cageY, CAGE_Z);
    this.group.add(this.cage);
    const cableGeo = coloured(new THREE.CylinderGeometry(0.045, 0.045, 1, 6), 0x222222);
    this.myGeos.push(cableGeo);
    this.cable = new THREE.Mesh(cableGeo, this.mat());
    this.cable.castShadow = false;
    this.group.add(this.cable);
  }

  private buildLiveProps() {
    const parts: THREE.BufferGeometry[] = [];
    const put: Put = (geo, color, x, y, z, rx = 0, ry = 0, rz = 0) => {
      if (rx || ry || rz) geo.rotateX(rx), geo.rotateY(ry), geo.rotateZ(rz);
      parts.push(coloured(geo.toNonIndexed(), color).translate(x, y, z));
    };
    // Lamp: pole, head and gold globe.
    put(new THREE.CylinderGeometry(0.12, 0.16, 3.6, 8), 0x4a4d52, CX - 11, GY + 1.8, CZ + 10);
    put(new THREE.BoxGeometry(0.7, 0.35, 0.7), 0x2a2c30, CX - 11, GY + 3.8, CZ + 10);
    put(new THREE.SphereGeometry(0.32, 10, 8), 0xf0b01c, CX - 11, GY + 3.4, CZ + 10);
    // Floodlight: mast, arm and lit head.
    put(new THREE.CylinderGeometry(0.14, 0.18, 5.6, 8), 0x4a4d52, CX + 11, GY + 2.8, CZ + 10);
    put(new THREE.BoxGeometry(1.0, 0.7, 0.3), 0x2a2c30, CX + 11, GY + 5.9, CZ + 10, 0.35, 0, 0);
    put(new THREE.BoxGeometry(0.8, 0.5, 0.1), 0xf0b01c, CX + 11, GY + 5.85, CZ + 10.2, 0.35, 0, 0);
    // Ticket stall, turned 0.4 rad.
    put(new THREE.BoxGeometry(3.2, 0.9, 1.6), 0x8a5a34, CX - 11, GY + 0.45, CZ - 2, 0, 0.4, 0);
    put(new THREE.BoxGeometry(3.6, 0.15, 2.0), 0xb8860b, CX - 11, GY + 2.6, CZ - 2, 0, 0.4, 0);
    for (const dx of [-1.5, 1.5]) for (const dz of [-0.8, 0.8]) put(new THREE.BoxGeometry(0.14, 2.6, 0.14), 0x5a4030, CX - 11 + dx * Math.cos(0.4) - dz * Math.sin(0.4), GY + 1.3, CZ - 2 + dx * Math.sin(0.4) + dz * Math.cos(0.4));
    put(new THREE.BoxGeometry(3.2, 0.5, 0.2), 0x2e2418, CX - 11, GY + 2.0, CZ - 2 + 0.85, 0, 0.4, 0);
    // Desk, turned -0.4 rad.
    put(new THREE.BoxGeometry(2.2, 0.8, 1.1), 0x6b4a2e, CX + 11, GY + 0.4, CZ - 2, 0, -0.4, 0);
    put(new THREE.BoxGeometry(2.4, 0.12, 1.3), 0xd8c9a8, CX + 11, GY + 0.86, CZ - 2, 0, -0.4, 0);
    put(new THREE.BoxGeometry(2.2, 0.7, 0.15), 0x2e2418, CX + 11, GY + 1.5, CZ - 2 + 0.65, 0, -0.4, 0);
    // Cone line.
    for (let i = 0; i < 5; i++) put(new THREE.ConeGeometry(0.32, 0.8, 10), 0xf0621c, CX - 4 + i * 2, GY + 0.4, CZ + 12);
    const merged = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!merged) return;
    this.myGeos.push(merged);
    const mesh = new THREE.Mesh(merged, this.mat());
    mesh.castShadow = false; mesh.receiveShadow = true;
    this.liveGroup.add(mesh);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private start() {
    if (this.active || this.disposed) return;
    if (!charge(this.game, PAY.petty, 'radar summit drum ride entry')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars to ride the drum`);
      return;
    }
    this.active = true; this.setLiveVisible(true); this.left = TOTAL_S;
    this.rides = 0; this.wrongWay = 0; this.rodeUp = false;
    this.game.bus.emit('mission', { kind: 'start', id: 'radar-summit-lift', text: 'Ride the drum up 6 times' });
    this.game.hud.toast('DRUM RIDE LIVE', 'Tap to ride only while the drum turns up');
  }

  private ride() {
    if (!this.active || this.rodeUp) return;
    if (this.drumDir > 0) {
      this.rodeUp = true; this.rides++;
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'drum ride up' });
      this.game.hud.toast(`DRUM RIDE ${this.rides}/${NEED}`, `+${PAY.petty} dollars - you rode the drum up`);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5, position: _v.set(CX, GY + 2, CZ) });
      if (this.rides >= NEED) this.end(true, 'Six drum rides banked');
    } else {
      this.wrongWay++; this.left -= 10;
      this.game.hud.toast('WRONG WAY', `The drum is not turning up - 10 seconds gone (${this.left} left)`);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5, position: _v.set(CX, GY + 2, CZ) });
      if (this.left <= 0) this.end(false, 'The drum gave up');
    }
  }

  private end(ok: boolean, why: string) {
    if (!this.active) return;
    this.active = false;
    this.setLiveVisible(false);
    this.lastPhase = '';
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'drum ride lift complete' });
      this.game.hud.toast('DRUM BANKED!', `+${PAY.job} dollars - ${why}`);
      if (this.wrongWay === 0) {
        try { this.game.wanted.addHeat(-25); } catch { /* heat optional */ }
        this.game.hud.toast('CLEAN LIFT', 'No wrong-way rides - 25 heat cleared');
      }
      this.game.bus.emit('mission', { kind: 'pass', id: 'radar-summit-lift' });
    } else {
      this.game.hud.toast('DRUM OVER', why);
      this.game.bus.emit('mission', { kind: 'fail', id: 'radar-summit-lift' });
    }
    this.setHud('');
  }

  private writeDrumMatrix() {
    if (!this.drumBatch || Math.abs(this.drumAngle - this.lastDrumAngle) < 0.0001) return;
    this.lastDrumAngle = this.drumAngle;
    _q.setFromAxisAngle(_v.set(1, 0, 0), this.drumAngle);
    _m.compose(_p.set(DRUM_X, GY + 2.3, DRUM_Z), _q, _s.set(1, 1, 1));
    this.drumBatch.setMatrixAt(0, _m);
  }

  private stepDrum(d: number) {
    this.cycleT += d * (this.active ? 1 : 0.45);
    if (this.cycleT >= CYCLE) { this.cycleT -= CYCLE; this.rodeUp = false; }
    const t = this.cycleT;
    if (t < UP_END) {
      this.drumDir = 1;
      const k = t / UP_END;
      this.cageY = GY + 1.2 + k * 6.3;
      this.drumAngle += d * (this.active ? 2.6 : 1.2) * (0.9 + this.gust * 0.2);
    } else if (t < DOWN_END) {
      this.drumDir = -1;
      const k = (t - UP_END) / (DOWN_END - UP_END);
      this.cageY = GY + 7.5 - k * 6.3;
      this.drumAngle -= d * (this.active ? 2.6 : 1.2) * (0.9 + this.gust * 0.2);
    } else {
      this.drumDir = 0;
    }
    this.writeDrumMatrix();
    if (this.cage && Math.abs(this.cageY - this.lastCageY) > 0.001) { this.lastCageY = this.cageY; this.cage.position.y = this.cageY; }
    if (this.cable) {
      const top = GY + 3.4, len = Math.max(0.4, top - (this.cageY + 1.05));
      if (Math.abs(len - this.lastCableLen) > 0.001 || Math.abs(this.cageY - this.lastCageY) > 0.001) {
        this.lastCableLen = len;
        this.cable.scale.y = len;
        this.cable.position.set(CAGE_X, this.cageY + 1.05 + len / 2, CAGE_Z);
      }
    }
    if (this.drumMat) {
      const pulse = this.active ? 1.4 + Math.sin(this.game.time * 5) * 0.5 : 0.7 + Math.sin(this.game.time * 2) * 0.15;
      const target = this.drumDir > 0 ? pulse + 0.6 : pulse;
      if (Math.abs(target - this.lastPulse) > 0.01) { this.lastPulse = target; this.drumMat.emissiveIntensity = target; }
    }
    const ph = this.phase();
    if (ph !== this.lastPhase) {
      this.lastPhase = ph;
      if (this.ring) this.ring.setColor(ph === 'up' ? 0x3cdc5a : ph === 'down' ? 0xffd23f : 0xf0b01c);
    }
  }

  private sampleGust() {
    const w: any = (this.game as any).weather;
    const speed = w?.wind && typeof w.wind.length === 'function' ? w.wind.length() : 4;
    this.gust = Math.max(0, Math.min(1, (speed - 1.5) / 9));
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    if (Math.hypot(cam.x - CX, cam.z - CZ) > NEAR) { this.setGroupVisible(false); this.setHud(''); return; }
    if (this.disposed) return;
    const d = Math.min(dt, 0.05);
    this.setGroupVisible(true);
    this.game.frameBlips.push(this.blip);
    this.gustAcc += d;
    if (this.gustAcc >= 0.25) { this.gustAcc = 0; this.sampleGust(); }
    this.stepDrum(d);
    const p = this.game.player.position;
    const nearRing = (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 49;
    const onFoot = !this.game.player.vehicle && !this.game.dead;
    if (!this.active) {
      if (onFoot && nearRing) {
        (this.game as any).interact?.offer({
          id: 'radar-summit-start', x: CX, y: GY + 1, z: CZ, r: 7, priority: 3,
          label: `Ride the drum - ${PAY.petty} dollars, 6 rides pay ${PAY.job} dollars`,
          act: () => this.start(),
        });
        this.setHud('DRUM RIDE - ride the drum up 6 times');
      } else this.setHud('');
    } else {
      this.left -= d;
      if (this.left <= 0) { this.left = 0; this.end(false, 'The drum gave up'); return; }
      if (onFoot && nearRing) {
        (this.game as any).interact?.offer({
          id: 'radar-summit-ride', x: CX, y: GY + 1, z: CZ, r: 7, priority: 4,
          label: this.drumDir > 0 ? `Ride the drum UP ${this.rides + 1}/${NEED} - +${PAY.petty} dollars` : `Drum turning ${this.drumDir < 0 ? 'down' : 'still'} - riding now costs 10 s`,
          act: () => this.ride(),
        });
      }
      this.setHud(`DRUM ${this.rides}/${NEED} - ${Math.ceil(this.left)}s left - ${this.drumDir > 0 ? 'DRUM UP - RIDE!' : this.drumDir < 0 ? 'DRUM DOWN' : 'DRUM STILL'}`);
    }
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) {
      try { this.game.removeVehicle(this.car); } catch { /* already gone */ }
    }
    this.car = null;
    this.game.gfx.scene.remove(this.group);
    this.drumBatch?.dispose(); this.drumBatch = null;
    this.drumLamp?.remove(); this.drumLamp = null;
    for (const g of this.myGeos) g.dispose();
    for (const m of this.myMats) m.dispose();
    this.ring?.remove();
    this.hud?.remove();
    delete (this.game as any).radarSummitLift;
  }
}

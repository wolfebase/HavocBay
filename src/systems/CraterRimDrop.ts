import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';

// Crater Rim Drop (S2208): the fun is a drop the wind edits - the chute drifts
// with the gust, so you release early into the headwind and steer the tailwind
// home, and a release in the gust buries you on the far rim. On foot at the
// gantry on the gentle east slope at (1800, -600), 10:00-18:00: land 4 drops
// in the centre ring in 5 minutes for PAY.big. A far-rim bury or a gust release
// costs 10 s. Wind comes from game.weather?.wind at 10 Hz during a drop, with
// a local veering-gust fallback. One chute mesh, one ring batch, one blip.
const CX = 1800, CZ = -600;          // launch pad
const TX = 1836, TZ = -600;          // centre ring, 36 m down the east slope
const FAR_X = 1852;                  // far rim
const NEAR = 300;
const OPEN_H = 10, CLOSE_H = 18;
const RUN_S = 300, DROP_H = 38, NEED = 4, CENTRE_R = 4;
const GUST_SPD = 8;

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
function merged(parts: THREE.BufferGeometry[]): THREE.Mesh | null {
  const geo = mergeGeometries(parts.map((p) => p.toNonIndexed()), false);
  parts.forEach((p) => p.dispose());
  if (!geo) return null;
  const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.75, metalness: 0.15 }));
  mesh.castShadow = false; mesh.userData.noBatch = true;
  return mesh;
}

export class CraterRimDrop implements System {
  static anchor = { x: CX, z: CZ, r: 150 };
  private group = new THREE.Group();
  private disposed = false;
  private running = false;      // 5-minute session in progress
  private dropping = false;
  private timeLeft = 0;
  private lands = 0;
  private drops = 0;
  private px = CX; private py = 0; private pz = CZ;
  private vx = 0; private vz = 0;
  private windX = 1.5; private windZ = 0.8; private windLocal = false;
  private windAng = 0.4; private windSpd = 3;
  private windAcc = 0;
  private leanT = 0; private leanX = 0; private leanZ = 0;
  private gustRelease = false;
  private gy = 65; private gyT = 65; private gyFar = 65;
  private chute: THREE.Mesh | null = null;
  private sock: THREE.Group | null = null;
  private rings: InstBatch | null = null;
  private car: Vehicle | null = null;
  private blip: Blip = { x: TX, z: TZ, color: '#ffd23f', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';

  constructor(private game: Game) {
    (game as any).craterRimDrop = this;
    this.group.name = 'crater-rim-drop';
    game.gfx.scene.add(this.group);
    this.gy = this.ground(CX, CZ);
    this.gyT = this.ground(TX, TZ);
    this.gyFar = this.ground(FAR_X, TZ);
    this.buildDressing();
    this.buildChute();
    this.buildWindsock();
    this.buildRings();
    this.spawnCar();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'craterdrop', name: 'CRATER DROP', glyph: 'D', bg: '#c0392b',
        rows: () => [{
          t: 'Crater Rim Drop',
          s: this.running ? `${this.lands}/${NEED} centre - ${Math.ceil(this.timeLeft)}s` : (this.isOpen() ? `10:00-18:00 - 4 centre landings pays ${PAY.big} dollars` : 'Drops run 10:00-18:00'),
          act: () => this.release(false),
        }],
      });
    } catch { /* phone optional */ }
  }

  private ground(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* flat fallback */ }
    return 65;
  }
  private isOpen(): boolean { const h = this.game.gfx.timeOfDay; return h >= OPEN_H && h < CLOSE_H; }
  private onFoot(): boolean { return !this.game.player.vehicle && !this.game.dead; }

  private buildDressing() {
    const g = this.group;
    props.add(g, 'gantry', { x: CX, y: this.ground(CX, CZ - 8), z: CZ - 8, rotY: 0, text: 'CRATER DROP', color: 0xff8c1a });
    props.add(g, 'neon', { x: CX - 3, y: this.ground(CX - 3, CZ - 5) + 4.2, z: CZ - 5, rotY: 0, text: 'DROP', color: 0xff8c1a });
    props.add(g, 'stall', { x: CX - 7, y: this.ground(CX - 7, CZ - 4), z: CZ - 4, rotY: 0.3, text: 'CHUTE RENT', color: 0xff8c1a });
    props.add(g, 'crates', { x: CX + 6, y: this.ground(CX + 6, CZ - 3), z: CZ - 3, rotY: -0.2, color: 0x8a5a3a });
    props.add(g, 'crates', { x: CX + 8.5, y: this.ground(CX + 8.5, CZ + 3), z: CZ + 3, rotY: 0.4, color: 0x8a5a3a });
    props.add(g, 'lamp', { x: CX + 5, y: this.ground(CX + 5, CZ + 6), z: CZ + 6, color: 0xffd23f });
    props.add(g, 'floodlight', { x: TX + 6, y: this.ground(TX + 6, TZ - 5), z: TZ - 5, rotY: -Math.PI / 2, color: 0xffffff });
    props.add(g, 'cones', { x: CX - 4, y: this.ground(CX - 4, CZ + 8), z: CZ + 8, rotY: 0.2, color: 0xff6a2a });
    props.add(g, 'barrier', { x: FAR_X, y: this.ground(FAR_X, TZ + 5), z: TZ + 5, rotY: 0, color: 0xff6a2a });
  }

  private buildChute() {
    const parts: THREE.BufferGeometry[] = [];
    const dome = new THREE.SphereGeometry(2.8, 12, 7, 0, Math.PI * 2, 0, Math.PI * 0.55);
    dome.scale(1, 0.55, 1); dome.translate(0, 3.4, 0); parts.push(paint(dome, 0xff8c1a));
    const band = new THREE.TorusGeometry(2.5, 0.14, 6, 20); band.rotateX(Math.PI / 2); band.translate(0, 3.1, 0); parts.push(paint(band, 0xffffff));
    const bag = new THREE.BoxGeometry(0.9, 1.3, 0.6); bag.translate(0, 0.6, 0); parts.push(paint(bag, 0x2a5f9e));
    const body = new THREE.CapsuleGeometry(0.32, 0.9, 4, 8); body.translate(0, -0.5, 0); parts.push(paint(body, 0x2a5f9e));
    for (const s of [-1, 1]) {
      const line = new THREE.CylinderGeometry(0.03, 0.03, 2.6, 5);
      line.translate(0, 1.3, 0); line.rotateZ(s * 0.55); line.translate(s * 1.1, 1.5, 0); parts.push(paint(line, 0xeeeeee));
    }
    const m = merged(parts);
    if (m) { this.chute = m; this.chute.position.set(CX, this.gy + 3, CZ); this.chute.visible = false; this.group.add(m); }
  }

  private buildWindsock() {
    const parts: THREE.BufferGeometry[] = [];
    const pole = new THREE.CylinderGeometry(0.07, 0.09, 6, 6); pole.translate(0, 3, 0); parts.push(paint(pole, 0x8a8f96));
    const m = merged(parts);
    if (!m) return;
    const sock = new THREE.Group();
    const cloth = new THREE.ConeGeometry(0.42, 1.9, 8); cloth.rotateZ(-Math.PI / 2); cloth.translate(0.95, 0, 0); parts.length = 0;
    const cm = merged([paint(cloth, 0xff8c1a)]);
    if (cm) { sock.add(cm); m.add(sock); sock.position.set(0, 5.7, 0); this.sock = sock; }
    m.position.set(CX + 4, this.ground(CX + 4, CZ - 6), CZ - 6);
    this.group.add(m);
  }

  private buildRings() {
    this.rings = inst.batch('ring', 4, { owner: this.group });
    if (!this.rings) return;
    _m.makeTranslation(CX, this.gy + 0.15, CZ); this.rings.setMatrixAt(0, _m); this.rings.setColorAt(0, _col.setHex(0xffffff));
    _m.makeTranslation(TX, this.gyT + 0.15, TZ); this.rings.setMatrixAt(1, _m); this.rings.setColorAt(1, _col.setHex(0xffd23f));
    _m.makeTranslation(FAR_X, this.gyFar + 0.15, TZ); this.rings.setMatrixAt(2, _m); this.rings.setColorAt(2, _col.setHex(0xff4444));
    _m.makeTranslation(CX, this.gy + 0.15, CZ); this.rings.setMatrixAt(3, _m); this.rings.setColorAt(3, _col.setHex(0x3cdc5a));
  }

  private spawnCar() {
    try {
      const kind = 'van' in VEHICLE_SPECS ? 'van' : 'sedan';
      this.car = this.game.spawnVehicle(kind, new THREE.Vector3(CX - 12, this.ground(CX - 12, CZ - 10) + 0.9, CZ - 10), Math.PI / 2, 0x2a6fd8);
      if (this.car) this.car.input.handbrake = true;
    } catch { this.car = null; }
  }

  start() { this.release(true); }
  stop() {
    if (this.dropping) { this.dropping = false; if (this.chute) this.chute.visible = false; }
    if (!this.running) return;
    this.running = false; this.setHud('');
    this.game.bus.emit('mission', { kind: 'fail', id: 'crater-rim-drop' });
    this.game.hud.toast('CRATER DROP', 'Session called off');
  }
  cancel() { this.stop(); }
  abort() { this.stop(); }
  busy(): boolean { return this.running; }

  private release(force: boolean) {
    if (this.dropping || this.disposed) return;
    if (!force && !this.isOpen()) { this.game.hud.toast('DROP SITE CLOSED', `Drops run ${OPEN_H}:00-${CLOSE_H}:00`); return; }
    if (!this.onFoot()) { this.game.hud.toast('ON FOOT FIRST', 'Drop runs start on foot at the gantry'); return; }
    this.sampleWind();
    if (!this.running) {
      this.running = true; this.timeLeft = RUN_S; this.lands = 0; this.drops = 0;
      this.game.bus.emit('mission', { kind: 'start', id: 'crater-rim-drop', text: `Crater Rim Drop: ${NEED} centre landings in ${RUN_S}s` });
    }
    this.drops++;
    this.gustRelease = this.windSpd > GUST_SPD;
    this.px = CX; this.pz = CZ; this.py = this.gy + DROP_H;
    this.vx = 0; this.vz = 0; this.leanT = 0; this.windAcc = 0;
    this.dropping = true;
    if (this.chute) this.chute.visible = true;
    this.game.player.position.set(this.px, this.py, this.pz);
    this.game.hud.toast('CHUTE OUT', this.gustRelease ? `GUST ${Math.round(this.windSpd)} m/s - -10 seconds` : `Wind ${Math.round(this.windSpd)} m/s - steer home`);
    if (this.gustRelease) this.timeLeft = Math.max(0, this.timeLeft - 10);
    this.playSfx('bong_001.ogg');
  }

  private endRun(win: boolean) {
    if (!this.running) return;
    this.running = false; this.dropping = false;
    if (this.chute) this.chute.visible = false;
    this.setHud('');
    if (win) {
      this.game.bus.emit('cash', { amount: PAY.big, reason: 'crater rim drop' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'crater-rim-drop' });
      this.game.hud.toast('RIM MASTER', `${NEED} centre landings - +${PAY.big} dollars`);
      this.playSfx('confirmation_001.ogg');
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'crater-rim-drop' });
      this.game.hud.toast('OUT OF TIME', `${this.lands}/${NEED} centre landings - walk it back`);
    }
  }

  private resolveLanding() {
    this.dropping = false;
    if (this.chute) this.chute.visible = false;
    const gy = this.ground(this.px, this.pz);
    this.game.player.position.set(this.px, gy + 0.6, this.pz);
    const dx = this.px - TX, dz = this.pz - TZ;
    const dist = Math.hypot(dx, dz);
    if (dist <= CENTRE_R) {
      this.lands++;
      this.game.hud.toast(`CENTRE ${this.lands}/${NEED}`, dist.toFixed(1) + ' m from the ring');
      this.playSfx('confirmation_001.ogg');
      if (this.lands >= NEED) { this.endRun(true); return; }
    } else if (this.px > TX + 6) {
      this.timeLeft = Math.max(0, this.timeLeft - 10);
      this.game.hud.toast('FAR-RIM BURY', 'Buried past the far rim - -10 seconds');
      this.playSfx('error_001.ogg');
    } else {
      this.game.hud.toast('OFF CENTRE', `${Math.round(dist)} m from the ring - walk back to the gantry`);
    }
    if (this.timeLeft <= 0) this.endRun(false);
  }

  private sampleWind() {
    const w = (this.game as any).weather?.wind;
    if (w && typeof w.x === 'number' && typeof w.z === 'number' && (w.x || w.z)) {
      const sp = Math.hypot(w.x, w.z);
      if (sp > 0.1) { this.windX = Math.max(-12, Math.min(12, w.x)); this.windZ = Math.max(-12, Math.min(12, w.z)); this.windSpd = sp; this.windLocal = false; return; }
    }
    this.windLocal = true;
    this.windAng += (Math.random() - 0.5) * 0.3;
    const gust = 0.75 + 0.25 * Math.sin(this.game.time * 0.37) * Math.sin(this.game.time * 1.13 + 1.7);
    this.windSpd = Math.max(2, Math.min(11, (3.5 + Math.random() * 3) * gust));
    this.windX = Math.cos(this.windAng) * this.windSpd;
    this.windZ = Math.sin(this.windAng) * this.windSpd;
  }

  private stepDrop(d: number) {
    this.windAcc += d;
    if (this.windAcc >= 0.1) { this.windAcc = 0; this.sampleWind(); }   // 10 Hz only while dropping
    const ax = this.game.input.axis('KeyA', 'KeyD');
    const az = this.game.input.axis('KeyS', 'KeyW');
    this.leanT = Math.max(0, this.leanT - d);
    const lx = ax + (this.leanT > 0 ? this.leanX : 0);
    const lz = az + (this.leanT > 0 ? this.leanZ : 0);
    const tx = this.windX + lx * 10, tz = this.windZ + lz * 10;
    this.vx += (tx - this.vx) * Math.min(1, d * 2.2);
    this.vz += (tz - this.vz) * Math.min(1, d * 2.2);
    this.px += this.vx * d; this.pz += this.vz * d;
    const gy = this.py - this.gy < 12 ? this.ground(this.px, this.pz) : this.gy;
    const sink = this.py > gy + 12 ? 5.4 : 3.8;
    this.py -= sink * d;
    this.game.player.position.set(this.px, Math.max(this.py, gy + 0.6), this.pz);
    if (this.chute) {
      this.chute.position.set(this.px, this.py + 2.2, this.pz);
      this.chute.rotation.set(this.vz * 0.03, Math.atan2(this.vx, this.vz) || 0, -this.vx * 0.03);
    }
    if (this.rings) {
      _m.makeScale(4, 1, 4); _m.setPosition(this.px, gy + 0.15, this.pz);
      this.rings.setMatrixAt(3, _m);
    }
    if (this.py <= gy + 1.1) this.resolveLanding();
  }

  private playSfx(name: string) {
    try { (this.game as any).audio?.play?.(`/assets/audio/kenney-interface-sounds/${name}`, { volume: 0.5, position: new THREE.Vector3(CX, this.gy + 2, CZ) }); } catch { /* sound optional */ }
  }
  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const nearCam = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = nearCam;
    if (!nearCam) return;

    if (this.sock) {
      this.sampleWindIdle();
      this.sock.rotation.y = -Math.atan2(this.windZ, this.windX);
    }
    const inter = (this.game as any).interact;
    const p = this.game.player.position;
    const nearPad = (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 36;

    if (!this.dropping) {
      if (this.running && !this.dropping) {
        this.timeLeft -= d;
        if (this.timeLeft <= 0) { this.endRun(false); return; }
        this.setHud(`CRATER DROP ${this.lands}/${NEED} centre - ${Math.ceil(this.timeLeft)}s`);
      } else if (nearPad) {
        this.setHud(this.isOpen() ? 'Crater Rim Drop - release when the wind drops' : `Drops run ${OPEN_H}:00-${CLOSE_H}:00`);
      } else this.setHud('');
      if (inter && typeof inter.offer === 'function' && nearPad && this.onFoot()) {
        const wtxt = `wind ${Math.round(this.windSpd)} m/s${this.windSpd > GUST_SPD ? ' - GUST!' : ''}`;
        inter.offer({
          id: 'crater-rim-drop-release', x: CX, y: this.gy + 1, z: CZ, r: 6, priority: 4,
          label: this.running ? `Release again - ${this.lands}/${NEED} centre, ${wtxt}` : this.isOpen() ? `Take a drop - ${NEED} centre pays ${PAY.big} dollars, ${wtxt}` : `Drops open ${OPEN_H}:00-${CLOSE_H}:00`,
          act: () => this.release(false),
        });
      }
      if (!this.running) this.sampleWindIdle();
      return;
    }

    this.stepDrop(d);
    if (!this.dropping) return;
    this.blip.x = TX; this.blip.z = TZ;
    this.game.frameBlips.push(this.blip);
    if (this.rings) {
      _m.makeScale(CENTRE_R + Math.sin(this.game.time * 5) * 0.3, 1, CENTRE_R + Math.sin(this.game.time * 5) * 0.3);
      _m.setPosition(TX, this.gyT + 0.15, TZ);
      this.rings.setMatrixAt(1, _m);
    }
    const wdir = Math.abs(this.windX) >= Math.abs(this.windZ) ? (this.windX >= 0 ? 'east' : 'west') : (this.windZ >= 0 ? 'south' : 'north');
    this.setHud(`CRATER ${this.lands}/${NEED} - ${Math.ceil(this.timeLeft)}s - ${Math.max(0, Math.round(this.py - this.gy))} m - wind ${wdir} ${Math.round(this.windSpd)}`);
    if (inter && typeof inter.offer === 'function' && this.py > this.gy + 10) {
      const domX = Math.abs(this.windX) >= Math.abs(this.windZ);
      inter.offer({
        id: 'crater-rim-drop-lean', x: this.px, y: this.py, z: this.pz, r: 30, priority: 5,
        label: domX ? `Lean ${this.windX >= 0 ? 'left' : 'right'} into the wind` : `Lean ${this.windZ >= 0 ? 'back' : 'forward'} into the wind`,
        act: () => { this.leanX = domX ? (this.windX >= 0 ? -1 : 1) : 0; this.leanZ = domX ? 0 : (this.windZ >= 0 ? -1 : 1); this.leanT = 2.5; },
      });
    }
  }

  private idleAcc = 0;
  private sampleWindIdle() {
    this.idleAcc += 0.1;   // called once per frame when near; sample at most ~4 Hz
    if (this.idleAcc < 0.25) return;
    this.idleAcc = 0;
    this.sampleWind();
  }

  debug() {
    return {
      active: this.running || this.dropping, visible: this.group.visible, dropping: this.dropping,
      running: this.running, lands: this.lands, drops: this.drops,
      timeLeft: Math.max(0, Math.ceil(this.timeLeft)), open: this.isOpen(), windLocal: this.windLocal,
      wind: [Math.round(this.windX * 100) / 100, Math.round(this.windZ * 100) / 100],
      pos: [Math.round(this.px * 10) / 10, Math.round(this.py * 10) / 10, Math.round(this.pz * 10) / 10],
      centre: [TX, TZ], farRim: FAR_X, ground: Math.round(this.gy * 10) / 10,
    };
  }

  dispose() {
    this.disposed = true;
    this.running = false; this.dropping = false;
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) this.game.removeVehicle(this.car);
    this.car = null;
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.rings?.dispose(); this.rings = null;
    this.setHud('');
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).craterRimDrop;
  }
}

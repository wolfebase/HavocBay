// S2617 - Avalanche Beacon Sweep: hot, cold, dig. Signal, not sight:
// a buried beacon answers the probe with a strength meter, so you sweep
// A/D, walk toward hot, and dig only when the needle pegs.
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge, takeUpTo } from '../core/Wallet';

const CX = 1980, CZ = -550, GY = 50.7;
const NEAR = 300, RUN_SECONDS = 240, N_BEACONS = 4;
const RED = 0xd83a2a, GREEN = 0x3cdc5a, GOLD = 0xffd23f, SNOW = 0xeef4fb, GREY = 0x8a8f96;
const COL_RED = new THREE.Color(RED), COL_GREEN = new THREE.Color(GREEN);
const COL_GOLD = new THREE.Color(GOLD), COL_SNOW = new THREE.Color(SNOW);
const _m = new THREE.Matrix4(), _q = new THREE.Quaternion(), _p = new THREE.Vector3(), _s = new THREE.Vector3();
const _up = new THREE.Vector3(0, 1, 0);

interface Beacon { x: number; z: number; found: boolean; }

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.attributes.position.count, arr = new Float32Array(n * 3), c = new THREE.Color(hex);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return g;
}
function part(list: THREE.BufferGeometry[], g: THREE.BufferGeometry, hex: number, x: number, y: number, z: number, ry = 0) {
  if (ry) g.rotateY(ry);
  list.push(tint(g.translate(x, y, z).toNonIndexed(), hex));
}

export class AvalancheBeaconSweep implements System {
  static anchor = { x: CX, z: CZ, r: 90 };
  private group = new THREE.Group();
  private mounds!: InstBatch;
  private foundOrbs: InstHandle[] = [];
  private rigRing!: InstHandle;
  private antenna = new THREE.Group();
  private probeMesh: THREE.Mesh;
  private probeMat: THREE.MeshBasicMaterial;
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 10 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private beacons: Beacon[] = [];
  private running = false;
  private timeLeft = 0;
  private found = 0;
  private emptyDigs = 0;
  private theta = 0;
  private signal = 0;
  private nearest: Beacon | null = null;
  private sigAcc = 0;
  private lastThetaShown = -99;
  private disposed = false;
  private lastHudKey = '';

  constructor(private game: Game) {
    (game as any).avalancheBeaconSweep = this;
    this.group.name = 'avalanche-beacon-sweep';
    game.gfx.scene.add(this.group);
    this.build();
    this.mounds = inst.batch('sphere', N_BEACONS, { owner: this.group, color: SNOW });
    for (let i = 0; i < N_BEACONS; i++) {
      this.foundOrbs.push(inst.add('orb', { x: CX, y: GY + 1, z: CZ, scale: 0.45, color: GOLD, owner: this.group }));
      this.foundOrbs[i].setVisible(false);
    }
    this.rigRing = inst.add('ring', { x: CX, y: GY + 0.06, z: CZ, scale: 3.2, color: GOLD, owner: this.group });
    this.placeBeacons(false);
    this.probeMesh = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.14, 7), this.probeMat = mats.uniqueBasic({ color: GOLD, transparent: true, opacity: 0.55 }));
    this.probeMesh.position.set(0, 0.25, -3.5);
    this.antenna.add(this.probeMesh);
    this.antenna.position.set(CX, GY + 0.3, CZ);
    this.antenna.rotation.y = this.theta;
    this.group.add(this.antenna);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'beacon-sweep', name: 'BEACON SWEEP', glyph: 'B', bg: '#2f6fd8',
        rows: () => [
          { t: 'Avalanche Beacon Sweep', s: this.running ? `${this.found}/4 found - ${Math.ceil(this.timeLeft)}s left` : this.openHours() ? '09:00-17:00, sweep A/D, dig when hot' : 'Closed - opens 09:00', c: '#ffd23f' },
          { t: 'Start a sweep', s: this.running ? 'Sweep live' : `${PAY.petty} dollars entry, clean 4 pays ${PAY.score} dollars`, act: () => this.start() },
        ],
      });
    } catch { /* phone optional */ }
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.running) this.stop(); });
  }

  private openHours(): boolean { const h = this.game.gfx.timeOfDay; return h >= 9 && h < 17; }
  busy(): boolean { return this.running; }

  private build() {
    const parts: THREE.BufferGeometry[] = [];
    part(parts, new THREE.BoxGeometry(2.6, 0.35, 2.6), 0x4a4f57, CX, GY + 0.18, CZ); // rig base
    part(parts, new THREE.CylinderGeometry(0.14, 0.18, 3.2, 8), GREY, CX, GY + 1.9, CZ); // mast
    part(parts, new THREE.BoxGeometry(1.4, 0.5, 1.4), 0x2f6fd8, CX, GY + 0.7, CZ); // console
    part(parts, new THREE.BoxGeometry(1.2, 0.3, 0.1), 0x111418, CX, GY + 0.95, CZ, 0.15); // screen back
    part(parts, new THREE.BoxGeometry(1.0, 0.22, 0.06), GOLD, CX, GY + 0.95, CZ + 0.06, 0.15); // screen glow
    part(parts, new THREE.CylinderGeometry(0.5, 0.5, 0.12, 12), GREY, CX, GY + 3.55, CZ); // dish hub
    part(parts, new THREE.ConeGeometry(0.7, 0.5, 12), 0xd8dde3, CX, GY + 3.85, CZ); // dish
    for (let i = 0; i < 6; i++) {
      const a = i * Math.PI / 3 + 0.4;
      part(parts, new THREE.BoxGeometry(1.8, 0.5, 1.1), SNOW, CX + Math.cos(a) * 9, GY + 0.25, CZ + Math.sin(a) * 9, -a); // snow drifts
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.75 }));
      mesh.castShadow = false; mesh.receiveShadow = true; mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    props.add(this.group, 'stall', { x: CX - 8, z: CZ + 6, rotY: 0.5, text: 'RESCUE\nBASE', color: 0x2f6fd8 });
    props.add(this.group, 'tent', { x: CX + 8.5, z: CZ + 6.5, rotY: -0.5 });
    props.add(this.group, 'lamp', { x: CX - 6.5, z: CZ - 7 });
    props.add(this.group, 'floodlight', { x: CX + 7, z: CZ - 7.5, rotY: 2.6 });
    props.add(this.group, 'crates', { x: CX - 9.5, z: CZ - 5.5, rotY: 0.3 });
    props.add(this.group, 'cones', { x: CX, z: CZ + 10.5, rotY: 0 });
    props.add(this.group, 'barrels', { x: CX + 10, z: CZ - 4.5, rotY: 0.4 });
  }

  private placeBeacons(initial: boolean) {
    this.beacons.length = 0;
    for (let i = 0; i < N_BEACONS; i++) {
      let x = CX, z = CZ;
      for (let tries = 0; tries < 24; tries++) {
        const a = Math.random() * Math.PI * 2, r = 12 + Math.random() * 16;
        x = CX + Math.cos(a) * r; z = CZ + Math.sin(a) * r;
        if (this.beacons.every((b) => (b.x - x) ** 2 + (b.z - z) ** 2 > 100)) break;
      }
      this.beacons.push({ x, z, found: initial });
    }
    this.refreshMounds();
  }

  private refreshMounds() {
    for (let i = 0; i < N_BEACONS; i++) {
      const b = this.beacons[i]; if (!b) continue;
      _q.setFromAxisAngle(_up, i * 1.1);
      _m.compose(_p.set(b.x, GY + 0.35, b.z), _q, _s.set(2.3, 0.75, 2.3));
      this.mounds.setMatrixAt(i, _m);
      this.mounds.setColorAt(i, b.found ? COL_GREEN : COL_SNOW);
      this.foundOrbs[i]?.set(b.x, GY + 1.1, b.z, 0.45);
      this.foundOrbs[i]?.setColor(b.found ? GOLD : RED);
      this.foundOrbs[i]?.setVisible(b.found);
    }
  }

  start() {
    if (this.running || this.disposed) return;
    if (!this.openHours()) { this.game.hud.toast('RESCUE CLOSED', 'Opens 09:00'); return; }
    if (!charge(this.game, PAY.petty, 'beacon sweep entry')) { this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars needed`); return; }
    this.placeBeacons(false);
    this.running = true; this.timeLeft = RUN_SECONDS; this.found = 0; this.emptyDigs = 0;
    this.theta = Math.random() * Math.PI * 2; this.signal = 0; this.nearest = null; this.sigAcc = 0;
    this.game.bus.emit('mission', { kind: 'start', id: 'beacon-sweep', text: 'Sweep A/D, dig when the needle pegs' });
    this.sound('confirmation_001.ogg');
    this.setHud('Sweep A/D - walk toward HOT, dig when pegged');
  }

  stop() {
    if (!this.running) return;
    this.running = false; this.setHud('');
  }

  private dig() {
    if (!this.running) return;
    if (this.nearest && !this.nearest.found) {
      const p = this.game.player.position;
      const d = Math.hypot(this.nearest.x - p.x, this.nearest.z - p.z);
      if (d <= 6 && this.signal >= 0.7) {
        this.nearest.found = true; this.found++;
        this.refreshMounds();
        this.sound('bong_001.ogg');
        if (this.found >= N_BEACONS) { this.finish(true); return; }
        this.setHud(`BEACON FOUND ${this.found}/4 - keep sweeping`);
        return;
      }
    }
    this.emptyDigs++;
    const lost = takeUpTo(this.game, PAY.petty, 'empty dig');
    this.sound('back_001.ogg');
    this.game.hud.toast('EMPTY DIG', lost > 0 ? `-${lost} dollars, nothing buried here` : 'Nothing buried here');
  }

  private finish(ok: boolean) {
    this.running = false;
    if (ok) {
      this.game.bus.emit('mission', { kind: 'pass', id: 'beacon-sweep' });
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'beacon sweep' });
      if (this.emptyDigs === 0) {
        this.game.bus.emit('cash', { amount: PAY.score, reason: 'clean sweep, no empty digs' });
        this.game.hud.toast('CLEAN SWEEP', `+${PAY.job} and +${PAY.score} dollars`);
      } else {
        this.game.hud.toast('ALL BEACONS FOUND', `+${PAY.job} dollars`);
      }
      this.placeBeacons(false);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'beacon-sweep' });
      this.game.hud.toast('TIME UP', `${this.found}/4 beacons found`);
    }
    this.setHud('');
  }

  private sound(file: string) {
    (this.game as any).audio?.play(`/assets/audio/kenney-interface-sounds/${file}`, { volume: 0.5, position: new THREE.Vector3(CX, GY + 2, CZ) });
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private sampleSignal() {
    const p = this.game.player.position;
    let best: Beacon | null = null, bestScore = -1;
    for (const b of this.beacons) {
      if (b.found) continue;
      const d = Math.hypot(b.x - p.x, b.z - p.z);
      if (d > 45) continue;
      const bearing = Math.atan2(-(b.x - p.x), -(b.z - p.z)); // probe sits at -z, so theta points opposite the bearing
      let diff = bearing - this.theta;
      while (diff > Math.PI) diff -= Math.PI * 2;
      while (diff < -Math.PI) diff += Math.PI * 2;
      const align = Math.max(0, Math.cos(diff));
      const s = (1 - d / 45) * (0.15 + 0.85 * align * align);
      if (s > bestScore) { bestScore = s; best = b; }
    }
    this.nearest = best;
    this.signal = best ? Math.min(1, bestScore) : 0;
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { this.setHud(''); return; }
    if (this.openHours() || this.running) this.game.frameBlips.push(this.blip);
    const p = this.game.player.position;
    const atRig = !this.game.player.vehicle && !this.game.dead && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 42;
    if (atRig && !this.running && this.openHours()) {
      (this.game as any).interact?.offer({
        id: 'beacon-sweep-start', x: CX, y: GY + 1, z: CZ, r: 4, priority: 3,
        label: `Start beacon sweep - ${PAY.petty} dollars`,
        act: () => this.start(),
      });
      this.setHud(`Rescue rig: ${PAY.petty} entry, find 4 buried beacons`);
    } else if (!this.running) {
      this.setHud('');
    }
    if (!this.running) { this.antenna.rotation.y = this.theta; return; }
    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.finish(false); return; }
    const ax = typeof this.game.input?.axis === 'function' ? this.game.input.axis('KeyA', 'KeyD') : 0;
    if (ax !== 0) this.theta += ax * 2.4 * Math.min(dt, 0.05);
    this.sigAcc += dt;
    if (this.sigAcc >= 0.1) { this.sigAcc = 0; this.sampleSignal(); }
    const hot = this.signal >= 0.7;
    const pct = Math.round(this.signal * 100);
    const bars = '▮'.repeat(Math.round(this.signal * 5)) + '▯'.repeat(5 - Math.round(this.signal * 5));
    const msg = `BEACON ${this.found}/4 ${bars} ${pct}% ${hot ? 'HOT - DIG!' : ''} ${Math.ceil(this.timeLeft)}s`;
    if (msg !== this.lastHudKey) { this.lastHudKey = msg; this.setHud(msg); }
    this.antenna.rotation.y = this.theta;
    this.antenna.position.set(p.x, GY + 0.3, p.z);
    if (this.game.player.vehicle || this.game.dead) return;
    (this.game as any).interact?.offer({
      id: 'beacon-sweep-dig', x: p.x, y: GY + 1, z: p.z, r: 3, priority: 6, hold: 1.2,
      label: hot ? `Dig - needle pegged ${pct}%` : `Dig - signal ${pct}%`,
      act: () => this.dig(),
    });
  }

  debug() {
    return { active: this.running, visible: this.group.visible, found: this.found, emptyDigs: this.emptyDigs, signal: Math.round(this.signal * 100) / 100, timeLeft: Math.max(0, Math.ceil(this.timeLeft)), open: this.openHours() };
  }

  dispose() {
    this.disposed = true;
    this.running = false;
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    for (const h of this.foundOrbs) h.remove();
    this.rigRing?.remove();
    this.probeMat.dispose();
    this.hud?.remove();
    delete (this.game as any).avalancheBeaconSweep;
  }
}

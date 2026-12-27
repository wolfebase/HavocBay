/**
 * S3700 - Downtown water main burst: the jet owns the x = 328 pavement.
 * The jet is the pump - a barrel only fills while the burst jet sweeps it, so
 * you fill on the sweep, not on the gauge. Broken main on the pavement 12 m
 * east of street x = 328 at (340, -94), a sweeping jet and 6 barrels.
 * One interact offer starts a 120-second burst. Tap to fill a barrel only
 * while the jet sweeps it for PAY.petty; a dry fill costs 10 s. Six clean
 * sweep fills bank PAY.job. One merged steel front (panel, burst pipe and
 * barrel rail), one sweeping jet, one pulsing beacon, one kerb car.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';

const CX = 340, CZ = -94;
const PIPE_X = CX - 0.8; // 339.2, west edge of the pavement
const BARREL_X = CX + 1.5; // 341.5, east of the pipe, lanes stay clear
const FRONT_X = 344.6; // steel front behind the barrels
const RAIL_X = 343.1; // barrel rail between barrels and front
const DURATION = 120;
const NEAR = 300;
const NEED = 6;
const AUTO_EVERY = 360; // 6 real minutes

function tint(geo: THREE.BufferGeometry, hex: number) {
  const c = new THREE.Color(hex);
  const n = geo.attributes.position.count;
  const arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  geo.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return geo;
}

function box(parts: THREE.BufferGeometry[], w: number, h: number, d: number, x: number, y: number, z: number, hex: number) {
  const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
  g.translate(x, y, z);
  parts.push(tint(g, hex));
}

function cyl(parts: THREE.BufferGeometry[], r: number, len: number, x: number, y: number, z: number, rx: number, ry: number, rz: number, hex: number) {
  const g = new THREE.CylinderGeometry(r, r, len, 10).toNonIndexed();
  if (rx) g.rotateX(rx);
  if (ry) g.rotateY(ry);
  if (rz) g.rotateZ(rz);
  g.translate(x, y, z);
  parts.push(tint(g, hex));
}

export class DowntownWaterMainBurst implements System {
  static anchor = { x: CX, z: CZ, r: 45 };
  private group = new THREE.Group();
  private liveGroup = new THREE.Group(); // front, beacon, pipe, barrels, jet: live only
  private dressGroup = new THREE.Group();
  private jetGroup = new THREE.Group();
  private frontMesh: THREE.Mesh | null = null;
  private beacon: THREE.Mesh | null = null;
  private beaconMat = mats.unique({ color: 0x201408, emissive: 0xffb02a, emissiveIntensity: 0.35, roughness: 0.4 });
  private car: Vehicle | null = null;
  private barrelMesh: THREE.Mesh | null = null;
  private barrelGeo: THREE.BufferGeometry | null = null;
  private ring: InstHandle;
  private puddle: InstHandle;
  private ped: CharacterModel | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip = { x: BARREL_X, z: CZ, color: '#35e0ff', size: 8 };
  private disposed = false;
  private restRingShown = false;

  private live = false;
  private timeLeft = 0;
  private liveT = 0;
  private sweepAcc = 0;
  private period = 4.2;
  private jetAngle = 0;
  private swept = new Set<number>();
  private filled: boolean[] = [false, false, false, false, false, false];
  private fillCount = 0;
  private ringIdx = -1;
  private nextAuto = 0;

  constructor(private game: Game) {
    (game as any).downtownWaterMainBurst = this;
    this.nextAuto = game.time + 60;
    this.group.name = 'downtown-water-main-burst';
    this.liveGroup.name = 'downtown-water-main-burst-live';
    this.liveGroup.visible = false;
    this.group.add(this.liveGroup);
    game.gfx.scene.add(this.group);
    this.build();
    // At rest: only the WATER sign (in build) and one ring of 1.5 m at the anchor.
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 1.5, color: 0x35e0ff, owner: this.group });
    this.puddle = inst.add('disc', { x: CX, y: 0.04, z: CZ + 4, scale: 1.8, color: 0x35b8e8, owner: this.group });
    this.ring.setVisible(true);
    this.restRingShown = true;
    this.puddle.setVisible(false);
    this.makePed();
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
  }

  private build() {
    props.add(this.group, 'neon', { x: FRONT_X - 0.4, y: 3.3, z: CZ - 0.5, rotY: -Math.PI / 2, text: 'WATER', color: 0x35e0ff });
    // Burst dressing: shown only while a burst is live, so at rest the place
    // is just the WATER sign and one ring. The steel front, pipe, barrels,
    // beacon, jet, ped and car all live in liveGroup / spawn on start().
    this.dressGroup.visible = false;
    this.group.add(this.dressGroup);
    props.add(this.dressGroup, 'lamp', { x: CX + 2.5, z: CZ + 4, color: 0xffd98a });
    props.add(this.dressGroup, 'floodlight', { x: CX + 4.5, z: CZ - 4, rotY: -Math.PI / 2, color: 0xfff2c0 });
    props.add(this.dressGroup, 'cones', { x: CX + 3, z: CZ - 5, rotY: Math.PI / 2, color: 0xd8572a });
    props.add(this.dressGroup, 'crates', { x: CX + 5, z: CZ + 3, rotY: 0.4, color: 0xd8a050 });
    props.add(this.dressGroup, 'barrier', { x: CX + 1.5, z: CZ - 4.5, rotY: Math.PI / 2, color: 0xd8572a });

    // One merged steel front: panel + amber trim + water band + barrel rail
    // + burst pipe (main, riser, flange, split end) in a single mesh.
    const pp: THREE.BufferGeometry[] = [];
    box(pp, 0.35, 2.4, 15, FRONT_X, 1.2, CZ - 0.5, 0x8a939c);
    box(pp, 0.55, 0.3, 15.4, FRONT_X, 2.55, CZ - 0.5, 0x565e66);
    box(pp, 0.12, 0.28, 15, FRONT_X - 0.24, 2.15, CZ - 0.5, 0xf0a51c);
    box(pp, 0.08, 0.7, 15, FRONT_X - 0.24, 0.9, CZ - 0.5, 0x1f7ec2);
    box(pp, 0.6, 0.25, 1.2, FRONT_X, 0.13, CZ - 7.6, 0x33393f);
    box(pp, 0.6, 0.25, 1.2, FRONT_X, 0.13, CZ + 6.6, 0x33393f);
    for (let i = 0; i <= 5; i++) box(pp, 0.16, 2.4, 0.35, FRONT_X - 0.2, 1.2, CZ - 7.5 + i * 3, 0x6b747d);
    for (let i = 0; i <= 4; i++) {
      const z = CZ - 8 + i * 4;
      box(pp, 0.18, 1.15, 0.18, RAIL_X, 0.58, z, 0x9aa2ac);
    }
    box(pp, 0.16, 0.16, 16.5, RAIL_X, 1.25, CZ, 0xd8a51c);
    box(pp, 0.12, 0.12, 16.5, RAIL_X, 0.55, CZ, 0x7a828c);
    cyl(pp, 0.32, 5.4, PIPE_X, 0.32, CZ, Math.PI / 2, 0, 0, 0x7a828c);
    cyl(pp, 0.22, 1.1, PIPE_X, 0.9, CZ - 1.4, 0, 0, 0, 0x9aa2ac);
    cyl(pp, 0.4, 0.16, PIPE_X, 0.32, CZ, 0, 0, Math.PI / 2, 0x565e66);
    box(pp, 1.0, 0.7, 1.0, PIPE_X, 0.35, CZ + 2.2, 0xb0432a);
    box(pp, 1.1, 0.14, 1.1, PIPE_X, 0.78, CZ + 2.2, 0x8a3320);
    box(pp, 0.9, 0.5, 0.8, PIPE_X, 0.25, CZ - 2.3, 0x4a5158);
    const frontGeo = mergeGeometries(pp, false);
    pp.forEach((g) => g.dispose());
    if (frontGeo) {
      this.frontMesh = new THREE.Mesh(frontGeo, mats.std({ vertexColors: true, roughness: 0.55, metalness: 0.55 }));
      this.frontMesh.castShadow = false; this.frontMesh.receiveShadow = true;
      this.frontMesh.matrixAutoUpdate = false; this.frontMesh.updateMatrix();
      this.liveGroup.add(this.frontMesh);
    }
    // Front lamp: one unique emissive material, pulsed while live.
    const beaconGeo = new THREE.CylinderGeometry(0.18, 0.24, 0.3, 10).toNonIndexed();
    this.beacon = new THREE.Mesh(beaconGeo, this.beaconMat);
    this.beacon.position.set(FRONT_X - 0.3, 2.95, CZ);
    this.beacon.castShadow = false;
    this.liveGroup.add(this.beacon);
    this.jetGroup.position.set(PIPE_X, 0.9, CZ);
    this.liveGroup.add(this.jetGroup);
    this.rebuildJet();
    this.rebuildBarrels();
  }

  private spawnCar() {
    try {
      const kind = 'sedan' in VEHICLE_SPECS ? 'sedan' : 'sports';
      const v = this.game.spawnVehicle(kind, new THREE.Vector3(335.75, 0.9, -112), 0, 0xd8872a);
      v.input.handbrake = true;
      this.car = v;
    } catch { /* kerb car is dressing only */ }
  }

  private removeCar() {
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) { try { this.game.removeVehicle(this.car); } catch { /* already gone */ } }
    this.car = null;
  }

  private makePed() {
    try {
      const m = new CharacterModel(MODELS.man);
      m.applyLook(randomLook('worker', false, () => 0.53));
      m.object.position.set(CX + 2.8, 0, CZ + 0.4);
      m.object.rotation.y = -Math.PI / 2;
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.liveGroup.add(m.object);
      this.ped = m;
    } catch { /* ped is dressing only */ }
  }

  /** Sweeping jet: one merged mesh (cone, core and droplets) along local -z, up-tilted. */
  private rebuildJet() {
    const parts: THREE.BufferGeometry[] = [];
    const jet = new THREE.CylinderGeometry(0.09, 0.55, 7.8, 10).toNonIndexed();
    jet.rotateX(-Math.PI / 2 + 0.38);
    jet.translate(0, 1.35, -3.7);
    parts.push(tint(jet, 0x5fd4ff));
    const core = new THREE.CylinderGeometry(0.05, 0.22, 6.5, 8).toNonIndexed();
    core.rotateX(-Math.PI / 2 + 0.38);
    core.translate(0, 1.15, -3.2);
    parts.push(tint(core, 0xd8f4ff));
    for (let i = 0; i < 10; i++) {
      const d = 1.2 + i * 0.7;
      const s = new THREE.SphereGeometry(0.11 + (i % 3) * 0.035, 8, 6).toNonIndexed();
      s.translate((i % 2 ? -1 : 1) * 0.16 * (i % 3), 0.45 + d * 0.42, -d);
      parts.push(tint(s, 0x9fe8ff));
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.3, transparent: true, opacity: 0.85 }));
    mesh.castShadow = false;
    mesh.visible = false;
    mesh.name = 'burst-jet';
    this.jetGroup.add(mesh);
  }

  private rebuildBarrels() {
    if (this.barrelMesh) { this.liveGroup.remove(this.barrelMesh); this.barrelMesh = null; }
    if (this.barrelGeo) { this.barrelGeo.dispose(); this.barrelGeo = null; }
    const parts: THREE.BufferGeometry[] = [];
    for (let i = 0; i < NEED; i++) {
      const z = CZ - 7.5 + i * 3;
      const full = this.filled[i];
      const body = new THREE.CylinderGeometry(0.46, 0.46, 1.05, 12).toNonIndexed();
      body.translate(BARREL_X, 0.53, z);
      parts.push(tint(body, full ? 0x1f7ec2 : 0xc8432a));
      const top = new THREE.CylinderGeometry(0.47, 0.47, 0.08, 12).toNonIndexed();
      top.translate(BARREL_X, full ? 1.08 : 1.02, z);
      parts.push(tint(top, full ? 0x9fe0ff : 0x8a2f1c));
      const band = new THREE.CylinderGeometry(0.48, 0.48, 0.12, 12).toNonIndexed();
      band.translate(BARREL_X, 0.55, z);
      parts.push(tint(band, full ? 0x35e0ff : 0xf0b01c));
      const foot = new THREE.CylinderGeometry(0.5, 0.5, 0.1, 12).toNonIndexed();
      foot.translate(BARREL_X, 0.05, z);
      parts.push(tint(foot, 0x33393f));
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.barrelGeo = geo;
    this.barrelMesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.6, metalness: 0.35 }));
    this.barrelMesh.castShadow = false; this.barrelMesh.receiveShadow = true;
    this.liveGroup.add(this.barrelMesh);
  }

  start() {
    if (this.live || this.disposed) return;
    this.live = true;
    this.timeLeft = DURATION;
    this.liveGroup.visible = true;
    this.spawnCar();
    this.dressGroup.visible = true;
    this.restRingShown = false;
    this.liveT = 0;
    this.sweepAcc = 0;
    this.period = (this.game as any).weather?.raining === true ? 3.2 : 4.2;
    this.filled = [false, false, false, false, false, false];
    this.fillCount = 0;
    this.swept.clear();
    this.ringIdx = -1;
    this.jetGroup.visible = true;
    for (const m of this.jetGroup.children) m.visible = true;
    this.rebuildBarrels();
    this.game.bus.emit('mission', { kind: 'start', id: 'downtown-water-main-burst', text: 'Fill barrels on the jet sweep' });
    this.game.hud.toast('WATER MAIN BURST', 'Fill a barrel only while the jet sweeps it');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.45, position: new THREE.Vector3(CX, 1, CZ) });
  }

  stop() {
    if (!this.live) return;
    this.live = false;
    this.liveGroup.visible = false;
    this.removeCar();
    this.dressGroup.visible = false;
    this.beaconMat.emissiveIntensity = 0.35;
    this.jetGroup.visible = false;
    this.ring.set(CX, 0.06, CZ, 1.5);
    this.ring.setVisible(true);
    this.restRingShown = true;
    this.swept.clear();
    this.filled = [false, false, false, false, false, false];
    this.fillCount = 0;
    this.ringIdx = -1;
    this.rebuildBarrels();
    this.setHud('');
    this.nextAuto = this.game.time + AUTO_EVERY;
  }

  busy(): boolean { return this.live; }

  debug() {
    return { active: this.live, visible: this.group.visible, swept: [...this.swept], filled: this.fillCount, timeLeft: +this.timeLeft.toFixed(1), period: this.period };
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  /** 10 Hz: which unfilled barrels lie within 1.4 m of the jet ray. */
  private sweepCheck() {
    this.swept.clear();
    const dx = Math.sin(this.jetAngle), dz = -Math.cos(this.jetAngle);
    for (let i = 0; i < NEED; i++) {
      if (this.filled[i]) continue;
      const bx = BARREL_X - PIPE_X, bz = CZ - 7.5 + i * 3 - CZ;
      const along = bx * dx + bz * dz;
      if (along <= 0 || along > 8.6) continue;
      const perp = Math.abs(bx * dz - bz * dx);
      if (perp < 1.25) this.swept.add(i);
    }
    if (this.swept.size && this.ringIdx !== Math.min(...this.swept)) {
      this.ringIdx = Math.min(...this.swept);
      this.ring.set(BARREL_X, 0.06, CZ - 7.5 + this.ringIdx * 3, 1.6);
      this.ring.setColor(0x35e0ff);
      this.ring.setVisible(true);
    } else if (!this.swept.size) {
      this.ringIdx = -1;
      this.ring.setVisible(false);
    }
    this.puddle.set(PIPE_X + dx * 7.5, 0.04, CZ + dz * 7.5, 1.8);
  }

  private fillBarrel(idx: number) {
    if (!this.live || this.disposed || idx < 0 || idx >= NEED || this.filled[idx]) return;
    if (this.swept.has(idx)) {
      this.filled[idx] = true;
      this.fillCount++;
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'sweep fill' });
      this.game.hud.toast(`SWEEP FILL ${this.fillCount}/${NEED}`, `+${PAY.petty} dollars - caught the jet`);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/drop_002.ogg', { volume: 0.5, position: new THREE.Vector3(BARREL_X, 1, CZ - 7.5 + idx * 3) });
      this.rebuildBarrels();
      this.sweepCheck();
      if (this.fillCount >= NEED) {
        this.game.bus.emit('cash', { amount: PAY.job, reason: 'burst banked' });
        this.game.bus.emit('mission', { kind: 'pass', id: 'downtown-water-main-burst' });
        this.game.hud.toast('BURST BANKED', `+${PAY.job} dollars - all six on the sweep`);
        this.stop();
      }
    } else {
      this.timeLeft = Math.max(0, this.timeLeft - 10);
      this.game.hud.toast('DRY FILL', '-10 seconds - wait for the jet to sweep this barrel');
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.45, position: new THREE.Vector3(BARREL_X, 1, CZ - 7.5 + idx * 3) });
      if (this.timeLeft <= 0) {
        this.game.bus.emit('mission', { kind: 'fail', id: 'downtown-water-main-burst' });
        this.game.hud.toast('PIPE SEALED', 'Out of time - next burst in 6 minutes');
        this.stop();
      }
    }
  }

  update(dt: number) {
    if (this.disposed) return;
    if (!this.live && this.game.time >= this.nextAuto) this.start();
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    if (dx * dx + dz * dz > NEAR * NEAR) { this.group.visible = false; return; }
    this.group.visible = true;
    if (!this.hud) {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#aef4ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      this.hud.style.display = 'none';
      this.game.hud.region('bc').appendChild(this.hud);
    }
    if (this.live && this.ped && dx * dx + dz * dz < 14400) this.ped.update(dt);
    if (!this.live) {
      if (!this.restRingShown) {
        this.ring.set(CX, 0.06, CZ, 1.5);
        this.ring.setVisible(true);
        this.restRingShown = true;
      }
      this.puddle.setVisible(false);
      const p = this.game.player.position;
      if (!this.game.player.vehicle && !this.game.dead && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 36) {
        (this.game as any).interact?.offer({
          id: 'downtown-water-main-join', x: CX, y: 1, z: CZ, r: 6, priority: 4,
          label: `Start the 120 s burst - fill ${NEED} barrels on the sweep`,
          act: () => this.start(),
        });
      }
      return;
    }
    this.puddle.setVisible(true);
    this.timeLeft -= dt;
    if (this.timeLeft <= 0) {
      this.game.bus.emit('mission', { kind: 'fail', id: 'downtown-water-main-burst' });
      this.game.hud.toast('PIPE SEALED', 'Out of time - next burst in 6 minutes');
      this.stop();
      return;
    }
    this.liveT += dt;
    this.beaconMat.emissiveIntensity = 1.2 + Math.sin(this.liveT * 6) * 0.9;
    this.jetAngle = Math.sin((this.liveT % this.period) / this.period * Math.PI * 2) * 1.25;
    this.jetGroup.rotation.y = this.jetAngle;
    this.sweepAcc += dt;
    if (this.sweepAcc >= 0.1) { this.sweepAcc = 0; this.sweepCheck(); }
    this.setHud(`WATER BURST ${this.fillCount}/${NEED} on the sweep - ${this.swept.size ? 'JET HERE - fill now!' : 'watch the jet'} - ${Math.ceil(this.timeLeft)} s`);
    if (this.game.frameBlips && dx * dx + dz * dz < 90000) this.game.frameBlips.push(this.blip);
    const p = this.game.player.position;
    if (!this.game.player.vehicle && !this.game.dead) {
      let best = -1, bestD = 12.25;
      for (let i = 0; i < NEED; i++) {
        if (this.filled[i]) continue;
        const d = (p.x - BARREL_X) ** 2 + (p.z - (CZ - 7.5 + i * 3)) ** 2;
        if (d < bestD) { bestD = d; best = i; }
      }
      if (best >= 0) {
        (this.game as any).interact?.offer({
          id: 'downtown-water-main-fill', x: BARREL_X, y: 1, z: CZ - 7.5 + best * 3, r: 3.5, priority: 5,
          label: this.swept.has(best) ? `FILL ON THE SWEEP - ${this.fillCount}/${NEED}` : `DRY BARREL - wait for the jet (${this.fillCount}/${NEED})`,
          act: () => this.fillBarrel(best),
        });
      }
    }
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.live = false;
    this.setHud('');
    this.hud?.remove(); this.hud = null;
    this.ring.remove();
    this.puddle.remove();
    this.removeCar();
    if (this.frontMesh) this.frontMesh.geometry.dispose();
    if (this.beacon) this.beacon.geometry.dispose();
    this.beaconMat.dispose();
    if (this.barrelGeo) this.barrelGeo.dispose();
    for (const m of this.jetGroup.children) (m as THREE.Mesh).geometry?.dispose();
    this.game.gfx.scene.remove(this.group);
    delete (this.game as any).downtownWaterMainBurst;
  }
}

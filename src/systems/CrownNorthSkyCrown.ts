/**
 * S4240 - The Crown North Sky Crown, ring rebuild. The ring is the drop:
 * a sky ring on a mast closes and reopens on a 6 s cycle and the gold
 * crown drops inside it, so you wait for the ring, not a timer. Stone
 * sky-crown front facing east with CROWN neon, a parked car at the kerb
 * north of street z = -492 at (-352, -480), ground y 0. Entry PAY.petty,
 * 150-second drop, a catch while the ring closes pays PAY.petty, 6 clean
 * catches pay PAY.job, an open-ring catch costs 10 s, and a catch that
 * spills into a lane adds 10 heat.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { mats } from '../render/Mats';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';

const CX = -352, CZ = -480;
const NEAR = 300, GOAL = 6, DUR = 150;
const CYCLE = 6, CLOSE_T = 3, R_MAX = 3, R_MIN = 1.15, RING_Y = 3.6, RING_X = CX + 1.2;
const CAR_X = -360, CAR_Z = -484.5;
const LANE_Z = -484;

function coloured(geo: THREE.BufferGeometry, color: number): THREE.BufferGeometry {
  const c = new THREE.Color(color);
  const n = geo.attributes.position.count;
  const a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  geo.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return geo;
}

export class CrownNorthSkyCrown implements System {
  static anchor = { x: CX, z: CZ, r: 50 };
  private group = new THREE.Group();
  private ownGeos: THREE.BufferGeometry[] = [];
  private hullMat = mats.std({ vertexColors: true, roughness: 0.65, metalness: 0.4 });
  private crownMat = mats.unique({ color: 0xffc93c, roughness: 0.25, metalness: 0.95, emissive: 0xff9d00, emissiveIntensity: 0.35 });
  private lampMat = mats.unique({ color: 0x332200, roughness: 0.4, metalness: 0.3, emissive: 0xffc93c, emissiveIntensity: 0.7 });
  private ringMat = mats.unique({ color: 0x1f9d55, roughness: 0.35, metalness: 0.7, emissive: 0x1f9d55, emissiveIntensity: 0.55 });
  private ring = new THREE.Mesh(new THREE.TorusGeometry(1, 0.06, 8, 32), this.ringMat);
  private crown = new THREE.Group();
  private ringRadius = R_MAX;
  private closing = false;
  private ped: CharacterModel | null = null;
  private car: Vehicle | null = null;
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 8 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private left = DUR;
  private clean = 0;
  private faults = 0;
  private lastVisible: boolean | null = null;
  private lastRingR = NaN;
  private lastCrownY = NaN;

  constructor(private game: Game) {
    (game as any).crownNorthSkyCrown = this;
    this.group.name = 'crown-north-sky-crown';
    game.gfx.scene.add(this.group);
    this.buildGantry();
    this.buildRingAndCrown();
    this.buildLamp();
    this.buildDressing();
    this.spawnPed();
    this.spawnCar();
    if (game.hud?.region) {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      game.hud.region('bc').appendChild(this.hud);
    }
    game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.end(false, 'You went down mid-swing'); });
    const phone = (game as any).phone;
    if (phone && typeof phone.registerApp === 'function') phone.registerApp({
      key: 'skycrown', name: 'SKY CROWN', glyph: 'K', bg: '#b8860b',
      rows: () => [
        { t: 'Sky Crown gate', s: this.active ? `${this.clean}/${GOAL} clean - ${Math.ceil(this.left)}s left` : `${PAY.petty} dollars entry, 6 ring catches pays ${PAY.job} dollars`, act: () => { if (!this.active) this.start(); } },
      ],
    });
  }

  busy(): boolean { return this.active; }
  stop() { if (this.active) this.end(false, 'Drop called off'); }
  cancel() { this.stop(); }
  abort() { this.stop(); }

  start() {
    if (this.active || this.disposed || this.game.dead) return;
    if (!charge(this.game, PAY.petty, 'sky crown entry')) { this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars to catch the crown`); return; }
    this.active = true;
    this.left = DUR; this.clean = 0; this.faults = 0;
    this.game.bus.emit('mission', { kind: 'start', id: 'crown-north-sky-crown', text: `Catch the crown ${GOAL} times while the ring closes` });
    this.game.hud.toast('SKY CROWN LIVE', `Catch only while the ring closes - ${GOAL} clean pays ${PAY.job} dollars`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
  }

  private buildGantry() {
    const parts: THREE.BufferGeometry[] = [];
    const put = (geo: THREE.BufferGeometry, color: number, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0) => {
      geo.rotateX(rx); geo.rotateY(ry); geo.rotateZ(rz);
      parts.push(coloured(geo.toNonIndexed(), color).translate(x, y, z));
    };
    // Stone sky front facing east (+x, toward the show spot): two pilasters,
    // a stone panel, green and gold trim and a top beam.
    for (const sz of [-1, 1]) {
      put(new THREE.BoxGeometry(1.4, 0.4, 1.4), 0x8d8578, RING_X, 0.2, CZ + sz * 4.5);
      put(new THREE.BoxGeometry(0.6, 5.6, 0.6), 0x8d8578, RING_X, 2.8, CZ + sz * 4.5);
      put(new THREE.BoxGeometry(0.4, 0.4, 0.4), 0xd4a017, RING_X, 5.45, CZ + sz * 4.5);
      put(new THREE.BoxGeometry(0.3, 4.4, 0.3), 0x35577a, RING_X + 0.55, 2.2, CZ + sz * 4.5, 0.22, 0, 0);
      put(new THREE.BoxGeometry(0.3, 4.4, 0.3), 0x35577a, RING_X - 0.55, 2.2, CZ + sz * 4.5, -0.22, 0, 0);
    }
    put(new THREE.BoxGeometry(0.25, 1.6, 9.4), 0x8d8578, RING_X, 0.8, CZ);
    put(new THREE.BoxGeometry(0.12, 0.16, 9.4), 0x1f7a4d, RING_X + 0.18, 1.58, CZ);
    put(new THREE.BoxGeometry(0.12, 0.12, 9.4), 0xffc93c, RING_X + 0.18, 1.38, CZ);
    put(new THREE.BoxGeometry(0.6, 0.55, 10.2), 0x2b4d6e, RING_X, 5.6, CZ);
    put(new THREE.BoxGeometry(0.18, 0.18, 10.2), 0xffc93c, RING_X, 5.94, CZ);
    // Mast: a tall pole at the front centre, arm out to the ring hub.
    put(new THREE.BoxGeometry(1.2, 0.4, 1.2), 0x8d8578, RING_X, 0.2, CZ);
    put(new THREE.BoxGeometry(0.45, 6.4, 0.45), 0x2b4d6e, RING_X, 3.2, CZ);
    put(new THREE.BoxGeometry(0.3, 0.3, 1.6), 0xd4a017, RING_X, RING_Y + 0.7, CZ);
    put(new THREE.BoxGeometry(0.7, 0.5, 0.7), 0x333a44, RING_X, RING_Y + 0.45, CZ);
    put(new THREE.CylinderGeometry(0.12, 0.12, 1.1, 10), 0xd4a017, RING_X, RING_Y + 0.45, CZ, Math.PI / 2, 0, 0);
    const merged = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!merged) return;
    this.ownGeos.push(merged);
    const mesh = new THREE.Mesh(merged, this.hullMat);
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    mesh.userData.noBatch = true;
    this.group.add(mesh);
  }

  private buildRingAndCrown() {
    // The sky ring: a torus facing east on the mast hub, scaled in update().
    this.ring.rotation.y = Math.PI / 2;
    this.ring.position.set(RING_X, RING_Y, CZ);
    this.ring.castShadow = false;
    this.ring.userData.noBatch = true;
    this.ring.scale.setScalar(R_MAX);
    this.group.add(this.ring);
    // The crown hangs from the ring centre on a short cable and drops as
    // the ring closes. One merged gold mesh.
    const parts: THREE.BufferGeometry[] = [];
    const cable = new THREE.CylinderGeometry(0.04, 0.04, 0.6, 8);
    cable.translate(0, -0.3, 0);
    parts.push(cable.toNonIndexed());
    const band = new THREE.CylinderGeometry(0.42, 0.48, 0.34, 14);
    band.translate(0, -0.8, 0);
    parts.push(band.toNonIndexed());
    for (let i = 0; i < 4; i++) {
      const a = (i / 4) * Math.PI * 2 + Math.PI / 4;
      const spike = new THREE.ConeGeometry(0.11, 0.5, 8);
      spike.translate(Math.cos(a) * 0.4, -0.42, Math.sin(a) * 0.4);
      parts.push(spike.toNonIndexed());
      const orb = new THREE.SphereGeometry(0.09, 8, 6);
      orb.translate(Math.cos(a) * 0.4, -0.14, Math.sin(a) * 0.4);
      parts.push(orb.toNonIndexed());
    }
    const gem = new THREE.OctahedronGeometry(0.16);
    gem.scale(1, 1.3, 1); gem.translate(0, -0.85, 0);
    parts.push(gem.toNonIndexed());
    const merged = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (merged) {
      this.ownGeos.push(merged);
      const mesh = new THREE.Mesh(merged, this.crownMat);
      mesh.castShadow = false; mesh.userData.noBatch = true;
      this.crown.add(mesh);
    }
    this.crown.position.set(RING_X, 3.0, CZ);
    this.group.add(this.crown);
  }

  private buildLamp() {
    const geo = new THREE.BoxGeometry(0.9, 0.35, 0.18);
    this.ownGeos.push(geo);
    const lamp = new THREE.Mesh(geo, this.lampMat);
    lamp.position.set(RING_X + 0.35, 5.1, CZ + 2.0);
    lamp.castShadow = false;
    lamp.userData.noBatch = true;
    this.group.add(lamp);
  }

  private buildDressing() {
    props.add(this.group, 'neon', { x: RING_X + 0.4, y: 4.4, z: CZ, rotY: Math.PI / 2, text: 'CROWN', color: 0xffd23f });
    props.add(this.group, 'lamp', { x: CX + 5, z: CZ + 3.5 });
    props.add(this.group, 'floodlight', { x: CX - 5, z: CZ + 3.5, rotY: Math.PI / 2 });
    props.add(this.group, 'stall', { x: CX + 7, z: CZ + 2.4, rotY: -Math.PI / 2, text: 'CROWN', color: 0x1f7a4d });
    props.add(this.group, 'cones', { x: CX + 3, z: CZ + 4.2, rotY: Math.PI / 2 });
    props.add(this.group, 'barrier', { x: CX - 3, z: CZ + 4.2, rotY: Math.PI / 2 });
  }

  private spawnPed() {
    try {
      const m = new CharacterModel(MODELS.man);
      m.applyLook(randomLook('worker', false, () => 0.41));
      m.object.position.set(RING_X + 1.5, 0, CZ + 1.2);
      m.object.rotation.y = -Math.PI / 2;
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.group.add(m.object);
      this.ped = m;
    } catch { this.ped = null; }
  }

  private spawnCar() {
    try {
      const v = this.game.spawnVehicle('sedan', new THREE.Vector3(CAR_X, 0.9, CAR_Z), Math.PI / 2, 0xb8860b);
      v.input.handbrake = true;
      this.car = v;
    } catch { this.car = null; }
  }

  /** Ring catch: pays only while the ring is closing. A catch spilled into
   *  the lane (on foot south of the kerb, or in a car) adds 10 heat. */
  private catch() {
    if (!this.active || this.disposed) return;
    const p = this.game.player.position;
    const spill = !!this.game.player.vehicle || p.z < LANE_Z;
    if (spill) {
      try { this.game.wanted.addHeat(10); } catch { /* heat optional */ }
    }
    if (this.closing) {
      this.clean++;
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'sky crown ring catch' });
      (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/impactBell_heavy_002.ogg', { volume: 0.8, position: new THREE.Vector3(CX, 1, CZ) });
      this.game.hud.toast(spill ? `CLEAN CATCH ${this.clean}/${GOAL} - SPILLED INTO THE LANE` : `CLEAN CATCH ${this.clean}/${GOAL}`, spill ? 'Ring closing - +10 heat for the lane spill' : `Ring closing - +${PAY.petty} dollars`);
      if (this.clean >= GOAL) this.end(true, `${GOAL} clean catches on the closing ring`);
    } else {
      this.faults++;
      this.left = Math.max(0, this.left - 10);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
      this.game.hud.toast('RING OPEN!', spill ? 'Catch while the ring closes -10 s, +10 heat for the lane spill' : 'Catch only while the ring closes -10 s');
      if (this.left <= 0) this.end(false, 'The drop window closed');
    }
  }

  private end(won: boolean, why: string) {
    if (!this.active) return;
    this.active = false;
    this.setHud('');
    if (won) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'sky crown banked' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'crown-north-sky-crown', text: 'Sky Crown banked' });
      this.game.hud.toast('SKY CROWN BANKED!', `${why} - +${PAY.job} dollars`);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/drop_002.ogg', { volume: 0.6, position: new THREE.Vector3(CX, 1, CZ) });
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'crown-north-sky-crown', text: why });
      this.game.hud.toast('DROP OVER', why);
    }
  }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const distSq = dx * dx + dz * dz;
    if (distSq > NEAR * NEAR) {
      if (this.lastVisible !== false) { this.lastVisible = false; this.group.visible = false; }
      if (this.active) this.setHud(`SKY CROWN ${this.clean}/${GOAL} - ${Math.ceil(this.left)}s`);
      return;
    }
    if (this.lastVisible !== true) { this.lastVisible = true; this.group.visible = true; }
    const d = Math.min(dt, 0.05);
    // Ring cycle from game.time (real seconds, monotonic): 3 s closing
    // (3 m to 1.15 m), then 3 s reopening. The crown drops as it closes.
    const cyc = this.game.time % CYCLE;
    this.closing = cyc < CLOSE_T;
    const f = this.closing ? cyc / CLOSE_T : 1 - (cyc - CLOSE_T) / (CYCLE - CLOSE_T);
    this.ringRadius = R_MAX + (R_MIN - R_MAX) * f;
    if (Math.abs(this.lastRingR - this.ringRadius) > 0.01) {
      this.lastRingR = this.ringRadius;
      this.ring.scale.setScalar(this.ringRadius);
      const cy = 3.0 - (R_MAX - this.ringRadius) * 0.45;
      if (Math.abs(this.lastCrownY - cy) > 0.01) { this.lastCrownY = cy; this.crown.position.y = cy; }
    }
    const breathe = 0.6 + 0.4 * Math.sin(this.game.time * 3);
    if (Math.abs(this.lampMat.emissiveIntensity - breathe) > 0.02) this.lampMat.emissiveIntensity = breathe;
    if (distSq < 120 * 120) this.ped?.update(dt);
    if (this.active) {
      this.left -= d;
      if (this.left <= 0) { this.end(false, 'The drop window closed'); return; }
    }
    const p = this.game.player.position;
    const nearGate = (p.x - (RING_X + 1.5)) ** 2 + (p.z - (CZ + 1.2)) ** 2 < 36 && !this.game.player.vehicle && !this.game.dead;
    if (!this.active) {
      if (nearGate) {
        (this.game as any).interact?.offer({
          id: 'crown-north-sky-crown-start', x: RING_X + 1.5, y: 1.2, z: CZ + 1.2, r: 6, priority: 4,
          label: `Catch the sky crown - ${PAY.petty} dollars, ${GOAL} clean catches pays ${PAY.job} dollars`,
          act: () => this.start(),
        });
        this.setHud('SKY CROWN - tap the prompt to catch');
      } else this.setHud('');
      return;
    }
    // Catch offer is on foot only: driving into the catch is a lane spill,
    // which the catch itself flags, so let the offer appear in a car too
    // when close, but keep the idle gate on foot. Use a wider check here.
    const nearCatch = (p.x - (RING_X + 1.5)) ** 2 + (p.z - (CZ + 1.2)) ** 2 < 36 && !this.game.dead;
    if (nearCatch) {
      (this.game as any).interact?.offer({
        id: 'crown-north-sky-crown-catch', x: RING_X + 1.5, y: 1.2, z: CZ + 1.2, r: 6, priority: 4,
        label: this.closing ? `Catch the crown ${this.clean + 1}/${GOAL} - RING CLOSING` : `Wait for the ring - ${this.clean}/${GOAL} clean`,
        act: () => this.catch(),
      });
      this.game.frameBlips.push(this.blip);
    }
    this.setHud(`CROWN ${this.clean}/${GOAL} - ${Math.ceil(this.left)}s - ${this.closing ? 'ring closing - catch!' : 'ring open - wait'}`);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  debug() {
    return { active: this.active, visible: this.group.visible, clean: this.clean, faults: this.faults, left: Math.ceil(this.left), closing: this.closing, ringRadius: Number(this.ringRadius.toFixed(2)) };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) {
      try { this.game.removeVehicle(this.car); } catch { /* already gone */ }
    }
    this.car = null;
    if (this.ped) { this.group.remove(this.ped.object); this.ped = null; }
    this.game.gfx.scene.remove(this.group);
    this.ring.geometry.dispose();
    for (const g of this.ownGeos) g.dispose();
    this.crownMat.dispose();
    this.lampMat.dispose();
    this.ringMat.dispose();
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).crownNorthSkyCrown;
  }
}

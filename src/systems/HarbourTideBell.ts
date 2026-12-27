/**
 * S3565 - The Harbour Tide Bell. The tide is the bell: a swell lifts the
 * brass bell on its arm, and only a ring held while it is lifted sings.
 * Ring 6 times on the swell in 3 minutes: each swell ring banks PAY.petty,
 * six pay PAY.gig and clear 25 heat. A flat-water ring costs 10 seconds.
 * South field at (-630, 480), dry ground, water at z 515 / x -645.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { mats } from '../render/Mats';
import { inst } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';

const CX = -630, CZ = 480;
const NEAR = 300, TOTAL_S = 180, RINGS = 6, PERIOD = 11, HOLD_S = 1;
const CAR_X = -624, CAR_Z = 492;
const BELL_Y = 8.2;

function coloured(geo: THREE.BufferGeometry, color: number): THREE.BufferGeometry {
  const c = new THREE.Color(color);
  const n = geo.attributes.position.count;
  const a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  geo.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return geo;
}

export class HarbourTideBell implements System {
  static anchor = { x: CX, z: CZ, r: 50 };
  private group = new THREE.Group();
  private ownGeos: THREE.BufferGeometry[] = [];
  private hullMat = mats.std({ vertexColors: true, roughness: 0.65, metalness: 0.35 });
  private bellMat = mats.unique({ color: 0x8a6a1f, roughness: 0.35, metalness: 0.85, emissive: 0xffb13c, emissiveIntensity: 0.15 });
  private bellPivot = new THREE.Group();
  private bellMesh!: THREE.Mesh;
  private ring!: ReturnType<typeof inst.add>;
  private ped: CharacterModel | null = null;
  private car: Vehicle | null = null;
  private blip: Blip = { x: CX, z: CZ, color: '#ffb13c', size: 8 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private left = TOTAL_S;
  private rings = 0;
  private lifting = false;
  private swellLevel = 0;
  private swellAcc = 0;
  private swing = 0;
  private swingV = 0;
  private lastVisible: boolean | null = null;
  private lastEmissive = NaN;
  private lastRingVis: boolean | null = null;

  constructor(private game: Game) {
    (game as any).harbourTideBell = this;
    this.group.name = 'harbour-tide-bell';
    game.gfx.scene.add(this.group);
    this.buildTower();
    this.buildBell();
    this.buildDressing();
    this.ring = inst.add('ring', { x: CX + 2, y: 0.06, z: CZ, scale: 3, color: 0xffb13c, owner: this.group });
    this.spawnPed();
    this.spawnCar();
    if (game.hud?.region) {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      game.hud.region('bc').appendChild(this.hud);
    }
    game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.end(false, 'You went down mid-ring'); });
  }

  busy(): boolean { return this.active; }
  stop() { if (this.active) this.end(false, 'Ringing called off'); }

  start() {
    if (this.active || this.disposed || this.game.dead) return;
    if (!charge(this.game, PAY.petty, 'tide bell ringing')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars needed to start ringing`);
      return;
    }
    this.active = true;
    this.left = TOTAL_S; this.rings = 0; this.swellAcc = 0;
    this.game.bus.emit('mission', { kind: 'start', id: 'harbour-tide-bell', text: `Ring ${RINGS} times on the swell` });
    this.game.hud.toast('TIDE BELL LIVE', `Ring ${RINGS} times while the swell lifts the bell - ${TOTAL_S} s`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
  }

  private wind(): number { return (this.game as any).weather?.cur?.wind ?? 0.15; }

  /** Swell is lifting while the phase sits in the first lift seconds of each period. */
  private computeSwell() {
    const liftDur = 3.2 + Math.min(1, this.wind()) * 1.2;
    const phase = ((this.game.time % PERIOD) + PERIOD) % PERIOD;
    this.lifting = phase < liftDur;
    this.swellLevel = this.lifting ? Math.sin((phase / liftDur) * Math.PI) : Math.max(0, 1 - phase / PERIOD) * 0.15;
  }

  private buildTower() {
    const parts: THREE.BufferGeometry[] = [];
    const put = (geo: THREE.BufferGeometry, color: number, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0) => {
      geo.rotateX(rx); geo.rotateY(ry); geo.rotateZ(rz);
      parts.push(coloured(geo.toNonIndexed(), color).translate(x, y, z));
    };
    // Dry stone foot and quay-side plinth.
    put(new THREE.BoxGeometry(3.4, 0.5, 3.4), 0x6a6f75, CX, 0.25, CZ);
    put(new THREE.BoxGeometry(2.8, 0.3, 2.8), 0x494e55, CX, 0.62, CZ);
    // Four rust-and-teal legs, splayed slightly.
    const leg = (x: number, z: number) => {
      put(new THREE.BoxGeometry(0.42, 7.4, 0.42), 0x2f8f86, CX + x, 4.3, CZ + z, 0, 0, x * 0.02);
    };
    leg(-1.1, -1.1); leg(1.1, -1.1); leg(-1.1, 1.1); leg(1.1, 1.1);
    // Cross braces on all four faces.
    put(new THREE.BoxGeometry(2.5, 0.18, 0.18), 0xb8542a, CX, 2.6, CZ - 1.18, 0, 0, 0.5);
    put(new THREE.BoxGeometry(2.5, 0.18, 0.18), 0xb8542a, CX, 2.6, CZ - 1.18, 0, 0, -0.5);
    put(new THREE.BoxGeometry(2.5, 0.18, 0.18), 0xb8542a, CX, 2.6, CZ + 1.18, 0, 0, 0.5);
    put(new THREE.BoxGeometry(2.5, 0.18, 0.18), 0xb8542a, CX, 2.6, CZ + 1.18, 0, 0, -0.5);
    put(new THREE.BoxGeometry(0.18, 0.18, 2.5), 0x2f8f86, CX - 1.18, 5.6, CZ, 0, 0, 0.5);
    put(new THREE.BoxGeometry(0.18, 0.18, 2.5), 0x2f8f86, CX - 1.18, 5.6, CZ, 0, 0, -0.5);
    put(new THREE.BoxGeometry(0.18, 0.18, 2.5), 0x2f8f86, CX + 1.18, 5.6, CZ, 0, 0, 0.5);
    put(new THREE.BoxGeometry(0.18, 0.18, 2.5), 0x2f8f86, CX + 1.18, 5.6, CZ, 0, 0, -0.5);
    // Top frame, beam the bell pivots on, and the roof.
    put(new THREE.BoxGeometry(2.9, 0.35, 2.9), 0x8a4a24, CX, 8.0, CZ);
    put(new THREE.BoxGeometry(0.3, 0.3, 3.0), 0x3a3f45, CX, BELL_Y, CZ);
    put(new THREE.ConeGeometry(2.3, 1.4, 4), 0xb8542a, CX, 8.85, CZ, 0, Math.PI / 4);
    put(new THREE.BoxGeometry(0.24, 0.7, 0.24), 0xffb13c, CX, 9.45, CZ);
    // Rope from the beam down to the ringer's hand.
    put(new THREE.CylinderGeometry(0.045, 0.045, 6.4, 6), 0xd8c9a0, CX + 1.35, 5.0, CZ);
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

  private buildBell() {
    this.bellPivot.position.set(CX, BELL_Y, CZ);
    const armGeo = coloured(new THREE.BoxGeometry(2.4, 0.18, 0.18).toNonIndexed(), 0x3a3f45);
    this.ownGeos.push(armGeo);
    const arm = new THREE.Mesh(armGeo, this.hullMat);
    arm.castShadow = false; arm.userData.noBatch = true;
    this.bellPivot.add(arm);
    const bellGeo = new THREE.CylinderGeometry(0.28, 0.62, 0.95, 14);
    this.ownGeos.push(bellGeo);
    this.bellMesh = new THREE.Mesh(bellGeo, this.bellMat);
    this.bellMesh.position.set(1.15, -0.55, 0);
    this.bellMesh.castShadow = false; this.bellMesh.userData.noBatch = true;
    this.bellPivot.add(this.bellMesh);
    this.group.add(this.bellPivot);
  }

  private buildDressing() {
    props.add(this.group, 'neon', { x: CX + 1.7, y: 4.4, z: CZ, rotY: Math.PI / 2, text: 'BELL', color: 0xffb13c });
    props.add(this.group, 'lamp', { x: CX + 4, z: CZ + 5 });
    props.add(this.group, 'floodlight', { x: CX - 4, z: CZ + 8, rotY: Math.PI });
    props.add(this.group, 'crates', { x: CX - 4, z: CZ - 8, rotY: 0.3 });
    props.add(this.group, 'bench', { x: CX + 4, z: CZ - 8, rotY: -Math.PI / 2 });
    props.add(this.group, 'barrels', { x: CX - 5, z: CZ + 4, rotY: 0.2 });
  }

  private spawnPed() {
    try {
      const m = new CharacterModel(MODELS.man);
      m.applyLook(randomLook('worker', false, () => 0.3));
      m.object.position.set(CX + 2.1, 0, CZ);
      m.object.rotation.y = Math.PI / 2;
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.group.add(m.object);
      this.ped = m;
    } catch { this.ped = null; }
  }

  private spawnCar() {
    try {
      const v = this.game.spawnVehicle('sedan', new THREE.Vector3(CAR_X, 0.9, CAR_Z), Math.PI / 2, 0x2f8f86);
      v.input.handbrake = true;
      this.car = v;
    } catch { this.car = null; }
  }

  private ringBell() {
    if (!this.active || this.disposed) return;
    this.computeSwell();
    if (this.lifting) {
      this.rings++;
      this.swingV = 2.4;
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'tide bell swell ring' });
      (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/impactBell_heavy_002.ogg', { volume: 0.8, position: new THREE.Vector3(CX, 2, CZ) });
      if (this.rings >= RINGS) { this.end(true, 'Six swell rings - the whole quay heard it'); return; }
      this.game.hud.toast(`SWELL RING ${this.rings}/${RINGS}`, `The bell sings - +${PAY.petty} dollars`);
    } else {
      this.left = Math.max(0, this.left - 10);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
      this.game.hud.toast('FLAT WATER!', 'The bell does not lift -10 s. Wait for the swell.');
    }
  }

  private end(won: boolean, why: string) {
    if (!this.active) return;
    this.active = false;
    this.setHud('');
    if (won) {
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'tide bell full swell' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'harbour-tide-bell', text: 'Six swell rings' });
      try { this.game.wanted.addHeat(-25); } catch { /* wanted optional */ }
      this.game.hud.toast('BELL BANKED!', `${why} - +${PAY.gig} dollars, 25 heat cleared`);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/drop_002.ogg', { volume: 0.6, position: new THREE.Vector3(CX, 1, CZ) });
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'harbour-tide-bell', text: why });
      this.game.hud.toast('BELL OVER', why);
    }
  }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    if (dx * dx + dz * dz > NEAR * NEAR) {
      if (this.lastVisible !== false) { this.lastVisible = false; this.group.visible = false; }
      if (this.active) this.setHud(`TIDE BELL ${this.rings}/${RINGS} - ${Math.ceil(this.left)}s`);
      return;
    }
    if (this.lastVisible !== true) { this.lastVisible = true; this.group.visible = true; }
    const d = Math.min(dt, 0.05);
    const t = this.game.time;

    // Swell check at 10 Hz, only while a ringing is live.
    if (this.active) {
      this.swellAcc += d;
      if (this.swellAcc >= 0.1) { this.swellAcc = 0; this.computeSwell(); }
    } else {
      const ph = ((t % PERIOD) + PERIOD) % PERIOD;
      const liftDur = 3.2 + Math.min(1, this.wind()) * 1.2;
      this.lifting = ph < liftDur;
      this.swellLevel = this.lifting ? Math.sin((ph / liftDur) * Math.PI) : 0;
    }
    // Bell rides the swell: lifts and glows as the water rises under it.
    this.swingV += (-this.swing * 14 - this.swingV * 2.2) * d;
    this.swing += this.swingV * d;
    const bellY = BELL_Y + this.swellLevel * 0.4;
    if (Math.abs(this.bellPivot.position.y - bellY) > 1e-4 || Math.abs(this.bellPivot.rotation.z - this.swing * 0.14) > 1e-4) {
      this.bellPivot.position.y = bellY;
      this.bellPivot.rotation.z = this.swing * 0.14 + Math.sin(t * 1.1) * 0.03;
    }
    const emissive = 0.15 + this.swellLevel * 1.4 + (this.active && this.lifting ? 0.4 : 0);
    if (Math.abs(emissive - this.lastEmissive) > 0.02) { this.lastEmissive = emissive; this.bellMat.emissiveIntensity = emissive; }

    if (dx * dx + dz * dz < 120 * 120) this.ped?.update(dt);

    const p = this.game.player.position;
    const nearBell = Math.hypot(p.x - (CX + 2), p.z - CZ) < 6 && !this.game.player.vehicle && !this.game.dead;
    if (!this.active) {
      if (nearBell) {
        (this.game as any).interact?.offer({
          id: 'harbour-tide-bell-start', x: CX + 2, y: 1.2, z: CZ, r: 6, priority: 4,
          label: `Ring the tide bell - ${PAY.petty} dollars, ${RINGS} swell rings pays ${PAY.gig} dollars`,
          act: () => this.start(),
        });
        this.setHud('TIDE BELL - tap the prompt to start ringing on the swell');
      } else this.setHud('');
      this.ring.set(CX + 2, 0.06, CZ, 3 + Math.sin(t * 3) * 0.3);
      if (this.lastRingVis !== true) { this.lastRingVis = true; this.ring.setVisible(true); }
      return;
    }

    this.left -= d;
    if (this.left <= 0) { this.end(false, 'The swell window closed'); return; }
    if (nearBell) {
      (this.game as any).interact?.offer({
        id: 'harbour-tide-bell-ring', x: CX + 2, y: 1.2, z: CZ, r: 6, priority: 4, hold: HOLD_S,
        label: this.lifting ? `Hold to ring ${this.rings + 1}/${RINGS} - SWELL LIFTING` : `Hold to ring ${this.rings + 1}/${RINGS} - flat water`,
        act: () => this.ringBell(),
      });
      this.game.frameBlips.push(this.blip);
    }
    this.setHud(`TIDE BELL ${this.rings}/${RINGS} - ${Math.ceil(this.left)}s - ${this.lifting ? 'SWELL UP - ring now' : 'wait for the swell'}`);
    const rv = this.lifting;
    if (this.lastRingVis !== rv) { this.lastRingVis = rv; this.ring.setVisible(rv); }
    if (rv) this.ring.set(CX + 2, 0.06, CZ, 3 + this.swellLevel);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  debug() {
    return { active: this.active, visible: this.group.visible, rings: this.rings, lifting: this.lifting, left: Math.ceil(this.left), swell: Number(this.swellLevel.toFixed(2)) };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) {
      try { this.game.removeVehicle(this.car); } catch { /* already gone */ }
    }
    this.car = null;
    if (this.ped) { this.group.remove(this.ped.object); this.ped = null; }
    this.ring?.remove();
    this.game.gfx.scene.remove(this.group);
    for (const g of this.ownGeos) g.dispose();
    this.bellMat.dispose();
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).harbourTideBell;
  }
}

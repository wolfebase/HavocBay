/**
 * S3577 - Crown Heights north row wind-bell chime. The gust is the bell:
 * a brass bell only rings while a gust lifts it, so you ring on the gust,
 * not on the hour. A chime auto-starts every 5 real minutes (60-90 s).
 * Hold to ring: on a gust +PAY.petty, in calm -10 s. Six rings bank PAY.job.
 * Pavement east of street x = -164, at (-152, -424), ground y 0.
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

const CX = -152, CZ = -424;
const NEAR = 300, RINGS = 6, PERIOD = 11, HOLD_S = 1;
const CAR_X = -152, CAR_Z = -437;
const BELL_Y = 3.4;

function coloured(geo: THREE.BufferGeometry, color: number): THREE.BufferGeometry {
  const c = new THREE.Color(color);
  const n = geo.attributes.position.count;
  const a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  geo.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return geo;
}

export class CrownNorthBellChime implements System {
  static anchor = { x: CX, z: CZ, r: 40 };
  private group = new THREE.Group();
  private runGroup = new THREE.Group();
  private ownGeos: THREE.BufferGeometry[] = [];
  private hullMat = mats.std({ vertexColors: true, roughness: 0.7, metalness: 0.35 });
  private bellMat = mats.unique({ color: 0xc9a227, roughness: 0.3, metalness: 0.9, emissive: 0xffb13c, emissiveIntensity: 0.15 });
  private bellPivot = new THREE.Group();
  private ring!: ReturnType<typeof inst.add>;
  private ped: CharacterModel | null = null;
  private car: Vehicle | null = null;
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 8 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private left = 75;
  private rings = 0;
  private gusting = false;
  private gustLevel = 0;
  private gustPhase = 0;
  private gustAcc = 0;
  private nextAuto = 300;
  private lastVisible: boolean | null = null;
  private lastEmissive = NaN;
  private lastRingVis: boolean | null = null;

  constructor(private game: Game) {
    (game as any).crownNorthBellChime = this;
    this.group.name = 'crown-north-bell-chime';
    this.runGroup.name = 'crown-north-bell-chime-run';
    this.runGroup.visible = false;
    this.group.add(this.runGroup);
    game.gfx.scene.add(this.group);
    // At rest: only the BELL neon and one 3 m ring. Post, bells, ringer and car are run-only.
    this.buildPost();
    this.buildBells();
    this.buildDressing();
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 3, color: 0xffd23f, owner: this.group });
    if (game.hud?.region) {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      game.hud.region('bc').appendChild(this.hud);
    }
    game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.end(false, 'You went down mid-chime'); });
  }

  busy(): boolean { return this.active; }
  stop() { if (this.active) this.end(false, 'Chime called off'); }
  cancel() { this.stop(); }
  abort() { this.stop(); }

  start() {
    if (this.active || this.disposed || this.game.dead) return;
    this.active = true;
    this.left = 60 + Math.random() * 30;
    this.rings = 0;
    this.gustPhase = 0; this.gustAcc = 0; this.gustLevel = 0;
    this.runGroup.visible = true;
    this.spawnPed();
    this.spawnCar();
    this.game.bus.emit('mission', { kind: 'start', id: 'crown-north-bell-chime', text: `Ring ${RINGS} times on the gust` });
    this.game.hud.toast('WIND BELL LIVE', `Ring ${RINGS} times while a gust lifts the bells - ${Math.ceil(this.left)} s`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
  }

  private windSpeed(): number {
    const w = (this.game as any).weather?.wind;
    return w && typeof w.length === 'function' ? w.length() : 3;
  }

  /** Gust check: a lift window in each 11 s cycle, longer when the air is already moving. */
  private computeGust() {
    const liftDur = 2.8 + Math.min(1, this.windSpeed() / 10) * 1.6;
    this.gusting = this.gustPhase < liftDur;
    this.gustLevel = this.gusting ? Math.sin((this.gustPhase / liftDur) * Math.PI) : 0.12;
  }

  private buildPost() {
    const parts: THREE.BufferGeometry[] = [];
    const put = (geo: THREE.BufferGeometry, color: number, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0) => {
      geo.rotateX(rx); geo.rotateY(ry); geo.rotateZ(rz);
      parts.push(coloured(geo.toNonIndexed(), color).translate(x, y, z));
    };
    // Crown Heights stone foot and green iron post.
    put(new THREE.BoxGeometry(1.4, 0.35, 1.4), 0x8d8578, CX, 0.18, CZ);
    put(new THREE.BoxGeometry(1.0, 0.3, 1.0), 0x6f675c, CX, 0.5, CZ);
    put(new THREE.BoxGeometry(0.28, 3.0, 0.28), 0x2f8f5b, CX, 2.15, CZ);
    put(new THREE.BoxGeometry(0.44, 0.18, 0.44), 0xd4a017, CX, 3.25, CZ);
    // Gold crossbar the bells hang from, green braces, gold finial.
    put(new THREE.BoxGeometry(2.6, 0.16, 0.16), 0xd4a017, CX, BELL_Y, CZ);
    put(new THREE.BoxGeometry(0.14, 0.7, 0.14), 0x2f8f5b, CX - 1.1, 3.05, CZ, 0, 0, 0.35);
    put(new THREE.BoxGeometry(0.14, 0.7, 0.14), 0x2f8f5b, CX + 1.1, 3.05, CZ, 0, 0, -0.35);
    put(new THREE.SphereGeometry(0.16, 10, 8), 0xffd23f, CX, 3.55, CZ);
    const merged = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!merged) return;
    this.ownGeos.push(merged);
    const mesh = new THREE.Mesh(merged, this.hullMat);
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    mesh.userData.noBatch = true;
    this.runGroup.add(mesh);
  }

  private buildBells() {
    this.bellPivot.position.set(CX, BELL_Y, CZ);
    const parts: THREE.BufferGeometry[] = [];
    for (const bx of [-0.95, 0, 0.95]) {
      const r = bx === 0 ? 0.34 : 0.26;
      const bell = new THREE.CylinderGeometry(r * 0.45, r, 0.55, 12);
      bell.translate(bx, -0.42, 0);
      parts.push(bell);
      const clap = new THREE.SphereGeometry(0.07, 8, 6);
      clap.translate(bx, -0.72, 0);
      parts.push(clap);
      const strap = new THREE.BoxGeometry(0.08, 0.3, 0.08);
      strap.translate(bx, -0.12, 0);
      parts.push(strap);
    }
    const merged = mergeGeometries(parts.map((g) => g.toNonIndexed()), false);
    parts.forEach((g) => g.dispose());
    if (merged) {
      this.ownGeos.push(merged);
      const mesh = new THREE.Mesh(merged, this.bellMat);
      mesh.castShadow = false; mesh.userData.noBatch = true;
      this.bellPivot.add(mesh);
    }
    this.runGroup.add(this.bellPivot);
  }

  private buildDressing() {
    props.add(this.group, 'neon', { x: CX + 1.2, y: 3.2, z: CZ, rotY: Math.PI / 2, text: 'BELL', color: 0xffd23f });
  }

  private spawnPed() {
    if (this.ped) return;
    try {
      const m = new CharacterModel(MODELS.man);
      m.applyLook(randomLook('worker', false, () => 0.31));
      m.object.position.set(CX + 1.6, 0, CZ);
      m.object.rotation.y = Math.PI / 2;
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.runGroup.add(m.object);
      this.ped = m;
    } catch { this.ped = null; }
  }

  private spawnCar() {
    if (this.car) return;
    try {
      const v = this.game.spawnVehicle('sedan', new THREE.Vector3(CAR_X, 0.9, CAR_Z), 0, 0x2f8f5b);
      v.input.handbrake = true;
      this.car = v;
    } catch { this.car = null; }
  }

  private ringBell() {
    if (!this.active || this.disposed) return;
    if (this.gusting) {
      this.rings++;
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'wind bell gust ring' });
      (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/impactBell_heavy_002.ogg', { volume: 0.8, position: new THREE.Vector3(CX, 2, CZ) });
      if (this.rings >= RINGS) { this.end(true, 'Six gust rings - the whole row heard it'); return; }
      this.game.hud.toast(`GUST RING ${this.rings}/${RINGS}`, `The bells sing - +${PAY.petty} dollars`);
    } else {
      this.left = Math.max(0, this.left - 10);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
      this.game.hud.toast('CALM AIR!', 'No gust lifts the bells -10 s. Wait for the wind.');
    }
  }

  private clearRunParts() {
    this.runGroup.visible = false;
    if (this.ped) { this.runGroup.remove(this.ped.object); this.ped = null; }
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) {
      try { this.game.removeVehicle(this.car); } catch { /* already gone */ }
    }
    this.car = null;
  }

  private end(won: boolean, why: string) {
    if (!this.active) return;
    this.active = false;
    this.clearRunParts();
    this.nextAuto = this.game.time + 300;
    this.setHud('');
    if (won) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'wind bell full chime' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'crown-north-bell-chime', text: 'Six gust rings' });
      this.game.hud.toast('CHIME BANKED!', `${why} - +${PAY.job} dollars`);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/drop_002.ogg', { volume: 0.6, position: new THREE.Vector3(CX, 1, CZ) });
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'crown-north-bell-chime', text: why });
      this.game.hud.toast('CHIME OVER', why);
    }
  }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const distSq = dx * dx + dz * dz;
    // Auto-start every 5 real minutes, only when the camera is in range.
    if (!this.active && distSq < NEAR * NEAR && this.game.time >= this.nextAuto) this.start();
    if (distSq > NEAR * NEAR) {
      if (this.lastVisible !== false) { this.lastVisible = false; this.group.visible = false; }
      if (this.active) this.setHud(`WIND BELL ${this.rings}/${RINGS} - ${Math.ceil(this.left)}s`);
      return;
    }
    if (this.lastVisible !== true) { this.lastVisible = true; this.group.visible = true; }
    const d = Math.min(dt, 0.05);
    const t = this.game.time;

    // Gust check at 10 Hz, only while a chime is live; at rest the run group is hidden.
    if (this.active) {
      this.gustPhase = (this.gustPhase + d) % PERIOD;
      this.gustAcc += d;
      if (this.gustAcc >= 0.1) { this.gustAcc = 0; this.computeGust(); }
      const rot = this.gustLevel * 0.18 + Math.sin(t * 1.1) * 0.02;
      if (Math.abs(this.bellPivot.rotation.z - rot) > 1e-4) this.bellPivot.rotation.z = rot;
      const emissive = 0.15 + this.gustLevel * 1.3 + (this.gusting ? 0.4 : 0);
      if (Math.abs(emissive - this.lastEmissive) > 0.02) { this.lastEmissive = emissive; this.bellMat.emissiveIntensity = emissive; }
    } else {
      this.gusting = false; this.gustLevel = 0;
    }

    if (distSq < 120 * 120) this.ped?.update(dt);

    const p = this.game.player.position;
    const nearBell = Math.hypot(p.x - (CX + 1.6), p.z - CZ) < 6 && !this.game.player.vehicle && !this.game.dead;
    if (!this.active) {
      if (nearBell) {
        (this.game as any).interact?.offer({
          id: 'crown-north-bell-chime-start', x: CX + 1.6, y: 1.2, z: CZ, r: 6, priority: 4,
          label: `Ring the wind bells - ${RINGS} gust rings pays ${PAY.job} dollars`,
          act: () => this.start(),
        });
        this.setHud('WIND BELL - tap the prompt to chime on the gust');
      } else this.setHud('');
      if (this.lastRingVis !== true) { this.lastRingVis = true; this.ring.setVisible(true); }
      this.ring.set(CX, 0.06, CZ, 3);
      return;
    }

    this.left -= d;
    if (this.left <= 0) { this.end(false, 'The chime window closed'); return; }
    if (nearBell) {
      (this.game as any).interact?.offer({
        id: 'crown-north-bell-chime-ring', x: CX + 1.6, y: 1.2, z: CZ, r: 6, priority: 4, hold: HOLD_S,
        label: this.gusting ? `Hold to ring ${this.rings + 1}/${RINGS} - GUST LIFTING` : `Hold to ring ${this.rings + 1}/${RINGS} - calm air`,
        act: () => this.ringBell(),
      });
      this.game.frameBlips.push(this.blip);
    }
    this.setHud(`WIND BELL ${this.rings}/${RINGS} - ${Math.ceil(this.left)}s - ${this.gusting ? 'GUST UP - ring now' : 'wait for the gust'}`);
    const rv = this.gusting;
    if (this.lastRingVis !== rv) { this.lastRingVis = rv; this.ring.setVisible(rv); }
    if (rv) this.ring.set(CX, 0.06, CZ, 2.6 + 0.4 * this.gustLevel);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  debug() {
    return { active: this.active, visible: this.group.visible, rings: this.rings, gusting: this.gusting, left: Math.ceil(this.left), gust: Number(this.gustLevel.toFixed(2)) };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.clearRunParts();
    this.ring?.remove();
    this.game.gfx.scene.remove(this.group);
    for (const g of this.ownGeos) g.dispose();
    this.bellMat.dispose();
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).crownNorthBellChime;
  }
}

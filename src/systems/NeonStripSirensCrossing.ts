import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';

// Neon Strip sirens crossing: the tail is the score. A police car chases a pink
// sports car along the pavement west of street x=328 (lane x=316, lanes stay free).
// A mark only counts while the cop is glued to the target's tail (gap <= 8 m);
// marking a wide gap costs 10 seconds. Six tail marks pay PAY.job.
const CX = 316, CZ = 112, LANE_X = 316;
const Z_MIN = 88, Z_MAX = 136, TAIL_GAP = 8, NEED = 6, NEAR = 300;

export class NeonStripSirensCrossing implements System {
  static anchor = { x: CX, z: CZ, r: 40 };
  private group = new THREE.Group();
  private disposed = false;
  private live = false;
  private marks = 0;
  private timeLeft = 0;
  private elapsed = 0;
  private gap = 12;
  private dir = -1;
  private targetZ = Z_MAX;
  private nextAuto = 0;
  private checkAcc = 0;
  private autoAcc = 0;
  private lastPhase = -1;
  private target: Vehicle | null = null;
  private cop: Vehicle | null = null;
  private sirenMat = mats.unique({ color: 0x220014, emissive: 0xff2e88, emissiveIntensity: 0.4, roughness: 0.4 });
  private mastMesh: THREE.Mesh | null = null;
  private lampMesh: THREE.Mesh | null = null;
  private gapRing: InstHandle;
  private blip: Blip = { x: CX, z: CZ, color: '#ff2e88', size: 9, job: true };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';

  constructor(private game: Game) {
    (game as any).neonStripSirensCrossing = this;
    this.group.name = 'neon-strip-sirens-crossing';
    this.game.gfx.scene.add(this.group);
    this.build();
    this.gapRing = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 2, color: 0x2ee6ff, owner: this.group, visible: false });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
  }

  private build() {
    const parts: THREE.BufferGeometry[] = [];
    const part = (geo: THREE.BufferGeometry, hex: number, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0) => {
      const g = geo.toNonIndexed();
      if (rx) g.rotateX(rx); if (ry) g.rotateY(ry); if (rz) g.rotateZ(rz);
      g.translate(x, y, z);
      const n = g.attributes.position.count;
      const col = new Float32Array(n * 3);
      const c = new THREE.Color(hex);
      for (let i = 0; i < n; i++) { col[i * 3] = c.r; col[i * 3 + 1] = c.g; col[i * 3 + 2] = c.b; }
      g.setAttribute('color', new THREE.BufferAttribute(col, 3));
      parts.push(g);
    };
    const steel = 0x3a3f4a, dark = 0x1c1e24, pink = 0xff2e88, cyan = 0x2ee6ff, warm = 0xffd9a0;
    // tail rail along the kerb edge (x=318.6, off the driving lanes)
    for (const z of [100, 112, 124]) part(new THREE.BoxGeometry(0.22, 3.1, 0.22), steel, 318.6, 1.55, z);
    part(new THREE.BoxGeometry(0.18, 0.18, 28), steel, 318.6, 2.6, 112);
    part(new THREE.BoxGeometry(0.14, 0.14, 28), pink, 318.6, 1.05, 112);
    part(new THREE.BoxGeometry(0.9, 0.35, 0.9), dark, 318.6, 0.18, 112);
    // siren mast
    part(new THREE.BoxGeometry(0.3, 5, 0.3), steel, 314.5, 2.5, CZ);
    part(new THREE.BoxGeometry(1.1, 0.25, 0.5), dark, 314.5, 5.05, CZ);
    part(new THREE.BoxGeometry(0.24, 0.24, 2.6), steel, 314.5, 4.4, CZ - 0.9);
    part(new THREE.BoxGeometry(0.24, 0.24, 2.6), steel, 314.5, 4.4, CZ + 0.9);
    part(new THREE.BoxGeometry(0.5, 0.18, 0.5), cyan, 314.5, 4.4, CZ - 2.1);
    part(new THREE.BoxGeometry(0.5, 0.18, 0.5), cyan, 314.5, 4.4, CZ + 2.1);
    part(new THREE.BoxGeometry(1.4, 0.3, 1.4), warm, 314.5, 0.15, CZ);
    part(new THREE.BoxGeometry(0.18, 0.9, 0.18), steel, 314.5, 4.6, CZ - 2.1);
    part(new THREE.BoxGeometry(0.18, 0.9, 0.18), steel, 314.5, 4.6, CZ + 2.1);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      this.mastMesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.55, metalness: 0.5 }));
      this.mastMesh.castShadow = false; this.mastMesh.receiveShadow = true;
      this.mastMesh.matrixAutoUpdate = false; this.mastMesh.updateMatrix();
      this.group.add(this.mastMesh);
    }
    const lampGeo = new THREE.SphereGeometry(0.36, 14, 10);
    this.lampMesh = new THREE.Mesh(lampGeo, this.sirenMat);
    this.lampMesh.position.set(314.5, 5.45, CZ);
    this.lampMesh.castShadow = false;
    this.group.add(this.lampMesh);
    props.add(this.group, 'neon', { x: 314.8, y: 4.2, z: CZ, rotY: Math.PI / 2, text: 'SIRENS', color: pink });
    props.add(this.group, 'lamp', { x: 313.5, z: 104, color: warm });
    props.add(this.group, 'floodlight', { x: 318.2, z: 120, rotY: -Math.PI / 2, color: cyan });
    props.add(this.group, 'cones', { x: 313.8, z: 120, rotY: 0.4, color: pink });
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private audio(file: string, volume = 0.5) {
    (this.game as any).audio?.play(file, { volume, position: new THREE.Vector3(CX, 1, CZ) });
  }

  private placeCar(v: Vehicle, x: number, z: number, yaw: number) {
    try {
      v.body.setTranslation({ x, y: 0.9, z }, true);
      v.body.setRotation({ x: 0, y: Math.sin(yaw / 2), z: 0, w: Math.cos(yaw / 2) }, true);
      v.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
      v.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
      v.input.handbrake = true; v.input.throttle = 0; v.input.steer = 0;
      v.headlightsOn = true;
    } catch { /* body gone */ }
  }

  start() {
    if (this.live || this.disposed) return;
    const sport = 'sports' in VEHICLE_SPECS ? 'sports' : 'sedan';
    const police = 'police' in VEHICLE_SPECS ? 'police' : 'sedan';
    try {
      this.target = this.game.spawnVehicle(sport, new THREE.Vector3(LANE_X, 0.9, Z_MAX), Math.PI, 0xff2e88);
      this.cop = this.game.spawnVehicle(police, new THREE.Vector3(LANE_X, 0.9, Z_MAX + 12), Math.PI, 0xffffff);
    } catch { this.target = null; this.cop = null; }
    if (!this.target || !this.cop) { this.target = null; this.cop = null; return; }
    this.live = true; this.marks = 0; this.elapsed = 0;
    this.timeLeft = 60 + Math.random() * 30;
    this.targetZ = Z_MAX; this.dir = -1; this.gap = 12;
    this.placeCar(this.target, LANE_X, this.targetZ, Math.PI);
    this.placeCar(this.cop, LANE_X, this.targetZ + 12, Math.PI);
    this.gapRing.setVisible(true);
    this.game.wanted.addHeat(30);
    this.game.hud.toast('SIRENS CROSSING', 'Mark only while the cop is on the tail');
    this.audio('/assets/audio/kenney-interface-sounds/drop_002.ogg', 0.5);
  }

  stop() {
    if (!this.live && !this.target && !this.cop) return;
    this.live = false;
    for (const c of [this.target, this.cop]) {
      if (c && !c.destroyed && this.game.player.vehicle !== c) { try { this.game.removeVehicle(c); } catch { /* already gone */ } }
    }
    this.target = null; this.cop = null;
    this.gapRing.setVisible(false);
    this.setHud('');
    this.nextAuto = this.game.time + 360;
  }

  busy() { return this.live; }

  private mark() {
    if (!this.live || this.disposed) return;
    if (this.gap <= TAIL_GAP) {
      this.marks++;
      this.audio('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', 0.6);
      this.game.hud.toast('TAIL MARK', `${this.marks}/${NEED} - cop glued to the target`);
      if (this.marks >= NEED) {
        this.game.bus.emit('cash', { amount: PAY.job, reason: 'sirens crossing tail marks' });
        this.game.wanted.addHeat(25);
        this.game.hud.toast('TAIL LOCKED', `+${PAY.job} dollars - six marks on the tail`);
        this.audio('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', 0.6);
        this.stop();
      }
    } else {
      this.timeLeft = Math.max(0, this.timeLeft - 10);
      this.audio('/assets/audio/kenney-interface-sounds/error_004.ogg', 0.6);
      this.game.hud.toast('WIDE GAP', `-10 seconds - gap ${this.gap.toFixed(0)} m, wait for the tail`);
      if (this.timeLeft <= 0) {
        this.game.hud.toast('CROSSING LOST', `${this.marks}/${NEED} tail marks`);
        this.stop();
      }
    }
  }

  private nightOpen() {
    const h = this.game.gfx.timeOfDay;
    return h >= 19 || h < 2;
  }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    if (dx * dx + dz * dz > NEAR * NEAR) { this.group.visible = false; return; }
    this.group.visible = true;
    const d = Math.min(dt, 0.05);
    // auto-start every 6 real minutes, 19:00-02:00 only
    this.autoAcc += d;
    if (!this.live && this.autoAcc >= 1) {
      this.autoAcc = 0;
      if (this.nightOpen() && this.game.time >= this.nextAuto) this.start();
    }
    // idle siren glow, live strobe
    const phase = this.live ? Math.floor(this.game.time * 4) % 2 : -1;
    if (phase !== this.lastPhase) {
      this.lastPhase = phase;
      this.sirenMat.emissive.setHex(phase === 0 ? 0xff2e88 : 0x2ee6ff);
    }
    this.sirenMat.emissiveIntensity = this.live ? 1.8 + Math.sin(this.game.time * 14) * 1.1 : 0.45;
    if (this.live) this.game.frameBlips.push(this.blip);
    if (!this.live) {
      const p = this.game.player.position;
      if (!this.game.dead && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 64) {
        (this.game as any).interact?.offer({ id: 'sirens-crossing-start', x: CX, y: 1, z: CZ, r: 8, priority: 3, label: `Start sirens crossing - ${NEED} tail marks, ${PAY.job} dollars`, act: () => this.start() });
      }
      return;
    }
    this.elapsed += d;
    this.timeLeft -= d;
    // target ping-pongs along the pavement lane; the cop trails by the gap
    this.targetZ += this.dir * 7.5 * d;
    if (this.targetZ <= Z_MIN) { this.targetZ = Z_MIN; this.dir = 1; }
    if (this.targetZ >= Z_MAX) { this.targetZ = Z_MAX; this.dir = -1; }
    this.gap = Math.max(5.2, 8.5 + 2.8 * Math.sin(this.elapsed * 0.45) + 0.8 * Math.sin(this.elapsed * 1.3 + 2));
    const yaw = this.dir < 0 ? Math.PI : 0;
    const tx = LANE_X + Math.sin(this.elapsed * 0.65) * 1.4;
    const cz = this.targetZ - this.dir * this.gap;
    const cx = LANE_X + Math.sin(this.elapsed * 0.65 - this.gap / 7.5) * 1.4;
    if (this.target && !this.target.destroyed) this.placeCar(this.target, tx, this.targetZ, yaw);
    if (this.cop && !this.cop.destroyed) this.placeCar(this.cop, cx, cz, yaw);
    // gap marker between the cars
    this.gapRing.set(tx * 0.5 + cx * 0.5, 0.06, (this.targetZ + cz) * 0.5, 1.4 + this.gap * 0.12);
    this.gapRing.setColor(this.gap <= TAIL_GAP ? 0x2ee6ff : 0xff2e88);
    // 10 Hz: HUD and expiry only while live
    this.checkAcc += d;
    if (this.checkAcc >= 0.1) {
      this.checkAcc = 0;
      if (this.timeLeft <= 0) {
        this.game.hud.toast('CROSSING OVER', `${this.marks}/${NEED} tail marks`);
        this.stop();
        return;
      }
      this.setHud(this.gap <= TAIL_GAP ? `TAIL ${this.marks}/${NEED} - mark now - ${Math.ceil(this.timeLeft)}s` : `SIRENS ${this.marks}/${NEED} - gap ${this.gap.toFixed(0)} m - ${Math.ceil(this.timeLeft)}s`);
    }
    const p = this.game.player.position;
    if (!this.game.dead && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 576) {
      (this.game as any).interact?.offer({
        id: 'sirens-crossing-mark', x: CX, y: 1, z: CZ, r: 24, priority: 4,
        label: this.gap <= TAIL_GAP ? `Mark the tail - ${this.marks}/${NEED}, ${PAY.job} dollars` : `Mark - wide gap ${this.gap.toFixed(0)} m, -10s`,
        act: () => this.mark(),
      });
    }
  }

  debug() {
    return { active: this.live, visible: this.group.visible, marks: this.marks, gap: Number(this.gap.toFixed(1)), timeLeft: Math.max(0, Math.ceil(this.timeLeft)), nightOpen: this.nightOpen() };
  }

  dispose() {
    this.disposed = true;
    this.stop();
    this.gapRing.remove();
    this.hud?.remove();
    this.game.gfx.scene.remove(this.group);
    if (this.mastMesh) this.mastMesh.geometry.dispose();
    if (this.lampMesh) this.lampMesh.geometry.dispose();
    this.sirenMat.dispose();
    delete (this.game as any).neonStripSirensCrossing;
  }
}

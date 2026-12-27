/**
 * S3844 - Neon Strip burst water main: the jet only reaches the sign while
 * the pressure peaks. A burst main erupts on the pavement east of street
 * x = 164 (176, 123). At rest only a WATER sign and one ring show; the jet,
 * puddles, worker and car appear only while a burst is live. Pressure rides a ~5 s wave; only on the peak does the
 * jet rise to the neon sign. Join a burst (auto-starts every 6 real minutes,
 * 10:00-18:00, 60-90 s) and hold to splash only while the pressure peaks:
 * 6 peak splashes pay PAY.job, a low-pressure splash costs 10 s.
 * S4357 merge: every standing part (pipe, props, sign frames) is one merged
 * mesh per material - 3 materials in this file - and the moving jet is a
 * one-instance SharedInst 'beam' batch. update() returns on its first line
 * when the camera is over 300 m.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { PAY } from '../systems/Bank';

const CX = 176, CZ = 123; // pavement east of street x = 164, ground y 0
const JET_X = 176.3;
const NEAR = 300;
const PERIOD = 5, PEAK_AT = 0.72, NEED = 6, LOW_COST = 10, AUTO_EVERY = 360; // 6 real minutes

const _jm = new THREE.Matrix4(), _jq = new THREE.Quaternion(), _jp = new THREE.Vector3(), _js = new THREE.Vector3();
const _je = new THREE.Euler(-0.28, 0, 0);

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.attributes.position.count, c = new THREE.Color(hex);
  const a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
function part(parts: THREE.BufferGeometry[], g: THREE.BufferGeometry, hex: number, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0) {
  const ng = g.index ? g.toNonIndexed() : g;
  if (ng !== g) g.dispose();
  ng.deleteAttribute('uv'); // PropKit parts carry no uv: mergeGeometries needs one attribute set
  if (rx) ng.rotateX(rx); if (ry) ng.rotateY(ry); if (rz) ng.rotateZ(rz);
  ng.translate(x, y, z); parts.push(tint(ng, hex));
}

/** One 1024x256 atlas: WATER on the left half, NEON / STRIP on the right. */
function signTexture(): THREE.CanvasTexture {
  const cv = document.createElement('canvas'); cv.width = 1024; cv.height = 256;
  const c = cv.getContext('2d')!;
  c.fillStyle = '#0d1420'; c.fillRect(0, 0, 1024, 256);
  c.strokeStyle = '#35b8ff'; c.lineWidth = 8;
  c.strokeRect(10, 10, 1004, 236); c.beginPath(); c.moveTo(512, 10); c.lineTo(512, 246); c.stroke();
  c.textAlign = 'center'; c.textBaseline = 'middle';
  c.fillStyle = '#9fe8ff'; c.shadowColor = '#35b8ff'; c.shadowBlur = 18;
  c.font = '700 110px "Bebas Neue", Rajdhani, "Arial Narrow", sans-serif';
  c.fillText('WATER', 256, 132);
  c.font = '700 84px "Bebas Neue", Rajdhani, "Arial Narrow", sans-serif';
  c.fillText('NEON', 768, 92); c.fillText('STRIP', 768, 172);
  const t = new THREE.CanvasTexture(cv); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4;
  return t;
}

export class NeonStripWaterMainBurst implements System {
  static anchor = { x: CX, z: CZ, r: 60 };
  private group = new THREE.Group();
  private runGroup = new THREE.Group(); // worker only: run only, hidden at rest
  // At most 4 materials in this file: standing (shared), glow (shared), sign (own), one spare.
  private standingMat = mats.std({ vertexColors: true, roughness: 0.7, metalness: 0.35 });
  private glowMat = mats.basic({ vertexColors: true });
  private signTex = signTexture();
  private signMat = mats.unique({ map: this.signTex, emissive: 0xffffff, emissiveIntensity: 0.9, roughness: 0.6 });
  private jet!: InstBatch;
  private puddles!: InstBatch;
  private restRing = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 2.5, color: 0x35b8ff, owner: this.group });
  private splashRing = inst.add('ring', { x: JET_X, y: 0.06, z: CZ, scale: 1.4, color: 0x9fe8ff, owner: this.group });
  private worker = new CharacterModel(MODELS.man ?? MODELS.woman);
  private myGeos: THREE.BufferGeometry[] = [];
  private car: import('../entities/Vehicle').Vehicle | null = null;
  private hud: HTMLDivElement;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#35b8ff', size: 8, job: true };
  private running = false;
  private timeLeft = 0;
  private splashes = 0;
  private pressure = 0.3;
  private peak = false;
  private pressureAcc = 0;
  private splashLock = 0;
  private splashFlash = 0;
  private workerZ = CZ;
  private workerDir = 1;
  private autoAcc = 0;
  private lastAuto = -1e9;
  private disposed = false;
  private groupVisible = true;
  private runShown = false;
  private jetHeight = 1.4;
  private jetWritten = false;

  constructor(private game: Game) {
    (game as any).neonStripWaterMainBurst = this;
    this.group.name = 'neon-strip-water-main-burst';
    this.runGroup.name = 'neon-strip-water-main-burst-run';
    this.runGroup.visible = false;
    this.group.add(this.runGroup);
    this.signMat.emissiveMap = this.signTex; this.signMat.needsUpdate = true;
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#9fe8ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center;display:none';
    try { this.game.hud.region('bc').appendChild(this.hud); } catch { (document.getElementById('ui') ?? document.body).appendChild(this.hud); }
    this.build();
    this.worker.applyLook(randomLook('worker', false, () => 0.4));
    this.worker.object.position.set(CX + 1.2, 0, CZ);
    this.worker.whenReady.then(() => this.worker.play('idle', 0)).catch(() => {});
    this.runGroup.add(this.worker.object);
    this.game.gfx.scene.add(this.group);
  }

  private setGroupVisible(v: boolean) { if (v !== this.groupVisible) { this.groupVisible = v; this.group.visible = v; } }
  private setRun(v: boolean) {
    if (v === this.runShown) return;
    this.runShown = v;
    this.runGroup.visible = v;
    this.jet.visible = v;
    this.puddles.visible = v;
    if (!v) this.splashRing.setVisible(false);
  }

  private addProp(standing: THREE.BufferGeometry[], glow: THREE.BufferGeometry[], signParts: THREE.BufferGeometry[], kind: Parameters<typeof props.geometry>[0], color: number, x: number, z: number, ry: number, half: number) {
    const b = props.geometry(kind, color);
    for (const src of [b.lit, b.metal]) if (src) { const g = src.clone(); g.rotateY(ry); g.translate(x, 0, z); standing.push(g); }
    if (b.glow) { const g = b.glow.clone(); g.rotateY(ry); g.translate(x, 0, z); glow.push(g); }
    for (const p of b.panels) {
      const g = new THREE.PlaneGeometry(p.w, p.h);
      const uv = g.attributes.uv;
      for (let i = 0; i < uv.count; i++) uv.setX(i, half * 0.5 + uv.getX(i) * 0.5);
      g.translate(p.x, p.y, p.z); g.rotateY(ry); g.translate(x, 0, z);
      signParts.push(g);
    }
  }

  private build() {
    const standing: THREE.BufferGeometry[] = [];
    const glow: THREE.BufferGeometry[] = [];
    const signParts: THREE.BufferGeometry[] = [];
    // Broken main at the kerb side: base slab, pipe stub, valve wheel, toolbox.
    part(standing, new THREE.BoxGeometry(1.6, 0.22, 1.6), 0x4a5058, JET_X, 0.11, CZ);
    part(standing, new THREE.CylinderGeometry(0.22, 0.22, 0.7, 10), 0x8a97a8, JET_X, 0.45, CZ);
    part(standing, new THREE.TorusGeometry(0.34, 0.07, 8, 14), 0xd8322a, JET_X, 0.85, CZ + 0.28, Math.PI / 2.4);
    part(standing, new THREE.BoxGeometry(0.7, 0.45, 0.45), 0x2f8f5b, CX + 1.6, 0.23, CZ + 1.8, 0, -0.3);
    part(standing, new THREE.BoxGeometry(0.72, 0.08, 0.47), 0x8a5a3a, CX + 1.6, 0.49, CZ + 1.8, 0, -0.3);
    part(standing, new THREE.CylinderGeometry(0.16, 0.16, 0.5, 8), 0x3a3f47, CX - 1.5, 0.25, CZ - 1.2);
    // Every PropKit prop into the same three merges: rest WATER sign, run NEON STRIP sign,
    // floodlight and cones on the east pavement (lanes free). All standing, so one mesh each.
    this.addProp(standing, glow, signParts, 'sign', 0x35b8ff, CX, CZ, -Math.PI / 2, 0);
    this.addProp(standing, glow, signParts, 'sign', 0x35e0ff, 177.6, CZ - 6.6, -Math.PI / 2, 1);
    this.addProp(standing, glow, signParts, 'floodlight', 0x35b8ff, 177.4, CZ + 5.6, Math.PI / 2, 0);
    this.addProp(standing, glow, signParts, 'cones', 0xff7722, 176.8, CZ + 1.4, 0, 0);
    const merged = (parts: THREE.BufferGeometry[], mat: THREE.Material, shadow: boolean) => {
      if (!parts.length) return;
      const geo = mergeGeometries(parts, false);
      parts.forEach((g) => g.dispose());
      if (!geo) return;
      this.myGeos.push(geo);
      const mesh = new THREE.Mesh(geo, mat);
      mesh.castShadow = shadow; mesh.receiveShadow = shadow;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    };
    merged(standing, this.standingMat, true);
    merged(glow, this.glowMat, false);
    merged(signParts, this.signMat, false);
    // The moving jet: one SharedInst 'beam' batch, leaned toward the sign.
    this.jet = inst.batch('beam', 1, { owner: this.group, color: 0x9fe8ff });
    this.jet.visible = false;
    // Puddle discs around the burst, one SharedInst batch.
    this.puddles = inst.batch('disc', 6, { owner: this.group, base: new THREE.Matrix4().makeScale(1.6, 1, 1.6), color: 0x2f8fd8 });
    const m = new THREE.Matrix4();
    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * Math.PI * 2 + 0.3;
      m.makeTranslation(JET_X + Math.cos(a) * (1.1 + (i % 2) * 0.7), 0.04, CZ + Math.sin(a) * (1.1 + (i % 2) * 0.7));
      this.puddles.setMatrixAt(i, m);
    }
    this.puddles.visible = false;
    this.splashRing.setVisible(false);
  }

  busy(): boolean { return this.running; }

  debug() {
    return { active: this.running, visible: this.groupVisible, splashes: this.splashes, peak: this.peak, pressure: +this.pressure.toFixed(2), timeLeft: Math.ceil(this.timeLeft), jetHeight: +this.jetHeight.toFixed(2), car: !!this.car };
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private ensureCar() {
    if (this.car && !this.car.destroyed) return;
    try {
      this.car = this.game.spawnVehicle('sedan', new THREE.Vector3(170.5, 0.9, CZ + 14), 0, 0x35b8ff);
      this.car.input.handbrake = true;
    } catch { this.car = null; }
  }

  private removeCar() {
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) this.game.removeVehicle(this.car);
    this.car = null;
  }

  start() {
    if (this.running || this.disposed) return;
    this.running = true;
    this.timeLeft = 60 + Math.floor(Math.random() * 31); // 60-90 s
    this.splashes = 0;
    this.splashLock = 0;
    this.pressureAcc = 0;
    this.setRun(true);
    this.ensureCar();
    this.game.bus.emit('mission', { kind: 'start', id: 'neon-strip-water-main-burst', text: 'Splash on the pressure peak - 6 splashes' });
    this.game.hud.toast('WATER MAIN BURST', `${Math.ceil(this.timeLeft)} seconds - splash only when the jet hits the sign`);
  }

  stop() { this.finish(false); }

  private finish(pay: boolean) {
    if (!this.running) return;
    this.running = false;
    this.peak = false;
    this.setRun(false);
    this.removeCar();
    this.setHud('');
    if (pay) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'neon strip water main' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'neon-strip-water-main-burst' });
      this.game.hud.toast('MAIN PATCHED', `${PAY.job} dollars for ${NEED} peak splashes`);
    } else if (this.splashes > 0 || this.timeLeft <= 0) {
      this.game.bus.emit('mission', { kind: 'fail', id: 'neon-strip-water-main-burst' });
      this.game.hud.toast('BURST OVER', `${this.splashes} of ${NEED} splashes - no pay`);
    }
    this.splashes = 0;
  }

  private splash() {
    if (!this.running || this.game.dead || this.splashLock > 0) return;
    this.splashLock = 1.2;
    this.splashFlash = 0.5;
    this.splashRing.setVisible(true);
    if (this.peak) {
      this.splashes++;
      this.game.shake += 0.03;
      (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/splash_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
      this.game.hud.toast('PEAK SPLASH', `${this.splashes} of ${NEED} - right on the peak`);
      if (this.splashes >= NEED) this.finish(true);
    } else {
      this.timeLeft = Math.max(0, this.timeLeft - LOW_COST);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
      this.game.hud.toast('LOW PRESSURE', `Costs ${LOW_COST} seconds - wait for the jet to reach the sign`);
    }
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position, cdx = cam.x - CX, cdz = cam.z - CZ;
    if (cdx * cdx + cdz * cdz > NEAR * NEAR) {
      // Far: never hide anything within 60 m of the camera (true: > 300 m) or the player ride.
      const ride: any = this.game.player?.vehicle ?? (this.game as any).flying;
      const rp = ride?.position ?? ride?.mesh?.position ?? ride?.root?.position ?? ride?.model?.group?.position;
      if (!rp || (rp.x - CX) ** 2 + (rp.z - CZ) ** 2 > 60 * 60) this.setGroupVisible(false);
      return;
    }
    if (dt <= 0 || this.disposed) return;
    const d = Math.min(dt, 0.05);
    this.setGroupVisible(true);
    if (!this.running) {
      // At rest: WATER sign + ring only. No car, jet, puddles or worker.
      this.setRun(false);
      this.removeCar();
      this.peak = false;
      this.setHud('');
      this.autoAcc += d;
      if (this.autoAcc >= 1) {
        this.autoAcc = 0;
        const h = this.game.gfx.timeOfDay;
        if (h >= 10 && h < 18 && this.game.time - this.lastAuto >= AUTO_EVERY) {
          this.lastAuto = this.game.time;
          this.start();
        }
      }
      return;
    }
    this.ensureCar();
    // Worker paces beside the burst, facing the jet.
    this.workerZ += this.workerDir * 0.7 * d;
    if (this.workerZ > CZ + 1.6) { this.workerZ = CZ + 1.6; this.workerDir = -1; } else if (this.workerZ < CZ - 1.6) { this.workerZ = CZ - 1.6; this.workerDir = 1; }
    this.worker.object.position.set(CX + 1.2, 0, this.workerZ);
    this.worker.object.rotation.y = Math.atan2(JET_X - (CX + 1.2), CZ - this.workerZ);
    this.worker.locomote(0.7);
    this.worker.update(d);
    // Pressure: 10 Hz check only while live (jet eases toward it every frame).
    this.pressureAcc += d;
    if (this.pressureAcc >= 0.1) {
      this.pressureAcc = 0;
      const raining = (this.game as any).weather?.raining === true;
      this.pressure = 0.5 + 0.5 * Math.sin((this.game.time % PERIOD) / PERIOD * Math.PI * 2 - Math.PI / 2);
      if (raining) this.pressure *= 0.92;
      this.peak = this.pressure >= PEAK_AT;
    }
    this.splashLock = Math.max(0, this.splashLock - d);
    this.timeLeft -= d;
    if (this.timeLeft <= 0) { this.finish(false); return; }
    this.setHud(`BURST ${this.splashes}/${NEED} - ${Math.ceil(this.timeLeft)}s - ${this.peak ? 'PEAK! SPLASH NOW' : 'wait for the peak'}`);
    this.game.frameBlips.push(this.blip);
    // Jet height follows pressure; peak pushes the tip to the sign. Write only on change.
    const target = 1.3 + this.pressure * 3.5;
    const next = this.jetHeight + (target - this.jetHeight) * Math.min(1, d * 6);
    if (Math.abs(next - this.jetHeight) > 0.005) {
      this.jetHeight = next;
      _jq.setFromEuler(_je);
      _jm.compose(_jp.set(JET_X, 0.55, CZ), _jq, _js.set(0.28, this.jetHeight, 0.28));
      this.jet.setMatrixAt(0, _jm);
      this.jetWritten = true;
    } else if (!this.jetWritten) {
      this.jetWritten = true;
      _jq.setFromEuler(_je);
      _jm.compose(_jp.set(JET_X, 0.55, CZ), _jq, _js.set(0.28, this.jetHeight, 0.28));
      this.jet.setMatrixAt(0, _jm);
    }
    if (this.splashFlash > 0) {
      this.splashFlash -= d;
      if (this.splashFlash <= 0) this.splashRing.setVisible(false);
    }
    const p = this.game.player.position;
    if (this.game.player.vehicle || this.game.dead || !this.running) return;
    if ((p.x - CX) ** 2 + (p.z - CZ) ** 2 > 36) return;
    const offer = (this.game as any).interact?.offer as ((o: unknown) => void) | undefined;
    offer?.({ id: 'neon-strip-water-main-splash', x: CX, y: 1, z: CZ, r: 6, priority: 5, hold: 1, label: this.peak ? `Splash - on the peak! ${this.splashes}/${NEED}` : `Splash (low pressure - ${LOW_COST}s) - ${this.splashes}/${NEED}`, act: () => this.splash() });
  }

  dispose() {
    this.disposed = true;
    this.setHud('');
    this.hud?.remove();
    this.removeCar();
    this.jet?.dispose();
    this.puddles?.dispose();
    this.restRing?.remove();
    this.splashRing?.remove();
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    this.signMat.dispose();
    this.signTex.dispose();
    delete (this.game as any).neonStripWaterMainBurst;
  }
}

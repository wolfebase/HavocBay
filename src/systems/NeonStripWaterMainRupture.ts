import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

// Neon Strip water main rupture: the pressure is the show. The puddle only
// splashes while the main holds pressure, so you cap it on the pressure, not
// on the jet. A dead-pressure cap costs 10 seconds. Six caps pay PAY.job.
const CX = 304, CZ = 12, NEAR = 300, NEED = 6;
const HOLD_S = 4.2, VENT_S = 2.6, CYCLE = HOLD_S + VENT_S;
const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _e = new THREE.Euler();
const _v = new THREE.Vector3();
const _s = new THREE.Vector3();

export class NeonStripWaterMainRupture implements System {
  static anchor = { x: CX, z: CZ, r: 40 };
  private group = new THREE.Group();
  private disposed = false;
  private live = false;
  private caps = 0;
  private elapsed = 0;
  private timeLeft = 0;
  private nextAuto = 0;
  private autoAcc = 0;
  private checkAcc = 0;
  private pressureHold = false;
  private pressure = 0;
  private lastPhase = -1;
  private lampMat = mats.unique({ color: 0x1a0508, emissive: 0x2ee6ff, emissiveIntensity: 0.4, roughness: 0.4 });
  private lampMesh: THREE.Mesh | null = null;
  private pipeMesh: THREE.Mesh | null = null;
  private ring: InstHandle;
  private puddle: InstHandle;
  private splash: InstBatch;
  private ped: CharacterModel | null = null;
  private blip: Blip = { x: CX, z: CZ, color: '#2ee6ff', size: 9, job: true };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';

  constructor(private game: Game) {
    (game as any).neonStripWaterMainRupture = this;
    this.group.name = 'neon-strip-water-main-rupture';
    this.game.gfx.scene.add(this.group);
    this.nextAuto = this.game.time + 60; // first auto burst soon after load
    this.build();
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 3, color: 0xff2e88, owner: this.group });
    this.puddle = inst.add('disc', { x: CX, y: 0.04, z: CZ, scale: 3.2, color: 0x2ee6ff, owner: this.group, visible: false });
    this.splash = inst.batch('sphere', 12, { owner: this.group, base: new THREE.Matrix4().makeScale(0.14, 0.14, 0.14) });
    for (let i = 0; i < 12; i++) _m.makeTranslation(0, -10, 0), this.splash.setMatrixAt(i, _m);
    this.splash.instanceMatrix.needsUpdate = true;
    const ped = new CharacterModel(MODELS.woman ?? MODELS.man);
    ped.applyLook(randomLook('worker', false, () => 0.31));
    ped.object.position.set(CX + 2.5, 0, CZ + 2.2);
    ped.object.rotation.y = Math.PI * 0.75;
    ped.whenReady.then(() => ped.play('idle', 0)).catch(() => {});
    this.ped = ped;
    this.group.add(ped.object);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
  }

  private build() {
    // One merged mesh: burst pipe + valve rail, built only while a rupture is live.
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
    const steel = 0x4a505c, rust = 0x8a4a2a, pink = 0xff2e88, cyan = 0x2ee6ff, warm = 0xffd9a0, dark = 0x1c1e24;
    part(new THREE.CylinderGeometry(0.34, 0.34, 14, 12), steel, CX, 0.45, CZ, 0, 0, Math.PI / 2); // main along x
    part(new THREE.CylinderGeometry(0.42, 0.42, 0.7, 12), rust, CX, 0.45, CZ, 0, 0, Math.PI / 2); // burst collar
    part(new THREE.CylinderGeometry(0.16, 0.16, 1.1, 10), cyan, CX, 1.1, CZ); // jet stub up
    part(new THREE.CylinderGeometry(0.5, 0.5, 0.18, 12), dark, CX, 0.09, CZ); // foot ring
    for (let i = 0; i < 4; i++) { // valve rail: posts + rail + wheel + lamp posts
      const x = CX - 5.4 + i * 3.6;
      part(new THREE.BoxGeometry(0.2, 1.15, 0.2), steel, x, 0.58, CZ + 1.6);
      part(new THREE.BoxGeometry(0.16, 0.16, 0.16), pink, x, 1.2, CZ + 1.6);
    }
    part(new THREE.BoxGeometry(13.5, 0.16, 0.16), steel, CX, 1.1, CZ + 1.6);
    part(new THREE.BoxGeometry(0.8, 0.12, 0.8), rust, CX, 1.28, CZ + 1.6);
    part(new THREE.TorusGeometry(0.32, 0.07, 8, 16), pink, CX, 1.6, CZ + 1.6, 0, 0, Math.PI / 2);
    part(new THREE.BoxGeometry(0.3, 2.2, 0.3), steel, CX - 6.4, 1.1, CZ - 1.6);
    part(new THREE.BoxGeometry(0.5, 0.3, 0.5), warm, CX - 6.4, 2.35, CZ - 1.6);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      this.pipeMesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.5, metalness: 0.6 }));
      this.pipeMesh.castShadow = false; this.pipeMesh.receiveShadow = true;
      this.pipeMesh.matrixAutoUpdate = false; this.pipeMesh.updateMatrix();
      this.pipeMesh.visible = false;
      this.group.add(this.pipeMesh);
    }
    // Pressure lamp: one unique emissive material, animated in update.
    this.lampMesh = new THREE.Mesh(new THREE.SphereGeometry(0.34, 14, 10), this.lampMat);
    this.lampMesh.position.set(CX - 6.4, 2.65, CZ - 1.6);
    this.lampMesh.castShadow = false;
    this.group.add(this.lampMesh);
    props.add(this.group, 'neon', { x: CX, y: 4.2, z: CZ + 3.4, rotY: Math.PI, text: 'WATER', color: pink });
    props.add(this.group, 'lamp', { x: CX - 5.5, z: CZ + 3, color: warm });
    props.add(this.group, 'floodlight', { x: CX + 5.5, z: CZ + 3, rotY: Math.PI, color: cyan });
    props.add(this.group, 'cones', { x: CX - 4, z: CZ + 3.6, rotY: 0.4, color: pink });
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private audio(file: string, volume = 0.5) {
    (this.game as any).audio?.play(file, { volume, position: _v.set(CX, 1, CZ) });
  }

  private inHours() { const h = this.game.gfx.timeOfDay; return h >= 8 && h < 22; }

  start() {
    if (this.live || this.disposed) return;
    this.live = true; this.caps = 0; this.elapsed = 0; this.checkAcc = 0;
    this.timeLeft = 60 + Math.random() * 30;
    this.pressureHold = true; this.pressure = 1;
    if (this.pipeMesh) this.pipeMesh.visible = true;
    this.puddle.setVisible(true);
    this.game.hud.toast('WATER MAIN BURST', 'Cap it only while the pressure holds');
    this.audio('/assets/audio/kenney-interface-sounds/drop_002.ogg', 0.5);
  }

  stop() {
    if (!this.live) return;
    this.live = false;
    if (this.pipeMesh) this.pipeMesh.visible = false;
    this.puddle.setVisible(false);
    for (let i = 0; i < 12; i++) _m.makeTranslation(0, -10, 0), this.splash.setMatrixAt(i, _m);
    this.splash.instanceMatrix.needsUpdate = true;
    this.setHud('');
    this.nextAuto = this.game.time + 360;
  }

  busy() { return this.live; }

  private cap() {
    if (!this.live || this.disposed) return;
    if (this.pressureHold) {
      this.caps++;
      this.audio('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', 0.6);
      this.game.hud.toast('CAPPED', `${this.caps}/${NEED} caps - pressure held`);
      if (this.caps >= NEED) {
        this.game.bus.emit('cash', { amount: PAY.job, reason: 'water main caps' });
        this.game.hud.toast('MAIN CAPPED', `+${PAY.job} dollars - six caps on the pressure`);
        this.audio('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', 0.6);
        this.stop();
      }
    } else {
      this.timeLeft = Math.max(0, this.timeLeft - 10);
      this.audio('/assets/audio/kenney-interface-sounds/error_004.ogg', 0.6);
      this.game.hud.toast('DEAD PRESSURE', '-10 seconds - wait for the pressure to hold');
      if (this.timeLeft <= 0) { this.game.hud.toast('PRESSURE LOST', `${this.caps}/${NEED} caps`); this.stop(); }
    }
  }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    if (dx * dx + dz * dz > NEAR * NEAR) { this.group.visible = false; return; }
    this.group.visible = true;
    const d = Math.min(dt, 0.05);
    // Auto-start every 6 real minutes, 08:00-22:00 only (1 Hz gate).
    this.autoAcc += d;
    if (!this.live && this.autoAcc >= 1) {
      this.autoAcc = 0;
      if (this.inHours() && this.game.time >= this.nextAuto) this.start();
    }
    // Pressure lamp: cyan pulsing while holding, pink flat while dead / idle dim.
    const phase = this.live ? (this.pressureHold ? 1 : 0) : -1;
    if (phase !== this.lastPhase) {
      this.lastPhase = phase;
      this.lampMat.emissive.setHex(this.live && !this.pressureHold ? 0xff2e88 : 0x2ee6ff);
    }
    this.lampMat.emissiveIntensity = this.live
      ? (this.pressureHold ? 1.8 + Math.sin(this.game.time * 12) * 0.9 : 0.5)
      : 0.45;
    if (this.ped && dx * dx + dz * dz < 120 * 120) this.ped.update(dt);
    if (!this.live) {
      const p = this.game.player.position;
      if (!this.game.dead && this.inHours() && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 64) {
        (this.game as any).interact?.offer({
          id: 'water-main-start', x: CX, y: 1, z: CZ, r: 8, priority: 3,
          label: `Cap the burst main - ${NEED} caps, ${PAY.job} dollars`,
          act: () => this.start(),
        });
      }
      return;
    }
    this.elapsed += d;
    this.timeLeft -= d;
    this.game.frameBlips.push(this.blip);
    // 10 Hz pressure check only while live: rain keeps the main charged a touch longer.
    this.checkAcc += d;
    if (this.checkAcc >= 0.1) {
      this.checkAcc = 0;
      const rain = (this.game as any).weather?.raining === true;
      const hold = rain ? HOLD_S + 0.8 : HOLD_S;
      const cyc = hold + VENT_S;
      const t = this.elapsed % cyc;
      this.pressureHold = t < hold;
      this.pressure = this.pressureHold ? Math.min(1, (hold - t) / 0.6 + 0.35) : Math.max(0, 1 - t / VENT_S);
      if (this.timeLeft <= 0) {
        this.game.hud.toast('RUPTURE OVER', `${this.caps}/${NEED} caps`);
        this.stop();
        return;
      }
      this.setHud(this.pressureHold
        ? `CAP NOW ${this.caps}/${NEED} - pressure holds - ${Math.ceil(this.timeLeft)}s`
        : `PRESSURE DEAD ${this.caps}/${NEED} - ${Math.ceil(this.timeLeft)}s`);
    }
    // Splash only while the pressure holds: droplets arc out of the jet stub.
    for (let i = 0; i < 12; i++) {
      if (!this.pressureHold) { _m.makeTranslation(0, -10, 0); }
      else {
        const ph = (this.game.time * 1.7 + i * 0.37) % 1; // 0..1 up and down
        const ang = i * 2.39996;
        const r = 0.4 + ph * 1.9;
        _e.set(0, 0, 0); _q.setFromEuler(_e);
        _v.set(CX + Math.cos(ang) * r, Math.sin(ph * Math.PI) * 1.6 + 0.5, CZ + Math.sin(ang) * r * 0.7);
        _s.setScalar(1 - ph * 0.5);
        _m.compose(_v, _q, _s);
      }
      this.splash.setMatrixAt(i, _m);
    }
    this.splash.instanceMatrix.needsUpdate = true;
    this.ring.setColor(this.pressureHold ? 0x2ee6ff : 0xff2e88);
    const p = this.game.player.position;
    if (!this.game.dead && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 576) {
      (this.game as any).interact?.offer({
        id: 'water-main-cap', x: CX, y: 1, z: CZ, r: 24, priority: 4,
        label: this.pressureHold ? `Cap the main - ${this.caps}/${NEED}, ${PAY.job} dollars` : `Cap - dead pressure, -10s`,
        act: () => this.cap(),
      });
    }
  }

  debug() {
    return { active: this.live, visible: this.group.visible, caps: this.caps, pressureHold: this.pressureHold, pressure: Number(this.pressure.toFixed(2)), timeLeft: Math.max(0, Math.ceil(this.timeLeft)), inHours: this.inHours() };
  }

  dispose() {
    this.disposed = true;
    this.stop();
    this.splash.dispose();
    this.ring.remove();
    this.puddle.remove();
    this.hud?.remove();
    this.game.gfx.scene.remove(this.group);
    if (this.pipeMesh) this.pipeMesh.geometry.dispose();
    if (this.lampMesh) this.lampMesh.geometry.dispose();
    this.lampMat.dispose();
    delete (this.game as any).neonStripWaterMainRupture;
  }
}

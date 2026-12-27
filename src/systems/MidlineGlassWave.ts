import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';

/**
 * The Midline Glass Wave - the whole glass street only breathes while every tower still glows in step.
 * Six glass towers stand on the pavement east of street x = 82. You never chase one tower: a tower
 * only tunes while a neighbour glows, so the wave locks by chaining neighbours into step. Six clean
 * locks bank PAY.gig and clear heat. The glow wash stays on the pavement; the lanes stay free.
 */
const CX = 94, CZ = 94;
const NEAR = 300;
const TOWERS = 6, SPACING = 3, FIRST_Z = CZ - 7.5;
const RUN_S = 180, NEED = 6, GLOW_AT = 0.45, LOCK_AT = 0.35;
const STEEL = 0x5a5e64, GLASS = 0x7fb8d8, GLASS_DK = 0x2e4a5e, AMBER = 0xffb02e, DARK = 0x22262c;
const _m = new THREE.Matrix4();
const _c = new THREE.Color();
const _pos = new THREE.Vector3();

function tinted(w: number, h: number, d: number, x: number, y: number, z: number, hex: number): THREE.BufferGeometry {
  const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
  g.translate(x, y, z);
  const c = new THREE.Color(hex), n = g.attributes.position.count, arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return g;
}

export class MidlineGlassWave implements System {
  static anchor = { x: CX, z: CZ, r: 55 };
  private group = new THREE.Group();
  private disposed = false;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ffb02e', size: 9, job: true };
  private orbs!: InstBatch;
  private lampMat = mats.unique({ color: 0x2a1c00, emissive: 0xffb02e, emissiveIntensity: 1.2, roughness: 0.4, metalness: 0.4 });
  private washMat = mats.uniqueBasic({ color: 0xffa52e, transparent: true, opacity: 0, depthWrite: false });
  private wash: THREE.Mesh;
  private lampMesh: THREE.Mesh;
  private geos: THREE.BufferGeometry[] = [];
  private ped: CharacterModel | null = null;
  private car: Vehicle | null = null;
  private live = false;
  private timeLeft = 0;
  private locks = 0;
  private phase = 0;
  private stepAcc = 0;
  private offsets = new Float32Array(TOWERS);
  private tuneCd = new Float32Array(TOWERS);
  private glowBucket = new Int8Array(TOWERS).fill(-1);

  constructor(private game: Game) {
    (game as any).midlineGlassWave = this;
    this.group.name = 'midline-glass-wave';
    this.group.userData.hero = true;
    game.gfx.scene.add(this.group);
    this.build();
    this.wash = new THREE.Mesh(new THREE.PlaneGeometry(6, 24).rotateX(-Math.PI / 2), this.washMat);
    this.wash.position.set(94.5, 0.06, CZ);
    this.wash.renderOrder = 1;
    this.group.add(this.wash);
    this.geos.push(this.wash.geometry);
    this.lampMesh = new THREE.Mesh(new THREE.BoxGeometry(0.55, 0.55, 0.55), this.lampMat);
    this.lampMesh.position.set(95.8, 2.3, CZ);
    this.lampMesh.userData.hero = true;
    this.group.add(this.lampMesh);
    this.geos.push(this.lampMesh.geometry);
    this.buildProps();
    this.spawnPed();
    this.spawnCar();
    this.resetOffsets(true);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
  }

  private build() {
    const parts: THREE.BufferGeometry[] = [];
    for (let i = 0; i < TOWERS; i++) {
      const z = FIRST_Z + i * SPACING, x = CX;
      parts.push(tinted(2.2, 0.4, 2.2, x, 0.2, z, STEEL));           // plinth
      parts.push(tinted(1.8, 4.6, 0.16, x, 2.7, z, GLASS));          // glass face
      parts.push(tinted(1.7, 4.6, 0.1, x + 0.35, 2.7, z, GLASS_DK)); // second pane, offset
      for (const sx of [-0.95, 0.95]) for (const sz of [-0.95, 0.95])
        parts.push(tinted(0.13, 5.1, 0.13, x + sx, 2.55, z + sz, STEEL));
      parts.push(tinted(2.1, 0.28, 2.1, x, 5.15, z, DARK));          // cap
      parts.push(tinted(1.9, 0.2, 1.9, x, 4.86, z, AMBER));          // amber trim
      parts.push(tinted(0.5, 0.9, 0.5, x + 1.5, 0.45, z, GLASS_DK)); // foot cabinet
    }
    // wave rail: one low steel beam down the pavement, feet every 3 m, never into the lanes
    parts.push(tinted(0.28, 0.5, 21, 95.8, 1.05, CZ, STEEL));
    parts.push(tinted(0.34, 0.22, 21, 95.8, 1.42, CZ, AMBER));
    for (let i = 0; i < 7; i++) parts.push(tinted(0.24, 1.05, 0.24, 95.8, 0.53, CZ - 9 + i * 3, STEEL));
    parts.push(tinted(0.5, 0.35, 0.5, 95.8, 1.9, CZ, DARK));         // lamp post base
    parts.push(tinted(0.14, 1.1, 0.14, 95.8, 2.3, CZ, STEEL));      // lamp stalk
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.geos.push(geo);
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.35, metalness: 0.55 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
    this.orbs = inst.batch('orb', TOWERS, { owner: this.group, base: new THREE.Matrix4().makeScale(0.34, 0.34, 0.34) });
    for (let i = 0; i < TOWERS; i++) {
      _m.makeTranslation(CX, 5.55, FIRST_Z + i * SPACING);
      this.orbs.setMatrixAt(i, _m);
      this.orbs.setColorAt(i, _c.setHex(0x332200));
    }
  }

  private buildProps() {
    props.add(this.group, 'neon', { x: CX, y: 4.2, z: 84, rotY: -Math.PI / 2, text: 'WAVE', color: 0xffb02e });
    props.add(this.group, 'lamp', { x: 92.6, z: 90, color: 0xffd9a0 });
    props.add(this.group, 'floodlight', { x: 97.2, z: 98, rotY: -Math.PI / 2, color: 0xffb02e });
    props.add(this.group, 'stall', { x: 96.4, z: 102, rotY: -Math.PI / 2, text: 'GLASS CREW', color: 0xffb02e });
    props.add(this.group, 'sign', { x: 92.8, z: 102, rotY: -Math.PI / 2, text: 'GLASS WAVE', color: 0xffb02e });
  }

  private spawnPed() {
    try {
      const m = new CharacterModel(MODELS.man);
      m.applyLook(randomLook('worker', false, () => 0.31));
      m.object.position.set(95.8, 0, 91.2);
      m.object.rotation.y = -Math.PI / 2;
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.group.add(m.object);
      this.ped = m;
    } catch { /* ped is dressing only */ }
  }

  private spawnCar() {
    try {
      const kind = 'sedan' in VEHICLE_SPECS ? 'sedan' : 'sports';
      this.car = this.game.spawnVehicle(kind, new THREE.Vector3(88.5, 0.9, CZ), 0, 0xd8a02e);
      this.car.input.handbrake = true;
    } catch { this.car = null; }
  }

  private resetOffsets(seed: boolean) {
    for (let i = 0; i < TOWERS; i++) {
      this.offsets[i] = seed && i === 0 ? 0.08 : (Math.random() * 1.5 + 0.35) * (Math.random() < 0.5 ? -1 : 1);
      this.glowBucket[i] = -1;
    }
  }

  busy() { return this.live; }

  start() {
    if (this.live || this.disposed) return;
    if (!charge(this.game, PAY.petty, 'glass wave lock')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars needed`);
      return;
    }
    this.live = true; this.timeLeft = RUN_S; this.locks = 0;
    this.resetOffsets(false);
    this.offsets[0] = 0.08; // one tower starts lit so the chain can begin
    this.game.bus.emit('mission', { kind: 'start', id: 'midline-glass-wave', text: `Tune the towers into step - ${NEED} clean locks` });
    this.game.hud.toast('GLASS WAVE', `Tune a tower while a neighbour glows - ${RUN_S} seconds`);
    this.playSound('bong_001.ogg', 0.55);
  }

  stop() {
    if (!this.live) return;
    this.live = false; this.timeLeft = 0;
    this.washMat.opacity = 0;
    this.setHud('');
    this.game.bus.emit('mission', { kind: 'abandon', id: 'midline-glass-wave' });
  }

  private tune(i: number) {
    if (!this.live || this.disposed || this.tuneCd[i] > 0) return;
    this.tuneCd[i] = 0.45;
    const leftGlow = i > 0 && Math.abs(this.offsets[i - 1]) < GLOW_AT;
    const rightGlow = i < TOWERS - 1 && Math.abs(this.offsets[i + 1]) < GLOW_AT;
    if (leftGlow || rightGlow) {
      this.offsets[i] *= 0.32;
      if (Math.abs(this.offsets[i]) < 0.12) this.offsets[i] = 0;
      this.playSound('confirmation_001.ogg', 0.5);
    } else {
      this.timeLeft = Math.max(0, this.timeLeft - 10);
      this.offsets[i] += (Math.random() < 0.5 ? -1 : 1) * 0.16;
      this.game.hud.toast('DARK NEIGHBOUR', '-10 seconds - wait for a neighbour to glow');
      this.playSound('error_004.ogg', 0.45);
    }
  }

  private finishLock() {
    this.locks++;
    try { this.game.wanted.addHeat(-25); } catch { /* wanted optional */ }
    this.playSound('confirmation_001.ogg', 0.7);
    if (this.locks >= NEED) {
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'glass wave banked' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'midline-glass-wave', text: `Glass wave banked - +${PAY.gig} dollars` });
      this.game.hud.toast('WAVE BANKED!', `+${PAY.gig} dollars, heat cleared`);
      this.stop();
      return;
    }
    this.game.hud.toast('LOCKED IN STEP', `${this.locks}/${NEED} - 25 heat cleared`);
    this.resetOffsets(false);
    this.offsets[0] = 0.08;
  }

  private stepCheck() {
    for (let i = 0; i < TOWERS; i++) this.offsets[i] += (Math.random() - 0.5) * 0.05; // slow drift: neighbours keep slipping
    let all = true;
    for (let i = 0; i < TOWERS; i++) if (Math.abs(this.offsets[i]) >= LOCK_AT) { all = false; break; }
    if (all) this.finishLock();
  }

  private playSound(file: string, volume: number) {
    try { (this.game as any).audio?.play(`/assets/audio/kenney-interface-sounds/${file}`, { volume, position: _pos.set(CX, 2, CZ) }); } catch { /* audio optional */ }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    if (this.disposed) return;
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const far = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 > NEAR * NEAR;
    this.group.visible = !far;
    if (far) { this.setHud(''); return; }
    this.phase += d * 1.7;
    if (this.live) {
      this.timeLeft -= d;
      for (let i = 0; i < TOWERS; i++) this.tuneCd[i] = Math.max(0, this.tuneCd[i] - d);
      this.stepAcc += d;
      if (this.stepAcc >= 0.1) { this.stepAcc = 0; this.stepCheck(); }
      if (this.live && this.timeLeft <= 0) {
        this.game.bus.emit('mission', { kind: 'fail', id: 'midline-glass-wave', text: 'The wave fell out of step' });
        this.game.hud.toast('WAVE LOST', `${this.locks}/${NEED} locks - tune neighbours, not singles`);
        this.stop();
      }
    }
    // glow: a tower breathes with the wave when its offset is near zero, flickers when it is not
    for (let i = 0; i < TOWERS; i++) {
      const flick = 0.5 + 0.5 * Math.sin(this.phase * 3 + i * 1.7 + Math.abs(this.offsets[i]) * 6);
      const glow = Math.max(0, 1 - Math.abs(this.offsets[i]) / 1.6) * (0.55 + 0.45 * flick);
      const bucket = Math.round(glow * 4);
      if (bucket !== this.glowBucket[i]) {
        this.glowBucket[i] = bucket;
        this.orbs.setColorAt(i, _c.setHex(glow > 0.45 ? 0xffb02e : 0x553d14).multiplyScalar(0.3 + glow));
      }
    }
    this.lampMat.emissiveIntensity = this.live ? 1.4 + Math.sin(this.phase * 2) * 0.9 : 0.9 + Math.sin(this.phase * 2) * 0.3;
    this.washMat.opacity = this.live ? 0.1 + 0.07 * (0.5 + 0.5 * Math.sin(this.phase * 2)) : 0;
    if (this.ped && (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < 120 * 120) this.ped.update(d);
    if (this.live) this.game.frameBlips.push(this.blip);
    // offers: one start offer, or one tap offer per tower while live
    const p = this.game.player.position;
    if (!this.game.dead && !this.game.player.vehicle) {
      if (!this.live) {
        if ((p.x - CX) ** 2 + (p.z - CZ) ** 2 < 16)
          (this.game as any).interact?.offer({ id: 'midline-glass-wave-start', x: CX, y: 1, z: CZ, r: 4, priority: 4, label: `Start the glass wave - ${PAY.petty} dollars`, act: () => this.start() });
      } else {
        for (let i = 0; i < TOWERS; i++) {
          const z = FIRST_Z + i * SPACING;
          if ((p.x - CX) ** 2 + (p.z - z) ** 2 < 10.2)
            (this.game as any).interact?.offer({ id: `midline-glass-wave-tune-${i}`, x: CX, y: 1, z, r: 3.2, priority: 5, label: `Tune tower ${i + 1}`, act: () => this.tune(i) });
        }
      }
    }
    this.setHud(this.live ? `GLASS WAVE ${this.locks}/${NEED} locks - ${Math.ceil(this.timeLeft)}s left` : '');
  }

  debug() {
    return { active: this.live, visible: this.group.visible, locks: this.locks, timeLeft: Math.round(this.timeLeft), towers: TOWERS };
  }

  dispose() {
    this.disposed = true;
    this.live = false;
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) { try { this.game.removeVehicle(this.car); } catch { /* already gone */ } }
    this.car = null;
    this.orbs?.dispose();
    this.ped = null;
    this.hud?.remove();
    this.game.gfx.scene.remove(this.group);
    for (const g of this.geos) g.dispose();
    this.lampMat.dispose();
    this.washMat.dispose();
    delete (this.game as any).midlineGlassWave;
  }
}

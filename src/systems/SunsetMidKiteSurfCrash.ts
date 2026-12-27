/**
 * S4300 - The Sunset Mid Kite-Surf Crash. The break is the pop: a board only
 * pops clean while the wave is still breaking, so you pop on the break and
 * never in flat water. Dry-sand props east of the waterline at -50, 590;
 * the wave and board appear in the water only while a crash is live.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = -50, CZ = 590, GY = 0;
const NEAR = 300, NEED = 6, CYCLE = 4.0, BREAK = 1.8, AUTO_EVERY = 360;
const CORAL = 0xff6a5c, TURQ = 0x2fd8c8, SAND = 0xe8d6a8, FOAM = 0xf4fbfb, DARK = 0x24404a;
const _c = new THREE.Color();

function tint(geo: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = geo.attributes.position.count;
  const col = new Float32Array(n * 3);
  _c.setHex(hex);
  for (let i = 0; i < n; i++) { col[i * 3] = _c.r; col[i * 3 + 1] = _c.g; col[i * 3 + 2] = _c.b; }
  geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
  return geo;
}

export class SunsetMidKiteSurfCrash implements System {
  static anchor = { x: CX, z: CZ, r: 40 };
  private group = new THREE.Group();
  private disposed = false;
  private live = false;
  private breaking = false;
  private poppedThisBreak = false;
  private clean = 0;
  private elapsed = 0;
  private timeLeft = 0;
  private checkAcc = 0;
  private nextAuto = 0;
  private lastRingColor = -1;
  private lastHud = '';
  private hud: HTMLDivElement | null = null;
  private blip: Blip = { x: CX, z: CZ, color: '#2fd8c8', size: 9 };
  private ring: InstHandle | null = null;
  private wave: THREE.Mesh | null = null;
  private lampMat: THREE.MeshStandardMaterial | null = null;
  private rider: CharacterModel | null = null;
  private car: Vehicle | null = null;
  private myGeos: THREE.BufferGeometry[] = [];
  private myMats: THREE.Material[] = [];

  constructor(private game: Game) {
    (game as any).sunsetMidKiteSurfCrash = this;
    this.group.name = 'sunset-mid-kite-surf-crash';
    game.gfx.scene.add(this.group);
    this.buildWave();
    this.buildLamp();
    this.ring = inst.add('ring', { x: -43, y: GY + 0.06, z: CZ, scale: 3, color: TURQ, owner: this.group });
    props.add(this.group, 'neon', { x: -43, y: GY + 4.2, z: CZ - 4, rotY: Math.PI / 2, text: 'POP', color: TURQ });
    props.add(this.group, 'lamp', { x: -42, y: GY, z: CZ + 5 });
    props.add(this.group, 'floodlight', { x: -44, y: GY, z: CZ - 6, rotY: Math.PI / 2 });
    props.add(this.group, 'cones', { x: -42, y: GY, z: CZ + 2 });
    this.spawnCar();
    this.buildRider();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed) this.stop(false); });
  }

  private spawnCar() {
    const v = this.game.spawnVehicle('sedan', new THREE.Vector3(-36, GY + 0.9, CZ + 6), Math.PI / 2, TURQ);
    v.input.handbrake = true;
    this.car = v;
  }

  private buildRider() {
    const m = new CharacterModel(MODELS.woman);
    m.applyLook(randomLook('beach', true, () => 0.43));
    m.object.position.set(-43, GY, CZ + 1);
    m.object.rotation.y = -Math.PI / 2;
    m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
    this.group.add(m.object);
    this.rider = m;
  }

  private buildWave() {
    const parts: THREE.BufferGeometry[] = [];
    const part = (geo: THREE.BufferGeometry, hex: number, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0) => {
      const g = geo.toNonIndexed();
      if (rx) g.rotateX(rx); if (ry) g.rotateY(ry); if (rz) g.rotateZ(rz);
      g.translate(x, y, z);
      parts.push(tint(g, hex));
    };
    // Wave lip: stepped face rising westward, foam cap curling over the top.
    part(new THREE.BoxGeometry(1.2, 0.5, 9), TURQ, -56.5, 0.25, CZ);
    part(new THREE.BoxGeometry(1.1, 0.9, 8.4), TURQ, -55.4, 0.45, CZ);
    part(new THREE.BoxGeometry(1.0, 1.3, 7.8), 0x3fc8d8, -54.4, 0.65, CZ);
    part(new THREE.BoxGeometry(0.9, 1.7, 7.2), FOAM, -53.5, 0.85, CZ);
    part(new THREE.BoxGeometry(0.7, 0.5, 6.6), FOAM, -52.9, 1.35, CZ, 0, 0, -0.35);
    part(new THREE.BoxGeometry(0.8, 0.25, 6.2), SAND, -52.2, 1.55, CZ, 0, 0, -0.6);
    // Board rail: deck on the face, coral rails and a turquoise nose.
    part(new THREE.BoxGeometry(0.18, 0.14, 3.4), TURQ, -53.2, 1.05, CZ, 0, 0, 0.12);
    part(new THREE.BoxGeometry(0.2, 0.22, 0.3), CORAL, -53.2, 1.15, CZ - 1.55, 0, 0, 0.12);
    part(new THREE.BoxGeometry(0.2, 0.22, 0.3), CORAL, -53.2, 1.15, CZ + 1.55, 0, 0, 0.12);
    part(new THREE.BoxGeometry(0.3, 0.1, 0.5), CORAL, -53.0, 1.02, CZ, 0, 0, 0.12);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.myGeos.push(geo);
    this.wave = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.6, metalness: 0.1 }));
    this.wave.castShadow = false;
    this.wave.visible = false;
    this.group.add(this.wave);
  }

  private buildLamp() {
    this.lampMat = mats.unique({ color: 0x0c2a30, emissive: TURQ, emissiveIntensity: 1.2, roughness: 0.4 });
    this.myMats.push(this.lampMat);
    const geo = new THREE.SphereGeometry(0.36, 12, 10);
    this.myGeos.push(geo);
    const lamp = new THREE.Mesh(geo, this.lampMat);
    lamp.position.set(-43, GY + 5.6, CZ - 4);
    lamp.castShadow = false;
    this.group.add(lamp);
  }

  busy(): boolean { return this.live; }

  start() {
    if (this.live || this.disposed) return;
    this.live = true;
    this.clean = 0;
    this.elapsed = 0;
    this.checkAcc = 0;
    this.breaking = true;
    this.poppedThisBreak = false;
    this.timeLeft = 60 + Math.random() * 30;
    if (this.wave) this.wave.visible = true;
    if (this.rider) { this.rider.object.position.set(-53.2, GY + 1.15, CZ); this.rider.object.rotation.y = Math.PI / 2; }
    this.game.bus.emit('mission', { kind: 'start', id: 'sunset-mid-kite-surf-crash', text: `Pop on the break: 6 clean pops pay ${PAY.job} dollars` });
    this.game.hud.toast('KITE-SURF CRASH', 'Pop only while the wave breaks');
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/drop_002.ogg', { volume: 0.45, position: { x: CX, y: 1, z: CZ } }); } catch { /* optional */ }
  }

  stop(banked: boolean) {
    if (!this.live) return;
    this.live = false;
    this.breaking = false;
    if (this.wave) this.wave.visible = false;
    if (this.rider) { this.rider.object.position.set(-43, GY, CZ + 1); this.rider.object.rotation.y = -Math.PI / 2; }
    this.setHud('');
    if (!banked) this.game.bus.emit('mission', { kind: 'fail', id: 'sunset-mid-kite-surf-crash', text: `Crash over - ${this.clean}/${NEED} clean pops` });
  }

  private pop() {
    if (!this.live || this.disposed) return;
    if (this.breaking && !this.poppedThisBreak) {
      this.poppedThisBreak = true;
      this.clean++;
      this.game.hud.toast(`CLEAN POP ${this.clean}/${NEED}`, 'Caught the break');
      try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.45, position: { x: CX, y: 1, z: CZ } }); } catch { /* optional */ }
      if (this.clean >= NEED) {
        this.game.bus.emit('cash', { amount: PAY.job, reason: 'sunset mid kite-surf crash - 6 clean pops' });
        this.game.hud.toast('CRASH BANKED', `+${PAY.job} dollars - six clean pops`);
        this.game.bus.emit('mission', { kind: 'pass', id: 'sunset-mid-kite-surf-crash', text: `6 clean pops - +${PAY.job} dollars` });
        this.stop(true);
      }
    } else if (!this.breaking) {
      this.timeLeft = Math.max(0, this.timeLeft - 10);
      this.game.hud.toast('FLAT WATER', '-10 s - pop only while the wave breaks');
      try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.4, position: { x: CX, y: 1, z: CZ } }); } catch { /* optional */ }
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const dxc = cam.x - CX, dzc = cam.z - CZ;
    this.group.visible = dxc * dxc + dzc * dzc <= NEAR * NEAR;
    if (!this.group.visible) return;
    const p = this.game.player.position;
    const pNear = (p.x + 43) ** 2 + (p.z - CZ) ** 2 < 121;
    if (pNear) this.game.frameBlips.push(this.blip);
    if (!this.live) {
      const h = this.game.gfx.timeOfDay;
      if (this.game.time >= this.nextAuto && h >= 10 && h < 17) { this.nextAuto = this.game.time + AUTO_EVERY; this.start(); }
      if (!this.game.player.vehicle && !this.game.dead && pNear) {
        (this.game as any).interact?.offer({
          id: 'sunset-mid-kite-join', x: -43, y: 1, z: CZ, r: 8, priority: 5,
          label: `Join kite-surf crash - 6 clean pops pay ${PAY.job} dollars`,
          act: () => this.start(),
        });
        this.setHud(`Kite-surf crash - 6 clean pops pay ${PAY.job} dollars`);
      } else this.setHud('');
      return;
    }
    this.elapsed += d;
    this.timeLeft -= d;
    if (this.timeLeft <= 0) { this.timeLeft = 0; this.game.hud.toast('TIME UP', `${this.clean}/${NEED} clean pops`); this.stop(false); return; }
    this.checkAcc += d;
    if (this.checkAcc >= 0.1) {
      this.checkAcc = 0;
      const phase = this.elapsed % CYCLE;
      const wasBreaking = this.breaking;
      this.breaking = phase < BREAK;
      if (this.breaking && !wasBreaking) this.poppedThisBreak = false;
    }
    if (this.wave) {
      const phase = this.elapsed % CYCLE;
      this.wave.position.y = this.breaking ? 0.15 + Math.sin(phase * 6) * 0.08 : Math.sin(this.game.time * 0.9) * 0.04;
      this.wave.rotation.z = this.breaking ? -0.08 + (this.elapsed % CYCLE) * 0.03 : 0;
    }
    if (!this.game.player.vehicle && !this.game.dead && pNear) {
      (this.game as any).interact?.offer({
        id: 'sunset-mid-kite-pop', x: -43, y: 1, z: CZ, r: 8, priority: 6,
        label: this.breaking ? (this.poppedThisBreak ? 'Wave breaking' : 'POP ON THE BREAK') : 'Pop in flat water -10 s',
        act: () => this.pop(),
      });
      this.setHud(`KITE POP ${this.clean}/${NEED} - ${this.breaking ? 'BREAKING - POP NOW' : 'FLAT - WAIT'} - ${Math.ceil(this.timeLeft)}s`);
    } else this.setHud('');
    if (this.rider) this.rider.update(d);
    const wantRing = this.breaking ? CORAL : TURQ;
    if (this.ring && wantRing !== this.lastRingColor) { this.ring.setColor(wantRing); this.lastRingColor = wantRing; }
    if (this.lampMat) {
      this.lampMat.emissive.setHex(this.breaking ? CORAL : TURQ);
      this.lampMat.emissiveIntensity = this.breaking ? 1.7 + Math.sin(this.game.time * 10) * 0.6 : 1.1 + Math.sin(this.game.time * 3) * 0.25;
    }
  }

  debug() {
    return { active: this.live, visible: this.group.visible, breaking: this.breaking, clean: this.clean, timeLeft: Math.ceil(this.timeLeft) };
  }

  dispose() {
    this.disposed = true;
    this.live = false; this.breaking = false;
    this.ring?.remove(); this.ring = null;
    this.hud?.remove(); this.hud = null;
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) this.game.removeVehicle(this.car);
    this.car = null;
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    this.myGeos.length = 0;
    for (const m of this.myMats) m.dispose();
    this.myMats.length = 0;
    this.lampMat = null;
    this.rider = null;
    delete (this.game as any).sunsetMidKiteSurfCrash;
  }
}

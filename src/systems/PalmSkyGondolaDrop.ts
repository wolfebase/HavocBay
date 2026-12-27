import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';
import type { Vehicle } from '../entities/Vehicle';

const CX = 316, CZ = 464;
const PIVOT_Y = 9, CABLE_L = 7.2;
const NEAR = 300;
const RIDE_S = 180, NEED = 6, TAUT_ANGLE = 0.38;
const _v = new THREE.Vector3();
const _up = new THREE.Vector3(0, 1, 0);

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count, c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
function part(parts: THREE.BufferGeometry[], g: THREE.BufferGeometry, hex: number, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0) {
  if (rx) g.rotateX(rx);
  if (ry) g.rotateY(ry);
  if (rz) g.rotateZ(rz);
  g.translate(x, y, z);
  const n = g.index ? g.toNonIndexed() : g;
  n.deleteAttribute('uv');
  parts.push(tint(n, hex));
}

/** Palm Sky Gondola: the cable is the clock. The cabin only swings through the
 *  gold beam while the cable is taut (near the swing extremes), so you ride the
 *  pendulum and catch the light instead of chasing a ring. */
export class PalmSkyGondolaDrop implements System {
  static anchor = { x: CX, z: CZ, r: 60 };
  private group = new THREE.Group();
  private runGroup = new THREE.Group();
  private pivot = new THREE.Group();
  private gondola!: THREE.Mesh;
  private cable!: THREE.Mesh;
  private beam!: THREE.Mesh;
  private staticMat = mats.std({ vertexColors: true, roughness: 0.7, metalness: 0.25 });
  private beamMat = mats.unique({ color: 0xffc93c, emissive: 0xffb830, emissiveIntensity: 1.6, transparent: true, opacity: 0.25, depthWrite: false });
  private ring: InstHandle;
  private operator: CharacterModel;
  private car: Vehicle | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 8 };
  private geos: THREE.BufferGeometry[] = [];
  private disposed = false;
  private live = false;
  private timeLeft = 0;
  private catches = 0;
  private taut = false;
  private tautLatch = 0;
  private cableAcc = 0;
  private flash = 0;
  private lastBeamOp = -1;
  private lastTautColor = false;
  private lastGroupVis = true;
  private lastRunVis = false;
  private lastRingVis = true;
  private lastTheta = NaN;
  private lastBeamZ = NaN;

  constructor(private game: Game) {
    (game as any).palmSkyGondolaDrop = this;
    this.group.name = 'palm-sky-gondola-drop';
    this.runGroup.name = 'palm-sky-gondola-run';
    this.runGroup.visible = false;
    this.group.add(this.runGroup);
    game.gfx.scene.add(this.group);
    this.buildTower();
    this.buildGondola();
    this.buildBeam();
    props.add(this.group, 'neon', { x: 318.5, y: 4.2, z: 458.5, rotY: Math.PI / 2, text: 'GONDOLA', color: 0xffc93c });
    this.operator = new CharacterModel(MODELS.man);
    this.operator.applyLook(randomLook('worker', true, () => 0.31));
    this.operator.object.position.set(313.5, 0, 462.2);
    this.operator.object.rotation.y = 0.7;
    this.operator.whenReady.then(() => this.operator.play('idle', 0)).catch(() => {});
    this.runGroup.add(this.operator.object);
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 2.5, color: 0xffd23f, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
  }

  private merged(parts: THREE.BufferGeometry[], parent: THREE.Object3D): THREE.Mesh | null {
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return null;
    this.geos.push(geo);
    const mesh = new THREE.Mesh(geo, this.staticMat);
    mesh.castShadow = false;
    mesh.receiveShadow = true;
    parent.add(mesh);
    return mesh;
  }

  private buildTower() {
    const p: THREE.BufferGeometry[] = [];
    part(p, new THREE.BoxGeometry(2.4, 0.5, 2.4), 0x8a8f96, CX, 0.25, CZ);
    part(p, new THREE.BoxGeometry(0.45, PIVOT_Y, 0.45), 0x5a6068, CX - 0.7, PIVOT_Y / 2, CZ);
    part(p, new THREE.BoxGeometry(0.45, PIVOT_Y, 0.45), 0x5a6068, CX + 0.7, PIVOT_Y / 2, CZ);
    part(p, new THREE.BoxGeometry(2.2, 0.35, 2.2), 0x2a6fd8, CX, PIVOT_Y - 0.2, CZ);
    part(p, new THREE.BoxGeometry(2.5, 0.25, 2.5), 0xffc93c, CX, PIVOT_Y - 0.55, CZ);
    part(p, new THREE.CylinderGeometry(0.16, 0.16, 1.1, 8), 0xffc93c, CX, PIVOT_Y - 0.9, CZ);
    part(p, new THREE.BoxGeometry(0.35, 1.1, 0.35), 0x8a8f96, CX - 0.85, 0.55, CZ - 0.85);
    part(p, new THREE.BoxGeometry(0.35, 1.1, 0.35), 0x8a8f96, CX + 0.85, 0.55, CZ - 0.85);
    part(p, new THREE.BoxGeometry(0.35, 1.1, 0.35), 0x8a8f96, CX - 0.85, 0.55, CZ + 0.85);
    part(p, new THREE.BoxGeometry(0.35, 1.1, 0.35), 0x8a8f96, CX + 0.85, 0.55, CZ + 0.85);
    part(p, new THREE.BoxGeometry(3.6, 0.35, 0.35), 0x5a6068, CX - 1.8, 1.6, CZ - 1.35);
    part(p, new THREE.BoxGeometry(3.6, 0.35, 0.35), 0x5a6068, CX + 1.8, 1.6, CZ - 1.35);
    part(p, new THREE.BoxGeometry(3.6, 0.12, 1.1), 0x2a6fd8, CX, 2.9, CZ - 1.35);
    part(p, new THREE.BoxGeometry(3.6, 0.35, 1.15), 0x2a6fd8, CX, 2.6, CZ - 1.35);
    part(p, new THREE.BoxGeometry(3.6, 0.12, 0.08), 0xffc93c, CX, 2.48, CZ - 0.85);
    part(p, new THREE.BoxGeometry(3.6, 0.12, 0.08), 0xffc93c, CX, 2.48, CZ - 1.85);
    part(p, new THREE.BoxGeometry(2.4, 0.14, 0.9), 0x8a8f96, CX, 0.07, CZ - 3.1);
    part(p, new THREE.BoxGeometry(2.0, 0.14, 0.8), 0x8a8f96, CX, 0.2, CZ - 3.9);
    part(p, new THREE.BoxGeometry(1.6, 0.14, 0.7), 0x8a8f96, CX, 0.33, CZ - 4.65);
    part(p, new THREE.BoxGeometry(1.5, 0.9, 0.9), 0x6b4a2e, CX - 2.6, 0.45, CZ - 3.4);
    part(p, new THREE.BoxGeometry(1.5, 0.12, 0.95), 0xffc93c, CX - 2.6, 0.95, CZ - 3.4);
    part(p, new THREE.BoxGeometry(0.1, 0.6, 0.7), 0x9ad8ff, CX - 2.6, 0.6, CZ - 2.95);
    part(p, new THREE.BoxGeometry(1.1, 0.7, 1.1), 0x8a5a3a, CX - 4.6, 0.35, CZ - 2.2);
    part(p, new THREE.ConeGeometry(0.62, 0.7, 8), 0x3f8f3a, CX - 4.6, 1.05, CZ - 2.2);
    part(p, new THREE.BoxGeometry(1.1, 0.7, 1.1), 0x8a5a3a, CX + 4.6, 0.35, CZ - 2.2);
    part(p, new THREE.ConeGeometry(0.62, 0.7, 8), 0x3f8f3a, CX + 4.6, 1.05, CZ - 2.2);
    part(p, new THREE.BoxGeometry(1.1, 0.7, 1.1), 0x8a5a3a, CX - 4.6, 0.35, CZ + 3.4);
    part(p, new THREE.ConeGeometry(0.62, 0.7, 8), 0x3f8f3a, CX - 4.6, 1.05, CZ + 3.4);
    part(p, new THREE.BoxGeometry(1.1, 0.7, 1.1), 0x8a5a3a, CX + 4.6, 0.35, CZ + 3.4);
    part(p, new THREE.ConeGeometry(0.62, 0.7, 8), 0x3f8f3a, CX + 4.6, 1.05, CZ + 3.4);
    for (let i = 0; i < 4; i++) {
      part(p, new THREE.CylinderGeometry(0.09, 0.11, 0.85, 8), 0xffc93c, CX - 5.2 + i * 3.4, 0.43, CZ + 5.4);
      part(p, new THREE.SphereGeometry(0.14, 8, 6), 0xffd23f, CX - 5.2 + i * 3.4, 0.92, CZ + 5.4);
    }
    for (let i = 0; i < 5; i++) part(p, new THREE.BoxGeometry(1.0, 0.18, 0.3), 0x9a9a96, CX - 5.0 + i * 2.5, 0.09, CZ - 5.6);
    part(p, new THREE.BoxGeometry(0.12, 0.9, 0.12), 0x5a6068, CX - 2.2, 0.45, CZ + 1.8);
    part(p, new THREE.BoxGeometry(0.12, 0.9, 0.12), 0x5a6068, CX + 2.2, 0.45, CZ + 1.8);
    part(p, new THREE.BoxGeometry(4.6, 0.07, 0.07), 0xffc93c, CX, 0.92, CZ + 1.8);
    part(p, new THREE.BoxGeometry(0.12, 0.9, 0.12), 0x5a6068, CX - 2.2, 0.45, CZ - 1.8);
    part(p, new THREE.BoxGeometry(0.12, 0.9, 0.12), 0x5a6068, CX + 2.2, 0.45, CZ - 1.8);
    part(p, new THREE.BoxGeometry(4.6, 0.07, 0.07), 0xffc93c, CX, 0.92, CZ - 1.8);
    this.merged(p, this.group);
  }

  private buildGondola() {
    this.pivot.position.set(CX, PIVOT_Y, CZ);
    this.runGroup.add(this.pivot);
    const cableGeo = tint(new THREE.CylinderGeometry(0.045, 0.045, CABLE_L, 6), 0x2b2f36);
    this.geos.push(cableGeo);
    this.cable = new THREE.Mesh(cableGeo, this.staticMat);
    this.cable.position.y = -CABLE_L / 2;
    this.cable.castShadow = false;
    this.pivot.add(this.cable);
    const p: THREE.BufferGeometry[] = [];
    part(p, new THREE.BoxGeometry(1.7, 1.15, 1.5), 0xff6a3a, 0, -CABLE_L - 0.85, 0);
    part(p, new THREE.BoxGeometry(1.9, 0.12, 1.7), 0x2b2f36, 0, -CABLE_L - 0.35, 0);
    part(p, new THREE.BoxGeometry(1.9, 0.12, 1.7), 0xffc93c, 0, -CABLE_L - 1.5, 0);
    part(p, new THREE.BoxGeometry(1.4, 0.55, 0.1), 0x9ad8ff, 0, -CABLE_L - 0.85, 0.78);
    part(p, new THREE.BoxGeometry(1.4, 0.55, 0.1), 0x9ad8ff, 0, -CABLE_L - 0.85, -0.78);
    part(p, new THREE.BoxGeometry(0.1, 0.55, 1.4), 0x9ad8ff, 0.83, -CABLE_L - 0.85, 0);
    part(p, new THREE.BoxGeometry(0.1, 0.55, 1.4), 0x9ad8ff, -0.83, -CABLE_L - 0.85, 0);
    part(p, new THREE.ConeGeometry(1.15, 0.7, 4), 0x2a6fd8, 0, -CABLE_L - 0.05, 0, 0, Math.PI / 4);
    part(p, new THREE.BoxGeometry(0.12, 0.5, 0.12), 0x2b2f36, -0.75, -CABLE_L - 0.15, 0.6);
    part(p, new THREE.BoxGeometry(0.12, 0.5, 0.12), 0x2b2f36, 0.75, -CABLE_L - 0.15, 0.6);
    part(p, new THREE.BoxGeometry(0.12, 0.5, 0.12), 0x2b2f36, -0.75, -CABLE_L - 0.15, -0.6);
    part(p, new THREE.BoxGeometry(0.12, 0.5, 0.12), 0x2b2f36, 0.75, -CABLE_L - 0.15, -0.6);
    part(p, new THREE.SphereGeometry(0.22, 10, 8), 0xffd23f, 0, -CABLE_L - 1.65, 0);
    const mesh = this.merged(p, this.pivot);
    if (mesh) { this.gondola = mesh; mesh.userData.noBatch = true; }
  }

  private buildBeam() {
    const geo = new THREE.CylinderGeometry(0.55, 0.85, 9.5, 12, 1, true);
    this.geos.push(geo);
    this.beam = new THREE.Mesh(geo, this.beamMat);
    this.beam.position.set(CX, 4.75, CZ);
    this.beam.castShadow = false;
    this.beam.renderOrder = 5;
    this.runGroup.add(this.beam);
  }

  start() {
    if (this.live || this.disposed) return;
    if (!charge(this.game, PAY.petty, 'palm sky gondola ride')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars for the ride`);
      return;
    }
    this.live = true;
    if (!this.lastRunVis) { this.lastRunVis = true; this.runGroup.visible = true; }
    this.timeLeft = RIDE_S;
    this.catches = 0;
    this.taut = false;
    this.tautLatch = 0;
    this.cableAcc = 0;
    this.car = this.game.spawnVehicle('sedan', new THREE.Vector3(321.5, 0.9, 470), Math.PI, 0x2a6fd8);
    this.car.input.handbrake = true;
    this.game.bus.emit('mission', { kind: 'start', id: 'palm-sky-gondola', text: 'Catch the beam 6 times while the cable is taut' });
    this.game.hud.toast('GONDOLA RIDE', `Catch the beam ${NEED} times - hold while the cable is taut`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5, position: _v.set(CX, 2, CZ) });
  }

  private removeCar() {
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) this.game.removeVehicle(this.car);
    this.car = null;
  }

  stop() {
    if (!this.live) return;
    this.live = false;
    if (this.lastRunVis) { this.lastRunVis = false; this.runGroup.visible = false; }
    this.removeCar();
    this.setHud('');
    if (!this.lastRingVis) { this.lastRingVis = true; this.ring.setVisible(true); }
    this.lastTautColor = false;
    this.ring.setColor(0xffd23f);
  }

  busy() { return this.live; }

  private catchBeam() {
    if (!this.live) return;
    if (this.tautLatch > 0) {
      this.catches++;
      this.flash = 1;
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/drop_002.ogg', { volume: 0.5, position: _v.set(CX, 2, CZ) });
      if (this.catches >= NEED) {
        this.game.bus.emit('cash', { amount: PAY.gig, reason: 'palm sky gondola - six beam catches' });
        this.game.bus.emit('mission', { kind: 'pass', id: 'palm-sky-gondola', text: `Six beam catches - +${PAY.gig} dollars` });
        this.game.hud.toast('BEAM MASTER', `+${PAY.gig} dollars - six catches`);
        this.stop();
        return;
      }
      this.game.hud.toast('BEAM CAUGHT', `${this.catches}/${NEED} - cable taut`);
    } else {
      this.timeLeft = Math.max(0, this.timeLeft - 10);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.45, position: _v.set(CX, 2, CZ) });
      this.game.hud.toast('SLACK CABLE', '-10 seconds - wait for the swing peak');
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    if ((cam.x - CX) * (cam.x - CX) + (cam.z - CZ) * (cam.z - CZ) > NEAR * NEAR) {
      const pp = this.game.player.position;
      if ((pp.x - CX) * (pp.x - CX) + (pp.z - CZ) * (pp.z - CZ) > 60 * 60) {
        if (this.lastGroupVis) { this.lastGroupVis = false; this.group.visible = false; }
        return;
      }
    }
    if (this.disposed) return;
    if (!this.lastGroupVis) { this.lastGroupVis = true; this.group.visible = true; }
    if (this.live !== this.lastRunVis) { this.lastRunVis = this.live; this.runGroup.visible = this.live; }
    if (!this.lastRingVis) { this.lastRingVis = true; this.ring.setVisible(true); }
    const d = Math.min(dt, 0.05);
    if (!this.live) {
      const p = this.game.player;
      if (!p.vehicle && !this.game.dead && (p.position.x - CX) ** 2 + (p.position.z - CZ) ** 2 < 49) {
        (this.game as any).interact?.offer({
          id: 'palm-sky-gondola-start', x: CX, y: 1, z: CZ, r: 6, priority: 4,
          label: `Ride the gondola - ${PAY.petty} dollars, catch ${NEED} for ${PAY.gig}`,
          act: () => this.start(),
        });
        this.setHud(`GONDOLA - ride for ${PAY.petty} dollars`);
      } else this.setHud('');
      this.game.frameBlips.push(this.blip);
      return;
    }
    const amp = 0.58;
    const theta = Math.sin(this.game.time * 1.7) * amp;
    if (Math.abs(theta - this.lastTheta) > 0.0005) { this.lastTheta = theta; this.pivot.rotation.x = theta; }
    const gz = CZ - Math.sin(theta) * CABLE_L;
    if (gz !== this.lastBeamZ) { this.lastBeamZ = gz; this.beam.position.z = gz; }
    if (cam.distanceToSquared(_v.set(this.operator.object.position.x, 0, this.operator.object.position.z)) < 120 * 120) {
      this.operator.update(d);
    }
    const glow = Math.abs(theta) / 0.58;
    const targetOp = 0.12 + 0.72 * glow * glow + this.flash * 0.25;
    if (Math.abs(targetOp - this.lastBeamOp) > 0.02) {
      this.lastBeamOp = targetOp;
      this.beamMat.opacity = Math.min(0.95, targetOp);
      this.beamMat.emissiveIntensity = 0.7 + 1.6 * glow + this.flash * 1.2;
    }
    if (this.flash > 0) this.flash = Math.max(0, this.flash - d * 2.2);
    this.timeLeft -= d;
    this.tautLatch = Math.max(0, this.tautLatch - d);
    this.cableAcc += d;
    if (this.cableAcc >= 0.1) { // cable check: 10 Hz, only while live
      this.cableAcc = 0;
      this.taut = Math.abs(theta) > TAUT_ANGLE;
      if (this.taut) this.tautLatch = 1.2;
    }
    if (this.taut !== this.lastTautColor) { this.lastTautColor = this.taut; this.ring.setColor(this.taut ? 0xffd23f : 0x8a8f96); }
    if (this.timeLeft <= 0) {
      this.game.bus.emit('mission', { kind: 'fail', id: 'palm-sky-gondola', text: `Time up - ${this.catches}/${NEED} catches` });
      this.game.hud.toast('TIME UP', `${this.catches}/${NEED} catches - no payout`);
      this.stop();
      return;
    }
    const p = this.game.player;
    if (!p.vehicle && !this.game.dead && (p.position.x - CX) ** 2 + (p.position.z - CZ) ** 2 < 49) {
      (this.game as any).interact?.offer({
        id: 'palm-sky-gondola-catch', x: CX, y: 1, z: gz, r: 6, priority: 6, hold: 1,
        label: this.taut ? `CABLE TAUT - hold to catch the beam ${this.catches + 1}/${NEED}` : `Hold to catch the beam ${this.catches + 1}/${NEED} (slack costs 10 s)`,
        act: () => this.catchBeam(),
      });
    }
    this.setHud(`GONDOLA ${this.catches}/${NEED} - ${Math.ceil(this.timeLeft)}s - ${this.taut ? 'CABLE TAUT - CATCH!' : 'SLACK - WAIT FOR THE PEAK'}`);
    this.game.frameBlips.push(this.blip);
  }

  debug() {
    return {
      active: this.live, visible: this.group.visible,
      catches: this.catches, taut: this.taut, timeLeft: Math.round(this.timeLeft),
      gondolaZ: Math.round((CZ - Math.sin(Math.sin(this.game.time * 1.7) * (this.live ? 0.58 : 0.45)) * CABLE_L) * 10) / 10,
    };
  }

  dispose() {
    this.disposed = true;
    this.stop();
    this.removeCar();
    this.game.gfx.scene.remove(this.group);
    for (const g of this.geos) g.dispose();
    this.beamMat.dispose();
    this.ring.remove();
    this.hud?.remove();
    delete (this.game as any).palmSkyGondolaDrop;
  }
}

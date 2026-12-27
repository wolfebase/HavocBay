import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';
import { PAY } from './Bank';

const CX = 152, CZ = 288;
const NEAR = 300;
const RAIL_Z0 = 264, RAIL_Z1 = 312;
const GREEN_S = 6, RED_S = 5, CYCLE_S = GREEN_S + RED_S;
const GOAL = 6, AUTO_EVERY = 360;

function tinted(geo: THREE.BufferGeometry, hex: number, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0): THREE.BufferGeometry {
  const g = geo.toNonIndexed();
  if (rx || ry || rz) g.rotateY(ry), g.rotateX(rx), g.rotateZ(rz);
  g.translate(x, y, z);
  const n = g.attributes.position.count;
  const col = new Float32Array(n * 3);
  const c = new THREE.Color(hex);
  for (let i = 0; i < n; i++) { col[i * 3] = c.r; col[i * 3 + 1] = c.g; col[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  return g;
}

export class DowntownTramBurst implements System {
  static anchor = { x: CX, z: CZ, r: 40 };
  private group = new THREE.Group();
  private liveGroup = new THREE.Group();
  private ring: InstHandle;
  private geos: THREE.BufferGeometry[] = [];
  private lampMat = mats.unique({ color: 0x111111, emissive: 0x2fd84f, emissiveIntensity: 2.2 });
  private rider: CharacterModel | null = null;
  private tram: Vehicle | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#2fd84f', size: 8 };
  private disposed = false;
  private live = false;
  private timeLeft = 0;
  private rides = 0;
  private paid = false;
  private green = true;
  private cycleT = 0;
  private sigAcc = 0;
  private rideCd = 0;
  private dir = 1;
  private lastAuto = 0;

  constructor(private game: Game) {
    (game as any).downtownTramBurst = this;
    this.group.name = 'downtown-tram-burst';
    this.liveGroup.name = 'downtown-tram-burst-live';
    this.liveGroup.visible = false;
    this.group.add(this.liveGroup);
    game.gfx.scene.add(this.group);
    this.lastAuto = game.time;
    this.buildLive();
    props.add(this.group, 'neon', { x: CX, y: 4.2, z: CZ + 6, rotY: Math.PI, text: 'TRAM', color: 0x2fd84f });
    props.add(this.liveGroup, 'lamp', { x: CX - 3.5, z: CZ + 7, color: 0xffd9a0 });
    props.add(this.liveGroup, 'floodlight', { x: CX + 3.5, z: CZ + 7, rotY: Math.PI, color: 0x2fd84f });
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 3, color: 0x2fd84f, owner: this.group });
    try {
      const m = new CharacterModel(MODELS.man);
      m.applyLook(randomLook('casual', false, () => 0.47));
      m.object.position.set(CX + 1.6, 0, CZ + 2.5);
      m.object.rotation.y = Math.PI;
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.liveGroup.add(m.object);
      this.rider = m;
    } catch { this.rider = null; }
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#a9ffc0;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.hud.style.display = 'none';
    game.hud.region('bc').appendChild(this.hud);
  }

  private buildLive() {
    const parts: THREE.BufferGeometry[] = [];
    // rails: two steel strips along z, sleepers across x
    for (const dx of [-0.75, 0.75]) parts.push(tinted(new THREE.BoxGeometry(0.12, 0.14, RAIL_Z1 - RAIL_Z0), 0x9aa4ad, CX + dx, 0.07, (RAIL_Z0 + RAIL_Z1) / 2));
    for (let z = RAIL_Z0 + 1; z < RAIL_Z1; z += 2) parts.push(tinted(new THREE.BoxGeometry(2.2, 0.06, 0.28), 0x5a4632, CX, 0.03, z));
    // signal gantry: two posts on either side of the rail + crossbeam + backplate (one merged mesh)
    for (const dx of [-2.4, 2.4]) parts.push(tinted(new THREE.BoxGeometry(0.28, 4.6, 0.28), 0x3a4148, CX + dx, 2.3, CZ));
    parts.push(tinted(new THREE.BoxGeometry(5.2, 0.34, 0.34), 0x3a4148, CX, 4.6, CZ));
    parts.push(tinted(new THREE.BoxGeometry(1.1, 1.5, 0.12), 0x1c2228, CX, 3.7, CZ));
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      this.geos.push(geo);
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.6, metalness: 0.5 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.liveGroup.add(mesh);
    }
    // signal lamp: one lamp, one unique emissive material
    const lampGeo = new THREE.SphereGeometry(0.28, 12, 10);
    this.geos.push(lampGeo);
    const lamp = new THREE.Mesh(lampGeo, this.lampMat);
    lamp.position.set(CX, 3.7, CZ + 0.14);
    lamp.matrixAutoUpdate = false; lamp.updateMatrix();
    this.liveGroup.add(lamp);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private placeTram(z: number, dir: number) {
    const v = this.tram;
    if (!v || v.destroyed) return;
    try {
      v.body.setTranslation({ x: CX, y: 0.9, z }, true);
      const yaw = dir > 0 ? 0 : Math.PI;
      v.body.setRotation({ x: 0, y: Math.sin(yaw / 2), z: 0, w: Math.cos(yaw / 2) }, true);
      v.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
      v.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
    } catch { /* physics busy */ }
    v.input.throttle = 0; v.input.steer = 0; v.input.handbrake = true;
  }

  start() {
    if (this.disposed || this.live) return;
    this.live = true;
    this.timeLeft = 60 + Math.random() * 30;
    this.rides = 0; this.paid = false;
    this.cycleT = 0; this.sigAcc = 0; this.rideCd = 0;
    this.green = true; this.dir = 1;
    this.liveGroup.visible = true;
    if (!this.tram || this.tram.destroyed) {
      const kind = 'bus' in VEHICLE_SPECS ? 'bus' : 'van';
      this.tram = this.game.spawnVehicle(kind, new THREE.Vector3(CX, 0.9, RAIL_Z0), 0, 0x2fd84f);
    }
    this.placeTram(RAIL_Z0, 1);
    this.game.hud.toast('TRAM BURST', 'Ride on the green - 6 rides pay');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
  }

  stop() {
    if (!this.live) return;
    this.live = false;
    this.setHud('');
    this.clearTram();
    this.liveGroup.visible = false;
  }

  private clearTram() {
    const v = this.tram;
    this.tram = null;
    if (v && !v.destroyed && this.game.player.vehicle !== v) {
      try { this.game.removeVehicle(v); } catch { /* gone */ }
    }
  }

  private ride() {
    if (!this.live || this.rideCd > 0) return;
    this.rideCd = 1.5;
    if (this.green) {
      this.rides++;
      this.game.hud.toast('GREEN RIDE', `${this.rides}/${GOAL} rides`);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/drop_002.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
      if (this.rides >= GOAL && !this.paid) {
        this.paid = true;
        this.game.bus.emit('cash', { amount: PAY.job, reason: 'tram green rides' });
        this.game.hud.toast('BURST COMPLETE', `+${PAY.job} dollars`);
      }
    } else {
      this.timeLeft = Math.max(0, this.timeLeft - 10);
      this.game.hud.toast('RED LIGHT', '10 seconds lost - wait for green');
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
    }
  }

  busy(): boolean { return this.live; }

  debug() {
    return { active: this.live, visible: this.group.visible, green: this.green, rides: this.rides, timeLeft: Math.round(this.timeLeft) };
  }

  update(dt: number) {
    if (this.disposed) return;
    const d = Math.min(dt, 0.05);
    // auto-start every 6 real minutes, 07:00-20:00
    if (!this.live && this.game.time - this.lastAuto > AUTO_EVERY) {
      this.lastAuto = this.game.time;
      const h = this.game.gfx.timeOfDay;
      if (h >= 7 && h < 20) this.start();
    }
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) return;
    if (!this.live) { this.setHud(''); return; }

    this.timeLeft -= d;
    this.rideCd = Math.max(0, this.rideCd - d);
    if (this.timeLeft <= 0) { this.stop(); return; }

    // signal check at 10 Hz only while live
    this.sigAcc += d;
    if (this.sigAcc >= 0.1) {
      this.sigAcc = 0;
      this.cycleT += 0.1;
      this.green = this.cycleT % CYCLE_S < GREEN_S;
      this.lampMat.emissive.setHex(this.green ? 0x2fd84f : 0xff3a2a);
      const v = this.tram;
      if (v && !v.destroyed) {
        v.input.throttle = this.green ? 1 : 0;
        v.input.handbrake = !this.green;
        v.input.steer = 0;
      }
    }

    // keep the tram on its rails: turn around at the ends, re-place only on real drift
    const v = this.tram;
    if (v && !v.destroyed) {
      const p = v.position;
      if (p.z >= RAIL_Z1 - 1 && this.dir > 0) { this.dir = -1; this.placeTram(RAIL_Z1 - 1, -1); }
      else if (p.z <= RAIL_Z0 + 1 && this.dir < 0) { this.dir = 1; this.placeTram(RAIL_Z0 + 1, 1); }
      else if (Math.abs(p.x - CX) > 1) this.placeTram(p.z, this.dir);
    }

    if (dx * dx + dz * dz < 120 * 120 && this.rider) this.rider.update(d);

    this.setHud(this.green
      ? `TRAM GREEN - ride now! ${this.rides}/${GOAL} - ${Math.ceil(this.timeLeft)}s`
      : `TRAM RED - wait for green - ${Math.ceil(this.timeLeft)}s`);
    this.game.frameBlips.push(this.blip);

    const p = this.game.player.position;
    if (!this.game.player.vehicle && !this.game.dead && this.rideCd <= 0
      && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 36) {
      (this.game as any).interact?.offer({
        id: 'downtown-tram-burst', x: CX, y: 1, z: CZ, r: 6, priority: 3,
        label: this.green ? `Ride the tram - ${this.rides}/${GOAL}` : 'Ride the tram (red light!)',
        act: () => this.ride(),
      });
    }
  }

  dispose() {
    this.disposed = true;
    this.live = false;
    this.clearTram();
    this.game.gfx.scene.remove(this.group);
    for (const g of this.geos) g.dispose();
    this.lampMat.dispose();
    this.ring.remove();
    this.hud?.remove();
    delete (this.game as any).downtownTramBurst;
  }
}

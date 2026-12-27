/**
 * S1778 - Magnet Grapple: swing your car, not yourself.
 * Fire a magnet at a lamppost and the cable swings the whole car over
 * traffic; release at the top of the arc to launch. Clearing all 5
 * pylons in 4 minutes banks the gig. 12:00-20:00, start on the x=328
 * road at z=41, dressing on the sidewalk 14 m east (x=342).
 * One car, one cable line, one pylon batch, one blip.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';

const CX = 328, CZ = 41;
const ANCHOR_X = 314, SIDE_X = 342;
const NEAR = 300, RUN_S = 240;
const PYLON_Z = [-48, -24, 0, 24, 48];
const ANCHOR_Z = [-50, -30, -10, 10, 30, 50];
const ANCHOR_Y = 6.5;
const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _p = new THREE.Vector3();
const _s = new THREE.Vector3();
const _c = new THREE.Color();
const _pull = { x: 0, y: 0, z: 0 };

export class MagnetGrapple implements System {
  static anchor = { x: CX, z: CZ, r: 140 };
  private group = new THREE.Group();
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private timeLeft = RUN_S;
  private cleared: boolean[] = [false, false, false, false, false];
  private nextPylon = 0;
  private attached = -1;
  private cableLen = 18;
  private attachT = 0;
  private lastRelease = -10;
  private lastCarZ = 0;
  private car: Vehicle | null = null;
  private spawned = false;
  private fallback: THREE.Group | null = null;
  private fallbackOn = false;
  private cable: THREE.Line | null = null;
  private cableGeo: THREE.BufferGeometry | null = null;
  private cableMat: THREE.MeshBasicMaterial | null = null;
  private ownGeos: THREE.BufferGeometry[] = [];
  private pylons: InstBatch | null = null;
  private poles: InstBatch | null = null;
  private anchorLights: InstBatch | null = null;
  private startRing: ReturnType<typeof inst.add> | null = null;
  private blip: Blip = { x: CX, z: CZ, color: '#35d6ff', size: 10 };

  constructor(private game: Game) {
    (game as any).magnetGrapple = this;
    this.group.name = 'magnet-grapple';
    this.game.gfx.scene.add(this.group);
    this.build();
    this.startRing = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 3.2, color: 0x35d6ff, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed) this.stop(false); });
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'magnetgrapple', name: 'MAGNET', glyph: 'M', bg: '#0e7f8f',
        rows: () => [
          { t: 'Magnet Grapple', s: this.active ? `${this.cleared.filter(Boolean).length}/5 pylons - ${Math.ceil(this.timeLeft)}s left` : '12:00-20:00, swing your car over 5 pylons', c: '#35d6ff' },
          { t: this.active ? 'Fire or release with the prompt' : 'Start a run', s: this.active ? 'Release at the top of the arc' : `${PAY.job} per pylon, all 5 bank ${PAY.gig} dollars`, act: () => { if (!this.active) this.start(); } },
        ],
      });
    } catch { /* phone optional */ }
  }

  private build() {
    const parts: THREE.BufferGeometry[] = [];
    const pad = new THREE.BoxGeometry(9, 0.12, 18).toNonIndexed(); pad.translate(SIDE_X, 0.06, CZ); parts.push(pad);
    const mast = new THREE.CylinderGeometry(0.35, 0.5, 4.2, 10).toNonIndexed(); mast.translate(SIDE_X - 2.5, 2.1, CZ - 6); parts.push(mast);
    const coil = new THREE.CylinderGeometry(1.1, 1.1, 0.7, 12).toNonIndexed(); coil.translate(SIDE_X - 2.5, 4.5, CZ - 6); parts.push(coil);
    const fin = new THREE.BoxGeometry(2.6, 0.25, 1.2).toNonIndexed(); fin.translate(SIDE_X - 2.5, 4.95, CZ - 6); parts.push(fin);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      this.ownGeos.push(geo);
      const mesh = new THREE.Mesh(geo, mats.std({ color: 0x37424e, roughness: 0.55, metalness: 0.6 }));
      mesh.castShadow = false; mesh.receiveShadow = true; mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    this.cableMat = mats.uniqueBasic({ color: 0x35d6ff, transparent: true, opacity: 0.95 });
    this.cableGeo = new THREE.BufferGeometry();
    this.cableGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(6), 3));
    this.cable = new THREE.Line(this.cableGeo, this.cableMat);
    this.cable.frustumCulled = false;
    this.cable.visible = false;
    this.group.add(this.cable);
    props.add(this.group, 'neon', { x: SIDE_X, y: 4.2, z: CZ, rotY: -Math.PI / 2, text: 'MAGNET', color: 0x35d6ff });
    props.add(this.group, 'lamp', { x: SIDE_X, z: CZ + 6, color: 0xffd98a });
    props.add(this.group, 'lamp', { x: SIDE_X, z: CZ - 6, rotY: Math.PI, color: 0xffd98a });
    props.add(this.group, 'cones', { x: SIDE_X - 2, z: CZ + 7, color: 0xff7722 });
    props.add(this.group, 'crates', { x: SIDE_X + 3, z: CZ - 8, color: 0x8a6a40 });
    this.poles = inst.batch('pole', ANCHOR_Z.length, { owner: this.group, color: 0x4a5560 });
    this.anchorLights = inst.batch('orb', ANCHOR_Z.length, { owner: this.group, color: 0x35d6ff });
    for (let i = 0; i < ANCHOR_Z.length; i++) {
      _m.compose(_p.set(ANCHOR_X, 0, CZ + ANCHOR_Z[i]), _q.identity(), _s.set(0.35, ANCHOR_Y, 0.35));
      this.poles.setMatrixAt(i, _m);
      _m.compose(_p.set(ANCHOR_X, ANCHOR_Y + 0.3, CZ + ANCHOR_Z[i]), _q.identity(), _s.set(0.35, 0.35, 0.35));
      this.anchorLights.setMatrixAt(i, _m);
    }
    this.pylons = inst.batch('hoop', PYLON_Z.length, { owner: this.group, color: 0x35d6ff });
    for (let i = 0; i < PYLON_Z.length; i++) {
      _m.compose(_p.set(CX, 2.8, CZ + PYLON_Z[i]), _q.identity(), _s.set(3.2, 3.2, 3.2));
      this.pylons.setMatrixAt(i, _m);
      this.pylons.setColorAt(i, _c.set(0x35d6ff));
    }
  }

  private makeFallback() {
    if (this.fallback) return;
    const parts: THREE.BufferGeometry[] = [];
    const body = new THREE.BoxGeometry(1.8, 0.55, 4.2).toNonIndexed(); body.translate(0, 0.55, 0); parts.push(body);
    const cabin = new THREE.BoxGeometry(1.6, 0.5, 2.1).toNonIndexed(); cabin.translate(0, 1.05, -0.2); parts.push(cabin);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.ownGeos.push(geo);
    this.fallback = new THREE.Group();
    const mesh = new THREE.Mesh(geo, mats.std({ color: 0x35d6ff, roughness: 0.4, metalness: 0.5 }));
    mesh.castShadow = false;
    this.fallback.add(mesh);
    this.fallback.visible = false;
    this.group.add(this.fallback);
  }

  private trackCar(): Vehicle | null {
    const pv = this.game.player.vehicle;
    if (pv && !pv.destroyed) return pv;
    if (this.car && !this.car.destroyed && this.game.vehicles.includes(this.car)) return this.car;
    return null;
  }

  start() {
    if (this.active || this.disposed) return;
    this.active = true;
    this.timeLeft = RUN_S;
    this.cleared = [false, false, false, false, false];
    this.nextPylon = 0;
    this.attached = -1;
    this.lastRelease = -10;
    this.car = this.trackCar();
    if (!this.car && typeof (this.game as any).spawnVehicle === 'function' && this.game.world) {
      const kind = 'sports' in VEHICLE_SPECS ? 'sports' : 'sedan';
      this.car = this.game.spawnVehicle(kind, new THREE.Vector3(CX, 0.9, CZ - 9), 0, 0x35d6ff);
      this.spawned = true;
      (this.car as any)._noSleep = true;
      this.game.bus.emit('mission', { kind: 'start', id: 'magnet-grapple', text: 'Swing the car through 5 pylons' });
    } else if (!this.car) {
      this.makeFallback();
      this.fallbackOn = true;
      if (this.fallback) this.fallback.visible = true;
    }
    if (this.car && this.spawned) {
      this.attachTo(2, true);
      try { this.car.body.setLinvel({ x: 0, y: 0, z: 7 }, true); } catch { /* body gone */ }
    }
    this.game.hud.toast('MAGNET GRAPPLE', `5 pylons, ${RUN_S / 60} minutes, all 5 bank ${PAY.gig} dollars`);
  }

  private attachTo(idx: number, demo = false) {
    const car = this.trackCar();
    if (!car) return;
    const t = car.body.translation();
    const ax = ANCHOR_X, az = CZ + ANCHOR_Z[idx];
    const len = Math.hypot(ax - t.x, ANCHOR_Y - t.y, az - t.z);
    this.attached = idx;
    this.cableLen = Math.max(12, Math.min(30, len));
    this.attachT = 0;
    this.lastCarZ = t.z;
    if (!demo) this.game.hud.toast('MAGNET LOCKED', 'Release at the top of the arc');
  }

  fire() {
    if (!this.active || this.attached >= 0) return;
    const car = this.trackCar();
    if (!car) { this.game.hud.toast('NEED A CAR', 'Get in a car and fire again'); return; }
    const t = car.body.translation();
    let best = -1, bd = 38 * 38;
    for (let i = 0; i < ANCHOR_Z.length; i++) {
      const d = (ANCHOR_X - t.x) ** 2 + (CZ + ANCHOR_Z[i] - t.z) ** 2;
      if (d < bd) { bd = d; best = i; }
    }
    if (best < 0) { this.game.hud.toast('NO LAMPPOST', 'Drive closer to a lamppost'); return; }
    this.attachTo(best);
  }

  release() {
    if (!this.active || this.attached < 0) return;
    const car = this.trackCar();
    this.attached = -1;
    this.lastRelease = this.game.time;
    if (car) {
      const v = car.body.linvel();
      const sp = Math.hypot(v.x, v.y, v.z) || 1;
      const mass = car.spec.mass;
      _pull.x = (v.x / sp) * mass * 2.1;
      _pull.y = mass * 2.6;
      _pull.z = (v.z / sp) * mass * 2.1;
      car.body.applyImpulse(_pull, true);
      this.game.shake = Math.max(this.game.shake, 0.25);
    }
    this.game.hud.toast('RELEASED', 'Launch!');
  }

  private snap() {
    this.attached = -1;
    this.timeLeft = Math.max(0, this.timeLeft - 10);
    this.game.hud.toast('CABLE SNAPPED', '-10 seconds');
  }

  private clearPylon(i: number) {
    this.cleared[i] = true;
    if (i === this.nextPylon) this.nextPylon++;
    this.pylons?.setColorAt(i, _c.set(0x3cdc5a));
    this.game.bus.emit('cash', { amount: PAY.job, reason: 'magnet grapple pylon' });
    this.game.hud.toast(`PYLON ${i + 1}/5`, `+${PAY.job} dollars`);
    if (this.cleared.every(Boolean)) this.finish(true);
  }

  private finish(ok: boolean) {
    if (!this.active) return;
    this.active = false;
    this.attached = -1;
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'magnet grapple gig' });
      this.game.wanted.addHeat(30);
      this.game.bus.emit('mission', { kind: 'pass', id: 'magnet-grapple' });
      this.game.hud.toast('GIG BANKED', `All 5 pylons: +${PAY.gig} dollars`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'magnet-grapple' });
      this.game.hud.toast('TIME UP', 'The pylons stay lit');
    }
    this.setHud('');
    this.cleanupCar();
  }

  stop(ok = false) { if (this.active) this.finish(ok); }

  private cleanupCar() {
    if (this.spawned && this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) {
      this.game.removeVehicle(this.car);
    }
    this.car = null;
    this.spawned = false;
    this.fallbackOn = false;
    if (this.fallback) this.fallback.visible = false;
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  fixedUpdate(dt: number) {
    if (!this.active) return;
    const car = this.trackCar();
    if (!car) return;
    const t = car.body.translation();
    if (this.attached >= 0) {
      this.attachT += dt;
      const ax = ANCHOR_X, ay = ANCHOR_Y, az = CZ + ANCHOR_Z[this.attached];
      const dx = ax - t.x, dy = ay - t.y, dz = az - t.z;
      const len = Math.hypot(dx, dy, dz) || 1;
      if (len > this.cableLen) {
        const v = car.body.linvel();
        const radial = (v.x * dx + v.y * dy + v.z * dz) / len;
        const j = Math.max(0, (len - this.cableLen) * car.spec.mass * 4 + Math.max(0, -radial) * car.spec.mass * 0.15) * dt / len;
        _pull.x = dx * j; _pull.y = dy * j; _pull.z = dz * j;
        car.body.applyImpulse(_pull, true);
      }
      if (len > this.cableLen * 1.55 || this.attachT > 7) this.snap();
    }
    const airborne = this.attached >= 0 || this.game.time - this.lastRelease < 1.6;
    if (airborne && t.y > 1.05 && Math.abs(t.x - CX) < 3.8) {
      for (let i = 0; i < PYLON_Z.length; i++) {
        if (this.cleared[i]) continue;
        const pz = CZ + PYLON_Z[i];
        if ((this.lastCarZ - pz) * (t.z - pz) <= 0 && this.lastCarZ !== t.z) this.clearPylon(i);
      }
    }
    this.lastCarZ = t.z;
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    if ((cam.x - CX) ** 2 + (cam.z - CZ) ** 2 > NEAR * NEAR) {
      this.group.visible = false;
      return;
    }
    this.group.visible = true;
    const hour = this.game.gfx.timeOfDay;
    const open = hour >= 12 && hour < 20;
    const p = this.game.player.position;
    const nearStart = (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 64;
    const interact = (this.game as any).interact;
    if (this.active) {
      this.timeLeft -= dt;
      if (this.timeLeft <= 0) { this.finish(false); return; }
      const next = this.nextPylon < PYLON_Z.length ? this.nextPylon : -1;
      if (next >= 0) {
        this.blip.x = CX; this.blip.z = CZ + PYLON_Z[next]; this.blip.color = '#35d6ff';
        this.game.frameBlips.push(this.blip);
      }
      if (this.attached < 0) {
        interact?.offer({ id: 'magnet-fire', x: p.x, y: 1, z: p.z, r: 4, priority: 9, vehicleOk: true, label: 'Fire magnet at lamppost', act: () => this.fire() });
      } else {
        interact?.offer({ id: 'magnet-release', x: p.x, y: 1, z: p.z, r: 4, priority: 9, vehicleOk: true, label: 'Release magnet', act: () => this.release() });
      }
      const car = this.trackCar();
      const n = this.cleared.filter(Boolean).length;
      this.setHud(`MAGNET ${n}/5 - ${Math.ceil(this.timeLeft)}s - ${this.attached >= 0 ? 'SWINGING - release at the top' : 'Fire magnet'}`);
      if (car && this.attached >= 0 && this.cable) {
        const t = car.body.translation();
        const attr = this.cableGeo!.attributes.position as THREE.BufferAttribute;
        attr.setXYZ(0, ANCHOR_X, ANCHOR_Y, CZ + ANCHOR_Z[this.attached]);
        attr.setXYZ(1, t.x, t.y + 1.1, t.z);
        attr.needsUpdate = true;
        this.cable.visible = true;
      } else if (this.cable) this.cable.visible = false;
      if (this.fallbackOn && this.fallback) {
        const a = Math.sin(this.game.time * 1.3) * 0.55;
        this.fallback.position.set(ANCHOR_X + Math.sin(a) * 15, Math.max(0.8, ANCHOR_Y - Math.cos(a) * 15), CZ - 10);
        this.fallback.rotation.z = -a * 0.5;
      }
    } else {
      if (this.cable) this.cable.visible = false;
      if (nearStart) {
        if (open) {
          interact?.offer({ id: 'magnet-start', x: CX, y: 1, z: CZ, r: 8, priority: 5, vehicleOk: true, label: `Start Magnet Grapple - 5 pylons, all 5 bank ${PAY.gig} dollars`, act: () => this.start() });
        }
        this.setHud(open ? `MAGNET GRAPPLE - 5 pylons, ${PAY.job} each, all 5 bank ${PAY.gig} dollars` : 'MAGNET GRAPPLE - opens 12:00-20:00');
      } else this.setHud('');
      this.game.frameBlips.push(this.blip);
    }
  }

  busy(): boolean { return this.active; }

  debug() {
    return {
      active: this.active,
      visible: this.group.visible,
      pylons: this.cleared.filter(Boolean).length,
      attached: this.attached >= 0,
      timeLeft: Math.max(0, Math.round(this.timeLeft)),
      hasCar: !!this.trackCar(),
    };
  }

  dispose() {
    this.disposed = true;
    this.cleanupCar();
    this.startRing?.remove();
    this.pylons?.dispose();
    this.poles?.dispose();
    this.anchorLights?.dispose();
    this.game.gfx.scene.remove(this.group);
    for (const g of this.ownGeos) g.dispose();
    this.cableGeo?.dispose();
    this.cableMat?.dispose();
    this.hud?.remove();
    delete (this.game as any).magnetGrapple;
  }
}

import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import type { Vehicle } from '../entities/Vehicle';

const CX = 93, CZ = -41;
const FAR = 300;
const DUR = 150;
const BITE_GOAL = 6;
const START = { x: 85.2, z: -30 };
// Road-lane loop on the 82 m grid (x=82 / 164, z=-82 / 0): quarry drives it,
// brake lights are about the hold cycle, not the corners.
const ROUTE: { x: number; z: number }[] = [
  { x: 85.2, z: -72 },
  { x: 160.8, z: -78.8 },
  { x: 160.8, z: -11.2 },
  { x: 85.2, z: -11.2 },
];
type Phase = 'drive' | 'hold' | 'dart';
const PHASE_TIME: Record<Phase, number> = { drive: 4, hold: 3.5, dart: 3 };
const NEXT_PHASE: Record<Phase, Phase> = { drive: 'hold', hold: 'dart', dart: 'drive' };
const _fwd = new THREE.Vector3();
const _side = new THREE.Vector3();
const _m = new THREE.Matrix4();
const _c = new THREE.Color();

export class DowntownBrakeLightChase implements System {
  static anchor = { x: CX, z: CZ, r: 40 };
  private group = new THREE.Group();
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ff3b30', size: 10 };
  private ring: InstHandle;
  private flares: InstBatch;
  private pulseMat = mats.unique({ color: 0x1a0505, emissive: 0xff2222, emissiveIntensity: 0.4 });
  private geos: THREE.BufferGeometry[] = [];
  private disposed = false;
  private active = false;
  private quarry: Vehicle | null = null;
  private tail: Vehicle | null = null;
  private phase: Phase = 'drive';
  private phaseT = 0;
  private wp = 0;
  private timeLeft = 0;
  private bites = 0;
  private biteCd = 0;
  private hudKey = '';
  private lastFlareKey = '';
  private lastPulse = -1;

  constructor(private game: Game) {
    (game as any).downtownBrakeLightChase = this;
    this.group.name = 'downtown-brake-light-chase';
    this.group.userData.noBatch = true;
    this.game.gfx.scene.add(this.group);
    this.buildFront();
    props.add(this.group, 'neon', { x: 92.3, y: 3.4, z: CZ, rotY: -Math.PI / 2, text: 'BRAKE', color: 0xff2233 });
    props.add(this.group, 'lamp', { x: 100, z: -35 });
    props.add(this.group, 'floodlight', { x: 100, z: -47, rotY: Math.PI / 2 });
    props.add(this.group, 'cones', { x: 98, z: CZ, rotY: Math.PI / 2, color: 0xff8830 });
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 3, color: 0xffd23f, owner: this.group });
    this.flares = inst.batch('orb', 2, { owner: this.group, color: 0x881111 });
    this.flares.visible = false;
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ff9a8a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
  }

  // Steel chase front facing the x=82 street (west): two posts, crossbar, amber
  // trim, and a tail rail behind it. One merged steel mesh + one trim mesh.
  private buildFront() {
    const parts: THREE.BufferGeometry[] = [];
    const box = (w: number, h: number, d: number, x: number, y: number, z: number) => {
      const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
      g.translate(x, y, z); parts.push(g);
    };
    box(0.35, 3.6, 0.35, 92.5, 1.8, CZ - 6);
    box(0.35, 3.6, 0.35, 92.5, 1.8, CZ + 6);
    box(0.35, 0.5, 12.7, 92.5, 3.55, CZ);
    box(0.3, 0.9, 0.3, 92.5, 0.45, CZ - 6); box(0.3, 0.9, 0.3, 92.5, 0.45, CZ + 6);
    box(0.3, 1.1, 0.3, 97.5, 0.55, CZ - 6);
    box(0.3, 1.1, 0.3, 97.5, 0.55, CZ + 6);
    box(0.3, 0.28, 12.7, 97.5, 1.1, CZ);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      this.geos.push(geo);
      const mesh = new THREE.Mesh(geo, mats.std({ color: 0x4a5058, roughness: 0.4, metalness: 0.8 }));
      mesh.castShadow = true; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix(); mesh.userData.noBatch = true;
      this.group.add(mesh);
    }
    const trim = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.18, 12.7), mats.std({ color: 0xe8a020, roughness: 0.5, metalness: 0.4 }));
    trim.position.set(92.5, 3.25, CZ);
    trim.matrixAutoUpdate = false; trim.updateMatrix(); trim.userData.noBatch = true;
    this.group.add(trim); this.geos.push(trim.geometry);
    const lampMesh = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.28, 1.6), this.pulseMat);
    lampMesh.position.set(92.3, 3.05, CZ);
    lampMesh.matrixAutoUpdate = false; lampMesh.updateMatrix(); lampMesh.userData.noBatch = true;
    this.group.add(lampMesh); this.geos.push(lampMesh.geometry);
  }

  busy() { return this.active; }
  private holding() { return this.active && this.phase === 'hold' && this.quarry !== null && !this.quarry.destroyed && Math.abs(this.quarry.speed) < 2.5; }

  start() {
    if (this.active || this.disposed) return;
    this.active = true;
    this.timeLeft = DUR; this.bites = 0; this.phase = 'drive'; this.phaseT = 0; this.wp = 0; this.biteCd = 0; this.hudKey = '';
    try {
      this.quarry = this.game.spawnVehicle('sports', new THREE.Vector3(START.x, 0.9, START.z), Math.PI, 0xd8121f);
      this.quarry.driver = 'ai'; this.quarry.input.handbrake = false;
      this.tail = this.game.spawnVehicle('sedan', new THREE.Vector3(START.x, 0.9, START.z + 14), Math.PI, 0x4a6a8a);
      this.tail.driver = 'ai'; this.tail.input.handbrake = false;
    } catch { this.quarry = null; this.tail = null; }
    if (!this.quarry) { this.active = false; this.game.hud.toast('NO QUARRY', 'Try again in a moment'); return; }
    this.flares.visible = true;
    this.ring.setColor(0xff2222);
    this.game.bus.emit('mission', { kind: 'start', id: 'downtown-brake-light-chase', text: 'Bite only while the brake lights hold' });
    this.game.hud.toast('RED HOLD', 'Wait for the red lights - then bite');
  }

  stop() { this.end(false, 'Chase called off'); }

  private dropCar(v: Vehicle | null) {
    if (v && !v.destroyed && this.game.player.vehicle !== v) {
      try { v.input.throttle = 0; v.input.steer = 0; v.input.handbrake = true; this.game.removeVehicle(v); } catch { /* gone */ }
    }
  }

  private end(ok: boolean, why: string) {
    if (!this.active) return;
    this.active = false;
    this.dropCar(this.quarry); this.quarry = null;
    this.dropCar(this.tail); this.tail = null;
    this.flares.visible = false;
    this.ring.setColor(0xffd23f);
    this.setHud('');
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'six clean bites on the red hold' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'downtown-brake-light-chase' });
      this.game.hud.toast('SIX CLEAN BITES!', `+${PAY.job} dollars`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'downtown-brake-light-chase' });
      this.game.hud.toast('RED HOLD OVER', why);
    }
  }

  private bite() {
    if (!this.active || this.biteCd > 0 || !this.quarry || this.quarry.destroyed) return;
    this.biteCd = 1;
    if (this.holding()) {
      this.bites++;
      this.game.hud.toast(`CLEAN BITE ${this.bites}/${BITE_GOAL}`, this.bites >= BITE_GOAL ? 'Chase banked' : 'Red hold - bite again on the next hold');
      try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5, position: new THREE.Vector3(this.quarry.position.x, 1, this.quarry.position.z) }); } catch { /* optional */ }
      if (this.bites >= BITE_GOAL) this.end(true, 'banked');
    } else {
      this.timeLeft = Math.max(1, this.timeLeft - 10);
      this.game.wanted.addHeat(15);
      this.game.hud.toast('ROLLING BITE!', '-10 s and +15 heat - wait for the red');
      try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5, position: new THREE.Vector3(this.quarry.position.x, 1, this.quarry.position.z) }); } catch { /* optional */ }
    }
  }

  private steerQuarry(d: number) {
    const v = this.quarry; if (!v || v.destroyed) return;
    const target = ROUTE[this.wp];
    const dx = target.x - v.position.x, dz = target.z - v.position.z;
    const dist = Math.hypot(dx, dz);
    const fwd = v.forward(_fwd);
    const ang = Math.atan2(fwd.x * dz - fwd.z * dx, fwd.x * dx + fwd.z * dz);
    let throttle: number, vmax: number;
    if (this.phase === 'hold') {
      vmax = 0;
      throttle = Math.abs(v.speed) > 0.4 ? -0.6 : 0;
      if (Math.abs(v.speed) < 0.3) v.input.handbrake = true;
    } else {
      vmax = this.phase === 'dart' ? 21 : 14;
      throttle = Math.abs(ang) > 2.4 && dist < 30 ? -0.6 : 0.9;
      if (v.speed > vmax && throttle > 0) throttle = -0.45;
    }
    v.input.steer = THREE.MathUtils.clamp((throttle < 0 ? -1 : 1) * ang * 2.1, -1, 1);
    v.input.throttle = throttle;
    if (this.phase !== 'hold' || Math.abs(v.speed) > 0.3) v.input.handbrake = false;
    if (dist < 7) this.wp = (this.wp + 1) % ROUTE.length;
  }

  private steerTail() {
    const v = this.tail, q = this.quarry;
    if (!v || v.destroyed || !q || q.destroyed) { if (v && v.destroyed) this.tail = null; return; }
    const fwd = q.forward(_fwd);
    const dx = q.position.x - fwd.x * 14 - v.position.x, dz = q.position.z - fwd.z * 14 - v.position.z;
    const vf = v.forward(_fwd);
    const ang = Math.atan2(vf.x * dz - vf.z * dx, vf.x * dx + vf.z * dz);
    let throttle = Math.abs(ang) > 2.4 ? -0.6 : 0.9;
    const vmax = this.phase === 'dart' ? 19 : this.phase === 'hold' ? 4 : 12;
    if (v.speed > vmax && throttle > 0) throttle = -0.4;
    v.input.steer = THREE.MathUtils.clamp((throttle < 0 ? -1 : 1) * ang * 2.1, -1, 1);
    v.input.throttle = throttle;
    v.input.handbrake = false;
  }

  private updateFlares() {
    const q = this.quarry; if (!q || q.destroyed) return;
    const hold = this.phase === 'hold';
    const scale = hold ? 0.7 : 0.28;
    const hex = hold ? 0xff2222 : 0x881111;
    const fwd = q.forward(_fwd); _side.set(-fwd.z, 0, fwd.x);
    const lx = q.position.x - fwd.x * 2.4 + _side.x * 0.8, lz = q.position.z - fwd.z * 2.4 + _side.z * 0.8;
    const rx = q.position.x - fwd.x * 2.4 - _side.x * 0.8, rz = q.position.z - fwd.z * 2.4 - _side.z * 0.8;
    const key = `${hold ? 1 : 0}|${lx.toFixed(1)},${lz.toFixed(1)}|${rx.toFixed(1)},${rz.toFixed(1)}`;
    if (key === this.lastFlareKey) return;
    this.lastFlareKey = key;
    _m.makeScale(scale, scale, scale); _m.setPosition(lx, 0.9, lz); this.flares.setMatrixAt(0, _m);
    _m.makeScale(scale, scale, scale); _m.setPosition(rx, 0.9, rz); this.flares.setMatrixAt(1, _m);
    _c.setHex(hex); this.flares.setColorAt(0, _c); this.flares.setColorAt(1, _c);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private setRunHud() {
    const key = `${Math.ceil(this.timeLeft)}|${this.bites}|${this.holding() ? 1 : 0}`;
    if (key === this.hudKey) return;
    this.hudKey = key;
    this.setHud(this.holding()
      ? `BRAKE LIGHTS HOLD - BITE!  ${this.bites}/${BITE_GOAL} - ${Math.ceil(this.timeLeft)}s`
      : `RED HOLD ${this.bites}/${BITE_GOAL} bites - wait for red - ${Math.ceil(this.timeLeft)}s`);
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    if ((cam.x - CX) ** 2 + (cam.z - CZ) ** 2 > FAR * FAR) { this.group.visible = false; this.setHud(''); return; }
    this.group.visible = true;
    // Front lamp: pulses hard on the red hold, idle glow otherwise.
    const pulse = this.holding() ? 1.6 + Math.sin(this.game.time * 10) * 1.1 : 0.4;
    if (Math.abs(pulse - this.lastPulse) > 0.05) { this.lastPulse = pulse; this.pulseMat.emissiveIntensity = pulse; }
    const p = this.game.player.position;
    if (!this.active) {
      if (!this.game.dead && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 324) {
        (this.game as any).interact?.offer({
          id: 'downtown-brake-light-chase', x: CX, y: 1, z: CZ, r: 18, priority: 3, vehicleOk: true,
          label: `Start the Red Hold - 6 bites, ${PAY.job} dollars`,
          act: () => this.start(),
        });
      } else this.setHud('');
      return;
    }
    const d = Math.min(dt, 0.05);
    this.timeLeft -= d;
    this.biteCd = Math.max(0, this.biteCd - d);
    if (this.game.dead) { this.end(false, 'Wiped out'); return; }
    if (!this.quarry || this.quarry.destroyed) { this.end(false, 'Quarry lost'); return; }
    if (this.timeLeft <= 0) { this.end(false, 'Out of time - the hold broke'); return; }
    this.phaseT += d;
    if (this.phaseT >= PHASE_TIME[this.phase]) { this.phaseT = 0; this.phase = NEXT_PHASE[this.phase]; }
    this.steerQuarry(d);
    this.steerTail();
    this.updateFlares();
    this.setRunHud();
    const q = this.quarry;
    this.blip.x = q.position.x; this.blip.z = q.position.z;
    this.game.frameBlips.push(this.blip);
    const d2 = (p.x - q.position.x) ** 2 + (p.z - q.position.z) ** 2;
    if (!this.game.dead && d2 < 625) {
      (this.game as any).interact?.offer({
        id: 'downtown-brake-light-chase-bite', x: q.position.x, y: 1, z: q.position.z, r: 25, priority: 5, vehicleOk: true,
        label: this.holding() ? `BITE - brake lights hold (${this.bites}/${BITE_GOAL})` : 'Bite now? Rolling bite costs 10s',
        act: () => this.bite(),
      });
    }
  }

  debug() { return { active: this.active, visible: this.group.visible, bites: this.bites, phase: this.phase, holding: this.holding(), timeLeft: Math.max(0, Math.round(this.timeLeft)) }; }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.dropCar(this.quarry); this.quarry = null;
    this.dropCar(this.tail); this.tail = null;
    this.game.gfx.scene.remove(this.group);
    this.ring.remove(); this.flares.dispose();
    for (const g of this.geos) g.dispose();
    this.pulseMat.dispose();
    this.hud?.remove();
    delete (this.game as any).downtownBrakeLightChase;
  }
}

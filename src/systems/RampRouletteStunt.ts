import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { VEHICLE_SPECS } from '../entities/Vehicle';

const CX = 1351, CZ = 60;
const ARM = 8.5, DISC_R = 4.2, SWING = Math.PI / 4; // swings -45..+45 = 90 degrees total
const RUN_TIME = 240, RAMP_COUNT = 5, RAMP_DIST = 16.5;
const NEAR = 300;
const _m = new THREE.Matrix4();
const _c = new THREE.Color();

interface Ramp { x: number; z: number; a: number }

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.attributes.position.count;
  const arr = new Float32Array(n * 3);
  _c.setHex(hex);
  for (let i = 0; i < n; i++) { arr[i * 3] = _c.r; arr[i * 3 + 1] = _c.g; arr[i * 3 + 2] = _c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return g;
}
function box(w: number, h: number, d: number, x: number, y: number, z: number, hex: number, rx = 0, ry = 0, yawFirst = false): THREE.BufferGeometry {
  const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
  if (rx || ry) { const e = new THREE.Euler(rx, ry, 0, yawFirst ? 'YXZ' : 'XYZ'); g.applyQuaternion(new THREE.Quaternion().setFromEuler(e)); }
  g.translate(x, y, z);
  return tint(g, hex);
}
function cyl(rt: number, rb: number, h: number, seg: number, x: number, y: number, z: number, hex: number): THREE.BufferGeometry {
  const g = new THREE.CylinderGeometry(rt, rb, h, seg).toNonIndexed();
  g.translate(x, y, z);
  return tint(g, hex);
}

export class RampRouletteStunt implements System {
  static anchor = { x: CX, z: CZ, r: 140 };
  private group = new THREE.Group();
  private padPivot = new THREE.Group();
  private disc: InstBatch;
  private ramps: Ramp[] = [];
  private blip = { x: CX, z: CZ, color: '#ff2fd6', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private left = 0;
  private idx = 0;
  private hits = 0;
  private flight = -1;
  private airT = 0;
  private swing = 0;
  private swingDir = 1;
  private discX = CX;
  private discZ = CZ + ARM;
  private discDirty = true;
  private car: ReturnType<Game['spawnVehicle']> | null = null;
  private geos: THREE.BufferGeometry[] = [];
  private gy = 0;
  private padMat = mats.unique({ vertexColors: true, roughness: 0.55, metalness: 0.55, emissive: 0x550033, emissiveIntensity: 0.35 });

  constructor(private game: Game) {
    (game as any).rampRouletteStunt = this;
    this.group.name = 'ramp-roulette-stunt';
    try { const y = this.game.city.heightAt(CX, CZ); if (Number.isFinite(y)) this.gy = Math.max(0.3, y); } catch { /* flat fallback */ }
    this.group.position.y = this.gy;
    this.game.gfx.scene.add(this.group);
    for (let i = 0; i < RAMP_COUNT; i++) {
      const a = (-72 + i * 36) * Math.PI / 180;
      this.ramps.push({ x: CX + Math.sin(a) * RAMP_DIST, z: CZ + Math.cos(a) * RAMP_DIST, a });
    }
    this.buildStatic();
    this.buildPad();
    this.disc = inst.batch('disc', 1, { owner: this.group, color: 0xff2fd6 });
    this.disc.setColorAt(0, _c.setHex(0xff2fd6));
    props.add(this.group, 'neon', { x: CX, y: 4.2, z: CZ - 5, text: 'ROULETTE', color: 0xff2fd6 });
    props.add(this.group, 'stall', { x: CX - 9, z: CZ + 7, text: 'RAMP ROULETTE', color: 0xff2fd6 });
    props.add(this.group, 'floodlight', { x: CX + 9, z: CZ + 7, rotY: Math.PI });
    props.add(this.group, 'cones', { x: CX + 6, z: CZ + 15, rotY: -0.3, color: 0xff7722 });
    props.add(this.group, 'crates', { x: CX - 11, z: CZ + 15, color: 0x9a6b3a });
    props.add(this.group, 'barrels', { x: CX + 11, z: CZ + 15, color: 0x2f6fd8 });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffb3ec;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.stop(false); });
  }

  private buildStatic() {
    const parts: THREE.BufferGeometry[] = [];
    for (const r of this.ramps) {
      const cs = Math.cos(r.a), sn = Math.sin(r.a);
      const px = (lx: number, lz: number) => ({ x: r.x + sn * lz + cs * lx, z: r.z + cs * lz - sn * lx });
      // approach pad + sloped deck (high end away from the pad, low end toward it) + legs
      const ap = px(0, -3.6); parts.push(box(3.4, 0.18, 3.2, ap.x, 0.09, ap.z, 0x4a4f58));
      const mid = px(0, 0); parts.push(box(3.4, 0.22, 4.6, mid.x, 0.85, mid.z, 0xffd23f, -0.42, r.a, true));
      const hi = px(0, 2.4); parts.push(box(3.6, 0.22, 1.2, hi.x, 1.75, hi.z, 0xd8322a, -0.42, r.a, true));
      const lo = px(0, -2.4); parts.push(box(3.6, 0.22, 1.2, lo.x, 0.25, lo.z, 0x2fd8ff, -0.42, r.a, true));
      const l1 = px(-1.4, 2.2); parts.push(box(0.3, 1.7, 0.3, l1.x, 0.85, l1.z, 0x33383f));
      const l2 = px(1.4, 2.2); parts.push(box(0.3, 1.7, 0.3, l2.x, 0.85, l2.z, 0x33383f));
      const l3 = px(-1.4, -2.2); parts.push(box(0.3, 0.35, 0.3, l3.x, 0.18, l3.z, 0x33383f));
      const l4 = px(1.4, -2.2); parts.push(box(0.3, 0.35, 0.3, l4.x, 0.18, l4.z, 0x33383f));
    }
    // pivot base + safety circle painted as merged trim
    parts.push(cyl(2.2, 2.6, 0.5, 20, CX, 0.25, CZ, 0x2a2e36));
    parts.push(cyl(0.5, 0.5, 1.1, 12, CX, 0.55, CZ, 0xffd23f));
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.geos.push(geo);
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.8 }));
    mesh.receiveShadow = true; mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
  }

  private buildPad() {
    const parts: THREE.BufferGeometry[] = [
      cyl(0.45, 0.55, 1.0, 10, 0, 0.5, 0, 0x33383f),          // central post
      box(1.0, 0.35, ARM + 3.2, 0, 0.55, ARM / 2, 0x2a2e36), // rotating arm
      cyl(DISC_R, DISC_R, 0.32, 28, 0, 0.32, ARM, 0xff2fd6), // landing disc platform
      cyl(DISC_R + 0.35, DISC_R + 0.35, 0.16, 28, 0, 0.12, ARM, 0x1c1f26), // dark rim ring
      box(0.4, 0.9, 0.4, -1.2, 0.55, 1.5, 0xffd23f),
      box(0.4, 0.9, 0.4, 1.2, 0.55, 1.5, 0xffd23f),
      box(0.4, 0.9, 0.4, -1.2, 0.55, ARM - 1.5, 0x2fd8ff),
      box(0.4, 0.9, 0.4, 1.2, 0.55, ARM - 1.5, 0x2fd8ff),
    ];
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.geos.push(geo);
    const mesh = new THREE.Mesh(geo, this.padMat);
    mesh.castShadow = false; mesh.receiveShadow = true;
    this.padPivot.position.set(CX, 0, CZ);
    this.padPivot.userData.noBatch = true;
    this.padPivot.add(mesh);
    this.group.add(this.padPivot);
  }

  busy(): boolean { return this.active; }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private openHour(): boolean { const h = this.game.gfx.timeOfDay; return h >= 14 && h < 19; }

  private start() {
    if (this.active || this.disposed) return;
    if (!this.game.player.vehicle && typeof this.game.spawnVehicle === 'function') {
      const kind = 'sports' in VEHICLE_SPECS ? 'sports' : 'sedan';
      const r = this.ramps[0];
      const sx = r.x + Math.sin(r.a) * 7, sz = r.z + Math.cos(r.a) * 7;
      try { this.car = this.game.spawnVehicle(kind, new THREE.Vector3(sx, this.gy + 0.9, sz), r.a, 0xff2fd6); } catch { this.car = null; }
      if (this.car) this.game.hud.toast('STUNT CAR READY', 'Get in and hit the blipped ramp');
    }
    this.active = true; this.left = RUN_TIME; this.idx = 0; this.hits = 0; this.flight = -1; this.airT = 0;
    this.game.bus.emit('mission', { kind: 'start', id: 'ramp-roulette', text: 'Land on the swinging disc' });
    this.game.hud.toast('RAMP ROULETTE', `5 ramps - the disc swings 90 degrees`);
  }

  private end(ok: boolean) {
    const wasHits = this.hits;
    this.stop(true);
    if (ok) {
      this.game.bus.emit('mission', { kind: 'pass', id: 'ramp-roulette' });
      if (wasHits >= RAMP_COUNT) {
        this.game.bus.emit('cash', { amount: PAY.gig, reason: 'ramp roulette all five' });
        this.game.hud.toast('ALL FIVE!', `+${PAY.gig} dollars - perfect roulette`);
      } else this.game.hud.toast('ROULETTE DONE', `${wasHits}/5 discs - ${wasHits * PAY.job} dollars`);
    } else this.game.bus.emit('mission', { kind: 'fail', id: 'ramp-roulette' });
  }

  private stop(_finished: boolean) {
    if (!this.active && !this.car) return;
    this.active = false; this.flight = -1;
    this.setHud('');
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) {
      try { this.game.removeVehicle(this.car); } catch { /* already gone */ }
    }
    this.car = null;
  }

  fixedUpdate(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    if (dx * dx + dz * dz > NEAR * NEAR) return;
    this.swing += this.swingDir * dt * 0.55;
    if (this.swing > SWING) { this.swing = SWING; this.swingDir = -1; }
    else if (this.swing < -SWING) { this.swing = -SWING; this.swingDir = 1; }
    this.padPivot.rotation.y = this.swing;
    this.discX = CX + Math.sin(this.swing) * ARM;
    this.discZ = CZ + Math.cos(this.swing) * ARM;
    this.discDirty = true;
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz <= NEAR * NEAR;
    this.group.visible = near;
    if (!near) { if (this.active) this.setHud(''); return; }
    if (this.discDirty) {
      this.discDirty = false;
      _m.makeScale(DISC_R, 1, DISC_R).setPosition(this.discX, this.gy + 0.06, this.discZ);
      this.disc.setMatrixAt(0, _m);
      this.disc.setColorAt(0, _c.setHex(this.active && this.flight >= 0 ? 0x3cdc5a : 0xff2fd6));
    }
    const p = this.game.player.position;
    if (!this.active) {
      if (!this.game.dead && this.openHour() && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 256) {
        (this.game as any).interact?.offer({
          id: 'ramp-roulette-start', x: CX, y: 1, z: CZ, r: 16, priority: 3, vehicleOk: true,
          label: `Start Ramp Roulette - ${PAY.job} dollars per disc, all 5 pays ${PAY.gig}`,
          act: () => this.start(),
        });
      }
      return;
    }
    // live run
    this.left -= dt;
    const r = this.ramps[this.idx];
    if (r) { this.blip.x = r.x; this.blip.z = r.z; this.game.frameBlips.push(this.blip); }
    this.setHud(`ROULETTE ${this.hits}/5 - ${Math.max(0, Math.ceil(this.left))}s - RAMP ${Math.min(this.idx + 1, RAMP_COUNT)}/5`);
    if (this.left <= 0) { this.end(this.hits >= RAMP_COUNT); return; }
    if ((p.x - CX) ** 2 + (p.z - CZ) ** 2 > 8100) { this.game.hud.toast('TOO FAR', 'Roulette called off'); this.end(false); return; }
    const v = this.game.player.vehicle;
    if (!v || v.destroyed) return;
    if (this.flight < 0) {
      if (v.grounded === 0 && v.speed > 7 && r && (v.position.x - r.x) ** 2 + (v.position.z - r.z) ** 2 < 324) {
        this.flight = this.idx; this.airT = 0;
      }
      return;
    }
    this.airT += dt;
    if (this.airT > 5) { this.land(false); return; }
    if (v.grounded > 0) this.land((v.position.x - this.discX) ** 2 + (v.position.z - this.discZ) ** 2 <= (DISC_R + 0.6) * (DISC_R + 0.6));
  }

  private land(hit: boolean) {
    const idx = this.flight; this.flight = -1;
    if (hit) {
      this.hits++;
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'roulette disc landing' });
      this.game.hud.toast(`DISC! ${this.hits}/5`, `+${PAY.job} dollars`);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(this.discX, 1, this.discZ) });
    } else {
      this.left -= 10;
      this.game.hud.toast('OFF THE DISC', '-10 seconds');
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_003.ogg', { volume: 0.4, position: new THREE.Vector3(this.discX, 1, this.discZ) });
    }
    this.idx = idx + 1;
    if (this.idx >= RAMP_COUNT) this.end(true);
  }

  debug() {
    return { active: this.active, visible: this.group.visible, hits: this.hits, ramp: this.idx, left: Math.ceil(Math.max(0, this.left)), swingDeg: Math.round(this.swing * 180 / Math.PI), discX: Math.round(this.discX), discZ: Math.round(this.discZ), busy: this.active };
  }

  dispose() {
    this.disposed = true;
    this.stop(false);
    this.disc?.dispose();
    this.hud?.remove();
    this.game.gfx.scene.remove(this.group);
    for (const g of this.geos) g.dispose();
    this.padMat.dispose();
    delete (this.game as any).rampRouletteStunt;
  }
}

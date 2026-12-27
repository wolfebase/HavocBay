/**
 * S4202 - Downtown kerb pursuit crossing. The kerb is the chase: a call
 * only counts while the quarry AND the cop share the west kerb of street
 * x = -328, level with the player on the pavement at -340, -316. Chasing
 * the road is wrong - calls from the east lane cost 10 seconds. Six
 * same-kerb calls bank PAY.job and raise heat. Sirens run a loop up the
 * west lane and back down the east lane, slowing beside the kerb.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import type { Vehicle } from '../entities/Vehicle';

const CX = -340, CZ = -316;
const STREET_X = -328;
const WEST_X = STREET_X - 3.2; // west kerb lane, northbound
const EAST_X = STREET_X + 3.2; // east lane, southbound
const NEED = 6;
const ROUTE: ReadonlyArray<readonly [number, number]> = [
  [WEST_X, CZ - 72], [WEST_X, CZ - 30], [WEST_X, CZ + 10], [WEST_X, CZ + 62],
  [EAST_X, CZ + 62], [EAST_X, CZ + 10], [EAST_X, CZ - 30], [EAST_X, CZ - 72],
];
const _fwd = new THREE.Vector3();
const _v2 = new THREE.Vector3();
const _m = new THREE.Matrix4();

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count;
  const c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
function part(g: THREE.BufferGeometry, hex: number, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0): THREE.BufferGeometry {
  g.rotateX(rx); g.rotateY(ry); g.rotateZ(rz); g.translate(x, y, z);
  const n = g.index ? g.toNonIndexed() : g;
  n.deleteAttribute('uv');
  return tint(n, hex);
}

export class DowntownKerbPursuitCross implements System {
  static anchor = { x: CX, z: CZ, r: 40 };
  private group = new THREE.Group();
  private geos: THREE.BufferGeometry[] = [];
  private ring!: InstHandle;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ffb020', size: 10 };
  private lookout: CharacterModel | null = null;
  private quarry: Vehicle | null = null;
  private cop: Vehicle | null = null;
  private active = false;
  private timeLeft = 0;
  private calls = 0;
  private wp = 0;
  private kerbCheckT = 0;
  private onKerb = false;
  private cool = 0;
  private nextAuto = 0;
  private disposed = false;
  private amber = mats.unique({ color: 0x331f00, emissive: 0xffb020, emissiveIntensity: 0.9, roughness: 0.4 });

  constructor(private game: Game) {
    (game as any).downtownKerbPursuitCross = this;
    this.group.name = 'downtown-kerb-pursuit-cross';
    game.gfx.scene.add(this.group);
    this.build();
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 2.6, color: 0xffb020, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    this.nextAuto = game.time + 360;
    game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
  }

  private build() {
    const parts: THREE.BufferGeometry[] = [];
    // Steel kerb booth with glass front and amber trim, facing the street.
    parts.push(part(new THREE.BoxGeometry(3.4, 2.6, 1.6), 0x8b9096, CX + 0.6, 1.3, CZ + 2.2));
    parts.push(part(new THREE.BoxGeometry(3.4, 1.1, 0.12), 0x9fd8e8, CX + 0.6, 1.6, CZ + 3.02));
    parts.push(part(new THREE.BoxGeometry(3.4, 0.18, 1.8), 0xffb020, CX + 0.6, 2.68, CZ + 2.2));
    parts.push(part(new THREE.BoxGeometry(3.6, 0.5, 1.9), 0x565b62, CX + 0.6, 0.25, CZ + 2.2));
    // Two steel bollards marking the kerb line, east edge of the pavement.
    for (const dz of [-2, 2]) parts.push(part(new THREE.CylinderGeometry(0.16, 0.18, 0.85, 8), 0x9aa0a8, CX + 2.2, 0.43, CZ + dz));
    // Amber light bar on two posts, always lit: the place reads at night.
    const geo = mergeGeometries(parts.map((p) => p), false);
    parts.forEach((p) => p.dispose());
    if (geo) {
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.5, metalness: 0.55 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      this.group.add(mesh); this.geos.push(geo);
    }
    const bar = new THREE.Mesh(new THREE.BoxGeometry(2.4, 0.22, 0.22), this.amber);
    bar.position.set(CX + 1.2, 3.1, CZ + 2.2); bar.castShadow = false; bar.userData.noBatch = true;
    this.group.add(bar); this.geos.push(bar.geometry);
    props.add(this.group, 'neon', { x: CX + 1.4, y: 4.2, z: CZ, text: 'PURSUIT', color: 0xffb020, rotY: Math.PI / 2 });
    props.add(this.group, 'lamp', { x: CX - 1.5, z: CZ + 7.5 });
    props.add(this.group, 'floodlight', { x: CX - 1.5, z: CZ - 1, rotY: Math.PI / 2, color: 0xffb020 });
    this.lookout = new CharacterModel(MODELS.man);
    this.lookout.applyLook(randomLook('police', false, () => 0.4));
    this.lookout.object.position.set(CX - 0.6, 0, CZ - 2.5);
    this.lookout.object.rotation.y = Math.PI / 2;
    this.lookout.whenReady.then(() => this.lookout?.play('idle', 0)).catch(() => {});
    this.group.add(this.lookout.object);
  }

  busy() { return this.active; }
  debug() { return { active: this.active, visible: this.group.visible, calls: this.calls, onKerb: this.onKerb, timeLeft: Math.round(this.timeLeft) }; }

  start() {
    if (this.active || this.disposed) return;
    const h = this.game.gfx.timeOfDay;
    if (h < 17 || h >= 23) { this.game.hud.toast('KERB CLOSED', 'Sirens run 17:00 to 23:00'); return; }
    this.active = true;
    this.timeLeft = 60 + Math.random() * 30;
    this.calls = 0; this.wp = 0; this.cool = 0; this.onKerb = false; this.kerbCheckT = 0;
    try {
      this.quarry = this.game.spawnVehicle('sports', new THREE.Vector3(WEST_X, 0.9, CZ - 68), 0, 0xd8121f);
      this.quarry.driver = 'ai'; this.quarry.input.handbrake = false;
      this.cop = this.game.spawnVehicle('sedan', new THREE.Vector3(WEST_X, 0.9, CZ - 80), 0, 0x2244cc);
      this.cop.driver = 'ai'; this.cop.input.handbrake = false;
    } catch { this.quarry = null; this.cop = null; }
    if (!this.quarry || !this.cop) { this.active = false; this.game.hud.toast('NO SIRENS', 'Try again in a moment'); return; }
    this.ring.setColor(0xffb020);
    this.game.bus.emit('mission', { kind: 'start', id: 'downtown-kerb-pursuit-cross', text: 'Call only while both cars run your kerb' });
    this.game.hud.toast('KERB PURSUIT', 'Call when both cars pass level on the west kerb');
  }

  stop() { this.end(false, 'Pursuit called off'); }
  cancel() { this.stop(); }

  private drop(v: Vehicle | null) {
    if (v && !v.destroyed && this.game.player.vehicle !== v) {
      try { v.input.throttle = 0; v.input.steer = 0; v.input.handbrake = true; this.game.removeVehicle(v); } catch { /* gone */ }
    }
  }

  private end(ok: boolean, why: string) {
    if (!this.active) return;
    this.active = false;
    this.drop(this.quarry); this.quarry = null;
    this.drop(this.cop); this.cop = null;
    this.onKerb = false;
    this.ring.setColor(0xffb020);
    this.setHud('');
    this.nextAuto = this.game.time + 360;
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'six same-kerb calls' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'downtown-kerb-pursuit-cross' });
      this.game.hud.toast('SAME KERB!', `+${PAY.job} dollars`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'downtown-kerb-pursuit-cross' });
      this.game.hud.toast('KERB PURSUIT OVER', why);
    }
  }

  private call() {
    if (!this.active || this.cool > 0) return;
    this.cool = 1.2;
    if (this.onKerb) {
      this.calls++;
      try { this.game.wanted.addHeat(12); } catch { /* optional */ }
      try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5, position: _v2.set(CX, 1, CZ) }); } catch { /* optional */ }
      if (this.calls >= NEED) this.end(true, 'banked');
      else this.game.hud.toast(`ON THE KERB ${this.calls}/${NEED}`, 'Both cars on your kerb - call again');
    } else {
      this.timeLeft = Math.max(1, this.timeLeft - 10);
      try { this.game.wanted.addHeat(15); } catch { /* optional */ }
      try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5, position: _v2.set(CX, 1, CZ) }); } catch { /* optional */ }
      this.game.hud.toast('WRONG KERB!', '-10 s - they are not level on your kerb');
    }
  }

  private steerTo(v: Vehicle, tx: number, tz: number, vmax: number) {
    const dx = tx - v.position.x, dz = tz - v.position.z;
    const fwd = v.forward(_fwd);
    const ang = Math.atan2(fwd.x * dz - fwd.z * dx, fwd.x * dx + fwd.z * dz);
    let throttle = Math.abs(ang) > 2.4 ? -0.6 : 0.9;
    if (v.speed > vmax && throttle > 0) throttle = -0.45;
    v.input.steer = THREE.MathUtils.clamp((throttle < 0 ? -1 : 1) * ang * 2.1, -1, 1);
    v.input.throttle = throttle;
    v.input.handbrake = false;
  }

  private stepCars(d: number) {
    const q = this.quarry, c = this.cop;
    if (!q || q.destroyed || !c || c.destroyed) { if (q?.destroyed) this.quarry = null; if (c?.destroyed) this.cop = null; return; }
    // Loop: west lane north, east lane south, repeat. Route corners stay on the street.
    const [tx, tz] = ROUTE[this.wp];
    const dx = tx - q.position.x, dz = tz - q.position.z;
    const nearPlayer = Math.abs(q.position.z - this.game.player.position.z) < 8 && q.position.x < STREET_X;
    const vmax = nearPlayer ? 5.5 : 13;
    this.steerTo(q, tx, tz, vmax);
    if (dx * dx + dz * dz < 49) this.wp = (this.wp + 1) % ROUTE.length;
    // Cop holds 12 m behind the quarry along its heading.
    const fwd = q.forward(_fwd);
    this.steerTo(c, q.position.x - fwd.x * 12, q.position.z - fwd.z * 12, vmax + 1.5);
  }

  private checkKerb() {
    const q = this.quarry, c = this.cop, p = this.game.player.position;
    if (!q || q.destroyed || !c || c.destroyed) { this.onKerb = false; return; }
    this.onKerb = q.position.x < STREET_X && c.position.x < STREET_X
      && Math.abs(q.position.z - p.z) < 7.5 && Math.abs(c.position.z - p.z) < 7.5;
    this.ring.setColor(this.onKerb ? 0x3cdc5a : 0xffb020);
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    if (dx * dx + dz * dz > 300 * 300) return;
    const d = Math.min(dt, 0.05);
    if (this.cool > 0) this.cool -= d;
    const h = this.game.gfx.timeOfDay;
    if (!this.active && h >= 17 && h < 23 && this.game.time >= this.nextAuto && !this.game.dead) this.start();
    if (this.lookout) this.lookout.update(d);
    const p = this.game.player.position;
    const nearSpot = (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 144;
    if (!this.active) {
      if (nearSpot && !this.game.dead && h >= 17 && h < 23) {
        (this.game as any).interact?.offer({
          id: 'downtown-kerb-start', x: CX, y: 1, z: CZ, r: 8, priority: 3,
          label: 'Start kerb pursuit - 6 same-kerb calls',
          act: () => this.start(),
        });
      }
      this.setHud('');
      return;
    }
    this.timeLeft -= d;
    if (this.timeLeft <= 0) { this.end(false, 'Time ran out'); return; }
    this.stepCars(d);
    this.kerbCheckT -= d;
    if (this.kerbCheckT <= 0) { this.kerbCheckT = 0.1; this.checkKerb(); }
    if (nearSpot && !this.game.dead) {
      (this.game as any).interact?.offer({
        id: 'downtown-kerb-call', x: CX, y: 1, z: CZ, r: 12, priority: 4,
        label: this.onKerb ? 'Call the kerb - both cars level!' : `Call the kerb ${this.calls}/${NEED} - wait for the west kerb`,
        act: () => this.call(),
      });
    }
    this.frameBlips();
    this.setHud(`KERB ${this.calls}/${NEED} - ${Math.ceil(this.timeLeft)}s - ${this.onKerb ? 'BOTH ON YOUR KERB - CALL!' : 'wait for the west kerb'}`);
  }

  private frameBlips() { this.game.frameBlips.push(this.blip); }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  dispose() {
    this.disposed = true;
    this.drop(this.quarry); this.quarry = null;
    this.drop(this.cop); this.cop = null;
    this.hud?.remove(); this.hud = null;
    this.game.gfx.scene.remove(this.group);
    for (const g of this.geos) g.dispose();
    this.geos.length = 0;
    this.amber.dispose();
    this.ring?.remove();
    delete (this.game as any).downtownKerbPursuitCross;
  }
}

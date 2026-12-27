/**
 * S1056 - Hot Car Relay: steal, swap, steal again.
 * 19:00-01:00 at (-82,41): steal the starter car, then drive to 4 blipped
 * relay points in 4 minutes and hold 1 s at each to swap into a fresh
 * getaway car waiting there. Each swap pays PAY.petty (+25% while wanted)
 * and adds 0.5 star of heat; a swap with a cop within 20 m costs 10 s.
 * Finishing all 4 swaps banks PAY.heist.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';

const CX = -82, CZ = 41;
// Home lot on the east sidewalk of the x=-82 road: HX is 16 m east of the road
// line, so the wall, canopy and starter pad (west edge >= 10 m from the line)
// never stand in a driving lane.
const HX = CX + 16, HZ = CZ;
const OPEN = 19, CLOSE = 1; // 19:00-01:00 (wraps midnight)
const TIME_LIMIT = 240, HOLD_S = 1, COP_R = 20, COP_COST = 10;
const NEAR = 300;
// Relay points off every road line (multiples of 82, 18 m wide): the two that
// used to sit on x=-82 / z=82 now sit 11.5 m east / south of the road, so a
// waiting getaway car parks on the sidewalk, not in a lane.
const POINTS = [
  { x: CX + 11.5, z: 82 + 11.5 }, { x: -122, z: 41 }, { x: -42, z: 41 }, { x: CX + 11.5, z: 1 },
];
const KINDS = ['sports', 'muscle', 'suv', 'sedan-sports', 'hatchback-sports', 'race'];
const COLORS = [0xd8121f, 0x2a6fd8, 0xe8b23a, 0x1fbf6b, 0x8c1c3a, 0xe8e8e8];

function flat(g: THREE.BufferGeometry): THREE.BufferGeometry {
  const n = g.index ? g.toNonIndexed() : g;
  n.deleteAttribute('uv');
  return n;
}
function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count, c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
function box(parts: THREE.BufferGeometry[], x: number, y: number, z: number, sx: number, sy: number, sz: number, hex: number, ry = 0) {
  const g = new THREE.BoxGeometry(sx, sy, sz);
  if (ry) g.rotateY(ry);
  g.translate(x, y, z);
  parts.push(tint(flat(g), hex));
}

export class HotCarRelay implements System {
  static anchor = { x: HX, z: HZ, r: 100 };
  private group = new THREE.Group();
  private homeRing!: InstHandle;
  private pointRing!: InstHandle;
  private ringPoint = -1;
  private blip: Blip = { x: HX, z: HZ + 3, color: '#ff5a3c', size: 12 };
  private starter: Vehicle | null = null;
  private current: Vehicle | null = null; // car the player should be driving
  private nextCar: Vehicle | null = null; // fresh getaway waiting at the current point
  private active = false;
  private idx = 0;
  private left = 0;
  private cooldown = 0;
  private disposed = false;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';

  constructor(private game: Game) {
    (game as any).hotCarRelay = this;
    this.group.name = 'hot-car-relay';
    this.buildLot();
    this.homeRing = inst.add('ring', { x: HX, y: 0.06, z: HZ + 3, scale: 4, color: 0xff5a3c, owner: this.group });
    this.pointRing = inst.add('ring', { x: HX, y: 0.06, z: HZ + 3, scale: 3, color: 0xffd23f, owner: this.group });
    this.pointRing.setVisible(false);
    this.game.gfx.scene.add(this.group);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.finish(false, 'CAUGHT', 'The relay is blown'); });
  }

  private buildLot() {
    const parts: THREE.BufferGeometry[] = [];
    box(parts, HX, 0.12, HZ - 5, 12, 0.24, 1.2, 0xf2f4f6);            // canopy slab
    box(parts, HX, 1.9, HZ - 5.4, 12, 3.8, 0.3, 0x2c333a);            // back wall
    box(parts, HX, 3.3, HZ - 5.2, 5, 0.9, 0.4, 0xff5a3c);             // sign bar
    box(parts, HX - 1.4, 3.3, HZ - 5.2, 0.7, 0.7, 0.42, 0xffffff);
    box(parts, HX + 1.4, 3.3, HZ - 5.2, 0.7, 0.7, 0.42, 0xffd23f);
    for (const ox of [-5.5, 5.5]) box(parts, HX + ox, 1.7, HZ - 5.2, 0.35, 3.4, 0.35, 0x2c333a);
    box(parts, HX, 0.06, HZ + 3, 7, 0.12, 5, 0x3a3f47);               // starter pad
    for (const p of POINTS) box(parts, p.x, 0.06, p.z, 6, 0.1, 6, 0x554433); // relay pads
    for (const ox of [-5, 5]) for (const pz of [2, -2]) box(parts, HX + ox, 0.35, HZ + pz, 0.5, 0.7, 0.5, 0xff8a3c);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
  }

  private hoursOpen(): boolean {
    const h = this.game.gfx.timeOfDay;
    return OPEN > CLOSE ? (h >= OPEN || h < CLOSE) : (h >= OPEN && h < CLOSE);
  }
  private alive(v: Vehicle | null): boolean {
    return !!v && !v.destroyed && this.game.vehicles.includes(v);
  }
  private kindFor(i: number): string {
    for (const k of KINDS) if (k in VEHICLE_SPECS) return k;
    return 'sedan' in VEHICLE_SPECS ? 'sedan' : Object.keys(VEHICLE_SPECS)[0] ?? 'sedan';
  }
  private spawnAt(kind: string, x: number, z: number, yaw: number, color: number): Vehicle | null {
    try {
      const v = this.game.spawnVehicle(kind, new THREE.Vector3(x, 0.9, z), yaw, color);
      v.input.handbrake = true;
      return v;
    } catch { return null; }
  }
  private removeCar(v: Vehicle | null) {
    if (v && !v.destroyed && this.game.player.vehicle !== v) {
      try { this.game.removeVehicle(v); } catch { /* gone */ }
    }
  }
  private ensureStarter() {
    if (this.alive(this.starter) || this.active || this.cooldown > 0) return;
    this.starter = this.spawnAt(this.kindFor(0), HX, HZ + 3, 0, COLORS[0]);
    if (!this.starter) this.cooldown = 10;
  }
  private spawnNext() {
    if (this.idx >= POINTS.length) return;
    const p = POINTS[this.idx];
    this.nextCar = this.spawnAt(this.kindFor(this.idx + 1), p.x, p.z + 4.5, 0, COLORS[(this.idx + 1) % COLORS.length]);
  }
  private copNear(x: number, z: number, r: number): boolean {
    for (const v of this.game.vehicles) {
      if (v.destroyed || v.kind !== 'police' || v === this.game.player.vehicle) continue;
      if (Math.hypot(v.position.x - x, v.position.z - z) < r) return true;
    }
    return false;
  }

  private start() {
    if (this.active || this.game.dead || !this.alive(this.starter)) return;
    const p = this.game.player;
    if (p.vehicle && p.vehicle !== this.starter) { try { p.exit(); } catch { /* seated */ } }
    if (p.vehicle !== this.starter) { try { p.enter(this.starter!); } catch { return; } }
    this.current = this.starter; this.starter = null;
    this.active = true; this.idx = 0; this.left = TIME_LIMIT; this.ringPoint = -1;
    this.spawnNext();
    if (!this.alive(this.nextCar)) { this.finish(false, 'NO GETAWAY', 'The first getaway car never arrived'); return; }
    this.game.bus.emit('mission', { kind: 'start', id: 'hot-car-relay', text: 'Hot car relay - swap 4 getaway cars in 4 minutes' });
    this.game.hud.toast('HOT CAR RELAY', `Swap 4 cars in ${TIME_LIMIT / 60} minutes - ${PAY.heist} dollars`);
    try { (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
  }

  private swap() {
    if (!this.active || this.idx >= POINTS.length || !this.alive(this.nextCar)) return;
    const p = this.game.player;
    const wanted = this.game.wanted.level > 0;
    const pay = Math.round(PAY.petty * (wanted ? 1.25 : 1));
    const cop = this.copNear(p.position.x, p.position.z, COP_R);
    this.game.bus.emit('cash', { amount: pay, reason: 'hot car swap' });
    try { this.game.wanted.addHeat(50); } catch { /* wanted optional */ }
    if (cop) this.left -= COP_COST;
    this.game.hud.toast(`SWAPPED ${this.idx + 1}/4`, `+${pay} dollars${wanted ? ' (wanted +25%)' : ''}${cop ? ` - COP NEARBY -${COP_COST}s` : ''}`);
    try { (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(POINTS[this.idx].x, 1, POINTS[this.idx].z) }); } catch { /* optional */ }
    const old = this.current;
    const fresh = this.nextCar;
    this.nextCar = null;
    if (p.vehicle && p.vehicle !== fresh) { try { p.exit(); } catch { /* seated */ } }
    if (p.vehicle !== fresh) { try { p.enter(fresh!); } catch { /* keep old car */ } }
    this.current = p.vehicle === fresh ? fresh : old;
    if (this.current === fresh) this.removeCar(old);
    this.idx++;
    if (this.idx >= POINTS.length) { this.finish(true, 'RELAY COMPLETE', `+${PAY.heist} dollars banked`); return; }
    this.spawnNext();
    if (!this.alive(this.nextCar)) this.finish(false, 'NO GETAWAY', 'The next getaway car never arrived');
  }

  private finish(ok: boolean, big: string, small: string) {
    if (!this.active) return;
    this.active = false;
    this.removeCar(this.nextCar); this.nextCar = null;
    // Keep the final car in the player's hands if they are driving it; drop a parked relay car.
    if (this.current && this.game.player.vehicle !== this.current) this.removeCar(this.current);
    this.current = null;
    this.pointRing.setVisible(false); this.ringPoint = -1;
    this.game.bus.emit('mission', { kind: ok ? 'pass' : 'fail', id: 'hot-car-relay' });
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.heist, reason: 'hot car relay' });
      this.game.hud.toast(big, small);
    } else {
      this.game.hud.toast(big, small);
    }
    this.cooldown = 45;
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const camFar = Math.hypot(cam.x - HX, cam.z - HZ) > NEAR;
    if (camFar && !this.active) { this.group.visible = false; this.setHud(''); return; }
    this.group.visible = true;
    this.cooldown = Math.max(0, this.cooldown - dt);
    const inter = (this.game as any).interact;
    const p = this.game.player;

    if (!this.active) {
      this.pointRing.setVisible(false);
      if (this.hoursOpen() && this.cooldown <= 0) {
        this.ensureStarter();
        this.homeRing.setVisible(this.alive(this.starter));
        this.setHud(`HOT CAR RELAY 19:00-01:00 - steal the starter, swap 4 cars for ${PAY.heist} dollars`);
        if (inter && this.alive(this.starter) && !this.game.dead) {
          const d = Math.hypot(p.position.x - this.starter!.position.x, p.position.z - this.starter!.position.z);
          if (d < 7) inter.offer({
            id: 'hot-car-relay-start', x: this.starter!.position.x, y: 1, z: this.starter!.position.z, r: 7,
            priority: 7, vehicleOk: true, hold: 1,
            label: `Steal the hot car - swap 4 cars, ${PAY.heist} dollars`,
            act: () => this.start(),
          });
        }
      } else {
        this.homeRing.setVisible(false);
        if (this.starter && !this.hoursOpen()) this.removeCar(this.starter);
        if (this.starter && !this.alive(this.starter)) this.starter = null;
        this.setHud(this.hoursOpen() ? '' : `Hot car relay 19:00-01:00 - come back after dark`);
      }
      return;
    }

    // ---- active relay ----
    this.left -= dt;
    if (this.left <= 0) { this.finish(false, 'HEAT BOILED OVER', 'Out of time - the relay is blown'); return; }
    const pt = POINTS[this.idx];
    this.blip.x = pt.x; this.blip.z = pt.z;
    this.game.frameBlips.push(this.blip);
    if (this.ringPoint !== this.idx) {
      this.ringPoint = this.idx;
      this.pointRing.set(pt.x, 0.06, pt.z, 3);
      this.pointRing.setVisible(true);
    }
    const dist = Math.hypot(p.position.x - pt.x, p.position.z - pt.z);
    const wanted = this.game.wanted.level > 0;
    this.setHud(`SWAP ${this.idx + 1}/4 - ${Math.ceil(this.left)}s LEFT - ${Math.round(dist)}m${p.vehicle ? '' : ' - GET BACK IN A CAR'}${wanted ? ' - wanted +25%' : ''}`);
    // On foot: no swap offer (driving is the tap-stick, swapping is the hold).
    if (!inter || !p.vehicle || this.game.dead || dist > 7.5 || !this.alive(this.nextCar)) return;
    inter.offer({
      id: 'hot-car-relay-swap', x: pt.x, y: 1, z: pt.z, r: 7.5,
      priority: 8, vehicleOk: true, hold: HOLD_S,
      label: `Hold to swap into getaway ${this.idx + 1}/4 - ${wanted ? Math.round(PAY.petty * 1.25) : PAY.petty} dollars${this.copNear(p.position.x, p.position.z, COP_R) ? ' - COP NEARBY!' : ''}`,
      act: () => this.swap(),
    });
  }

  busy(): boolean { return this.active; }

  debug() {
    const cam = this.game.gfx.camera.position;
    return {
      active: this.active, visible: this.group.visible && Math.hypot(cam.x - HX, cam.z - HZ) < NEAR,
      idx: this.idx, left: Math.max(0, Math.ceil(this.left)),
      starter: this.alive(this.starter), current: !!this.current, next: this.alive(this.nextCar),
      open: this.hoursOpen(),
    };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.removeCar(this.starter); this.starter = null;
    this.removeCar(this.current); this.current = null;
    this.removeCar(this.nextCar); this.nextCar = null;
    this.homeRing.remove();
    this.pointRing.remove();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.hud?.remove();
    delete (this.game as any).hotCarRelay;
  }
}

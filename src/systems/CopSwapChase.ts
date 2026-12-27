/**
 * S1101 - Cop Swap Chase: trade cars mid-pursuit, keep the lead.
 * 18:00-02:00 at the pavement home (-71,-185): while driving, hold to start a 4-minute chase.
 * 4 blipped swap points in order; hold 1 s beside the parked car at each
 * point to trade cars (getaway -> cop -> civilian -> cop -> civilian),
 * shedding half a star (addHeat(-50)) and PAY.petty per swap (x1.25 while
 * wanted). A second cop shadows you; swapping inside its shadow costs 10 s.
 * Finishing all 4 swaps banks PAY.heist. At most 2 owned cars at a time:
 * the parked target at the active point plus the shadowing cop.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';

const CX = -71, CZ = -185; // pavement: 11 m from street x=-82, 21 m from z=-164
const OPEN = 18, CLOSE = 2;
const TIME_LIMIT = 240, HOLD_S = 1, CONFUSE_S = 20, SHADOW_R = 25, SHADOW_COST = 10;
const POINTS = [
  // All on pavements, >= 11 m from every street centre line.
  { x: -70, z: -176 }, { x: -70, z: -193 }, { x: -12, z: -184 }, { x: -13, z: -193 },
];
const NEAR = 400;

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
function box(parts: THREE.BufferGeometry[], x: number, y: number, z: number, sx: number, sy: number, sz: number, hex: number) {
  parts.push(tint(flat(new THREE.BoxGeometry(sx, sy, sz).translate(x, y, z)), hex));
}

export class CopSwapChase implements System {
  static anchor = { x: CX, z: CZ, r: 90 };
  private group = new THREE.Group();
  private homeRing: InstHandle;
  private pointRing: InstHandle;
  private blip: Blip = { x: CX, z: CZ, color: '#ff3b30', size: 12 };
  private active = false;
  private idx = 0;
  private left = 0;
  private cooldown = 0;
  private confusion = 0;
  private shadowCd = 0;
  private target: Vehicle | null = null;      // parked car at the active point
  private shadow: Vehicle | null = null;      // shadowing cop
  private leftBehind: Vehicle[] = [];          // cars parked when the player swapped out
  private disposed = false;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';

  constructor(private game: Game) {
    (game as any).copSwapChase = this;
    this.group.name = 'cop-swap-chase';
    this.build();
    this.homeRing = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 4, color: 0xff3b30, owner: this.group });
    this.pointRing = inst.add('ring', { x: POINTS[0].x, y: 0.06, z: POINTS[0].z, scale: 3, color: 0xffd23f, owner: this.group });
    this.pointRing.setVisible(false);
    this.game.gfx.scene.add(this.group);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
  }

  private build() {
    const parts: THREE.BufferGeometry[] = [];
    box(parts, CX, 0.12, CZ - 4, 4.2, 0.24, 1.2, 0x2c333a);        // home canopy slab (x -73.1 to -68.9, on the pavement)
    box(parts, CX, 1.8, CZ - 4.4, 4.2, 3.6, 0.3, 0x1f6fd0);        // back wall
    box(parts, CX, 3.2, CZ - 4.4, 3.6, 0.9, 0.4, 0xffffff);         // police-white sign
    box(parts, CX - 1.9, 1.7, CZ - 4.2, 0.35, 3.4, 0.35, 0x2c333a);
    box(parts, CX + 1.9, 1.7, CZ - 4.2, 0.35, 3.4, 0.35, 0x2c333a);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
  }

  private hoursOpen(): boolean { const h = this.game.gfx.timeOfDay; return h >= OPEN || h < CLOSE; }
  private alive(v: Vehicle | null): boolean { return !!v && !v.destroyed && this.game.vehicles.includes(v); }
  private copKind(): string { return 'police' in VEHICLE_SPECS ? 'police' : ('sedan' in VEHICLE_SPECS ? 'sedan' : 'suv'); }
  private targetKind(): string { return this.idx % 2 === 0 ? this.copKind() : ('sedan' in VEHICLE_SPECS ? 'sedan' : 'suv'); }

  private spawnParked(kind: string, x: number, z: number): Vehicle | null {
    try {
      const v = this.game.spawnVehicle(kind, new THREE.Vector3(x, 0.9, z), 0);
      v.input.handbrake = true;
      return v;
    } catch { return null; }
  }

  private ensureTarget() {
    if (this.alive(this.target)) return;
    const p = POINTS[this.idx];
    this.target = this.spawnParked(this.targetKind(), p.x + 3, p.z + 3);
  }

  private ensureShadow() {
    if (this.alive(this.shadow) || this.shadowCd > 0 || this.confusion > 0) return;
    const pp = this.game.player.position;
    const v = this.spawnParked(this.copKind(), pp.x - 18, pp.z - 18);
    if (v) {
      v.input.handbrake = false; v.driver = 'ai'; v.siren = true;
      this.shadow = v;
    }
  }

  private removeCar(v: Vehicle | null) {
    if (v && !v.destroyed && this.game.player.vehicle !== v) {
      try { this.game.removeVehicle(v); } catch { /* already gone */ }
    }
  }

  private start() {
    if (this.active || !this.game.player.vehicle || this.game.dead) return;
    this.active = true; this.idx = 0; this.left = TIME_LIMIT; this.confusion = 0; this.shadowCd = 0;
    this.leftBehind.length = 0;
    this.game.wanted?.addHeat?.(60);
    this.game.bus.emit('crime', { kind: 'cop-swap-chase', heat: 60, position: this.game.player.position.clone() });
    this.game.bus.emit('mission', { kind: 'start', id: 'cop-swap-chase', text: 'Swap cars 4 times in 4 minutes' });
    this.game.hud.toast('COP SWAP CHASE', `4 swaps in ${TIME_LIMIT / 60} minutes - shed half a star each`);
    this.ensureTarget();
    this.ensureShadow();
  }

  private doSwap() {
    if (!this.active || this.idx >= POINTS.length || !this.alive(this.target)) return;
    const cur = this.game.player.vehicle;
    if (!cur || Math.abs(cur.speed) > 3) return;
    const shadowed = this.alive(this.shadow) && this.game.player.position.distanceTo(this.shadow!.position) < SHADOW_R;
    // trade: park the car we are in, drive away in the parked target
    this.game.player.exit();
    cur.input.handbrake = true;
    if (!this.leftBehind.includes(cur)) this.leftBehind.push(cur);
    this.game.player.enter(this.target!);
    this.target!.input.handbrake = false;
    this.target = null;
    this.idx++;
    const wanted = (this.game as any).wanted?.level > 0;
    const pay = Math.round(PAY.petty * (wanted ? 1.25 : 1));
    this.game.bus.emit('cash', { amount: pay, reason: 'cop swap' });
    this.game.wanted?.addHeat?.(-50);
    this.confusion = CONFUSE_S;
    if (shadowed) {
      this.left -= SHADOW_COST;
      this.game.hud.toast('SPOTTED IN THE SHADOW', `-${SHADOW_COST}s - the shadowing cop saw the swap`);
    } else {
      this.game.hud.toast(`SWAP ${this.idx}/4`, `+${pay} dollars - half a star shed${wanted ? ' (wanted +25%)' : ''}`);
    }
    (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5 });
    if (this.idx >= POINTS.length) { this.finish(true); return; }
    this.ensureTarget();
  }

  private finish(ok: boolean) {
    if (!this.active) return;
    this.active = false;
    this.game.bus.emit('mission', { kind: ok ? 'pass' : 'fail', id: 'cop-swap-chase' });
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.heist, reason: 'cop swap chase' });
      this.game.hud.toast('CHASE WON', `+${PAY.heist} dollars - 4 swaps, heat gone`);
    } else {
      this.game.hud.toast('CHASE LOST', 'Out of time - the swap run is over');
    }
    this.removeCar(this.target); this.target = null;
    this.removeCar(this.shadow); this.shadow = null;
    for (const v of this.leftBehind) this.removeCar(v);
    this.leftBehind.length = 0;
    this.pointRing.setVisible(false);
    this.cooldown = 30;
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private steerShadow(dt: number) {
    const car = this.shadow;
    if (!car || !this.alive(car) || this.confusion > 0) return;
    const pp = this.game.player.position;
    const to = { x: pp.x - car.position.x, z: pp.z - car.position.z };
    const dist = Math.hypot(to.x, to.z);
    if (dist < 10) { car.input.throttle = 0; car.input.steer = 0; car.input.handbrake = true; return; }
    const f = car!.forward(); f.y = 0;
    const ang = Math.atan2(f.z * to.x - f.x * to.z, f.x * to.x + f.z * to.z);
    car!.input.steer = THREE.MathUtils.clamp(-ang * 2.4, -1, 1);
    car!.input.throttle = Math.abs(ang) > 1.9 && dist < 25 ? -0.7 : 1;
    if (Math.abs(ang) > 0.6 && Math.abs(car!.speed) > 16) car!.input.throttle = 0.1;
    car!.input.handbrake = false;
    void dt;
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const camFar = Math.hypot(cam.x - CX, cam.z - CZ) > NEAR;
    if (camFar && !this.active) { this.group.visible = false; this.setHud(''); return; }
    this.group.visible = true;
    this.cooldown = Math.max(0, this.cooldown - dt);
    this.shadowCd = Math.max(0, this.shadowCd - dt);
    this.confusion = Math.max(0, this.confusion - dt);
    const p = this.game.player.position;
    const inCar = !!this.game.player.vehicle && !this.game.dead;

    if (!this.active) {
      if (this.hoursOpen() && this.cooldown <= 0 && !camFar && inCar) {
        this.setHud('COP SWAP CHASE - hold to start a 4-minute swap chase');
        if (Math.hypot(p.x - CX, p.z - CZ) < 12) {
          (this.game as any).interact?.offer({
            id: 'cop-swap-start', x: CX, y: 1, z: CZ, r: 12, priority: 5, vehicleOk: true, hold: HOLD_S,
            label: `Start cop swap chase - 4 swaps, ${PAY.heist} dollars`,
            act: () => this.start(),
          });
        }
      } else {
        this.setHud(this.hoursOpen() ? '' : `Cop swap chases ${OPEN}:00-${CLOSE}:00`);
      }
      return;
    }

    this.left -= dt;
    if (this.left <= 0) { this.finish(false); return; }
    if (!this.alive(this.shadow) && this.shadowCd <= 0) this.shadowCd = 3;
    this.ensureTarget();
    this.ensureShadow();
    const pt = POINTS[this.idx];
    this.blip.x = pt.x; this.blip.z = pt.z;
    this.game.frameBlips.push(this.blip);
    this.pointRing.set(pt.x, 0.06, pt.z, 3);
    this.pointRing.setVisible(true);
    this.setHud(`SWAP ${this.idx + 1}/4 - ${Math.ceil(this.left)}s LEFT - ${Math.round(Math.hypot(p.x - pt.x, p.z - pt.z))}m${this.confusion > 0 ? ' - cops confused' : ''}`);

    if (this.shadow && !this.shadow.destroyed && this.confusion <= 0) this.steerShadow(dt);
    else if (this.alive(this.shadow) && this.confusion > 0) {
      this.shadow!.input.throttle = 0; this.shadow!.input.steer = 0; this.shadow!.input.handbrake = true; this.shadow!.siren = false;
    }
    if (this.alive(this.shadow) && this.confusion <= 0) this.shadow!.siren = true;

    if (inCar && this.alive(this.target)) {
      const cur = this.game.player.vehicle!;
      const dTarget = Math.hypot(p.x - this.target!.position.x, p.z - this.target!.position.z);
      if (dTarget < 7 && Math.abs(cur.speed) < 3) {
        (this.game as any).interact?.offer({
          id: `cop-swap-${this.idx}`, x: this.target!.position.x, y: 1, z: this.target!.position.z, r: 7,
          priority: 8, vehicleOk: true, hold: HOLD_S,
          label: `Hold to swap into the ${this.idx % 2 === 0 ? 'cop car' : 'civilian car'} - ${PAY.petty} dollars, half a star shed`,
          act: () => this.doSwap(),
        });
      }
    }
  }

  busy(): boolean { return this.active; }

  debug() {
    const cam = this.game.gfx.camera.position;
    return {
      active: this.active,
      visible: this.group.visible && Math.hypot(cam.x - CX, cam.z - CZ) < NEAR,
      swaps: this.idx, left: Math.max(0, Math.ceil(this.left)),
      target: this.alive(this.target), shadow: this.alive(this.shadow), confusion: Math.round(this.confusion),
    };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.removeCar(this.target); this.target = null;
    this.removeCar(this.shadow); this.shadow = null;
    for (const v of this.leftBehind) this.removeCar(v);
    this.leftBehind.length = 0;
    this.homeRing.remove();
    this.pointRing.remove();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.hud?.remove();
    delete (this.game as any).copSwapChase;
  }
}

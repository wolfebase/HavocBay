/**
 * S693 - Courier Bicycle Shift. Rent a rideable bike (game.bikes, BIKE_SPECS)
 * at the courier hub (-54, 70) for PAY.petty, then make 4 blipped drop-offs in
 * order, each a 1 s hold-to-deliver paying PAY.petty. Each drop has a 20 s
 * red-light timer: expiry loses the parcel and costs PAY.petty. Finishing all
 * four pays PAY.job. No VEHICLE_SPECS kind is a bike, so the rideable bike
 * comes from game.bikes (falling back to a parked VEHICLE_SPECS vehicle only
 * if the bikes system is absent, with closer drop-offs on foot).
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { prop } from '../render/PropInst';
import { artSingle } from '../render/PropKitArt';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';
import { Bike, BIKE_SPECS } from '../entities/Bike';

const HUB = { x: -54, z: 70 };
const NEAR = 300;
const DROP_SECS = 20;
const N_DROPS = 4;
const HOLD_SECS = 1;
const BIKE_COLOR = 0x2fa84f;

interface Drop { name: string; x: number; z: number; }
interface ShiftState { drops: Drop[]; idx: number; deadline: number; delivered: number; expired: number; }

const DROP_POOL: Drop[] = [
  { name: 'NEON CAFE', x: -82, z: 41 }, { name: 'PARK GATE', x: -41, z: 82 },
  { name: 'PIER KIOSK', x: -123, z: 82 }, { name: 'MARKET STALL', x: -82, z: 123 },
  { name: 'DOCKSIDE', x: -41, z: 41 }, { name: 'SUNSET SHOP', x: -123, z: 41 },
  { name: 'CROWN FLATS', x: -41, z: 123 }, { name: 'OLD FERRY', x: -123, z: 123 },
];
const FOOT_DROPS: Drop[] = [
  { name: 'NEON CAFE', x: -82, z: 66 }, { name: 'PARK GATE', x: -66, z: 82 },
  { name: 'MARKET STALL', x: -98, z: 82 }, { name: 'DOCKSIDE', x: -82, z: 98 },
];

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
function box(w: number, h: number, d: number, x: number, y: number, z: number, hex: number, ry = 0): THREE.BufferGeometry {
  const g = new THREE.BoxGeometry(w, h, d);
  if (ry) g.rotateY(ry);
  g.translate(x, y, z);
  return tint(flat(g), hex);
}
function cyl(r: number, h: number, x: number, y: number, z: number, hex: number, rz = 0): THREE.BufferGeometry {
  const g = new THREE.CylinderGeometry(r, r, h, 12);
  if (rz) g.rotateZ(rz);
  g.translate(x, y, z);
  return tint(flat(g), hex);
}

export class CourierBicycleShift implements System {
  static anchor = { x: HUB.x, z: HUB.z, r: 120 };
  private group = new THREE.Group();
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private hubRing!: InstHandle;
  private dropRing!: InstHandle;
  private blip: Blip = { x: HUB.x, z: HUB.z, color: '#ffd25a', size: 10 };
  private shift: ShiftState | null = null;
  private bike: Bike | null = null;
  private basket: THREE.Group | null = null;
  private vehicle: Vehicle | null = null;
  private deliveredTotal = 0;
  private shiftsDone = 0;
  private disposed = false;
  private pulse = 0;
  private hubCrates: InstHandle[] = [];

  constructor(private game: Game) {
    (game as any).courierBicycleShift = this;
    this.group.name = 'courier-bicycle-shift';
    this.game.gfx.scene.add(this.group);
    this.buildHub();
    this.hubRing = inst.add('ring', { x: HUB.x, y: 0.06, z: HUB.z, scale: 3.2, color: 0xffd25a, owner: this.group });
    this.dropRing = inst.add('ring', { x: HUB.x, y: 0.06, z: HUB.z, scale: 2.6, color: 0xff5040, owner: this.group });
    this.dropRing.setVisible(false);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.cancelShift(false); });
    const phone = (game as any).phone;
    if (phone && typeof phone.registerApp === 'function') {
      phone.registerApp({
        key: 'courierbike', name: 'COURIER BIKE', glyph: 'C', bg: '#2fa84f',
        rows: () => [{ t: 'Bicycle shift', s: this.shift ? `Drop ${this.shift.idx + 1}/${N_DROPS} - ${Math.max(0, Math.ceil(this.shift.deadline - this.game.time))}s left` : `Rent at hub ${HUB.x}, ${HUB.z} - ${PAY.petty} dollars`, c: '#ffd25a' }],
      });
    }
  }

  busy(): boolean { return !!this.shift; }

  debug() {
    return {
      active: !!this.shift, visible: this.group.visible,
      shift: this.shift ? { drop: this.shift.idx + 1, of: N_DROPS, left: Math.max(0, Math.ceil(this.shift.deadline - this.game.time)), delivered: this.shift.delivered, expired: this.shift.expired } : null,
      bike: !!this.bike, vehicle: !!this.vehicle, deliveredTotal: this.deliveredTotal, shiftsDone: this.shiftsDone,
      hub: [HUB.x, HUB.z],
    };
  }

  private buildHub() {
    const parts: THREE.BufferGeometry[] = [];
    // canopy + counter + sign on the sidewalk at the hub
    parts.push(box(4.6, 0.14, 2.6, HUB.x, 2.6, HUB.z, 0xffc93a));
    for (const ox of [-2.1, 2.1]) for (const oz of [-1.1, 1.1]) parts.push(cyl(0.07, 2.6, HUB.x + ox, 1.3, HUB.z + oz, 0x2c333a));
    parts.push(box(3.6, 1.0, 1.1, HUB.x, 0.5, HUB.z, 0x2f6f4f));
    parts.push(box(3.4, 0.5, 0.08, HUB.x, 2.0, HUB.z - 1.25, 0x123d28));
    // parcel crates: real prop('crate'), foot on the ground (old boxes were centred at y 0.21)
    for (let i = 0; i < 4; i++) this.hubCrates.push(inst.add(prop('crate'), { x: HUB.x - 1.5 + i * 1.0, y: 0, z: HUB.z + 1.8, sx: 0.7, sy: 0.42, sz: 0.7, owner: this.group }));
    for (let i = 0; i < 3; i++) parts.push(box(0.08, 0.9, 0.5, HUB.x + 3.2, 0.45, HUB.z - 1 + i * 1.1, 0x8a8f96));
    // a parked display pedal-bike (two wheels, frame, basket, saddle)
    const bx = HUB.x + 2.6, bz = HUB.z + 1.4;
    for (const oz of [-0.55, 0.55]) parts.push(cyl(0.34, 0.07, bx, 0.34, bz + oz, 0x14161a, Math.PI / 2));
    parts.push(box(0.09, 0.09, 1.1, bx, 0.52, bz, 0xd8dde2));
    parts.push(box(0.4, 0.34, 0.4, bx, 0.78, bz - 0.72, 0xb98a4e));
    parts.push(box(0.34, 0.07, 0.34, bx, 0.86, bz - 0.3, 0x1c1512));
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.75, metalness: 0.15 }));
    mesh.receiveShadow = true; mesh.castShadow = false;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
  }

  private pickDrops(onBike: boolean): Drop[] {
    const pool = [...(onBike ? DROP_POOL : FOOT_DROPS)];
    const out: Drop[] = [];
    while (out.length < N_DROPS && pool.length) out.push(pool.splice(Math.floor(Math.random() * pool.length), 1)[0]);
    return out;
  }

  private spawnBike(): boolean {
    const bikes = (this.game as any).bikes;
    if (!bikes || !Array.isArray(bikes.bikes)) return false;
    try {
      const b = new Bike(this.game, BIKE_SPECS.sport, new THREE.Vector3(HUB.x + 3.2, 0.18, HUB.z), Math.PI / 2, BIKE_COLOR);
      bikes.bikes.push(b);
      this.bike = b;
      this.attachBasket(b);
      return true;
    } catch (e) { console.warn('courier bike failed', e); return false; }
  }

  private spawnFallbackVehicle(): boolean {
    const kind = Object.keys(VEHICLE_SPECS).find((k) => /bike|cycle/i.test(k));
    if (!kind) return false;
    try {
      this.vehicle = this.game.spawnVehicle(kind, new THREE.Vector3(HUB.x + 3.2, 0.9, HUB.z), Math.PI / 2, BIKE_COLOR);
      return !!this.vehicle;
    } catch { return false; }
  }

  private attachBasket(b: Bike) {
    try {
      const g = new THREE.Group();
      const built = artSingle('crate');
      const crateParts = [built.lit, built.metal, built.glow].filter((x): x is THREE.BufferGeometry => !!x);
      const crateGeo = crateParts.length > 1 ? mergeGeometries(crateParts.map((x) => (x.index ? x.toNonIndexed() : x)), false) : crateParts[0] ?? null;
      const crate = new THREE.Mesh(crateGeo ?? new THREE.BoxGeometry(0.46, 0.42, 0.46), crateGeo ? props.material : mats.std({ color: 0xb98a4e, roughness: 0.85 }));
      crate.scale.set(0.46, 0.42, 0.46);
      crate.position.set(0, 0.85 - 0.21, -0.72); crate.castShadow = false; // foot at 0.64: old box was centred at 0.85
      const strap = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.45, 0.08), mats.std({ color: 0x6b4a2a, roughness: 0.85 }));
      strap.position.set(0, 0.85, -0.72);
      const bell = new THREE.Mesh(new THREE.SphereGeometry(0.06, 10, 8), mats.unique({ color: 0xffd25a, metalness: 0.8, roughness: 0.3 }));
      bell.position.set(0.22, 0.9, 0.55);
      g.add(crate, strap, bell);
      b.mesh.add(g);
      this.basket = g;
    } catch { this.basket = null; }
  }

  private rent() {
    if (this.shift || this.game.player.cash < PAY.petty) {
      if (!this.shift) this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars needed to rent`);
      return;
    }
    this.game.bus.emit('cash', { amount: -PAY.petty, reason: 'bicycle rental' });
    const onBike = this.spawnBike() || this.spawnFallbackVehicle();
    this.shift = { drops: this.pickDrops(onBike), idx: 0, deadline: this.game.time + DROP_SECS, delivered: 0, expired: 0 };
    this.game.bus.emit('mission', { kind: 'start', id: 'courier-bicycle-shift', text: 'Deliver 4 parcels - 20 seconds each' });
    this.game.hud.toast('BIKE RENTED', `4 drops - follow the blip - ${PAY.petty} dollars each`);
    (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5 });
  }

  private deliver() {
    if (!this.shift) return;
    const s = this.shift;
    s.delivered++;
    this.deliveredTotal++;
    this.game.bus.emit('cash', { amount: PAY.petty, reason: 'parcel delivery' });
    this.game.hud.toast('DELIVERED', `+${PAY.petty} dollars - ${s.delivered}/${N_DROPS}`);
    (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5 });
    s.idx++;
    if (s.idx >= N_DROPS) {
      this.shiftsDone++;
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'courier shift complete' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'courier-bicycle-shift' });
      this.game.hud.toast('SHIFT COMPLETE', `All ${N_DROPS} delivered - +${PAY.job} dollars bonus`);
      this.endShift();
    } else {
      s.deadline = this.game.time + DROP_SECS;
    }
  }

  private expire() {
    if (!this.shift) return;
    const s = this.shift;
    s.expired++;
    this.game.bus.emit('cash', { amount: -PAY.petty, reason: 'late parcel fee' });
    this.game.hud.toast('TOO LATE', `Parcel lost - late fee ${PAY.petty} dollars`);
    s.idx++;
    if (s.idx >= N_DROPS) {
      this.game.bus.emit('mission', { kind: 'fail', id: 'courier-bicycle-shift' });
      this.game.hud.toast('SHIFT OVER', `${s.delivered}/${N_DROPS} delivered - no bonus`);
      this.endShift();
    } else {
      s.deadline = this.game.time + DROP_SECS;
    }
  }

  private endShift() {
    this.shift = null;
    this.returnBike();
  }

  private cancelShift(fail: boolean) {
    if (!this.shift) return;
    if (fail) this.game.bus.emit('mission', { kind: 'abandon', id: 'courier-bicycle-shift' });
    this.shift = null;
    this.returnBike();
  }

  private returnBike() {
    const bikes = (this.game as any).bikes;
    if (this.bike) {
      const b = this.bike;
      const basket = this.basket;
      this.bike = null;
      this.basket = null;
      try {
        if (basket) { basket.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); }); }
        if (bikes?.active === b && typeof bikes.dismount === 'function') bikes.dismount(false, 0);
        if (Array.isArray(bikes?.bikes)) { const i = bikes.bikes.indexOf(b); if (i >= 0) bikes.bikes.splice(i, 1); }
        if (!b.destroyed) b.dispose();
      } catch { /* already gone */ }
    }
    if (this.vehicle) {
      const v = this.vehicle;
      this.vehicle = null;
      if (!v.destroyed && this.game.player.vehicle !== v) { try { this.game.removeVehicle(v); } catch { /* gone */ } }
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const p = this.game.player.position;
    const cam = this.game.gfx.camera.position;
    const nearHub = Math.hypot(cam.x - HUB.x, cam.z - HUB.z) < NEAR;
    this.group.visible = nearHub || !!this.shift;
    this.pulse += dt;
    if (!nearHub && !this.shift) { this.setHud(''); this.dropRing.setVisible(false); return; }
    this.hubRing.setVisible(!this.shift && nearHub);

    if (!this.shift) {
      if (!this.game.player.vehicle && !this.game.dead && Math.hypot(p.x - HUB.x, p.z - HUB.z) < 4.5) {
        (this.game as any).interact?.offer({
          id: 'courier-bike-rent', x: HUB.x, y: 1, z: HUB.z, r: 4.5, priority: 4,
          label: `Rent a bicycle - ${PAY.petty} dollars - 4 drops, ${DROP_SECS}s each`,
          act: () => this.rent(),
        });
      }
      this.setHud(nearHub ? 'Courier hub - rent a bicycle for a 4-parcel shift' : '');
      return;
    }

    const s = this.shift;
    const drop = s.drops[s.idx];
    this.blip.x = drop.x; this.blip.z = drop.z;
    this.game.frameBlips.push(this.blip);
    this.dropRing.set(drop.x, 0.06, drop.z, 2.4 + Math.sin(this.pulse * 5) * 0.35);
    this.dropRing.setColor(Math.max(0, s.deadline - this.game.time) < 6 ? 0xff2a2a : 0xff5040);
    this.dropRing.setVisible(true);

    const left = s.deadline - this.game.time;
    if (left <= 0) { this.expire(); if (!this.shift) return; }
    const cur = this.shift.drops[this.shift.idx];
    const dist = Math.hypot(p.x - cur.x, p.z - cur.z);
    const riding = !!this.game.player.vehicle || (this.game as any).bikeRide != null;
    this.setHud(`DROP ${this.shift.idx + 1}/${N_DROPS} - ${cur.name} - ${Math.max(0, Math.ceil(this.shift.deadline - this.game.time))}s LEFT - ${Math.round(dist)}m${riding ? ' - on the bike' : ''}`);
    if (dist < 4 && !this.game.dead) {
      (this.game as any).interact?.offer({
        id: 'courier-bike-deliver', x: cur.x, y: 1, z: cur.z, r: 4, priority: 5, hold: HOLD_SECS, vehicleOk: true,
        label: `Hold to deliver parcel - +${PAY.petty} dollars`,
        act: () => this.deliver(),
      });
    } else if (Math.hypot(p.x - HUB.x, p.z - HUB.z) < 4.5 && !this.game.player.vehicle) {
      (this.game as any).interact?.offer({
        id: 'courier-bike-return', x: HUB.x, y: 1, z: HUB.z, r: 4.5, priority: 3,
        label: 'Return the bicycle and end the shift',
        act: () => this.cancelShift(true),
      });
    }
  }

  dispose() {
    this.disposed = true;
    this.cancelShift(false);
    for (const h of this.hubCrates) h.remove();
    this.hubCrates.length = 0;
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.hubRing?.remove();
    this.dropRing?.remove();
    this.setHud('');
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).courierBicycleShift;
  }
}

/**
 * S1221 Key Finder - the keys are on the pavement, the car is not yours.
 * At (316, -140), 08:00-20:00, an on-foot offer starts a 4-minute hunt:
 * pocket 4 dropped keyrings in order (hold 1 s each, PAY.petty each, double
 * under 40 s), then steal the last parked car before its owner ped walks
 * back in 60 s. A returned owner costs 10 s and 50 heat. Finish pays PAY.big.
 * Cars come from game.nearestVehicle / game.vehicles, topped up with spawns;
 * the owner is a local CharacterModel (seeded from game.pedestrians if present).
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';
import { Getaway } from './Getaway';

const CX = 316, CZ = -140;
const NEAR = 300;
const HUNT_SECONDS = 240;
const KEYS = 4;
const RETURN_SECONDS = 60;
const FAST_KEY = 40;
const KIND_FALLBACK = ['sedan', 'hatchback-sports', 'suv', 'van', 'muscle'];

const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _e = new THREE.Euler();

interface HuntCar { v: Vehicle; spawned: boolean; keyX: number; keyZ: number; }

export class KeyFinder implements System {
  static anchor = { x: CX, z: CZ, r: 110 };
  private group = new THREE.Group();
  private ring!: InstHandle;
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private phase: 'keys' | 'steal' = 'keys';
  private cars: HuntCar[] = [];
  private index = 0;
  private timeLeft = 0;
  private keyT = 0;
  private returnLeft = RETURN_SECONDS;
  private acc = 0;
  private owner: CharacterModel | null = null;
  private ownerFrom = new THREE.Vector3();
  private ownerHome = new THREE.Vector3();
  private ownerReady = false;
  private keyMeshes: THREE.Group[] = [];
  private keyGeo: THREE.BufferGeometry | null = null;
  private frontGeo: THREE.BufferGeometry | null = null;
  private signGeo: THREE.BufferGeometry | null = null;
  private signMat = mats.unique({ color: 0x14141c, emissive: 0xffd23f, emissiveIntensity: 0.7, roughness: 0.4 });
  private hunts = 0;
  private getaway: Getaway;

  constructor(private game: Game) {
    this.getaway = new Getaway(game, [[399, -175, 'the chop shop'], [382, -257, 'the harbour garage']], 90, 'car');
    (game as any).keyFinder = this;
    this.group.name = 'key-finder';
    this.game.gfx.scene.add(this.group);
    this.buildFront();
    this.buildKeyMeshes();
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 2, color: 0xffd23f, owner: this.group, visible: false });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffe27a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.endHunt(false, 'You went down mid-hunt'); });
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'key-finder', name: 'KEY FINDER', glyph: 'K', bg: '#8a6d00',
        rows: () => [
          { t: 'Key Finder', s: this.active ? `${this.phase === 'keys' ? `Key ${this.index + 1}/${KEYS}` : 'Steal it before the owner returns'} - ${Math.ceil(this.timeLeft)}s left` : '08:00-20:00, 4 keys, finish pays big', c: '#ffd23f' },
          { t: 'Start a hunt', s: this.active ? 'Hunt live' : `Finish pays ${PAY.big} dollars`, act: () => this.startHunt() },
        ],
      });
    } catch { /* phone optional */ }
  }

  private buildFront() {
    // Stand 4 m west of the ring so its east edge stays off the street at x = 328.
    const FX = CX - 4;
    const parts: THREE.BufferGeometry[] = [];
    const part = (g: THREE.BufferGeometry, x: number, y: number, z: number) => { g.translate(x, y, z); parts.push(g.toNonIndexed()); };
    part(new THREE.BoxGeometry(9, 0.25, 7), FX, 0.12, CZ);
    for (const dx of [-4, 4]) part(new THREE.BoxGeometry(0.25, 3.4, 0.25), FX + dx, 1.7, CZ - 3);
    part(new THREE.BoxGeometry(9.4, 0.3, 0.3), FX, 3.5, CZ - 3);
    part(new THREE.BoxGeometry(1.2, 1.2, 1.2), FX - 5.4, 0.6, CZ + 1.5);
    part(new THREE.CylinderGeometry(0.5, 0.5, 0.9, 12), FX + 5.2, 0.45, CZ + 1.8);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      this.frontGeo = geo;
      const mesh = new THREE.Mesh(geo, mats.std({ color: 0x8a6d00, roughness: 0.75 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    this.signGeo = new THREE.BoxGeometry(8.6, 1.2, 0.12);
    const sign = new THREE.Mesh(this.signGeo, this.signMat);
    sign.position.set(FX, 3.0, CZ - 2.9); sign.castShadow = false;
    this.group.add(sign);
  }

  private buildKeyMeshes() {
    // One small merged keyring (ring + blade + fob), shared by all 4 meshes.
    const parts: THREE.BufferGeometry[] = [];
    const ring = new THREE.TorusGeometry(0.14, 0.035, 6, 12); ring.translate(0, 0.16, 0); parts.push(ring.toNonIndexed());
    const blade = new THREE.BoxGeometry(0.06, 0.42, 0.03); blade.translate(0.22, 0.14, 0); parts.push(blade.toNonIndexed());
    const fob = new THREE.BoxGeometry(0.16, 0.24, 0.05); fob.translate(-0.24, 0.14, 0); parts.push(fob.toNonIndexed());
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.keyGeo = geo;
    for (let i = 0; i < KEYS; i++) {
      const g = new THREE.Group();
      const mesh = new THREE.Mesh(geo, mats.std({ color: 0xffd23f, roughness: 0.3, metalness: 0.8, emissive: 0x664400, emissiveIntensity: 0.6 }));
      mesh.castShadow = false;
      g.add(mesh); g.visible = false;
      this.group.add(g);
      this.keyMeshes.push(g);
    }
  }

  private openHours(): boolean { const h = this.game.gfx.timeOfDay; return h >= 8 && h < 20; }

  /** four parked cars, each with a key on open ground beside it */
  private gatherCars(): HuntCar[] {
    const out: HuntCar[] = [];
    const inBuilding = (x: number, z: number) => this.game.city.buildings.some((b) => Math.abs(b.x - x) < b.w / 2 + 1.5 && Math.abs(b.z - z) < b.d / 2 + 1.5);
    const toStreet = (x: number, z: number) => Math.min(Math.abs(x - Math.round(x / 82) * 82), Math.abs(z - Math.round(z / 82) * 82));
    // beside the car, on the side of the street but never in a lane (a street is 9 m wide on each side of its middle)
    const keySpot = (cx: number, cz: number): [number, number] | null => {
      let best: [number, number] | null = null, bd = 99;
      for (let t = 0; t < 16; t++) {
        const ang = (t / 16) * Math.PI * 2, x = cx + Math.cos(ang) * 3.4, z = cz + Math.sin(ang) * 3.4, s = toStreet(x, z);
        if (s < 9.5 || s >= bd || inBuilding(x, z)) continue;
        bd = s; best = [x, z];
      }
      return best;
    };
    const far = (x: number, z: number) => out.every((c) => Math.hypot(c.v.position.x - x, c.v.position.z - z) > 6);
    const add = (v: Vehicle, spawned: boolean) => { const k = keySpot(v.position.x, v.position.z); if (k) out.push({ v, spawned, keyX: k[0], keyZ: k[1] }); };
    // real cars only when they are parked: one that drives takes its place on the map with it
    const parked = this.game.vehicles.filter((v) => !v.destroyed && !v.driver && Math.abs(v.speed) < 0.5 && this.game.player.vehicle !== v && Math.hypot(v.position.x - CX, v.position.z - CZ) < 60)
      .sort((p, q) => p.position.distanceTo(this.game.player.position) - q.position.distanceTo(this.game.player.position));
    for (const v of parked) { if (out.length >= KEYS) break; if (far(v.position.x, v.position.z) && !inBuilding(v.position.x, v.position.z)) add(v, false); }
    const kinds = KIND_FALLBACK.filter((k) => k in VEHICLE_SPECS), turn = Math.random() * 6;
    for (let i = 0; i < 90 && out.length < KEYS && kinds.length; i++) {
      const ang = turn + i * 2.4, r = 14 + (i % 9) * 3, x = CX + Math.cos(ang) * r, z = CZ + Math.sin(ang) * r;
      if (toStreet(x, z) < 11 || inBuilding(x, z) || !far(x, z) || !keySpot(x, z)) continue;
      const n = out.length, v = this.game.spawnVehicle(kinds[n % kinds.length], new THREE.Vector3(x, 0.9, z), -ang + Math.PI / 2, [0x2a6fd8, 0xd84a3a, 0x3ad88a, 0xffd23f][n % 4]);
      v.input.handbrake = true; add(v, true);
    }
    return out;
  }

  private spawnOwner() {
    this.removeOwner();
    // Seed the owner's home from a real pedestrian if one is nearby, else local.
    let hx = CX + 34, hz = CZ + 6;
    try {
      const peds: { position?: THREE.Vector3 }[] = (this.game as any).pedestrians?.peds ?? [];
      for (const p of peds) {
        if (p.position && Math.hypot(p.position.x - CX, p.position.z - CZ) < 45) { hx = p.position.x; hz = p.position.z; break; }
      }
    } catch { /* fall back to the (316, -140) area */ }
    const m = new CharacterModel(MODELS.woman ?? MODELS.man);
    m.applyLook(randomLook('casual', true, () => 0.3));
    m.object.position.set(hx, 0, hz);
    m.object.rotation.y = Math.PI;
    m.whenReady.then(() => { if (!this.disposed && this.owner === m) m.play('idle', 0); }).catch(() => {});
    this.group.add(m.object);
    this.owner = m;
    this.ownerHome.set(hx, 0, hz);
    this.ownerFrom.set(hx, 0, hz);
    this.ownerReady = true;
  }

  private removeOwner() {
    if (this.owner) {
      this.group.remove(this.owner.object);
      this.owner = null;
      this.ownerReady = false;
    }
  }

  private startHunt() {
    if (this.disposed || this.active || this.game.dead || this.game.player.vehicle) return;
    const p = this.game.player.position;
    if (Math.hypot(p.x - CX, p.z - CZ) > 7) { this.game.hud.toast('KEY FINDER', 'Go to the yellow stand first'); return; }
    if (!this.openHours()) { this.game.hud.toast('KEY FINDER CLOSED', 'Open 08:00-20:00'); return; }
    this.cars = this.gatherCars();
    if (this.cars.length < KEYS) { this.game.hud.toast('KEY FINDER', 'Not enough parked cars around - try again in a moment'); return; }
    this.index = 0; this.timeLeft = HUNT_SECONDS; this.keyT = 0; this.active = true; this.phase = 'keys';
    this.spawnOwner();
    this.hunts++;
    this.game.bus.emit('mission', { kind: 'start', id: 'key-finder', text: `Pocket ${KEYS} dropped keys, then steal the car and get away` });
    this.game.hud.toast('KEY HUNT', `${KEYS} keys dropped - pocket them in order, fast keys pay double`);
    this.showCurrent();
  }

  private showCurrent() {
    for (const g of this.keyMeshes) g.visible = false;
    if (!this.active) return;
    const c = this.cars[this.index];
    if (this.phase === 'keys' && c) {
      const g = this.keyMeshes[this.index];
      if (g) { g.position.set(c.keyX, 0.16, c.keyZ); g.visible = true; }
      this.blip.x = c.keyX; this.blip.z = c.keyZ; this.blip.color = '#ffd23f'; this.blip.size = 10;
      this.ring.set(c.keyX, 0.06, c.keyZ, 1.6); this.ring.setColor(0xffd23f); this.ring.setVisible(true);
    } else if (this.phase === 'steal' && c) {
      this.blip.x = c.v.position.x; this.blip.z = c.v.position.z; this.blip.color = '#ff5040'; this.blip.size = 12;
      this.ring.set(c.v.position.x, 0.06, c.v.position.z, 2.6); this.ring.setColor(0xff5040); this.ring.setVisible(true);
    }
  }

  private pocketKey() {
    if (!this.active || this.phase !== 'keys') return;
    const c = this.cars[this.index];
    if (!c) return;
    const fast = this.keyT < FAST_KEY;
    const pay = fast ? PAY.petty * 2 : PAY.petty;
    this.game.bus.emit('cash', { amount: pay, reason: fast ? 'fast key pocketed' : 'key pocketed' });
    this.game.hud.toast(fast ? 'FAST KEY' : 'KEY POCKETED', `+${pay} dollars - key ${this.index + 1}/${KEYS}${fast ? ' (double!)' : ''}`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    this.index++;
    if (this.index >= KEYS) {
      this.phase = 'steal';
      this.returnLeft = RETURN_SECONDS;
      this.resetOwnerHome();
      const car = this.cars[KEYS - 1];
      this.game.hud.toast('ALL KEYS POCKETED', `Steal the car before its owner returns in ${RETURN_SECONDS}s`);
    } else {
      this.keyT = 0;
    }
    this.showCurrent();
  }

  private resetOwnerHome() {
    const car = this.cars[KEYS - 1];
    if (!car || !this.owner) return;
    // Owner reappears 38 m away from the car and walks back.
    const dx = car.v.position.x - this.ownerHome.x, dz = car.v.position.z - this.ownerHome.z;
    const len = Math.hypot(dx, dz) || 1;
    const hx = car.v.position.x - (dx / len) * 38, hz = car.v.position.z - (dz / len) * 38;
    this.ownerHome.set(hx, 0, hz);
    this.ownerFrom.set(hx, 0, hz);
    this.owner.object.position.set(hx, 0, hz);
    this.ownerReady = true;
    this.owner.whenReady.then(() => { if (!this.disposed && this.owner) this.owner.play('walk', 0); }).catch(() => {});
  }

  private ownerReturned() {
    if (!this.active || this.phase !== 'steal') return;
    this.timeLeft = Math.max(0, this.timeLeft - 10);
    try { this.game.wanted?.addHeat(50); } catch { /* wanted optional */ }
    this.game.bus.emit('crime', { kind: 'key-finder-owner', heat: 50, position: this.game.player.position.clone() });
    this.game.hud.toast('OWNER RETURNED', 'Cost 10 seconds and 50 heat - grab the car now');
    this.returnLeft = RETURN_SECONDS;
    this.resetOwnerHome();
  }

  private stealCar() {
    if (!this.active || this.phase !== 'steal' || this.getaway.on) return;
    const car = this.cars[KEYS - 1];
    if (!car || car.v.destroyed) { this.endHunt(false, 'The car vanished'); return; }
    try { car.v.input.handbrake = false; } catch { /* input optional */ }
    try { this.game.player.enter(car.v); this.game.bus.emit('playerEnterVehicle', { vehicle: car.v }); } catch { /* stay on foot */ }
    this.ring.setVisible(false);
    for (const g of this.keyMeshes) g.visible = false;
    this.removeOwner();
    this.setHud('');
    this.getaway.start(() => {
      this.game.bus.emit('cash', { amount: PAY.big, reason: 'key finder steal' });
      this.game.hud.toast('CAR STOLEN', `+${PAY.big} dollars - keys pocketed, owner beaten`);
      try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.6 }); } catch { /* optional */ }
      this.endHunt(true, 'Car stolen');
    }, () => this.endHunt(false, 'The getaway failed'));
  }

  private endHunt(ok: boolean, why: string) {
    if (!this.active) return;
    this.getaway.stop();
    this.active = false;
    this.ring.setVisible(false);
    for (const g of this.keyMeshes) g.visible = false;
    this.removeOwner();
    this.game.bus.emit('mission', { kind: ok ? 'pass' : 'fail', id: 'key-finder' });
    if (!ok) this.game.hud.toast('HUNT OVER', why);
    this.setHud('');
    this.clearSpawnedCars();
  }

  private clearSpawnedCars() {
    for (const c of this.cars) {
      if (c.spawned && !c.v.destroyed && this.game.player.vehicle !== c.v) {
        try { this.game.removeVehicle(c.v); } catch { /* already gone */ }
      }
    }
    this.cars = [];
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  busy(): boolean { return this.active || this.getaway.on; }

  debug() {
    return {
      active: this.active,
      visible: this.group.visible,
      phase: this.active ? this.phase : 'idle',
      keys: this.index,
      timeLeft: Math.max(0, Math.ceil(this.timeLeft)),
      returnLeft: Math.max(0, Math.ceil(this.returnLeft)),
      hunts: this.hunts,
    };
  }

  update(dt: number) {
    if (this.getaway.tick(dt)) return;
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const camNear = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < NEAR * NEAR;
    this.group.visible = camNear || this.active;
    this.signMat.emissiveIntensity = 0.6 + Math.sin(this.game.time * 3) * 0.25;
    if (!camNear && !this.active) { this.setHud(''); return; }

    const p = this.game.player.position;
    if (!this.active) {
      this.ring.set(CX, 0.06, CZ, 2.2 + Math.sin(this.game.time * 3) * 0.3);
      this.ring.setVisible(camNear);
      if (camNear) { this.blip.x = CX; this.blip.z = CZ; this.blip.color = this.openHours() ? '#ffd23f' : '#888888'; this.blip.size = 9; this.game.frameBlips.push(this.blip); }
      this.setHud('');
      if (!this.game.dead && !this.game.player.vehicle && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 49) {
        (this.game as any).interact?.offer({
          id: 'key-finder-start', x: CX, y: 1, z: CZ, r: 7, priority: this.openHours() ? 4 : 0,
          label: this.openHours() ? `Start key hunt - ${KEYS} keys, finish pays ${PAY.big} dollars` : 'Key Finder closed - open 08:00-20:00',
          act: () => this.startHunt(),
        });
      }
      return;
    }

    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.endHunt(false, 'Out of time - the keys went cold'); return; }
    if (this.phase === 'keys') {
      this.keyT += dt;
      const c = this.cars[this.index];
      if (!c || c.v.destroyed) { this.endHunt(false, 'A target car vanished'); return; }
      const g = this.keyMeshes[this.index];
      if (g) { g.position.y = 0.16 + Math.sin(this.game.time * 4) * 0.05; g.rotation.y = this.game.time * 2.5; }
      if (!this.game.dead && !this.game.player.vehicle) {
        (this.game as any).interact?.offer({
          id: 'key-finder-pocket', x: c.keyX, y: 0.6, z: c.keyZ, r: 3.5, priority: 7, hold: 1,
          label: `Pocket key ${this.index + 1}/${KEYS} - hold to work${this.keyT < FAST_KEY ? ` (${Math.ceil(FAST_KEY - this.keyT)}s for double pay)` : ''}`,
          act: () => this.pocketKey(),
        });
      }
      this.setHud(`KEY ${this.index + 1}/${KEYS} - ${Math.ceil(this.timeLeft)}s left`);
    } else {
      // Steal phase: owner walks home -> car; 1 Hz return check.
      this.returnLeft -= dt;
      if (this.owner) {
        this.owner.update(dt);
        const car = this.cars[KEYS - 1];
        if (car && this.ownerReady) {
          const o = this.owner.object.position;
          const dx = car.v.position.x - o.x, dz = car.v.position.z - o.z;
          const d = Math.hypot(dx, dz);
          if (d > 0.1) {
            const step = Math.min(d, dt * 1.35);
            o.x += (dx / d) * step; o.z += (dz / d) * step;
            this.owner.object.rotation.y = Math.atan2(dx, dz);
          }
        }
      }
      this.acc += dt;
      if (this.acc >= 1) {
        this.acc = 0;
        const car = this.cars[KEYS - 1];
        if (car && this.owner) {
          const d = Math.hypot(this.owner.object.position.x - car.v.position.x, this.owner.object.position.z - car.v.position.z);
          if (d < 3.5 || this.returnLeft <= 0) this.ownerReturned();
        }
      }
      if (!this.game.dead && !this.game.player.vehicle) {
        const car = this.cars[KEYS - 1];
        if (car) {
          (this.game as any).interact?.offer({
            id: 'key-finder-steal', x: car.v.position.x, y: 1, z: car.v.position.z, r: 4.5, priority: 8,
            label: `Steal the car - owner back in ${Math.max(0, Math.ceil(this.returnLeft))}s`,
            act: () => this.stealCar(),
          });
        }
      }
      this.setHud(`STEAL THE CAR - owner back in ${Math.max(0, Math.ceil(this.returnLeft))}s - ${Math.ceil(this.timeLeft)}s left`);
    }
    this.game.frameBlips.push(this.blip);
  }

  dispose() {
    this.getaway.dispose();
    this.disposed = true;
    this.active = false;
    this.clearSpawnedCars();
    this.removeOwner();
    this.hud?.remove();
    this.ring.remove();
    this.game.gfx.scene.remove(this.group);
    this.signMat.dispose();
    this.keyGeo?.dispose();
    this.frontGeo?.dispose();
    this.signGeo?.dispose();
    delete (this.game as any).keyFinder;
  }
}

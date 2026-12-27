/**
 * S1370 - Fare Dodger Ferry. Hide in the crowd, ride free.
 * Board a 4-minute crossing on foot at the moored ferry deck (276, 392).
 * A conductor sweeps three deck zones on a 12 s clock (4 s each, beam
 * marker over the inspected zone). Being seen in the inspected zone fills
 * the fare meter: full meter = 100 dollars fine + 25 heat. Duck behind
 * luggage stacks or blend with a passenger ped to stay unseen. Passing
 * through a zone while the conductor watches elsewhere pays PAY.petty;
 * arrive with all three zones visited unseen for PAY.gig.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = 276, CZ = 392;
// Shortened deck (36 m, z 362..398) so it fits the beach park clear of
// street z=410 and the walk-in building at (287, 369).
const DECK_CZ = 380;
const DECK_X0 = 270, DECK_X1 = 282, DECK_Z0 = 362, DECK_Z1 = 398;
const ZONES = [
  { name: 'Bow', x: CX, z: 368 },
  { name: 'Middeck', x: CX, z: 380 },
  { name: 'Stern', x: CX, z: 392 },
];
const HIDE_SPOTS: { x: number; z: number }[] = [
  { x: 272, z: 368 }, { x: 280, z: 368 }, { x: 272, z: 380 }, { x: 280, z: 380 }, { x: 272, z: 392 }, { x: 280, z: 392 },
];
const RIDE_S = 240, SWEEP_S = 12, ZONE_S = 4;
const NEAR = 260, FAR_PEDS = 130;
const _v = new THREE.Vector3();

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count, c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
function box(parts: THREE.BufferGeometry[], x: number, y: number, z: number, sx: number, sy: number, sz: number, hex: number, ry = 0) {
  const g = new THREE.BoxGeometry(sx, sy, sz).toNonIndexed();
  if (ry) g.rotateY(ry);
  g.translate(x, y, z);
  parts.push(tint(g, hex));
}

interface Walker { m: CharacterModel; x: number; z: number; tx: number; tz: number; yaw: number; retarget: number }

export class FareDodgerFerry implements System {
  static anchor = { x: CX, z: CZ, r: 130 };
  private group = new THREE.Group();
  private disposed = false;
  private deck: THREE.Mesh | null = null;
  private beam!: InstHandle;
  private zoneDiscs: InstHandle[] = [];
  private hideRings: InstHandle[] = [];
  private blip = { x: CX, z: CZ, color: '#ffd23f', size: 8 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private passengers: Walker[] = [];
  private conductor: Walker | null = null;
  private riding = false;
  private rideT = 0;
  private sweepT = 0;
  private inspected = 0;
  private meter = 0;
  private prevZone = -1;
  private visited = new Set<number>();
  private tickAcc = 0;
  private rides = 0;
  private fleetPresent = false;

  constructor(private game: Game) {
    (game as any).fareDodgerFerry = this;
    this.group.name = 'fare-dodger-ferry';
    try { this.fleetPresent = !!this.game.feature('FerryFleet')?.debug?.(); } catch { this.fleetPresent = false; }
    this.game.gfx.scene.add(this.group);
    this.buildDeck();
    this.buildMarkers();
    this.buildPeople();
    const phone = (this.game as any).phone;
    if (phone && typeof phone.registerApp === 'function') phone.registerApp({
      key: 'fare-dodger', name: 'FARE DODGER', glyph: 'F', bg: '#1a7a8a',
      rows: () => [
        { t: 'Moored ferry', s: this.riding ? `Ride live - meter ${Math.round(this.meter)}%` : this.openHours() ? `Open 07:00-23:00 - finish ${PAY.gig} dollars` : 'Closed - opens 07:00' },
        { t: 'Board free', s: this.riding ? 'On the crossing' : 'Dodge the conductor sweep', act: () => this.start() },
      ],
    });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
  }

  private buildDeck() {
    const parts: THREE.BufferGeometry[] = [];
    box(parts, CX, -0.8, DECK_CZ, 13, 1.6, 36, 0x274b5e);
    box(parts, CX, -0.2, DECK_CZ, 12.6, 0.4, 35, 0x8a5a3a);
    box(parts, CX, 0.25, 364, 12, 1.6, 5, 0xd8dde2);
    box(parts, CX, 0.25, 366.4, 12, 0.3, 0.3, 0x1a7a8a);
    box(parts, CX - 5.6, 0.8, DECK_CZ, 0.25, 1.6, 35, 0x5a6470);
    box(parts, CX + 5.6, 0.8, DECK_CZ, 0.25, 1.6, 35, 0x5a6470);
    box(parts, CX, 1.6, DECK_CZ, 12.6, 0.18, 0.18, 0xd8dde2);
    box(parts, 274, 0.35, 373, 1.6, 0.7, 1.1, 0x8a5a3a, 0.2);
    box(parts, 274.4, 0.95, 373, 1.4, 0.6, 0.95, 0x6a4a2a, -0.15);
    box(parts, 278, 0.35, 387, 1.6, 0.7, 1.1, 0x3a5a8a, 0.1);
    box(parts, 278.4, 0.95, 387, 1.4, 0.6, 0.95, 0x8a3a2a, 0.25);
    box(parts, CX - 5.2, 0.3, 368, 0.9, 0.6, 0.7, 0xc9a34a);
    box(parts, CX + 5.2, 0.3, 392, 0.9, 0.6, 0.7, 0xc9a34a);
    box(parts, CX, 0.3, 394, 2.2, 0.6, 0.8, 0xe8e2d0);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.deck = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.8 }));
    this.deck.castShadow = false; this.deck.receiveShadow = true;
    this.deck.matrixAutoUpdate = false; this.deck.updateMatrix();
    this.deck.userData.noBatch = true;
    this.group.add(this.deck);
  }

  private buildMarkers() {
    this.beam = inst.add('beam', { x: CX, y: 0.2, z: 392, sx: 8, sy: 14, sz: 8, color: 0xffd23f, owner: this.group });
    for (const zn of ZONES) {
      this.zoneDiscs.push(inst.add('disc', { x: zn.x, y: 0.25, z: zn.z, scale: 5.4, color: 0xffd23f, owner: this.group }));
    }
    for (const h of HIDE_SPOTS) {
      this.hideRings.push(inst.add('ringThin', { x: h.x, y: 0.25, z: h.z, scale: 1.6, color: 0x3cdc5a, owner: this.group }));
    }
  }

  private makeWalker(x: number, z: number, female: boolean, kind: 'casual' | 'worker'): Walker {
    const m = new CharacterModel(female ? MODELS.woman : MODELS.man);
    m.applyLook(randomLook(kind, female, () => 0.2 + Math.random() * 0.6));
    m.object.position.set(x, 0.2, z);
    this.group.add(m.object);
    return { m, x, z, tx: x, tz: z, yaw: 0, retarget: Math.random() * 3 };
  }

  private buildPeople() {
    for (let i = 0; i < 6; i++) {
      const p = this.makeWalker(DECK_X0 + 2 + (i % 3) * 3.5, DECK_Z0 + 4 + Math.floor(i / 3) * 14, i % 2 === 1, 'casual');
      this.passengers.push(p);
    }
    this.conductor = this.makeWalker(CX, 392, false, 'worker');
    this.conductor.m.applyLook(randomLook('police', false, () => 0.4));
  }

  private openHours(): boolean { const h = this.game.gfx.timeOfDay; return h >= 7 && h < 23; }

  start() {
    if (this.disposed || this.riding) return;
    this.riding = true; this.rideT = RIDE_S; this.sweepT = 0; this.inspected = 0;
    this.meter = 0; this.prevZone = -1; this.visited.clear(); this.tickAcc = 0;
    this.game.bus.emit('mission', { kind: 'start', id: 'fare-dodger-ferry', text: 'Ride free - dodge the conductor' });
    this.game.hud.toast('FARE DODGER', `4 minutes - conductor sweeps every ${SWEEP_S} s - stay out of the beam`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.4, position: _v.set(CX, 1, CZ) });
  }

  stop() { if (!this.riding) return; this.riding = false; this.setHud(''); }

  busy(): boolean { return this.riding; }

  private endRide(ok: boolean, reason: string) {
    this.riding = false; this.setHud('');
    if (ok) {
      const all = this.visited.size >= 3;
      const pay = all ? PAY.gig : PAY.job;
      this.rides++;
      this.game.bus.emit('cash', { amount: pay, reason: 'fare dodger ferry' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'fare-dodger-ferry', text: reason });
      this.game.hud.toast('UNSEEN ARRIVAL', `+${pay} dollars - ${this.visited.size}/3 zones slipped past`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'fare-dodger-ferry', text: reason });
      this.game.hud.toast('CAUGHT', reason);
    }
  }

  private zoneOf(p: THREE.Vector3): number {
    if (p.x < DECK_X0 - 1 || p.x > DECK_X1 + 1 || p.z < DECK_Z0 - 2 || p.z > DECK_Z1 + 2) return -1;
    if (p.z < 374) return 0; if (p.z < 386) return 1; return 2;
  }

  private hiddenFromConductor(p: THREE.Vector3): boolean {
    for (const h of HIDE_SPOTS) if ((p.x - h.x) ** 2 + (p.z - h.z) ** 2 < 5.3) return true;
    for (const w of this.passengers) if ((p.x - w.x) ** 2 + (p.z - w.z) ** 2 < 5.3) return true;
    return false;
  }

  private stepWalker(w: Walker, dt: number, speed: number) {
    w.retarget -= dt;
    if (w.retarget <= 0) {
      w.retarget = 3 + Math.random() * 4;
      w.tx = DECK_X0 + 1.5 + Math.random() * (DECK_X1 - DECK_X0 - 3);
      w.tz = DECK_Z0 + 3 + Math.random() * (DECK_Z1 - DECK_Z0 - 6);
    }
    const dx = w.tx - w.x, dz = w.tz - w.z, dist = Math.hypot(dx, dz);
    if (dist < 0.4) { w.m.locomote(0); return; }
    const s = Math.min(speed, dist) / Math.max(dt, 0.001);
    w.x += (dx / dist) * Math.min(speed * dt, dist);
    w.z += (dz / dist) * Math.min(speed * dt, dist);
    w.yaw = Math.atan2(dx, dz);
    w.m.object.position.set(w.x, 0.2, w.z);
    w.m.object.rotation.y = w.yaw;
    w.m.locomote(speed); w.m.update(dt);
  }

  private sweepTick() {
    const p = this.game.player.position;
    const z = this.zoneOf(p);
    if (this.riding && z !== this.prevZone && z >= 0) {
      if (z !== this.inspected && !this.visited.has(z)) {
        this.visited.add(z);
        this.game.bus.emit('cash', { amount: PAY.petty, reason: 'zone slipped past conductor' });
        this.game.hud.toast('SLIPPED PAST', `+${PAY.petty} dollars - ${ZONES[z].name} unseen`);
      }
      this.prevZone = z;
    }
    if (!this.riding || this.game.dead) return;
    const exposed = z === this.inspected && !this.hiddenFromConductor(p);
    if (exposed) {
      this.meter = Math.min(100, this.meter + 20);
      if (this.meter >= 100) {
        this.game.bus.emit('cash', { amount: -100, reason: 'ferry fare fine' });
        this.game.wanted.addHeat(25);
        this.endRide(false, 'Fare meter full - 100 dollars fine, +25 heat');
        return;
      }
    } else this.meter = Math.max(0, this.meter - 4);
    if (z === -1 && this.riding) this.meter = Math.min(100, this.meter + 10);
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const near = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < NEAR * NEAR;
    this.group.visible = near;
    this.beam.setVisible(near && this.riding);
    for (const d of this.zoneDiscs) d.setVisible(near);
    for (const r of this.hideRings) r.setVisible(near);
    if (!near) { this.setHud(''); return; }
    const p = this.game.player.position;
    const playerNear = (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 220;
    if (playerNear && this.openHours()) this.game.frameBlips.push(this.blip);
    const camNearPeds = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < FAR_PEDS * FAR_PEDS;
    if (camNearPeds) {
      for (const w of this.passengers) this.stepWalker(w, dt, 1.1);
      if (this.conductor) {
        const tgt = ZONES[this.inspected];
        this.conductor.tx = tgt.x; this.conductor.tz = tgt.z; this.conductor.retarget = 999;
        this.stepWalker(this.conductor, dt, 2.2);
      }
    }
    if (!this.riding) {
      if (playerNear && !this.game.player.vehicle && !this.game.dead && this.openHours()) {
        (this.game as any).interact?.offer({
          id: 'fare-dodger-board', x: CX, y: 1, z: CZ, r: 7, priority: 4,
          label: `Board the ferry free - dodge the conductor, finish pays ${PAY.gig} dollars`,
          act: () => this.start(),
        });
        this.setHud(`FARE DODGER FERRY - 4 minutes, 3 zones, finish ${PAY.gig} dollars`);
      } else this.setHud('');
      return;
    }
    if (this.game.player.vehicle || this.game.dead) { this.stop(); return; }
    const d = Math.min(dt, 0.05);
    this.rideT -= d;
    this.sweepT -= d;
    if (this.sweepT <= 0) { this.sweepT = ZONE_S; this.inspected = (this.inspected + 1) % 3; }
    const zn = ZONES[this.inspected];
    this.beam.set(zn.x, 0.2, zn.z);
    this.beam.setColor(this.meter > 50 ? 0xff3344 : 0xffd23f);
    this.zoneDiscs[this.inspected].setColor(0xff4433);
    this.zoneDiscs[(this.inspected + 1) % 3].setColor(0x3cdc5a);
    this.zoneDiscs[(this.inspected + 2) % 3].setColor(0x3cdc5a);
    this.tickAcc += d;
    if (this.tickAcc >= 1) { this.tickAcc = 0; this.sweepTick(); if (!this.riding) return; }
    const mins = Math.floor(this.rideT / 60), secs = Math.ceil(this.rideT % 60);
    this.setHud(`FARE DODGER - ${mins}:${String(secs).padStart(2, '0')} left - ${ZONES[this.inspected].name} inspected - meter ${Math.round(this.meter)}% - zones ${this.visited.size}/3`);
    if (this.rideT <= 0) this.endRide(true, 'Arrived unseen');
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  debug() {
    return {
      active: this.riding, visible: this.group.visible, meter: Math.round(this.meter),
      inspected: ZONES[this.inspected]?.name ?? '', inspectedIndex: this.inspected,
      zonesVisited: [...this.visited], rideLeft: Math.max(0, Math.round(this.rideT)),
      passengers: this.passengers.length, conductor: !!this.conductor,
      fleetPresent: this.fleetPresent, rides: this.rides, open: this.openHours(),
    };
  }

  dispose() {
    this.disposed = true; this.riding = false;
    this.beam.remove();
    for (const d of this.zoneDiscs) d.remove();
    for (const r of this.hideRings) r.remove();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh && m.geometry) m.geometry.dispose(); });
    this.hud?.remove();
    delete (this.game as any).fareDodgerFerry;
  }
}

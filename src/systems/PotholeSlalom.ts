import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';

const CX = 815, CZ = 447;
const ROAD_Z = 440;
const NEAR = 300;
const RUN_SECS = 180;
const OPEN_H = 10, CLOSE_H = 18;
const KERB = 7.2;
const MIN_HOP_KMH = 30;
const ACCENT = 0xffd23f;

// Six potholes, 20 m apart along the 440 field track, weaving +/-2 m in z
// so the slalom snakes. x 755..855, clear of the runway field; barriers sit
// at z 432 / 448.
const HOLES: ReadonlyArray<{ x: number; z: number }> = [
  { x: 755, z: 440 }, { x: 775, z: 438 }, { x: 795, z: 442 },
  { x: 815, z: 439 }, { x: 835, z: 441 }, { x: 855, z: 440 },
];
const START_X = 745;

interface Hole {
  x: number; z: number;
  disc: InstHandle; ring: InstHandle;
  cool: number;      // seconds before it can launch again
  launched: boolean; // a hop is airborne off this hole right now
  cleared: boolean;  // a clean hop has been banked off this hole
}

export class PotholeSlalom implements System {
  static anchor = { x: 815, z: 447, r: 140 };
  private group = new THREE.Group();
  private holes: Hole[] = [];
  private startRing: InstHandle;
  private blip: Blip = { x: START_X, z: ROAD_Z, color: '#ffd23f', size: 10 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private left = RUN_SECS;
  private hops = 0;
  private streak = 0;
  private bestStreak = 0;
  private tickAcc = 0;
  private wasAir = false;
  private airT = 0;
  private pending: Hole | null = null;
  private spawnedCar: Vehicle | null = null;
  private pulseT = 0;

  constructor(private game: Game) {
    (game as any).potholeSlalom = this;
    this.group.name = 'pothole-slalom';
    this.group.userData.noBatch = true;
    this.game.gfx.scene.add(this.group);
    this.build();
    this.startRing = inst.add('ring', { x: START_X, y: 0.06, z: ROAD_Z, scale: 3.2, color: ACCENT, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
  }

  private build() {
    // Hero dressing: BOUNCE neon over the start, gantry at the finish end,
    // barriers on both sidewalks, cones flanking each pothole, lamps.
    props.add(this.group, 'neon', { x: CX, y: 4.2, z: 452, text: 'BOUNCE', color: ACCENT });
    props.add(this.group, 'gantry', { x: 865, z: ROAD_Z, rotY: Math.PI / 2, text: 'POTHOLE SLALOM', color: ACCENT });
    props.add(this.group, 'lamp', { x: CX - 12, z: 452 });
    props.add(this.group, 'lamp', { x: CX + 12, z: 452 });
    props.add(this.group, 'floodlight', { x: START_X - 6, z: 452, rotY: 0.4 });
    props.add(this.group, 'stall', { x: START_X - 4, z: 454, text: 'BOUNCE CREW', color: ACCENT });
    props.add(this.group, 'crates', { x: START_X + 5, z: 454, rotY: 0.3, color: ACCENT });
    for (let i = 0; i < 6; i++) {
      const bx = 755 + i * 20;
      props.add(this.group, 'barrier', { x: bx, z: 432, rotY: 0 });
      props.add(this.group, 'barrier', { x: bx, z: 448, rotY: Math.PI });
    }
    for (const h of HOLES) {
      props.add(this.group, 'cones', { x: h.x - 5, z: h.z - 4.5, rotY: Math.PI / 2, color: ACCENT });
      props.add(this.group, 'cones', { x: h.x + 5, z: h.z + 4.5, rotY: -Math.PI / 2, color: ACCENT });
      const disc = inst.add('disc', { x: h.x, y: 0.04, z: h.z, scale: 2.1, color: 0x23272d, owner: this.group });
      const ring = inst.add('ring', { x: h.x, y: 0.06, z: h.z, scale: 2.8, color: 0x35e0ff, owner: this.group });
      this.holes.push({ x: h.x, z: h.z, disc, ring, cool: 0, launched: false, cleared: false });
    }
    // Dark cracked-rim discs read as potholes; a thin bright rim keeps them
    // findable at speed. One merged rim mesh for all six holes.
    const parts: THREE.BufferGeometry[] = [];
    for (const h of HOLES) {
      const g = new THREE.RingGeometry(1.9, 2.35, 20).rotateX(-Math.PI / 2).toNonIndexed();
      g.translate(h.x, 0.05, h.z);
      parts.push(g);
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      const rim = new THREE.Mesh(geo, mats.basic({ color: 0x9aa3ad }));
      rim.castShadow = false; rim.receiveShadow = false;
      rim.matrixAutoUpdate = false; rim.updateMatrix();
      this.group.add(rim);
      this.rimGeo = geo;
    }
  }

  private rimGeo: THREE.BufferGeometry | null = null;

  busy() { return this.active; }

  start() {
    if (this.active || this.disposed) return;
    this.active = true;
    this.left = RUN_SECS; this.hops = 0; this.streak = 0; this.bestStreak = 0;
    this.tickAcc = 0; this.wasAir = false; this.airT = 0; this.pending = null;
    for (const h of this.holes) {
      h.cool = 0; h.launched = false; h.cleared = false;
      h.ring.setColor(0x35e0ff); h.ring.setVisible(true);
      h.disc.setVisible(true);
    }
    this.blip.x = START_X; this.blip.z = ROAD_Z;
    if (!this.game.player.vehicle) {
      try {
        const kind = 'sports';
        this.spawnedCar = this.game.spawnVehicle(kind, new THREE.Vector3(START_X, 0.9, ROAD_Z), Math.PI / 2, 0xffd23f);
      } catch { this.spawnedCar = null; }
      if (this.spawnedCar) this.game.hud.toast('SLALOM CAR READY', 'Jump in, then hit the holes at speed');
    }
    this.game.bus.emit('mission', { kind: 'start', id: 'pothole-slalom', text: 'Pothole slalom: launch off all six holes, stay off the kerb' });
    this.game.hud.toast('POTHOLE SLALOM', 'Hit a hole at 30+ - hop clean for cash, kerb costs 10 s');
    this.playSound(0.5);
  }

  stop() { if (this.active) this.end(false); }

  private end(ok: boolean) {
    this.active = false; this.pending = null; this.wasAir = false;
    if (this.spawnedCar && !this.spawnedCar.destroyed && this.game.player.vehicle !== this.spawnedCar) {
      try { this.game.removeVehicle(this.spawnedCar); } catch { /* already gone */ }
    }
    this.spawnedCar = null;
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'pothole slalom six in a row' });
      this.game.hud.toast('SIX IN A ROW', `+${PAY.gig} dollars gig bonus`);
      this.game.bus.emit('mission', { kind: 'pass', id: 'pothole-slalom' });
    } else if (this.hops > 0) {
      this.game.hud.toast('SLALOM OVER', `${this.hops} clean hops, best streak ${this.bestStreak}`);
      this.game.bus.emit('mission', { kind: 'fail', id: 'pothole-slalom' });
    }
    this.setHud('');
  }

  private launch(h: Hole, v: Vehicle) {
    const mass = v.spec.mass;
    try { v.body.applyImpulse({ x: 0, y: mass * (5.2 + Math.min(1.6, v.speedKmh * 0.02)), z: 0 }, true); } catch { /* physics optional */ }
    h.launched = true; h.cool = 1.2;
    this.pending = h;
    this.game.hud.toast('AIRBORNE', 'Land on the road - not the kerb!');
    this.playSound(0.45);
  }

  private land(h: Hole, z: number) {
    h.launched = false;
    if (Math.abs(z - ROAD_Z) <= KERB) {
      this.hops++; this.streak++; h.cleared = true;
      this.bestStreak = Math.max(this.bestStreak, this.streak);
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'clean pothole hop' });
      this.game.hud.toast(`CLEAN HOP ${this.hops}/6`, `+${PAY.job} dollars - streak ${this.streak}`);
      h.ring.setColor(0x3cdc5a);
      this.playSound(0.5);
      this.blip.x = this.nextHole()?.x ?? h.x; this.blip.z = this.nextHole()?.z ?? h.z;
      if (this.streak >= 6) this.end(true);
    } else {
      this.left = Math.max(0, this.left - 10);
      this.streak = 0;
      this.game.hud.toast('KERB LANDING', '-10 seconds - streak wiped');
      h.ring.setColor(0xff4444);
      try { this.game.wanted?.addHeat(8); } catch { /* heat is a bonus */ }
      this.playSound(0.35);
      if (this.left <= 0) this.end(false);
    }
  }

  private nextHole(): Hole | null {
    for (const h of this.holes) if (!h.cleared) return h;
    return null;
  }

  private playSound(vol: number) {
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: vol, position: new THREE.Vector3(CX, 1, ROAD_Z) }); } catch { /* no audio */ }
  }

  private step(d: number) {
    const v = this.game.player.vehicle;
    if (!v || v.destroyed) { this.setHud(this.active ? `SLALOM - ${this.left}s left - get in a car` : ''); return; }
    const t = v.body.translation();
    const air = v.grounded === 0;
    if (air) this.airT += d;
    // Landing: airborne -> wheels back on, with a hop pending.
    if (this.wasAir && !air && v.grounded >= 2 && this.pending && this.airT > 0.25) {
      const h = this.pending; this.pending = null;
      const airT = this.airT; this.airT = 0;
      void airT;
      this.land(h, t.z);
      if (!this.active) return;
    } else if (!air) this.airT = 0;
    this.wasAir = air;
    if (this.pending) return; // already airborne off a hole; wait for the landing
    const kmh = v.speedKmh;
    for (const h of this.holes) {
      h.cool = Math.max(0, h.cool - d);
      if (h.cool > 0 || h.launched) continue;
      const dx = t.x - h.x, dz = t.z - h.z;
      if (dx * dx + dz * dz > 5.3) continue; // ~2.3 m reach
      if (kmh >= MIN_HOP_KMH && v.grounded >= 1) this.launch(h, v);
      break;
    }
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    this.group.visible = dx * dx + dz * dz < NEAR * NEAR;
    if (!this.group.visible) return;
    const d = Math.min(dt, 0.05);
    this.pulseT += d;
    const pulse = 3.2 + Math.sin(this.pulseT * 3) * 0.35;
    if (!this.active && pulse !== this.lastPulse) { this.lastPulse = pulse; this.startRing.set(START_X, 0.06, ROAD_Z, pulse); }
    const p = this.game.player.position;
    const h = this.game.gfx.timeOfDay;
    const open = h >= OPEN_H && h < CLOSE_H;

    if (!this.active) {
      this.setHud('');
      if (open && !this.game.dead && (p.x - START_X) ** 2 + (p.z - ROAD_Z) ** 2 < 49) {
        (this.game as any).interact?.offer({
          id: 'pothole-slalom-start', x: START_X, y: 1, z: ROAD_Z, r: 7, priority: 3,
          label: 'Start pothole slalom - 6 hops, 3 minutes', vehicleOk: true,
          act: () => this.start(),
        });
      }
      return;
    }

    this.game.frameBlips.push(this.blip);
    this.step(d);

    this.tickAcc += d;
    if (this.tickAcc < 1) return;
    this.tickAcc = 0;
    this.left--;
    if (this.left <= 0) { this.end(false); return; }
    const v = this.game.player.vehicle;
    this.setHud(`POTHOLE SLALOM ${this.hops}/6 - streak ${this.streak} - ${this.left}s${v && v.speedKmh < MIN_HOP_KMH ? ' - hit a hole at 30+' : ''}`);
  }

  private lastPulse = 0;

  debug() {
    return {
      active: this.active, visible: this.group.visible,
      hops: this.hops, streak: this.streak, bestStreak: this.bestStreak, left: this.left,
      holes: this.holes.length, pending: this.pending ? { x: this.pending.x, z: this.pending.z } : null,
    };
  }

  dispose() {
    this.disposed = true; this.active = false;
    for (const h of this.holes) { h.disc.remove(); h.ring.remove(); }
    this.holes.length = 0;
    this.startRing.remove();
    this.rimGeo?.dispose(); this.rimGeo = null;
    if (this.spawnedCar && !this.spawnedCar.destroyed && this.game.player.vehicle !== this.spawnedCar) {
      try { this.game.removeVehicle(this.spawnedCar); } catch { /* already gone */ }
    }
    this.spawnedCar = null;
    this.game.gfx.scene.remove(this.group);
    this.hud?.remove();
    delete (this.game as any).potholeSlalom;
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }
}

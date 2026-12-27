/**
 * S903/S1408 - Demolition Derby Night: one hit, whole arena.
 * 19:00-23:00 on the pavement of street x = -328 around (-340, 232): the row
 * runs north along the road during a run (spawned and removed with it), the
 * static dressing stays on the 4.5 m pavement. Enter in your own car and line up ONE ram
 * into a parked row of 8 cars. Each car that chains into the next adds to
 * the combo and pays PAY.petty x combo; a chain of 8 pays PAY.gig. A rival
 * driver hunts the head of the row to steal your first hit and spoil the
 * setup. Row rebuilds after a chain (or a fizzle / steal) so you can go
 * again until the 4-minute horn. Entry ring, one blip, phone offers.
 */
import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';
import { DressKit, sharedDressMaterial } from '../world/DressKit';
import { inst, type InstHandle } from '../render/SharedInst';
import { mats } from '../render/Mats';
import { props } from '../render/PropKit';
import { PAY } from './Bank';

const CX = -340, CZ = 232;
const NEAR = 340;
const OPEN_HOUR = 19, CLOSE_HOUR = 23;
const ROUND = 240;
const HIT_SPEED = 8;      // first ram: player speed needed
const RIVAL_HIT_SPEED = 5;
const CHAIN_DIST = 4.9;
const CHAIN_SPEED = 2.5;
const CHAIN_FIZZLE_S = 4;
const ROW_N = 8;
const ROW_X = -328;       // on the road, only while a run is live
const ROW_Z0 = 208;       // head car; the row runs north in 5.6 m steps
const ENTRY_X = -328, ENTRY_Z = 196; // south of the head, on the road
const ROW_STEP = 5.6;
const ROW_KINDS = ['sedan', 'hatchback-sports', 'suv', 'muscle', 'taxi', 'sedan-sports', 'van', 'sports'];
const ROW_COLORS = [0xffd23f, 0x2fa8ff, 0xff5a4a, 0x3ddc5a, 0xff7a1a, 0x9b30ff, 0xf2f0e8, 0x2fbfa8];

interface RowCar { v: Vehicle; hit: boolean; }

export class DemolitionDerbyNight implements System {
  static anchor = { x: CX, z: CZ, r: 80 };

  private group = new THREE.Group();
  private active = false;
  private disposed = false;
  private row: RowCar[] = [];
  private rival: Vehicle | null = null;
  private hits = 0;
  private combo = 0;
  private gigs = 0;
  private chainActive = false;
  private chainT = 0;
  private spoiled = false;
  private rebuildT = 0;
  private rivalHold = 0;
  private goalT = 0;
  private left = 0;
  private visible = false;
  private entryRing: InstHandle;
  private headRing: InstHandle;
  private blip: Blip = { x: ENTRY_X, z: ENTRY_Z, color: '#ff7a1a', size: 11 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private beaconMat = mats.unique({ color: 0x222222, emissive: 0xff7a1a, emissiveIntensity: 1.2 });

  constructor(private game: Game) {
    (game as any).demolitionDerbyNight = this;
    this.group.name = 'demolition-derby-night';
    this.buildArena();
    this.entryRing = inst.add('ring', { x: ENTRY_X, y: 0.06, z: ENTRY_Z, scale: 5, color: 0xff7a1a, owner: this.group, visible: false });
    this.headRing = inst.add('ring', { x: ROW_X, y: 0.06, z: ROW_Z0, scale: 3.2, color: 0xffe95a, owner: this.group, visible: false });
    try {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      game.hud.region('bc').appendChild(this.hud);
    } catch { this.hud = null; }
    game.gfx.scene.add(this.group);
    game.bus.on('playerDied', () => { if (!this.disposed) this.end(false, 'You went down - derby abandoned'); });
  }

  debug() {
    return {
      active: this.active, visible: this.visible, hits: this.hits, combo: this.combo, gigs: this.gigs,
      row: this.row.filter((c) => c.hit).length + '/' + this.row.length, chainActive: this.chainActive,
      spoiled: this.spoiled, rival: !!this.alive(this.rival), left: +this.left.toFixed(1),
      open: this.open(), derbyArena: !!this.game.feature('DerbyArena'),
      wanted: this.game.wanted.level,
    };
  }

  busy(): boolean { return this.active; }

  private open(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= OPEN_HOUR && h < CLOSE_HOUR;
  }

  private alive(v: Vehicle | null): v is Vehicle {
    return !!v && !v.destroyed && this.game.vehicles.includes(v);
  }

  private buildArena() {
    const k = new DressKit(64);
    // Slim pavement apron only (x = CX, z 220..236: clear of the z=246 road),
    // one barrier and one floodlight pole at each end, plus the beacon.
    k.box(CX, 0.15, CZ - 4, 4.2, 0.12, 16, 0x6e5a3a);
    k.box(CX, 0.22, CZ - 4, 3.6, 0.06, 14, 0x9c7c4e);
    for (const z of [CZ - 10, CZ + 4]) {
      props.add(this.group, 'barrier', { x: CX, z, rotY: 0, scale: 1.4, color: 0xd8b13a });
      k.box(CX, 1.55, z, 4.4, 0.35, 1.1, 0x3a3f4a);
      k.prism(CX, 0.1, z, 0.14, 7, 0x3a3f4a, 7);
      k.box(CX, 7.1, z, 1.5, 0.45, 0.4, 0xffe9b0, Math.PI / 2);
    }
    k.flush(this.group, 'derby-night-arena', sharedDressMaterial(), 450, false);
    const beacon = new THREE.Mesh(new THREE.SphereGeometry(0.35, 10, 8), this.beaconMat);
    beacon.position.set(CX, 5.8, CZ);
    beacon.castShadow = false;
    this.group.add(beacon);
  }

  private removeCar(v: Vehicle | null) {
    if (!v || v.destroyed) return;
    try { this.game.traffic.release(v); } catch { /* not adopted */ }
    if (this.game.player.vehicle !== v) { try { this.game.removeVehicle(v); } catch { /* already gone */ } }
  }

  private buildRow() {
    for (const c of this.row) this.removeCar(c.v);
    this.row = [];
    for (let i = 0; i < ROW_N; i++) {
      const kind = ROW_KINDS[i] in VEHICLE_SPECS ? ROW_KINDS[i] : 'sedan';
      try {
        const v = this.game.spawnVehicle(kind, new THREE.Vector3(ROW_X, 0.9, ROW_Z0 + i * ROW_STEP), 0, ROW_COLORS[i % ROW_COLORS.length]);
        v.input.throttle = 0; v.input.handbrake = true;
        this.row.push({ v, hit: false });
      } catch { /* a short row still chains */ }
    }
  }

  private armRival() {
    if (!this.alive(this.rival)) {
      const kind = 'muscle' in VEHICLE_SPECS ? 'muscle' : 'sedan';
      try {
        this.rival = this.game.spawnVehicle(kind, new THREE.Vector3(-322, 0.9, ENTRY_Z - 6), 0, 0x9b30ff);
        this.game.traffic.adopt(this.rival, 0.7);
      } catch { this.rival = null; return; }
    }
    const d = this.game.traffic.drivers.get(this.rival);
    if (!d) return;
    d.civilian = false; d.obeySignals = false; d.offroad = true; d.cruise = 16; d.hold = true; d.goal = null;
    this.rivalHold = 1.8;
  }

  private start() {
    const pv = this.game.player.vehicle;
    if (!this.alive(pv)) { this.game.hud.toast('DERBY NIGHT', 'Get in a car first - you race in your own heap'); return; }
    this.active = true;
    this.hits = 0; this.combo = 0; this.gigs = 0; this.left = ROUND;
    this.chainActive = false; this.chainT = 0; this.spoiled = false; this.rebuildT = 0; this.goalT = 0;
    this.buildRow();
    this.armRival();
    if (!this.row.length) { this.active = false; this.game.hud.toast('DERBY NIGHT', 'No row showed up - try again'); return; }
    this.game.bus.emit('mission', { kind: 'start', id: 'demolition-derby-night', text: `One ram into the row of ${ROW_N} - chain them all for ${PAY.gig} dollars` });
    this.game.hud.toast('DEMOLITION DERBY NIGHT!', `Line up one ram at ${HIT_SPEED} m/s - chain ${ROW_N} cars, bank ${PAY.gig} dollars`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5 }); } catch { /* no audio */ }
  }

  private end(ok: boolean, reason: string) {
    if (!this.active) return;
    this.active = false;
    this.headRing.setVisible(false);
    for (const c of this.row) this.removeCar(c.v);
    this.row = [];
    this.removeCar(this.rival); this.rival = null;
    this.chainActive = false; this.combo = 0; this.spoiled = false; this.rebuildT = 0;
    if (ok) {
      this.game.bus.emit('mission', { kind: 'pass', id: 'demolition-derby-night' });
      this.game.hud.toast('DERBY COMPLETE!', `${this.gigs} gig(s) banked - ${this.hits} chain hits`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'demolition-derby-night' });
      this.game.hud.toast('DERBY OVER', `${reason} - ${this.hits} hits, ${this.gigs} gig(s)`);
    }
    this.setHud('');
  }

  private horizSpeed(v: Vehicle): number {
    try { const lv = v.body.linvel(); return Math.hypot(lv.x, lv.z); } catch { return Math.abs(v.speed); }
  }

  private pushCar(target: Vehicle, from: Vehicle, push: number) {
    try {
      const lv = target.body.linvel();
      let dx = target.position.x - from.position.x, dz = target.position.z - from.position.z;
      const len = Math.hypot(dx, dz);
      if (len < 0.1) { dx = 1; dz = 0; } else { dx /= len; dz /= len; }
      target.input.throttle = 0; target.input.handbrake = false;
      target.body.setLinvel({ x: dx * push, y: lv.y, z: dz * push }, true);
      target.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
    } catch { /* physics guard handles stale bodies */ }
  }

  private hitRow(idx: number, source: Vehicle, byRival: boolean) {
    const car = this.row[idx];
    if (!car || car.hit || this.spoiled || this.rebuildT > 0) return;
    car.hit = true;
    car.v.health = Math.max(0, car.v.health - 30);
    const speed = Math.max(this.horizSpeed(source), HIT_SPEED);
    this.pushCar(car.v, source, byRival ? 8 : Math.max(9, Math.min(13, speed * 0.95)));
    this.game.shake += 0.14;
    try { (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/impactMetal_003.ogg', { volume: 0.6 }); } catch { /* no audio */ }
    if (byRival && idx === 0) {
      this.spoiled = true; this.chainActive = false; this.combo = 0; this.rebuildT = 4;
      const d = this.rival ? this.game.traffic.drivers.get(this.rival) : undefined;
      if (d) { d.hold = true; d.goal = null; }
      this.game.hud.toast('RIVAL STOLE THE FIRST HIT!', 'Setup spoiled - fresh row lining up');
      return;
    }
    this.combo++; this.hits++;
    const pay = PAY.petty * this.combo;
    this.game.bus.emit('cash', { amount: pay, reason: 'derby night - chain hit' });
    if (this.combo >= ROW_N) {
      this.gigs++; this.chainActive = false; this.rebuildT = 3.5;
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'derby night - chain of 8' });
      this.game.wanted.addHeat(50);
      this.game.hud.toast(`CHAIN x${this.combo} - GIG BANKED!`, `+${pay} dollars + ${PAY.gig} dollars gig`);
    } else {
      this.chainActive = true; this.chainT = 0;
      if (this.combo === 1 && this.rival) { const rd = this.game.traffic.drivers.get(this.rival); if (rd) { rd.hold = true; rd.goal = null; } }
      this.game.hud.toast(`CHAIN x${this.combo}`, `+${pay} dollars - keep it rolling`);
    }
  }

  private rebuildRow() {
    this.rebuildT = 0; this.combo = 0; this.chainActive = false; this.spoiled = false;
    this.buildRow();
    this.armRival();
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private offer(o: Record<string, unknown>) {
    const it = (this.game as any).interact;
    if (it && typeof it.offer === 'function') it.offer(o);
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const p = this.game.player.position;
    const camDist = Math.hypot(cam.x - CX, cam.z - CZ);
    const playerDist = Math.hypot(p.x - ENTRY_X, p.z - ENTRY_Z);
    this.visible = camDist < NEAR || Math.hypot(p.x - CX, p.z - CZ) < NEAR || this.active;
    this.group.visible = this.visible;
    if (!this.visible) { this.setHud(''); return; }

    if (!this.open()) {
      if (this.active) this.end(false, 'The 19:00-23:00 window ended');
      this.entryRing.setVisible(false); this.headRing.setVisible(false);
      this.setHud(playerDist < 16 ? 'DERBY NIGHT CLOSED - OPENS 19:00' : '');
      return;
    }

    if (!this.active) {
      const inCar = !!this.game.player.vehicle && !this.game.dead;
      this.entryRing.setVisible(playerDist < 12);
      this.headRing.setVisible(false);
      if (playerDist < 12 && inCar) {
        this.entryRing.set(ENTRY_X, 0.06, ENTRY_Z, 5 + Math.sin(this.game.time * 3) * 0.4);
        this.entryRing.setColor(0xff7a1a);
        this.offer({
          id: 'derby-night-enter', x: ENTRY_X, y: 1.2, z: ENTRY_Z, r: 10, priority: 4, vehicleOk: true,
          label: `Enter the derby - one ram, chain ${ROW_N} cars for ${PAY.gig} dollars`,
          act: () => this.start(),
        });
        this.setHud(`DERBY NIGHT OPEN - ONE RAM, ${ROW_N} CARS - GIG ${PAY.gig} DOLLARS`);
      } else {
        this.setHud(playerDist < 16 ? (inCar ? 'DERBY NIGHT - PULL INTO THE RING' : 'DERBY NIGHT - GET IN A CAR TO ENTER') : '');
      }
      if (playerDist < 120) this.game.frameBlips.push(this.blip);
      this.beaconMat.emissiveIntensity = 1.1 + Math.sin(this.game.time * 2) * 0.5;
      return;
    }

    // --- Derby live ---
    this.game.frameBlips.push(this.blip);
    const pv = this.game.player.vehicle;
    if (!this.alive(pv) || this.game.dead) { this.end(false, 'Your car is wrecked'); return; }
    this.left -= dt;
    if (this.left <= 0) { this.end(this.gigs > 0, 'Horn - time'); return; }
    // Rival thief: released after a short hold, drives straight for the head.
    if (this.rivalHold > 0) {
      this.rivalHold -= dt;
      if (this.rivalHold <= 0 && this.alive(this.rival) && !this.chainActive && !this.spoiled && this.rebuildT <= 0) {
        const d = this.game.traffic.drivers.get(this.rival);
        if (d) { d.hold = false; d.goal = new THREE.Vector3(ROW_X, 0, ROW_Z0); }
      }
    }
    if (this.rebuildT > 0) {
      this.rebuildT -= dt;
      if (this.rebuildT <= 0) this.rebuildRow();
    } else if (this.chainActive) {
      this.chainT += dt;
      if (this.chainT > CHAIN_FIZZLE_S) {
        this.chainActive = false; this.combo = 0; this.rebuildT = 3.5;
        this.game.hud.toast('CHAIN FIZZLED', 'The row stopped - fresh row lining up');
      }
    }
    // Chain detection: only the next unhit car can fire, in order eastward.
    if (this.rebuildT <= 0 && !this.spoiled) {
      let next = -1;
      for (let i = 0; i < this.row.length; i++) if (!this.row[i].hit) { next = i; break; }
      if (next >= 0 && this.alive(this.row[next].v)) {
        const target = this.row[next].v;
        if (next === 0) {
          if (this.horizSpeed(pv) >= HIT_SPEED && Math.hypot(pv.position.x - target.position.x, pv.position.z - target.position.z) < CHAIN_DIST) {
            this.hitRow(0, pv, false);
          } else if (this.alive(this.rival) && this.horizSpeed(this.rival) >= RIVAL_HIT_SPEED
            && Math.hypot(this.rival.position.x - target.position.x, this.rival.position.z - target.position.z) < CHAIN_DIST) {
            this.hitRow(0, this.rival, true);
          }
        } else {
          const prev = this.row[next - 1];
          if (prev.hit && this.alive(prev.v) && this.horizSpeed(prev.v) >= CHAIN_SPEED
            && Math.hypot(prev.v.position.x - target.position.x, prev.v.position.z - target.position.z) < CHAIN_DIST) {
            this.hitRow(next, prev.v, false);
          }
        }
      }
    }
    // Head marker on the next car to hit.
    let nextIdx = -1;
    for (let i = 0; i < this.row.length; i++) if (!this.row[i].hit) { nextIdx = i; break; }
    if (nextIdx >= 0 && this.rebuildT <= 0 && this.alive(this.row[nextIdx].v)) {
      const t = this.row[nextIdx].v;
      this.headRing.setVisible(true);
      this.headRing.set(t.position.x, 0.06, t.position.z, 3.2 + Math.sin(this.game.time * 5) * 0.5);
      this.headRing.setColor(this.chainActive ? 0x3ddc5a : 0xffe95a);
    } else this.headRing.setVisible(false);
    const secs = Math.max(0, Math.ceil(this.left));
    const state = this.rebuildT > 0 ? 'FRESH ROW SOON' : this.spoiled ? 'SPOILED - RIVAL TOOK IT' : this.chainActive ? `CHAIN x${this.combo} / ${ROW_N} - KEEP IT ROLLING` : `SET UP THE RAM - RIVAL HUNTING THE HEAD`;
    this.setHud(`${state} · HITS ${this.hits} · GIGS ${this.gigs} · ${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')} LEFT`);
    this.beaconMat.emissiveIntensity = 1.8 + Math.sin(this.game.time * 6) * 1.1;
  }

  dispose() {
    this.disposed = true;
    if (this.active) {
      for (const c of this.row) this.removeCar(c.v);
      this.row = [];
      this.removeCar(this.rival); this.rival = null;
      this.active = false;
    }
    this.entryRing.remove();
    this.headRing.remove();
    this.hud?.remove();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.beaconMat.dispose();
    delete (this.game as any).demolitionDerbyNight;
  }
}

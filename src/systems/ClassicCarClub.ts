/**
 * S528 [V4] — The Classic Car Club run. Sundays-every-day 10:00–12:00, six
 * old-iron club cars (slow, high-grip kinds from VEHICLE_SPECS) cruise a
 * 10-stop grid route from the pier staging at (248.2, 492) to Sunset Shore, fleet parked south of street z 492.
 * Join in any car under 30 m/s from the start beam, stay within 25 m of the
 * lead car and under 12 m/s through every stop to earn PAY.job..PAY.gig,
 * plus PAY.petty for arriving in a classic kind. A crash costs 10 dollars
 * and drops the run. Club cars reuse the existing vehicle draws and lane
 * AI; only stop rings, two arches and one badge InstancedMesh are new.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import type { Driver } from '../ai/Driver';
import { VEHICLE_SPECS } from '../entities/Vehicle';
import { PAY } from './Bank';
import { groundY } from '../ai/PedTypes';

const STAGE: readonly [number, number] = [248.2, 492];
const CLUB: readonly [number, number] = [268, 480]; // pavement of street z 492, off the deck
const ARRIVE_D = 16;
const FOLLOW_D = 25;
const MAX_SPEED = 12;
const RUN_TIME = 300;
const CLASSIC_KINDS = new Set(['van', 'suv', 'delivery', 'truck', 'sedan']);
const KINDS = ['van', 'suv', 'delivery', 'truck', 'sedan', 'van'];
const PAINTS = [0x8a6d3b, 0x2e5d8a, 0x7a2e2e, 0x3f6b4a, 0xcfc8b8, 0x5b4a7a];
// Right-hand-traffic lane points: start at the pier staging, then a grid
// tour ending at the east end of Sunset Shore (z = 369).
const STOPS: readonly (readonly [number, number])[] = [
  [248.2, 492], [248.2, 369], [82, 366.8], [84.2, 287], [164, 289.2],
  [166.2, 205], [246, 207.2], [248.2, 123], [328, 125.2], [325.8, 369],
];

interface ClubCar { v: Vehicle; driver: Driver; idx: number; lastHealth: number; wrecked: boolean; }

function coloured(geo: THREE.BufferGeometry, color: number): THREE.BufferGeometry {
  const c = new THREE.Color(color);
  const n = geo.attributes.position.count;
  const arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  geo.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return geo;
}

export class ClassicCarClub implements System {
  private group = new THREE.Group();
  private markers!: THREE.InstancedMesh;
  private badges!: THREE.InstancedMesh;
  private dummy = new THREE.Object3D();
  private cars: ClubCar[] = [];
  private running = false;
  private windowOpen = false;
  private passed = 0;
  private classic = false;
  private runLeft = 0;
  private prevVeh: Vehicle | null = null;
  private prevHealth = 100;
  private checkT = 0;
  private hudT = 0;
  private status!: HTMLDivElement;
  private statusText = '';

  constructor(private game: Game) {
    (game as any).classicClub = this;
    this.group.name = 'classic-car-club';
    this.group.visible = false;
    this.buildArches();
    this.buildMarkers();
    this.buildBadges();
    this.game.gfx.scene.add(this.group);
    if (this.game.hud?.region) {
      this.status = document.createElement('div');
      this.status.style.cssText = 'font-family:Rajdhani,system-ui,sans-serif;font-size:19px;font-weight:700;letter-spacing:1px;color:#ffd98a;text-shadow:0 0 8px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;text-align:center;white-space:pre-line;display:none';
      this.game.hud.region('bc').appendChild(this.status);
    }
  }

  debug() {
    const p = this.game.player?.position;
      const near = p ? Math.hypot(p.x - STAGE[0], p.z - STAGE[1]) < 600 || Math.hypot(p.x - CLUB[0], p.z - CLUB[1]) < 600 : false;
    return {
      active: this.running || this.windowOpen, visible: this.group.visible,
      cars: this.cars.filter((c) => !c.wrecked).length,
      stop: this.cars[0] ? this.cars[0].idx : -1, running: this.running,
      passed: this.passed, classic: this.classic, near,
    };
  }

  private arch(x: number, z: number, label: string) {
    const parts: THREE.BufferGeometry[] = [];
    const gy = groundY(x, z);
    const add = (geo: THREE.BufferGeometry, px: number, py: number, pz: number) => { geo.translate(px, py + gy, pz); parts.push(geo); };
    add(coloured(new THREE.BoxGeometry(0.5, 4.4, 0.5), 0x2c333a), x - 3.6, 2.2, z);
    add(coloured(new THREE.BoxGeometry(0.5, 4.4, 0.5), 0x2c333a), x + 3.6, 2.2, z);
    add(coloured(new THREE.BoxGeometry(8.4, 0.35, 1.6), 0x39434e), x, 4.5, z);
    add(coloured(new THREE.BoxGeometry(8.0, 0.22, 1.2), 0xffd23a), x, 4.2, z);
    add(coloured(new THREE.BoxGeometry(1.2, 1.2, 0.3), 0x111418), x, 2.7, z + 0.85);
    void label;
    return parts;
  }

  private buildArches() {
    const parts = [...this.arch(STAGE[0], STAGE[1] + 13.5, 'start'), ...this.arch(CLUB[0], CLUB[1], 'club')];
    const merged = mergeGeometries(parts.map((p) => p.toNonIndexed()), false);
    if (!merged) return;
    const mesh = new THREE.Mesh(merged, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.6, metalness: 0.3, emissive: new THREE.Color(0xffd23a), emissiveIntensity: 0.12 }));
    mesh.name = 'classic-club-arches';
    mesh.castShadow = false;
    mesh.matrixAutoUpdate = false;
    mesh.updateMatrix();
    this.group.add(mesh);
  }

  private buildMarkers() {
    const geo = new THREE.TorusGeometry(2.3, 0.18, 8, 28);
    geo.rotateX(Math.PI / 2);
    this.markers = new THREE.InstancedMesh(geo, new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.9, depthWrite: false }), STOPS.length);
    this.markers.name = 'classic-club-stops';
    this.markers.visible = false;
    this.markers.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.markers.castShadow = false;
    this.markers.receiveShadow = false;
    for (let i = 0; i < STOPS.length; i++) {
      this.dummy.position.set(STOPS[i][0], 0.35, STOPS[i][1]);
      this.dummy.scale.setScalar(1);
      this.dummy.rotation.set(0, 0, 0);
      this.dummy.updateMatrix();
      this.markers.setMatrixAt(i, this.dummy.matrix);
      this.markers.setColorAt(i, new THREE.Color(i === 0 ? 0xffd23a : 0x8899aa));
    }
    if (this.markers.instanceColor) this.markers.instanceColor.needsUpdate = true;
    this.group.add(this.markers);
  }

  private buildBadges() {
    this.badges = new THREE.InstancedMesh(
      new THREE.BoxGeometry(0.7, 0.34, 0.06),
      new THREE.MeshStandardMaterial({ color: 0xffd23a, emissive: 0xffd23a, emissiveIntensity: 0.8, roughness: 0.35, metalness: 0.6 }),
      KINDS.length,
    );
    this.badges.name = 'classic-club-badges';
    this.badges.visible = false;
    this.badges.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.badges.castShadow = false;
    this.badges.receiveShadow = false;
    this.group.add(this.badges);
  }

  private refreshMarkers(pulse: number) {
    const lead = this.cars[0]?.idx ?? -1;
    for (let i = 0; i < STOPS.length; i++) {
      const done = this.running && i < this.passed;
      const s = i === lead ? 1.18 + 0.08 * Math.sin(pulse * 4) : 1;
      this.dummy.position.set(STOPS[i][0], 0.35, STOPS[i][1]);
      this.dummy.scale.setScalar(s);
      this.dummy.rotation.set(0, 0, 0);
      this.dummy.updateMatrix();
      this.markers.setMatrixAt(i, this.dummy.matrix);
      this.markers.setColorAt(i, done ? new THREE.Color(0x3fe07a) : i === lead ? new THREE.Color(0xffd23a) : new THREE.Color(0x8899aa));
    }
    this.markers.instanceMatrix.needsUpdate = true;
    if (this.markers.instanceColor) this.markers.instanceColor.needsUpdate = true;
  }

  private updateBadges() {
    let n = 0;
    for (const c of this.cars) {
      if (c.wrecked) continue;
      const f = c.v.forward();
      this.dummy.position.copy(c.v.position).addScaledVector(f, -c.v.spec.hz - 0.15).setY(c.v.position.y + 1.1);
      this.dummy.rotation.set(0, Math.atan2(f.x, f.z), 0);
      this.dummy.scale.setScalar(1);
      this.dummy.updateMatrix();
      this.badges.setMatrixAt(n++, this.dummy.matrix);
    }
    this.badges.count = n;
    this.badges.instanceMatrix.needsUpdate = true;
  }

  private spawnFleet() {
    this.cars = [];
    for (let i = 0; i < KINDS.length; i++) {
      const kind = KINDS[i] in VEHICLE_SPECS ? KINDS[i] : 'sedan';
      let v: Vehicle | null = null;
      const fz = STAGE[1] + 24 + i * 9;
      try { v = this.game.spawnVehicle(kind, new THREE.Vector3(STAGE[0], groundY(STAGE[0], fz) + 0.9, fz), Math.PI, PAINTS[i]); } catch { v = null; }
      if (!v) continue;
      let d: Driver | null = null;
      try { d = this.game.traffic.adopt(v, 0); } catch { d = null; }
      if (!d) { try { this.game.removeVehicle(v); } catch { /* gone */ } continue; }
      d.civilian = false; d.cruise = 9; d.obeySignals = true; d.hold = false;
      d.goal = new THREE.Vector3(STOPS[1][0], 0, STOPS[1][1]);
      this.cars.push({ v, driver: d, idx: 1, lastHealth: v.health, wrecked: false });
    }
    this.markers.visible = this.cars.length > 0;
    this.badges.visible = this.cars.length > 0;
    if (this.cars.length) this.refreshMarkers(0);
  }

  private despawnFleet() {
    for (const c of this.cars) {
      try { this.game.traffic.release(c.v); } catch { /* already released */ }
      if (this.game.vehicles.includes(c.v)) { try { this.game.removeVehicle(c.v); } catch { /* gone */ } }
    }
    this.cars = [];
    this.markers.visible = false;
    this.badges.visible = false;
  }

  private join() {
    const pv = this.game.player.vehicle;
    if (this.running || !pv || Math.abs(pv.speed) >= 30) return;
    this.running = true;
    this.passed = 0;
    this.classic = CLASSIC_KINDS.has(pv.kind);
    this.runLeft = RUN_TIME;
    this.prevVeh = pv;
    this.prevHealth = pv.health;
    this.game.hud.toast('CLASSIC CLUB RUN', `Follow the lead car - stay within ${FOLLOW_D} m, under ${MAX_SPEED} m/s, 10 stops`);
  }

  private endRun(win: boolean, why: string) {
    this.running = false;
    this.prevVeh = null;
    if (!this.windowOpen && this.cars.length) this.despawnFleet();
    this.setStatus('');
    if (win) {
      let pay = this.passed >= 5 ? PAY.job + Math.round((PAY.gig - PAY.job) * (this.passed / STOPS.length)) : 0;
      if (this.classic) pay += PAY.petty;
      if (pay > 0) {
        this.game.bus.emit('cash', { amount: pay, reason: 'classic-car-club' });
        this.game.hud.toast('CLUB RUN COMPLETE', `${this.passed}/${STOPS.length} stops${this.classic ? ' - classic bonus' : ''} - +${pay} dollars`);
      } else this.game.hud.toast('CLUB RUN SHORT', `Only ${this.passed}/${STOPS.length} stops clean - no pay`);
    } else {
      this.game.hud.toast('RUN DROPPED', why);
    }
  }

  private setStatus(s: string) {
    if (!this.status || this.statusText === s) return;
    this.statusText = s;
    this.status.textContent = s;
    this.status.style.display = s ? 'block' : 'none';
  }

  update(dt: number) {
    const hour = this.game.gfx.timeOfDay;
    const open = hour >= 10 && hour < 12;
    const p = this.game.player?.position;
    if (!p) return;
    const cam = this.game.gfx.camera.position;
    const nearStage = Math.hypot(p.x - STAGE[0], p.z - STAGE[1]) < 600 || Math.hypot(cam.x - STAGE[0], cam.z - STAGE[1]) < 600;
    const nearClub = Math.hypot(p.x - CLUB[0], p.z - CLUB[1]) < 600 || Math.hypot(cam.x - CLUB[0], cam.z - CLUB[1]) < 600;
    const near = nearStage || nearClub;
    if (!this.group.visible && near) this.group.visible = true;
    else if (this.group.visible && !near && !this.running) this.group.visible = false;
    if (open !== this.windowOpen) {
      this.windowOpen = open;
      if (open && !this.running && this.cars.length === 0) this.spawnFleet();
      if (!open && !this.running && this.cars.length) this.despawnFleet();
    }
    if (!this.cars.length && !this.running) return;

    // Join offer at the start beam, driving only.
    if (!this.running && this.windowOpen && this.game.player.vehicle) {
      const d = Math.hypot(p.x - STAGE[0], p.z - STAGE[1]);
      if (d < 10 && Math.abs(this.game.player.vehicle.speed) < 30) {
        const interact = (this.game as any).interact;
        if (interact && typeof interact.offer === 'function') {
          interact.offer({ id: 'classic-club-join', x: STAGE[0], y: 1.2, z: STAGE[1], r: 9, priority: 4, label: 'Join the Classic Car Club run (10 stops)', act: () => this.join() });
        }
      }
    }

    // Advance each club car through its stops.
    let leadDone = false;
    for (const c of this.cars) {
      if (c.wrecked) continue;
      if (c.v.destroyed || c.v.health <= 0) { c.wrecked = true; c.driver.hold = true; continue; }
      if (c.idx >= STOPS.length) { c.driver.hold = true; if (c === this.cars[0]) leadDone = true; continue; }
      const s = STOPS[c.idx];
      if (Math.hypot(c.v.position.x - s[0], c.v.position.z - s[1]) < ARRIVE_D) {
        c.idx++;
        if (c.idx < STOPS.length) c.driver.goal = new THREE.Vector3(STOPS[c.idx][0], 0, STOPS[c.idx][1]);
        else c.driver.hold = true;
        if (this.running && c === this.cars[0]) this.scoreStop();
      }
    }
    // Club cars brake and wait if the player has fallen well behind.
    if (this.running) {
      const lead = this.cars[0];
      const behind = lead && !lead.wrecked ? Math.hypot(p.x - lead.v.position.x, p.z - lead.v.position.z) > FOLLOW_D : false;
      for (const c of this.cars) if (!c.wrecked) c.driver.cruise = behind ? 3.5 : 9;
    }
    if (this.badges.visible && this.cars.length) this.updateBadges();
    if (this.markers.visible) {
      this.hudT -= dt;
      if (this.hudT <= 0) { this.hudT = 0.12; this.refreshMarkers(this.game.time); }
    }
    if (!this.running) return;

    this.runLeft -= dt;
    if (this.runLeft <= 0) { this.endRun(false, 'Time up - the club moved on'); return; }
    const pv = this.game.player.vehicle;
    if (!pv || pv !== this.prevVeh) { this.endRun(false, 'You left your car'); return; }
    // Crash: a real health hit or a wreck drops the run and costs 10 dollars.
    if (pv.destroyed || pv.health <= 0 || this.prevHealth - pv.health >= 10) {
      this.game.bus.emit('cash', { amount: -10, reason: 'classic-club-crash' });
      this.endRun(false, 'Crash - 10 dollars and the run is over');
      return;
    }
    this.prevHealth = pv.health;
    if (this.cars[0]?.wrecked) { this.endRun(false, 'Lead car wrecked'); return; }
    if (leadDone && this.cars.every((c) => c.wrecked || c.idx >= STOPS.length)) this.endRun(true, '');
    else if (this.checkT <= 0) {
      this.checkT = 0.25;
      const lead = this.cars[0];
      if (lead && !lead.wrecked && Math.hypot(p.x - lead.v.position.x, p.z - lead.v.position.z) > FOLLOW_D + 30) {
        this.setStatus(`CLUB RUN - ${this.passed}/${STOPS.length} STOPS - TOO FAR FROM LEAD CAR`);
      }
    }
    this.checkT -= dt;
    const lead = this.cars[0];
    this.setStatus(`CLUB RUN - STOP ${Math.min(lead?.idx ?? 0, STOPS.length)}/${STOPS.length} - ${this.passed} CLEAN - ${Math.ceil(this.runLeft)}s`);
    if (lead && lead.idx < STOPS.length) this.game.frameBlips.push({ x: STOPS[lead.idx][0], z: STOPS[lead.idx][1], color: '#ffd23a', size: 12 });
  }

  private scoreStop() {
    const lead = this.cars[0];
    const pv = this.game.player.vehicle;
    if (!lead || !pv) return;
    const ok = Math.hypot(this.game.player.position.x - lead.v.position.x, this.game.player.position.z - lead.v.position.z) <= FOLLOW_D && Math.abs(pv.speed) <= MAX_SPEED;
    if (ok) {
      this.passed++;
      this.game.hud.toast('STOP CLEARED', `${this.passed}/${STOPS.length} clean stops`);
    } else {
      this.game.hud.toast('STOP MISSED', 'Too far from the lead car or over the speed limit');
    }
  }
}

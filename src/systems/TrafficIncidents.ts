import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import type { Driver } from '../ai/Driver';
import { inst, type InstHandle } from '../render/SharedInst';
import { prop } from '../render/PropInst';

type Kind = 'stalled' | 'crates' | 'bus';

interface Incident {
  x: number; z: number; kind: Kind; life: number;
  mesh: THREE.Mesh; vehicle: Vehicle | null; cones: InstHandle[];
  stages: number; lastFine: number; held: Set<Driver>;
  /** TrafficIncidentSleep: far incidents hold their life clock, holds and offers still. */
  frozen: boolean;
}

const MAX_LIVE = 4;
const LIFE_S = 180;
const HOLD_DIST = 30;
const RELEASE_DIST = 45;
const INFLUENCE = 120;

function coloured(geo: THREE.BufferGeometry, color: number): THREE.BufferGeometry {
  const c = new THREE.Color(color);
  const n = geo.attributes.position.count;
  const arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  geo.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return geo;
}

function box(parts: THREE.BufferGeometry[], w: number, h: number, d: number, x: number, y: number, z: number, color: number, yaw = 0) {
  const g = coloured(new THREE.BoxGeometry(w, h, d), color);
  if (yaw) g.rotateY(yaw);
  g.translate(x, y, z);
  parts.push(g);
}

/** Build the single merged warning kit for one incident, centred on the crossing. */
function buildKit(kind: Kind): THREE.Mesh {
  const parts: THREE.BufferGeometry[] = [];
  // Cone ring (8 real cones, radius 7.5) is added by spawn() at world positions.
  // Two striped barriers across the lane.
  for (const [bx, bz, yaw] of [[-4.2, 4.2, 0.6], [4.2, -4.2, 0.6]] as const) {
    box(parts, 2.6, 0.35, 0.18, bx, 0.85, bz, 0xffb020, yaw);
    box(parts, 2.6, 0.25, 0.14, bx, 0.35, bz, 0x22262c, yaw);
    for (const s of [-1.15, 1.15]) {
      const leg = coloured(new THREE.BoxGeometry(0.14, 0.7, 0.14), 0x39424a);
      leg.rotateY(yaw); leg.translate(bx + Math.cos(yaw) * s, 0.35, bz - Math.sin(yaw) * s);
      parts.push(leg);
    }
  }
  // Hazard board on a stand, facing the oncoming lane.
  box(parts, 1.6, 0.9, 0.08, 0, 1.25, -6.4, 0xffd23a, Math.PI);
  box(parts, 0.12, 1.3, 0.12, -0.6, 0.65, -6.4, 0x39424a);
  box(parts, 0.12, 1.3, 0.12, 0.6, 0.65, -6.4, 0x39424a);
  if (kind === 'crates') {
    box(parts, 1.3, 1.3, 1.3, 4.2, 0.65, -3.4, 0x9a6b3a);
    box(parts, 1.1, 1.1, 1.1, 3.3, 0.55, -2.3, 0x7d5630, 0.4);
    box(parts, 1.0, 1.0, 1.0, 4.5, 1.75, -3.2, 0xb5834e, -0.2);
    box(parts, 0.9, 0.9, 0.9, 4.9, 0.45, -2.0, 0x8a5f33, 0.7);
  }
  const merged = mergeGeometries(parts.map((p) => p.toNonIndexed()), false);
  if (!merged) return new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.1, 0.1), new THREE.MeshBasicMaterial());
  const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.7, metalness: 0.15 });
  const mesh = new THREE.Mesh(merged, mat);
  mesh.castShadow = false;
  mesh.receiveShadow = false;
  mesh.matrixAutoUpdate = false;
  return mesh;
}

export class TrafficIncidents implements System {
  private game: Game;
  private group = new THREE.Group();
  private incidents: Incident[] = [];
  private spawnT = 18;
  private seq = 0;

  constructor(game: Game) {
    this.game = game;
    (game as any).trafficIncidents = this;
    this.group.name = 'traffic-incidents';
    this.game.gfx.scene.add(this.group);
  }

  /** TrafficIncidentSleep: hold an incident's life clock, driver holds and offers still. */
  setFrozen(inc: Incident, on: boolean): void {
    inc.frozen = on;
  }

  debug() {
    let clearing = 0;
    for (const inc of this.incidents) if (inc.stages > 0) clearing = Math.max(clearing, inc.stages);
    return { active: this.incidents.length > 0, visible: this.incidents.length > 0, incidents: this.incidents.length, clearing };
  }

  stop() {
    if (this.incidents.length === 0) return;
    for (let i = this.incidents.length - 1; i >= 0; i--) this.remove(this.incidents[i]);
    this.spawnT = 90 + Math.random() * 60;
  }

  private pickCrossing(): { x: number; z: number } | null {
    const p = this.game.player.position;
    for (let tries = 0; tries < 12; tries++) {
      const k1 = Math.floor(Math.random() * 13) - 6;
      const k2 = Math.floor(Math.random() * 13) - 6;
      const x = k1 * 82, z = k2 * 82;
      const dx = x - p.x, dz = z - p.z;
      if (dx * dx + dz * dz < 15 * 15) continue;
      let ok = true;
      for (const inc of this.incidents) {
        const ix = x - inc.x, iz = z - inc.z;
        if (ix * ix + iz * iz < 120 * 120) { ok = false; break; }
      }
      if (ok) return { x, z };
    }
    return null;
  }

  private spawn() {
    if (this.incidents.length >= MAX_LIVE) return;
    const spot = this.pickCrossing();
    if (!spot) return;
    const roll = Math.random();
    const kind: Kind = roll < 0.4 ? 'stalled' : roll < 0.7 ? 'crates' : 'bus';
    let vehicle: Vehicle | null = null;
    if (kind === 'stalled' || kind === 'bus') {
      const alongX = Math.random() < 0.5;
      const off = alongX ? 4.2 : -4.2;
      const pos = new THREE.Vector3(alongX ? spot.x + 6 : spot.x + off, 0.9, alongX ? spot.z + off : spot.z + 6);
      const yaw = alongX ? 0 : Math.PI / 2;
      vehicle = this.game.spawnVehicle(kind === 'bus' ? 'bus' : 'sedan', pos, yaw);
      vehicle.input.throttle = 0; vehicle.input.steer = 0; vehicle.input.handbrake = true;
      vehicle.driver = null;
    }
    const mesh = buildKit(kind);
    mesh.position.set(spot.x, 0.18, spot.z);
    mesh.updateMatrix();
    this.group.add(mesh);
    const cones: InstHandle[] = [];
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2 + 0.3;
      cones.push(inst.add(prop('cone'), { x: spot.x + Math.cos(a) * 7.5, y: 0.18, z: spot.z + Math.sin(a) * 7.5, sx: 1.59, sy: 1.06, sz: 1.59, owner: this.group }));
    }
    this.incidents.push({ x: spot.x, z: spot.z, kind, life: LIFE_S, mesh, vehicle, cones, stages: 0, lastFine: -99, held: new Set(), frozen: false });
    this.game.bus.emit('toast', {
      big: kind === 'crates' ? 'CRATES IN THE ROAD' : kind === 'bus' ? 'BUS BROKEN DOWN' : 'STALLED CAR AHEAD',
      small: 'Traffic is jamming around the crossing',
    });
  }

  private remove(inc: Incident) {
    for (const d of inc.held) d.hold = false;
    inc.held.clear();
    for (const h of inc.cones) h.remove();
    inc.cones.length = 0;
    this.group.remove(inc.mesh);
    inc.mesh.geometry.dispose();
    (inc.mesh.material as THREE.Material).dispose();
    if (inc.vehicle && inc.vehicle.driver !== 'player') {
      try { this.game.removeVehicle(inc.vehicle); } catch { /* already gone */ }
    }
    const i = this.incidents.indexOf(inc);
    if (i >= 0) this.incidents.splice(i, 1);
  }

  private clear(inc: Incident) {
    const pay = 60 + Math.floor(Math.random() * 61);
    this.game.bus.emit('cash', { amount: pay, reason: 'traffic-incident' });
    this.game.bus.emit('toast', { big: 'INCIDENT CLEARED', small: `Paid ${pay} dollars` });
    this.remove(inc);
  }

  update(dt: number) {
    if (!this.game.started) return;
    this.spawnT -= dt;
    if (this.spawnT <= 0) {
      this.spawnT = 90 + Math.random() * 60;
      this.spawn();
    }
    const p = this.game.player.position;
    const pv = this.game.player.vehicle;
    const interact = (this.game as any).interact;
    for (let i = this.incidents.length - 1; i >= 0; i--) {
      const inc = this.incidents[i];
      inc.life -= dt;
      const dx = p.x - inc.x, dz = p.z - inc.z;
      const d2 = dx * dx + dz * dz;
      // Blip only while the incident is on screen range (frameBlips reset each frame).
      if (d2 < 900 * 900) this.game.frameBlips.push({ x: inc.x, z: inc.z, color: Math.floor(this.game.time * 3) % 2 ? '#ff6a1a' : '#ffd23a' });
      // Sleeping (far from camera): hold the life clock, driver holds and offers still.
      if (inc.frozen) continue;
      // Speeding through the blocked lane: fine and reset clearing progress.
      if (pv && Math.abs(pv.speed) > 10 && d2 < 12 * 12 && this.game.time - inc.lastFine > 20) {
        inc.lastFine = this.game.time;
        inc.stages = 0;
        this.game.bus.emit('cash', { amount: -10, reason: 'traffic-incident-speed' });
        this.game.bus.emit('toast', { big: 'TOO FAST THROUGH THE BLOCK', small: '10 dollars fine - clearing progress reset' });
      }
      if (inc.life <= 0) { this.remove(inc); continue; }
      if (d2 > 600 * 600) continue;
      // Jam nearby AI: hold drivers close in, release them once they clear the zone.
      const traffic = this.game.traffic;
      if (traffic?.drivers) {
        for (const [v, d] of traffic.drivers) {
          if (v.destroyed || v.driver !== 'ai') continue;
          const vx = v.position.x - inc.x, vz = v.position.z - inc.z;
          const vd2 = vx * vx + vz * vz;
          if (vd2 < HOLD_DIST * HOLD_DIST) {
            if (!d.hold) { d.hold = true; inc.held.add(d); }
          } else if (vd2 > RELEASE_DIST * RELEASE_DIST && inc.held.has(d)) {
            d.hold = false; inc.held.delete(d);
          }
        }
      }
      // Clearing offer: three hold-to-work stages.
      if (interact?.offer && d2 < 9 * 9) {
        const incRef = inc;
        interact.offer({
          id: `traffic-incident-${this.seq}-${this.incidents.indexOf(incRef)}`,
          x: inc.x, y: 1, z: inc.z, r: 4, priority: 4, hold: 3,
          label: inc.stages === 0 ? 'Clear incident - stage 1 of 3' : inc.stages === 1 ? 'Clear incident - stage 2 of 3' : 'Clear incident - final stage',
          act: () => {
            if (!this.incidents.includes(incRef)) return;
            incRef.stages++;
            if (incRef.stages >= 3) this.clear(incRef);
            else this.game.bus.emit('toast', { big: `INCIDENT ${incRef.stages} OF 3`, small: 'Keep working on it' });
          },
        });
      }
    }
  }
}

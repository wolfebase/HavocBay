/**
 * S58 — Skyline cable cars. Four neon gondolas on catenary cables between the
 * hero towers, reading tower positions and roof heights from
 * `city.baseJumpRoofs` at runtime (Meridian Spire, Gemini Towers, Lattice
 * Tower, Helix Tower — heights are never hardcoded). Two loops: Spire to
 * Gemini and Lattice to Helix; each gondola takes 90 s one way, dwells 6 s at
 * each end, and carries up to 6 instanced passengers. Press E at a roof
 * station or a street kiosk to ride for 5 dollars (queue if no gondola is
 * dwelling); E while riding alights at a station, or reports the next stop
 * mid-route. Alighting on a roof drops you next to the BASE ring. Night runs
 * (19:00–06:00) boost the neon. Gondolas + passengers + cables + terminals:
 * 4 draws, no per-frame allocation.
 */
import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import type { Game, System } from '../core/Game';
import { mergeGeos, tint } from './Materials';
import { mats } from '../render/Mats';

const FARE = 5;
const TRAVEL = 90; // seconds one way
const DWELL = 6;
const ANCHOR_H = 7.5; // cable anchor height above the roof
const HANG = 5.5; // cabin floor height below the cable point
const SAG = 5.5;
const MAX_DIST = 600;
const CYAN = 0x22d8ff, MAGENTA = 0xff3aa8, DARK = 0x22262e, GLASS = 0x9adfff;
const ROOF = 0x3a4149, STEEL = 0x8a939c, WARM = 0xffd9a0;

interface Roof { name: string; x: number; z: number; roofY: number }
interface Station {
  loop: number; end: 0 | 1; roof: Roof;
  top: number; // platform top height
  kx: number; kz: number; // street kiosk position
}
interface Gondola {
  loop: number; u: number; dir: 1 | -1; dwell: number;
  x: number; y: number; z: number; yaw: number;
  riders: number; seed: number;
}
interface Loop { a: Roof; b: Roof; ax: number; ay: number; az: number; bx: number; by: number; bz: number; gondolas: Gondola[] }

const SEATS: [number, number][] = [[-0.65, -1.15], [0.65, -1.15], [-0.65, -0.1], [0.65, -0.1], [-0.65, 0.95], [0.65, 0.95]];
const SHIRTS = [0xff4a5a, 0x22a8ff, 0xffd23f, 0x3ee06a, 0xff7a1a, 0xb478ff, 0xf2f0e8, 0x22d8ff];

export class CableCars implements System {
  private built = false;
  private loops: Loop[] = [];
  private stations: Station[] = [];
  private gondolas!: THREE.InstancedMesh;
  private passengers!: THREE.InstancedMesh;
  private gondMat!: THREE.MeshStandardMaterial;
  private group = new THREE.Group();
  private dummy = new THREE.Object3D();
  private hint: HTMLDivElement;
  private lastHint = '';
  private riding: Gondola | null = null;
  private queued: Station | null = null;
  private seed = 7;
  private announced = false;

  constructor(private game: Game) {
    (game as any).cableCars = this;
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#c8f4ff;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    this.tryBuild();
  }

  debug() {
    let riders = 0;
    for (const l of this.loops) for (const g of l.gondolas) riders += g.riders;
    return {
      active: this.riding !== null || this.queued !== null, visible: this.built && this.group.visible,
      gondolas: this.loops.reduce((n, l) => n + l.gondolas.length, 0), riders,
      loops: this.loops.length, stations: this.stations.length, built: this.built,
      riding: this.riding ? `u=${this.riding.u.toFixed(2)}` : null,
      queued: this.queued ? this.queued.roof.name : null,
      tod: +this.game.gfx.timeOfDay.toFixed(2), night: +this.game.gfx.night.toFixed(2),
    };
  }

  private rnd() { this.seed = (this.seed * 1664525 + 1013904223) >>> 0; return ((this.seed >>> 8) % 10000) / 10000; }

  private findRoof(re: RegExp): Roof | undefined {
    return (this.game.city.baseJumpRoofs ?? []).find((r) => re.test(r.name));
  }

  private tryBuild() {
    if (this.built) return;
    const spire = this.findRoof(/meridian/i), gemini = this.findRoof(/gemini/i);
    const lattice = this.findRoof(/lattice/i), helix = this.findRoof(/helix/i);
    if (!spire || !gemini || !lattice || !helix) return; // City builds skyline before systems; poll until ready
    this.loops = [this.makeLoop(spire, gemini, 0), this.makeLoop(lattice, helix, 1)];
    this.stations = [];
    for (let li = 0; li < this.loops.length; li++) {
      for (const end of [0, 1] as const) {
        const roof = end === 0 ? this.loops[li].a : this.loops[li].b;
        // street kiosk: 14 m into the block from the nearest road centre
        const rx = Math.round(roof.x / 82) * 82, rz = Math.round(roof.z / 82) * 82;
        const offX = Math.abs(rx - roof.x), offZ = Math.abs(rz - roof.z);
        const kx = offX <= offZ ? rx + Math.sign(roof.x - rx) * 14 : roof.x;
        const kz = offX <= offZ ? roof.z : rz + Math.sign(roof.z - rz) * 14;
        this.stations.push({ loop: li, end, roof, top: roof.roofY + 2, kx, kz });
      }
    }
    this.buildMeshes();
    this.built = true;
  }

  private makeLoop(a: Roof, b: Roof, idx: number): Loop {
    const loop: Loop = {
      a, b,
      ax: a.x, ay: a.roofY + ANCHOR_H, az: a.z,
      bx: b.x, by: b.roofY + ANCHOR_H, bz: b.z, gondolas: [],
    };
    loop.gondolas.push({ loop: idx, u: 0, dir: 1, dwell: 0, x: a.x, y: a.roofY + ANCHOR_H, z: a.z, yaw: 0, riders: 0, seed: 1 });
    loop.gondolas.push({ loop: idx, u: 1, dir: -1, dwell: 0, x: b.x, y: b.roofY + ANCHOR_H, z: b.z, yaw: 0, riders: 0, seed: 2 });
    return loop;
  }

  private cablePoint(l: Loop, u: number, out: THREE.Vector3) {
    out.set(l.ax + (l.bx - l.ax) * u, l.ay + (l.by - l.ay) * u - SAG * 4 * u * (1 - u), l.az + (l.bz - l.az) * u);
    return out;
  }

  private buildMeshes() {
    this.group.name = 'cable-cars';
    this.game.gfx.scene.add(this.group);
    const _p = new THREE.Vector3();
    // ---- cables: one LineSegments, 24 segments per loop ----
    const cablePts: number[] = [];
    for (const l of this.loops) {
      let prev = this.cablePoint(l, 0, _p).clone();
      for (let i = 1; i <= 24; i++) {
        const cur = this.cablePoint(l, i / 24, _p).clone();
        cablePts.push(prev.x, prev.y, prev.z, cur.x, cur.y, cur.z);
        prev = cur;
      }
    }
    const cableGeo = new THREE.BufferGeometry();
    cableGeo.setAttribute('position', new THREE.Float32BufferAttribute(cablePts, 3));
    const cables = new THREE.LineSegments(cableGeo, new THREE.LineBasicMaterial({ color: 0x66d9ff, transparent: true, opacity: 0.85 }));
    cables.name = 'cable-car-cables'; cables.frustumCulled = false;
    this.group.add(cables);
    // ---- gondolas: one InstancedMesh ----
    const parts: THREE.BufferGeometry[] = [];
    parts.push(tint(new THREE.BoxGeometry(0.18, HANG, 0.18).translate(0, -HANG / 2, 0), STEEL));
    parts.push(tint(new THREE.BoxGeometry(2.6, 0.16, 3.6).translate(0, -HANG + 1.3, 0), STEEL));
    parts.push(tint(new THREE.BoxGeometry(2.4, 2.2, 3.2).translate(0, -HANG + 1.1, 0), DARK));
    parts.push(tint(new THREE.BoxGeometry(2.2, 1.35, 3.0).translate(0, -HANG + 1.25, 0), GLASS));
    parts.push(tint(new THREE.BoxGeometry(2.8, 0.18, 3.7).translate(0, -HANG + 2.3, 0), ROOF));
    parts.push(tint(new THREE.BoxGeometry(2.6, 0.08, 3.4).translate(0, -HANG + 0.02, 0), 0x1a1d22));
    for (const [sx, sz] of [[-1.2, -1.6], [1.2, -1.6], [-1.2, 1.6], [1.2, 1.6]] as const)
      parts.push(tint(new THREE.BoxGeometry(0.09, 2.2, 0.09).translate(sx, -HANG + 1.1, sz), (sx < 0) === (sz < 0) ? CYAN : MAGENTA));
    for (const sz of [-1.85, 1.85]) parts.push(tint(new THREE.BoxGeometry(2.7, 0.1, 0.1).translate(0, -HANG + 2.15, sz), CYAN));
    this.gondMat = mats.unique({ vertexColors: true, roughness: 0.32, metalness: 0.5, emissive: 0xffffff, emissiveIntensity: 0 });
    this.gondolas = new THREE.InstancedMesh(mergeGeos(parts, true), this.gondMat, 4);
    this.gondolas.name = 'cable-car-gondolas'; this.gondolas.frustumCulled = false;
    this.gondolas.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.group.add(this.gondolas);
    // ---- passengers: one InstancedMesh (4 gondolas x 6 seats) ----
    const pParts: THREE.BufferGeometry[] = [];
    pParts.push(tint(new THREE.CylinderGeometry(0.2, 0.27, 0.95, 8).translate(0, 0.48, 0), 0xffffff));
    pParts.push(tint(new THREE.SphereGeometry(0.17, 8, 6).translate(0, 1.12, 0), 0xe8b08a));
    pParts.push(tint(new THREE.BoxGeometry(0.42, 0.22, 0.42).translate(0, 0.12, 0), 0x2a2e36));
    this.passengers = new THREE.InstancedMesh(mergeGeos(pParts, true),
      mats.std({ vertexColors: true, roughness: 0.8, metalness: 0.05 }), 24);
    this.passengers.name = 'cable-car-passengers'; this.passengers.frustumCulled = false;
    this.passengers.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.group.add(this.passengers);
    for (let i = 0; i < 24; i++) {
      this.dummy.position.set(0, -999, 0); this.dummy.rotation.set(0, 0, 0); this.dummy.scale.set(0.001, 0.001, 0.001);
      this.dummy.updateMatrix(); this.passengers.setMatrixAt(i, this.dummy.matrix);
      this.passengers.setColorAt(i, new THREE.Color(SHIRTS[i % SHIRTS.length]));
    }
    this.passengers.instanceMatrix.needsUpdate = true;
    if (this.passengers.instanceColor) this.passengers.instanceColor.needsUpdate = true;
    // ---- terminals: one merged mesh ----
    const term: THREE.BufferGeometry[] = [];
    const box = (x: number, y: number, z: number, w: number, h: number, d: number, c: number, yaw = 0) =>
      term.push(tint(new THREE.BoxGeometry(w, h, d).rotateY(yaw).translate(x, y, z), c));
    for (const s of this.stations) {
      const r = s.roof;
      box(r.x, r.roofY + 1.8, r.z, 7, 0.4, 7, ROOF); // platform (top = roofY + 2)
      for (const [sx, sz] of [[-3.55, 0], [3.55, 0], [0, -3.55], [0, 3.55]] as const)
        box(r.x + sx, r.roofY + 2.05, r.z + sz, sz === 0 ? 0.14 : 7.1, 0.12, sz === 0 ? 7.1 : 0.14, CYAN);
      for (const sx of [-3, 3]) for (const sz of [-3, 3]) box(r.x + sx, r.roofY + 0.8, r.z + sz, 0.35, 1.6, 0.35, STEEL);
      box(r.x, r.roofY + 4.7, r.z, 7.6, 0.15, 7.6, DARK);
      for (const sx of [-3.4, 3.4]) for (const sz of [-3.4, 3.4]) box(r.x + sx, r.roofY + 3.4, r.z + sz, 0.12, 1.4, 0.12, STEEL);
      box(r.x, r.roofY + 4.35, r.z + 3.85, 6, 0.7, 0.12, MAGENTA); // station board
      // street kiosk
      box(s.kx, 0.18 + 1.2, s.kz, 2.6, 2.4, 2.6, ROOF);
      box(s.kx, 0.18 + 2.55, s.kz, 3.0, 0.15, 3.0, DARK);
      box(s.kx, 0.18 + 2.3, s.kz + 1.35, 2.2, 0.35, 0.1, CYAN);
      box(s.kx, 0.18 + 1.5, s.kz + 1.36, 2.2, 1.0, 0.08, WARM);
    }
    const termMesh = new THREE.Mesh(mergeGeos(term, true),
      mats.std({ vertexColors: true, roughness: 0.7, metalness: 0.3 }));
    termMesh.name = 'cable-car-terminals'; termMesh.castShadow = true; termMesh.receiveShadow = true;
    this.group.add(termMesh);
    try {
      for (const s of this.stations) {
        this.game.world.createCollider(RAPIER.ColliderDesc.cuboid(3.5, 0.2, 3.5).setTranslation(s.roof.x, s.roof.roofY + 1.8, s.roof.z).setFriction(1.0));
        this.game.world.createCollider(RAPIER.ColliderDesc.cuboid(1.3, 1.2, 1.3).setTranslation(s.kx, 0.18 + 1.2, s.kz).setFriction(1.0));
      }
    } catch (e) { console.warn('cable car colliders failed', e); }
  }

  private dwellingAt(loopIdx: number, end: 0 | 1): Gondola | null {
    for (const g of this.loops[loopIdx].gondolas)
      if (g.dwell > 0 && ((end === 0 && g.u === 0) || (end === 1 && g.u === 1))) return g;
    return null;
  }

  private stationFor(g: Gondola, end: 0 | 1): Station | undefined {
    return this.stations.find((s) => s.loop === g.loop && s.end === end);
  }

  private payFare(): boolean {
    if (this.game.player.cash < FARE) {
      this.game.bus.emit('toast', { big: 'CABLE CARS', small: `Fare is ${FARE} dollars` });
      return false;
    }
    this.game.bus.emit('cash', { amount: -FARE, reason: 'cable car fare' });
    return true;
  }

  private board(g: Gondola) {
    this.riding = g;
    this.queued = null;
    this.game.player.frozen = true;
    this.game.player.velocity.set(0, 0, 0);
    this.game.bus.emit('toast', { big: 'CABLE CAR', small: `Riding to ${this.stationFor(g, g.u === 0 ? 1 : 0)?.roof.name ?? 'the other tower'} - E to alight at a stop` });
  }

  private alight(g: Gondola) {
    const end = g.u === 0 ? 0 : 1;
    const s = this.stationFor(g, end as 0 | 1);
    this.riding = null;
    this.game.player.frozen = false;
    if (s) {
      this.game.player.teleport(new THREE.Vector3(s.roof.x, s.top, s.roof.z));
      this.game.player.facing = Math.atan2(this.loops[g.loop].bx - this.loops[g.loop].ax, this.loops[g.loop].bz - this.loops[g.loop].az);
      this.game.bus.emit('toast', { big: 'ALIGHT', small: `${s.roof.name} roof station - watch the BASE ring below` });
    }
  }

  private startDwell(g: Gondola, end: 0 | 1) {
    g.dwell = DWELL;
    g.riders = Math.floor(this.rnd() * 7); // 0-6 passengers board/alight
    const s = this.stationFor(g, end);
    if (this.queued && s && this.queued.loop === g.loop && this.queued.end === end
      && !this.game.player.vehicle && this.game.player.cash >= FARE) {
      const p = this.game.player.position;
      if (Math.hypot(p.x - s.roof.x, p.z - s.roof.z) < 5 || Math.hypot(p.x - s.kx, p.z - s.kz) < 5) {
        if (this.payFare()) this.board(g);
        else this.queued = null;
      }
    }
  }

  private nearStation(p: THREE.Vector3): { s: Station; kind: 'roof' | 'kiosk' } | null {
    for (const s of this.stations) {
      if (Math.hypot(p.x - s.roof.x, p.z - s.roof.z) < 4 && Math.abs(p.y - s.top) < 2.6) return { s, kind: 'roof' };
      if (Math.hypot(p.x - s.kx, p.z - s.kz) < 3.5 && p.y < 2.5) return { s, kind: 'kiosk' };
    }
    return null;
  }

  update(dt: number) {
    if (!this.built) { this.tryBuild(); return; }
    if (!this.announced) {
      this.announced = true;
      this.game.bus.emit('toast', { big: 'SKYLINE CABLE CARS', small: 'Neon gondolas run between the hero towers - E at a station or kiosk, 5 dollars' });
    }
    if (dt <= 0) return;
    const g = this.game, p = g.player.position;
    // night-neon lift on the gondola material (19:00-06:00 is when night reads 1)
    const targetEmissive = g.gfx.night * 0.35;
    if (Math.abs(this.gondMat.emissiveIntensity - targetEmissive) > 0.01) this.gondMat.emissiveIntensity = targetEmissive;
    let gi = 0;
    let anyNear = false;
    for (const s of this.stations) if (Math.hypot(p.x - s.roof.x, p.z - s.roof.z) < MAX_DIST) { anyNear = true; break; }
    for (const l of this.loops) {
      for (const car of l.gondolas) {
        if (car.dwell > 0) {
          car.dwell -= dt;
          if (car.dwell <= 0) {
            if (this.riding === car) this.alight(car); // dwell over: put the rider on the platform
            car.dir = car.dir === 1 ? -1 : 1;
          }
        } else {
          car.u += car.dir * dt / TRAVEL;
          if (car.u >= 1) { car.u = 1; this.startDwell(car, 1); }
          else if (car.u <= 0) { car.u = 0; this.startDwell(car, 0); }
        }
        const cp = this.cablePoint(l, car.u, this.dummy.position);
        car.x = cp.x; car.y = cp.y; car.z = cp.z;
        car.yaw = Math.atan2(l.bx - l.ax, l.bz - l.az) + (car.dir < 0 ? Math.PI : 0);
        this.dummy.position.set(car.x, car.y, car.z);
        this.dummy.rotation.set(0, car.yaw, 0);
        this.dummy.scale.set(1, 1, 1);
        this.dummy.updateMatrix();
        this.gondolas.setMatrixAt(gi, this.dummy.matrix);
        // passengers ride inside the cabin floor (local y = -HANG)
        for (let k = 0; k < 6; k++) {
          const idx = gi * 6 + k;
          if (anyNear && k < car.riders) {
            const [ox, oz] = SEATS[k];
            const cos = Math.cos(car.yaw), sin = Math.sin(car.yaw);
            this.dummy.position.set(car.x + ox * cos + oz * sin, car.y - HANG, car.z - ox * sin + oz * cos);
            this.dummy.rotation.set(0, car.yaw, 0);
            this.dummy.scale.set(1, 1, 1);
          } else {
            this.dummy.position.set(0, -999, 0); this.dummy.rotation.set(0, 0, 0); this.dummy.scale.set(0.001, 0.001, 0.001);
          }
          this.dummy.updateMatrix();
          this.passengers.setMatrixAt(idx, this.dummy.matrix);
        }
        gi++;
      }
    }
    this.gondolas.instanceMatrix.needsUpdate = true;
    this.passengers.instanceMatrix.needsUpdate = true;
    // carry the player inside their gondola
    if (this.riding) {
      const car = this.riding;
      g.player.body.setTranslation({ x: car.x, y: car.y - HANG + 0.94, z: car.z }, true);
      g.player.velocity.set(0, 0, 0);
      g.player.facing = car.yaw;
    }
    // hints + boarding
    let hint = '';
    if (this.riding) {
      const l = this.loops[this.riding.loop];
      const next = this.riding.dir > 0 ? l.b.name : l.a.name;
      const t = this.riding.dwell > 0 ? `dwelling - E to alight at ${this.riding.u === 0 ? l.a.name : l.b.name}`
        : `to ${next} - next stop in ${Math.ceil((this.riding.dir > 0 ? 1 - this.riding.u : this.riding.u) * TRAVEL)} s (E at a stop to alight)`;
      hint = `CABLE CAR - ${t}`;
    } else if (!g.player.vehicle) {
      const near = this.nearStation(p);
      if (near) {
        const car = this.dwellingAt(near.s.loop, near.s.end);
        hint = car ? `E - board cable car to ${this.stationFor(car, car.u === 0 ? 1 : 0)?.roof.name ?? ''} - ${FARE} dollars`
          : `CABLE CAR - next gondola coming to ${near.s.roof.name} - E to queue`;
      } else if (this.queued) hint = `QUEUED for ${this.queued.roof.name} - stay near the terminal`;
      if (near && g.input.pressed('KeyE')) {
        const car = this.dwellingAt(near.s.loop, near.s.end);
        if (car) { if (this.payFare()) this.board(car); }
        else if (!this.queued) {
          this.queued = near.s;
          g.bus.emit('toast', { big: 'CABLE CARS', small: `Queued for ${near.s.roof.name} - ${FARE} dollars on boarding` });
        }
      }
    }
    if (this.riding && g.input.pressed('KeyE')) {
      if (this.riding.dwell > 0) this.alight(this.riding);
      else {
        const l = this.loops[this.riding.loop];
        g.bus.emit('toast', { big: 'CABLE CAR', small: `No stop here - next: ${this.riding.dir > 0 ? l.b.name : l.a.name}` });
      }
    }
    if (hint !== this.lastHint) {
      this.lastHint = hint;
      this.hint.textContent = hint;
      this.hint.style.opacity = hint ? '1' : '0';
    }
    if (Math.hypot(p.x, p.z) < 150 || this.stations.some((s) => Math.hypot(p.x - s.kx, p.z - s.kz) < 150))
      for (const s of this.stations) if (Math.hypot(p.x - s.kx, p.z - s.kz) < 150) g.frameBlips.push({ x: s.kx, z: s.kz, color: '#22d8ff' });
  }
}

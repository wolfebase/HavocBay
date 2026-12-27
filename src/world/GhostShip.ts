/**
 * S280 — The Ghost Ship of Havoc Bay. 01:00–04:00 a translucent galleon sails
 * from (178, 0, 880) to the water between Sunset Pier and the seaplane jetty (176, 0, 650) over 30 real minutes, with a
 * flickering lantern rig, 12 translucent crew, a bell on the hour and a fog
 * bank trailing the hull. Press E within 12 m of the gangway while boating or
 * swimming to board for 10 dollars, then follow the ghost captain through 5
 * stations and hold E for 2 s at each to collect an ectoplasm vial; sprinting
 * past a station scares its ghost and loses the vial. 3 draws total (hull +
 * lanterns merged, crew InstancedMesh, fog Points), no per-frame allocation.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';

const START_H = 1, END_H = 4, TRAVEL_SECS = 1800, MAX_DIST = 600;
const FARE = 10, HOLD_SECS = 2;
const A: [number, number] = [178, 880], B: [number, number] = [176.5, 650];
const FOG_N = 400;
// ship-local stations: [x (right), y (above water), z (forward), name]
const STATIONS: [number, number, number, string][] = [
  [0, 1.6, -10, 'HELM'], [0, 11, -1, 'RIGGING'], [0, 0.8, 2, 'HOLD'],
  [0, 14.5, -1, "CROW'S NEST"], [10, 1.6, 2, 'RAIL'],
];

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count, c = new THREE.Color(hex);
  const a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
const flat = (g: THREE.BufferGeometry) => { const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n; };
function part(parts: THREE.BufferGeometry[], g: THREE.BufferGeometry, hex: number) { parts.push(tint(flat(g), hex)); }
function box(parts: THREE.BufferGeometry[], w: number, h: number, d: number, hex: number, x: number, y: number, z: number, ry = 0) {
  const g = new THREE.BoxGeometry(w, h, d); if (ry) g.rotateY(ry); g.translate(x, y, z); part(parts, g, hex);
}
function cyl(parts: THREE.BufferGeometry[], rt: number, rb: number, h: number, hex: number, x: number, y: number, z: number, seg = 8) {
  const g = new THREE.CylinderGeometry(rt, rb, h, seg); g.translate(x, y, z); part(parts, g, hex);
}

function shipGeometry(): THREE.BufferGeometry {
  const p: THREE.BufferGeometry[] = [];
  // hull: tapered by stacking boxes, bow cone, stern castle
  box(p, 5.4, 2.4, 15, 0x9fb8c8, 0, 1.2, -3);
  box(p, 4.4, 2.0, 8, 0x8aa8bc, 0, 1.0, 8.5);
  const bow = new THREE.ConeGeometry(2.6, 5, 8); bow.rotateX(Math.PI / 2); bow.translate(0, 1.2, 14.5); part(p, bow, 0xa8c4d8);
  box(p, 5.2, 3.2, 4, 0x9fb8c8, 0, 2.6, -11);
  box(p, 5.0, 0.4, 24, 0xc8dce8, 0, 2.55, 0); // deck
  box(p, 0.3, 0.5, 22, 0xd8ecf8, -2.7, 3.0, 0); box(p, 0.3, 0.5, 22, 0xd8ecf8, 2.7, 3.0, 0); // rails
  cyl(p, 0.28, 0.34, 13, 0x6a7f8f, -1.2, 8.5, -1); cyl(p, 0.24, 0.3, 11, 0x6a7f8f, 1.2, 8.0, -1); // masts
  cyl(p, 0.14, 0.14, 7.5, 0x5a6e7f, -1.2, 12.2, -1); cyl(p, 0.12, 0.12, 6.5, 0x5a6e7f, 1.2, 11.7, -1); // yards
  box(p, 2.4, 4.5, 0.08, 0xdfeef8, -1.2, 8.6, -1); box(p, 2.0, 3.6, 0.08, 0xdfeef8, 1.2, 8.2, -1); // sails
  box(p, 1.8, 2.2, 0.08, 0xdfeef8, -1.2, 12.0, -1); box(p, 1.5, 1.8, 0.08, 0xdfeef8, 1.2, 11.6, -1);
  // lanterns: bright spheres baked into the hull mesh
  for (const [x, y, z] of [[-1.2, 15.4, -1], [1.2, 14.4, -1], [-2.7, 3.6, -9], [2.7, 3.6, -9], [0, 4.4, -12], [-2.2, 3.6, 9], [2.2, 3.6, 9]]) {
    const s = new THREE.SphereGeometry(0.32, 8, 6); s.translate(x, y, z); part(p, s, 0xffd98a);
  }
  return mergeGeometries(p, false)!;
}

function crewGeometry(): THREE.BufferGeometry {
  const p: THREE.BufferGeometry[] = [];
  box(p, 0.42, 0.7, 0.26, 0xd8eef8, 0, 0.35, 0); box(p, 0.5, 0.75, 0.3, 0xb8d8e8, 0, 1.1, 0);
  const head = new THREE.SphereGeometry(0.24, 8, 6); head.translate(0, 1.72, 0); part(p, head, 0xe8f4f8);
  const hat = new THREE.ConeGeometry(0.28, 0.45, 8); hat.translate(0, 2.05, 0); part(p, hat, 0x8fb8cc);
  return mergeGeometries(p, false)!;
}

export class GhostShip implements System {
  static anchor = { x: 177, z: 765, r: 400 };
  readonly position = new THREE.Vector3(262, 2, 700);
  private group = new THREE.Group();
  private crew!: THREE.InstancedMesh;
  private points!: THREE.Points;
  private fPos: Float32Array; private fVel = new Float32Array(FOG_N * 3); private fLife = new Float32Array(FOG_N);
  private fFree = new Int32Array(FOG_N); private fTop = FOG_N;
  private hint: HTMLDivElement;
  private aboard = false; private stationState = new Uint8Array(5); // 0 pending, 1 vial, 2 lost
  private hold = 0; private vials = 0; private lastHour = -1; private announced = false;
  private sx = A[0]; private sz = A[1]; private syaw = 0; private lastPx = 0; private lastPz = 0; private prevSpeed = 0;
  private dummy = new THREE.Object3D();
  // crew local slots: 4 rail, 4 rigging, 4 helm
  private static readonly CREW: [number, number, number][] = [
    [-8, 0.4, 2.7], [-3, 0.4, 2.7], [3, 0.4, 2.7], [9, 0.4, 2.7],
    [-1.2, 11.5, -1], [1.2, 11.2, -1], [-1.2, 13.6, -1], [1.2, 13.2, -1],
    [-1.4, 0.4, -9.5], [1.4, 0.4, -9.5], [-0.7, 0.4, -10.4], [0.7, 0.4, -10.4],
  ];

  constructor(private game: Game) {
    (game as any).ghostShip = this;
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#cfe8ff;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    for (let i = 0; i < FOG_N; i++) { this.fFree[i] = FOG_N - 1 - i; }
    this.fPos = new Float32Array(FOG_N * 3);
    for (let i = 0; i < FOG_N; i++) this.fPos[i * 3 + 1] = -999;
    const hull = new THREE.Mesh(shipGeometry(), new THREE.MeshBasicMaterial({ vertexColors: true, transparent: true, opacity: 0.55, depthWrite: false }));
    hull.name = 'ghost-ship-hull'; hull.frustumCulled = false;
    this.group.add(hull);
    this.crew = new THREE.InstancedMesh(crewGeometry(), new THREE.MeshBasicMaterial({ vertexColors: true, transparent: true, opacity: 0.7, depthWrite: false }), 12);
    this.crew.name = 'ghost-ship-crew'; this.crew.frustumCulled = false;
    this.group.add(this.crew);
    this.group.visible = false;
    game.gfx.scene.add(this.group);
    const fg = new THREE.BufferGeometry();
    fg.setAttribute('position', new THREE.BufferAttribute(this.fPos, 3).setUsage(THREE.DynamicDrawUsage));
    this.points = new THREE.Points(fg, new THREE.PointsMaterial({ color: 0x9fc4d8, size: 14, transparent: true, opacity: 0.3, depthWrite: false, blending: THREE.AdditiveBlending, sizeAttenuation: true }));
    this.points.name = 'ghost-ship-fog'; this.points.frustumCulled = false; this.points.visible = false;
    game.gfx.scene.add(this.points);
    this.lastPx = game.player.position.x; this.lastPz = game.player.position.z;
  }

  debug() {
    return {
      active: this.group.visible, visible: this.group.visible, aboard: this.aboard,
      stations: this.stationState.reduce((n, s) => n + (s !== 0 ? 1 : 0), 0),
      vials: this.vials, x: +this.sx.toFixed(1), z: +this.sz.toFixed(1),
      tod: +this.game.gfx.timeOfDay.toFixed(2),
    };
  }

  private localToWorld(lx: number, ly: number, lz: number, out: { x: number; y: number; z: number }) {
    const s = Math.sin(this.syaw), c = Math.cos(this.syaw);
    out.x = this.sx + lx * c + lz * s; out.y = this.group.position.y + ly; out.z = this.sz - lx * s + lz * c;
  }
  private allocFog(): number { return this.fTop > 0 ? this.fFree[--this.fTop] : -1; }

  update(dt: number) {
    if (dt <= 0) return;
    const g = this.game, tod = g.gfx.timeOfDay, p = g.player.position, t = g.time;
    if (tod < START_H || tod >= END_H) {
      this.group.visible = this.points.visible = false;
      if (this.aboard) { this.aboard = false; g.bus.emit('toast', { big: 'THE SHIP SANK', small: 'Uncollected vials were lost to the bay' }); }
      this.announced = false; this.lastHour = -1; this.hint.style.opacity = '0'; this.updateFog(dt);
      this.lastPx = p.x; this.lastPz = p.z; return;
    }
    // path: A -> B over TRAVEL_SECS of game time, then hold at the pier
    const elapsed = Math.max(0, (tod - START_H) * 3600);
    const prog = Math.min(1, elapsed / TRAVEL_SECS);
    const ease = prog * prog * (3 - 2 * prog);
    this.sx = A[0] + (B[0] - A[0]) * ease; this.sz = A[1] + (B[1] - A[1]) * ease;
    this.syaw = Math.atan2(B[0] - A[0], B[1] - A[1]); // travel direction (+Z forward convention)
    const sink = tod > 3.85 ? -6 * Math.min(1, (tod - 3.85) / 0.15) : 0;
    const bob = Math.sin(t * 0.8) * 0.25;
    this.group.position.set(this.sx, bob + sink, this.sz);
    this.group.rotation.set(Math.sin(t * 0.6) * 0.02, this.syaw, Math.cos(t * 0.5) * 0.025);
    const hour = Math.floor(tod);
    if (hour !== this.lastHour) {
      this.lastHour = hour;
      if (this.announced) g.bus.emit('toast', { big: 'THE BELL TOLLS', small: `${hour}:00 — somewhere below the waves` });
      g.bus.emit('ghost', { kind: 'bell', position: { x: this.sx, y: 6, z: this.sz }, stop: -1 });
    }
    const dist = Math.hypot(p.x - this.sx, p.z - this.sz);
    if (dist > MAX_DIST) {
      this.group.visible = this.points.visible = false; this.hint.style.opacity = '0';
      this.lastPx = p.x; this.lastPz = p.z; this.updateFog(dt); return;
    }
    this.group.visible = true;
    if (!this.announced) {
      this.announced = true;
      g.bus.emit('toast', { big: 'THE GHOST SHIP', small: 'A galleon no one ordered is sailing the bay tonight' });
    }
    // crew: gentle sway in local space
    for (let i = 0; i < 12; i++) {
      const [cx, cy, cz] = GhostShip.CREW[i];
      const phase = t * 1.3 + i * 1.7;
      this.dummy.position.set(cx + Math.sin(phase) * 0.12, cy + Math.abs(Math.sin(phase * 0.7)) * 0.18, cz);
      this.dummy.rotation.set(0, Math.sin(phase * 0.5) * 0.3, 0);
      this.dummy.scale.setScalar(0.92 + 0.08 * Math.sin(phase * 2));
      this.dummy.updateMatrix(); this.crew.setMatrixAt(i, this.dummy.matrix);
    }
    this.crew.instanceMatrix.needsUpdate = true;
    // fog bank trailing the stern (world space, behind the ship)
    const backX = this.sx - Math.sin(this.syaw) * 13, backZ = this.sz + Math.cos(this.syaw) * 13;
    if (Math.random() < dt * 14) {
      const i = this.allocFog();
      if (i >= 0) {
        this.fPos[i * 3] = backX + (Math.random() - 0.5) * 6; this.fPos[i * 3 + 1] = 1 + Math.random() * 1.5; this.fPos[i * 3 + 2] = backZ + (Math.random() - 0.5) * 6;
        this.fVel[i * 3] = -Math.sin(this.syaw) * 2.2 + (Math.random() - 0.5); this.fVel[i * 3 + 1] = 0.2 + Math.random() * 0.3; this.fVel[i * 3 + 2] = Math.cos(this.syaw) * 2.2 + (Math.random() - 0.5);
        this.fLife[i] = 7 + Math.random() * 5;
      }
    }
    this.updateFog(dt);
    // player speed (for the sprint-past scare)
    const speed = dt > 0 ? Math.hypot(p.x - this.lastPx, p.z - this.lastPz) / dt : 0;
    this.prevSpeed = speed; this.lastPx = p.x; this.lastPz = p.z;
    const inWater = !!(g as any).boating || !!(g as any).swimming?.swimming || p.y < 1.5;
    const gang = { x: 0, y: 0, z: 0 }; this.localToWorld(14, 0.5, 0, gang);
    let action = '';
    if (!this.aboard) {
      if (inWater && Math.hypot(p.x - gang.x, p.z - gang.z) < 12) {
        action = `E — Board the ghost ship · ${FARE} dollars`;
        if (g.input.pressed('KeyE')) {
          if (g.player.cash < FARE) g.bus.emit('toast', { big: 'THE GHOST SHIP', small: `Boarding costs ${FARE} dollars` });
          else {
            g.bus.emit('cash', { amount: -FARE, reason: 'ghost ship fare' });
            this.aboard = true; this.stationState.fill(0); this.vials = 0; this.hold = 0;
            g.bus.emit('toast', { big: 'ABOARD', small: 'Follow the ghost captain: helm, rigging, hold, crow\u2019s nest, rail' });
          }
        }
      }
    } else {
      // player in ship-local coordinates
      const dx = p.x - this.sx, dz = p.z - this.sz, s = Math.sin(this.syaw), c = Math.cos(this.syaw);
      const lx = dx * c - dz * s, lz = dx * s + dz * c;
      let near = -1, nd = 3.2;
      for (let i = 0; i < 5; i++) {
        if (this.stationState[i] !== 0) continue;
        const d = Math.hypot(lx - STATIONS[i][0], lz - STATIONS[i][2]);
        if (d < nd) { nd = d; near = i; }
      }
      if (near >= 0) {
        if (g.input.down('KeyE')) {
          this.hold += dt;
          action = `${STATIONS[near][3]} — hold E ${Math.min(HOLD_SECS, this.hold).toFixed(1)} / ${HOLD_SECS}s`;
          if (this.hold >= HOLD_SECS) {
            this.stationState[near] = 1; this.vials++; this.hold = 0;
            g.bus.emit('ghost', { kind: 'orb', position: { x: p.x, y: p.y + 1.5, z: p.z }, stop: near });
            g.bus.emit('toast', { big: 'ECTOPLASM VIAL', small: `${this.vials} of 5 collected — keep following the captain` });
            if (this.stationState.every((v) => v !== 0)) {
              const pay = 200 + this.vials * 50;
              g.bus.emit('cash', { amount: pay, reason: 'ghost ship vials' });
              g.bus.emit('toast', { big: 'ALL VIALS FOUND', small: `The captain bows. +${pay} dollars` });
              this.aboard = false;
            }
          }
        } else {
          this.hold = Math.max(0, this.hold - dt * 2);
          // sprinting past an unvisited station scares its ghost
          if (speed > 6 && nd < 4) {
            this.stationState[near] = 2; this.hold = 0;
            g.shake += 0.04;
            g.bus.emit('ghost', { kind: 'scared', position: { x: p.x, y: p.y + 1.5, z: p.z }, stop: near });
            g.bus.emit('toast', { big: 'SCARED!', small: `The ghost at the ${STATIONS[near][3].toLowerCase()} fled — vial lost` });
            if (this.stationState.every((v) => v !== 0) && this.vials > 0) {
              const pay = 200 + this.vials * 50;
              g.bus.emit('cash', { amount: pay, reason: 'ghost ship vials' });
              g.bus.emit('toast', { big: 'TOUR COMPLETE', small: `Some vials lost, but the captain pays. +${pay} dollars` });
              this.aboard = false;
            }
          } else action = `Hold E at the ${STATIONS[near][3].toLowerCase()} · ${HOLD_SECS}s`;
        }
      } else {
        this.hold = 0;
        action = 'Aboard the ghost ship — walk the deck to each station';
        if (g.input.pressed('KeyE')) { this.aboard = false; g.bus.emit('toast', { big: 'DISembarked', small: 'Back into the night waters' }); }
      }
    }
    this.hint.textContent = action;
    this.hint.style.opacity = action ? '1' : '0';
    this.position.set(this.sx, 6, this.sz);
    g.frameBlips.push({ x: this.sx, z: this.sz, color: '#9fd8ff', size: 3 });
  }

  private updateFog(dt: number) {
    let alive = 0;
    for (let i = 0; i < FOG_N; i++) {
      if (this.fLife[i] <= 0) continue;
      this.fLife[i] -= dt;
      if (this.fLife[i] <= 0) { this.fPos[i * 3 + 1] = -999; if (this.fTop < FOG_N) this.fFree[this.fTop++] = i; continue; }
      alive++;
      this.fPos[i * 3] += this.fVel[i * 3] * dt; this.fPos[i * 3 + 1] += this.fVel[i * 3 + 1] * dt; this.fPos[i * 3 + 2] += this.fVel[i * 3 + 2] * dt;
    }
    (this.points.geometry.getAttribute('position') as THREE.BufferAttribute).needsUpdate = true;
    this.points.visible = alive > 0;
  }
}

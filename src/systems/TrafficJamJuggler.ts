import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { inst, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { mats } from '../render/Mats';
import type { Vehicle } from '../entities/Vehicle';

const CX = 304, CZ = 432; // hub in the park around (287, 451); junctions on the nearest intersections
const NEAR = 300;
const RUN_LEN = 240;
const CLEAR_S = 30;

interface Lane { offset: number; blocked: boolean; coned: boolean; sx: number; sz: number; }
interface Junction { x: number; z: number; axis: 0 | 1; lanes: Lane[]; cleared: boolean; startedAt: number; }
interface CarRec { vehicle: Vehicle | null; mesh: THREE.Group | null; axis: 0 | 1; offset: number; dir: number; x: number; z: number; released: boolean; gone: boolean; }

const _m = new THREE.Matrix4();
const _c = new THREE.Color();

function lanePos(j: Junction, offset: number, along: number): [number, number] {
  return j.axis === 0 ? [j.x + along, j.z + offset] : [j.x + offset, j.z + along];
}

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex), n = g.attributes.position.count, a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
function flat(g: THREE.BufferGeometry): THREE.BufferGeometry {
  if (g.index) { const n = g.toNonIndexed(); g.dispose(); if (n.hasAttribute('uv')) n.deleteAttribute('uv'); return n; }
  if (g.hasAttribute('uv')) g.deleteAttribute('uv');
  return g;
}

export class TrafficJamJuggler implements System {
  static anchor = { x: CX, z: CZ, r: 140 };
  private group = new THREE.Group();
  private disposed = false;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ff9f1c', size: 9 };
  private cones: InstBatch;
  private hubRing: ReturnType<typeof inst.add> | null = null;
  private junctions: Junction[] = [];
  private cars: CarRec[] = [];
  private active = false;
  private timeLeft = 0;
  private gridlock = 0;
  private clearedCount = 0;
  private acc = 0;
  private fallbackGeos: THREE.BufferGeometry[] = [];
  private lensMats: THREE.MeshBasicMaterial[][] = [];
  private lensState = [-1, -1, -1];
  private gardenGeos: THREE.BufferGeometry[] = [];

  constructor(private game: Game) {
    (game as any).trafficJamJuggler = this;
    this.group.name = 'traffic-jam-juggler';
    this.group.userData.noBatch = true;
    game.gfx.scene.add(this.group);
    this.build();
    this.cones = inst.batch('cone', 10, { owner: this.group, base: new THREE.Matrix4().makeScale(1.1, 1.1, 1.1) });
    this.cones.count = 0;
    this.hubRing = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 3.2, color: 0xff9f1c, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffb84d;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    const xs = [328, 246, 328, 246, 410];
    const zs = [410, 410, 492, 492, 410];
    for (let i = 0; i < 5; i++) {
      const lanes: Lane[] = [];
      for (const off of [-3.2, 3.2]) {
        const [sx, sz] = lanePos({ x: xs[i], z: zs[i], axis: 0, lanes, cleared: false, startedAt: 0 }, off, -8);
        lanes.push({ offset: off, blocked: true, coned: false, sx, sz });
      }
      this.junctions.push({ x: xs[i], z: zs[i], axis: 0, lanes, cleared: false, startedAt: 0 });
    }
  }

  private build() {
    // A traffic garden for children: three small working traffic lights
    // (1.6 m high) beside a curved path of flat stones, a bench for the
    // parents. The neon, barrier, cones, crates and lamps are gone; the
    // junction box cars stay run-only.
    const parts: THREE.BufferGeometry[] = [];
    const put = (g: THREE.BufferGeometry, hex: number, x: number, y: number, z: number) => {
      parts.push(tint(flat(g), hex).translate(x, y, z));
    };
    for (let i = 0; i <= 10; i++) {
      const t = i / 10;
      put(new THREE.CylinderGeometry(0.55, 0.6, 0.06, 9), i % 2 ? 0xdcb878 : 0xb8b0a0, CX - 6 + 12 * t, 0.03, CZ + 2.5 + Math.sin(t * Math.PI) * 2.2);
    }
    const lensGeo = new THREE.BoxGeometry(0.2, 0.2, 0.05);
    this.gardenGeos.push(lensGeo);
    for (let i = 0; i < 3; i++) {
      const x = CX - 4 + i * 4, z = CZ - 1.5;
      put(new THREE.BoxGeometry(0.3, 0.12, 0.3), 0x6b4a30, x, 0.06, z);
      put(new THREE.CylinderGeometry(0.06, 0.07, 0.95, 7), 0x37414c, x, 0.55, z);
      put(new THREE.BoxGeometry(0.36, 0.68, 0.28), 0x1c2733, x, 1.28, z);
      put(new THREE.BoxGeometry(0.42, 0.06, 0.34), 0x24384e, x, 1.65, z);
      const matsArr: THREE.MeshBasicMaterial[] = [];
      for (let k = 0; k < 3; k++) {
        const mat = mats.uniqueBasic({ color: 0x222222 });
        matsArr.push(mat);
        const lens = new THREE.Mesh(lensGeo, mat);
        lens.position.set(x, 1.48 - k * 0.2, z + 0.16);
        lens.castShadow = false;
        this.group.add(lens);
      }
      this.lensMats.push(matsArr);
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((p) => p.dispose());
    if (geo) {
      this.gardenGeos.push(geo);
      const m = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.9 }));
      m.castShadow = false; m.receiveShadow = true;
      this.group.add(m);
    }
    props.add(this.group, 'bench', { x: CX, z: CZ + 5.5, rotY: Math.PI });
  }

  /** Cycle the three garden lights in turn: red, amber, green. */
  private updateGardenLights() {
    const lit = [0xff3333, 0xffb020, 0x33cc66];
    for (let i = 0; i < 3; i++) {
      const state = ((this.game.time + i * 2) % 6) < 2 ? 0 : ((this.game.time + i * 2) % 6) < 3.5 ? 1 : 2;
      if (state === this.lensState[i]) continue;
      this.lensState[i] = state;
      for (let k = 0; k < 3; k++) this.lensMats[i][k].color.setHex(k === state ? lit[k] : 0x222222);
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private inHours(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= 8 && h < 18;
  }

  private current(): Junction | null {
    for (const j of this.junctions) if (!j.cleared) return j;
    return null;
  }

  busy(): boolean { return this.active; }

  private start() {
    if (this.active || this.disposed) return;
    if (!this.inHours()) { this.game.hud.toast('JAM SHIFT', 'Cones run 08:00-18:00'); return; }
    for (const j of this.junctions) { j.cleared = false; j.startedAt = 0; for (const l of j.lanes) { l.blocked = true; l.coned = false; } }
    this.active = true; this.timeLeft = RUN_LEN; this.gridlock = 0; this.clearedCount = 0; this.acc = 0;
    this.clearCars();
    this.syncCones();
    const cur = this.current();
    if (cur) { cur.startedAt = this.game.time; this.spawnCars(cur); }
    this.game.bus.emit('mission', { kind: 'start', id: 'traffic-jam-juggler', text: 'Unjam 5 junctions with cones' });
    this.game.hud.toast('JAM SHIFT', 'Place cones to reroute the jam');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.4 });
  }

  stop() {
    if (!this.active) return;
    this.active = false;
    this.clearCars();
    this.syncCones();
    this.setHud('');
    this.game.bus.emit('mission', { kind: 'abandon', id: 'traffic-jam-juggler' });
  }

  private endRun(ok: boolean) {
    this.active = false;
    this.clearCars();
    this.syncCones();
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'traffic jam gig' });
      this.game.hud.toast('ALL CLEAR', `Gig banked: +${PAY.gig} dollars`);
      this.game.bus.emit('mission', { kind: 'pass', id: 'traffic-jam-juggler' });
    } else {
      this.game.hud.toast('GRIDLOCK', 'The jam won this time');
      this.game.bus.emit('mission', { kind: 'fail', id: 'traffic-jam-juggler' });
    }
    this.setHud('');
  }

  private spawnCars(j: Junction) {
    this.clearCars();
    const kinds = ['sedan', 'hatchback-sports', 'van', 'taxi'];
    for (let i = 0; i < j.lanes.length; i++) {
      const lane = j.lanes[i];
      const dir = i === 0 ? 1 : -1;
      const [cx, cz] = lanePos(j, lane.offset, 0);
      const yaw = j.axis === 0 ? (dir > 0 ? Math.PI / 2 : -Math.PI / 2) : (dir > 0 ? 0 : Math.PI);
      let v: Vehicle | null = null;
      if (typeof this.game.spawnVehicle === 'function') {
        try { v = this.game.spawnVehicle(kinds[i % kinds.length], new THREE.Vector3(cx, 0.9, cz), yaw, i === 0 ? 0x2a6fd8 : 0xd83a2a); } catch { v = null; }
      }
      if (v) {
        v.input.handbrake = true; v.input.throttle = 0; v.input.steer = 0;
        this.cars.push({ vehicle: v, mesh: null, axis: j.axis, offset: lane.offset, dir, x: cx, z: cz, released: false, gone: false });
      } else {
        const mesh = this.makeFallbackCar(i === 0 ? 0x2a6fd8 : 0xd83a2a);
        mesh.position.set(cx, 0.45, cz); mesh.rotation.y = yaw;
        this.group.add(mesh);
        this.cars.push({ vehicle: null, mesh, axis: j.axis, offset: lane.offset, dir, x: cx, z: cz, released: false, gone: false });
      }
    }
  }

  private makeFallbackCar(color: number): THREE.Group {
    const g = new THREE.Group();
    const body = new THREE.Mesh(new THREE.BoxGeometry(1.8, 0.55, 4.2), mats.std({ color, roughness: 0.5 }));
    body.position.y = 0.55; body.castShadow = false;
    const cabin = new THREE.Mesh(new THREE.BoxGeometry(1.6, 0.5, 2.1), mats.std({ color: 0x222831, roughness: 0.3 }));
    cabin.position.set(0, 1.05, -0.2); cabin.castShadow = false;
    const wg = new THREE.BoxGeometry(0.35, 0.35, 0.35);
    this.fallbackGeos.push(wg, body.geometry, cabin.geometry);
    for (const [wx, wz] of [[-0.85, 1.4], [0.85, 1.4], [-0.85, -1.4], [0.85, -1.4]] as const) {
      const w = new THREE.Mesh(wg, mats.std({ color: 0x111111, roughness: 0.9 }));
      w.position.set(wx, 0.18, wz); g.add(w);
    }
    g.add(body, cabin);
    return g;
  }

  private clearCars() {
    for (const c of this.cars) {
      if (c.vehicle && !c.vehicle.destroyed && this.game.player?.vehicle !== c.vehicle) { try { this.game.removeVehicle(c.vehicle); } catch { /* already gone */ } }
      if (c.mesh) { this.group.remove(c.mesh); }
    }
    this.cars.length = 0;
  }

  private syncCones() {
    let idx = 0;
    for (const j of this.junctions) for (const l of j.lanes) {
      if (l.coned && idx < 10) {
        _m.makeTranslation(l.sx, 0.35, l.sz);
        this.cones.setMatrixAt(idx, _m);
        this.cones.setColorAt(idx, _c.setHex(0xff6a1c));
        idx++;
      }
    }
    this.cones.count = idx;
  }

  private placeCone(j: Junction, lane: Lane) {
    if (!this.active || !lane.blocked || lane.coned) return;
    lane.coned = true; lane.blocked = false;
    for (const c of this.cars) {
      if (!c.released && c.offset === lane.offset) {
        c.released = true;
        if (c.vehicle) { c.vehicle.input.handbrake = false; c.vehicle.input.throttle = 0.65; }
      }
    }
    this.syncCones();
    this.game.hud.toast('CONE SET', 'Lane rerouted one over');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.45 });
    if (!j.lanes.some((l) => l.blocked)) {
      const dt = this.game.time - j.startedAt;
      j.cleared = true; this.clearedCount++;
      this.gridlock = Math.max(0, this.gridlock - 30);
      if (dt < CLEAR_S) {
        this.game.bus.emit('cash', { amount: PAY.job, reason: 'junction cleared fast' });
        this.game.hud.toast('JUNCTION CLEAR', `Under 30 s: +${PAY.job} dollars`);
      } else {
        this.game.hud.toast('JUNCTION CLEAR', `${Math.round(dt)} s - next jam`);
      }
      if (this.clearedCount >= 5) { this.endRun(true); return; }
      const next = this.current();
      if (next) { next.startedAt = this.game.time; this.spawnCars(next); }
    }
  }

  private jamCheck() {
    if (!this.active) return;
    const cur = this.current();
    if (!cur) return;
    const blocked = cur.lanes.filter((l) => l.blocked).length;
    if (blocked >= 2) this.gridlock += 12;
    else if (blocked === 1) this.gridlock += 5;
    if (this.gridlock >= 100) {
      this.gridlock = 35;
      this.timeLeft -= 10;
      this.game.hud.toast('GRIDLOCK', 'Two lanes blocked each other: -10 s');
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/click_001.ogg', { volume: 0.4 });
      if (this.timeLeft <= 0) this.endRun(false);
    }
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) return;
    if (dx * dx + dz * dz < 120 * 120) this.updateGardenLights();
    const d = Math.min(dt, 0.05);
    const p = this.game.player.position;

    if (!this.active && !this.game.dead && !this.game.player.vehicle && this.inHours()
      && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 36) {
      (this.game as any).interact?.offer({
        id: 'traffic-jam-start', x: CX, y: 1, z: CZ, r: 6, priority: 3,
        label: `Start jam shift - ${PAY.gig} dollars gig`,
        act: () => this.start(),
      });
      this.setHud('JAM SHIFT 08:00-18:00 - cones clear the jam');
      return;
    }
    if (!this.active) { if (this.lastHud) this.setHud(''); return; }

    this.timeLeft -= d;
    if (this.timeLeft <= 0) { this.endRun(false); return; }

    this.acc += d;
    if (this.acc >= 1) { this.acc = 0; this.jamCheck(); }

    const cur = this.current();
    if (cur) {
      this.blip.x = cur.x; this.blip.z = cur.z;
      this.game.frameBlips.push(this.blip);
      for (const lane of cur.lanes) {
        if (lane.blocked && !lane.coned && !this.game.dead && !this.game.player.vehicle
          && (p.x - lane.sx) ** 2 + (p.z - lane.sz) ** 2 < 25) {
          (this.game as any).interact?.offer({
            id: `traffic-jam-cone-${cur.x}-${cur.z}-${lane.offset}`, x: lane.sx, y: 1, z: lane.sz, r: 5, priority: 4,
            label: `Place cone - reroute lane ${lane.offset < 0 ? 'left' : 'right'}`,
            act: () => this.placeCone(cur, lane),
          });
        }
      }
      this.setHud(`JAM ${this.clearedCount}/5 - ${Math.ceil(this.timeLeft)}s left - GRIDLOCK ${Math.round(this.gridlock)}%`);
    }

    for (const c of this.cars) {
      if (!c.released || c.gone) continue;
      if (c.vehicle) {
        const pos = c.vehicle.position;
        if (Math.abs(pos.x - (cur?.x ?? CX)) + Math.abs(pos.z - (cur?.z ?? CZ)) > 60) {
          c.gone = true;
          if (!c.vehicle.destroyed && this.game.player?.vehicle !== c.vehicle) { try { this.game.removeVehicle(c.vehicle); } catch { /* gone */ } }
          c.vehicle = null;
        }
      } else if (c.mesh) {
        if (c.axis === 0) c.x += c.dir * 6 * d; else c.z += c.dir * 6 * d;
        c.mesh.position.set(c.x, 0.45, c.z);
        if (Math.abs(c.x - (cur?.x ?? CX)) + Math.abs(c.z - (cur?.z ?? CZ)) > 45) { c.gone = true; this.group.remove(c.mesh); c.mesh = null; }
      }
    }
  }

  debug() {
    const cur = this.current();
    return { active: this.active, visible: this.group.visible, cleared: this.clearedCount, gridlock: Math.round(this.gridlock), timeLeft: Math.max(0, Math.ceil(this.timeLeft)), junction: cur ? { x: cur.x, z: cur.z } : null, cars: this.cars.length };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.clearCars();
    this.hud?.remove();
    this.cones.dispose();
    this.hubRing?.remove();
    this.game.gfx.scene.remove(this.group);
    for (const g of this.gardenGeos) g.dispose();
    for (const arr of this.lensMats) for (const m of arr) m.dispose();
    for (const g of this.fallbackGeos) g.dispose();
    delete (this.game as any).trafficJamJuggler;
  }
}

import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { VEHICLE_SPECS } from '../entities/Vehicle';

const CX = 260, CZ = 396, NEAR = 300;
const RUN_S = 240, SWAP_R = 7, CHECK_R = 14, LEAVE_R = 25;
const HUB = { x: 260, z: 421 };
const ROAD_Z = 410, DONOR_Z = 418;
const STOPS = [
  { x: 231 }, { x: 260 }, { x: 289 }, { x: 318 },
];
const PLATES = [
  { name: 'SOLAR 441', hex: 0xffc81a },
  { name: 'JADE 209', hex: 0x22c55e },
  { name: 'COBALT 77', hex: 0x2470d8 },
  { name: 'GHOST 13', hex: 0xe8e8e8 },
];
const PLATE_PERIOD = 10, PLATE_RED = 4;

const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _c = new THREE.Color();
const _pos = new THREE.Vector3();
const _fwd = new THREE.Vector3();
const _scale = new THREE.Vector3(1, 1, 1);

const tint = (g: THREE.BufferGeometry, hex: number) => {
  const c = new THREE.Color(hex);
  const n = g.attributes.position.count;
  const arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return g;
};
const box = (w: number, h: number, d: number, x: number, y: number, z: number, hex: number) => {
  const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
  g.translate(x, y, z);
  return tint(g, hex);
};
const isRedAt = (i: number, t: number) => (((t + i * 2.5) % PLATE_PERIOD) + PLATE_PERIOD) % PLATE_PERIOD < PLATE_RED;

export class HotSwap implements System {
  static anchor = { x: CX, z: CZ, r: 140 };
  private group = new THREE.Group();
  private ring!: InstHandle;
  private plates!: InstBatch;
  private lampMats: THREE.MeshStandardMaterial[] = [];
  private lampGeos: THREE.BufferGeometry[] = [];
  private structGeo: THREE.BufferGeometry | null = null;
  private structMesh: THREE.Mesh | null = null;
  private lampMeshes: THREE.Mesh[] = [];
  private blip: Blip = { x: STOPS[0].x, z: ROAD_Z, color: '#ff5533', size: 10 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private idx = 0;
  private timeLeft = 0;
  private swaps = 0;
  private checks = 0;
  private clean = true;
  private checked: boolean[] = [false, false, false, false];
  private playerPlate = -1;
  private donorPlate: number[] = [0, 1, 2, 3];
  private cars: unknown[] = [];
  private loanCar: unknown = null;
  private acc = 0;
  private lastPlatePos = new THREE.Vector3(1e9, 0, 0);
  private cleanRuns = 0;
  private cooldown = 0;

  private load() { try { this.cleanRuns = Number(JSON.parse(localStorage.getItem('havocbay-hotswap') ?? '{}').cleanRuns) || 0; } catch { /* first run */ } }
  private save() { try { localStorage.setItem('havocbay-hotswap', JSON.stringify({ cleanRuns: this.cleanRuns })); } catch { /* private */ } }

  constructor(private game: Game) {
    (game as any).hotSwap = this;
    this.load();
    this.group.name = 'hot-swap';
    this.game.gfx.scene.add(this.group);
    this.build();
    this.ring = inst.add('ring', { x: HUB.x, y: 0.05, z: HUB.z, scale: 3, color: 0xffd23f, owner: this.group });
    this.ring.setVisible(false);
    this.plates = inst.batch('box', 5, { owner: this.group, base: new THREE.Matrix4().makeScale(0.9, 0.32, 0.06) });
    this.plates.visible = false;
    this.syncDonorPlates();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    const phone = (game as any).phone;
    if (phone && typeof phone.registerApp === 'function') phone.registerApp({
      key: 'hotswap', name: 'PLATES', glyph: 'P', bg: '#d81f3a',
      rows: () => [
        { t: 'Hot Swap', s: this.active ? `Stop ${this.idx + 1}/4 - ${Math.ceil(this.timeLeft)}s left` : 'Open 12:00-20:00 - 4 red lights', c: '#ffd23f' },
        { t: 'Start a run', s: `4 clean swaps - ${PAY.gig} dollars gig`, act: () => this.start() },
      ],
    });
  }

  private hoursOpen() { const h = this.game.gfx.timeOfDay; return h >= 12 && h < 20; }

  private build() {
    const parts: THREE.BufferGeometry[] = [];
    for (const s of STOPS) {
      parts.push(box(0.3, 4.6, 0.3, s.x, 2.3, ROAD_Z - 4.5, 0x3a4048));
      parts.push(box(0.3, 4.6, 0.3, s.x + 2.6, 2.3, ROAD_Z - 4.5, 0x3a4048));
      parts.push(box(3.1, 0.35, 0.35, s.x + 1.3, 4.4, ROAD_Z - 4.5, 0x55606c));
      parts.push(box(0.7, 0.7, 0.7, s.x + 1.3, 3.8, ROAD_Z - 4.35, 0x111418));
      parts.push(box(0.5, 0.5, 0.5, s.x - 1.2, 0.25, ROAD_Z + 3.2, 0xdadada));
      parts.push(box(0.5, 0.5, 0.5, s.x + 1.2, 0.25, ROAD_Z + 3.2, 0xdadada));
      parts.push(box(0.5, 0.5, 0.5, s.x - 1.2, 0.25, DONOR_Z + 3.2, 0xdadada));
      parts.push(box(0.5, 0.5, 0.5, s.x + 1.2, 0.25, DONOR_Z + 3.2, 0xdadada));
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((p) => p.dispose());
    if (geo) {
      this.structGeo = geo;
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.7, metalness: 0.3 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      // S2932: the gantries stand over the driving lanes of street z=410,
      // so they (and their lamps) show only while a run is on.
      mesh.visible = false;
      this.structMesh = mesh;
      this.group.add(mesh);
    }
    for (let i = 0; i < STOPS.length; i++) {
      const mat = mats.unique({ color: 0x22ff66, emissive: 0x22ff66, emissiveIntensity: 1.2, roughness: 0.4 });
      this.lampMats.push(mat);
      const g = new THREE.BoxGeometry(0.55, 0.55, 0.12);
      this.lampGeos.push(g);
      const lamp = new THREE.Mesh(g, mat);
      lamp.position.set(STOPS[i].x + 1.3, 3.8, ROAD_Z - 4.28);
      lamp.castShadow = false;
      lamp.userData.hero = true;
      lamp.visible = false;
      this.lampMeshes.push(lamp);
      this.group.add(lamp);
    }
    props.add(this.group, 'stall', { x: HUB.x - 4, z: HUB.z, rotY: Math.PI / 2, text: 'PLATES', color: 0xd81f3a });
    props.add(this.group, 'sign', { x: HUB.x + 4, z: HUB.z, rotY: Math.PI, text: 'PLATES\nRED LIGHT', color: 0xffd23f });
    props.add(this.group, 'lamp', { x: HUB.x, z: HUB.z - 3, color: 0xffd98a });
    props.add(this.group, 'cones', { x: HUB.x + 2, z: HUB.z + 3, rotY: Math.PI / 2, color: 0xff5533 });
    props.add(this.group, 'neon', { x: HUB.x - 4, y: 4.2, z: HUB.z + 1.2, text: 'PLATES', color: 0xff3355 });
    props.add(this.group, 'crates', { x: HUB.x + 7, z: HUB.z + 1, rotY: -0.4, color: 0xd81f3a });
    this.refreshLamps(this.game.time ?? 0);
  }

  private refreshLamps(t: number) {
    for (let i = 0; i < this.lampMats.length; i++) {
      const red = isRedAt(i, t);
      this.lampMats[i].color.setHex(red ? 0xff2211 : 0x22ff66);
      this.lampMats[i].emissive.setHex(red ? 0xff2211 : 0x22ff66);
    }
  }

  private syncDonorPlates() {
    for (let i = 0; i < STOPS.length; i++) {
      _m.makeTranslation(STOPS[i].x + 2.4, 0.85, DONOR_Z + 1.4);
      this.plates.setMatrixAt(i, _m);
      this.plates.setColorAt(i, _c.setHex(PLATES[this.donorPlate[i]].hex));
    }
  }

  private spawnCar(kind: string, x: number, z: number, yaw: number, color: number): unknown {
    try {
      const v = this.game.spawnVehicle(kind, new THREE.Vector3(x, 0.9, z), yaw, color);
      const inp = (v as any).input;
      if (inp) inp.handbrake = true;
      return v;
    } catch { return null; }
  }

  private start() {
    if (this.active || !this.hoursOpen() || this.game.dead) return;
    this.active = true; this.idx = 0; this.timeLeft = RUN_S; this.swaps = 0; this.checks = 0;
    this.clean = true; this.checked = [false, false, false, false];
    this.playerPlate = -1; this.donorPlate = [0, 1, 2, 3];
    this.syncDonorPlates();
    this.plates.visible = true;
    if (this.structMesh) this.structMesh.visible = true;
    for (const l of this.lampMeshes) l.visible = true;
    if (!this.game.player.vehicle) {
      const kind = 'sedan' in VEHICLE_SPECS ? 'sedan' : 'sports' in VEHICLE_SPECS ? 'sports' : 'van';
      const v = this.spawnCar(kind, HUB.x, HUB.z - 6, 0, 0xffd23f);
      if (v) { this.loanCar = v; this.game.hud.toast('LOAN SEDAN', 'Grab the yellow sedan, drive to the first red light'); }
    }
    const kinds = ['sedan', 'sports', 'van', 'sedan'];
    this.cars = [];
    for (let i = 0; i < STOPS.length; i++) {
      const v = this.spawnCar(kinds[i] in VEHICLE_SPECS ? kinds[i] : 'sedan', STOPS[i].x, DONOR_Z, Math.PI / 2, [0x2a6fd8, 0x22a35c, 0xd8a020, 0x8a4fd8][i]);
      if (v) this.cars.push(v);
    }
    this.game.bus.emit('mission', { kind: 'start', id: 'hot-swap', text: 'Swap plates at 4 red lights' });
    this.game.hud.toast('HOT SWAP', `4 red lights - ${RUN_S / 60} minutes - clean gig ${PAY.gig} dollars`);
  }

  private doSwap() {
    if (!this.active || this.idx >= STOPS.length) return;
    const s = STOPS[this.idx];
    const d = this.donorPlate[this.idx];
    const old = this.playerPlate;
    this.donorPlate[this.idx] = old;
    this.playerPlate = d;
    this.swaps++;
    this.plates.setColorAt(this.idx, _c.setHex(old >= 0 ? PLATES[old].hex : 0xf0f0f0));
    this.game.bus.emit('cash', { amount: PAY.job, reason: 'plate swap' });
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(s.x, 1, DONOR_Z) });
    this.game.hud.toast('PLATE SWAPPED', `${PLATES[d].name} on your car - +${PAY.job} dollars - donor now carries yours`);
    this.idx++;
    if (this.idx >= STOPS.length) this.finish(true, `All 4 swapped - ${this.clean ? `clean gig banked ${PAY.gig} dollars` : 'gig missed, checks on your record'}`);
  }

  private plateCheck() {
    if (!this.active || this.idx >= STOPS.length || this.checked[this.idx]) return;
    this.checked[this.idx] = true;
    this.checks++; this.clean = false;
    this.timeLeft = Math.max(0, this.timeLeft - 10);
    try { this.game.wanted?.addHeat(25); } catch { /* wanted not ready */ }
    this.game.hud.toast('PLATE CHECK', 'Cop checked your plate - +25 heat, -10 seconds');
  }

  private finish(ok: boolean, why: string) {
    if (!this.active) return;
    this.active = false; this.setHud(''); this.ring.setVisible(false); this.plates.visible = false;
    if (this.structMesh) this.structMesh.visible = false;
    for (const l of this.lampMeshes) l.visible = false;
    this.game.bus.emit('mission', { kind: ok ? 'pass' : 'fail', id: 'hot-swap' });
    this.game.hud.toast(ok ? 'HOT SWAP DONE' : 'HOT SWAP FAILED', why);
    if (ok && this.clean) {
      this.cleanRuns++; this.save();
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'hot swap clean gig' });
    }
    this.clearCars();
  }

  private clearCars() {
    for (const c of this.cars) {
      if (c && (c as any).destroyed !== true && this.game.player.vehicle !== c) {
        try { this.game.removeVehicle(c as any); } catch { /* already gone */ }
      }
    }
    this.cars = [];
    if (this.loanCar && (this.loanCar as any).destroyed !== true && this.game.player.vehicle !== this.loanCar) {
      try { this.game.removeVehicle(this.loanCar as any); } catch { /* already gone */ }
    }
    this.loanCar = null;
  }

  busy() { return this.active; }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const camFar = Math.hypot(cam.x - CX, cam.z - CZ) > NEAR;
    this.group.visible = !camFar || this.active;
    if (camFar && !this.active) { this.setHud(''); return; }
    if (this.cooldown > 0) this.cooldown -= dt;
    const t = this.game.time ?? 0;
    this.acc += dt;
    if (this.acc >= 1) {
      this.acc = 0;
      this.refreshLamps(t);
      if (this.active) this.tickChecks();
    }
    const p = this.game.player.position;
    const inCar = !!this.game.player.vehicle;
    const carPos = inCar ? this.game.player.vehicle!.position : p;

    if (this.active) {
      this.timeLeft -= dt;
      if (this.timeLeft <= 0) { this.finish(false, 'Out of time - the paperwork caught up'); return; }
      if (this.idx >= STOPS.length) { this.finish(true, 'All 4 swapped'); return; }
      const s = STOPS[this.idx];
      this.blip.x = s.x; this.blip.z = ROAD_Z;
      this.game.frameBlips.push(this.blip);
      this.ring.set(s.x, 0.05, DONOR_Z, 3.2);
      this.ring.setColor(isRedAt(this.idx, t) ? 0xff2211 : 0x22ff66);
      this.ring.setVisible(true);
      const red = isRedAt(this.idx, t);
      const plateName = this.playerPlate >= 0 ? PLATES[this.playerPlate].name : 'YOURS 666';
      this.setHud(`HOT SWAP ${this.idx + 1}/4 - ${Math.ceil(this.timeLeft)}s - light ${red ? 'RED - swap now' : 'GREEN - wait'} - plate ${plateName}${this.clean ? '' : ' - CHECKED'}`);
      if (inCar && red && Math.hypot(carPos.x - s.x, carPos.z - DONOR_Z) < SWAP_R) {
        (this.game as any).interact?.offer({
          id: `hotswap-swap-${this.idx}`, x: s.x, y: 1, z: DONOR_Z, r: SWAP_R, priority: 8, vehicleOk: true, hold: 1.2,
          label: `Hold to swap plates - take ${PLATES[this.donorPlate[this.idx]].name}`,
          act: () => this.doSwap(),
        });
      } else if (!inCar && Math.hypot(p.x - s.x, p.z - DONOR_Z) < SWAP_R) {
        this.setHud(`HOT SWAP ${this.idx + 1}/4 - get in a car to swap`);
      }
      this.syncPlayerPlate();
      return;
    }

    this.ring.setVisible(false);
    if (!this.hoursOpen()) {
      if (Math.hypot(p.x - HUB.x, p.z - HUB.z) < 24) this.setHud(`HOT SWAP - 12:00-20:00 - clean gigs: ${this.cleanRuns}`);
      else this.setHud('');
      return;
    }
    if (Math.hypot(p.x - HUB.x, p.z - HUB.z) < 12 && this.cooldown <= 0) {
      (this.game as any).interact?.offer({
        id: 'hotswap-start', x: HUB.x, y: 1, z: HUB.z, r: 12, priority: 5, vehicleOk: true,
        label: `Start Hot Swap - 4 red lights - clean gig ${PAY.gig} dollars`,
        act: () => this.start(),
      });
      this.setHud(`HOT SWAP - 4 red lights - clean gig ${PAY.gig} dollars - clean gigs: ${this.cleanRuns}`);
    } else this.setHud('');
  }

  private tickChecks() {
    const v = this.game.player.vehicle;
    if (!v || this.idx >= STOPS.length) return;
    const s = STOPS[this.idx];
    const d = Math.hypot(v.position.x - s.x, v.position.z - ROAD_Z);
    if (d > LEAVE_R) this.checked[this.idx] = false;
    else if (d < CHECK_R && !isRedAt(this.idx, this.game.time ?? 0) && this.swaps === this.idx) this.plateCheck();
  }

  private syncPlayerPlate() {
    const v = this.game.player.vehicle;
    if (!v) return;
    _pos.copy(v.position);
    if (_pos.distanceToSquared(this.lastPlatePos) < 0.01) return;
    this.lastPlatePos.copy(_pos);
    v.forward(_fwd);
    _m.compose(_pos.addScaledVector(_fwd, 2.1).setY(0.85), _q.copy(v.quaternion), _scale);
    this.plates.setMatrixAt(4, _m);
    this.plates.setColorAt(4, _c.setHex(this.playerPlate >= 0 ? PLATES[this.playerPlate].hex : 0xf0f0f0));
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  debug() { return { active: this.active, visible: this.group.visible, idx: this.idx, swaps: this.swaps, checks: this.checks, timeLeft: Math.round(this.timeLeft), cleanRuns: this.cleanRuns }; }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.clearCars();
    this.ring.remove();
    this.plates.dispose();
    for (const m of this.lampMats) m.dispose();
    for (const g of this.lampGeos) g.dispose();
    if (this.structGeo) this.structGeo.dispose();
    this.game.gfx.scene.remove(this.group);
    this.hud?.remove();
    delete (this.game as any).hotSwap;
  }
}

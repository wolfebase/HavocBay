import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { PAY } from './Bank';

const CX = 123, CZ = 82;
const LANE_Z = 82;
const KERB_Z = 71.5; // 10.5 m off the z=82 road (kerb lines / start ring)
const PAV_Z = 70; // 12 m off: sign posts, cones and the parked display pair
const NEAR = 120;
const TIME_LIMIT = 180;
const CAR_LEN = 4.2;
// Every bay >= 11 m off every road centre line (x = 82 / 164 / 246).
const BAY_X = [95, 119, 143, 177, 201];
const _m = new THREE.Matrix4();

interface Bay { x: number; done: boolean; }

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex), n = g.attributes.position.count, arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return g;
}
function box(parts: THREE.BufferGeometry[], x: number, y: number, z: number, sx: number, sy: number, sz: number, hex: number) {
  const g = new THREE.BoxGeometry(sx, sy, sz).toNonIndexed();
  g.translate(x, y, z); tint(g, hex); parts.push(g);
}

export class ParallelSqueeze implements System {
  static anchor = { x: CX, z: CZ, r: 140 };
  private group = new THREE.Group();
  private geos: THREE.BufferGeometry[] = [];
  private vcMat!: THREE.Material;
  private cones: InstHandle[] = [];
  private displayMesh: THREE.Mesh | null = null;
  private bayRings!: InstBatch;
  private startRing!: InstHandle;
  private gapTrail!: InstHandle;
  private gapLead!: InstHandle;
  private blip: Blip = { x: BAY_X[0], z: CZ, color: '#ffd23f', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private fallback = false;
  private bays: Bay[] = BAY_X.map((x) => ({ x, done: false }));
  private bayIdx = 0;
  private timeLeft = TIME_LIMIT;
  private phase = 0;
  private checkAcc = 0;
  private scrapeCd = 0;
  private gigPaid = false;
  private vehicles: (Vehicle | null)[] = [null, null]; // [trail, lead]
  private meshCars: THREE.Mesh[] = [];
  private carGeos = new Map<number, THREE.BufferGeometry>();
  private displayPhase = 0;

  constructor(private game: Game) {
    (game as any).parallelSqueeze = this;
    this.group.name = 'parallel-squeeze';
    game.gfx.scene.add(this.group);
    this.vcMat = mats.std({ color: 0xffffff, vertexColors: true, roughness: 0.8 });
    this.buildStatic();
    this.buildDisplayPair();
    this.startRing = inst.add('ring', { x: CX, y: 0.06, z: KERB_Z, scale: 3.2, color: 0xffd23f, owner: this.group });
    this.gapTrail = inst.add('disc', { x: CX, y: 0.05, z: LANE_Z, scale: 1.6, color: 0x3cdc5a, owner: this.group, visible: false });
    this.gapLead = inst.add('disc', { x: CX + 6, y: 0.05, z: LANE_Z, scale: 1.6, color: 0x3cdc5a, owner: this.group, visible: false });
    this.bayRings = inst.batch('ring', BAY_X.length, { owner: this.group, base: new THREE.Matrix4().makeScale(2.4, 2.4, 2.4), color: 0xffd23f });
    for (let i = 0; i < BAY_X.length; i++) {
      _m.makeTranslation(BAY_X[i], 0.06, KERB_Z);
      this.bayRings.setMatrixAt(i, _m);
    }
    this.bayRings.visible = false;
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.end(false, 'WRECKED - squeeze over'); });
  }

  private hoursOpen() { const h = this.game.gfx.timeOfDay; return h >= 8 && h < 20; }

  private buildStatic() {
    const parts: THREE.BufferGeometry[] = [];
    // Kerb strip in two segments that stop 11 m short of the x=82 and x=164 avenues,
    // bay lines (flat paint), and sign posts on the pavement at PAV_Z, at each bay.
    box(parts, 123, 0.15, KERB_Z - 0.4, 60, 0.3, 0.8, 0x9aa0a8); // 93..153
    box(parts, 205, 0.15, KERB_Z - 0.4, 60, 0.3, 0.8, 0x9aa0a8); // 175..235
    for (const x of BAY_X) {
      box(parts, x - 3.4, 0.03, KERB_Z + 0.8, 0.18, 0.06, 3.2, 0xffffff);
      box(parts, x + 3.4, 0.03, KERB_Z + 0.8, 0.18, 0.06, 3.2, 0xffffff);
      box(parts, x, 0.03, KERB_Z + 0.8, 6.8, 0.06, 0.18, 0xffffff);
    }
    for (const x of BAY_X) {
      box(parts, x, 1.1, PAV_Z, 0.22, 2.2, 0.22, 0x33333a);
      box(parts, x, 2.35, PAV_Z, 1.7, 0.55, 0.15, 0x1d2733);
      box(parts, x, 2.35, PAV_Z, 1.1, 0.35, 0.17, 0xffd23f);
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.geos.push(geo);
    const mesh = new THREE.Mesh(geo, this.vcMat);
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
    // Cones: one SharedInst entry each, on the pavement at PAV_Z (12 m off the road).
    for (const cx of BAY_X) {
      this.cones.push(inst.add('cone', { x: cx, y: 0, z: PAV_Z, sx: 0.35, sy: 0.7, sz: 0.35, color: 0xff6a1a, owner: this.group }));
    }
    // Glowing parts: at most one more merged mesh (single lamp sphere here).
    const lampGeo = mergeGeometries([new THREE.SphereGeometry(0.35, 10, 8).toNonIndexed()], false);
    if (lampGeo) {
      this.geos.push(lampGeo);
      const lamp = new THREE.Mesh(lampGeo, mats.std({ color: 0xfff2b0, emissive: 0xffd23f, emissiveIntensity: 1.4, roughness: 0.4 }));
      lamp.position.set(CX, 3.0, PAV_Z);
      lamp.castShadow = false;
      this.group.add(lamp);
    }
  }

  private addCar(parts: THREE.BufferGeometry[], zOff: number, color: number) {
    const add = (x: number, y: number, z: number, sx: number, sy: number, sz: number, hex: number) => {
      const g = new THREE.BoxGeometry(sx, sy, sz).toNonIndexed();
      g.translate(x, y, z + zOff); tint(g, hex); parts.push(g);
    };
    add(0, 0.6, 0, 1.8, 0.7, CAR_LEN, color);
    add(0, 1.15, -0.2, 1.6, 0.6, 2.0, 0x222831);
    add(0.9, 0.35, 1.7, 0.35, 0.7, 0.35, 0x111111);
    add(-0.9, 0.35, 1.7, 0.35, 0.7, 0.35, 0x111111);
    add(0.9, 0.35, -1.7, 0.35, 0.7, 0.35, 0x111111);
    add(-0.9, 0.35, -1.7, 0.35, 0.7, 0.35, 0x111111);
  }

  private carGeometry(color: number): THREE.BufferGeometry | null {
    const cached = this.carGeos.get(color);
    if (cached) return cached;
    const parts: THREE.BufferGeometry[] = [];
    this.addCar(parts, 0, color);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return null;
    this.carGeos.set(color, geo);
    this.geos.push(geo);
    return geo;
  }

  private carMesh(color: number): THREE.Mesh | null {
    const geo = this.carGeometry(color);
    if (!geo) return null;
    const m = new THREE.Mesh(geo, this.vcMat);
    m.castShadow = false;
    m.rotation.y = Math.PI / 2;
    return m;
  }

  private buildDisplayPair() {
    // Both parked display cars in ONE merged mesh, ONE shared vertex-colour material.
    const parts: THREE.BufferGeometry[] = [];
    this.addCar(parts, 0, 0x2a6fd8);
    this.addCar(parts, 6 + CAR_LEN, 0xd8622a); // nominal 6 m gap, kept rigid while idling
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.geos.push(geo);
    this.displayMesh = new THREE.Mesh(geo, this.vcMat);
    this.displayMesh.castShadow = false;
    this.displayMesh.rotation.y = Math.PI / 2;
    this.group.add(this.displayMesh);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  busy(): boolean { return this.active; }

  start() {
    if (this.active || this.disposed) return;
    if (!this.hoursOpen()) { this.game.hud.toast('SQUEEZE CLOSED', 'Parallel Squeeze runs 08:00-20:00'); return; }
    this.active = true; this.fallback = false; this.bayIdx = 0; this.gigPaid = false;
    this.timeLeft = TIME_LIMIT; this.checkAcc = 0; this.scrapeCd = 0; this.phase = 0;
    for (const b of this.bays) b.done = false;
    this.activateBay();
    this.game.bus.emit('mission', { kind: 'start', id: 'parallel-squeeze', text: 'Parallel Squeeze - thread 5 closing gaps, inch at walking pace' });
    this.game.hud.toast('PARALLEL SQUEEZE', 'Get in a car: slide onto the kerb line, fully between the bumpers, under 12 km/h.');
  }

  stop() { this.end(false, 'SQUEEZE CANCELLED'); }

  private activateBay() {
    this.clearCars();
    this.phase = 0;
    const bay = this.bays[this.bayIdx];
    const kind = 'sedan' in VEHICLE_SPECS ? 'sedan' : 'hatchback' in VEHICLE_SPECS ? 'hatchback' : 'van';
    let ok = false;
    try {
      if (typeof this.game.spawnVehicle === 'function') {
        const trail = this.game.spawnVehicle(kind, new THREE.Vector3(bay.x - 6, 0.9, LANE_Z), Math.PI / 2, 0x2a6fd8);
        const lead = this.game.spawnVehicle(kind, new THREE.Vector3(bay.x + 1, 0.9, LANE_Z), Math.PI / 2, 0xd8622a);
        if (trail && lead) { trail.driver = 'ai'; lead.driver = 'ai'; this.vehicles = [trail, lead]; ok = true; }
      }
    } catch { ok = false; }
    if (!ok) {
      this.clearCars();
      this.fallback = true;
      this.meshCars = [this.carMesh(0x2a6fd8), this.carMesh(0xd8622a)].filter((c): c is THREE.Mesh => !!c);
      for (const c of this.meshCars) this.group.add(c);
    }
  }

  private clearCars() {
    for (const v of this.vehicles) {
      if (!v || v.destroyed) continue;
      if (this.game.player.vehicle === v) continue;
      try { v.input.throttle = 0; v.input.steer = 0; v.input.handbrake = true; v.driver = null; this.game.removeVehicle(v); } catch { /* gone */ }
    }
    this.vehicles = [null, null];
    for (const c of this.meshCars) this.group.remove(c);
    this.meshCars = [];
  }

  private targets(out: { trail: number; lead: number; gap: number }) {
    const bay = this.bays[this.bayIdx];
    const lead = bay.x + Math.sin(this.phase) * 13;
    const gap = 6 + 2.4 * Math.sin(this.phase * 1.7 + 1.3);
    out.lead = lead; out.gap = gap; out.trail = lead - gap - CAR_LEN;
    return out;
  }

  private carX(i: number, fallbackX: number): number {
    const v = this.vehicles[i];
    if (v && !v.destroyed) return v.position.x;
    return this.meshCars[i]?.position.x ?? fallbackX;
  }

  private driveCars(dt: number) {
    const t = this.targets({ trail: 0, lead: 0, gap: 0 });
    if (this.fallback) {
      for (let i = 0; i < 2; i++) {
        const c = this.meshCars[i];
        if (c) c.position.set(i === 0 ? t.trail : t.lead, 0, LANE_Z);
      }
      return;
    }
    for (let i = 0; i < 2; i++) {
      const v = this.vehicles[i];
      if (!v || v.destroyed) continue;
      const want = i === 0 ? t.trail : t.lead;
      const err = want - v.position.x;
      v.input.steer = 0;
      v.input.handbrake = Math.abs(err) < 0.25;
      v.input.throttle = Math.max(-0.7, Math.min(0.7, err * 0.22));
      void dt;
    }
  }

  private onScrape() {
    if (this.scrapeCd > 0) return;
    this.scrapeCd = 2;
    this.timeLeft = Math.max(0, this.timeLeft - 10);
    this.game.hud.toast('SCRAPE!', '10 seconds off - this bay resets, the gap reopens');
    (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/slash_001.ogg', { volume: 0.5, position: new THREE.Vector3(this.bays[this.bayIdx].x, 1, LANE_Z) });
    this.phase = 0;
  }

  private scoreBay() {
    const bay = this.bays[this.bayIdx];
    bay.done = true;
    this.game.bus.emit('cash', { amount: PAY.job, reason: 'parallel squeeze bay' });
    this.game.hud.toast(`BAY ${this.bayIdx + 1}/5 SQUEEZED`, `+${PAY.job} dollars - clean thread, both wheels on the kerb`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(bay.x, 1, KERB_Z) });
    const doneCount = this.bays.filter((b) => b.done).length;
    if (doneCount >= 5 && !this.gigPaid) {
      this.gigPaid = true;
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'parallel squeeze gig' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'parallel-squeeze' });
      this.game.hud.toast('GIG COMPLETE', `All 5 bays squeezed - bonus +${PAY.gig} dollars`);
      this.end(true, `Five clean squeezes - gig paid +${PAY.gig} dollars`);
      return;
    }
    if (this.bayIdx + 1 < this.bays.length) { this.bayIdx++; this.activateBay(); }
  }

  private end(ok: boolean, why = '') {
    if (!this.active) return;
    this.active = false;
    this.clearCars();
    this.gapTrail.setVisible(false); this.gapLead.setVisible(false);
    this.bayRings.visible = false; this.startRing.setVisible(false);
    if (this.displayMesh) this.displayMesh.visible = true;
    if (why) this.game.hud.toast(ok ? 'SQUEEZE DONE' : 'SQUEEZE OVER', why);
    if (!ok) this.game.bus.emit('mission', { kind: 'fail', id: 'parallel-squeeze' });
    this.setHud('');
  }

  private gapCheck() {
    const bay = this.bays[this.bayIdx];
    const t = this.targets({ trail: 0, lead: 0, gap: 0 });
    const trailX = this.carX(0, t.trail), leadX = this.carX(1, t.lead);
    const px = this.game.player.position;
    const pv = this.game.player.vehicle;
    const vx = pv ? pv.position.x : px.x;
    const vz = pv ? pv.position.z : px.z;
    // Scrape: player in the lane band overlapping a traffic car.
    if (vz > 76 && (Math.abs(vx - trailX) < CAR_LEN || Math.abs(vx - leadX) < CAR_LEN)) this.onScrape();
    if (!pv || pv.destroyed || bay.done) return;
    const yawOff = Math.abs(Math.atan2(Math.sin(pv.yaw - Math.PI / 2), Math.cos(pv.yaw - Math.PI / 2)));
    const yawOff2 = Math.abs(Math.atan2(Math.sin(pv.yaw + Math.PI / 2), Math.cos(pv.yaw + Math.PI / 2)));
    const aligned = Math.min(yawOff, yawOff2) < 0.3;
    const inGap = vx > trailX + CAR_LEN / 2 + 0.4 && vx < leadX - CAR_LEN / 2 - 0.4;
    const onKerb = Math.abs(vz - KERB_Z) < 1.3;
    const slow = Math.abs(pv.speed) * 3.6 < 12;
    if (inGap && onKerb && aligned && slow && t.gap >= 4.5) this.scoreBay();
  }

  update(dt: number) {
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const near = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { this.setHud(''); return; }
    const p = this.game.player.position;
    const inter = (this.game as any).interact;
    if (!this.active) {
      this.gapTrail.setVisible(false); this.gapLead.setVisible(false);
      this.bayRings.visible = false;
      this.displayPhase += d * 0.45;
      if (this.displayMesh) {
        this.displayMesh.visible = true;
        // Rigid pair parked on the pavement at PAV_Z (12 m off the road), centred on bay 119
        // so its slide (102..129) stays clear of the x=82 and x=164 avenues. Hidden during a run.
        this.displayMesh.position.set(BAY_X[1] + Math.sin(this.displayPhase) * 13 - (6 + CAR_LEN), 0, PAV_Z);
      }
      this.startRing.setVisible(this.hoursOpen());
      if (inter && this.hoursOpen() && !this.game.dead && (p.x - CX) ** 2 + (p.z - KERB_Z) ** 2 < 81) {
        inter.offer({
          id: 'parallel-squeeze-start', x: CX, y: 1, z: KERB_Z, r: 9, priority: 4, vehicleOk: true,
          label: `Parallel Squeeze - 5 bays, ${PAY.job} dollars each, gig ${PAY.gig} dollars`,
          act: () => this.start(),
        });
      }
      this.setHud('');
      return;
    }
    this.timeLeft -= d;
    if (this.timeLeft <= 0) { this.end(false, 'TIME UP - the gaps closed'); return; }
    this.phase += d * 0.45;
    if (this.scrapeCd > 0) this.scrapeCd -= d;
    if (this.displayMesh) this.displayMesh.visible = false;
    this.bayRings.visible = true; this.startRing.setVisible(false);
    this.driveCars(d);
    const t = this.targets({ trail: 0, lead: 0, gap: 0 });
    const trailX = this.carX(0, t.trail), leadX = this.carX(1, t.lead);
    this.gapTrail.setVisible(true); this.gapLead.setVisible(true);
    this.gapTrail.set(trailX + CAR_LEN / 2 + 0.8, 0.05, LANE_Z, 1.6);
    this.gapLead.set(leadX - CAR_LEN / 2 - 0.8, 0.05, LANE_Z, 1.6);
    this.gapTrail.setColor(t.gap >= 4.5 ? 0x3cdc5a : 0xffc833);
    this.gapLead.setColor(t.gap >= 4.5 ? 0x3cdc5a : 0xffc833);
    this.blip.x = this.bays[this.bayIdx].x; this.blip.z = KERB_Z;
    this.game.frameBlips.push(this.blip);
    this.checkAcc += d;
    if (this.checkAcc >= 1) { this.checkAcc = 0; this.gapCheck(); }
    const secs = Math.ceil(this.timeLeft);
    this.setHud(`SQUEEZE BAY ${this.bayIdx + 1}/5 - ${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')} LEFT - GAP ${t.gap.toFixed(1)}m - KERB LINE, UNDER 12 KM/H`);
  }

  debug() {
    const t = this.active ? this.targets({ trail: 0, lead: 0, gap: 0 }) : { gap: 0 };
    return {
      active: this.active,
      visible: this.group.visible,
      bay: this.bayIdx,
      done: this.bays.filter((b) => b.done).length,
      gap: Number(t.gap.toFixed(1)),
      timeLeft: Math.max(0, Math.ceil(this.timeLeft)),
      fallback: this.fallback,
      hoursOpen: this.hoursOpen(),
    };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.clearCars();
    this.game.gfx.scene.remove(this.group);
    for (const g of this.geos) g.dispose();
    for (const h of this.cones) h.remove();
    this.startRing.remove();
    this.gapTrail.remove();
    this.gapLead.remove();
    this.bayRings.dispose();
    this.hud?.remove();
    delete (this.game as any).parallelSqueeze;
  }
}

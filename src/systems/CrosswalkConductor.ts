import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { prop } from '../render/PropInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';

const CX = 328, CZ = 20;          // road centre x, crossing z (road runs along z)
const STALL_X = 317;              // 11 m west of road centre: sidewalk
const NEAR = 300, RUN_LEN = 240, FLOW_MIN = 70;
const _m = new THREE.Matrix4();
const _c = new THREE.Color();

interface Ped { model: CharacterModel; active: boolean; x: number; z: number; dir: number; speed: number; hit: boolean; done: boolean }
interface Car { v: Vehicle; laneX: number; dir: number; passed: boolean }

export class CrosswalkConductor implements System {
  static anchor = { x: STALL_X, z: CZ, r: 140 };
  private group = new THREE.Group();
  private ring!: InstHandle;
  private cones!: InstBatch;
  private peds: Ped[] = [];
  private cars: Car[] = [];
  private disposed = false;
  private running = false;
  private phase: 'ped' | 'car' = 'ped';
  private elapsed = 0; private ticks = 0; private goodTicks = 0;
  private hits = 0; private crossings = 0; private carsPassed = 0;
  private acc = 0; private ambientT = 0; private spawnT = 0; private carT = 0;
  private lastFlow = -1; private lastHud = ''; private hud: HTMLDivElement | null = null;
  private blip: Blip = { x: STALL_X, z: CZ, color: '#ffd23f', size: 9 };
  private geo: THREE.BufferGeometry | null = null;
  private myGeos: THREE.BufferGeometry[] = [];
  private greenMat: THREE.MeshStandardMaterial;
  private redMat: THREE.MeshStandardMaterial;
  private greenBall!: THREE.Mesh; private redBall!: THREE.Mesh;
  private open = false;

  constructor(private game: Game) {
    (game as any).crosswalkConductor = this;
    this.group.name = 'crosswalk-conductor';
    this.game.gfx.scene.add(this.group);
    this.greenMat = mats.unique({ color: 0x0a2a12, emissive: 0x22ff55, emissiveIntensity: 1.2, roughness: 0.4 });
    this.redMat = mats.unique({ color: 0x2a0a0a, emissive: 0xff2222, emissiveIntensity: 0.15, roughness: 0.4 });
    this.build();
    this.ring = inst.add('ring', { x: STALL_X, y: 0.06, z: CZ, scale: 4.5, color: 0x3cdc5a, owner: this.group });
    this.cones = inst.batch(prop('coneUnit'), 8, { owner: this.group, base: new THREE.Matrix4().makeScale(0.28, 0.55, 0.28) });
    const m = new THREE.Matrix4();
    for (let i = 0; i < 8; i++) {
      const side = i < 4 ? STALL_X - 0.8 : CX + 11.8;
      m.makeTranslation(side, 0, CZ - 4.5 + (i % 4) * 3);
      this.cones.setMatrixAt(i, m);
      this.cones.setColorAt(i, _c.setHex(i % 2 ? 0xffcc22 : 0xd8322a));
    }
    this.cones.instanceColor.needsUpdate = true;
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.setPhase('ped', false);
  }

  private build() {
    props.add(this.group, 'stall', { x: STALL_X, z: CZ, rotY: Math.PI / 2, text: 'CROSSWALK', color: 0x2f8f5b });
    props.add(this.group, 'lamp', { x: STALL_X - 1.2, z: CZ - 5.5 });
    props.add(this.group, 'neon', { x: STALL_X - 0.4, y: 4.2, z: CZ, rotY: Math.PI / 2, text: 'CROSS', color: 0x35e0ff });
    props.add(this.group, 'bench', { x: STALL_X - 1, z: CZ + 5, rotY: Math.PI / 2 });
    props.add(this.group, 'crates', { x: STALL_X - 2.2, z: CZ - 3.4, rotY: 0.3 });
    props.add(this.group, 'cart', { x: CX + 11.5, z: CZ + 4.5, rotY: -0.4 });
    // zebra stripes: 7 bars along z, spaced across the road
    const parts: THREE.BufferGeometry[] = [];
    for (let i = 0; i < 7; i++) {
      const g = new THREE.BoxGeometry(0.6, 0.03, 10).toNonIndexed();
      g.translate(CX - 6.9 + i * 2.3, 0.02, CZ);
      parts.push(g);
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      this.geo = geo;
      const mesh = new THREE.Mesh(geo, mats.std({ color: 0xf2f2e8, roughness: 0.9 }));
      mesh.receiveShadow = true; mesh.castShadow = false;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    // two signal posts with green / red lamps
    for (const px of [CX - 11.5, CX + 11.5]) {
      const post = new THREE.Mesh(new THREE.CylinderGeometry(0.07, 0.09, 3.2, 8), mats.std({ color: 0x2a2e33, roughness: 0.5, metalness: 0.6 }));
      this.myGeos.push(post.geometry);
      post.position.set(px, 1.6, CZ - 6.2); post.castShadow = false;
      this.group.add(post);
      const box = new THREE.Mesh(new THREE.BoxGeometry(0.45, 0.95, 0.35), mats.std({ color: 0x14161a, roughness: 0.6 }));
      this.myGeos.push(box.geometry);
      box.position.set(px, 3.1, CZ - 6.2); box.castShadow = false;
      this.group.add(box);
      const isFirst = px < CX;
      const gb = new THREE.Mesh(new THREE.SphereGeometry(0.13, 10, 8), this.greenMat);
      this.myGeos.push(gb.geometry);
      gb.position.set(px, 3.32, CZ - 6.02); this.group.add(gb);
      const rb = new THREE.Mesh(new THREE.SphereGeometry(0.13, 10, 8), this.redMat);
      this.myGeos.push(rb.geometry);
      rb.position.set(px, 2.88, CZ - 6.02); this.group.add(rb);
      if (isFirst) { this.greenBall = gb; this.redBall = rb; }
    }
  }

  busy() { return this.running; }
  debug() {
    return { active: this.running, visible: this.group.visible, phase: this.phase, open: this.open,
      flow: this.ticks ? Math.round((this.goodTicks / this.ticks) * 100) : 100,
      left: this.running ? Math.max(0, Math.round(RUN_LEN - this.elapsed)) : 0,
      hits: this.hits, crossings: this.crossings, carsPassed: this.carsPassed,
      peds: this.peds.filter((p) => p.active).length, cars: this.cars.length };
  }

  start() {
    if (this.running || this.disposed) return;
    if (!this.open) { this.game.hud.toast('CLOSED', 'Crosswalk shift runs 09:00 to 18:00'); return; }
    this.running = true; this.elapsed = 0; this.ticks = 0; this.goodTicks = 0;
    this.hits = 0; this.crossings = 0; this.carsPassed = 0;
    this.setPhase('ped', true);
    this.game.bus.emit('mission', { kind: 'start', id: 'crosswalk-conductor', text: 'Conduct 4 minutes of two-way flow' });
    this.game.hud.toast('CROSSWALK SHIFT', 'Wave green for peds, red for cars - keep flow over 70 percent');
  }

  stop() { if (this.running) this.finish(false); }

  private finish(won: boolean) {
    this.running = false;
    if (won) {
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'crosswalk conductor' });
      this.game.hud.toast('SHIFT COMPLETE', `+${PAY.gig} dollars - flow ${this.debug().flow} percent`);
      this.game.bus.emit('mission', { kind: 'pass', id: 'crosswalk-conductor' });
    } else {
      this.game.hud.toast('SHIFT FAILED', `Flow ${this.debug().flow} percent - needed ${FLOW_MIN} percent`);
      this.game.bus.emit('mission', { kind: 'fail', id: 'crosswalk-conductor' });
    }
    this.setHud('');
  }

  private setPhase(p: 'ped' | 'car', announce: boolean) {
    this.phase = p;
    this.greenMat.emissiveIntensity = p === 'ped' ? 1.4 : 0.1;
    this.redMat.emissiveIntensity = p === 'car' ? 1.4 : 0.1;
    this.ring?.setColor(p === 'ped' ? 0x3cdc5a : 0xff4444);
    if (announce && this.running) {
      this.game.hud.toast(p === 'ped' ? 'GREEN - PEDS CROSS' : 'RED - CARS GO', p === 'ped' ? 'Hold cars at the stop line' : 'Release the cars');
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.35, position: new THREE.Vector3(CX, 1, CZ) });
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private spawnPed() {
    let ped = this.peds.find((p) => !p.active);
    if (!ped) {
      if (this.peds.length >= 10) return;
      const female = this.peds.length % 2 === 1;
      const model = new CharacterModel(MODELS[female ? 'woman' : 'man']);
      model.applyLook(randomLook('casual', female, () => 0.15 + this.peds.length * 0.07));
      model.whenReady.then(() => { try { model.play('idle', 0); } catch { /* not ready */ } }).catch(() => {});
      this.group.add(model.object);
      ped = { model, active: false, x: 0, z: CZ, dir: 1, speed: 1.8, hit: false, done: false };
      this.peds.push(ped);
    }
    ped.active = true; ped.hit = false; ped.done = false;
    ped.dir = Math.random() < 0.5 ? 1 : -1;
    ped.x = ped.dir > 0 ? STALL_X + 0.5 : CX + 11.5;
    ped.z = CZ + (Math.random() - 0.5) * 1.4;
    ped.speed = 1.6 + Math.random() * 0.6;
    ped.model.object.visible = true;
    ped.model.object.position.set(ped.x, 0, ped.z);
    ped.model.object.rotation.y = ped.dir > 0 ? Math.PI / 2 : -Math.PI / 2;
  }

  private spawnCar() {
    if (this.cars.length >= 3) return;
    const kinds = ['sedan', 'hatchback-sports', 'van', 'suv'].filter((k) => k in VEHICLE_SPECS);
    const kind = kinds[Math.floor(Math.random() * kinds.length)] ?? 'sedan';
    const dir = Math.random() < 0.5 ? 1 : -1; // +z on east lane, -z on west lane
    const laneX = dir > 0 ? CX + 2.4 : CX - 2.4;
    const z = CZ - dir * 32;
    let v: Vehicle;
    try { v = this.game.spawnVehicle(kind, new THREE.Vector3(laneX, 0.9, z), dir > 0 ? 0 : Math.PI, [0x2a6fd8, 0xd8322a, 0x3a3a40, 0xd9b24a][this.cars.length]); }
    catch { return; }
    v.driver = 'ai'; v.input.throttle = 0.7; v.input.steer = 0; v.input.handbrake = false;
    (v as any)._noSleep = true;
    this.cars.push({ v, laneX, dir, passed: false });
  }

  private stepPed(p: Ped, dt: number) {
    const inRoad = Math.abs(p.x - CX) < 7.2;
    if (!inRoad && this.phase !== 'ped') { p.model.locomote(0); return; }
    p.x += p.dir * p.speed * dt;
    p.model.object.position.set(p.x, 0, p.z);
    p.model.locomote(p.speed);
    p.model.update(dt);
    if ((p.dir > 0 && p.x > CX + 12.5) || (p.dir < 0 && p.x < STALL_X - 0.5)) {
      p.active = false; p.done = true; p.model.object.visible = false;
      if (this.running) this.crossings++;
    }
  }

  private stepCar(c: Car, dt: number) {
    const v = c.v;
    if (v.destroyed || this.game.player.vehicle === v) return;
    const ahead = (CZ - v.position.z) * c.dir; // signed distance to crossing centre along travel
    const stopDist = 4.5;
    let wantStop = false;
    if (this.phase === 'ped' && ahead > stopDist && ahead < stopDist + 15) wantStop = true;
    // ped in this lane: brake hard only if still > 4.5 m away; closer means too late (a hit is possible)
    for (const p of this.peds) {
      if (!p.active || Math.abs(p.x - CX) >= 7.2) continue;
      const dz = (p.z - v.position.z) * c.dir;
      if (Math.abs(p.x - c.laneX) < 2.6 && dz > 0 && dz < 12 && dz > 4.5) wantStop = true;
      if (!p.hit && Math.abs(p.x - c.laneX) < 2.2 && Math.abs(p.z - v.position.z) < 2.4) {
        p.hit = true; p.active = false; p.model.object.visible = false;
        if (!this.running) continue; // nobody is conducting: the driver's fault
        this.hits++; this.elapsed += 10;
        try { this.game.wanted?.addHeat?.(10); } catch { /* heat optional */ }
        this.game.hud.toast('PED HIT', '10 seconds lost and heat added - wait for the crossing to clear');
      }
    }
    if (wantStop) {
      v.input.throttle = v.speed > 1 ? -1 : 0;
      v.input.handbrake = v.speed <= 0.5;
    } else {
      v.input.throttle = 0.7; v.input.handbrake = false;
    }
    if (Math.abs(v.position.z - CZ) < 1.5 && !c.passed && Math.abs(v.speed) > 1) { c.passed = true; if (this.running) this.carsPassed++; }
    if (Math.abs(v.position.z - CZ) > 38) {
      try { this.game.removeVehicle(v); } catch { /* already gone */ }
      this.cars.splice(this.cars.indexOf(c), 1);
    }
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    this.group.visible = dx * dx + dz * dz < NEAR * NEAR;
    if (!this.group.visible) return;
    const d = Math.min(dt, 0.05);
    const h = this.game.gfx.timeOfDay;
    this.open = h >= 9 && h < 18;
    if (this.open) this.game.frameBlips.push(this.blip);

    // offers: exactly one, on foot only, near the stall
    const p = this.game.player.position;
    const nearStall = !this.game.player.vehicle && !this.game.dead && (p.x - STALL_X) ** 2 + (p.z - CZ) ** 2 < 36;
    if (nearStall && this.open) {
      const label = !this.running ? `Start crosswalk shift - ${PAY.gig} dollars`
        : this.phase === 'ped' ? 'Wave RED - release the cars' : 'Wave GREEN - peds cross';
      (this.game as any).interact?.offer({ id: 'crosswalk-conductor', x: STALL_X, y: 1, z: CZ, r: 4, priority: 3,
        label, act: () => { if (!this.running) this.start(); else this.setPhase(this.phase === 'ped' ? 'car' : 'ped', true); } });
    }

    if (!this.open && !this.running) { this.setHud(''); return; }
    if (this.running) {
      this.elapsed += d;
      if (this.elapsed >= RUN_LEN) { this.finish(this.ticks > 0 && this.goodTicks / this.ticks * 100 >= FLOW_MIN); return; }
      this.setHud(`FLOW ${this.ticks ? Math.round(this.goodTicks / this.ticks * 100) : 100}% - ${Math.max(0, Math.round(RUN_LEN - this.elapsed))}s - ${this.phase === 'ped' ? 'GREEN peds' : 'RED cars'} - ${this.hits} hits`);
    }

    // 1 Hz flow check
    this.acc += d;
    if (this.acc >= 1) {
      this.acc = 0;
      if (this.running) {
        this.ticks++;
        const pedInRoad = this.peds.some((x) => x.active && Math.abs(x.x - CX) < 7.2);
        const carMoving = this.cars.some((c) => Math.abs(c.v.position.z - CZ) < 30 && Math.abs(c.v.speed) > 1.5);
        const good = this.phase === 'ped' ? pedInRoad : carMoving;
        if (good) this.goodTicks++;
      }
      this.ambientT -= 1;
      if (!this.running && this.ambientT <= 0) { this.ambientT = 9; this.setPhase(this.phase === 'ped' ? 'car' : 'ped', false); }
    }

    // spawns (ambient and run share the same hands-free flow)
    this.spawnT -= d;
    if (this.spawnT <= 0) { this.spawnT = 1.4 + Math.random() * 1.6; this.spawnPed(); }
    this.carT -= d;
    if (this.carT <= 0) { this.carT = 4 + Math.random() * 4; this.spawnCar(); }

    for (const ped of this.peds) if (ped.active) this.stepPed(ped, d);
    for (let i = this.cars.length - 1; i >= 0; i--) this.stepCar(this.cars[i], d);
  }

  dispose() {
    this.disposed = true;
    this.running = false;
    for (const c of this.cars) { try { if (!c.v.destroyed && this.game.player.vehicle !== c.v) this.game.removeVehicle(c.v); } catch { /* gone */ } }
    this.cars.length = 0;
    for (const p of this.peds) this.group.remove(p.model.object);
    this.peds.length = 0;
    this.cones.dispose();
    this.ring.remove();
    this.geo?.dispose();
    for (const g of this.myGeos) g.dispose();
    this.greenMat.dispose(); this.redMat.dispose();
    this.game.gfx.scene.remove(this.group);
    this.hud?.remove();
    delete (this.game as any).crosswalkConductor;
  }
}

import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { Driver } from '../ai/Driver';
import type { Vehicle } from '../entities/Vehicle';

const CX = 369, CZ = 339;
const ROAD_Z = 328;
const LANE_X0 = 309, LANE_X1 = 429;
const RUN_TIME = 240;
const MAX_PATCHES = 120;
const _m = new THREE.Matrix4();
const _c = new THREE.Color();
const _f = new THREE.Vector3();
const _imp = { x: 0, y: 0, z: 0 };
const _goal = new THREE.Vector3();

function nearStreetX(x: number): boolean {
  const r = ((x % 82) + 82) % 82;
  return Math.min(r, 82 - r) <= 14;
}
interface Patch { x: number; z: number; copHit: boolean; playerHit: boolean }
interface Cop { v: Vehicle; d: Driver; spin: number; slid: boolean }

export class LeakyTanker implements System {
  static anchor = { x: CX, z: CZ, r: 140 };
  private group = new THREE.Group();
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ff9f1c', size: 9 };
  private slick: InstBatch;
  private patches: Patch[] = [];
  private patchHead = 0;
  private lastDropX = 0;
  private lastDropZ = 0;
  private cops: Cop[] = [];
  private tanker: Vehicle | null = null;
  private running = false;
  private timeLeft = 0;
  private slides = 0;
  private spawnedCops = 0;
  private acc = 0;
  private disposed = false;

  constructor(private game: Game) {
    (game as any).leakyTanker = this;
    this.group.name = 'leaky-tanker';
    this.game.gfx.scene.add(this.group);
    this.build();
    this.slick = inst.batch('disc', MAX_PATCHES, { owner: this.group, base: new THREE.Matrix4().makeScale(3.4, 1, 3.4), color: 0xcc7a00 });
    this.slick.count = 0;
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    try {
      this.tanker = this.game.spawnVehicle('truck', new THREE.Vector3(CX, 0.9, CZ + 2), Math.PI / 2, 0xd86a1c);
      this.tanker.input.handbrake = true;
    } catch { this.tanker = null; }
  }

  private build() {
    props.add(this.group, 'neon', { x: CX, y: 4.2, z: CZ + 6, rotY: Math.PI, text: 'LEAK', color: 0xff9f1c });
    props.add(this.group, 'gantry', { x: LANE_X0 + 6, z: ROAD_Z, rotY: Math.PI / 2, text: 'SLIP LANE', color: 0xff9f1c });
    props.add(this.group, 'gantry', { x: LANE_X1 - 6, z: ROAD_Z, rotY: -Math.PI / 2, text: 'SLIP LANE', color: 0xff9f1c });
    for (let i = 0; i < 5; i++) {
      props.add(this.group, 'barrels', { x: LANE_X0 + 10 + i * 26, z: CZ + 8, rotY: 0.3 * i, color: 0xd86a1c });
      if (!nearStreetX(LANE_X0 + 18 + i * 26)) props.add(this.group, 'cones', { x: LANE_X0 + 18 + i * 26, z: ROAD_Z - 11.5, rotY: 0, color: 0xff5a1c });
      if (!nearStreetX(LANE_X0 + 24 + i * 26)) props.add(this.group, 'cones', { x: LANE_X0 + 24 + i * 26, z: CZ - 0.5, rotY: 0, color: 0xff5a1c });
    }
    props.add(this.group, 'lamp', { x: CX - 12, z: CZ + 6 });
    props.add(this.group, 'lamp', { x: CX + 12, z: CZ + 6 });
    props.add(this.group, 'crates', { x: CX - 10, z: CZ + 4, rotY: 0.4, color: 0x8a5a3a });
    props.add(this.group, 'crates', { x: CX + 11, z: CZ + 3, rotY: -0.3, color: 0x8a5a3a });
    const pipe = new THREE.Mesh(new THREE.CylinderGeometry(0.35, 0.35, 14, 12).rotateZ(Math.PI / 2), mats.std({ color: 0x8a4a1c, roughness: 0.5, metalness: 0.6 }));
    pipe.position.set(CX - 6, 0.35, CZ + 3);
    pipe.castShadow = false;
    this.group.add(pipe);
    const puddleMat = mats.uniqueBasic({ color: 0xff9f1c, transparent: true, opacity: 0.55, depthWrite: false });
    const puddle = new THREE.Mesh(new THREE.CircleGeometry(2.2, 24).rotateX(-Math.PI / 2), puddleMat);
    puddle.position.set(CX + 3, 0.06, CZ + 1);
    this.group.add(puddle);
  }

  busy(): boolean { return this.running; }

  private openHours(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= 15 && h < 21;
  }

  private start() {
    if (this.running || this.disposed) return;
    if (!this.game.player.vehicle) {
      this.game.hud.toast('LEAKY TANKER', 'Get in a car first - you drive the spill');
      return;
    }
    if (!this.openHours()) {
      this.game.hud.toast('LEAKY TANKER', 'The leak crew works 15:00 to 21:00');
      return;
    }
    this.running = true;
    this.timeLeft = RUN_TIME;
    this.slides = 0;
    this.spawnedCops = 0;
    this.patches.length = 0;
    this.patchHead = 0;
    this.slick.count = 0;
    const p = this.game.player.position;
    this.lastDropX = p.x; this.lastDropZ = p.z;
    this.game.bus.emit('mission', { kind: 'start', id: 'leaky-tanker', text: 'Paint the road - slide 4 cop cars on your slick' });
    this.game.hud.toast('LEAKY TANKER', 'Drive fast - your own slick traps the cops');
    for (let i = 0; i < 3; i++) this.spawnCop(i);
  }

  private spawnCop(i: number) {
    if (this.spawnedCops >= 4 || this.cops.length >= 3) return;
    this.spawnedCops++;
    const p = this.game.player.position;
    const x = Math.max(LANE_X0, p.x - 28 - i * 9);
    const z = ROAD_Z + (i % 2 === 0 ? 2.2 : -2.2);
    try {
      const v = this.game.spawnVehicle('police', new THREE.Vector3(x, 0.9, z), Math.PI / 2, 0x2244aa);
      v.driver = 'ai';
      v.siren = true;
      const d = new Driver(v);
      d.lane = 2.2; d.cruise = 24; d.aggression = 0.4;
      this.cops.push({ v, d, spin: 0, slid: false });
    } catch { /* no cop this time */ }
  }

  private dropPatch() {
    const v = this.game.player.vehicle;
    if (!v) return;
    v.forward(_f);
    const x = v.position.x - _f.x * 4.5, z = v.position.z - _f.z * 4.5;
    const idx = this.patchHead;
    this.patchHead = (this.patchHead + 1) % MAX_PATCHES;
    this.patches[idx] = { x, z, copHit: false, playerHit: false };
    _m.makeTranslation(x, 0.07, z);
    this.slick.setMatrixAt(idx, _m);
    this.slick.setColorAt(idx, _c.setHex(0xcc7a00));
    this.slick.count = Math.min(MAX_PATCHES, this.slick.count + 1);
  }

  private slideCop(cop: Cop, p: Patch) {
    cop.slid = true;
    cop.spin = 2;
    const v = cop.v;
    if (!v.destroyed) {
      const vel = v.body.linvel();
      _imp.x = -vel.z * 0.55; _imp.z = vel.x * 0.55; _imp.y = 0;
      v.body.applyImpulse(_imp, true);
      v.input.handbrake = true;
      v.input.throttle = 0;
    }
    this.slides++;
    this.game.bus.emit('cash', { amount: PAY.job, reason: 'cop slid on your slick' });
    this.game.hud.toast(`SLID x${this.slides}/4`, `+${PAY.job} dollars`);
    this.game.bus.emit('mission', { kind: 'objective', id: 'leaky-tanker', text: `${this.slides}/4 cops slid` });
    p.copHit = true;
  }

  private finish(win: boolean) {
    if (!this.running) return;
    this.running = false;
    if (win && this.slides >= 4) {
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'clean escape from the leak' });
      this.game.hud.toast('CLEAN ESCAPE', `+${PAY.gig} dollars`);
    } else if (this.slides >= 4) {
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'leak run complete' });
      this.game.hud.toast('LEAK RUN DONE', `+${PAY.gig} dollars`);
    } else {
      this.game.hud.toast('LEAK RUN OVER', `${this.slides}/4 cops slid`);
    }
    this.game.bus.emit('mission', { kind: win ? 'pass' : 'fail', id: 'leaky-tanker' });
    this.clearCops();
    this.setHud('');
  }

  private stop() { if (this.running) this.finish(false); }

  private clearCops() {
    for (const c of this.cops) {
      if (!c.v.destroyed && this.game.player.vehicle !== c.v) {
        try { this.game.removeVehicle(c.v); } catch { /* gone */ }
      }
    }
    this.cops.length = 0;
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < 300 * 300;
    this.group.visible = near;
    if (!near) return;
    if (this.openHours() && !this.running && !this.game.dead) {
      const p = this.game.player.position;
      if ((p.x - CX) ** 2 + (p.z - CZ) ** 2 < 49) {
        (this.game as any).interact?.offer({
          id: 'leaky-tanker-start', x: CX, y: 1, z: CZ, r: 7, priority: 3, vehicleOk: true,
          label: `Drive the spill - slide 4 cops, ${PAY.gig} dollars escape`,
          act: () => this.start(),
        });
      }
    }
    if (!this.running) { this.setHud(''); return; }
    this.frameBlip();
    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.finish(this.slides >= 4); return; }
    if (this.game.dead) { this.finish(false); return; }
    const pv = this.game.player.vehicle;
    if (!pv) { this.finish(false); return; }
    if (pv.speedKmh > 15) {
      const moved = Math.hypot(pv.position.x - this.lastDropX, pv.position.z - this.lastDropZ);
      if (moved > 3.5) { this.lastDropX = pv.position.x; this.lastDropZ = pv.position.z; this.dropPatch(); }
    }
    this.setHud(`LEAK ${this.slides}/4 cops slid - ${Math.ceil(this.timeLeft)}s - your slick slows you too`);
    this.acc += dt;
    if (this.acc < 1) return;
    this.acc = 0;
    this.checkSlicks(pv);
  }

  private frameBlip() { this.game.frameBlips.push(this.blip); }

  private checkSlicks(pv: Vehicle) {
    for (let i = 0; i < this.patches.length; i++) {
      const p = this.patches[i];
      if (!p) continue;
      if (!p.playerHit) {
        const d2 = (pv.position.x - p.x) ** 2 + (pv.position.z - p.z) ** 2;
        if (d2 < 11 && pv.speedKmh > 20) {
          p.playerHit = true;
          this.timeLeft = Math.max(5, this.timeLeft - 10);
          this.game.wanted?.addHeat(10);
          const vel = pv.body.linvel();
          _imp.x = -vel.x * 900; _imp.z = -vel.z * 900; _imp.y = 0;
          pv.body.applyImpulse(_imp, true);
          this.game.hud.toast('YOUR OWN SLICK', '-10s and +10 heat');
        }
      }
      for (const cop of this.cops) {
        if (cop.slid || cop.v.destroyed) continue;
        const d2 = (cop.v.position.x - p.x) ** 2 + (cop.v.position.z - p.z) ** 2;
        if (d2 < 11 && cop.v.speedKmh > 20) this.slideCop(cop, p);
      }
    }
    // refill a slid cop so the player can reach 4 slides with at most 3 cars
    for (const c of [...this.cops]) if (c.slid && c.spin <= 0) this.clearCopsKeep(c);
    if (this.slides >= 4 && this.timeLeft > 0) this.finish(true);
  }

  private clearCopsKeep(c: Cop) {
    const i = this.cops.indexOf(c);
    if (i >= 0) this.cops.splice(i, 1);
    if (!c.v.destroyed && this.game.player.vehicle !== c.v) {
      try { this.game.removeVehicle(c.v); } catch { /* gone */ }
    }
    if (this.running && this.spawnedCops < 4 && this.slides < 4) this.spawnCop(0);
  }

  fixedUpdate(dt: number) {
    if (!this.running) return;
    _goal.copy(this.game.player.position);
    for (const c of this.cops) {
      if (c.v.destroyed) continue;
      if (c.spin > 0) {
        c.spin -= dt;
        if (c.spin <= 0) c.v.input.handbrake = false;
        continue;
      }
      if (c.slid) continue;
      c.d.goal = _goal;
      c.d.update(dt, this.game.vehicles);
    }
  }

  debug() {
    return { active: this.running, visible: this.group.visible, slides: this.slides, patches: this.patches.length, cops: this.cops.length, timeLeft: Math.round(this.timeLeft) };
  }

  dispose() {
    this.disposed = true;
    this.running = false;
    this.clearCops();
    if (this.tanker && !this.tanker.destroyed && this.game.player.vehicle !== this.tanker) {
      try { this.game.removeVehicle(this.tanker); } catch { /* gone */ }
    }
    this.tanker = null;
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.slick.dispose();
    this.hud?.remove();
    delete (this.game as any).leakyTanker;
  }
}

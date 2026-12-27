/** S1312 Spike Strip Run: 18:00-02:00 driving run at (82,-82). 4 depots, hold 1.5s
 * each for a strip set (PAY.petty, double under 40s), drop sets ahead of pursuers
 * to flatten them; re-aim every 25s (mid-aim drop -10s), cop ped spot -10s/+25 heat.
 * All 4 + both pursuers flattened pays PAY.big. <=2 cars, 1 ped, 1 strip mesh, 1 blip. */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from '../systems/Bank';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = 82, CZ = -82; // street crossing the run uses - the start depot is NOT here
const SX = 70, SZ = -70; // start depot: 12 m from both street lines, on the pavement
const NEAR = 280, DURATION = 240, HOLD_S = 1.5, DROP_HOLD = 1, DEPOT_R = 5, START_R = 7;
const SPOT_R = 3, SPOT_COST = 10, AIM_PERIOD = 25, AIM_WINDOW = 4, FAST_PAY_S = 40;
const OPEN_H = 18, CLOSE_H = 2, COOLDOWN = 30, DROP_AHEAD = 13, DROP_R = 38;

const DEPOTS: readonly (readonly [number, number])[] = [
  [SX, SZ], [157, -123], [CX - 41, CZ - 41], [124, -73],
];
interface Pursuer { car: Vehicle; aimX: number; aimZ: number; aiming: number; flattened: boolean; stuck: number; }
function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count, c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  return g.setAttribute('color', new THREE.BufferAttribute(a, 3));
}
const flat = (g: THREE.BufferGeometry) => { const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n; };
function box(w: number, h: number, d: number, x: number, y: number, z: number, hex: number) {
  const g = flat(new THREE.BoxGeometry(w, h, d)); g.translate(x, y, z); return tint(g, hex);
}
function cone(r: number, h: number, x: number, y: number, z: number, hex: number, seg = 8) {
  const g = flat(new THREE.ConeGeometry(r, h, seg)); g.translate(x, y, z); return tint(g, hex);
}

export class SpikeStripRun implements System {
  static anchor = { x: SX, z: SZ, r: 130 };

  private group = new THREE.Group();
  private dynGroup = new THREE.Group();
  private ring: InstHandle;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: SX, z: SZ, color: '#ff5a3c', size: 9 };
  private geos: THREE.BufferGeometry[] = [];
  private depotY: number[] = [];
  private stripMesh: THREE.Mesh | null = null;
  private stripOn = false;
  private stripX = 0; private stripZ = 0;
  private cop: CharacterModel | null = null;
  private copWp = 0;
  private pursuers: Pursuer[] = [];
  private state: 'idle' | 'active' = 'idle';
  private order: number[] = [];
  private idx = 0;
  private timeLeft = 0;
  private depotT = 0;
  private sets = 0;
  private cooldown = 0;
  private aimT = AIM_PERIOD;
  private aimAcc = 0;
  private spotCd = 0;
  private disposed = false;

  constructor(private game: Game) {
    (game as any).spikeStripRun = this;
    this.group.name = 'spike-strip-run';
    this.dynGroup.name = 'spike-strip-run-dyn';
    this.dynGroup.visible = false;
    this.buildKit();
    this.buildStrip();
    game.gfx.scene.add(this.group);
    game.gfx.scene.add(this.dynGroup);
    this.ring = inst.add('ring', { x: SX, y: 0.06, z: SZ, scale: 3, color: 0xff5a3c, owner: this.dynGroup, visible: false });
    if (game.hud?.region) {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      game.hud.region('bc').appendChild(this.hud);
    }
  }

  busy(): boolean { return this.state === 'active'; }

  debug() {
    return {
      active: this.state === 'active', visible: this.group.visible || this.dynGroup.visible,
      state: this.state, picked: this.idx, sets: this.sets,
      timeLeft: this.state === 'active' ? Math.ceil(this.timeLeft) : 0,
      hoursOpen: this.hoursOpen(), pursuers: this.pursuers.length,
      flattened: this.pursuers.filter((p) => p.flattened).length,
    };
  }

  private ground(x: number, z: number): number {
    try { const y = this.game.city?.heightAt?.(x, z); if (typeof y === 'number' && Number.isFinite(y)) return y; } catch { /* flat */ }
    return 0;
  }

  private hoursOpen() { const h = this.game.gfx.timeOfDay; return h >= OPEN_H || h < CLOSE_H; }

  private buildKit() {
    const parts: THREE.BufferGeometry[] = [];
    for (const [x, z] of DEPOTS) {
      const y = this.ground(x, z); this.depotY.push(y);
      parts.push(box(3.4, 0.24, 2.6, x, y + 0.12, z, 0x6b5a42));
      parts.push(box(1.6, 1.1, 1.3, x - 0.7, y + 0.8, z, 0xd88a2e));
      parts.push(box(1.3, 0.9, 1.1, x + 0.8, y + 0.7, z + 0.3, 0x8a5a3a));
      parts.push(box(1.2, 0.5, 0.9, x + 0.2, y + 0.45, z - 0.6, 0x3a3f47));
      parts.push(cone(0.32, 0.8, x - 2.1, y + 0.4, z + 1.1, 0xff5a2e));
      parts.push(cone(0.32, 0.8, x + 2.1, y + 0.4, z + 1.1, 0xff5a2e));
      parts.push(cone(0.32, 0.8, x - 2.1, y + 0.4, z - 1.1, 0xff5a2e));
      parts.push(cone(0.32, 0.8, x + 2.1, y + 0.4, z - 1.1, 0xff5a2e));
    }
    const merged = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!merged) return;
    this.geos.push(merged);
    const mesh = new THREE.Mesh(merged, mats.std({ vertexColors: true, roughness: 0.85 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
  }

  private buildStrip() {
    const parts: THREE.BufferGeometry[] = [];
    const bar = flat(new THREE.BoxGeometry(2.2, 0.12, 0.5)); bar.translate(0, 0.06, 0); parts.push(tint(bar, 0x22262b));
    for (let i = -1; i <= 1; i++) for (const s of [-1, 1]) {
      const spike = flat(new THREE.ConeGeometry(0.09, 0.34, 6)); spike.translate(i * 0.7, 0.28, s * 0.14); parts.push(tint(spike, 0xc0c7d0));
    }
    const merged = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!merged) return;
    this.geos.push(merged);
    this.stripMesh = new THREE.Mesh(merged, mats.std({ vertexColors: true, roughness: 0.5, metalness: 0.4 }));
    this.stripMesh.castShadow = false;
    this.stripMesh.visible = false;
    this.dynGroup.add(this.stripMesh);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private startRun() {
    if (this.state === 'active' || this.cooldown > 0) return;
    if (!this.hoursOpen()) { this.game.hud.toast('STRIPS CLOSED', `Strip runs run ${OPEN_H}:00-${CLOSE_H}:00`); return; }
    if (!this.game.player.vehicle) { this.game.hud.toast('NEED A CAR', 'Get in a vehicle to run strips'); return; }
    this.order = [0, 1, 2, 3].sort(() => Math.random() - 0.5);
    this.idx = 0; this.timeLeft = DURATION; this.depotT = 0; this.sets = 0;
    this.aimT = AIM_PERIOD; this.aimAcc = 0; this.spotCd = 0;
    this.state = 'active';
    this.dynGroup.visible = true;
    this.spawnPursuers(); this.hitCd = 6;
    this.ensureCop();
    this.markTarget();
    this.game.bus.emit('mission', { kind: 'start', id: 'spike-strip-run', text: 'Load 4 strip sets - flatten the pursuers' });
    this.game.hud.toast('SPIKE STRIP RUN', '4 depots in 4 minutes - drop strips ahead of the pursuers');
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
  }

  private spawnPursuers() {
    const kind = 'police' in VEHICLE_SPECS ? 'police' : 'sedan';
    const p = this.game.player.position;
    for (let i = 0; i < 2; i++) {
      try {
        const ox = p.x + (i === 0 ? -55 : 45), oz = p.z + (i === 0 ? -30 : 40);
        const yaw = Math.atan2(p.x - ox, p.z - oz);
        const car = this.game.spawnVehicle(kind, new THREE.Vector3(ox, 0.9, oz), yaw, 0x1f4fd8);
        car.driver = 'ai'; car.siren = true;
        const f = car.forward(); car.body.setLinvel({ x: f.x * 12, y: 0, z: f.z * 12 }, true);
        this.pursuers.push({ car, aimX: p.x, aimZ: p.z, aiming: 0, flattened: false, stuck: 0 });
      } catch { /* spawn failed: run still works with fewer pursuers */ }
    }
    if (!this.pursuers.length) this.game.hud.toast('NO PURSUERS', 'The strip run is yours - collect all 4 sets');
  }

  private ensureCop() {
    if (this.cop) return;
    try {
      const m = new CharacterModel(MODELS.man);
      m.applyLook(randomLook('police', false, () => 0.31));
      const [x, z] = DEPOTS[this.order[0] ?? 0];
      m.object.position.set(x, this.ground(x, z), z);
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.group.add(m.object);
      this.cop = m; this.copWp = 0;
    } catch { this.cop = null; }
  }

  private markTarget() {
    const [x, z] = DEPOTS[this.order[this.idx]];
    this.ring.set(x, this.ground(x, z) + 0.06, z, 3);
    this.ring.setVisible(true);
    this.blip.x = x; this.blip.z = z;
  }

  private pickup() {
    if (this.state !== 'active') return;
    const fast = this.depotT < FAST_PAY_S;
    const pay = fast ? PAY.petty * 2 : PAY.petty;
    this.sets++;
    this.idx++;
    this.game.bus.emit('cash', { amount: pay, reason: 'strip set loaded' });
    this.game.hud.toast(`STRIP SET ${this.idx}/4`, `+${pay} dollars${fast ? ' (fast double)' : ''} - ${this.sets} set${this.sets > 1 ? 's' : ''} aboard`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/success_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    if (this.idx >= this.order.length) { this.ring.setVisible(false); this.checkFinish(); }
    else { this.depotT = 0; this.markTarget(); }
  }

  private dropStrip() {
    if (this.state !== 'active' || this.sets <= 0 || this.stripOn) return;
    let target: Pursuer | null = null, best = DROP_R * DROP_R;
    for (const pu of this.pursuers) {
      if (pu.flattened || pu.car.destroyed) continue;
      const d = (pu.car.position.x - this.game.player.position.x) ** 2 + (pu.car.position.z - this.game.player.position.z) ** 2;
      if (d < best) { best = d; target = pu; }
    }
    if (!target) return;
    const f = target.car.forward(); f.y = 0;
    if (f.lengthSq() < 0.01) f.set(0, 0, 1);
    f.normalize();
    this.stripX = target.car.position.x + f.x * DROP_AHEAD;
    this.stripZ = target.car.position.z + f.z * DROP_AHEAD;
    this.stripOn = true; this.stripT = 10;
    this.sets--;
    if (this.stripMesh) {
      this.stripMesh.position.set(this.stripX, this.ground(this.stripX, this.stripZ) + 0.05, this.stripZ);
      this.stripMesh.rotation.y = Math.atan2(f.x, f.z);
      this.stripMesh.visible = true;
    }
    const midAim = target.aiming > 0;
    if (midAim) {
      this.timeLeft = Math.max(0, this.timeLeft - SPOT_COST);
      target.aiming = 0;
      this.game.hud.toast('DROPPED MID-AIM!', `-${SPOT_COST} seconds - pursuer threw off its aim`);
    } else {
      this.game.hud.toast('STRIPS DROPPED', 'Ahead of the pursuer - wait for the crunch');
    }
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/thud_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
  }

  private flatten(pu: Pursuer) {
    pu.flattened = true;
    pu.aiming = 0;
    try {
      pu.car.input.throttle = 0; pu.car.input.steer = 0; pu.car.input.handbrake = true;
      pu.car.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
    } catch { /* body gone */ }
    this.game.hud.toast('TYRES FLAT!', 'Pursuer flattened - keep driving');
    this.game.shake = Math.max(this.game.shake, 0.3);
    try { (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/slam_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    this.checkFinish();
  }

  private checkFinish() {
    if (this.state !== 'active') return;
    if (this.idx < this.order.length) return;
    if (this.pursuers.some((p) => !p.flattened)) return;
    this.finish(true);
  }

  private finish(ok: boolean, why = '') {
    if (this.state !== 'active') return;
    this.state = 'idle';
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.big, reason: 'spike strip run complete' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'spike-strip-run' });
      this.game.hud.toast('STRIP RUN COMPLETE', `All 4 sets, pursuers flattened - +${PAY.big} dollars`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'spike-strip-run' });
      this.game.hud.toast('STRIP RUN FAILED', why || 'Out of time');
    }
    this.clearRun();
    this.cooldown = COOLDOWN;
    this.setHud('');
  }

  private clearRun() {
    for (const pu of this.pursuers) {
      try {
        if (!pu.car.destroyed && this.game.player.vehicle !== pu.car) this.game.removeVehicle(pu.car);
      } catch { /* already gone */ }
    }
    this.pursuers.length = 0;
    if (this.cop) { this.group.remove(this.cop.object); this.cop = null; }
    this.dynGroup.visible = false;
    this.ring.setVisible(false);
    this.stripOn = false;
    if (this.stripMesh) this.stripMesh.visible = false;
  }

  private updateCop(dt: number) {
    const c = this.cop; if (!c) return;
    const [tx, tz] = DEPOTS[this.order[this.copWp % this.order.length] ?? this.copWp % DEPOTS.length];
    const o = c.object;
    const dx = tx - o.position.x, dz = tz - o.position.z;
    const dist = Math.hypot(dx, dz);
    if (dist < 1.2) { this.copWp++; return; }
    const speed = 1.8;
    o.position.x += (dx / dist) * speed * dt;
    o.position.z += (dz / dist) * speed * dt;
    o.position.y = this.ground(o.position.x, o.position.z);
    o.rotation.y = Math.atan2(dx, dz);
    try { c.play('walk', 0); } catch { /* clip loading */ }
    if (this.state !== 'active' || this.spotCd > 0) return;
    const p = this.game.player.position;
    if (Math.hypot(p.x - o.position.x, p.z - o.position.z) < SPOT_R) {
      this.spotCd = 3;
      this.timeLeft = Math.max(0, this.timeLeft - SPOT_COST);
      this.game.wanted?.addHeat(25);
      this.game.hud.toast('COP SPOTTED YOU', `-${SPOT_COST} seconds, +25 heat`);
      try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    }
  }

  private stripT = 0;
  private hitCd = 0; // the pursuers stand: at the start, and after a hit
  private updatePursuers(dt: number, pp: THREE.Vector3) {
    const pv = this.game.player.vehicle;
    if (!pv) return; // on foot: pursuers hold station
    if (this.stripOn && (this.stripT -= dt) <= 0) { // nobody drove over it: back on board, else the next prompt never came
      this.stripOn = false; this.sets++;
      if (this.stripMesh) this.stripMesh.visible = false;
      this.game.hud.toast('STRIP MISSED', 'Pulled back in - try again');
    }
    for (const pu of this.pursuers) {
      if (pu.flattened || pu.car.destroyed) continue;
      const car = pu.car;
      if (this.hitCd > 0) { car.input.throttle = Math.abs(car.speed) > 1 ? -0.6 : 0; car.input.handbrake = true; continue; }
      if (pu.aiming > 0) pu.aiming -= dt;
      const dx = pu.aimX - car.position.x, dz = pu.aimZ - car.position.z;
      const dist = Math.hypot(dx, dz);
      const f = car.forward(); f.y = 0;
      const ang = Math.atan2(f.z * dx - f.x * dz, f.x * dx + f.z * dz);
      let throttle = Math.abs(ang) > 1.9 && dist < 25 ? -0.7 : 1;
      if (throttle < 0) car.input.steer = THREE.MathUtils.clamp(ang * 2.4, -1, 1);
      else car.input.steer = THREE.MathUtils.clamp(-ang * 2.4, -1, 1);
      car.input.throttle = throttle;
      car.input.handbrake = Math.abs(ang) > 1.1 && Math.abs(car.speed) > 12 && throttle > 0;
      if (Math.abs(car.speed) < 0.8 && throttle > 0) pu.stuck += dt; else pu.stuck = Math.max(0, pu.stuck - dt);
      if (pu.stuck > 1.5) { car.input.throttle = -1; car.input.steer = -car.input.steer; if (pu.stuck > 2.8) pu.stuck = 0; }
      // rammed the player car head-on: run is over
      const pd = Math.hypot(pv.position.x - car.position.x, pv.position.z - car.position.z);
      if (pd < 3.5 && this.hitCd <= 0) { // a hit costs time, and he falls back; it used to end the run on the spot
        this.hitCd = 6; this.timeLeft = Math.max(0, this.timeLeft - 15);
        this.game.hud.toast('RAMMED!', '-15 seconds - get away from him');
      }
      // dropped strips ahead of the pursuer
      if (this.stripOn && (car.position.x - this.stripX) ** 2 + (car.position.z - this.stripZ) ** 2 < 16 && Math.abs(car.speed) > 3) {
        this.stripOn = false;
        if (this.stripMesh) this.stripMesh.visible = false;
        this.flatten(pu);
      }
    }
  }

  update(dt: number) {
    if (this.disposed) return;
    if (this.cooldown > 0) this.cooldown -= dt;
    if (this.spotCd > 0) this.spotCd -= dt;
    if (this.hitCd > 0) this.hitCd -= dt;
    const p = this.game.player?.position;
    if (!p || this.game.dead) {
      if (this.state === 'active') this.finish(false, 'Run over');
      this.setHud('');
      return;
    }
    const cam = this.game.gfx.camera.position;
    const camFar = Math.hypot(cam.x - SX, cam.z - SZ) > NEAR;
    this.group.visible = !camFar;
    if (this.state === 'active') {
      this.timeLeft -= dt;
      if (this.timeLeft <= 0) { this.finish(false, 'Out of time - strips never dropped'); return; }
      if (this.idx < this.order.length) this.depotT += dt;
      // 1 Hz re-aim check
      this.aimAcc += dt;
      if (this.aimAcc >= 1) {
        this.aimAcc -= 1;
        this.aimT -= 1;
        if (this.aimT <= 0) {
          this.aimT = AIM_PERIOD;
          for (const pu of this.pursuers) {
            if (!pu.flattened && !pu.car.destroyed) { pu.aimX = p.x; pu.aimZ = p.z; pu.aiming = AIM_WINDOW; }
          }
          this.game.hud.toast('PURSUERS RE-AIMING', 'Drop strips now and their aim costs 10 seconds');
        }
      }
      const done = this.idx >= this.order.length;
      const flatCount = this.pursuers.filter((x) => x.flattened).length;
      this.setHud(done
        ? `STRIPS ${flatCount}/${this.pursuers.length} FLATTENED - ${Math.ceil(this.timeLeft)}s left${this.sets ? ` - ${this.sets} set${this.sets > 1 ? 's' : ''} aboard` : ''}`
        : `DEPOT ${this.idx + 1}/4 - ${Math.ceil(this.timeLeft)}s left${this.depotT < FAST_PAY_S ? ` - fast double ${Math.ceil(FAST_PAY_S - this.depotT)}s` : ''} - aim in ${Math.max(0, Math.ceil(this.aimT))}s`);
      const chase = this.pursuers.find((x) => !x.flattened && !x.car.destroyed)?.car.position ?? p; // all sets aboard: now the pursuers are the mark
      this.blip.x = this.idx < this.order.length ? DEPOTS[this.order[this.idx]][0] : chase.x;
      this.blip.z = this.idx < this.order.length ? DEPOTS[this.order[this.idx]][1] : chase.z;
      this.game.frameBlips.push(this.blip);
      if (camFar) return;
      this.updateCop(dt);
      this.updatePursuers(dt, p);
      if (this.state !== 'active') return;
      const inter = (this.game as any).interact;
      if (!inter || !this.game.player.vehicle) return;
      if (this.idx < this.order.length) {
        const [lx, lz] = DEPOTS[this.order[this.idx]];
        if (Math.hypot(p.x - lx, p.z - lz) < DEPOT_R) {
          inter.offer({
            id: 'spike-strip-depot', x: lx, y: 1, z: lz, r: DEPOT_R, priority: 8, hold: HOLD_S, vehicleOk: true,
            label: `Hold to load strip set ${this.idx + 1}/4 - ${this.depotT < FAST_PAY_S ? PAY.petty * 2 : PAY.petty} dollars`,
            act: () => this.pickup(),
          });
        }
      }
      if (this.sets > 0 && !this.stripOn) {
        let nearP: Pursuer | null = null, bestD = DROP_R * DROP_R;
        for (const pu of this.pursuers) {
          if (pu.flattened || pu.car.destroyed) continue;
          const d = (pu.car.position.x - p.x) ** 2 + (pu.car.position.z - p.z) ** 2;
          if (d < bestD) { bestD = d; nearP = pu; }
        }
        if (nearP) {
          inter.offer({
            id: 'spike-strip-drop', x: nearP.car.position.x, y: 1, z: nearP.car.position.z, r: DROP_R, priority: 9, hold: DROP_HOLD, vehicleOk: true,
            label: `Hold to drop strip set ahead of pursuer (${this.sets} aboard)`,
            act: () => this.dropStrip(),
          });
        }
      }
      return;
    }
    if (camFar) { this.setHud(''); return; }
    const open = this.hoursOpen();
    if (!open) {
      this.setHud(`SPIKE STRIP RUNS ${OPEN_H}:00-${CLOSE_H}:00`);
      const inter = (this.game as any).interact;
      if (inter && this.game.player.vehicle && Math.hypot(p.x - SX, p.z - SZ) < START_R + 2) {
        inter.offer({ id: 'spike-strip-closed', x: SX, y: 1, z: SZ, r: START_R, priority: 3, vehicleOk: true,
          label: `Strip runs ${OPEN_H}:00-${CLOSE_H}:00`, act: () => this.game.hud.toast('STRIPS CLOSED', `Strip runs run ${OPEN_H}:00-${CLOSE_H}:00`) });
      }
      return;
    }
    if (this.cooldown > 0) { this.setHud(`SPIKE STRIP RUN - restocking (${Math.ceil(this.cooldown)}s)`); return; }
    if (Math.hypot(p.x - SX, p.z - SZ) < 150) this.game.frameBlips.push(this.blip);
    this.setHud(`SPIKE STRIP RUN - 4 depots, finish pays ${PAY.big} dollars`);
    const inter = (this.game as any).interact;
    if (inter && this.game.player.vehicle && Math.hypot(p.x - SX, p.z - SZ) < START_R) {
      inter.offer({
        id: 'spike-strip-start', x: SX, y: 1, z: SZ, r: START_R, priority: 7, vehicleOk: true,
        label: `Start strip run - 4 depots, ${PAY.big} dollars`, act: () => this.startRun(),
      });
    }
  }

  dispose() {
    this.disposed = true;
    this.clearRun();
    this.game.gfx.scene.remove(this.group);
    this.game.gfx.scene.remove(this.dynGroup);
    for (const g of this.geos) g.dispose();
    this.ring.remove();
    this.hud?.remove();
    delete (this.game as any).spikeStripRun;
  }
}

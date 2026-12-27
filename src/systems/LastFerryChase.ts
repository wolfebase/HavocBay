/**
 * S1260 Last Ferry Chase - catch the boat or lose the crew.
 * 18:00-24:00 at the pier quay (262, 640). An on-foot interact offer starts
 * a 4-minute chase: board the crew at 4 blipped ferry stops in order, hold
 * 1.5 s at each before the doors close. Each board pays PAY.petty (double
 * under 40 s on a stop); finishing pays PAY.big. A departure every 25 s
 * sails a stop early - boarding mid-departure costs 10 s - and a conductor
 * ped patrols the quay (caught within 3 m costs 10 s and +50 heat).
 * FerryFleet (game.ferries) exposes only moving boats via debug(), no
 * berth/board API, so the chase uses up to 4 local ferry cars (bus kind)
 * parked at the stops. Perf: one ped, one blip, 1 Hz departure check,
 * one merged quay kit, early-out when the camera is far.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import { VEHICLE_SPECS } from '../entities/Vehicle';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { PAY } from '../systems/Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = 262, CZ = 640;
const NEAR = 300;
const DURATION = 240;
const HOLD_S = 1.5;
const BOARD_R = 6;
const START_R = 8;
const SPOT_R = 3;
const SPOT_COST = 10;
const DEP_PERIOD = 25;
const DEP_WINDOW = 6;
const FAST_PAY_S = 40;
const OPEN_H = 18, CLOSE_H = 24;
const COOLDOWN = 30;
const CREW = 4;

// Four quay stops, close enough to reach by car, far enough to chase.
const STOPS: readonly (readonly [number, number])[] = [
  [262, 640], [238, 668], [286, 668], [262, 684],
];
const WAYPOINTS: readonly (readonly [number, number])[] = [
  [246, 650], [278, 652], [278, 684], [246, 686],
];

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count, c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  return g.setAttribute('color', new THREE.BufferAttribute(a, 3));
}
const flat = (g: THREE.BufferGeometry) => { const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n; };
function box(w: number, h: number, d: number, x: number, y: number, z: number, hex: number) {
  const g = flat(new THREE.BoxGeometry(w, h, d)); g.translate(x, y, z); return tint(g, hex);
}
function cyl(rt: number, rb: number, h: number, x: number, y: number, z: number, hex: number, seg = 10) {
  const g = flat(new THREE.CylinderGeometry(rt, rb, h, seg)); g.translate(x, y, z); return tint(g, hex);
}

const _m = new THREE.Matrix4();

export class LastFerryChase implements System {
  static anchor = { x: CX, z: CZ, r: 120 };

  private group = new THREE.Group();
  private dynGroup = new THREE.Group();
  private ring: InstHandle;
  private crates: InstBatch;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ffd45a', size: 9 };
  private geos: THREE.BufferGeometry[] = [];
  private stopY: number[] = [];
  private cars: Vehicle[] = [];
  private conductor: CharacterModel | null = null;
  private condWp = 0;
  private state: 'idle' | 'active' = 'idle';
  private idx = 0;
  private timeLeft = 0;
  private stopT = 0;
  private cooldown = 0;
  private depT = DEP_PERIOD;
  private depActive = 0;
  private depAcc = 0;
  private spotCd = 0;
  private ferrySeen = false;
  private pollT = 0;
  private disposed = false;

  constructor(private game: Game) {
    (game as any).lastFerryChase = this;
    this.group.name = 'last-ferry-chase';
    this.dynGroup.name = 'last-ferry-chase-dyn';
    this.dynGroup.visible = false;
    this.buildKit();
    game.gfx.scene.add(this.group);
    game.gfx.scene.add(this.dynGroup);
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 3, color: 0xffd45a, owner: this.dynGroup, visible: false });
    this.crates = inst.batch('box', 4, { owner: this.dynGroup, base: new THREE.Matrix4().makeScale(1, 0.8, 1), color: 0xffb62e });
    this.crates.visible = false;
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
      state: this.state, boarded: this.idx, timeLeft: this.state === 'active' ? Math.ceil(this.timeLeft) : 0,
      hoursOpen: this.hoursOpen(), departing: this.depActive > 0, depIn: Math.ceil(this.depT),
      cars: this.cars.length, conductor: !!this.conductor, ferrySeen: this.ferrySeen,
    };
  }

  private ground(x: number, z: number): number {
    if (Math.abs(x - 262) < 30 && Math.abs(z - 640) < 50) return 2; // on the carnival deck, not the sea bed under it
    try { const y = this.game.city?.heightAt?.(x, z); if (typeof y === 'number' && Number.isFinite(y)) return y; } catch { /* flat */ }
    return 0;
  }

  private hoursOpen() { const h = this.game.gfx.timeOfDay; return h >= OPEN_H && h < CLOSE_H; }

  private buildKit() {
    const parts: THREE.BufferGeometry[] = [];
    for (const [x, z] of STOPS) {
      const y = this.ground(x, z);
      this.stopY.push(y);
      parts.push(box(10, 0.25, 10, x, y + 0.12, z, 0x6a7f8a));
      parts.push(box(10.4, 0.12, 0.5, x, y + 0.3, z - 5, 0xd8262c));
      parts.push(box(10.4, 0.12, 0.5, x, y + 0.3, z + 5, 0xd8262c));
      for (const s of [-1, 1]) {
        parts.push(box(0.4, 3.2, 0.4, x + s * 5.4, y + 1.6, z - 5, 0x3a3c40));
        parts.push(box(0.4, 3.2, 0.4, x + s * 5.4, y + 1.6, z + 5, 0x3a3c40));
        parts.push(box(0.35, 0.35, 0.35, x + s * 5.4, y + 3.1, z - 5, 0xffd45a));
        parts.push(box(0.35, 0.35, 0.35, x + s * 5.4, y + 3.1, z + 5, 0xffd45a));
      }
      parts.push(box(3.4, 2.6, 2.4, x, y + 1.3, z - 6.4, 0x1a7a8a));
      parts.push(box(3.6, 0.16, 2.6, x, y + 2.7, z - 6.4, 0xffd45a));
    }
    for (let i = 0; i < 9; i++) {
      const x = CX - 44 + i * 11, z = CZ - 16;
      const y = this.ground(x, z);
      parts.push(box(0.14, 1.1, 0.14, x, y + 0.55, z, 0x5a4630));
    }
    parts.push(box(14, 2.8, 3, CX, this.ground(CX, CZ - 22) + 1.4, CZ - 22, 0x8a5a3a));
    parts.push(box(15, 0.2, 3.6, CX, this.ground(CX, CZ - 22) + 2.9, CZ - 22, 0xffd45a));
    const merged = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!merged) return;
    this.geos.push(merged);
    const mesh = new THREE.Mesh(merged, mats.std({ vertexColors: true, roughness: 0.85 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.dynGroup.add(mesh); // stop pads / posts / kiosk: run only
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private ensureConductor() {
    if (this.conductor) return;
    try {
      const m = new CharacterModel(MODELS.man);
      m.applyLook(randomLook('worker', false, () => 0.31));
      m.object.position.set(WAYPOINTS[0][0], this.ground(WAYPOINTS[0][0], WAYPOINTS[0][1]), WAYPOINTS[0][1]);
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.dynGroup.add(m.object);
      this.conductor = m;
    } catch { this.conductor = null; }
  }

  private spawnFerryCars() {
    this.clearCars();
    const kind = 'bus' in VEHICLE_SPECS ? 'bus' : ('van' in VEHICLE_SPECS ? 'van' : 'sedan');
    for (let i = 0; i < STOPS.length; i++) {
      const [x, z] = STOPS[i];
      const v = this.game.spawnVehicle(kind, new THREE.Vector3(x + 9, this.stopY[i] + 0.9, z), Math.PI / 2, i % 2 ? 0x1a7a8a : 0xe07b26);
      v.input.handbrake = true;
      this.cars.push(v);
    }
  }

  private clearCars() {
    for (const c of this.cars) if (!c.destroyed && this.game.player.vehicle !== c) this.game.removeVehicle(c);
    this.cars.length = 0;
  }

  private startChase() {
    if (this.state === 'active' || this.cooldown > 0) return;
    if (!this.hoursOpen()) { this.game.hud.toast('FERRY CLOSED', `Last Ferry Chases run ${OPEN_H}:00-${CLOSE_H}:00`); return; }
    this.idx = 0; this.timeLeft = DURATION; this.stopT = 0;
    this.depT = DEP_PERIOD; this.depAcc = 0; this.depActive = 0; this.spotCd = 0;
    this.state = 'active';
    this.dynGroup.visible = true;
    this.spawnFerryCars();
    this.ensureConductor();
    this.showCrates();
    this.markTarget();
    this.game.bus.emit('mission', { kind: 'start', id: 'last-ferry-chase', text: 'Board 4 ferry stops before the doors close' });
    this.game.hud.toast('LAST FERRY CHASE', 'Board 4 stops in 4 minutes - fast boards pay double');
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
  }

  private showCrates() {
    for (let i = 0; i < STOPS.length; i++) {
      _m.makeTranslation(STOPS[i][0] - 4, this.stopY[i] + 0.5, STOPS[i][1]);
      this.crates.setMatrixAt(i, _m);
    }
  }

  private markTarget() {
    const [x, z] = STOPS[this.idx];
    this.ring.set(x, this.stopY[this.idx] + 0.06, z, 3.5);
    this.ring.setVisible(true);
    this.blip.x = x; this.blip.z = z;
  }

  private board() {
    if (this.state !== 'active') return;
    const midDep = this.depActive > 0;
    const fast = this.stopT < FAST_PAY_S;
    const pay = fast ? PAY.petty * 2 : PAY.petty;
    this.idx++;
    this.crates.handles[this.idx - 1].setVisible(false);
    if (midDep) {
      this.timeLeft = Math.max(0, this.timeLeft - SPOT_COST);
      this.game.hud.toast(`STOP ${this.idx}/4 BOARDED`, `Mid-departure! -${SPOT_COST}s, +${pay} dollars${fast ? ' (fast double)' : ''}`);
    } else {
      this.game.hud.toast(`STOP ${this.idx}/4 BOARDED`, `+${pay} dollars${fast ? ' (fast double)' : ''}`);
    }
    this.game.bus.emit('cash', { amount: pay, reason: 'last ferry chase board' });
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/success_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    if (this.idx >= STOPS.length) this.finish(true);
    else { this.stopT = 0; this.markTarget(); }
  }

  private finish(ok: boolean, why = '') {
    if (this.state !== 'active') return;
    this.state = 'idle';
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.big, reason: 'last ferry chase complete' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'last-ferry-chase' });
      this.game.hud.toast('CREW ABOARD', `All 4 stops - bonus +${PAY.big} dollars`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'last-ferry-chase' });
      this.game.hud.toast('THE FERRY SAILED', why || 'Out of time - the crew is gone');
    }
    this.clearRun();
    this.cooldown = COOLDOWN;
    this.setHud('');
  }

  private clearRun() {
    this.dynGroup.visible = false;
    this.crates.visible = false;
    this.ring.setVisible(false);
    this.clearCars();
  }

  private updateConductor(dt: number) {
    const k = this.conductor;
    if (!k) return;
    const [tx, tz] = WAYPOINTS[this.condWp];
    const o = k.object;
    const dx = tx - o.position.x, dz = tz - o.position.z;
    const dist = Math.hypot(dx, dz);
    if (dist < 1.2) { this.condWp = (this.condWp + 1) % WAYPOINTS.length; return; }
    const speed = 1.9;
    o.position.x += (dx / dist) * speed * dt;
    o.position.z += (dz / dist) * speed * dt;
    o.position.y = this.ground(o.position.x, o.position.z);
    o.rotation.y = Math.atan2(dx, dz);
    try { k.play('walk', 0); } catch { /* clip loading */ }
    if (this.state !== 'active' || this.spotCd > 0) return;
    const p = this.game.player.position;
    if (Math.hypot(p.x - o.position.x, p.z - o.position.z) < SPOT_R) {
      this.spotCd = 3;
      this.timeLeft = Math.max(0, this.timeLeft - SPOT_COST);
      try { this.game.wanted?.addHeat(50); } catch { /* wanted optional */ }
      this.game.hud.toast('CONDUCTOR CAUGHT YOU', `-${SPOT_COST} seconds, +50 heat`);
      try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    }
  }

  update(dt: number) {
    if (this.disposed) return;
    if (this.cooldown > 0) this.cooldown -= dt;
    if (this.spotCd > 0) this.spotCd -= dt;
    const p = this.game.player?.position;
    if (!p || this.game.dead) {
      if (this.state === 'active') this.finish(false, 'Chase over');
      this.setHud('');
      return;
    }
    this.pollT -= dt;
    if (this.pollT <= 0) {
      this.pollT = 0.25;
      try { this.ferrySeen = typeof (this.game as any).ferries?.debug === 'function'; } catch { this.ferrySeen = false; }
    }
    const cam = this.game.gfx.camera.position;
    const camFar = Math.hypot(cam.x - CX, cam.z - CZ) > NEAR;
    this.group.visible = !camFar;
    if (this.state !== 'active') this.dynGroup.visible = false;
    if (this.state === 'active') {
      this.timeLeft -= dt;
      this.stopT += dt;
      if (this.timeLeft <= 0) { this.finish(false, 'Out of time - the doors closed'); return; }
      this.depAcc += dt;
      if (this.depAcc >= 1) {
        this.depAcc -= 1;
        if (this.depActive > 0) this.depActive -= 1;
        else {
          this.depT -= 1;
          if (this.depT <= 0) {
            this.depT = DEP_PERIOD;
            this.depActive = DEP_WINDOW;
            this.game.shake = Math.max(this.game.shake, 0.2);
            this.game.hud.toast('DEPARTURE!', 'A ferry sails early - boarding now costs 10 seconds');
            try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
          }
        }
      }
      const [lx, lz] = STOPS[this.idx];
      this.setHud(`STOP ${this.idx + 1}/4 - ${Math.ceil(this.timeLeft)}s left - departure ${this.depActive > 0 ? `NOW (${Math.ceil(this.depActive)}s)` : `in ${Math.max(0, Math.ceil(this.depT))}s`}${this.stopT < FAST_PAY_S ? ` - fast double ${Math.ceil(FAST_PAY_S - this.stopT)}s` : ''}`);
      this.blip.x = lx; this.blip.z = lz;
      this.game.frameBlips.push(this.blip);
      if (camFar) return;
      this.updateConductor(dt);
      const inter = (this.game as any).interact;
      if (inter && Math.hypot(p.x - lx, p.z - lz) < BOARD_R) {
        inter.offer({
          id: 'last-ferry-chase-board', x: lx, y: 1, z: lz, r: BOARD_R, priority: 8, hold: HOLD_S, vehicleOk: true,
          label: `Hold to board stop ${this.idx + 1}/4 - ${this.stopT < FAST_PAY_S ? PAY.petty * 2 : PAY.petty} dollars${this.depActive > 0 ? ' (departing! -10s)' : ''}`,
          act: () => this.board(),
        });
      }
      return;
    }
    if (camFar) { this.setHud(''); return; }
    const open = this.hoursOpen();
    if (!open) {
      this.setHud(`LAST FERRY CHASE ${OPEN_H}:00-${CLOSE_H}:00`);
      const inter = (this.game as any).interact;
      if (inter && !this.game.player.vehicle && Math.hypot(p.x - CX, p.z - CZ) < START_R) {
        inter.offer({ id: 'last-ferry-chase-closed', x: CX, y: 1, z: CZ, r: START_R, priority: 3,
          label: `Last Ferry Chase ${OPEN_H}:00-${CLOSE_H}:00`, act: () => this.game.hud.toast('FERRY CLOSED', `Chases run ${OPEN_H}:00-${CLOSE_H}:00`) });
      }
      return;
    }
    if (this.cooldown > 0) { this.setHud(`LAST FERRY CHASE - next sailing (${Math.ceil(this.cooldown)}s)`); return; }
    if (Math.hypot(p.x - CX, p.z - CZ) < 150) this.game.frameBlips.push(this.blip);
    this.setHud(`LAST FERRY CHASE - board 4 stops, bank ${PAY.big} dollars`);
    const inter = (this.game as any).interact;
    if (inter && !this.game.player.vehicle && Math.hypot(p.x - CX, p.z - CZ) < START_R) {
      inter.offer({ id: 'last-ferry-chase-start', x: CX, y: 1, z: CZ, r: START_R, priority: 7,
        label: `Start last ferry chase - 4 stops, ${PAY.big} dollars`, act: () => this.startChase() });
    }
  }

  dispose() {
    this.disposed = true;
    if (this.conductor) { this.dynGroup.remove(this.conductor.object); this.conductor = null; }
    this.clearRun();
    this.game.gfx.scene.remove(this.group);
    this.game.gfx.scene.remove(this.dynGroup);
    for (const g of this.geos) g.dispose();
    this.ring.remove();
    this.crates.dispose();
    this.hud?.remove();
    delete (this.game as any).lastFerryChase;
  }
}

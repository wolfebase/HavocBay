/**
 * S1070 - Tow Hook Heist: unhook it mid-lift.
 * 08:00-18:00 at (-128, 396), in the beach park. On foot, start a
 * 4-minute heist: a tow lorry has 4 cars hooked and lifted. Work each hook
 * for 2 s in blip order for PAY.petty, finish all 4 for PAY.big. The first
 * unhook wakes the tow driver: he returns 40 s later and hunts the player -
 * caught within 3 m costs 10 s and the current car is driven away. Unhooking
 * while wanted pays +25% but adds 25 heat.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { inst, type InstHandle } from '../render/SharedInst';
import { mats } from '../render/Mats';
import { PAY } from './Bank';
import { props } from '../render/PropKit';

const CX = -128, CZ = 396;
const NEAR = 350;
const OPEN_HOUR = 8, CLOSE_HOUR = 18;
const HOLD_S = 2;
const TIME_LIMIT = 240;
const DRIVER_GRACE = 40;
const TOW_KINDS = ['truck-flat', 'delivery-flat', 'truck', 'delivery', 'van'];
const CAR_KINDS = ['sedan', 'muscle', 'suv', 'hatchback-sports', 'sports', 'van'];
const TOW_SPOT = { x: CX, z: CZ - 16, yaw: 0, color: 0xc23a22 };
const CREAM = 0xf2ece0, SEA = 0x5f9a94, WOOD = 0x9a7b58, NAVY = 0x24384e, GRAVEL = 0x8d8578;
function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count, c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3)); return g;
}
const flat = (g: THREE.BufferGeometry) => { const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n; };
function part(g: THREE.BufferGeometry, x: number, y: number, z: number, hex: number, rx = 0, ry = 0, rz = 0) {
  g.rotateX(rx); g.rotateY(ry); g.rotateZ(rz); g.translate(x, y, z); return tint(flat(g), hex);
}
const TARGETS: { x: number; z: number; yaw: number; color: number }[] = [
  { x: CX - 19, z: CZ - 14, yaw: Math.PI / 2, color: 0x2a6fd8 },
  { x: CX + 19, z: CZ - 12, yaw: -Math.PI / 2, color: 0xd8a02a },
  { x: CX - 16, z: CZ + 17, yaw: 0, color: 0x3a8a4a },
  { x: CX + 17, z: CZ + 19, yaw: Math.PI, color: 0x8a3ab0 },
];

interface Slot { car: Vehicle | null; hook: THREE.Group | null; done: boolean; lost: boolean; }

export class TowHookHeist implements System {
  static anchor = { x: CX, z: CZ, r: 90 };

  private group = new THREE.Group();
  private phase: 'idle' | 'heist' = 'idle';
  private slots: Slot[] = [];
  private tow: Vehicle | null = null;
  private idx = 0;
  private unhooked = 0;
  private lost = 0;
  private deadline = 0;
  private driver: CharacterModel | null = null;
  private driverGrace = 0;
  private driverChasing = false;
  private caught = 0;
  private heists = 0;
  private visible = false;
  private disposed = false;
  private startRing: InstHandle;
  private curRing: InstHandle;
  private blip: Blip = { x: CX, z: CZ, color: '#ff8a1e', size: 11 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private hookGeo: THREE.BufferGeometry[] = [];
  private myGeos: THREE.BufferGeometry[] = [];
  private beaconMat = mats.unique({ color: 0x222222, emissive: 0xff8a1e, emissiveIntensity: 1.2 });

  constructor(private game: Game) {
    (game as any).towHookHeist = this;
    this.group.name = 'tow-hook-heist';
    this.buildYard();
    this.startRing = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 4, color: 0xff8a1e, owner: this.group });
    this.curRing = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 3.5, color: 0xffd23f, owner: this.group, visible: false });
    try {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      game.hud.region('bc').appendChild(this.hud);
    } catch { this.hud = null; }
    game.gfx.scene.add(this.group);
    game.bus.on('playerDied', () => { if (!this.disposed) this.endRun('YOU WENT DOWN', 'The tow crew keeps the cars', false); });
    try {
      const phone = (this.game as any).phone;
      if (phone && typeof phone.registerApp === 'function') {
        phone.registerApp({
          key: 'tow-hook', name: 'TOW HOOK', glyph: 'H', bg: '#8a4a1a',
          rows: () => [
            { t: 'Tow yard', s: this.open() ? (this.phase === 'idle' ? `Open 08:00-18:00 - 4 hooks, ${PAY.big} dollars` : `Heist running - ${this.unhooked}/4 unhooked`) : 'Closed 08:00-18:00', c: '#ff8a1e' },
            { t: 'Heists done', s: `${this.heists} - ${this.caught} driver catches`, c: '#3cdc5a' },
          ],
        });
      }
    } catch { /* phone not ready */ }
  }

  debug() {
    return {
      active: this.phase !== 'idle', visible: this.visible, phase: this.phase,
      target: this.phase === 'heist' ? this.idx : -1, unhooked: this.unhooked,
      lost: this.lost, caught: this.caught, heists: this.heists, open: this.open(),
      hasTow: !!this.alive(this.tow), hasDriver: !!this.driver,
      towFleet: !!this.game.feature('TowFleet'),
      secondsLeft: this.phase === 'heist' ? Math.max(0, Math.ceil(this.deadline - this.game.time)) : -1,
      driverGrace: this.phase === 'heist' && this.driver ? Math.max(0, Math.ceil(this.driverGrace)) : -1,
    };
  }

  busy(): boolean { return this.phase !== 'idle'; }

  private open(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= OPEN_HOUR && h < CLOSE_HOUR;
  }

  private alive(v: Vehicle | null): v is Vehicle {
    return !!v && !v.destroyed && this.game.vehicles.includes(v);
  }

  private offer(o: Record<string, unknown>) {
    const it = (this.game as any).interact;
    if (it && typeof it.offer === 'function') it.offer(o);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  // Visitor sees (no run): a restored 1950s tow truck on a gravel ring in the park lawn.
  private buildYard() {
    const P: THREE.BufferGeometry[] = [];
    // Gravel ring: uneven wedge edge around a flatter inner pad, radius ~6.5 m.
    for (let i = 0; i < 16; i++) {
      const a = (i / 16) * Math.PI * 2, r = 6.1 + (i % 3 === 0 ? 0.35 : -0.15);
      P.push(part(new THREE.BoxGeometry(2.6, 0.1, 1.1), CX + Math.cos(a) * r, 0.05, CZ + 4 + Math.sin(a) * r, i % 2 ? GRAVEL : 0x7d766a, 0, -a, 0));
    }
    P.push(part(new THREE.CylinderGeometry(5.8, 5.8, 0.08, 24), CX, 0.04, CZ + 4, 0x9a9182));
    // Four low posts with a chain around the ring.
    for (let i = 0; i < 4; i++) {
      const a = Math.PI / 4 + i * Math.PI / 2;
      P.push(part(new THREE.CylinderGeometry(0.09, 0.11, 0.85, 8), CX + Math.cos(a) * 7, 0.43, CZ + 4 + Math.sin(a) * 7, WOOD));
      P.push(part(new THREE.SphereGeometry(0.14, 8, 6), CX + Math.cos(a) * 7, 0.9, CZ + 4 + Math.sin(a) * 7, 0xd8c98a));
    }
    for (let i = 0; i < 4; i++) {
      const a0 = Math.PI / 4 + i * Math.PI / 2, a1 = a0 + Math.PI / 2, mx = CX + (Math.cos(a0) + Math.cos(a1)) * 3.5, mz = CZ + 4 + (Math.sin(a0) + Math.sin(a1)) * 3.5;
      P.push(part(new THREE.BoxGeometry(4.4, 0.05, 0.05), mx, 0.82, mz, 0x555a60, 0, -Math.atan2(Math.cos(a1) - Math.cos(a0), Math.sin(a1) - Math.sin(a0)) + Math.PI / 2, 0));
    }
    // Restored tow truck, facing east: cream cab, sea-green body, rounded wings, chrome hook and lamp.
    const tx = CX, tz = CZ + 4, ry = 0.35;
    const truck: THREE.BufferGeometry[] = [];
    truck.push(part(new THREE.BoxGeometry(4.6, 0.9, 1.9), 0, 0.85, 0, SEA));
    truck.push(part(new THREE.BoxGeometry(2.1, 1.35, 1.85), 1.7, 1.75, 0, CREAM));
    truck.push(part(new THREE.BoxGeometry(0.12, 0.7, 1.55), 2.78, 1.85, 0, 0x2e4a56)); // windshield
    truck.push(part(new THREE.BoxGeometry(0.12, 0.35, 1.6), 2.78, 1.35, 0, 0xb8c4c2)); // grille
    truck.push(part(new THREE.BoxGeometry(4.8, 0.18, 2.05), 0, 1.32, 0, 0xd8c98a)); // gilt waistline
    truck.push(part(new THREE.BoxGeometry(1.6, 0.55, 1.7), -1.7, 1.55, 0, 0x37424a)); // rear bed
    truck.push(part(new THREE.BoxGeometry(0.9, 0.5, 0.5), -1.2, 1.35, 0, 0x9aa4b0)); // chrome boom base
    for (const s of [-1, 1]) {
      truck.push(part(new THREE.CylinderGeometry(0.52, 0.52, 0.35, 14), 1.65, 0.52, s * 1.05, 0x1d1d1f, Math.PI / 2, 0, 0));
      truck.push(part(new THREE.CylinderGeometry(0.52, 0.52, 0.35, 14), -1.55, 0.52, s * 1.05, 0x1d1d1f, Math.PI / 2, 0, 0));
      truck.push(part(new THREE.BoxGeometry(1.5, 0.28, 0.5), 1.65, 0.72, s * 1.22, CREAM, 0, 0, s * 0.18)); // rounded wing
      truck.push(part(new THREE.BoxGeometry(1.5, 0.28, 0.5), -1.55, 0.72, s * 1.22, CREAM, 0, 0, s * 0.18));
      truck.push(part(new THREE.CylinderGeometry(0.08, 0.08, 0.7, 8), -0.6, 1.0, s * 0.55, 0xc8d0d8, 0, 0, 0.5)); // chrome hook arm
    }
    truck.push(part(new THREE.TorusGeometry(0.28, 0.07, 8, 12, Math.PI * 1.4), -0.95, 0.75, 0.55, 0xd8dee2));
    truck.push(part(new THREE.BoxGeometry(0.5, 0.12, 0.7), 2.85, 1.05, 0, 0xd8dee2)); // front bumper
    const tgeo = mergeGeometries(truck, false);
    truck.forEach((g) => g.dispose());
    if (tgeo) {
      this.myGeos.push(tgeo);
      const m = new THREE.Mesh(tgeo, mats.std({ vertexColors: true, roughness: 0.45, metalness: 0.25 }));
      m.position.set(tx, 0, tz); m.rotation.y = ry; m.castShadow = false; m.receiveShadow = true; this.group.add(m);
    }
    const geo = mergeGeometries(P, false);
    P.forEach((g) => g.dispose());
    if (geo) { this.myGeos.push(geo); const m = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.95 })); m.receiveShadow = true; m.castShadow = false; this.group.add(m); }
    props.add(this.group, 'sign', { x: CX - 8, z: CZ + 25, rotY: 0.4, text: 'TOW\nHOOK', color: NAVY });
    const beacon = new THREE.Mesh(new THREE.SphereGeometry(0.16, 10, 8), this.beaconMat);
    beacon.position.set(tx + 1.7, 2.55, tz - 0.5); beacon.castShadow = false; this.group.add(beacon);
  }

  private makeHook(x: number, z: number, yaw: number): THREE.Group {
    const grp = new THREE.Group();
    grp.position.set(x, 0, z); grp.rotation.y = yaw;
    const chainGeo = new THREE.BoxGeometry(0.09, 0.09, 3.2); this.hookGeo.push(chainGeo);
    const chain = new THREE.Mesh(chainGeo, mats.std({ color: 0x333333, roughness: 0.6, metalness: 0.7 }));
    chain.position.set(0, 0.75, 1.6); chain.castShadow = false;
    const hookGeo = new THREE.TorusGeometry(0.42, 0.09, 8, 14, Math.PI * 1.4); this.hookGeo.push(hookGeo);
    const hook = new THREE.Mesh(hookGeo, mats.std({ color: 0xff8a1e, roughness: 0.45, metalness: 0.5 }));
    hook.position.set(0, 0.75, 3.3); hook.castShadow = false;
    grp.add(chain, hook);
    this.group.add(grp);
    return grp;
  }

  private pickKind(list: string[]): string {
    for (const k of list) if (k in VEHICLE_SPECS) return k;
    return 'sedan';
  }

  private startHeist() {
    if (this.phase !== 'idle' || !this.open()) return;
    if (this.game.player.vehicle || this.game.dead) return;
    const fleet = this.game.feature('TowFleet'); // verified via ?. below; fall back to own spawn either way
    void fleet;
    const towKind = this.pickKind(TOW_KINDS);
    let tow: Vehicle | null = null;
    try { tow = this.game.spawnVehicle(towKind, new THREE.Vector3(TOW_SPOT.x, 0.9, TOW_SPOT.z), TOW_SPOT.yaw, TOW_SPOT.color); } catch { tow = null; }
    if (!tow) { this.game.hud.toast('NO TOW TODAY', 'The lorry is out on a call - try again shortly'); return; }
    tow.input.handbrake = true;
    this.tow = tow;
    this.slots = TARGETS.map((t, i) => {
      const kind = this.pickKind(CAR_KINDS);
      let car: Vehicle | null = null;
      try { car = this.game.spawnVehicle(kind, new THREE.Vector3(t.x, 0.9, t.z), t.yaw, t.color); } catch { car = null; }
      if (car) car.input.handbrake = true;
      return { car, hook: car ? this.makeHook(t.x, t.z, t.yaw) : null, done: false, lost: false };
    });
    if (!this.slots.some((s) => s.car)) { this.endRun('NO CARS TODAY', 'The yard is empty - try again shortly', false); return; }
    this.phase = 'heist'; this.idx = 0; this.unhooked = 0; this.lost = 0; this.caught = 0;
    this.deadline = this.game.time + TIME_LIMIT;
    this.driver = null; this.driverGrace = 0; this.driverChasing = false;
    this.advanceToNext();
    this.game.bus.emit('mission', { kind: 'start', id: 'tow-hook-heist', text: 'Unhook 4 towed cars in order' });
    this.game.bus.emit('toast', { big: 'TOW HOOK HEIST', small: `Unhook 4 cars in 4 minutes - first at the blip, finish for ${PAY.big} dollars` });
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5 }); } catch { /* no audio */ }
  }

  private advanceToNext() {
    while (this.idx < this.slots.length && (!this.slots[this.idx].car || this.slots[this.idx].done || this.slots[this.idx].lost)) this.idx++;
    if (this.idx >= this.slots.length) this.finishHeist();
    else {
      const t = TARGETS[this.idx];
      this.curRing.set(t.x, 0.06, t.z, 3.5); this.curRing.setColor(0xffd23f); this.curRing.setVisible(true);
      this.blip.x = t.x; this.blip.z = t.z; this.blip.color = '#ff8a1e';
    }
  }

  private unhook() {
    if (this.phase !== 'heist' || this.idx >= this.slots.length) return;
    const slot = this.slots[this.idx];
    if (!slot.car || slot.done) return;
    const hot = (this.game.wanted?.level ?? 0) > 0;
    const pay = hot ? Math.round(PAY.petty * 1.25) : PAY.petty;
    slot.done = true; this.unhooked++;
    if (slot.hook) slot.hook.visible = false;
    this.game.bus.emit('cash', { amount: pay, reason: 'tow hook - car unhooked' });
    if (hot) { try { this.game.wanted.addHeat(25); } catch { /* wanted optional */ } }
    this.game.bus.emit('toast', { big: 'UNHOOKED!', small: `+${pay} dollars - ${this.unhooked}/4${hot ? ' (wanted +25%, heat up)' : ''}` });
    try { (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/impactMetal_light_001.ogg', { volume: 0.5 }); } catch { /* no audio */ }
    if (this.unhooked === 1) this.spawnDriver();
    if (this.unhooked >= 4) { this.finishHeist(); return; }
    this.advanceToNext();
  }

  private finishHeist() {
    if (this.phase !== 'heist') return;
    const ok = this.unhooked >= 4;
    if (ok) {
      this.heists++;
      this.game.bus.emit('cash', { amount: PAY.big, reason: 'tow hook heist - complete' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'tow-hook-heist' });
      this.game.bus.emit('toast', { big: 'HEIST BANKED!', small: `All 4 unhooked - +${PAY.big} dollars` });
      try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.6 }); } catch { /* no audio */ }
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'tow-hook-heist' });
      this.game.bus.emit('toast', { big: 'HEIST BUST', small: `Only ${this.unhooked}/4 unhooked - the tow crew wins this one` });
    }
    this.teardownVehicles();
  }

  private spawnDriver() {
    if (this.driver || this.disposed) return;
    try {
      const m = new CharacterModel(MODELS.man);
      m.applyLook(randomLook('worker', false, () => 0.31));
      m.object.position.set(TOW_SPOT.x + 2, 0, TOW_SPOT.z + 2);
      m.object.rotation.y = Math.PI;
      m.whenReady.then(() => { if (!this.disposed) m.play('idle', 0); }).catch(() => {});
      this.group.add(m.object);
      this.driver = m; this.driverGrace = DRIVER_GRACE; this.driverChasing = false;
    } catch { this.driver = null; }
  }

  private catchPlayer() {
    if (this.idx >= this.slots.length) return;
    const slot = this.slots[this.idx];
    this.caught++;
    this.deadline -= 10;
    this.game.bus.emit('toast', { big: 'DRIVER CAUGHT YOU!', small: '10 seconds off the clock - that car is driven away' });
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.5 }); } catch { /* no audio */ }
    if (slot.car && !slot.car.destroyed && this.game.player.vehicle !== slot.car) {
      try { this.game.removeVehicle(slot.car); } catch { /* already gone */ }
    }
    slot.car = null; slot.lost = true; this.lost++;
    if (slot.hook) { slot.hook.visible = false; }
    // Driver re-hooks and walks back to the lorry for another 40 s grace.
    if (this.driver) {
      this.driver.object.position.set(TOW_SPOT.x + 2, 0, TOW_SPOT.z + 2);
      this.driverGrace = DRIVER_GRACE; this.driverChasing = false;
      try { this.driver.whenReady.then(() => { if (!this.disposed) this.driver?.play('idle', 0); }).catch(() => {}); } catch { /* not ready */ }
    }
    this.advanceToNext();
  }

  private endRun(big: string, small: string, _pass = false) {
    if (this.phase === 'idle') return;
    this.game.bus.emit('mission', { kind: 'fail', id: 'tow-hook-heist' });
    this.game.bus.emit('toast', { big, small });
    this.teardownVehicles();
  }

  private teardownVehicles() {
    this.phase = 'idle'; this.idx = 0; this.unhooked = 0; this.lost = 0;
    this.driver = null; this.driverGrace = 0; this.driverChasing = false;
    for (const s of this.slots) {
      if (s.car && !s.car.destroyed && this.game.player.vehicle !== s.car) {
        try { this.game.removeVehicle(s.car); } catch { /* already gone */ }
      }
      if (s.hook) { s.hook.visible = false; }
    }
    this.slots = [];
    if (this.tow && !this.tow.destroyed && this.game.player.vehicle !== this.tow) {
      try { this.game.removeVehicle(this.tow); } catch { /* already gone */ }
    }
    this.tow = null;
    this.curRing.setVisible(false);
    this.startRing.setVisible(true);
    this.setHud('');
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const p = this.game.player.position;
    const camDist = Math.hypot(cam.x - CX, cam.z - CZ);
    this.visible = camDist <= NEAR;
    this.group.visible = this.visible;
    if (!this.visible) { this.setHud(''); return; }
    this.beaconMat.emissiveIntensity = this.phase === 'heist' ? 1.6 + Math.sin(this.game.time * 6) * 1.1 : 0.9;

    if (!this.open()) {
      if (this.phase !== 'idle') this.endRun('YARD CLOSED', 'The 08:00-18:00 window has ended');
      this.curRing.setVisible(false);
      this.startRing.set(CX, 0.06, CZ, 4 + Math.sin(this.game.time * 3) * 0.4);
      this.startRing.setColor(0x777777); this.startRing.setVisible(true);
      this.setHud(Math.hypot(p.x - CX, p.z - CZ) < 16 ? 'TOW HOOK CLOSED · OPENS 08:00' : '');
      return;
    }

    let text = '';
    if (this.phase === 'idle') {
      this.startRing.set(CX, 0.06, CZ, 4 + Math.sin(this.game.time * 3) * 0.4);
      this.startRing.setColor(0xff8a1e); this.startRing.setVisible(true);
      this.curRing.setVisible(false);
      if (!this.game.player.vehicle && !this.game.dead && Math.hypot(p.x - CX, p.z - CZ) < 7) {
        this.offer({
          id: 'tow-hook-start', x: CX, y: 1.2, z: CZ, r: 7, priority: 4,
          label: `Start the tow hook heist - unhook 4 cars, bank ${PAY.big} dollars`,
          act: () => this.startHeist(),
        });
      }
      if (Math.hypot(p.x - CX, p.z - CZ) < 16) text = `TOW HOOK HEIST · 4 CARS · ${PAY.big} DOLLARS · 08:00-18:00`;
    } else {
      const left = this.deadline - this.game.time;
      if (left <= 0) { this.endRun('TIME UP', 'Four minutes gone - the lorry drives on'); return; }
      if (this.idx >= this.slots.length) { this.finishHeist(); return; }
      const t = TARGETS[this.idx];
      this.blip.x = t.x; this.blip.z = t.z; this.blip.color = '#ff8a1e';
      this.game.frameBlips.push(this.blip);
      this.curRing.set(t.x, 0.06, t.z, 3.5 + Math.sin(this.game.time * 4) * 0.3);
      this.curRing.setColor(0xffd23f); this.curRing.setVisible(true);
      if (!this.game.player.vehicle && !this.game.dead && Math.hypot(p.x - t.x, p.z - t.z) < 5.5) {
        const hot = (this.game.wanted?.level ?? 0) > 0;
        this.offer({
          id: `tow-hook-${this.idx}`, x: t.x, y: 1.2, z: t.z, r: 5.5, priority: 5, hold: HOLD_S,
          label: hot ? `Unhook car ${this.idx + 1}/4 - hold ${HOLD_S} s - +${Math.round(PAY.petty * 1.25)} dollars wanted, +heat` : `Unhook car ${this.idx + 1}/4 - hold ${HOLD_S} s - +${PAY.petty} dollars`,
          act: () => this.unhook(),
        });
      }
      const driverTxt = this.driver ? (this.driverChasing ? ' · DRIVER RETURNING!' : ` · DRIVER IN ${Math.max(0, Math.ceil(this.driverGrace))}s`) : '';
      text = `UNHOOK ${this.unhooked + 1}/4 · ${Math.ceil(left)}s LEFT${driverTxt}`;
      this.updateDriver(dt, p);
    }
    this.setHud(text);
  }

  private updateDriver(dt: number, p: THREE.Vector3) {
    if (!this.driver) return;
    const o = this.driver.object;
    try { this.driver.update(dt); } catch { /* not ready yet */ }
    if (this.driverGrace > 0) { this.driverGrace -= dt; return; }
    if (!this.driverChasing) {
      this.driverChasing = true;
      this.game.bus.emit('toast', { big: 'THE DRIVER IS BACK!', small: 'He is hunting you - stay out of his reach' });
      try { this.driver.whenReady.then(() => { if (!this.disposed) this.driver?.play('walk', 0); }).catch(() => {}); } catch { /* not ready */ }
    }
    const dx = p.x - o.position.x, dz = p.z - o.position.z;
    const d = Math.hypot(dx, dz);
    if (d > 3 && d > 0.001) {
      const sp = 4.2 * dt;
      o.position.x += (dx / d) * sp; o.position.z += (dz / d) * sp;
      o.rotation.y = Math.atan2(dx, dz);
    }
    if (d < 3) this.catchPlayer();
  }

  dispose() {
    this.disposed = true;
    this.teardownVehicles();
    this.startRing.remove();
    this.curRing.remove();
    this.hud?.remove();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh && !this.hookGeo.includes(m.geometry)) m.geometry.dispose(); });
    for (const g of this.hookGeo) g.dispose();
    for (const g of this.myGeos) g.dispose();
    this.beaconMat.dispose();
    delete (this.game as any).towHookHeist;
  }
}

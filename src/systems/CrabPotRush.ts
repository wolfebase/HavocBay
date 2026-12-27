/**
 * Crab Pot Rush - push your luck against the shark shadow.
 * Drive the fish truck around the Rust Docks yard at (-451, -369) and
 * scoop up 8 crab pots. Every pot pays, but every pot also makes the
 * shark shadow behind you faster. Bank by holding inside the start pad
 * for 1.5 s - or keep going for a bigger haul. If the shadow touches
 * the truck, the unbanked catch is gone. Entry PAY.petty, 3 minutes,
 * 07:00-21:00. Phone: the stick drives, banking is automatic.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { crowd, type Crowd } from '../render/PeopleKit';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';

const CX = -451, CZ = -369, GY = 0, NEAR = 300;
const OPEN_H = 7, CLOSE_H = 21, RUN_TIME = 180;
const START = { x: CX, z: CZ + 20 };
const POTS: { x: number; z: number }[] = [
  { x: CX - 20, z: CZ - 18 }, { x: CX, z: CZ - 22 }, { x: CX + 20, z: CZ - 18 },
  { x: CX - 22, z: CZ + 2 }, { x: CX + 22, z: CZ + 2 },
  { x: CX - 18, z: CZ + 14 }, { x: CX + 18, z: CZ + 14 }, { x: CX, z: CZ - 2 },
];
const _m = new THREE.Matrix4();
const _c = new THREE.Color();
const _v = new THREE.Vector3();

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count;
  const c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
const flat = (g: THREE.BufferGeometry) => { const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n; };

export class CrabPotRush implements System {
  static anchor = { x: CX, z: CZ, r: 60 };

  private group = new THREE.Group();
  private dyn = new THREE.Group();
  private geos: THREE.BufferGeometry[] = [];
  private pots: InstBatch | null = null;
  private padRing: InstHandle | null = null;
  private sharkShadow: InstHandle | null = null;
  private shark: THREE.Mesh;
  private fin: THREE.Mesh;
  private finMat = mats.uniqueBasic({ color: 0x22333d, transparent: true, opacity: 0.9 });
  private folk: Crowd;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#2ec4b6', size: 10 };

  private active = false;
  private truck: Vehicle | null = null;
  private taken: boolean[] = new Array(POTS.length).fill(false);
  private potValue: number[] = [];
  private haul = 0;
  private bankT = 0;
  private timeLeft = 0;
  private entered = false;
  private enterT = 0;
  private sharkX = CX; private sharkZ = CZ + 24;
  private sharkSpeed = 6;
  private patrolT = 0;
  private runs = 0; private banks = 0; private caught = 0;
  private disposed = false;

  constructor(private game: Game) {
    (game as any).crabPotRush = this;
    this.group.name = 'crab-pot-rush';
    this.dyn.name = 'crab-pot-rush-dyn';
    this.buildStatic();
    this.shark = new THREE.Mesh(new THREE.SphereGeometry(1.6, 12, 8), this.finMat);
    this.shark.scale.set(1.6, 0.22, 2.4);
    this.shark.castShadow = false;
    this.geos.push(this.shark.geometry);
    const finGeo = new THREE.ConeGeometry(0.55, 1.6, 4);
    this.geos.push(finGeo);
    this.fin = new THREE.Mesh(finGeo, mats.std({ color: 0x2e4a5a, roughness: 0.6 }));
    this.fin.castShadow = false;
    this.fin.position.y = 0.8;
    const sharkGroup = new THREE.Group();
    sharkGroup.add(this.shark, this.fin);
    this.dyn.add(sharkGroup);
    this.shark = sharkGroup as unknown as THREE.Mesh; // group follows the shadow below
    this.game.gfx.scene.add(this.group);
    this.game.gfx.scene.add(this.dyn);
    this.padRing = inst.add('ring', { x: START.x, y: GY + 0.06, z: START.z, scale: 4.5, color: 0xff8c42, owner: this.group });
    this.sharkShadow = inst.add('shadow', { x: this.sharkX, y: GY + 0.08, z: this.sharkZ, scale: 4.5, color: 0x101820, owner: this.dyn });
    this.pots = inst.batch('box', POTS.length, { owner: this.group, base: new THREE.Matrix4().makeScale(1.5, 0.9, 1.5) });
    this.refreshPots();
    this.folk = crowd('casual', 5, { owner: this.group });
    for (let i = 0; i < 5; i++) this.folk.setAt(i, START.x - 8 + i * 4, GY, START.z + 5, Math.PI);
    if (game.hud?.region) {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      game.hud.region('bc').appendChild(this.hud);
    }
    const phone = (game as any).phone;
    if (phone && typeof phone.registerApp === 'function') {
      phone.registerApp({
        key: 'crab-pot-rush', name: 'CRABPOT', glyph: 'C', bg: '#2a7d74',
        rows: () => [
          { t: 'Crab Pot Rush', s: this.active ? `${this.taken.filter(Boolean).length}/8 pots - haul ${this.haul} dollars - ${Math.ceil(this.timeLeft)}s` : `${OPEN_H}:00-${CLOSE_H}:00, entry ${PAY.petty}, bank 4+ pots at the pad`, c: '#2ec4b6' },
          { t: this.active ? 'Truck running' : 'Drive the fish truck', s: this.active ? 'Return to the pad to bank' : '8 pots, watch the shark shadow', act: () => { if (!this.disposed) this.start(); } },
        ],
      });
    }
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(false, 'You went down'); });
  }

  busy(): boolean { return this.active; }
  start() { this.begin(); }
  stop(ok = false, why = '') { this.end(ok, why); }
  cancel() { this.end(false, 'Run called off'); }
  abort() { this.end(false, 'Run called off'); }

  debug() {
    return {
      active: this.active, visible: this.group.visible,
      pots: this.taken.filter(Boolean).length, haul: this.haul,
      timeLeft: this.active ? Math.ceil(this.timeLeft) : 0,
      sharkSpeed: Math.round(this.sharkSpeed * 10) / 10,
      hoursOpen: this.hoursOpen(), runs: this.runs, banks: this.banks, caught: this.caught,
    };
  }

  private hoursOpen() { const h = this.game.gfx.timeOfDay; return h >= OPEN_H && h < CLOSE_H; }
  private kind() {
    for (const k of ['delivery', 'hatchback', 'sedan', 'hatchback-sports']) if (k in VEHICLE_SPECS) return k;
    return 'delivery';
  }
  private canSpawn() { return typeof (this.game as any).spawnVehicle === 'function' && this.kind() in VEHICLE_SPECS; }

  private part(g: THREE.BufferGeometry, x: number, y: number, z: number, hex: number, rx = 0, ry = 0, rz = 0) {
    if (!g) return;
    g.rotateX(rx); g.rotateY(ry); g.rotateZ(rz);
    g.translate(x, y, z);
    this.buildParts.push(tint(flat(g), hex));
  }
  private buildParts: THREE.BufferGeometry[] = [];
  private merge(parts: THREE.BufferGeometry[], mat: THREE.Material, parent: THREE.Group) {
    const valid = parts.filter((g) => !!g && !!g.getAttribute?.('position'));
    if (!valid.length) return;
    const merged = mergeGeometries(valid, false);
    valid.forEach((g) => g.dispose());
    if (!merged) return;
    this.geos.push(merged);
    const mesh = new THREE.Mesh(merged, mat);
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    parent.add(mesh);
  }

  private buildStatic() {
    // Yard apron, fish shed, crate walls, barrel rows, fence posts, net racks.
    this.part(new THREE.BoxGeometry(54, 0.12, 54), CX, GY + 0.06, CZ, 0x6e6a5f);
    this.part(new THREE.BoxGeometry(10, 3.6, 5), CX + 22, GY + 1.8, CZ + 22, 0x8a5a3a);
    this.part(new THREE.BoxGeometry(10.6, 0.3, 5.6), CX + 22, GY + 3.75, CZ + 22, 0x39434e);
    this.part(new THREE.BoxGeometry(0.5, 3.6, 5), CX + 22, GY + 1.8, CZ + 22, 0x2e343b);
    for (let i = 0; i < 4; i++) {
      this.part(new THREE.BoxGeometry(1.3, 1.3, 1.3), CX - 23 + i * 1.4, GY + 0.65, CZ - 24, 0x8a5a3a);
      this.part(new THREE.BoxGeometry(1.3, 1.3, 1.3), CX - 23 + i * 1.4, GY + 1.95, CZ - 24, 0x9a6a40);
    }
    for (let i = 0; i < 5; i++) {
      this.part(new THREE.CylinderGeometry(0.55, 0.55, 1.1, 10), CX - 24 + i * 1.5, GY + 0.55, CZ + 8, i % 2 ? 0x2a7d74 : 0xb05a1d);
      this.part(new THREE.BoxGeometry(0.35, 2.4, 0.35), CX - 26 + i * 0.1, GY + 1.2, CZ - 8 + i * 12, 0x39434e);
    }
    this.part(new THREE.BoxGeometry(8, 0.4, 0.4), CX - 26, GY + 2.4, CZ + 4, 0x2a7d74);
    this.part(new THREE.BoxGeometry(6, 0.4, 0.4), CX - 26, GY + 1.4, CZ + 4, 0x2a7d74);
    this.part(new THREE.BoxGeometry(5, 0.12, 4), START.x, GY + 0.14, START.z, 0x5a6670);
    this.merge(this.buildParts, mats.std({ vertexColors: true, roughness: 0.85 }), this.group);
    props.add(this.group, 'gantry', { x: START.x, z: START.z + 6, rotY: 0, text: 'CRAB POT RUSH', color: 0x2ec4b6 });
    props.add(this.group, 'stall', { x: CX - 18, z: CZ + 24, rotY: 0.4, text: 'FISH TRUCKS', color: 0x2a7d74 });
    props.add(this.group, 'neon', { x: CX + 22, y: 4.2, z: CZ + 19.6, text: 'CRAB\nPOT', color: 0x2ec4b6 });
    props.add(this.group, 'crates', { x: CX + 18, z: CZ - 22, rotY: 0.3, color: 0x8a5a3a });
    props.add(this.group, 'barrels', { x: CX - 20, z: CZ - 20, rotY: 0.2, color: 0x2a7d74 });
    props.add(this.group, 'lamp', { x: CX - 26, z: CZ + 26 });
    props.add(this.group, 'floodlight', { x: CX + 26, z: CZ + 26, rotY: -Math.PI / 2, color: 0xfff2c0 });
    props.add(this.group, 'cones', { x: CX - 6, z: CZ + 24, color: 0x2ec4b6 });
  }

  private refreshPots() {
    if (!this.pots) return;
    for (let i = 0; i < POTS.length; i++) {
      _m.makeTranslation(POTS[i].x, GY + 0.45, POTS[i].z);
      this.pots.setMatrixAt(i, _m);
      this.pots.setColorAt(i, _c.setHex(this.taken[i] ? 0x3cdc5a : 0x2ec4b6));
    }
  }

  private begin() {
    if (this.active || this.disposed || this.game.dead) return;
    if (!this.hoursOpen()) { this.game.hud.toast('CRAB POT RUSH CLOSED', `Trucks run ${OPEN_H}:00-${CLOSE_H}:00`); return; }
    if (this.game.player.vehicle) { this.game.hud.toast('GET OUT FIRST', 'Leave your vehicle at the pad'); return; }
    if (!this.canSpawn()) { this.game.hud.toast('NO TRUCK', 'No fish truck is available here'); return; }
    if (!charge(this.game, PAY.petty, 'crab pot rush entry')) { this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars entry`); return; }
    try { this.truck = this.game.spawnVehicle(this.kind(), new THREE.Vector3(START.x, GY + 0.9, START.z), 0, 0x2a7d74); } catch { this.truck = null; }
    if (!this.truck) return;
    this.truck.input.handbrake = true;
    this.active = true; this.runs++;
    this.entered = false; this.enterT = 15;
    this.taken = new Array(POTS.length).fill(false);
    this.potValue = POTS.map(() => 60 + Math.floor(Math.random() * 81));
    this.haul = 0; this.bankT = 0; this.timeLeft = RUN_TIME;
    this.sharkX = START.x; this.sharkZ = START.z + 14; this.sharkSpeed = 6;
    this.refreshPots();
    this.game.bus.emit('mission', { kind: 'start', id: 'crab-pot-rush', text: 'Scoop the pots, beat the shark shadow' });
    this.game.hud.toast('CRAB POT RUSH', `Get in the truck - ${POTS.length} pots, bank 4+ at the pad`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5, position: new THREE.Vector3(START.x, 1, START.z) });
  }

  private end(ok: boolean, why: string) {
    if (!this.active) return;
    this.active = false;
    this.setHud('');
    if (ok) {
      this.banks++;
      const hot = (this.game.wanted?.level ?? 0) >= 2;
      const pay = Math.round(this.haul * (hot ? 1.5 : 1));
      if (pay > 0) this.game.bus.emit('cash', { amount: pay, reason: 'crab pot rush' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'crab-pot-rush' });
      this.game.hud.toast('HAUL BANKED', `+${pay} dollars for ${this.taken.filter(Boolean).length} pots${hot ? ' - hot haul, cops look away' : ''}`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'crab-pot-rush' });
      if (why) this.game.hud.toast('CRAB POT RUSH OVER', why);
    }
    this.removeTruck();
  }

  private removeTruck() {
    if (this.truck && !this.truck.destroyed && this.game.player.vehicle !== this.truck) this.game.removeVehicle(this.truck);
    this.truck = null;
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private moveShark(dt: number, tx: number, tz: number, speed: number) {
    const dx = tx - this.sharkX, dz = tz - this.sharkZ;
    const d = Math.hypot(dx, dz);
    if (d > 0.01) {
      const step = Math.min(d, speed * dt);
      this.sharkX += (dx / d) * step;
      this.sharkZ += (dz / d) * step;
    }
    this.shark.position.set(this.sharkX, GY + 0.35, this.sharkZ);
    this.shark.rotation.y = Math.atan2(dx, dz);
    this.sharkShadow?.set(this.sharkX, GY + 0.08, this.sharkZ, 4.5);
  }

  update(dt: number) {
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    this.group.visible = dx * dx + dz * dz < NEAR * NEAR;
    this.dyn.visible = this.group.visible;
    if (!this.active) {
      this.setHud('');
      // Idle patrol: the shadow circles the yard so the place reads alive.
      this.patrolT += d;
      this.moveShark(d, CX + Math.cos(this.patrolT * 0.25) * 18, CZ + Math.sin(this.patrolT * 0.25) * 18, 4);
      const p = this.game.player.position;
      if (this.group.visible && !this.game.player.vehicle && !this.game.dead
        && (p.x - START.x) ** 2 + (p.z - START.z) ** 2 < 49) {
        (this.game as any).interact?.offer({
          id: 'crab-pot-rush-start', x: START.x, y: 1, z: START.z, r: 6, priority: 3,
          label: `Play CRAB POT RUSH - ${PAY.petty} dollars`, act: () => this.begin(),
        });
        this.game.frameBlips.push(this.blip);
      }
      return;
    }
    const v = this.game.player.vehicle;
    if (!this.truck || this.truck.destroyed) { this.end(false, 'The truck vanished'); return; }
    if (v === this.truck) this.entered = true;
    else if (this.entered) { this.end(false, 'You left the truck'); return; }
    else { this.enterT -= d; if (this.enterT <= 0) { this.end(false, 'Get in the truck'); return; } }
    if (this.game.dead) { this.end(false, 'You went down'); return; }
    this.game.frameBlips.push(this.blip);
    // Pots: drive over one to scoop it; each one quickens the shadow.
    const p = this.truck.position;
    let scooped = false;
    for (let i = 0; i < POTS.length; i++) {
      if (this.taken[i]) continue;
      if ((p.x - POTS[i].x) ** 2 + (p.z - POTS[i].z) ** 2 < 2.6 * 2.6) {
        this.taken[i] = true; this.haul += this.potValue[i]; scooped = true;
        this.sharkSpeed = Math.min(16, 6 + this.taken.filter(Boolean).length * 1.1);
        this.folk.act(-1, 'cheer');
        this.game.hud.toast('POT SCOOPED', `+${this.potValue[i]} dollars - shadow speed ${this.sharkSpeed.toFixed(1)} m/s`);
        (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/impactBell_heavy_002.ogg', { volume: 0.5, position: _v.copy(p) });
      }
    }
    if (scooped) this.refreshPots();
    // Shark shadow hunts the truck.
    this.moveShark(d, p.x, p.z, this.sharkSpeed);
    if ((p.x - this.sharkX) ** 2 + (p.z - this.sharkZ) ** 2 < 3.5 * 3.5) {
      this.caught++;
      this.end(false, 'The shark shadow caught the truck - catch lost');
      return;
    }
    // Banking: hold inside the start pad.
    if ((p.x - START.x) ** 2 + (p.z - START.z) ** 2 < 4.5 * 4.5 && this.entered) {
      this.bankT += d;
      if (this.bankT >= 1.5) {
        if (this.taken.filter(Boolean).length < 4) this.end(false, 'Banked too early - need 4+ pots');
        else this.end(true, '');
        return;
      }
    } else this.bankT = Math.max(0, this.bankT - d * 2);
    if (this.entered) {
      this.timeLeft -= d;
      if (this.timeLeft <= 0) { this.end(false, 'Out of time - the tide took the catch'); return; }
    }
    const n = this.taken.filter(Boolean).length;
    this.setHud(this.entered
      ? `POTS ${n}/8 - HAUL ${this.haul} - ${Math.ceil(this.timeLeft)}s - ${n >= 4 ? `BANKING ${Math.max(0, 1.5 - this.bankT).toFixed(1)}s` : 'NEED 4+ TO BANK'}`
      : `GET IN THE TRUCK - ${Math.ceil(this.enterT)}s`);
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.removeTruck();
    this.folk.dispose();
    this.pots?.dispose();
    this.padRing?.remove();
    this.sharkShadow?.remove();
    this.game.gfx.scene.remove(this.group);
    this.game.gfx.scene.remove(this.dyn);
    for (const g of this.geos) g.dispose();
    this.finMat.dispose();
    this.hud?.remove();
    delete (this.game as any).crabPotRush;
  }
}

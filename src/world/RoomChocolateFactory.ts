/**
 * Chocolate Factory, Palm Flats (369, -287, ground y 0): a stucco front with a
 * copper drip pipe and a CHOCOLATE neon. The drip picks the mould: it slides
 * along the pipe and falls on its own beat into the mould row on the bench.
 * Drip Set shift: PAY.petty starts 120 s; set a mould under the falling drip
 * (tap offers) - a filled mould counts, a dry landing costs 10 s, 6 filled
 * moulds pay PAY.job.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import RAPIER from '@dimforge/rapier3d-compat';
import type { Game, System } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from '../systems/Bank';
import { charge } from '../core/Wallet';
import type { Vehicle } from '../entities/Vehicle';

const CX = 369, CZ = -287;
const FRONT_Z = CZ + 7; // south face, toward the show spot at z -274
const BENCH_Z = CZ + 7; // bench just south of the face
const PIPE_Y = 3.15, PIPE_Z = CZ + 7.3;
const SLOT_X: number[] = [];
for (let i = 0; i < 6; i++) SLOT_X.push(CX - 7.5 + i * 3);
const SHIFT_LEN = 120, CYCLE = 3.2, FALL_AT = 2.4, FALL_LEN = 0.45;
const STUCCO = 0xf3e6d0, CORAL = 0xe86a4a, COPPER = 0xb87333, TURQ = 0x2fb3a6;
const SAND = 0xdcc39a, STEEL = 0x5a666e, DARK = 0x2a1c10, GLASS = 0x9ad8e0, GOLD = 0xffc85a;

const _col = new THREE.Color();
function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.attributes.position.count;
  const c = new Float32Array(n * 3);
  _col.setHex(hex);
  for (let i = 0; i < n; i++) { c[i * 3] = _col.r; c[i * 3 + 1] = _col.g; c[i * 3 + 2] = _col.b; }
  g.setAttribute('color', new THREE.BufferAttribute(c, 3));
  return g;
}
function part(list: THREE.BufferGeometry[], g: THREE.BufferGeometry, hex: number, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0) {
  if (rx) g.rotateX(rx); if (ry) g.rotateY(ry); if (rz) g.rotateZ(rz);
  g.translate(x, y, z);
  list.push(tint(g.toNonIndexed(), hex));
}

export class RoomChocolateFactory implements System {
  static anchor = { x: CX, z: CZ, r: 55 };
  private group = new THREE.Group();
  private disposed = false;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private ring: InstHandle;
  private lampMat!: THREE.MeshStandardMaterial;
  private vcMat!: THREE.MeshStandardMaterial;
  private drip!: THREE.Mesh;
  private nozzle!: THREE.Mesh;
  private nozzleX = CX;
  private lastNozzleX = NaN;
  private lastDripVis = false; private lastDripX = NaN; private lastDripY = NaN; private lastDripS = -1;
  private lastLampI = -1;
  private ringSet = false; private lastRingX = NaN; private lastRingCol = -1;
  private trays: THREE.Mesh[] = [];
  private fills: THREE.Mesh[] = [];
  private setMould = new Array(6).fill(false);
  private car: Vehicle | null = null;
  private benchCol: RAPIER.Collider | null = null;
  private myGeos: THREE.BufferGeometry[] = [];
  private visible = true;
  private blip = { x: CX, z: CZ, color: '#ffc85a', size: 8 };
  private shift = false;
  private left = 0;
  private filled = 0;
  private cycleT = 0;
  private target = 0;
  private landed = false;
  private flashT = 0;
  private ringX = CX;
  private ringCol = 0xffc85a;

  constructor(private game: Game) {
    (game as any).chocolate = this;
    this.group.name = 'chocolate-factory';
    this.game.gfx.scene.add(this.group);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.hud.style.display = 'none';
    game.hud.region('bc').appendChild(this.hud);
    this.build();
    this.ring = inst.add('ring', { x: CX, y: 0.05, z: BENCH_Z + 1, scale: 1.5, color: GOLD, owner: this.group });
    this.spawnCar();
  }

  busy() { return this.shift; }

  debug() {
    return { active: this.shift, visible: this.visible, x: CX, z: CZ, filled: this.filled, target: this.target,
      left: Math.round(this.left), shift: this.shift, tod: +this.game.gfx.timeOfDay.toFixed(2) };
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }
  private setVis(m: THREE.Mesh, v: boolean) { if (m.visible !== v) m.visible = v; }
  private setRing(x: number, col: number) {
    if (this.ringSet && x === this.lastRingX && col === this.lastRingCol) return;
    this.ringSet = true; this.lastRingX = x; this.lastRingCol = col;
    this.ring.set(x, 0.05, BENCH_Z + 1, 1.5); this.ring.setColor(col);
  }
  private setDrip(vis: boolean, x: number, y: number, s: number) {
    if (vis && Math.abs(x - this.lastDripX) < 0.001 && Math.abs(y - this.lastDripY) < 0.001 && Math.abs(s - this.lastDripS) < 0.001) return;
    if (!vis && !this.lastDripVis) return;
    this.lastDripVis = vis; this.lastDripX = x; this.lastDripY = y; this.lastDripS = s;
    this.setVis(this.drip, vis);
    if (vis) { this.drip.scale.setScalar(s); this.drip.position.set(x, y, PIPE_Z); }
  }

  private build() {
    const p: THREE.BufferGeometry[] = [];
    // Stucco block and coral trim; the south face carries the front.
    part(p, new THREE.BoxGeometry(18, 4.6, 12), STUCCO, CX, 2.3, CZ);
    part(p, new THREE.BoxGeometry(18.3, 0.25, 12.3), CORAL, CX, 4.62, CZ);
    part(p, new THREE.BoxGeometry(18.3, 0.35, 0.25), CORAL, CX, 4.3, FRONT_Z + 0.1);
    part(p, new THREE.BoxGeometry(18.3, 0.18, 0.2), GOLD, CX, 0.35, FRONT_Z + 0.1);
    for (const u of [-8.5, -4.25, 4.25, 8.5]) part(p, new THREE.BoxGeometry(0.6, 4.6, 0.2), SAND, CX + u, 2.3, FRONT_Z + 0.08);
    // Door, windows and a turquoise awning over the bench.
    part(p, new THREE.BoxGeometry(1.4, 2.4, 0.15), DARK, CX - 6.5, 1.2, FRONT_Z + 0.12);
    part(p, new THREE.BoxGeometry(0.18, 0.18, 0.2), GOLD, CX - 6.15, 1.2, FRONT_Z + 0.22);
    for (const u of [-2.5, 2.5, 6.5]) part(p, new THREE.BoxGeometry(2, 1.3, 0.12), GLASS, CX + u, 2.6, FRONT_Z + 0.1);
    for (let i = 0; i < 6; i++) part(p, new THREE.BoxGeometry(3, 0.1, 1.8), i % 2 ? CORAL : STUCCO, CX - 7.5 + i * 3, 3.55, FRONT_Z + 0.9, 0.35);
    // Copper pipe along the front, with hangers and a roof chimney.
    part(p, new THREE.CylinderGeometry(0.14, 0.14, 18, 10), COPPER, CX, PIPE_Y, PIPE_Z, 0, 0, Math.PI / 2);
    for (const u of [-7.5, 0, 7.5]) part(p, new THREE.BoxGeometry(0.14, 0.5, 0.14), STEEL, CX + u, PIPE_Y + 0.3, PIPE_Z);
    part(p, new THREE.BoxGeometry(1.2, 2.6, 1.2), CORAL, CX - 6, 5.9, CZ - 3);
    part(p, new THREE.BoxGeometry(1.5, 0.25, 1.5), STUCCO, CX - 6, 7.3, CZ - 3);
    // Bench under the pipe: steel frame, wooden top, one slot per mould.
    part(p, new THREE.BoxGeometry(18.6, 0.12, 1.5), 0x8a6a42, CX, 1.05, BENCH_Z);
    for (const u of [-8.6, -4.3, 0, 4.3, 8.6]) part(p, new THREE.BoxGeometry(0.14, 1.05, 1.3), STEEL, CX + u, 0.52, BENCH_Z);
    for (let i = 0; i < 6; i++) part(p, new THREE.BoxGeometry(2.4, 0.04, 1.2), SAND, SLOT_X[i], 1.13, BENCH_Z);
    // Cooling tunnel behind the bench, prize wall on the east face: all standing
    // parts live in the one vertex-colour merge below.
    part(p, new THREE.BoxGeometry(13, 0.8, 0.9), STEEL, CX, 2.05, CZ + 6.0);
    for (let i = 0; i < 6; i++) part(p, new THREE.BoxGeometry(1.7, 0.12, 1.0), i % 2 ? DARK : COPPER, CX - 5 + i * 2, 2.55, CZ + 6.0);
    for (const u of [-5.8, 5.8]) part(p, new THREE.BoxGeometry(0.15, 2.05, 0.8), STEEL, CX + u, 1.02, CZ + 6.0);
    part(p, new THREE.BoxGeometry(6, 2.2, 0.15), SAND, CX + 9.15, 2.3, CZ + 1, 0, Math.PI / 2);
    part(p, new THREE.BoxGeometry(6.2, 0.18, 0.2), GOLD, CX + 9.15, 3.5, CZ + 1, 0, Math.PI / 2);
    part(p, new THREE.BoxGeometry(6.2, 0.18, 0.2), GOLD, CX + 9.15, 1.1, CZ + 1, 0, Math.PI / 2);
    for (const dz of [-1.5, 0, 1.5]) part(p, new THREE.CylinderGeometry(0.38, 0.38, 0.08, 12), GOLD, CX + 9.25, 2.4, CZ + 1 + dz, 0, 0, Math.PI / 2);
    for (const dz of [-1.5, 0, 1.5]) part(p, new THREE.CylinderGeometry(0.22, 0.22, 0.1, 12), CORAL, CX + 9.3, 2.4, CZ + 1 + dz, 0, 0, Math.PI / 2);
    const geo = mergeGeometries(p, false);
    p.forEach((g) => g.dispose());
    this.vcMat = mats.std({ vertexColors: true, roughness: 0.85 });
    if (geo) {
      this.myGeos.push(geo);
      const front = new THREE.Mesh(geo, this.vcMat);
      front.name = 'chocolate-front'; front.receiveShadow = true;
      front.matrixAutoUpdate = false; front.updateMatrix();
      this.group.add(front);
    }
    // Nozzle that slides along the copper pipe (vertex-colour material).
    const nGeo = tint(new THREE.CylinderGeometry(0.16, 0.2, 0.4, 10).toNonIndexed(), COPPER);
    this.myGeos.push(nGeo);
    this.nozzle = new THREE.Mesh(nGeo, this.vcMat);
    this.nozzle.position.set(CX, PIPE_Y - 0.25, PIPE_Z);
    this.group.add(this.nozzle);
    // Pipe lamp: the one glow material.
    this.lampMat = mats.unique({ color: 0xffe0a0, emissive: 0xffb84d, emissiveIntensity: 1 });
    const lampGeo = new THREE.SphereGeometry(0.16, 10, 8);
    this.myGeos.push(lampGeo);
    const lamp = new THREE.Mesh(lampGeo, this.lampMat);
    lamp.position.set(CX, PIPE_Y - 0.45, PIPE_Z); lamp.name = 'chocolate-pipe-lamp';
    this.group.add(lamp);
    // The falling drip, and the mould trays / fills for the six slots.
    const dripGeo = tint(new THREE.SphereGeometry(0.17, 12, 10).toNonIndexed(), 0x4a2410);
    this.myGeos.push(dripGeo);
    this.drip = new THREE.Mesh(dripGeo, this.vcMat);
    this.drip.visible = false; this.drip.name = 'chocolate-drip';
    this.group.add(this.drip);
    const trayGeo = tint(new THREE.BoxGeometry(0.9, 0.16, 0.6).toNonIndexed(), 0x8a6a42);
    const fillGeo = tint(new THREE.CylinderGeometry(0.3, 0.3, 0.1, 12).toNonIndexed(), 0x6b3a18);
    this.myGeos.push(trayGeo, fillGeo);
    for (let i = 0; i < 6; i++) {
      const tray = new THREE.Mesh(trayGeo, this.vcMat);
      tray.position.set(SLOT_X[i], 1.2, BENCH_Z); tray.visible = false; this.trays.push(tray); this.group.add(tray);
      const fill = new THREE.Mesh(fillGeo, this.vcMat);
      fill.position.set(SLOT_X[i], 1.32, BENCH_Z); fill.visible = false; this.fills.push(fill); this.group.add(fill);
    }
    // PropKit dressing: six props, front only.
    props.add(this.group, 'neon', { x: CX, y: 4.15, z: FRONT_Z + 0.25, text: 'CHOCOLATE', color: 0xff9a3a, scale: 1.6 });
    props.add(this.group, 'lamp', { x: CX - 10.5, z: CZ + 9.5, color: 0xffd98a });
    props.add(this.group, 'stall', { x: CX - 10.5, z: CZ + 10.5, rotY: 0.12, text: 'COCOA', color: 0x2fb3a6 });
    props.add(this.group, 'desk', { x: CX + 10.5, z: CZ + 9.5, rotY: Math.PI, text: 'MOULDS', color: 0xffc85a });
    props.add(this.group, 'floodlight', { x: CX + 10.5, z: CZ + 10.5, rotY: -0.1, color: 0xfff0c0 });
    props.add(this.group, 'crates', { x: CX - 10.5, z: CZ + 12.5, rotY: -0.15, color: 0x8a6a42 });
    try {
      this.benchCol = this.game.world.createCollider(
        RAPIER.ColliderDesc.cuboid(9.3, 0.55, 0.75).setTranslation(CX, 0.55, BENCH_Z));
    } catch { /* collider optional */ }
  }

  private spawnCar() {
    try {
      const v = this.game.spawnVehicle('sedan', new THREE.Vector3(403.5, 0.9, CZ), 0, 0xd84a3a);
      v.input.handbrake = true;
      this.car = v;
    } catch { this.car = null; }
  }

  private pickTarget() {
    let t = this.target;
    while (t === this.target) t = Math.floor(Math.random() * 6);
    this.target = t;
    this.ringX = SLOT_X[t];
    if (this.flashT <= 0) this.ringCol = 0xffc85a;
  }

  private startShift() {
    if (this.shift || this.game.dead) return;
    if (!charge(this.game, PAY.petty, 'chocolate drip shift')) {
      this.game.hud.toast('DRIP SHIFT', `${PAY.petty} dollars needed to start`);
      return;
    }
    this.shift = true; this.left = SHIFT_LEN; this.filled = 0; this.cycleT = 0; this.landed = false;
    this.setMould.fill(false);
    for (const m of this.trays) this.setVis(m, false);
    for (const m of this.fills) this.setVis(m, false);
    this.target = -1; this.pickTarget();
    this.game.bus.emit('toast', { big: 'DRIP SHIFT', small: `Set 6 moulds under the drip - ${PAY.job} dollars` });
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, BENCH_Z) });
  }

  private endShift(ok: boolean) {
    if (!this.shift) return;
    this.shift = false; this.setHud('');
    this.setDrip(false, 0, 0, 0);
    for (const m of this.trays) this.setVis(m, false);
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'chocolate drip shift' });
      this.game.bus.emit('toast', { big: 'SIX MOULDS FILLED', small: `${PAY.job} dollars paid` });
    } else if (this.filled > 0) {
      this.game.bus.emit('toast', { big: 'SHIFT OVER', small: `Only ${this.filled}/6 moulds - no pay` });
    }
  }

  private setMouldAt(i: number) {
    if (!this.shift || this.setMould[i]) return;
    this.setMould[i] = true;
    this.setVis(this.trays[i], true);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/drop_002.ogg', { volume: 0.45, position: new THREE.Vector3(SLOT_X[i], 1, BENCH_Z) });
  }

  private landDrip() {
    this.landed = true;
    this.setDrip(false, 0, 0, 0);
    if (!this.shift) return;
    if (this.setMould[this.target]) {
      this.filled++;
      this.setVis(this.fills[this.target], true);
      this.setHud(`FILLED ${this.filled}/6 - ${Math.ceil(this.left)} s left`);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(SLOT_X[this.target], 1, BENCH_Z) });
      if (this.filled >= 6) { this.endShift(true); return; }
    } else {
      this.left -= 10;
      this.flashT = 0.7; this.ringCol = 0xff4433;
      this.game.bus.emit('toast', { big: 'DRY MOULD', small: 'No mould under the drip - 10 seconds lost' });
    }
    this.setMould.fill(false);
    for (const m of this.trays) this.setVis(m, false);
  }

  private stepDrip(d: number, t: number) {
    this.cycleT += d;
    const len = this.shift ? CYCLE : CYCLE + 0.4;
    if (this.cycleT >= len) {
      this.cycleT = 0; this.landed = false;
      if (this.shift) this.pickTarget();
      else this.target = Math.floor(Math.random() * 6);
    }
    const tx = SLOT_X[this.target];
    this.nozzleX += (tx - this.nozzleX) * Math.min(1, d * 4);
    if (Math.abs(this.nozzleX - this.lastNozzleX) > 0.001) { this.lastNozzleX = this.nozzleX; this.nozzle.position.x = this.nozzleX; }
    const falling = this.cycleT >= FALL_AT && this.cycleT < FALL_AT + FALL_LEN;
    if (this.cycleT < FALL_AT) {
      this.setDrip(true, this.nozzleX, PIPE_Y - 0.55, 0.3 + 0.7 * (this.cycleT / FALL_AT));
    } else if (falling) {
      const k = (this.cycleT - FALL_AT) / FALL_LEN;
      this.setDrip(true, this.nozzleX, PIPE_Y - 0.55 - k * (PIPE_Y - 0.55 - 1.2), 1);
    } else {
      this.setDrip(false, 0, 0, 0);
      if (!this.landed && this.cycleT >= FALL_AT + FALL_LEN) this.landDrip();
    }
    const lampI = this.shift ? (falling ? 2.2 : 1.2 + Math.sin(t * 5) * 0.35) : 0.9 + Math.sin(t * 2.2) * 0.25;
    if (Math.abs(lampI - this.lastLampI) > 0.01) { this.lastLampI = lampI; this.lampMat.emissiveIntensity = lampI; }
    if (this.flashT > 0) this.flashT -= d;
    if (this.flashT <= 0 && this.ringCol !== 0xffc85a) this.ringCol = 0xffc85a;
  }

  update(dt: number) {
    if (Math.hypot(this.game.gfx.camera.position.x - CX, this.game.gfx.camera.position.z - CZ) > 300) return;
    if (this.disposed) return;
    this.visible = true;
    const d = Math.min(dt, 0.05);
    const p = this.game.player.position;
    const pd = Math.hypot(p.x - CX, p.z - CZ);
    if (pd < 150) this.game.frameBlips.push(this.blip);
    this.stepDrip(d, this.game.time);
    if (this.shift) {
      this.left -= d;
      if (this.left <= 0 || this.game.player.vehicle || this.game.dead || pd > 40) { this.endShift(false); return; }
      this.setHud(`MOULDS ${this.filled}/6 - drip at slot ${this.target + 1} - ${Math.ceil(this.left)} s`);
      // Tap / E offers at every slot: set a mould before the drip lands.
      const inter = (this.game as any).interact;
      if (inter) for (let i = 0; i < 6; i++) {
        const dx = p.x - SLOT_X[i], dz = p.z - (BENCH_Z + 1.2);
        if (dx * dx + dz * dz < 2.6 * 2.6)
          inter.offer({ id: `choc-mould-${i}`, x: SLOT_X[i], y: 1, z: BENCH_Z + 1.2, r: 2.6, priority: 4,
            label: i === this.target ? 'Set mould under the drip' : 'Set mould here', act: () => this.setMouldAt(i) });
      }
      this.setRing(this.ringX, this.ringCol);
      return;
    }
    this.setHud('');
    this.setRing(CX, 0xffc85a);
    if (!this.game.player.vehicle && !this.game.dead && Math.hypot(p.x - CX, p.z - (BENCH_Z + 1.2)) < 3.6)
      (this.game as any).interact?.offer({ id: 'choc-drip-shift', x: CX, y: 1, z: BENCH_Z + 1.2, r: 3.6, priority: 3,
        label: `Drip shift - ${PAY.petty} dollars, ${PAY.job} for 6 moulds`, act: () => this.startShift() });
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.shift = false;
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) {
      try { this.game.removeVehicle(this.car); } catch { /* already gone */ }
    }
    this.car = null;
    if (this.benchCol) { try { this.game.world.removeCollider(this.benchCol, false); } catch { /* already gone */ } this.benchCol = null; }
    this.ring.remove();
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    if (this.lampMat) this.lampMat.dispose();
    this.hud?.remove();
    delete (this.game as any).chocolate;
  }
}

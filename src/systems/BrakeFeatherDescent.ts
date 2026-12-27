import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { Bike, BIKE_SPECS } from '../entities/Bike';

// S2141 - Brake Feather Descent. One brake, feathered not locked: hold it too long and the
// wheels lock, skid you wide and cost 10 seconds; coast in and you run the hairpin and cost
// 10 seconds. Dab it between corners, let the slope carry you, and the least-braked descent
// wins the feather bonus. Four hairpins, five minutes, PAY.gig.
const CX = 1540, CZ = 555;
const PAD = { x: 1540, z: 555 }; // 12 m off the switchback track
const NEAR = 300;
const OPEN_FROM = 9, OPEN_TO = 17;
const RUN_TIME = 300;
const PENALTY = 10;
// Switchbacks: east leg, then hairpins zig-zagging south down the ridge.
const WAY: { x: number; z: number }[] = [
  { x: 1548, z: 548 }, { x: 1600, z: 540 }, { x: 1612, z: 600 }, { x: 1560, z: 608 },
  { x: 1548, z: 668 }, { x: 1600, z: 676 }, { x: 1612, z: 736 }, { x: 1560, z: 744 },
];
const _m = new THREE.Matrix4();
const _c = new THREE.Color();
const _v = new THREE.Vector3();

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count;
  const col = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = col.r; a[i * 3 + 1] = col.g; a[i * 3 + 2] = col.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
const part = (g: THREE.BufferGeometry, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0, hex = 0xffffff) => {
  g.rotateX(rx); g.rotateY(ry); g.rotateZ(rz); g.translate(x, y, z);
  if (g.index) g = g.toNonIndexed(); g.deleteAttribute('uv');
  return tint(g, hex);
};
const box = (w: number, h: number, d: number, x: number, y: number, z: number, hex: number, ry = 0) =>
  part(new THREE.BoxGeometry(w, h, d), x, y, z, 0, ry, 0, hex);

export class BrakeFeatherDescent implements System {
  static anchor = { x: CX, z: CZ, r: 150 };
  private group = new THREE.Group();
  private bike = new THREE.Group(); // the one bike: parked at the pad, riding when a descent is live
  private wheelF!: THREE.Mesh;
  private wheelR!: THREE.Mesh;
  private hairpins!: InstBatch;
  private finishRing!: InstHandle;
  private startRing!: InstHandle;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: PAD.x, z: PAD.z, color: '#ff9a3c', size: 8 };
  private running = false;
  private disposed = false;
  private base = 69;
  private segLens: number[] = [];
  private totalLen = 1;
  private hairpinS: number[] = []; // distance along course at hairpins 1..4 (WAY[1..4])
  private checked: boolean[] = [false, false, false, false];
  private s = 0; private speed = 0; private offset = 0; private yaw = 0;
  private left = RUN_TIME; private cleared = 0; private skids = 0; private runIns = 0;
  private brakeTime = 0; private brakeHold = 0; private brakeTap = 0;
  private checkT = 0; private lockCd = 0;
  private displayBike: Bike | null = null;
  private displayVehicle: unknown = null;
  private myGeos: THREE.BufferGeometry[] = [];

  constructor(private game: Game) {
    (game as any).brakeFeatherDescent = this;
    this.group.name = 'brake-feather-descent';
    this.base = this.ground(CX, CZ);
    for (let i = 1; i < WAY.length; i++) {
      const len = Math.hypot(WAY[i].x - WAY[i - 1].x, WAY[i].z - WAY[i - 1].z);
      this.segLens.push(len); this.totalLen += len;
    }
    let acc = 0;
    for (let i = 0; i < 4; i++) { acc += this.segLens[i]; this.hairpinS.push(acc); }
    if (this.game.hud) {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      this.game.hud.region('bc').appendChild(this.hud);
    }
    this.buildBike();
    this.buildSite();
    this.buildHairpins();
    this.game.gfx.scene.add(this.group);
    this.game.gfx.scene.add(this.bike);
    this.parkBike();
    this.ensureDisplay();
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
  }

  busy(): boolean { return this.running; }

  debug() {
    return {
      active: this.running, visible: this.group.visible, open: this.open(),
      hairpins: this.cleared, skids: this.skids, runIns: this.runIns,
      timeLeft: Math.max(0, Math.round(this.left)), speed: +this.speed.toFixed(1),
      offset: +this.offset.toFixed(2), brakeTime: +this.brakeTime.toFixed(1),
      x: CX, z: CZ,
    };
  }

  private ground(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* fallback */ }
    return this.base;
  }
  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= OPEN_FROM && h < OPEN_TO; }
  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private buildBike() {
    const parts: THREE.BufferGeometry[] = [
      box(0.22, 0.16, 1.5, 0, 0.55, 0, 0xd8262c),                    // tank / frame
      box(0.2, 0.14, 0.5, 0, 0.62, 0.55, 0xffd23f),                  // nose fairing
      box(0.18, 0.1, 0.55, 0, 0.66, -0.55, 0x1c1512),               // seat
      box(0.06, 0.06, 0.9, -0.16, 0.72, -0.1, 0x9aa0a8),            // bars
      box(0.06, 0.06, 0.9, 0.16, 0.72, -0.1, 0x9aa0a8),
      box(0.16, 0.3, 0.1, 0, 0.45, -0.95, 0x333333),                // tail
      box(0.08, 0.5, 0.08, -0.1, 0.5, 0.75, 0x2a2f36),              // front fork
      box(0.08, 0.5, 0.08, 0.1, 0.5, 0.75, 0x2a2f36),
    ];
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.myGeos.push(geo);
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.4, metalness: 0.35 }));
    mesh.castShadow = false;
    this.bike.add(mesh);
    const wg = new THREE.CylinderGeometry(0.34, 0.34, 0.12, 14);
    wg.rotateZ(Math.PI / 2);
    this.myGeos.push(wg);
    const wm = mats.std({ color: 0x141414, roughness: 0.9 });
    this.wheelF = new THREE.Mesh(wg, wm); this.wheelF.position.set(0, 0.34, 0.85);
    this.wheelR = new THREE.Mesh(wg, wm); this.wheelR.position.set(0, 0.34, -0.85);
    this.wheelF.castShadow = false; this.wheelR.castShadow = false;
    this.bike.add(this.wheelF, this.wheelR);
  }

  private buildSite() {
    const gy = this.ground(PAD.x, PAD.z);
    props.add(this.group, 'gantry', { x: WAY[0].x, y: this.ground(WAY[0].x, WAY[0].z), z: WAY[0].z, rotY: Math.PI / 2, text: 'FEATHER', color: 0xff9a3c });
    props.add(this.group, 'neon', { x: PAD.x, y: gy + 4.4, z: PAD.z, text: 'FEATHER', color: 0xff9a3c });
    props.add(this.group, 'crates', { x: PAD.x - 4, y: this.ground(PAD.x - 4, PAD.z - 2), z: PAD.z - 2, rotY: 0.2, color: 0xb08040 });
    props.add(this.group, 'lamp', { x: PAD.x + 4, y: this.ground(PAD.x + 4, PAD.z + 4), z: PAD.z + 4, color: 0xffd9a0 });
    props.add(this.group, 'bench', { x: PAD.x + 5, y: this.ground(PAD.x + 5, PAD.z - 3), z: PAD.z - 3, rotY: -0.3 });
    props.add(this.group, 'floodlight', { x: PAD.x - 6, y: this.ground(PAD.x - 6, PAD.z + 4), z: PAD.z + 4, rotY: 0.4, color: 0xffe9a0 });
    const parts: THREE.BufferGeometry[] = [
      box(6, 0.22, 3.4, WAY[0].x, this.ground(WAY[0].x, WAY[0].z) + 0.1, WAY[0].z, 0x9aa0a8),
      box(6.3, 0.1, 0.35, WAY[0].x, this.ground(WAY[0].x, WAY[0].z) + 0.26, WAY[0].z - 1.6, 0xff9a3c),
      box(6.3, 0.1, 0.35, WAY[0].x, this.ground(WAY[0].x, WAY[0].z) + 0.26, WAY[0].z + 1.6, 0xffd23f),
    ];
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.myGeos.push(geo);
    const slab = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.8 }));
    slab.receiveShadow = true;
    this.group.add(slab);
  }

  private buildHairpins() {
    this.hairpins = inst.batch('hoop', 4, { owner: this.group, base: new THREE.Matrix4().makeScale(4.2, 4.2, 4.2) });
    for (let i = 0; i < 4; i++) {
      const a = WAY[i], b = WAY[i + 1], c = WAY[i + 2];
      const yaw = Math.atan2(c.x - b.x, c.z - b.z);
      _m.makeRotationY(yaw);
      _m.setPosition(b.x, this.ground(b.x, b.z) + 3.2, b.z);
      this.hairpins.setMatrixAt(i, _m);
      this.hairpins.setColorAt(i, _c.setHex(0xff9a3c));
    }
    const f = WAY[WAY.length - 1];
    this.finishRing = inst.add('ring', { x: f.x, y: this.ground(f.x, f.z) + 0.15, z: f.z, scale: 4, color: 0xffd23f, owner: this.group });
    this.startRing = inst.add('ring', { x: WAY[0].x, y: this.ground(WAY[0].x, WAY[0].z) + 0.15, z: WAY[0].z, scale: 3, color: 0xff9a3c, owner: this.group });
  }

  private parkBike() {
    this.bike.position.set(PAD.x - 3, this.ground(PAD.x - 3, PAD.z) + 0.05, PAD.z + 2);
    this.bike.rotation.set(0, -0.35, 0);
    this.bike.visible = true;
  }

  // Display bike: a real rideable Bike when the bikes system exists, else a parked
  // vehicle via spawnVehicle, else the procedural bike mesh above stays parked.
  private ensureDisplay() {
    if (this.running || this.displayBike || this.displayVehicle) return;
    try {
      const bikes = (this.game as any).bikes;
      if (bikes && Array.isArray(bikes.bikes)) {
        const b = new Bike(this.game, BIKE_SPECS.sport, new THREE.Vector3(PAD.x - 3, this.ground(PAD.x - 3, PAD.z) + 0.18, PAD.z + 2), -0.35, 0xd8262c);
        bikes.bikes.push(b);
        this.displayBike = b;
        this.bike.visible = false;
        return;
      }
    } catch { /* fall through to the vehicle fallback */ }
    try {
      if (typeof this.game.spawnVehicle === 'function' && Array.isArray(this.game.vehicles)) {
        const v = this.game.spawnVehicle('sports', new THREE.Vector3(PAD.x - 3, this.ground(PAD.x - 3, PAD.z) + 0.9, PAD.z + 2), -0.35, 0xd8262c);
        if (v) { v.input.handbrake = true; this.displayVehicle = v; this.bike.visible = false; }
      }
    } catch { /* procedural bike stays parked */ }
  }

  private removeDisplay() {
    if (this.displayBike) {
      const b = this.displayBike; this.displayBike = null;
      try {
        const bikes = (this.game as any).bikes;
        if (bikes?.active === b && typeof bikes.dismount === 'function') bikes.dismount(false, 0);
        if (Array.isArray(bikes?.bikes)) { const i = bikes.bikes.indexOf(b); if (i >= 0) bikes.bikes.splice(i, 1); }
        if (!b.destroyed) b.dispose();
      } catch { /* already gone */ }
    }
    if (this.displayVehicle) {
      const v = this.displayVehicle as { destroyed: boolean }; this.displayVehicle = null;
      if (!v.destroyed && this.game.player.vehicle !== (v as never)) { try { this.game.removeVehicle(v as never); } catch { /* gone */ } }
    }
    this.bike.visible = true;
  }

  start() {
    if (this.disposed || this.running) return;
    const p = this.game.player;
    if (!p || this.game.dead) return;
    if (p.vehicle) { try { p.exit(); } catch { /* already out */ } }
    this.removeDisplay();
    this.running = true;
    this.s = 0; this.speed = 7; this.offset = 0; this.left = RUN_TIME;
    this.cleared = 0; this.skids = 0; this.runIns = 0;
    this.brakeTime = 0; this.brakeHold = 0; this.brakeTap = 0;
    this.checked = [false, false, false, false];
    this.checkT = 0; this.lockCd = 0;
    p.frozen = true; p.velocity.set(0, 0, 0); p.mesh.visible = false;
    this.bike.visible = true;
    for (let i = 0; i < 4; i++) this.hairpins.setColorAt(i, _c.setHex(0xff9a3c));
    this.game.bus.emit('mission', { kind: 'start', id: 'brake-feather-descent', text: 'Descend 4 hairpins - feather the brake' });
    this.game.hud.toast('FEATHER DESCENT', 'Dab the brake between corners - do not lock it');
  }

  stop() {
    if (!this.running) { this.setHud(''); return; }
    this.running = false;
    const p = this.game.player;
    if (p) {
      p.frozen = false; p.velocity.set(0, 0, 0); p.mesh.visible = true;
      p.teleport(_v.set(PAD.x, this.ground(PAD.x, PAD.z) + 0.1, PAD.z));
      p.facing = -0.35;
    }
    this.setHud('');
    this.parkBike();
    this.ensureDisplay();
  }

  private end(ok: boolean, big: string, small: string) {
    if (!this.running) return;
    this.stop();
    this.game.bus.emit('mission', { kind: ok ? 'pass' : 'fail', id: 'brake-feather-descent' });
    if (ok) {
      let pay = PAY.gig;
      const bonus = this.brakeTime <= 8 ? PAY.job : this.brakeTime <= 16 ? PAY.petty : 0;
      pay += bonus;
      this.game.bus.emit('cash', { amount: pay, reason: 'feather descent' });
      this.game.hud.toast(big, small + (bonus ? ` Feather bonus +${bonus}` : '') + ` +${pay} dollars`);
    } else {
      this.game.hud.toast(big, small);
    }
  }

  private placeOnCourse() {
    let rem = this.s, seg = 0;
    while (seg < this.segLens.length - 1 && rem > this.segLens[seg]) { rem -= this.segLens[seg]; seg++; }
    const a = WAY[seg], b = WAY[seg + 1];
    const t = this.segLens[seg] > 0 ? Math.max(0, Math.min(1, rem / this.segLens[seg])) : 0;
    const dx = b.x - a.x, dz = b.z - a.z, len = Math.hypot(dx, dz) || 1;
    return { x: a.x + dx * t + (-dz / len) * this.offset, z: a.z + dz * t + (dx / len) * this.offset, yaw: Math.atan2(dx, dz), seg };
  }

  private nextHairpin(): { turn: number; outward: number; dist: number } {
    for (let i = 0; i < 4; i++) {
      if (this.checked[i]) continue;
      const a = WAY[i], b = WAY[i + 1], c = WAY[i + 2];
      const d1x = b.x - a.x, d1z = b.z - a.z, d2x = c.x - b.x, d2z = c.z - b.z;
      const cross = d1x * d2z - d1z * d2x;
      const dot = d1x * d2x + d1z * d2z;
      return { turn: Math.atan2(Math.abs(cross), dot), outward: cross > 0 ? -1 : 1, dist: this.hairpinS[i] - this.s };
    }
    return { turn: 0, outward: 1, dist: 999 };
  }

  private checkHairpins() {
    // 10 Hz only while a descent is live: hairpin verdicts and brake locks.
    this.lockCd -= 0.1;
    if (this.brakeHold > 1.1 && this.speed > 6 && this.lockCd <= 0) {
      this.lockCd = 3; this.skids++;
      this.left = Math.max(0, this.left - PENALTY);
      this.offset = Math.max(-6.5, Math.min(6.5, this.offset + this.nextHairpin().outward * 2.2));
      this.game.hud.toast('SKID', `Wheels locked - ${PENALTY} seconds lost`);
    }
    for (let i = 0; i < 4; i++) {
      if (this.checked[i] || this.s < this.hairpinS[i]) continue;
      this.checked[i] = true;
      const a = Math.abs(this.offset);
      if (a <= 3.2) {
        this.cleared++;
        this.hairpins.setColorAt(i, _c.setHex(0x3cdc5a));
        this.game.hud.toast(`HAIRPIN ${i + 1} CLEAN`, 'Feathered - keep the speed');
      } else if (a <= 4.2) {
        this.cleared++;
        this.hairpins.setColorAt(i, _c.setHex(0xffc833));
        this.game.hud.toast(`HAIRPIN ${i + 1} WIDE`, 'Wide but through');
      } else {
        this.runIns++;
        this.left = Math.max(0, this.left - PENALTY);
        this.hairpins.setColorAt(i, _c.setHex(0xff4433));
        this.game.hud.toast(`HAIRPIN ${i + 1} RUN-IN`, `Too fast - ${PENALTY} seconds lost`);
      }
    }
  }

  private stepRun(d: number) {
    this.left -= d;
    if (this.left <= 0) { this.end(false, 'OUT OF TIME', 'The ridge waited - run it again'); return; }
    const input = this.game.input;
    const brake = !!(input?.down('Space') || input?.down('KeyS') || input?.down('ArrowDown'));
    const gas = !!(input?.down('KeyW') || input?.down('ArrowUp'));
    if (this.brakeTap > 0) this.brakeTap -= d;
    const braking = brake || this.brakeTap > 0;
    if (braking) { this.brakeTime += d; this.brakeHold += d; } else this.brakeHold = 0;
    if (braking) this.speed -= 14 * d;
    else this.speed += (3.2 - this.speed * 0.06) * d;
    if (gas && !braking) this.speed += 4 * d;
    this.speed = Math.max(0, Math.min(24, this.speed));
    const nt = this.nextHairpin();
    if (nt.dist < 55) {
      const vIdeal = Math.max(10, 20 - nt.turn * 9);
      const push = nt.outward * (this.speed - vIdeal) * 0.22;
      this.offset += (braking ? push * 0.35 : push) * d;
      if (braking) this.offset *= Math.exp(-1.4 * d);
    } else {
      this.offset *= Math.exp(-0.35 * d);
    }
    this.offset = Math.max(-6.5, Math.min(6.5, this.offset));
    this.s += this.speed * d;
    const pos = this.placeOnCourse();
    this.yaw = pos.yaw;
    const gy = this.ground(pos.x, pos.z);
    this.bike.position.set(pos.x, gy + 0.05, pos.z);
    this.bike.rotation.set(0, this.yaw, -this.offset * 0.03);
    this.wheelF.rotation.x += (this.speed / 0.34) * d;
    this.wheelR.rotation.x += (this.speed / 0.34) * d;
    const p = this.game.player;
    if (p) { p.teleport(_v.set(pos.x, gy + 0.1, pos.z)); p.facing = this.yaw; }
    if (this.s >= this.totalLen) {
      if (this.cleared >= 4) this.end(true, 'ALL FOUR HAIRPINS', `Finished with ${Math.ceil(this.left)} seconds spare`);
      else this.end(false, 'RUN OVER', `Only ${this.cleared} of 4 hairpins cleared`);
    }
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near || this.running;
    if (!near && !this.running) return;
    if (this.running) {
      this.checkT += dt;
      if (this.checkT >= 0.1) { this.checkT = 0; this.checkHairpins(); }
      this.stepRun(Math.min(dt, 0.05));
      if (!this.running) return; // stepRun may have ended the run
      this.setHud(`FEATHER ${this.cleared}/4 hairpins - ${Math.ceil(this.left)}s left - brake ${this.brakeTime.toFixed(0)}s`);
      const bp = this.bike.position;
      (this.game as any).interact?.offer({
        id: 'brake-feather-brake', x: bp.x, y: bp.y, z: bp.z, r: 40, priority: 4, label: 'BRAKE',
        act: () => { this.brakeTap = 0.4; },
      });
      this.game.frameBlips.push(this.blip);
      return;
    }
    const p = this.game.player;
    if (p && !this.game.dead && (p.position.x - PAD.x) ** 2 + (p.position.z - PAD.z) ** 2 < 36) {
      if (this.open()) {
        (this.game as any).interact?.offer({
          id: 'brake-feather-descent', x: PAD.x, y: this.ground(PAD.x, PAD.z) + 1, z: PAD.z, r: 4, priority: 3, vehicleOk: true,
          label: `Feather the descent - 4 hairpins pays ${PAY.gig} dollars`,
          act: () => this.start(),
        });
        this.setHud('');
      } else {
        this.setHud('FEATHER - opens 09:00 to 17:00');
      }
    } else this.setHud('');
    if (near) this.game.frameBlips.push(this.blip);
  }

  dispose() {
    this.disposed = true;
    this.running = false;
    const p = this.game.player;
    if (p) { p.frozen = false; p.velocity.set(0, 0, 0); p.mesh.visible = true; }
    this.removeDisplay();
    this.game.gfx.scene.remove(this.group);
    this.game.gfx.scene.remove(this.bike);
    for (const g of this.myGeos) g.dispose();
    this.myGeos.length = 0;
    this.hairpins?.dispose();
    this.finishRing?.remove();
    this.startRing?.remove();
    this.hud?.remove();
    this.hud = null;
    delete (this.game as any).brakeFeatherDescent;
  }
}

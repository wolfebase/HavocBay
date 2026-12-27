/**
 * S2014 - Apron Loader: the crate swings, you brake the swing.
 * Hours 09:00-19:00 on the airport apron at (760, -200), 12 m off the taxi lane.
 * The fun is a pendulum on wheels: a crate hangs from the loader boom and swings
 * against every turn and brake, so you drive in arcs and kill the swing to land
 * it square on each pad instead of bulldozing it in. Load 4 crates square in
 * 4 minutes pays PAY.big; a swing past 30 degrees costs 10 s, a dropped crate
 * costs 10 s. Perf: 1 loader car, 1 crate, 1 boom mesh, 1 blip, swing check
 * 10 Hz only in the loader, camera > 300 m returns early.
 * Show spot: 760,2,-200,14,772,2,-200.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import { mats } from '../render/Mats';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';

const CX = 760, CZ = -200;
const NEAR = 300, OPEN_H = 9, CLOSE_H = 19, DURATION = 240, PENALTY = 10;
const PIVOT_H = 2.7, PIVOT_Z = -2.2, ROPE = 3.0;
const PADS = [
  { x: 700, z: -160 }, { x: 820, z: -160 }, { x: 820, z: -260 }, { x: 700, z: -260 },
];
const _c = new THREE.Color();
const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _up = new THREE.Vector3(0, 1, 0);
const _s = new THREE.Vector3(1, 1, 1);
const _pivot = new THREE.Vector3();
const _crate = new THREE.Vector3();
const _dir = new THREE.Vector3();

function paint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const geo = g.toNonIndexed();
  const n = geo.attributes.position.count;
  const col = new Float32Array(n * 3);
  _c.set(hex);
  for (let i = 0; i < n; i++) { col[i * 3] = _c.r; col[i * 3 + 1] = _c.g; col[i * 3 + 2] = _c.b; }
  geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
  return geo;
}
function box(parts: THREE.BufferGeometry[], w: number, h: number, d: number, x: number, y: number, z: number, hex: number) {
  const g = new THREE.BoxGeometry(w, h, d);
  g.translate(x, y, z);
  parts.push(paint(g, hex));
}
function merged(parts: THREE.BufferGeometry[]): THREE.Mesh | null {
  const geo = mergeGeometries(parts, false);
  parts.forEach((g) => g.dispose());
  if (!geo) return null;
  const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.65, metalness: 0.35 }));
  mesh.castShadow = false; mesh.receiveShadow = true;
  return mesh;
}

export class ApronLoader implements System {
  static anchor = { x: CX, z: CZ, r: 140 };
  private group = new THREE.Group();
  private boom = new THREE.Group();
  private crateMesh!: THREE.Mesh;
  private cable!: THREE.Mesh;
  private padRings: InstHandle[] = [];
  private startRing!: InstHandle;
  private placed!: InstBatch;
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 10 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private loaderCar: Vehicle | null = null;
  private driving: Vehicle | null = null;
  private landed = 0;
  private timeLeft = 0;
  private side = 0; private sideV = 0;
  private fore = 0; private foreV = 0;
  private prevSpeed = 0; private prevYaw = 0; private havePrev = false;
  private checkAcc = 0;
  private penalized = false;
  private landHold = 0;
  private rehook = 0;
  private wins = 0;

  constructor(private game: Game) {
    (game as any).apronLoader = this;
    this.group.name = 'apron-loader';
    this.build();
    this.game.gfx.scene.add(this.group);
    this.game.gfx.scene.add(this.boom);
    this.startRing = inst.add('ring', { x: 748, y: 0.06, z: -188, scale: 2.6, color: 0x35e0ff, owner: this.group });
    for (const p of PADS) this.padRings.push(inst.add('ring', { x: p.x, y: 0.06, z: p.z, scale: 3.2, color: 0x3a4048, owner: this.group }));
    this.placed = inst.batch('box', PADS.length, { owner: this.group, base: new THREE.Matrix4().makeScale(1.15, 1.15, 1.15) });
    this.placed.count = 0;
    this.spawnLoader();
    if (this.game.hud) {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      this.game.hud.region('bc').appendChild(this.hud);
    }
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(false, 'WIPED OUT'); });
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'apron', name: 'APRON', glyph: 'A', bg: '#2f7fd8',
        rows: () => [
          { t: 'Apron Loader', s: this.active ? `${this.landed}/${PADS.length} crates - ${Math.ceil(Math.max(0, this.timeLeft))}s left` : `${OPEN_H}:00-${CLOSE_H}:00 - 4 crates, +${PAY.big} dollars`, c: '#ffd23f' },
          { t: 'Start a load', s: this.active ? 'Load live' : `Kill the swing, land 4 square - +${PAY.big} dollars`, act: () => { if (!this.active && this.open()) this.start(); } },
        ],
      });
    } catch { /* phone optional */ }
  }

  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= OPEN_H && h < CLOSE_H; }
  busy(): boolean { return this.active; }
  debug() {
    return {
      active: this.active, visible: this.group.visible, open: this.open(),
      landed: this.landed, timeLeft: Math.ceil(Math.max(0, this.timeLeft)),
      swingDeg: Math.round(Math.hypot(this.side, this.fore) * 180 / Math.PI),
      loader: !!this.loaderCar && !this.loaderCar.destroyed, wins: this.wins,
    };
  }

  private build() {
    props.add(this.group, 'gantry', { x: CX, z: -212, text: 'APRON LOAD', color: 0x35e0ff });
    props.add(this.group, 'neon', { x: 772, y: 4.2, z: CZ, rotY: -Math.PI / 2, text: 'LOAD', color: 0xffd23f });
    props.add(this.group, 'crates', { x: 744, z: -214, rotY: 0.3 });
    props.add(this.group, 'pallets', { x: 784, z: -188, rotY: -0.2 });
    props.add(this.group, 'barrels', { x: 784, z: -214, rotY: 0.2, color: 0x35e0ff });
    props.add(this.group, 'floodlight', { x: 748, z: -206 });
    props.add(this.group, 'lamp', { x: 744, z: -186 });
    props.add(this.group, 'cones', { x: 736, z: -200, rotY: Math.PI / 2 });
    // boom: mast + rear jib + pivot head, one merged mesh
    const bp: THREE.BufferGeometry[] = [];
    box(bp, 0.35, 2.8, 0.35, 0, 1.4, 0, 0xd8a020);
    box(bp, 0.28, 0.28, 3.0, 0, 2.7, -1.3, 0x8a8f96);
    box(bp, 0.55, 0.4, 0.55, 0, 2.85, -2.2, 0x2f7fd8);
    box(bp, 0.5, 0.25, 0.5, 0, 0.3, 0.35, 0x3a4048);
    const boomMesh = merged(bp);
    if (boomMesh) this.boom.add(boomMesh);
    // hanging crate: box with darker straps and a hook block on top
    const cp: THREE.BufferGeometry[] = [];
    box(cp, 1.15, 1.15, 1.15, 0, 0, 0, 0xb07a3a);
    box(cp, 1.17, 1.17, 0.18, 0, 0, 0, 0x6b4a22);
    box(cp, 0.18, 1.17, 1.17, 0, 0, 0, 0x6b4a22);
    box(cp, 0.3, 0.3, 0.3, 0, 0.72, 0, 0x2f7fd8);
    const crate = merged(cp);
    if (crate) this.crateMesh = crate;
    this.group.add(this.crateMesh);
    const cableGeo = new THREE.CylinderGeometry(0.035, 0.035, 1, 6);
    cableGeo.translate(0, -0.5, 0);
    this.cable = new THREE.Mesh(cableGeo, mats.std({ color: 0x22262b, roughness: 0.5, metalness: 0.7 }));
    this.cable.castShadow = false;
    this.group.add(this.cable);
    this.boom.visible = false;
    this.crateMesh.visible = false;
    this.cable.visible = false;
  }

  private spawnLoader() {
    if (this.loaderCar && !this.loaderCar.destroyed) return;
    if (typeof this.game.spawnVehicle !== 'function') return;
    try {
      this.loaderCar = this.game.spawnVehicle('truck-flat', new THREE.Vector3(748, 0.9, -188), Math.PI / 2, 0x2f7fd8);
      this.loaderCar.input.handbrake = true;
    } catch { this.loaderCar = null; }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private start() {
    if (this.active || this.disposed) return;
    if (!this.open()) { this.game.hud.toast('APRON CLOSED', `Loader runs ${OPEN_H}:00-${CLOSE_H}:00`); return; }
    this.driving = this.game.player.vehicle ?? this.loaderCar;
    if (!this.driving) { this.spawnLoader(); this.driving = this.loaderCar; }
    if (!this.driving) { this.game.hud.toast('NO LOADER', 'Get behind the wheel first'); return; }
    this.active = true;
    this.landed = 0; this.timeLeft = DURATION;
    this.side = this.sideV = this.fore = this.foreV = 0;
    this.penalized = false; this.landHold = 0; this.rehook = 0; this.havePrev = false;
    this.placed.count = 0;
    for (const r of this.padRings) r.setColor(0x3a4048);
    this.game.bus.emit('mission', { kind: 'start', id: 'apron-loader', text: `Load ${PADS.length} crates square` });
    this.game.hud.toast('APRON LOAD', `4 crates in ${DURATION / 60} min - brake the swing`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
  }

  private stop(won: boolean, why: string) {
    if (!this.active) return;
    this.active = false;
    this.boom.visible = false; this.crateMesh.visible = false; this.cable.visible = false;
    this.setHud('');
    if (won) {
      this.wins++;
      this.game.bus.emit('cash', { amount: PAY.big, reason: 'apron loader' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'apron-loader', text: `All ${PADS.length} crates square` });
      this.game.hud.toast('LOAD COMPLETE', `All ${PADS.length} square - +${PAY.big} dollars`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'apron-loader', text: why });
      this.game.hud.toast('LOAD FAILED', why);
    }
    for (const r of this.padRings) r.setColor(0x3a4048);
  }

  private landCrate() {
    const pad = PADS[this.landed];
    _m.makeTranslation(pad.x, 0.6, pad.z);
    this.placed.setMatrixAt(this.landed, _m);
    this.placed.setColorAt(this.landed, _c.setHex(0xb07a3a));
    this.placed.count = this.landed + 1;
    this.landed++;
    this.side = this.sideV = this.fore = this.foreV = 0;
    this.penalized = false; this.landHold = 0; this.rehook = 1.2;
    this.crateMesh.visible = false; this.cable.visible = false;
    this.game.hud.toast(`CRATE ${this.landed}/${PADS.length} SQUARE`, this.landed < PADS.length ? 'Next pad lit up' : 'Load complete');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.6, position: new THREE.Vector3(pad.x, 1, pad.z) });
    if (this.landed >= PADS.length) this.stop(true, '');
  }

  private penalize(seconds: number, why: string) {
    this.timeLeft -= seconds;
    this.game.hud.toast('SWING PENALTY', `${why} - ${seconds}s off the clock`);
  }

  private stepSwing(d: number, v: Vehicle) {
    const speed = v.speed;
    const yaw = v.yaw;
    let latAcc = 0, longAcc = 0;
    if (this.havePrev && d > 0) {
      const dyaw = Math.atan2(Math.sin(yaw - this.prevYaw), Math.cos(yaw - this.prevYaw));
      latAcc = THREE.MathUtils.clamp(speed * dyaw / d, -20, 20);
      longAcc = THREE.MathUtils.clamp((speed - this.prevSpeed) / d, -12, 12);
    }
    this.prevSpeed = speed; this.prevYaw = yaw; this.havePrev = true;
    const g = 9.81 / ROPE;
    this.sideV += (-g * Math.sin(this.side) - 0.45 * this.sideV - latAcc / ROPE) * d;
    this.foreV += (-g * Math.sin(this.fore) - 0.45 * this.foreV - longAcc / ROPE) * d;
    this.side = THREE.MathUtils.clamp(this.side + this.sideV * d, -1.2, 1.2);
    this.fore = THREE.MathUtils.clamp(this.fore + this.foreV * d, -1.2, 1.2);
  }

  private poseBoom(v: Vehicle) {
    const p = v.position;
    this.boom.position.set(p.x, p.y, p.z);
    this.boom.rotation.set(0, v.yaw, 0);
    const fx = Math.sin(v.yaw), fz = Math.cos(v.yaw);
    _pivot.set(p.x + fx * PIVOT_Z, p.y + PIVOT_H, p.z + fz * PIVOT_Z);
    const sx = Math.sin(this.side) * ROPE, fz2 = Math.sin(this.fore) * ROPE;
    const rx = Math.cos(v.yaw), rz = -Math.sin(v.yaw);
    _crate.set(
      _pivot.x + rx * sx + fx * fz2,
      _pivot.y - Math.cos(this.side) * Math.cos(this.fore) * ROPE,
      _pivot.z + rz * sx + fz * fz2,
    );
    this.crateMesh.position.copy(_crate);
    this.crateMesh.rotation.set(this.fore * 0.8, v.yaw, -this.side * 0.8);
    _dir.subVectors(_crate, _pivot);
    const len = _dir.length() || 1;
    this.cable.position.copy(_pivot);
    this.cable.scale.set(1, len, 1);
    this.cable.quaternion.setFromUnitVectors(_up, _dir.divideScalar(len));
  }

  update(dt: number) {
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    if (dx * dx + dz * dz > NEAR * NEAR) return;
    if (!this.active && !this.loaderCar?.destroyed && !this.loaderCar) this.spawnLoader();
    // start offer: one prompt, vehicleOk so the driver can take it from the cab
    if (!this.active && this.open() && !this.game.dead) {
      const p = this.game.player.position;
      if ((p.x - CX) ** 2 + (p.z - CZ) ** 2 < 64) {
        (this.game as any).interact?.offer({
          id: 'apron-loader-start', x: CX, y: 1, z: CZ, r: 8, priority: 5, vehicleOk: true,
          label: `Apron load - ${PADS.length} crates, finish +${PAY.big} dollars`,
          act: () => this.start(),
        });
        this.setHud(`APRON LOAD - ${OPEN_H}:00-${CLOSE_H}:00 - ${PADS.length} crates, +${PAY.big} dollars`);
      } else this.setHud('');
    } else if (!this.active) this.setHud('');
    if (this.open()) {
      const tgt = this.active ? PADS[Math.min(this.landed, PADS.length - 1)] : null;
      this.blip.x = tgt ? tgt.x : CX; this.blip.z = tgt ? tgt.z : CZ;
      this.game.frameBlips.push(this.blip);
    }
    if (!this.active) return;
    const v = this.game.player.vehicle;
    const driving: Vehicle | null = v && (v === this.driving || v === this.loaderCar) ? v : null;
    if (this.rehook > 0) this.rehook -= d;
    if (driving) {
      this.stepSwing(d, driving);
      if (this.rehook <= 0) { this.boom.visible = true; this.crateMesh.visible = true; this.cable.visible = true; this.poseBoom(driving); }
      else { this.boom.visible = true; this.crateMesh.visible = false; this.cable.visible = false; this.boom.position.set(driving.position.x, driving.position.y, driving.position.z); this.boom.rotation.set(0, driving.yaw, 0); }
      // landing: slow, square, over the lit pad
      const pad = PADS[this.landed];
      const slow = Math.abs(driving.speed) < 2.5;
      const square = Math.hypot(this.side, this.fore) < 0.21;
      const over = Math.abs(_crate.x - pad.x) < 2.2 && Math.abs(_crate.z - pad.z) < 2.2;
      if (slow && square && over && this.rehook <= 0) {
        this.landHold += d;
        if (this.landHold > 0.8) this.landCrate();
      } else this.landHold = 0;
    } else {
      // not in the cab: swing settles, boom follows the parked loader if there is one
      this.sideV += (-(9.81 / ROPE) * Math.sin(this.side) - 0.9 * this.sideV) * d;
      this.foreV += (-(9.81 / ROPE) * Math.sin(this.fore) - 0.9 * this.foreV) * d;
      this.side += this.sideV * d; this.fore += this.foreV * d;
      const lv = this.loaderCar && !this.loaderCar.destroyed ? this.loaderCar : null;
      if (lv) { this.boom.visible = true; this.crateMesh.visible = true; this.cable.visible = true; this.poseBoom(lv); }
      else { this.boom.visible = false; this.crateMesh.visible = false; this.cable.visible = false; }
    }
    this.timeLeft -= d;
    if (this.timeLeft <= 0) { this.stop(false, 'Clock ran out'); return; }
    // 10 Hz swing check, only while driving the load
    this.checkAcc += d;
    if (this.checkAcc >= 0.1) {
      this.checkAcc = 0;
      if (driving && this.rehook <= 0) {
        const deg = Math.hypot(this.side, this.fore) * 180 / Math.PI;
        if (deg > 52) {
          this.penalize(PENALTY, 'Crate dropped');
          this.side = this.sideV = this.fore = this.foreV = 0;
          this.penalized = false; this.rehook = 1.5;
          this.crateMesh.visible = false; this.cable.visible = false;
        } else if (deg > 30 && !this.penalized) {
          this.penalize(PENALTY, 'Swing past 30 degrees');
          this.penalized = true;
        } else if (deg < 20) this.penalized = false;
      }
      // light the pads
      for (let i = 0; i < PADS.length; i++) {
        const col = i < this.landed ? 0x3cdc5a : i === this.landed ? 0xffd23f : 0x3a4048;
        this.padRings[i].setColor(col);
        if (i === this.landed) this.padRings[i].set(PADS[i].x, 0.06, PADS[i].z, 3.2 + Math.sin(this.game.time * 4) * 0.25);
      }
    }
    const deg = Math.round(Math.hypot(this.side, this.fore) * 180 / Math.PI);
    this.setHud(`APRON LOAD ${this.landed}/${PADS.length} - ${Math.ceil(Math.max(0, this.timeLeft))}s - SWING ${deg} deg${driving ? '' : ' - GET IN THE LOADER'}`);
  }

  dispose() {
    this.disposed = true;
    if (this.loaderCar && !this.loaderCar.destroyed && this.game.player.vehicle !== this.loaderCar) {
      try { this.game.removeVehicle(this.loaderCar); } catch { /* already gone */ }
    }
    this.loaderCar = null;
    this.game.gfx.scene.remove(this.group);
    this.game.gfx.scene.remove(this.boom);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.boom.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.startRing.remove();
    for (const r of this.padRings) r.remove();
    this.placed.dispose();
    this.hud?.remove();
    this.setHud('');
    delete (this.game as any).apronLoader;
  }
}

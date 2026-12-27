// clearing: 24
// The fun is: a load that swings against you. The magnet lifts a real car, the
// cable is a pendulum that every slew feeds, and a level drop banks double: 4
// cars on the markers pays PAY.heist, 4 level drops adds PAY.score. A swinging
// drop costs PAY.petty and 40 heat. On foot, 20:00-02:00, flat forest plot.
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge, takeUpTo } from '../core/Wallet';
import type { Vehicle } from '../entities/Vehicle';

const CX = 1700, CZ = -290;
const GY_FALLBACK = 65;
const NEAR = 300;
const RUN_S = 300;
const NEED = 4;
const OPEN_H = 20, CLOSE_H = 2;
const TOWER_H = 15;
const TIP_R = 9.5;
const MIN_LEN = 5, MAX_LEN = 16.2;
const DROP_R = 2.6;
const LEVEL_PHI = 0.22, LEVEL_VEL = 0.4;
const SLIP_PHI = 0.7;
const KINDS = ['sedan', 'sports', 'muscle', 'hatchback-sports', 'suv'];
const COLORS = [0x2a6fd8, 0xd8322a, 0x2f8f5b, 0xd8a53a, 0x7d3fc7];
const MARKERS = [
  { dx: TIP_R, dz: 0, yaw: Math.PI / 2 },
  { dx: 0, dz: TIP_R, yaw: Math.PI },
  { dx: -TIP_R, dz: 0, yaw: -Math.PI / 2 },
  { dx: 0, dz: -TIP_R, yaw: 0 },
];
const PAD = { x: CX - 6, z: CZ + 11, yaw: Math.PI };

const _m = new THREE.Matrix4();
const _up = new THREE.Vector3(0, 1, 0);
const _dir = new THREE.Vector3();
const _tip = new THREE.Vector3();
const _lp = new THREE.Vector3();
const _q = new THREE.Quaternion();
const _qy = new THREE.Quaternion();
const _qx = new THREE.Quaternion();
const _col = new THREE.Color();
const _zero = { x: 0, y: 0, z: 0 };
const _xAxis = new THREE.Vector3(1, 0, 0);

function box(parts: THREE.BufferGeometry[], w: number, h: number, d: number, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0) {
  const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
  if (rx) g.rotateX(rx);
  if (ry) g.rotateY(ry);
  if (rz) g.rotateZ(rz);
  g.translate(x, y, z);
  parts.push(g);
}

export class CraneMagnetHeist implements System {
  static anchor = { x: CX, z: CZ, r: 90 };
  private group = new THREE.Group();
  private slew = new THREE.Group();
  private disposed = false;
  private gy = GY_FALLBACK;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ffcf5a', size: 9 };
  private markers!: InstBatch;
  private shadow: ReturnType<typeof inst.add> | null = null;
  private cable!: THREE.Mesh;
  private magnet!: THREE.Mesh;
  private cars: Vehicle[] = [];
  private myGeos: THREE.BufferGeometry[] = [];

  private running = false;
  private phase: 'pickup' | 'carry' | 'reload' = 'pickup';
  private left = RUN_S;
  private done = 0;
  private level = 0;
  private spawnIdx = 0;
  private yaw = -2.06;
  private slewVel = 0;
  private cableLen = MAX_LEN;
  private cableTarget = MAX_LEN;
  private phi = 0;
  private phiVel = 0;
  private checkAcc = 0;
  private reloadT = 0;
  private pickup: Vehicle | null = null;
  private carried: Vehicle | null = null;
  private used: boolean[] = [false, false, false, false];

  constructor(private game: Game) {
    (game as any).craneMagnetHeist = this;
    this.group.name = 'crane-magnet-heist';
    this.game.gfx.scene.add(this.group);
    try { const y = this.game.city.heightAt(CX, CZ); if (Number.isFinite(y)) this.gy = y; } catch { /* flat fallback */ }
    this.build();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
    this.spawnIdleCar();
  }

  private open(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= OPEN_H || h < CLOSE_H;
  }

  busy(): boolean { return this.running; }
  start() { this.begin(true); }
  stop() { this.end(false, true); }

  private build() {
    const gy = this.gy;
    props.add(this.group, 'gantry', { x: CX, y: gy, z: CZ - 13, rotY: 0, text: 'LIFT', color: 0xffcf5a });
    props.add(this.group, 'stall', { x: CX - 11, y: gy, z: CZ + 7, rotY: 0.4, text: 'HEIST LOT', color: 0xff8a2e });
    props.add(this.group, 'lamp', { x: CX + 12, y: gy, z: CZ - 9, color: 0xffe2a0 });
    props.add(this.group, 'floodlight', { x: CX - 12, y: gy, z: CZ - 11, rotY: Math.PI / 2, color: 0xfff2c8 });
    props.add(this.group, 'neon', { x: CX + 3, y: gy + 4.2, z: CZ - 8, text: 'LIFT', color: 0xff8a2e });

    // Concrete pad (one merged mesh), then the crane base + tower (one merged mesh).
    const padParts: THREE.BufferGeometry[] = [];
    box(padParts, 27, 0.3, 27, CX, gy + 0.15, CZ);
    box(padParts, 27.6, 0.12, 0.8, CX, gy + 0.34, CZ - 13.4);
    const padGeo = mergeGeometries(padParts, false);
    padParts.forEach((g) => g.dispose());
    if (padGeo) {
      this.myGeos.push(padGeo);
      const pad = new THREE.Mesh(padGeo, mats.std({ color: 0x7a7d82, roughness: 0.95 }));
      pad.castShadow = false; pad.receiveShadow = true; pad.matrixAutoUpdate = false; pad.updateMatrix();
      this.group.add(pad);
    }
    const baseParts: THREE.BufferGeometry[] = [];
    for (let i = 0; i < 4; i++) {
      const a = (i / 4) * Math.PI * 2 + Math.PI / 4;
      box(baseParts, 0.7, 2.4, 0.7, CX + Math.cos(a) * 2.5, gy + 1.2, CZ + Math.sin(a) * 2.5);
    }
    box(baseParts, 6.6, 0.6, 6.6, CX, gy + 2.7, CZ);
    box(baseParts, 1.7, TOWER_H, 1.7, CX, gy + 3 + TOWER_H / 2, CZ);
    box(baseParts, 2.6, 1.2, 2.6, CX, gy + 3 + TOWER_H + 0.6, CZ);
    const baseGeo = mergeGeometries(baseParts, false);
    baseParts.forEach((g) => g.dispose());
    if (baseGeo) {
      this.myGeos.push(baseGeo);
      const base = new THREE.Mesh(baseGeo, mats.std({ color: 0xd8a53a, roughness: 0.55, metalness: 0.35 }));
      base.castShadow = false; base.receiveShadow = true; base.matrixAutoUpdate = false; base.updateMatrix();
      this.group.add(base);
    }
    // Slew top: cab, jib, counter-jib, counterweight, braces (one merged mesh).
    const topParts: THREE.BufferGeometry[] = [];
    box(topParts, 2.3, 2.2, 2.4, 0, TOWER_H + 4.1, 1.4);
    box(topParts, TIP_R + 1, 0.9, 0.9, TIP_R / 2 + 0.5, TOWER_H + 5.2, 0);
    box(topParts, 4.6, 0.9, 0.9, -2.5, TOWER_H + 5.2, 0);
    box(topParts, 1.7, 2.5, 2.3, -4.6, TOWER_H + 3.9, 0);
    box(topParts, 0.35, 0.35, 4.6, TIP_R - 2.2, TOWER_H + 5.2, 0, 0, 0, 0.5);
    box(topParts, 0.35, 0.35, 4.6, -2.4, TOWER_H + 5.2, 0, 0, 0, -0.5);
    const topGeo = mergeGeometries(topParts, false);
    topParts.forEach((g) => g.dispose());
    if (topGeo) {
      this.myGeos.push(topGeo);
      const top = new THREE.Mesh(topGeo, mats.std({ color: 0xd8a53a, roughness: 0.55, metalness: 0.35 }));
      top.castShadow = false;
      this.slew.add(top);
    }
    const tipCap = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), mats.basic({ color: 0xff4444 }));
    this.myGeos.push(tipCap.geometry);
    tipCap.position.set(TIP_R, TOWER_H + 5.2, 0);
    tipCap.castShadow = false;
    this.slew.add(tipCap);
    this.slew.position.set(CX, gy, CZ);
    this.slew.rotation.y = this.yaw;
    this.group.add(this.slew);

    this.cable = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.05, 1, 5), mats.std({ color: 0x222222, roughness: 0.6 }));
    this.myGeos.push(this.cable.geometry);
    this.cable.castShadow = false;
    this.group.add(this.cable);
    this.magnet = new THREE.Mesh(new THREE.CylinderGeometry(0.55, 0.75, 0.35, 10), mats.std({ color: 0xcc3333, roughness: 0.35, metalness: 0.7 }));
    this.myGeos.push(this.magnet.geometry);
    this.magnet.castShadow = false;
    this.magnet.position.set(CX, gy + 8, CZ); this.cable.position.copy(this.magnet.position); // until the first update
    this.group.add(this.magnet);

    this.markers = inst.batch('ring', NEED, { owner: this.group, base: new THREE.Matrix4().makeScale(3.2, 3.2, 3.2), color: 0xffcf5a });
    for (let i = 0; i < NEED; i++) {
      _m.makeTranslation(CX + MARKERS[i].dx, gy + 0.36, CZ + MARKERS[i].dz);
      this.markers.setMatrixAt(i, _m);
    }
    this.shadow = inst.add('shadow', { x: CX, y: gy + 0.06, z: CZ, scale: 2.4, color: 0x000000, owner: this.group });
  }

  private tipWorld(out: THREE.Vector3): THREE.Vector3 {
    return out.set(CX + Math.cos(this.yaw) * TIP_R, this.gy + TOWER_H + 5.2, CZ - Math.sin(this.yaw) * TIP_R);
  }

  private loadPos(out: THREE.Vector3): THREE.Vector3 {
    const tip = this.tipWorld(_tip);
    const swing = Math.sin(this.phi) * this.cableLen;
    return out.set(tip.x + Math.cos(this.yaw) * swing, tip.y - Math.cos(this.phi) * this.cableLen, tip.z - Math.sin(this.yaw) * swing);
  }

  private spawnCar(x: number, z: number, yaw: number): Vehicle | null {
    try {
      if (typeof (this.game as any).spawnVehicle !== 'function') return null;
      const kind = KINDS[this.spawnIdx % KINDS.length];
      const col = COLORS[this.spawnIdx % COLORS.length];
      this.spawnIdx++;
      const v = this.game.spawnVehicle(kind, new THREE.Vector3(x, this.gy + 0.9, z), yaw, col);
      v.input.handbrake = true;
      this.cars.push(v);
      return v;
    } catch { return null; }
  }

  private removeCar(v: Vehicle | null) {
    if (!v) return;
    const i = this.cars.indexOf(v);
    if (i >= 0) this.cars.splice(i, 1);
    if (this.pickup === v) this.pickup = null;
    if (this.carried === v) this.carried = null;
    if (v.destroyed || this.game.player?.vehicle === v) return;
    try { this.game.removeVehicle(v); } catch { /* already gone */ }
  }

  private spawnIdleCar() {
    if (this.running || this.cars.some((c) => !c.destroyed)) return;
    this.spawnCar(PAD.x, PAD.z, PAD.yaw);
  }

  private begin(free = false) {
    if (this.running) return;
    if (!free && !charge(this.game, PAY.petty, 'crane magnet heist')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars entry needed`);
      return;
    }
    for (const c of [...this.cars]) this.removeCar(c);
    this.running = true;
    this.phase = 'pickup';
    this.left = RUN_S; this.done = 0; this.level = 0;
    this.yaw = -2.06; this.slewVel = 0;
    this.cableLen = MAX_LEN; this.cableTarget = MAX_LEN;
    this.phi = 0; this.phiVel = 0; this.checkAcc = 0; this.reloadT = 0;
    this.carried = null;
    this.used = [false, false, false, false];
    for (let i = 0; i < NEED; i++) this.markers.setColorAt(i, _col.set(0xffcf5a));
    this.pickup = this.spawnCar(PAD.x, PAD.z, PAD.yaw);
    this.game.bus.emit('mission', { kind: 'start', id: 'crane-magnet-heist', text: 'Lift 4 cars onto the markers' });
    this.game.hud.toast('CRANE MAGNET', `Lift ${NEED} cars in ${RUN_S / 60} minutes - level drops bank double`);
  }

  private end(ok: boolean, silent = false, levelBonus = false) {
    if (!this.running) return;
    this.running = false;
    if (this.carried) {
      this.carried.input.handbrake = true;
      this.carried.body.setLinvel(_zero, true);
      this.carried.body.setAngvel(_zero, true);
      this.carried = null;
    }
    this.setHud('');
    if (ok) {
      this.game.bus.emit('mission', { kind: 'pass', id: 'crane-magnet-heist', text: 'All 4 cars lifted' });
      this.game.bus.emit('cash', { amount: PAY.heist, reason: 'crane magnet heist' });
      if (levelBonus) this.game.bus.emit('cash', { amount: PAY.score, reason: 'crane magnet level bonus' });
      this.game.hud.toast('HEIST LOADED', levelBonus ? `+${PAY.heist + PAY.score} dollars - every drop level` : `+${PAY.heist} dollars`);
    } else if (!silent) {
      this.game.bus.emit('mission', { kind: 'fail', id: 'crane-magnet-heist' });
      this.game.hud.toast('HEIST FAILED', 'The cars stay where they fell');
    }
    this.spawnIdleCar();
  }

  private hook() {
    const car = this.pickup;
    if (!this.running || this.phase !== 'pickup' || !car || car.destroyed || this.game.player.vehicle === car) return;
    this.loadPos(_lp);
    const dx = car.position.x - _lp.x, dz = car.position.z - _lp.z;
    if (dx * dx + dz * dz > 3.4 * 3.4 || _lp.y > this.gy + 2.6) return;
    this.carried = car;
    this.pickup = null;
    this.phase = 'carry';
    car.input.handbrake = true;
    this.game.hud.toast('MAGNET LOCKED', 'Slew slow - let the swing die before you drop');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.4, position: new THREE.Vector3(CX, this.gy + 2, CZ) });
  }

  private releaseCar(bad: boolean, markerIdx = -1) {
    const car = this.carried;
    if (!car) return;
    this.loadPos(_lp);
    this.carried = null;
    if (markerIdx >= 0) {
      const m = MARKERS[markerIdx];
      car.input.handbrake = true;
      try {
        _q.setFromAxisAngle(_up, m.yaw);
        car.body.setTranslation({ x: CX + m.dx, y: this.gy + 0.9, z: CZ + m.dz }, true);
        car.body.setRotation({ x: _q.x, y: _q.y, z: _q.z, w: _q.w }, true);
        car.body.setLinvel(_zero, true);
        car.body.setAngvel(_zero, true);
      } catch { /* body gone */ }
      return;
    }
    car.input.handbrake = false;
    if (bad) {
      const vx = Math.cos(this.yaw) * this.phiVel * this.cableLen * 0.6;
      const vz = -Math.sin(this.yaw) * this.phiVel * this.cableLen * 0.6;
      try { car.body.setLinvel({ x: vx, y: -1.5, z: vz }, true); car.body.setAngvel(_zero, true); } catch { /* body gone */ }
    }
  }

  private dropCar() {
    if (!this.running || this.phase !== 'carry' || !this.carried) return;
    this.loadPos(_lp);
    if (_lp.y > this.gy + 1.6) { this.game.hud.toast('TOO HIGH', 'Lower the cable first'); return; }
    let best = -1, bd = DROP_R * DROP_R;
    for (let i = 0; i < NEED; i++) {
      if (this.used[i]) continue;
      const dx = _lp.x - (CX + MARKERS[i].dx), dz = _lp.z - (CZ + MARKERS[i].dz);
      const d2 = dx * dx + dz * dz;
      if (d2 < bd) { bd = d2; best = i; }
    }
    const level = Math.abs(this.phi) <= LEVEL_PHI && Math.abs(this.phiVel) <= LEVEL_VEL;
    if (best >= 0 && _lp.y <= this.gy + 1.6) {
      this.used[best] = true;
      this.markers.setColorAt(best, _col.set(0x3cdc5a));
      this.done++;
      if (level) this.level++;
      this.releaseCar(false, best);
      this.phi = 0; this.phiVel = 0;
      this.game.hud.toast(level ? 'LEVEL DROP!' : 'ON THE MARK', level ? `${this.done}/${NEED} cars - level, banks double` : `${this.done}/${NEED} cars down`);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(_lp.x, _lp.y, _lp.z) });
      if (this.done >= NEED) { this.end(true, false, this.level >= NEED); return; }
      this.phase = 'reload'; this.reloadT = 1.2;
    } else {
      this.releaseCar(true);
      this.phi = 0; this.phiVel = 0;
      const lost = takeUpTo(this.game, PAY.petty, 'crane magnet drop');
      try { this.game.wanted?.addHeat(40); } catch { /* heat optional */ }
      this.game.hud.toast('CAR DROPPED!', `-${lost} dollars - 40 heat, pick the next one`);
      this.phase = 'reload'; this.reloadT = 1.2;
    }
  }

  private failDrop() {
    if (!this.running || this.phase !== 'carry' || !this.carried) return;
    this.releaseCar(true);
    this.phi = 0; this.phiVel = 0;
    const lost = takeUpTo(this.game, PAY.petty, 'crane magnet drop');
    try { this.game.wanted?.addHeat(40); } catch { /* heat optional */ }
    this.game.hud.toast('CAR DROPPED!', `-${lost} dollars - 40 heat, pick the next one`);
    this.phase = 'reload'; this.reloadT = 1.2;
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private drawLoad() {
    this.tipWorld(_tip);
    this.loadPos(_lp);
    _dir.subVectors(_lp, _tip);
    this.cable.position.copy(_tip).add(_lp).multiplyScalar(0.5);
    this.cable.scale.set(1, Math.max(0.1, _dir.length()), 1);
    this.cable.quaternion.setFromUnitVectors(_up, _dir.normalize());
    this.magnet.position.set(_lp.x, _lp.y + 1.05, _lp.z);
    if (this.shadow) this.shadow.set(_lp.x, this.gy + 0.36, _lp.z, 2.4);
  }

  private carryCar() {
    const car = this.carried;
    if (!car || car.destroyed) return;
    _qy.setFromAxisAngle(_up, this.yaw + Math.PI / 2);
    _qx.setFromAxisAngle(_xAxis, this.phi * 0.45);
    _q.copy(_qy).multiply(_qx);
    try {
      car.body.setTranslation({ x: _lp.x, y: _lp.y, z: _lp.z }, true);
      car.body.setRotation({ x: _q.x, y: _q.y, z: _q.z, w: _q.w }, true);
      car.body.setLinvel(_zero, true);
      car.body.setAngvel(_zero, true);
    } catch { /* body gone */ }
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    if (dx * dx + dz * dz > NEAR * NEAR) return;
    const d = Math.min(dt, 0.05);
    const p = this.game.player?.position;
    const onFoot = !!p && !this.game.player.vehicle && !this.game.dead;
    const nearCab = !!p && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 49;

    if (!this.running) {
      if (onFoot && this.open() && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 36) {
        (this.game as any).interact?.offer({
          id: 'crane-magnet-heist', x: CX, y: this.gy + 1, z: CZ, r: 4, priority: 3,
          label: `Run the magnet crane - ${NEED} cars, ${PAY.heist} dollars`,
          act: () => this.begin(),
        });
        this.setHud(`CRANE MAGNET ${OPEN_H}:00-${CLOSE_H}:00 - lift ${NEED} cars, ${PAY.heist} dollars`);
      } else this.setHud('');
      this.slew.rotation.y = this.yaw;
      this.drawLoad();
      return;
    }

    this.left -= d;
    if (this.left <= 0) { this.end(false); return; }
    if (this.phase === 'reload') {
      this.reloadT -= d;
      if (this.reloadT <= 0) {
        this.phase = 'pickup';
        this.pickup = this.spawnCar(PAD.x, PAD.z, PAD.yaw);
      }
    }
    const slewIn = nearCab ? this.game.input.axis('KeyA', 'KeyD') : 0;
    const prevVel = this.slewVel;
    this.slewVel += (slewIn * 0.5 - this.slewVel) * Math.min(1, d * 1.4);
    const slewAccel = (this.slewVel - prevVel) / Math.max(d, 1e-4);
    this.yaw += this.slewVel * d;
    if (nearCab) this.cableTarget = THREE.MathUtils.clamp(this.cableTarget + this.game.input.axis('KeyS', 'KeyW') * 3 * d, MIN_LEN, MAX_LEN);
    this.cableLen += (this.cableTarget - this.cableLen) * Math.min(1, d * 2);
    this.phiVel += (-Math.sin(this.phi) * 2.6 - this.phiVel * 0.5 - slewAccel * 0.55) * d;
    this.phi += this.phiVel * d;
    if (this.phi > 1.2) this.phi = 1.2;
    else if (this.phi < -1.2) this.phi = -1.2;

    this.checkAcc += d;
    if (this.checkAcc >= 0.1) {
      this.checkAcc = 0;
      if (this.phase === 'carry' && Math.abs(this.phi) > SLIP_PHI) {
        this.game.hud.toast('MAGNET SLIPPED!', 'Too much swing - the car fell');
        this.failDrop();
      } else if (this.phase === 'pickup' && this.pickup && !this.pickup.destroyed && this.game.player.vehicle !== this.pickup) {
        const pd = (this.pickup.position.x - PAD.x) ** 2 + (this.pickup.position.z - PAD.z) ** 2;
        if (pd > 36) { this.removeCar(this.pickup); this.pickup = this.spawnCar(PAD.x, PAD.z, PAD.yaw); }
      }
    }

    this.loadPos(_lp);
    if (this.phase === 'pickup' && onFoot && nearCab && this.pickup && !this.pickup.destroyed) {
      const dx2 = this.pickup.position.x - _lp.x, dz2 = this.pickup.position.z - _lp.z;
      if (dx2 * dx2 + dz2 * dz2 < 3.4 * 3.4 && _lp.y <= this.gy + 2.6) {
        (this.game as any).interact?.offer({
          id: 'crane-magnet-hook', x: CX, y: this.gy + 1, z: CZ, r: 7, priority: 3,
          label: 'Magnet the car', act: () => this.hook(),
        });
      }
    }
    if (this.phase === 'carry' && onFoot && nearCab && this.carried && _lp.y <= this.gy + 1.6) {
      (this.game as any).interact?.offer({
        id: 'crane-magnet-drop', x: CX, y: this.gy + 1, z: CZ, r: 7, priority: 3,
        label: Math.abs(this.phi) > LEVEL_PHI ? 'Drop it (swinging!)' : 'Drop the car level',
        act: () => this.dropCar(),
      });
    }
    this.slew.rotation.y = this.yaw;
    this.drawLoad();
    if (this.phase === 'carry') this.carryCar();
    const swingPct = Math.round(Math.min(1, Math.abs(this.phi) / LEVEL_PHI) * 100);
    const mins = Math.floor(this.left / 60), secs = Math.floor(this.left % 60);
    const phaseName = this.phase === 'carry' ? 'CARRYING' : this.phase === 'pickup' ? 'HOOK UP' : 'NEXT CAR';
    this.setHud(`${phaseName} CARS ${this.done}/${NEED} LEVEL ${this.level}/${NEED} - swing ${swingPct}% - ${mins}:${secs < 10 ? '0' : ''}${secs}`);
  }

  debug() {
    return {
      active: this.running, visible: this.group.visible, running: this.running,
      phase: this.phase, done: this.done, level: this.level, left: Math.round(this.left),
      open: this.open(), swing: +Math.abs(this.phi).toFixed(3), cableLen: +this.cableLen.toFixed(2),
      cars: this.cars.length, x: CX, z: CZ,
    };
  }

  dispose() {
    this.disposed = true;
    this.running = false;
    for (const c of [...this.cars]) this.removeCar(c);
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    this.markers?.dispose();
    this.shadow?.remove();
    this.hud?.remove();
    this.setHud('');
    delete (this.game as any).craneMagnetHeist;
  }
}

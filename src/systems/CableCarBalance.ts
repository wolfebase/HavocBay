/**
 * S2172 - Cable Car Balance: the load swings against your hands.
 * At (-760, -1164), 10:00-18:00, on foot on a gentle west slope.
 * The fun is a gondola that swings when you brake: acceleration and
 * braking both pump the pendulum, so you brake early, let the swing
 * settle, and ride the return. A hard brake throws the load into
 * the cable. Land 4 gondolas (arrivals at either station, settled)
 * in 5 minutes for PAY.job; a cable strike or a swing miss costs 10 s.
 * Perf: 1 gondola, 1 station batch (R3), 1 blip, swing check 10 Hz
 * only in a ride, camera > 300 m returns early.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';

const CX = -760, CZ = -1164;
const NEAR = 300;
const RUN_SECONDS = 300;
const NEED = 4;
const PENALTY = 10;
const OPEN_H = 10, CLOSE_H = 18;
const X0 = -776, X1 = -744; // stations, cable along x at CZ
const CRUISE = 4.2;         // m/s when not braking
const LAND_SPEED = 1.3;     // must be slower than this at the dock
const LAND_LEAN = 0.35;     // and settled flatter than this
const STRIKE_LEAN = 0.85;
const _m = new THREE.Matrix4();
const _c = new THREE.Color();

export class CableCarBalance implements System {
  static anchor = { x: CX, z: CZ, r: 150 };
  private group = new THREE.Group();
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private riding = false;
  private landed = 0;
  private timeLeft = 0;
  private dir = 1;           // +1 eastbound, -1 westbound
  private pos = X0;          // gondola x along the cable
  private speed = 0;
  private lean = 0;          // pendulum angle, radians-ish (-1..1)
  private leanV = 0;
  private brakeToggle = false;
  private dwell = 0;         // pause at a dock before reversing
  private strikeCd = 0;
  private checkAcc = 0;      // 10 Hz swing-check accumulator
  private wins = 0;
  private pivot = new THREE.Group();
  private cabinMat: THREE.MeshStandardMaterial;
  private winMat: THREE.MeshBasicMaterial;
  private cableY = 83;
  private stations: InstBatch | null = null;
  private rings: InstBatch | null = null;
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 10 };
  private builtGeos: THREE.BufferGeometry[] = [];

  constructor(private game: Game) {
    (game as any).cableCarBalance = this;
    this.group.name = 'cable-car-balance';
    this.game.gfx.scene.add(this.group);
    this.cabinMat = mats.unique({ color: 0xd84a2a, roughness: 0.45, metalness: 0.35, emissive: 0xff7a33, emissiveIntensity: 0.25 });
    this.winMat = mats.uniqueBasic({ color: 0x9deeff });
    this.build();
    this.buildGondola();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    try { game.hud.region('bc').appendChild(this.hud); } catch { /* hud optional */ }
    this.syncGondola();
    this.registerPhoneApp();
  }

  private ground(x: number, z: number): number {
    try { const h = this.game.city?.heightAt(x, z); if (Number.isFinite(h)) return h; } catch { /* fallback */ }
    return 67.2;
  }

  private build() {
    const gy = this.ground(CX, CZ);
    this.cableY = Math.max(this.ground(X0, CZ), this.ground(X1, CZ)) + 16;
    // Dressed 12 m south of the track, clear of the cable line.
    props.add(this.group, 'gantry', { x: CX, z: CZ + 12, rotY: 0, text: 'CABLE CAR', color: 0xffd23f });
    props.add(this.group, 'crates', { x: CX - 5, y: this.ground(CX - 5, CZ + 11), z: CZ + 11, rotY: 0.35, color: 0xffd23f });
    props.add(this.group, 'neon', { x: CX + 2, y: this.ground(CX + 2, CZ + 12) + 4.2, z: CZ + 12, text: 'CABLE', color: 0xffd23f });
    props.add(this.group, 'lamp', { x: X1 + 2, y: this.ground(X1 + 2, CZ + 4), z: CZ + 4, color: 0xffd23f });
    // Cable + station towers, one merged mesh per material.
    const steel: THREE.BufferGeometry[] = [];
    const cable = new THREE.BoxGeometry(X1 - X0 + 10, 0.22, 0.22).toNonIndexed();
    cable.translate((X0 + X1) / 2, this.cableY, CZ); steel.push(cable);
    for (const sx of [X0, X1]) {
      for (const off of [-2.2, 2.2]) {
        const leg = new THREE.BoxGeometry(0.5, this.cableY - this.ground(sx, CZ + off), 0.5).toNonIndexed();
        leg.translate(sx, (this.cableY + this.ground(sx, CZ + off)) / 2, CZ + off); steel.push(leg);
      }
      const cross = new THREE.BoxGeometry(0.5, 0.5, 5.4).toNonIndexed();
      cross.translate(sx, this.cableY - 1.2, CZ); steel.push(cross);
      const deck = new THREE.BoxGeometry(7, 0.4, 6).toNonIndexed();
      deck.translate(sx, this.ground(sx, CZ) + 0.2, CZ); steel.push(deck);
    }
    const sGeo = mergeGeometries(steel, false); steel.forEach((g) => g.dispose());
    if (sGeo) {
      this.builtGeos.push(sGeo);
      const mesh = new THREE.Mesh(sGeo, mats.std({ color: 0x5a646e, roughness: 0.55, metalness: 0.7 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    // Station blocks as one instanced batch (R3).
    this.stations = inst.batch('box', 6, { owner: this.group, base: new THREE.Matrix4().makeScale(1, 1, 1), color: 0x8a5a3a });
    const spots: [number, number, number][] = [
      [X0 - 4.5, 0.6, CZ - 3.4], [X0 + 4.5, 0.6, CZ - 3.4], [X0, 0.6, CZ + 3.4],
      [X1 - 4.5, 0.6, CZ - 3.4], [X1 + 4.5, 0.6, CZ - 3.4], [X1, 0.6, CZ + 3.4],
    ];
    for (let i = 0; i < spots.length; i++) {
      _m.makeScale(1.2, 1.2, 1.2); _m.setPosition(spots[i][0], this.ground(spots[i][0], spots[i][2]) + 0.6, spots[i][2]);
      this.stations.setMatrixAt(i, _m);
    }
    this.stations.setColorAt(0, _c.set(0xd84a2a)); this.stations.setColorAt(3, _c.set(0x2f8f5b));
    // Dock rings (landing zones) + start ring.
    this.rings = inst.batch('ring', 3, { owner: this.group, base: new THREE.Matrix4().makeScale(3, 3, 3), color: 0xffd23f });
    _m.makeTranslation(X0, this.ground(X0, CZ) + 0.07, CZ); this.rings.setMatrixAt(0, _m);
    _m.makeTranslation(X1, this.ground(X1, CZ) + 0.07, CZ); this.rings.setMatrixAt(1, _m);
    _m.makeTranslation(CX, this.ground(CX, CZ + 12) + 0.06, CZ + 12); this.rings.setMatrixAt(2, _m);
    this.rings.setColorAt(1, _c.set(0x9dff5a));
  }

  private buildGondola() {
    const parts: THREE.BufferGeometry[] = [];
    const body = new THREE.BoxGeometry(2.4, 2.2, 2.1).toNonIndexed(); body.translate(0, -6.4, 0); parts.push(body);
    const roof = new THREE.BoxGeometry(2.7, 0.3, 2.4).toNonIndexed(); roof.translate(0, -4.95, 0); parts.push(roof);
    const wheel = new THREE.BoxGeometry(1.4, 0.6, 1.4).toNonIndexed(); wheel.translate(0, -0.3, 0); parts.push(wheel);
    for (const sx of [-0.8, 0.8]) for (const sz of [-0.7, 0.7]) {
      const cable = new THREE.BoxGeometry(0.09, 6.2, 0.09).toNonIndexed();
      cable.translate(sx, -3.1, sz); parts.push(cable);
    }
    const geo = mergeGeometries(parts, false); parts.forEach((g) => g.dispose());
    if (geo) {
      this.builtGeos.push(geo);
      const cabin = new THREE.Mesh(geo, this.cabinMat);
      cabin.castShadow = false;
      this.pivot.add(cabin);
    }
    const winGeo = new THREE.BoxGeometry(1.9, 0.9, 2.15).toNonIndexed();
    this.builtGeos.push(winGeo);
    const win = new THREE.Mesh(winGeo, this.winMat);
    win.position.y = -5.7; win.castShadow = false;
    this.pivot.add(win);
    this.pivot.position.set(this.pos, this.cableY, CZ);
    this.group.add(this.pivot);
  }

  private syncGondola() {
    this.pivot.position.set(this.pos, this.cableY, CZ);
    this.pivot.rotation.z = -this.lean * 0.55;
    this.pivot.rotation.x = Math.sin(this.game.time * 0.8) * 0.02;
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private toast(big: string, small = '') {
    try { this.game.hud?.toast(big, small, 3); } catch { /* hud optional */ }
  }

  private snd(file: string, vol = 0.6) {
    try { (this.game as any).audio?.play(`/assets/audio/kenney-interface-sounds/${file}`, { volume: vol, position: new THREE.Vector3(this.pos, this.cableY - 6, CZ) }); } catch { /* audio optional */ }
  }

  private open(): boolean {
    const h = this.game.gfx?.timeOfDay ?? 12;
    return h >= OPEN_H && h < CLOSE_H;
  }

  private registerPhoneApp() {
    try {
      const phone = (this.game as any).phone;
      if (phone && typeof phone.registerApp === 'function') {
        phone.registerApp({
          key: 'cablecar', name: 'CABLE CAR', glyph: 'C', bg: '#8a3b1a',
          rows: () => [{ t: 'Cable Car Balance', s: this.active ? `Landed ${this.landed}/4 - ${Math.ceil(this.timeLeft)}s` : `Open 10:00-18:00 - ${PAY.job} dollars`, c: '#ffd23f' }],
        });
      }
    } catch { /* phone optional */ }
  }

  start() {
    if (this.active) return;
    if (!this.game.player?.position) return;
    this.active = true;
    this.riding = true;
    this.landed = 0;
    this.timeLeft = RUN_SECONDS;
    this.pos = X0; this.speed = 0; this.dir = 1;
    this.lean = 0; this.leanV = 0; this.brakeToggle = false; this.dwell = 0; this.strikeCd = 0;
    this.syncGondola();
    this.toast('CABLE CAR', `Brake early, let it settle - land ${NEED} for ${PAY.job} dollars`);
    this.snd('click_001.ogg', 0.5);
  }

  stop() {
    if (!this.active && !this.riding) return;
    this.active = false; this.riding = false;
    this.pos = X0; this.speed = 0; this.lean = 0; this.leanV = 0; this.dwell = 0;
    this.syncGondola();
    this.setHud('');
  }

  busy(): boolean { return this.active; }

  private penalise(kind: string) {
    this.timeLeft -= PENALTY;
    this.toast(kind, `-${PENALTY}s - brake earlier, ride the return`);
    this.snd('back_001.ogg', 0.6);
  }

  private stepRide(d: number) {
    if (this.dwell > 0) {
      this.dwell -= d;
      if (this.dwell <= 0) { this.dir = -this.dir; this.speed = 0; this.leanV *= 0.5; }
      this.syncGondola();
      return;
    }
    // Brake: Space held (keyboard) or the tap offer toggle (phones).
    const braking = this.brakeToggle || this.game.input?.down('Space') === true;
    const want = braking ? 0 : CRUISE;
    const prevSpeed = this.speed;
    const accel = braking ? -5.5 : 2.6;
    this.speed += accel * d;
    if (!braking && this.speed > CRUISE) this.speed = CRUISE;
    if (this.speed < 0) this.speed = 0;
    const dv = this.speed - prevSpeed; // signed change pumps the pendulum
    // Pendulum (G2): acceleration pushes the load, gravity restores, wind nudges.
    const w = (this.game as any).weather;
    const windPush = w && typeof w.wind?.x === 'number' ? Math.max(-1, Math.min(1, w.wind.x * 0.06)) : 0;
    this.leanV += (-dv * 2.2 * this.dir - this.lean * 9 - this.leanV * 1.05 + windPush * 0.6) * d;
    this.lean += this.leanV * d;
    this.pos += this.dir * this.speed * d;
    // Cable strike: hard brake at speed threw the load into the cable.
    if (Math.abs(this.lean) >= STRIKE_LEAN && this.strikeCd <= 0) {
      this.strikeCd = 2.5;
      this.lean = Math.sign(this.lean) * (STRIKE_LEAN - 0.15);
      this.leanV = 0;
      this.speed *= 0.45;
      this.penalise('CABLE STRIKE!');
    }
    this.strikeCd -= d;
    // 10 Hz swing check at the docks only.
    this.checkAcc += d;
    if (this.checkAcc >= 0.1) {
      this.checkAcc = 0;
      const endX = this.dir > 0 ? X1 : X0;
      if ((this.dir > 0 && this.pos >= endX - 0.4) || (this.dir < 0 && this.pos <= endX + 0.4)) {
        this.pos = endX;
        if (this.dwell <= 0) {
          if (this.speed < LAND_SPEED && Math.abs(this.lean) < LAND_LEAN) {
            this.landed++;
            this.dwell = 1.4;
            this.speed = 0;
            this.toast(`LANDED ${this.landed}/${NEED}`, this.landed >= NEED ? 'Four clean landings!' : 'Settled - ride the return');
            this.snd('click_003.ogg', 0.7);
            if (this.landed >= NEED) { this.complete(); return; }
          } else {
            // Swing miss: bounce back the way we came.
            this.penalise('SWING MISS');
            this.dwell = 0.6;
            this.dir = -this.dir;
            this.speed = 2;
          }
        }
      }
    }
    this.syncGondola();
  }

  private complete() {
    this.active = false; this.riding = false;
    this.wins++;
    this.game.bus.emit('cash', { amount: PAY.job, reason: 'cable car balance' });
    this.toast('CABLE CAR COMPLETE', `+${PAY.job} dollars - four settled landings`);
    this.snd('bong_001.ogg', 0.8);
    this.setHud('');
  }

  update(dt: number) {
    const cam = this.game.gfx?.camera?.position;
    if (!cam) return;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    if (this.group.visible !== near) this.group.visible = near;
    if (!near) { this.setHud(''); return; }
    this.game.frameBlips.push(this.blip);
    const d = Math.min(dt, 0.05);
    if (this.active) {
      this.timeLeft -= d;
      if (this.timeLeft <= 0) {
        this.timeLeft = 0;
        this.toast('TIME UP', `You landed ${this.landed}/${NEED}`);
        this.stop();
        return;
      }
      if (this.riding) this.stepRide(d);
      const state = this.brakeToggle || this.game.input?.down('Space') ? 'BRAKING' : 'rolling';
      this.setHud(`LANDED ${this.landed}/${NEED} - ${Math.ceil(this.timeLeft)}s - ${state}, swing ${Math.abs(this.lean) < LAND_LEAN ? 'settled' : 'swinging!'}`);
      // Phone brake: one tap toggles, label flips so the next tap releases.
      (this.game as any).interact?.offer({
        id: 'cable-car-brake', x: this.pos, y: this.cableY - 6, z: CZ, r: 30, priority: 5,
        label: this.brakeToggle ? 'Release brake' : 'Brake - early!',
        act: () => { this.brakeToggle = !this.brakeToggle; },
      });
      return;
    }
    // Idle: gentle sway so the gondola is alive from the Show spot.
    this.lean = Math.sin(this.game.time * 0.6) * 0.06;
    this.syncGondola();
    this.setHud('');
    const p = this.game.player?.position;
    if (p && !this.game.player?.vehicle && !this.game.dead && this.open() && Math.hypot(p.x - CX, p.z - CZ) < 7) {
      this.setHud(`CABLE CAR - land 4 for ${PAY.job} dollars`);
      (this.game as any).interact?.offer({
        id: 'cable-car-start', x: CX, y: 1, z: CZ, r: 6, priority: 4,
        label: `Ride the cable car - land 4, ${PAY.job} dollars`,
        act: () => this.start(),
      });
    } else if (p && !this.open() && Math.hypot(p.x - CX, p.z - CZ) < 7) {
      this.setHud(`CABLE CAR - open 10:00-18:00`);
    }
  }

  debug() {
    return {
      active: this.active, visible: this.group.visible,
      riding: this.riding, landed: this.landed, timeLeft: Math.ceil(this.timeLeft),
      pos: Math.round(this.pos * 10) / 10, speed: Math.round(this.speed * 100) / 100,
      lean: Math.round(this.lean * 100) / 100, dir: this.dir, open: this.open(), wins: this.wins,
    };
  }

  dispose() {
    this.disposed = true;
    this.stop();
    this.game.gfx.scene.remove(this.group);
    for (const g of this.builtGeos) g.dispose();
    this.stations?.dispose();
    this.rings?.dispose();
    this.cabinMat.dispose();
    this.winMat.dispose();
    this.hud?.remove();
    delete (this.game as any).cableCarBalance;
  }
}

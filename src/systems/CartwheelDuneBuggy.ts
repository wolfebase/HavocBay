import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';

// The fun is landing on your roof and rolling back: a buggy that lands on
// wheels just drives on, but a roof landing arms a 6 s roll meter - press
// the roll offer twice and you cartwheel upright. Right 5 in 6 minutes.
const CX = 2000, CZ = -800;
const NEAR = 300;
const RUN_S = 360, NEED = 5, ROLL_S = 6, PENALTY_S = 10;
const OPEN_H = 9, CLOSE_H = 18;
const START_YAW = Math.PI / 2; // face east, down the gentle slope

const _m = new THREE.Matrix4();
const _v = new THREE.Vector3();
const _r = new THREE.Vector3();
const _c = new THREE.Color();

export class CartwheelDuneBuggy implements System {
  static anchor = { x: CX, z: CZ, r: 150 };
  private group = new THREE.Group();
  private disposed = false;
  private groundY = 50.2;
  private myGeos: THREE.BufferGeometry[] = [];
  private myMats: THREE.Material[] = [];

  private rings!: InstBatch;
  private blip: Blip = { x: CX, z: CZ, color: '#ffb02e', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private buggy: Vehicle | null = null;
  private propBuggy: THREE.Group | null = null;
  private scripted = false;

  private running = false;
  private left = RUN_S;
  private done = 0;
  private lastDone = -1;
  private roofStrikes = 0;
  private armed = false;
  private presses = 0;
  private rollLeft = 0;
  private checkAcc = 0;
  private wasAir = false;
  private flippedAir = false;
  private roofCd = 0;
  private scriptT = -1; // >= 0 while the fallback prop buggy is flipping
  private lastOpen = false;

  constructor(private game: Game) {
    (game as any).cartwheelDuneBuggy = this;
    this.group.name = 'cartwheel-dune-buggy';
    this.game.gfx.scene.add(this.group);
    this.groundY = this.heightAt(CX, CZ);
    this.build();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
  }

  private heightAt(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* flat fallback */ }
    return 50.2;
  }

  private build() {
    const gy = this.groundY;
    props.add(this.group, 'gantry', { x: CX, y: gy, z: CZ, rotY: START_YAW, text: 'CARTWHEEL', color: 0xffb02e });
    props.add(this.group, 'neon', { x: CX + 8, y: gy + 3.6, z: CZ + 8, rotY: Math.PI / 2, text: 'FLIP', color: 0xff5a2a });
    props.add(this.group, 'cones', { x: CX + 4, y: gy, z: CZ - 12, rotY: 0.3, color: 0xff8a2a });
    props.add(this.group, 'cones', { x: CX + 22, y: gy, z: CZ + 12, rotY: -0.4, color: 0xff8a2a });
    props.add(this.group, 'crates', { x: CX - 6, y: gy, z: CZ - 9, rotY: 0.4, color: 0x8a6a40 });
    props.add(this.group, 'barrels', { x: CX - 7, y: gy, z: CZ + 8, color: 0xd86a2e });
    props.add(this.group, 'tyres', { x: CX + 16, y: gy, z: CZ - 10, color: 0xd8322a });
    props.add(this.group, 'lamp', { x: CX - 4, y: gy, z: CZ + 6, color: 0xffd98a });
    props.add(this.group, 'floodlight', { x: CX + 12, y: gy, z: CZ - 10, rotY: 0.8, color: 0xfff2cc });

    // Gentle east slope: one low dirt wedge under the lane + side banks.
    const y0 = this.heightAt(CX - 2, CZ), y1 = this.heightAt(CX + 32, CZ);
    const ang = Math.atan2(y1 - y0, 34);
    const parts: THREE.BufferGeometry[] = [];
    const wedge = new THREE.BoxGeometry(36, 0.55, 9).toNonIndexed();
    wedge.rotateZ(ang); wedge.translate(CX + 15, (y0 + y1) / 2 + 0.08, CZ);
    parts.push(wedge);
    for (const s of [-1, 1]) {
      const bank = new THREE.BoxGeometry(36, 0.5, 1.4).toNonIndexed();
      bank.rotateZ(ang); bank.translate(CX + 15, (y0 + y1) / 2 + 0.1, CZ + s * 5.6);
      parts.push(bank);
    }
    const merged = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (merged) {
      this.myGeos.push(merged);
      const mesh = new THREE.Mesh(merged, mats.std({ color: 0xc9a86a, roughness: 1 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }

    // 1 ring batch: start ring + one goal ring per righted buggy, down-slope.
    this.rings = inst.batch('ring', NEED + 1, { owner: this.group, base: new THREE.Matrix4().makeScale(3, 3, 3), color: 0xff8a2a });
    for (let i = 0; i <= NEED; i++) {
      const x = i === 0 ? CX : CX + 8 + i * 6;
      _m.makeScale(1, 1, 1);
      _m.setPosition(x, this.heightAt(x, CZ) + 0.06, CZ);
      this.rings.setMatrixAt(i, _m);
    }

    try {
      const kind = 'race' in VEHICLE_SPECS ? 'race' : 'sports';
      if (typeof (this.game as any).spawnVehicle === 'function' && Array.isArray(this.game.vehicles)) {
        this.buggy = this.game.spawnVehicle(kind, new THREE.Vector3(CX, gy + 1, CZ), START_YAW, 0xff8a2a);
        if (this.buggy?.input) this.buggy.input.handbrake = true;
      }
    } catch { this.buggy = null; }
    if (!this.buggy) { this.scripted = true; this.propBuggy = this.makePropBuggy(); this.group.add(this.propBuggy); }
  }

  private makePropBuggy(): THREE.Group {
    const parts: THREE.BufferGeometry[] = [];
    const body = new THREE.BoxGeometry(1.6, 0.55, 3.4).toNonIndexed(); body.translate(0, 0.75, 0); parts.push(body);
    const cage = new THREE.BoxGeometry(1.3, 0.7, 1.6).toNonIndexed(); cage.translate(0, 1.35, -0.5); parts.push(cage);
    const nose = new THREE.BoxGeometry(1.4, 0.3, 0.8).toNonIndexed(); nose.translate(0, 0.6, 1.9); parts.push(nose);
    const merged = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    const g = new THREE.Group();
    if (merged) {
      this.myGeos.push(merged);
      const mesh = new THREE.Mesh(merged, mats.std({ color: 0xff8a2a, roughness: 0.5, metalness: 0.3 }));
      mesh.castShadow = false; g.add(mesh);
    }
    const wheelGeo = new THREE.CylinderGeometry(0.42, 0.42, 0.3, 12).toNonIndexed();
    this.myGeos.push(wheelGeo);
    const wheelMat = mats.std({ color: 0x141414, roughness: 0.9 });
    for (const [x, z] of [[-0.9, 1.3], [0.9, 1.3], [-0.9, -1.3], [0.9, -1.3]] as const) {
      const w = new THREE.Mesh(wheelGeo, wheelMat);
      w.rotation.z = Math.PI / 2; w.position.set(x, 0.42, z); w.castShadow = false; g.add(w);
    }
    g.position.set(CX, this.groundY + 0.1, CZ);
    g.rotation.y = START_YAW;
    g.userData.hero = true;
    return g;
  }

  private open(): boolean {
    const h = this.game.gfx?.timeOfDay ?? -1;
    return h >= OPEN_H && h < CLOSE_H;
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  busy(): boolean { return this.running; }
  start() { this.begin(); }
  stop() { this.end(false); }

  private begin() {
    if (this.running || !this.open()) return;
    if (!this.scripted && !this.buggy) return;
    if (this.scripted) { this.resetProp(); }
    else { this.resetBuggy(); }
    this.running = true; this.left = RUN_S; this.done = 0; this.roofStrikes = 0;
    this.armed = false; this.wasAir = false; this.flippedAir = false; this.scriptT = -1;
    this.game.bus.emit('mission', { kind: 'start', id: 'cartwheel-dune-buggy', text: `Right ${NEED} buggies after roof landings` });
    this.game.hud.toast('CARTWHEEL DUNE BUGGY', `Flip for the roof, roll twice in ${ROLL_S} s - ${NEED} rights pays ${PAY.big} dollars`);
    if (!this.scripted && this.buggy && this.game.player?.vehicle !== this.buggy) {
      try { this.game.player.enter(this.buggy); } catch { /* stay on foot */ }
    }
    if (this.scripted) this.scriptT = 0; // fallback: scripted flip, then the roll meter
  }

  private resetBuggy() {
    const v = this.buggy; if (!v || v.destroyed) return;
    try {
      v.body.setTranslation({ x: CX, y: this.heightAt(CX, CZ) + 1.1, z: CZ }, true);
      v.body.setRotation({ x: 0, y: Math.sin(START_YAW / 2), z: 0, w: Math.cos(START_YAW / 2) }, true);
      v.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
      v.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
      v.body.wakeUp();
      if (v.input) v.input.handbrake = false;
    } catch { /* body gone */ }
  }

  private resetProp() {
    if (!this.propBuggy) return;
    this.propBuggy.position.set(CX, this.groundY + 0.1, CZ);
    this.propBuggy.rotation.set(0, START_YAW, 0);
  }

  private penalize(label: string, detail: string) {
    this.left = Math.max(0, this.left - PENALTY_S);
    this.game.hud.toast(label, detail);
    if (this.left <= 0) this.end(false);
  }

  private armRoof() {
    if (this.armed || !this.running) return;
    const second = this.roofStrikes >= 1;
    this.roofStrikes++;
    this.armed = true; this.presses = 0; this.rollLeft = ROLL_S;
    if (second) this.penalize('SECOND ROOF LANDING!', `Same buggy on its roof again - minus ${PENALTY_S} seconds`);
    this.game.hud.toast('ON THE ROOF!', `Roll twice in ${ROLL_S} s - ${this.presses} of 2`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/impactMetal_light_001.ogg', { volume: 0.5, position: { x: CX, y: this.groundY + 2, z: CZ } }); } catch { /* sound optional */ }
  }

  private rollPress() {
    if (!this.running || !this.armed) return;
    this.presses++;
    if (this.presses === 1) {
      this.game.hud.toast('ROLL 1 OF 2!', 'One more - roll again now');
      const v = this.buggy;
      if (v && !v.destroyed) {
        try {
          const t = v.position;
          v.body.setTranslation({ x: t.x, y: Math.max(t.y, this.heightAt(t.x, t.z) + 1.2), z: t.z }, true);
          _r.set(1, 0, 0).applyQuaternion(v.quaternion);
          v.body.setAngvel({ x: _r.x * 9, y: _r.y * 9, z: _r.z * 9 }, true);
          v.body.wakeUp();
        } catch { /* body gone */ }
      } else if (this.propBuggy) {
        this.propBuggy.rotation.x -= 1.2;
      }
      return;
    }
    // Second press: right it and bank the save.
    this.armed = false; this.presses = 0;
    if (!this.scripted && this.buggy && !this.buggy.destroyed) {
      try {
        const v = this.buggy;
        this.buggy.forward(_v);
        const yaw = Math.atan2(_v.x, _v.z);
        const t = v.position;
        v.body.setTranslation({ x: t.x, y: this.heightAt(t.x, t.z) + 1.1, z: t.z }, true);
        v.body.setRotation({ x: 0, y: Math.sin(yaw / 2), z: 0, w: Math.cos(yaw / 2) }, true);
        v.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
        v.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
        v.body.wakeUp();
      } catch { /* body gone */ }
    } else if (this.propBuggy) {
      this.resetProp();
    }
    this.done++;
    this.game.hud.toast(`RIGHTED ${this.done} OF ${NEED}`, this.done >= NEED ? 'Five buggies rolled back - payout time' : 'Wheels down - flip for another roof');
    if (this.done >= NEED) this.end(true);
  }

  private missRoll() {
    this.armed = false; this.presses = 0;
    this.penalize('ROLL MISSED!', `The dune kept the buggy - minus ${PENALTY_S} seconds`);
    if (!this.running) return;
    if (this.scripted) this.resetProp();
    else this.resetBuggy();
  }

  private end(ok: boolean) {
    if (!this.running) return;
    this.running = false; this.armed = false; this.scriptT = -1;
    this.setHud('');
    if (ok) {
      this.game.bus.emit('mission', { kind: 'pass', id: 'cartwheel-dune-buggy', text: `Righted ${NEED} buggies after roof landings` });
      this.game.bus.emit('cash', { amount: PAY.big, reason: 'cartwheel dune buggy' });
      this.game.hud.toast('CARTWHEEL CHAMPION', `+${PAY.big} dollars - five roofs, five rolls`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'cartwheel-dune-buggy' });
    }
  }

  private flipAssist(v: Vehicle) {
    try {
      const mass = (v as any).spec?.mass ?? 850;
      _r.set(1, 0, 0).applyQuaternion(v.quaternion);
      const a = v.body.angvel();
      v.body.setAngvel({ x: a.x + _r.x * -7.5, y: a.y + _r.y * -7.5, z: a.z + _r.z * -7.5 }, true);
      v.body.applyImpulse({ x: 0, y: mass * 2.4, z: 0 }, true);
      v.body.wakeUp();
    } catch { /* body gone */ }
  }

  private checkRun() { // 10 Hz, only while a run is live
    if (!this.running) return;
    this.roofCd = Math.max(0, this.roofCd - 0.1);
    if (this.armed) {
      this.rollLeft -= 0.1;
      if (this.rollLeft <= 0) this.missRoll();
      return;
    }
    if (this.scripted) {
      if (this.scriptT >= 0) {
        this.scriptT += 0.1;
        if (this.propBuggy) this.propBuggy.rotation.x = -Math.PI * Math.min(1, this.scriptT / 1.4);
        if (this.scriptT >= 1.4) { this.scriptT = -1; this.armRoof(); }
      }
      return;
    }
    const v = this.buggy;
    if (!v || v.destroyed || !v.body?.isValid?.()) { this.end(false); return; }
    const p = v.position;
    const clearance = p.y - this.heightAt(p.x, p.z);
    const air = clearance > 1.1;
    if (air && !this.wasAir) {
      this.flippedAir = false;
      if (p.x > CX - 2 && p.x < CX + 34 && Math.abs(p.z - CZ) < 14 && Math.abs(v.speed) > 7 && !this.flippedAir) {
        this.flipAssist(v); this.flippedAir = true;
      }
    }
    if (!air && this.wasAir) { // touchdown
      if (v.upright < -0.45) this.armRoof();
      else if (v.upright > 0.55) this.game.hud.toast('ON WHEELS', 'Clean landing - you wanted the roof, flip harder');
    }
    if (!air && this.roofCd <= 0 && v.upright < -0.7 && clearance < 0.9) {
      this.roofCd = 1.2;
      this.armRoof();
    }
    this.wasAir = air;
  }

  private refreshRings() {
    if (this.lastDone === this.done) return;
    this.lastDone = this.done;
    for (let i = 1; i <= NEED; i++) this.rings.setColorAt(i, _c.setHex(i <= this.done ? 0x3cdc5a : 0xff8a2a));
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const cdx = cam.x - CX, cdz = cam.z - CZ;
    if (cdx * cdx + cdz * cdz > NEAR * NEAR) { this.setHud(''); this.group.visible = false; return; }
    this.group.visible = true;
    const d = Math.min(dt, 0.05);
    const open = this.open();
    if (open !== this.lastOpen) { this.lastOpen = open; if (!open && this.running) this.end(false); }
    this.refreshRings();
    const p = this.game.player?.position;
    if (!p) { this.setHud(''); return; }

    if (!this.running) {
      if (open && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 144) {
        this.game.frameBlips.push(this.blip);
        (this.game as any).interact?.offer({
          id: 'cartwheel-dune-buggy', x: CX, y: this.groundY + 1, z: CZ, r: 12, priority: 3, vehicleOk: true,
          label: `Cartwheel - ${NEED} roof rights, ${PAY.big} dollars`,
          act: () => this.begin(),
        });
        this.setHud(`CARTWHEEL ${OPEN_H}:00-${CLOSE_H}:00 - flip for the roof`);
      } else this.setHud('');
      return;
    }

    this.left -= d;
    if (this.left <= 0) { this.end(false); this.game.hud.toast('OUT OF TIME', 'The dunes kept the rest'); return; }

    this.checkAcc += d;
    if (this.checkAcc >= 0.1) { this.checkAcc = 0; this.checkRun(); if (!this.running) return; }

    const bx = this.scripted ? CX : (this.buggy?.position.x ?? CX);
    const bz = this.scripted ? CZ : (this.buggy?.position.z ?? CZ);
    const by = this.scripted ? this.groundY + 1 : (this.buggy?.position.y ?? this.groundY + 1);
    if (this.armed && (p.x - bx) ** 2 + (p.z - bz) ** 2 < 1600) {
      (this.game as any).interact?.offer({
        id: 'cartwheel-roll', x: bx, y: by + 1, z: bz, r: 40, priority: 5, vehicleOk: true,
        label: `ROLL ${this.presses + 1} OF 2 - ${Math.ceil(this.rollLeft)}s`,
        act: () => this.rollPress(),
      });
    }
    const mins = Math.floor(this.left / 60), secs = Math.floor(this.left % 60);
    const state = this.armed ? `ROLL ${this.presses}/2 - ${Math.ceil(this.rollLeft)}s` : this.scriptT >= 0 ? 'FLIPPING' : 'FLIP FOR THE ROOF';
    this.setHud(`CARTWHEEL ${this.done}/${NEED} - ${state} - ${mins}:${secs < 10 ? '0' : ''}${secs}`);
  }

  debug() {
    return {
      active: this.running, visible: this.group.visible,
      running: this.running, done: this.done, armed: this.armed, presses: this.presses,
      left: Math.round(this.left), open: this.open(), scripted: this.scripted,
      buggy: this.buggy ? !this.buggy.destroyed : false, x: CX, z: CZ,
    };
  }

  dispose() {
    this.disposed = true;
    this.running = false; this.armed = false;
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    for (const m of this.myMats) m.dispose();
    this.rings?.dispose();
    if (this.buggy && !this.buggy.destroyed && typeof this.game.removeVehicle === 'function') {
      try { this.game.removeVehicle(this.buggy); } catch { /* already gone */ }
    }
    this.buggy = null;
    this.hud?.remove();
    delete (this.game as any).cartwheelDuneBuggy;
  }
}

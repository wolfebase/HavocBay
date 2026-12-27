import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';

// Dock water tank on the east strip. Tank centre (CX, CZ), stall / log start
// 12 m south of it, delivery pad 12 m further south. The log rolls NORTH
// toward the tank when it tips, so you walk it south by stepping against
// the tip. The tank is a wooden dock water tank, radius 7, rim 0.6 m.
const CX = -517, CZ = -160;
const START_Z = CZ + 12; // -148
const DELIVER_Z = START_Z + 12; // -136
const TRACK_LEN = DELIVER_Z - START_Z; // 12 m
const POND_R = 7;
const NEAR = 300;
const ROUND_S = 240;
const NEED_LOGS = 4;
const PENALTY_S = 10;
const STEP_M = 1.5;
const LOG_R = 0.45;

const _m = new THREE.Matrix4();
const _c = new THREE.Color();

export class LogRollBalance implements System {
  static anchor = { x: CX, z: CZ, r: 150 };
  private group = new THREE.Group();
  private runGroup = new THREE.Group();
  private restRing!: InstHandle;
  private disposed = false;
  private groundY = 0;
  private waterY = 0.15;
  private log: THREE.Mesh;
  private logGeo: THREE.BufferGeometry;
  private rings: InstBatch;
  private blip: Blip = { x: CX, z: START_Z, color: '#e8a83c', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';

  private running = false;
  private left = 0;
  private logsDone = 0;
  private pos = 0;        // metres south of the start
  private lean = 0;       // -1..1, negative tips north (toward the pond)
  private leanV = 0;
  private roll = 0;       // visual spin of the log
  private tickAcc = 0;    // 10 Hz tip check
  private keyAcc = 0;     // keyboard step throttle
  private shownRingColor = -1;

  constructor(private game: Game) {
    (game as any).logRollBalance = this;
    this.group.name = 'log-roll-balance';
    this.runGroup.name = 'log-roll-balance-run';
    this.runGroup.visible = false;
    this.group.add(this.runGroup);
    this.game.gfx.scene.add(this.group);
    try {
      const g = this.game.city.heightAt(CX, START_Z);
      if (Number.isFinite(g)) this.groundY = g;
    } catch { /* flat fallback */ }
    this.waterY = this.groundY + 0.15;
    this.build();
    this.logGeo = new THREE.CylinderGeometry(LOG_R, LOG_R, 3.4, 18);
    this.log = new THREE.Mesh(this.logGeo, mats.look('wood'));
    this.log.castShadow = false;
    this.log.visible = false; // logs appear only while a run is live
    this.log.rotation.z = Math.PI / 2; // axis along X, rolls along Z
    this.group.add(this.log);
    this.rings = inst.batch('ring', 4, { owner: this.group, base: new THREE.Matrix4().makeScale(1.6, 1, 1.6) });
    this.rings.visible = false;
    this.placeRings();
    // Rest front only: LOG sign just south of the tank wall and a 2.5 m ring
    // on the tank (above the water). Dressing and logs are run-only.
    props.add(this.group, 'sign', { x: CX, y: this.groundY, z: CZ + 9.2, rotY: Math.PI / 2, text: 'LOG', color: 0xe8a83c });
    this.restRing = inst.add('ring', { x: CX, y: this.waterY + 0.06, z: CZ, scale: 2.5, color: 0xe8a83c, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
    this.updateLogMesh();
  }

  private build() {
    const gy = this.groundY;
    // Wooden water tank: dark water inside a 0.6 m stave wall with a rim
    // ring, on low stone footings, with a floating log raft in the middle.
    const water = new THREE.Mesh(new THREE.CircleGeometry(POND_R - 0.25, 36).rotateX(-Math.PI / 2), mats.basic({ color: 0x1d333c }));
    water.position.set(CX, this.waterY, CZ);
    water.receiveShadow = true;
    this.group.add(water);
    const parts: THREE.BufferGeometry[] = [];
    const N = 28;
    for (let i = 0; i < N; i++) {
      const a = (i / N) * Math.PI * 2;
      const g = new THREE.BoxGeometry(1.55, 0.6, 0.3).toNonIndexed();
      g.rotateY(-a);
      g.translate(CX + Math.cos(a) * (POND_R - 0.15), gy + 0.3, CZ + Math.sin(a) * (POND_R - 0.15));
      parts.push(g);
    }
    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * Math.PI * 2 + 0.3;
      const g = new THREE.BoxGeometry(0.5, 0.45, 0.5).toNonIndexed();
      g.translate(CX + Math.cos(a) * (POND_R - 0.5), gy + 0.22, CZ + Math.sin(a) * (POND_R - 0.5));
      parts.push(g);
    }
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2;
      const g = new THREE.DodecahedronGeometry(0.4, 0).toNonIndexed();
      g.translate(CX + Math.cos(a) * (POND_R + 0.9), gy + 0.2, CZ + Math.sin(a) * (POND_R + 0.9));
      parts.push(g);
    }
    const merged = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (merged) {
      const wall = new THREE.Mesh(merged, mats.std({ color: 0x7a5a36, roughness: 0.9 }));
      wall.castShadow = false; wall.receiveShadow = true;
      this.group.add(wall);
    }
    const rim = new THREE.Mesh(new THREE.TorusGeometry(POND_R - 0.15, 0.16, 8, 36).rotateX(Math.PI / 2), mats.std({ color: 0x5a4026, roughness: 0.85 }));
    rim.position.set(CX, gy + 0.62, CZ);
    rim.castShadow = false;
    this.group.add(rim);
    const raft = new THREE.Mesh(new THREE.CylinderGeometry(0.45, 0.45, 4.4, 14).rotateZ(Math.PI / 2), mats.look('wood'));
    raft.position.set(CX, this.waterY + 0.05, CZ);
    raft.rotation.y = 0.5;
    raft.castShadow = false;
    this.group.add(raft);
    // dressing: rust stall, lamp, crates and bench south of the tank
    props.add(this.runGroup, 'stall', { x: CX, y: gy, z: START_Z, rotY: Math.PI / 2, text: 'LOG ROLL', color: 0x8a4a2a });
    props.add(this.runGroup, 'lamp', { x: CX + 2.2, y: gy, z: START_Z + 3.4, color: 0xffd98a });
    props.add(this.runGroup, 'crates', { x: CX - 2.6, y: gy, z: START_Z + 2.6, rotY: 0.4, color: 0x8a6a40 });
    props.add(this.runGroup, 'bench', { x: CX - 1.4, y: gy, z: START_Z + 4.2, rotY: -0.3, color: 0x6a4a2a });
    props.add(this.runGroup, 'cones', { x: CX, y: gy, z: DELIVER_Z + 3, rotY: Math.PI / 2, color: 0xd8322a });
  }

  private placeRings() {
    _m.makeTranslation(CX, this.groundY + 0.06, START_Z);
    this.rings.setMatrixAt(0, _m);
    this.rings.setColorAt(0, _c.setHex(0xe8a83c));
    _m.makeTranslation(CX, this.groundY + 0.06, DELIVER_Z);
    this.rings.setMatrixAt(1, _m);
    this.rings.setColorAt(1, _c.setHex(0x3cdc5a));
    _m.makeTranslation(CX, this.groundY + 0.06, CZ + POND_R);
    this.rings.setMatrixAt(2, _m);
    this.rings.setColorAt(2, _c.setHex(0xff5544));
    this.rings.count = 4;
  }

  private open(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= 10 && h < 18;
  }

  private windX(): number {
    const w = (this.game as any).weather?.wind;
    return w && typeof w.x === 'number' ? w.x : 0;
  }

  private raining(): boolean {
    const w = (this.game as any).weather;
    return !!w && (w.raining === true || typeof w.cur?.rain === 'number' && w.cur.rain > 0.3);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  busy(): boolean { return this.running; }

  private logZ(): number { return START_Z + this.pos; }

  private updateLogMesh() {
    this.log.position.set(CX, this.groundY + LOG_R, this.logZ());
    this.log.rotation.z = Math.PI / 2;
    this.log.rotation.x = this.roll;
    this.log.rotation.y = -this.lean * 0.32;
    _m.makeTranslation(CX, this.groundY + 0.06, this.logZ());
    this.rings.setMatrixAt(3, _m);
    const col = Math.abs(this.lean) > 0.7 ? 0xff4433 : Math.abs(this.lean) > 0.35 ? 0xffc833 : 0x3cdc5a;
    if (col !== this.shownRingColor) {
      this.shownRingColor = col;
      this.rings.setColorAt(3, _c.setHex(col));
    }
  }

  private start() {
    if (this.running || !this.open()) return;
    this.running = true;
    this.runGroup.visible = true;
    this.log.visible = true;
    this.rings.visible = true;
    this.restRing.setVisible(false);
    this.left = ROUND_S;
    this.logsDone = 0;
    this.resetLog();
    this.game.bus.emit('mission', { kind: 'start', id: 'log-roll-balance', text: 'Walk 4 logs to the green pad' });
    this.game.hud.toast('LOG ROLL', `Walk ${NEED_LOGS} logs in ${ROUND_S / 60} minutes - step against the tip`);
  }

  private resetLog() {
    this.pos = 0;
    this.lean = 0;
    this.leanV = 0;
    this.updateLogMesh();
  }

  // Step the log: dir +1 south (away from pond), -1 north (toward pond).
  // Stepping against the tip calms the lean and rolls the log; stepping with
  // the tip feeds it. A step that carries the log past the pond edge loses it.
  private step(dir: number) {
    if (!this.running) return;
    const against = (dir > 0) !== (this.lean >= 0);
    if (against) {
      this.lean += dir * 0.38;
      this.leanV += dir * 0.5;
    } else {
      this.lean -= dir * 0.45;
      this.leanV -= dir * 0.6;
    }
    this.pos += dir * STEP_M;
    this.roll += (dir * STEP_M) / LOG_R;
    if (this.pos >= TRACK_LEN) {
      this.logsDone++;
      this.game.hud.toast(`LOG ${this.logsDone}/${NEED_LOGS} DELIVERED!`, this.logsDone >= NEED_LOGS ? 'All four logs walked' : 'Next log - step against the tip');
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: { x: CX, y: this.groundY + 1, z: this.logZ() } });
      if (this.logsDone >= NEED_LOGS) {
        this.running = false;
        this.hideRun();
        this.game.bus.emit('mission', { kind: 'pass', id: 'log-roll-balance' });
        this.game.bus.emit('cash', { amount: PAY.gig, reason: 'log roll balance' });
        this.game.hud.toast('LOG ROLL CHAMPION', `+${PAY.gig} dollars`);
        this.setHud('');
        this.resetLog();
        return;
      }
      this.resetLog();
      return;
    }
    if (this.pos < -1.5) {
      this.left = Math.max(0, this.left - PENALTY_S);
      this.game.hud.toast('INTO THE TANK!', `Wrong step - minus ${PENALTY_S} seconds`);
      (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/splash_001.ogg', { volume: 0.5, position: { x: CX, y: this.groundY + 1, z: this.logZ() } });
      this.resetLog();
      if (this.left <= 0) this.stop(false);
      return;
    }
    this.updateLogMesh();
  }

  private tipFail() {
    this.left = Math.max(0, this.left - PENALTY_S);
    this.game.hud.toast('TIPPED!', `The log rolled away - minus ${PENALTY_S} seconds`);
    this.resetLog();
    if (this.left <= 0) this.stop(false);
  }

  private hideRun() {
    this.runGroup.visible = false;
    this.log.visible = false;
    this.rings.visible = false;
    this.restRing.setVisible(true);
  }

  stop(ok = true) {
    if (!this.running) return;
    this.running = false;
    this.hideRun();
    if (!ok) this.game.bus.emit('mission', { kind: 'fail', id: 'log-roll-balance' });
    this.setHud('');
    this.resetLog();
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { this.setHud(''); return; }
    const d = Math.min(dt, 0.05);
    const p = this.game.player.position;
    const onFoot = !this.game.player.vehicle && !this.game.dead;
    const atStart = onFoot && (p.x - CX) ** 2 + (p.z - START_Z) ** 2 < 36;
    const atLog = onFoot && (p.x - CX) ** 2 + (p.z - this.logZ()) ** 2 < 36;
    if (this.open() && (atStart || atLog)) this.game.frameBlips.push(this.blip);

    if (!this.running && atStart && this.open()) {
      (this.game as any).interact?.offer({
        id: 'log-roll-balance', x: CX, y: 1, z: START_Z, r: 4, priority: 3,
        label: `Walk a log - ${NEED_LOGS} logs in ${ROUND_S / 60} minutes pays ${PAY.gig} dollars`,
        act: () => this.start(),
      });
      this.setHud(`Log roll opens 10:00-18:00 - walk ${NEED_LOGS} logs, step against the tip`);
    } else if (this.running && atLog) {
      const dir = this.lean >= 0 ? -1 : 1;
      (this.game as any).interact?.offer({
        id: 'log-roll-balance', x: CX, y: 1, z: this.logZ(), r: 4, priority: 4,
        label: `Step ${dir > 0 ? 'south' : 'north'} - against the tip (${this.logsDone}/${NEED_LOGS} logs)`,
        act: () => this.step(dir),
      });
    } else if (!this.running) {
      this.setHud('');
    }

    if (this.running) {
      this.left -= d;
      if (this.left <= 0) { this.stop(false); return; }
      const arrow = this.lean < -0.15 ? 'TIP TO POND' : this.lean > 0.15 ? 'TIP AWAY >>' : 'steady';
      this.setHud(`LOG ${this.logsDone}/${NEED_LOGS} - ${Math.ceil(this.left)}s - ${arrow} - step against it`);
      // tip check 10 Hz only while a run is live
      this.tickAcc += d;
      if (this.tickAcc >= 0.1) {
        this.tickAcc = 0;
        const gust = this.windX() * 0.09 + Math.sin(this.game.time * 1.7) * 0.16;
        const slick = this.raining() ? 1.25 : 1;
        this.leanV += (this.lean * 2.6 * slick + gust) * 0.1;
        this.leanV *= 0.92;
        this.lean += this.leanV * 0.1;
        // keyboard steps: W/S, throttled; W is south (away from pond), S is north
        this.keyAcc -= 0.1;
        if (this.keyAcc <= 0 && onFoot) {
          let ax = 0;
          try { ax = this.game.input.axis('KeyS', 'KeyW'); } catch { ax = 0; }
          if (ax > 0.4) { this.keyAcc = 0.28; this.step(1); }
          else if (ax < -0.4) { this.keyAcc = 0.28; this.step(-1); }
        }
        if (Math.abs(this.lean) >= 1) { this.tipFail(); return; }
        this.updateLogMesh();
      }
    } else if (!atStart) {
      this.setHud('');
    }
  }

  debug() {
    return {
      active: this.running, visible: this.group.visible,
      running: this.running, logsDone: this.logsDone, pos: Math.round(this.pos * 10) / 10,
      lean: Math.round(this.lean * 100) / 100, left: Math.round(this.left), open: this.open(),
      x: CX, z: START_Z, groundY: this.groundY,
    };
  }

  dispose() {
    this.disposed = true;
    this.running = false;
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.logGeo.dispose();
    this.rings.dispose();
    this.restRing.remove();
    this.hud?.remove();
    delete (this.game as any).logRollBalance;
  }
}

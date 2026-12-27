import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';

const CX = -133, CZ = -235;            // stall centre / anchor, 20 m east of the old corner
const STALL_X = -133, STALL_Z = -235;  // stall on the north sidewalk, 11 m off the -246 road, 31 m off -164
const LANE_Z = -249.2;                 // south driving lane, clear of the stall // road: only during a run
const STOP_X = -133;                   // bus window stops opposite the stall
const NEAR = 300;
const DWELL = 2;                       // doors open only this long
const RUN_TIME = 90;
const _m = new THREE.Matrix4();
const _c = new THREE.Color();
const _q = new THREE.Quaternion();
const _e = new THREE.Euler();

type Phase = 'approach' | 'dwell' | 'depart';

export class BusWindowToss implements System {
  static anchor = { x: CX, z: CZ, r: 140 };
  private group = new THREE.Group();
  private busGroup = new THREE.Group();   // fallback local bus only
  private disposed = false;
  private running = false;
  private bus: Vehicle | null = null;
  private fallback = false;
  private phase: Phase = 'approach';
  private busX = -215;
  private dwellT = 0;
  private stopCount = 0;
  private hits = 0;
  private timeLeft = RUN_TIME;
  private checkAcc = 0;
  private doorsOpen = false;
  private flyT = -1;                      // <0 idle, else 0..1 parcel in flight
  private flyFrom = { x: 0, y: 0, z: 0 };
  private flyKind: 'hit' | 'miss' | 'passenger' = 'miss';
  private parcelsDirty = true;
  private windowH: InstHandle | null = null;
  private doorH: InstHandle | null = null;
  private passengerH: InstHandle | null = null;
  private flyH: InstHandle | null = null;
  private startRing: InstHandle | null = null;
  private parcelBatch: InstBatch | null = null;
  private blip: Blip = { x: STALL_X, z: STALL_Z, color: '#ffd23f', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private myGeos: THREE.BufferGeometry[] = [];

  constructor(private game: Game) {
    (game as any).busWindowToss = this;
    this.group.name = 'bus-window-toss';
    this.game.gfx.scene.add(this.group);
    this.build();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
  }

  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= 10 && h < 18; }
  private passengerHere(): boolean { return this.stopCount > 0 && this.stopCount % 3 === 0; }
  busy(): boolean { return this.running; }

  private build() {
    props.add(this.group, 'stall', { x: STALL_X, z: STALL_Z, rotY: Math.PI, text: 'PARCEL\nTOSS', color: 0xffd23f });
    props.add(this.group, 'lamp', { x: STALL_X - 4, z: STALL_Z + 1, color: 0xffd23f });
    props.add(this.group, 'neon', { x: STALL_X + 2, y: 4.2, z: STALL_Z + 1, rotY: Math.PI, text: 'TOSS', color: 0xffd23f });
    props.add(this.group, 'crates', { x: STALL_X + 4, z: STALL_Z + 1, rotY: -0.3, color: 0xffd23f });
    props.add(this.group, 'barrier', { x: STALL_X - 7, z: STALL_Z + 1, rotY: 0.15, color: 0xff7a1a });
    this.startRing = inst.add('ring', { x: STALL_X, y: 0.05, z: STALL_Z, scale: 2.4, color: 0xffd23f, owner: this.group });
    this.windowH = inst.add('box', { x: STOP_X + 1, y: 1.9, z: LANE_Z + 1.42, color: 0xffd23f, owner: this.group, visible: false });
    this.windowH.setTRS(STOP_X + 1, 1.9, LANE_Z + 1.42, 0.14, 1.15, 2.0);
    this.doorH = inst.add('box', { x: STOP_X + 5.2, y: 1.0, z: LANE_Z + 1.42, color: 0x35e0ff, owner: this.group, visible: false });
    this.doorH.setTRS(STOP_X + 5.2, 1.0, LANE_Z + 1.42, 0.14, 1.9, 1.6);
    this.passengerH = inst.add('sphere', { x: STOP_X + 1, y: 1.7, z: LANE_Z + 1.1, scale: 0.45, color: 0xff5555, owner: this.group, visible: false });
    this.flyH = inst.add('box', { x: STALL_X, y: 1.2, z: STALL_Z, color: 0xffd23f, owner: this.group, visible: false });
    this.flyH.setTRS(STALL_X, 1.2, STALL_Z, 0.45, 0.35, 0.45);
    this.parcelBatch = inst.batch('box', 5, { owner: this.group, base: new THREE.Matrix4().makeScale(0.45, 0.35, 0.45), color: 0xffd23f });
    this.layoutParcels();
    this.busGroup.name = 'bus-window-toss-fallback-bus';
    this.busGroup.visible = false;
    this.group.add(this.busGroup);
  }

  private layoutParcels() {
    if (!this.parcelBatch) return;
    for (let i = 0; i < 5; i++) {
      _m.makeTranslation(STALL_X - 1.2 + i * 0.6, 0.18 + (i % 2) * 0.38, STALL_Z + 2.2);
      this.parcelBatch.setMatrixAt(i, _m);
      this.parcelBatch.setColorAt(i, _c.set(0xffd23f));
    }
    this.parcelBatch.count = Math.max(0, 5 - this.hits);
    this.parcelsDirty = false;
  }

  private buildFallbackBus() {
    const parts: THREE.BufferGeometry[] = [];
    const add = (w: number, h: number, d: number, x: number, y: number, z: number) => {
      const g = new THREE.BoxGeometry(w, h, d).toNonIndexed(); g.translate(x, y, z); parts.push(g);
    };
    add(2.7, 2.7, 12, 0, 1.85, 0);            // body (forward +z, rotated to +x when placed)
    add(2.72, 0.7, 10.5, 0, 2.85, -0.4);      // roof band
    const geo = mergeGeometries(parts, false);
    if (!geo) return;
    parts.forEach((g) => g.dispose());
    this.myGeos.push(geo);
    const body = new THREE.Mesh(geo, mats.std({ color: 0x2a6fd8, roughness: 0.5, metalness: 0.3 }));
    body.castShadow = false;
    const win = new THREE.Mesh(new THREE.BoxGeometry(2.76, 0.9, 9.4), mats.basic({ color: 0x9adfff }));
    win.position.set(0, 2.35, -0.3); win.castShadow = false;
    this.myGeos.push(win.geometry as THREE.BufferGeometry);
    this.busGroup.add(body, win);
  }

  private ensureBus() {
    if (this.bus || this.fallback || !this.open()) return;
    if (typeof this.game.spawnVehicle === 'function' && 'bus' in VEHICLE_SPECS) {
      try {
        _e.set(0, Math.PI / 2, 0); _q.setFromEuler(_e);
        this.bus = this.game.spawnVehicle('bus', new THREE.Vector3(this.busX, 0.9, LANE_Z), Math.PI / 2, 0x2a6fd8);
        this.bus.input.handbrake = true; this.bus.driver = null; (this.bus as any)._noSleep = true;
        return;
      } catch { this.bus = null; }
    }
    if (!this.busGroup.children.length) this.buildFallbackBus();
    this.fallback = true; this.busGroup.visible = true;
  }

  private clearBus() {
    if (this.bus && !this.bus.destroyed && this.game.player.vehicle !== this.bus) {
      try { this.game.removeVehicle(this.bus); } catch { /* gone */ }
    }
    this.bus = null; this.fallback = false; this.busGroup.visible = false;
  }

  start() {
    if (this.running || this.disposed) return;
    if (!this.open()) { this.game.hud.toast('TOSS CLOSED', 'Open 10:00 to 18:00'); return; }
    this.running = true; this.hits = 0; this.timeLeft = RUN_TIME; this.checkAcc = 0; this.flyT = -1;
    this.ensureBus();
    this.parcelsDirty = true;
    this.game.bus.emit('mission', { kind: 'start', id: 'bus-window-toss', text: 'Land 5 parcels through open bus windows' });
    this.game.hud.toast('BUS WINDOW TOSS', 'Throw only while the bus is stopped and doors open');
  }

  stop(win: boolean) {
    if (!this.running) return;
    this.running = false; this.flyT = -1; this.flyH?.setVisible(false);
    if (win) {
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'bus window toss' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'bus-window-toss' });
      this.game.hud.toast('TOSS COMPLETE', `+${PAY.gig} dollars`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'bus-window-toss' });
    }
    this.setHud('');
  }

  private throwParcel() {
    if (!this.running || this.flyT >= 0 || this.game.player.vehicle || this.game.dead) return;
    const p = this.game.player.position;
    if ((p.x - STALL_X) ** 2 + (p.z - STALL_Z) ** 2 > 36) return;
    const stopped = this.phase === 'dwell' && this.doorsOpen && Math.abs(this.busX - STOP_X) < 2.5;
    this.flyT = 0; this.flyFrom.x = p.x; this.flyFrom.y = 1.4; this.flyFrom.z = p.z;
    this.flyH?.setVisible(true);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.4, position: new THREE.Vector3(p.x, 1, p.z) });
    if (!stopped) {
      this.flyKind = 'miss';
      this.timeLeft -= 10;
      this.game.hud.toast('THROWN WHILE ROLLING', '-10 seconds');
      return;
    }
    if (this.passengerHere()) {
      this.flyKind = 'passenger';
      this.timeLeft -= 10;
      this.game.bus.emit('cash', { amount: -30, reason: 'hit a passenger' });
      this.game.hud.toast('HIT A PASSENGER', '-10 seconds, -30 dollars');
      this.game.wanted?.addHeat(10);
      return;
    }
    this.flyKind = 'hit';
    this.hits++; this.parcelsDirty = true;
    this.game.hud.toast('PARCEL LANDED', `${this.hits}/5 through the window`);
    if (this.hits >= 5) { this.stop(true); return; }
  }

  private stepBus(d: number) {
    if (!this.bus && !this.fallback) return;
    if (this.phase === 'approach') {
      this.busX += 7 * d;
      if (this.busX >= STOP_X) { this.busX = STOP_X; this.phase = 'dwell'; this.dwellT = DWELL; this.stopCount++; this.doorsOpen = true; if (this.bus) this.bus.doorsOpen = true; }
    } else if (this.phase === 'dwell') {
      this.dwellT -= d;
      if (this.dwellT <= 0) { this.phase = 'depart'; this.doorsOpen = false; if (this.bus) this.bus.doorsOpen = false; }
    } else {
      this.busX += 8.5 * d;
      if (this.busX > -105) { this.busX = -215; this.phase = 'approach'; }
    }
    if (this.bus && !this.bus.destroyed) {
      try {
        this.bus.body.setTranslation({ x: this.busX, y: 0.9, z: LANE_Z }, true);
        this.bus.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
        this.bus.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
        this.bus.input.handbrake = true; this.bus.input.throttle = 0;
      } catch { /* body gone */ }
    }
    if (this.fallback) { this.busGroup.visible = true; this.busGroup.position.set(this.busX, 0, LANE_Z); this.busGroup.rotation.y = Math.PI / 2; }
    // window / door markers ride with the bus
    this.windowH?.setTRS(this.busX + 1, 1.9, LANE_Z + 1.42, 0.14, 1.15, 2.0);
    this.windowH?.setColor(this.doorsOpen ? (this.passengerHere() ? 0xff5555 : 0x3cdc5a) : 0xffd23f);
    this.doorH?.setTRS(this.busX + 5.2, 1.0, LANE_Z + 1.42, 0.14, 1.9, 1.6);
    this.doorH?.setVisible(this.doorsOpen);
    this.passengerH?.setTRS(this.busX + 1, 1.7, LANE_Z + 1.1, 0.45, 0.45, 0.45);
    this.passengerH?.setVisible(this.doorsOpen && this.passengerHere());
  }

  private stepFly(d: number) {
    if (this.flyT < 0 || !this.flyH) return;
    this.flyT += d / 0.5;
    if (this.flyT >= 1) {
      this.flyT = -1; this.flyH.setVisible(false);
      if (this.flyKind === 'miss') this.game.hud.toast('PARCEL BOUNCED OFF', 'Wait for the doors');
      return;
    }
    const tx = this.busX + 1, tz = LANE_Z + 1.35, ty = 1.9;
    const x = this.flyFrom.x + (tx - this.flyFrom.x) * this.flyT;
    const z = this.flyFrom.z + (tz - this.flyFrom.z) * this.flyT;
    const y = this.flyFrom.y + (ty - this.flyFrom.y) * this.flyT + Math.sin(this.flyT * Math.PI) * 1.1;
    this.flyH.setTRS(x, y, z, 0.45, 0.35, 0.45);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { this.setHud(''); return; }
    const d = Math.min(dt, 0.05);
    if (this.open() || this.running) this.game.frameBlips.push(this.blip);
    this.windowH?.setVisible(this.bus !== null || this.fallback);
    if (this.open() && !this.running) this.ensureBus();
    if (!this.open() && !this.running && (this.bus || this.fallback)) this.clearBus();
    if (this.running) {
      this.timeLeft -= d;
      if (this.timeLeft <= 0) { this.game.hud.toast('OUT OF TIME', 'The bus kept rolling'); this.stop(false); }
    }
    // door check 10 Hz, only near the bus
    this.checkAcc += d;
    if (this.checkAcc >= 0.1 && (this.bus || this.fallback)) {
      this.checkAcc = 0;
      const p = this.game.player.position;
      if ((p.x - this.busX) ** 2 + (p.z - LANE_Z) ** 2 < 900) this.doorsOpen = this.phase === 'dwell';
    }
    this.stepBus(d);
    this.stepFly(d);
    if (this.parcelsDirty) this.layoutParcels();

    const p = this.game.player.position;
    const atStall = (p.x - STALL_X) ** 2 + (p.z - STALL_Z) ** 2 < 36;
    if (!this.running) {
      if (atStall && !this.game.player.vehicle && !this.game.dead) {
        if (this.open()) {
          (this.game as any).interact?.offer({
            id: 'bus-window-toss', x: STALL_X, y: 1, z: STALL_Z, r: 6, priority: 3,
            label: `Start Parcel Toss - ${PAY.gig} dollars`,
            act: () => this.start(),
          });
          this.setHud('BUS WINDOW TOSS - 5 parcels through open windows');
        } else {
          this.setHud('BUS WINDOW TOSS - opens 10:00');
        }
      } else this.setHud('');
      return;
    }
    if (atStall && !this.game.player.vehicle && !this.game.dead) {
      (this.game as any).interact?.offer({
        id: 'bus-window-toss-throw', x: STALL_X, y: 1, z: STALL_Z, r: 6, priority: 4,
        label: this.doorsOpen && this.phase === 'dwell'
          ? (this.passengerHere() ? 'Throw - passenger in the window!' : 'Throw parcel NOW - doors open')
          : 'Throw parcel (bus rolling)',
        act: () => this.throwParcel(),
      });
    }
    this.setHud(`TOSS ${this.hits}/5 - ${Math.max(0, Math.ceil(this.timeLeft))}s${this.doorsOpen ? ' - DOORS OPEN' : ' - BUS ROLLING'}`);
  }

  debug() {
    return { active: this.running, visible: this.group.visible, hits: this.hits, phase: this.phase, doorsOpen: this.doorsOpen, busX: Math.round(this.busX), open: this.open(), fallback: this.fallback };
  }

  dispose() {
    this.disposed = true;
    this.running = false;
    this.clearBus();
    this.windowH?.remove(); this.doorH?.remove(); this.passengerH?.remove(); this.flyH?.remove();
    this.startRing?.remove();
    this.parcelBatch?.dispose();
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    this.myGeos.length = 0;
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).busWindowToss;
  }
}

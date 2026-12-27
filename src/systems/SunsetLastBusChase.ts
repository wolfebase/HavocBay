import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';

const CX = 340, CZ = 420;
const LANE_Z = 412.2;               // southbound-kerb lane of street z=410, right side for +x travel
const STOP_X = 340;
const NEAR = 300;
const RUN_TIME = 180;
const NEED = 6;
const DWELL = 6;
const SAND = 0xe8c795, CORAL = 0xff6a5e, TURQ = 0x2fd8c8;

type Phase = 'approach' | 'dwell' | 'depart';

export class SunsetLastBusChase implements System {
  static anchor = { x: CX, z: CZ, r: 50 };
  private group = new THREE.Group();
  private disposed = false;
  private running = false;
  private phase: Phase = 'approach';
  private bus: Vehicle | null = null;
  private busX = 300;
  private busSpeed = 9;
  private dwellT = 0;
  private timeLeft = RUN_TIME;
  private cleanStops = 0;
  private badCalls = 0;
  private stopTaken = false;
  private checkAcc = 0;
  private windowOpen = false;
  private ring: InstHandle;
  private beam: InstHandle;
  private board: THREE.Mesh | null = null;
  private cones: THREE.Object3D | null = null;
  private runProps: THREE.Object3D[] = []; // lamp + floodlight: chase parts, hidden at rest
  private conductor: CharacterModel;
  private blip: Blip = { x: CX, z: CZ, color: '#ff6a5e', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private myGeos: THREE.BufferGeometry[] = [];

  constructor(private game: Game) {
    (game as any).sunsetLastBusChase = this;
    this.group.name = 'sunset-last-bus-chase';
    this.game.gfx.scene.add(this.group);
    // At rest: only the BUS sign and one ring (2.8 m). Lamp, floodlight,
    // board, cones, beam and conductor are chase parts, hidden until live.
    props.add(this.group, 'neon', { x: CX, y: 3.2, z: CZ, rotY: Math.PI, text: 'BUS', color: CORAL });
    for (const p of [
      props.add(this.group, 'lamp', { x: CX + 4, z: CZ, color: TURQ }),
      props.add(this.group, 'floodlight', { x: CX + 10, z: CZ, rotY: Math.PI, color: CORAL }),
    ]) { p.visible = false; this.runProps.push(p); }
    this.cones = props.add(this.group, 'cones', { x: CX - 4, z: CZ + 1, color: CORAL });
    this.cones.visible = false;
    this.buildBoard();
    this.ring = inst.add('ring', { x: CX, y: 0.05, z: CZ, scale: 2.8, color: CORAL, owner: this.group });
    this.beam = inst.add('beam', { x: CX, y: 0, z: CZ, sx: 1.4, sy: 7, sz: 1.4, color: TURQ, owner: this.group, visible: false });
    this.conductor = new CharacterModel(MODELS.woman);
    this.conductor.applyLook(randomLook('worker', true, () => 0.31));
    this.conductor.object.position.set(CX + 2, 0, CZ - 1);
    this.conductor.object.rotation.y = Math.PI;
    this.conductor.object.visible = false; // chase part only
    this.group.add(this.conductor.object);
    this.conductor.whenReady.then(() => this.conductor.play('idle', 0)).catch(() => {});
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
  }

  busy(): boolean { return this.running; }

  private buildBoard() {
    const parts: THREE.BufferGeometry[] = [];
    const part = (hex: number, w: number, h: number, d: number, x: number, y: number, z: number) => {
      const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
      const n = g.attributes.position.count, cols = new Float32Array(n * 3);
      const c = new THREE.Color(hex);
      for (let i = 0; i < n; i++) { cols[i * 3] = c.r; cols[i * 3 + 1] = c.g; cols[i * 3 + 2] = c.b; }
      g.setAttribute('color', new THREE.BufferAttribute(cols, 3));
      g.translate(x, y, z);
      parts.push(g);
    };
    part(SAND, 0.18, 2.6, 0.18, 0, 1.3, 0.55);          // post
    part(CORAL, 0.18, 2.6, 0.18, 0, 1.3, -0.55);         // post
    part(0x1d2b36, 3.4, 1.25, 0.14, 0, 2.45, 0);         // sign panel
    part(TURQ, 3.5, 0.18, 0.2, 0, 3.16, 0);              // trim strip
    part(0x8a6a40, 3.6, 0.16, 0.9, 0, 0.08, 0);          // foot / planter
    part(SAND, 0.5, 0.35, 0.5, -1.2, 0.25, 0.2);         // sand bags
    part(CORAL, 0.5, 0.35, 0.5, 1.2, 0.25, -0.2);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.myGeos.push(geo);
    this.board = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.7 }));
    this.board.position.set(CX, 0, CZ);
    this.board.castShadow = false;
    this.board.visible = false;
    this.group.add(this.board);
  }

  start() {
    if (this.running || this.disposed) return;
    if (!charge(this.game, PAY.petty, 'last bus chase')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars to chase the last bus`);
      return;
    }
    if (!('bus' in VEHICLE_SPECS)) return;
    try {
      this.bus = this.game.spawnVehicle('bus', new THREE.Vector3(300, 0.9, LANE_Z), Math.PI / 2, 0xff6a5e);
    } catch { this.bus = null; }
    if (!this.bus) return;
    this.bus.input.handbrake = true;
    this.bus.input.throttle = 0;
    this.bus.driver = null;
    (this.bus as any)._noSleep = true;
    this.running = true;
    this.phase = 'approach';
    this.busX = 300;
    this.busSpeed = 9;
    this.timeLeft = RUN_TIME;
    this.cleanStops = 0;
    this.badCalls = 0;
    this.stopTaken = false;
    this.windowOpen = false;
    if (this.board) this.board.visible = true;
    if (this.cones) this.cones.visible = true;
    for (const p of this.runProps) p.visible = true;
    this.conductor.object.visible = true;
    this.beam.setVisible(true);
    this.game.bus.emit('mission', { kind: 'start', id: 'sunset-last-bus-chase', text: 'Stop the last bus at the kerb - 6 clean stops' });
    this.game.hud.toast('LAST BUS CHASE', `Call a stop only while it slows - ${PAY.gig} dollars for 6 clean stops`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.45, position: new THREE.Vector3(CX, 1, CZ) });
  }

  stop() {
    if (!this.running) return;
    this.running = false;
    this.clearBus();
    if (this.board) this.board.visible = false;
    if (this.cones) this.cones.visible = false;
    for (const p of this.runProps) p.visible = false;
    this.conductor.object.visible = false;
    this.ring.setColor(CORAL);
    this.beam.setVisible(false);
    this.setHud('');
  }

  private clearBus() {
    if (this.bus && !this.bus.destroyed && this.game.player.vehicle !== this.bus) {
      try { this.game.removeVehicle(this.bus); } catch { /* gone */ }
    }
    this.bus = null;
  }

  private endChase(win: boolean) {
    const stops = this.cleanStops;
    this.stop();
    if (win) {
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'last bus chase - 6 clean stops' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'sunset-last-bus-chase' });
      this.game.hud.toast('FARE POT BANKED', `+${PAY.gig} dollars - 6 clean stops`);
    } else if (stops > 0) {
      const pot = stops * PAY.petty;
      this.game.bus.emit('cash', { amount: pot, reason: 'last bus chase - partial pot' });
      this.game.bus.emit('mission', { kind: 'fail', id: 'sunset-last-bus-chase' });
      this.game.hud.toast('CHASE OVER', `${stops} stops banked - +${pot} dollars`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'sunset-last-bus-chase' });
      this.game.hud.toast('CHASE OVER', 'No clean stops - the pot rolled on');
    }
  }

  private callStop() {
    if (!this.running || this.stopTaken) return;
    if (this.windowOpen) {
      this.cleanStops++;
      this.stopTaken = true;
      this.phase = 'dwell';
      this.dwellT = Math.max(this.dwellT, 4);
      this.busX = STOP_X;
      this.busSpeed = 0;
      if (this.bus && !this.bus.destroyed) this.bus.doorsOpen = true;
      this.game.hud.toast('CLEAN STOP', `${this.cleanStops}/${NEED} - fare pot open`);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
      if (this.cleanStops >= NEED) this.endChase(true);
      return;
    }
    this.badCalls++;
    this.timeLeft -= 10;
    try { this.game.wanted?.addHeat(30); } catch { /* heat optional */ }
    this.game.hud.toast('CALLED WHILE ROLLING', '-10 seconds, heat rising');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.45, position: new THREE.Vector3(CX, 1, CZ) });
    if (this.timeLeft <= 0) this.endChase(false);
  }

  private stepBus(d: number) {
    if (this.phase === 'approach') {
      const dist = STOP_X - this.busX;
      this.busSpeed = Math.max(0.7, Math.min(9, dist * 0.55));
      this.busX += this.busSpeed * d;
      if (this.busX >= STOP_X) {
        this.busX = STOP_X;
        this.phase = 'dwell';
        this.dwellT = DWELL;
        this.busSpeed = 0;
        if (this.bus && !this.bus.destroyed) this.bus.doorsOpen = true;
      }
    } else if (this.phase === 'dwell') {
      this.busSpeed = 0;
      this.dwellT -= d;
      if (this.dwellT <= 0) {
        this.phase = 'depart';
        this.stopTaken = false;
        if (this.bus && !this.bus.destroyed) this.bus.doorsOpen = false;
      }
    } else {
      this.busSpeed = 8.5;
      this.busX += this.busSpeed * d;
      if (this.busX > 432) { this.busX = 258; this.phase = 'approach'; this.busSpeed = 9; }
    }
    if (this.bus && !this.bus.destroyed) {
      try {
        this.bus.body.setTranslation({ x: this.busX, y: 0.9, z: LANE_Z }, true);
        this.bus.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
        this.bus.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
        this.bus.input.handbrake = true;
        this.bus.input.throttle = 0;
      } catch { /* body gone */ }
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const far = dx * dx + dz * dz > NEAR * NEAR;
    this.group.visible = !far;
    if (far) return;
    const d = Math.min(dt, 0.05);
    this.game.frameBlips.push(this.blip);
    if (this.running && dx * dx + dz * dz < 120 * 120) this.conductor.update(d);
    if (!this.running) {
      const p = this.game.player.position;
      const nearKerb = (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 49;
      if (nearKerb && !this.game.player.vehicle && !this.game.dead) {
        (this.game as any).interact?.offer({
          id: 'sunset-last-bus-chase', x: CX, y: 1, z: CZ, r: 7, priority: 3,
          label: `Start Last Bus Chase - ${PAY.petty} dollars`,
          act: () => this.start(),
        });
        this.setHud('LAST BUS - start a chase for 6 clean stops');
      } else this.setHud('');
      return;
    }
    this.timeLeft -= d;
    if (this.timeLeft <= 0) { this.endChase(false); return; }
    this.stepBus(d);
    // slow check, 10 Hz, only while live: is the kerb window open?
    this.checkAcc += d;
    if (this.checkAcc >= 0.1) {
      this.checkAcc = 0;
      this.windowOpen = !this.stopTaken && (this.phase === 'dwell' || (this.phase === 'approach' && this.busSpeed < 3 && Math.abs(this.busX - STOP_X) < 7));
      this.ring.setColor(this.windowOpen ? TURQ : CORAL);
    }
    const p = this.game.player.position;
    const nearKerb = (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 49;
    if (nearKerb && !this.game.player.vehicle && !this.game.dead && !this.stopTaken) {
      (this.game as any).interact?.offer({
        id: 'sunset-last-bus-chase-call', x: CX, y: 1, z: CZ, r: 7, priority: 4,
        label: this.windowOpen ? 'Call stop - bus slowing!' : 'Call stop (bus rolling)',
        act: () => this.callStop(),
      });
    }
    this.setHud(`LAST BUS ${this.cleanStops}/${NEED} - ${Math.max(0, Math.ceil(this.timeLeft))}s${this.windowOpen ? ' - BUS SLOWING' : ' - BUS ROLLING'}`);
  }

  debug() {
    return {
      active: this.running, visible: this.group.visible, cleanStops: this.cleanStops, badCalls: this.badCalls,
      phase: this.phase, busX: Math.round(this.busX), busSpeed: Math.round(this.busSpeed * 10) / 10,
      windowOpen: this.windowOpen, timeLeft: Math.max(0, Math.round(this.timeLeft)),
    };
  }

  dispose() {
    this.disposed = true;
    this.running = false;
    this.clearBus();
    this.ring.remove();
    this.beam.remove();
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    this.myGeos.length = 0;
    this.hud?.remove();
    this.hud = null;
    delete (this.game as any).sunsetLastBusChase;
  }
}

import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = -431, CZ = 93;
const LANE_Z = 79;
const SIDE_Z = 93;
const STOPS = [-431, -390, -349, -308];
const DWELL = 12;
const RUN_S = 240;
const NEAR = 300;

type Phase = 'drive' | 'dwell' | 'return';

export class MilkFloatSwapHeist implements System {
  static anchor = { x: CX, z: CZ, r: 140 };
  private group = new THREE.Group();
  private ring: InstHandle;
  private crates!: InstBatch;
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 10 };
  private disposed = false;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private float: Vehicle | null = null;
  private driver: CharacterModel | null = null;
  private dx = CX + 2;
  private dz = LANE_Z;
  private phase: Phase = 'drive';
  private stopIdx = 0;
  private dwellT = 0;
  private returnT = 0;
  private returnStop = -1;
  private pendingReturn = false;
  private swapped: boolean[] = [false, false, false, false];
  private escaped = 0;
  private run = false;
  private runT = 0;
  private acc = 0;
  private prevHour = -1;
  private driverMode: 'idle' | 'check' | 'chase' = 'idle';
  private driverTarget = { x: CX + 2, z: LANE_Z };
  private speedBoost = 1;
  private _m = new THREE.Matrix4();
  private _c = new THREE.Color();

  constructor(private game: Game) {
    (game as any).milkFloatSwapHeist = this;
    this.group.name = 'milk-float-swap-heist';
    this.game.gfx.scene.add(this.group);
    this.build();
    this.ring = inst.add('ring', { x: CX, y: 0.05, z: LANE_Z, scale: 3, color: 0xffd23f, owner: this.group });
    this.crates = inst.batch('box', STOPS.length * 2, { owner: this.group });
    for (let i = 0; i < STOPS.length; i++) {
      for (let j = 0; j < 2; j++) {
        this._m.makeScale(0.9, 1.1, 0.9).setPosition(STOPS[i] - 1.2 + j * 1.4, 0.55, SIDE_Z + (j ? 0.3 : -0.3));
        this.crates.setMatrixAt(i * 2 + j, this._m);
        this.crates.setColorAt(i * 2 + j, this._c.setHex(0xf2e8c8));
      }
    }
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.run) this.stop(false); });
    this.ensureDriver();
  }

  private build() {
    props.add(this.group, 'neon', { x: CX, y: 4.2, z: SIDE_Z - 1.2, text: 'MILK', color: 0x35e0ff });
    props.add(this.group, 'lamp', { x: CX + 6, z: SIDE_Z + 1 });
    props.add(this.group, 'lamp', { x: -390, z: SIDE_Z + 1 });
    props.add(this.group, 'crates', { x: CX - 6, z: SIDE_Z + 0.5, rotY: 0.2 });
    props.add(this.group, 'barrels', { x: CX + 10, z: SIDE_Z + 0.5 });
    props.add(this.group, 'bench', { x: -349, z: SIDE_Z + 1, rotY: Math.PI });
    const sign = mats.uniqueBasic({ color: 0x2fd8ff, transparent: true, opacity: 0.9 });
    const post = new THREE.Mesh(new THREE.BoxGeometry(0.18, 3, 0.18), mats.std({ color: 0x333333, roughness: 0.6 }));
    post.position.set(CX + 3, 1.5, SIDE_Z - 0.5); post.matrixAutoUpdate = false; post.updateMatrix();
    this.group.add(post);
    const board = new THREE.Mesh(new THREE.BoxGeometry(3.2, 0.9, 0.12), sign);
    board.position.set(CX + 3, 3.4, SIDE_Z - 0.5); board.matrixAutoUpdate = false; board.updateMatrix();
    this.group.add(board);
    (this as any)._signMat = sign;
    (this as any)._ownGeos = [post.geometry, board.geometry];
  }

  private ensureDriver() {
    if (this.driver) return;
    try {
      const m = new CharacterModel(MODELS.man);
      m.applyLook(randomLook('worker', false, () => 0.3));
      m.object.position.set(this.dx, 0, this.dz);
      m.whenReady.then(() => { if (!this.disposed) try { m.play('idle', 0); } catch { /* clip */ } }).catch(() => {});
      this.driver = m;
      this.group.add(m.object);
    } catch { this.driver = null; }
  }

  private inHours() {
    const h = this.game.gfx.timeOfDay;
    return h >= 6 && h < 10;
  }

  private kind(): string {
    if ('delivery' in VEHICLE_SPECS) return 'delivery';
    if ('van' in VEHICLE_SPECS) return 'van';
    return 'sedan';
  }

  private ensureFloat() {
    if (this.float && !this.float.destroyed) return;
    try {
      const v = this.game.spawnVehicle(this.kind(), new THREE.Vector3(CX, 0.9, LANE_Z), Math.PI / 2, 0xf2e8c8);
      v.driver = 'ai'; v.input.handbrake = false; v.input.throttle = 0; v.input.steer = 0;
      this.float = v;
    } catch { this.float = null; }
  }

  private clearFloat() {
    if (this.float && !this.float.destroyed && this.game.player.vehicle !== this.float) {
      try { this.game.removeVehicle(this.float); } catch { /* gone */ }
    }
    this.float = null;
  }

  start() {
    if (this.disposed || this.run) return;
    this.run = true; this.runT = RUN_S; this.escaped = 0; this.stopIdx = 0;
    this.swapped = [false, false, false, false];
    this.phase = 'drive'; this.speedBoost = 1; this.returnStop = -1; this.pendingReturn = false;
    for (let i = 0; i < this.crates.handles.length; i++) this.crates.setColorAt(i, this._c.setHex(0xf2e8c8));
    this.ensureDriver();
    this.ensureFloat();
    this.game.bus.emit('mission', { kind: 'start', id: 'milk-float-swap', text: 'Swap 4 milk crates before the milkman circles back' });
    this.game.hud.toast('MILK FLOAT HEIST', `Swap 4 crates, escape each stop - finish pays ${PAY.heist} dollars`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/select_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
  }

  stop(complete: boolean) {
    if (!this.run) return;
    this.run = false;
    if (this.float) { this.float.input.throttle = 0; this.float.input.steer = 0; this.float.input.handbrake = true; }
    this.setHud('');
    if (complete) {
      this.game.bus.emit('mission', { kind: 'pass', id: 'milk-float-swap', text: 'All 4 crates swapped and escaped' });
      this.game.bus.emit('cash', { amount: PAY.heist, reason: 'milk float swap heist' });
      this.game.hud.toast('HEIST BANKED', `+${PAY.heist} dollars - all 4 crates swapped`);
      try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/success_001.ogg', { volume: 0.6 }); } catch { /* optional */ }
    } else {
      this.game.bus.emit('mission', { kind: 'abandon', id: 'milk-float-swap', text: 'Milk float heist abandoned' });
    }
  }

  busy() { return this.run; }

  private steerTo(v: Vehicle, tx: number, tz: number, throttle: number) {
    const off = Math.atan2(tx - v.position.x, tz - v.position.z) - v.yaw;
    v.input.steer = Math.max(-1, Math.min(1, -Math.atan2(Math.sin(off), Math.cos(off)) * 1.6));
    v.input.throttle = throttle;
    v.input.handbrake = false;
  }

  private driveFloat(dt: number) {
    const v = this.float;
    if (!v || v.destroyed) { this.ensureFloat(); return; }
    if (this.game.player.vehicle === v) { v.input.throttle = 0; v.input.steer = 0; return; }
    const tx = STOPS[this.phase === 'return' && this.returnStop >= 0 ? this.returnStop : this.stopIdx];
    const dist = Math.hypot(tx - v.position.x, LANE_Z - v.position.z);
    const cruise = this.phase === 'return' ? 1.35 : 0.62 * this.speedBoost;
    if (dist > 5) this.steerTo(v, tx, LANE_Z, cruise);
    else if (this.phase === 'drive') {
      v.input.throttle = 0; v.input.steer = 0;
      if (Math.abs(v.speed) < 1.2) {
        if (this.pendingReturn) { this.pendingReturn = false; this.phase = 'return'; }
        else { this.phase = 'dwell'; this.dwellT = DWELL; this.driverMode = 'check'; this.driverTarget = { x: tx, z: SIDE_Z }; }
      }
    } else if (this.phase === 'return') {
      v.input.throttle = 0; v.input.steer = 0;
      if (Math.abs(v.speed) < 1.2) this.resolveReturn(tx);
    }
    void dt;
  }

  private resolveReturn(stopX: number) {
    const p = this.game.player.position;
    const near = Math.hypot(p.x - stopX, p.z - LANE_Z) < 12 && !this.game.player.vehicle;
    if (near) this.caught(stopX);
    else this.escape(stopX);
    this.phase = 'drive';
  }

  private caught(stopX: number) {
    this.runT -= 10;
    try { this.game.wanted?.addHeat(20); } catch { /* wanted optional */ }
    this.game.bus.emit('crime', { kind: 'milk-float-spotted', heat: 20, position: new THREE.Vector3(stopX, 1, LANE_Z) });
    this.game.hud.toast('CAUGHT AT THE FLOAT', '10 seconds lost - heat up 20');
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.55 }); } catch { /* optional */ }
    this.driverMode = 'chase';
  }

  private escape(stopX: number) {
    this.escaped++;
    const pay = PAY.job;
    this.game.bus.emit('cash', { amount: pay, reason: 'milk crate swapped' });
    this.game.hud.toast(`CRATE ESCAPED ${this.escaped}/4`, `+${pay} dollars - gone before he circled back`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/success_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    if (this.escaped >= 4) this.stop(true);
  }

  private swapCrate() {
    if (!this.run || this.phase !== 'dwell') return;
    const i = this.stopIdx;
    if (this.swapped[i]) return;
    this.swapped[i] = true;
    this.crates.setColorAt(i * 2, this._c.setHex(0x3cdc5a));
    this.crates.setColorAt(i * 2 + 1, this._c.setHex(0x3cdc5a));
    this.game.hud.toast('CRATE SWAPPED', 'He will circle back faster - be gone');
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    this.phase = 'drive';
    this.pendingReturn = true;
    this.returnStop = i;
    this.speedBoost = Math.min(1.5, this.speedBoost + 0.18);
    this.returnT = 9;
    this.driverMode = 'chase';
  }

  private dropCrate() {
    if (!this.run) return;
    this.runT -= 10;
    this.speedBoost = Math.min(1.5, this.speedBoost + 0.12);
    this.game.hud.toast('CRATE DROPPED', '10 seconds lost - he speeds up');
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
  }

  private updateDriver(dt: number) {
    const d = this.driver;
    if (!d) return;
    const moving = this.float && !this.float.destroyed && Math.abs(this.float.speed) > 1;
    let tx = this.dx, tz = this.dz;
    if (this.phase === 'dwell' && this.driverMode === 'check') { tx = this.driverTarget.x; tz = this.driverTarget.z; }
    else if (moving && this.float) { tx = this.float.position.x + 2; tz = LANE_Z; }
    else if (this.float) { tx = this.float.position.x + 2; tz = LANE_Z; }
    const dx = tx - this.dx, dz = tz - this.dz;
    const dist = Math.hypot(dx, dz);
    if (dist > 0.4) {
      const sp = this.driverMode === 'chase' ? 3.6 : 2.4;
      if (dist > 10 && moving) { this.dx = tx; this.dz = tz; }
      else { this.dx += dx / dist * Math.min(dist, sp * dt); this.dz += dz / dist * Math.min(dist, sp * dt); }
      d.object.position.set(this.dx, 0, this.dz);
      d.object.rotation.y = Math.atan2(dx, dz);
      try { d.locomote(sp); } catch { /* not ready */ }
    } else {
      try { if (d.current !== 'idle') d.play('idle', 0.15); } catch { /* not ready */ }
    }
    try { d.update(dt); } catch { /* not ready */ }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    this.group.visible = dx * dx + dz * dz < NEAR * NEAR;
    if (!this.group.visible) return;
    const h = this.game.gfx.timeOfDay;
    if (this.prevHour >= 0 && h < this.prevHour - 1) { /* showreel jump: not a new day */ }
    this.prevHour = h;
    const open = this.inHours();
    if (!this.run && open && !this.float) this.ensureFloat();
    if (!this.run && !open && this.float) this.clearFloat();
    if (this.float && !this.float.destroyed) {
      const curX = this.phase === 'return' && this.returnStop >= 0 ? STOPS[this.returnStop] : STOPS[this.stopIdx];
      this.blip.x = curX; this.blip.z = LANE_Z;
      this.game.frameBlips.push(this.blip);
      this.ring.set(curX, 0.05, LANE_Z, 3);
      this.ring.setVisible(this.run);
      if (!this.run) {
        const v = this.float;
        if (this.game.player.vehicle !== v) {
          const next = STOPS[(this.stopIdx + 1) % STOPS.length];
          const dist = Math.hypot(next - v.position.x, LANE_Z - v.position.z);
          if (dist > 5) this.steerTo(v, next, LANE_Z, 0.55);
          else if (Math.abs(v.speed) < 1.2) this.stopIdx = (this.stopIdx + 1) % STOPS.length;
        }
      } else {
        this.runT -= dt;
        if (this.runT <= 0) { this.stop(false); this.game.hud.toast('OUT OF TIME', 'The milk run ended'); }
        this.driveFloat(dt);
        if (this.phase === 'dwell') {
          this.dwellT -= dt;
          if (this.dwellT <= 0) {
            if (!this.swapped[this.stopIdx]) { this.phase = 'drive'; this.stopIdx = (this.stopIdx + 1) % STOPS.length; }
            else { this.phase = 'drive'; this.pendingReturn = true; this.stopIdx = (this.stopIdx + 1) % STOPS.length; }
          }
        }
        if (this.phase === 'return') {
          this.acc += dt;
          if (this.acc >= 1) {
            this.acc = 0;
            this.returnT -= 1;
            const p = this.game.player.position;
            if (this.returnStop >= 0 && Math.hypot(p.x - STOPS[this.returnStop], p.z - LANE_Z) < 8) this.game.hud.toast('HE IS CIRCILING BACK', 'Get 12 m clear of the stop');
          }
        }
      }
    }
    if (cam.x - CX > -160 && cam.x - CX < 160 && Math.abs(cam.z - CZ) < 160) this.updateDriver(dt);
    const p = this.game.player.position;
    const interact = (this.game as any).interact;
    if (interact && !this.game.dead && !this.game.player.vehicle) {
      if (!this.run && open && Math.hypot(p.x - CX, p.z - SIDE_Z) < 6) {
        interact.offer({ id: 'milk-float-start', x: CX, y: 1, z: SIDE_Z, r: 5, priority: 4, label: `Start milk float heist - 4 crates, ${PAY.heist} dollars`, act: () => this.start() });
      } else if (!this.run && !open && Math.hypot(p.x - CX, p.z - SIDE_Z) < 6) {
        interact.offer({ id: 'milk-float-closed', x: CX, y: 1, z: SIDE_Z, r: 5, priority: 4, label: 'Milk float runs 06:00-10:00', act: () => this.game.hud.toast('MILK FLOAT', 'Runs 06:00-10:00') });
      }
      if (this.run && this.float && !this.float.destroyed) {
        const fd = Math.hypot(p.x - this.float.position.x, p.z - this.float.position.z);
        if (this.phase === 'dwell' && fd < 6 && !this.swapped[this.stopIdx]) {
          interact.offer({ id: `milk-swap-${this.stopIdx}`, x: this.float.position.x, y: 1, z: this.float.position.z, r: 5, priority: 6, hold: 1.5, label: `Swap crate ${this.escaped + 1}/4 - hold`, act: () => this.swapCrate() });
        } else if (this.phase === 'drive' && fd < 6) {
          interact.offer({ id: 'milk-drop', x: this.float.position.x, y: 1, z: this.float.position.z, r: 5, priority: 5, hold: 0.8, label: 'Grab a crate mid-loop - risky', act: () => this.dropCrate() });
        }
      }
    }
    if (this.run) {
      const state = this.phase === 'dwell' ? `STOP ${this.stopIdx + 1}/4 - swap the crate` : this.phase === 'return' ? `HE IS CIRCILING BACK - ${Math.max(0, Math.ceil(this.returnT))}s` : `Next stop ${this.stopIdx + 1}/4`;
      this.setHud(`MILK HEIST ${this.escaped}/4 - ${state} - ${Math.max(0, Math.ceil(this.runT))}s`);
    } else this.setHud('');
  }

  debug() {
    return { active: this.run, visible: this.group.visible, float: !!this.float, phase: this.run ? this.phase : 'idle', swapped: this.escaped, stop: this.stopIdx, hours: this.inHours() };
  }

  dispose() {
    this.disposed = true;
    this.stop(false);
    this.clearFloat();
    this.game.gfx.scene.remove(this.group);
    this.ring.remove();
    this.crates?.dispose();
    this.hud?.remove();
    const sign = (this as any)._signMat as THREE.Material | undefined;
    if (sign) sign.dispose();
    for (const g of ((this as any)._ownGeos ?? []) as THREE.BufferGeometry[]) g.dispose();
    delete (this.game as any).milkFloatSwapHeist;
  }
}

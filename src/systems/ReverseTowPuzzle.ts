import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import type { Vehicle } from '../entities/Vehicle';

const CX = 1600, CZ = -1400;
const NEAR = 300;
const ROPE = 9;
const TIME_LIMIT = 300;
const TOTAL = 4;
const _fwd = new THREE.Vector3();
const _to = new THREE.Vector3();
const _a = new THREE.Vector3();
const _b = new THREE.Vector3();
const _mid = new THREE.Vector3();
const _m4 = new THREE.Matrix4();
const _pull = { x: 0, y: 0, z: 0 };

export class ReverseTowPuzzle implements System {
  static anchor = { x: CX, z: CZ, r: 150 };
  private group = new THREE.Group();
  private disposed = false;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ffb02e', size: 10 };
  private rings: InstBatch;
  private rope: THREE.Mesh;
  private ropeMat: THREE.MeshStandardMaterial;
  private truck: Vehicle | null = null;
  private truckFallback: THREE.Group | null = null;
  private load: Vehicle | null = null;
  private state: 'idle' | 'ready' | 'hooked' | 'done' = 'idle';
  private delivered = 0;
  private timeLeft = TIME_LIMIT;
  private penaltyT = 0;
  private swingDeg = 0;
  private tension = 0;
  private checkAcc = 0;
  private swungFlag = false;
  private slackT = 0;
  private loadKinds = ['sedan', 'hatchback', 'suv', 'van'];
  private loadColors = [0xd8322a, 0x2a6fd8, 0x2f8f5b, 0xd8a02a];

  constructor(private game: Game) {
    (game as any).reverseTowPuzzle = this;
    this.group.name = 'reverse-tow-puzzle';
    this.game.gfx.scene.add(this.group);
    this.buildDressing();
    this.ropeMat = mats.unique({ color: 0x8a8a8a, roughness: 0.6, metalness: 0.7 });
    this.rope = new THREE.Mesh(new THREE.CylinderGeometry(0.07, 0.07, 1, 6), this.ropeMat);
    this.rope.castShadow = false;
    this.rope.visible = false;
    this.group.add(this.rope);
    this.rings = inst.batch('ring', 3, { owner: this.group });
    this.placeRing(0, CX, CZ, 0xffb02e, 6);
    this.placeRing(1, CX, CZ + 30, 0xff4444, 3);
    this.placeRing(2, CX, CZ, 0x35e0ff, 3);
    this.rings.handles[2].setVisible(false);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    this.spawnTruck();
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.abort(); });
  }

  private ground(x: number, z: number): number {
    try { return this.game.city.heightAt(x, z); } catch { return 0; }
  }

  private placeRing(i: number, x: number, z: number, color: number, scale: number) {
    _m4.makeScale(scale, scale, scale);
    _m4.setPosition(x, this.ground(x, z) + 0.08, z);
    this.rings.setMatrixAt(i, _m4);
    this.rings.handles[i].setColor(color);
    this.rings.handles[i].setVisible(true);
  }

  private buildDressing() {
    const gy = this.ground(CX, CZ);
    props.add(this.group, 'gantry', { x: CX, y: gy, z: CZ - 14, rotY: 0, text: 'REVERSE TOW', color: 0xffb02e });
    props.add(this.group, 'neon', { x: CX - 6, y: gy + 4.2, z: CZ - 12, rotY: Math.PI / 2, text: 'TOW', color: 0xffb02e });
    props.add(this.group, 'crates', { x: CX + 8, y: gy, z: CZ - 8, rotY: 0.4, color: 0xffb02e });
    props.add(this.group, 'crates', { x: CX - 9, y: gy, z: CZ + 6, rotY: -0.3 });
    props.add(this.group, 'pallets', { x: CX + 10, y: gy, z: CZ + 5, rotY: 0.2 });
    props.add(this.group, 'barrels', { x: CX - 11, y: gy, z: CZ - 4, rotY: 0.1 });
    props.add(this.group, 'lamp', { x: CX + 6, y: gy, z: CZ - 11 });
    props.add(this.group, 'cones', { x: CX + 4, y: gy, z: CZ + 9, rotY: 0.2 });
    // merged yard footing + wheel-stop blocks (one mesh, one material)
    const parts: THREE.BufferGeometry[] = [];
    for (let i = 0; i < 4; i++) {
      const g = new THREE.BoxGeometry(1.6, 0.5, 0.5).toNonIndexed();
      const a = (i / 4) * Math.PI * 2 + 0.4;
      g.translate(CX + Math.cos(a) * 7.2, this.ground(CX, CZ) + 0.25, CZ + Math.sin(a) * 7.2);
      parts.push(g);
    }
    const slab = new THREE.BoxGeometry(14, 0.18, 14).toNonIndexed();
    slab.translate(CX, gy + 0.09, CZ);
    parts.push(slab);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      const mesh = new THREE.Mesh(geo, mats.std({ color: 0x6a6f76, roughness: 0.95 }));
      mesh.receiveShadow = true; mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
  }

  private spawnTruck() {
    if (this.truck && !this.truck.destroyed) return;
    try {
      const v = this.game.spawnVehicle('truck', new THREE.Vector3(CX + 4, this.ground(CX, CZ) + 1, CZ + 4), Math.PI, 0xffb02e);
      v.input.handbrake = true;
      this.truck = v;
    } catch {
      this.truck = null;
      if (!this.truckFallback) {
        const g = new THREE.Group();
        const body = new THREE.Mesh(new THREE.BoxGeometry(2.2, 1.4, 5.2), mats.std({ color: 0xffb02e, roughness: 0.5, metalness: 0.3 }));
        body.position.y = 1.2; g.add(body);
        const cab = new THREE.Mesh(new THREE.BoxGeometry(2.1, 1.1, 1.4), mats.std({ color: 0x222831, roughness: 0.3, metalness: 0.5 }));
        cab.position.set(0, 1.05, 2.9); g.add(cab);
        g.position.set(CX + 4, this.ground(CX, CZ), CZ + 4);
        this.group.add(g);
        this.truckFallback = g;
      }
    }
  }

  private spawnLoad() {
    if (this.load && !this.load.destroyed) return;
    const i = this.delivered;
    const lx = CX + (i % 2 === 0 ? -14 : 15) + (i * 3 % 5);
    const lz = CZ - 32 - i * 6;
    try {
      const v = this.game.spawnVehicle(this.loadKinds[i % this.loadKinds.length], new THREE.Vector3(lx, this.ground(lx, lz) + 1, lz), 0, this.loadColors[i % this.loadColors.length]);
      v.input.handbrake = true;
      this.load = v;
    } catch { this.load = null; }
    this.placeRing(1, lx, lz, 0xff4444, 3);
  }

  private isOpen(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= 8 && h < 18;
  }

  private startRun() {
    if (this.state !== 'idle' && this.state !== 'done') return;
    if (!this.isOpen()) { this.game.hud.toast('TOW YARD CLOSED', 'Open 08:00 to 18:00'); return; }
    if (!this.truck || this.truck.destroyed) this.spawnTruck();
    this.delivered = 0;
    this.timeLeft = TIME_LIMIT;
    this.state = 'ready';
    this.spawnLoad();
    this.game.bus.emit('mission', { kind: 'start', id: 'reverse-tow', text: 'Tow 4 stranded cars to the yard - reverse only' });
    this.game.hud.toast('REVERSE TOW', 'Get in the tow truck and hook the stranded car');
  }

  private hook() {
    if (this.state !== 'ready' || !this.load || this.load.destroyed) return;
    this.load.input.handbrake = false;
    this.state = 'hooked';
    this.swungFlag = false;
    this.slackT = 0;
    this.game.hud.toast('HOOKED', 'Reverse in short strokes - forward goes slack');
  }

  private dropHook(reason: string, penalty: boolean) {
    if (this.state !== 'hooked') return;
    this.state = 'ready';
    this.rope.visible = false;
    if (this.load && !this.load.destroyed) this.load.input.handbrake = true;
    if (penalty) this.penaltyT = Math.max(this.penaltyT, 10);
    this.game.hud.toast('HOOK DROPPED', reason);
  }

  private deliver() {
    if (!this.load) return;
    const v = this.load;
    this.load = null;
    this.state = 'ready';
    this.rope.visible = false;
    this.delivered++;
    this.game.hud.toast('CAR DELIVERED', `${this.delivered} of ${TOTAL}`);
    try { if (!v.destroyed && this.game.player.vehicle !== v) this.game.removeVehicle(v); } catch { /* already gone */ }
    if (this.delivered >= TOTAL) this.finish(true);
    else this.spawnLoad();
  }

  private finish(ok: boolean) {
    this.state = ok ? 'done' : 'idle';
    this.setHud('');
    if (this.load && !this.load.destroyed && this.game.player.vehicle !== this.load) {
      try { this.game.removeVehicle(this.load); } catch { /* ignore */ }
    }
    this.load = null;
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.big, reason: 'reverse tow' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'reverse-tow' });
      this.game.hud.toast('YARD CLEARED', `+${PAY.big} dollars`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'reverse-tow' });
      this.game.hud.toast('TIME UP', 'The tow yard sends its own crew');
    }
  }

  private abort() {
    if (this.state === 'idle') return;
    if (this.load && !this.load.destroyed && this.game.player.vehicle !== this.load) {
      try { this.game.removeVehicle(this.load); } catch { /* ignore */ }
    }
    this.load = null;
    this.state = 'idle';
    this.rope.visible = false;
    this.setHud('');
  }

  private stop() { this.abort(); }

  busy(): boolean { return this.state === 'ready' || this.state === 'hooked'; }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) return;
    const d = Math.min(dt, 0.05);
    const open = this.isOpen();
    const player = this.game.player;
    const inTruck = this.truck !== null && player.vehicle === this.truck;

    if (this.state === 'ready' || this.state === 'hooked') {
      if (this.penaltyT > 0) {
        this.penaltyT -= d;
        if (this.penaltyT <= 0) this.penaltyT = 0;
      } else this.timeLeft -= d;
      if (this.timeLeft <= 0) { this.timeLeft = 0; this.finish(false); return; }
      if (this.state === 'hooked') this.stepTensionCheck(d);
      this.stepDelivery();
      this.updateRope();
    }

    // one dynamic offer: start at the yard, hook at the load
    if (!player.vehicle || inTruck) {
      if (this.state === 'idle' || this.state === 'done') {
        if (inTruck || ((player.position.x - CX) ** 2 + (player.position.z - CZ) ** 2 < 81)) {
          (this.game as any).interact?.offer({
            id: 'reverse-tow-start', x: CX, y: this.ground(CX, CZ) + 1, z: CZ, r: 10, priority: 3, vehicleOk: true,
            label: open ? `Start tow shift - ${TOTAL} cars, ${PAY.big} dollars` : 'Tow yard closed',
            act: () => this.startRun(),
          });
        }
      } else if (this.state === 'ready' && inTruck && this.load && !this.load.destroyed) {
        const lp = this.load.position;
        if ((player.position.x - lp.x) ** 2 + (player.position.z - lp.z) ** 2 < 64) {
          (this.game as any).interact?.offer({
            id: 'reverse-tow-hook', x: lp.x, y: lp.y + 1, z: lp.z, r: 8, priority: 4, vehicleOk: true,
            label: 'Hook the stranded car',
            act: () => this.hook(),
          });
        }
      }
    }

    if (this.state === 'ready' || this.state === 'hooked') {
      const tense = this.state === 'hooked' ? (this.tension > 0.6 ? 'TENSION' : 'SLACK') : 'FIND THE CAR';
      const pen = this.penaltyT > 0 ? ` - penalty ${Math.ceil(this.penaltyT)}s` : '';
      this.setHud(`${this.delivered}/${TOTAL} cars - ${Math.ceil(this.timeLeft)}s - ${tense}${pen}`);
    } else if ((player.position.x - CX) ** 2 + (player.position.z - CZ) ** 2 < 100) {
      this.setHud(open ? 'TOW YARD - reverse-only tow work' : 'TOW YARD CLOSED 08:00-18:00');
    } else this.setHud('');

    if (near && this.state !== 'idle' && this.state !== 'done') this.game.frameBlips.push(this.blip);
  }

  private stepTensionCheck(d: number) {
    this.checkAcc += d;
    if (this.checkAcc < 0.1) return;
    this.checkAcc = 0;
    if (!this.truck || !this.load || this.load.destroyed || this.game.player.vehicle !== this.truck) return;
    const tp = this.truck.position, lp = this.load.position;
    _to.set(lp.x - tp.x, 0, lp.z - tp.z);
    const dist = Math.hypot(_to.x, _to.z);
    this.truck.forward(_fwd);
    const cos = dist > 0.01 ? (_fwd.x * _to.x + _fwd.z * _to.z) / dist : 1;
    this.swingDeg = Math.acos(Math.max(-1, Math.min(1, cos))) * 57.2958;
    // swing is measured from the rear line when reversing: behind the truck is good
    const behind = cos < 0;
    const swing = behind ? Math.abs(180 - this.swingDeg) : this.swingDeg;
    this.tension = dist > ROPE ? 1 : dist > ROPE * 0.55 ? 0.5 : 0;
    if (this.truck.speed < -0.5) this.slackT = 0; else this.slackT += 0.1;
    if (this.tension > 0.6 && swing > 30 && !this.swungFlag) {
      this.swungFlag = true;
      this.penaltyT = Math.max(this.penaltyT, 10);
      this.game.hud.toast('LOAD SWINGING', 'Keep it square - 10 seconds off the clock');
    }
    if (this.tension > 0.6 && swing > 45) this.dropHook('Swung over 45 degrees', true);
    else if (dist > ROPE * 2.6) this.dropHook('Rope ran out', true);
  }

  private stepDelivery() {
    if (this.state !== 'hooked' || !this.load || this.load.destroyed) return;
    const lp = this.load.position;
    if ((lp.x - CX) ** 2 + (lp.z - CZ) ** 2 < 49 && Math.abs(this.load.speed) < 2) this.deliver();
  }

  private updateRope() {
    if (this.state !== 'hooked' || !this.truck || !this.load || this.load.destroyed) { this.rope.visible = false; return; }
    const tp = this.truck.position, lp = this.load.position;
    _a.set(tp.x, tp.y + 1.4, tp.z);
    _b.set(lp.x, lp.y + 1.2, lp.z);
    const len = _a.distanceTo(_b);
    _mid.addVectors(_a, _b).multiplyScalar(0.5);
    if (this.tension < 0.6) _mid.y -= 0.35; // slack sag
    this.rope.visible = true;
    this.rope.position.copy(_mid);
    this.rope.scale.set(1, len, 1);
    this.rope.lookAt(_b);
    this.rope.rotateX(Math.PI / 2);
    this.ropeMat.color.setHex(this.tension > 0.6 ? 0xffb02e : 0x8a8a8a);
  }

  fixedUpdate(dt: number) {
    if (this.state !== 'hooked' || !this.truck || !this.load || this.load.destroyed) return;
    if (this.game.player.vehicle !== this.truck) return;
    if (this.truck.speed >= -0.5) return; // forward or stopped: cable slack, load stays
    const c = this.load.position, t = this.truck.position;
    const dx = t.x - c.x, dy = t.y - c.y, dz = t.z - c.z;
    const len = Math.hypot(dx, dy, dz);
    if (len <= ROPE || len > ROPE * 2.6) return;
    const lv = this.load.body.linvel(), tv = this.truck.body.linvel();
    const apart = ((tv.x - lv.x) * dx + (tv.y - lv.y) * dy + (tv.z - lv.z) * dz) / len;
    const j = Math.max(0, (len - ROPE) * 900 + apart * 220) * dt / len;
    _pull.x = dx * j; _pull.y = dy * j * 0.3; _pull.z = dz * j;
    this.load.body.applyImpulse(_pull, true);
    _pull.x = -dx * j * 0.35; _pull.y = 0; _pull.z = -dz * j * 0.35;
    this.truck.body.applyImpulse(_pull, true);
  }

  debug() {
    return {
      active: this.state === 'ready' || this.state === 'hooked',
      visible: this.group.visible,
      state: this.state,
      delivered: this.delivered,
      timeLeft: Math.round(this.timeLeft),
      tension: this.tension,
      swingDeg: Math.round(this.swingDeg),
      hasTruck: !!this.truck && !this.truck.destroyed,
      hasLoad: !!this.load && !this.load.destroyed,
    };
  }

  dispose() {
    this.disposed = true;
    this.abort();
    if (this.truck && !this.truck.destroyed && this.game.player.vehicle !== this.truck) {
      try { this.game.removeVehicle(this.truck); } catch { /* ignore */ }
    }
    this.truck = null;
    this.game.gfx.scene.remove(this.group);
    this.rings.dispose();
    this.group.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh && m.geometry) m.geometry.dispose();
    });
    this.ropeMat.dispose();
    this.hud?.remove();
    this.setHud('');
    delete (this.game as any).reverseTowPuzzle;
  }
}

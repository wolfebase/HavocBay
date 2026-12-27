import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import { VEHICLE_SPECS } from '../entities/Vehicle';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';

const CX = -32, CZ = -581;
const LANE_Z = -592;
const NEAR = 300;
const GOAL = 6, LIMIT = 360;
const KINDS = ['sedan', 'hatchback-sports', 'sports', 'suv', 'muscle', 'taxi'].filter((k) => k in VEHICLE_SPECS);
const COLORS = [0x2fd8ff, 0xffd23f, 0xff4d6d, 0x3cdc5a, 0xb46bff, 0xff8a2a];
const _m = new THREE.Matrix4();
const _c = new THREE.Color();

interface Slot {
  v: Vehicle | null;
  mesh: THREE.Mesh | null;
  x: number;
  speed: number;
  brakeIn: number;
  braking: number;
}

export class MagnetShoeShuffle implements System {
  static anchor = { x: CX, z: CZ, r: 150 };
  private group = new THREE.Group();
  private slots: Slot[] = [];
  private rings: InstBatch | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#2fd8ff', size: 9 };
  private running = false;
  private riding = false;
  private current = -1;
  private lastCar = -1;
  private chain = 0;
  private timeLeft = LIMIT;
  private rideT = 0;
  private stickAcc = 0;
  private disposed = false;
  private gy = 0;
  private baseY = 0;

  constructor(private game: Game) {
    (game as any).magnetShoeShuffle = this;
    this.group.name = 'magnet-shoe-shuffle';
    this.game.gfx.scene.add(this.group);
    try { const y = game.city.heightAt(CX, CZ); if (Number.isFinite(y)) this.gy = y; } catch { /* flat */ }
    this.baseY = this.gy;
    this.build();
    this.rings = inst.batch('ring', 7, { owner: this.group, base: new THREE.Matrix4().makeScale(3.2, 3.2, 3.2) });
    this.setRing(0, CX, CZ, 0xffd23f);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#8df2ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(false); });
  }

  busy(): boolean { return this.running; }

  private build() {
    const y = this.baseY;
    props.add(this.group, 'gantry', { x: CX, y, z: CZ - 7, rotY: 0, text: 'MAGNET', color: 0x2fd8ff });
    props.add(this.group, 'neon', { x: CX, y: y + 4.2, z: CZ - 6, text: 'MAGNET', color: 0x2fd8ff });
    props.add(this.group, 'cones', { x: CX - 11, y, z: CZ - 5.5, rotY: Math.PI / 2, color: 0xf0621c });
    props.add(this.group, 'cones', { x: CX + 11, y, z: CZ - 5.5, rotY: -Math.PI / 2, color: 0xf0621c });
    props.add(this.group, 'cones', { x: CX - 11, y, z: LANE_Z + 4, rotY: Math.PI / 2, color: 0xf0621c });
    props.add(this.group, 'cones', { x: CX + 11, y, z: LANE_Z + 4, rotY: -Math.PI / 2, color: 0xf0621c });
    props.add(this.group, 'barrier', { x: CX - 9, y, z: CZ - 4.5, rotY: 0.3, color: 0x2fd8ff });
    props.add(this.group, 'barrier', { x: CX + 9, y, z: CZ - 4.5, rotY: -0.3, color: 0x2fd8ff });
    props.add(this.group, 'lamp', { x: CX - 14, y, z: CZ - 8 });
    props.add(this.group, 'lamp', { x: CX + 14, y, z: CZ - 8 });
    const parts: THREE.BufferGeometry[] = [];
    for (let i = 0; i < 7; i++) {
      const g = new THREE.BoxGeometry(0.5, 0.5, 0.5).toNonIndexed();
      g.translate(CX - 6 + i * 2, y + 0.25, CZ + 4.5);
      parts.push(g);
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      const mesh = new THREE.Mesh(geo, mats.std({ color: 0x35e0ff, roughness: 0.4, metalness: 0.5, emissive: 0x2fd8ff, emissiveIntensity: 0.35 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
  }

  private setRing(i: number, x: number, z: number, color: number) {
    if (!this.rings) return;
    _m.makeTranslation(x, this.baseY + 0.06, z);
    this.rings.setMatrixAt(i, _m);
    this.rings.setColorAt(i, _c.setHex(color));
  }

  private makeFallbackCar(): THREE.Mesh {
    const parts: THREE.BufferGeometry[] = [];
    const body = new THREE.BoxGeometry(1.8, 0.55, 4.4).toNonIndexed(); body.translate(0, 0.6, 0); parts.push(body);
    const cab = new THREE.BoxGeometry(1.6, 0.5, 2.2).toNonIndexed(); cab.translate(0, 1.05, -0.3); parts.push(cab);
    for (const [wx, wz] of [[-0.9, 1.5], [0.9, 1.5], [-0.9, -1.5], [0.9, -1.5]] as const) {
      const w = new THREE.CylinderGeometry(0.38, 0.38, 0.3, 10).toNonIndexed();
      w.rotateZ(Math.PI / 2); w.translate(wx, 0.38, wz); parts.push(w);
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    const mesh = new THREE.Mesh(geo ?? new THREE.BoxGeometry(1.8, 1, 4.4), mats.std({ color: 0x2fd8ff, roughness: 0.4, metalness: 0.6 }));
    mesh.castShadow = false;
    this.group.add(mesh);
    return mesh;
  }

  start() {
    if (this.running || this.disposed) return;
    this.clearFleet();
    const canSpawn = typeof (this.game as any).spawnVehicle === 'function' && KINDS.length > 0;
    for (let i = 0; i < GOAL; i++) {
      const x = -100 + i * 12;
      const slot: Slot = { v: null, mesh: null, x, speed: 0, brakeIn: 7 + i * 1.7, braking: 0 };
      if (canSpawn) {
        try {
          const v = this.game.spawnVehicle(KINDS[i % KINDS.length], new THREE.Vector3(x, this.baseY + 0.9, LANE_Z), Math.PI / 2, COLORS[i % COLORS.length]);
          v.driver = 'ai'; v.input.handbrake = false; v.input.steer = 0;
          slot.v = v;
        } catch { slot.v = null; }
      }
      if (!slot.v) slot.mesh = this.makeFallbackCar();
      this.slots.push(slot);
    }
    this.running = true; this.riding = false; this.current = -1; this.lastCar = -1;
    this.chain = 0; this.timeLeft = LIMIT; this.rideT = 0;
    this.game.bus.emit('mission', { kind: 'start', id: 'magnet-shoe-shuffle', text: 'Ride 6 cars in a chain' });
    this.game.hud.toast('MAGNET SHOES', 'Stick to a moving car, jump before it brakes');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.6, position: new THREE.Vector3(CX, 1, CZ) });
  }

  private clearFleet() {
    for (const s of this.slots) {
      if (s.v && !s.v.destroyed && this.game.player.vehicle !== s.v) {
        try { s.v.input.throttle = 0; s.v.input.steer = 0; s.v.input.handbrake = true; this.game.removeVehicle(s.v); } catch { /* gone */ }
      }
      if (s.mesh) { this.group.remove(s.mesh); s.mesh.geometry.dispose(); s.mesh = null; }
      s.v = null;
    }
    this.slots.length = 0;
  }

  stop(_win: boolean) {
    if (!this.running && this.slots.length === 0) return;
    this.running = false; this.riding = false; this.current = -1;
    this.clearFleet();
    this.setHud('');
    if (this.rings) this.rings.visible = true;
  }

  private detach(x: number, z: number) {
    this.riding = false; this.current = -1; this.rideT = 0;
    const p = this.game.player;
    try {
      const y = this.baseY + 0.9;
      p.body.setTranslation({ x, y, z }, true);
      p.velocity.set(0, 0, 0); p.position.set(x, y, z);
    } catch { try { p.position.set(x, this.baseY + 0.9, z); } catch { /* gone */ } }
  }

  private stickTo(i: number) {
    const s = this.slots[i];
    if (!s || s.speed < 4) return;
    this.riding = true; this.current = i; this.rideT = 0;
    if (i !== this.lastCar) { this.chain++; this.lastCar = i; }
    if (s.brakeIn > 5) s.brakeIn = 5;
    const next = this.nextSlot(i);
    if (next >= 0 && this.slots[next].brakeIn < 7) this.slots[next].brakeIn = 7;
    this.game.hud.toast('STUCK!', `Car ${this.chain}/${GOAL} - jump before it brakes`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.6, position: new THREE.Vector3(s.x, 1, LANE_Z) });
    if (this.chain >= GOAL) this.win();
  }

  private nextSlot(i: number): number {
    let best = -1, bd = 1e9; if (!this.slots[i]) return -1;
    for (let j = 0; j < this.slots.length; j++) {
      if (j === i) continue;
      const gap = this.slots[j].x - this.slots[i].x;
      if (gap > 2 && gap < bd) { bd = gap; best = j; }
    }
    return best;
  }

  private jump() {
    const i = this.current;
    if (i < 0) return;
    const n = this.nextSlot(i);
    const p = this.game.player.position;
    if (n >= 0 && this.slots[n].speed >= 4 && Math.abs(p.x - this.slots[n].x) < 17) {
      this.stickTo(n);
      return;
    }
    this.chain = 0; this.lastCar = -1;
    this.timeLeft = Math.max(0, this.timeLeft - 10);
    this.detach(p.x, p.z + 3);
    this.game.hud.toast('DIRT JUMP', '-10 seconds - chain broken');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.6, position: new THREE.Vector3(p.x, 1, p.z) });
  }

  private win() {
    this.game.bus.emit('cash', { amount: PAY.big, reason: 'magnet shoe shuffle' });
    this.game.bus.emit('mission', { kind: 'pass', id: 'magnet-shoe-shuffle' });
    this.game.hud.toast('SIX CAR CHAIN', `+${PAY.big} dollars`);
    this.stop(true);
  }

  private fail() {
    this.game.bus.emit('mission', { kind: 'fail', id: 'magnet-shoe-shuffle' });
    this.game.hud.toast('TIME UP', `Chain ${this.chain}/${GOAL} - shoes recharged`);
    this.stop(false);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private open(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= 10 && h < 18;
  }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    if ((cam.x - CX) ** 2 + (cam.z - CZ) ** 2 > NEAR * NEAR) { this.group.visible = false; return; }
    this.group.visible = true;
    if (this.running) this.game.frameBlips.push(this.blip);
    const d = Math.min(dt, 0.05);
    const p = this.game.player;
    const onFoot = !p.vehicle && !this.game.dead;

    if (this.running) {
      this.timeLeft -= d;
      if (this.timeLeft <= 0) { this.timeLeft = 0; this.fail(); return; }
      this.driveFleet(d);
      this.stickAcc += d;
      if (this.stickAcc >= 0.1) { this.stickAcc = 0; this.stickCheck(); }
      if (this.riding && this.current >= 0) {
        this.rideT += d;
        const s = this.slots[this.current];
        if (s) {
          const px = s.x - 2.2;
          try {
            p.body.setTranslation({ x: px, y: this.baseY + 1.5, z: LANE_Z }, false);
            p.velocity.set(0, 0, 0); p.position.set(px, this.baseY + 1.5, LANE_Z);
          } catch { p.position.set(px, this.baseY + 1.5, LANE_Z); }
          if (this.rideT > 6 && s.brakeIn > 0.4) s.brakeIn = 0.4;
          if (this.rideT > 1.5 && s.speed < 2) {
            this.timeLeft = Math.max(0, this.timeLeft - 10);
            this.detach(s.x - 2.2, LANE_Z + 3);
            this.game.hud.toast('IT BRAKED', '-10 seconds - stick to another car');
          }
          const n = this.nextSlot(this.current);
          if (n >= 0) {
            (this.game as any).interact?.offer({
              id: 'magnet-shoe-jump', x: this.slots[n].x, y: 1, z: LANE_Z, r: 18, priority: 5,
              label: `Jump to next car - chain ${this.chain}/${GOAL}`, act: () => this.jump(),
            });
          }
        }
      } else if (onFoot) {
        let best = -1, bd = 1e9;
        for (let i = 0; i < this.slots.length; i++) {
          const dx = p.position.x - this.slots[i].x, dz = p.position.z - LANE_Z;
          const dist2 = dx * dx + dz * dz;
          if (this.slots[i].speed >= 4 && dist2 < bd) { bd = dist2; best = i; }
        }
        if (best >= 0 && bd < 15 * 15) {
          (this.game as any).interact?.offer({
            id: 'magnet-shoe-stick', x: this.slots[best].x, y: 1, z: LANE_Z, r: 16, priority: 4,
            label: `Magnet stick - chain ${this.chain}/${GOAL}`, act: () => this.stickTo(best),
          });
        }
      }
      const secs = Math.ceil(this.timeLeft);
      this.setHud(this.riding ? `RIDING ${this.chain}/${GOAL} - jump before it brakes - ${secs}s` : `MAGNET ${this.chain}/${GOAL} - stick to a moving car - ${secs}s`);
      if (this.rings) {
        this.rings.visible = true;
        this.setRing(0, CX, CZ, this.running ? 0x2fd8ff : 0xffd23f);
        for (let i = 0; i < this.slots.length; i++) this.setRing(i + 1, this.slots[i].x, LANE_Z, i === this.current ? 0x3cdc5a : COLORS[i % COLORS.length]);
      }
    } else {
      this.setHud('');
      if (this.rings) {
        this.rings.visible = true;
        this.setRing(0, CX, CZ, 0xffd23f);
        for (let i = 1; i < 7; i++) this.setRing(i, CX - 30 + i * 10, LANE_Z, 0x2fd8ff);
      }
      if (onFoot && this.open() && (p.position.x - CX) ** 2 + (p.position.z - CZ) ** 2 < 36) {
        (this.game as any).interact?.offer({
          id: 'magnet-shoe-start', x: CX, y: 1, z: CZ, r: 6, priority: 3,
          label: `Magnet Shoe Shuffle - ${PAY.big} dollars for 6 cars`, act: () => this.start(),
        });
      }
    }
  }

  private stickCheck() {
    if (!this.riding || this.current < 0) return;
    const s = this.slots[this.current];
    if (s && !s.v && !s.mesh) { this.detach(this.game.player.position.x, this.game.player.position.z + 3); }
  }

  private driveFleet(d: number) {
    for (const s of this.slots) {
      if (s.braking > 0) {
        s.braking -= d;
        if (s.braking <= 0) s.brakeIn = 8 + Math.random() * 4;
      } else {
        s.brakeIn -= d;
        if (s.brakeIn <= 0) s.braking = 2.5;
      }
      if (s.v && !s.v.destroyed) {
        const sp = Math.abs(s.v.speed);
        s.speed = sp;
        s.x = s.v.position.x;
        if (s.braking > 0) { s.v.input.throttle = -1; s.v.input.handbrake = true; }
        else { s.v.input.handbrake = false; s.v.input.steer = 0; s.v.input.throttle = sp < 9 ? 0.9 : sp > 11 ? -0.4 : 0.25; }
        if (s.v.position.x > 48) {
          try {
            s.v.body.setTranslation({ x: -100, y: this.baseY + 0.9, z: LANE_Z }, true);
            s.v.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
            s.v.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
            s.v.input.handbrake = true; s.v.input.throttle = 0;
          } catch { /* gone */ }
          s.brakeIn = 8;
        }
      } else if (s.mesh) {
        const target = s.braking > 0 ? 0 : 10;
        s.speed += (target - s.speed) * Math.min(1, d * 1.5);
        s.x += s.speed * d;
        if (s.x > 48) { s.x = -100; s.speed = 0; s.brakeIn = 8; }
        s.mesh.position.set(s.x, this.baseY, LANE_Z);
        s.mesh.rotation.y = Math.PI / 2;
      }
    }
  }

  debug() {
    return { active: this.running, visible: this.group.visible, chain: this.chain, riding: this.riding, cars: this.slots.length, timeLeft: Math.round(this.timeLeft) };
  }

  dispose() {
    this.disposed = true;
    this.running = false; this.riding = false;
    this.clearFleet();
    this.rings?.dispose(); this.rings = null;
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.game.gfx.scene.remove(this.group);
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).magnetShoeShuffle;
  }
}

/**
 * S3615 — Sunset Shore funicular, rebuilt around the cable drum.
 * The drum is the clock: cars only move while it turns (7 s turn, 3 s slack
 * on a 10 s cycle). Board on the turn for a clean board; boarding on a
 * slack drum costs a 10 s wait. Three clean boards bank PAY.job. The ride
 * runs both ways (bottom 451,398 on the pavement, headland 451,490), and
 * the photo and driver shifts at the top keep their old pay.
 * Stucco bottom station with coral roof and cable drum, timber headland
 * hut, PropKit sign/lamp/desk/barrels/cones/stall. One shared
 * vertex-colour material for the merged kit, one unique emissive material
 * shared by the drum and the car trim. Procedural only.
 */
import * as THREE from 'three';
import { mats } from '../render/Mats';
import { props } from '../render/PropKit';
import { inst } from '../render/SharedInst';
import type { Game, System } from '../core/Game';
import { dressPeople, type Crowd } from '../render/PeopleKit';
import { PAY } from '../systems/Bank';
import RAPIER from '@dimforge/rapier3d-compat';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

const X = 451;
const SUITS = [0xe23b2e, 0x2456d6, 0x2fa84f, 0xf2b705, 0x9b30ff, 0xff7a1a, 0x26c6d9, 0xf2e8d5];
const TURN = 7, CYCLE = 10, NEAR = 300, DRUM_SPEED = 0.075;

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count;
  const c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
const flat = (g: THREE.BufferGeometry) => { const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n; };
function part(g: THREE.BufferGeometry, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0, hex = 0xffffff) {
  g.rotateX(rx); g.rotateY(ry); g.rotateZ(rz); g.translate(x, y, z);
  return tint(flat(g), hex);
}
function bare(g: THREE.BufferGeometry, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0) {
  g.rotateX(rx); g.rotateY(ry); g.rotateZ(rz); g.translate(x, y, z);
  return flat(g);
}
const pingpong = (v: number) => { const m = v % 2; return m < 1 ? m : 2 - m; };

export class Funicular implements System {
  static anchor = { x: X, z: 444, r: 60 };
  private folk: Crowd | null = null;
  private group = new THREE.Group();
  private cars: THREE.Group[] = [];
  private people!: THREE.InstancedMesh;
  private drum!: THREE.Mesh;
  private drumMat = mats.unique({ color: 0x26c6d9, emissive: 0x26c6d9, emissiveIntensity: 0.3, roughness: 0.4, metalness: 0.4 });
  private vc = mats.std({ vertexColors: true, roughness: 0.85, metalness: 0.1 });
  private hud: HTMLDivElement;
  private lastHud = ''; private hudT = 0;
  private wasVisible = false; private announced = false; private disposed = false;
  private bx = X; private by = 0; private bz = 398;
  private tx = X; private ty = 32; private tz = 490;
  private pitch = 0.35; private len = 90;
  private mode: 'idle' | 'ride' | 'photo' | 'driver' = 'idle';
  private t = 0.5; private tDir = 1; private rideDir = 1; private rideSpeed = 1; private lean = 0;
  private photoHits = 0; private photoT = 0; private flash = 0;
  private leg = 0; private legState: 'board' | 'down' | 'alight' = 'board';
  private legT = 0; private shiftT = 0; private late = 0;
  private drumT = 0; private drumAngle = 0; private drumTurning = false;
  private cleanBoards = 0; private boardDelay = 0;
  private ring: ReturnType<typeof inst.add> | null = null;
  private cols: RAPIER.Collider[] = [];
  private geos: THREE.BufferGeometry[] = [];
  private mat = new THREE.Matrix4(); private quat = new THREE.Quaternion();
  private euler = new THREE.Euler(); private pos = new THREE.Vector3(); private scl = new THREE.Vector3();
  private tmp = new THREE.Color(); private tmpV = new THREE.Vector3();

  constructor(private game: Game) {
    (game as any).funicular = this;
    let base = 0, top = 32;
    try {
      const h0 = game.city.heightAt(X, 398), h1 = game.city.heightAt(X, 490);
      if (Number.isFinite(h0) && Number.isFinite(h1) && h1 - h0 >= 10) { base = h0; top = h1; }
      else if (Number.isFinite(h0)) { base = h0; top = h0 + 32; }
    } catch { /* keep the spec heights */ }
    this.by = base; this.ty = top;
    this.pitch = Math.atan2(top - base, this.tz - this.bz);
    this.len = Math.hypot(top - base, this.tz - this.bz);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffe9c8;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center;white-space:pre';
    game.hud.region('bc').appendChild(this.hud);
    this.buildKit();
    this.buildCars();
    this.buildPeople();
    this.ring = inst.add('ring', { x: this.bx, y: this.by + 0.06, z: this.bz, scale: 3, color: 0xff5a3c, owner: this.group });
    this.group.name = 'funicular';
    this.group.visible = false;
    game.gfx.scene.add(this.group);
  }

  debug() {
    return { active: this.mode !== 'idle', visible: this.group.visible, cars: 2, riding: this.mode === 'ride',
      mode: this.mode, photos: this.photoHits, delivered: this.leg, t: +this.t.toFixed(3),
      drumTurning: this.drumTurning, cleanBoards: this.cleanBoards, boardDelay: +this.boardDelay.toFixed(1),
      open: this.isOpen(), bottom: [this.bx, +this.by.toFixed(1), this.bz], top: [this.tx, +this.ty.toFixed(1), this.tz] };
  }
  busy() { return this.mode !== 'idle'; }

  private isOpen() { const h = this.game.gfx.timeOfDay; return h >= 7 && h < 21; }
  private near(x: number, z: number, r: number) { const p = this.game.player.position; return Math.hypot(p.x - x, p.z - z) < r; }
  private carPos(t: number, out: THREE.Vector3) {
    out.set(this.bx + (this.tx - this.bx) * t, this.by + (this.ty - this.by) * t + 1.1, this.bz + (this.tz - this.bz) * t);
    return out;
  }
  private collider(x: number, y: number, z: number, hx: number, hz: number, h: number) {
    const body = this.game.world.createRigidBody(RAPIER.RigidBodyDesc.fixed().setTranslation(x, y, z));
    this.cols.push(this.game.world.createCollider(RAPIER.ColliderDesc.cuboid(hx, h / 2, hz), body));
  }

  private buildKit() {
    const p: THREE.BufferGeometry[] = [];
    const mx = (this.bx + this.tx) / 2, mz = (this.bz + this.tz) / 2;
    // inclined track bed + rails + sleepers
    p.push(part(new THREE.BoxGeometry(3.4, 0.3, this.len + 4), mx, (this.by + this.ty) / 2 + 0.15, mz, -this.pitch, 0, 0, 0x4a4640));
    for (const dx of [-0.8, 0.8]) p.push(part(new THREE.BoxGeometry(0.16, 0.16, this.len + 4), mx + dx, (this.by + this.ty) / 2 + 0.42, mz, -this.pitch, 0, 0, 0xb8bcc2));
    p.push(part(new THREE.BoxGeometry(0.12, 0.12, this.len + 4), 453.5, (this.by + this.ty) / 2 + 1.6, mz, -this.pitch, 0, 0, 0x26c6d9)); // cable run
    for (let i = 0; i <= 12; i++) {
      const t = i / 12; const y = this.by + (this.ty - this.by) * t, z = this.bz + (this.tz - this.bz) * t;
      p.push(part(new THREE.BoxGeometry(2.6, 0.22, 1.1), mx, y - 0.15, z, 0, 0, 0, 0x6b4a2b));
    }
    for (let i = 2; i <= 10; i += 2) {
      const t = i / 12; const y = this.by + (this.ty - this.by) * t, z = this.bz + (this.tz - this.bz) * t;
      const gy = this.by - 2 + t * (this.ty - this.by) * 0.25;
      for (const dx of [-1.4, 1.4]) p.push(part(new THREE.BoxGeometry(0.3, Math.max(1, y - gy), 0.3), mx + dx, (y + gy) / 2, z, 0, 0, 0, 0x5a3d24));
    }
    // bottom platform + stucco station, coral roof
    p.push(part(new THREE.BoxGeometry(9, 0.4, 7), this.bx, this.by - 0.2, this.bz, 0, 0, 0, 0x9aa0a6));
    p.push(part(new THREE.BoxGeometry(9, 0.15, 7), this.bx, this.by + 0.08, this.bz, 0, 0, 0, 0xc9cdd2));
    p.push(part(new THREE.BoxGeometry(8, 2.8, 3.4), this.bx, this.by + 1.4, 394, 0, 0, 0, 0xf2e3c2));
    p.push(part(new THREE.BoxGeometry(8.6, 0.18, 2.3), this.bx, this.by + 2.95, 393.1, 0.45, 0, 0, 0xff5a3c));
    p.push(part(new THREE.BoxGeometry(8.6, 0.18, 2.3), this.bx, this.by + 2.95, 394.9, -0.45, 0, 0, 0xff5a3c));
    p.push(part(new THREE.BoxGeometry(8.1, 0.25, 0.1), this.bx, this.by + 2.6, 395.75, 0, 0, 0, 0xff5a3c));
    p.push(part(new THREE.BoxGeometry(1.2, 2, 0.15), 449.5, this.by + 1, 395.75, 0, 0, 0, 0x0e4d68));
    p.push(part(new THREE.BoxGeometry(1.3, 1, 0.12), 452.5, this.by + 1.6, 395.75, 0, 0, 0, 0x26c6d9));
    p.push(part(new THREE.BoxGeometry(1.3, 1, 0.12), 454.5, this.by + 1.6, 395.75, 0, 0, 0, 0x26c6d9));
    // cable-drum frame on the pavement, east of the platform
    p.push(part(new THREE.BoxGeometry(0.22, 2.8, 0.22), 452.7, this.by + 1.4, 397, 0, 0, 0, 0x33404d));
    p.push(part(new THREE.BoxGeometry(0.22, 2.8, 0.22), 454.3, this.by + 1.4, 397, 0, 0, 0, 0x33404d));
    p.push(part(new THREE.BoxGeometry(1.9, 0.22, 0.22), 453.5, this.by + 2.85, 397, 0, 0, 0, 0x33404d));
    // headland deck + timber hut
    p.push(part(new THREE.BoxGeometry(11, 0.4, 6), this.tx, this.ty - 0.2, 488, 0, 0, 0, 0x8a8f96));
    p.push(part(new THREE.BoxGeometry(4.6, 2.6, 3.6), 447, this.ty + 1.3, 486, 0, 0, 0, 0x7a5230));
    p.push(part(new THREE.BoxGeometry(5.2, 0.18, 4.2), 447, this.ty + 2.7, 486, 0, 0, 0, 0xff5a3c));
    p.push(part(new THREE.BoxGeometry(1, 2, 0.12), 446, this.ty + 1, 487.85, 0, 0, 0, 0x2f3a24));
    p.push(part(new THREE.BoxGeometry(1.1, 0.9, 0.12), 448.2, this.ty + 1.5, 487.85, 0, 0, 0, 0x26c6d9));
    p.push(part(new THREE.BoxGeometry(0.16, 1.1, 0.16), 456.5, this.ty + 0.55, 485.4, 0, 0, 0, 0x555c64));
    p.push(part(new THREE.BoxGeometry(0.16, 1.1, 0.16), 456.5, this.ty + 0.55, 490.6, 0, 0, 0, 0x555c64));
    p.push(part(new THREE.BoxGeometry(0.12, 0.12, 5.4), 456.5, this.ty + 1.1, 488, 0, 0, 0, 0x555c64));
    const geo = mergeGeometries(p, false);
    p.forEach((g) => g.dispose());
    if (!geo) return;
    this.geos.push(geo);
    const kit = new THREE.Mesh(geo, this.vc);
    kit.name = 'funicular-kit'; this.group.add(kit);
    // the drum: wheel + spokes + hub, one mesh on the emissive material
    const d: THREE.BufferGeometry[] = [];
    d.push(bare(new THREE.CylinderGeometry(1.1, 1.1, 0.3, 20), 0, 0, 0, 0, 0, Math.PI / 2));
    d.push(bare(new THREE.BoxGeometry(0.18, 2.1, 0.18), 0, 0, 0));
    d.push(bare(new THREE.BoxGeometry(0.18, 2.1, 0.18), 0, 0, 0, Math.PI / 2, 0, 0));
    d.push(bare(new THREE.CylinderGeometry(0.22, 0.22, 0.7, 10), 0, 0, 0, 0, 0, Math.PI / 2));
    const dgeo = mergeGeometries(d, false);
    d.forEach((g) => g.dispose());
    if (dgeo) {
      this.geos.push(dgeo);
      this.drum = new THREE.Mesh(dgeo, this.drumMat);
      this.drum.name = 'funicular-drum';
      this.drum.position.set(453.5, this.by + 1.4, 397);
      this.group.add(this.drum);
    }
    // PropKit dressing: at most 6 props
    props.add(this.group, 'sign', { x: this.bx, y: this.by, z: 396, text: 'FUNICULAR', color: 0xff5a3c });
    props.add(this.group, 'lamp', { x: 455.5, y: this.by, z: 400.5, color: 0xffd98a });
    props.add(this.group, 'desk', { x: 446.5, y: this.by, z: 400.5, rotY: 0.4, text: 'TICKETS', color: 0x26c6d9 });
    props.add(this.group, 'barrels', { x: 455.5, y: this.by, z: 395, color: 0x2f7ab0 });
    props.add(this.group, 'cones', { x: 444.5, y: this.by, z: 400.5, color: 0xff7a1a });
    props.add(this.group, 'stall', { x: 455, y: this.ty, z: 481, text: 'SUNSET TEA', color: 0x26c6d9 });
    this.collider(this.bx, this.by + 1.4, 394, 4, 1.8, 2.8);
    this.collider(447, this.ty + 1.3, 479, 2.4, 1.9, 2.6);
  }

  private buildCars() {
    const cols = [0xff5a3c, 0x26c6d9];
    for (let k = 0; k < 2; k++) {
      const p: THREE.BufferGeometry[] = [];
      p.push(part(new THREE.BoxGeometry(2.4, 1.5, 4.4), 0, 1.05, 0, 0, 0, 0, cols[k]));
      p.push(part(new THREE.BoxGeometry(2.3, 0.9, 4.2), 0, 2.15, 0, 0, 0, 0, 0x9fc8de));
      p.push(part(new THREE.BoxGeometry(2.7, 0.18, 4.8), 0, 2.68, 0, 0, 0, 0, 0x33404d));
      p.push(part(new THREE.BoxGeometry(2.5, 0.5, 0.2), 0, 1.05, 2.3, 0, 0, 0, 0xfff2b0));
      p.push(part(new THREE.BoxGeometry(2.5, 0.5, 0.2), 0, 1.05, -2.3, 0, 0, 0, 0xff8844));
      for (const [dx, dz] of [[-1.15, 1.5], [1.15, 1.5], [-1.15, -1.5], [1.15, -1.5]])
        p.push(part(new THREE.CylinderGeometry(0.34, 0.34, 0.22, 10), dx, 0.34, dz, 0, 0, Math.PI / 2, 0x222222));
      const geo = mergeGeometries(p, false);
      p.forEach((g) => g.dispose());
      const trim: THREE.BufferGeometry[] = [];
      trim.push(bare(new THREE.BoxGeometry(2.5, 0.16, 4.5), 0, 1.85, 0));
      trim.push(bare(new THREE.BoxGeometry(0.3, 0.3, 0.1), 0, 1.05, 2.42));
      const tgeo = mergeGeometries(trim, false);
      trim.forEach((g) => g.dispose());
      if (!geo) continue;
      this.geos.push(geo); if (tgeo) this.geos.push(tgeo);
      const grp = new THREE.Group();
      const mesh = new THREE.Mesh(geo, this.vc); mesh.name = `funicular-car-${k}`; grp.add(mesh);
      if (tgeo) grp.add(new THREE.Mesh(tgeo, this.drumMat));
      this.group.add(grp); this.cars.push(grp);
    }
  }

  private personGeometry(): THREE.BufferGeometry {
    const p: THREE.BufferGeometry[] = [];
    p.push(part(new THREE.CapsuleGeometry(0.24, 0.55, 4, 8), 0, 0.95, 0, 0, 0, 0, 0xffffff));
    p.push(part(new THREE.SphereGeometry(0.16, 10, 8), 0, 1.58, 0, 0, 0, 0, 0xc98f6b));
    p.push(part(new THREE.BoxGeometry(0.11, 0.55, 0.11), -0.13, 0.35, 0, 0, 0, 0, 0x2b3a55));
    p.push(part(new THREE.BoxGeometry(0.11, 0.55, 0.11), 0.13, 0.35, 0, 0, 0, 0, 0x2b3a55));
    return mergeGeometries(p, false)!;
  }
  private buildPeople() {
    this.people = new THREE.InstancedMesh(this.personGeometry(), this.vc, 12);
    this.people.name = 'funicular-people'; this.people.frustumCulled = false;
    this.people.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    for (let i = 0; i < 12; i++) { this.tmp.setHex(SUITS[i % SUITS.length]); this.people.setColorAt(i, this.tmp); }
    if (this.people.instanceColor) this.people.instanceColor.needsUpdate = true;
    this.geos.push(this.people.geometry);
    this.group.add(this.people);
    this.folk = dressPeople(this.people, 'casual', { trial: true, owner: this.people, still: (i) => i < 8 });
  }

  private setHud(s: string) {
    if (s === this.lastHud) return; this.lastHud = s;
    this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }
  private endMode(pay: number, reason: string) {
    this.mode = 'idle'; this.setHud(''); this.boardDelay = 0;
    const p = this.game.player;
    p.frozen = false; p.velocity.set(0, 0, 0);
    if (pay > 0) this.game.bus.emit('cash', { amount: pay, reason: 'Funicular' });
    this.game.bus.emit('toast', { big: 'FUNICULAR', small: reason + (pay > 0 ? ` +${pay} dollars` : '') });
  }

  private startRide(dir: 1 | -1) {
    const g = this.game, p = g.player;
    if (this.mode !== 'idle' || !this.isOpen() || p.cash < 5 || p.vehicle) return;
    if (dir === 1 ? this.t > 0.2 : this.t < 0.8) { g.bus.emit('toast', { big: 'CAR AWAY', small: 'Wait for the drum to bring it back' }); return; }
    g.bus.emit('cash', { amount: -5, reason: 'Funicular ride' });
    this.mode = 'ride'; this.rideDir = dir; this.rideSpeed = 1; this.lean = 0;
    p.frozen = true;
    if (this.drumTurning) {
      this.boardDelay = 0;
      this.cleanBoards++;
      if (this.cleanBoards >= 3) {
        this.cleanBoards = 0;
        g.bus.emit('cash', { amount: PAY.job, reason: 'Funicular lift - 3 clean boards' });
        g.bus.emit('toast', { big: 'LIFT BANKED', small: `3 clean boards +${PAY.job} dollars` });
      } else g.bus.emit('toast', { big: `CLEAN BOARD ${this.cleanBoards}/3`, small: dir === 1 ? 'Riding up - W/S trim, A/D lean' : 'Riding down - W/S trim, A/D lean' });
    } else {
      this.boardDelay = 10;
      g.bus.emit('toast', { big: 'SLACK DRUM', small: 'Boarded off the turn - 10 second wait' });
    }
  }
  private startPhoto() {
    if (!this.isOpen() || this.mode !== 'idle' || this.game.player.vehicle) return;
    this.mode = 'photo'; this.photoHits = 0; this.photoT = 180; this.flash = 0;
    this.game.bus.emit('toast', { big: 'PHOTO SHIFT', small: 'Tap the photo prompt when the marker is green - 3 photos, 3 minutes' });
  }
  private startDriver() {
    if (!this.isOpen() || this.mode !== 'idle' || this.game.player.vehicle) return;
    this.mode = 'driver'; this.leg = 0; this.legState = 'board'; this.legT = 0; this.shiftT = 300; this.late = 0; this.t = 1;
    this.game.bus.emit('toast', { big: 'DRIVER SHIFT', small: 'Board a passenger at the top, ride down, drop them - 4 trips, 5 minutes' });
  }

  private updateCars(dt: number) {
    const g = this.game;
    if (this.mode === 'ride') {
      if (this.boardDelay > 0) {
        this.boardDelay -= dt;
        this.carPos(this.t, this.tmpV);
        this.tmpV.y += 0.35;
        g.player.teleport(this.tmpV);
      } else {
        const want = g.input.down('KeyW') ? 1.5 : g.input.down('KeyS') ? 0.55 : 1;
        this.rideSpeed += (want - this.rideSpeed) * Math.min(1, 3 * dt);
        if (this.drumTurning) {
          if (g.input.pressed('KeyA')) this.lean = Math.max(-0.7, this.lean - 0.35);
          if (g.input.pressed('KeyD')) this.lean = Math.min(0.7, this.lean + 0.35);
          this.t += this.rideDir * DRUM_SPEED * this.rideSpeed * dt;
        }
        this.carPos(this.t, this.tmpV);
        const p = g.player;
        p.teleport(new THREE.Vector3(this.tmpV.x + this.lean, this.tmpV.y + 0.35, this.tmpV.z));
        p.facing = this.rideDir === 1 ? Math.PI / 2 : -Math.PI / 2;
        if ((this.rideDir === 1 && this.t >= 1) || (this.rideDir === -1 && this.t <= 0)) {
          this.t = Math.max(0, Math.min(1, this.t));
          this.endMode(0, this.rideDir === 1 ? 'Top station - photo and driver shifts up here' : 'Bottom station - board again on the turn');
          const e = this.rideDir === 1 ? this.ty : this.by;
          p.teleport(new THREE.Vector3(this.tx, e + 0.1, this.rideDir === 1 ? 488 : this.bz));
          return;
        }
      }
    } else if (this.mode === 'driver') {
      if (this.legState === 'down') {
        if (this.drumTurning) this.t = Math.max(0, this.t - DRUM_SPEED * dt);
        this.legT += dt;
        this.carPos(this.t, this.tmpV);
        g.player.teleport(new THREE.Vector3(this.tmpV.x, this.tmpV.y + 0.35, this.tmpV.z)); g.player.facing = -Math.PI / 2;
        if (this.t <= 0) this.legState = 'alight';
      } else if (this.legState === 'board' && this.drumTurning) {
        this.t = Math.min(1, this.t + DRUM_SPEED * 0.8 * dt);
      }
    } else if (this.drumTurning) {
      this.t += this.tDir * DRUM_SPEED * 0.9 * dt;
      if (this.t >= 1) { this.t = 1; this.tDir = -1; } else if (this.t <= 0) { this.t = 0; this.tDir = 1; }
    }
    if (this.cars.length === 2) {
      this.cars[0].position.copy(this.carPos(this.t, this.tmpV));
      this.cars[0].rotation.set(-this.pitch, 0, 0);
      this.cars[1].position.copy(this.carPos(1 - this.t, this.tmpV));
      this.cars[1].rotation.set(-this.pitch, 0, 0);
    }
  }

  private updatePeople(dt: number, t: number) {
    const open = this.isOpen();
    for (let i = 0; i < 12; i++) {
      let x = 0, y = 0, z = 0, s = open ? 1 : 0;
      if (i < 8) {
        const ct = i < 4 ? this.t : 1 - this.t;
        this.carPos(ct, this.tmpV);
        const side = i % 2 ? 1 : -1;
        x = this.tmpV.x + side * 0.55; y = this.tmpV.y + 0.1; z = this.tmpV.z + (i % 4 < 2 ? -1.1 : 1.1);
      } else {
        const idx = i - 8;
        if (this.mode === 'driver' && this.legState === 'down' && idx === this.leg) {
          this.carPos(this.t, this.tmpV); x = this.tmpV.x; y = this.tmpV.y + 0.1; z = this.tmpV.z;
        } else if (this.mode === 'driver' && idx >= this.leg) {
          x = 447 - 2 + idx * 1.4; y = this.ty + 0.1; z = 490 + Math.sin(t * 1.5 + idx) * 0.05;
        } else s = 0;
      }
      this.euler.set(0, 0, 0);
      this.quat.setFromEuler(this.euler);
      this.pos.set(x, y, z); this.scl.set(s, s, s);
      this.mat.compose(this.pos, this.quat, this.scl);
      this.people.setMatrixAt(i, this.mat);
    }
    void dt;
    this.people.instanceMatrix.needsUpdate = true;
  }

  private trySnap() {
    const g = this.game;
    if (this.mode !== 'photo') return;
    const m = pingpong(g.time * 0.9);
    if (m >= 0.42 && m <= 0.6) {
      this.photoHits++; this.flash = 1; g.shake += 0.01;
      g.bus.emit('toast', { big: `PHOTO ${this.photoHits}/3`, small: 'Nice light - the marker is green' });
      if (this.photoHits >= 3) {
        const pay = 100 + Math.round((Math.max(0, this.photoT) / 180) * 100);
        this.endMode(Math.min(200, Math.max(100, pay)), 'Three photos taken');
      }
    } else g.bus.emit('toast', { big: 'MISSED LIGHT', small: 'Wait for the green zone' });
  }
  private updatePhoto(dt: number) {
    const g = this.game, p = g.player;
    if (p.vehicle || p.health <= 0 || g.dead) { this.endMode(0, 'Shift over'); return; }
    this.photoT -= dt; this.flash = Math.max(0, this.flash - dt * 3);
    if (this.photoT <= 0) { this.endMode(0, 'Time ran out'); return; }
    this.hudT -= dt;
    if (this.hudT <= 0) {
      this.hudT = 0.1;
      const m = pingpong(g.time * 0.9);
      const bar = '#'.repeat(Math.round(m * 28)) + (m >= 0.42 && m <= 0.6 ? ' [GREEN]' : '');
      this.setHud(`PHOTOS ${this.photoHits}/3 - ${Math.ceil(this.photoT)}s left${this.flash > 0 ? ' FLASH!' : ''}\n${bar}\nTap the photo prompt in the green zone`);
    }
  }
  private updateDriver(dt: number) {
    const g = this.game, p = g.player;
    if (p.vehicle || p.health <= 0 || g.dead) { this.endMode(0, 'Shift over'); return; }
    this.shiftT -= dt;
    if (this.shiftT <= 0) { this.endMode(this.leg > 0 ? 150 : 0, 'Shift time is up'); return; }
    this.hudT -= dt;
    if (this.hudT <= 0) {
      this.hudT = 0.1;
      const state = this.legState === 'board' ? (this.t > 0.85 ? `Board passenger ${this.leg + 1} at the top` : 'Car returning to the top - drum turning only') :
        this.legState === 'down' ? `Riding down... ${Math.ceil(this.legT)}s` : 'Drop off at the BOTTOM platform';
      this.setHud(`DRIVER ${this.leg}/4 - ${Math.ceil(this.shiftT)}s left\n${state}`);
    }
  }

  private offers() {
    const g = this.game, p = g.player;
    const it = (g as any).interact;
    if (!it || p.vehicle || g.dead) return;
    if (this.mode === 'photo') {
      it.offer({ id: 'funicular-photo', x: this.tx, y: this.ty + 1, z: 488, r: 6, priority: 5, label: 'Snap photo - green zone only', act: () => this.trySnap() });
      return;
    }
    if (this.mode === 'driver') {
      if (this.legState === 'board' && this.t > 0.85)
        it.offer({ id: 'funicular-board-pax', x: 447, y: this.ty + 1, z: 486, r: 5, priority: 5, label: `Board passenger ${this.leg + 1} - ride down`, act: () => { this.legState = 'down'; this.legT = 0; g.bus.emit('toast', { big: `PASSENGER ${this.leg + 1} ABOARD`, small: 'Ride down - be quick for the tip' }); } });
      else if (this.legState === 'alight')
        it.offer({ id: 'funicular-alight', x: this.bx, y: this.by + 1, z: this.bz, r: 5, priority: 5, label: 'Drop passenger at the bottom', act: () => {
          if (this.legT > 40) this.late++;
          this.leg++; this.legState = 'board';
          if (this.leg >= 4) { this.endMode(Math.max(150, 300 - this.late * 25), `Four passengers down - ${this.late} late trip${this.late === 1 ? '' : 's'}`); return; }
          g.bus.emit('toast', { big: `DROPPED OFF ${this.leg}/4`, small: this.legT > 40 ? 'That one was late - tip lost' : 'On time - next passenger at the top' });
        } });
      return;
    }
    if (this.mode !== 'idle' || !this.isOpen()) return;
    const drum = this.drumTurning ? 'drum turning' : 'drum slack - 10s wait';
    if (this.t <= 0.2)
      it.offer({ id: 'funicular-ride-up', x: this.bx, y: this.by + 1, z: this.bz, r: 5, priority: 4, label: `Ride up (5 dollars) - ${drum}`, act: () => this.startRide(1) });
    if (this.t >= 0.8)
      it.offer({ id: 'funicular-ride-down', x: this.tx, y: this.ty + 1, z: 488, r: 5, priority: 4, label: `Ride down (5 dollars) - ${drum}`, act: () => this.startRide(-1) });
    it.offer({ id: 'funicular-photo-start', x: this.tx, y: this.ty + 1, z: 488, r: 5, priority: 3, label: 'Photo shift (3 min)', act: () => this.startPhoto() });
    it.offer({ id: 'funicular-driver-start', x: 447, y: this.ty + 1, z: 486, r: 5, priority: 3, label: 'Driver shift (5 min)', act: () => this.startDriver() });
  }

  update(dt: number) {
    if (dt <= 0 || this.disposed) return;
    const g = this.game, p = g.player;
    const near = Math.hypot(p.position.x - X, p.position.z - 444) <= NEAR;
    if (this.wasVisible !== near) {
      this.wasVisible = near; this.group.visible = near;
      if (!near) { this.setHud(''); if (this.mode !== 'idle') this.endMode(0, 'You left the funicular'); }
    }
    if (!near) return;
    if (!this.announced) { this.announced = true; g.bus.emit('toast', { big: 'SUNSET FUNICULAR', small: 'Board on the turn - 3 clean boards bank a lift' }); }
    this.drumT += dt;
    this.drumTurning = (this.drumT % CYCLE) < TURN;
    if (this.drumTurning) this.drumAngle += dt * 3.4;
    if (this.drum) this.drum.rotation.x = this.drumAngle;
    this.drumMat.emissiveIntensity = this.drumTurning ? 1.3 + Math.sin(g.time * 6) * 0.3 : 0.3;
    this.updateCars(dt);
    this.updatePeople(dt, g.time);
    if (this.mode === 'photo') this.updatePhoto(dt);
    else if (this.mode === 'driver') this.updateDriver(dt);
    else if (this.mode === 'ride') {
      this.hudT -= dt;
      if (this.hudT <= 0) {
        this.hudT = 0.1;
        this.setHud(this.boardDelay > 0 ? `SLACK DRUM - ${Math.ceil(this.boardDelay)}s wait` :
          `RIDE ${Math.round(this.t * 100)}% - ${this.drumTurning ? 'drum turning' : 'drum slack, car waiting'}\nW/S trim - A/D lean`);
      }
    }
    this.offers();
  }

  dispose() {
    this.disposed = true;
    this.folk?.dispose();
    this.game.gfx.scene.remove(this.group);
    for (const geo of this.geos) geo.dispose();
    this.geos.length = 0;
    this.drumMat.dispose();
    this.ring?.remove();
    for (const c of this.cols) this.game.world.removeCollider(c, false);
    this.cols.length = 0;
    this.hud.remove();
    delete (this.game as any).funicular;
  }
}

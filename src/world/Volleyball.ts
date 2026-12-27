/**
 * S3951 - Sunset Shore volleyball, arc rebuild. One playable court at (123, 540)
 * on flat sand (y 0.1), plus a second striped-net court at (105, 540) for shape.
 * The Ball Arc: a PAY.petty offer starts a 120 s rally. The ball arcs over the
 * net on a fixed parabola; a dig only counts while it is FALLING on the half the
 * player stands on. A falling wrong-half dig costs 10 s. 6 clean digs pay PAY.job.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from '../systems/Bank';
import { charge } from '../core/Wallet';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';

const CX = 123, CZ = 540, GY = 0.1;
const CX2 = 105;
const HALF_X = 4.5, HALF_Z = 8, NET_H = 2.43;
const RALLY_T = 120, NEED = 6, ARC_T = 2.4, APEX = 4.2;
const CORAL = 0xff6b4a, TURQ = 0x26d8c8, SAND = 0xe6d3a3, LINE = 0xf4f2ea;
const START = { x: CX, z: CZ - 10.5 };
const NEAR = 300;

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count;
  const c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  return g.setAttribute('color', new THREE.BufferAttribute(a, 3));
}
const flat = (g: THREE.BufferGeometry) => { const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n; };
function part(g: THREE.BufferGeometry, hex: number, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0) {
  g.rotateX(rx); g.rotateY(ry); g.rotateZ(rz); g.translate(x, y, z);
  return tint(flat(g), hex);
}
function line(x0: number, z0: number, x1: number, z1: number, hex: number) {
  const len = Math.hypot(x1 - x0, z1 - z0), alongX = Math.abs(z1 - z0) < 0.01;
  return part(new THREE.BoxGeometry(alongX ? len : 0.09, 0.03, alongX ? 0.09 : len), hex, (x0 + x1) / 2, GY + 0.05, (z0 + z1) / 2);
}

export class Volleyball implements System {
  static anchor = { x: CX, z: CZ, r: 40 };
  private group = new THREE.Group();
  private ring!: InstHandle;
  private glow = mats.unique({ color: 0xffe9a0, emissive: 0xffc53d, emissiveIntensity: 1.2, roughness: 0.4 });
  private ball!: THREE.Mesh;
  private peds: CharacterModel[] = [];
  private car: Vehicle | null = null;
  private hud: HTMLDivElement; private lastHud = '';
  private active = false; private elapsed = 0; private digs = 0; private paid = false;
  private digCd = 0; private arcT = -1; private arcDelay = 0; private fromSide = -1;
  private ax = CX; private az = CZ - 5.5; private bx = CX; private bz = CZ + 5.5;
  private disposed = false;

  constructor(private game: Game) {
    (game as any).volleyball = this;
    this.group.name = 'sunset-volleyball';
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    this.buildCourt();
    this.buildProps();
    this.buildBall();
    this.buildPeds();
    this.spawnCar();
    this.ring = inst.add('ring', { x: START.x, y: GY + 0.06, z: START.z, scale: 2.5, color: 0x2fe0ff, owner: this.group });
    game.gfx.scene.add(this.group);
  }

  busy(): boolean { return this.active; }

  debug() {
    return { active: this.active, visible: this.group.visible, digs: this.digs, need: NEED,
      falling: this.arcT >= 0 && this.arcT > 0.5, ballSide: Math.sign(this.ball.position.z - CZ) || -1 };
  }

  private buildCourt() {
    const parts: THREE.BufferGeometry[] = [];
    for (const cx of [CX, CX2]) {
      // sand slab + coral court front (south edge board) + turquoise trim
      parts.push(part(new THREE.BoxGeometry(HALF_X * 2 + 1.2, 0.08, HALF_Z * 2 + 1.2), SAND, cx, GY + 0.02, CZ));
      parts.push(part(new THREE.BoxGeometry(HALF_X * 2 + 1.4, 0.55, 0.32), CORAL, cx, GY + 0.28, CZ + HALF_Z + 0.55));
      parts.push(part(new THREE.BoxGeometry(HALF_X * 2 + 1.4, 0.1, 0.36), TURQ, cx, GY + 0.6, CZ + HALF_Z + 0.55));
      // court lines
      for (const s of [-1, 1]) {
        parts.push(line(cx - HALF_X, CZ + s * HALF_Z, cx + HALF_X, CZ + s * HALF_Z, LINE));
        parts.push(line(cx + s * HALF_X, CZ - HALF_Z, cx + s * HALF_X, CZ + HALF_Z, LINE));
      }
      parts.push(line(cx, CZ - HALF_Z, cx, CZ + HALF_Z, TURQ));
      // striped net: coral posts, alternating coral/turquoise slats, cords, tapes
      for (const sx of [-1, 1]) {
        parts.push(part(new THREE.CylinderGeometry(0.08, 0.1, NET_H + 0.3, 7), CORAL, cx + sx * (HALF_X + 0.55), GY + (NET_H + 0.3) / 2, CZ));
        parts.push(part(new THREE.SphereGeometry(0.15, 8, 6), TURQ, cx + sx * (HALF_X + 0.55), GY + NET_H + 0.32, CZ));
      }
      parts.push(part(new THREE.BoxGeometry(HALF_X * 2 + 1.1, 0.09, 0.06), TURQ, cx, GY + NET_H, CZ));
      parts.push(part(new THREE.BoxGeometry(HALF_X * 2 + 1.1, 0.06, 0.06), CORAL, cx, GY + 0.22, CZ));
      const n = 22;
      for (let k = 0; k <= n; k++)
        parts.push(part(new THREE.BoxGeometry(0.05, NET_H - 0.25, 0.03), k % 2 ? CORAL : TURQ, cx - HALF_X - 0.5 + k * (HALF_X * 2 + 1) / n, GY + (NET_H + 0.22) / 2, CZ));
      for (let k = 1; k < 6; k++)
        parts.push(part(new THREE.BoxGeometry(HALF_X * 2 + 1, 0.03, 0.03), 0x9fe8dd, cx, GY + 0.22 + k * (NET_H - 0.22) / 6, CZ));
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85, metalness: 0.05 }));
    mesh.castShadow = false; mesh.receiveShadow = true; mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
    // net lamps share the ball's one unique emissive material
    for (const cx of [CX, CX2]) {
      const lamp = new THREE.Mesh(new THREE.SphereGeometry(0.13, 10, 8), this.glow);
      lamp.position.set(cx + HALF_X + 0.55, GY + NET_H + 0.52, CZ);
      lamp.castShadow = false;
      this.group.add(lamp);
    }
  }

  private buildProps() {
    // exactly 6 PropKit props, all on sand / off the lanes
    props.add(this.group, 'neon', { x: CX, y: 4.6, z: CZ - 9.5, rotY: Math.PI, text: 'VOLLEY', color: TURQ, scale: 2.2 });
    props.add(this.group, 'lamp', { x: CX2 - 4.5, z: CZ + 11, color: 0xffe9b0 });
    props.add(this.group, 'floodlight', { x: CX + 10.5, z: CZ - 9.5, rotY: -Math.PI / 4, color: 0xffe9b0 });
    props.add(this.group, 'stall', { x: CX2 - 6, z: CZ + 11.5, rotY: 0.25, text: 'DRINKS', color: TURQ });
    props.add(this.group, 'cones', { x: CX + 11, z: CZ + 10, rotY: Math.PI / 2, color: CORAL });
    props.add(this.group, 'barrier', { x: CX + 11, z: CZ - 10, rotY: Math.PI / 2, color: CORAL });
  }

  private buildBall() {
    this.ball = new THREE.Mesh(new THREE.SphereGeometry(0.21, 12, 10), this.glow);
    this.ball.name = 'volley-ball'; this.ball.castShadow = false; this.ball.visible = false;
    this.group.add(this.ball);
  }

  private buildPeds() {
    const spots: Array<[number, number, number, number]> = [
      [CX - 2.8, CZ - 4.2, 0, 0], [CX + 2.8, CZ - 4.2, 0, 1], [CX - 2.8, CZ + 4.2, Math.PI, 1], [CX + 2.8, CZ + 4.2, Math.PI, 0],
    ];
    for (let i = 0; i < spots.length; i++) {
      const m = new CharacterModel(MODELS[i % 2 ? 'woman' : 'man']);
      m.applyLook(randomLook('beach', i % 2 === 1, () => 0.2 + i * 0.1));
      m.object.position.set(spots[i][0], GY, spots[i][1]);
      m.object.rotation.y = spots[i][2];
      m.whenReady.then(() => { if (!this.disposed) m.play('idle', 0); }).catch(() => {});
      this.group.add(m.object);
      this.peds.push(m);
    }
  }

  private spawnCar() {
    try {
      const kind = 'sedan' in VEHICLE_SPECS ? 'sedan' : 'sports';
      const v = this.game.spawnVehicle(kind, new THREE.Vector3(CX + 19, 0.9, CZ + 15), Math.PI / 2, 0x26d8c8);
      v.input.handbrake = true;
      this.car = v;
    } catch { this.car = null; }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private startRally() {
    if (this.active || this.disposed) return;
    if (!charge(this.game, PAY.petty, 'Volley rally')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars for a rally`); return;
    }
    this.active = true; this.elapsed = 0; this.digs = 0; this.paid = false; this.digCd = 0;
    this.arcDelay = 0.4; this.arcT = -1;
    this.game.bus.emit('mission', { kind: 'start', id: 'volley-arc', text: `${NEED} clean digs in ${RALLY_T} seconds` });
    this.game.hud.toast('BALL ARC!', `Dig only while it falls on your half - ${NEED} clean digs pay ${PAY.job} dollars`);
  }

  private endRally(win: boolean) {
    if (!this.active) return;
    this.active = false; this.arcT = -1; this.ball.visible = false;
    this.ring.set(START.x, GY + 0.06, START.z, 2.5); this.ring.setColor(0x2fe0ff);
    this.game.bus.emit('mission', { kind: win ? 'pass' : 'fail', id: 'volley-arc', text: `${this.digs}/${NEED} clean digs` });
    if (!win) this.game.hud.toast('RALLY OVER', `${this.digs}/${NEED} clean digs - needed ${NEED} for ${PAY.job} dollars`);
  }

  private startArc() {
    this.fromSide = Math.random() < 0.5 ? -1 : 1;
    this.ax = CX + (Math.random() - 0.5) * 5; this.az = CZ + this.fromSide * 5.5;
    this.bx = CX + (Math.random() - 0.5) * 5; this.bz = CZ - this.fromSide * 5.5;
    this.arcT = 0;
  }

  /** Ball position for arc parameter t in 0..1; falling when t > 0.5. */
  private arcPos(t: number): void {
    this.ball.position.set(this.ax + (this.bx - this.ax) * t, GY + 1.2 + APEX * Math.sin(Math.PI * t), this.az + (this.bz - this.az) * t);
    this.ball.rotation.y = t * 14;
  }

  private dig() {
    if (!this.active || this.digCd > 0) return;
    this.digCd = 0.9;
    const p = this.game.player.position;
    const playerSide = Math.sign(p.z - CZ) || -1;
    const falling = this.arcT >= 0.5 && this.arcT < 1;
    const ballSide = Math.sign(this.ball.position.z - CZ) || -1;
    if (falling && ballSide === playerSide) {
      this.digs++;
      this.game.hud.toast('CLEAN DIG!', `${this.digs}/${NEED} - read the arc`);
      if (this.digs >= NEED && !this.paid) {
        this.paid = true;
        this.game.bus.emit('cash', { amount: PAY.job, reason: 'Volley arc: 6 clean digs' });
        this.game.hud.toast('RALLY BANKED!', `+${PAY.job} dollars - 6 clean digs`);
        this.endRally(true);
      }
    } else if (falling) {
      this.elapsed += 10;
      this.game.hud.toast('WRONG HALF!', `Ball is falling on the other half - 10 s gone`);
    } else {
      this.game.hud.toast('TOO EARLY!', 'Wait for the ball to fall');
    }
  }

  update(dt: number) {
    if (dt <= 0 || this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    if (dx * dx + dz * dz > NEAR * NEAR) { this.group.visible = false; return; }
    this.group.visible = true;
    if (dx * dx + dz * dz < 120 * 120) for (const m of this.peds) m.update(dt);
    this.digCd = Math.max(0, this.digCd - dt);
    if (this.active) {
      this.elapsed += dt;
      if (this.elapsed >= RALLY_T) { this.endRally(false); }
      else {
        if (this.arcT < 0) { this.arcDelay -= dt; if (this.arcDelay <= 0) this.startArc(); }
        else {
          this.arcT += dt / ARC_T;
          if (this.arcT >= 1) { this.arcT = -1; this.arcDelay = 0.7; this.ball.visible = false; }
          else {
            this.ball.visible = true;
            this.arcPos(this.arcT);
            const p = this.game.player.position;
            this.ring.set(this.ball.position.x, GY + 0.06, this.ball.position.z, 1.6);
            this.ring.setColor(Math.sign(this.ball.position.z - CZ) === (Math.sign(p.z - CZ) || -1) && this.arcT > 0.5 ? 0x26d8c8 : 0xff6b4a);
          }
        }
        const p = this.game.player.position;
        const left = Math.max(0, Math.ceil(RALLY_T - this.elapsed));
        this.setHud(`DIGS ${this.digs}/${NEED} - YOUR HALF: ${p.z < CZ ? 'NORTH' : 'SOUTH'} - ${left}s`);
      }
    } else {
      this.setHud('');
      this.ball.visible = false;
      this.glow.emissiveIntensity = 1.1 + Math.sin(this.game.time * 2.4) * 0.25;
    }
    if (this.active && this.arcT >= 0 && this.arcT > 0.5)
      this.glow.emissiveIntensity = 2.2 + Math.sin(this.game.time * 18) * 0.5;
    else if (this.active) this.glow.emissiveIntensity = 1.1;

    const g = this.game, p = g.player.position, inter = (g as any).interact;
    if (inter && !g.player.vehicle && !g.dead) {
      if (!this.active) {
        if (Math.hypot(p.x - START.x, p.z - START.z) < 4.5)
          inter.offer({ id: 'volley-arc-start', x: START.x, y: 1, z: START.z, r: 3.5, priority: 5,
            label: `Start a rally - ${PAY.petty} dollars, ${NEED} clean digs pay ${PAY.job} dollars`, act: () => this.startRally() });
      } else if (Math.hypot(p.x - CX, p.z - CZ) < 10) {
        const falling = this.arcT >= 0.5 && this.arcT < 1;
        const yourHalf = falling && Math.sign(this.ball.position.z - CZ) === (Math.sign(p.z - CZ) || -1);
        inter.offer({ id: 'volley-dig', x: CX, y: 1, z: CZ, r: 8, priority: 6,
          label: yourHalf ? `DIG! Ball falling on your half (${this.digs}/${NEED})` : falling ? `DIG - wrong half, costs 10 s (${this.digs}/${NEED})` : `DIG - wait for the fall (${this.digs}/${NEED})`,
          act: () => this.dig() });
      }
    }
  }

  dispose() {
    this.disposed = true; this.active = false;
    this.ring?.remove();
    this.hud?.remove();
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) { try { this.game.removeVehicle(this.car); } catch {} }
    this.car = null;
    this.glow.dispose();
    this.group.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh && m.geometry) m.geometry.dispose();
    });
    this.game.gfx.scene.remove(this.group);
    delete (this.game as any).volleyball;
  }
}

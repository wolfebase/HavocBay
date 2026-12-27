/**
 * S402 — The Wrecking Ball. A demolition yard at block centre (-451, 205):
 * a 40 x 40 m fenced pad, a gantry crane on a top rail, a 2 m steel ball on a
 * chain, 20 crates in 4 stacks and 4 parked cars. Use the crane cab
 * for a 10 dollar, 3-minute session: W/S drives the trolley along the rail,
 * A/D swings the ball. Smashing a crate pays 5-15 dollars, flattening a car
 * pays 50, 15 crates earns a 100 dollar bonus. Open all hours.
 * One merged kit + instanced crates/cars + trolley/chain/ball + one Points pool.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { mats } from '../render/Mats';
import { keyHint, keyHintCap } from '../ui/KeyHint';

const CX = -451, CZ = 205, HALF = 20;
const CAB = { x: -451, z: 186 };
const PIVOT_Y = 22.5, CHAIN = 20.5, BALL_R = 1.0;
const SESSION = 180, COST = 10;
const CRATE_COLS = [0xc98a3d, 0x8a5a34, 0x9aa0a8, 0x6f7a5a];
const CAR_COLS = [0xe23b2e, 0x2456d6, 0xf2b705, 0x9a9aa0];

interface CrateDef { x: number; y: number; z: number; col: number; }
interface CarDef { x: number; z: number; yaw: number; col: number; }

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

export class WreckingBall implements System {
  private group = new THREE.Group();
  private crates!: THREE.InstancedMesh;
  private cars!: THREE.InstancedMesh;
  private trolley!: THREE.Mesh;
  private chain!: THREE.Mesh;
  private ball!: THREE.Mesh;
  private puffs!: THREE.Points;
  private puffPos: Float32Array; private puffCol: Float32Array;
  private puffVel = new Float32Array(256 * 3); private puffLife = new Float32Array(256);
  private flood!: THREE.PointLight;
  private base = 0.18;
  private hint: HTMLDivElement; private hud: HTMLDivElement;
  private lastHint = ''; private lastHud = ''; private hudT = 0;
  private wasVisible = false; private announced = false;
  private session = false; private sessionT = 0;
  private craneX = CX; private theta = 0; private omega = 0;
  private ballX = CX; private ballY = 2.5; private ballZ = CZ;
  private crateDefs: CrateDef[] = []; private crateDead = new Uint8Array(20);
  private carDefs: CarDef[] = []; private carFlat = new Uint8Array(4);
  private smashed = 0; private carsFlat = 0; private score = 0; private bonusPaid = false;
  private hitCool = new Float32Array(24);
  private mat = new THREE.Matrix4(); private quat = new THREE.Quaternion();
  private euler = new THREE.Euler(); private pos = new THREE.Vector3(); private scl = new THREE.Vector3();
  private tmp = new THREE.Color();

  constructor(private game: Game) {
    (game as any).wreckingBall = this;
    try { const y = game.city.heightAt(CX, CZ); if (Number.isFinite(y)) this.base = y; } catch { /* flat fallback */ }
    this.puffPos = new Float32Array(256 * 3); this.puffCol = new Float32Array(256 * 3);
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffe9c8;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'position:fixed;left:50%;bottom:132px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:20px;font-weight:700;letter-spacing:2px;color:#fff;background:rgba(10,12,20,.72);border:2px solid #ffb400;border-radius:10px;padding:8px 16px;pointer-events:none;opacity:0;z-index:30;text-align:center;white-space:pre';
    (document.getElementById('ui') ?? document.body).appendChild(this.hud);
    this.buildDefs(); this.buildKit(); this.buildCrates(); this.buildCars();
    this.buildCrane(); this.buildPuffs();
    this.flood = new THREE.PointLight(0xffd9a0, 0, 70, 1.6);
    this.flood.position.set(CX, 7, CZ); this.group.add(this.flood);
    this.group.visible = false;
    game.gfx.scene.add(this.group);
    this.refreshCrates(); this.refreshCars();
  }

  debug() {
    return { active: this.session, visible: this.group.visible, smashed: this.smashed, cars: this.carsFlat,
      score: this.score, session: +this.sessionT.toFixed(1), ball: [+this.ballX.toFixed(1), +this.ballY.toFixed(1), +this.ballZ.toFixed(1)], craneX: +this.craneX.toFixed(1) };
  }

  private buildDefs() {
    const stacks: [number, number][] = [[-466, 200], [-458, 212], [-444, 199], [-436, 211]];
    let i = 0;
    for (const [sx, sz] of stacks) {
      for (const [ox, oz] of [[-0.85, -0.85], [0.85, -0.85], [-0.85, 0.85], [0.85, 0.85]] as const) {
        this.crateDefs.push({ x: sx + ox, y: this.base + 0.6, z: sz + oz, col: CRATE_COLS[i % 4] }); i++;
      }
      this.crateDefs.push({ x: sx, y: this.base + 1.8, z: sz, col: CRATE_COLS[i % 4] }); i++;
    }
    this.carDefs = [
      { x: -463, z: 208, yaw: 0.3, col: CAR_COLS[0] }, { x: -447, z: 214, yaw: -0.2, col: CAR_COLS[1] },
      { x: -439, z: 197, yaw: 1.2, col: CAR_COLS[2] }, { x: -452, z: 193, yaw: 0.05, col: CAR_COLS[3] },
    ];
  }

  private buildKit() {
    const parts: THREE.BufferGeometry[] = []; const b = this.base;
    parts.push(part(new THREE.BoxGeometry(40, 0.4, 40), CX, b - 0.2, CZ, 0, 0, 0, 0x7c7c82));
    parts.push(part(new THREE.BoxGeometry(40, 0.08, 40), CX, b + 0.03, CZ, 0, 0, 0, 0x9a9a9e));
    // painted hazard border + target ring
    for (let i = -19; i <= 19; i += 4) {
      const c = Math.round((i + 19) / 4) % 2 ? 0xf2b705 : 0x2b2f36;
      parts.push(part(new THREE.BoxGeometry(3.6, 0.02, 0.7), CX + i, b + 0.08, CZ - 19, 0, 0, 0, c));
      parts.push(part(new THREE.BoxGeometry(3.6, 0.02, 0.7), CX + i, b + 0.08, CZ + 19, 0, 0, 0, c));
    }
    // gantry: two legs + top beam (trolley rail) at PIVOT_Y
    for (const lx of [CX - 19, CX + 19]) {
      parts.push(part(new THREE.BoxGeometry(1.2, PIVOT_Y, 1.2), lx, b + PIVOT_Y / 2, CZ, 0, 0, 0, 0x3a4048));
      parts.push(part(new THREE.BoxGeometry(2.2, 0.5, 2.2), lx, b + 0.25, CZ, 0, 0, 0, 0x2b3038));
      parts.push(part(new THREE.BoxGeometry(1.2, 1.2, 5), lx, b + 8, CZ, 0, 0, 0, 0xff7a1a));
    }
    parts.push(part(new THREE.BoxGeometry(40, 1.4, 1.6), CX, b + PIVOT_Y + 0.7, CZ, 0, 0, 0, 0x3a4048));
    parts.push(part(new THREE.BoxGeometry(40, 0.3, 0.3), CX, b + PIVOT_Y + 1.45, CZ, 0, 0, 0, 0xffd23f));
    // counterweight + cab sign on the west leg
    parts.push(part(new THREE.BoxGeometry(2.4, 3, 1.2), CX - 19, b + PIVOT_Y - 2, CZ, 0, 0, 0, 0x555c66));
    parts.push(part(new THREE.BoxGeometry(4.6, 1.1, 0.18), CAB.x, b + 3.4, CAB.z - 1.2, 0, 0, 0, 0xff7a1a));
    parts.push(part(new THREE.BoxGeometry(0.2, 3.4, 0.2), CAB.x - 2.2, b + 1.7, CAB.z - 1.2, 0, 0, 0, 0x2b3038));
    parts.push(part(new THREE.BoxGeometry(0.2, 3.4, 0.2), CAB.x + 2.2, b + 1.7, CAB.z - 1.2, 0, 0, 0, 0x2b3038));
    // fence with a north gate gap
    for (let i = -19; i <= 19; i += 4) {
      if (Math.abs(i) < 3) continue;
      parts.push(part(new THREE.BoxGeometry(0.18, 1.4, 0.18), CX + i, b + 0.7, CZ - 19.6, 0, 0, 0, 0x555c66));
    }
    for (let i = -19; i <= 19; i += 4) {
      parts.push(part(new THREE.BoxGeometry(0.18, 1.4, 0.18), CX + i, b + 0.7, CZ + 19.6, 0, 0, 0, 0x555c66));
      parts.push(part(new THREE.BoxGeometry(0.18, 1.4, 0.18), CX - 19.6, b + 0.7, CZ + i, 0, 0, 0, 0x555c66));
      parts.push(part(new THREE.BoxGeometry(0.18, 1.4, 0.18), CX + 19.6, b + 0.7, CZ + i, 0, 0, 0, 0x555c66));
    }
    parts.push(part(new THREE.BoxGeometry(38, 0.12, 0.12), CX, b + 1.2, CZ - 19.6, 0, 0, 0, 0x888f99));
    parts.push(part(new THREE.BoxGeometry(38, 0.12, 0.12), CX, b + 1.2, CZ + 19.6, 0, 0, 0, 0x888f99));
    parts.push(part(new THREE.BoxGeometry(0.12, 0.12, 38), CX - 19.6, b + 1.2, CZ, 0, 0, 0, 0x888f99));
    parts.push(part(new THREE.BoxGeometry(0.12, 0.12, 38), CX + 19.6, b + 1.2, CZ, 0, 0, 0, 0x888f99));
    // floodlight poles
    for (const [px, pz] of [[CX - 18, CZ - 18], [CX + 18, CZ - 18], [CX - 18, CZ + 18], [CX + 18, CZ + 18]] as const) {
      parts.push(part(new THREE.CylinderGeometry(0.12, 0.14, 7, 7), px, b + 3.5, pz, 0, 0, 0, 0x3a3f4a));
      parts.push(part(new THREE.BoxGeometry(1.4, 0.4, 0.4), px, b + 7, pz, 0, Math.atan2(CX - px, CZ - pz), 0, 0xffe9b0));
    }
    const merged = mergeGeometries(parts, false);
    if (!merged) return;
    const kit = new THREE.Mesh(merged, mats.std({ vertexColors: true, roughness: 0.9, metalness: 0.08, side: THREE.DoubleSide }));
    kit.name = 'wrecking-ball-kit'; kit.castShadow = false;
    this.group.add(kit);
  }

  private buildCrates() {
    this.crates = new THREE.InstancedMesh(new THREE.BoxGeometry(1.6, 1.2, 1.6),
      mats.std({ color: 0xffffff, roughness: 0.85 }), 20);
    this.crates.name = 'wrecking-ball-crates'; this.crates.frustumCulled = false;
    this.crates.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    for (let i = 0; i < 20; i++) this.crates.setColorAt(i, this.tmp.setHex(this.crateDefs[i].col));
    if (this.crates.instanceColor) this.crates.instanceColor.needsUpdate = true;
    this.group.add(this.crates);
  }

  private refreshCrates() {
    for (let i = 0; i < 20; i++) {
      const d = this.crateDefs[i];
      this.euler.set(0, 0, 0, 'YXZ'); this.quat.setFromEuler(this.euler);
      this.pos.set(d.x, d.y, d.z); this.scl.set(this.crateDead[i] ? 0.001 : 1, this.crateDead[i] ? 0.001 : 1, this.crateDead[i] ? 0.001 : 1);
      this.mat.compose(this.pos, this.quat, this.scl);
      this.crates.setMatrixAt(i, this.mat);
    }
    this.crates.instanceMatrix.needsUpdate = true;
  }

  private carGeometry(): THREE.BufferGeometry {
    const parts: THREE.BufferGeometry[] = [];
    parts.push(part(new THREE.BoxGeometry(1.9, 0.55, 4.4), 0, 0.55, 0, 0, 0, 0, 0xffffff));
    parts.push(part(new THREE.BoxGeometry(1.7, 0.55, 2.2), 0, 1.05, -0.2, 0, 0, 0, 0x2b3a55));
    parts.push(part(new THREE.BoxGeometry(1.9, 0.3, 0.2), 0, 0.85, 2.2, 0, 0, 0, 0xffe9b0));
    parts.push(part(new THREE.BoxGeometry(1.9, 0.3, 0.2), 0, 0.85, -2.2, 0, 0, 0, 0xc22a22));
    for (const sx of [-0.95, 0.95]) for (const sz of [-1.5, 1.5])
      parts.push(part(new THREE.CylinderGeometry(0.38, 0.38, 0.24, 12), sx, 0.38, sz, 0, 0, Math.PI / 2, 0x16181b));
    const merged = mergeGeometries(parts, false);
    return merged ?? new THREE.BoxGeometry(1.9, 0.8, 4.4);
  }

  private buildCars() {
    this.cars = new THREE.InstancedMesh(this.carGeometry(),
      mats.std({ vertexColors: true, roughness: 0.4, metalness: 0.35 }), 4);
    this.cars.name = 'wrecking-ball-cars'; this.cars.frustumCulled = false;
    this.cars.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    for (let i = 0; i < 4; i++) this.cars.setColorAt(i, this.tmp.setHex(this.carDefs[i].col));
    if (this.cars.instanceColor) this.cars.instanceColor.needsUpdate = true;
    this.group.add(this.cars);
  }

  private refreshCars() {
    for (let i = 0; i < 4; i++) {
      const d = this.carDefs[i], flat = this.carFlat[i] === 1;
      this.euler.set(0, d.yaw, flat ? 0.06 : 0, 'YXZ'); this.quat.setFromEuler(this.euler);
      this.pos.set(d.x, this.base + (flat ? 0.12 : 0), d.z);
      this.scl.set(flat ? 1.18 : 1, flat ? 0.32 : 1, flat ? 1.06 : 1);
      this.mat.compose(this.pos, this.quat, this.scl);
      this.cars.setMatrixAt(i, this.mat);
    }
    this.cars.instanceMatrix.needsUpdate = true;
  }

  private buildCrane() {
    this.trolley = new THREE.Mesh(new THREE.BoxGeometry(2.4, 1.1, 2.2),
      mats.std({ color: 0xff7a1a, roughness: 0.5, metalness: 0.3 }));
    this.trolley.name = 'wrecking-ball-trolley'; this.trolley.castShadow = false;
    this.chain = new THREE.Mesh(new THREE.CylinderGeometry(0.09, 0.09, 1, 8),
      mats.std({ color: 0x333845, roughness: 0.4, metalness: 0.7 }));
    this.chain.name = 'wrecking-ball-chain'; this.chain.castShadow = false;
    this.ball = new THREE.Mesh(new THREE.SphereGeometry(BALL_R, 18, 14),
      mats.std({ color: 0x8a8f99, roughness: 0.35, metalness: 0.85 }));
    this.ball.name = 'wrecking-ball'; this.ball.castShadow = false;
    this.group.add(this.trolley, this.chain, this.ball);
    this.placeCrane();
  }

  private placeCrane() {
    this.ballX = this.craneX;
    this.ballY = this.base + PIVOT_Y - CHAIN * Math.cos(this.theta);
    this.ballZ = CZ + CHAIN * Math.sin(this.theta);
    this.trolley.position.set(this.craneX, this.base + PIVOT_Y + 0.7, CZ);
    this.chain.scale.set(1, CHAIN, 1);
    this.chain.position.set(this.craneX, (this.base + PIVOT_Y + this.ballY) / 2, (CZ + this.ballZ) / 2);
    this.chain.rotation.set(Math.PI - this.theta, 0, 0);
    this.ball.position.set(this.ballX, this.ballY, this.ballZ);
  }

  private buildPuffs() {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(this.puffPos, 3));
    g.setAttribute('color', new THREE.BufferAttribute(this.puffCol, 3));
    this.puffs = new THREE.Points(g, new THREE.PointsMaterial({ size: 0.55, vertexColors: true, transparent: true, opacity: 0.9, blending: THREE.AdditiveBlending, depthWrite: false }));
    this.puffs.name = 'wrecking-ball-puffs'; this.puffs.frustumCulled = false;
    for (let i = 0; i < 256; i++) this.puffPos[i * 3 + 1] = -100;
    this.group.add(this.puffs);
  }

  private puff(x: number, y: number, z: number, hex: number, n = 14) {
    let spawned = 0;
    for (let i = 0; i < 256 && spawned < n; i++) {
      if (this.puffLife[i] > 0) continue;
      spawned++;
      this.puffLife[i] = 0.5 + (i % 5) * 0.08;
      this.puffPos[i * 3] = x; this.puffPos[i * 3 + 1] = y; this.puffPos[i * 3 + 2] = z;
      this.puffVel[i * 3] = (i % 7 - 3) * 1.6; this.puffVel[i * 3 + 1] = 1.2 + (i % 5) * 0.5; this.puffVel[i * 3 + 2] = (i % 5 - 2) * 1.6;
      this.tmp.setHex(hex);
      this.puffCol[i * 3] = this.tmp.r; this.puffCol[i * 3 + 1] = this.tmp.g; this.puffCol[i * 3 + 2] = this.tmp.b;
    }
    (this.puffs.geometry.getAttribute('position') as THREE.BufferAttribute).needsUpdate = true;
    (this.puffs.geometry.getAttribute('color') as THREE.BufferAttribute).needsUpdate = true;
  }

  private updatePuffs(dt: number) {
    let any = false;
    for (let i = 0; i < 256; i++) {
      if (this.puffLife[i] <= 0) continue;
      any = true;
      this.puffLife[i] -= dt;
      if (this.puffLife[i] <= 0) { this.puffPos[i * 3 + 1] = -100; continue; }
      this.puffVel[i * 3 + 1] -= 6 * dt;
      this.puffPos[i * 3] += this.puffVel[i * 3] * dt;
      this.puffPos[i * 3 + 1] += this.puffVel[i * 3 + 1] * dt;
      this.puffPos[i * 3 + 2] += this.puffVel[i * 3 + 2] * dt;
    }
    if (any) (this.puffs.geometry.getAttribute('position') as THREE.BufferAttribute).needsUpdate = true;
  }

  private setHint(text: string) {
    if (text === this.lastHint) return;
    this.lastHint = text;
    this.hint.textContent = text;
    this.hint.style.opacity = text ? '1' : '0';
  }

  private startSession() {
    const g = this.game;
    if (g.player.cash < COST) { g.bus.emit('toast', { big: 'WRECKING BALL', small: `A session costs ${COST} dollars` }); return; }
    g.bus.emit('cash', { amount: -COST, reason: 'wrecking ball session' });
    this.session = true; this.sessionT = 0; this.craneX = CX; this.theta = 0; this.omega = 0;
    this.crateDead.fill(0); this.carFlat.fill(0); this.hitCool.fill(0);
    this.smashed = 0; this.carsFlat = 0; this.score = 0; this.bonusPaid = false;
    this.refreshCrates(); this.refreshCars();
    const p = g.player;
    p.frozen = true;
    p.teleport(new THREE.Vector3(CAB.x, this.base, CAB.z)); p.facing = 0;
    g.bus.emit('toast', { big: 'WRECKING BALL', small: 'W/S drive the trolley - A/D swing the ball - smash crates and cars' });
  }

  private endSession(reason: string) {
    const g = this.game, p = g.player;
    this.session = false; this.hud.style.opacity = '0'; this.lastHud = '';
    p.frozen = false; p.velocity.set(0, 0, 0);
    p.teleport(new THREE.Vector3(CAB.x, this.base, CAB.z)); p.facing = 0;
    g.bus.emit('toast', { big: 'SESSION OVER', small: `${reason} - smashed ${this.smashed}/20 crates, flattened ${this.carsFlat}/4 cars` });
  }

  private smashCrate(i: number) {
    const g = this.game, d = this.crateDefs[i];
    this.crateDead[i] = 1; this.smashed++;
    const pay = 5 + ((i * 7) % 11);
    this.score += pay;
    g.bus.emit('cash', { amount: pay, reason: 'wrecking ball crate' });
    g.bus.emit('toast', { big: `CRATE SMASHED ${this.smashed}/20`, small: `+${pay} dollars` });
    g.shake += 0.02;
    this.omega += 0.6; // bounce back
    this.puff(d.x, d.y + 0.4, d.z, 0xc98a3d, 16);
    this.refreshCrates();
    if (this.smashed === 15 && !this.bonusPaid) {
      this.bonusPaid = true; this.score += 100;
      g.bus.emit('cash', { amount: 100, reason: 'wrecking ball bonus' });
      g.bus.emit('toast', { big: '15 CRATES!', small: '+100 dollars bonus' });
    }
    if (this.smashed >= 20 && this.carsFlat >= 4) this.endSession('Yard cleared');
  }

  private flattenCar(i: number) {
    const g = this.game, d = this.carDefs[i];
    this.carFlat[i] = 1; this.carsFlat++; this.score += 50;
    g.bus.emit('cash', { amount: 50, reason: 'wrecking ball car' });
    g.bus.emit('toast', { big: `CAR FLATTENED ${this.carsFlat}/4`, small: '+50 dollars' });
    g.shake += 0.06;
    this.omega += 0.5;
    this.puff(d.x, this.base + 1, d.z, 0xff7a1a, 22);
    this.refreshCars();
    if (this.smashed >= 20 && this.carsFlat >= 4) this.endSession('Yard cleared');
  }

  private updateSession(dt: number) {
    const g = this.game, inp = g.input, p = g.player;
    if (p.vehicle || p.health <= 0 || g.dead) { this.endSession('Session over'); return; }
    this.sessionT += dt;
    if (this.sessionT >= SESSION) { this.endSession('Time is up'); return; }
    for (let i = 0; i < this.hitCool.length; i++) this.hitCool[i] = Math.max(0, this.hitCool[i] - dt);
    const drive = inp.axis('KeyS', 'KeyW'); // W = east (+x)
    this.craneX = THREE.MathUtils.clamp(this.craneX + drive * 6 * dt, CX - 17, CX + 17);
    const swing = inp.axis('KeyA', 'KeyD'); // D swings ball south (+z)
    this.omega += (-(9.8 / CHAIN) * Math.sin(this.theta) - 0.4 * this.omega + swing * 2.4) * dt;
    this.theta += this.omega * dt;
    if (this.theta > 1.0) { this.theta = 1.0; this.omega *= 0.5; }
    if (this.theta < -1.0) { this.theta = -1.0; this.omega *= 0.5; }
    this.placeCrane();
    // crate hits: ball low enough to strike the stack
    for (let i = 0; i < 20; i++) {
      if (this.crateDead[i] || this.hitCool[i] > 0) continue;
      const d = this.crateDefs[i];
      if (this.ballY - BALL_R < d.y + 0.75 && Math.hypot(this.ballX - d.x, this.ballZ - d.z) < 1.7) {
        this.hitCool[i] = 0.4;
        this.smashCrate(i);
        if (!this.session) return;
      }
    }
    for (let i = 0; i < 4; i++) {
      if (this.carFlat[i] || this.hitCool[20 + i] > 0) continue;
      const d = this.carDefs[i];
      if (this.ballY < this.base + 2.7 && Math.hypot(this.ballX - d.x, this.ballZ - d.z) < 3.4) {
        this.hitCool[20 + i] = 1.0;
        this.flattenCar(i);
        if (!this.session) return;
      }
    }
    this.updatePuffs(dt);
    this.hudT -= dt;
    if (this.hudT <= 0) {
      this.hudT = 0.1;
      const left = Math.max(0, Math.ceil(SESSION - this.sessionT));
      const line = `CRATES ${this.smashed}/20  ·  CARS ${this.carsFlat}/4  ·  SCORE ${this.score}\n${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')} left  ·  W/S trolley · A/D swing`;
      if (line !== this.lastHud) { this.lastHud = line; this.hud.textContent = line; }
    }
    this.hud.style.opacity = '1';
  }

  update(dt: number) {
    if (dt <= 0) return;
    const g = this.game, p = g.player.position;
    const near = Math.hypot(p.x - CX, p.z - CZ) <= 600;
    if (this.wasVisible !== near) { this.wasVisible = near; this.group.visible = near; if (!near && !this.session) this.setHint(''); }
    if (near && !this.announced) {
      this.announced = true;
      g.bus.emit('toast', { big: 'THE WRECKING BALL', small: `${keyHintCap()} at the crane cab for a ${COST} dollar session` });
    }
    if (!near && !this.session) return;
    g.frameBlips.push({ x: CAB.x, z: CAB.z, color: '#ffb400', size: 1.4 });
    this.flood.intensity = g.gfx.night * 90;
    if (this.session) { this.updateSession(dt); return; }
    // idle: gentle sway on the chain, no other work
    this.theta = Math.sin(g.time * 0.5) * 0.08;
    this.placeCrane();
    this.updatePuffs(dt);
    if (g.player.vehicle || g.dead) { this.setHint(''); return; }
    const dCab = Math.hypot(p.x - CAB.x, p.z - CAB.z);
    this.setHint(dCab < 3.2 ? `${keyHint()} - Wrecking ball session, ${COST} dollars, 3 minutes` : '');
    if (dCab < 3.2 && g.input.pressed('KeyE')) this.startSession();
  }
}

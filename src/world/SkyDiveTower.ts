/**
 * S94 — The Drop Zone skydiving tower. A 40 m lattice jump tower in the east
 * outskirts at (900, -520), ground sampled from city.heightAt. Press E at the
 * ticket hut (20 dollars, 08:00-19:00) for an 8 s elevator ride to the top,
 * then E to jump: steer with A/D and W/S for 6-10 s of falling, deploy the
 * parachute with E between 12 m and 22 m, and land inside the 20 m target
 * ring for 150-350 dollars (bullseye inside 5 m pays double). Tower one merged
 * kit mesh, jumpers one InstancedMesh, canopy one small group.
 */
import * as THREE from 'three';
import { mats } from '../render/Mats';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';

const TX = 900, TZ = -520, HEIGHT = 40;
const TARGET = { x: TX + 24, z: TZ + 24 };
const RING_R = 10, BULL_R = 5;
const TICKET = { x: TX, z: TZ + 8 };
const WINDSOCK = { x: TX + 8, z: TZ + 6 };
const OPEN_FROM = 8, OPEN_TO = 19;
const GUST_DRIFT = 5; // metres the ring drifts with the gust
const GUST_MIN = 8, GUST_MAX = 11; // m/s, strong enough to argue with the stick
const SHIRTS = [0xe23b2e, 0x2456d6, 0x2fa84f, 0xf2b705, 0xff7a1a, 0x26c6d9];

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
function beam(x1: number, y1: number, z1: number, x2: number, y2: number, z2: number, r: number, hex: number) {
  const dx = x2 - x1, dy = y2 - y1, dz = z2 - z1, len = Math.hypot(dx, dy, dz);
  const g = new THREE.CylinderGeometry(r, r, len, 6);
  const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), new THREE.Vector3(dx / len, dy / len, dz / len));
  g.applyQuaternion(q); g.translate((x1 + x2) / 2, (y1 + y2) / 2, (z1 + z2) / 2);
  return tint(flat(g), hex);
}

type Mode = 'idle' | 'lift' | 'top' | 'fall' | 'chute';

export class SkyDiveTower implements System {
  static anchor = { x: TX, z: TZ, r: 60 };
  private group = new THREE.Group();
  private jumpers!: THREE.InstancedMesh;
  private cabin!: THREE.Mesh;
  private canopy = new THREE.Group();
  private sockPivot = new THREE.Group();
  private sock!: THREE.Mesh;
  private sockMat!: THREE.MeshStandardMaterial;
  private ringMesh: THREE.Mesh | null = null;
  private bullMesh: THREE.Mesh | null = null;
  private ringMat!: THREE.MeshStandardMaterial;
  private bullMat!: THREE.MeshStandardMaterial;
  private myMats: THREE.Material[] = [];
  private flood!: THREE.PointLight;
  private hud: HTMLDivElement;
  private base = 0;
  private mode: Mode = 'idle';
  private modeT = 0;
  private px = 0; private py = 0; private pz = 0;
  private yaw = 0; private speed = 0; private vy = 0;
  private windDir = 0.6; private windSpeed = 3;
  private gustDir = 0.6; private gustSpeed = GUST_MIN; private gustActive = false;
  private curTX = TARGET.x; private curTZ = TARGET.z;
  private warnedHigh = false;
  private lastHud = ''; private hudT = 0;
  private wasVisible = false; private announced = false;
  private disposed = false;
  private jPhase = new Float32Array(6);
  private mat = new THREE.Matrix4(); private quat = new THREE.Quaternion();
  private euler = new THREE.Euler(); private pos = new THREE.Vector3(); private scl = new THREE.Vector3();
  private tmp = new THREE.Color();

  constructor(private game: Game) {
    (game as any).skydive = this;
    this.base = -99; // the pad is level with the highest ground under it, so the slope never pokes through
    for (let i = 0; i < 9; i++) this.base = Math.max(this.base, this.ground(TX + (i % 3 - 1) * 8, TZ + (Math.floor(i / 3) - 1) * 8));
    for (let i = 0; i < 6; i++) this.jPhase[i] = i * 1.37;
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font-family:Rajdhani,sans-serif;font-size:20px;font-weight:700;letter-spacing:2px;color:#fff;background:rgba(10,12,20,.72);border:2px solid #ff7a1a;border-radius:10px;padding:8px 16px;pointer-events:none;opacity:0;text-align:center;white-space:pre';
    try { game.hud.region('bc').appendChild(this.hud); } catch { document.body.appendChild(this.hud); }
    this.buildKit();
    this.buildJumpers();
    this.buildCabin();
    this.buildCanopy();
    this.flood = new THREE.PointLight(0xffd9a0, 0, 70, 1.6);
    this.flood.position.set(TX, this.base + 9, TZ);
    this.group.add(this.flood);
    this.group.visible = false;
    game.gfx.scene.add(this.group);
    this.canopy.visible = false;
    game.gfx.scene.add(this.canopy);
  }

  busy() { return this.mode !== 'idle'; }

  debug() {
    return {
      active: this.mode !== 'idle', visible: this.group.visible, jumpers: 6,
      falling: this.mode === 'fall' || this.mode === 'chute', mode: this.mode,
      altitude: +Math.max(0, this.py - this.base).toFixed(1),
      x: +this.px.toFixed(1), z: +this.pz.toFixed(1),
      target: Math.round(Math.hypot(this.px - this.curTX, this.pz - this.curTZ)),
      targetX: this.curTX, targetZ: this.curTZ,
      gust: this.gustActive, gustSpeed: +this.gustSpeed.toFixed(1), gustDir: +this.gustDir.toFixed(2),
    };
  }

  private ground(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* fall through */ }
    return this.base;
  }

  private buildKit() {
    const parts: THREE.BufferGeometry[] = [];
    const b = this.base, steel = 0x8a8f99, dark = 0x3a3f4a, orange = 0xff7a1a;
    parts.push(part(new THREE.BoxGeometry(16, 2, 16), TX, b - 1, TZ, 0, 0, 0, 0x8d8d92));
    parts.push(part(new THREE.BoxGeometry(16, 0.1, 16), TX, b + 0.05, TZ, 0, 0, 0, 0xa8a8ad));
    const levels = [0, 8, 16, 24, 32, HEIGHT];
    const halfAt = (y: number) => 3 - (3 - 1.6) * (y / HEIGHT);
    for (const [x0, z0, x1, z1] of [[-1, -1, 1, -1], [1, -1, 1, 1], [1, 1, -1, 1], [-1, 1, -1, -1]] as const) {
      parts.push(beam(TX + x0 * 3, b, TZ + z0 * 3, TX + x1 * 1.6, b + HEIGHT, TZ + z1 * 1.6, 0.18, steel));
    }
    for (let li = 0; li < levels.length; li++) {
      const y = levels[li], h = halfAt(y);
      const corners = [[-1, -1], [1, -1], [1, 1], [-1, 1]] as const;
      for (let c = 0; c < 4; c++) {
        const [ax, az] = corners[c], [bx, bz] = corners[(c + 1) % 4];
        parts.push(beam(TX + ax * h, b + y, TZ + az * h, TX + bx * h, b + y, TZ + bz * h, 0.11, steel));
      }
      if (li < levels.length - 1) {
        const y2 = levels[li + 1], h2 = halfAt(y2);
        for (let f = 0; f < 4; f++) {
          const [ax, az] = corners[f], [bx, bz] = corners[(f + 1) % 4];
          if ((li + f) % 2 === 0) parts.push(beam(TX + ax * h, b + y, TZ + az * h, TX + bx * h2, b + y2, TZ + bz * h2, 0.07, dark));
          else parts.push(beam(TX + bx * h, b + y, TZ + bz * h, TX + ax * h2, b + y2, TZ + az * h2, 0.07, dark));
        }
      }
    }
    parts.push(part(new THREE.BoxGeometry(5.4, 0.4, 5.4), TX, b + HEIGHT - 0.2, TZ, 0, 0, 0, 0x6a6f7a));
    parts.push(part(new THREE.BoxGeometry(5.8, 0.25, 5.8), TX, b + HEIGHT + 0.1, TZ, 0, 0, 0, 0x9a9aa0));
    for (const sx of [-2.6, 2.6]) for (const sz of [-2.6, 2.6]) {
      parts.push(part(new THREE.BoxGeometry(0.12, 1.1, 0.12), TX + sx, b + HEIGHT + 0.7, TZ + sz, 0, 0, 0, dark));
    }
    parts.push(part(new THREE.BoxGeometry(5.4, 0.09, 0.09), TX, b + HEIGHT + 1.25, TZ - 2.6, 0, 0, 0, dark));
    parts.push(part(new THREE.BoxGeometry(5.4, 0.09, 0.09), TX, b + HEIGHT + 1.25, TZ + 2.6, 0, 0, 0, dark));
    parts.push(part(new THREE.BoxGeometry(0.09, 0.09, 5.4), TX - 2.6, b + HEIGHT + 1.25, TZ, 0, 0, 0, dark));
    parts.push(part(new THREE.BoxGeometry(0.09, 0.09, 5.4), TX + 2.6, b + HEIGHT + 1.25, TZ, 0, 0, 0, dark));
    parts.push(part(new THREE.BoxGeometry(0.14, HEIGHT, 0.14), TX - 4.6, b + HEIGHT / 2, TZ - 1.7, 0, 0, 0, dark));
    parts.push(part(new THREE.BoxGeometry(0.14, HEIGHT, 0.14), TX - 4.6, b + HEIGHT / 2, TZ + 1.7, 0, 0, 0, dark));
    parts.push(part(new THREE.BoxGeometry(3.4, 2.6, 0.18), TX - 1, b + 1.3, TZ + 5.6, 0, 0, 0, orange));
    parts.push(part(new THREE.BoxGeometry(3.8, 0.25, 0.5), TX - 1, b + 2.75, TZ + 5.6, 0, 0, 0, dark));
    parts.push(part(new THREE.BoxGeometry(4.2, 2.4, 3.2), TICKET.x - 4, b + 1.2, TICKET.z, 0, 0, 0, 0xd8d2c4));
    parts.push(part(new THREE.BoxGeometry(4.8, 0.3, 3.8), TICKET.x - 4, b + 2.6, TICKET.z, 0, 0, 0, orange));
    parts.push(part(new THREE.BoxGeometry(1.2, 2.1, 0.15), TICKET.x - 2.2, b + 1.05, TICKET.z - 1.6, 0, 0, 0, 0x5a4632));
    parts.push(part(new THREE.BoxGeometry(4.4, 0.25, 0.3), TICKET.x - 4, b + 1.7, TICKET.z - 1.65, 0, 0, 0, 0x3a5a8a));
    for (const [fx, fz] of [[-8, -8], [8, -8], [8, 8], [-8, 8]] as const) {
      parts.push(part(new THREE.CylinderGeometry(0.1, 0.13, 7, 6), TX + fx, b + 3.5, TZ + fz, 0, 0, 0, dark));
      parts.push(part(new THREE.BoxGeometry(0.9, 0.3, 0.3), TX + fx, b + 7.2, TZ + fz, 0, Math.atan2(-fx, -fz), 0, 0xfff2c0));
    }
    parts.push(part(new THREE.CylinderGeometry(0.09, 0.11, 6, 6), WINDSOCK.x, b + 3, WINDSOCK.z, 0, 0, 0, dark));
    const kit = new THREE.Mesh(mergeGeometries(parts, false)!, mats.std({ vertexColors: true, roughness: 0.85, metalness: 0.25, side: THREE.DoubleSide }));
    kit.name = 'skydive-tower-kit';
    this.group.add(kit);
    this.ringMat = mats.unique({ color: 0xff7a1a, emissive: 0xff5a00, emissiveIntensity: 0.9, roughness: 0.5 });
    this.bullMat = mats.unique({ color: 0xffe9b0, emissive: 0xffb400, emissiveIntensity: 1.0, roughness: 0.5 });
    this.myMats.push(this.ringMat, this.bullMat);
    this.rebuildTargetRing(TARGET.x, TARGET.z);
    // windsock on a pivot: the cone streams out along the wind, drooping when calm
    this.sockMat = mats.unique({ color: 0xff4444, emissive: 0xcc2200, emissiveIntensity: 0.35, roughness: 0.7 });
    this.myMats.push(this.sockMat);
    this.sock = new THREE.Mesh(new THREE.ConeGeometry(0.32, 2.2, 8), this.sockMat);
    this.sock.position.set(1.05, 0, 0);
    this.sock.name = 'skydive-windsock';
    this.sockPivot.position.set(WINDSOCK.x, b + 6.1, WINDSOCK.z);
    this.sockPivot.add(this.sock);
    this.group.add(this.sockPivot);
  }

  // the target follows the ground, it does not lie level in the slope
  private drape(g: THREE.BufferGeometry, lift: number): THREE.BufferGeometry {
    const p = g.getAttribute('position');
    for (let i = 0; i < p.count; i++) p.setY(i, p.getY(i) + this.ground(p.getX(i), p.getZ(i)) + lift);
    g.computeVertexNormals(); return g;
  }

  private rebuildTargetRing(cx: number, cz: number) {
    if (this.ringMesh) { this.group.remove(this.ringMesh); this.ringMesh.geometry.dispose(); this.ringMesh = null; }
    if (this.bullMesh) { this.group.remove(this.bullMesh); this.bullMesh.geometry.dispose(); this.bullMesh = null; }
    this.ringMesh = new THREE.Mesh(this.drape(new THREE.TorusGeometry(RING_R, 0.28, 8, 36).rotateX(-Math.PI / 2).translate(cx, 0, cz), 0.18), this.ringMat);
    this.ringMesh.name = 'skydive-target-ring';
    this.group.add(this.ringMesh);
    this.bullMesh = new THREE.Mesh(this.drape(new THREE.TorusGeometry(BULL_R, 0.22, 8, 28).rotateX(-Math.PI / 2).translate(cx, 0, cz), 0.18), this.bullMat);
    this.bullMesh.name = 'skydive-bullseye';
    this.group.add(this.bullMesh);
    this.curTX = cx; this.curTZ = cz;
  }

  // dominant compass word for a wind vector (sin = x, cos = z; -z is north)
  private windWord(dir: number): string {
    const dx = Math.sin(dir), dz = Math.cos(dir);
    if (Math.abs(dx) >= Math.abs(dz)) return dx > 0 ? 'east' : 'west';
    return dz > 0 ? 'south' : 'north';
  }

  private rollGust() {
    this.gustDir = Math.random() * Math.PI * 2;
    this.gustSpeed = GUST_MIN + Math.random() * (GUST_MAX - GUST_MIN);
    this.gustActive = true;
    this.windDir = this.gustDir; this.windSpeed = this.gustSpeed;
    this.rebuildTargetRing(TARGET.x + Math.sin(this.gustDir) * GUST_DRIFT, TARGET.z + Math.cos(this.gustDir) * GUST_DRIFT);
  }

  private endGust() {
    if (!this.gustActive) return;
    this.gustActive = false;
    this.rebuildTargetRing(TARGET.x, TARGET.z);
  }

  private updateSock() {
    const ext = Math.min(1, Math.max(0.3, this.windSpeed / 10)); // calm = droop, gust = streams out
    this.sockPivot.rotation.y = this.windDir - Math.PI / 2;
    this.sock.rotation.z = -(Math.PI / 2) * ext;
    this.sockMat.emissiveIntensity = this.gustActive ? 1.1 : 0.35;
  }

  private jumperGeometry(): THREE.BufferGeometry {
    const parts: THREE.BufferGeometry[] = [];
    parts.push(part(new THREE.BoxGeometry(0.42, 0.62, 0.26), 0, 1.05, 0, 0, 0, 0, 0xffffff));
    parts.push(part(new THREE.SphereGeometry(0.15, 10, 8), 0, 1.55, 0, 0, 0, 0, 0xc98f6b));
    parts.push(part(new THREE.BoxGeometry(0.1, 0.5, 0.1), -0.28, 1.05, 0, 0, 0, 0, 0x2b3a55));
    parts.push(part(new THREE.BoxGeometry(0.1, 0.5, 0.1), 0.28, 1.05, 0, 0, 0, 0, 0x2b3a55));
    parts.push(part(new THREE.BoxGeometry(0.11, 0.55, 0.11), -0.13, 0.42, 0, 0, 0, 0, 0x2b3a55));
    parts.push(part(new THREE.BoxGeometry(0.11, 0.55, 0.11), 0.13, 0.42, 0, 0, 0, 0, 0x2b3a55));
    return mergeGeometries(parts, false)!;
  }

  private buildJumpers() {
    this.jumpers = new THREE.InstancedMesh(this.jumperGeometry(), mats.std({ vertexColors: true, roughness: 0.85 }), 6);
    this.jumpers.name = 'skydive-jumpers';
    this.jumpers.frustumCulled = false;
    this.jumpers.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    for (let i = 0; i < 6; i++) { this.tmp.setHex(SHIRTS[i]); this.jumpers.setColorAt(i, this.tmp); }
    if (this.jumpers.instanceColor) this.jumpers.instanceColor.needsUpdate = true;
    this.group.add(this.jumpers);
  }

  private buildCabin() {
    const parts: THREE.BufferGeometry[] = [];
    parts.push(part(new THREE.BoxGeometry(2.4, 2.4, 2.4), 0, 0, 0, 0, 0, 0, 0xff7a1a));
    parts.push(part(new THREE.BoxGeometry(2.7, 0.22, 2.7), 0, 1.3, 0, 0, 0, 0, 0x333845));
    parts.push(part(new THREE.BoxGeometry(1.1, 1.6, 0.12), 0, 0.1, 1.24, 0, 0, 0, 0x9fd8ff));
    parts.push(part(new THREE.BoxGeometry(2.5, 0.5, 0.12), 0, 1.05, -1.24, 0, 0, 0, 0x333845));
    this.cabin = new THREE.Mesh(mergeGeometries(parts, false)!, mats.std({ vertexColors: true, roughness: 0.6, metalness: 0.2 }));
    this.cabin.name = 'skydive-cabin';
    this.cabin.position.set(TX - 4.6, this.base + 1.3, TZ);
    this.group.add(this.cabin);
  }

  private buildCanopy() {
    const canopy = new THREE.Mesh(new THREE.SphereGeometry(2.3, 16, 8, 0, Math.PI * 2, 0, Math.PI / 2), mats.std({ color: 0xff6a1a, emissive: 0xcc4400, emissiveIntensity: 0.25, roughness: 0.7, side: THREE.DoubleSide }));
    canopy.scale.set(1, 0.45, 1);
    this.canopy.add(canopy);
    for (const [sx, sz] of [[-1.9, -1.2], [1.9, -1.2], [-1.9, 1.2], [1.9, 1.2]] as const) {
      const line = new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.03, 2.4, 4), mats.basic({ color: 0x222222 }));
      line.position.set(sx * 0.55, -1.1, sz * 0.55);
      line.rotation.set(sz * 0.25, 0, -sx * 0.25);
      this.canopy.add(line);
    }
    this.canopy.name = 'skydive-canopy';
  }

  private setHud(text: string, show: boolean) {
    if (show && text !== this.lastHud) { this.lastHud = text; this.hud.textContent = text; }
    if (!show && this.lastHud) { this.lastHud = ''; this.hud.textContent = ''; }
    const op = show && text ? '1' : '0';
    if (this.hud.style.opacity !== op) this.hud.style.opacity = op;
  }

  private open() { const t = this.game.gfx.timeOfDay; return t >= OPEN_FROM && t < OPEN_TO; }

  private buyTicket() {
    const g = this.game, p = g.player;
    if (p.cash < 20) { g.bus.emit('toast', { big: 'NEED 20 DOLLARS', small: 'The Drop Zone ticket costs 20 dollars' }); return; }
    g.bus.emit('cash', { amount: -20, reason: 'Skydiving ticket' });
    this.mode = 'lift'; this.modeT = 0;
    p.frozen = true; p.velocity.set(0, 0, 0);
    g.bus.emit('toast', { big: 'ELEVATOR UP', small: 'Ride to the top, then press E to jump' });
  }

  private jump() {
    const g = this.game, p = g.player;
    this.mode = 'fall'; this.modeT = 0; this.warnedHigh = false;
    this.rollGust();
    this.px = TX - 4.6; this.pz = TZ; this.py = this.base + HEIGHT + 1.2;
    this.yaw = Math.atan2(this.curTX - this.px, this.curTZ - this.pz);
    this.speed = 8; this.vy = 0;
    p.frozen = true; p.velocity.set(0, 0, 0);
    g.shake += 0.01;
    g.bus.emit('toast', { big: 'JUMP!', small: `Gust ${Math.round(this.gustSpeed)} m/s to the ${this.windWord(this.gustDir)} - ring drifted 5 m, deploy 12-22 m` });
  }

  private tryDeploy(): boolean {
    if (this.mode !== 'fall') return false;
    const alt = this.py - this.ground(this.px, this.pz);
    if (alt >= 12 && alt <= 22) {
      this.mode = 'chute';
      this.canopy.visible = true;
      this.game.bus.emit('toast', { big: 'CHUTE OUT!', small: 'Steer against the gust for the drifted ring' });
      return true;
    }
    if (alt > 22 && !this.warnedHigh) { this.warnedHigh = true; this.game.bus.emit('toast', { big: 'TOO HIGH!', small: 'Deploy between 12 and 22 m' }); }
    else if (alt < 12) this.game.bus.emit('toast', { big: 'TOO LOW!', small: 'Deploy between 12 and 22 m' });
    return false;
  }

  private endJump(pay: number, big: string, small: string, hurt = 0) {
    const g = this.game, p = g.player;
    this.mode = 'idle'; this.modeT = 0;
    this.endGust();
    this.canopy.visible = false;
    this.setHud('', false);
    const gy = this.ground(this.px, this.pz);
    p.frozen = false; p.velocity.set(0, 0, 0);
    p.teleport(new THREE.Vector3(this.px, gy + 0.1, this.pz));
    p.facing = this.yaw;
    if (hurt > 0) p.health = Math.max(1, p.health - hurt);
    if (pay > 0) g.bus.emit('cash', { amount: pay, reason: 'Skydive landing' });
    g.bus.emit('toast', { big, small: small + (pay > 0 ? ` +${pay} dollars` : '') });
  }

  private updatePeople(t: number) {
    for (let i = 0; i < 6; i++) {
      let x: number, z: number, yaw: number;
      if (i < 2) { x = TX - 2 + i * 4; z = TZ + 4.5; yaw = Math.PI; }
      else { const k = i - 2; x = TX - 6 + k * 1.6 + Math.sin(t * 0.4 + this.jPhase[i]) * 0.3; z = TZ + 3 - k * 1.2; yaw = Math.PI + Math.sin(t * 0.7 + this.jPhase[i]) * 0.2; }
      this.euler.set(0, yaw, 0);
      this.quat.setFromEuler(this.euler);
      this.pos.set(x, this.base + Math.abs(Math.sin(t * 1.8 + this.jPhase[i])) * 0.05, z);
      this.scl.set(1, 1, 1);
      this.mat.compose(this.pos, this.quat, this.scl);
      this.jumpers.setMatrixAt(i, this.mat);
    }
    this.jumpers.instanceMatrix.needsUpdate = true;
  }

  private updateFall(dt: number) {
    const g = this.game, inp = g.input, p = g.player;
    if (p.vehicle || p.health <= 0 || g.dead) { this.endJump(0, 'JUMP ABORTED', 'Back on solid ground'); return; }
    this.modeT += dt;
    const chute = this.mode === 'chute';
    // gust is frozen for the whole jump, with a living pulse on its strength
    const gustNow = this.gustActive ? this.gustSpeed + Math.sin(g.time * 1.6) * 1.2 : this.windSpeed;
    const turn = inp.axis('KeyA', 'KeyD');
    this.yaw += turn * (chute ? 1.3 : 1.9) * dt;
    const maxSp = chute ? 9 : 16, minSp = chute ? 4 : 6;
    this.speed = THREE.MathUtils.clamp(this.speed + ((inp.down('KeyW') ? maxSp : inp.down('KeyS') ? minSp : this.speed) - this.speed) * Math.min(1, 1.6 * dt), minSp, maxSp);
    if (chute) this.vy += (-4.6 - this.vy) * Math.min(1, 1.8 * dt);
    else this.vy = Math.max(-24, this.vy - 19 * dt);
    this.px += Math.sin(this.yaw) * this.speed * dt + Math.sin(this.windDir) * gustNow * dt * (chute ? 0.8 : 0.35);
    this.pz += Math.cos(this.yaw) * this.speed * dt + Math.cos(this.windDir) * gustNow * dt * (chute ? 0.8 : 0.35);
    this.py += this.vy * dt;
    const gy = this.ground(this.px, this.pz);
    const alt = this.py - gy;
    if (inp.pressed('KeyE') && !chute) this.tryDeploy();
    if (this.mode === 'chute') { this.canopy.position.set(this.px, this.py + 2.7, this.pz); this.canopy.rotation.y = this.yaw; }
    if (Math.hypot(this.px - TX, this.pz - TZ) < 3.4 && alt > 2) {
      g.shake += 0.08;
      this.endJump(0, 'TOWER HIT', 'You clipped the lattice', 25);
      return;
    }
    if (alt <= 0.2) {
      const d = Math.hypot(this.px - this.curTX, this.pz - this.curTZ);
      if (!chute) { g.shake += 0.05; this.endJump(0, 'BELLY THUMP', 'No chute, no landing', 30); return; }
      if (d <= BULL_R) this.endJump(this.gustActive ? 1200 : 600, 'BULLSEYE!', this.gustActive ? `Gust bullseye, double pay - ${d.toFixed(1)} m out` : `Dead centre, ${d.toFixed(1)} m from the bullseye`, 0);
      else if (d <= RING_R) this.endJump(150 + Math.round((RING_R - d) * 20), 'RING LANDED!', `${d.toFixed(1)} m from centre`);
      else this.endJump(0, 'OUTSIDE THE RING', `${d.toFixed(1)} m from centre, ticket lost`);
      return;
    }
    p.teleport(new THREE.Vector3(this.px, this.py, this.pz));
    p.facing = this.yaw;
    this.hudT -= dt;
    if (this.hudT <= 0) {
      this.hudT = 0.1;
      const gustLine = this.gustActive ? `GUST ${Math.round(gustNow)} m/s to the ${this.windWord(this.windDir)}` : 'CALM';
      const line = chute
        ? `CHUTE  ALT ${alt.toFixed(1)} m  ·  ${Math.round(Math.hypot(this.px - this.curTX, this.pz - this.curTZ))} m TO RING\n${gustLine} - steer against it`
        : `FALLING  ALT ${alt.toFixed(1)} m  ·  ${Math.floor(this.modeT)} s\n${gustLine} - deploy at 12-22 m`;
      this.setHud(line, true);
    }
    if (!chute) (this.game as any).interact?.offer({
      id: 'skydive-deploy', x: this.px, y: this.py, z: this.pz, r: 3, priority: 6,
      label: `Deploy chute - ${alt.toFixed(0)} m`, act: () => this.tryDeploy(),
    });
  }

  update(dt: number) {
    if (dt <= 0 || this.disposed) return;
    const g = this.game, p = g.player.position;
    const cam = g.gfx.camera.position;
    const near = Math.hypot(cam.x - TX, cam.z - TZ) <= 300;
    if (this.wasVisible !== near) { this.wasVisible = near; this.group.visible = near; }
    if (near && !this.announced) { this.announced = true; g.bus.emit('toast', { big: 'THE DROP ZONE', small: '40 m tower, ring drifts with the gust. 20 dollars a jump' }); }
    if (!this.gustActive) {
      this.windDir += Math.sin(g.time * 0.05) * dt * 0.1;
      this.windSpeed = 2.5 + Math.abs(Math.sin(g.time * 0.03)) * 2.5;
    }
    if (near) {
      this.updateSock();
      this.flood.intensity = g.gfx.night * 110;
      g.frameBlips.push({ x: TICKET.x, z: TICKET.z, color: '#ff7a1a', size: 1.4 });
      this.updatePeople(g.time);
    }
    // a run keeps going even if the camera wanders off; only the dressing is culled
    if (this.mode === 'lift') {
      if (g.player.vehicle || g.dead || g.player.health <= 0) { this.mode = 'idle'; g.player.frozen = false; g.player.velocity.set(0, 0, 0); this.setHud('', false); return; }
      this.modeT += dt;
      const t = Math.min(1, this.modeT / 8);
      const e = t * t * (3 - 2 * t);
      const cy = this.base + 1.3 + e * HEIGHT;
      this.cabin.position.y = cy;
      g.player.teleport(new THREE.Vector3(TX - 4.6, cy + 1.2, TZ));
      g.player.facing = Math.PI / 2;
      if (t >= 1) { this.mode = 'top'; this.modeT = 0; g.bus.emit('toast', { big: 'TOP OF THE TOWER', small: 'Press E to jump. The ring is to the south-east' }); }
      this.setHud(`ELEVATOR  ${Math.round(e * 100)}%`, true);
      return;
    }
    if (this.mode === 'top') {
      if (g.player.vehicle || g.dead || g.player.health <= 0) { this.mode = 'idle'; g.player.frozen = false; g.player.velocity.set(0, 0, 0); this.setHud('', false); return; }
      this.modeT += dt;
      this.cabin.position.y = this.base + 1.3 + HEIGHT;
      g.player.teleport(new THREE.Vector3(TX - 4.6, this.base + HEIGHT + 1.2, TZ));
      g.player.facing = Math.atan2(this.curTX - (TX - 4.6), this.curTZ - TZ);
      this.setHud('TOP OF THE TOWER - tap to jump', true);
      (g as any).interact?.offer({
        id: 'skydive-jump', x: TX - 4.6, y: this.base + HEIGHT + 1.2, z: TZ, r: 3, priority: 6,
        label: 'Jump - gust to the ' + this.windWord(this.windDir), act: () => this.jump(),
      });
      if (g.input.pressed('KeyE')) this.jump();
      return;
    }
    if (this.mode === 'fall' || this.mode === 'chute') { this.updateFall(dt); return; }
    this.cabin.position.y = this.base + 1.3;
    this.setHud('', false);
    if (!near || g.player.vehicle || g.dead) return;
    if (Math.hypot(p.x - TICKET.x, p.z - TICKET.z) < 3.5 && this.open()) {
      (g as any).interact?.offer({
        id: 'skydive-ticket', x: TICKET.x, y: 1, z: TICKET.z, r: 3.5, priority: 4,
        label: 'Skydiving ticket - 20 dollars', act: () => this.buyTicket(),
      });
    } else if (Math.hypot(p.x - WINDSOCK.x, p.z - WINDSOCK.z) < 3.5) {
      (g as any).interact?.offer({
        id: 'skydive-briefing', x: WINDSOCK.x, y: 1, z: WINDSOCK.z, r: 3.5, priority: 3,
        label: 'Wind briefing - 5 dollars', act: () => this.windBriefing(),
      });
    }
  }

  private windBriefing() {
    const g = this.game;
    if (g.player.cash < 5) { g.bus.emit('toast', { big: 'NEED 5 DOLLARS', small: 'Wind briefing costs 5 dollars' }); return; }
    g.bus.emit('cash', { amount: -5, reason: 'Wind briefing' });
    g.player.health = Math.min(100, g.player.health + 10);
    g.bus.emit('toast', { big: 'WIND BRIEFING', small: `${Math.round(this.windSpeed)} m/s to the ${this.windWord(this.windDir)}, +10 HP` });
  }

  dispose() {
    this.disposed = true;
    this.game.gfx.scene.remove(this.group);
    this.game.gfx.scene.remove(this.canopy);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.canopy.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    for (const m of this.myMats) m.dispose();
    this.hud?.remove();
    delete (this.game as any).skydive;
  }
}

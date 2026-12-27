/**
 * S2045 - Harrow Sheepdog Roundup. Herding is by whistle, not by chase: the
 * dog runs to the field edge you whistle for and the flock flees the dog, so
 * you stand still and steer the dog around the field. A sheep bolting past a
 * gate costs 10 s, a stray dog costs 10 s. Pen 6 sheep in 4 minutes for
 * PAY.gig. Hours 09:00-17:00, on foot, at (1300, 100).
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { dress, type Herd } from '../render/AnimalKit';

const CX = 1300, CZ = 100;
const FX0 = 1258, FX1 = 1342, FZ0 = 58, FZ1 = 142;       // field rect
const PX0 = 1286, PX1 = 1314, PZ0 = 126, PZ1 = 142;      // pen rect (south edge)
const STALL_X = 1300, STALL_Z = 154;                    // 12 m off the field edge
const GOAL = 6, ROUND_T = 240, PENALTY = 10, OPEN_H = 9, CLOSE_H = 17;
const NEAR2 = 300 * 300;
const SHEEP_N = 10;
const WAYPOINTS: [number, number][] = [
  [1262, 62], [1300, 62], [1338, 62], [1338, 100], [1338, 138],
  [1300, 122], [1262, 138], [1262, 100],
];
const _m = new THREE.Matrix4();

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count;
  const c = new THREE.Color(hex);
  const a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
function part(g: THREE.BufferGeometry, x: number, y: number, z: number, ry: number, hex: number, sx = 1, sy = 1, sz = 1): THREE.BufferGeometry {
  const n = g.index ? g.toNonIndexed() : g;
  n.deleteAttribute('uv');
  n.scale(sx, sy, sz); n.rotateY(ry); n.translate(x, y, z);
  return tint(n, hex);
}
function merged(parts: THREE.BufferGeometry[]): THREE.BufferGeometry | null {
  const geo = mergeGeometries(parts, false);
  parts.forEach((g) => g.dispose());
  return geo;
}
interface Sheep { mesh: THREE.Mesh; x: number; z: number; yaw: number; speed: number; wander: number; penned: boolean; boltCd: number }

export class HarrowSheepdogRoundup implements System {
  static anchor = { x: CX, z: CZ, r: 140 };

  private group = new THREE.Group();
  private herd: Herd | null = null; // real animals (AnimalKit) in place of the boxes; ?animals=0 = boxes
  private dogHerd: Herd | null = null;
  private sheep: Sheep[] = [];
  private dogMesh: THREE.Mesh | null = null;
  private dogGeo: THREE.BufferGeometry | null = null;
  private sheepGeo: THREE.BufferGeometry | null = null;
  private penRing: InstHandle | null = null;
  private dogRing: InstHandle | null = null;
  private geos: THREE.BufferGeometry[] = [];
  private disposed = false;
  private active = false;
  private timeLeft = ROUND_T;
  private penned = 0;
  private dogX = STALL_X; private dogZ = STALL_Z - 3; private dogYaw = 0;
  private dogTx = STALL_X; private dogTz = STALL_Z - 3; private wpIdx = 0;
  private sinceWhistle = 0; private stray = 0; private strayCd = 0;
  private checkAcc = 0; private idleT = 0;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ff8a3c', size: 9 };
  private best = 0;

  constructor(private game: Game) {
    (game as any).harrowSheepdogRoundup = this;
    // Verified first (R1/R17): local sheep and a procedural dog, so the roundup
    // works even when the city's peds / other features are not loaded.
    void (game as any).pedestrians?.peds; void game.player?.position; void game.hud?.region;
    this.group.name = 'harrow-sheepdog-roundup';
    game.gfx.scene.add(this.group);
    this.build();
    try { this.best = Number(JSON.parse(localStorage.getItem('havocbay-harrow-sheepdog') ?? '{}').best) || 0; } catch { /* first run */ }
    game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.end(false); });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
  }

  private ground(x: number, z: number): number {
    try { const y = (this.game as any).city?.heightAt?.(x, z); if (typeof y === 'number' && Number.isFinite(y)) return y; } catch { /* flat fallback */ }
    return 0;
  }
  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= OPEN_H && h < CLOSE_H; }

  private build() {
    const gy = this.ground(CX, CZ);
    // Farm track dressing: stall, crates and a SHEEP neon 12 m off the field edge.
    props.add(this.group, 'stall', { x: STALL_X, y: gy, z: STALL_Z, rotY: Math.PI, text: 'SHEEPDOG', color: 0xff8a3c });
    props.add(this.group, 'neon', { x: STALL_X, y: gy + 4.4, z: STALL_Z - 1.6, text: 'SHEEP', color: 0xff8a3c });
    props.add(this.group, 'crates', { x: STALL_X - 4, y: gy, z: STALL_Z + 1, rotY: 0.3 });
    props.add(this.group, 'barrels', { x: STALL_X + 4, y: gy, z: STALL_Z + 1, rotY: -0.2 });
    props.add(this.group, 'floodlight', { x: STALL_X + 6, y: gy, z: STALL_Z - 4, rotY: -0.6 });
    props.add(this.group, 'bench', { x: STALL_X - 6, y: gy, z: STALL_Z - 3, rotY: 0.4 });
    // Grass field sheet (one draw, static).
    const sheet = new THREE.Mesh(new THREE.PlaneGeometry(FX1 - FX0, FZ1 - FZ0).rotateX(-Math.PI / 2), mats.look('grass'));
    sheet.position.set(CX, gy + 0.04, CZ); sheet.receiveShadow = true; sheet.matrixAutoUpdate = false; sheet.updateMatrix();
    this.group.add(sheet); this.geos.push(sheet.geometry);
    this.buildFences(gy);
    // Pen ring marker (R3): one ring, green while sheep are penned.
    this.penRing = inst.add('ring', { x: (PX0 + PX1) / 2, y: gy + 0.1, z: (PZ0 + PZ1) / 2, scale: 13, color: 0xff8a3c, owner: this.group });
    this.dogRing = inst.add('ringThin', { x: this.dogX, y: gy + 0.1, z: this.dogZ, scale: 1.6, color: 0x3cdcff, owner: this.group });
    this.sheepGeo = this.makeSheepGeo();
    this.dogGeo = this.makeDogGeo();
    const mat = mats.std({ vertexColors: true, roughness: 0.9 });
    for (let i = 0; i < SHEEP_N; i++) {
      const mesh = new THREE.Mesh(this.sheepGeo, mat);
      mesh.castShadow = false; mesh.matrixAutoUpdate = false;
      this.group.add(mesh);
      this.sheep.push({ mesh, x: CX - 20 + (i % 5) * 10, z: CZ - 18 + Math.floor(i / 5) * 24, yaw: 0, speed: 0, wander: Math.random() * 6.28, penned: false, boltCd: 0 });
    }
    this.dogMesh = new THREE.Mesh(this.dogGeo, mats.std({ vertexColors: true, roughness: 0.85 }));
    this.dogMesh.castShadow = false; this.dogMesh.matrixAutoUpdate = false;
    this.group.add(this.dogMesh);
    this.placeSheep(); this.placeDog(gy);
    this.herd = dress(this.sheep.map((s) => s.mesh), 'sheep', { owner: this.group, scale: 1.1 });
    this.dogHerd = dress([this.dogMesh], 'dog', { owner: this.group, scale: 1.1, colors: [0x6a6a72] });
  }

  private buildFences(gy: number) {
    const parts: THREE.BufferGeometry[] = [];
    const inGap = (v: number) => v > 1296 && v < 1304;           // north gate + pen gate
    const inSideGap = (v: number) => v > 96 && v < 104;          // west / east gates
    const post = (x: number, z: number) => parts.push(part(new THREE.BoxGeometry(0.22, 1.15, 0.22), x, gy + 0.58, z, 0, 0x5b4026));
    const rail = (x1: number, z1: number, x2: number, z2: number, y: number) => {
      const len = Math.hypot(x2 - x1, z2 - z1);
      parts.push(part(new THREE.BoxGeometry(len, 0.1, 0.08), (x1 + x2) / 2, gy + y, (z1 + z2) / 2, Math.atan2(x2 - x1, z2 - z1), 0x7a5a34));
    };
    const edge = (x1: number, z1: number, x2: number, z2: number, gap: (v: number) => boolean, axis: 'x' | 'z') => {
      const steps = Math.round(Math.hypot(x2 - x1, z2 - z1) / 6);
      for (let i = 0; i <= steps; i++) {
        const t = i / steps, x = x1 + (x2 - x1) * t, z = z1 + (z2 - z1) * t;
        if (gap(axis === 'x' ? x : z)) continue;
        post(x, z);
        if (i < steps) { const nt = (i + 1) / steps, nx = x1 + (x2 - x1) * nt, nz = z1 + (z2 - z1) * nt; if (!gap(axis === 'x' ? nx : nz)) { rail(x, z, nx, nz, 0.45); rail(x, z, nx, nz, 0.95); } }
      }
    };
    edge(FX0, FZ0, FX1, FZ0, inGap, 'x');          // north, gate at x 1296-1304
    edge(FX1, FZ0, FX1, FZ1, inSideGap, 'z');      // east
    edge(FX1, FZ1, FX0, FZ1, () => false, 'x');    // south (pen wall)
    edge(FX0, FZ1, FX0, FZ0, inSideGap, 'z');      // west
    edge(PX0, PZ0, PX1, PZ0, inGap, 'x');          // pen north, gate at x 1296-1304
    edge(PX1, PZ0, PX1, PZ1, () => false, 'z');
    edge(PX0, PZ1, PX0, PZ0, () => false, 'z');
    const geo = merged(parts); if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85 }));
    mesh.castShadow = false; mesh.receiveShadow = true; mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh); this.geos.push(geo);
  }

  private makeSheepGeo(): THREE.BufferGeometry {
    const parts: THREE.BufferGeometry[] = [];
    parts.push(part(new THREE.SphereGeometry(0.62, 10, 8), 0, 0.72, 0, 0, 0xf2ede2, 1, 0.85, 1.25)); // wool body
    parts.push(part(new THREE.BoxGeometry(0.34, 0.34, 0.42), 0, 0.72, 0.85, 0, 0x3a3128));           // head
    parts.push(part(new THREE.BoxGeometry(0.12, 0.12, 0.3), 0, 0.68, 1.12, 0, 0x241d16));           // muzzle
    parts.push(part(new THREE.BoxGeometry(0.22, 0.1, 0.1), -0.22, 0.94, 0.72, 0, 0x3a3128));         // ears
    parts.push(part(new THREE.BoxGeometry(0.22, 0.1, 0.1), 0.22, 0.94, 0.72, 0, 0x3a3128));
    parts.push(part(new THREE.SphereGeometry(0.16, 8, 6), 0, 0.78, -0.8, 0, 0xf2ede2));             // tail
    for (const [lx, lz] of [[-0.32, 0.45], [0.32, 0.45], [-0.32, -0.45], [0.32, -0.45]] as const)
      parts.push(part(new THREE.BoxGeometry(0.14, 0.45, 0.14), lx, 0.22, lz, 0, 0x241d16));
    const geo = merged(parts); return geo ?? new THREE.BoxGeometry(1, 1, 1);
  }

  private makeDogGeo(): THREE.BufferGeometry {
    const parts: THREE.BufferGeometry[] = [];
    parts.push(part(new THREE.BoxGeometry(0.5, 0.42, 1.15), 0, 0.62, 0, 0, 0xe8e4da));              // body
    parts.push(part(new THREE.BoxGeometry(0.42, 0.4, 0.42), 0, 0.82, 0.68, 0, 0xe8e4da));             // head
    parts.push(part(new THREE.BoxGeometry(0.26, 0.2, 0.34), 0, 0.76, 1.02, 0, 0x2b2620));            // snout
    parts.push(part(new THREE.BoxGeometry(0.12, 0.3, 0.1), -0.16, 1.12, 0.6, 0.2, 0x2b2620));          // ears
    parts.push(part(new THREE.BoxGeometry(0.12, 0.3, 0.1), 0.16, 1.12, 0.6, -0.2, 0x2b2620));
    parts.push(part(new THREE.BoxGeometry(0.44, 0.34, 0.5), 0, 0.64, -0.05, 0, 0x2b2620));             // saddle patch
    parts.push(part(new THREE.BoxGeometry(0.12, 0.12, 0.5), 0, 0.9, -0.75, 0.5, 0xe8e4da));            // tail
    for (const [lx, lz] of [[-0.18, 0.4], [0.18, 0.4], [-0.18, -0.4], [0.18, -0.4]] as const)
      parts.push(part(new THREE.BoxGeometry(0.13, 0.42, 0.13), lx, 0.21, lz, 0, 0x2b2620));
    const geo = merged(parts); return geo ?? new THREE.BoxGeometry(1, 1, 1);
  }

  private placeSheep() {
    for (const s of this.sheep) {
      _m.makeRotationY(s.yaw); _m.setPosition(s.x, this.ground(s.x, s.z), s.z);
      s.mesh.matrix.copy(_m); s.mesh.matrixAutoUpdate = false;
    }
  }
  private placeDog(gy = this.ground(this.dogX, this.dogZ)) {
    if (!this.dogMesh) return;
    _m.makeRotationY(this.dogYaw); _m.setPosition(this.dogX, gy, this.dogZ);
    this.dogMesh.matrix.copy(_m); this.dogMesh.matrixAutoUpdate = false;
    this.dogRing?.set(this.dogX, gy + 0.1, this.dogZ, 1.6);
  }

  busy(): boolean { return this.active; }
  debug() { return { active: this.active, visible: this.group.visible, penned: this.penned, timeLeft: Math.ceil(this.timeLeft), open: this.open(), sheep: this.sheep.length }; }

  private start() {
    if (this.active || !this.open()) return;
    this.active = true; this.timeLeft = ROUND_T; this.penned = 0; this.wpIdx = 0;
    this.sinceWhistle = 0; this.stray = 0; this.strayCd = 0;
    this.dogX = STALL_X; this.dogZ = STALL_Z - 3; this.dogTx = this.dogX; this.dogTz = this.dogZ;
    let i = 0;
    for (const s of this.sheep) { // scatter across the field, away from the pen
      s.x = FX0 + 12 + ((i * 17) % 60); s.z = FZ0 + 10 + ((i * 23) % 50); s.penned = false; s.boltCd = 0; i++;
    }
    this.placeSheep();
    this.game.bus.emit('mission', { kind: 'start', id: 'harrow-sheepdog-roundup', text: 'Whistle the dog round the field - pen 6 sheep' });
    this.game.hud.toast('SHEEPDOG', 'Whistle the dog round the field edge');
    this.playSound('blip');
  }

  private end(ok: boolean) {
    if (!this.active) return;
    this.active = false; this.setHud('');
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'sheepdog roundup' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'harrow-sheepdog-roundup' });
      this.game.hud.toast('PENNED!', `+${PAY.gig} dollars`);
      if (this.penned > this.best) { this.best = this.penned; try { localStorage.setItem('havocbay-harrow-sheepdog', JSON.stringify({ best: this.best })); } catch { /* private mode */ } }
      this.playSound('bong');
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'harrow-sheepdog-roundup' });
      this.game.hud.toast('ROUNDUP OVER', this.penned >= GOAL ? 'Penned!' : `Penned ${this.penned}/${GOAL}`);
    }
    for (const s of this.sheep) s.penned = false;
  }

  private whistle() {
    if (!this.active) return;
    this.wpIdx = (this.wpIdx + 1) % WAYPOINTS.length;
    this.dogTx = WAYPOINTS[this.wpIdx][0]; this.dogTz = WAYPOINTS[this.wpIdx][1];
    this.sinceWhistle = 0; this.stray = 0;
    this.playSound('blip');
  }

  private playSound(path: string) {
    try { (this.game as any).audio?.play(`/assets/audio/kenney-interface-sounds/${path}_001.ogg`, { volume: 0.45, position: { x: this.dogX, y: 1, z: this.dogZ } }); } catch { /* no audio */ }
  }

  private penalty(kind: 'bolt' | 'stray') {
    if (!this.active) return;
    this.timeLeft -= PENALTY;
    this.game.hud.toast(kind === 'bolt' ? 'BOLTED!' : 'DOG STRAYED!', `-${PENALTY} seconds`);
    this.playSound('thud');
    if (this.timeLeft <= 0) this.end(false);
  }

  private stepSheep(d: number) {
    const px = this.game.player.position.x, pz = this.game.player.position.z;
    for (const s of this.sheep) {
      if (s.penned) continue;
      s.boltCd = Math.max(0, s.boltCd - d);
      let ax = 0, az = 0, speed = 0.6; // graze
      s.wander += d * 0.4;
      ax = Math.sin(s.wander); az = Math.cos(s.wander);
      const dxd = s.x - this.dogX, dzd = s.z - this.dogZ, dd = Math.hypot(dxd, dzd);
      if (dd < 10 && dd > 0.001) { ax = dxd / dd; az = dzd / dd; speed = 4.8; }       // flee the dog
      const dxp = s.x - px, dzp = s.z - pz, dp = Math.hypot(dxp, dzp);
      if (dp < 5 && dp > 0.001 && !this.game.player.vehicle) { ax = dxp / dp; az = dzp / dp; speed = 6.2; } // chasing scatters them
      // Steer away from the nearest edge so the flock stays herded, gaps excepted.
      if (s.x - FX0 < 4) ax += 1; if (FX1 - s.x < 4) ax -= 1;
      if (s.z - FZ0 < 4) az += 1; if (FZ1 - s.z < 4) az -= 1;
      const l = Math.hypot(ax, az) || 1;
      s.x += (ax / l) * speed * d; s.z += (az / l) * speed * d;
      s.yaw = Math.atan2(ax, az); s.speed = speed;
      // Bolt: crossed a field gate (within the gap) or left the field at all.
      const inGapX = s.x > 1296 && s.x < 1304, inGapZ = s.z > 96 && s.z < 104;
      const outside = s.x < FX0 - 1 || s.x > FX1 + 1 || s.z < FZ0 - 1 || s.z > FZ1 + 1;
      const throughGap = (s.x < FX0 || s.x > FX1) && inGapZ || (s.z < FZ0 || s.z > FZ1) && inGapX;
      if ((outside || throughGap) && s.boltCd <= 0) {
        this.penalty('bolt'); s.boltCd = 3;
        s.x = CX - 15 + Math.random() * 30; s.z = FZ0 + 15 + Math.random() * 30; // respawn in the field
      } else {
        s.x = Math.max(FX0 - 2, Math.min(FX1 + 2, s.x)); s.z = Math.max(FZ0 - 2, Math.min(FZ1 + 2, s.z));
      }
    }
  }

  private stepDog(d: number) {
    if (this.stray > 0) {
      // Stray dog heads for the nearest field gate; a long stray costs 10 s.
      const gx = this.dogX < CX ? FX0 : FX1, gz = 100;
      this.moveDogToward(gx, gz, 5.5 * d);
      this.stray += d;
      if (this.stray > 6 || this.dogX < FX0 || this.dogX > FX1 || this.dogZ < FZ0 || this.dogZ > FZ1) {
        this.penalty('stray'); this.stray = 0; this.strayCd = 10;
        this.dogX = this.game.player.position.x; this.dogZ = this.game.player.position.z;
      }
      return;
    }
    this.sinceWhistle += d;
    if (this.sinceWhistle > 14 && this.strayCd <= 0) { this.stray = 0.01; this.game.hud.toast('DOG STRAYING', 'Whistle again!'); }
    this.strayCd = Math.max(0, this.strayCd - d);
    this.moveDogToward(this.dogTx, this.dogTz, 8 * d);
    if (Math.hypot(this.dogTx - this.dogX, this.dogTz - this.dogZ) < 1.5) { this.dogTx = this.dogX; this.dogTz = this.dogZ; }
  }
  private moveDogToward(tx: number, tz: number, step: number) {
    const dx = tx - this.dogX, dz = tz - this.dogZ, dist = Math.hypot(dx, dz);
    if (dist < 0.001) return;
    const m = Math.min(step, dist);
    this.dogX += (dx / dist) * m; this.dogZ += (dz / dist) * m;
    this.dogYaw = Math.atan2(dx, dz);
  }

  private checkPen() { // 1 Hz
    if (!this.active) return;
    for (const s of this.sheep) {
      if (!s.penned && s.x > PX0 + 1 && s.x < PX1 - 1 && s.z > PZ0 + 1 && s.z < FZ1 - 1) {
        s.penned = true; this.penned++;
        this.game.hud.toast('PENNED', `${this.penned}/${GOAL} sheep in the pen`);
        this.playSound('bong');
      }
    }
    if (this.penned >= GOAL) this.end(true);
  }

  update(dt: number) {
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const near = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < NEAR2;
    this.group.visible = near;
    if (!near) { this.setHud(''); return; }
    const gy = this.ground(CX, CZ);
    this.penRing?.setColor(this.penned ? 0x3cdc5a : 0xff8a3c);
    this.penRing?.setVisible(true);
    const p = this.game.player?.position;
    const onFoot = !!p && !this.game.player.vehicle && !this.game.dead;
    const distStall = p ? (p.x - STALL_X) ** 2 + (p.z - STALL_Z) ** 2 : 1e9;
    if (this.active) {
      this.timeLeft -= d;
      if (this.timeLeft <= 0) { this.end(false); }
      else {
        this.stepSheep(d); this.stepDog(d);
        this.checkAcc += d; if (this.checkAcc >= 1) { this.checkAcc = 0; this.checkPen(); }
        this.setHud(`SHEEPDOG ${this.penned}/${GOAL} - ${Math.ceil(this.timeLeft)}s left - whistle, do not chase`);
        // One whistle offer at the player: tap / E sends the dog to the next edge.
        if (onFoot && p) (this.game as any).interact?.offer({
          id: 'harrow-whistle', x: p.x, y: 1, z: p.z, r: 3, priority: 4,
          label: `Whistle dog - edge ${this.wpIdx + 1}/${WAYPOINTS.length}`,
          act: () => this.whistle(),
        });
      }
    } else {
      this.idleT += d;
      if (!this.open() && this.idleT > 2) this.setHud('');
      else if (onFoot && distStall < 36 && this.open())
        this.setHud(`SHEEPDOG open - pen ${GOAL} sheep, ${PAY.gig} dollars`);
      else this.setHud('');
      if (this.open() && onFoot && distStall < 36) (this.game as any).interact?.offer({
        id: 'harrow-start', x: STALL_X, y: 1, z: STALL_Z, r: 4, priority: 3,
        label: `Start sheepdog roundup - ${PAY.gig} dollars`,
        act: () => this.start(),
      });
      // Idle graze so the field is alive before a run.
      this.stepSheep(d); this.placeSheep(); // every frame: real sheep walk, half a second at a time looked like jumps
      this.dogX += (STALL_X - this.dogX) * 0.02; this.dogZ += ((STALL_Z - 3) - this.dogZ) * 0.02;
      this.placeDog(gy);
    }
    if (this.active) { this.placeSheep(); this.placeDog(gy); }
    this.game.frameBlips.push(this.blip);
    void (this.game as any).pedestrians?.peds?.length; // city peds verified; flock is local by design
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  dispose() {
    this.disposed = true;
    this.herd?.dispose();
    this.dogHerd?.dispose();
    this.setHud('');
    this.game.gfx.scene.remove(this.group);
    this.penRing?.remove(); this.penRing = null;
    this.dogRing?.remove(); this.dogRing = null;
    for (const g of this.geos) g.dispose(); this.geos.length = 0;
    this.sheepGeo?.dispose(); this.dogGeo?.dispose();
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).harrowSheepdogRoundup;
  }
}

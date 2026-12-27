import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { PAY } from './Bank';

const CX = 233, CZ = 175, PZ = 175; // 13 m west of the x=246 road, 11 m south of the z=164 road: plaza on the sidewalk
const NEAR = 300;
const DURATION = 240;
const OPEN_HOUR = 12, CLOSE_HOUR = 18;
const MIN_LEN = 8, MAX_LEN = 42;
const CUT_DELAY = 2.2; // seconds a crossing must hold before a rival cuts you
const COLORS = [0xffd23f, 0xff5533, 0x2fd8ff, 0x7dff5a];

interface Kite {
  group: THREE.Group;
  sail: THREE.Mesh;
  line: THREE.Line;
  linePos: Float32Array;
  mat: THREE.MeshStandardMaterial;
  lineMat: THREE.LineBasicMaterial;
  geo: THREE.BufferGeometry;
  handX: number; handZ: number;
  kx: number; ky: number; kz: number;
  len: number;
  alive: boolean;
  fallT: number; // >0 falling, -1 landed/hidden
  seed: number;
  dir: number; speed: number; turnT: number;
  crossing: boolean; crossT: number;
  model: CharacterModel | null;
}

function sailGeo(): THREE.BufferGeometry {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute([
    0, 1.5, 0, 1.15, 0, 0, 0, 0, 0.18, // top-right-centre
    1.15, 0, 0, 0, -1.5, 0, 0, 0, 0.18, // right-bottom-centre
    0, -1.5, 0, -1.15, 0, 0, 0, 0, 0.18, // bottom-left-centre
    -1.15, 0, 0, 0, 1.5, 0, 0, 0, 0.18, // left-top-centre
  ], 3));
  g.computeVertexNormals();
  return g;
}

function segCross(ax: number, az: number, bx: number, bz: number, cx: number, cz: number, dx: number, dz: number): boolean {
  const o = (x1: number, z1: number, x2: number, z2: number, x3: number, z3: number) => (x2 - x1) * (z3 - z1) - (z2 - z1) * (x3 - x1);
  const d1 = o(cx, cz, dx, dz, ax, az), d2 = o(cx, cz, dx, dz, bx, bz);
  const d3 = o(ax, az, bx, bz, cx, cz), d4 = o(ax, az, bx, bz, dx, dz);
  return ((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0));
}

export class KiteFight implements System {
  static anchor = { x: CX, z: CZ, r: 140 };
  private group = new THREE.Group();
  private run = new THREE.Group();
  private kites: Kite[] = [];
  private wheels: THREE.InstancedMesh | null = null;
  private wheelData: { x: number; y: number; z: number; yaw: number; ang: number; speed: number; wings: number }[] = [];
  private wheelGeo: THREE.BufferGeometry | null = null;
  private wheelMat: THREE.Material | null = null;
  private giant: THREE.Mesh | null = null;
  private wheelCursor = 0;
  private ring!: InstHandle;
  private restRing!: InstHandle;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: PZ, color: '#ffd23f', size: 9 };
  private active = false;
  private timeLeft = 0;
  private cuts = 0;
  private disposed = false;
  private windAcc = 0;
  private windX = 2; private windZ = 1; private windSpeed = 3.6;
  private windAng = 0.6;
  private respawnT = 0;

  constructor(private game: Game) {
    (game as any).kiteFight = this;
    this.group.name = 'kite-fight';
    this.run.name = 'kite-run';
    this.run.visible = false;
    this.group.add(this.run);
    this.game.gfx.scene.add(this.group);
    this.build();
    for (let i = 0; i < 4; i++) this.kites.push(this.makeKite(COLORS[i], i));
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
  }

  private build() {
    // At rest: only a cyan KITE neon sign and one 2.5 m ring at (233, 175).
    // Stall, wind wheels and giant wheel are run-only (this.run).
    props.add(this.group, 'neon', { x: CX, y: 3.4, z: PZ, text: 'KITE', color: 0x35e0ff });
    this.restRing = inst.add('ring', { x: CX, y: 0.05, z: PZ, scale: 2.5, color: 0x35e0ff, owner: this.group });
    props.add(this.run, 'stall', { x: CX - 8, z: PZ + 1, rotY: 0.15, text: 'KITE FIGHT', color: 0xb98a3a });
    this.ring = inst.add('ring', { x: CX, y: 0.05, z: PZ, scale: 26, color: 0xffd23f, owner: this.run, visible: false });
    this.buildWheels();
  }
  private wheelGeometry(): THREE.BufferGeometry {
    const paint = (g: THREE.BufferGeometry) => {
      const n = g.getAttribute('position').count, a = new Float32Array(n * 3);
      for (let i = 0; i < n; i++) { a[i * 3] = 1; a[i * 3 + 1] = 1; a[i * 3 + 2] = 1; }
      g.setAttribute('color', new THREE.BufferAttribute(a, 3));
      const nn = g.index ? g.toNonIndexed() : g; nn.deleteAttribute('uv'); return nn;
    };
    const parts: THREE.BufferGeometry[] = [];
    const hub = new THREE.CylinderGeometry(0.09, 0.09, 0.1, 8); hub.rotateX(Math.PI / 2); parts.push(paint(hub));
    for (let i = 0; i < 4; i++) {
      const a = (i * Math.PI) / 2;
      const blade = new THREE.PlaneGeometry(0.18, 0.42);
      blade.rotateY(a); blade.translate(Math.sin(a) * 0.32, Math.cos(a) * 0.32, 0.02);
      parts.push(paint(blade));
    }
    return mergeGeometries(parts, false)!;
  }
  private buildWheels() {
    const boxes: [number, number, number][] = [[221.5, 177.6, 3.4], [225.5, 177.6, 3.4], [229.5, 177.6, 3.4]];
    const parts: THREE.BufferGeometry[] = [];
    const tint = (g: THREE.BufferGeometry, hex: number) => {
      const n = g.getAttribute('position').count, c = new THREE.Color(hex), a = new Float32Array(n * 3);
      for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
      g.setAttribute('color', new THREE.BufferAttribute(a, 3));
      const nn = g.index ? g.toNonIndexed() : g; nn.deleteAttribute('uv'); return nn;
    };
    for (const [bx, bz, len] of boxes) {
      const box = new THREE.BoxGeometry(len, 0.55, 0.8); box.translate(bx, 0.28, bz);
      parts.push(tint(box, 0x6b4a33));
      const soil = new THREE.BoxGeometry(len - 0.2, 0.06, 0.6); soil.translate(bx, 0.58, bz);
      parts.push(tint(soil, 0x3b2a1c));
    }
    const geo = mergeGeometries(parts, false);
    if (geo) {
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85 }));
      mesh.castShadow = false; mesh.receiveShadow = true; mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.run.add(mesh);
    }
    this.wheelGeo = this.wheelGeometry();
    this.wheelMat = mats.std({ vertexColors: true, roughness: 0.6, side: THREE.DoubleSide });
    const w = new THREE.InstancedMesh(this.wheelGeo, this.wheelMat, 26);
    w.castShadow = false; w.frustumCulled = false;
    const m = new THREE.Matrix4(), q = new THREE.Quaternion(), e = new THREE.Euler(), v = new THREE.Vector3(), s = new THREE.Vector3();
    const cols = [0xefe4cc, 0xe8c8a0, 0xd9705a, 0xb8523a, 0x8d3a2e];
    const sticks: THREE.BufferGeometry[] = [];
    let wi = 0;
    for (const [bx] of boxes) for (let k = 0; k < 9; k++) {
      const x = bx - 1.4 + k * 0.35, stickH = 0.8 + ((wi * 53) % 14) / 10;
      const stick = new THREE.CylinderGeometry(0.02, 0.03, stickH, 5); stick.translate(x, 0.55 + stickH / 2, 177.6);
      sticks.push(tint(stick, 0x8a6a40));
      const d = { x, y: 0.55 + stickH, z: 177.6, yaw: wi % 2 ? 0.15 : -0.1, ang: wi * 0.7, speed: 1.2 + (wi % 5) * 0.35, wings: wi % 3 ? 4 : 6 };
      this.wheelData.push(d);
      q.setFromEuler(e.set(0, d.yaw, 0)); m.compose(v.set(x, d.y, 177.6), q, s.setScalar(0.9 + (wi % 4) * 0.12));
      w.setMatrixAt(wi, m); w.setColorAt(wi, new THREE.Color(cols[wi % cols.length]));
      wi++;
    }
    const stickGeo = mergeGeometries(sticks, false);
    if (stickGeo) {
      const mesh = new THREE.Mesh(stickGeo, mats.std({ vertexColors: true, roughness: 0.85 }));
      mesh.castShadow = false; mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.run.add(mesh);
    }
    w.instanceMatrix.needsUpdate = true; if (w.instanceColor) w.instanceColor.needsUpdate = true;
    this.wheels = w; this.run.add(w);
    // giant wheel over the stall, 1.4 m wide
    const gg = this.wheelGeometry(); gg.scale(2.4, 2.4, 1);
    const gm = mats.unique({ color: 0xd9705a, roughness: 0.6, side: THREE.DoubleSide });
    this.giant = new THREE.Mesh(gg, gm); this.giant.position.set(CX - 8, 3.1, PZ + 1); this.giant.castShadow = false;
    this.run.add(this.giant);
  }
  private updateWheels(dt: number) {
    if (!this.wheels || !this.active) return;
    const m = new THREE.Matrix4(), q = new THREE.Quaternion(), e = new THREE.Euler(), v = new THREE.Vector3(), s = new THREE.Vector3();
    for (let n = 0; n < 6; n++) {
      const i = this.wheelCursor; this.wheelCursor = (this.wheelCursor + 1) % 26;
      const d = this.wheelData[i]; if (!d) continue;
      d.ang += d.speed * dt * 6;
      q.setFromEuler(e.set(0, d.yaw, d.ang)); m.compose(v.set(d.x, d.y, d.z), q, s.setScalar(0.9 + (i % 4) * 0.12));
      this.wheels.setMatrixAt(i, m);
    }
    this.wheels.instanceMatrix.needsUpdate = true;
    if (this.giant) this.giant.rotation.z -= dt * 0.6;
  }

  private makeKite(color: number, idx: number): Kite {
    const g = new THREE.Group();
    const geo = sailGeo();
    const mat = mats.unique({ color, roughness: 0.55, side: THREE.DoubleSide });
    const sail = new THREE.Mesh(geo, mat);
    sail.castShadow = false;
    g.add(sail);
    const lg = new THREE.BufferGeometry();
    const lp = new Float32Array(6);
    lg.setAttribute('position', new THREE.BufferAttribute(lp, 3));
    const lineMat = new THREE.LineBasicMaterial({ color: 0xf5f5f5, transparent: true, opacity: 0.9 });
    const line = new THREE.Line(lg, lineMat);
    line.visible = false;
    line.frustumCulled = false;
    this.game.gfx.scene.add(line);
    this.run.add(g);
    const spots: [number, number][] = [[CX - 6, PZ], [CX - 2, PZ + 4], [CX + 5, PZ - 3], [CX + 9, PZ + 3]];
    return { group: g, sail, line, linePos: lp, mat, lineMat, geo, handX: spots[idx][0], handZ: spots[idx][1], kx: spots[idx][0], ky: 14, kz: spots[idx][1], len: 20 + idx * 3, alive: true, fallT: -1, seed: idx * 1.7 + 0.5, dir: Math.random() * 6.28, speed: 1.2 + idx * 0.2, turnT: 2 + idx, crossing: false, crossT: 0, model: null };
  }

  private inHours(): boolean { const h = this.game.gfx.timeOfDay; return h >= OPEN_HOUR && h < CLOSE_HOUR; }

  private sampleWind() {
    const w = (this.game as any).weather;
    if (w && w.wind && typeof w.wind.x === 'number') {
      this.windX = w.wind.x; this.windZ = w.wind.z;
      this.windSpeed = Math.hypot(this.windX, this.windZ) || 1;
    } else {
      this.windAng += 0.05;
      this.windSpeed = 4 + Math.sin(this.game.time * 0.3) * 1.5;
      this.windX = Math.cos(this.windAng) * this.windSpeed;
      this.windZ = Math.sin(this.windAng) * this.windSpeed;
    }
  }

  start() {
    if (this.active || this.disposed) return;
    this.active = true;
    this.run.visible = true;
    this.ring.setVisible(true);
    this.timeLeft = DURATION;
    this.cuts = 0;
    this.respawnT = 0;
    for (let i = 0; i < 4; i++) {
      const k = this.kites[i];
      k.alive = true; k.fallT = -1; k.crossing = false; k.crossT = 0;
      k.len = 20 + i * 3;
      k.group.visible = true;
    }
    this.spawnRivals();
    this.game.bus.emit('mission', { kind: 'start', id: 'kite-fight', text: 'Kite fight - cut all 3 rival strings' });
    this.game.hud.toast('KITE FIGHT', 'Reel in and out - cut a string when yours crosses theirs');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 2, PZ) });
  }

  stop() { this.end(false); }

  private spawnRivals() {
    this.clearRivals();
    const spots: [number, number][] = [[CX - 12, PZ + 2], [CX + 8, PZ - 4], [CX + 14, PZ + 5]];
    for (let i = 0; i < 3; i++) {
      const k = this.kites[i + 1];
      k.handX = spots[i][0]; k.handZ = spots[i][1];
      const m = new CharacterModel(i % 2 ? MODELS.woman : MODELS.man);
      try { m.applyLook(randomLook('casual', i % 2 === 1, () => 0.2 + i * 0.31)); } catch { /* default look */ }
      m.object.position.set(k.handX, 0, k.handZ);
      m.object.rotation.y = k.dir;
      m.whenReady.then(() => { if (!this.disposed) m.play('idle', 0); }).catch(() => {});
      this.run.add(m.object);
      k.model = m;
    }
  }

  private clearRivals() {
    for (const k of this.kites) {
      if (k.model) { k.model.object.parent?.remove(k.model.object); k.model = null; }
    }
  }

  private end(won: boolean) {
    if (!this.active) return;
    this.active = false;
    this.run.visible = false;
    this.ring.setVisible(false);
    for (const k of this.kites) { k.group.visible = false; k.line.visible = false; }
    this.clearRivals();
    this.setHud('');
    for (const k of this.kites) { k.crossing = false; k.crossT = 0; }
    if (won) {
      this.game.bus.emit('mission', { kind: 'pass', id: 'kite-fight' });
      this.game.hud.toast('SKY CLEARED', `All 3 strings cut - +${PAY.gig} dollars`);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.6, position: new THREE.Vector3(CX, 2, PZ) });
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'kite-fight' });
      this.game.hud.toast('WIND WON', 'The sky keeps its strings - try again');
    }
  }

  private cutRival(idx: number) {
    const k = this.kites[idx];
    if (!this.active || !k.alive) return;
    k.alive = false; k.fallT = 1; k.crossing = false; k.crossT = 0;
    this.cuts++;
    this.game.bus.emit('cash', { amount: PAY.job, reason: 'kite string cut' });
    this.game.hud.toast(`STRING CUT ${this.cuts}/3`, `+${PAY.job} dollars - rival kite down`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_002.ogg', { volume: 0.6, position: new THREE.Vector3(k.kx, k.ky, k.kz) });
    if (k.model) { try { k.model.play('idle', 0); } catch { /* not ready */ } }
    if (this.cuts >= 3) this.end(true);
  }

  private losePlayerKite() {
    const k = this.kites[0];
    if (!this.active || !k.alive) return;
    k.alive = false; k.fallT = 1;
    this.timeLeft = Math.max(0, this.timeLeft - 10);
    this.respawnT = 3;
    this.game.hud.toast('YOUR STRING CUT!', 'Kite down - 10 seconds gone, reflying');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.55, position: new THREE.Vector3(CX, 2, PZ) });
  }

  private placeKite(k: Kite, dt: number) {
    if (!k.alive) {
      if (k.fallT > 0) {
        k.fallT -= dt;
        k.ky -= 9 * dt;
        k.group.rotation.z += dt * 4;
        if (k.ky <= 0.4) { k.ky = 0.4; k.fallT = -1; k.group.visible = false; }
        this.writeLine(k);
        return;
      }
      k.group.visible = false;
      k.line.visible = false;
      return;
    }
    k.group.visible = true;
    k.line.visible = true;
    const wx = this.windSpeed > 0.01 ? this.windX / this.windSpeed : 1;
    const wz = this.windSpeed > 0.01 ? this.windZ / this.windSpeed : 0;
    const t = this.game.time;
    const swayX = Math.sin(t * 0.9 + k.seed) * 2.2 + Math.sin(t * 0.23 + k.seed * 2) * 1.5;
    const swayZ = Math.cos(t * 0.7 + k.seed) * 2.2;
    k.kx = k.handX + wx * k.len * 0.62 + swayX;
    k.kz = k.handZ + wz * k.len * 0.62 + swayZ;
    k.ky = Math.min(30, Math.max(6, 9 + k.len * 0.32 + this.windSpeed * 0.7 + Math.sin(t * 0.8 + k.seed) * 1.3));
    k.group.position.set(k.kx, k.ky, k.kz);
    k.group.rotation.set(0.15 * Math.sin(t * 1.1 + k.seed), Math.atan2(wx, wz), 0.12 * Math.cos(t * 0.9 + k.seed));
    this.writeLine(k);
  }

  private writeLine(k: Kite) {
    k.linePos[0] = k.handX; k.linePos[1] = 1.4; k.linePos[2] = k.handZ;
    k.linePos[3] = k.kx; k.linePos[4] = k.ky; k.linePos[5] = k.kz;
    (k.line.geometry.getAttribute('position') as THREE.BufferAttribute).needsUpdate = true;
  }

  private moveRival(k: Kite, dt: number) {
    k.turnT -= dt;
    if (k.turnT <= 0) {
      k.turnT = 2 + Math.random() * 2.5;
      k.dir += (Math.random() - 0.5) * 2.2;
    }
    k.handX += Math.sin(k.dir) * k.speed * dt;
    k.handZ += Math.cos(k.dir) * k.speed * dt;
    const dx = k.handX - CX, dz = k.handZ - PZ;
    if (dx * dx + dz * dz > 26 * 26) k.dir = Math.atan2(-dx, -dz);
    if (k.handZ < 171) { k.handZ = 171; k.dir = Math.PI - k.dir; }
    if (k.handZ > PZ + 12) { k.handZ = PZ + 12; k.dir = -k.dir; }
    k.len = Math.min(MAX_LEN, Math.max(MIN_LEN, k.len + Math.sin(this.game.time * 0.4 + k.seed) * 3 * dt));
    if (k.model) {
      k.model.object.position.set(k.handX, 0, k.handZ);
      k.model.object.rotation.y = k.dir;
      try { k.model.locomote(k.alive ? k.speed : 0); k.model.update(dt); } catch { /* model loading */ }
    }
  }

  private reel(d: number) {
    const k = this.kites[0];
    if (!k.alive) return;
    k.len = Math.min(MAX_LEN, Math.max(MIN_LEN, k.len + d));
  }

  update(dt: number) {
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    if (dx * dx + dz * dz > NEAR * NEAR) { this.group.visible = false; this.setHud(''); return; }
    this.group.visible = true;
    this.updateWheels(d);

    this.windAcc += d;
    if (this.windAcc >= 1) { this.windAcc = 0; this.sampleWind(); }

    const p = this.game.player.position;
    const onFoot = !this.game.player.vehicle && this.game.dead !== true;

    if (!this.active) {
      // Kites are run-only: nothing flies while nobody plays.
      for (const k of this.kites) { k.group.visible = false; k.line.visible = false; }
      if (onFoot && (p.x - CX) ** 2 + (p.z - PZ) ** 2 < 49) {
        const inter = (this.game as any).interact;
        if (this.inHours() && inter?.offer) {
          inter.offer({ id: 'kite-fight-start', x: CX, y: 1, z: PZ, r: 7, priority: 5, label: `Start kite fight - 3 strings, +${PAY.job} each, all 3 +${PAY.gig}`, act: () => this.start() });
        } else if (inter?.offer) {
          inter.offer({ id: 'kite-fight-closed', x: CX, y: 1, z: PZ, r: 7, priority: 3, label: 'Kite fights 12:00-18:00', act: () => this.game.hud.toast('KITES RESTING', 'Fights run 12:00-18:00') });
        }
      }
      this.game.frameBlips.push(this.blip);
      this.setHud('');
      return;
    }

    // active fight
    this.timeLeft -= d;
    if (this.timeLeft <= 0) { this.end(false); this.game.hud.toast('TIME UP', `${this.cuts}/3 strings cut`); return; }
    this.game.frameBlips.push(this.blip);

    const player = this.kites[0];
    if (this.respawnT > 0) {
      this.respawnT -= d;
      if (this.respawnT <= 0 && !player.alive && player.fallT === -1) {
        player.alive = true; player.group.visible = true;
        this.game.hud.toast('BACK IN THE SKY', 'Reel up and hunt the next string');
      }
    }

    if (onFoot && player.alive) {
      if (this.game.input.down('KeyW')) this.reel(-14 * d);
      if (this.game.input.down('KeyS')) this.reel(14 * d);
    }

    // rivals wander, player hand follows the player
    for (let i = 1; i < 4; i++) {
      const k = this.kites[i];
      if (k.alive) this.moveRival(k, d);
      else if (k.model) { k.model.object.position.set(k.handX, 0, k.handZ); try { k.model.update(d); } catch { /* loading */ } }
    }
    if (onFoot) { player.handX = p.x; player.handZ = p.z; }
    else { player.handX = CX; player.handZ = PZ; }

    for (const k of this.kites) this.placeKite(k, d);

    // crossing: player string vs each live rival string
    let anyCross = false;
    for (let i = 1; i < 4; i++) {
      const k = this.kites[i];
      const cross = player.alive && k.alive && Math.abs(player.ky - k.ky) < 5 && segCross(player.handX, player.handZ, player.kx, player.kz, k.handX, k.handZ, k.kx, k.kz);
      k.crossing = cross;
      if (cross) {
        anyCross = true;
        k.crossT += d;
        if (k.crossT > CUT_DELAY) { this.losePlayerKite(); for (const o of this.kites) { o.crossing = false; o.crossT = 0; } break; }
      } else k.crossT = Math.max(0, k.crossT - d * 2);
    }

    const inter = (this.game as any).interact;
    if (onFoot && inter?.offer) {
      if (anyCross) {
        inter.offer({ id: 'kite-fight-cut', x: p.x, y: 1, z: p.z, r: 8, priority: 9, label: 'CUT THE STRING!', act: () => {
          for (let i = 1; i < 4; i++) if (this.kites[i].crossing) { this.cutRival(i); break; }
        } });
      }
      inter.offer({ id: 'kite-fight-reel-in', x: p.x, y: 1, z: p.z, r: 6, priority: 4, label: `Reel in (${Math.round(player.len)} m)`, act: () => this.reel(-6) });
      inter.offer({ id: 'kite-fight-reel-out', x: p.x, y: 1, z: p.z, r: 6, priority: 3, label: `Reel out (${Math.round(player.len)} m)`, act: () => this.reel(6) });
      inter.offer({ id: 'kite-fight-quit', x: p.x, y: 1, z: p.z, r: 6, priority: 2, label: 'End fight', act: () => this.end(false) });
    }

    this.setHud(`KITE FIGHT ${this.cuts}/3 - ${Math.ceil(this.timeLeft)}s - wind ${Math.round(this.windSpeed)} m/s - ${anyCross ? 'CUT NOW!' : 'string ' + Math.round(player.len) + ' m'}`);
  }

  busy(): boolean { return this.active; }

  debug() {
    return { active: this.active, visible: this.group.visible, cuts: this.cuts, timeLeft: Math.round(this.timeLeft), wind: Math.round(this.windSpeed * 10) / 10, kites: this.kites.length };
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.run.visible = false;
    this.ring.setVisible(false);
    for (const k of this.kites) { k.group.visible = false; k.line.visible = false; }
    this.clearRivals();
    for (const k of this.kites) {
      this.game.gfx.scene.remove(k.line);
      k.geo.dispose(); k.mat.dispose(); k.lineMat.dispose();
    }
    this.wheels?.dispose(); this.wheelGeo?.dispose();
    if (this.giant) { this.giant.geometry.dispose(); (this.giant.material as THREE.Material).dispose(); }
    this.game.gfx.scene.remove(this.group);
    this.ring?.remove();
    this.restRing?.remove();
    this.hud?.remove();
    delete (this.game as any).kiteFight;
  }
}

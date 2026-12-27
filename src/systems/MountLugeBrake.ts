import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';

// S3646 - Mount Luge rebuild: the melt patch is the brake. A sled only
// holds while it runs over a melt patch, so you brake on the patch, not on
// the ice. Brake on the patch = clean brake; brake on bare ice (or skate
// past it) = rock hit, 10 seconds lost. 6 clean patch brakes pays PAY.job.
// Timber start hut, sled rack and lettered LUGE sign at the top of the
// steep forest slope; melt patches and hut lamps pulse on one material.
const CX = -910, CZ = -1476;
const PAD = { x: -898, z: -1476 }; // stall, 12 m off the ridge track
const NEAR = 600;
const RUN_TIME = 240;
const MELT_TIME = 90, MELT_NEED = 6, MELT_WIN = 5;
const HUT = { x: CX - 8, z: CZ + 1 }; // timber start hut, south of the track start
const PENALTY = 10;
// Course waypoints, downhill to the north (-z). Gates sit on waypoints 1..4.
const WAY: { x: number; z: number }[] = [
  { x: -910, z: -1476 }, { x: -888, z: -1518 }, { x: -938, z: -1558 },
  { x: -888, z: -1602 }, { x: -944, z: -1648 }, { x: -908, z: -1692 },
];
const _m = new THREE.Matrix4();
const _c = new THREE.Color();
const _v = new THREE.Vector3();

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count;
  const col = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = col.r; a[i * 3 + 1] = col.g; a[i * 3 + 2] = col.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
const part = (g: THREE.BufferGeometry, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0, hex = 0xffffff) => {
  g.rotateX(rx); g.rotateY(ry); g.rotateZ(rz); g.translate(x, y, z);
  if (g.index) g = g.toNonIndexed(); g.deleteAttribute('uv');
  return tint(g, hex);
};
const box = (w: number, h: number, d: number, x: number, y: number, z: number, hex: number, ry = 0) =>
  part(new THREE.BoxGeometry(w, h, d), x, y, z, 0, ry, 0, hex);

export class MountLugeBrake implements System {
  static anchor = { x: CX, z: CZ, r: 150 };
  private group = new THREE.Group();
  private luge = new THREE.Group();
  private parked = new THREE.Group();
  private gates!: InstBatch;
  private finishRing!: InstHandle;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: PAD.x, z: PAD.z, color: '#35e0ff', size: 8 };
  private running = false;
  private mode: 'gates' | 'melt' = 'gates';
  private disposed = false;
  private meltMat!: THREE.MeshStandardMaterial;
  private meltMesh!: THREE.Mesh;
  private meltS = 22; private meltArmed = true; private meltCd = 0;
  private brakes = 0; private rocks = 0; private meltShown = false;
  private base = 69.1;
  private s = 0; private totalLen = 1;
  private segLens: number[] = [];
  private gateS: number[] = []; // distance along course for gates 1..4
  private gateChecked: boolean[] = [false, false, false, false];
  private gateState: string[] = ['', '', '', ''];
  private speed = 0; private offset = 0; private yaw = 0;
  private left = RUN_TIME; private cleared = 0; private wide = 0; private locks = 0;
  private checkT = 0; private brakeTap = 0; private lockCd = 0;

  constructor(private game: Game) {
    (game as any).mountLugeBrake = this;
    this.group.name = 'mount-luge-brake';
    this.base = this.ground(CX, CZ);
    this.segLens = [];
    this.totalLen = 0;
    for (let i = 1; i < WAY.length; i++) {
      const len = Math.hypot(WAY[i].x - WAY[i - 1].x, WAY[i].z - WAY[i - 1].z);
      this.segLens.push(len); this.totalLen += len;
    }
    this.gateS = [this.segLens[0], this.segLens[0] + this.segLens[1],
      this.segLens[0] + this.segLens[1] + this.segLens[2], this.segLens[0] + this.segLens[1] + this.segLens[2] + this.segLens[3]];
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    this.buildLuge();
    this.buildSite();
    this.buildMelt();
    this.buildRibbon();
    this.buildGates();
    this.game.gfx.scene.add(this.group);
    this.game.gfx.scene.add(this.luge);
    this.game.gfx.scene.add(this.parked);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
  }

  busy(): boolean { return this.running; }

  debug() {
    return {
      active: this.running, mode: this.mode, visible: this.group.visible,
      gates: this.cleared, wide: this.wide, locks: this.locks,
      brakes: this.brakes, rocks: this.rocks, meltS: +this.meltS.toFixed(1),
      meltArmed: this.meltArmed, meltShown: this.meltShown,
      timeLeft: Math.max(0, Math.round(this.left)), speed: +this.speed.toFixed(1),
      offset: +this.offset.toFixed(2), wet: +this.wet().toFixed(2), x: CX, z: CZ,
    };
  }

  private ground(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* fallback */ }
    return this.base;
  }
  private wet(): number {
    const w: any = (this.game as any).weather;
    if (!w) return 0;
    if (w.cur && typeof w.cur.rain === 'number') return Math.max(0, Math.min(1, w.cur.rain));
    return w.name === 'rain' || w.name === 'storm' ? 0.8 : 0;
  }
  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private buildLuge() {
    const parts: THREE.BufferGeometry[] = [
      box(0.55, 0.14, 2.3, 0, 0.18, 0, 0xd8322a),                    // hull
      box(0.6, 0.12, 0.5, 0, 0.3, 0.9, 0xffd23f),                   // nose plate
      box(0.14, 0.28, 0.9, -0.3, 0.34, -0.5, 0x2a2f36),            // foot rails
      box(0.14, 0.28, 0.9, 0.3, 0.34, -0.5, 0x2a2f36),
      box(0.5, 0.1, 0.3, 0, 0.32, -1.05, 0x9aa0a8),                 // tail
      box(0.08, 0.34, 0.08, -0.24, 0.32, 0.55, 0x333333),          // runners
      box(0.08, 0.34, 0.08, 0.24, 0.32, 0.55, 0x333333),
      box(0.08, 0.34, 0.08, -0.24, 0.32, -0.55, 0x333333),
      box(0.08, 0.34, 0.08, 0.24, 0.32, -0.55, 0x333333),
    ];
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    const sledMat = mats.std({ vertexColors: true, roughness: 0.8 });
    const mesh = new THREE.Mesh(geo, sledMat);
    mesh.castShadow = false;
    this.luge.add(mesh);
    this.luge.visible = false;
    const parkedMesh = new THREE.Mesh(geo, sledMat);
    parkedMesh.castShadow = false;
    this.parked.add(parkedMesh);
    this.parked.position.set(PAD.x - 3, this.ground(PAD.x - 3, PAD.z) + 0.1, PAD.z + 2);
    this.parked.rotation.y = -0.35;
  }

  private buildMelt() {
    // One unique emissive material drives every melt patch and both hut lamps.
    this.meltMat = mats.unique({ color: 0x7fdcff, emissive: 0x35c8ff, emissiveIntensity: 1.2, roughness: 0.3, metalness: 0.1 });
    const geo = new THREE.CircleGeometry(2.6, 20); geo.rotateX(-Math.PI / 2);
    this.meltMesh = new THREE.Mesh(geo, this.meltMat);
    this.meltMesh.castShadow = false; this.meltMesh.receiveShadow = false;
    this.group.add(this.meltMesh);
    // Two still melt pools down the ribbon, same glow, no gameplay effect.
    for (const s of [70, 140]) {
      const p = this.posAt(s);
      const pool = new THREE.Mesh(geo, this.meltMat);
      pool.scale.set(0.7, 1, 0.7);
      pool.position.set(p.x, this.ground(p.x, p.z) + 0.12, p.z);
      pool.castShadow = false; pool.receiveShadow = false;
      this.group.add(pool);
    }
    const hy = this.ground(HUT.x, HUT.z);
    for (const dx of [-3.6, 3.6]) {
      const lamp = new THREE.Mesh(new THREE.SphereGeometry(0.3, 10, 8), this.meltMat);
      lamp.position.set(HUT.x + dx, hy + 3.2, HUT.z + 2.5);
      lamp.castShadow = false;
      this.group.add(lamp);
    }
    this.placeMelt(this.meltS);
  }

  private buildRibbon() {
    const parts: THREE.BufferGeometry[] = [];
    for (let i = 1; i < WAY.length; i++) {
      const a = WAY[i - 1], b = WAY[i], len = this.segLens[i - 1];
      const yaw = Math.atan2(b.x - a.x, b.z - a.z), chunks = Math.max(1, Math.ceil(len / 6));
      for (let c = 0; c < chunks; c++) {
        const t0 = c / chunks, t1 = (c + 1) / chunks, mx = a.x + (b.x - a.x) * (t0 + t1) / 2, mz = a.z + (b.z - a.z) * (t0 + t1) / 2;
        parts.push(box(2.6, 0.1, len / chunks + 0.4, mx, this.ground(mx, mz) + 0.06, mz, 0xf4f8ff, yaw));
      }
    }
    const geo = mergeGeometries(parts, false); parts.forEach((g) => g.dispose());
    if (!geo) return;
    const ribbon = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.55 }));
    ribbon.receiveShadow = true; ribbon.castShadow = false;
    this.group.add(ribbon);
  }

  private buildSite() {
    const hy = this.ground(HUT.x, HUT.z);
    const wood = 0x8a5a34, darkWood = 0x5c3d22, rust = 0xa64a28, trim = 0xd9b078, sledRed = 0xd8322a;
    const parts: THREE.BufferGeometry[] = [
      box(7.8, 0.25, 5.2, HUT.x, hy + 0.12, HUT.z, 0x6b7280),                       // stone base
      box(7, 2.6, 0.3, HUT.x, hy + 1.55, HUT.z - 2.3, wood),                         // back wall
      box(0.3, 2.6, 4.4, HUT.x - 3.35, hy + 1.55, HUT.z, wood),                      // side walls
      box(0.3, 2.6, 4.4, HUT.x + 3.35, hy + 1.55, HUT.z, wood),
      box(2.1, 2.6, 0.3, HUT.x - 2.45, hy + 1.55, HUT.z + 2.3, wood),               // front walls, door gap
      box(2.1, 2.6, 0.3, HUT.x + 2.45, hy + 1.55, HUT.z + 2.3, wood),
      box(7, 0.6, 0.3, HUT.x, hy + 2.55, HUT.z + 2.3, darkWood),                    // lintel
      box(7.1, 0.18, 0.1, HUT.x, hy + 1.15, HUT.z + 2.5, trim),                     // trim strips
      box(7.1, 0.18, 0.1, HUT.x, hy + 2.05, HUT.z + 2.5, trim),
      box(0.4, 3.4, 0.4, HUT.x - 3.6, hy + 1.7, HUT.z + 2.5, darkWood),             // corner posts
      box(0.4, 3.4, 0.4, HUT.x + 3.6, hy + 1.7, HUT.z + 2.5, darkWood),
      box(0.4, 3.4, 0.4, HUT.x - 3.6, hy + 1.7, HUT.z - 2.5, darkWood),
      box(0.4, 3.4, 0.4, HUT.x + 3.6, hy + 1.7, HUT.z - 2.5, darkWood),
      part(new THREE.BoxGeometry(8.4, 0.18, 3.6), HUT.x, hy + 3.55, HUT.z + 1.15, -0.42, 0, 0, rust), // rust roof
      part(new THREE.BoxGeometry(8.4, 0.18, 3.6), HUT.x, hy + 3.55, HUT.z - 1.15, 0.42, 0, 0, rust),
      box(8.6, 0.25, 0.4, HUT.x, hy + 3.95, HUT.z, darkWood),                        // ridge beam
      box(2.4, 1, 0.6, HUT.x, hy + 0.62, HUT.z + 1.4, darkWood),                    // counter
      box(0.3, 1.5, 0.3, HUT.x - 2.6, hy + 0.75, HUT.z + 3.1, darkWood),            // sled rack uprights
      box(0.3, 1.5, 0.3, HUT.x + 2.6, hy + 0.75, HUT.z + 3.1, darkWood),
      box(5.6, 0.12, 0.3, HUT.x, hy + 1.1, HUT.z + 3.1, trim),                      // rack rails
      box(5.6, 0.12, 0.3, HUT.x, hy + 0.6, HUT.z + 3.1, trim),
    ];
    for (let i = -1; i <= 1; i++) parts.push(box(0.55, 0.12, 2.3, HUT.x + i * 1.6, hy + 0.85, HUT.z + 3.1, sledRed)); // racked sleds
    // start slab merged onto the slope
    const sy = this.ground(WAY[0].x, WAY[0].z);
    parts.push(box(5, 0.22, 3.4, WAY[0].x, sy + 0.1, WAY[0].z, 0x9aa0a8));
    parts.push(box(5.3, 0.1, 0.35, WAY[0].x, sy + 0.26, WAY[0].z - 1.6, 0x35e0ff));
    parts.push(box(5.3, 0.1, 0.35, WAY[0].x, sy + 0.26, WAY[0].z + 1.6, 0xffd23f));
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    const hut = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.8 }));
    hut.receiveShadow = true; hut.castShadow = false;
    this.group.add(hut);
    // Six PropKit props only: sign, lamp, stall, desk, barrel, cones.
    props.add(this.group, 'sign', { x: HUT.x, y: hy, z: HUT.z + 4.4, text: 'LUGE', color: 0x35e0ff });
    props.add(this.group, 'lamp', { x: HUT.x + 5.5, y: this.ground(HUT.x + 5.5, HUT.z + 2), z: HUT.z + 2, color: 0xffd9a0 });
    props.add(this.group, 'stall', { x: PAD.x, y: this.ground(PAD.x, PAD.z), z: PAD.z, text: 'MELT BRAKE', color: 0x35e0ff });
    props.add(this.group, 'desk', { x: PAD.x + 3.5, y: this.ground(PAD.x + 3.5, PAD.z + 3), z: PAD.z + 3, rotY: -0.4, text: 'TICKETS' });
    props.add(this.group, 'barrels', { x: PAD.x - 3.5, y: this.ground(PAD.x - 3.5, PAD.z + 1.5), z: PAD.z + 1.5, color: 0xb04a2a });
    props.add(this.group, 'cones', { x: CX + 3.5, y: this.ground(CX + 3.5, CZ + 4.5), z: CZ + 4.5, rotY: 0.3 });
  }

  private buildGates() {
    this.gates = inst.batch('hoop', 4, { owner: this.group, base: new THREE.Matrix4().makeScale(4.2, 4.2, 4.2) });
    for (let i = 0; i < 4; i++) {
      const a = WAY[i], b = WAY[i + 1];
      const yaw = Math.atan2(b.x - a.x, b.z - a.z);
      _m.makeRotationY(yaw);
      _m.setPosition(a.x, this.ground(a.x, a.z) + 3.2, a.z);
      this.gates.setMatrixAt(i, _m);
      this.gates.setColorAt(i, _c.setHex(0x35e0ff));
    }
    const f = WAY[WAY.length - 1];
    this.finishRing = inst.add('ring', { x: f.x, y: this.ground(f.x, f.z) + 0.15, z: f.z, scale: 4, color: 0xffd23f, owner: this.group });
  }

  private posAt(s: number, off = 0) {
    let rem = Math.max(0, Math.min(this.totalLen, s)), seg = 0;
    while (seg < this.segLens.length - 1 && rem > this.segLens[seg]) { rem -= this.segLens[seg]; seg++; }
    const a = WAY[seg], b = WAY[seg + 1];
    const t = this.segLens[seg] > 0 ? Math.max(0, Math.min(1, rem / this.segLens[seg])) : 0;
    const dx = b.x - a.x, dz = b.z - a.z, len = Math.hypot(dx, dz) || 1;
    return { x: a.x + dx * t + (-dz / len) * off, z: a.z + dz * t + (dx / len) * off, yaw: Math.atan2(dx, dz) };
  }

  private placeMelt(s: number) {
    const p = this.posAt(s);
    this.meltMesh.position.set(p.x, this.ground(p.x, p.z) + 0.16, p.z);
    this.meltMesh.rotation.y = p.yaw;
    const k = 1 + Math.sin(this.game.time * 3) * 0.08;
    this.meltMesh.scale.set(k, 1, k);
    this.meltShown = true;
  }

  // Position on the polyline at distance s, plus lateral offset.
  private placeOnCourse() {
    let rem = this.s, seg = 0;
    while (seg < this.segLens.length - 1 && rem > this.segLens[seg]) { rem -= this.segLens[seg]; seg++; }
    const a = WAY[seg], b = WAY[seg + 1];
    const t = this.segLens[seg] > 0 ? Math.max(0, Math.min(1, rem / this.segLens[seg])) : 0;
    const dx = b.x - a.x, dz = b.z - a.z, len = Math.hypot(dx, dz) || 1;
    const nx = -dz / len, nz = dx / len; // left normal
    const x = a.x + dx * t + nx * this.offset;
    const z = a.z + dz * t + nz * this.offset;
    return { x, z, yaw: Math.atan2(dx, dz), seg };
  }

  // Turn at the next unchecked gate: angle and outward side.
  private nextTurn(): { turn: number; outward: number; dist: number } {
    for (let i = 0; i < 4; i++) {
      if (this.gateChecked[i]) continue;
      const a = WAY[i], b = WAY[i + 1], c = WAY[i + 2];
      const d1x = b.x - a.x, d1z = b.z - a.z, d2x = c.x - b.x, d2z = c.z - b.z;
      const cross = d1x * d2z - d1z * d2x;
      const dot = d1x * d2x + d1z * d2z;
      const turn = Math.atan2(Math.abs(cross), dot); // 0 straight .. ~pi/2 sharp
      return { turn, outward: cross > 0 ? -1 : 1, dist: this.gateS[i] - this.s };
    }
    return { turn: 0, outward: 1, dist: 999 };
  }

  startMelt() {
    if (this.disposed || this.running) return;
    const p = this.game.player;
    if (!p || p.vehicle || this.game.dead) return;
    if (!charge(this.game, PAY.petty, 'mount luge melt brake')) { this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars to ride the melt`); return; }
    this.running = true; this.mode = 'melt';
    this.s = 0; this.speed = 6; this.offset = 0; this.left = MELT_TIME;
    this.brakes = 0; this.rocks = 0; this.meltS = 24; this.meltArmed = true; this.meltCd = 0;
    this.brakeTap = 0; this.lockCd = 0; this.checkT = 0;
    p.frozen = true; p.velocity.set(0, 0, 0);
    this.parked.visible = false; this.luge.visible = true;
    this.placeMelt(this.meltS);
    this.game.bus.emit('mission', { kind: 'start', id: 'mount-luge-melt', text: 'Brake only on the melt patch' });
    this.game.hud.toast('MELT BRAKE', `Brake on the glowing melt patch - ${MELT_NEED} clean brakes pays ${PAY.job} dollars`);
  }

  private respawnMelt() {
    this.meltS = Math.min(this.totalLen - 6, this.s + 28 + Math.random() * 18);
    this.meltArmed = true; this.placeMelt(this.meltS);
  }

  start() {
    if (this.disposed || this.running) return;
    const p = this.game.player;
    if (!p || p.vehicle || this.game.dead) return;
    this.running = true; this.mode = 'gates';
    this.s = 0; this.speed = 6; this.offset = 0; this.left = RUN_TIME;
    this.cleared = 0; this.wide = 0; this.locks = 0;
    this.gateChecked = [false, false, false, false];
    this.gateState = ['', '', '', ''];
    this.checkT = 0; this.brakeTap = 0; this.lockCd = 0;
    p.frozen = true; p.velocity.set(0, 0, 0);
    this.parked.visible = false;
    this.luge.visible = true;
    for (let i = 0; i < 4; i++) this.gates.setColorAt(i, _c.setHex(0x35e0ff));
    this.game.bus.emit('mission', { kind: 'start', id: 'mount-luge-brake', text: 'Clear 4 gates - brake only to catch the turn' });
    this.game.hud.toast('MOUNT LUGE', 'Brake only to catch the turn - never to stop');
  }

  stop() {
    if (!this.running) { this.setHud(''); return; }
    this.running = false; this.mode = 'gates'; this.meltArmed = true;
    this.meltS = 24; this.placeMelt(this.meltS);
    this.luge.visible = false;
    this.parked.visible = true;
    this.setHud('');
    const p = this.game.player;
    if (p) {
      p.frozen = false; p.velocity.set(0, 0, 0);
      p.teleport(_v.set(PAD.x, this.ground(PAD.x, PAD.z) + 0.1, PAD.z));
      p.facing = -0.35;
    }
  }

  private end(ok: boolean, big: string, small: string, pay: number) {
    const wasRunning = this.running, id = this.mode === 'melt' ? 'mount-luge-melt' : 'mount-luge-brake';
    this.stop();
    if (!wasRunning) return;
    this.game.bus.emit('mission', { kind: ok ? 'pass' : 'fail', id });
    if (pay > 0) this.game.bus.emit('cash', { amount: pay, reason: 'mount luge brake' });
    this.game.hud.toast(big, small + (pay > 0 ? ` +${pay} dollars` : ''));
  }

  private checkGates() {
    // 10 Hz only while a run is live (called from update with checkT).
    for (let i = 0; i < 4; i++) {
      if (this.gateChecked[i] || this.s < this.gateS[i]) continue;
      this.gateChecked[i] = true;
      const a = Math.abs(this.offset);
      if (a <= 3.2) {
        this.gateState[i] = 'clean'; this.cleared++;
        this.gates.setColorAt(i, _c.setHex(0x3cdc5a));
        this.game.hud.toast(`GATE ${i + 1} CLEAR`, 'Line held - keep the speed');
        (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.4, position: new THREE.Vector3(WAY[i + 1].x, this.ground(WAY[i + 1].x, WAY[i + 1].z) + 1, WAY[i + 1].z) });
      } else if (a <= 4.2) {
        this.gateState[i] = 'wide'; this.cleared++; this.wide++;
        this.left = Math.max(0, this.left - PENALTY);
        this.gates.setColorAt(i, _c.setHex(0xffc833));
        this.game.hud.toast(`GATE ${i + 1} WIDE`, `Ran wide - ${PENALTY} seconds lost`);
      } else {
        this.gateState[i] = 'miss';
        this.left = Math.max(0, this.left - PENALTY);
        this.gates.setColorAt(i, _c.setHex(0xff4433));
        this.game.hud.toast(`GATE ${i + 1} MISSED`, `Off the line - ${PENALTY} seconds lost`);
      }
    }
  }

  private stepRun(d: number) {
    const wet = this.wet();
    this.left -= d;
    if (this.left <= 0) { this.end(false, 'OUT OF TIME', 'The slope waited - run it again', 0); return; }
    const input = this.game.input;
    const brake = !!(input?.down('Space') || input?.down('KeyS') || input?.down('ArrowDown'));
    if (this.brakeTap > 0) this.brakeTap -= d;
    const braking = brake || this.brakeTap > 0;
    // Speed: gravity on the slope, drag, brake. Rain weakens brakes (lock sooner).
    // On a melt patch the brake bites; on bare ice the sled skates on.
    const onPatch = this.mode === 'melt' && this.meltArmed && Math.abs(this.s - this.meltS) <= MELT_WIN;
    if (braking) this.speed -= (onPatch ? 16 - wet * 4 : this.mode === 'melt' ? 4 : 13 - wet * 4) * d;
    else this.speed += (4.5 - this.speed * 0.07) * d;
    this.speed = Math.max(0, Math.min(wet > 0.3 ? 22 : 26, this.speed));
    // Brake lock: still holding at walking pace - wheels locked, time lost.
    this.lockCd -= d;
    if (this.mode === 'gates' && braking && this.speed < 3.5 && this.lockCd <= 0) {
      this.lockCd = 3; this.locks++;
      this.left = Math.max(0, this.left - PENALTY);
      this.game.hud.toast('BRAKE LOCK', `${PENALTY} seconds lost - release to roll`);
    }
    if (this.mode === 'melt') {
      if (this.meltCd > 0) this.meltCd -= d;
      if (braking && this.meltArmed) {
        if (Math.abs(this.s - this.meltS) <= MELT_WIN) {
          this.brakes++; this.speed = Math.max(4, this.speed * 0.35);
          this.game.hud.toast(`MELT BRAKE ${this.brakes}/${MELT_NEED}`, 'Clean brake - the rock softened under you');
          const mp0 = this.posAt(this.s);
          (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.45, position: _v.set(mp0.x, this.ground(mp0.x, mp0.z) + 1, mp0.z) });
          this.meltArmed = false;
          if (this.brakes >= MELT_NEED) { this.end(true, 'MELT BRAKE BANKED', `${MELT_NEED} clean brakes with ${Math.ceil(this.left)} seconds spare`, PAY.job); return; }
          this.respawnMelt();
        } else if (this.meltCd <= 0) {
          this.meltCd = 2.5; this.rocks++; this.left = Math.max(0, this.left - PENALTY);
          this.game.hud.toast('ROCK HIT', `Braked off the melt - ${PENALTY} seconds lost`);
        }
      }
      if (this.meltArmed && this.s > this.meltS + MELT_WIN) {
        this.meltArmed = false; this.rocks++; this.left = Math.max(0, this.left - PENALTY);
        this.game.hud.toast('SKATED PAST THE MELT', `No brake on the patch - ${PENALTY} seconds lost`);
        if (this.left <= 0) { this.end(false, 'OUT OF TIME', 'The melt froze - run it again', 0); return; }
        this.respawnMelt();
      }
      this.s += this.speed * d;
      const mp = this.posAt(this.s, 0);
      this.yaw = mp.yaw;
      this.luge.position.set(mp.x, this.ground(mp.x, mp.z) + 0.15, mp.z);
      this.luge.rotation.set(0, this.yaw, 0);
      const mp2 = this.game.player;
      if (mp2) { mp2.teleport(_v.set(mp.x, this.ground(mp.x, mp.z) + 0.1, mp.z)); mp2.facing = this.yaw; }
      if (this.s >= this.totalLen) this.end(false, 'RUN OVER', `Only ${this.brakes} of ${MELT_NEED} clean brakes`, 0);
      return;
    }
    // Line: too fast for the next turn pushes you wide; braking pulls you back
    // to the centre but bleeds speed. Straight sections settle the line.
    const nt = this.nextTurn();
    if (nt.dist < 55) {
      const vIdeal = Math.max(12, 23 - nt.turn * 11) * (1 - wet * 0.12);
      const push = nt.outward * (this.speed - vIdeal) * 0.22 * (1 + wet * 0.5);
      this.offset += (braking ? push * 0.35 : push) * d;
      if (braking) this.offset *= Math.exp(-1.4 * d);
    } else {
      this.offset *= Math.exp(-0.35 * d);
    }
    this.offset = Math.max(-6.5, Math.min(6.5, this.offset));
    this.s += this.speed * d;
    const pos = this.placeOnCourse();
    this.yaw = pos.yaw;
    this.luge.position.set(pos.x, this.ground(pos.x, pos.z) + 0.15, pos.z);
    this.luge.rotation.set(0, this.yaw, this.offset * 0.03);
    const p = this.game.player;
    if (p) { p.teleport(_v.set(pos.x, this.ground(pos.x, pos.z) + 0.1, pos.z)); p.facing = this.yaw; }
    if (this.s >= this.totalLen) {
      if (this.cleared >= 4) this.end(true, 'ALL FOUR GATES', `Finished with ${Math.ceil(this.left)} seconds spare`, PAY.gig);
      else this.end(false, 'RUN OVER', `Only ${this.cleared} of 4 gates cleared`, 0);
    }
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (near && this.meltMat) {
      // Melt patch + start lamp pulse together on the one unique material.
      const dMelt = this.running && this.mode === 'melt' ? Math.max(0, 1 - Math.abs(this.s - this.meltS) / 20) : 0;
      this.meltMat.emissiveIntensity = 0.9 + Math.sin(this.game.time * 3) * 0.5 + dMelt * 1.2 + this.wet() * 0.4;
      if (!this.running) this.placeMelt(this.meltS);
    }
    if (!near && !this.running) return;
    if (this.running) {
      this.checkT += dt;
      if (this.checkT >= 0.1) { this.checkT = 0; if (this.mode === 'gates') this.checkGates(); }
      this.stepRun(Math.min(dt, 0.05));
      if (this.mode === 'melt') {
        this.setHud(`MELT ${this.brakes}/${MELT_NEED} brakes - ${Math.ceil(this.left)}s left - brake on the glow`);
      } else {
        const nt = this.nextTurn();
        const hint = nt.dist < 45 && nt.dist > 4 ? ' - brake to catch the turn' : '';
        this.setHud(`LUGE ${this.cleared}/4 gates - ${Math.ceil(this.left)}s left${hint}`);
      }
      // Phone brake tap: offer follows the luge, the player rides with it.
      const lp = this.luge.position;
      (this.game as any).interact?.offer({
        id: 'luge-brake', x: lp.x, y: lp.y, z: lp.z, r: 40, priority: 4, label: 'BRAKE',
        act: () => { this.brakeTap = 0.7; },
      });
      this.game.frameBlips.push(this.blip);
      return;
    }
    const p = this.game.player;
    if (p && !p.vehicle && !this.game.dead) {
      if ((p.position.x - CX) ** 2 + (p.position.z - CZ) ** 2 < 49) {
        (this.game as any).interact?.offer({
          id: 'mount-luge-melt', x: CX, y: this.ground(CX, CZ) + 1, z: CZ, r: 7, priority: 4,
          label: `Melt Brake descent - ${PAY.petty} dollars entry, ${MELT_NEED} clean brakes pays ${PAY.job} dollars`,
          act: () => this.startMelt(),
        });
      }
      if ((p.position.x - PAD.x) ** 2 + (p.position.z - PAD.z) ** 2 < 36) {
        (this.game as any).interact?.offer({
          id: 'mount-luge-brake', x: PAD.x, y: this.ground(PAD.x, PAD.z) + 1, z: PAD.z, r: 4, priority: 3,
          label: `Hire a sled - 4 gates pays ${PAY.gig} dollars`,
          act: () => this.start(),
        });
        (this.game as any).interact?.offer({
          id: 'mount-luge-summit', x: PAD.x + 3, y: this.ground(PAD.x + 3, PAD.z) + 1, z: PAD.z + 3, r: 4, priority: 2,
          label: 'Summit lookout - climb to the start gantry',
          act: () => { p.teleport(_v.set(CX, this.ground(CX, CZ) + 0.1, CZ + 4)); p.facing = Math.PI; this.game.hud.toast('SUMMIT', 'The melt patch glows ahead - brake on it'); },
        });
      }
      this.setHud('');
    } else this.setHud('');
    if (near) this.game.frameBlips.push(this.blip);
  }

  dispose() {
    this.disposed = true;
    this.running = false;
    const p = this.game.player;
    if (p) { p.frozen = false; p.velocity.set(0, 0, 0); }
    this.game.gfx.scene.remove(this.group);
    this.game.gfx.scene.remove(this.luge);
    this.game.gfx.scene.remove(this.parked);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.luge.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.parked.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.meltMat?.dispose();
    this.gates?.dispose();
    this.finishRing?.remove();
    this.hud?.remove();
    this.hud = null;
    delete (this.game as any).mountLugeBrake;
  }
}

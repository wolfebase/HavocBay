/**
 * S55 / S3707 — Lantern Night. 19:00–23:30 paper sky lanterns rise from six
 * launch pads across the districts on a slow wind, plus a sparkle pool for
 * launch bursts and the player's own golden lantern trail. Press E at a pad
 * for 5 dollars to release a personal lantern that climbs for 60 s.
 * Batches: one InstancedMesh for the sky lanterns, one InstancedMesh per
 * material for the pads (lit standing parts + unlit glow), one Points pool:
 * 4 draws total, no colliders, no per-frame allocation. Standing pad matrices
 * are written once at build; update() returns on its first line when the
 * camera is over 300 m from every pad, and visibility / buffer flags are
 * written only when they change.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { mats } from '../render/Mats';

const START_H = 19, END_H = 23.5;
const N = 240, SPARK_N = 600;
const COST = 5, PLAYER_LIFE = 60, RISE = 2.3;
const FAR = 300, FAR2 = FAR * FAR;
const PADS: [number, number][] = [
  [-41, -41], [41, 41], [260, -57], [-140, 260], [205, 369], [-287, 41],
];
const WISHES = [
  'A brighter street for everyone below.',
  'Safe roads and kinder traffic tonight.',
  'May the next job pay more than it promised.',
  'One quiet hour, no sirens, just sky.',
  'Good luck to whoever is heading home.',
  'May this city keep its neon and lose its rain.',
];
const HUES = [0xffc24d, 0xff8c4d, 0xff6b81, 0xffe27a, 0xff9a5a, 0xffd25a, 0xff7a4d, 0xffc98a];

function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count, c = new THREE.Color(hex);
  const a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
const flat = (g: THREE.BufferGeometry) => { const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n; };
function part(parts: THREE.BufferGeometry[], g: THREE.BufferGeometry, hex: number) { parts.push(tint(flat(g), hex)); }

/** Paper envelope + rims + warm core, ~origin at the flame. */
function lanternGeometry(): THREE.BufferGeometry {
  const p: THREE.BufferGeometry[] = [];
  const env = new THREE.SphereGeometry(0.55, 12, 9); env.scale(1, 1.28, 1); env.translate(0, 0.95, 0);
  part(p, env, 0xffffff);
  const top = new THREE.CylinderGeometry(0.34, 0.42, 0.12, 10); top.translate(0, 1.62, 0); part(p, top, 0x9a6a34);
  const bot = new THREE.CylinderGeometry(0.42, 0.36, 0.12, 10); bot.translate(0, 0.28, 0); part(p, bot, 0x8a5a2a);
  const core = new THREE.SphereGeometry(0.24, 8, 6); core.translate(0, 0.78, 0); part(p, core, 0xfff2b0);
  const glow = new THREE.SphereGeometry(0.4, 8, 6); glow.translate(0, 0.78, 0); part(p, glow, 0xffc24d);
  return mergeGeometries(p, false)!;
}

/** One pad at the origin: deck, posts, flags and sign (lit standing parts). */
function padStandingGeometry(): THREE.BufferGeometry {
  const p: THREE.BufferGeometry[] = [];
  const deck = new THREE.CylinderGeometry(2.6, 2.8, 0.16, 18); deck.translate(0, 0.26, 0); part(p, deck, 0x4a5058);
  for (let k = 0; k < 4; k++) {
    const a = (k / 4) * Math.PI * 2 + Math.PI / 4;
    const px = Math.cos(a) * 2.2, pz = Math.sin(a) * 2.2;
    const post = new THREE.CylinderGeometry(0.07, 0.09, 2.6, 6); post.translate(px, 1.6, pz); part(p, post, 0x8a939c);
    const flag = new THREE.BoxGeometry(0.9, 0.5, 0.04); flag.translate(px + 0.5, 2.7, pz); part(p, flag, 0xff6b81);
  }
  const sign = new THREE.BoxGeometry(2.4, 0.7, 0.1); sign.translate(0, 3.1, 0); part(p, sign, 0xff8c4d);
  return mergeGeometries(p, false)!;
}

/** One pad at the origin: rim ring and post lamps (unlit glow). */
function padGlowGeometry(): THREE.BufferGeometry {
  const p: THREE.BufferGeometry[] = [];
  const rim = new THREE.TorusGeometry(2.6, 0.07, 6, 28); rim.rotateX(Math.PI / 2); rim.translate(0, 0.36, 0); part(p, rim, 0xffc24d);
  for (let k = 0; k < 4; k++) {
    const a = (k / 4) * Math.PI * 2 + Math.PI / 4;
    const lamp = new THREE.SphereGeometry(0.22, 8, 6); lamp.translate(Math.cos(a) * 2.2, 2.95, Math.sin(a) * 2.2); part(p, lamp, 0xffd98a);
  }
  return mergeGeometries(p, false)!;
}

export class LanternNight implements System {
  readonly position = new THREE.Vector3(-41, 3, -41);
  private lanterns!: THREE.InstancedMesh;
  private padsStanding!: THREE.InstancedMesh;
  private padsGlow!: THREE.InstancedMesh;
  private points!: THREE.Points;
  private sparkMat!: THREE.PointsMaterial;
  private sPos: Float32Array; private sCol = new Float32Array(SPARK_N * 3);
  private sVel = new Float32Array(SPARK_N * 3); private sLife = new Float32Array(SPARK_N);
  private sMax = new Float32Array(SPARK_N); private sFree = new Int32Array(SPARK_N); private sTop = SPARK_N;
  private lx = new Float32Array(N); private lz = new Float32Array(N); private ly = new Float32Array(N);
  private lage = new Float32Array(N); private llife = new Float32Array(N);
  private lpad = new Int32Array(N); private lseed = new Float32Array(N);
  private wind = 0.6; private hint: HTMLDivElement;
  private hintText = ''; private hintOp = '0';
  private playerOn = false; private playerAge = 0; private px = 0; private pz = 0; private trailT = 0;
  private rising = 0; private announced = false; private active = false;
  private disposed = false;
  private dummy = new THREE.Object3D(); private tmp = new THREE.Color();

  constructor(private game: Game) {
    (game as any).lanternNight = this;
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffe9c8;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    const rng = mulberry32(55155);
    this.lanterns = new THREE.InstancedMesh(lanternGeometry(), mats.basic({ vertexColors: true }), N);
    this.lanterns.name = 'lantern-night'; this.lanterns.frustumCulled = false; this.lanterns.visible = false;
    this.lanterns.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    for (let i = 0; i < N; i++) {
      this.resetLantern(i, rng, rng() * 70); // staggered start: sky already full at 19:00
      this.tmp.setHex(HUES[i % HUES.length]); this.lanterns.setColorAt(i, this.tmp);
    }
    if (this.lanterns.instanceColor) this.lanterns.instanceColor.needsUpdate = true;
    game.gfx.scene.add(this.lanterns);
    this.padsStanding = this.makePadBatch(padStandingGeometry(), mats.std({ vertexColors: true, roughness: 0.7, metalness: 0.2 }), 'lantern-night-pads');
    this.padsGlow = this.makePadBatch(padGlowGeometry(), mats.basic({ vertexColors: true }), 'lantern-night-pad-glow');
    this.sPos = new Float32Array(SPARK_N * 3);
    for (let i = 0; i < SPARK_N; i++) { this.sFree[i] = SPARK_N - 1 - i; this.sPos[i * 3 + 1] = -999; }
    const sg = new THREE.BufferGeometry();
    sg.setAttribute('position', new THREE.BufferAttribute(this.sPos, 3).setUsage(THREE.DynamicDrawUsage));
    sg.setAttribute('color', new THREE.BufferAttribute(this.sCol, 3).setUsage(THREE.DynamicDrawUsage));
    this.sparkMat = new THREE.PointsMaterial({ size: 5, vertexColors: true, transparent: true, opacity: 0.95, depthWrite: false, blending: THREE.AdditiveBlending, sizeAttenuation: true });
    this.points = new THREE.Points(sg, this.sparkMat);
    this.points.name = 'lantern-night-sparkles'; this.points.frustumCulled = false; this.points.visible = false;
    game.gfx.scene.add(this.points);
  }

  /** One pad geometry, one InstancedMesh for all six pads; matrices written once here, never in update(). */
  private makePadBatch(geo: THREE.BufferGeometry, material: THREE.Material, name: string): THREE.InstancedMesh {
    const mesh = new THREE.InstancedMesh(geo, material, PADS.length);
    mesh.name = name; mesh.frustumCulled = false; mesh.visible = false; mesh.castShadow = false;
    for (let k = 0; k < PADS.length; k++) {
      this.dummy.position.set(PADS[k][0], 0, PADS[k][1]);
      this.dummy.rotation.set(0, 0, 0);
      this.dummy.scale.set(1, 1, 1);
      this.dummy.updateMatrix();
      mesh.setMatrixAt(k, this.dummy.matrix);
    }
    mesh.instanceMatrix.needsUpdate = true;
    this.game.gfx.scene.add(mesh);
    return mesh;
  }

  private setVis(obj: THREE.Object3D, v: boolean) { if (obj.visible !== v) obj.visible = v; }
  private setHint(text: string, op: string) {
    if (text !== this.hintText) { this.hintText = text; this.hint.textContent = text; }
    if (op !== this.hintOp) { this.hintOp = op; this.hint.style.opacity = op; }
  }

  debug() {
    return {
      active: this.active, visible: this.lanterns.visible, lanterns: this.rising, pads: PADS.length,
      playerLantern: this.playerOn, playerAge: +this.playerAge.toFixed(1), sparkles: SPARK_N - this.sTop,
      tod: +this.game.gfx.timeOfDay.toFixed(2),
    };
  }

  private resetLantern(i: number, rng: () => number, age: number) {
    this.lpad[i] = (rng() * PADS.length) | 0;
    this.lx[i] = PADS[this.lpad[i]][0] + (rng() - 0.5) * 2; this.lz[i] = PADS[this.lpad[i]][1] + (rng() - 0.5) * 2;
    this.llife[i] = 45 + rng() * 30; this.lage[i] = age; this.lseed[i] = rng() * Math.PI * 2;
    this.ly[i] = 1 + this.lage[i] * RISE;
  }
  private alloc(): number { return this.sTop > 0 ? this.sFree[--this.sTop] : -1; }
  private burst(x: number, y: number, z: number, n: number, col: [number, number, number], speed: number, life: number) {
    for (let k = 0; k < n; k++) {
      const i = this.alloc(); if (i < 0) return;
      const a = Math.random() * Math.PI * 2, r = Math.random() * speed;
      this.sPos[i * 3] = x; this.sPos[i * 3 + 1] = y; this.sPos[i * 3 + 2] = z;
      this.sVel[i * 3] = Math.cos(a) * r; this.sVel[i * 3 + 1] = speed * (0.4 + Math.random()); this.sVel[i * 3 + 2] = Math.sin(a) * r;
      this.sLife[i] = this.sMax[i] = life * (0.6 + Math.random() * 0.7);
      this.sCol[i * 3] = col[0]; this.sCol[i * 3 + 1] = col[1]; this.sCol[i * 3 + 2] = col[2];
    }
  }
  private place(i: number, x: number, y: number, z: number, sway: number, s: number, t: number) {
    this.dummy.position.set(x + Math.sin(t * 0.6 + this.lseed[i]) * sway, y, z + Math.cos(t * 0.5 + this.lseed[i]) * sway);
    this.dummy.rotation.set(Math.sin(t * 0.8 + this.lseed[i]) * 0.08, this.lseed[i], Math.cos(t * 0.7 + this.lseed[i]) * 0.08);
    this.dummy.scale.setScalar(s * (0.92 + 0.08 * Math.sin(t * 3 + this.lseed[i] * 3)));
    this.dummy.updateMatrix(); this.lanterns.setMatrixAt(i, this.dummy.matrix);
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    let far = true;
    for (let k = 0; k < PADS.length; k++) { const dx = cam.x - PADS[k][0], dz = cam.z - PADS[k][1]; if (dx * dx + dz * dz <= FAR2) { far = false; break; } }
    if (far) return;
    if (this.disposed || dt <= 0) return;
    const g = this.game, tod = g.gfx.timeOfDay, p = g.player.position, t = g.time;
    this.active = tod >= START_H && tod < END_H;
    if (!this.active) {
      this.setVis(this.lanterns, false); this.setVis(this.padsStanding, false); this.setVis(this.padsGlow, false);
      this.playerOn = false; this.rising = 0; this.announced = false; this.setHint(this.hintText, '0');
      this.updateSparkles(dt);
      return;
    }
    this.wind += dt * 0.03; const wx = Math.sin(this.wind) * 1.4, wz = Math.cos(this.wind * 0.7) * 1.1;
    this.setVis(this.lanterns, true); this.setVis(this.padsStanding, true); this.setVis(this.padsGlow, true);
    if (!this.announced) {
      this.announced = true;
      g.bus.emit('toast', { big: 'LANTERN NIGHT', small: 'Sky lanterns are rising — release one at a gold pad for 5 dollars' });
    }
    // player lantern (slot 0) outlives the ambient cycle
    if (this.playerOn) {
      this.playerAge += dt;
      this.ly[0] = 1.2 + this.playerAge * (RISE * 1.15);
      this.lx[0] += wx * dt * 1.4; this.lz[0] += wz * dt * 1.4;
      this.place(0, this.lx[0], this.ly[0], this.lz[0], 1.2, 1.45, t);
      this.trailT -= dt;
      if (this.trailT <= 0) {
        this.trailT = 0.12;
        const i = this.alloc();
        if (i >= 0) {
          this.sPos[i * 3] = this.lx[0]; this.sPos[i * 3 + 1] = this.ly[0] - 0.3; this.sPos[i * 3 + 2] = this.lz[0];
          this.sVel[i * 3] = (Math.random() - 0.5) * 0.6; this.sVel[i * 3 + 1] = -0.4; this.sVel[i * 3 + 2] = (Math.random() - 0.5) * 0.6;
          this.sLife[i] = this.sMax[i] = 2.2; this.sCol[i * 3] = 1; this.sCol[i * 3 + 1] = 0.8; this.sCol[i * 3 + 2] = 0.3;
        }
      }
      if (this.playerAge >= PLAYER_LIFE) { this.playerOn = false; this.resetLantern(0, Math.random, 0); }
    }
    this.rising = this.playerOn ? 1 : 0;
    let placed = false;
    for (let i = this.playerOn ? 1 : 0; i < N; i++) {
      this.lage[i] += dt;
      if (this.lage[i] >= this.llife[i]) { this.resetLantern(i, Math.random, 0); }
      this.ly[i] = 1 + this.lage[i] * RISE;
      const drift = Math.min(1, this.lage[i] / 8);
      this.lx[i] += wx * drift * dt; this.lz[i] += wz * drift * dt;
      this.place(i, this.lx[i], this.ly[i], this.lz[i], 0.7 + this.lage[i] * 0.02, 1, t);
      placed = true;
      this.rising++;
      if (Math.random() < dt * 0.25) this.burst(this.lx[i], this.ly[i] - 0.2, this.lz[i], 1, [1, 0.78, 0.3], 0.4, 1.4);
    }
    if (placed) this.lanterns.instanceMatrix.needsUpdate = true;
    this.updateSparkles(dt);
    // nearest pad: hint, blip, boarding
    let near = -1, nd = 4.5;
    for (let k = 0; k < PADS.length; k++) {
      const d = Math.hypot(p.x - PADS[k][0], p.z - PADS[k][1]);
      if (d < nd) { nd = d; near = k; }
    }
    if (near >= 0) {
      this.setHint(this.playerOn ? 'Your lantern is climbing — watch the sky' : `E — Release a sky lantern · ${COST} dollars`, '1');
      g.frameBlips.push({ x: PADS[near][0], z: PADS[near][1], color: '#ffc24d', size: 3 });
      this.position.set(PADS[near][0], 3, PADS[near][1]);
      if (!this.playerOn && !g.player.vehicle && g.input.pressed('KeyE')) {
        if (g.player.cash < COST) g.bus.emit('toast', { big: 'LANTERN NIGHT', small: `Releasing a lantern costs ${COST} dollars` });
        else {
          g.bus.emit('cash', { amount: -COST, reason: 'sky lantern' });
          this.playerOn = true; this.playerAge = 0; this.px = PADS[near][0]; this.pz = PADS[near][1];
          this.lx[0] = this.px; this.lz[0] = this.pz; this.ly[0] = 1.2;
          this.burst(this.px, 2, this.pz, 28, [1, 0.8, 0.3], 2.2, 1.3);
          g.bus.emit('toast', { big: 'WISH RELEASED', small: WISHES[(Math.random() * WISHES.length) | 0] });
        }
      }
    } else {
      this.setHint(this.hintText, '0');
    }
  }

  private updateSparkles(dt: number) {
    let alive = 0, dirty = false;
    for (let i = 0; i < SPARK_N; i++) {
      if (this.sLife[i] <= 0) continue;
      dirty = true;
      this.sLife[i] -= dt;
      if (this.sLife[i] <= 0) { this.sPos[i * 3 + 1] = -999; if (this.sTop < SPARK_N) this.sFree[this.sTop++] = i; continue; }
      alive++;
      this.sVel[i * 3 + 1] -= 0.8 * dt;
      const drag = Math.max(0, 1 - 0.6 * dt);
      this.sVel[i * 3] *= drag; this.sVel[i * 3 + 2] *= drag;
      this.sPos[i * 3] += this.sVel[i * 3] * dt; this.sPos[i * 3 + 1] += this.sVel[i * 3 + 1] * dt; this.sPos[i * 3 + 2] += this.sVel[i * 3 + 2] * dt;
      const f = this.sLife[i] / this.sMax[i];
      this.sCol[i * 3] *= 0.98 + 0.02 * f; this.sCol[i * 3 + 1] *= 0.98 + 0.02 * f; this.sCol[i * 3 + 2] *= 0.98 + 0.02 * f;
    }
    if (dirty) {
      const geo = this.points.geometry;
      (geo.getAttribute('position') as THREE.BufferAttribute).needsUpdate = true;
      (geo.getAttribute('color') as THREE.BufferAttribute).needsUpdate = true;
    }
    this.setVis(this.points, alive > 0);
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.game.gfx.scene.remove(this.lanterns);
    this.lanterns.geometry.dispose();
    this.game.gfx.scene.remove(this.padsStanding);
    this.padsStanding.geometry.dispose();
    this.game.gfx.scene.remove(this.padsGlow);
    this.padsGlow.geometry.dispose();
    this.game.gfx.scene.remove(this.points);
    this.points.geometry.dispose();
    this.sparkMat.dispose();
    this.hint.remove();
    delete (this.game as any).lanternNight;
  }
}

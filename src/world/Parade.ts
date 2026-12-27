/**
 * S11 — Street parade. 12:00–12:40 every day ( Saturdays-every-day ), five
 * original floats crawl the avenue z=0 from x=-246 to x=246 at 2 m/s, with
 * confetti cannons, tethered balloons and a marching band in front. The whole
 * convoy is ONE merged vertex-coloured mesh (the floats keep a fixed spacing,
 * so they ride as one rigid group), plus one Points pool for confetti and one
 * InstancedMesh for balloons: 3 draws total, no colliders, no per-frame
 * allocation. The drum tempo is exposed as `game.parade.beat` (integer counter
 * advanced every 0.45 s while the parade is near the player) for the audio lane.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { crowd, type Crowd } from '../render/PeopleKit';
import { drumGeometry, gear, NOWHERE, trumpetGeometry } from '../render/FolkGear';

const START_H = 12, END_H = 12.667; // 12:00–12:40
const X0 = -246, X1 = 246, SPEED = 2, SPACING = 22;
const TRAVEL = (X1 - X0) / SPEED; // 246 s
const CYCLE = TRAVEL + 46;        // travel + intermission at the start
const OFFSET = 123;               // phase offset: at 12:00 the lead float is at x=0
const MAX_DIST = 600;
const CONF_N = 2000;
const BALLOONS = 10;
const CONFETTI_COLS: [number, number, number][] = [
  [1, 0.25, 0.35], [1, 0.75, 0.15], [0.25, 0.9, 0.35], [0.25, 0.55, 1],
  [0.85, 0.3, 1], [1, 0.95, 0.95], [0.35, 1, 0.85], [1, 0.55, 0.85],
];

function tint(geo: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex);
  const n = geo.attributes.position.count;
  const a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  geo.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return geo;
}

function part(parts: THREE.BufferGeometry[], geo: THREE.BufferGeometry, hex: number,
  x: number, y: number, z: number, rx = 0, ry = 0, rz = 0) {
  if (rx) geo.rotateX(rx);
  if (ry) geo.rotateY(ry);
  if (rz) geo.rotateZ(rz);
  geo.translate(x, y, z);
  parts.push(tint(geo, hex));
}

/** Trailer bed + wheels + pennant poles every float rides on. */
function trailer(parts: THREE.BufferGeometry[], cx: number) {
  part(parts, new THREE.BoxGeometry(10, 0.55, 4.6), 0xb8322c, cx, 1.05, 0);
  part(parts, new THREE.BoxGeometry(10.4, 0.3, 5), 0x2b2f36, cx, 0.62, 0);
  for (const wx of [-3.4, 3.4]) for (const wz of [-2.15, 2.15])
    part(parts, new THREE.CylinderGeometry(0.68, 0.68, 0.42, 14), 0x15181d, cx + wx, 0.68, wz, Math.PI / 2);
  part(parts, new THREE.CylinderGeometry(0.08, 0.08, 3.6, 6), 0xd8d8d8, cx - 4.6, 3.4, -2.2);
  part(parts, new THREE.CylinderGeometry(0.08, 0.08, 3.6, 6), 0xd8d8d8, cx - 4.6, 3.4, 2.2);
  part(parts, new THREE.BoxGeometry(1.4, 0.9, 0.08), 0xffd23e, cx - 5.3, 4.6, -2.2);
  part(parts, new THREE.BoxGeometry(1.4, 0.9, 0.08), 0x2ec4ff, cx - 5.3, 4.6, 2.2);
}

function kraken(parts: THREE.BufferGeometry[], cx: number) {
  part(parts, new THREE.SphereGeometry(2.5, 20, 14), 0x8a3fc0, cx, 4.4, 0);
  const head = parts[parts.length - 1];
  head.scale(1, 0.88, 0.95);
  for (const s of [-1, 1]) {
    part(parts, new THREE.SphereGeometry(0.46, 10, 8), 0xffffff, cx + 2.35, 5.1, s * 0.92);
    part(parts, new THREE.SphereGeometry(0.21, 8, 6), 0x111111, cx + 2.78, 5.1, s * 0.92);
    part(parts, new THREE.ConeGeometry(0.32, 1.1, 8), 0xffd23e, cx + s * 0.9, 6.9, s * 0.9);
  }
  part(parts, new THREE.BoxGeometry(1.6, 0.5, 1.6), 0x5e2490, cx + 2.5, 3.5, 0);
  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * Math.PI * 2;
    const zx = Math.cos(a) * 1.5, zz = Math.sin(a) * 1.5;
    part(parts, new THREE.CylinderGeometry(0.26, 0.38, 3.2, 8), 0x7a34b8, cx + zx * 0.6, 1.9, zz * 0.6, zz * 0.22, 0, -zx * 0.22);
    part(parts, new THREE.SphereGeometry(0.34, 8, 6), 0xff9ad5, cx + zx * 0.95, 0.55, zz * 0.95);
  }
}

function colaCan(parts: THREE.BufferGeometry[], cx: number) {
  part(parts, new THREE.CylinderGeometry(1.7, 1.7, 6.2, 20), 0xd81f2b, cx, 4.4, 0);
  part(parts, new THREE.CylinderGeometry(1.72, 1.72, 0.3, 20), 0xd8d8e0, cx, 7.6, 0);
  part(parts, new THREE.CylinderGeometry(1.72, 1.72, 0.3, 20), 0xd8d8e0, cx, 1.2, 0);
  part(parts, new THREE.CylinderGeometry(1.78, 1.78, 1.7, 20), 0xffffff, cx, 4.4, 0);
  part(parts, new THREE.CylinderGeometry(1.8, 1.8, 0.45, 20), 0xd81f2b, cx, 5.1, 0);
  part(parts, new THREE.CylinderGeometry(0.5, 0.5, 0.2, 12), 0x9aa0aa, cx, 7.82, 0);
  part(parts, new THREE.BoxGeometry(1.2, 1.0, 0.06), 0xffd23e, cx - 0.4, 4.4, 1.8);
}

function rocket(parts: THREE.BufferGeometry[], cx: number) {
  part(parts, new THREE.CylinderGeometry(1.35, 1.35, 4.6, 18), 0xf2f2f4, cx, 4.1, 0);
  part(parts, new THREE.CylinderGeometry(1.36, 1.36, 1.1, 18), 0xd81f2b, cx, 2.9, 0);
  part(parts, new THREE.ConeGeometry(1.35, 1.9, 18), 0xd81f2b, cx, 7.4, 0);
  part(parts, new THREE.SphereGeometry(0.55, 12, 9), 0x59c2ff, cx, 5.6, 1.28);
  part(parts, new THREE.CylinderGeometry(0.9, 1.35, 0.7, 18), 0x8a8f99, cx, 1.55, 0);
  for (let i = 0; i < 4; i++) {
    const a = (i / 4) * Math.PI * 2 + Math.PI / 4;
    part(parts, new THREE.BoxGeometry(1.6, 1.5, 0.18), 0xd81f2b, cx + Math.cos(a) * 1.5, 2.0, Math.sin(a) * 1.5, 0, 0, a);
  }
  part(parts, new THREE.ConeGeometry(0.7, 1.7, 12), 0xff8c1a, cx, 0.75, 0, Math.PI);
  part(parts, new THREE.ConeGeometry(0.4, 1.0, 12), 0xffe27a, cx, 0.7, 0, Math.PI);
}

function cake(parts: THREE.BufferGeometry[], cx: number) {
  part(parts, new THREE.CylinderGeometry(2.7, 2.7, 1.1, 20), 0xd8649c, cx, 1.9, 0);
  part(parts, new THREE.TorusGeometry(2.7, 0.22, 8, 24), 0xfff2f8, cx, 2.45, 0, Math.PI / 2);
  part(parts, new THREE.CylinderGeometry(2.1, 2.1, 1.1, 20), 0xffffff, cx, 3.05, 0);
  part(parts, new THREE.TorusGeometry(2.1, 0.2, 8, 24), 0xffd23e, cx, 3.6, 0, Math.PI / 2);
  part(parts, new THREE.CylinderGeometry(1.55, 1.55, 1.1, 20), 0x6b3a1e, cx, 4.2, 0);
  part(parts, new THREE.TorusGeometry(1.55, 0.18, 8, 24), 0xfff2f8, cx, 4.75, 0, Math.PI / 2);
  for (let i = 0; i < 5; i++) {
    const a = (i / 5) * Math.PI * 2;
    part(parts, new THREE.CylinderGeometry(0.09, 0.09, 1.1, 6), 0x2ec4ff, cx + Math.cos(a) * 1.05, 5.3, Math.sin(a) * 1.05);
    part(parts, new THREE.SphereGeometry(0.17, 8, 6), 0xffb02e, cx + Math.cos(a) * 1.05, 5.95, Math.sin(a) * 1.05);
  }
  part(parts, new THREE.SphereGeometry(0.28, 10, 8), 0xd81f2b, cx, 5.15, 0);
}

function discoBall(parts: THREE.BufferGeometry[], cx: number) {
  part(parts, new THREE.CylinderGeometry(1.5, 1.8, 1.2, 16), 0x2ec4ff, cx, 1.9, 0);
  part(parts, new THREE.CylinderGeometry(0.16, 0.16, 3.1, 8), 0x8a8f99, cx, 3.9, 0);
  part(parts, new THREE.SphereGeometry(2.3, 20, 14), 0xd8dce2, cx, 6.6, 0);
  const cols = [0xff4d6d, 0xffd23e, 0x2ec4ff, 0x35e08a, 0xb45cff, 0xff8c1a];
  for (let i = 0; i < 14; i++) {
    const th = Math.acos(1 - (2 * (i + 0.5)) / 14), ph = i * 2.399;
    part(parts, new THREE.SphereGeometry(0.34, 8, 6), cols[i % cols.length],
      cx + Math.sin(th) * Math.cos(ph) * 2.32, 6.6 + Math.cos(th) * 2.32, Math.sin(th) * Math.sin(ph) * 2.32);
  }
}

function figure(parts: THREE.BufferGeometry[], x: number, z: number, shirt: number, drum: boolean) {
  for (const s of [-1, 1]) part(parts, new THREE.BoxGeometry(0.3, 0.95, 0.3), 0x23262e, x, 0.48, z + s * 0.2);
  part(parts, new THREE.BoxGeometry(0.58, 0.9, 0.68), shirt, x, 1.4, z);
  part(parts, new THREE.SphereGeometry(0.32, 10, 8), 0xe8b88a, x, 2.15, z);
  part(parts, new THREE.CylinderGeometry(0.4, 0.4, 0.16, 10), 0xffd23e, x, 2.48, z);
  if (drum) part(parts, new THREE.CylinderGeometry(0.42, 0.42, 0.34, 12), 0xffffff, x + 0.55, 1.35, z, 0, 0, Math.PI / 2);
  else part(parts, new THREE.CylinderGeometry(0.07, 0.07, 0.9, 6), 0xd8b13a, x + 0.5, 1.5, z, 0, 0, Math.PI / 2);
}

export class Parade implements System {
  beat = 0;
  readonly position = new THREE.Vector3();
  private group = new THREE.Group();
  private floatMat: THREE.MeshStandardMaterial;
  private boxBand: THREE.Mesh; private band: Crowd; private drums: THREE.InstancedMesh; private horns: THREE.InstancedMesh; // real musicians, see docs/COOKBOOK.md R25
  private balloonMesh: THREE.InstancedMesh;
  private balloonMat: THREE.MeshStandardMaterial;
  private points: THREE.Points;
  private cGeo: THREE.BufferGeometry;
  private cPos: Float32Array;
  private cCol = new Float32Array(CONF_N * 3);
  private cDat = new Float32Array(CONF_N * 3); // life fraction, size, seed
  private cVel = new Float32Array(CONF_N * 3);
  private cLife = new Float32Array(CONF_N);
  private cMaxLife = new Float32Array(CONF_N);
  private cFree = new Int32Array(CONF_N);
  private cTop = CONF_N;
  private cAlive = 0;
  private mat4 = new THREE.Matrix4();
  private posTmp = new THREE.Vector3();
  private quat = new THREE.Quaternion();
  private scl = new THREE.Vector3();
  private tmpColor = new THREE.Color();
  private active = false;
  private announced = false;
  private forced = false;
  private forceStart = 0;
  private headX = X0;
  private phase = 0;
  private cannonT = 1.2;
  private cannonFloat = 0;
  private beatT = 0;
  private confettiBursts = 0;

  constructor(private game: Game) {
    (game as any).parade = this;
    for (let i = 0; i < CONF_N; i++) this.cFree[i] = CONF_N - 1 - i;
    const parts: THREE.BufferGeometry[] = [];
    const builders = [kraken, colaCan, rocket, cake, discoBall];
    builders.forEach((fn, i) => { const cx = -i * SPACING; trailer(parts, cx); fn(parts, cx); });
    // Marching band, ahead of the lead float (drums + trumpets, fixed spacing).
    const shirts = [0xd81f2b, 0x2ec4ff, 0xffd23e, 0x35e08a, 0xb45cff, 0xff8c1a, 0xf2f2f4, 0x2b6fd8];
    const boxes: THREE.BufferGeometry[] = [];
    for (let i = 0; i < 8; i++) figure(boxes, 9 + (i % 4) * 3, (Math.floor(i / 4) ? 2.2 : -2.2), shirts[i], i % 2 === 0);
    const merged = mergeGeometries(parts, false)!;
    this.floatMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.6, metalness: 0.15, transparent: true });
    const floatMesh = new THREE.Mesh(merged, this.floatMat);
    floatMesh.name = 'parade-floats';
    floatMesh.castShadow = true;
    floatMesh.frustumCulled = false;
    this.group.add(floatMesh);
    this.boxBand = new THREE.Mesh(mergeGeometries(boxes, false)!, this.floatMat); this.boxBand.name = 'parade-band'; this.boxBand.castShadow = true; this.boxBand.frustumCulled = false; this.group.add(this.boxBand);
    this.band = crowd('casual', 8, { owner: this.group, act: (i) => i % 2 ? 'horn' : 'drum', look: () => ({ bag: null, top: 0xf4f0e6, jacket: 0xb8202c, bottom: 0x1c2440, legs: 'long', sleeves: 'long', dress: false, shoes: 0x14141a, hat: 'cap', hatColor: 0xffd23e, tie: null }) });
    this.drums = gear(drumGeometry(), 4, this.group, 'parade-drums', (i) => shirts[i * 2]); this.horns = gear(trumpetGeometry(), 4, this.group, 'parade-horns');
    this.band.after = () => { // the group only moves, it never turns
      const g = this.group.position;
      for (let i = 0; i < 8; i++) { const ok = this.band.hand(i, this.mat4), e = this.mat4.elements; e[12] -= g.x; e[13] -= g.y; e[14] -= g.z; (i % 2 ? this.horns : this.drums).setMatrixAt(i >> 1, ok ? this.mat4 : NOWHERE); }
      this.drums.instanceMatrix.needsUpdate = this.horns.instanceMatrix.needsUpdate = true;
    };

    const balGeo = new THREE.SphereGeometry(1, 14, 10);
    this.balloonMat = new THREE.MeshStandardMaterial({ roughness: 0.5, metalness: 0.05, transparent: true });
    this.balloonMesh = new THREE.InstancedMesh(balGeo, this.balloonMat, BALLOONS);
    this.balloonMesh.name = 'parade-balloons';
    this.balloonMesh.frustumCulled = false;
    this.balloonMesh.visible = false;
    for (let i = 0; i < BALLOONS; i++) {
      this.tmpColor.setHSL((i * 0.6180339887 + 0.1) % 1, 0.85, 0.6);
      this.balloonMesh.setColorAt(i, this.tmpColor);
    }
    if (this.balloonMesh.instanceColor) this.balloonMesh.instanceColor.needsUpdate = true;
    this.group.add(this.balloonMesh);
    this.group.visible = false;
    game.gfx.scene.add(this.group);

    this.cPos = new Float32Array(CONF_N * 3);
    for (let i = 0; i < CONF_N; i++) this.cPos[i * 3 + 1] = -999;
    this.cGeo = new THREE.BufferGeometry();
    this.cGeo.setAttribute('position', new THREE.BufferAttribute(this.cPos, 3).setUsage(THREE.DynamicDrawUsage));
    this.cGeo.setAttribute('aCol', new THREE.BufferAttribute(this.cCol, 3).setUsage(THREE.DynamicDrawUsage));
    this.cGeo.setAttribute('aDat', new THREE.BufferAttribute(this.cDat, 3).setUsage(THREE.DynamicDrawUsage));
    const cMat = new THREE.ShaderMaterial({
      uniforms: { uTime: { value: 0 }, uPR: { value: 1 } },
      vertexShader: /* glsl */ `
        attribute vec3 aCol; attribute vec3 aDat;
        uniform float uTime, uPR;
        varying vec3 vCol; varying float vLife; varying float vSeed;
        void main() {
          vCol = aCol; vLife = aDat.x; vSeed = aDat.z;
          vec4 mv = modelViewMatrix * vec4(position, 1.0);
          gl_Position = projectionMatrix * mv;
          float flutter = 0.75 + 0.25 * sin(uTime * 7.0 + vSeed * 20.0);
          gl_PointSize = clamp(aDat.y * uPR * 60.0 / max(1.0, -mv.z) * flutter, 1.0, 22.0);
        }`,
      fragmentShader: /* glsl */ `
        varying vec3 vCol; varying float vLife; varying float vSeed;
        void main() {
          if (vLife < 0.03) discard;
          float d = length(gl_PointCoord - 0.5) * 2.0;
          float a = smoothstep(1.0, 0.2, d) * min(1.0, vLife * 4.0);
          gl_FragColor = vec4(vCol * (0.8 + 0.5 * vLife) * a, a);
        }`,
      transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, fog: false,
    });
    this.points = new THREE.Points(this.cGeo, cMat);
    this.points.name = 'parade-confetti';
    this.points.frustumCulled = false;
    this.points.renderOrder = 9;
    this.points.visible = false;
    game.gfx.scene.add(this.points);
  }

  /** Cheat / showreel call: run a parade for five game-minutes regardless of the clock. */
  start() {
    this.forced = true;
    this.forceStart = this.game.time;
    this.announced = false;
  }

  debug() {
    const p = this.game.player.position;
    return {
      active: this.active, forced: this.forced, headX: +this.headX.toFixed(1), phase: +this.phase.toFixed(1),
      floats: 5, balloons: BALLOONS, draws: 3, beat: this.beat, confetti: this.cAlive,
      bursts: this.confettiBursts, tod: +this.game.gfx.timeOfDay.toFixed(3),
      playerDist: +Math.hypot(p.x - this.headX, p.z).toFixed(1), visible: this.group.visible,
    };
  }

  private alloc(): number { return this.cTop > 0 ? this.cFree[--this.cTop] : -1; }
  private kill(i: number) {
    this.cLife[i] = 0;
    this.cPos[i * 3 + 1] = -999;
    this.cDat[i * 3] = 0;
    if (this.cTop < CONF_N) this.cFree[this.cTop++] = i;
  }

  private fireCannon() {
    const fi = this.cannonFloat % 5;
    this.cannonFloat++;
    const x = this.headX - fi * SPACING + 2, y = 4.2, z = 0;
    for (let k = 0; k < 36; k++) {
      const i = this.alloc();
      if (i < 0) return;
      const c = CONFETTI_COLS[(Math.random() * CONFETTI_COLS.length) | 0];
      this.cPos[i * 3] = x; this.cPos[i * 3 + 1] = y; this.cPos[i * 3 + 2] = z + (Math.random() - 0.5) * 3;
      this.cVel[i * 3] = 4 + Math.random() * 6;
      this.cVel[i * 3 + 1] = 6 + Math.random() * 5.5;
      this.cVel[i * 3 + 2] = (Math.random() - 0.5) * 9;
      this.cLife[i] = this.cMaxLife[i] = 2.4 + Math.random() * 1.6;
      this.cCol[i * 3] = c[0]; this.cCol[i * 3 + 1] = c[1]; this.cCol[i * 3 + 2] = c[2];
      this.cDat[i * 3] = 1; this.cDat[i * 3 + 1] = 1.4 + Math.random() * 1.2; this.cDat[i * 3 + 2] = Math.random();
    }
    this.confettiBursts++;
    if (this.cAlive < CONF_N) this.cAlive = Math.min(CONF_N, this.cAlive + 36);
  }

  update(dt: number) {
    if (dt <= 0) return;
    const g = this.game, tod = g.gfx.timeOfDay, p = g.player.position;
    let phase: number | null = null;
    if (this.forced) {
      const el = g.time - this.forceStart;
      if (el > CYCLE + 30) this.forced = false;
      else phase = el % CYCLE;
    }
    if (phase === null) {
      if (tod >= START_H && tod < END_H) phase = ((tod - START_H) * 3600 + OFFSET) % CYCLE;
    }
    if (phase === null || phase >= TRAVEL) {
      this.active = false;
      if (!this.forced) this.announced = false;
      this.group.visible = false;
      this.points.visible = this.cAlive > 0;
    } else {
      this.phase = phase;
      this.headX = X0 + phase * SPEED;
      const dist = Math.hypot(p.x - this.headX, p.z);
      if (dist > MAX_DIST) {
        this.group.visible = false;
      } else {
        if (!this.active && !this.announced) {
          this.announced = true;
          g.bus.emit('toast', { big: 'STREET PARADE', small: 'Five floats, confetti and a marching band on the avenue' });
        }
        this.active = true;
        this.group.visible = true;
        this.position.set(this.headX, 3, 0);
        const fade = phase < 2 ? phase / 2 : phase > TRAVEL - 2 ? Math.max(0, (TRAVEL - phase) / 2) : 1;
        this.floatMat.opacity = fade;
        this.balloonMat.opacity = fade;
        this.group.position.set(this.headX, Math.sin(g.time * 1.4) * 0.04, 0);
        this.balloonMesh.visible = fade > 0.02;
        const real = this.band.ready; this.boxBand.visible = !real; this.drums.visible = this.horns.visible = real;
        for (let i = 0; i < 8; i++) this.band.setAt(i, this.headX + 9 + (i % 4) * 3, 0, i > 3 ? 2.2 : -2.2, Math.PI / 2);
        for (let b = 0; b < BALLOONS; b++) {
          const fi = (b / 2) | 0, side = b % 2 ? 1 : -1;
          const y = 11 + Math.sin(g.time * 0.9 + b * 1.7) * 0.7;
          this.posTmp.set(-fi * SPACING + side * 2.2, y, side * 2.1);
          this.mat4.compose(this.posTmp, this.quat.identity(), this.scl.set(1.15, 1.45, 1.15));
          this.balloonMesh.setMatrixAt(b, this.mat4);
        }
        this.balloonMesh.instanceMatrix.needsUpdate = true;
        this.cannonT -= dt;
        if (this.cannonT <= 0) {
          this.fireCannon();
          this.cannonT = 1.3 + Math.random() * 0.9;
        }
        this.beatT += dt;
        if (this.beatT >= 0.45) { this.beatT -= 0.45; this.beat++; }
      }
    }
    // Confetti pool runs even while the convoy is in intermission / far away.
    if (this.cAlive > 0 || this.cLife.some((v) => v > 0)) {
      let alive = 0;
      for (let i = 0; i < CONF_N; i++) {
        if (this.cLife[i] <= 0) continue;
        alive++;
        this.cLife[i] -= dt;
        if (this.cLife[i] <= 0) { this.kill(i); continue; }
        this.cVel[i * 3 + 1] -= 3.6 * dt;
        const damp = Math.max(0, 1 - 1.1 * dt);
        this.cVel[i * 3] *= damp; this.cVel[i * 3 + 1] *= damp; this.cVel[i * 3 + 2] *= damp;
        this.cPos[i * 3] += this.cVel[i * 3] * dt + Math.sin(g.time * 6 + this.cDat[i * 3 + 2] * 20) * dt * 0.8;
        this.cPos[i * 3 + 1] += this.cVel[i * 3 + 1] * dt;
        this.cPos[i * 3 + 2] += this.cVel[i * 3 + 2] * dt;
        if (this.cPos[i * 3 + 1] < 0.12) { this.kill(i); continue; }
        this.cDat[i * 3] = this.cLife[i] / this.cMaxLife[i];
      }
      this.cAlive = alive;
      (this.cGeo.getAttribute('position') as THREE.BufferAttribute).needsUpdate = true;
      (this.cGeo.getAttribute('aCol') as THREE.BufferAttribute).needsUpdate = true;
      (this.cGeo.getAttribute('aDat') as THREE.BufferAttribute).needsUpdate = true;
      (this.points.material as THREE.ShaderMaterial).uniforms.uTime.value = g.time;
      (this.points.material as THREE.ShaderMaterial).uniforms.uPR.value = g.gfx.renderer.getPixelRatio();
      this.points.visible = alive > 0;
    } else {
      this.points.visible = false;
    }
  }
}

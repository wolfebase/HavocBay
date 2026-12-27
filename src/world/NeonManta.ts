/**
 * S121 — The Neon Manta of the Bay. 17:30–21:00 a 34 m wingspan manta with
 * glowing cyan-to-magenta wings glides a slow lissajous over the bay south of
 * the pier (centre 320, 22, 780), dipping toward the water, flapping gently
 * and shedding sparkles from its wingtips. Three gold rings float on the
 * water near the pier: press E within 14 m of the active ring (on foot) to
 * tag it for 50 dollars — all three pay a 100 dollar bonus. Press E at the
 * pier call-deck for 10 dollars and the manta dives low in answer.
 * Body + 2 flapping wings + glow-spot instancing + rings + deck + sparks:
 * low-poly, window- and distance-gated, no per-frame allocation.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { mats } from '../render/Mats';

const START_H = 17.5, END_H = 21;
const CX = 320, CZ = 780, CY = 22;
const SLEEP_DIST = 600; // camera further than this from the manta: the loop sleeps (nothing within 60 m is ever hidden)
const SPEED = 9;
const DOCK: [number, number] = [414, 614]; // own berth: (262, 640) is the ferry's
const CALL_COST = 10, CALL_CD = 180;
const RING_POS: [number, number][] = [[250, 632], [288, 656], [326, 640]];
const RING_LIFE = 22, TAG_PAY = 50, ALL_PAY = 100;
const SPARK_N = 300, SPOT_N = 26;

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count, c = new THREE.Color(hex);
  const a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
const flat = (g: THREE.BufferGeometry) => { const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n; };
function part(parts: THREE.BufferGeometry[], g: THREE.BufferGeometry, hex: number) { parts.push(tint(flat(g), hex)); }

/** One wing: 6-point planform (root -> tip), leading edge cyan, trailing magenta. */
function wingGeometry(side: 1 | -1): THREE.BufferGeometry {
  const s = side;
  const v: [number, number, number][] = [
    [0, 0, 4.2], [s * 8.5, -0.6, 3.2], [s * 17, -1.5, 0.6],
    [s * 17, -1.5, -2.6], [s * 8.5, -0.6, -3.4], [0, 0, -4.2],
  ];
  const idx = [0, 1, 4, 0, 4, 5, 1, 2, 3, 1, 3, 4];
  const pos = new Float32Array(v.length * 3), col = new Float32Array(v.length * 3);
  const lead = new THREE.Color(0x35e8ff), trail = new THREE.Color(0xff4fd8), mid = new THREE.Color(0x2a7fd8);
  const cols = [mid, lead, lead, trail, trail, mid];
  for (let i = 0; i < v.length; i++) {
    pos[i * 3] = v[i][0]; pos[i * 3 + 1] = v[i][1]; pos[i * 3 + 2] = v[i][2];
    col[i * 3] = cols[i].r; col[i * 3 + 1] = cols[i].g; col[i * 3 + 2] = cols[i].b;
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

function bodyGeometry(): THREE.BufferGeometry {
  const p: THREE.BufferGeometry[] = [];
  part(p, new THREE.SphereGeometry(1, 12, 9).scale(1.5, 0.75, 5.2), 0x164a5e); // torso
  part(p, new THREE.ConeGeometry(1.1, 2.6, 10).rotateX(Math.PI / 2).translate(0, -0.1, 5.2), 0x1d6a80); // snout
  part(p, new THREE.CylinderGeometry(0.16, 0.04, 5.5, 6).rotateX(Math.PI / 2).translate(0, -0.7, -6.2), 0x0f3d4f); // tail
  part(p, new THREE.CylinderGeometry(0.28, 0.34, 0.5, 8).translate(0, 0.75, 0.4), 0x123f52); // dorsal ridge
  return mergeGeometries(p, false)!;
}

function dockGeometry(): THREE.BufferGeometry {
  const p: THREE.BufferGeometry[] = [];
  const [x, z] = DOCK;
  part(p, new THREE.BoxGeometry(11, 0.5, 7).translate(x, 0.45, z), 0x4a5058);
  part(p, new THREE.BoxGeometry(11.6, 0.22, 7.6).translate(x, 0.22, z), 0x333a42);
  for (const dx of [-5, 5]) for (const dz of [-3, 3]) {
    part(p, new THREE.CylinderGeometry(0.16, 0.18, 3.2, 8).translate(x + dx, 2.1, z + dz), 0x8a939c);
    part(p, new THREE.SphereGeometry(0.28, 8, 6).translate(x + dx, 3.8, z + dz), 0x35e8ff);
  }
  part(p, new THREE.BoxGeometry(6.5, 1.1, 0.25).translate(x, 3.4, z - 3.4), 0xff4fd8); // sign board
  part(p, new THREE.BoxGeometry(6.9, 0.18, 0.5).translate(x, 4.05, z - 3.4), 0x35e8ff);
  return mergeGeometries(p, false)!;
}

export class NeonManta implements System {
  readonly position = new THREE.Vector3(CX, CY, CZ);
  readonly group = new THREE.Group();
  private body: THREE.Mesh;
  private wingL: THREE.Group;
  private wingR: THREE.Group;
  private spots: THREE.InstancedMesh;
  private rings: THREE.InstancedMesh;
  private dock: THREE.Mesh;
  private points: THREE.Points;
  private sPos: Float32Array; private sCol = new Float32Array(SPARK_N * 3);
  private sVel = new Float32Array(SPARK_N * 3); private sLife = new Float32Array(SPARK_N);
  private sMax = new Float32Array(SPARK_N); private sFree = new Int32Array(SPARK_N); private sTop = SPARK_N;
  private dummy = new THREE.Object3D();
  private tmp = new THREE.Vector3();
  private prev = new THREE.Vector3(CX, CY, CZ);
  private u = 0; private flap = 0; private diveT = 0; private bank = 0;
  private active = false; private announced = false; private visible = false;
  private ringIdx = 0; private ringAge = 0; private tagged = 0; private allPaid = false;
  private callCd = 0; private hint: HTMLDivElement;
  private spotMat!: THREE.MeshBasicMaterial;
  private shown = false; private hintOn = false; private lastHint = ''; private dockShown = true; private sparkShown = false;

  constructor(private game: Game) {
    (game as any).manta = this;
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#bffbff;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    const wingMat = mats.basic({ vertexColors: true, side: THREE.DoubleSide });
    this.wingL = new THREE.Group(); this.wingL.add(new THREE.Mesh(wingGeometry(1), wingMat));
    this.wingR = new THREE.Group(); this.wingR.add(new THREE.Mesh(wingGeometry(-1), wingMat));
    this.body = new THREE.Mesh(bodyGeometry(), mats.std({ vertexColors: true, roughness: 0.55, metalness: 0.25 }));
    this.body.castShadow = false;
    this.group.add(this.body, this.wingL, this.wingR);
    this.group.visible = false; this.group.frustumCulled = false;
    this.spotMat = mats.uniqueBasic({ color: 0x9ff6ff, transparent: true, opacity: 0.9, depthWrite: false });
    this.spots = new THREE.InstancedMesh(new THREE.SphereGeometry(0.32, 8, 6), this.spotMat, SPOT_N);
    this.spots.frustumCulled = false; this.spots.renderOrder = 4;
    this.group.add(this.spots);
    this.game.gfx.scene.add(this.group);
    // Gold rings on the water near the pier.
    this.rings = new THREE.InstancedMesh(
      new THREE.TorusGeometry(6, 0.4, 8, 28).rotateX(Math.PI / 2),
      mats.basic({ color: 0xffd25a, transparent: true, opacity: 0.95, depthWrite: false }),
      RING_POS.length,
    );
    this.rings.frustumCulled = false; this.rings.visible = false; this.rings.renderOrder = 3;
    this.game.gfx.scene.add(this.rings);
    this.dock = new THREE.Mesh(dockGeometry(), mats.std({ vertexColors: true, roughness: 0.7, metalness: 0.2 }));
    this.dock.name = 'neon-manta-dock'; this.dock.frustumCulled = false; this.dock.castShadow = false;
    this.game.gfx.scene.add(this.dock);
    this.sPos = new Float32Array(SPARK_N * 3);
    for (let i = 0; i < SPARK_N; i++) { this.sFree[i] = SPARK_N - 1 - i; this.sPos[i * 3 + 1] = -999; }
    const sg = new THREE.BufferGeometry();
    sg.setAttribute('position', new THREE.BufferAttribute(this.sPos, 3).setUsage(THREE.DynamicDrawUsage));
    sg.setAttribute('color', new THREE.BufferAttribute(this.sCol, 3).setUsage(THREE.DynamicDrawUsage));
    this.points = new THREE.Points(sg, new THREE.PointsMaterial({ size: 2.6, vertexColors: true, transparent: true, opacity: 0.95, depthWrite: false, blending: THREE.AdditiveBlending, sizeAttenuation: true }));
    this.points.frustumCulled = false; this.points.visible = false;
    this.game.gfx.scene.add(this.points);
  }

  debug() {
    return {
      active: this.active, visible: this.visible,
      x: +this.position.x.toFixed(1), y: +this.position.y.toFixed(1), z: +this.position.z.toFixed(1),
      rings: this.tagged, ring: this.ringIdx, called: this.callCd > 0, dive: +this.diveT.toFixed(1),
      tod: +this.game.gfx.timeOfDay.toFixed(2),
    };
  }

  private alloc(): number { return this.sTop > 0 ? this.sFree[--this.sTop] : -1; }
  private burst(x: number, y: number, z: number, n: number, col: [number, number, number], speed: number, life: number) {
    for (let k = 0; k < n; k++) {
      const i = this.alloc(); if (i < 0) return;
      const a = Math.random() * Math.PI * 2, r = Math.random() * speed;
      this.sPos[i * 3] = x; this.sPos[i * 3 + 1] = y; this.sPos[i * 3 + 2] = z;
      this.sVel[i * 3] = Math.cos(a) * r; this.sVel[i * 3 + 1] = (Math.random() - 0.3) * speed; this.sVel[i * 3 + 2] = Math.sin(a) * r;
      this.sLife[i] = this.sMax[i] = life * (0.6 + Math.random() * 0.7);
      this.sCol[i * 3] = col[0]; this.sCol[i * 3 + 1] = col[1]; this.sCol[i * 3 + 2] = col[2];
    }
  }
  private updateSparks(dt: number) {
    let alive = 0;
    for (let i = 0; i < SPARK_N; i++) {
      if (this.sLife[i] <= 0) continue;
      this.sLife[i] -= dt;
      if (this.sLife[i] <= 0) { this.sPos[i * 3 + 1] = -999; if (this.sTop < SPARK_N) this.sFree[this.sTop++] = i; continue; }
      alive++;
      const drag = Math.max(0, 1 - 0.8 * dt);
      this.sVel[i * 3] *= drag; this.sVel[i * 3 + 1] *= drag; this.sVel[i * 3 + 2] *= drag;
      this.sPos[i * 3] += this.sVel[i * 3] * dt; this.sPos[i * 3 + 1] = Math.max(0.4, this.sPos[i * 3 + 1] + this.sVel[i * 3 + 1] * dt); this.sPos[i * 3 + 2] += this.sVel[i * 3 + 2] * dt;
    }
    if (alive === 0 && !this.sparkShown) return;
    const geo = this.points.geometry;
    (geo.getAttribute('position') as THREE.BufferAttribute).needsUpdate = true;
    (geo.getAttribute('color') as THREE.BufferAttribute).needsUpdate = true;
    this.points.visible = alive > 0;
    this.sparkShown = alive > 0;
  }
  private pathAt(u: number, out: THREE.Vector3) {
    out.set(CX + 115 * Math.sin(u), CY + 8 * Math.sin(3 * u + 1.2), CZ + 75 * Math.sin(2 * u + 0.6));
    return out;
  }

  private sleep(inHours: boolean) {
    if (!inHours) { this.active = false; this.announced = false; }
    if (this.visible) this.visible = false;
    if (this.shown) { this.group.visible = false; this.rings.visible = false; this.shown = false; }
    if (this.points.visible) { this.points.visible = false; this.sparkShown = false; }
    if (this.hintOn) { this.hint.style.opacity = '0'; this.hintOn = false; }
  }

  private setHint(s: string) {
    if (s === this.lastHint) return;
    this.lastHint = s;
    this.hint.textContent = s;
    this.hintOn = s !== '';
    this.hint.style.opacity = s ? '1' : '0';
  }

  update(dt: number) {
    const g = this.game, cam = g.gfx.camera.position, tod = g.gfx.timeOfDay;
    const inHours = tod >= START_H && tod < END_H;
    const cdx = cam.x - this.position.x, cdy = cam.y - this.position.y, cdz = cam.z - this.position.z;
    if (dt <= 0 || !inHours || cdx * cdx + cdy * cdy + cdz * cdz > SLEEP_DIST * SLEEP_DIST) { this.sleep(inHours); return; }
    const p = g.player.position, pl = g.player, t = g.time;
    if (!this.active) this.active = true;
    if (!this.visible) { this.visible = true; this.group.visible = this.rings.visible = true; this.shown = true; }
    this.callCd = Math.max(0, this.callCd - dt);
    const dockNear = Math.hypot(p.x - DOCK[0], p.z - DOCK[1]) < 600;
    if (dockNear !== this.dockShown) { this.dock.visible = dockNear; this.dockShown = dockNear; }
    if (!this.announced) {
      this.announced = true;
      g.bus.emit('toast', { big: 'THE NEON MANTA', small: 'Tag the gold rings at the pier — press E at the call-deck to greet it' });
    }
    // Lissajous glide.
    this.u += dt * SPEED / 150;
    const next = this.pathAt(this.u, this.tmp);
    let y = next.y;
    if (this.diveT > 0) { this.diveT -= dt; const dip = Math.sin(Math.PI * THREE.MathUtils.clamp(1 - this.diveT / 6, 0, 1)); y = next.y - (next.y - 7) * dip; }
    if (Math.sin(3 * this.u + 1.2) < -0.92) y = Math.min(y, 9);
    this.prev.copy(this.position);
    this.position.set(next.x, y, next.z);
    const dx = this.position.x - this.prev.x, dy = this.position.y - this.prev.y, dz = this.position.z - this.prev.z;
    const yaw = Math.atan2(dx, dz);
    let dyaw = yaw - this.group.rotation.y;
    while (dyaw > Math.PI) dyaw -= Math.PI * 2;
    while (dyaw < -Math.PI) dyaw += Math.PI * 2;
    this.bank += (THREE.MathUtils.clamp(-dyaw * 4, -0.55, 0.55) - this.bank) * Math.min(1, dt * 4);
    this.flap += dt * (this.diveT > 0 ? 3.4 : 2.1);
    const flapAmp = 0.26 + (this.diveT > 0 ? 0.18 : 0);
    this.wingL.rotation.z = Math.sin(this.flap) * flapAmp;
    this.wingR.rotation.z = -Math.sin(this.flap) * flapAmp;
    this.group.position.copy(this.position);
    this.group.rotation.set(THREE.MathUtils.clamp(-dy * 0.9, -0.35, 0.35), yaw, this.bank);
    // Glow spots ride the wings (x along wing, z chord, y follows flap).
    for (let i = 0; i < SPOT_N; i++) {
      const side = i % 2 === 0 ? 1 : -1, k = (i >> 1) % 13;
      const fx = (3 + k * 1.05) * side;
      this.dummy.position.set(fx, Math.sin(this.flap) * flapAmp * Math.abs(fx) * 0.45, 2.2 - (k % 4) * 1.3);
      this.dummy.rotation.set(0, 0, 0);
      const sc = 0.8 + 0.35 * Math.sin(t * 4 + i * 1.7);
      this.dummy.scale.setScalar(sc);
      this.dummy.updateMatrix(); this.spots.setMatrixAt(i, this.dummy.matrix);
    }
    this.spots.instanceMatrix.needsUpdate = true;
    this.spotMat.opacity = 0.65 + 0.35 * Math.sin(t * 4);
    // Wingtip sparkles on dives and a steady drizzle at dusk.
    if (Math.random() < dt * (this.diveT > 0 ? 26 : 3)) {
      this.burst(this.position.x + Math.cos(yaw) * 15, this.position.y - 1.5, this.position.z - Math.sin(yaw) * 15, 2, [0.4, 0.95, 1], 1.6, 1.2);
    }
    // Rings: one active at a time; tag on E within 14 m on foot.
    this.ringAge += dt;
    if (this.ringAge >= RING_LIFE) { this.ringAge = 0; this.ringIdx = (this.ringIdx + 1) % RING_POS.length; }
    for (let i = 0; i < RING_POS.length; i++) {
      const done = i < this.tagged;
      const pulse = i === this.ringIdx ? 1 + 0.12 * Math.sin(t * 5) : 1;
      this.dummy.position.set(RING_POS[i][0], 0.6, RING_POS[i][1]);
      this.dummy.rotation.set(0, 0, 0);
      this.dummy.scale.setScalar(done ? 0.55 : pulse);
      this.dummy.updateMatrix(); this.rings.setMatrixAt(i, this.dummy.matrix);
    }
    this.rings.instanceMatrix.needsUpdate = true;
    const rp = RING_POS[this.ringIdx];
    const dRing = Math.hypot(p.x - rp[0], p.z - rp[1]);
    if (dRing < 14) g.frameBlips.push({ x: rp[0], z: rp[1], color: '#ffd25a', size: 4 });
    let hint = '';
    if (dRing < 14 && !pl.vehicle && this.ringAge < RING_LIFE) {
      hint = `E — Tag the ring · ${TAG_PAY} dollars`;
      if (g.input.pressed('KeyE')) {
        this.tagged++; this.ringAge = 0; this.ringIdx = (this.ringIdx + 1) % RING_POS.length;
        this.burst(rp[0], 1.5, rp[1], 34, [1, 0.85, 0.35], 3.2, 1.4);
        g.bus.emit('cash', { amount: TAG_PAY, reason: 'manta ring' });
        g.bus.emit('toast', { big: 'RING TAGGED', small: `${TAG_PAY} dollars — ${this.tagged} of 3 rings` });
        g.shake += 0.05;
        if (this.tagged >= 3 && !this.allPaid) {
          this.allPaid = true; this.tagged = 0;
          g.bus.emit('cash', { amount: ALL_PAY, reason: 'manta all rings' });
          g.bus.emit('toast', { big: 'ALL THREE RINGS', small: `${ALL_PAY} dollar bonus — the manta bows` });
          this.diveT = 4;
        }
      }
    } else if (Math.hypot(p.x - DOCK[0], p.z - DOCK[1]) < 4.5 && !pl.vehicle) {
      hint = this.callCd > 0 ? 'The manta is resting — call again soon' : `E — Call the manta · ${CALL_COST} dollars`;
      if (this.callCd <= 0 && g.input.pressed('KeyE')) {
        if (pl.cash < CALL_COST) g.bus.emit('toast', { big: 'NEON MANTA', small: `The call costs ${CALL_COST} dollars` });
        else {
          g.bus.emit('cash', { amount: -CALL_COST, reason: 'manta call' });
          this.callCd = CALL_CD; this.diveT = 6;
          this.burst(this.position.x, this.position.y, this.position.z, 40, [0.5, 0.95, 1], 3, 1.4);
          g.bus.emit('toast', { big: 'THE MANTA ANSWERS', small: 'Watch it dive low over the bay' });
        }
      }
    }
    this.setHint(hint);
    this.updateSparks(dt);
  }
}

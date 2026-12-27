/**
 * S383 - The Living Tide Clock. A 12 m harbour clock tower on the pier at
 * (262, 2, 683), at the sea end of the walkway: a ring of 12 water channels fills in sequence with
 * game.gfx.timeOfDay, two brass arms show the hour and the tide, an
 * hourglass in the belly swaps its sand over each 12 h cycle, and the bell
 * rings on the hour with a water-jet burst. A keeper's hut at the base.
 * Press E at the hut for a 3-minute tide-reading shift: hold E for 2 s at
 * each of 6 gauge rings in order for 100-220 dollars. Press E at the bell
 * lever for a 5 dollar toll: +10 HP and a blip on the nearest fishing spot.
 * Procedural only; one merged tower/hut mesh, two arm meshes, one bell,
 * one instanced sand pair, one instanced channel set, one instanced
 * gauge-ring set and one Points jet pool.
 */
import * as THREE from 'three';
import { mats } from '../render/Mats';
import RAPIER from '@dimforge/rapier3d-compat';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';

const CX = 262, CZ = 683, BY = 2;
const DIAL_Y = 9.4, DIAL_R = 3.5;
const N_GAUGES = 6, HOLD_T = 2, SHIFT_T = 180;
const HUT = { x: 254, z: 680 };
const LEVER = { x: 262, z: 678.6 };
const FISH_SPOTS: [number, number][] = [[262, 700], [340, 700], [184, 700], [320, 780], [-590, 1755], [262, 620]];
const JET_N = 240;

function paint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex);
  const n = g.attributes.position.count;
  const a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
function box(x: number, y: number, z: number, sx: number, sy: number, sz: number, hex: number, ry = 0): THREE.BufferGeometry {
  const g = new THREE.BoxGeometry(sx, sy, sz);
  if (ry) g.rotateY(ry);
  g.translate(x, y, z);
  return paint(g, hex);
}
function cyl(x: number, y: number, z: number, rT: number, rB: number, h: number, hex: number, seg = 10): THREE.BufferGeometry {
  return paint(new THREE.CylinderGeometry(rT, rB, h, seg).translate(x, y, z), hex);
}

export class TideClock implements System {
  private root = new THREE.Group();
  private hourArm!: THREE.Group;
  private tideArm!: THREE.Group;
  private bell!: THREE.Mesh;
  private sand!: THREE.InstancedMesh;
  private channels!: THREE.InstancedMesh;
  private rings!: THREE.InstancedMesh;
  private jets!: THREE.Points;
  private jetPos = new Float32Array(JET_N * 3);
  private jetVel = new Float32Array(JET_N * 3);
  private jetLife = new Float32Array(JET_N);
  private jetHead = 0;
  private gx = new Float32Array(N_GAUGES);
  private gz = new Float32Array(N_GAUGES);
  private order: number[] = [0, 1, 2, 3, 4, 5];
  private shift = false;
  private shiftLeft = 0;
  private idx = 0;
  private hold = 0;
  private wrongT = 0;
  private wrongToastAt = 0;
  private bellT = 0;
  private prevTod = -1;
  private dayCount = 0;
  private lastHour = -1;
  private tollCd = 0;
  private fishingUntil = -1;
  private fishingSpot: [number, number] = [262, 700];
  private wasNear = false;
  private m = new THREE.Matrix4();
  private q = new THREE.Quaternion();
  private e = new THREE.Euler();
  private p = new THREE.Vector3();
  private s = new THREE.Vector3(1, 1, 1);
  private col = new THREE.Color();

  constructor(private game: Game) {
    (game as any).tideClock = this;
    this.root.name = 'tide-clock';
    this.root.position.set(CX, BY, CZ);
    game.gfx.scene.add(this.root);

    for (let i = 0; i < N_GAUGES; i++) {
      const a = -1.15 + (i / (N_GAUGES - 1)) * 2.3;
      this.gx[i] = CX + Math.sin(a) * 9.5;
      this.gz[i] = CZ - Math.cos(a) * 9.5;
    }

    const kit = this.buildKit();
    const merged = mergeGeometries(kit.map((g) => (g.index ? g.toNonIndexed() : g)), false);
    if (merged) {
      const mesh = new THREE.Mesh(merged, mats.std({ vertexColors: true, roughness: 0.85, metalness: 0.08 }));
      mesh.name = 'tide-clock-tower';
      mesh.castShadow = true; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false;
      this.root.add(mesh);
    }
    this.buildArms();
    this.buildBell();
    this.buildSand();
    this.buildChannels();
    this.buildRings();
    this.buildJets();
    this.addCollider(CX, BY + 6, CZ, 2.4, 6, 2.4);
    this.addCollider(HUT.x, BY + 1.5, HUT.z, 2.2, 1.5, 1.6);
  }

  debug() {
    const p = this.game.player.position;
    return {
      active: this.shift, visible: this.root.visible,
      hour: Math.floor(this.game.gfx.timeOfDay), read: this.idx,
      shiftLeft: Math.ceil(this.shiftLeft), bellT: +this.bellT.toFixed(2),
      dist: +Math.hypot(p.x - CX, p.z - CZ).toFixed(1),
    };
  }

  private addCollider(x: number, y: number, z: number, hx: number, hy: number, hz: number) {
    try { this.game.world.createCollider(RAPIER.ColliderDesc.cuboid(hx, hy, hz).setTranslation(x, y, z).setFriction(0.9)); } catch { /* visual only */ }
  }

  private buildKit(): THREE.BufferGeometry[] {
    const parts: THREE.BufferGeometry[] = [];
    const stone = 0x9d8f76, stoneD = 0x7d705c, timber = 0x6b4a2c, timberD = 0x4f3520;
    // Base platform, steps, tapered tower, cornice, belfry, roof.
    parts.push(box(0, 0.25, 0, 9, 0.5, 9, stoneD));
    parts.push(box(0, 0.1, -5.2, 6, 0.2, 1.2, stone));
    parts.push(cyl(0, 6.1, 0, 2.1, 2.9, 12.2, stone, 14));
    parts.push(cyl(0, 12.35, 0, 3.1, 3.1, 0.5, stoneD, 14));
    parts.push(box(0, 13.15, 0, 4.4, 1.2, 4.4, timberD));
    for (const sx of [-1, 1]) for (const sz of [-1, 1]) parts.push(box(sx * 1.95, 13.15, sz * 1.95, 0.35, 1.3, 0.35, timber));
    const roof = new THREE.ConeGeometry(3.9, 3.2, 4).rotateY(Math.PI / 4).translate(0, 15.3, 0);
    parts.push(paint(roof, 0x8a3324));
    parts.push(cyl(0, 17.15, 0, 0.16, 0.16, 0.8, timberD, 6));
    parts.push(paint(new THREE.SphereGeometry(0.32, 8, 6).translate(0, 17.6, 0), 0xc9a227));
    // Dial disc on the south face (-z), 12 tick marks and channel troughs.
    parts.push(cyl(0, DIAL_Y, -2.92, DIAL_R + 0.35, DIAL_R + 0.35, 0.22, 0x2b3a42, 24).rotateX(Math.PI / 2));
    parts.push(cyl(0, DIAL_Y, -3.06, DIAL_R, DIAL_R, 0.1, 0xffe9b0, 24).rotateX(Math.PI / 2));
    for (let i = 0; i < 12; i++) {
      const a = (i / 12) * Math.PI * 2;
      const r = DIAL_R - 0.35;
      parts.push(box(Math.cos(a) * r, DIAL_Y + Math.sin(a) * r, -3.14, 0.14, 0.55, 0.08, i % 3 === 0 ? 0x8a3324 : 0x3a4a54));
    }
    for (let i = 0; i < 12; i++) {
      const a = (i / 12) * Math.PI * 2 + Math.PI / 12;
      const r = DIAL_R + 0.62;
      parts.push(box(Math.cos(a) * r, DIAL_Y + Math.sin(a) * r, -3.1, 0.5, 1.5, 0.22, 0x5b6d75));
    }
    // Hourglass glass in the belly, south face.
    parts.push(cyl(0, 5.3, -2.78, 0.85, 0.85, 0.18, 0xbfe3ff, 14).rotateX(Math.PI / 2));
    parts.push(box(0, 4.35, -2.9, 1.9, 0.3, 0.3, timberD));
    parts.push(box(0, 6.25, -2.9, 1.9, 0.3, 0.3, timberD));
    // Bell lever post and rope at the base.
    parts.push(box(0, 0.9, -4.2, 0.28, 1.8, 0.28, timber));
    parts.push(box(0.55, 1.75, -4.2, 0.7, 0.14, 0.14, 0xc9a227));
    // Keeper hut (world offset from tower centre).
    const hx = HUT.x - CX, hz = HUT.z - CZ;
    parts.push(box(hx, 1.6, hz, 4.4, 3.2, 3.2, 0x8a6a42));
    parts.push(box(hx, 1.6, hz - 1.62, 4.5, 0.25, 0.2, timberD));
    const hutRoof = new THREE.ConeGeometry(3.6, 1.7, 4).rotateY(Math.PI / 4).translate(hx, 4.05, hz);
    parts.push(paint(hutRoof, 0x6e3a2a));
    parts.push(box(hx + 1.8, 1.3, hz - 1.65, 0.9, 2.6, 0.12, 0x3a2a18));
    parts.push(box(hx - 1.6, 2.6, hz - 1.65, 0.9, 0.9, 0.12, 0xffd25a));
    // Keeper standing by the hut door: body, head, hat, lantern.
    parts.push(box(hx + 2.9, 0.9, hz - 1.2, 0.55, 1.8, 0.4, 0x3f6a8a));
    parts.push(paint(new THREE.SphereGeometry(0.26, 8, 6).translate(hx + 2.9, 2.05, hz - 1.2), 0xe8b98a));
    parts.push(cyl(hx + 2.9, 2.32, hz - 1.2, 0.36, 0.4, 0.1, 0xc9a227, 10));
    parts.push(box(hx + 2.55, 0.85, hz - 1.2, 0.22, 1.7, 0.22, timber));
    parts.push(paint(new THREE.SphereGeometry(0.13, 7, 5).translate(hx + 2.55, 1.85, hz - 1.2), 0xffe9a0));
    // Gauge posts (rings themselves are instanced).
    for (let i = 0; i < N_GAUGES; i++) {
      parts.push(box(this.gx[i] - CX, 0.45, this.gz[i] - CZ, 0.24, 0.9, 0.24, timber));
      parts.push(box(this.gx[i] - CX, 0.95, this.gz[i] - CZ, 0.6, 0.12, 0.6, 0xc9a227));
    }
    // Flag pole.
    parts.push(cyl(3.4, 4.6, 3.4, 0.07, 0.07, 9.2, timberD, 6));
    parts.push(box(4.15, 8.7, 3.4, 1.5, 0.8, 0.05, 0x2e7d6b));
    return parts;
  }

  private armMesh(len: number, w: number, hex: number): THREE.Mesh {
    const m = new THREE.Mesh(new THREE.BoxGeometry(w, len, 0.12), mats.std({ color: hex, roughness: 0.35, metalness: 0.85 }));
    m.geometry.translate(0, len / 2, 0);
    m.castShadow = false; m.frustumCulled = false;
    return m;
  }

  private buildArms() {
    const hub = new THREE.Mesh(new THREE.CylinderGeometry(0.3, 0.3, 0.2, 10).rotateX(Math.PI / 2),
      mats.std({ color: 0x8a6d1f, roughness: 0.3, metalness: 0.9 }));
    hub.position.set(0, DIAL_Y, -3.18);
    this.root.add(hub);
    this.hourArm = new THREE.Group();
    this.hourArm.position.set(0, DIAL_Y, -3.18);
    this.hourArm.add(this.armMesh(2.4, 0.28, 0xb8860b));
    this.root.add(this.hourArm);
    this.tideArm = new THREE.Group();
    this.tideArm.position.set(0, DIAL_Y, -3.3);
    this.tideArm.add(this.armMesh(1.7, 0.16, 0x2e9fb8));
    this.root.add(this.tideArm);
  }

  private buildBell() {
    const parts = [
      paint(new THREE.CylinderGeometry(0.62, 0.85, 0.9, 12).translate(0, 0, 0), 0xc9a227),
      paint(new THREE.SphereGeometry(0.2, 8, 6).translate(0, -0.5, 0), 0x8a6d1f),
    ];
    const merged = mergeGeometries(parts.map((g) => (g.index ? g.toNonIndexed() : g)), false);
    if (merged) {
      this.bell = new THREE.Mesh(merged, mats.std({ vertexColors: true, roughness: 0.35, metalness: 0.85 }));
      this.bell.position.set(0, 13.15, 0);
      this.bell.castShadow = false; this.bell.frustumCulled = false;
      this.root.add(this.bell);
    } else {
      this.bell = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), mats.std({ color: 0xc9a227 }));
      this.bell.position.set(0, 13.15, 0);
      this.root.add(this.bell);
    }
  }

  private buildSand() {
    this.sand = new THREE.InstancedMesh(new THREE.SphereGeometry(0.42, 10, 6),
      mats.std({ color: 0xe8c860, roughness: 0.9 }), 2);
    this.sand.name = 'tide-clock-sand';
    this.sand.frustumCulled = false;
    this.sand.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.root.add(this.sand);
  }

  private buildChannels() {
    this.channels = new THREE.InstancedMesh(new THREE.BoxGeometry(0.34, 1, 0.1),
      mats.std({ color: 0x3fb6d8, roughness: 0.15, metalness: 0.1, emissive: 0x0a4a66, emissiveIntensity: 0.6 }), 12);
    this.channels.name = 'tide-clock-channels';
    this.channels.frustumCulled = false;
    this.channels.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    for (let i = 0; i < 12; i++) {
      const a = (i / 12) * Math.PI * 2 + Math.PI / 12;
      const r = DIAL_R + 0.62;
      this.channels.setColorAt(i, this.col.setHSL(0.52, 0.75, 0.4 + (i % 3) * 0.08));
    }
    if (this.channels.instanceColor) this.channels.instanceColor.needsUpdate = true;
    this.root.add(this.channels);
  }

  private buildRings() {
    this.rings = new THREE.InstancedMesh(new THREE.TorusGeometry(1.05, 0.13, 6, 18).rotateX(Math.PI / 2),
      mats.std({ color: 0xffffff, roughness: 0.4, emissive: 0xffffff, emissiveIntensity: 0.35 }), N_GAUGES);
    this.rings.name = 'tide-clock-gauges';
    this.rings.frustumCulled = false;
    this.rings.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    for (let i = 0; i < N_GAUGES; i++) {
      this.p.set(this.gx[i] - CX, 0.32, this.gz[i] - CZ);
      this.q.identity(); this.s.set(1, 1, 1);
      this.m.compose(this.p, this.q, this.s);
      this.rings.setMatrixAt(i, this.m);
      this.rings.setColorAt(i, this.col.set(0x2e9fb8));
    }
    if (this.rings.instanceColor) this.rings.instanceColor.needsUpdate = true;
    this.root.add(this.rings);
  }

  private buildJets() {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(this.jetPos, 3));
    const mat = new THREE.PointsMaterial({ color: 0x9fe8ff, size: 0.55, transparent: true, opacity: 0.9,
      blending: THREE.AdditiveBlending, depthWrite: false, sizeAttenuation: true });
    this.jets = new THREE.Points(geo, mat);
    this.jets.name = 'tide-clock-jets';
    this.jets.frustumCulled = false;
    this.jets.visible = false;
    this.root.add(this.jets);
  }

  private burst(localX: number, localY: number, localZ: number, count: number) {
    for (let n = 0; n < count; n++) {
      const i = this.jetHead;
      this.jetHead = (this.jetHead + 1) % JET_N;
      const j = i * 3;
      this.jetPos[j] = localX; this.jetPos[j + 1] = localY; this.jetPos[j + 2] = localZ;
      const a = Math.random() * Math.PI * 2, sp = 1.5 + Math.random() * 3.5;
      this.jetVel[j] = Math.cos(a) * sp; this.jetVel[j + 1] = 4.5 + Math.random() * 4; this.jetVel[j + 2] = Math.sin(a) * sp;
      this.jetLife[i] = 0.8 + Math.random() * 0.7;
    }
    this.jets.visible = true;
  }

  private updateJets(dt: number) {
    let any = false;
    for (let i = 0; i < JET_N; i++) {
      if (this.jetLife[i] <= 0) continue;
      any = true;
      this.jetLife[i] -= dt;
      const j = i * 3;
      this.jetVel[j + 1] -= 9.8 * dt;
      this.jetPos[j] += this.jetVel[j] * dt;
      this.jetPos[j + 1] += this.jetVel[j + 1] * dt;
      this.jetPos[j + 2] += this.jetVel[j + 2] * dt;
      if (this.jetPos[j + 1] < 0.2 || this.jetLife[i] <= 0) {
        this.jetLife[i] = 0; this.jetPos[j + 1] = -50;
      }
    }
    this.jets.visible = any;
    if (any && this.jets.geometry.attributes.position) this.jets.geometry.attributes.position.needsUpdate = true;
  }

  private paintRings() {
    for (let i = 0; i < N_GAUGES; i++) {
      const seq = this.order.indexOf(i);
      const c = !this.shift ? 0x2e9fb8 : seq < this.idx ? 0x3ddc6a : seq === this.idx ? 0xffd25a : 0x2e9fb8;
      this.rings.setColorAt(i, this.col.set(c));
    }
    if (this.rings.instanceColor) this.rings.instanceColor.needsUpdate = true;
  }

  private nearGauge(x: number, z: number, r: number): number {
    for (let i = 0; i < N_GAUGES; i++) if (Math.hypot(x - this.gx[i], z - this.gz[i]) < r) return i;
    return -1;
  }

  private startShift() {
    this.shift = true;
    this.shiftLeft = SHIFT_T;
    this.idx = 0;
    this.hold = 0;
    this.order = [];
    const start = this.dayCount % N_GAUGES;
    for (let k = 0; k < N_GAUGES; k++) this.order.push((start + k) % N_GAUGES);
    if (this.dayCount % 2 === 1) this.order.reverse();
    this.paintRings();
    this.game.bus.emit('toast', { big: 'TIDE READING SHIFT', small: `Read ${this.order[0] + 1} of 6 gauges - hold E for 2 s at each` });
  }

  private endShift(paid: boolean) {
    this.shift = false;
    this.hold = 0;
    this.paintRings();
    if (paid) {
      const pay = 100 + Math.round((this.shiftLeft / SHIFT_T) * 120);
      this.game.bus.emit('cash', { amount: pay, reason: 'Tide clock reading shift' });
      this.game.bus.emit('toast', { big: 'TIDE READ!', small: `+${pay} dollars - dial reset for the day` });
      this.burst(0, 12.6, -2, 90);
    } else {
      this.game.bus.emit('toast', { big: 'SHIFT OVER', small: 'The tide kept its secrets' });
    }
  }

  private toll() {
    if (this.tollCd > 0) return;
    if (this.game.player.cash < 5) {
      this.game.bus.emit('toast', { big: 'NO COINS', small: 'The toll costs 5 dollars' });
      return;
    }
    this.tollCd = 3;
    this.game.bus.emit('cash', { amount: -5, reason: 'Bell toll' });
    this.game.player.health = Math.min(100, this.game.player.health + 10);
    let best = 1e9;
    for (const spot of FISH_SPOTS) {
      const d = Math.hypot(this.game.player.position.x - spot[0], this.game.player.position.z - spot[1]);
      if (d < best) { best = d; this.fishingSpot = spot; }
    }
    this.fishingUntil = this.game.time + 600;
    this.bellT = 1;
    this.burst(0, 12.6, -2, 70);
    this.game.bus.emit('toast', { big: 'BELL TOLLED', small: 'The bay answers - nearest fishing spot blipped for 10 minutes' });
  }

  update(dt: number) {
    if (dt <= 0) return;
    const tod = this.game.gfx.timeOfDay;
    if (this.prevTod >= 0) {
      if (this.prevTod > tod) this.dayCount++;
      const hour = Math.floor(tod);
      if (this.lastHour >= 0 && hour !== this.lastHour) {
        this.bellT = 1;
        if (Math.hypot(this.game.player.position.x - CX, this.game.player.position.z - CZ) < 600) this.burst(0, 12.6, -2, 60);
      }
      if (this.prevTod < 6 && tod >= 6) {
        this.bellT = 1;
        this.burst(0, 12.6, -2, 50);
        if (Math.hypot(this.game.player.position.x - CX, this.game.player.position.z - CZ) < 160) {
          this.game.bus.emit('toast', { big: 'DAWN RESET', small: 'The keeper has reset the tide dial' });
        }
      }
    }
    this.lastHour = Math.floor(tod);
    this.prevTod = tod;
    this.tollCd = Math.max(0, this.tollCd - dt);

    const p = this.game.player.position;
    const dist = Math.hypot(p.x - CX, p.z - CZ);
    const near = dist < 600;
    if (this.wasNear !== near) { this.wasNear = near; }
    if (!near) return;

    // Hour arm, tide arm, bell swing, hourglass sand.
    this.hourArm.rotation.z = -(((tod % 12) / 12) * Math.PI * 2) + Math.PI / 2;
    const tidePhase = (tod / 12.42) * Math.PI * 2;
    this.tideArm.rotation.z = Math.sin(tidePhase) * 1.15 - Math.PI / 2;
    if (this.bellT > 0) {
      this.bellT = Math.max(0, this.bellT - dt * 0.55);
      this.bell.rotation.z = Math.sin(this.game.time * 11) * 0.32 * this.bellT;
    } else this.bell.rotation.z = 0;
    const frac = (tod % 12) / 12;
    this.p.set(0, 5.75, -3.15); this.q.identity(); this.s.set(1, Math.max(0.06, 1 - frac), 1);
    this.m.compose(this.p, this.q, this.s); this.sand.setMatrixAt(0, this.m);
    this.p.set(0, 4.85, -3.15); this.s.set(1, Math.max(0.06, frac), 1);
    this.m.compose(this.p, this.q, this.s); this.sand.setMatrixAt(1, this.m);
    this.sand.instanceMatrix.needsUpdate = true;

    // Twelve water channels fill in sequence through the 12 h cycle.
    const dialHour = tod % 12;
    for (let i = 0; i < 12; i++) {
      const a = (i / 12) * Math.PI * 2 + Math.PI / 12;
      const r = DIAL_R + 0.62;
      const fill = THREE.MathUtils.clamp(dialHour - i + 0.85, 0.06, 1);
      this.p.set(Math.cos(a) * r, DIAL_Y - 0.75 + fill * 0.75, -3.1);
      this.q.identity(); this.s.set(1, fill, 1);
      this.m.compose(this.p, this.q, this.s);
      this.channels.setMatrixAt(i, this.m);
    }
    this.channels.instanceMatrix.needsUpdate = true;
    this.updateJets(dt);

    if (this.game.time < this.fishingUntil) {
      if (Math.hypot(p.x - this.fishingSpot[0], p.z - this.fishingSpot[1]) < 600) {
        this.game.frameBlips.push({ x: this.fishingSpot[0], z: this.fishingSpot[1], color: '#3fb6d8', size: 2 });
      }
    }

    if (this.game.player.vehicle) return;
    if (!this.shift && Math.hypot(p.x - HUT.x, p.z - HUT.z) < 3.6) (this.game as any).interact?.line?.('Tide-reading shift, 3 minutes');
    else if (Math.hypot(p.x - LEVER.x, p.z - LEVER.z) < 3.2) (this.game as any).interact?.line?.('Ring the tide bell');
    if (this.game.input.pressed('KeyE')) {
      if (!this.shift && Math.hypot(p.x - HUT.x, p.z - HUT.z) < 3.6) this.startShift();
      else if (Math.hypot(p.x - LEVER.x, p.z - LEVER.z) < 3.2) this.toll();
    }
    if (!this.shift) return;
    this.shiftLeft -= dt;
    if (this.shiftLeft <= 0) { this.endShift(false); return; }
    const gi = this.nearGauge(p.x, p.z, 2.6);
    if (gi >= 0) (this.game as any).interact?.line?.(`Read gauge ${gi + 1}`, HOLD_T);
    if (gi < 0 || !this.game.input.down('KeyE')) {
      this.hold = 0; this.wrongT = 0;
    } else if (gi === this.order[this.idx]) {
      this.wrongT = 0;
      this.hold += dt;
      if (this.hold >= HOLD_T) {
        this.idx++;
        this.hold = 0;
        if (this.idx >= N_GAUGES) { this.endShift(true); return; }
        this.paintRings();
        this.game.bus.emit('toast', { big: `GAUGE ${this.idx} READ`, small: `Next: gauge ${this.order[this.idx] + 1} of 6` });
      }
    } else {
      this.wrongT += dt;
      if (this.wrongT > 0.4) {
        this.wrongT = 0; this.hold = 0;
        if (this.game.time > this.wrongToastAt) {
          this.wrongToastAt = this.game.time + 3;
          this.game.bus.emit('toast', { big: 'WRONG RING', small: 'That reading does not belong here - reset' });
        }
      }
    }
    if (Math.floor(this.shiftLeft) % 30 === 0 && this.shiftLeft > 0 && this.hold === 0) {
      this.game.frameBlips.push({ x: this.gx[this.order[this.idx]], z: this.gz[this.order[this.idx]], color: '#ffd25a', size: 2 });
    }
  }
}

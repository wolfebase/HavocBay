/**
 * S39 - Flash flood: the storm canal becomes a river. When the weather turns
 * to storm (or about once per 40 real minutes) the canal at z=-287 and the
 * bridge underpasses at x=-82 and x=164 flood locally: one merged water mesh
 * rises to 1.2 m over 45 s, flows downstream with a pooled foam Points draw,
 * fake stranded cars tilt and bob, flood lamps flicker, and 5 stranded
 * people wait on markers for rescue. Driving a car through water deeper
 * than 0.8 m for 5 s damages and stalls it. Water drains over 60 s once
 * the rain clears. Registered on game.flashFlood.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { globalUniforms } from '../render/Gfx';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';

const CANAL_Z = -287, CANAL_HALF = 15;
const RISE_T = 45, RESCUE_T = 360, DRAIN_T = 60, MAX_DEPTH = 1.2;
const N_FOAM = 600, N_PEOPLE = 5;

type Phase = 'idle' | 'rising' | 'flood' | 'draining';
const easeIO = (t: number) => t * t * (3 - 2 * t);

function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Flood zone rectangles [x0, x1, z0, z1, groundY, maxSurfaceY]. */
const ZONES: [number, number, number, number, number, number][] = [
  [-478, 478, CANAL_Z - CANAL_HALF, CANAL_Z + CANAL_HALF, -5, 0.4],
  [-93, -71, CANAL_Z - 20, CANAL_Z + 20, 0, 1.2],
  [153, 175, CANAL_Z - 20, CANAL_Z + 20, 0, 1.2],
  [-100, -64, CANAL_Z - 34, CANAL_Z - 15, 0, 0.9],
  [146, 182, CANAL_Z + 15, CANAL_Z + 34, 0, 0.9],
];

interface Stranded { x: number; z: number; dryX: number; dryZ: number; y: number; taken: number; t: number; pay: number; mesh: THREE.Mesh; }

/** Bake a flat vertex colour into a geometry (all parts must end up non-indexed with the same attributes). */
function paint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const ng = g.index ? g.toNonIndexed() : g;
  const n = ng.attributes.position.count, c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  ng.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return ng;
}

export class FlashFlood implements System {
  private group = new THREE.Group();
  private water!: THREE.Mesh;
  private foam!: THREE.Points;
  private lamps!: THREE.Mesh;
  private lampMat!: THREE.MeshStandardMaterial;
  private stranded: Stranded[] = [];
  private rings!: InstBatch;
  private _m = new THREE.Matrix4();
  private phase: Phase = 'idle';
  private level = 0; // 0..1 flood fraction
  private elapsed = 0;
  private rescueLeft = 0;
  private drainStart = 0;
  private nextAuto = 1500 + Math.random() * 900;
  private clearT = 0;
  private damaged = new WeakSet<object>();
  private soak = new WeakMap<object, number>();
  private foamPos = new Float32Array(N_FOAM * 3);
  private foamSpd = new Float32Array(N_FOAM);
  private foamZone = new Uint8Array(N_FOAM);
  private status!: HTMLElement;
  private hinted = false;

  constructor(private game: Game) {
    (game as any).flashFlood = this;
    this.group.name = 'flash-flood';
    this.group.visible = false;
    game.gfx.scene.add(this.group);
    this.water = new THREE.Mesh(this.buildWater(), this.makeWaterMaterial());
    this.water.name = 'flash-flood-water';
    this.water.frustumCulled = false;
    this.group.add(this.water);
    this.lamps = this.buildLamps();
    this.group.add(this.lamps);
    this.buildStranded();
    this.foam = this.buildFoam();
    this.group.add(this.foam);
    const ui = document.getElementById('ui');
    if (ui) {
      this.status = document.createElement('div');
      this.status.className = 'panel';
      this.status.style.cssText = 'position:absolute;left:34px;bottom:110px;font-size:18px;font-weight:700;letter-spacing:1px;color:#9fd8ff;background:rgba(0,30,60,.5);padding:6px 12px;border-radius:8px;display:none;pointer-events:none;';
      ui.appendChild(this.status);
    }
  }

  debug() {
    return {
      active: this.phase !== 'idle', visible: this.group.visible, phase: this.phase,
      depth: +(this.level * MAX_DEPTH).toFixed(2), level: +this.level.toFixed(2),
      stranded: this.stranded.filter((s) => !s.taken).length,
      rescued: this.stranded.filter((s) => s.taken).length,
      rescueLeft: Math.max(0, Math.ceil(this.rescueLeft)),
    };
  }

  /** Force a flood now (test harness). */
  start(): boolean { if (this.phase === 'idle') this.trigger(); return true; }

  /** End the flood at once, paying nothing. Safe to call when idle. */
  stop() {
    if (this.status) { this.status.style.display = 'none'; this.status.textContent = ''; }
    if (this.phase === 'idle') return;
    this.phase = 'idle'; this.level = 0; this.elapsed = 0; this.rescueLeft = 0; this.hinted = false;
    this.group.visible = false;
    this.water.visible = false; this.foam.visible = false;
    for (const s of this.stranded) { s.taken = 0; s.t = 0; }
    this.soak = new WeakMap<object, number>(); this.damaged = new WeakSet<object>();
    this.nextAuto = Math.max(this.nextAuto, 180);
  }

  /** Flood depth in metres at (x,z) right now (0 outside zones / when idle). */
  depthAt(x: number, z: number): number {
    if (this.phase === 'idle' || this.level <= 0) return 0;
    for (const [x0, x1, z0, z1, gy, top] of ZONES) {
      if (x >= x0 && x <= x1 && z >= z0 && z <= z1) return Math.max(0, gy + (top - gy) * this.level - gy);
    }
    return 0;
  }

  private trigger() {
    this.phase = 'rising'; this.elapsed = 0; this.level = 0; this.clearT = 0; this.hinted = false;
    this.rescueLeft = RESCUE_T;
    this.group.visible = true;
    this.group.position.y = 0;
    for (let i = 0; i < this.stranded.length; i++) {
      const s = this.stranded[i];
      s.taken = 0; s.t = 0;
      s.mesh.position.set(s.x, s.y, s.z); s.mesh.rotation.set(0, 0, 0); s.mesh.visible = true;
      this.setRing(i, s.x, s.y + 0.2, s.z, true, 1);
    }
    this.game.bus.emit('toast', { big: 'FLASH FLOOD', small: 'The storm canal is rising - rescue the stranded on the blips' });
  }

  private buildWater(): THREE.BufferGeometry {
    const parts: THREE.BufferGeometry[] = [];
    const quad = (x0: number, x1: number, z0: number, z1: number, base: number, rise: number) => {
      const g = new THREE.PlaneGeometry(x1 - x0, z1 - z0).rotateX(-Math.PI / 2);
      g.translate((x0 + x1) / 2, base, (z0 + z1) / 2);
      g.setAttribute('aRise', new THREE.BufferAttribute(new Float32Array(g.attributes.position.count).fill(rise), 1));
      return g;
    };
    parts.push(quad(-478, 478, CANAL_Z - CANAL_HALF, CANAL_Z + CANAL_HALF, -5, 5.4));
    parts.push(quad(-93, -71, CANAL_Z - 20, CANAL_Z + 20, 0, 1.2));
    parts.push(quad(153, 175, CANAL_Z - 20, CANAL_Z + 20, 0, 1.2));
    parts.push(quad(-100, -64, CANAL_Z - 34, CANAL_Z - 15, 0, 0.9));
    parts.push(quad(146, 182, CANAL_Z + 15, CANAL_Z + 34, 0, 0.9));
    return mergeGeometries(parts, false)!;
  }

  private makeWaterMaterial(): THREE.MeshStandardMaterial {
    const mat = new THREE.MeshStandardMaterial({ color: 0x2e7fa8, roughness: 0.25, metalness: 0.05, transparent: true, opacity: 0.88, depthWrite: false });
    mat.onBeforeCompile = (s) => {
      s.uniforms.uTime = globalUniforms.uTime;
      s.uniforms.uFloodLevel = { value: 0 };
      (mat as any).userData.shader = s;
      s.vertexShader = 'attribute float aRise;\nuniform float uFloodLevel;\nvarying vec3 vHbW2;\n' + s.vertexShader.replace('#include <begin_vertex>', '#include <begin_vertex>\n transformed.y += uFloodLevel * aRise;').replace('#include <worldpos_vertex>', '#include <worldpos_vertex>\n vHbW2 = (modelMatrix * vec4(transformed,1.0)).xyz;');
      s.fragmentShader = 'varying vec3 vHbW2;\nuniform float uTime;\n' + s.fragmentShader.replace('#include <color_fragment>', `#include <color_fragment>
        float hbFlow = sin(vHbW2.x * 0.35 - uTime * 2.2 + sin(vHbW2.z * 0.9) * 1.2);
        float hbBand = smoothstep(0.75, 1.0, hbFlow);
        diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.85, 0.95, 1.0), hbBand * 0.55);
        diffuseColor.rgb *= 0.92 + 0.08 * sin(vHbW2.x * 0.8 + uTime * 3.0);`);
    };
    return mat;
  }

  private buildLamps(): THREE.Mesh {
    const parts: THREE.BufferGeometry[] = [];
    const paint = (g: THREE.BufferGeometry, hex: number) => {
      const c = new THREE.Color(hex), n = g.attributes.position.count, a = new Float32Array(n * 3);
      for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
      g.setAttribute('color', new THREE.BufferAttribute(a, 3)); return g;
    };
    const spots: [number, number][] = [[-82, -308], [-82, -266], [164, -308], [164, -266], [-200, -272.4], [200, -301.6]];
    for (const [x, z] of spots) {
      parts.push(paint(new THREE.CylinderGeometry(0.09, 0.12, 5.2, 6).translate(x, 2.6, z), 0x3a4048));
      parts.push(paint(new THREE.SphereGeometry(0.32, 8, 6).translate(x, 5.3, z), 0xfff2b0));
    }
    const geo = mergeGeometries(parts, false)!;
    this.lampMat = mats.unique({ vertexColors: true, emissive: 0xffe9a0, emissiveIntensity: 1.6, roughness: 0.5 });
    const m = new THREE.Mesh(geo, this.lampMat);
    m.name = 'flash-flood-lamps'; m.castShadow = false;
    return m;
  }

  private buildStranded() {
    const rng = mulberry32(539);
    const spots: [number, number, number, number][] = [
      [-120, CANAL_Z, -120, CANAL_Z - 22], [-40, CANAL_Z + 2, -40, CANAL_Z - 22],
      [60, CANAL_Z - 1, 60, CANAL_Z + 22], [110, CANAL_Z, 110, CANAL_Z + 22],
      [-82, CANAL_Z - 6, -82, CANAL_Z - 24],
    ];
    const personMat = mats.std({ vertexColors: true, roughness: 0.8 });
    const bodyColors = [0xd94f30, 0x2e7fa8, 0xe8c832, 0x4f9a4f, 0x9a4fb0];
    this.rings = inst.batch('ring', N_PEOPLE, { owner: this.group, base: new THREE.Matrix4().makeScale(1.45, 1.45, 1.45), color: 0xffd25a });
    for (let i = 0; i < N_PEOPLE; i++) {
      const [x, z, dryX, dryZ] = spots[i];
      const parts = [
        paint(new THREE.CapsuleGeometry(0.28, 0.85, 4, 8).translate(0, 0.75, 0), bodyColors[i]),
        paint(new THREE.SphereGeometry(0.19, 10, 8).translate(0, 1.55, 0), 0xe8b890),
        paint(new THREE.BoxGeometry(0.12, 0.55, 0.12).rotateZ(-0.9).translate(0.36, 1.35, 0), bodyColors[i]),
      ];
      const geo = mergeGeometries(parts, false);
      parts.forEach((g) => g.dispose());
      if (!geo) continue;
      const mesh = new THREE.Mesh(geo, personMat);
      mesh.name = 'flash-flood-stranded'; mesh.castShadow = true;
      mesh.position.set(x, -4.6, z);
      this.group.add(mesh);
      this.setRing(i, x, -4.4, z, true, 1);
      this.stranded.push({ x, z, dryX, dryZ, y: -4.6, taken: 0, t: 0, pay: 150 + Math.round(rng() * 10) * 15, mesh });
    }
    // three fake stranded cars, bobbing on the water: one merged mesh each
    const carMat = mats.std({ vertexColors: true, roughness: 0.35, metalness: 0.45 });
    for (const [x, z, yaw, tilt] of [[-160, CANAL_Z - 3, 0.4, 0.14], [40, CANAL_Z + 4, -0.3, -0.11], [164, CANAL_Z + 8, 1.2, 0.1]] as const) {
      const parts = [
        paint(new THREE.BoxGeometry(1.8, 0.55, 4.2).translate(0, 0.45, 0), 0x8a1f1f),
        paint(new THREE.BoxGeometry(1.55, 0.5, 2.1).translate(0, 0.95, 0), 0x2a343e),
      ];
      const geo = mergeGeometries(parts, false);
      parts.forEach((g) => g.dispose());
      if (!geo) continue;
      const car = new THREE.Mesh(geo, carMat);
      car.position.set(x, -4.5, z); car.rotation.set(tilt, yaw, tilt * 0.7);
      car.name = 'stranded-car';
      this.group.add(car);
      (car as any).userData = { x, z, yaw, tilt };
      this.floodCars.push(car);
    }
  }

  private setRing(i: number, x: number, y: number, z: number, visible: boolean, pulse: number) {
    this._m.makeScale(pulse, pulse, pulse).setPosition(x, y, z);
    this.rings.setMatrixAt(i, this._m);
    this.rings.handles[i]?.setVisible(visible);
  }

  private floodCars: THREE.Mesh[] = [];

  private buildFoam(): THREE.Points {
    const rng = mulberry32(910);
    for (let i = 0; i < N_FOAM; i++) {
      const zi = Math.floor(rng() * ZONES.length);
      const [x0, x1, z0, z1] = ZONES[zi];
      this.foamZone[i] = zi;
      this.foamPos[i * 3] = x0 + rng() * (x1 - x0);
      this.foamPos[i * 3 + 1] = 0;
      this.foamPos[i * 3 + 2] = z0 + rng() * (z1 - z0);
      this.foamSpd[i] = 2.5 + rng() * 3.5;
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(this.foamPos, 3).setUsage(THREE.DynamicDrawUsage));
    const mat = new THREE.PointsMaterial({ color: 0xdff2ff, size: 0.55, transparent: true, opacity: 0.8, depthWrite: false, sizeAttenuation: true });
    const p = new THREE.Points(geo, mat);
    p.name = 'flash-flood-foam'; p.frustumCulled = false;
    return p;
  }

  private surfaceY(x: number, z: number): number {
    for (const [x0, x1, z0, z1, gy, top] of ZONES) if (x >= x0 && x <= x1 && z >= z0 && z <= z1) return gy + (top - gy) * this.level;
    return 0;
  }

  private updateWater(dt: number, t: number) {
    const sh = (this.water.material as THREE.MeshStandardMaterial).userData.shader;
    if (sh) sh.uniforms.uFloodLevel.value = this.level;
    this.water.visible = this.level > 0.01;
    // bridge apron planes need a higher base; they share the mesh, so keep them
    // visible only once the level is deep enough to read as underpass water.
    this.lampMat.emissiveIntensity = (Math.random() < 0.18 ? 0.25 : 1.4 + Math.sin(t * 7) * 0.35);
    for (let i = 0; i < N_FOAM; i++) {
      this.foamPos[i * 3] += this.foamSpd[i] * dt;
      const [x0, x1, z0, z1] = ZONES[this.foamZone[i]];
      if (this.foamPos[i * 3] > x1 - 1) {
        this.foamPos[i * 3] = x0 + 1;
        this.foamPos[i * 3 + 2] = z0 + Math.random() * (z1 - z0);
      }
      this.foamPos[i * 3 + 1] = this.surfaceY(this.foamPos[i * 3], this.foamPos[i * 3 + 2]) + 0.06;
    }
    (this.foam.geometry.attributes.position as THREE.BufferAttribute).needsUpdate = true;
    this.foam.visible = this.level > 0.05;
    for (const car of this.floodCars) {
      const u = (car as any).userData;
      car.position.y = this.surfaceY(u.x, u.z) + 0.05 + Math.sin(t * 1.4 + u.x) * 0.08;
      car.rotation.z = u.tilt + Math.sin(t * 0.9 + u.z) * 0.05;
    }
  }

  private updateRescue(dt: number) {
    const p = this.game.player.position;
    const inBoat = !!(this.game as any).boats?.active;
    const near = inBoat || !this.game.player.vehicle;
    for (let idx = 0; idx < this.stranded.length; idx++) {
      const s = this.stranded[idx];
      if (s.taken) {
        if (s.t < 1) {
          s.t = Math.min(1, s.t + dt * 1.4);
          s.mesh.position.set(s.x + (s.dryX - s.x) * easeIO(s.t), s.y + (0.2 - s.y) * easeIO(s.t), s.z + (s.dryZ - s.z) * easeIO(s.t));
          if (s.t >= 1) this.rings.handles[idx]?.setVisible(false);
        }
        continue;
      }
      s.mesh.position.y = -4.6 + this.level * 5.0 + Math.sin(this.game.time * 2 + s.x) * 0.05;
      const scale = 1 + Math.sin(this.game.time * 4 + s.x) * 0.15;
      this.setRing(idx, s.x, s.mesh.position.y + 0.08, s.z, true, scale);
      if (this.phase === 'flood' && near && Math.hypot(p.x - s.x, p.z - s.z) < 3.6) {
        s.taken = 1; s.t = 0.001;
        this.game.bus.emit('cash', { amount: s.pay, reason: 'Flash flood rescue' });
        this.game.bus.emit('toast', { big: 'RESCUED!', small: `Stranded person safe on dry ground +${s.pay} dollars` });
      }
    }
  }

  private updateVehicles(dt: number) {
    for (const v of this.game.vehicles) {
      if (v.destroyed) continue;
      const d = this.depthAt(v.position.x, v.position.z);
      if (d <= 0.8) { this.soak.delete(v); continue; }
      const t = (this.soak.get(v) ?? 0) + dt;
      this.soak.set(v, t);
      if (t >= 5 && !this.damaged.has(v)) {
        this.damaged.add(v);
        v.health = Math.max(1, v.health - 20);
        v.input.throttle = 0;
        this.game.bus.emit('toast', { big: 'STALLED!', small: 'Water over 0.8 m deep - engine flooded, health -20' });
      }
    }
  }

  update(dt: number) {
    if (dt <= 0) return;
    const wx = (this.game as any).weather;
    const heavy = wx?.name === 'storm' || (wx?.cur?.rain ?? 0) > 0.9;
    if (this.phase === 'idle') {
      this.nextAuto -= dt;
      if (heavy || this.nextAuto <= 0) { this.nextAuto = 2400 + Math.random() * 600; this.trigger(); }
      if (this.status) this.status.style.display = 'none';
      return;
    }
    this.elapsed += dt;
    if (this.phase === 'rising') {
      this.level = Math.min(1, this.elapsed / RISE_T);
      if (this.level >= 1) { this.phase = 'flood'; this.rescueLeft = RESCUE_T; }
    } else if (this.phase === 'flood') {
      this.rescueLeft -= dt;
      if (heavy) this.clearT = 0; else this.clearT += dt;
      if (this.clearT > 10 || this.rescueLeft <= 0) { this.phase = 'draining'; this.drainStart = this.elapsed; }
    } else {
      const k = Math.min(1, (this.elapsed - this.drainStart) / DRAIN_T);
      this.level = 1 - easeIO(Math.max(0, k));
      if (this.level <= 0.01) {
        this.phase = 'idle'; this.level = 0; this.group.visible = false;
        if (this.status) this.status.style.display = 'none';
        return;
      }
    }
    const p = this.game.player.position;
    const near = Math.hypot(p.x, p.z + 287) < 620;
    if (near) {
      this.updateWater(dt, this.game.time);
      this.updateRescue(dt);
      this.updateVehicles(dt);
      for (const s of this.stranded) if (!s.taken) this.game.frameBlips.push({ x: s.x, z: s.z, color: '#ffd25a', size: 2 });
      this.game.frameBlips.push({ x: 0, z: CANAL_Z, color: '#5ab4ff', size: 2 });
    }
    if (this.status) {
      this.status.style.display = 'block';
      this.status.textContent = `FLASH FLOOD ${Math.round(this.level * MAX_DEPTH * 10) / 10} m - STRANDED ${this.stranded.filter((s) => !s.taken).length} - RESCUE ${Math.max(0, Math.ceil(this.rescueLeft))}s`;
    }
    if (!this.hinted && this.phase === 'flood' && Math.hypot(p.x + 82, p.z - CANAL_Z) < 30) {
      this.hinted = true;
      this.game.bus.emit('toast', { big: 'UNDERPASS FLOODED', small: 'Rescue stranded people - boat or swim, then reach dry ground' });
    }
  }
}

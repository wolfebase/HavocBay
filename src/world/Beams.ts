/**
 * S8 — Lighthouse and searchlights. A striped lighthouse on the south-west
 * headland of Club Marea's peninsula (-154, 1936) with a rotating volumetric
 * beam, plus 4 premiere searchlights outside Club Marea and 4 downtown.
 * All 9 cones are ONE InstancedMesh (unit cone, apex at the emitter, widening
 * along +Z) with a soft-falloff additive shader driven by per-instance fade
 * and colour attributes. The lighthouse and all 8 searchlight fixtures merge
 * into one vertex-coloured static mesh, and one pooled PointLight glows at
 * the lamp. Three draws total, preallocated state, no per-frame allocation.
 * Beams fade with gfx.night and skip entirely when the player is > 600 m from
 * every emitter; the static structures stay as landmarks by day.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';

const MAX_DIST = 600;
const LH_X = -154, LH_Z = 1936;
const LH_BANDS = 6, LH_BAND_H = 3.4;
const CLUB_CX = -128, CLUB_CZ = 1918;

interface BeamDef {
  x: number; y: number; z: number; // emitter position (lamp / fixture head)
  len: number; radius: number;
  baseYaw: number; phase: number; speed: number;
  elev: number; elevAmp: number; sweep: number; // radians / radians
  r: number; g: number; b: number;
  lighthouse: boolean;
}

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
  const c = new THREE.Color(hex);
  const n = g.attributes.position.count;
  const a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}

function groundY(game: Game, x: number, z: number, fallback: number): number {
  try { const y = game.city.heightAt(x, z); if (Number.isFinite(y)) return Math.max(0.4, y); } catch { /* keep fallback */ }
  return fallback;
}

export class Beams implements System {
  private cones!: THREE.InstancedMesh;
  private fadeAttr!: THREE.InstancedBufferAttribute;
  private beams: BeamDef[] = [];
  private lamp = new THREE.PointLight(0xffe8b0, 0, 120, 1.8);
  private fade = 0;
  private announced = false;
  private rng = mulberry32(7838);
  private dummy = new THREE.Object3D();
  private dir = new THREE.Vector3();
  private zAxis = new THREE.Vector3(0, 0, 1);
  private quat = new THREE.Quaternion();

  constructor(private game: Game) {
    (game as any).beams = this;
    const lhY = groundY(game, LH_X, LH_Z, 2.2);
    const lampY = lhY + 2.1 + LH_BANDS * LH_BAND_H + 1.3; // gallery + lamp-room centre
    this.beams.push({
      x: LH_X, y: lampY, z: LH_Z, len: 300, radius: 15,
      baseYaw: 0, phase: 0, speed: Math.PI * 2 / 26, elev: 0.16, elevAmp: 0.045, sweep: Math.PI * 2,
      r: 1.0, g: 0.92, b: 0.72, lighthouse: true,
    });

    // 4 Club Marea premiere spots, outside the pavilion, sweeping seaward.
    const club: [number, number, number, number][] = [
      [-150, 1902, -0.75 * Math.PI, 0xff3aa8], [-106, 1902, 0.75 * Math.PI, 0x36d8ff],
      [-150, 1934, -0.25 * Math.PI, 0x36d8ff], [-106, 1934, 0.25 * Math.PI, 0xff3aa8],
    ];
    for (const [x, z, yaw, hex] of club) {
      const c = new THREE.Color(hex);
      this.beams.push({
        x, y: groundY(game, x, z, 2.0) + 5.2, z, len: 165, radius: 2.1,
        baseYaw: yaw, phase: this.rng() * Math.PI * 2, speed: 0.38 + this.rng() * 0.2,
        elev: 0.36, elevAmp: 0.24, sweep: 1.05, r: c.r, g: c.g, b: c.b, lighthouse: false,
      });
    }
    // 4 downtown premiere spots on sidewalk corners of the 0,0 / 82,0 / 0,82 intersections.
    const down: [number, number, number, number][] = [
      [14, -14, -0.75 * Math.PI, 0xffd34d], [-14, 14, 0.25 * Math.PI, 0xf4f7ff],
      [96, -14, -0.75 * Math.PI, 0x36d8ff], [-14, 96, -0.25 * Math.PI, 0xff7ab0],
    ];
    for (const [x, z, yaw, hex] of down) {
      const c = new THREE.Color(hex);
      this.beams.push({
        x, y: groundY(game, x, z, 0.18) + 5.2, z, len: 210, radius: 1.8,
        baseYaw: yaw, phase: this.rng() * Math.PI * 2, speed: 0.44 + this.rng() * 0.22,
        elev: 0.34, elevAmp: 0.22, sweep: 0.95, r: c.r, g: c.g, b: c.b, lighthouse: false,
      });
    }

    this.buildStatic(lhY);
    this.buildCones();
    this.lamp.position.set(LH_X, lampY, LH_Z);
    this.lamp.castShadow = false;
    game.gfx.eventLights.register(this.lamp); // shared event light (render/EventLight): no extra per-pixel light
  }

  debug() {
    const p = this.game.player.position;
    let nearest = Infinity;
    for (const b of this.beams) nearest = Math.min(nearest, Math.hypot(p.x - b.x, p.z - b.z));
    const lh = this.beams[0];
    return {
      beams: this.beams.length, draws: 3, conesVisible: this.cones.visible,
      tod: +this.game.gfx.timeOfDay.toFixed(2), night: +this.game.gfx.night.toFixed(2),
      fade: +this.fade.toFixed(2), nearest: +nearest.toFixed(1),
      lighthouse: { x: LH_X, z: LH_Z, y: +lh.y.toFixed(1), azimuthDeg: +(((this.game.time * lh.speed) % (Math.PI * 2)) * 180 / Math.PI).toFixed(0) },
      club: { x: CLUB_CX, z: CLUB_CZ, spots: 4 }, downtownSpots: 4,
    };
  }

  // ---------- static structures: lighthouse + 8 fixtures, one merged mesh ----------
  private buildStatic(lhY: number) {
    const parts: THREE.BufferGeometry[] = [];
    // Rock plinth.
    parts.push(tint(new THREE.CylinderGeometry(3.6, 4.8, 2.2, 12).translate(LH_X, lhY + 1.0, LH_Z), 0x5a5750));
    parts.push(tint(new THREE.BoxGeometry(9, 0.7, 9).translate(LH_X, lhY + 0.35, LH_Z), 0x6e6a60));
    // Six striped bands, tapering from 2.55 m to 1.85 m radius.
    for (let i = 0; i < LH_BANDS; i++) {
      const r0 = 2.55 - (i / LH_BANDS) * 0.7, r1 = 2.55 - ((i + 1) / LH_BANDS) * 0.7;
      parts.push(tint(new THREE.CylinderGeometry(r1, r0, LH_BAND_H, 14)
        .translate(LH_X, lhY + 2.1 + (i + 0.5) * LH_BAND_H, LH_Z), i % 2 ? 0xc8262c : 0xf2ead8));
    }
    const top = lhY + 2.1 + LH_BANDS * LH_BAND_H;
    // Gallery deck + railing ring and posts.
    parts.push(tint(new THREE.CylinderGeometry(2.9, 2.9, 0.35, 14).translate(LH_X, top + 0.18, LH_Z), 0x3a3c40));
    parts.push(tint(new THREE.TorusGeometry(2.65, 0.07, 6, 22).rotateX(Math.PI / 2).translate(LH_X, top + 1.2, LH_Z), 0x1a1c20));
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2;
      parts.push(tint(new THREE.CylinderGeometry(0.06, 0.06, 1.05, 5)
        .translate(LH_X + Math.cos(a) * 2.65, top + 0.7, LH_Z + Math.sin(a) * 2.65), 0x1a1c20));
    }
    // Lamp room (bright, unlit-looking at night) and red dome roof.
    parts.push(tint(new THREE.CylinderGeometry(1.75, 1.75, 2.6, 12).translate(LH_X, top + 1.65, LH_Z), 0xfff2b0));
    parts.push(tint(new THREE.CylinderGeometry(2.1, 2.1, 0.25, 12).translate(LH_X, top + 3.05, LH_Z), 0x8a1f24));
    parts.push(tint(new THREE.ConeGeometry(2.15, 1.7, 12).translate(LH_X, top + 3.95, LH_Z), 0xc8262c));
    parts.push(tint(new THREE.SphereGeometry(0.28, 8, 6).translate(LH_X, top + 4.9, LH_Z), 0xffd34d));
    // Searchlight fixtures: pole, base, tilted head and bright lens.
    for (const b of this.beams.slice(1)) {
      const gy = b.y - 5.2;
      parts.push(tint(new THREE.CylinderGeometry(0.32, 0.45, 5.0, 10).translate(b.x, gy + 2.5, b.z), 0x39434e));
      parts.push(tint(new THREE.CylinderGeometry(1.05, 1.3, 0.35, 12).translate(b.x, gy + 0.18, b.z), 0x2b3a4a));
      const head = tint(new THREE.BoxGeometry(0.95, 0.65, 1.25).rotateX(-0.55).rotateY(b.baseYaw)
        .translate(b.x, b.y - 0.55, b.z), 0x20242c);
      parts.push(head);
      const fx = Math.sin(b.baseYaw) * Math.cos(0.55), fz = Math.cos(b.baseYaw) * Math.cos(0.55);
      parts.push(tint(new THREE.SphereGeometry(0.30, 8, 6).translate(b.x + fx * 0.72, b.y - 0.55 + 0.42, b.z + fz * 0.72),
        b.lighthouse ? 0xffffff : (b.r > 0.9 && b.g < 0.5 ? 0xff5aa8 : b.b > 0.9 ? 0x7ee7ff : 0xffe9a0)));
    }
    const mesh = new THREE.Mesh(mergeGeometries(parts, false)!, new THREE.MeshStandardMaterial({
      vertexColors: true, roughness: 0.72, metalness: 0.25,
    }));
    mesh.name = 'beams-static';
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    this.game.gfx.scene.add(mesh);
  }

  // ---------- all cones, one InstancedMesh ----------
  private buildCones() {
    const geo = new THREE.ConeGeometry(1, 1, 22, 5, true);
    geo.rotateX(-Math.PI / 2); // apex -> -Z, base -> +Z
    geo.translate(0, 0, 0.5); // apex at origin, base at z = 1
    const fades = new Float32Array(this.beams.length);
    const cols = new Float32Array(this.beams.length * 3);
    this.beams.forEach((b, i) => { cols[i * 3] = b.r; cols[i * 3 + 1] = b.g; cols[i * 3 + 2] = b.b; });
    this.fadeAttr = new THREE.InstancedBufferAttribute(fades, 1).setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute('aFade', this.fadeAttr);
    geo.setAttribute('aCol', new THREE.InstancedBufferAttribute(cols, 3));
    const mat = new THREE.ShaderMaterial({
      uniforms: { uTime: { value: 0 } },
      vertexShader: /* glsl */ `
        attribute float aFade;
        attribute vec3 aCol;
        varying float vAxial; varying float vFade; varying vec3 vCol;
        varying vec3 vNorm; varying vec3 vView;
        void main(){
          vAxial = position.z; // 0 at the emitter, 1 at the far rim
          vFade = aFade; vCol = aCol;
          vec4 mv = modelViewMatrix * instanceMatrix * vec4(position, 1.0);
          vNorm = normalize(mat3(modelViewMatrix) * mat3(instanceMatrix) * normal);
          vView = normalize(-mv.xyz);
          gl_Position = projectionMatrix * mv;
        }`,
      fragmentShader: /* glsl */ `
        uniform float uTime;
        varying float vAxial; varying float vFade; varying vec3 vCol;
        varying vec3 vNorm; varying vec3 vView;
        void main(){
          float axial = pow(1.0 - vAxial, 1.35); // bright at the source, soft at the rim
          float facing = abs(dot(normalize(vNorm), normalize(vView)));
          float edge = 0.30 + 0.70 * smoothstep(0.0, 0.65, facing); // fade the silhouette
          float shimmer = 0.93 + 0.07 * sin(uTime * 2.6 - vAxial * 16.0);
          float a = axial * edge * shimmer * vFade;
          if (a < 0.004) discard;
          gl_FragColor = vec4(vCol * a * 2.4, a);
        }`,
      transparent: true, depthWrite: false, fog: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide,
    });
    this.cones = new THREE.InstancedMesh(geo, mat, this.beams.length);
    this.cones.name = 'beams-cones';
    this.cones.frustumCulled = false;
    this.cones.renderOrder = 9;
    this.cones.visible = false;
    this.cones.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.dummy.position.set(0, -999, 0); this.dummy.scale.set(0.001, 0.001, 1); this.dummy.rotation.set(0, 0, 0);
    this.dummy.updateMatrix();
    for (let i = 0; i < this.beams.length; i++) this.cones.setMatrixAt(i, this.dummy.matrix);
    this.cones.instanceMatrix.needsUpdate = true;
    this.game.gfx.scene.add(this.cones);
  }

  update(dt: number) {
    if (dt <= 0) return;
    const g = this.game, p = g.player.position;
    const nightFade = THREE.MathUtils.clamp((g.gfx.night - 0.2) / 0.5, 0, 1);
    if (nightFade <= 0) {
      if (this.fade !== 0 || this.cones.visible) { this.fade = 0; this.cones.visible = false; this.lamp.intensity = 0; }
      this.announced = false;
      return;
    }
    let anyVisible = false, lhFade = 0, nearest = Infinity;
    const t = g.time;
    for (let i = 0; i < this.beams.length; i++) {
      const b = this.beams[i];
      const d = Math.hypot(p.x - b.x, p.z - b.z);
      nearest = Math.min(nearest, d);
      const prox = THREE.MathUtils.clamp((MAX_DIST - d) / 50, 0, 1);
      const f = nightFade * prox;
      if (f > 0.01) {
        anyVisible = true;
        if (b.lighthouse) {
          lhFade = f;
          const az = t * b.speed;
          const el = b.elev + Math.sin(t * 0.7) * b.elevAmp;
          this.dir.set(Math.cos(az) * Math.cos(el), Math.sin(el), Math.sin(az) * Math.cos(el));
        } else {
          const az = b.baseYaw + Math.sin(t * b.speed + b.phase) * b.sweep;
          const el = b.elev + Math.sin(t * b.speed * 0.7 + b.phase * 2.1) * b.elevAmp;
          this.dir.set(Math.sin(az) * Math.cos(el), Math.sin(el), Math.cos(az) * Math.cos(el));
        }
        this.quat.setFromUnitVectors(this.zAxis, this.dir);
        this.dummy.position.set(b.x, b.y, b.z);
        this.dummy.quaternion.copy(this.quat);
        this.dummy.scale.set(b.radius, b.radius, b.len);
        this.dummy.updateMatrix();
        this.cones.setMatrixAt(i, this.dummy.matrix);
      } else {
        // Park off-screen so a zero-fade instance never flashes a stale matrix.
        this.dummy.position.set(0, -999, 0); this.dummy.quaternion.identity();
        this.dummy.scale.set(0.001, 0.001, 1); this.dummy.updateMatrix();
        this.cones.setMatrixAt(i, this.dummy.matrix);
      }
      (this.fadeAttr.array as Float32Array)[i] = f;
    }
    this.fadeAttr.needsUpdate = true;
    this.cones.instanceMatrix.needsUpdate = true;
    this.cones.visible = anyVisible;
    this.fade = nightFade;
    (this.cones.material as THREE.ShaderMaterial).uniforms.uTime.value = t;
    // Lamp glow breathes as the beam sweeps past the horizon.
    this.lamp.intensity = lhFade * (900 + 500 * Math.sin(t * 1.9));
    if (!this.announced && nightFade > 0.5 && nearest < 350) {
      this.announced = true;
      g.bus.emit('toast', { big: 'LIGHTHOUSE BEAMS', small: 'A striped tower and eight searchlights sweep the night' });
    }
  }
}

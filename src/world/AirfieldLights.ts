import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { mats } from '../render/Mats';
import { globalUniforms } from '../render/Gfx';

/**
 * S1397 - Airfield lights you can land by. The Havoc Bay airport (runway
 * x=700, z -160..470, approach from the north) gets a real night light
 * system: warm edge lights, green threshold, red far end, blue taxiway
 * edge, a flashing approach-light row, a 4-unit PAPI on the glide slope
 * and a lit windsock - all in ONE THREE.Points draw with per-vertex
 * colours, brightness gated by globalUniforms.uNight and the approach
 * flash wave computed in the vertex shader from uTime. Plus one merged
 * hardware mesh (posts, PAPI bar, approach masts, windsock pole) and one
 * rotating windsock: 3 draw calls total, off by day.
 */
const CX = 700, Z0 = -160, Z1 = 470, W = 46;
const TWX = CX + W / 2 + 40; // taxiway centreline (763), from Landmarks.ts
const PAPI_X = CX + 30, PAPI_Z = Z0 + 60; // PAPI bar, left of runway on approach
const SOCK_X = CX + 38, SOCK_Z = Z0 - 28;
const NEAR = 1300;

const WARM = [1.0, 0.82, 0.55];
const GREEN = [0.25, 1.0, 0.35];
const RED = [1.0, 0.12, 0.1];
const BLUE = [0.25, 0.55, 1.0];
const WHITE = [1.0, 1.0, 0.95];
const SOCK_LAMP = [1.0, 0.85, 0.6];

interface Pt { x: number; y: number; z: number; col: number[]; kind: number; size: number; phase: number; }

export class AirfieldLights implements System {
  static anchor = { x: CX, z: 155, r: 420 };
  private group = new THREE.Group();
  private points: THREE.Points | null = null;
  private mat: THREE.ShaderMaterial | null = null;
  private sock: THREE.Group | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private colAttr: THREE.BufferAttribute | null = null;
  private papiIdx: number[] = [];
  private sockMat: THREE.Material | null = null;
  private override: 'auto' | 'on' | 'off' = 'auto';
  private t = 0;
  private disposed = false;
  private blip = { x: CX, z: Z0 - 30, color: '#ffd98a', size: 9 };

  constructor(private game: Game) {
    (game as any).airfieldLights = this;
    this.group.name = 'airfield-lights';
    this.game.gfx.scene.add(this.group);
    this.build();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
  }

  private build() {
    const pts: Pt[] = [];
    const add = (x: number, y: number, z: number, col: number[], kind = 0, size = 1.3, phase = 0) =>
      pts.push({ x, y, z, col, kind, size, phase });
    // Warm runway edge lights every 30 m, both sides.
    for (let z = Z0; z <= Z1 + 0.1; z += 30) for (const s of [-1, 1]) add(CX + s * (W / 2 + 1), 0.9, z, WARM, 0, 1.3);
    // Green threshold bar (approach end, z0) and red far-end bar.
    for (let x = -W / 2 + 2; x <= W / 2 - 2 + 0.01; x += 3) { add(CX + x, 0.9, Z0 - 1, GREEN, 0, 1.5); add(CX + x, 0.9, Z1 + 1, RED, 0, 1.5); }
    // Blue taxiway edge, both sides of the parallel plus the three links.
    for (let z = Z0 + 40; z <= Z1 - 40 + 0.1; z += 30) for (const s of [-1, 1]) add(TWX + s * 11, 0.9, z, BLUE, 0, 1.2);
    for (const z of [Z0 + 40, (Z0 + Z1) / 2, Z1 - 40]) for (let x = CX + W / 2; x <= TWX + 10; x += 10) add(x, 0.9, z, BLUE, 0, 1.1);
    // Approach-light row: pairs every 30 m out to 240 m, flash wave in the shader.
    for (let i = 1; i <= 8; i++) {
      const z = Z0 - 30 * i;
      for (const s of [-1, 1]) add(CX + s * 14, 1.4, z, WHITE, 1, 2.0, i);
      if (i === 7) add(CX, 2.4, z, WHITE, 1, 2.4, i); // centre high-intensity pair
    }
    // PAPI: 4 units, 3 m apart along x, y 1.0. Colours updated on CPU by glide angle.
    for (let i = 0; i < 4; i++) { this.papiIdx.push(pts.length); add(PAPI_X + i * 3, 1.0, PAPI_Z, RED, 2, 1.9, i); }
    // Lit windsock lamp on top of the pole.
    add(SOCK_X, 9.6, SOCK_Z, SOCK_LAMP, 0, 1.4);

    // --- one Points draw, all lights -----------------------------------
    const pos = new Float32Array(pts.length * 3), col = new Float32Array(pts.length * 3);
    const kind = new Float32Array(pts.length), size = new Float32Array(pts.length), phase = new Float32Array(pts.length);
    pts.forEach((p, i) => {
      pos.set([p.x, p.y, p.z], i * 3); col.set(p.col, i * 3);
      kind[i] = p.kind; size[i] = p.size; phase[i] = p.phase;
    });
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    this.colAttr = new THREE.BufferAttribute(col, 3);
    geo.setAttribute('aCol', this.colAttr);
    geo.setAttribute('aKind', new THREE.BufferAttribute(kind, 1));
    geo.setAttribute('aSize', new THREE.BufferAttribute(size, 1));
    geo.setAttribute('aPhase', new THREE.BufferAttribute(phase, 1));
    this.mat = new THREE.ShaderMaterial({
      transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, fog: false,
      uniforms: { uNight: globalUniforms.uNight, uTime: globalUniforms.uTime, uPR: { value: this.game.gfx.renderer.getPixelRatio() }, uForce: { value: 0 } },
      vertexShader: `
        attribute vec3 aCol; attribute float aKind; attribute float aSize; attribute float aPhase;
        uniform float uNight, uTime, uPR, uForce;
        varying vec3 vCol; varying float vBright;
        void main() {
          float gate = max(smoothstep(0.02, 0.25, uNight), uForce);
          float b = gate;
          if (aKind > 0.5 && aKind < 1.5) { // approach row: flash wave travelling from far end to threshold
            float pulse = 0.5 + 0.5 * cos(6.2831 * (uTime * 0.55 - aPhase * 0.16));
            b *= 0.18 + 0.82 * pow(pulse, 3.0);
          }
          vBright = b; vCol = aCol;
          vec4 mv = modelViewMatrix * vec4(position, 1.0);
          gl_Position = projectionMatrix * mv;
          // Fixed floor size keeps every lamp readable from 1 km; world-scaled term swells it up close. Small on purpose:
          // from downtown the row must read as a string of lamps, not merge into one white bar.
          gl_PointSize = clamp(aSize * uPR * (2.6 + 420.0 / max(1.0, -mv.z)), 2.0, 40.0);
        }`,
      fragmentShader: `
        varying vec3 vCol; varying float vBright;
        void main() {
          if (vBright < 0.03) discard;
          float d = length(gl_PointCoord - 0.5);
          if (d > 0.5) discard;
          float core = 1.1 + 1.6 * smoothstep(0.35, 0.0, d);
          float a = smoothstep(0.5, 0.08, d);
          gl_FragColor = vec4(vCol * core * vBright * 1.7, a * vBright);
        }`,
    });
    this.points = new THREE.Points(geo, this.mat);
    this.points.name = 'airfield-lights-points';
    this.points.frustumCulled = false;
    this.points.renderOrder = 8;
    this.points.visible = false;
    this.group.add(this.points);

    // --- one merged static hardware mesh: posts, PAPI bar, approach masts, windsock pole ---
    const parts: THREE.BufferGeometry[] = [];
    const push = (g: THREE.BufferGeometry) => { parts.push(g.toNonIndexed()); };
    const post = (x: number, z: number, h: number, r = 0.12) => push(new THREE.CylinderGeometry(r, r * 1.3, h, 6).translate(x, h / 2, z));
    for (let z = Z0; z <= Z1 + 0.1; z += 30) for (const s of [-1, 1]) post(CX + s * (W / 2 + 1), z, 0.9);
    for (let x = -W / 2 + 2; x <= W / 2 - 2 + 0.01; x += 3) { post(CX + x, Z0 - 1, 0.9); post(CX + x, Z1 + 1, 0.9); }
    for (let z = Z0 + 40; z <= Z1 - 40 + 0.1; z += 30) for (const s of [-1, 1]) post(TWX + s * 11, z, 0.9);
    for (let i = 1; i <= 8; i++) { const z = Z0 - 30 * i; for (const s of [-1, 1]) post(CX + s * 14, z, 1.4, 0.16); if (i === 7) post(CX, z, 2.4, 0.16); }
    push(new THREE.BoxGeometry(4 * 3 + 1.6, 0.5, 0.5).translate(PAPI_X + 4.5, 0.75, PAPI_Z)); // PAPI bar
    for (let i = 0; i < 4; i++) post(PAPI_X + i * 3, PAPI_Z, 1.0, 0.1);
    push(new THREE.CylinderGeometry(0.14, 0.18, 9.2, 8).translate(SOCK_X, 4.6, SOCK_Z)); // windsock pole
    const merged = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (merged) {
      const hw = new THREE.Mesh(merged, mats.std({ color: 0x9aa0a6, roughness: 0.6, metalness: 0.5 }));
      hw.name = 'airfield-lights-hardware';
      hw.castShadow = false;
      this.group.add(hw);
    }

    // --- windsock: one merged striped cone on a pivot that weathervanes ---
    const segs: THREE.BufferGeometry[] = [];
    for (let i = 0; i < 4; i++) {
      const r0 = 0.62 - i * 0.11, r1 = 0.62 - (i + 1) * 0.11;
      segs.push(new THREE.CylinderGeometry(r1, r0, 0.95, 12, 1, true).rotateZ(Math.PI / 2).translate(0.5 + i * 0.95, 0, 0).toNonIndexed());
    }
    const sockGeo = mergeGeometries(segs, false);
    segs.forEach((g) => g.dispose());
    if (sockGeo) {
      const sockMat = mats.unique({ vertexColors: true, roughness: 0.8, side: THREE.DoubleSide });
      this.sockMat = sockMat;
      const paint = sockGeo.getAttribute('position');
      const cols = new Float32Array(paint.count * 3);
      for (let i = 0; i < paint.count; i++) {
        const seg = Math.min(3, Math.floor(paint.getX(i) / 0.95));
        const c = seg % 2 ? [1, 1, 1] : [1, 0.45, 0.1];
        cols.set(c, i * 3);
      }
      sockGeo.setAttribute('color', new THREE.BufferAttribute(cols, 3));
      const sockMesh = new THREE.Mesh(sockGeo, sockMat);
      const pivot = new THREE.Group();
      pivot.position.set(SOCK_X, 9.0, SOCK_Z);
      pivot.add(sockMesh);
      this.group.add(pivot);
      this.sock = pivot;
    }
  }

  private updatePapi(cam: THREE.Vector3) {
    if (!this.colAttr) return;
    const ahead = PAPI_Z - cam.z; // approach is from the north (smaller z)
    let changed = false;
    for (let i = 0; i < this.papiIdx.length; i++) {
      const idx = this.papiIdx[i];
      let white = false;
      if (ahead > 15) {
        const el = Math.atan2(cam.y - 1.0, ahead) * 57.2958;
        white = el > 2.9 + i * 0.35; // 3-degree glide slope, 4-light sequence
      }
      const want = white ? [1.0, 0.95, 0.85] : [1.0, 0.06, 0.05];
      const a = this.colAttr;
      if (a.getX(idx) !== want[0] || a.getY(idx) !== want[1]) {
        a.setXYZ(idx, want[0], want[1], want[2]); changed = true;
      }
    }
    if (changed) this.colAttr.needsUpdate = true;
  }

  update(dt: number) {
    if (this.disposed) return;
    this.t += dt;
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - 155;
    if (dx * dx + dz * dz > NEAR * NEAR) { this.setHud(''); return; }
    const force = this.override === 'on' ? 1 : this.override === 'off' ? 0 : 0;
    if (this.mat) this.mat.uniforms.uForce.value = force;
    const lit = force === 1 || (force === 0 && this.override === 'auto' && globalUniforms.uNight.value > 0.03);
    if (this.points) this.points.visible = lit;
    if (lit) this.updatePapi(cam);
    if (this.sock) {
      // Weathervane: slow swing about north-north-east, droop with age of the gust.
      this.sock.rotation.y = 0.5 + 0.35 * Math.sin(this.t * 0.11) + 0.1 * Math.sin(this.t * 0.9);
      this.sock.rotation.z = -0.28 + 0.12 * Math.sin(this.t * 1.7);
    }
    // Offer at the threshold: toggle the lights (auto / forced on / forced off).
    const p = this.game.player.position;
    if (!this.game.player.vehicle && !this.game.dead && (p.x - CX) ** 2 + (p.z - (Z0 - 6)) ** 2 < 49) {
      (this.game as any).interact?.offer({
        id: 'airfield-lights-toggle', x: CX, y: 1, z: Z0 - 6, r: 7, priority: 3,
        label: `Airfield lights: ${this.override === 'auto' ? 'AUTO - tap to force on' : this.override === 'on' ? 'FORCED ON - tap for auto' : 'OFF - tap to force on'}`,
        act: () => {
          this.override = this.override === 'auto' ? 'on' : this.override === 'on' ? 'auto' : 'on';
          this.game.hud.toast('AIRFIELD LIGHTS', this.override === 'auto' ? 'Automatic (night only)' : 'Forced on');
        },
      });
    }
    // PAPI guidance while flying the approach (camera high, north of the PAPI).
    let hud = '';
    if (lit && cam.y > 12 && cam.z < PAPI_Z - 15 && Math.abs(cam.x - CX) < 220) {
      const ahead = PAPI_Z - cam.z;
      const el = Math.atan2(cam.y - 1.0, ahead) * 57.2958;
      const white = el > 2.9 ? Math.min(4, 1 + Math.floor((el - 2.9) / 0.35)) : 0;
      hud = white === 0 ? 'PAPI: LOW - climb' : white === 4 ? 'PAPI: HIGH - descend' : white === 2 ? 'PAPI: ON GLIDE SLOPE' : 'PAPI: HIGH - descend';
    }
    this.setHud(hud);
    if (lit) this.game.frameBlips.push(this.blip);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  debug() {
    return {
      active: this.override !== 'off',
      visible: this.points?.visible ?? false,
      lights: this.points ? this.points.geometry.attributes.position.count : 0,
      override: this.override,
      night: +globalUniforms.uNight.value.toFixed(2),
    };
  }

  dispose() {
    this.disposed = true;
    this.hud?.remove();
    this.game.gfx.scene.remove(this.group);
    this.sockMat?.dispose();
    this.group.traverse((o) => {
      if ((o as THREE.Mesh).isMesh) (o as THREE.Mesh).geometry.dispose();
      if ((o as THREE.Points).isPoints) {
        const pts = o as THREE.Points;
        pts.geometry.dispose();
        (pts.material as THREE.Material).dispose();
      }
    });
    delete (this.game as any).airfieldLights;
  }
}

/**
 * S271 - Canal and bridges PBR realism upgrade: wet-stone bank and parapet overlays (not the road decks: that hid the lane paint) and iron
 * railings + mooring bollards for the storm canal at z = -287 and its 11 bridges
 * (geometry from Canal.ts: deck top y ~ -0.03, parapets at x +/- 13.3 from each
 * road centre, CANAL half-width 15, ends at +/-478.5). The existing trough, water
 * and colliders are untouched: this system only adds overlay patches (fading
 * 92-120 m, wet-darkening with globalUniforms.uWet) plus two instanced iron
 * kits and shader-baked lamp pools on the wet decks. Textures are the already
 * credited on-disk CC0 sets (concrete_pavement = wet stone, corrugated_iron
 * reserved for the iron tint check); if the stone files fail to load the patch
 * layer hides and the procedural railings / bollards still stand. Underpasses
 * at x = -82 and x = 164 get a hold-E lamp/bollard maintenance job.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { Assets } from '../render/Assets';
import { globalUniforms } from '../render/Gfx';
import { baseHook, hook, wetHook, worldUVHook } from './Materials';
import { CANAL, PITCH, HALF, ROAD, SIDEWALK, SLAB } from './Layout';
import type { Game, System } from '../core/Game';
import { mats } from '../render/Mats';

const FADE_NEAR = 92, FADE_FAR = 120;
const CZ = CANAL.z; // -287
const X0 = -478.5, X1 = 478.5;
const W = ROAD + SIDEWALK * 2; // bridge width 27, parapet offset W/2 - 0.2 = 13.3
const UNDERPASSES = [-82, 164];
const IRON = 0x2e3a44, RUST = 0x7a4a2a, HEAD = 0xffd98a;

function mulberry(seed: number) {
  let a = seed >>> 0;
  return () => { a |= 0; a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

function paint(g: THREE.BufferGeometry, color: number): THREE.BufferGeometry {
  const c = new THREE.Color(color);
  const n = g.attributes.position.count;
  const col = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { col[i * 3] = c.r; col[i * 3 + 1] = c.g; col[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  return g;
}
/** Flat ground patch (xz), y up, with a baked vertex colour for the stone kit. */
function patch(w: number, d: number, x: number, y: number, z: number, color: number): THREE.BufferGeometry {
  const g = new THREE.PlaneGeometry(w, d); g.rotateX(-Math.PI / 2); g.translate(x, y, z);
  return paint(g, color);
}
/** Dark wet puddle disc on a flat surface. */
function puddle(x: number, y: number, z: number, rx: number, rz: number): THREE.BufferGeometry {
  const g = new THREE.CircleGeometry(1, 18); g.rotateX(-Math.PI / 2); g.scale(rx, 1, rz); g.translate(x, y, z);
  return paint(g, 0.32);
}
function box(w: number, h: number, d: number, x: number, y: number, z: number, color: number): THREE.BufferGeometry {
  const g = new THREE.BoxGeometry(w, h, d); g.translate(x, y, z); return paint(g, color);
}
function fadeHook() {
  return (s: THREE.WebGLProgramParametersWithUniforms) => {
    s.fragmentShader = s.fragmentShader.replace('#include <map_fragment>', `#include <map_fragment>
      diffuseColor.a *= smoothstep(${FADE_FAR.toFixed(1)}, ${FADE_NEAR.toFixed(1)}, length(cameraPosition - vHbW)) * 0.95;`);
  };
}
/** Warm lamp pools baked into the stone shader near each bridge lamp post (no extra draw). */
function lampGlowHook(lamps: { x: number; z: number }[], boost: { value: number }) {
  return (s: THREE.WebGLProgramParametersWithUniforms) => {
    s.uniforms.uLamps = { value: lamps.map((l) => new THREE.Vector2(l.x, l.z)) };
    s.uniforms.uLampBoost = boost;
    s.fragmentShader = s.fragmentShader
      .replace('#include <common>', `#include <common>
        uniform vec2 uLamps[${lamps.length}]; uniform float uLampBoost;`)
      .replace('#include <map_fragment>', `#include <map_fragment>
      {
        float hbGlow = 0.0;
        for (int i = 0; i < ${lamps.length}; i++) {
          float hbD = distance(vHbW.xz, uLamps[i]);
          hbGlow += smoothstep(9.0, 0.5, hbD);
        }
        diffuseColor.rgb += vec3(1.0, 0.72, 0.38) * hbGlow * (0.10 + 0.55 * uNight) * (0.8 + 0.8 * uLampBoost);
      }`);
  };
}
function tex(name: string, kind: string, srgb: boolean) { return Assets.texture(`assets/textures/${name}/${name}_${kind}_1k.jpg`, { srgb, aniso: 4 }); }

export class CanalPbr implements System {
  private root = new THREE.Group();
  private stone!: THREE.Mesh;
  private railings!: THREE.InstancedMesh;
  private poles!: THREE.InstancedMesh;
  private texturesOk = true;
  private checked = false;
  private lastWet = 0;
  private boost = { value: 0 };
  private lamps: { x: number; z: number }[] = [];
  private hint = document.createElement('div');
  private mode: 'none' | 'maintain' = 'none';
  private holdT = 0; private target = -82; private cool = new Map<number, number>();
  private visible = false;

  constructor(private game: Game) {
    (game as any).canalPbr = this;
    this.root.name = 'canal-pbr'; game.gfx.scene.add(this.root);
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffe9b0;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    this.buildLamps();
    try { this.buildStone(); } catch { this.texturesOk = false; }
    this.buildRailings(); this.buildPoles();
    fetch('/assets/textures/concrete_pavement/concrete_pavement_diff_1k.jpg').then((r) => { r.body?.cancel(); this.checked = true; if (!r.ok) this.texturesOk = false; }).catch(() => { this.checked = true; this.texturesOk = false; });
  }

  debug() {
    const p = this.game.player.position;
    return { active: this.mode !== 'none', visible: this.visible, bridges: HALF * 2 - 1,
      loaded: this.checked ? (this.texturesOk ? 3 : 0) : -1, wet: +globalUniforms.uWet.value.toFixed(2),
      lamps: this.lamps.length, maintaining: this.mode === 'maintain', playerDist: +Math.hypot(Math.max(X0, Math.min(X1, p.x)) - p.x, p.z - CZ).toFixed(1) };
  }

  private buildLamps() {
    for (let k = -HALF + 1; k < HALF; k++) {
      const x = k * PITCH;
      // one lamp per bridge end, alternating parapet side
      this.lamps.push({ x: x + (k % 2 === 0 ? -1 : 1) * (W / 2 - 0.2), z: CANAL.z - CANAL.half + 1.5 });
      this.lamps.push({ x: x + (k % 2 === 0 ? 1 : -1) * (W / 2 - 0.2), z: CANAL.z + CANAL.half - 1.5 });
    }
  }

  private buildStone() {
    const parts: THREE.BufferGeometry[] = [];
    const rng = mulberry(271);
    for (let k = -HALF + 1; k < HALF; k++) {
      const x = k * PITCH;
      for (const s of [-1, 1]) {
        parts.push(patch(0.5, CANAL.half * 2 + 1, x + s * (W / 2 - 0.2), SLAB + 0.96, CZ, 0xe8e8e8)); // parapet cap
      }
      for (let i = 0; i < 3; i++) parts.push(puddle(x + (rng() - 0.5) * 12, 0.028, CZ + (rng() - 0.5) * 20, 0.9 + rng() * 1.1, 0.7 + rng() * 0.9));
    }
    // bank strips between bridge gaps
    let seg = X0;
    for (let k = -HALF + 1; k < HALF; k++) {
      const bx0 = k * PITCH - W / 2, bx1 = k * PITCH + W / 2;
      if (bx0 - seg > 1) {
        const cx = (seg + bx0) / 2;
        for (const s of [-1, 1]) parts.push(patch(bx0 - seg, 4.4, cx, 0.20, CZ + s * (CANAL.half + 2.2), 0xffffff));
        for (let i = 0; i < 2; i++) parts.push(puddle(seg + 4 + rng() * Math.max(2, bx0 - seg - 8), 0.205, CZ + (rng() < 0.5 ? -1 : 1) * (CANAL.half + 2.2), 0.8 + rng(), 0.6 + rng() * 0.6));
      }
      seg = bx1;
    }
    if (X1 - seg > 1) {
      for (const s of [-1, 1]) parts.push(patch(X1 - seg, 4.4, (seg + X1) / 2, 0.20, CZ + s * (CANAL.half + 2.2), 0xffffff));
    }
    const mat = hook(new THREE.MeshStandardMaterial({
      map: tex('concrete_pavement', 'diff', true), normalMap: tex('concrete_pavement', 'nor_gl', false),
      roughnessMap: tex('concrete_pavement', 'rough', false), vertexColors: true,
      roughness: 1, metalness: 0.05, transparent: true, depthWrite: false,
      polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
    }), 'canal-pbr-stone-v1', baseHook, worldUVHook(1 / 4), lampGlowHook(this.lamps, this.boost), fadeHook(), wetHook(1.3));
    const g = mergeGeometries(parts)!; parts.forEach((p) => p.dispose());
    this.stone = new THREE.Mesh(g, mat);
    this.stone.name = 'canal-pbr-stone'; this.stone.renderOrder = 3; this.stone.receiveShadow = true; this.stone.frustumCulled = false;
    this.root.add(this.stone);
  }

  private buildRailings() {
    // one 2 m railing run: two posts + two horizontal rails, along z
    const run = mergeGeometries([
      box(0.09, 0.95, 0.09, 0, 0.48, -1, IRON), box(0.09, 0.95, 0.09, 0, 0.48, 1, IRON),
      box(0.07, 0.07, 2.1, 0, 0.92, 0, IRON), box(0.07, 0.07, 2.1, 0, 0.55, 0, IRON),
    ])!;
    const count = (HALF * 2 - 1) * 2 * 16;
    this.railings = new THREE.InstancedMesh(run, mats.std({ vertexColors: true, roughness: 0.45, metalness: 0.8 }), count);
    this.railings.name = 'canal-pbr-railings'; this.railings.castShadow = true; this.railings.frustumCulled = false;
    const m = new THREE.Matrix4();
    let i = 0;
    for (let k = -HALF + 1; k < HALF; k++) {
      const x = k * PITCH;
      for (const s of [-1, 1]) {
        const px = x + s * (W / 2 - 0.2);
        for (let r = 0; r < 16; r++) { m.makeTranslation(px, SLAB + 0.95, CZ - CANAL.half - 0.5 + 1 + r * 2); this.railings.setMatrixAt(i++, m); }
      }
    }
    this.railings.instanceMatrix.needsUpdate = true; this.root.add(this.railings);
  }

  private buildPoles() {
    // one geometry, two uses: bollards (scale 1) and lamp posts (tall scale)
    const geo = mergeGeometries([
      box(0.85, 0.18, 0.85, 0, 0.09, 0, RUST),
      (() => { const g = new THREE.CylinderGeometry(0.3, 0.42, 0.85, 10); g.translate(0, 0.6, 0); return paint(g, RUST); })(),
      (() => { const g = new THREE.SphereGeometry(0.26, 10, 7); g.translate(0, 1.12, 0); return paint(g, HEAD); })(),
    ])!;
    const spots: { x: number; z: number; tall: boolean }[] = [];
    for (let x = -470; x <= 470; x += 16) {
      if (Math.abs(Math.round(x / PITCH) * PITCH - x) < 14) continue; // clear of bridge parapets
      spots.push({ x, z: CZ - CANAL.half - 1.5, tall: false });
      spots.push({ x: x + 8, z: CZ + CANAL.half + 1.5, tall: false });
    }
    for (const l of this.lamps) spots.push({ ...l, tall: true });
    this.poles = new THREE.InstancedMesh(geo, mats.std({ vertexColors: true, roughness: 0.55, metalness: 0.55 }), spots.length);
    this.poles.name = 'canal-pbr-poles'; this.poles.castShadow = true; this.poles.frustumCulled = false;
    const m = new THREE.Matrix4(), q = new THREE.Quaternion(), sc = new THREE.Vector3(), pos = new THREE.Vector3();
    spots.forEach((sp, i) => {
      pos.set(sp.x, sp.tall ? SLAB + 0.95 : SLAB, sp.z);
      sc.set(sp.tall ? 0.55 : 1, sp.tall ? 3.4 : 1, sp.tall ? 0.55 : 1);
      m.compose(pos, q, sc); this.poles.setMatrixAt(i, m);
    });
    this.poles.instanceMatrix.needsUpdate = true; this.root.add(this.poles);
  }

  private setHint(text: string) { if (this.hint.textContent !== text) this.hint.textContent = text; this.hint.style.opacity = text ? '1' : '0'; }

  update(dt: number) {
    if (dt <= 0) return;
    const p = this.game.player.position;
    const nearX = Math.max(X0, Math.min(X1, p.x));
    this.visible = Math.hypot(nearX - p.x, p.z - CZ) < 600;
    this.root.visible = this.visible;
    if (this.stone) this.stone.visible = this.texturesOk;
    const wet = globalUniforms.uWet.value;
    if (Math.abs(wet - this.lastWet) > 0.1) this.lastWet = wet;
    if (!this.visible) { this.setHint(''); this.mode = 'none'; return; }
    this.boost.value = Math.max(0, this.boost.value - dt * 0.5);
    const now = this.game.time;
    for (const [k, t] of this.cool) if (t <= now) this.cool.delete(k);
    if (this.mode === 'maintain') { this.updateMaintain(dt); return; }
    // underpass maintenance prompts (on foot)
    let hint = '';
    if (!this.game.player.vehicle) {
      for (const ux of UNDERPASSES) {
        if (this.cool.has(ux)) continue;
        if (Math.hypot(p.x - ux, p.z - CZ) < 9) {
          hint = `Hold E - maintain underpass lamps and bollards at x=${ux} (pay 25-60 dollars)`;
          if (this.game.input.pressed('KeyE')) { this.mode = 'maintain'; this.target = ux; this.holdT = 0; this.boost.value = 1; }
          break;
        }
      }
    }
    this.setHint(hint);
  }

  private updateMaintain(dt: number) {
    const p = this.game.player.position;
    if (Math.hypot(p.x - this.target, p.z - CZ) > 11 || this.game.player.vehicle) { this.endMaintain(false); return; }
    if (this.game.input.down('KeyE')) { this.holdT += dt; this.boost.value = Math.min(1, this.boost.value + dt * 2); }
    else this.holdT = 0;
    this.setHint(`Underpass maintenance ${Math.min(3, this.holdT).toFixed(1)} / 3.0 s - hold E`);
    if (this.holdT >= 3) this.endMaintain(true);
  }

  private endMaintain(ok: boolean) {
    this.mode = 'none'; this.holdT = 0; this.cool.set(this.target, this.game.time + 180);
    if (ok) {
      const pay = 25 + Math.floor(Math.random() * 36);
      this.game.bus.emit('cash', { amount: pay, reason: 'canal underpass maintenance' });
      this.game.bus.emit('toast', { big: 'LAMPS MAINTAINED!', small: `Underpass x=${this.target} lit and safe - +${pay} dollars` });
    }
    this.setHint('');
  }
}

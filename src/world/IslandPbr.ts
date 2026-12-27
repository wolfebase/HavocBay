/**
 * S164 - Isla Fortuna PBR realism upgrade: heightfield-following sand patches over the
 * island terrain, stone/wood re-skins for the Puerto Fortuna apron, the Fort Esperanza
 * courtyard and the Hotel Fortuna slab base, plus 6 stone harbour lanterns (hold E for
 * 3 s to light one) and 8 jetty posts in one InstancedMesh.
 * Textures are the already-credited on-disk CC0 sets (coast_sand_01, large_sandstone_blocks_01,
 * concrete_pavement); if any file is missing the patch layer hides and the procedural
 * lanterns / posts still work. Patches fade out 150-175 m, wet-darken with uWet, and are
 * rebuilt only when the player crosses a 128 m cell. All work is skipped beyond 650 m
 * from the island, so the downtown frame rate is untouched.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { Assets } from '../render/Assets';
import { globalUniforms } from '../render/Gfx';
import { baseHook, hook, wetHook, worldUVHook } from './Materials';
import { onPaved, groundSheet } from './RoadBed';
import { HARBOUR, FORT, RESORT, ISLE } from './IslandLayout';
import type { Game, System } from '../core/Game';

const CELL = 128;
const STEP = 4; // close to the 5 m terrain grid, so the sheet neither floats nor cuts through it
const FADE_NEAR = 150, FADE_FAR = 175;
const QUAY_Z = HARBOUR.z + 50; // harbour apron face (IslandPOI qz)
const LIT_SECONDS = 20 * 60;

function tex(name: string, kind: string, srgb: boolean, dir = name): THREE.Texture {
  return Assets.texture(`assets/textures/${dir}/${name}_${kind}_1k.jpg`, { srgb, aniso: 4 });
}

function fadeHook() {
  return (s: THREE.WebGLProgramParametersWithUniforms) => {
    s.fragmentShader = s.fragmentShader.replace('#include <map_fragment>', `#include <map_fragment>
      diffuseColor.a *= smoothstep(${FADE_FAR.toFixed(1)}, ${FADE_NEAR.toFixed(1)}, length(cameraPosition - vHbW)) * 0.95;`);
  };
}

function groundMat(map: THREE.Texture, nor: THREE.Texture, rough: THREE.Texture, scale: number, wet: number, color: number, key: string) {
  const mat = new THREE.MeshStandardMaterial({
    map, normalMap: nor, roughnessMap: rough, color, roughness: 1, metalness: 0,
    transparent: true, depthWrite: false, vertexColors: true, // white, alpha 0 along the roads
    polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
  });
  return hook(mat, key, baseHook, worldUVHook(scale), fadeHook(), wetHook(wet));
}

function sandMat() {
  return groundMat(tex('coast_sand_01', 'diff', true), tex('coast_sand_01', 'nor_gl', false), tex('coast_sand_01', 'rough', false), 1 / 4.5, 1.2, 0xffffff, 'isle-sand-v2');
}
function stoneMat() {
  return groundMat(tex('large_sandstone_blocks_01', 'diff', true, 'tide'), tex('large_sandstone_blocks_01', 'nor_gl', false, 'tide'), tex('large_sandstone_blocks_01', 'rough', false, 'tide'), 1 / 5, 1.0, 0xffffff, 'isle-stone-v2');
}
function woodMat() {
  return groundMat(tex('concrete_pavement', 'diff', true), tex('concrete_pavement', 'nor_gl', false), tex('concrete_pavement', 'rough', false), 1 / 3.5, 1.1, 0xb08a54, 'isle-apron-wood-v2');
}

const flatPlane = (w: number, d: number, x: number, y: number, z: number) => groundSheet(x - w / 2, z - d / 2, w, d, 2, () => y);
function colBox(w: number, h: number, d: number, x: number, y: number, z: number, yaw: number, color: number): THREE.BufferGeometry {
  const g = new THREE.BoxGeometry(w, h, d);
  const c = new THREE.Color(color); const n = g.attributes.position.count;
  const col = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { col[i * 3] = c.r; col[i * 3 + 1] = c.g; col[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  g.applyMatrix4(new THREE.Matrix4().makeRotationY(yaw).setPosition(x, y, z));
  return g;
}
function colCyl(r: number, h: number, x: number, y: number, z: number, color: number, seg = 8): THREE.BufferGeometry {
  const g = new THREE.CylinderGeometry(r, r, h, seg);
  const c = new THREE.Color(color); const n = g.attributes.position.count;
  const col = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { col[i * 3] = c.r; col[i * 3 + 1] = c.g; col[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  g.translate(x, y, z);
  return g;
}

export class IslandPbr implements System {
  private root = new THREE.Group();
  private sandMesh = new THREE.Mesh(new THREE.BufferGeometry());
  private stoneMesh = new THREE.Mesh(new THREE.BufferGeometry());
  private woodMesh = new THREE.Mesh(new THREE.BufferGeometry());
  private props!: THREE.InstancedMesh; // lanterns (0-5) + jetty posts (6-13)
  private lanterns: { x: number; z: number; litUntil: number; lit: boolean }[] = [];
  private cellX = Number.NaN; private cellZ = Number.NaN; private rebuildAt = 0;
  private patches = 0; private texturesOk = true; private checked = false;
  private holdT = 0; private holdIdx = -1; private near = false; private colTimer = 0;
  private propSpots: { x: number; y: number; z: number; lantern: boolean }[] = [];
  private propLive = false; // jetty posts (non-lantern instances) shown only near the harbour
  private hint = document.createElement('div');
  private readonly dummy = new THREE.Object3D();
  private readonly tmpColor = new THREE.Color();

  constructor(private game: Game) {
    (game as any).islandPbr = this;
    this.root.name = 'isla-fortuna-pbr'; this.root.visible = false;
    game.gfx.scene.add(this.root);
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffe9b0;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    try {
      const mk = (mat: THREE.Material, name: string) => {
        const m = new THREE.Mesh(new THREE.BufferGeometry(), mat);
        m.name = name; m.renderOrder = 3; m.receiveShadow = true; m.visible = false; m.frustumCulled = false;
        this.root.add(m); return m;
      };
      this.sandMesh = mk(sandMat(), 'isle-sand-patches');
      this.stoneMesh = mk(stoneMat(), 'isle-stone-kit');
      this.woodMesh = mk(woodMat(), 'isle-wood-apron');
      this.buildStoneKit();
    } catch { this.texturesOk = false; }
    fetch('/assets/textures/coast_sand_01/coast_sand_01_diff_1k.jpg')
      .then((r) => { r.body?.cancel(); this.checked = true; if (!r.ok) this.texturesOk = false; })
      .catch(() => { this.checked = true; this.texturesOk = false; });
    this.buildProps();
  }

  debug() {
    return {
      active: this.near, visible: this.root.visible, patches: this.patches,
      lit: this.lanterns.filter((l) => l.lit).length, lanterns: this.lanterns.length,
      texturesOk: this.texturesOk, checked: this.checked, cell: [this.cellX, this.cellZ],
      wet: +globalUniforms.uWet.value.toFixed(2), hour: this.game.gfx.timeOfDay,
    };
  }

  private groundY(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* flat fallback */ }
    return 1.7;
  }

  private buildStoneKit() {
    const stone: THREE.BufferGeometry[] = [];
    // Glass-hotel base and fort courtyard only: the harbour apron is drawn
    // once by the harbour kits, so no second stone front is laid over it.
    const fy = this.groundY(FORT.x, FORT.z);
    stone.push(flatPlane(56, 44, FORT.x, fy + 0.07, FORT.z));
    stone.push(flatPlane(46, 34, RESORT.x, this.groundY(RESORT.x, RESORT.z) + 0.07, RESORT.z));
    // Low stone parapet ring around the fort courtyard (top faces read as stone blocks).
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2 + Math.PI / 8;
      const x = FORT.x + Math.cos(a) * 27, z = FORT.z + Math.sin(a) * 21;
      if (onPaved(x, z, 5)) continue;
      const g = new THREE.BoxGeometry(9, 0.6, 0.8);
      g.setAttribute('color', new THREE.BufferAttribute(new Float32Array(g.attributes.position.count * 4).fill(1), 4));
      g.translate(0, 0.3, 0);
      g.applyMatrix4(new THREE.Matrix4().makeRotationY(-a).setPosition(x, this.groundY(x, z), z));
      stone.push(g);
    }
    const sg = mergeGeometries(stone)!; stone.forEach((g) => g.dispose());
    this.stoneMesh.geometry = sg;
    // Timber deck strip along the quay south edge.
    const wood: THREE.BufferGeometry[] = [flatPlane(110, 6, HARBOUR.x, 1.84, QUAY_Z + 2)];
    const wg = mergeGeometries(wood)!; wood.forEach((g) => g.dispose());
    this.woodMesh.geometry = wg;
  }

  private buildProps() {
    // One merged geometry: post + lantern head + cap, baked vertex colours.
    const parts: THREE.BufferGeometry[] = [];
    parts.push(colCyl(0.14, 2.6, 0, 1.3, 0, 0x4a4038));
    parts.push(colBox(0.55, 0.7, 0.55, 0, 2.95, 0, 0, 0xffe9b0));
    parts.push(colCyl(0.08, 0.35, 0, 3.55, 0, 0x2a2320, 6));
    parts.push(colBox(0.8, 0.12, 0.8, 0, 3.28, 0, 0, 0x6a5a44));
    const geo = mergeGeometries(parts)!; parts.forEach((g) => g.dispose());
    const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.6, metalness: 0.3, emissive: 0xffb43a, emissiveIntensity: 0.0 });
    const spots: { x: number; y: number; z: number; lantern: boolean }[] = [];
    for (let i = 0; i < 6; i++) spots.push({ x: HARBOUR.x - 48 + i * 19.2, y: 1.7, z: QUAY_Z + 1.2, lantern: true });
    for (let i = 0; i < 8; i++) spots.push({ x: HARBOUR.x - 38 + (i % 4) * 25, y: 1.5, z: QUAY_Z - 8 - Math.floor(i / 4) * 16, lantern: false });
    this.props = new THREE.InstancedMesh(geo, mat, spots.length);
    this.props.name = 'isle-lanterns-posts'; this.props.castShadow = true; this.props.frustumCulled = false;
    this.propSpots = spots;
    spots.forEach((s, i) => {
      this.dummy.position.set(s.x, s.y, s.z); this.dummy.rotation.set(0, 0, 0); this.dummy.scale.set(1, 1, 1);
      this.dummy.updateMatrix(); this.props.setMatrixAt(i, this.dummy.matrix);
      if (s.lantern) this.lanterns.push({ x: s.x, z: s.z, litUntil: 0, lit: false });
    });
    this.props.instanceMatrix.needsUpdate = true;
    this.root.add(this.props);
    this.setPropsLive(false); // jetty posts hidden at rest; lanterns stay
    this.refreshGlow();
  }

  private setPropsLive(live: boolean) {
    if (live === this.propLive) return;
    this.propLive = live;
    if (!this.props) return;
    for (let i = 0; i < this.propSpots.length; i++) {
      const s = this.propSpots[i];
      const on = s.lantern || live;
      this.dummy.position.set(s.x, s.y, s.z); this.dummy.rotation.set(0, 0, 0);
      this.dummy.scale.set(on ? 1 : 0, on ? 1 : 0, on ? 1 : 0);
      this.dummy.updateMatrix(); this.props.setMatrixAt(i, this.dummy.matrix);
    }
    this.props.instanceMatrix.needsUpdate = true;
  }

  private refreshGlow() {
    for (let i = 0; i < this.lanterns.length; i++) {
      const flicker = 1.15 + Math.sin(this.game.time * 7 + i * 2.3) * 0.12;
      this.tmpColor.setRGB(this.lanterns[i].lit ? 1.8 * flicker : 0.55, this.lanterns[i].lit ? 1.35 * flicker : 0.5, this.lanterns[i].lit ? 0.6 * flicker : 0.45);
      this.props.setColorAt(i, this.tmpColor);
    }
    if (this.props.instanceColor) this.props.instanceColor.needsUpdate = true;
  }

  private heightChunk(x0: number, z0: number): THREE.BufferGeometry | null {
    const cy = this.groundY(x0 + CELL / 2, z0 + CELL / 2);
    if (cy < -1.2) return null; // open sea
    return groundSheet(x0, z0, CELL, CELL, STEP, (x, z) => this.groundY(x, z) + (Math.abs(x + 600) < 22 && Math.abs(z - 1850) < 22 ? -1 : 0.07)); // not over the Spaceport slab
  }

  private rebuild() {
    const parts: THREE.BufferGeometry[] = [];
    for (let cx = this.cellX - 1; cx <= this.cellX + 1; cx++) for (let cz = this.cellZ - 1; cz <= this.cellZ + 1; cz++) {
      const x0 = cx * CELL, z0 = cz * CELL;
      if (x0 + CELL < ISLE.x0 - 20 || x0 > ISLE.x1 + 20 || z0 + CELL < ISLE.z0 - 20 || z0 > ISLE.z1 + 20) continue;
      const g = this.heightChunk(x0, z0);
      if (g) parts.push(g);
    }
    this.patches = parts.length;
    if (!parts.length) { this.sandMesh.visible = false; return; }
    const merged = mergeGeometries(parts)!; parts.forEach((g) => g.dispose());
    this.sandMesh.geometry.dispose(); this.sandMesh.geometry = merged;
  }

  update(dt: number) {
    const p = this.game.player.position;
    this.near = p.x > ISLE.x0 - 160 && p.x < ISLE.x1 + 160 && p.z > ISLE.z0 - 160 && p.z < ISLE.z1 + 160;
    this.root.visible = this.near;
    if (!this.near) { this.hint.style.opacity = '0'; this.holdT = 0; this.holdIdx = -1; return; }
    const showKit = this.texturesOk;
    this.stoneMesh.visible = showKit && Math.hypot(p.x - FORT.x, p.z - FORT.z) < 620;
    // Quay timber deck + jetty posts only while the player is at the harbour
    // (a ferry / run is live); at rest only the hotel + fort stone fronts,
    // the sand and the 6 lanterns show.
    const harbourLive = Math.hypot(p.x - HARBOUR.x, p.z - QUAY_Z) < 60;
    this.woodMesh.visible = showKit && harbourLive;
    this.setPropsLive(harbourLive);
    this.props.visible = true;
    this.sandMesh.visible = showKit;
    if (showKit) {
      const cx = Math.floor(p.x / CELL), cz = Math.floor(p.z / CELL);
      if ((cx !== this.cellX || cz !== this.cellZ) && this.game.time >= this.rebuildAt) {
        this.rebuildAt = this.game.time + 0.4; this.cellX = cx; this.cellZ = cz; this.rebuild();
      }
    }
    // Lantern glow flicker at 4 Hz (cheap: 6 instance colours).
    this.colTimer -= dt;
    if (this.colTimer <= 0) { this.colTimer = 0.25; this.refreshGlow(); }
    // Hold-E lantern lighting, on foot only.
    let hint = ''; let changed = false;
    if (!this.game.player.vehicle) {
      for (let i = 0; i < this.lanterns.length; i++) {
        const l = this.lanterns[i];
        if (l.lit && this.game.time > l.litUntil) { l.lit = false; changed = true; }
        if (!l.lit && Math.hypot(p.x - l.x, p.z - l.z) < 3.5) {
          hint = `Hold E - light the harbour lantern (${Math.min(3, this.holdT).toFixed(1)} / 3.0 s)`;
          if (this.holdIdx === i && this.game.input.down('KeyE')) {
            this.holdT += dt;
            if (this.holdT >= 3) {
              l.lit = true; l.litUntil = this.game.time + LIT_SECONDS; changed = true;
              const pay = 40 + Math.floor(Math.random() * 51);
              this.game.bus.emit('cash', { amount: pay, reason: 'island lantern' });
              this.game.bus.emit('toast', { big: 'LANTERN LIT!', small: `Puerto Fortuna glows for 20 minutes, +${pay} dollars` });
              this.holdT = 0; this.holdIdx = -1; hint = '';
            }
          } else { this.holdT = 0; this.holdIdx = i; }
          break;
        }
      }
    }
    if (this.holdIdx >= 0 && (hint === '' || !this.lanterns[this.holdIdx])) { this.holdT = 0; this.holdIdx = -1; }
    if (changed) this.refreshGlow();
    if (this.hint.textContent !== hint) this.hint.textContent = hint;
    this.hint.style.opacity = hint ? '1' : '0';
  }
}

/**
 * S26 — Real PBR city materials: ground-floor facade bands in brick / plaster / corrugated iron near the player, built
 * from Poly Haven 1k sets (albedo + normal + roughness, anisotropy 4). One merged mesh per material kind
 * (brick / plaster / iron, at most 3 materials), rebuilt only when the player crosses an 82 m grid cell
 * and the cell key changed; the shader fades it out between 92–120 m and uWet darkens it.
 * If the corrugated set fails to load, facades fall back to brick/plaster only.
 * There are deliberately no road / sidewalk sheets here: the ground itself (Roads.ts asphaltMaterial / slabMaterial) uses
 * the same textures and wet look, and a see-through sheet on top hides the lane paint, crossings and district paving.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { Assets } from '../render/Assets';
import { globalUniforms } from '../render/Gfx';
import { baseHook, hook, wetHook } from './Materials';
import { PITCH } from './Layout';
import { cityArt } from './CityArt';
import type { Game, System } from '../core/Game';

const FADE_NEAR = 92;
const FADE_FAR = 120;
const REACH = 130; // facade / cell rebuild radius
const EXT = 540;   // hide beyond the city grid + margin

function setTex(name: string, kind: string, srgb: boolean): THREE.Texture {
  return Assets.texture(`assets/textures/${name}/${name}_${kind}_1k.jpg`, { srgb, aniso: 4 });
}

type FacadeKind = 'brick' | 'plaster' | 'iron';
const FACADE_SET: Record<FacadeKind, string> = { brick: 'brick_wall_02', plaster: 'plastered_wall_02', iron: 'corrugated_iron' };

// Same selection hash the old single shader used (per 9 m world cell), now evaluated once per band
// on the CPU so each band lands in exactly one merged mesh instead of branching per fragment.
function facadeKind(x: number, z: number, ironOk: boolean): FacadeKind {
  const raw = Math.sin(Math.floor(x / 9) * 12.9898 + Math.floor(z / 9) * 78.233) * 43758.5453;
  const sel = raw - Math.floor(raw); // GLSL fract()
  if (ironOk && sel > 0.7) return 'iron';
  return sel > 0.35 ? 'plaster' : 'brick';
}

// One material per kind (at most 3, plus none else in this file); created once, never in rebuild().
// Uniforms (uNight/uTime/uWet) are the shared globalUniforms objects assigned by baseHook, so no
// per-frame uniform writes happen here; the fade + wet hooks stay exactly as before.
function facadeMat(kind: FacadeKind): THREE.MeshStandardMaterial {
  const name = FACADE_SET[kind];
  const mat = new THREE.MeshStandardMaterial({
    map: setTex(name, 'diff', true),
    normalMap: setTex(name, 'nor_gl', false),
    roughnessMap: setTex(name, 'rough', false),
    roughness: 1, metalness: kind === 'iron' ? 0.25 : 0,
    transparent: true, depthWrite: false,
    polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
  });
  return hook(mat, `pbr-facade-${kind}-v4`, baseHook, (s) => {
    s.fragmentShader = s.fragmentShader
      .replace('#include <map_fragment>', `#include <map_fragment>
        diffuseColor.a *= smoothstep(${FADE_FAR.toFixed(1)}, ${FADE_NEAR.toFixed(1)}, length(cameraPosition - vHbW)) * 0.96;`);
  }, wetHook(0.9));
}

export class PbrCity implements System {
  private meshes: { kind: FacadeKind; mesh: THREE.Mesh }[] = [];
  private cellKey = '';
  private bandX = 0; // centre of the bands currently built (last rebuilt cell centre)
  private bandZ = 0;
  private hasBand = false;
  private rebuildAt = 0;
  private facadePlanes = 0;
  private shown = false; // last visibility written to the meshes; only write on change
  private ironOk = true;
  private ironChecked = false;
  private disposed = false;

  constructor(private game: Game) {
    (game as any).pbrCity = this;
    try {
      for (const kind of ['brick', 'plaster', 'iron'] as FacadeKind[]) {
        const m = new THREE.Mesh(new THREE.BufferGeometry(), facadeMat(kind));
        m.name = `pbr-facades-${kind}`; m.renderOrder = 3; m.receiveShadow = true; m.visible = false;
        m.frustumCulled = false;
        game.gfx.scene.add(m);
        this.meshes.push({ kind, mesh: m });
      }
    } catch {
      // Texture / material setup failed: leave the procedural look untouched.
      this.dropMeshes();
      return;
    }
    // Procedural fallback check: only the new set is at risk; existing sets are on disk.
    fetch('/assets/textures/corrugated_iron/corrugated_iron_diff_1k.jpg')
      .then((r) => {
        r.body?.cancel(); if (this.disposed) return;
        this.ironChecked = true;
        if (!r.ok && this.ironOk) {
          this.ironOk = false;
          const i = this.meshes.findIndex((e) => e.kind === 'iron');
          if (i >= 0) {
            const { mesh } = this.meshes[i];
            this.game.gfx.scene.remove(mesh);
            mesh.geometry.dispose(); (mesh.material as THREE.Material).dispose();
            this.meshes.splice(i, 1);
          }
          this.cellKey = ''; this.rebuildAt = 0; // force one rebuild: iron bands fall back to plaster/brick
        }
      })
      .catch(() => { this.ironChecked = true; });
  }

  private dropMeshes() {
    for (const { mesh } of this.meshes) {
      this.game.gfx.scene.remove(mesh);
      mesh.geometry.dispose(); (mesh.material as THREE.Material).dispose();
    }
    this.meshes.length = 0;
  }

  dispose() {
    this.disposed = true;
    this.dropMeshes();
    delete (this.game as any).pbrCity;
  }

  debug() {
    const p = this.game.player.position;
    return {
      active: this.cellKey !== '', visible: this.shown,
      cell: this.cellKey ? this.cellKey.split(',').map(Number) : [Number.NaN, Number.NaN],
      facadePlanes: this.facadePlanes, meshes: this.meshes.length,
      ironOk: this.ironOk, ironChecked: this.ironChecked,
      playerDist: +Math.hypot(p.x, p.z).toFixed(1), wet: +globalUniforms.uWet.value.toFixed(2),
      tod: +this.game.gfx.timeOfDay.toFixed(2), hour: this.game.gfx.timeOfDay,
    };
  }

  update(_dt: number) {
    const cam = this.game.gfx.camera.position;
    const p = this.game.player.position;
    // First line: camera over 300 m from the built bands while the player is still near them
    // (detached / aerial camera) -> hide (only if still shown) and do no work at all.
    if (this.hasBand && (cam.x - this.bandX) ** 2 + (cam.z - this.bandZ) ** 2 > 300 * 300
      && (p.x - this.bandX) ** 2 + (p.z - this.bandZ) ** 2 < 200 * 200) {
      if (this.shown) this.setShown(false);
      return;
    }
    if (!this.meshes.length) return;
    if (Math.abs(p.x) > EXT || Math.abs(p.z) > EXT) {
      if (this.shown) this.setShown(false);
      return;
    }
    const key = `${Math.round(p.x / PITCH)},${Math.round(p.z / PITCH)}`; // 82 m grid cell
    if (key !== this.cellKey && this.game.time >= this.rebuildAt) {
      this.rebuildAt = this.game.time + 0.4;
      this.cellKey = key;
      this.bandX = Math.round(p.x / PITCH) * PITCH; this.bandZ = Math.round(p.z / PITCH) * PITCH;
      this.hasBand = true;
      this.rebuild();
    }
    if (this.hasBand && !this.shown) this.setShown(true);
  }

  private setShown(vis: boolean) {
    this.shown = vis;
    for (const { mesh } of this.meshes) mesh.visible = vis;
  }

  private rebuild() {
    if (!cityArt.sheets) return; // the 3.2 m band covered the shopfronts: off (?sheets=1)
    // Facades: ground-floor band on the face nearest a road centre, within REACH.
    // One bucket per material kind, merged into that kind's single mesh below.
    const p = this.game.player.position;
    const byKind: Record<FacadeKind, THREE.BufferGeometry[]> = { brick: [], plaster: [], iron: [] };
    let total = 0;
    for (const b of this.game.city.buildings) {
      if (b.h < 5 || b.w < 8 || b.d < 8 || b.w === b.d) continue; // square = round-tower part, band would clip the cylinder
      const dx = p.x - b.x, dz = p.z - b.z;
      if (Math.hypot(dx, dz) > REACH) continue;
      // Face whose outward normal points closest to a road centreline (kerb-side wall).
      const faces: [number, number, number, number][] = [
        [b.w, -b.d / 2, 0, -1], [b.w, b.d / 2, 0, 1], [b.d, -b.w / 2, -1, 0], [b.d, b.w / 2, 1, 0],
      ];
      let best: [number, number, number, number] | null = null, bestD = 1e9;
      for (const f of faces) {
        const fx = b.x + f[2] * (b.w / 2 + 0.08), fz = b.z + f[3] * (b.d / 2 + 0.08);
        const d = f[2] !== 0 ? Math.abs(fx - Math.round(fx / PITCH) * PITCH) : Math.abs(fz - Math.round(fz / PITCH) * PITCH);
        if (d > 8.4 && d < 14 && d < bestD) { bestD = d; best = f; }
      }
      if (!best) continue;
      const g = new THREE.PlaneGeometry(best[0] - 1.2, 3.2);
      const yaw = best[2] !== 0 ? (best[2] < 0 ? -Math.PI / 2 : Math.PI / 2) : best[3] < 0 ? Math.PI : 0;
      g.rotateY(yaw);
      const bx = b.x + best[2] * (b.w / 2 + 0.08), bz = b.z + best[3] * (b.d / 2 + 0.08);
      g.translate(bx, (b.y0 ?? 0) + 1.6, bz);
      byKind[facadeKind(bx, bz, this.ironOk)].push(g);
      total++;
    }
    this.facadePlanes = total;
    // Swap each kind's merged geometry; empty kinds get an empty geometry. Visibility is
    // handled only by update()/setShown(), and materials are never rebuilt here.
    for (const { kind, mesh } of this.meshes) {
      const parts = byKind[kind];
      mesh.geometry.dispose();
      if (!parts.length) { mesh.geometry = new THREE.BufferGeometry(); continue; }
      const fg = mergeGeometries(parts);
      parts.forEach((g) => g.dispose());
      mesh.geometry = fg ?? new THREE.BufferGeometry();
    }
  }
}

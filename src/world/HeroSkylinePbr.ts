/**
 * S404 - Hero Skyline PBR: real glass + stone on the seven hero towers only.
 * Reads tower positions / roof heights at runtime from city.baseJumpRoofs and
 * the nearest city.buildings footprint (never hardcoded). One patch mesh per
 * tower, one shared material: a CC0 plastered-stone lobby band (bottom 9 m)
 * and a procedural curtain-glass crown band (top 10 m) in the same merged
 * geometry, split by a per-vertex aCrown attribute. Per-window hash variation,
 * wet darkening via uWet, distance fade 140-190 m (HeroGlassPbr covers the
 * mid-shaft, this covers the plinth and the crown). Texture load failure
 * leaves the procedural stone tint in place (map simply never arrives).
 * DO: press E at a marked lobby desk to start a 5-minute observation shift -
 * hold E for 2 s at each of 6 marked floor rings in order, pays 120-250.
 */
import * as THREE from 'three';
import { mats } from '../render/Mats';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { Assets } from '../render/Assets';
import { globalUniforms } from '../render/Gfx';
import { baseHook, hook, wetHook } from './Materials';
import { cityArt } from './CityArt';
import type { Game, System } from '../core/Game';

const LOBBY_H = 9, CROWN_H = 10, CROWN_TOP_OFF = 3;
const FADE_NEAR = 140, FADE_FAR = 190, VIS_DIST = 620;
const HOLD = 2, SHIFT_T = 300, FLOORS = 6, DESK_R = 4.5, RING_R = 2.6;

interface Tower {
  name: string; x: number; z: number; roofY: number; w: number; d: number; y0: number;
  halo: boolean; desk: { x: number; z: number }; floors: { x: number; z: number }[];
}

function tex(name: string, kind: string, srgb: boolean): THREE.Texture {
  return Assets.texture(`assets/textures/plastered_wall_02/plastered_wall_02_${kind}_1k.jpg`, { srgb, aniso: 4 });
}

function setBand(g: THREE.BufferGeometry, crown: boolean): THREE.BufferGeometry {
  const n = g.attributes.position.count;
  g.setAttribute('aCrown', new THREE.Float32BufferAttribute(new Array(n).fill(crown ? 1 : 0), 1));
  return g;
}

function tileUV(g: THREE.BufferGeometry, w: number, h: number, tile = 3.2): THREE.BufferGeometry {
  const uv = g.attributes.uv as THREE.BufferAttribute;
  for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) * (w / tile), uv.getY(i) * (h / tile));
  return g;
}

export class HeroSkylinePbr implements System {
  private root = new THREE.Group();
  private patches: THREE.Mesh[] = [];
  private towers: Tower[] = [];
  private desks!: THREE.InstancedMesh;
  private rings!: THREE.InstancedMesh;
  private built = false;
  private shift = -1;
  private shiftIdx = 0;
  private shiftEnd = 0;
  private holdT = 0;
  private hint = document.createElement('div');
  private readonly dummy = new THREE.Object3D();

  constructor(private game: Game) {
    (game as any).heroSkylinePbr = this;
    this.root.name = 'hero-skyline-pbr';
    this.root.visible = false;
    game.gfx.scene.add(this.root);
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffe9b0;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center;white-space:nowrap';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    try { this.build(); } catch { this.built = false; }
  }

  debug() {
    return {
      active: this.built && this.root.visible, visible: this.root.visible,
      towers: this.towers.length, shift: this.shift, floorsDone: this.shift >= 0 ? this.shiftIdx : 0,
      wet: +globalUniforms.uWet.value.toFixed(2),
    };
  }

  private makeMaterial(): THREE.MeshStandardMaterial {
    const m = new THREE.MeshStandardMaterial({
      map: tex('plastered_wall_02', 'diff', true),
      normalMap: tex('plastered_wall_02', 'nor_gl', false),
      roughnessMap: tex('plastered_wall_02', 'rough', false),
      roughness: 0.85, metalness: 0.05,
      transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
    });
    return hook(m, 'hero-skyline-pbr-v2', baseHook, wetHook(0.9), (s) => {
      s.vertexShader = s.vertexShader
        .replace('#include <common>', '#include <common>\nattribute float aCrown; varying float vCrown;')
        .replace('#include <begin_vertex>', '#include <begin_vertex>\nvCrown = aCrown;');
      s.fragmentShader = s.fragmentShader
        .replace('#include <common>', '#include <common>\nvarying float vCrown;\nfloat hbCrownR; float hbCrownM; float hbCrownGlow;')
        .replace('#include <color_fragment>', `#include <color_fragment>
          {
            vec3 an = abs(vHbN);
            float along = an.x > 0.5 ? vHbW.z : vHbW.x;
            vec2 cell = vec2(along / 1.6, vHbW.y / 3.4);
            vec2 f = fract(cell); vec2 id = floor(cell);
            float frame = max(step(f.x, 0.10), step(f.y, 0.14));
            float tint = hbH1(id * 0.41 + 7.7);
            vec3 glass = mix(vec3(0.14, 0.22, 0.31), vec3(0.30, 0.46, 0.56), tint);
            glass *= 1.0 - 0.25 * uWet * (0.4 + 0.6 * smoothstep(0.55, 0.9, hbFbm(vec2(along * 0.8, vHbW.y * 0.03))));
            vec3 steel = vec3(0.50, 0.54, 0.58) * (0.85 + 0.3 * tint);
            vec3 crownCol = mix(glass, steel, frame);
            diffuseColor.rgb = mix(diffuseColor.rgb * (0.92 + 0.16 * hbH1(floor(vHbW.xz / 11.0))), crownCol, vCrown);
            hbCrownR = mix(0.85, mix(0.12, 0.55, frame), vCrown);
            hbCrownM = mix(0.05, mix(0.85, 0.4, frame), vCrown);
            // Whole floors decide: dark floors stay dark, lit floors mostly glow
            // with soft brightness variation; far away the panes melt to a floor
            // average instead of a black / white chequerboard.
            float crownFar = smoothstep(0.25, 1.2, max(fwidth(cell).x, fwidth(cell).y));
            crownFar = max(crownFar, smoothstep(90.0, 190.0, length(cameraPosition - vHbW)));
            float crownOcc = 0.03 + 0.9 * smoothstep(0.35, 0.65, hbH1(vec2(id.y, 3.3) + floor(vHbW.xz / 23.0) * 0.37));
            float crownWin = smoothstep(1.0 - crownOcc, 1.0 - crownOcc + 0.35, hbH1(id * 1.37 + 11.1));
            float crownBright = 0.3 + 0.6 * hbH1(id * 2.31 + 5.7);
            hbCrownGlow = vCrown * (1.0 - frame) * mix(crownWin * crownBright, 0.02 + 0.28 * crownOcc, crownFar);
            diffuseColor.a *= smoothstep(${FADE_FAR.toFixed(1)}, ${FADE_NEAR.toFixed(1)}, length(cameraPosition - vHbW)) * 0.97;
          }`)
        .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\nroughnessFactor = hbCrownR;')
        .replace('#include <metalnessmap_fragment>', '#include <metalnessmap_fragment>\nmetalnessFactor = hbCrownM;')
        .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
          float crownCool = pow(hbH1(floor(vHbW.xz / 19.0) + 4.4), 2.0) * 0.6;
          totalEmissiveRadiance += mix(vec3(0.95, 0.66, 0.38), vec3(0.58, 0.72, 0.92), crownCool) * hbCrownGlow * 1.05 * uNight;`);
    });
  }

  private bandFaces(t: Tower, y0: number, h: number, crown: boolean): THREE.BufferGeometry[] {
    const parts: THREE.BufferGeometry[] = [];
    const faces: [number, number, number, number][] = [
      [0, t.d / 2 + 0.12, t.w, 0], [0, -t.d / 2 - 0.12, t.w, Math.PI],
      [t.w / 2 + 0.12, 0, t.d, Math.PI / 2], [-t.w / 2 - 0.12, 0, t.d, -Math.PI / 2],
    ];
    for (const [off, offZ, len, yaw] of faces) {
      const g = new THREE.PlaneGeometry(len, h).rotateY(yaw)
        .translate(off ? t.x + off : t.x, y0 + h / 2, offZ ? t.z + offZ : t.z);
      parts.push(setBand(tileUV(g, len, h), crown));
    }
    return parts;
  }

  private build() {
    const roofs = this.game.city.baseJumpRoofs ?? [];
    if (!roofs.length || this.patches.length) return;
    const mat = this.makeMaterial();
    for (const r of roofs) {
      let best: { x: number; z: number; w: number; d: number; h: number; y0?: number } | null = null;
      let bestD = 1e9;
      for (const b of this.game.city.buildings ?? []) {
        const dd = Math.hypot(b.x - r.x, b.z - r.z);
        if (dd < bestD && dd < 30) { bestD = dd; best = b; }
      }
      const t: Tower = {
        name: r.name, x: r.x, z: r.z, roofY: r.roofY,
        w: best?.w ?? 30, d: best?.d ?? 30, y0: best?.y0 ?? 0.18,
        halo: /halo/i.test(r.name),
        desk: { x: r.x, z: r.z + (best?.d ?? 30) / 2 + 2.4 },
        floors: Array.from({ length: FLOORS }, (_, i) => ({ x: r.x - 7.5 + i * 3, z: r.z + (best?.d ?? 30) / 2 + 2.4 })),
      };
      if (t.roofY - t.y0 < 30) continue;
      this.towers.push(t);
      const parts: THREE.BufferGeometry[] = [];
      const crownY = t.roofY - CROWN_TOP_OFF - CROWN_H;
      if (t.halo) {
        const lob = new THREE.CylinderGeometry(t.w / 2 + 0.15, t.w / 2 + 0.15, LOBBY_H, 40, 1, true)
          .translate(t.x, t.y0 + LOBBY_H / 2, t.z);
        const crn = new THREE.CylinderGeometry(t.w / 2 + 0.15, t.w / 2 + 0.15, CROWN_H, 40, 1, true)
          .translate(t.x, crownY + CROWN_H / 2, t.z);
        parts.push(setBand(tileUV(lob, Math.PI * t.w, LOBBY_H), false));
        parts.push(setBand(tileUV(crn, Math.PI * t.w, CROWN_H), true));
      } else {
        parts.push(...this.bandFaces(t, t.y0, LOBBY_H, false));
        parts.push(...this.bandFaces(t, crownY, CROWN_H, true));
      }
      const geo = mergeGeometries(parts, false);
      if (!geo) continue;
      const mesh = new THREE.Mesh(geo, mat);
      mesh.name = `hero-skyline-${r.name}`; mesh.renderOrder = 3; mesh.frustumCulled = false; mesh.visible = false;
      this.root.add(mesh); this.patches.push(mesh);
    }
    if (!this.towers.length) return;
    const ringGeo = new THREE.TorusGeometry(0.85, 0.09, 6, 20).rotateX(Math.PI / 2);
    this.desks = new THREE.InstancedMesh(ringGeo, mats.basic({ color: 0xffd23f }), this.towers.length);
    this.desks.name = 'hero-skyline-desks'; this.desks.frustumCulled = false;
    this.rings = new THREE.InstancedMesh(ringGeo, mats.basic({ color: 0x50ffb0 }), this.towers.length * FLOORS);
    this.rings.name = 'hero-skyline-floors'; this.rings.frustumCulled = false;
    this.root.add(this.desks, this.rings);
    this.refreshMarkers();
    this.built = true;
  }

  private refreshMarkers() {
    if (!this.desks || !this.rings) return;
    let di = 0;
    for (const t of this.towers) {
      const busy = this.shift === this.towers.indexOf(t);
      this.dummy.position.set(t.desk.x, 0.25, t.desk.z);
      this.dummy.scale.setScalar(busy ? 0.001 : 1);
      this.dummy.rotation.set(0, 0, 0); this.dummy.updateMatrix();
      this.desks.setMatrixAt(di++, this.dummy.matrix);
      for (let i = 0; i < FLOORS; i++) {
        const cur = this.shift === this.towers.indexOf(t) && this.shiftIdx === i;
        this.dummy.position.set(t.floors[i].x, 0.25, t.floors[i].z);
        this.dummy.scale.setScalar(cur ? 1.3 : 0.001);
        this.dummy.updateMatrix();
        this.rings.setMatrixAt(di - 1 + (this.towers.indexOf(t) * FLOORS) + i, this.dummy.matrix);
      }
    }
    this.desks.instanceMatrix.needsUpdate = true;
    this.rings.instanceMatrix.needsUpdate = true;
  }

  private updateInteractions(dt: number) {
    const p = this.game.player.position;
    if (this.shift >= 0) {
      const t = this.towers[this.shift];
      if (!t || this.game.time > this.shiftEnd) {
        this.game.bus.emit('toast', { big: 'SHIFT ENDED', small: 'Time ran out - no pay' });
        this.shift = -1; this.holdT = 0; this.hint.style.opacity = '0'; this.refreshMarkers();
        return;
      }
      const f = t.floors[this.shiftIdx];
      if (Math.hypot(p.x - f.x, p.z - f.z) < RING_R) (this.game as any).interact?.line?.(`Log floor ${this.shiftIdx + 1} of ${FLOORS}`, HOLD);
      if (Math.hypot(p.x - f.x, p.z - f.z) < RING_R && this.game.input.down('KeyE')) {
        this.holdT += dt;
        this.hint.style.opacity = '1';
        this.hint.textContent = `FLOOR ${this.shiftIdx + 1} / ${FLOORS} (HEIGHT ${Math.round(t.y0 + 12 + this.shiftIdx * 12)} M) - HOLD E ${Math.min(HOLD, this.holdT).toFixed(1)} / ${HOLD}s`;
        if (this.holdT >= HOLD) {
          this.holdT = 0; this.shiftIdx++;
          if (this.shiftIdx >= FLOORS) {
            const pay = 120 + Math.floor(Math.random() * 14) * 10;
            this.game.bus.emit('cash', { amount: pay, reason: 'Observation shift' });
            this.game.bus.emit('toast', { big: 'SHIFT COMPLETE', small: `+${pay} dollars - all 6 floors logged` });
            this.shift = -1; this.hint.style.opacity = '0';
          }
          this.refreshMarkers();
        }
      } else { this.holdT = 0; this.hint.style.opacity = '0'; }
      return;
    }
    if (this.towers.some((t) => Math.hypot(p.x - t.desk.x, p.z - t.desk.z) < DESK_R)) (this.game as any).interact?.line?.('Start an observation shift');
    if (!this.game.input.pressed('KeyE')) return;
    for (let i = 0; i < this.towers.length; i++) {
      const t = this.towers[i];
      if (Math.hypot(p.x - t.desk.x, p.z - t.desk.z) < DESK_R) {
        this.shift = i; this.shiftIdx = 0; this.shiftEnd = this.game.time + SHIFT_T; this.holdT = 0;
        this.game.bus.emit('toast', { big: 'OBSERVATION SHIFT', small: `Watch ${t.name} - 6 floors in order` });
        this.refreshMarkers();
        return;
      }
    }
  }

  update(dt: number) {
    if (dt <= 0) return;
    if (!this.built) { try { this.build(); } catch { /* retry next frame */ } return; }
    const cam = this.game.gfx.camera.position;
    let anyVisible = false;
    for (let i = 0; i < this.patches.length; i++) {
      const t = this.towers[i]; if (!t) continue;
      const vis = Math.hypot(cam.x - t.x, cam.z - t.z) < VIS_DIST;
      this.patches[i].visible = vis && cityArt.sheets;
      if (vis) anyVisible = true;
    }
    this.root.visible = anyVisible;
    if (!anyVisible) return;
    const p = this.game.player.position;
    let near = false;
    for (const t of this.towers) if (Math.hypot(p.x - t.x, p.z - t.z) < 600) { near = true; break; }
    if (!near) { this.hint.style.opacity = '0'; this.holdT = 0; return; }
    this.updateInteractions(dt);
  }
}

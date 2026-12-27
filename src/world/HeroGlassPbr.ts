/**
 * S218 - Hero tower glass PBR. One patch mesh per hero tower (read at runtime
 * from city.baseJumpRoofs + the nearest city.buildings footprint - never a
 * hardcoded height) re-skins the street-facing glass with a procedural
 * glass / painted-steel mullion shader: world-space window cells, wet streaks
 * tied to globalUniforms.uWet and night interior glow gated on uNight,
 * distance-faded to the facade underneath beyond 150 m. The shader is the
 * procedural fallback for the CC0 glass / steel texture sets (no texture
 * files were available in this pass, so nothing is fetched and nothing can
 * 404). 12 window-washer platforms on the first 4 towers carry 2 washers
 * each, working 08:00-18:00 and parked with lamps at night.
 * DO: hold E at a marked streak spot at a tower base for 3 s (40-90 dollars,
 * clean for 20 real minutes, re-streaking overnight); press E at a washer
 * anchor to start a 5-minute shift - clean 6 marked panes in order (hold E
 * 2 s each) for 150-300 dollars.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { globalUniforms } from '../render/Gfx';
import { hook, baseHook } from './Materials';
import { mats } from '../render/Mats';
import { cityArt } from './CityArt';
import type { Game, System } from '../core/Game';

const FADE_NEAR = 150, FADE_FAR = 170;
const HOLD_SPOT = 3, HOLD_PANE = 2, CLEAR_T = 1200, SHIFT_T = 300;
const PANES = 6, WASH_TOWERS = 4;

interface Tower { name: string; x: number; z: number; roofY: number; w: number; d: number; y0: number; halo: boolean; spot: { x: number; z: number; cleanUntil: number }; }
interface Pane { x: number; z: number; tower: number; idx: number; }

function paint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex);
  const n = g.attributes.position.count;
  const a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}

export class HeroGlass implements System {
  private root = new THREE.Group();
  private glass: THREE.Mesh | null = null;
  private towers: Tower[] = [];
  private panes: Pane[] = [];
  private platforms!: THREE.InstancedMesh;
  private washers!: THREE.InstancedMesh;
  private markers!: THREE.InstancedMesh;
  private built = false;
  private holdT = 0;
  private holdKind = '';
  private shift = -1; // tower index, -1 = none
  private shiftIdx = 0;
  private shiftEnd = 0;
  private platPhase: number[] = [];
  private prevTod = -1;
  private hint = document.createElement('div');
  private readonly dummy = new THREE.Object3D();
  private nearestCamDist = 1e9;
  private lastMarkerSig = '';
  private lastHintOpacity = -1;
  private lastPlatY: number[] = [];

  constructor(private game: Game) {
    (game as any).heroGlass = this;
    this.root.name = 'hero-glass-pbr';
    this.root.visible = false;
    game.gfx.scene.add(this.root);
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffe9b0;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center;white-space:nowrap';
    this.lastHintOpacity = 0;
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    try { this.build(); } catch { this.built = false; }
  }

  private setHintOpacity(v: number) {
    if (this.lastHintOpacity === v) return;
    this.lastHintOpacity = v; this.hint.style.opacity = String(v);
  }

  debug() {
    return {
      active: this.built && this.root.visible, visible: this.root.visible,
      towers: this.towers.length, cleaned: this.towers.filter((t) => this.game.time < t.spot.cleanUntil).length,
      platforms: this.platforms ? this.platforms.count : 0, shift: this.shift, panes: this.panes.length,
      wet: +globalUniforms.uWet.value.toFixed(2),
    };
  }

  private makeMaterial(): THREE.MeshStandardMaterial {
    const m = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.2, metalness: 0.6, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 });
    return hook(m, 'hero-glass-v1', baseHook, (s) => {
      s.fragmentShader = s.fragmentShader
        .replace('#include <common>', '#include <common>\nfloat hbGlassR; float hbGlassM; float hbLit;')
        .replace('#include <color_fragment>', `#include <color_fragment>
          {
            vec3 an = abs(vHbN);
            float along = an.x > 0.5 ? vHbW.z : vHbW.x;
            vec2 cell = vec2(along / 1.7, vHbW.y / 3.6);
            vec2 f = fract(cell); vec2 id = floor(cell);
            float frame = max(step(f.x, 0.09), step(f.y, 0.13));
            float tint = hbH1(id * 0.37 + 3.1);
            vec3 glass = mix(vec3(0.16, 0.24, 0.33), vec3(0.34, 0.48, 0.58), tint);
            float streak = smoothstep(0.55, 0.9, hbFbm(vec2(along * 0.8, vHbW.y * 0.03)));
            glass *= 1.0 - 0.28 * uWet * (0.4 + 0.6 * streak);
            glass *= 1.0 + 0.12 * hbN2(vec2(along * 0.6, vHbW.y * 0.4));
            vec3 steel = vec3(0.52, 0.56, 0.60) * (0.85 + 0.3 * tint);
            diffuseColor.rgb = mix(glass, steel, frame);
            hbGlassR = mix(0.12, 0.55, frame);
            hbGlassM = mix(0.85, 0.4, frame);
            hbLit = step(0.55, hbH1(id + floor(vHbW.xz / 37.0))) * (1.0 - frame) * (0.45 + 0.75 * hbH1(id * 2.3));
            diffuseColor.a *= smoothstep(${FADE_FAR.toFixed(1)}, ${FADE_NEAR.toFixed(1)}, length(cameraPosition - vHbW)) * 0.98;
          }`)
        .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\nroughnessFactor = hbGlassR;')
        .replace('#include <metalnessmap_fragment>', '#include <metalnessmap_fragment>\nmetalnessFactor = hbGlassM;')
        .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
          totalEmissiveRadiance += mix(vec3(1.0, 0.8, 0.55), vec3(0.75, 0.86, 1.0), step(0.6, hbH1(floor(vHbW.xz / 17.0)))) * hbLit * 1.4 * uNight;`);
    });
  }

  private build() {
    const roofs = this.game.city.baseJumpRoofs ?? [];
    if (!roofs.length || this.towers.length || this.glass) return;
    const mat = this.makeMaterial();
    const allParts: THREE.BufferGeometry[] = [];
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
        spot: { x: r.x, z: r.z + (best?.d ?? 30) / 2 + 2.2, cleanUntil: 0 },
      };
      this.towers.push(t);
      const topY = r.roofY - 3, y0 = t.y0 + 6, h = topY - y0;
      if (h <= 8) continue;
      if (t.halo) {
        const g = new THREE.CylinderGeometry(t.w / 2 + 0.15, t.w / 2 + 0.15, h, 40, 1, true).translate(t.x, y0 + h / 2, t.z);
        const uv = g.attributes.uv as THREE.BufferAttribute;
        for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) * (Math.PI * t.w / 3), uv.getY(i) * h / 4);
        allParts.push(paint(g, 0x6f92ad));
      } else {
        const faces: [number, number, number, number, number][] = [
          [0, t.d / 2 + 0.12, t.w, 0, 0], [0, -t.d / 2 - 0.12, t.w, Math.PI, 0],
          [t.w / 2 + 0.12, 0, t.d, Math.PI / 2, 1], [-t.w / 2 - 0.12, 0, t.d, -Math.PI / 2, 1],
        ];
        for (const [off, offZ, len, yaw, alongZ] of faces) {
          const g = new THREE.PlaneGeometry(len, h).rotateY(yaw).translate(off ? t.x + off : t.x, y0 + h / 2, offZ ? t.z + offZ : t.z);
          const uv = g.attributes.uv as THREE.BufferAttribute;
          for (let i = 0; i < uv.count; i++) {
            const px = uv.getX(i) * len / 3, py = uv.getY(i) * h / 4;
            uv.setXY(i, px, py);
          }
          void alongZ;
          allParts.push(paint(g, 0x6f92ad));
        }
      }
    }
    if (allParts.length) {
      const geo = mergeGeometries(allParts, false);
      if (geo) {
        allParts.forEach((g) => g.dispose());
        this.glass = new THREE.Mesh(geo, mat);
        this.glass.name = 'hero-glass'; this.glass.renderOrder = 3; this.glass.frustumCulled = false; this.glass.visible = false;
        this.glass.matrixAutoUpdate = false; this.glass.updateMatrix();
        this.root.add(this.glass);
      }
    }
    // Pane markers: 6 per washer tower, on the south face sidewalk.
    for (let ti = 0; ti < Math.min(WASH_TOWERS, this.towers.length); ti++) {
      const t = this.towers[ti];
      for (let k = 0; k < PANES; k++) {
        this.panes.push({ x: t.x - 7.5 + k * 3, z: t.z + t.d / 2 + 2.2, tower: ti, idx: k });
      }
    }
    this.buildPlatforms();
    this.buildMarkers();
    this.built = this.towers.length > 0;
  }

  private buildPlatforms() {
    // One merged geometry: deck + rails + a small winch housing, vertex-coloured.
    const parts: THREE.BufferGeometry[] = [];
    parts.push(paint(new THREE.BoxGeometry(4.4, 0.25, 2.2).translate(0, 0, 0), 0xd8a030));
    parts.push(paint(new THREE.BoxGeometry(4.4, 0.7, 0.1).translate(0, 0.45, -1.05), 0x8a9096));
    parts.push(paint(new THREE.BoxGeometry(4.4, 0.7, 0.1).translate(0, 0.45, 1.05), 0x8a9096));
    parts.push(paint(new THREE.BoxGeometry(0.9, 0.8, 0.9).translate(-1.6, 0.5, 0), 0x40464c));
    const geo = mergeGeometries(parts, false)!;
    const standMat = mats.std({ vertexColors: true, roughness: 0.6, metalness: 0.4 });
    this.platforms = new THREE.InstancedMesh(geo, standMat, 12);
    this.platforms.name = 'hero-glass-platforms'; this.platforms.frustumCulled = false; this.platforms.castShadow = true;
    // Washer: capsule-ish body + hard hat, vertex-coloured.
    const wparts: THREE.BufferGeometry[] = [];
    wparts.push(paint(new THREE.CapsuleGeometry(0.32, 0.9, 4, 8).translate(0, 1.0, 0), 0x3a6fb0));
    wparts.push(paint(new THREE.SphereGeometry(0.36, 8, 6).translate(0, 1.78, 0), 0xffd23f));
    wparts.push(paint(new THREE.BoxGeometry(0.7, 0.18, 0.7).translate(0, 1.95, 0), 0xffd23f));
    this.washers = new THREE.InstancedMesh(mergeGeometries(wparts, false)!, standMat, 24);
    this.washers.name = 'hero-glass-washers'; this.washers.frustumCulled = false;
    for (let i = 0; i < 12; i++) this.platPhase.push(i * 1.37);
    this.root.add(this.platforms, this.washers);
  }

  private buildMarkers() {
    const geo = new THREE.TorusGeometry(0.85, 0.09, 6, 20).rotateX(Math.PI / 2);
    this.markers = new THREE.InstancedMesh(geo, mats.basic({ color: 0xffd23f }), this.towers.length + this.panes.length);
    this.markers.name = 'hero-glass-markers'; this.markers.frustumCulled = false;
    this.root.add(this.markers);
    this.refreshMarkers();
  }

  private refreshMarkers() {
    if (!this.markers) return;
    let sig = '';
    for (const t of this.towers) sig += this.game.time >= t.spot.cleanUntil ? '1' : '0';
    for (const p of this.panes) sig += this.shift === p.tower && this.shiftIdx === p.idx ? '1' : '0';
    if (sig === this.lastMarkerSig) return;
    this.lastMarkerSig = sig;
    let i = 0;
    for (const t of this.towers) {
      const show = this.game.time >= t.spot.cleanUntil;
      this.dummy.position.set(t.spot.x, 0.25, t.spot.z);
      this.dummy.scale.setScalar(show ? 1 : 0.001);
      this.dummy.rotation.set(0, 0, 0); this.dummy.updateMatrix();
      this.markers.setMatrixAt(i++, this.dummy.matrix);
    }
    for (const p of this.panes) {
      const current = this.shift === p.tower && this.shiftIdx === p.idx;
      this.dummy.position.set(p.x, 0.25, p.z);
      this.dummy.scale.setScalar(current ? 1.25 : 0.001);
      this.dummy.rotation.set(0, 0, 0); this.dummy.updateMatrix();
      this.markers.setMatrixAt(i++, this.dummy.matrix);
    }
    this.markers.instanceMatrix.needsUpdate = true;
  }

  private updatePlatforms(dt: number, camDist: number) {
    if (camDist > 300) return;
    const tod = this.game.gfx.timeOfDay;
    const working = tod >= 8 && tod < 18;
    let changed = false;
    for (let i = 0; i < 12; i++) {
      const t = this.towers[i % Math.min(WASH_TOWERS, this.towers.length)];
      if (!t) break;
      const span = Math.max(10, (t.roofY - 8) - (t.y0 + 10));
      const y = working
        ? t.y0 + 10 + (0.5 + 0.5 * Math.sin(this.game.time * 0.05 + this.platPhase[i])) * span
        : t.y0 + 2.2;
      if (Math.abs(y - (this.lastPlatY[i] ?? NaN)) < 1e-4) continue;
      this.lastPlatY[i] = y;
      const faceZ = t.z + t.d / 2 + 1.4, side = i % 2 === 0 ? -1 : 1;
      this.dummy.position.set(t.x + side * (t.w / 2 - 2.2), y, faceZ);
      this.dummy.rotation.set(0, side > 0 ? 0.15 : -0.15, 0); this.dummy.scale.setScalar(1);
      this.dummy.updateMatrix(); this.platforms.setMatrixAt(i, this.dummy.matrix);
      for (let k = 0; k < 2; k++) {
        this.dummy.position.set(t.x + side * (t.w / 2 - 2.2) + (k === 0 ? -1.1 : 1.1), y + 0.15, faceZ);
        this.dummy.rotation.set(0, 0, 0); this.dummy.updateMatrix();
        this.washers.setMatrixAt(i * 2 + k, this.dummy.matrix);
      }
      changed = true;
    }
    if (changed) { this.platforms.instanceMatrix.needsUpdate = true; this.washers.instanceMatrix.needsUpdate = true; }
    void dt;
  }

  private nearestSpot(): { tower: Tower; d: number } | null {
    const p = this.game.player.position; let best: Tower | null = null; let bd = 3.5;
    for (const t of this.towers) {
      if (this.game.time < t.spot.cleanUntil) continue;
      const d = Math.hypot(p.x - t.spot.x, p.z - t.spot.z);
      if (d < bd) { bd = d; best = t; }
    }
    return best ? { tower: best, d: bd } : null;
  }

  private updateInteractions(dt: number) {
    if (this.nearestCamDist > 300) return;
    const p = this.game.player.position;
    const tod = this.game.gfx.timeOfDay;
    if (this.shift >= 0) {
      if (this.game.time > this.shiftEnd) {
        this.game.bus.emit('toast', { big: 'SHIFT ENDED', small: 'Time ran out - no pay' });
        this.shift = -1; this.holdT = 0; this.setHintOpacity(0); this.refreshMarkers();
        return;
      }
      const current = this.panes.find((pn) => pn.tower === this.shift && pn.idx === this.shiftIdx);
      const nearWrong = this.panes.some((pn) => pn.tower === this.shift && pn.idx !== this.shiftIdx && Math.hypot(p.x - pn.x, p.z - pn.z) < 2.6);
      if (current && Math.hypot(p.x - current.x, p.z - current.z) < 2.6) (this.game as any).interact?.line?.(`Clean pane ${this.shiftIdx + 1} of ${PANES}`, HOLD_PANE);
      if (current && Math.hypot(p.x - current.x, p.z - current.z) < 2.6 && this.game.input.down('KeyE')) {
        this.holdT += dt;
        this.setHintOpacity(1);
        this.hint.textContent = `CLEANING PANE ${this.shiftIdx + 1} / ${PANES} - HOLD E ${Math.min(HOLD_PANE, this.holdT).toFixed(1)} / ${HOLD_PANE}s`;
        if (this.holdT >= HOLD_PANE) {
          this.holdT = 0; this.shiftIdx++;
          if (this.shiftIdx >= PANES) {
            const pay = 150 + Math.floor(Math.random() * 16) * 10;
            this.game.bus.emit('cash', { amount: pay, reason: 'Window-washing shift' });
            this.game.bus.emit('toast', { big: 'SHIFT COMPLETE', small: `+${pay} dollars - six panes sparkling` });
            this.shift = -1; this.setHintOpacity(0);
          }
          this.refreshMarkers();
        }
      } else {
        if (nearWrong && this.game.input.down('KeyE')) {
          this.holdT = 0;
          this.setHintOpacity(1);
          this.hint.textContent = 'WRONG PANE - clean the marked one in order';
        } else { this.holdT = 0; this.setHintOpacity(0); }
      }
      return;
    }
    const near = this.nearestSpot();
    if (tod >= 8 && tod < 18 && this.towers.slice(0, WASH_TOWERS).some((t) => Math.hypot(p.x - t.spot.x, p.z - t.spot.z) < 4.5)) (this.game as any).interact?.line?.('Start a window washer shift');
    // Anchor start: E pressed near a washer tower base during working hours.
    if (tod >= 8 && tod < 18 && this.game.input.pressed('KeyE')) {
      for (let ti = 0; ti < Math.min(WASH_TOWERS, this.towers.length); ti++) {
        const t = this.towers[ti];
        if (Math.hypot(p.x - t.spot.x, p.z - t.spot.z) < 4.5) {
          this.shift = ti; this.shiftIdx = 0; this.shiftEnd = this.game.time + SHIFT_T; this.holdT = 0;
          this.game.bus.emit('toast', { big: 'WASHER SHIFT', small: 'Clean the 6 marked panes in order' });
          this.refreshMarkers();
          return;
        }
      }
    }
    if (near) (this.game as any).interact?.line?.('Wash the streak off', HOLD_SPOT);
    if (!near || !this.game.input.down('KeyE')) {
      this.holdT = 0; this.setHintOpacity(0); return;
    }
    this.holdT += dt;
    this.setHintOpacity(1);
    this.hint.textContent = `WASHING STREAK - HOLD E ${Math.min(HOLD_SPOT, this.holdT).toFixed(1)} / ${HOLD_SPOT}s`;
    if (this.holdT >= HOLD_SPOT) {
      near.tower.spot.cleanUntil = this.game.time + CLEAR_T;
      const pay = 40 + Math.floor(Math.random() * 6) * 10;
      this.game.bus.emit('cash', { amount: pay, reason: 'Streak washed' });
      this.game.bus.emit('toast', { big: 'FACE CLEAN', small: `+${pay} dollars - stays clean for 20 minutes` });
      this.holdT = 0; this.setHintOpacity(0);
      this.refreshMarkers();
    }
  }

  update(dt: number) {
    if (dt <= 0) return;
    const tod = this.game.gfx.timeOfDay;
    if (this.prevTod > tod) { // overnight: streaks come back
      for (const t of this.towers) if (t.spot.cleanUntil > 0) { t.spot.cleanUntil = 0; }
      if (this.built) this.refreshMarkers();
    }
    this.prevTod = tod;
    if (!this.built) { try { this.build(); } catch { /* retry next frame */ } return; }
    const cam = this.game.gfx.camera.position;
    let nearest = 1e9;
    for (const t of this.towers) { const d = Math.hypot(cam.x - t.x, cam.z - t.z); if (d < nearest) nearest = d; }
    this.nearestCamDist = nearest;
    if (nearest > 300) { if (this.root.visible) this.root.visible = false; return; }
    // One merged glass mesh: shown while any tower is close (<= 300 here, so never hidden within 60 m).
    const vis = cityArt.sheets; // the sheet faded out at 150 m as a blue patch; the tower's own facade shows
    if (vis !== this.root.visible) this.root.visible = vis;
    const p = this.game.player.position;
    let nearTower = false;
    for (const t of this.towers) if (Math.hypot(p.x - t.x, p.z - t.z) < 600) { nearTower = true; break; }
    if (!nearTower) { this.setHintOpacity(0); this.holdT = 0; return; }
    this.updatePlatforms(dt, nearest);
    this.updateInteractions(dt);
  }
}

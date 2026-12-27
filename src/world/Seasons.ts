/**
 * S401 - The Bayline Seasons: blossom, leaves, frost and heat.
 * A four-season cycle of 7 in-game days per season that re-skins the city
 * without rebuilding it: one shared Points pool (petals in spring, leaves in
 * autumn), one InstancedMesh of seasonal canopy blobs tinted once per season
 * change, frost / heat-shimmer sheets over the avenue, pumpkin stalls in
 * autumn and a sun-hat ring in summer. Four seasonal stalls sell a 5-dollar
 * special (+15 HP). Vegetation/Materials expose no global foliage uniform, so
 * the tint lives in this system's own overlay meshes - existing materials are
 * never touched. Season + day persist in localStorage `havocbay-season`.
 */
import { softDot } from '../fx/softDot';
import * as THREE from 'three';
import { mats } from '../render/Mats';
import { streetSnow } from '../fx/StreetSnow';
import { cityArt } from './CityArt';
import { hook } from './Materials';
import { leafTexture, leafCardHook } from './TreeArt';
import { wholeTree } from './TreeKinds';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { charge } from '../core/Wallet';

const SEASONS = ['spring', 'summer', 'autumn', 'winter'] as const;
type Season = (typeof SEASONS)[number];
const SEASON_DAYS = 7;
const POOL_MAX = 1500;
const PARK_CENTRES: [number, number][] = [[-41, 41], [41, -41], [123, 41], [-123, -41], [205, 123], [-205, 123], [0, 41], [-82, -82]];
// One stall per season, at the spec anchors (interact radius reaches the sidewalk).
const STALLS: { x: number; z: number; season: Season; special: string }[] = [
  { x: 0, z: 0, season: 'spring', special: 'Blossom Tea' },
  { x: 82, z: -82, season: 'summer', special: 'Sun-Ripened Melon' },
  { x: -82, z: 82, season: 'autumn', special: 'Roasted Pumpkin Soup' },
  { x: 164, z: 164, season: 'winter', special: 'Mulled Winter Cider' },
];
/** from the crossing to the stall: on the pavement (the kerb is 9 m from the road centre) */
const OFF = { x: 25, z: 11.8 };
const STALL_COLOUR: Record<Season, number> = { spring: 0xff9ec4, summer: 0x37c8d8, autumn: 0xff7a26, winter: 0x7fd8c8 };
const CANOPY_COLOUR: Record<Season, number> = { spring: 0xffb7d5, summer: 0x3fa84e, autumn: 0xc4702c, winter: 0xeef4f8 };

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count;
  const c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
const flat = (g: THREE.BufferGeometry) => { const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n; };
function part(g: THREE.BufferGeometry, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0, hex = 0xffffff) {
  g.rotateX(rx); g.rotateY(ry); g.rotateZ(rz); g.translate(x, y, z);
  return tint(flat(g), hex);
}
const UP = new THREE.Vector3(0, 1, 0);
const nearAny = (x: number, z: number, pts: [number, number][], r: number) => pts.some(([px, pz]) => Math.hypot(x - px, z - pz) < r);

export class Seasons implements System {
  private group = new THREE.Group();
  private points!: THREE.Points;
  private pointsPos = new Float32Array(POOL_MAX * 3);
  private fall = new Float32Array(POOL_MAX);
  private phase = new Float32Array(POOL_MAX);
  private canopy!: THREE.InstancedMesh;
  private canopySpots: { x: number; y: number; z: number; s: number }[] = [];
  private pumpkins!: THREE.Mesh;
  private hats!: THREE.InstancedMesh;
  private frost!: THREE.Mesh;
  private heat!: THREE.Mesh;
  private heatMat!: THREE.ShaderMaterial;
  private hint: HTMLDivElement;
  private lastHint = '';
  private season: Season = 'spring';
  private dayInSeason = 0;
  private elapsedHours = 0;
  private buyCd = 0;
  private blip: { x: number; z: number; color: string; size?: number } | null = null;
  private blipT = 0;
  private tmpM = new THREE.Matrix4();
  private tmpQ = new THREE.Quaternion();
  private tmpV = new THREE.Vector3();
  private tmpS = new THREE.Vector3();
  private tmpC = new THREE.Color();

  constructor(private game: Game) {
    (game as any).seasons = this;
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffe9f4;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    this.loadSaved();
    this.buildCanopySpots();
    this.buildStalls();
    this.buildPumpkins();
    this.buildHats();
    this.buildSheets();
    this.buildPoints();
    this.group.name = 'seasons';
    this.group.visible = true;
    game.gfx.scene.add(this.group);
    this.applySeason(false);
  }

  private loadSaved() {
    try {
      const raw = localStorage.getItem('havocbay-season');
      if (!raw) return;
      const o = JSON.parse(raw);
      if (typeof o?.season === 'string' && (SEASONS as readonly string[]).includes(o.season)) this.season = o.season as Season;
      if (Number.isFinite(o?.day)) this.dayInSeason = Math.min(SEASON_DAYS - 1, Math.max(0, o.day | 0));
    } catch { /* corrupted save: start at spring */ }
  }
  private save() {
    try { localStorage.setItem('havocbay-season', JSON.stringify({ season: this.season, day: this.dayInSeason })); } catch { /* storage full */ }
  }

  private buildCanopySpots() {
    const spots: { x: number; y: number; z: number; s: number }[] = [];
    for (const [cx, cz] of PARK_CENTRES) {
      for (let i = 0; i < 6; i++) {
        const a = (i / 6) * Math.PI * 2 + (i % 2) * 0.3;
        const x = cx + Math.cos(a) * (13 + (i % 3) * 3), z = cz + Math.sin(a) * (13 + (i % 3) * 3);
        if (this.treeFits(x, z)) spots.push({ x, y: this.groundAt(x, z), z, s: 0.85 + (i % 3) * 0.18 });
      }
    }
    // Hero-roof canopies (visible blossom / amber blobs on the towers) - never hardcode heights.
    try {
      const roofs = (this.game.city as any).baseJumpRoofs as { x: number; z: number; roofY: number }[] | undefined;
      if (Array.isArray(roofs)) for (const r of roofs.slice(0, 6)) {
        if (Number.isFinite(r.roofY)) spots.push({ x: r.x + 6, y: r.roofY, z: r.z + 4, s: 0.6 });
      }
    } catch { /* no hero roofs yet */ }
    this.canopySpots = spots.slice(0, 64);
    const cards = cityArt.leaves, geo = cards ? wholeTree('round', 0.7, 6) : this.treeGeometry();
    const mat = cards ? hook(new THREE.MeshStandardMaterial({ roughness: 0.95, vertexColors: true, map: leafTexture(), alphaTest: 0.4, side: THREE.DoubleSide }), 'season-leaf-v1', leafCardHook) : mats.std({ roughness: 0.9, vertexColors: true });
    this.canopy = new THREE.InstancedMesh(geo, mat, this.canopySpots.length);
    this.canopy.name = 'seasons-canopy';
    this.canopy.castShadow = false;
    this.canopy.frustumCulled = false;
    this.group.add(this.canopy);
  }

  private groundAt(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* flat city */ }
    return 0.18;
  }
  /** off the roads (82 m grid, kerb at 9 m) and clear of buildings */
  private treeFits(x: number, z: number): boolean {
    const off = (v: number) => Math.abs(v - Math.round(v / 82) * 82);
    if (off(x) < 12 || off(z) < 12) return false;
    for (const b of this.game.city.buildings ?? []) if (Math.abs(x - b.x) < b.w / 2 + 3 && Math.abs(z - b.z) < b.d / 2 + 3) return false;
    return true;
  }
  /** a real tree (trunk + five leafy lobes, darker underneath), base at y = 0; the season tints it through instanceColor */
  private treeGeometry(): THREE.BufferGeometry {
    const parts: THREE.BufferGeometry[] = [part(new THREE.CylinderGeometry(0.16, 0.3, 3.4, 6), 0, 1.7, 0, 0, 0, 0, 0x4a3a30)];
    const lobes: [number, number, number, number][] = [[0, 4.3, 0, 1.75], [1.25, 3.7, 0.4, 1.25], [-1.1, 3.8, 0.7, 1.3], [-0.2, 3.6, -1.3, 1.25], [0.25, 5.4, -0.1, 1.15]];
    const v = new THREE.Vector3();
    for (const [x, y, z, r] of lobes) {
      const g = new THREE.IcosahedronGeometry(r, 2), pos = g.getAttribute('position');
      const col = new Float32Array(pos.count * 3);
      for (let i = 0; i < pos.count; i++) {
        v.fromBufferAttribute(pos, i);
        // same bump for the same direction: the shell stays closed
        const n = Math.sin(v.x * 5.1 + y) * Math.sin(v.y * 6.3 + x) * Math.sin(v.z * 5.7 + z);
        v.multiplyScalar(1 + n * 0.16); v.y *= 0.88;
        pos.setXYZ(i, v.x + x, v.y + y, v.z + z);
        const l = 0.42 + 0.5 * Math.min(1, Math.max(0, (v.y + y - 2.6) / 3.6)) + n * 0.3;
        col[i * 3] = l; col[i * 3 + 1] = l; col[i * 3 + 2] = l;
      }
      const f = flat(g); f.setAttribute('color', new THREE.BufferAttribute(col, 3)); f.computeVertexNormals();
      parts.push(f);
    }
    return mergeGeometries(parts, false)!;
  }

  private buildStalls() {
    const parts: THREE.BufferGeometry[] = [];
    const stripes = [0xff9ec4, 0xffffff, 0x37c8d8, 0xffffff, 0xff7a26, 0xffffff, 0x7fd8c8, 0xffffff];
    STALLS.forEach((s, i) => {
      const z = s.z + OFF.z, sx = s.x + OFF.x;
      parts.push(part(new THREE.BoxGeometry(7, 1.05, 1.8), sx, 0.7, z, 0, 0, 0, 0x7a5230));
      parts.push(part(new THREE.BoxGeometry(7.6, 0.16, 2.3), sx, 2.68, z, 0, 0, 0, STALL_COLOUR[s.season]));
      for (let k = 0; k < 4; k++) parts.push(part(new THREE.BoxGeometry(1.9, 0.5, 0.06), sx - 3 + k * 2, 2.48, z - 1.12, 0, 0, 0, stripes[k % 8]));
      for (const px of [-3.4, 3.4]) parts.push(part(new THREE.BoxGeometry(0.16, 2.5, 0.16), sx + px, 1.43, z - 1.02, 0, 0, 0, 0x4a3420));
      for (let j = 0; j < 4; j++) {
        parts.push(part(new THREE.BoxGeometry(0.65, 0.42, 0.65), sx - 2.6 + j * 1.7, 1.4, z - 0.4 + (j % 2) * 0.7, 0, 0, 0, STALL_COLOUR[s.season]));
        parts.push(part(new THREE.SphereGeometry(0.22, 8, 6), sx - 2.0 + j * 1.7, 1.42, z - 0.6, 0, 0, 0, [0xffd76a, 0xff5a4a, 0x7ac74f, 0xb46ae0][j]));
      }
      parts.push(part(new THREE.BoxGeometry(3.2, 0.7, 0.18), sx, 3.2, z - 0.9, 0, 0, 0, 0xffd76a));
      parts.push(part(new THREE.BoxGeometry(0.5, 0.5, 0.5), sx - 4.2, 0.43, z + 0.3, 0, 0.4, 0, STALL_COLOUR[s.season]));
    });
    const merged = mergeGeometries(parts, false);
    if (merged) {
      const mesh = new THREE.Mesh(merged, mats.std({ vertexColors: true, roughness: 0.85 }));
      mesh.name = 'seasons-stalls';
      mesh.castShadow = false;
      this.group.add(mesh);
    }
  }

  private buildPumpkins() {
    const parts: THREE.BufferGeometry[] = [];
    for (const [cx, cz] of [[-187, 11.8], [188, 11.8], [-187, -11.8], [57, -11.8]] as [number, number][]) {
      parts.push(part(new THREE.BoxGeometry(5.5, 1.08, 2.2), cx, 0.54, cz, 0, 0, 0, 0x8a6a3a));
      for (let i = 0; i < 6; i++) parts.push(part(new THREE.SphereGeometry(0.42, 9, 7), cx - 2 + (i % 3) * 2, 1.35, cz - 0.5 + Math.floor(i / 3) * 1.1, 0, 0, 0, i % 2 ? 0xff8a1e : 0xe86a12));
      parts.push(part(new THREE.CylinderGeometry(0.08, 0.08, 0.4, 6), cx - 2, 1.85, cz - 0.5, 0, 0, 0.3, 0x3a6a2a));
      parts.push(part(new THREE.BoxGeometry(4.6, 0.14, 2.4), cx, 2.3, cz, 0, 0, 0, 0xd8b36a));
    }
    const merged = mergeGeometries(parts, false);
    this.pumpkins = merged ? new THREE.Mesh(merged, mats.std({ vertexColors: true, roughness: 0.9 })) : new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), mats.basic());
    this.pumpkins.name = 'seasons-pumpkins';
    this.pumpkins.castShadow = false;
    this.pumpkins.visible = false;
    this.group.add(this.pumpkins);
  }

  private buildHats() {
    const geo = new THREE.ConeGeometry(0.55, 0.4, 9);
    this.hats = new THREE.InstancedMesh(geo, mats.std({ roughness: 0.8 }), PARK_CENTRES.length * 2);
    this.hats.name = 'seasons-sunhats';
    this.hats.castShadow = false;
    this.hats.frustumCulled = false;
    this.hats.visible = false;
    let idx = 0;
    for (const [cx, cz] of PARK_CENTRES) for (let k = 0; k < 2; k++) {
      this.tmpV.set(cx + (k ? 9 : -9), 1.1, cz + (k ? 5 : -5));
      this.tmpQ.setFromEuler(new THREE.Euler(0.1, 0, 0.05));
      this.tmpS.set(1, 1, 1);
      this.tmpM.compose(this.tmpV, this.tmpQ, this.tmpS);
      this.hats.setMatrixAt(idx, this.tmpM);
      this.hats.setColorAt(idx, this.tmpC.setHSL(0.08 + (idx % 4) * 0.08, 0.7, 0.6));
      idx++;
    }
    this.group.add(this.hats);
  }

  private buildSheets() {
    this.frost = streetSnow(-190, 190, 0, 0.4, 'seasons-frost');
    this.frost.visible = false;
    this.group.add(this.frost);
    this.heatMat = new THREE.ShaderMaterial({
      transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
      uniforms: { uTime: { value: 0 } },
      vertexShader: 'uniform float uTime; varying vec2 vUv; void main(){ vUv = uv; vec3 p = position; p.y += sin(p.x * 0.35 + uTime * 2.2) * 0.18 + sin(p.z * 0.5 - uTime * 1.7) * 0.12; gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0); }',
      fragmentShader: 'varying vec2 vUv; uniform float uTime; void main(){ float bands = 0.5 + 0.5 * sin(vUv.x * 90.0 + uTime * 3.0 + sin(vUv.y * 12.0) * 2.0); float edge = smoothstep(0.0, 0.25, vUv.x) * smoothstep(1.0, 0.75, vUv.x) * smoothstep(0.0, 0.3, vUv.y) * smoothstep(1.0, 0.7, vUv.y); gl_FragColor = vec4(1.0, 0.95, 0.85, 0.10 * bands * edge); }',
    });
    this.heat = new THREE.Mesh(new THREE.PlaneGeometry(240, 20), this.heatMat);
    this.heat.rotation.x = -Math.PI / 2;
    this.heat.position.set(0, 0.45, 0);
    this.heat.name = 'seasons-heat';
    this.heat.visible = false;
    this.group.add(this.heat);
  }

  private buildPoints() {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(this.pointsPos, 3));
    this.points = new THREE.Points(geo, new THREE.PointsMaterial({ map: softDot(), color: 0xffb7d5, size: 0.12, sizeAttenuation: true, transparent: true, opacity: 0.95, depthWrite: false }));
    this.points.name = 'seasons-particles';
    this.points.frustumCulled = false;
    this.points.visible = false;
    for (let i = 0; i < POOL_MAX; i++) {
      this.pointsPos[i * 3] = (Math.random() - 0.5) * 130;
      this.pointsPos[i * 3 + 1] = Math.random() * 22;
      this.pointsPos[i * 3 + 2] = (Math.random() - 0.5) * 130;
      this.fall[i] = 0.7 + Math.random() * 0.9;
      this.phase[i] = Math.random() * 6.28;
    }
    this.group.add(this.points);
  }

  private applySeason(announce: boolean) {
    const col = CANOPY_COLOUR[this.season];
    for (let i = 0; i < this.canopySpots.length; i++) {
      const s = this.canopySpots[i];
      this.tmpV.set(s.x, s.y, s.z);
      this.tmpQ.setFromAxisAngle(UP, i * 2.4);
      this.tmpS.setScalar(s.s);
      this.tmpM.compose(this.tmpV, this.tmpQ, this.tmpS);
      this.canopy.setMatrixAt(i, this.tmpM);
      this.canopy.setColorAt(i, this.tmpC.setHex(col).offsetHSL(0, 0, ((i * 37) % 5 - 2) * 0.02));
    }
    this.canopy.instanceMatrix.needsUpdate = true;
    if (this.canopy.instanceColor) this.canopy.instanceColor.needsUpdate = true;
    const mat = this.points.material as THREE.PointsMaterial;
    if (this.season === 'spring') { mat.color.setHex(0xffb7d5); mat.size = 0.12; this.points.geometry.setDrawRange(0, POOL_MAX); }
    else if (this.season === 'autumn') { mat.color.setHex(0xc8702a); mat.size = 0.14; this.points.geometry.setDrawRange(0, 1000); }
    else this.points.geometry.setDrawRange(0, 0);
    this.pumpkins.visible = this.season === 'autumn';
    this.hats.visible = this.season === 'summer';
    this.save();
    if (announce) {
      this.game.bus.emit('toast', { big: `${this.season.toUpperCase()} HAS ARRIVED`, small: `Day ${this.dayInSeason + 1} of ${SEASON_DAYS} - seasonal stalls are open city-wide` });
      this.blip = { x: OFF.x, z: OFF.z, color: '#ffd76a', size: 2 };
      this.game.blips.push(this.blip);
      this.blipT = 60;
    }
  }

  /** Cheat / demo: force the next season (test harness may call it). */
  advance() { this.dayInSeason = SEASON_DAYS - 1; this.elapsedHours = 24; }

  private setHint(text: string) {
    if (text === this.lastHint) return;
    this.lastHint = text;
    this.hint.textContent = text;
    this.hint.style.opacity = text ? '1' : '0';
  }

  update(dt: number) {
    if (dt <= 0) return;
    const g = this.game, p = g.player.position;
    // Season clock: dt * timeScale = in-game hours (showreel clock jumps never fake a day).
    this.elapsedHours += dt * Math.max(g.gfx.timeScale, 1 / 3600);
    if (this.elapsedHours >= 24) {
      this.elapsedHours -= 24;
      this.dayInSeason++;
      if (this.dayInSeason >= SEASON_DAYS) {
        this.dayInSeason = 0;
        const idx = (SEASONS.indexOf(this.season) + 1) % SEASONS.length;
        this.season = SEASONS[idx];
        this.applySeason(true);
      } else this.save();
    }
    this.buyCd = Math.max(0, this.buyCd - dt);
    if (this.blipT > 0) {
      this.blipT -= dt;
      if (this.blipT <= 0 && this.blip) { const i = g.blips.indexOf(this.blip); if (i >= 0) g.blips.splice(i, 1); this.blip = null; }
    }
    const nearPark = nearAny(p.x, p.z, PARK_CENTRES, 600);
    const nearAvenue = Math.abs(p.z) < 600 && Math.abs(p.x) < 500;
    // Falling petals (spring) / leaves (autumn) - only when near a park.
    const falling = (this.season === 'spring' || this.season === 'autumn') && nearPark
      && !(g as any).winterFest?.group?.visible; // the snow festival owns the air: never leaves and snow at once
    if (falling !== this.points.visible) this.points.visible = falling;
    if (falling) {
      this.points.position.set(p.x, 0, p.z);
      const pos = this.pointsPos, count = this.season === 'spring' ? POOL_MAX : 1000;
      for (let i = 0; i < count; i++) {
        pos[i * 3 + 1] -= this.fall[i] * dt;
        pos[i * 3] += Math.sin(this.phase[i] + g.time * 1.4) * dt * 1.1;
        pos[i * 3 + 2] += dt * 1.3;
        if (pos[i * 3 + 1] < 0) { pos[i * 3 + 1] = 20 + Math.random() * 4; pos[i * 3] = (Math.random() - 0.5) * 130; pos[i * 3 + 2] = (Math.random() - 0.5) * 130; }
        if (pos[i * 3] > 65) pos[i * 3] -= 130;
        if (pos[i * 3 + 2] > 65) pos[i * 3 + 2] -= 130;
      }
      (this.points.geometry.getAttribute('position') as THREE.BufferAttribute).needsUpdate = true;
    }
    if (this.heat.visible !== (this.season === 'summer' && nearAvenue)) this.heat.visible = this.season === 'summer' && nearAvenue;
    if (this.heat.visible) this.heatMat.uniforms.uTime.value = g.time;
    if (this.frost.visible !== (this.season === 'winter' && nearAvenue)) this.frost.visible = this.season === 'winter' && nearAvenue;
    if (g.player.vehicle || g.dead) { this.setHint(''); return; }
    let hinted = false;
    if (this.buyCd <= 0) {
      for (const s of STALLS) {
        if (Math.hypot(p.x - s.x - OFF.x, p.z - s.z - OFF.z) < 4.5) {
          this.setHint(`E - ${s.season} special: ${s.special}, 5 dollars (+15 HP)`);
          hinted = true;
          if (g.input.pressed('KeyE') && g.player.cash >= 5) {
            charge(g, 5, 'season stall');
            g.player.health = Math.min(100, g.player.health + 15);
            this.buyCd = 15;
            g.bus.emit('toast', { big: s.special.toUpperCase(), small: `${s.season} stall - +15 HP` });
          }
          break;
        }
      }
    }
    if (!hinted) this.setHint('');
  }

  debug() {
    return {
      active: this.points.visible || this.pumpkins.visible || this.heat.visible || this.frost.visible,
      visible: this.group.visible,
      season: this.season, day: this.dayInSeason + 1, seasonDays: SEASON_DAYS,
      particles: this.points.visible ? (this.season === 'spring' ? POOL_MAX : 1000) : 0,
      stalls: STALLS.length, canopy: this.canopySpots.length,
    };
  }
}

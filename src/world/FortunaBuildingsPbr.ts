/**
 * S495 - Fortuna buildings PBR: CC0 PBR re-skins laid over the existing Hotel Fortuna slab
 * (IslandHotel) and Fort Esperanza walls (IslandFort), never rebuilding either. One merged
 * patch mesh per building (plaster / stone / corrugated-metal overlays, world-space UVs,
 * wet-darkening, distance fade), one InstancedMesh for apron barrels, crates and stain
 * markers. Hold-E wall cleaning pays 40-90 dollars per spot, clean for 20 real minutes.
 * Uses already-credited on-disk CC0 sets (white_plaster_02, plastered_wall_02,
 * corrugated_iron); if a texture file is missing the patches hide and the procedural
 * buildings stay. Zero per-frame allocation; all work skipped beyond 600 m.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { Assets } from '../render/Assets';
import { globalUniforms } from '../render/Gfx';
import { baseHook, hook, wetHook, worldUVHook } from './Materials';
import { FORT, RESORT } from './IslandLayout';
import { props } from '../render/PropKit';
import { inst, type InstHandle } from '../render/SharedInst';
import type { Game, System } from '../core/Game';

const FADE_NEAR = 92, FADE_FAR = 120;
const HOLD = 3, CLEAN_SECS = 1200;
const HOTEL = { x: RESORT.x + 8, z: RESORT.z + 12, w: 58, d: 15, floors: 5, fl: 3.4 };
const FORT_R = 25;
const HOTEL_REST = { x: HOTEL.x, z: HOTEL.z + 14 }; // 5.5 m south of the hotel footprint
const FORT_REST = { x: FORT.x, z: FORT.z + 30 }; // 4 m south of the fort wall ring
const WOOD = 0x8a6238, RUST = 0xa85a30, TEAL = 0x2a7a86, CREAM = 0xd8d0bc, DARK = 0x2c2c30, STAIN = 0x241a10;

function mulberry(seed: number) {
  let a = seed >>> 0;
  return () => { a |= 0; a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

function tex(name: string, kind: string, srgb: boolean) {
  return Assets.texture(`assets/textures/${name}/${name}_${kind}_1k.jpg`, { srgb, aniso: 4 });
}

function fadeHook() {
  return (s: THREE.WebGLProgramParametersWithUniforms) => {
    s.fragmentShader = s.fragmentShader.replace('#include <map_fragment>', `#include <map_fragment>
      diffuseColor.a *= smoothstep(${FADE_FAR.toFixed(1)}, ${FADE_NEAR.toFixed(1)}, length(cameraPosition - vHbW)) * 0.92;`);
  };
}

/** Thin overlay plane, rotated to face outward (normal = +z after yaw). */
function wallPlane(w: number, h: number, x: number, y: number, z: number, yaw: number): THREE.BufferGeometry {
  const g = new THREE.PlaneGeometry(w, h);
  g.applyMatrix4(new THREE.Matrix4().makeRotationY(yaw).setPosition(x, y, z));
  return g;
}

interface Spot { x: number; y: number; z: number; clean: number; }

export class FortunaBuildingsPbr implements System {
  private root = new THREE.Group();
  private hotelMesh = new THREE.Mesh(new THREE.BufferGeometry());
  private fortMesh = new THREE.Mesh(new THREE.BufferGeometry());
  private roofMesh!: THREE.Mesh;
  private props!: THREE.InstancedMesh;
  private hint = document.createElement('div');
  private texturesOk = true;
  private visible = false;
  private cleaning = -1;
  private holdT = 0;
  private spots: Spot[] = [];
  private propDefs: { x: number; y: number; z: number; sx: number; sy: number; sz: number; yaw: number; color: number; stain: boolean }[] = [];
  private cleanedTotal = 0;
  private restRings: InstHandle[] = [];

  constructor(private game: Game) {
    (game as any).fortunaBuildingsPbr = this;
    this.root.name = 'fortuna-buildings-pbr';
    this.game.gfx.scene.add(this.root);
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffe9b0;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    const gy = (x: number, z: number) => this.groundY(x, z);
    const hy = gy(HOTEL.x + 6, HOTEL.z - 2) + 0.4; // slab base, matches IslandHotel
    const fy = gy(FORT.x, FORT.z);
    this.buildSpots(hy, fy);
    try {
      const mkMat = (name: string, color: number, rough: number, metal: number) => hook(new THREE.MeshStandardMaterial({
        map: tex(name, 'diff', true), normalMap: tex(name, 'nor_gl', false),
        roughnessMap: tex(name, 'rough', false), color, roughness: rough, metalness: metal,
        transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
      }), `fortuna-${name}-v1`, baseHook, worldUVHook(1 / 4), fadeHook(), wetHook(1.1));
      this.hotelMesh = this.mkPatch(mkMat('white_plaster_02', 0xffffff, 0.85, 0.02), 'fortuna-hotel-pbr', this.buildHotelParts(hy));
      this.fortMesh = this.mkPatch(mkMat('plastered_wall_02', 0xbfb2a0, 0.95, 0.0), 'fortuna-fort-pbr', this.buildFortParts(fy));
      // Corrugated-metal roof / apron plate over the fort keep ruin + a terrace strip.
      const flatPlane = (w: number, d: number, x: number, y: number, z: number) => {
        const g = new THREE.PlaneGeometry(w, d); g.rotateX(-Math.PI / 2); g.translate(x, y, z); return g;
      };
      const roofParts: THREE.BufferGeometry[] = [
        flatPlane(12.4, 12.4, FORT.x + 4, fy + 4.35, FORT.z - 8),
        flatPlane(40, HOTEL.d - 1, HOTEL.x, hy + HOTEL.floors * HOTEL.fl + 0.06, HOTEL.z),
      ];
      this.roofMesh = this.mkPatch(mkMat('corrugated_iron', 0xc8a888, 0.8, 0.45), 'fortuna-roof-pbr', roofParts);
    } catch { this.texturesOk = false; }
    fetch('/assets/textures/white_plaster_02/white_plaster_02_diff_1k.jpg').then((r) => { r.body?.cancel(); if (!r.ok) this.texturesOk = false; }).catch(() => { this.texturesOk = false; });
    this.buildProps(gy);
    this.buildRest(gy);
  }

  private buildRest(gy: (x: number, z: number) => number) {
    // At rest each front shows exactly one lettered sign and one 2.5 m ring
    // on its own pavement (sign 2.5 m north of the ring, 2 m+ clear of the
    // wall); apron crates show only while a wall-cleaning run is live.
    props.add(this.root, 'sign', { x: HOTEL_REST.x, y: gy(HOTEL_REST.x, HOTEL_REST.z - 2.5), z: HOTEL_REST.z - 2.5, text: 'HOTEL', color: TEAL });
    this.restRings.push(inst.add('ring', { x: HOTEL_REST.x, y: gy(HOTEL_REST.x, HOTEL_REST.z) + 0.12, z: HOTEL_REST.z, scale: 2.5, color: TEAL, owner: this.root }));
    props.add(this.root, 'sign', { x: FORT_REST.x, y: gy(FORT_REST.x, FORT_REST.z - 2.5), z: FORT_REST.z - 2.5, text: 'FORT', color: RUST });
    this.restRings.push(inst.add('ring', { x: FORT_REST.x, y: gy(FORT_REST.x, FORT_REST.z) + 0.12, z: FORT_REST.z, scale: 2.5, color: RUST, owner: this.root }));
  }

  debug() {
    const p = this.game.player.position;
    return { active: this.cleaning >= 0, visible: this.visible, buildings: 2, cleaned: this.spots.filter((s) => s.clean > 0).length,
      cleanedTotal: this.cleanedTotal, spots: this.spots.length, texturesOk: this.texturesOk,
      playerDist: +Math.min(Math.hypot(p.x - HOTEL.x, p.z - HOTEL.z), Math.hypot(p.x - FORT.x, p.z - FORT.z)).toFixed(1),
      wet: +globalUniforms.uWet.value.toFixed(2) };
  }

  private groundY(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* flat fallback */ }
    return 0;
  }

  private mkPatch(mat: THREE.Material, name: string, parts: THREE.BufferGeometry[]): THREE.Mesh {
    const merged = parts.length ? mergeGeometries(parts.map((g) => g.toNonIndexed())) : null;
    parts.forEach((g) => g.dispose());
    const m = new THREE.Mesh(merged ?? new THREE.BufferGeometry(), mat);
    m.name = name; m.renderOrder = 3; m.receiveShadow = true; m.frustumCulled = false; m.visible = false;
    this.root.add(m);
    return m;
  }

  private buildHotelParts(hy: number): THREE.BufferGeometry[] {
    const parts: THREE.BufferGeometry[] = [];
    const nZ = HOTEL.z - HOTEL.d / 2 - 0.14, sZ = HOTEL.z + HOTEL.d / 2 + 0.14;
    for (let f = 0; f < HOTEL.floors; f++) {
      const y = hy + f * HOTEL.fl + 1.5;
      parts.push(wallPlane(HOTEL.w - 1, 2.3, HOTEL.x, y, nZ, 0));          // glass band, north
      parts.push(wallPlane(HOTEL.w - 1, 2.3, HOTEL.x, y, sZ, Math.PI));     // glass band, south
      parts.push(wallPlane(0.1, 2.3, HOTEL.x - HOTEL.w / 2 - 0.14, y, HOTEL.z, Math.PI / 2));
      parts.push(wallPlane(0.1, 2.3, HOTEL.x + HOTEL.w / 2 + 0.14, y, HOTEL.z, -Math.PI / 2));
    }
    parts.push(wallPlane(HOTEL.w + 2, 2.2, HOTEL.x, hy - 1.0, HOTEL.z + HOTEL.d / 2 + 1.1, Math.PI)); // podium face
    parts.push(wallPlane(HOTEL.w + 2, 2.2, HOTEL.x, hy - 1.0, HOTEL.z - HOTEL.d / 2 - 1.1, 0));
    return parts;
  }

  private buildFortParts(fy: number): THREE.BufferGeometry[] {
    const parts: THREE.BufferGeometry[] = [];
    const N = 8, R = FORT_R + 1.4;
    for (let i = 0; i < N; i++) {
      const a0 = (i / N) * Math.PI * 2 + Math.PI / 8, a1 = ((i + 1) / N) * Math.PI * 2 + Math.PI / 8;
      const x0 = FORT.x + Math.cos(a0) * R, z0 = FORT.z + Math.sin(a0) * R;
      const x1 = FORT.x + Math.cos(a1) * R, z1 = FORT.z + Math.sin(a1) * R;
      const len = Math.hypot(x1 - x0, z1 - z0);
      const midA = (a0 + a1) / 2;
      // Skip the east gate opening (angle ~0) and the two ramp breaches.
      if (Math.abs(Math.atan2(Math.sin(midA), Math.cos(midA))) < 0.3) continue;
      if (Math.abs(Math.atan2(Math.sin(midA - (Math.PI - 0.25)), Math.cos(midA - (Math.PI - 0.25)))) < 0.18) continue;
      if (Math.abs(Math.atan2(Math.sin(midA - (Math.PI + 0.25)), Math.cos(midA - (Math.PI + 0.25)))) < 0.18) continue;
      parts.push(wallPlane(len, 5.0, (x0 + x1) / 2, fy + 1.6, (z0 + z1) / 2, -midA));
    }
    const bastion = new THREE.CylinderGeometry(FORT_R + 1.6, FORT_R + 1.7, 6.4, 18, 1, true);
    const a = (6 / 8) * Math.PI * 2 + Math.PI / 8;
    bastion.translate(FORT.x + Math.cos(a) * FORT_R, fy + 2.0, FORT.z + Math.sin(a) * FORT_R);
    parts.push(bastion);
    parts.push(wallPlane(12.4, 4.2, FORT.x + 4, fy + 1.6, FORT.z - 8 - 0.8, Math.PI));
    return parts;
  }

  private buildSpots(hy: number, fy: number) {
    this.spots = [
      { x: HOTEL.x - 14, y: hy + 4.6, z: HOTEL.z - HOTEL.d / 2 - 0.4, clean: 0 },
      { x: HOTEL.x + 10, y: hy + 8.0, z: HOTEL.z + HOTEL.d / 2 + 0.4, clean: 0 },
      { x: HOTEL.x + 20, y: hy + 11.4, z: HOTEL.z - HOTEL.d / 2 - 0.4, clean: 0 },
    ];
    for (let k = 0; k < 3; k++) {
      const a = 0.8 + k * 1.9;
      this.spots.push({ x: FORT.x + Math.cos(a) * (FORT_R + 1.6), y: fy + 1.8, z: FORT.z + Math.sin(a) * (FORT_R + 1.6), clean: 0 });
    }
  }

  private buildProps(gy: (x: number, z: number) => number) {
    const rng = mulberry(495);
    const defs: { x: number; y: number; z: number; sx: number; sy: number; sz: number; yaw: number; color: number; stain: boolean }[] = [];
    for (let i = 0; i < 8; i++) { // hotel south apron
      const x = HOTEL.x - 26 + i * 7.3, z = HOTEL.z + 13 + (i % 2) * 4;
      defs.push({ x, y: gy(x, z) + 0.55, z, sx: 1.1, sy: 1.1, sz: 1.1, yaw: rng() * 6.28, color: i % 3 === 0 ? TEAL : i % 3 === 1 ? WOOD : RUST, stain: false });
    }
    for (let i = 0; i < 8; i++) { // fort east apron, clear of the gate mouth
      const x = FORT.x + 33 + (i % 4) * 3.2, z = FORT.z - 12 + Math.floor(i / 4) * 24 + (i % 3) * 1.5;
      defs.push({ x, y: gy(x, z) + 0.55, z, sx: 1.15, sy: 1.15, sz: 1.15, yaw: rng() * 6.28, color: i % 2 ? CREAM : WOOD, stain: false });
    }
    for (const s of this.spots) {
      const cx = Math.abs(s.x - HOTEL.x) + Math.abs(s.z - HOTEL.z) < Math.abs(s.x - FORT.x) + Math.abs(s.z - FORT.z) ? HOTEL : FORT;
      defs.push({ x: s.x, y: s.y, z: s.z, sx: 3.2, sy: 2.4, sz: 0.08, yaw: Math.atan2(s.x - cx.x, s.z - cx.z), color: STAIN, stain: true });
    }
    this.propDefs = defs;
    const geo = new THREE.BoxGeometry(1, 1, 1);
    this.props = new THREE.InstancedMesh(geo, new THREE.MeshStandardMaterial({ roughness: 0.8, metalness: 0.15 }), defs.length);
    this.props.name = 'fortuna-building-props'; this.props.castShadow = false; this.props.frustumCulled = false;
    this.refreshProps();
    this.root.add(this.props);
  }

  private refreshProps(live = false) {
    if (!this.props) return;
    const m = new THREE.Matrix4(), q = new THREE.Quaternion(), up = new THREE.Vector3(0, 1, 0);
    const v = new THREE.Vector3(), sc = new THREE.Vector3(), col = new THREE.Color();
    let stainIdx = 0;
    for (let i = 0; i < this.propDefs.length; i++) {
      const d = this.propDefs[i];
      const hidden = (d.stain && this.spots[stainIdx++]?.clean > 0) || (!d.stain && !live);
      v.set(d.x, d.y, d.z); q.setFromAxisAngle(up, d.yaw);
      sc.set(d.sx, d.sy, d.sz); if (hidden) sc.set(0, 0, 0);
      m.compose(v, q, sc); this.props.setMatrixAt(i, m);
      this.props.setColorAt(i, col.setHex(d.color));
    }
    this.props.instanceMatrix.needsUpdate = true;
    if (this.props.instanceColor) this.props.instanceColor.needsUpdate = true;
  }

  private setHint(text: string) { if (this.hint.textContent !== text) this.hint.textContent = text; this.hint.style.opacity = text ? '1' : '0'; }

  update(dt: number) {
    if (dt <= 0) return;
    const p = this.game.player.position;
    const d = Math.min(Math.hypot(p.x - HOTEL.x, p.z - HOTEL.z), Math.hypot(p.x - FORT.x, p.z - FORT.z));
    this.visible = d <= 600;
    this.root.visible = this.visible;
    if (!this.visible) { this.setHint(''); this.cleaning = -1; return; }
    const nightReset = this.game.gfx.timeOfDay >= 0 && this.game.gfx.timeOfDay < 6;
    let dirty = false;
    for (const s of this.spots) {
      if (s.clean > 0) { s.clean -= dt; if (s.clean <= 0 || nightReset) { s.clean = 0; dirty = true; } }
    }
    if (dirty) this.refreshProps(this.cleaning >= 0);
    this.hotelMesh.visible = this.fortMesh.visible = this.roofMesh.visible = this.texturesOk;
    this.props.visible = true;
    if (this.game.player.vehicle || this.game.dead) { this.setHint(''); if (this.cleaning >= 0) { this.cleaning = -1; this.refreshProps(false); } return; }
    let hint = '';
    if (this.cleaning >= 0) {
      const s = this.spots[this.cleaning];
      if (Math.hypot(p.x - s.x, p.z - s.z) > 3.2 || !this.game.input.down('KeyE')) {
        this.cleaning = -1; this.holdT = 0; this.refreshProps(false);
      } else {
        this.holdT += dt;
        hint = `SCRUBBING - HOLD E ${Math.min(HOLD, this.holdT).toFixed(1)} / ${HOLD} s`;
        if (this.holdT >= HOLD) {
          this.cleaning = -1; this.holdT = 0;
          s.clean = CLEAN_SECS; this.cleanedTotal++;
          const pay = 40 + Math.floor(Math.random() * 51);
          this.game.bus.emit('cash', { amount: pay, reason: 'fortuna wall clean' });
          this.game.bus.emit('toast', { big: 'WALL CLEANED!', small: `+${pay} dollars - stays clean 20 minutes` });
          this.refreshProps(false);
        }
      }
    } else {
      for (let i = 0; i < this.spots.length; i++) {
        const s = this.spots[i];
        if (s.clean > 0) continue;
        if (Math.hypot(p.x - s.x, p.z - s.z) < 3.2) {
          hint = 'E - hold to scrub the weather-stained wall';
          if (this.game.input.pressed('KeyE')) { this.cleaning = i; this.holdT = 0; this.refreshProps(true); }
          break;
        }
      }
    }
    this.setHint(hint);
  }
}

/**
 * S197 - Sidewalk PBR realism upgrade: instanced tactile kerb pads at every crossing and 24
 * instanced corner kits (bench + planter + bollards). The paving itself is the slab material (Roads.ts
 * slabMaterial + DistrictStyle hbPave); do not lay a see-through sheet over it, that hides the pattern.
 * Hold E for 3 s at any of 12 gum/litter spots to power-wash it for 40-90 dollars (clean 20
 * real minutes, re-dirtying overnight).
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { globalUniforms } from '../render/Gfx';
import type { Game, System } from '../core/Game';

const PITCH = 82, ROAD = 18, HALF = 6;
const SLAB = 0.18, PATCH_Y = 0.19;
const CLEAN_SECONDS = 1200; // 20 real minutes

/** 12 wash spots, 3 per district, parked on sidewalk strips (road +/- 11.25 m). */
const SPOTS: { x: number; z: number; cleanUntil: number }[] = [
  { x: -41 + 11.25, z: -41 + 20, cleanUntil: 0 }, { x: -41 - 11.25, z: -41 - 20, cleanUntil: 0 },
  { x: -41 + 20, z: -41 + 11.25, cleanUntil: 0 },
  { x: 164 + 11.25, z: 41 - 20, cleanUntil: 0 }, { x: 164 - 11.25, z: 41 + 20, cleanUntil: 0 },
  { x: 164 - 20, z: 41 + 11.25, cleanUntil: 0 },
  { x: -369 + 11.25, z: 41 + 20, cleanUntil: 0 }, { x: -369 - 11.25, z: 41 - 20, cleanUntil: 0 },
  { x: -369 + 20, z: 41 - 11.25, cleanUntil: 0 },
  { x: 41 + 11.25, z: 369 - 20, cleanUntil: 0 }, { x: 41 - 11.25, z: 369 + 20, cleanUntil: 0 },
  { x: 41 - 20, z: 369 - 11.25, cleanUntil: 0 },
];

const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _e = new THREE.Euler();
const _p = new THREE.Vector3();
const _s = new THREE.Vector3(1, 1, 1);
const _c = new THREE.Color();

function paint(geo: THREE.BufferGeometry, color: number): THREE.BufferGeometry {
  _c.set(color); const n = geo.attributes.position.count; const col = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { col[i * 3] = _c.r; col[i * 3 + 1] = _c.g; col[i * 3 + 2] = _c.b; }
  geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
  return geo;
}

function colBox(w: number, h: number, d: number, x: number, y: number, z: number, yaw: number, color: number): THREE.BufferGeometry {
  const g = paint(new THREE.BoxGeometry(w, h, d), color);
  g.applyMatrix4(new THREE.Matrix4().makeRotationY(yaw).setPosition(x, y, z));
  return g;
}

function colCyl(r: number, h: number, x: number, y: number, z: number, color: number, seg = 10): THREE.BufferGeometry {
  const g = paint(new THREE.CylinderGeometry(r, r, h, seg), color);
  g.translate(x, y, z);
  return g;
}

function colSph(r: number, x: number, y: number, z: number, color: number, sy = 1, seg = 9): THREE.BufferGeometry {
  const g = paint(new THREE.SphereGeometry(r, seg, Math.max(6, seg - 2)), color);
  g.applyMatrix4(new THREE.Matrix4().makeScale(1, sy, 1).setPosition(x, y, z));
  return g;
}

export class SidewalkPbr implements System {
  private root = new THREE.Group();
  private pads!: THREE.InstancedMesh; // gum/litter spot decals, one draw
  private furniture!: THREE.InstancedMesh; // 24 corner kits, one draw
  private padIndex = new Map<string, number>(); // spot key -> pads instance index
  private visible = false;
  private holdT = 0; private holdIdx = -1;
  private prevHour = -1;
  private hint = document.createElement('div');
  private readonly dummy = new THREE.Object3D();

  constructor(private game: Game) {
    (game as any).sidewalkPbr = this;
    this.root.name = 'sidewalk-pbr'; this.root.visible = false;
    game.gfx.scene.add(this.root);
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffe9b0;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    this.buildPads();
    this.buildFurniture();
  }

  debug() {
    return {
      active: this.holdIdx >= 0 && this.holdT > 0,
      visible: this.visible,
      spots: SPOTS.length,
      clean: SPOTS.filter((s) => this.game.time < s.cleanUntil).length,
      
      wet: +globalUniforms.uWet.value.toFixed(2), hour: this.game.gfx.timeOfDay,
    };
  }

  /** One dirty decal per wash spot - single InstancedMesh. (The tactile pads that were here lay on the road centre line, a tan plate on every
   *  zebra crossing; the real ones at the kerbs are decals of Roads.ts.) */
  private buildPads() {
    const count = SPOTS.length;
    const geo = new THREE.PlaneGeometry(1, 1); geo.rotateX(-Math.PI / 2);
    this.pads = new THREE.InstancedMesh(geo, new THREE.MeshStandardMaterial({
      color: 0xffffff, roughness: 0.9, metalness: 0, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4,
    }), count);
    this.pads.name = 'sidewalk-pbr-pads'; this.pads.renderOrder = 3; this.pads.frustumCulled = false;
    let idx = 0;
    SPOTS.forEach((spot, si) => {
      this.dummy.position.set(spot.x, PATCH_Y + 0.006, spot.z);
      this.dummy.rotation.set(0, si * 0.7, 0);
      this.dummy.scale.set(1.7, 1, 1.7);
      this.dummy.updateMatrix();
      this.pads.setMatrixAt(idx, this.dummy.matrix);
      this.pads.setColorAt(idx, _c.setHex(0x4a4238));
      this.padIndex.set(`${spot.x},${spot.z}`, idx);
      idx++;
    });
    this.pads.count = idx;
    this.pads.instanceMatrix.needsUpdate = true;
    if (this.pads.instanceColor) this.pads.instanceColor.needsUpdate = true;
    this.root.add(this.pads);
  }

  /** Corner kit: bench, planter with foliage, two bollards - instanced on 24 corners. */
  private buildFurniture() {
    const parts: THREE.BufferGeometry[] = [
      colBox(1.9, 0.09, 0.5, -1.2, 0.45, 0, 0, 0x8a5f36),
      colBox(1.9, 0.5, 0.09, -1.2, 0.85, -0.24, 0, 0x7a5230),
      colBox(0.1, 0.45, 0.45, -2.05, 0.22, 0, 0, 0x3a3a42),
      colBox(0.1, 0.45, 0.45, -0.35, 0.22, 0, 0, 0x3a3a42),
      colBox(1.3, 0.55, 1.3, 1.3, 0.27, 0, 0, 0x6b4a2e),
      colBox(1.15, 0.12, 1.15, 1.3, 0.56, 0, 0, 0x8a5f36),
      colSph(0.42, 1.05, 0.95, -0.25, 0x4a7c3a, 1.15, 9),
      colSph(0.38, 1.6, 0.9, 0.3, 0x5a8c46, 1.1, 9),
      colSph(0.3, 1.25, 1.2, 0.05, 0x6fa04e, 1, 8),
      colCyl(0.16, 0.95, 0, 0.48, 1.6, 0x8a8f96, 10),
      colSph(0.19, 0, 0.98, 1.6, 0xd8a020, 0.7, 8),
      colCyl(0.16, 0.95, 0, 0.48, -1.6, 0x8a8f96, 10),
      colSph(0.19, 0, 0.98, -1.6, 0xd8a020, 0.7, 8),
    ];
    const geo = mergeGeometries(parts)!; parts.forEach((g) => g.dispose());
    this.furniture = new THREE.InstancedMesh(geo, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.85 }), 24);
    this.furniture.name = 'sidewalk-pbr-furniture'; this.furniture.castShadow = true; this.furniture.frustumCulled = false;
    let idx = 0, seed = 19713;
    const rnd = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
    for (let kx = -HALF; kx <= HALF && idx < 24; kx++) for (let kz = -HALF; kz <= HALF && idx < 24; kz++) {
      if (((kx * 7 + kz * 11) % 5) !== 0) continue; // emptiest corners only
      const sx = kx * PITCH + (rnd() < 0.5 ? ROAD / 2 + 2.25 : -(ROAD / 2 + 2.25));
      const sz = kz * PITCH + (rnd() < 0.5 ? ROAD / 2 + 2.25 : -(ROAD / 2 + 2.25));
      this.dummy.position.set(sx, SLAB, sz);
      this.dummy.rotation.set(0, Math.round(rnd() * 3) * Math.PI / 2, 0);
      this.dummy.scale.setScalar(1);
      this.dummy.updateMatrix();
      this.furniture.setMatrixAt(idx, this.dummy.matrix);
      this.furniture.setColorAt(idx, _c.setHex(0xffffff));
      idx++;
    }
    this.furniture.count = idx;
    this.furniture.instanceMatrix.needsUpdate = true;
    if (this.furniture.instanceColor) this.furniture.instanceColor.needsUpdate = true;
    this.root.add(this.furniture);
  }

  private refreshSpotColors() {
    SPOTS.forEach((s) => {
      const i = this.padIndex.get(`${s.x},${s.z}`); if (i === undefined) return;
      this.pads.setColorAt(i, _c.setHex(this.game.time < s.cleanUntil ? 0x8fb8d8 : 0x4a4238));
    });
    if (this.pads.instanceColor) this.pads.instanceColor.needsUpdate = true;
  }

  update(dt: number) {
    if (dt <= 0) return;
    const p = this.game.player.position;
    this.visible = Math.abs(p.x) < 1100 && Math.abs(p.z) < 1100;
    this.root.visible = this.visible;
    if (!this.visible) { this.hint.style.opacity = '0'; this.holdT = 0; this.holdIdx = -1; return; }
    const hour = this.game.gfx.timeOfDay;
    if (this.prevHour >= 20 && hour < 5 && SPOTS.some((s) => s.cleanUntil > 0)) {
      SPOTS.forEach((s) => { s.cleanUntil = 0; }); this.refreshSpotColors();
    }
    this.prevHour = hour;
    let hint = '';
    if (!this.game.player.vehicle) {
      for (let i = 0; i < SPOTS.length; i++) {
        const spot = SPOTS[i];
        const d = Math.hypot(p.x - spot.x, p.z - spot.z);
        if (d < 600 && this.game.time >= spot.cleanUntil) this.game.frameBlips.push({ x: spot.x, z: spot.z, color: '#ffd23f', size: 6 });
        if (d < 2.4) {
          if (this.game.time < spot.cleanUntil) { hint = 'Patch freshly washed - re-dirties overnight'; break; }
          hint = `HOLD E - POWER-WASH ${Math.min(3, this.holdT).toFixed(1)} / 3.0 s`;
          if (this.holdIdx === i && this.game.input.down('KeyE')) {
            this.holdT += dt;
            if (this.holdT >= 3) {
              spot.cleanUntil = this.game.time + CLEAN_SECONDS;
              this.refreshSpotColors();
              const pay = 40 + Math.floor(Math.random() * 51);
              this.game.bus.emit('cash', { amount: pay, reason: 'power-washed the paving' });
              this.game.bus.emit('toast', { big: 'SPOTLESS!', small: `Paving washed clean - +${pay} dollars` });
              this.game.shake += 0.004;
              this.holdT = 0; this.holdIdx = -1; hint = '';
            }
          } else { this.holdT = 0; this.holdIdx = i; }
          break;
        }
      }
      if (this.holdIdx >= 0 && hint === '') { this.holdT = 0; this.holdIdx = -1; }
    } else { this.holdT = 0; this.holdIdx = -1; }
    if (this.hint.textContent !== hint) this.hint.textContent = hint;
    this.hint.style.opacity = hint ? '1' : '0';
  }
}

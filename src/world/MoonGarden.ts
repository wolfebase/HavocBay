/**
 * S2865 - The Moon Garden, Sunset Shore (block x -369, z 220; garden centre -364, 220, ground y 0).
 * A walled lantern garden: low stone wall, willow, caretaker hut with thatch and a lit
 * doorway, string lines of paper lanterns that glow 19:00-05:00. At night, one offer at
 * the hut (PAY.petty) starts the lantern-light tour: 5 moonpetals, in order, each lit by
 * holding the prompt for 2 s while standing inside that lantern's warm cone. Ghost
 * visitors drift between the stones; one thief slips in to steal a lit petal - chase it
 * off (stand close or sprint at it) and light the petal again to win it back.
 * Hot drink at the stall, 5 dollars. All 5 petals pays 150-300 dollars.
 * Perf: walls/hut/stones one merged vertex-colour mesh, visitors / lanterns / petals
 * one InstancedMesh each, 4 materials total, PropKit props, one PointLight.
 */
import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { globalUniforms } from '../render/Gfx';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from '../systems/Bank';
import { charge } from '../core/Wallet';

const CX = -364, CZ = 220, HW = 16, HD = 11, GY = 0, NEAR = 260;
const N_VIS = 6, N_LANT = 8, N_PETAL = 5;
const CONE_R = 4.5, HOLD_SECS = 2, TOUR_SECS = 180, DRINK_COST = 5;
const HUT = { x: -354, z: 216 }, STALL = { x: -354, z: 220.5 }, GATE = { x: -379, z: 220 };
const PETAL_LANT = [0, 2, 4, 6, 7]; // lantern indices, in tour order

function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function paint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv');
  const c = new THREE.Color(hex), a = new Float32Array(n.attributes.position.count * 3);
  for (let i = 0; i < n.attributes.position.count; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  n.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return n;
}
function box(x: number, y: number, z: number, sx: number, sy: number, sz: number, hex: number, ry = 0): THREE.BufferGeometry {
  const g = new THREE.BoxGeometry(sx, sy, sz); if (ry) g.rotateY(ry); g.translate(x, y, z); return paint(g, hex);
}
function cyl(x: number, y: number, z: number, r0: number, r1: number, h: number, hex: number, seg = 8): THREE.BufferGeometry {
  return paint(new THREE.CylinderGeometry(r0, r1, h, seg).translate(x, y, z), hex);
}

export class MoonGarden implements System {
  static anchor = { x: CX, z: CZ, r: 40 };
  private group = new THREE.Group();
  private kit!: THREE.Mesh;
  private visitors!: THREE.InstancedMesh;
  private lanterns!: THREE.InstancedMesh;
  private petals!: THREE.InstancedMesh;
  private cone!: THREE.Mesh;
  private light = new THREE.PointLight(0xffc98a, 0, 60, 1.6);
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private rings: InstHandle[] = [];
  private gateRing!: InstHandle;
  private cols: RAPIER.Collider[] = [];
  private disposed = false;
  private lantX = new Float32Array(N_LANT); private lantZ = new Float32Array(N_LANT); private lantY = new Float32Array(N_LANT);
  private petalX = new Float32Array(N_PETAL); private petalZ = new Float32Array(N_PETAL);
  private vx = new Float32Array(N_VIS); private vz = new Float32Array(N_VIS);
  private vtx = new Float32Array(N_VIS); private vtz = new Float32Array(N_VIS);
  private vyaw = new Float32Array(N_VIS); private vph = new Float32Array(N_VIS);
  private litFlags = new Uint8Array(N_PETAL);
  private touring = false; private left = 0; private drinkUntil = 0;
  private thiefMode: 'roam' | 'hunt' | 'flee' = 'roam';
  private thiefTimer = 7; private thiefT = 0; private lastLit = -1;
  private prevNight = false; private coneIdx = -1; private prevX = 0; private prevZ = 0;
  private blip: { x: number; z: number; color: string; size: number } = { x: CX, z: CZ, color: '#f0b8ff', size: 10 };
  private visMat!: THREE.MeshStandardMaterial;
  private coneMat!: THREE.MeshBasicMaterial;
  private mat = new THREE.Matrix4(); private quat = new THREE.Quaternion();
  private euler = new THREE.Euler(); private pos = new THREE.Vector3(); private scl = new THREE.Vector3(1, 1, 1);
  private tmp = new THREE.Color();

  constructor(private game: Game) {
    (game as any).moonGarden = this;
    this.group.name = 'moon-garden';
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffe9b8;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    const posts: [number, number][] = [[-376, 213], [-352, 213], [-352, 227], [-376, 227]];
    for (let i = 0; i < N_LANT; i++) {
      const seg = Math.floor(i / 2), t = seg % 2 === 0 ? 0.3 : 0.7;
      const [ax, az] = posts[seg], [bx, bz] = posts[(seg + 1) % 4];
      this.lantX[i] = ax + (bx - ax) * t; this.lantZ[i] = az + (bz - az) * t;
      this.lantY[i] = GY + 2.85 - Math.sin(t * Math.PI) * 0.7;
    }
    for (let i = 0; i < N_PETAL; i++) { this.petalX[i] = this.lantX[PETAL_LANT[i]]; this.petalZ[i] = this.lantZ[PETAL_LANT[i]]; }
    this.buildKit();
    this.buildVisitors();
    this.buildLanterns();
    this.buildPetals();
    this.coneMat = mats.uniqueBasic({ color: 0xffb763, transparent: true, opacity: 0.16, depthWrite: false });
    this.cone = new THREE.Mesh(new THREE.CircleGeometry(CONE_R, 28).rotateX(-Math.PI / 2), this.coneMat);
    this.cone.position.set(CX, GY + 0.06, CZ); this.cone.visible = false; this.cone.renderOrder = 2;
    for (let i = 0; i < N_LANT; i++) {
      this.rings.push(inst.add('ring', { x: this.lantX[i], y: GY + 0.05, z: this.lantZ[i], scale: CONE_R, color: 0xffc98a, owner: this.group, visible: false }));
    }
    // At rest the west gate front is only the MOON GARDEN sign and this 2.5 m ring on the pavement.
    this.gateRing = inst.add('ring', { x: CX - HW - 1.6, y: GY + 0.05, z: CZ, scale: 2.5, color: 0xd8b06a, owner: this.group });
    this.light.position.set(CX, GY + 3.2, CZ);
    game.gfx.scene.add(this.group, this.light);
    this.group.add(this.kit, this.visitors, this.lanterns, this.petals, this.cone);
    this.addColliders();
    const rng = mulberry32(2865);
    for (let i = 0; i < N_VIS; i++) {
      this.vx[i] = CX + (rng() * 2 - 1) * 12; this.vz[i] = CZ + (rng() * 2 - 1) * 7;
      this.vtx[i] = this.vx[i]; this.vtz[i] = this.vz[i]; this.vph[i] = rng() * Math.PI * 2;
    }
  }

  debug() { return { active: this.touring, visible: this.group.visible, lit: this.litCount(), night: this.night(), tod: +this.game.gfx.timeOfDay.toFixed(2) }; }
  busy() { return this.touring; }

  private night(): boolean { const t = this.game.gfx.timeOfDay; return t >= 19 || t < 5; }
  private litCount(): number { let n = 0; for (let i = 0; i < N_PETAL; i++) n += this.litFlags[i]; return n; }
  private currentPetal(): number { for (let i = 0; i < N_PETAL; i++) if (!this.litFlags[i]) return i; return -1; }
  private inCone(lantIdx: number): boolean {
    const p = this.game.player.position;
    return (p.x - this.lantX[lantIdx]) ** 2 + (p.z - this.lantZ[lantIdx]) ** 2 < CONE_R * CONE_R;
  }
  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private buildKit() {
    const parts: THREE.BufferGeometry[] = [], rng = mulberry32(28650);
    const STONE = 0x8d8f86, STONE2 = 0x74766e, DARK = 0x4c4f48, WOOD = 0x7a5c36, ROOF = 0x9a7a42, GRASS = 0x3d5230, FLOWER = 0xe8d8ff;
    parts.push(box(CX, GY + 0.05, CZ, HW * 2, 0.1, HD * 2, GRASS));
    parts.push(box(CX - 4, GY + 0.08, CZ, 34, 0.06, 3.4, 0x9a8f76)); // main path, gate to centre
    parts.push(box(CX - 8, GY + 0.08, CZ - 2, 3.4, 0.06, 16, 0x9a8f76)); // cross path
    parts.push(box(HUT.x, GY + 0.08, CZ, 3.4, 0.06, 7, 0x9a8f76)); // hut path
    // Low stone wall, gate gap in the west wall facing the road.
    parts.push(box(CX, GY + 0.55, CZ - HD, HW * 2, 1.1, 0.5, STONE));
    parts.push(box(CX, GY + 0.55, CZ + HD, HW * 2, 1.1, 0.5, STONE2));
    parts.push(box(CX - HW, GY + 0.55, CZ - 7.2, 0.5, 1.1, 9.6, STONE));
    parts.push(box(CX - HW, GY + 0.55, CZ + 7.2, 0.5, 1.1, 9.6, STONE2));
    parts.push(box(CX + HW, GY + 0.55, CZ, 0.5, 1.1, HD * 2, STONE));
    parts.push(box(CX - HW, GY + 1.12, CZ - 7.2, 0.62, 0.14, 9.6, DARK));
    parts.push(box(CX - HW, GY + 1.12, CZ + 7.2, 0.62, 0.14, 9.6, DARK));
    parts.push(box(CX, GY + 1.12, CZ - HD, HW * 2, 0.14, 0.62, DARK));
    parts.push(box(CX, GY + 1.12, CZ + HD, HW * 2, 0.14, 0.62, DARK));
    parts.push(box(CX + HW, GY + 1.12, CZ, 0.62, 0.14, HD * 2, DARK));
    parts.push(box(CX - HW, GY + 2.1, CZ, 3.6, 0.3, 0.6, WOOD)); // gate lintel
    parts.push(box(CX - HW, GY + 1.05, CZ, 0.14, 2.1, 0.3, WOOD, 0.35)); // gate leaf, ajar
    // Lantern posts + sagging string lines.
    const posts: [number, number][] = [[-376, 213], [-352, 213], [-352, 227], [-376, 227]];
    for (const [x, z] of posts) { parts.push(cyl(x, GY + 1.45, z, 0.09, 0.12, 2.9, WOOD)); parts.push(box(x, GY + 2.98, z, 0.55, 0.16, 0.55, ROOF)); }
    for (let i = 0; i < 4; i++) {
      const [ax, az] = posts[i], [bx, bz] = posts[(i + 1) % 4];
      for (let s = 0; s < 3; s++) {
        const t0 = s / 3, t1 = (s + 1) / 3;
        const x0 = ax + (bx - ax) * t0, z0 = az + (bz - az) * t0, y0 = GY + 2.9 - Math.sin(t0 * Math.PI) * 0.7;
        const x1 = ax + (bx - ax) * t1, z1 = az + (bz - az) * t1, y1 = GY + 2.9 - Math.sin(t1 * Math.PI) * 0.7;
        const len = Math.hypot(x1 - x0, y1 - y0, z1 - z0);
        const g = new THREE.BoxGeometry(len, 0.03, 0.03);
        g.rotateY(-Math.atan2(z1 - z0, x1 - x0)); g.rotateZ(Math.atan2(y1 - y0, x1 - x0));
        g.translate((x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2); parts.push(paint(g, 0x222222));
      }
    }
    // Weathered tombstones (skip the hut footprint).
    for (let r = 0; r < 4; r++) for (let c = 0; c < 6; c++) {
      const x = CX - 13 + c * 4.6 + (rng() - 0.5), z = CZ - 8.5 + r * 4.4 + (rng() - 0.5);
      if (x > HUT.x - 4 && z > HUT.z - 3.5 && z < HUT.z + 4.5) continue;
      const h = 1.0 + rng() * 0.35, lean = (rng() - 0.5) * 0.1, col = rng() < 0.5 ? STONE : STONE2;
      parts.push(box(x, GY + h / 2, z, 0.85, h, 0.18, col, lean));
      parts.push(box(x, GY + h + 0.06, z, 0.95, 0.14, 0.24, DARK, lean));
      parts.push(box(x, GY + 0.07, z, 1.4, 0.12, 0.7, DARK));
    }
    // A grave stone beside each petal.
    for (let i = 0; i < N_PETAL; i++) {
      const dx = CX - this.petalX[i], dz = CZ - this.petalZ[i], d = Math.hypot(dx, dz) || 1;
      parts.push(box(this.petalX[i] + (dx / d) * 1.2, GY + 0.5, this.petalZ[i] + (dz / d) * 1.2, 0.8, 1.0, 0.18, STONE2));
      parts.push(box(this.petalX[i] + (dx / d) * 1.2, GY + 0.07, this.petalZ[i] + (dz / d) * 1.2, 1.3, 0.12, 0.7, DARK));
    }
    // Caretaker hut front: walls with a door gap, thatch roof, chimney.
    const hx = HUT.x, hz = HUT.z;
    parts.push(box(hx - 1.5, GY + 1.3, hz - 2, 2.5, 2.6, 0.22, WOOD));
    parts.push(box(hx + 1.5, GY + 1.3, hz - 2, 2.5, 2.6, 0.22, WOOD));
    parts.push(box(hx, GY + 2.55, hz - 2, 1.3, 0.6, 0.22, WOOD)); // lintel over the door
    parts.push(box(hx - 3, GY + 1.3, hz, 0.22, 2.6, 4, WOOD));
    parts.push(box(hx + 3, GY + 1.3, hz, 0.22, 2.6, 4, WOOD));
    parts.push(box(hx, GY + 1.3, hz + 2, 6.2, 2.6, 0.22, WOOD));
    parts.push(box(hx - 1.4, GY + 1.0, hz - 1.9, 0.9, 2.0, 0.12, 0x3a2c1c)); // door leaf, set back
    parts.push(box(hx, GY + 2.3, hz - 2.15, 2.6, 0.55, 0.1, ROOF)); // hut sign board
    parts.push(box(hx + 2.2, GY + 1.0, hz + 1.7, 2.2, 0.1, 0.6, DARK)); // counter
    const r1 = new THREE.BoxGeometry(3.6, 0.14, 4.6); r1.rotateZ(0.42); r1.translate(hx - 1.65, GY + 3.35, hz); parts.push(paint(r1, ROOF));
    const r2 = new THREE.BoxGeometry(3.6, 0.14, 4.6); r2.rotateZ(-0.42); r2.translate(hx + 1.65, GY + 3.35, hz); parts.push(paint(r2, 0x8a6d38));
    parts.push(box(hx - 2.2, GY + 4.1, hz - 1.2, 0.55, 1.1, 0.55, STONE2)); // chimney
    // Willow at the south-west corner.
    parts.push(cyl(-375, GY + 2.2, 228, 0.28, 0.42, 4.4, 0x5a4230));
    for (let i = 0; i < 7; i++) {
      const a = (i / 7) * Math.PI * 2;
      const g = new THREE.SphereGeometry(1.9, 10, 7);
      g.scale(1, 1.7, 1); g.translate(-375 + Math.cos(a) * 1.6, GY + 4.4 - i * 0.22, 228 + Math.sin(a) * 1.6);
      parts.push(paint(g, i % 2 ? 0x2f4a26 : 0x3c5c2e));
    }
    // Moonflower beds along the east wall.
    for (let i = 0; i < 12; i++) {
      const z = CZ - 9 + i * 1.7;
      parts.push(cyl(-349.2, GY + 0.25, z, 0.3, 0.38, 0.5, FLOWER, 6));
      parts.push(cyl(-349.9, GY + 0.2, z + 0.4, 0.2, 0.26, 0.4, 0xd8c8ff, 6));
    }
    const geo = mergeGeometries(parts, false)!;
    this.kit = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.92 }));
    this.kit.name = 'moon-garden-kit'; this.kit.frustumCulled = false;
    // Lit doorway (shared glow material). At rest only the MOON GARDEN sign is dressed outside the walls;
    // lanterns, visitors and petal rings appear only at night / during a tour.
    const door = new THREE.Mesh(new THREE.PlaneGeometry(1.2, 2.2), this.glowMat());
    door.position.set(hx, GY + 1.1, hz - 1.98); this.group.add(door); this.myGeos.push(door.geometry);
    props.add(this.group, 'sign', { x: -381.5, z: CZ, rotY: -Math.PI / 2, text: 'MOON\nGARDEN', color: 0xd8b06a });
  }

  private myGeos: THREE.BufferGeometry[] = [];
  private glowM!: THREE.MeshStandardMaterial;
  private glowMat(): THREE.MeshStandardMaterial {
    if (!this.glowM) this.glowM = mats.std({ color: 0xffd9a0, emissive: 0xff9a3d, emissiveIntensity: 1.8, roughness: 0.6 });
    return this.glowM;
  }

  private buildVisitors() {
    const parts: THREE.BufferGeometry[] = [];
    parts.push(paint(new THREE.CylinderGeometry(0.32, 0.52, 1.45, 10).translate(0, 0.78, 0), 0xd8ecff));
    parts.push(paint(new THREE.SphereGeometry(0.23, 12, 9).translate(0, 1.66, 0), 0xeaf6ff));
    parts.push(paint(new THREE.ConeGeometry(0.28, 0.5, 10).translate(0, 1.96, 0), 0xcfe6ff));
    for (const s of [-1, 1]) parts.push(paint(new THREE.CylinderGeometry(0.06, 0.05, 0.8, 6).rotateZ(s * 0.7).translate(s * 0.4, 1.02, 0), 0xd8ecff));
    const geo = mergeGeometries(parts, false)!; this.myGeos.push(geo);
    this.visMat = mats.unique({ vertexColors: true, transparent: true, opacity: 0.6, roughness: 0.35, emissive: 0x7fc8e8, emissiveIntensity: 0.6, depthWrite: false });
    this.visitors = new THREE.InstancedMesh(geo, this.visMat, N_VIS);
    this.visitors.name = 'moon-garden-visitors'; this.visitors.frustumCulled = false; this.visitors.visible = false;
    this.visitors.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    for (let i = 0; i < N_VIS; i++) this.tmp.setHex(i === 0 ? 0xffe9a8 : 0xbfe8ff), this.visitors.setColorAt(i, this.tmp);
    if (this.visitors.instanceColor) this.visitors.instanceColor.needsUpdate = true;
  }

  private buildLanterns() {
    const geo = new THREE.SphereGeometry(0.34, 10, 8); geo.scale(1, 1.25, 1); this.myGeos.push(geo);
    this.lanterns = new THREE.InstancedMesh(geo, this.glowMat(), N_LANT);
    this.lanterns.name = 'moon-garden-lanterns'; this.lanterns.frustumCulled = false; this.lanterns.visible = false;
    this.lanterns.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  }

  private buildPetals() {
    const geo = new THREE.SphereGeometry(0.3, 10, 8); geo.scale(1, 0.45, 1); this.myGeos.push(geo);
    this.petals = new THREE.InstancedMesh(geo, this.glowMat(), N_PETAL);
    this.petals.name = 'moon-garden-petals'; this.petals.frustumCulled = false; this.petals.visible = false;
    this.petals.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  }

  private addColliders() {
    const solid = (cx: number, cy: number, cz: number, hx: number, hy: number, hz: number) => {
      this.cols.push(this.game.world.createCollider(RAPIER.ColliderDesc.cuboid(hx, hy, hz).setTranslation(cx, cy, cz).setFriction(0.9)));
    };
    solid(CX, GY + 0.55, CZ - HD, HW, 0.55, 0.25); solid(CX, GY + 0.55, CZ + HD, HW, 0.55, 0.25);
    solid(CX - HW, GY + 0.55, CZ - 7.2, 0.25, 0.55, 4.8); solid(CX - HW, GY + 0.55, CZ + 7.2, 0.25, 0.55, 4.8);
    solid(CX + HW, GY + 0.55, CZ, 0.25, 0.55, HD); solid(HUT.x, GY + 1.3, HUT.z, 3.1, 1.3, 2.1); solid(-375, GY + 2.2, 228, 0.4, 2.2, 0.4);
  }

  private startTour() {
    if (!charge(this.game, PAY.petty, 'moon garden tour')) { this.game.hud.toast('NO CASH', `${PAY.petty} dollars needed for the lantern tour`); return; }
    this.touring = true; this.litFlags.fill(0); this.lastLit = -1; this.left = TOUR_SECS;
    this.thiefMode = 'roam'; this.thiefTimer = 7; this.thiefT = 0;
    this.game.bus.emit('mission', { kind: 'start', id: 'moon-garden', text: 'Light 5 moonpetals inside lantern light' });
    this.game.bus.emit('toast', { big: 'THE LANTERN TOUR', small: 'Hold the prompt at each petal, inside lantern light.' });
  }

  private endTour(paid: boolean) {
    const lit = this.litCount();
    if (paid && lit >= N_PETAL) {
      const pay = 150 + lit * 30;
      this.game.bus.emit('cash', { amount: pay, reason: 'moon garden tour' });
      this.game.bus.emit('toast', { big: 'ALL 5 MOONPETALS!', small: `+${pay} dollars - the garden thanks you` });
    } else if (paid && lit > 0) {
      const pay = 100 + lit * 20;
      this.game.bus.emit('cash', { amount: pay, reason: 'moon garden tour' });
      this.game.bus.emit('toast', { big: 'TOUR OVER', small: `${lit} petals lit - +${pay} dollars` });
    } else if (lit > 0) this.game.bus.emit('toast', { big: 'THE GARDEN STIRS', small: `${lit} petals lit, then the light faded.` });
    this.touring = false; this.left = 0; this.thiefMode = 'roam';
  }

  private lightPetal(i: number) {
    if (!this.touring || this.litFlags[i]) return;
    const lant = PETAL_LANT[i];
    const p = this.game.player.position;
    if (!this.inCone(lant) || (p.x - this.petalX[i]) ** 2 + (p.z - this.petalZ[i]) ** 2 > 12.25) return;
    if ((p.x - this.vx[0]) ** 2 + (p.z - this.vz[0]) ** 2 < 6.25 && this.thiefMode === 'hunt') { this.steal(i); return; }
    this.litFlags[i] = 1; this.lastLit = i;
    this.game.bus.emit('ghost', { kind: 'orb', position: { x: this.petalX[i], y: GY + 1, z: this.petalZ[i] }, stop: i });
    this.game.hud.toast(`MOONPETAL ${this.litCount()}/5`, 'It blooms pale under your hand.');
    if (this.litCount() >= N_PETAL) this.endTour(true);
  }

  private steal(i: number) {
    if (this.litFlags[i]) {
      this.litFlags[i] = 0;
      this.game.bus.emit('toast', { big: 'A GHOST STEALS THE MOONPETAL', small: 'Light it again - chase the thief off first.' });
    } else this.game.bus.emit('toast', { big: 'A GHOST SNUFFS THE LANTERN', small: 'Hold again, faster this time.' });
    this.thiefMode = 'flee'; this.thiefT = 5; this.thiefTimer = 13;
  }

  private stepVisitors(d: number, t: number) {
    const p = this.game.player.position;
    const speed = Math.hypot(p.x - this.prevX, p.z - this.prevZ) / Math.max(d, 0.001);
    for (let i = 0; i < N_VIS; i++) {
      let sp = 1.1, tx = this.vtx[i], tz = this.vtz[i];
      if (i === 0 && this.touring) {
        if (this.thiefMode === 'hunt') {
          const target = this.lastLit >= 0 ? this.lastLit : this.currentPetal();
          if (target >= 0) { tx = this.petalX[target]; tz = this.petalZ[target]; sp = 2.4; }
          if ((p.x - this.vx[0]) ** 2 + (p.z - this.vz[0]) ** 2 < 12.25 || (speed > 5.5 && (p.x - this.vx[0]) ** 2 + (p.z - this.vz[0]) ** 2 < 20)) {
            this.thiefMode = 'flee'; this.thiefT = 5; this.thiefTimer = 13;
            this.game.bus.emit('toast', { big: 'YOU CHASE THE GHOST OFF', small: 'The lantern holds its light.' });
          } else if (target >= 0 && (this.vx[0] - this.petalX[target]) ** 2 + (this.vz[0] - this.petalZ[target]) ** 2 < 4.84) { this.steal(target); }
        } else if (this.thiefMode === 'flee') {
          this.thiefT -= d; tx = this.vx[0] + (this.vx[0] - p.x); tz = this.vz[0] + (this.vz[0] - p.z); sp = 4.5;
          if (this.thiefT <= 0) { this.thiefMode = 'roam'; this.thiefTimer = Math.max(this.thiefTimer, 4); }
        } else {
          this.thiefTimer -= d;
          if (this.thiefTimer <= 0) this.thiefMode = 'hunt';
        }
      }
      const dx = tx - this.vx[i], dz = tz - this.vz[i], dist = Math.hypot(dx, dz);
      if (dist < 1.6) {
        this.vtx[i] = CX + (Math.random() * 2 - 1) * 13; this.vtz[i] = CZ + (Math.random() * 2 - 1) * 8;
      } else {
        this.vx[i] += (dx / dist) * sp * d; this.vz[i] += (dz / dist) * sp * d;
        this.vyaw[i] = Math.atan2(dx, dz);
      }
      this.euler.set(0, this.vyaw[i], Math.sin(t * 1.4 + this.vph[i]) * 0.05);
      this.quat.setFromEuler(this.euler);
      this.mat.compose(this.pos.set(this.vx[i], GY + 0.12 + Math.sin(t * 1.6 + this.vph[i]) * 0.15, this.vz[i]), this.quat, this.scl.set(1, 1, 1));
      this.visitors.setMatrixAt(i, this.mat);
    }
    this.visitors.instanceMatrix.needsUpdate = true;
  }

  update(dt: number) {
    if (dt <= 0 || this.disposed) return;
    const d = Math.min(dt, 0.05), g = this.game, p = g.player.position, t = g.time;
    const near = (p.x - CX) ** 2 + (p.z - CZ) ** 2 < NEAR * NEAR;
    this.group.visible = near; this.light.visible = near;
    if (!near) { this.setHud(''); return; }
    const isNight = this.night();
    if (isNight !== this.prevNight) {
      this.prevNight = isNight;
      for (const r of this.rings) r.setVisible(isNight);
    }
    this.visitors.visible = this.lanterns.visible = isNight;
    this.light.intensity = isNight ? globalUniforms.uNight.value * 45 : 0;
    if (isNight) {
      this.stepVisitors(d, t);
      for (let i = 0; i < N_LANT; i++) {
        this.euler.set(Math.sin(t * 1.8 + i * 1.7) * 0.08, 0, Math.cos(t * 1.5 + i) * 0.08);
        this.quat.setFromEuler(this.euler);
        this.mat.compose(this.pos.set(this.lantX[i], this.lantY[i] + Math.sin(t * 2.1 + i * 2) * 0.04, this.lantZ[i]), this.quat, this.scl.set(1, 1, 1));
        this.lanterns.setMatrixAt(i, this.mat);
      }
      this.lanterns.instanceMatrix.needsUpdate = true;
    }
    // Tour: petals, cone, blip, offers, HUD.
    const cur = this.touring ? this.currentPetal() : -1;
    this.petals.visible = this.touring;
    this.cone.visible = this.touring && isNight && cur >= 0;
    if (cur >= 0 && this.coneIdx !== cur) {
      this.coneIdx = cur;
      this.cone.position.set(this.lantX[PETAL_LANT[cur]], GY + 0.06, this.lantZ[PETAL_LANT[cur]]);
    }
    if (this.touring) {
      if (!isNight) this.endTour(false);
      else {
        this.left -= d;
        if (this.left <= 0) this.endTour(false);
        for (let i = 0; i < N_PETAL; i++) {
          const done = this.litFlags[i] === 1, isCur = i === cur;
          const s = done ? 0.75 : isCur ? 1.1 + Math.sin(t * 4) * 0.2 : 0.55;
          this.tmp.setHex(done ? 0xfff2c8 : isCur ? 0xf0b8ff : 0x8a7a99);
          this.petals.setColorAt(i, this.tmp);
          this.mat.compose(this.pos.set(this.petalX[i], GY + 0.55 + (isCur ? Math.sin(t * 2.4) * 0.1 : 0), this.petalZ[i]), this.quat.identity(), this.scl.set(s, s, s));
          this.petals.setMatrixAt(i, this.mat);
        }
        if (this.petals.instanceColor) this.petals.instanceColor.needsUpdate = true;
        this.petals.instanceMatrix.needsUpdate = true;
        if (cur >= 0) { this.blip.x = this.petalX[cur]; this.blip.z = this.petalZ[cur]; this.blip.size = 10 + Math.sin(t * 4) * 3; g.frameBlips.push(this.blip); }
        if (this.cone.visible) this.coneMat.opacity = 0.14 + Math.sin(t * 3) * 0.04;
      }
    } else if (this.coneIdx !== -1) this.coneIdx = -1;
    const onFoot = !g.player.vehicle && !g.dead;
    const inter = (g as any).interact;
    if (onFoot && isNight) {
      if (!this.touring) {
        if ((p.x - HUT.x) ** 2 + (p.z - HUT.z) ** 2 < 25) {
          inter?.offer({ id: 'moon-garden-tour', x: HUT.x, y: 1, z: HUT.z + 2, r: 5, priority: 4, label: `Lantern tour - ${PAY.petty} dollars`, act: () => this.startTour() });
          this.setHud(`Lantern tour - ${PAY.petty} dollars, 5 petals in lantern light`);
        } else if ((p.x - STALL.x) ** 2 + (p.z - STALL.z) ** 2 < 9 && t >= this.drinkUntil) {
          inter?.offer({ id: 'moon-garden-drink', x: STALL.x, y: 1, z: STALL.z, r: 3, priority: 3, label: `Hot drink - ${DRINK_COST} dollars`, act: () => {
            if (charge(g, DRINK_COST, 'moon garden drink')) { g.player.health = Math.min(100, g.player.health + 20); this.drinkUntil = t + 30; g.bus.emit('toast', { big: 'HOT DRINK', small: '+20 health - warm hands, quiet garden' }); }
            else g.hud.toast('NO CASH', `${DRINK_COST} dollars needed`);
          } });
          this.setHud('Hot drink - 5 dollars');
        } else this.setHud('');
      } else if (cur >= 0) {
        const lant = PETAL_LANT[cur], px = this.petalX[cur], pz = this.petalZ[cur];
        const inCone = this.inCone(lant);
        if (inCone && (p.x - px) ** 2 + (p.z - pz) ** 2 < 12.25) {
          inter?.offer({ id: `moon-garden-petal-${cur}`, x: px, y: 1, z: pz, r: 3.5, priority: 5, hold: HOLD_SECS, label: `Light moonpetal ${this.litCount() + 1} of 5 - hold in lantern light`, act: () => this.lightPetal(cur) });
          this.setHud(`Moonpetal ${this.litCount()}/5 - hold inside the lantern light, ${Math.ceil(this.left)}s`);
        } else {
          this.setHud(inCone ? `Moonpetal ${this.litCount()}/5 - step to the petal, ${Math.ceil(this.left)}s` : `Moonpetal ${this.litCount()}/5 - step into the lantern cone, ${Math.ceil(this.left)}s`);
        }
      } else this.setHud('');
    } else if (!this.touring) this.setHud('');
    this.prevX = p.x; this.prevZ = p.z;
  }

  dispose() {
    this.disposed = true; this.touring = false;
    this.game.gfx.scene.remove(this.group, this.light);
    for (const geo of this.myGeos) geo.dispose();
    this.visMat?.dispose(); this.coneMat?.dispose();
    for (const r of this.rings) r.remove();
    this.rings.length = 0;
    this.gateRing?.remove();
    for (const c of this.cols) this.game.world.removeCollider(c, false);
    this.cols.length = 0;
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).moonGarden;
  }
}

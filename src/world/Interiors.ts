/**
 * Walk-in interiors: registry, per-room materials (clean paint, wall/ceiling AO, light pools under each lamp), the shared
 * atlas kit, door leaves (swing / slide) with colliders, impostors (lit window panels drawn while the room is culled) and
 * the spot export for the peds / shops / combat lanes. Rooms are built by InteriorRooms.ts / RoomLobby.ts / RoomClub.ts /
 * RoomShops.ts; InteriorLife.ts opens doors and portal-culls each room (0 draws when hidden).
 */
import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import { hook, baseHook, mergeGeos, tint, cullByDistance } from './Materials';
import { DressKit } from './DressKit';
import { AtlasKit, interiorAtlas } from './InteriorAtlas';
import { mats } from '../render/Mats';

export interface Door {
  /** doorway centre (world) for the proximity test */ x: number; y: number; z: number;
  kind: 'swing' | 'slide';
  leaves: { obj: THREE.Object3D; base: THREE.Vector3; dir: THREE.Vector3; yaw0: number; sign: number }[];
  width: number; collider: RAPIER.Collider; open: number; target: number;
  /** outward normal of the doorway (xz) */ nx: number; nz: number;
}
export type Spot4 = [number, number, number, number];
export interface Interior {
  /** stable id: pantry / diner / lobby / threads / guns / club */ id: string;
  /** glass windows + doorways: (x, y, z, nx, nz, halfW) per opening, outward normals */ windows: Float32Array;
  name: string; group: THREE.Group; doors: Door[];
  /** inside test box (world, axis-aligned) */ min: THREE.Vector3; max: THREE.Vector3;
  /** glass front: drawn when the camera is within `dist` m on the +normal side of the plane (nx = nz = 0: any side) */
  glass?: { x: number; z: number; nx: number; nz: number; dist: number };
  clerk: { x: number; y: number; z: number; yaw: number };
  spots: { seats: number[]; browse: number[]; extra: Record<string, Spot4> };
  impostors: THREE.Object3D[];
  tick?: (t: number, dt: number) => void;
}
export const INTERIORS: Interior[] = [];
const IDS: Record<string, string> = { 'Pelican Pantry': 'pantry', 'Starlite Diner': 'diner', 'Hotel Fortuna Lobby': 'lobby', 'Thread & Tide': 'threads', 'Brass & Barrel': 'guns', 'Club Marea': 'club' };
export interface Occlusion { inside: boolean; viewOut: boolean; id: string; windows: Float32Array }
const OCC: Occlusion = { inside: false, viewOut: false, id: '', windows: new Float32Array(0) };
/**
 * Camera-in-interior state for the rendering lane (updated by InteriorLife every frame, same object every call):
 * inside = camera inside a room's bounds; viewOut = inside and a glass window or open door of that room faces the
 * camera's view direction; id = that room's id; windows = its openings (x, y, z, nx, nz, halfW) for portal culling.
 */
export function interiorOcclusion(): Readonly<Occlusion> { return OCC; }
export function setOcclusion(r: Interior | null, viewOut: boolean) {
  OCC.inside = !!r; OCC.viewOut = !!r && viewOut; OCC.id = r ? r.id : ''; if (r) OCC.windows = r.windows;
}
let spotCache: ReturnType<typeof buildSpots> | null = null;
export function clearInteriors() { INTERIORS.length = 0; spotCache = null; setOcclusion(null, false); }
/** Drop registered rooms matching pred (phone feature streaming: a streamed-out room must not stay registered). */
export function dropInteriors(pred: (r: Interior) => boolean): number { let n = 0; for (let i = INTERIORS.length - 1; i >= 0; i--) if (pred(INTERIORS[i])) { INTERIORS.splice(i, 1); n++; } if (n) spotCache = null; return n; }

function buildSpots() {
  return INTERIORS.map((r) => ({
    id: r.id, name: r.name, windows: r.windows,
    clerk: [r.clerk.x, r.clerk.y, r.clerk.z, r.clerk.yaw] as Spot4,
    door: [r.doors[0].x, r.doors[0].y, r.doors[0].z] as [number, number, number],
    doorOut: [r.doors[0].nx, r.doors[0].nz] as [number, number],
    bounds: [r.min.x, r.min.y, r.min.z, r.max.x, r.max.y, r.max.z] as [number, number, number, number, number, number],
    seats: new Float32Array(r.spots.seats), browse: new Float32Array(r.spots.browse),
    changing: r.spots.extra.changing as Spot4 | undefined, buy: r.spots.extra.buy as Spot4 | undefined,
  }));
}
/**
 * Interior spots for the peds / shops / combat lanes (cached after the first call per City build):
 * name, clerk [x, y(floor), z, yaw], door [x, y(floor), z] (main door), doorOut [nx, nz] (outward normal), bounds [minX, minY, minZ, maxX, maxY, maxZ],
 * seats / browse: Float32Array of (x, y, z, yaw) - seats are stool / booth / sofa positions (y = floor, face yaw),
 * browse are standing spots facing shelves / racks; optional changing (clothing store) / buy (gun shop) [x, y, z, yaw].
 * Yaw convention: facing direction (sin yaw, cos yaw) in xz.
 */
export function interiorSpots() { return (spotCache ??= buildSpots()); }

const MAX_LAMPS = 16;
/** Per-room lighting: soft AO where walls meet ceiling / floor, light pools around each registered lamp, interior fill. */
function roomHook(u: Record<string, THREE.IUniform>, atlas: boolean) {
  return (s: THREE.WebGLProgramParametersWithUniforms) => {
    Object.assign(s.uniforms, u);
    s.vertexShader = s.vertexShader.replace('#include <common>', '#include <common>\nattribute float aGlow; varying float vGlow;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvGlow = aGlow;');
    s.fragmentShader = s.fragmentShader.replace('#include <common>', `#include <common>
      varying float vGlow; uniform vec3 uBMin; uniform vec3 uBMax; uniform vec4 uLamps[${MAX_LAMPS}]; uniform vec3 uLampC; uniform float uFill;`)
      .replace('#include <lights_fragment_end>', '#include <lights_fragment_end>\nreflectedLight.directDiffuse *= 0.0; reflectedLight.directSpecular *= 0.0; // indoors: no sun (no shadow-map acne on linings)')
      .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
      { vec3 w = vHbW; vec3 n = normalize(vHbN); float vert = 1.0 - abs(n.y);
        float ao = 1.0 - 0.26 * vert * smoothstep(uBMax.y - 0.8, uBMax.y, w.y) - 0.16 * vert * (1.0 - smoothstep(uBMin.y, uBMin.y + 0.3, w.y));
        float ed = min(min(w.x - uBMin.x, uBMax.x - w.x), min(w.z - uBMin.z, uBMax.z - w.z));
        ao -= (n.y < -0.5 ? 0.24 : (n.y > 0.5 ? 0.14 : 0.0)) * (1.0 - smoothstep(0.0, 0.9, ed));
        float pool = 0.0;
        for (int i = 0; i < ${MAX_LAMPS}; i++) { vec4 L = uLamps[i]; if (L.w <= 0.0) break;
          vec3 d = L.xyz - w; float dist = length(d); float f = max(0.0, 1.0 - dist / L.w);
          pool += f * f * (0.35 + 0.65 * max(dot(n, d / max(dist, 1e-3)), 0.0)); }
        diffuseColor.rgb *= clamp(ao, 0.5, 1.0);
        totalEmissiveRadiance += diffuseColor.rgb * (uFill * (1.0 + 0.25 * uNight) + min(pool, 1.6) * uLampC)
          + ${atlas ? 'diffuseColor.rgb * vGlow * (1.3 + 0.8 * uNight)' : 'vColor.rgb * vGlow * (1.1 + 0.9 * uNight)'}; }`);
  };
}

/** A room under construction: DressKit (vertex colour) + AtlasKit (textured), colliders, doors, lamps, spots. */
export class Room {
  kit = new DressKit(100000);
  atlas = new AtlasKit();
  group = new THREE.Group();
  doors: Door[] = [];
  /** every collider of this room (RoomTurn.ts moves them) */ bodies: RAPIER.Collider[] = [];
  seats: number[] = []; browse: number[] = []; extra: Record<string, Spot4> = {};
  /** always-drawn exterior bits of this room (door leaves, glass, signs, impostors): distance-culled as one group */
  ext = new THREE.Group();
  private imp = new THREE.Group();
  impostors: THREE.Object3D[] = [this.imp];
  tick?: (t: number, dt: number) => void;
  /** light pools (x, y, z, radius); mutable after finish (club lights move them in tick) */
  lamps: THREE.Vector4[] = [];
  /** constant interior fill (emissive share of the albedo) */
  fill = 0.24;
  private glassGeos: THREE.BufferGeometry[] = [];
  constructor(public name: string, private world: RAPIER.World, readonly parent: THREE.Group, private lampColor = 0xffe2b8) { this.group.name = `interior:${name}`; this.ext.name = `interior-ext:${name}`; this.ext.add(this.imp); parent.add(this.ext); }
  solid(x: number, y: number, z: number, hx: number, hy: number, hz: number) {
    const c = this.world.createCollider(RAPIER.ColliderDesc.cuboid(hx, hy, hz).setTranslation(x, y + hy, z).setFriction(0.8));
    this.bodies.push(c); return c;
  }
  /** Registers a light pool (lamp at x,y,z reaching r metres) for the room shader (max 16). */
  lamp(x: number, y: number, z: number, r: number) { if (this.lamps.length < MAX_LAMPS) this.lamps.push(new THREE.Vector4(x, y, z, r)); }
  seat(x: number, y: number, z: number, yaw: number) { this.seats.push(x, y, z, yaw); }
  private wins: number[] = [];
  /** Registers a glass opening (centre x, y, z; outward normal nx, nz; half width) for interiorOcclusion(). */
  window(x: number, y: number, z: number, nx: number, nz: number, halfW: number) { this.wins.push(x, y, z, nx, nz, halfW); }
  look(x: number, y: number, z: number, yaw: number) { this.browse.push(x, y, z, yaw); }
  /** Painted wall lining along x (z fixed) from x0..x1, y0..y1, with a skirting board; `n` = side the room is on (+1 / -1). */
  wallX(x0: number, x1: number, z: number, y0: number, y1: number, color: number, n: number, skirt = 0x3a3430) {
    this.kit.box((x0 + x1) / 2, y0, z, x1 - x0, y1 - y0, 0.04, color);
    if (skirt >= 0) this.kit.box((x0 + x1) / 2, y0, z + n * 0.025, x1 - x0, 0.12, 0.02, skirt);
  }
  wallZ(z0: number, z1: number, x: number, y0: number, y1: number, color: number, n: number, skirt = 0x3a3430) {
    this.kit.box(x, y0, (z0 + z1) / 2, 0.04, y1 - y0, z1 - z0, color);
    if (skirt >= 0) this.kit.box(x + n * 0.025, y0, (z0 + z1) / 2, 0.02, 0.12, z1 - z0, skirt);
  }
  /** Ceiling (downward face only) with a 0.6 m tile grid when `grid`. */
  ceiling(x0: number, z0: number, x1: number, z1: number, y: number, color = 0xf4f2ee, grid = true) {
    this.kit.boxC((x0 + x1) / 2, y, (z0 + z1) / 2, x1 - x0, 0.04, z1 - z0, color, 0, 0, 0, 0, 8);
    if (!grid) return;
    for (let x = x0 + 0.6; x < x1 - 0.1; x += 0.6) this.kit.boxC(x, y - 0.025, (z0 + z1) / 2, 0.025, 0.01, z1 - z0, 0xc8c6c2, 0, 0, 0, 0, 8);
    for (let z = z0 + 0.6; z < z1 - 0.1; z += 0.6) this.kit.boxC((x0 + x1) / 2, y - 0.026, z, x1 - x0, 0.01, 0.025, 0xc8c6c2, 0, 0, 0, 0, 8);
  }
  /** Ceiling light panel (glowing) + its light pool. */
  panel(x: number, y: number, z: number, w = 1.2, d = 0.6, r = 4.2) { this.kit.boxC(x, y - 0.03, z, w, 0.03, d, 0xf4f8ff, 0, 0, 0, 1.0, 8); this.lamp(x, y - 0.1, z, r); }
  /** Pendant lamp: cord, shade (cone-ish lump), glowing bulb, light pool. */
  pendant(x: number, top: number, z: number, drop: number, shade = 0x1a1a1c, r = 3.4) {
    this.kit.box(x, top - drop, z, 0.015, drop, 0.015, 0x1a1a1c);
    this.kit.prism(x, top - drop - 0.22, z, 0.2, 0.22, shade, 10);
    this.kit.lump(x, top - drop - 0.3, z, 0.08, 0.08, 0.08, 0xfff0d0, 0, 1.8);
    this.lamp(x, top - drop - 0.3, z, r);
  }
  /** Interior glass (cases, cooler doors): merged into one transparent mesh inside the room group. */
  glass(x: number, y: number, z: number, w: number, h: number, d: number) { this.glassGeos.push(tint(new THREE.BoxGeometry(w, h, d).translate(x, y + h / 2, z), 0xffffff)); }
  /** Lit panel drawn behind the exterior glass while the room is culled (keeps the night glow without the room). */
  impostor(m: THREE.Object3D) { this.imp.add(m); }
  /**
   * Door in a wall whose outward normal is (nx, nz); doorway centre (x, y floor, z), width w, height h.
   * swing: one leaf hinged on the left (seen from outside), opening outward; slide: two glass leaves parting sideways.
   */
  door(kind: 'swing' | 'slide', x: number, y: number, z: number, nx: number, nz: number, w: number, h: number, mat: THREE.Material, color = 0xffffff) {
    const tx = nz, tz = -nx;
    const yawWall = Math.atan2(nx, nz);
    const leaves: Door['leaves'] = [];
    const mk = (lw: number) => {
      const g = new THREE.BoxGeometry(lw, h - 0.02, 0.05); g.translate(lw / 2, (h - 0.02) / 2, 0);
      const col = new THREE.Color(color), c = new Float32Array(g.getAttribute('position').count * 3);
      for (let i = 0; i < c.length; i += 3) { c[i] = col.r; c[i + 1] = col.g; c[i + 2] = col.b; }
      g.setAttribute('color', new THREE.BufferAttribute(c, 3));
      const m = new THREE.Mesh(g, mat); m.castShadow = false; m.receiveShadow = true; m.name = `interior-door:${this.name}`;
      const pivot = new THREE.Object3D(); pivot.add(m); this.ext.add(pivot); return pivot; // leaves stay visible from outside
    };
    if (kind === 'swing') {
      const p = mk(w), base = new THREE.Vector3(x - tx * w / 2, y, z - tz * w / 2);
      p.position.copy(base); p.rotation.y = yawWall;
      leaves.push({ obj: p, base, dir: new THREE.Vector3(tx, 0, tz), yaw0: yawWall, sign: 1 });
    } else {
      for (const s of [-1, 1]) {
        const p = mk(w / 2), base = new THREE.Vector3(x + (s < 0 ? -tx * w / 2 : 0), y, z + (s < 0 ? -tz * w / 2 : 0));
        p.position.copy(base); p.rotation.y = yawWall;
        leaves.push({ obj: p, base, dir: new THREE.Vector3(tx, 0, tz), yaw0: yawWall, sign: s });
      }
    }
    const col = this.world.createCollider(RAPIER.ColliderDesc.cuboid(Math.abs(tx) * w / 2 + 0.06, h / 2, Math.abs(tz) * w / 2 + 0.06).setTranslation(x, y + h / 2, z));
    this.bodies.push(col);
    const d: Door = { x, y, z, kind, leaves, width: w, collider: col, open: 0, target: 0, nx, nz };
    this.doors.push(d);
    return d;
  }
  finish(min: THREE.Vector3, max: THREE.Vector3, clerk: Interior['clerk'], glass?: Interior['glass']) {
    const lamps = Array.from({ length: MAX_LAMPS }, (_, i) => this.lamps[i] ?? new THREE.Vector4(0, 0, 0, 0));
    const u = { uBMin: { value: min.clone() }, uBMax: { value: max.clone() }, uLamps: { value: lamps }, uLampC: { value: new THREE.Color(this.lampColor).multiplyScalar(0.55) }, uFill: { value: this.fill } };
    this.lamps = lamps;
    const base = hook(mats.unique({ vertexColors: true, roughness: 0.62, metalness: 0.05 }), 'interior-v3', baseHook, roomHook(u, false));
    const atl = hook(new THREE.MeshStandardMaterial({ map: interiorAtlas(), vertexColors: true, roughness: 0.5, metalness: 0.05, alphaTest: 0.5 }), 'interior-atlas-v2', baseHook, roomHook(u, true));
    this.kit.flush(this.group, `interior-${this.name}`, base, 120, false);
    this.atlas.flush(this.group, `interior-atlas-${this.name}`, atl);
    if (this.glassGeos.length) { const gm = new THREE.Mesh(mergeGeos(this.glassGeos, true), glassMaterial()); gm.name = `interior-glass-${this.name}`; gm.renderOrder = 2; this.group.add(gm); }
    this.group.visible = false;
    this.group.traverse((o) => { if ((o as THREE.Mesh).isMesh) (o as THREE.Mesh).receiveShadow = false; });
    const ctr = min.clone().add(max).multiplyScalar(0.5);
    cullByDistance(this.ext, new THREE.Sphere(ctr, ctr.distanceTo(max) + 3), 380);
    this.parent.add(this.group);
    for (const d of this.doors) this.wins.push(d.x, d.y + 1.2, d.z, d.nx, d.nz, d.width / 2);
    INTERIORS.push({ id: IDS[this.name] ?? this.name.toLowerCase().replace(/[^a-z]+/g, '-'), windows: new Float32Array(this.wins), name: this.name, group: this.group, doors: this.doors, min, max, glass, clerk, impostors: this.impostors, tick: this.tick,
      spots: { seats: this.seats, browse: this.browse, extra: this.extra } });
    spotCache = null;
  }
}

/** Glass for doors / shop fronts (transparent, slightly tinted, reflective). */
export const glassMaterial = () => mats.std({ color: 0x9ab8c4, transparent: true, opacity: 0.22, roughness: 0.05, metalness: 0.6, depthWrite: false, vertexColors: true });
/** Painted / timber door material (vertex colours). */
export const doorMaterial = () => mats.std({ vertexColors: true, roughness: 0.5, metalness: 0.3 });
/** Glass pane mesh (vertex colours set to white) added to `parent`, always visible. */
export function pane(parent: THREE.Object3D, x: number, y: number, z: number, w: number, h: number, d: number, name: string) {
  const g = new THREE.BoxGeometry(w, h, d).translate(x, y + h / 2, z);
  g.setAttribute('color', new THREE.BufferAttribute(new Float32Array(g.getAttribute('position').count * 3).fill(1), 3));
  const m = new THREE.Mesh(g, glassMaterial()); m.name = name; m.renderOrder = 2; parent.add(m); return m;
}
/** Warm emissive window panel (impostor) as a mesh. */
export function glowPanel(x: number, y: number, z: number, w: number, h: number, d: number, color = 0xffd9a0, name = 'interior-impostor') {
  const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d).translate(x, y + h / 2, z), mats.std({ color: 0x302820, emissive: color, emissiveIntensity: 0.9, roughness: 0.3 }));
  m.name = name; return m;
}

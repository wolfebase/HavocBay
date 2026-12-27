import * as THREE from 'three';
import type { Game } from '../core/Game';
import { City } from '../world/City';
import { SIGNAL_HEADS } from '../world/PropKit';
import { BoxCensus } from './BoxCensus';
import { GRADED, gradedDist } from '../world/Heightfield';

interface Thing { x: number; y: number; z: number; r: number; obj: THREE.Object3D; lamp?: boolean }
const MAX = 11, LONG = 45, _s = new THREE.Vector3(), _c = new THREE.Vector3(), _m = new THREE.Matrix4(), _b = new THREE.Box3(), _q = new THREE.Vector3();

/** engine helpers that keep lists of other features' objects */
const HELPER = /Cull|CamClear|Lod|Merge|Diet|Sleep|Snooze|Gating|Shadow|Lean|Batch|Stream|Budget|Guard|Audit|Freeze|Showreel/;
/**
 * Things of up to 11 m around the hero car that would fill the picture when the film camera passes close by: FilmCam gathers them once per
 * hard cut (never per frame) and refuses a shot whose path brings one of them over about 15 % of the picture. Poles and rails are too thin to count.
 * Merged city geometry is not in the list; the rays of FilmCam.sees() deal with walls.
 */
export class Clutter {
  private list: Thing[] = [];
  /** the last ones that cost a shot, for the runtime log: owner, size, place */
  hits: string[] = [];
  /** plain blocks hanging in the air over a street, for the runtime log: owner, colour, place */
  floating: string[] = []; /** the same for big flat sheets that glow or can be seen through */ flat: string[] = []; private sheets = 0; private asked = new WeakSet<THREE.Object3D>(); private asks = 0;
  /** big coloured see-through zones over the street that the subject drives into: owner, colour, size, place; not drawn in film scenes */
  veils: string[] = []; onVeil: ((o: THREE.Object3D) => void) | null = null; private found: THREE.Object3D[] = [];
  ms = 0;
  /** trunks, lamp posts, sign poles: too thin to fill the picture, but one close to the lens stands right over the car */
  private posts: { x: number; z: number; r: number; y0: number; y1: number }[] = [];
  post(eye: THREE.Vector3, to: THREE.Vector3, within = 6.5): boolean {
    const dx = to.x - eye.x, dz = to.z - eye.z, l = Math.hypot(dx, dz); if (l < 3) return false;
    for (const p of this.posts) {
      const x = p.x - eye.x, z = p.z - eye.z, al = (x * dx + z * dz) / l; if (al < 0.1 || al > Math.min(within, l - 2.4)) continue;
      const y = eye.y + (to.y + 0.6 - eye.y) * al / l; if (y < p.y0 || y > p.y1) continue;
      if (Math.abs(x * dz - z * dx) / l < p.r + (1.5 * al) / l) return true;
    }
    return false;
  }
  readonly census: BoxCensus;
  constructor(private game: Game) { this.census = new BoxCensus(game); }

  gather(at: THREE.Vector3, far = 75, own = 0) { // own: radius of the subject itself (a boat or aircraft is not in game.vehicles)
    const t = performance.now(), cam = this.game.gfx.camera, list = this.list, skip = new Set<THREE.Object3D>(this.game.vehicles.map((v) => v.mesh)); list.length = this.posts.length = 0; this.census.begin(); this.asks = 3; this.sheets = 4; this.roads = 6; this.people = 12; this.country = GRADED.filter((r) => gradedDist(r, at.x, at.z) < r.def.half + 45);
    const add = (g: THREE.BufferGeometry, m: THREE.Matrix4, obj: THREE.Object3D) => {
      const e = m.elements, dx = e[12] - at.x, dz = e[14] - at.z;
      if (!g.boundingBox) { if ((g.attributes.position?.count ?? 0) > 20000) return; g.computeBoundingBox(); }
      _b.copy(g.boundingBox!).applyMatrix4(m); _b.getSize(_s);
      const L = g.boundingBox!, bx = L.max.x - L.min.x, by = L.max.y - L.min.y, bz = L.max.z - L.min.z;
      const kx = bx * Math.hypot(e[0], e[1], e[2]), ky = by * Math.hypot(e[4], e[5], e[6]), kz = bz * Math.hypot(e[8], e[9], e[10]), long = Math.max(kx, ky, kz), thick = kx + ky + kz - long - Math.min(kx, ky, kz);
      if (_s.y > 1.8 && _s.y < 24 && Math.min(_s.x, _s.z) < 1.5 && _b.min.y < at.y + 2) { // with an arm: its foot is the origin
        const arm = Math.max(_s.x, _s.z) > 1.5, x = arm ? e[12] : (_b.min.x + _b.max.x) / 2, z = arm ? e[14] : (_b.min.z + _b.max.z) / 2;
        if ((x - at.x) ** 2 + (z - at.z) ** 2 < far * far) this.posts.push({ x, z, r: arm ? 0.15 : Math.min(0.5, Math.max(_s.x, _s.z) / 2), y0: _b.min.y, y1: _b.max.y });
      }
      if (long > 6 && long < 60 && thick > 2.5 && Math.min(kx, ky, kz) < 0.8 && this.sheets > 0 && !this.asked.has(obj) && _b.min.y > at.y + 1.8 && _b.min.y < at.y + 30 && _b.distanceToPoint(at) < 70) { // a big flat sheet over the street
        const mt = (Array.isArray((obj as THREE.Mesh).material) ? ((obj as THREE.Mesh).material as THREE.Material[])[0] : (obj as THREE.Mesh).material) as THREE.MeshBasicMaterial & { emissive?: THREE.Color };
        if ((mt.transparent || mt.isMeshBasicMaterial || mt.emissive?.getHex()) && !/skyline|building|facade|shop-|cloud|batch:/.test(obj.name)) {
          this.asked.add(obj); this.sheets--; _b.getCenter(_c);
          this.flat.unshift(`${this.owner(obj)} ${obj.name} #${mt.color?.getHexString?.() ?? '-'} opacity ${mt.transparent ? mt.opacity.toFixed(2) : 1} ${kx.toFixed(1)}x${ky.toFixed(1)}x${kz.toFixed(1)} at ${_c.x.toFixed(0)},${_c.y.toFixed(1)},${_c.z.toFixed(0)}`); if (this.flat.length > 40) this.flat.length = 40;
        }
      }
      // a long beam: a row of short pieces, so that the one in front of the lens counts
      if (long > 5 && long < LONG && thick > 0.25 && thick < 2.5 && this.solidity(g) > 0.5) {
        const n = Math.ceil(long / 3), ax = long === kx ? 0 : long === ky ? 1 : 2; L.getCenter(_c);
        const cx = _c.x, cy = _c.y, cz = _c.z;
        for (let i = 0; i < n; i++) {
          const o = ((i + 0.5) / n - 0.5) * [bx, by, bz][ax]; _c.set(cx + (ax === 0 ? o : 0), cy + (ax === 1 ? o : 0), cz + (ax === 2 ? o : 0)).applyMatrix4(m);
          const q = _c.distanceToSquared(at); if (q < far * far && q >= own * own) list.push({ x: _c.x, y: _c.y, z: _c.z, r: Math.sqrt((3 * thick) / Math.PI), obj });
        }
        return;
      }
      if (this.roads > 0 && Math.max(_s.x, _s.z) >= MAX && _s.x < 160 && _s.z < 160 && _b.distanceToPoint(at) < 30) this.kit(obj, g, m, at);
      if (!(Math.max(_s.x, _s.y, _s.z) < MAX) || dx * dx + dz * dz > (far + 400) ** 2) return;
      _b.getCenter(_c); if ((_c.x - at.x) ** 2 + (_c.z - at.z) ** 2 > far * far || Math.abs(_c.y - at.y) > 14) return;
      if (/signal/.test(obj.name)) for (const hx of SIGNAL_HEADS) { // the glowing heads on the arm, each for itself
        const c = _q.set(hx, 5.05, 0).applyMatrix4(m); if (c.x > _b.min.x - 1 && c.x < _b.max.x + 1 && c.z > _b.min.z - 1 && c.z < _b.max.z + 1) list.push({ x: c.x, y: c.y, z: c.z, r: 0.8, obj, lamp: true });
      }
      const w = Math.hypot(_s.x, _s.z) * 0.8, man = _s.y > 1.3 && _s.y < 2.7 && w > 0.25 && w < 1.3;
      if (man && this.people > 0) this.onRoad(obj, g, true);
      if (man && obj.layers.mask !== 0 && obj.name !== 'canal-pbr-poles' && this.census.figure(g)) { const o = this.owner(obj); this.census.add(_c.x, _c.y, _c.z, o, () => this.dress(obj, g)); }
      if (w * _s.y < 0.5) return;
      const a = w * _s.y * this.solidity(g); if (a < 0.5) return;
      if (own && _c.distanceToSquared(at) < own * own) return;
      list.push({ x: _c.x, y: _c.y, z: _c.z, r: Math.sqrt(a / Math.PI), obj });
      if (!man && this.roads > 0 && _s.y > 0.7 && _s.y < 6) this.onRoad(obj, g, false);
      if (this.asks > 0 && !this.asked.has(obj) && (g.attributes.position?.count ?? 0) <= 36 && a > 1.2 && _s.y > 0.5 && this.solidity(g) > 0.9 && _b.min.y > Math.max(0, this.game.city.heightAt(_c.x, _c.z)) + 1.6 && _b.min.y < at.y + 9) {
        this.asked.add(obj); this.asks--;
        const c = ((obj as THREE.Mesh).material as THREE.MeshStandardMaterial)?.color?.getHexString?.() ?? '-';
        this.floating.unshift(`${this.owner(obj)} #${c} ${_s.x.toFixed(1)}x${_s.y.toFixed(1)}x${_s.z.toFixed(1)} at ${_c.x.toFixed(0)},${_c.y.toFixed(1)},${_c.z.toFixed(0)}`);
        if (this.floating.length > 40) this.floating.length = 40;
      }
    };
    const walk = (o: THREE.Object3D) => {
      if (!o.visible || skip.has(o)) return;
      const m = o as THREE.InstancedMesh;
      if (m.isMesh && m.layers.test(cam.layers)) {
        const mat = (Array.isArray(m.material) ? m.material[0] : m.material) as THREE.Material;
        if (mat?.visible && mat.transparent && !m.isInstancedMesh && mat.opacity > 0.08) this.veil(m, mat as THREE.MeshBasicMaterial, at);
        if (mat && mat.visible && (!mat.transparent || (mat.opacity > 0.3 && !(mat as THREE.MeshBasicMaterial).map && m.geometry.type !== 'PlaneGeometry'))) { // glowing and see-through things too, but no smoke or spark cards
          if (m.isInstancedMesh) {
            const a = m.instanceMatrix.array, e = m.matrixWorld.elements;
            for (let i = 0; i < m.count; i++) {
              const k = i * 16, x = a[k + 12], y = a[k + 13], z = a[k + 14];
              const wx = e[0] * x + e[4] * y + e[8] * z + e[12] - at.x, wz = e[2] * x + e[6] * y + e[10] * z + e[14] - at.z;
              if (wx * wx + wz * wz < far * far) this.at = i, add(m.geometry, _m.fromArray(a, k).premultiply(m.matrixWorld), m);
            }
          } else if (!(m as any).isBatchedMesh && !(m as any).isSkinnedMesh) this.at = -1, add(m.geometry, m.matrixWorld, m);
        }
      }
      for (const c of o.children) walk(c);
    };
    this.found.length = 0; walk(this.game.gfx.scene);
    for (const o of this.found) this.onVeil?.(o);
    this.ms = +(performance.now() - t).toFixed(1);
  }

  /** a saturated see-through sheet or volume at least 10 m wide, higher than the kerb, less than 40 m from the subject (no water, mist or road paint) */
  private veil(m: THREE.Mesh, mat: THREE.MeshBasicMaterial, at: THREE.Vector3) {
    const g = m.geometry; if (/weather|rain|snow|fog|mist|cloud|sky|water|sea/i.test(m.name) || !mat.color || mat.map || mat.vertexColors || (g.attributes.position?.count ?? 1e9) > 3000) return;
    const { r, g: gg, b } = mat.color, hi = Math.max(r, gg, b); if (hi <= 0 || (hi - Math.min(r, gg, b)) / hi < 0.65) return;
    if (!g.boundingBox) g.computeBoundingBox();
    _b.copy(g.boundingBox!).applyMatrix4(m.matrixWorld); _b.getSize(_s);
    if (Math.max(_s.x, _s.z) < 10 || Math.min(_s.x, _s.z) < 5 || _s.x > 400 || _s.z > 400) return;
    if (_b.max.y < at.y - 0.3 || _b.min.y > at.y + 0.8 || _b.distanceToPoint(at) > 40) return;
    _b.getCenter(_c); if (this.game.city.heightAt(_c.x, _c.z) < -0.3) return;
    if (/weather|rain|fog|cloud/i.test(this.owner(m))) return;
    this.found.push(m);
    const n = `${this.owner(m)} #${mat.color.getHexString()} ${mat.opacity.toFixed(2)} ${_s.x.toFixed(0)}x${_s.y.toFixed(1)}x${_s.z.toFixed(0)} at ${_c.x.toFixed(0)},${_c.y.toFixed(1)},${_c.z.toFixed(0)}`;
    if (!this.veils.includes(n)) { this.veils.unshift(n); if (this.veils.length > 24) this.veils.length = 24; }
  }

  /** things that stand on the carriageway of a city street (box in _b, centre in _c), for the runtime log: owner, colour, size, place */
  private country: typeof GRADED = []; // the country roads close to the subject
  standing: string[] = []; private roads = 0; private people = 0; private at = -1; private seenAt = new Set<string>();
  private onRoad(obj: THREE.Object3D, g: THREE.BufferGeometry, man: boolean) {
    const x = _c.x, z = _c.z; if (Math.abs(_b.min.y - this.game.city.heightAt(x, z)) > 0.7) return;
    if (Math.abs(x) <= 470 && Math.abs(z) <= 440) { if (Math.min(Math.abs(x - City.snapRoad(x)), Math.abs(z - City.snapRoad(z))) > 4.6) return; }
    else if (!this.country.some((r) => gradedDist(r, x, z) < r.def.half - 1)) return;
    const key = `${obj.id},${this.at}`; /* each thing once, so that a rider is not listed as a row of parked bikes */ if (this.seenAt.has(key) || this.seenAt.size > 4000) return;
    this.seenAt.add(key); if (man) this.people--; else this.roads--;
    const n = this.owner(obj); if (/Traffic|Fleet|Ped|Courier|TourBus|hero-|Raccoon|Crowd|Police|Wildlife|signal|tree|palm|Fx/i.test(n)) return;
    if (man) { const l = `${n} PERSON ${_s.y.toFixed(1)} m, ${this.dress(obj, g)} at ${x.toFixed(0)},${z.toFixed(0)}`; this.persons.unshift(l); if (this.persons.length > 60) this.persons.length = 60; return; }
    this.standing.unshift(`${n} #${((obj as THREE.Mesh).material as THREE.MeshStandardMaterial)?.color?.getHexString?.() ?? '-'} ${_s.x.toFixed(1)}x${_s.y.toFixed(1)}x${_s.z.toFixed(1)} ${g.attributes.position?.count ?? 0}v at ${x.toFixed(0)},${z.toFixed(0)}`);
    if (this.standing.length > 60) this.standing.length = 60;
  }

  /** person-shaped things on a lane, with the colours of head, body and legs as drawn (material x vertex x instance) */
  persons: string[] = [];
  private dress(obj: THREE.Object3D, g: THREE.BufferGeometry): string {
    const m = obj as THREE.InstancedMesh, p = g.attributes.position, vc = g.attributes.color, b = g.boundingBox!, h = b.max.y - b.min.y, k = new THREE.Color(), out: string[] = [];
    for (const [name, f] of [['head', 0.95], ['body', 0.62], ['legs', 0.2]] as const) {
      let best = 9, bi = 0; for (let i = 0; i < p.count; i++) { const d = Math.abs((p.getY(i) - b.min.y) / h - f); if (d < best) { best = d; bi = i; } }
      k.copy((m.material as THREE.MeshStandardMaterial)?.color ?? k.set(0xffffff));
      if (vc) { k.r *= vc.getX(bi); k.g *= vc.getY(bi); k.b *= vc.getZ(bi); }
      if (m.isInstancedMesh && m.instanceColor && this.at >= 0) { k.r *= m.instanceColor.getX(this.at); k.g *= m.instanceColor.getY(this.at); k.b *= m.instanceColor.getZ(this.at); }
      out.push(`${name} #${k.getHexString()}`);
    }
    return out.join(' ');
  }

  /** a merged kit over a wide area: its first point more than half a metre above a carriageway within 30 m of the subject; each kit once per place */
  private kit(obj: THREE.Object3D, g: THREE.BufferGeometry, m: THREE.Matrix4, at: THREE.Vector3) {
    const p = g.attributes.position, key = `${Math.round(at.x / 30)},${Math.round(at.z / 30)},${obj.id}`; if (!p || p.count > 9000 || this.seenAt.has(key) || this.seenAt.size > 4000) return;
    this.seenAt.add(key); this.roads--; const e = m.elements;
    for (let i = 0; i < p.count; i += 7) {
      const a = p.getX(i), b = p.getY(i), c = p.getZ(i), x = e[0] * a + e[4] * b + e[8] * c + e[12], z = e[2] * a + e[6] * b + e[10] * c + e[14];
      if ((x - at.x) ** 2 + (z - at.z) ** 2 > 900) continue;
      const h = e[1] * a + e[5] * b + e[9] * c + e[13] - this.game.city.heightAt(x, z); if (h < 0.5 || h > 2) continue;
      if (Math.abs(x) <= 470 && Math.abs(z) <= 440 ? Math.min(Math.abs(x - City.snapRoad(x)), Math.abs(z - City.snapRoad(z))) > 4.6 : !this.country.some((r) => gradedDist(r, x, z) < r.def.half - 1)) continue;
      if (/Traffic|Fleet|hero-/i.test(this.owner(obj) + obj.name)) return;
      this.standing.unshift(`${this.owner(obj)} merged kit ${obj.name} ${h.toFixed(1)} m high at ${x.toFixed(0)},${z.toFixed(0)}`); if (this.standing.length > 60) this.standing.length = 60;
      return;
    }
  }

  /** 1 = a closed box, near 0 = a pole with an arm: surface of the triangles against the surface of the bounding box */
  private solid = new WeakMap<THREE.BufferGeometry, number>();
  private solidity(g: THREE.BufferGeometry): number {
    let k = this.solid.get(g); if (k !== undefined) return k;
    const p = g.attributes.position, ix = g.index, n = ix ? ix.count : p.count, b = g.boundingBox!.getSize(new THREE.Vector3());
    if (n > 30000) k = 1;
    else {
      const A = new THREE.Vector3(), B = new THREE.Vector3(), C = new THREE.Vector3(); let sum = 0;
      for (let i = 0; i + 2 < n; i += 3) {
        A.fromBufferAttribute(p, ix ? ix.getX(i) : i); B.fromBufferAttribute(p, ix ? ix.getX(i + 1) : i + 1).sub(A); C.fromBufferAttribute(p, ix ? ix.getX(i + 2) : i + 2).sub(A);
        sum += B.cross(C).length() / 2;
      }
      k = Math.min(1, sum / Math.max(0.01, 2 * (b.x * b.y + b.y * b.z + b.x * b.z)));
    }
    this.solid.set(g, k); return k;
  }

  /** seen from `eye` towards `look`, one thing covers more than about 15 % of the picture */
  fills(eye: THREE.Vector3, look: THREE.Vector3, fov: number, aspect: number, share = 0.15, within = Infinity): boolean {
    const tv = Math.tan((fov * Math.PI) / 360), dx = look.x - eye.x, dy = look.y - eye.y, dz = look.z - eye.z, l = Math.hypot(dx, dy, dz) || 1;
    for (const o of this.list) {
      const x = o.x - eye.x, y = o.y - eye.y, z = o.z - eye.z, al = (x * dx + y * dy + z * dz) / l;
      if (al < -0.3 * o.r || al > l * 1.1 || al - o.r > within || (share > 0.15 && o.lamp)) continue;
      const d = Math.max(0.6, al), off = Math.sqrt(Math.max(0, x * x + y * y + z * z - al * al)) - o.r * 0.6;
      if (off > d * tv * aspect * 0.9 || o.lamp ? !(o.lamp && d < 7.5 && off < d * tv * aspect) : (Math.PI * o.r * o.r) / (4 * d * d * tv * tv * aspect) < share) continue;
      const n = `${this.owner(o.obj)} ${(o.r * 2).toFixed(1)} m at ${o.x.toFixed(0)},${o.y.toFixed(0)},${o.z.toFixed(0)}`;
      if (!this.hits.includes(n)) { this.hits.unshift(n); if (this.hits.length > 24) this.hits.length = 24; }
      return true;
    }
    return false;
  }

  /** anything drawn with a corner inside this box in world space (merged and batched kits too, no vehicles, no real people): owner, colour, place. Behind a still only */
  inside(z: THREE.Box3): string | null {
    const cam = this.game.gfx.camera, skip = new Set<THREE.Object3D>(this.game.vehicles.map((v) => v.mesh)), box = new THREE.Box3(), m4 = new THREE.Matrix4(), p = new THREE.Vector3(), mid = z.getCenter(new THREE.Vector3());
    const test = (g: THREE.BufferGeometry, m: THREE.Matrix4): boolean => {
      const a = g.attributes.position; if (!a || a.count > 60000) return false; if (!g.boundingBox) g.computeBoundingBox();
      if (!box.copy(g.boundingBox!).applyMatrix4(m).intersectsBox(z)) return false;
      for (let i = 0; i < a.count; i++) if (z.containsPoint(p.fromBufferAttribute(a, i).applyMatrix4(m))) return true;
      return false;
    };
    const walk = (o: THREE.Object3D): string | null => {
      if (!o.visible || skip.has(o)) return null; const m = o as any;
      if (m.isMesh && !m.isSkinnedMesh && m.layers.test(cam.layers)) {
        const mat = (Array.isArray(m.material) ? m.material[0] : m.material) as THREE.MeshStandardMaterial; let hit = false;
        if (mat?.visible && !(mat.transparent && mat.opacity < 0.3)) {
          if (m.isBatchedMesh) { for (let i = 0; i < m.maxInstanceCount && !hit; i++) try { if (m.getVisibleAt(i)) { m.getBoundingBoxAt(m.getGeometryIdAt(i), box); m.getMatrixAt(i, m4).premultiply(m.matrixWorld); hit = z.containsPoint(box.applyMatrix4(m4).getCenter(p)); } } catch { /* a free slot */ } }
          else if (m.isInstancedMesh) { for (let i = 0; i < m.count && !hit; i++) { m.getMatrixAt(i, m4); if (p.setFromMatrixPosition(m4).applyMatrix4(m.matrixWorld).distanceToSquared(mid) < 900) hit = test(m.geometry, m4.premultiply(m.matrixWorld)); } }
          else hit = test(m.geometry, m.matrixWorld);
        }
        if (hit) return `${this.owner(o)} ${o.name} #${mat.color?.getHexString?.() ?? '-'} ${m.geometry.attributes.position?.count ?? 0}v at ${p.x.toFixed(0)},${p.y.toFixed(1)},${p.z.toFixed(0)}`;
      }
      for (const c of o.children) { const h = walk(c); if (h) return h; }
      return null;
    };
    return walk(this.game.gfx.scene);
  }

  /** the feature that holds this object, by its own fields and the entries of its lists; asked once per object */
  private names = new WeakMap<THREE.Object3D, string>();
  owner(o: THREE.Object3D): string {
    let n = this.names.get(o); if (n) return n;
    const own = new Set<unknown>(); let name = '';
    for (let p: THREE.Object3D | null = o; p && p !== this.game.gfx.scene; p = p.parent) { own.add(p); name ||= p.name; }
    const holds = (v: unknown, deep: number): boolean => {
      if (!v || typeof v !== 'object') return false;
      if (own.has(v)) return true;
      if (deep === 0 || (v as THREE.Object3D).isObject3D) return false;
      if (Array.isArray(v)) { for (let i = 0; i < v.length && i < 60; i++) if (holds(v[i], deep - 1)) return true; return false; }
      if (deep === 1 && Object.getPrototypeOf(v) === Object.prototype) for (const k in v) if (own.has((v as any)[k])) return true;
      return false;
    };
    n = '';
    for (const [k, s] of (this.game as any).named as Map<string, object>) { if (HELPER.test(k)) continue; for (const v of Object.values(s)) if (holds(v, 2)) { n = k; break; } if (n) break; }
    n ||= name || `unknown (${(o as THREE.Mesh).geometry?.type ?? '?'})`;
    this.names.set(o, n); return n;
  }
}

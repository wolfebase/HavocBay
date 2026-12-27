/**
 * S23 — "Havoc Bay Mall": a freestanding two-floor atrium at (123,123), 38 x 28 m.
 * Ground floor ring around a central fountain, upper-floor ring deck with guard rails,
 * two animated escalators (press E to ride), 8 signed shopfronts (4 per floor), a food
 * court with seated diners, an info desk upstairs, and shoppers walking loops on both
 * floors. Glass roof with daylight, hanging lamps that glow at night. One DressKit mesh
 * plus live doors / escalator steps / fountain spray; hidden beyond 600 m.
 */
import * as THREE from 'three';
import { mats } from '../render/Mats';
import RAPIER from '@dimforge/rapier3d-compat';
import type { Game, System } from '../core/Game';
import { charge } from '../core/Wallet';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { DressKit, sharedDressMaterial } from './DressKit';
import { CharacterModel, MODELS, randomLook, type Look } from '../entities/CharacterModel';

const CX = 123, CZ = 123;
const W = 38, D = 28, FY = 0.18, F2 = FY + 4.6, ROOF = FY + 9.2;
const VX = 9, VZ = 6; // atrium void half extents
const ESC_X = 13, ESC_Z0 = -2, ESC_Z1 = -11; // escalator: low south end -> high north end
const CREAM = 0xf2ead8, TEAL = 0x1f7a72, GOLD = 0xc9a227, DARK = 0x23252a, WOOD = 0x8a5a34, GLASS_C = 0x9ab8c4;
const SHOPS: [string, number][] = [['VOLT RUSH', 0x36d8ff], ['KRAKEN KOLA', 0x2a8ad8], ['FIZZ BAY', 0xf2c230], ['PIXEL PIER', 0xb46ae0], ['SNEAKER CAVE', 0xff5a6a], ['BAY BOOKS', 0x3a9a5a], ['GOLDEN TACOS', 0xffa040], ['NEON NAILS', 0xff3a8a]];
const TIPS = ['Food court is ground floor, south-west. Snacks are 8 dollars.', 'The fountain loves coins. Toss one in and hope.', 'Escalators run every few seconds. Press E at either end.', 'Upper floor has the best view down the atrium.', 'Golden Tacos is the south shop upstairs.'];

interface Shopper { m: CharacterModel; pos: THREE.Vector3; wp: [number, number][]; idx: number; speed: number }
interface Spray { a: number; r: number; ph: number; sp: number }

export class RoomMall implements System {
  private group = new THREE.Group();
  private hint: HTMLDivElement;
  private doorPivot = new THREE.Group();
  private doorCol!: RAPIER.Collider;
  private doorOpen = 0;
  private light = new THREE.PointLight(0xffe2b8, 0, 34, 1.5);
  private light2 = new THREE.PointLight(0xffe2b8, 0, 34, 1.5);
  private escGroups: { g: THREE.Group; steps: THREE.Mesh[]; dir: number; off: number }[] = [];
  private spray!: THREE.Points;
  private sprayPos!: Float32Array;
  private droplets: Spray[] = [];
  private people: CharacterModel[] = [];
  private shoppers: Shopper[] = [];
  private visible = false;
  private riding = false;
  private rideT = 0;
  private rideUp = true;
  private rides = 0;
  private snacks = 0;
  private coins = 0;
  private foodCd = 0;
  private coinCd = 0;
  private tipCd = 0;
  private tipIdx = 0;
  private disposed = false;
  private lastHint = ''; private lastHintOp = '';
  private teleportVec = new THREE.Vector3();
  private setHint(s: string, op: string) { if (s !== this.lastHint) { this.lastHint = s; this.hint.textContent = s; } if (op !== this.lastHintOp) { this.lastHintOp = op; this.hint.style.opacity = op; } }
  private cols: RAPIER.Collider[] = [];
  private myTex: THREE.Texture[] = [];
  private glassMat!: THREE.MeshStandardMaterial;
  private steelMat!: THREE.MeshStandardMaterial;
  private signMat!: THREE.MeshStandardMaterial;
  private signIdx = new Map<string, number>();
  private blip = { x: CX, z: CZ, color: '#ffd76a', size: 8 };

  constructor(private game: Game) {
    (game as any).mall = this;
    this.hint = document.createElement('div');
    this.hint.id = 'mall-hint';
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffe9c4;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center;white-space:nowrap';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    this.build();
    this.buildPeople();
    this.light.position.set(CX, FY + 3.6, CZ);
    this.light2.position.set(CX, F2 + 3.2, CZ);
    this.group.add(this.light, this.light2);
    this.group.visible = false;
    this.game.gfx.scene.add(this.group);
  }

  debug() {
    const p = this.game.player.position;
    return {
      active: this.visible, visible: this.visible, x: CX, z: CZ,
      doorOpen: +this.doorOpen.toFixed(2), riding: this.riding, rideUp: this.rideUp, rideT: +this.rideT.toFixed(2), rides: this.rides,
      people: this.people.length, shoppers: this.shoppers.length, snacks: this.snacks, coins: this.coins,
      fountain: this.droplets.length, tod: +this.game.gfx.timeOfDay.toFixed(2),
      playerDist: +Math.hypot(p.x - CX, p.z - CZ).toFixed(1),
    };
  }

  private X(u: number) { return CX + u; }
  private Z(v: number) { return CZ + v; }
  private solid(x: number, y: number, z: number, hx: number, hy: number, hz: number) {
    const c = this.game.world.createCollider(RAPIER.ColliderDesc.cuboid(hx, hy, hz).setTranslation(x, y + hy, z).setFriction(0.8));
    this.cols.push(c); return c;
  }

  private walkDispose(o: THREE.Object3D, skip: Set<THREE.Object3D>, seenG: Set<THREE.BufferGeometry>, seenM: Set<THREE.Material>) {
    if (skip.has(o)) return;
    const anyO = o as any;
    if (anyO.geometry && !seenG.has(anyO.geometry)) { seenG.add(anyO.geometry); anyO.geometry.dispose(); }
    const mlist = Array.isArray(anyO.material) ? anyO.material : anyO.material ? [anyO.material] : [];
    for (const m of mlist as THREE.Material[]) {
      if (seenM.has(m) || (m.userData as any)?.sharedMat || m === sharedDressMaterial()) continue;
      seenM.add(m);
      for (const k in m) { const v = (m as any)[k]; if (v?.isTexture && v.isCanvasTexture) v.dispose(); }
      m.dispose();
    }
    if (anyO.isInstancedMesh) anyO.dispose();
    for (const child of [...o.children]) this.walkDispose(child, skip, seenG, seenM);
  }

  dispose() {
    if (this.disposed) return; this.disposed = true;
    if (this.riding) { this.riding = false; this.game.player.frozen = false; }
    this.hint.remove();
    delete (this.game as any).mall;
    for (const m of this.people) this.group.remove(m.object); // shared model cache: detach only
    this.people.length = 0; this.shoppers.length = 0;
    this.game.gfx.scene.remove(this.group);
    for (const t of this.myTex) t.dispose();
    const skip = new Set<THREE.Object3D>(this.people.map((m) => m.object));
    this.walkDispose(this.group, skip, new Set(), new Set());
    for (const c of this.cols) { try { this.game.world.removeCollider(c, false); } catch { /* already gone */ } }
    this.cols.length = 0; this.myTex.length = 0;
  }

  private buildSigns() {
    const defs: [string, string][] = [['HAVOC BAY MALL', '#ffd76a'], ...SHOPS.map(([n]) => [n, '#ffffff'] as [string, string]), ['FOOD COURT', '#ffa040'], ['INFO', '#36d8ff']];
    const cw = 1024, sh = 185, ch = sh * defs.length;
    const cv = document.createElement('canvas'); cv.width = cw; cv.height = ch;
    const g = cv.getContext('2d')!;
    defs.forEach(([text, color], i) => {
      g.fillStyle = '#10131a'; g.fillRect(0, i * sh, cw, sh);
      let fs = 108;
      g.font = `bold ${fs}px Rajdhani, sans-serif`;
      while (g.measureText(text).width > cw - 64 && fs > 30) { fs -= 6; g.font = `bold ${fs}px Rajdhani, sans-serif`; }
      g.textAlign = 'center'; g.textBaseline = 'middle';
      g.shadowColor = color; g.shadowBlur = 16; g.fillStyle = '#ffffff';
      g.fillText(text, cw / 2, i * sh + sh / 2);
    });
    const tex = new THREE.CanvasTexture(cv);
    tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = 4;
    this.myTex.push(tex);
    this.signMat = new THREE.MeshStandardMaterial({ map: tex, emissiveMap: tex, emissive: 0xffffff, emissiveIntensity: 1.1, roughness: 0.4 });
    defs.forEach(([t], i) => this.signIdx.set(t, i));
  }

  private sign(text: string, w: number): THREE.Mesh {
    const idx = this.signIdx.get(text) ?? 0, n = this.signIdx.size;
    const geo = new THREE.PlaneGeometry(w, w * 0.18);
    const uv = geo.attributes.uv as THREE.BufferAttribute;
    for (let i = 0; i < uv.count; i++) uv.setY(i, 1 - (idx + 1) / n + uv.getY(i) / n);
    uv.needsUpdate = true;
    return new THREE.Mesh(geo, this.signMat);
  }

  private build() {
    this.glassMat = mats.std({ color: 0x9ab8c4, transparent: true, opacity: 0.22, roughness: 0.05, metalness: 0.6, depthWrite: false, side: THREE.DoubleSide }) as THREE.MeshStandardMaterial;
    this.steelMat = mats.std({ color: 0x9aa0a6, roughness: 0.35, metalness: 0.75 }) as THREE.MeshStandardMaterial;
    this.buildSigns();
    const k = new DressKit(256);
    // base slab + tile floors (ground, then upper ring deck skipping the atrium void)
    k.box(CX, FY - 0.12, CZ, W + 0.6, 0.12, D + 0.6, 0x8a8a86);
    for (let u = -W / 2; u < W / 2 - 0.1; u += 2) for (let v = -D / 2; v < D / 2 - 0.1; v += 2)
      k.box(this.X(u + 1), FY, this.Z(v + 1), 2, 0.02, 2, ((u / 2 + v / 2) | 0) % 2 ? 0xd8d2c4 : 0xece6d8, 0, 0, 2);
    for (let u = -W / 2; u < W / 2 - 0.1; u += 2) for (let v = -D / 2; v < D / 2 - 0.1; v += 2) {
      if (Math.abs(u + 1) < VX && Math.abs(v + 1) < VZ) continue;
      k.box(this.X(u + 1), F2 - 0.18, this.Z(v + 1), 2, 0.18, 2, ((u / 2 + v / 2) | 0) % 2 ? 0xc8bfa8 : 0xe0d8c4, 0, 0, 2);
    }
    // shell: north / sides full height, south with a 4 m entrance gap
    k.box(CX, FY, this.Z(-D / 2), W, ROOF - FY, 0.15, CREAM);
    for (const s of [-1, 1]) k.box(this.X(s * W / 2), FY, CZ, 0.15, ROOF - FY, D, CREAM);
    for (const s of [-1, 1]) k.box(this.X(s * 10), FY, this.Z(D / 2), 9, ROOF - FY, 0.15, CREAM);
    k.box(CX, FY + 2.6, this.Z(D / 2), 4, ROOF - FY - 2.6, 0.15, CREAM);
    for (const s of [-1, 1]) { // south window sills + headers
      k.box(this.X(s * 10), FY + 1.05, this.Z(D / 2 - 0.08), 9, 0.06, 0.1, GOLD);
      k.box(this.X(s * 10), FY + 2.45, this.Z(D / 2 - 0.08), 9, 0.06, 0.1, GOLD);
    }
    // glass roof: frame beams + one transparent skylight sheet
    for (const s of [-1, 1]) { k.box(this.X(s * (W / 2 + 0.06)), ROOF, CZ, 0.25, 0.5, D + 0.3, DARK); k.box(CX, ROOF, this.Z(s * (D / 2 + 0.06)), W + 0.3, 0.5, 0.25, DARK); }
    for (let i = -3; i <= 3; i++) k.box(CX, ROOF, this.Z(i * 4), W, 0.18, 0.18, TEAL);
    // roof skylight + entrance panes: one merged mesh, one glass material
    const glassParts: THREE.BufferGeometry[] = [];
    const roofG = new THREE.PlaneGeometry(W - 0.4, D - 0.4); roofG.rotateX(-Math.PI / 2); roofG.translate(CX, ROOF + 0.1, CZ); glassParts.push(roofG);
    for (const s of [-1, 1]) glassParts.push(new THREE.BoxGeometry(9, 1.4, 0.03).translate(this.X(s * 10), FY + 1.75, this.Z(D / 2)));
    const glassGeo = mergeGeometries(glassParts, false); glassParts.forEach((g) => g.dispose());
    if (glassGeo) { const glassMesh = new THREE.Mesh(glassGeo, this.glassMat); glassMesh.renderOrder = 3; this.group.add(glassMesh); }
    const mainSign = this.sign('HAVOC BAY MALL', 12); mainSign.position.set(CX, ROOF + 1.0, this.Z(D / 2) + 0.15); this.group.add(mainSign);
    // fountain in the atrium: basin, water disc, tier + bowl
    k.prism(CX, FY, CZ, 3.3, 0.55, 0x9aa0a4, 12); k.prism(CX, FY + 0.55, CZ, 2.8, 0.08, 0x6ab8e0, 12, 0.6);
    k.prism(CX, FY + 0.55, CZ, 0.7, 1.7, 0xb8bec4, 10); k.prism(CX, FY + 2.1, CZ, 1.25, 0.22, 0x9aa0a4, 12);
    this.solid(CX, FY, CZ, 3.3, 0.3, 3.3);
    // upper deck colliders + guard rails around the void
    this.solid(this.X(-14), F2 - 0.18, CZ, 5, 0.18, D / 2); this.solid(this.X(14), F2 - 0.18, CZ, 5, 0.18, D / 2);
    this.solid(CX, F2 - 0.18, this.Z(-10), W / 2, 0.18, 4); this.solid(CX, F2 - 0.18, this.Z(10), W / 2, 0.18, 4);
    const rail = (x: number, z: number, w: number, d: number) => {
      k.box(x, F2, z, w, 0.08, d, GOLD); k.box(x, F2 + 0.95, z, w, 0.06, d, GOLD);
      const n = Math.max(2, Math.round(Math.max(w, d) / 1.6));
      for (let i = 0; i <= n; i++) { const t = i / n; k.prism(w > d ? this.X(-VX + t * 2 * VX) : x, F2, w > d ? z : this.Z(-VZ + t * 2 * VZ), 0.04, 0.95, DARK, 6); }
      this.solid(x, F2, z, w / 2, 0.55, d / 2);
    };
    rail(CX, this.Z(-VZ), 2 * VX, 0.08); rail(CX, this.Z(VZ), 2 * VX, 0.08);
    rail(this.X(-VX), CZ, 0.08, 2 * VZ); rail(this.X(VX), CZ, 0.08, 2 * VZ);
    // escalators: two parallel flights (up lane + down lane), steps animate
    this.escalator(k, ESC_X, 1); this.escalator(k, ESC_X - 2.1, -1);
    this.solid(this.X(ESC_X - 1.05), FY, this.Z(-6.5), 1.2, 4.6, 4.6); // side balustrade cores (flight itself is a ride, not a walk)
    // shops: 4 ground + 4 upper
    this.shop(k, this.X(-17.3), FY, this.Z(-7), 'west', ...SHOPS[0]);
    this.shop(k, this.X(17.3), FY, this.Z(7), 'east', ...SHOPS[1]);
    this.shop(k, this.X(-8), FY, this.Z(-12.3), 'north', ...SHOPS[2]);
    this.shop(k, this.X(10), FY, this.Z(12.3), 'south', ...SHOPS[3]);
    this.shop(k, this.X(-17.3), F2, this.Z(6), 'west', ...SHOPS[4]);
    this.shop(k, this.X(17.3), F2, this.Z(-6), 'east', ...SHOPS[5]);
    this.shop(k, this.X(-8), F2, this.Z(-12.3), 'north', ...SHOPS[6]);
    this.shop(k, this.X(10), F2, this.Z(12.3), 'south', ...SHOPS[7]);
    // food court (south-west): 3 stalls on the west wall + 4 tables
    for (let i = 0; i < 3; i++) {
      const z = this.Z(8 + i * 2.2);
      k.box(this.X(-18.2), FY, z, 0.5, 2.2, 1.8, [0xffa040, 0x2a8ad8, 0x3a9a5a][i]);
      k.box(this.X(-17.6), FY, z, 1.1, 1.0, 1.8, WOOD); k.box(this.X(-17.6), FY + 1.0, z, 1.15, 0.05, 1.85, CREAM);
      this.solid(this.X(-17.6), FY, z, 0.55, 0.5, 0.9);
    }
    const stallSign = this.sign('FOOD COURT', 4.4); stallSign.position.set(this.X(-18.0), FY + 2.9, this.Z(10.2)); stallSign.rotation.y = Math.PI / 2; this.group.add(stallSign);
    for (const [u, v] of [[-13, 7.5], [-10.5, 10], [-14, 11], [-11, 6]] as [number, number][]) {
      k.prism(this.X(u), FY, this.Z(v), 0.05, 0.72, DARK, 6); k.prism(this.X(u), FY + 0.72, this.Z(v), 0.45, 0.05, WOOD, 12);
      for (const a of [0, Math.PI / 2, Math.PI, -Math.PI / 2]) k.box(this.X(u + Math.cos(a) * 0.8), FY, this.Z(v + Math.sin(a) * 0.8), 0.4, 0.45, 0.4, TEAL);
      this.solid(this.X(u), FY, this.Z(v), 0.5, 0.4, 0.5);
    }
    // info desk upstairs (east strip)
    k.box(this.X(15), F2, this.Z(0), 3.4, 1.0, 0.8, TEAL); k.box(this.X(15), F2 + 1.0, this.Z(0), 3.5, 0.05, 0.85, CREAM);
    this.solid(this.X(15), F2, this.Z(0), 1.7, 0.5, 0.4);
    const infoSign = this.sign('INFO', 2.2); infoSign.position.set(this.X(15), F2 + 2.3, this.Z(0)); infoSign.rotation.y = -Math.PI / 2; this.group.add(infoSign);
    // hanging lamps, both floors
    for (const [floor, off] of [[FY, 0], [F2, 0]] as [number, number][]) for (const [u, v] of [[-12, -3], [0, -3], [12, -3], [-12, 3], [0, 3], [12, 3]] as [number, number][]) {
      k.box(this.X(u), floor + 4.2, this.Z(v), 0.015, 0.5, 0.015, DARK);
      k.prism(this.X(u), floor + 3.55, this.Z(v), 0.22, 0.24, GOLD, 10);
      k.lump(this.X(u), floor + 3.4, this.Z(v), 0.09, 0.09, 0.09, 0xfff0d0, 0, 1.8);
    }
    // shell colliders + swing entrance door
    this.solid(CX, FY, this.Z(-D / 2), W / 2, (ROOF - FY) / 2, 0.08);
    for (const s of [-1, 1]) { this.solid(this.X(s * W / 2), FY, CZ, 0.08, (ROOF - FY) / 2, D / 2); this.solid(this.X(s * 10), FY, this.Z(D / 2), 4.5, (ROOF - FY) / 2, 0.08); }
    this.solid(CX, FY + 2.6, this.Z(D / 2), 2, (ROOF - FY - 2.6) / 2, 0.08);
    const dg = new THREE.BoxGeometry(4, 2.58, 0.05).translate(2, 1.29, 0);
    this.doorPivot.add(new THREE.Mesh(dg, this.glassMat));
    this.doorPivot.position.set(this.X(-2), FY, this.Z(D / 2));
    this.group.add(this.doorPivot);
    this.doorCol = this.solid(CX, FY, this.Z(D / 2), 2, 1.3, 0.06);
    // fountain spray points
    const N = 220; this.sprayPos = new Float32Array(N * 3);
    this.droplets = Array.from({ length: N }, (_, i) => ({ a: (i * 2.399) % (Math.PI * 2), r: 0.3 + (i % 5) * 0.35, ph: (i * 0.37) % 1, sp: 0.7 + (i % 7) * 0.06 }));
    const geo = new THREE.BufferGeometry(); geo.setAttribute('position', new THREE.BufferAttribute(this.sprayPos, 3));
    this.spray = new THREE.Points(geo, new THREE.PointsMaterial({ color: 0xaee6ff, size: 0.14, transparent: true, opacity: 0.85, blending: THREE.AdditiveBlending, depthWrite: false, sizeAttenuation: true }));
    this.spray.frustumCulled = false; this.group.add(this.spray);
    k.flush(this.group, 'mall', sharedDressMaterial(), 420, true);
  }

  private escalator(k: DressKit, x: number, dir: number) {
    const midY = (FY + F2) / 2, midZ = (ESC_Z0 + ESC_Z1) / 2, len = Math.hypot(ESC_Z1 - ESC_Z0, F2 - FY);
    const g = new THREE.Group(); g.position.set(this.X(x), midY, this.Z(midZ)); g.rotation.x = 0.47; this.group.add(g);
    // belt, handrails and balustrades: one merged mesh, one steel material
    const staticParts: THREE.BufferGeometry[] = [new THREE.BoxGeometry(1.05, 0.16, len + 0.4)];
    for (const s of [-1, 1]) {
      staticParts.push(new THREE.BoxGeometry(0.07, 0.07, len + 0.4).translate(s * 0.58, 0.85, 0));
      staticParts.push(new THREE.BoxGeometry(0.05, 0.85, len + 0.4).translate(s * 0.56, 0.42, 0));
    }
    const staticGeo = mergeGeometries(staticParts, false); staticParts.forEach((p) => p.dispose());
    if (staticGeo) g.add(new THREE.Mesh(staticGeo, this.steelMat));
    const steps: THREE.Mesh[] = [];
    for (let i = 0; i < 14; i++) { const s = new THREE.Mesh(new THREE.BoxGeometry(1.0, 0.06, 0.32), this.steelMat); s.position.set(0, 0.12, -len / 2 + 0.4 + i * (len - 0.6) / 13); g.add(s); steps.push(s); }
    this.escGroups.push({ g, steps, dir, off: dir > 0 ? 0 : len / 2 });
    // balustrade skirts on the ground / upper ends
    k.box(this.X(x), FY, this.Z(ESC_Z0 + 0.3), 1.3, 0.9, 0.15, DARK);
    k.box(this.X(x), F2, this.Z(ESC_Z1 - 0.3), 1.3, 0.9, 0.15, DARK);
  }

  private shop(k: DressKit, cx: number, floor: number, cz: number, wall: 'west' | 'east' | 'north' | 'south', name: string, accent: number) {
    const inward = wall === 'west' ? [1, 0] : wall === 'east' ? [-1, 0] : wall === 'north' ? [0, 1] : [0, -1];
    const along = wall === 'west' || wall === 'east' ? 'z' : 'x';
    const wallX = wall === 'west' ? CX - W / 2 + 0.1 : wall === 'east' ? CX + W / 2 - 0.1 : cx;
    const wallZ = wall === 'north' ? CZ - D / 2 + 0.1 : wall === 'south' ? CZ + D / 2 - 0.1 : cz;
    // fascia on the wall face + counter + two shelf units with goods
    if (along === 'z') { k.box(wallX, floor, wallZ, 0.2, 3.4, 7, accent, 0, 0.4); k.box(cx + inward[0] * 1.3, floor, cz, 0.6, 1.0, 3.4, WOOD); k.box(cx + inward[0] * 1.3, floor + 1.0, cz, 0.65, 0.05, 3.45, CREAM); }
    else { k.box(wallX, floor, wallZ, 7, 3.4, 0.2, accent, 0, 0.4); k.box(cx, floor, cz + inward[1] * 1.3, 3.4, 1.0, 0.6, WOOD); k.box(cx, floor + 1.0, cz + inward[1] * 1.3, 3.45, 0.05, 0.65, CREAM); }
    for (const s of [-1, 1]) {
      const gx = along === 'z' ? wallX : cx + s * 1.7, gz = along === 'z' ? cz + s * 1.7 : wallZ;
      if (along === 'z') k.box(gx + inward[0] * 0.25, floor, gz, 0.35, 1.8, 1.6, DARK);
      else k.box(gx, floor, gz + inward[1] * 0.25, 1.6, 1.8, 0.35, DARK);
      for (let r = 0; r < 3; r++) for (let i = 0; i < 5; i++) {
        const px = along === 'z' ? gx + inward[0] * 0.25 : cx + s * 1.2 + (i - 2) * 0.26;
        const pz = along === 'z' ? cz + s * 1.2 + (i - 2) * 0.26 : gz + inward[1] * 0.25;
        k.box(px, floor + 0.35 + r * 0.5, pz, 0.22, 0.34, 0.22, [0xf2c230, 0x36d8ff, 0xff5a6a, 0x3a9a5a, 0xe8e0d0][(i + r) % 5], 0, 0.3);
      }
    }
    const sgn = this.sign(name, 5.2); sgn.position.set(wallX + inward[0] * 0.25, floor + 2.7, wallZ + inward[1] * 0.25);
    sgn.rotation.y = wall === 'west' ? Math.PI / 2 : wall === 'east' ? -Math.PI / 2 : wall === 'north' ? 0 : Math.PI;
    this.group.add(sgn);
    // counter collider
    if (along === 'z') this.solid(cx + inward[0] * 1.3, floor, cz, 0.35, 0.5, 1.7);
    else this.solid(cx, floor, cz + inward[1] * 1.3, 1.7, 0.5, 0.35);
  }

  private person(def: typeof MODELS.man, look: Look, x: number, y: number, z: number, yaw: number, clip: 'idle' | 'walk' | 'sit') {
    const m = new CharacterModel(def);
    m.applyLook(look);
    m.object.position.set(x, y, z);
    m.object.rotation.y = yaw;
    m.object.visible = false;
    this.group.add(m.object);
    m.whenReady.then(() => { if (!this.disposed) m.play(clip, 0); }).catch(() => {});
    this.people.push(m);
    return m;
  }

  private buildPeople() {
    const groundLoop: [number, number][] = [[-11, -8], [8.5, -8], [8.5, 8], [-11, 8]]; // east leg clears the escalator core
    const upperLoop: [number, number][] = [[-15, -10.5], [15, -10.5], [15, 10.5], [-15, 10.5]];
    for (let i = 0; i < 5; i++) {
      const start = groundLoop[i % 4];
      const m = this.person(i % 2 ? MODELS.woman : MODELS.man, randomLook('casual', i % 2 === 1, () => 0.15 + i * 0.17), this.X(start[0]), FY, this.Z(start[1]), 0, 'walk');
      this.shoppers.push({ m, pos: new THREE.Vector3(this.X(start[0]), FY, this.Z(start[1])), wp: groundLoop.map(([u, v]) => [this.X(u), this.Z(v)] as [number, number]), idx: (i % 4 + 1) % 4, speed: 1.1 + (i % 3) * 0.15 });
    }
    for (let i = 0; i < 4; i++) {
      const start = upperLoop[i % 4];
      const m = this.person(i % 2 ? MODELS.woman : MODELS.man, randomLook('casual', i % 2 === 1, () => 0.55 + i * 0.13), this.X(start[0]), F2, this.Z(start[1]), 0, 'walk');
      this.shoppers.push({ m, pos: new THREE.Vector3(this.X(start[0]), F2, this.Z(start[1])), wp: upperLoop.map(([u, v]) => [this.X(u), this.Z(v)] as [number, number]), idx: (i % 4 + 1) % 4, speed: 1.0 + (i % 3) * 0.12 });
    }
    // seated diners at the food-court tables
    const seats: [number, number, number][] = [[-13, 7.5, Math.PI / 2], [-10.5, 10, -Math.PI / 2], [-14, 11, 0], [-11, 6, Math.PI]];
    for (let i = 0; i < seats.length; i++) this.person(i % 2 ? MODELS.woman : MODELS.man, randomLook('casual', i % 2 === 1, () => 0.3 + i * 0.11), this.X(seats[i][0]) + Math.cos(seats[i][2]) * 0.8, FY, this.Z(seats[i][1]) + Math.sin(seats[i][2]) * 0.8, seats[i][2], 'sit');
    // staff: one clerk behind each of two ground shops + info desk upstairs
    this.person(MODELS.woman, randomLook('business', true, () => 0.42), this.X(-17.8), FY, this.Z(-7), Math.PI / 2, 'idle');
    this.person(MODELS.man, randomLook('business', false, () => 0.58), this.X(17.8), FY, this.Z(7), -Math.PI / 2, 'idle');
    this.person(MODELS.woman, randomLook('business', true, () => 0.71), this.X(15), F2, this.Z(0) - 0.55, Math.PI, 'idle');
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    if ((cam.x - CX) ** 2 + (cam.z - CZ) ** 2 > 300 * 300) { if (this.visible) { this.visible = false; this.group.visible = false; this.setHint('', '0'); } return; }
    if (this.disposed) return;
    const p = this.game.player.position;
    if (!this.visible) { this.visible = true; this.group.visible = true; }
    if (Math.hypot(p.x - CX, p.z - CZ) < 150) this.game.frameBlips.push(this.blip);
    this.foodCd = Math.max(0, this.foodCd - dt); this.coinCd = Math.max(0, this.coinCd - dt); this.tipCd = Math.max(0, this.tipCd - dt);
    this.light.intensity = 0.4 + this.game.gfx.night * 3.2;
    this.light2.intensity = 0.4 + this.game.gfx.night * 3.2;
    // entrance door
    const dDoor = Math.hypot(p.x - CX, p.z - this.Z(D / 2));
    this.doorOpen = THREE.MathUtils.clamp(this.doorOpen + ((dDoor < 2.4 && Math.abs(p.y - FY) < 2.5 ? 1 : -1)) * dt / 0.4, 0, 1);
    if (this.doorOpen > 0 && this.doorCol.isEnabled()) this.doorCol.setEnabled(false);
    if (this.doorOpen === 0 && !this.doorCol.isEnabled()) this.doorCol.setEnabled(true);
    this.doorPivot.rotation.y = -this.doorOpen * this.doorOpen * (3 - 2 * this.doorOpen) * 1.9;
    // escalator steps keep rolling; a ride freezes the player and glides them up/down
    const t = this.game.time;
    for (const e of this.escGroups) {
      e.off = (((e.off + dt * 0.9 * e.dir) % 9.5) + 9.5) % 9.5;
      for (let i = 0; i < e.steps.length; i++) e.steps[i].position.z = -4.75 + ((i * 9.5 / 13 + e.off) % 9.5);
    }
    if (this.riding) {
      this.rideT += dt;
      const e = THREE.MathUtils.clamp(this.rideT / 4, 0, 1), s = e * e * (3 - 2 * e);
      const fromZ = this.rideUp ? ESC_Z0 : ESC_Z1, toZ = this.rideUp ? ESC_Z1 : ESC_Z0;
      const fromY = this.rideUp ? FY : F2, toY = this.rideUp ? F2 : FY;
      this.teleportVec.set(this.X(ESC_X), fromY + (toY - fromY) * s, this.Z(fromZ + (toZ - fromZ) * s));
      this.game.player.teleport(this.teleportVec);
      if (e >= 1) { this.riding = false; this.game.player.frozen = false; this.rides++; this.game.bus.emit('toast', { big: this.rideUp ? 'UPPER FLOOR' : 'GROUND FLOOR', small: 'Escalator ride complete. Mind the step.' }); }
    }
    // fountain spray: arcing droplets, no allocation
    for (let i = 0; i < this.droplets.length; i++) {
      const d = this.droplets[i], q = (t * d.sp + d.ph) % 1;
      this.sprayPos[i * 3] = CX + Math.cos(d.a) * (d.r + q * 2.1);
      this.sprayPos[i * 3 + 1] = FY + 0.6 + Math.sin(q * Math.PI) * 2.3;
      this.sprayPos[i * 3 + 2] = CZ + Math.sin(d.a) * (d.r + q * 2.1);
    }
    this.spray.geometry.attributes.position.needsUpdate = true;
    // people: shoppers loop, everyone else just animates
    for (const m of this.people) { if (!m.object.visible) m.object.visible = true; m.update(dt); }
    for (const s of this.shoppers) {
      const target = s.wp[s.idx], dx = target[0] - s.pos.x, dz = target[1] - s.pos.z, dist = Math.hypot(dx, dz);
      if (dist < 0.3) s.idx = (s.idx + 1) % s.wp.length;
      else {
        const step = Math.min(s.speed * dt, dist);
        s.pos.x += (dx / dist) * step; s.pos.z += (dz / dist) * step;
        s.m.object.position.copy(s.pos);
        s.m.object.rotation.y = Math.atan2(dx, dz);
      }
    }
    // interactions (on foot only)
    const onFoot = !this.game.player.vehicle && !this.riding;
    const dEscBase = onFoot && Math.abs(p.y - FY) < 2.5 ? Math.hypot(p.x - this.X(ESC_X), p.z - this.Z(ESC_Z0 + 1)) : 99;
    const dEscTop = onFoot && Math.abs(p.y - F2) < 2.5 ? Math.hypot(p.x - this.X(ESC_X), p.z - this.Z(ESC_Z1 - 1)) : 99;
    const dFood = onFoot && Math.abs(p.y - FY) < 2.5 ? Math.hypot(p.x - this.X(-16.6), p.z - this.Z(10.2)) : 99;
    const dCoin = onFoot && Math.abs(p.y - FY) < 2.5 ? Math.hypot(p.x - CX, p.z - CZ) : 99;
    const dInfo = onFoot && Math.abs(p.y - F2) < 2.5 ? Math.hypot(p.x - this.X(15), p.z - this.Z(0)) : 99;
    let text = '';
    if (this.riding) text = `ESCALATOR - ${this.rideUp ? 'RISING' : 'DESCENDING'} · ${Math.ceil(4 - this.rideT)}s`;
    else if (dEscBase < 2.2) text = 'E - Ride escalator up to the upper floor';
    else if (dEscTop < 2.2) text = 'E - Ride escalator down to the ground floor';
    else if (dFood < 2.2) text = 'E - Food court snack · 8 dollars · heals 25';
    else if (dCoin < 4.2) text = 'E - Toss a coin in the fountain · 5 dollars';
    else if (dInfo < 2.2) text = 'E - Ask the info desk';
    this.setHint(text, text ? '1' : '0');
    if (!onFoot || !this.game.input.pressed('KeyE')) return;
    if (dEscBase < 2.2) { this.riding = true; this.rideUp = true; this.rideT = 0; this.game.player.frozen = true; this.teleportVec.set(this.X(ESC_X), FY, this.Z(ESC_Z0)); this.game.player.teleport(this.teleportVec); }
    else if (dEscTop < 2.2) { this.riding = true; this.rideUp = false; this.rideT = 0; this.game.player.frozen = true; this.teleportVec.set(this.X(ESC_X), F2, this.Z(ESC_Z1)); this.game.player.teleport(this.teleportVec); }
    else if (dFood < 2.2 && this.foodCd <= 0) {
      this.foodCd = 5;
      if (this.game.player.cash < 8) this.game.bus.emit('toast', { big: 'FOOD COURT', small: 'A snack is 8 dollars.' });
      else { this.snacks++; charge(this.game, 8, 'mall snack'); this.game.player.health = Math.min(100, this.game.player.health + 25); this.game.bus.emit('toast', { big: 'SNACK GET', small: 'Hot, salty, gone in seconds. +25 health.' }); }
    } else if (dCoin < 4.2 && this.coinCd <= 0) {
      this.coinCd = 4;
      if (this.game.player.cash < 5) this.game.bus.emit('toast', { big: 'FOUNTAIN', small: 'A coin is 5 dollars.' });
      else {
        this.coins++; charge(this.game, 5, 'fountain coin');
        if ((this.game.time * 7) % 10 < 3) { this.game.bus.emit('cash', { amount: 10, reason: 'fountain luck' }); this.game.bus.emit('toast', { big: 'LUCKY COIN', small: 'The fountain pays you back 10 dollars.' }); }
        else this.game.bus.emit('toast', { big: 'WISH MADE', small: 'The fountain keeps your coin. And your secret.' });
      }
    } else if (dInfo < 2.2 && this.tipCd <= 0) {
      this.tipCd = 3; this.game.bus.emit('toast', { big: 'INFO DESK', small: TIPS[this.tipIdx++ % TIPS.length] });
    }
  }
}

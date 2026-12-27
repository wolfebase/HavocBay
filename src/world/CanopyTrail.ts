/**
 * S239 — The Canopy Trail. An elevated timber boardwalk on the east outskirts
 * hill (1050, -460), 12 m above the trees on posts with rope rails, three
 * viewing platforms, a base-gate stair and a zipline from (1100, -520) to
 * (1000, -430). E at the gate climbs on; walk the deck (fall off the edge to
 * the ground), E at a platform buys a picnic, E at the zipline platform rides
 * the cable through 4 glowing rings. One merged kit mesh, one rails
 * LineSegments, one instanced tree set, one instanced ring set.
 */
import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { inst, type InstBatch } from '../render/SharedInst';
import { mats } from '../render/Mats';

const X0 = 1000, Z0 = -520, X1 = 1100, Z1 = -460; // boardwalk spine
const DX = X1 - X0, DZ = Z1 - Z0;
const LEN = Math.hypot(DX, DZ);
const YAW = Math.atan2(DX, DZ); // +z local rotated onto the spine
const PX = -DZ / LEN, PZ = DX / LEN; // unit perpendicular
const PLATFORMS = [0.25, 0.5, 0.75];
const RING_OFF = [0, 1.3, -1.3, 0];
const RING_T = [0.22, 0.44, 0.66, 0.88];
const LAND = { x: 1000, z: -430 };
const OPEN = 8, CLOSE = 19;
const WOOD = 0x9a6b3f, WOOD_D = 0x6e4a28, LEAF = 0x3f7a3a, LEAF2 = 0x55904a, TRUNK = 0x5a4030;

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count, c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
const flat = (g: THREE.BufferGeometry) => { const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n; };
function part(g: THREE.BufferGeometry, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0, hex = 0xffffff) {
  g.rotateX(rx); g.rotateY(ry); g.rotateZ(rz); g.translate(x, y, z);
  return tint(flat(g), hex);
}
function spine(t: number, out: { x: number; z: number }) { out.x = X0 + DX * t; out.z = Z0 + DZ * t; }

export class CanopyTrail implements System {
  private group = new THREE.Group();
  private trees!: THREE.InstancedMesh;
  private rings!: InstBatch;
  private rider!: THREE.Mesh;
  private lamp!: THREE.PointLight;
  private gy = 0; private deckY = 12;
  private hint: HTMLDivElement; private hud: HTMLDivElement;
  private lastHint = ''; private lastHud = ''; private hudT = 0;
  private mode: 'idle' | 'deck' | 'zip' = 'idle';
  private px = 0; private pz = 0; private yaw = 0; private zipS = 0; private zipLat = 0; private zipHit = -1;
  private ringsHit = 0; private picnicCd = 0; private wasVisible = false; private announced = false;
  private mat = new THREE.Matrix4(); private quat = new THREE.Quaternion();
  private euler = new THREE.Euler(); private pos = new THREE.Vector3(); private scl = new THREE.Vector3();
  private tmp = new THREE.Color(); private pt = { x: 0, z: 0 };

  constructor(private game: Game) {
    (game as any).canopy = this;
    try { const y = game.city.heightAt(1050, -490); if (Number.isFinite(y)) this.gy = y; } catch { /* flat fallback */ }
    this.deckY = this.gy + 12;
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffe9c8;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'position:fixed;left:50%;bottom:132px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:20px;font-weight:700;letter-spacing:2px;color:#fff;background:rgba(10,12,20,.72);border:2px solid #ffb400;border-radius:10px;padding:8px 16px;pointer-events:none;opacity:0;z-index:30;text-align:center;white-space:pre';
    (document.getElementById('ui') ?? document.body).appendChild(this.hud);
    this.buildKit();
    this.buildTrees();
    this.buildRings();
    this.buildRider();
    this.lamp = new THREE.PointLight(0xffd9a0, 0, 70, 1.8);
    spine(0.5, this.pt); this.lamp.position.set(this.pt.x, this.deckY + 3, this.pt.z);
    this.group.add(this.lamp);
    this.group.visible = false;
    game.gfx.scene.add(this.group);
    // One long deck collider + platform slabs; the frozen deck walk teleports
    // the player, so these mainly catch anyone who jumps / falls off.
    this.solid(1050, this.deckY - 0.25, -490, LEN / 2, 0.25, 1.6, YAW);
    for (const t of PLATFORMS) { spine(t, this.pt); this.solid(this.pt.x, this.deckY - 0.25, this.pt.z, 3.2, 0.25, 3.2); }
    spine(1, this.pt); this.solid(this.pt.x, this.deckY - 0.25, this.pt.z, 3.2, 0.25, 3.2);
  }

  debug() {
    return { active: this.mode !== 'idle', visible: this.group.visible, riders: this.mode === 'zip' ? 1 : 0, rings: this.ringsHit, mode: this.mode, deck: this.deckY };
  }

  private solid(x: number, y: number, z: number, hx: number, hy: number, hz: number, yaw = 0) {
    try {
      const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), yaw);
      this.game.world.createCollider(RAPIER.ColliderDesc.cuboid(hx, hy, hz)
        .setTranslation(x, y + hy, z).setRotation({ x: q.x, y: q.y, z: q.z, w: q.w }).setFriction(0.9));
    } catch { /* physics not ready; visual walk still works */ }
  }

  private buildKit() {
    const p: THREE.BufferGeometry[] = [];
    const dy = this.deckY, gy = this.gy;
    // Deck planks every 5 m along the spine.
    for (let d = 2.5; d < LEN; d += 5) {
      const t = d / LEN; spine(t, this.pt);
      p.push(part(new THREE.BoxGeometry(3.2, 0.18, 5.4), this.pt.x, dy, this.pt.z, 0, YAW, 0, WOOD));
      p.push(part(new THREE.BoxGeometry(3.4, 0.1, 0.3), this.pt.x - PX * 1.55, dy + 0.12, this.pt.z - PZ * 1.55, 0, YAW, 0, WOOD_D));
    }
    // Timber posts at both edges every 10 m.
    for (let d = 5; d < LEN; d += 10) {
      const t = d / LEN; spine(t, this.pt);
      for (const s of [-1, 1]) {
        const x = this.pt.x + PX * s * 1.5, z = this.pt.z + PZ * s * 1.5;
        let gyHere = gy; try { const h = this.game.city.heightAt(x, z); if (Number.isFinite(h)) gyHere = h; } catch { /* keep */ }
        p.push(part(new THREE.CylinderGeometry(0.16, 0.2, dy - gyHere, 7), x, (dy + gyHere) / 2, z, 0, 0, 0, WOOD_D));
        p.push(part(new THREE.BoxGeometry(0.14, 1.15, 0.14), x, dy + 0.55, z, 0, 0, 0, WOOD_D));
      }
    }
    // Viewing platforms, picnic baskets and string-light bulbs.
    for (const t of PLATFORMS) {
      spine(t, this.pt);
      p.push(part(new THREE.BoxGeometry(6.4, 0.2, 6.4), this.pt.x, dy + 0.1, this.pt.z, 0, YAW, 0, 0x8a5f36));
      for (const [ox, oz] of [[-2.8, -2.8], [2.8, -2.8], [-2.8, 2.8], [2.8, 2.8]] as const) {
        const x = this.pt.x + PX * ox + PZ * oz, z = this.pt.z + PZ * ox - PX * oz;
        p.push(part(new THREE.CylinderGeometry(0.14, 0.18, dy - gy, 7), x, (dy + gy) / 2, z, 0, 0, 0, WOOD_D));
      }
      p.push(part(new THREE.BoxGeometry(0.7, 0.4, 0.45), this.pt.x + 1.6, dy + 0.4, this.pt.z, 0, YAW, 0, 0xc23b3b));
      for (let i = 0; i < 6; i++) {
        const a = (i / 6) * Math.PI * 2;
        p.push(part(new THREE.SphereGeometry(0.14, 8, 6), this.pt.x + Math.cos(a) * 3.1, dy + 1.2, this.pt.z + Math.sin(a) * 3.1, 0, 0, 0, 0xffd9a0));
      }
    }
    // Zipline start tower + landing pad + base gate hut + stair.
    spine(1, this.pt);
    p.push(part(new THREE.BoxGeometry(6.4, 0.2, 6.4), this.pt.x, dy + 0.1, this.pt.z, 0, YAW, 0, 0x8a5f36));
    for (const [ox, oz] of [[-2.8, -2.8], [2.8, -2.8], [-2.8, 2.8], [2.8, 2.8]] as const) {
      p.push(part(new THREE.CylinderGeometry(0.14, 0.18, dy - gy, 7), this.pt.x + ox, (dy + gy) / 2, this.pt.z + oz, 0, 0, 0, WOOD_D));
    }
    p.push(part(new THREE.BoxGeometry(1.2, 1.1, 0.9), this.pt.x + PX * 1.5, dy + 0.75, this.pt.z + PZ * 1.5, 0, YAW, 0, 0xe8e0cc)); // operator cabin
    p.push(part(new THREE.BoxGeometry(5, 0.15, 5), LAND.x, gy + 0.1, LAND.z, 0, 0, 0, 0xb8b0a0)); // landing pad
    spine(0, this.pt);
    p.push(part(new THREE.BoxGeometry(3, 2.6, 2.4), this.pt.x, gy + 1.3, this.pt.z, 0, YAW, 0, WOOD_D)); // gate hut
    p.push(part(new THREE.BoxGeometry(3.4, 0.25, 2.8), this.pt.x, gy + 2.75, this.pt.z, 0, YAW, 0, 0xc23b3b));
    p.push(part(new THREE.BoxGeometry(2.4, 0.1, 1.2), this.pt.x - PX * 1.4, gy + 2.5, this.pt.z - PZ * 1.4, 0, YAW, 0, 0xffe9b0)); // sign
    // Stair from ground to deck at the base (visual; E climbs).
    for (let i = 0; i < 8; i++) {
      const f = i / 7, x = this.pt.x - PX * (3 + f * 4), z = this.pt.z - PZ * (3 + f * 4);
      p.push(part(new THREE.BoxGeometry(2.4, 0.18, 1.1), x, gy + 0.2 + f * (dy - gy - 0.4), z, 0, YAW, 0, WOOD));
    }
    const mesh = new THREE.Mesh(mergeGeometries(p, false)!, mats.std({ vertexColors: true, roughness: 0.9, side: THREE.DoubleSide }));
    mesh.name = 'canopy-kit'; this.group.add(mesh);
    // Rope rails: two lines per side (top + mid) following the spine.
    const pts: number[] = [];
    for (const s of [-1, 1]) for (const h of [1.05, 0.55]) {
      let prev: { x: number; z: number } | null = null;
      for (let d = 0; d <= LEN; d += 5) {
        const t = Math.min(1, d / LEN); spine(t, this.pt);
        const cur = { x: this.pt.x + PX * s * 1.55, z: this.pt.z + PZ * s * 1.55 };
        if (prev) pts.push(prev.x, dy + h, prev.z, cur.x, dy + h, cur.z);
        prev = cur;
      }
    }
    const lg = new THREE.BufferGeometry();
    lg.setAttribute('position', new THREE.BufferAttribute(new Float32Array(pts), 3));
    this.group.add(new THREE.LineSegments(lg, new THREE.LineBasicMaterial({ color: 0xd8c9a0 })));
    // Zipline cable: straight with a shallow sag between tower and pad.
    const cp: number[] = [];
    for (let i = 0; i < 16; i++) {
      const a = i / 16, b = (i + 1) / 16;
      cp.push(...this.cablePoint(a), ...this.cablePoint(b));
    }
    const cg = new THREE.BufferGeometry();
    cg.setAttribute('position', new THREE.BufferAttribute(new Float32Array(cp), 3));
    this.group.add(new THREE.Line(cg, new THREE.LineBasicMaterial({ color: 0x222222 })));
  }

  private cablePoint(t: number, out?: { x: number; y: number; z: number }): number[] {
    spine(1, this.pt);
    const x = this.pt.x + (LAND.x - this.pt.x) * t;
    const z = this.pt.z + (LAND.z - this.pt.z) * t;
    const y = this.deckY + 1.2 + (this.gy + 3 - (this.deckY + 1.2)) * t - Math.sin(t * Math.PI) * 3.5;
    if (out) { out.x = x; out.y = y; out.z = z; return []; }
    return [x, y, z];
  }

  private treeGeometry(): THREE.BufferGeometry {
    const p: THREE.BufferGeometry[] = [];
    p.push(part(new THREE.CylinderGeometry(0.35, 0.5, 6, 7), 0, 3, 0, 0, 0, 0, TRUNK));
    p.push(part(new THREE.SphereGeometry(3.4, 10, 8), 0, 8.5, 0, 0, 0, 0, LEAF));
    p.push(part(new THREE.SphereGeometry(2.4, 9, 7), 1.8, 7.2, 1.2, 0, 0, 0, LEAF2));
    p.push(part(new THREE.SphereGeometry(2.2, 9, 7), -1.8, 7.4, -1.4, 0, 0, 0, LEAF2));
    return mergeGeometries(p, false)!;
  }

  private buildTrees() {
    const spots: [number, number][] = [[1010, -538], [1028, -512], [1044, -506], [1062, -496], [1080, -492], [1092, -488], [1034, -478], [1076, -446]];
    this.trees = new THREE.InstancedMesh(this.treeGeometry(), mats.std({ vertexColors: true, roughness: 0.95 }), spots.length);
    this.trees.name = 'canopy-trees'; this.trees.frustumCulled = false;
    spots.forEach(([x, z], i) => {
      let gyHere = this.gy; try { const h = this.game.city.heightAt(x, z); if (Number.isFinite(h)) gyHere = h; } catch { /* keep */ }
      const s = 0.9 + (i % 3) * 0.22;
      this.euler.set(0, i * 1.3, 0); this.quat.setFromEuler(this.euler);
      this.pos.set(x, gyHere, z); this.scl.set(s, s, s);
      this.mat.compose(this.pos, this.quat, this.scl); this.trees.setMatrixAt(i, this.mat);
    });
    this.group.add(this.trees);
  }

  private buildRings() {
    // shared glowing hoops (one draw for every checkpoint hoop in the city): radius 1.7
    this.rings = inst.batch('hoopEmber', RING_T.length, { owner: this.group, base: new THREE.Matrix4().makeScale(1.7, 1.7, 1.7) });
    this.rings.name = 'canopy-rings';
    this.rings.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.refreshRings();
  }

  private refreshRings() {
    const p = { x: 0, y: 0, z: 0 };
    for (let i = 0; i < RING_T.length; i++) {
      this.cablePoint(RING_T[i], p);
      // Ring faces along the cable: rotate local +z onto the cable direction.
      const a = { x: 0, y: 0, z: 0 }, b = { x: 0, y: 0, z: 0 };
      this.cablePoint(Math.max(0, RING_T[i] - 0.01), a); this.cablePoint(Math.min(1, RING_T[i] + 0.01), b);
      this.euler.set(0, Math.atan2(b.x - a.x, b.z - a.z), 0); this.quat.setFromEuler(this.euler);
      this.pos.set(p.x + PX * RING_OFF[i], p.y - 1.1, p.z + PZ * RING_OFF[i]);
      const done = this.mode === 'zip' && i < this.zipHit ? 0.5 : 1;
      this.scl.set(done, done, done); this.mat.compose(this.pos, this.quat, this.scl);
      this.rings.setMatrixAt(i, this.mat);
      this.tmp.setHex(i < this.ringsHit ? 0x2fa84f : 0xffb400); this.rings.setColorAt(i, this.tmp);
    }
    this.rings.instanceMatrix.needsUpdate = true;
    if (this.rings.instanceColor) this.rings.instanceColor.needsUpdate = true;
  }

  private buildRider() {
    const p: THREE.BufferGeometry[] = [];
    p.push(part(new THREE.BoxGeometry(0.45, 0.6, 0.28), 0, -0.9, 0, 0, 0, 0, 0xe23b2e));
    p.push(part(new THREE.SphereGeometry(0.16, 10, 8), 0, -0.45, 0, 0, 0, 0, 0xc98f6b));
    this.rider = new THREE.Mesh(mergeGeometries(p, false)!, mats.std({ vertexColors: true, roughness: 0.7 }));
    this.rider.visible = false; this.group.add(this.rider);
  }

  private setHint(text: string) {
    if (text === this.lastHint) return;
    this.lastHint = text; this.hint.textContent = text; this.hint.style.opacity = text ? '1' : '0';
  }
  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= OPEN && h < CLOSE; }
  private groundY(x: number, z: number): number { try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* flat */ } return this.gy; }

  private enterDeck() {
    const p = this.game.player;
    spine(0.03, this.pt);
    this.mode = 'deck'; this.px = this.pt.x; this.pz = this.pt.z; this.yaw = YAW;
    p.frozen = true; p.velocity.set(0, 0, 0);
    p.teleport(new THREE.Vector3(this.px, this.deckY + 0.2, this.pz)); p.facing = this.yaw;
    this.game.bus.emit('toast', { big: 'CANOPY TRAIL', small: 'W walk · A/D turn · E at a platform: picnic · E at the end: zipline · walk off to drop' });
  }

  private leaveDeck(fell: boolean) {
    const p = this.game.player;
    this.mode = 'idle'; this.rider.visible = false; this.hud.style.opacity = '0';
    p.frozen = false; p.velocity.set(0, 0, 0);
    const gyHere = this.groundY(this.px, this.pz);
    p.teleport(new THREE.Vector3(this.px, gyHere + 0.2, this.pz)); p.facing = this.yaw;
    if (fell) this.game.bus.emit('toast', { big: 'DOWN YOU GO', small: 'The canopy trail keeps its secrets' });
  }

  private startZip() {
    const p = this.game.player;
    if (p.cash < 10) { this.game.bus.emit('toast', { big: 'ZIPLINE', small: 'Needs 10 dollars' }); return; }
    this.game.bus.emit('cash', { amount: -10, reason: 'Zipline ride' });
    this.mode = 'zip'; this.zipS = 0; this.zipLat = 0; this.zipHit = 0; this.ringsHit = 0;
    this.rider.visible = true; this.refreshRings();
    p.frozen = true; p.velocity.set(0, 0, 0);
    this.game.bus.emit('toast', { big: 'ZIPLINE!', small: 'A/D steer · hold E to brake · thread all 4 rings' });
  }

  private endZip(pay: number, msg: string) {
    const p = this.game.player;
    this.mode = 'idle'; this.rider.visible = false; this.hud.style.opacity = '0'; this.setHint('');
    p.frozen = false; p.velocity.set(0, 0, 0);
    const gyHere = this.groundY(LAND.x, LAND.z);
    p.teleport(new THREE.Vector3(LAND.x, gyHere + 0.2, LAND.z)); p.facing = Math.PI;
    if (pay > 0) this.game.bus.emit('cash', { amount: pay, reason: 'Zipline rings' });
    this.game.bus.emit('toast', { big: pay > 0 ? 'ZIPLINE LANDING!' : 'ZIPLINE OVER', small: msg + (pay > 0 ? ` +${pay} dollars` : '') });
  }

  private updateDeck(dt: number) {
    const g = this.game, inp = g.input, p = g.player;
    if (p.vehicle || p.health <= 0 || g.dead) { this.leaveDeck(false); return; }
    this.picnicCd = Math.max(0, this.picnicCd - dt);
    const want = inp.down('KeyW') ? 5 : inp.down('KeyS') ? -2.5 : 0;
    this.yaw += inp.axis('KeyA', 'KeyD') * 2.2 * dt * (want < 0 ? -1 : 1);
    this.px += Math.sin(this.yaw) * want * dt;
    this.pz += Math.cos(this.yaw) * want * dt;
    // Project onto the spine: off the edge (or past an end) means a fall.
    const t = THREE.MathUtils.clamp(((this.px - X0) * DX + (this.pz - Z0) * DZ) / (LEN * LEN), 0, 1);
    spine(t, this.pt);
    const perp = Math.hypot(this.px - this.pt.x, this.pz - this.pt.z);
    const pastEnd = ((this.px - X0) * DX + (this.pz - Z0) * DZ) / (LEN * LEN) < 0 || ((this.px - X0) * DX + (this.pz - Z0) * DZ) / (LEN * LEN) > 1;
    if (perp > 2.4 || pastEnd) { this.leaveDeck(true); return; }
    // Snap back onto the deck line so the walk reads as a boardwalk.
    this.px = this.pt.x + (this.px - this.pt.x) * (2.4 / Math.max(2.4, perp));
    this.pz = this.pt.z + (this.pz - this.pt.z) * (2.4 / Math.max(2.4, perp));
    if (inp.pressed('KeyE')) {
      const nearPlat = PLATFORMS.some((pt) => Math.abs(t - pt) < 0.05);
      if (nearPlat && this.picnicCd <= 0) {
        this.picnicCd = 30; p.health = Math.min(100, p.health + 20);
        g.bus.emit('toast', { big: 'PICNIC BASKET', small: '5 dollars, treetop view, +20 HP' });
      } else if (t > 0.94) this.startZip();
      else this.leaveDeck(false);
    }
    p.teleport(new THREE.Vector3(this.px, this.deckY + 0.2, this.pz)); p.facing = this.yaw;
    this.hudT -= dt;
    if (this.hudT <= 0) {
      this.hudT = 0.1;
      const line = `CANOPY TRAIL · ${Math.round(t * 100)}% ALONG${nearCheck(t) ? ' · E picnic' : t > 0.94 ? ' · E zipline' : ' · E step down'}`;
      if (line !== this.lastHud) { this.lastHud = line; this.hud.textContent = line; }
    }
    this.hud.style.opacity = '1';
  }

  private updateZip(dt: number) {
    const g = this.game, inp = g.input, p = g.player;
    if (p.vehicle || p.health <= 0 || g.dead) { this.endZip(0, 'Ride over'); return; }
    const speed = inp.down('KeyE') ? 6.5 : 14;
    this.zipS += (speed * dt) / 122;
    this.zipLat = THREE.MathUtils.clamp(this.zipLat + inp.axis('KeyA', 'KeyD') * 3.2 * dt, -3.4, 3.4);
    const cp = { x: 0, y: 0, z: 0 }; this.cablePoint(this.zipS, cp);
    // Rings are hit by passing their cable t within their lateral offset.
    for (let i = this.zipHit; i < RING_T.length; i++) {
      if (this.zipS >= RING_T[i]) {
        if (Math.abs(this.zipLat - RING_OFF[i]) < 1.7) { this.ringsHit++; g.bus.emit('toast', { big: `RING ${this.ringsHit}/4`, small: 'Clean through!' }); }
        else g.bus.emit('toast', { big: 'RING MISSED', small: 'Steer with A/D' });
        this.zipHit = i + 1; this.refreshRings();
      }
    }
    if (Math.abs(this.zipLat) > 3.2) { this.endZip(0, 'You clipped a tree — ride over'); return; }
    if (this.zipS >= 1) { this.endZip(100 + this.ringsHit * 37.5, `${this.ringsHit}/4 rings`); return; }
    this.rider.position.set(cp.x + PX * this.zipLat, cp.y - 0.25, cp.z + PZ * this.zipLat);
    p.teleport(new THREE.Vector3(cp.x + PX * this.zipLat, cp.y - 0.25, cp.z + PZ * this.zipLat));
    this.hudT -= dt;
    if (this.hudT <= 0) {
      this.hudT = 0.1;
      const line = `ZIPLINE · ${Math.round(this.zipS * 100)}% · RINGS ${this.ringsHit}/4${inp.down('KeyE') ? ' · BRAKING' : ' · A/D steer'}`;
      if (line !== this.lastHud) { this.lastHud = line; this.hud.textContent = line; }
    }
    this.hud.style.opacity = '1';
  }

  update(dt: number) {
    if (dt <= 0) return;
    const g = this.game, p = g.player;
    const near = Math.hypot(p.position.x - 1050, p.position.z + 490) <= 600;
    if (this.wasVisible !== near) { this.wasVisible = near; this.group.visible = near; if (!near) this.setHint(''); }
    this.lamp.intensity = g.gfx.night * 60;
    if (this.mode === 'zip') { this.updateZip(dt); return; }
    if (this.mode === 'deck') { this.updateDeck(dt); return; }
    if (!near) return;
    if (!this.announced) { this.announced = true; g.bus.emit('toast', { big: 'CANOPY TRAIL', small: 'Climb at the base gate and ride the zipline' }); }
    g.frameBlips.push({ x: X0, z: Z0, color: '#ffb400', size: 1.4 });
    if (p.vehicle || g.dead || !this.open()) { this.setHint(this.open() ? '' : 'Canopy Trail opens 08:00-19:00'); return; }
    spine(1, this.pt);
    const dGate = Math.hypot(p.position.x - X0, p.position.z - Z0);
    const dZip = Math.hypot(p.position.x - this.pt.x, p.position.z - this.pt.z);
    if (dGate < 4) {
      this.setHint('E — Climb the Canopy Trail');
      if (g.input.pressed('KeyE')) this.enterDeck();
    } else if (dZip < 4 && p.position.y > this.deckY - 3) {
      this.setHint('E — Zipline ride (10 dollars)');
      if (g.input.pressed('KeyE')) this.startZip();
    } else this.setHint('');
  }
}

function nearCheck(t: number): boolean { return PLATFORMS.some((pt) => Math.abs(t - pt) < 0.05); }

/**
 * S407 — Cloud City. Five floating islands over the bay (y 180–220 m), each
 * with a market stall, a windmill, a cloud pool and a landing pad, joined by
 * ziplines. The airship hangs at y 34 from a 30 m lattice mast in the
 * south-west corner of the carnival deck at (238, 684); ride it up from the
 * foot of the mast for 10 dollars, snack at a stall, or work a windmill
 * generation shift. Open 10:00–20:00;
 * lantern strings glow at dusk. One merged island kit, one instanced blade
 * set, one instanced lantern set and one airship mesh. debug() for the test.
 */
import * as THREE from 'three';
import { mats } from '../render/Mats';
import { CloudPuffs } from '../render/CloudPuffs';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { buildCloudIsles } from './CloudIsle';

interface Isle { x: number; y: number; z: number; name: string; }

const ISLES: Isle[] = [
  { x: 180, y: 185, z: 560, name: 'Driftwood' },
  { x: 300, y: 205, z: 640, name: 'Gullrock' },
  { x: 240, y: 220, z: 720, name: 'Skycap' },
  { x: 120, y: 190, z: 660, name: 'Mosslight' },
  { x: 360, y: 215, z: 580, name: 'Cloudmere' },
];
const MAST = { x: 238, z: 684, y: 2, top: 32, shipY: 33 };
const SHIP_Z = MAST.z + 10.6; // the nose (local +z, turned to -z) touches the mast head, the hull hangs over the sea
const RIDE_COST = 10, SNACK_COST = 5, RIDE_TIME = 12, ZIP_TIME = 3;
const OPEN = 10, CLOSE = 20;

function flat(g: THREE.BufferGeometry): THREE.BufferGeometry {
  const n = g.index ? g.toNonIndexed() : g;
  n.deleteAttribute('uv');
  return n;
}
function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.attributes.position.count;
  const c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
function part(p: THREE.BufferGeometry[], g: THREE.BufferGeometry, hex: number, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0) {
  if (rx) g.rotateX(rx); if (ry) g.rotateY(ry); if (rz) g.rotateZ(rz);
  g.translate(x, y, z);
  p.push(tint(flat(g), hex));
}
function beam(p: THREE.BufferGeometry[], x1: number, y1: number, z1: number, x2: number, y2: number, z2: number, r: number, hex: number) {
  const dx = x2 - x1, dy = y2 - y1, dz = z2 - z1, len = Math.hypot(dx, dy, dz) || 1;
  const g = new THREE.CylinderGeometry(r, r, len, 6);
  g.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), new THREE.Vector3(dx / len, dy / len, dz / len)));
  g.translate((x1 + x2) / 2, (y1 + y2) / 2, (z1 + z2) / 2);
  p.push(tint(flat(g), hex));
}

export class CloudCity implements System {
  private root = new THREE.Group();
  private blades!: THREE.InstancedMesh;
  private lanterns!: THREE.InstancedMesh;
  private lanternMat!: THREE.MeshStandardMaterial;
  private airship!: THREE.Mesh;
  private hud: HTMLDivElement;
  private lastHud = '';
  private mode: 'idle' | 'ride' | 'zip' | 'shift' = 'idle';
  private t = 0; // ride / zip clock
  private from = new THREE.Vector3(); private to = new THREE.Vector3();
  private zipTo = 0;
  private hits = 0; private needle = 0; private needleDir = 1; private shiftLeft = 0; private shiftIsland = 0;
  private snackCd = 0; private wasVisible = false;
  private puffs: CloudPuffs;
  private m = new THREE.Matrix4(); private q = new THREE.Quaternion(); private q2 = new THREE.Quaternion();
  private v = new THREE.Vector3(); private s1 = new THREE.Vector3(1, 1, 1);
  readonly position = new THREE.Vector3(MAST.x, MAST.shipY, MAST.z);

  constructor(private game: Game) {
    (game as any).cloudCity = this;
    this.root.name = 'cloud-city';
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'position:fixed;left:50%;bottom:132px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:20px;font-weight:700;letter-spacing:2px;color:#fff;background:rgba(10,12,20,.72);border:2px solid #59d8ff;border-radius:10px;padding:8px 16px;pointer-events:none;opacity:0;z-index:30;text-align:center;white-space:pre';
    (document.getElementById('ui') ?? document.body).appendChild(this.hud);
    this.puffs = new CloudPuffs(this.root, ISLES.length, 407);
    this.buildKit(); buildCloudIsles(this.root, ISLES);
    this.buildBlades();
    this.buildLanterns();
    this.buildAirship();
    this.root.visible = false;
    game.gfx.scene.add(this.root);
  }

  debug() {
    const onIsle = this.islandAt(this.game.player.position) >= 0;
    return { active: this.mode !== 'idle' || onIsle, visible: this.root.visible, islands: ISLES.length, riders: this.mode === 'ride' || this.mode === 'zip' ? 1 : 0, mode: this.mode, hits: this.hits };
  }

  private open() { const t = this.game.gfx.timeOfDay; return t >= OPEN && t < CLOSE; }

  /** Island index under a point (horizontal), -1 when over open sky. */
  private islandAt(p: THREE.Vector3): number {
    for (let i = 0; i < ISLES.length; i++) if (Math.hypot(p.x - ISLES[i].x, p.z - ISLES[i].z) < 20) return i;
    return -1;
  }
  private stallPos(i: number): THREE.Vector3 { return new THREE.Vector3(ISLES[i].x + 8, ISLES[i].y, ISLES[i].z + 6); }
  private millPos(i: number): THREE.Vector3 { return new THREE.Vector3(ISLES[i].x - 9, ISLES[i].y, ISLES[i].z - 4); }
  private zipPos(i: number): THREE.Vector3 { return new THREE.Vector3(ISLES[i].x + 12, ISLES[i].y, ISLES[i].z - 2); }

  private buildKit() {
    const p: THREE.BufferGeometry[] = [];
    const wood = 0x8a6a42, cream = 0xf2e6c8, steel = 0x9aa2ad;
    for (let i = 0; i < ISLES.length; i++) {
      const { x, y, z } = ISLES[i];
      this.puffs.set(i, x, y - 14, z, 15, 0.9); // soft cloud hugging the underside
      // stall: 4 posts, striped roof, counter, goods crates
      const sp = this.stallPos(i);
      for (const [ox, oz] of [[-2.2, -1.2], [2.2, -1.2], [-2.2, 1.2], [2.2, 1.2]] as const)
        part(p, new THREE.BoxGeometry(0.18, 2.6, 0.18), wood, sp.x + ox, y + 1.3, sp.z + oz);
      part(p, new THREE.BoxGeometry(5.6, 0.18, 3.4), i % 2 ? 0xff5a2a : 0x26c6d9, sp.x, y + 2.7, sp.z, 0.12, 0, 0);
      part(p, new THREE.BoxGeometry(4.2, 0.9, 1.1), wood, sp.x, y + 0.45, sp.z);
      part(p, new THREE.BoxGeometry(0.7, 0.7, 0.7), 0xffd23f, sp.x - 1.4, y + 1.3, sp.z);
      part(p, new THREE.BoxGeometry(0.7, 0.7, 0.7), 0xff3b6a, sp.x + 0.2, y + 1.3, sp.z);
      part(p, new THREE.BoxGeometry(0.7, 0.7, 0.7), 0x2fa84f, sp.x + 1.4, y + 1.3, sp.z);
      // windmill: tapered tower, cap, tail
      const mp = this.millPos(i);
      part(p, new THREE.CylinderGeometry(1.3, 1.9, 7, 10), cream, mp.x, y + 3.5, mp.z);
      part(p, new THREE.ConeGeometry(1.7, 1.6, 10), 0xff7a1a, mp.x, y + 7.8, mp.z);
      part(p, new THREE.BoxGeometry(0.18, 0.18, 3), wood, mp.x, y + 5.2, mp.z - 2.4);
      // cloud pool: white rim + bright disc
      part(p, new THREE.CylinderGeometry(3.2, 3.2, 0.35, 16), 0xf7fbff, mp.x + 4, y + 0.2, mp.z + 10);
      part(p, new THREE.CylinderGeometry(2.7, 2.7, 0.4, 16), 0x7fd8ff, mp.x + 4, y + 0.25, mp.z + 10);
      // landing pad: dark disc + gold ring (torus flattened)
      part(p, new THREE.CylinderGeometry(3.4, 3.4, 0.3, 18), 0x39424a, x, y + 0.15, z - 10);
      part(p, new THREE.TorusGeometry(3, 0.16, 6, 24), 0xffd23f, x, y + 0.34, z - 10, -Math.PI / 2, 0, 0);
      // zipline platform + two poles
      const zp = this.zipPos(i);
      part(p, new THREE.BoxGeometry(3, 0.25, 2.4), wood, zp.x, y + 0.6, zp.z);
      part(p, new THREE.BoxGeometry(0.2, 3.2, 0.2), steel, zp.x - 1.2, y + 2.1, zp.z);
      part(p, new THREE.BoxGeometry(0.2, 3.2, 0.2), steel, zp.x + 1.2, y + 2.1, zp.z);
      // ring the next island with a cable
      const nx = ISLES[(i + 1) % ISLES.length];
      beam(p, zp.x, y + 3.6, zp.z, nx.x - 12, nx.y + 3.6, nx.z + 2, 0.05, 0x39424a);
    }
    // Airship mast on the carnival deck: 0.6 m lattice tower, 30 m, y 2 -> 32.
    // Four legs, cross-braced every 5 m, top cap and hanging cables to the
    // airship gondola at y 34; a boarding platform and sign at the foot.
    const { x: mx, z: mz, y: my } = MAST, H = MAST.top - my;
    const half = 0.3;
    for (const sx of [-1, 1]) for (const sz of [-1, 1])
      part(p, new THREE.BoxGeometry(0.14, H, 0.14), steel, mx + sx * half, my + H / 2, mz + sz * half);
    for (let lvl = 0; lvl <= 6; lvl++) {
      const y = my + lvl * 5;
      for (const sz of [-1, 1]) part(p, new THREE.BoxGeometry(0.7, 0.1, 0.1), steel, mx, y, mz + sz * half);
      for (const sx of [-1, 1]) part(p, new THREE.BoxGeometry(0.1, 0.1, 0.7), steel, mx + sx * half, y, mz);
      if (lvl < 6) {
        beam(p, mx - half, y, mz - half, mx + half, y + 5, mz + half, 0.05, 0x6a7684);
        beam(p, mx + half, y, mz - half, mx - half, y + 5, mz + half, 0.05, 0x6a7684);
        beam(p, mx - half, y, mz + half, mx + half, y + 5, mz - half, 0.05, 0x6a7684);
        beam(p, mx + half, y, mz + half, mx - half, y + 5, mz - half, 0.05, 0x6a7684);
      }
    }
    part(p, new THREE.BoxGeometry(1.2, 0.25, 1.2), 0x39424a, mx, MAST.top + 0.12, mz);
    part(p, new THREE.BoxGeometry(0.3, 0.7, 0.3), 0xffd23f, mx, MAST.top + 0.7, mz);
    // Boarding platform, sign board and foot posts at the mast.
    part(p, new THREE.BoxGeometry(4, 0.4, 4), 0x8d8d92, mx, my + 0.2, mz);
    part(p, new THREE.BoxGeometry(0.3, 1.1, 0.3), 0x3a3f4a, mx - 1.7, my + 0.55, mz - 1.7);
    part(p, new THREE.BoxGeometry(0.3, 1.1, 0.3), 0x3a3f4a, mx + 1.7, my + 0.55, mz - 1.7);
    part(p, new THREE.BoxGeometry(2.4, 0.7, 0.15), 0xffd23f, mx, my + 1.5, mz - 2.1);
    part(p, new THREE.BoxGeometry(2.4, 0.7, 0.15), 0x39424a, mx, my + 1.5, mz - 2.2);
    const merged = mergeGeometries(p, false);
    if (merged) {
      const mesh = new THREE.Mesh(merged, mats.std({ vertexColors: true, roughness: 0.85, metalness: 0.2, side: THREE.DoubleSide }));
      mesh.name = 'cloud-city-kit'; mesh.castShadow = false;
      this.root.add(mesh);
    }
  }

  private bladeGeometry(): THREE.BufferGeometry {
    const parts: THREE.BufferGeometry[] = [];
    for (let k = 0; k < 4; k++) {
      const b = new THREE.BoxGeometry(0.14, 6.4, 1.15);
      b.translate(0, 3.4, 0);
      b.rotateX((k * Math.PI) / 2);
      parts.push(tint(flat(b), 0xf2e6c8));
    }
    const hub = new THREE.CylinderGeometry(0.45, 0.45, 0.8, 8);
    hub.rotateZ(Math.PI / 2);
    parts.push(tint(flat(hub), 0xff7a1a));
    return mergeGeometries(parts, false)!;
  }

  private buildBlades() {
    this.blades = new THREE.InstancedMesh(this.bladeGeometry(), mats.std({ vertexColors: true, roughness: 0.6, metalness: 0.3 }), ISLES.length);
    this.blades.name = 'cloud-city-blades';
    this.blades.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.blades.frustumCulled = false;
    this.root.add(this.blades);
    for (let i = 0; i < ISLES.length; i++) this.placeBlade(i, 0);
  }
  private placeBlade(i: number, spin: number) {
    const mp = this.millPos(i);
    const yaw = Math.atan2(ISLES[i].x, ISLES[i].z) + i * 0.7; // faces roughly outward
    this.q.setFromAxisAngle(new THREE.Vector3(0, 1, 0), yaw);
    this.q2.setFromAxisAngle(new THREE.Vector3(1, 0, 0), spin);
    this.q.multiply(this.q2);
    this.m.compose(this.v.set(mp.x, ISLES[i].y + 6.2, mp.z), this.q, this.s1);
    this.blades.setMatrixAt(i, this.m);
  }

  private buildLanterns() {
    const count = ISLES.length * 6;
    this.lanterns = new THREE.InstancedMesh(
      new THREE.SphereGeometry(0.45, 8, 6),
      mats.unique({ color: 0xffd9a0, emissive: 0xffaa33, emissiveIntensity: 0.4, roughness: 0.5 }),
      count);
    this.lanternMat = this.lanterns.material as THREE.MeshStandardMaterial;
    this.lanterns.name = 'cloud-city-lanterns';
    this.lanterns.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.lanterns.frustumCulled = false;
    this.q.identity();
    let idx = 0;
    for (let i = 0; i < ISLES.length; i++) {
      const a = ISLES[i], b = ISLES[(i + 1) % ISLES.length];
      for (let k = 1; k <= 6; k++) {
        const f = k / 7;
        const y = a.y + 8 + (b.y + 8 - (a.y + 8)) * f - Math.sin(f * Math.PI) * 4;
        this.m.compose(this.v.set(a.x + (b.x - a.x) * f, y, a.z + (b.z - a.z) * f), this.q, this.s1);
        this.lanterns.setMatrixAt(idx++, this.m);
      }
    }
    this.root.add(this.lanterns);
  }

  private buildAirship() {
    const p: THREE.BufferGeometry[] = [];
    const hull = new THREE.SphereGeometry(6, 16, 12);
    hull.scale(1, 0.85, 2.4);
    p.push(tint(flat(hull), 0xffd23f));
    const band = new THREE.SphereGeometry(6.1, 16, 12);
    band.scale(1, 0.85, 2.4);
    const bp = band.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < bp.count; i++) { const z = bp.getZ(i); if (Math.abs(z) < 4.5) bp.setXYZ(i, bp.getX(i) * 0.999, bp.getY(i) * 0.999, z); }
    p.push(tint(flat(band), 0xff5a2a));
    part(p, new THREE.BoxGeometry(3.4, 1.4, 5), 0x8a5a2e, 0, -5.2, 1); // gondola
    part(p, new THREE.BoxGeometry(0.4, 3.6, 2.6), 0xff5a2a, 0, 1.2, -13.5); // tail fin
    part(p, new THREE.BoxGeometry(4.6, 0.4, 2.6), 0xff5a2a, 0, 1.2, -13.5); // rudder
    part(p, new THREE.CylinderGeometry(0.5, 0.5, 1.2, 8), 0x39424a, 0, -5.2, 5.5, Math.PI / 2, 0, 0); // prop
    const merged = mergeGeometries(p, false);
    if (merged) {
      this.airship = new THREE.Mesh(merged, mats.std({ vertexColors: true, roughness: 0.55, metalness: 0.3 }));
      this.airship.name = 'cloud-city-airship';
      this.airship.scale.setScalar(0.7); // 20 m long hull, hanging at the mast head
      this.airship.position.set(MAST.x, MAST.shipY, SHIP_Z); this.airship.rotation.y = Math.PI;
      this.root.add(this.airship);
    }
  }

  private setHud(text: string) {
    if (text === this.lastHud) return;
    this.lastHud = text;
    this.hud.textContent = text;
    this.hud.style.opacity = text ? '1' : '0';
  }

  private startRide(toIsland: boolean) {
    const g = this.game;
    if (g.player.cash < RIDE_COST) { g.bus.emit('toast', { big: 'NEED 10 DOLLARS', small: 'The airship ride costs 10 dollars' }); return; }
    g.bus.emit('cash', { amount: -RIDE_COST, reason: 'Cloud City airship' });
    this.mode = 'ride'; this.t = 0;
    if (toIsland) { this.from.set(MAST.x, MAST.shipY, SHIP_Z); this.to.set(ISLES[0].x, ISLES[0].y + 12, ISLES[0].z); }
    else { this.from.set(ISLES[0].x, ISLES[0].y + 12, ISLES[0].z); this.to.set(MAST.x, MAST.shipY, SHIP_Z); }
    g.player.frozen = true; g.player.velocity.set(0, 0, 0);
    g.bus.emit('toast', { big: 'AIRSHIP AWAY!', small: toIsland ? 'Up to Driftwood Island' : 'Back down to the mast' });
  }

  private startZip(from: number) {
    this.mode = 'zip'; this.t = 0; this.zipTo = (from + 1) % ISLES.length;
    this.from.copy(this.zipPos(from)); this.from.y = ISLES[from].y + 1;
    this.to.copy(this.zipPos(this.zipTo)); this.to.y = ISLES[this.zipTo].y + 1;
    this.game.player.frozen = true; this.game.player.velocity.set(0, 0, 0);
    this.game.bus.emit('toast', { big: 'ZIPLINE!', small: `To ${ISLES[this.zipTo].name}` });
  }

  private endRide(toIsland: boolean) {
    const g = this.game;
    g.player.frozen = false; g.player.velocity.set(0, 0, 0);
    if (toIsland) g.player.teleport(new THREE.Vector3(ISLES[0].x, ISLES[0].y, ISLES[0].z));
    else g.player.teleport(new THREE.Vector3(MAST.x, MAST.y, MAST.z));
    this.mode = 'idle'; this.setHud('');
    g.bus.emit('toast', { big: toIsland ? 'WELCOME TO CLOUD CITY' : 'BACK AT THE MAST', small: toIsland ? 'Stalls, windmills and ziplines — all day' : 'That was breezy' });
  }

  private endZip() {
    const g = this.game;
    g.player.frozen = false; g.player.velocity.set(0, 0, 0);
    const d = ISLES[this.zipTo];
    g.player.teleport(new THREE.Vector3(d.x, d.y, d.z));
    this.mode = 'idle'; this.setHud('');
    g.bus.emit('toast', { big: ISLES[this.zipTo].name.toUpperCase(), small: 'Zipline landed clean' });
  }

  private buySnack(i: number) {
    const g = this.game;
    if (this.snackCd > 0) { g.bus.emit('toast', { big: 'SNACKS RESTOCKING', small: 'Give it a moment' }); return; }
    if (g.player.cash < SNACK_COST) { g.bus.emit('toast', { big: 'NEED 5 DOLLARS', small: 'A cloud snack costs 5 dollars' }); return; }
    g.bus.emit('cash', { amount: -SNACK_COST, reason: 'Cloud City snack' });
    g.player.health = Math.min(100, g.player.health + 15);
    this.snackCd = 20;
    g.bus.emit('toast', { big: 'CLOUD SNACK', small: '+15 HP — tastes of ozone and shortcake' });
  }

  private startShift(i: number) {
    if (this.mode !== 'idle') return;
    this.mode = 'shift'; this.shiftIsland = i; this.hits = 0; this.needle = 0; this.needleDir = 1; this.shiftLeft = 300;
    this.game.bus.emit('toast', { big: 'GENERATION SHIFT', small: 'Press E when the marker is in the green — 8 good hits pay' });
  }

  private finishShift(paid: boolean) {
    const g = this.game;
    this.mode = 'idle'; this.setHud('');
    if (paid && this.hits >= 8) {
      const pay = 150 + Math.floor(Math.random() * 151);
      g.bus.emit('cash', { amount: pay, reason: 'Cloud City windmill shift' });
      g.bus.emit('toast', { big: 'SHIFT COMPLETE', small: `+${pay} dollars for ${this.hits} good hits` });
    } else {
      g.bus.emit('toast', { big: 'SHIFT OVER', small: `${this.hits} good hits — needed 8` });
    }
  }

  update(dt: number) {
    if (dt <= 0) return;
    const g = this.game, pp = g.player.position;
    this.snackCd = Math.max(0, this.snackCd - dt);
    // Cull: hidden when low and far from the bay unless a ride is running.
    const horiz = Math.hypot(pp.x - MAST.x, pp.z - MAST.z);
    const busy = this.mode !== 'idle';
    const want = busy || pp.y > 80 || horiz <= 600;
    if (want !== this.wasVisible) { this.wasVisible = want; this.root.visible = want; if (!want) this.setHud(''); }
    if (!want) return;
    this.puffs.update(g.gfx);

    // Dusk/night lantern glow.
    const dusk = Math.max(g.gfx.night, this.open() ? 0 : 0.6);
    this.lanternMat.emissiveIntensity = 0.3 + dusk * 1.6 + Math.sin(g.time * 3) * 0.15 * dusk;
    // Windmill blades spin whenever the city is on screen.
    for (let i = 0; i < ISLES.length; i++) this.placeBlade(i, g.time * (1.2 + (i % 3) * 0.25));
    this.blades.instanceMatrix.needsUpdate = true;
    this.airship.visible = true;
    if (this.mode === 'idle') {
      this.airship.position.set(MAST.x, MAST.shipY + Math.sin(g.time * 0.5) * 0.2, SHIP_Z);
      this.airship.rotation.set(0, Math.PI + Math.sin(g.time * 0.22) * 0.02, Math.sin(g.time * 0.4) * 0.02);
    }

    if (this.mode === 'ride') {
      this.t += dt;
      const f = Math.min(1, this.t / RIDE_TIME), e = f * f * (3 - 2 * f);
      this.v.lerpVectors(this.from, this.to, e);
      this.v.y += Math.sin(f * Math.PI) * 28;
      this.airship.position.copy(this.v);
      this.airship.rotation.y = Math.atan2(this.to.x - this.from.x, this.to.z - this.from.z);
      this.airship.rotation.z = Math.sin(g.time * 1.3) * 0.03;
      g.player.teleport(new THREE.Vector3(this.v.x, this.v.y - 5.2, this.v.z));
      g.player.facing = this.airship.rotation.y;
      this.setHud(`AIRSHIP  ${Math.round(e * 100)}%  ·  ${Math.max(0, Math.round(this.v.y))} m`);
      if (f >= 1) this.endRide(this.to.y > 100);
      return;
    }
    if (this.mode === 'zip') {
      this.t += dt;
      const f = Math.min(1, this.t / ZIP_TIME), e = f * f * (3 - 2 * f);
      this.v.lerpVectors(this.from, this.to, e);
      this.v.y -= Math.sin(f * Math.PI) * 5; // sag along the cable
      g.player.teleport(this.v);
      g.player.facing = Math.atan2(this.to.x - this.from.x, this.to.z - this.from.z);
      this.setHud(`ZIPLINE  ${Math.round(e * 100)}%`);
      if (f >= 1) this.endZip();
      return;
    }
    if (this.mode === 'shift') {
      this.shiftLeft -= dt;
      this.needle += this.needleDir * dt * 1.1;
      if (this.needle > 1) { this.needle = 1; this.needleDir = -1; }
      if (this.needle < 0) { this.needle = 0; this.needleDir = 1; }
      if (g.input.pressed('KeyE')) {
        if (this.needle >= 0.4 && this.needle <= 0.6) {
          this.hits++; g.shake = Math.max(g.shake, 0.05);
          if (this.hits >= 8) { this.finishShift(true); return; }
        }
      }
      this.setHud(`WINDMILL SHIFT  ${this.hits}/8 good  ·  ${Math.max(0, Math.ceil(this.shiftLeft))} s\nMarker in the green (0.4–0.6) — press E`);
      if (this.shiftLeft <= 0) { this.finishShift(false); return; }
      // fall through to island snap so the player stays on the slab
    } else {
      this.setHud('');
    }
    if (g.player.vehicle || g.dead) return;

    // Island ground: snap the player onto the slab instead of falling 200 m.
    const idx = this.islandAt(pp);
    if (idx >= 0 && pp.y > ISLES[idx].y - 8 && pp.y < ISLES[idx].y + 3) {
      g.player.teleport(new THREE.Vector3(pp.x, ISLES[idx].y, pp.z));
    }

    const interact = (g as any).interact as { offer?: (o: any) => void } | undefined;
    if (!interact?.offer) return;
    if (!this.open()) {
      if (Math.hypot(pp.x - MAST.x, pp.z - MAST.z) < 6 && Math.abs(pp.y - MAST.y) < 4)
        interact.offer({ id: 'cloud-city-closed', x: MAST.x, y: MAST.y + 1, z: MAST.z, r: 6, priority: 3, label: 'CLOUD CITY CLOSED (10:00–20:00)', act: () => {} });
      return;
    }
    // Airship ride, offered at the foot of the mast.
    if (idx < 0 && Math.hypot(pp.x - MAST.x, pp.z - MAST.z) < 6 && Math.abs(pp.y - MAST.y) < 4) {
      interact.offer({ id: 'cloud-city-ride', x: MAST.x, y: MAST.y + 1, z: MAST.z, r: 6, priority: 4, label: 'Airship to Cloud City (10 dollars)', act: () => this.startRide(true) });
      return;
    }
    if (idx < 0) return;
    const top = ISLES[idx].y;
    if (Math.abs(pp.y - top) > 4) return;
    const sp = this.stallPos(idx);
    if (Math.hypot(pp.x - sp.x, pp.z - sp.z) < 4) {
      interact.offer({ id: 'cloud-city-snack-' + idx, x: sp.x, y: top + 1, z: sp.z, r: 4, priority: 4, label: 'E — Cloud snack (5 dollars, +15 HP)', act: () => this.buySnack(idx) });
      return;
    }
    const mp = this.millPos(idx);
    if (Math.hypot(pp.x - mp.x, pp.z - mp.z) < 4) {
      interact.offer({ id: 'cloud-city-mill-' + idx, x: mp.x, y: top + 1, z: mp.z, r: 4, priority: 4, label: 'E — Windmill generation shift', act: () => this.startShift(idx) });
      return;
    }
    const zp = this.zipPos(idx);
    if (Math.hypot(pp.x - zp.x, pp.z - zp.z) < 4) {
      interact.offer({ id: 'cloud-city-zip-' + idx, x: zp.x, y: top + 1, z: zp.z, r: 4, priority: 4, label: `E — Zipline to ${ISLES[(idx + 1) % ISLES.length].name}`, act: () => this.startZip(idx) });
      return;
    }
    if (idx === 0 && Math.hypot(pp.x - ISLES[0].x, pp.z - ISLES[0].z) < 5) {
      interact.offer({ id: 'cloud-city-home', x: ISLES[0].x, y: top + 1, z: ISLES[0].z, r: 5, priority: 3, label: 'E — Airship home (10 dollars)', act: () => this.startRide(false) });
    }
  }
}

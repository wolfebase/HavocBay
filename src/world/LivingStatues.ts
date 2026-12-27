/**
 * S233 — The Living Statues of Havoc Bay. Twelve bronze figures in four
 * original poses stand on signed pedestals at the busiest corners. They stay
 * stone-still for 20 s, then thaw for 3 s to walk, wave or dance, with small
 * crowds applauding nearby. Press E beside a frozen statue to tip it 2 dollars:
 * it thaws, poses, and pays 5-15 dollars. One statue is gilded each day and
 * pays 100 dollars once. Sprinting past a thawing statue scares the crowd.
 * Hours 10:00-22:00. Statues: 4 pose meshes (3 instances each), pedestals,
 * lamp glows and crowds are single InstancedMeshes.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { mats } from '../render/Mats';
import { dressPeople, type Crowd } from '../render/PeopleKit';

const SPOTS: [number, number][] = [
  [-41, 0], [164, 0], [-164, 41], [41, 369], [0, -82], [82, -82],
  [-123, 123], [287, 123], [205, -123], [-287, -123], [369, -41], [262, 640],
];
const NAMES = ['FISHERMAN', 'DANCER', 'SAILOR', 'LOOKOUT'];
const CROWD_AT = [0, 3, 6, 9];
const OPEN = 10, CLOSE = 22, MAX_DIST = 600;
const FROZEN_S = 20, THAW_S = 3, TIP_COST = 2;

function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count, c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
const flat = (g: THREE.BufferGeometry) => { const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n; };
function box(parts: THREE.BufferGeometry[], w: number, h: number, d: number, x: number, y: number, z: number, hex: number, rx = 0, ry = 0, rz = 0) {
  const g = new THREE.BoxGeometry(w, h, d);
  if (rx) g.rotateX(rx); if (ry) g.rotateY(ry); if (rz) g.rotateZ(rz);
  g.translate(x, y, z); parts.push(tint(flat(g), hex));
}
function cyl(parts: THREE.BufferGeometry[], r1: number, r2: number, h: number, x: number, y: number, z: number, hex: number, seg = 8, rx = 0, rz = 0) {
  const g = new THREE.CylinderGeometry(r1, r2, h, seg);
  if (rx) g.rotateX(rx); if (rz) g.rotateZ(rz);
  g.translate(x, y, z); parts.push(tint(flat(g), hex));
}
function sph(parts: THREE.BufferGeometry[], r: number, x: number, y: number, z: number, hex: number, sx = 1, sy = 1, sz = 1) {
  const g = new THREE.SphereGeometry(r, 10, 8);
  g.scale(sx, sy, sz); g.translate(x, y, z); parts.push(tint(flat(g), hex));
}
/** Pedestal spot on the nearest sidewalk corner (or the pier head itself). */
function pedestalSpot(x: number, z: number): [number, number] {
  if (x === 262 && z === 640) return [262, 642];
  if (x === -41 && z === 0) return [-41, 11.5]; // on the z=0 sidewalk (was 3.5 m off centre: in the lane)
  const rx = Math.round(x / 82) * 82, rz = Math.round(z / 82) * 82;
  // 11.5 m off each road line: the old 3.5 m put every pedestal in a lane
  // (e.g. the (-164,41) corner landed at (-160.5,78.5), on both roads).
  return [rx + (x - rx === 0 ? 11.5 : Math.sign(x - rx) * 11.5), rz + (z - rz === 0 ? 11.5 : Math.sign(z - rz) * 11.5)];
}

function statueGeometry(pose: number): THREE.BufferGeometry {
  const B = 0xd8c9a8, D = 0x9a8a68, K = 0x6e5f42, W = 0xe8ddc0; // bronze shading greys (tinted by instance colour)
  const p: THREE.BufferGeometry[] = [];
  // legs + boots
  if (pose === 1) { // dancer: one leg lifted
    box(p, 0.2, 0.85, 0.2, -0.14, 0.43, 0, D);
    box(p, 0.2, 0.55, 0.2, 0.15, 0.55, 0.08, D, -0.7);
    box(p, 0.22, 0.1, 0.3, -0.14, 0.05, 0.03, K);
  } else {
    const stance = pose === 0 ? 0.2 : 0.13;
    box(p, 0.2, 0.85, 0.2, -stance, 0.43, 0, D);
    box(p, 0.2, 0.85, 0.2, stance, 0.43, 0, D);
    box(p, 0.22, 0.1, 0.3, -stance, 0.05, 0.03, K);
    box(p, 0.22, 0.1, 0.3, stance, 0.05, 0.03, K);
  }
  // torso + head
  box(p, pose === 1 ? 0.52 : 0.56, 0.62, 0.3, 0, 1.17, 0, B);
  box(p, 0.6, 0.12, 0.34, 0, 0.9, 0, K); // belt
  sph(p, 0.16, 0, 1.64, 0, B, 0.9, 1.1, 0.95);
  if (pose === 0) { // fisherman cap + rod
    cyl(p, 0.19, 0.19, 0.09, 0, 1.8, 0, D);
    box(p, 0.3, 0.03, 0.2, 0, 1.74, 0.13, D);
    box(p, 0.09, 0.7, 0.09, 0.4, 1.35, 0.1, D, 0, 0, -0.5); // raised arm
    box(p, 0.09, 0.62, 0.09, -0.36, 1.2, 0, D); // hanging arm
    cyl(p, 0.02, 0.02, 2.4, 0.52, 1.75, 0.12, K, 5, 0, -0.85); // fishing rod
  } else if (pose === 1) { // dancer: arms up in a V
    box(p, 0.09, 0.7, 0.09, -0.42, 1.8, 0, D, 0, 0, 0.5);
    box(p, 0.09, 0.7, 0.09, 0.42, 1.8, 0, D, 0, 0, -0.5);
  } else if (pose === 2) { // sailor: crossed arms + cap
    box(p, 0.09, 0.55, 0.09, -0.35, 1.3, 0.1, D, 0, 0, -0.3);
    box(p, 0.09, 0.55, 0.09, 0.35, 1.3, 0.1, D, 0, 0, 0.3);
    box(p, 0.34, 0.08, 0.3, 0, 1.38, 0.16, B);
    cyl(p, 0.18, 0.18, 0.1, 0, 1.82, 0, W);
    box(p, 0.3, 0.03, 0.22, 0, 1.76, 0.15, W);
  } else { // lookout: binoculars to the face
    box(p, 0.09, 0.6, 0.09, -0.34, 1.45, 0.12, D, -0.5);
    box(p, 0.09, 0.6, 0.09, 0.34, 1.45, 0.12, D, -0.5);
    box(p, 0.22, 0.1, 0.12, 0, 1.62, 0.2, K);
    cyl(p, 0.19, 0.19, 0.08, 0, 1.8, 0, D);
  }
  return mergeGeometries(p, false)!;
}
function pedestalGeometry(): THREE.BufferGeometry {
  const p: THREE.BufferGeometry[] = [];
  box(p, 1.5, 0.22, 1.5, 0, 0.11, 0, 0x8a8a8a);
  box(p, 1.0, 0.86, 1.0, 0, 0.65, 0, 0xb0b0b0);
  box(p, 1.32, 0.18, 1.32, 0, 1.17, 0, 0x9a9a9a);
  cyl(p, 0.05, 0.07, 2.2, -0.62, 1.1, -0.62, 0x555555);
  sph(p, 0.14, -0.62, 2.28, -0.62, 0xffd9a0);
  return mergeGeometries(p, false)!;
}
function crowdGeometry(): THREE.BufferGeometry {
  const p: THREE.BufferGeometry[] = [];
  box(p, 0.24, 0.8, 0.24, -0.13, 0.4, 0, 0x9a9a9a);
  box(p, 0.24, 0.8, 0.24, 0.13, 0.4, 0, 0x9a9a9a);
  box(p, 0.46, 0.55, 0.26, 0, 1.08, 0, 0xffffff);
  sph(p, 0.14, 0, 1.52, 0, 0xe8c9a8, 0.9, 1.1, 0.95);
  box(p, 0.08, 0.55, 0.08, -0.3, 1.55, 0, 0xffffff, 0, 0, 0.35);
  box(p, 0.08, 0.55, 0.08, 0.3, 1.55, 0, 0xffffff, 0, 0, -0.35);
  return mergeGeometries(p, false)!;
}

interface Statue { x: number; z: number; y: number; yaw: number; thaw: number; remain: number; scared: boolean; }

export class LivingStatues implements System {
  private folk: Crowd | null = null; // real people, see docs/COOKBOOK.md R25
  private meshes: THREE.InstancedMesh[] = [];
  private pedestals!: THREE.InstancedMesh;
  private glows!: THREE.InstancedMesh;
  private crowd!: THREE.InstancedMesh;
  private crowdStatue: number[] = [];
  private crowdX: number[] = []; private crowdZ: number[] = []; private crowdY: number[] = []; private crowdYaw: number[] = []; private crowdPhase: number[] = [];
  private statues: Statue[] = [];
  private hint: HTMLDivElement;
  private mat = new THREE.Matrix4(); private quat = new THREE.Quaternion();
  private euler = new THREE.Euler(); private pos = new THREE.Vector3(); private scl = new THREE.Vector3(1, 1, 1);
  private tmp = new THREE.Color();
  private wasActive = false; private announced = false;
  private tips = 0; private thawedCount = 0;
  private day = 0; private prevTod = 0; private gilded = 0; private gildedTipped = false;
  readonly position = new THREE.Vector3();

  constructor(private game: Game) {
    (game as any).statues = this;
    this.prevTod = game.gfx.timeOfDay; this.gilded = (this.day * 5 + 2) % 12;
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffe9c8;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);

    const rng = mulberry32(233);
    for (let i = 0; i < SPOTS.length; i++) {
      const [sx, sz] = pedestalSpot(SPOTS[i][0], SPOTS[i][1]);
      this.statues.push({ x: sx, z: sz, y: this.ground(sx, sz), yaw: rng() * Math.PI * 2, thaw: rng() < 0.5 ? 0 : 1, remain: 4 + rng() * 16, scared: false });
    }
    const bronze = [0x9a7a3d, 0x8a6a34, 0x7a5c2e, 0xa8843f];
    for (let pose = 0; pose < 4; pose++) {
      const m = new THREE.InstancedMesh(statueGeometry(pose), mats.std({ vertexColors: true, roughness: 0.45, metalness: 0.85 }), 3);
      m.name = `living-statue-${NAMES[pose]}`; m.frustumCulled = false; m.visible = false;
      m.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      for (let k = 0; k < 3; k++) {
        const i = pose + k * 4;
        this.tmp.setHex(i === this.gilded ? 0xffc933 : bronze[i % bronze.length]);
        m.setColorAt(k, this.tmp);
      }
      if (m.instanceColor) m.instanceColor.needsUpdate = true;
      this.meshes.push(m); game.gfx.scene.add(m);
    }
    this.pedestals = new THREE.InstancedMesh(pedestalGeometry(), mats.std({ vertexColors: true, roughness: 0.9 }), SPOTS.length);
    this.pedestals.name = 'statue-pedestals'; this.pedestals.frustumCulled = false; this.pedestals.visible = false;
    for (let i = 0; i < SPOTS.length; i++) {
      const s = this.statues[i];
      this.euler.set(0, s.yaw, 0); this.quat.setFromEuler(this.euler);
      this.mat.compose(this.pos.set(s.x, s.y, s.z), this.quat, this.scl); this.pedestals.setMatrixAt(i, this.mat);
    }
    game.gfx.scene.add(this.pedestals);
    const glowMat = mats.uniqueBasic({ color: 0xffd9a0, transparent: true, opacity: 0, depthWrite: false });
    this.glows = new THREE.InstancedMesh(new THREE.SphereGeometry(0.22, 8, 6), glowMat, SPOTS.length);
    this.glows.name = 'statue-lamp-glows'; this.glows.frustumCulled = false; this.glows.visible = false;
    for (let i = 0; i < SPOTS.length; i++) {
      const s = this.statues[i];
      this.mat.compose(this.pos.set(s.x + Math.sin(s.yaw) * -0.62 + Math.cos(s.yaw) * -0.62, s.y + 2.28, s.z + Math.cos(s.yaw) * -0.62 - Math.sin(s.yaw) * -0.62), this.quat.identity(), this.scl);
      this.glows.setMatrixAt(i, this.mat);
    }
    game.gfx.scene.add(this.glows);
    // crowds: 14 onlookers around 4 pedestals
    this.crowd = new THREE.InstancedMesh(crowdGeometry(), mats.std({ vertexColors: true, roughness: 0.9 }), 14);
    this.crowd.name = 'statue-crowds'; this.crowd.frustumCulled = false; this.crowd.visible = false;
    this.crowd.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    const clothes = [0xc23b3b, 0x3b6bc2, 0x3bc270, 0xe8b93b, 0x8a5fc2, 0xe86aa8];
    let ci = 0;
    for (const si of CROWD_AT) {
      const s = this.statues[si], n = 3 + (si % 2);
      for (let k = 0; k < n && ci < 14; k++) {
        const a = (k / n) * Math.PI * 2 + 0.4, r = 1.9 + (k % 2) * 0.4; // stays >9 m off the road from an 11.5 m pedestal
        const cx = s.x + Math.cos(a) * r, cz = s.z + Math.sin(a) * r;
        this.crowdStatue.push(si); this.crowdX.push(cx); this.crowdZ.push(cz); this.crowdY.push(this.ground(cx, cz));
        this.crowdYaw.push(Math.atan2(s.x - cx, s.z - cz)); this.crowdPhase.push(rng() * Math.PI * 2);
        this.tmp.setHex(clothes[ci % clothes.length]); this.crowd.setColorAt(ci, this.tmp); ci++;
      }
    }
    if (this.crowd.instanceColor) this.crowd.instanceColor.needsUpdate = true;
    game.gfx.scene.add(this.crowd);
    this.folk = dressPeople(this.crowd, 'casual', { owner: this.crowd, act: (i) => (i % 3 ? 'stand' : 'clap') });
  }

  debug() {
    return { active: this.wasActive, visible: this.pedestals.visible, statues: this.statues.length, thawed: this.thawedCount, tips: this.tips, gilded: this.gilded, tod: +this.game.gfx.timeOfDay.toFixed(2) };
  }
  private ground(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* flat fallback */ }
    return 0.18;
  }
  private place(mesh: THREE.InstancedMesh, idx: number, x: number, y: number, z: number, yaw: number, pitch = 0, roll = 0) {
    this.euler.set(pitch, yaw, roll, 'YXZ'); this.quat.setFromEuler(this.euler);
    this.mat.compose(this.pos.set(x, y, z), this.quat, this.scl); mesh.setMatrixAt(idx, this.mat);
  }
  private recolorGilded() {
    for (let i = 0; i < 12; i++) {
      const m = this.meshes[i % 4], k = Math.floor(i / 4);
      this.tmp.setHex(i === this.gilded ? 0xffc933 : [0x9a7a3d, 0x8a6a34, 0x7a5c2e, 0xa8843f][i % 4]);
      m.setColorAt(k, this.tmp);
    }
    for (const m of this.meshes) if (m.instanceColor) m.instanceColor.needsUpdate = true;
  }
  private tipStatue(i: number) {
    const s = this.statues[i];
    if (this.game.player.cash < TIP_COST) { this.game.bus.emit('toast', { big: 'TIP STASH', small: `Tipping costs ${TIP_COST} dollars` }); return; }
    this.game.bus.emit('cash', { amount: -TIP_COST, reason: 'statue tip' });
    const isGold = i === this.gilded && !this.gildedTipped;
    const reward = isGold ? 100 : 5 + Math.floor(Math.random() * 11);
    if (isGold) this.gildedTipped = true;
    this.game.bus.emit('cash', { amount: reward, reason: isGold ? 'gilded statue tip' : 'statue tip' });
    this.game.bus.emit('toast', { big: isGold ? 'GILDED STATUE!' : `THE ${NAMES[i % 4]} THAWS`, small: isGold ? 'Once a day, one statue glows gold. +100 dollars' : `It poses for the crowd. +${reward} dollars` });
    s.thaw = 1; s.remain = 4; s.scared = false; this.tips++;
  }
  update(dt: number) {
    if (dt <= 0) return;
    const tod = this.game.gfx.timeOfDay, t = this.game.time, p = this.game.player.position;
    if (tod < this.prevTod - 12) { this.day++; this.gilded = (this.day * 5 + 2) % 12; this.gildedTipped = false; this.recolorGilded(); }
    this.prevTod = tod;
    if (tod < OPEN || tod >= CLOSE) {
      if (this.wasActive) { this.wasActive = false; this.hint.style.opacity = '0'; }
      for (const m of this.meshes) m.visible = false;
      this.pedestals.visible = false; this.glows.visible = false; this.crowd.visible = false;
      return;
    }
    let nearAny = false;
    for (const s of this.statues) if (Math.hypot(p.x - s.x, p.z - s.z) <= MAX_DIST) { nearAny = true; break; }
    if (!nearAny) {
      if (this.wasActive) { this.wasActive = false; this.hint.style.opacity = '0'; }
      for (const m of this.meshes) m.visible = false;
      this.pedestals.visible = false; this.glows.visible = false; this.crowd.visible = false;
      return;
    }
    if (!this.wasActive) {
      this.wasActive = true;
      if (!this.announced) { this.announced = true; this.game.bus.emit('toast', { big: 'LIVING STATUES', small: 'Stone-still most of the time. Tip a frozen one for 2 dollars' }); }
    }
    for (const m of this.meshes) m.visible = true;
    this.pedestals.visible = true;
    const nightF = this.game.gfx.night;
    this.glows.visible = nightF > 0.05;
    (this.glows.material as THREE.MeshBasicMaterial).opacity = nightF * 0.75;
    if (this.glows.visible) this.glows.instanceMatrix.needsUpdate = true;
    // statue cycles + thaw animation
    this.thawedCount = 0;
    for (let i = 0; i < this.statues.length; i++) {
      const s = this.statues[i];
      s.remain -= dt;
      if (s.remain <= 0) { s.thaw = s.thaw ? 0 : 1; s.remain = s.thaw ? THAW_S : FROZEN_S; s.scared = false; }
      if (s.thaw) {
        this.thawedCount++;
        const dur = s.remain >= 3.5 ? 4 : THAW_S, prog = 1 - s.remain / dur;
        let yaw = s.yaw, y = s.y + 1.26, ox = 0, oz = 0;
        if (i % 4 === 1) { yaw += prog * Math.PI * 2; y += Math.abs(Math.sin(t * 9 + i)) * 0.1; }
        else if (i % 4 === 0) { ox = Math.sin(s.yaw) * Math.sin(prog * Math.PI) * 0.45; oz = Math.cos(s.yaw) * Math.sin(prog * Math.PI) * 0.45; y += Math.abs(Math.sin(t * 8 + i)) * 0.06; }
        else { yaw += Math.sin(t * 3.5 + i) * 0.45; y += Math.abs(Math.sin(t * 6 + i)) * 0.05; }
        this.place(this.meshes[i % 4], Math.floor(i / 4), s.x + ox, y, s.z + oz, yaw);
        // sprinting past a thawing statue startles the crowd
        if (!s.scared && !this.game.player.vehicle && this.game.player.moveSpeed > 5.5 && Math.hypot(p.x - s.x, p.z - s.z) < 6) {
          s.scared = true; s.thaw = 0; s.remain = FROZEN_S;
          this.game.shake = Math.max(this.game.shake, 1.0);
          this.game.bus.emit('ghost', { kind: 'scared', position: { x: s.x, y: s.y + 1.3, z: s.z }, stop: i });
          this.game.bus.emit('toast', { big: 'STARTLED!', small: 'You sprinted past a thawing statue. The crowd gasps' });
        }
      } else this.place(this.meshes[i % 4], Math.floor(i / 4), s.x, s.y + 1.26, s.z, s.yaw);
    }
    for (const m of this.meshes) m.instanceMatrix.needsUpdate = true;
    // crowds applaud, more energetically while their statue is thawed
    this.crowd.visible = true;
    for (let c = 0; c < this.crowdStatue.length; c++) {
      const s = this.statues[this.crowdStatue[c]];
      if (Math.hypot(p.x - s.x, p.z - s.z) > MAX_DIST) { this.place(this.crowd, c, this.crowdX[c], -50, this.crowdZ[c], 0); continue; }
      const excite = s.thaw ? 1 : 0.25;
      const bob = Math.abs(Math.sin(t * (6 * excite + 1) + this.crowdPhase[c])) * 0.1 * excite;
      this.place(this.crowd, c, this.crowdX[c], this.crowdY[c] + bob, this.crowdZ[c], this.crowdYaw[c] + Math.sin(t * 0.8 + this.crowdPhase[c]) * 0.15 * excite);
    }
    this.crowd.instanceMatrix.needsUpdate = true;
    if (!this.gildedTipped) {
      const g = this.statues[this.gilded];
      if (Math.hypot(p.x - g.x, p.z - g.z) < 400) this.game.frameBlips.push({ x: g.x, z: g.z, color: '#ffd23f', size: 2 });
    }
    // E: tip the nearest frozen statue
    let nearest = -1, nd = 3;
    if (!this.game.player.vehicle) for (let i = 0; i < this.statues.length; i++) {
      const d = Math.hypot(p.x - this.statues[i].x, p.z - this.statues[i].z);
      if (!this.statues[i].thaw && d < nd) { nd = d; nearest = i; }
    }
    const action = nearest >= 0
      ? `E — Tip the ${NAMES[nearest % 4]} · ${TIP_COST} dollars${nearest === this.gilded && !this.gildedTipped ? ' · GILDED: +100' : ''}`
      : '';
    this.hint.textContent = action; this.hint.style.opacity = action ? '1' : '0';
    if (nearest >= 0 && this.game.input.pressed('KeyE')) this.tipStatue(nearest);
  }
}

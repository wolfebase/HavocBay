/**
 * S293 — The living rain gardens. 8 shallow bioswale basins on block centres
 * with permeable pavers, native plantings, rain chains, frog ponds and litter
 * bins. Basin water level follows globalUniforms.uWet, 48 instanced frogs
 * hop and chorus in the ponds, and during heavy rain a toad (one frog slot,
 * fattened and browned) wanders toward the canal at z=-287.
 * DO: press E at a littered bin (+20 dollars, litter returns after 3 min),
 * press E at a planting hole (5 dollars, seed grows over 2 real minutes),
 * hold E for 3 s beside the toad to guide it home (+80 dollars).
 * One merged static mesh + one water InstancedMesh + one frog InstancedMesh
 * + one seedling InstancedMesh. The procedural frogs are the only frogs.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { mats } from '../render/Mats';
import { globalUniforms } from '../render/Gfx';

const CANDIDATES: [number, number][] = [
  [-41, -41], [41, -41], [-123, 41], [123, -123],
  [-205, 287], [287, 123], [41, 287], [-369, -41],
];
const MAX_DIST = 600;
const N_FROGS = 48; // 6 per garden
const PER_GARDEN = 6;
const BIN_PAY = 20, SEED_COST = 5, SEED_SECS = 120, LITTER_SECS = 180;
const TOAD_PAY = 80, TOAD_HOLD = 3, TOAD_COOLDOWN = 90;
const CANAL_Z = -287;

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
function push(parts: THREE.BufferGeometry[], g: THREE.BufferGeometry, hex: number) { parts.push(tint(flat(g), hex)); }
function box(parts: THREE.BufferGeometry[], x: number, y: number, z: number, sx: number, sy: number, sz: number, hex: number, ry = 0) {
  const g = new THREE.BoxGeometry(sx, sy, sz); if (ry) g.rotateY(ry); g.translate(x, y, z); push(parts, g, hex);
}
function cyl(parts: THREE.BufferGeometry[], x: number, y: number, z: number, r: number, h: number, hex: number, seg = 8) {
  const g = new THREE.CylinderGeometry(r, r, h, seg); g.translate(x, y, z); push(parts, g, hex);
}
function ball(parts: THREE.BufferGeometry[], x: number, y: number, z: number, r: number, hex: number, sx = 1, sy = 1, sz = 1) {
  const g = new THREE.SphereGeometry(r, 10, 8); g.scale(sx, sy, sz); g.translate(x, y, z); push(parts, g, hex);
}
function cone(parts: THREE.BufferGeometry[], x: number, y: number, z: number, r: number, h: number, hex: number, tilt = 0) {
  const g = new THREE.ConeGeometry(r, h, 7); if (tilt) g.rotateZ(tilt); g.translate(x, y, z); push(parts, g, hex);
}

function frogGeometry(): THREE.BufferGeometry {
  const p: THREE.BufferGeometry[] = [];
  ball(p, 0, 0.12, 0, 0.22, 0xffffff, 1.15, 0.7, 1.35); // body
  ball(p, 0, 0.26, 0.22, 0.15, 0xf2f2ea, 1.1, 0.8, 1); // head
  for (const s of [-1, 1]) {
    ball(p, s * 0.09, 0.4, 0.26, 0.05, 0xf2f2ea); // eye bumps
    ball(p, s * 0.09, 0.42, 0.26, 0.028, 0x1a1a1a); // pupils
    const leg = new THREE.BoxGeometry(0.07, 0.12, 0.16); leg.translate(s * 0.24, 0.06, -0.05); push(p, leg, 0xd8d8cc);
  }
  return mergeGeometries(p, false)!;
}
function seedlingGeometry(): THREE.BufferGeometry {
  const p: THREE.BufferGeometry[] = [];
  const stem = new THREE.CylinderGeometry(0.03, 0.04, 0.5, 6); stem.translate(0, 0.25, 0); push(p, stem, 0x3e7a2e);
  ball(p, 0, 0.55, 0, 0.2, 0xffffff, 1.2, 0.8, 1.2);
  cone(p, -0.12, 0.4, 0, 0.1, 0.3, 0xffffff, 0.4);
  cone(p, 0.12, 0.42, 0, 0.1, 0.3, 0xffffff, -0.4);
  return mergeGeometries(p, false)!;
}

interface Garden { x: number; z: number; y: number; binX: number; binZ: number; holeX: number; holeZ: number; littered: boolean; litterAt: number; plant: number; plantStart: number; }

export class RainGardens implements System {
  readonly position = new THREE.Vector3(-41, 1, -41);
  private gardens: Garden[] = [];
  private staticMesh!: THREE.Mesh;
  private water!: THREE.InstancedMesh;
  private frogs!: THREE.InstancedMesh;
  private seedlings!: THREE.InstancedMesh;
  private hint: HTMLDivElement;
  // frog state
  private fx = new Float32Array(N_FROGS); private fz = new Float32Array(N_FROGS);
  private fx0 = new Float32Array(N_FROGS); private fz0 = new Float32Array(N_FROGS);
  private ftx = new Float32Array(N_FROGS); private ftz = new Float32Array(N_FROGS);
  private fyaw = new Float32Array(N_FROGS); private fwait = new Float32Array(N_FROGS);
  private fphase = new Float32Array(N_FROGS); private fhop = new Float32Array(N_FROGS); // -1 idle, else 0..1
  private fhome = new Float32Array(N_FROGS * 2);
  private toad = -1; private toadCooldownUntil = 0; private hold = 0;
  private loaded = 0; private near = false;
  private mat = new THREE.Matrix4(); private quat = new THREE.Quaternion();
  private euler = new THREE.Euler(); private pos = new THREE.Vector3(); private scl = new THREE.Vector3();
  private tmp = new THREE.Color();

  constructor(private game: Game) {
    (game as any).rainGardens = this;
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#d8ffe0;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    this.buildGardens();
    this.buildStatic();
    this.buildWater();
    this.buildFrogs();
    this.buildSeedlings();
  }

  debug() {
    return { active: this.near, visible: this.frogs.visible, gardens: this.gardens.length, frogs: N_FROGS,
      wet: +globalUniforms.uWet.value.toFixed(2), toad: this.toad, loaded: this.loaded,
      planted: this.gardens.filter((g) => g.plant === 2).length };
  }

  private ground(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* flat fallback */ }
    return 0.18;
  }

  private clearOfBuildings(x: number, z: number): boolean {
    try {
      for (const b of this.game.city.buildings) {
        if (Math.abs(x - b.x) < b.w / 2 + 9 && Math.abs(z - b.z) < b.d / 2 + 9) return false;
      }
    } catch { /* assume clear */ }
    return true;
  }

  private buildGardens() {
    const offsets: [number, number][] = [[0, 0], [12, 0], [-12, 0], [0, 12], [0, -12], [18, 10], [-18, 10], [18, -10], [-18, -10], [24, 0], [-24, 0], [0, 20], [0, -20]];
    for (const [cx, cz] of CANDIDATES) {
      let x = cx, z = cz;
      for (const [ox, oz] of offsets) {
        // stay inside the block: at least 12 m from every road centreline
        const nx = cx + ox, nz = cz + oz;
        const dxRoad = Math.abs(nx - Math.round(nx / 82) * 82), dzRoad = Math.abs(nz - Math.round(nz / 82) * 82);
        if (Math.min(dxRoad, 82 - dxRoad) < 12 || Math.min(dzRoad, 82 - dzRoad) < 12) continue;
        if (this.clearOfBuildings(nx, nz)) { x = nx; z = nz; break; }
        x = nx; z = nz; // remember last try as fallback
      }
      this.gardens.push({ x, z, y: this.ground(x, z), binX: x + 7.5, binZ: z + 3, holeX: x - 6, holeZ: z + 4.5,
        littered: true, litterAt: 0, plant: 0, plantStart: 0 });
    }
  }

  private buildStatic() {
    const rng = mulberry32(29301);
    const parts: THREE.BufferGeometry[] = [];
    const GREENS = [0x4a8a35, 0x5d9e42, 0x3e7a2e, 0x74b04a];
    for (const g of this.gardens) {
      const y = g.y;
      // gravel floor + concrete rim
      box(parts, g.x, y - 0.02, g.z, 14, 0.08, 10, 0x8a8578);
      box(parts, g.x, y + 0.08, g.z - 5.1, 14.6, 0.16, 0.3, 0x9aa0a4);
      box(parts, g.x, y + 0.08, g.z + 5.1, 14.6, 0.16, 0.3, 0x9aa0a4);
      box(parts, g.x - 7.1, y + 0.08, g.z, 0.3, 0.16, 10.4, 0x9aa0a4);
      box(parts, g.x + 7.1, y + 0.08, g.z, 0.3, 0.16, 10.4, 0x9aa0a4);
      // permeable pavers (north strip)
      for (let ix = -2; ix <= 2; ix++) for (let iz = 0; iz < 2; iz++)
        box(parts, g.x + ix * 2.4, y + 0.02, g.z - 3.6 + iz * 1.2, 2.1, 0.05, 1.0, (ix + iz) % 2 ? 0xb8b0a0 : 0x9a9284);
      // swale along the south edge (sloped gravel channel)
      const sw = new THREE.BoxGeometry(13, 0.12, 1.6); sw.rotateX(0.12); sw.translate(g.x, y + 0.03, g.z + 4.1); push(parts, sw, 0x7a7264);
      // pond ring stones
      for (let k = 0; k < 8; k++) {
        const a = (k / 8) * Math.PI * 2 + rng() * 0.3;
        ball(parts, g.x + Math.cos(a) * 4.4, y + 0.06, g.z - 0.6 + Math.sin(a) * 1.6, 0.22, 0x8d8d88, 1.3, 0.6, 1);
      }
      // native plantings: tufts + shrubs around the rim
      for (let k = 0; k < 10; k++) {
        const a = rng() * Math.PI * 2, r = 5.6 + rng() * 1.2;
        const px = g.x + Math.cos(a) * r, pz = g.z + Math.sin(a) * (r * 0.7);
        if (Math.abs(px - g.x) > 6.8 || Math.abs(pz - g.z) > 4.8) continue;
        cone(parts, px, y + 0.22, pz, 0.22 + rng() * 0.12, 0.55, GREENS[(rng() * GREENS.length) | 0], (rng() - 0.5) * 0.4);
        if (k % 3 === 0) ball(parts, px, y + 0.35, pz, 0.3, GREENS[(rng() * GREENS.length) | 0], 1, 0.85, 1);
      }
      // planting-hole marker: dark soil disc ring
      cyl(parts, g.holeX, y + 0.04, g.holeZ, 0.55, 0.08, 0x4a3626);
      // rain-chain pole with hanging links (west rim)
      cyl(parts, g.x - 7.3, y + 1.4, g.z - 4.6, 0.06, 2.8, 0x6a6e72);
      for (let k = 0; k < 5; k++) box(parts, g.x - 7.3, y + 2.5 - k * 0.42, g.z - 4.6, 0.1, 0.3, 0.1, 0x9aa0a4, (k % 2 ? 0.5 : -0.5));
      // litter bin (east edge) + lid
      cyl(parts, g.binX, y + 0.4, g.binZ, 0.34, 0.8, 0x2e7a44, 10);
      cyl(parts, g.binX, y + 0.86, g.binZ, 0.38, 0.08, 0x1e5a30, 10);
      // sign board
      cyl(parts, g.x + 6.2, y + 0.6, g.z - 4.4, 0.05, 1.2, 0x6a6e72);
      box(parts, g.x + 6.2, y + 1.45, g.z - 4.4, 1.6, 0.8, 0.08, 0x2f6b3a);
      box(parts, g.x + 6.2, y + 1.45, g.z - 4.36, 1.4, 0.6, 0.03, 0xd8e8c8);
    }
    const geo = mergeGeometries(parts, false)!;
    this.staticMesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.95, metalness: 0.02 }));
    this.staticMesh.name = 'rain-gardens'; this.staticMesh.receiveShadow = true;
    this.game.gfx.scene.add(this.staticMesh);
  }

  private buildWater() {
    const geo = new THREE.CircleGeometry(4.2, 20); geo.rotateX(-Math.PI / 2);
    const mat = mats.std({ color: 0x3fa8a0, roughness: 0.15, metalness: 0.05, transparent: true, opacity: 0.82 });
    this.water = new THREE.InstancedMesh(geo, mat, this.gardens.length);
    this.water.name = 'rain-gardens-water'; this.water.frustumCulled = false; this.water.visible = false;
    this.water.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.game.gfx.scene.add(this.water);
  }

  private buildFrogs() {
    const rng = mulberry32(29302);
    const mat = mats.std({ vertexColors: true, roughness: 0.75, metalness: 0.02 });
    this.frogs = new THREE.InstancedMesh(frogGeometry(), mat, N_FROGS);
    this.frogs.name = 'rain-gardens-frogs'; this.frogs.frustumCulled = false; this.frogs.visible = false;
    this.frogs.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    const COATS = [0x5da244, 0x74b04a, 0x8fc25a, 0x4a8a35];
    for (let i = 0; i < N_FROGS; i++) {
      const gi = (i / PER_GARDEN) | 0, g = this.gardens[gi];
      const hx = g.x + (rng() - 0.5) * 7, hz = g.z - 0.6 + (rng() - 0.5) * 3;
      this.fhome[i * 2] = hx; this.fhome[i * 2 + 1] = hz;
      this.fx[i] = hx; this.fz[i] = hz; this.fx0[i] = hx; this.fz0[i] = hz; this.ftx[i] = hx; this.ftz[i] = hz;
      this.fyaw[i] = rng() * Math.PI * 2; this.fwait[i] = rng() * 4; this.fphase[i] = rng() * Math.PI * 2; this.fhop[i] = -1;
      this.tmp.setHex(COATS[i % COATS.length]); this.frogs.setColorAt(i, this.tmp);
    }
    if (this.frogs.instanceColor) this.frogs.instanceColor.needsUpdate = true;
    this.game.gfx.scene.add(this.frogs);
  }

  private buildSeedlings() {
    const mat = mats.std({ vertexColors: true, roughness: 0.9, metalness: 0.01 });
    this.seedlings = new THREE.InstancedMesh(seedlingGeometry(), mat, this.gardens.length);
    this.seedlings.name = 'rain-gardens-seedlings'; this.seedlings.frustumCulled = false; this.seedlings.visible = false;
    this.seedlings.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.game.gfx.scene.add(this.seedlings);
  }

  private place(mesh: THREE.InstancedMesh, i: number, x: number, y: number, z: number, yaw: number, s: number, pitch = 0) {
    this.euler.set(pitch, yaw, 0, 'YXZ'); this.quat.setFromEuler(this.euler);
    this.pos.set(x, y, z); this.scl.set(s, s, s);
    this.mat.compose(this.pos, this.quat, this.scl); mesh.setMatrixAt(i, this.mat);
  }

  private updateFrogs(dt: number, t: number, wet: number) {
    const chorus = wet > 0.35;
    for (let i = 0; i < N_FROGS; i++) {
      const isToad = i === this.toad;
      if (this.fhop[i] >= 0) {
        this.fhop[i] += dt / 0.38;
        if (this.fhop[i] >= 1) { this.fhop[i] = -1; this.fx[i] = this.ftx[i]; this.fz[i] = this.ftz[i]; this.fwait[i] = 1.5 + Math.random() * (chorus ? 2 : 4.5); }
        else {
          const k = this.fhop[i];
          this.fx[i] = this.fx0[i] + (this.ftx[i] - this.fx0[i]) * k;
          this.fz[i] = this.fz0[i] + (this.ftz[i] - this.fz0[i]) * k;
          const y = this.ground(this.fx[i], this.fz[i]) + Math.sin(k * Math.PI) * 0.28;
          this.place(this.frogs, i, this.fx[i], y, this.fz[i], this.fyaw[i], isToad ? 1.7 : 1, Math.sin(k * Math.PI) * 0.25);
          continue;
        }
      }
      if (isToad) {
        // wander toward the canal, stopping short of the road
        const dx = this.fx[i] - this.fhome[i * 2], dz = this.fz[i] - this.fhome[i * 2 + 1];
        void dx; void dz;
        const targetZ = CANAL_Z + 12;
        if (Math.abs(this.fz[i] - targetZ) > 3) {
          const step = Math.min(1.15 * dt, Math.abs(targetZ - this.fz[i]));
          this.fz[i] += Math.sign(targetZ - this.fz[i]) * step;
          this.fx[i] += Math.sin(t * 0.7 + this.fphase[i]) * 0.35 * dt;
          this.fyaw[i] = Math.atan2(0, Math.sign(targetZ - this.fz[i]) || 1);
        } else {
          this.fwait[i] -= dt;
          if (this.fwait[i] <= -5) { this.toad = -1; this.toadCooldownUntil = t + TOAD_COOLDOWN; this.fwait[i] = 2; }
        }
        this.place(this.frogs, i, this.fx[i], this.ground(this.fx[i], this.fz[i]), this.fz[i], this.fyaw[i], 1.7);
        continue;
      }
      this.fwait[i] -= dt;
      const bob = chorus ? 1 + 0.14 * Math.sin(t * 6 + this.fphase[i]) : 1;
      this.place(this.frogs, i, this.fx[i], this.ground(this.fx[i], this.fz[i]), this.fz[i], this.fyaw[i], bob);
      if (this.fwait[i] <= 0) {
        const hx = this.fhome[i * 2], hz = this.fhome[i * 2 + 1];
        this.ftx[i] = hx + (Math.random() - 0.5) * 6; this.ftz[i] = hz + (Math.random() - 0.5) * 4;
        this.fx0[i] = this.fx[i]; this.fz0[i] = this.fz[i];
        this.fyaw[i] = Math.atan2(this.ftx[i] - this.fx[i], this.ftz[i] - this.fz[i]);
        this.fhop[i] = 0;
      }
    }
    this.frogs.instanceMatrix.needsUpdate = true;
  }

  private updateWater(wet: number) {
    const s = 0.55 + wet * 0.45;
    for (let i = 0; i < this.gardens.length; i++) {
      const g = this.gardens[i];
      this.place(this.water, i, g.x, g.y + 0.06 + wet * 0.45, g.z - 0.6, 0, s);
    }
    this.water.instanceMatrix.needsUpdate = true;
  }

  private updateSeedlings(t: number) {
    for (let i = 0; i < this.gardens.length; i++) {
      const g = this.gardens[i];
      if (g.plant === 1) {
        const p = Math.min(1, (t - g.plantStart) / SEED_SECS);
        this.place(this.seedlings, i, g.holeX, g.y + 0.05, g.holeZ, 0, 0.15 + 0.85 * p);
        if (p >= 1) { g.plant = 2; this.game.bus.emit('toast', { big: 'NATIVE PLANT GROWN', small: 'Your seedling took root in the rain garden' }); }
      } else if (g.plant === 2) this.place(this.seedlings, i, g.holeX, g.y + 0.05, g.holeZ, 0, 1);
      else this.place(this.seedlings, i, g.holeX, g.y - 2, g.holeZ, 0, 0.001);
    }
    this.seedlings.instanceMatrix.needsUpdate = true;
  }

  update(dt: number) {
    if (dt <= 0) return;
    const p = this.game.player.position, t = this.game.time;
    const wet = Math.max(0, Math.min(1, globalUniforms.uWet.value));
    let nearest = Infinity;
    for (const g of this.gardens) nearest = Math.min(nearest, Math.hypot(p.x - g.x, p.z - g.z));
    this.near = nearest <= MAX_DIST;
    this.frogs.visible = this.water.visible = this.seedlings.visible = this.near;
    if (!this.near) { this.hint.style.opacity = '0'; this.hold = 0; return; }
    this.updateWater(wet);
    this.updateSeedlings(t);
    this.updateFrogs(dt, t, wet);
    // litter respawns
    for (const g of this.gardens) if (!g.littered && t >= g.litterAt) g.littered = true;
    // spawn the toad in heavy rain
    if (this.toad < 0 && wet > 0.65 && t >= this.toadCooldownUntil) {
      let best = -1, bd = Infinity;
      for (let i = 0; i < N_FROGS; i++) { const d = Math.hypot(p.x - this.fx[i], p.z - this.fz[i]); if (d < bd) { bd = d; best = i; } }
      if (best >= 0 && bd <= MAX_DIST) {
        this.toad = best; this.fwait[best] = 0;
        this.tmp.setHex(0x8a7a4a); this.frogs.setColorAt(best, this.tmp);
        if (this.frogs.instanceColor) this.frogs.instanceColor.needsUpdate = true;
        this.game.bus.emit('toast', { big: 'TOAD ON THE MOVE', small: 'Heavy rain — a toad is heading for the canal. Guide it home for 80 dollars' });
      }
    }
    // hints + interactions (on foot only)
    let action = '';
    const onFoot = !this.game.player.vehicle;
    if (onFoot && this.toad >= 0 && Math.hypot(p.x - this.fx[this.toad], p.z - this.fz[this.toad]) < 4) {
      if (this.game.input.down('KeyE')) {
        this.hold += dt;
        action = `GUIDING TOAD... ${Math.min(TOAD_HOLD, this.hold).toFixed(1)} / ${TOAD_HOLD}s — hold E`;
        if (this.hold >= TOAD_HOLD) {
          const best = this.toad; this.toad = -1; this.hold = 0;
          this.fx[best] = this.fhome[best * 2]; this.fz[best] = this.fhome[best * 2 + 1];
          this.tmp.setHex(0x74b04a); this.frogs.setColorAt(best, this.tmp);
          if (this.frogs.instanceColor) this.frogs.instanceColor.needsUpdate = true;
          this.toadCooldownUntil = t + TOAD_COOLDOWN;
          this.game.bus.emit('cash', { amount: TOAD_PAY, reason: 'guided toad home' });
          this.game.bus.emit('toast', { big: 'TOAD HOME SAFE', small: `+${TOAD_PAY} dollars for guiding it home` });
        }
      } else { this.hold = Math.max(0, this.hold - dt * 2); action = `Hold E to guide the toad home · +${TOAD_PAY} dollars`; }
    } else this.hold = 0;
    if (!action && onFoot) {
      for (const g of this.gardens) {
        if (g.littered && Math.hypot(p.x - g.binX, p.z - g.binZ) < 3.2) {
          action = `E — Clear the litter bin · +${BIN_PAY} dollars`;
          if (this.game.input.pressed('KeyE')) {
            g.littered = false; g.litterAt = t + LITTER_SECS;
            this.game.bus.emit('cash', { amount: BIN_PAY, reason: 'cleared rain-garden litter' });
            this.game.bus.emit('toast', { big: 'GARDEN TIDIED', small: `+${BIN_PAY} dollars — stormwater flows cleaner` });
          }
          break;
        }
        if (Math.hypot(p.x - g.holeX, p.z - g.holeZ) < 3.2) {
          if (g.plant === 0) {
            action = `E — Plant a native seed · ${SEED_COST} dollars`;
            if (this.game.input.pressed('KeyE')) {
              if (this.game.player.cash < SEED_COST) this.game.bus.emit('toast', { big: 'SEED KIOSK', small: `A native seed costs ${SEED_COST} dollars` });
              else { g.plant = 1; g.plantStart = t; this.game.bus.emit('cash', { amount: -SEED_COST, reason: 'native seed' }); }
            }
          } else if (g.plant === 1) action = `Seed growing... ${Math.min(SEED_SECS, Math.max(0, t - g.plantStart)).toFixed(0)} / ${SEED_SECS}s`;
          else action = 'Native plant — rooted and thriving';
          break;
        }
      }
    }
    if (this.toad >= 0) this.game.frameBlips.push({ x: this.fx[this.toad], z: this.fz[this.toad], color: '#ffd24a', size: 2 });
    this.hint.textContent = action;
    this.hint.style.opacity = action ? '1' : '0';
    this.position.set(p.x, p.y, p.z);
  }
}

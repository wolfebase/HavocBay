/**
 * S369 — Living faces. 24 pooled "hero" pedestrians in 3 instanced body kits
 * (worker/tourist, jogger/shopper, courier/vendor) walking the sidewalk ring
 * around the block nearest the player. They walk in pairs, wait at crossings,
 * pause on phones, pick hour- and district-appropriate jobs, step aside for
 * the player and turn to look at crashes within 15 m. Beyond 130 m they
 * recycle to a fresh sidewalk near the player; indoors they hide. Procedural
 * geometry only (CC0 GLB fallback would need per-ped clones, which would
 * break the instancing budget), so no downloads are needed.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { dressPeople, type Crowd } from '../render/PeopleKit';
import { interiorOcclusion } from '../world/Interiors';

const N = 24, PER = N / 3, RECYCLE = 130, SPAWN_MIN = 45, SPAWN_MAX = 95;
const HALF = 36.5; // sidewalk ring offset from block centre
const JOBS = ['commuter', 'jogger', 'tourist', 'shopper', 'courier', 'vendor', 'nightowl', 'worker'] as const;
type Job = typeof JOBS[number];

interface Hero {
  kit: number; idx: number; x: number; z: number; yaw: number;
  bx: number; bz: number; corner: number; // block centre + current corner (0..3)
  state: 'walk' | 'wait' | 'phone' | 'look';
  timer: number; speed: number; job: Job; phase: number;
  lane: number; // perpendicular offset, shifts when stepping aside
  partner: number; lookX: number; lookZ: number;
}

function flat(g: THREE.BufferGeometry): THREE.BufferGeometry {
  const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n;
}
function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count, c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3)); return g;
}

/** One body kit, +Z forward. aPart: 1 leg L, 2 leg R, 3 arm L, 4 arm R, 0 rest. */
function kitGeometry(kit: number): THREE.BufferGeometry {
  const parts: { g: THREE.BufferGeometry; part: number }[] = [];
  const add = (g: THREE.BufferGeometry, hex: number, part = 0) => parts.push({ g: tint(flat(g), hex), part });
  const box = (w: number, h: number, d: number, x: number, y: number, z: number, hex: number, part = 0) => {
    const g = new THREE.BoxGeometry(w, h, d); g.translate(x, y, z); add(g, hex, part);
  };
  const skin = 0xc9976b, hair = 0x3a2a1c, shoe = 0x23262c;
  const top = kit === 0 ? 0x9ac43a : kit === 1 ? 0xe8543f : 0xe8912a; // hi-vis / jogger red / courier orange
  const pants = kit === 0 ? 0x3c4a5e : kit === 1 ? 0x2b2f3a : 0x5e4a35;
  // legs (pivot at y=0.85 in the shader) and arms (pivot at y=1.42)
  box(0.16, 0.85, 0.18, -0.12, 0.425, 0, pants, 1); box(0.16, 0.85, 0.18, 0.12, 0.425, 0, pants, 2);
  box(0.13, 0.1, 0.2, -0.12, 0.05, 0.02, shoe, 1); box(0.13, 0.1, 0.2, 0.12, 0.05, 0.02, shoe, 2);
  box(0.46, 0.62, 0.27, 0, 1.16, 0, top);
  box(0.12, 0.7, 0.14, -0.3, 1.07, 0, top, 3); box(0.12, 0.7, 0.14, 0.3, 1.07, 0, top, 4);
  box(0.1, 0.12, 0.12, -0.3, 0.7, 0.02, skin, 3); box(0.1, 0.12, 0.12, 0.3, 0.7, 0.02, skin, 4);
  const head = new THREE.SphereGeometry(0.14, 10, 8); head.translate(0, 1.62, 0); add(head, skin);
  const cap = kit === 0 ? new THREE.CylinderGeometry(0.15, 0.15, 0.08, 10) : new THREE.SphereGeometry(0.15, 10, 6, 0, Math.PI * 2, 0, 1.4);
  cap.translate(0, 1.72, kit === 0 ? 0 : -0.02); add(cap, kit === 0 ? 0xd8b13a : hair);
  if (kit === 0) { // reflective stripe + cap brim
    box(0.47, 0.09, 0.28, 0, 1.28, 0, 0xe8f4d8); box(0.2, 0.03, 0.14, 0, 1.69, 0.18, 0xd8b13a);
  } else if (kit === 1) { // shorts hem + sweatband
    box(0.17, 0.12, 0.19, -0.12, 0.78, 0, 0xe8e8e8, 1); box(0.17, 0.12, 0.19, 0.12, 0.78, 0, 0xe8e8e8, 2);
    box(0.3, 0.05, 0.3, 0, 1.74, 0, 0xffffff);
  } else { // delivery box on the back, apron front
    box(0.4, 0.36, 0.14, 0, 1.2, -0.21, 0x8a6a3f); box(0.4, 0.5, 0.03, 0, 1.12, 0.15, 0xd8cbb0);
  }
  // held prop: camera / water bottle / parcel, fixed to the right hand
  if (kit === 0) box(0.14, 0.1, 0.08, 0.32, 0.72, 0.12, 0x2a2e36, 4);
  else if (kit === 1) box(0.07, 0.22, 0.07, 0.32, 0.72, 0.02, 0x3fa8c8, 4);
  else box(0.2, 0.14, 0.14, 0.32, 0.72, 0.02, 0xa8844f, 4);
  const merged = mergeGeometries(parts.map(p => p.g), false)!;
  const count = merged.getAttribute('position').count, tag = new Float32Array(count);
  let off = 0; for (const p of parts) { const n = p.g.getAttribute('position').count; tag.fill(p.part, off, off + n); off += n; }
  merged.setAttribute('aPart', new THREE.BufferAttribute(tag, 1));
  return merged;
}

export class HeroPeds implements System {
  private meshes: THREE.InstancedMesh[] = [];
  private phases: THREE.InstancedBufferAttribute[] = [];
  private swings: THREE.InstancedBufferAttribute[] = [];
  private heroes: Hero[] = [];
  private folks: Crowd[] = []; // real people (PeopleKit) in place of the boxes, one crowd per body kit
  private shader: any = null;
  private mat = new THREE.Matrix4(); private quat = new THREE.Quaternion();
  private euler = new THREE.Euler(); private scl = new THREE.Vector3(1, 1, 1);
  private tmp = new THREE.Color(); private pos = new THREE.Vector3();
  private crashX = 0; private crashZ = 0; private crashAt = -99;
  private active = false;
  /** nearest hero position, for --follow camera tracking */
  position = new THREE.Vector3(0, 1, 0);

  constructor(private game: Game) {
    (game as any).heroPeds = this;
    const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.85, metalness: 0.02 });
    mat.onBeforeCompile = (s: any) => {
      this.shader = s;
      s.uniforms.uHPH = { value: 0 };
      s.vertexShader = 'attribute float aPart;\nattribute float aPhase;\nattribute float aSwing;\nuniform float uHPH;\n'
        + s.vertexShader.replace('#include <begin_vertex>', `#include <begin_vertex>
          float hpA = aSwing * sin(uHPH * 9.0 + aPhase * 6.28318);
          if (aPart > 0.5 && aPart < 2.5) {
            float a = hpA * (aPart < 1.5 ? 1.0 : -1.0) * 0.55;
            transformed.y -= 0.85; float c = cos(a), sn = sin(a);
            transformed = vec3(transformed.x, transformed.y * c - transformed.z * sn, transformed.y * sn + transformed.z * c);
            transformed.y += 0.85;
          } else if (aPart > 2.5) {
            float a = -hpA * (aPart < 3.5 ? 1.0 : -1.0) * 0.45;
            transformed.y -= 1.42; float c = cos(a), sn = sin(a);
            transformed = vec3(transformed.x, transformed.y * c - transformed.z * sn, transformed.y * sn + transformed.z * c);
            transformed.y += 1.42;
          }`);
    };
    for (let kit = 0; kit < 3; kit++) {
      const geo = kitGeometry(kit);
      const ph = new Float32Array(PER), sw = new Float32Array(PER);
      for (let i = 0; i < PER; i++) ph[i] = (i * 0.37 + kit * 0.19) % 1;
      geo.setAttribute('aPhase', new THREE.InstancedBufferAttribute(ph, 1));
      const swAttr = new THREE.InstancedBufferAttribute(sw, 1);
      if (typeof swAttr.setUsage === 'function') swAttr.setUsage(THREE.DynamicDrawUsage);
      geo.setAttribute('aSwing', swAttr);
      const mesh = new THREE.InstancedMesh(geo, mat, PER);
      mesh.name = 'hero-peds-' + kit; mesh.frustumCulled = false; mesh.visible = false;
      if (mesh.instanceMatrix && typeof mesh.instanceMatrix.setUsage === 'function') mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      for (let i = 0; i < PER; i++) { const b = 0.82 + ((i * 29 + kit * 11) % 7) * 0.05; this.tmp.setRGB(b, b, b); mesh.setColorAt(i, this.tmp); }
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
      this.meshes.push(mesh); this.phases.push(new THREE.InstancedBufferAttribute(ph, 1)); this.swings.push(swAttr);
      game.gfx.scene.add(mesh);
      this.folks.push(dressPeople(mesh, kit === 0 ? 'worker' : 'casual', { trial: true, owner: mesh }));
    }
    for (let i = 0; i < N; i++) {
      const h: Hero = { kit: i % 3, idx: Math.floor(i / 3), x: 0, z: 0, yaw: 0, bx: 0, bz: 0, corner: 0,
        state: 'walk', timer: 0, speed: 1.3, job: 'shopper', phase: Math.random() * 6.28, lane: 0, partner: -1, lookX: 0, lookZ: 0 };
      this.heroes.push(h);
    }
    game.bus.on('impact', (e) => { this.crashX = e.point.x; this.crashZ = e.point.z; this.crashAt = game.time; });
    game.bus.on('explosion', (e) => { this.crashX = e.position.x; this.crashZ = e.position.z; this.crashAt = game.time; });
    game.bus.on('pedHit', (e) => { this.crashX = e.position.x; this.crashZ = e.position.z; this.crashAt = game.time; });
  }

  private ground(x: number, z: number) { try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* flat */ } return 0; }

  private pickJob(h: Hero, x: number, z: number): Job {
    const hr = this.game.gfx.timeOfDay, dk = (() => { try { return this.game.city.districtAt(x, z).key; } catch { return ''; } })();
    const r = Math.random();
    if (hr >= 5.5 && hr < 8.5 && (z > 300 || dk === 'beach')) return 'jogger';
    if ((hr >= 7.5 && hr < 9) || (hr >= 17 && hr < 18.5)) return r < 0.6 ? 'commuter' : 'shopper';
    if (hr >= 21 || hr < 2) return dk === 'neon' ? (r < 0.5 ? 'nightowl' : 'tourist') : 'nightowl';
    if (dk === 'docks') return r < 0.5 ? 'worker' : 'courier';
    return JOBS[Math.floor(Math.random() * JOBS.length)];
  }

  private respawn(h: Hero, nearPlayer: boolean) {
    const p = this.game.player.position;
    // block nearest the player, nudged by a ring of 1-3 blocks so heroes stay on sidewalks
    const ring = Math.floor(Math.random() * 3);
    const gx = Math.round(p.x / 82) + (Math.random() < 0.5 ? -ring : ring);
    const gz = Math.round(p.z / 82) + (Math.random() < 0.5 ? -ring : ring);
    h.bx = Math.max(-492, Math.min(492, gx * 82)); h.bz = Math.max(-492, Math.min(492, gz * 82));
    h.corner = Math.floor(Math.random() * 4);
    const [cx, cz] = this.cornerPoint(h);
    h.x = cx; h.z = cz; h.lane = 0;
    h.job = this.pickJob(h, h.x, h.z);
    h.speed = h.job === 'jogger' ? 3.1 : h.job === 'commuter' ? 1.9 : 1.25 + Math.random() * 0.3;
    h.state = 'walk'; h.timer = 0; h.phase = Math.random() * 6.28;
    if (!nearPlayer) { // keep fresh spawns off-screen-ish: drop them 45-95 m out along the ring
      const d = Math.hypot(h.x - p.x, h.z - p.z);
      if (d < SPAWN_MIN) { h.x += (h.x - p.x) * 0.6; h.z += (h.z - p.z) * 0.6; }
      else if (d > SPAWN_MAX) { h.x = p.x + (h.x - p.x) * (SPAWN_MAX / d); h.z = p.z + (h.z - p.z) * (SPAWN_MAX / d); }
    }
    // pair up: trail the previous hero on the same block when one is close
    h.partner = -1;
    for (const o of this.heroes) if (o !== h && o.bx === h.bx && o.bz === h.bz) { h.partner = this.heroes.indexOf(o); break; }
  }

  private cornerPoint(h: Hero): [number, number] {
    // corners in walking order (CCW): NE, NW, SW, SE
    return h.corner === 0 ? [h.bx + HALF, h.bz - HALF] : h.corner === 1 ? [h.bx - HALF, h.bz - HALF]
      : h.corner === 2 ? [h.bx - HALF, h.bz + HALF] : [h.bx + HALF, h.bz + HALF];
  }

  private nextCorner(h: Hero): [number, number] {
    const n = (h.corner + 1) % 4;
    return n === 0 ? [h.bx + HALF, h.bz - HALF] : n === 1 ? [h.bx - HALF, h.bz - HALF]
      : n === 2 ? [h.bx - HALF, h.bz + HALF] : [h.bx + HALF, h.bz + HALF];
  }

  fixedUpdate(dt: number) {
    const g = this.game, p = g.player.position;
    const indoors = interiorOcclusion().inside;
    const inCity = Math.abs(p.x) <= 520 && Math.abs(p.z) <= 520;
    this.active = inCity && !indoors;
    if (!this.active) return;
    const crashAge = g.time - this.crashAt;
    for (let i = 0; i < this.heroes.length; i++) {
      const h = this.heroes[i];
      const d2 = (h.x - p.x) ** 2 + (h.z - p.z) ** 2;
      if (d2 > RECYCLE * RECYCLE) { this.respawn(h, false); continue; }
      if (h.state === 'look' && crashAge > 2.2) h.state = 'walk';
      // step aside when the player walks at them
      const pd = Math.sqrt(d2);
      if (!g.player.vehicle && pd < 3.2 && h.state === 'walk') h.lane = h.lane || (p.x - h.x > 0 ? -1.2 : 1.2);
      else if (pd > 6) h.lane *= 0.9;
      if (h.state === 'walk') {
        const [tx, tz] = this.nextCorner(h);
        let dx = tx - h.x, dz = tz - h.z; const d = Math.hypot(dx, dz);
        if (d < 0.6) {
          h.corner = (h.corner + 1) % 4;
          const r = Math.random();
          if (r < 0.22) { h.state = 'wait'; h.timer = 3 + Math.random() * 5; } // crossing wait
          else if (r < 0.36) { h.state = 'phone'; h.timer = 4 + Math.random() * 6; }
          else if (Math.random() < 0.12) { this.respawn(h, true); } // occasionally wander to a new block
          continue;
        }
        dx /= d; dz /= d;
        const sp = h.speed * (Math.abs(h.lane) > 0.5 ? 0.7 : 1);
        h.x += dx * sp * dt + (-dz) * h.lane * dt * 0.5; h.z += dz * sp * dt + dx * h.lane * dt * 0.5;
        h.yaw = Math.atan2(dx, dz);
        // look at a fresh crash nearby
        if (crashAge < 2.2 && Math.hypot(h.x - this.crashX, h.z - this.crashZ) < 15) {
          h.state = 'look'; h.timer = 2.2; h.lookX = this.crashX; h.lookZ = this.crashZ;
        }
      } else {
        h.timer -= dt;
        if (h.state === 'look') h.yaw = Math.atan2(h.lookX - h.x, h.lookZ - h.z);
        if (h.timer <= 0) h.state = 'walk';
      }
    }
  }

  update(dt: number) {
    if (this.shader) this.shader.uniforms.uHPH.value = this.game.time;
    const show = this.active && !interiorOcclusion().inside;
    for (const m of this.meshes) m.visible = show;
    if (!show) return;
    const p = this.game.player.position;
    let bestD = Infinity;
    for (const h of this.heroes) {
      const walking = h.state === 'walk';
      this.swings[h.kit].array[h.idx] = walking ? 1 : h.state === 'phone' ? 0.12 : 0;
      const bob = walking ? Math.abs(Math.sin(this.game.time * 9 + h.phase)) * 0.04 : 0;
      this.euler.set(0, h.yaw, 0);
      this.quat.setFromEuler(this.euler);
      this.pos.set(h.x, this.ground(h.x, h.z) + 0.18 + bob, h.z);
      this.mat.compose(this.pos, this.quat, this.scl);
      this.meshes[h.kit].setMatrixAt(h.idx, this.mat);
      this.meshes[h.kit].instanceMatrix.needsUpdate = true;
      const d = (h.x - p.x) ** 2 + (h.z - p.z) ** 2;
      if (d < bestD) { bestD = d; this.position.set(h.x, this.ground(h.x, h.z) + 1.2, h.z); }
    }
    for (const s of this.swings) s.needsUpdate = true;
  }

  debug() {
    const jobs = new Set(this.heroes.filter(h => h.state !== 'look').map(h => h.job));
    return { active: this.active, visible: this.meshes[0].visible, heroes: N, jobs: jobs.size };
  }
}

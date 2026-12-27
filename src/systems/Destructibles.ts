import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import type { Game, System } from '../core/Game';
import { AUDIO } from '../audio/AudioEngine';

/**
 * Destructible street furniture. Small props (city.props) live in chunked InstancedMeshes without colliders; thin lamp / signal
 * poles have FIXED cylinder colliders created by the world code (found by shape at init). A vehicle moving fast enough (OBB test
 * against a spatial hash) or a blast hides the instance (zero-scale matrix) and spawns a pooled dynamic debris body wearing the
 * prop's own geometry. Everything respawns after RESPAWN s once the player is far away.
 */
interface Cfg { hx: number; hy: number; hz: number; mass: number; min: number; rest: number; cyl?: boolean; pole?: boolean }
const CFG: Record<string, Cfg> = {
  hydrant: { hx: 0.2, hy: 0.32, hz: 0.2, mass: 45, min: 4, rest: 0.2, cyl: true },
  newsbox: { hx: 0.25, hy: 0.4, hz: 0.22, mass: 30, min: 4, rest: 0.25 },
  bin: { hx: 0.32, hy: 0.46, hz: 0.32, mass: 14, min: 3.5, rest: 0.3, cyl: true },
  bollard: { hx: 0.12, hy: 0.47, hz: 0.12, mass: 55, min: 7, rest: 0.2, cyl: true },
  meter: { hx: 0.1, hy: 0.65, hz: 0.1, mass: 15, min: 4, rest: 0.2 },
  cone: { hx: 0.16, hy: 0.37, hz: 0.16, mass: 3, min: 3, rest: 0.6, cyl: true },
  barrier: { hx: 0.6, hy: 0.45, hz: 0.15, mass: 35, min: 5, rest: 0.4 },
  workFence: { hx: 0.8, hy: 0.6, hz: 0.06, mass: 25, min: 4, rest: 0.3 },
  fence: { hx: 0.55, hy: 0.5, hz: 0.05, mass: 18, min: 4, rest: 0.3 },
  bench: { hx: 0.9, hy: 0.45, hz: 0.3, mass: 70, min: 6, rest: 0.2 },
  dumpster: { hx: 0.9, hy: 0.7, hz: 0.75, mass: 240, min: 9, rest: 0.15 },
  planter: { hx: 0.4, hy: 0.3, hz: 0.4, mass: 60, min: 5, rest: 0.2 },
  stopSign: { hx: 0.08, hy: 1.3, hz: 0.08, mass: 20, min: 6, rest: 0.2 },
  lamp: { hx: 0.14, hy: 4.1, hz: 0.14, mass: 140, min: 14, rest: 0.1, cyl: true, pole: true },
  lampSq: { hx: 0.14, hy: 4.1, hz: 0.14, mass: 140, min: 14, rest: 0.1, cyl: true, pole: true },
  signal: { hx: 0.16, hy: 3.2, hz: 0.16, mass: 160, min: 14, rest: 0.1, cyl: true, pole: true },
};
const RESPAWN = 120, FAR = 90, CELL = 8, POOL = 60, DEBRIS_LIFE = 22;
const SND_METAL = Array.from({ length: 5 }, (_, i) => `${AUDIO}kenney-impact-sounds/impactMetal_light_00${i}.ogg`);
const SND_TIN = Array.from({ length: 5 }, (_, i) => `${AUDIO}kenney-impact-sounds/impactTin_medium_00${i}.ogg`);

/** anything with a body + oriented box that can plough through props (Vehicle, Bike) */
interface Sweeper { body: RAPIER.RigidBody; spec: { hx: number; hy: number; hz: number; cy: number; cz: number; mass: number }; yaw: number }
interface Item {
  type: string; cfg: Cfg; x: number; y: number; z: number;
  mesh: THREE.InstancedMesh | null; local: number;
  hiddenAt: number; saved: THREE.Matrix4 | null;
  col: RAPIER.Collider | null; extra: { mesh: THREE.InstancedMesh; idx: number; m: THREE.Matrix4 }[];
}
interface Slot {
  body: RAPIER.RigidBody; col: RAPIER.Collider | null; group: THREE.Group; mesh: THREE.Mesh;
  active: boolean; born: number; shrink: number; wood: boolean;
}
interface Geyser { x: number; y: number; z: number; t: number; patch: THREE.Mesh; }

const ZERO = new THREE.Matrix4().makeScale(0, 0, 0);
const _p = new THREE.Vector3(), _q = new THREE.Quaternion(), _s = new THREE.Vector3(), _m = new THREE.Matrix4(), _e = new THREE.Euler();
const rnd = (a: number, b: number) => a + Math.random() * (b - a);

export class Destructibles implements System {
  private items: Item[] = [];
  private grid = new Map<number, Item[]>();
  private hidden: Item[] = [];
  private slots: Slot[] = [];
  private geysers: Geyser[] = [];
  private fxMeshes: THREE.InstancedMesh[] = [];
  private tickT = 0;
  private soundT = 0;
  private plankGeo = new THREE.BoxGeometry(0.9, 0.07, 0.13);
  private plankMat = new THREE.MeshStandardMaterial({ color: 0x9a6a3c, roughness: 0.85 });
  private patchGeo = new THREE.CircleGeometry(1, 20).rotateX(-Math.PI / 2);

  constructor(private game: Game) {
    (game as any).destructibles = this;
    try { this.init(); } catch (e) { console.warn('Destructibles init failed', e); }
    game.bus.on('explosion', (e) => { try { this.blast(e.position, e.radius); } catch { /* ignore */ } });
  }

  private get fx(): any { return (this.game as any).fx; }
  private key(cx: number, cz: number) { return (cx + 512) * 2048 + (cz + 512); }

  private addItem(it: Item) {
    this.items.push(it);
    const k = this.key(Math.floor(it.x / CELL), Math.floor(it.z / CELL));
    let l = this.grid.get(k); if (!l) this.grid.set(k, (l = []));
    l.push(it);
  }

  private init() {
    const city = this.game.city, world = this.game.world;
    // glow / pool / lens meshes of the lamp & signal heads (hidden with the pole)
    city.group.traverse((o) => {
      const m = o as THREE.InstancedMesh;
      if (m.isInstancedMesh && /^(lamp-glow|lamp-pools|signal-lenses)@/.test(m.name)) this.fxMeshes.push(m);
    });
    for (const p of city.props) {
      const cfg = CFG[p.type]; if (!cfg) continue;
      const loc = city.propBatches.get(p.type)?.locate(p.index);
      if (!loc) continue;
      this.addItem({ type: p.type, cfg, x: p.position.x, y: p.position.y, z: p.position.z, mesh: loc.mesh, local: loc.index, hiddenAt: -1, saved: null, col: null, extra: [] });
    }
    // poles: instance matrices by (x,z) key, fixed cylinder colliders by size
    const byPos = new Map<string, { type: string; idx: number }>();
    for (const t of ['lamp', 'lampSq', 'signal']) {
      const b = city.propBatches.get(t);
      if (!b) continue;
      b.mats.forEach((m, i) => byPos.set(`${Math.round(m.elements[12] * 4)},${Math.round(m.elements[14] * 4)}`, { type: t, idx: i }));
    }
    let poles = 0;
    world.colliders.forEach((c: RAPIER.Collider) => {
      try {
        if (c.parent() && !c.parent()!.isFixed()) return;
        if (c.shape.type !== RAPIER.ShapeType.Cylinder) return;
        const hh = c.halfHeight(), r = c.radius();
        const lampLike = Math.abs(hh - 4.1) < 0.01 && Math.abs(r - 0.14) < 0.01;
        const sigLike = Math.abs(hh - 3.2) < 0.01 && Math.abs(r - 0.16) < 0.01;
        if (!lampLike && !sigLike) return;
        const t = c.translation();
        const hit = byPos.get(`${Math.round(t.x * 4)},${Math.round(t.z * 4)}`);
        if (!hit || (sigLike ? hit.type !== 'signal' : hit.type === 'signal')) return;
        const loc = city.propBatches.get(hit.type)!.locate(hit.idx);
        if (!loc) return;
        this.addItem({ type: hit.type, cfg: CFG[hit.type], x: t.x, y: t.y - hh, z: t.z, mesh: loc.mesh, local: loc.index, hiddenAt: -1, saved: null, col: c, extra: [] });
        poles++;
      } catch { /* skip */ }
    });
    // debris pool
    for (let i = 0; i < POOL; i++) {
      const body = world.createRigidBody(RAPIER.RigidBodyDesc.dynamic().setTranslation(0, -200, 0).setCcdEnabled(false).setEnabled(false).setLinearDamping(0.12).setAngularDamping(0.5));
      const mesh = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.1, 0.1), this.plankMat);
      mesh.castShadow = true;
      const group = new THREE.Group(); group.add(mesh); group.visible = false;
      this.game.gfx.scene.add(group);
      this.slots.push({ body, col: null, group, mesh, active: false, born: 0, shrink: 0, wood: false });
    }
    console.info(`[destructibles] ${this.items.length - poles} props, ${poles} poles`);
  }

  // ------------------------------------------------------------------ hit detection
  fixedUpdate() {
    const g = this.game;
    if (!Array.isArray(g.vehicles)) return; // never iterate a non-array: "sw is not iterable"
    for (const v of g.vehicles) {
      if (v.destroyed && v.speed < 3) continue;
      const lv = v.body.linvel();
      const sp = Math.hypot(lv.x, lv.z);
      if (sp < 3) continue;
      this.vehicleSweep(v, lv, sp);
    }
    // Bikes are NOT in g.vehicles, so sweep them from bikeSweepers (an array
    // owned by Bikes). game.sweepers is the Sweepers *system object* and is
    // never iterable - iterating it threw "sw is not iterable". Guard anyway.
    const bikes = (g as any).bikeSweepers;
    if (Array.isArray(bikes)) {
      for (const b of bikes as Sweeper[]) {
        const lv = b.body.linvel();
        const sp = Math.hypot(lv.x, lv.z);
        if (sp < 3) continue;
        this.vehicleSweep(b, lv, sp);
      }
    }
  }

  vehicleSweep(v: Sweeper, lv: { x: number; y: number; z: number }, sp: number) {
    const t = v.body.translation(), s = v.spec;
    const yaw = v.yaw, cs = Math.cos(yaw), sn = Math.sin(yaw);
    // look slightly ahead so a fast car hits before tunnelling through
    const ax = lv.x * 0.016, az = lv.z * 0.016;
    const R = Math.hypot(s.hx, s.hz + Math.abs(s.cz)) + 1.5;
    const x0 = Math.floor((t.x - R) / CELL), x1 = Math.floor((t.x + R) / CELL), z0 = Math.floor((t.z - R) / CELL), z1 = Math.floor((t.z + R) / CELL);
    for (let cx = x0; cx <= x1; cx++) for (let cz = z0; cz <= z1; cz++) {
      const l = this.grid.get(this.key(cx, cz)); if (!l) continue;
      for (const it of l) {
        if (it.hiddenAt >= 0 || sp < it.cfg.min) continue;
        const dx = it.x - t.x - ax, dz = it.z - t.z - az;
        const lx = dx * cs - dz * sn, lz = dx * sn + dz * cs;
        const r = Math.max(it.cfg.hx, it.cfg.hz) * 0.8;
        if (Math.abs(lx) > s.hx + r || Math.abs(lz - s.cz) > s.hz + r) continue;
        const dy = it.y - (t.y + s.cy - s.hy);
        if (dy > s.hy * 2 + 0.3 || dy < -(it.cfg.hy * 2) + 0.05) continue;
        this.smash(it, v, lv, sp);
      }
    }
  }

  private hide(it: Item) {
    if (!it.mesh) return;
    (this.game as any).camClear?.showAll?.(); // a post it hides for the camera has a zero matrix just now
    it.saved = new THREE.Matrix4();
    it.mesh.getMatrixAt(it.local, it.saved);
    it.mesh.setMatrixAt(it.local, ZERO);
    it.mesh.instanceMatrix.needsUpdate = true;
    it.hiddenAt = this.game.time;
    this.hidden.push(it);
  }

  private smash(it: Item, v: Sweeper | null, lv: { x: number; y: number; z: number } | null, speed: number, blastDir?: THREE.Vector3) {
    if (!it.mesh || it.hiddenAt >= 0) return;
    const g = this.game, cfg = it.cfg;
    this.hide(it);
    const pos = _p.set(it.x, it.y + cfg.hy, it.z);
    const dirx = lv ? lv.x / Math.max(1, speed) : blastDir?.x ?? 0, dirz = lv ? lv.z / Math.max(1, speed) : blastDir?.z ?? 0;
    // opposing impulse on the vehicle (momentum transfer, small)
    if (v && lv) {
      const k = Math.min(cfg.mass * speed * 0.7, v.spec.mass * 1.4);
      v.body.applyImpulse({ x: -dirx * k, y: 0, z: -dirz * k }, true);
    }
    const vx = (lv?.x ?? 0) * 0.85 + (blastDir?.x ?? 0) * speed, vz = (lv?.z ?? 0) * 0.85 + (blastDir?.z ?? 0) * speed;
    const up = cfg.pole ? 1 : rnd(3, 7) + Math.min(6, speed * 0.2);
    const px = it.x, py = it.y, pz = it.z;
    it.saved!.decompose(_p, _q, _s);
    const qx = _q.x, qy = _q.y, qz = _q.z, qw = _q.w;
    const slot = this.spawnSlot(it, px, py, pz, qx, qy, qz, qw);
    if (slot) {
      const spin = cfg.pole ? 0 : 1;
      if (cfg.pole) {
        // topple away from the impact: axis = up x dir
        slot.body.setLinvel({ x: vx * 0.15, y: 0, z: vz * 0.15 }, true);
        slot.body.setAngvel({ x: dirz * 1.4, y: 0, z: -dirx * 1.4 }, true);
      } else {
        slot.body.setLinvel({ x: vx + rnd(-1.5, 1.5), y: up, z: vz + rnd(-1.5, 1.5) }, true);
        slot.body.setAngvel({ x: rnd(-9, 9) * spin, y: rnd(-9, 9) * spin, z: rnd(-9, 9) * spin }, true);
      }
    }
    // type flair
    const fx = this.fx, at = new THREE.Vector3(it.x, it.y + 0.4, it.z), dir = new THREE.Vector3(dirx, 0.3, dirz);
    switch (it.type) {
      case 'hydrant': this.startGeyser(it); fx?.emit('waterSplash', at, { intensity: 1.6 }); break;
      case 'newsbox': fx?.emit('debris', at, { count: 16, color: 0xf2efe6, intensity: 0.3, dir }); fx?.emit('sparks', at, { dir, count: 5 }); break;
      case 'bin': fx?.emit('debris', at, { count: 14, color: 0x4a4a40, dir }); fx?.emit('dust', at, { count: 3 }); break;
      case 'meter': {
        fx?.emit('sparks', at, { dir, count: 10 }); fx?.emit('debris', at, { count: 8, color: 0xffd24a, intensity: 0.4, dir });
        g.bus.emit('cash', { amount: 5 + Math.floor(Math.random() * 16), reason: 'parking meter' });
        break;
      }
      case 'fence': case 'workFence': {
        for (let i = 0; i < 3; i++) this.spawnPlank(at, vx, vz);
        fx?.emit('debris', at, { count: 8, color: 0x9a6a3c, dir }); break;
      }
      case 'bench': case 'dumpster': case 'planter': fx?.emit('debris', at, { count: 18, color: it.type === 'bench' ? 0x8a5a34 : 0x3a5040, intensity: 1.2, dir }); fx?.emit('dust', at, { count: 5 }); break;
      case 'cone': case 'barrier': fx?.emit('dust', at, { count: 2 }); break;
      default:
        if (cfg.pole) {
          this.killPoleLights(it);
          fx?.emit('sparks', at.setY(it.y + 1.2), { dir, intensity: 1.4 });
          fx?.emit('sparks', at.setY(it.y + 3), { dir, intensity: 0.8 });
          g.shake += 0.06;
        } else fx?.emit('sparks', at, { dir });
    }
    if (!cfg.pole && it.type !== 'hydrant') fx?.emit('sparks', at, { dir, count: 4 });
    g.bus.emit('propHit', { type: it.type, position: at.clone(), speed });
    this.sound(at, cfg.mass > 100);
    if (cfg.pole) this.removePoleCollider(it);
  }

  private sound(at: THREE.Vector3, heavy: boolean) {
    if (this.game.time - this.soundT < 0.06) return;
    this.soundT = this.game.time;
    const a = (this.game as any).audio;
    const list = heavy ? SND_METAL : SND_TIN;
    a?.play?.(list[(Math.random() * list.length) | 0], { position: at, volume: heavy ? 0.7 : 0.45, rateJitter: 0.1 });
  }

  // ------------------------------------------------------------------ poles
  private removePoleCollider(it: Item) {
    if (!it.col) return;
    try { this.game.world.removeCollider(it.col, true); } catch { /* ignore */ }
    it.col = null;
  }

  private killPoleLights(it: Item) {
    const heads: [number, number, number][] = [];
    const sm = it.saved!;
    if (it.type === 'signal') {
      sm.decompose(_p, _q, _s);
      _e.setFromQuaternion(_q, 'YXZ');
      const cs = Math.cos(_e.y), sn = Math.sin(_e.y);
      const add = (lx: number, ly: number, lz: number) => heads.push([it.x + lx * cs + lz * sn, 0.18 + ly, it.z - lx * sn + lz * cs]);
      for (const hx of [4.4, 8.6]) for (let c = 0; c < 3; c++) add(hx, 5.45 - c * 0.4, -0.17);
      for (let c = 0; c < 3; c++) add(0.35, 3.33 - c * 0.33, -0.21);
    }
    for (const m of this.fxMeshes) {
      const isSig = m.name.startsWith('signal');
      if (isSig !== (it.type === 'signal')) continue;
      for (let i = 0; i < m.count; i++) {
        m.getMatrixAt(i, _m);
        const e = _m.elements;
        if (e[0] === 0 && e[5] === 0) continue;
        let match = false;
        if (isSig) { for (const h of heads) if (Math.abs(e[12] - h[0]) < 0.12 && Math.abs(e[13] - h[1]) < 0.12 && Math.abs(e[14] - h[2]) < 0.12) { match = true; break; } }
        else {
          const d = Math.hypot(e[12] - it.x, e[14] - it.z);
          match = d < 3.7 && (m.name.startsWith('lamp-glow') ? e[13] > 7 : e[13] < 0.5);
        }
        if (!match) continue;
        it.extra.push({ mesh: m, idx: i, m: _m.clone() });
        m.setMatrixAt(i, ZERO); m.instanceMatrix.needsUpdate = true;
      }
    }
  }

  // ------------------------------------------------------------------ explosions
  private blast(at: THREE.Vector3, radius: number) {
    const R = Math.min(60, radius * 1.4);
    const x0 = Math.floor((at.x - R) / CELL), x1 = Math.floor((at.x + R) / CELL), z0 = Math.floor((at.z - R) / CELL), z1 = Math.floor((at.z + R) / CELL);
    let n = 0;
    const dir = new THREE.Vector3();
    for (let cx = x0; cx <= x1; cx++) for (let cz = z0; cz <= z1; cz++) {
      const l = this.grid.get(this.key(cx, cz)); if (!l) continue;
      for (const it of l) {
        if (it.hiddenAt >= 0) continue;
        const dx = it.x - at.x, dz = it.z - at.z, d = Math.hypot(dx, dz);
        if (d > R || (it.cfg.pole && d > R * 0.55)) continue;
        if (it.type === 'dumpster' && d > R * 0.5) continue;
        const f = 1 - d / R;
        dir.set(dx / Math.max(0.1, d), 0, dz / Math.max(0.1, d));
        if (n++ > 24) { this.hide(it); continue; } // cheap: just vanish, respawns later
        this.smash(it, null, null, 6 + f * 18, dir);
      }
    }
  }

  // ------------------------------------------------------------------ debris pool
  private spawnSlot(it: Item, px: number, py: number, pz: number, qx: number, qy: number, qz: number, qw: number): Slot | null {
    const geo = it.mesh!.geometry, mat = it.mesh!.material as THREE.Material;
    const slot = this.takeSlot(); if (!slot) return null;
    const c = it.cfg;
    slot.mesh.geometry = geo; slot.mesh.material = mat; slot.mesh.position.set(0, 0, 0); slot.wood = false;
    this.armSlot(slot, c.cyl ? RAPIER.ColliderDesc.cylinder(c.hy, Math.max(c.hx, c.hz)) : RAPIER.ColliderDesc.cuboid(c.hx, c.hy, c.hz), c.mass, c.rest, c.hy);
    slot.body.setTranslation({ x: px, y: py, z: pz }, true);
    slot.body.setRotation({ x: qx, y: qy, z: qz, w: qw }, true);
    return slot;
  }

  private spawnPlank(at: THREE.Vector3, vx: number, vz: number) {
    const slot = this.takeSlot(); if (!slot) return;
    slot.mesh.geometry = this.plankGeo; slot.mesh.material = this.plankMat; slot.wood = true;
    this.armSlot(slot, RAPIER.ColliderDesc.cuboid(0.45, 0.035, 0.065), 3, 0.3, 0);
    slot.body.setTranslation({ x: at.x + rnd(-0.4, 0.4), y: at.y + rnd(0, 0.5), z: at.z + rnd(-0.4, 0.4) }, true);
    _q.setFromEuler(_e.set(rnd(-0.5, 0.5), rnd(0, 6.28), rnd(-0.5, 0.5)));
    slot.body.setRotation({ x: _q.x, y: _q.y, z: _q.z, w: _q.w }, true);
    slot.body.setLinvel({ x: vx * 0.9 + rnd(-3, 3), y: rnd(3, 8), z: vz * 0.9 + rnd(-3, 3) }, true);
    slot.body.setAngvel({ x: rnd(-12, 12), y: rnd(-12, 12), z: rnd(-12, 12) }, true);
  }

  private takeSlot(): Slot | null {
    let s = this.slots.find((x) => !x.active);
    if (!s) { s = this.slots.reduce((a, b) => (a.born < b.born ? a : b)); }
    if (!s) return null;
    return s;
  }

  private armSlot(s: Slot, desc: RAPIER.ColliderDesc, mass: number, rest: number, cy: number) {
    const w = this.game.world;
    if (s.col) { try { w.removeCollider(s.col, false); } catch { /* ignore */ } s.col = null; }
    s.col = w.createCollider(desc.setTranslation(0, cy, 0).setMass(mass).setRestitution(rest).setFriction(0.8), s.body);
    s.body.setEnabled(true);
    s.body.wakeUp();
    s.body.setLinvel({ x: 0, y: 0, z: 0 }, false); s.body.setAngvel({ x: 0, y: 0, z: 0 }, false);
    s.active = true; s.born = this.game.time; s.shrink = 0;
    s.group.visible = true; s.group.scale.setScalar(1);
    s.mesh.position.set(0, 0, 0);
  }

  private freeSlot(s: Slot) {
    s.active = false; s.group.visible = false;
    s.body.setEnabled(false);
  }

  // ------------------------------------------------------------------ hydrant geysers
  private startGeyser(it: Item) {
    let gy: Geyser;
    if (this.geysers.length >= 6) { gy = this.geysers.shift()!; gy.patch.visible = true; } else {
      const patch = new THREE.Mesh(this.patchGeo, new THREE.MeshBasicMaterial({ color: 0x05080a, transparent: true, opacity: 0.4, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -3 }));
      patch.renderOrder = 2;
      this.game.gfx.scene.add(patch);
      gy = { x: 0, y: 0, z: 0, t: 0, patch };
    }
    gy.x = it.x; gy.y = it.y; gy.z = it.z; gy.t = 0;
    gy.patch.position.set(it.x, it.y + 0.02, it.z);
    gy.patch.scale.setScalar(0.3);
    this.geysers.push(gy);
  }

  // ------------------------------------------------------------------ per-frame
  update(dt: number) {
    const g = this.game, fx = this.fx;
    // debris sync + lifetime
    for (const s of this.slots) {
      if (!s.active) continue;
      const t = s.body.translation(), r = s.body.rotation();
      s.group.position.set(t.x, t.y, t.z); s.group.quaternion.set(r.x, r.y, r.z, r.w);
      const age = g.time - s.born;
      if (t.y < -20 || age > DEBRIS_LIFE + 1) { this.freeSlot(s); continue; }
      if (age > DEBRIS_LIFE) { s.shrink += dt; s.group.scale.setScalar(Math.max(0.01, 1 - s.shrink)); }
    }
    // geysers
    for (let i = this.geysers.length - 1; i >= 0; i--) {
      const gy = this.geysers[i];
      gy.t += dt;
      const on = gy.t < 25;
      if (on) {
        const k = gy.t > 20 ? 1 - (gy.t - 20) / 5 : gy.t < 0.5 ? gy.t * 2 : 1;
        if (fx && (Math.random() < dt * 22)) { _p.set(gy.x, gy.y + 0.6, gy.z); fx.emit('waterSplash', _p, { intensity: 1.5 * k + 0.2 }); }
      }
      const grow = Math.min(1, gy.t / 6), fade = gy.t < 25 ? 1 : Math.max(0, 1 - (gy.t - 25) / 35);
      gy.patch.scale.setScalar(0.3 + 2.4 * grow);
      (gy.patch.material as THREE.MeshBasicMaterial).opacity = 0.42 * fade;
      if (fade <= 0) { gy.patch.visible = false; this.geysers.splice(i, 1); this.game.gfx.scene.remove(gy.patch); (gy.patch.material as THREE.Material).dispose(); }
    }
    // respawn
    this.tickT += dt;
    if (this.tickT > 1 && this.hidden.length) {
      this.tickT = 0;
      const pp = g.player.position;
      for (let i = this.hidden.length - 1; i >= 0; i--) {
        const it = this.hidden[i];
        if (g.time - it.hiddenAt < RESPAWN) continue;
        if (Math.hypot(it.x - pp.x, it.z - pp.z) < FAR) continue;
        this.restore(it);
        this.hidden.splice(i, 1);
      }
    }
  }

  private restore(it: Item) {
    if (it.mesh && it.saved) { it.mesh.setMatrixAt(it.local, it.saved); it.mesh.instanceMatrix.needsUpdate = true; }
    for (const e of it.extra) { e.mesh.setMatrixAt(e.idx, e.m); e.mesh.instanceMatrix.needsUpdate = true; }
    it.extra.length = 0;
    if (it.cfg.pole && !it.col) {
      try { it.col = this.game.world.createCollider(RAPIER.ColliderDesc.cylinder(it.cfg.hy, it.cfg.hx).setTranslation(it.x, it.y + it.cfg.hy, it.z)); } catch { /* ignore */ }
    }
    it.hiddenAt = -1; it.saved = null;
  }
}

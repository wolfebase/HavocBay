import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { dress, type Herd } from '../render/AnimalKit';

const CX = -200, CZ = -960;
const NEAR = 300;
const RUN_TIME = 300;
const FLOCKS = 4;
const SHEEP = 12;
const FENCE_Z = -960;
const NORTH_Z = -1024;
const SOUTH_Z = -944;
const WEST_X = -276, EAST_X = -124;
const DIVIDERS = [-238, -200, -162];
const GAP_HALF = 3.5;
const STALL_X = -200, STALL_Z = -948;

const _m = new THREE.Matrix4(), _q = new THREE.Quaternion(), _p = new THREE.Vector3(), _s = new THREE.Vector3(), _up = new THREE.Vector3(0, 1, 0);
const _c = new THREE.Color();

interface Sheep { x: number; z: number; yaw: number; passed: boolean; wander: number; phase: number }

export class SheepFenceHerd implements System {
  static anchor = { x: CX, z: CZ, r: 150 };
  private group = new THREE.Group();
  private herd: Herd | null = null; // real animals (AnimalKit) in place of the boxes; ?animals=0 = boxes
  private disposed = false;
  private sheep: Sheep[] = [];
  private bodies!: InstBatch;
  private heads!: InstBatch;
  private gapRings: ReturnType<typeof inst.add>[] = [];
  private startRing: ReturnType<typeof inst.add> | null = null;
  private fenceGeo: THREE.BufferGeometry | null = null;
  private running = false;
  private flock = 0;
  private left = RUN_TIME;
  private passed = 0;
  private checkAcc = 0;
  private scatterCd = 0;
  private missCd = 0;
  private flockPause = 0;
  private idleT = 0;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 9 };

  constructor(private game: Game) {
    (game as any).sheepFenceHerd = this;
    this.group.name = 'sheep-fence-herd';
    game.gfx.scene.add(this.group);
    this.buildFences();
    this.buildDressing();
    this.resetFlock(0);
    this.bodies = inst.batch('box', SHEEP, { owner: this.group });
    this.heads = inst.batch('box', SHEEP, { owner: this.group });
    this.herd = dress(this.bodies, 'sheep', { owner: this.group, y: -0.55, ground: true, also: [this.heads] });
    this.startRing = inst.add('ring', { x: STALL_X, y: 0, z: STALL_Z, scale: 2.2, color: 0xffd23f, owner: this.group });
    for (let i = 0; i < FLOCKS; i++) {
      const gx = this.penCenter(i);
      this.gapRings.push(inst.add('ring', { x: gx, y: 0, z: FENCE_Z, scale: 2.4, color: 0x7fe7ff, owner: this.group }));
    }
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffe9a8;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    try { game.hud.region('bc').appendChild(this.hud); } catch { /* hud optional */ }
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
  }

  private ground(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* flat fallback */ }
    return 79.5;
  }

  private penCenter(i: number): number {
    const edges = [WEST_X, ...DIVIDERS, EAST_X];
    return (edges[i] + edges[i + 1]) / 2;
  }

  private penEdges(i: number): [number, number] {
    const edges = [WEST_X, ...DIVIDERS, EAST_X];
    return [edges[i], edges[i + 1]];
  }

  private buildFences() {
    const parts: THREE.BufferGeometry[] = [];
    const post = (x: number, z: number) => {
      const g = new THREE.BoxGeometry(0.28, 1.25, 0.28).toNonIndexed();
      g.translate(x, this.ground(x, z) + 0.62, z);
      parts.push(g);
    };
    const rail = (x0: number, z0: number, x1: number, z1: number, y: number) => {
      const len = Math.hypot(x1 - x0, z1 - z0);
      if (len < 0.5) return;
      const g = new THREE.BoxGeometry(len, 0.14, 0.14).toNonIndexed();
      const y0 = this.ground(x0, z0) + y;
      g.rotateY(-Math.atan2(z1 - z0, x1 - x0));
      g.translate((x0 + x1) / 2, y0, (z0 + z1) / 2);
      parts.push(g);
    };
    const run = (x0: number, z0: number, x1: number, z1: number, gaps: [number, number][] = []) => {
      const len = Math.hypot(x1 - x0, z1 - z0);
      const steps = Math.max(2, Math.round(len / 3.2));
      for (let k = 0; k <= steps; k++) {
        const t = k / steps, x = x0 + (x1 - x0) * t, z = z0 + (z1 - z0) * t;
        const inGap = gaps.some(([a, b]) => {
          const v = Math.abs(x1 - x0) > Math.abs(z1 - z0) ? x : z;
          return v > a && v < b;
        });
        if (!inGap) post(x, z);
      }
      const segs: [number, number, number, number][] = [];
      let cur: [number, number] | null = null;
      for (let k = 0; k <= steps; k++) {
        const t = k / steps, x = x0 + (x1 - x0) * t, z = z0 + (z1 - z0) * t;
        const v = Math.abs(x1 - x0) > Math.abs(z1 - z0) ? x : z;
        const blocked = gaps.some(([a, b]) => v > a && v < b);
        if (!blocked && !cur) cur = [x, z];
        if (blocked && cur) { segs.push([cur[0], cur[1], x, z]); cur = null; }
      }
      if (cur) segs.push([cur[0], cur[1], x1, z1]);
      for (const [ax, az, bx, bz] of segs) { rail(ax, az, bx, bz, 0.55); rail(ax, az, bx, bz, 1.05); }
    };
    run(WEST_X, NORTH_Z, EAST_X, NORTH_Z);
    run(WEST_X, SOUTH_Z, EAST_X, SOUTH_Z);
    run(WEST_X, NORTH_Z, WEST_X, SOUTH_Z);
    run(EAST_X, NORTH_Z, EAST_X, SOUTH_Z);
    for (const d of DIVIDERS) run(d, NORTH_Z, d, FENCE_Z);
    const gapDefs: [number, number][] = [];
    for (let i = 0; i < FLOCKS; i++) gapDefs.push([this.penCenter(i) - GAP_HALF, this.penCenter(i) + GAP_HALF]);
    run(WEST_X, FENCE_Z, EAST_X, FENCE_Z, gapDefs);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.fenceGeo = geo;
    const mesh = new THREE.Mesh(geo, mats.std({ color: 0x9a7a4e, roughness: 0.9 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
  }

  private buildDressing() {
    const y = this.ground(STALL_X, STALL_Z);
    props.add(this.group, 'stall', { x: STALL_X, z: STALL_Z, rotY: 0.15, text: 'SHEEP HERD', color: 0x7ac74f });
    props.add(this.group, 'lamp', { x: STALL_X + 3.4, z: STALL_Z - 1.2, rotY: 0.4 });
    props.add(this.group, 'neon', { x: STALL_X + 1.2, y: y + 4.2, z: STALL_Z - 1.6, text: 'HERD', color: 0x7fe7ff });
    props.add(this.group, 'crates', { x: STALL_X - 3.6, z: STALL_Z + 1.4, rotY: -0.3, color: 0xb98a4a });
    props.add(this.group, 'barrels', { x: STALL_X + 3.8, z: STALL_Z + 1.8, rotY: 0.2, color: 0x3f7a4a });
  }

  private resetFlock(i: number) {
    const [wx, ex] = this.penEdges(i);
    this.sheep.length = 0;
    for (let k = 0; k < SHEEP; k++) {
      const x = wx + 4 + ((k * 37) % Math.max(8, Math.floor(ex - wx - 8)));
      this.sheep.push({
        x, z: NORTH_Z + 8 + (k % 5) * 6 + (k % 3), yaw: (k % 6) - 2.5, passed: false,
        wander: k * 1.7, phase: k * 0.9,
      });
    }
    this.passed = 0;
  }

  start() {
    if (this.running || this.disposed) return;
    const h = this.game.gfx.timeOfDay;
    if (h < 9 || h >= 18) { this.game.hud.toast('HERDING CLOSED', 'Sheep work 09:00-18:00'); return; }
    if (this.game.player.vehicle || this.game.dead) return;
    this.running = true;
    this.flock = 0;
    this.left = RUN_TIME;
    this.flockPause = 0;
    this.checkAcc = 0;
    this.resetFlock(0);
    this.game.bus.emit('mission', { kind: 'start', id: 'sheep-fence-herd', text: 'Move 4 flocks through the fence gaps' });
    this.game.hud.toast('HERDING', 'Walk behind the bunch - chase the front and they scatter');
  }

  stop() {
    if (!this.running) return;
    this.running = false;
    this.setHud('');
  }

  busy(): boolean { return this.running; }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private endRun(ok: boolean) {
    this.running = false;
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'sheep herding' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'sheep-fence-herd' });
      this.game.hud.toast('FLOCKS MOVED', `+${PAY.job} dollars`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'sheep-fence-herd' });
      this.game.hud.toast('HERDING OVER', 'The flock scattered too far');
    }
    this.setHud('');
  }

  private stepFlock(dt: number) {
    const p = this.game.player.position;
    const [wx, ex] = this.penEdges(this.flock);
    const gapX = this.penCenter(this.flock);
    let cx = 0, cz = 0;
    for (const s of this.sheep) { cx += s.x; cz += s.z; }
    cx /= SHEEP; cz /= SHEEP;
    for (let i = 0; i < SHEEP; i++) {
      const s = this.sheep[i];
      let vx = 0, vz = 0;
      const dxp = s.x - p.x, dzp = s.z - p.z;
      const d2p = dxp * dxp + dzp * dzp;
      if (d2p < 100 && d2p > 0.01) {
        const d = Math.sqrt(d2p);
        const flee = (10 - d) / 10;
        vx += (dxp / d) * 5.2 * flee;
        vz += (dzp / d) * 5.2 * flee;
      }
      vx += (cx - s.x) * 0.22;
      vz += (cz - s.z) * 0.22;
      const dGap = Math.hypot(gapX - s.x, FENCE_Z - s.z);
      if (dGap < 20 && !s.passed) { vx += (gapX - s.x) * 0.35; vz += (FENCE_Z - s.z) * 0.35; }
      if (!this.running || s.passed) {
        s.wander += dt * 0.4;
        vx += Math.sin(s.wander * 2.1 + s.phase) * 0.55;
        vz += Math.cos(s.wander * 1.7 + s.phase) * 0.55;
      }
      const len = Math.hypot(vx, vz) || 1;
      const speed = Math.min(len, this.running && d2p < 100 ? 4.6 : 1.1);
      const nx = s.x + (vx / len) * speed * dt;
      const nz = s.z + (vz / len) * speed * dt;
      const wantSouth = nz > s.z && s.z < FENCE_Z && nz > FENCE_Z;
      const inGap = Math.abs(nx - gapX) <= GAP_HALF;
      let blocked = false;
      if (s.z < FENCE_Z && !inGap && nz > FENCE_Z - 0.6) { blocked = true; }
      if (s.z > FENCE_Z && nz < FENCE_Z + 0.6 && Math.abs(s.x - gapX) > GAP_HALF) { blocked = true; }
      if (blocked) {
        this.missBlocked = true;
        s.x = Math.max(wx + 2, Math.min(ex - 2, nx));
        s.z = Math.max(NORTH_Z + 2, Math.min(FENCE_Z - 0.8, nz));
      } else {
        s.x = Math.max(wx + 2, Math.min(ex - 2, nx));
        s.z = Math.max(NORTH_Z + 2, Math.min(SOUTH_Z - 1.5, nz));
      }
      if (!inGap && s.z < FENCE_Z && Math.abs(s.x - (wx > 0 ? wx : wx)) >= 0) {
        if (s.x < wx + 2) s.x = wx + 2;
        if (s.x > ex - 2) s.x = ex - 2;
      }
      if (!s.passed && s.z > FENCE_Z + 1) { s.passed = true; this.passed++; }
      if (!s.passed && s.z > FENCE_Z + 0.5 && wantSouth) { /* crossing, not yet counted */ }
      if (speed > 0.1) {
        const target = Math.atan2(vx / len, vz / len);
        let off = target - s.yaw;
        off = Math.atan2(Math.sin(off), Math.cos(off));
        s.yaw += off * Math.min(1, dt * 6);
      }
    }
  }

  private missBlocked = false;

  private checkFlock() {
    if (!this.running) return;
    const p = this.game.player.position;
    let scatter = false, miss = false;
    for (const s of this.sheep) {
      if (s.passed) continue;
      const dx = s.x - p.x, dz = s.z - p.z;
      if (dx * dx + dz * dz < 36 && p.z > s.z + 1.5) scatter = true;
      if (Math.abs(s.z - FENCE_Z) < 1.6 && Math.abs(s.x - this.penCenter(this.flock)) > GAP_HALF && Math.hypot(p.x - s.x, p.z - s.z) < 14) miss = true;
    }
    if (scatter && this.scatterCd <= 0) {
      this.scatterCd = 6;
      this.left -= 10;
      this.game.hud.toast('SCATTERED', 'Chasing the front pushes them back -10s');
    }
    if (miss && this.missCd <= 0 && this.missBlocked) {
      this.missCd = 8;
      this.left -= 10;
      this.game.hud.toast('GAP MISS', 'Steer the bunch toward the gap -10s');
    }
    this.missBlocked = false;
  }

  private drawSheep(t: number) {
    for (let i = 0; i < SHEEP; i++) {
      const s = this.sheep[i];
      const y = this.ground(s.x, s.z);
      const bob = Math.sin(t * 5 + s.phase) * 0.04;
      _q.setFromAxisAngle(_up, s.yaw);
      _p.set(s.x, y + 0.55 + bob, s.z);
      _s.set(1.15, 0.65, 0.62);
      _m.compose(_p, _q, _s);
      this.bodies.setMatrixAt(i, _m);
      const hx = s.x + Math.sin(s.yaw) * 0.75, hz = s.z + Math.cos(s.yaw) * 0.75;
      _p.set(hx, y + 0.72 + bob, hz);
      _s.set(0.36, 0.34, 0.42);
      _m.compose(_p, _q, _s);
      this.heads.setMatrixAt(i, _m);
    }
    this.bodies.handles.forEach((h, i) => h.setColor(i % 3 === 0 ? 0xd8d0c0 : i % 3 === 1 ? 0xffffff : 0xc9bfa8));
    this.heads.handles.forEach((h) => h.setColor(0x4a4038));
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { if (this.running) this.setHud(''); return; }
    const p = this.game.player.position;
    const inHours = this.game.gfx.timeOfDay >= 9 && this.game.gfx.timeOfDay < 18;
    if (!this.running && inHours && !this.game.player.vehicle && !this.game.dead && (p.x - STALL_X) ** 2 + (p.z - STALL_Z) ** 2 < 36) {
      (this.game as any).interact?.offer({
        id: 'sheep-fence-herd-start', x: STALL_X, y: 1, z: STALL_Z, r: 5, priority: 3,
        label: `Herd the sheep - 4 flocks, ${PAY.job} dollars`,
        act: () => this.start(),
      });
    }
    if (this.running) {
      this.left -= dt;
      this.scatterCd -= dt; this.missCd -= dt;
      if (this.left <= 0) { this.endRun(false); return; }
      if (this.flockPause > 0) {
        this.flockPause -= dt;
      } else {
        this.stepFlock(Math.min(dt, 0.05));
        this.checkAcc += dt;
        if (this.checkAcc >= 0.1) { this.checkAcc = 0; this.checkFlock(); }
      }
      if (this.passed >= SHEEP) {
        if (this.flock >= FLOCKS - 1) { this.endRun(true); return; }
        this.flock++;
        this.flockPause = 1.5;
        this.game.hud.toast(`FLOCK ${this.flock} MOVED`, `${FLOCKS - this.flock} to go - walk behind the bunch`);
        this.resetFlock(this.flock);
      }
      const secs = Math.max(0, Math.ceil(this.left));
      this.setHud(`HERD FLOCK ${this.flock + 1}/${FLOCKS} - ${this.passed}/${SHEEP} through - ${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')} left`);
      this.game.frameBlips.push(this.blip);
      for (let i = 0; i < FLOCKS; i++) this.gapRings[i].setVisible(i === this.flock);
      this.drawSheep(this.game.time);
    } else {
      this.idleT += dt;
      this.stepFlock(Math.min(dt, 0.05));
      for (const r of this.gapRings) r.setVisible(true);
      this.drawSheep(this.game.time);
    }
  }

  debug() {
    const peds = (this.game as any).pedestrians?.peds as unknown[] | undefined;
    return { active: this.running, visible: this.group.visible, flock: this.flock, passed: this.passed, left: Math.ceil(this.left), sheep: SHEEP, pedestrians: peds?.length ?? 0 };
  }

  dispose() {
    this.disposed = true;
    this.herd?.dispose();
    this.running = false;
    this.setHud('');
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    if (this.fenceGeo) this.fenceGeo.dispose();
    this.bodies?.dispose();
    this.heads?.dispose();
    this.startRing?.remove();
    for (const r of this.gapRings) r.remove();
    this.hud?.remove();
    this.game.gfx.scene.remove(this.group);
    delete (this.game as any).sheepFenceHerd;
  }
}

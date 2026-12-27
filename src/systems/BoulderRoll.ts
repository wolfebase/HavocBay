import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge, takeUpTo } from '../core/Wallet';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = 1910, CZ = -1644;
const TOP_Z = -1658, BOT_Z = -1630;
const HALF_W = 6;
const RUN_LEN = 240;
const NEAR = 300;

const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _p = new THREE.Vector3();
const _s = new THREE.Vector3();
const _axis = new THREE.Vector3();
const _c = new THREE.Color();

interface Boulder { x: number; z: number; vx: number; vz: number; roll: number; state: 'rest' | 'rolling' | 'sunk' | 'gone'; sinkT: number; dirty: boolean; slot: number; }
interface Pit { x: number; z: number; filled: boolean; ring: ReturnType<typeof inst.add>; disc: ReturnType<typeof inst.add>; }

export class BoulderRoll implements System {
  static anchor = { x: CX, z: CZ, r: 80 };
  private group = new THREE.Group();
  private disposed = false;
  private boulders: Boulder[] = [];
  private batch!: InstBatch;
  private pits: Pit[] = [];
  private miners: CharacterModel[] = [];
  private minerSpots: { x: number; z: number; t: number }[] = [];
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip = { x: CX, z: CZ, color: '#ffb13f', size: 9 };
  private active = false;
  private left = 0;
  private pitsHit = 0;
  private pushId = 0;
  private pushHits = 0;
  private aim = 0;
  private open = false;
  private geoList: THREE.BufferGeometry[] = [];

  constructor(private game: Game) {
    (game as any).boulderRoll = this;
    this.group.name = 'boulder-roll';
    this.game.gfx.scene.add(this.group);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.build();
    this.resetBoulders();
    this.spawnMiners();
    this.loadBest();
  }

  private yAt(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* fallback */ }
    return 64.3;
  }

  private downhill(x: number, z: number, out: { dx: number; dz: number }): void {
    const d = 3;
    out.dx = this.yAt(x - d, z) - this.yAt(x + d, z);
    out.dz = this.yAt(x, z - d) - this.yAt(x, z + d);
    const len = Math.hypot(out.dx, out.dz) || 1;
    out.dx /= len; out.dz /= len;
  }

  private build() {
    const slope = { dx: 0, dz: 1 };
    this.downhill(CX, CZ, slope);
    const downX = slope.dx, downZ = slope.dz;
    const topX = CX - downX * 14, topZ = CZ - downZ * 14;
    const botX = CX + downX * 14, botZ = CZ + downZ * 14;
    // valley channel: floor strip + two berm walls + pit rims, merged per colour
    const parts: { g: THREE.BufferGeometry; hex: number }[] = [];
    const pushBox = (hex: number, x: number, y: number, z: number, sx: number, sy: number, sz: number, ry = 0) => {
      const g = new THREE.BoxGeometry(sx, sy, sz).toNonIndexed();
      if (ry) g.rotateY(ry);
      g.translate(x, y, z); parts.push({ g, hex });
    };
    pushBox(0x6b6257, CX, this.yAt(CX, CZ) - 0.25, CZ, HALF_W * 2 + 2, 0.5, 34);
    for (const side of [-1, 1]) {
      for (let i = 0; i < 5; i++) {
        const t = -14 + i * 7;
        const x = CX + (downX * t - downZ * side * (HALF_W + 0.8));
        const z = CZ + (downZ * t + downX * side * (HALF_W + 0.8));
        pushBox(0x7d7263, x, this.yAt(x, z) + 0.7, z, 3.4, 1.4, 4.4, Math.atan2(downX, downZ));
      }
    }
    // pit positions: five staggered along the lower two thirds
    const pitDefs: [number, number][] = [[-3.4, -6], [3.2, -2], [-1.2, 2], [3.6, 6], [-3.2, 10]];
    for (const [lx, lz] of pitDefs) {
      const x = CX + downX * lz - downZ * lx;
      const z = CZ + downZ * lz + downX * lx;
      const y = this.yAt(x, z);
      const rim = new THREE.TorusGeometry(1.9, 0.28, 8, 18).toNonIndexed();
      rim.rotateX(Math.PI / 2); rim.translate(x, y + 0.18, z); parts.push({ g: rim, hex: 0x8a7d68 });
      const ring = inst.add('ring', { x, y: y + 0.12, z, scale: 2.3, color: 0xffb13f, owner: this.group });
      const disc = inst.add('disc', { x, y: y + 0.08, z, scale: 1.7, color: 0x1a140e, owner: this.group });
      this.pits.push({ x, z, filled: false, ring, disc });
    }
    // merge by colour into one mesh each
    const byHex = new Map<number, THREE.BufferGeometry[]>();
    for (const p of parts) { const a = byHex.get(p.hex) ?? []; a.push(p.g); byHex.set(p.hex, a); }
    for (const [hex, geos] of byHex) {
      const merged = mergeGeometries(geos, false);
      geos.forEach((g) => g.dispose());
      if (!merged) continue;
      this.geoList.push(merged);
      const mesh = new THREE.Mesh(merged, mats.std({ color: hex, roughness: 0.95 }));
      mesh.receiveShadow = true; mesh.castShadow = false;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    // boulders: one shared irregular rock, one InstBatch of 4
    const rock = new THREE.IcosahedronGeometry(1.15, 1);
    const pos = rock.attributes.position;
    for (let i = 0; i < pos.count; i++) {
      const f = 0.86 + ((i * 37) % 10) * 0.028;
      pos.setXYZ(i, pos.getX(i) * f, pos.getY(i) * f * 0.9, pos.getZ(i) * f);
    }
    rock.computeVertexNormals();
    inst.defineKind('boulder-roll-rock', rock, mats.std({ color: 0x8d8578, roughness: 0.95, flatShading: true }));
    this.batch = inst.batch('boulder-roll-rock', 4, { owner: this.group, color: 0xffffff });
    // dress: stall at top, barriers at the mouth, lamp + floodlight
    const stallY = this.yAt(topX, topZ);
    props.add(this.group, 'stall', { x: topX, z: topZ, y: stallY, rotY: Math.atan2(downX, downZ) + Math.PI, text: 'BOULDER ROLL\nENTRY 40', color: 0xffb13f });
    for (const side of [-1, 1]) {
      const bx = botX - downZ * side * (HALF_W + 2), bz = botZ + downX * side * (HALF_W + 2);
      props.add(this.group, 'barrier', { x: bx, z: bz, y: this.yAt(bx, bz), rotY: Math.atan2(downX, downZ) });
      props.add(this.group, 'barrier', { x: bx - downX * 3, z: bz - downZ * 3, y: this.yAt(bx - downX * 3, bz - downZ * 3), rotY: Math.atan2(downX, downZ) });
    }
    const lx = topX - downZ * (HALF_W + 2.5), lz = topZ + downX * (HALF_W + 2.5);
    props.add(this.group, 'lamp', { x: lx, z: lz, y: this.yAt(lx, lz) });
    const fx = CX + downZ * (HALF_W + 2.5), fz = CZ - downX * (HALF_W + 2.5);
    props.add(this.group, 'floodlight', { x: fx, z: fz, y: this.yAt(fx, fz), rotY: Math.atan2(-downX, -downZ) });
    // aim arrow: shown behind the nearest rest boulder while a run is on
    this.aimArrow = inst.add('arrow', { x: CX, y: 66, z: TOP_Z, scale: 1.6, color: 0xffffff, owner: this.group });
    this.aimArrow.setVisible(false);
  }

  private aimArrow!: ReturnType<typeof inst.add>;

  private resetBoulders() {
    const slope = { dx: 0, dz: 1 }; this.downhill(CX, CZ, slope);
    const spots: [number, number][] = [[0, -12], [-4.2, -9], [4.2, -9], [0, -6.5]];
    for (let i = 0; i < 4; i++) {
      const [lx, lz] = spots[i];
      const x = CX + slope.dx * lz - slope.dz * lx;
      const z = CZ + slope.dz * lz + slope.dx * lx;
      this.boulders[i] = { x, z, vx: 0, vz: 0, roll: 0, state: 'rest', sinkT: 0, dirty: true, slot: i };
      this.placeBoulder(i);
    }
    for (const p of this.pits) { p.filled = false; p.ring.setColor(0xffb13f); p.ring.setVisible(true); }
  }

  private placeBoulder(i: number) {
    const b = this.boulders[i]; if (!b) return;
    _q.setFromAxisAngle(_axis.set(1, 0, 0), b.roll);
    _m.compose(_p.set(b.x, this.yAt(b.x, b.z) + 1.0, b.z), _q, _s.set(1, 1, 1));
    this.batch.setMatrixAt(i, _m);
    b.dirty = false;
  }

  private spawnMiners() {
    const spots: [number, number][] = [[-9, -12], [9, -8], [-10, 2], [10, 8]];
    for (let i = 0; i < 4; i++) {
      const [lx, lz] = spots[i];
      const m = new CharacterModel(MODELS[i % 2 ? 'woman' : 'man']);
      m.applyLook(randomLook('worker', i % 2 === 1, () => 0.15 + i * 0.13));
      m.object.position.set(CX + lx, this.yAt(CX + lx, CZ + lz), CZ + lz);
      m.object.rotation.y = i % 2 ? 2.4 : -0.8;
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.group.add(m.object);
      this.miners.push(m);
      this.minerSpots.push({ x: CX + lx, z: CZ + lz, t: Math.random() * 10 });
    }
  }

  private loadBest() {
    try { this.best = Number(JSON.parse(localStorage.getItem('havocbay-boulder-roll') ?? '{}').best) || 0; } catch { /* first run */ }
  }
  private best = 0;
  private saveBest() {
    try { localStorage.setItem('havocbay-boulder-roll', JSON.stringify({ best: this.best })); } catch { /* private mode */ }
  }

  private startRun() {
    if (this.active || !this.open) return;
    if (!charge(this.game, PAY.petty, 'boulder roll entry')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars needed`);
      return;
    }
    this.active = true; this.left = RUN_LEN; this.pitsHit = 0; this.pushId = 0; this.pushHits = 0; this.aim = 0;
    this.resetBoulders();
    this.game.bus.emit('mission', { kind: 'start', id: 'boulder-roll', text: 'Boulder Roll - 4 minutes' });
    this.game.hud.toast('BOULDER ROLL', 'Push a stone downhill - aim for a pit');
    this.game.bus.emit('bark', { text: 'Mind the valley - stones roll on their own!', position: _p.set(CX, 66, TOP_Z) });
  }

  private endRun(ok: boolean) {
    if (!this.active) return;
    this.active = false;
    this.aimArrow.setVisible(false);
    if (this.pitsHit >= 4) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'boulder roll - four pits' });
      this.game.hud.toast('FOUR PITS!', `+${PAY.job} dollars bonus`);
    }
    if (this.pitsHit > this.best) { this.best = this.pitsHit; this.saveBest(); }
    this.game.bus.emit('mission', { kind: ok ? 'pass' : 'fail', id: 'boulder-roll' });
    this.game.hud.toast(ok ? 'SHIFT DONE' : 'TIME UP', `${this.pitsHit} of 5 pits - best ${this.best}`);
    this.setHud('');
  }

  private pushBoulder(b: Boulder, px: number, pz: number) {
    const slope = { dx: 0, dz: 1 }; this.downhill(b.x, b.z, slope);
    let dx = b.x - px, dz = b.z - pz;
    const len = Math.hypot(dx, dz) || 1; dx /= len; dz /= len;
    if (dx * slope.dx + dz * slope.dz < 0.15) {
      this.game.hud.toast('BEHIND THE STONE', 'Stand uphill of the boulder');
      return;
    }
    // A/D aim trims the push line sideways
    const cos = Math.cos(this.aim), sin = Math.sin(this.aim);
    const rx = dx * cos - dz * sin, rz = dx * sin + dz * cos;
    const power = 9;
    b.vx = rx * power; b.vz = rz * power;
    b.state = 'rolling'; b.dirty = true;
    this.pushId++; this.pushHits = 0;
    this.aim = 0;
    (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/impactMetal_medium_001.ogg', { volume: 0.5, position: _p.set(b.x, 66, b.z) });
  }

  private scorePit(b: Boulder, pit: Pit) {
    b.state = 'sunk'; b.sinkT = 1.4; b.dirty = true;
    pit.filled = true; pit.ring.setColor(0x3cdc5a); pit.ring.setVisible(false);
    this.pitsHit++; this.pushHits++;
    this.game.bus.emit('cash', { amount: PAY.petty, reason: 'boulder in a pit' });
    this.game.hud.toast('IN THE PIT!', `+${PAY.petty} dollars`);
    if (this.pushHits >= 2) {
      this.game.bus.emit('cash', { amount: PAY.score, reason: 'boulder roll double-knock' });
      this.game.hud.toast('DOUBLE-KNOCK!', `+${PAY.score} dollars - one push, two pits`);
    }
    (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/impactSoft_medium_001.ogg', { volume: 0.6, position: _p.set(pit.x, 66, pit.z) });
    this.game.bus.emit('ping', { kind: 'checkpoint', threshold: 20, distance: 5, position: _p.set(pit.x, 66, pit.z) });
  }

  private loseBoulder(b: Boulder) {
    b.state = 'gone'; b.sinkT = 1.2; b.dirty = true;
    const took = takeUpTo(this.game, PAY.petty, 'boulder roll - stone lost');
    if (took > 0) this.game.hud.toast('STONE LOST', `-${took} dollars - it rolled past the valley`);
    else this.game.hud.toast('STONE LOST', 'It rolled past the valley');
  }

  private stepBoulders(d: number) {
    const slope = { dx: 0, dz: 1 };
    for (let i = 0; i < this.boulders.length; i++) {
      const b = this.boulders[i];
      if (b.state === 'sunk' || b.state === 'gone') {
        b.sinkT -= d;
        if (b.state === 'sunk') _m.compose(_p.set(b.x, this.yAt(b.x, b.z) + 1.0 - (1.4 - b.sinkT) * 1.2, b.z), _q.identity(), _s.set(1, 1, 1));
        if (b.sinkT <= 0) { const slot = b.slot; this.resetBoulders(); this.placeBoulder(slot); }
        continue;
      }
      if (b.state !== 'rolling') continue;
      this.downhill(b.x, b.z, slope);
      const speed = Math.hypot(b.vx, b.vz);
      b.vx += slope.dx * 6.5 * d; b.vz += slope.dz * 6.5 * d;
      const fr = Math.max(0, 1 - 0.22 * d);
      b.vx *= fr; b.vz *= fr;
      b.x += b.vx * d; b.z += b.vz * d;
      // valley walls: bounce back inside (lateral unit = (-dz, dx))
      const lx = -(b.x - CX) * slope.dz + (b.z - CZ) * slope.dx;
      if (Math.abs(lx) > HALF_W) {
        const excess = Math.abs(lx) - HALF_W;
        b.x -= Math.sign(lx) * excess * -slope.dz; b.z -= Math.sign(lx) * excess * slope.dx;
        const vn = -b.vx * slope.dz + b.vz * slope.dx;
        b.vx += 1.5 * vn * slope.dz; b.vz -= 1.5 * vn * slope.dx;
        b.dirty = true;
      }
      // knock other boulders loose
      for (let j = 0; j < this.boulders.length; j++) {
        if (j === i) continue;
        const o = this.boulders[j];
        if (o.state !== 'rest') continue;
        const ddx = o.x - b.x, ddz = o.z - b.z;
        const dist = Math.hypot(ddx, ddz);
        if (dist < 2.5 && dist > 0.01) {
          o.state = 'rolling';
          o.vx = (ddx / dist) * Math.max(4, speed * 0.7);
          o.vz = (ddz / dist) * Math.max(4, speed * 0.7);
          o.dirty = true;
          this.game.hud.toast('CHAIN REACTION', 'The stone knocked another loose');
          (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/impactMetal_heavy_001.ogg', { volume: 0.6, position: _p.set(o.x, 66, o.z) });
        }
      }
      // pits
      for (const pit of this.pits) {
        if (pit.filled) continue;
        if ((pit.x - b.x) ** 2 + (pit.z - b.z) ** 2 < 2.9) { this.scorePit(b, pit); break; }
      }
      if (b.state !== 'rolling') continue;
      // past the valley
      const along = (b.x - CX) * slope.dx + (b.z - CZ) * slope.dz;
      if (along > 20 || along < -20 || speed < 0.4) {
        if (along > 20) this.loseBoulder(b);
        else if (speed < 0.4) { b.state = 'rest'; b.vx = 0; b.vz = 0; }
        b.dirty = true;
      }
      if (b.state === 'rolling') {
        const sp = Math.hypot(b.vx, b.vz) || 1;
        b.roll += (sp / 1.15) * d;
        _axis.set(-b.vz / sp, 0, b.vx / sp);
        _q.setFromAxisAngle(_axis, b.roll);
        _m.compose(_p.set(b.x, this.yAt(b.x, b.z) + 1.0, b.z), _q, _s.set(1, 1, 1));
        this.batch.setMatrixAt(i, _m);
        b.dirty = false;
      }
    }
  }

  private nearestRest(px: number, pz: number): Boulder | null {
    let bestB: Boulder | null = null, bestD = 36;
    for (const b of this.boulders) {
      if (b.state !== 'rest') continue;
      const d = (b.x - px) ** 2 + (b.z - pz) ** 2;
      if (d < bestD) { bestD = d; bestB = b; }
    }
    return bestB;
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const near = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { this.setHud(''); return; }
    this.open = this.game.gfx.timeOfDay >= 10 && this.game.gfx.timeOfDay < 19;
    const p = this.game.player.position;
    const d = Math.min(dt, 0.05);
    // miners idle near the top
    if ((cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < 120 * 120) {
      for (let i = 0; i < this.miners.length; i++) {
        const m = this.miners[i], spot = this.minerSpots[i];
        spot.t -= d;
        if (spot.t <= 0) {
          spot.t = 4 + Math.random() * 4;
          m.object.rotation.y += (Math.random() - 0.5) * 1.6;
          m.play('idle', 0.2);
        }
        m.update(d);
      }
    }
    if (!this.active) {
      this.aimArrow.setVisible(false);
      if (this.open && !this.game.player.vehicle && !this.game.dead) {
        const slope = { dx: 0, dz: 1 }; this.downhill(CX, CZ, slope);
        const topX = CX - slope.dx * 14, topZ = CZ - slope.dz * 14;
        if ((p.x - topX) ** 2 + (p.z - topZ) ** 2 < 49) {
          ((this.game as any).interact?.offer({
            id: 'boulder-roll-entry', x: topX, y: this.yAt(topX, topZ) + 1, z: topZ, r: 7, priority: 3,
            label: `Boulder Roll - entry ${PAY.petty} dollars`,
            act: () => this.startRun(),
          }));
          this.setHud('Boulder Roll - stones, pits, 4 minutes');
        } else this.setHud('');
      } else this.setHud('');
      return;
    }
    // run timer
    this.left -= d;
    if (this.left <= 0) { this.endRun(this.pitsHit >= 4); return; }
    this.stepBoulders(d);
    const target = this.nearestRest(p.x, p.z);
    if (target && !this.game.player.vehicle && !this.game.dead) {
      this.aim += this.game.input.axis('KeyA', 'KeyD') * d * 1.6;
      this.aim = Math.max(-0.9, Math.min(0.9, this.aim));
      this.aimArrow.setVisible(true);
      this.aimArrow.set(target.x, this.yAt(target.x, target.z) + 1.4, target.z, 1.6);
      this.aimArrow.setColor(0xffb13f);
      ((this.game as any).interact?.offer({
        id: 'boulder-roll-push', x: target.x, y: this.yAt(target.x, target.z) + 1, z: target.z, r: 6, priority: 4,
        label: 'Push the boulder downhill',
        act: () => this.pushBoulder(target, p.x, p.z),
      }));
    } else this.aimArrow.setVisible(false);
    this.setHud(`Boulder Roll ${this.pitsHit}/5 pits - ${Math.ceil(this.left)}s left`);
    this.game.frameBlips.push(this.blip);
  }

  busy() { return this.active; }

  debug() {
    return { active: this.active, visible: this.group.visible, pitsHit: this.pitsHit, left: Math.ceil(this.left), open: this.open, best: this.best };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.setHud('');
    this.aimArrow.remove();
    for (const pit of this.pits) { pit.ring.remove(); pit.disc.remove(); }
    this.batch.dispose();
    this.miners.length = 0;
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh && (m as any).geometry) (m as any).geometry.dispose(); });
    for (const g of this.geoList) g.dispose();
    this.geoList.length = 0;
    this.game.gfx.scene.remove(this.group);
    this.hud?.remove();
    delete (this.game as any).boulderRoll;
  }
}

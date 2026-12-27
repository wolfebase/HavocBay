import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';

const CX = -171, CZ = 974;          // pond centre
const STALL_X = -159, STALL_Z = 974; // shore, 12 m east of the pond centre
const NEAR = 300;
const ROUND_S = 300;
const NEED_SKIPS = 3;
const NEED_THROWS = 4;
const PENALTY_S = 10;

// Throw table: each throw advances one step. Speed climbs, angle flattens -
// fast and flat skips, but too fast bounces straight back out.
const SPEEDS = [9, 11, 13, 15, 17, 19, 21, 23];
const ANGLES = [16, 14, 12, 10, 8, 7, 6, 5]; // degrees

export class StoneSkipAngle implements System {
  static anchor = { x: CX, z: CZ, r: 150 };
  private group = new THREE.Group();
  private disposed = false;
  private groundY = 0;
  private waterY = 0.2;
  private stone: THREE.Mesh;
  private stoneMat = mats.unique({ color: 0x9aa0a8, roughness: 0.7, metalness: 0.1 });
  private marks: InstBatch;
  private startRing: InstHandle;
  private blip: Blip = { x: STALL_X, z: STALL_Z, color: '#7fd4ff', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private stoneGeo: THREE.BufferGeometry;

  // round state
  private running = false;
  private left = 0;
  private goodThrows = 0;
  private throws = 0;
  private step = 0;
  private bestSkips = 0;

  // flying stone
  private flying = false;
  private sx = 0; private sy = 0; private sz = 0;
  private vx = 0; private vy = 0; private vz = 0;
  private skips = 0;
  private bounceOut = false;
  private markIdx = 0;

  constructor(private game: Game) {
    (game as any).stoneSkipAngle = this;
    this.group.name = 'stone-skip-angle';
    this.game.gfx.scene.add(this.group);
    try {
      const g = this.game.city.heightAt(STALL_X, STALL_Z);
      if (Number.isFinite(g)) this.groundY = g;
    } catch { /* flat fallback */ }
    this.waterY = this.groundY + 0.15;
    this.build();
    this.stoneGeo = new THREE.CylinderGeometry(0.22, 0.22, 0.05, 18);
    this.stone = new THREE.Mesh(this.stoneGeo, this.stoneMat);
    this.stone.castShadow = false;
    this.stone.position.set(STALL_X, this.groundY + 0.05, STALL_Z);
    this.group.add(this.stone);
    this.marks = inst.batch('ring', 6, { owner: this.group, base: new THREE.Matrix4().makeScale(1.1, 1, 1.1) });
    this.marks.count = 0;
    this.startRing = inst.add('ring', { x: STALL_X, y: this.groundY + 0.06, z: STALL_Z, scale: 1.4, color: 0x7fd4ff, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#bfeaff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
  }

  private build() {
    const gy = this.groundY, wy = this.waterY;
    // pond disc + reed ring, merged into one mesh per material
    const pond = new THREE.Mesh(new THREE.CircleGeometry(30, 40).rotateX(-Math.PI / 2), mats.basic({ color: 0x2a6f9e }));
    pond.position.set(CX, wy, CZ);
    pond.receiveShadow = true;
    this.group.add(pond);
    const parts: THREE.BufferGeometry[] = [];
    const reedMat = mats.std({ color: 0x4a7a3a, roughness: 0.9 });
    for (let i = 0; i < 26; i++) {
      const a = (i / 26) * Math.PI * 2;
      const r = 27.5 + ((i * 37) % 5) * 0.5;
      const g = new THREE.CylinderGeometry(0.06, 0.1, 1.1 + ((i * 13) % 7) * 0.12, 5).toNonIndexed();
      g.translate(CX + Math.cos(a) * r, wy + 0.45, CZ + Math.sin(a) * r);
      parts.push(g);
    }
    const merged = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (merged) {
      const reeds = new THREE.Mesh(merged, reedMat);
      reeds.castShadow = false;
      this.group.add(reeds);
    }
    // shore dressing: one stall, one lamp, one SKIP neon, a crate and a bench
    props.add(this.group, 'stall', { x: STALL_X, y: gy, z: STALL_Z, rotY: -Math.PI / 2, text: 'STONE SKIP', color: 0x35b6ff });
    props.add(this.group, 'lamp', { x: STALL_X + 3.4, y: gy, z: STALL_Z + 2.2, color: 0xffd98a });
    props.add(this.group, 'neon', { x: STALL_X - 1, y: gy + 3.4, z: STALL_Z + 2.4, text: 'SKIP', color: 0x35e0ff });
    props.add(this.group, 'crates', { x: STALL_X + 2.6, y: gy, z: STALL_Z - 2.6, rotY: 0.4, color: 0x8a6a40 });
    props.add(this.group, 'bench', { x: STALL_X + 4.2, y: gy, z: STALL_Z - 1.4, rotY: -0.3, color: 0x6a4a2a });
  }

  private open(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= 10 && h < 18;
  }

  private raining(): boolean {
    const w = (this.game as any).weather;
    return !!w && (w.raining === true || w.name === 'rain' || w.name === 'storm' || (typeof w.cur?.rain === 'number' && w.cur.rain > 0.3));
  }

  private wind(): { x: number; z: number } {
    const w = (this.game as any).weather?.wind;
    if (w && typeof w.x === 'number' && typeof w.z === 'number') return w;
    return { x: 0, z: 0 };
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  busy(): boolean { return this.running; }

  private throwStone() {
    if (this.flying) return;
    const speed = SPEEDS[this.step];
    const ang = (ANGLES[this.step] * Math.PI) / 180;
    const w = this.wind();
    this.sx = STALL_X - 1.2; this.sy = this.waterY + 1.2; this.sz = STALL_Z;
    this.vx = -Math.cos(ang) * speed + w.x * 0.35;
    this.vy = Math.sin(ang) * speed;
    this.vz = w.z * 0.35;
    this.flying = true; this.skips = 0; this.bounceOut = false; this.markIdx = 0;
    this.marks.count = 0;
    this.throws++;
    if (!this.running && this.open()) {
      this.running = true; this.left = ROUND_S; this.goodThrows = 0; this.throws = 0; this.bestSkips = 0;
      this.game.bus.emit('mission', { kind: 'start', id: 'stone-skip-angle', text: 'Score 4 throws of 3 skips' });
      this.game.hud.toast('STONE SKIP', `4 throws of ${NEED_SKIPS} skips in ${ROUND_S / 60} minutes`);
    }
    this.step = (this.step + 1) % SPEEDS.length;
    this.game.hud.toast('THROW', `${Math.round(speed)} m/s at ${ANGLES[(this.step + SPEEDS.length - 1) % SPEEDS.length]} degrees`);
  }

  private endThrow() {
    this.flying = false;
    const good = this.skips >= NEED_SKIPS;
    if (good) {
      this.goodThrows++;
      this.game.hud.toast(`${NEED_SKIPS} SKIPS!`, `Throw ${this.goodThrows} of ${NEED_THROWS}`);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: { x: this.sx, y: this.waterY + 1, z: this.sz } });
      if (this.goodThrows >= NEED_THROWS) {
        this.running = false;
        this.game.bus.emit('mission', { kind: 'pass', id: 'stone-skip-angle' });
        this.game.bus.emit('cash', { amount: PAY.gig, reason: 'stone skip angle' });
        this.game.hud.toast('STONE SKIP CHAMPION', `+${PAY.gig} dollars`);
        this.setHud('');
        return;
      }
    } else if (this.bounceOut) {
      this.left = Math.max(0, this.left - PENALTY_S);
      this.game.hud.toast('BOUNCED OUT!', `Too fast - minus ${PENALTY_S} seconds`);
    } else {
      this.left = Math.max(0, this.left - PENALTY_S);
      this.game.hud.toast('SUNK', `Too steep or slow - minus ${PENALTY_S} seconds`);
    }
    if (this.left <= 0) this.stop(false);
  }

  stop(ok = true) {
    if (!this.running && !this.flying) return;
    this.flying = false; this.running = false;
    this.stone.position.set(STALL_X, this.groundY + 0.05, STALL_Z);
    if (!ok) this.game.bus.emit('mission', { kind: 'fail', id: 'stone-skip-angle' });
    this.setHud('');
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { this.setHud(''); return; }
    const d = Math.min(dt, 0.05);
    const p = this.game.player.position;
    const onFoot = !this.game.player.vehicle && !this.game.dead;
    const atShore = onFoot && (p.x - STALL_X) ** 2 + (p.z - STALL_Z) ** 2 < 36;
    if (atShore && this.open()) this.game.frameBlips.push(this.blip);
    if (atShore && this.open() && !this.flying) {
      const nextSpeed = SPEEDS[this.step], nextAng = ANGLES[this.step];
      const hint = nextAng <= 8 ? 'flat and quick' : nextAng <= 11 ? 'pretty flat' : 'steep';
      (this.game as any).interact?.offer({
        id: 'stone-skip-angle', x: STALL_X, y: 1, z: STALL_Z, r: 4, priority: 3,
        label: this.running
          ? `Throw - ${nextSpeed} m/s at ${nextAng} degrees (${hint}) - ${this.goodThrows}/${NEED_THROWS} throws`
          : `Throw a stone - ${nextSpeed} m/s at ${nextAng} degrees (${hint})`,
        act: () => this.throwStone(),
      });
    }
    if (this.running) {
      this.left -= d;
      if (this.left <= 0 && !this.flying) this.stop(false);
      else if (this.left <= 0) this.left = 0;
      const speed = SPEEDS[this.step], ang = ANGLES[this.step];
      this.setHud(`SKIP ${this.goodThrows}/${NEED_THROWS} throws - ${NEED_SKIPS} skips each - ${Math.ceil(this.left)}s left - next ${speed} m/s at ${ang} deg`);
    } else if (atShore && this.open()) {
      this.setHud(`Stone skip - ${SPEEDS[this.step]} m/s at ${ANGLES[this.step]} degrees next`);
    } else this.setHud('');

    if (!this.flying) {
      this.stone.position.set(STALL_X, this.groundY + 0.05 + Math.sin(this.game.time * 2.2) * 0.03, STALL_Z);
      this.stone.rotation.set(0, this.game.time * 0.8, 0);
      return;
    }
    // ballistic flight; skip check only on landing
    this.vy -= 9.8 * d;
    this.sx += this.vx * d; this.sy += this.vy * d; this.sz += this.vz * d;
    this.stone.position.set(this.sx, this.sy, this.sz);
    this.stone.rotation.x += d * 9; this.stone.rotation.z += d * 3;
    if (this.sy > this.waterY) return;
    // landing: judge by impact angle and horizontal speed
    const impactAng = (Math.atan2(Math.abs(this.vy), Math.hypot(this.vx, this.vz)) * 180) / Math.PI;
    const hSpeed = Math.hypot(this.vx, this.vz);
    const grip = this.raining() ? 0.78 : 1; // rain makes the surface slicker
    if (hSpeed > 20) {
      // too fast: bounces straight back out of the pond
      this.bounceOut = true;
      this.vy = Math.abs(this.vy) * 0.9 + 4;
      this.vx *= -0.55; this.vz *= -0.55;
      this.sy = this.waterY + 0.1;
      this.game.hud.toast('BOUNCED OUT!', 'Too fast - it pops back');
      (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/slide_001.ogg', { volume: 0.4, position: { x: this.sx, y: this.waterY + 1, z: this.sz } });
      this.endThrow();
      return;
    }
    if (impactAng < 12 && hSpeed >= 9) {
      // a flat, quick stone skips: reflect and lose energy
      this.skips++;
      this.bestSkips = Math.max(this.bestSkips, this.skips);
      this.vy = Math.abs(this.vy) * 0.38 * grip;
      this.vx *= 0.8; this.vz *= 0.8;
      this.sy = this.waterY + 0.1;
      this.game.hud.toast(`SKIP ${this.skips}`, this.skips >= NEED_SKIPS ? 'Three! Throw counted' : 'Flat and quick - keep it going');
      (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/thud_001.ogg', { volume: 0.45, position: { x: this.sx, y: this.waterY + 1, z: this.sz } });
      // drop a skip ring where it landed
      if (this.markIdx < 6) {
        const _m = new THREE.Matrix4().makeTranslation(this.sx, this.waterY + 0.06, this.sz);
        this.marks.setMatrixAt(this.markIdx, _m);
        this.markIdx++;
        this.marks.count = this.markIdx;
      }
      if (this.skips >= NEED_SKIPS) { this.endThrow(); return; }
      return;
    }
    // steep or slow: sinks
    this.sy = this.waterY - 0.1;
    this.stone.position.set(this.sx, this.sy, this.sz);
    this.endThrow();
  }

  debug() {
    return {
      active: this.running || this.flying,
      visible: this.group.visible,
      running: this.running, flying: this.flying, skips: this.skips,
      goodThrows: this.goodThrows, throws: this.throws, step: this.step,
      left: Math.round(this.left), bestSkips: this.bestSkips, open: this.open(),
      x: STALL_X, z: STALL_Z, waterY: this.waterY,
    };
  }

  dispose() {
    this.disposed = true;
    this.flying = false; this.running = false;
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.stoneGeo.dispose();
    this.stoneMat.dispose();
    this.marks.dispose();
    this.startRing.remove();
    this.hud?.remove();
    delete (this.game as any).stoneSkipAngle;
  }
}

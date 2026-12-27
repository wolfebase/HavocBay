/**
 * S593 - Sewer Drain Clearer: what comes up must go down. Six marked
 * manholes along z = 0 (x -146..146) over the existing sewer - no ladders
 * or tunnels are rebuilt. An interact offer starts a 3-minute drain shift:
 * hold at a flooded drain for 3 s to clear it, each clear pays PAY.petty,
 * clearing all 6 distinct drains pays PAY.job on top. Rain doubles every
 * payout but drains reflood twice as fast. One merged manhole kit, one ring
 * batch, six puddle discs; no work at all when no shift is live and the
 * player is far away.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { PAY } from '../systems/Bank';

const XS = [-146, -98, -33, 33, 98, 146];
const Z = 0;
const N = XS.length;
const SHIFT_LEN = 180;
const WORK_HOLD = 3;
const CLEAR_AT = 0.5; // flood level at which a drain is clearable again
const FILL_BASE = 1 / 45; // level per second; rain doubles it
const NEAR_DIST = 220;
const FAR_DIST = 600;

function paint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex);
  const n = g.attributes.position.count;
  const a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
const box = (x: number, y: number, z: number, sx: number, sy: number, sz: number, hex: number) =>
  paint(new THREE.BoxGeometry(sx, sy, sz).translate(x, y, z), hex);
const cyl = (x: number, y: number, z: number, r: number, h: number, hex: number, seg = 10) =>
  paint(new THREE.CylinderGeometry(r, r, h, seg).translate(x, y, z), hex);

export class SewerClearer implements System {
  static anchor = { x: 0, z: Z, r: 180 };
  private group = new THREE.Group();
  private rings!: InstBatch;
  private puddles: THREE.Mesh[] = [];
  private puddleMats: THREE.MeshStandardMaterial[] = [];
  private baseY = new Float32Array(N);
  private level = new Float32Array(N).fill(0.25);
  private clearedOnce = new Uint8Array(N);
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip = { x: -33, z: Z, color: '#39d98a', size: 9 };
  private tmpM = new THREE.Matrix4();
  private tmpC = new THREE.Color();
  private disposed = false;

  private shift = false;
  private shiftLeft = 0;
  private cleared = 0; // total clears this shift (re-clears count)
  private unique = 0; // distinct drains cleared this shift
  private bonusPaid = false;
  private cooldowns = new Float32Array(N); // per-drain re-offer guard after a clear

  constructor(private game: Game) {
    (game as any).sewerClearer = this;
    this.group.name = 'sewer-clearer';
    for (let i = 0; i < N; i++) {
      try { const y = game.city.heightAt(XS[i], Z); if (Number.isFinite(y)) this.baseY[i] = y; } catch { /* flat ground */ }
    }
    this.buildKit();
    this.buildPuddles();
    this.rings = inst.batch('ring', N, { owner: this.group, base: new THREE.Matrix4().makeScale(2.2, 1, 2.2), color: 0x39d98a });
    this.group.visible = false;
    game.gfx.scene.add(this.group);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#7df0b0;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
  }

  private buildKit() {
    const parts: THREE.BufferGeometry[] = [];
    for (let i = 0; i < N; i++) {
      const x = XS[i], y = this.baseY[i];
      parts.push(cyl(x, y + 0.06, Z, 1.15, 0.12, 0x3a3f45, 14)); // rim
      parts.push(cyl(x, y + 0.13, Z, 0.95, 0.08, 0x22262b, 14)); // cover
      for (let k = -2; k <= 2; k++) parts.push(box(x + k * 0.36, y + 0.18, Z, 0.13, 0.05, 1.7, 0x6a7078));
      parts.push(box(x, y + 0.18, Z, 1.9, 0.05, 0.13, 0x6a7078));
      parts.push(box(x, y + 0.18, Z, 0.13, 0.05, 1.9, 0x6a7078));
      // drain pipe stub sticking out of the curb, with a murky cap
      parts.push(paint(new THREE.CylinderGeometry(0.28, 0.28, 1.1, 10).rotateZ(Math.PI / 2).translate(x - 1.9, y + 0.28, Z), 0x555a60));
      parts.push(paint(new THREE.CylinderGeometry(0.32, 0.32, 0.12, 10).rotateZ(Math.PI / 2).translate(x - 2.48, y + 0.28, Z), 0x2e4a3a));
      // safety cone + sign post, offset so the ring stays readable
      const cx = x + 2.3;
      parts.push(paint(new THREE.ConeGeometry(0.32, 0.85, 10).translate(cx, y + 0.55, Z + 0.6), 0xff6a1a));
      parts.push(box(cx, y + 0.05, Z + 0.6, 0.55, 0.1, 0.55, 0xcc5a10));
      parts.push(box(x + 1.5, y + 0.85, Z - 0.9, 0.09, 1.7, 0.09, 0x8a8f96));
      parts.push(box(x + 1.5, y + 1.85, Z - 0.9, 1.1, 0.6, 0.08, 0xffd23f));
      parts.push(box(x + 1.5, y + 1.85, Z - 0.84, 0.7, 0.3, 0.03, 0x22262b));
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((p) => p.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.7, metalness: 0.5 }));
    mesh.name = 'sewer-clearer-kit';
    mesh.castShadow = false;
    mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false;
    mesh.updateMatrix();
    this.group.add(mesh);
  }

  private buildPuddles() {
    for (let i = 0; i < N; i++) {
      const mat = mats.unique({ color: 0x4a6b3a, roughness: 0.15, metalness: 0.05, transparent: true, opacity: 0.55, emissive: 0x1a2f12, emissiveIntensity: 0.4 });
      const m = new THREE.Mesh(new THREE.CircleGeometry(1.6, 20).rotateX(-Math.PI / 2), mat);
      m.position.set(XS[i], this.baseY[i] + 0.06, Z);
      m.name = 'sewer-clearer-puddle';
      m.renderOrder = 1;
      this.puddleMats.push(mat);
      this.puddles.push(m);
      this.group.add(m);
    }
  }

  private raining() { return (this.game as any).weather?.raining === true; }
  private mult() { return this.raining() ? 2 : 1; }

  private nearestDist(p: THREE.Vector3) {
    let best = 1e9;
    for (let i = 0; i < N; i++) {
      const d = (p.x - XS[i]) ** 2 + (p.z - Z) ** 2;
      if (d < best) best = d;
    }
    return Math.sqrt(best);
  }

  private startShift() {
    if (this.shift || this.disposed) return;
    this.shift = true;
    this.shiftLeft = SHIFT_LEN;
    this.cleared = 0;
    this.unique = 0;
    this.bonusPaid = false;
    this.clearedOnce.fill(0);
    this.level.fill(1);
    this.cooldowns.fill(0);
    this.game.bus.emit('mission', { kind: 'start', id: 'sewer-clearer', text: 'Drain shift: clear 6 flooded drains' });
    this.game.bus.emit('toast', { big: this.raining() ? 'RAINY DRAIN SHIFT!' : 'DRAIN SHIFT STARTED', small: this.raining() ? 'Double pay, drains fill twice as fast' : `Clear 6 drains in ${SHIFT_LEN} seconds` });
    this.ping('/assets/audio/kenney-interface-sounds/bong_001.ogg', -33);
  }

  private clearDrain(i: number) {
    if (!this.shift || this.level[i] < CLEAR_AT) return;
    this.level[i] = 0;
    this.cooldowns[i] = 0.6;
    const pay = PAY.petty * this.mult();
    this.cleared++;
    if (!this.clearedOnce[i]) { this.clearedOnce[i] = 1; this.unique++; }
    this.game.bus.emit('cash', { amount: pay, reason: 'drain cleared' });
    this.ping('/assets/audio/kenney-interface-sounds/click_001.ogg', XS[i]);
    if (!this.bonusPaid && this.unique >= N) {
      this.bonusPaid = true;
      const bonus = PAY.job * this.mult();
      this.game.bus.emit('cash', { amount: bonus, reason: 'all drains cleared' });
      this.game.bus.emit('toast', { big: 'ALL DRAINS CLEAR!', small: `Bonus ${bonus} dollars - shift bonus` });
    } else {
      this.game.bus.emit('toast', { big: 'DRAIN CLEAR!', small: `+${pay} dollars - ${this.unique}/${N} drains` });
    }
  }

  private endShift(pass: boolean) {
    this.shift = false;
    this.shiftLeft = 0;
    this.game.bus.emit('mission', { kind: pass ? 'pass' : 'fail', id: 'sewer-clearer' });
    this.game.bus.emit('toast', { big: pass ? 'SHIFT COMPLETE' : 'SHIFT OVER', small: pass ? `Cleared ${this.cleared} drains - what comes up went down` : `Only ${this.unique}/${N} drains cleared in time` });
    this.level.fill(0.25);
    this.setHud('');
  }

  private ping(src: string, x: number) {
    try { (this.game as any).audio?.play(src, { volume: 0.5, position: new THREE.Vector3(x, 1, Z) }); } catch { /* no audio */ }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    if (dt <= 0 || this.disposed) return;
    const p = this.game.player.position;
    const near = this.nearestDist(p);
    // Perf: no shift and far away -> hide and do nothing.
    if (!this.shift && near > NEAR_DIST) {
      if (this.group.visible) { this.group.visible = false; this.setHud(''); }
      return;
    }
    if (this.shift && near > FAR_DIST) {
      // Timer still runs; visuals stay hidden until the player comes back.
      this.tickShift(dt);
      return;
    }
    this.group.visible = true;
    this.tickShift(dt);

    const onFoot = !this.game.player.vehicle && !this.game.dead;
    const inter = (this.game as any).interact as { offer?: (o: object) => void } | undefined;
    if (onFoot && inter?.offer) {
      if (!this.shift) {
        for (let i = 0; i < N; i++) {
          if (Math.hypot(p.x - XS[i], p.z - Z) < 4.5) {
            inter.offer({ id: `sewer-clearer-start-${i}`, x: XS[i], y: this.baseY[i] + 1, z: Z, r: 4.5, priority: 4,
              label: `Start drain shift - 6 drains, ${SHIFT_LEN}s${this.raining() ? ' (rain: double pay)' : ''}`, act: () => this.startShift() });
            break;
          }
        }
      } else {
        for (let i = 0; i < N; i++) {
          if (this.cooldowns[i] > 0 || this.level[i] < CLEAR_AT) continue;
          if (Math.hypot(p.x - XS[i], p.z - Z) < 4.5) {
            inter.offer({ id: `sewer-clearer-work-${i}`, x: XS[i], y: this.baseY[i] + 1, z: Z, r: 4.5, priority: 5, hold: WORK_HOLD,
              label: `Clear drain - hold ${WORK_HOLD}s, +${PAY.petty * this.mult()} dollars`, act: () => this.clearDrain(i) });
            break;
          }
        }
      }
    }
    // Ring batch + puddles: flooded = hot green pulse, clearable = amber, dry = dim.
    const t = this.game.time;
    for (let i = 0; i < N; i++) {
      const hot = this.shift && this.level[i] >= CLEAR_AT;
      const s = hot ? 1 + Math.sin(t * 4 + i * 1.3) * 0.12 : 1;
      this.tmpM.makeTranslation(XS[i], this.baseY[i] + 0.05, Z);
      this.rings.setMatrixAt(i, this.tmpM);
      this.rings.setColorAt(i, this.tmpC.set(hot ? 0xffd23f : this.level[i] > 0.15 ? 0x39d98a : 0x2a4a3a));
      const pud = this.puddles[i];
      pud.visible = this.level[i] > 0.12;
      const ps = 0.5 + this.level[i] * 1.15;
      pud.scale.set(ps, 1, ps * (0.8 + Math.sin(t * 2 + i) * 0.04));
      const pm = this.puddleMats[i];
      pm.opacity = 0.35 + this.level[i] * 0.4;
      pm.emissiveIntensity = hot ? 0.9 + Math.sin(t * 4 + i) * 0.3 : 0.35;
    }
    if (this.shift) {
      this.blip.x = XS[this.nextTarget()];
      this.game.frameBlips.push(this.blip);
    }
  }

  private nextTarget() {
    for (let i = 0; i < N; i++) if (this.level[i] >= CLEAR_AT) return i;
    return 0;
  }

  private tickShift(dt: number) {
    for (let i = 0; i < N; i++) if (this.cooldowns[i] > 0) this.cooldowns[i] -= dt;
    if (!this.shift) {
      // Idle shimmer only; drains stay half-flooded so the street reads wet.
      for (let i = 0; i < N; i++) if (this.level[i] < 0.25) this.level[i] += dt * 0.01;
      return;
    }
    this.shiftLeft -= dt;
    const fill = FILL_BASE * (this.raining() ? 2 : 1);
    for (let i = 0; i < N; i++) if (this.level[i] < 1) this.level[i] = Math.min(1, this.level[i] + fill * dt);
    this.setHud(`DRAIN SHIFT ${this.unique}/${N} cleared (${this.cleared} total) - ${Math.ceil(Math.max(0, this.shiftLeft))}s${this.raining() ? ' - RAIN: double pay' : ''}`);
    if (this.shiftLeft <= 0) this.endShift(this.unique >= N);
  }

  debug() {
    return {
      active: this.shift,
      visible: this.group.visible,
      shift: this.shift ? +this.shiftLeft.toFixed(1) : 0,
      cleared: this.cleared,
      unique: this.unique,
      raining: this.raining(),
    };
  }

  busy() { return this.shift; }

  dispose() {
    this.disposed = true;
    this.rings?.dispose();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh) { m.geometry.dispose(); if (this.puddleMats.includes(m.material as THREE.MeshStandardMaterial)) (m.material as THREE.Material).dispose(); }
    });
    this.hud?.remove();
    this.setHud('');
    delete (this.game as any).sewerClearer;
  }
}

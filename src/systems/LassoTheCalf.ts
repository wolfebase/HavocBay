import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from '../systems/Bank';
import { charge } from '../core/Wallet';

const CX = 1660, CZ = 555, HALF = 20; // pen centre, half-extent (40 x 40 m)
const NEAR = 300;
const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _e = new THREE.Euler();
const _v = new THREE.Vector3();
const _s = new THREE.Vector3();
const _c = new THREE.Color();

interface Calf {
  x: number; z: number; y: number; dir: number; speed: number;
  state: 'graze' | 'panic' | 'led' | 'caught';
  immuneT: number; panicT: number; jukeT: number; wanderT: number; moved: boolean;
}

function part(geo: THREE.BufferGeometry, hex: number, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0) {
  const g = geo.toNonIndexed();
  if (rx) g.rotateX(rx); if (ry) g.rotateY(ry); if (rz) g.rotateZ(rz);
  g.translate(x, y, z);
  const n = g.attributes.position.count;
  const col = new Float32Array(n * 3); _c.setHex(hex);
  for (let i = 0; i < n; i++) { col[i * 3] = _c.r; col[i * 3 + 1] = _c.g; col[i * 3 + 2] = _c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  return g;
}

export class LassoTheCalf implements System {
  static anchor = { x: CX, z: CZ, r: 80 };
  private group = new THREE.Group();
  private disposed = false;
  private gy = 78.8;
  private calves: Calf[] = [];
  private batch!: InstBatch;
  private rope!: THREE.Mesh;
  private ropeMat = mats.uniqueBasic({ color: 0xd8b06a, transparent: true, opacity: 0.95 });
  private ring!: InstHandle;
  private gateRing!: InstHandle;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip = { x: CX, z: CZ, color: '#ffb84d', size: 9 };
  private running = false;
  private elapsed = 0;
  private caughtCount = 0;
  private paid5 = false; private paidAll = false;
  private aim = 0; // radians from north (-z)
  private charging = false;
  private power = 0; // loop radius 0.6..1.9 m
  private swing = 0;
  private thrown = false;
  private throwX = 0; private throwZ = 0; private throwY = 0;
  private throwVX = 0; private throwVZ = 0; private throwVY = 0;
  private throwR = 1; private throwLife = 0;
  private flightDist = 0; private targetCalf = -1;

  constructor(private game: Game) {
    (game as any).lassoTheCalf = this;
    this.group.name = 'lasso-the-calf';
    try { const y = game.city.heightAt(CX, CZ); if (Number.isFinite(y)) this.gy = y; } catch { /* fallback */ }
    game.gfx.scene.add(this.group);
    this.build();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
  }

  private gyAt(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* slope fallback */ }
    return this.gy + (z - CZ) * 0.02;
  }

  private build() {
    // Fence: instanced posts + merged rails, one gate gap on the south side.
    const posts = inst.batch('pole', 40, { owner: this.group });
    const rails: THREE.BufferGeometry[] = [];
    const wood = mats.std({ color: 0x8a6a40, roughness: 0.9 });
    let pi = 0;
    for (let side = 0; side < 4; side++) {
      for (let i = 0; i < 10; i++) {
        const t = -HALF + i * 4;
        const x = side === 0 ? CX + t : side === 1 ? CX + t : side === 2 ? CX - HALF : CX + HALF;
        const z = side === 0 ? CZ - HALF : side === 1 ? CZ + HALF : side === 2 ? CZ + t : CZ + t;
        if (side === 1 && Math.abs(t) < 3) continue; // gate gap
        const y = this.gyAt(x, z);
        _m.makeScale(0.14, 1.5, 0.14); _m.setPosition(x, y, z);
        posts.setMatrixAt(pi++, _m);
        if (i > 0 && !(side === 1 && Math.abs(t) < 3)) {
          const px = side === 0 || side === 1 ? x - 4 : x;
          const pz = side === 0 || side === 1 ? z : z - 4;
          const g = new THREE.BoxGeometry(4.1, 0.12, 0.1).toNonIndexed();
          if (side === 2 || side === 3) g.rotateY(Math.PI / 2);
          g.translate((x + px) / 2, this.gyAt((x + px) / 2, (z + pz) / 2) + 1.05, (z + pz) / 2);
          rails.push(g);
          const g2 = new THREE.BoxGeometry(4.1, 0.12, 0.1).toNonIndexed();
          if (side === 2 || side === 3) g2.rotateY(Math.PI / 2);
          g2.translate((x + px) / 2, this.gyAt((x + px) / 2, (z + pz) / 2) + 0.6, (z + pz) / 2);
          rails.push(g2);
        }
      }
    }
    posts.count = pi;
    const railGeo = mergeGeometries(rails, false);
    rails.forEach((g) => g.dispose());
    if (railGeo) { const mesh = new THREE.Mesh(railGeo, wood); mesh.castShadow = false; mesh.receiveShadow = true; mesh.matrixAutoUpdate = false; mesh.updateMatrix(); this.group.add(mesh); }

    // Lasso post with a coiled rope, plus dressing.
    const postY = this.gyAt(CX - HALF - 2, CZ + HALF + 2);
    props.add(this.group, 'lamp', { x: CX - HALF - 2, z: CZ + HALF + 2, color: 0xffd27a });
    props.add(this.group, 'floodlight', { x: CX + HALF + 2, z: CZ - HALF - 2, color: 0xfff2c0 });
    props.add(this.group, 'stall', { x: CX, z: CZ + HALF + 4, rotY: Math.PI, text: 'LASSO THE CALF', color: 0xd8a02a });
    props.add(this.group, 'barrier', { x: CX - 4, z: CZ + HALF + 2, rotY: 0.15, color: 0xd8322a });
    props.add(this.group, 'barrier', { x: CX + 4, z: CZ + HALF + 2, rotY: -0.12, color: 0xd8322a });
    const coil = new THREE.Mesh(new THREE.TorusGeometry(0.45, 0.09, 8, 20).rotateX(-Math.PI / 2), mats.std({ color: 0xd8b06a, roughness: 0.9 }));
    coil.position.set(CX - HALF - 1, postY + 1.25, CZ + HALF + 1); coil.castShadow = false;
    this.group.add(coil);
    const post = new THREE.Mesh(new THREE.CylinderGeometry(0.09, 0.11, 1.3, 7), wood);
    post.position.set(CX - HALF - 1, postY + 0.65, CZ + HALF + 1); post.castShadow = false;
    this.group.add(post);

    // Rope loop: one torus, swung / thrown in update.
    this.rope = new THREE.Mesh(new THREE.TorusGeometry(1, 0.07, 8, 24), this.ropeMat);
    this.rope.visible = false; this.rope.castShadow = false;
    this.group.add(this.rope);

    // Calves: one instanced batch, vertex-coloured merged body.
    if (!inst.hasKind('lasso-calf')) {
      const parts: THREE.BufferGeometry[] = [];
      const body = new THREE.BoxGeometry(0.65, 0.62, 1.25);
      parts.push(part(body, 0xb07a45, 0, 0.82, 0));
      const head = new THREE.BoxGeometry(0.42, 0.42, 0.5);
      parts.push(part(head, 0x9a6538, 0, 1.05, 0.85));
      const snout = new THREE.BoxGeometry(0.3, 0.24, 0.22);
      parts.push(part(snout, 0xd8a97a, 0, 0.95, 1.18));
      const leg = new THREE.BoxGeometry(0.13, 0.55, 0.13);
      parts.push(part(leg, 0x8a5a30, -0.22, 0.28, 0.42));
      parts.push(part(leg, 0x8a5a30, 0.22, 0.28, 0.42));
      parts.push(part(leg, 0x8a5a30, -0.22, 0.28, -0.42));
      parts.push(part(leg, 0x8a5a30, 0.22, 0.28, -0.42));
      const tail = new THREE.BoxGeometry(0.08, 0.45, 0.08);
      parts.push(part(tail, 0x7a4e28, 0, 0.95, -0.68));
      const geo = mergeGeometries(parts, false)!;
      parts.forEach((g) => g.dispose());
      inst.defineKind('lasso-calf', geo, mats.std({ vertexColors: true, roughness: 0.85 }));
    }
    this.batch = inst.batch('lasso-calf', 6, { owner: this.group });
    const spots: [number, number][] = [[-12, -10], [8, -13], [-3, 6], [13, 8], [-14, 11], [2, -2]];
    for (let i = 0; i < 6; i++) {
      const x = CX + spots[i][0], z = CZ + spots[i][1];
      this.calves.push({ x, z, y: this.gyAt(x, z), dir: i * 1.1, speed: 0, state: 'graze', immuneT: 0, panicT: 0, jukeT: 0, wanderT: Math.random() * 3, moved: true });
      this.batch.setColorAt(i, _c.setHSL(0.07 + (i % 3) * 0.015, 0.45, 0.42 + (i % 2) * 0.12));
    }
    this.ring = inst.add('ring', { x: CX, y: this.gy + 0.08, z: CZ, scale: 2.2, color: 0xffb84d, owner: this.group });
    this.gateRing = inst.add('ring', { x: CX, y: this.gyAt(CX, CZ + HALF) + 0.08, z: CZ + HALF, scale: 2.6, color: 0xffd23f, owner: this.group });
  }

  private isOpen(): boolean { const h = this.game.gfx.timeOfDay; return h >= 8 && h < 18; }

  private start() {
    if (this.running || !this.isOpen()) return;
    if (!charge(this.game, PAY.petty, 'lasso the calf')) { this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars needed`); return; }
    this.running = true; this.elapsed = 0; this.caughtCount = 0; this.paid5 = false; this.paidAll = false;
    this.charging = false; this.thrown = false; this.aim = 0;
    for (const c of this.calves) { if (c.state === 'caught' || c.state === 'led') { c.state = 'graze'; c.x = CX + (Math.random() - 0.5) * 28; c.z = CZ + (Math.random() - 0.5) * 28; c.y = this.gyAt(c.x, c.z); } c.moved = true; }
    this.game.hud.toast('LASSO THE CALF', 'Hold E to swing, release to throw - A/D to aim');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.4, position: _v.set(CX, this.gy + 2, CZ) });
  }

  stop() { this.endRun(false); }
  cancel() { this.endRun(false); }
  abort() { this.endRun(false); }

  private endRun(won: boolean) {
    if (!this.running) return;
    this.running = false; this.charging = false; this.thrown = false;
    this.rope.visible = false;
    if (won) this.game.bus.emit('mission', { kind: 'pass', id: 'lasso-the-calf' });
    this.setHud('');
  }

  private throwRope() {
    const p = this.game.player.position;
    this.throwX = p.x; this.throwZ = p.z; this.throwY = p.y + 1.2;
    const dist = Math.max(8, Math.min(26, Math.hypot(CX - p.x, CZ - p.z)));
    const speed = 16 + this.power * 6;
    this.throwVX = Math.sin(this.aim) * speed; this.throwVZ = -Math.cos(this.aim) * speed;
    this.throwVY = 5.5 + this.power * 2;
    this.throwR = 0.6 + this.power * 1.3;
    this.throwLife = 1.6; this.flightDist = 0; this.thrown = true; this.charging = false;
    // Predict the landing and spook nearby calves - the dodge.
    const lx = p.x + Math.sin(this.aim) * dist, lz = p.z - Math.cos(this.aim) * dist;
    for (const c of this.calves) {
      if (c.state !== 'graze' || c.immuneT > 0) continue;
      if ((c.x - lx) ** 2 + (c.z - lz) ** 2 < 100) { c.dir = Math.atan2(c.x - lx, c.z - lz); c.speed = 6.5; c.jukeT = 1.4; }
    }
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/whoosh_001.ogg', { volume: 0.35, position: _v.set(p.x, p.y + 1, p.z) });
  }

  private resolveThrow(missed: boolean) {
    this.thrown = false; this.rope.visible = false;
    if (!missed) return;
    // Nearest eligible calf gets spooked for 10 s and immune for 15 s.
    let best = -1, bd = 1e9;
    for (let i = 0; i < this.calves.length; i++) {
      const c = this.calves[i];
      if (c.state !== 'graze' || c.immuneT > 0) continue;
      const d = (c.x - this.throwX) ** 2 + (c.z - this.throwZ) ** 2;
      if (d < bd) { bd = d; best = i; }
    }
    if (best >= 0) {
      const c = this.calves[best];
      c.state = 'panic'; c.panicT = 10; c.immuneT = 15; c.speed = 7;
      this.game.hud.toast('DODGED!', 'That calf is spooked - give it a breather');
    } else this.game.hud.toast('MISSED', 'No calf in the loop');
  }

  private catchCalf(i: number) {
    const c = this.calves[i];
    c.state = 'led'; c.speed = 3; c.dir = Math.atan2(CX - c.x, CZ - c.z);
    this.caughtCount++;
    this.game.bus.emit('cash', { amount: PAY.petty, reason: 'lasso catch' });
    this.game.hud.toast('CALF LASSOED!', `+${PAY.petty} dollars - ${this.caughtCount} of 6`);
    this.resolveThrow(false);
    if (this.caughtCount === 5 && !this.paid5) {
      this.paid5 = true;
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'five calves lassoed' });
      this.game.hud.toast('FIVE CALVES!', `Bonus ${PAY.job} dollars`);
    }
    if (this.caughtCount >= 6) {
      if (this.elapsed < 120 && !this.paidAll) {
        this.paidAll = true;
        this.game.bus.emit('cash', { amount: PAY.score, reason: 'all six calves fast' });
        this.game.hud.toast('ALL SIX - FAST!', `Bonus ${PAY.score} dollars`);
      }
      this.endRun(true);
    }
  }

  private stepCalves(d: number) {
    for (let i = 0; i < this.calves.length; i++) {
      const c = this.calves[i];
      c.immuneT = Math.max(0, c.immuneT - d);
      c.jukeT = Math.max(0, c.jukeT - d);
      if (c.state === 'panic') {
        c.panicT -= d;
        if (c.panicT <= 0) { c.state = 'graze'; c.speed = 0; }
        else {
          c.wanderT -= d;
          if (c.wanderT <= 0) { c.wanderT = 1 + Math.random(); c.dir += (Math.random() - 0.5) * 2.4; }
          this.moveCalf(c, d, 7);
        }
      } else if (c.state === 'led') {
        const tx = CX + Math.cos(i * 1.05) * 2.2, tz = CZ + Math.sin(i * 1.05) * 2.2;
        const dx = tx - c.x, dz = tz - c.z, dist = Math.hypot(dx, dz);
        if (dist < 0.7) { c.state = 'caught'; c.speed = 0; c.moved = true; }
        else { c.dir = Math.atan2(dx, dz); this.moveCalf(c, d, 3); }
      } else if (c.state === 'graze') {
        if (this.thrown && this.throwLife > 0.6 && this.throwLife < 1.3) {
          const dx = c.x - this.throwX, dz = c.z - this.throwZ, dist = Math.hypot(dx, dz);
          if (dist < 14 && dist > 0.01 && c.immuneT <= 0) {
            const want = Math.atan2(dx, dz);
            const off = Math.atan2(Math.sin(want - c.dir), Math.cos(want - c.dir));
            c.dir += off * Math.min(1, d * 4);
            this.moveCalf(c, d, 6.5);
            continue;
          }
        }
        c.wanderT -= d;
        if (c.wanderT <= 0) { c.wanderT = 2 + Math.random() * 4; c.dir += (Math.random() - 0.5) * 2; c.speed = Math.random() < 0.4 ? 1.2 : 0; }
        if (c.speed > 0) this.moveCalf(c, d, c.speed);
      }
      if (c.moved) {
        _e.set(0, c.dir, 0); _q.setFromEuler(_e);
        _m.compose(_v.set(c.x, c.y, c.z), _q, _s.set(1, 1, 1));
        this.batch.setMatrixAt(i, _m);
        c.moved = false;
      }
    }
  }

  private moveCalf(c: Calf, d: number, speed: number) {
    let nx = c.x + Math.sin(c.dir) * speed * d;
    let nz = c.z + Math.cos(c.dir) * speed * d;
    nx = Math.max(CX - HALF + 1.5, Math.min(CX + HALF - 1.5, nx));
    nz = Math.max(CZ - HALF + 1.5, Math.min(CZ + HALF - 1.5, nz));
    if (nx !== c.x || nz !== c.z) { c.x = nx; c.z = nz; c.y = this.gyAt(nx, nz); c.moved = true; }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  busy(): boolean { return this.running; }

  update(dt: number) {
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    this.gateRing.setVisible(near && this.isOpen() && !this.running);
    this.ring.setVisible(near && this.running);
    if (!near) return;
    if (dx * dx + dz * dz < 90000) this.game.frameBlips.push(this.blip);

    const p = this.game.player.position;
    const atGate = (p.x - CX) ** 2 + (p.z - (CZ + HALF)) ** 2 < 49;
    if (!this.running && this.isOpen() && !this.game.player.vehicle && !this.game.dead && atGate) {
      (this.game as any).interact?.offer({
        id: 'lasso-the-calf', x: CX, y: this.gy + 1, z: CZ + HALF, r: 7, priority: 3,
        label: `Lasso the calf - ${PAY.petty} dollars entry`,
        act: () => this.start(),
      });
    }

    // Idle calves still graze for the show camera.
    if (!this.running) { this.stepCalves(d); return; }

    this.elapsed += d;
    const left = Math.max(0, 240 - this.elapsed);
    if (left <= 0) { this.game.hud.toast('TIME UP', `${this.caughtCount} of 6 calves`); this.endRun(false); return; }

    // Aim + charge, only on foot inside the pen area.
    const inArea = (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 32 * 32;
    if (inArea && !this.game.player.vehicle && !this.game.dead && !this.thrown) {
      (this.game as any).interact?.offer({
        id: 'lasso-the-calf-throw', x: p.x, y: p.y + 1, z: p.z, r: 3, priority: 5, hold: 999,
        label: 'Hold to swing - release to throw', act: () => {},
      });
      this.aim = THREE.MathUtils.clamp(this.aim + this.game.input.axis('KeyA', 'KeyD') * 1.6 * d, -0.7, 0.7);
      const holding = this.game.input.down('KeyE');
      if (holding && !this.charging) { this.charging = true; this.power = 0; }
      if (this.charging) {
        if (holding) { this.power = Math.min(1, this.power + d / 1.1); this.swing += d * 9; }
        else { this.charging = false; this.throwRope(); }
      }
    } else if (this.charging) { this.charging = false; this.power = 0; }

    // Swinging loop in front of the player.
    if (this.charging && !this.thrown) {
      const r = 0.6 + this.power * 1.3;
      this.rope.visible = true;
      this.rope.position.set(p.x + Math.sin(this.aim + Math.sin(this.swing) * 0.25) * 1.6, p.y + 1.3 + Math.sin(this.swing * 0.7) * 0.15, p.z - Math.cos(this.aim + Math.sin(this.swing) * 0.25) * 1.6);
      this.rope.scale.setScalar(r);
      this.rope.rotation.set(Math.PI / 2.4, this.aim, 0);
    } else if (!this.thrown) this.rope.visible = false;

    // Flying loop.
    if (this.thrown) {
      this.throwLife -= d;
      this.throwX += this.throwVX * d; this.throwZ += this.throwVZ * d; this.throwY += this.throwVY * d;
      this.throwVY -= 12 * d;
      this.flightDist += Math.hypot(this.throwVX, this.throwVZ) * d;
      this.rope.visible = true;
      this.rope.position.set(this.throwX, Math.max(this.gy + 0.4, this.throwY), this.throwZ);
      this.rope.scale.setScalar(this.throwR);
      this.rope.rotation.set(Math.PI / 2, 0, this.flightDist * 6);
      for (let i = 0; i < this.calves.length; i++) {
        const c = this.calves[i];
        if (c.state !== 'graze' || c.immuneT > 0) continue;
        const ddx = c.x - this.throwX, ddz = c.z - this.throwZ;
        if (ddx * ddx + ddz * ddz < (this.throwR + 0.8) ** 2 && this.throwY < c.y + 1.6 && this.throwY > c.y + 0.2) { this.catchCalf(i); break; }
      }
      if (this.thrown && (this.throwLife <= 0 || this.throwY < this.gyAt(this.throwX, this.throwZ) + 0.25)) this.resolveThrow(true);
    }

    this.stepCalves(d);
    this.setHud(`LASSO ${this.caughtCount}/6 - ${Math.ceil(left)}s - ${this.charging ? 'release to throw' : 'hold E to swing, A/D to aim'}`);
  }

  debug() {
    return { active: this.running, visible: this.group.visible, caught: this.caughtCount, elapsed: Math.round(this.elapsed), open: this.isOpen(), thrown: this.thrown };
  }

  dispose() {
    this.disposed = true;
    this.running = false;
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.ropeMat.dispose();
    this.batch?.dispose();
    this.ring?.remove(); this.gateRing?.remove();
    this.hud?.remove();
    delete (this.game as any).lassoTheCalf;
  }
}

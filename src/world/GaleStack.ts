/**
 * Gale Stack - a tilting harbour crane on the pier beachfront at (262, 548).
 * The fun is: keep the crate pyramid on a platform that the wind keeps trying
 * to tip. Steer the lean back with A/D and W/S (phone stick), ride out the
 * gusts, dodge the gull, and bank your luck whenever you like: every second
 * kept and every crate left standing pays more, but the longer you wait the
 * more likely the whole stack goes over the side. Start costs 10 dollars.
 * One merged frame, one pivot for the platform, five crate meshes, one gull.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { crowd, type Crowd } from '../render/PeopleKit';
import { charge } from '../core/Wallet';

const CX = 262, CZ = 548;
const PLAT_Y = 5.1;
const RUN = 45, COST = 10;
const NEAR = 260;

const _v = new THREE.Vector3();

function flat(g: THREE.BufferGeometry): THREE.BufferGeometry {
  const n = g.index ? g.toNonIndexed() : g;
  n.deleteAttribute('uv');
  return n;
}
function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count;
  const c = new THREE.Color(hex);
  const a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
function part(geo: THREE.BufferGeometry, hex: number, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0): THREE.BufferGeometry {
  const n = flat(geo);
  if (rx) n.rotateX(rx);
  if (ry) n.rotateY(ry);
  if (rz) n.rotateZ(rz);
  n.translate(x, y, z);
  return tint(n, hex);
}

interface Crate { mesh: THREE.Mesh; state: 'held' | 'falling' | 'gone'; vx: number; vy: number; vz: number; spin: number; thr: number; }

export class GaleStack implements System {
  static anchor = { x: CX, z: CZ, r: 45 };
  private group = new THREE.Group();
  private pivot = new THREE.Group();
  private flagMat = mats.uniqueBasic({ color: 0xff7a26, side: THREE.DoubleSide });
  private flag!: THREE.Mesh;
  private gull = new THREE.Group();
  private crates: Crate[] = [];
  private ring: InstHandle;
  private warnRing: InstHandle;
  private folk: Crowd;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ffb03a', size: 8 };
  private disposed = false;
  private running = false;
  private elapsed = 0;
  private lean = { x: 0, z: 0 };
  private leanV = { x: 0, z: 0 };
  private windDir = 0.6;
  private gustT = 5;
  private gusting = 0;
  private swoopT = 9;
  private swoopPhase: 0 | 1 | 2 = 0; // 0 circle, 1 telegraph, 2 swoop away
  private swoopTimer = 0;
  private gullA = 0;
  private best = 0;
  private myGeos: THREE.BufferGeometry[] = [];
  private onDied = () => { if (!this.disposed && this.running) this.endRun(false, 'You went down'); };

  constructor(private game: Game) {
    (game as any).galeStack = this;
    this.group.name = 'gale-stack';
    this.game.gfx.scene.add(this.group);
    this.loadBest();
    this.buildFrame();
    this.buildPlatform();
    this.buildGull();
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 7, color: 0xffb03a, owner: this.group });
    this.warnRing = inst.add('ring', { x: CX, y: 0.08, z: CZ, scale: 3, color: 0xff4433, owner: this.group });
    this.warnRing.setVisible(false);
    props.add(this.group, 'stall', { x: CX - 8, z: CZ + 6, rotY: Math.PI, text: 'GALE STACK', color: 0xff8a26 });
    props.add(this.group, 'neon', { x: CX + 7.5, y: 4.2, z: CZ - 4.5, text: 'GALE\nSTACK', color: 0xff8a26 });
    props.add(this.group, 'lamp', { x: CX - 7, z: CZ - 6, color: 0xffe6a0 });
    props.add(this.group, 'lamp', { x: CX + 7, z: CZ + 6, color: 0xffe6a0 });
    props.add(this.group, 'barrels', { x: CX - 9, z: CZ - 3, color: 0x2f8f5b });
    for (let i = 0; i < 4; i++) props.add(this.group, 'cones', { x: CX - 5.5 + i * 3.7, z: CZ + 8.5, color: 0xff5a2a });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    this.folk = crowd('casual', 5, { owner: this.group });
    for (let i = 0; i < 5; i++) this.folk.setAt(i, CX - 4 + i * 2, 0, CZ + 6.8, Math.PI);
    game.bus.on('playerDied', this.onDied);
    const phone = (game as any).phone;
    if (phone && typeof phone.registerApp === 'function') phone.registerApp({
      key: 'galestack', name: 'GALE STACK', glyph: 'G', bg: '#c45a1a',
      rows: () => [
        { t: 'The tilting crane', s: this.running ? `Running - ${this.left()} crates left` : `Best ${this.best} dollars`, c: '#ffb03a' },
        { t: 'Start a run', s: `${COST} dollars`, act: () => { if (!this.running) this.start(); } },
      ],
    });
  }

  private loadBest() { try { this.best = Number(JSON.parse(localStorage.getItem('havocbay-gale-stack') ?? '{}').best) || 0; } catch { /* first run */ } }
  private saveBest() { try { localStorage.setItem('havocbay-gale-stack', JSON.stringify({ best: this.best })); } catch { /* private mode */ } }

  private buildFrame() {
    const parts: THREE.BufferGeometry[] = [];
    for (const sx of [-2.6, 2.6]) for (const sz of [-2.6, 2.6]) {
      parts.push(part(new THREE.CylinderGeometry(0.22, 0.3, PLAT_Y, 8), 0x5a626e, CX + sx, PLAT_Y / 2, CZ + sz));
      parts.push(part(new THREE.CylinderGeometry(0.16, 0.16, 3.9, 6), 0x454c56, CX + sx, PLAT_Y - 1.4, CZ + sz, Math.PI / 2, 0, sz > 0 ? 0.5 : -0.5));
    }
    parts.push(part(new THREE.CylinderGeometry(0.35, 0.45, 8.2, 10), 0x8a4a22, CX, 4.1, CZ - 3.4));
    parts.push(part(new THREE.BoxGeometry(7.5, 0.4, 0.7), 0x8a4a22, CX, 8.1, CZ - 3.4, 0, 0, 0));
    parts.push(part(new THREE.BoxGeometry(1.4, 1.6, 1.4), 0x3a3f46, CX + 3.4, 7.3, CZ - 3.4));
    parts.push(part(new THREE.CylinderGeometry(0.07, 0.07, 2.4, 6), 0x9aa2ad, CX, 9.3, CZ - 3.4));
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.myGeos.push(geo);
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.75, metalness: 0.35 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
    this.flag = new THREE.Mesh(new THREE.PlaneGeometry(1.7, 0.95), this.flagMat);
    this.myGeos.push(this.flag.geometry);
    this.flag.position.set(CX + 0.95, 10.1, CZ - 3.4);
    this.flag.castShadow = false;
    this.group.add(this.flag);
  }

  private buildPlatform() {
    this.pivot.position.set(CX, PLAT_Y, CZ);
    this.group.add(this.pivot);
    const slab = new THREE.Mesh(new THREE.BoxGeometry(6.4, 0.45, 6.4), mats.std({ color: 0x6b7a86, roughness: 0.6, metalness: 0.4 }));
    this.myGeos.push(slab.geometry);
    slab.position.y = 0;
    slab.castShadow = false; slab.receiveShadow = true;
    this.pivot.add(slab);
    const trim = new THREE.Mesh(new THREE.BoxGeometry(6.6, 0.18, 6.6), mats.basic({ color: 0xffb03a }));
    this.myGeos.push(trim.geometry);
    trim.position.y = -0.3;
    this.pivot.add(trim);
    const geo = new THREE.BoxGeometry(1.15, 1.15, 1.15);
    this.myGeos.push(geo);
    const cols = [0xa8743c, 0x8a5a2e, 0xb98a4a];
    const spots: [number, number, number, number][] = [
      [-1.2, 0.58, 0, 0.9], [0, 0.58, 0, 0.9], [1.2, 0.58, 0, 0.9],
      [-0.6, 1.73, 0, 0.72], [0.6, 1.73, 0, 0.72], [0, 2.88, 0, 0.55],
    ];
    this.crates = spots.map(([x, y, z, thr], i) => {
      const m = new THREE.Mesh(geo, mats.std({ color: cols[i % 3], roughness: 0.85 }));
      m.position.set(x, y, z);
      m.rotation.y = (i % 2) * 0.12;
      this.pivot.add(m);
      return { mesh: m, state: 'held' as const, vx: 0, vy: 0, vz: 0, spin: 0, thr };
    });
  }

  private buildGull() {
    const parts: THREE.BufferGeometry[] = [];
    parts.push(part(new THREE.SphereGeometry(0.32, 10, 8), 0xf2f2f2, 0, 0, 0));
    parts.push(part(new THREE.SphereGeometry(0.2, 8, 7), 0xffffff, 0, 0.18, 0.3));
    parts.push(part(new THREE.ConeGeometry(0.07, 0.28, 6), 0xffb03a, 0, 0.14, 0.55, Math.PI / 2));
    parts.push(part(new THREE.BoxGeometry(1.7, 0.07, 0.5), 0xe8e8e8, -0.8, 0.12, -0.1));
    parts.push(part(new THREE.BoxGeometry(1.7, 0.07, 0.5), 0xe8e8e8, 0.8, 0.12, -0.1));
    parts.push(part(new THREE.ConeGeometry(0.16, 0.6, 6), 0xd8d8d8, 0, -0.1, -0.55, -Math.PI / 2));
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.myGeos.push(geo);
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.9 }));
    mesh.castShadow = false;
    this.gull.add(mesh);
    this.gull.position.set(CX + 9, 9.5, CZ);
    this.group.add(this.gull);
  }

  private left(): number { let n = 0; for (const c of this.crates) if (c.state === 'held') n++; return n; }
  private payout(): number { return 20 + this.left() * 12 + Math.floor(this.elapsed * 1.5); }

  private start() {
    if (this.running || this.disposed) return;
    if (!charge(this.game, COST, 'Gale Stack')) { this.game.hud.toast('NOT ENOUGH CASH', `${COST} dollars needed`); return; }
    this.running = true; this.elapsed = 0;
    this.lean = { x: 0, z: 0 }; this.leanV = { x: 0, z: 0 };
    this.gustT = 4 + Math.random() * 3; this.gusting = 0;
    this.swoopT = 8 + Math.random() * 4; this.swoopPhase = 0; this.swoopTimer = 0;
    this.resetCrates();
    this.game.bus.emit('mission', { kind: 'start', id: 'gale-stack', text: 'Hold the stack on the tilting crane' });
    this.game.hud.toast('GALE STACK', 'Steer with A/D and W/S - bank anytime');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 2, CZ) });
  }

  private resetCrates() {
    const spots: [number, number, number][] = [[-1.2, 0.58, 0], [0, 0.58, 0], [1.2, 0.58, 0], [-0.6, 1.73, 0], [0.6, 1.73, 0], [0, 2.88, 0]];
    for (let i = 0; i < this.crates.length; i++) {
      const c = this.crates[i];
      c.state = 'held'; c.vx = c.vy = c.vz = c.spin = 0;
      c.mesh.visible = true;
      this.pivot.add(c.mesh);
      c.mesh.position.set(spots[i][0], spots[i][1], spots[i][2]);
      c.mesh.rotation.set(0, (i % 2) * 0.12, 0);
    }
  }

  private endRun(ok: boolean, why: string) {
    if (!this.running) return;
    this.running = false;
    this.setHud('');
    let pay = 0;
    if (ok) pay = this.payout();
    else if (this.left() > 0) pay = this.left() * 5;
    if (pay > 0) {
      this.game.bus.emit('cash', { amount: pay, reason: 'Gale Stack' });
      if (pay > this.best) { this.best = pay; this.saveBest(); }
    }
    this.game.bus.emit('mission', { kind: ok ? 'pass' : 'fail', id: 'gale-stack' });
    this.game.hud.toast(ok ? 'STACK BANKED' : why, pay > 0 ? `+${pay} dollars` : 'No pay this time');
    this.folk.act(-1, 'cheer');
    this.resetCrates();
    this.lean = { x: 0, z: 0 }; this.leanV = { x: 0, z: 0 };
    this.swoopPhase = 0; this.warnRing.setVisible(false);
  }

  private bank() { if (this.running) this.endRun(true, 'Banked'); }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    if (this.disposed) return;
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { this.setHud(''); return; }
    this.game.frameBlips.push(this.blip);
    const p = this.game.player.position;
    const pd2 = (p.x - CX) ** 2 + (p.z - CZ) ** 2;

    if (this.running) {
      if (this.game.player.vehicle || this.game.dead) { this.endRun(false, 'Run over'); return; }
      this.elapsed += d;
      if (this.elapsed >= RUN) { this.endRun(true, 'Survived'); return; }
      // wind + gusts
      this.windDir += d * 0.12;
      if (this.gusting > 0) this.gusting -= d;
      else { this.gustT -= d; if (this.gustT <= 0) { this.gusting = 2.2; this.gustT = 5 + Math.random() * 4; } }
      const strength = this.gusting > 0 ? 2.1 : 0.75;
      const wx = Math.sin(this.windDir) * strength, wz = Math.cos(this.windDir) * strength;
      const ax = this.game.input.axis('KeyA', 'KeyD');
      const az = this.game.input.axis('KeyS', 'KeyW');
      this.leanV.x += (wx * 0.5 - ax * 1.8 - this.lean.x * 1.3 - this.leanV.x * 0.85) * d;
      this.leanV.z += (wz * 0.5 - az * 1.8 - this.lean.z * 1.3 - this.leanV.z * 0.85) * d;
      this.lean.x += this.leanV.x * d;
      this.lean.z += this.leanV.z * d;
      const mag = Math.max(Math.abs(this.lean.x), Math.abs(this.lean.z)) + 0.5 * Math.min(Math.abs(this.lean.x), Math.abs(this.lean.z));
      // crates
      for (const c of this.crates) {
        if (c.state === 'held' && mag > c.thr) {
          c.state = 'falling';
          c.vx = this.lean.x * 4.5; c.vz = this.lean.z * 4.5; c.vy = 0.6;
          c.spin = (Math.random() - 0.5) * 4;
          c.mesh.getWorldPosition(_v);
          this.group.add(c.mesh);
          c.mesh.position.copy(_v);
          this.folk.act(-1, 'cheer');
          (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/drop_002.ogg', { volume: 0.45, position: new THREE.Vector3(CX, 2, CZ) });
        } else if (c.state === 'falling') {
          c.vy -= 18 * d;
          c.mesh.position.x += c.vx * d; c.mesh.position.y += c.vy * d; c.mesh.position.z += c.vz * d;
          c.mesh.rotation.x += c.spin * d; c.mesh.rotation.z += c.spin * 0.7 * d;
          if (c.mesh.position.y < 0.7) { c.state = 'gone'; c.mesh.visible = false; }
        }
      }
      if (this.left() === 0) { this.endRun(false, 'The stack went over'); return; }
      if (mag > 1.05) { this.endRun(false, 'Tipped over'); return; }
      // gull swoop
      if (this.swoopPhase === 0) {
        this.swoopT -= d;
        if (this.swoopT <= 0) { this.swoopPhase = 1; this.swoopTimer = 1.1; this.warnRing.setVisible(true); }
      } else if (this.swoopPhase === 1) {
        this.swoopTimer -= d;
        if (this.swoopTimer <= 0) {
          this.swoopPhase = 2; this.swoopTimer = 0.8;
          this.leanV.x += (Math.random() - 0.5) * 0.9; this.leanV.z += (Math.random() - 0.5) * 0.9;
          (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/impactSoft_heavy_001.ogg', { volume: 0.35, position: new THREE.Vector3(CX, 2, CZ) });
        }
      } else {
        this.swoopTimer -= d;
        if (this.swoopTimer <= 0) { this.swoopPhase = 0; this.swoopT = 9 + Math.random() * 4; this.warnRing.setVisible(false); }
      }
      const left = Math.ceil(RUN - this.elapsed);
      this.setHud(`${this.gusting > 0 ? 'GUST! ' : ''}STACK ${this.left()}/6 - ${left}s left - bank = ${this.payout()} dollars`);
      if (pd2 < 36 && !this.game.player.vehicle) {
        (this.game as any).interact?.offer({
          id: 'gale-stack-bank', x: CX, y: 1, z: CZ, r: 4, priority: 3,
          label: `Bank the stack - ${this.payout()} dollars`, act: () => this.bank(),
        });
      }
    } else {
      this.lean.x = Math.sin(this.game.time * 0.7) * 0.07;
      this.lean.z = Math.cos(this.game.time * 0.55) * 0.07;
      this.setHud('');
      if (pd2 < 36 && !this.game.player.vehicle && !this.game.dead) {
        (this.game as any).interact?.offer({
          id: 'gale-stack-start', x: CX, y: 1, z: CZ, r: 4, priority: 3,
          label: `Play GALE STACK - ${COST} dollars`, act: () => this.start(),
        });
      }
    }
    // platform + flag + gull
    this.pivot.rotation.z = -this.lean.x * 0.32;
    this.pivot.rotation.x = this.lean.z * 0.32;
    this.flag.rotation.y = this.windDir;
    this.gullA += d * 0.55;
    if (this.swoopPhase === 1) {
      this.gull.position.set(CX + Math.sin(this.gullA) * 4, PLAT_Y + 3.2, CZ + Math.cos(this.gullA) * 4);
      this.gull.rotation.y = Math.atan2(-Math.cos(this.gullA), -Math.sin(this.gullA));
    } else if (this.swoopPhase === 2) {
      this.gull.position.set(CX + Math.sin(this.gullA) * 8, 7.5, CZ + Math.cos(this.gullA) * 8);
      this.gull.rotation.y = Math.atan2(-Math.cos(this.gullA), -Math.sin(this.gullA));
    } else {
      this.gull.position.set(CX + Math.sin(this.gullA) * 10, 9.5 + Math.sin(this.game.time * 1.3) * 0.6, CZ + Math.cos(this.gullA) * 10);
      this.gull.rotation.y = Math.atan2(-Math.cos(this.gullA), -Math.sin(this.gullA));
    }
    for (let i = 0; i < 5; i++) this.folk.setAt(i, CX - 4 + i * 2, 0, CZ + 6.8, Math.PI);
  }

  busy(): boolean { return this.running; }

  debug() { return { active: this.running, visible: this.group.visible, crates: this.left(), best: this.best, lean: this.lean.x.toFixed(2) }; }

  dispose() {
    this.disposed = true;
    this.running = false;
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    this.flagMat.dispose();
    this.ring.remove();
    this.warnRing.remove();
    this.folk.dispose();
    this.hud?.remove();
    delete (this.game as any).galeStack;
  }
}

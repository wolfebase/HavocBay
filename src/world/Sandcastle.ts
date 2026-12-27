/**
 * S333 - The Tidewater Sandcastle Grand Prix. Outdoor build site on the sand
 * strip at (205, 410) between the z = 369 and z = 451 roads: judges' tent,
 * 4 marked build plots and a 2 m tide gauge. Press E at a plot to build a
 * castle in 6 parts (A/D to pick, hold E 2 s to pack), then defend it for
 * 60 s against crab waves and gull dive-bombs - hold E to shoo, stay on the
 * castle. 4+ points pays 150-350 dollars. The tide rises on a 240 s cycle
 * and washes an unfinished castle away. One merged kit + instanced parts +
 * one instanced creature mesh.
 */
import * as THREE from 'three';
import { mats } from '../render/Mats';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';

const CX = 205, CZ = 410;
const OPEN = 8, CLOSE = 19;
const BUILD_TIME = 300, DEFEND_TIME = 60, TIDE_CYCLE = 240;
const PART_NAMES = ['base', 'walls', 'turret', 'flag', 'moat', 'drawbridge'];
const PART_HEX = [0xe8c98a, 0xd9b26a, 0xe8c98a, 0xe23b2e, 0x37b6d9, 0x8a6a3a];
const PLOTS = [
  { x: 193, z: 402 }, { x: 217, z: 402 }, { x: 193, z: 418 }, { x: 217, z: 418 },
];
const TENT = { x: 205, z: 434 };
const GAUGE = { x: 228, z: 396 };
const MAX_CREATURES = 10;

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count, c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
const flat = (g: THREE.BufferGeometry) => { const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n; };
function part(g: THREE.BufferGeometry, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0, hex = 0xffffff) {
  g.rotateX(rx); g.rotateY(ry); g.rotateZ(rz); g.translate(x, y, z);
  return tint(flat(g), hex);
}
interface Creature { x: number; y: number; z: number; yaw: number; speed: number; kind: 'crab' | 'gull'; state: number; t: number; homeX: number; homeZ: number; }

export class Sandcastle implements System {
  private group = new THREE.Group();
  private kit!: THREE.Mesh;
  private parts!: THREE.InstancedMesh;
  private creatures!: THREE.InstancedMesh;
  private tidePlane!: THREE.Mesh;
  private flags!: THREE.Group;
  private lamp!: THREE.PointLight;
  private base = 0.18;
  private hint: HTMLDivElement; private hud: HTMLDivElement;
  private lastHint = ''; private lastHud = ''; private hudT = 0;
  private wasVisible = false; private announced = false;
  private built = [0, 0, 0, 0];
  private phase: 'idle' | 'build' | 'defend' = 'idle';
  private plot = -1; private sel = 0; private holdT = 0; private phaseT = 0;
  private points = 6; private offCd = 0; private wrongCd = 0; private warned = false;
  private wins = 0; private builtTotal = 0;
  private critters: Creature[] = [];
  private nextWave = 0;
  private mat = new THREE.Matrix4(); private quat = new THREE.Quaternion();
  private euler = new THREE.Euler(); private pos = new THREE.Vector3(); private scl = new THREE.Vector3();
  private tmp = new THREE.Color();

  constructor(private game: Game) {
    (game as any).sandcastle = this;
    try { const y = game.city.heightAt(CX, CZ); if (Number.isFinite(y)) this.base = y; } catch { /* flat fallback */ }
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffe9c8;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'position:fixed;left:50%;bottom:132px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:20px;font-weight:700;letter-spacing:2px;color:#fff;background:rgba(10,12,20,.72);border:2px solid #e8c98a;border-radius:10px;padding:8px 16px;pointer-events:none;opacity:0;z-index:30;text-align:center;white-space:pre';
    (document.getElementById('ui') ?? document.body).appendChild(this.hud);
    this.buildKit(); this.buildParts(); this.buildCreatures();
    this.lamp = new THREE.PointLight(0xffd9a0, 0, 45, 1.6);
    this.lamp.position.set(CX, 5, CZ);
    this.group.add(this.lamp);
    this.group.visible = false;
    game.gfx.scene.add(this.group);
    this.seedAmbient();
  }

  debug() {
    return {
      active: this.phase !== 'idle', visible: this.group.visible, plots: PLOTS.length,
      built: this.builtTotal, phase: this.phase, plot: this.plot, points: this.points,
      sel: this.sel, wins: this.wins, tide: +this.tideLevel().toFixed(2),
      creatures: this.critters.length,
    };
  }

  private tideLevel(): number {
    const t = ((this.game.time % TIDE_CYCLE) + TIDE_CYCLE) % TIDE_CYCLE;
    if (t < TIDE_CYCLE - 30) return 0.12 + 0.08 * Math.sin(t * 0.11);
    return 0.2 + 0.8 * ((t - (TIDE_CYCLE - 30)) / 30);
  }

  private buildKit() {
    const parts: THREE.BufferGeometry[] = [];
    const b = this.base;
    // sand pad with damp ring toward the sea (south)
    parts.push(part(new THREE.BoxGeometry(46, 0.3, 44), CX, b - 0.16, CZ, 0, 0, 0, 0xeed9a0));
    parts.push(part(new THREE.BoxGeometry(46, 0.06, 12), CX, b + 0.01, CZ + 16, 0, 0, 0, 0xc9a86a));
    // plot markers: flat rings + corner pegs
    for (const p of PLOTS) {
      parts.push(part(new THREE.TorusGeometry(4.4, 0.14, 7, 28), p.x, b + 0.08, p.z, Math.PI / 2, 0, 0, 0xf2b705));
      for (let i = 0; i < 4; i++) {
        const a = i * Math.PI / 2 + Math.PI / 4;
        parts.push(part(new THREE.CylinderGeometry(0.09, 0.09, 0.8, 6), p.x + Math.cos(a) * 4.4, b + 0.4, p.z + Math.sin(a) * 4.4, 0, 0, 0, 0xe23b2e));
      }
      // bucket + spade prop beside each plot
      parts.push(part(new THREE.CylinderGeometry(0.42, 0.34, 0.55, 10), p.x + 5.4, b + 0.28, p.z + 1.2, 0, 0, 0, 0x2f6fd6));
      parts.push(part(new THREE.BoxGeometry(0.1, 1.0, 0.1), p.x + 6.1, b + 0.5, p.z + 1.2, 0.35, 0, 0, 0x8a6a3a));
    }
    // judges' tent: 4 poles, striped peaked roof, table + flags
    for (const [dx, dz] of [[-2.6, -1.8], [2.6, -1.8], [-2.6, 1.8], [2.6, 1.8]])
      parts.push(part(new THREE.CylinderGeometry(0.09, 0.09, 2.6, 6), TENT.x + dx, b + 1.3, TENT.z + dz, 0, 0, 0, 0x555b66));
    for (let i = 0; i < 5; i++)
      parts.push(part(new THREE.BoxGeometry(6.2, 0.08, 1.15), TENT.x, b + 2.65, TENT.z - 2.2 + i * 1.1, 0, 0, 0, i % 2 ? 0xf2e8d5 : 0xe23b2e));
    parts.push(part(new THREE.BoxGeometry(2.6, 0.1, 1.0), TENT.x, b + 0.75, TENT.z - 1, 0, 0, 0, 0x8a6a3a));
    parts.push(part(new THREE.BoxGeometry(0.12, 0.1, 0.8), TENT.x, b + 0.82, TENT.z - 1, 0, 0, 0, 0xffe9b0));
    // tide gauge: pole, metre marks, red float
    parts.push(part(new THREE.CylinderGeometry(0.12, 0.12, 2.4, 8), GAUGE.x, b + 1.2, GAUGE.z, 0, 0, 0, 0xeeeeee));
    for (let i = 0; i < 5; i++)
      parts.push(part(new THREE.BoxGeometry(0.6, 0.06, 0.06), GAUGE.x + 0.3, b + 0.3 + i * 0.45, GAUGE.z, 0, 0, 0, 0xe23b2e));
    parts.push(part(new THREE.SphereGeometry(0.22, 8, 6), GAUGE.x, b + 0.45, GAUGE.z, 0, 0, 0, 0xe23b2e));
    // rope boundary + bunting posts
    for (let x = CX - 21; x <= CX + 21; x += 7) {
      parts.push(part(new THREE.CylinderGeometry(0.09, 0.09, 1.6, 6), x, b + 0.8, CZ - 21, 0, 0, 0, 0x8a6a3a));
      parts.push(part(new THREE.CylinderGeometry(0.09, 0.09, 1.6, 6), x, b + 0.8, CZ + 21, 0, 0, 0, 0x8a6a3a));
    }
    this.kit = new THREE.Mesh(mergeGeometries(parts, false)!, mats.std({ vertexColors: true, roughness: 0.85, metalness: 0.05, side: THREE.DoubleSide }));
    this.kit.name = 'sandcastle-kit'; this.kit.frustumCulled = false;
    this.group.add(this.kit);
    // fluttering flags (separate so they can wave)
    this.flags = new THREE.Group();
    const flagMat = mats.unique({ color: 0xffffff, side: THREE.DoubleSide, roughness: 0.7, emissive: 0x221100 });
    for (let i = 0; i < 6; i++) {
      const m = new THREE.Mesh(new THREE.PlaneGeometry(1.1, 0.55, 4, 1), flagMat.clone());
      m.material.color.setHex([0xe23b2e, 0xf2b705, 0x2fa84f, 0x2456d6, 0xff7a1a, 0x9b30ff][i]);
      m.position.set(CX - 17.5 + i * 7, b + 1.85, CZ - 21);
      this.flags.add(m);
    }
    this.group.add(this.flags);
    // tide water plane (south edge, rises with the tide)
    this.tidePlane = new THREE.Mesh(new THREE.PlaneGeometry(46, 10), mats.std({ color: 0x2a9ac2, transparent: true, opacity: 0.75, roughness: 0.2, metalness: 0.1 }));
    this.tidePlane.rotation.x = -Math.PI / 2;
    this.tidePlane.position.set(CX, b + 0.05, CZ + 26);
    this.tidePlane.frustumCulled = false;
    this.group.add(this.tidePlane);
  }

  private buildParts() {
    // one unit-box geometry; scale/offset per part kind in refreshParts
    this.parts = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), mats.std({ color: 0xffffff, roughness: 0.9 }), PLOTS.length * 6);
    this.parts.name = 'sandcastle-parts'; this.parts.frustumCulled = false;
    this.parts.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.group.add(this.parts);
  }

  private buildCreatures() {
    // merged body + two claws/beak blocks; colour + scale distinguish crab vs gull
    const body = new THREE.SphereGeometry(0.42, 10, 7);
    body.scale(1, 0.55, 1.35);
    const clawL = new THREE.BoxGeometry(0.22, 0.18, 0.42); clawL.translate(-0.55, 0, 0.3);
    const clawR = new THREE.BoxGeometry(0.22, 0.18, 0.42); clawR.translate(0.55, 0, 0.3);
    const geo = mergeGeometries([flat(body), flat(clawL), flat(clawR)], false)!;
    this.creatures = new THREE.InstancedMesh(geo, mats.std({ color: 0xffffff, roughness: 0.6 }), MAX_CREATURES);
    this.creatures.name = 'sandcastle-creatures'; this.creatures.frustumCulled = false;
    this.creatures.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.group.add(this.creatures);
  }

  private seedAmbient() {
    this.critters.length = 0;
    for (let i = 0; i < 5; i++)
      this.critters.push({ x: CX - 14 + i * 7, y: this.base, z: CZ + 14 - i * 2, yaw: i * 1.3, speed: 0.6, kind: 'crab', state: 0, t: i * 1.7, homeX: CX - 14 + i * 7, homeZ: CZ + 14 });
    for (let i = 0; i < 2; i++)
      this.critters.push({ x: CX - 10 + i * 20, y: this.base + 9, z: CZ - 12, yaw: 0, speed: 3, kind: 'gull', state: 0, t: i * 3, homeX: CX - 10 + i * 20, homeZ: CZ - 12 });
  }

  private refreshParts() {
    let idx = 0;
    for (let pi = 0; pi < PLOTS.length; pi++) {
      const p = PLOTS[pi];
      for (let k = 0; k < 6; k++) {
        const done = k < this.built[pi];
        const s = done ? 1 : 0.001;
        this.euler.set(0, 0, 0, 'YXZ'); this.quat.setFromEuler(this.euler);
        switch (k) {
          case 0: this.pos.set(p.x, this.base + 0.35, p.z); this.scl.set(7 * s, 0.7 * s, 7 * s); break; // base mound
          case 1: this.pos.set(p.x, this.base + 1.0, p.z); this.scl.set(6 * s, 0.6 * s, 6 * s); break; // walls ring slab
          case 2: this.pos.set(p.x, this.base + 1.9, p.z); this.scl.set(2.2 * s, 1.3 * s, 2.2 * s); break; // turret
          case 3: this.pos.set(p.x, this.base + 3.0, p.z); this.scl.set(0.12 * s, 1.4 * s, 0.12 * s); break; // flag pole
          case 4: this.pos.set(p.x, this.base + 0.12, p.z + 4.6); this.scl.set(8 * s, 0.24 * s, 1.6 * s); break; // moat front
          default: this.pos.set(p.x, this.base + 0.55, p.z + 4.0); this.scl.set(2 * s, 0.12 * s, 1.8 * s); break; // drawbridge
        }
        this.mat.compose(this.pos, this.quat, this.scl);
        this.parts.setMatrixAt(idx, this.mat);
        this.tmp.setHex(done ? PART_HEX[k] : 0x000000);
        this.parts.setColorAt(idx, this.tmp);
        idx++;
      }
    }
    this.parts.instanceMatrix.needsUpdate = true;
    if (this.parts.instanceColor) this.parts.instanceColor.needsUpdate = true;
  }

  private refreshCreatures() {
    for (let i = 0; i < MAX_CREATURES; i++) {
      const c = this.critters[i];
      if (!c) { this.scl.set(0.001, 0.001, 0.001); this.pos.set(0, -10, 0); this.quat.identity(); }
      else {
        this.euler.set(0, c.yaw, 0, 'YXZ'); this.quat.setFromEuler(this.euler);
        this.pos.set(c.x, c.y, c.z);
        const s = c.kind === 'gull' ? 1.35 : 1;
        this.scl.set(s, s, s);
      }
      this.mat.compose(this.pos, this.quat, this.scl);
      this.creatures.setMatrixAt(i, this.mat);
      this.creatures.setColorAt(i, this.tmp.setHex(c?.kind === 'gull' ? 0xf2f2f2 : 0xe0682e));
    }
    this.creatures.instanceMatrix.needsUpdate = true;
    if (this.creatures.instanceColor) this.creatures.instanceColor.needsUpdate = true;
  }

  private startBuild(pi: number) {
    const g = this.game;
    if (g.gfx.timeOfDay < OPEN || g.gfx.timeOfDay >= CLOSE) { g.bus.emit('toast', { big: 'GRAND PRIX CLOSED', small: `Open ${OPEN}:00-${CLOSE}:00` }); return; }
    if (this.built[pi] >= 6) { g.bus.emit('toast', { big: 'ALREADY BUILT', small: 'Defend it, or pick another plot' }); return; }
    this.phase = 'build'; this.plot = pi; this.sel = this.built[pi]; this.holdT = 0; this.phaseT = 0;
    this.hud.style.opacity = '1';
    g.bus.emit('toast', { big: 'BUILD!', small: 'A/D pick a part · hold E 2 s to pack it · stay near the plot' });
    g.frameBlips.push({ x: PLOTS[pi].x, z: PLOTS[pi].z, color: '#f2b705', size: 1.6 });
  }

  private endRun(reason: string, pay: number) {
    const g = this.game;
    this.phase = 'idle'; this.plot = -1; this.hud.style.opacity = '0';
    if (pay > 0) { g.bus.emit('cash', { amount: pay, reason: 'Sandcastle Grand Prix' }); this.wins++; }
    g.bus.emit('toast', { big: pay > 0 ? 'CASTLE HELD!' : 'CASTLE LOST', small: reason + (pay > 0 ? ` +${pay} dollars` : '') });
  }

  private spawnWave() {
    const p = PLOTS[this.plot]; if (!p) return;
    const spots: [number, number][] = [[p.x - 8, p.z + 5], [p.x + 8, p.z - 5]];
    for (const [x, z] of spots)
      if (this.critters.length < MAX_CREATURES - 2)
        this.critters.push({ x, y: this.base, z, yaw: 0, speed: 2.2 + this.nextWave * 0.3, kind: 'crab', state: 1, t: 0, homeX: x, homeZ: z });
    if (this.critters.length < MAX_CREATURES)
      this.critters.push({ x: p.x, y: this.base + 12, z: p.z - 9, yaw: 0, speed: 4, kind: 'gull', state: 1, t: 0, homeX: p.x, homeZ: p.z });
    this.nextWave++;
  }

  private updateBuild(dt: number) {
    const g = this.game, p = PLOTS[this.plot], pp = g.player.position;
    this.phaseT += dt;
    this.wrongCd = Math.max(0, this.wrongCd - dt);
    if (this.phaseT > BUILD_TIME) { this.endRun('Build time is up', 0); return; }
    if (Math.hypot(pp.x - p.x, pp.z - p.z) > 6) { this.endRun('You wandered off the plot', 0); return; }
    if (this.tideLevel() > 0.85) { this.endRun('The tide washed the castle away', 0); return; }
    if (g.input.pressed('KeyA')) this.sel = (this.sel + 5) % 6;
    if (g.input.pressed('KeyD')) this.sel = (this.sel + 1) % 6;
    const need = this.built[this.plot];
    if (need < 6) {
      if (g.input.down('KeyE')) {
        if (this.sel === need) {
          this.holdT += dt;
          if (this.holdT >= 2) {
            this.built[this.plot]++; this.builtTotal++;
            this.sel = Math.min(5, this.built[this.plot]);
            this.holdT = 0; this.refreshParts();
            g.bus.emit('toast', { big: `${PART_NAMES[need].toUpperCase()} PACKED!`, small: `${this.built[this.plot]}/6 parts` });
            if (this.built[this.plot] >= 6) {
              this.critters.length = 0;
              this.phase = 'defend'; this.phaseT = 0; this.points = 6; this.nextWave = 0; this.offCd = 0; this.warned = false;
              g.bus.emit('toast', { big: 'DEFEND IT!', small: 'Hold E to shoo crabs and gulls · stay on the castle for 60 s' });
            }
          }
        } else if (this.wrongCd <= 0) {
          this.wrongCd = 1.5; this.holdT = 0;
          g.bus.emit('toast', { big: 'WRONG PART!', small: `Next: ${PART_NAMES[need]} (A/D to pick)` });
        }
      } else this.holdT = 0;
    }
    this.pushHud(`BUILD ${this.built[this.plot]}/6 · next: ${PART_NAMES[need] ?? 'done'} (sel: ${PART_NAMES[this.sel]})\nHold E to pack · ${Math.max(0, Math.ceil(BUILD_TIME - this.phaseT))} s left · tide ${Math.round(this.tideLevel() * 100)}%`);
  }

  private updateDefend(dt: number) {
    const g = this.game, p = PLOTS[this.plot], pp = g.player.position;
    this.phaseT += dt;
    this.offCd = Math.max(0, this.offCd - dt);
    if (this.phaseT > DEFEND_TIME) {
      const pay = this.points >= 4 ? 150 + (this.points - 4) * 50 : 0;
      this.endRun(this.points >= 4 ? `Held with ${this.points} points` : `Only ${this.points} points left`, pay);
      if (pay > 0) { this.built[this.plot] = 0; this.refreshParts(); }
      return;
    }
    if (this.phaseT > DEFEND_TIME - 30 && !this.warned) {
      this.warned = true;
      g.bus.emit('toast', { big: 'TIDE IN 30 s!', small: 'Hold the castle — the water is coming' });
    }
    if (Math.hypot(pp.x - p.x, pp.z - p.z) > 5.2 && this.offCd <= 0) {
      this.offCd = 3; this.points = Math.max(0, this.points - 1);
      g.shake += 0.01;
      g.bus.emit('toast', { big: 'OFF THE CASTLE!', small: `-${1} point · ${this.points} left` });
    }
    if (this.nextWave < 3 && this.phaseT >= this.nextWave * 20) this.spawnWave();
    // creatures chase the castle
    for (const c of this.critters) {
      if (c.state !== 1) continue;
      const dx = p.x - c.x, dz = p.z - c.z, d = Math.hypot(dx, dz) || 1;
      c.yaw = Math.atan2(dx, dz); c.t += dt;
      if (c.kind === 'crab') {
        c.x += dx / d * c.speed * dt; c.z += dz / d * c.speed * dt;
        if (d < 1.4 && c.t > 1) { c.state = 2; this.points = Math.max(0, this.points - 1); g.shake += 0.02; g.bus.emit('toast', { big: 'CRAB GOT IN!', small: `-${1} point · ${this.points} left` }); }
      } else {
        c.y = this.base + Math.max(1.2, 12 - c.t * 1.6);
        c.x += dx / d * c.speed * dt; c.z += dz / d * c.speed * dt;
        if (c.t > 3.2) { c.state = 2; this.points = Math.max(0, this.points - 1); g.shake += 0.02; g.bus.emit('toast', { big: 'GULL DIVE-BOMB!', small: `-${1} point · ${this.points} left` }); }
      }
    }
    if (g.input.pressed('KeyE')) {
      let best = -1, bd = 3.6;
      for (let i = 0; i < this.critters.length; i++) {
        const c = this.critters[i];
        if (c.state !== 1) continue;
        const d = Math.hypot(pp.x - c.x, pp.z - c.z);
        if (d < bd) { bd = d; best = i; }
      }
      if (best >= 0) { this.critters[best].state = 3; g.bus.emit('toast', { big: 'SHOOED!', small: 'Creature driven off' }); }
    }
    // drop spent creatures, keep ambient ones
    for (let i = this.critters.length - 1; i >= 0; i--) if (this.critters[i].state === 2 || this.critters[i].state === 3) this.critters.splice(i, 1);
    if (this.critters.length < 5 && this.nextWave >= 3) this.seedAmbient();
    this.pushHud(`DEFEND · ${this.points} points · wave ${Math.min(3, this.nextWave)}/3\n${Math.max(0, Math.ceil(DEFEND_TIME - this.phaseT))} s left · hold E to shoo · stay on the castle`);
  }

  private pushHud(text: string) {
    this.hudT -= 1 / 30;
    if (this.hudT > 0) return;
    this.hudT = 0.1;
    if (text !== this.lastHud) { this.lastHud = text; this.hud.textContent = text; }
  }

  private setHint(text: string) {
    if (text === this.lastHint) return;
    this.lastHint = text;
    this.hint.textContent = text;
    this.hint.style.opacity = text ? '1' : '0';
  }

  update(dt: number) {
    if (dt <= 0) return;
    const g = this.game, pp = g.player.position;
    const near = Math.hypot(pp.x - CX, pp.z - CZ) <= 600;
    if (this.wasVisible !== near) { this.wasVisible = near; this.group.visible = near; if (!near) this.setHint(''); }
    const open = g.gfx.timeOfDay >= OPEN && g.gfx.timeOfDay < CLOSE;
    if (!near && this.phase === 'idle') return;
    if (near && !this.announced) {
      this.announced = true;
      g.bus.emit('toast', { big: 'SANDCASTLE GRAND PRIX', small: 'Build at a marked plot, then defend it against the tide' });
    }
    for (const p of PLOTS) g.frameBlips.push({ x: p.x, z: p.z, color: this.built[PLOTS.indexOf(p)] >= 6 ? '#2fa84f' : '#f2b705', size: 1.3 });
    this.lamp.intensity = g.gfx.night * 40;
    // ambient idle creatures: crabs wander home, gulls circle
    if (this.phase === 'idle') {
      for (const c of this.critters) {
        c.t += dt;
        if (c.kind === 'crab') {
          if (c.t > 4) { c.t = 0; c.yaw += (Math.sin(c.x * 3.1 + c.z) + 1) * 1.4; }
          c.x += Math.sin(c.yaw) * c.speed * dt; c.z += Math.cos(c.yaw) * c.speed * dt;
          if (Math.hypot(c.x - c.homeX, c.z - c.homeZ) > 14) { c.x = c.homeX; c.z = c.homeZ; }
        } else {
          const a = this.game.time * 0.25 + c.homeX;
          c.x = c.homeX + Math.cos(a) * 14; c.z = c.homeZ + Math.sin(a) * 14; c.y = this.base + 9 + Math.sin(this.game.time * 0.8 + c.homeX) * 1.5;
          c.yaw = -a;
        }
      }
    }
    this.tidePlane.position.y = this.base + 0.05 + this.tideLevel() * 1.4;
    this.tidePlane.position.z = CZ + 26 - this.tideLevel() * 5;
    this.flags.children.forEach((f, i) => { f.rotation.y = Math.sin(this.game.time * 2.2 + i * 1.3) * 0.45; f.rotation.z = Math.sin(this.game.time * 3 + i) * 0.12; });
    this.refreshCreatures();
    if (this.phase === 'build') { this.updateBuild(dt); return; }
    if (this.phase === 'defend') { this.updateDefend(dt); return; }
    this.refreshParts();
    if (g.player.vehicle || g.dead) { this.setHint(''); return; }
    let best = -1, bd = 3.6;
    for (let i = 0; i < PLOTS.length; i++) {
      const d = Math.hypot(pp.x - PLOTS[i].x, pp.z - PLOTS[i].z);
      if (d < bd) { bd = d; best = i; }
    }
    if (best >= 0) {
      this.setHint(open ? `E — Build plot ${best + 1} (${this.built[best]}/6 parts)` : 'Grand Prix closed — open 08:00-19:00');
      if (g.input.pressed('KeyE')) this.startBuild(best);
    } else this.setHint('');
  }
}

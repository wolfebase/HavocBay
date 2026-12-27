/**
 * S53 - Blackout: the whole city goes dark. Once per in-game day at a random
 * 20:00-02:00 hour (or cheat-callable blackout.start()) the city loses power
 * for 8 real minutes. 48 additive lamp glows taken from city.lamps flicker
 * out in expanding rings from (0,0) over 60 s; Gfx base light fields are
 * dimmed so city glow / lamp pools / neon fall with them while emergency
 * vehicle lights keep working. Hold E for 4 s at each of 3 substations to
 * relight its district ring; all 3 in time pays 200-500 dollars + respect.
 * While dark, 6 looter peds walk for shops - reach one first for 50 dollars.
 * Draw calls: 1 Points glows + 1 merged substation kit + 1 looter InstancedMesh.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { dressPeople, type Crowd } from '../render/PeopleKit';

const N_GLOW = 48;
const OUT_T = 60; // ring-out sweep, seconds
const WINDOW_T = 480; // 8 real minutes
const RESTORE_T = 20;
const HOLD_T = 4;
const MAX_R = 750;

// Single source of truth for substation places: src/missions/content/act1Errands.ts
// imports this (no cycle - Blackout only imports the Game type) so the meter
// errand and the blackout always visit the same pads. The two moved pads sit in
// parks, off the road crossings; the kit group stays hidden (and its beacon
// dark) while no blackout is running.
export const SUBS: { x: number; z: number; name: string }[] = [
  { x: -140, z: -386, name: 'Northwest Substation' },
  { x: 308, z: 372, name: 'Southeast Substation' },
  { x: 345, z: -381, name: 'Harbour Substation' },
];
const LOOT_TARGETS: [number, number][] = [
  [-123, -41], [41, -123], [123, 41], [-41, 123], [205, -123], [-205, 41],
];
const easeIO = (t: number) => t * t * (3 - 2 * t);

function paint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex), n = g.attributes.position.count, a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
function flat(g: THREE.BufferGeometry): THREE.BufferGeometry {
  const n = g.index ? g.toNonIndexed() : g;
  n.deleteAttribute('uv');
  return n;
}
function box(parts: THREE.BufferGeometry[], x: number, y: number, z: number, sx: number, sy: number, sz: number, hex: number, ry = 0) {
  const g = new THREE.BoxGeometry(sx, sy, sz);
  if (ry) g.rotateY(ry);
  g.translate(x, y, z);
  parts.push(paint(flat(g), hex));
}

export class Blackout implements System {
  private group = new THREE.Group();
  private glows!: THREE.Points;
  private bright = new Float32Array(N_GLOW);
  private glowPos = new Float32Array(N_GLOW * 3);
  private glowR = new Float32Array(N_GLOW);
  private glowDistrict = new Uint8Array(N_GLOW);
  private kit!: THREE.Mesh;
  private kitColor!: THREE.BufferAttribute;
  private ringRanges: { start: number; count: number }[] = [];
  private beaconRanges: { start: number; count: number }[] = [];
  private looters!: THREE.InstancedMesh;
  private folk: Crowd | null = null; // real people (PeopleKit) in place of the boxes
  private phase: 'idle' | 'out' | 'hold' | 'restore' = 'idle';
  private elapsed = 0;
  private dim = 0;
  private repaired = new Uint8Array(3);
  private holdProg = new Float32Array(3);
  private looterX = new Float32Array(6);
  private looterZ = new Float32Array(6);
  private looterTx = new Float32Array(6);
  private looterTz = new Float32Array(6);
  private looterState = new Uint8Array(6); // 0 active, 1 caught, 2 looted
  private prevTod = -1;
  private nextHour = (20 + Math.random() * 6) % 24;
  private bases: { cityGlow: number; nightFloor: number; lampLight: number; groundFloor: number; moonLight: number; dynAmbient: number; envBase: number } | null = null;
  private status!: HTMLDivElement;
  private hint!: HTMLDivElement;
  private tmpMat = new THREE.Matrix4();
  private tmpQuat = new THREE.Quaternion();
  private tmpEuler = new THREE.Euler();
  private tmpPos = new THREE.Vector3();
  private tmpScale = new THREE.Vector3();
  private tmpCol = new THREE.Color();

  constructor(private game: Game) {
    (game as any).blackout = this;
    this.group.name = 'blackout';
    this.group.visible = false;
    game.gfx.scene.add(this.group);
    this.pickGlows();
    this.buildGlows();
    this.buildKit();
    this.buildLooters();
    const ui = document.getElementById('ui');
    if (ui) {
      this.status = document.createElement('div');
      this.status.className = 'panel';
      this.status.style.cssText = 'position:absolute;left:34px;bottom:110px;font-size:18px;font-weight:700;letter-spacing:1px;color:#ffd25a;background:rgba(40,20,0,.55);padding:6px 12px;border-radius:8px;display:none;pointer-events:none;';
      ui.appendChild(this.status);
      this.hint = document.createElement('div');
      this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:20px;font-weight:700;letter-spacing:2px;color:#ffd25a;text-shadow:0 0 10px #000,0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center;white-space:nowrap;';
      (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    }
  }

  debug() {
    return {
      active: this.phase !== 'idle', visible: this.group.visible, dim: +this.dim.toFixed(2),
      substations: this.repaired[0] + this.repaired[1] + this.repaired[2],
      phase: this.phase, left: this.phase === 'idle' ? 0 : Math.max(0, Math.ceil(WINDOW_T - this.elapsed)),
      looters: this.looterState.filter((s) => s === 0).length, glows: N_GLOW,
    };
  }

  /** Force a blackout now (test harness / cheat). */
  start(): boolean {
    if (this.phase !== 'idle') return true;
    this.phase = 'out'; this.elapsed = 0; this.dim = 0;
    this.repaired.fill(0); this.holdProg.fill(0);
    this.looterState.fill(0);
    for (let i = 0; i < 6; i++) {
      const [tx, tz] = LOOT_TARGETS[i];
      this.looterTx[i] = tx; this.looterTz[i] = tz;
      const len = Math.hypot(tx, tz) || 1;
      this.looterX[i] = THREE.MathUtils.clamp(tx + (tx / len) * 55, -460, 460);
      this.looterZ[i] = THREE.MathUtils.clamp(tz + (tz / len) * 55, -460, 460);
    }
    this.group.visible = true;
    this.game.bus.emit('toast', { big: 'CITY-WIDE BLACKOUT', small: 'Power is failing - hold E at the 3 substations (blipped) to restore it' });
    this.game.frameBlips.push({ x: 0, z: 0, color: '#ff4444', size: 2 });
    return true;
  }

  /** End the blackout at once, paying nothing and restoring lights. Safe when idle. */
  stop() {
    if (this.status) { this.status.style.display = 'none'; this.status.textContent = ''; }
    if (this.hint) { this.hint.style.opacity = '0'; this.hint.textContent = ''; }
    if (this.phase === 'idle') return;
    for (let i = 0; i < 6; i++) {
      this.looterState[i] = 1;
      this.tmpMat.makeScale(0.001, 0.001, 0.001).setPosition(0, -50, 0);
      this.looters.setMatrixAt(i, this.tmpMat);
    }
    this.looters.instanceMatrix.needsUpdate = true;
    this.repaired.fill(0); this.holdProg.fill(0); this.elapsed = 0;
    this.nextHour = (20 + Math.random() * 6) % 24;
    this.finishRestore();
    if (this.status) { this.status.style.display = 'none'; this.status.textContent = ''; }
    if (this.hint) { this.hint.style.opacity = '0'; this.hint.textContent = ''; }
  }

  private pickGlows() {
    const lamps = this.game.city.lamps ?? [];
    const near = lamps.filter((l) => Math.hypot(l.x, l.z) < 480 && l.y > 4 && l.y < 15);
    const sorted = [...near].sort((a, b) => Math.hypot(a.x, a.z) - Math.hypot(b.x, b.z));
    const picked: THREE.Vector3[] = [];
    if (sorted.length >= N_GLOW) {
      const step = sorted.length / N_GLOW;
      for (let i = 0; i < N_GLOW; i++) picked.push(sorted[Math.floor(i * step)]);
    } else {
      for (const l of sorted) picked.push(l);
      // fall back to a ring of synthetic heads so the show never has < N_GLOW
      for (let k = picked.length; k < N_GLOW; k++) {
        const a = (k / N_GLOW) * Math.PI * 2;
        picked.push(new THREE.Vector3(Math.cos(a) * (60 + (k % 5) * 70), 8.15, Math.sin(a) * (60 + (k % 5) * 70)));
      }
    }
    for (let i = 0; i < N_GLOW; i++) {
      const l = picked[i];
      this.glowPos[i * 3] = l.x; this.glowPos[i * 3 + 1] = l.y; this.glowPos[i * 3 + 2] = l.z;
      this.glowR[i] = Math.hypot(l.x, l.z);
      let bd = Infinity, bi = 0;
      for (let s = 0; s < 3; s++) {
        const d = Math.hypot(l.x - SUBS[s].x, l.z - SUBS[s].z);
        if (d < bd) { bd = d; bi = s; }
      }
      this.glowDistrict[i] = bi;
      this.bright[i] = 1;
    }
  }

  private buildGlows() {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(this.glowPos, 3));
    geo.setAttribute('aBright', new THREE.BufferAttribute(this.bright, 1).setUsage(THREE.DynamicDrawUsage));
    const mat = new THREE.ShaderMaterial({
      transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
      uniforms: { uNight: { value: 1 } },
      vertexShader: `attribute float aBright; varying float vB;
        void main(){ vB = aBright; vec4 mv = modelViewMatrix * vec4(position,1.0);
        gl_PointSize = clamp(760.0 / -mv.z, 3.0, 72.0) * (0.55 + 0.45 * aBright); gl_Position = projectionMatrix * mv; }`,
      fragmentShader: `varying float vB; uniform float uNight;
        void main(){ float d = distance(gl_PointCoord, vec2(0.5)); float a = smoothstep(0.5, 0.05, d) * vB * (0.35 + 0.65 * uNight);
        if (a < 0.01) discard; gl_FragColor = vec4(vec3(1.0, 0.78, 0.45), a); }`,
    });
    this.glows = new THREE.Points(geo, mat);
    this.glows.name = 'blackout-glows';
    this.glows.frustumCulled = false;
    this.glows.renderOrder = 5;
    this.group.add(this.glows);
  }

  private buildKit() {
    const parts: THREE.BufferGeometry[] = [];
    for (let s = 0; s < 3; s++) {
      const { x, z } = SUBS[s];
      box(parts, x, 0.08, z, 13, 0.16, 13, 0x6a7076); // pad
      // transformers with cooling fins
      for (const dx of [-3.6, 3.6]) {
        box(parts, x + dx, 1.15, z - 2.2, 3.0, 2.3, 1.6, 0x3d6a8a);
        for (let f = 0; f < 4; f++) box(parts, x + dx - 1.2 + f * 0.8, 1.15, z - 1.3, 0.16, 2.1, 0.12, 0x2c4d66);
        box(parts, x + dx, 2.5, z - 2.2, 3.3, 0.18, 1.9, 0x2c4d66);
      }
      // pylon: two leaning poles + crossarm
      for (const dx of [-1.4, 1.4]) {
        const pole = new THREE.CylinderGeometry(0.12, 0.16, 9.4, 6).translate(x + dx, 4.7, z + 2.4);
        parts.push(paint(flat(pole), 0x4a5058));
      }
      box(parts, x, 8.6, z + 2.4, 4.6, 0.16, 0.16, 0x4a5058);
      box(parts, x, 7.4, z + 2.4, 3.4, 0.14, 0.14, 0x4a5058);
      // fence posts
      for (let k = 0; k < 8; k++) {
        const a = (k / 8) * Math.PI * 2;
        const px = x + Math.cos(a) * 6.4, pz = z + Math.sin(a) * 6.4;
        parts.push(paint(flat(new THREE.CylinderGeometry(0.07, 0.07, 1.5, 5).translate(px, 0.75, pz)), 0x8a8f96));
      }
      // control cabinet
      box(parts, x + 5.0, 0.85, z + 3.2, 1.3, 1.7, 0.8, 0xd8a020);
      box(parts, x + 5.0, 1.95, z + 3.2, 1.4, 0.12, 0.9, 0x8a6a10);
      // status beacon (repainted on repair)
      const beaconStart = parts.reduce((n, g) => n + g.attributes.position.count, 0);
      const beacon = new THREE.SphereGeometry(0.22, 10, 8).translate(x, 9.5, z + 2.4);
      parts.push(paint(flat(beacon), 0xff2020));
      this.beaconRanges[s] = { start: beaconStart, count: parts[parts.length - 1].attributes.position.count };
      // ground repair ring (repainted on repair)
      const ringStart = parts.reduce((n, g) => n + g.attributes.position.count, 0);
      const ring = new THREE.RingGeometry(2.5, 3.0, 28).rotateX(-Math.PI / 2).translate(x, 0.22, z);
      parts.push(paint(flat(ring), 0xff4040));
      this.ringRanges[s] = { start: ringStart, count: parts[parts.length - 1].attributes.position.count };
    }
    const geo = mergeGeometries(parts, false)!;
    this.kitColor = geo.attributes.color as THREE.BufferAttribute;
    this.kit = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.65, metalness: 0.35 }));
    this.kit.name = 'blackout-substations';
    this.kit.castShadow = true; this.kit.receiveShadow = true;
    this.kit.frustumCulled = false;
    this.group.add(this.kit);
  }

  private repaint(s: number, hex: number) {
    const c = new THREE.Color(hex);
    for (const r of [this.ringRanges[s], this.beaconRanges[s]]) {
      if (!r) continue;
      for (let i = 0; i < r.count; i++) this.kitColor.setXYZ(r.start + i, c.r, c.g, c.b);
    }
    this.kitColor.needsUpdate = true;
  }

  private buildLooters() {
    const parts: THREE.BufferGeometry[] = [];
    parts.push(paint(flat(new THREE.BoxGeometry(0.42, 0.85, 0.26).translate(0, 0.43, 0)), 0x2b2f42));
    parts.push(paint(flat(new THREE.BoxGeometry(0.52, 0.72, 0.3).translate(0, 1.2, 0)), 0x222222));
    parts.push(paint(flat(new THREE.SphereGeometry(0.19, 9, 7).translate(0, 1.82, 0)), 0xe8b88a));
    parts.push(paint(flat(new THREE.BoxGeometry(0.4, 0.12, 0.4).translate(0, 1.99, 0)), 0x111111));
    parts.push(paint(flat(new THREE.BoxGeometry(0.12, 0.7, 0.12).translate(0.34, 1.25, 0)), 0x222222));
    parts.push(paint(flat(new THREE.BoxGeometry(0.34, 0.24, 0.24).translate(0.34, 0.35, 0.1)), 0x6a4a2a)); // sack
    const geo = mergeGeometries(parts, false)!;
    this.looters = new THREE.InstancedMesh(geo, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.85 }), 6);
    this.looters.name = 'blackout-looters';
    this.looters.frustumCulled = false;
    this.looters.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    for (let i = 0; i < 6; i++) {
      this.tmpCol.setHSL((i * 0.6180339887) % 1, 0.55, 0.45);
      this.looters.setColorAt(i, this.tmpCol);
      this.tmpMat.makeScale(0.001, 0.001, 0.001).setPosition(0, -50, 0);
      this.looters.setMatrixAt(i, this.tmpMat);
    }
    if (this.looters.instanceColor) this.looters.instanceColor.needsUpdate = true;
    this.group.add(this.looters);
    this.folk = dressPeople(this.looters, 'casual', { trial: true, owner: this.looters, look: () => ({ top: 0x1c1d22, bottom: 0x24262e, dress: false, skirt: undefined, legs: 'long' }) });
  }

  private endBlackout(success: boolean) {
    this.phase = 'restore'; this.elapsed = 0;
    for (let i = 0; i < 6; i++) {
      this.looterState[i] = 1;
      this.tmpMat.makeScale(0.001, 0.001, 0.001).setPosition(0, -50, 0);
      this.looters.setMatrixAt(i, this.tmpMat);
    }
    this.looters.instanceMatrix.needsUpdate = true;
    if (success) {
      const pay = 200 + Math.round(Math.random() * 12) * 25;
      this.game.bus.emit('cash', { amount: pay, reason: 'Blackout restore' });
      const pr = (this.game as any).missions?.progress;
      if (pr) { try { pr.addRespect(1); } catch { /* respect is a nicety, not the prize */ } }
      this.game.bus.emit('toast', { big: 'POWER RESTORED!', small: `All substations repaired - +${pay} dollars and +1 respect` });
    } else {
      this.game.bus.emit('toast', { big: 'BLACKOUT OVER', small: 'The grid came back on its own - no pay this time' });
    }
    this.nextHour = (20 + Math.random() * 6) % 24;
    if (this.status) this.status.style.display = 'none';
    if (this.hint) this.hint.style.opacity = '0';
  }

  private finishRestore() {
    this.phase = 'idle'; this.dim = 0;
    this.group.visible = false;
    if (this.bases) {
      const b = this.bases, g = this.game.gfx;
      g.cityGlow = b.cityGlow; g.nightFloor = b.nightFloor; g.lampLight = b.lampLight;
      g.groundFloor = b.groundFloor; g.moonLight = b.moonLight; g.dynAmbient = b.dynAmbient; g.envBase = b.envBase;
      this.bases = null;
    }
  }

  private applyDim() {
    const g = this.game.gfx;
    if (!this.bases) {
      this.bases = { cityGlow: g.cityGlow, nightFloor: g.nightFloor, lampLight: g.lampLight, groundFloor: g.groundFloor, moonLight: g.moonLight, dynAmbient: g.dynAmbient, envBase: g.envBase };
    }
    const b = this.bases, d = this.dim;
    g.cityGlow = b.cityGlow * (1 - d * 0.92);
    g.nightFloor = b.nightFloor * (1 - d * 0.55);
    g.lampLight = b.lampLight * (1 - d * 0.95);
    g.groundFloor = b.groundFloor * (1 - d * 0.6);
    g.moonLight = b.moonLight * (1 - d * 0.25);
    g.dynAmbient = b.dynAmbient * (1 - d * 0.5);
    g.envBase = b.envBase * (1 - d * 0.35 * g.night); // a power cut does not dim the daytime sky
  }

  private updateGlows(dt: number) {
    const front = this.phase === 'out' ? (this.elapsed / OUT_T) * MAX_R : this.phase === 'hold' ? MAX_R : 0;
    const m = (this.glows.material as THREE.ShaderMaterial);
    if (m) m.uniforms.uNight.value = this.game.gfx.night;
    for (let i = 0; i < N_GLOW; i++) {
      let target: number;
      if (this.phase === 'restore') target = 1;
      else if (this.repaired[this.glowDistrict[i]]) target = 1;
      else if (this.phase === 'hold') target = Math.random() < 0.04 ? 0.35 : 0.02;
      else if (this.glowR[i] < front - 18) target = 0.02;
      else if (this.glowR[i] < front) target = Math.random() < 0.5 ? 0.15 : 0.85; // flicker at the front
      else target = 1;
      this.bright[i] += (target - this.bright[i]) * Math.min(1, dt * 9);
    }
    (this.glows.geometry.attributes.aBright as THREE.BufferAttribute).needsUpdate = true;
  }

  private updateLooters(dt: number) {
    const p = this.game.player.position;
    let changed = false;
    for (let i = 0; i < 6; i++) {
      if (this.looterState[i] !== 0) continue;
      const dx = this.looterTx[i] - this.looterX[i], dz = this.looterTz[i] - this.looterZ[i];
      const dist = Math.hypot(dx, dz);
      if (dist < 3) {
        this.looterState[i] = 2; changed = true;
        this.game.bus.emit('toast', { big: 'LOOTED', small: 'A looter got into a shop before you arrived' });
        continue;
      }
      if (Math.hypot(p.x - this.looterX[i], p.z - this.looterZ[i]) < 5 && !this.game.player.vehicle) {
        this.looterState[i] = 1; changed = true;
        this.game.bus.emit('cash', { amount: 50, reason: 'Stopped a looter' });
        this.game.bus.emit('toast', { big: 'LOOTER STOPPED!', small: 'Caught before the shop was hit - +50 dollars' });
        this.tmpMat.makeScale(0.001, 0.001, 0.001).setPosition(0, -50, 0);
        this.looters.setMatrixAt(i, this.tmpMat);
        continue;
      }
      const sp = 1.5;
      this.looterX[i] += (dx / dist) * sp * dt;
      this.looterZ[i] += (dz / dist) * sp * dt;
      const yaw = Math.atan2(dx, dz);
      const bob = Math.abs(Math.sin(this.game.time * 6 + i * 1.7)) * 0.05;
      this.tmpEuler.set(0, yaw, Math.sin(this.game.time * 6 + i * 1.7) * 0.04);
      this.tmpQuat.setFromEuler(this.tmpEuler);
      this.tmpPos.set(this.looterX[i], 0.18 + bob, this.looterZ[i]);
      this.tmpMat.compose(this.tmpPos, this.tmpQuat, this.tmpScale.set(1, 1, 1));
      this.looters.setMatrixAt(i, this.tmpMat);
      changed = true;
      this.game.frameBlips.push({ x: this.looterX[i], z: this.looterZ[i], color: '#ffaa33', size: 2 });
    }
    if (changed) this.looters.instanceMatrix.needsUpdate = true;
  }

  private updateRepairs(dt: number) {
    const p = this.game.player.position;
    let near = -1, nearD = 4.2;
    for (let s = 0; s < 3; s++) {
      if (this.repaired[s]) continue;
      const d = Math.hypot(p.x - SUBS[s].x, p.z - SUBS[s].z);
      if (d < nearD) { nearD = d; near = s; }
      if (d > 4.5) this.holdProg[s] = 0;
    }
    let text = '';
    if (near >= 0 && !this.game.player.vehicle) {
      if (this.game.input.down('KeyE')) {
        this.holdProg[near] += dt;
        if (this.holdProg[near] >= HOLD_T) {
          this.repaired[near] = 1;
          this.repaint(near, 0x30ff50);
          this.game.bus.emit('toast', { big: 'SUBSTATION ONLINE', small: `${SUBS[near].name} relit its district - ${this.repaired[0] + this.repaired[1] + this.repaired[2]} of 3` });
          this.game.shake += 0.02;
          if (this.repaired[0] && this.repaired[1] && this.repaired[2]) { this.endBlackout(true); return; }
        } else {
          const pct = Math.floor((this.holdProg[near] / HOLD_T) * 100);
          text = `HOLD E — REPAIRING ${SUBS[near].name} ${pct}% · ${'▓'.repeat(Math.floor(pct / 10))}${'░'.repeat(10 - Math.floor(pct / 10))}`;
        }
      } else {
        this.holdProg[near] = Math.max(0, this.holdProg[near] - dt * 2);
        text = `HOLD E — REPAIR ${SUBS[near].name} (4 seconds)`;
      }
    }
    if (this.hint) {
      this.hint.textContent = text;
      this.hint.style.opacity = text ? '1' : '0';
    }
    for (let s = 0; s < 3; s++) if (!this.repaired[s]) this.game.frameBlips.push({ x: SUBS[s].x, z: SUBS[s].z, color: '#ff4444', size: 2 });
  }

  update(dt: number) {
    if (dt <= 0) return;
    const tod = this.game.gfx.timeOfDay;
    if (this.phase === 'idle') {
      if (this.prevTod >= 0 && this.prevTod < this.nextHour && tod >= this.nextHour) this.start();
      this.prevTod = tod;
      return;
    }
    this.prevTod = tod;
    this.elapsed += dt;
    if (this.phase === 'out') {
      this.dim = Math.min(1, this.elapsed / OUT_T);
      if (this.elapsed >= OUT_T) this.phase = 'hold';
    } else if (this.phase === 'hold') {
      const fixed = this.repaired[0] + this.repaired[1] + this.repaired[2];
      this.dim = 1 - fixed * 0.22;
      if (this.elapsed >= WINDOW_T) { this.endBlackout(false); return; }
    } else if (this.phase === 'restore') {
      this.dim = 1 - easeIO(Math.min(1, this.elapsed / RESTORE_T));
      this.updateGlows(dt);
      this.applyDim();
      if (this.elapsed >= RESTORE_T) this.finishRestore();
      return;
    }
    this.updateGlows(dt);
    this.applyDim();
    const p = this.game.player.position;
    if (Math.hypot(p.x, p.z) < 700) {
      this.updateLooters(dt);
      this.updateRepairs(dt);
    }
    if (this.status) {
      const fixed = this.repaired[0] + this.repaired[1] + this.repaired[2];
      this.status.style.display = 'block';
      this.status.textContent = `BLACKOUT — ${Math.max(0, Math.ceil(WINDOW_T - this.elapsed))}s LEFT · SUBSTATIONS ${fixed}/3 · LOOTERS ${this.looterState.filter((s) => s === 0).length}`;
    }
  }
}

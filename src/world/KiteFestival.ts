/**
 * S3448 - Sunset Shore kite rebuild (82, 555, sand, ground y -0.1).
 * The kites are the picture: 6 big instanced kites in coral / white /
 * sea green with long tails of small bows, 3 pennant poles, a rack of
 * rolled kites and one wooden board. The tail is the steering: tail
 * bows and pennant flags sway on ONE InstancedMesh, streaming downwind
 * in a gust and sagging in a lull.
 * Rental (PAY.petty): fly the kite, keep the tail streaming and the
 * kite above 8 m for 60 s to bank PAY.job. A lull sags the tail; a
 * low kite costs 10 s. Open 10:00-16:00. No deck, no stripes.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from '../systems/Bank';

const CX = 82, CZ = 555, OPEN = 10, CLOSE = 16, FAR = 300, KITE_DIST = 200;
const LAUNCH_X = 82, LAUNCH_Z = 555;
const RENT_TIME = 600, HOLD_NEED = 60, LOW_ALT = 8;
const N_KITES = 6, TAIL_BOWS = 14, N_FLAGS = 3;
const PALETTE = [0xe85d4a, 0xf2ece0, 0x3f9a8c];
const DARK = 0x232a33, WOOD = 0x9a7b58;

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count, c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
const flat = (g: THREE.BufferGeometry) => { const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n; };
function part(parts: THREE.BufferGeometry[], g: THREE.BufferGeometry, hex: number, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0) {
  if (rx) g.rotateX(rx);
  if (ry) g.rotateY(ry);
  if (rz) g.rotateZ(rz);
  g.translate(x, y, z);
  parts.push(tint(flat(g), hex));
}

export class KiteFestival implements System {
  static anchor = { x: CX, z: CZ, r: 90 };
  private group = new THREE.Group();
  private kites!: THREE.InstancedMesh;
  private sway!: THREE.InstancedMesh;
  private strings!: THREE.LineSegments;
  private ring!: InstHandle;
  private base = -0.1;
  private flying = false;
  private rentLeft = 0;
  private highTime = 0;
  private steer = 0;
  private stream = 0.6;      // 0 sagging .. 1 streaming
  private lowCd = 0;
  private mile = 0;
  private hx = new Float32Array(N_KITES);
  private hz = new Float32Array(N_KITES);
  private phase = new Float32Array(N_KITES);
  private radius = new Float32Array(N_KITES);
  private alt = new Float32Array(N_KITES);
  private speed = new Float32Array(N_KITES);
  private scaleK = new Float32Array(N_KITES);
  private poleX = new Float32Array(N_FLAGS);
  private poleZ = new Float32Array(N_FLAGS);
  private lampX: number[] = [];
  private lampZ: number[] = [];
  private m = new THREE.Matrix4();
  private q = new THREE.Quaternion();
  private e = new THREE.Euler();
  private v = new THREE.Vector3();
  private s = new THREE.Vector3(1, 1, 1);
  private up = new THREE.Vector3(0, 1, 0);
  private posAttr!: THREE.BufferAttribute;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private groupShown = false;
  private kitesShown = false;
  private swayShown = false;
  private stringsShown = false;
  private hiddenWritten = false;
  private playerHiddenWritten = false;
  private kiteDirty = false;
  private swayDirty = false;
  private stringDirty = false;
  private lastKite = new Float32Array((N_KITES + 1) * 3);
  private lastSway = new Float32Array(((N_KITES + 1) * TAIL_BOWS + N_FLAGS) * 3);
  private disposed = false;
  private kitMat = mats.std({ vertexColors: true, roughness: 0.7, side: THREE.DoubleSide });
  private glowMat = mats.basic({ vertexColors: true });
  private signMat = mats.basic({ vertexColors: true, side: THREE.DoubleSide });
  private stringsMat = mats.basic({ vertexColors: true, transparent: true, opacity: 0.3 });

  constructor(private game: Game) {
    (game as any).kites = this;
    try { const y = game.city.heightAt(CX, CZ); if (Number.isFinite(y)) this.base = y; } catch { /* flat sand */ }
    this.group.name = 'kite-festival';
    this.group.visible = false;
    game.gfx.scene.add(this.group);
    try {
      for (const l of game.city.lamps ?? [])
        if (Math.abs(l.x - CX) < 220 && l.z > 480 && l.z < 630 && Math.abs(l.x) < 400) { this.lampX.push(l.x); this.lampZ.push(l.z); }
    } catch { /* no lamp list */ }
    let seed = 987654321;
    const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
    const homes: Array<[number, number]> = [[38, 512], [126, 518], [48, 598], [118, 604], [66, 536], [98, 576]];
    for (let i = 0; i < N_KITES; i++) {
      this.hx[i] = homes[i][0]; this.hz[i] = homes[i][1];
      this.phase[i] = rnd() * Math.PI * 2;
      this.radius[i] = 6 + rnd() * 5;
      this.alt[i] = 12 + rnd() * 18;          // 12-30 m
      this.speed[i] = 0.25 + rnd() * 0.3;
      this.scaleK[i] = 1.6 + rnd() * 0.5;     // big kites
    }
    this.poleX.set([LAUNCH_X - 11, LAUNCH_X + 11, LAUNCH_X - 3]);
    this.poleZ.set([LAUNCH_Z - 8, LAUNCH_Z - 7, LAUNCH_Z - 9]);
    this.buildKit();
    this.buildKites();
    this.buildSway();
    this.buildStrings();
    this.ring = inst.add('ring', { x: LAUNCH_X, y: this.base + 0.05, z: LAUNCH_Z, scale: 2.5, color: 0x3f9a8c, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
  }

  dispose() {
    this.disposed = true;
    this.ring?.remove();
    this.hud?.remove();
    this.group.traverse((o) => { const mesh = o as THREE.Mesh; if (mesh.geometry) mesh.geometry.dispose(); });
    this.game.gfx.scene.remove(this.group);
    delete (this.game as any).kites;
  }
  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }
  debug() { return { active: this.flying || this.inWindow(), visible: this.group.visible, kites: N_KITES + 1, flying: this.flying, tailStream: Math.round(this.stream * 100) / 100, held: Math.floor(this.highTime) }; }
  busy(): boolean { return this.flying; }
  private inWindow() { const h = this.game.gfx.timeOfDay; return h >= OPEN && h < CLOSE; }

  private buildKit() {
    const b = this.base;
    const parts: THREE.BufferGeometry[] = [];      // standing kit, one merged mesh
    const glowParts: THREE.BufferGeometry[] = [];  // bulbs, lamp head, trim
    const signParts: THREE.BufferGeometry[] = [];  // sign board only
    const rackX = LAUNCH_X - 11, rackZ = LAUNCH_Z - 3;
    for (const dx of [-1.6, 1.6]) part(parts, new THREE.BoxGeometry(0.12, 1.1, 0.12), WOOD, rackX + dx, b + 0.55, rackZ);
    part(parts, new THREE.BoxGeometry(3.6, 0.12, 0.12), WOOD, rackX, b + 1.1, rackZ);
    part(parts, new THREE.BoxGeometry(3.6, 0.12, 0.12), WOOD, rackX, b + 0.55, rackZ);
    for (let i = 0; i < 5; i++) {
      const x = rackX - 1.4 + i * 0.7;
      part(parts, new THREE.CylinderGeometry(0.11, 0.11, 1.15, 8), PALETTE[i % 3], x, b + 0.6, rackZ + 0.18, Math.PI / 2, 0, 0);
      part(parts, new THREE.CylinderGeometry(0.07, 0.07, 1.3, 8), PALETTE[(i + 1) % 3], x + 0.18, b + 0.6, rackZ - 0.18, Math.PI / 2, 0, 0);
    }
    for (let i = 0; i < N_FLAGS; i++) { // pennant poles (flags are sway instances)
      part(parts, new THREE.CylinderGeometry(0.08, 0.1, 3.4, 6), WOOD, this.poleX[i], b + 1.7, this.poleZ[i]);
      part(parts, new THREE.SphereGeometry(0.1, 8, 6), PALETTE[i % 3], this.poleX[i], b + 3.45, this.poleZ[i]);
    }
    const bx = LAUNCH_X - 3, bz = LAUNCH_Z - 11;
    for (const dx of [-1.1, 1.1]) part(parts, new THREE.BoxGeometry(0.14, 1.2, 0.14), WOOD, bx + dx, b + 0.6, bz);
    part(parts, new THREE.BoxGeometry(2.6, 0.65, 0.08), 0xb98d5f, bx, b + 1.35, bz);
    part(glowParts, new THREE.BoxGeometry(2.6, 0.09, 0.09), 0xe85d4a, bx, b + 1.7, bz + 0.02);
    part(glowParts, new THREE.BoxGeometry(2.6, 0.09, 0.09), 0xe85d4a, bx, b + 1.0, bz + 0.02);
    const sx = LAUNCH_X - 11.5, sz = LAUNCH_Z - 2;
    for (const dx of [-1.7, 1.7]) for (const dz of [-0.9, 0.9]) part(parts, new THREE.BoxGeometry(0.12, 2.6, 0.12), WOOD, sx + dx, b + 1.3, sz + dz);
    part(parts, new THREE.BoxGeometry(3.6, 0.9, 1.8), 0xb98d5f, sx, b + 0.45, sz);
    part(parts, new THREE.BoxGeometry(3.6, 0.08, 1.8), DARK, sx, b + 0.94, sz);
    part(parts, new THREE.BoxGeometry(3.6, 1.2, 0.08), 0x8a6a48, sx, b + 1.7, sz - 0.9);
    part(parts, new THREE.BoxGeometry(4.0, 0.08, 2.3), 0xe85d4a, sx, b + 2.75, sz, -0.14, 0, 0);
    part(glowParts, new THREE.BoxGeometry(4.0, 0.08, 0.08), 0xffd23f, sx, b + 2.62, sz + 1.08);
    const dx0 = LAUNCH_X - 11.5, dz0 = LAUNCH_Z + 5;
    for (const dx of [-1.2, 1.2]) for (const dz of [-0.7, 0.7]) part(parts, new THREE.BoxGeometry(0.1, 1.0, 0.1), WOOD, dx0 + dx, b + 0.5, dz0 + dz);
    part(parts, new THREE.BoxGeometry(2.6, 0.08, 1.5), 0xb98d5f, dx0, b + 1.04, dz0);
    part(parts, new THREE.BoxGeometry(2.6, 0.6, 0.06), 0x8a6a48, dx0, b + 0.5, dz0 - 0.7);
    part(glowParts, new THREE.BoxGeometry(2.6, 0.06, 0.06), 0x3f9a8c, dx0, b + 1.12, dz0 + 0.72);
    const lx = LAUNCH_X + 10.5, lz = LAUNCH_Z + 7;
    part(parts, new THREE.CylinderGeometry(0.07, 0.1, 3.6, 6), DARK, lx, b + 1.8, lz);
    part(glowParts, new THREE.SphereGeometry(0.22, 8, 6), 0xffe9a0, lx, b + 3.65, lz);
    const barX = LAUNCH_X + 12.5, barZ = LAUNCH_Z + 2;
    for (let i = 0; i < 3; i++) {
      const ox = i === 0 ? 0 : (i - 1) * 0.85, oz = i === 0 ? 0 : 0.6;
      part(parts, new THREE.CylinderGeometry(0.34, 0.34, 0.9, 8), PALETTE[i % 3], barX + ox, b + 0.45, barZ + oz);
      part(parts, new THREE.CylinderGeometry(0.36, 0.36, 0.06, 8), DARK, barX + ox, b + 0.92, barZ + oz);
    }
    const cx0 = LAUNCH_X - 13, cz0 = LAUNCH_Z + 1;
    for (let i = 0; i < 4; i++) {
      const x = cx0 + i * 1.1, z = cz0 + (i % 2) * 0.8;
      part(parts, new THREE.CylinderGeometry(0.04, 0.28, 0.7, 8), 0xe85d4a, x, b + 0.35, z);
      part(parts, new THREE.BoxGeometry(0.5, 0.06, 0.5), DARK, x, b + 0.03, z);
    }
    for (let i = 1; i < 8; i++) {
      const f = i / 8, x = this.poleX[0] + (this.poleX[1] - this.poleX[0]) * f;
      const z = this.poleZ[0] + (this.poleZ[1] - this.poleZ[0]) * f;
      part(glowParts, new THREE.SphereGeometry(0.09, 6, 5), PALETTE[i % 3], x, b + 3.4 - Math.sin(f * Math.PI) * 0.5, z);
    }
    const sgx = LAUNCH_X + 11.5, sgz = LAUNCH_Z - 2;
    for (const dz of [-0.9, 0.9]) part(parts, new THREE.BoxGeometry(0.12, 2.4, 0.12), WOOD, sgx, b + 1.2, sgz + dz);
    part(signParts, new THREE.BoxGeometry(2.4, 1.1, 0.08), 0x14505a, sgx, b + 2.0, sgz);
    part(glowParts, new THREE.BoxGeometry(2.4, 0.08, 0.08), 0x3f9a8c, sgx, b + 2.58, sgz + 0.03);
    const finish = (arr: THREE.BufferGeometry[], mat: THREE.Material, name: string) => {
      const geo = mergeGeometries(arr, false);
      if (!geo) return;
      arr.forEach((g) => g.dispose());
      const mesh = new THREE.Mesh(geo, mat);
      mesh.name = name; mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; this.group.add(mesh);
    };
    finish(parts, this.kitMat, 'kite-festival-kit');
    finish(glowParts, this.glowMat, 'kite-festival-glow');
    finish(signParts, this.signMat, 'kite-festival-sign');
  }

  private buildKites() {
    const sail = new THREE.BufferGeometry();
    sail.setAttribute('position', new THREE.BufferAttribute(new Float32Array([
      0, 1.05, 0, -0.85, 0, 0, 0, -1.35, 0,
      0, 1.05, 0, 0, -1.35, 0, 0.85, 0, 0,
    ]), 3));
    sail.computeVertexNormals();
    const parts: THREE.BufferGeometry[] = [tint(sail, 0xffffff)];
    const barX = new THREE.BoxGeometry(1.7, 0.05, 0.05); barX.translate(0, 0, 0.03); parts.push(tint(flat(barX), DARK));
    const barY = new THREE.BoxGeometry(0.05, 2.4, 0.05); barY.translate(0, -0.15, 0.03); parts.push(tint(flat(barY), DARK));
    const geo = mergeGeometries(parts, false);
    if (!geo) return;
    parts.forEach((g) => g.dispose());
    this.kites = new THREE.InstancedMesh(geo, this.kitMat, N_KITES + 1);
    this.kites.visible = false; this.kites.name = 'kite-festival-kites';
    this.kites.castShadow = false; this.kites.frustumCulled = false;
    this.kites.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    const c = new THREE.Color();
    for (let i = 0; i < N_KITES + 1; i++) { c.setHex(PALETTE[i % 3]); this.kites.setColorAt(i, c); }
    if (this.kites.instanceColor) this.kites.instanceColor.needsUpdate = true;
    this.group.add(this.kites);
  }

  private buildSway() {
    const geo = tint(new THREE.PlaneGeometry(1, 1), 0xffffff);
    this.sway = new THREE.InstancedMesh(geo, this.kitMat, (N_KITES + 1) * TAIL_BOWS + N_FLAGS);
    this.sway.visible = false; this.sway.name = 'kite-festival-sway';
    this.sway.castShadow = false; this.sway.frustumCulled = false;
    this.sway.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    const c = new THREE.Color();
    for (let k = 0; k < N_KITES + 1; k++)
      for (let i = 0; i < TAIL_BOWS; i++) { c.setHex(PALETTE[(i + k) % 3]); this.sway.setColorAt(k * TAIL_BOWS + i, c); }
    for (let i = 0; i < N_FLAGS; i++) { c.setHex(PALETTE[i % 3]); this.sway.setColorAt((N_KITES + 1) * TAIL_BOWS + i, c); }
    if (this.sway.instanceColor) this.sway.instanceColor.needsUpdate = true;
    this.group.add(this.sway);
  }

  private buildStrings() {
    const count = (N_KITES + 1) * 2;
    const pos = new Float32Array(count * 6), col = new Float32Array(count * 6);
    for (let i = 0; i < count; i++) { col[i * 6] = 0.9; col[i * 6 + 1] = 0.9; col[i * 6 + 2] = 0.9; col[i * 6 + 3] = 1; col[i * 6 + 4] = 1; col[i * 6 + 5] = 1; }
    const geo = new THREE.BufferGeometry();
    this.posAttr = new THREE.BufferAttribute(pos, 3);
    this.posAttr.setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute('position', this.posAttr);
    geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
    this.strings = new THREE.LineSegments(geo, this.stringsMat);
    this.strings.name = 'kite-festival-strings'; this.strings.visible = false; this.strings.frustumCulled = false;
    this.group.add(this.strings);
  }

  private setKite(i: number, x: number, y: number, z: number, yaw: number, visible: boolean, big: number) {
    if (!visible) { this.s.set(0.001, 0.001, 0.001); }
    else {
      const o = i * 3;
      if (Math.abs(this.lastKite[o] - x) < 0.001 && Math.abs(this.lastKite[o + 1] - y) < 0.001 && Math.abs(this.lastKite[o + 2] - z) < 0.001) return;
      this.lastKite[o] = x; this.lastKite[o + 1] = y; this.lastKite[o + 2] = z;
      this.s.set(big, big, big);
    }
    this.q.setFromAxisAngle(this.up, yaw);
    this.v.set(x, y, z);
    this.m.compose(this.v, this.q, this.s);
    this.kites.setMatrixAt(i, this.m);
    this.kiteDirty = true;
  }

  private rent() {
    const g = this.game;
    if (this.flying || !this.inWindow()) return;
    if (g.player.cash < PAY.petty) { g.hud.toast('NOT ENOUGH CASH', `A kite rental is ${PAY.petty} dollars`); return; }
    g.bus.emit('cash', { amount: -PAY.petty, reason: 'kite festival rental' });
    this.flying = true; this.rentLeft = RENT_TIME; this.highTime = 0; this.mile = 0; this.steer = 0; this.lowCd = 0;
    g.hud.toast('KITE UP!', `Keep the tail streaming and the kite above ${LOW_ALT} m for ${HOLD_NEED} s.`);
  }

  private endRent(pay: number, big: string, small: string) {
    this.flying = false;
    if (pay > 0) this.game.bus.emit('cash', { amount: pay, reason: 'kite festival tail hold' });
    this.game.hud.toast(big, small);
    this.setHud('');
  }

  private crashLamp() {
    const p = this.game.player.position;
    for (let i = 0; i < this.lampX.length; i++) {
      const dx = p.x - this.lampX[i], dz = p.z - this.lampZ[i];
      if (dx * dx + dz * dz < 2.25) return true;
    }
    return false;
  }

  private windTarget(dt: number, spd: number): number {
    let ws = 2.2;
    const w = (this.game as any).weather?.wind;
    if (w && typeof w.x === 'number' && typeof w.z === 'number') ws = Math.hypot(w.x, w.z);
    const gust = 0.5 + 0.5 * Math.sin(this.game.time * 0.23 + 1.7) * Math.sin(this.game.time * 0.061 + 0.4);
    const target = Math.max(0, Math.min(1, (ws - 1.1) / 5.5 * 0.8 + gust * 0.35 + Math.min(1, spd / 9) * 0.25));
    this.stream += (target - this.stream) * Math.min(1, dt * 1.6);
    return this.stream;
  }

  private windDir(): [number, number] {
    const w = (this.game as any).weather?.wind;
    if (w && typeof w.x === 'number' && typeof w.z === 'number' && Math.hypot(w.x, w.z) > 0.01) {
      const l = Math.hypot(w.x, w.z); return [w.x / l, w.z / l];
    }
    return [0.87, 0.5]; // downwind to the sea (+z, some +x)
  }

  private writeTail(k: number, kx: number, ky: number, kz: number, yaw: number, visible: boolean, t: number) {
    const [wx, wz] = this.windDir();
    const tx = -wx, tz = -wz; // tail trails upwind, behind the kite
    const s = this.stream;
    for (let i = 0; i < TAIL_BOWS; i++) {
      const d = 1.1 + i * 0.85;
      const hang = (1 - s) * i * 0.38;              // lull: tail sags down
      const reach = d * (0.25 + 0.75 * s);          // gust: tail streams out
      const wave = Math.sin(t * 3.2 + i * 0.65 + this.phase[k % N_KITES]) * 0.14 * (0.3 + s);
      const idx = k * TAIL_BOWS + i, px = kx + tx * reach - wz * wave, py = ky - 1.1 * (k < N_KITES ? this.scaleK[k] : 1.7) - hang - reach * 0.1 * s, pz = kz + tz * reach + wx * wave;
      if (!visible) { this.s.set(0.001, 0.001, 0.001); }
      else {
        const o = idx * 3;
        if (Math.abs(this.lastSway[o] - px) < 0.001 && Math.abs(this.lastSway[o + 1] - py) < 0.001 && Math.abs(this.lastSway[o + 2] - pz) < 0.001) continue;
        this.lastSway[o] = px; this.lastSway[o + 1] = py; this.lastSway[o + 2] = pz;
        this.s.set(0.62, 0.45, 1);
      }
      this.e.set(0.25 * s - hang * 0.02, yaw + Math.PI, wave * 0.6);
      this.q.setFromEuler(this.e);
      this.v.set(px, py, pz);
      this.m.compose(this.v, this.q, this.s);
      this.sway.setMatrixAt(idx, this.m);
      this.swayDirty = true;
    }
  }

  private writeFlags(t: number) {
    const [wx, wz] = this.windDir();
    const s = this.stream;
    for (let i = 0; i < N_FLAGS; i++) {
      const lean = -0.35 - s * 0.25 - Math.sin(t * 1.9 + i * 1.4) * 0.09; // lean with the wind
      const hang = (1 - s) * 0.45;
      const idx = (N_KITES + 1) * TAIL_BOWS + i, fx = this.poleX[i] + wx * 0.62, fy = this.base + 3.35 - hang, fz = this.poleZ[i] + wz * 0.62;
      const o = idx * 3;
      if (Math.abs(this.lastSway[o] - fx) < 0.001 && Math.abs(this.lastSway[o + 1] - fy) < 0.001 && Math.abs(this.lastSway[o + 2] - fz) < 0.001) continue;
      this.lastSway[o] = fx; this.lastSway[o + 1] = fy; this.lastSway[o + 2] = fz;
      this.s.set(1.25, 0.62, 1);
      this.e.set(lean, Math.atan2(wx, wz), Math.cos(t * 1.3 + i) * 0.08);
      this.q.setFromEuler(this.e);
      this.v.set(fx, fy, fz);
      this.m.compose(this.v, this.q, this.s);
      this.sway.setMatrixAt(idx, this.m);
      this.swayDirty = true;
    }
  }

  private writeString(k: number, kx: number, ky: number, kz: number, hx: number, hz: number) {
    const [wx, wz] = this.windDir();
    const midY = this.base + 1.2 + (ky - (this.base + 1.2)) * 0.5 - 2.2;
    const pos = this.posAttr.array as Float32Array, o = k * 12;
    const mx = hx + wx * 4, mz = hz + wz * 4;
    let changed = false;
    if (Math.abs(pos[o] - kx) > 0.001) { pos[o] = kx; changed = true; }
    if (Math.abs(pos[o + 1] - (ky - 0.4)) > 0.001) { pos[o + 1] = ky - 0.4; changed = true; }
    if (Math.abs(pos[o + 2] - kz) > 0.001) { pos[o + 2] = kz; changed = true; }
    if (Math.abs(pos[o + 3] - mx) > 0.001) { pos[o + 3] = mx; changed = true; }
    if (Math.abs(pos[o + 4] - midY) > 0.001) { pos[o + 4] = midY; changed = true; }
    if (Math.abs(pos[o + 5] - mz) > 0.001) { pos[o + 5] = mz; changed = true; }
    if (Math.abs(pos[o + 6] - mx) > 0.001) { pos[o + 6] = mx; changed = true; }
    if (Math.abs(pos[o + 7] - midY) > 0.001) { pos[o + 7] = midY; changed = true; }
    if (Math.abs(pos[o + 8] - mz) > 0.001) { pos[o + 8] = mz; changed = true; }
    if (Math.abs(pos[o + 9] - hx) > 0.001) { pos[o + 9] = hx; changed = true; }
    if (Math.abs(pos[o + 10] - (this.base + 1.2)) > 0.001) { pos[o + 10] = this.base + 1.2; changed = true; }
    if (Math.abs(pos[o + 11] - hz) > 0.001) { pos[o + 11] = hz; changed = true; }
    if (changed) this.stringDirty = true;
  }

  update(dt: number) {
    if (dt <= 0) return;
    const g = this.game;
    const cam = g.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const distSq = dx * dx + dz * dz;
    if (distSq > FAR * FAR) {
      const pp = g.player.position;
      if ((pp.x - CX) * (pp.x - CX) + (pp.z - CZ) * (pp.z - CZ) > 60 * 60) return;
    }
    const open = this.inWindow();
    if (!this.groupShown) { this.groupShown = true; this.group.visible = true; }
    if (!open && this.flying) this.endRent(0, 'FESTIVAL PACKED AWAY', 'The kites come down at 16:00.');
    const nearKites = distSq < KITE_DIST * KITE_DIST && (open || distSq < 60 * 60);
    if (nearKites !== this.kitesShown) { this.kitesShown = nearKites; this.kites.visible = nearKites; if (nearKites) this.hiddenWritten = false; }
    const wantSway = true; // only reached within FAR, or with the player within 60 m
    if (!this.swayShown) { this.swayShown = true; this.sway.visible = true; }
    const wantStrings = nearKites && cam.y < 60 && distSq < 130 * 130;
    if (wantStrings !== this.stringsShown) { this.stringsShown = wantStrings; this.strings.visible = wantStrings; }
    const p = g.player;
    const onFoot = !p.vehicle && !g.dead;
    const spd = Math.hypot(p.velocity.x, p.velocity.z);
    this.windTarget(dt, this.flying ? spd : 0);
    const [wx, wz] = this.windDir();
    const t = this.game.time;

    if (open && onFoot && !this.flying) {
      const dxp = p.position.x - LAUNCH_X, dzp = p.position.z - LAUNCH_Z;
      if (dxp * dxp + dzp * dzp < 12.25) {
        const inter = (g as any).interact;
        if (inter && typeof inter.offer === 'function')
          inter.offer({ id: 'kite-festival', x: LAUNCH_X, y: this.base + 1.2, z: LAUNCH_Z, r: 3, priority: 4, label: `Rent a kite - ${PAY.petty} dollars`, act: () => this.rent() });
        this.setHud(`Kites ${open ? 'open 10:00-16:00 - rent a kite' : 'closed - back 10:00'}`);
      } else this.setHud('');
    } else if (!this.flying) this.setHud('');

    if (!this.kitesShown && !this.swayShown) return;
    if (nearKites) {
      for (let i = 0; i < N_KITES; i++) {
        const a = t * this.speed[i] + this.phase[i];
        const x = this.hx[i] + wx * (12 + Math.sin(a * 0.7) * 5) + Math.cos(a) * this.radius[i];
        const z = this.hz[i] + wz * (12 + Math.sin(a * 0.7) * 5) + Math.sin(a) * this.radius[i];
        const y = this.base + this.alt[i] + Math.sin(t * 0.9 + this.phase[i] * 2) * 1.4;
        this.setKite(i, x, y, z, a + Math.PI / 2, true, this.scaleK[i]);
        this.writeTail(i, x, y, z, a + Math.PI / 2, true, t);
        if (wantStrings) this.writeString(i, x, y, z, this.hx[i], this.hz[i]);
      }
    } else if (!this.hiddenWritten) {
      this.hiddenWritten = true;
      for (let i = 0; i < N_KITES; i++) { this.setKite(i, 0, -10, 0, 0, false, 1); this.writeTail(i, 0, -10, 0, 0, false, t); }
    }

    let px = LAUNCH_X, py = this.base + 1.2, pz = LAUNCH_Z;
    if (this.flying) {
      this.playerHiddenWritten = false;
      if (!onFoot) this.endRent(0, 'KITE DOWN', 'You hopped in a vehicle - the kite tangled.');
      else {
        this.rentLeft -= dt;
        if (this.rentLeft <= 0) this.endRent(0, 'TIME UP', 'Ten minutes gone - the kite goes back in the crate.');
        else {
          const steerIn = g.input.axis('KeyA', 'KeyD');
          this.steer += steerIn * dt * 12;
          this.steer *= Math.pow(0.35, dt); // drift back to centre
          this.steer = Math.max(-18, Math.min(18, this.steer));
          const alt = Math.min(30, 3 + spd * 1.1);
          px = p.position.x + wx * (9 + spd * 0.7) - wz * this.steer;
          pz = p.position.z + wz * (9 + spd * 0.7) + wx * this.steer;
          py = this.base + alt + Math.sin(t * 2.2) * 0.4;
          this.setKite(N_KITES, px, py, pz, Math.atan2(wx, wz), true, 1.7);
          this.writeTail(N_KITES, px, py, pz, Math.atan2(wx, wz), true, t);
          if (wantStrings) this.writeString(N_KITES, px, py, pz, p.position.x, p.position.z);
          const streaming = this.stream > 0.45 && alt > LOW_ALT;
          this.lowCd -= dt;
          if (streaming) {
            this.highTime += dt;
            const mile = Math.floor(this.highTime / 15);
            if (mile > this.mile) { this.mile = mile; g.hud.toast('TAIL STREAMING!', `${Math.min(HOLD_NEED, Math.floor(this.highTime))} s held - ${Math.max(0, HOLD_NEED - Math.floor(this.highTime))} s to go`); }
            this.setHud(`TAIL HOLD ${Math.floor(this.highTime)}/${HOLD_NEED}s - tail streaming, kite up`);
            if (this.highTime >= HOLD_NEED) { this.endRent(PAY.job, 'KITE MASTER!', `+${PAY.job} dollars - ${HOLD_NEED} seconds with the tail streaming`); }
          } else if (alt <= LOW_ALT && this.lowCd <= 0) {
            this.highTime = Math.max(0, this.highTime - 10); this.lowCd = 5; this.mile = Math.floor(this.highTime / 15);
            g.hud.toast('KITE TOO LOW', '-10 s - run to lift it');
            this.setHud(`TAIL HOLD ${Math.floor(this.highTime)}/${HOLD_NEED}s - too low, -10 s`);
          } else if (alt > LOW_ALT) {
            this.setHud(this.stream > 0.45 ? `TAIL HOLD ${Math.floor(this.highTime)}/${HOLD_NEED}s - tail streaming, kite up` : `TAIL HOLD ${Math.floor(this.highTime)}/${HOLD_NEED}s - tail sagging, wait for wind`);
          } else {
            this.setHud(`TAIL HOLD ${Math.floor(this.highTime)}/${HOLD_NEED}s - run to lift the kite`);
          }
          if (alt < 5 && this.crashLamp()) this.endRent(0, 'CRASHED INTO A LAMP POST!', 'Rental lost - mind the posts when the kite is low.');
        }
      }
    }
    if (!this.flying && !this.playerHiddenWritten) {
      this.playerHiddenWritten = true;
      this.setKite(N_KITES, 0, -10, 0, 0, false, 1);
      this.writeTail(N_KITES, 0, -10, 0, 0, false, t);
      const arr = this.posAttr.array as Float32Array;
      if (wantStrings && arr[N_KITES * 12]) { for (let k = 0; k < 12; k++) arr[N_KITES * 12 + k] = 0; this.stringDirty = true; }
    }
    if (wantSway) this.writeFlags(t);
    if (this.kiteDirty) { this.kiteDirty = false; this.kites.instanceMatrix.needsUpdate = true; }
    if (this.swayDirty) { this.swayDirty = false; this.sway.instanceMatrix.needsUpdate = true; }
    if (this.stringDirty) { this.stringDirty = false; this.posAttr.needsUpdate = true; }
  }
}

import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from '../systems/Bank';
import { charge, takeUpTo } from '../core/Wallet';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { dress, type Herd } from '../render/AnimalKit';

const CX = 400, CZ = -1480;
const X0 = 385, X1 = 415, SEG = 6, NSEG = 5;
const PEN_Z = -1454;
const RUN_T = 240, HOLD_T = 180, MEND_T = 2;
const NEAR = 300;

const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _p = new THREE.Vector3();
const _s = new THREE.Vector3(1, 1, 1);
const _up = new THREE.Vector3(0, 1, 0);
const _c = new THREE.Color();

interface Goat { x: number; z: number; y: number; yaw: number; state: 'graze' | 'seek' | 'push' | 'away' | 'back'; tx: number; tz: number; t: number; seg: number; _px?: number; _pz?: number; }

function tintedBox(w: number, h: number, d: number, x: number, y: number, z: number, hex: number): THREE.BufferGeometry {
  const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
  g.translate(x, y, z);
  const n = g.attributes.position.count;
  const col = new Float32Array(n * 3);
  _c.set(hex);
  for (let i = 0; i < n; i++) { col[i * 3] = _c.r; col[i * 3 + 1] = _c.g; col[i * 3 + 2] = _c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  return g;
}

function goatGeometry(): THREE.BufferGeometry {
  const parts = [
    tintedBox(1.15, 0.55, 0.5, 0, 0.65, 0, 0xd8cbb0),
    tintedBox(0.34, 0.32, 0.3, 0.68, 0.92, 0, 0xcfc0a0),
    tintedBox(0.08, 0.22, 0.07, 0.78, 1.18, 0.09, 0x8a7a5e),
    tintedBox(0.08, 0.22, 0.07, 0.78, 1.18, -0.09, 0x8a7a5e),
    tintedBox(0.12, 0.16, 0.12, -0.62, 0.8, 0, 0xd8cbb0),
    tintedBox(0.09, 0.42, 0.09, 0.42, 0.21, 0.18, 0xbfae8e),
    tintedBox(0.09, 0.42, 0.09, 0.42, 0.21, -0.18, 0xbfae8e),
    tintedBox(0.09, 0.42, 0.09, -0.42, 0.21, 0.18, 0xbfae8e),
    tintedBox(0.09, 0.42, 0.09, -0.42, 0.21, -0.18, 0xbfae8e),
  ];
  const geo = mergeGeometries(parts, false);
  parts.forEach((g) => g.dispose());
  return geo!;
}

export class GoatFenceLine implements System {
  static anchor = { x: CX, z: CZ, r: 80 };
  private group = new THREE.Group();
  private herd: Herd | null = null; // real animals (AnimalKit) in place of the boxes; ?animals=0 = boxes
  private disposed = false;
  private gyCache = new Map<string, number>();
  private goats: Goat[] = [];
  private goatBatch!: InstBatch;
  private shepherds: CharacterModel[] = [];
  private shepherdPos: { x: number; z: number; tx: number; tz: number }[] = [];
  private railMeshes: THREE.Mesh[] = [];
  private gapRings: InstHandle[] = [];
  private gateRing!: InstHandle;
  private cursorRing!: InstHandle;
  private blip = { x: CX, z: CZ, color: '#ff9a3c', size: 8 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private running = false;
  private elapsed = 0;
  private insideTime = 0;
  private cleanTime = 0;
  private slips = 0;
  private paidJob = false;
  private paidScore = false;
  private broken = new Array<boolean>(NSEG).fill(false);
  private mendCd = new Array<number>(NSEG).fill(0);
  private breakT = 12;
  private cursorX = X0 + 3;

  constructor(private game: Game) {
    (game as any).goatFenceLine = this;
    this.group.name = 'goat-fence-line';
    game.gfx.scene.add(this.group);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    this.build();
    this.resetGoats();
    game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
  }

  private gy(x: number, z: number): number {
    const k = `${Math.round(x)},${Math.round(z)}`;
    const hit = this.gyCache.get(k);
    if (hit !== undefined) return hit;
    let y = 56.5;
    try { const h = this.game.city.heightAt(x, z); if (Number.isFinite(h)) y = h; } catch { /* flat fallback */ }
    this.gyCache.set(k, y);
    return y;
  }

  private rail(x0: number, z0: number, x1: number, z1: number, parts: THREE.BufferGeometry[]) {
    const len = Math.hypot(x1 - x0, z1 - z0);
    const ang = Math.atan2(z1 - z0, x1 - x0);
    for (const h of [0.55, 1.05]) {
      const g = new THREE.BoxGeometry(len, 0.07, 0.07).toNonIndexed();
      g.rotateY(-ang);
      g.translate((x0 + x1) / 2, this.gy((x0 + x1) / 2, (z0 + z1) / 2) + h, (z0 + z1) / 2);
      parts.push(g);
    }
  }

  private build() {
    const postParts: THREE.BufferGeometry[] = [];
    const sideParts: THREE.BufferGeometry[] = [];
    for (let i = 0; i <= NSEG; i++) {
      const x = X0 + i * SEG;
      const g = new THREE.BoxGeometry(0.2, 1.35, 0.2).toNonIndexed();
      g.translate(x, this.gy(x, CZ) + 0.675, CZ);
      postParts.push(g);
      const cap = new THREE.BoxGeometry(0.3, 0.1, 0.3).toNonIndexed();
      cap.translate(x, this.gy(x, CZ) + 1.4, CZ);
      postParts.push(cap);
    }
    this.rail(X0, PEN_Z, X1, PEN_Z, sideParts);
    this.rail(X0, CZ, X0, PEN_Z, sideParts);
    this.rail(X1, CZ, X1, PEN_Z, sideParts);
    for (const parts of [postParts, sideParts]) {
      const geo = mergeGeometries(parts, false);
      parts.forEach((g) => g.dispose());
      if (!geo) continue;
      const mesh = new THREE.Mesh(geo, mats.look('wood'));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    for (let i = 0; i < NSEG; i++) {
      const parts: THREE.BufferGeometry[] = [];
      this.rail(X0 + i * SEG, CZ, X0 + (i + 1) * SEG, CZ, parts);
      const geo = mergeGeometries(parts, false);
      parts.forEach((g) => g.dispose());
      if (!geo) continue;
      const mesh = new THREE.Mesh(geo, mats.look('wood'));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
      this.railMeshes.push(mesh);
      this.gapRings.push(inst.add('ring', { x: X0 + i * SEG + SEG / 2, y: this.gy(X0 + i * SEG + SEG / 2, CZ) + 0.08, z: CZ, scale: 1.8, color: 0xff5533, owner: this.group, visible: false }));
    }
    if (!inst.hasKind('goat')) inst.defineKind('goat', goatGeometry(), mats.std({ vertexColors: true, roughness: 0.95 }));
    this.goatBatch = inst.batch('goat', 8, { owner: this.group });
    const shades = [0xefe6d0, 0xd8cbb0, 0xc2b18e, 0xe8dcc0, 0xbfae8e, 0xefe6d0, 0xd0bd9c, 0xcabfa4];
    for (let i = 0; i < 8; i++) this.goatBatch.setColorAt(i, _c.set(shades[i]));
    this.herd = dress(this.goatBatch, 'goat', { owner: this.group, yaw: Math.PI / 2 }); // the box goat looks to +x
    this.gateRing = inst.add('ring', { x: X0, y: this.gy(X0, CZ) + 0.08, z: CZ, scale: 2.2, color: 0xffd23f, owner: this.group });
    this.cursorRing = inst.add('ring', { x: this.cursorX, y: this.gy(this.cursorX, CZ) + 0.08, z: CZ + 1.2, scale: 1.4, color: 0x6ee7ff, owner: this.group, visible: false });
    props.add(this.group, 'stall', { x: 380, y: this.gy(380, -1470), z: -1470, rotY: Math.PI / 2, text: 'GOAT\nLINE', color: 0xd8a03c });
    props.add(this.group, 'barrier', { x: 418, y: this.gy(418, -1477), z: -1477, rotY: -0.3, color: 0xd8642a });
    props.add(this.group, 'lamp', { x: 420, y: this.gy(420, -1484), z: -1484 });
    props.add(this.group, 'floodlight', { x: 382, y: this.gy(382, -1488), z: -1488, rotY: Math.PI });
    props.add(this.group, 'crates', { x: 377, y: this.gy(377, -1475), z: -1475, rotY: 0.2 });
    for (let i = 0; i < 4; i++) {
      const m = new CharacterModel(MODELS[i % 2 ? 'woman' : 'man']);
      m.applyLook(randomLook('worker', i % 2 === 1, () => 0.2 + i * 0.13));
      const x = X0 + 4 + i * 8;
      m.object.position.set(x, this.gy(x, CZ - 2), CZ - 2);
      m.object.rotation.y = Math.PI;
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.group.add(m.object);
      this.shepherds.push(m);
      this.shepherdPos.push({ x, z: CZ - 2, tx: x + 3, tz: CZ - 4 });
    }
  }

  private resetGoats() {
    this.goats.length = 0;
    for (let i = 0; i < 8; i++) {
      const x = X0 + 3 + i * 3.4, z = CZ - 4 - (i % 3) * 4;
      this.goats.push({ x, z, y: this.gy(x, z), yaw: i * 0.8, state: 'graze', tx: x, tz: z, t: 2 + i, seg: 0 });
    }
    for (const g of this.goats) this.placeGoat(this.goats.indexOf(g), g);
  }

  private placeGoat(i: number, g: Goat) {
    _q.setFromAxisAngle(_up, g.yaw);
    _p.set(g.x, this.gy(g.x, g.z), g.z);
    _m.compose(_p, _q, _s);
    this.goatBatch.setMatrixAt(i, _m);
  }

  private insideCount(): number {
    let n = 0;
    for (const g of this.goats) if (g.state === 'graze' || g.state === 'seek' || g.state === 'push') n++;
    return n;
  }

  private open(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= 8 && h < 18;
  }

  start() {
    if (this.running || this.disposed) return;
    if (!charge(this.game, PAY.petty, 'goat fence entry')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars to enter`);
      return;
    }
    this.running = true;
    this.elapsed = 0; this.insideTime = 0; this.cleanTime = 0; this.slips = 0;
    this.paidJob = false; this.paidScore = false;
    this.broken.fill(false); this.mendCd.fill(0);
    this.breakT = 14;
    this.cursorX = X0 + 3;
    this.cursorRing.setVisible(true);
    for (let i = 0; i < NSEG; i++) { this.railMeshes[i].visible = true; this.gapRings[i].setVisible(false); }
    this.resetGoats();
    this.game.bus.emit('mission', { kind: 'start', id: 'goat-fence-line', text: 'Mend the goat fence' });
    this.game.hud.toast('GOAT FENCE', 'Walk the line with A and D - hold E at a gap');
  }

  stop() {
    if (!this.running) return;
    this.running = false;
    this.cursorRing.setVisible(false);
    this.setHud('');
  }

  private endRun(ok: boolean) {
    this.stop();
    this.game.bus.emit('mission', { kind: ok ? 'pass' : 'fail', id: 'goat-fence-line' });
    this.game.hud.toast(ok ? 'FENCE HELD' : 'HERD LOST', ok ? 'The goats stay put' : 'Too many slips');
  }

  private mend(seg: number) {
    if (!this.broken[seg]) return;
    this.broken[seg] = false;
    this.mendCd[seg] = 6;
    this.railMeshes[seg].visible = true;
    this.gapRings[seg].setVisible(false);
    this.game.hud.toast('GAP MENDED', 'Hold the line');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(X0 + seg * SEG + SEG / 2, 1, CZ) });
  }

  private slip(g: Goat, seg: number) {
    g.state = 'away'; g.t = 10;
    g.tx = g.x; g.tz = CZ - 12 - Math.random() * 4;
    this.slips++;
    this.cleanTime = 0;
    const lost = takeUpTo(this.game, PAY.petty, 'goat slipped through');
    this.game.hud.toast('GOAT THROUGH!', lost ? `${lost} dollars lost` : 'The goat slipped through');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/click_001.ogg', { volume: 0.6, position: new THREE.Vector3(g.x, 1, CZ) });
  }

  private stepGoat(i: number, g: Goat, d: number) {
    let speed = 0;
    if (g.state === 'graze') {
      g.t -= d;
      const dx = g.tx - g.x, dz = g.tz - g.z;
      if (dx * dx + dz * dz < 1 || g.t <= 0) {
        if (this.running && Math.random() < 0.55) {
          g.seg = Math.floor(Math.random() * NSEG);
          g.state = 'seek';
          g.tx = X0 + g.seg * SEG + SEG / 2; g.tz = CZ - 1.5;
        } else { g.tx = X0 + 3 + Math.random() * 28; g.tz = CZ - 3 - Math.random() * 20; g.t = 3 + Math.random() * 5; }
      } else { speed = 1.1; g.x += dx * speed * d / Math.max(0.01, Math.hypot(dx, dz)); g.z += dz * speed * d / Math.max(0.01, Math.hypot(dx, dz)); }
    } else if (g.state === 'seek') {
      const dx = g.tx - g.x, dz = g.tz - g.z, dist = Math.hypot(dx, dz);
      if (dist < 1.1) {
        if (this.broken[g.seg]) { this.slip(g, g.seg); }
        else { g.state = 'push'; g.t = 2 + Math.random() * 1.5; }
      } else { speed = 2.3; g.x += dx * speed * d / dist; g.z += dz * speed * d / dist; }
    } else if (g.state === 'push') {
      g.t -= d;
      if (this.broken[g.seg]) this.slip(g, g.seg);
      else if (g.t <= 0) {
        if (Math.random() < 0.35 && this.mendCd[g.seg] <= 0) {
          this.broken[g.seg] = true; this.railMeshes[g.seg].visible = false; this.gapRings[g.seg].setVisible(true);
          this.game.hud.toast('GAP OPEN', 'A goat pushed the fence');
        }
        g.state = 'graze'; g.t = 3 + Math.random() * 4;
        g.tx = X0 + 3 + Math.random() * 28; g.tz = CZ - 4 - Math.random() * 18;
      }
    } else if (g.state === 'away') {
      g.t -= d;
      const dx = g.tx - g.x, dz = g.tz - g.z, dist = Math.hypot(dx, dz);
      if (dist > 0.5) { speed = 3.4; g.x += dx * speed * d / dist; g.z += dz * speed * d / dist; }
      if (g.t <= 0) { g.state = 'back'; g.tx = X0 + 4 + Math.random() * 24; g.tz = CZ - 6; }
    } else {
      const dx = g.tx - g.x, dz = g.tz - g.z, dist = Math.hypot(dx, dz);
      if (dist < 1.2 || g.z > CZ - 1) { g.state = 'graze'; g.t = 3 + Math.random() * 4; }
      else { speed = 3.0; g.x += dx * speed * d / dist; g.z += dz * speed * d / dist; }
    }
    if (speed > 0) g.yaw = Math.atan2(-(g.z - (g._pz ?? g.z)), g.x - (g._px ?? g.x));
    g._px = g.x; g._pz = g.z;
    this.placeGoat(i, g);
  }

  private stepShepherds(d: number) {
    for (let i = 0; i < this.shepherds.length; i++) {
      const s = this.shepherdPos[i], m = this.shepherds[i];
      const dx = s.tx - s.x, dz = s.tz - s.z, dist = Math.hypot(dx, dz);
      if (dist < 0.4) { s.tx = X0 + 3 + ((i * 8 + Math.floor(this.game.time * 0.05 + i)) % 28); s.tz = CZ - 2 - (i % 2) * 2; }
      else { s.x += dx * d * 1.1 / dist; s.z += dz * d * 1.1 / dist; m.object.rotation.y = Math.atan2(dx, dz); }
      m.object.position.set(s.x, this.gy(s.x, s.z), s.z);
      m.locomote(dist < 0.4 ? 0 : 1.1);
      m.update(d);
    }
  }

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
    const dxc = cam.x - CX, dzc = cam.z - CZ;
    const near = dxc * dxc + dzc * dzc < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { this.setHud(''); return; }
    const player = this.game.player;
    const gateD2 = (player.position.x - X0) ** 2 + (player.position.z - CZ) ** 2;
    if (!this.running) {
      this.setHud(gateD2 < 36 && this.open() ? 'GOAT FENCE - mend the line, 4 minutes' : '');
      if (this.open() && !player.vehicle && !this.game.dead && gateD2 < 36) {
        (this.game as any).interact?.offer({
          id: 'goat-fence-start', x: X0, y: 1, z: CZ, r: 5, priority: 3,
          label: `Mend the goat fence - ${PAY.petty} dollars`, act: () => this.start(),
        });
      }
    } else {
      this.game.frameBlips.push(this.blip);
      this.elapsed += d;
      for (let i = 0; i < NSEG; i++) if (this.mendCd[i] > 0) this.mendCd[i] -= d;
      this.breakT -= d;
      if (this.breakT <= 0) {
        this.breakT = 12 + Math.random() * 8;
        const open: number[] = [];
        for (let i = 0; i < NSEG; i++) if (!this.broken[i] && this.mendCd[i] <= 0) open.push(i);
        if (open.length) {
          const seg = open[Math.floor(Math.random() * open.length)];
          this.broken[seg] = true; this.railMeshes[seg].visible = false; this.gapRings[seg].setVisible(true);
          this.game.hud.toast('GAP OPEN', 'A post came loose');
        }
      }
      const axis = this.game.input?.axis('KeyA', 'KeyD') ?? 0;
      if (axis) this.cursorX = Math.max(X0, Math.min(X1, this.cursorX + axis * 6 * d));
      this.cursorRing.set(this.cursorX, this.gy(this.cursorX, CZ) + 0.08, CZ + 1.2, 1.4);
      const seg = Math.max(0, Math.min(NSEG - 1, Math.floor((this.cursorX - X0) / SEG)));
      if (this.broken[seg]) {
        let clear = true;
        for (const g of this.goats) {
          const gx = X0 + seg * SEG + SEG / 2;
          if ((g.x - gx) ** 2 + (g.z - CZ) ** 2 < 12.25) { clear = false; break; }
        }
        if (clear && !player.vehicle && !this.game.dead) {
          (this.game as any).interact?.offer({
            id: 'goat-fence-mend', x: X0 + seg * SEG + SEG / 2, y: 1, z: CZ, r: 4, priority: 5, hold: MEND_T,
            label: 'Mend the gap - hold', act: () => this.mend(seg),
          });
        }
      }
      const allIn = this.insideCount() === 8;
      if (allIn) { this.insideTime += d; this.cleanTime += d; }
      if (this.insideTime >= HOLD_T && !this.paidJob) {
        this.paidJob = true;
        this.game.bus.emit('cash', { amount: PAY.job, reason: 'goat fence held' });
        this.game.hud.toast('HERD HELD', `+${PAY.job} dollars`);
      }
      if (this.cleanTime >= HOLD_T && !this.paidScore) {
        this.paidScore = true;
        this.game.bus.emit('cash', { amount: PAY.score, reason: 'no goat slipped' });
        this.game.hud.toast('PERFECT LINE', `+${PAY.score} dollars`);
      }
      if ((this.paidJob && this.paidScore) || this.elapsed >= RUN_T) { this.endRun(this.paidJob || this.paidScore); return; }
      this.setHud(`FENCE ${this.insideCount()}/8 in - ${Math.ceil(RUN_T - this.elapsed)}s - gaps ${this.broken.filter(Boolean).length}`);
    }
    for (let i = 0; i < this.goats.length; i++) this.stepGoat(i, this.goats[i], d);
    if (dxc * dxc + dzc * dzc < 120 * 120) this.stepShepherds(d);
  }

  debug() {
    return { active: this.running, visible: this.group.visible, goats: this.insideCount(), broken: this.broken.filter(Boolean).length, slips: this.slips, elapsed: Math.round(this.elapsed) };
  }

  busy() { return this.running; }

  dispose() {
    this.disposed = true;
    this.herd?.dispose();
    this.running = false;
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.goatBatch.dispose();
    for (const h of this.gapRings) h.remove();
    this.gateRing.remove(); this.cursorRing.remove();
    this.hud?.remove();
    delete (this.game as any).goatFenceLine;
  }
}

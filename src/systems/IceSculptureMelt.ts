// clearing: 32
/**
 * S2602 - Ice Sculpture Melt: carve fast, the sun is eating it.
 * One big ice block, four fine details. Every carve warms the block and the
 * sun keeps warming it, so fine carved details melt first: big shape fast,
 * details last, and do not dawdle. Flat forest plot at (1720, -1890),
 * ground y 83.5, open 08:00-14:00. Entry PAY.petty, 5 minutes: A/D picks a
 * detail, hold E carves it - 4 details pays PAY.job, 4 with no melt pays
 * PAY.score; a melt costs PAY.petty.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge, takeUpTo } from '../core/Wallet';

const CX = 1720, CZ = -1890, GY = 83.5, NEAR = 300, RUN_TIME = 300;
const N = 4;
const MELT_AT = [72, 84, 94, 104];
const COLLAPSE_AT = 112;
const TENT_X = -14, TENT_Z = -12;
const NAMES = ['Crown', 'Owl face', 'Snowflake', 'Wave'];
const _m = new THREE.Matrix4();
const _s = new THREE.Vector3();
const _col = new THREE.Color();

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.attributes.position.count, arr = new Float32Array(n * 3), c = new THREE.Color(hex);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return g;
}
function part(list: THREE.BufferGeometry[], g: THREE.BufferGeometry, hex: number, x: number, y: number, z: number, sx = 1, sy = 1, sz = 1, rx = 0, ry = 0, rz = 0): void {
  const gg = g.toNonIndexed();
  if (rx) gg.rotateX(rx); if (ry) gg.rotateY(ry); if (rz) gg.rotateZ(rz);
  gg.scale(sx, sy, sz); gg.translate(x, y, z);
  list.push(tint(gg, hex));
}

export class IceSculptureMelt implements System {
  static anchor = { x: CX, z: CZ, r: 90 };
  private group = new THREE.Group();
  private markers!: InstBatch;
  private puddle!: InstHandle;
  private block: THREE.Mesh | null = null;
  private iceMat = mats.unique({ color: 0xbfe6ff, roughness: 0.22, metalness: 0.05, transparent: true, opacity: 0.97 });
  private detailMeshes: THREE.Mesh[] = [];
  private detailPos: { x: number; y: number; z: number }[] = [
    { x: -1.0, y: 1.95, z: 0.55 }, { x: 0.9, y: 2.0, z: -0.5 },
    { x: -0.35, y: 1.9, z: 1.15 }, { x: 1.15, y: 1.7, z: 0.95 },
  ];
  private disposed = false;
  private running = false;
  private carved: boolean[] = [false, false, false, false];
  private carveOrder: number[] = [];
  private sel = 0;
  private prevAxis = 0;
  private warmth = 0;
  private meltCount = 0;
  private meltCharged = false;
  private timeLeft = 0;
  private meltAcc = 0;
  private lastWarmShown = -1;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#9fe8ff', size: 9 };

  constructor(private game: Game) {
    (game as any).iceSculptureMelt = this;
    this.group.name = 'ice-sculpture-melt';
    this.group.position.set(CX, GY, CZ);
    this.game.gfx.scene.add(this.group);
    this.build();
    this.markers = inst.batch('orb', N, { owner: this.group, base: new THREE.Matrix4().makeScale(0.22, 0.22, 0.22), color: 0x9fe8ff });
    this.puddle = inst.add('disc', { x: CX, y: GY + 0.05, z: CZ, scale: 2.2, color: 0x7ec8f0, owner: this.group });
    this.refreshMarkers();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#cfeeff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'ice-sculpture', name: 'ICE SCULPTURE', glyph: 'I', bg: '#2980b9',
        rows: () => [
          { t: 'Ice Sculpture Melt', s: this.running ? `${this.carvedCount()}/4 carved - warmth ${Math.round(this.warmth)}` : this.open() ? `Open 08:00-14:00 - entry ${PAY.petty} dollars` : 'Closed - opens 08:00', c: '#9fe8ff' },
          { t: 'Carve a sculpture', s: `4 details pays ${PAY.job} dollars, no melt pays ${PAY.score} dollars`, act: () => this.start() },
        ],
      });
    } catch { /* phone optional */ }
    game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
  }

  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= 8 && h < 14; }
  busy(): boolean { return this.running; }
  private carvedCount(): number { return this.carved.reduce((a, c) => a + (c ? 1 : 0), 0); }

  private build() {
    const parts: THREE.BufferGeometry[] = [];
    // Slabs, planks and a work bench under the block (grounded, not floating).
    part(parts, new THREE.BoxGeometry(8, 0.22, 6.4), 0x8d9aa8, 0, 0.11, 0);
    part(parts, new THREE.BoxGeometry(8, 0.08, 0.45), 0xd8c48a, 0, 0.25, -2.9);
    part(parts, new THREE.BoxGeometry(8, 0.08, 0.45), 0xd8c48a, 0, 0.25, 2.9);
    part(parts, new THREE.BoxGeometry(2.4, 0.5, 2.2), 0x6b4f2e, 0, 0.47, 0);
    part(parts, new THREE.BoxGeometry(2.6, 0.12, 2.4), 0x8a6a40, 0, 0.76, 0);
    for (let i = 0; i < 4; i++) part(parts, new THREE.BoxGeometry(0.4, 0.5, 0.4), 0x5a4630, -3.4 + i * 2.3, 0.25, -3.2);
    const geo = mergeGeometries(parts, false);
    parts.forEach((p) => p.dispose());
    if (geo) {
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.9 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    // The ice block itself: one big chunk, its own material so it can warm.
    this.block = new THREE.Mesh(new THREE.BoxGeometry(3.4, 1.9, 2.6), this.iceMat);
    this.block.position.set(0, 1.77, 0);
    this.block.castShadow = false; this.block.receiveShadow = true;
    this.group.add(this.block);
    // A carved detail shape per marker, hidden until carved.
    const shapes = [
      new THREE.ConeGeometry(0.32, 0.55, 6),
      new THREE.SphereGeometry(0.32, 12, 8),
      new THREE.OctahedronGeometry(0.34),
      new THREE.CylinderGeometry(0.42, 0.42, 0.16, 10),
    ];
    const detailMat = mats.std({ color: 0xeaf9ff, roughness: 0.15, metalness: 0.1, emissive: 0x66ccff, emissiveIntensity: 0.35 });
    for (let i = 0; i < N; i++) {
      const mesh = new THREE.Mesh(shapes[i], detailMat);
      mesh.position.set(this.detailPos[i].x, this.detailPos[i].y, this.detailPos[i].z);
      mesh.visible = false; mesh.castShadow = false;
      this.detailMeshes.push(mesh);
      this.group.add(mesh);
    }
    props.add(this.group, 'tent', { x: TENT_X, z: TENT_Z, rotY: 0.5, color: 0x35a8e0 });
    props.add(this.group, 'stall', { x: -11, z: -12, rotY: -0.4, text: 'ICE\nCARVING', color: 0x35a8e0 });
    props.add(this.group, 'lamp', { x: -19, z: -12 });
    props.add(this.group, 'floodlight', { x: -8, z: -12, rotY: -0.6 });
    props.add(this.group, 'crates', { x: -9.5, z: -12, rotY: 0.35, color: 0x35a8e0 });
    props.add(this.group, 'cones', { x: -17.5, z: -12, rotY: 0.2 });
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  /** Marker colour: uncarved cyan, selected pulsing gold, carved green. */
  private refreshMarkers() {
    for (let i = 0; i < N; i++) {
      const p = this.detailPos[i];
      const pulse = this.running && i === this.sel ? 1.25 + Math.sin(this.game.time * 6) * 0.15 : 1;
      _m.makeTranslation(p.x, p.y + 0.45, p.z);
      _m.scale(_s.set(pulse, pulse, pulse));
      this.markers.setMatrixAt(i, _m);
      this.markers.setColorAt(i, _col.setHex(this.carved[i] ? 0x4dff88 : this.running && i === this.sel ? 0xffd23f : 0x9fe8ff));
    }
  }

  private applyWarmthVisual() {
    if (!this.block) return;
    const k = Math.min(1, this.warmth / COLLAPSE_AT);
    const sy = 1 - 0.42 * k, sxz = 1 - 0.1 * k;
    this.block.scale.set(sxz, sy, sxz);
    this.block.position.y = 1.77 - (1 - sy) * 0.95;
    this.iceMat.color.setHSL(0.55 - 0.18 * k, 0.7, 0.78 - 0.08 * k);
    this.iceMat.opacity = 0.97 - 0.25 * k;
    for (let i = 0; i < N; i++) {
      if (!this.detailMeshes[i]) continue;
      this.detailMeshes[i].visible = this.carved[i];
      this.detailMeshes[i].scale.setScalar(this.carved[i] ? 1 - 0.45 * k : 1);
    }
    this.puddle.set(CX, GY + 0.05, CZ, 2.2 + 3.2 * k);
    const w = Math.round(this.warmth);
    if (w !== this.lastWarmShown) { this.lastWarmShown = w; }
  }

  start() {
    if (this.running || this.disposed) return;
    if (!this.open()) { this.game.hud.toast('ICE SCULPTURE CLOSED', 'Opens 08:00 - 14:00'); return; }
    if (!charge(this.game, PAY.petty, 'ice sculpture entry')) { this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars needed`); return; }
    this.running = true;
    this.carved = [false, false, false, false];
    this.carveOrder = []; this.sel = 0; this.warmth = 0;
    this.meltCount = 0; this.meltCharged = false;
    this.timeLeft = RUN_TIME; this.meltAcc = 0; this.lastWarmShown = -1;
    this.applyWarmthVisual();
    this.refreshMarkers();
    this.game.bus.emit('mission', { kind: 'start', id: 'ice-sculpture-melt', text: 'Carve 4 details before the sun eats them' });
    this.game.hud.toast('ICE SCULPTURE', 'A/D picks a detail, hold E to carve it');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, GY + 1, CZ) });
  }

  stop() {
    if (!this.running) return;
    this.running = false; this.setHud('');
    this.game.bus.emit('mission', { kind: 'abandon', id: 'ice-sculpture-melt' });
    this.carved = [false, false, false, false]; this.carveOrder = [];
    this.warmth = 0; this.meltCount = 0;
    this.applyWarmthVisual();
    this.refreshMarkers();
  }

  private carve() {
    if (!this.running) return;
    const i = this.sel;
    if (this.carved[i]) { this.game.hud.toast(`${NAMES[i].toUpperCase()} DONE`, 'A/D picks another detail'); return; }
    this.carved[i] = true;
    this.carveOrder.push(i);
    this.warmth = Math.min(COLLAPSE_AT + 4, this.warmth + 10);
    this.applyWarmthVisual();
    this.refreshMarkers();
    (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/impactGlass_light_001.ogg', { volume: 0.45, position: new THREE.Vector3(CX + this.detailPos[i].x, GY + 2, CZ + this.detailPos[i].z) });
    if (this.carvedCount() >= N) { this.finish(true); return; }
    // Auto-advance to the next uncarved detail, so speed players keep going.
    for (let k = 1; k <= N; k++) { const j = (i + k) % N; if (!this.carved[j]) { this.sel = j; break; } }
    this.game.hud.toast(`${NAMES[i].toUpperCase()} CARVED - ${this.carvedCount()}/4`, `Block warmth ${Math.round(this.warmth)} - keep going`);
  }

  private finish(ok: boolean) {
    if (!ok) {
      this.running = false;
      takeUpTo(this.game, PAY.petty, 'ice sculpture melted');
      this.game.bus.emit('mission', { kind: 'fail', id: 'ice-sculpture-melt' });
      this.game.hud.toast('BLOCK MELTED', `${PAY.petty} dollars lost - the sun won`);
      this.stop();
      return;
    }
    const perfect = this.meltCount === 0;
    const pay = perfect ? PAY.score : PAY.job;
    this.running = false; this.setHud('');
    this.game.bus.emit('cash', { amount: pay, reason: 'ice sculpture carved' });
    this.game.bus.emit('mission', { kind: 'pass', id: 'ice-sculpture-melt' });
    this.game.hud.toast(perfect ? 'FLAWLESS SCULPTURE - 4/4' : 'SCULPTURE DONE - 4/4', `+${pay} dollars`);
    this.carved = [false, false, false, false]; this.carveOrder = [];
    this.warmth = 0; this.meltCount = 0;
    this.applyWarmthVisual();
    this.refreshMarkers();
  }

  private meltTick() {
    if (!this.running) return;
    const h = this.game.gfx.timeOfDay;
    const peak = Math.max(0, Math.sin(((h - 8) / 6) * Math.PI));
    this.warmth = Math.min(COLLAPSE_AT + 4, this.warmth + 0.5 + 0.9 * peak - 0.35);
    if (this.warmth >= COLLAPSE_AT) { this.finish(false); return; }
    while (this.meltCount < N && this.warmth >= MELT_AT[this.meltCount] && this.carveOrder.length > 0) {
      const i = this.carveOrder.pop()!;
      this.carved[i] = false;
      this.meltCount++;
      if (!this.meltCharged) {
        this.meltCharged = true;
        takeUpTo(this.game, PAY.petty, 'ice sculpture melt');
      }
      this.game.hud.toast(`${NAMES[i].toUpperCase()} MELTED`, `${PAY.petty} dollars lost - carve it again, fast`);
      (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/impactGlass_heavy_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, GY + 2, CZ) });
    }
    this.applyWarmthVisual();
    this.refreshMarkers();
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) return;
    const d = Math.min(dt, 0.05);
    if (this.running) {
      this.timeLeft -= d;
      // A/D picks the detail (edge-detected so holding the key steps once).
      const ax = this.game.input.axis('KeyA', 'KeyD');
      if (ax > 0.5 && this.prevAxis <= 0.5) this.sel = (this.sel + 1) % N;
      else if (ax < -0.5 && this.prevAxis >= -0.5) this.sel = (this.sel + N - 1) % N;
      this.prevAxis = ax;
      this.meltAcc += d;
      if (this.meltAcc >= 1) { this.meltAcc = 0; this.meltTick(); if (!this.running) return; }
      if (this.timeLeft <= 0) {
        this.game.bus.emit('mission', { kind: 'fail', id: 'ice-sculpture-melt' });
        this.game.hud.toast('TIME UP', `${this.carvedCount()}/4 carved - the sun had its way`);
        this.stop();
      } else {
        this.setHud(`CARVE ${this.carvedCount()}/4 - ${NAMES[this.sel]} - warmth ${Math.round(this.warmth)} - ${Math.ceil(this.timeLeft)}s left`);
        this.refreshMarkers();
      }
    } else {
      this.setHud('');
    }
    // Offers.
    const p = this.game.player.position;
    const tentD = (p.x - (CX + TENT_X)) ** 2 + (p.z - (CZ + TENT_Z)) ** 2;
    if (!this.running && this.open() && !this.game.player.vehicle && !this.game.dead && tentD < 49) {
      (this.game as any).interact?.offer({
        id: 'ice-sculpture-entry', x: CX + TENT_X, y: GY + 1, z: CZ + TENT_Z, r: 6, priority: 3, hold: 0.5,
        label: `Carve an ice sculpture - entry ${PAY.petty} dollars`,
        act: () => this.start(),
      });
    }
    if (this.running && !this.game.player.vehicle && !this.game.dead && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 36) {
      (this.game as any).interact?.offer({
        id: 'ice-sculpture-carve', x: CX, y: GY + 1.5, z: CZ, r: 6, priority: 4, hold: 1.0,
        label: `Carve ${NAMES[this.sel]} - warmth ${Math.round(this.warmth)}`,
        act: () => this.carve(),
      });
    }
    if (this.open()) this.game.frameBlips.push(this.blip);
  }

  debug() {
    return { active: this.running, visible: this.group.visible, carved: this.carvedCount(), warmth: Math.round(this.warmth), melts: this.meltCount, open: this.open(), timeLeft: Math.ceil(Math.max(0, this.timeLeft)) };
  }

  dispose() {
    this.disposed = true; this.running = false; this.setHud('');
    this.game.gfx.scene.remove(this.group);
    // Only our own geometries: PropKit meshes share cached geometry.
    this.block?.geometry.dispose();
    for (const m of this.detailMeshes) m.geometry.dispose();
    this.iceMat.dispose();
    try { this.markers.dispose(); this.puddle.remove(); } catch { /* already gone */ }
    this.hud?.remove();
    delete (this.game as any).iceSculptureMelt;
  }
}

/**
 * S3743 Crown Heights Water Main - the crate chain.
 * A burst pipe on a stone kerb at (-12, -32) on the pavement west of street x = 0.
 * One hold offer (PAY.petty) starts a 120 s burst: the sheet rises and pushes.
 * Hold 1 s to shove the next crate only while the sheet pushes it - a dry shove
 * costs 10 s of burst. A shoved crate knocks the next one on (crates 1-3 and 5
 * chain themselves); crates 0 and 4 need a hand. 6 chained crates pay PAY.job.
 * At rest only the gold WATER sign and one small ring show.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { mats } from '../render/Mats';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';

const CX = -12, CZ = -32;
const X0 = -13, X1 = -11, Z0 = -41, Z1 = -23;
const PIPE_X = -12, PIPE_Z = -40;
const NEAR = 300;
const BURST = 120;
const N = 6;
const SEED = new Set([0, 4]); // crates a hand must shove; the rest chain on
const _m = new THREE.Matrix4();
const _c = new THREE.Color();

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex);
  const n = g.attributes.position.count;
  const arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return g;
}

interface Crate { x: number; z: number; sx: number; sz: number; state: number; t: number }

export class CrownHeightsWaterMain implements System {
  static anchor = { x: CX, z: CZ, r: 40 };

  private group = new THREE.Group();
  private liveGroup = new THREE.Group();
  private startRing!: InstHandle;
  private cratesBatch: InstBatch | null = null;
  private crates: Crate[] = [];
  private sheet: THREE.Mesh | null = null;
  private jet: THREE.Mesh | null = null;
  private lampHead: THREE.Mesh | null = null;
  private sheetMat = mats.unique({ color: 0x2fa8dd, transparent: true, opacity: 0.1, roughness: 0.15, metalness: 0.1, depthWrite: false });
  private lampMat = mats.unique({ color: 0x332211, emissive: 0xffc83d, emissiveIntensity: 0.4, roughness: 0.4 });
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 9 };
  private bursting = false;
  private burstT = 0;
  private elapsed = 0;
  private depth = 0;
  private chainIdx = -1; // crate scheduled to chain itself
  private chainT = 0;
  private myGeos: THREE.BufferGeometry[] = [];
  private disposed = false;

  constructor(private game: Game) {
    (game as any).crownHeightsWaterMain = this;
    this.group.name = 'crown-heights-water-main';
    game.gfx.scene.add(this.group);
    this.liveGroup.name = 'crown-heights-water-main-live';
    this.liveGroup.visible = false;
    this.group.add(this.liveGroup);
    props.add(this.group, 'sign', { x: -12.7, z: CZ, rotY: Math.PI / 2, text: 'WATER', color: 0xd8a41c });
    this.buildPipe();
    this.buildSheet();
    props.add(this.liveGroup, 'neon', { x: -12.7, y: 4.2, z: -36, rotY: Math.PI / 2, text: 'WATER', color: 0xffd23f });
    props.add(this.liveGroup, 'lamp', { x: -13.6, z: -26, color: 0xffd23f });
    props.add(this.liveGroup, 'floodlight', { x: -13.5, z: -38.5, rotY: Math.PI / 2, color: 0x9fdcff });
    props.add(this.liveGroup, 'barrier', { x: -12, z: -22.4, rotY: Math.PI / 2, color: 0xff8a2a });
    props.add(this.liveGroup, 'cones', { x: -13.4, z: -30, rotY: Math.PI / 2, color: 0xff7a2a });
    this.cratesBatch = inst.batch('box', N, { owner: this.group, base: new THREE.Matrix4().makeScale(1.1, 0.9, 1.1), color: 0x9a6b3f });
    this.cratesBatch.visible = false;
    for (let i = 0; i < N; i++) {
      const x = i % 2 ? -11.65 : -12.35, z = -38.5 + i * 1.55;
      this.crates.push({ x, z, sx: x, sz: z, state: 0, t: 0 });
      this.placeCrate(i);
      this.cratesBatch.setColorAt(i, _c.setHex(i % 2 ? 0xa97a48 : 0x8a5f36));
    }
    this.startRing = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 1.5, color: 0xffd23f, owner: this.group });
    if (game.hud?.region) {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      game.hud.region('bc').appendChild(this.hud);
    }
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'crown-water-main', name: 'CROWN WATER', glyph: 'W', bg: '#8a6a1c',
        rows: () => [
          { t: 'Burst main on the Crown Heights pavement', s: this.bursting ? `Burst on, ${Math.ceil(this.burstT)}s left - chain the crates` : `Idle - hold at the pipe to burst it`, c: '#ffd23f' },
          { t: 'Burst the main', s: `${PAY.petty} dollars, 6 crates pay ${PAY.job} dollars`, act: () => this.start() },
        ],
      });
    } catch { /* phone optional */ }
  }

  busy(): boolean { return this.bursting; }

  debug() {
    return { active: this.bursting, visible: this.group.visible, bursting: this.bursting, burstT: Math.round(this.burstT * 10) / 10, depth: Math.round(this.depth * 100) / 100, done: this.crates.filter((c) => c.state === 2).length, busy: this.busy() };
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private placeCrate(i: number) {
    const c = this.crates[i];
    _m.makeTranslation(c.x, 0.5, c.z);
    this.cratesBatch?.setMatrixAt(i, _m);
  }

  private buildPipe() {
    const parts: THREE.BufferGeometry[] = [];
    const add = (g: THREE.BufferGeometry, hex: number) => { parts.push(tint(g, hex)); };
    const kerb = new THREE.BoxGeometry(2.6, 0.22, 20); kerb.translate(CX, 0.11, CZ); add(kerb, 0x9a9a94);
    const main = new THREE.CylinderGeometry(0.55, 0.55, 11, 12); main.rotateX(Math.PI / 2); main.translate(CX, 0.7, -34.5); add(main, 0x5a6a72);
    const riser = new THREE.CylinderGeometry(0.4, 0.4, 1.3, 10); riser.translate(PIPE_X, 1.25, PIPE_Z); add(riser, 0x6d7d84);
    const cap = new THREE.CylinderGeometry(0.5, 0.5, 0.3, 10); cap.translate(PIPE_X, 1.95, PIPE_Z); add(cap, 0xc8562a);
    for (const fz of [-39, -31.5]) { const f = new THREE.BoxGeometry(1.3, 1.3, 0.3); f.translate(PIPE_X, 0.65, fz); add(f, 0x39434a); }
    const valve = new THREE.TorusGeometry(0.32, 0.06, 8, 16); valve.rotateX(Math.PI / 2); valve.translate(PIPE_X, 2.15, PIPE_Z); add(valve, 0xd8a41c);
    const stem = new THREE.CylinderGeometry(0.06, 0.06, 0.3, 8); stem.translate(PIPE_X, 2.05, PIPE_Z); add(stem, 0x9aa3ad);
    const pole = new THREE.CylinderGeometry(0.06, 0.08, 3.8, 8); pole.translate(-13.4, 1.9, -39); add(pole, 0x39434a);
    const drain = new THREE.BoxGeometry(2, 0.08, 1); drain.translate(CX, 0.28, -23); add(drain, 0x2c3438);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.myGeos.push(geo);
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.55, metalness: 0.55 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.liveGroup.add(mesh);
    const lgeo = new THREE.SphereGeometry(0.18, 10, 8);
    this.myGeos.push(lgeo);
    this.lampHead = new THREE.Mesh(lgeo, this.lampMat);
    this.lampHead.position.set(-13.4, 3.95, -39);
    this.liveGroup.add(this.lampHead);
  }

  private buildSheet() {
    const geo = new THREE.PlaneGeometry(X1 - X0, Z1 - Z0);
    geo.rotateX(-Math.PI / 2);
    this.myGeos.push(geo);
    this.sheet = new THREE.Mesh(geo, this.sheetMat);
    this.sheet.position.set(CX, 0.06, CZ);
    this.sheet.renderOrder = 2; this.sheet.castShadow = false; this.sheet.receiveShadow = false;
    this.sheet.visible = false;
    this.liveGroup.add(this.sheet);
    const jgeo = new THREE.CylinderGeometry(0.28, 0.55, 2.6, 10, 1, true);
    this.myGeos.push(jgeo);
    this.jet = new THREE.Mesh(jgeo, this.sheetMat);
    this.jet.position.set(PIPE_X, 3, PIPE_Z);
    this.jet.renderOrder = 3; this.jet.castShadow = false; this.jet.visible = false;
    this.liveGroup.add(this.jet);
  }

  start() { this.startBurst(); }

  stop() { this.endBurst(false); }

  private startBurst() {
    if (this.bursting || this.disposed) return;
    if (!charge(this.game, PAY.petty, 'crown heights water main burst')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars needed to burst the main`);
      return;
    }
    this.resetCrates();
    this.liveGroup.visible = true;
    this.bursting = true; this.burstT = BURST; this.elapsed = 0; this.depth = 0;
    this.chainIdx = -1; this.chainT = 0;
    this.startRing.setColor(0xff3344);
    this.game.bus.emit('mission', { kind: 'start', id: 'crown-heights-water-main', text: 'Crate chain - shove two crates, let the water chain the rest' });
    this.game.hud.toast('MAIN BURST!', 'Sheet is rising - hold to shove a crate when it pushes');
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(PIPE_X, 1, PIPE_Z) }); } catch { /* optional */ }
  }

  private endBurst(won: boolean) {
    if (!this.bursting) return;
    this.bursting = false; this.depth = 0; this.chainIdx = -1;
    this.liveGroup.visible = false;
    this.resetCrates();
    this.startRing.setColor(0xffd23f);
    if (this.sheet) this.sheet.visible = false;
    if (this.jet) this.jet.visible = false;
    this.setHud('');
    if (won) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'crown heights crate chain' });
      this.game.hud.toast('CHAIN COMPLETE', `6 crates chained - +${PAY.job} dollars`);
      this.game.bus.emit('mission', { kind: 'pass', id: 'crown-heights-water-main', text: 'All 6 crates chained to the drain' });
    } else {
      this.game.hud.toast('BURST DRIED UP', 'Hold at the pipe to burst the main again');
      this.game.bus.emit('mission', { kind: 'fail', id: 'crown-heights-water-main', text: 'The burst dried up' });
    }
  }

  private resetCrates() {
    for (let i = 0; i < N; i++) {
      const c = this.crates[i];
      c.x = c.sx = i % 2 ? -11.65 : -12.35; c.z = c.sz = -38.5 + i * 1.55; c.state = 0; c.t = 0;
      this.placeCrate(i);
    }
    if (this.cratesBatch) this.cratesBatch.visible = false;
  }

  private nextCrate(): number {
    for (let i = 0; i < N; i++) if (this.crates[i].state === 0) return i;
    return -1;
  }

  private pushReady(): boolean { return this.bursting && this.elapsed >= 2; }

  private shoveNext() {
    if (!this.bursting || this.game.player.vehicle || this.game.dead) return;
    const idx = this.nextCrate();
    if (idx < 0) return;
    if (!this.pushReady()) {
      this.burstT = Math.max(0, this.burstT - 10);
      this.game.hud.toast('DRY SHOVE', 'Sheet is not pushing yet - 10s lost');
      try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5, position: new THREE.Vector3(PIPE_X, 1, PIPE_Z) }); } catch { /* optional */ }
      return;
    }
    this.beginSlide(idx);
    this.game.hud.toast('CRATE SHOVED', `Crate ${idx + 1}/6 - watch the chain`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/whoosh_001.ogg', { volume: 0.5, position: new THREE.Vector3(this.crates[idx].x, 1, this.crates[idx].z) }); } catch { /* optional */ }
  }

  private beginSlide(idx: number) {
    const c = this.crates[idx];
    if (c.state !== 0) return;
    c.state = 1; c.t = 0;
  }

  private finishSlide(idx: number) {
    const c = this.crates[idx];
    c.state = 2;
    if (this.crates.every((cr) => cr.state === 2)) { this.endBurst(true); return; }
    const nx = idx + 1;
    if (nx < N && !SEED.has(nx)) { this.chainIdx = nx; this.chainT = 0.7; }
  }

  update(dt: number) {
    if (this.disposed) return;
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const far = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 > NEAR * NEAR;
    this.group.visible = !far;
    if (far) { this.setHud(''); return; }
    const p = this.game.player.position;
    const nearPipe = Math.hypot(p.x - PIPE_X, p.z - PIPE_Z) < 8;
    this.liveGroup.visible = this.bursting;
    if (this.cratesBatch && this.cratesBatch.visible !== this.bursting) this.cratesBatch.visible = this.bursting;
    if (!this.bursting) {
      this.lampMat.emissiveIntensity = 0.35;
      if (nearPipe && !this.game.player.vehicle && !this.game.dead) {
        (this.game as any).interact?.offer({
          id: 'crown-heights-water-main', x: PIPE_X, y: 1, z: PIPE_Z, r: 6, priority: 8, hold: 1,
          label: `Hold: burst the main - ${PAY.petty} dollars`,
          act: () => this.startBurst(),
        });
        this.setHud(`Hold at the pipe to burst the main - ${PAY.petty} dollars`);
      } else this.setHud(Math.hypot(p.x - CX, p.z - CZ) < 14 ? 'Burst the main, chain 6 crates to the drain' : '');
      return;
    }
    this.elapsed += d;
    this.burstT -= d;
    if (this.burstT <= 0) { this.endBurst(false); return; }
    this.depth = Math.min(1, this.elapsed / 3);
    if (this.sheet) {
      this.sheet.visible = this.depth > 0.02;
      if (this.sheet.visible) this.sheet.position.y = 0.06 + 0.38 * this.depth;
    }
    if (this.jet) {
      this.jet.visible = this.depth > 0.05;
      if (this.jet.visible) this.jet.scale.set(1, 1 + Math.sin(this.game.time * 9) * 0.12, 1);
    }
    this.sheetMat.opacity = 0.12 + 0.45 * this.depth;
    this.lampMat.emissiveIntensity = 0.8 + Math.sin(this.game.time * 5) * 0.5;
    // Slides: each crate travels 1.4 m north into the next crate's spot.
    for (let i = 0; i < N; i++) {
      const c = this.crates[i];
      if (c.state !== 1) continue;
      c.t += d / 0.7;
      if (c.t >= 1) { c.x = -12 + (i % 2 ? 0.35 : -0.35); c.z = c.sz + 1.4; this.placeCrate(i); this.finishSlide(i); }
      else { c.x = c.sx + (-12 + (i % 2 ? 0.35 : -0.35) - c.sx) * c.t; c.z = c.sz + 1.4 * c.t; this.placeCrate(i); }
    }
    if (this.chainIdx >= 0) {
      this.chainT -= d;
      if (this.chainT <= 0) { const idx = this.chainIdx; this.chainIdx = -1; this.beginSlide(idx); }
    }
    this.game.frameBlips.push(this.blip);
    const idx = this.nextCrate();
    const done = N - (idx < 0 ? 0 : N - idx);
    if (idx >= 0 && !this.game.player.vehicle && !this.game.dead && Math.hypot(p.x - this.crates[idx].x, p.z - this.crates[idx].z) < 4.5) {
      (this.game as any).interact?.offer({
        id: 'crown-heights-water-main', x: this.crates[idx].x, y: 1, z: this.crates[idx].z, r: 4.5, priority: 8, hold: 1,
        label: this.pushReady() ? `Hold: shove crate ${idx + 1}/6` : `Hold: shove crate ${idx + 1}/6 (dry - 10s)`,
        act: () => this.shoveNext(),
      });
    }
    this.setHud(this.pushReady()
      ? `CHAIN ${done}/6 - ${Math.ceil(this.burstT)}s left${SEED.has(idx) ? ' - shove a crate' : ' - chain is rolling'}`
      : `Sheet rising... ${Math.ceil(this.burstT)}s left`);
  }

  dispose() {
    this.disposed = true; this.bursting = false;
    this.game.gfx.scene.remove(this.group);
    this.startRing.remove();
    this.cratesBatch?.dispose();
    for (const g of this.myGeos) g.dispose();
    this.sheetMat.dispose();
    this.lampMat.dispose();
    this.hud?.remove();
    delete (this.game as any).crownHeightsWaterMain;
  }
}

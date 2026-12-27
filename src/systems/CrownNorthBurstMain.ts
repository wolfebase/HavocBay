/**
 * Crown Heights Burst Main - the sheet pushes one crate into the next.
 * A stone burst-main front on the pavement south of street z = -328 at
 * (292, -316), green and gold. One hold offer (PAY.petty) starts a 150 s
 * burst: the water sheet rises and drives the front crate east toward the
 * drain. Tap to push only the crate the sheet is driving - a dry push (sheet
 * not yet on it) costs 10 s. Crates 0 and 3 need a hand; 1, 2, 4 and 5 chain
 * themselves off the crate in front, so two pushes chain all six. Six chained
 * crates pay PAY.job; a sheet that floods the kerb raises heat. At rest only
 * the BURST neon and one 3 m ring show on the pavement; pipe, sheet, jet,
 * crates, props and the kerb car appear only while a burst is live.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { mats } from '../render/Mats';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';

const CX = 292, CZ = -316;
const PIPE_X = 284, PIPE_Z = -316;
const NEAR = 300;
const BURST = 150;
const N = 6;
const STEP = 2.6;
const SEED = new Set([0, 3]); // crates a hand must push; the rest chain on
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

export class CrownNorthBurstMain implements System {
  static anchor = { x: CX, z: CZ, r: 40 };

  private group = new THREE.Group();
  private liveGroup = new THREE.Group();
  private startRing!: InstHandle;
  private cratesBatch: InstBatch | null = null;
  private crates: Crate[] = [];
  private car: Vehicle | null = null;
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
  private chainIdx = -1;
  private chainT = 0;
  private flooded = false;
  private myGeos: THREE.BufferGeometry[] = [];
  private disposed = false;

  constructor(private game: Game) {
    (game as any).crownNorthBurstMain = this;
    this.group.name = 'crown-north-burst-main';
    game.gfx.scene.add(this.group);
    this.liveGroup.name = 'crown-north-burst-main-live';
    this.liveGroup.visible = false;
    this.group.add(this.liveGroup);
    // At rest: only the BURST neon and the 3 m ring below. The stone front
    // and burst pipe are built into liveGroup by buildFront().
    props.add(this.group, 'neon', { x: CX, y: 4.2, z: CZ, text: 'BURST', color: 0xffd23f });
    this.buildFront();
    // Run-only dressing, all on the pavement (z >= -318.5, lanes stay free).
    props.add(this.liveGroup, 'lamp', { x: 286, z: -314, color: 0xffd23f });
    props.add(this.liveGroup, 'floodlight', { x: 301, z: -314, rotY: Math.PI, color: 0x9fdcff });
    props.add(this.liveGroup, 'barrier', { x: 296, z: -318.5, rotY: Math.PI / 2, color: 0xff8a2a });
    props.add(this.liveGroup, 'sign', { x: 303, z: -314.5, rotY: -Math.PI / 2, text: 'SHEET\nPUSH', color: 0x3cdc5a });
    props.add(this.liveGroup, 'cones', { x: 290, z: -318, rotY: 0.4, color: 0xff7a2a });
    this.cratesBatch = inst.batch('box', N, { owner: this.liveGroup, base: new THREE.Matrix4().makeScale(1.1, 0.9, 1.1), color: 0x9a6b3f });
    this.cratesBatch.visible = false;
    for (let i = 0; i < N; i++) {
      const x = 285 + i * STEP, z = CZ + (i % 2 ? 0.35 : -0.35);
      this.crates.push({ x, z, sx: x, sz: z, state: 0, t: 0 });
      this.placeCrate(i);
      this.cratesBatch.setColorAt(i, _c.setHex(i % 2 ? 0xa97a48 : 0x8a5f36));
    }
    this.startRing = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 3, color: 0xffd23f, owner: this.group });
    if (game.hud?.region) {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      game.hud.region('bc').appendChild(this.hud);
    }
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'crown-north-burst-main', name: 'BURST MAIN', glyph: 'W', bg: '#8a6a1c',
        rows: () => [
          { t: 'Burst main on the Crown Heights pavement', s: this.bursting ? `Burst on, ${Math.ceil(this.burstT)}s left - push the driven crate` : 'Idle - hold at the pipe to burst it', c: '#ffd23f' },
          { t: 'Burst the main', s: `${PAY.petty} dollars, 6 crates pay ${PAY.job} dollars`, act: () => this.start() },
        ],
      });
    } catch { /* phone optional */ }
  }

  busy(): boolean { return this.bursting; }

  debug() {
    return { active: this.bursting, visible: this.group.visible, bursting: this.bursting, burstT: Math.round(this.burstT * 10) / 10, depth: Math.round(this.depth * 100) / 100, done: this.crates.filter((c) => c.state === 2).length, flooded: this.flooded, busy: this.busy() };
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

  private buildFront() {
    const parts: THREE.BufferGeometry[] = [];
    const add = (g: THREE.BufferGeometry, hex: number) => { parts.push(tint(g, hex)); };
    // Stone burst-main front: plinth, wall, cap and trim, green and gold.
    const plinth = new THREE.BoxGeometry(1.6, 0.5, 5.4); plinth.translate(PIPE_X - 1.5, 0.25, CZ); add(plinth, 0x8a7f6e);
    const wall = new THREE.BoxGeometry(1.2, 4.4, 4.6); wall.translate(PIPE_X - 1.5, 2.7, CZ); add(wall, 0x9a8f7a);
    const cap = new THREE.BoxGeometry(1.6, 0.35, 5.0); cap.translate(PIPE_X - 1.5, 5.05, CZ); add(cap, 0x6e6355);
    const trim = new THREE.BoxGeometry(1.35, 0.22, 4.8); trim.translate(PIPE_X - 1.5, 4.15, CZ); add(trim, 0xd8a41c);
    const trim2 = new THREE.BoxGeometry(1.35, 0.18, 4.8); trim2.translate(PIPE_X - 1.5, 1.0, CZ); add(trim2, 0x2f9e5b);
    // Burst pipe: main along x, riser, cap, valve and flanges.
    const main = new THREE.CylinderGeometry(0.34, 0.34, 6.4, 12); main.rotateZ(Math.PI / 2); main.translate(PIPE_X + 1.6, 0.7, CZ); add(main, 0x5a6a72);
    const riser = new THREE.CylinderGeometry(0.26, 0.26, 1.3, 10); riser.translate(PIPE_X + 1.6, 1.45, CZ); add(riser, 0x6d7d84);
    const capP = new THREE.CylinderGeometry(0.36, 0.36, 0.3, 10); capP.translate(PIPE_X + 1.6, 2.15, CZ); add(capP, 0xc8562a);
    const valve = new THREE.TorusGeometry(0.22, 0.06, 8, 16); valve.rotateX(Math.PI / 2); valve.translate(PIPE_X + 1.6, 2.45, CZ); add(valve, 0xd8a41c);
    for (const fx of [PIPE_X - 0.5, PIPE_X + 2.8, PIPE_X + 5.2]) { const f = new THREE.BoxGeometry(0.3, 1.1, 1.1); f.translate(fx, 0.55, CZ); add(f, 0x39434a); }
    // Lamp pole on the front.
    const pole = new THREE.CylinderGeometry(0.06, 0.08, 4.0, 8); pole.translate(PIPE_X - 2.1, 2.0, CZ - 2.3); add(pole, 0x39434a);
    // Drain grate east of the last crate.
    const drain = new THREE.BoxGeometry(1.2, 0.08, 2.2); drain.translate(303.5, 0.06, CZ); add(drain, 0x2c3438);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.myGeos.push(geo);
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.6, metalness: 0.5 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.liveGroup.add(mesh);
    const lgeo = new THREE.SphereGeometry(0.18, 10, 8);
    this.myGeos.push(lgeo);
    this.lampHead = new THREE.Mesh(lgeo, this.lampMat);
    this.lampHead.position.set(PIPE_X - 2.1, 4.15, CZ - 2.3);
    this.lampHead.castShadow = false;
    this.liveGroup.add(this.lampHead);
    // Live water sheet + jet, hidden until a burst.
    const sgeo = new THREE.PlaneGeometry(23, 4.6);
    sgeo.rotateX(-Math.PI / 2);
    this.myGeos.push(sgeo);
    this.sheet = new THREE.Mesh(sgeo, this.sheetMat);
    this.sheet.position.set(293.5, 0.06, CZ);
    this.sheet.renderOrder = 2; this.sheet.castShadow = false; this.sheet.receiveShadow = false;
    this.sheet.visible = false;
    this.liveGroup.add(this.sheet);
    const jgeo = new THREE.CylinderGeometry(0.28, 0.55, 2.6, 10, 1, true);
    this.myGeos.push(jgeo);
    this.jet = new THREE.Mesh(jgeo, this.sheetMat);
    this.jet.position.set(PIPE_X + 1.6, 3, CZ);
    this.jet.renderOrder = 3; this.jet.castShadow = false; this.jet.visible = false;
    this.liveGroup.add(this.jet);
  }

  start() { this.startBurst(); }
  stop() { this.endBurst(false); }

  private startBurst() {
    if (this.bursting || this.disposed) return;
    if (!charge(this.game, PAY.petty, 'crown north burst main')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars needed to burst the main`);
      return;
    }
    this.resetCrates();
    this.bursting = true; this.burstT = BURST; this.elapsed = 0; this.depth = 0;
    this.chainIdx = -1; this.chainT = 0; this.flooded = false;
    this.liveGroup.visible = true;
    if (this.cratesBatch) this.cratesBatch.visible = true;
    try {
      this.car = this.game.spawnVehicle('sedan', new THREE.Vector3(289, 0.9, -321.5), Math.PI / 2, 0x2f9e5b);
      this.car.input.handbrake = true;
    } catch { this.car = null; }
    this.startRing.setColor(0xff3344);
    this.game.bus.emit('mission', { kind: 'start', id: 'crown-north-burst-main', text: 'Sheet push - push two crates, let the water chain the rest' });
    this.game.hud.toast('MAIN BURST!', 'Sheet is rising - push the crate it is driving');
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(PIPE_X, 1, PIPE_Z) }); } catch { /* optional */ }
  }

  private endBurst(won: boolean) {
    if (!this.bursting) return;
    this.bursting = false; this.depth = 0; this.chainIdx = -1;
    this.liveGroup.visible = false;
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) { try { this.game.removeVehicle(this.car); } catch { /* already gone */ } }
    this.car = null;
    this.resetCrates();
    this.startRing.setColor(0xffd23f);
    if (this.sheet) this.sheet.visible = false;
    if (this.jet) this.jet.visible = false;
    this.setHud('');
    if (won) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'crown north sheet push chain' });
      this.game.hud.toast('CHAIN COMPLETE', `6 crates chained - +${PAY.job} dollars`);
      this.game.bus.emit('mission', { kind: 'pass', id: 'crown-north-burst-main', text: 'All 6 crates chained to the drain' });
    } else {
      this.game.hud.toast('BURST DRIED UP', 'Hold at the pipe to burst the main again');
      this.game.bus.emit('mission', { kind: 'fail', id: 'crown-north-burst-main', text: 'The burst dried up' });
    }
  }

  private resetCrates() {
    for (let i = 0; i < N; i++) {
      const c = this.crates[i];
      c.x = c.sx = 285 + i * STEP; c.z = c.sz = CZ + (i % 2 ? 0.35 : -0.35); c.state = 0; c.t = 0;
      this.placeCrate(i);
    }
    if (this.cratesBatch) this.cratesBatch.visible = false;
  }

  private nextCrate(): number {
    for (let i = 0; i < N; i++) if (this.crates[i].state === 0) return i;
    return -1;
  }

  private pushReady(): boolean { return this.bursting && this.elapsed >= 2; }

  private pushCrate() {
    if (!this.bursting || this.game.player.vehicle || this.game.dead) return;
    const idx = this.nextCrate();
    if (idx < 0) return;
    if (!this.pushReady()) {
      this.burstT = Math.max(0, this.burstT - 10);
      this.game.hud.toast('DRY PUSH', 'Sheet is not driving it yet - 10s lost');
      try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5, position: new THREE.Vector3(PIPE_X, 1, PIPE_Z) }); } catch { /* optional */ }
      return;
    }
    this.beginSlide(idx);
    this.game.hud.toast('CRATE PUSHED', `Crate ${idx + 1}/6 - watch the sheet chain the next`);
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
      this.lampMat.emissiveIntensity = 0.35 + Math.sin(this.game.time * 2.3) * 0.15;
      if (nearPipe && !this.game.player.vehicle && !this.game.dead) {
        (this.game as any).interact?.offer({
          id: 'crown-north-burst-main', x: PIPE_X, y: 1, z: PIPE_Z, r: 6, priority: 8, hold: 1,
          label: `Hold: burst the main - ${PAY.petty} dollars`,
          act: () => this.startBurst(),
        });
        this.setHud(`Hold at the pipe to burst the main - ${PAY.petty} dollars`);
      } else this.setHud(Math.hypot(p.x - CX, p.z - CZ) < 14 ? 'Burst the main, push two crates, chain six' : '');
      return;
    }
    this.elapsed += d;
    this.burstT -= d;
    if (this.burstT <= 0) { this.endBurst(false); return; }
    // Kerb floods an hour into the burst: the sheet wins, the heat follows.
    if (!this.flooded && this.elapsed >= 60) {
      this.flooded = true;
      try { this.game.wanted.addHeat(15); } catch { /* wanted optional */ }
      this.game.bus.emit('crime', { kind: 'burst-main-kerb-flood', heat: 15, position: new THREE.Vector3(CX, 1, CZ) });
      this.game.hud.toast('KERB FLOODED', 'Water over the kerb - heat rising');
    }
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
    // Each pushed / chained crate slides one step east toward the drain.
    for (let i = 0; i < N; i++) {
      const c = this.crates[i];
      if (c.state !== 1) continue;
      c.t += d / 0.7;
      if (c.t >= 1) { c.x = c.sx + STEP; this.placeCrate(i); this.finishSlide(i); }
      else { c.x = c.sx + STEP * c.t; this.placeCrate(i); }
    }
    if (this.chainIdx >= 0) {
      this.chainT -= d;
      if (this.chainT <= 0) { const idx = this.chainIdx; this.chainIdx = -1; this.beginSlide(idx); }
    }
    this.game.frameBlips.push(this.blip);
    const idx = this.nextCrate();
    const done = N - (idx < 0 ? 0 : N - idx);
    if (idx >= 0 && SEED.has(idx) && !this.game.player.vehicle && !this.game.dead && Math.hypot(p.x - this.crates[idx].x, p.z - this.crates[idx].z) < 4.5) {
      (this.game as any).interact?.offer({
        id: 'crown-north-burst-main', x: this.crates[idx].x, y: 1, z: this.crates[idx].z, r: 4.5, priority: 8,
        label: this.pushReady() ? `Push crate ${idx + 1}/6 - the sheet is driving it` : `Push crate ${idx + 1}/6 (dry - 10s)`,
        act: () => this.pushCrate(),
      });
    }
    this.setHud(this.pushReady()
      ? `SHEET PUSH ${done}/6 - ${Math.ceil(this.burstT)}s left${idx >= 0 && SEED.has(idx) ? ' - push a crate' : ' - chain is rolling'}`
      : `Sheet rising... ${Math.ceil(this.burstT)}s left`);
  }

  dispose() {
    this.disposed = true; this.bursting = false;
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) { try { this.game.removeVehicle(this.car); } catch { /* already gone */ } }
    this.car = null;
    this.game.gfx.scene.remove(this.group);
    this.startRing.remove();
    this.cratesBatch?.dispose();
    for (const g of this.myGeos) g.dispose();
    this.myGeos.length = 0;
    this.sheetMat.dispose();
    this.lampMat.dispose();
    this.hud?.remove();
    delete (this.game as any).crownNorthBurstMain;
  }
}

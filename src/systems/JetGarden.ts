/**
 * S3186 - JetGarden. A 42 x 42 m square of 36 water jets at (531, 253) between
 * the bottle range and the orchard on the east side. Walk it dry: read the
 * warning bubbles, cross to the bell plate and back. A full jet wets everything
 * within 2.6 m, so between two jets you get through only while both are quiet;
 * the terracotta stones in the middle of four jets are always dry. Each crossing
 * grows the pot by half and quickens the beat 8 percent; eight in a row is the
 * top. One full jet soaks you and the pot is gone. Idle: a slow show; after 18:30 the columns glow amber, coral
 * and teal.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { BeltGround } from '../world/BeltGround';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';

const X0 = 514, X1 = 548, Z0 = 236, Z1 = 270;
const CX = 531, CZ = 253;
const WEST: [number, number] = [513, 253], EAST: [number, number] = [548, 253];
const N = 6, WARN = 0.7, FULL = 1.1, DOWN = 0.35, WET = 2.6, TOP = 8;
const UI = '/assets/audio/kenney-interface-sounds/', BELL = '/assets/audio/kenney-impact-sounds/impactBell_heavy_000.ogg', SCALE = [0, 2, 4, 7, 9];
const _m = new THREE.Matrix4(), _c = new THREE.Color();

function rng(seed: number) { let s = seed >>> 0 || 1; return () => { s ^= s << 13; s ^= s >>> 17; s ^= s << 5; return ((s >>> 0) % 100000) / 100000; }; }
function tint(g: THREE.BufferGeometry, hex: number, k = 1): THREE.BufferGeometry {
  const o = g.index ? g.toNonIndexed() : g; if (o !== g) g.dispose();
  o.deleteAttribute('uv'); _c.setHex(hex).multiplyScalar(k);
  const n = o.attributes.position.count, a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) _c.toArray(a, i * 3);
  o.setAttribute('color', new THREE.BufferAttribute(a, 3)); return o;
}
const jetX = (i: number) => CX + (i % N - 2.5) * 5;
const jetZ = (i: number) => CZ + (Math.floor(i / N) - 2.5) * 5;
const NIGHT_COLOURS = [0xffb34d, 0xff7a5c, 0x35d6c4];

export class JetGarden implements System {
  static anchor = { x: CX, z: CZ, r: 90 };
  static spot: [number, number, number, number, number, number] = [503.5, 2, 259, CX, 2, CZ];
  private group = new THREE.Group();
  private belt: BeltGround | null = null;
  private jets!: THREE.InstancedMesh;
  private caps!: THREE.InstancedMesh;
  private drops!: THREE.InstancedMesh;
  private jetMat: THREE.MeshBasicMaterial;
  private capMat: THREE.MeshBasicMaterial;
  private middle = false; private stone = -1; private warn = WARN; private steps = 0;
  private dropMat: THREE.MeshBasicMaterial;
  private ringW!: InstHandle; private ringE!: InstHandle;
  private hud: HTMLDivElement | null = null; private lastHud = '';
  private running = false; private disposed = false;
  private crossings = 0; private pot = 0; private speed = 1; private seed = 7;
  private targetEast = true; private soaked = false;
  private pattern = 0; private patT = 0; private patDur = 4; private patName = '';
  private starts = new Float32Array(36).fill(-1);
  private lastH = new Float32Array(36).fill(-1); private lastCap = new Uint8Array(36);
  private lastNight = false; private lastNightOn = false;
  private activeJets = 0;
  private dropT = -1; private dropVX = new Float32Array(20); private dropVY = new Float32Array(20); private dropVZ = new Float32Array(20);
  private dropX = 0; private dropZ = 0; private blip = { x: CX, z: CZ, color: '#5cd6ff', size: 8 };

  constructor(private game: Game) {
    (game as any).jetGarden = this;
    this.group.name = 'jet-garden'; game.gfx.scene.add(this.group);
    this.jetMat = mats.uniqueBasic({ color: 0xffffff, transparent: true, opacity: 0.6, depthWrite: false }) as THREE.MeshBasicMaterial;
    this.capMat = mats.uniqueBasic({ color: 0xcfeeff, transparent: true, opacity: 0.42, depthWrite: false }) as THREE.MeshBasicMaterial;
    this.dropMat = mats.uniqueBasic({ color: 0xbfeaff, transparent: true, opacity: 0.9, depthWrite: false });
    this.buildFloor(); this.buildJets(); this.buildDrops();
    this.ringW = inst.add('ring', { x: WEST[0], y: 0.06, z: WEST[1], scale: 1.6, color: 0xffd23f, owner: this.group });
    this.ringE = inst.add('ring', { x: EAST[0], y: 0.06, z: EAST[1], scale: 1.6, color: 0x35d6c4, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    this.belt = new BeltGround(game.gfx.scene, { name: 'JET GARDEN', x0: 510, x1: 552, z0: 232, z1: 274, hole: [514, 548, 236, 270], gate: ['w', 253], path: [[505.6, 253]], floor: 'paving', edge: 'hedge', trees: [[556, 234], [556, 272], [556, 253], [522, 228]], tree: 'wide', people: [[511, 251, 1.5], [511, 255, 3.1], [517, 253, 1.6], [511, 246, 0.7]] });
    for (const u of [UI + 'pluck_001.ogg', UI + 'bong_001.ogg', UI + 'confirmation_001.ogg', BELL]) (game as any).audio?.play(u, { volume: 0 }); // loads them, silent
    this.nextPattern();
  }

  private buildFloor() {
    const parts: THREE.BufferGeometry[] = [];
    for (let ix = 0; ix < 17; ix++) for (let iz = 0; iz < 17; iz++) {
      const g = new THREE.PlaneGeometry(2, 2).rotateX(-Math.PI / 2).translate(X0 + ix * 2 + 1, 0.05, Z0 + iz * 2 + 1);
      parts.push(tint(g, ((ix + iz) % 2 ? 0xd8d2c4 : 0xcbc4b4), 0.96 + ((ix * 7 + iz * 13) % 4) * 0.02));
    }
    for (let i = 0; i < 25; i++) parts.push(tint(new THREE.CylinderGeometry(0.85, 0.9, 0.06, 20).translate(CX + (i % 5 - 2) * 5, 0.07, CZ + (Math.floor(i / 5) - 2) * 5), 0xc46a48)); // the dry stones
    for (let i = 0; i < 36; i++) {
      parts.push(tint(new THREE.CylinderGeometry(0.4, 0.46, 0.09, 14).translate(jetX(i), 0.08, jetZ(i)), 0xb08a3e));
      parts.push(tint(new THREE.CylinderGeometry(0.3, 0.32, 0.05, 12).translate(jetX(i), 0.14, jetZ(i)), 0x8a6a28));
    }
    parts.push(tint(new THREE.CylinderGeometry(0.07, 0.09, 1.9, 8).translate(EAST[0], 0.95, EAST[1]), 0x6b4a33));
    parts.push(tint(new THREE.ConeGeometry(0.42, 0.55, 12).translate(EAST[0], 2.15, EAST[1]), 0xd9b44a));
    parts.push(tint(new THREE.SphereGeometry(0.14, 10, 8).translate(EAST[0], 2.48, EAST[1]), 0xd9b44a));
    parts.push(tint(new THREE.CylinderGeometry(0.06, 0.06, 1.2, 8).translate(WEST[0], 0.6, WEST[1]), 0x6b4a33));
    parts.push(tint(new THREE.SphereGeometry(0.22, 10, 8).translate(WEST[0], 1.28, WEST[1]), 0xffd23f));
    const geo = mergeGeometries(parts, false); parts.forEach((p) => p.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85 }));
    mesh.name = 'jet-garden-floor'; mesh.receiveShadow = true; mesh.castShadow = false;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix(); this.group.add(mesh);
  }

  private buildJets() {
    const geo = new THREE.LatheGeometry([[0.15, 0], [0.18, 0.45], [0.26, 0.78], [0.46, 0.9], [0.5, 0.95], [0.36, 1.02], [0.02, 1.05]].map(([r, y]) => new THREE.Vector2(r, y)), 12); // foot at y 0, height 1
    this.jets = new THREE.InstancedMesh(geo, this.jetMat, 36);
    this.jets.name = 'jet-garden-jets'; this.jets.castShadow = false; this.jets.renderOrder = 3; this.jets.frustumCulled = false;
    for (let i = 0; i < 36; i++) { _m.makeScale(0.001, 0.001, 0.001); this.jets.setMatrixAt(i, _m); _c.setHex(0xdff4ff); this.jets.setColorAt(i, _c); }
    this.jets.instanceMatrix.needsUpdate = true; if (this.jets.instanceColor) this.jets.instanceColor.needsUpdate = true;
    this.group.add(this.jets);
    const cap = mergeGeometries([new THREE.SphereGeometry(0.45, 12, 6, 0, Math.PI * 2, 0, Math.PI / 2).scale(1, 0.66, 1).translate(0, 0.05, 0), new THREE.RingGeometry(0.45, WET - 0.1, 28).rotateX(-Math.PI / 2).translate(0, 0.12, 0)], false)!; // bubble + the wet circle on the floor
    this.caps = new THREE.InstancedMesh(cap, this.capMat, 36);
    this.caps.name = 'jet-garden-caps'; this.caps.castShadow = false; this.caps.renderOrder = 2; this.caps.frustumCulled = false;
    for (let i = 0; i < 36; i++) { _m.makeScale(0.001, 0.001, 0.001); this.caps.setMatrixAt(i, _m); }
    this.caps.instanceMatrix.needsUpdate = true; this.group.add(this.caps);
  }

  private buildDrops() {
    this.drops = new THREE.InstancedMesh(new THREE.SphereGeometry(0.09, 6, 5), this.dropMat, 20);
    this.drops.name = 'jet-garden-drops'; this.drops.castShadow = false; this.drops.frustumCulled = false; this.drops.visible = false;
    this.group.add(this.drops);
  }

  private nextPattern() {
    const spd = this.running ? this.speed : 0.55;
    this.warn = this.running ? Math.max(0.4, WARN / this.speed) : WARN; // shorter warning every crossing
    this.seed = (this.seed * 1103515245 + 12345) & 0x7fffffff;
    const r = rng(this.seed); this.pattern = (this.pattern + 1) % 4; this.patT = 0;
    this.starts.fill(-1);
    const put = (i: number, off: number) => { this.starts[i] = off; };
    if (this.pattern === 0) { // rows sweep
      this.patName = 'rows'; const axis = r() < 0.5 ? 0 : 1; const rev = r() < 0.5; const step = 0.55 / spd;
      for (let row = 0; row < N; row++) for (let k = 0; k < N; k++) put(axis ? row * N + k : k * N + row, (rev ? N - 1 - row : row) * step);
      this.patDur = 5 * step + this.warn + FULL + DOWN + 0.6;
    } else if (this.pattern === 1) { // rings from the middle
      this.patName = 'rings'; const rev = r() < 0.5; const rings: number[] = [];
      for (let i = 0; i < 36; i++) { const d = Math.max(Math.abs(i % N - 2.5), Math.abs(Math.floor(i / N) - 2.5)); rings.push(d); }
      const order = [...new Set(rings)].sort((a, b) => (rev ? b - a : a - b)); const step = 0.6 / spd;
      for (let i = 0; i < 36; i++) put(i, order.indexOf(rings[i]) * step);
      this.patDur = (order.length - 1) * step + this.warn + FULL + DOWN + 0.6;
    } else if (this.pattern === 2) { // chessboard, one colour at a time
      this.patName = 'chess'; const flip = r() < 0.5 ? 1 : 0;
      for (let i = 0; i < 36; i++) put(i, ((i % N + Math.floor(i / N)) % 2 === flip ? 0 : (this.warn + FULL + 0.25) / spd));
      this.patDur = (this.warn + FULL + 0.25) / spd + this.warn + FULL + DOWN + 0.6;
    } else { // snake
      this.patName = 'snake'; const flip = r() < 0.5; const step = 0.22 / spd; let s = 0;
      for (let row = 0; row < N; row++) { const cols: number[] = []; for (let k = 0; k < N; k++) cols.push(k); if ((row % 2 === 1) !== flip) cols.reverse(); for (const c of cols) put(row * N + c, s++ * step); }
      this.patDur = 35 * step + this.warn + FULL + DOWN + 0.6;
    }
  }

  start() {
    if (this.running || this.disposed || this.game.player.vehicle || this.game.dead) return;
    this.middle = false; this.stone = -1; this.steps = 0;
    this.running = true; this.crossings = 0; this.pot = PAY.petty; this.speed = 1; this.targetEast = true; this.soaked = false;
    this.game.bus.emit('mission', { kind: 'start', id: 'jet-garden', text: 'Cross the jets dry' });
    this.game.hud.toast('JET GARDEN', `Cross dry - pot ${this.pot} dollars`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
  }

  stop() { if (this.running) this.endRun(false); }

  private bank() {
    if (!this.running) return;
    const pay = this.pot;
    this.endRun(true);
    if (pay > 0) { this.game.bus.emit('cash', { amount: pay, reason: 'jet garden' }); this.game.hud.toast('BANKED', `+${pay} dollars - dry feet`); }
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
  }

  private endRun(paid: boolean) {
    this.running = false; this.setHud('');
    this.game.bus.emit('mission', { kind: paid ? 'pass' : 'fail', id: 'jet-garden' });
  }

  private soak() {
    const p = this.game.player.position;
    this.soaked = true; this.dropX = p.x; this.dropZ = p.z; this.dropT = 0.85; this.drops.visible = true;
    for (let i = 0; i < 20; i++) { const a = (i / 20) * Math.PI * 2; this.dropVX[i] = Math.cos(a) * (1.2 + (i % 3) * 0.5); this.dropVY[i] = 3.5 + (i % 4) * 0.6; this.dropVZ[i] = Math.sin(a) * (1.2 + (i % 3) * 0.5); }
    this.game.bus.emit('splash', { position: new THREE.Vector3(p.x, 1, p.z), speed: 4, kind: 'jet' });
    this.game.shake += 0.08;
    this.game.hud.toast('SOAKED', `Pot of ${this.pot} dollars gone - the visitors are laughing`);
    this.endRun(false);
  }

  private reachSide() {
    this.middle = false; this.stone = -1; this.steps = 0;
    this.crossings++; this.pot = Math.round(PAY.petty * Math.pow(1.5, this.crossings - 1)); this.speed *= 1.08;
    this.targetEast = !this.targetEast;
    this.game.bus.emit('mission', { kind: 'checkpoint', id: 'jet-garden', text: `Crossing ${this.crossings}` });
    this.game.hud.toast('DRY!', `Crossing ${this.crossings} - pot ${this.pot} dollars - ${this.targetEast ? 'east' : 'west'} next`);
    (this.game as any).audio?.play(BELL, { volume: 0.6, rate: 1 + this.crossings * 0.06 });
    if (this.crossings >= TOP) this.bank();
  }

  private stepJets(dt: number) {
    this.patT += dt;
    if (this.patT >= this.patDur) this.nextPattern();
    const night = this.game.gfx.timeOfDay >= 18.5 || this.game.gfx.timeOfDay < 6.5;
    const cam = this.game.gfx.camera.position;
    const near = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < (night ? 300 * 300 : 160 * 160); // the lit columns are for the flights
    if (this.jets.visible !== near || this.caps.visible !== near) { this.jets.visible = near; this.caps.visible = near; }
    if (!near) { this.activeJets = 0; return; }
    if (night !== this.lastNightOn) {
      this.lastNightOn = night;
      if (this.jets.instanceColor) { for (let i = 0; i < 36; i++) this.jets.setColorAt(i, _c.setHex(night ? NIGHT_COLOURS[i % 3] : 0xdff4ff)); this.jets.instanceColor.needsUpdate = true; }
    }
    this.lastNight = night;
    let active = 0;
    for (let i = 0; i < 36; i++) {
      const start = this.starts[i]; let h = 0; let cap = 0;
      if (start >= 0) {
        const t = this.patT - start;
        if (t >= 0 && t < this.warn) { cap = 1; h = 0.22 * (t / this.warn); }
        else if (t >= this.warn && t < this.warn + FULL) { h = 3.4 + Math.sin(this.game.time * 9 + i * 1.7) * 0.35; cap = 1; }
        else if (t >= this.warn + FULL && t < this.warn + FULL + DOWN) { const f = 1 - (t - this.warn - FULL) / DOWN; h = 3.4 * f; cap = 1; }
      }
      if (h > 0.2) active++;
      const qh = Math.round(h * 10) / 10;
      if (qh !== this.lastH[i]) {
        this.lastH[i] = qh;
        if (qh <= 0.01) _m.makeScale(0.001, 0.001, 0.001);
        else _m.compose(_v0.set(jetX(i), 0.12, jetZ(i)), _q0, _s0.set(1, qh, 1));
        this.jets.setMatrixAt(i, _m);
      }
      const wantCap = cap ? 1 : 0;
      if (wantCap !== this.lastCap[i]) {
        this.lastCap[i] = wantCap;
        if (wantCap) { _m.makeTranslation(jetX(i), 0, jetZ(i)); } else { _m.makeScale(0.001, 0.001, 0.001); }
        this.caps.setMatrixAt(i, _m);
      }
    }
    if (this.jets.instanceMatrix) this.jets.instanceMatrix.needsUpdate = true;
    if (this.caps.instanceMatrix) this.caps.instanceMatrix.needsUpdate = true;
    this.activeJets = active;
    // soak check needs "full" phase only; recompute cheaply from starts
    if (this.running && !this.game.player.vehicle && !this.game.dead && !this.soaked) {
      const p = this.game.player.position;
      for (let i = 0; i < 36; i++) {
        const s = this.starts[i]; if (s < 0) continue;
        const t = this.patT - s;
        if (t >= this.warn && t < this.warn + FULL && (p.x - jetX(i)) ** 2 + (p.z - jetZ(i)) ** 2 < WET * WET) { this.soak(); break; }
      }
    }
  }

  private stepDrops(dt: number) {
    if (this.dropT < 0) return;
    this.dropT -= dt;
    if (this.dropT <= 0) { this.drops.visible = false; return; }
    const age = 0.85 - this.dropT;
    for (let i = 0; i < 20; i++) {
      const y = 1 + this.dropVY[i] * age - 4.9 * age * age;
      _m.makeTranslation(this.dropX + this.dropVX[i] * age, Math.max(0.1, y), this.dropZ + this.dropVZ[i] * age);
      this.drops.setMatrixAt(i, _m);
    }
    this.drops.instanceMatrix.needsUpdate = true;
  }

  update(dt: number) {
    this.belt?.tick(this.game);
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    this.group.visible = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < 300 * 300;
    if (!this.group.visible) { this.stop(); this.setHud(''); return; }
    this.stepJets(d); this.stepDrops(d);
    this.game.frameBlips.push(this.blip);
    const p = this.game.player, pos = p.vehicle ? p.vehicle.position : p.position;
    const nearWest = (pos.x - WEST[0]) ** 2 + (pos.z - WEST[1]) ** 2 < 16;
    const nearEast = (pos.x - EAST[0]) ** 2 + (pos.z - EAST[1]) ** 2 < 16;
    if (!this.running) {
      if (!p.vehicle && !this.game.dead && nearWest) {
        (this.game as any).interact?.offer({ id: 'jet-garden-start', x: WEST[0], y: 1, z: WEST[1], r: 4, priority: 3, label: 'Cross the jets dry', act: () => this.start() });
        this.setHud('JET GARDEN - cross dry, bank at either side');
      } else this.setHud('');
      return;
    }
    if (p.vehicle || this.game.dead || (pos.x - CX) ** 2 + (pos.z - CZ) ** 2 > 34 * 34) { this.stop(); return; }
    this.walk(pos.x - CX, pos.z - CZ);
    if (this.crossings > 0 && !p.vehicle && !this.game.dead && (nearWest || nearEast)) {
      (this.game as any).interact?.offer({ id: 'jet-garden-bank', x: pos.x, y: 1, z: pos.z, r: 4, priority: 5, label: `BANK ${this.pot} dollars`, act: () => this.bank() });
    }
    if (!p.vehicle && !this.game.dead) {
      const tx = this.targetEast ? EAST[0] : WEST[0], tz = this.targetEast ? EAST[1] : WEST[1];
      if (this.middle && (pos.x - tx) ** 2 + (pos.z - tz) ** 2 < 6.25) { this.reachSide(); if (!this.running) return; }
    }
    const targetName = this.targetEast ? 'east bell' : 'west gate';
    this.setHud(`${this.crossings}/${TOP} DRY - pot ${this.pot} dollars - go to the ${targetName}`);
  }

  /** a crossing counts only through the jets, not round them; every new dry stone sings the next note */
  private walk(x: number, z: number) {
    if (Math.abs(z) > 12.5) this.middle = false; else if (Math.abs(x) < 2.5) this.middle = true;
    const i = Math.round(x / 5), j = Math.round(z / 5);
    if (Math.abs(i) > 2 || Math.abs(j) > 2 || (x - i * 5) ** 2 + (z - j * 5) ** 2 > 0.8) return;
    const k = (i + 2) + (j + 2) * 5; if (k === this.stone) return;
    this.stone = k; const n = this.steps++;
    (this.game as any).audio?.play(UI + 'pluck_001.ogg', { volume: 0.4, rate: 0.8 * 2 ** ((SCALE[n % 5] + 12 * Math.min(1, Math.floor(n / 5))) / 12) });
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }
  busy() { return this.running; }
  debug() { return { active: this.running, visible: this.group.visible, pattern: this.patName, activeJets: this.activeJets, crossings: this.crossings, pot: this.pot, targetEast: this.targetEast, speed: Math.round(this.speed * 100) / 100, soaked: this.soaked }; }
  dispose() {
    this.disposed = true; this.running = false;
    this.belt?.dispose(); this.belt = null;
    this.hud?.remove(); this.hud = null;
    this.ringW?.remove(); this.ringE?.remove();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.jets.dispose(); this.caps.dispose(); this.drops.dispose();
    this.jetMat.dispose(); this.capMat.dispose(); this.dropMat.dispose();
    delete (this.game as any).jetGarden;
  }
}
const _v0 = new THREE.Vector3(), _q0 = new THREE.Quaternion(), _s0 = new THREE.Vector3();

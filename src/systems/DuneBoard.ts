import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from '../systems/Bank';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';

const CX = 2000, CZ = -1060;
const NEAR = 300;
const OPEN = 10, CLOSE = 18;
const TIME_LIMIT = 360;
const NEED = 5;
const COURSE_LEN = 110;
const _m = new THREE.Matrix4();
const _c = new THREE.Color();

function addBox(parts: THREE.BufferGeometry[], hex: number, x: number, y: number, z: number, w: number, h: number, d: number) {
  const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
  g.translate(x, y, z);
  _c.set(hex);
  const n = g.attributes.position.count;
  const cols = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { cols[i * 3] = _c.r; cols[i * 3 + 1] = _c.g; cols[i * 3 + 2] = _c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(cols, 3));
  parts.push(g);
}

export class DuneBoard implements System {
  static anchor = { x: CX, z: CZ, r: 150 };
  private group = new THREE.Group();
  private board = new THREE.Group();
  private rings!: InstBatch;
  private trail!: InstBatch;
  private myGeos: THREE.BufferGeometry[] = [];
  private myMats: THREE.Material[] = [];
  private disposed = false;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 9 };
  private active = false;
  private lines = 0;
  private timeLeft = 0;
  private meter = 0;
  private boardSpeed = 8;
  private straightT = 0;
  private buriedT = 0;
  private checkAcc = 0;
  private trailAcc = 0;
  private trailIdx = 0;
  private prevHeading = 0;
  private hasHeading = false;
  private turnSmooth = 0;
  private packed = false;
  private car: Vehicle | null = null;
  private ringKey = '';
  // Sand line memory: 12 columns (x, 10 m each from CX-14) x 6 rows (z, 10 m each from CZ-25).
  // 0 = fresh sand, 1 = deeply packed by your own carves. Written only on a carve, read only on a carve.
  private mem = new Float32Array(72);
  private hasMem = false;
  private lastMem = 0;
  private memDirty = false;

  constructor(private game: Game) {
    (game as any).duneBoard = this;
    this.group.name = 'dune-board';
    this.group.userData.noBatch = true;
    game.gfx.scene.add(this.group);
    this.build();
    this.loadMemory();
    this.rings = inst.batch('ring', 6, { owner: this.group, base: new THREE.Matrix4().makeScale(3, 3, 3), color: 0xffd23f });
    this.trail = inst.batch('disc', 24, { owner: this.group, base: new THREE.Matrix4().makeScale(0.8, 0.8, 0.8), color: 0xe8c98a });
    _m.makeTranslation(CX, -100, CZ);
    for (let i = 0; i < 24; i++) this.trail.setMatrixAt(i, _m);
    this.refreshRings(true);
    this.spawnCar();
    try {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      game.hud.region('bc').appendChild(this.hud);
    } catch { this.hud = null; }
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.stop(false); });
  }

  private gy(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* flat fallback */ }
    return 86;
  }

  private memCell(x: number, z: number): number {
    const col = Math.max(0, Math.min(11, Math.floor((x - (CX - 14)) / 10)));
    const row = Math.max(0, Math.min(5, Math.floor((z - (CZ - 25)) / 10)));
    return col * 6 + row;
  }
  private stripMem(i: number): number { return this.mem[this.memCell(this.stripX(i), this.stripZ(i))]; }
  private loadMemory() {
    try {
      const s = JSON.parse(localStorage.getItem('havocbay-duneboard-memory') ?? '[]') as number[];
      for (let i = 0; i < 72 && i < s.length; i++) { const v = Number(s[i]); if (Number.isFinite(v) && v > 0) { this.mem[i] = Math.min(1, v); this.hasMem = true; } }
    } catch { /* first run */ }
  }
  private saveMemory() {
    try { const out: number[] = []; for (let i = 0; i < 72; i++) out.push(Math.round(this.mem[i] * 20) / 20); localStorage.setItem('havocbay-duneboard-memory', JSON.stringify(out)); } catch { /* private mode */ }
  }
  private resetMemory() {
    this.mem.fill(0); this.hasMem = false; this.lastMem = 0; this.memDirty = false;
    try { localStorage.removeItem('havocbay-duneboard-memory'); } catch { /* private mode */ }
    this.refreshRings(true);
    this.game.hud.toast('FRESH BOARD', 'Sand memory cleared - carve a new line');
  }
  // Wind along the ride heading, from game.weather (G1 hint): tailwind helps, headwind drags. Carve checks only.
  private windAlong(vx: number, vz: number, speed: number): number {
    if (speed < 0.6) return 1;
    try {
      const w = (this.game as any).weather?.wind as THREE.Vector3 | undefined;
      if (!w || !Number.isFinite(w.x) || !Number.isFinite(w.z)) return 1;
      const along = (w.x * vx + w.z * vz) / speed; // m/s along heading
      return Math.max(0.85, Math.min(1.15, 1 + along * 0.02));
    } catch { return 1; }
  }

  private stripZ(i: number): number { return CZ + Math.sin((i + 1) * 1.15) * 11; }
  private stripX(i: number): number { return CX + 18 + i * 20; }

  private build() {
    const parts: THREE.BufferGeometry[] = [];
    // Sand sheet: strips stepping east following the gentle slope, packed lines darker.
    for (let i = 0; i < 12; i++) {
      const x = CX - 14 + i * 11;
      addBox(parts, i % 2 ? 0xd9b878 : 0xcfa664, x, this.gy(x, CZ) - 0.08, CZ, 11.4, 0.35, 58);
    }
    // Dune ridges flanking the course (merged, one draw).
    for (let i = 0; i < 7; i++) {
      const x = CX - 10 + i * 18;
      addBox(parts, 0xe2c184, x, this.gy(x, CZ - 26) + 0.6, CZ - 26, 16, 1.6, 5);
      addBox(parts, 0xe2c184, x + 7, this.gy(x + 7, CZ + 26) + 0.5, CZ + 26, 14, 1.3, 4.5);
    }
    // Packed lines: darker hard strips the player should carve on (double).
    for (let i = 0; i < NEED; i++) {
      addBox(parts, 0x8f7443, this.stripX(i), this.gy(this.stripX(i), this.stripZ(i)) + 0.12, this.stripZ(i), 22, 0.12, 7);
    }
    // Start pad + flags.
    addBox(parts, 0x6e5a40, CX, this.gy(CX, CZ) + 0.1, CZ, 10, 0.2, 8);
    addBox(parts, 0xd8322a, CX - 5.5, this.gy(CX - 5.5, CZ) + 1.2, CZ, 0.25, 2.4, 0.25);
    addBox(parts, 0x35e0ff, CX + 5.5, this.gy(CX + 5.5, CZ) + 1.2, CZ, 0.25, 2.4, 0.25);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      this.myGeos.push(geo);
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.95 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    const base = this.gy(CX, CZ);
    props.add(this.group, 'gantry', { x: CX, y: base, z: CZ - 12, text: 'DUNE BOARD', color: 0xffd23f });
    props.add(this.group, 'neon', { x: CX + 6, y: base + 4.2, z: CZ - 5.8, text: 'DUNE', color: 0xffd23f });
    props.add(this.group, 'cones', { x: CX - 9, y: base, z: CZ + 6, rotY: 0.4, color: 0xff7722 });
    props.add(this.group, 'crates', { x: CX + 9, y: base, z: CZ + 6, rotY: -0.2, color: 0x8a6a40 });
    props.add(this.group, 'barrels', { x: CX - 10, y: base, z: CZ - 5, color: 0x2a6fd8 });
    props.add(this.group, 'lamp', { x: CX + 8, y: base, z: CZ - 6 });
    // The board itself: deck, stripe, bindings.
    const deckMat = mats.unique({ color: 0x18b8e8, roughness: 0.35, metalness: 0.3 });
    const gripMat = mats.unique({ color: 0x111111, roughness: 0.9 });
    this.myMats.push(deckMat, gripMat);
    const deck = new THREE.Mesh(new THREE.BoxGeometry(1.35, 0.07, 0.38), deckMat);
    deck.castShadow = false;
    const grip = new THREE.Mesh(new THREE.BoxGeometry(0.9, 0.03, 0.3), gripMat);
    grip.position.y = 0.05;
    const b1 = new THREE.Mesh(new THREE.BoxGeometry(0.22, 0.08, 0.26), gripMat);
    b1.position.set(-0.35, 0.08, 0);
    const b2 = b1.clone(); b2.position.x = 0.35;
    this.myGeos.push(deck.geometry, grip.geometry, b1.geometry);
    this.board.add(deck, grip, b1, b2);
    this.board.position.set(CX, base + 0.25, CZ);
    this.board.rotation.set(0.5, 0, 0.15);
    this.group.add(this.board);
  }

  private spawnCar() {
    try {
      const kind = 'sports' in VEHICLE_SPECS ? 'sports' : 'sedan';
      const v = this.game.spawnVehicle(kind, new THREE.Vector3(CX - 14, this.gy(CX - 14, CZ + 12) + 0.9, CZ + 12), Math.PI / 2, 0xff7722);
      v.input.handbrake = true;
      this.car = v;
    } catch { this.car = null; }
  }

  private clearCar() {
    if (this.car && !this.car.destroyed && this.game.player?.vehicle !== this.car) {
      try { this.game.removeVehicle(this.car); } catch { /* gone */ }
    }
    this.car = null;
  }

  busy(): boolean { return this.active; }

  start() {
    if (this.active || this.disposed) return;
    const p = this.game.player;
    if (!p || p.vehicle) { this.game.hud.toast('ON FOOT', 'Leave the vehicle to ride the dune'); return; }
    const h = this.game.gfx.timeOfDay;
    if (h < OPEN || h >= CLOSE) { this.game.hud.toast('DUNES CLOSED', `Opens ${OPEN}:00 - closes ${CLOSE}:00`); return; }
    this.active = true;
    this.lines = 0; this.timeLeft = TIME_LIMIT; this.meter = 0;
    this.boardSpeed = 8; this.straightT = 0; this.buriedT = 0; this.checkAcc = 0;
    this.hasHeading = false; this.turnSmooth = 0; this.packed = false; this.lastMem = 0;
    this.game.bus.emit('mission', { kind: 'start', id: 'dune-board', text: 'Carve 5 lines on the dune' });
    this.game.hud.toast('DUNE BOARD', this.hasMem ? 'Your line is in the sand - grip where you carved' : 'Carve S-lines - straight sand stops you');
    this.refreshRings(true);
  }

  stop(ok = true) {
    if (!this.active) return;
    this.active = false;
    if (this.hasMem) this.saveMemory();
    this.setHud('');
    if (ok) this.game.bus.emit('mission', { kind: 'abandon', id: 'dune-board' });
    this.refreshRings(true);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private refreshRings(force = false) {
    if (!this.rings) return;
    const idx = this.active ? Math.min(this.lines, NEED - 1) : 0;
    const key = `${this.active ? 1 : 0}:${this.lines}:${Math.round(this.stripX(idx))},${Math.round(this.stripZ(idx))}`;
    if (!force && key === this.ringKey) return;
    this.ringKey = key;
    _m.makeTranslation(CX, this.gy(CX, CZ) + 0.25, CZ);
    this.rings.setMatrixAt(0, _m);
    this.rings.setColorAt(0, _c.setHex(0xffd23f));
    for (let i = 0; i < NEED; i++) {
      if (this.active && i === idx) {
        _m.makeTranslation(this.stripX(i), this.gy(this.stripX(i), this.stripZ(i)) + 0.25, this.stripZ(i));
        this.rings.setMatrixAt(i + 1, _m);
        this.rings.setColorAt(i + 1, _c.setHex(this.stripMem(i) >= 0.3 ? 0x3cdc5a : 0x35e0ff));
      } else if (!this.active && this.stripMem(i) >= 0.3) {
        // Idle: your remembered line stays marked on the sand until a fresh board clears it.
        _m.makeTranslation(this.stripX(i), this.gy(this.stripX(i), this.stripZ(i)) + 0.25, this.stripZ(i));
        this.rings.setMatrixAt(i + 1, _m);
        this.rings.setColorAt(i + 1, _c.setHex(0x3cdc5a));
      } else {
        _m.makeTranslation(CX, -100, CZ);
        this.rings.setMatrixAt(i + 1, _m);
      }
    }
    this.rings.count = 6;
  }

  private checkCarve() {
    const p = this.game.player;
    if (!p) return;
    const v = p.velocity;
    const speed = Math.hypot(v.x, v.z);
    if (speed > 0.6) {
      const heading = Math.atan2(v.x, v.z);
      if (this.hasHeading) {
        let d = heading - this.prevHeading;
        while (d > Math.PI) d -= Math.PI * 2;
        while (d < -Math.PI) d += Math.PI * 2;
        const turning = Math.abs(d) > 0.12;
        const moving = speed > 3.2;
        this.turnSmooth += (Math.abs(d) * 10 - this.turnSmooth) * 0.5;
        const idx = Math.min(this.lines, NEED - 1);
        this.packed = Math.abs(p.position.x - this.stripX(idx)) < 12 && Math.abs(p.position.z - this.stripZ(idx)) < 4.5;
        if (moving && turning) {
          // Memory check on carve only: grip where you have carved, loose sand elsewhere.
          const cell = this.memCell(p.position.x, p.position.z);
          const before = this.mem[cell];
          const grown = Math.min(1, before + 0.3 + 0.1 * Math.min(1, this.turnSmooth));
          this.mem[cell] = grown;
          if (grown > 0) this.hasMem = true;
          if (before < 0.3 && grown >= 0.3) this.memDirty = true;
          this.lastMem = grown;
          let grip = 1 + 0.9 * grown;
          if (this.hasMem && grown < 0.15) grip = 0.65; // a line exists, but not here: slide wider
          const gain = (this.packed ? 2 : 1) * grip * this.windAlong(v.x, v.z, speed);
          this.meter = Math.min(1, this.meter + 0.2 * gain);
          this.boardSpeed = Math.min(10, this.boardSpeed + 0.4 * gain);
          this.straightT = 0;
          if (this.meter >= 1) {
            this.lines++;
            this.meter = 0;
            this.saveMemory();
            this.refreshRings(true);
            (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(p.position.x, 1, p.position.z) });
            if (this.lines >= NEED) {
              this.game.bus.emit('cash', { amount: PAY.big, reason: 'dune board carve' });
              this.game.bus.emit('mission', { kind: 'pass', id: 'dune-board' });
              this.game.hud.toast('FIVE LINES CARVED', `+${PAY.big} dollars`);
              this.stop(false);
              return;
            }
            this.game.hud.toast(`LINE ${this.lines}/${NEED}`, this.packed ? 'Packed line - double carve' : 'Clean carve');
          }
        } else if (moving) {
          this.straightT += 0.1;
          this.meter = Math.max(0, this.meter - 0.04);
          this.boardSpeed = Math.max(0, this.boardSpeed - 0.3 - (this.hasMem ? 0.15 : 0));
          if (this.straightT >= 2.5) {
            this.straightT = 0;
            this.timeLeft = Math.max(1, this.timeLeft - 10);
            this.meter *= 0.5;
            this.game.hud.toast('STRAIGHT RUN', '10 seconds lost - carve an S-line');
          }
        } else {
          this.turnSmooth *= 0.5;
          this.boardSpeed = Math.max(0, this.boardSpeed - 0.15);
        }
      }
      this.prevHeading = heading;
      this.hasHeading = true;
    }
    if (this.boardSpeed < 1.4 && speed > 0.5) {
      this.buriedT += 0.1;
      if (this.buriedT >= 1.8) {
        this.buriedT = 0;
        this.timeLeft = Math.max(1, this.timeLeft - 10);
        this.boardSpeed = 7.5;
        this.game.hud.toast('BOARD BURIED', '10 seconds lost - dig out and carve');
      }
    } else this.buriedT = 0;
    if (this.timeLeft <= 0) {
      this.game.hud.toast('OUT OF TIME', `${this.lines} of ${NEED} lines carved`);
      this.game.bus.emit('mission', { kind: 'fail', id: 'dune-board' });
      this.stop(false);
    }
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) return;
    const p = this.game.player;
    if (!this.active) {
      if (p && !this.game.dead && !p.vehicle && this.game.gfx.timeOfDay >= OPEN && this.game.gfx.timeOfDay < CLOSE) {
        if ((p.position.x - CX) ** 2 + (p.position.z - CZ) ** 2 < 144) {
          (this.game as any).interact?.offer({
            id: 'dune-board-start', x: CX, y: 1, z: CZ, r: 12, priority: 4,
            label: `Carve 5 lines - ${PAY.big} dollars`,
            act: () => this.start(),
          });
          if (this.hasMem) (this.game as any).interact?.offer({
            id: 'dune-board-fresh', x: CX, y: 1, z: CZ, r: 12, priority: 3,
            label: 'Fresh board - clear the sand memory',
            act: () => this.resetMemory(),
          });
        }
      }
      this.blip.x = CX; this.blip.z = CZ;
      this.game.frameBlips.push(this.blip);
      this.board.position.set(CX, this.gy(CX, CZ) + 0.25, CZ);
      this.board.rotation.set(0.5, 0, 0.15);
      return;
    }
    if (!p || p.vehicle || this.game.dead) { this.stop(false); return; }
    this.timeLeft -= Math.min(dt, 0.05);
    if (this.timeLeft <= 0) { this.game.bus.emit('mission', { kind: 'fail', id: 'dune-board' }); this.game.hud.toast('OUT OF TIME', `${this.lines} of ${NEED} lines carved`); this.stop(false); return; }
    const idx = Math.min(this.lines, NEED - 1);
    this.blip.x = this.stripX(idx); this.blip.z = this.stripZ(idx);
    this.game.frameBlips.push(this.blip);
    // Board follows the player's feet, leaning into turns.
    const lean = Math.max(-0.5, Math.min(0.5, this.turnSmooth * 0.12));
    this.board.position.set(p.position.x, this.gy(p.position.x, p.position.z) + 0.18, p.position.z);
    this.board.rotation.set(0, p.facing, lean);
    // Trail: one disc every 0.15 s while moving.
    this.trailAcc += dt;
    if (this.trailAcc >= 0.15 && Math.hypot(p.velocity.x, p.velocity.z) > 2) {
      this.trailAcc = 0;
      _m.makeTranslation(p.position.x, this.gy(p.position.x, p.position.z) + 0.08, p.position.z);
      this.trail.setMatrixAt(this.trailIdx, _m);
      this.trail.setColorAt(this.trailIdx, _c.setHex(this.lastMem >= 0.3 ? 0x3cdc5a : this.hasMem ? 0xc98a4a : 0xd9b878));
      this.trailIdx = (this.trailIdx + 1) % 24;
      this.trail.count = 24;
    }
    this.checkAcc += dt;
    if (this.checkAcc >= 0.1) { this.checkAcc = 0; this.checkCarve(); }
    const mins = Math.floor(Math.max(0, this.timeLeft) / 60), secs = Math.floor(Math.max(0, this.timeLeft) % 60);
    this.setHud(`DUNE ${this.lines}/${NEED} - ${mins}:${String(secs).padStart(2, '0')} - ${this.packed ? 'PACKED x2' : this.lastMem >= 0.3 ? 'memory grip' : this.hasMem ? 'loose - follow your line' : this.boardSpeed > 5 ? 'carving' : this.boardSpeed > 2 ? 'soft sand' : 'buried!'}`);
    if (this.memDirty) { this.memDirty = false; this.refreshRings(true); }
    this.refreshRings();
  }

  debug() {
    let cells = 0, best = 0;
    for (let i = 0; i < 72; i++) { if (this.mem[i] >= 0.3) cells++; if (this.mem[i] > best) best = this.mem[i]; }
    return { active: this.active, visible: this.group.visible, busy: this.active, lines: this.lines, timeLeft: Math.max(0, Math.round(this.timeLeft)), boardSpeed: Math.round(this.boardSpeed * 10) / 10, packed: this.packed, meter: Math.round(this.meter * 100) / 100, hasMem: this.hasMem, memCells: cells, memBest: Math.round(best * 100) / 100, lastMem: Math.round(this.lastMem * 100) / 100 };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.clearCar();
    this.rings?.dispose();
    this.trail?.dispose();
    this.hud?.remove();
    this.hud = null;
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    this.myGeos.length = 0;
    for (const m of this.myMats) m.dispose();
    this.myMats.length = 0;
    delete (this.game as any).duneBoard;
  }
}

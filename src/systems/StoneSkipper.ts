import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';

const CX = 1725, CZ = 756;          // stall on the gentle east slope
const POND_X = 1744, POND_Z = 756;  // local pond, 19 m east of the stall
const POND_R = 13;
const NEAR = 300;
const OPEN = 9, CLOSE = 17;
const NEED = 6, TIME_LIMIT = 360;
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

export class StoneSkipper implements System {
  static anchor = { x: CX, z: CZ, r: 150 };
  private group = new THREE.Group();
  private stones: InstBatch | null = null;
  private myGeos: THREE.BufferGeometry[] = [];
  private myMats: THREE.Material[] = [];
  private disposed = false;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: POND_X, z: POND_Z, color: '#35e0ff', size: 9 };
  private active = false;
  private skipped = 0;
  private best = 0;
  private timeLeft = 0;
  private windX = 0; private windZ = 0;
  private windAcc = 0;
  // live stone
  private live = false;
  private sx = 0; private sy = 0; private sz = 0;
  private vx = 0; private vy = 0; private vz = 0;
  private bounces = 0;
  private checkAcc = 0;
  private wasOver = false;
  private stoneDirty = true;
  private pondY = 38;

  constructor(private game: Game) {
    (game as any).stoneSkipper = this;
    this.group.name = 'stone-skipper';
    this.group.userData.noBatch = true;
    game.gfx.scene.add(this.group);
    // verify optional systems first; everything below falls back to local meshes
    void game.player?.position; void game.hud?.region; void (game as any).weather?.wind; void game.city?.heightAt;
    try {
      // local basin: level with the stall apron so a flat arc actually reaches the surface
      this.pondY = this.gy(CX, CZ) + 0.35;
      if (!Number.isFinite(this.pondY)) this.pondY = 38;
    } catch { this.pondY = 38; }
    this.build();
    this.stones = inst.batch('sphere', 8, { owner: this.group, base: new THREE.Matrix4().makeScale(0.22, 0.13, 0.22), color: 0x9a958c });
    this.refreshStones(true);
    try {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      game.hud.region('bc').appendChild(this.hud);
    } catch { this.hud = null; }
  }

  private gy(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* flat fallback */ }
    return 0;
  }

  private isWater(x: number, z: number): boolean {
    try { return this.game.city.isWater(x, z) === true; } catch { return false; }
  }

  private overPond(x: number, z: number): boolean {
    if (this.isWater(x, z)) return true;
    const dx = x - POND_X, dz = z - POND_Z;
    return dx * dx + dz * dz < POND_R * POND_R;
  }

  private build() {
    const base = this.gy(CX, CZ);
    const parts: THREE.BufferGeometry[] = [];
    addBox(parts, 0x8a7a52, CX - 6, base + 0.1, CZ, 16, 0.2, 10);        // dirt apron
    addBox(parts, 0x6e5a40, CX - 6, base + 0.55, CZ + 4.2, 3, 1.1, 0.5); // back board
    addBox(parts, 0x2f8f5b, CX - 6, base + 1.25, CZ + 4.2, 3.2, 0.25, 0.7);
    addBox(parts, 0xc9b48a, CX + 2, base + 0.35, CZ - 3.5, 2.2, 0.7, 1.6); // stone crate
    addBox(parts, 0x8a6a40, CX + 2.2, base + 0.9, CZ - 3.5, 1.4, 0.5, 1.1);
    addBox(parts, 0x5a7d4a, POND_X - POND_R - 1, base + 0.3, POND_Z, 3, 0.6, 3); // grass tuft block
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      this.myGeos.push(geo);
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.9 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    // pond: sandy rim ring (merged) + one water disc, only if no real water there
    const rimParts: THREE.BufferGeometry[] = [];
    for (let i = 0; i < 10; i++) {
      const a = (i / 10) * Math.PI * 2;
      const g = new THREE.BoxGeometry(3.4, 0.35, 1.2).toNonIndexed();
      g.translate(POND_X + Math.cos(a) * (POND_R + 0.4), this.pondY + 0.05, POND_Z + Math.sin(a) * (POND_R + 0.4));
      g.rotateY(-a);
      rimParts.push(g);
    }
    const rimGeo = mergeGeometries(rimParts, false);
    rimParts.forEach((g) => g.dispose());
    if (rimGeo) {
      this.myGeos.push(rimGeo);
      const rim = new THREE.Mesh(rimGeo, mats.std({ color: 0xc9b48a, roughness: 1 }));
      rim.castShadow = false; rim.receiveShadow = true;
      rim.matrixAutoUpdate = false; rim.updateMatrix();
      this.group.add(rim);
    }
    const waterMat = mats.uniqueBasic({ color: 0x1f7fb8, transparent: true, opacity: 0.85 });
    this.myMats.push(waterMat);
    const waterGeo = new THREE.CircleGeometry(POND_R, 28).rotateX(-Math.PI / 2);
    this.myGeos.push(waterGeo);
    const water = new THREE.Mesh(waterGeo, waterMat);
    water.position.set(POND_X, this.pondY, POND_Z);
    water.castShadow = false; water.receiveShadow = true;
    water.matrixAutoUpdate = false; water.updateMatrix();
    this.group.add(water);
    // dressing: stall, lamp, SKIP neon, helpers
    props.add(this.group, 'stall', { x: CX - 6, y: base, z: CZ, rotY: Math.PI / 2, text: 'STONE SKIP', color: 0x35e0ff });
    props.add(this.group, 'lamp', { x: CX - 6, y: base, z: CZ + 5.5 });
    props.add(this.group, 'neon', { x: CX - 6, y: base + 4.2, z: CZ - 5.8, text: 'SKIP', color: 0x35e0ff });
    props.add(this.group, 'crates', { x: CX + 2, y: base, z: CZ + 3.5, rotY: -0.2, color: 0x8a6a40 });
    props.add(this.group, 'barrels', { x: CX - 11, y: base, z: CZ - 4, color: 0x2a6fd8 });
    props.add(this.group, 'cones', { x: CX - 2, y: base, z: CZ + 5, rotY: 0.4, color: 0xff7722 });
    const ring = inst.add('ring', { x: CX - 1, y: base + 0.12, z: CZ, scale: 2.2, color: 0xffd23f, owner: this.group });
    this.ringHandle = ring;
  }

  private ringHandle: ReturnType<typeof inst.add> | null = null;

  busy(): boolean { return this.active || this.live; }

  start() {
    if (this.active || this.disposed) return;
    const h = this.game.gfx.timeOfDay;
    if (h < OPEN || h >= CLOSE) { this.game.hud.toast('SKIP POND CLOSED', `Opens ${OPEN}:00 - closes ${CLOSE}:00`); return; }
    this.active = true;
    this.skipped = 0; this.best = 0; this.timeLeft = TIME_LIMIT;
    this.live = false; this.bounces = 0;
    this.game.bus.emit('mission', { kind: 'start', id: 'stone-skipper', text: 'Skip 6 stones in 6 minutes' });
    this.game.hud.toast('STONE SKIPPER', 'Stand in the ring, face the pond, fling flat');
  }

  stop() {
    if (!this.active && !this.live) return;
    this.active = false; this.live = false;
    this.setHud('');
    this.game.bus.emit('mission', { kind: 'abandon', id: 'stone-skipper' });
    this.stoneDirty = true; this.refreshStones();
  }

  private throwStone() {
    if (!this.active || this.live || this.disposed) return;
    const p = this.game.player?.position;
    if (!p || this.game.dead || this.game.player?.vehicle) return;
    const facing = this.game.player?.facing ?? Math.PI / 2;
    const flat = Math.sin(facing) > 0.55; // forward is (sin, cos): facing east, toward the pond
    this.sx = p.x + Math.sin(facing) * 0.8; this.sy = p.y + 1.4; this.sz = p.z + Math.cos(facing) * 0.8;
    if (flat) {
      this.vx = 19 + Math.random() * 2; this.vy = 3.2; this.vz = 0.4;
      this.game.hud.toast('FLAT THROW', 'Wind decides the last bounce');
    } else {
      this.vx = 10; this.vy = 8.5; this.vz = 0.4;
      this.timeLeft = Math.max(1, this.timeLeft - 10);
      this.game.hud.toast('STEEP THROW', 'It will sink - 10 seconds lost');
    }
    this.bounces = 0; this.live = true; this.wasOver = false; this.checkAcc = 0;
    this.stoneDirty = true;
  }

  private finishStone() {
    this.live = false;
    this.stoneDirty = true;
    if (this.bounces >= 1) {
      this.skipped++;
      this.best = Math.max(this.best, this.bounces);
      this.game.hud.toast(`SKIPPED ${this.bounces}`, this.bounces >= 6 ? 'Six-plus bounces - double pay at the finish' : `${this.skipped} of ${NEED} stones skipped`);
      if (this.skipped >= NEED) this.win();
    } else {
      this.timeLeft = Math.max(1, this.timeLeft - 10);
      this.game.hud.toast('SUNK', 'No bounce - 10 seconds lost');
    }
  }

  private win() {
    const pay = this.best >= 6 ? PAY.gig * 2 : PAY.gig;
    this.game.bus.emit('cash', { amount: pay, reason: 'stone skipper' });
    this.game.bus.emit('mission', { kind: 'pass', id: 'stone-skipper' });
    this.game.hud.toast('SKIP CHAMPION', `+${pay} dollars${this.best >= 6 ? ' - double for a 6-bounce skip' : ''}`);
    this.active = false; this.live = false;
    this.setHud('');
    this.stoneDirty = true; this.refreshStones();
  }

  private fail(msg: string) {
    this.game.hud.toast('OUT OF TIME', msg);
    this.game.bus.emit('mission', { kind: 'fail', id: 'stone-skipper' });
    this.active = false; this.live = false;
    this.setHud('');
    this.stoneDirty = true; this.refreshStones();
  }

  private refreshStones(force = false) {
    if (!this.stones) return;
    if (!force && !this.stoneDirty) return;
    this.stoneDirty = false;
    for (let i = 0; i < 7; i++) { // spare stones piled by the crate
      _m.makeTranslation(CX + 1.5 + (i % 3) * 0.45, this.gy(CX, CZ) + 0.25 + Math.floor(i / 3) * 0.24, CZ - 3.2 + Math.floor(i / 3) * 0.3);
      this.stones.setMatrixAt(i + 1, _m);
    }
    if (this.live) {
      _m.makeTranslation(this.sx, this.sy, this.sz);
      this.stones.setMatrixAt(0, _m);
    } else {
      _m.makeTranslation(CX, -100, CZ);
      this.stones.setMatrixAt(0, _m);
    }
    this.stones.count = 8;
    this.stones.instanceMatrix.needsUpdate = true;
  }

  private updateWind() {
    this.windAcc += 0.1;
    if (this.windAcc < 1) return;
    this.windAcc = 0;
    const w = (this.game as any).weather?.wind as { x?: number; z?: number } | undefined;
    const wx = w?.x ?? 0, wz = w?.z ?? 0;
    this.windX = Number.isFinite(wx) ? Math.max(-4, Math.min(4, wx)) : 0;
    this.windZ = Number.isFinite(wz) ? Math.max(-4, Math.min(4, wz)) : 0;
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    if (dx * dx + dz * dz > NEAR * NEAR) { this.group.visible = false; return; }
    this.group.visible = true;
    const d = Math.min(dt, 0.05);
    const p = this.game.player?.position;
    const open = this.game.gfx.timeOfDay >= OPEN && this.game.gfx.timeOfDay < CLOSE;
    if (!this.active && open && p && !this.game.player?.vehicle && !this.game.dead && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 144) {
      (this.game as any).interact?.offer({
        id: 'stone-skipper-start', x: CX, y: 1, z: CZ, r: 12, priority: 4,
        label: `Skip 6 stones - ${PAY.gig} dollars`,
        act: () => this.start(),
      });
    }
    if (!this.active && !this.live) { this.setHud(''); return; }
    this.timeLeft -= d;
    if (this.active && this.timeLeft <= 0) { this.fail(`${this.skipped} of ${NEED} stones skipped`); return; }
    if (this.active && !this.live && p && !this.game.player?.vehicle && !this.game.dead && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 64) {
      (this.game as any).interact?.offer({
        id: 'stone-skipper-throw', x: CX, y: 1, z: CZ, r: 8, priority: 5,
        label: `Fling flat toward the pond - ${this.skipped}/${NEED}`,
        act: () => this.throwStone(),
      });
    }
    if (this.active) this.game.frameBlips.push(this.blip);
    if (this.live) {
      this.updateWind();
      // integrate every frame; bounce decisions only on the 10 Hz check below
      this.vy -= 7.5 * d; // light stone arc: flat throws stay shallow over the pond
      this.vx += this.windX * 0.25 * d;
      this.vz += this.windZ * 0.25 * d;
      this.sx += this.vx * d; this.sy += this.vy * d; this.sz += this.vz * d;
      this.stoneDirty = true;
      this.checkAcc += d;
      if (this.checkAcc >= 0.1) {
        this.checkAcc = 0;
        this.bounceCheck();
      }
      if (!this.live) this.refreshStones();
    }
    if (this.active) {
      const mins = Math.floor(Math.max(0, this.timeLeft) / 60);
      const secs = String(Math.floor(Math.max(0, this.timeLeft) % 60)).padStart(2, '0');
      this.setHud(this.live ? `STONE ${this.bounces} BOUNCE${this.bounces === 1 ? '' : 'S'} - ${this.skipped}/${NEED}` : `SKIP ${this.skipped}/${NEED} - ${mins}:${secs} left`);
    }
    this.refreshStones();
  }

  private bounceCheck() {
    if (!this.live) return;
    const over = this.overPond(this.sx, this.sz);
    const ground = this.overPond(this.sx, this.sz) ? this.pondY : this.gy(this.sx, this.sz);
    if (over && !this.wasOver && this.sy <= ground + 0.35 && this.vy < 0) {
      const speed = Math.hypot(this.vx, this.vz);
      const steep = Math.abs(this.vy) > 7;
      const headwind = this.vx * this.windX < -3;
      if (!steep && speed > 5 && !headwind) {
        this.bounces++;
        this.vy = -this.vy * 0.5;
        this.vx *= 0.8; this.vz *= 0.8;
        this.sy = ground + 0.35;
        this.wasOver = true;
        (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/thud_001.ogg', { volume: 0.4, position: new THREE.Vector3(this.sx, this.sy, this.sz) });
        if (this.bounces >= 8) { this.finishStone(); return; }
      } else {
        this.finishStone(); return;
      }
    }
    if (!over && this.sy <= this.gy(this.sx, this.sz) + 0.2) { this.finishStone(); return; }
    if (this.sy < -20 || Math.hypot(this.sx - CX, this.sz - CZ) > 90) { this.finishStone(); return; }
    if (!over || this.sy > ground + 0.6) this.wasOver = false; // rose clear: next descent can bounce again
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  debug() {
    return {
      active: this.active, visible: this.group.visible, busy: this.active || this.live,
      skipped: this.skipped, best: this.best, bounces: this.bounces, live: this.live,
      timeLeft: Math.max(0, Math.round(this.timeLeft)), windX: Math.round(this.windX * 10) / 10, windZ: Math.round(this.windZ * 10) / 10,
    };
  }

  dispose() {
    this.disposed = true;
    this.active = false; this.live = false;
    this.ringHandle?.remove();
    this.ringHandle = null;
    this.stones?.dispose();
    this.stones = null;
    this.hud?.remove();
    this.hud = null;
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    this.myGeos.length = 0;
    for (const m of this.myMats) m.dispose();
    this.myMats.length = 0;
    delete (this.game as any).stoneSkipper;
  }
}

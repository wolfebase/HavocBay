import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';

// West shore: dry docks apron at x -620, open sea west of x -645 (QUAY_X).
// Stall on the apron, 8 rock pools on dry rock between stall and waterline.
// Shifted 60 m south along the shore (z -540 -> -600) so no prop here is
// within 25 m of WakeBargePush's stall at z -540 (nearest pool is 39 m away).
const CX = -612, CZ = -600; // stall
const NEAR = 300;
const OPEN_H = 8, CLOSE_H = 16;
const DURATION = 300; // 5 minutes
const GOAL = 4; // shells
const PERIOD = 52; // seconds per fill / drain cycle
const MISS_COST = 10; // seconds lost on a bad dive
const FULL = 0.85; // level at or above this = full, shell showing
const _m4 = new THREE.Matrix4();
const _sv = new THREE.Vector3();
const _cFull = new THREE.Color(0xffd23f);
const _cFill = new THREE.Color(0x35e0ff);
const _cDrain = new THREE.Color(0x2a6a8a);
const _cDry = new THREE.Color(0x7a6a55);
const _cShell = new THREE.Color(0xffd23f);
const _cSparkle = new THREE.Color(0xffffff);
const _cRingFull = new THREE.Color(0xffd23f);
const _cRingFill = new THREE.Color(0x35e0ff);
const _cRingDrain = new THREE.Color(0xff5544);

interface Pool { x: number; z: number; y: number; level: number; taken: boolean; }

export class RockPoolDive implements System {
  static anchor = { x: -620, z: -600, r: 150 };
  private group = new THREE.Group();
  private pools: Pool[] = [];
  private waters!: InstBatch;
  private rings!: InstBatch;
  private shells!: InstBatch;
  private sparkles!: InstBatch;
  private myGeos: THREE.BufferGeometry[] = [];
  private best = 0; // most shells in one dive, saved between sessions
  private totalShells = 0;
  private dives = 0;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 9 };
  private active = false;
  private disposed = false;
  private timeLeft = 0;
  private shellsGot = 0;
  private phase = 0; // advances with game time, faster in rain
  private checkAcc = 0;
  private cooldown = 0;
  private splashIdx = -1;
  private splashT = 0;
  private waterY = -0.6;
  private gy = 0;

  constructor(private game: Game) {
    (game as any).rockPoolDive = this;
    this.group.name = 'rock-pool-dive';
    this.load();
    game.gfx.scene.add(this.group);
    this.gy = this.yAt(CX, CZ);
    this.waterY = this.waterAt(-650, CZ);
    this.buildPools();
    this.buildDressing();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.stop(false); });
  }

  private yAt(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* flat fallback */ }
    return 0;
  }

  private waterAt(x: number, z: number): number {
    try { const y = this.game.city.waterLevel(x, z); if (y !== null && Number.isFinite(y)) return y; } catch { /* sea fallback */ }
    return -0.6;
  }

  private isWater(x: number, z: number): boolean {
    try { return this.game.city.isWater(x, z); } catch { return false; }
  }

  private raining(): boolean {
    const w = (this.game as any).weather;
    if (!w) return false;
    if (w.name === 'rain' || w.name === 'storm') return true;
    const r = w.cur?.rain;
    return typeof r === 'number' && r > 0.3;
  }

  private buildPools() {
    // Two rows of four, dry rock at heightAt, all east of the sea (x > -645).
    const spots: [number, number][] = [
      [-634, -616], [-634, -608], [-634, -600], [-634, -592],
      [-625, -612], [-625, -604], [-625, -596], [-625, -588],
    ];
    for (const [x, z] of spots) this.pools.push({ x, z, y: this.yAt(x, z), level: 0.5, taken: false });
    // Rock rims: one merged mesh, shared material.
    const parts: THREE.BufferGeometry[] = [];
    for (const p of this.pools) {
      const rim = new THREE.CylinderGeometry(1.7, 1.85, 0.4, 12).toNonIndexed();
      rim.translate(p.x, p.y + 0.2, p.z);
      parts.push(rim);
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      this.myGeos.push(geo);
      const mesh = new THREE.Mesh(geo, mats.std({ color: 0x8a7a66, roughness: 0.95 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    this.waters = inst.batch('disc', this.pools.length, { owner: this.group, base: new THREE.Matrix4().makeScale(1.35, 1, 1.35) });
    this.rings = inst.batch('ring', this.pools.length, { owner: this.group, base: new THREE.Matrix4().makeScale(1.95, 1, 1.95) });
    this.shells = inst.batch('orb', this.pools.length, { owner: this.group, base: new THREE.Matrix4().makeScale(0.32, 0.32, 0.32) });
    // Clear sparkle above a full pool only: white-gold orb bobbing over the
    // shell, so the player can pick the right pool at a glance.
    this.sparkles = inst.batch('orb', this.pools.length, { owner: this.group, base: new THREE.Matrix4().makeScale(0.24, 0.24, 0.24) });
    for (let i = 0; i < this.pools.length; i++) {
      const p = this.pools[i];
      _m4.makeTranslation(p.x, p.y + 0.42, p.z);
      this.waters.setMatrixAt(i, _m4);
      this.waters.setColorAt(i, _cFill);
      this.rings.setMatrixAt(i, _m4);
      this.rings.setColorAt(i, _cRingFill);
      _m4.makeTranslation(p.x, p.y + 0.62, p.z);
      this.shells.setMatrixAt(i, _m4);
      this.shells.setColorAt(i, _cShell);
      this.shells.handles[i].setVisible(false);
      _m4.makeTranslation(p.x, p.y + 1.05, p.z);
      this.sparkles.setMatrixAt(i, _m4);
      this.sparkles.setColorAt(i, _cSparkle);
      this.sparkles.handles[i].setVisible(false);
    }
  }

  private buildDressing() {
    // Stall + lamp + POOLS neon facing west (toward the pools / waterline).
    props.add(this.group, 'stall', { x: CX, y: this.yAt(CX, CZ), z: CZ, rotY: -Math.PI / 2, text: 'ROCK POOLS', color: 0xffd23f });
    props.add(this.group, 'neon', { x: CX - 1, y: this.yAt(CX - 1, CZ) + 4.2, z: CZ, rotY: -Math.PI / 2, text: 'DIVE', color: 0xffd23f });
    props.add(this.group, 'lamp', { x: CX + 4, y: this.yAt(CX + 4, CZ - 5), z: CZ - 5 });
    props.add(this.group, 'crates', { x: CX + 4, y: this.yAt(CX + 4, CZ + 6), z: CZ + 6, rotY: 0.4 });
    props.add(this.group, 'bench', { x: CX + 4, y: this.yAt(CX + 4, CZ + 1), z: CZ + 1, rotY: -Math.PI / 2 });
    props.add(this.group, 'barrels', { x: CX - 4, y: this.yAt(CX - 4, CZ + 6), z: CZ + 6, rotY: 0.3 });
    // Wooden dive platform on dry rock between stall and pools, merged.
    const parts: THREE.BufferGeometry[] = [];
    const deck = new THREE.BoxGeometry(2.4, 0.18, 5).toNonIndexed();
    deck.translate(-620, this.yAt(-620, CZ) + 0.09, CZ); parts.push(deck);
    for (const dz of [-2.2, 0, 2.2]) for (const dx of [-1, 1]) {
      const post = new THREE.BoxGeometry(0.22, 1.1, 0.22).toNonIndexed();
      post.translate(-620 + dx, this.yAt(-620 + dx, CZ + dz) - 0.4, CZ + dz); parts.push(post);
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.myGeos.push(geo);
    const mesh = new THREE.Mesh(geo, mats.look('wood'));
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
  }

  private state(i: number): 'full' | 'filling' | 'draining' {
    const p = this.pools[i];
    if (p.level >= FULL) return 'full';
    return Math.cos(this.phase + (i * Math.PI * 2) / this.pools.length) >= 0 ? 'filling' : 'draining';
  }

  private refreshPools() {
    for (let i = 0; i < this.pools.length; i++) {
      const p = this.pools[i];
      p.level = 0.5 + 0.5 * Math.sin(this.phase + (i * Math.PI * 2) / this.pools.length);
      if (p.taken && p.level < 0.35) p.taken = false; // drained dry: next tide refills it
      const s = this.state(i);
      const wet = p.level > 0.25;
      this.waters.setColorAt(i, !wet ? _cDry : s === 'full' ? _cFull : s === 'filling' ? _cFill : _cDrain);
      this.rings.setColorAt(i, s === 'full' ? _cRingFull : s === 'filling' ? _cRingFill : _cRingDrain);
      const fullUntaken = s === 'full' && !p.taken;
      this.shells.handles[i].setVisible(fullUntaken);
      // Sparkle pulses and bobs only over a full, untaken pool.
      this.sparkles.handles[i].setVisible(fullUntaken);
      if (fullUntaken) {
        const pulse = 0.8 + 0.35 * Math.sin(this.game.time * 4 + i * 1.3);
        _m4.makeTranslation(p.x, p.y + 1.05 + 0.12 * Math.sin(this.game.time * 3 + i), p.z);
        _m4.scale(_sv.set(pulse, pulse, pulse));
        this.sparkles.setMatrixAt(i, _m4);
      }
    }
    if (this.splashIdx >= 0) {
      const p = this.pools[this.splashIdx];
      if (this.splashT > 0) {
        const k = 1 + (1 - this.splashT) * 1.6;
        _m4.makeTranslation(p.x, p.y + 0.42, p.z);
        _m4.scale(_sv.set(k, 1, k));
        this.rings.setMatrixAt(this.splashIdx, _m4);
      } else {
        _m4.makeTranslation(p.x, p.y + 0.42, p.z);
        this.rings.setMatrixAt(this.splashIdx, _m4);
        this.splashIdx = -1;
      }
    }
  }

  private load() {
    try {
      const s = JSON.parse(localStorage.getItem('havocbay-rock-pool-dive') ?? '{}');
      this.best = Math.max(0, Number(s.best) || 0);
      this.totalShells = Math.max(0, Number(s.totalShells) || 0);
      this.dives = Math.max(0, Number(s.dives) || 0);
    } catch { /* first run */ }
  }

  private save() {
    try { localStorage.setItem('havocbay-rock-pool-dive', JSON.stringify({ best: this.best, totalShells: this.totalShells, dives: this.dives })); } catch { /* private mode */ }
  }

  start() {
    if (this.active || this.disposed) return;
    this.active = true;
    this.checkAcc = 0;
    this.timeLeft = DURATION;
    this.shellsGot = 0;
    this.cooldown = 0;
    this.dives++;
    for (const p of this.pools) p.taken = false;
    this.game.hud.toast('ROCK POOL DIVE', `Dive 4 full, sparkling pools in 5 minutes - draining pools give nothing`);
    this.game.bus.emit('mission', { kind: 'start', id: 'rock-pool-dive', text: 'Take 4 shells from full rock pools' });
  }

  stop(win = false) {
    if (!this.active) return;
    this.active = false;
    this.cooldown = 0;
    this.setHud('');
    if (this.shellsGot > this.best) this.best = this.shellsGot;
    this.totalShells += this.shellsGot;
    this.save();
    if (win) {
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'four rock-pool shells' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'rock-pool-dive' });
      this.game.hud.toast('FOUR SHELLS', `+${PAY.gig} dollars`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'rock-pool-dive' });
      this.game.hud.toast('TIDE TURNED', `${this.shellsGot} of ${GOAL} shells`);
    }
  }

  private dive(i: number) {
    if (!this.active || this.cooldown > 0) return;
    const p = this.pools[i];
    const s = this.state(i);
    this.cooldown = 1.2;
    this.splashIdx = i; this.splashT = 1;
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.4, position: new THREE.Vector3(p.x, 1, p.z) });
    if (s === 'full' && !p.taken) {
      p.taken = true;
      this.shellsGot++;
      this.game.hud.toast('SHELL FOUND', `${this.shellsGot} of ${GOAL} - full pool, well picked`);
      if (this.shellsGot >= GOAL) { this.stop(true); return; }
      return;
    }
    const big = p.taken ? 'SHELL GONE' : s === 'draining' ? 'DRAINING POOL' : 'NOT FULL YET';
    const small = p.taken ? 'This pool already gave its shell' : s === 'draining' ? 'Pulled out empty - the pool is draining' : 'Wait until the pool is full';
    this.timeLeft -= MISS_COST;
    this.game.hud.toast(big, `${small} - ${MISS_COST} seconds lost`);
    if (this.timeLeft <= 0) this.stop(false);
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) return;
    this.game.frameBlips.push(this.blip);
    const p = this.game.player?.position;
    if (!p || this.game.dead) return;

    this.phase += dt * (this.raining() ? 1.35 : 1) * ((2 * Math.PI) / PERIOD);
    if (this.splashT > 0) this.splashT -= dt;
    this.refreshPools();

    if (this.cooldown > 0) this.cooldown -= dt;
    const onFoot = !this.game.player?.vehicle;
    const h = this.game.gfx.timeOfDay;
    const open = h >= OPEN_H && h < CLOSE_H;

    if (this.active) {
      this.timeLeft -= dt;
      if (this.timeLeft <= 0) { this.stop(false); return; }
      // 1 Hz pool check while a dive session is live (decision quality, HUD state).
      this.checkAcc += dt;
      if (this.checkAcc >= 1) { this.checkAcc = 0; this.refreshPools(); }
      const full = this.pools.filter((_, i) => this.state(i) === 'full' && !this.pools[i].taken).length;
      this.setHud(`ROCK POOL ${this.shellsGot}/${GOAL} - ${Math.ceil(this.timeLeft)}s - ${full} SPARKLING`);
      if (onFoot) {
        if (Math.hypot(p.x - CX, p.z - CZ) < 6 && this.cooldown <= 0) {
          (this.game as any).interact?.offer({
            id: 'rock-pool-dive-end', x: CX, y: 1, z: CZ, r: 6, priority: 2,
            label: 'End the dive early', act: () => this.stop(false),
          });
        }
        for (let i = 0; i < this.pools.length; i++) {
          const pool = this.pools[i];
          if (Math.hypot(p.x - pool.x, p.z - pool.z) < 3.4) {
            const s = this.state(i);
            (this.game as any).interact?.offer({
              id: `rock-pool-${i}`, x: pool.x, y: 1, z: pool.z, r: 3.5, priority: 4,
              label: pool.taken ? 'Pool already picked' : s === 'full' ? 'Dive the sparkling full pool - shell inside' : s === 'draining' ? 'Dive the draining pool' : 'Dive the filling pool',
              act: () => this.dive(i),
            });
            break;
          }
        }
      }
      return;
    }

    this.setHud('');
    if (open && onFoot && Math.hypot(p.x - CX, p.z - CZ) < 6) {
      (this.game as any).interact?.offer({
        id: 'rock-pool-dive-start', x: CX, y: 1, z: CZ, r: 6, priority: 3,
        label: `Start ROCK POOL DIVE - ${GOAL} shells for ${PAY.gig} dollars${this.best ? ` (best ${this.best})` : ''}`,
        act: () => this.start(),
      });
    }
  }

  busy(): boolean { return this.active; }

  debug() {
    const full = this.pools.filter((_, i) => this.state(i) === 'full' && !this.pools[i].taken).length;
    return { active: this.active, visible: this.group.visible, shells: this.shellsGot, best: this.best, totalShells: this.totalShells, dives: this.dives, timeLeft: Math.max(0, Math.ceil(this.timeLeft)), full, raining: this.raining(), open: this.game.gfx.timeOfDay >= OPEN_H && this.game.gfx.timeOfDay < CLOSE_H, water: this.isWater(-650, CZ), waterLevel: this.waterY };
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.waters?.dispose();
    this.rings?.dispose();
    this.shells?.dispose();
    this.sparkles?.dispose();
    this.hud?.remove();
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    this.myGeos.length = 0;
    delete (this.game as any).rockPoolDive;
  }
}

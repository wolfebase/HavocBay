/**
 * S2173 - Stone Stack Counterweight: the top stone tips the whole stack.
 * At (1480, 659), 09:00-18:00, on foot on a gentle east slope (y from city.heightAt).
 * The fun is a stack that leans as you build: every stone shifts the lean, so you
 * place the next stone on the high side (opposite the lean) to counter it, and
 * placing on the low side topples the stack you just built. Stand east of the
 * pad to place east, west to place west. Build 4 stacks of 6 in 5 minutes for
 * PAY.job; a topple or a low-side place costs 10 s. Perf: 1 stone batch (R3),
 * 1 blip, lean creep 1 Hz only in a stack, camera > 300 m returns early.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';

const CX = 1480, CZ = 659;
const PAD_X = 1492, PAD_Z = 659; // stack pad, 12 m east of the anchor / Show look target
const NEAR = 300;
const RUN_SECONDS = 300;
const NEED = 4;
const STACK_H = 6;
const PENALTY = 10;
const OPEN_H = 9, CLOSE_H = 18;
const TIP = 1.2; // |cumulative offset| at which the stack topples
const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _e = new THREE.Euler();
const _v = new THREE.Vector3();
const _s = new THREE.Vector3(1.4, 0.5, 1.05);
const _c = new THREE.Color();
const STONE_COLS = [0x9a8f7d, 0x8d8272, 0xa89a84, 0x7f7668, 0x9c8f7a, 0x877d6c];

export class StoneStackCounterweight implements System {
  static anchor = { x: CX, z: CZ, r: 150 };
  private group = new THREE.Group();
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private stacksDone = 0;
  private timeLeft = 0;
  private offsets: number[] = []; // cumulative x offset of each placed stone
  private sideSigns: number[] = [];
  private lean = 0; // signed cumulative offset, +1.2 tips east
  private toppleT = 0;
  private checkAcc = 0;
  private wins = 0;
  private stones: InstBatch | null = null;
  private ring: InstHandle | null = null;
  private arrow: InstHandle | null = null;
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 10 };
  private builtGeos: THREE.BufferGeometry[] = [];
  private padY = 75.6;

  constructor(private game: Game) {
    (game as any).stoneStackCounterweight = this;
    this.group.name = 'stone-stack-counterweight';
    this.game.gfx.scene.add(this.group);
    this.build();
    this.refreshStones();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    try { game.hud.region('bc').appendChild(this.hud); } catch { /* hud optional */ }
    this.registerPhoneApp();
  }

  private ground(x: number, z: number): number {
    try { const h = this.game.city?.heightAt(x, z); if (Number.isFinite(h)) return h; } catch { /* fallback */ }
    return 75.6;
  }

  private build() {
    this.padY = this.ground(PAD_X, PAD_Z);
    // Dressing west of the pad, clear of the pad itself.
    props.add(this.group, 'stall', { x: CX, z: CZ, rotY: Math.PI / 2, text: 'STONE STACK', color: 0xffd23f });
    props.add(this.group, 'lamp', { x: CX + 2, y: this.ground(CX + 2, CZ + 7), z: CZ + 7, color: 0xffd23f });
    props.add(this.group, 'neon', { x: CX, y: this.ground(CX, CZ - 7) + 4.2, z: CZ - 7, text: 'STACK', color: 0xffd23f });
    props.add(this.group, 'crates', { x: CX - 6, y: this.ground(CX - 6, CZ + 3), z: CZ + 3, rotY: 0.4, color: 0x8a6a40 });
    // Stone slab base + a few scattered loose stones, one merged mesh per material.
    const base: THREE.BufferGeometry[] = [];
    const slab = new THREE.BoxGeometry(3.4, 0.35, 3.4).toNonIndexed();
    slab.translate(PAD_X, this.padY + 0.17, PAD_Z); base.push(slab);
    for (let i = 0; i < 5; i++) {
      const a = i * 1.7;
      const g = new THREE.BoxGeometry(0.8, 0.32, 0.6).toNonIndexed();
      g.rotateY(a);
      g.translate(PAD_X + Math.cos(a) * 3.1, this.padY + 0.16, PAD_Z + Math.sin(a) * 3.1);
      base.push(g);
    }
    const geo = mergeGeometries(base, false); base.forEach((g) => g.dispose());
    if (geo) {
      this.builtGeos.push(geo);
      const mesh = new THREE.Mesh(geo, mats.std({ color: 0x8d8272, roughness: 0.95 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    // The stack itself: one instanced batch (R3), refreshed only on a change.
    this.stones = inst.batch('box', STACK_H, { owner: this.group, base: new THREE.Matrix4().makeScale(1.4, 0.5, 1.05), color: 0x9a8f7d });
    for (let i = 0; i < STACK_H; i++) {
      _m.makeScale(0.001, 0.001, 0.001); _m.setPosition(PAD_X, this.padY - 1, PAD_Z);
      this.stones.setMatrixAt(i, _m);
      this.stones.setColorAt(i, _c.set(STONE_COLS[i % STONE_COLS.length]));
    }
    this.ring = inst.add('ring', { x: PAD_X, y: this.padY + 0.06, z: PAD_Z, scale: 2.4, color: 0xffd23f, owner: this.group });
    // Arrow over the pad pointing at the high side (opposite the lean).
    this.arrow = inst.add('arrow', { x: PAD_X, y: this.padY + 2.6, z: PAD_Z, scale: 0.8, color: 0x9dff5a, owner: this.group });
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private toast(big: string, small = '') {
    try { this.game.hud?.toast(big, small, 3); } catch { /* hud optional */ }
  }

  private snd(file: string, vol = 0.6) {
    try { (this.game as any).audio?.play(`/assets/audio/kenney-interface-sounds/${file}`, { volume: vol, position: new THREE.Vector3(PAD_X, this.padY + 1, PAD_Z) }); } catch { /* audio optional */ }
  }

  private open(): boolean {
    const h = this.game.gfx?.timeOfDay ?? 12;
    return h >= OPEN_H && h < CLOSE_H;
  }

  private registerPhoneApp() {
    try {
      const phone = (this.game as any).phone;
      if (phone && typeof phone.registerApp === 'function') {
        phone.registerApp({
          key: 'stonestack', name: 'STONE STACK', glyph: 'S', bg: '#8a6a40',
          rows: () => [{ t: 'Stone Stack Counterweight', s: this.active ? `Stacks ${this.stacksDone}/4 - ${Math.ceil(this.timeLeft)}s` : `Open 09:00-18:00 - ${PAY.job} dollars`, c: '#ffd23f' }],
        });
      }
    } catch { /* phone optional */ }
  }

  start() {
    if (this.active) return;
    if (!this.game.player?.position) return;
    this.active = true;
    this.stacksDone = 0;
    this.timeLeft = RUN_SECONDS;
    this.resetStack(true);
    this.toast('STONE STACK', `Build ${NEED} stacks - place on the high side`);
    this.snd('click_001.ogg', 0.5);
  }

  stop() {
    if (!this.active) return;
    this.active = false;
    this.toppleT = 0;
    this.resetStack(false);
    this.setHud('');
  }

  busy(): boolean { return this.active; }

  private resetStack(first: boolean) {
    this.offsets.length = 0;
    this.sideSigns.length = 0;
    this.lean = first ? 0.18 : 0; // east slope starts the stack leaning east
    this.toppleT = 0;
    this.refreshStones();
  }

  private refreshStones() {
    if (!this.stones) return;
    const demo = !this.active && this.toppleT <= 0;
    const n = demo ? 3 : this.offsets.length;
    for (let i = 0; i < STACK_H; i++) {
      if (i >= n) {
        _m.makeScale(0.001, 0.001, 0.001); _m.setPosition(PAD_X, this.padY - 1, PAD_Z);
      } else if (this.toppleT > 0) {
        // Fallen stones lying on the slab in the lean direction.
        const dir = this.lean >= 0 ? 1 : -1;
        _e.set(0, i * 0.5, dir * (0.9 + i * 0.08));
        _q.setFromEuler(_e);
        _v.set(PAD_X + dir * (0.7 + i * 0.45), this.padY + 0.55, PAD_Z + (i % 2 === 0 ? -0.5 : 0.5));
        _m.compose(_v, _q, _s);
      } else {
        const off = demo ? i * 0.22 : this.offsets[i];
        _e.set(0, i * 0.4, -(off * 0.14));
        _q.setFromEuler(_e);
        _v.set(PAD_X + off, this.padY + 0.35 + i * 0.52, PAD_Z);
        _m.compose(_v, _q, _s);
      }
      this.stones.setMatrixAt(i, _m);
    }
    // Arrow sits over the high side: west when leaning east, east when leaning west.
    if (this.arrow) {
      if (this.active && this.offsets.length > 0 && this.toppleT <= 0) {
        this.arrow.set(PAD_X + (this.lean >= 0 ? -1.6 : 1.6), this.padY + 2.6, PAD_Z, 0.8);
        this.arrow.setColor(this.lean >= 0 ? 0x9dff5a : 0x9dff5a);
      } else {
        this.arrow.setVisible(false);
      }
    }
    if (this.ring) this.ring.setColor(this.toppleT > 0 ? 0xff5544 : this.active ? 0xffd23f : 0x9dff5a);
  }

  private place(side: number) {
    if (!this.active || this.toppleT > 0) return;
    const lowSide = Math.abs(this.lean) > 0.12 && side === Math.sign(this.lean);
    const prev = this.offsets.length ? this.offsets[this.offsets.length - 1] : 0;
    const off = prev + side * 0.38;
    this.offsets.push(off);
    this.sideSigns.push(side);
    this.lean = off;
    if (lowSide) {
      this.timeLeft -= PENALTY;
      this.toast('LOW SIDE!', `-${PENALTY}s - place on the high side`);
      this.snd('back_001.ogg', 0.6);
    } else {
      this.snd('click_003.ogg', 0.7);
    }
    if (Math.abs(this.lean) >= TIP) { this.topple(); return; }
    this.refreshStones();
    if (this.offsets.length >= STACK_H) this.completeStack();
  }

  private topple() {
    this.toppleT = 1.4;
    this.timeLeft -= PENALTY;
    this.toast('TOPPLED!', `-${PENALTY}s - the stack fell - start this one again`);
    this.snd('back_001.ogg', 0.8);
    this.refreshStones();
  }

  private completeStack() {
    this.stacksDone++;
    this.toast(`STACK ${this.stacksDone}/${NEED}`, this.stacksDone >= NEED ? 'Four stacks standing!' : 'Solid - build the next one');
    this.snd('bong_001.ogg', 0.7);
    if (this.stacksDone >= NEED) { this.complete(); return; }
    this.resetStack(false);
  }

  private complete() {
    this.active = false;
    this.wins++;
    this.game.bus.emit('cash', { amount: PAY.job, reason: 'stone stack counterweight' });
    this.toast('STONE STACK COMPLETE', `+${PAY.job} dollars - four stacks standing`);
    this.setHud('');
    this.resetStack(false);
  }

  // 1 Hz: the slope and any wind creep the lean while a stack stands.
  private creepLean() {
    if (this.offsets.length === 0 || this.toppleT > 0) return;
    const w = (this.game as any).weather;
    let wind = 0;
    try { if (w && typeof w.wind?.x === 'number') wind = Math.max(-1, Math.min(1, w.wind.x * 0.08)); } catch { /* weather optional */ }
    const drift = 0.05 + wind * 0.05; // gentle east slope bias
    const off = this.offsets[this.offsets.length - 1] + drift;
    this.offsets[this.offsets.length - 1] = off;
    this.lean = off;
    if (Math.abs(this.lean) >= TIP) { this.topple(); return; }
    this.refreshStones();
  }

  update(dt: number) {
    const cam = this.game.gfx?.camera?.position;
    if (!cam) return;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    if (this.group.visible !== near) this.group.visible = near;
    if (!near) { this.setHud(''); return; }
    this.game.frameBlips.push(this.blip);
    const d = Math.min(dt, 0.05);
    if (this.toppleT > 0) {
      this.toppleT -= d;
      if (this.toppleT <= 0) { this.toppleT = 0; this.resetStack(false); }
    }
    const p = this.game.player?.position;
    if (this.active) {
      this.timeLeft -= d;
      if (this.timeLeft <= 0) {
        this.timeLeft = 0;
        this.toast('TIME UP', `You built ${this.stacksDone}/${NEED} stacks`);
        this.stop();
        return;
      }
      this.checkAcc += d;
      if (this.checkAcc >= 1) { this.checkAcc = 0; this.creepLean(); }
      const leanTxt = this.lean > 0.12 ? 'leaning EAST - place WEST (high)' : this.lean < -0.12 ? 'leaning WEST - place EAST (high)' : 'balanced - either side';
      this.setHud(`STACKS ${this.stacksDone}/${NEED} - ${this.offsets.length}/${STACK_H} stones - ${Math.ceil(this.timeLeft)}s - ${leanTxt}`);
      if (p && !this.game.player?.vehicle && !this.game.dead && this.toppleT <= 0 && Math.abs(p.x - PAD_X) < 6 && Math.abs(p.z - PAD_Z) < 6) {
        const side = p.x >= PAD_X ? 1 : -1;
        (this.game as any).interact?.offer({
          id: 'stone-stack-place', x: PAD_X, y: this.padY + 1, z: PAD_Z, r: 6, priority: 5,
          label: `Place stone - ${side > 0 ? 'east' : 'west'} side`,
          act: () => this.place(side),
        });
      }
      return;
    }
    this.setHud('');
    if (p && !this.game.player?.vehicle && !this.game.dead && this.open() && Math.hypot(p.x - CX, p.z - CZ) < 7) {
      this.setHud(`STONE STACK - build 4 for ${PAY.job} dollars`);
      (this.game as any).interact?.offer({
        id: 'stone-stack-start', x: CX, y: this.ground(CX, CZ) + 1, z: CZ, r: 6, priority: 4,
        label: `Build stone stacks - 4 for ${PAY.job} dollars`,
        act: () => this.start(),
      });
    } else if (p && !this.open() && Math.hypot(p.x - CX, p.z - CZ) < 7) {
      this.setHud('STONE STACK - open 09:00-18:00');
    }
  }

  debug() {
    return {
      active: this.active, visible: this.group.visible,
      stacksDone: this.stacksDone, stones: this.offsets.length,
      timeLeft: Math.ceil(this.timeLeft), lean: Math.round(this.lean * 100) / 100,
      toppleT: Math.round(this.toppleT * 10) / 10, open: this.open(), wins: this.wins,
    };
  }

  dispose() {
    this.disposed = true;
    this.stop();
    this.game.gfx.scene.remove(this.group);
    for (const g of this.builtGeos) g.dispose();
    this.stones?.dispose();
    this.ring?.remove();
    this.arrow?.remove();
    this.hud?.remove();
    delete (this.game as any).stoneStackCounterweight;
  }
}

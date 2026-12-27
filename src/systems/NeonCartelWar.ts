/**
 * S3332 Neon Cartel War - the turf breathes. At (287,-146), north Neon Strip
 * block front. Five turf blocks glow pink to warm-white on their own clock:
 * each breathes with a different phase, so a block is only holdable while its
 * glow is strong. One tap offer at the front (PAY.petty) starts a 120 s Breath
 * Hold: hold 5 blocks on their strong pulse. Tapping a weak block costs
 * 10 s; a rival block answers mid-round (+heat, the target's phase shifts).
 * Five clean holds bank PAY.job.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { mats } from '../render/Mats';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';

const CX = 287, CZ = -146;
const NEAR = 300;
const ROUND_S = 120;
const START_R = 5;
const HOLD_R = 4.5;
const WEAK_COST = 10;
const STRONG_AT = 0.7;
const BREATH_PERIOD = 4.5;
const COOLDOWN = 15;
const FRONT_Z = -150.3;
const HUB = { x: 287, z: -141 };
const BLOCKS: readonly (readonly [number, string])[] = [
  [263, 'LUCKY ORBIT'], [273, 'VELVET COMET'], [283, 'CORAL CROWN'], [293, 'NIGHT ORCHID'], [303, 'GILDED MOTH'],
];
const BLOCK_Z = -142;
const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _p = new THREE.Vector3();
const _s = new THREE.Vector3();
const _vc = new THREE.Color();
const _dim = new THREE.Color(0x5e2444);
const _hot = new THREE.Color(0xffe9c4);

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = _vc.setHex(hex), n = g.getAttribute('position').count, a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3)); return g;
}
function box(parts: THREE.BufferGeometry[], hex: number, w: number, h: number, d: number, x: number, y: number, z: number) {
  parts.push(tint(new THREE.BoxGeometry(w, h, d).toNonIndexed(), hex));
}

export class NeonCartelWar implements System {
  static anchor = { x: CX, z: CZ, r: 40 };

  private group = new THREE.Group();
  private discs!: InstBatch;
  private hubRing!: InstHandle;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: BLOCKS[0][0], z: BLOCK_Z, color: '#ff9ec6', size: 9 };
  private state: 'idle' | 'active' = 'idle';
  private idx = 0;
  private timeLeft = 0;
  private cooldown = 0;
  private rivalT = 14;
  private rivalAnswered = false;
  private lockout = 0;
  private shifts: number[] = [0, 0, 0, 0, 0];
  private shownLevel: number[] = [-1, -1, -1, -1, -1];
  private breathMat = mats.unique({ color: 0x201018, emissive: 0xff7ab0, emissiveIntensity: 1.2, roughness: 0.4 });
  private frontGeo: THREE.BufferGeometry | null = null;
  private lampGeo: THREE.BufferGeometry | null = null;
  private disposed = false;

  constructor(private game: Game) {
    (game as any).neonCartelWar = this;
    this.group.name = 'neon-cartel-war';
    this.buildFront();
    this.buildBlocks();
    this.hubRing = inst.add('ring', { x: HUB.x, y: 0.06, z: HUB.z, scale: 3, color: 0xff9ec6, owner: this.group });
    this.game.gfx.scene.add(this.group);
    if (this.game.hud?.region) {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      this.game.hud.region('bc').appendChild(this.hud);
    }
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.state === 'active') this.finish(false, 'You went down'); });
    try {
      const phone = (this.game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'neon-cartel', name: 'NEON CARTEL', glyph: 'N', bg: '#3a1450',
        rows: () => [
          { t: this.state === 'active' ? 'Breath Hold running' : 'Breath Hold', s: this.state === 'active' ? `${this.idx}/5 held - ${Math.ceil(this.timeLeft)}s left` : `Entry ${PAY.petty} dollars - 5 strong holds pay ${PAY.job} dollars`, act: () => { if (this.state !== 'active') this.start(); } },
        ],
      });
    } catch { /* phone optional */ }
  }

  busy(): boolean { return this.state === 'active'; }

  debug() {
    return {
      active: this.state === 'active',
      visible: this.group.visible,
      held: this.idx,
      timeLeft: this.state === 'active' ? Math.ceil(this.timeLeft) : 0,
      busy: this.busy(),
    };
  }

  private buildFront() {
    const parts: THREE.BufferGeometry[] = [];
    box(parts, 0x2a2026, 46, 5.6, 0.5, CX, 2.8, FRONT_Z); // dark shopfront row
    box(parts, 0x141017, 46.6, 0.5, 0.9, CX, 5.85, FRONT_Z);
    box(parts, 0x3a2a30, 46, 0.5, 1.0, CX, 0.25, FRONT_Z + 0.3);
    for (const x of [271, 283, 295]) {
      box(parts, 0x10131a, 7.5, 2.7, 0.2, x, 1.55, FRONT_Z + 0.3); // dark shop windows
      box(parts, 0xffd9a8, 7.9, 0.22, 0.55, x, 3.02, FRONT_Z + 0.35); // warm-white sill
      box(parts, 0x4a2f3a, 8.4, 0.25, 1.6, x, 3.35, FRONT_Z + 0.9); // awning lip
    }
    box(parts, 0x10131a, 1.4, 2.7, 0.25, CX, 1.35, FRONT_Z + 0.3); // door
    box(parts, 0xffd9a8, 1.8, 0.18, 0.5, CX, 2.85, FRONT_Z + 0.35);
    const geo = mergeGeometries(parts, false);
    if (geo) {
      parts.forEach((g) => g.dispose()); this.frontGeo = geo;
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.9 }));
      mesh.castShadow = false; mesh.receiveShadow = true; mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    // One merged lamp-strip mesh on the single breathing material.
    const lamps: THREE.BufferGeometry[] = [];
    for (const x of [271, 283, 295]) lamps.push(new THREE.BoxGeometry(6.6, 0.28, 0.18).toNonIndexed().translate(x, 3.62, FRONT_Z + 0.4));
    const lampGeo = mergeGeometries(lamps, false);
    if (lampGeo) {
      lamps.forEach((g) => g.dispose()); this.lampGeo = lampGeo;
      const mesh = new THREE.Mesh(lampGeo, this.breathMat);
      mesh.castShadow = false; mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    props.add(this.group, 'neon', { x: CX, y: 4.6, z: FRONT_Z + 0.7, text: 'NEON CARTEL', color: 0xff6fa5 });
    props.add(this.group, 'lamp', { x: 279, z: -144.5 });
    props.add(this.group, 'lamp', { x: 295, z: -144.5 });
    props.add(this.group, 'floodlight', { x: 287, z: -144.8 });
    props.add(this.group, 'crates', { x: 281, z: -149.6, rotY: 0.3 });
    props.add(this.group, 'barrels', { x: 293, z: -149.6, rotY: 0.2 });
  }

  private buildBlocks() {
    this.discs = inst.batch('disc', BLOCKS.length, { owner: this.group });
    for (let i = 0; i < BLOCKS.length; i++) {
      _m.compose(_p.set(BLOCKS[i][0], 0.06, BLOCK_Z), _q.identity(), _s.set(3, 1, 3));
      this.discs.setMatrixAt(i, _m);
      this.discs.setColorAt(i, _dim.clone());
    }
  }

  private strength(i: number, t: number): number {
    return 0.5 + 0.5 * Math.sin((Math.PI * 2 * t) / BREATH_PERIOD + i * 1.2566 + this.shifts[i]);
  }

  private breathe(t: number) {
    const g = 0.5 + 0.5 * Math.sin(t * 1.4);
    this.breathMat.emissiveIntensity = 0.5 + g * 1.8;
    for (let i = 0; i < BLOCKS.length; i++) {
      const lvl = Math.round(this.strength(i, t) * 8);
      if (lvl === this.shownLevel[i]) continue;
      this.shownLevel[i] = lvl;
      this.discs.setColorAt(i, _dim.clone().lerp(_hot, lvl / 8));
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private sound(path: string) { try { (this.game as any).audio?.play(path, { volume: 0.5 }); } catch { /* optional */ } }

  private start() {
    if (this.state === 'active' || this.cooldown > 0) return;
    const p = this.game.player;
    if (p.vehicle || this.game.dead) return;
    if (!charge(this.game, PAY.petty, 'neon cartel breath hold')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars to enter the Breath Hold`);
      return;
    }
    this.state = 'active';
    this.idx = 0; this.timeLeft = ROUND_S; this.rivalT = 14; this.rivalAnswered = false; this.lockout = 0;
    this.shifts = [0, 0, 0, 0, 0];
    this.hubRing.setVisible(false);
    this.game.bus.emit('mission', { kind: 'start', id: 'neon-cartel-war', text: 'Breath Hold - hold 5 blocks on the strong glow' });
    this.game.hud.toast('BREATH HOLD', 'Tap a block only while its glow is strong - 5 holds in 120 s');
    this.sound('/assets/audio/kenney-interface-sounds/confirmation_001.ogg');
  }

  private hold(i: number) {
    if (this.state !== 'active' || i !== this.idx || this.lockout > 0) return;
    if (this.strength(i, this.game.time) >= STRONG_AT) {
      this.idx++;
      this.sound('/assets/audio/kenney-interface-sounds/confirmation_001.ogg');
      if (this.idx >= BLOCKS.length) { this.finish(true); return; }
      this.game.hud.toast(`BLOCK ${i + 1}/5 HELD`, `${BLOCKS[i][1]} - hold ${BLOCKS[this.idx][1]} on its strong glow`);
    } else {
      this.lockout = 1.2;
      this.timeLeft = Math.max(0, this.timeLeft - WEAK_COST);
      this.sound('/assets/audio/kenney-interface-sounds/error_004.ogg');
      this.game.hud.toast('WEAK GLOW', `${BLOCKS[i][1]} was breathing out - -${WEAK_COST} seconds`);
      if (this.timeLeft <= 0) this.finish(false, 'Out of time - the turf breathed out');
    }
  }

  private finish(ok: boolean, why = '') {
    if (this.state !== 'active') return;
    this.state = 'idle';
    this.hubRing.setVisible(true);
    this.cooldown = COOLDOWN;
    this.setHud('');
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'neon cartel breath hold' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'neon-cartel-war' });
      if (this.rivalAnswered) { this.game.wanted.addHeat(25); this.game.hud.toast('TURF BANKED', `+${PAY.job} dollars - a rival answered, +25 heat`); }
      else this.game.hud.toast('TURF BANKED', `All 5 holds clean - +${PAY.job} dollars`);
      this.sound('/assets/audio/kenney-interface-sounds/confirmation_001.ogg');
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'neon-cartel-war' });
      this.game.hud.toast('BREATH HOLD LOST', why || 'Out of time');
    }
  }

  update(dt: number) {
    if (this.disposed) return;
    if (this.cooldown > 0) this.cooldown -= dt;
    if (this.lockout > 0) this.lockout -= dt;
    const cam = this.game.gfx.camera.position;
    if (Math.hypot(cam.x - CX, cam.z - CZ) > NEAR) { this.group.visible = false; this.setHud(''); return; }
    this.group.visible = true;
    this.breathe(this.game.time);
    const p = this.game.player?.position;
    if (!p || this.game.dead) { if (this.state === 'active') this.finish(false, 'You went down'); this.setHud(''); return; }

    if (this.state === 'active') {
      this.timeLeft -= dt;
      if (this.timeLeft <= 0) { this.finish(false, 'Out of time - the turf breathed out'); return; }
      this.rivalT -= dt;
      if (this.rivalT <= 0) {
        this.rivalT = 13 + Math.random() * 5;
        this.rivalAnswered = true;
        this.shifts[this.idx] += 0.9;
        this.shownLevel[this.idx] = -1;
        try { this.game.wanted.addHeat(20); } catch { /* wanted not ready */ }
        this.game.hud.toast('RIVAL ANSWERS', `${BLOCKS[this.idx][1]} - its glow shifts, +20 heat`);
        this.sound('/assets/audio/kenney-interface-sounds/error_004.ogg');
      }
      const [bx, name] = BLOCKS[this.idx];
      this.blip.x = bx; this.blip.z = BLOCK_Z;
      this.game.frameBlips.push(this.blip);
      const secs = Math.ceil(this.timeLeft);
      const strong = this.strength(this.idx, this.game.time) >= STRONG_AT;
      this.setHud(`BREATH HOLD ${this.idx}/5 - ${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')} left - ${name}: ${strong ? 'STRONG - hold it' : 'wait for strong glow'}`);
      const inter = (this.game as any).interact;
      if (inter && !this.game.player.vehicle && (p.x - bx) ** 2 + (p.z - BLOCK_Z) ** 2 < HOLD_R * HOLD_R) {
        inter.offer({
          id: `neon-cartel-hold-${this.idx}`, x: bx, y: 1, z: BLOCK_Z, r: HOLD_R, priority: 9,
          label: `Hold ${name} ${this.idx + 1}/5 - tap on strong glow`,
          act: () => this.hold(this.idx),
        });
      }
      return;
    }

    this.setHud(this.cooldown > 0 ? `NEON CARTEL - next Breath Hold in ${Math.ceil(this.cooldown)}s` : `NEON CARTEL - Breath Hold, ${PAY.petty} dollars entry, 5 holds pay ${PAY.job} dollars`);
    const inter = (this.game as any).interact;
    if (inter && !this.game.player.vehicle && (p.x - HUB.x) ** 2 + (p.z - HUB.z) ** 2 < START_R * START_R) {
      inter.offer({
        id: 'neon-cartel-war-start', x: HUB.x, y: 1, z: HUB.z, r: START_R, priority: 8,
        label: `Breath Hold - ${PAY.petty} dollars, 5 strong holds pay ${PAY.job} dollars`,
        act: () => this.start(),
      });
    }
  }

  dispose() {
    this.disposed = true;
    this.state = 'idle';
    this.game.gfx.scene.remove(this.group);
    this.frontGeo?.dispose();
    this.lampGeo?.dispose();
    this.breathMat.dispose();
    this.discs?.dispose();
    this.hubRing.remove();
    this.hud?.remove();
    delete (this.game as any).neonCartelWar;
  }
}

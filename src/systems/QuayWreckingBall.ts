/**
 * Quay Wrecking Ball at (-517, 165), east strip x -529..-505, ground y 0.
 * One rust ball front, one crane arm, a ball and a stack rail. The mark is
 * the fall: a stack only falls while the ball swings past the painted mark
 * at the pivot. A fell on a wide swing costs 10 s and 10 heat. Six clean
 * falls bank PAY.job. Start costs PAY.petty, 150 s.
 * Perf: standing front + arm + run props are merged into one vertex-colour
 * mesh plus one glow mesh (3 materials in this file); the moving ball and
 * cable are SharedInst handles. update() returns at once past 300 m.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';

const CX = -517, CZ = 165;
const NEAR = 300;
const PIVOT_Y = 9.2, CABLE = 7.4, AMP = 0.62, SWING_W = 1.35;
const ROUND = 150, NEED = 6, N_STACKS = 12, MARK_HALF = 1.8;
const MARK_X = CX;
const _m = new THREE.Matrix4();
const _v = new THREE.Vector3();
const _q = new THREE.Quaternion();
const _e = new THREE.Euler();
const _p = new THREE.Vector3();
const _s = new THREE.Vector3();
const _col = new THREE.Color();
const _m2 = new THREE.Matrix4();
// Material budget (3): standing vertex-colour, prop glow, animated lamp.
const MERGED_MAT = mats.std({ vertexColors: true, roughness: 0.66, metalness: 0.35 });
const GLOW_MAT = mats.basic({ vertexColors: true });

function paint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.attributes.position.count;
  const arr = new Float32Array(n * 3);
  _col.setHex(hex);
  for (let i = 0; i < n; i++) { arr[i * 3] = _col.r; arr[i * 3 + 1] = _col.g; arr[i * 3 + 2] = _col.b; }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return g;
}

export class QuayWreckingBall implements System {
  static anchor = { x: CX, z: CZ, r: 60 };
  private group = new THREE.Group();
  private front = new THREE.Group();
  private run = new THREE.Group();
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private timeLeft = 0;
  private falls = 0;
  private phase = 0;
  private ballX = CX;
  private onMark = false;
  private lastRingColor = -1;
  private shown = false;
  private runShown = false;
  private lampLevel = -1;
  private ring: InstHandle | null = null;
  private stacks: InstBatch | null = null;
  private stackDone: boolean[] = [];
  private stackX: number[] = [];
  private ballH: InstHandle | null = null;
  private cableH: InstHandle | null = null;
  private lampMat: THREE.MeshStandardMaterial;
  private car: any = null;
  private blip: Blip = { x: CX, z: CZ, color: '#35e0ff', size: 10 };
  private geos: THREE.BufferGeometry[] = [];

  constructor(private game: Game) {
    (game as any).quayWreckingBall = this;
    this.group.name = 'quay-wrecking-ball';
    this.group.add(this.front);
    this.group.add(this.run);
    this.run.visible = false;
    game.gfx.scene.add(this.group);
    this.lampMat = mats.unique({ color: 0x332200, emissive: 0x35e0ff, emissiveIntensity: 1.4, roughness: 0.5 });
    props.add(this.front, 'neon', { x: CX, y: 3.5, z: CZ, rotY: Math.PI / 2, text: 'BALL', color: 0x35e0ff });
    this.buildFront();
    this.buildRunProps();
    this.ring = inst.add('ring', { x: MARK_X, y: 0.06, z: CZ, scale: 1.5, color: 0x35e0ff, owner: this.front });
    this.stacks = inst.batch('box', N_STACKS, { owner: this.run, base: new THREE.Matrix4().makeScale(1.25, 1.25, 1.25) });
    this.ballH = inst.add('sphere', { x: CX, y: PIVOT_Y - CABLE, z: CZ, scale: 0.95, color: 0x2f363d, owner: this.run });
    this.cableH = inst.add('box', { x: CX, y: PIVOT_Y - CABLE / 2, z: CZ, sx: 0.18, sy: CABLE, sz: 0.18, color: 0x2f363d, owner: this.run });
    this.resetStacks();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'quaywreck', name: 'WRECKING BALL', glyph: 'B', bg: '#2a6f7f',
        rows: () => [
          { t: 'Wrecking Ball', s: this.active ? `${this.falls}/${NEED} clean falls - ${Math.ceil(this.timeLeft)}s left` : `Fell a stack on the mark - ${PAY.petty} dollars, 6 clean falls pay ${PAY.job} dollars`, c: '#35e0ff' },
          { t: this.active ? 'Fell on the mark' : 'Start the swing', s: this.active ? (this.onMark ? 'ON THE MARK - fell now' : 'Wait for the mark') : `${ROUND}s swing`, act: () => { if (this.active) this.tryFell(); else this.start(); } },
        ],
      });
    } catch { /* phone optional */ }
  }

  private box(parts: THREE.BufferGeometry[], w: number, h: number, d: number, x: number, y: number, z: number, hex: number, ry = 0, rz = 0): void {
    const g = new THREE.BoxGeometry(w, h, d);
    if (ry) g.rotateY(ry);
    if (rz) g.rotateZ(rz);
    g.translate(x, y, z);
    parts.push(paint(g, hex));
  }

  /** Merge parts into one mesh on `parent`; disposes the source parts. */
  private mergeInto(parts: THREE.BufferGeometry[], mat: THREE.Material, parent: THREE.Group) {
    if (!parts.length) return;
    const flat = parts.map((p) => (p.index ? p.toNonIndexed() : p));
    const geo = mergeGeometries(flat, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.geos.push(geo);
    const mesh = new THREE.Mesh(geo, mat);
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    parent.add(mesh);
  }

  /** Clone a PropKit part, move it to (x, z) with rotY, and queue it for merging. Cached originals stay untouched. */
  private propPart(bucket: THREE.BufferGeometry[], kind: Parameters<typeof props.geometry>[0], color: number | undefined, x: number, z: number, rotY = 0) {
    const src = props.geometry(kind, color);
    const mtx = new THREE.Matrix4().makeRotationY(rotY).setPosition(x, 0, z);
    for (const key of ['lit', 'metal'] as const) {
      const g = src[key]; if (g) { const c = g.clone(); c.applyMatrix4(mtx); bucket.push(c); }
    }
    const glow = src.glow;
    if (glow) { const c = glow.clone(); c.applyMatrix4(mtx); this.glowParts.push(c); }
  }

  private glowParts: THREE.BufferGeometry[] = [];

  private buildFront() {
    const RUST = 0x9e3b26, DARK = 0x44484e, TEAL = 0x1f7a8c, CREAM = 0xe8e2d4, WOOD = 0x8a6a40;
    const parts: THREE.BufferGeometry[] = [];
    this.box(parts, 24, 0.25, 5.4, CX, 0.13, CZ, DARK);
    this.box(parts, 0.9, 4.6, 5.0, CX + 11.2, 2.3, CZ, RUST);
    this.box(parts, 0.5, 0.35, 5.4, CX + 11.2, 4.8, CZ, CREAM);
    this.box(parts, 0.35, 1.1, 1.4, CX + 11.45, 1.2, CZ, DARK);
    this.box(parts, 0.2, 1.0, 1.2, CX + 11.45, 3.3, CZ - 1.3, TEAL);
    this.box(parts, 0.2, 1.0, 1.2, CX + 11.45, 3.3, CZ + 1.3, TEAL);
    for (const sx of [-1, 1]) {
      this.box(parts, 1.1, PIVOT_Y, 1.1, CX + sx * 10, PIVOT_Y / 2, CZ, RUST);
      this.box(parts, 2.4, 0.4, 2.2, CX + sx * 10, 0.2, CZ, DARK);
    }
    this.box(parts, 21.2, 1.0, 1.0, CX, PIVOT_Y - 0.5, CZ, RUST);
    this.box(parts, 0.7, 0.7, 0.7, CX, PIVOT_Y + 0.35, CZ, DARK);
    this.box(parts, 13.5, 0.6, 0.6, CX - 3.2, PIVOT_Y - 1.7, CZ, WOOD, 0, 0.62);
    this.box(parts, 0.6, 0.6, 0.6, CX - 9.2, PIVOT_Y - 3.9, CZ, WOOD);
    this.box(parts, 0.6, 0.6, 0.6, CX + 6.8, PIVOT_Y - 1.0, CZ, WOOD);
    for (const sz of [-1, 1]) this.box(parts, 17, 0.35, 0.35, CX, 0.18, CZ + sz * 1.1, DARK);
    for (let x = CX - 7.5; x <= CX + 7.6; x += 2.5) this.box(parts, 2.2, 0.12, 2.6, x, 0.06, CZ, WOOD);
    this.box(parts, 24, 4.6, 1.1, CX, 2.3, CZ - 8.6, TEAL);
    for (let i = 0; i < 13; i++) this.box(parts, 0.32, 4.2, 0.22, CX - 10.8 + i * 1.8, 2.3, CZ - 7.95, DARK);
    this.box(parts, 24.4, 0.32, 1.4, CX, 4.75, CZ - 8.6, CREAM);
    this.mergeInto(parts, MERGED_MAT, this.front);
    const lampGeo = new THREE.SphereGeometry(0.34, 12, 8).toNonIndexed();
    this.geos.push(lampGeo);
    const lamp = new THREE.Mesh(lampGeo, this.lampMat);
    lamp.position.set(CX + 11.6, 4.2, CZ);
    lamp.castShadow = false;
    this.front.add(lamp);
  }

  private buildRunProps() {
    const parts: THREE.BufferGeometry[] = [];
    this.propPart(parts, 'lamp', undefined, CX - 10, CZ - 10.5);
    this.propPart(parts, 'floodlight', 0xffb02e, CX + 10, CZ - 10.5, Math.PI);
    this.propPart(parts, 'crates', undefined, CX + 5, CZ + 10.5, -0.2);
    this.propPart(parts, 'cones', undefined, CX - 5, CZ + 10.5, 0.1);
    this.propPart(parts, 'barrier', undefined, CX, CZ + 10.5, 0);
    this.mergeInto(parts, MERGED_MAT, this.run);
    const glow = this.glowParts; this.glowParts = [];
    this.mergeInto(glow, GLOW_MAT, this.run);
  }

  private placeBall(ang: number) {
    _q.setFromEuler(_e.set(0, 0, ang));
    _m.compose(_p.set(CX, PIVOT_Y, CZ), _q, _s.set(0.18, CABLE, 0.18));
    _m.multiply(_m2.makeTranslation(0, -CABLE / 2, 0));
    this.cableH?.setMatrix(_m);
    this.ballH?.set(CX + CABLE * Math.sin(ang), PIVOT_Y - CABLE * Math.cos(ang), CZ, 0.95);
  }

  private resetStacks() {
    this.stackDone = [];
    this.stackX = [];
    if (!this.stacks) return;
    for (let i = 0; i < N_STACKS; i++) {
      const x = CX - 7.5 + i * 1.5;
      this.stackX.push(x);
      _m.makeTranslation(x, 0.62, CZ);
      this.stacks.setMatrixAt(i, _m);
      this.stacks.handles[i]?.setVisible(true);
      this.stackDone.push(false);
    }
    this.stacks.instanceMatrix.needsUpdate = true;
  }

  busy(): boolean { return this.active; }

  private spawnCar() {
    if (this.car) return;
    try {
      this.car = this.game.spawnVehicle('sedan', new THREE.Vector3(CX + 11, 0.9, CZ + 11.5), Math.PI / 2, 0xb0532a);
      if (this.car) this.car.input.handbrake = true;
    } catch { this.car = null; }
  }

  private removeCar() {
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) {
      try { this.game.removeVehicle(this.car); } catch { /* already gone */ }
    }
    this.car = null;
  }

  start() {
    if (this.disposed || this.active || this.game.dead) return;
    if (!charge(this.game, PAY.petty, 'quay wrecking ball')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars to play`);
      return;
    }
    this.active = true;
    this.spawnCar();
    this.timeLeft = ROUND;
    this.falls = 0;
    this.phase = 0;
    this.placeBall(0);
    this.resetStacks();
    this.game.bus.emit('mission', { kind: 'start', id: 'quay-wrecking-ball', text: 'Wrecking Ball - fell a stack only on the mark' });
    this.game.hud.toast('WRECKING BALL', 'Fell a stack only while the ball passes the MARK');
    (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/impactMetal_light_003.ogg', { volume: 0.5, position: _v.set(CX, 1, CZ) });
  }

  stop() { if (this.active) this.end(false, 'Round called off'); }

  private end(won: boolean, why: string) {
    if (!this.active) return;
    this.active = false;
    this.removeCar();
    this.resetStacks();
    this.setHud('');
    if (won) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'wrecking ball - 6 clean mark falls' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'quay-wrecking-ball' });
      this.game.hud.toast('WRECKING BALL BANKED', `+${PAY.job} dollars - 6 clean falls`);
    } else if (this.falls > 0) {
      this.game.bus.emit('mission', { kind: 'fail', id: 'quay-wrecking-ball' });
      this.game.hud.toast('WRECKING BALL OVER', `${this.falls}/${NEED} clean falls - ${why} - petty paid as you fell`);
    } else {
      this.game.hud.toast('WRECKING BALL OVER', why);
    }
  }

  private tryFell() {
    if (!this.active || this.disposed) return;
    if (this.onMark) {
      let best = -1, bestD = 1e9;
      for (let i = 0; i < N_STACKS; i++) {
        if (this.stackDone[i]) continue;
        const d = Math.abs(this.stackX[i] - this.ballX);
        if (d < bestD) { bestD = d; best = i; }
      }
      if (best < 0) { this.end(false, 'stacks clear'); return; }
      this.stackDone[best] = true;
      this.stacks?.handles[best]?.setVisible(false);
      this.falls++;
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'wrecking ball mark fell' });
      this.game.hud.toast('FELL ON THE MARK!', `${this.falls}/${NEED} - +${PAY.petty} dollars`);
      (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/impactWood_heavy_001.ogg', { volume: 0.8, position: _v.set(this.ballX, 1, CZ) });
      if (this.falls >= NEED) this.end(true, '');
    } else {
      this.timeLeft = Math.max(0, this.timeLeft - 10);
      this.game.wanted.addHeat(10);
      this.game.hud.toast('WIDE SWING!', 'Off the mark - 10 seconds lost, +10 heat');
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5, position: _v.set(this.ballX, 1, CZ) });
      if (this.timeLeft <= 0) this.end(false, 'time up');
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private setRunVisible(v: boolean) {
    if (this.runShown === v) return;
    this.runShown = v; this.run.visible = v;
  }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    if ((cam.x - CX) ** 2 + (cam.z - CZ) ** 2 >= NEAR * NEAR) return;
    if (!this.shown) { this.shown = true; this.group.visible = true; }
    this.setRunVisible(this.active);
    const d = Math.min(dt, 0.05);
    if (this.active) {
      this.phase += d * SWING_W;
      const ang = AMP * Math.sin(this.phase);
      this.placeBall(ang);
      this.ballX = CX + CABLE * Math.sin(ang);
      this.onMark = Math.abs(this.ballX - MARK_X) <= MARK_HALF;
      const level = this.onMark ? 2.2 + Math.sin(this.game.time * 10) * 0.7 : 1.1 + Math.sin(this.game.time * 3) * 0.45;
      if (Math.abs(level - this.lampLevel) > 0.01) { this.lampLevel = level; this.lampMat.emissiveIntensity = level; }
      const ringColor = this.onMark ? 0xffd23f : 0x35e0ff;
      if (this.ring && ringColor !== this.lastRingColor) { this.lastRingColor = ringColor; this.ring.setColor(ringColor); }
    } else if (this.lastRingColor !== 0x35e0ff) {
      this.lastRingColor = 0x35e0ff;
      this.ring?.setColor(0x35e0ff);
    }
    const p = this.game.player.position;
    const nearPlayer = (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 225;
    if (!this.active) {
      if (!this.game.dead && !this.game.player.vehicle && nearPlayer) {
        (this.game as any).interact?.offer({
          id: 'quay-wrecking-start', x: CX, y: 1, z: CZ, r: 8, priority: 3,
          label: `Wrecking Ball - ${PAY.petty} dollars to play, 6 clean mark falls pay ${PAY.job} dollars`,
          act: () => this.start(),
        });
        this.setHud(`WRECKING BALL - ${PAY.petty} dollars to play - fell a stack on the mark`);
      } else this.setHud('');
      return;
    }
    this.game.frameBlips.push(this.blip);
    this.timeLeft -= d;
    if (this.timeLeft <= 0) { this.end(false, 'time up'); return; }
    if (!this.game.dead && !this.game.player.vehicle && nearPlayer) {
      (this.game as any).interact?.offer({
        id: 'quay-wrecking-fell', x: CX, y: 1, z: CZ, r: 12, priority: 5,
        label: this.onMark ? `Fell a stack - ON THE MARK! +${PAY.petty} dollars (${this.falls}/${NEED})` : `Fell a stack - wide swing: -10s, +10 heat (${this.falls}/${NEED})`,
        act: () => this.tryFell(),
      });
    }
    this.setHud(`WRECKING BALL ${this.falls}/${NEED} - ${Math.ceil(this.timeLeft)}s left - ${this.onMark ? 'ON THE MARK - FELL NOW' : 'wait for the mark'}`);
  }

  debug() {
    return {
      active: this.active, visible: this.group.visible,
      timeLeft: Math.max(0, Math.ceil(this.timeLeft)), falls: this.falls,
      onMark: this.onMark, ballX: Math.round(this.ballX * 10) / 10,
    };
  }

  dispose() {
    this.disposed = true; this.active = false;
    this.ring?.remove(); this.ring = null;
    this.ballH?.remove(); this.ballH = null;
    this.cableH?.remove(); this.cableH = null;
    this.stacks?.dispose(); this.stacks = null;
    for (const g of this.geos) g.dispose();
    this.geos.length = 0;
    this.glowParts.length = 0;
    this.lampMat.dispose();
    this.removeCar();
    this.game.gfx.scene.remove(this.group);
    this.hud?.remove();
    delete (this.game as any).quayWreckingBall;
  }
}

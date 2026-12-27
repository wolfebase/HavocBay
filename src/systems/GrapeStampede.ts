// clearing: 60
/**
 * S2512 Grape Stampede - trample, juice, stampede the press.
 * A chain you start by foot: stepping into a grape row crushes it and
 * sends a burst downhill that crushes the next row, so one stomp can
 * flood the press if you aim the burst downhill. Rows run diagonally
 * down the slope toward four press rings at the foot. Stomping from
 * the downhill side banks a ring (PAY.petty); 4 rings pays PAY.job and
 * a chain of 4 rows from one stomp pays PAY.score. Stomping from the
 * uphill (north) side costs PAY.petty and breaks the chain.
 * Entry PAY.petty, 4 minutes, open 09:00-17:00. Perf: 5 inst rows,
 * 4 inst rings, 1 merged vine/press build, skip when camera > 300 m.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from '../systems/Bank';
import { charge, takeUpTo } from '../core/Wallet';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = 1162, CZ = 438;
const NEAR = 300;
const DURATION = 240;
const OPEN_H = 9, CLOSE_H = 17;
const CHAIN_DELAY = 0.45; // burst travel time between rows
const CHAIN_REACH = 16;
const ROW_COLOR = 0x5a8f3c, ROW_CRUSHED = 0x6e2a7a;
const RING_COLOR = 0xffd23f, RING_HIT = 0x3cdc5a, RING_FLASH_T = 1.2;
const STALL: readonly [number, number] = [CX - 6, CZ + 9];

// Rows run diagonally downhill (+z): first row is up-slope, last is low.
const ROWS: readonly (readonly [number, number])[] = [
  [CX - 24, CZ - 16], [CX - 12, CZ - 9], [CX, CZ - 2], [CX + 12, CZ + 5], [CX + 24, CZ + 12],
];
const RINGS: readonly (readonly [number, number])[] = [
  [CX - 18, CZ + 18], [CX - 6, CZ + 18], [CX + 6, CZ + 18], [CX + 18, CZ + 18],
];

const _m = new THREE.Matrix4();
const _c = new THREE.Color();
const _q = new THREE.Quaternion();
const _p = new THREE.Vector3();
const _s = new THREE.Vector3();
const _up = new THREE.Vector3(0, 1, 0);
const _pos = new THREE.Vector3();

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count, c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  return g.setAttribute('color', new THREE.BufferAttribute(a, 3));
}
const flat = (g: THREE.BufferGeometry) => { const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n; };
function part(geo: THREE.BufferGeometry, hex: number, x: number, y: number, z: number, ry = 0) {
  const g = flat(geo);
  if (ry) g.rotateY(ry);
  g.translate(x, y, z);
  return tint(g, hex);
}

interface RowState { crushed: boolean; pending: number; inside: boolean; }
interface Juice { life: number; x: number; y: number; z: number; }

export class GrapeStampede implements System {
  static anchor = { x: CX, z: CZ, r: 90 };

  private group = new THREE.Group();
  private rows!: InstBatch;
  private rings!: InstBatch;
  private juice!: InstBatch;
  private burstRings: InstHandle[] = [];
  private stallRing!: InstHandle;
  private buildGeo: THREE.BufferGeometry | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#c44fd8', size: 8 };
  private disposed = false;
  private baseY = 8.7;
  private keeper: CharacterModel | null = null;

  private running = false;
  private timeLeft = DURATION;
  private state: RowState[] = ROWS.map(() => ({ crushed: false, pending: -1, inside: false }));
  private juicePool: Juice[] = [];
  private burstT: number[] = ROWS.map(() => 0); // >0 while a burst ring expands
  private flashUntil: number[] = [0, 0, 0, 0];
  private ringsFilled = 0;
  private chain = 0; // rows crushed from the current stomp
  private bestChain = 0;
  private chainScored = false;
  private crushedCount = 0;

  constructor(private game: Game) {
    (game as any).grapeStampede = this;
    this.group.name = 'grape-stampede';
    try { const y = game.city?.heightAt(CX, CZ); if (typeof y === 'number' && Number.isFinite(y)) this.baseY = y; } catch { /* fallback */ }
    game.gfx.scene.add(this.group);
    this.build();
    this.rows = inst.batch('box', ROWS.length, { owner: this.group, color: ROW_COLOR });
    for (let i = 0; i < ROWS.length; i++) this.setRowVisual(i, false);
    this.rings = inst.batch('ring', RINGS.length, {
      owner: this.group, base: new THREE.Matrix4().makeScale(2.2, 1, 2.2), color: RING_COLOR,
    });
    for (let i = 0; i < RINGS.length; i++) {
      _m.makeTranslation(RINGS[i][0], this.yAt(RINGS[i][0], RINGS[i][1]) + 0.15, RINGS[i][1]);
      this.rings.setMatrixAt(i, _m);
    }
    this.juice = inst.batch('sphere', 20, { owner: this.group, color: 0xa83fd0 });
    for (let i = 0; i < 20; i++) {
      this.juicePool.push({ life: 0, x: 0, y: -10, z: 0 });
      _m.makeTranslation(0, -10, 0); this.juice.setMatrixAt(i, _m);
    }
    for (let i = 0; i < ROWS.length; i++) {
      this.burstRings.push(inst.add('ring', {
        x: ROWS[i][0], y: this.yAt(ROWS[i][0], ROWS[i][1]) + 0.2, z: ROWS[i][1],
        scale: 2, color: 0xc44fd8, owner: this.group, visible: false,
      }));
    }
    this.stallRing = inst.add('ring', { x: STALL[0], y: this.baseY + 0.15, z: STALL[1], scale: 3, color: 0xc44fd8, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(false); });
    const phone = (game as any).phone;
    if (phone && typeof phone.registerApp === 'function') phone.registerApp({
      key: 'grapes', name: 'GRAPES', glyph: 'G', bg: '#6e2a7a',
      rows: () => [
        { t: 'Grape Stampede', s: this.running ? `Press ${this.ringsFilled}/4 - ${Math.ceil(this.timeLeft)}s left` : `Open ${OPEN_H}:00-${CLOSE_H}:00 - entry ${PAY.petty} dollars`, c: '#c44fd8' },
        { t: 'Start a stomp', s: this.running ? 'Run live' : `4 press rings pay ${PAY.job} dollars`, act: () => this.start() },
      ],
    });
  }

  private yAt(x: number, z: number): number {
    try { const y = this.game.city?.heightAt(x, z); if (typeof y === 'number' && Number.isFinite(y)) return y; } catch { /* flat */ }
    return this.baseY;
  }

  private setRowVisual(i: number, crushed: boolean) {
    const [x, z] = ROWS[i], y = this.yAt(x, z);
    _q.setFromAxisAngle(_up, -0.5);
    _m.compose(_p.set(x, y + (crushed ? 0.25 : 0.55), z), _q, _s.set(10, crushed ? 0.5 : 1.1, 2.4));
    this.rows.setMatrixAt(i, _m);
    this.rows.setColorAt(i, _c.setHex(crushed ? ROW_CRUSHED : ROW_COLOR));
  }

  private build() {
    // Vine posts, beams and grape clusters along each row, plus stone press
    // troughs and a barrel cluster at the foot - one merged mesh.
    const parts: THREE.BufferGeometry[] = [];
    for (let i = 0; i < ROWS.length; i++) {
      const [x, z] = ROWS[i], y = this.yAt(x, z);
      for (const off of [-4.6, 0, 4.6]) {
        const px = x + Math.cos(-0.5) * off, pz = z - Math.sin(-0.5) * off;
        parts.push(part(new THREE.CylinderGeometry(0.14, 0.18, 2.4, 6), 0x6b4a2a, px, y + 1.2, pz));
      }
      parts.push(part(new THREE.CylinderGeometry(0.09, 0.09, 9.6, 6), 0x4a7a34, x, y + 2.3, z, 0));
      for (let k = 0; k < 5; k++) {
        const gx = x - 3.6 + k * 1.8, gz = z - 0.8 + k * 0.4;
        parts.push(part(new THREE.SphereGeometry(0.42, 8, 6), k % 2 ? 0x7a2a8a : 0x9a3fb0, gx, y + 0.85, gz));
        parts.push(part(new THREE.SphereGeometry(0.3, 8, 6), 0x5a8f3c, gx + 0.5, y + 1.5, gz + 0.4));
      }
    }
    for (let i = 0; i < RINGS.length; i++) {
      const [x, z] = RINGS[i], y = this.yAt(x, z);
      parts.push(part(new THREE.BoxGeometry(4.6, 0.7, 3.2), 0x9aa1a8, x, y + 0.35, z));
      parts.push(part(new THREE.BoxGeometry(4.9, 0.4, 3.5), 0x6b7680, x, y + 0.2, z));
      parts.push(part(new THREE.BoxGeometry(3.4, 0.25, 2.2), 0x8a5a9a, x, y + 0.82, z));
      parts.push(part(new THREE.CylinderGeometry(0.45, 0.55, 1.1, 10), 0x8a5a3a, x + 3.4, y + 0.55, z + 2.2));
      parts.push(part(new THREE.CylinderGeometry(0.45, 0.55, 1.1, 10), 0x7a4a2a, x - 3.4, y + 0.55, z + 2.2));
    }
    // A low press frame at the foot of the slope.
    parts.push(part(new THREE.BoxGeometry(0.4, 3.2, 0.4), 0x39424a, CX - 22, this.baseY + 1.6, CZ + 22));
    parts.push(part(new THREE.BoxGeometry(0.4, 3.2, 0.4), 0x39424a, CX + 22, this.baseY + 1.6, CZ + 22));
    parts.push(part(new THREE.BoxGeometry(45, 0.4, 0.5), 0x6b7680, CX, this.baseY + 3.2, CZ + 22));
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      this.buildGeo = geo;
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.9 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    props.add(this.group, 'stall', { x: STALL[0], z: STALL[1], rotY: Math.PI / 4, text: 'GRAPE STOMP', color: 0x7a2a8a });
    props.add(this.group, 'lamp', { x: STALL[0] + 4, z: STALL[1] + 2, color: 0xffd98a });
    props.add(this.group, 'floodlight', { x: CX + 6, z: CZ + 22, rotY: Math.PI, color: 0xc44fd8 });
    props.add(this.group, 'gantry', { x: CX, z: CZ + 26, text: 'GRAPE STAMPEDE', color: 0xc44fd8 });
    props.add(this.group, 'crates', { x: STALL[0] - 4.5, z: STALL[1] - 2, rotY: -0.3, color: 0x9a3fb0 });
    props.add(this.group, 'barrels', { x: STALL[0] + 5, z: STALL[1] - 3, rotY: 0.2, color: 0x8a5a3a });
    props.add(this.group, 'bench', { x: STALL[0] - 3, z: STALL[1] + 3, rotY: 0.4, color: 0x8a5a3a });
    try {
      this.keeper = new CharacterModel(MODELS.man);
      this.keeper.applyLook(randomLook('worker', false, () => 0.53));
      this.keeper.object.position.set(STALL[0] - 1.6, this.yAt(STALL[0] - 1.6, STALL[1] - 1), STALL[1] - 1);
      this.keeper.object.rotation.y = Math.PI * 0.75;
      this.keeper.whenReady.then(() => this.keeper?.play('idle', 0)).catch(() => {});
      this.group.add(this.keeper.object);
    } catch { this.keeper = null; }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private open(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= OPEN_H && h < CLOSE_H;
  }

  private resetField() {
    for (let i = 0; i < ROWS.length; i++) {
      this.state[i] = { crushed: false, pending: -1, inside: false };
      this.burstT[i] = 0;
      this.burstRings[i]?.setVisible(false);
      this.setRowVisual(i, false);
    }
    for (let i = 0; i < RINGS.length; i++) {
      this.flashUntil[i] = 0;
      this.rings.setColorAt(i, _c.setHex(RING_COLOR));
    }
    for (let i = 0; i < this.juicePool.length; i++) {
      this.juicePool[i].life = 0;
      _m.makeTranslation(0, -10, 0); this.juice.setMatrixAt(i, _m);
    }
    this.ringsFilled = 0; this.chain = 0; this.bestChain = 0; this.chainScored = false; this.crushedCount = 0;
  }

  start() {
    if (this.running) return;
    if (!this.open()) { this.game.hud.toast('GRAPE STOMP CLOSED', `Opens ${OPEN_H}:00 - ${CLOSE_H}:00`); return; }
    if (!charge(this.game, PAY.petty, 'grape stampede entry')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars needed`);
      return;
    }
    this.running = true;
    this.timeLeft = DURATION;
    this.resetField();
    this.game.bus.emit('mission', { kind: 'start', id: 'grape-stampede', text: 'Stomp a grape row, ride the burst downhill into the press' });
    this.game.hud.toast('GRAPE STOMPEDE', 'Walk into a row from the downhill side - the burst crushes the next');
  }

  stop(ok: boolean) {
    if (!this.running) return;
    this.running = false;
    this.setHud('');
    if (ok) {
      this.game.bus.emit('mission', { kind: 'pass', id: 'grape-stampede' });
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'grape stampede: all 4 press rings' });
      this.game.hud.toast('PRESS FLOODED!', `+${PAY.job} dollars - all 4 rings`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'grape-stampede' });
    }
    this.resetField();
  }

  private splash(i: number) {
    const [x, z] = ROWS[i], y = this.yAt(x, z);
    let placed = 0;
    for (let j = 0; j < this.juicePool.length && placed < 5; j++) {
      const p = this.juicePool[j];
      if (p.life > 0) continue;
      p.life = 0.7;
      p.x = x - 3 + placed * 1.5; p.y = y + 0.9; p.z = z - 0.6 + placed * 0.3;
      _m.makeScale(0.35, 0.35, 0.35);
      _m.setPosition(p.x, p.y, p.z);
      this.juice.setMatrixAt(j, _m);
      placed++;
    }
    _pos.set(x, y + 1, z);
    (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/impactBell_heavy_000.ogg', { volume: 0.45, position: _pos });
  }

  private crush(i: number, byChain: boolean, uphill: boolean) {
    const s = this.state[i];
    if (!s || s.crushed) return;
    s.crushed = true; s.pending = -1;
    this.crushedCount++;
    this.setRowVisual(i, true);
    this.burstT[i] = 0.55;
    this.burstRings[i]?.setVisible(true);
    this.splash(i);
    if (uphill && !byChain) {
      const lost = takeUpTo(this.game, PAY.petty, 'grape uphill crush');
      this.game.hud.toast('UPHILL CRUSH', lost > 0 ? `-${lost} dollars - stomp from downhill` : 'Stomp from the downhill side');
      return;
    }
    if (byChain) {
      this.chain++;
      this.bestChain = Math.max(this.bestChain, this.chain);
      if (this.chain >= 4 && !this.chainScored) {
        this.chainScored = true;
        this.game.bus.emit('cash', { amount: PAY.score, reason: 'grape stampede: chain of 4' });
        this.game.hud.toast(`CHAIN x${this.chain}!`, `+${PAY.score} dollars - one stomp, four rows`);
      }
    }
    if (this.ringsFilled < RINGS.length) {
      const r = this.ringsFilled++;
      this.flashUntil[r] = this.game.time + RING_FLASH_T;
      this.rings.setColorAt(r, _c.setHex(RING_HIT));
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'grape row into press ring' });
      this.game.hud.toast(`PRESS RING ${this.ringsFilled}/4`, `+${PAY.petty} dollars${byChain ? ' - chain burst!' : ''}`);
    }
    // Burst runs downhill only: schedule the next row if it is in reach.
    const next = i + 1;
    if (next < ROWS.length && !this.state[next].crushed && this.state[next].pending < 0) {
      const dx = ROWS[next][0] - ROWS[i][0], dz = ROWS[next][1] - ROWS[i][1];
      if (dx * dx + dz * dz < CHAIN_REACH * CHAIN_REACH) this.state[next].pending = CHAIN_DELAY;
    }
    if (this.ringsFilled >= RINGS.length) this.stop(true);
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    if (dx * dx + dz * dz > NEAR * NEAR) {
      this.group.visible = false; this.setHud(''); return;
    }
    this.group.visible = true;
    const d = Math.min(dt, 0.05);
    if (this.keeper && dx * dx + dz * dz < 120 * 120) this.keeper.update(d);
    this.stallRing.set(CX - 6, this.baseY + 0.15, CZ + 9, 3 + Math.sin(this.game.time * 2) * 0.3);
    this.stallRing.setColor(this.open() ? 0xc44fd8 : 0x666666);
    for (let i = 0; i < ROWS.length; i++) {
      if (this.burstT[i] > 0) {
        this.burstT[i] -= d;
        const k = 1 - Math.max(0, this.burstT[i]) / 0.55;
        const [x, z] = ROWS[i];
        this.burstRings[i].set(x, this.yAt(x, z) + 0.2, z, 2 + k * 4);
        if (this.burstT[i] <= 0) this.burstRings[i].setVisible(false);
      }
      if (this.flashUntil[i] > 0 && this.game.time > this.flashUntil[i]) {
        this.flashUntil[i] = 0;
        this.rings.setColorAt(i, _c.setHex(RING_COLOR));
      }
    }
    for (let j = 0; j < this.juicePool.length; j++) {
      const p = this.juicePool[j];
      if (p.life <= 0) continue;
      p.life -= d;
      if (p.life <= 0) { _m.makeTranslation(0, -10, 0); this.juice.setMatrixAt(j, _m); continue; }
      const k = p.life / 0.7;
      _m.makeScale(0.15 + k * 0.25, 0.15 + k * 0.25, 0.15 + k * 0.25);
      _m.setPosition(p.x, p.y + (1 - k) * 0.5, p.z);
      this.juice.setMatrixAt(j, _m);
    }

    const p = this.game.player?.position;
    if (!p || this.game.dead) { if (!this.running) this.setHud(''); return; }
    if (!this.running) {
      if (this.open() && !this.game.player.vehicle) {
        const sx = p.x - STALL[0], sz = p.z - STALL[1];
        if (sx * sx + sz * sz < 36) {
          (this.game as any).interact?.offer({
            id: 'grape-start', x: STALL[0], y: this.yAt(STALL[0], STALL[1]) + 1, z: STALL[1], r: 6, priority: 3,
            label: `Grape stampede - ${PAY.petty} dollars entry`,
            act: () => this.start(),
          });
        }
      }
      this.setHud('');
      if (this.open()) this.game.frameBlips.push(this.blip);
      return;
    }
    this.game.frameBlips.push(this.blip);
    this.timeLeft -= d;
    if (this.timeLeft <= 0) { this.stop(false); return; }
    // Pending burst crushes fire downhill.
    for (let i = 0; i < ROWS.length; i++) {
      if (this.state[i].pending >= 0) {
        this.state[i].pending -= d;
        if (this.state[i].pending < 0) this.crush(i, true, false);
      }
      if (!this.running) return;
    }
    // Stepping into a fresh row stomps it. Coming from the north (uphill)
    // side costs money and breaks the chain; downhill stomps start one.
    if (!this.game.player.vehicle) {
      for (let i = 0; i < ROWS.length; i++) {
        const s = this.state[i];
        const inRow = Math.abs(p.x - ROWS[i][0]) < 5.2 && Math.abs(p.z - ROWS[i][1]) < 1.7;
        if (inRow && !s.inside && !s.crushed && s.pending < 0) {
          this.chain = 1; this.chainScored = false;
          this.crush(i, false, p.z < ROWS[i][1] - 1);
          if (!this.running) return;
        }
        s.inside = inRow;
      }
    }
    const secs = Math.max(0, Math.ceil(this.timeLeft));
    this.setHud(`GRAPES ${this.ringsFilled}/4 rings  ${Math.floor(secs / 60)}:${secs % 60 < 10 ? '0' : ''}${secs % 60} left  chain ${this.bestChain}  crushed ${this.crushedCount}`);
  }

  busy(): boolean { return this.running; }

  debug() {
    return {
      active: this.running,
      visible: this.group.visible,
      ringsFilled: this.ringsFilled,
      crushed: this.crushedCount,
      chain: this.chain,
      bestChain: this.bestChain,
      timeLeft: Math.round(this.timeLeft),
      open: this.open(),
    };
  }

  dispose() {
    this.disposed = true;
    this.running = false;
    this.game.gfx.scene.remove(this.group);
    this.buildGeo?.dispose();
    this.rows.dispose();
    this.rings.dispose();
    this.juice.dispose();
    for (const h of this.burstRings) h.remove();
    this.stallRing.remove();
    this.hud?.remove();
    delete (this.game as any).grapeStampede;
  }
}

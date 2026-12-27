/**
 * S2147 - Dam Gate Diver Pro. The gate picks the drop, not the diver.
 * The gate flushes on its own clock (hands-free): 11 s closed, then a 6-7 s
 * flush. A drop on the current rides the chute through the next ring; a drop
 * on a closed gate falls in slack water, misses the ring and drowns it.
 * Thread 4 drops in 5 minutes for PAY.gig. A slack drop or a gate miss
 * costs 10 s. On foot on the north dam crest at (370, -960), ground from
 * city.heightAt, pool in the reservoir at city.waterLevel.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';

const CX = 370, CZ = -960;
const STALL_X = 382, STALL_Z = -960;
const LIP_X = 370, LIP_Z = -962;
const POOL_X = 350, POOL_Z = -1005;
const OPEN = 10, CLOSE = 18;
const ROUND_T = 300, NEED = 4, PENALTY = 10, NEAR = 300;
const CYCLE = 18, CLOSED_S = 11;
const WATER_FALLBACK = 28;

const _m = new THREE.Matrix4();
const _c = new THREE.Color();

interface RingDef { x: number; y: number; z: number; }

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count;
  const c = new THREE.Color(hex);
  const a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
function part(g: THREE.BufferGeometry, x: number, y: number, z: number, hex: number): THREE.BufferGeometry {
  const n = g.toNonIndexed();
  n.deleteAttribute('uv');
  n.translate(x, y, z);
  return tint(n, hex);
}

export class DamGateDrop implements System {
  static anchor = { x: CX, z: CZ, r: 150 };
  private group = new THREE.Group();
  private diver = new THREE.Group();
  private rings!: InstBatch;
  private gateSlats!: InstBatch;
  private arrows!: InstBatch;
  private startRing: InstHandle | null = null;
  private splashH: InstHandle | null = null;
  private blip: Blip = { x: STALL_X, z: STALL_Z, color: '#35e0ff', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private gy = 104;
  private waterY = WATER_FALLBACK;
  private ringDefs: RingDef[] = [];

  private running = false;
  private phase: 'ready' | 'falling' | 'splash' = 'ready';
  private drops = 0;
  private targetRing = 0;
  private left = 0;
  private px = LIP_X; private py = 0; private pz = LIP_Z;
  private vy = 0; private vx = 0; private vz = 0;
  private prevY = 0;
  private dropFlushing = false;
  private crossed = false;
  private crossedOk = false;
  private splashT = 0;
  private drownT = 0;
  private gateOpen = 0;
  private acc = 0;
  private wasFlushing = false;
  private best = 0;

  constructor(private game: Game) {
    (game as any).damGateDrop = this;
    this.gy = this.groundAt(CX, CZ);
    this.waterY = this.waterAt(POOL_X, POOL_Z) ?? WATER_FALLBACK;
    this.py = this.gy;
    this.ringDefs = [
      { x: 366, y: this.gy - 16, z: -975 },
      { x: 362, y: this.gy - 32, z: -985 },
      { x: 358, y: this.gy - 48, z: -995 },
      { x: 354, y: this.gy - 64, z: -1005 },
    ];
    this.group.name = 'dam-gate-drop';
    this.group.userData.hero = true;
    game.gfx.scene.add(this.group);
    this.build();
    this.buildDiver();
    this.resetDiver();
    try { this.best = Number(JSON.parse(localStorage.getItem('havocbay-dam-gate-drop') ?? '{}').best) || 0; } catch { /* first run */ }
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#7fe8ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    try { game.hud.region('bc').appendChild(this.hud); } catch { /* hud not ready */ }
    const phone = (game as any).phone;
    if (phone && typeof phone.registerApp === 'function') phone.registerApp({
      key: 'damdrop', name: 'DAM DROP', glyph: 'D', bg: '#0e5f7a',
      rows: () => [
        { t: 'Dam Gate Diver Pro', s: this.running ? `${this.drops}/${NEED} drops - ${Math.ceil(this.left)}s left` : this.open() ? `Open ${OPEN}:00-${CLOSE}:00 - ${NEED} drops pays ${PAY.gig} dollars` : `Closed - opens ${OPEN}:00` },
        { t: 'Wait for the flush', s: 'Drop only while the gate is flushing', act: () => this.start() },
      ],
    });
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
  }

  private groundAt(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* streamed out */ }
    return 104;
  }
  private waterAt(x: number, z: number): number | null {
    try { const y = this.game.city.waterLevel(x, z); if (typeof y === 'number' && Number.isFinite(y)) return y; } catch { /* streamed out */ }
    return null;
  }
  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= OPEN && h < CLOSE; }
  busy(): boolean { return this.running; }

  private flushLen(): number {
    const w = (this.game as any).weather;
    const rain = typeof w?.cur?.rain === 'number' ? w.cur.rain : w?.raining ? 1 : 0;
    return rain > 0.4 ? 7 : 6;
  }
  private flushing(): boolean {
    const t = ((this.game.time % CYCLE) + CYCLE) % CYCLE;
    return t >= CLOSED_S && t < CLOSED_S + this.flushLen();
  }
  private flushIn(): number {
    const t = ((this.game.time % CYCLE) + CYCLE) % CYCLE;
    if (this.flushing()) return Math.ceil(CLOSED_S + this.flushLen() - t);
    return Math.ceil(CLOSED_S - t);
  }
  private windX(): number {
    const w = (this.game as any).weather;
    return typeof w?.wind?.x === 'number' ? w.wind.x : 0;
  }

  private build() {
    const gy = this.gy;
    props.add(this.group, 'stall', { x: STALL_X, y: gy, z: STALL_Z, rotY: -Math.PI / 2, text: 'DAM DROP', color: 0x35e0ff });
    props.add(this.group, 'lamp', { x: 378, y: gy, z: -952 });
    props.add(this.group, 'neon', { x: STALL_X, y: gy + 4.4, z: -954, text: 'DROP', color: 0x35e0ff });
    props.add(this.group, 'crates', { x: 386, y: gy, z: -966, rotY: 0.3 });
    props.add(this.group, 'barrels', { x: 376, y: gy, z: -966, rotY: -0.2, color: 0x35e0ff });
    props.add(this.group, 'barrier', { x: 364, y: gy, z: -956, rotY: 0.2, color: 0xff9a2e });

    const parts: THREE.BufferGeometry[] = [];
    parts.push(part(new THREE.BoxGeometry(16, 0.7, 12), CX, gy + 0.35, CZ, 0x9aa0a8)); // crest deck
    parts.push(part(new THREE.BoxGeometry(16, 1.1, 0.5), CX, gy + 0.9, -954.2, 0x7d838c)); // parapet
    parts.push(part(new THREE.BoxGeometry(16, 1.1, 0.5), CX, gy + 0.9, -965.8, 0x7d838c));
    for (const lx of [-7.5, 7.5]) parts.push(part(new THREE.BoxGeometry(0.6, 3.2, 0.6), CX + lx, gy + 1.9, LIP_Z, 0x6d7278));
    parts.push(part(new THREE.BoxGeometry(15.6, 0.35, 0.5), CX, gy + 3.6, LIP_Z, 0x2a6fd8)); // gate beam
    for (let i = 0; i < 3; i++) { // chute walls stepping down the slope
      const z = -970 - i * 6, y = gy - 3 - i * 9;
      parts.push(part(new THREE.BoxGeometry(0.7, 2.2, 6.4), LIP_X - 4.4, y, z, 0x6d7278));
      parts.push(part(new THREE.BoxGeometry(0.7, 2.2, 6.4), LIP_X + 4.4, y, z, 0x6d7278));
    }
    parts.push(part(new THREE.CylinderGeometry(7, 7.6, 0.6, 20), POOL_X, this.waterY - 0.3, POOL_Z, 0x2f6f8a)); // pool lip
    const merged = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (merged) {
      const mesh = new THREE.Mesh(merged, mats.std({ vertexColors: true, roughness: 0.85 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    this.rings = inst.batch('hoopEmber', NEED, { owner: this.group, base: new THREE.Matrix4().makeScale(2.3, 2.3, 2.3) });
    this.gateSlats = inst.batch('box', 5, { owner: this.group, base: new THREE.Matrix4().makeScale(2.6, 0.7, 0.35), color: 0x2a6fd8 });
    this.arrows = inst.batch('arrow', 4, { owner: this.group, base: new THREE.Matrix4().makeScale(1.3, 1.3, 1.3), color: 0x35e0ff });
    this.arrows.visible = false;
    this.syncRings();
    this.startRing = inst.add('ring', { x: STALL_X, y: gy + 0.15, z: STALL_Z, scale: 2.6, color: 0xffd23f, owner: this.group });
    this.splashH = inst.add('ring', { x: LIP_X, y: this.waterY + 0.15, z: LIP_Z, scale: 1, color: 0x9be8ff, owner: this.group });
    this.splashH.setVisible(false);
  }

  private buildDiver() {
    const suit = mats.std({ color: 0xe8452c, roughness: 0.6 });
    const skin = mats.std({ color: 0xe8b58a, roughness: 0.7 });
    const body = new THREE.Mesh(new THREE.CapsuleGeometry(0.32, 1.1, 4, 10), suit); body.castShadow = false;
    const head = new THREE.Mesh(new THREE.SphereGeometry(0.24, 12, 10), skin); head.position.y = 1.05; head.castShadow = false;
    const armGeo = new THREE.CapsuleGeometry(0.09, 0.7, 3, 8);
    const armL = new THREE.Mesh(armGeo, suit); armL.position.set(-0.55, 0.55, 0); armL.rotation.z = 0.9; armL.castShadow = false;
    const armR = new THREE.Mesh(armGeo, suit); armR.position.set(0.55, 0.55, 0); armR.rotation.z = -0.9; armR.castShadow = false;
    const legGeo = new THREE.CapsuleGeometry(0.13, 0.8, 3, 8);
    const legL = new THREE.Mesh(legGeo, suit); legL.position.set(-0.18, -1.0, 0); legL.castShadow = false;
    const legR = new THREE.Mesh(legGeo, suit); legR.position.set(0.18, -1.0, 0); legR.castShadow = false;
    this.diver.add(body, head, armL, armR, legL, legR);
    this.diver.name = 'dam-gate-drop-diver';
    this.group.add(this.diver);
  }

  private resetDiver() {
    this.phase = 'ready'; this.px = LIP_X; this.py = this.gy; this.pz = LIP_Z;
    this.vy = 0; this.vx = 0; this.vz = 0; this.prevY = this.py;
    this.diver.position.set(this.px, this.py + 1.0, this.pz);
    this.diver.rotation.set(0, 0, 0);
    this.diver.visible = true;
    if (this.splashH) this.splashH.setVisible(false);
  }

  private syncRings() {
    for (let i = 0; i < NEED; i++) {
      const r = this.ringDefs[i]; if (!r) continue;
      const drowned = this.drownT > 0 && i === this.targetRing;
      _m.makeTranslation(r.x, r.y, r.z);
      this.rings.setMatrixAt(i, _m);
      this.rings.setColorAt(i, _c.setHex(drowned ? 0xff4433 : i === this.targetRing ? 0x35e0ff : i < this.targetRing ? 0x3cdc5a : 0xff9f00));
    }
  }

  start() {
    if (this.disposed || this.running) return;
    if (!this.open()) { this.game.hud.toast('DAM DROP CLOSED', `Opens ${OPEN}:00 - closes ${CLOSE}:00`); return; }
    if (this.game.player?.vehicle || this.game.dead) return;
    this.running = true; this.drops = 0; this.targetRing = 0; this.left = ROUND_T;
    this.phase = 'ready'; this.drownT = 0; this.wasFlushing = this.flushing();
    this.resetDiver();
    this.syncRings();
    this.game.bus.emit('mission', { kind: 'start', id: 'dam-gate-drop', text: 'Wait for the flush - drop on the current, thread 4 rings' });
    this.game.hud.toast('DAM GATE DIVER PRO', `Thread ${NEED} drops in 5 minutes - the gate picks the drop`);
    this.say('/assets/audio/kenney-interface-sounds/bong_001.ogg', 0.5);
  }

  stop() {
    if (!this.running) return;
    this.running = false;
    this.setHud('');
    this.resetDiver();
    this.syncRings();
  }
  cancel() { this.stop(); }
  abort() { this.stop(); }

  private drop() {
    if (this.disposed || !this.running || this.phase === 'falling' || this.phase === 'splash') return;
    if (!this.open()) { this.game.hud.toast('DAM DROP CLOSED', `Opens ${OPEN}:00 - closes ${CLOSE}:00`); return; }
    this.phase = 'falling';
    this.dropFlushing = this.flushing();
    this.crossed = false; this.crossedOk = false;
    this.px = LIP_X; this.py = this.gy; this.pz = LIP_Z;
    this.vy = 0; this.prevY = this.py;
    this.vz = this.dropFlushing ? 9 : 1.2;
    this.vx = this.dropFlushing ? -3 : 0;
    this.say('/assets/audio/kenney-interface-sounds/drop_001.ogg', 0.5);
  }

  private resolveDrop() {
    if (this.crossedOk) {
      this.drops++; this.targetRing = Math.min(NEED - 1, this.targetRing + 1);
      this.game.hud.toast(`RING THREADED ${this.drops}/${NEED}`, this.drops >= NEED ? 'All four drops - payout!' : 'Next ring - wait for the next flush');
      this.say('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', 0.6);
      if (this.drops >= NEED) { this.win(); return; }
    } else if (!this.dropFlushing) {
      this.left = Math.max(1, this.left - PENALTY);
      this.drownT = 3;
      this.game.hud.toast('SLACK WATER', `${PENALTY} seconds lost - the rings drowned, wait for the flush`);
      this.say('/assets/audio/kenney-interface-sounds/error_001.ogg', 0.5);
    } else {
      this.left = Math.max(1, this.left - PENALTY);
      this.game.hud.toast('GATE MISS', `${PENALTY} seconds lost - you were on the current but off the ring`);
      this.say('/assets/audio/kenney-interface-sounds/error_001.ogg', 0.5);
    }
    this.syncRings();
  }

  private win() {
    this.running = false;
    this.game.bus.emit('cash', { amount: PAY.gig, reason: 'dam gate diver pro' });
    this.game.bus.emit('mission', { kind: 'pass', id: 'dam-gate-drop', text: `4 drops threaded - +${PAY.gig} dollars` });
    this.game.hud.toast('ALL FOUR DROPS!', `+${PAY.gig} dollars - you read the gate`);
    if (this.drops > this.best) { this.best = this.drops; try { localStorage.setItem('havocbay-dam-gate-drop', JSON.stringify({ best: this.best })); } catch { /* private mode */ } }
    this.setHud('');
    this.resetDiver();
    this.syncRings();
  }

  private stepFall(d: number) {
    const steer = this.game.input?.axis ? this.game.input.axis('KeyA', 'KeyD') : 0;
    if (this.dropFlushing) { this.vx -= 2 * d; this.vz += 3 * d; }
    this.vx += steer * 4.5 * d;
    this.vx = Math.max(-6, Math.min(3.5, this.vx + this.windX() * 0.6 * d));
    this.vy -= 20 * d;
    this.prevY = this.py;
    this.px += this.vx * d;
    this.pz -= this.vz * d;
    this.py += this.vy * d;
    const r = this.ringDefs[this.targetRing];
    if (r && !this.crossed && this.prevY > r.y && this.py <= r.y) {
      this.crossed = true;
      this.crossedOk = (this.px - r.x) ** 2 + (this.pz - r.z) ** 2 < 2.3 * 2.3;
    }
    this.diver.position.set(this.px, this.py, this.pz);
    this.diver.rotation.set(Math.PI / 2, 0, 0);
    if (this.py <= this.waterY + 0.4) {
      this.phase = 'splash'; this.splashT = 1.1;
      this.diver.visible = false;
      if (this.splashH) { this.splashH.set(this.px, this.waterY + 0.15, this.pz, 1); this.splashH.setVisible(true); }
      try { this.game.bus.emit('splash', { position: new THREE.Vector3(this.px, this.waterY + 0.3, this.pz), speed: Math.abs(this.vy) }); } catch { /* no splash event */ }
      this.resolveDrop();
      if (this.running) this.setHud(`DROPS ${this.drops}/${NEED} - splash down, ${Math.ceil(this.left)}s left`);
    }
  }

  private syncGate() {
    const target = this.flushing() ? 1 : 0;
    this.gateOpen += (target - this.gateOpen) * 0.12;
    const y = this.gy + 2.2 + this.gateOpen * 4.2;
    for (let i = 0; i < 5; i++) {
      _m.makeTranslation(CX - 5.2 + i * 2.6, y, LIP_Z);
      this.gateSlats.setMatrixAt(i, _m);
      this.gateSlats.setColorAt(i, _c.setHex(this.flushing() ? 0x35e0ff : 0x2a6fd8));
    }
    this.arrows.visible = this.flushing();
    if (this.flushing()) {
      const flow = ((this.game.time * 5) % 18);
      for (let i = 0; i < 4; i++) {
        const off = flow + i * 4.5;
        _m.makeRotationY(0.7);
        _m.setPosition(LIP_X - off * 0.6, this.gy - 4 - off * 0.9, LIP_Z - off * 1.1);
        this.arrows.setMatrixAt(i, _m);
      }
    }
  }

  private say(path: string, vol: number) {
    try { (this.game as any).audio?.play(path, { volume: vol, position: new THREE.Vector3(CX, this.gy, CZ) }); } catch { /* no audio */ }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const near = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { this.setHud(''); return; }
    const d = Math.min(dt, 0.05);
    this.syncGate();
    if (this.drownT > 0) { this.drownT -= d; if (this.drownT <= 0) this.syncRings(); }
    if (this.splashT > 0) {
      this.splashT -= d;
      if (this.splashH && this.phase === 'splash') this.splashH.set(this.px, this.waterY + 0.15, this.pz, 1 + (1.1 - Math.max(0, this.splashT)) * 4);
      if (this.splashT <= 0 && this.running && this.phase === 'splash') this.resetDiver();
    }
    if (this.running) {
      this.left -= d;
      if (this.left <= 0) {
        this.game.hud.toast('TIME UP', `${this.drops}/${NEED} drops threaded - no payout`);
        this.game.bus.emit('mission', { kind: 'fail', id: 'dam-gate-drop' });
        this.stop();
        return;
      }
      this.acc += d; // flush check 1 Hz only in a round
      if (this.acc >= 1) {
        this.acc = 0;
        const f = this.flushing();
        if (f && !this.wasFlushing) this.game.hud.toast('GATE FLUSHING', 'Drop now - the current is running');
        this.wasFlushing = f;
      }
      if (this.phase === 'falling') { this.stepFall(d); if (!this.running) return; }
      else if (this.phase === 'ready') {
        this.setHud(this.flushing() ? `DROPS ${this.drops}/${NEED} - FLUSHING - DROP NOW - ${Math.ceil(this.left)}s` : `DROPS ${this.drops}/${NEED} - WAIT FOR FLUSH ${this.flushIn()}s - ${Math.ceil(this.left)}s`);
      } else if (this.phase === 'splash') {
        this.setHud(`DROPS ${this.drops}/${NEED} - ${Math.ceil(this.left)}s left`);
      }
      this.game.frameBlips.push(this.blip);
    } else {
      const p = this.game.player?.position;
      const nearStall = p && (p.x - STALL_X) ** 2 + (p.z - STALL_Z) ** 2 < 64;
      if (nearStall && !this.game.dead) {
        this.setHud(this.open() ? (this.flushing() ? 'DAM DROP - gate flushing now!' : `DAM DROP - flush in ${this.flushIn()}s, ${NEED} drops pay ${PAY.gig} dollars`) : `DAM DROP opens ${OPEN}:00-${CLOSE}:00`);
        this.game.frameBlips.push(this.blip);
      } else this.setHud('');
    }
    this.offer();
  }

  private offer() {
    const p = this.game.player; if (!p || this.game.dead || p.vehicle) return;
    if ((p.position.x - STALL_X) ** 2 + (p.position.z - STALL_Z) ** 2 > 64) return;
    if (this.running && this.phase !== 'ready') return;
    (this.game as any).interact?.offer({
      id: 'dam-gate-drop', x: STALL_X, y: this.gy + 1, z: STALL_Z, r: 8, priority: 3,
      label: !this.running ? (this.open() ? `Start dam drop - ${NEED} drops pays ${PAY.gig} dollars` : `Dam Drop opens ${OPEN}:00-${CLOSE}:00`)
        : this.flushing() ? 'DROP - gate flushing!' : 'DROP (gate closed - slack, -10s)',
      act: () => { if (!this.running) this.start(); else this.drop(); },
    });
  }

  debug() {
    return {
      active: this.running, visible: this.group.visible, drops: this.drops, need: NEED,
      targetRing: this.targetRing, phase: this.phase, flushing: this.flushing(),
      flushIn: this.flushIn(), timeLeft: Math.max(0, Math.ceil(this.left)),
      open: this.open(), gy: Math.round(this.gy), waterY: Number(this.waterY.toFixed(1)), best: this.best,
    };
  }

  dispose() {
    this.disposed = true;
    this.running = false;
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh && !(m.geometry as any).userData?.shared) m.geometry.dispose();
    });
    this.rings?.dispose();
    this.gateSlats?.dispose();
    this.arrows?.dispose();
    this.startRing?.remove();
    this.splashH?.remove();
    this.hud?.remove();
    delete (this.game as any).damGateDrop;
  }
}

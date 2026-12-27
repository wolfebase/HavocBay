import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
const _unitScale = new THREE.Vector3(1, 1, 1); // compose() needs its own vector for the scale, never the one that holds the position

// Domino Chain Street (1410, 780): the fun is a plan you light once. Place
// 12 dominoes on a straight line, a curve and a rising ramp, then knock the
// first one and watch the chain run hands-free. A missing or wind-toppled
// domino stops everything after it - fix that gap, not the start.
const CX = 1410, CZ = 780;
const PX = CX, PZ = CZ; // stall / interact point, on the verge
const NEAR = 300;
const OPEN_H = 11, CLOSE_H = 19;
const ROUND_T = 240, PENALTY = 10, NEED = 12;

const _col = new THREE.Color();
const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _e = new THREE.Euler();
const _v = new THREE.Vector3();

function tint(geo: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = geo.attributes.position.count;
  const c = new Float32Array(n * 3); _col.setHex(hex);
  for (let i = 0; i < n; i++) { c[i * 3] = _col.r; c[i * 3 + 1] = _col.g; c[i * 3 + 2] = _col.b; }
  geo.setAttribute('color', new THREE.BufferAttribute(c, 3));
  return geo;
}

interface Slot { x: number; y: number; z: number; yaw: number; rise: boolean }
interface Dom { placed: boolean; state: 'up' | 'falling' | 'down' | 'side'; t: number; side: boolean }

export class DominoChainStreet implements System {
  static anchor = { x: CX, z: CZ, r: 150 };
  private group = new THREE.Group();
  private disposed = false;
  private gy = 0;
  private slots: Slot[] = [];
  private doms: Dom[] = [];
  private batch: InstBatch | null = null;
  private ring: InstHandle;
  private blip: Blip = { x: PX, z: PZ, color: '#ffd23f', size: 8 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private run: 'idle' | 'setup' | 'falling' = 'idle';
  private left = ROUND_T;
  private nextFall = -1; // index scheduled to fall next, -1 = none
  private fallTimer = 0;
  private fallen = 0;
  private attemptPaid = false;
  private windAcc = 0;
  private best = 0;
  private shownFallen = -1;

  constructor(private game: Game) {
    (game as any).dominoChainStreet = this;
    this.group.name = 'domino-chain-street';
    this.game.gfx.scene.add(this.group);
    try { const y = game.city.heightAt(CX, CZ); if (Number.isFinite(y)) this.gy = y; } catch { /* fallback y = 0 */ }
    try { this.best = Number(localStorage.getItem('havocbay-domino-best')) || 0; } catch { /* first run */ }
    this.makeSlots();
    for (let i = 0; i < NEED; i++) this.doms.push({ placed: false, state: 'up', t: 0, side: false });
    this.build();
    this.ring = inst.add('ring', { x: this.slots[0].x, y: this.slots[0].y + 0.06, z: this.slots[0].z, scale: 1.6, color: 0xffd23f, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    try { game.hud.region('bc').appendChild(this.hud); } catch { /* hud unavailable */ }
    game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
  }

  private height(x: number, z: number, fallback: number): number {
    try { const y = this.game.city.heightAt(x, z); return Number.isFinite(y) ? y : fallback; } catch { return fallback; }
  }

  private makeSlots() {
    const s: Slot[] = [];
    const sx = CX + 12, sz = CZ;
    for (let i = 0; i < 5; i++) s.push({ x: sx + i * 2, y: this.height(sx + i * 2, sz, this.gy), z: sz, yaw: Math.PI / 2, rise: false });
    // curve: arc from (sx+8, sz) turning north, centre 5.5 m south of the line end
    const ccx = sx + 8, ccz = sz - 5.5, r = 5.5;
    for (let k = 1; k <= 4; k++) {
      const a = Math.PI / 2 - k * (Math.PI / 8);
      const x = ccx + Math.cos(a) * r, z = ccz + Math.sin(a) * r;
      s.push({ x, y: this.height(x, z, this.gy), z, yaw: Math.atan2(Math.sin(a), -Math.cos(a)), rise: false });
    }
    // ramp: north from the curve end, rising 0.35 m per domino
    const last = s[s.length - 1];
    for (let i = 1; i <= 3; i++) s.push({ x: last.x, y: last.y + i * 0.35, z: last.z - i * 2, yaw: Math.PI, rise: true });
    this.slots = s;
  }

  private build() {
    // dressing: stall, crates, neon, lamp, cones, bench - all on the verge, road kept free
    const gy = this.gy;
    props.add(this.group, 'stall', { x: PX, y: gy, z: PZ, rotY: -Math.PI / 2, text: 'KNOCK 12, WIN', color: 0xff6a2a });
    props.add(this.group, 'crates', { x: PX - 2.6, y: gy, z: PZ + 2.2, rotY: 0.3, color: 0xff6a2a });
    props.add(this.group, 'neon', { x: PX + 0.4, y: gy + 4.2, z: PZ - 0.4, rotY: -Math.PI / 2, text: 'DOMINO', color: 0xffd23f });
    props.add(this.group, 'lamp', { x: PX + 3, y: gy, z: PZ + 3, color: 0xffd98a });
    props.add(this.group, 'bench', { x: PX + 3.4, y: gy, z: PZ - 2.4, rotY: -Math.PI / 2 });
    props.add(this.group, 'cones', { x: CX + 8, y: gy, z: PZ + 3.4, rotY: Math.PI / 2, color: 0xff5a3a });
    // one merged ramp mesh under slots 9-11 (low end at the curve end, high end north)
    const a = this.slots[8], b = this.slots[11];
    const len = Math.hypot(b.x - a.x, b.z - a.z) + 1.4;
    const rise = b.y - a.y;
    const ang = Math.atan2(rise, len);
    const parts: THREE.BufferGeometry[] = [];
    const plank = new THREE.BoxGeometry(1.3, 0.14, len).toNonIndexed();
    plank.rotateX(-ang); plank.translate((a.x + b.x) / 2, (a.y + b.y) / 2 + 0.07, (a.z + b.z) / 2);
    parts.push(tint(plank, 0x9a6a3a));
    for (const sx of [-0.6, 0.6]) {
      const rail = new THREE.BoxGeometry(0.1, 0.34, len).toNonIndexed();
      rail.rotateX(-ang); rail.translate((a.x + b.x) / 2 + sx, (a.y + b.y) / 2 + 0.28, (a.z + b.z) / 2);
      parts.push(tint(rail, 0xd8b070));
    }
    const leg = new THREE.BoxGeometry(1.1, 0.5, 0.14).toNonIndexed();
    leg.translate(a.x, a.y - 0.22, a.z); parts.push(tint(leg, 0x5a4632));
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    // 12 dominoes as ONE batch (R3): a single custom kind, one draw call
    if (!inst.hasKind('domino')) {
      const dgeo = new THREE.BoxGeometry(0.55, 1.1, 0.18).toNonIndexed();
      const trim = new THREE.BoxGeometry(0.59, 0.16, 0.2).toNonIndexed(); trim.translate(0, 0.42, 0);
      inst.defineKind('domino', mergeGeometries([dgeo, trim], false) ?? dgeo, mats.std({ color: 0xffffff, roughness: 0.55 }));
    }
    this.batch = inst.batch('domino', NEED, { owner: this.group });
    for (let i = 0; i < NEED; i++) this.batch.setColorAt(i, _col.setHex(i % 2 ? 0xffe9b0 : 0xe23b2e));
    this.refreshAll();
  }

  private refreshAll() {
    if (!this.batch) return;
    for (let i = 0; i < NEED; i++) this.writeDomino(i);
  }

  private writeDomino(i: number) {
    const b = this.batch; if (!b) return;
    const s = this.slots[i], d = this.doms[i];
    if (!d.placed) { b.count = Math.max(b.count, i + 1); b.setMatrixAt(i, _m.makeTranslation(s.x, -50, s.z)); return; }
    const a = d.state === 'up' ? 0 : d.state === 'falling' ? Math.min(1.5, d.t * 5.2) : 1.5;
    const fx = Math.sin(s.yaw), fz = Math.cos(s.yaw);
    let ox = 0, oz = 0, oy = Math.cos(a) * 0.55 + (1 - Math.cos(a)) * 0.09;
    if (d.state !== 'up') {
      if (d.side) { const rx = Math.cos(s.yaw), rz = -Math.sin(s.yaw); ox = rx * Math.sin(a) * 0.55; oz = rz * Math.sin(a) * 0.55; }
      else { ox = fx * Math.sin(a) * 0.55; oz = fz * Math.sin(a) * 0.55; }
    }
    _e.set(d.side && d.state !== 'up' ? 0 : a, s.yaw, d.side && d.state !== 'up' ? -a : 0, 'YXZ');
    _q.setFromEuler(_e);
    b.setMatrixAt(i, _m.compose(_v.set(s.x + ox, s.y + oy, s.z + oz), _q, _unitScale));
  }

  private open(): boolean {
    try { const h = this.game.gfx.timeOfDay; return h >= OPEN_H && h < CLOSE_H; } catch { return true; }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private sound(path: string, vol = 0.5) {
    try { (this.game as any).audio?.play(path, { volume: vol, position: new THREE.Vector3(CX, this.gy + 1, CZ) }); } catch { /* no audio */ }
  }

  private placedCount(): number { let n = 0; for (const d of this.doms) if (d.placed) n++; return n; }
  private nextUnplaced(): number { for (let i = 0; i < NEED; i++) if (!this.doms[i].placed) return i; return -1; }

  private startRun() {
    if (this.run !== 'idle') return;
    this.run = 'setup'; this.left = ROUND_T; this.fallen = 0; this.attemptPaid = false;
    this.game.bus.emit('mission', { kind: 'start', id: 'domino-chain-street', text: 'Place 12 dominoes, then knock the first one' });
    this.game.hud.toast('DOMINO CHAIN', `Place 12 dominoes, then knock once - finish pays ${PAY.big} dollars`);
    this.sound('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', 0.45);
  }

  start() { this.startRun(); }

  stop() {
    if (this.run === 'idle') return;
    this.run = 'idle'; this.nextFall = -1;
    this.game.bus.emit('mission', { kind: 'abandon', id: 'domino-chain-street' });
    this.setHud('');
  }

  busy(): boolean { return this.run !== 'idle'; }

  private placeNext() {
    const i = this.nextUnplaced(); if (i < 0 || this.run !== 'setup') return;
    this.doms[i].placed = true; this.doms[i].state = 'up'; this.doms[i].t = 0;
    this.writeDomino(i);
    this.sound('/assets/audio/kenney-interface-sounds/click_003.ogg', 0.4);
    if (this.placedCount() === NEED) this.game.hud.toast('LINE READY', 'Knock the first domino');
  }

  private standUp() {
    for (let i = 0; i < NEED; i++) {
      const d = this.doms[i];
      if (d.placed && d.state !== 'up') { d.state = 'up'; d.t = 0; d.side = false; this.writeDomino(i); }
    }
    this.fallen = 0;
    this.game.hud.toast('DOMINOES UP', 'Fix the gap, then knock again');
  }

  private resetRun() {
    for (let i = 0; i < NEED; i++) { this.doms[i] = { placed: false, state: 'up', t: 0, side: false }; }
    this.run = 'idle'; this.nextFall = -1; this.fallen = 0;
    this.refreshAll(); this.setHud('');
    this.game.hud.toast('RUN RESET', 'Set up the line again');
  }

  private knock() {
    if (this.run !== 'setup' || this.placedCount() === 0) return;
    this.run = 'falling'; this.nextFall = 0; this.fallTimer = 0.15; this.fallen = 0;
    this.game.hud.toast('KNOCK!', 'Watch the chain');
    this.sound('/assets/audio/kenney-impact-sounds/footstep_concrete_000.ogg', 0.5);
  }

  private endChain(success: boolean) {
    this.run = 'setup'; this.nextFall = -1;
    if (success) {
      this.game.bus.emit('cash', { amount: PAY.big, reason: 'domino chain' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'domino-chain-street' });
      this.game.hud.toast('FULL CHAIN!', `All 12 fell - +${PAY.big} dollars`);
      this.sound('/assets/audio/kenney-interface-sounds/bong_001.ogg', 0.6);
      if (this.fallen > this.best) {
        this.best = this.fallen;
        try { localStorage.setItem('havocbay-domino-best', String(this.best)); } catch { /* private mode */ }
      }
      this.run = 'idle';
    } else {
      this.left -= PENALTY;
      this.game.hud.toast('CHAIN STOPPED', `Gap - ${PENALTY} seconds lost, fix it and knock again`);
      if (this.fallen >= 6 && !this.attemptPaid) {
        this.attemptPaid = true;
        this.game.bus.emit('cash', { amount: PAY.petty, reason: 'partial domino chain' });
        this.game.hud.toast('PARTIAL CHAIN', `+${PAY.petty} dollars for ${this.fallen} dominoes`);
      }
      if (this.left <= 0) {
        this.game.bus.emit('mission', { kind: 'fail', id: 'domino-chain-street' });
        this.game.hud.toast('TIME UP', 'The dominoes stand again');
        this.resetRun();
      }
    }
  }

  private windTopple() {
    // a gust knocks a standing placed domino sideways - a gap, not a chain fall
    let cand = -1;
    for (let i = 0; i < NEED; i++) if (this.doms[i].placed && this.doms[i].state === 'up' && Math.random() < 0.5) { cand = i; break; }
    if (cand < 0) return;
    this.doms[cand].state = 'side'; this.doms[cand].side = true; this.doms[cand].t = 0;
    this.writeDomino(cand);
    this.left -= PENALTY;
    this.game.hud.toast('WIND TOPPLE', `${PENALTY} seconds lost - stand it back up`);
    this.sound('/assets/audio/kenney-interface-sounds/drop_001.ogg', 0.4);
  }

  private stepFalling(dt: number) {
    for (let i = 0; i < NEED; i++) {
      const d = this.doms[i];
      if (d.state === 'falling') { d.t += dt; if (d.t >= 0.3) { d.state = 'down'; d.t = 0.3; } this.writeDomino(i); }
    }
    if (this.nextFall < 0) { if (this.doms.some((x) => x.state === 'falling')) return; if (this.fallen >= NEED) this.endChain(true); return; }
    this.fallTimer -= dt;
    if (this.fallTimer > 0) return;
    const i = this.nextFall;
    if (!this.doms[i].placed || this.doms[i].state !== 'up') { this.endChain(false); return; }
    this.doms[i].state = 'falling'; this.doms[i].t = 0; this.fallen++;
    this.writeDomino(i);
    this.nextFall++;
    if (this.nextFall >= NEED) this.nextFall = -1;
    else this.fallTimer = 0.22;
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    this.group.visible = dx * dx + dz * dz < NEAR * NEAR;
    if (!this.group.visible) return;
    if (this.open()) this.game.frameBlips.push(this.blip);
    const d = Math.min(dt, 0.05);
    if (this.run !== 'idle') {
      this.left -= d;
      if (this.run === 'setup') {
        this.windAcc += d;
        if (this.windAcc >= 1) {
          this.windAcc = 0;
          const w = (this.game as any).weather?.wind as THREE.Vector3 | undefined;
          const ws = w ? Math.hypot(w.x, w.z) : 0;
          if (ws > 5.5 && this.placedCount() >= 2 && Math.random() < Math.min(0.35, (ws - 5.5) / 12)) this.windTopple();
        }
        if (this.left <= 0) { this.game.bus.emit('mission', { kind: 'fail', id: 'domino-chain-street' }); this.game.hud.toast('TIME UP', 'The dominoes stand again'); this.resetRun(); }
      } else this.stepFalling(d);
      const mins = Math.max(0, Math.floor(this.left / 60)), secs = Math.max(0, Math.floor(this.left % 60));
      if (this.run === 'falling') this.setHud(`DOMINO FALLING ${this.fallen}/12 - ${mins}:${String(secs).padStart(2, '0')} left`);
      else if (this.run === 'setup') this.setHud(`DOMINO ${this.placedCount()}/12 - ${mins}:${String(secs).padStart(2, '0')} left - knock the first one`);
      else this.setHud('');
    } else this.setHud('');
    // offers: only on foot, only near the action
    const p = this.game.player?.position;
    if (!p || this.game.player.vehicle || this.game.dead) return;
    const near = (x: number, z: number, r: number) => (p.x - x) ** 2 + (p.z - z) ** 2 < r * r;
    const offer = (this.game as any).interact?.offer;
    if (typeof offer !== 'function') return;
    if (this.run === 'setup') {
      const ni = this.nextUnplaced();
      if (ni >= 0 && near(this.slots[ni].x, this.slots[ni].z, 4)) {
        offer({ id: 'domino-place', x: this.slots[ni].x, y: this.slots[ni].y + 1, z: this.slots[ni].z, r: 4, priority: 5, label: `Place domino ${ni + 1} of 12`, act: () => this.placeNext() });
      } else if (near(this.slots[0].x, this.slots[0].z, 4) && this.placedCount() > 0) {
        offer({ id: 'domino-knock', x: this.slots[0].x, y: this.slots[0].y + 1, z: this.slots[0].z, r: 4, priority: 5, label: 'Knock the first domino', act: () => this.knock() });
      } else if (near(PX, PZ, 4)) {
        const anyDown = this.doms.some((x) => x.placed && x.state !== 'up');
        offer({ id: 'domino-stall', x: PX, y: this.gy + 1, z: PZ, r: 4, priority: 3, label: anyDown ? 'Stand the dominoes up' : 'Reset the run', act: () => (anyDown ? this.standUp() : this.resetRun()) });
      }
    } else if (this.run === 'idle' && this.open() && near(PX, PZ, 4)) {
      offer({ id: 'domino-start', x: PX, y: this.gy + 1, z: PZ, r: 4, priority: 3, label: `Set up the domino run - finish pays ${PAY.big} dollars`, act: () => this.startRun() });
    }
  }

  debug() {
    return { active: this.run !== 'idle', visible: this.group.visible, run: this.run, placed: this.placedCount(), fallen: this.fallen, left: Math.max(0, Math.ceil(this.left)), open: this.open(), best: this.best, x: CX, z: CZ };
  }

  dispose() {
    this.disposed = true;
    this.setHud('');
    this.hud?.remove();
    this.batch?.dispose();
    this.ring.remove();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    delete (this.game as any).dominoChainStreet;
  }
}

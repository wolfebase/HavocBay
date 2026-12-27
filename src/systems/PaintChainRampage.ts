/**
 * S1462 - Paint Chain Rampage: one can, every car in the street.
 * The fun is G6 chain reaction with a paint twist: place up to 10 spray
 * cans in a line, ram the first one once, and each burst repaints the
 * nearest car in the can's colour and chains to the next can within 4 m.
 * Each repainted car pays PAY.petty and adds heat; a chain of 8 banks
 * PAY.gig. Driving through a later can knocks it out of line: a gap over
 * 4 m breaks the chain and costs 10 s. Arena (-234, -70, pavement corner off -246/-82), 12:00-20:00.
 * Perf: one can batch + one disc batch (R3, at most 10), at most 8 target
 * cars, one blip, 1 Hz chain check, early return past 300 m.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { PAY } from './Bank';

const CX = -234, CZ = -70;
const NEAR = 300;
const TOTAL = 10, CARS_MAX = 8, ROUND_SECONDS = 180, SPACING = 3, LEAD = 10;
const CHAIN_REACH = 4, KNOCK_RADIUS = 2.4, MIN_SPEED = 3, HEAT_PER_CAR = 15;
const _audioPos = new THREE.Vector3();

const PALETTE = [0xff2d78, 0x19c8c8, 0xffd23f, 0x8a3ffc, 0xff7a1a, 0x3dff5a, 0x2d8aff, 0xff3d3d, 0xffe600, 0x7a1aff];
const PALETTE_COLS = PALETTE.map((h) => new THREE.Color(h));
const KINDS = ['sedan', 'hatchback', 'muscle', 'suv', 'van', 'sports', 'sedan', 'hatchback'];
const COL_OUT = new THREE.Color(0x55585e);
const COL_GONE = new THREE.Color(0x222222);

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.attributes.position.count;
  const arr = new Float32Array(n * 3);
  const c = new THREE.Color(hex);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return g;
}
function part(list: THREE.BufferGeometry[], g: THREE.BufferGeometry, hex: number, x: number, y: number, z: number) {
  list.push(tint(g.translate(x, y, z).toNonIndexed(), hex));
}

export class PaintChainRampage implements System {
  static anchor = { x: CX, z: CZ, r: 140 };
  private group = new THREE.Group();
  private cans!: InstBatch;
  private discs!: InstBatch;
  private ring!: InstHandle;
  private beacon!: InstHandle;
  private blip: Blip = { x: CX, z: CZ, color: '#ff2d78', size: 10 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private pos: { x: number; z: number }[] = [];
  private gy: number[] = new Array(TOTAL).fill(0);
  private centerGy = 0.18;
  private disposed = false;
  private phase: 'idle' | 'armed' | 'chaining' = 'idle';
  private state: number[] = new Array(TOTAL).fill(0); // 0 standing, 1 bursting, 2 burst, 3 knocked out
  private timeLeft = 0;
  private chain = 0;
  private nextIdx = 0;
  private acc = 0;
  private wins = 0;
  private bestChain = 0;
  private targets: Vehicle[] = [];
  private spawned: Vehicle[] = [];
  private painted: { v: Vehicle; orig: number }[] = [];
  private _dummy = new THREE.Object3D();

  constructor(private game: Game) {
    (game as any).paintChainRampage = this;
    this.group.name = 'paint-chain-rampage';
    game.gfx.scene.add(this.group);
    this.centerGy = this.ground(CX, CZ);
    this.buildDressing();
    if (!inst.hasKind('paint-can')) {
      inst.defineKind('paint-can', new THREE.CylinderGeometry(0.85, 0.85, 1, 12), mats.std({ color: 0xffffff, roughness: 0.35, metalness: 0.45 }));
    }
    this.cans = inst.batch('paint-can', TOTAL, { owner: this.group, base: new THREE.Matrix4().makeScale(0.17, 0.55, 0.17), color: 0xffffff }); this.cans.visible = false;
    this.discs = inst.batch('disc', TOTAL, { owner: this.group, base: new THREE.Matrix4().makeScale(1.1, 1, 1.1), color: 0xffffff });
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 3, color: 0xff2d78, owner: this.group, visible: false });
    this.beacon = inst.add('beam', { x: CX, y: 0, z: CZ, sx: 1.4, sy: 18, sz: 1.4, color: 0xff2d78, owner: this.group, visible: false });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    this.layoutLine(CX, CZ + LEAD, Math.PI / 2);
    this.load();
    game.bus.on('playerDied', () => { if (!this.disposed) this.endChain(false, 'You went down mid-rampage'); });
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'paint-chain', name: 'PAINT', glyph: 'P', bg: '#a31a5a',
        rows: () => [
          { t: 'Paint Chain Rampage', s: this.phase === 'armed' ? `${Math.ceil(this.timeLeft)}s to ram the first can` : this.phase === 'chaining' ? `CHAIN x${this.chain}!` : '12:00-20:00, line up 10 cans', c: '#ff8ac2' },
          { t: 'Line up 10 cans', s: this.phase === 'idle' ? `Ram the first, a chain of 8 pays ${PAY.gig} dollars` : 'Cans are set', act: () => this.placeLine() },
        ],
      });
    } catch { /* phone optional */ }
  }

  private ground(x: number, z: number): number {
    try { const v = this.game.city.heightAt(x, z); if (Number.isFinite(v)) return v; } catch { /* fallback */ }
    return 0.18;
  }
  private openHours(): boolean { const h = this.game.gfx.timeOfDay; return h >= 12 && h < 20; }
  private addHeat(h: number) { try { this.game.wanted?.addHeat?.(h); } catch { /* wanted optional */ } }

  private buildDressing() {
    const gy = this.centerGy;
    const parts: THREE.BufferGeometry[] = [];
    part(parts, new THREE.BoxGeometry(0.25, 4.2, 0.25), 0x2a2c30, CX - 3, gy + 2.1, CZ + 5);
    part(parts, new THREE.BoxGeometry(0.25, 4.2, 0.25), 0x2a2c30, CX + 3, gy + 2.1, CZ + 5);
    part(parts, new THREE.BoxGeometry(7.4, 2.2, 0.2), 0xff2d78, CX, gy + 3.6, CZ + 5);
    part(parts, new THREE.BoxGeometry(7.4, 0.35, 0.24), 0xffd23f, CX, gy + 4.6, CZ + 5);
    for (let i = 0; i < 4; i++) part(parts, new THREE.BoxGeometry(1.2, 0.9, 1.2), i % 2 ? 0x19c8c8 : 0xe8e6de, CX - 6 + i * 2.2, gy + 0.45, CZ + 8);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.7 }));
      mesh.name = 'paint-chain-sign'; mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
  }

  private layoutLine(x: number, z: number, yaw: number) {
    const snapped = Math.abs(Math.sin(yaw)) >= Math.abs(Math.cos(yaw)) ? (Math.sin(yaw) > 0 ? Math.PI / 2 : -Math.PI / 2) : (Math.cos(yaw) > 0 ? 0 : Math.PI);
    const dx = Math.sin(snapped), dz = Math.cos(snapped);
    this.pos.length = 0;
    for (let i = 0; i < TOTAL; i++) {
      const px = x + dx * i * SPACING, pz = z + dz * i * SPACING;
      this.pos.push({ x: px, z: pz });
      this.gy[i] = this.ground(px, pz);
    }
    this.state.fill(0);
    this.refreshCans();
  }

  private setCan(i: number) {
    const d = this._dummy, p = this.pos[i], gy = this.gy[i], s = this.state[i];
    if (s === 0) { d.position.set(p.x, gy + 0.28, p.z); d.rotation.set(0, (i % 5) * 0.4, 0); d.scale.set(1, 1, 1); }
    else if (s === 1) { d.position.set(p.x, gy + 0.4, p.z); d.rotation.set(0.3, 0, 0.3); d.scale.set(1.4, 1.3, 1.4); }
    else if (s === 3) { d.position.set(p.x + 0.4, gy + 0.14, p.z + 0.2); d.rotation.set(Math.PI / 2, 0, 0.3); d.scale.set(1, 1, 1); }
    else { d.position.set(p.x, gy + 0.1, p.z); d.rotation.set(0, 0, 0); d.scale.set(0.05, 0.05, 0.05); }
    d.updateMatrix();
    this.cans.setMatrixAt(i, d.matrix);
    this.cans.setColorAt(i, s === 0 || s === 1 ? PALETTE_COLS[i % PALETTE.length] : s === 3 ? COL_OUT : COL_GONE);
    d.position.set(p.x, gy + 0.03, p.z); d.rotation.set(0, 0, 0); d.scale.set(1, 1, 1); d.updateMatrix();
    this.discs.setMatrixAt(i, d.matrix);
    this.discs.setColorAt(i, s === 0 || s === 1 ? PALETTE_COLS[i % PALETTE.length] : s === 3 ? COL_OUT : COL_GONE);
  }
  private refreshCans() { for (let i = 0; i < TOTAL; i++) this.setCan(i); }

  private restorePainted() {
    for (const p of this.painted) {
      if (p.v.destroyed) continue;
      try { if (!p.v.spec.fixedPaint) p.v.bodyMat.color.setHex(p.orig); } catch { /* paint swapped mid-load */ }
    }
    this.painted.length = 0;
  }

  private ensureCars() {
    this.restorePainted();
    for (const c of this.spawned) { if (!c.destroyed && this.game.player.vehicle !== c) this.game.removeVehicle(c); }
    this.spawned.length = 0;
    this.targets.length = 0;
    const head = this.pos[0];
    const pool = (this.game.vehicles ?? []).filter((v) => !v.destroyed && v !== this.game.player.vehicle && Math.abs(v.speed) < 1 && Math.hypot(v.position.x - head.x, v.position.z - head.z) < 45);
    for (const v of pool) { if (this.targets.length >= CARS_MAX) break; this.targets.push(v); }
    if (this.targets.length < CARS_MAX && this.pos.length >= CARS_MAX) {
      const dx = this.pos[1].x - this.pos[0].x, dz = this.pos[1].z - this.pos[0].z;
      const px = -dz, pz = dx; // perpendicular
      for (let i = this.targets.length; i < CARS_MAX; i++) {
        const p = this.pos[Math.min(i, this.pos.length - 1)];
        try {
          const v = this.game.spawnVehicle(KINDS[i % KINDS.length], new THREE.Vector3(p.x + px * 3.4, this.gy[Math.min(i, this.pos.length - 1)] + 0.9, p.z + pz * 3.4), Math.atan2(dx, dz), PALETTE[i % PALETTE.length]);
          v.input.handbrake = true;
          this.spawned.push(v);
          this.targets.push(v);
        } catch { /* spawning optional */ }
      }
    }
  }

  private placeLine() {
    if (this.disposed || this.phase !== 'idle' || this.game.dead) return;
    if (!this.openHours()) { this.game.hud.toast('PAINT CHAIN CLOSED', 'Cans run 12:00-20:00'); return; }
    const veh = this.game.player.vehicle;
    if (!veh) { this.game.hud.toast('PAINT CHAIN', 'Get in a car first - the line goes ahead of your bumper'); return; }
    const p = this.game.player.position;
    if (Math.hypot(p.x - CX, p.z - CZ) > 24) { this.game.hud.toast('PAINT CHAIN', 'Go to the sign at the start ring first'); return; }
    this.layoutLine(veh.position.x + Math.sin(veh.yaw) * LEAD, veh.position.z + Math.cos(veh.yaw) * LEAD, veh.yaw);
    this.ensureCars();
    this.phase = 'armed'; this.timeLeft = ROUND_SECONDS; this.chain = 0; this.nextIdx = 0; this.acc = 0;
    this.cans.visible = true; this.discs.visible = true;
    this.game.bus.emit('mission', { kind: 'start', id: 'paint-chain-rampage', text: `10 cans in a line - ram the first one in ${ROUND_SECONDS}s` });
    this.game.hud.toast('CANS SET!', `Ram the FIRST can only - hit another and it costs 10 seconds`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/select_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
  }

  // On-air / test entry point: lay a real line at the show spot and arm it.
  start() {
    if (this.disposed || this.phase !== 'idle') return;
    this.layoutLine(CX, CZ + LEAD, Math.PI / 2);
    this.ensureCars();
    this.phase = 'armed'; this.timeLeft = ROUND_SECONDS; this.chain = 0; this.nextIdx = 0; this.acc = 0;
    this.cans.visible = true; this.discs.visible = true;
  }
  stop() { if (this.phase !== 'idle') this.endChain(false, 'Chain stopped'); }

  private knockOut(i: number) {
    this.state[i] = 3; this.setCan(i);
    this.timeLeft = Math.max(0, this.timeLeft - 10);
    this.game.shake = Math.max(this.game.shake, 0.04);
    try { (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/impactTin_medium_000.ogg', { volume: 0.55, position: _audioPos.set(this.pos[i].x, 1, this.pos[i].z) }); } catch { /* optional */ }
    this.game.hud.toast('CAN OUT OF LINE!', '10 seconds off - a gap over 4 m breaks the chain');
  }

  private triggerChain() {
    this.phase = 'chaining'; this.chain = 0; this.nextIdx = 0; this.acc = 0;
    this.state[0] = 1; this.setCan(0);
    this.beacon.setVisible(false);
    this.game.hud.toast('ONE HIT!', 'Watch every car change colour');
  }

  private repaintNearest(i: number): boolean {
    const p = this.pos[i];
    let best: Vehicle | null = null, bestD = 64;
    for (const v of this.targets) {
      if (v.destroyed || v === this.game.player.vehicle || this.painted.some((q) => q.v === v)) continue;
      const dx = v.position.x - p.x, dz = v.position.z - p.z, d = dx * dx + dz * dz;
      if (d < bestD) { bestD = d; best = v; }
    }
    if (!best) return false;
    try {
      if (!best.spec.fixedPaint) {
        const orig = best.bodyMat.color.getHex();
        best.bodyMat.color.setHex(PALETTE[i % PALETTE.length]);
        this.painted.push({ v: best, orig });
      }
    } catch { /* paint swapped mid-load */ }
    return true;
  }

  private burst(i: number) {
    this.state[i] = 2; this.setCan(i);
    this.chain++;
    this.repaintNearest(i);
    this.game.bus.emit('cash', { amount: PAY.petty, reason: 'paint chain x' + this.chain });
    this.addHeat(HEAT_PER_CAR);
    this.game.shake = Math.max(this.game.shake, 0.04 + this.chain * 0.008);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.6, position: _audioPos.set(this.pos[i].x, 1, this.pos[i].z) }); } catch { /* optional */ }
    this.game.hud.toast('PAINTED x' + this.chain, '+' + PAY.petty + ' dollars - heat climbing');
    const next = i + 1;
    if (next < TOTAL && this.state[next] === 0) {
      const gap = Math.hypot(this.pos[next].x - this.pos[i].x, this.pos[next].z - this.pos[i].z);
      if (gap <= CHAIN_REACH) { this.state[next] = 1; this.setCan(next); this.nextIdx = next; return; }
      this.endChain(false, 'Gap over 4 m broke the chain at can ' + (next + 1));
      return;
    }
    if (next < TOTAL) { this.endChain(false, 'Chain broke at can ' + (next + 1) + ' - ' + this.chain + '/' + TOTAL); return; }
    this.endChain(true, '');
  }

  private stepChain() {
    if (this.phase !== 'chaining' || this.nextIdx >= TOTAL) return;
    if (this.state[this.nextIdx] === 3) { this.endChain(false, 'Gap over 4 m broke the chain at can ' + (this.nextIdx + 1)); return; }
    if (this.state[this.nextIdx] !== 1) { this.endChain(false, 'Chain broke at can ' + (this.nextIdx + 1)); return; }
    const cur = this.nextIdx;
    this.burst(cur);
  }

  private endChain(ok: boolean, why = '') {
    if (this.phase === 'idle') return;
    const gig = this.chain >= 8;
    this.phase = 'idle';
    this.ring.setVisible(false); this.beacon.setVisible(false); this.discs.visible = false;
    this.bestChain = Math.max(this.bestChain, this.chain);
    this.setHud('');
    if (gig) {
      this.wins++; this.save();
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'paint chain of ' + this.chain });
      this.game.bus.emit('mission', { kind: 'pass', id: 'paint-chain-rampage', text: 'Chain of ' + this.chain + ' - +' + PAY.gig + ' dollars bonus' });
      this.game.hud.toast('CHAIN OF ' + this.chain + '!', 'Full street repainted - +' + PAY.gig + ' dollars bonus');
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'paint-chain-rampage', text: why || 'Chain over' });
      this.game.hud.toast('CHAIN OVER', why || 'No chain this time');
    }
    if (!ok && this.chain < 8) { /* gig already handled */ }
    this.layoutLine(CX, CZ + LEAD, Math.PI / 2);
    this.cans.visible = false; this.discs.visible = false;
    void ok;
  }

  update(dt: number) {
    if (this.disposed || dt <= 0) return;
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const camDx = cam.x - CX, camDz = cam.z - CZ;
    if (camDx * camDx + camDz * camDz > NEAR * NEAR) {
      this.group.visible = false;
      this.cans.visible = false; this.discs.visible = false;
      this.ring.setVisible(false); this.beacon.setVisible(false);
      this.setHud('');
      if (this.phase === 'armed' || this.phase === 'chaining') {
        this.timeLeft -= d;
        if (this.timeLeft <= 0) this.endChain(false, 'Out of time - the cans fizzled');
        else if (this.phase === 'chaining') { this.acc += d; if (this.acc >= 1) { this.acc = 0; this.stepChain(); } }
      }
      return;
    }
    this.group.visible = true;
    this.cans.visible = true;
    const p = this.game.player.position;
    const veh = this.game.player.vehicle;
    const near = (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 576;

    if (this.phase === 'idle') {
      this.blip.x = CX; this.blip.z = CZ;
      this.blip.color = this.openHours() ? '#ff2d78' : '#888888'; this.blip.size = 9;
      this.game.frameBlips.push(this.blip);
      if (!this.game.dead && veh && near) {
        (this.game as any).interact?.offer({
          id: 'paint-chain-place', x: CX, y: 1, z: CZ, r: 14, priority: 4, vehicleOk: true,
          label: this.openHours() ? 'Line up 10 cans - ram the first, a chain of 8 pays ' + PAY.gig + ' dollars' : 'Paint Chain closed - open 12:00-20:00',
          act: () => this.placeLine(),
        });
      }
      this.cans.visible = false;
      this.ring.set(CX, this.centerGy + 0.06, CZ, 3 + Math.sin(this.game.time * 3) * 0.3);
      this.ring.setVisible(true); this.beacon.setVisible(false);
      this.discs.visible = false;
      this.setHud(near ? 'PAINT CHAIN - line up 10 cans, ram the first, a chain of 8 pays ' + PAY.gig + ' dollars - chains ' + this.wins : '');
      return;
    }

    if (this.phase === 'armed' || this.phase === 'chaining') {
      this.timeLeft -= d;
      if (this.timeLeft <= 0) { this.endChain(false, 'Out of time - the cans fizzled'); return; }
      if (this.game.dead) { this.endChain(false, 'You went down mid-rampage'); return; }
    }
    if (this.phase === 'armed') {
      const head = this.pos[0];
      if (veh) {
        (this.game as any).interact?.offer({
          id: 'paint-chain-ram', x: head.x, y: 1, z: head.z, r: 6, priority: 5, vehicleOk: true,
          label: 'Ram the first can - chain the paint', act: () => this.triggerChain(),
        });
        (this.game as any).interact?.offer({
          id: 'paint-chain-clear', x: head.x, y: 1, z: head.z, r: 8, priority: 3, vehicleOk: true,
          label: 'Clear the cans', act: () => this.endChain(false, 'Cans cleared'),
        });
        if (Math.abs(veh.speed) > MIN_SPEED) {
          const vx = veh.position.x, vz = veh.position.z;
          for (let i = 0; i < TOTAL; i++) {
            if (this.state[i] !== 0) continue;
            const dx = vx - this.pos[i].x, dz = vz - this.pos[i].z;
            if (dx * dx + dz * dz < KNOCK_RADIUS * KNOCK_RADIUS) {
              if (i === 0) this.triggerChain(); else this.knockOut(i);
              break;
            }
          }
        }
      }
      if (this.phase === 'armed') {
        this.blip.x = head.x; this.blip.z = head.z; this.blip.color = '#ff2d78'; this.blip.size = 11;
        this.game.frameBlips.push(this.blip);
        const secs = Math.ceil(Math.max(0, this.timeLeft));
        this.ring.set(head.x, this.gy[0] + 0.06, head.z, 2.2 + Math.sin(this.game.time * 5) * 0.35);
        this.ring.setVisible(true);
        this.beacon.setTRS(head.x, this.gy[0], head.z, 1.4, 18, 1.4);
        this.beacon.setVisible(true);
        this.setHud('RAM THE FIRST CAN - ' + secs + 's left' + (veh ? '' : ' - GET BACK IN YOUR CAR'));
        return;
      }
    }
    if (this.phase === 'chaining') {
      this.acc += d;
      if (this.acc >= 1) { this.acc = 0; this.stepChain(); }
      if ((this.phase as string) === 'idle') return;
      const head = this.pos[this.nextIdx] ?? this.pos[0];
      this.blip.x = head.x; this.blip.z = head.z; this.blip.color = '#ff2d78'; this.blip.size = 11;
      this.game.frameBlips.push(this.blip);
      this.ring.set(head.x, this.gy[this.nextIdx] + 0.06, head.z, 2.2 + Math.sin(this.game.time * 5) * 0.35);
      this.ring.setVisible(true);
      this.beacon.setTRS(head.x, this.gy[this.nextIdx], head.z, 1.4, 18, 1.4);
      this.beacon.setVisible(true);
      this.setHud('CHAIN x' + this.chain + ' - ' + this.chain + '/' + TOTAL + ' cars repainted - ' + Math.ceil(Math.max(0, this.timeLeft)) + 's left');
    }
  }

  busy(): boolean { return this.phase !== 'idle'; }

  debug() {
    return {
      active: this.phase !== 'idle', phase: this.phase, visible: this.group.visible, chain: this.chain, total: TOTAL,
      timeLeft: Math.max(0, Math.round(this.timeLeft * 10) / 10), wins: this.wins, bestChain: this.bestChain,
      targets: this.targets.length, painted: this.painted.length, open: this.openHours(), x: CX, z: CZ,
    };
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }
  private load() { try { const s = JSON.parse(localStorage.getItem('havocbay-paint-chain') ?? '{}'); this.wins = Number(s.wins) || 0; this.bestChain = Number(s.bestChain) || 0; } catch { this.wins = 0; } }
  private save() { try { localStorage.setItem('havocbay-paint-chain', JSON.stringify({ wins: this.wins, bestChain: this.bestChain })); } catch { /* private mode */ } }

  dispose() {
    this.disposed = true;
    this.phase = 'idle';
    this.restorePainted();
    for (const c of this.spawned) { if (!c.destroyed && this.game.player.vehicle !== c) { try { this.game.removeVehicle(c); } catch { /* already gone */ } } }
    this.spawned.length = 0; this.targets.length = 0;
    try { this.cans.dispose(); this.discs.dispose(); this.ring.remove(); this.beacon.remove(); } catch { /* already gone */ }
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).paintChainRampage;
  }
}

import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { prop } from '../render/PropInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';

const CX = 82, CZ = 31, NEAR = 300; // start 20 m north along the east sidewalk
const LANE_X = CX - 6.4; // northbound lane (forward +z), 6.4 m off the road centre
const RUN_S = 240, HOLD_S = 1.5, DRAFT_GAP = 3, BREAK_GAP = 5, GATE_PAY_KMH = 30;
const GATES = [31, 71, 111, 151, 191].map((z) => ({ x: LANE_X, z })); // shifted with CZ
const KINDS = ['sports', 'sedan', 'muscle', 'suv', 'van', 'taxi'].filter((k) => k in VEHICLE_SPECS);
const _fwd = new THREE.Vector3(), _rel = new THREE.Vector3(), _lat = new THREE.Vector3(), _along = new THREE.Vector3(), _m = new THREE.Matrix4(), _s = new THREE.Matrix4();

export class DraftStealer implements System {
  static anchor = { x: CX, z: CZ, r: 140 };
  private group = new THREE.Group();
  private rings: InstHandle[] = [];
  private cones!: InstBatch;
  private blip: Blip = { x: LANE_X, z: GATES[0].z, color: '#35e0ff', size: 10 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private gate = 0;
  private timeLeft = 0;
  private bank = 0; // stolen speed, km/h
  private streak = 0;
  private draftHold = 0;
  private inDraft = false;
  private wasDrafting = false;
  private stolenFrom: Vehicle | null = null;
  private checkAcc = 0;
  private cars: Vehicle[] = [];
  private fallback: THREE.Mesh[] = [];
  private fallbackZ: number[] = [];
  private best = 0;
  private arch: THREE.Group | null = null;

  constructor(private game: Game) {
    (game as any).draftStealer = this;
    try { this.best = Number(JSON.parse(localStorage.getItem('havocbay-draft') ?? '{}').best) || 0; } catch { /* first run */ }
    this.group.name = 'draft-stealer';
    this.group.userData.hero = true;
    game.gfx.scene.add(this.group);
    this.build();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#7df0ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
  }

  private build() {
    const arch = props.add(this.group, 'gantry', { x: CX, z: CZ, text: 'DRAFT GATES', color: 0x35e0ff });
    arch.userData.noBatch = true; arch.visible = false; this.arch = arch;
    props.add(this.group, 'neon', { x: CX + 11, y: 4.2, z: CZ, rotY: -Math.PI / 2, text: 'DRAFT GATES', color: 0x35e0ff });
    props.add(this.group, 'lamp', { x: CX + 11, z: CZ - 6 });
    props.add(this.group, 'lamp', { x: CX + 11, z: CZ + 8 });
    props.add(this.group, 'crates', { x: CX + 11.5, z: CZ - 2.5, rotY: 0.2 });
    props.add(this.group, 'barrels', { x: CX + 11.5, z: CZ + 4.5, rotY: -0.3 });
    props.add(this.group, 'stall', { x: CX + 11, z: CZ + 12, rotY: -Math.PI / 2, text: 'DRAFT CREW', color: 0x35e0ff });
    for (const g of GATES) {
      this.rings.push(inst.add('ring', { x: g.x, y: 0.06, z: g.z, scale: 4.2, color: 0x35e0ff, owner: this.group }));
      this.rings.push(inst.add('hoop', { x: g.x, y: 2.6, z: g.z, scale: 4, rotY: 0, color: 0x35e0ff, owner: this.group }));
    }
    this.cones = inst.batch(prop('coneUnit'), 20, { owner: this.group, color: 0xff7a1a });
    let i = 0;
    for (const g of GATES) {
      for (const dx of [-4.6, 4.6]) for (const dz of [-3.4, 3.4]) {
        if (i >= 20) break;
        _m.makeTranslation(g.x + dx, 0, g.z + dz);
        _m.multiply(_s.makeScale(0.45, 1.1, 0.45));
        this.cones.setMatrixAt(i, _m); i++;
      }
    }
    // road: only during a run - gate rings, hoops and cones sit in the lane, so stay hidden while idle
    for (const r of this.rings) r.setVisible(false);
    this.cones.visible = false;
  }

  private setGatesVisible(v: boolean) {
    for (const r of this.rings) r.setVisible(v);
    if (this.cones) this.cones.visible = v;
  }

  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= 11 && h < 19; }

  private start() {
    if (this.active || !this.open()) return;
    this.active = true; this.gate = 0; this.timeLeft = RUN_S; this.bank = 0; this.streak = 0;
    this.draftHold = 0; this.inDraft = false; this.wasDrafting = false; this.stolenFrom = null;
    if (this.arch) this.arch.visible = true;
    this.setGatesVisible(true);
    this.spawnTraffic();
    this.game.bus.emit('mission', { kind: 'start', id: 'draft-stealer', text: 'Tailgate 5 draft gates' });
    this.game.hud.toast('DRAFT RUN', 'Tailgate a faster car, hold 1.5 s, steal its speed');
  }

  private spawnTraffic() {
    const gv: any = this.game as any;
    if (typeof gv.spawnVehicle === 'function' && KINDS.length) {
      for (let i = 0; i < 6; i++) {
        const v = gv.spawnVehicle(KINDS[i % KINDS.length], new THREE.Vector3(LANE_X, 0.9, 64 + i * 38), 0, [0xd81f3a, 0x2a6fd8, 0xffc81a, 0x22c55e, 0xe8e8e8, 0x7a4fd8][i]);
        if (v) { v.input.handbrake = false; this.cars.push(v); try { gv.traffic?.adopt?.(v); } catch { /* car rolls on */ } }
      }
    } else if (typeof gv.spawnVehicle !== 'function') {
      this.buildFallbackCars();
    }
  }

  private buildFallbackCars() {
    const cols = [0xd81f3a, 0x2a6fd8, 0xffc81a, 0x22c55e];
    for (let i = 0; i < 4; i++) {
      const body = new THREE.BoxGeometry(1.8, 0.6, 4.4).toNonIndexed(); body.translate(0, 0.6, 0);
      const cab = new THREE.BoxGeometry(1.6, 0.55, 2).toNonIndexed(); cab.translate(0, 1.15, -0.3);
      const geo = mergeGeometries([body, cab], false); body.dispose(); cab.dispose();
      if (!geo) continue;
      const mesh = new THREE.Mesh(geo, mats.std({ color: cols[i], roughness: 0.4, metalness: 0.5 }));
      mesh.position.set(LANE_X, 0, 60 + i * 40); mesh.castShadow = false;
      this.group.add(mesh); this.fallback.push(mesh); this.fallbackZ.push(mesh.position.z);
    }
  }

  private stop(ok: boolean, reason = '') {
    if (!this.active) return;
    this.active = false;
    if (this.arch) this.arch.visible = false;
    this.setGatesVisible(false);
    for (const c of this.cars) if (!c.destroyed && this.game.player.vehicle !== c) { try { this.game.removeVehicle(c); } catch { /* gone */ } }
    this.cars.length = 0;
    for (const m of this.fallback) { this.group.remove(m); m.geometry.dispose(); }
    this.fallback.length = 0; this.fallbackZ.length = 0;
    this.setHud('');
    this.game.bus.emit('mission', { kind: ok ? 'pass' : 'fail', id: 'draft-stealer', text: reason || 'Draft run ended' });
  }

  private draftCheck() {
    const gv: any = this.game as any;
    const pv = this.game.player.vehicle;
    const pSpeed = pv ? Math.abs(pv.speed) * 3.6 : 0;
    const pp = this.game.player.position;
    let bestGap = Infinity, found = false;
    this.inDraft = false;
    const scan = (cx: number, cz: number, cyaw: number, cSpeed: number) => {
      _rel.set(cx - pp.x, 0, cz - pp.z);
      _fwd.set(Math.sin(cyaw), 0, Math.cos(cyaw));
      const behind = -_rel.dot(_fwd);
      _along.copy(_fwd).multiplyScalar(_rel.dot(_fwd));
      _lat.copy(_rel).sub(_along);
      const gap = behind - 2.2;
      if (behind > 0 && gap < bestGap) bestGap = gap;
      if (behind > 0 && gap >= 0 && gap <= DRAFT_GAP && _lat.length() <= 2.6 && cSpeed > pSpeed + 2) found = true;
    };
    if (Array.isArray(gv.vehicles)) {
      for (const v of gv.vehicles as Vehicle[]) {
        if (!v || v === pv || v.destroyed) continue;
        const pos = v.position; scan(pos.x, pos.z, v.yaw ?? 0, Math.abs(v.speed) * 3.6);
      }
    }
    for (let i = 0; i < this.fallback.length; i++) scan(this.fallback[i].position.x, this.fallback[i].position.z, 0, 28 * 3.6);
    this.inDraft = found;
    if (this.wasDrafting && !this.inDraft && bestGap > BREAK_GAP) {
      this.streak = 0; this.draftHold = 0; this.timeLeft = Math.max(0, this.timeLeft - 10);
      this.game.hud.toast('STREAK BROKEN', 'Gap over 5 m - 10 s lost');
    }
    this.wasDrafting = this.inDraft;
    if (!this.inDraft) { this.draftHold = 0; this.stolenFrom = null; }
  }

  update(dt: number) {
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const near = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < NEAR * NEAR;
    this.group.visible = near;
    if (!near) return;
    const h = this.game.gfx.timeOfDay;
    for (let i = 0; i < this.rings.length; i += 2) {
      const done = i / 2 < this.gate;
      this.rings[i].setColor(done ? 0x3cdc5a : 0x35e0ff);
      this.rings[i + 1].setColor(done ? 0x3cdc5a : 0x35e0ff);
    }
    if (!this.active) {
      this.setHud('');
      if (this.open() && !this.game.dead && (h >= 11 && h < 19)) {
        const p = this.game.player.position;
        if ((p.x - CX) ** 2 + (p.z - CZ) ** 2 < 100) {
          (this.game as any).interact?.offer({
            id: 'draft-stealer-start', x: CX, y: 1, z: CZ, r: 10, priority: 3, vehicleOk: true,
            label: `Start draft run - 5 gates, ${PAY.job} dollars each`,
            act: () => this.start(),
          });
        }
      }
      return;
    }
    this.timeLeft -= d;
    if (this.timeLeft <= 0) { this.stop(false, 'Time up'); return; }
    this.bank = Math.max(0, this.bank * (1 - 0.2 * d));
    this.checkAcc += d;
    if (this.checkAcc >= 0.1) { this.checkAcc = 0; this.draftCheck(); }
    if (this.inDraft) {
      this.draftHold += d;
      if (this.draftHold >= HOLD_S) {
        const pv = this.game.player.vehicle;
        const pSpeed = pv ? Math.abs(pv.speed) * 3.6 : 0;
        if (this.bank < Math.max(pSpeed + 15, this.streak ? 45 : 35)) this.bank = Math.min(120, Math.max(this.bank + 18, pSpeed + 18));
        this.streak++;
        this.draftHold = 0;
        (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5 });
        this.game.hud.toast('DRAFT STOLEN', `Speed bank ${Math.round(this.bank)} km/h - streak ${this.streak}`);
      }
    }
    for (let i = 0; i < this.fallback.length; i++) { this.fallbackZ[i] += 28 * d; if (this.fallbackZ[i] > 240) this.fallbackZ[i] = -20; this.fallback[i].position.z = this.fallbackZ[i]; }
    const g = GATES[this.gate];
    const p = this.game.player.position;
    if (g && (p.x - g.x) ** 2 + (p.z - g.z) ** 2 < 20) {
      if (this.bank > GATE_PAY_KMH) { this.game.bus.emit('cash', { amount: PAY.job, reason: 'draft gate' }); this.game.hud.toast('GATE BANKED', `+${PAY.job} dollars at ${Math.round(this.bank)} km/h`); }
      else this.game.hud.toast('BANK TOO LOW', 'Need over 30 km/h to pay a gate');
      this.gate++;
      if (this.gate >= GATES.length) {
        this.game.bus.emit('cash', { amount: PAY.gig, reason: 'draft gig' });
        this.best = Math.max(this.best, this.streak);
        try { localStorage.setItem('havocbay-draft', JSON.stringify({ best: this.best })); } catch { /* private */ }
        this.stop(true, 'All 5 draft gates banked');
        return;
      }
      this.blip.x = GATES[this.gate].x; this.blip.z = GATES[this.gate].z;
    }
    const mm = Math.floor(this.timeLeft / 60), ss = Math.floor(this.timeLeft % 60);
    this.setHud(`DRAFT bank ${Math.round(this.bank)} km/h - gate ${this.gate}/5 - streak ${this.streak} - ${mm}:${String(ss).padStart(2, '0')}`);
    this.game.frameBlips.push(this.blip);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  busy(): boolean { return this.active; }
  debug() {
    return { active: this.active, visible: this.group.visible, bank: Math.round(this.bank), gate: this.gate, streak: this.streak, timeLeft: Math.round(this.timeLeft), open: this.open(), cars: this.cars.length };
  }

  dispose() {
    this.disposed = true;
    if (this.active) { for (const c of this.cars) if (!c.destroyed && this.game.player.vehicle !== c) { try { this.game.removeVehicle(c); } catch { /* gone */ } } this.cars.length = 0; }
    for (const m of this.fallback) { this.group.remove(m); m.geometry.dispose(); }
    this.fallback.length = 0;
    for (const r of this.rings) r.remove();
    this.rings.length = 0;
    this.cones?.dispose();
    this.hud?.remove();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh && !m.userData.prop) m.geometry.dispose(); });
    delete (this.game as any).draftStealer;
  }
}

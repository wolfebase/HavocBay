/**
 * S2560 - Combine Threshing Duel: steal the rows back.
 * The fun is rows that fight back: a rival combine harvests the row you
 * are on and the wheat regrows behind you, so you chase the rival across
 * the field instead of clearing it once. East farm field at (1311, 1),
 * open 08:00-17:00. Pay PAY.petty to enter, 4 minutes, W/S drives and
 * A/D steers the player combine into a gold row ring to bank PAY.petty.
 * All 4 distinct rows pays PAY.gig, with no row stolen PAY.score. A row
 * the rival steals costs PAY.petty.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge, takeUpTo } from '../core/Wallet';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';

const CX = 1311, CZ = 1;
const NEAR = 300;
const OPEN_FROM = 8, OPEN_TO = 17;
const TIME_LIMIT = 240;
const HARVEST_R = 5.5;
const PLAYER_DWELL = 1.0;
const RIVAL_DWELL = 1.2;
const REGROW = 28;
const COMBINE_KIND = 'tractor' in VEHICLE_SPECS ? 'tractor' : 'truck' in VEHICLE_SPECS ? 'truck' : 'van';
const STALL = { x: 1297, z: -13 };
const ROWS: { x: number; z: number }[] = [
  { x: 1288, z: -28 }, { x: 1306, z: -28 }, { x: 1288, z: 28 }, { x: 1306, z: 28 },
];
const GOLD = 0xffd23f, STUBBLE = 0x9aa37a, STOLEN = 0xff4433, HUNT = 0xff8a1e;

const _c = new THREE.Color();
const _m = new THREE.Matrix4();
const _v = new THREE.Vector3();

interface Row { x: number; z: number; state: 'standing' | 'banked' | 'stolen'; regrow: number; progress: number; rivalProgress: number; dirty: boolean }

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count;
  const c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
function flat(g: THREE.BufferGeometry): THREE.BufferGeometry {
  if (g.index) { const n = g.toNonIndexed(); g.dispose(); n.deleteAttribute('uv'); return n; }
  g.deleteAttribute('uv'); return g;
}

export class CombineThreshingDuel implements System {
  static anchor = { x: CX, z: CZ, r: 110 };
  private group = new THREE.Group();
  private disposed = false;
  private base = 18.3;
  private active = false;
  private playerCar: Vehicle | null = null;
  private rivalCar: Vehicle | null = null;
  private rings: InstBatch | null = null;
  private rows: Row[] = ROWS.map((r) => ({ ...r, state: 'standing', regrow: 0, progress: 0, rivalProgress: 0, dirty: true }));
  private bankedOnce = new Set<number>();
  private stolen = 0;
  private timeLeft = TIME_LIMIT;
  private rivalTarget = -1;
  private blip: Blip = { x: STALL.x, z: STALL.z, color: '#ffd23f', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';

  constructor(private game: Game) {
    (game as any).combineThreshingDuel = this;
    this.group.name = 'combine-threshing-duel';
    try { const y = game.city.heightAt(CX, CZ); if (Number.isFinite(y)) this.base = y; } catch { /* flat fallback */ }
    this.buildField();
    props.add(this.group, 'stall', { x: STALL.x, z: STALL.z, rotY: Math.PI, text: 'THRESHING\nDUEL', color: 0xffb020 });
    props.add(this.group, 'lamp', { x: STALL.x + 4, z: STALL.z - 3, color: 0xffd98a });
    props.add(this.group, 'floodlight', { x: 1280, z: -38, rotY: 0.6, color: 0xffd98a });
    props.add(this.group, 'gantry', { x: 1288, z: 40, rotY: Math.PI / 2, text: 'THRESHING', color: 0xffb020 });
    props.add(this.group, 'crates', { x: STALL.x - 4, z: STALL.z - 2, rotY: 0.3, color: 0xd8a03c });
    props.add(this.group, 'barrels', { x: STALL.x + 4.5, z: STALL.z + 1, rotY: -0.2, color: 0x2f7ad8 });
    this.rings = inst.batch('ring', ROWS.length, { owner: this.group, base: new THREE.Matrix4().makeScale(6, 6, 6) });
    for (let i = 0; i < ROWS.length; i++) {
      _m.makeTranslation(ROWS[i].x, this.ground(ROWS[i].x, ROWS[i].z) + 0.06, ROWS[i].z);
      this.rings.setMatrixAt(i, _m);
      this.rings.setColorAt(i, _c.setHex(GOLD));
    }
    try {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      this.game.hud.region('bc').appendChild(this.hud);
    } catch { this.hud = null; }
    this.game.gfx.scene.add(this.group);
    this.spawnCars();
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
  }

  debug() {
    return { active: this.active, visible: this.group.visible, rows: this.bankedOnce.size, stolen: this.stolen, timeLeft: Math.round(Math.max(0, this.timeLeft)), open: this.open(), playerCar: !!this.playerCar, rivalCar: !!this.rivalCar };
  }

  busy(): boolean { return this.active; }

  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= OPEN_FROM && h < OPEN_TO; }

  private ground(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* flat fallback */ }
    return this.base;
  }

  private buildField() {
    const parts: THREE.BufferGeometry[] = [];
    const patch = (x: number, z: number, w: number, d: number, hex: number) => {
      const g = new THREE.BoxGeometry(w, 0.1, d);
      g.translate(x, this.ground(x, z) + 0.05, z);
      parts.push(tint(flat(g), hex));
    };
    patch(1297, 0, 62, 88, 0x9a7d4e);          // field bed, roads stay clear at the edges
    for (const r of ROWS) {
      patch(r.x, r.z, 13, 13, 0xd8a83c);       // standing wheat under each ring
      patch(r.x, r.z - 9, 13, 2, 0x7d6a45);
      patch(r.x, r.z + 9, 13, 2, 0x7d6a45);
    }
    patch(STALL.x, STALL.z, 10, 8, 0x6b5136);  // headland by the stall
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.95 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
  }

  private spawnCars() {
    if (!this.playerCar || this.playerCar.destroyed) {
      try {
        this.playerCar = this.game.spawnVehicle(COMBINE_KIND, new THREE.Vector3(STALL.x, this.ground(STALL.x, STALL.z) + 1, STALL.z - 6), 0, 0xffb020);
        this.playerCar.input.handbrake = true;
      } catch { this.playerCar = null; }
    }
    if (!this.rivalCar || this.rivalCar.destroyed) {
      try {
        this.rivalCar = this.game.spawnVehicle(COMBINE_KIND, new THREE.Vector3(1326, this.ground(1326, 28) + 1, 28), Math.PI, 0x2f7ad8);
        this.rivalCar.input.handbrake = true;
      } catch { this.rivalCar = null; }
    }
  }

  private park(v: Vehicle | null) {
    if (!v || v.destroyed) return;
    v.input.throttle = 0; v.input.steer = 0; v.input.handbrake = true;
  }

  private start() {
    if (this.active || this.disposed) return;
    if (!this.open()) { this.game.hud.toast('FIELD CLOSED', 'Threshing duel runs 08:00 to 17:00'); return; }
    if (!charge(this.game, PAY.petty, 'threshing duel entry')) { this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars to enter`); return; }
    this.spawnCars();
    if (!this.playerCar || !this.rivalCar) { this.game.hud.toast('NO COMBINES', 'Try again in a moment'); return; }
    this.active = true;
    this.timeLeft = TIME_LIMIT;
    this.bankedOnce.clear(); this.stolen = 0; this.rivalTarget = -1;
    for (const r of this.rows) { r.state = 'standing'; r.regrow = 0; r.progress = 0; r.rivalProgress = 0; r.dirty = true; }
    this.park(this.rivalCar);
    this.game.bus.emit('mission', { kind: 'start', id: 'combine-threshing-duel', text: 'Harvest 4 rows before the rival steals them' });
    this.game.hud.toast('DUEL STARTED', `Harvest 4 rows in 4 minutes - rival steals cost ${PAY.petty} dollars`);
    this.sound('confirmation_001.ogg');
  }

  stop() {
    if (!this.active) return;
    this.active = false;
    this.park(this.rivalCar);
    for (const r of this.rows) { r.state = 'standing'; r.regrow = 0; r.progress = 0; r.rivalProgress = 0; r.dirty = true; }
    this.setHud('');
    this.game.bus.emit('mission', { kind: 'fail', id: 'combine-threshing-duel' });
    this.game.hud.toast('DUEL ENDED', 'The rival takes the field');
  }

  private finish(ok: boolean, why: string) {
    if (!this.active) return;
    this.active = false;
    this.park(this.rivalCar);
    for (const r of this.rows) { r.state = 'standing'; r.regrow = 0; r.progress = 0; r.rivalProgress = 0; r.dirty = true; }
    if (ok) {
      const clean = this.stolen === 0;
      const award = clean ? PAY.score : PAY.gig;
      this.game.bus.emit('mission', { kind: 'pass', id: 'combine-threshing-duel' });
      this.game.bus.emit('cash', { amount: award, reason: 'threshing duel' });
      this.game.hud.toast(clean ? 'FLAWLESS FIELD' : 'FIELD TAKEN', `+${award} dollars${clean ? ' - no row stolen' : ` - ${this.stolen} stolen`}`);
      this.sound('bong_001.ogg', 0.7);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'combine-threshing-duel' });
      this.game.hud.toast('DUEL LOST', why);
      this.sound('error_001.ogg', 0.6);
    }
    this.setHud('');
  }

  private syncRings() {
    if (!this.rings) return;
    for (let i = 0; i < this.rows.length; i++) {
      const r = this.rows[i];
      if (!r.dirty) continue;
      r.dirty = false;
      const isTarget = this.active && this.rivalTarget === i && r.state === 'standing';
      this.rings.setColorAt(i, _c.setHex(r.state === 'stolen' ? STOLEN : r.state === 'banked' ? STUBBLE : isTarget ? HUNT : GOLD));
    }
    this.rings.instanceMatrix.needsUpdate = true;
  }

  private playerHarvest(d: number) {
    const v = this.playerCar;
    if (!v || this.game.player.vehicle !== v) return;
    for (let i = 0; i < this.rows.length; i++) {
      const r = this.rows[i];
      if (r.state !== 'standing') { r.progress = 0; continue; }
      const dx = v.position.x - r.x, dz = v.position.z - r.z;
      if (dx * dx + dz * dz < HARVEST_R * HARVEST_R) {
        r.progress += d;
        if (r.progress >= PLAYER_DWELL) {
          r.progress = 0; r.state = 'banked'; r.regrow = REGROW; r.dirty = true;
          const first = !this.bankedOnce.has(i);
          this.bankedOnce.add(i);
          this.game.bus.emit('cash', { amount: PAY.petty, reason: 'row harvested' });
          this.game.hud.toast(`ROW ${i + 1} BANKED`, `+${PAY.petty} dollars - rival is coming for it`);
          this.sound('bong_001.ogg', 0.6);
          this.rivalTarget = i; // rival hunts the regrowth of the row you just took
          if (this.bankedOnce.size >= 4) { this.finish(true, ''); return; }
        }
      } else r.progress = Math.max(0, r.progress - d * 2);
    }
  }

  private rivalTargetPick() {
    // Prefer the row the player just banked once it regrows; else nearest standing row.
    if (this.rivalTarget >= 0 && this.rows[this.rivalTarget].state === 'standing') return;
    let best = -1, bestD = Infinity;
    const v = this.rivalCar;
    for (let i = 0; i < this.rows.length; i++) {
      if (this.rows[i].state !== 'standing') continue;
      const d = v ? (v.position.x - this.rows[i].x) ** 2 + (v.position.z - this.rows[i].z) ** 2 : 0;
      if (d < bestD) { bestD = d; best = i; }
    }
    if (best !== this.rivalTarget) { this.rivalTarget = best; for (const r of this.rows) r.dirty = true; }
  }

  private steerRival(d: number) {
    const v = this.rivalCar;
    if (!v || v.destroyed) return;
    this.rivalTargetPick();
    const t = this.rivalTarget >= 0 ? this.rows[this.rivalTarget] : null;
    if (!t) { this.park(v); return; }
    const dx = t.x - v.position.x, dz = t.z - v.position.z;
    const dist = Math.hypot(dx, dz);
    if (dist < HARVEST_R) {
      v.input.throttle = 0; v.input.steer = 0; v.input.handbrake = false;
      t.rivalProgress += d;
      if (t.rivalProgress >= RIVAL_DWELL && t.state === 'standing') {
        t.rivalProgress = 0; t.state = 'stolen'; t.regrow = REGROW; t.dirty = true;
        this.stolen++;
        const took = takeUpTo(this.game, PAY.petty, 'row stolen');
        this.game.hud.toast(`ROW ${this.rows.indexOf(t) + 1} STOLEN`, `Rival took it - ${took} dollars. Chase him back!`);
        this.sound('error_001.ogg', 0.6);
        this.rivalTarget = -1;
        for (const r of this.rows) r.dirty = true;
      }
      return;
    }
    t.rivalProgress = Math.max(0, t.rivalProgress - d * 2);
    const off = Math.atan2(dx, dz) - v.yaw;
    v.input.steer = Math.max(-1, Math.min(1, -Math.atan2(Math.sin(off), Math.cos(off)) * 1.6));
    v.input.throttle = Math.abs(v.speed) > 11 ? 0 : 0.9;
    v.input.handbrake = false;
  }

  private sound(name: string, vol = 0.5) {
    try { (this.game as any).audio?.play(`/assets/audio/kenney-interface-sounds/${name}`, { volume: vol, position: _v.set(CX, this.base + 1, CZ) }); } catch { /* no audio */ }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { this.setHud(''); return; }
    const d = Math.min(dt, 0.05);
    const p = this.game.player.position;
    const nearStall = (p.x - STALL.x) ** 2 + (p.z - STALL.z) ** 2 < 49;
    if (!this.disposed && !this.game.dead && this.open() && !this.active && nearStall) {
      (this.game as any).interact?.offer({
        id: 'combine-threshing-duel', x: STALL.x, y: this.ground(STALL.x, STALL.z) + 1, z: STALL.z, r: 6,
        priority: 3, vehicleOk: true, label: `Threshing duel - ${PAY.petty} dollars entry`,
        act: () => this.start(),
      });
    }
    if (this.open() && !this.game.dead) this.game.frameBlips.push(this.blip);
    if (!this.active) {
      if (this.open() && nearStall) this.setHud(`THRESHING DUEL - drive the combine into a gold ring - ${PAY.petty} dollars entry`);
      else this.setHud('');
      if (!this.playerCar || this.playerCar.destroyed || !this.rivalCar || this.rivalCar.destroyed) this.spawnCars();
      this.syncRings();
      return;
    }
    if (!this.open()) { this.stop(); return; }
    this.timeLeft -= d;
    if (this.timeLeft <= 0) { this.finish(false, `Time up - only ${this.bankedOnce.size} of 4 rows banked`); return; }
    for (const r of this.rows) {
      if (r.state === 'standing') continue;
      r.regrow -= d;
      if (r.regrow <= 0) { r.state = 'standing'; r.progress = 0; r.rivalProgress = 0; r.dirty = true; }
    }
    this.playerHarvest(d);
    if (this.active) this.steerRival(d);
    this.syncRings();
    const inRing = this.rows.some((r) => r.state === 'standing' && r.progress > 0);
    this.setHud(`ROWS ${this.bankedOnce.size}/4 - stolen ${this.stolen} - ${Math.ceil(this.timeLeft)}s${inRing ? ' - HARVESTING' : ' - chase the gold rings'}`);
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.setHud('');
    this.hud?.remove(); this.hud = null;
    if (this.playerCar && !this.playerCar.destroyed && this.game.player.vehicle !== this.playerCar) {
      try { this.game.removeVehicle(this.playerCar); } catch { /* gone */ }
    }
    this.playerCar = null;
    if (this.rivalCar && !this.rivalCar.destroyed && this.game.player.vehicle !== this.rivalCar) {
      try { this.game.removeVehicle(this.rivalCar); } catch { /* gone */ }
    }
    this.rivalCar = null;
    this.rings?.dispose(); this.rings = null;
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh && m.geometry) { try { m.geometry.dispose(); } catch { /* shared prop geometry */ } } });
    delete (this.game as any).combineThreshingDuel;
  }
}

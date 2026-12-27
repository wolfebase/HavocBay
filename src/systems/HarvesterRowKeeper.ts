/**
 * S2079 - Harvester Row Keeper: stay in the crop, lose the crop.
 * Country field in the flat farmland at CX=1030, CZ=170 (ground 3-5 m).
 * The fun is a header that eats only straight rows: steer by the crop line,
 * not the road. Drift off the row and the header chews dirt and pays nothing
 * (10 s). Reach the end line in the wrong row and that row is missed (10 s).
 * Clear all 4 rows (serpentine, so you turn at each end) in 5 minutes: PAY.job.
 * Hours 09:00-18:00. Rows run north-south; every strip is a short piece
 * (10 m or less) placed at city.heightAt + 0.05 and tilted between the
 * heights at its two ends, so nothing floats or sinks on the ground.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';

const CX = 1030, CZ = 170;
const NEAR = 300;
const OPEN_FROM = 9, OPEN_TO = 18;
const TIME_LIMIT = 300;
const ROWS_X = [1034, 1041.5, 1049, 1056.5];
const Z_SOUTH = 225, Z_NORTH = 115;          // row ends (110 m each)
const SEGS = 11;                              // 10 m segments per row
const ROW_HALF = 1.7;                         // header half-width tolerance
const FIELD_X0 = 1030, FIELD_X1 = 1060;
const FIELD_CX = (FIELD_X0 + FIELD_X1) / 2;
const HARVESTER_KIND = 'tractor' in VEHICLE_SPECS ? 'tractor' : 'truck' in VEHICLE_SPECS ? 'truck' : 'van' in VEHICLE_SPECS ? 'van' : 'sedan';
const CROP = 0xd8a83c, STUBBLE = 0x8a6b3a, DIRT = 0x6b5136;

const _m = new THREE.Matrix4();
const _c = new THREE.Color();
const _v = new THREE.Vector3();
const _q = new THREE.Quaternion();
const _p = new THREE.Vector3();
const _one = new THREE.Vector3(1, 1, 1);
const _xAxis = new THREE.Vector3(1, 0, 0);

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count;
  const c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
const flat = (g: THREE.BufferGeometry) => {
  if (g.index) { const n = g.toNonIndexed(); g.dispose(); n.deleteAttribute('uv'); return n; }
  g.deleteAttribute('uv'); return g;
};
function part(g: THREE.BufferGeometry, x: number, y: number, z: number, hex: number) {
  g.translate(x, y, z); return tint(flat(g), hex);
}

export class HarvesterRowKeeper implements System {
  static anchor = { x: CX, z: CZ, r: 150 };
  private group = new THREE.Group();
  private disposed = false;
  private base = 0;
  private active = false;
  private harvester: Vehicle | null = null;
  private fallback: THREE.Mesh | null = null;
  private rows: InstBatch | null = null;
  private startRing!: InstHandle;
  private endBeam!: InstHandle;
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private timeLeft = TIME_LIMIT;
  private rowIdx = 0;
  private done: boolean[] = [false, false, false, false];
  private missed: boolean[] = [false, false, false, false];
  private cleared = 0;
  private harvested: boolean[] = []; // SEGS * 4
  private furthest = 0;              // distance along current row, metres
  private prevX = 0; private prevZ = 0;
  private checkAcc = 0;
  private dirtCd = 0;
  private state = '';

  constructor(private game: Game) {
    (game as any).harvesterRowKeeper = this;
    this.group.name = 'harvester-row-keeper';
    try { const y = game.city.heightAt(CX, CZ); if (Number.isFinite(y)) this.base = y; } catch { /* flat fallback */ }
    this.buildField();
    this.buildRows();
    // dressing on the south headland / west strip, off the rows (Props read
    // the ground themselves; the field is clear of every road line)
    props.add(this.group, 'gantry', { x: FIELD_CX, z: Z_SOUTH + 9, rotY: Math.PI, text: 'HARVEST', color: 0xffb020 });
    props.add(this.group, 'crates', { x: FIELD_X0 - 1.5, z: Z_SOUTH + 7, rotY: 0.3, color: 0xd8a03c });
    props.add(this.group, 'barrels', { x: FIELD_X0 - 1.5, z: Z_SOUTH - 7, rotY: -0.2, color: 0x2f7ad8 });
    props.add(this.group, 'lamp', { x: FIELD_X0 - 1.5, z: Z_SOUTH + 6, color: 0xffd98a });
    props.add(this.group, 'cones', { x: FIELD_X1 + 1.5, z: Z_SOUTH + 7, rotY: -Math.PI / 2, color: 0xff8a1e });
    this.startRing = inst.add('ring', { x: ROWS_X[0], y: this.ground(ROWS_X[0], Z_SOUTH) + 0.06, z: Z_SOUTH, scale: 2.4, color: 0xffd23f, owner: this.group });
    this.endBeam = inst.add('beam', { x: ROWS_X[0], y: this.ground(ROWS_X[0], Z_NORTH), z: Z_NORTH, sx: 2, sy: 9, sz: 2, color: 0x3cdc5a, owner: this.group });
    try {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      this.game.hud.region('bc').appendChild(this.hud);
    } catch { this.hud = null; }
    this.game.gfx.scene.add(this.group);
    this.spawnHarvester();
  }

  debug() {
    return { active: this.active, visible: this.group.visible, row: this.rowIdx + 1, cleared: this.cleared, missed: this.missed.filter(Boolean).length, timeLeft: Math.round(Math.max(0, this.timeLeft)), open: this.open(), state: this.state };
  }

  busy(): boolean { return this.active; }

  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= OPEN_FROM && h < OPEN_TO; }

  private ground(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* flat fallback */ }
    return this.base;
  }

  // One short (<= 10 m) north-south strip: bottom 0.05 m above the ground at
  // both ends, tilted by the ground heights at its two ends. All strips are
  // merged into a single mesh, so the whole field is one draw call.
  private strip(w: number, thick: number, len: number, x: number, zc: number, hex: number): THREE.BufferGeometry {
    const h0 = this.ground(x, zc - len / 2), h1 = this.ground(x, zc + len / 2);
    const g = new THREE.BoxGeometry(w, thick, len);
    g.rotateX(-Math.atan2(h1 - h0, len));
    g.translate(x, (h0 + h1) / 2 + 0.05 + thick / 2, zc);
    return tint(flat(g), hex);
  }

  private buildField() {
    const parts: THREE.BufferGeometry[] = [];
    for (let s = 0; s < SEGS; s++) {
      const zc = Z_SOUTH - 5 - s * 10; // 220 down to 120, 10 m pieces
      parts.push(this.strip(FIELD_X1 - FIELD_X0, 0.12, 10, FIELD_CX, zc, 0x9a7d4e));
      parts.push(this.strip(3.4, 0.08, 10, FIELD_X0 + 0.6, zc, 0x7d6a45));
      for (let i = 0; i < ROWS_X.length; i++) parts.push(this.strip(1.2, 0.08, 10, ROWS_X[i] + 3.75, zc, 0x5a4630));
    }
    parts.push(this.strip(FIELD_X1 - FIELD_X0, 0.08, 8, FIELD_CX, Z_SOUTH + 4, DIRT));
    parts.push(this.strip(FIELD_X1 - FIELD_X0, 0.08, 8, FIELD_CX, Z_NORTH - 4, DIRT));
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.95 }));
    mesh.castShadow = false; mesh.receiveShadow = true; mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
  }

  private buildRows() {
    this.harvested = new Array(ROWS_X.length * SEGS).fill(false);
    this.rows = inst.batch('box', ROWS_X.length * SEGS, { owner: this.group, base: new THREE.Matrix4().makeScale(3.2, 0.45, 10) });
    for (let r = 0; r < ROWS_X.length; r++) {
      for (let s = 0; s < SEGS; s++) {
        const i = r * SEGS + s;
        const z = Z_SOUTH - 5 - s * 10;
        const h0 = this.ground(ROWS_X[r], z - 5), h1 = this.ground(ROWS_X[r], z + 5);
        _m.compose(_p.set(ROWS_X[r], (h0 + h1) / 2 + 0.05 + 0.225, z), _q.setFromAxisAngle(_xAxis, -Math.atan2(h1 - h0, 10)), _one);
        this.rows.setMatrixAt(i, _m);
        this.rows.setColorAt(i, _c.setHex(CROP));
      }
    }
  }

  private spawnHarvester() {
    if (this.harvester && !this.harvester.destroyed) return;
    try {
      const v = this.game.spawnVehicle(HARVESTER_KIND, new THREE.Vector3(ROWS_X[0], this.ground(ROWS_X[0], Z_SOUTH + 4) + 1, Z_SOUTH + 4), Math.PI, 0xffb020);
      v.input.handbrake = true;
      this.harvester = v;
    } catch { this.harvester = null; this.buildFallback(); }
  }

  private buildFallback() {
    if (this.fallback) return;
    const parts = [
      part(new THREE.BoxGeometry(2.2, 1.3, 4.2), 0, 1.1, 0, 0xd8822a),
      part(new THREE.BoxGeometry(1.6, 1.0, 1.6), 0, 2.3, -0.6, 0x2a4a6a),
      part(new THREE.BoxGeometry(3.4, 0.5, 1.2), 0, 0.55, 2.6, 0xffd23f),
    ];
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.6, metalness: 0.3 }));
    mesh.position.set(ROWS_X[0], this.ground(ROWS_X[0], Z_SOUTH + 4), Z_SOUTH + 4);
    mesh.rotation.y = Math.PI;
    mesh.castShadow = false;
    this.fallback = mesh;
    this.group.add(mesh);
  }

  private harvesterPos(out: THREE.Vector3): boolean {
    if (this.harvester && !this.harvester.destroyed) { out.copy(this.harvester.position); return true; }
    if (this.fallback) { out.copy(this.fallback.position); return true; }
    return false;
  }

  private isDriving(): boolean { return !!this.harvester && this.game.player.vehicle === this.harvester; }

  private rowStartZ(r: number) { return r % 2 === 0 ? Z_SOUTH : Z_NORTH; }
  private rowEndZ(r: number) { return r % 2 === 0 ? Z_NORTH : Z_SOUTH; }
  private rowDir(r: number) { return r % 2 === 0 ? -1 : 1; }

  private start() {
    if (this.active) return;
    if (!this.open()) { this.game.hud.toast('FIELD CLOSED', 'Harvest runs 09:00 to 18:00'); return; }
    if (!this.harvester || this.harvester.destroyed) this.spawnHarvester();
    this.active = true;
    this.timeLeft = TIME_LIMIT;
    this.rowIdx = 0; this.cleared = 0; this.done = [false, false, false, false]; this.missed = [false, false, false, false];
    this.harvested.fill(false);
    this.resetRowColors();
    this.furthest = 0; this.dirtCd = 0; this.checkAcc = 0;
    const p = this.harvesterPos(_v); this.prevX = p ? _v.x : this.game.player.position.x; this.prevZ = p ? _v.z : this.game.player.position.z;
    this.syncMarkers();
    this.game.bus.emit('mission', { kind: 'start', id: 'harvester-row-keeper', text: 'Clear 4 rows by crop line' });
    this.game.hud.toast('HARVEST STARTED', `Clear 4 rows in 5 minutes - pays ${PAY.job} dollars`);
    this.sound('confirmation_001.ogg');
  }

  private resetRowColors() {
    if (!this.rows) return;
    for (let i = 0; i < this.harvested.length; i++) this.rows.setColorAt(i, _c.setHex(CROP));
  }

  private syncMarkers() {
    this.startRing.set(ROWS_X[this.rowIdx], this.ground(ROWS_X[this.rowIdx], this.rowStartZ(this.rowIdx)) + 0.06, this.rowStartZ(this.rowIdx), 2.4);
    this.endBeam.setTRS(ROWS_X[this.rowIdx], this.ground(ROWS_X[this.rowIdx], this.rowEndZ(this.rowIdx)), this.rowEndZ(this.rowIdx), 2, 9, 2);
    this.endBeam.setColor(this.active ? 0x3cdc5a : 0xffd23f);
  }

  private finish(ok: boolean, why: string) {
    if (!this.active) return;
    this.active = false;
    this.game.bus.emit('mission', { kind: ok ? 'pass' : 'fail', id: 'harvester-row-keeper' });
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'harvest rows' });
      this.game.hud.toast('ROWS CLEARED', `+${PAY.job} dollars - every header in the crop`);
      this.sound('bong_001.ogg', 0.7);
    } else this.game.hud.toast('HARVEST ENDED', why);
    this.state = '';
    this.setHud('');
    if (this.harvester && !this.harvester.destroyed && this.game.player.vehicle !== this.harvester) {
      try { this.game.removeVehicle(this.harvester); } catch { /* gone */ }
      this.harvester = null; this.spawnHarvester();
    }
    this.syncMarkers();
  }

  private penalty(big: string, small: string) {
    this.timeLeft = Math.max(0, this.timeLeft - 10);
    this.game.hud.toast(big, `${small} -10 s`);
    this.sound('back_001.ogg');
  }

  private advanceRow(clearedRow: boolean) {
    if (clearedRow) { this.cleared++; this.done[this.rowIdx] = true; }
    else { this.missed[this.rowIdx] = true; }
    this.rowIdx++;
    this.furthest = 0;
    if (this.rowIdx >= ROWS_X.length) {
      this.finish(this.cleared === ROWS_X.length, this.cleared === ROWS_X.length ? '' : `Only ${this.cleared} of 4 rows cleared`);
      return;
    }
    this.syncMarkers();
  }

  private checkRows(dt: number) {
    const v = this.harvesterPos(_v);
    if (!v) return;
    const driving = this.isDriving() || !this.harvester;
    if (!driving) { this.state = 'HOP IN THE HARVESTER'; return; }
    const speed = dt > 0 ? Math.hypot(_v.x - this.prevX, _v.z - this.prevZ) / dt : 0;
    this.prevX = _v.x; this.prevZ = _v.z;
    const dir = this.rowDir(this.rowIdx);
    const along = (this.rowStartZ(this.rowIdx) - _v.z) * dir; // 0 at start, 110 at end
    const inCurrent = Math.abs(_v.x - ROWS_X[this.rowIdx]) <= ROW_HALF;
    this.state = inCurrent ? 'IN THE CROP' : 'OFF THE LINE';
    if (inCurrent && speed > 0.5) {
      if (along > this.furthest) this.furthest = along;
      // paint segments passed
      const passed = Math.min(SEGS - 1, Math.max(0, Math.floor(along / 10)));
      if (this.rows) for (let s = 0; s <= passed; s++) {
        const i = this.rowIdx * SEGS + s;
        if (!this.harvested[i]) { this.harvested[i] = true; this.rows.setColorAt(i, _c.setHex(STUBBLE)); }
      }
      if (along >= 108) { this.game.hud.toast(`ROW ${this.rowIdx + 1} CLEARED`, 'Turn at the end line - next row beside you'); this.advanceRow(true); return; }
    }
    // missed: pushed past the end line in a different row, never cleared this one
    if (along > 114 && !inCurrent) {
      for (let r = 0; r < ROWS_X.length; r++) if (r !== this.rowIdx && Math.abs(_v.x - ROWS_X[r]) <= ROW_HALF) {
        this.penalty(`ROW ${this.rowIdx + 1} MISSED`, 'You ran the end line in the wrong row');
        this.advanceRow(false);
        return;
      }
    }
    // dirt chew: moving fast inside the field, off every row line
    this.dirtCd -= dt;
    if (speed > 3 && this.dirtCd <= 0 && _v.x >= FIELD_X0 && _v.x <= FIELD_X1 && _v.z >= Z_NORTH - 5 && _v.z <= Z_SOUTH + 5) {
      let inAny = false;
      for (const rx of ROWS_X) if (Math.abs(_v.x - rx) <= ROW_HALF) { inAny = true; break; }
      if (!inAny) {
        this.dirtCd = 3;
        this.penalty('DIRT CHEW', 'Header is eating dirt - steer by the crop line');
        this.startRing.set(_v.x, this.ground(_v.x, _v.z) + 0.06, _v.z, 2.4);
        this.startRing.setColor(0xff4444);
        this.syncMarkers();
      }
    }
  }

  private sound(name: string, vol = 0.5) {
    try { (this.game as any).audio?.play(`/assets/audio/kenney-interface-sounds/${name}`, { volume: vol, position: _v.set(CX, this.ground(CX, CZ) + 1, CZ) }); } catch { /* no audio */ }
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
    const hv = this.harvesterPos(_v);
    const nearH = hv ? (p.x - _v.x) ** 2 + (p.z - _v.z) ** 2 < 64 : (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 36;
    if (!this.disposed && !this.game.dead && this.open() && !this.active && nearH) {
      (this.game as any).interact?.offer({ id: 'harvester-row-start', x: hv ? _v.x : CX, y: this.ground(hv ? _v.x : CX, hv ? _v.z : CZ) + 1, z: hv ? _v.z : CZ, r: 8, priority: 3, vehicleOk: true, label: `Harvest 4 rows - ${PAY.job} dollars`, act: () => this.start() });
    }
    if (this.open() && !this.game.dead) {
      if (this.active && hv) { this.blip.x = _v.x; this.blip.z = _v.z; this.blip.color = '#3cdc5a'; }
      else { this.blip.x = ROWS_X[0]; this.blip.z = Z_SOUTH + 4; this.blip.color = '#ffd23f'; }
      this.game.frameBlips.push(this.blip);
    }
    if (!this.active) {
      if (this.open() && nearH) this.setHud(`HARVEST - steer by the crop line - ${PAY.job} dollars`);
      else this.setHud('');
      if (!this.harvester || this.harvester.destroyed) this.spawnHarvester();
      return;
    }
    if (!this.open()) { this.finish(false, 'The field closed for the day'); return; }
    this.timeLeft -= d;
    if (this.timeLeft <= 0) { this.finish(false, 'Time up - the crop waits for no one'); return; }
    this.checkAcc += d;
    if (this.checkAcc >= 0.1) { const cdt = this.checkAcc; this.checkAcc = 0; this.checkRows(cdt); }
    const left = Math.ceil(this.timeLeft);
    this.setHud(`ROW ${this.rowIdx + 1}/4 - ${this.cleared} cleared - ${left}s - ${this.state}`);
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.setHud('');
    this.hud?.remove(); this.hud = null;
    if (this.harvester && !this.harvester.destroyed && this.game.player.vehicle !== this.harvester) {
      try { this.game.removeVehicle(this.harvester); } catch { /* gone */ }
    }
    this.harvester = null;
    this.rows?.dispose(); this.rows = null;
    try { this.startRing?.remove(); this.endBeam?.remove(); } catch { /* pool gone */ }
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh && m.geometry) { try { m.geometry.dispose(); } catch { /* shared */ } } });
    this.fallback = null;
    delete (this.game as any).harvesterRowKeeper;
  }
}

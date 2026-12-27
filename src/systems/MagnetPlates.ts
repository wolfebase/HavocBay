/**
 * S1643 - Magnet Plates: grip on steel, slide on asphalt.
 * 11:00-19:00 at (441, 184) on the east sidewalk. One vehicleOk offer starts a
 * 4-minute run over 5 blipped steel plate gates east of the start. The fun is
 * grip that switches: with the magnet ON steel plates hold the car and
 * asphalt slides it; flip the magnet and it reverses - plates slide,
 * asphalt grips. Thread each plate with the magnet set right and no braking
 * for the corners. A gate crossed on grip pays PAY.job; all 5 pays PAY.gig;
 * sliding through a gate costs 10 s. Perf: one spawned car, one plate batch,
 * five hoops, one blip, 1 Hz surface-colour check, far camera returns early.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';

const CX = 441, CZ = 184;
const NEAR = 300;
const RUN_SECONDS = 240, SLIDE_PENALTY = 10, START_RADIUS = 12;
const PLATE_HALF_X = 6, PLATE_HALF_Z = 5;
const GATES = [469, 497, 525, 553, 581].map((x) => ({ x, z: CZ }));
const STEEL = 0x3fb9d8, STEEL_SLIDE = 0xff8a2a, HELD = 0x3cdc5a, PENDING = 0xffd23f;
const _v = new THREE.Vector3(), _f = new THREE.Vector3(), _r = new THREE.Vector3(), _q = new THREE.Quaternion();
const _dummy = new THREE.Object3D();
const _col = new THREE.Color();

export class MagnetPlates implements System {
  static anchor = { x: CX, z: CZ, r: 140 };
  private group = new THREE.Group();
  private plates!: InstBatch;
  private hoops: InstHandle[] = [];
  private startRing!: InstHandle;
  private beacon!: InstHandle;
  private magnetOrb!: InstHandle;
  private heroGeo: THREE.BufferGeometry[] = [];
  private heroMats: THREE.Material[] = [];
  private blip: Blip = { x: CX, z: CZ, color: '#3fb9d8', size: 11 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private myGeos: THREE.BufferGeometry[] = [];
  private disposed = false;
  private active = false;
  private idx = 0;
  private held = 0;
  private timeLeft = 0;
  private magnetOn = true;
  private onPlate = false;
  private gripping = false;
  private prevX = CX;
  private acc = 0;
  private wins = 0;
  private bestHeld = 0;
  private spawnedCar: Vehicle | null = null;
  private surfaceLabel = '';

  constructor(private game: Game) {
    (game as any).magnetPlates = this;
    this.group.name = 'magnet-plates';
    this.group.userData.noBatch = true;
    game.gfx.scene.add(this.group);
    this.buildDressing();
    this.buildPlates();
    this.startRing = inst.add('ring', { x: CX, y: 0.08, z: CZ, scale: 3, color: STEEL, owner: this.group });
    this.beacon = inst.add('beam', { x: CX, y: 0, z: CZ, sx: 1.6, sy: 18, sz: 1.6, color: PENDING, owner: this.group, visible: false });
    this.magnetOrb = inst.add('orb', { x: CX, y: 3, z: CZ, scale: 0.35, color: STEEL, owner: this.group, visible: false });
    // Tall hero marker at the start so the Show spot always sees real geometry (not only SharedInst rings).
    const poleGeo = new THREE.CylinderGeometry(0.14, 0.18, 6.4, 8);
    const orbGeo = new THREE.SphereGeometry(0.42, 12, 8);
    this.heroGeo.push(poleGeo, orbGeo);
    const poleMat = mats.std({ color: 0x33404a, roughness: 0.5, metalness: 0.7 });
    const orbMat = mats.unique({ color: 0x3fb9d8, emissive: 0x3fb9d8, emissiveIntensity: 1.6 });
    this.heroMats.push(poleMat, orbMat);
    const pole = new THREE.Mesh(poleGeo, poleMat); pole.position.set(CX - 2.2, 3.2, CZ); pole.castShadow = false; pole.userData.noBatch = true; pole.userData.hero = true;
    const orb = new THREE.Mesh(orbGeo, orbMat); orb.position.set(CX - 2.2, 6.6, CZ); orb.castShadow = false; orb.userData.noBatch = true; orb.userData.hero = true;
    this.group.add(pole, orb);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#9be8ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    this.load();
    game.bus.on('playerDied', () => { if (!this.disposed) this.end(false, 'You went down mid-run'); });
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'magnet-plates', name: 'MAGNET', glyph: 'M', bg: '#147a9e',
        rows: () => [
          { t: 'Magnet Plates', s: this.active ? `Gate ${Math.min(this.idx + 1, 5)}/5 held ${this.held} - ${Math.ceil(this.timeLeft)}s - magnet ${this.magnetOn ? 'ON' : 'OFF'}` : '11:00-19:00, 5 steel gates, flip the magnet', c: '#3fb9d8' },
          { t: 'Start a run', s: this.active ? 'Run live' : `All 5 pays ${PAY.gig} dollars`, act: () => this.start() },
        ],
      });
    } catch { /* phone optional */ }
  }

  private ground(x: number, z: number): number {
    try { const v = this.game.city.heightAt(x, z); if (Number.isFinite(v)) return v; } catch { /* fallback */ }
    return 0;
  }
  private openHours(): boolean { const h = this.game.gfx.timeOfDay; return h >= 11 && h < 19; }

  private buildDressing() {
    // Sidewalk dressing only, on the CZ / CZ + 10.5 lines (20 m and 30.5 m south of the road): both lanes free.
    props.add(this.group, 'neon', { x: CX, y: 4.2, z: CZ + 10.8, rotY: Math.PI, text: 'MAGNET', color: 0x35c8ff });
    props.add(this.group, 'sign', { x: CX + 6, z: CZ + 10.6, rotY: Math.PI, text: 'STEEL\nGRIP', color: 0x2fb9d8 });
    props.add(this.group, 'barrier', { x: CX - 8, z: CZ, rotY: 0.06, color: 0xff8a2a });
    props.add(this.group, 'barrier', { x: CX + 8, z: CZ, rotY: -0.05, color: 0xff8a2a });
    props.add(this.group, 'barrier', { x: 581 + 8, z: CZ, rotY: 0.05, color: 0xff8a2a });
    props.add(this.group, 'cones', { x: CX - 14, z: CZ + 10.5, rotY: 0 });
    props.add(this.group, 'cones', { x: 525, z: CZ + 10.5, rotY: Math.PI });
    props.add(this.group, 'lamp', { x: CX - 4, z: CZ + 10.5 });
    props.add(this.group, 'lamp', { x: 525, z: CZ });
    props.add(this.group, 'crates', { x: CX + 14, z: CZ, rotY: -0.3 });
    props.add(this.group, 'floodlight', { x: 469, z: CZ, rotY: 0.2 });
    // Raised steel kerb strips along the plate edges: one merged mesh, shared material.
    const parts: THREE.BufferGeometry[] = [];
    for (const g of GATES) {
      for (const dz of [-PLATE_HALF_Z, PLATE_HALF_Z]) {
        const geo = new THREE.BoxGeometry(PLATE_HALF_X * 2, 0.14, 0.4).toNonIndexed();
        geo.translate(g.x, 0.1, g.z + dz);
        parts.push(geo);
      }
    }
    const merged = parts.length ? mergeGeometries(parts, false) : null;
    parts.forEach((g) => g.dispose());
    if (merged) {
      this.myGeos.push(merged);
      const mesh = new THREE.Mesh(merged, mats.std({ color: 0x8a9098, roughness: 0.35, metalness: 0.85 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
  }

  private buildPlates() {
    this.plates = inst.batch('box', GATES.length, { owner: this.group, color: STEEL });
    for (let i = 0; i < GATES.length; i++) {
      _dummy.position.set(GATES[i].x, 0.07, GATES[i].z);
      _dummy.rotation.set(0, 0, 0);
      _dummy.scale.set(PLATE_HALF_X * 2, 0.12, PLATE_HALF_Z * 2);
      _dummy.updateMatrix();
      this.plates.setMatrixAt(i, _dummy.matrix);
      this.plates.setColorAt(i, _col.setHex(STEEL));
      this.hoops.push(inst.add('hoop', { x: GATES[i].x, y: 3.2, z: GATES[i].z, scale: 3.2, rotY: Math.PI / 2, color: PENDING, owner: this.group }));
    }
  }

  private surfaceAt(x: number, z: number): boolean {
    for (const g of GATES) if (Math.abs(x - g.x) <= PLATE_HALF_X && Math.abs(z - g.z) <= PLATE_HALF_Z) return true;
    return false;
  }

  start() {
    if (this.disposed || this.active || this.game.dead) return;
    if (!this.openHours()) { this.game.hud.toast('MAGNET PLATES CLOSED', 'Runs go 11:00-19:00'); return; }
    const p = this.game.player.position;
    if (Math.hypot(p.x - CX, p.z - CZ) > START_RADIUS + 6) { this.game.hud.toast('MAGNET PLATES', 'Go to the start ring at the MAGNET sign first'); return; }
    if (!this.game.player.vehicle) {
      const sv = (this.game as any).spawnVehicle;
      const kind = 'sports' in VEHICLE_SPECS ? 'sports' : 'sedan';
      if (typeof sv === 'function') {
        try {
          this.spawnedCar = sv.call(this.game, kind, new THREE.Vector3(CX, 0.9, CZ + 4), Math.PI / 2, 0x2fb9d8);
          this.game.hud.toast('MAGNET CAR', 'Steel plate car ready - thread the gates');
        } catch { this.game.hud.toast('MAGNET PLATES', 'Get in a car first'); return; }
      } else { this.game.hud.toast('MAGNET PLATES', 'Get in a car first'); return; }
    }
    this.active = true; this.idx = 0; this.held = 0; this.timeLeft = RUN_SECONDS;
    this.magnetOn = true; this.prevX = this.game.player.vehicle?.position.x ?? CX; this.acc = 0;
    this.refreshHoops(); this.refreshPlateColors();
    this.game.bus.emit('mission', { kind: 'start', id: 'magnet-plates', text: 'Thread 5 steel plate gates - flip the magnet' });
    this.game.hud.toast('MAGNET PLATES!', `5 gates - grip pays ${PAY.job} dollars each, all 5 pays ${PAY.gig} dollars`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/select_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
  }

  private flipMagnet() {
    if (!this.active) return;
    this.magnetOn = !this.magnetOn;
    this.refreshPlateColors();
    this.game.hud.toast(this.magnetOn ? 'MAGNET ON' : 'MAGNET OFF', this.magnetOn ? 'Steel grips - asphalt slides' : 'Asphalt grips - steel slides');
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.45, position: new THREE.Vector3(CX, 1, CZ) }); } catch { /* optional */ }
  }

  private refreshHoops() {
    for (let i = 0; i < this.hoops.length; i++) {
      this.hoops[i].setColor(i < this.idx ? (i < this.held ? HELD : 0xff4444) : PENDING);
      this.hoops[i].setVisible(this.active || i >= 0);
    }
  }
  private refreshPlateColors() {
    for (let i = 0; i < this.plates.handles.length; i++) {
      this.plates.setColorAt(i, _col.setHex(i < this.idx ? (i < this.held ? HELD : 0xff4444) : this.magnetOn ? STEEL : STEEL_SLIDE));
    }
  }

  private end(ok: boolean, why = '') {
    if (!this.active) return;
    this.active = false;
    this.beacon.setVisible(false); this.magnetOrb.setVisible(false);
    this.setHud('');
    if (this.held > this.bestHeld) { this.bestHeld = this.held; this.save(); }
    if (ok && this.held >= GATES.length) {
      this.wins++; this.save();
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'magnet plates all five gates' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'magnet-plates', text: `All 5 gates held - +${PAY.gig} dollars` });
      this.game.hud.toast('ALL FIVE HELD!', `Grip alone - +${PAY.gig} dollars`);
      try { this.game.wanted?.addHeat?.(-10); } catch { /* optional */ }
      try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'magnet-plates', text: why || `Run over - ${this.held}/5 gates held` });
      this.game.hud.toast('RUN OVER', why || `${this.held}/5 gates held - jobs already banked`);
    }
    if (this.spawnedCar && !this.spawnedCar.destroyed && this.game.player.vehicle !== this.spawnedCar) {
      try { this.game.removeVehicle(this.spawnedCar); } catch { /* gone */ }
      this.spawnedCar = null;
    }
    this.refreshHoops(); this.refreshPlateColors();
  }

  fixedUpdate(dt: number) {
    if (this.disposed || !this.active) return;
    const v = this.game.player.vehicle;
    if (!v || v.destroyed || !v.body.isValid()) return;
    this.onPlate = this.surfaceAt(v.position.x, v.position.z);
    this.gripping = this.onPlate ? this.magnetOn : !this.magnetOn;
    try {
      const lv = v.body.linvel();
      _q.set(v.body.rotation().x, v.body.rotation().y, v.body.rotation().z, v.body.rotation().w);
      _f.set(0, 0, 1).applyQuaternion(_q); _r.set(1, 0, 0).applyQuaternion(_q);
      const fwdV = lv.x * _f.x + lv.z * _f.z;
      const latV = lv.x * _r.x + lv.z * _r.z;
      const k = this.gripping ? 0.86 : 1.045;
      const lat = Math.max(-13, Math.min(13, latV * k));
      v.body.setLinvel({ x: _f.x * fwdV + _r.x * lat, y: lv.y, z: _f.z * fwdV + _r.z * lat }, true);
    } catch { /* stale body - next step retries */ }
  }

  update(dt: number) {
    if (this.disposed || dt <= 0) return;
    const cam = this.game.gfx.camera.position;
    const camNear = Math.hypot(cam.x - CX, cam.z - CZ) < NEAR;
    this.group.visible = camNear || this.active;
    if (!camNear && !this.active) { this.setHud(''); return; }
    const p = this.game.player.position;
    const hour = this.game.gfx.timeOfDay;

    if (!this.active) {
      this.startRing.set(CX, 0.08, CZ, 3 + Math.sin(this.game.time * 3) * 0.3);
      this.startRing.setVisible(camNear);
      this.beacon.setTRS(CX, 0, CZ, 1.6, 18, 1.6); this.beacon.setVisible(camNear); this.beacon.setColor(this.openHours() ? '#3fb9d8' : '#888888');
      if (camNear) { this.blip.x = CX; this.blip.z = CZ; this.blip.color = this.openHours() ? '#3fb9d8' : '#888888'; this.blip.size = 9; this.game.frameBlips.push(this.blip); }
      if (!this.game.dead && this.openHours() && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < (START_RADIUS + 6) * (START_RADIUS + 6)) {
        (this.game as any).interact?.offer({
          id: 'magnet-plates-start', x: CX, y: 1, z: CZ, r: START_RADIUS + 6, priority: 4, vehicleOk: true,
          label: `Magnet Plates - 5 steel gates, all 5 pays ${PAY.gig} dollars`,
          act: () => this.start(),
        });
      }
      if (camNear && Math.hypot(p.x - CX, p.z - CZ) < 40) {
        this.setHud(this.openHours() ? `MAGNET PLATES - magnet ON grips steel, OFF grips asphalt - best ${this.bestHeld}/5` : `MAGNET PLATES - closed, runs 11:00-19:00 (now ${Math.floor(hour)}:00)`);
      } else this.setHud('');
      return;
    }

    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.end(false, `Out of time - ${this.held}/5 gates held`); return; }
    if (this.game.dead) { this.end(false, 'You went down mid-run'); return; }
    const v = this.game.player.vehicle;

    // Flip offer follows the car: one tap reverses grip everywhere.
    if (v && !v.destroyed) {
      (this.game as any).interact?.offer({
        id: 'magnet-plates-flip', x: v.position.x, y: 1.2, z: v.position.z, r: 10, priority: 8, vehicleOk: true,
        label: this.magnetOn ? 'MAGNET ON - plates grip, asphalt slides - FLIP' : 'MAGNET OFF - asphalt grips, plates slide - FLIP',
        act: () => this.flipMagnet(),
      });
    }

    // Gate crossing (west to east): held only if the car was gripping on the plate.
    if (v && !v.destroyed && this.idx < GATES.length) {
      const gx = GATES[this.idx].x;
      const vx = v.position.x;
      if (this.prevX < gx && vx >= gx && Math.abs(v.position.z - CZ) <= PLATE_HALF_Z + 1.5) {
        if (this.magnetOn && v.speedKmh > 15) {
          this.held++;
          this.game.bus.emit('cash', { amount: PAY.job, reason: `magnet gate ${this.held}/5 held` });
          this.game.hud.toast(`GATE ${this.idx + 1} HELD!`, `Grip on steel - +${PAY.job} dollars`);
          try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
        } else {
          this.timeLeft -= SLIDE_PENALTY;
          this.game.hud.toast(`GATE ${this.idx + 1} SLID OFF!`, `${this.magnetOn ? 'Too slow on the plate' : 'Magnet OFF - steel slides'} - 10 seconds off`);
          try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
        }
        this.idx++;
        this.refreshHoops(); this.refreshPlateColors();
        if (this.idx >= GATES.length) { this.end(this.held >= GATES.length); return; }
      }
    }
    this.prevX = v?.position.x ?? this.prevX;

    // 1 Hz: surface colours and magnet orb follow the car.
    this.acc += dt;
    if (this.acc >= 1) {
      this.acc = 0;
      this.refreshPlateColors();
      if (v && !v.destroyed) {
        this.magnetOrb.set(v.position.x, 3.2, v.position.z, 0.35);
        this.magnetOrb.setColor(this.gripping ? HELD : 0xff4444);
        this.magnetOrb.setVisible(true);
        const want = `${this.gripping ? 'GRIP' : 'SLIDE'} on ${this.onPlate ? 'STEEL' : 'asphalt'}`;
        if (want !== this.surfaceLabel) this.surfaceLabel = want;
      } else this.magnetOrb.setVisible(false);
    }
    if (this.idx < GATES.length) {
      const g = GATES[this.idx];
      this.blip.x = g.x; this.blip.z = g.z; this.blip.color = '#ffd23f'; this.blip.size = 11;
      this.game.frameBlips.push(this.blip);
      this.beacon.set(g.x, 0, g.z, 1); this.beacon.setTRS(g.x, 0, g.z, 1.6, 18, 1.6);
      this.beacon.setVisible(true);
      this.hoops[this.idx].set(g.x, 3.2, g.z, 3.2 + Math.sin(this.game.time * 5) * 0.25, Math.PI / 2);
    } else this.beacon.setVisible(false);

    const mins = Math.floor(Math.max(0, this.timeLeft) / 60), secs = Math.floor(Math.max(0, this.timeLeft) % 60);
    this.setHud(`MAGNET ${this.magnetOn ? 'ON' : 'OFF'} - GATE ${Math.min(this.idx + 1, 5)}/5 HELD ${this.held} - ${mins}:${String(secs).padStart(2, '0')} LEFT - ${this.surfaceLabel || (this.gripping ? 'GRIP' : 'SLIDE')}${v ? '' : ' - GET BACK IN YOUR CAR'}`);
  }

  busy(): boolean { return this.active; }

  debug() {
    return {
      active: this.active, visible: this.group.visible, held: this.held, gate: this.idx, total: GATES.length,
      timeLeft: Math.max(0, Math.round(this.timeLeft * 10) / 10), magnetOn: this.magnetOn, onPlate: this.onPlate,
      gripping: this.gripping, wins: this.wins, bestHeld: this.bestHeld, open: this.openHours(), x: CX, z: CZ,
    };
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }
  private load() { try { const s = JSON.parse(localStorage.getItem('havocbay-magnet-plates') ?? '{}'); this.wins = Number(s.wins) || 0; this.bestHeld = Number(s.bestHeld) || 0; } catch { this.wins = 0; } }
  private save() { try { localStorage.setItem('havocbay-magnet-plates', JSON.stringify({ wins: this.wins, bestHeld: this.bestHeld })); } catch { /* private mode */ } }

  dispose() {
    this.disposed = true;
    this.active = false;
    try { this.plates.dispose(); for (const h of this.hoops) h.remove(); this.startRing.remove(); this.beacon.remove(); this.magnetOrb.remove(); } catch { /* already gone */ }
    if (this.spawnedCar && !this.spawnedCar.destroyed && this.game.player.vehicle !== this.spawnedCar) {
      try { this.game.removeVehicle(this.spawnedCar); } catch { /* gone */ }
      this.spawnedCar = null;
    }
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    for (const g of this.heroGeo) g.dispose();
    for (const m of this.heroMats) m.dispose();
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).magnetPlates;
  }
}

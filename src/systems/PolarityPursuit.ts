import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import { VEHICLE_SPECS } from '../entities/Vehicle';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props, type PropKind } from '../render/PropKit';
import { PAY } from './Bank';

// Start sign at (-64, -52) in the downtown plaza; the pen stays at (82, -41).
// Start kit and pen stand only while a run is on. Show spot: -74,2,-60,16,-64,2,-52.
const CX = -64, CZ = -52;
const PEN_X = 82, PEN_Z = -41, PEN_R = 9;
const FIELD_R = 32;
const RUN_TIME = 240;
const NEED = 4;
const NEAR = 300;
const OPEN_H = 11, CLOSE_H = 19;

interface FieldCar { v: Vehicle; penned: boolean; dwell: number; crashCd: number; gate: number; }

const _imp = { x: 0, y: 0, z: 0 };
const SPAWNS: { x: number; z: number; yaw: number }[] = [
  { x: 41, z: -82, yaw: Math.PI / 2 },
  { x: 123, z: -82, yaw: -Math.PI / 2 },
  { x: 82, z: -164, yaw: 0 },
  { x: 164, z: -82, yaw: -Math.PI / 2 },
];
const GATES = [
  { name: 'NORTH', x: PEN_X, z: PEN_Z - PEN_R },
  { name: 'EAST', x: PEN_X + PEN_R, z: PEN_Z },
  { name: 'SOUTH', x: PEN_X, z: PEN_Z + PEN_R },
  { name: 'WEST', x: PEN_X - PEN_R, z: PEN_Z },
];
const COLORS = [0x35e0ff, 0xffd23f, 0x3cdc5a, 0xff6a3d];

export class PolarityPursuit implements System {
  static anchor = { x: CX, z: CZ, r: 140 };
  private group = new THREE.Group();
  private penGroup = new THREE.Group();
  private penShown = false;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private polarity: 'attract' | 'repel' = 'attract';
  private timeLeft = 0;
  private field: FieldCar[] = [];
  private spawned: Vehicle[] = [];
  private blip: Blip = { x: PEN_X, z: PEN_Z, color: '#35e0ff', size: 9 };
  private fieldRing: InstHandle;
  private startRing: InstHandle;
  private gateRings: InstHandle[] = [];
  private penRing: InstHandle;
  private acc = 0;
  private lastFlipColor = -1;
  private staticGeos: THREE.BufferGeometry[] = [];
  private penGeos: THREE.BufferGeometry[] = [];
  private staticParts: Record<'lit' | 'metal' | 'glow', THREE.BufferGeometry[]> = { lit: [], metal: [], glow: [] };
  private penParts: Record<'lit' | 'metal' | 'glow', THREE.BufferGeometry[]> = { lit: [], metal: [], glow: [] };

  constructor(private game: Game) {
    (game as any).polarityPursuit = this;
    this.group.name = 'polarity-pursuit';
    this.penGroup.name = 'polarity-pen';
    this.penGroup.visible = false;
    game.gfx.scene.add(this.group);
    game.gfx.scene.add(this.penGroup);
    this.build();
    this.startRing = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 4, color: 0x35e0ff, owner: this.group });
    this.penRing = inst.add('ring', { x: PEN_X, y: 0.06, z: PEN_Z, scale: PEN_R, color: 0x35e0ff, owner: this.group, visible: false });
    this.fieldRing = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: FIELD_R, color: 0x35e0ff, owner: this.group, visible: false });
    for (let i = 0; i < 4; i++) {
      this.gateRings.push(inst.add('hoop', { x: GATES[i].x, y: 1.6, z: GATES[i].z, scale: 2.2, color: COLORS[i], owner: this.group, visible: false }));
    }
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#bdefff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    game.bus.on('impact', (e) => this.onImpact(e));
    game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.stop('You went down mid-run'); });
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'polarity', name: 'POLARITY', glyph: 'P', bg: '#0e5f78',
        rows: () => [
          { t: 'Polarity Pursuit', s: this.active ? `Pen ${this.pennedCount()}/${NEED} - ${this.polarity.toUpperCase()} - ${Math.ceil(Math.max(0, this.timeLeft))}s` : `${OPEN_H}:00-${CLOSE_H}:00 - flip the field, pen 4 cars`, c: '#35e0ff' },
          { t: this.active ? 'Flip field' : 'Start a run', s: this.active ? this.polarity.toUpperCase() : `Finish pays ${PAY.gig} dollars`, act: () => { if (this.active) this.flip(); else this.start(); } },
        ],
      });
    } catch { /* phone optional */ }
  }

  private pennedCount() { let n = 0; for (const f of this.field) if (f.penned) n++; return n; }

  // Static props are baked into one merged mesh per material bucket (lit / metal / glow);
  // text signs keep only their sign plane (distinct texture material each).
  private addStatic(kind: PropKind, x: number, z: number, rotY: number, color: number, target: 'start' | 'pen' = 'start') {
    const b = props.geometry(kind, color);
    const m = new THREE.Matrix4().compose(new THREE.Vector3(x, 0, z), new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), rotY), new THREE.Vector3(1, 1, 1));
    const buckets = target === 'pen' ? this.penParts : this.staticParts;
    for (const k of ['lit', 'metal', 'glow'] as const) {
      const src = b[k]; if (!src) continue;
      const c = src.clone(); c.applyMatrix4(m); buckets[k].push(c);
    }
  }
  private addTextProp(kind: PropKind, o: { x: number; y: number; z: number; rotY: number; text: string; color: number }, target: 'start' | 'pen' = 'start') {
    const g = props.add(target === 'pen' ? this.penGroup : this.group, kind, o);
    for (const child of [...g.children]) {
      const mesh = child as THREE.Mesh;
      if (!(mesh.isMesh && (mesh.material as THREE.Material).name === 'props:sign')) g.remove(child);
    }
  }
  private buildMerged(buckets: Record<'lit' | 'metal' | 'glow', THREE.BufferGeometry[]>, group: THREE.Group, geos: THREE.BufferGeometry[]) {
    const matsByBucket = {
      lit: mats.std({ vertexColors: true, roughness: 0.75 }),
      metal: mats.std({ vertexColors: true, roughness: 0.4, metalness: 0.6 }),
      glow: mats.basic({ vertexColors: true }),
    } as const;
    for (const k of ['lit', 'metal', 'glow'] as const) {
      const parts = buckets[k]; if (!parts.length) continue;
      const geo = mergeGeometries(parts, false);
      if (geo) {
        parts.forEach((p) => p.dispose());
        geos.push(geo);
        const mesh = new THREE.Mesh(geo, matsByBucket[k]);
        mesh.castShadow = k === 'lit'; mesh.receiveShadow = k === 'lit';
        mesh.matrixAutoUpdate = false; mesh.updateMatrix();
        group.add(mesh);
      } else {
        for (const p of parts) {
          geos.push(p);
          const mesh = new THREE.Mesh(p, matsByBucket[k]);
          mesh.castShadow = k === 'lit'; mesh.receiveShadow = k === 'lit';
          mesh.matrixAutoUpdate = false; mesh.updateMatrix();
          group.add(mesh);
        }
      }
    }
  }
  private build() {
    // Pen: barrier ring with four gate gaps (N/E/S/W), cones and a FLIP neon. Props only - no colliders,
    // so field cars can actually be herded through the gates into the pen.
    for (let i = 0; i < 8; i++) {
      if (i % 2 === 0) continue; // leave gaps at the gates
      const a = (i / 8) * Math.PI * 2;
      this.addStatic('barrier', PEN_X + Math.cos(a) * PEN_R, PEN_Z + Math.sin(a) * PEN_R, -a, 0x35e0ff, 'pen');
    }
    this.addStatic('cones', PEN_X - 12, PEN_Z + 11, 0.2, 0xff6a3d, 'pen');
    this.addStatic('cones', PEN_X + 12, PEN_Z - 11, -0.15, 0xff6a3d, 'pen');
    this.addTextProp('neon', { x: PEN_X, y: 4.2, z: PEN_Z - PEN_R - 2, rotY: Math.PI, text: 'FLIP', color: 0x35e0ff }, 'pen');
    this.addStatic('lamp', PEN_X - 12, PEN_Z + 1, 0, 0x35e0ff, 'pen');
    this.addStatic('floodlight', PEN_X + 12, PEN_Z + 1, Math.PI, 0x35e0ff, 'pen');
    this.addStatic('crates', PEN_X - 12.5, PEN_Z - 9, 0.3, 0x35e0ff, 'pen');
    this.addStatic('crates', PEN_X + 12.5, PEN_Z + 9, -0.25, 0xff6a3d, 'pen');
    this.addStatic('barrier', CX - 5, CZ - 6, 0.1, 0x35e0ff, 'pen');
    this.addStatic('barrier', CX + 5, CZ - 6, -0.1, 0xffd23f, 'pen');
    this.addTextProp('neon', { x: CX, y: 4.2, z: CZ - 6.5, rotY: Math.PI, text: 'POLARITY', color: 0x35e0ff }, 'pen');
    this.addStatic('lamp', CX + 12, CZ + 4, 0, 0x35e0ff, 'pen');
    this.buildMerged(this.staticParts, this.group, this.staticGeos);
    this.buildMerged(this.penParts, this.penGroup, this.penGeos);
    // One muted sign stays at the start so the run can be found with no run on.
    props.add(this.group, 'sign', { x: CX, z: CZ, rotY: Math.PI, text: 'POLARITY', color: 0x2f7f9e });
    this.group.userData.hero = true;
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= OPEN_H && h < CLOSE_H; }

  start() {
    if (this.active || this.disposed) return;
    this.clearCars();
    this.field = [];
    this.polarity = 'attract';
    this.timeLeft = RUN_TIME;
    this.active = true;
    const kinds = ['sedan', 'hatchback', 'sports', 'suv'].filter((k) => k in VEHICLE_SPECS);
    const canSpawn = typeof (this.game as any).spawnVehicle === 'function';
    for (let i = 0; i < NEED; i++) {
      const s = SPAWNS[i];
      let v: Vehicle | undefined;
      if (canSpawn) {
        try { v = this.game.spawnVehicle(kinds[i % kinds.length], new THREE.Vector3(s.x, 0.9, s.z), s.yaw, COLORS[i]); } catch { v = undefined; }
      }
      if (!v) {
        // Fallback: borrow a parked traffic car from game.vehicles instead of inventing one.
        const pool = (this.game as any).vehicles as Vehicle[] | undefined;
        if (pool) for (const c of pool) if (!c.destroyed && c.driver === null && c !== this.game.player.vehicle && this.field.every((f) => f.v !== c)) { v = c; break; }
      }
      if (!v) continue;
      if (this.spawned.includes(v) === false && canSpawn) this.spawned.push(v);
      try { v.input.handbrake = false; v.input.throttle = 0; v.input.steer = 0; } catch { /* car may be mid-dispose */ }
      this.field.push({ v, penned: false, dwell: 0, crashCd: 0, gate: i });
    }
    if (this.field.length < NEED) {
      this.game.hud.toast('POLARITY', `Only ${this.field.length} field cars available - run cancelled`);
      this.stop('Not enough field cars'); return;
    }
    this.game.bus.emit('mission', { kind: 'start', id: 'polarity-pursuit', text: 'Pen 4 marked cars' });
    this.game.hud.toast('POLARITY PURSUIT', 'Attract pulls cars to you - flip to repel');
    (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
  }

  private flip() {
    if (!this.active) return;
    this.polarity = this.polarity === 'attract' ? 'repel' : 'attract';
    this.game.hud.toast('FIELD FLIPPED', this.polarity === 'attract' ? 'ATTRACT - cars creep toward you' : 'REPEL - cars shove away');
    (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.4, position: this.game.player.position.clone() });
  }

  private onImpact(e: { vehicle: Vehicle; other: Vehicle | null; force: number }) {
    if (this.disposed || !this.active) return;
    for (const f of this.field) {
      if (f.penned || f.crashCd > 0) continue;
      if (e.vehicle !== f.v && e.other !== f.v) continue;
      if (e.force <= f.v.spec.mass * 45) continue;
      f.crashCd = 1.5;
      this.timeLeft = Math.max(0, this.timeLeft - 10);
      try { this.game.wanted?.addHeat(10); } catch { /* wanted optional */ }
      this.game.hud.toast('CRASHED FIELD CAR', '+10 heat, -10 seconds');
      break;
    }
  }

  private penCheck() {
    // 1 Hz: pen when a marked car is inside the pen and slow for two ticks.
    for (const f of this.field) {
      if (f.penned || !f.v || f.v.destroyed) continue;
      f.crashCd = Math.max(0, f.crashCd - 1);
      const p = f.v.position;
      const inside = (p.x - PEN_X) * (p.x - PEN_X) + (p.z - PEN_Z) * (p.z - PEN_Z) < (PEN_R - 1) * (PEN_R - 1);
      if (inside && Math.abs(f.v.speed) < 3) {
        f.dwell++;
        if (f.dwell >= 2) {
          f.penned = true;
          try { f.v.input.handbrake = true; f.v.input.throttle = 0; } catch { /* gone */ }
          this.game.bus.emit('cash', { amount: PAY.job, reason: 'polarity pen' });
          this.game.bus.emit('mission', { kind: 'checkpoint', id: 'polarity-pursuit', text: `Car penned ${this.pennedCount()}/${NEED}` });
          this.game.hud.toast(`CAR PENNED ${this.pennedCount()}/${NEED}`, `+${PAY.job} dollars`);
          if (this.pennedCount() >= NEED) { this.finish(true); return; }
        }
      } else f.dwell = 0;
    }
  }

  private finish(ok: boolean) {
    const n = this.pennedCount();
    if (ok && n >= NEED) {
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'polarity gig' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'polarity-pursuit' });
      this.game.hud.toast('GIG BANKED', `All 4 penned - +${PAY.gig} dollars`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'polarity-pursuit' });
      this.game.hud.toast('RUN OVER', `${n}/${NEED} cars penned`);
    }
    // Keep the penned cars parked in the pen as the trophy; start()/dispose() clear them.
    this.active = false;
    for (const r of this.gateRings) r.setVisible(false);
    this.setHud('');
  }

  stop(_reason?: string) {
    if (!this.active) { this.clearCars(); return; }
    this.active = false;
    for (const r of this.gateRings) r.setVisible(false);
    this.setHud('');
    this.clearCars();
  }

  private clearCars() {
    for (const v of this.spawned) {
      if (!v.destroyed && v !== this.game.player?.vehicle) {
        try { this.game.removeVehicle(v); } catch { /* already gone */ }
      }
    }
    this.spawned.length = 0;
    this.field.length = 0;
  }

  busy(): boolean { return this.active; }

  fixedUpdate(dt: number) {
    if (!this.active || this.disposed) return;
    const pv = this.game.player.vehicle;
    if (!pv || pv.destroyed) return;
    const px = pv.position.x, pz = pv.position.z;
    for (const f of this.field) {
      if (f.penned || !f.v || f.v.destroyed) continue;
      const p = f.v.position;
      let dx = px - p.x, dz = pz - p.z;
      const d = Math.hypot(dx, dz);
      if (d > FIELD_R || d < 0.01) continue;
      dx /= d; dz /= d;
      if (this.polarity === 'attract') {
        if (d < 7) continue; // do not suck a car into the player's bumper
        _imp.x = dx * f.v.spec.mass * 8 * dt * (1 - d / FIELD_R + 0.35);
        _imp.z = dz * f.v.spec.mass * 8 * dt * (1 - d / FIELD_R + 0.35);
      } else {
        _imp.x = -dx * f.v.spec.mass * 9 * dt * (1 - d / FIELD_R + 0.35);
        _imp.z = -dz * f.v.spec.mass * 9 * dt * (1 - d / FIELD_R + 0.35);
      }
      _imp.y = 0;
      try { f.v.body.wakeUp(); f.v.body.applyImpulse(_imp, true); } catch { /* gone */ }
    }
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    const penOn = this.active && near;
    if (penOn !== this.penShown) { this.penShown = penOn; this.penGroup.visible = penOn; this.penRing.setVisible(penOn); }
    if (!near) { this.setHud(''); return; }
    const p = this.game.player.position;
    const pv = this.game.player.vehicle;
    const h = this.game.gfx.timeOfDay;

    // Offers: start at the intersection (works driving or on foot); flip while driving.
    if (!this.active && this.open() && !this.game.dead && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 64) {
      (this.game as any).interact?.offer({
        id: 'polarity-start', x: CX, y: 1, z: CZ, r: 8, priority: 3, vehicleOk: true,
        label: `Start Polarity Pursuit - 4 cars, 4 minutes - ${PAY.gig} dollars`,
        act: () => this.start(),
      });
    }
    if (this.active && pv && !pv.destroyed && !this.game.dead) {
      (this.game as any).interact?.offer({
        id: 'polarity-flip', x: pv.position.x, y: 1.2, z: pv.position.z, r: 3, priority: 4, vehicleOk: true,
        label: `Flip field: ${this.polarity.toUpperCase()} to ${this.polarity === 'attract' ? 'REPEL' : 'ATTRACT'}`,
        act: () => this.flip(),
      });
    }

    if (!this.active) {
      this.fieldRing.setVisible(false);
      this.setHud('');
      return;
    }
    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.finish(false); return; }

    this.acc += dt;
    if (this.acc >= 1) { this.acc = 0; this.penCheck(); if (!this.active) return; }

    // Blip the nearest unpenned car (one blip); gates light up as cars land.
    let target: FieldCar | null = null, best = Infinity;
    for (const f of this.field) {
      if (f.penned || !f.v || f.v.destroyed) continue;
      const d = (f.v.position.x - p.x) ** 2 + (f.v.position.z - p.z) ** 2;
      if (d < best) { best = d; target = f; }
    }
    if (target) {
      this.blip.x = target.v.position.x; this.blip.z = target.v.position.z;
      this.blip.color = this.polarity === 'attract' ? '#35e0ff' : '#ff3d8a';
      this.game.frameBlips.push(this.blip);
    } else this.game.frameBlips.push({ x: PEN_X, z: PEN_Z, color: '#3cdc5a', size: 9 });

    // Field ring follows the player's car; gate hoops show penned progress.
    if (pv && !pv.destroyed) {
      this.fieldRing.setVisible(true);
      this.fieldRing.set(pv.position.x, 0.06, pv.position.z, FIELD_R * (1 + Math.sin(this.game.time * 3) * 0.03));
      const col = this.polarity === 'attract' ? 0x35e0ff : 0xff3d8a;
      if (col !== this.lastFlipColor) { this.lastFlipColor = col; this.fieldRing.setColor(col); }
    } else this.fieldRing.setVisible(false);
    for (let i = 0; i < 4; i++) {
      const f = this.field[i];
      this.gateRings[i].setVisible(!!f?.penned);
      if (f?.penned) this.gateRings[i].set(GATES[i].x, 1.6, GATES[i].z, 2.2);
    }
    const t = target ? `GATE ${GATES[target.gate].name}` : 'ALL PENNED';
    this.setHud(`POLARITY ${this.pennedCount()}/${NEED} - ${this.polarity.toUpperCase()} - ${t} - ${Math.ceil(Math.max(0, this.timeLeft))}s`);
  }

  debug() {
    return {
      active: this.active,
      visible: this.group.visible,
      polarity: this.polarity,
      penned: this.pennedCount(),
      cars: this.field.length,
      timeLeft: Math.max(0, this.timeLeft),
      open: this.open(),
    };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.clearCars();
    this.startRing.remove();
    this.penRing.remove();
    this.fieldRing.remove();
    for (const g of this.gateRings) g.remove();
    this.setHud('');
    this.hud?.remove();
    this.game.gfx.scene.remove(this.group);
    this.game.gfx.scene.remove(this.penGroup);
    for (const g of this.staticGeos) g.dispose();
    for (const g of this.penGeos) g.dispose();
    delete (this.game as any).polarityPursuit;
  }
}

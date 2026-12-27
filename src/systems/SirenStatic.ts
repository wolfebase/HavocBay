/**
 * S1948 Siren Static - hide inside the dead zone.
 * The fun is a moving dead zone: a jammer ring (radius 25 m) makes heat fall
 * 3 per second inside it, but the ring drifts 4 m/s and shrinks 1 m every
 * 10 s, so you shadow the ring through a patrol instead of outrunning it.
 * Stay jammed for 90 s and clear 2 stars to bank PAY.big. Leaving the ring
 * costs 10 s of progress; a patrol within 5 m adds 15 heat. 16:00-23:00.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';

const CX = 24, CZ = 316;          // pavement 12 m south of street z = 328
const SX = 24, SZ = 316;           // start: on the pavement, every prop >= 11 m from a road line
const NEAR = 300;
const OPEN_H = 16, CLOSE_H = 23;
const GOAL_S = 90, START_R = 25, MIN_R = 10, DRIFT = 4;
interface Patrol { x: number; z: number; yaw: number; dist: number; vehicle: Vehicle | null; mesh: THREE.Group | null }

export class SirenStatic implements System {
  static anchor = { x: CX, z: CZ, r: 140 };
  private group = new THREE.Group();
  private ring: InstHandle | null = null;
  private beacon: InstHandle | null = null;
  private geos: THREE.BufferGeometry[] = [];
  private blip: Blip = { x: SX, z: SZ, color: '#35e0ff', size: 10 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;

  private active = false;
  private progress = 0;            // jammed seconds banked
  private rx = SX; private rz = SZ;        // ring centre
  private vx = 1; private vz = 0;          // drift velocity (m/s)
  private radius = START_R;
  private inside = false;
  private tickAcc = 0;
  private idleRingSet = false;
  private shrinkAcc = 0;
  private patrols: Patrol[] = [];

  constructor(private game: Game) {
    (game as any).sirenStatic = this;
    this.group.name = 'siren-static';
    this.game.gfx.scene.add(this.group);
    this.build();
    this.ring = inst.add('ring', { x: SX, y: 0.05, z: SZ, scale: START_R, color: 0x35e0ff, owner: this.group });
    this.beacon = inst.add('orb', { x: SX, y: 2.2, z: SZ, scale: 0.5, color: 0x35e0ff, owner: this.group });
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.finish(false, 'WIPED OUT'); });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#9fe8ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
  }

  private build() {
    // One merged vertex-coloured mesh: jammer foot, plinth and signal dishes
    // on the sidewalk, so the stall reads from the road.
    const parts: THREE.BufferGeometry[] = [];
    const tint = (g: THREE.BufferGeometry, hex: number) => {
      const c = new THREE.Color(hex), n = g.attributes.position.count, arr = new Float32Array(n * 3);
      for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
      g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
      return g;
    };
    const box = (w: number, h: number, d: number, x: number, y: number, z: number, hex: number) => {
      parts.push(tint(new THREE.BoxGeometry(w, h, d).toNonIndexed(), hex).translate(x, y, z));
    };
    box(3.4, 0.3, 3.4, SX, 0.15, SZ, 0x2a3138);          // plinth
    box(1.1, 1.6, 1.1, SX, 1.1, SZ, 0x4a5560);          // jammer cabinet
    box(1.3, 0.18, 1.3, SX, 2.0, SZ, 0x35e0ff);         // glowing cap
    box(0.16, 1.4, 0.16, SX + 0.4, 2.7, SZ, 0x9fb3c4);  // mast
    box(0.7, 0.7, 0.16, SX + 0.4, 3.2, SZ, 0x35e0ff);   // dish plate
    box(0.5, 0.5, 0.5, SX - 2.2, 0.25, SZ + 1.4, 0x35e0ff);
    box(0.5, 0.5, 0.5, SX + 2.2, 0.25, SZ + 1.4, 0x35e0ff);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      this.geos.push(geo);
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.6, metalness: 0.45 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    props.add(this.group, 'stall', { x: SX - 3.4, z: SZ - 3.2, rotY: 0.25, text: 'JAM', color: 0x35e0ff });
    props.add(this.group, 'lamp', { x: SX + 3.4, z: SZ - 3.2 });
    props.add(this.group, 'neon', { x: SX, y: 4.2, z: SZ + 1.2, rotY: Math.PI, text: 'JAM', color: 0x35e0ff });
    props.add(this.group, 'crates', { x: SX + 3.6, z: SZ + 2.8, rotY: -0.3 });
    props.add(this.group, 'barrier', { x: SX - 3.4, z: SZ + 2.6, rotY: 0.2 });
    props.add(this.group, 'floodlight', { x: SX + 4.4, z: SZ - 3.2, rotY: -0.3, color: 0x35e0ff });
  }

  busy(): boolean { return this.active; }

  debug() {
    return { active: this.active, visible: this.group.visible, progress: Math.round(this.progress), radius: Math.round(this.radius), inside: this.inside, rx: Math.round(this.rx), rz: Math.round(this.rz), patrols: this.patrols.length, stars: this.game.wanted?.level ?? -1, hour: Math.floor(this.game.gfx.timeOfDay) };
  }

  start() {
    if (this.active || this.disposed || this.game.dead) return;
    const h = this.game.gfx.timeOfDay;
    if (h < OPEN_H || h >= CLOSE_H) { this.game.hud.toast('SIREN STATIC CLOSED', 'Open 16:00-23:00'); return; }
    this.active = true;
    this.progress = 0; this.rx = SX; this.rz = SZ; this.vx = 1; this.vz = 0;
    this.radius = START_R; this.inside = false; this.tickAcc = 0; this.shrinkAcc = 0;
    // Seed two stars so there is something to clear; the ring does the work.
    try {
      const w = this.game.wanted as { level?: number; heat?: number; addHeat?: (h: number) => void } | undefined;
      if (w && typeof w.addHeat === 'function' && (w.level ?? 0) < 2) w.addHeat(200 - Math.max(0, w.heat ?? 0));
    } catch { /* wanted is a bonus */ }
    this.spawnPatrols();
    this.game.bus.emit('mission', { kind: 'start', id: 'siren-static', text: 'Stay in the dead zone for 90 seconds' });
    this.game.hud.toast('SIREN STATIC', 'Stay inside the ring - heat falls, the ring drifts and shrinks');
    (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5 });
  }

  stop() { if (this.active) this.finish(false, 'JAM STOPPED'); }

  private finish(win: boolean, why: string) {
    if (!this.active) return;
    this.active = false;
    if (win) {
      this.game.bus.emit('cash', { amount: PAY.big, reason: 'siren static' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'siren-static' });
      this.game.hud.toast('DEAD ZONE HELD', `+${PAY.big} dollars - two stars cleared`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'siren-static' });
      if (this.progress > 0) this.game.hud.toast('SIREN STATIC FAILED', why);
    }
    this.setHud('');
    this.clearPatrols();
    if (this.ring) { this.ring.setColor(0x35e0ff); this.ring.setVisible(true); }
    if (this.beacon) this.beacon.setVisible(true);
  }

  private spawnPatrols() {
    this.clearPatrols();
    const hasSpawn = typeof this.game.spawnVehicle === 'function';
    for (let i = 0; i < 4; i++) {
      const p: Patrol = { x: 0, z: 0, yaw: 0, dist: i * 38, vehicle: null, mesh: null };
      if (hasSpawn) {
        try {
          const kind = 'police' in VEHICLE_SPECS ? 'police' : 'sedan';
          p.vehicle = this.game.spawnVehicle(kind, new THREE.Vector3(SX, 0.9, SZ), 0, 0x223344);
          p.vehicle.input.handbrake = true;
        } catch { p.vehicle = null; }
      }
      if (!p.vehicle) {
        // Fallback: a local merged patrol mesh, only when spawnVehicle failed.
        const g = new THREE.Group();
        const body = new THREE.Mesh(new THREE.BoxGeometry(4.2, 0.9, 1.9).toNonIndexed(), mats.std({ color: 0x223344, roughness: 0.4, metalness: 0.5 }));
        body.position.y = 0.75; body.castShadow = false;
        const top = new THREE.Mesh(new THREE.BoxGeometry(2.2, 0.7, 1.7).toNonIndexed(), mats.std({ color: 0x11151a, roughness: 0.3, metalness: 0.6 }));
        top.position.set(-0.2, 1.5, 0); top.castShadow = false;
        const bar = new THREE.Mesh(new THREE.BoxGeometry(1.2, 0.18, 1.5).toNonIndexed(), mats.basic({ color: 0xff4444 }));
        bar.position.set(-0.2, 2.0, 0);
        g.add(body, top, bar);
        this.geos.push(body.geometry as THREE.BufferGeometry, top.geometry as THREE.BufferGeometry, bar.geometry as THREE.BufferGeometry);
        this.group.add(g);
        p.mesh = g;
      }
      this.patrols.push(p);
    }
  }

  private clearPatrols() {
    for (const p of this.patrols) {
      if (p.vehicle && !p.vehicle.destroyed && this.game.player.vehicle !== p.vehicle && this.game.vehicles.includes(p.vehicle)) {
        try { this.game.removeVehicle(p.vehicle); } catch { /* already gone */ }
      }
      if (p.mesh) this.group.remove(p.mesh);
    }
    this.patrols.length = 0;
  }

  // Perimeter loop on the roads around the home block: x 0..82, z 246..328.
  private patrolPos(dist: number, out: { x: number; z: number; yaw: number }) {
    const x0 = 0, x1 = 82, z0 = 246, z1 = 328;
    const seg = [x1 - x0, z1 - z0, x1 - x0, z1 - z0];
    let d = ((dist % 328) + 328) % 328;
    for (let i = 0; i < 4; i++) {
      if (d <= seg[i]) {
        if (i === 0) { out.x = x0 + d; out.z = z0; out.yaw = Math.PI / 2; }
        else if (i === 1) { out.x = x1; out.z = z0 + d; out.yaw = 0; }
        else if (i === 2) { out.x = x1 - d; out.z = z1; out.yaw = -Math.PI / 2; }
        else { out.x = x0; out.z = z1 - d; out.yaw = Math.PI; }
        return;
      }
      d -= seg[i];
    }
    out.x = x0; out.z = z0; out.yaw = Math.PI / 2;
  }

  private stepPatrols(d: number) {
    const o = { x: 0, z: 0, yaw: 0 };
    for (const p of this.patrols) {
      p.dist += 6 * d;
      this.patrolPos(p.dist, o);
      p.x = o.x; p.z = o.z; p.yaw = o.yaw;
      if (p.vehicle && !p.vehicle.destroyed) {
        try {
          p.vehicle.body.setTranslation({ x: p.x, y: 0.9, z: p.z }, true);
          p.vehicle.body.setRotation({ x: 0, y: Math.sin(p.yaw / 2), z: 0, w: Math.cos(p.yaw / 2) }, true);
          p.vehicle.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
          p.vehicle.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
          p.vehicle.input.handbrake = true;
        } catch { /* physics busy */ }
      } else if (p.mesh) {
        p.mesh.position.set(p.x, 0, p.z);
        p.mesh.rotation.y = p.yaw;
      }
    }
  }

  private stepRing(d: number) {
    // Drift at 4 m/s, veering slowly; steer home once 22 m out so the ring
    // stays on the pavement of street z = 328 instead of wandering off.
    this.vz += Math.sin(this.game.time * 0.35) * 0.6 * d;
    const dx = this.rx - SX, dz = this.rz - SZ;
    if (dx * dx + dz * dz > 22 * 22) {
      const len = Math.hypot(dx, dz) || 1;
      this.vx += (-dx / len) * 2 * d; this.vz += (-dz / len) * 2 * d;
    }
    const sp = Math.hypot(this.vx, this.vz) || 1;
    const k = DRIFT / sp;
    this.rx += this.vx * k * d; this.rz += this.vz * k * d;
    this.idleRingSet = false;
    if (this.ring) this.ring.set(this.rx, 0.05, this.rz, this.radius);
    if (this.beacon) {
      this.beacon.set(this.rx, 2.2 + Math.sin(this.game.time * 3) * 0.25, this.rz);
      this.beacon.setColor(this.inside ? 0x3cdc5a : 0x35e0ff);
    }
  }

  private tick() {
    // 1 Hz jam check, only while active (near the ring by definition).
    this.shrinkAcc++;
    if (this.shrinkAcc >= 10) { this.shrinkAcc = 0; this.radius = Math.max(MIN_R, this.radius - 1); }
    const p = this.game.player.position;
    const inside = (p.x - this.rx) ** 2 + (p.z - this.rz) ** 2 <= this.radius * this.radius;
    if (this.inside && !inside) {
      this.progress = Math.max(0, this.progress - 10);
      this.game.hud.toast('LEFT THE DEAD ZONE', 'Progress -10 seconds');
    }
    this.inside = inside;
    if (inside) {
      this.progress = Math.min(GOAL_S, this.progress + 1);
      try {
        const w = this.game.wanted as { heat?: number } | undefined;
        if (w && typeof w.heat === 'number') w.heat = Math.max(0, w.heat - 3);
      } catch { /* wanted is a bonus */ }
    }
    // A patrol within 5 m re-flags the jammer: +15 heat, once per tick.
    for (const pt of this.patrols) {
      if ((p.x - pt.x) ** 2 + (p.z - pt.z) ** 2 < 25) {
        try { this.game.wanted?.addHeat?.(15); } catch { /* wanted is a bonus */ }
        this.game.hud.toast('PATROL SPOTTED', 'Heat +15 - get clear of the patrol');
        break;
      }
    }
    if (this.progress >= GOAL_S && (this.game.wanted?.level ?? 0) < 2) this.finish(true, '');
    else if (this.progress >= GOAL_S) this.game.hud.toast('STARS STILL UP', 'Stay jammed until the stars drop below 2');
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
    if (!near && !this.active) { this.setHud(''); return; }
    if (near) this.game.frameBlips.push(this.blip);
    const d = Math.min(dt, 0.05);
    if (this.active) {
      const h = this.game.gfx.timeOfDay;
      if (h < OPEN_H || h >= CLOSE_H) { this.finish(false, 'CLOSED'); return; }
      if (this.game.dead) { this.finish(false, 'WIPED OUT'); return; }
      this.stepRing(d);
      this.stepPatrols(d);
      this.tickAcc += d;
      if (this.tickAcc >= 1) { this.tickAcc = 0; this.tick(); if (!this.active) return; }
      const lvl = this.game.wanted?.level ?? 0;
      this.setHud(`JAM ${Math.floor(this.progress)}/${GOAL_S}s R${Math.round(this.radius)}m ${this.inside ? 'IN DEAD ZONE' : 'OUT'} STARS ${lvl}`);
    } else {
      this.setHud('');
      if (!this.idleRingSet) {
        this.idleRingSet = true;
        if (this.ring) { this.ring.set(SX, 0.05, SZ, START_R); this.ring.setVisible(true); }
        if (this.beacon) this.beacon.set(SX, 2.2, SZ);
      }
      const h = this.game.gfx.timeOfDay;
      const p = this.game.player.position;
      if (!this.game.dead && h >= OPEN_H && h < CLOSE_H && (p.x - SX) ** 2 + (p.z - SZ) ** 2 < 49) {
        (this.game as any).interact?.offer({
          id: 'siren-static', x: SX, y: 1, z: SZ, r: 7, priority: 3, vehicleOk: true,
          label: `Siren Static - hold the dead zone 90s, ${PAY.big} dollars`,
          act: () => this.start(),
        });
      }
    }
  }

  dispose() {
    this.disposed = true;
    if (this.active) this.active = false;
    this.clearPatrols();
    this.game.gfx.scene.remove(this.group);
    for (const g of this.geos) g.dispose();
    if (this.ring) { this.ring.remove(); this.ring = null; }
    if (this.beacon) { this.beacon.remove(); this.beacon = null; }
    this.hud?.remove();
    delete (this.game as any).sirenStatic;
  }
}

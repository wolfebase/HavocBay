import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';

const CX = 258, CZ = 28, NEAR = 300; // pavement east of x=246 (12 m), 2.4 m deep back to the house
const RUN_S = 240, RING_R = 5.5, VENT_R = 5, HEAT_TOP = 25;
// Course z stays on its old line (11 +- 6.4); only the garage set moved to the pavement.
const RINGS = [229, 251, 273, 295, 311].map((x, i) => ({ x, z: 11 + (i % 2 ? 6.4 : -6.4) }));
const VENTS = [219, 240, 262, 284, 306].map((x, i) => ({ x, z: 11 + (i % 2 ? -6.4 : 6.4) }));
const _m = new THREE.Matrix4();

export class SteamVentGarage implements System {
  static anchor = { x: CX, z: CZ, r: 140 };
  private group = new THREE.Group();
  private rings: InstHandle[] = [];
  private ringDiscs: InstHandle[] = [];
  private ventRings: InstHandle[] = [];
  private ventDiscs: InstHandle[] = [];
  private blip: Blip = { x: RINGS[0].x, z: RINGS[0].z, color: '#ff7a3c', size: 10 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private idx = 0;
  private timeLeft = 0;
  private heat = 0;
  private lockedT = 0;
  private checkAcc = 0;
  private ventFlash = 0;
  private ventCd = 0;
  private noCarT = 0;
  private spawned: Vehicle[] = [];
  private fallback: THREE.Mesh | null = null;
  private steamBlobs: THREE.Mesh[] = [];
  private steamGeo: THREE.SphereGeometry | null = null;
  private steamMat: THREE.MeshBasicMaterial | null = null;
  private myGeos: THREE.BufferGeometry[] = [];
  private best = 0;

  constructor(private game: Game) {
    (game as any).steamVentGarage = this;
    try { this.best = Number(JSON.parse(localStorage.getItem('havocbay-steamvent') ?? '{}').best) || 0; } catch { /* first run */ }
    this.group.name = 'steam-vent-garage';
    this.group.userData.hero = true;
    game.gfx.scene.add(this.group);
    this.build();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.stop(false, 'Wiped out'); });
  }

  private build() {
    // Garage on the sidewalk 24 m east of the x = 246 road, facing west toward it.
    props.add(this.group, 'neon', { x: CX - 0.9, y: 4.2, z: CZ, rotY: -Math.PI / 2, text: 'VENT', color: 0x35e0ff });
    props.add(this.group, 'floodlight', { x: CX - 0.9, z: CZ - 4.5, rotY: -Math.PI / 2 });
    props.add(this.group, 'floodlight', { x: CX - 0.9, z: CZ + 4.5, rotY: -Math.PI / 2 });
    props.add(this.group, 'barrels', { x: CX, z: CZ - 5, rotY: 0.3 });
    props.add(this.group, 'barrels', { x: CX, z: CZ + 5, rotY: -0.2 });
    props.add(this.group, 'tank', { x: CX, z: CZ + 6.5, rotY: 0.1 });
    props.add(this.group, 'lamp', { x: CX - 1, z: CZ - 3.5 });
    props.add(this.group, 'lamp', { x: CX - 1, z: CZ + 3.5 });
    props.add(this.group, 'crates', { x: CX - 0.5, z: CZ + 2.5, rotY: Math.PI / 2 });
    this.buildShed();
    for (const r of RINGS) {
      this.rings.push(inst.add('ring', { x: r.x, y: 0.06, z: r.z, scale: RING_R, color: 0xff7a3c, owner: this.group }));
      this.ringDiscs.push(inst.add('disc', { x: r.x, y: 0.04, z: r.z, scale: RING_R * 0.5, color: 0xff7a3c, owner: this.group }));
    }
    for (const v of VENTS) {
      this.ventRings.push(inst.add('ring', { x: v.x, y: 0.06, z: v.z, scale: VENT_R, color: 0x35e0ff, owner: this.group }));
      this.ventDiscs.push(inst.add('disc', { x: v.x, y: 0.04, z: v.z, scale: VENT_R * 0.55, color: 0x35e0ff, owner: this.group }));
    }
  }

  private buildShed() {
    // Thin garage on the pavement: 2.4 m deep (x 257.1..259.5), 12 m long, back to the house.
    const walls: THREE.BufferGeometry[] = [];
    const body = new THREE.BoxGeometry(2.4, 3.4, 12).toNonIndexed(); body.translate(CX, 1.7, CZ); walls.push(body);
    const roof = new THREE.BoxGeometry(2.9, 0.3, 12.6).toNonIndexed(); roof.translate(CX, 3.55, CZ); walls.push(roof);
    const door = new THREE.BoxGeometry(0.2, 3.0, 3.2).toNonIndexed(); door.translate(CX - 1.2, 1.5, CZ); walls.push(door);
    const trim = new THREE.BoxGeometry(0.15, 0.3, 12.6).toNonIndexed(); trim.translate(CX - 1.2, 3.35, CZ); walls.push(trim);
    const geo = mergeGeometries(walls, false); walls.forEach((g) => g.dispose());
    if (geo) { this.myGeos.push(geo); const m = new THREE.Mesh(geo, mats.std({ color: 0x5a6b76, roughness: 0.7, metalness: 0.4 })); m.castShadow = false; m.receiveShadow = true; this.group.add(m); }
    const pipes: THREE.BufferGeometry[] = [];
    for (const dz of [-4, 0, 4]) {
      const p = new THREE.CylinderGeometry(0.22, 0.22, 4.6, 10).toNonIndexed(); p.translate(CX - 1.3, 2.3, CZ + dz); pipes.push(p);
      const cap = new THREE.CylinderGeometry(0.34, 0.34, 0.4, 10).toNonIndexed(); cap.translate(CX - 1.3, 4.65, CZ + dz); pipes.push(cap);
    }
    const pgeo = mergeGeometries(pipes, false); pipes.forEach((g) => g.dispose());
    if (pgeo) { this.myGeos.push(pgeo); const m = new THREE.Mesh(pgeo, mats.std({ color: 0xb8c4cc, roughness: 0.35, metalness: 0.8 })); m.castShadow = false; this.group.add(m); }
    const glow = new THREE.BoxGeometry(0.1, 0.6, 3.4).toNonIndexed(); glow.translate(CX - 1.32, 2.7, CZ);
    const ggeo = mergeGeometries([glow], false); glow.dispose();
    if (ggeo) { this.myGeos.push(ggeo); const m = new THREE.Mesh(ggeo, mats.basic({ color: 0x35e0ff })); this.group.add(m); }
    this.buildValve();
  }

  /** Brass steam valve, as tall as a person, with slow steam from its grille. */
  private buildValve() {
    const vx = CX - 1.4, vz = CZ;
    const parts: THREE.BufferGeometry[] = [];
    const base = new THREE.BoxGeometry(0.7, 0.25, 0.7).toNonIndexed(); base.translate(vx, 0.13, vz); parts.push(base);
    const pipe = new THREE.CylinderGeometry(0.14, 0.16, 1.7, 10).toNonIndexed(); pipe.translate(vx, 0.95, vz); parts.push(pipe);
    const collar = new THREE.CylinderGeometry(0.24, 0.24, 0.25, 10).toNonIndexed(); collar.translate(vx, 1.55, vz); parts.push(collar);
    const wheel = new THREE.TorusGeometry(0.28, 0.05, 6, 12).toNonIndexed(); wheel.rotateX(Math.PI / 2); wheel.translate(vx, 1.82, vz); parts.push(wheel);
    for (let i = 0; i < 3; i++) { const sp = new THREE.BoxGeometry(0.05, 0.05, 0.5).toNonIndexed(); sp.rotateY(i * Math.PI / 3); sp.translate(vx, 1.82, vz); parts.push(sp); }
    const grille = new THREE.BoxGeometry(0.8, 0.18, 0.5).toNonIndexed(); grille.translate(vx, 0.3, vz + 0.55); parts.push(grille);
    const geo = mergeGeometries(parts, false); parts.forEach((g) => g.dispose());
    if (geo) { this.myGeos.push(geo); const m = new THREE.Mesh(geo, mats.std({ color: 0xb8924e, roughness: 0.35, metalness: 0.85 })); m.castShadow = false; this.group.add(m); }
    this.steamGeo = new THREE.SphereGeometry(0.22, 8, 6);
    this.steamMat = mats.uniqueBasic({ color: 0xeaf2f2, transparent: true, opacity: 0.55, depthWrite: false });
    const steamMat = this.steamMat;
    for (let i = 0; i < 4; i++) {
      const blob = new THREE.Mesh(this.steamGeo, steamMat); blob.position.set(vx, 0.4, vz + 0.55); blob.castShadow = false; blob.userData.noBatch = true;
      this.group.add(blob); this.steamBlobs.push(blob);
    }
  }

  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= 10 && h < 18; }

  start() {
    if (this.active || !this.open()) return;
    const gv: any = this.game as any;
    if (!this.game.player.vehicle && typeof gv.spawnVehicle === 'function' && 'sports' in VEHICLE_SPECS) {
      const v = gv.spawnVehicle('sports', new THREE.Vector3(VENTS[0].x, 0.9, CZ + 6.4), Math.PI / 2, 0xff7a3c);
      if (v) { v.input.handbrake = false; this.spawned.push(v); }
    } else if (!this.game.player.vehicle && typeof gv.spawnVehicle !== 'function') {
      this.buildFallback();
    }
    this.active = true; this.idx = 0; this.timeLeft = RUN_S; this.heat = 0;
    this.lockedT = 0; this.checkAcc = 0; this.ventFlash = 0; this.noCarT = 0;
    this.blip.x = RINGS[0].x; this.blip.z = RINGS[0].z;
    this.game.bus.emit('mission', { kind: 'start', id: 'steam-vent-garage', text: 'Sprint to 5 rings, vent before it boils' });
    this.game.hud.toast('STEAM VENT GARAGE', 'Speed over 90 km/h builds heat - hit cyan vents to cool down');
  }

  private buildFallback() {
    if (this.fallback) return;
    const body = new THREE.BoxGeometry(1.8, 0.6, 4.4).toNonIndexed(); body.translate(0, 0.6, 0);
    const cab = new THREE.BoxGeometry(1.6, 0.55, 2).toNonIndexed(); cab.translate(0, 1.15, -0.3);
    const geo = mergeGeometries([body, cab], false); body.dispose(); cab.dispose();
    if (!geo) return;
    this.myGeos.push(geo);
    this.fallback = new THREE.Mesh(geo, mats.std({ color: 0xff7a3c, roughness: 0.4, metalness: 0.5 }));
    this.fallback.position.set(VENTS[0].x, 0, CZ + 6.4); this.fallback.castShadow = false;
    this.group.add(this.fallback);
  }

  stop(ok: boolean, reason = '') {
    if (!this.active) return;
    this.active = false; this.lockedT = 0;
    for (const c of this.spawned) if (!c.destroyed && this.game.player.vehicle !== c) { try { this.game.removeVehicle(c); } catch { /* gone */ } }
    this.spawned.length = 0;
    if (this.fallback) { this.group.remove(this.fallback); this.fallback = null; }
    this.setHud('');
    this.game.bus.emit('mission', { kind: ok ? 'pass' : 'fail', id: 'steam-vent-garage', text: reason || 'Vent run ended' });
  }

  private hitRing() {
    const cool = this.heat < 60;
    if (cool) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'vent delivery ring' });
      this.game.hud.toast(`RING ${this.idx + 1} COOL`, `+${PAY.job} dollars - heat ${Math.round(this.heat)}%`);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5 });
    } else {
      this.game.hud.toast(`RING ${this.idx + 1} HOT`, `Heat ${Math.round(this.heat)}% - no pay, vent before the next one`);
    }
    this.idx++;
    if (this.idx >= RINGS.length) {
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'steam vent gig' });
      this.best = Math.max(this.best, 5);
      try { localStorage.setItem('havocbay-steamvent', JSON.stringify({ best: this.best })); } catch { /* private */ }
      this.stop(true, 'All 5 rings delivered - gig banked');
      return;
    }
    this.blip.x = RINGS[this.idx].x; this.blip.z = RINGS[this.idx].z;
  }

  private missRing() {
    this.game.hud.toast(`RING ${this.idx + 1} MISSED`, 'Drove past - heat stays up');
    this.idx++;
    if (this.idx >= RINGS.length) { this.stop(false, 'Ran out of rings'); return; }
    this.blip.x = RINGS[this.idx].x; this.blip.z = RINGS[this.idx].z;
  }

  private boil() {
    this.lockedT = 10; this.heat = 40; this.timeLeft = Math.max(0, this.timeLeft - 10);
    this.game.bus.emit('cash', { amount: -50, reason: 'engine boiled' });
    this.game.hud.toast('ENGINE BOILED', 'Locked for 10 seconds - 50 dollars lost');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.6 });
  }

  update(dt: number) {
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const near = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < NEAR * NEAR;
    this.group.visible = near;
    if (!near) return;
    for (let i = 0; i < this.steamBlobs.length; i++) {
      const ph = (this.game.time * 0.45 + i * 0.37) % 1.6;
      this.steamBlobs[i].position.set(CX - 1.4 + Math.sin(ph * 3 + i) * 0.12, 0.35 + ph, CZ + 0.55 + Math.cos(ph * 2.4 + i) * 0.1);
      const sc = Math.max(0.3, 1.15 - ph * 0.45); this.steamBlobs[i].scale.set(sc, sc * 1.3, sc);
    }
    for (let i = 0; i < this.rings.length; i++) {
      const col = !this.active ? 0xff7a3c : i < this.idx ? 0x3cdc5a : i === this.idx ? 0xffd23f : 0xff7a3c;
      this.rings[i].setColor(col); this.ringDiscs[i].setColor(col);
    }
    const vCol = this.ventFlash > 0 ? 0xffffff : 0x35e0ff;
    for (let i = 0; i < this.ventRings.length; i++) { this.ventRings[i].setColor(vCol); this.ventDiscs[i].setColor(vCol); }
    if (this.ventFlash > 0) this.ventFlash -= d;
    if (this.ventCd > 0) this.ventCd -= d;
    if (!this.active) {
      this.setHud('');
      if (this.open() && !this.game.dead) {
        const p = this.game.player.position;
        if ((p.x - CX) ** 2 + (p.z - CZ) ** 2 < 100) {
          (this.game as any).interact?.offer({
            id: 'steam-vent-start', x: CX, y: 1, z: CZ, r: 10, priority: 3, vehicleOk: true,
            label: `Vent run - 5 rings, ${PAY.job} dollars each, ${PAY.gig} dollars gig`,
            act: () => this.start(),
          });
        }
      }
      return;
    }
    this.timeLeft -= d;
    if (this.timeLeft <= 0) { this.stop(false, 'Time up'); return; }
    const pv = this.game.player.vehicle ?? null;
    if (!pv && !this.fallback) {
      this.noCarT += d;
      if (this.noCarT > 2) { this.stop(false, 'No car'); return; }
    } else this.noCarT = 0;
    const p = this.game.player.position;
    const speed = pv ? Math.abs(pv.speed) : 0;
    if (this.lockedT > 0) {
      this.lockedT -= d;
      if (pv) { pv.input.handbrake = true; pv.input.throttle = 0; }
    }
    // Heat check 10 Hz, only while driving.
    this.checkAcc += d;
    if (pv && this.lockedT <= 0 && this.checkAcc >= 0.1) {
      this.checkAcc = 0;
      this.heat += speed > HEAT_TOP ? 18 * 0.1 : -5 * 0.1;
      if (this.heat < 0) this.heat = 0;
      if (this.heat >= 100) this.boil();
    }
    // Vents: driving through one drops heat by 25.
    if (pv && this.lockedT <= 0 && this.ventCd <= 0) {
      for (let i = 0; i < VENTS.length; i++) {
        const v = VENTS[i];
        if ((p.x - v.x) ** 2 + (p.z - v.z) ** 2 < VENT_R * VENT_R) {
          if (this.heat > 0) { this.heat = Math.max(0, this.heat - 25); this.ventFlash = 0.6; this.ventCd = 1.5; this.game.hud.toast('VENTED', `Heat down to ${Math.round(this.heat)}%`); break; }
        }
      }
    }
    const r = RINGS[this.idx];
    if (r && pv) {
      if ((p.x - r.x) ** 2 + (p.z - r.z) ** 2 < RING_R * RING_R) this.hitRing();
      else if (p.x > r.x + RING_R + 1.5 && speed > 1) this.missRing();
    }
    if (!this.active) return;
    const mm = Math.floor(Math.max(0, this.timeLeft) / 60), ss = Math.floor(Math.max(0, this.timeLeft) % 60);
    const state = this.lockedT > 0 ? `BOILED ${Math.ceil(this.lockedT)}s` : `HEAT ${Math.round(this.heat)}%`;
    this.setHud(`${state} - ring ${this.idx + 1}/5 - ${Math.round(speed * 3.6)} km/h - ${mm}:${String(ss).padStart(2, '0')}`);
    this.game.frameBlips.push(this.blip);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  busy(): boolean { return this.active; }
  debug() {
    return { active: this.active, visible: this.group.visible, ring: this.idx, heat: Math.round(this.heat), locked: this.lockedT > 0, timeLeft: Math.round(this.timeLeft), open: this.open(), spawned: this.spawned.length };
  }

  dispose() {
    this.disposed = true;
    for (const c of this.spawned) if (!c.destroyed && this.game.player.vehicle !== c) { try { this.game.removeVehicle(c); } catch { /* gone */ } }
    this.spawned.length = 0;
    for (const r of this.rings) r.remove();
    for (const r of this.ringDiscs) r.remove();
    for (const r of this.ventRings) r.remove();
    for (const r of this.ventDiscs) r.remove();
    this.hud?.remove();
    this.game.gfx.scene.remove(this.group);
    this.steamGeo?.dispose(); this.steamGeo = null; this.steamMat?.dispose(); this.steamMat = null; this.steamBlobs.length = 0;
    for (const g of this.myGeos) g.dispose();
    this.myGeos.length = 0;
    delete (this.game as any).steamVentGarage;
  }
}

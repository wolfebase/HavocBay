/**
 * S980 Airfield Fuel Theft - steal the bowser, keep it rolling.
 * At (276, 460), 06:00-12:00, steal the parked fuel bowser for a 4-minute
 * theft: 4 blipped fuel drums in order, hold 1.5 s at each to load one
 * (PAY.petty each, +25% while wanted), finishing pays PAY.big. A ground-crew
 * ped patrols the apron - spotted within 4 m costs 10 s. No tanker kind
 * exists in VEHICLE_SPECS, so the closest heavy truck stands in as the bowser.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';import { prop } from '../render/PropInst';

import { PAY } from './Bank';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = 748, CZ = 330; // open ground beside the runway
const NEAR = 400;
const DURATION = 240;
const HOLD_S = 1.5;
const LOAD_R = 5;
const STEAL_R = 7;
const SPOT_R = 4;
const SPOT_COST = 10;
const OPEN_H = 6, CLOSE_H = 12;
const COOLDOWN = 30;

const DRUMS: readonly (readonly [number, number])[] = [
  [CX - 12, CZ - 14], [CX + 12, CZ - 19], [CX - 15, CZ + 15], [CX + 17, CZ + 19],
];
const GUARD_WAYPOINTS: readonly (readonly [number, number])[] = [
  [CX - 14, CZ - 8], [CX + 16, CZ - 8], [CX + 16, CZ + 18], [CX - 14, CZ + 18],
];

export class AirfieldFuelTheft implements System {
  static anchor = { x: CX, z: CZ, r: 90 };

  private group = new THREE.Group();
  private dynGroup = new THREE.Group();
  private ring: InstHandle;
  private coneA: InstHandle;
  private coneB: InstHandle;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ffcc33', size: 10 };
  private drumMeshes: THREE.Mesh[] = [];
  private loadedMeshes: THREE.Mesh[] = [];
  private geos: THREE.BufferGeometry[] = [];
  private bowser: Vehicle | null = null;
  private crew: CharacterModel | null = null;
  private crewWp = 0;
  private spotCd = 0;
  private state: 'idle' | 'active' = 'idle';
  private idx = 0;
  private timeLeft = 0;
  private cooldown = 0;
  private pollT = 0;
  private airfieldSeen = false;
  private disposed = false;

  constructor(private game: Game) {
    (game as any).airfieldFuelTheft = this;
    this.group.name = 'airfield-fuel-theft';
    this.dynGroup.name = 'airfield-fuel-theft-dyn';
    this.dynGroup.visible = false;
    this.buildKit();
    this.buildDrums();
    game.gfx.scene.add(this.group);
    game.gfx.scene.add(this.dynGroup);
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 4, color: 0xffcc33, owner: this.dynGroup, visible: false });
    this.coneA = inst.add(prop('cone'), { x: CX - 4, y: 0, z: CZ + 5, owner: this.dynGroup, visible: false });
    this.coneB = inst.add(prop('cone'), { x: CX + 4, y: 0, z: CZ + 5, owner: this.dynGroup, visible: false });
    if (game.hud?.region) {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      game.hud.region('bc').appendChild(this.hud);
    }
  }

  busy(): boolean { return this.state === 'active'; }

  debug() {
    return {
      active: this.state === 'active',
      visible: this.group.visible || this.dynGroup.visible,
      state: this.state,
      loaded: this.idx,
      timeLeft: this.state === 'active' ? Math.ceil(this.timeLeft) : 0,
      hoursOpen: this.hoursOpen(),
      airfieldSeen: this.airfieldSeen,
      bowserParked: !!this.bowser && !this.bowser.destroyed,
    };
  }

  private hoursOpen() {
    const h = this.game.gfx.timeOfDay;
    return h >= OPEN_H && h < CLOSE_H;
  }

  private bowserKind(): string {
    for (const k of ['tanker', 'bowser', 'fuel', 'truck', 'delivery', 'van']) if (k in VEHICLE_SPECS) return k;
    return 'sedan';
  }

  private buildKit() {
    const parts: THREE.BufferGeometry[] = [];
    const box = (w: number, h: number, d: number, x: number, y: number, z: number, yaw = 0) => {
      const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
      if (yaw) g.rotateY(yaw);
      g.translate(x, y, z);
      parts.push(g);
    };
    const cyl = (r: number, h: number, x: number, y: number, z: number) => {
      const g = new THREE.CylinderGeometry(r, r, h, 14).toNonIndexed();
      g.translate(x, y, z);
      parts.push(g);
    };
    box(10, 0.25, 4, CX - 12, 0.12, CZ - 12); // fuel-farm apron slab
    cyl(1.6, 3.2, CX - 16, 1.6, CZ - 12); cyl(1.6, 3.2, CX - 11, 1.6, CZ - 12); cyl(1.6, 3.2, CX - 6, 1.6, CZ - 12);
    box(0.4, 2.4, 0.4, CX + 13, 1.2, CZ + 10); box(0.4, 2.4, 0.4, CX + 19, 1.2, CZ + 10);
    box(6.4, 0.25, 0.3, CX + 16, 2.5, CZ + 10); // canopy bar
    box(2.2, 1.1, 1.1, CX + 16, 0.55, CZ + 14);
    const merged = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!merged) return;
    this.geos.push(merged);
    const mesh = new THREE.Mesh(merged, mats.std({ color: 0xb8b0a0, roughness: 0.85 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
  }

  private buildDrums() {
    DRUMS.forEach(([x, z]) => {
      const geo = new THREE.CylinderGeometry(0.55, 0.55, 1.1, 12);
      this.geos.push(geo);
      const m = new THREE.Mesh(geo, mats.std({ color: 0xd8562c, roughness: 0.55, metalness: 0.35 }));
      m.position.set(x, 0.55, z);
      m.castShadow = false; m.visible = false;
      this.dynGroup.add(m);
      this.drumMeshes.push(m);
    });
    for (let i = 0; i < DRUMS.length; i++) {
      const geo = new THREE.CylinderGeometry(0.45, 0.45, 0.9, 10);
      this.geos.push(geo);
      const m = new THREE.Mesh(geo, mats.std({ color: 0xe8a020, roughness: 0.55, metalness: 0.3 }));
      m.castShadow = false; m.visible = false;
      this.dynGroup.add(m);
      this.loadedMeshes.push(m);
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private ensureBowser() {
    if (this.bowser && !this.bowser.destroyed) return;
    this.bowser = null;
    try {
      const v = this.game.spawnVehicle(this.bowserKind(), new THREE.Vector3(CX, 0.9, CZ), 0, 0xe8b020);
      v.input.handbrake = true; v.input.throttle = 0; v.input.steer = 0;
      this.bowser = v;
    } catch { /* spawn failed: retry next frame */ }
  }

  private startTheft() {
    if (this.state === 'active' || this.cooldown > 0 || !this.bowser || this.bowser.destroyed) return;
    if (!this.hoursOpen()) { this.game.hud.toast('AIRFIELD CLOSED', `Fuel thefts run ${OPEN_H}:00-${CLOSE_H}:00`); return; }
    this.state = 'active';
    this.idx = 0;
    this.timeLeft = DURATION;
    this.spotCd = 0;
    this.bowser.input.handbrake = false;
    this.dynGroup.visible = true;
    this.drumMeshes.forEach((d) => { d.visible = true; });
    this.loadedMeshes.forEach((d) => { d.visible = false; });
    this.spawnCrew();
    this.markDrum();
    this.game.bus.emit('crime', { kind: 'airfield-fuel-theft', heat: 60, position: this.game.player.position.clone() });
    this.game.wanted.addHeat(40);
    this.game.bus.emit('mission', { kind: 'start', id: 'airfield-fuel-theft', text: 'Load 4 fuel drums onto the stolen bowser' });
    this.game.hud.toast('BOWSER STOLEN', 'Keep it rolling - load 4 fuel drums in 4 minutes');
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
  }

  private spawnCrew() {
    if (this.crew) return;
    try {
      const m = new CharacterModel(MODELS.man);
      m.applyLook(randomLook('worker', false, () => 0.41));
      m.object.position.set(GUARD_WAYPOINTS[0][0], 0, GUARD_WAYPOINTS[0][1]);
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.dynGroup.add(m.object);
      this.crew = m;
    } catch { this.crew = null; }
  }

  private markDrum() {
    const [x, z] = DRUMS[this.idx];
    this.ring.set(x, 0.06, z, 4);
    this.ring.setVisible(true);
    this.coneA.set(x - 3, 0, z - 3, 1); this.coneA.setVisible(true);
    this.coneB.set(x + 3, 0, z + 3, 1); this.coneB.setVisible(true);
    this.blip.x = x; this.blip.z = z;
  }

  private loadDrum() {
    if (this.state !== 'active') return;
    const wanted = this.game.wanted.level > 0;
    const pay = wanted ? Math.round(PAY.petty * 1.25) : PAY.petty;
    this.drumMeshes[this.idx].visible = false;
    const loaded = this.loadedMeshes[this.idx];
    loaded.visible = true;
    this.idx++;
    this.game.bus.emit('cash', { amount: pay, reason: 'airfield fuel drum' });
    this.game.bus.emit('crime', { kind: 'airfield-fuel-theft', heat: 15, position: this.game.player.position.clone() });
    this.game.wanted.addHeat(10);
    this.game.hud.toast(`DRUM ${this.idx}/4 LOADED`, wanted ? `Wanted bonus - +${pay} dollars` : `+${pay} dollars`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/success_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    if (this.idx >= DRUMS.length) this.finish(true);
    else this.markDrum();
  }

  private finish(ok: boolean, why = '') {
    if (this.state !== 'active') return;
    this.state = 'idle';
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.big, reason: 'airfield fuel theft complete' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'airfield-fuel-theft' });
      this.game.hud.toast('FUEL SECURED', `All 4 drums - bonus +${PAY.big} dollars`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'airfield-fuel-theft' });
      this.game.hud.toast('FUEL THEFT FAILED', why || 'Out of time');
    }
    this.clearRun();
    this.cooldown = COOLDOWN;
    this.setHud('');
  }

  private clearRun() {
    // Keep a bowser the player is driving (do not rip it from under them); it respawns after the cooldown.
    if (this.bowser && !this.bowser.destroyed && this.game.player?.vehicle !== this.bowser) {
      try { this.bowser.input.throttle = 0; this.bowser.input.steer = 0; this.bowser.input.handbrake = true; this.game.removeVehicle(this.bowser); } catch { /* gone */ }
    }
    this.bowser = null;
    if (this.crew) { this.dynGroup.remove(this.crew.object); this.crew = null; }
    this.drumMeshes.forEach((d) => { d.visible = false; });
    this.loadedMeshes.forEach((d) => { d.visible = false; });
    this.dynGroup.visible = false;
    this.ring.setVisible(false); this.coneA.setVisible(false); this.coneB.setVisible(false);
  }

  private updateCrew(dt: number) {
    const g = this.crew;
    if (!g) return;
    const [tx, tz] = GUARD_WAYPOINTS[this.crewWp];
    const o = g.object;
    const dx = tx - o.position.x, dz = tz - o.position.z;
    const dist = Math.hypot(dx, dz);
    if (dist < 1.2) { this.crewWp = (this.crewWp + 1) % GUARD_WAYPOINTS.length; return; }
    const speed = 1.5;
    o.position.x += (dx / dist) * speed * dt;
    o.position.z += (dz / dist) * speed * dt;
    o.rotation.y = Math.atan2(dx, dz);
    try { g.play('walk', 0); } catch { /* clip loading */ }
    if (this.spotCd > 0) return;
    const p = this.game.player.position;
    if (Math.hypot(p.x - o.position.x, p.z - o.position.z) < SPOT_R) {
      this.spotCd = 3;
      this.timeLeft = Math.max(0, this.timeLeft - SPOT_COST);
      this.game.wanted.addHeat(25);
      this.game.hud.toast('SPOTTED BY GROUND CREW', `-${SPOT_COST} seconds`);
      try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    }
  }

  private followLoaded() {
    if (!this.bowser || this.bowser.destroyed) return;
    const b = this.bowser.position;
    for (let i = 0; i < this.idx && i < this.loadedMeshes.length; i++) {
      const m = this.loadedMeshes[i];
      m.visible = true;
      m.position.set(b.x + (i - 1.5) * 1.2, 2.3, b.z + (i % 2 ? 0.8 : -0.8));
    }
  }

  update(dt: number) {
    if (this.disposed) return;
    if (this.cooldown > 0) this.cooldown -= dt;
    if (this.spotCd > 0) this.spotCd -= dt;
    const p = this.game.player?.position;
    if (!p || this.game.dead) {
      if (this.state === 'active') this.finish(false, 'Run over');
      this.setHud('');
      return;
    }
    this.pollT -= dt;
    if (this.pollT <= 0) {
      this.pollT = 0.25;
      this.airfieldSeen = !!this.game.feature('IslandAirfield');
    }
    if (this.state === 'active') {
      this.timeLeft -= dt;
      if (this.timeLeft <= 0) { this.finish(false, 'Out of time - bowser impounded'); return; }
      const cam = this.game.gfx.camera.position;
      const camFar = Math.hypot(cam.x - CX, cam.z - CZ) > NEAR;
      const [lx, lz] = DRUMS[this.idx];
      const wanted = this.game.wanted.level > 0;
      this.setHud(`FUEL ${this.idx + 1}/4 - ${Math.ceil(this.timeLeft)}s left${wanted ? ' - wanted +25%' : ''}`);
      this.blip.x = lx; this.blip.z = lz;
      this.game.frameBlips.push(this.blip);
      if (!camFar) {
        this.updateCrew(dt);
        this.followLoaded();
        const inter = (this.game as any).interact;
        if (inter && Math.hypot(p.x - lx, p.z - lz) < LOAD_R) {
          inter.offer({
            id: 'airfield-fuel-load', x: lx, y: 1, z: lz, r: LOAD_R, priority: 8,
            vehicleOk: true, hold: HOLD_S,
            label: `Hold to load drum ${this.idx + 1}/4 - ${wanted ? Math.round(PAY.petty * 1.25) : PAY.petty} dollars`,
            act: () => this.loadDrum(),
          });
        }
      }
      return;
    }

    const cam = this.game.gfx.camera.position;
    if (Math.hypot(cam.x - CX, cam.z - CZ) > NEAR) { this.group.visible = false; this.setHud(''); return; }
    this.group.visible = true;
    if (this.cooldown > 0 || !this.hoursOpen()) {
      this.setHud(this.hoursOpen() ? `FUEL BOWSER - restocking (${Math.ceil(this.cooldown)}s)` : `FUEL THEFTS ${OPEN_H}:00-${CLOSE_H}:00`);
      const inter = (this.game as any).interact;
      if (inter && Math.hypot(p.x - CX, p.z - CZ) < STEAL_R) {
        inter.offer({
          id: 'airfield-fuel-closed', x: CX, y: 1, z: CZ, r: STEAL_R, priority: 3, vehicleOk: true,
          label: this.hoursOpen() ? 'Bowser is restocking' : `Fuel thefts ${OPEN_H}:00-${CLOSE_H}:00`,
          act: () => this.game.hud.toast('AIRFIELD CLOSED', `Fuel thefts run ${OPEN_H}:00-${CLOSE_H}:00`),
        });
      }
      return;
    }
    this.ensureBowser();
    this.setHud(`FUEL THEFT - steal the bowser, load 4 drums, bank ${PAY.big} dollars`);
    const inter = (this.game as any).interact;
    if (inter && this.bowser && !this.bowser.destroyed && Math.hypot(p.x - this.bowser.position.x, p.z - this.bowser.position.z) < STEAL_R) {
      inter.offer({
        id: 'airfield-fuel-steal', x: this.bowser.position.x, y: 1, z: this.bowser.position.z, r: STEAL_R, priority: 7, vehicleOk: true,
        label: `Steal the fuel bowser - 4 drums, ${PAY.big} dollars`,
        act: () => this.startTheft(),
      });
    }
  }

  dispose() {
    this.disposed = true;
    this.clearRun();
    this.game.gfx.scene.remove(this.group);
    this.game.gfx.scene.remove(this.dynGroup);
    for (const g of this.geos) g.dispose();
    this.ring.remove(); this.coneA.remove(); this.coneB.remove();
    this.hud?.remove();
    delete (this.game as any).airfieldFuelTheft;
  }
}

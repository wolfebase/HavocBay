/**
 * S2327 Beacon Fuel Heist - steal the light, then the fuel.
 * At (760, -460), 21:00-03:00, on a flat field 12 m off the country road at x=738:
 * a beacon tower sweeps a rotating beam across the fuel farm and the guards
 * follow the light. Grab 4 fuel loads in 6 minutes off the beam; a grab made
 * while the beam covers you adds 10 heat, a guard who catches you costs 10 s.
 * Kill the beacon at its base and the finish pays double (PAY.heist x2).
 * One beacon, one fuel batch (SharedInst), at most 3 guard peds, one blip.
 * Beam checks run 10 Hz only while a heist is live; camera > 300 m returns early.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = 760, CZ = -460;
const NEAR = 300;
const DURATION = 360;
const HOLD_S = 1.5;
const GRAB_R = 5;
const START_R = 7;
const BEACON_R = 5;
const SPOT_R = 4;
const SPOT_COST = 10;
const OPEN_H = 21, CLOSE_H = 3;
const COOLDOWN = 30;
const BEAM_RANGE = 55;
const BEAM_HALF = 0.42;
const BEAM_SPEED = Math.PI * 2 / 12; // full turn in 12 s

const LOADS: readonly (readonly [number, number])[] = [
  [748, -474], [772, -474], [748, -446], [772, -446],
];
const GUARD_START: readonly (readonly [number, number])[] = [
  [748, -460], [772, -460], [760, -438],
];

export class BeaconFuelHeist implements System {
  static anchor = { x: CX, z: CZ, r: 150 };

  private group = new THREE.Group();
  private dynGroup = new THREE.Group();
  private ring: InstHandle;
  private fuels!: InstBatch;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ffcc33', size: 10 };
  private geos: THREE.BufferGeometry[] = [];
  private beamHead = new THREE.Group();
  private beamMesh!: THREE.Mesh;
  private beamMat!: THREE.MeshBasicMaterial;
  private lampMat!: THREE.MeshStandardMaterial;
  private guards: CharacterModel[] = [];
  private truck: Vehicle | null = null;
  private state: 'idle' | 'active' = 'idle';
  private idx = 0;
  private timeLeft = 0;
  private cooldown = 0;
  private spotCd = 0;
  private beamAngle = 0;
  private beamOn = true;
  private beaconKilled = false;
  private beamCheckT = 0;
  private inBeam = false;
  private baseY = 0;
  private disposed = false;

  constructor(private game: Game) {
    (game as any).beaconFuelHeist = this;
    this.group.name = 'beacon-fuel-heist';
    this.dynGroup.name = 'beacon-fuel-heist-dyn';
    try { const y = game.city.heightAt(CX, CZ); if (Number.isFinite(y)) this.baseY = y; } catch { /* flat fallback */ }
    this.buildStatic();
    this.buildBeam();
    this.buildFuels();
    game.gfx.scene.add(this.group);
    game.gfx.scene.add(this.dynGroup);
    this.ring = inst.add('ring', { x: CX, y: this.baseY + 0.06, z: CZ, scale: 4, color: 0xffcc33, owner: this.dynGroup, visible: false });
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
      stolen: this.idx,
      timeLeft: this.state === 'active' ? Math.ceil(this.timeLeft) : 0,
      hoursOpen: this.hoursOpen(),
      beaconOn: this.beamOn,
      beaconKilled: this.beaconKilled,
      inBeam: this.inBeam,
      guards: this.guards.length,
      truckParked: !!this.truck && !this.truck.destroyed,
    };
  }

  stop() { this.finish(false, 'Heist called off'); }

  private hoursOpen() {
    const h = this.game.gfx.timeOfDay;
    return h >= OPEN_H || h < CLOSE_H;
  }

  private truckKind(): string {
    for (const k of ['tanker', 'truck', 'delivery', 'van']) if (k in VEHICLE_SPECS) return k;
    return 'sedan';
  }

  private buildStatic() {
    const parts: THREE.BufferGeometry[] = [];
    const box = (w: number, h: number, d: number, x: number, y: number, z: number, yaw = 0) => {
      const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
      if (yaw) g.rotateY(yaw);
      g.translate(x, y, z);
      parts.push(g);
    };
    const cyl = (r: number, h: number, x: number, y: number, z: number, seg = 12) => {
      const g = new THREE.CylinderGeometry(r, r, h, seg).toNonIndexed();
      g.translate(x, y, z);
      parts.push(g);
    };
    const y = this.baseY;
    // fuel farm: slab, tanks, pipes, pump island - all one merged mesh
    box(34, 0.25, 30, CX, y + 0.12, CZ);
    cyl(2.2, 4.2, CX - 12, y + 2.1, CZ - 12);
    cyl(2.2, 4.2, CX - 12, y + 2.1, CZ - 4);
    cyl(2.2, 4.2, CX + 13, y + 2.1, CZ + 12);
    box(0.5, 0.5, 12, CX - 12, y + 4.4, CZ - 8);
    box(2.4, 1.1, 1.2, CX + 8, y + 0.55, CZ + 9);
    box(0.4, 2.6, 0.4, CX + 4, y + 1.3, CZ + 9); box(0.4, 2.6, 0.4, CX + 12, y + 1.3, CZ + 9);
    box(8.4, 0.25, 0.35, CX + 8, y + 2.7, CZ + 9);
    // beacon tower: plinth, lattice legs, lantern housing, cap
    box(4, 0.5, 4, CX, y + 0.25, CZ);
    cyl(0.35, 9, CX - 0.9, y + 4.5, CZ - 0.9, 8); cyl(0.35, 9, CX + 0.9, y + 4.5, CZ - 0.9, 8);
    cyl(0.35, 9, CX - 0.9, y + 4.5, CZ + 0.9, 8); cyl(0.35, 9, CX + 0.9, y + 4.5, CZ + 0.9, 8);
    box(2.6, 0.4, 2.6, CX, y + 9.2, CZ);
    box(2.4, 1.6, 2.4, CX, y + 10.1, CZ);
    box(3, 0.35, 3, CX, y + 11.1, CZ);
    const merged = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!merged) return;
    this.geos.push(merged);
    const mesh = new THREE.Mesh(merged, mats.std({ color: 0x9aa3ad, roughness: 0.65, metalness: 0.35 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
    // dressing: gantry over the country road, FUEL neon, crates, barrels, floodlight
    try {
      props.add(this.group, 'gantry', { x: 738, z: CZ, rotY: Math.PI / 2, text: 'FUEL', color: 0xff7722 });
      props.add(this.group, 'neon', { x: CX + 14, y: y + 4.2, z: CZ + 14, rotY: -Math.PI / 2, text: 'FUEL', color: 0xffa028 });
      props.add(this.group, 'crates', { x: CX - 10, z: CZ + 13, rotY: 0.3, color: 0xff7722 });
      props.add(this.group, 'crates', { x: CX + 11, z: CZ - 13, rotY: -0.2, color: 0xffcc33 });
      props.add(this.group, 'barrels', { x: CX - 14, z: CZ + 8, rotY: 0.1, color: 0xd8562c });
      props.add(this.group, 'barrels', { x: CX + 14, z: CZ - 8, rotY: -0.15, color: 0x2f8f5b });
      props.add(this.group, 'floodlight', { x: CX - 15, z: CZ - 13, rotY: 0.6, color: 0xffe24a });
    } catch { /* prop kit optional */ }
  }

  private buildBeam() {
    this.lampMat = mats.unique({ color: 0xffe24a, emissive: 0xffc400, emissiveIntensity: 2, roughness: 0.3 });
    const lampGeo = new THREE.SphereGeometry(0.55, 14, 10);
    this.geos.push(lampGeo);
    const lamp = new THREE.Mesh(lampGeo, this.lampMat);
    lamp.position.set(0, 0, 1.4);
    lamp.castShadow = false;
    this.beamHead.add(lamp);
    this.beamMat = mats.uniqueBasic({ color: 0xffe24a, transparent: true, opacity: 0.32, depthWrite: false });
    const beamGeo = new THREE.BoxGeometry(1.1, 1.1, BEAM_RANGE).translate(0, 0, BEAM_RANGE / 2 + 1);
    this.geos.push(beamGeo);
    this.beamMesh = new THREE.Mesh(beamGeo, this.beamMat);
    this.beamMesh.castShadow = false;
    this.beamMesh.renderOrder = 5;
    this.beamHead.add(this.beamMesh);
    this.beamHead.position.set(CX, this.baseY + 10.1, CZ);
    this.dynGroup.add(this.beamHead);
  }

  private buildFuels() {
    this.fuels = inst.batch('box', LOADS.length, { owner: this.dynGroup, base: new THREE.Matrix4().makeScale(1.1, 1.6, 1.1), color: 0xd8562c });
    const _m = new THREE.Matrix4();
    LOADS.forEach(([x, z], i) => {
      _m.makeTranslation(x, this.baseY + 0.8, z);
      this.fuels.setMatrixAt(i, _m);
    });
    this.fuels.visible = false;
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private ensureTruck() {
    if (this.truck && !this.truck.destroyed) return;
    this.truck = null;
    try {
      const v = this.game.spawnVehicle(this.truckKind(), new THREE.Vector3(CX + 6, this.baseY + 0.9, CZ - 2), Math.PI / 2, 0xe8b020);
      v.input.handbrake = true; v.input.throttle = 0; v.input.steer = 0;
      this.truck = v;
    } catch { /* retry next frame */ }
  }

  private startHeist() {
    if (this.state === 'active' || this.cooldown > 0) return;
    if (!this.hoursOpen()) { this.game.hud.toast('BEACON DARK', `Heists run ${OPEN_H}:00-${CLOSE_H}:00`); return; }
    this.state = 'active';
    this.idx = 0;
    this.timeLeft = DURATION;
    this.spotCd = 0;
    this.beamOn = true;
    this.beaconKilled = false;
    this.beamCheckT = 0;
    this.inBeam = false;
    this.dynGroup.visible = true;
    this.fuels.visible = true;
    this.showFuels();
    this.spawnGuards();
    this.markLoad();
    this.game.bus.emit('crime', { kind: 'beacon-fuel-heist', heat: 60, position: this.game.player.position.clone() });
    try { this.game.wanted.addHeat(40); } catch { /* heat optional */ }
    this.game.bus.emit('mission', { kind: 'start', id: 'beacon-fuel-heist', text: 'Steal 4 fuel loads off the beam' });
    this.game.hud.toast('BEACON FUEL HEIST', 'Steal 4 loads - stay off the beam, kill the beacon for double');
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
  }

  private showFuels() {
    const _m = new THREE.Matrix4();
    LOADS.forEach(([x, z], i) => {
      _m.makeTranslation(x, i < this.idx ? -10 : this.baseY + 0.8, z); // stolen ones sink away
      this.fuels.setMatrixAt(i, _m);
    });
  }

  private spawnGuards() {
    this.guards.length = 0;
    for (let i = 0; i < GUARD_START.length; i++) {
      try {
        const m = new CharacterModel(MODELS.man);
        m.applyLook(randomLook('police', false, () => 0.31 + i * 0.11));
        m.object.position.set(GUARD_START[i][0], this.baseY, GUARD_START[i][1]);
        m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
        this.dynGroup.add(m.object);
        this.guards.push(m);
      } catch { /* fewer guards still works */ }
    }
  }

  private markLoad() {
    const [x, z] = LOADS[this.idx];
    this.ring.set(x, this.baseY + 0.06, z, 3.5);
    this.ring.setVisible(true);
    this.blip.x = x; this.blip.z = z;
  }

  private inBeamNow(): boolean {
    if (!this.beamOn) return false;
    const p = this.game.player.position;
    const dx = p.x - CX, dz = p.z - CZ;
    if (dx * dx + dz * dz > BEAM_RANGE * BEAM_RANGE) return false;
    let off = Math.atan2(dx, dz) - this.beamAngle;
    off = Math.atan2(Math.sin(off), Math.cos(off));
    return Math.abs(off) < BEAM_HALF;
  }

  private grabLoad() {
    if (this.state !== 'active') return;
    this.idx++;
    this.showFuels();
    const pay = PAY.petty;
    this.game.bus.emit('cash', { amount: pay, reason: 'beacon fuel load' });
    if (this.inBeam) {
      try { this.game.wanted.addHeat(10); } catch { /* heat optional */ }
      this.game.hud.toast(`LOAD ${this.idx}/4 - IN THE BEAM`, `+${pay} dollars - +10 heat`);
    } else {
      this.game.hud.toast(`LOAD ${this.idx}/4 STOLEN`, `Clean grab - +${pay} dollars`);
    }
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/success_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    if (this.idx >= LOADS.length) this.finish(true);
    else this.markLoad();
  }

  private toggleBeacon() {
    if (this.state !== 'active') return;
    this.beamOn = !this.beamOn;
    if (!this.beamOn) {
      this.beaconKilled = true;
      this.game.hud.toast('BEACON KILLED', 'No beam, no patrol - finish pays double');
    } else {
      this.game.hud.toast('BEACON LIT', 'The beam is back - guards follow it again');
    }
  }

  private finish(ok: boolean, why = '') {
    if (this.state !== 'active') return;
    this.state = 'idle';
    if (ok) {
      const bonus = this.beaconKilled ? PAY.heist * 2 : PAY.heist;
      this.game.bus.emit('cash', { amount: bonus, reason: 'beacon fuel heist complete' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'beacon-fuel-heist' });
      this.game.hud.toast(this.beaconKilled ? 'BEACON KILLED - DOUBLE PAY' : 'FUEL SECURED', `All 4 loads - bonus +${bonus} dollars`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'beacon-fuel-heist' });
      this.game.hud.toast('HEIST FAILED', why || 'Out of time');
    }
    this.clearRun();
    this.cooldown = COOLDOWN;
    this.setHud('');
  }

  private clearRun() {
    for (const g of this.guards) this.dynGroup.remove(g.object);
    this.guards.length = 0;
    this.fuels.visible = false;
    this.ring.setVisible(false);
    this.dynGroup.visible = false;
    this.inBeam = false;
  }

  private updateGuards(dt: number) {
    // Guards follow the light: walk toward the beam tip; when the beacon is
    // dead they loiter slowly around the farm instead.
    const tx = this.beamOn ? CX + Math.sin(this.beamAngle) * 20 : CX;
    const tz = this.beamOn ? CZ + Math.cos(this.beamAngle) * 20 : CZ;
    const speed = this.beamOn ? 2.6 : 1.1;
    const p = this.game.player.position;
    for (const g of this.guards) {
      const o = g.object;
      const dx = tx - o.position.x, dz = tz - o.position.z;
      const dist = Math.hypot(dx, dz);
      if (dist > 1.2) {
        o.position.x += (dx / dist) * speed * dt;
        o.position.z += (dz / dist) * speed * dt;
        o.rotation.y = Math.atan2(dx, dz);
        try { g.play('walk', 0); } catch { /* clip loading */ }
      }
      if (this.spotCd > 0) continue;
      if (Math.hypot(p.x - o.position.x, p.z - o.position.z) < SPOT_R) {
        this.spotCd = 3;
        this.timeLeft = Math.max(0, this.timeLeft - SPOT_COST);
        this.game.hud.toast('CAUGHT BY THE PATROL', `-${SPOT_COST} seconds`);
        try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
      }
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
    const cam = this.game.gfx.camera.position;
    const camFar = Math.hypot(cam.x - CX, cam.z - CZ) > NEAR;
    if (this.state === 'active') {
      this.timeLeft -= dt;
      if (this.timeLeft <= 0) { this.finish(false, 'Out of time - the patrol found the fuel'); return; }
      // beam sweeps always, so the idle site still reads as a beacon
      this.beamAngle += BEAM_SPEED * dt;
      this.beamCheckT -= dt;
      if (this.beamCheckT <= 0) { this.beamCheckT = 0.1; this.inBeam = this.inBeamNow(); }
      const [lx, lz] = LOADS[this.idx];
      const secs = Math.ceil(Math.max(0, this.timeLeft));
      const flag = this.beaconKilled ? ' - beacon killed: double pay' : this.beamOn ? ' - stay off the beam' : ' - beam off';
      this.setHud(`FUEL ${this.idx + 1}/4 - ${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')} left${flag}`);
      this.blip.x = lx; this.blip.z = lz;
      this.game.frameBlips.push(this.blip);
      if (camFar) return;
      this.group.visible = true;
      this.dynGroup.visible = true;
      this.beamHead.rotation.y = this.beamAngle;
      this.beamMesh.visible = this.beamOn;
      this.lampMat.emissiveIntensity = this.beamOn ? 1.6 + Math.sin(this.game.time * 6) * 0.5 : 0.05;
      this.updateGuards(dt);
      const inter = (this.game as any).interact;
      if (inter) {
        if (Math.hypot(p.x - lx, p.z - lz) < GRAB_R) {
          inter.offer({
            id: 'beacon-fuel-grab', x: lx, y: this.baseY + 1, z: lz, r: GRAB_R, priority: 8, hold: HOLD_S, vehicleOk: true,
            label: this.inBeam ? `Hold to grab load ${this.idx + 1}/4 - in the beam: +10 heat` : `Hold to grab load ${this.idx + 1}/4 - off the beam`,
            act: () => this.grabLoad(),
          });
        }
        if (Math.hypot(p.x - CX, p.z - CZ) < BEACON_R) {
          inter.offer({
            id: 'beacon-fuel-toggle', x: CX, y: this.baseY + 1, z: CZ, r: BEACON_R, priority: 9, vehicleOk: true,
            label: this.beamOn ? 'Kill the beacon - finish pays double' : 'Switch the beacon back on',
            act: () => this.toggleBeacon(),
          });
        }
      }
      return;
    }

    if (camFar) { this.group.visible = false; this.dynGroup.visible = false; this.setHud(''); return; }
    this.group.visible = true;
    this.dynGroup.visible = true; // idle beacon head stays visible on the show spot
    this.beamAngle += BEAM_SPEED * dt;
    this.beamHead.rotation.y = this.beamAngle;
    this.beamMesh.visible = true;
    this.lampMat.emissiveIntensity = 1.6 + Math.sin(this.game.time * 6) * 0.5;
    if (this.cooldown > 0 || !this.hoursOpen()) {
      this.setHud(this.hoursOpen() ? `BEACON HEIST - restocking (${Math.ceil(this.cooldown)}s)` : `BEACON HEISTS ${OPEN_H}:00-${CLOSE_H}:00 - the light sweeps the fuel farm`);
      const inter = (this.game as any).interact;
      if (inter && Math.hypot(p.x - CX, p.z - CZ) < START_R) {
        inter.offer({
          id: 'beacon-fuel-closed', x: CX, y: this.baseY + 1, z: CZ, r: START_R, priority: 3, vehicleOk: true,
          label: this.hoursOpen() ? 'Fuel farm is restocking' : `Beacon heists ${OPEN_H}:00-${CLOSE_H}:00`,
          act: () => this.game.hud.toast('BEACON DARK', `Heists run ${OPEN_H}:00-${CLOSE_H}:00`),
        });
      }
      if (!this.hoursOpen() && this.truck && !this.truck.destroyed && this.game.player.vehicle !== this.truck) {
        try { this.game.removeVehicle(this.truck); } catch { /* gone */ }
        this.truck = null;
      }
      return;
    }
    this.ensureTruck();
    this.setHud(`BEACON FUEL HEIST - steal 4 loads, finish pays ${PAY.heist} dollars`);
    const inter = (this.game as any).interact;
    if (inter && Math.hypot(p.x - CX, p.z - CZ) < START_R) {
      inter.offer({
        id: 'beacon-fuel-start', x: CX, y: this.baseY + 1, z: CZ, r: START_R, priority: 4, vehicleOk: true,
        label: `Start beacon heist - 4 loads, ${PAY.heist} dollars`,
        act: () => this.startHeist(),
      });
    }
  }

  dispose() {
    this.disposed = true;
    this.clearRun();
    if (this.truck && !this.truck.destroyed && this.game.player?.vehicle !== this.truck) {
      try { this.game.removeVehicle(this.truck); } catch { /* gone */ }
    }
    this.truck = null;
    this.game.gfx.scene.remove(this.group);
    this.game.gfx.scene.remove(this.dynGroup);
    for (const g of this.geos) g.dispose();
    this.lampMat.dispose();
    this.beamMat.dispose();
    this.ring.remove();
    this.fuels.dispose();
    this.hud?.remove();
    delete (this.game as any).beaconFuelHeist;
  }
}

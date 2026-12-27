/**
 * S912 - Prisoner Transfer Escape. At the Bayline Detention Block (-123, -205,
 * RoomPrison) during 12:00-20:00, hijack the 3-stop transfer run: a cage van
 * drives the z=-164 road, stops at three points, and holding the prompt for
 * 1.5 s at each stop frees a prisoner who sprints to the blipped hideout at
 * (-135, -258), 12 m south of the z=-246 street. Each prisoner who reaches the hideout pays PAY.petty; all
 * three pays PAY.score. After the first free a guard car hunts the van, and a
 * prisoner caught within 3 m of a guard is lost. 4-minute clock.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import type { Driver } from '../ai/Driver';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = -123, CZ = -205;
const ROAD_Z = -164;
const HIDE = { x: -135, z: -258 };
const STOPS: readonly (readonly [number, number])[] = [[-205, ROAD_Z], [-164, ROAD_Z], [-82, ROAD_Z]];
const RUN_S = 240;
const STOP_HOLD_S = 20;
const FREE_HOLD = 1.5;
const PRISONER_SPEED = 4.3;
const CATCH_R = 3;
const OPEN_H = 12, CLOSE_H = 20;
const NEAR = 300;

interface Prisoner { model: CharacterModel; state: 'run' | 'gone'; free: number }

export class PrisonerTransferEscape implements System {
  static anchor = { x: CX, z: CZ, r: 70 };
  private group = new THREE.Group();
  private doorRing: InstHandle;
  private hideRing: InstHandle;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private phase: 'idle' | 'running' = 'idle';
  private van: Vehicle | null = null;
  private vanDriver: Driver | null = null;
  private guard: Vehicle | null = null;
  private guardDriver: Driver | null = null;
  private stopIdx = 0;
  private stopT = 0;
  private timeLeft = 0;
  private guardSpawned = false;
  private prisoners: Prisoner[] = [];
  private freed = 0;
  private arrived = 0;
  private lost = 0;
  private cooldown = 0;
  private guardGoalT = 0;
  private blip: Blip = { x: HIDE.x, z: HIDE.z, color: '#39ff6a', size: 10 };
  private stopBlip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 8 };
  private disposed = false;

  constructor(private game: Game) {
    (game as any).prisonerTransferEscape = this;
    this.group.name = 'prisoner-transfer-escape';
    this.game.gfx.scene.add(this.group);
    this.buildDressing();
    this.doorRing = inst.add('ring', { x: CX, y: 0.06, z: CZ - 8, scale: 3, color: 0xffd23f, owner: this.group });
    this.hideRing = inst.add('ring', { x: HIDE.x, y: 0.06, z: HIDE.z, scale: 3.5, color: 0x39ff6a, owner: this.group });
    this.hideRing.setVisible(false);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#a8ffc4;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.endRun(false); });
  }

  debug() {
    return {
      active: this.phase === 'running', visible: this.group.visible,
      phase: this.phase, stop: this.stopIdx, freed: this.freed, arrived: this.arrived, lost: this.lost,
      van: !!this.van, guard: !!this.guard, timeLeft: Math.round(this.timeLeft),
      vanDist: this.van ? Math.round(Math.hypot(this.van.position.x - CX, this.van.position.z - CZ)) : -1,
    };
  }

  busy() { return this.phase === 'running'; }

  private prisonAnchor(): { x: number; z: number } {
    try {
      const p = this.game.feature<{ debug?: () => unknown }>('RoomPrison');
      if (p) return { x: CX, z: CZ };
    } catch { /* fall through */ }
    return { x: CX, z: CZ };
  }

  private buildDressing() {
    const parts: THREE.BufferGeometry[] = [];
    const mk = (w: number, h: number, d: number, x: number, y: number, z: number) => {
      const g = new THREE.BoxGeometry(w, h, d).toNonIndexed(); g.translate(x, y, z); parts.push(g);
    };
    mk(0.35, 3.4, 0.35, CX - 2, 1.7, CZ - 8);
    mk(0.35, 3.4, 0.35, CX + 2, 1.7, CZ - 8);
    mk(4.6, 0.5, 0.5, CX, 3.4, CZ - 8);
    mk(3.2, 1, 0.15, CX, 2.5, CZ - 8);
    mk(2.2, 1.2, 0.2, HIDE.x, 0.6, HIDE.z);
    mk(0.3, 2.2, 0.3, HIDE.x - 1, 1.1, HIDE.z);
    mk(0.3, 2.2, 0.3, HIDE.x + 1, 1.1, HIDE.z);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ color: 0x2b343d, roughness: 0.6, metalness: 0.5, emissive: 0x1a3a22, emissiveIntensity: 0.4 }));
    mesh.castShadow = false; mesh.receiveShadow = true; mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private adopt(v: Vehicle, goal: THREE.Vector3, cruise: number, civilian: boolean): Driver | null {
    try {
      const d = this.game.traffic.adopt(v, 0);
      d.civilian = civilian; d.cruise = cruise; d.obeySignals = civilian; d.hold = false; d.goal = goal;
      return d;
    } catch { return null; }
  }

  private startRun() {
    if (this.phase !== 'idle') return;
    const a = this.prisonAnchor();
    try {
      this.van = this.game.spawnVehicle('van', new THREE.Vector3(a.x - 8, 0.9, ROAD_Z), 0, 0x24344d);
      const cage = new THREE.Mesh(new THREE.BoxGeometry(1.9, 1.2, 4.2), mats.std({ color: 0x11161c, roughness: 0.5, metalness: 0.7 }));
      cage.position.set(0, 2.15, 0.2); cage.castShadow = false; this.van.mesh.add(cage);
      const stripe = new THREE.Mesh(new THREE.BoxGeometry(2.06, 0.35, 4.6), mats.std({ color: 0x39ff6a, roughness: 0.5, emissive: 0x228833, emissiveIntensity: 0.5 }));
      stripe.position.set(0, 1.2, 0.2); stripe.castShadow = false; this.van.mesh.add(stripe);
      this.vanDriver = this.adopt(this.van, new THREE.Vector3(STOPS[0][0], 0, STOPS[0][1]), 11, false);
      if (!this.vanDriver) throw new Error('no driver');
    } catch { this.cleanupVehicles(); return; }
    this.phase = 'running'; this.stopIdx = 0; this.stopT = 0; this.timeLeft = RUN_S;
    this.freed = 0; this.arrived = 0; this.lost = 0; this.guardSpawned = false;
    this.prisoners = [];
    this.game.hud.toast('TRANSFER HIJACKED', 'The van stops 3 times - hold to free each prisoner, get them to the green blip');
    this.game.bus.emit('mission', { kind: 'start', id: 'prisoner-transfer', text: 'Free 3 prisoners and get them to the hideout' });
    this.game.bus.emit('mission', { kind: 'objective', id: 'prisoner-transfer', text: 'Wait for the van to stop at the first drop' });
  }

  private spawnGuard() {
    if (this.guardSpawned || !this.van) return;
    this.guardSpawned = true;
    try {
      const vp = this.van.position;
      this.guard = this.game.spawnVehicle('police', new THREE.Vector3(vp.x - 40, 0.9, ROAD_Z + 2.2), Math.PI / 2);
      this.guardDriver = this.adopt(this.guard, new THREE.Vector3(vp.x, 0, vp.z), 20, false);
      if (this.guardDriver) { this.guardDriver.aggression = 0.6; this.guardDriver.obeySignals = false; }
    } catch { this.guard = null; }
    this.game.hud.toast('GUARD CAR ON THE WAY', 'A prisoner caught within 3 m of a guard is lost');
  }

  private freePrisoner() {
    if (this.phase !== 'running' || !this.van || this.van.destroyed || this.stopIdx >= STOPS.length) return;
    this.freed++;
    const vp = this.van.position;
    const female = this.freed % 2 === 0;
    const model = new CharacterModel(MODELS[female ? 'woman' : 'man']);
    model.applyLook(randomLook('worker', female, () => 0.15 + this.freed * 0.23));
    model.object.position.set(vp.x + (female ? 3 : -3), 0, vp.z + 3);
    model.object.rotation.y = Math.atan2(HIDE.x - vp.x, HIDE.z - vp.z);
    this.group.add(model.object);
    model.whenReady.then(() => model.play('sprint', 0)).catch(() => {});
    this.prisoners.push({ model, state: 'run', free: 6 });
    this.game.hud.toast(`PRISONER ${this.freed} FREED`, `${STOPS.length - this.freed} stop${STOPS.length - this.freed === 1 ? '' : 's'} left - he is running for the hideout`);
    try { this.game.wanted.addHeat(100); } catch { /* wanted not ready */ }
    this.game.bus.emit('crime', { kind: 'prisoner-transfer', heat: 40, position: vp.clone() });
    if (!this.guardSpawned) this.spawnGuard();
    this.advanceStop();
  }

  private advanceStop() {
    if (!this.vanDriver) return;
    this.stopIdx++;
    if (this.stopIdx >= STOPS.length) { this.vanDriver.hold = true; this.vanDriver.goal = null; return; }
    this.vanDriver.hold = false;
    this.vanDriver.goal = new THREE.Vector3(STOPS[this.stopIdx][0], 0, STOPS[this.stopIdx][1]);
    this.stopT = STOP_HOLD_S;
  }

  private catchPrisoner(pr: Prisoner, idx: number) {
    pr.state = 'gone';
    this.group.remove(pr.model.object);
    this.prisoners.splice(idx, 1);
    this.lost++;
    this.game.hud.toast('PRISONER CAUGHT', 'A guard grabbed him - that prisoner is gone');
  }

  private arrivePrisoner(pr: Prisoner, idx: number) {
    pr.state = 'gone';
    this.group.remove(pr.model.object);
    this.prisoners.splice(idx, 1);
    this.arrived++;
    this.game.bus.emit('cash', { amount: PAY.petty, reason: 'prisoner-hideout' });
    this.game.hud.toast('PRISONER SAFE', `+${PAY.petty} dollars - ${this.arrived}/3 at the hideout`);
  }

  private cleanupVehicles() {
    for (const [v, d] of [[this.van, this.vanDriver], [this.guard, this.guardDriver]] as const) {
      if (v && d) { try { this.game.traffic.release(v); } catch { /* gone */ } }
      if (v && !v.destroyed && this.game.player.vehicle !== v && this.game.vehicles.includes(v)) {
        try { this.game.removeVehicle(v); } catch { /* gone */ }
      }
    }
    for (const pr of this.prisoners) this.group.remove(pr.model.object);
    this.van = null; this.vanDriver = null; this.guard = null; this.guardDriver = null;
    this.prisoners = [];
  }

  private endRun(win: boolean) {
    if (this.phase === 'idle') return;
    const allHome = this.arrived === 3;
    if (win && allHome) {
      this.game.bus.emit('cash', { amount: PAY.score, reason: 'prisoner-transfer-score' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'prisoner-transfer', text: `All 3 home - +${PAY.score} dollars` });
      this.game.hud.toast('ALL THREE HOME', `Score bonus +${PAY.score} dollars - ditch the guard car`);
    } else if (win) {
      this.game.bus.emit('mission', { kind: 'pass', id: 'prisoner-transfer', text: `${this.arrived}/3 home` });
      this.game.hud.toast('RUN OVER', `${this.arrived} of 3 made it home - no score bonus`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'prisoner-transfer', text: 'The transfer run slipped away' });
      this.game.hud.toast('TRANSFER LOST', 'The run timed out or the van went down');
    }
    this.cleanupVehicles();
    this.phase = 'idle'; this.cooldown = 20; this.hideRing.setVisible(false);
    this.setHud('');
  }

  private updatePrisoners(dt: number, cam: THREE.Vector3) {
    const g = this.guard;
    for (let i = this.prisoners.length - 1; i >= 0; i--) {
      const pr = this.prisoners[i];
      const o = pr.model.object;
      const dx = HIDE.x - o.position.x, dz = HIDE.z - o.position.z;
      const d = Math.hypot(dx, dz);
      if (d < 3.5) { this.arrivePrisoner(pr, i); continue; }
      pr.free -= dt; // a head start: the guard drives right behind the van
      if (pr.free <= 0 && g && !g.destroyed && Math.hypot(o.position.x - g.position.x, o.position.z - g.position.z) < CATCH_R) { this.catchPrisoner(pr, i); continue; }
      o.position.x += (dx / d) * PRISONER_SPEED * dt;
      o.position.z += (dz / d) * PRISONER_SPEED * dt;
      o.rotation.y = Math.atan2(dx, dz);
      if (cam.distanceToSquared(o.position) < 14400) {
        pr.model.locomote(PRISONER_SPEED);
        pr.model.update(dt);
      }
    }
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const nearAnchor = Math.hypot(cam.x - CX, cam.z - CZ) < NEAR;
    if (this.phase === 'idle' && !nearAnchor) {
      this.group.visible = false; this.doorRing.setVisible(false); this.setHud(''); return;
    }
    this.group.visible = true;
    const hour = this.game.gfx.timeOfDay;
    const open = hour >= OPEN_H && hour < CLOSE_H;
    const p = this.game.player?.position;
    const interact = (this.game as any).interact;

    if (this.phase === 'idle') {
      if (this.cooldown > 0) this.cooldown -= dt;
      this.doorRing.setVisible(open && this.cooldown <= 0 && !!p && Math.hypot(p.x - CX, p.z - CZ) < 40);
      this.hideRing.setVisible(false);
      if (p && open && this.cooldown <= 0 && Math.hypot(p.x - CX, p.z - CZ) < 6 && !this.game.dead) {
        interact?.offer({
          id: 'prisoner-transfer-start', x: CX, y: 1, z: CZ, r: 6, priority: 7, vehicleOk: true,
          label: 'Hijack the prisoner transfer - 3 stops, 4 minutes',
          act: () => this.startRun(),
        });
      }
      this.setHud(!open ? `TRANSFER RUN 12:00-20:00 - now ${Math.floor(hour)}:00` : this.cooldown > 0 ? `Next transfer in ${Math.ceil(this.cooldown)}s` : 'TRANSFER RUN - hijack the van at the detention block');
      return;
    }

    // running
    this.timeLeft -= dt;
    this.hideRing.setVisible(true);
    this.hideRing.set(HIDE.x, 0.06, HIDE.z, 3.5 + Math.sin(this.game.time * 4) * 0.5);
    this.doorRing.setVisible(false);
    if (this.stopIdx >= STOPS.length) this.game.frameBlips.push(this.blip); // the hideout: they run there by themselves, the player goes to the van
    if (this.stopIdx < STOPS.length) {
      const s = STOPS[this.stopIdx];
      const at = this.vanDriver?.hold && this.van ? this.van.position : { x: s[0], z: s[1] }; // where it really came to a stand
      this.stopBlip.x = at.x; this.stopBlip.z = at.z;
      this.game.frameBlips.push(this.stopBlip);
    }
    const van = this.van;
    if (!van || van.destroyed || !this.game.vehicles.includes(van)) { this.endRun(false); return; }
    if (this.timeLeft <= 0) { this.endRun(false); return; }

    if (this.stopIdx < STOPS.length && this.vanDriver) {
      const s = STOPS[this.stopIdx];
      const d = Math.hypot(van.position.x - s[0], van.position.z - s[1]);
      if (d < 7 && !this.vanDriver.hold) {
        this.vanDriver.hold = true; this.stopT = STOP_HOLD_S;
        this.game.hud.toast(`STOP ${this.stopIdx + 1}/3`, 'Van is down - hold to free the prisoner');
        this.game.bus.emit('mission', { kind: 'objective', id: 'prisoner-transfer', text: `Free prisoner ${this.freed + 1} at this stop` });
      }
      if (this.vanDriver.hold) {
        this.stopT -= dt;
        if (p && Math.hypot(p.x - van.position.x, p.z - van.position.z) < 7 && !this.game.dead) {
          interact?.offer({
            id: 'prisoner-transfer-free', x: van.position.x, y: 1, z: van.position.z, r: 7, priority: 9, hold: FREE_HOLD, vehicleOk: true,
            label: `Free prisoner ${this.freed + 1} - hold 1.5s`,
            act: () => this.freePrisoner(),
          });
        }
        if (this.stopT <= 0) {
          this.lost++;
          this.game.hud.toast('VAN MOVED ON', 'That prisoner stayed in the cage');
          this.advanceStop();
        }
      }
    } else if (this.vanDriver && !this.vanDriver.hold) {
      this.vanDriver.hold = true; // park after the last stop
    }

    if (this.guard && this.guardDriver && !this.guard.destroyed) {
      this.guardGoalT -= dt;
      if (this.guardGoalT <= 0) {
        this.guardGoalT = 0.5;
        this.guardDriver.goal = new THREE.Vector3(van.position.x, 0, van.position.z);
      }
    }

    this.updatePrisoners(dt, cam);
    if (this.arrived === 3) { this.endRun(true); return; }
    if (this.freed + this.lost >= 3 && this.prisoners.length === 0) { this.endRun(this.arrived > 0); return; }

    const stopTxt = this.stopIdx < STOPS.length ? `Stop ${this.stopIdx + 1}/3 - ${Math.ceil(Math.max(0, this.stopT))}s hold` : 'Last stop done';
    this.setHud(`TRANSFER ${Math.ceil(this.timeLeft)}s - freed ${this.freed} - home ${this.arrived} - lost ${this.lost} - ${stopTxt}`);
  }

  dispose() {
    this.disposed = true;
    if (this.phase === 'running') this.cleanupVehicles();
    this.phase = 'idle';
    this.doorRing.remove();
    this.hideRing.remove();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh && m.geometry) m.geometry.dispose(); });
    this.hud?.remove();
    delete (this.game as any).prisonerTransferEscape;
  }
}

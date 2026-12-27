/**
 * S1227 Post Depot Locker Heist - the lockers all have one master key.
 * At the Bayline Post Depot (54, -134), 19:00-01:00, on foot: one hold offer
 * starts a 4-minute heist. Open 4 parcel lockers in order on the east locker
 * wall (RoomPostDepot: X(10.55), local v -4..4) - hold 1.5 s at each to pick
 * the lock, PAY.petty each (+25% while wanted). The belt runs every 25 s and
 * finishing a pick mid-run costs 10 s. A depot guard ped patrols the wall:
 * caught within 3 m costs 10 s and +50 heat. All 4 pays PAY.heist.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { props } from '../render/PropKit';
import { Getaway } from './Getaway';

const CX = 54, CZ = -134;
const NEAR = 260;
const DURATION = 240;
const HOLD_S = 1.5;
const PICK_R = 3.5;
const START_R = 6;
const BELT_CYCLE = 25;
const BELT_RUN = 6;
const BELT_COST = 10;
const SPOT_R = 3;
const SPOT_COST = 10;
const OPEN_H = 19, CLOSE_H = 1;
const COOLDOWN = 30;
// Locker wall from RoomPostDepot: boxes at X(10.55), Z(v) for v = -4..4.
const LOCKERS: readonly (readonly [number, number])[] = [
  [63.3, CZ - 4], [63.3, CZ - 0.8], [63.3, CZ + 2.4], [63.3, CZ + 4],
];
const GUARD_WP: readonly (readonly [number, number])[] = [
  [62.5, CZ - 5], [62.5, CZ + 5], [57, CZ + 5], [57, CZ - 5],
];
const BELT_Z = CZ - 2.5;

export class PostDepotLockerHeist implements System {
  static anchor = { x: CX, z: CZ, r: 110 };

  private group = new THREE.Group();
  private runGroup = new THREE.Group();
  private ring: InstHandle;
  private beam: InstHandle;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 10 };
  private lockerMeshes: THREE.Mesh[] = [];
  private lockerMats: THREE.MeshStandardMaterial[] = [];
  private lockerState: number[] = [-1, -1, -1, -1]; // 0 pending, 1 current, 2 done
  private beltMat: THREE.MeshStandardMaterial;
  private geos: THREE.BufferGeometry[] = [];
  private myMats: THREE.Material[] = [];
  private guard: CharacterModel | null = null;
  private guardWp = 0;
  private spotCd = 0;
  private beltT = BELT_CYCLE;
  private beltRun = 0;
  private state: 'idle' | 'active' = 'idle';
  private idx = 0;
  private timeLeft = 0;
  private cooldown = 0;
  private pollT = 0;
  private depotSeen = false;
  private disposed = false;
  private getaway: Getaway;

  constructor(private game: Game) {
    this.getaway = new Getaway(game, [[-11, -54, 'the pantry window'], [-93, -110, 'the laundry door'], [-175, -28, 'the corner kiosk']], 120, 'parcels');
    (game as any).postDepotLockerHeist = this;
    this.group.name = 'post-depot-locker-heist';
    this.beltMat = mats.unique({ color: 0x664d00, emissive: 0xffb000, emissiveIntensity: 0.15, roughness: 0.6 });
    this.myMats.push(this.beltMat);
    this.runGroup.name = 'post-depot-locker-run';
    this.runGroup.visible = false;
    this.group.add(this.runGroup);
    this.buildKit();
    this.buildLockers();
    game.gfx.scene.add(this.group);
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 2.4, color: 0xffd23f, owner: this.group, visible: false });
    this.beam = inst.add('beam', { x: CX, y: 0, z: CZ, sx: 1.4, sy: 14, sz: 1.4, color: 0xffd23f, owner: this.group, visible: false });
    if (game.hud?.region) {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      game.hud.region('bc').appendChild(this.hud);
    }
    game.bus.on('playerDied', () => { if (!this.disposed && this.state === 'active' && !this.getaway.on) this.finish(false, 'Run over'); });
  }

  busy(): boolean { return this.state === 'active' || this.getaway.on; }

  debug() {
    return {
      active: this.state === 'active',
      visible: this.group.visible,
      state: this.state,
      locker: this.state === 'active' ? this.idx : -1,
      timeLeft: this.state === 'active' ? Math.ceil(this.timeLeft) : 0,
      beltRunning: this.beltRun > 0,
      hoursOpen: this.hoursOpen(),
      depotSeen: this.depotSeen,
      guard: !!this.guard,
    };
  }

  private hoursOpen() {
    const h = this.game.gfx.timeOfDay;
    return h >= OPEN_H || h < CLOSE_H;
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private buildKit() {
    props.add(this.group, 'sign', { x: 64.6, z: CZ, rotY: -Math.PI / 2, text: 'POST\nDEPOT', color: 0x2f4f78 });
    // Idle: that one sign where the locker wall stands. Run only: belt
    // warning posts, belt-run strip and the lockers themselves.
    const parts: THREE.BufferGeometry[] = [];
    const box = (w: number, h: number, d: number, x: number, y: number, z: number) => {
      const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
      g.translate(x, y, z);
      parts.push(g);
    };
    box(0.25, 3.4, 0.25, 63.9, 1.7, CZ - 5.4);
    box(0.25, 3.4, 0.25, 63.9, 1.7, CZ + 5.4);
    box(0.25, 0.5, 11.4, 63.9, 3.4, CZ);
    box(1.4, 0.7, 0.12, 63.9, 3.05, CZ);
    const merged = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (merged) {
      this.geos.push(merged);
      const mesh = new THREE.Mesh(merged, mats.std({ color: 0x2456a8, roughness: 0.7, metalness: 0.2 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      mesh.userData.noBatch = true;
      this.runGroup.add(mesh); // 11 m of blue frame: with the lockers, not for idle
    }
    const runParts: THREE.BufferGeometry[] = [];
    const rbox = (w: number, h: number, d: number, x: number, y: number, z: number) => {
      const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
      g.translate(x, y, z);
      runParts.push(g);
    };
    rbox(0.3, 1.1, 0.3, 61.6, 0.55, BELT_Z + 1.4);
    rbox(0.3, 1.1, 0.3, 61.6, 0.55, BELT_Z - 1.4);
    rbox(0.3, 0.18, 3.1, 61.6, 1.15, BELT_Z);
    const runMerged = mergeGeometries(runParts, false);
    runParts.forEach((g) => g.dispose());
    if (runMerged) {
      this.geos.push(runMerged);
      const mesh = new THREE.Mesh(runMerged, mats.std({ color: 0x2456a8, roughness: 0.7, metalness: 0.2 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      mesh.userData.noBatch = true;
      this.runGroup.add(mesh);
    }
    const stripGeo = new THREE.BoxGeometry(19.6, 0.08, 0.12);
    this.geos.push(stripGeo);
    const strip = new THREE.Mesh(stripGeo, this.beltMat);
    strip.position.set(CX, 1.28, BELT_Z + 0.62);
    strip.castShadow = false;
    strip.userData.noBatch = true;
    this.runGroup.add(strip);
  }

  private buildLockers() {
    LOCKERS.forEach(([x, z]) => {
      const geo = new THREE.BoxGeometry(0.35, 1.05, 1.4);
      this.geos.push(geo);
      const m = mats.unique({ color: 0x5a646c, roughness: 0.55, metalness: 0.4, emissive: 0x000000, emissiveIntensity: 0 });
      this.myMats.push(m);
      const mesh = new THREE.Mesh(geo, m);
      mesh.position.set(x + 1.0, 0.55, z);
      mesh.castShadow = false;
      mesh.userData.noBatch = true;
      this.runGroup.add(mesh);
      this.lockerMeshes.push(mesh);
      this.lockerMats.push(m);
    });
    this.refreshLockerStates();
  }

  private refreshLockerStates() {
    for (let i = 0; i < LOCKERS.length; i++) {
      const s = this.state === 'active' ? (i < this.idx ? 2 : i === this.idx ? 1 : 0) : 0;
      if (s === this.lockerState[i]) continue;
      this.lockerState[i] = s;
      const m = this.lockerMats[i];
      if (s === 2) { m.color.setHex(0x2f8a4a); m.emissive.setHex(0x0a4020); m.emissiveIntensity = 0.6; }
      else if (s === 1) { m.color.setHex(0xd8a020); m.emissive.setHex(0xffb000); m.emissiveIntensity = 1.2; }
      else { m.color.setHex(0x5a646c); m.emissive.setHex(0x000000); m.emissiveIntensity = 0; }
    }
  }

  private startHeist() {
    if (this.state === 'active' || this.cooldown > 0 || !this.hoursOpen()) return;
    this.state = 'active';
    this.idx = 0;
    this.timeLeft = DURATION;
    this.beltT = BELT_CYCLE;
    this.beltRun = 0;
    this.spotCd = 0;
    this.group.visible = true;
    this.refreshLockerStates();
    this.markLocker();
    this.spawnGuard();
    this.game.bus.emit('crime', { kind: 'post-depot-locker-heist', heat: 40, position: this.game.player.position.clone() });
    this.game.wanted.addHeat(20);
    this.game.bus.emit('mission', { kind: 'start', id: 'post-depot-locker-heist', text: 'Pick 4 parcel lockers before the belt catches you, then get away' });
    this.game.hud.toast('MASTER KEY STOLEN', 'Pick 4 lockers in 4 minutes - watch the belt and the guard');
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
  }

  private markLocker() {
    const [x, z] = LOCKERS[this.idx];
    this.ring.set(x, 0.06, z, 2.4);
    this.ring.setVisible(true);
    this.beam.set(x, 0, z, 1.4);
    this.beam.setVisible(true);
    this.blip.x = x; this.blip.z = z;
  }

  private spawnGuard() {
    if (this.guard) return;
    try {
      const m = new CharacterModel(MODELS.man);
      m.applyLook(randomLook('worker', false, () => 0.73));
      m.object.position.set(GUARD_WP[0][0], 0, GUARD_WP[0][1]);
      m.object.visible = true;
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.runGroup.add(m.object);
      this.guard = m;
      this.guardWp = 0;
    } catch { this.guard = null; }
  }

  private pickLocker() {
    if (this.state !== 'active') return;
    const wanted = this.game.wanted.level > 0;
    const pay = wanted ? Math.round(PAY.petty * 1.25) : PAY.petty;
    this.game.bus.emit('cash', { amount: pay, reason: 'post depot locker pick' });
    this.game.bus.emit('crime', { kind: 'post-depot-locker-heist', heat: 10, position: this.game.player.position.clone() });
    this.game.wanted.addHeat(10);
    this.idx++;
    if (this.beltRun > 0) {
      this.timeLeft = Math.max(0, this.timeLeft - BELT_COST);
      this.game.hud.toast(`LOCKER ${this.idx}/4 OPEN`, `Belt running - -${BELT_COST} s, +${pay} dollars`);
    } else {
      this.game.hud.toast(`LOCKER ${this.idx}/4 OPEN`, wanted ? `Wanted bonus - +${pay} dollars` : `+${pay} dollars`);
    }
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/success_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    if (this.idx >= LOCKERS.length) {
      if (!this.getaway.on) {
        this.ring.setVisible(false);
        this.beam.setVisible(false);
        this.setHud('');
        this.getaway.start(() => this.finish(true), () => this.finish(false));
      }
    } else { this.refreshLockerStates(); this.markLocker(); }
  }

  private finish(ok: boolean, why = '') {
    if (this.state !== 'active') return;
    this.getaway.stop();
    this.state = 'idle';
    if (this.guard) { this.runGroup.remove(this.guard.object); this.guard = null; }
    this.runGroup.visible = false;
    this.ring.setVisible(false);
    this.beam.setVisible(false);
    this.refreshLockerStates();
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.heist, reason: 'post depot locker heist complete' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'post-depot-locker-heist' });
      this.game.hud.toast('LOCKERS CLEARED', `All 4 open - bonus +${PAY.heist} dollars`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'post-depot-locker-heist' });
      this.game.hud.toast('HEIST FAILED', why || 'Out of time');
    }
    this.cooldown = COOLDOWN;
    this.setHud('');
  }

  private updateGuard(dt: number) {
    const g = this.guard;
    if (!g) return;
    const [tx, tz] = GUARD_WP[this.guardWp];
    const o = g.object;
    const dx = tx - o.position.x, dz = tz - o.position.z;
    const dist = Math.hypot(dx, dz);
    if (dist < 1.2) { this.guardWp = (this.guardWp + 1) % GUARD_WP.length; }
    else {
      o.position.x += (dx / dist) * 1.6 * dt;
      o.position.z += (dz / dist) * 1.6 * dt;
      o.rotation.y = Math.atan2(dx, dz);
      try { g.play('walk', 0); } catch { /* clip loading */ }
    }
    if (this.spotCd > 0) return;
    const p = this.game.player.position;
    if (Math.hypot(p.x - o.position.x, p.z - o.position.z) < SPOT_R) {
      this.spotCd = 3;
      this.timeLeft = Math.max(0, this.timeLeft - SPOT_COST);
      this.game.wanted.addHeat(50);
      this.game.hud.toast('GUARD SPOTTED YOU', `-${SPOT_COST} seconds, +50 heat - move!`);
      try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    }
  }

  update(dt: number) {
    if (this.getaway.tick(dt)) return;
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
      this.depotSeen = !!(this.game as any).postDepot || !!this.game.feature?.('RoomPostDepot');
    }
    const cam = this.game.gfx.camera.position;
    const camFar = Math.hypot(cam.x - CX, cam.z - CZ) > NEAR;
    this.group.visible = !camFar;
    this.runGroup.visible = this.state === 'active';

    if (this.state === 'active') {
      this.timeLeft -= dt;
      if (this.timeLeft <= 0) { this.finish(false, 'Out of time - belt took the parcels'); return; }
      this.beltT -= dt;
      if (this.beltT <= 0) { this.beltT = BELT_CYCLE; this.beltRun = BELT_RUN; }
      if (this.beltRun > 0) this.beltRun -= dt;
      this.beltMat.emissiveIntensity = this.beltRun > 0 ? 1.4 + Math.sin(this.game.time * 14) * 0.8 : 0.15;
      const [lx, lz] = LOCKERS[this.idx];
      const wanted = this.game.wanted.level > 0;
      const secs = Math.ceil(this.timeLeft);
      this.setHud(`LOCKER ${this.idx + 1}/4 - ${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')} left${this.beltRun > 0 ? ' - BELT RUNNING' : ` - belt in ${Math.ceil(this.beltT)}s`}${wanted ? ' - wanted +25%' : ''}`);
      this.blip.x = lx; this.blip.z = lz;
      this.game.frameBlips.push(this.blip);
      if (!camFar) {
        this.updateGuard(dt);
        if (!this.game.player.vehicle && Math.hypot(p.x - lx, p.z - lz) < PICK_R) {
          (this.game as any).interact?.offer({
            id: 'post-depot-locker-pick', x: lx, y: 1, z: lz, r: PICK_R, priority: 8, hold: HOLD_S,
            label: `Hold to pick locker ${this.idx + 1}/4 - ${wanted ? Math.round(PAY.petty * 1.25) : PAY.petty} dollars${this.beltRun > 0 ? ' (belt running: -10 s)' : ''}`,
            act: () => this.pickLocker(),
          });
        }
      }
      return;
    }

    if (camFar) { this.setHud(''); return; }
    const open = this.hoursOpen();
    if (this.cooldown > 0 || !open) {
      this.setHud(this.cooldown > 0 ? `LOCKER HEISTS - restocking (${Math.ceil(this.cooldown)}s)` : `POST DEPOT LOCKERS - heists ${OPEN_H}:00-${CLOSE_H}:00`);
      if (!this.game.player.vehicle && Math.hypot(p.x - CX, p.z - CZ) < START_R) {
        (this.game as any).interact?.offer({
          id: 'post-depot-locker-closed', x: CX, y: 1, z: CZ, r: START_R, priority: 3,
          label: open ? 'Locker heists are restocking' : `Locker heists run ${OPEN_H}:00-${CLOSE_H}:00`,
          act: () => this.game.hud.toast('DEPOT LOCKERS', open ? 'Restocking - come back in a moment' : `Heists run ${OPEN_H}:00-${CLOSE_H}:00`),
        });
      }
      return;
    }
    this.setHud(`POST DEPOT LOCKERS - 4 lockers, each ${PAY.petty} dollars, finish ${PAY.heist} dollars`);
    if (!this.game.player.vehicle && Math.hypot(p.x - CX, p.z - CZ) < START_R) {
      (this.game as any).interact?.offer({
        id: 'post-depot-locker-start', x: CX, y: 1, z: CZ, r: START_R, priority: 5, hold: 1,
        label: `Start locker heist - 4 lockers, ${PAY.heist} dollars, then get away`,
        act: () => this.startHeist(),
      });
    }
  }

  dispose() {
    this.getaway.dispose();
    this.disposed = true;
    if (this.guard) { this.runGroup.remove(this.guard.object); this.guard = null; }
    this.game.gfx.scene.remove(this.group);
    for (const g of this.geos) g.dispose();
    for (const m of this.myMats) m.dispose();
    this.ring.remove();
    this.beam.remove();
    this.hud?.remove();
    delete (this.game as any).postDepotLockerHeist;
  }
}

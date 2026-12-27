/**
 * S984 Tower Service Elevator Heist - ride the shaft, loot every floor.
 * At (380, -36) in the park, 20:00-02:00, an on-foot interact.offer starts a 4-minute
 * (was street centre (287, 82); the shaft and floors now sit in the park)
 * ride: 4 blipped service-store floors in order, hold to work 1.5 s at each
 * to loot (PAY.petty each), finishing pays PAY.big. The shaft cable shudders
 * every 30 s - a store looted mid-shudder costs 10 s - and a porter ped
 * rides one floor behind, chasing if close; caught within 3 m costs 10 s.
 * RoomTowerAtrium is polled with ?. only; the shaft is built merged here as
 * the fallback, grounded from game.city.heightAt. One merged shaft, one cage,
 * one ped, one blip.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { Getaway } from './Getaway';

const CX = 380, CZ = -36;
const NEAR = 400;
const DURATION = 240;
const HOLD_S = 1.5;
const WORK_R = 5;
const START_R = 7;
const CATCH_R = 3;
const PENALTY = 10;
const OPEN_H = 20, CLOSE_H = 2;
const COOLDOWN = 30;
const SHUDDER_EVERY = 30;
const SHUDDER_LEN = 3;
const CHASE_R = 14;
const CHASE_SPEED = 2.4;
const IDLE_SPEED = 1.2;

interface Floor { x: number; z: number; h: number }
const FLOORS: readonly Floor[] = [
  { x: 396, z: -28, h: 3.5 },
  { x: 364, z: -44, h: 7 },
  { x: 396, z: -46, h: 10.5 },
  { x: 364, z: -26, h: 14 },
];

export class ServiceElevatorHeist implements System {
  static anchor = { x: CX, z: CZ, r: 80 };

  private group = new THREE.Group();
  private dynGroup = new THREE.Group();
  private ring: InstHandle;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ffcf4a', size: 10 };
  private geos: THREE.BufferGeometry[] = [];
  private crateMeshes: THREE.Mesh[] = [];
  private crateMats: THREE.MeshStandardMaterial[] = [];
  private cage: THREE.Mesh | null = null;
  private cageMat: THREE.MeshStandardMaterial | null = null;
  private cableMat: THREE.MeshStandardMaterial | null = null;
  private porter: CharacterModel | null = null;
  private porterTarget = new THREE.Vector3(CX, 0, CZ);
  private groundY = 0;
  private state: 'idle' | 'active' = 'idle';
  private idx = 0;
  private timeLeft = 0;
  private cooldown = 0;
  private catchCd = 0;
  private shudderT = 0;
  private shudderLeft = 0;
  private pollT = 0;
  private atriumSeen = false;
  private pulseT = 0;
  private disposed = false;
  private getaway: Getaway;

  constructor(private game: Game) {
    this.getaway = new Getaway(game, [[464, -11, 'the coal hatch'], [464, 71, 'the laundry door'], [464, 153, 'the ice cellar']], 120, 'lift goods');
    (game as any).serviceElevatorHeist = this;
    this.group.name = 'service-elevator-heist';
    this.dynGroup.name = 'service-elevator-heist-dyn';
    this.dynGroup.visible = false;
    try { const y = game.city.heightAt(CX, CZ); if (Number.isFinite(y)) this.groundY = y; } catch { /* flat fallback */ }
    this.buildShaft();
    this.buildCrates();
    game.gfx.scene.add(this.group);
    game.gfx.scene.add(this.dynGroup);
    this.ring = inst.add('ring', { x: CX, y: this.groundY + 0.06, z: CZ, scale: 4, color: 0xffcf4a, owner: this.dynGroup, visible: false });
    if (game.hud?.region) {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      game.hud.region('bc').appendChild(this.hud);
    }
  }

  busy(): boolean { return this.state === 'active' || this.getaway.on; }

  debug() {
    return {
      active: this.state === 'active',
      visible: this.group.visible || this.dynGroup.visible,
      state: this.state,
      looted: this.idx,
      timeLeft: this.state === 'active' ? Math.ceil(this.timeLeft) : 0,
      hoursOpen: this.hoursOpen(),
      atriumSeen: this.atriumSeen,
      shudder: this.shudderLeft > 0,
      porterActive: !!this.porter,
    };
  }

  private hoursOpen() {
    const h = this.game.gfx.timeOfDay;
    return h >= OPEN_H || h < CLOSE_H;
  }

  private buildShaft() {
    const gy = this.groundY;
    const parts: THREE.BufferGeometry[] = [];
    const box = (w: number, h: number, d: number, x: number, y: number, z: number, yaw = 0) => {
      const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
      if (yaw) g.rotateY(yaw);
      g.translate(x, y, z);
      parts.push(g);
    };
    const cyl = (r1: number, r2: number, h: number, x: number, y: number, z: number, seg = 10) => {
      const g = new THREE.CylinderGeometry(r1, r2, h, seg).toNonIndexed();
      g.translate(x, y, z);
      parts.push(g);
    };
    const H = 18;
    box(11, 0.6, 11, CX, gy + 0.3, CZ); // base pad
    for (const [dx, dz] of [[-4.6, -4.6], [4.6, -4.6], [-4.6, 4.6], [4.6, 4.6]] as const) {
      box(0.7, H, 0.7, CX + dx, gy + H / 2, CZ + dz); // corner guides
      box(0.5, 1.2, 0.5, CX + dx, gy + H + 0.6, CZ + dz);
    }
    for (let i = 0; i <= 5; i++) { // floor rails / landing slabs
      const y = gy + i * 3.4;
      box(10.6, 0.35, 10.6, CX, y, CZ);
    }
    box(11.6, 1.0, 11.6, CX, gy + H + 0.5, CZ); // roof cap
    cyl(0.22, 0.22, H + 2, CX - 2.2, gy + (H + 2) / 2, CZ - 2.2); // cables
    cyl(0.22, 0.22, H + 2, CX + 2.2, gy + (H + 2) / 2, CZ - 2.2);
    cyl(0.22, 0.22, H + 2, CX - 2.2, gy + (H + 2) / 2, CZ + 2.2);
    cyl(0.22, 0.22, H + 2, CX + 2.2, gy + (H + 2) / 2, CZ + 2.2);
    for (const f of FLOORS) { // service-store doors on each landing
      box(3, 2.4, 0.5, f.x, gy + 1.2, f.z - 1.6);
      box(3.4, 0.4, 3.4, f.x, gy + 0.2, f.z);
      box(0.35, 1.6, 0.35, f.x - 1.6, gy + 0.8, f.z + 1.2);
      box(0.35, 1.6, 0.35, f.x + 1.6, gy + 0.8, f.z + 1.2);
    }
    box(3.4, 2.8, 0.5, CX, gy + 1.4, CZ + 5.4); // ground entry door
    const merged = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!merged) return;
    this.geos.push(merged);
    const mesh = new THREE.Mesh(merged, mats.std({ color: 0x8b95a1, roughness: 0.65, metalness: 0.45 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
    // moving cage: own unique material, moved by matrix only
    const cageGeo = new THREE.BoxGeometry(2.6, 2.8, 2.6);
    this.geos.push(cageGeo);
    this.cageMat = mats.unique({ color: 0xd8a52a, roughness: 0.4, metalness: 0.6, emissive: 0x553d00, emissiveIntensity: 0.6 });
    this.cage = new THREE.Mesh(cageGeo, this.cageMat);
    this.cage.position.set(CX, gy + 1.4, CZ);
    this.cage.castShadow = false;
    this.dynGroup.add(this.cage);
    this.cableMat = this.cageMat;
  }

  private buildCrates() {
    for (const f of FLOORS) {
      const geo = new THREE.BoxGeometry(1.6, 1.2, 1.6);
      this.geos.push(geo);
      const m = mats.unique({ color: 0xffb830, emissive: 0xff8800, emissiveIntensity: 1.4, roughness: 0.5 });
      this.crateMats.push(m);
      const mesh = new THREE.Mesh(geo, m);
      mesh.position.set(f.x, this.groundY + 0.6, f.z);
      mesh.castShadow = false;
      this.dynGroup.add(mesh);
      this.crateMeshes.push(mesh);
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private startHeist() {
    if (this.state === 'active' || this.cooldown > 0) return;
    if (!this.hoursOpen()) { this.game.hud.toast('SHAFT IS DARK', `Heists run ${OPEN_H}:00-${CLOSE_H}:00`); return; }
    this.state = 'active';
    this.idx = 0;
    this.timeLeft = DURATION;
    this.catchCd = 0;
    this.shudderT = 0;
    this.shudderLeft = 0;
    this.dynGroup.visible = true;
    this.crateMeshes.forEach((m) => { m.visible = true; });
    this.crateMats.forEach((m) => { m.emissiveIntensity = 1.4; });
    if (this.cage) this.cage.position.set(CX, this.groundY + 1.4, CZ);
    this.spawnPorter();
    this.markFloor();
    this.game.bus.emit('crime', { kind: 'service-elevator-heist', heat: 60, position: this.game.player.position.clone() });
    this.game.wanted.addHeat(40);
    this.game.bus.emit('mission', { kind: 'start', id: 'service-elevator-heist', text: 'Ride the service shaft and loot 4 floors, then get away' });
    this.game.hud.toast('ELEVATOR HEIST', 'Loot 4 floors in 4 minutes, then get away - dodge the porter');
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
  }

  private spawnPorter() {
    if (this.porter) return;
    try {
      const m = new CharacterModel(MODELS.man);
      m.applyLook(randomLook('worker', false, () => 0.41));
      m.object.position.set(CX + 5, this.groundY, CZ);
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.dynGroup.add(m.object);
      this.porter = m;
    } catch { this.porter = null; }
  }

  private markFloor() {
    const f = FLOORS[this.idx];
    this.ring.set(f.x, this.groundY + 0.06, f.z, 4);
    this.ring.setVisible(true);
    this.blip.x = f.x; this.blip.z = f.z;
  }

  private lootStore() {
    if (this.state !== 'active') return;
    const f = FLOORS[this.idx];
    const wanted = this.game.wanted.level > 0;
    const pay = wanted ? Math.round(PAY.petty * 1.25) : PAY.petty;
    this.crateMeshes[this.idx].visible = false;
    this.crateMats[this.idx].emissiveIntensity = 0;
    this.idx++;
    let msg = wanted ? `Wanted bonus - +${pay} dollars` : `+${pay} dollars`;
    if (this.shudderLeft > 0) {
      this.timeLeft = Math.max(0, this.timeLeft - PENALTY);
      msg += ` - shudder penalty -${PENALTY}s`;
    }
    this.game.bus.emit('cash', { amount: pay, reason: 'service store loot' });
    this.game.bus.emit('crime', { kind: 'service-elevator-heist', heat: 15, position: this.game.player.position.clone() });
    this.game.wanted.addHeat(10);
    this.game.hud.toast(`FLOOR ${this.idx}/4 LOOTED`, msg);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/success_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    if (this.idx >= FLOORS.length) {
      if (!this.getaway.on) {
        this.ring.setVisible(false); this.dynGroup.visible = false; this.setHud('');
        this.getaway.start(() => this.finish(true), () => this.finish(false, 'The getaway failed'));
      }
    } else { this.markFloor(); this.porterTarget.set(FLOORS[this.idx - 1].x, this.groundY, FLOORS[this.idx - 1].z); }
  }

  private finish(ok: boolean, why = '') {
    if (this.state !== 'active') return;
    this.getaway.stop();
    this.state = 'idle';
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.big, reason: 'service elevator heist complete' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'service-elevator-heist' });
      this.game.hud.toast('SHAFT CLEARED', `All 4 floors - bonus +${PAY.big} dollars`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'service-elevator-heist' });
      this.game.hud.toast('HEIST FAILED', why || 'Out of time');
    }
    this.clearRun();
    this.cooldown = COOLDOWN;
    this.setHud('');
  }

  private clearRun() {
    if (this.porter) { this.dynGroup.remove(this.porter.object); this.porter = null; }
    this.dynGroup.visible = false;
    this.ring.setVisible(false);
  }

  private updatePorter(dt: number) {
    const g = this.porter;
    if (!g) return;
    const o = g.object;
    const p = this.game.player.position;
    const chasing = Math.hypot(p.x - o.position.x, p.z - o.position.z) < CHASE_R;
    let tx = this.porterTarget.x, tz = this.porterTarget.z;
    if (chasing) { tx = p.x; tz = p.z; }
    const dx = tx - o.position.x, dz = tz - o.position.z;
    const dist = Math.hypot(dx, dz);
    const speed = chasing ? CHASE_SPEED : IDLE_SPEED;
    if (dist > 0.6) {
      o.position.x += (dx / dist) * speed * dt;
      o.position.z += (dz / dist) * speed * dt;
      o.rotation.y = Math.atan2(dx, dz);
      try { g.play('walk', 0); } catch { /* clip loading */ }
    } else {
      try { g.play('idle', 0); } catch { /* clip loading */ }
    }
    if (this.catchCd > 0) return;
    if (Math.hypot(p.x - o.position.x, p.z - o.position.z) < CATCH_R) {
      this.catchCd = 3;
      this.timeLeft = Math.max(0, this.timeLeft - PENALTY);
      this.game.wanted.addHeat(25);
      this.game.hud.toast('CAUGHT BY THE PORTER', `-${PENALTY} seconds`);
      try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    }
  }

  update(dt: number) {
    if (this.getaway.tick(dt)) return;
    if (this.disposed) return;
    if (this.cooldown > 0) this.cooldown -= dt;
    if (this.catchCd > 0) this.catchCd -= dt;
    const p = this.game.player?.position;
    if (!p || this.game.dead) {
      if (this.state === 'active') this.finish(false, 'Run over');
      this.setHud('');
      return;
    }
    this.pollT -= dt;
    if (this.pollT <= 0) {
      this.pollT = 0.25;
      try { this.atriumSeen = !!this.game.feature('RoomTowerAtrium'); } catch { this.atriumSeen = false; }
    }
    const cam = this.game.gfx.camera.position;
    const camFar = Math.hypot(cam.x - CX, cam.z - CZ) > NEAR;

    if (this.state === 'active') {
      this.timeLeft -= dt;
      if (this.timeLeft <= 0) { this.finish(false, 'Out of time - the shaft stopped'); return; }
      // shudder every 30 s for 3 s
      this.shudderT += dt;
      if (this.shudderLeft > 0) this.shudderLeft -= dt;
      else if (this.shudderT >= SHUDDER_EVERY) { this.shudderT = 0; this.shudderLeft = SHUDDER_LEN; this.game.hud.toast('CABLE SHUDDER', 'Looting now costs 10 seconds'); }
      const f = FLOORS[this.idx];
      const wanted = this.game.wanted.level > 0;
      const mins = Math.floor(Math.max(0, this.timeLeft) / 60);
      const secs = String(Math.floor(Math.max(0, this.timeLeft) % 60)).padStart(2, '0');
      this.setHud(`FLOOR ${this.idx + 1}/4 - ${mins}:${secs} left${wanted ? ' - wanted +25%' : ''}${this.shudderLeft > 0 ? ' - CABLE SHUDDERING' : ''} - ${Math.round(Math.hypot(p.x - f.x, p.z - f.z))}m - finish pays ${PAY.big} dollars`);
      this.blip.x = f.x; this.blip.z = f.z;
      this.game.frameBlips.push(this.blip);
      if (camFar) return;
      this.group.visible = true;
      this.dynGroup.visible = true;
      this.pulseT += dt;
      const pulse = 1.2 + Math.sin(this.pulseT * 4) * 0.5;
      for (let i = this.idx; i < this.crateMats.length; i++) this.crateMats[i].emissiveIntensity = pulse;
      if (this.cage) {
        const targetY = this.groundY + 1.4 + FLOORS[Math.min(this.idx, FLOORS.length - 1)].h;
        const sh = this.shudderLeft > 0 ? Math.sin(this.pulseT * 28) * 0.18 : 0;
        this.cage.position.x = CX + sh;
        this.cage.position.y += (targetY - this.cage.position.y) * Math.min(1, dt * 1.5);
        this.cage.position.z = CZ - sh;
        if (this.cageMat) this.cageMat.emissiveIntensity = this.shudderLeft > 0 ? 1.6 : 0.6;
      }
      this.updatePorter(dt);
      const inter = (this.game as any).interact;
      if (inter && !this.game.player.vehicle && Math.hypot(p.x - f.x, p.z - f.z) < WORK_R) {
        inter.offer({
          id: 'service-elevator-loot', x: f.x, y: this.groundY + 1, z: f.z, r: WORK_R, priority: 8, hold: HOLD_S,
          label: `Hold to loot floor ${this.idx + 1}/4 store - ${wanted ? Math.round(PAY.petty * 1.25) : PAY.petty} dollars${this.shudderLeft > 0 ? ' (shuddering!)' : ''}`,
          act: () => this.lootStore(),
        });
      }
      return;
    }

    if (camFar) { this.group.visible = false; this.dynGroup.visible = false; this.setHud(''); return; }
    this.group.visible = true;
    this.dynGroup.visible = false;
    if (this.cooldown > 0 || !this.hoursOpen()) {
      this.setHud(this.hoursOpen() ? `ELEVATOR HEIST - cooling down (${Math.ceil(this.cooldown)}s)` : `SERVICE ELEVATOR HEISTS ${OPEN_H}:00-${CLOSE_H}:00 - the shaft climbs, stores wait`);
      const inter = (this.game as any).interact;
      if (inter && !this.game.player.vehicle && Math.hypot(p.x - CX, p.z - CZ) < START_R) {
        inter.offer({
          id: 'service-elevator-closed', x: CX, y: this.groundY + 1, z: CZ, r: START_R, priority: 3,
          label: this.hoursOpen() ? 'Heist is cooling down' : `Elevator heists ${OPEN_H}:00-${CLOSE_H}:00`,
          act: () => this.game.hud.toast('SHAFT IS DARK', `Heists run ${OPEN_H}:00-${CLOSE_H}:00`),
        });
      }
      return;
    }
    this.setHud(`ELEVATOR HEIST - loot 4 floors, finish pays ${PAY.big} dollars - watch the porter`);
    const inter = (this.game as any).interact;
    if (inter && !this.game.player.vehicle && Math.hypot(p.x - CX, p.z - CZ) < START_R) {
      inter.offer({
        id: 'service-elevator-start', x: CX, y: this.groundY + 1, z: CZ, r: START_R, priority: 4,
        label: `Start elevator heist - 4 floors, then get away, finish pays ${PAY.big} dollars`,
        act: () => this.startHeist(),
      });
    }
  }

  dispose() {
    this.disposed = true;
    this.getaway.dispose();
    this.clearRun();
    this.game.gfx.scene.remove(this.group);
    this.game.gfx.scene.remove(this.dynGroup);
    for (const g of this.geos) g.dispose();
    for (const m of this.crateMats) m.dispose();
    if (this.cageMat) this.cageMat.dispose();
    this.ring.remove();
    this.hud?.remove();
    delete (this.game as any).serviceElevatorHeist;
  }
}

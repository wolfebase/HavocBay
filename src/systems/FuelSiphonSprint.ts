import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import { mats } from '../render/Mats';
import { props } from '../render/PropKit';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = 340, CZ = 100; // pavement of street x = 328 - targets run 12 m apart along it (z axis)
const FAR = 350;
const RUN_TIME = 240;
const OWNER_DELAY = 45;
const CATCH_DIST = 3;
const OPEN_H = 8, CLOSE_H = 22;
const TARGET_COUNT = 4;

interface Target { x: number; z: number; vehicle: Vehicle | null; owned: boolean; shell: boolean; drained: boolean; }

export class FuelSiphonSprint implements System {
  static anchor = { x: CX, z: CZ, r: 90 };
  private group = new THREE.Group();
  private ring!: InstHandle;
  private beam!: InstHandle;
  private blip: Blip = { x: CX, z: CZ, color: '#ffcc33', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private active = false;
  private targets: Target[] = [];
  private idx = 0;
  private timeLeft = 0;
  private drainedCount = 0;
  private wantedBonusUsed = false;
  private hoses: THREE.Mesh[] = [];
  private hoseGeo = new THREE.CylinderGeometry(0.045, 0.045, 1, 6, 1);
  private shellMesh: THREE.Mesh | null = null;
  private shellTargets: { x: number; z: number; yaw: number }[] = [
    { x: CX, z: CZ - 18, yaw: 0.1 }, { x: CX, z: CZ - 6, yaw: -0.2 },
    { x: CX, z: CZ + 6, yaw: 0.15 }, { x: CX, z: CZ + 18, yaw: -0.1 },
  ];
  private owner: CharacterModel | null = null;
  private ownerTarget: Target | null = null;
  private ownerTimer = -1;
  private ownerPos = new THREE.Vector3();
  private ownerWait = 0;
  private ownerFemale = false;
  private ownerSeq = 0;
  private disposed = false;
  private phoneRegistered = false;

  constructor(private game: Game) {
    (game as any).fuelSiphonSprint = this;
    this.group.name = 'fuel-siphon-sprint';
    this.game.gfx.scene.add(this.group);
    this.buildDressing();
    this.buildShells();
    for (let i = 0; i < TARGET_COUNT; i++) {
      const h = new THREE.Mesh(this.hoseGeo, mats.std({ color: 0x222222, roughness: 0.6 }));
      h.castShadow = false; h.visible = false; h.userData.noBatch = true;
      this.group.add(h); this.hoses.push(h);
    }
    this.ring = inst.add('ring', { x: CX, y: 0.05, z: CZ, scale: 3, color: 0xffcc33, owner: this.group });
    this.beam = inst.add('beam', { x: CX, y: 0, z: CZ, sx: 1.4, sy: 24, sz: 1.4, color: 0xffcc33, owner: this.group });
    this.beam.setVisible(false);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.registerPhone();
  }

  private registerPhone() {
    const phone = (this.game as any).phone;
    if (!phone || typeof phone.registerApp !== 'function' || this.phoneRegistered) return;
    this.phoneRegistered = true;
    phone.registerApp({
      key: 'siphon', name: 'SIPHER', glyph: 'S', bg: '#7a4a12',
      rows: () => [
        { t: 'Fuel Siphon Sprint', s: this.active ? `${this.idx + 1}/${TARGET_COUNT} cars - ${Math.ceil(this.timeLeft)}s` : this.openNow() ? `Open ${OPEN_H}:00-${CLOSE_H}:00 - ${PAY.gig} dollars gig` : 'Closed - opens 08:00', c: '#ffcc33' },
        { t: 'Start siphon run', s: `4 cars, ${PAY.gig} dollars`, act: () => this.startRun() },
      ],
    });
  }

  private openNow() { const h = this.game.gfx.timeOfDay; return h >= OPEN_H && h < CLOSE_H; }

  private buildDressing() {
    const parts: THREE.BufferGeometry[] = [];
    const add = (w: number, h: number, d: number, x: number, y: number, z: number, ry = 0) => {
      const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
      if (ry) g.rotateY(ry);
      g.translate(x, y, z); parts.push(g);
    };
    add(0.4, 3, 16, CX + 8, 1.5, CZ); // shed back wall (east of the pavement)
    add(7, 3, 0.4, CX + 4.5, 1.5, CZ - 8); add(7, 3, 0.4, CX + 4.5, 1.5, CZ + 8);
    add(7.4, 0.3, 16.6, CX + 4.5, 3.1, CZ); // roof
    add(1.2, 1.1, 1.2, CX - 6.5, 0.55, CZ + 4, 0.3); add(1.2, 1.1, 1.2, CX - 4.8, 0.55, CZ + 5, -0.2);
    add(0.7, 0.7, 0.7, CX + 6.5, 0.35, CZ + 3.5, 0.5); add(0.7, 0.7, 0.7, CX + 7.3, 0.35, CZ + 4.6, 1.1);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      const m = new THREE.Mesh(geo, mats.std({ color: 0x6b4a2e, roughness: 0.85 }));
      m.castShadow = false; m.receiveShadow = true; m.matrixAutoUpdate = false; m.updateMatrix();
      this.group.add(m);
    }
    props.add(this.group, 'sign', { x: CX + 7.6, z: CZ, text: 'SIPHER\nYARD', color: 0x8a6a2e });
  }

  private buildShells() {
    const parts: THREE.BufferGeometry[] = [];
    for (const s of this.shellTargets) {
      const body = new THREE.BoxGeometry(4.4, 0.9, 1.9).toNonIndexed(); body.rotateY(s.yaw); body.translate(s.x, 0.65, s.z); parts.push(body);
      const cab = new THREE.BoxGeometry(2.2, 0.7, 1.7).toNonIndexed(); cab.rotateY(s.yaw); cab.translate(s.x - Math.sin(s.yaw) * 0.2, 1.4, s.z - Math.cos(s.yaw) * 0.2); parts.push(cab);
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.shellMesh = new THREE.Mesh(geo, mats.std({ color: 0x3a5a7a, roughness: 0.5, metalness: 0.4 }));
    this.shellMesh.castShadow = false; this.shellMesh.visible = false; this.shellMesh.matrixAutoUpdate = false; this.shellMesh.updateMatrix();
    this.group.add(this.shellMesh);
  }

  private stationaryVehicles(): Vehicle[] {
    const all: Vehicle[] | undefined = (this.game as any).vehicles;
    if (!Array.isArray(all)) return [];
    const p = this.game.player.position;
    return all.filter((v) => v && !v.destroyed && Math.abs(v.speed) < 0.5 && !v.driver)
      .filter((v) => { const dx = v.position.x - CX, dz = v.position.z - CZ; return dx * dx + dz * dz < 140 * 140; })
      .sort((a, b) => (a.position.distanceToSquared(p) - b.position.distanceToSquared(p)));
  }

  private startRun() {
    if (this.active || !this.openNow() || this.game.player.vehicle || this.game.dead) return;
    this.clearTargets();
    const real = this.stationaryVehicles();
    const kinds = ['sedan', 'hatchback-sports', 'suv', 'sports', 'van', 'sedan-sports'];
    const offsets = [{ x: 0, z: -18, yaw: 0.1 }, { x: 0, z: -6, yaw: -0.2 }, { x: 0, z: 6, yaw: 0.15 }, { x: 0, z: 18, yaw: -0.1 }];
    const useReal = real.length > 0;
    for (let i = 0; i < TARGET_COUNT; i++) {
      if (useReal && i < real.length) {
        const v = real[i];
        this.targets.push({ x: v.position.x, z: v.position.z, vehicle: v, owned: false, shell: false, drained: false });
      } else if (useReal) {
        const o = offsets[i];
        const kind = kinds[i % kinds.length];
        try {
          const v = this.game.spawnVehicle(kind, new THREE.Vector3(CX + o.x, 0.9, CZ + o.z), o.yaw, 0x8a6a3a);
          v.input.handbrake = true;
          this.targets.push({ x: v.position.x, z: v.position.z, vehicle: v, owned: true, shell: false, drained: false });
        } catch { this.targets.push({ x: CX + o.x, z: CZ + o.z, vehicle: null, owned: false, shell: true, drained: false }); }
      } else {
        const s = this.shellTargets[i];
        this.targets.push({ x: s.x, z: s.z, vehicle: null, owned: false, shell: true, drained: false });
      }
    }
    if (this.targets.length < TARGET_COUNT) return;
    if (this.shellMesh) this.shellMesh.visible = this.targets.some((t) => t.shell);
    this.active = true; this.idx = 0; this.timeLeft = RUN_TIME; this.drainedCount = 0; this.wantedBonusUsed = false;
    this.game.bus.emit('mission', { kind: 'start', id: 'fuel-siphon-sprint', text: 'Siphon 4 parked cars before their owners return' });
    this.game.hud.toast('SIPHER RUN', 'Hose 4 cars in 4 minutes - owners return in 45 seconds');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5 });
    this.registerPhone();
  }

  private drainCurrent() {
    const t = this.targets[this.idx];
    if (!t || t.drained || !this.active) return;
    // refresh position from the live vehicle (it may have been nudged)
    if (t.vehicle && !t.vehicle.destroyed) { t.x = t.vehicle.position.x; t.z = t.vehicle.position.z; }
    const wanted = (this.game.wanted?.level ?? 0) > 0;
    const pay = wanted ? Math.round(PAY.petty * 1.25) : PAY.petty;
    t.drained = true; this.drainedCount++;
    this.game.bus.emit('cash', { amount: pay, reason: 'fuel siphoned' });
    if (wanted) { try { this.game.wanted.addHeat(25); } catch { /* wanted optional */ } }
    this.game.hud.toast('TANK DRAINED', `+${pay} dollars${wanted ? ' (wanted +25%, +heat)' : ''} - owner due in 45s`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/coin_001.ogg', { volume: 0.45 });
    this.showHose(this.drainedCount - 1, t);
    this.scheduleOwner(t);
    this.idx++;
    if (this.idx >= TARGET_COUNT) this.finish();
  }

  private showHose(slot: number, t: Target) {
    const h = this.hoses[slot % this.hoses.length];
    if (!h) return;
    const a = new THREE.Vector3(t.x + 1.6, 0.7, t.z + 1.2);
    const b = new THREE.Vector3(t.x - 2.2, 0.12, t.z - 1.6);
    const mid = a.clone().add(b).multiplyScalar(0.5);
    h.position.copy(mid);
    h.scale.set(1, a.distanceTo(b), 1);
    h.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), b.clone().sub(a).normalize());
    h.visible = true;
  }

  private scheduleOwner(t: Target) {
    // one owner at a time: a new drain supersedes the previous owner
    this.removeOwner();
    this.ownerTarget = t; this.ownerTimer = OWNER_DELAY; this.ownerSeq++;
  }

  private spawnOwner() {
    const t = this.ownerTarget; if (!t) return;
    this.removeOwner();
    this.ownerFemale = this.ownerSeq % 2 === 1;
    const m = new CharacterModel(this.ownerFemale ? MODELS.woman : MODELS.man);
    m.applyLook(randomLook('casual', this.ownerFemale, () => 0.23 + this.ownerSeq * 0.11));
    const ang = Math.atan2(t.z - CZ, t.x - CX);
    this.ownerPos.set(t.x + Math.cos(ang) * 26, 0, t.z + Math.sin(ang) * 26);
    m.object.position.copy(this.ownerPos);
    m.whenReady.then(() => m.play('run', 0)).catch(() => {});
    this.group.add(m.object);
    this.owner = m; this.ownerWait = 0;
    this.game.hud.toast('OWNER INCOMING', 'Someone is coming back to their car');
  }

  private removeOwner() {
    if (this.owner) { this.group.remove(this.owner.object); this.owner = null; }
    this.ownerTarget = null; this.ownerTimer = -1; this.ownerWait = 0;
  }

  private catchOwner() {
    const t = this.ownerTarget;
    this.timeLeft = Math.max(1, this.timeLeft - 10);
    if (t && !t.drained) { /* hose still in: tank lost */ }
    else if (t) { this.game.bus.emit('cash', { amount: -Math.round(PAY.petty * 1.25), reason: 'owner caught siphon' }); }
    this.game.hud.toast('CAUGHT BY THE OWNER', '-10 seconds and the tank is gone');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.5 });
    try { this.game.wanted?.addHeat?.(15); } catch { /* optional */ }
    this.removeOwner();
  }

  private finish() {
    const wanted = (this.game.wanted?.level ?? 0) > 0;
    const gig = wanted ? Math.round(PAY.gig * 1.25) : PAY.gig;
    this.game.bus.emit('cash', { amount: gig, reason: 'siphon sprint gig' });
    this.game.hud.toast('ALL 4 TANKS DRAINED', `Gig payout +${gig} dollars${wanted ? ' (wanted +25%)' : ''}`);
    this.game.bus.emit('mission', { kind: 'pass', id: 'fuel-siphon-sprint' });
    this.endRun();
  }

  private fail(reason: string) {
    this.game.hud.toast('SIPHER RUN FAILED', reason);
    this.game.bus.emit('mission', { kind: 'fail', id: 'fuel-siphon-sprint' });
    this.endRun();
  }

  private endRun() {
    this.active = false; this.idx = 0; this.timeLeft = 0;
    this.clearTargets(); this.removeOwner();
    for (const h of this.hoses) h.visible = false;
    if (this.shellMesh) this.shellMesh.visible = false;
    this.ring.setVisible(false); this.beam.setVisible(false);
    this.setHud('');
  }

  private clearTargets() {
    for (const t of this.targets) {
      if (t.owned && t.vehicle && !t.vehicle.destroyed && this.game.player.vehicle !== t.vehicle) {
        try { this.game.removeVehicle(t.vehicle); } catch { /* already gone */ }
      }
    }
    this.targets = [];
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const far = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 > FAR * FAR;
    this.group.visible = !far;
    if (far) { this.ring.setVisible(false); this.beam.setVisible(false); if (this.shellMesh) this.shellMesh.visible = false; return; }
    const p = this.game.player.position;
    const open = this.openNow();
    const nearHub = (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 36;

    if (!this.active) {
      // Box-car shells are run only: never parked in the plaza when idle.
      if (this.shellMesh) this.shellMesh.visible = false;
      if (open && nearHub && !this.game.player.vehicle && !this.game.dead) {
        this.ring.setVisible(true); this.ring.setColor(0xffcc33);
        (this.game as any).interact?.offer({
          id: 'fuel-siphon-start', x: CX, y: 1, z: CZ, r: 5, priority: 4, hold: 2,
          label: `Start siphon sprint - 4 cars, ${PAY.gig} dollars gig`,
          act: () => this.startRun(),
        });
        this.setHud('Siphon Sprint: hold to run the hose on 4 parked cars');
      } else if (!open && nearHub) {
        this.ring.setVisible(true); this.ring.setColor(0x888888);
        this.setHud(`Siphon yard closed - opens ${OPEN_H}:00, closes ${CLOSE_H}:00`);
      } else { this.ring.setVisible(false); this.setHud(''); }
      this.beam.setVisible(false);
      return;
    }

    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.fail('Out of time - the owners beat you to it'); return; }

    // owner timer / chase
    if (this.ownerTimer >= 0 && !this.owner) {
      this.ownerTimer -= dt;
      if (this.ownerTimer <= 0) this.spawnOwner();
    }
    if (this.owner && this.ownerTarget) {
      const t = this.ownerTarget;
      const dx = t.x - this.ownerPos.x, dz = t.z - this.ownerPos.z;
      const d = Math.hypot(dx, dz);
      if (d < 2.4) {
        this.ownerWait += dt;
        this.owner.object.position.copy(this.ownerPos);
        this.owner.play('idle', 0.15); this.owner.update(dt);
        if (this.ownerWait > 3) { this.game.hud.toast('OWNER AT THE CAR', 'Hose pulled - move on to the next car'); this.removeOwner(); }
      } else {
        const sp = 4.4;
        this.ownerPos.x += (dx / d) * sp * dt; this.ownerPos.z += (dz / d) * sp * dt;
        this.owner.object.position.copy(this.ownerPos);
        this.owner.object.rotation.y = Math.atan2(dx, dz);
        this.owner.play('run', 0.1); this.owner.update(dt);
        const pd = Math.hypot(p.x - this.ownerPos.x, p.z - this.ownerPos.z);
        if (pd < CATCH_DIST && !this.game.player.vehicle) this.catchOwner();
      }
    }

    const cur = this.targets[this.idx];
    if (!cur) { this.endRun(); return; }
    if (cur.vehicle && !cur.vehicle.destroyed) { cur.x = cur.vehicle.position.x; cur.z = cur.vehicle.position.z; }
    else if (cur.vehicle && cur.vehicle.destroyed && !cur.owned) {
      // real car gone under the player: fall back to its last spot, still siphonable as a shell
      cur.vehicle = null;
    }
    this.blip.x = cur.x; this.blip.z = cur.z;
    this.game.frameBlips.push(this.blip);
    this.ring.set(cur.x, 0.06, cur.z, 3.2); this.ring.setColor(0xff7847); this.ring.setVisible(true);
    this.beam.setTRS(cur.x, 0, cur.z, 1.4, 26, 1.4); this.beam.setColor(0xff7847); this.beam.setVisible(true);
    const wanted = (this.game.wanted?.level ?? 0) > 0;
    if (!this.game.player.vehicle && !this.game.dead && (p.x - cur.x) ** 2 + (p.z - cur.z) ** 2 < 16) {
      (this.game as any).interact?.offer({
        id: `fuel-siphon-${this.idx}`, x: cur.x, y: 1, z: cur.z, r: 4, priority: 6, hold: 2,
        label: `Run hose and drain tank ${this.idx + 1}/4 - ${wanted ? Math.round(PAY.petty * 1.25) : PAY.petty} dollars${wanted ? ' (wanted +25%)' : ''}`,
        act: () => this.drainCurrent(),
      });
    }
    const ownerTxt = this.owner ? ' - OWNER RUNNING!' : this.ownerTimer >= 0 ? ` - owner in ${Math.ceil(this.ownerTimer)}s` : '';
    this.setHud(`SIPHER ${this.drainedCount}/4 - drain car ${this.idx + 1} - ${Math.ceil(this.timeLeft)}s left${ownerTxt}`);
  }

  busy() { return this.active; }

  debug() {
    return {
      active: this.active, visible: this.group.visible,
      idx: this.idx, drained: this.drainedCount, timeLeft: Math.ceil(this.timeLeft),
      open: this.openNow(), targets: this.targets.length, owner: !!this.owner,
      hoses: this.hoses.filter((h) => h.visible).length,
    };
  }

  dispose() {
    this.disposed = true;
    this.endRun();
    this.hud?.remove();
    this.ring?.remove(); this.beam?.remove();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh && m.geometry !== this.hoseGeo) m.geometry.dispose(); });
    this.hoseGeo.dispose();
    delete (this.game as any).fuelSiphonSprint;
  }
}

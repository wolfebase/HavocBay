/**
 * S3925 - Crown Heights West Arch: a stone arch only crowns while a car
 * drives under it. The arch is the crown - a gold crown only drops while a
 * car is under the arch, so you cue the car and the crown reacts.
 * Pavement east of street x = -328 at (-316, -296), ground y 0. One
 * interact offer starts a 3-minute crowning for PAY.petty: tap to drop
 * only while a car is under the arch, a flat drop costs 10 s, 6 crowns
 * pay PAY.gig, and a missed car raises heat. Two real cars run the
 * lanes while live; the arch, cars and props stay off the lanes.
 * At rest only one ARCH sign (9 m along the pavement) and one 2.5 m ring
 * show; the arch, crowns, props and marshal are live-only and hidden on end.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';
import { steerLane } from '../ai/steerTo';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';

const CX = -316, CZ = -296;
const NEAR = 300, GOAL = 6, DUR = 180, SPEED = 12;
const LANE_E = -321.6, LANE_W = -330.2; // 6.4 m east / 2.2 m west of street -328
const SPAN = 68; // respawn distance past the arch
const _pos = new THREE.Vector3();
const _q = new THREE.Quaternion();
const _m = new THREE.Matrix4();
const _s = new THREE.Vector3(1, 0.55, 1);

interface Runner { v: Vehicle; lane: number; dir: 1 | -1; under: boolean; crowned: boolean; }

function coloured(geo: THREE.BufferGeometry, color: number): THREE.BufferGeometry {
  const c = new THREE.Color(color);
  const n = geo.attributes.position.count;
  const a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  geo.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return geo;
}

export class CrownWestArch implements System {
  static anchor = { x: CX, z: CZ, r: 50 };
  private group = new THREE.Group();
  private live = new THREE.Group();
  private ownGeos: THREE.BufferGeometry[] = [];
  private hullMat = mats.std({ vertexColors: true, roughness: 0.7, metalness: 0.15 });
  private crownMat = mats.unique({ color: 0xd8a020, roughness: 0.3, metalness: 0.9, emissive: 0xffb02e, emissiveIntensity: 0.6 });
  private lampMat = mats.unique({ color: 0x333333, emissive: 0xffd98a, emissiveIntensity: 1.2 });
  private ring: InstHandle | null = null;
  private banked: InstBatch | null = null;
  private fallCrown: THREE.Mesh | null = null;
  private topCrown: THREE.Mesh | null = null;
  private marshal: CharacterModel | null = null;
  private runners: Runner[] = [];
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 8, job: true };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private left = DUR;
  private crowns = 0;
  private under = false;
  private underCar: Vehicle | null = null;
  private checkAcc = 0;
  private fallT = -1;
  private fallTarget: Vehicle | null = null;
  private lastVisible: boolean | null = null;

  constructor(private game: Game) {
    (game as any).crownWestArch = this;
    this.group.name = 'crown-west-arch';
    this.live.name = 'crown-west-arch-live';
    this.live.visible = false;
    game.gfx.scene.add(this.group);
    this.group.add(this.live);
    this.buildArch();
    this.buildDressing();
    this.spawnMarshal();
    // At rest only this front: one ARCH sign 9 m along the pavement from one 2.5 m ring.
    props.add(this.group, 'sign', { x: CX + 1.2, z: CZ + 9, rotY: -Math.PI / 2, text: 'ARCH', color: 0x2f8f5b });
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 2.5, color: 0xffd23f, owner: this.group });
    if (game.hud?.region) {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      game.hud.region('bc').appendChild(this.hud);
    }
    game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.end(false, 'You went down mid-crowning'); });
    const phone = (game as any).phone;
    if (phone && typeof phone.registerApp === 'function') phone.registerApp({
      key: 'crownwestarch', name: 'WEST ARCH', glyph: 'C', bg: '#2f8f5b',
      rows: () => [{ t: 'Crown under the arch', s: this.active ? `${this.crowns}/${GOAL} crowns - ${Math.ceil(this.left)}s left` : `${PAY.petty} dollars entry, 6 crowns pay ${PAY.gig} dollars`, act: () => { if (!this.active) this.start(); } }],
    });
  }

  busy(): boolean { return this.active; }
  stop() { if (this.active) this.end(false, 'Crowning called off'); }
  cancel() { this.stop(); }
  abort() { this.stop(); }

  private buildArch() {
    const parts: THREE.BufferGeometry[] = [];
    const put = (geo: THREE.BufferGeometry, color: number, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0) => {
      geo.rotateX(rx); geo.rotateY(ry); geo.rotateZ(rz);
      parts.push(coloured(geo.toNonIndexed(), color).translate(x, y, z));
    };
    // Stone gateway on the pavement: pillars along z, beam across them.
    for (const dz of [-3.8, 3.8]) {
      put(new THREE.BoxGeometry(1.3, 7, 1.3), 0x8a8375, CX, 3.5, CZ + dz);
      put(new THREE.BoxGeometry(1.7, 0.5, 1.7), 0x5d574c, CX, 0.25, CZ + dz);
      put(new THREE.BoxGeometry(1.7, 0.45, 1.7), 0x5d574c, CX, 6.78, CZ + dz);
      put(new THREE.BoxGeometry(1.45, 0.35, 1.45), 0x2f8f5b, CX, 6.45, CZ + dz);
      put(new THREE.BoxGeometry(1.45, 0.35, 1.45), 0x2f8f5b, CX, 0.62, CZ + dz);
    }
    put(new THREE.BoxGeometry(1.5, 1.1, 9.4), 0x9a9282, CX, 7.6, CZ);
    put(new THREE.BoxGeometry(1.6, 0.3, 9.6), 0x2f8f5b, CX, 8.3, CZ);
    // West arm over the east lane, underside at 8 m, on a kerb-edge pole.
    put(new THREE.BoxGeometry(7, 0.9, 1.1), 0x9a9282, -319.6, 8.5, CZ);
    put(new THREE.BoxGeometry(7.1, 0.22, 1.2), 0x2f8f5b, -319.6, 8.05, CZ);
    put(new THREE.CylinderGeometry(0.32, 0.38, 8.4, 8), 0x6b6558, -319.3, 4.2, CZ);
    put(new THREE.BoxGeometry(0.9, 0.5, 0.9), 0x5d574c, -319.3, 0.25, CZ);
    // Front relief on the east face: green panel, gold crown plate, stone steps.
    put(new THREE.BoxGeometry(0.5, 5.2, 6.6), 0x7d7668, CX + 0.9, 2.6, CZ);
    put(new THREE.BoxGeometry(0.55, 3.6, 4.4), 0x2f8f5b, CX + 1.15, 2.8, CZ);
    put(new THREE.BoxGeometry(0.55, 1.1, 2.6), 0xd8a020, CX + 1.18, 3.4, CZ);
    put(new THREE.BoxGeometry(2.6, 0.3, 8.4), 0x6b6558, CX + 0.6, 0.15, CZ);
    const merged = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!merged) return;
    this.ownGeos.push(merged);
    const mesh = new THREE.Mesh(merged, this.hullMat);
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    mesh.userData.noBatch = true;
    this.live.add(mesh);
    // Crown lamp on the east pillar, unique emissive material.
    const lampGeo = new THREE.SphereGeometry(0.22, 10, 8);
    this.ownGeos.push(lampGeo);
    const lamp = new THREE.Mesh(lampGeo, this.lampMat);
    lamp.position.set(CX + 1.1, 7.1, CZ - 3.8);
    lamp.castShadow = false; lamp.userData.noBatch = true;
    this.live.add(lamp);
    const crownGeo = this.crownGeometry();
    this.topCrown = new THREE.Mesh(crownGeo, this.crownMat);
    this.topCrown.position.set(CX, 9.35, CZ);
    this.topCrown.castShadow = false; this.topCrown.userData.noBatch = true;
    this.live.add(this.topCrown);
    const fallGeo = this.crownGeometry();
    this.fallCrown = new THREE.Mesh(fallGeo, this.crownMat);
    this.fallCrown.visible = false;
    this.fallCrown.castShadow = false; this.fallCrown.userData.noBatch = true;
    this.live.add(this.fallCrown);
  }

  private crownGeometry(): THREE.BufferGeometry {
    const parts: THREE.BufferGeometry[] = [];
    const band = new THREE.CylinderGeometry(0.55, 0.62, 0.45, 12).toNonIndexed();
    band.translate(0, 0, 0); parts.push(band);
    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * Math.PI * 2;
      const spike = new THREE.ConeGeometry(0.14, 0.5, 6).toNonIndexed();
      spike.translate(Math.sin(a) * 0.48, 0.45, Math.cos(a) * 0.48);
      parts.push(spike);
      const orb = new THREE.SphereGeometry(0.1, 8, 6).toNonIndexed();
      orb.translate(Math.sin(a) * 0.48, 0.72, Math.cos(a) * 0.48);
      parts.push(orb);
    }
    const merged = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (merged) this.ownGeos.push(merged);
    return merged ?? new THREE.CylinderGeometry(0.55, 0.62, 0.45, 12);
  }

  private buildDressing() {
    props.add(this.live, 'neon', { x: CX + 1.2, y: 4.2, z: CZ - 5.6, rotY: -Math.PI / 2, text: 'CROWN', color: 0xffd23f });
    props.add(this.group, 'sign', { x: CX + 2.4, z: CZ + 5.2, rotY: -Math.PI / 2, text: 'CROWN\nARCH' });
    props.add(this.live, 'lamp', { x: CX + 1.6, z: CZ + 4.6 });
    props.add(this.live, 'floodlight', { x: CX + 1.6, z: CZ - 4.6, rotY: Math.PI / 2 });
  }

  private spawnMarshal() {
    try {
      const m = new CharacterModel(MODELS.man);
      m.applyLook(randomLook('worker', false, () => 0.42));
      m.object.position.set(CX + 1.8, 0, CZ + 2.2);
      m.object.rotation.y = -Math.PI / 2; // facing the street, west
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.live.add(m.object);
      this.marshal = m;
    } catch { this.marshal = null; }
  }

  private spawnRunner(kind: string, lane: number, dir: 1 | -1, color: number): Runner | null {
    try {
      const k = kind in VEHICLE_SPECS ? kind : 'sedan';
      const v = this.game.spawnVehicle(k, new THREE.Vector3(lane, 0.9, CZ + (dir > 0 ? -SPAN : SPAN)), dir > 0 ? 0 : Math.PI, color);
      v.driver = 'ai'; v.input.handbrake = false; v.input.throttle = 0; v.input.steer = 0;
      return { v, lane, dir, under: false, crowned: false };
    } catch { return null; }
  }

  private start() {
    if (this.active || this.disposed || this.game.dead) return;
    if (!charge(this.game, PAY.petty, 'crown heights west arch')) { this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars to start the crowning`); return; }
    this.active = true; this.live.visible = true; this.left = DUR; this.crowns = 0; this.under = false; this.checkAcc = 0;
    this.fallT = -1; this.fallCrown && (this.fallCrown.visible = false);
    this.setBanked();
    const a = this.spawnRunner('sedan', LANE_E, 1, 0xd8a020);
    const b = this.spawnRunner('sports', LANE_W, -1, 0x2f8f5b);
    this.runners.length = 0;
    if (a) this.runners.push(a);
    if (b) this.runners.push(b);
    if (!this.runners.length) { this.end(false, 'No cars could reach the arch'); return; }
    this.game.bus.emit('mission', { kind: 'start', id: 'crown-west-arch', text: 'Drop a crown only while a car is under the arch' });
    this.game.hud.toast('CROWN THE ARCH', 'Drop when a car is under the arch - flat drops cost 10 s and heat');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: _pos.set(CX, 1, CZ) });
  }

  private setBanked() {
    if (!this.banked) this.banked = inst.batch('disc', GOAL, { owner: this.live, base: _m.makeScale(0.6, 0.1, 0.6), color: 0xffd23f });
    this.banked.count = this.crowns;
    this.banked.visible = this.crowns > 0;
    if (!this.banked.visible) return;
    for (let i = 0; i < this.crowns; i++) {
      _m.compose(_pos.set(CX + 1.1, 8.95, CZ - 2.6 + i * 1.05), _q.identity(), _s);
      this.banked.setMatrixAt(i, _m);
    }
    this.banked.instanceMatrix.needsUpdate = true;
  }

  private tryDrop() {
    if (!this.active || this.disposed || this.fallT >= 0) return;
    if (this.under && this.underCar && !this.underCar.destroyed) {
      const target = this.underCar;
      const r = this.runners.find((x) => x.v === target);
      if (r) r.crowned = true;
      this.fallT = 0; this.fallTarget = target;
      if (this.fallCrown) this.fallCrown.visible = true;
      this.game.hud.toast('CROWN DROPPING!', 'On the car under the arch');
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/whoosh_001.ogg', { volume: 0.5, position: _pos.set(CX, 1, CZ) });
      return;
    }
    this.left = Math.max(0, this.left - 10);
    try { this.game.wanted.addHeat(15); } catch { /* heat optional */ }
    this.game.bus.emit('crime', { kind: 'crown-west-arch-flat', heat: 15, position: _pos.set(CX, 1, CZ) });
    this.game.hud.toast('FLAT DROP!', '-10 seconds and +15 heat - wait for a car under the arch');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5, position: _pos.set(CX, 1, CZ) });
    if (this.left <= 0) this.end(false, 'Too many flat drops - the crowning ended early');
  }

  private end(won: boolean, why: string) {
    if (!this.active) return;
    this.active = false;
    this.live.visible = false;
    this.fallT = -1; if (this.fallCrown) this.fallCrown.visible = false;
    this.clearRunners();
    this.setHud('');
    if (won) {
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'crown west arch banked' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'crown-west-arch', text: 'Crown West Arch banked' });
      this.game.hud.toast('ARCH CROWNED!', `+${PAY.gig} dollars - six crowns on six cars`);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.6, position: _pos.set(CX, 1, CZ) });
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'crown-west-arch', text: why });
      this.game.hud.toast('CROWNING OVER', why);
    }
  }

  private clearRunners() {
    for (const r of this.runners) {
      if (!r.v.destroyed && this.game.player.vehicle !== r.v) {
        try { r.v.input.throttle = 0; r.v.input.steer = 0; r.v.input.handbrake = true; this.game.removeVehicle(r.v); } catch { /* already gone */ }
      }
    }
    this.runners.length = 0;
    this.under = false; this.underCar = null;
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    if (dx * dx + dz * dz > NEAR * NEAR) {
      if (this.lastVisible !== false) { this.lastVisible = false; this.group.visible = false; }
      return;
    }
    if (this.lastVisible !== true) { this.lastVisible = true; this.group.visible = true; }
    const d = Math.min(dt, 0.05);
    if (this.active) {
      this.lampMat.emissiveIntensity = this.under ? 1.8 + Math.sin(this.game.time * 8) * 0.5 : 1.1 + Math.sin(this.game.time * 2) * 0.2;
      if (this.topCrown) this.topCrown.rotation.y += d * 1.6;
    }
    if (this.active && this.marshal && dx * dx + dz * dz < 120 * 120) {
      try { this.marshal.play('idle', 0.2); } catch { /* not ready */ }
      this.marshal.update(dt);
    }
    if (!this.active) {
      const p = this.game.player.position;
      if (!this.game.player.vehicle && !this.game.dead && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 36) {
        (this.game as any).interact?.offer({
          id: 'crown-west-arch-start', x: CX, y: 1.2, z: CZ, r: 6, priority: 4,
          label: `Start the crowning - ${PAY.petty} dollars, 6 crowns pay ${PAY.gig} dollars`,
          act: () => this.start(),
        });
        this.setHud(`CROWN ARCH - ${PAY.petty} dollars to start`);
      } else this.setHud('');
      return;
    }
    this.left -= d;
    if (this.left <= 0) { this.end(false, 'The 3-minute crowning window closed'); return; }
    this.game.frameBlips.push(this.blip);
    // Drive the lane cars toward the arch, then recycle past it.
    for (let i = this.runners.length - 1; i >= 0; i--) {
      const r = this.runners[i];
      if (r.v.destroyed) { this.runners.splice(i, 1); continue; }
      if (r.dir > 0 ? r.v.position.z > CZ + SPAN : r.v.position.z < CZ - SPAN) {
        const fresh = this.spawnRunner(r.v.kind ?? 'sedan', r.lane, r.dir, r.dir > 0 ? 0xd8a020 : 0x2f8f5b);
        try { this.game.removeVehicle(r.v); } catch { /* already gone */ }
        if (fresh) this.runners[i] = fresh; else this.runners.splice(i, 1);
        continue;
      }
      r.v.input.handbrake = false;
      r.v.input.steer = steerLane(r.v, 'x', r.lane);
      r.v.input.throttle = Math.abs(r.v.speed) < SPEED ? 0.8 : Math.abs(r.v.speed) > SPEED + 1.5 ? -0.35 : 0.15;
    }
    // Underpass check: 10 Hz, only while live.
    this.checkAcc += d;
    if (this.checkAcc >= 0.1) {
      this.checkAcc = 0;
      let nowUnder: Vehicle | null = null;
      for (const r of this.runners) {
        if (r.v.destroyed) continue;
        const inside = Math.abs(r.v.position.z - CZ) < 3.5 && Math.abs(r.v.position.x + 328) < 8;
        if (inside && !r.under) r.under = true;
        if (!inside && r.under) {
          r.under = false;
          if (!r.crowned) {
            const p = this.game.player.position;
            if ((p.x - CX) ** 2 + (p.z - CZ) ** 2 < 225) {
              try { this.game.wanted.addHeat(10); } catch { /* heat optional */ }
              this.game.bus.emit('crime', { kind: 'crown-west-arch-missed', heat: 10, position: _pos.set(CX, 1, CZ) });
              this.game.hud.toast('CAR MISSED!', '+10 heat - crown the next car under the arch');
            }
          }
          r.crowned = false;
        }
        if (inside) nowUnder = r.v;
      }
      this.under = nowUnder !== null;
      this.underCar = nowUnder;
    }
    // Falling crown: from the west arm down onto the car it was dropped on.
    if (this.fallT >= 0 && this.fallCrown) {
      this.fallT += d;
      const t = Math.min(1, this.fallT / 0.7);
      const fromX = this.underCar ? this.underCar.position.x : LANE_E;
      const toX = this.fallTarget && !this.fallTarget.destroyed ? this.fallTarget.position.x : fromX;
      const toZ = this.fallTarget && !this.fallTarget.destroyed ? this.fallTarget.position.z : CZ;
      this.fallCrown.position.set(toX, 7.9 - t * (7.9 - 1.7), toZ);
      this.fallCrown.rotation.y += d * 6;
      if (t >= 1) {
        this.fallT = -1; this.fallCrown.visible = false; this.fallTarget = null;
        this.crowns++;
        this.setBanked();
        this.game.hud.toast(`CROWNED ${this.crowns}/${GOAL}`, 'A gold crown on a passing car');
        (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/drop_002.ogg', { volume: 0.6, position: _pos.set(CX, 1, CZ) });
        if (this.crowns >= GOAL) this.end(true, 'Six crowns banked');
        return;
      }
    }
    (this.game as any).interact?.offer({
      id: 'crown-west-arch-drop', x: CX, y: 1.2, z: CZ, r: 10, priority: this.under ? 8 : 5, vehicleOk: true,
      label: this.under ? `Drop the crown on the car under the arch! ${this.crowns}/${GOAL}` : `Drop the crown - no car under the arch ${this.crowns}/${GOAL}`,
      act: () => this.tryDrop(),
    });
    this.setHud(`CROWN ARCH ${this.crowns}/${GOAL} - ${Math.ceil(this.left)}s - ${this.under ? 'CAR UNDER!' : 'wait for a car'}`);
  }

  debug() {
    return { active: this.active, visible: this.group.visible, crowns: this.crowns, left: Math.ceil(this.left), under: this.under, cars: this.runners.length };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.clearRunners();
    this.ring?.remove();
    this.ring = null;
    if (this.banked) { this.banked.dispose(); this.banked = null; }
    this.hud?.remove();
    this.game.gfx.scene.remove(this.group);
    for (const g of this.ownGeos) g.dispose();
    this.crownMat.dispose();
    this.lampMat.dispose();
    delete (this.game as any).crownWestArch;
  }
}

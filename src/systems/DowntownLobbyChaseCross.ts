import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props, chamferBox } from '../render/PropKit';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';

const CX = 12, CZ = -176; // front / guard / ring, pavement east of street x = 0, north of street z = -164
const FRONT_X = 14.5, FRONT_Z = -178; // glass front, facing south (+z)
const GUARD_X = 12, GUARD_Z = -174.5;
const NORTH = { x: 12, z: -172.5 }; // start / return point, north pavement
const SOUTH = { x: 12, z: -156 }; // crossing point, south pavement (street z = -164 is -173..-155)
const CAR_Z = -166.2, CAR_WEST = -30, CAR_EAST = 30;
const NEAR = 300;
const RUN_S = 150, GOAL = 6, LOCK_PENALTY_S = 10, TRACK_SPEED = 0.75, LOCK_ERR = 0.1, SENSE_R = 26;
const _fwd = new THREE.Vector3();

function tint(geo: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const g = geo.index ? geo.toNonIndexed() : geo;
  const n = g.attributes.position.count;
  const col = new Float32Array(n * 3);
  const c = new THREE.Color(hex);
  for (let i = 0; i < n; i++) { col[i * 3] = c.r; col[i * 3 + 1] = c.g; col[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  return g;
}

export class DowntownLobbyChaseCross implements System {
  static anchor = { x: CX, z: CZ, r: 40 };
  private group = new THREE.Group();
  private ring: InstHandle | null = null;
  private guard: CharacterModel | null = null;
  private gazePivot = new THREE.Group();
  private lampMat = mats.unique({ color: 0x2a1e08, emissive: 0xffb43c, emissiveIntensity: 1.6, roughness: 0.4 });
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ffd98a', size: 8 };
  private disposed = false;
  private live = false;
  private car: Vehicle | null = null;
  private carDir = 1;
  private timeLeft = 0;
  private clean = 0;
  private lockedHits = 0;
  private nextSide: 'south' | 'north' = 'south';
  private crossCd = 0;
  private gazeYaw = 0;
  private locked = false;
  private lastLocked: boolean | null = null;

  constructor(private game: Game) {
    (game as any).downtownLobbyChaseCross = this;
    this.group.name = 'downtown-lobby-chase-cross';
    game.gfx.scene.add(this.group);
    this.buildFront();
    this.buildGaze();
    this.buildGuard();
    props.add(this.group, 'neon', { x: FRONT_X, y: 4.4, z: FRONT_Z + 0.4, text: 'LOBBY', color: 0xfff2d0 });
    props.add(this.group, 'lamp', { x: 10.8, z: -174.8 });
    props.add(this.group, 'floodlight', { x: 18.8, z: -174.8, rotY: -0.5, color: 0xffd98a });
    props.add(this.group, 'sign', { x: 18.6, z: -176.8, rotY: 0.2, text: 'LOBBY\nGUARD', color: 0xd8a83c });
    props.add(this.group, 'stall', { x: 18.8, z: -180.5, rotY: -Math.PI / 2, text: 'LOBBY', color: 0xd8a83c });
    props.add(this.group, 'crates', { x: 10.6, z: -180.2, color: 0x8a6a40 });
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 1.4, color: 0xfff2d0, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
  }

  busy(): boolean { return this.live; }

  private buildFront() {
    const parts: THREE.BufferGeometry[] = [];
    const put = (geo: THREE.BufferGeometry, hex: number, x: number, y: number, z: number) => {
      const g = tint(geo, hex);
      g.translate(x, y, z);
      parts.push(g);
    };
    const STEEL = 0x8b9299, DARK = 0x2a2e34, CREAM = 0xf2ead6, AMBER = 0xd8a83c, INK = 0x1c2026;
    // Back wall, side cheeks, header and canopy (all x >= 9.5: east pavement only).
    put(chamferBox(10, 6.2, 0.4), INK, FRONT_X, 3.1, FRONT_Z - 1.1);
    put(chamferBox(0.4, 6.2, 2.6), DARK, 9.7, 3.1, FRONT_Z - 0.2);
    put(chamferBox(0.4, 6.2, 2.6), DARK, 19.3, 3.1, FRONT_Z - 0.2);
    put(chamferBox(10, 0.7, 2.6), STEEL, FRONT_X, 6.55, FRONT_Z - 0.2);
    put(chamferBox(10.6, 0.35, 3.4), AMBER, FRONT_X, 6.05, FRONT_Z + 0.15);
    // Muntins between the glass panes, sill, step and amber foot trim.
    for (let i = 0; i <= 4; i++) put(chamferBox(0.18, 4.6, 0.22), STEEL, 9.9 + i * 2.3, 2.5, FRONT_Z + 0.35);
    put(chamferBox(10, 0.22, 0.3), STEEL, FRONT_X, 0.35, FRONT_Z + 0.35);
    put(chamferBox(10.4, 0.14, 1.6), CREAM, FRONT_X, 0.07, FRONT_Z + 1.1);
    put(chamferBox(10, 0.5, 0.14), AMBER, FRONT_X, 5.45, FRONT_Z + 0.42);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.55, metalness: 0.45 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    // Glass: one merged transparent mesh behind the muntins.
    const panes: THREE.BufferGeometry[] = [];
    for (let i = 0; i < 4; i++) {
      const p = new THREE.BoxGeometry(2.14, 4.6, 0.08).toNonIndexed();
      p.translate(FRONT_X - 3.45 + i * 2.3, 2.5, FRONT_Z + 0.28);
      panes.push(p);
    }
    const glassGeo = mergeGeometries(panes, false);
    panes.forEach((p) => p.dispose());
    if (glassGeo) {
      const glass = new THREE.Mesh(glassGeo, mats.std({ color: 0x9fc8e8, roughness: 0.08, metalness: 0.2, transparent: true, opacity: 0.42 }));
      glass.castShadow = false;
      glass.matrixAutoUpdate = false; glass.updateMatrix();
      this.group.add(glass);
    }
    // Front lamp: one small head on the canopy, on the unique amber material.
    const lamp = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.28, 0.3), this.lampMat);
    lamp.position.set(FRONT_X - 3.6, 6.25, FRONT_Z + 0.9);
    this.group.add(lamp);
  }

  private buildGaze() {
    // One merged rail on the pivot: base, bar, ticks and a counterweight, all facing local +z.
    const parts: THREE.BufferGeometry[] = [];
    const put = (geo: THREE.BufferGeometry, hex: number, x: number, y: number, z: number) => {
      const g = tint(geo, hex);
      g.translate(x, y, z);
      parts.push(g);
    };
    put(chamferBox(0.7, 0.18, 0.7), 0x2a2e34, 0, -0.12, 0);
    put(chamferBox(0.14, 0.14, 7.2), 0x8b9299, 0, 0, 3.5);
    put(chamferBox(0.34, 0.34, 0.34), 0xd8a83c, 0, 0, 7.0);
    put(chamferBox(0.5, 0.5, 0.3), 0x2a2e34, 0, 0, -0.5);
    for (let i = 0; i < 6; i++) put(chamferBox(0.05, 0.3, 0.05), 0xffd98a, 0, 0.12, 1 + i * 1.05);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      const rail = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.45, metalness: 0.6 }));
      rail.castShadow = false;
      rail.matrixAutoUpdate = false; rail.updateMatrix();
      this.gazePivot.add(rail);
    }
    // The eye at the rail tip, on the same unique material as the front lamp.
    const eye = new THREE.Mesh(new THREE.SphereGeometry(0.16, 12, 8), this.lampMat);
    eye.position.set(0, 0, 7.35);
    this.gazePivot.add(eye);
    this.gazePivot.position.set(GUARD_X, 2.05, GUARD_Z);
    this.group.add(this.gazePivot);
  }

  private buildGuard() {
    try {
      const m = new CharacterModel(MODELS.man);
      m.applyLook(randomLook('police', false, () => 0.37));
      m.object.position.set(GUARD_X, 0, GUARD_Z);
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.group.add(m.object);
      this.guard = m;
    } catch { this.guard = null; }
  }

  start() {
    if (this.live || this.disposed) return;
    if (!charge(this.game, PAY.petty, 'lobby gaze run')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars needed`);
      return;
    }
    this.car = this.spawnCar();
    if (!this.car) return;
    this.live = true;
    this.timeLeft = RUN_S;
    this.clean = 0;
    this.lockedHits = 0;
    this.nextSide = 'south';
    this.crossCd = 0;
    this.carDir = 1;
    this.game.bus.emit('mission', { kind: 'start', id: 'downtown-lobby-chase-cross', text: 'Cross only while the gaze turns' });
    this.game.hud.toast('GAZE RUN', 'Cross while his gaze turns - never when he locks on');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
    (this.game as any).music?.setMood?.('chase');
  }

  stop() { this.endRun(false, false); }

  private spawnCar(): Vehicle | null {
    const kind = 'police' in VEHICLE_SPECS ? 'police' : 'sedan';
    try {
      const v = this.game.spawnVehicle(kind, new THREE.Vector3(CAR_WEST, 0.9, CAR_Z), Math.PI / 2, 0xffffff);
      v.driver = 'ai'; v.input.handbrake = false; v.input.throttle = 0; v.input.steer = 0;
      return v;
    } catch { return null; }
  }

  private cleanupCar() {
    const v = this.car;
    this.car = null;
    if (v && !v.destroyed && this.game.player.vehicle !== v) {
      try { v.driver = null; v.input.throttle = 0; v.input.steer = 0; v.input.handbrake = true; this.game.removeVehicle(v); } catch { /* gone */ }
    }
  }

  private endRun(banked: boolean, timedOut: boolean) {
    if (!this.live) { this.cleanupCar(); this.setHud(''); return; }
    this.live = false;
    this.cleanupCar();
    this.setHud('');
    if (banked) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'lobby gaze crossings' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'downtown-lobby-chase-cross' });
      this.game.hud.toast('GAZE BANKED', `${PAY.job} dollars`);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.6, position: new THREE.Vector3(CX, 1, CZ) });
    } else {
      if (timedOut && this.lockedHits > 0) {
        try { this.game.wanted?.addHeat(30); } catch { /* heat is a bonus */ }
        this.game.hud.toast('ESCAPE SPOTTED', 'The guard reported you');
      } else if (this.clean > 0 || this.lockedHits > 0) {
        this.game.bus.emit('mission', { kind: 'fail', id: 'downtown-lobby-chase-cross' });
        this.game.hud.toast('GAZE LOST', `${this.clean} of ${GOAL} clean crossings`);
      }
    }
  }

  private cross() {
    if (!this.live || this.crossCd > 0) return;
    if (this.locked) {
      this.lockedHits++;
      this.timeLeft -= LOCK_PENALTY_S;
      this.crossCd = 2;
      try { this.game.wanted?.addHeat(20); } catch { /* heat is a bonus */ }
      this.game.hud.toast('LOCKED ON', `Spotted - ${LOCK_PENALTY_S} seconds lost`);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.45, position: new THREE.Vector3(CX, 1, CZ) });
      return;
    }
    this.clean++;
    this.crossCd = 1.2;
    this.nextSide = this.nextSide === 'south' ? 'north' : 'south';
    this.game.hud.toast('CLEAN CROSS', `${this.clean} of ${GOAL} - gaze was still turning`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/drop_002.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
    if (this.clean >= GOAL) this.endRun(true, false);
  }

  private driveCar(dt: number) {
    const v = this.car;
    if (!v || v.destroyed) { this.endRun(false, false); return; }
    if (Math.abs(v.position.x - (this.carDir > 0 ? CAR_EAST : CAR_WEST)) < 5) this.carDir = -this.carDir;
    v.forward(_fwd);
    const dx = (this.carDir > 0 ? CAR_EAST : CAR_WEST) - v.position.x, dz = CAR_Z - v.position.z;
    const cross = _fwd.z * dx - _fwd.x * dz;
    v.input.steer = THREE.MathUtils.clamp(-cross * 0.12, -1, 1);
    v.input.throttle = Math.abs(cross) > Math.hypot(dx, dz) * 0.85 ? 0.25 : v.speed < 11 ? 1 : v.speed > 13 ? -0.3 : 0.3;
    v.input.handbrake = false;
    void dt;
  }

  private stepGaze(dt: number) {
    const p = this.game.player.position;
    const dx = p.x - GUARD_X, dz = p.z - GUARD_Z;
    const dist = Math.hypot(dx, dz);
    // Close and in front: the guard turns toward you. Farther out he only sweeps.
    const close = dist < 14 && dz > -1;
    const target = close ? THREE.MathUtils.clamp(Math.atan2(dx, dz), -1.25, 1.25) : Math.sin(this.game.time * 0.55) * 1.15;
    const err = Math.atan2(Math.sin(target - this.gazeYaw), Math.cos(target - this.gazeYaw));
    this.gazeYaw += Math.sign(err) * Math.min(Math.abs(err), (close ? TRACK_SPEED : 2) * dt);
    this.locked = dist < SENSE_R && dz > -2 && Math.abs(Math.atan2(Math.sin(Math.atan2(dx, dz) - this.gazeYaw), Math.cos(Math.atan2(dx, dz) - this.gazeYaw))) < LOCK_ERR;
    if (this.guard) this.guard.object.rotation.y = this.gazeYaw;
    this.gazePivot.rotation.y = this.gazeYaw;
    const pulse = this.locked ? 2.4 + Math.sin(this.game.time * 9) * 0.5 : 1.5 + Math.sin(this.game.time * 2.2) * 0.35;
    this.lampMat.emissiveIntensity = pulse;
    this.lampMat.emissive.setHex(this.locked ? 0xff4030 : 0xffb43c);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    if (dx * dx + dz * dz > NEAR * NEAR) { this.group.visible = false; return; }
    this.group.visible = true;
    const d = Math.min(dt, 0.05);
    this.stepGaze(d);
    if (dx * dx + dz * dz < 14400 && this.guard) this.guard.update(d);
    if (this.lastLocked !== this.locked && this.ring) {
      this.lastLocked = this.locked;
      this.ring.setColor(this.live ? (this.locked ? 0xff4030 : 0xffb43c) : 0xfff2d0);
    }
    if (this.live) {
      this.timeLeft -= d;
      if (this.crossCd > 0) this.crossCd -= d;
      if (this.timeLeft <= 0) { this.endRun(false, true); return; }
      this.driveCar(d);
      if (!this.live) return;
      this.game.frameBlips.push(this.blip);
      const p = this.game.player.position;
      const pt = this.nextSide === 'south' ? SOUTH : NORTH;
      if (!this.game.dead && (p.x - pt.x) ** 2 + (p.z - pt.z) ** 2 < 20.25) {
        (this.game as any).interact?.offer({
          id: 'lobby-gaze-cross', x: pt.x, y: 1, z: pt.z, r: 4.5, priority: 4,
          label: this.locked ? `Cross - LOCKED ON (${this.clean}/${GOAL})` : `Cross now - gaze turning (${this.clean}/${GOAL})`,
          act: () => this.cross(),
        });
      }
      this.setHud(`LOBBY ${this.clean}/${GOAL} - ${this.locked ? 'LOCKED ON - MOVE SIDEWAYS' : 'GAZE TURNING - CROSS NOW'} - ${Math.ceil(this.timeLeft)}s`);
    } else {
      this.setHud('');
      const p = this.game.player.position;
      if (!this.game.dead && !this.game.player.vehicle && (p.x - NORTH.x) ** 2 + (p.z - NORTH.z) ** 2 < 42) {
        (this.game as any).interact?.offer({
          id: 'lobby-gaze-start', x: NORTH.x, y: 1, z: NORTH.z, r: 6, priority: 3,
          label: `Lobby gaze run - ${PAY.petty} dollars - ${RUN_S} seconds`,
          act: () => this.start(),
        });
      }
    }
  }

  debug() {
    return { active: this.live, visible: this.group.visible, clean: this.clean, lockedHits: this.lockedHits, gaze: this.locked ? 'locked' : 'turning', timeLeft: Math.max(0, Math.round(this.timeLeft)) };
  }

  dispose() {
    this.disposed = true;
    this.endRun(false, false);
    if (this.guard) { this.group.remove(this.guard.object); this.guard = null; }
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh && m.geometry) m.geometry.dispose(); });
    this.lampMat.dispose();
    this.ring?.remove(); this.ring = null;
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).downtownLobbyChaseCross;
  }
}

/**
 * S3893 - Rust Docks stack lane stunt. The flare is the jump: the rider
 * only jumps while your flare lights the lane, so you cue the jump and the
 * rider reacts. Free lane between the container stacks at -586, -120,
 * ground y 0. At rest: STUNT neon and one ring only. The jump pad stands
 * only while a stunt is live. Stunts auto-start every 6 real minutes,
 * 11:00-20:00, lasting 60-90 s; 6 cued jumps pay PAY.job, a flat flare
 * costs 10 s and a missed jump raises heat.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { PAY } from './Bank';

const CX = -586, CZ = -120;
const NEAR = 300;
const HALF_LANE = 14; // rider rolls CX-HALF_LANE .. CX+HALF_LANE along x
const WINDOW = 4.5;   // flare window: metres from the pad the rider must be in
const SPEED = 6;
const HOLD_S = 1;
const RUST = 0xb4502a, TEAL = 0x2fd8c8, DARK = 0x23262b, STEEL = 0x5a6470, TYRE = 0x17181a;

function tint(geo: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex);
  const n = geo.attributes.position.count;
  const arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  geo.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return geo;
}

export class RustDocksStackLaneStunt implements System {
  static anchor = { x: CX, z: CZ, r: 40 };
  private group = new THREE.Group();
  private ring: InstHandle;
  private geos: THREE.BufferGeometry[] = [];
  private bikeMat = mats.std({ vertexColors: true, roughness: 0.6, metalness: 0.35 });
  private flareMat = mats.unique({ color: 0x441100, emissive: 0xff5511, emissiveIntensity: 0.15, roughness: 0.4 });
  private bike = new THREE.Group();
  private pad: THREE.Group | null = null;
  private flareLamp: THREE.Mesh | null = null;
  private ped: CharacterModel | null = null;
  private lampProp: THREE.Group | null = null;
  private conesProp: THREE.Group | null = null;
  private groupShown = true;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip = { x: CX, z: CZ, color: '#ff8833', size: 9 };
  private live = false;
  private startT = 0;
  private dur = 75;
  private nextStartAt = 0;
  private jumps = 0;
  private lockoutUntil = 0;
  private hzAcc = 0;
  private rolling = false;
  private inWindow = false;
  private armed = false;      // rider has entered the window on this pass
  private jumpedPass = false; // a jump was cued on this pass
  private rx = CX - 6;        // rider x
  private dir = 1;
  private pauseT = 0;
  private jumpT = -1;         // >= 0 while airborne
  private flareT = 0;         // flare glow timer
  private disposed = false;

  constructor(private game: Game) {
    (game as any).rustDocksStackLaneStunt = this;
    this.group.name = 'rust-docks-stack-lane-stunt';
    props.add(this.group, 'neon', { x: CX, y: 4.2, z: CZ - 6, rotY: Math.PI / 2, text: 'STUNT', color: 0xff8833 });
    this.ring = inst.add('ring', { x: CX, y: 0.05, z: CZ, scale: 3, color: 0xff8833, owner: this.group });
    this.buildBike();
    this.group.add(this.bike);
    this.pad = this.buildPad();
    this.pad.visible = false;
    this.group.add(this.pad);
    this.buildFlare();
    this.lampProp = props.add(this.group, 'lamp', { x: CX + 3, z: CZ - 5 }) as THREE.Group;
    this.conesProp = props.add(this.group, 'cones', { x: CX - 3, z: CZ + 5, rotY: 0.4 }) as THREE.Group;
    this.lampProp.visible = false;
    this.conesProp.visible = false;
    this.ped = new CharacterModel(MODELS.man);
    try { this.ped.applyLook(randomLook('gang', true, () => 0.37)); } catch { /* queued */ }
    this.ped.object.position.set(this.rx, 0.85, CZ);
    this.ped.whenReady.then(() => this.ped?.play('idle', 0)).catch(() => {});
    this.group.add(this.ped.object);
    game.gfx.scene.add(this.group);
    try {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      game.hud.region('bc').appendChild(this.hud);
    } catch { /* HUD-less */ }
    const h = game.gfx.timeOfDay;
    if (h >= 11 && h < 20) this.beginStunt(); else this.nextStartAt = game.time + 60;
  }

  private part(parts: THREE.BufferGeometry[], geo: THREE.BufferGeometry, x: number, y: number, z: number, hex: number, rx = 0, ry = 0, rz = 0, sx = 1, sy = 1, sz = 1) {
    const t = geo.toNonIndexed();
    if (rx) t.rotateX(rx); if (ry) t.rotateY(ry); if (rz) t.rotateZ(rz);
    t.scale(sx, sy, sz); t.translate(x, y, z); parts.push(tint(t, hex));
  }

  private buildBike() {
    const parts: THREE.BufferGeometry[] = [];
    // Wheels along +x travel, axle along z.
    this.part(parts, new THREE.CylinderGeometry(0.36, 0.36, 0.12, 14), -0.62, 0.36, 0, TYRE, Math.PI / 2);
    this.part(parts, new THREE.CylinderGeometry(0.36, 0.36, 0.12, 14), 0.62, 0.36, 0, TYRE, Math.PI / 2);
    this.part(parts, new THREE.CylinderGeometry(0.22, 0.22, 0.13, 10), -0.62, 0.36, 0, STEEL, Math.PI / 2);
    this.part(parts, new THREE.CylinderGeometry(0.22, 0.22, 0.13, 10), 0.62, 0.36, 0, STEEL, Math.PI / 2);
    // Frame, tank, seat, forks, handlebar, spoked hints.
    this.part(parts, new THREE.BoxGeometry(1.15, 0.09, 0.08), 0, 0.62, 0, TEAL);
    this.part(parts, new THREE.BoxGeometry(0.42, 0.16, 0.22), -0.08, 0.78, 0, RUST);
    this.part(parts, new THREE.BoxGeometry(0.4, 0.07, 0.2), -0.38, 0.74, 0, DARK);
    this.part(parts, new THREE.CylinderGeometry(0.035, 0.035, 0.55, 8), 0.62, 0.55, 0, STEEL, 0, 0, 0.5);
    this.part(parts, new THREE.CylinderGeometry(0.035, 0.035, 0.5, 8), -0.62, 0.55, 0, STEEL, 0, 0, -0.45);
    this.part(parts, new THREE.BoxGeometry(0.08, 0.07, 0.62), 0.62, 0.82, 0, DARK);
    this.part(parts, new THREE.BoxGeometry(0.28, 0.07, 0.16), 0.3, 0.55, 0, STEEL);
    this.part(parts, new THREE.BoxGeometry(0.06, 0.16, 0.06), 0.72, 0.72, 0, RUST);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.geos.push(geo);
    const mesh = new THREE.Mesh(geo, this.bikeMat);
    mesh.castShadow = false; mesh.receiveShadow = true;
    this.bike.add(mesh);
  }

  private buildPad(): THREE.Group {
    const g = new THREE.Group();
    const parts: THREE.BufferGeometry[] = [];
    this.part(parts, new THREE.BoxGeometry(1.6, 0.18, 1.6), 0, 0.09, 0, DARK);
    // Inclined top: one end high, one low, tilted about z so the rider climbs along x.
    this.part(parts, new THREE.BoxGeometry(1.5, 0.12, 1.4), 0, 0.28, 0, RUST, 0, 0, -0.32);
    this.part(parts, new THREE.BoxGeometry(0.1, 0.5, 1.5), -0.7, 0.3, 0, STEEL);
    this.part(parts, new THREE.BoxGeometry(1.6, 0.08, 0.1), 0, 0.38, 0.72, TEAL);
    this.part(parts, new THREE.BoxGeometry(1.6, 0.08, 0.1), 0, 0.38, -0.72, TEAL);
    const geo = mergeGeometries(parts, false);
    parts.forEach((p) => p.dispose());
    if (geo) {
      this.geos.push(geo);
      const mesh = new THREE.Mesh(geo, this.bikeMat);
      mesh.castShadow = false; mesh.receiveShadow = true;
      g.add(mesh);
    }
    g.position.set(CX, 0, CZ);
    return g;
  }

  private buildFlare() {
    const poleGeo = new THREE.CylinderGeometry(0.05, 0.05, 1.5, 8);
    this.geos.push(poleGeo);
    const pole = new THREE.Mesh(poleGeo, this.bikeMat);
    pole.position.set(CX + 3, 0.75, CZ - 3);
    this.group.add(pole);
    const lampGeo = new THREE.SphereGeometry(0.22, 12, 10);
    this.geos.push(lampGeo);
    this.flareLamp = new THREE.Mesh(lampGeo, this.flareMat);
    this.flareLamp.position.set(CX + 3, 1.62, CZ - 3);
    this.group.add(this.flareLamp);
  }

  start() { if (!this.live && !this.disposed) this.beginStunt(); }
  stop() { if (this.live) this.endStunt(); }
  cancel() { this.stop(); }
  abort() { this.stop(); }
  busy() { return this.live; }

  private beginStunt() {
    if (this.live || this.disposed) return;
    this.live = true;
    this.startT = this.game.time;
    this.dur = 60 + Math.random() * 30;
    this.jumps = 0;
    this.lockoutUntil = 0;
    this.hzAcc = 0;
    this.rx = CX - HALF_LANE;
    this.dir = 1;
    this.pauseT = 0;
    this.jumpT = -1;
    this.armed = false;
    this.jumpedPass = false;
    this.rolling = false;
    this.inWindow = false;
    if (this.pad) this.pad.visible = true;
    if (this.lampProp) this.lampProp.visible = true;
    if (this.conesProp) this.conesProp.visible = true;
    this.game.hud.toast('STACK LANE STUNT', 'Flare only while the rider rolls past the pad');
  }

  private endStunt() {
    this.live = false;
    this.jumpT = -1;
    if (this.pad) this.pad.visible = false;
    if (this.lampProp) this.lampProp.visible = false;
    if (this.conesProp) this.conesProp.visible = false;
    this.setHud('');
    this.nextStartAt = this.game.time + 360; // every 6 real minutes
  }

  private flare() {
    if (!this.live || this.disposed || this.game.time < this.lockoutUntil) return;
    if (!this.rolling || !this.inWindow || this.jumpT >= 0) {
      this.lockoutUntil = this.game.time + 10;
      try { this.game.wanted.addHeat(25); } catch { /* wanted optional */ }
      this.game.bus.emit('crime', { kind: 'stunt-flat-flare', heat: 25, position: this.game.player.position.clone() });
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.55 });
      this.game.hud.toast('FLAT FLARE', 'The rider needs the lane lit - 10 seconds off');
      return;
    }
    this.jumpT = 0;
    this.jumpedPass = true;
    this.flareT = 1.2;
    this.jumps++;
    (this.game as any).audio?.play('/assets/audio/kenney-digital-audio/whoosh_001.ogg', { volume: 0.6, position: new THREE.Vector3(CX, 1, CZ) });
    if (this.jumps >= 6) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'stack lane stunt' });
      this.game.hud.toast('STUNT BANKED', `+${PAY.job} dollars`);
      this.endStunt();
    } else {
      this.game.hud.toast('JUMP CUED', `${this.jumps}/6 jumps - flare on the next roll`);
    }
  }

  private missedJump() {
    try { this.game.wanted.addHeat(20); } catch { /* wanted optional */ }
    this.game.bus.emit('crime', { kind: 'stunt-missed-jump', heat: 20, position: this.game.player.position.clone() });
    this.game.hud.toast('MISSED JUMP', 'The rider rolled past unlit - heat rises');
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    if (this.disposed) return;
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const camFar = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 > NEAR * NEAR;
    if (camFar) {
      const p = this.game.player.position;
      this.groupShown = (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 3600;
      this.group.visible = this.groupShown;
      if (this.live && this.game.time - this.startT >= this.dur) this.endStunt();
      return;
    }
    this.group.visible = true;
    this.groupShown = true;
    if (!this.live && this.game.time >= this.nextStartAt) {
      const h = this.game.gfx.timeOfDay;
      if (h >= 11 && h < 20) this.beginStunt(); else this.nextStartAt = this.game.time + 60;
    }
    if (this.live && this.game.time - this.startT >= this.dur) { this.endStunt(); return; }

    // Rider motion: roll the lane, pause at each end.
    let moving = false;
    if (this.live) {
      if (this.pauseT > 0) {
        this.pauseT -= d;
        if (this.pauseT <= 0) this.dir = -this.dir;
      } else {
        this.rx += this.dir * SPEED * d;
        moving = true;
        if (this.rx >= CX + HALF_LANE) { this.rx = CX + HALF_LANE; this.pauseT = 1.2; }
        else if (this.rx <= CX - HALF_LANE) { this.rx = CX - HALF_LANE; this.pauseT = 1.2; }
      }
    }
    // Jump arc.
    let jy = 0;
    if (this.jumpT >= 0) {
      this.jumpT += d / 1.0;
      if (this.jumpT >= 1) this.jumpT = -1;
      else jy = 4 * 1.6 * this.jumpT * (1 - this.jumpT);
    }
    this.bike.position.set(this.rx, jy, CZ);
    this.bike.rotation.z = this.jumpT >= 0 ? -Math.sin(Math.PI * this.jumpT) * 0.35 * this.dir : 0;
    this.bike.rotation.y = this.dir > 0 ? 0 : Math.PI;
    if (this.ped) {
      this.ped.object.position.set(this.rx, jy + 0.85, CZ);
      this.ped.object.rotation.y = this.dir > 0 ? Math.PI / 2 : -Math.PI / 2;
      if ((cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < 14400) this.ped.update(d);
    }
    // Flare glow decay.
    if (this.flareT > 0) {
      this.flareT -= d;
      this.flareMat.emissiveIntensity = 0.15 + Math.max(0, this.flareT) * 4;
    } else if (this.flareMat.emissiveIntensity !== 0.15) {
      this.flareMat.emissiveIntensity = 0.15;
    }

    if (!this.live) { this.setHud(''); return; }
    this.game.frameBlips.push(this.blip);
    // 10 Hz roll check, only while live.
    this.hzAcc += d;
    if (this.hzAcc >= 0.1) {
      this.hzAcc = 0;
      this.rolling = moving && this.pauseT <= 0;
      const wasIn = this.inWindow;
      this.inWindow = Math.abs(this.rx - CX) <= WINDOW;
      if (this.inWindow && !wasIn) { this.armed = true; this.jumpedPass = false; }
      if (!this.inWindow && wasIn && this.armed && !this.jumpedPass) {
        this.armed = false;
        this.missedJump();
      }
      const p = this.game.player.position;
      const near = (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 625 && !this.game.player.vehicle && !this.game.dead;
      const left = Math.max(0, Math.ceil(this.dur - (this.game.time - this.startT)));
      if (this.game.time < this.lockoutUntil) this.setHud(`FLAT - ${Math.ceil(this.lockoutUntil - this.game.time)}s off - ${this.jumps}/6`);
      else if (near && this.rolling && this.inWindow) this.setHud(`FLARE NOW! Rider at the pad - ${this.jumps}/6 - ${left}s`);
      else if (near && this.rolling) this.setHud(`Rider rolling - wait for the pad - ${this.jumps}/6`);
      else if (near) this.setHud(`Rider paused - ${this.jumps}/6 - ${left}s`);
      else this.setHud('');
    }
    if (this.game.player.vehicle || this.game.dead) return;
    const p = this.game.player.position;
    if ((p.x - CX) ** 2 + (p.z - CZ) ** 2 >= 625) return;
    (this.game as any).interact?.offer({
      id: 'rust-docks-stack-lane-stunt', x: CX, y: 1, z: CZ, r: 8, priority: 4, hold: HOLD_S,
      label: this.rolling && this.inWindow ? `Hold - FLARE! Jump ${this.jumps}/6` : `Hold - flare (${this.jumps}/6)`,
      act: () => this.flare(),
    });
  }

  debug() {
    return {
      active: this.live, visible: this.groupShown, jumps: this.jumps, rolling: this.rolling,
      inWindow: this.inWindow, pad: this.pad?.visible ?? false,
      left: this.live ? Math.max(0, Math.round(this.dur - (this.game.time - this.startT))) : 0,
    };
  }

  dispose() {
    this.disposed = true;
    this.live = false;
    this.game.gfx.scene.remove(this.group);
    for (const g of this.geos) g.dispose();
    this.bikeMat.dispose();
    this.flareMat.dispose();
    this.ring.remove();
    this.hud?.remove();
    delete (this.game as any).rustDocksStackLaneStunt;
  }
}

/**
 * S4196 - Downtown film shoot: the shade is the frame.
 * A take only counts while the boom shade crosses the actor, so roll on the
 * shade and never on a call. One offer starts a 150 s shoot; a shade roll
 * pays PAY.petty, a sunlit roll costs 10 s, and six clean takes bank PAY.job.
 * Steel film front, camera crane and boom shade stand on the pavement at
 * (-258, 94), 12 m west of street x = -246; the lanes stay clear.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';

const CX = -258, CZ = 94;
const NEAR = 300;
const JOIN_R = 5;
const NEED_TAKES = 6;
const SHOOT_LEN = 150;
const BOOM_LEN = 4.2, BOOM_SPEED = 0.55, BOOM_SWING = 0.55, COVER_DZ = 1.25;
const ROLL_CD = 1;

export class DowntownFilmShootLive implements System {
  static anchor = { x: CX, z: CZ, r: 45 };

  private group = new THREE.Group();
  private liveGroup = new THREE.Group();
  private ring: InstHandle;
  private blip: Blip = { x: CX, z: CZ, color: '#ffb03a', size: 10 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private actor: CharacterModel | null = null;
  private cars: Vehicle[] = [];
  private boom = new THREE.Group();
  private myGeos: THREE.BufferGeometry[] = [];

  private steelMat = mats.std({ vertexColors: true, roughness: 0.45, metalness: 0.65 });
  private shadeMat = mats.unique({ color: 0xffc36b, emissive: 0xff9a1e, emissiveIntensity: 0.35, roughness: 0.6, transparent: true, opacity: 0.55, side: THREE.DoubleSide });
  private tallyMat = mats.unique({ color: 0x220a0a, emissive: 0xff2a2a, emissiveIntensity: 0.2, roughness: 0.4 });
  private lensMat = mats.uniqueBasic({ color: 0x35e0ff });

  private live = false;
  private shootLeft = 0;
  private elapsed = 0;
  private takes = 0;
  private banked = false;
  private rollCd = 0;
  private covered = true;
  private tallyPulse = -1;

  constructor(private game: Game) {
    (game as any).downtownFilmShootLive = this;
    this.group.name = 'downtown-film-shoot-live';
    this.liveGroup.name = 'downtown-film-shoot-live-live';
    this.liveGroup.visible = false;
    this.group.add(this.liveGroup);
    game.gfx.scene.add(this.group);
    this.build();
    // At rest: only the FILM sign (below) and one ring of at most 3 m.
    // The front, crane, boom, actor and camera car live in liveGroup /
    // spawn only while a shoot runs.
    this.ring = inst.add('ring', { x: CX, y: 0.05, z: CZ, scale: 2.2, color: 0xffb03a, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
  }

  private tint(geo: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
    const n = geo.attributes.position.count;
    const col = new Float32Array(n * 3);
    const r = ((hex >> 16) & 255) / 255, g = ((hex >> 8) & 255) / 255, b = (hex & 255) / 255;
    for (let i = 0; i < n; i++) { col[i * 3] = r; col[i * 3 + 1] = g; col[i * 3 + 2] = b; }
    geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
    return geo;
  }

  private build() {
    props.add(this.group, 'neon', { x: CX + 3.2, y: 3.6, z: CZ, rotY: Math.PI / 2, text: 'FILM', color: 0xffb03a });
    props.add(this.liveGroup, 'lamp', { x: CX + 1.5, z: CZ - 3.5, color: 0xffd98a });
    props.add(this.liveGroup, 'floodlight', { x: CX + 1.5, z: CZ + 4.5, rotY: -Math.PI / 2, color: 0x35e0ff });
    props.add(this.liveGroup, 'stall', { x: CX + 1.9, z: CZ - 3, rotY: Math.PI / 2, text: 'FILM CREW', color: 0xffb03a });
    this.buildFront();
    this.buildBoom();
    this.actor = new CharacterModel(MODELS.woman);
    this.actor.applyLook(randomLook('business', true, () => 0.31));
    this.actor.object.position.set(CX, 0, CZ);
    this.actor.object.rotation.y = Math.PI / 2;
    this.actor.object.visible = false;
    this.actor.whenReady.then(() => this.actor?.play('idle', 0)).catch(() => {});
    this.liveGroup.add(this.actor.object);
  }

  private parkCameraCar() {
    try {
      const kind = 'van' in VEHICLE_SPECS ? 'van' : 'sedan';
      const v = this.game.spawnVehicle(kind, new THREE.Vector3(-256.5, 0.9, CZ), Math.PI / 2, 0x2a6fd8);
      v.input.handbrake = true;
      this.cars.push(v);
    } catch { /* kerb car is dressing only */ }
  }

  // Steel film front (posts, crossbar, amber trim) + fixed camera crane, one merged mesh.
  private buildFront() {
    const parts: THREE.BufferGeometry[] = [];
    const add = (geo: THREE.BufferGeometry, color: number, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0) => {
      geo.rotateX(rx); geo.rotateY(ry); geo.rotateZ(rz); geo.translate(x, y, z);
      parts.push(this.tint(geo.toNonIndexed(), color));
    };
    const fx = CX + 3, steel = 0x3a4048, dark = 0x1c2026, amber = 0xffb03a;
    add(new THREE.BoxGeometry(0.28, 5.2, 0.28), steel, fx, 2.6, CZ - 5);
    add(new THREE.BoxGeometry(0.28, 5.2, 0.28), steel, fx, 2.6, CZ + 5);
    add(new THREE.BoxGeometry(0.28, 0.32, 10.6), steel, fx, 5.05, CZ);
    add(new THREE.BoxGeometry(0.14, 0.14, 10.6), amber, fx + 0.18, 4.82, CZ);
    add(new THREE.BoxGeometry(0.22, 0.18, 10.2), dark, fx, 3.1, CZ);
    add(new THREE.BoxGeometry(0.16, 0.16, 10.2), amber, fx + 0.1, 3.1, CZ);
    add(new THREE.BoxGeometry(0.16, 3.6, 0.16), steel, fx - 0.55, 1.8, CZ - 2.5, 0, 0, 0.7);
    add(new THREE.BoxGeometry(0.16, 3.6, 0.16), steel, fx - 0.55, 1.8, CZ + 2.5, 0, 0, -0.7);
    // Crane base, tripod and camera facing the street (+x).
    const bx = CX - 4, steel2 = 0x23272f;
    add(new THREE.BoxGeometry(1.6, 0.25, 1.6), dark, bx, 0.13, CZ);
    add(new THREE.BoxGeometry(0.14, 2.2, 0.14), steel2, bx + 0.55, 1.05, CZ, 0, 0, 0.45);
    add(new THREE.BoxGeometry(0.14, 2.2, 0.14), steel2, bx - 0.55, 1.05, CZ + 0.55, 0.3, 0, -0.4);
    add(new THREE.BoxGeometry(0.14, 2.2, 0.14), steel2, bx - 0.55, 1.05, CZ - 0.55, -0.3, 0, -0.4);
    add(new THREE.BoxGeometry(0.9, 0.18, 0.9), steel2, bx, 2.05, CZ);
    add(new THREE.BoxGeometry(1.15, 0.55, 0.55), steel2, bx + 0.1, 2.35, CZ);
    add(new THREE.BoxGeometry(0.45, 0.6, 0.65), amber, bx + 0.75, 2.35, CZ);
    add(new THREE.CylinderGeometry(0.17, 0.17, 0.3, 14), steel2, bx + 1.02, 2.35, CZ, 0, 0, Math.PI / 2);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.myGeos.push(geo);
    const mesh = new THREE.Mesh(geo, this.steelMat);
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.liveGroup.add(mesh);
    const tally = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.09, 0.26), this.tallyMat);
    tally.position.set(bx + 0.35, 2.72, CZ);
    tally.castShadow = false;
    this.myGeos.push(tally.geometry);
    this.liveGroup.add(tally);
    const lens = new THREE.Mesh(new THREE.CircleGeometry(0.14, 16).rotateY(Math.PI / 2), this.lensMat);
    lens.position.set(bx + 1.18, 2.35, CZ);
    lens.castShadow = false;
    this.myGeos.push(lens.geometry);
    this.liveGroup.add(lens);
  }

  // Moving boom: pivot above the crane, arm + shade panel that sweeps in z.
  private buildBoom() {
    const parts: THREE.BufferGeometry[] = [];
    const add = (geo: THREE.BufferGeometry, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0) => {
      geo.rotateX(rx); geo.rotateY(ry); geo.rotateZ(rz); geo.translate(x, y, z);
      parts.push(this.tint(geo.toNonIndexed(), 0x2c3138));
    };
    add(new THREE.BoxGeometry(BOOM_LEN, 0.12, 0.12), 0, BOOM_LEN / 2, 0);
    add(new THREE.BoxGeometry(BOOM_LEN * 0.6, 0.08, 0.08), 0, BOOM_LEN * 0.4, -0.5, 0, 0, -0.35);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      this.myGeos.push(geo);
      const arm = new THREE.Mesh(geo, this.steelMat);
      arm.castShadow = false;
      this.boom.add(arm);
    }
    const shade = new THREE.Mesh(new THREE.BoxGeometry(1.8, 0.06, 2.4), this.shadeMat);
    shade.position.set(BOOM_LEN, -0.75, 0);
    shade.castShadow = false;
    this.myGeos.push(shade.geometry);
    this.boom.add(shade);
    const mic = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.06, 0.9), this.steelMat);
    mic.position.set(BOOM_LEN - 0.6, -0.25, 0.7);
    this.myGeos.push(mic.geometry);
    this.boom.add(mic);
    this.boom.position.set(CX - 4, 3.4, CZ);
    this.boom.visible = false;
    this.liveGroup.add(this.boom);
  }

  start() { if (!this.disposed && !this.live) this.beginShoot(); }
  stop() { this.endShoot(); }
  busy(): boolean { return this.live; }

  private beginShoot() {
    if (this.live) this.endShoot();
    this.live = true;
    this.shootLeft = SHOOT_LEN;
    this.elapsed = 0;
    this.takes = 0;
    this.banked = false;
    this.rollCd = 0;
    this.liveGroup.visible = true;
    this.parkCameraCar();
    this.boom.visible = true;
    if (this.actor) this.actor.object.visible = true;
    this.game.bus.emit('mission', { kind: 'start', id: 'downtown-film-shoot-live', text: 'Roll only while the shade covers the actor' });
    this.game.hud.toast('FILM SHOOT!', `Roll on the shade - 6 clean takes pay ${PAY.job} dollars`);
  }

  private endShoot() {
    if (!this.live) return;
    this.live = false;
    this.liveGroup.visible = false;
    this.boom.visible = false;
    this.boom.rotation.y = 0;
    this.covered = true;
    if (this.actor) this.actor.object.visible = false;
    for (const v of this.cars) if (!v.destroyed && this.game.player.vehicle !== v) { try { this.game.removeVehicle(v); } catch { /* already gone */ } }
    this.cars.length = 0;
    this.setHud('');
  }

  private roll() {
    if (!this.live || this.rollCd > 0) return;
    this.rollCd = ROLL_CD;
    if (!this.covered) {
      this.shootLeft = Math.max(0, this.shootLeft - 10);
      this.game.hud.toast('SUNLIT ROLL!', 'The shade missed the actor - 10 s off the shoot');
      try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.4, position: new THREE.Vector3(CX, 1.2, CZ) }); } catch { /* audio optional */ }
      if (this.shootLeft <= 0) this.endShoot();
      return;
    }
    this.takes++;
    this.game.bus.emit('cash', { amount: PAY.petty, reason: 'shade take rolled' });
    this.game.hud.toast('TAKE IT!', `Shade on the actor - +${PAY.petty} dollars - ${this.takes}/${NEED_TAKES}`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1.2, CZ) }); } catch { /* audio optional */ }
    if (this.takes >= NEED_TAKES && !this.banked) {
      this.banked = true;
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'six clean shade takes' });
      this.game.hud.toast('SHOOT BANKED!', `Six clean takes - +${PAY.job} dollars`);
      this.game.bus.emit('mission', { kind: 'pass', id: 'downtown-film-shoot-live' });
      this.endShoot();
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    if (this.disposed) return;
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const camD2 = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2;
    this.group.visible = camD2 <= NEAR * NEAR;
    if (camD2 > NEAR * NEAR) return;
    if (this.live && camD2 < 120 * 120 && this.actor) this.actor.update(d);
    if (!this.live) {
      this.setHud('');
      const p = this.game.player.position;
      if (!this.game.player.vehicle && !this.game.dead && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < JOIN_R * JOIN_R) {
        (this.game as any).interact?.offer({
          id: 'downtown-film-shoot-live-start', x: CX, y: 1, z: CZ, r: JOIN_R, priority: 6,
          label: `Start the shoot - ${NEED_TAKES} shade takes, ${SHOOT_LEN}s`,
          act: () => this.start(),
        });
      }
      return;
    }
    this.elapsed += d;
    const yaw = Math.sin(this.elapsed * BOOM_SPEED) * BOOM_SWING;
    this.boom.rotation.y = yaw;
    this.covered = Math.abs(Math.sin(yaw) * BOOM_LEN) < COVER_DZ;
    const pulse = this.covered ? 2.2 + Math.sin(this.game.time * 10) * 0.9 : 0.35;
    if (Math.abs(pulse - this.tallyPulse) > 0.05) { this.tallyPulse = pulse; this.tallyMat.emissiveIntensity = pulse; }
    this.shootLeft -= d;
    this.rollCd = Math.max(0, this.rollCd - d);
    this.game.frameBlips.push(this.blip);
    if (this.shootLeft <= 0) { this.endShoot(); return; }
    const p = this.game.player.position;
    const nearSpot = (p.x - CX) ** 2 + (p.z - CZ) ** 2 < JOIN_R * JOIN_R;
    if (nearSpot && !this.game.player.vehicle && !this.game.dead && this.rollCd <= 0) {
      (this.game as any).interact?.offer({
        id: 'downtown-film-shoot-live-roll', x: CX, y: 1, z: CZ, r: JOIN_R, priority: 6,
        label: this.covered
          ? `ROLL - shade on the actor, +${PAY.petty} dollars (${this.takes}/${NEED_TAKES})`
          : `Roll in sun - 10 s (${this.takes}/${NEED_TAKES})`,
        act: () => this.roll(),
      });
    }
    this.setHud(nearSpot
      ? `${this.covered ? 'SHADE ON ACTOR - roll now' : 'Shade off - wait'} - takes ${this.takes}/${NEED_TAKES}, ${Math.ceil(this.shootLeft)} s`
      : `FILM SHOOT - takes ${this.takes}/${NEED_TAKES}, ${Math.ceil(this.shootLeft)} s`);
  }

  debug() {
    return {
      active: this.live, visible: this.group.visible,
      covered: this.covered, shootLeft: Math.max(0, Math.round(this.shootLeft)),
      takes: this.takes, banked: this.banked, actor: !!this.actor,
    };
  }

  dispose() {
    this.disposed = true;
    this.endShoot();
    for (const v of this.cars) if (!v.destroyed && this.game.player.vehicle !== v) { try { this.game.removeVehicle(v); } catch { /* already gone */ } }
    this.cars.length = 0;
    this.hud?.remove();
    this.ring.remove();
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    this.shadeMat.dispose(); this.tallyMat.dispose(); this.lensMat.dispose();
    delete (this.game as any).downtownFilmShootLive;
  }
}

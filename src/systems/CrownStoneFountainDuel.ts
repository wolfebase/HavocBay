/**
 * S4245 - Crown Stone Fountain Duel at (70, 30), pavement west of street x = 82.
 * The fun is: the rival is the duel - your jet only wins while the rival ped
 * turns away, so you beat his glance, not his jet. One offer starts a
 * 150-second Blind Jet duel for PAY.petty. Tap to fire only while he faces
 * away: a watched shot costs 10 s and adds 10 heat. Six clean jets pay PAY.job.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';
import type { Vehicle } from '../entities/Vehicle';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = 70, CZ = 30;
const NEAR = 300;
const DURATION = 150;
const WIN_FIRES = 6;
const WATCH_YAW = -Math.PI / 2; // rival looks west, at the player
const AWAY_YAW = Math.PI / 2; // rival turns east, back to the player
const NORTH_Z = 27.8, SOUTH_Z = 32.2; // the two jet arms
const JET_X = 65.3;

function angDiff(a: number, b: number): number {
  return Math.atan2(Math.sin(a - b), Math.cos(a - b));
}

export class CrownStoneFountainDuel implements System {
  static anchor = { x: CX, z: CZ, r: 40 };
  private group = new THREE.Group();
  private hud: HTMLDivElement | null = null; private lastHud = '';
  private disposed = false;
  private active = false;
  private timeLeft = 0;
  private hits = 0; private watchedShots = 0;
  private fireCd = 0; private flash = 0;
  // Rival glance cycle: he watches, turns away, turns back.
  private away = false; private phaseLeft = 3; private turnT = 1;
  private fromYaw = WATCH_YAW; private toYaw = WATCH_YAW; private yaw = WATCH_YAW;
  private ring!: InstHandle; private playerBeam!: InstHandle; private rivalBeam!: InstHandle;
  private stoneGeo: THREE.BufferGeometry | null = null;
  private goldGeo: THREE.BufferGeometry | null = null;
  private lampMat = mats.unique({ color: 0x223322, emissive: 0x2ee6a8, emissiveIntensity: 1.4, roughness: 0.4 });
  private rival: CharacterModel | null = null;
  private car: Vehicle | null = null;
  private blip: Blip = { x: CX, z: CZ, color: '#ffc83d', size: 8 };

  constructor(private game: Game) {
    (game as any).crownStoneFountainDuel = this;
    this.group.name = 'crown-stone-fountain-duel';
    this.game.gfx.scene.add(this.group);
    this.build();
    this.rival = new CharacterModel(MODELS.man);
    this.rival.applyLook(randomLook('worker', false, () => 0.41));
    this.rival.object.position.set(67.4, 0, CZ);
    this.rival.object.rotation.y = WATCH_YAW;
    this.rival.whenReady.then(() => this.rival?.play('idle', 0)).catch(() => {});
    this.group.add(this.rival.object);
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 2.5, color: 0xffc83d, owner: this.group });
    this.playerBeam = inst.add('beam', { x: JET_X, y: 0, z: NORTH_Z, sx: 0.24, sy: 3.4, sz: 0.24, color: 0x2ee6a8, owner: this.group, visible: false });
    this.rivalBeam = inst.add('beam', { x: JET_X, y: 0, z: SOUTH_Z, sx: 0.24, sy: 3.4, sz: 0.24, color: 0xff9f2e, owner: this.group, visible: false });
    this.spawnCar();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffe9a8;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
  }

  private build() {
    // One merged stone mesh: duel front, plinth, cornice and both jet arms.
    const stone: THREE.BufferGeometry[] = [];
    const add = (parts: THREE.BufferGeometry[], g: THREE.BufferGeometry, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0) => {
      if (rx) g.rotateX(rx); if (ry) g.rotateY(ry); if (rz) g.rotateZ(rz);
      g.toNonIndexed().translate(x, y, z); parts.push(g);
    };
    add(stone, new THREE.BoxGeometry(2.4, 0.35, 8.4), 69.2, 0.18, CZ); // plinth
    add(stone, new THREE.BoxGeometry(0.6, 2.4, 8), 69.2, 1.55, CZ); // front wall, face west
    add(stone, new THREE.BoxGeometry(1.1, 0.28, 8.6), 69.2, 2.82, CZ); // cornice
    add(stone, new THREE.BoxGeometry(0.9, 2.1, 0.7), 69.2, 1.45, 26.9); // pilasters
    add(stone, new THREE.BoxGeometry(0.9, 2.1, 0.7), 69.2, 1.45, 33.1);
    add(stone, new THREE.BoxGeometry(0.18, 1.6, 2.6), 68.88, 1.5, CZ); // shallow recess
    for (const z of [NORTH_Z, SOUTH_Z]) {
      add(stone, new THREE.BoxGeometry(3.2, 0.28, 0.28), 66.9, 1.05, z); // jet arm
      add(stone, new THREE.BoxGeometry(0.28, 1.05, 0.28), 68.3, 0.53, z); // support leg
      add(stone, new THREE.CylinderGeometry(0.12, 0.15, 0.65, 8), JET_X, 1.42, z); // nozzle
      add(stone, new THREE.BoxGeometry(0.3, 0.9, 0.3), JET_X, 0.45, z); // nozzle stand
    }
    add(stone, new THREE.CylinderGeometry(0.06, 0.08, 2.4, 6), 68.7, 1.2, 26.2); // front lamp pole
    const stoneMesh = this.merge(stone, mats.std({ color: 0x9a9aa2, roughness: 0.85 }));
    if (stoneMesh) { this.stoneGeo = stoneMesh.geometry; this.group.add(stoneMesh); }
    // One merged gold mesh: sign backplate, trims and nozzle tips.
    const gold: THREE.BufferGeometry[] = [];
    add(gold, new THREE.BoxGeometry(0.2, 1.4, 3.4), 68.8, 3.9, CZ); // DUEL board
    add(gold, new THREE.BoxGeometry(0.9, 0.14, 8.2), 69.2, 0.42, CZ); // plinth trim
    add(gold, new THREE.BoxGeometry(0.7, 0.14, 8.2), 69.2, 2.68, CZ); // cornice trim
    for (const z of [NORTH_Z, SOUTH_Z]) add(gold, new THREE.CylinderGeometry(0.15, 0.15, 0.16, 8), JET_X, 1.78, z);
    const goldMesh = this.merge(gold, mats.std({ color: 0xc9a227, roughness: 0.35, metalness: 0.8 }));
    if (goldMesh) { this.goldGeo = goldMesh.geometry; this.group.add(goldMesh); }
    const orb = new THREE.Mesh(new THREE.SphereGeometry(0.22, 10, 8), this.lampMat);
    orb.position.set(68.7, 2.55, 26.2); orb.castShadow = false;
    this.group.add(orb); this.orb = orb;
    // Exactly six PropKit props, all off the road (x = 82).
    props.add(this.group, 'neon', { x: 68.6, y: 3.9, z: CZ, rotY: -Math.PI / 2, text: 'DUEL', color: 0xffc83d });
    props.add(this.group, 'lamp', { x: 66.5, z: 35.6 });
    props.add(this.group, 'floodlight', { x: 72.5, z: 24.8, rotY: Math.PI });
    props.add(this.group, 'cones', { x: 65, z: 35.2, rotY: Math.PI / 2 });
    props.add(this.group, 'crates', { x: 67, z: 25.2 });
    props.add(this.group, 'barrier', { x: 68, z: 24.9, rotY: Math.PI / 2 });
  }

  private orb: THREE.Mesh | null = null;

  private merge(parts: THREE.BufferGeometry[], mat: THREE.Material): THREE.Mesh | null {
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return null;
    const mesh = new THREE.Mesh(geo, mat);
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    return mesh;
  }

  private spawnCar() {
    try {
      this.car = this.game.spawnVehicle('sedan', new THREE.Vector3(75.4, 0.9, CZ), 0, 0x1f7a4d);
      this.car.input.handbrake = true; this.car.input.throttle = 0; this.car.input.steer = 0;
    } catch { this.car = null; }
  }

  private clearCar() {
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) {
      try { this.game.removeVehicle(this.car); } catch { /* gone */ }
    }
    this.car = null;
  }

  busy(): boolean { return this.active; }

  start() {
    if (this.disposed || this.active || this.game.dead) return;
    if (!charge(this.game, PAY.petty, 'blind jet duel entry')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars to enter the duel`); return;
    }
    this.active = true; this.timeLeft = DURATION;
    this.hits = 0; this.watchedShots = 0; this.fireCd = 0; this.flash = 0;
    this.away = false; this.phaseLeft = 2.5; this.turnT = 1; this.fromYaw = this.yaw; this.toYaw = WATCH_YAW;
    this.game.bus.emit('mission', { kind: 'start', id: 'crown-stone-fountain-duel', text: 'Blind Jet duel - fire only while the rival turns away' });
    this.game.hud.toast('BLIND JET DUEL', `Fire only while the rival turns away. ${WIN_FIRES} clean jets pay ${PAY.job} dollars`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
  }

  stop() { if (this.active) this.end(false, 'Duel called off'); }

  private end(won: boolean, why: string) {
    if (!this.active) return;
    this.active = false;
    this.playerBeam.setVisible(false); this.rivalBeam.setVisible(false);
    this.setHud('');
    if (won) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'blind jet duel - six clean jets' });
      this.game.hud.toast('DUEL BANKED', `Six clean jets - +${PAY.job} dollars`);
      this.game.bus.emit('mission', { kind: 'pass', id: 'crown-stone-fountain-duel' });
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
    } else {
      this.game.hud.toast('DUEL OVER', why);
      this.game.bus.emit('mission', { kind: 'fail', id: 'crown-stone-fountain-duel' });
    }
  }

  private facingAway(): boolean { return Math.abs(angDiff(this.yaw, AWAY_YAW)) < 0.6; }
  private facingPlayer(): boolean { return Math.abs(angDiff(this.yaw, WATCH_YAW)) < 0.6; }

  private fire() {
    if (!this.active || this.fireCd > 0 || this.game.dead) return;
    this.fireCd = 0.6; this.flash = 0.5;
    if (this.facingAway()) {
      this.playerBeam.setColor(0x2ee6a8);
      this.hits++;
      this.game.hud.toast('CLEAN JET!', `${this.hits}/${WIN_FIRES} - rival was looking away`);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/splash_001.ogg', { volume: 0.6, position: new THREE.Vector3(JET_X, 1, NORTH_Z) });
      if (this.hits >= WIN_FIRES) this.end(true, '');
    } else {
      this.playerBeam.setColor(0xff9f2e);
      this.watchedShots++;
      this.timeLeft = Math.max(0, this.timeLeft - 10);
      try { this.game.wanted.addHeat(10); } catch { /* wanted optional */ }
      this.game.hud.toast('WATCHED SHOT!', '10 seconds lost and heat added - wait for his back');
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5, position: new THREE.Vector3(JET_X, 1, NORTH_Z) });
    }
  }

  private stepRival(d: number) {
    // Glance cycle: watch 2.5-4.5 s, turn away for 2.2-3.6 s, then turn back.
    if (this.turnT < 1) {
      this.turnT = Math.min(1, this.turnT + d / 0.45);
      const e = this.turnT * this.turnT * (3 - 2 * this.turnT);
      this.yaw = this.fromYaw + angDiff(this.toYaw, this.fromYaw) * e;
    } else {
      this.phaseLeft -= d;
      if (this.phaseLeft <= 0) {
        this.away = !this.away;
        this.fromYaw = this.yaw; this.toYaw = this.away ? AWAY_YAW : WATCH_YAW; this.turnT = 0;
        this.phaseLeft = this.away ? 2.2 + Math.random() * 1.4 : 2.5 + Math.random() * 2;
      }
    }
    if (this.rival) {
      this.rival.object.rotation.y = this.yaw;
      this.rival.update(d);
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    if (this.disposed) return;
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    if ((cam.x - CX) ** 2 + (cam.z - CZ) ** 2 > NEAR * NEAR) { this.group.visible = false; this.setHud(''); return; }
    this.group.visible = true;
    // One moving thing at rest too: the rival's glance and the front lamp pulse.
    this.stepRival(d);
    this.lampMat.emissiveIntensity = 1.1 + Math.sin(this.game.time * 3) * 0.7 + (this.active && this.facingAway() ? 0.8 : 0);
    const p = this.game.player.position;
    const nearDuel = (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 49 && !this.game.player.vehicle && !this.game.dead;
    if (!this.active) {
      this.playerBeam.setVisible(false); this.rivalBeam.setVisible(false);
      if (nearDuel) {
        (this.game as any).interact?.offer({
          id: 'crown-blind-jet-start', x: CX, y: 1, z: CZ, r: 7, priority: 3,
          label: `Blind Jet Duel - ${PAY.petty} dollars in, ${WIN_FIRES} clean jets pay ${PAY.job}`,
          act: () => this.start(),
        });
        this.setHud(`BLIND JET DUEL - tap to enter for ${PAY.petty}, fire only when the rival turns away`);
      } else this.setHud('');
      return;
    }
    this.game.frameBlips.push(this.blip);
    this.timeLeft -= d;
    this.fireCd = Math.max(0, this.fireCd - d);
    this.flash = Math.max(0, this.flash - d);
    this.playerBeam.setVisible(this.flash > 0);
    this.rivalBeam.setVisible(this.facingPlayer());
    if (this.timeLeft <= 0) { this.end(false, this.hits > 0 ? `Time up - ${this.hits} clean jets` : 'Time up - no clean jets'); return; }
    if (nearDuel) {
      (this.game as any).interact?.offer({
        id: 'crown-blind-jet-fire', x: CX, y: 1, z: CZ, r: 7, priority: 4,
        label: this.facingAway() ? 'FIRE YOUR JET - RIVAL BLIND!' : 'FIRE - RIVAL WATCHING (costs 10s, heat)',
        act: () => this.fire(),
      });
    }
    this.setHud(`BLIND JET ${this.hits}/${WIN_FIRES} - ${Math.ceil(this.timeLeft)}s - ${this.facingAway() ? 'RIVAL BLIND - FIRE!' : 'RIVAL WATCHING - WAIT'}`);
  }

  debug() {
    return { active: this.active, visible: this.group.visible, hits: this.hits, watchedShots: this.watchedShots, timeLeft: Math.max(0, Math.ceil(this.timeLeft)), blind: this.facingAway(), car: !!this.car };
  }

  dispose() {
    this.disposed = true; this.active = false;
    this.clearCar();
    this.ring.remove(); this.playerBeam.remove(); this.rivalBeam.remove();
    this.stoneGeo?.dispose(); this.stoneGeo = null;
    this.goldGeo?.dispose(); this.goldGeo = null;
    this.orb?.geometry.dispose(); this.orb = null;
    this.lampMat.dispose();
    this.rival = null;
    this.game.gfx.scene.remove(this.group);
    this.hud?.remove();
    delete (this.game as any).crownStoneFountainDuel;
  }
}

/**
 * S3409 - Crown Heights: a siren chase tears down the north row.
 * The chase is the clock: a stolen car and a cop car race north (+z) down
 * street x = -164 on their own. Step onto the pavement at (-176, -364) and
 * hold to join only while the two cars are level - a level join pays
 * PAY.petty, joining while one car is ahead costs 10 s of chase. Six level
 * joins bank PAY.job and wave the stolen car on (heat). A chase auto-starts
 * every 5 real minutes and lasts 60-90 s; cars live on the street only.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = -176, CZ = -364;
const NEAR = 300;
const STOLEN_X = -167.2, COP_X = -160.8;
const START_Z = -380, COP_START_Z = -405, END_Z = -150;
const LEVEL_TOL = 4.5;
const JOIN_R = 4.5, JOIN_HOLD = 1, JOIN_CD = 2.5;
const NEED_JOINS = 6;
const FIRST_DELAY = 8, REPEAT_DELAY = 300;

function tint(geo: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const g = geo.toNonIndexed();
  const c = new THREE.Color(hex);
  const n = g.getAttribute('position').count;
  const arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return g;
}

export class CrownNorthChasePast implements System {
  static anchor = { x: CX, z: CZ, r: 40 };

  private group = new THREE.Group();
  private liveGroup = new THREE.Group();
  private stoneMesh: THREE.Mesh | null = null;
  private ring: InstHandle;
  private blip: Blip = { x: CX, z: CZ, color: '#35e0ff', size: 10 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;

  private stolen: Vehicle | null = null;
  private cop: Vehicle | null = null;
  private peds: CharacterModel[] = [];

  private live = false;
  private chaseT = 0;
  private chaseLeft = 0;
  private nextChaseIn = FIRST_DELAY;
  private tickAcc = 0;
  private joinCd = 0;
  private levelJoins = 0;
  private banked = false;
  private boostT = 0;

  constructor(private game: Game) {
    (game as any).crownNorthChasePast = this;
    this.group.name = 'crown-north-chase-past';
    this.liveGroup.name = 'crown-north-chase-past-live';
    this.liveGroup.visible = false;
    game.gfx.scene.add(this.group, this.liveGroup);
    this.build();
    this.ring = inst.add('ring', { x: CX, y: 0.05, z: CZ, scale: 2.5, color: 0x35e0ff, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#7df3ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
  }

  private build() {
    props.add(this.group, 'neon', { x: CX, y: 3.4, z: CZ + 0.5, rotY: Math.PI / 2, text: 'CHASE', color: 0x35e0ff });
    props.add(this.liveGroup, 'lamp', { x: CX - 5, z: CZ + 0.2, color: 0xffd98a });
    props.add(this.liveGroup, 'floodlight', { x: CX + 2, z: CZ + 0.2, rotY: Math.PI / 2, color: 0x35e0ff });
    props.add(this.liveGroup, 'bench', { x: CX - 1, z: CZ + 1.2, rotY: Math.PI / 2, color: 0x35e0ff });
    this.buildStone();
    const spots: [number, number, boolean][] = [[CX - 3, CZ + 0.6, false], [CX + 3.5, CZ + 0.4, true]];
    for (let i = 0; i < spots.length; i++) {
      const m = new CharacterModel(MODELS[i % 2 ? 'woman' : 'man']);
      m.applyLook(randomLook(i % 2 ? 'gang' : 'worker', spots[i][2], () => 0.2 + i * 0.17));
      m.object.position.set(spots[i][0], 0, spots[i][1]);
      m.object.rotation.y = Math.PI / 2;
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.liveGroup.add(m.object);
      this.peds.push(m);
    }
  }

  private buildStone() {
    const parts: THREE.BufferGeometry[] = [];
    for (let i = 0; i < 5; i++) {
      parts.push(tint(new THREE.BoxGeometry(0.22, 0.95, 0.22), 0x9aa39b).translate(CX - 1.6, 0.48, CZ - 7.5 + i * 3.75));
      parts.push(tint(new THREE.BoxGeometry(0.34, 0.12, 0.34), 0xd2a63a).translate(CX - 1.6, 1.0, CZ - 7.5 + i * 3.75));
    }
    parts.push(tint(new THREE.BoxGeometry(0.18, 0.14, 15.2), 0x9aa39b).translate(CX - 1.6, 0.65, CZ));
    parts.push(tint(new THREE.BoxGeometry(2.4, 0.55, 3.2), 0x6d7a68).translate(CX + 3.4, 0.28, CZ - 4.5));
    parts.push(tint(new THREE.BoxGeometry(2.5, 0.1, 3.3), 0xd2a63a).translate(CX + 3.4, 0.61, CZ - 4.5));
    parts.push(tint(new THREE.BoxGeometry(2.4, 0.55, 3.2), 0x6d7a68).translate(CX - 4.6, 0.28, CZ + 4.5));
    parts.push(tint(new THREE.BoxGeometry(2.5, 0.1, 3.3), 0x35e0ff).translate(CX - 4.6, 0.61, CZ + 4.5));
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.8 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.stoneMesh = mesh;
    this.liveGroup.add(mesh);
  }

  start() {
    if (this.disposed || this.live) return;
    this.beginChase();
  }

  stop() { this.endChase(); }

  busy(): boolean { return this.live; }

  private beginChase() {
    if (this.stolen || this.cop) this.endChase();
    try {
      const stolenKind = 'sports' in VEHICLE_SPECS ? 'sports' : 'sedan';
      const copKind = 'police' in VEHICLE_SPECS ? 'police' : 'sedan';
      this.stolen = this.game.spawnVehicle(stolenKind, new THREE.Vector3(STOLEN_X, 0.9, START_Z), 0, 0xd8121f);
      this.cop = this.game.spawnVehicle(copKind, new THREE.Vector3(COP_X, 0.9, COP_START_Z), 0, 0x2244cc);
    } catch { this.stolen = null; this.cop = null; return; }
    if (!this.stolen || !this.cop) { this.endChase(); return; }
    for (const v of [this.stolen, this.cop]) {
      v.driver = 'ai';
      v.input.handbrake = false; v.input.throttle = 0; v.input.steer = 0;
      v.headlightsOn = true;
    }
    this.live = true;
    this.liveGroup.visible = true;
    this.chaseT = 0;
    this.chaseLeft = 60 + Math.floor(Math.random() * 31);
    this.levelJoins = 0;
    this.banked = false;
    this.joinCd = 0;
    this.tickAcc = 0;
    this.boostT = 0;
    this.game.hud.toast('SIREN CHASE!', 'Cop and stolen car tear past - join while they are level');
  }

  private endChase() {
    if (!this.live && !this.stolen && !this.cop) return;
    for (const v of [this.stolen, this.cop]) {
      if (!v || v.destroyed || this.game.player.vehicle === v) continue;
      try { v.input.throttle = 0; v.input.steer = 0; v.input.handbrake = true; this.game.removeVehicle(v); } catch { /* gone */ }
    }
    this.stolen = null; this.cop = null;
    this.liveGroup.visible = false;
    if (this.live) {
      this.live = false;
      this.nextChaseIn = REPEAT_DELAY;
      this.setHud('');
    }
  }

  private steerLane(v: Vehicle, laneX: number) {
    const dx = laneX - v.position.x, dz = 20;
    const off = Math.atan2(dx, dz) - v.yaw;
    v.input.steer = Math.max(-1, Math.min(1, -Math.atan2(Math.sin(off), Math.cos(off)) * 1.6));
    v.input.handbrake = false;
  }

  private driveTick() {
    const s = this.stolen, c = this.cop;
    if (!s || !c || s.destroyed || c.destroyed) { this.endChase(); return; }
    const top = this.boostT > 0 ? 12.5 : 10.5;
    this.steerLane(s, STOLEN_X);
    s.input.throttle = Math.abs(s.speed) < top ? 0.9 : Math.abs(s.speed) > top + 1 ? -0.3 : 0.35;
    const desiredGap = 9 * Math.sin(this.chaseT * (Math.PI * 2 / 14));
    const err = (s.position.z - desiredGap) - c.position.z;
    this.steerLane(c, COP_X);
    c.input.throttle = err > 4 ? 1 : err < -4 ? -0.7 : Math.abs(c.speed) < Math.abs(s.speed) ? 0.6 : 0.15;
  }

  private isLevel(): boolean {
    if (!this.stolen || !this.cop || this.stolen.destroyed || this.cop.destroyed) return false;
    return Math.abs(this.stolen.position.z - this.cop.position.z) <= LEVEL_TOL;
  }

  private join() {
    if (!this.live || this.joinCd > 0) return;
    this.joinCd = JOIN_CD;
    if (this.isLevel()) {
      this.levelJoins++;
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'crown north chase level join' });
      if (this.levelJoins >= NEED_JOINS && !this.banked) {
        this.banked = true;
        this.boostT = 6;
        this.game.bus.emit('cash', { amount: PAY.job, reason: 'crown north chase banked' });
        try { this.game.wanted?.addHeat(40); } catch { /* heat optional */ }
        this.game.hud.toast('CHASE BANKED!', `+${PAY.job} dollars - you waved the stolen car on`);
        return;
      }
      this.game.hud.toast('LEVEL JOIN!', `+${PAY.petty} dollars - ${this.levelJoins}/${NEED_JOINS} joins`);
    } else {
      this.chaseLeft = Math.max(0, this.chaseLeft - 10);
      this.game.hud.toast('ONE CAR AHEAD', 'Bad timing - 10 s off the chase');
      if (this.chaseLeft <= 0) this.endChase();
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
    const near = camD2 <= NEAR * NEAR;
    this.group.visible = near;
    this.liveGroup.visible = near && this.live;
    if (!near) return;
    if (this.live && camD2 < 120 * 120) for (const m of this.peds) m.update(d);

    const p = this.game.player.position;
    const nearSpot = (p.x - CX) ** 2 + (p.z - CZ) ** 2 < JOIN_R * JOIN_R;

    if (!this.live) {
      this.nextChaseIn -= d;
      if (this.nextChaseIn <= 0 && !this.game.dead) this.beginChase();
      this.setHud(nearSpot ? `NEXT SIREN CHASE - ${Math.ceil(Math.max(0, this.nextChaseIn))} s` : '');
      return;
    }
    this.chaseT += d;
    this.chaseLeft -= d;
    this.boostT = Math.max(0, this.boostT - d);
    this.joinCd = Math.max(0, this.joinCd - d);
    this.game.frameBlips.push(this.blip);
    if (this.chaseLeft <= 0 || (this.stolen && this.stolen.position.z > END_Z && this.cop && this.cop.position.z > END_Z)) {
      this.endChase();
      return;
    }
    this.tickAcc += d;
    if (this.tickAcc >= 0.1) {
      this.tickAcc = 0;
      this.driveTick();
    }
    if (nearSpot && !this.game.player.vehicle && !this.game.dead && this.joinCd <= 0) {
      const level = this.isLevel();
      (this.game as any).interact?.offer({
        id: 'crown-north-chase-past-join', x: CX, y: 1, z: CZ, r: JOIN_R, priority: 6, hold: JOIN_HOLD,
        label: level ? `Join the chase - cars level, hold, +${PAY.petty} dollars (${this.levelJoins}/${NEED_JOINS})`
          : `Join the chase - one car is ahead, hold, -10 s`,
        act: () => this.join(),
      });
    }
    if (nearSpot) {
      this.setHud(this.isLevel() ? `CARS LEVEL - hold to join, +${PAY.petty} (${this.levelJoins}/${NEED_JOINS})`
        : `CHASE LIVE - ${Math.ceil(this.chaseLeft)} s, wait for level`);
    } else {
      this.setHud(`CHASE PAST - ${Math.ceil(this.chaseLeft)} s`);
    }
  }

  debug() {
    return {
      active: this.live, visible: this.group.visible,
      chaseLeft: Math.max(0, Math.round(this.chaseLeft)),
      level: this.isLevel(), levelJoins: this.levelJoins,
      gap: this.stolen && this.cop ? Math.round(this.stolen.position.z - this.cop.position.z) : 0,
    };
  }

  dispose() {
    this.disposed = true;
    this.endChase();
    this.hud?.remove();
    this.ring.remove();
    this.game.gfx.scene.remove(this.group, this.liveGroup);
    this.stoneMesh?.geometry.dispose();
    delete (this.game as any).crownNorthChasePast;
  }
}

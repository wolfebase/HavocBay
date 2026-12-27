/**
 * S3385 - Rust Docks: a siren chase tears down the quay road.
 * The chase is the clock: a stolen car and a cop car race north along the
 * x = -492 street on their own. Step onto the pavement at (-480, -152) and
 * hold to join only while the two cars are level - a level join pays
 * PAY.petty, joining while one car is ahead costs 10 s of chase. Six level
 * joins bank PAY.job and wave the stolen car on (heat). A chase auto-starts
 * every 5 real minutes and lasts 60-90 s; cars live on the street only,
 * the scene stands on the pavement, lanes stay free.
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

const CX = -480, CZ = -152;
const NEAR = 300;
const STOLEN_X = -495.2, COP_X = -488.8;
const START_Z = -280, COP_START_Z = -305, END_Z = 380;
const LEVEL_TOL = 4.5;
const JOIN_R = 4.5, JOIN_HOLD = 1, JOIN_CD = 2.5;
const NEED_JOINS = 6;
const FIRST_DELAY = 6, REPEAT_DELAY = 300;

function tint(geo: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const g = geo.toNonIndexed();
  const c = new THREE.Color(hex);
  const n = g.getAttribute('position').count;
  const arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return g;
}

export class RustDocksChasePast implements System {
  static anchor = { x: CX, z: CZ, r: 40 };

  private group = new THREE.Group();
  private railMesh: THREE.Mesh | null = null;
  private ring: InstHandle;
  private blip: Blip = { x: CX, z: CZ, color: '#2fd8c8', size: 10 };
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
    (game as any).rustDocksChasePast = this;
    this.group.name = 'rust-docks-chase-past';
    game.gfx.scene.add(this.group);
    this.build();
    this.ring = inst.add('ring', { x: CX, y: 0.05, z: CZ, scale: 2.2, color: 0xffb23f, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
  }

  private build() {
    props.add(this.group, 'neon', { x: CX, y: 3.4, z: CZ + 0.6, rotY: -Math.PI / 2, text: 'CHASE', color: 0x2fd8c8 });
    props.add(this.group, 'lamp', { x: CX - 0.5, z: CZ, color: 0xffd98a });
    props.add(this.group, 'floodlight', { x: CX - 0.5, z: CZ + 6.5, rotY: Math.PI / 2, color: 0x2fd8c8 });
    this.buildRailing();
    const spots: [number, number, boolean][] = [[CX + 1.2, CZ - 2.6, false], [CX + 1.2, CZ + 2.8, true]];
    for (let i = 0; i < spots.length; i++) {
      const m = new CharacterModel(MODELS[i % 2 ? 'woman' : 'man']);
      m.applyLook(randomLook(i % 2 ? 'gang' : 'worker', spots[i][2], () => 0.2 + i * 0.17));
      m.object.position.set(spots[i][0], 0, spots[i][1]);
      m.object.rotation.y = -Math.PI / 2;
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.group.add(m.object);
      this.peds.push(m);
    }
  }

  private buildRailing() {
    const parts: THREE.BufferGeometry[] = [];
    for (let i = 0; i < 5; i++) {
      parts.push(tint(new THREE.BoxGeometry(0.18, 1.1, 0.18), 0x8a6a4a).translate(CX - 2.5, 0.55, CZ - 7.5 + i * 3.75));
      parts.push(tint(new THREE.BoxGeometry(0.14, 0.5, 0.14), 0x2fd8c8).translate(CX - 2.5, 1.35, CZ - 7.5 + i * 3.75));
    }
    parts.push(tint(new THREE.BoxGeometry(0.14, 0.14, 15.2), 0x9aa6ae).translate(CX - 2.5, 1.05, CZ));
    parts.push(tint(new THREE.BoxGeometry(0.14, 0.14, 15.2), 0x9aa6ae).translate(CX - 2.5, 0.55, CZ));
    parts.push(tint(new THREE.BoxGeometry(0.12, 1.5, 3.4), 0x7a4a30).translate(CX - 2.65, 0.75, CZ));
    parts.push(tint(new THREE.BoxGeometry(0.2, 0.12, 3.6), 0xffb23f).translate(CX - 2.65, 1.55, CZ));
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.35, metalness: 0.7 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.railMesh = mesh;
    this.group.add(mesh);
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
    this.cop.siren = true;
    this.live = true;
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
      try { v.siren = false; v.input.throttle = 0; v.input.steer = 0; v.input.handbrake = true; this.game.removeVehicle(v); } catch { /* gone */ }
    }
    this.stolen = null; this.cop = null;
    if (this.live) {
      this.live = false;
      this.nextChaseIn = REPEAT_DELAY;
      this.setHud('');
    }
  }

  private steerLane(v: Vehicle, laneX: number) {
    const dx = laneX - v.position.x, dz = 18;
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
    this.steerLane(c, COP_X);
    const err = (s.position.z - desiredGap) - c.position.z;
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
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'rust docks chase level join' });
      if (this.levelJoins >= NEED_JOINS && !this.banked) {
        this.banked = true;
        this.boostT = 6;
        this.game.bus.emit('cash', { amount: PAY.job, reason: 'rust docks chase banked' });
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
    this.group.visible = camD2 <= NEAR * NEAR;
    if (camD2 > NEAR * NEAR) return;
    if (camD2 < 120 * 120) for (const m of this.peds) m.update(d);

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
        id: 'rust-docks-chase-past-join', x: CX, y: 1, z: CZ, r: JOIN_R, priority: 6, hold: JOIN_HOLD,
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
    this.game.gfx.scene.remove(this.group);
    this.railMesh?.geometry.dispose();
    delete (this.game as any).rustDocksChasePast;
  }
}

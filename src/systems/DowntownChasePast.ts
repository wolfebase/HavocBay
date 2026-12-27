/**
 * S3361 - Downtown: a siren chase tears past the north pavement.
 * The chase is the clock: a stolen car and a cop car race east along the
 * z = 0 street on their own. Step onto the pavement at (188, -12) and
 * hold to join only while the two cars are level - a level join pays
 * PAY.petty, joining while one car is ahead costs 10 s of chase. Six
 * level joins bank PAY.job and wave the stolen car on (heat). A chase
 * auto-starts every 5 real minutes and lasts 60-90 s; cars live on the
 * street only, the scene stands on the pavement, lanes stay free.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = 188, CZ = -12;
const NEAR = 300;
const STOLEN_Z = -3.2, COP_Z = 3.2;
const START_X = -160, COP_START_X = -185, END_X = 430;
const LEVEL_TOL = 4.5;
const JOIN_R = 4.5, JOIN_HOLD = 1, JOIN_CD = 2.5;
const NEED_JOINS = 6;
const FIRST_DELAY = 6, REPEAT_DELAY = 300;

function tint(geo: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const g = geo.toNonIndexed();
  const c = new THREE.Color(hex);
  const n = (g.getAttribute('position').count);
  const arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return g;
}
function box(parts: THREE.BufferGeometry[], w: number, h: number, d: number, x: number, y: number, z: number, hex: number, ry = 0) {
  const g = new THREE.BoxGeometry(w, h, d);
  if (ry) g.rotateY(ry);
  g.translate(x, y, z);
  parts.push(tint(g, hex));
}
function cyl(parts: THREE.BufferGeometry[], rt: number, rb: number, h: number, seg: number, x: number, y: number, z: number, hex: number) {
  const g = new THREE.CylinderGeometry(rt, rb, h, seg);
  g.translate(x, y, z);
  parts.push(tint(g, hex));
}

export class DowntownChasePast implements System {
  static anchor = { x: CX, z: CZ, r: 40 };

  private group = new THREE.Group();
  private kitMeshes: THREE.Mesh[] = [];
  private signMat: THREE.MeshBasicMaterial | null = null;
  private signTex: THREE.CanvasTexture | null = null;
  private shown = false;
  private ring: InstHandle;
  private blip: Blip = { x: CX, z: CZ, color: '#ffb23f', size: 10 };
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
    (game as any).downtownChasePast = this;
    this.group.name = 'downtown-chase-past';
    game.gfx.scene.add(this.group);
    this.build();
    this.ring = inst.add('ring', { x: CX, y: 0.05, z: CZ, scale: 2.2, color: 0xffb23f, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
  }

  private build() {
    this.buildKit();
    const spots: [number, number, boolean][] = [[CX - 3, CZ + 0.8, false], [CX + 3.5, CZ + 0.6, true]];
    for (let i = 0; i < spots.length; i++) {
      const m = new CharacterModel(MODELS[i % 2 ? 'woman' : 'man']);
      m.applyLook(randomLook(i % 2 ? 'gang' : 'worker', spots[i][2], () => 0.2 + i * 0.17));
      m.object.position.set(spots[i][0], 0, spots[i][1]);
      m.object.rotation.y = 0;
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.group.add(m.object);
      this.peds.push(m);
    }
  }

  private buildKit() {
    const s: THREE.BufferGeometry[] = [];
    const glow: THREE.BufferGeometry[] = [];
    box(s, 17, 0.08, 4.4, CX, 0.04, CZ + 0.9, 0x2e3136);
    for (let i = 0; i < 5; i++) {
      const x = CX - 7.5 + i * 3.75;
      box(s, 0.18, 1.1, 0.18, x, 0.55, CZ + 2.2, 0xb8c4cc);
      box(glow, 0.16, 0.34, 0.16, x, 1.27, CZ + 2.2, 0xffb23f);
      box(s, 0.5, 0.18, 0.18, x, 0.09, CZ + 2.7, 0x7d8790);
    }
    box(s, 15.2, 0.14, 0.14, CX, 1.05, CZ + 2.2, 0x9aa6ae);
    box(s, 15.2, 0.14, 0.14, CX, 0.55, CZ + 2.2, 0x9aa6ae);
    box(s, 3.4, 1.5, 0.12, CX, 0.75, CZ + 2.35, 0x3a5a72);
    box(glow, 3.6, 0.1, 0.16, CX, 1.55, CZ + 2.35, 0xffb23f);
    box(s, 0.14, 3.4, 0.14, CX - 1.3, 1.7, CZ + 0.6, 0x8a939b);
    box(s, 0.14, 3.4, 0.14, CX + 1.3, 1.7, CZ + 0.6, 0x8a939b);
    box(s, 3.4, 1.15, 0.12, CX, 3.4, CZ + 0.6, 0x1a2a3a);
    box(glow, 3.5, 0.08, 0.08, CX, 3.99, CZ + 0.66, 0xffb23f);
    box(glow, 3.5, 0.08, 0.08, CX, 2.81, CZ + 0.66, 0xffb23f);
    box(glow, 0.08, 1.26, 0.08, CX - 1.71, 3.4, CZ + 0.66, 0xffb23f);
    box(glow, 0.08, 1.26, 0.08, CX + 1.71, 3.4, CZ + 0.66, 0xffb23f);
    box(s, 0.5, 0.3, 0.5, CX - 6, 0.15, CZ + 0.2, 0x4a5058);
    cyl(s, 0.09, 0.11, 3.6, 8, CX - 6, 1.95, CZ + 0.2, 0x8a939b);
    box(glow, 0.36, 0.2, 0.36, CX - 6, 3.85, CZ + 0.2, 0xffd98a);
    box(s, 0.5, 0.3, 0.5, CX + 6, 0.15, CZ + 0.2, 0x4a5058);
    cyl(s, 0.09, 0.11, 4.2, 8, CX + 6, 2.25, CZ + 0.2, 0x8a939b);
    box(s, 0.7, 0.45, 0.22, CX + 6, 4.45, CZ + 0.2, 0x2a2e34);
    box(glow, 0.58, 0.33, 0.06, CX + 6, 4.45, CZ + 0.33, 0xffb23f);
    for (const bx of [CX - 4.2, CX + 4.2]) {
      box(s, 0.12, 0.85, 0.12, bx - 1.15, 0.42, CZ + 1.6, 0xd8d8d8);
      box(s, 0.12, 0.85, 0.12, bx + 1.15, 0.42, CZ + 1.6, 0xd8d8d8);
      box(s, 2.6, 0.45, 0.08, bx, 0.75, CZ + 1.6, 0xd83a2a);
      box(glow, 0.5, 0.16, 0.05, bx - 0.65, 0.75, CZ + 1.65, 0xffffff);
      box(glow, 0.5, 0.16, 0.05, bx + 0.65, 0.75, CZ + 1.65, 0xffffff);
    }
    for (const kx of [CX - 7.5, CX - 3.5, CX + 3.5, CX + 7.5]) {
      box(s, 0.44, 0.06, 0.44, kx, 0.03, CZ + 1.9, 0xd8561e);
      cyl(s, 0.01, 0.19, 0.55, 10, kx, 0.33, CZ + 1.9, 0xe85a1e);
      cyl(glow, 0.145, 0.16, 0.1, 10, kx, 0.34, CZ + 1.9, 0xffffff);
    }
    cyl(s, 0.32, 0.32, 0.9, 12, CX - 8.5, 0.45, CZ - 0.5, 0x2a7a8a);
    cyl(s, 0.32, 0.32, 0.9, 12, CX + 8.5, 0.45, CZ - 0.5, 0x8a4a2a);
    box(s, 0.12, 0.2, 0.12, CX - 8.5, 0.95, CZ - 0.5, 0x9aa6ae);
    box(s, 0.12, 0.2, 0.12, CX + 8.5, 0.95, CZ - 0.5, 0x9aa6ae);
    const mk = (parts: THREE.BufferGeometry[], mat: THREE.Material, name: string) => {
      const geo = mergeGeometries(parts, false);
      parts.forEach((g) => g.dispose());
      if (!geo) return;
      const mesh = new THREE.Mesh(geo, mat);
      mesh.name = name; mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.kitMeshes.push(mesh); this.group.add(mesh);
    };
    mk(s, mats.std({ vertexColors: true, roughness: 0.55, metalness: 0.45 }), 'chase-kit-standing');
    mk(glow, mats.basic({ vertexColors: true }), 'chase-kit-glow');
    const cv = document.createElement('canvas'); cv.width = 512; cv.height = 160;
    const c = cv.getContext('2d');
    if (c) {
      c.fillStyle = '#0a0b10'; c.fillRect(0, 0, 512, 160);
      c.strokeStyle = '#ffb23f'; c.lineWidth = 8; c.strokeRect(8, 8, 496, 144);
      c.fillStyle = '#ffb23f'; c.font = '900 96px Rajdhani, Arial, sans-serif';
      c.textAlign = 'center'; c.textBaseline = 'middle'; c.fillText('CHASE', 256, 84);
    }
    const tex = new THREE.CanvasTexture(cv); tex.colorSpace = THREE.SRGBColorSpace;
    this.signTex = tex;
    const mat = mats.uniqueBasic({ map: tex });
    this.signMat = mat;
    const sign = new THREE.Mesh(new THREE.PlaneGeometry(2.9, 0.9), mat);
    sign.position.set(CX, 3.4, CZ + 0.68); sign.castShadow = false;
    sign.matrixAutoUpdate = false; sign.updateMatrix();
    this.kitMeshes.push(sign); this.group.add(sign);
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
      this.stolen = this.game.spawnVehicle(stolenKind, new THREE.Vector3(START_X, 0.9, STOLEN_Z), Math.PI / 2, 0xd8121f);
      this.cop = this.game.spawnVehicle(copKind, new THREE.Vector3(COP_START_X, 0.9, COP_Z), Math.PI / 2, 0x2244cc);
    } catch { this.stolen = null; this.cop = null; return; }
    if (!this.stolen || !this.cop) { this.endChase(); return; }
    for (const v of [this.stolen, this.cop]) {
      v.driver = 'ai';
      v.input.handbrake = false; v.input.throttle = 0; v.input.steer = 0;
      v.headlightsOn = true;
    }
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
      try { v.input.throttle = 0; v.input.steer = 0; v.input.handbrake = true; this.game.removeVehicle(v); } catch { /* gone */ }
    }
    this.stolen = null; this.cop = null;
    if (this.live) {
      this.live = false;
      this.nextChaseIn = REPEAT_DELAY;
      this.setHud('');
    }
  }

  private steerLane(v: Vehicle, laneZ: number) {
    const dx = 18, dz = laneZ - v.position.z;
    const off = Math.atan2(dx, dz) - v.yaw;
    v.input.steer = Math.max(-1, Math.min(1, -Math.atan2(Math.sin(off), Math.cos(off)) * 1.6));
    v.input.handbrake = false;
  }

  private driveTick() {
    const s = this.stolen, c = this.cop;
    if (!s || !c || s.destroyed || c.destroyed) { this.endChase(); return; }
    const top = this.boostT > 0 ? 12.5 : 10.5;
    this.steerLane(s, STOLEN_Z);
    s.input.throttle = Math.abs(s.speed) < top ? 0.9 : Math.abs(s.speed) > top + 1 ? -0.3 : 0.35;
    const desiredGap = 9 * Math.sin(this.chaseT * (Math.PI * 2 / 14));
    const err = (s.position.x - desiredGap) - c.position.x;
    this.steerLane(c, COP_Z);
    c.input.throttle = err > 4 ? 1 : err < -4 ? -0.7 : Math.abs(c.speed) < Math.abs(s.speed) ? 0.6 : 0.15;
  }

  private isLevel(): boolean {
    if (!this.stolen || !this.cop || this.stolen.destroyed || this.cop.destroyed) return false;
    return Math.abs(this.stolen.position.x - this.cop.position.x) <= LEVEL_TOL;
  }

  private join() {
    if (!this.live || this.joinCd > 0) return;
    this.joinCd = JOIN_CD;
    if (this.isLevel()) {
      this.levelJoins++;
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'downtown chase level join' });
      if (this.levelJoins >= NEED_JOINS && !this.banked) {
        this.banked = true;
        this.boostT = 6;
        this.game.bus.emit('cash', { amount: PAY.job, reason: 'downtown chase banked' });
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

  private rideClearOfKit(): boolean {
    const p = this.game.player.position;
    if ((p.x - CX) ** 2 + (p.z - CZ) ** 2 <= 60 * 60) return false;
    const ride = this.game.player.vehicle;
    return !ride || (ride.position.x - CX) ** 2 + (ride.position.z - CZ) ** 2 > 60 * 60;
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    if (dx * dx + dz * dz > NEAR * NEAR) {
      if (this.group.visible && this.rideClearOfKit()) { this.group.visible = false; this.shown = false; }
      return;
    }
    if (this.disposed) return;
    const d = Math.min(dt, 0.05);
    const camD2 = dx * dx + dz * dz;
    if (!this.shown) { this.shown = true; this.group.visible = true; }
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
    if (this.chaseLeft <= 0 || (this.stolen && this.stolen.position.x > END_X && this.cop && this.cop.position.x > END_X)) {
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
        id: 'downtown-chase-past-join', x: CX, y: 1, z: CZ, r: JOIN_R, priority: 6, hold: JOIN_HOLD,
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
      gap: this.stolen && this.cop ? Math.round(this.stolen.position.x - this.cop.position.x) : 0,
    };
  }

  dispose() {
    this.disposed = true;
    this.endChase();
    this.hud?.remove();
    this.ring.remove();
    this.game.gfx.scene.remove(this.group);
    for (const m of this.kitMeshes) m.geometry.dispose();
    this.kitMeshes.length = 0;
    this.signMat?.dispose(); this.signMat = null;
    this.signTex?.dispose(); this.signTex = null;
    delete (this.game as any).downtownChasePast;
  }
}

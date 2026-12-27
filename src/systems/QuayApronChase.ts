/**
 * S2740 - Quay Apron Chase: sirens on the container apron.
 * The fun is: you are the apron - a police chase crosses the (-560, -215)
 * quay apron on its own, and you can stand lookout at the post, block the
 * lane, or just move out of the way before the cars arrive. Cars loop the
 * free cross lane only (z -213 to -217). At rest only the CHASE sign and its
 * 2.5 m ring show on the east strip at -517, -200; the lookout ped and cars
 * (and their waypoint loop) appear only while a run is live.
 * Chase runs 19:00-02:00, auto-starts every 90-150 s, lasts 60-90 s.
 * Lookout for 45 s pays PAY.job; a chase car that hits you ends it.
 * Perf: 2 cars, 1 ped, siren check 1 Hz, camera > 300 m returns early.
 * Show spot: -517,2,-200,21,-560,1,-215.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import { VEHICLE_SPECS } from '../entities/Vehicle';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { inst, type InstHandle } from '../render/SharedInst';
import { mats } from '../render/Mats';
import { PAY } from './Bank';

const _c = new THREE.Color();
function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const gg = g.toNonIndexed();
  const n = gg.attributes.position.count;
  const arr = new Float32Array(n * 3);
  _c.setHex(hex);
  for (let i = 0; i < n; i++) arr.set([_c.r, _c.g, _c.b], i * 3);
  gg.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return gg;
}
function place(g: THREE.BufferGeometry, x: number, y: number, z: number, ry = 0, rx = 0, rz = 0): THREE.BufferGeometry {
  if (rz) g.rotateZ(rz);
  if (rx) g.rotateX(rx);
  if (ry) g.rotateY(ry);
  g.translate(x, y, z);
  return g;
}

const CX = -560, CZ = -215, NEAR = 300; // chase-lane anchor (cars, far check, blip)
const POST_X = -517, POST_Z = -200; // east-strip front: lookout post + CHASE sign + ring only
const LOOKOUT_S = 45;
const WPS: ReadonlyArray<readonly [number, number]> = [
  [-625, -213], [-620, -213], [-540, -213], [-460, -213], [-400, -213],
  [-400, -217], [-460, -217], [-540, -217], [-620, -217], [-625, -217],
];
const _pos = new THREE.Vector3();

export class QuayApronChase implements System {
  static anchor = { x: CX, z: CZ, r: 120 };
  private group = new THREE.Group();
  private ring: InstHandle;
  private blip: Blip = { x: CX, z: CZ, color: '#ff4444', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private chaseT = 0;
  private chaseLen = 75;
  private wp = 0;
  private nextIn = 120;
  private prevOpen = false;
  private sirenAcc = 0;
  private farParked = false;
  private warned = false;
  private police: Vehicle | null = null;
  private fleeing: Vehicle | null = null;
  private ped: CharacterModel | null = null;
  private lookout = false;
  private lookoutT = 0;
  private lookoutStood = false;
  private myGeos: THREE.BufferGeometry[] = [];
  private signMat: THREE.MeshBasicMaterial | null = null;
  private signTex: THREE.CanvasTexture | null = null;
  private lastPedVisible = false;

  constructor(private game: Game) {
    (game as any).quayApronChase = this;
    this.group.name = 'quay-apron-chase';
    this.build();
    this.ring = inst.add('ring', { x: POST_X, y: 0.06, z: POST_Z, scale: 2.5, color: 0xffd23f, owner: this.group });
    this.game.gfx.scene.add(this.group);
    const ped = new CharacterModel(MODELS.man);
    ped.applyLook(randomLook('worker', false, () => 0.31));
    ped.object.position.set(POST_X, 0, POST_Z);
    ped.object.rotation.y = Math.PI; // faces the lane
    ped.object.visible = false; // lookout ped only during a run
    ped.whenReady.then(() => ped.play('idle', 0)).catch(() => {});
    this.ped = ped;
    this.group.add(ped.object);
    if (this.game.hud) {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      this.game.hud.region('bc').appendChild(this.hud);
    }
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.endLookout(false, 'WIPED OUT'); });
  }

  private build() {
    const solid: THREE.BufferGeometry[] = [];
    const glow: THREE.BufferGeometry[] = [];
    const B = (arr: THREE.BufferGeometry[], w: number, h: number, d: number, hex: number, x: number, y: number, z: number, ry = 0, rx = 0, rz = 0) =>
      arr.push(place(tint(new THREE.BoxGeometry(w, h, d), hex), x, y, z, ry, rx, rz));
    const C = (arr: THREE.BufferGeometry[], r: number, h: number, seg: number, hex: number, x: number, y: number, z: number, ry = 0) =>
      arr.push(place(tint(new THREE.CylinderGeometry(r, r, h, seg), hex), x, y, z, ry));
    const K = (r: number, h: number, seg: number, hex: number, x: number, y: number, z: number) =>
      solid.push(place(tint(new THREE.ConeGeometry(r, h, seg), hex), x, y, z));
    const S = (r: number, hex: number, x: number, y: number, z: number) =>
      glow.push(place(tint(new THREE.SphereGeometry(r, 10, 8), hex), x, y, z));
    // Lookout front (faces +x, toward the Show spot / lane approach).
    B(solid, 7, 0.08, 8, 0x3a3d42, POST_X + 1, 0.04, POST_Z);
    B(solid, 0.15, 0.1, 7.4, 0xffd23f, POST_X + 3.4, 0.09, POST_Z);
    B(solid, 0.35, 3.4, 0.35, 0x2e3136, POST_X + 1.2, 1.7, POST_Z - 2.2);
    B(solid, 0.35, 3.4, 0.35, 0x2e3136, POST_X + 1.2, 1.7, POST_Z + 2.2);
    B(solid, 0.45, 0.35, 5.0, 0x2e3136, POST_X + 1.2, 3.35, POST_Z);
    B(solid, 1.2, 1.05, 3.6, 0x6b4a2e, POST_X + 0.6, 0.53, POST_Z);
    B(solid, 1.5, 0.12, 3.9, 0x9a6b3f, POST_X + 0.6, 1.12, POST_Z);
    B(solid, 2.2, 0.22, 5.2, 0x33566e, POST_X + 1.2, 3.55, POST_Z);
    B(solid, 0.15, 0.12, 5.3, 0xffd23f, POST_X + 2.32, 3.55, POST_Z);
    B(solid, 0.18, 1.3, 4.4, 0x15171a, POST_X + 1.45, 2.55, POST_Z); // sign backing
    B(solid, 1.1, 1.1, 1.1, 0x6b4a2e, POST_X + 3.6, 0.55, POST_Z + 2.8, 0.3);
    B(solid, 0.8, 0.8, 0.8, 0x8a6b3f, POST_X + 3.6, 1.5, POST_Z + 2.8, 0.5);
    B(solid, 0.9, 0.9, 0.9, 0x8a3a2a, POST_X + 3.4, 0.45, POST_Z - 2.9, -0.2);
    C(solid, 0.45, 1.1, 10, 0x4a6a7a, POST_X + 3.4, 0.55, POST_Z + 0.6);
    C(solid, 0.18, 0.9, 8, 0xd8322a, POST_X + 2.6, 0.45, POST_Z - 3.4);
    C(solid, 0.18, 0.9, 8, 0xd8322a, POST_X + 2.6, 0.45, POST_Z + 3.4);
    K(0.32, 0.7, 10, 0xff7a1a, POST_X + 2.2, 0.35, POST_Z - 3.7);
    K(0.32, 0.7, 10, 0xff7a1a, POST_X + 2.2, 0.35, POST_Z + 3.7);
    C(solid, 0.09, 4.2, 8, 0x2e3136, POST_X + 3.8, 2.1, POST_Z - 3.8);
    B(solid, 0.5, 0.18, 0.35, 0x2e3136, POST_X + 3.6, 4.25, POST_Z - 3.8);
    // Roadside delineators, 4 m off the lane centres (z -213 / -217).
    for (const z of [-209, -221]) {
      C(solid, 0.12, 1.6, 8, 0x8a6a2a, POST_X + 10, 0.8, z);
      B(solid, 0.3, 0.3, 0.3, 0xff7a1a, POST_X + 10, 1.75, z);
    }
    B(glow, 0.08, 0.12, 4.6, 0xffd23f, POST_X + 2.28, 3.15, POST_Z);
    B(glow, 0.06, 0.12, 3.6, 0xff8833, POST_X + 1.22, 0.85, POST_Z);
    S(0.22, 0xff4444, POST_X + 1.2, 3.95, POST_Z);
    S(0.18, 0xffd23f, POST_X + 10, 2.05, -209);
    S(0.18, 0xffd23f, POST_X + 10, 2.05, -221);
    const sg = mergeGeometries(solid, false);
    const gg = mergeGeometries(glow, false);
    solid.forEach((g) => g.dispose()); glow.forEach((g) => g.dispose());
    if (sg) {
      this.myGeos.push(sg);
      const m = new THREE.Mesh(sg, mats.std({ color: 0xffffff, vertexColors: true, roughness: 0.85, metalness: 0.08 }));
      m.name = 'quay-apron-front'; m.castShadow = false; m.receiveShadow = true;
      m.matrixAutoUpdate = false; m.updateMatrix(); this.group.add(m);
    }
    if (gg) {
      this.myGeos.push(gg);
      const m = new THREE.Mesh(gg, mats.basic({ vertexColors: true }));
      m.name = 'quay-apron-glow'; m.castShadow = false; m.receiveShadow = false;
      m.matrixAutoUpdate = false; m.updateMatrix(); this.group.add(m);
    }
    const cv = document.createElement('canvas'); cv.width = 512; cv.height = 140;
    const ctx = cv.getContext('2d');
    if (ctx) {
      ctx.fillStyle = '#111318'; ctx.fillRect(0, 0, 512, 140);
      ctx.strokeStyle = '#ffd23f'; ctx.lineWidth = 10; ctx.strokeRect(10, 10, 492, 120);
      ctx.fillStyle = '#ffd23f'; ctx.font = '900 84px Rajdhani, sans-serif';
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillText('CHASE', 256, 74);
    }
    this.signTex = new THREE.CanvasTexture(cv);
    this.signTex.colorSpace = THREE.SRGBColorSpace;
    this.signMat = mats.uniqueBasic({ map: this.signTex });
    const sp: THREE.BufferGeometry[] = [];
    sp.push(place(new THREE.PlaneGeometry(4, 1.1).toNonIndexed(), POST_X + 1.56, 2.55, POST_Z, Math.PI / 2));
    sp.push(place(new THREE.PlaneGeometry(4, 1.1).toNonIndexed(), POST_X + 1.34, 2.55, POST_Z, -Math.PI / 2));
    const sgeo = mergeGeometries(sp, false);
    sp.forEach((g) => g.dispose());
    if (sgeo) {
      this.myGeos.push(sgeo);
      const m = new THREE.Mesh(sgeo, this.signMat);
      m.name = 'quay-apron-sign'; m.castShadow = false; m.receiveShadow = false;
      m.matrixAutoUpdate = false; m.updateMatrix(); this.group.add(m);
    }
  }
  private setGroupVisible(v: boolean) { if (this.group.visible !== v) this.group.visible = v; }
  private setPedVisible(v: boolean) {
    if (v === this.lastPedVisible) return;
    this.lastPedVisible = v;
    if (this.ped) this.ped.object.visible = v;
  }
  busy(): boolean { return this.active || this.lookout; }
  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= 19 || h < 2; }
  debug() {
    return {
      active: this.active, visible: this.group.visible, open: this.open(),
      chaseT: Math.round(this.chaseT), nextIn: Math.round(this.nextIn), wp: this.wp,
      lookout: this.lookout, lookoutT: Math.round(this.lookoutT),
      police: !!this.police && !this.police.destroyed,
      fleeing: !!this.fleeing && !this.fleeing.destroyed,
    };
  }
  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private spawnCar(kind: string, x: number, z: number, yaw: number, color: number): Vehicle | null {
    try {
      const v = this.game.spawnVehicle(kind in VEHICLE_SPECS ? kind : 'sedan', _pos.set(x, 0.9, z), yaw, color);
      v.driver = 'ai'; v.input.handbrake = false;
      return v;
    } catch { return null; }
  }

  start() {
    if (this.active || this.disposed) return;
    this.fleeing = this.spawnCar('muscle', WPS[0][0], WPS[0][1], Math.PI / 2, 0x8a1a1a);
    this.police = this.spawnCar('police', WPS[0][0] - 22, WPS[0][1], Math.PI / 2, 0x1a2a4a);
    if (!this.fleeing || !this.police) { this.clearCars(); return; }
    this.police.siren = true;
    this.setPedVisible(true);
    this.active = true; this.chaseT = 0;
    this.chaseLen = 60 + Math.random() * 30;
    this.wp = 0; this.warned = false; this.farParked = false;
    this.game.bus.emit('mission', { kind: 'start', id: 'quay-apron-chase', text: 'Chase crossing the quay apron' });
    this.game.hud.toast('SIRENS ON THE APRON', 'Clear the lane - or stand lookout at the CHASE sign');
    this.sirenAcc = 1; // siren burst on the first tick
  }

  stop() { this.endChase(); }

  private endChase() {
    if (!this.active) return;
    this.active = false;
    this.setPedVisible(false);
    if (this.lookout) this.endLookout(this.lookoutStood, this.lookoutStood ? 'The chase cleared the apron' : 'Left the post early');
    this.clearCars();
    this.nextIn = 90 + Math.random() * 60;
    this.setHud('');
  }

  private clearCars() {
    for (const v of [this.fleeing, this.police]) {
      if (v && !v.destroyed && this.game.player.vehicle !== v) {
        try { v.input.throttle = 0; v.input.steer = 0; v.input.handbrake = true; this.game.removeVehicle(v); } catch { /* gone */ }
      }
    }
    this.fleeing = this.police = null;
  }

  private joinLookout() {
    if (this.lookout || !this.active || this.game.dead || this.game.player.vehicle) return;
    this.lookout = true; this.lookoutT = LOOKOUT_S; this.lookoutStood = true;
    this.game.hud.toast('LOOKOUT', `Stand at the post ${LOOKOUT_S}s - +${PAY.job} dollars if you survive`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: _pos.set(POST_X, 1, POST_Z) });
  }

  private endLookout(paid: boolean, why: string) {
    if (!this.lookout) return;
    this.lookout = false;
    if (paid) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'apron lookout' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'quay-apron-chase' });
      this.game.hud.toast('LOOKOUT PAID', `+${PAY.job} dollars - you survived the pass`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'quay-apron-chase' });
      this.game.hud.toast('LOOKOUT OVER', why);
    }
  }

  private steerTo(v: Vehicle, tx: number, tz: number, target: number) {
    const dx = tx - v.position.x, dz = tz - v.position.z;
    const dist = Math.hypot(dx, dz);
    const off = Math.atan2(dx, dz) - v.yaw;
    v.input.steer = Math.max(-1, Math.min(1, -Math.atan2(Math.sin(off), Math.cos(off)) * 1.6));
    v.input.handbrake = false;
    v.input.throttle = Math.abs(off) > 1.9 ? -0.4 : v.speed < target ? 0.85 : v.speed > target + 2 ? -0.35 : 0.25;
    return dist;
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    if (dx * dx + dz * dz > NEAR * NEAR) {
      const p = this.game.player.position;
      const rideNear = (p.x - POST_X) ** 2 + (p.z - POST_Z) ** 2 <= 60 * 60 || (p.x - CX) ** 2 + (p.z - CZ) ** 2 <= 60 * 60;
      this.setGroupVisible(rideNear);
      if (this.active && !this.farParked) {
        this.farParked = true;
        for (const v of [this.fleeing, this.police]) if (v && !v.destroyed) { v.input.throttle = 0; v.input.steer = 0; v.input.handbrake = true; }
      }
      return;
    }
    const d = Math.min(dt, 0.05);
    this.setGroupVisible(true);
    this.farParked = false;
    const isOpen = this.open();
    if (isOpen && !this.prevOpen) this.nextIn = 90 + Math.random() * 60;
    this.prevOpen = isOpen;
    if (!this.active && isOpen) {
      this.nextIn -= d;
      if (this.nextIn <= 0) this.start();
    }
    if (this.active && this.ped && dx * dx + dz * dz < 120 * 120) this.ped.update(d);
    const p = this.game.player.position;
    const nearPost = (p.x - POST_X) ** 2 + (p.z - POST_Z) ** 2 < 49;
    if (this.active && !this.lookout && !this.game.dead && !this.game.player.vehicle && nearPost) {
      (this.game as any).interact?.offer({
        id: 'quay-apron-lookout', x: POST_X, y: 1, z: POST_Z, r: 7, priority: 4,
        label: `Stand lookout - +${PAY.job} dollars`,
        act: () => this.joinLookout(),
      });
    }
    if (this.active) {
      this.chaseT += d;
      const f = this.fleeing, c = this.police;
      if (f && !f.destroyed) {
        const w = WPS[this.wp];
        if (this.steerTo(f, w[0], w[1], 22 + Math.sin(this.game.time * 0.13) * 3) < 9) this.wp = (this.wp + 1) % WPS.length;
      } else { this.active = false; this.setPedVisible(false); }
      if (c && !c.destroyed) {
        const w = WPS[this.wp];
        this.steerTo(c, w[0], w[1], 20.5);
      }
      if (!this.active) { this.clearCars(); this.nextIn = 90 + Math.random() * 60; this.setHud(''); return; }
      // 1 Hz: sirens + lane warning
      this.sirenAcc += d;
      if (this.sirenAcc >= 1) {
        this.sirenAcc = 0;
        if (c && !c.destroyed && (c.position.x - p.x) ** 2 + (c.position.z - p.z) ** 2 < 150 * 150) {
          (this.game as any).audio?.play('/assets/audio/oga/vehicle/siren.mp3', { volume: 0.35, position: _pos.copy(c.position) });
        }
        if (!this.warned && Math.abs(p.z - CZ) < 3 && Math.abs(p.x - CX) < 140) {
          this.warned = true;
          this.game.hud.toast('CLEAR THE LANE', 'A chase car is coming through the apron');
        }
      }
      if (this.chaseT >= this.chaseLen) { this.endChase(); return; }
      this.game.frameBlips.push(this.blip);
    } else this.setHud('');
    if (this.lookout) {
      this.lookoutT -= d;
      if (this.game.dead || this.game.player.vehicle || (p.x - POST_X) ** 2 + (p.z - POST_Z) ** 2 > 18 * 18) {
        this.lookoutStood = false; this.endLookout(false, 'You left the post');
      } else if (this.lookoutT <= 0) this.endLookout(true, '');
      else {
        for (const v of [this.fleeing, this.police]) {
          if (v && !v.destroyed && Math.abs(v.speed) > 4 && (v.position.x - p.x) ** 2 + (v.position.z - p.z) ** 2 < 3.2 * 3.2) {
            this.lookout = false;
            this.game.bus.emit('mission', { kind: 'fail', id: 'quay-apron-chase' });
            this.game.hud.toast('HIT BY A CHASE CAR', 'Lookout over - move off the apron');
            break;
          }
        }
      }
      if (this.lookout) this.setHud(`LOOKOUT ${Math.ceil(Math.max(0, this.lookoutT))}s - stay at the post`);
    } else if (this.active && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 3600) {
      this.setHud('CHASE CROSSING - clear the lane');
    } else if (!this.active) this.setHud('');
  }

  dispose() {
    this.disposed = true;
    this.active = false; this.lookout = false;
    this.clearCars();
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    this.myGeos.length = 0;
    this.signTex?.dispose(); this.signTex = null;
    this.signMat?.dispose(); this.signMat = null;
    this.ring.remove();
    this.hud?.remove();
    this.setHud('');
    delete (this.game as any).quayApronChase;
  }
}

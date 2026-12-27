import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import type { Vehicle } from '../entities/Vehicle';
import { PAY } from './Bank';

const CX = 368, CZ = 316;
const NEAR = 300;
const STEMS = 8;
const GOAL = 6;
const PENALTY_S = 10;
const AUTO_EVERY_S = 360;
const FLOAT_X0 = 344, FLOAT_X1 = 392, FLOAT_Z = 315;
const PASS_HALF = 2.2;
const STEM_COLORS = [0xff6b4a, 0x2fe8d8, 0xe8c98a, 0xff6b4a, 0x2fe8d8, 0xe8c98a, 0xff6b4a, 0x2fe8d8];

const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _p = new THREE.Vector3();
const _s = new THREE.Vector3(1, 1, 1);
const _e = new THREE.Euler();
const _c = new THREE.Color();

function tint(geo: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex);
  const n = geo.attributes.position.count;
  const arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  geo.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return geo;
}

export class PalmKerbFlowerFloat implements System {
  static anchor = { x: CX, z: CZ, r: 40 };
  private group = new THREE.Group();
  private liveGroup = new THREE.Group();
  private ring: InstHandle = inst.add('ring', { x: CX, y: 0.05, z: CZ, scale: 3, color: 0x2fe8d8, owner: this.group });
  private stems: InstBatch;
  private blip = { x: CX, z: CZ, color: '#ff8c5a', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private ped: CharacterModel;
  private car: Vehicle | null = null;
  private floatMesh: THREE.Mesh | null = null;
  private frontGeo: THREE.BufferGeometry | null = null;
  private glowMat = mats.unique({ color: 0x332211, emissive: 0xff6b4a, emissiveIntensity: 1.4 });
  private live = false;
  private startAt = 0;
  private dur = 75;
  private lifts = 0;
  private floatX = FLOAT_X0;
  private passAcc = 0;
  private nextAuto = -1e9;
  private disposed = false;
  private stemX: number[] = [];
  private lifted: boolean[] = [];
  private ripe: boolean[] = [];
  private coolUntil: number[] = [];

  constructor(private game: Game) {
    (game as any).palmKerbFlowerFloat = this;
    this.group.name = 'palm-kerb-flower-float';
    this.liveGroup.name = 'palm-kerb-flower-float-live';
    this.liveGroup.visible = false;
    this.group.add(this.liveGroup);
    props.add(this.group, 'neon', { x: CX, y: 4.2, z: CZ, text: 'FLOWER', color: 0xff6b4a });
    for (let i = 0; i < STEMS; i++) { this.stemX.push(FLOAT_X0 + 4 + i * 6); this.lifted.push(false); this.ripe.push(false); this.coolUntil.push(0); }
    this.buildFloat();
    props.add(this.liveGroup, 'stall', { x: CX - 7, z: CZ - 1, rotY: 0.12, text: 'FLOWERS', color: 0xff6b4a });
    props.add(this.liveGroup, 'lamp', { x: CX - 4, z: CZ - 2, color: 0xffd27a });
    props.add(this.liveGroup, 'floodlight', { x: CX + 6, z: CZ - 2, rotY: Math.PI, color: 0x2fe8d8 });
    this.stems = inst.batch('pole', STEMS, { owner: this.liveGroup, base: new THREE.Matrix4().makeScale(0.14, 1.5, 0.14) });
    this.stems.visible = false;
    this.resetStems();
    this.ped = new CharacterModel(MODELS.woman);
    try { this.ped.applyLook(randomLook('beach', true, () => 0.37)); } catch { /* queued */ }
    this.ped.object.position.set(CX - 2, 0, CZ - 1.4);
    this.ped.object.rotation.y = Math.PI;
    this.ped.whenReady.then(() => { if (!this.disposed) { try { this.ped.play('idle', 0); } catch { /* loading */ } } }).catch(() => {});
    this.liveGroup.add(this.ped.object);
    game.gfx.scene.add(this.group);
    try {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffb27a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      game.hud.region('bc').appendChild(this.hud);
    } catch { /* HUD-less */ }
  }

  private buildFloat() {
    const parts: THREE.BufferGeometry[] = [];
    const add = (g: THREE.BufferGeometry, x: number, y: number, z: number, hex: number) => { g.translate(x, y, z); parts.push(tint(g, hex)); };
    const box = (w: number, h: number, d: number, x: number, y: number, z: number, hex: number) => add(new THREE.BoxGeometry(w, h, d).toNonIndexed(), x, y, z, hex);
    const cyl = (r: number, h: number, x: number, y: number, z: number, hex: number, seg = 8) => add(new THREE.CylinderGeometry(r, r, h, seg).toNonIndexed(), x, y, z, hex);
    // One merged float front: deck, coral canopy, turquoise trim, flower arch and wheels.
    box(3.6, 0.28, 2.1, 0, 0.55, 0, 0xe8c98a);
    box(3.8, 0.14, 2.3, 0, 0.42, 0, 0xff6b4a);
    box(3.6, 0.12, 2.1, 0, 0.74, 0, 0x2fe8d8);
    box(0.18, 1.5, 0.18, -1.6, 1.45, -0.85, 0x6b4226);
    box(0.18, 1.5, 0.18, 1.6, 1.45, -0.85, 0x6b4226);
    box(0.18, 1.5, 0.18, -1.6, 1.45, 0.85, 0x6b4226);
    box(0.18, 1.5, 0.18, 1.6, 1.45, 0.85, 0x6b4226);
    box(3.6, 0.14, 2.1, 0, 2.22, 0, 0xff6b4a);
    box(3.6, 0.3, 2.1, 0, 2.05, 0, 0xff8c5a);
    box(0.5, 1.3, 0.5, -1.1, 1.4, 0, 0x2fe8d8);
    box(0.5, 1.3, 0.5, 1.1, 1.4, 0, 0xff6b4a);
    cyl(0.32, 0.18, -1.15, 0.32, 1.05, 0x33414d);
    cyl(0.32, 0.18, 1.15, 0.32, 1.05, 0x33414d);
    cyl(0.32, 0.18, -1.15, 0.32, -1.05, 0x33414d);
    cyl(0.32, 0.18, 1.15, 0.32, -1.05, 0x33414d);
    for (let i = 0; i < 5; i++) cyl(0.16, 0.5, -1.4 + i * 0.7, 0.95, 0, STEM_COLORS[i], 6);
    const geo = mergeGeometries(parts, false);
    parts.forEach((p) => p.dispose());
    if (!geo) return;
    this.frontGeo = geo;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.position.set(FLOAT_X0, 0, FLOAT_Z);
    this.floatMesh = mesh;
    this.liveGroup.add(mesh);
    const glow = new THREE.Mesh(new THREE.SphereGeometry(0.2, 10, 8), this.glowMat);
    glow.position.set(0, 2.6, 0); glow.castShadow = false;
    glow.name = 'float-glow';
    this.floatMesh.add(glow);
  }

  private resetStems() {
    for (let i = 0; i < STEMS; i++) {
      this.lifted[i] = false; this.ripe[i] = false; this.coolUntil[i] = 0;
      _e.set(0, 0, 0); _q.setFromEuler(_e); _p.set(this.stemX[i], 0.75, CZ + 0.6);
      this.stems.setMatrixAt(i, _m.compose(_p, _q, _s));
      _c.setHex(STEM_COLORS[i]); this.stems.setColorAt(i, _c);
    }
  }

  private showStem(i: number) {
    const lifted = this.lifted[i];
    _e.set(0, 0, 0); _q.setFromEuler(_e);
    _p.set(this.stemX[i], lifted ? 1.25 : 0.75, CZ + 0.6);
    this.stems.setMatrixAt(i, _m.compose(_p, _q, _s));
    _c.setHex(lifted ? 0xffd23f : this.ripe[i] ? 0xffffff : STEM_COLORS[i]);
    this.stems.setColorAt(i, _c);
  }

  private spawnCar() {
    this.removeCar();
    try {
      this.car = this.game.spawnVehicle('sedan', new THREE.Vector3(382, 0.9, 318.2), Math.PI / 2, 0xff6b4a);
      this.car.input.handbrake = true;
    } catch { this.car = null; }
  }

  private removeCar() {
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) {
      try { this.game.removeVehicle(this.car); } catch { /* already gone */ }
    }
    this.car = null;
  }

  start() { if (!this.live && !this.disposed) this.begin(); }
  stop() { if (this.live) this.end(false, 0); }
  busy() { return this.live; }

  private begin() {
    this.live = true;
    this.liveGroup.visible = true;
    this.stems.visible = true;
    this.startAt = this.game.time;
    this.dur = 60 + Math.floor(Math.random() * 31);
    this.lifts = 0;
    this.floatX = FLOAT_X0;
    this.passAcc = 0;
    this.resetStems();
    if (this.floatMesh) this.floatMesh.position.set(this.floatX, 0, FLOAT_Z);
    try { this.ped.play('idle', 0); } catch { /* loading */ }
    this.spawnCar();
    this.game.bus.emit('mission', { kind: 'start', id: 'palm-kerb-flower-float', text: 'Lift a stem only while the float drifts past it' });
    this.game.hud.toast('FLOWER FLOAT', `Lift on the pass - ${GOAL} pay ${PAY.job} dollars`);
  }

  private end(won: boolean, partial: number) {
    if (!this.live) return;
    this.live = false;
    this.liveGroup.visible = false;
    this.stems.visible = false;
    this.removeCar();
    this.game.bus.emit('mission', { kind: won ? 'pass' : 'fail', id: 'palm-kerb-flower-float' });
    if (won) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'palm kerb flower float' });
      this.game.hud.toast('FLOAT BANKED', `+${PAY.job} dollars - ${GOAL} clean lifts`);
    } else if (partial > 0) {
      this.game.bus.emit('cash', { amount: partial, reason: 'palm kerb flower float (partial)' });
      this.game.hud.toast('FLOAT BANKED', `+${partial} dollars - ${this.lifts} clean lifts`);
    } else if (this.lifts > 0) {
      this.game.hud.toast('FLOAT DRIFTED ON', `${this.lifts} of ${GOAL} clean lifts - no pay`);
    }
    this.setHud('');
  }

  private bank() {
    if (!this.live) return;
    if (this.lifts >= GOAL) this.end(true, 0);
    else if (this.lifts >= 2) this.end(false, this.lifts * 15);
    else this.game.hud.toast('TOO FEW LIFTS', `Lift at least 2 stems on the pass first - ${this.lifts} so far`);
  }

  private liftStem(i: number) {
    if (!this.live || this.disposed || this.lifted[i]) return;
    if (this.game.time < this.coolUntil[i]) return;
    if (!this.ripe[i]) {
      // Parked-float lift: the float is not at this stem, so it costs 10 s.
      this.startAt -= PENALTY_S;
      this.coolUntil[i] = this.game.time + PENALTY_S;
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5 });
      this.game.hud.toast('PARKED FLOAT!', `${PENALTY_S} seconds off - wait for the float to drift past`);
      return;
    }
    this.lifted[i] = true;
    this.lifts++;
    this.showStem(i);
    try { this.ped.play('dance', 0.05); } catch { /* loading */ }
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5 });
    this.game.hud.toast(`STEM LIFTED ${this.lifts}/${GOAL}`, this.lifts >= GOAL ? 'Float banked!' : 'Lift on the next pass');
    if (this.lifts >= GOAL) this.end(true, 0);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    if ((cam.x - CX) ** 2 + (cam.z - CZ) ** 2 > NEAR * NEAR) { this.group.visible = false; return; }
    this.group.visible = true;
    const p = this.game.player.position;
    const pDist2 = (p.x - CX) ** 2 + (p.z - CZ) ** 2;
    const nearPlayer = pDist2 < 36 && !this.game.player.vehicle && !this.game.dead;
    if (!this.live) {
      const h = this.game.gfx.timeOfDay;
      if (h >= 10 && h < 18 && this.game.time >= this.nextAuto && pDist2 < 50 * 50) {
        this.nextAuto = this.game.time + AUTO_EVERY_S;
        this.begin();
      } else {
        this.setHud('');
        if (nearPlayer) {
          const inter = (this.game as any).interact;
          if (inter && typeof inter.offer === 'function') {
            inter.offer({
              id: 'palm-kerb-float-join', x: CX, y: 1, z: CZ, r: 6, priority: 3,
              label: `Join the flower float - ${GOAL} lifts pay ${PAY.job}`,
              act: () => this.begin(),
            });
          }
        }
        return;
      }
    }
    const left = this.dur - (this.game.time - this.startAt);
    if (left <= 0) { this.end(this.lifts >= GOAL, this.lifts >= 2 ? this.lifts * 15 : 0); return; }
    // Float is the clock: it drifts the whole run, one merged mesh.
    this.floatX = FLOAT_X0 + ((this.game.time - this.startAt) / this.dur) * (FLOAT_X1 - FLOAT_X0);
    if (this.floatMesh) this.floatMesh.position.x = this.floatX;
    // Pass check at 10 Hz only while live.
    this.passAcc += dt;
    if (this.passAcc >= 0.1) {
      this.passAcc = 0;
      for (let i = 0; i < STEMS; i++) {
        if (this.lifted[i]) continue;
        const nowRipe = Math.abs(this.floatX - this.stemX[i]) <= PASS_HALF;
        if (nowRipe !== this.ripe[i]) { this.ripe[i] = nowRipe; this.showStem(i); }
      }
    }
    if ((cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < 120 * 120) {
      this.ped.update(dt);
      this.ped.object.rotation.y = Math.atan2(p.x - (CX - 2), p.z - (CZ - 1.4));
    }
    this.glowMat.emissiveIntensity = 2 + Math.sin(this.game.time * 6) * 0.7;
    if (pDist2 < 625) this.setHud(`FLOAT ${this.lifts}/${GOAL} - ${Math.ceil(left)}s - lift on the pass`);
    else this.setHud('');
    this.game.frameBlips.push(this.blip);
    const inter = (this.game as any).interact;
    if (!inter || typeof inter.offer !== 'function') return;
    // Nearest unlifted stem within reach: one offer, tap to lift on the pass.
    let best = -1, bestD = 16;
    for (let i = 0; i < STEMS; i++) {
      if (this.lifted[i] || this.game.time < this.coolUntil[i]) continue;
      const d = (p.x - this.stemX[i]) ** 2 + (p.z - (CZ + 0.6)) ** 2;
      if (d < bestD) { bestD = d; best = i; }
    }
    if (best >= 0 && !this.game.player.vehicle && !this.game.dead) {
      inter.offer({
        id: 'palm-kerb-float-lift', x: this.stemX[best], y: 1, z: CZ + 0.6, r: 4, priority: 4,
        label: this.ripe[best] ? `Lift stem on the pass - ${this.lifts}/${GOAL}` : `Lift stem (float not here - costs ${PENALTY_S}s)`,
        act: () => this.liftStem(best),
      });
    }
    if (this.lifts >= 2 && !this.game.player.vehicle && !this.game.dead && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 36) {
      inter.offer({
        id: 'palm-kerb-float-bank', x: CX, y: 1, z: CZ, r: 5, priority: 4,
        label: this.lifts >= GOAL ? `Bank the float - ${PAY.job} dollars` : `Bank the float early - ${this.lifts * 15} dollars`,
        act: () => this.bank(),
      });
    }
  }

  debug() {
    return { active: this.live, visible: this.group.visible, lifts: this.lifts, floatX: Math.round(this.floatX * 10) / 10, left: this.live ? Math.max(0, Math.round(this.dur - (this.game.time - this.startAt))) : 0 };
  }

  dispose() {
    this.disposed = true;
    this.live = false;
    this.ring.remove();
    this.stems.dispose();
    this.frontGeo?.dispose();
    this.glowMat.dispose();
    this.removeCar();
    this.game.gfx.scene.remove(this.group);
    this.hud?.remove();
    delete (this.game as any).palmKerbFlowerFloat;
  }
}

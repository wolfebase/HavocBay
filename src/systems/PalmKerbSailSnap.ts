/**
 * S4107 - Palm Flats kerb sail snap.
 * The chain is the sail: one snapped spar drops the next sail down the
 * rig, so you catch only the first fall and the chain dies. Catching a
 * standing sail costs 10 s. 6 chain catches pay PAY.job. Auto-starts every
 * 6 real minutes at 11:00-19:00, lasts 60-90 s. At rest only the SAIL
 * neon and one 3 m ring show at 436, -316 (pavement north of z = -328).
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import type { Vehicle } from '../entities/Vehicle';
import { PAY } from './Bank';

const CX = 436, CZ = -316;
const NEAR = 300;
const SAILS = 8;
const GOAL = 6;
const PENALTY_S = 10;
const FALL_S = 0.9; // one sail falling, then the next drops
const AUTO_EVERY_S = 360;
const SAIL_COLORS = [0xff6b4a, 0x2fe8d8, 0xe8c98a, 0xff6b4a, 0x2fe8d8, 0xe8c98a, 0xff6b4a, 0x2fe8d8];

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

export class PalmKerbSailSnap implements System {
  static anchor = { x: CX, z: CZ, r: 40 };
  private group = new THREE.Group();
  private liveGroup = new THREE.Group();
  private ring!: InstHandle;
  private sails: InstBatch;
  private blip = { x: CX, z: CZ, color: '#ff8c5a', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private rigger: CharacterModel;
  private car: Vehicle | null = null;
  private frontGeo: THREE.BufferGeometry | null = null;
  private lanternMat = mats.unique({ color: 0x332211, emissive: 0x2fe8d8, emissiveIntensity: 1.4 });
  private live = false;
  private startAt = 0;
  private dur = 75;
  private catches = 0;
  private chain = -1; // falling sail index, -1 = sails standing
  private fallT = 0; // time left on the current fall
  private waitT = 0; // pause before the next snap
  private chainAcc = 0;
  private nextAuto = -1e9;
  private disposed = false;

  constructor(private game: Game) {
    (game as any).palmKerbSailSnap = this;
    this.group.name = 'palm-kerb-sail-snap';
    this.liveGroup.name = 'palm-kerb-sail-snap-live';
    this.liveGroup.visible = false;
    this.group.add(this.liveGroup);
    props.add(this.group, 'neon', { x: CX, y: 4.2, z: CZ, rotY: Math.PI, text: 'SAIL', color: 0x2fe8d8 });
    this.ring = inst.add('ring', { x: CX, y: 0.05, z: CZ, scale: 3, color: 0xff8c5a, owner: this.group });
    this.buildRig();
    props.add(this.liveGroup, 'lamp', { x: CX - 5.2, z: CZ - 2.6, color: 0xffd27a });
    props.add(this.liveGroup, 'floodlight', { x: CX + 5.2, z: CZ - 2.6, rotY: Math.PI, color: 0xff6b4a });
    props.add(this.liveGroup, 'cones', { x: CX - 4, z: CZ + 4.2, rotY: Math.PI / 2, color: 0xff8c5a });
    this.sails = inst.batch('box', SAILS, { owner: this.liveGroup, base: new THREE.Matrix4().makeScale(1.7, 2.1, 0.14) });
    this.sails.visible = false;
    this.resetSails();
    this.rigger = new CharacterModel(MODELS.man);
    try { this.rigger.applyLook(randomLook('worker', false, () => 0.41)); } catch { /* queued */ }
    this.rigger.object.position.set(CX - 2, 0, CZ - 1.2);
    this.rigger.object.rotation.y = Math.PI;
    this.rigger.whenReady.then(() => { if (!this.disposed) { try { this.rigger.play('idle', 0); } catch { /* loading */ } } }).catch(() => {});
    this.liveGroup.add(this.rigger.object);
    game.gfx.scene.add(this.group);
    try {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffb27a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      game.hud.region('bc').appendChild(this.hud);
    } catch { /* HUD-less */ }
  }

  private buildRig() {
    const parts: THREE.BufferGeometry[] = [];
    const add = (g: THREE.BufferGeometry, x: number, y: number, z: number, hex: number) => { g.translate(x, y, z); parts.push(tint(g, hex)); };
    const box = (w: number, h: number, d: number, x: number, y: number, z: number, hex: number) => add(new THREE.BoxGeometry(w, h, d).toNonIndexed(), x, y, z, hex);
    const cyl = (r: number, h: number, x: number, y: number, z: number, hex: number) => add(new THREE.CylinderGeometry(r, r, h, 8).toNonIndexed(), x, y, z, hex);
    // Two masts, a top beam and a spar rail the sails hang from, on the pavement.
    box(0.4, 5.2, 0.4, CX - 5, 2.6, CZ - 3.6, 0x8a5a3a);
    box(0.4, 5.2, 0.4, CX + 5, 2.6, CZ - 3.6, 0x8a5a3a);
    box(11, 0.4, 0.4, CX, 5.1, CZ - 3.6, 0x6b4226);
    box(11, 0.3, 0.3, CX, 4.05, CZ - 3.6, 0x9c3a28);
    box(0.9, 0.35, 0.9, CX - 5, 0.18, CZ - 3.6, 0xe8c98a);
    box(0.9, 0.35, 0.9, CX + 5, 0.18, CZ - 3.6, 0xe8c98a);
    for (let i = 0; i < SAILS; i++) {
      const x = CX - 7.5 + i * 2.14;
      box(0.14, 0.5, 0.14, x, 3.7, CZ - 3.6, 0x445060); // spar pin above each sail
      box(0.14, 0.12, 0.7, x, 2.1, CZ - 3.35, 0x445060); // foot bar
    }
    // Head board in sand, coral and turquoise.
    box(9, 1.1, 0.3, CX, 1.5, CZ - 5.4, 0xe8c98a);
    box(9.3, 0.18, 0.34, CX, 2.12, CZ - 5.4, 0xff6b4a);
    box(9.3, 0.18, 0.34, CX, 0.88, CZ - 5.4, 0x2fe8d8);
    box(0.4, 1.1, 0.3, CX - 4.3, 1.5, CZ - 5.4, 0xff6b4a);
    box(0.4, 1.1, 0.3, CX + 4.3, 1.5, CZ - 5.4, 0xff6b4a);
    cyl(0.07, 0.9, CX, 4.9, CZ - 3.6, 0x445060); // lantern pole
    const geo = mergeGeometries(parts, false);
    parts.forEach((p) => p.dispose());
    if (!geo) return;
    this.frontGeo = geo;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.liveGroup.add(mesh);
    const lantern = new THREE.Mesh(new THREE.SphereGeometry(0.22, 10, 8), this.lanternMat);
    lantern.position.set(CX, 5.45, CZ - 3.6);
    lantern.castShadow = false;
    this.liveGroup.add(lantern);
  }

  private sailX(i: number) { return CX - 7.5 + i * 2.14; }

  private resetSails() {
    for (let i = 0; i < SAILS; i++) {
      _e.set(0, 0, 0); _q.setFromEuler(_e); _p.set(this.sailX(i), 3.0, CZ - 3.4);
      this.sails.setMatrixAt(i, _m.compose(_p, _q, _s));
      _c.setHex(SAIL_COLORS[i]); this.sails.setColorAt(i, _c);
    }
  }

  private laySail(i: number) {
    _e.set(Math.PI / 2.3, 0, 0.25); _q.setFromEuler(_e); _p.set(this.sailX(i), 0.12, CZ - 3.4 + 0.4);
    this.sails.setMatrixAt(i, _m.compose(_p, _q, _s));
  }

  private spawnCar() {
    this.removeCar();
    try {
      this.car = this.game.spawnVehicle('sedan', new THREE.Vector3(CX + 7, 0.9, CZ + 3.2), Math.PI / 2, 0xff8c5a);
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
  stop() { if (this.live) this.end(false); }
  busy() { return this.live; }

  private begin() {
    this.live = true;
    this.liveGroup.visible = true;
    this.sails.visible = true;
    this.startAt = this.game.time;
    this.dur = 60 + Math.floor(Math.random() * 31);
    this.catches = 0;
    this.chain = -1;
    this.waitT = 1.2;
    this.resetSails();
    try { this.rigger.play('idle', 0); } catch { /* loading */ }
    this.ring.setColor(0xff8c5a);
    this.spawnCar();
    this.game.bus.emit('mission', { kind: 'start', id: 'palm-kerb-sail-snap', text: 'Catch the first falling sail - the chain dies when you do' });
    this.game.hud.toast('SAIL SNAP', `Catch the first fall - ${GOAL} pay ${PAY.job}`);
  }

  private end(won: boolean) {
    if (!this.live) return;
    this.live = false;
    this.chain = -1;
    this.liveGroup.visible = false;
    this.sails.visible = false;
    this.ring.setColor(0x2fe8d8);
    this.removeCar();
    this.game.bus.emit('mission', { kind: won ? 'pass' : 'fail', id: 'palm-kerb-sail-snap' });
    if (won) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'palm kerb sail snap' });
      this.game.hud.toast('CHAIN CAUGHT', `+${PAY.job} dollars - ${GOAL} first falls`);
    } else if (this.catches > 0) {
      this.game.hud.toast('SAILS DOWN', `${this.catches} of ${GOAL} first falls - no pay`);
    }
    this.setHud('');
  }

  private catchSail() {
    if (!this.live || this.disposed) return;
    if (this.chain < 0) {
      // Standing sail: no fall to catch, costs 10 s.
      this.startAt -= PENALTY_S;
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5 });
      this.game.hud.toast('STANDING SAIL!', `${PENALTY_S} seconds off - wait for the first fall`);
      return;
    }
    if (this.chain > 0) {
      this.game.hud.toast('FIRST FALL MISSED', 'Only the first falling sail counts - the chain rolls on');
      return;
    }
    this.catches++;
    this.chain = -1;
    this.waitT = 1.6;
    try { this.rigger.play('dance', 0.05); } catch { /* loading */ }
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5 });
    this.game.hud.toast(`FIRST FALL CAUGHT ${this.catches}/${GOAL}`, this.catches >= GOAL ? 'Chain banked!' : 'Chain dies - next snap soon');
    if (this.catches >= GOAL) this.end(true);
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
      if (h >= 11 && h < 19 && this.game.time >= this.nextAuto && pDist2 < 50 * 50) {
        this.nextAuto = this.game.time + AUTO_EVERY_S;
        this.begin();
      } else {
        this.setHud('');
        if (nearPlayer) {
          const inter = (this.game as any).interact;
          if (inter && typeof inter.offer === 'function') {
            inter.offer({
              id: 'palm-kerb-sail-join', x: CX, y: 1, z: CZ, r: 6, priority: 3,
              label: `Join the sail snap - ${GOAL} first falls pay ${PAY.job}`,
              act: () => this.begin(),
            });
          }
        }
        return;
      }
    }
    const left = this.dur - (this.game.time - this.startAt);
    if (left <= 0) { this.end(false); return; }
    // Chain check at 10 Hz only while live.
    this.chainAcc += dt;
    if (this.chainAcc >= 0.1) {
      this.chainAcc = 0;
      if (this.chain < 0) {
        this.waitT -= 0.1;
        if (this.waitT <= 0) {
          this.chain = 0; this.fallT = FALL_S;
          (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/whoosh_001.ogg', { volume: 0.6, position: new THREE.Vector3(CX, 3, CZ - 3) });
          this.game.hud.toast('SPAR SNAPPED!', 'Catch the first fall now');
        }
      } else {
        this.fallT -= 0.1;
        // Animate the falling sail each 10 Hz tick, then drop the next.
        const f = 1 - Math.max(0, this.fallT) / FALL_S;
        _e.set(f * 1.1, 0, f * 0.35); _q.setFromEuler(_e);
        _p.set(this.sailX(this.chain) + f * 0.5, 3.0 - f * 2.85, CZ - 3.4);
        this.sails.setMatrixAt(this.chain, _m.compose(_p, _q, _s));
        if (this.fallT <= 0) {
          this.laySail(this.chain);
          if (this.chain >= SAILS - 1) {
            this.chain = -1; this.waitT = 2.2;
            this.game.hud.toast('CHAIN RAN AWAY', 'The whole rig dropped - next snap soon');
          } else {
            this.chain++; this.fallT = FALL_S;
          }
        }
      }
    }
    if ((cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < 120 * 120) {
      this.rigger.update(dt);
      this.rigger.object.rotation.y = Math.atan2(-(p.x - (CX - 2)), -(p.z - (CZ - 1.2)));
    }
    this.lanternMat.emissiveIntensity = this.live ? 2 + Math.sin(this.game.time * 8) * 0.8 : 1.2;
    if (pDist2 < 625) {
      this.setHud(this.chain >= 0
        ? `SAIL FALLING - catch it! ${this.catches}/${GOAL} - ${Math.ceil(left)}s`
        : `SAIL SNAP ${this.catches}/${GOAL} - ${Math.ceil(left)}s - next snap soon`);
    } else this.setHud('');
    this.game.frameBlips.push(this.blip);
    if (nearPlayer) {
      const inter = (this.game as any).interact;
      if (inter && typeof inter.offer === 'function') {
        inter.offer({
          id: 'palm-kerb-sail-catch', x: CX, y: 1, z: CZ, r: 6, priority: 4,
          label: this.chain === 0 ? `Catch the falling sail - ${this.catches}/${GOAL}` : this.chain > 0 ? 'Too late - first fall gone' : `Catch a sail (standing - costs ${PENALTY_S}s)`,
          act: () => this.catchSail(),
        });
      }
    }
  }

  debug() {
    return { active: this.live, visible: this.group.visible, catches: this.catches, chain: this.chain, left: this.live ? Math.max(0, Math.round(this.dur - (this.game.time - this.startAt))) : 0 };
  }

  dispose() {
    this.disposed = true;
    this.live = false;
    this.ring.remove();
    this.sails.dispose();
    this.frontGeo?.dispose();
    this.lanternMat.dispose();
    this.removeCar();
    this.game.gfx.scene.remove(this.group);
    this.hud?.remove();
    delete (this.game as any).palmKerbSailSnap;
  }
}

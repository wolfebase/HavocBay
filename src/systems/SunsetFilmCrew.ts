/**
 * S4126 - Sunset Film Crew, the take-hold rebuild.
 * At rest: only a turquoise FILM neon and one small ring (<= 3 m) on
 * the east pavement of street x = 328 at 340, 470. Pay PAY.petty to
 * start a 150-second shoot: one merged coral film front with camera
 * rail, camera and take board, a real parked car at the kerb, and a
 * front lamp that pulses while the crew holds a take. Tap to work
 * only while a take is held; working a broken take costs 10 seconds.
 * Six clean takes bank PAY.job. Dropping a prop into the lane adds
 * 25 heat. Show spot: 328,2,470,17,340,2,470.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';

const CX = 340, CZ = 470;
const NEAR = 300;
const SHOOT_LEN = 150;
const NEED = 6;
const HOLD_T = 4.2;
const BREAK_T = 2.4;
const PERIOD = HOLD_T + BREAK_T;

function tint(geo: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex);
  const n = geo.attributes.position.count;
  const arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  geo.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return geo;
}

export class SunsetFilmCrew implements System {
  static anchor = { x: CX, z: CZ, r: 40 };
  private group = new THREE.Group();
  private liveGroup = new THREE.Group();
  private ring: InstHandle;
  private staticGeo: THREE.BufferGeometry | null = null;
  private lightMat = mats.unique({ color: 0x112211, emissive: 0x22ff66, emissiveIntensity: 1.4 });
  private lightGeo = new THREE.BoxGeometry(0.06, 0.36, 0.72);
  private lightMesh: THREE.Mesh;
  private car: Vehicle | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private lastHudSec = -1;
  private blip: Blip = { x: CX, z: CZ, color: '#2fd8ff', size: 9 };
  private live = false;
  private left = 0;
  private shootT = 0;
  private takes = 0;
  private nextCutAt = 0;
  private lastHold = -1;
  private dropCd = 0;
  private dropN = 0;
  private dropped: InstHandle | null = null;
  private disposed = false;

  constructor(private game: Game) {
    (game as any).sunsetFilmCrew = this;
    this.group.name = 'sunset-film-crew';
    this.group.add(this.liveGroup);
    this.liveGroup.visible = false;
    this.ring = inst.add('ring', { x: CX, y: 0.05, z: CZ, scale: 1.4, color: 0x8a8fa0, owner: this.group });
    // Rest state: only the FILM sign (liveGroup stays hidden).
    props.add(this.group, 'neon', { x: 338, y: 3.4, z: CZ, rotY: -Math.PI / 2, text: 'FILM', color: 0x2fd8ff });
    this.buildSet();
    this.buildLiveProps();
    this.lightMesh = new THREE.Mesh(this.lightGeo, this.lightMat);
    this.lightMesh.position.set(340.7, 1.6, 468);
    this.lightMesh.castShadow = false;
    this.liveGroup.add(this.lightMesh);
    game.gfx.scene.add(this.group);
    try {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#a8ecff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      game.hud.region('bc').appendChild(this.hud);
    } catch { /* HUD-less: shooting still works */ }
  }

  private buildSet() {
    const parts: THREE.BufferGeometry[] = [];
    const add = (g: THREE.BufferGeometry, x: number, y: number, z: number, hex: number) => {
      const t = g.toNonIndexed(); t.translate(x, y, z); parts.push(tint(t, hex));
    };
    // Coral set front facing the road (-x), 16 m long.
    add(new THREE.BoxGeometry(0.18, 3.2, 16), 342.5, 1.6, CZ, 0xff7a5c);
    add(new THREE.BoxGeometry(0.5, 0.25, 16.6), 342.5, 0.12, CZ, 0x8a3b2a);
    add(new THREE.BoxGeometry(0.22, 0.3, 16.2), 342.5, 3.35, CZ, 0x2fd8ff);
    for (let i = 0; i < 4; i++) {
      add(new THREE.BoxGeometry(0.06, 2.4, 3.2), 342.28, 1.6, 464 + i * 4, 0xf2e3c6);
      add(new THREE.BoxGeometry(0.1, 3.2, 0.18), 342.3, 1.6, 462.5 + i * 4, 0x2fd8ff);
    }
    const sun = new THREE.CircleGeometry(0.55, 24); sun.rotateY(-Math.PI / 2);
    const st = sun.toNonIndexed(); st.translate(342.18, 2.1, CZ); parts.push(tint(st, 0xffd23f));
    // Camera gantry over the pavement, camera facing the road.
    add(new THREE.BoxGeometry(0.22, 4.4, 0.22), 339.5, 2.2, 465, 0x2b2f38);
    add(new THREE.BoxGeometry(0.22, 4.4, 0.22), 339.5, 2.2, 475, 0x2b2f38);
    add(new THREE.BoxGeometry(0.3, 0.3, 10.6), 339.5, 4.45, CZ, 0x2b2f38);
    add(new THREE.BoxGeometry(0.9, 0.55, 0.6), 339.5, 3.9, CZ, 0x23262e);
    add(new THREE.BoxGeometry(0.95, 0.1, 0.65), 339.5, 3.6, CZ, 0x17191f);
    const lens = new THREE.CylinderGeometry(0.17, 0.21, 0.5, 16); lens.rotateZ(Math.PI / 2);
    add(lens, 338.9, 3.9, CZ, 0x3a4150);
    add(new THREE.BoxGeometry(0.5, 0.08, 0.08), 339.5, 4.25, CZ, 0xff7a5c);
    // Camera rail on the pavement (dolly track) with four wheels.
    add(new THREE.BoxGeometry(0.7, 0.12, 17.4), 340.2, 0.18, CZ, 0x39404d);
    add(new THREE.BoxGeometry(0.72, 0.1, 0.14), 340.2, 0.29, 461.6, 0xff7a5c);
    add(new THREE.BoxGeometry(0.72, 0.1, 0.14), 340.2, 0.29, 478.4, 0xff7a5c);
    for (let i = 0; i < 4; i++) {
      const wheel = new THREE.CylinderGeometry(0.14, 0.14, 0.1, 12); wheel.rotateX(Math.PI / 2);
      add(wheel, 340.2, 0.14, 464 + i * 4, 0x17191f);
    }
    // Take board: dark slate with coral stripes, propped by the front.
    add(new THREE.BoxGeometry(0.08, 1.5, 1.3), 341.2, 0.85, 466, 0x23262e);
    for (let i = 0; i < 3; i++) add(new THREE.BoxGeometry(0.1, 0.22, 1.3), 341.2, 1.45 - i * 0.4, 466, i % 2 ? 0x2fd8ff : 0xff7a5c);
    add(new THREE.BoxGeometry(0.06, 0.5, 0.06), 341.2, 0.25, 465.4, 0x2b2f38);
    add(new THREE.BoxGeometry(0.06, 0.5, 0.06), 341.2, 0.25, 466.6, 0x2b2f38);
    // Clapper stand and dark board; the light panel is its own mesh.
    add(new THREE.BoxGeometry(0.08, 1.4, 0.08), 340.8, 0.7, 468, 0x2b2f38);
    add(new THREE.BoxGeometry(0.08, 0.55, 0.9), 340.8, 1.55, 468, 0x6b4a2f);
    const geo = mergeGeometries(parts, false);
    parts.forEach((p) => p.dispose());
    if (!geo) return;
    this.staticGeo = geo;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.55, metalness: 0.35 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    this.liveGroup.add(mesh);
  }

  private buildLiveProps() {
    props.add(this.liveGroup, 'desk', { x: 344.5, z: 477, rotY: -Math.PI / 2, text: 'TAKE', color: 0x2fd8ff });
    props.add(this.liveGroup, 'stall', { x: 344.5, z: 463, rotY: -Math.PI / 2, text: 'SUNSET', color: 0xff7a5c });
    props.add(this.liveGroup, 'lamp', { x: 338.5, z: 477.5, color: 0xffd27a });
    props.add(this.liveGroup, 'floodlight', { x: 338.5, z: 462.5, rotY: Math.PI / 2, color: 0x2fd8ff });
    props.add(this.liveGroup, 'cones', { x: 338.5, z: 468, rotY: 0.4 });
  }

  start() { if (!this.live && !this.disposed) this.beginShoot(); }
  stop() { if (this.live) this.endShoot(false); }
  busy() { return this.live; }

  private tryStart() {
    if (this.live || this.disposed) return;
    if (!charge(this.game, PAY.petty, 'sunset film crew shoot')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars needed to book the set`);
      return;
    }
    this.beginShoot();
  }

  private beginShoot() {
    this.live = true;
    this.left = SHOOT_LEN;
    this.shootT = 0;
    this.takes = 0;
    this.nextCutAt = 0;
    this.lastHold = -1;
    this.dropCd = 0;
    this.lastHudSec = -1;
    this.liveGroup.visible = true;
    this.spawnCar();
    this.game.hud.toast('FILM SHOOT', `Work only while the lamp holds - ${NEED} clean takes pay ${PAY.job} dollars`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/drop_002.ogg', { volume: 0.4 });
  }

  private spawnCar() {
    this.removeCar();
    try {
      const kind = 'sedan' in VEHICLE_SPECS ? 'sedan' : 'van';
      // Parked on the pavement east of street x = 328 (road edge 337), not in a lane.
      this.car = this.game.spawnVehicle(kind, new THREE.Vector3(340, 0.9, 478), 0, 0xff7a5c);
      this.car.input.handbrake = true;
    } catch { this.car = null; }
  }

  private removeCar() {
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) this.game.removeVehicle(this.car);
    this.car = null;
  }

  private clearDropped() {
    if (this.dropped) { this.dropped.remove(); this.dropped = null; }
  }

  private dropProp() {
    if (!this.live || this.disposed || this.game.time < this.dropCd) return;
    this.dropCd = this.game.time + 8;
    this.dropN++;
    this.clearDropped();
    this.dropped = inst.add('cone', { x: 328, y: 0.05, z: CZ - 6 + this.dropN * 3, scale: 1, color: 0xff5a2a, owner: this.group });
    try { this.game.wanted.addHeat(25); } catch { /* wanted may be absent */ }
    try { (this.game as any).pedestrians?.scare?.(new THREE.Vector3(328, 0, CZ), 18); } catch { /* no crowd */ }
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.4 });
    this.game.hud.toast('PROP IN THE LANE', '+25 heat - the cameras saw it');
  }

  private endShoot(banked: boolean) {
    if (!this.live) return;
    this.live = false;
    this.liveGroup.visible = false;
    this.clearDropped();
    this.removeCar();
    this.ring.setColor(0x8a8fa0);
    this.setHud('');
    if (banked) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'sunset film crew six clean takes' });
      this.game.hud.toast('SHOOT BANKED', `${NEED} clean takes - +${PAY.job} dollars`);
    } else if (this.left <= 0) {
      this.game.hud.toast('SHOOT OVER', `Only ${this.takes}/${NEED} clean takes - no pay`);
    }
  }

  private isHold(): boolean {
    if (!this.live) return false;
    return (this.shootT % PERIOD) < HOLD_T;
  }

  private cut() {
    if (!this.live || this.disposed || this.game.time < this.nextCutAt) return;
    this.nextCutAt = this.game.time + 1;
    if (this.isHold()) {
      this.takes++;
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5 });
      if (this.takes >= NEED) this.endShoot(true);
      else this.game.hud.toast('CLEAN TAKE', `${this.takes}/${NEED} - work only while the lamp holds`);
    } else {
      this.left = Math.max(0, this.left - 10);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5 });
      this.game.hud.toast('BROKEN TAKE', 'Worked while the take was broken - 10 seconds off the shoot');
      if (this.left <= 0) this.endShoot(false);
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    if ((cam.x - CX) ** 2 + (cam.z - CZ) ** 2 > NEAR * NEAR) { this.group.visible = false; this.setHud(''); return; }
    this.group.visible = true;
    const p = this.game.player.position;
    const near = (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 36;
    const onFoot = !this.game.player.vehicle && !this.game.dead;
    if (!this.live) {
      this.setHud('');
      if (onFoot && near) {
        const inter = (this.game as any).interact;
        if (inter && typeof inter.offer === 'function') {
          inter.offer({ id: 'sunset-film-crew-start', x: CX, y: 1, z: CZ, r: 5, priority: 4, label: `Book the shoot - ${PAY.petty} dollars`, act: () => this.tryStart() });
        }
      }
      return;
    }
    const d = Math.min(dt, 0.05);
    this.left -= d;
    this.shootT += d;
    if (this.left <= 0) { this.endShoot(false); return; }
    const hold = this.isHold() ? 1 : 0;
    if (hold !== this.lastHold) {
      this.lastHold = hold;
      this.lightMat.emissive.setHex(hold ? 0x22ff66 : 0xff2222);
      this.lightMat.color.setHex(hold ? 0x22ff66 : 0xff2222);
      this.ring.setColor(hold ? 0x22ff66 : 0xff4444);
    }
    // Front lamp pulses on its one unique emissive material: bright while held, dull while broken.
    this.lightMat.emissiveIntensity = hold ? 1.3 + Math.sin(this.game.time * 9) * 0.7 : 0.35 + Math.sin(this.game.time * 4) * 0.15;
    const sec = Math.ceil(this.left);
    if (sec !== this.lastHudSec) {
      this.lastHudSec = sec;
      this.setHud(`${hold ? 'TAKE HELD' : 'TAKE BROKEN'} - work ${this.takes}/${NEED} - ${sec}s left`);
    }
    this.game.frameBlips.push(this.blip);
    const inter = (this.game as any).interact;
    if (onFoot && inter && typeof inter.offer === 'function') {
      if (near) {
        inter.offer({
          id: 'sunset-film-crew-cut', x: CX, y: 1, z: CZ, r: 5, priority: 4, hold: 1,
          label: hold ? `Work take ${this.takes + 1}/${NEED} - lamp holds` : 'Work take - broken, costs 10s',
          act: () => this.cut(),
        });
      }
      const dx = p.x - 344.5, dz = p.z - 477;
      if (dx * dx + dz * dz < 25) {
        inter.offer({ id: 'sunset-film-crew-drop-prop', x: 344.5, y: 1, z: 477, r: 5, priority: 4, label: 'Drop a prop in the lane - +25 heat', act: () => this.dropProp() });
      }
    }
  }

  debug() {
    return { active: this.live, visible: this.group.visible, takes: this.takes, hold: this.isHold(), left: this.live ? Math.ceil(this.left) : 0, car: !!this.car, dropped: !!this.dropped };
  }

  dispose() {
    this.disposed = true;
    this.live = false;
    this.clearDropped();
    this.removeCar();
    this.ring.remove();
    this.game.gfx.scene.remove(this.group);
    this.staticGeo?.dispose();
    this.lightGeo.dispose();
    this.lightMat.dispose();
    this.hud?.remove();
    delete (this.game as any).sunsetFilmCrew;
  }
}

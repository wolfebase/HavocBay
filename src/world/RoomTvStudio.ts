/**
 * S3427 - TV Studio, now the camera picks the shot (Palm Flats, CX 525, CZ -82, ground y 0).
 * Exterior rebuild: one stucco studio front on the north pavement (z -72.8, facing the road
 * at z -82), a coral camera rail, a lettered neon TV STUDIO sign and a single panning camera
 * rig. The camera is the director: it sweeps the set on its own, so a mark only counts while
 * the lens is on you. Book the In Frame shoot at the desk for PAY.petty: 120 s, 6 marks,
 * hold each mark only while in frame - an off-camera hold costs 10 s. 6 in-frame marks
 * bank PAY.job. At rest: the front, one ring (<= 3 m) at the desk, one parked car at the kerb.
 * PropKit props: neon, desk, lamp, floodlight, stall, sign (6). Two own materials.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from '../systems/Bank';
import { charge } from '../core/Wallet';
import type { Vehicle } from '../entities/Vehicle';

const CX = 525, CZ = -82;
const FZ = -72.8;          // facade face, on the north pavement, 9.2 m off the road centre
const MARK_Z = -68.5;      // marks on the pavement, north of the facade
const DESK_X = CX, DESK_Z = -66.2;
const NEAR = 300;
const HOLD_S = 1.1;
const SHOOT_S = 120;
const MARK_X: number[] = [];
for (let i = 0; i < 6; i++) MARK_X.push(CX - 9 + i * 3.6);

const SAND = 0xe8d9b0, STUCCO = 0xf2e6cf, CORAL = 0xff6a5e, TEAL = 0x2ec4b6, DARK = 0x2a2f36,
  GLASS = 0x1d4e5f, STEEL = 0x8a95a0, WOOD = 0x9a6b3f, WHITE = 0xf8f4e8;

interface Shoot { left: number; marks: number; }

export class RoomTvStudio implements System {
  static anchor = { x: CX, z: CZ, r: 30 };
  private group = new THREE.Group();
  private ring!: InstHandle;
  private rig = new THREE.Group();
  private lampMat = mats.unique({ color: 0x2a1c08, emissive: 0xffb03a, emissiveIntensity: 1.2, roughness: 0.4 });
  private myGeos: THREE.BufferGeometry[] = [];
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private pan = 0;             // camera sweep phase, rad-ish
  private shoot: Shoot | null = null;
  private car: Vehicle | null = null;
  private disposed = false;
  private lastRingColor = -1;
  private lastRingMark = -1;
  private blip = { x: CX, z: MARK_Z, color: '#ff6a5e', size: 8 };

  constructor(private game: Game) {
    (game as any).tvStudio = this;
    this.group.name = 'tv-studio-front';
    this.game.gfx.scene.add(this.group);
    this.buildFront();
    this.buildRig();
    this.ring = inst.add('ring', { x: DESK_X, y: 0.05, z: DESK_Z, scale: 2.5, color: CORAL, owner: this.group });
    this.spawnCar();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
  }

  private part(parts: THREE.BufferGeometry[], w: number, h: number, d: number, x: number, cy: number, z: number, hex: number, rx = 0, ry = 0, rz = 0) {
    const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
    if (rx) g.rotateX(rx); if (ry) g.rotateY(ry); if (rz) g.rotateZ(rz);
    g.translate(x, cy, z);
    const c = new THREE.Color(hex), n = g.getAttribute('position').count, arr = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
    g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
    parts.push(g);
  }

  private merged(parts: THREE.BufferGeometry[], name: string): void {
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.myGeos.push(geo);
    const m = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.78, metalness: 0.08 }));
    m.name = name; m.castShadow = false; m.receiveShadow = true;
    this.group.add(m);
  }

  private buildFront() {
    const p: THREE.BufferGeometry[] = [];
    // stucco studio front: main wall, parapet, coral cornice, teal awning band
    this.part(p, 16, 4.6, 0.7, CX, 2.3, FZ, STUCCO);
    this.part(p, 16.8, 0.5, 1.0, CX, 4.85, FZ, CORAL);
    this.part(p, 16.8, 0.18, 1.1, CX, 5.18, FZ, TEAL);
    this.part(p, 15.2, 1.1, 0.25, CX, 3.55, FZ + 0.45, TEAL);          // awning band
    for (let i = 0; i < 8; i++) this.part(p, 0.16, 1.1, 0.3, CX - 6.9 + i * 1.97, 3.55, FZ + 0.5, CORAL);
    // door + two glass windows, recessed dark panels with coral frames
    this.part(p, 2.0, 3.0, 0.2, CX, 1.5, FZ + 0.42, DARK);
    this.part(p, 2.2, 0.14, 0.24, CX, 3.05, FZ + 0.42, CORAL);
    for (const s of [-1, 1]) {
      this.part(p, 3.4, 2.2, 0.2, CX + s * 5.2, 1.7, FZ + 0.42, GLASS);
      this.part(p, 3.6, 0.14, 0.24, CX + s * 5.2, 2.86, FZ + 0.42, CORAL);
      this.part(p, 0.14, 2.2, 0.24, CX + s * 5.2, 1.7, FZ + 0.42, CORAL);
    }
    // sand plinth + coral camera rail along the front (posts + beam)
    this.part(p, 17.4, 0.3, 1.6, CX, 0.15, FZ + 0.4, SAND);
    for (const s of [-1, 1]) this.part(p, 0.22, 2.7, 0.22, CX + s * 7.6, 1.35, FZ + 1.0, STEEL);
    this.part(p, 15.6, 0.18, 0.18, CX, 2.72, FZ + 1.0, CORAL);
    this.part(p, 15.6, 0.08, 0.08, CX, 2.56, FZ + 1.0, TEAL);
    // set dressing: sand strip, turquoise curb line, coral side panels
    this.part(p, 15, 0.06, 5.4, CX, 0.03, -69.4, SAND);
    this.part(p, 15, 0.08, 0.14, CX, 0.04, -66.9, TEAL);
    for (const s of [-1, 1]) this.part(p, 0.8, 1.6, 0.5, CX + s * 10.4, 0.8, FZ + 0.3, CORAL);
    this.merged(p, 'tv-studio-front');
    // ON AIR strip on the parapet: same unique emissive material as the camera lamp
    const stripGeo = new THREE.BoxGeometry(4.4, 0.32, 0.1);
    this.myGeos.push(stripGeo);
    const strip = new THREE.Mesh(stripGeo, this.lampMat);
    strip.name = 'tv-studio-onair'; strip.position.set(CX, 4.85, FZ + 0.52); strip.castShadow = false;
    this.group.add(strip);
    // six PropKit props: neon sign, desk (shoot start), lamp, floodlight, stall, sign
    props.add(this.group, 'neon', { x: CX, y: 4.1, z: FZ + 0.55, text: 'TV STUDIO', color: TEAL });
    props.add(this.group, 'desk', { x: DESK_X, z: DESK_Z, rotY: 0, text: 'ON AIR', color: CORAL });
    props.add(this.group, 'lamp', { x: CX - 8.4, z: FZ + 1.6, color: 0xffd98a });
    props.add(this.group, 'floodlight', { x: CX + 8.4, z: FZ + 1.6, rotY: Math.PI, color: TEAL });
    props.add(this.group, 'stall', { x: CX - 11, z: MARK_Z, rotY: 0.15, text: 'GREEN ROOM', color: CORAL });
    props.add(this.group, 'sign', { x: CX + 11, z: MARK_Z, rotY: -0.15, text: 'IN FRAME', color: TEAL });
  }

  private buildRig() {
    // panning camera rig on the rail: body, lens, tripod foot - one merged mesh, moves as a group
    const p: THREE.BufferGeometry[] = [];
    this.part(p, 1.1, 0.6, 0.7, 0, 0.45, 0, DARK);
    this.part(p, 0.5, 0.4, 0.5, 0, 0.45, 0.55, STEEL);
    this.part(p, 0.34, 0.34, 0.34, 0, 0.45, 0.88, CORAL);
    this.part(p, 0.9, 0.1, 0.5, 0, 0.08, 0, WOOD);
    this.part(p, 0.14, 0.3, 0.14, -0.3, 0.22, 0, STEEL);
    this.part(p, 0.14, 0.3, 0.14, 0.3, 0.22, 0, STEEL);
    const geo = mergeGeometries(p, false);
    p.forEach((g) => g.dispose());
    if (geo) {
      this.myGeos.push(geo);
      const m = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.5, metalness: 0.35 }));
      m.name = 'tv-studio-camera'; m.castShadow = false;
      this.rig.add(m);
    }
    // camera lamp: the shared unique emissive material (pulses with the shoot)
    const lampGeo = new THREE.SphereGeometry(0.13, 10, 8);
    this.myGeos.push(lampGeo);
    const lamp = new THREE.Mesh(lampGeo, this.lampMat);
    lamp.name = 'tv-studio-cam-lamp'; lamp.position.set(0.45, 0.72, 0.3); lamp.castShadow = false;
    this.rig.add(lamp);
    this.rig.position.set(CX, 2.9, FZ + 1.0);
    this.group.add(this.rig);
  }

  private spawnCar() {
    try {
      // parked at the kerb on the eastbound lane (z -75.6), facing +x, never in a lane of traffic flow centre
      this.car = this.game.spawnVehicle('sedan', new THREE.Vector3(CX + 15, 0.9, CZ + 6.4), Math.PI / 2, TEAL);
      this.car.input.handbrake = true;
    } catch { this.car = null; }
  }

  private focusX(): number { return CX + Math.sin(this.pan) * 10.5; }
  private inFrame(): boolean {
    const p = this.game.player.position;
    return Math.abs(p.x - this.focusX()) < 3.2 && Math.abs(p.z - MARK_Z) < 3;
  }

  private startShoot() {
    if (this.shoot) return;
    if (!charge(this.game, PAY.petty, 'tv studio shoot')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars to book the shoot`);
      return;
    }
    this.shoot = { left: SHOOT_S, marks: 0 };
    this.game.bus.emit('mission', { kind: 'start', id: 'tv-studio-inframe', text: 'Hold your mark only while the camera is on you' });
    this.game.hud.toast('ON AIR - IN FRAME', `Hold ${MARK_X.length} marks in frame - ${SHOOT_S} s`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, MARK_Z) });
  }

  private endShoot(ok: boolean) {
    if (!this.shoot) return;
    this.shoot = null;
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'in frame shoot' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'tv-studio-inframe' });
      this.game.hud.toast('SHOW BANKED', `${MARK_X.length} marks in frame: +${PAY.job} dollars`);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.6, position: new THREE.Vector3(CX, 1, MARK_Z) });
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'tv-studio-inframe' });
      this.game.hud.toast('SHOW CUT', 'Time ran out - no pay');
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
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { this.setHud(''); return; }
    // the camera is the director: it pans the set on its own, faster during a shoot
    this.pan += d * (this.shoot ? 0.5 : 0.16);
    this.rig.position.x = CX + Math.sin(this.pan) * 9;
    this.rig.rotation.y = Math.sin(this.pan) * 0.55;
    const night = this.game.gfx.night;
    this.lampMat.emissiveIntensity = 1.1 + night * 1.4 + (this.shoot ? 0.6 + 0.4 * Math.sin(this.game.time * 6) : 0);

    const p = this.game.player.position;
    const pd = Math.hypot(p.x - CX, p.z - CZ);
    if (pd < 120) this.game.frameBlips.push(this.blip);

    if (this.shoot) {
      this.shoot.left -= d;
      if (this.shoot.left <= 0 || this.game.dead || this.game.player.vehicle) { this.endShoot(false); this.setHud(''); return; }
      const mx = MARK_X[this.shoot.marks], inF = this.inFrame();
      if (this.lastRingMark !== this.shoot.marks) { this.lastRingMark = this.shoot.marks; this.ring.set(mx, 0.05, MARK_Z, 3); }
      const col = inF ? 0x3cdc5a : 0xff4444;
      if (col !== this.lastRingColor) { this.lastRingColor = col; this.ring.setColor(col); }
      if (!this.game.dead && !this.game.player.vehicle && Math.hypot(p.x - mx, p.z - MARK_Z) < 2.6) {
        (this.game as any).interact?.offer({
          id: 'tv-studio-mark', x: mx, y: 1, z: MARK_Z, r: 3, priority: 5, hold: HOLD_S,
          label: inF ? `Hold your mark ${this.shoot.marks + 1}/${MARK_X.length} - IN FRAME` : `Hold your mark ${this.shoot.marks + 1}/${MARK_X.length} - OFF CAMERA`,
          act: () => this.completeMark(),
        });
      }
      this.setHud(`IN FRAME ${this.shoot.marks}/${MARK_X.length} - ${Math.ceil(this.shoot.left)} s left${inF ? ' - lens on you' : ' - wait for the lens'}`);
      return;
    }
    // at rest: ring back at the desk
    if (this.lastRingColor !== -1) { this.lastRingColor = -1; this.lastRingMark = -1; this.ring.set(DESK_X, 0.05, DESK_Z, 2.5); this.ring.setColor(CORAL); }
    if (!this.game.dead && !this.game.player.vehicle && Math.hypot(p.x - DESK_X, p.z - DESK_Z) < 4) {
      (this.game as any).interact?.offer({
        id: 'tv-studio-book', x: DESK_X, y: 1, z: DESK_Z, r: 4, priority: 4,
        label: `Book the In Frame shoot - ${PAY.petty} dollars, bank ${PAY.job}`,
        act: () => this.startShoot(),
      });
    }
    this.setHud('');
  }

  private completeMark() {
    if (!this.shoot) return;
    if (this.inFrame()) {
      this.shoot.marks++;
      if (this.shoot.marks >= MARK_X.length) { this.endShoot(true); return; }
      this.game.hud.toast('IN FRAME', `Mark ${this.shoot.marks}/${MARK_X.length} - next mark up`);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/drop_002.ogg', { volume: 0.4, position: new THREE.Vector3(CX, 1, MARK_Z) });
    } else {
      this.shoot.left -= 10;
      this.game.hud.toast('OFF CAMERA', 'That mark did not count - 10 s cut');
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.4, position: new THREE.Vector3(CX, 1, MARK_Z) });
      if (this.shoot.left <= 0) this.endShoot(false);
    }
  }

  busy(): boolean { return this.shoot !== null; }

  debug() {
    return {
      active: this.shoot !== null, visible: this.group.visible, marks: this.shoot?.marks ?? 0,
      left: this.shoot ? Math.round(this.shoot.left) : 0, focusX: Math.round(this.focusX()),
      tod: +this.game.gfx.timeOfDay.toFixed(2),
    };
  }

  dispose() {
    this.disposed = true;
    this.shoot = null;
    this.setHud('');
    this.hud?.remove();
    this.ring.remove();
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) this.game.removeVehicle(this.car);
    this.car = null;
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    this.myGeos.length = 0;
    this.lampMat.dispose();
    delete (this.game as any).tvStudio;
  }
}

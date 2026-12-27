import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { crowd, type Crowd } from '../render/PeopleKit';
import { inst } from '../render/SharedInst';
import { mats } from '../render/Mats';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';
import type { Vehicle } from '../entities/Vehicle';

const CX = -228, CZ = 176, FRONT_Z = 179.2, RAIL_Z = 175.6, STAND_Z = 176.2;
const DURATION = 150, STEP_LEN = 6, BREAK_LEN = 4, CYCLE = STEP_LEN + BREAK_LEN, GOAL = 6, BANK_EACH = 10;
const N = 8, HEAD_X = 9.5, SPEED = 1.7;
const _pos = new THREE.Vector3();
const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _e = new THREE.Euler();
const _s = new THREE.Vector3(1, 1, 1);
const _c = new THREE.Color();
const _v = new THREE.Vector3();

export class CrownBrassParade implements System {
  static anchor = { x: CX, z: CZ, r: 60 };
  private group = new THREE.Group();
  private folk: Crowd;
  private lampMesh: THREE.Mesh | null = null;
  private glowMat: THREE.MeshStandardMaterial | null = null;
  private car: Vehicle | null = null;
  private ring: ReturnType<typeof inst.add> | null = null;
  private myGeos: THREE.BufferGeometry[] = [];
  private blip = { x: CX, z: CZ, color: '#ffd23f', size: 8 };
  private farHidden = false;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private timeLeft = 0;
  private elapsed = 0;
  private headX = -HEAD_X;
  private dir = 1;
  private clean = 0;
  private pot = 0;
  private awayT = 0;
  private ringState = -1;
  private jitter: number[] = [];
  private lampShown = -1;

  constructor(private game: Game) {
    (game as any).crownBrassParade = this;
    this.group.name = 'crown-brass-parade';
    this.game.gfx.scene.add(this.group);
    for (let i = 0; i < N; i++) this.jitter.push(((i * 37) % 10) / 10);
    this.build();
    this.folk = crowd('casual', N, {
      owner: this.group,
      act: (i) => (i % 2 ? 'drum' : 'horn'),
      look: () => ({ bag: null, top: 0xf4f0e6, jacket: 0x1e6b46, bottom: 0x1c2440, legs: 'long', sleeves: 'long', dress: false, shoes: 0x14141a, hat: 'cap', hatColor: 0xffd23f, tie: null }),
    });
    for (let i = 0; i < N; i++) { this.folk.setAt(i, CX - HEAD_X - i * 1.6, 0, RAIL_Z, Math.PI / 2); this.folk.setVisible(i, false); }
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: STAND_Z, scale: 2.4, color: 0xffd23f, owner: this.group });
    this.car = this.game.spawnVehicle('van', new THREE.Vector3(CX - 11.5, 0.9, 175.2), Math.PI / 2, 0x1e6b46);
    this.car.input.handbrake = true;
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
  }

  private part(list: THREE.BufferGeometry[], geo: THREE.BufferGeometry, x: number, y: number, z: number, rx: number, ry: number, rz: number, hex: number) {
    const g = geo.toNonIndexed();
    _e.set(rx, ry, rz); _q.setFromEuler(_e);
    _v.set(x, y, z); _s.set(1, 1, 1);
    _m.compose(_v, _q, _s);
    g.applyMatrix4(_m);
    const n = g.attributes.position.count;
    const cols = new Float32Array(n * 3);
    _c.setHex(hex);
    for (let i = 0; i < n; i++) { cols[i * 3] = _c.r; cols[i * 3 + 1] = _c.g; cols[i * 3 + 2] = _c.b; }
    g.setAttribute('color', new THREE.BufferAttribute(cols, 3));
    list.push(g);
  }
  private box(list: THREE.BufferGeometry[], w: number, h: number, d: number, x: number, y: number, z: number, hex: number, rx = 0, ry = 0, rz = 0) {
    this.part(list, new THREE.BoxGeometry(w, h, d), x, y, z, rx, ry, rz, hex);
  }
  private cyl(list: THREE.BufferGeometry[], rt: number, rb: number, h: number, x: number, y: number, z: number, hex: number, rx = 0, ry = 0, rz = 0, seg = 10) {
    this.part(list, new THREE.CylinderGeometry(rt, rb, h, seg), x, y, z, rx, ry, rz, hex);
  }

  private build() {
    const p: THREE.BufferGeometry[] = [];
    const stone = 0x9a958a, dark = 0x6e6a60, green = 0x1e6b46, gold = 0xd8a63a, wood = 0x8a5a34, brass = 0xd8a63a, red = 0xa93226;
    // Stone parade front, facing north.
    this.box(p, 14.5, 0.6, 1.4, CX, 0.3, FRONT_Z, dark);
    this.box(p, 14, 4.4, 0.55, CX, 2.8, FRONT_Z - 0.3, stone);
    this.box(p, 14.6, 0.35, 0.8, CX, 5.15, FRONT_Z - 0.3, dark);
    this.box(p, 14.2, 0.18, 0.1, CX, 4.85, FRONT_Z - 0.62, gold);
    for (let i = 0; i < 4; i++) {
      const x = CX - 5.4 + i * 3.6;
      this.box(p, 0.7, 4.4, 0.25, x, 2.8, FRONT_Z - 0.62, green);
      this.box(p, 0.9, 0.3, 0.3, x, 5.0, FRONT_Z - 0.62, gold);
      this.box(p, 0.9, 0.3, 0.3, x, 0.75, FRONT_Z - 0.62, gold);
    }
    for (let i = 0; i < 3; i++) this.box(p, 2.2, 1.6, 0.08, CX - 3.6 + i * 3.6, 2.9, FRONT_Z - 0.6, green);
    this.box(p, 14, 0.5, 0.12, CX, 1.0, FRONT_Z - 0.62, dark);
    // Band stand, canopy and instruments.
    this.box(p, 6.4, 0.5, 3.2, CX, 0.25, 177.3, wood);
    this.box(p, 6.4, 0.1, 3.2, CX, 0.55, 177.3, 0xa06a3c);
    for (const dx of [-3.0, 3.0]) for (const dz of [-1.3, 1.3]) this.box(p, 0.14, 2.7, 0.14, CX + dx, 1.9, 177.3 + dz, dark);
    this.box(p, 6.9, 0.16, 3.8, CX, 3.35, 177.3, red);
    this.box(p, 6.9, 0.5, 0.1, CX, 3.05, 175.5, 0x7a1f28);
    this.cyl(p, 0.09, 0.09, 1.1, CX - 2.2, 1.25, 177.4, brass, Math.PI / 2, 0, 0);
    this.cyl(p, 0.16, 0.09, 0.35, CX - 2.2, 1.25, 176.8, brass, Math.PI / 2, 0, 0);
    this.cyl(p, 0.07, 0.07, 1.2, CX - 0.75, 1.35, 177.4, brass, Math.PI / 2, 0, 0);
    this.cyl(p, 0.15, 0.15, 0.3, CX - 0.75, 1.35, 176.75, brass, Math.PI / 2, 0, 0);
    this.cyl(p, 0.45, 0.5, 1.0, CX + 0.8, 1.25, 177.4, brass, 0, 0, 0, 14);
    this.cyl(p, 0.5, 0.5, 0.08, CX + 0.8, 1.77, 177.4, 0xffe9a0, 0, 0, 0, 14);
    this.cyl(p, 0.28, 0.28, 0.7, CX + 2.2, 1.25, 177.4, red, 0, 0, 0, 12);
    this.cyl(p, 0.24, 0.24, 0.05, CX + 2.2, 1.62, 177.4, 0xf5eeda, 0, 0, 0, 12);
    // March rail with a banner line along the pavement.
    for (let i = 0; i < 7; i++) {
      const x = CX - 9 + i * 3;
      this.box(p, 0.12, 1.1, 0.12, x, 0.55, RAIL_Z - 0.9, dark);
      this.box(p, 0.12, 1.1, 0.12, x, 0.55, RAIL_Z + 0.9, dark);
      this.box(p, 0.7, 0.35, 0.04, x, 1.25, RAIL_Z, i % 2 ? gold : green);
      this.box(p, 0.06, 0.5, 0.06, x, 1.05, RAIL_Z, gold);
    }
    this.box(p, 19.2, 0.08, 0.08, CX, 1.1, RAIL_Z - 0.9, gold);
    this.box(p, 19.2, 0.08, 0.08, CX, 1.1, RAIL_Z + 0.9, gold);
    const geo = mergeGeometries(p, false);
    p.forEach((g) => g.dispose());
    if (geo) {
      this.myGeos.push(geo);
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.8, metalness: 0.2 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    // Front lamp: the only animated light, one unique emissive material.
    this.glowMat = mats.unique({ color: 0x442200, emissive: 0xffc94d, emissiveIntensity: 0.8 });
    this.lampMesh = new THREE.Mesh(new THREE.SphereGeometry(0.16, 10, 8), this.glowMat);
    this.lampMesh.position.set(CX, 5.5, FRONT_Z - 0.6);
    this.lampMesh.castShadow = false;
    this.lampMesh.visible = false;
    this.myGeos.push(this.lampMesh.geometry);
    this.group.add(this.lampMesh);
    // Six PropKit props, all on the pavement north of the road.
    props.add(this.group, 'neon', { x: CX, y: 4.6, z: FRONT_Z - 0.75, rotY: Math.PI, text: 'BRASS', color: 0xffc94d });
    props.add(this.group, 'lamp', { x: CX - 8.4, z: 176.9 });
    props.add(this.group, 'floodlight', { x: CX + 8.4, z: 176.9, rotY: Math.PI });
    props.add(this.group, 'stall', { x: CX - 6.2, z: 178.6, rotY: Math.PI, text: 'BRASS\nDRINKS', color: 0x1e6b46 });
    props.add(this.group, 'cones', { x: CX + 3.4, z: 174.8, rotY: Math.PI / 2 });
    props.add(this.group, 'barrier', { x: CX - 5.5, z: 174.8, rotY: Math.PI / 2, color: 0x1e6b46 });
  }

  busy(): boolean { return this.active; }
  inStep(): boolean { return this.active && (this.elapsed % CYCLE) < STEP_LEN; }

  start(free = false) {
    if (this.active || this.disposed) return;
    if (!free && !charge(this.game, PAY.petty, 'step play entry')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars entry to the Step Play`);
      return;
    }
    this.active = true;
    this.timeLeft = DURATION;
    this.elapsed = 0;
    this.headX = -HEAD_X; this.dir = 1;
    this.clean = 0; this.pot = 0; this.awayT = 0;
    this.ringState = -1; this.lampShown = -1;
    this.lampMesh!.visible = true;
    for (let i = 0; i < N; i++) this.folk.setVisible(i, true);
    this.game.hud.toast('STEP PLAY', free ? 'Keep the step - play only while the line marches in step' : `${PAY.petty} dollars in - play only while the line is in step`);
    this.game.bus.emit('mission', { kind: 'start', id: 'crown-brass-parade', text: 'Keep the step' });
  }

  private playStep() {
    if (!this.active) return;
    if (!this.inStep()) {
      this.timeLeft = Math.max(0, this.timeLeft - 10);
      this.clean = 0; this.pot = 0;
      this.game.hud.toast('STEP BROKEN', '10 seconds gone - wait for the line to march in step');
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5, position: _pos.set(CX, 1, CZ) });
      return;
    }
    this.clean++;
    this.pot += BANK_EACH;
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.55, position: _pos.set(CX, 1, CZ) });
    if (this.clean >= GOAL) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'six clean steps' });
      this.game.hud.toast('SIX CLEAN STEPS', `+${PAY.job} dollars - the brass roars`);
      this.finish(true);
      return;
    }
    this.game.hud.toast('IN STEP', `Clean play ${this.clean}/${GOAL} - pot ${this.pot} dollars`);
  }

  private finish(ok: boolean, payPot = false) {
    if (!this.active) return;
    this.active = false;
    this.lampMesh!.visible = false;
    for (let i = 0; i < N; i++) this.folk.setVisible(i, false);
    this.ringState = -1;
    this.ring?.setColor(0xffd23f);
    this.ring?.set(CX, 0.06, STAND_Z, 2.4);
    this.setHud('');
    if (payPot && this.pot > 0) {
      this.game.bus.emit('cash', { amount: this.pot, reason: 'step play banked' });
      this.game.hud.toast('STEP BANKED', `+${this.pot} dollars`);
    } else if (!ok) {
      this.game.hud.toast('TIME UP', 'The unbanked pot is lost');
    }
    this.game.bus.emit('mission', { kind: ok ? 'pass' : 'fail', id: 'crown-brass-parade' });
  }

  stop() { this.finish(false); }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    if (this.disposed || (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 > 300 * 300) {
      if (!this.farHidden) { this.farHidden = true; this.group.visible = false; }
      return;
    }
    if (this.farHidden) { this.farHidden = false; this.group.visible = true; }
    const d = Math.min(dt, 0.05);
    const p = this.game.player.position;
    const nearStand = (p.x - CX) ** 2 + (p.z - STAND_Z) ** 2;
    if (!this.active) {
      if (!this.game.player.vehicle && !this.game.dead && nearStand < 36) {
        (this.game as any).interact?.offer({
          id: 'crown-brass-step', x: CX, y: 1, z: STAND_Z, r: 4, priority: 6,
          label: `Start the Step Play - ${PAY.petty} dollars`,
          act: () => this.start(false),
        });
        this.setHud(`Step Play: tap to start - ${DURATION}s, 6 clean plays pay ${PAY.job} dollars`);
      } else this.setHud('');
      this.game.frameBlips.push(this.blip);
      return;
    }
    if (this.game.dead) { this.finish(false); return; }
    this.elapsed += d;
    this.timeLeft -= d;
    if (this.timeLeft <= 0) { this.finish(false); return; }
    const step = this.inStep();
    // The line marches: in step together, then each member drifts its own pace.
    this.headX += this.dir * SPEED * d;
    if (this.headX > HEAD_X) { this.headX = HEAD_X; this.dir = -1; }
    if (this.headX < -HEAD_X) { this.headX = -HEAD_X; this.dir = 1; }
    if ((cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < 14400) {
      for (let i = 0; i < N; i++) {
        const drift = step ? 0 : Math.sin(this.elapsed * 1.3 + i * 2.1) * 0.35;
        const x = CX + this.headX - this.dir * i * (1.6 + drift);
        this.folk.setAt(i, x, 0, RAIL_Z, this.dir > 0 ? Math.PI / 2 : -Math.PI / 2);
        this.folk.beat(i, step ? (this.elapsed * 1.7 % 1) : (this.elapsed * 1.7 + this.jitter[i] * 0.7) % 1);
      }
    }
    const lampLevel = step ? 1.7 + Math.sin(this.elapsed * 6) * 0.8 : 0.35 + Math.sin(this.elapsed * 3) * 0.15;
    if (this.glowMat && Math.abs(this.glowMat.emissiveIntensity - lampLevel) > 0.01) this.glowMat.emissiveIntensity = lampLevel;
    if (this.ringState !== (step ? 1 : 0)) {
      this.ringState = step ? 1 : 0;
      this.ring?.setColor(step ? 0x3cdc5a : 0xff4444);
      this.ring?.set(CX, 0.06, STAND_Z, step ? 2.8 : 1.8);
    }
    if (nearStand > 144) { this.awayT += d; if (this.awayT > 1.2) { this.finish(true, this.pot > 0); return; } }
    else this.awayT = 0;
    const left = Math.ceil(this.timeLeft);
    if (!this.game.player.vehicle && !this.game.dead && nearStand < 36) {
      (this.game as any).interact?.offer({
        id: 'crown-brass-play', x: CX, y: 1, z: STAND_Z, r: 4, priority: 8,
        label: step ? `Play the step - ${this.clean}/${GOAL}` : 'Play - STEP BROKEN (-10s)',
        act: () => this.playStep(),
      });
      if (this.pot > 0) {
        (this.game as any).interact?.offer({
          id: 'crown-brass-bank', x: CX, y: 1, z: STAND_Z, r: 4, priority: 5,
          label: `Bank the step - +${this.pot} dollars`,
          act: () => this.finish(true, true),
        });
      }
    }
    this.setHud(step
      ? `IN STEP - play now! clean ${this.clean}/${GOAL}, pot ${this.pot} dollars, ${left}s`
      : `STEP BROKEN - wait... clean ${this.clean}/${GOAL}, pot ${this.pot} dollars, ${left}s`);
    this.game.frameBlips.push(this.blip);
  }

  debug() {
    return { active: this.active, visible: this.group.visible, inStep: this.inStep(), clean: this.clean, pot: this.pot, timeLeft: Math.max(0, this.timeLeft) };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.folk?.dispose();
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) this.game.removeVehicle(this.car);
    this.car = null;
    this.group.parent?.remove(this.group);
    this.ring?.remove();
    for (const g of this.myGeos) g.dispose();
    this.myGeos.length = 0;
    this.glowMat?.dispose();
    this.setHud('');
    this.hud?.remove();
    delete (this.game as any).crownBrassParade;
  }
}

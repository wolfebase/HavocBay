import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { prop } from '../render/PropInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';

const CX = 257, CZ = -98;          // keeper's hut, 11 m off the x=246 road centre
const PARK_X = 275.5;              // east parking lane, 29.5 m off the x=246 road
const BAY_YAW = Math.PI;           // parked facing -z; rear bumper on the +z (north) side
const NEAR = 300;
const RUN_TIME = 120;
const BAY_Z = [-127, -114, -101];
const START_DZ = 9;                // starts sit 9 m north of their bay
const KINDS = ['sedan', 'hatchback-sports', 'suv'];
const COLORS = [0xffd23f, 0x2fd8ff, 0xff6a3d];
const _m = new THREE.Matrix4();
const _c = new THREE.Color();

interface Target { v: Vehicle; bayX: number; bayZ: number; parked: boolean; ring: InstHandle; slab: InstHandle }

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count;
  const c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  return g.setAttribute('color', new THREE.BufferAttribute(a, 3));
}
function part(g: THREE.BufferGeometry, x: number, y: number, z: number, rx: number, ry: number, rz: number, hex: number): THREE.BufferGeometry {
  const gg = g.toNonIndexed();
  if (rx) gg.rotateX(rx); if (ry) gg.rotateY(ry); if (rz) gg.rotateZ(rz);
  return tint(gg.translate(x, y, z), hex);
}

export class PushPassParking implements System {
  static anchor = { x: CX, z: CZ, r: 140 };
  private group = new THREE.Group();
  private disposed = false;
  private running = false;
  private timeLeft = RUN_TIME;
  private targets: Target[] = [];
  private pusher: Vehicle | null = null;
  private coneBatch: InstBatch | null = null;
  private startRing: InstHandle | null = null;
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 9 };
  private runGroup = new THREE.Group();
  private armPivot: THREE.Group | null = null;
  private hutGeos: THREE.BufferGeometry[] = [];
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private checkAcc = 0;
  private contact = false;
  private hadContact = false;
  private loseT = 0;
  private heatCd = 0;
  private myGeos: THREE.BufferGeometry[] = [];
  private bayHandles: InstHandle[] = [];

  constructor(private game: Game) {
    (game as any).pushPassParking = this;
    this.group.name = 'push-pass-parking';
    this.game.gfx.scene.add(this.group);
    this.build();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
  }

  private build() {
    this.runGroup.name = 'push-pass-run-only';
    this.runGroup.visible = false;
    this.group.add(this.runGroup);
    // Run only: gantry + neon. The bays (rings, cones) stay; the keeper's hut is the hero.
    props.add(this.runGroup, 'gantry', { x: 277, z: -114, rotY: Math.PI / 2, text: 'PUSH PASS', color: 0xffd23f });
    props.add(this.runGroup, 'neon', { x: 277, y: 4.2, z: -114, rotY: -Math.PI / 2, text: 'PUSH', color: 0xffd23f });
    props.add(this.group, 'lamp', { x: 277, z: -102, color: 0xffd23f });
    props.add(this.group, 'barrier', { x: 278, z: -125, rotY: 0.2, color: 0xffd23f });
    props.add(this.group, 'crates', { x: 279, z: -106, rotY: -0.3, color: 0xffd23f });
    this.buildHut();
    // one cone batch (R3) flanking the three bays
    const n = 12;
    this.coneBatch = inst.batch(prop('coneUnit'), n, { owner: this.group, base: new THREE.Matrix4().makeScale(0.55, 0.7, 0.55), color: 0xff7a1a });
    let i = 0;
    for (const bz of BAY_Z) for (const dx of [-2.6, 2.6]) for (const dz of [-5.4, 5.4]) {
      _m.makeTranslation(PARK_X + dx, 0, bz + dz);
      this.coneBatch.setMatrixAt(i++, _m);
      this.coneBatch.setColorAt(i - 1, _c.set(0xff7a1a));
    }
    this.startRing = inst.add('ring', { x: CX, y: 0.05, z: CZ, scale: 2.2, color: 0xffd23f, owner: this.group });
    // bay markers: rings stay; the painted slabs are run only (added in start() per target)
    for (const bz of BAY_Z) {
      const ring = inst.add('ring', { x: PARK_X, y: 0.05, z: bz, scale: 3, color: 0xffd23f, owner: this.group });
      this.bayHandles.push(ring);
    }
  }

  // Hero, always visible: 1930s keeper's hut 1.8 x 1.8 m in dark green boards,
  // round window, red-white barrier arm that lifts near a car, old number plates.
  private buildHut() {
    const parts: THREE.BufferGeometry[] = [];
    // vertical board stripes on all four faces
    for (let i = 0; i < 5; i++) {
      const off = -0.72 + i * 0.36;
      parts.push(part(new THREE.BoxGeometry(0.06, 1.9, 0.34), CX - 0.92, 0.95, CZ + off, 0, 0, 0, i % 2 ? 0x3f5a47 : 0x35503e));
      parts.push(part(new THREE.BoxGeometry(0.06, 1.9, 0.34), CX + 0.92, 0.95, CZ + off, 0, 0, 0, i % 2 ? 0x35503e : 0x3f5a47));
      parts.push(part(new THREE.BoxGeometry(0.34, 1.9, 0.06), CX + off, 0.95, CZ - 0.92, 0, 0, 0, i % 2 ? 0x3f5a47 : 0x35503e));
      parts.push(part(new THREE.BoxGeometry(0.34, 1.9, 0.06), CX + off, 0.95, CZ + 0.92, 0, 0, 0, i % 2 ? 0x35503e : 0x3f5a47));
    }
    parts.push(part(new THREE.BoxGeometry(2.1, 0.1, 2.1), CX, 1.98, CZ, 0, 0, 0, 0x6b4a33)); // roof slab
    parts.push(part(new THREE.BoxGeometry(1.9, 0.35, 1.9), CX, 2.15, CZ, 0, 0, 0, 0x4a525c)); // roof cap
    parts.push(part(new THREE.BoxGeometry(0.7, 1.5, 0.08), CX + 0.94, 0.85, CZ + 0.35, 0, 0, 0, 0x54382a)); // door
    parts.push(part(new THREE.BoxGeometry(0.06, 0.12, 0.12), CX + 1.0, 0.9, CZ + 0.15, 0, 0, 0, 0xb8924e)); // door handle
    parts.push(part(new THREE.BoxGeometry(0.08, 0.08, 1.7), CX - 0.92, 1.55, CZ, 0, 0, 0, 0xb8924e)); // brass trim
    // row of old number plates on the road face
    for (let i = 0; i < 5; i++) {
      parts.push(part(new THREE.BoxGeometry(0.04, 0.22, 0.55), CX - 0.97, 1.35, CZ - 0.7 + i * 0.35, 0, 0, 0, i % 2 ? 0xefe4cc : 0xc9c2b4));
      parts.push(part(new THREE.BoxGeometry(0.05, 0.05, 0.1), CX - 0.97, 1.47, CZ - 0.7 + i * 0.35, 0, 0, 0, 0x4a525c));
    }
    parts.push(part(new THREE.CylinderGeometry(0.3, 0.3, 0.06, 16), CX - 0.95, 1.05, CZ - 0.35, 0, Math.PI / 2, 0, 0x2c3d31)); // window frame ring
    parts.push(part(new THREE.BoxGeometry(1.9, 0.12, 1.9), CX, 0.06, CZ, 0, 0, 0, 0x8a8578)); // stone foot
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      this.hutGeos.push(geo);
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.8 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    const glass = new THREE.Mesh(new THREE.CircleGeometry(0.26, 16), mats.basic({ color: 0xffd98a }));
    glass.position.set(CX - 0.99, 1.05, CZ - 0.35); glass.rotation.y = -Math.PI / 2;
    this.group.add(glass);
    // barrier arm on a pivot at the hut's road face, one matrix per frame
    const pivot = new THREE.Group();
    pivot.position.set(CX - 0.95, 0.95, CZ + 0.35);
    const post = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.95, 0.14), mats.std({ color: 0x4a525c, roughness: 0.5, metalness: 0.6 }));
    post.position.y = -0.48;
    pivot.add(post);
    const armParts: THREE.BufferGeometry[] = [];
    for (let i = 0; i < 4; i++) armParts.push(part(new THREE.BoxGeometry(0.4, 0.12, 0.12), -0.2 - i * 0.4, 0, 0, 0, 0, 0, i % 2 ? 0xefe4cc : 0xb03030));
    const armGeo = mergeGeometries(armParts, false);
    armParts.forEach((g) => g.dispose());
    if (armGeo) {
      this.hutGeos.push(armGeo);
      const arm = new THREE.Mesh(armGeo, mats.std({ vertexColors: true, roughness: 0.5 }));
      arm.position.x = -0.8;
      pivot.add(arm);
    }
    pivot.rotation.z = -0.12;
    this.group.add(pivot);
    this.armPivot = pivot;
  }

  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= 12 && h < 20; }

  start() {
    if (this.running || this.disposed) return;
    if (!this.open()) { this.game.hud.toast('PUSH PASS CLOSED', 'Open 12:00 to 20:00'); return; }
    if (typeof (this.game as any).spawnVehicle !== 'function') { this.game.hud.toast('PUSH PASS UNAVAILABLE', 'No vehicles here'); return; }
    this.clearCars();
    const spawn = (kind: string, x: number, z: number, yaw: number, color: number): Vehicle | null => {
      const k = kind in VEHICLE_SPECS ? kind : 'sedan';
      try { return this.game.spawnVehicle(k, new THREE.Vector3(x, 0.9, z), yaw, color); } catch { return null; }
    };
    this.pusher = spawn('sedan', PARK_X, -144, BAY_YAW, 0x35e0ff);
    if (this.pusher) { this.pusher.input.handbrake = false; this.pusher.driver = null; }
    for (let i = 0; i < 3; i++) {
      const v = spawn(KINDS[i], PARK_X, BAY_Z[i] + START_DZ, BAY_YAW, COLORS[i]);
      if (!v) continue;
      v.input.handbrake = false; v.driver = null; (v as any)._noSleep = true;
      const ring = inst.add('ring', { x: PARK_X, y: 0.06, z: BAY_Z[i], scale: 3, color: COLORS[i], owner: this.group });
      const slab = inst.add('box', { x: PARK_X, y: 0.035, z: BAY_Z[i], color: COLORS[i], owner: this.group });
      slab.setTRS(PARK_X, 0.035, BAY_Z[i], 3.4, 0.06, 5.4);
      this.targets.push({ v, bayX: PARK_X, bayZ: BAY_Z[i], parked: false, ring, slab });
    }
    if (!this.targets.length) { this.game.hud.toast('NO CARS AVAILABLE', 'Try again shortly'); return; }
    this.running = true; this.timeLeft = RUN_TIME;
    this.contact = false; this.hadContact = false; this.loseT = 0; this.heatCd = 0; this.checkAcc = 0;
    this.game.bus.emit('mission', { kind: 'start', id: 'push-pass-parking', text: 'Push 3 cars into their bays' });
    this.game.hud.toast('PUSH PASS', 'Nose to bumper - do not drive the parked cars');
  }

  private clearCars() {
    for (const t of this.targets) {
      if (!t.v.destroyed && this.game.player.vehicle !== t.v) { try { this.game.removeVehicle(t.v); } catch { /* gone */ } }
      t.ring.remove(); t.slab.remove();
    }
    this.targets.length = 0;
    if (this.pusher && !this.pusher.destroyed && this.game.player.vehicle !== this.pusher) { try { this.game.removeVehicle(this.pusher); } catch { /* gone */ } }
    this.pusher = null;
  }

  private stop(win: boolean) {
    if (!this.running) return;
    this.running = false;
    if (win) {
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'push-pass parking' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'push-pass-parking' });
      this.game.hud.toast('PUSH PASS COMPLETE', `+${PAY.gig} dollars`);
      for (const t of this.targets) { t.v.input.handbrake = true; (t as any)._noSleep = false; }
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'push-pass-parking' });
      this.clearCars();
    }
    this.setHud('');
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    this.runGroup.visible = this.running && near;
    if (!near) return;
    const d = Math.min(dt, 0.05);
    // barrier arm lifts when a car comes near the hut (one matrix)
    if (this.armPivot && dx * dx + dz * dz < 120 * 120) {
      let carNear = false;
      const pv = this.game.player.vehicle;
      if (pv && !pv.destroyed && (pv.position.x - CX) ** 2 + (pv.position.z - CZ) ** 2 < 36) carNear = true;
      if (!carNear) for (const t of this.targets) if (!t.v.destroyed && (t.v.position.x - CX) ** 2 + (t.v.position.z - CZ) ** 2 < 36) { carNear = true; break; }
      if (!carNear && this.pusher && !this.pusher.destroyed && (this.pusher.position.x - CX) ** 2 + (this.pusher.position.z - CZ) ** 2 < 36) carNear = true;
      const want = carNear ? -0.85 : -0.12;
      this.armPivot.rotation.z += (want - this.armPivot.rotation.z) * Math.min(1, d * 5);
    }
    if (this.running) this.timeLeft -= d;
    if (this.open() || this.running) this.game.frameBlips.push(this.blip);

    if (!this.running) {
      const p = this.game.player.position;
      const atStart = (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 25 && this.open();
      if (atStart) {
        (this.game as any).interact?.offer({
          id: 'push-pass-parking', x: CX, y: 1, z: CZ, r: 5, priority: 3, vehicleOk: true,
          label: `Start Push Pass - ${PAY.gig} dollars`,
          act: () => this.start(),
        });
        this.setHud('PUSH PASS - bump the parked cars into their bays');
      } else this.setHud('');
      return;
    }

    // player driving a target car = cheating the premise
    const pv = this.game.player.vehicle;
    if (pv && this.targets.some((t) => t.v === pv && !t.parked)) {
      this.game.hud.toast('WRONG CAR', 'Drive the blue pusher, push the others');
      this.stop(false); return;
    }
    if (this.timeLeft <= 0) { this.game.hud.toast('OUT OF TIME', 'The bays are still empty'); this.stop(false); return; }
    this.heatCd -= d;

    // 10 Hz contact + bay check (only near a target)
    this.checkAcc += d;
    if (this.checkAcc >= 0.1) {
      this.checkAcc = 0;
      this.stepContact();
      this.stepBays();
      const done = this.targets.length > 0 && this.targets.every((t) => t.parked);
      if (done) this.stop(true);
    }
    const parked = this.targets.filter((t) => t.parked).length;
    this.setHud(`PUSH PASS ${parked}/3 - ${Math.max(0, Math.ceil(this.timeLeft))}s${this.contact ? ' - CONTACT' : ''}`);
  }

  private stepContact() {
    const pv = this.game.player.vehicle;
    let any = false;
    if (pv && !pv.destroyed) {
      for (const t of this.targets) {
        if (t.parked || t.v.destroyed) continue;
        const dx = pv.position.x - t.v.position.x, dz = pv.position.z - t.v.position.z;
        if (dx * dx + dz * dz < 30) {
          any = true;
          const lv = t.v.body.linvel();
          if (this.heatCd <= 0 && Math.hypot(lv.x, lv.z) > 8) {
            this.heatCd = 3;
            try { this.game.wanted?.addHeat(10); } catch { /* wanted optional */ }
            this.game.hud.toast('HARD BUMPER HIT', '+10 heat');
          }
        }
      }
    }
    if (any) { this.contact = true; this.hadContact = true; this.loseT = 0; }
    else if (this.hadContact) {
      this.contact = false;
      this.loseT += 0.1;
      if (this.loseT >= 3) { this.loseT = 0; this.timeLeft -= 10; this.game.hud.toast('CONTACT LOST', '-10 seconds'); }
    } else { this.contact = false; }
  }

  private stepBays() {
    for (const t of this.targets) {
      if (t.parked || t.v.destroyed) continue;
      const dx = t.v.position.x - t.bayX, dz = t.v.position.z - t.bayZ;
      const lv = t.v.body.linvel();
      if (dx * dx + dz * dz < 1 && Math.abs(lv.x) < 0.6 && Math.abs(lv.z) < 0.6) {
        let off = t.v.yaw - BAY_YAW;
        while (off > Math.PI) off -= Math.PI * 2; while (off < -Math.PI) off += Math.PI * 2;
        if (Math.abs(off) < 0.35) {
          t.parked = true; t.v.input.handbrake = true; (t as any)._noSleep = false;
          t.ring.setColor(0x3cdc5a); t.slab.setColor(0x3cdc5a);
          this.game.hud.toast('IN THE BAY', `${this.targets.filter((x) => x.parked).length}/3 parked`);
        }
      }
    }
  }

  busy(): boolean { return this.running; }

  debug() {
    return { active: this.running, visible: this.group.visible, parked: this.targets.filter((t) => t.parked).length, timeLeft: Math.max(0, Math.ceil(this.timeLeft)), contact: this.contact, open: this.open() };
  }

  dispose() {
    this.disposed = true;
    this.running = false;
    this.clearCars();
    this.coneBatch?.dispose(); this.coneBatch = null;
    this.startRing?.remove(); this.startRing = null;
    for (const h of this.bayHandles) h.remove();
    this.bayHandles.length = 0;
    this.game.gfx.scene.remove(this.group);
    for (const g of this.hutGeos) g.dispose();
    this.hutGeos.length = 0;
    for (const g of this.myGeos) g.dispose();
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).pushPassParking;
  }
}

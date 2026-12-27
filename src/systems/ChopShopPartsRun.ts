import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { props } from '../render/PropKit';
import type { Vehicle } from '../entities/Vehicle';

// Rusty lift bay on the east free strip of the (-451, 205) dock yard:
// containers fill x -475..-435, so the bay, donors and buyer sit east of x -433.
const CX = -428, CZ = 186;
const BUYER = { x: -428, z: 176 };
const OPEN_H = 10, CLOSE_H = 18;
const RUN_TIME = 180;
const STRIP_S = 10; // a lit (blind-spot) strip costs 10 s
const VIEW = 13, HALF = 0.52;
const DONORS: { x: number; z: number; yaw: number; kind: string; color: number }[] = [
  { x: CX, z: CZ - 8, yaw: 0.4, kind: 'sedan', color: 0x8a3a2a },
  { x: CX + 7, z: CZ - 2, yaw: -0.3, kind: 'hatchback-sports', color: 0x2a6f8a },
  { x: CX + 3, z: CZ + 6, yaw: 2.8, kind: 'suv', color: 0x5a6a3a },
  { x: CX + 7, z: CZ + 12, yaw: 1.2, kind: 'muscle', color: 0x9a7a3a },
];
const PART_NAMES = ['engine block', 'turbo manifold', 'drivetrain', 'loom + alternator'];

export class ChopShopPartsRun implements System {
  static anchor = { x: CX, z: CZ, r: 80 };
  private group = new THREE.Group();
  private ring: InstHandle;
  private blip: Blip = { x: CX, z: CZ, color: '#ff7847', size: 10 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private phase: 'idle' | 'strip' | 'deliver' = 'idle';
  private timeLeft = 0;
  private idx = 0;
  private cars: Vehicle[] = [];
  private guard: CharacterModel | null = null;
  private guardPos = new THREE.Vector3(CX - 2, 0, CZ - 8);
  private guardTarget = 1;
  private guardYaw = 0;
  private pauseT = 0;
  private alert = 0;
  private seen = false;
  private elapsed = 0;
  private stripping = false;
  private stripT = 0;
  private cone: THREE.Mesh;
  private coneMat = mats.uniqueBasic({ color: 0x66ff99, transparent: true, opacity: 0.22, depthWrite: false });
  private lampMat = mats.unique({ color: 0x333333, emissive: 0xffd98a, emissiveIntensity: 1 });
  private lampMesh: THREE.Mesh;

  constructor(private game: Game) {
    (game as any).chopShopPartsRun = this;
    this.group.name = 'chop-shop-parts-run';
    game.gfx.scene.add(this.group);
    this.buildSet();
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 3, color: 0xff7847, owner: this.group });
    this.cone = new THREE.Mesh(
      new THREE.CircleGeometry(VIEW, 16, -Math.PI / 2 - HALF, HALF * 2).rotateX(-Math.PI / 2), this.coneMat);
    this.cone.position.y = 0.08; this.cone.renderOrder = 1;
    this.group.add(this.cone);
    this.lampMesh = new THREE.Mesh(new THREE.SphereGeometry(0.22, 10, 8), this.lampMat);
    this.lampMesh.position.set(CX, 3.1, CZ - 1); this.lampMesh.castShadow = false;
    this.group.add(this.lampMesh);
    this.buildGuard();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffb08a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
  }

  private buildSet() {
    const parts: THREE.BufferGeometry[] = [];
    const push = (w: number, h: number, d: number, x: number, y: number, z: number, hex: number, ry = 0) => {
      const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
      if (ry) g.rotateY(ry);
      const c = new THREE.Color(hex), n = g.getAttribute('position').count, a = new Float32Array(n * 3);
      for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
      g.setAttribute('color', new THREE.BufferAttribute(a, 3));
      g.translate(x, y, z); parts.push(g);
    };
    const cyl = (rt: number, rb: number, h: number, x: number, y: number, z: number, hex: number, seg = 10) => {
      const g = new THREE.CylinderGeometry(rt, rb, h, seg).toNonIndexed();
      const c = new THREE.Color(hex), n = g.getAttribute('position').count, a = new Float32Array(n * 3);
      for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
      g.setAttribute('color', new THREE.BufferAttribute(a, 3));
      g.translate(x, y, z); parts.push(g);
    };
    // Weathered container wall (west side of the strip, against the yard containers).
    push(0.4, 3.1, 16, CX - 6.4, 1.55, CZ, 0x4a6a72);
    push(0.5, 0.35, 16, CX - 6.4, 3.25, CZ, 0x35545c);
    for (let i = 0; i < 5; i++) push(0.12, 2.7, 0.35, CX - 6.55, 1.55, CZ - 6.5 + i * 3.25, 0x3a5a62);
    // Lift-bay canopy: posts, roof slab and trim, open on the east and south.
    for (const [px, pz] of [[-4.6, -3], [4.6, -3], [-4.6, 3], [4.6, 3]] as const) push(0.32, 4.2, 0.32, CX + px, 2.1, CZ + pz, 0x6e6a5e);
    push(10.4, 0.22, 7.2, CX, 4.3, CZ, 0x8a5a34);
    push(10.6, 0.14, 0.3, CX, 4.18, CZ - 3.6, 0x5a3a22);
    push(0.3, 0.14, 7.4, CX + 5.2, 4.18, CZ, 0x5a3a22);
    push(10.4, 0.5, 0.22, CX, 3.9, CZ - 3.5, 0x4a4a48); // back beam
    // The lift itself: platform, side arms and a hanging-lamp cable.
    push(4.4, 0.3, 2.6, CX, 0.45, CZ - 1, 0x777a7e);
    push(0.22, 0.9, 0.22, CX - 1.9, 0.95, CZ - 2.1, 0x9a9a96);
    push(0.22, 0.9, 0.22, CX + 1.9, 0.95, CZ - 2.1, 0x9a9a96);
    push(0.22, 0.9, 0.22, CX - 1.9, 0.95, CZ + 0.1, 0x9a9a96);
    push(0.22, 0.9, 0.22, CX + 1.9, 0.95, CZ + 0.1, 0x9a9a96);
    push(0.08, 1.1, 0.08, CX, 3.65, CZ - 1, 0x2a2a2a);
    cyl(0.42, 0.55, 0.4, CX, 3.35, CZ - 1, 0x3a3a38); // lamp shade
    // Oil drums, a workbench and a tyre stack along the container wall.
    cyl(0.34, 0.34, 0.95, CX - 5.2, 0.48, CZ - 5.4, 0x8a4a2a);
    cyl(0.34, 0.34, 0.95, CX - 4.5, 0.48, CZ - 5.2, 0x5a6a4a);
    push(1.8, 0.12, 0.7, CX - 5.4, 0.85, CZ + 3.4, 0x7a5a38);
    push(0.12, 0.85, 0.12, CX - 6, 0.42, CZ + 3.1, 0x4a3a28);
    push(0.12, 0.85, 0.12, CX - 4.8, 0.42, CZ + 3.7, 0x4a3a28);
    cyl(0.36, 0.36, 0.32, CX + 5.6, 0.16, CZ + 4.4, 0x2a2a2a);
    cyl(0.36, 0.36, 0.32, CX + 5.6, 0.48, CZ + 4.4, 0x333333);
    cyl(0.36, 0.36, 0.32, CX + 5.6, 0.8, CZ + 4.4, 0x2a2a2a);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.8, metalness: 0.35 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    props.add(this.group, 'sign', { x: CX, z: CZ - 4.6, rotY: 0, text: 'CHOP', color: 0x8a4a2a });
    props.add(this.group, 'lamp', { x: CX + 6.4, z: CZ + 4.6 });
    props.add(this.group, 'crates', { x: CX + 5.4, z: CZ - 4.6, rotY: -0.3, color: 0x8a6a3a });
    props.add(this.group, 'cones', { x: CX - 5.6, z: CZ + 5.6, rotY: Math.PI / 2 });
    props.add(this.group, 'floodlight', { x: CX - 5.6, z: CZ - 5.8, rotY: Math.PI / 2, color: 0xffe9a8 });
    props.add(this.group, 'stall', { x: BUYER.x, z: BUYER.z + 2.2, rotY: Math.PI, text: 'BUYER', color: 0xd8a02a });
  }

  private buildGuard() {
    const m = new CharacterModel(MODELS.man ?? MODELS.woman ?? Object.values(MODELS)[0]);
    m.applyLook(randomLook('gang', false, () => 0.35));
    m.object.position.copy(this.guardPos);
    m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
    this.group.add(m.object);
    this.guard = m;
  }

  private openNow() {
    const h = this.game.gfx.timeOfDay;
    return h >= OPEN_H && h < CLOSE_H;
  }

  private startRun() {
    if (this.active || !this.openNow()) return;
    this.clearCars();
    this.active = true; this.phase = 'strip'; this.idx = 0; this.timeLeft = RUN_TIME;
    this.stripping = false; this.stripT = 0; this.alert = 0;
    for (const d of DONORS) {
      const v = this.game.spawnVehicle(d.kind, new THREE.Vector3(d.x, 0.9, d.z), d.yaw, d.color);
      v.input.handbrake = true;
      this.cars.push(v);
    }
    this.game.bus.emit('mission', { kind: 'start', id: 'chop-shop-parts-run', text: 'Strip 4 donor cars in the guard blind spot, then deliver' });
    this.game.hud.toast('PARTS RUN', 'Strip 4 donors in the blind spot - 10 s each, then haul to the buyer');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5 });
  }

  private stripCurrent() {
    const d = DONORS[this.idx];
    const car = this.cars[this.idx];
    if (car && !car.destroyed && this.game.player.vehicle !== car) this.game.removeVehicle(car);
    this.cars[this.idx] = undefined as unknown as Vehicle;
    this.game.hud.toast('PART STRIPPED', `${PART_NAMES[this.idx]} - ${this.idx + 1} of 4`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/drop_002.ogg', { volume: 0.5 });
    this.stripping = false; this.stripT = 0; this.idx++;
    if (this.idx >= DONORS.length) {
      this.phase = 'deliver';
      this.game.hud.toast('ALL PARTS STRIPPED', 'Haul them to the buyer');
    }
  }

  private deliver() {
    this.game.bus.emit('cash', { amount: PAY.big, reason: 'chop shop parts delivery' });
    this.game.hud.toast('PARTS DELIVERED', `${PAY.big} dollars`);
    this.game.bus.emit('mission', { kind: 'pass', id: 'chop-shop-parts-run' });
    this.endRun();
  }

  private fail(reason: string) {
    this.game.hud.toast('RUN FAILED', reason);
    this.game.bus.emit('mission', { kind: 'fail', id: 'chop-shop-parts-run' });
    this.endRun();
  }

  private endRun() {
    this.active = false; this.phase = 'idle'; this.idx = 0;
    this.stripping = false; this.stripT = 0; this.alert = 0;
    this.clearCars();
    this.setHud('');
  }

  private clearCars() {
    for (const c of this.cars) if (c && !c.destroyed && this.game.player.vehicle !== c) this.game.removeVehicle(c);
    this.cars.length = 0;
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const far = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 > 300 * 300;
    this.group.visible = !far;
    if (far) { this.setHud(''); return; }
    this.elapsed += dt;
    const d = Math.min(dt, 0.05);
    this.lampMat.emissiveIntensity = 0.9 + Math.sin(this.elapsed * 2.2) * 0.35;
    const open = this.openNow();
    const p = this.game.player.position;
    const nearShop = (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 36;
    this.updateGuard(d);
    this.updateSeen();

    if (!this.active) {
      this.ring.set(CX, 0.06, CZ, 3); this.ring.setColor(0xff7847); this.ring.setVisible(true);
      if (open && nearShop && !this.game.player.vehicle && !this.game.dead) {
        (this.game as any).interact?.offer({
          id: 'chop-shop-start', x: CX, y: 1, z: CZ, r: 5, priority: 4, hold: 1,
          label: `Start parts run - 4 donors, ${PAY.big} dollars at the buyer`,
          act: () => this.startRun(),
        });
        this.setHud('');
      } else if (!open) this.setHud(`Chop shop closed - opens ${OPEN_H}:00, closes ${CLOSE_H}:00`);
      else this.setHud('');
      return;
    }

    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.fail('Out of time - the fence walked'); return; }

    if (this.phase === 'strip') {
      const donor = DONORS[this.idx];
      this.blip.x = donor.x; this.blip.z = donor.z;
      this.game.frameBlips.push(this.blip);
      const nearDonor = (p.x - donor.x) ** 2 + (p.z - donor.z) ** 2 < 16;
      this.ring.set(donor.x, 0.06, donor.z, 3);
      this.ring.setColor(this.seen ? 0xff4433 : this.stripping ? 0x66ff99 : 0xff7847);
      this.ring.setVisible(true);
      if (this.stripping) {
        if (!nearDonor || this.game.player.vehicle || this.game.dead) this.stripping = false;
        else if (this.seen) this.stripT = Math.max(0, this.stripT - 2 * d); // spotted: progress slides back
        else this.stripT += d; // blind spot only: progress counts
        if (this.stripT >= STRIP_S) { this.stripCurrent(); return; }
      } else if (nearDonor && !this.game.player.vehicle && !this.game.dead) {
        (this.game as any).interact?.offer({
          id: 'chop-shop-strip', x: donor.x, y: 1, z: donor.z, r: 4, priority: 5, hold: 1,
          label: this.seen
            ? `Guard looking - wait for the blind spot, ${PART_NAMES[this.idx]}`
            : `Strip the ${PART_NAMES[this.idx]} in the blind spot - ${STRIP_S}s`,
          act: () => { this.stripping = true; },
        });
      }
      if (this.stripping) this.setHud(this.seen
        ? `SPOTTED - strip ${Math.floor(this.stripT)}/${STRIP_S}s sliding back`
        : `STRIP ${Math.floor(this.stripT)}/${STRIP_S}s - blind spot, stay put`);
      else this.setHud(this.seen
        ? `PARTS ${this.idx + 1}/4 - guard looking, wait for blind spot`
        : `PARTS ${this.idx + 1}/4 - strip the ${PART_NAMES[this.idx]} in the blind spot - ${Math.ceil(this.timeLeft)}s`);
    } else {
      this.blip.x = BUYER.x; this.blip.z = BUYER.z;
      this.game.frameBlips.push(this.blip);
      this.ring.set(BUYER.x, 0.06, BUYER.z, 3); this.ring.setColor(0xffd23f); this.ring.setVisible(true);
      if (!this.game.player.vehicle && !this.game.dead && (p.x - BUYER.x) ** 2 + (p.z - BUYER.z) ** 2 < 25) {
        (this.game as any).interact?.offer({
          id: 'chop-shop-deliver', x: BUYER.x, y: 1, z: BUYER.z, r: 5, priority: 5, hold: 1,
          label: `Deliver the parts - ${PAY.big} dollars`,
          act: () => this.deliver(),
        });
      }
      this.setHud(`DELIVER THE PARTS - ${Math.ceil(this.timeLeft)}s left`);
    }
  }

  private updateSeen() {
    const p = this.game.player.position;
    const dx = p.x - this.guardPos.x, dz = p.z - this.guardPos.z;
    const dist = Math.hypot(dx, dz);
    if (!this.active || this.game.dead || dist > VIEW) { this.seen = false; return; }
    const off = Math.atan2(dx, dz) - this.guardYaw;
    this.seen = Math.abs(Math.atan2(Math.sin(off), Math.cos(off))) < HALF;
  }

  private updateGuard(dt: number) {
    if (!this.guard) return;
    const ways = [
      { x: CX - 2, z: CZ - 8 }, { x: CX + 7, z: CZ - 8 },
      { x: CX + 7, z: CZ + 12 }, { x: CX - 2, z: CZ + 12 },
    ];
    const t = ways[this.guardTarget];
    const dx = t.x - this.guardPos.x, dz = t.z - this.guardPos.z;
    const dist = Math.hypot(dx, dz);
    if (this.pauseT > 0) {
      this.pauseT -= dt;
      this.guardYaw = Math.atan2(dx, dz) + Math.sin(this.elapsed * 1.4) * 1.0; // sweep at the corner
      this.guard.object.position.set(this.guardPos.x, 0, this.guardPos.z);
      this.guard.object.rotation.y = this.guardYaw;
      this.guard.play('idle', 0.1);
      this.guard.update(dt);
    } else if (dist < 1.2) {
      this.guardTarget = (this.guardTarget + 1) % ways.length;
      this.pauseT = 2.2;
    } else {
      const sp = 2.4;
      this.guardPos.x += (dx / dist) * sp * dt;
      this.guardPos.z += (dz / dist) * sp * dt;
      this.guardYaw = Math.atan2(dx, dz) + Math.sin(this.elapsed * 1.1) * 0.55; // cone swings as he walks
      this.guard.object.position.set(this.guardPos.x, 0, this.guardPos.z);
      this.guard.object.rotation.y = this.guardYaw;
      this.guard.play('walk', 0.15);
      this.guard.update(dt);
    }
    this.cone.position.set(this.guardPos.x, 0.08, this.guardPos.z);
    this.cone.rotation.y = this.guardYaw;
    if (this.active) {
      this.alert = Math.max(0, Math.min(1, this.alert + (this.seen ? 0.7 * dt : -0.5 * dt)));
      this.coneMat.color.setHex(this.alert > 0.6 ? 0xff4433 : this.alert > 0.05 ? 0xffc833 : 0x66ff99);
      if (this.alert >= 1) {
        this.alert = 0; this.stripping = false; this.stripT = 0;
        this.timeLeft = Math.max(1, this.timeLeft - 10);
        this.game.hud.toast('GUARD SPOTTED YOU', '-10 seconds - break line of sight');
        (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5 });
      }
    } else {
      this.alert = 0;
      this.coneMat.color.setHex(0x66ff99);
    }
  }

  busy() { return this.active; }

  stop() { this.endRun(); }

  debug() {
    return {
      active: this.active, visible: this.group.visible,
      phase: this.phase, stripped: this.phase === 'deliver' ? 4 : this.idx,
      timeLeft: Math.ceil(this.timeLeft), open: this.openNow(),
      guard: !!this.guard, seen: this.seen, stripping: this.stripping,
      stripT: Math.floor(this.stripT), alert: Math.round(this.alert * 100) / 100,
    };
  }

  dispose() {
    this.disposed = true;
    this.endRun();
    this.guard = null;
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh && m.geometry) m.geometry.dispose(); });
    this.coneMat.dispose();
    this.lampMat.dispose();
    this.ring.remove();
    this.hud?.remove();
    delete (this.game as any).chopShopPartsRun;
  }
}

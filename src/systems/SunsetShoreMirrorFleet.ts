import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';
import { props } from '../render/PropKit';

const CX = 287, CZ = 580, GY = -0.4;
const NEAR = 300;
const NEED = 6;
const RUN_TIME = 180;
const BOAT_X: number[] = [];
for (let i = 0; i < NEED; i++) BOAT_X.push(CX - 24 + i * 9.6);
const CAR_KIND = 'sedan' in VEHICLE_SPECS ? 'sedan' : 'sports';
const _m = new THREE.Matrix4();
const _p = new THREE.Vector3();
const _col = new THREE.Color();

function tinted(geo: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const g = geo.toNonIndexed();
  const c = new THREE.Color(hex);
  const n = g.attributes.position.count;
  const arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return g;
}

export class SunsetShoreMirrorFleet implements System {
  static anchor = { x: CX, z: CZ, r: 60 };
  private group = new THREE.Group();
  private liveGroup = new THREE.Group();
  private restRing: InstHandle | null = null;
  private boatRings: InstHandle[] = [];
  private boatBeams: InstHandle[] = [];
  private orbs: InstBatch | null = null;
  private fleetMesh: THREE.Mesh | null = null;
  private standMat = mats.std({ vertexColors: true, roughness: 0.7, metalness: 0.2 });
  private glowMat = mats.unique({ color: 0x331100, emissive: 0xff9a3d, emissiveIntensity: 1.2, roughness: 0.6 });
  private signMat = mats.uniqueBasic({ vertexColors: true });
  private wasNear = false;
  private lastFleetY = 0;
  private lastGlow = 0;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private skipper: CharacterModel | null = null;
  private car: Vehicle | null = null;
  private disposed = false;
  private live = false;
  private lit = 0;
  private mistakes = 0;
  private tLeft = 0;
  private order: number[] = [];
  private tickAcc = 0;
  private mirrorFlash = -1;
  private mirrorFlashT = 0;
  private lastNext = -1;
  private blip = { x: CX, z: CZ, color: '#ff9a3d', size: 8 };

  constructor(private game: Game) {
    (game as any).sunsetShoreMirrorFleet = this;
    this.group.name = 'sunset-shore-mirror-fleet';
    this.group.visible = false;
    this.liveGroup.name = 'sunset-shore-mirror-fleet-live';
    this.liveGroup.visible = false;
    this.group.add(this.liveGroup);
    this.game.gfx.scene.add(this.group);
    // At rest only: one FLEET sign and one ring of at most 3 m at CX, CZ.
    props.add(this.group, 'neon', { x: CX, y: GY + 2.2, z: CZ - 2.2, text: 'FLEET', color: 0xff9a3d });
    this.restRing = inst.add('ring', { x: CX, y: GY + 0.06, z: CZ, scale: 3, color: 0xff9a3d, owner: this.group });
    this.buildFleet();
    this.buildStanding();
    for (let i = 0; i < NEED; i++) {
      const x = BOAT_X[i], z = CZ + 21 + (i % 2) * 1.5;
      this.boatRings.push(inst.add('ring', { x, y: -0.5, z, scale: 2.2, color: 0x35a8ff, owner: this.liveGroup }));
      this.boatBeams.push(inst.add('beam', { x, y: 0, z, sx: 1.2, sy: 16, sz: 1.2, color: 0x35a8ff, owner: this.liveGroup }));
      this.boatBeams[i].setVisible(false);
    }
    this.orbs = inst.batch('orb', NEED, { owner: this.liveGroup, base: new THREE.Matrix4().makeScale(0.45, 0.45, 0.45) });
    for (let i = 0; i < NEED; i++) {
      _m.makeTranslation(BOAT_X[i], 2.6, CZ + 21 + (i % 2) * 1.5);
      this.orbs.setMatrixAt(i, _m);
    }
    try {
      const m = new CharacterModel(MODELS.man);
      m.applyLook(randomLook('beach', false, () => 0.61));
      m.object.position.set(CX + 2, GY, CZ - 8);
      m.object.rotation.y = 0;
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.liveGroup.add(m.object);
      this.skipper = m;
    } catch { this.skipper = null; }
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.end(false); });
  }

  private boatZ(i: number) { return CZ + 21 + (i % 2) * 1.5; }

  private buildFleet() {
    const parts: THREE.BufferGeometry[] = [];
    const palette = [0x2f6fd8, 0xd83a2f, 0x2fa8a0, 0xd8a12f, 0x7a4fd8, 0x2fd86a];
    for (let i = 0; i < NEED; i++) {
      const x = BOAT_X[i], z = this.boatZ(i);
      const yaw = (i % 2 === 0 ? 1 : -1) * 0.12;
      const add = (geo: THREE.BufferGeometry, hex: number, px: number, py: number, pz: number, ry = 0) => {
        const g = tinted(geo, hex);
        if (ry) g.applyMatrix4(new THREE.Matrix4().makeRotationY(ry));
        g.translate(x + px, py, z + pz);
        parts.push(g);
      };
      add(new THREE.BoxGeometry(5, 1.1, 2.3), palette[i], 0, -0.3, 0, yaw);
      add(new THREE.ConeGeometry(1.15, 1.6, 4), palette[i], Math.cos(yaw) * 3.1, -0.3, -Math.sin(yaw) * 3.1, yaw);
      add(new THREE.BoxGeometry(2.2, 1.1, 1.7), 0xf2ead8, -0.4, 0.9, 0, yaw);
      add(new THREE.BoxGeometry(2.3, 0.25, 1.8), 0x223044, -0.4, 1.55, 0, yaw);
      add(new THREE.CylinderGeometry(0.09, 0.09, 3.4, 6), 0x8a6a42, 0.8, 2.2, 0, yaw);
      add(new THREE.BoxGeometry(0.7, 0.12, 1.5), 0xffd23f, 0.8, 3.7, 0, yaw);
      add(new THREE.BoxGeometry(0.5, 0.3, 0.5), 0x111111, -1.6, 0.2, 0, yaw);
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, this.standMat);
    mesh.castShadow = false; mesh.receiveShadow = false;
    mesh.userData.hero = true;
    this.fleetMesh = mesh;
    this.liveGroup.add(mesh);
  }

  private buildStanding() {
    const stand: THREE.BufferGeometry[] = [];
    const add = (geo: THREE.BufferGeometry, hex: number, x: number, y: number, z: number, ry = 0) => {
      const g = tinted(geo, hex);
      if (ry) g.applyMatrix4(new THREE.Matrix4().makeRotationY(ry));
      g.translate(x, y, z);
      stand.push(g);
    };
    for (let i = 0; i < 9; i++) add(new THREE.BoxGeometry(1.7, 0.5, 0.8), i % 2 ? 0x7d7a72 : 0x8d8a82, CX - 13.6 + i * 3.4, GY + 0.25, CZ - 12.6);
    add(new THREE.BoxGeometry(11, 0.25, 3.2), 0x8a6a42, CX, GY + 0.13, CZ - 3.4);
    for (const px of [-10, 10]) {
      add(new THREE.CylinderGeometry(0.09, 0.11, 4.2, 8), 0x2e3136, CX + px, GY + 2.1, CZ - 12);
      add(new THREE.BoxGeometry(1.1, 0.12, 0.12), 0x2e3136, CX + px, GY + 4.15, CZ - 12);
      add(new THREE.BoxGeometry(0.55, 0.22, 0.25), 0xffd27a, CX + px, GY + 4.02, CZ - 11.85);
    }
    add(new THREE.CylinderGeometry(0.11, 0.13, 5.6, 8), 0x2e3136, CX + 6, GY + 2.8, CZ - 12);
    add(new THREE.BoxGeometry(1.3, 0.7, 0.3), 0xdfe4e8, CX + 6, GY + 5.5, CZ - 11.85);
    for (let i = 0; i < 4; i++) {
      const cx = CX - 5.4 + i * 1.8;
      add(new THREE.ConeGeometry(0.34, 0.7, 8), 0xff8a3d, cx, GY + 0.35, CZ - 6);
      add(new THREE.BoxGeometry(0.55, 0.08, 0.55), 0xcc5522, cx, GY + 0.04, CZ - 6);
    }
    for (const [bx, bz] of [[CX - 2.4, CZ - 1.6], [CX + 2.4, CZ - 1.6], [CX - 2.4, CZ + 1.6], [CX + 2.4, CZ + 1.6]] as const) {
      add(new THREE.CylinderGeometry(0.16, 0.18, 0.8, 8), 0xff9a3d, bx, GY + 0.4, bz);
    }
    add(new THREE.CylinderGeometry(0.45, 0.45, 0.95, 12), 0x2f6fd8, CX - 8, GY + 0.48, CZ - 10.5);
    add(new THREE.CylinderGeometry(0.45, 0.45, 0.95, 12), 0x223044, CX + 8, GY + 0.48, CZ - 10.5);
    add(new THREE.BoxGeometry(0.9, 0.9, 0.9), 0x8a6a42, CX - 12, GY + 0.45, CZ - 10.5, 0.3);
    add(new THREE.BoxGeometry(0.9, 0.9, 0.9), 0xd8a12f, CX + 12, GY + 0.45, CZ - 10.5, -0.2);
    add(new THREE.BoxGeometry(2.2, 0.1, 0.6), 0x8a6a42, CX - 7, GY + 0.5, CZ - 8.5);
    add(new THREE.BoxGeometry(0.12, 0.55, 0.6), 0x2e3136, CX - 8, GY + 0.28, CZ - 8.5);
    add(new THREE.BoxGeometry(0.12, 0.55, 0.6), 0x2e3136, CX - 6, GY + 0.28, CZ - 8.5);
    add(new THREE.BoxGeometry(0.09, 4.6, 0.09), 0x2e3136, CX - 2.4, GY + 2.3, CZ - 11.5);
    add(new THREE.BoxGeometry(0.09, 4.6, 0.09), 0x2e3136, CX + 2.4, GY + 2.3, CZ - 11.5);
    const standGeo = mergeGeometries(stand, false);
    stand.forEach((g) => g.dispose());
    if (standGeo) {
      const m = new THREE.Mesh(standGeo, this.standMat);
      m.castShadow = false; m.receiveShadow = false; m.matrixAutoUpdate = false;
      this.liveGroup.add(m);
    }
    const glow: THREE.BufferGeometry[] = [];
    const glowAdd = (geo: THREE.BufferGeometry, x: number, y: number, z: number) => {
      const g = geo.toNonIndexed(); g.translate(x, y, z); glow.push(g);
    };
    glowAdd(new THREE.RingGeometry(1.7, 2.1, 36).rotateX(-Math.PI / 2), CX, GY + 0.08, CZ);
    glowAdd(new THREE.BoxGeometry(0.9, 0.1, 0.1), CX - 10, GY + 4.06, CZ - 11.72);
    glowAdd(new THREE.BoxGeometry(0.9, 0.1, 0.1), CX + 10, GY + 4.06, CZ - 11.72);
    glowAdd(new THREE.BoxGeometry(1.15, 0.12, 0.12), CX + 6, GY + 5.5, CZ - 11.68);
    glowAdd(new THREE.BoxGeometry(5.6, 0.12, 0.12), CX, GY + 4.95, CZ - 11.42);
    const glowGeo = mergeGeometries(glow, false);
    glow.forEach((g) => g.dispose());
    if (glowGeo) {
      const m = new THREE.Mesh(glowGeo, this.glowMat);
      m.castShadow = false; m.matrixAutoUpdate = false;
      this.liveGroup.add(m);
    }
    const sign: THREE.BufferGeometry[] = [];
    const sAdd = (geo: THREE.BufferGeometry, hex: number, x: number, y: number, z: number) => {
      const g = tinted(geo, hex); g.translate(x, y, z); sign.push(g);
    };
    const zf = CZ - 11.42, sy = GY + 4.35;
    sAdd(new THREE.BoxGeometry(5.4, 1.1, 0.12), 0x14100a, CX, sy, zf);
    const V = (cx: number, dx: number, dy: number) => sAdd(new THREE.BoxGeometry(0.1, 0.68, 0.06), 0xff9a3d, cx + dx, sy + dy, zf + 0.09);
    const H = (cx: number, dx: number, dy: number) => sAdd(new THREE.BoxGeometry(0.42, 0.1, 0.06), 0xff9a3d, cx + dx, sy + dy, zf + 0.09);
    const letters: string[] = ['M', 'I', 'R', 'R', 'O', 'R'];
    letters.forEach((L, li) => {
      const cx = CX - 2.1 + li * 0.84;
      if (L === 'M') { V(cx, -0.18, 0); V(cx, 0.18, 0); H(cx, 0, 0.12); }
      else if (L === 'I') { H(cx, 0, 0.29); V(cx, 0, 0); H(cx, 0, -0.29); }
      else if (L === 'R') { V(cx, -0.18, 0); H(cx, -0.02, 0.29); H(cx, -0.02, 0.05); V(cx, 0.16, 0.17); V(cx, 0.16, -0.17); }
      else { V(cx, -0.18, 0); V(cx, 0.18, 0); H(cx, 0, 0.29); H(cx, 0, -0.29); }
    });
    const signGeo = mergeGeometries(sign, false);
    sign.forEach((g) => g.dispose());
    if (signGeo) {
      const m = new THREE.Mesh(signGeo, this.signMat);
      m.castShadow = false; m.matrixAutoUpdate = false;
      this.liveGroup.add(m);
    }
  }

  busy() { return this.live; }

  start() {
    if (this.live || this.disposed) return;
    if (!charge(this.game, PAY.petty, 'mirror fleet')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars needed`);
      return;
    }
    this.live = true;
    this.liveGroupOn();
    this.lit = 0; this.mistakes = 0; this.tLeft = RUN_TIME;
    this.tickAcc = 0; this.lastNext = -1; this.mirrorFlash = -1;
    const westFirst = Math.random() < 0.5;
    this.order = westFirst ? [0, 5, 1, 4, 2, 3] : [5, 0, 4, 1, 3, 2];
    for (let i = 0; i < NEED; i++) {
      this.boatRings[i]?.setColor(0x35a8ff);
      this.boatRings[i]?.setVisible(true);
      this.boatBeams[i]?.setVisible(false);
      this.orbs?.setColorAt(i, _col.setHex(0x35a8ff));
    }
    this.game.bus.emit('mission', { kind: 'start', id: 'sunset-shore-mirror-fleet', text: `Light 6 mirror boats in mirror order` });
    this.game.hud.toast('MIRROR FLEET', `Light the ${westFirst ? 'westmost' : 'eastmost'} boat first - mirror order`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/impactBell_heavy_002.ogg', { volume: 0.5, position: _p.set(CX, 1, CZ) });
    this.refreshTarget();
  }

  stop() { this.end(false); }

  private refreshTarget() {
    if (!this.live || this.lit >= NEED) return;
    const next = this.order[this.lit];
    if (next === this.lastNext) return;
    this.lastNext = next;
    for (let i = 0; i < NEED; i++) this.boatBeams[i]?.setVisible(i === next);
    this.boatRings[next]?.setColor(0xffd23f);
  }

  private lightBoat(i: number) {
    if (!this.live || i < 0 || i >= NEED) return;
    if (i !== this.order[this.lit]) {
      this.mistakes++;
      this.tLeft = Math.max(0, this.tLeft - 10);
      this.game.hud.toast('WRONG MIRROR', 'That is not the next mirror - 10 seconds lost');
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5, position: _p.set(CX, 1, CZ) });
      if (this.tLeft <= 0) this.end(false);
      return;
    }
    this.lit++;
    this.boatRings[i]?.setColor(0x3cdc5a);
    this.boatBeams[i]?.setVisible(false);
    this.orbs?.setColorAt(i, _col.setHex(0xffd23f));
    const twin = NEED - 1 - i;
    if (twin !== i) { this.mirrorFlash = twin; this.mirrorFlashT = 1.2; }
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5, position: _p.set(CX, 1, CZ) });
    if (this.lit >= NEED) { this.end(true); return; }
    this.game.hud.toast(`MIRROR ${this.lit}/${NEED}`, 'The twin boat answers across the water');
    this.refreshTarget();
  }

  private liveGroupOn() {
    this.liveGroup.visible = true;
    try {
      this.car = this.game.spawnVehicle(CAR_KIND, new THREE.Vector3(CX - 10, GY + 1.3, CZ + 1), Math.PI / 2, 0xd8322a);
      this.car.input.handbrake = true;
    } catch { this.car = null; }
  }

  private liveGroupOff() {
    this.liveGroup.visible = false;
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) this.game.removeVehicle(this.car);
    this.car = null;
  }

  private end(won: boolean) {
    if (!this.live) return;
    this.live = false;
    this.liveGroupOff();
    this.lastNext = -1;
    for (const b of this.boatBeams) b.setVisible(false);
    this.setHud('');
    if (won) {
      this.game.bus.emit('cash', { amount: PAY.heist, reason: 'mirror fleet' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'sunset-shore-mirror-fleet' });
      if (this.mistakes === 0) {
        try { this.game.wanted.addHeat(-25); } catch { /* heat optional */ }
        this.game.hud.toast('CLEAN MIRROR FLEET', `+${PAY.heist} dollars - 25 heat cleared`);
      } else {
        this.game.hud.toast('MIRROR FLEET DONE', `+${PAY.heist} dollars - ${this.mistakes} wrong mirror${this.mistakes > 1 ? 's' : ''}`);
      }
    } else if (this.lit > 0) {
      this.game.bus.emit('mission', { kind: 'fail', id: 'sunset-shore-mirror-fleet' });
      this.game.hud.toast('FLEET WENT DARK', `${this.lit}/${NEED} boats lit`);
    }
  }

  private playerRideNear(): boolean {
    const p = this.game.player.position;
    if ((p.x - CX) ** 2 + (p.z - CZ) ** 2 < 60 * 60) return true;
    const v = this.game.player.vehicle?.position;
    return !!v && (v.x - CX) ** 2 + (v.z - CZ) ** 2 < 60 * 60;
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    if (dx * dx + dz * dz > NEAR * NEAR) {
      if (this.wasNear && !this.playerRideNear()) { this.wasNear = false; this.group.visible = false; }
      return;
    }
    if (!this.wasNear) { this.wasNear = true; this.group.visible = true; }
    const t = this.game.time;
    const glow = (this.live ? 1.6 : 1.1) + Math.sin(t * 3) * 0.35;
    if (Math.abs(glow - this.lastGlow) > 0.01) { this.lastGlow = glow; this.glowMat.emissiveIntensity = glow; }
    if (this.live && this.fleetMesh) {
      const y = Math.sin(t * 0.9) * 0.06;
      if (Math.abs(y - this.lastFleetY) > 0.001) { this.lastFleetY = y; this.fleetMesh.position.y = y; }
    }
    if (this.live && this.skipper && dx * dx + dz * dz < 120 * 120) this.skipper.update(dt);
    this.game.frameBlips.push(this.blip);
    const p = this.game.player.position;
    const onFoot = !this.game.player.vehicle && !this.game.dead;
    if (!this.live) {
      this.setHud('');
      if (onFoot && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 42) {
        (this.game as any).interact?.offer({
          id: 'sunset-shore-mirror-fleet-start', x: CX, y: GY + 1, z: CZ, r: 6.5, priority: 6, hold: 1,
          label: `Light the mirror fleet - ${PAY.petty} dollars`,
          act: () => this.start(),
        });
      }
      return;
    }
    this.tLeft -= dt;
    if (this.tLeft <= 0) { this.end(false); return; }
    this.tickAcc += dt;
    if (this.tickAcc >= 0.1) {
      this.tickAcc = 0;
      this.refreshTarget();
      if (this.mirrorFlash >= 0) {
        this.mirrorFlashT -= 0.1;
        if (this.mirrorFlashT <= 0) this.mirrorFlash = -1;
      }
    }
    if (onFoot) {
      for (let i = 0; i < NEED; i++) {
        const litAlready = this.order.indexOf(i) < this.lit;
        if (litAlready) continue;
        const bx = BOAT_X[i], bz = this.boatZ(i);
        if ((p.x - bx) ** 2 + (p.z - bz) ** 2 < 81) {
          (this.game as any).interact?.offer({
            id: `sunset-shore-mirror-fleet-boat-${i}`, x: bx, y: GY + 1, z: bz, r: 9, priority: 7, hold: 1,
            label: i === this.order[this.lit] ? `Light mirror boat ${this.lit + 1} of ${NEED}` : `Light mirror boat ${i + 1} (wrong mirror?)`,
            act: () => this.lightBoat(i),
          });
        }
      }
    }
    const nextName = this.lit < NEED ? (BOAT_X[this.order[this.lit]] < CX ? 'WEST' : 'EAST') + ' boat next' : 'all lit';
    this.setHud(`MIRROR FLEET ${this.lit}/${NEED} - ${nextName} - ${Math.ceil(this.tLeft)}s`);
  }

  debug() {
    return { active: this.live, visible: this.group.visible, lit: this.lit, mistakes: this.mistakes, tLeft: Math.ceil(this.tLeft) };
  }

  dispose() {
    this.disposed = true;
    this.live = false;
    this.liveGroup.visible = false;
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) this.game.removeVehicle(this.car);
    this.car = null;
    this.restRing?.remove(); this.restRing = null;
    for (const h of this.boatRings) h.remove();
    this.boatRings.length = 0;
    for (const h of this.boatBeams) h.remove();
    this.boatBeams.length = 0;
    this.orbs?.dispose(); this.orbs = null;
    this.glowMat.dispose();
    this.signMat.dispose();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh && m.geometry) m.geometry.dispose(); });
    this.hud?.remove();
    delete (this.game as any).sunsetShoreMirrorFleet;
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }
}

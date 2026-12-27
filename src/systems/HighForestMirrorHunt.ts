// clearing: 60
// The cone is the password: a mirror only answers while the sweeping light cone is on it.
// 4 mirrors (one merged mesh), 6 answers, 150 s. A dark flash costs 10 s; flashing from a lane raises heat.
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';

const CX = -500, CZ = -1094, GY = 128.8, NEAR = 300;
const HUNT_S = 150, NEED = 6, DARK_COST = 10, CONE_R = 17, HALF = 0.38, PERIOD = 14;
const _m = new THREE.Matrix4();

interface Mirror { x: number; z: number; y: number; cool: number; flash: number }

export class HighForestMirrorHunt implements System {
  static anchor = { x: CX, z: CZ, r: 60 };
  private group = new THREE.Group();
  private disposed = false;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 10 };
  private mirrors: Mirror[] = [];
  private orbs!: InstBatch;
  private ring: InstHandle | null = null;
  private cone!: THREE.Mesh;
  private coneMat = mats.uniqueBasic({ color: 0xffd23f, transparent: true, opacity: 0.32, depthWrite: false });
  private lampMat = mats.unique({ color: 0x442c08, emissive: 0xffc93c, emissiveIntensity: 1.2, roughness: 0.5 });
  private lamp!: THREE.Mesh;
  private poleMesh: THREE.Mesh | null = null;
  private car: any = null;
  private active = false;
  private timeLeft = 0;
  private answers = 0;
  private darks = 0;
  private coneYaw = 0;
  private hudAcc = 0;
  private carAcc = 0;
  private mirrorGeo: THREE.BufferGeometry | null = null;

  constructor(private game: Game) {
    (game as any).highForestMirrorHunt = this;
    this.group.name = 'high-forest-mirror-hunt';
    game.gfx.scene.add(this.group);
    this.build();
    this.spawnCar();
    try {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      game.hud.region('bc').appendChild(this.hud);
    } catch { /* HUD not ready */ }
    game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.stop(false); });
  }

  private ground(x: number, z: number): number {
    try { const y = this.game.city?.heightAt?.(x, z); if (typeof y === 'number' && Number.isFinite(y)) return y; } catch { /* fallback */ }
    return GY;
  }

  private tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
    const col = new THREE.Color(hex);
    const n = g.attributes.position.count;
    const arr = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) { arr[i * 3] = col.r; arr[i * 3 + 1] = col.g; arr[i * 3 + 2] = col.b; }
    g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
    return g;
  }

  private build() {
    const gy = this.ground(CX, CZ);
    // Hunt front facing the show camera (-z side): gold sign, rust stall, ticket desk.
    props.add(this.group, 'sign', { x: CX, y: gy, z: CZ - 14, rotY: Math.PI, text: 'MIRROR', color: 0xd8a820 });
    props.add(this.group, 'stall', { x: CX - 5.5, y: this.ground(CX - 5.5, CZ - 13), z: CZ - 13, rotY: Math.PI, text: 'MIRROR HUNT', color: 0xb4502a });
    props.add(this.group, 'desk', { x: CX + 5.5, y: this.ground(CX + 5.5, CZ - 12), z: CZ - 12, rotY: Math.PI, text: 'FLASH', color: 0xd8a820 });
    props.add(this.group, 'lamp', { x: CX - 10, y: this.ground(CX - 10, CZ - 10), z: CZ - 10, color: 0xd8a820 });
    props.add(this.group, 'floodlight', { x: CX + 10, y: this.ground(CX + 10, CZ - 11), z: CZ - 11, rotY: -Math.PI / 4, color: 0xffd23f });
    props.add(this.group, 'cones', { x: CX + 14, y: this.ground(CX + 14, CZ + 12), z: CZ + 12, rotY: 0.4, color: 0xff7722 });

    // Four mirrors in one merged mesh, facing the lamp at the centre.
    const spots: [number, number][] = [[-12, -6], [12, -6], [-12, 8], [12, 8]];
    const parts: THREE.BufferGeometry[] = [];
    for (const [ox, oz] of spots) {
      const x = CX + ox, z = CZ + oz, y = this.ground(x, z);
      this.mirrors.push({ x, z, y, cool: 0, flash: 0 });
      const yaw = Math.atan2(CX - x, CZ - z);
      const post = this.tint(new THREE.BoxGeometry(0.22, 1.6, 0.22).toNonIndexed(), 0x5a4232);
      post.translate(x, y + 0.8, z);
      const frame = this.tint(new THREE.BoxGeometry(1.15, 1.35, 0.12).toNonIndexed(), 0x8a3b1e);
      frame.rotateY(yaw); frame.translate(x, y + 1.7, z);
      const plate = this.tint(new THREE.BoxGeometry(0.85, 1.05, 0.05).toNonIndexed(), 0xbfeaf5);
      plate.rotateY(yaw); plate.translate(x + Math.sin(yaw) * 0.09, y + 1.7, z + Math.cos(yaw) * 0.09);
      const foot = this.tint(new THREE.CylinderGeometry(0.45, 0.55, 0.18, 10).toNonIndexed(), 0x4d4038);
      foot.translate(x, y + 0.09, z);
      parts.push(post, frame, plate, foot);
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      this.mirrorGeo = geo;
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.55, metalness: 0.55 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    // Hunt lamp at the centre, with the sweeping cone on the ground.
    const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.14, 0.2, 5.2, 8).toNonIndexed(), mats.std({ color: 0x3a3f45, roughness: 0.6, metalness: 0.6 }));
    pole.position.set(CX, gy + 2.6, CZ); pole.castShadow = false; this.group.add(pole);
    this.poleMesh = pole;
    this.lamp = new THREE.Mesh(new THREE.SphereGeometry(0.42, 12, 10), this.lampMat);
    this.lamp.position.set(CX, gy + 5.4, CZ); this.lamp.castShadow = false; this.group.add(this.lamp);
    this.cone = new THREE.Mesh(new THREE.CircleGeometry(CONE_R, 20, -Math.PI / 2 - HALF, HALF * 2).rotateX(-Math.PI / 2), this.coneMat);
    this.cone.position.set(CX, gy + 0.15, CZ);
    this.cone.visible = false;
    this.group.add(this.cone);
    this.ring = inst.add('ring', { x: CX, y: gy + 0.08, z: CZ - 14, scale: 2.6, color: 0xffd23f, owner: this.group });
    this.orbs = inst.batch('orb', 4, { owner: this.group, base: new THREE.Matrix4().makeScale(0.5, 0.5, 0.5), color: 0x8fb8c4 });
    for (let i = 0; i < 4; i++) {
      _m.makeTranslation(this.mirrors[i].x, this.mirrors[i].y + 2.6, this.mirrors[i].z);
      this.orbs.setMatrixAt(i, _m);
      this.orbs.handles[i].setColor(0x8fb8c4);
    }
  }

  private spawnCar() {
    if (this.car && !this.car.destroyed) return;
    try {
      const x = CX + 20, z = CZ + 15;
      const v = this.game.spawnVehicle('sedan', new THREE.Vector3(x, this.ground(x, z) + 0.9, z), -0.7, 0x2fa8a0);
      if (v?.input) v.input.handbrake = true;
      this.car = v;
    } catch { /* car is dressing only */ }
  }

  busy(): boolean { return this.active; }

  start() {
    if (this.active || this.disposed) return;
    if (!charge(this.game, PAY.petty, 'mirror hunt entry')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars needed`);
      return;
    }
    this.active = true; this.timeLeft = HUNT_S; this.answers = 0; this.darks = 0;
    for (const mk of this.mirrors) { mk.cool = 0; mk.flash = 0; }
    this.cone.visible = true;
    this.game.bus.emit('mission', { kind: 'start', id: 'high-forest-mirror-hunt', text: 'Flash mirrors inside the cone' });
    this.game.hud.toast('MIRROR HUNT', `Flash ${NEED} times inside the cone - ${HUNT_S} s`);
    this.audio('confirmation_001');
  }

  stop(done = false) {
    if (!this.active) return;
    this.active = false;
    this.cone.visible = false;
    this.setHud('');
    this.game.bus.emit('mission', { kind: done ? 'pass' : 'fail', id: 'high-forest-mirror-hunt' });
  }

  private audio(name: string) {
    try { (this.game as any).audio?.play(`/assets/audio/kenney-interface-sounds/${name}.ogg`, { volume: 0.5, position: new THREE.Vector3(CX, this.ground(CX, CZ) + 1, CZ) }); } catch { /* no audio */ }
  }

  private inCone(mk: Mirror): boolean {
    const dx = mk.x - CX, dz = mk.z - CZ;
    if (dx * dx + dz * dz > CONE_R * CONE_R) return false;
    const off = Math.atan2(dx, dz) - this.coneYaw;
    return Math.abs(Math.atan2(Math.sin(off), Math.cos(off))) < HALF;
  }

  private flash(i: number) {
    if (!this.active || this.disposed) return;
    const mk = this.mirrors[i];
    if (!mk || mk.cool > 0) return;
    if (this.game.player.vehicle) {
      this.game.wanted.addHeat(20);
      this.game.hud.toast('LANE FLASH', 'A driver saw that - heat up');
    }
    if (this.inCone(mk)) {
      mk.cool = 6; mk.flash = 1.2;
      this.answers++;
      this.audio('drop_002');
      if (this.answers >= NEED) this.finish();
    } else {
      this.timeLeft -= DARK_COST; this.darks++;
      this.game.hud.toast('DARK FLASH', `No cone on that mirror - -${DARK_COST} s`);
      this.audio('error_004');
      if (this.timeLeft <= 0) { this.game.hud.toast('THE CONE FADE', 'Hunt timed out'); this.stop(false); }
    }
  }

  private finish() {
    this.game.bus.emit('cash', { amount: PAY.job, reason: 'mirror hunt banked' });
    if (this.darks === 0) {
      try { this.game.wanted.addHeat(-20); } catch { /* heat optional */ }
      this.game.hud.toast('CLEAN MIRROR HUNT', `+${PAY.job} dollars - heat cleared`);
    } else {
      this.game.hud.toast('MIRROR HUNT BANKED', `+${PAY.job} dollars`);
    }
    this.audio('confirmation_001');
    this.stop(true);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    this.group.visible = dx * dx + dz * dz < NEAR * NEAR;
    if (!this.group.visible) return;
    const d = Math.min(dt, 0.05);
    const t = this.game.time;
    this.lampMat.emissiveIntensity = this.active ? 1.6 + Math.sin(t * 6) * 0.9 : 1.1 + Math.sin(t * 2) * 0.35;
    this.carAcc += d;
    if (this.carAcc > 2) { this.carAcc = 0; if (!this.car || this.car.destroyed) this.spawnCar(); }
    const p = this.game.player.position;
    if (!this.game.dead) {
      if (!this.active && !this.game.player.vehicle && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 36) {
        (this.game as any).interact?.offer({
          id: 'mirror-hunt-start', x: CX, y: this.ground(CX, CZ) + 1, z: CZ - 14, r: 5, priority: 3,
          label: `Start mirror hunt - ${NEED} answers - ${HUNT_S} s - ${PAY.petty} dollars`,
          act: () => this.start(),
        });
      }
      if (this.active) {
        for (let i = 0; i < this.mirrors.length; i++) {
          const mk = this.mirrors[i];
          if ((p.x - mk.x) ** 2 + (p.z - mk.z) ** 2 < 12.25) {
            (this.game as any).interact?.offer({
              id: `mirror-flash-${i}`, x: mk.x, y: mk.y + 1.7, z: mk.z, r: 3.5, priority: 4, vehicleOk: true,
              label: this.inCone(mk) ? `Flash mirror ${this.answers + 1}/${NEED} - in the cone!` : `Flash mirror - dark, -${DARK_COST} s`,
              act: () => this.flash(i),
            });
          }
        }
      }
    }
    if (!this.active) { this.setHud(''); return; }
    this.timeLeft -= d;
    if (this.timeLeft <= 0) { this.game.hud.toast('THE CONE FADE', 'Hunt timed out'); this.stop(false); return; }
    this.coneYaw = (this.coneYaw + d * (Math.PI * 2 / PERIOD)) % (Math.PI * 2);
    this.cone.rotation.y = this.coneYaw;
    for (let i = 0; i < this.mirrors.length; i++) {
      const mk = this.mirrors[i];
      if (mk.cool > 0) mk.cool -= d;
      if (mk.flash > 0) mk.flash -= d;
      if (mk.flash > 0) this.orbs.handles[i].setColor(0xffd23f);
      else if (mk.cool > 0) this.orbs.handles[i].setColor(0x2a6f7a);
      else if (this.inCone(mk)) this.orbs.handles[i].setColor(0xfff3b0);
      else this.orbs.handles[i].setColor(0x8fb8c4);
      if (this.inCone(mk)) { this.blip.x = mk.x; this.blip.z = mk.z; }
    }
    this.game.frameBlips.push(this.blip);
    this.hudAcc += d;
    if (this.hudAcc >= 0.25) {
      this.hudAcc = 0;
      this.setHud(`MIRRORS ${this.answers}/${NEED} - ${Math.ceil(this.timeLeft)} s left`);
    }
  }

  debug() {
    return { active: this.active, visible: this.group.visible, answers: this.answers, timeLeft: Math.ceil(Math.max(0, this.timeLeft)), darks: this.darks };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) {
      try { this.game.removeVehicle(this.car); } catch { /* already gone */ }
    }
    this.car = null;
    this.orbs?.dispose();
    this.ring?.remove();
    this.mirrorGeo?.dispose(); this.mirrorGeo = null;
    this.cone.geometry.dispose();
    this.coneMat.dispose();
    this.lampMat.dispose();
    this.lamp.geometry.dispose();
    this.poleMesh?.geometry.dispose();
    this.hud?.remove();
    this.game.gfx.scene.remove(this.group);
    delete (this.game as any).highForestMirrorHunt;
  }
}

import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { mats } from '../render/Mats';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';
import type { Vehicle } from '../entities/Vehicle';

const RX = -234, RZ = -308; // rope ring, 12 m east of the x = -246 road line, pavement, ground y 0
const NEAR = 300;
const DURATION = 150;
const NEED = 6;
const CYCLE = 3.6; // seconds: wobble, then steady, repeat
const WOBBLE_LEN = 1.8;
const RING_R = 2.6;
const FRONT_Z = RZ - 4.2;

export class DocksideBrawl implements System {
  static anchor = { x: RX, z: RZ, r: 80 };
  private group = new THREE.Group();
  private disposed = false;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private ringMark: InstHandle | null = null;
  private ringGroup = new THREE.Group();
  private lampMat = mats.unique({ color: 0x2a1c08, emissive: 0xffb347, emissiveIntensity: 1.2, roughness: 0.4 });
  private myMats: THREE.Material[] = [this.lampMat];
  private car: Vehicle | null = null;
  private rival: CharacterModel | null = null;
  private running = false;
  private timeLeft = 0;
  private boutT = 0;
  private hits = 0;
  private wobble = 1;
  private steady = false;
  private lastSteady = false;
  private breathT = 0;
  private punchCd = 0;

  constructor(private game: Game) {
    (game as any).docksideBrawl = this;
    this.group.name = 'dockside-brawl';
    this.game.gfx.scene.add(this.group);
    this.build();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(false); });
  }

  busy(): boolean { return this.running; }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private part(list: THREE.BufferGeometry[], geo: THREE.BufferGeometry, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0) {
    const g = geo.toNonIndexed();
    if (rx || ry || rz) {
      const e = new THREE.Euler(rx, ry, rz);
      const m = new THREE.Matrix4().makeRotationFromEuler(e);
      g.applyMatrix4(m);
    }
    g.translate(x, y, z);
    list.push(g);
  }

  private finish(parts: THREE.BufferGeometry[], mat: THREE.Material, parent: THREE.Object3D = this.group) {
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mat);
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    parent.add(mesh);
  }

  private build() {
    const rust: THREE.BufferGeometry[] = [];
    const brass: THREE.BufferGeometry[] = [];
    // Rust brawl front: two posts and a beam north of the ring, lamp chain under it.
    this.part(rust, new THREE.CylinderGeometry(0.12, 0.14, 3.6, 8), RX - 1.9, 1.7, FRONT_Z, 0, 0, 0.16);
    this.part(rust, new THREE.CylinderGeometry(0.12, 0.14, 3.6, 8), RX + 1.9, 1.7, FRONT_Z, 0, 0, -0.16);
    this.part(rust, new THREE.BoxGeometry(4.6, 0.22, 0.28), RX, 3.42, FRONT_Z);
    this.part(rust, new THREE.BoxGeometry(0.3, 0.22, 0.3), RX - 1.9, 0.11, FRONT_Z);
    this.part(rust, new THREE.BoxGeometry(0.3, 0.22, 0.3), RX + 1.9, 0.11, FRONT_Z);
    this.part(rust, new THREE.CylinderGeometry(0.025, 0.025, 0.55, 6), RX + 1.2, 3.12, FRONT_Z);
    // Ring posts and the SE corner rail: the rail is what holds the ring's shape.
    for (let i = 0; i < 4; i++) {
      const a = (45 + i * 90) * Math.PI / 180;
      const x = RX + Math.cos(a) * RING_R, z = RZ + Math.sin(a) * RING_R;
      this.part(rust, new THREE.CylinderGeometry(0.09, 0.11, 1.1, 8), x, 0.55, z);
      this.part(rust, new THREE.BoxGeometry(0.34, 0.1, 0.34), x, 0.05, z);
    }
    const cx = RX + RING_R * 0.7071, cz = RZ + RING_R * 0.7071;
    this.part(rust, new THREE.CylinderGeometry(0.07, 0.08, 1.35, 8), cx - 0.55, 0.68, cz - 0.55);
    this.part(rust, new THREE.CylinderGeometry(0.07, 0.08, 1.35, 8), cx + 0.55, 0.68, cz + 0.55);
    this.part(rust, new THREE.BoxGeometry(1.6, 0.09, 0.09), cx, 1.32, cz, 0, Math.PI / 4, 0);
    this.part(brass, new THREE.BoxGeometry(4.7, 0.09, 0.34), RX, 3.54, FRONT_Z);
    this.part(brass, new THREE.ConeGeometry(0.3, 0.32, 12, 1, true), RX + 1.2, 2.68, FRONT_Z, Math.PI);
    this.part(brass, new THREE.CylinderGeometry(0.05, 0.05, 0.18, 8), RX + 1.2, 2.48, FRONT_Z);
    this.finish(rust, mats.std({ color: 0x7a4a2e, roughness: 0.85, metalness: 0.3 }));
    this.finish(brass, mats.std({ color: 0xc9962e, roughness: 0.35, metalness: 0.8 }));
    // The rope ring itself: its own merged mesh so it can wobble and settle.
    const teal: THREE.BufferGeometry[] = [];
    this.part(teal, new THREE.TorusGeometry(RING_R, 0.045, 6, 32), 0, 1.02, 0, Math.PI / 2, 0, 0);
    this.part(teal, new THREE.TorusGeometry(RING_R, 0.035, 6, 32), 0, 0.55, 0, Math.PI / 2, 0, 0);
    this.ringGroup.position.set(RX, 0, RZ);
    this.finish(teal, mats.std({ color: 0x1e8a84, roughness: 0.9, metalness: 0.05 }), this.ringGroup);
    this.group.add(this.ringGroup);
    // Front lamp bulb: the one unique emissive material that pulses.
    const bulb = new THREE.Mesh(new THREE.SphereGeometry(0.13, 12, 10), this.lampMat);
    bulb.position.set(RX + 1.2, 2.36, FRONT_Z);
    this.group.add(bulb);
    // Six PropKit props only: neon BRAWL, lamp, floodlight, cones, crates, stall.
    props.add(this.group, 'neon', { x: RX, y: 3.8, z: FRONT_Z, text: 'BRAWL', color: 0x2fd8ff });
    props.add(this.group, 'lamp', { x: RX - 2.2, z: RZ - 3.5, color: 0xffb347 });
    props.add(this.group, 'floodlight', { x: RX - 2.6, z: RZ - 5.2, rotY: 0.3, color: 0xffe0a0 });
    props.add(this.group, 'cones', { x: RX + 5.0, z: RZ, rotY: 0, color: 0xff7a20 });
    props.add(this.group, 'crates', { x: RX + 4.2, z: RZ - 4.2, rotY: 0.4, color: 0x1e8a84 });
    props.add(this.group, 'stall', { x: RX + 5.5, z: RZ + 3.5, rotY: -Math.PI / 2, text: 'RUSTY BOOTH', color: 0x1e8a84 });
    this.ringMark = inst.add('ring', { x: RX, y: 0.1, z: RZ, scale: RING_R, color: 0xff7a20, owner: this.group });
    // A real parked car at the kerb, east side of the x = -246 road.
    try {
      const v = this.game.spawnVehicle('sedan', new THREE.Vector3(-239.5, 0.9, -300), Math.PI / 2, 0x2a6fd8);
      v.input.handbrake = true;
      this.car = v;
    } catch { this.car = null; }
  }

  private start() {
    if (this.running || this.game.player.vehicle || this.game.dead) return;
    if (!charge(this.game, PAY.petty, 'dockside brawl entry')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars to enter the bout`);
      return;
    }
    this.running = true; this.timeLeft = DURATION; this.boutT = 0; this.hits = 0; this.punchCd = 0;
    const m = new CharacterModel(MODELS.man);
    m.applyLook(randomLook('gang', false, () => 0.31));
    m.object.position.set(RX + 1.1, 0, RZ + 0.7);
    m.object.rotation.y = Math.atan2(RX - (RX + 1.1), RZ - (RZ + 0.7));
    m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
    this.group.add(m.object);
    this.rival = m;
    this.game.bus.emit('mission', { kind: 'start', id: 'dockside-brawl', text: 'Ring Punch - punch only while the ring is steady' });
    this.game.hud.toast('RING PUNCH', `${NEED} clean punches in ${DURATION}s - wait for steady`);
  }

  private hit() {
    if (!this.running || this.punchCd > 0) return;
    this.punchCd = 0.3;
    if (this.steady) {
      this.hits++;
      this.game.hud.toast('CLEAN PUNCH', `${this.hits}/${NEED} - ring held its shape`);
      this.rival?.whenReady.then(() => { if (!this.disposed) this.rival?.play('hit', 0.05, true); }).catch(() => {});
      (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/impactSoft_heavy_001.ogg', { volume: 0.5, position: new THREE.Vector3(RX, 1.5, RZ) });
      if (this.hits >= NEED) this.stop(true);
    } else {
      this.timeLeft -= 10;
      this.game.wanted.addHeat(10);
      this.game.hud.toast('WOBBLE PUNCH', 'Ring still wobbling - minus 10s, plus 10 heat');
      this.rival?.whenReady.then(() => { if (!this.disposed) this.rival?.play('idle', 0.05); }).catch(() => {});
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5, position: new THREE.Vector3(RX, 1.5, RZ) });
      if (this.timeLeft <= 0) this.stop(false);
    }
  }

  stop(won: boolean) {
    if (!this.running) return;
    this.running = false;
    if (this.rival) { this.group.remove(this.rival.object); this.rival = null; }
    this.setHud('');
    if (won) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'dockside brawl banked' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'dockside-brawl' });
      this.game.hud.toast('BRAWL BANKED', `${PAY.job} dollars - six clean punches`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'dockside-brawl' });
      this.game.hud.toast('TIME UP', `${this.hits}/${NEED} clean punches - the ring rules`);
    }
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - RX, dz = cam.z - RZ;
    this.group.visible = dx * dx + dz * dz < NEAR * NEAR;
    if (!this.group.visible) return;
    const d = Math.min(dt, 0.05);
    if (this.punchCd > 0) this.punchCd -= d;
    // The ring is the round: wobble for half a cycle, then hold steady for half.
    const phase = (this.running ? this.boutT : this.game.time) % CYCLE;
    const wasSteady = this.steady;
    this.steady = phase >= WOBBLE_LEN;
    this.wobble += ((this.steady ? 0 : 1) - this.wobble) * Math.min(1, d * (this.steady ? 5 : 3.5));
    this.breathT += d;
    this.ringGroup.rotation.x = this.wobble * 0.07 * Math.sin(this.breathT * 7.3);
    this.ringGroup.rotation.z = this.wobble * 0.07 * Math.cos(this.breathT * 6.1);
    this.lampMat.emissiveIntensity = this.steady
      ? 1.7 + 0.8 * Math.sin(this.breathT * 6)
      : 0.7 + 0.3 * Math.sin(this.breathT * 7.3);
    if (this.steady !== this.lastSteady) {
      this.lastSteady = this.steady;
      this.ringMark?.setColor(this.steady ? 0x2fd8ff : 0xff7a20);
    }
    if (this.running && this.steady && !wasSteady) {
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.35, position: new THREE.Vector3(RX, 1.5, RZ) });
    }
    const p = this.game.player.position;
    const atRing = !this.game.player.vehicle && !this.game.dead && (p.x - RX) ** 2 + (p.z - RZ) ** 2 < 64;
    if (!this.running && atRing) {
      (this.game as any).interact?.offer({
        id: 'dockside-brawl-start', x: RX, y: 1, z: RZ, r: 6, priority: 3,
        label: `Ring Punch bout - ${PAY.petty} dollars, ${NEED} clean punches`,
        act: () => this.start(),
      });
    }
    if (this.running) {
      this.boutT += d;
      this.timeLeft -= d;
      if (this.timeLeft <= 0) { this.stop(false); return; }
      if (atRing) {
        (this.game as any).interact?.offer({
          id: 'dockside-brawl-hit', x: RX + 1.1, y: 1, z: RZ + 0.7, r: 4.5, priority: 6,
          label: this.steady ? 'Punch - ring steady, it counts' : 'Punch - ring wobbling, costs 10s and heat',
          act: () => this.hit(),
        });
      }
      const mm = Math.ceil(this.timeLeft);
      this.setHud(`${this.steady ? 'RING STEADY' : 'RING WOBBLING'} - ${this.hits}/${NEED} clean - ${mm}s`);
      if (this.rival && dx * dx + dz * dz < 120 * 120) this.rival.update(d);
    } else {
      this.setHud('');
    }
  }

  dispose() {
    this.disposed = true;
    this.running = false;
    if (this.rival) { this.group.remove(this.rival.object); this.rival = null; }
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) {
      try { this.game.removeVehicle(this.car); } catch { /* already gone */ }
    }
    this.car = null;
    this.ringMark?.remove(); this.ringMark = null;
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    for (const m of this.myMats) m.dispose();
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).docksideBrawl;
  }
}

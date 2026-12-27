import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

// Neon Strip Siren Carousel: the spin is the getaway. A carousel deck and a
// siren rail spin on the pavement east of street x=246; a tap only earns
// while the carousel is spinning. Earn on a stopped spin and you lose 10 s
// and take 25 heat. Six clean earns bank PAY.gig and clear 25 heat.
const CX = 257, CZ = 292, NEAR = 300;
const CAR_X = 256.6, CAR_Z = 283.5;
const NEED = 6, RUN_TIME = 180, CYCLE = 8.5, FAST_T = 6.5, FAST = 2.4, SLOW = 0.22, IDLE_SPEED = 0.6;

export class NeonStripSirenCarousel implements System {
  static anchor = { x: CX, z: CZ, r: 55 };
  private group = new THREE.Group();
  private spinner = new THREE.Group();
  private disposed = false;
  private live = false;
  private earns = 0;
  private dirty = 0;
  private timeLeft = 0;
  private elapsed = 0;
  private spinning = true;
  private checkAcc = 0;
  private car: Vehicle | null = null;
  private ped: CharacterModel | null = null;
  private deckMesh: THREE.Mesh | null = null;
  private lampMesh: THREE.Mesh | null = null;
  private lampMat = mats.unique({ color: 0x220014, emissive: 0xff2e88, emissiveIntensity: 0.5, roughness: 0.4 });
  private ring: InstHandle;
  private blip: Blip = { x: CX, z: CZ, color: '#ff2e88', size: 9, job: true };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';

  constructor(private game: Game) {
    (game as any).neonStripSirenCarousel = this;
    this.group.name = 'neon-strip-siren-carousel';
    this.spinner.position.set(CX, 0, CZ);
    this.group.add(this.spinner);
    this.game.gfx.scene.add(this.group);
    this.build();
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 5.2, color: 0x2ee6ff, owner: this.group, visible: false });
    this.ped = new CharacterModel(MODELS.man);
    this.ped.applyLook(randomLook('worker', false, () => 0.31));
    this.ped.object.position.set(254.6, 0, 296.5);
    this.ped.object.rotation.y = Math.atan2(CX - 254.6, CZ - 296.5);
    this.ped.whenReady.then(() => this.ped?.play('idle', 0)).catch(() => {});
    this.group.add(this.ped.object);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
  }

  private build() {
    const parts: THREE.BufferGeometry[] = [];
    const part = (geo: THREE.BufferGeometry, hex: number, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0) => {
      const g = geo.toNonIndexed();
      if (rx) g.rotateX(rx); if (ry) g.rotateY(ry); if (rz) g.rotateZ(rz);
      g.translate(x, y, z);
      const n = g.attributes.position.count;
      const col = new Float32Array(n * 3);
      const c = new THREE.Color(hex);
      for (let i = 0; i < n; i++) { col[i * 3] = c.r; col[i * 3 + 1] = c.g; col[i * 3 + 2] = c.b; }
      g.setAttribute('color', new THREE.BufferAttribute(col, 3));
      parts.push(g);
    };
    const steel = 0x3a3f4a, dark = 0x17181e, pink = 0xff2e88, cyan = 0x2ee6ff, warm = 0xffd9a0;
    // deck + siren rail: one merged mesh, all in spinner-local coords
    part(new THREE.CylinderGeometry(4.3, 4.5, 0.28, 24), dark, 0, 0.14, 0);
    part(new THREE.CylinderGeometry(4.55, 4.55, 0.12, 24), pink, 0, 0.3, 0);
    part(new THREE.CylinderGeometry(1.0, 1.25, 0.5, 16), steel, 0, 0.45, 0);
    for (let i = 0; i < 4; i++) {
      const a = (i / 4) * Math.PI * 2;
      part(new THREE.BoxGeometry(0.3, 0.12, 3.4), steel, Math.sin(a) * 1.9, 0.34, Math.cos(a) * 1.9, 0, a, 0);
    }
    // siren posts on the rim, with alternating pink / cyan domes
    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * Math.PI * 2;
      const x = Math.sin(a) * 4.3, z = Math.cos(a) * 4.3;
      part(new THREE.BoxGeometry(0.16, 2.6, 0.16), steel, x, 1.55, z);
      part(new THREE.BoxGeometry(0.55, 0.18, 0.55), i % 2 ? cyan : pink, x, 2.92, z);
      part(new THREE.BoxGeometry(0.9, 0.1, 0.9), warm, x, 2.75, z);
    }
    // centre pole + canopy ring
    part(new THREE.CylinderGeometry(0.22, 0.3, 4.4, 12), steel, 0, 2.2, 0);
    part(new THREE.CylinderGeometry(4.8, 4.8, 0.16, 24), dark, 0, 3.9, 0);
    part(new THREE.CylinderGeometry(4.85, 4.85, 0.1, 24), cyan, 0, 3.98, 0);
    part(new THREE.ConeGeometry(4.9, 1.1, 24), pink, 0, 4.5, 0);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      this.deckMesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.55, metalness: 0.45 }));
      this.deckMesh.castShadow = false; this.deckMesh.receiveShadow = true;
      this.deckMesh.matrixAutoUpdate = false; this.deckMesh.updateMatrix();
      this.spinner.add(this.deckMesh);
    }
    this.lampMesh = new THREE.Mesh(new THREE.SphereGeometry(0.4, 14, 10), this.lampMat);
    this.lampMesh.position.set(0, 5.2, 0);
    this.lampMesh.castShadow = false;
    this.spinner.add(this.lampMesh);
    // dress the pavement: 5 PropKit props, all east of the kerb (x >= 254.5)
    props.add(this.group, 'neon', { x: 257, y: 4.2, z: 287.6, text: 'SPIN', color: pink });
    props.add(this.group, 'lamp', { x: 254.8, z: 289, color: warm });
    props.add(this.group, 'floodlight', { x: 259.6, z: 295, rotY: -Math.PI / 2, color: cyan });
    props.add(this.group, 'cones', { x: 254.8, z: 295, rotY: 0.4, color: pink });
    props.add(this.group, 'barrier', { x: 259.6, z: 289, rotY: Math.PI / 2, color: cyan });
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private audio(file: string, volume = 0.5) {
    (this.game as any).audio?.play(file, { volume, position: new THREE.Vector3(CX, 1, CZ) });
  }

  private spinSpeed(elapsed: number): number {
    if (!this.live) return IDLE_SPEED;
    return elapsed % CYCLE < FAST_T ? FAST : SLOW;
  }

  private placeCar(v: Vehicle) {
    try {
      v.body.setTranslation({ x: CAR_X, y: 0.9, z: CAR_Z }, true);
      v.body.setRotation({ x: 0, y: Math.sin(0), z: 0, w: Math.cos(0) }, true);
      v.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
      v.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
      v.input.handbrake = true; v.input.throttle = 0; v.input.steer = 0;
      v.headlightsOn = true;
    } catch { /* body gone */ }
  }

  start() {
    if (this.live || this.disposed) return;
    const kind = 'sports' in VEHICLE_SPECS ? 'sports' : 'sedan';
    try {
      this.car = this.game.spawnVehicle(kind, new THREE.Vector3(CAR_X, 0.9, CAR_Z), 0, 0xff2e88);
    } catch { this.car = null; }
    if (!this.car) return;
    this.placeCar(this.car);
    this.live = true; this.earns = 0; this.dirty = 0;
    this.timeLeft = RUN_TIME; this.elapsed = 0; this.spinning = true; this.checkAcc = 0;
    this.ring.setVisible(true);
    this.game.bus.emit('mission', { kind: 'start', id: 'neon-strip-siren-carousel', text: 'Ride the spin - earn while it turns' });
    this.game.hud.toast('SIREN CAROUSEL', `Earn on the spin - ${NEED} earns, ${PAY.gig} dollars`);
    this.audio('/assets/audio/kenney-interface-sounds/drop_002.ogg', 0.5);
  }

  stop() {
    if (!this.live && !this.car) return;
    this.live = false;
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) {
      try { this.game.removeVehicle(this.car); } catch { /* already gone */ }
    }
    this.car = null;
    this.ring.setVisible(false);
    this.setHud('');
  }

  busy() { return this.live; }

  private earn() {
    if (!this.live || this.disposed) return;
    if (this.spinning) {
      this.earns++;
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'siren carousel spin earn' });
      this.game.hud.toast('ON THE SPIN', `${this.earns}/${NEED} - +${PAY.petty} dollars`);
      this.audio('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', 0.6);
      if (this.earns >= NEED) {
        this.game.bus.emit('cash', { amount: PAY.gig, reason: 'siren carousel getaway' });
        try { this.game.wanted.addHeat(-25); } catch { /* heat optional */ }
        this.game.bus.emit('mission', { kind: 'pass', id: 'neon-strip-siren-carousel' });
        this.game.hud.toast('GETAWAY BANKED', `+${PAY.gig} dollars - 25 heat cleared`);
        this.audio('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', 0.7);
        this.stop();
      }
    } else {
      this.dirty++;
      this.timeLeft = Math.max(0, this.timeLeft - 10);
      try { this.game.wanted.addHeat(25); } catch { /* heat optional */ }
      this.audio('/assets/audio/kenney-interface-sounds/error_004.ogg', 0.6);
      this.game.hud.toast('SPIN STOPPED', `-10 seconds, +25 heat - wait for the spin (${this.earns}/${NEED})`);
      if (this.timeLeft <= 0) {
        this.game.bus.emit('mission', { kind: 'fail', id: 'neon-strip-siren-carousel' });
        this.game.hud.toast('CAROUSEL OVER', `${this.earns}/${NEED} spin earns`);
        this.stop();
      }
    }
  }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    if (dx * dx + dz * dz > NEAR * NEAR) { this.group.visible = false; return; }
    this.group.visible = true;
    const d = Math.min(dt, 0.05);
    this.spinner.rotation.y += this.spinSpeed(this.elapsed) * d;
    this.lampMat.emissiveIntensity = this.live ? 1.6 + Math.sin(this.game.time * 12) * 0.9 : 0.5;
    if (dx * dx + dz * dz < 120 * 120 && this.ped) this.ped.update(d);
    if (this.live) this.game.frameBlips.push(this.blip);
    if (!this.live) {
      const p = this.game.player.position;
      if (!this.game.dead && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 64) {
        (this.game as any).interact?.offer({
          id: 'siren-carousel-start', x: CX, y: 1, z: CZ, r: 8, priority: 3,
          label: `Ride the siren carousel - ${NEED} spin earns, ${PAY.gig} dollars`,
          act: () => this.start(),
        });
      }
      return;
    }
    this.elapsed += d;
    this.timeLeft -= d;
    // 10 Hz spin check only while live: it drives the HUD and the earn offer
    this.checkAcc += d;
    if (this.checkAcc >= 0.1) {
      this.checkAcc = 0;
      this.spinning = this.spinSpeed(this.elapsed) > 0.6;
      this.ring.setColor(this.spinning ? 0x2ee6ff : 0xff2e88);
      if (this.timeLeft <= 0) {
        this.game.bus.emit('mission', { kind: 'fail', id: 'neon-strip-siren-carousel' });
        this.game.hud.toast('CAROUSEL OVER', `${this.earns}/${NEED} spin earns`);
        this.stop();
        return;
      }
      this.setHud(this.spinning
        ? `SPIN ${this.earns}/${NEED} - tap to earn - ${Math.ceil(this.timeLeft)}s`
        : `SLOW ${this.earns}/${NEED} - wait for the spin - ${Math.ceil(this.timeLeft)}s`);
    }
    const p = this.game.player.position;
    if (!this.game.dead && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 576) {
      (this.game as any).interact?.offer({
        id: 'siren-carousel-earn', x: CX, y: 1, z: CZ, r: 24, priority: 4,
        label: this.spinning ? `Earn on the spin - ${this.earns}/${NEED}, +${PAY.petty} dollars` : `Earn - stopped: -10s, +25 heat`,
        act: () => this.earn(),
      });
    }
  }

  debug() {
    return {
      active: this.live,
      visible: this.group.visible,
      earns: this.earns,
      dirty: this.dirty,
      spinning: this.spinning,
      spinSpeed: Number(this.spinSpeed(this.elapsed).toFixed(2)),
      timeLeft: Math.max(0, Math.ceil(this.timeLeft)),
    };
  }

  dispose() {
    this.disposed = true;
    this.stop();
    if (this.ped) this.group.remove(this.ped.object);
    this.ped = null;
    this.ring.remove();
    this.hud?.remove();
    this.game.gfx.scene.remove(this.group);
    if (this.deckMesh) this.deckMesh.geometry.dispose();
    if (this.lampMesh) this.lampMesh.geometry.dispose();
    this.lampMat.dispose();
    delete (this.game as any).neonStripSirenCarousel;
  }
}

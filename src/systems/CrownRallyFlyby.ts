/**
 * S3912 Crown Heights underpass: a stone rally front spans street z = 0
 * and its banner only unrolls while a rally car is under the arch.
 * Cue a 180 s flyby for PAY.petty; tap to unroll under the arch for
 * PAY.petty each, a flat pull costs 10 s, 6 clean unrolls bank PAY.gig,
 * and a stalled car raises heat. At rest only the RALLY neon and a ring.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { mats } from '../render/Mats';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = 208, CZ = -12;            // pavement north of street z = 0
const NEAR = 300, PED_NEAR = 120;
const NEED = 6, DURATION = 180;
const LANE_Z = -3.4, CAR_X0 = 132, CAR_X1 = 292, UNDER_HALF = 5;

export class CrownRallyFlyby implements System {
  static anchor = { x: CX, z: CZ, r: 40 };

  private group = new THREE.Group();
  private ring!: InstHandle;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 9 };
  private active = false;
  private disposed = false;
  private elapsed = 0;
  private duration = DURATION;
  private pulls = 0;
  private under = false;
  private shownUnroll = -1;
  private stallT = 0;
  private stallHeat = false;
  private ped: CharacterModel | null = null;
  private car: import('../entities/Vehicle').Vehicle | null = null;
  private cloth: THREE.Mesh | null = null;
  private clothMat: THREE.MeshBasicMaterial | null = null;
  private lampMat: THREE.MeshStandardMaterial | null = null;
  private dress: THREE.Group[] = [];
  private myGeos: THREE.BufferGeometry[] = [];
  private onDeath = () => { if (!this.disposed && this.active) this.end(false, false); };

  constructor(private game: Game) {
    (game as any).crownRallyFlyby = this;
    this.group.name = 'crown-rally-flyby';
    this.game.gfx.scene.add(this.group);

    // Hero: one merged mesh - stone piers north/south of the street,
    // gold-trimmed beam, roll and feet. The car passes under it.
    const parts: THREE.BufferGeometry[] = [];
    const part = (hex: number, w: number, h: number, d: number, x: number, y: number, z: number) => {
      const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
      const n = g.attributes.position.count;
      const col = new Float32Array(n * 3);
      const c = new THREE.Color(hex);
      for (let i = 0; i < n; i++) { col[i * 3] = c.r; col[i * 3 + 1] = c.g; col[i * 3 + 2] = c.b; }
      g.setAttribute('color', new THREE.BufferAttribute(col, 3));
      g.translate(x, y, z);
      parts.push(g);
    };
    part(0x8a857c, 1.4, 5.0, 1.4, 0, 2.5, -10.5);          // north pier
    part(0x8a857c, 1.4, 5.0, 1.4, 0, 2.5, 10.5);           // south pier
    part(0x6f6a61, 1.8, 0.6, 1.8, 0, 0.3, -10.5);          // plinths
    part(0x6f6a61, 1.8, 0.6, 1.8, 0, 0.3, 10.5);
    part(0x3f7a4a, 1.7, 0.35, 1.7, 0, 4.85, -10.5);         // green caps
    part(0x3f7a4a, 1.7, 0.35, 1.7, 0, 4.85, 10.5);
    part(0x8a857c, 1.0, 0.9, 22.4, 0, 5.25, 0);            // beam over street
    part(0xffd23f, 1.15, 0.18, 22.4, 0, 5.78, 0);          // gold trim
    part(0x3f7a4a, 1.15, 0.18, 22.4, 0, 4.72, 0);          // green trim
    const rollGeo = new THREE.CylinderGeometry(0.28, 0.28, 20.8, 12).toNonIndexed();
    rollGeo.rotateX(Math.PI / 2);
    rollGeo.translate(0, 4.55, 0);
    {
      const n = rollGeo.attributes.position.count;
      const col = new Float32Array(n * 3);
      const c = new THREE.Color(0xf2ead8);
      for (let i = 0; i < n; i++) { col[i * 3] = c.r; col[i * 3 + 1] = c.g; col[i * 3 + 2] = c.b; }
      rollGeo.setAttribute('color', new THREE.BufferAttribute(col, 3));
    }
    parts.push(rollGeo);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      this.myGeos.push(geo);
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.7, metalness: 0.2 }));
      mesh.castShadow = true; mesh.receiveShadow = true;
      mesh.position.set(CX, 0, 0);
      this.group.add(mesh);
    }

    // Arch lamp: one unique emissive material, breathes while live.
    const lampGeo = new THREE.BoxGeometry(0.9, 0.3, 0.5);
    this.myGeos.push(lampGeo);
    this.lampMat = mats.unique({ color: 0x332200, emissive: 0xffd23f, emissiveIntensity: 1.2 });
    const lamp = new THREE.Mesh(lampGeo, this.lampMat);
    lamp.position.set(CX, 4.62, -10.5);
    this.group.add(lamp);

    // Banner cloth: anchored at the roll, scaled down as unrolls feed out.
    const clothGeo = new THREE.PlaneGeometry(20.8, 1);
    clothGeo.rotateY(Math.PI / 2);
    clothGeo.translate(0, -0.5, 0);
    this.myGeos.push(clothGeo);
    this.clothMat = mats.uniqueBasic({ color: 0x2f9e5b, side: THREE.DoubleSide });
    this.cloth = new THREE.Mesh(clothGeo, this.clothMat);
    this.cloth.position.set(CX, 4.5, 0);
    this.cloth.castShadow = false;
    this.cloth.visible = false;
    this.group.add(this.cloth);
    this.setUnroll(0);

    // 6 PropKit props, all on the north pavement (z <= -10.8). At rest
    // only the RALLY neon shows; the rest join while a flyby is live.
    props.add(this.group, 'neon', { x: 201, y: 4.2, z: -10.8, text: 'RALLY', color: 0xffd23f });
    this.dress.push(props.add(this.group, 'sign', { x: 214.5, z: -10.8, rotY: 0, text: 'CROWN\nHEIGHTS', color: 0x2f9e5b }));
    this.dress.push(props.add(this.group, 'lamp', { x: 216.5, z: -11.5, color: 0xffd23f }));
    this.dress.push(props.add(this.group, 'floodlight', { x: 200, z: -14.5, rotY: Math.PI / 2, color: 0xffd23f }));
    this.dress.push(props.add(this.group, 'cones', { x: 212, z: -11.5, color: 0xff6a1a }));
    this.dress.push(props.add(this.group, 'barrier', { x: 203, z: -11.5, rotY: Math.PI / 2, color: 0xffd23f }));
    for (const d of this.dress) d.visible = false;
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 2.8, color: 0xffd23f, owner: this.group });

    try {
      const m = new CharacterModel(MODELS.man);
      m.applyLook(randomLook('worker', false, () => 0.43));
      m.object.position.set(CX + 2.6, 0, -13.2);
      m.object.rotation.y = Math.PI;
      m.object.visible = false;
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.group.add(m.object);
      this.ped = m;
    } catch { /* dressing only */ }

    if (this.game.hud?.region) {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      this.game.hud.region('bc').appendChild(this.hud);
    }
    this.game.bus.on('playerDied', this.onDeath);
  }

  busy(): boolean { return this.active; }

  debug() {
    return { active: this.active, visible: this.group.visible, pulls: this.pulls, need: NEED, under: this.under, left: this.active ? Math.ceil(this.duration - this.elapsed) : 0 };
  }

  start() {
    if (this.disposed || this.active) return;
    if (!charge(this.game, PAY.petty, 'rally flyby cue')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars to cue the flyby`);
      return;
    }
    this.active = true;
    this.pulls = 0;
    this.elapsed = 0;
    this.duration = DURATION;
    this.under = false;
    this.stallT = 0; this.stallHeat = false;
    this.setUnroll(0);
    if (this.cloth) this.cloth.visible = true;
    for (const d of this.dress) d.visible = true;
    if (this.ped?.object) this.ped.object.visible = true;
    this.spawnCar();
    this.game.hud.toast('RALLY FLYBY', `Unroll only while the car is under the arch - ${this.duration}s`);
    this.sound('/assets/audio/kenney-impact-sounds/impactBell_heavy_002.ogg', 0.5);
    this.game.bus.emit('mission', { kind: 'start', id: 'crown-rally-flyby', text: 'Unroll the banner under the arch' });
  }

  stop() { if (this.active) this.end(false, false); }

  private spawnCar() {
    this.dropCar(true);
    try {
      const v = this.game.spawnVehicle('sports', new THREE.Vector3(CAR_X0, 0.9, LANE_Z), Math.PI / 2, 0xff6a1a);
      v.driver = 'ai';
      v.input.handbrake = false; v.input.throttle = 0.85; v.input.steer = 0;
      this.car = v;
    } catch { this.car = null; }
  }

  private dropCar(keepDriven: boolean) {
    const c = this.car;
    this.car = null;
    if (!c || c.destroyed) return;
    if (this.game.player.vehicle === c) {
      if (keepDriven) { c.input.throttle = 0; c.input.steer = 0; c.input.handbrake = true; }
      return; // never yank the car out from under the player
    }
    try { c.input.throttle = 0; c.input.steer = 0; c.input.handbrake = true; this.game.removeVehicle(c); } catch { /* gone */ }
  }

  private end(ok: boolean, announce = true) {
    this.active = false;
    this.under = false;
    this.stallT = 0;
    this.setUnroll(0);
    if (this.cloth) this.cloth.visible = false;
    for (const d of this.dress) d.visible = false;
    if (this.ped?.object) this.ped.object.visible = false;
    this.dropCar(true);
    this.setHud('');
    if (!announce) return;
    if (ok) {
      this.game.bus.emit('mission', { kind: 'pass', id: 'crown-rally-flyby' });
      this.game.hud.toast('FLYBY BANKED', `+${PAY.gig} dollars`);
      this.sound('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', 0.5);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'crown-rally-flyby' });
      this.game.hud.toast('FLYBY OVER', 'The car is gone - the banner stays rolled');
    }
  }

  /** Tap to unroll: only counts while the car is under the arch. */
  private pull() {
    if (this.disposed || !this.active) return;
    if (this.under) {
      this.pulls++;
      this.setUnroll(this.pulls);
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'banner unroll' });
      this.game.hud.toast(`UNROLL ${this.pulls}/${NEED}`, `+${PAY.petty} dollars - banner feeding`);
      this.sound('/assets/audio/kenney-digital-audio/drop_002.ogg', 0.5);
      if (this.pulls >= NEED) {
        this.game.bus.emit('cash', { amount: PAY.gig, reason: 'clean flyby' });
        this.end(true);
      }
    } else {
      this.elapsed += 10; // flat unroll: wasted time, no feed
      this.game.hud.toast('FLAT UNROLL!', 'Car not under the arch -10 seconds');
      this.sound('/assets/audio/kenney-interface-sounds/error_004.ogg', 0.5);
    }
  }

  private setUnroll(pulls: number) {
    if (!this.cloth || pulls === this.shownUnroll) return;
    this.shownUnroll = pulls;
    const f = 0.12 + pulls * 0.145; // 6 pulls -> ~1.0, full cloth
    this.cloth.scale.set(1, Math.min(1, f), 1);
  }

  private sound(url: string, volume: number) {
    try { (this.game as any).audio?.play(url, { volume, position: new THREE.Vector3(CX, 1.5, CZ) }); } catch { /* audio optional */ }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    if (dx * dx + dz * dz > NEAR * NEAR) { this.group.visible = false; this.setHud(''); return; }
    this.group.visible = true;
    if (this.ped && this.active && dx * dx + dz * dz < PED_NEAR * PED_NEAR) this.ped.update(dt);

    const p = this.game.player.position;
    const nearPlayer = !this.game.player.vehicle && !this.game.dead && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 36;
    if (!this.active) {
      if (nearPlayer) (this.game as any).interact?.offer({
        id: 'crown-rally-flyby-cue', x: CX, y: 1, z: CZ, r: 4.2, priority: 6,
        label: `Cue rally flyby - ${PAY.petty} dollars`,
        act: () => this.start(),
      });
      this.setHud(nearPlayer ? 'Cue the flyby - unroll only under the arch' : '');
      return;
    }

    this.elapsed += dt;
    if (this.elapsed >= this.duration) { this.end(false); return; }
    if (this.lampMat) this.lampMat.emissiveIntensity = 1.2 + Math.sin(this.elapsed * 3.2) * 0.6;

    const car = this.car;
    if (car && !car.destroyed) {
      if (this.game.player.vehicle === car) { this.end(false); return; }
      car.input.handbrake = false; car.input.steer = 0;
      car.input.throttle = car.speed < 24 ? 0.85 : 0.4;
      this.under = Math.abs(car.position.x - CX) < UNDER_HALF;
      if (car.speed < 1) {
        this.stallT += dt;
        if (this.stallT > 3 && !this.stallHeat) {
          this.stallHeat = true;
          try { this.game.wanted.addHeat(40); } catch { /* wanted optional */ }
          this.game.hud.toast('STALLED UNDER THE ARCH', 'Heat rising - the rally is holding up traffic');
        }
      } else {
        if (car.speed > 2) this.stallHeat = false;
        this.stallT = 0;
      }
      if (car.position.x > CAR_X1) this.spawnCar();
    } else {
      this.under = false;
      this.stallT = 0;
      this.spawnCar();
    }

    this.game.frameBlips.push(this.blip);
    this.setHud(this.under
      ? `UNROLL ${this.pulls}/${NEED} - car under the arch - ${Math.ceil(this.duration - this.elapsed)}s`
      : `UNROLL ${this.pulls}/${NEED} - wait for the car - ${Math.ceil(this.duration - this.elapsed)}s`);
    if (nearPlayer) (this.game as any).interact?.offer({
      id: 'crown-rally-flyby', x: CX, y: 1, z: CZ, r: 4.2, priority: 6,
      label: this.under
        ? `Unroll banner - ${this.pulls}/${NEED}, +${PAY.petty} dollars`
        : `Unroll banner - ${this.pulls}/${NEED} (car not under arch)`,
      act: () => this.pull(),
    });
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.dropCar(true);
    this.ring?.remove();
    this.hud?.remove();
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    this.myGeos.length = 0;
    this.clothMat?.dispose();
    this.lampMat?.dispose();
    delete (this.game as any).crownRallyFlyby;
  }
}

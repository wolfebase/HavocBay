/**
 * S4262 - The Crown North Choir Chase: the slide is the song.
 * A choir car only sings while it is still sliding through the square, so you
 * chase the slide and never the score. Tap to harmonise only while the car is
 * sliding; a straight-line song costs 10 s. Six clean harmonies bank PAY.gig
 * and clear 25 heat. Singers stay on the pavement at (12.5, -480), north of
 * street z = -492; the car uses the street only while a chase is live.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';

const CX = 12.5, CZ = -480;
const NEAR = 300;
const NEED = 6;
const CHASE_T = 180;
const HARM_R = 6;
const _p = new THREE.Vector3();
const _v = new THREE.Vector3();

// Closed loop on the street grid: avenues x = 0 / 45, streets z = -492 / -410.
const ROUTE: readonly (readonly [number, number])[] = [
  [45, -492], [0, -492], [0, -410], [45, -410],
];

export class CrownNorthChoirChase implements System {
  static anchor = { x: CX, z: CZ, r: 55 };

  private group = new THREE.Group();
  private car: Vehicle | null = null;
  private peds: CharacterModel[] = [];
  private ring: ReturnType<typeof inst.add>;
  private lampMat = mats.unique({ color: 0x2a2a22, emissive: 0xffd23f, emissiveIntensity: 0.4 });
  private frontGeo: THREE.BufferGeometry | null = null;
  private blip: Blip = { x: CX, z: CZ, color: '#3cdc5a', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private live = false;
  private tLeft = 0;
  private tickAcc = 0;
  private harmCd = 0;
  private harmonies = 0;
  private sliding = false;
  private wp = 0;

  constructor(private game: Game) {
    (game as any).crownNorthChoirChase = this;
    this.group.name = 'crown-north-choir-chase';
    game.gfx.scene.add(this.group);

    props.add(this.group, 'neon', { x: CX, y: 4.2, z: CZ - 3, text: 'CHOIR', color: 0x3cdc5a });
    props.add(this.group, 'lamp', { x: 12, z: CZ + 1, rotY: -Math.PI / 2 });
    props.add(this.group, 'floodlight', { x: CX + 9, z: CZ - 1, rotY: -Math.PI / 2 });
    props.add(this.group, 'cones', { x: CX + 6, z: CZ + 3, rotY: Math.PI / 2, color: 0xffd23f });

    this.buildFrontAndRail();
    this.buildChoirLamp();
    this.ring = inst.add('ring', { x: CX, y: 0.05, z: CZ, scale: 2.2, color: 0xffd23f, owner: this.group });
    this.spawnChoir();

    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
  }

  busy(): boolean { return this.live; }
  start() { if (!this.live && !this.disposed) this.startChase(); }
  stop() { if (this.live) this.endChase(false); }
  cancel() { this.stop(); }
  abort() { this.stop(); }

  private part(geo: THREE.BufferGeometry, hex: number, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0): THREE.BufferGeometry {
    const g = geo.toNonIndexed();
    g.rotateX(rx); g.rotateY(ry); g.rotateZ(rz); g.translate(x, y, z);
    const n = g.attributes.position.count;
    const col = new Float32Array(n * 3);
    const c = new THREE.Color(hex);
    for (let i = 0; i < n; i++) { col[i * 3] = c.r; col[i * 3 + 1] = c.g; col[i * 3 + 2] = c.b; }
    g.setAttribute('color', new THREE.BufferAttribute(col, 3));
    return g;
  }

  // One merged mesh: Crown Heights stone choir front (steps + arch posts) and
  // the slide rail the car is said to sing along, green and gold.
  private buildFrontAndRail() {
    const parts: THREE.BufferGeometry[] = [];
    // Choir front: low stone steps facing the street.
    parts.push(this.part(new THREE.BoxGeometry(10, 0.25, 1.2), 0x9a8f7a, CX, 0.13, CZ - 2.4));
    parts.push(this.part(new THREE.BoxGeometry(8.4, 0.25, 0.9), 0xa89c86, CX, 0.38, CZ - 2.4));
    parts.push(this.part(new THREE.BoxGeometry(6.8, 0.25, 0.6), 0x8a7f6c, CX, 0.63, CZ - 2.4));
    for (let i = 0; i < 5; i++) {
      const x = CX - 4 + i * 2;
      parts.push(this.part(new THREE.BoxGeometry(0.3, 2.6, 0.3), 0x6e6252, x, 1.3, CZ - 3.1));
    }
    parts.push(this.part(new THREE.BoxGeometry(8.6, 0.3, 0.4), 0x1f8a4a, CX, 2.75, CZ - 3.1));
    parts.push(this.part(new THREE.BoxGeometry(8.9, 0.12, 0.46), 0xffd23f, CX, 2.95, CZ - 3.1));
    // Slide rail: green kerb rail with gold end caps, along the pavement.
    parts.push(this.part(new THREE.BoxGeometry(6, 0.18, 0.5), 0x9a8f7a, CX, 0.55, CZ + 1.2));
    for (let i = 0; i < 4; i++) parts.push(this.part(new THREE.BoxGeometry(0.16, 0.55, 0.16), 0x6e6252, CX - 2.2 + i * 1.47, 0.28, CZ + 1.2));
    parts.push(this.part(new THREE.BoxGeometry(6.2, 0.1, 0.14), 0xffd23f, CX, 0.68, CZ + 0.94));
    parts.push(this.part(new THREE.BoxGeometry(0.22, 0.3, 0.6), 0xffd23f, CX - 3.1, 0.72, CZ + 1.2));
    parts.push(this.part(new THREE.BoxGeometry(0.22, 0.3, 0.6), 0xffd23f, CX + 3.1, 0.72, CZ + 1.2));
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.frontGeo = geo;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.7, metalness: 0.15 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
  }

  // One unique emissive choir lamp on a short pole, pavement-side.
  private buildChoirLamp() {
    const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.09, 0.12, 2.6, 8), mats.std({ color: 0x3a3a3a, roughness: 0.6, metalness: 0.6 }));
    pole.position.set(CX - 3, 1.3, CZ - 1);
    const head = new THREE.Mesh(new THREE.BoxGeometry(0.7, 0.28, 0.3), this.lampMat);
    head.position.set(CX - 3, 2.72, CZ - 1);
    this.group.add(pole, head);
  }

  private spawnChoir() {
    const spots: [number, number][] = [[CX - 3, CZ - 1.2], [CX - 1, CZ - 0.6], [CX + 1, CZ - 0.6], [CX + 3, CZ - 1.2]];
    for (let i = 0; i < 4; i++) {
      try {
        const m = new CharacterModel(MODELS[i % 2 ? 'woman' : 'man']);
        m.applyLook(randomLook('worker', i % 2 === 1, () => 0.31 + i * 0.13));
        m.object.position.set(spots[i][0], 0, spots[i][1]);
        m.object.rotation.y = Math.PI; // face the street, sing outward
        m.whenReady.then(() => { if (!this.disposed) m.play('idle', 0); }).catch(() => {});
        this.group.add(m.object);
        this.peds.push(m);
      } catch { /* choir sings on without this voice */ }
    }
  }

  private clearCar() {
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) {
      try { this.car.input.throttle = 0; this.car.input.steer = 0; this.car.input.handbrake = true; this.game.removeVehicle(this.car); } catch { /* gone */ }
    }
    this.car = null;
  }

  private startChase() {
    if (!charge(this.game, PAY.petty, 'choir chase')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars to join the choir`);
      return;
    }
    this.clearCar();
    const kind = 'sports' in VEHICLE_SPECS ? 'sports' : 'sedan';
    try {
      this.car = this.game.spawnVehicle(kind, new THREE.Vector3(45, 0.9, -492), -Math.PI / 2, 0x1f8a4a);
      this.car.input.handbrake = false;
    } catch { this.car = null; }
    this.live = true;
    this.tLeft = CHASE_T;
    this.harmonies = 0; this.harmCd = 0; this.tickAcc = 0; this.wp = 1; this.sliding = false;
    this.game.hud.toast('CHOIR CHASE!', 'Harmonise only while the car is sliding');
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.4, position: _p.set(CX, 1, CZ) }); } catch { /* no audio */ }
  }

  private endChase(banked: boolean) {
    const was = this.live;
    this.live = false;
    this.sliding = false;
    this.clearCar();
    if (was && !this.disposed) {
      this.game.hud.toast(banked ? 'CHOIR BANKED!' : 'CHOIR OVER', banked ? `${NEED} clean harmonies` : `${this.harmonies}/${NEED} harmonies`);
    }
    this.setHud('');
  }

  // 10 Hz while live: the car sings only when it is sliding fast.
  private tickSlide() {
    const c = this.car;
    this.sliding = !!c && !c.destroyed && c.slip > 0.5 && c.speedKmh > 25;
    this.ring.setColor(this.sliding ? 0x3cdc5a : 0xffd23f);
    for (const m of this.peds) {
      try { m.play(this.sliding ? 'dance' : 'idle', 0.1); } catch { /* clip missing */ }
    }
  }

  // Pure pursuit around the loop; handbrake + full lock at corners = slide.
  private drive(d: number) {
    const c = this.car;
    if (!c || c.destroyed || this.game.player.vehicle === c) return;
    const target = ROUTE[this.wp];
    const px = c.position.x, pz = c.position.z;
    const dx = target[0] - px, dz = target[1] - pz;
    if (dx * dx + dz * dz < 64) { this.wp = (this.wp + 1) % ROUTE.length; return; }
    const f = c.forward(_v);
    const ang = Math.atan2(f.z * dx - f.x * dz, f.x * dx + f.z * dz);
    const turning = Math.abs(ang) > 0.45;
    c.input.steer = THREE.MathUtils.clamp(-ang * 2.4, -1, 1);
    c.input.handbrake = turning;
    c.input.throttle = turning ? 0.55 : 0.85;
    void d;
  }

  private harmonise() {
    if (!this.live || this.harmCd > 0) return;
    this.harmCd = 2;
    if (this.sliding) {
      this.harmonies++;
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'choir harmony on the slide' });
      this.game.hud.toast('IN HARMONY!', `+${PAY.petty} dollars - ${this.harmonies}/${NEED} clean`);
      try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/drop_002.ogg', { volume: 0.5, position: _p.set(CX, 1, CZ) }); } catch { /* no audio */ }
      if (this.harmonies >= NEED) {
        this.game.bus.emit('cash', { amount: PAY.gig, reason: 'choir chase banked' });
        const w = this.game.wanted;
        if (w && w.heat > 0) w.heat = Math.max(0, w.heat - 25); // clean chase: heat cools, no crime call
        this.game.hud.toast('CHOIR BANKED!', `+${PAY.gig} dollars, 25 heat cleared`);
        this.endChase(true);
      }
      return;
    }
    this.tLeft = Math.max(0, this.tLeft - 10);
    this.game.hud.toast('STRAIGHT-LINE SONG!', 'The choir only sings on the slide - 10 s off');
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5, position: _p.set(CX, 1, CZ) }); } catch { /* no audio */ }
    if (this.tLeft <= 0) this.endChase(false);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    if (this.disposed) return;
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const camD2 = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2;
    this.group.visible = camD2 <= NEAR * NEAR;
    if (camD2 > NEAR * NEAR) return;
    if (camD2 < 120 * 120) for (const m of this.peds) m.update(d);

    this.lampMat.emissiveIntensity = this.sliding ? 1.6 + Math.sin(this.game.time * 9) * 0.5 : this.live ? 0.9 : 0.35;
    this.lampMat.emissive.setHex(this.sliding ? 0x22ff66 : 0xffd23f);

    const you = this.game.player.position;
    const nearChoir = (you.x - CX) ** 2 + (you.z - CZ) ** 2 < HARM_R * HARM_R;

    if (!this.live) {
      if (!this.game.player.vehicle && !this.game.dead && nearChoir) {
        (this.game as any).interact?.offer({
          id: 'crown-north-choir-chase', x: CX, y: 1, z: CZ, r: HARM_R, priority: 3,
          label: `Join the choir chase - ${PAY.petty} dollars`,
          act: () => this.startChase(),
        });
      }
      this.setHud(nearChoir ? 'Join the choir chase - harmonise on the slide' : '');
      return;
    }

    this.game.frameBlips.push(this.blip);
    this.tLeft -= d;
    this.harmCd = Math.max(0, this.harmCd - d);
    if (this.tLeft <= 0) { this.endChase(false); return; }

    this.drive(d);
    this.tickAcc += d;
    if (this.tickAcc >= 0.1) { this.tickAcc = 0; this.tickSlide(); }

    if (!this.game.player.vehicle && !this.game.dead && this.harmCd <= 0 && nearChoir) {
      (this.game as any).interact?.offer({
        id: 'crown-north-choir-harmonise', x: CX, y: 1, z: CZ, r: HARM_R, priority: 8,
        label: this.sliding ? `Harmonise - SLIDING! +${PAY.petty} dollars` : 'Harmonise - wait for the slide (-10 s)',
        act: () => this.harmonise(),
      });
    }
    this.setHud(this.sliding
      ? `SLIDING - harmonise now! ${this.harmonies}/${NEED} - ${Math.ceil(this.tLeft)} s`
      : `CHOIR ${this.harmonies}/${NEED} - ${Math.ceil(this.tLeft)} s - wait for the slide`);
  }

  debug() {
    return {
      active: this.live, visible: this.group.visible,
      sliding: this.sliding, harmonies: this.harmonies,
      timeLeft: Math.max(0, Math.ceil(this.tLeft)), hasCar: !!this.car,
      peds: this.peds.length,
    };
  }

  dispose() {
    this.disposed = true;
    this.live = false;
    this.clearCar();
    for (const m of this.peds) this.group.remove(m.object);
    this.peds.length = 0;
    this.ring.remove();
    this.frontGeo?.dispose();
    this.lampMat.dispose();
    this.hud?.remove();
    this.game.gfx.scene.remove(this.group);
    delete (this.game as any).crownNorthChoirChase;
  }
}

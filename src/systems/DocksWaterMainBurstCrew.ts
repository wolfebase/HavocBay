import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { PAY } from './Bank';

// The fun is: the wheel is the valve - a jet only pays while the crew holds the valve wheel,
// so you fire on the hold, not on a timer. 1 burst front with a valve wheel (one merged mesh),
// 1 jet lamp, 2 crew peds, 1 parked real car. Pavement south of street z = 328, ground y 0.
const CX = -364, CZ = 316;
const NEAR = 300;
const NEED = 6;

function tint(geo: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex);
  const n = geo.attributes.position.count;
  const arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  geo.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return geo;
}

export class DocksWaterMainBurstCrew implements System {
  static anchor = { x: CX, z: CZ, r: 40 };
  private group = new THREE.Group();
  private ring!: InstHandle;
  private jet!: THREE.Mesh;
  private jetMat = mats.unique({ color: 0x9fdcff, emissive: 0x35c8ff, emissiveIntensity: 0.3, roughness: 0.3, metalness: 0.2, transparent: true, opacity: 0.85 });
  private frontGeo: THREE.BufferGeometry | null = null;
  private peds: CharacterModel[] = [];
  private car: { destroyed: boolean } | null = null;
  private flood: THREE.Object3D | null = null;
  private cones: THREE.Object3D | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#35c8ff', size: 9, job: true };
  private disposed = false;
  private active = false;
  private remain = 0;
  private clean = 0;
  private held = false;
  private heldLeft = 0;
  private fireCd = 0;
  private nextAuto = 0;
  private checkAcc = 0;
  private shownHeld: boolean | null = null;

  constructor(private game: Game) {
    (game as any).docksWaterMainBurstCrew = this;
    this.group.name = 'docks-water-main-burst-crew';
    this.game.gfx.scene.add(this.group);
    this.nextAuto = this.game.time + 20; // first burst soon, then every 6 real minutes in hours

    props.add(this.group, 'neon', { x: CX, y: 4.2, z: CZ - 5.8, text: 'BURST', color: 0x35c8ff });
    props.add(this.group, 'lamp', { x: CX - 5, z: CZ - 5 });
    this.flood = props.add(this.group, 'floodlight', { x: CX + 5, z: CZ - 5 });
    this.cones = props.add(this.group, 'cones', { x: CX + 4, z: CZ + 4, rotY: Math.PI / 2, color: 0xff7a1a });
    this.flood.visible = false;
    this.cones.visible = false;

    this.buildFront();
    this.ring = inst.add('ring', { x: CX, y: 0.05, z: CZ, scale: 2.5, color: 0x35c8ff, owner: this.group });

    this.jet = new THREE.Mesh(new THREE.CylinderGeometry(0.14, 0.42, 6, 10, 1, true), this.jetMat);
    this.jet.position.set(CX, 1.6, CZ + 2.2);
    this.jet.rotation.x = Math.PI / 2 - 0.45;
    this.jet.visible = false;
    this.jet.castShadow = false;
    this.group.add(this.jet);

    const spots: Array<[number, number, number, 'worker', boolean]> = [
      [CX - 0.9, CZ + 0.4, Math.PI, 'worker', false],
      [CX + 1.6, CZ + 0.8, Math.PI * 0.8, 'worker', true],
    ];
    for (const [x, z, yaw, look, female] of spots) {
      const m = new CharacterModel(MODELS[female ? 'woman' : 'man']);
      m.applyLook(randomLook(look, female, () => 0.3 + x * 0.01));
      m.object.position.set(x, 0, z);
      m.object.rotation.y = yaw;
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.group.add(m.object);
      this.peds.push(m);
    }

    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#9fdcff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.hud.style.display = 'none';
    game.hud.region('bc').appendChild(this.hud);
  }

  private buildFront() {
    const parts: THREE.BufferGeometry[] = [];
    const push = (g: THREE.BufferGeometry, hex: number) => { parts.push(tint(g.toNonIndexed(), hex)); };
    push(new THREE.BoxGeometry(3, 0.35, 3).translate(CX, 0.18, CZ), 0x6d7278);
    push(new THREE.CylinderGeometry(0.34, 0.34, 3.6, 10).rotateX(Math.PI / 2).translate(CX, 0.55, CZ), 0x7a8a94);
    push(new THREE.CylinderGeometry(0.3, 0.3, 1.2, 10).translate(CX, 1.05, CZ), 0x8fa4ae);
    push(new THREE.CylinderGeometry(0.46, 0.46, 0.24, 10).rotateX(Math.PI / 2).translate(CX, 0.55, CZ - 1.8), 0x54626c);
    push(new THREE.CylinderGeometry(0.46, 0.46, 0.24, 10).rotateX(Math.PI / 2).translate(CX, 0.55, CZ + 1.8), 0x54626c);
    push(new THREE.CylinderGeometry(0.28, 0.32, 1.4, 10).rotateX(-0.5).translate(CX - 0.6, 1.3, CZ + 0.5), 0xa83a2e);
    // valve wheel: torus + spokes + hub, merged into the front
    push(new THREE.TorusGeometry(0.42, 0.05, 8, 16).rotateY(Math.PI / 2).translate(CX + 0.75, 1.35, CZ), 0xc23a2a);
    push(new THREE.BoxGeometry(0.08, 0.72, 0.08).translate(CX + 0.75, 1.35, CZ), 0xc23a2a);
    push(new THREE.BoxGeometry(0.08, 0.08, 0.72).translate(CX + 0.75, 1.35, CZ), 0xc23a2a);
    push(new THREE.CylinderGeometry(0.12, 0.12, 0.3, 10).rotateZ(Math.PI / 2).translate(CX + 0.6, 1.35, CZ), 0x54626c);
    push(new THREE.BoxGeometry(0.5, 0.5, 0.5).translate(CX + 0.6, 0.9, CZ), 0x54626c);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.frontGeo = geo;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.55, metalness: 0.6 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
  }

  busy() { return this.active; }

  start() {
    if (this.disposed || this.active) return;
    this.active = true;
    this.remain = 60 + Math.random() * 30;
    this.clean = 0;
    this.held = true;
    this.heldLeft = 4 + Math.random() * 2;
    this.fireCd = 0;
    this.checkAcc = 0;
    this.shownHeld = null;
    this.jet.visible = true;
    if (this.flood) this.flood.visible = true;
    if (this.cones) this.cones.visible = true;
    this.spawnCar();
    this.game.hud.toast('WATER MAIN BURST!', 'Fire the jet only while the crew holds the wheel');
    (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
  }

  stop() { this.end(); }

  private spawnCar() {
    if (this.car) return;
    const v = this.game.spawnVehicle('van', new THREE.Vector3(CX - 7, 0.9, CZ + 5.5), Math.PI / 2, 0x2a6fd8);
    v.input.handbrake = true;
    this.car = v;
  }

  private removeCar() {
    if (this.car && !this.car.destroyed && (this.game.player.vehicle as unknown) !== this.car) this.game.removeVehicle(this.car as never);
    this.car = null;
  }

  private end() {
    if (!this.active && !this.car) return;
    this.active = false;
    this.jet.visible = false;
    if (this.flood) this.flood.visible = false;
    if (this.cones) this.cones.visible = false;
    this.nextAuto = this.game.time + 360; // every 6 real minutes
    this.removeCar();
    this.setHud('');
  }

  private fire() {
    if (!this.active || this.fireCd > 0) return;
    this.fireCd = 1.5;
    if (this.held) {
      this.clean++;
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'burst crew jet on the hold' });
      this.game.hud.toast(`CLEAN BURST ${this.clean}/${NEED}`, `+${PAY.petty} dollars`);
      (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/drop_002.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
      if (this.clean >= NEED) {
        this.game.bus.emit('cash', { amount: PAY.job, reason: 'burst crew banked' });
        this.game.hud.toast('BURST BANKED!', `All ${NEED} clean bursts - +${PAY.job} dollars`);
        this.end();
      }
    } else {
      this.remain = Math.max(0, this.remain - 10);
      this.game.hud.toast('FREE WHEEL!', 'Jet wasted - 10 seconds gone');
      (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
      if (this.remain <= 0) this.end();
    }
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
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { this.setHud(''); return; }

    if (!this.active) {
      const h = this.game.gfx.timeOfDay;
      if (this.game.time >= this.nextAuto) {
        if (h >= 9 && h < 19) this.start();
        else this.nextAuto = this.game.time + 60;
      }
      for (const p of this.peds) if (dx * dx + dz * dz < 120 * 120) p.update(d);
      this.setHud('');
      return;
    }

    for (const p of this.peds) if (dx * dx + dz * dz < 120 * 120) p.update(d);
    this.remain -= d;
    this.fireCd = Math.max(0, this.fireCd - d);
    if (this.remain <= 0) { this.end(); return; }

    // hold check 10 Hz only while live
    this.checkAcc += d;
    if (this.checkAcc >= 0.1) {
      this.checkAcc = 0;
      this.heldLeft -= 0.1;
      if (this.heldLeft <= 0) {
        this.held = !this.held;
        this.heldLeft = this.held ? 4 + Math.random() * 2 : 2 + Math.random() * 1.5;
      }
      if (this.held !== this.shownHeld) {
        this.shownHeld = this.held;
        this.jetMat.emissiveIntensity = this.held ? 2.2 : 0.25;
        this.ring.setColor(this.held ? 0x3cdc5a : 0x35c8ff);
      }
    }

    this.game.frameBlips.push(this.blip);
    const p = this.game.player.position;
    const pNear = (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 3600;
    if (pNear) this.setHud(this.held ? `WHEEL HELD - fire! ${this.clean}/${NEED} - ${Math.ceil(this.remain)}s` : `WHEEL FREE - wait... ${this.clean}/${NEED} - ${Math.ceil(this.remain)}s`);
    else this.setHud('');

    if (!this.game.dead && !this.game.player.vehicle && pNear) {
      (this.game as any).interact?.offer({
        id: 'docks-water-main-burst-crew', x: CX, y: 1, z: CZ, r: 4.5, priority: 5,
        label: this.held ? `Fire jet on the hold - ${this.clean}/${NEED}` : 'Fire jet (wheel free - costs 10s)',
        act: () => this.fire(),
      });
    }
  }

  debug() {
    return { active: this.active, visible: this.group.visible, held: this.held, clean: this.clean, remain: Math.max(0, Math.ceil(this.remain)) };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.removeCar();
    this.game.gfx.scene.remove(this.group);
    this.frontGeo?.dispose();
    if (this.jet) this.jet.geometry.dispose();
    this.jetMat.dispose();
    this.ring?.remove();
    this.hud?.remove();
    delete (this.game as any).docksWaterMainBurstCrew;
  }
}

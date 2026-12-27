import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';

const CX = 649;
const CZ = -687;
const GY = 0.9;
const NEAR = 300;
const NEED = 6;
const ROUND_S = 120;
const FACE_HALF = 0.65; // radians: face-on window either side of the player's bearing

function tint(geo: THREE.BufferGeometry, hex: number) {
  const c = new THREE.Color(hex);
  const n = geo.attributes.position.count;
  const arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  geo.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return geo;
}

function merged(parts: THREE.BufferGeometry[], mat: THREE.Material): THREE.Mesh | null {
  const geo = mergeGeometries(parts, false);
  parts.forEach((g) => g.dispose());
  if (!geo) return null;
  const mesh = new THREE.Mesh(geo, mat);
  mesh.castShadow = false; mesh.receiveShadow = true;
  return mesh;
}

export class CountrysideEastScarecrowSpin implements System {
  static anchor = { x: CX, z: CZ, r: 40 };

  private group = new THREE.Group();
  private head = new THREE.Group(); // only the head turns: the face is the target
  private ring: InstHandle;
  private myGeos: THREE.BufferGeometry[] = [];
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip = { x: CX, z: CZ, color: '#2ee6d6', size: 8 };
  private disposed = false;
  private faceMat = mats.unique({ color: 0x442211, emissive: 0xff5544, emissiveIntensity: 0.6, roughness: 0.5 });
  private showProps: THREE.Object3D[] = [];
  private car: Vehicle | null = null;

  private live = false;
  private timeLeft = 0;
  private shots = 0;
  private headYaw = 0.6;
  private windSpeed = 1.7;
  private windAcc = 0;
  private faceOn = false;
  private lastFaceShown = false;
  private lastRingColor = 0;

  constructor(private game: Game) {
    (game as any).countrysideEastScarecrowSpin = this;
    this.group.name = 'countryside-east-scarecrow-spin';
    game.gfx.scene.add(this.group);
    this.build();
    this.ring = inst.add('ring', { x: CX, y: GY + 0.08, z: CZ, scale: 3, color: 0x2ee6d6, owner: this.group });
    this.lastRingColor = 0x2ee6d6;
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    this.spawnCar();
  }

  private build() {
    // At rest only the turquoise SCARECROW neon and the ring show; the rest of
    // the field dressing appears while a round is live.
    props.add(this.group, 'neon', { x: CX - 5, y: GY + 3.4, z: CZ - 6.5, text: 'SCARECROW', color: 0x20d8c8 });
    this.showProps.push(props.add(this.group, 'stall', { x: CX - 7.5, y: GY, z: CZ + 5.5, rotY: 0.3, text: 'FACE SHOTS', color: 0x20d8c8 }));
    this.showProps.push(props.add(this.group, 'lamp', { x: CX - 8.5, y: GY, z: CZ - 4.5 }));
    this.showProps.push(props.add(this.group, 'floodlight', { x: CX + 7.5, y: GY, z: CZ - 5, rotY: -0.7 }));
    this.showProps.push(props.add(this.group, 'cones', { x: CX + 5.5, y: GY, z: CZ + 6 }));
    this.showProps.push(props.add(this.group, 'barrier', { x: CX - 6, y: GY, z: CZ + 6.5, rotY: 0.2 }));
    for (const p of this.showProps) p.visible = false;

    const mat = mats.std({ vertexColors: true, roughness: 0.95 });

    // Static field: dirt pad, coral field front with a turquoise trim, hay
    // bales and a back fence. One merged mesh, one material.
    const staticParts: THREE.BufferGeometry[] = [];
    const pad = new THREE.BoxGeometry(17, 0.2, 14).toNonIndexed();
    pad.translate(CX, GY - 0.1, CZ);
    staticParts.push(tint(pad, 0x8a7a4e));
    const front = new THREE.BoxGeometry(14, 1.15, 0.4).toNonIndexed();
    front.translate(CX, GY + 0.58, CZ + 6.8);
    staticParts.push(tint(front, 0xff6b57)); // coral field front
    const trim = new THREE.BoxGeometry(14, 0.16, 0.48).toNonIndexed();
    trim.translate(CX, GY + 1.22, CZ + 6.8);
    staticParts.push(tint(trim, 0x20d8c8)); // turquoise trim
    for (let i = 0; i < 5; i++) {
      const post = new THREE.BoxGeometry(0.22, 1.3, 0.22).toNonIndexed();
      post.translate(CX - 6.6 + i * 3.3, GY + 0.65, CZ + 6.8);
      staticParts.push(tint(post, 0x8a5f34));
    }
    const baleSpots: [number, number, number][] = [[-6.2, 4.4, 0.5], [6.4, -4.4, 1.7], [-6.8, -4.2, 2.9]];
    for (const [ox, oz, ry] of baleSpots) {
      const g = new THREE.CylinderGeometry(0.7, 0.7, 1.3, 12).toNonIndexed();
      g.rotateZ(Math.PI / 2); g.rotateY(ry); g.translate(CX + ox, GY + 0.7, CZ + oz);
      staticParts.push(tint(g, 0xc9a44a));
    }
    for (let i = 0; i < 6; i++) {
      const g = new THREE.BoxGeometry(0.18, 1.1, 0.18).toNonIndexed();
      g.translate(CX - 7 + i * 2.8, GY + 0.55, CZ - 6.4);
      staticParts.push(tint(g, 0x7a5230));
    }
    for (const y of [0.55, 0.95]) {
      const rail = new THREE.BoxGeometry(14.4, 0.12, 0.12).toNonIndexed();
      rail.translate(CX, GY + y, CZ - 6.4);
      staticParts.push(tint(rail, 0x8a5f34));
    }
    const mound = new THREE.CylinderGeometry(0.9, 1.15, 0.35, 12).toNonIndexed();
    mound.translate(CX, GY + 0.18, CZ);
    staticParts.push(tint(mound, 0x6e5a38));
    const staticMesh = merged(staticParts, mat);
    if (staticMesh) { this.myGeos.push(staticMesh.geometry); this.group.add(staticMesh); }

    // Body: pole, torso, straw arms, legs. Fixed - only the head turns.
    const parts: THREE.BufferGeometry[] = [];
    const pole = new THREE.BoxGeometry(0.22, 3.4, 0.22).toNonIndexed();
    pole.translate(0, 1.7, 0);
    parts.push(tint(pole, 0x6e4a26));
    const body = new THREE.BoxGeometry(0.85, 1.15, 0.5).toNonIndexed();
    body.translate(0, 2.45, 0);
    parts.push(tint(body, 0xff6b57)); // coral jacket
    const shirt = new THREE.BoxGeometry(0.7, 0.4, 0.56).toNonIndexed();
    shirt.translate(0, 2.72, 0);
    parts.push(tint(shirt, 0xd8cdb2));
    for (const s of [-1, 1]) {
      const arm = new THREE.BoxGeometry(1.5, 0.24, 0.24).toNonIndexed();
      arm.translate(s * 1.05, 2.85, 0);
      parts.push(tint(arm, 0xd8b84a)); // straw arms
    }
    const legs = new THREE.BoxGeometry(0.55, 0.75, 0.4).toNonIndexed();
    legs.translate(0, 1.25, 0);
    parts.push(tint(legs, 0x4a3a28));
    const bodyMesh = merged(parts, mat);
    if (bodyMesh) {
      bodyMesh.position.set(CX, GY, CZ);
      bodyMesh.matrixAutoUpdate = false; bodyMesh.updateMatrix();
      this.myGeos.push(bodyMesh.geometry);
      this.group.add(bodyMesh);
    }

    // Head group: head, hat and eyes merge into one mesh; the glowing face
    // plate and the target lamp share the one unique emissive material.
    const headParts: THREE.BufferGeometry[] = [];
    const skull = new THREE.SphereGeometry(0.34, 12, 10).toNonIndexed();
    headParts.push(tint(skull, 0xd9b48c));
    const brim = new THREE.CylinderGeometry(0.62, 0.62, 0.08, 14).toNonIndexed();
    brim.translate(0, 0.28, 0);
    headParts.push(tint(brim, 0x20d8c8));
    const top = new THREE.CylinderGeometry(0.34, 0.38, 0.45, 12).toNonIndexed();
    top.translate(0, 0.52, 0);
    headParts.push(tint(top, 0x1a9a8e));
    for (const s of [-1, 1]) {
      const eye = new THREE.BoxGeometry(0.09, 0.09, 0.05).toNonIndexed();
      eye.translate(s * 0.12, 0.08, 0.33);
      headParts.push(tint(eye, 0x222222));
    }
    const headMesh = merged(headParts, mat);
    if (headMesh) { this.myGeos.push(headMesh.geometry); this.head.add(headMesh); }
    const face = new THREE.Mesh(new THREE.BoxGeometry(0.44, 0.52, 0.07), this.faceMat);
    face.position.set(0, 0, 0.29);
    face.castShadow = false;
    this.myGeos.push(face.geometry);
    this.head.add(face);
    const lampMesh = new THREE.Mesh(new THREE.SphereGeometry(0.14, 10, 8), this.faceMat);
    lampMesh.position.set(0, 0.78, 0.2);
    lampMesh.castShadow = false;
    this.myGeos.push(lampMesh.geometry);
    this.head.add(lampMesh);
    this.head.position.set(CX, GY + 3.35, CZ);
    this.group.add(this.head);
  }

  private spawnCar() {
    try {
      const kind = 'sedan' in VEHICLE_SPECS ? 'sedan' : Object.keys(VEHICLE_SPECS)[0];
      if (!kind) return;
      const v = this.game.spawnVehicle(kind, new THREE.Vector3(CX + 10.5, GY, CZ + 5.5), -Math.PI / 2, 0x20d8c8);
      v.input.handbrake = true;
      this.car = v;
    } catch { /* car is dressing only */ }
  }

  private sampleWind() {
    const w: any = (this.game as any).weather;
    if (w?.wind && typeof w.wind.x === 'number' && typeof w.wind.z === 'number') {
      const s = Math.hypot(w.wind.x, w.wind.z);
      if (Number.isFinite(s)) this.windSpeed = s;
    }
  }

  private computeFaceOn() {
    const p = this.game.player.position;
    const toPlayer = Math.atan2(p.x - CX, p.z - CZ); // bearing the face must point along
    let off = toPlayer - this.headYaw;
    off = Math.atan2(Math.sin(off), Math.cos(off));
    const dx = p.x - CX, dz = p.z - CZ;
    this.faceOn = Math.abs(off) < FACE_HALF && dx * dx + dz * dz < 81;
  }

  start() {
    if (this.live || this.disposed) return;
    if (!charge(this.game, PAY.petty, 'scarecrow face round')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars to start the round`);
      return;
    }
    this.live = true;
    this.timeLeft = ROUND_S;
    this.shots = 0;
    for (const p of this.showProps) p.visible = true;
    this.game.bus.emit('mission', { kind: 'start', id: 'countryside-east-scarecrow-spin', text: 'Shoot the face while the wind turns it to you' });
    this.game.hud.toast('FACE SHOTS', `6 face shots in ${ROUND_S}s - pays ${PAY.job} dollars`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.4, position: new THREE.Vector3(CX, GY + 1, CZ) });
  }

  stop() {
    if (!this.live) return;
    this.live = false;
    for (const p of this.showProps) p.visible = false;
    this.setHud('');
  }

  busy(): boolean { return this.live; }

  private shoot() {
    if (!this.live || this.disposed) return;
    this.computeFaceOn();
    if (!this.faceOn) {
      this.timeLeft = Math.max(0, this.timeLeft - 10); // back of the head costs 10 s
      this.game.hud.toast('BACK OF THE HEAD', '-10 seconds - wait for the face');
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.4, position: new THREE.Vector3(CX, GY + 1, CZ) });
      if (this.timeLeft <= 0) this.failRound();
      return;
    }
    this.shots++;
    this.game.bus.emit('cash', { amount: PAY.petty, reason: 'scarecrow face shot' });
    this.game.hud.toast(`FACE SHOT ${this.shots}/${NEED}`, `+${PAY.petty} dollars`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/drop_002.ogg', { volume: 0.5, position: new THREE.Vector3(CX, GY + 1, CZ) });
    if (this.shots >= NEED) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'scarecrow face round banked' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'countryside-east-scarecrow-spin' });
      this.game.hud.toast('ROUND BANKED', `+${PAY.job} dollars - 6 face shots`);
      this.stop();
    }
  }

  private failRound() {
    this.game.bus.emit('mission', { kind: 'fail', id: 'countryside-east-scarecrow-spin' });
    this.game.hud.toast('ROUND ENDED', 'The wind turned away - start again at the sign');
    this.stop();
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    if (dx * dx + dz * dz > NEAR * NEAR) { this.group.visible = false; return; }
    this.group.visible = true;
    const d = Math.min(dt, 0.05);

    // The wind turns the head, faster in stronger wind; the face sweeps past
    // the player instead of sitting on a fixed target.
    this.windAcc += d;
    if (this.windAcc >= 1) { this.windAcc = 0; this.sampleWind(); }
    const gust = 0.85 + Math.min(2.2, this.windSpeed * 0.45) + Math.sin(this.game.time * 0.7) * 0.25;
    this.headYaw += d * (this.live ? gust : 0.5);
    this.head.rotation.y = this.headYaw;

    if (this.live) {
      this.timeLeft -= d;
      if (this.timeLeft <= 0) { this.failRound(); return; }
      this.game.frameBlips.push(this.blip);
      const wantHud = `FACE ${this.shots}/${NEED} - ${this.faceOn ? 'FACE-ON - shoot now' : 'back turned - wait'} - ${Math.ceil(this.timeLeft)}s`;
      this.setHud(wantHud);
    } else {
      const p = this.game.player.position;
      const near = !this.game.player.vehicle && !this.game.dead && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 81;
      this.setHud(near ? `SCARECROW - shoot the face, ${PAY.petty} entry, 6 shots pay ${PAY.job}` : '');
    }

    this.computeFaceOn();
    // Face lamp + ring share the face state, written only on a change.
    if (this.faceOn !== this.lastFaceShown) {
      this.lastFaceShown = this.faceOn;
      this.faceMat.emissive.setHex(this.faceOn ? 0x3cdc5a : 0xff5544);
      this.faceMat.emissiveIntensity = this.faceOn ? 2.2 : 0.6;
    }
    const ringColor = this.live ? (this.faceOn ? 0x3cdc5a : 0xff5544) : 0x2ee6d6;
    if (ringColor !== this.lastRingColor) { this.lastRingColor = ringColor; this.ring.setColor(ringColor); }

    const p = this.game.player.position;
    if (!this.game.player.vehicle && !this.game.dead && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 81) {
      (this.game as any).interact?.offer({
        id: 'countryside-east-scarecrow-spin-face', x: CX, y: GY + 1, z: CZ, r: 9, priority: 6, hold: 1,
        label: this.live
          ? (this.faceOn ? `Shoot the face - +${PAY.petty} dollars` : `Shoot - back of head, -10 s`)
          : `Face round - ${PAY.petty} dollars, 6 face shots pay ${PAY.job}`,
        act: () => { if (this.live) this.shoot(); else this.start(); },
      });
    }
  }

  debug() {
    return { active: this.live, visible: this.group.visible, shots: this.shots, faceOn: this.faceOn, timeLeft: Math.ceil(this.timeLeft) };
  }

  dispose() {
    this.disposed = true;
    this.live = false;
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) this.game.removeVehicle(this.car);
    this.car = null;
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    this.myGeos.length = 0;
    this.faceMat.dispose();
    this.ring.remove();
    this.hud?.remove();
    delete (this.game as any).countrysideEastScarecrowSpin;
  }
}

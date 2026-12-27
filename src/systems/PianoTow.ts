import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import RAPIER from '@dimforge/rapier3d-compat';
import type { Game, System, Blip } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import { VEHICLE_SPECS } from '../entities/Vehicle';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';

const HX = -234, HZ = 234;
const OPEN_H = 10, CLOSE_H = 18;
const ROPE = 6, TIME_LIMIT = 180, LID_DEG = 25, NEAR = 280, DROP_R = 8;
const DROPS: readonly (readonly [number, number])[] = [[-152, 234], [-234, 136], [-316, 234]];
const _qYaw = new THREE.Quaternion(), _qTilt = new THREE.Quaternion(), _q = new THREE.Quaternion(), _e = new THREE.Euler();
const _pull = { x: 0, y: 0, z: 0 };
const _axis = new THREE.Vector3();

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex), n = g.attributes.position.count, arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return g;
}
function box(parts: THREE.BufferGeometry[], x: number, y: number, z: number, sx: number, sy: number, sz: number, hex: number, ry = 0) {
  const g = new THREE.BoxGeometry(sx, sy, sz).toNonIndexed();
  if (ry) g.rotateY(ry);
  g.translate(x, y, z); tint(g, hex); parts.push(g);
}

export class PianoTow implements System {
  static anchor = { x: HX, z: HZ, r: 140 };
  private group = new THREE.Group();
  private piano = new THREE.Group();
  private pianoMesh!: THREE.Mesh;
  private lid!: THREE.Mesh;
  private lidMat!: THREE.MeshStandardMaterial;
  private rope!: THREE.Line;
  private ropePos!: THREE.BufferAttribute;
  private ring!: InstHandle;
  private dropRings: InstHandle[] = [];
  private geos: THREE.BufferGeometry[] = [];
  private myMats: THREE.Material[] = [];
  private blip: Blip = { x: HX, z: HZ, color: '#ffd23f', size: 10 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private towCar: Vehicle | null = null;
  private pianoBody: RAPIER.RigidBody | null = null;
  private dropIdx = 0;
  private delivered = 0;
  private shutDelivered = 0;
  private timeLeft = TIME_LIMIT;
  private tilt = 0;
  private tiltV = 0;
  private prevRelLat = 0;
  private lidOpen = false;
  private lidT = 0;
  private lidFly = 0;
  private prevH = -1;
  private lastDay = -1e9;

  constructor(private game: Game) {
    (game as any).pianoTow = this;
    this.group.name = 'piano-tow';
    this.piano.name = 'piano-tow-piano';
    this.group.add(this.piano);
    game.gfx.scene.add(this.group);
    this.buildStatic();
    this.buildPiano();
    this.ring = inst.add('ring', { x: HX, y: 0.05, z: HZ, scale: 2.5, color: 0xffd23f, owner: this.group });
    for (const [x, z] of DROPS) this.dropRings.push(inst.add('ring', { x, y: 0.05, z, scale: 4, color: 0x3cdc5a, owner: this.group, visible: false }));
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.endJob(false, 'WRECKED RUN'); });
  }

  private hoursOpen() { const h = this.game.gfx.timeOfDay; return h >= OPEN_H && h < CLOSE_H; }

  private buildStatic() {
    // At rest: only the PIANO sign and its 2.5 m ring. Piano, rope and drop
    // rings appear only while a tow run is live.
    props.add(this.group, 'sign', { x: HX, z: HZ - 4.5, text: 'PIANO', color: 0xffd23f });
  }

  private buildPiano() {
    const parts: THREE.BufferGeometry[] = [];
    box(parts, 0, 0.75, 0, 1.15, 0.7, 1.9, 0x14141a);
    box(parts, 0, 1.18, 0.55, 0.95, 0.12, 1.05, 0x23232e);
    box(parts, 0, 0.55, -0.95, 1.05, 0.5, 0.35, 0x14141a);
    box(parts, 0, 0.55, 0.95, 1.05, 0.5, 0.35, 0x14141a);
    box(parts, -0.55, 0.35, 0, 0.12, 0.7, 1.7, 0x0d0d12);
    box(parts, 0.55, 0.35, 0, 0.12, 0.7, 1.7, 0x0d0d12);
    box(parts, 0, 0.32, -0.9, 0.22, 0.64, 0.22, 0x8a8f96);
    box(parts, 0, 0.32, 0.9, 0.22, 0.64, 0.22, 0x8a8f96);
    box(parts, -0.6, 0.15, -0.85, 0.3, 0.3, 0.3, 0x222222);
    box(parts, 0.6, 0.15, -0.85, 0.3, 0.3, 0.3, 0x222222);
    box(parts, -0.6, 0.15, 0.85, 0.3, 0.3, 0.3, 0x222222);
    box(parts, 0.6, 0.15, 0.85, 0.3, 0.3, 0.3, 0x222222);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.geos.push(geo);
    this.pianoMesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.35, metalness: 0.25 }));
    this.pianoMesh.castShadow = false;
    this.piano.add(this.pianoMesh);
    const lidGeo = new THREE.BoxGeometry(1.0, 0.08, 1.85);
    this.geos.push(lidGeo);
    this.lidMat = mats.unique({ color: 0xd4af37, roughness: 0.3, metalness: 0.6, emissive: 0x332200 });
    this.myMats.push(this.lidMat);
    this.lid = new THREE.Mesh(lidGeo, this.lidMat);
    this.lid.position.set(0, 1.32, 0);
    this.piano.add(this.lid);
    const ropeGeo = new THREE.BufferGeometry();
    this.ropePos = new THREE.BufferAttribute(new Float32Array(6), 3);
    ropeGeo.setAttribute('position', this.ropePos);
    this.rope = new THREE.Line(ropeGeo, mats.basic({ color: 0xffd23f }));
    this.rope.frustumCulled = false;
    this.rope.visible = false;
    this.group.add(this.rope);
    this.piano.position.set(HX, 0.35, HZ - 6);
    this.piano.rotation.y = 0;
    this.piano.visible = false;
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  busy(): boolean { return this.active; }

  private startJob() {
    if (this.active || this.disposed) return;
    if (!this.hoursOpen()) { this.game.hud.toast('PIANO YARD CLOSED', `Grand tows run ${OPEN_H}:00-${CLOSE_H}:00`); return; }
    const kind = 'van' in VEHICLE_SPECS ? 'van' : 'sedan';
    try {
      this.towCar = this.game.spawnVehicle(kind, new THREE.Vector3(HX, 0.9, HZ), 0, 0x2a6fd8);
    } catch { this.towCar = null; }
    try {
      const b = this.game.world.createRigidBody(
        RAPIER.RigidBodyDesc.dynamic().setTranslation(HX, 0.7, HZ - 6).setLinearDamping(0.35).setAngularDamping(2.2),
      );
      this.game.world.createCollider(RAPIER.ColliderDesc.cuboid(0.6, 0.45, 1.0).setMass(200).setFriction(0.5), b);
      this.pianoBody = b;
    } catch { this.pianoBody = null; }
    this.piano.visible = true;
    this.active = true; this.dropIdx = 0; this.delivered = 0; this.shutDelivered = 0;
    this.timeLeft = TIME_LIMIT; this.tilt = 0; this.tiltV = 0; this.prevRelLat = 0;
    this.lidOpen = false; this.lidT = 0; this.lidFly = 0;
    this.game.bus.emit('mission', { kind: 'start', id: 'piano-tow', text: 'Tow the grand piano - keep the lid shut' });
    this.game.hud.toast('PIANO TOW', `3 drops - tow slow, lid past ${LID_DEG} degrees ruins it`);
  }

  private endJob(ok: boolean, why = '') {
    if (!this.active) return;
    this.active = false;
    this.clearPianoBody();
    this.piano.visible = false;
    this.rope.visible = false;
    this.piano.position.set(HX, 0.35, HZ - 6);
    this.piano.rotation.set(0, 0, 0);
    this.lid.rotation.set(0, 0, 0); this.lid.position.set(0, 1.32, 0);
    this.game.bus.emit('mission', { kind: ok ? 'pass' : 'fail', id: 'piano-tow' });
    if (why) this.game.hud.toast(ok ? 'GIG DONE' : 'TOW OVER', why);
    this.setHud('');
  }

  private clearPianoBody() {
    if (this.pianoBody) {
      try { if (this.pianoBody.isValid()) this.game.world.removeRigidBody(this.pianoBody); } catch { /* already gone */ }
      this.pianoBody = null;
    }
  }

  private deliverDrop() {
    if (!this.active) return;
    const shut = !this.lidOpen;
    this.delivered++;
    if (shut) {
      this.shutDelivered++;
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'piano drop' });
      this.game.hud.toast(`DROP ${this.delivered}/3 - LID SHUT`, `+${PAY.job} dollars`);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(HX, 1, HZ) });
    } else {
      this.game.hud.toast(`DROP ${this.delivered}/3 - LID OPEN`, 'No pay for a ruined lid');
    }
    this.dropIdx++;
    if (this.delivered >= 3) {
      if (this.shutDelivered === 3) {
        this.game.bus.emit('cash', { amount: PAY.gig, reason: 'piano gig' });
        this.game.hud.toast('GIG COMPLETE', `All 3 lids shut - +${PAY.gig} dollars`);
      } else {
        this.game.hud.toast('TOW COMPLETE', 'Gig bonus needs all 3 lids shut');
      }
      this.endJob(true);
      return;
    }
    this.game.hud.toast('NEXT DROP BLIPPED', `Drop ${this.dropIdx + 1} of 3`);
  }

  fixedUpdate(dt: number) {
    if (!this.active || !this.pianoBody || !this.towCar || this.towCar.destroyed) return;
    const b = this.pianoBody, v = this.towCar;
    if (!b.isValid()) { this.active = false; return; }
    const c = b.translation(), t = v.position;
    const dx = t.x - c.x, dy = (t.y + 0.8) - c.y, dz = t.z - c.z;
    const len = Math.hypot(dx, dy, dz);
    if (len > 18) { this.endJob(false, 'ROPE SNAPPED'); return; }
    if (len > ROPE) {
      const cv = b.linvel(), vv = v.body.linvel();
      const apart = ((vv.x - cv.x) * dx + (vv.y - cv.y) * dy + (vv.z - cv.z) * dz) / len;
      const j = Math.max(0, (len - ROPE) * 900 + apart * 1400) * dt / len;
      _pull.x = dx * j; _pull.y = dy * j * 0.5; _pull.z = dz * j;
      b.applyImpulse(_pull, true);
      _pull.x = -dx * j; _pull.y = 0; _pull.z = -dz * j;
      try { v.body.applyImpulse(_pull, true); } catch { /* van sleeping */ }
    }
    const fwd = v.forward(_axis);
    const cv = b.linvel();
    const relLat = (cv.x - v.body.linvel().x) * fwd.z - (cv.z - v.body.linvel().z) * fwd.x;
    const jerk = (relLat - this.prevRelLat) / Math.max(dt, 0.001);
    this.prevRelLat = relLat;
    this.tiltV += (-this.tilt * 7 - this.tiltV * 1.4 - jerk * 0.012 - relLat * 0.35) * dt;
    this.tilt += this.tiltV * dt;
    this.tilt = Math.max(-0.9, Math.min(0.9, this.tilt));
    if (!this.lidOpen && Math.abs(this.tilt) > (LID_DEG * Math.PI / 180)) {
      this.lidOpen = true; this.lidT = 4; this.lidFly = 0;
      this.timeLeft = Math.max(1, this.timeLeft - 10);
      this.game.hud.toast('LID FLEW OPEN!', '-10 seconds - the crew re-shuts it');
    }
  }

  update(dt: number) {
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const near = (cam.x - HX) ** 2 + (cam.z - HZ) ** 2 < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { this.setHud(''); return; }
    const h = this.game.gfx.timeOfDay;
    if (h >= 6 && this.prevH >= 0 && this.prevH < 6 && this.game.time - this.lastDay > 300) this.lastDay = this.game.time;
    this.prevH = h;
    const inter = (this.game as any).interact;
    const p = this.game.player.position;
    if (!this.active) {
      this.piano.visible = false;
      this.rope.visible = false;
      for (let i = 0; i < this.dropRings.length; i++) this.dropRings[i].setVisible(false);
      if (this.hoursOpen() && inter && !this.game.dead && (p.x - HX) ** 2 + (p.z - HZ) ** 2 < 49) {
        inter.offer({
          id: 'piano-tow-start', x: HX, y: 1, z: HZ, r: 7, priority: 4, vehicleOk: true,
          label: `Tow the grand - 3 drops, ${PAY.job} dollars each, gig ${PAY.gig} dollars`,
          act: () => this.startJob(),
        });
      }
      return;
    }
    this.timeLeft -= d;
    if (this.timeLeft <= 0) { this.endJob(false, 'TIME UP - the piano stays'); return; }
    const [dx, dz] = DROPS[this.dropIdx];
    this.blip.x = dx; this.blip.z = dz;
    this.game.frameBlips.push(this.blip);
    for (let i = 0; i < this.dropRings.length; i++) this.dropRings[i].setVisible(i === this.dropIdx);
    const px = this.pianoBody && this.pianoBody.isValid() ? this.pianoBody.translation().x : this.piano.position.x;
    const pz = this.pianoBody && this.pianoBody.isValid() ? this.pianoBody.translation().z : this.piano.position.z;
    if (inter && (px - dx) ** 2 + (pz - dz) ** 2 < DROP_R * DROP_R) {
      inter.offer({
        id: 'piano-tow-drop', x: dx, y: 1, z: dz, r: DROP_R, priority: 8, vehicleOk: true,
        label: this.lidOpen ? `Deliver drop ${this.dropIdx + 1}/3 - lid open, no pay` : `Deliver drop ${this.dropIdx + 1}/3 - lid shut, +${PAY.job} dollars`,
        act: () => this.deliverDrop(),
      });
    }
    const secs = Math.ceil(this.timeLeft);
    this.setHud(`PIANO ${this.delivered}/3 - ${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')} - ${this.lidOpen ? 'LID OPEN' : `LID SHUT - swing ${Math.round(Math.abs(this.tilt) * 57.3)} deg`} - drop ${this.dropIdx + 1}/3`);
    if (this.pianoBody && this.pianoBody.isValid()) {
      const t = this.pianoBody.translation(), r = this.pianoBody.rotation();
      this.piano.position.set(t.x, Math.max(0.35, t.y - 0.35), t.z);
      const yaw = this.towCar && !this.towCar.destroyed ? this.towCar.yaw : this.piano.rotation.y;
      _qYaw.setFromEuler(_e.set(0, yaw, 0));
      _qTilt.setFromAxisAngle(_axis.set(0, 0, 1), this.tilt);
      _q.copy(_qYaw).multiply(_qTilt);
      this.piano.quaternion.copy(_q);
      if (this.towCar && !this.towCar.destroyed) {
        const tp = this.towCar.position;
        this.rope.visible = true;
        const a = this.ropePos.array as Float32Array;
        a[0] = tp.x; a[1] = tp.y + 0.9; a[2] = tp.z;
        a[3] = t.x; a[4] = t.y + 0.3; a[5] = t.z;
        this.ropePos.needsUpdate = true;
      } else this.rope.visible = false;
    } else this.rope.visible = false;
    if (this.lidOpen) {
      this.lidT -= d;
      this.lidFly += d;
      const k = Math.min(1, this.lidFly * 2.2);
      this.lid.rotation.x = -k * 1.15;
      this.lid.position.set(0, 1.32 + k * 0.5, 0.45 * k);
      this.lidMat.emissiveIntensity = 0.4 + k * 0.6;
      if (this.lidT <= 0) {
        this.lidOpen = false; this.lidFly = 0;
        this.lid.rotation.set(0, 0, 0); this.lid.position.set(0, 1.32, 0);
        this.lidMat.emissiveIntensity = 1;
        this.game.hud.toast('LID RE-SHUT', 'Careful - it can fly again');
      }
    }
  }

  debug() {
    return {
      active: this.active,
      visible: this.group.visible,
      drop: this.dropIdx,
      delivered: this.delivered,
      lidOpen: this.lidOpen,
      swingDeg: Math.round(Math.abs(this.tilt) * 57.3),
      timeLeft: Math.max(0, Math.ceil(this.timeLeft)),
      hoursOpen: this.hoursOpen(),
    };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.clearPianoBody();
    if (this.towCar && !this.towCar.destroyed && this.game.player.vehicle !== this.towCar) {
      try { this.game.removeVehicle(this.towCar); } catch { /* already gone */ }
    }
    this.towCar = null;
    this.game.gfx.scene.remove(this.group);
    this.game.gfx.scene.remove(this.piano);
    for (const g of this.geos) g.dispose();
    for (const m of this.myMats) m.dispose();
    this.ring.remove();
    for (const r of this.dropRings) r.remove();
    this.hud?.remove();
    delete (this.game as any).pianoTow;
  }
}

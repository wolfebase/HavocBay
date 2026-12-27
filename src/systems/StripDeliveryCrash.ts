/**
 * S3330 - Strip Delivery Crash, rebuilt: the parcel is the timer.
 * At rest only a CRASH neon (pink) and one cyan ring, 3 m across, at
 * (153, -41) on the west pavement of street x=164, ground y 0. While a round is live the
 * lit courier kiosk, its crates and the rest of the dress appear; they
 * disappear again when the round ends.
 * Pay PAY.petty at the kiosk for a 120-second Parcel Grab: a courier
 * runs out, crashes, and drops his parcel where he lands. Recover it
 * (tap offer) before he picks it up - a missed parcel costs 10 s.
 * Five clean grabs bank PAY.job. The parcel light and the kiosk lamp
 * share one unique emissive material, so one pulse drives both.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = 153, CZ = -41;
const NEAR = 300;
const NEED = 5, ROUND = 120, MISS_COST = 10, ENTRY = PAY.petty;
const X_MIN = 149, X_MAX = 154.4, Z_MIN = -57, Z_MAX = -25;
const _v = new THREE.Vector3();

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count;
  const c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
function part(hex: number, x: number, y: number, z: number, w: number, h: number, d: number): THREE.BufferGeometry {
  const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
  g.translate(x, y, z);
  return tint(g, hex);
}

type Phase = 'wait' | 'runIn' | 'stunned' | 'recover' | 'return';

export class StripDeliveryCrash implements System {
  static anchor = { x: CX, z: CZ, r: 60 };
  private group = new THREE.Group();
  private dress = new THREE.Group();
  private runGroup = new THREE.Group();
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private ring!: InstHandle;
  private parcelH: InstHandle | null = null;
  private blip: Blip = { x: CX, z: CZ, color: '#35e0ff', size: 9 };
  private glow = mats.unique({ color: 0x0c2e3a, emissive: 0x35e0ff, emissiveIntensity: 1.2 });
  private lampMesh!: THREE.Mesh;
  private lightMesh!: THREE.Mesh;
  private kioskMesh: THREE.Mesh | null = null;
  private ped: CharacterModel | null = null;
  private running = false;
  private clean = 0; private missed = 0;
  private timeLeft = 0; private nextDrop = 0; private phaseT = 0;
  private phase: Phase = 'wait';
  private cx = CX + 1; private cz = CZ; private yaw = Math.PI / 2;
  private lx = CX; private lz = CZ; // landing spot of the current scooter
  private px = CX; private pz = CZ; // live parcel spot (rolls after the drop)
  private pvx = 0; private pvz = 0; private parcelActive = false; private parcelN = 0;
  private disposed = false;

  constructor(private game: Game) {
    (game as any).stripDeliveryCrash = this;
    this.group.name = 'strip-delivery-crash';
    this.dress.name = 'strip-delivery-dress';
    this.runGroup.name = 'strip-delivery-run';
    this.runGroup.visible = false;
    this.group.add(this.dress);
    this.group.add(this.runGroup);
    // At rest: only this CRASH sign and the ring below it.
    props.add(this.group, 'neon', { x: CX, y: 3.2, z: CZ, rotY: Math.PI / 2, text: 'CRASH', color: 0xff2d78 });
    this.game.gfx.scene.add(this.group);
    this.buildKiosk();
    // crates and the rest of the dress only during a round
    props.add(this.dress, 'crates', { x: 151, z: -44.8, rotY: 0.3 });
    props.add(this.dress, 'lamp', { x: 152.5, z: -48.5 });
    props.add(this.dress, 'floodlight', { x: 152, z: -34.5, rotY: Math.PI });
    props.add(this.dress, 'barrels', { x: 154, z: -46.5, rotY: 0.4, color: 0x35e0ff });
    props.add(this.dress, 'stall', { x: 150.5, z: -37, rotY: Math.PI / 2, text: 'PARCEL PICKUP', color: 0x35e0ff });
    this.dress.visible = false;
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 1.5, color: 0x35e0ff, owner: this.group });
    try {
      this.ped = new CharacterModel(MODELS.man);
      this.ped.applyLook(randomLook('worker', false));
      this.ped.object.position.set(this.cx, 0, this.cz);
      this.ped.object.visible = false;
      this.ped.whenReady.then(() => this.ped?.play('idle', 0)).catch(() => {});
      this.group.add(this.ped.object);
    } catch { this.ped = null; }
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.running) this.endRound(false); });
    const phone = (game as any).phone;
    if (phone && typeof phone.registerApp === 'function') {
      phone.registerApp({
        key: 'deliverycrash', name: 'PARCEL GRAB', glyph: 'D', bg: '#35e0ff',
        rows: () => [{ t: 'Parcel Grab', s: this.running ? `Recover ${this.clean}/${NEED} - ${Math.ceil(this.timeLeft)}s left` : `Start at the kiosk - ${ENTRY} dollars, ${NEED} parcels in ${ROUND}s`, c: '#35e0ff', act: () => { if (!this.running) this.startRound(true); } }],
      });
    }
  }

  private buildKiosk() {
    const parts = [
      part(0x2a3038, CX, 0.12, CZ, 3.6, 0.25, 6.4), // base slab
      part(0xd8cfbc, CX - 1.7, 1.9, CZ, 0.25, 3.2, 6.2), // warm-white back wall (west)
      part(0x23282f, CX, 3.55, CZ, 4.0, 0.3, 6.8), // roof
      part(0x35e0ff, CX + 1.85, 3.42, CZ, 0.14, 0.14, 6.8), // cyan roof trim (east edge)
      part(0xe8dfc8, CX + 1.35, 0.55, CZ, 0.55, 1.1, 6.2), // warm-white counter (east)
      part(0x35e0ff, CX + 1.35, 1.14, CZ, 0.6, 0.12, 6.2), // cyan counter trim
      part(0x3a424c, CX + 1.65, 1.7, CZ - 3.05, 0.25, 3.2, 0.25), // east posts
      part(0x3a424c, CX + 1.65, 1.7, CZ + 3.05, 0.25, 3.2, 0.25),
      part(0xe8dfc8, CX + 1.72, 2.55, CZ, 0.12, 1.1, 5.2), // front panel
      part(0x35e0ff, CX + 1.72, 3.14, CZ, 0.14, 0.12, 5.2), // cyan panel trims
      part(0x35e0ff, CX + 1.72, 1.96, CZ, 0.14, 0.12, 5.2),
    ];
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.8 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.kioskMesh = mesh;
      this.runGroup.add(mesh);
    }
    // kiosk lamp bar - shares the parcel light's material
    this.lampMesh = new THREE.Mesh(new THREE.BoxGeometry(0.18, 0.18, 1.6), this.glow);
    this.lampMesh.position.set(CX + 1.78, 1.82, CZ);
    this.lampMesh.castShadow = false;
    this.runGroup.add(this.lampMesh);
    // the one moving light: hovers over the dropped parcel
    this.lightMesh = new THREE.Mesh(new THREE.OctahedronGeometry(0.28), this.glow);
    this.lightMesh.visible = false;
    this.lightMesh.castShadow = false;
    this.group.add(this.lightMesh);
  }

  busy(): boolean { return this.running; }

  debug() {
    return {
      active: this.running, visible: this.group.visible, clean: this.clean, missed: this.missed,
      left: this.running ? Math.ceil(this.timeLeft) : 0, phase: this.phase, parcel: this.parcelActive,
      courier: [Math.round(this.cx * 10) / 10, Math.round(this.cz * 10) / 10],
      parcelAt: this.parcelActive ? [Math.round(this.px * 10) / 10, Math.round(this.pz * 10) / 10] : null,
    };
  }

  /** On-air test: free start, no entry fee. */
  start() { if (!this.running && !this.disposed) this.startRound(false); }
  stop() { if (this.running) this.endRound(false); }
  cancel() { this.stop(); }
  abort() { this.stop(); }

  private startRound(payEntry: boolean) {
    if (this.running || this.disposed) return;
    if (payEntry && !charge(this.game, ENTRY, 'parcel grab entry')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${ENTRY} dollars needed`);
      return;
    }
    this.running = true; this.clean = 0; this.missed = 0;
    this.timeLeft = ROUND; this.nextDrop = 2; this.phase = 'wait';
    this.cx = CX + 1; this.cz = CZ; this.yaw = Math.PI / 2;
    this.parcelActive = false;
    if (this.ped) { this.ped.object.visible = true; this.ped.object.position.set(this.cx, 0, this.cz); }
    this.runGroup.visible = true;
    this.dress.visible = true;
    this.game.bus.emit('mission', { kind: 'start', id: 'strip-delivery-crash', text: 'Recover 5 dropped parcels' });
    this.game.bus.emit('toast', { big: 'PARCEL GRAB!', small: `Recover ${NEED} parcels - a miss costs ${MISS_COST}s` });
  }

  private endRound(won: boolean) {
    if (!this.running) return;
    this.running = false; this.parcelActive = false;
    if (this.parcelH) { this.parcelH.remove(); this.parcelH = null; }
    this.lightMesh.visible = false;
    this.runGroup.visible = false;
    this.dress.visible = false;
    if (this.ped) this.ped.object.visible = false;
    if (won) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'parcel grab' });
      this.game.hud.toast('ALL FIVE GRABBED', `+${PAY.job} dollars`);
      this.game.bus.emit('mission', { kind: 'pass', id: 'strip-delivery-crash' });
    } else if (this.clean > 0) {
      this.game.bus.emit('mission', { kind: 'fail', id: 'strip-delivery-crash' });
      this.game.hud.toast('ROUND OVER', `${this.clean}/${NEED} parcels recovered`);
    }
    this.setHud('');
  }

  private dropParcel() {
    this.lx = X_MIN + Math.random() * (X_MAX - X_MIN);
    this.lz = Z_MIN + Math.random() * (Z_MAX - Z_MIN);
    this.phase = 'runIn';
    this.game.bus.emit('toast', { big: 'SCOOTER DOWN!', small: 'He dropped the parcel - grab it where he lands' });
    (this.game as any).pedestrians?.scare?.(_v.set(this.lx, 0, this.lz), 18);
    (this.game as any).audio?.play?.('/assets/audio/kenney-impact-sounds/crash_001.ogg', { volume: 0.5, position: _v.set(this.lx, 1, this.lz) });
  }

  private landParcel() {
    this.px = this.lx; this.pz = this.lz;
    const a = Math.random() * Math.PI * 2, sp = 1.2 + Math.random() * 1.6;
    this.pvx = Math.cos(a) * sp; this.pvz = Math.sin(a) * sp;
    // keep the roll on the west pavement, off the road (x >= 155)
    if (this.px + this.pvx * 1.5 > X_MAX) this.pvx = -Math.abs(this.pvx);
    if (this.px + this.pvx * 1.5 < X_MIN) this.pvx = Math.abs(this.pvx);
    if (this.parcelH) this.parcelH.remove();
    this.parcelH = inst.add('box', { x: this.px, y: 0.35, z: this.pz, sx: 0.7, sy: 0.45, sz: 0.55, color: 0x35e0ff, owner: this.group });
    this.parcelActive = true;
    this.phase = 'stunned'; this.phaseT = 2.0; // grace before he runs for it
    this.lightMesh.visible = true;
  }

  private grabParcel() {
    if (!this.parcelActive || !this.running) return;
    this.parcelActive = false; this.parcelN++;
    if (this.parcelH) { this.parcelH.remove(); this.parcelH = null; }
    this.lightMesh.visible = false;
    this.clean++;
    this.game.wanted.addHeat(6); // push your luck: every grab draws eyes
    this.game.hud.toast('PARCEL GRABBED', `${this.clean}/${NEED} clean - courier lost it`);
    (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/drop_002.ogg', { volume: 0.5 });
    this.phase = 'return';
    if (this.clean >= NEED) { this.endRound(true); return; }
    this.nextDrop = 11 + Math.random() * 5;
  }

  private missParcel() {
    if (!this.parcelActive) return;
    this.parcelActive = false; this.parcelN++;
    if (this.parcelH) { this.parcelH.remove(); this.parcelH = null; }
    this.lightMesh.visible = false;
    this.missed++; this.timeLeft -= MISS_COST;
    this.game.hud.toast('COURIER GOT IT', `Missed parcel - ${MISS_COST}s gone`);
    (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.4 });
    this.phase = 'return';
    this.nextDrop = 11 + Math.random() * 5;
  }

  private moveCourier(tx: number, tz: number, speed: number, d: number): boolean {
    const dx = tx - this.cx, dz = tz - this.cz, dist = Math.hypot(dx, dz);
    if (dist < 0.6) return true;
    this.yaw = Math.atan2(dx, dz);
    const step = Math.min(dist, speed * d);
    this.cx += (dx / dist) * step; this.cz += (dz / dist) * step;
    this.cx = Math.max(X_MIN, Math.min(X_MAX, this.cx));
    this.cz = Math.max(Z_MIN, Math.min(Z_MAX, this.cz));
    return false;
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    if (dx * dx + dz * dz >= NEAR * NEAR) { this.group.visible = false; this.setHud(''); return; }
    this.group.visible = true;
    // one pulse drives lamp + parcel light together
    this.glow.emissiveIntensity = this.running && this.parcelActive ? 1.6 + Math.sin(this.game.time * 9) * 1.1 : 1.1 + Math.sin(this.game.time * 2.4) * 0.35;
    const pp = this.game.player.position;
    if (!this.running) {
      this.setHud('');
      if (!this.game.player.vehicle && !this.game.dead && (pp.x - CX) ** 2 + (pp.z - CZ) ** 2 < 16) {
        (this.game as any).interact?.offer({
          id: 'strip-delivery-crash-kiosk', x: CX, y: 1, z: CZ, r: 4, priority: 4,
          label: `Start Parcel Grab - ${ENTRY} dollars, ${NEED} parcels in ${ROUND}s`,
          act: () => this.startRound(true),
        });
      }
      return;
    }
    this.game.frameBlips.push(this.blip);
    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.timeLeft = 0; this.endRound(false); return; }
    let speed = 0;
    switch (this.phase) {
      case 'wait': {
        this.nextDrop -= dt;
        if (this.ped) this.ped.play('idle', 0.1);
        if (this.nextDrop <= 0) this.dropParcel();
        break;
      }
      case 'runIn': {
        speed = 5.5;
        if (this.moveCourier(this.lx, this.lz, speed, dt)) { this.phase = 'stunned'; this.phaseT = 2.0; this.landParcel(); }
        break;
      }
      case 'stunned': {
        this.phaseT -= dt;
        if (this.ped) this.ped.play('idle', 0.1);
        if (this.phaseT <= 0) this.phase = 'recover';
        break;
      }
      case 'recover': {
        speed = 2.6;
        if (this.moveCourier(this.px, this.pz, speed, dt)) this.missParcel();
        break;
      }
      case 'return': {
        speed = 4.5;
        if (this.moveCourier(CX + 1, CZ, speed, dt)) { this.phase = 'wait'; this.nextDrop = Math.max(this.nextDrop, 0); }
        break;
      }
    }
    // parcel rolls, decelerating, clamped to the pavement
    if (this.parcelActive) {
      const sp = Math.hypot(this.pvx, this.pvz);
      if (sp > 0.05) {
        const dec = Math.min(sp, 1.6 * dt);
        this.pvx -= (this.pvx / sp) * dec; this.pvz -= (this.pvz / sp) * dec;
        this.px += this.pvx * dt; this.pz += this.pvz * dt;
        this.px = Math.max(X_MIN, Math.min(X_MAX, this.px));
        this.pz = Math.max(Z_MIN, Math.min(Z_MAX, this.pz));
      } else { this.pvx = 0; this.pvz = 0; }
      if (this.parcelH) this.parcelH.set(this.px, 0.35 + Math.abs(Math.sin(this.game.time * 9 + this.parcelN * 2)) * 0.12, this.pz, 1, this.game.time * 4);
      this.lightMesh.position.set(this.px, 1.15 + Math.sin(this.game.time * 6) * 0.12, this.pz);
      this.lightMesh.rotation.y = this.game.time * 2.2;
      // tap / E grab at the parcel itself (where he dropped it, not a shelf)
      if (!this.game.dead && (pp.x - this.px) ** 2 + (pp.z - this.pz) ** 2 < 6.25) {
        (this.game as any).interact?.offer({
          id: 'strip-delivery-crash-grab', x: this.px, y: 1, z: this.pz, r: 2.5, priority: 5,
          label: `Grab parcel - ${this.clean}/${NEED}`,
          act: () => this.grabParcel(),
        });
      }
    }
    if (this.ped) {
      this.ped.object.position.set(this.cx, 0, this.cz);
      this.ped.object.rotation.y = this.yaw;
      if (speed > 0) this.ped.locomote(speed, 0.15);
      this.ped.update(dt);
    }
    this.setHud(`PARCEL GRAB ${this.clean}/${NEED} - ${Math.ceil(this.timeLeft)}s`);
  }

  dispose() {
    this.disposed = true;
    this.running = false;
    if (this.parcelH) { this.parcelH.remove(); this.parcelH = null; }
    this.ring.remove();
    this.game.gfx.scene.remove(this.group);
    this.kioskMesh?.geometry.dispose();
    this.lampMesh.geometry.dispose(); this.lightMesh.geometry.dispose();
    this.glow.dispose();
    this.hud?.remove();
    delete (this.game as any).stripDeliveryCrash;
  }
}

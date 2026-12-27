/**
 * S3360 - Midline Delivery Crash, now the parcel rolls the kerb.
 * A lit courier kiosk on the pavement at (-93, 123), 11 m off the x=-82
 * street. One offer at the kiosk (PAY.petty) starts a 120-second crash:
 * a real scooter sits at the kerb and parcels tumble out of the kiosk and
 * roll down the pavement on their own. Recover 5 only where they land -
 * grabbing from the wrong kerb costs 10 s. Five clean grabs bank PAY.job.
 * Lanes stay free: everything stays on the pavement, x -97..-92.6.
 * Hours 09:00-20:00. At rest: only a CRASH sign and one ring (<= 3 m) at the
 * anchor. Kiosk, scooter, parcels, lamp and floodlight live in liveGroup and
 * show only while a run is live.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { inst, type InstHandle } from '../render/SharedInst';
import { props, chamferBox } from '../render/PropKit';
import { PAY } from './Bank';
import { mats } from '../render/Mats';
import { charge } from '../core/Wallet';
import { Bike, BIKE_SPECS } from '../entities/Bike';

const CX = -93, CZ = 123;
const NEAR = 300;
const OPEN_H = 9, CLOSE_H = 20;
const DIVIDER = -94.5; // west kerb x <= DIVIDER, east kerb x > DIVIDER
const Z_MIN = 109, Z_MAX = 137;

const _v = new THREE.Vector3();

interface Parcel {
  x: number; z: number; vx: number; vz: number;
  west: boolean; settled: boolean; tumble: number; group: THREE.Group;
}

export class MidlineDeliveryCrash implements System {
  static anchor = { x: CX, z: CZ, r: 70 };
  private group = new THREE.Group();
  private liveGroup = new THREE.Group();
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private ring!: InstHandle;
  private blip: Blip = { x: CX, z: CZ, color: '#ffb020', size: 9 };
  private glowMat: THREE.MeshStandardMaterial;
  private bike: Bike | null = null;
  private beacon: THREE.Mesh | null = null;
  private parcel: Parcel | null = null;
  private active = false;
  private left = 0;
  private clean = 0;
  private spawnDelay = 0;
  private disposed = false;

  constructor(private game: Game) {
    (game as any).midlineDeliveryCrash = this;
    this.group.name = 'midline-delivery-crash';
    this.group.userData.noBatch = true;
    this.liveGroup.name = 'midline-delivery-crash-live';
    this.liveGroup.visible = false;
    this.game.gfx.scene.add(this.group);
    this.group.add(this.liveGroup);
    this.glowMat = mats.unique({ color: 0xffb020, emissive: 0xff9f00, emissiveIntensity: 1.6, roughness: 0.4 });
    this.buildKiosk();
    props.add(this.liveGroup, 'lamp', { x: -95.5, z: 118.5 });
    props.add(this.liveGroup, 'floodlight', { x: -95.5, z: 128.5, rotY: Math.PI / 4, color: 0xffb020 });
    props.add(this.liveGroup, 'crates', { x: -96.5, z: 128, rotY: 0.2 });
    props.add(this.group, 'neon', { x: CX, y: 2.05, z: CZ, rotY: Math.PI / 2, text: 'CRASH', color: 0xffb020 });
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 1.5, color: 0xffb020, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.endCrash(false); });
    const phone = (game as any).phone;
    if (phone && typeof phone.registerApp === 'function') {
      phone.registerApp({
        key: 'midlinedelivery', name: 'DELIVERY CRASH', glyph: 'D', bg: '#ffb020',
        rows: () => [{
          t: 'Roll Grab', c: '#ffb020',
          s: this.active ? `${this.clean}/5 parcels - ${Math.ceil(this.left)}s left` : `Open 09:00-20:00 - start for ${PAY.petty} dollars`,
        }],
      });
    }
  }

  private buildKiosk() {
    const body = mats.std({ color: 0x1f5a54, roughness: 0.75 });
    const roof = mats.std({ color: 0x8a5a2a, roughness: 0.7 });
    const parts: THREE.BufferGeometry[] = [];
    const add = (geo: THREE.BufferGeometry, x: number, y: number, z: number) => { geo.translate(x, y, z); parts.push(geo); };
    add(chamferBox(1.3, 1.1, 3.4), CX, 0.55, CZ);                 // counter, front faces +x (east, toward the show camera)
    add(chamferBox(0.7, 1.6, 0.18), CX - 0.45, 1.9, CZ - 1.3);    // back panel
    add(chamferBox(0.7, 1.6, 0.18), CX - 0.45, 1.9, CZ + 1.3);
    add(chamferBox(0.14, 2.6, 0.14), CX + 0.75, 1.3, CZ - 1.5);  // canopy posts
    add(chamferBox(0.14, 2.6, 0.14), CX + 0.75, 1.3, CZ + 1.5);
    add(chamferBox(2.0, 0.16, 3.9), CX + 0.25, 2.68, CZ);         // canopy roof
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      const mesh = new THREE.Mesh(geo, body);
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.liveGroup.add(mesh);
    }
    const roofMesh = new THREE.Mesh(chamferBox(2.1, 0.1, 4.0), roof);
    roofMesh.position.set(CX + 0.25, 2.82, CZ);
    roofMesh.castShadow = false;
    this.liveGroup.add(roofMesh);
    const lamp = new THREE.Mesh(new THREE.SphereGeometry(0.18, 12, 8), this.glowMat);
    lamp.position.set(CX + 1.1, 2.45, CZ);
    lamp.castShadow = false;
    this.liveGroup.add(lamp);
  }

  busy(): boolean { return this.active; }

  debug() {
    return {
      active: this.active, visible: this.group.visible, clean: this.clean,
      left: this.active ? Math.ceil(this.left) : 0,
      parcel: this.parcel ? { x: Math.round(this.parcel.x * 10) / 10, z: Math.round(this.parcel.z * 10) / 10, settled: this.parcel.settled, west: this.parcel.west } : null,
      bike: !!this.bike,
    };
  }

  start() { if (!this.disposed && !this.active && this.open()) this.startCrash(true); }
  stop() { if (this.active) this.endCrash(false); }
  cancel() { this.stop(); }
  abort() { this.stop(); }

  private open(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= OPEN_H && h < CLOSE_H;
  }

  private startCrash(free: boolean) {
    if (this.active || this.disposed) return;
    if (!free && !charge(this.game, PAY.petty, 'delivery crash')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars needed to start`);
      return;
    }
    this.active = true; this.left = 120; this.clean = 0; this.spawnDelay = 0.5;
    this.parcel = null;
    this.liveGroup.visible = true;
    this.spawnScooter();
    try { (this.game as any).pedestrians?.scare?.(_v.set(CX, 1, CZ), 20); } catch { /* peds optional */ }
    this.game.bus.emit('toast', { big: 'COURIER CRASH!', small: `Recover 5 parcels where they land - ${PAY.job} dollars` });
    (this.game as any).audio?.play?.('/assets/audio/kenney-impact-sounds/crash_001.ogg', { volume: 0.5, position: _v.set(CX, 1, CZ) });
    this.game.bus.emit('mission', { kind: 'start', id: 'midline-delivery-crash', text: 'Roll Grab - recover 5 parcels' });
  }

  private spawnScooter() {
    const bikes = (this.game as any).bikes;
    if (!bikes || !Array.isArray(bikes.bikes)) return;
    try {
      const b = new Bike(this.game, BIKE_SPECS.sport, new THREE.Vector3(-92.8, 0.18, 127.5), -Math.PI / 2, 0xffb020);
      bikes.bikes.push(b);
      this.bike = b;
      this.beacon = new THREE.Mesh(new THREE.SphereGeometry(0.14, 10, 8), this.glowMat);
      this.beacon.position.set(0, 1.05, 0.1);
      b.mesh.add(this.beacon);
    } catch { this.bike = null; this.beacon = null; }
  }

  private removeScooter() {
    if (!this.bike) { this.beacon = null; return; }
    const b = this.bike; this.bike = null; this.beacon = null;
    const bikes = (this.game as any).bikes;
    try {
      if (bikes?.active === b && typeof bikes.dismount === 'function') bikes.dismount(false, 0);
      if (Array.isArray(bikes?.bikes)) { const i = bikes.bikes.indexOf(b); if (i >= 0) bikes.bikes.splice(i, 1); }
      if (!b.destroyed) b.dispose();
    } catch { /* already gone */ }
  }

  private spawnParcel() {
    if (this.parcel) return;
    const west = Math.random() < 0.5;
    const dir = Math.random() < 0.5 ? 1 : -1;
    const speed = 5 + Math.random() * 2.5;
    const g = new THREE.Group();
    const box = new THREE.Mesh(new THREE.BoxGeometry(0.7, 0.45, 0.55), mats.std({ color: 0xc98a3a, roughness: 0.85 }));
    box.castShadow = false; box.userData.ownGeo = true;
    const light = new THREE.Mesh(new THREE.SphereGeometry(0.14, 10, 8), this.glowMat);
    light.position.y = 0.35; light.castShadow = false; light.userData.ownGeo = true;
    g.add(box, light);
    g.position.set(CX, 0.35, CZ);
    this.liveGroup.add(g);
    this.parcel = {
      x: CX, z: CZ,
      vx: west ? -2.2 : 0.5, vz: dir * speed,
      west, settled: false, tumble: Math.random() * 3, group: g,
    };
    (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/whoosh_001.ogg', { volume: 0.4, position: _v.set(CX, 1, CZ) });
  }

  private dropParcel() {
    const p = this.parcel; this.parcel = null;
    if (!p) return;
    this.liveGroup.remove(p.group);
    p.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh && m.userData.ownGeo) m.geometry.dispose(); });
  }

  private tryGrab() {
    const p = this.parcel;
    if (!this.active || !p || !p.settled) return;
    const pp = this.game.player.position;
    const wrongKerb = p.west ? pp.x > DIVIDER : pp.x < DIVIDER;
    if (wrongKerb) {
      this.left = Math.max(0, this.left - 10);
      this.game.hud.toast('WRONG KERB', '10 seconds lost - stand on the parcel kerb');
      (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5 });
      return;
    }
    this.dropParcel();
    this.clean++;
    this.spawnDelay = 2;
    this.game.hud.toast('PARCEL RECOVERED', `${this.clean}/5 clean grabs`);
    (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/drop_002.ogg', { volume: 0.5 });
    if (this.clean >= 5) this.endCrash(true);
  }

  private endCrash(done: boolean) {
    if (!this.active) return;
    this.active = false;
    this.liveGroup.visible = false;
    this.dropParcel();
    this.removeScooter();
    if (done) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'delivery crash - 5 clean grabs' });
      this.game.hud.toast('CRASH BANKED', `+${PAY.job} dollars`);
      this.game.bus.emit('mission', { kind: 'pass', id: 'midline-delivery-crash' });
    } else if (this.clean > 0) {
      this.game.hud.toast('CRASH OVER', `${this.clean}/5 parcels - no payout`);
      this.game.bus.emit('mission', { kind: 'fail', id: 'midline-delivery-crash' });
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'midline-delivery-crash' });
    }
    this.setHud('');
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    if ((cam.x - CX) ** 2 + (cam.z - CZ) ** 2 >= NEAR * NEAR) { this.group.visible = false; return; }
    this.group.visible = true;
    const glow = 1.4 + Math.sin(this.game.time * 5) * 0.7;
    if (this.glowMat.emissiveIntensity !== glow) this.glowMat.emissiveIntensity = glow;

    if (!this.active) {
      const pp = this.game.player.position;
      if (this.open() && !this.game.player.vehicle && !this.game.dead && (pp.x - CX) ** 2 + (pp.z - CZ) ** 2 < 36) {
        (this.game as any).interact?.offer({
          id: 'midline-delivery-crash-start', x: CX, y: 1, z: CZ, r: 5, priority: 4,
          label: `Start Roll Grab - ${PAY.petty} dollars`,
          act: () => this.startCrash(false),
        });
      }
      this.setHud('');
      return;
    }

    this.game.frameBlips.push(this.blip);
    if (this.bike) { try { this.bike.sync(); } catch { /* gone */ } }
    this.left -= d;
    if (this.left <= 0) { this.endCrash(false); return; }

    if (!this.parcel) {
      this.spawnDelay -= d;
      if (this.spawnDelay <= 0) this.spawnParcel();
    } else {
      const p = this.parcel;
      const sp = Math.hypot(p.vx, p.vz);
      if (!p.settled) {
        if (sp > 0.15) {
          const dec = Math.min(sp, 1.3 * d);
          p.vx -= (p.vx / sp) * dec; p.vz -= (p.vz / sp) * dec;
          p.x += p.vx * d; p.z += p.vz * d;
          p.x = Math.max(-97, Math.min(-92.6, p.x));
          p.z = Math.max(Z_MIN, Math.min(Z_MAX, p.z));
          p.tumble += d * 6;
          p.group.position.set(p.x, 0.35 + Math.abs(Math.sin(p.tumble)) * 0.12, p.z);
          p.group.rotation.set(p.tumble * 0.4, p.tumble, p.tumble * 0.3);
        } else {
          p.vx = 0; p.vz = 0; p.settled = true;
          p.group.rotation.set(0, 0, 0);
          p.group.position.set(p.x, 0.35, p.z);
          this.game.hud.toast('PARCEL LANDED', p.west ? 'West kerb - grab it there' : 'East kerb - grab it there');
        }
      }
      if (p.settled && !this.game.player.vehicle && !this.game.dead) {
        (this.game as any).interact?.offer({
          id: 'midline-delivery-crash-grab', x: p.x, y: 1, z: p.z, r: 3.2, priority: 5,
          label: p.west ? 'Grab parcel - west kerb' : 'Grab parcel - east kerb',
          act: () => this.tryGrab(),
        });
      }
    }
    this.setHud(`ROLL GRAB ${this.clean}/5 - ${Math.ceil(this.left)}s`);
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.dropParcel();
    this.removeScooter();
    this.ring.remove();
    this.glowMat.dispose();
    this.game.gfx.scene.remove(this.group);
    this.hud?.remove();
    delete (this.game as any).midlineDeliveryCrash;
  }
}

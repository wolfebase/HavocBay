import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { los } from '../ai/Cover';
import type { Vehicle } from '../entities/Vehicle';

const CX = 608, CZ = -586;          // forecourt centre, 12 m off the z=-574 road centre
const GY = 0;                       // set from city.heightAt in constructor
const TILL = { x: 608, z: -592.2 }; // till counter, north side
const POST = { x: 608, z: -589 };   // attendant post, between till and pumps
const VIEW = 14, HALF = 0.55;
const DURATION = 300;
const _m = new THREE.Matrix4();
const _eye = new THREE.Vector3(), _you = new THREE.Vector3();

export class GasStationTillHeist implements System {
  static anchor = { x: CX, z: CZ, r: 150 };
  private group = new THREE.Group();
  private disposed = false;
  private gy = GY;
  private open = false;
  private heist = false;
  private drawers = 0;
  private timeLeft = 0;
  private seenT = 0;          // accumulated seconds inside the cone
  private heatT = 0;          // seconds of sighting since last heat tick
  private sightings = 0;
  private seen = false;
  private coneT = 0;          // 10 Hz sight-check timer
  private carT = 14;          // next customer-car arrival
  private carYawT = 0;        // seconds attendant is turned to a car
  private sweepT = 0;
  private cars: Vehicle[] = [];
  private attendant: CharacterModel | null = null;
  private fallback: THREE.Group | null = null;
  private coneMat = mats.uniqueBasic({ color: 0x66ff99, transparent: true, opacity: 0.22, depthWrite: false });
  private cone: THREE.Mesh;
  private drawerBatch: InstBatch;
  private tillRing: ReturnType<typeof inst.add>;
  private startRing: ReturnType<typeof inst.add>;
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private lastConeCol = -1;

  constructor(private game: Game) {
    (game as any).gasStationTillHeist = this;
    this.gy = this.game.city?.heightAt?.(CX, CZ) ?? GY;
    this.group.name = 'gas-station-till-heist';
    this.game.gfx.scene.add(this.group);
    this.cone = new THREE.Mesh(
      new THREE.CircleGeometry(VIEW, 16, -Math.PI / 2 - HALF, HALF * 2).rotateX(-Math.PI / 2), this.coneMat);
    this.cone.position.set(POST.x, this.gy + 0.08, POST.z);
    this.cone.renderOrder = 1;
    this.group.add(this.cone);
    this.build();
    this.drawerBatch = inst.batch('box', 4, { owner: this.group });
    this.layoutDrawers();
    this.tillRing = inst.add('ring', { x: TILL.x, y: this.gy + 0.05, z: TILL.z, scale: 2.2, color: 0xffd23f, owner: this.group });
    this.startRing = inst.add('ring', { x: CX, y: this.gy + 0.05, z: -584, scale: 3, color: 0xffd23f, owner: this.group });
    this.makeAttendant();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.heist) this.endHeist(false, 'busted'); });
  }

  busy() { return this.heist; }

  private isOpen() { const h = this.game.gfx.timeOfDay; return h >= 20 || h < 2; }

  private part(list: THREE.BufferGeometry[], geo: THREE.BufferGeometry, x: number, y: number, z: number, ry = 0) {
    if (ry) geo.rotateY(ry);
    geo.translate(x, y, z);
    list.push(geo);
  }

  private build() {
    const y = this.gy;
    // forecourt pad, cabin, counter, pump row, canopy - merged per material
    const concrete: THREE.BufferGeometry[] = [], steel: THREE.BufferGeometry[][] = [[]], trim: THREE.BufferGeometry[] = [];
    const pumpXs = [600.5, 605, 609.5, 614];
    this.part(concrete, new THREE.BoxGeometry(24, 0.12, 18).toNonIndexed(), CX, y + 0.06, CZ - 1);
    // cabin (north wall) with till counter facing the pumps
    this.part(concrete, new THREE.BoxGeometry(10, 3.4, 0.5).toNonIndexed(), CX, y + 1.7, -594.2);
    this.part(concrete, new THREE.BoxGeometry(10, 0.4, 4.2).toNonIndexed(), CX, y + 3.6, -592.3);
    this.part(concrete, new THREE.BoxGeometry(7.4, 1.05, 1.1).toNonIndexed(), TILL.x, y + 0.53, TILL.z);
    this.part(concrete, new THREE.BoxGeometry(7.4, 0.12, 1.3).toNonIndexed(), TILL.x, y + 1.12, TILL.z);
    // pumps: body + hose post, repeated x4
    for (const px of pumpXs) {
      this.part(steel[0] ?? (steel[0] = []), new THREE.BoxGeometry(0.9, 1.45, 0.55).toNonIndexed(), px, y + 0.73, -586);
      this.part(steel[0], new THREE.BoxGeometry(1.1, 0.12, 0.7).toNonIndexed(), px, y + 1.5, -586);
      this.part(trim, new THREE.BoxGeometry(0.92, 0.22, 0.57).toNonIndexed(), px, y + 1.32, -586);
    }
    // canopy: 4 posts + roof over the pumps
    for (const px of [598.5, 603.5, 612.5, 617.5]) this.part(steel[0], new THREE.BoxGeometry(0.35, 4.6, 0.35).toNonIndexed(), px, y + 2.3, -586);
    this.part(steel[0], new THREE.BoxGeometry(21, 0.35, 5).toNonIndexed(), 608, y + 4.8, -586);
    this.part(trim, new THREE.BoxGeometry(21.2, 0.14, 5.2).toNonIndexed(), 608, y + 5.05, -586);
    const mk = (parts: THREE.BufferGeometry[], mat: THREE.Material) => {
      if (!parts.length) return;
      const geo = mergeGeometries(parts, false);
      parts.forEach((g) => g.dispose());
      if (!geo) return;
      const mesh = new THREE.Mesh(geo, mat);
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    };
    mk(concrete, mats.std({ color: 0x9aa0a6, roughness: 0.9 }));
    mk(steel[0], mats.std({ color: 0xd8dde2, roughness: 0.45, metalness: 0.55 }));
    mk(trim, mats.basic({ color: 0xff3d5a }));
    // dressing (PropKit, one line each) - kept off the road lanes
    props.add(this.group, 'neon', { x: CX, y: y + 2.6, z: -593.6, text: 'GAS', color: 0xff3d5a });
    props.add(this.group, 'gantry', { x: CX, z: -585, text: 'GAS', color: 0xffd23f });
    props.add(this.group, 'cones', { x: 599, z: -583, rotY: 0.2, color: 0xff6a1a });
    props.add(this.group, 'cones', { x: 617, z: -583, rotY: -0.15, color: 0xff6a1a });
    props.add(this.group, 'crates', { x: 602, z: -592.5, rotY: 0.3, color: 0x2fd8ff });
    props.add(this.group, 'barrels', { x: 614.5, z: -592.5, rotY: -0.2, color: 0xffd23f });
    props.add(this.group, 'floodlight', { x: 600, z: -590, rotY: 0.6, color: 0xffe6a3 });
    props.add(this.group, 'lamp', { x: 616, z: -590, color: 0xffe6a3 });
    props.add(this.group, 'lamp', { x: 608, z: -582, color: 0xffe6a3 });
  }

  private layoutDrawers() {
    for (let i = 0; i < 4; i++) {
      const open = i < this.drawers;
      _m.makeScale(open ? 0.02 : 0.85, open ? 0.02 : 0.55, 0.06);
      _m.setPosition(TILL.x - 2.6 + i * 1.73, this.gy + 0.55, TILL.z + 0.55);
      this.drawerBatch.setMatrixAt(i, _m);
      this.drawerBatch.handles[i]?.setColor(open ? 0x222222 : 0xffd23f);
    }
  }

  private makeAttendant() {
    const fb = new THREE.Group();
    const body: THREE.BufferGeometry[] = [];
    this.part(body, new THREE.BoxGeometry(0.55, 0.9, 0.3).toNonIndexed(), 0, 1.05, 0);
    this.part(body, new THREE.BoxGeometry(0.34, 0.34, 0.34).toNonIndexed(), 0, 1.72, 0);
    this.part(body, new THREE.BoxGeometry(0.6, 0.12, 0.32).toNonIndexed(), 0, 0.6, 0);
    const geo = mergeGeometries(body, false);
    body.forEach((g) => g.dispose());
    if (geo) {
      const mesh = new THREE.Mesh(geo, mats.std({ color: 0xff8c42, roughness: 0.8 }));
      mesh.castShadow = false;
      fb.add(mesh);
      fb.position.set(POST.x, this.gy, POST.z);
      this.group.add(fb);
      this.fallback = fb;
    }
    try {
      const m = new CharacterModel(MODELS.man);
      m.applyLook(randomLook('worker', false, () => 0.31));
      m.object.position.set(POST.x, this.gy, POST.z);
      m.whenReady.then(() => { if (!this.disposed) { m.play('idle', 0); this.fallback?.removeFromParent(); this.fallback = null; } }).catch(() => {});
      this.group.add(m.object);
      this.attendant = m;
    } catch { /* fallback mesh stays */ }
  }

  private async startHeist() {
    if (this.heist || !this.isOpen()) return;
    const d = (this.game as any).dialogue;
    if (d?.play) {
      try {
        const pick = await d.play([
          { who: 'Attendant', text: 'Pumps on the left, till on the right. Mind the cone of light.' },
          { who: 'player', text: 'What is in it for me?', choice: [{ label: 'Work the till', value: 'yes' }, { label: 'Not tonight', value: 'no' }] },
        ]);
        if (pick === 'no' || this.disposed || this.heist || !this.isOpen()) return;
      } catch { /* fall through and start */ }
    }
    this.heist = true; this.drawers = 0; this.timeLeft = DURATION;
    this.seenT = 0; this.heatT = 0; this.sightings = 0; this.seen = false;
    this.carT = 12 + Math.random() * 8; this.carYawT = 0; this.coneT = 0;
    this.layoutDrawers();
    this.game.hud.toast('TILL HEIST', 'Empty 4 drawers - stay out of the cone');
    this.game.bus.emit('mission', { kind: 'start', id: 'gas-station-till-heist', text: 'Empty the till' });
  }

  private endHeist(ok: boolean, why: string) {
    if (!this.heist) return;
    this.heist = false;
    this.setHud('');
    if (ok) {
      const pay = this.sightings === 0 ? PAY.heist : Math.round(PAY.heist * 0.6);
      this.game.bus.emit('cash', { amount: pay, reason: 'gas station till heist' });
      this.game.hud.toast('TILL EMPTY', `+${pay} dollars${this.sightings === 0 ? ' - clean' : ''}`);
      this.game.bus.emit('mission', { kind: 'pass', id: 'gas-station-till-heist' });
    } else {
      this.game.hud.toast('HEIST FAILED', why);
      this.game.bus.emit('mission', { kind: 'fail', id: 'gas-station-till-heist' });
    }
    this.layoutDrawers();
  }

  private spawnCar() {
    const px = [600.5, 605, 609.5, 614][Math.floor(Math.random() * 4)];
    const v = this.game.spawnVehicle('sedan', new THREE.Vector3(px, this.gy + 0.9, -583), Math.PI, 0xd8c25a);
    if (v) { v.input.handbrake = true; this.cars.push(v); }
    this.carYawT = 4;
    this.timeLeft -= 10; // a customer costs time: the attendant turns to serve them
    this.game.hud.toast('CUSTOMER', 'Attendant turned - 10 s lost');
  }

  private dropCars() {
    for (const c of this.cars) if (!c.destroyed && this.game.player.vehicle !== c) this.game.removeVehicle(c);
    this.cars.length = 0;
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    if (dx * dx + dz * dz > 300 * 300) { this.group.visible = false; this.setHud(''); return; }
    this.group.visible = true;
    const d = Math.min(dt, 0.05);
    this.open = this.isOpen();
    this.sweepT += d;
    // attendant yaw: sweeping cone, or face a customer car
    let yaw: number;
    if (this.carYawT > 0) {
      this.carYawT -= d;
      const c = this.cars[this.cars.length - 1];
      yaw = c ? Math.atan2(c.position.x - POST.x, c.position.z - POST.z) : Math.sin(this.sweepT * 0.45) * 0.85;
    } else yaw = Math.sin(this.sweepT * 0.45) * 0.85;
    const att = this.attendant?.object ?? this.fallback;
    if (att) { att.position.set(POST.x, this.gy, POST.z); att.rotation.y = yaw; }
    if (this.attendant && dx * dx + dz * dz < 120 * 120) this.attendant.update(d);
    this.cone.position.set(POST.x, this.gy + 0.08, POST.z);
    this.cone.rotation.y = yaw;
    const col = this.heist ? (this.seen ? 0xff4433 : 0xffc833) : 0x66ff99;
    if (col !== this.lastConeCol) { this.lastConeCol = col; this.coneMat.color.setHex(col); }
    this.tillRing.setVisible(this.heist || this.open);
    this.startRing.setVisible(!this.heist && this.open);
    if (this.open) this.game.frameBlips.push(this.blip);

    const p = this.game.player.position;
    const nearTill = (p.x - TILL.x) ** 2 + (p.z - TILL.z) ** 2 < 12.25;
    const nearStart = (p.x - CX) ** 2 + (p.z + 584) ** 2 < 36;

    if (!this.heist) {
      if (this.open && !this.game.player.vehicle && !this.game.dead && nearStart) {
        (this.game as any).interact?.offer({ id: 'gas-till-start', x: CX, y: this.gy + 1, z: -584, r: 5, priority: 3,
          label: 'Work the till - 4 drawers', act: () => void this.startHeist() });
        this.setHud('TILL HEIST - 20:00 to 02:00 - slip behind the pumps');
      } else this.setHud('');
      return;
    }

    // heist live
    this.timeLeft -= d;
    if (this.game.player.vehicle) { this.endHeist(false, 'on foot only'); return; }
    if (this.timeLeft <= 0) { this.endHeist(false, 'clock ran out'); return; }
    this.carT -= d;
    if (this.carT <= 0) { this.carT = 22 + Math.random() * 8; this.spawnCar(); }
    if (this.carYawT <= 0 && this.cars.length) this.dropCars();
    // sight cone, 10 Hz only in a heist
    this.coneT -= d;
    if (this.coneT <= 0) {
      this.coneT = 0.1;
      const ox = p.x - POST.x, oz = p.z - POST.z;
      const dist = Math.hypot(ox, oz);
      let off = Math.atan2(ox, oz) - yaw;
      off = Math.atan2(Math.sin(off), Math.cos(off));
      this.seen = dist < VIEW && Math.abs(off) < HALF &&
        los(this.game, _eye.set(POST.x, this.gy + 1.6, POST.z), _you.set(p.x, p.y + 0.6, p.z));
    }
    if (this.seen) {
      this.heatT += d;
      if (this.heatT >= 1) {
        this.heatT = 0; this.sightings++;
        this.game.wanted.addHeat(10);
        this.game.hud.toast('SPOTTED', 'Heat +10 - get out of the cone');
      }
    } else this.heatT = Math.max(0, this.heatT - d * 2);
    if (nearTill && !this.game.dead) {
      (this.game as any).interact?.offer({ id: 'gas-till-drawer', x: TILL.x, y: this.gy + 1, z: TILL.z, r: 3.5, priority: 4, hold: 1.4,
        label: `Crack drawer ${this.drawers + 1} of 4`, act: () => {
          if (this.seen) { this.game.hud.toast('SPOTTED', 'Heat +10 - wait for a blind gap'); this.game.wanted.addHeat(10); this.sightings++; return; }
          this.drawers++; this.layoutDrawers();
          if (this.drawers >= 4) this.endHeist(true, '');
          else this.game.hud.toast('DRAWER EMPTY', `${this.drawers} of 4`);
        } });
    }
    this.setHud(`TILL ${this.drawers}/4 - ${Math.ceil(Math.max(0, this.timeLeft))}s${this.seen ? ' - IN THE CONE!' : ''}`);
  }

  debug() {
    return { active: this.heist, visible: this.group.visible, open: this.open, drawers: this.drawers, seen: this.seen, timeLeft: Math.max(0, Math.ceil(this.timeLeft)) };
  }

  dispose() {
    this.disposed = true;
    this.heist = false;
    this.dropCars();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.coneMat.dispose();
    this.drawerBatch.dispose();
    this.tillRing.remove(); this.startRing.remove();
    this.hud?.remove();
    delete (this.game as any).gasStationTillHeist;
  }
}

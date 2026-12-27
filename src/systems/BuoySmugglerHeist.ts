import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { prop } from '../render/PropInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';

// Flat west quay at (-630, -120): dry ground, open water to the west (-x) from about -640.
// Buoys and the patrol boat float 30-100 m west of the stall (x -660 to -730, z -120).
const CX = -630, CZ = -120;
const STALL_X = -630, STALL_Z = -120;
const WATERLINE_X = -635;
const NEAR = 300;
const DURATION = 300; // 5 minutes
const GOAL = 4; // crates hidden behind the decoy
const OPEN_H = 20, CLOSE_H = 2; // 20:00-02:00
const _m4 = new THREE.Matrix4();
const _cRed = new THREE.Color(0xff4422);
const _cGold = new THREE.Color(0xffd23f);
const _cWood = new THREE.Color(0x8a6a40);
const _cHidden = new THREE.Color(0x3cdc5a);
const _cWhite = new THREE.Color(0xffffff);

interface Buoy { hx: number; hz: number; x: number; z: number; nearPatrol: boolean }
interface Crate { hx: number; hz: number; x: number; z: number; hidden: boolean }

export class BuoySmugglerHeist implements System {
  static anchor = { x: CX, z: CZ, r: 150 };
  private group = new THREE.Group();
  private boat = new THREE.Group();
  private buoys!: InstBatch;
  private beacons!: InstBatch;
  private cratesMesh!: InstBatch;
  private startRing!: InstHandle;
  private decoyRing!: InstHandle;
  private runCrates: THREE.Group | null = null;
  private myGeos: THREE.BufferGeometry[] = [];
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: STALL_X, z: STALL_Z, color: '#ff4422', size: 9 };
  private active = false;
  private disposed = false;
  private timeLeft = 0;
  private hiddenCount = 0;
  private buoysArr: Buoy[] = [];
  private cratesArr: Crate[] = [];
  private boatX = -695; private boatZ = -120; private boatYaw = 0; private wp = 0;
  private chase = -1; // buoy index the patrol is following, -1 = patrolling
  private investigate = 0;
  private tickAcc = 0;

  constructor(private game: Game) {
    (game as any).buoySmugglerHeist = this;
    this.group.name = 'buoy-smuggler-heist';
    game.gfx.scene.add(this.group);
    for (let i = 0; i < 5; i++) this.buoysArr.push({ hx: -660 - i * 17.5, hz: -120, x: -660 - i * 17.5, z: -120, nearPatrol: false });
    for (let i = 0; i < GOAL; i++) this.cratesArr.push({ hx: -622 + i * 3.2, hz: -112, x: -622 + i * 3.2, z: -112, hidden: false });
    this.buildDressing();
    this.buildBoat();
    this.buildBuoys();
    this.buildCrates();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.stop(false); });
  }

  private yAt(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* flat fallback */ }
    return 2.9;
  }
  private waterAt(x: number, z: number): number {
    try { const y = this.game.city.waterLevel(x, z); if (y !== null && Number.isFinite(y)) return y; } catch { /* sea fallback */ }
    return 0;
  }
  private isWater(x: number, z: number): boolean {
    try { return this.game.city.isWater(x, z); } catch { return false; }
  }
  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= OPEN_H || h < CLOSE_H; }

  private buildDressing() {
    // At rest: only a BUOY sign + 2.5 m ring on the quay. Crates appear only
    // while a run is live; buoys and the patrol boat stay in the sea.
    props.add(this.group, 'sign', { x: STALL_X, y: this.yAt(STALL_X, STALL_Z), z: STALL_Z, rotY: -Math.PI / 2, text: 'BUOY', color: 0xb8622a });
    this.runCrates = props.add(this.group, 'crates', { x: STALL_X + 8, y: this.yAt(STALL_X + 8, STALL_Z + 4), z: STALL_Z + 4, rotY: 0.4 });
    this.runCrates.visible = false;
    this.startRing = inst.add('ring', { x: STALL_X, y: this.yAt(STALL_X, STALL_Z) + 0.1, z: STALL_Z, scale: 2.5, color: 0xb8622a, owner: this.group });
    this.decoyRing = inst.add('ring', { x: -695, y: this.waterAt(-695, -120) + 0.3, z: -120, scale: 4, color: 0xffd23f, owner: this.group, visible: false });
  }

  private buildBoat() {
    const parts: THREE.BufferGeometry[] = [];
    const hull = new THREE.BoxGeometry(4.4, 0.8, 1.9).toNonIndexed(); hull.translate(0, 0.4, 0); parts.push(hull);
    const bow = new THREE.BoxGeometry(1.2, 0.7, 1.4).toNonIndexed(); bow.rotateY(0.5); bow.translate(2.6, 0.35, 0); parts.push(bow);
    const cabin = new THREE.BoxGeometry(1.8, 1.1, 1.5).toNonIndexed(); cabin.translate(-0.4, 1.35, 0); parts.push(cabin);
    const mast = new THREE.CylinderGeometry(0.07, 0.07, 2, 6).toNonIndexed(); mast.translate(-0.4, 3, 0); parts.push(mast);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.myGeos.push(geo);
    const mesh = new THREE.Mesh(geo, mats.std({ color: 0x1d4a5e, roughness: 0.55, metalness: 0.3 }));
    mesh.castShadow = false;
    this.boat.add(mesh);
    this.boat.name = 'patrol-boat';
    this.boat.position.set(this.boatX, this.waterAt(this.boatX, this.boatZ), this.boatZ);
    this.group.add(this.boat);
  }

  private buildBuoys() {
    this.buoys = inst.batch('sphere', 5, { owner: this.group });
    this.beacons = inst.batch('orb', 5, { owner: this.group });
    for (let i = 0; i < 5; i++) {
      _m4.makeScale(1.15, 0.9, 1.15); _m4.setPosition(this.buoysArr[i].x, this.waterAt(this.buoysArr[i].x, this.buoysArr[i].z) + 0.25, this.buoysArr[i].z);
      this.buoys.setMatrixAt(i, _m4);
      this.buoys.setColorAt(i, _cRed);
      _m4.makeScale(0.28, 0.28, 0.28); _m4.setPosition(this.buoysArr[i].x, this.waterAt(this.buoysArr[i].x, this.buoysArr[i].z) + 1.25, this.buoysArr[i].z);
      this.beacons.setMatrixAt(i, _m4);
      this.beacons.setColorAt(i, _cRed);
    }
  }

  private buildCrates() {
    this.cratesMesh = inst.batch(prop('crateUnit'), GOAL, { owner: this.group });
    this.cratesMesh.visible = false;
    for (let i = 0; i < GOAL; i++) {
      _m4.makeScale(1.2, 1.2, 1.2); _m4.setPosition(this.cratesArr[i].x, this.yAt(this.cratesArr[i].x, this.cratesArr[i].z) + 0.6, this.cratesArr[i].z);
      this.cratesMesh.setMatrixAt(i, _m4);
      this.cratesMesh.setColorAt(i, _cWood);
    }
  }

  start() {
    if (this.active || this.disposed || !this.open()) return;
    this.active = true;
    this.timeLeft = DURATION;
    this.hiddenCount = 0;
    this.chase = -1; this.investigate = 0; this.tickAcc = 0;
    for (const b of this.buoysArr) { b.x = b.hx; b.z = b.hz; b.nearPatrol = false; }
    for (const c of this.cratesArr) { c.x = c.hx; c.z = c.hz; c.hidden = false; }
    this.refreshBuoys(); this.refreshCrates();
    this.cratesMesh.visible = true; if (this.runCrates) this.runCrates.visible = true;
    this.boatX = -695; this.boatZ = -120; this.wp = 0;
    this.game.hud.toast('BUOY HEIST', 'Move a buoy to decoy the patrol, then hide 4 crates');
    this.game.bus.emit('mission', { kind: 'start', id: 'buoy-smuggler-heist', text: 'Hide 4 crates behind the decoy buoy' });
  }

  stop(win = false) {
    if (!this.active) return;
    this.active = false;
    this.chase = -1; this.investigate = 0;
    this.setHud('');
    this.decoyRing.setVisible(false);
    this.cratesMesh.visible = false; if (this.runCrates) this.runCrates.visible = false;
    for (const c of this.cratesArr) { c.x = c.hx; c.z = c.hz; c.hidden = false; }
    this.refreshCrates();
    if (win) {
      this.game.bus.emit('cash', { amount: PAY.heist, reason: 'buoy smuggler heist' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'buoy-smuggler-heist' });
      this.game.hud.toast('CRATES HIDDEN', `+${PAY.heist} dollars`);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(STALL_X, 1, STALL_Z) });
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'buoy-smuggler-heist' });
      this.game.hud.toast('HEIST BLOWN', `${this.hiddenCount} of ${GOAL} crates hidden`);
    }
  }

  private refreshBuoys() {
    for (let i = 0; i < this.buoysArr.length; i++) {
      const b = this.buoysArr[i], wy = this.waterAt(b.x, b.z);
      _m4.makeScale(1.15, 0.9, 1.15); _m4.setPosition(b.x, wy + 0.25, b.z);
      this.buoys.setMatrixAt(i, _m4);
      _m4.makeScale(0.28, 0.28, 0.28); _m4.setPosition(b.x, wy + 1.25, b.z);
      this.beacons.setMatrixAt(i, _m4);
    }
  }

  private refreshCrates() {
    for (let i = 0; i < this.cratesArr.length; i++) {
      const c = this.cratesArr[i];
      _m4.makeScale(1.2, 1.2, 1.2); _m4.setPosition(c.x, this.yAt(c.x, c.z) + 0.6, c.z);
      this.cratesMesh.setMatrixAt(i, _m4);
      this.cratesMesh.setColorAt(i, c.hidden ? _cHidden : _cWood);
    }
  }

  private shiftBuoy(i: number) {
    if (!this.active) return;
    const b = this.buoysArr[i];
    if (b.nearPatrol) { // patrol is on this buoy
      try { this.game.wanted?.addHeat?.(10); } catch { /* wanted optional */ }
      this.game.hud.toast('PATROL ON THE BUOY', 'Heat rising - 10 heat');
    }
    // Push the buoy along the water, staying over open water.
    const tries: Array<[number, number]> = [[b.x + 11, b.z], [b.x - 11, b.z], [b.x, b.z - 8], [b.x, b.z + 6], [b.hx, b.hz]];
    for (const [nx, nz] of tries) {
      if (nx >= -730 && nx <= -660 && nz >= -160 && nz <= -80 && this.isWater(nx, nz)) { b.x = nx; b.z = nz; break; }
    }
    this.chase = i; this.investigate = 0;
    this.decoyRing.set(b.x, this.waterAt(b.x, b.z) + 0.3, b.z, 4);
    this.decoyRing.setVisible(true);
    this.refreshBuoys();
    this.game.hud.toast('BUOY MOVED', 'The patrol is chasing it - hide crates now');
  }

  private hideCrate(i: number) {
    if (!this.active || this.cratesArr[i].hidden) return;
    const c = this.cratesArr[i];
    const decoyed = this.chase >= 0 && this.investigate <= 0;
    const patrolNear = Math.hypot(this.boatX - c.x, this.boatZ - c.z) < 35;
    c.x = -614 + i * 3.2; c.z = -128; c.hidden = true;
    this.hiddenCount++;
    this.refreshCrates();
    if (!decoyed && patrolNear) {
      this.timeLeft = Math.max(1, this.timeLeft - 10);
      this.game.hud.toast('VISIBLE SHIFT', 'The patrol saw it - 10 seconds lost');
    } else {
      this.game.hud.toast('CRATE HIDDEN', `${this.hiddenCount} of ${GOAL} behind the decoy`);
    }
    if (this.hiddenCount >= GOAL) this.stop(true);
  }

  // 1 Hz only while a heist runs: patrol proximity cache + arrival / investigate.
  private tick() {
    for (const b of this.buoysArr) b.nearPatrol = Math.hypot(this.boatX - b.x, this.boatZ - b.z) < 12;
    if (this.chase >= 0 && this.investigate <= 0) {
      const b = this.buoysArr[this.chase];
      if (Math.hypot(this.boatX - b.x, this.boatZ - b.z) < 4.5) {
        this.investigate = 4;
        this.game.hud.toast('PATROL AT THE BUOY', 'It found a marker - move another buoy');
      }
    }
    if (this.investigate > 0) {
      this.investigate -= 1;
      if (this.investigate <= 0) {
        this.chase = -1;
        this.decoyRing.setVisible(false);
        this.wp = 0;
      }
    }
  }

  private moveBoat(dt: number) {
    let tx = -695, tz = -120;
    if (this.chase >= 0 && this.investigate <= 0) { tx = this.buoysArr[this.chase].x; tz = this.buoysArr[this.chase].z; }
    else if (this.investigate > 0) { tx = this.buoysArr[this.chase].x; tz = this.buoysArr[this.chase].z; }
    else {
      const wps: Array<[number, number]> = [[-715, -150], [-670, -90], [-720, -90], [-670, -150]];
      tx = wps[this.wp][0]; tz = wps[this.wp][1];
      if (Math.hypot(this.boatX - tx, this.boatZ - tz) < 3) this.wp = (this.wp + 1) % wps.length;
    }
    const dx = tx - this.boatX, dz = tz - this.boatZ, d = Math.hypot(dx, dz);
    if (d > 0.5) {
      const speed = this.chase >= 0 ? 5.5 : 3;
      this.boatX += (dx / d) * speed * dt; this.boatZ += (dz / d) * speed * dt;
      this.boatYaw = Math.atan2(dx, dz);
    }
    this.boat.position.set(this.boatX, this.waterAt(this.boatX, this.boatZ) + Math.sin(this.game.time * 1.4) * 0.08, this.boatZ);
    this.boat.rotation.y = this.boatYaw;
    this.boat.rotation.z = Math.sin(this.game.time * 1.1) * 0.02;
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) return;
    const p = this.game.player?.position;
    if (!p || this.game.dead) return;
    const d = Math.min(dt, 0.05);
    if (this.active) {
      this.timeLeft -= d;
      if (this.timeLeft <= 0) { this.stop(false); return; }
      this.tickAcc += d;
      if (this.tickAcc >= 1) { this.tickAcc = 0; this.tick(); }
      this.moveBoat(d);
      this.setHud(`CRATES ${this.hiddenCount}/${GOAL} - ${Math.ceil(this.timeLeft)}s - ${this.chase >= 0 ? 'PATROL DECOYED' : 'MOVE A BUOY'}`);
      // Buoy offers from the quay waterline, facing west (-x) out to each buoy.
      for (let i = 0; i < this.buoysArr.length; i++) {
        const b = this.buoysArr[i];
        if (Math.abs(p.x - WATERLINE_X) < 9 && Math.abs(p.z - b.z) < 9) {
          (this.game as any).interact?.offer({
            id: `buoy-shift-${i}`, x: WATERLINE_X, y: 1, z: b.z, r: 9, priority: 4, vehicleOk: true,
            label: `Shift buoy ${i + 1} - decoy the patrol`,
            act: () => this.shiftBuoy(i),
          });
        }
      }
      for (let i = 0; i < GOAL; i++) {
        const c = this.cratesArr[i];
        if (!c.hidden && Math.hypot(p.x - c.x, p.z - c.z) < 5) {
          (this.game as any).interact?.offer({
            id: `buoy-crate-${i}`, x: c.x, y: 1, z: c.z, r: 5, priority: 4, vehicleOk: true,
            label: `Hide crate ${i + 1} behind the decoy`,
            act: () => this.hideCrate(i),
          });
        }
      }
      if (Math.hypot(p.x - STALL_X, p.z - STALL_Z) < 7) {
        (this.game as any).interact?.offer({
          id: 'buoy-heist-abandon', x: STALL_X, y: 1, z: STALL_Z, r: 7, priority: 2, vehicleOk: true,
          label: 'Abandon the heist',
          act: () => this.stop(false),
        });
      }
      this.game.frameBlips.push(this.blip);
      return;
    }
    // Idle: blip + start offer when open, patrol still putters on the water.
    this.moveBoat(d);
    this.setHud('');
    if (this.open() && Math.hypot(p.x - STALL_X, p.z - STALL_Z) < 7) {
      this.game.frameBlips.push(this.blip);
      (this.game as any).interact?.offer({
        id: 'buoy-heist-start', x: STALL_X, y: 1, z: STALL_Z, r: 7, priority: 3, vehicleOk: true,
        label: `Start buoy heist - hide ${GOAL} crates for ${PAY.heist} dollars`,
        act: () => this.start(),
      });
    }
  }

  busy(): boolean { return this.active; }

  debug() {
    return {
      active: this.active, visible: this.group.visible, hidden: this.hiddenCount,
      timeLeft: Math.max(0, Math.ceil(this.timeLeft)), chase: this.chase,
      open: this.open(), water: this.isWater(-695, -120),
    };
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.buoys?.dispose();
    this.beacons?.dispose();
    this.cratesMesh?.dispose();
    this.startRing?.remove();
    this.decoyRing?.remove();
    this.hud?.remove();
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    this.myGeos.length = 0;
    delete (this.game as any).buoySmugglerHeist;
  }
}

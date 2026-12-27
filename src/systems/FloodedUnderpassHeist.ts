import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { los } from '../ai/Cover';
import { PAY } from './Bank';
import { Getaway } from './Getaway';
import { props } from '../render/PropKit';

const CX = 82, CZ = -82;
const NEAR = 260;
const X0 = 71, X1 = 93, Z0 = -108, Z1 = -54;
const ENTRY_X = 70, ENTRY_Z = -94;
const LOCK_X = 89, LOCK_Z = -80, LOCK_Y = 2.4;
const VIEW = 14, HALF = 0.55;
const HEIST_S = 240, RISE_EVERY = 20, RISE_M = 0.5, FLOOD_Y = 2.2, WAIST_Y = 0.9;

const _eye = new THREE.Vector3();
const _you = new THREE.Vector3();

interface Guard {
  model: CharacterModel;
  x: number; z: number; yaw: number;
  ax: number; az: number; bx: number; bz: number;
  phase: number; pause: number; alert: number; seeT: number; cool: number;
  cone: THREE.Mesh; mat: THREE.MeshBasicMaterial;
}

export class FloodedUnderpassHeist implements System {
  static anchor = { x: CX, z: CZ, r: 130 };
  private game: Game;
  private group = new THREE.Group();
  private readonly set = new THREE.Group();
  private disposed = false;
  private active = false;
  private timeLeft = 0;
  private water = 0.15;
  private riseAcc = 0;
  private hzAcc = 0;
  private waistCool = 0;
  private lockerMat = mats.unique({ color: 0x8a6a28, roughness: 0.35, metalness: 0.8, emissive: 0xffc832, emissiveIntensity: 0.35 });
  private waterMat = mats.uniqueBasic({ color: 0x1e6f9e, transparent: true, opacity: 0.68, depthWrite: false });
  private waterMesh!: THREE.Mesh;
  private guards: Guard[] = [];
  private ring!: InstHandle;
  private lampHandles: InstHandle[] = [];
  private blip: Blip = { x: ENTRY_X, z: ENTRY_Z, color: '#39c2ff', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private myMats: THREE.Material[] = [];

  private getaway: Getaway;
  constructor(game: Game) {
    this.getaway = new Getaway(game, [[136, -110, 'the barber\'s stairs'], [93, -205, 'the garden gate'], [136, -235, 'the old phone box']], 110, 'locker box');
    this.game = game;
    (game as any).floodedUnderpassHeist = this;
    this.group.name = 'flooded-underpass-heist';
    this.group.add(this.set);
    game.gfx.scene.add(this.group);
    this.myMats.push(this.lockerMat, this.waterMat);
    this.buildStructure();
    this.buildWater();
    this.buildLocker();
    this.buildLamps();
    // At rest: only this FLOOD sign and the one ring on the pavement north of
    // z=-82 (12 m off both roads); structure, water, locker and guards stay
    // in this.set, hidden until a heist is live.
    props.add(this.group, 'sign', { x: ENTRY_X, z: ENTRY_Z, rotY: Math.PI / 2, text: 'FLOOD', color: 0x39c2ff });
    this.ring = inst.add('ring', { x: ENTRY_X, y: 0.06, z: ENTRY_Z, scale: 2.4, color: 0x39c2ff, owner: this.group });
    this.buildGuards();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#8fd8ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.end(false, 'You went down'); });
    this.set.visible = false;
  }

  private box(parts: THREE.BufferGeometry[], w: number, h: number, d: number, x: number, y: number, z: number) {
    const g = new THREE.BoxGeometry(w, h, d);
    g.translate(x, y, z);
    parts.push(g);
  }

  private buildStructure() {
    const parts: THREE.BufferGeometry[] = [];
    this.box(parts, 22, 0.3, 54, CX, 0.15, CZ); // floor
    this.box(parts, 1.2, 5.2, 54, X0, 2.6, CZ); // west wall
    this.box(parts, 1.2, 5.2, 54, X1, 2.6, CZ); // east wall
    this.box(parts, 22, 0.8, 34, CX, 5.4, -83); // roof over the middle
    this.box(parts, 22, 0.8, 1.4, CX, 5.4, -100); // north lip
    this.box(parts, 22, 0.8, 1.4, CX, 5.4, -66); // south lip
    for (let i = 0; i < 4; i++) {
      const z = -102 + i * 12;
      this.box(parts, 1.1, 5.2, 1.1, X0 + 1.2, 2.6, z);
      this.box(parts, 1.1, 5.2, 1.1, X1 - 1.2, 2.6, z);
    }
    // ledge for the locker, on the east wall
    this.box(parts, 4.4, 0.35, 6, LOCK_X, LOCK_Y - 0.18, LOCK_Z);
    this.box(parts, 4.4, 2.1, 0.5, LOCK_X, 1.05, LOCK_Z + 3.1);
    // cover: crates and a wrecked barrier the player can slip behind
    this.box(parts, 1.3, 1.3, 1.3, 76, 0.65, -72);
    this.box(parts, 1.3, 1.3, 1.3, 77.4, 0.65, -72.8);
    this.box(parts, 1.2, 1.2, 1.2, 77, 1.9, -72.4);
    this.box(parts, 2.2, 1, 1, 87, 0.5, -94);
    this.box(parts, 1.1, 1.1, 1.1, 76.5, 0.55, -96);
    this.box(parts, 0.9, 0.9, 0.9, 87.5, 0.45, -63);
    const geo = mergeGeometries(parts.map((p) => p.toNonIndexed()), false);
    parts.forEach((p) => p.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ color: 0x767d85, roughness: 0.85 }));
    mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false;
    mesh.updateMatrix();
    mesh.userData.noBatch = true;
    this.set.add(mesh);
  }

  private buildWater() {
    const geo = new THREE.PlaneGeometry(21.6, 53.6);
    this.waterMesh = new THREE.Mesh(geo, this.waterMat);
    this.waterMesh.rotation.x = -Math.PI / 2;
    this.waterMesh.position.set(CX, this.water, CZ);
    this.waterMesh.renderOrder = 2;
    this.waterMesh.userData.noBatch = true;
    this.set.add(this.waterMesh);
  }

  private buildLocker() {
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(1.5, 1.05, 0.85), this.lockerMat);
    mesh.position.set(LOCK_X, LOCK_Y + 0.55, LOCK_Z);
    mesh.userData.noBatch = true;
    this.set.add(mesh);
  }

  private buildLamps() {
    for (let i = 0; i < 3; i++) {
      const h = inst.add('orb', { x: CX, y: 4.7, z: -96 + i * 13, scale: 0.45, color: 0xffd98a, owner: this.set });
      this.lampHandles.push(h);
    }
  }

  private buildGuards() {
    // Local guard peds (R9): game.pedestrians is untyped and may be streamed out, so never depend on it.
    const spots: Array<[number, number, number, number, number, number]> = [
      [78, -70, 86, -96, 0, 1],
      [86, -96, 78, -72, 0.7, -1],
      [82, -108, 82, -58, 1.4, 1],
    ];
    for (let i = 0; i < spots.length; i++) {
      const [ax, az, bx, bz, phase, dir] = spots[i];
      const model = new CharacterModel(MODELS[i % 2 ? 'woman' : 'man']);
      model.applyLook(randomLook('worker', i % 2 === 1, () => 0.31 + i * 0.17));
      model.object.position.set(ax, 0, az);
      model.whenReady.then(() => { if (!this.disposed) model.play('idle', 0); }).catch(() => {});
      this.set.add(model.object);
      const mat = mats.uniqueBasic({ color: 0x66ff99, transparent: true, opacity: 0.22, depthWrite: false, side: THREE.DoubleSide });
      this.myMats.push(mat);
      const geo = new THREE.CircleGeometry(VIEW, 14, -Math.PI / 2 - HALF, HALF * 2).rotateX(-Math.PI / 2);
      const cone = new THREE.Mesh(geo, mat);
      cone.position.set(ax, 0.08, az);
      cone.userData.noBatch = true;
      cone.renderOrder = 1;
      this.set.add(cone);
      this.guards.push({ model, x: ax, z: az, yaw: phase, ax, az, bx, bz, phase: phase + dir * 0.001, pause: 0, alert: 0, seeT: 0, cool: 0, cone, mat });
    }
  }

  busy(): boolean { return this.active; }

  start() {
    this.set.visible = true;
    if (this.active || this.disposed) return;
    this.active = true;
    this.timeLeft = HEIST_S;
    this.water = 0.15;
    this.riseAcc = 0;
    this.hzAcc = 0;
    this.waistCool = 0;
    this.lockerMat.emissiveIntensity = 0.9;
    for (const g of this.guards) { g.alert = 0; g.cool = 0; }
    this.setLamps(0x223344);
    this.game.bus.emit('mission', { kind: 'start', id: 'flooded-underpass-heist', text: 'Flooded underpass: reach the locker before the water' });
    this.game.hud.toast('FLOOD INBOUND', 'Water rises 0.5 m every 20 s - grab the locker');
    (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 2, CZ) });
  }

  stop() { if (this.active) this.end(false, 'Heist called off'); }

  private end(win: boolean, reason: string) {
    if (!this.active) return;
    this.getaway.stop();
    this.active = false;
    this.set.visible = false;
    this.water = 0.15;
    this.riseAcc = 0;
    this.lockerMat.emissiveIntensity = 0.35;
    this.setLamps(0xffd98a);
    this.setHud('');
    this.game.bus.emit('mission', { kind: win ? 'pass' : 'fail', id: 'flooded-underpass-heist' });
    if (win) this.game.hud.toast('LOCKER CRACKED', `+${PAY.heist} dollars`);
    else if (reason) this.game.hud.toast('HEIST FAILED', reason);
  }

  private openLocker() {
    if (!this.active) return;
    try { this.game.wanted?.addHeat?.(30); } catch { /* heat optional */ }
{ this.set.visible = false; this.setHud(''); this.getaway.start(() => { this.game.bus.emit('cash', { amount: PAY.heist, reason: 'underpass locker' }); this.end(true, ''); }, () => this.end(false, 'The getaway failed')); }  }

  private setLamps(color: number) {
    for (const h of this.lampHandles) h.setColor(color);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private isNight(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= 22 || h < 3;
  }

  private near(x: number, z: number, r: number): boolean {
    const p = this.game.player.position;
    return (p.x - x) * (p.x - x) + (p.z - z) * (p.z - z) < r * r;
  }

  private stepGuard(g: Guard, d: number) {
    g.cool = Math.max(0, g.cool - d);
    const tx = g.x, tz = g.z;
    if (g.pause > 0) {
      g.pause -= d;
      g.yaw = Math.atan2(g.bx - g.x, g.bz - g.z) + Math.sin(this.game.time * 0.8 + g.phase) * 1.1;
    } else {
      const dx = g.bx - g.x, dz = g.bz - g.z;
      const dist = Math.hypot(dx, dz);
      if (dist < 0.6) {
        const tmpX = g.ax; g.ax = g.bx; g.bx = tmpX;
        const tmpZ = g.az; g.az = g.bz; g.bz = tmpZ;
        g.pause = 2.5;
      } else {
        const sp = 1.25;
        g.x += (dx / dist) * sp * d;
        g.z += (dz / dist) * sp * d;
        g.yaw = Math.atan2(dx, dz) + Math.sin(this.game.time * 1.4 + g.phase) * 0.25;
      }
    }
    g.model.object.position.set(g.x, 0, g.z);
    g.model.object.rotation.y = g.yaw;
    try { g.model.locomote(g.pause > 0 ? 0 : 1.25); } catch { /* clip optional */ }
    g.model.update(d);
    g.cone.position.set(g.x, 0.08, g.z);
    g.cone.rotation.y = g.yaw;
    if (!this.active) { g.alert = Math.max(0, g.alert - d); this.paintCone(g); return; }
    // Sight check 5 Hz, close-spot heat per spec.
    g.seeT -= d;
    if (g.seeT <= 0) {
      g.seeT = 0.2;
      const p = this.game.player.position;
      const dx = p.x - g.x, dz = p.z - g.z;
      const dist = Math.hypot(dx, dz);
      let off = Math.atan2(dx, dz) - g.yaw;
      off = Math.atan2(Math.sin(off), Math.cos(off));
      const inCone = dist < VIEW && Math.abs(off) < HALF;
      const seen = inCone && los(this.game, _eye.set(g.x, 1.6, g.z), _you.set(p.x, p.y + 0.6, p.z));
      if (seen && dist < 4 && g.cool <= 0) {
        g.cool = 8;
        g.alert = 1;
        try { this.game.wanted.addHeat(50); } catch { /* heat optional */ }
        this.game.hud.toast('SPOTTED', '+50 heat - break line of sight');
        (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.5, position: new THREE.Vector3(g.x, 1.5, g.z) });
      }
      g.alert = seen ? Math.min(1, g.alert + d * 3) : Math.max(0, g.alert - d * 2);
    }
    this.paintCone(g);
    void tx; void tz;
  }

  private paintCone(g: Guard) {
    const c = g.alert > 0.6 ? 0xff4433 : g.alert > 0.05 ? 0xffc833 : 0x66ff99;
    g.mat.color.setHex(c);
  }

  update(dt: number) {
    if (this.getaway.tick(dt)) return;
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const nearCam = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = nearCam;
    if (!nearCam) return;
    const p = this.game.player.position;
    const onFoot = !this.game.player.vehicle && !this.game.dead;

    // One blip: locker while live, entrance while open.
    this.blip.x = this.active ? LOCK_X : ENTRY_X;
    this.blip.z = this.active ? LOCK_Z : ENTRY_Z;
    if ((this.active || this.isNight()) && (p.x - CX) * (p.x - CX) + (p.z - CZ) * (p.z - CZ) < 150 * 150) this.game.frameBlips.push(this.blip);

    // Offers, on foot only.
    const inter = (this.game as any).interact;
    if (inter && typeof inter.offer === 'function' && onFoot) {
      if (!this.active && this.isNight() && this.near(ENTRY_X, ENTRY_Z, 4.5)) {
        inter.offer({ id: 'flooded-underpass-start', x: ENTRY_X, y: 1, z: ENTRY_Z, r: 4.5, priority: 5, label: `Flood the underpass - steal ${PAY.heist} dollars`, act: () => this.start() });
      } else if (this.active && this.near(LOCK_X, LOCK_Z, 3.6)) {
        inter.offer({ id: 'flooded-underpass-locker', x: LOCK_X, y: LOCK_Y, z: LOCK_Z, r: 3.6, priority: 6, hold: 2.5, label: `Crack the locker - ${PAY.heist} dollars`, act: () => this.openLocker() });
      }
    }

    for (const g of this.guards) this.stepGuard(g, d);

    if (this.active) {
      this.timeLeft -= d;
      if (this.timeLeft <= 0) { this.end(false, 'Ran out of time'); return; }
      if (this.game.player.vehicle) { this.end(false, 'Get out of the vehicle'); return; }
      // 1 Hz: rising water + waist-deep penalty.
      this.hzAcc += d;
      if (this.hzAcc >= 1) {
        this.hzAcc = 0;
        this.riseAcc += 1;
        if (this.riseAcc >= RISE_EVERY) {
          this.riseAcc = 0;
          this.water = Math.min(2.6, this.water + RISE_M);
          this.game.hud.toast('WATER RISING', `Depth ${this.water.toFixed(1)} m`);
        }
        if (p.x > X0 && p.x < X1 && p.z > Z0 && p.z < Z1 && this.water > WAIST_Y && this.waistCool <= 0) {
          this.waistCool = 10;
          this.timeLeft = Math.max(0, this.timeLeft - 10);
          this.game.hud.toast('WAIST DEEP', '-10 seconds - climb out or hurry');
        }
        if (this.water >= FLOOD_Y) { this.end(false, 'The water reached the locker'); return; }
      }
      this.waistCool = Math.max(0, this.waistCool - d);
      this.waterMesh.position.y = this.water;
      this.setHud(`UNDERPASS ${Math.ceil(this.timeLeft)}s - WATER ${this.water.toFixed(1)}m - LOCKER ${Math.max(0, FLOOD_Y - this.water).toFixed(1)}m TO FLOOD`);
    } else {
      if (this.waterMesh.position.y !== 0.15) this.waterMesh.position.y = 0.15;
      this.setHud(onFoot && this.isNight() && this.near(ENTRY_X, ENTRY_Z, 6) ? 'Flooded underpass: heist open 22:00-03:00' : '');
    }
  }

  debug() {
    return { active: this.active, visible: this.group.visible, water: Math.round(this.water * 10) / 10, timeLeft: Math.ceil(this.timeLeft), guards: this.guards.length };
  }

  dispose() {
    this.getaway.dispose();
    this.disposed = true;
    this.active = false;
    this.set.visible = false;
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    for (const mat of this.myMats) mat.dispose();
    this.ring.remove();
    for (const h of this.lampHandles) h.remove();
    this.lampHandles.length = 0;
    this.setHud('');
    this.hud?.remove();
    this.hud = null;
    delete (this.game as any).floodedUnderpassHeist;
  }
}

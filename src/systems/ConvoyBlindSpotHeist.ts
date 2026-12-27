import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { prop } from '../render/PropInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import type { Vehicle } from '../entities/Vehicle';
import { los } from '../ai/Cover';

const CX = 339, CZ = 140;
const TX = 355, TZ = 143.5; // parked truck, facing east (+x)
const DX = 359.4, DZ = 142.2; // driver, just ahead-left of the cab
const BX = 355, BZ = 147.2; // blind spot: right (+z) side of the truck
const SX = 349, SZ = 151; // sidewalk dressing, 13 m off the z = 164 road and 21 m off the x = 328 road
const VIEW = 13, HALF = 0.6;
const RUN_SECS = 75;
const NEED = 4;
const _m = new THREE.Matrix4();
const _eye = new THREE.Vector3();
const _you = new THREE.Vector3();
const _col = new THREE.Color();

function flatTint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.index ? g.toNonIndexed() : g;
  n.deleteAttribute('uv');
  const c = new THREE.Color(hex);
  const a = new Float32Array(n.getAttribute('position').count * 3);
  for (let i = 0; i < a.length; i += 3) { a[i] = c.r; a[i + 1] = c.g; a[i + 2] = c.b; }
  n.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return n;
}

export class ConvoyBlindSpotHeist implements System {
  static anchor = { x: CX, z: CZ, r: 140 };
  private group = new THREE.Group();
  private truck: Vehicle | null = null;
  private fallbackTruck: THREE.Mesh | null = null;
  private driver: CharacterModel;
  private crates!: InstBatch;
  private ring!: InstHandle;
  private cone: THREE.Mesh;
  private coneMat = mats.uniqueBasic({ color: 0x66ff99, transparent: true, opacity: 0.25, depthWrite: false });
  private blip: Blip = { x: TX, z: TZ, color: '#ffcf3f', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private loaded = 0;
  private timeLeft = RUN_SECS;
  private yaw = Math.PI / 2;
  private phase = 0;
  private phaseT = 0;
  private cycle = 0;
  private seeT = 0;
  private spotCd = 0;
  private alert = 0;
  private lastCone = -1;
  private geoToDispose: THREE.BufferGeometry[] = [];
  private propGroups: THREE.Object3D[] = [];

  constructor(private game: Game) {
    (game as any).convoyBlindSpotHeist = this;
    this.group.name = 'convoy-blind-spot-heist';
    game.gfx.scene.add(this.group);
    this.driver = new CharacterModel(MODELS.man);
    this.driver.applyLook(randomLook('worker', false, () => 0.31));
    this.driver.object.position.set(DX, 0, DZ);
    this.driver.object.rotation.y = this.yaw;
    this.driver.whenReady.then(() => { if (!this.disposed) this.driver.play('idle', 0); }).catch(() => {});
    this.group.add(this.driver.object);
    this.cone = new THREE.Mesh(new THREE.CircleGeometry(VIEW, 16, -Math.PI / 2 - HALF, HALF * 2).rotateX(-Math.PI / 2), this.coneMat);
    this.cone.position.set(DX, 0.08, DZ);
    this.cone.rotation.y = this.yaw;
    this.cone.renderOrder = 1;
    this.group.add(this.cone);
    this.build();
    this.ensureTruck();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed) this.end(false); });
  }

  private p(kind: Parameters<typeof props.add>[1], o: Parameters<typeof props.add>[2]) {
    this.propGroups.push(props.add(this.group, kind, o));
  }
  private freePropGeos() {
    const seen = new Set<THREE.BufferGeometry>();
    for (const g of this.propGroups) g.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh && m.geometry && !seen.has(m.geometry)) { seen.add(m.geometry); m.geometry.dispose(); }
    });
    this.propGroups.length = 0;
  }
  private build() {
    this.p('crates', { x: SX - 2, z: SZ, rotY: Math.PI, color: 0xb07a3a });
    this.p('pallets', { x: SX + 3.5, z: SZ + 0.4, rotY: -0.3, color: 0x8a5a3a });
    this.p('lamp', { x: 363, z: SZ, color: 0xffcf3f });
    this.p('neon', { x: 355, y: 4.2, z: SZ, rotY: Math.PI, text: 'BLIND', color: 0xff3355 });
    this.p('bench', { x: 363.5, z: SZ, rotY: Math.PI });
    this.p('barrier', { x: SX + 1.5, z: SZ - 1.6, rotY: Math.PI / 2, color: 0xff8833 });
    this.ring = inst.add('ring', { x: BX, y: 0.06, z: BZ, scale: 2.4, color: 0xffcf3f, owner: this.group });
    this.crates = inst.batch(prop('crateUnit'), NEED, { owner: this.group, base: new THREE.Matrix4().makeScale(1.05, 1.05, 1.05), color: 0xb07a3a });
    const spots: Array<[number, number, number]> = [[352.6, 1.7, TZ], [353.9, 1.7, TZ], [352.6, 2.8, TZ], [353.9, 2.8, TZ]];
    for (let i = 0; i < NEED; i++) { _m.makeTranslation(spots[i][0], spots[i][1], spots[i][2]); this.crates.setMatrixAt(i, _m); this.crates.setColorAt(i, _col.setHex(i % 2 ? 0xc98f4a : 0x9a6c36)); }
    this.crates.count = 0;
  }

  private fallbackTruckMesh() {
    const parts: THREE.BufferGeometry[] = [];
    const cab = new THREE.BoxGeometry(1.9, 1.9, 2.2); flatTint(cab, 0x8a6d1f); cab.translate(TX + 3.2, 1.15, TZ); parts.push(cab);
    const bed = new THREE.BoxGeometry(1.9, 2.2, 4.6); flatTint(bed, 0x4a5560); bed.translate(TX - 0.8, 1.3, TZ); parts.push(bed);
    const trim = new THREE.BoxGeometry(1.95, 0.15, 4.65); flatTint(trim, 0xff3355); trim.translate(TX - 0.8, 2.45, TZ); parts.push(trim);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.geoToDispose.push(geo);
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.6, metalness: 0.4 }));
    mesh.castShadow = false; mesh.userData.noBatch = true;
    this.fallbackTruck = mesh;
    this.group.add(mesh);
  }

  private ensureTruck() {
    if (this.truck && !this.truck.destroyed) return;
    if (this.truck) { this.truck = null; }
    try {
      if (typeof this.game.spawnVehicle === 'function') {
        const v = this.game.spawnVehicle('truck', new THREE.Vector3(TX, 0.9, TZ), Math.PI / 2, 0x8a6d1f);
        v.input.handbrake = true;
        this.truck = v;
        return;
      }
    } catch { /* fall through to the local truck */ }
    if (!this.fallbackTruck) this.fallbackTruckMesh();
  }

  private inHours(): boolean { const h = this.game.gfx.timeOfDay; return h >= 18 && h < 23; }
  private addHeat(h: number) { try { this.game.wanted?.addHeat(h); } catch { /* toast-only */ } }
  private sound(path: string) { try { (this.game as any).audio?.play(path, { volume: 0.55, position: new THREE.Vector3(TX, 1.5, TZ) }); } catch { /* no audio */ } }
  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }
  busy(): boolean { return this.active; }

  private startHeist() {
    if (this.active || this.disposed) return;
    if (!this.inHours()) { this.game.hud.toast('HEIST AT REST', 'The convoy works 18:00 to 23:00'); return; }
    if (this.game.player.vehicle) { this.game.hud.toast('ON FOOT ONLY', 'Park the truck and work the blind spot'); return; }
    this.ensureTruck();
    this.active = true; this.loaded = 0; this.timeLeft = RUN_SECS;
    this.phase = 0; this.phaseT = 0; this.cycle = 0; this.spotCd = 0; this.alert = 0;
    this.crates.count = 0;
    this.game.bus.emit('mission', { kind: 'start', id: 'convoy-blind-spot-heist', text: 'Load 4 crates into the right blind spot before he turns right' });
    this.game.hud.toast('BLIND SPOT LIVE', 'Load crates on the right. He only looks forward and left - unless he turns right');
    this.sound('/assets/audio/kenney-interface-sounds/click_001.ogg');
  }

  private driverTarget(): number {
    // forward, left, forward, then right (right only every second cycle)
    if (this.phase === 1) return Math.PI; // left (-z)
    if (this.phase === 3) return this.cycle % 2 === 1 ? 0 : Math.PI / 2; // right (+z), or forward again
    return Math.PI / 2; // forward (+x)
  }

  private inCone(): boolean {
    const p = this.game.player.position;
    const dx = p.x - DX, dz = p.z - DZ;
    if (dx * dx + dz * dz > VIEW * VIEW) return false;
    const off = Math.atan2(dx, dz) - this.yaw;
    if (Math.abs(Math.atan2(Math.sin(off), Math.cos(off))) >= HALF) return false;
    return los(this.game, _eye.set(DX, 1.6, DZ), _you.set(p.x, p.y + 0.6, p.z));
  }

  private spotted() {
    if (this.spotCd > 0) return;
    this.spotCd = 3;
    this.timeLeft = Math.max(0, this.timeLeft - 10);
    this.addHeat(20);
    this.game.hud.toast('SPOTTED!', '-10 seconds and +20 heat - get out of his cone');
    this.game.bus.emit('crime', { kind: 'convoy-blind-spot-spotted', heat: 0, position: this.game.player.position.clone() });
    this.sound('/assets/audio/kenney-impact-sounds/thud_001.ogg');
    if (this.timeLeft <= 0) this.end(false);
  }

  private loadCrate() {
    if (!this.active || this.disposed) return;
    if (this.phase === 3 && this.cycle % 2 === 1) { this.spotted(); return; } // he has turned right: loading is seen
    if (this.inCone()) { this.spotted(); return; }
    this.loaded++;
    this.crates.count = this.loaded;
    this.sound('/assets/audio/kenney-impact-sounds/click_001.ogg');
    if (this.loaded >= NEED) this.end(true);
    else this.game.hud.toast(`CRATE ${this.loaded}/${NEED}`, 'In the blind spot. Keep him looking left');
  }

  private end(win: boolean) {
    if (!this.active) return;
    this.active = false;
    this.setHud('');
    if (win) {
      this.game.bus.emit('cash', { amount: PAY.heist, reason: 'blind spot heist' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'convoy-blind-spot-heist' });
      this.game.hud.toast('HEIST BANKED', `+${PAY.heist} dollars - four crates, never seen`);
      this.sound('/assets/audio/kenney-interface-sounds/bong_001.ogg');
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'convoy-blind-spot-heist' });
      this.game.hud.toast('HEIST FAILED', 'The driver got wise. Come back after dark');
    }
    this.crates.count = this.loaded;
    this.phase = 0; this.phaseT = 0;
  }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const dxc = cam.x - CX, dzc = cam.z - CZ;
    this.group.visible = dxc * dxc + dzc * dzc < 300 * 300;
    if (!this.group.visible) return;
    const d = Math.min(dt, 0.05);
    // driver scan: forward / left, turning right every second cycle
    this.phaseT += d;
    const dur = this.phase === 1 ? 3.2 : this.phase === 3 ? 4.2 : 4;
    if (this.phaseT >= dur) {
      this.phase = (this.phase + 1) % 4;
      this.phaseT = 0;
      if (this.phase === 0) this.cycle++;
      if (this.phase === 3 && this.cycle % 2 === 1 && this.active) {
        // turning right: a crate in hand drops if the player is still at the blind spot
        const p = this.game.player.position;
        if (this.loaded > 0 && (p.x - BX) ** 2 + (p.z - BZ) ** 2 < 25) {
          this.loaded--; this.crates.count = this.loaded;
          this.timeLeft = Math.max(0, this.timeLeft - 10);
          this.game.hud.toast('CRATE DROPPED!', '-10 seconds - he turned right');
          if (this.timeLeft <= 0) this.end(false);
        }
      }
    }
    const target = this.driverTarget();
    const off = Math.atan2(Math.sin(target - this.yaw), Math.cos(target - this.yaw));
    if (Math.abs(off) > 0.001) this.yaw += off * Math.min(1, d * 1.6);
    this.driver.object.position.set(DX, 0, DZ);
    this.driver.object.rotation.y = this.yaw;
    this.cone.position.set(DX, 0.08, DZ);
    this.cone.rotation.y = this.yaw;
    const coneCol = (this.phase === 3 && this.cycle % 2 === 1) ? 0xff4433 : 0x66ff99;
    if (coneCol !== this.lastCone) { this.lastCone = coneCol; this.coneMat.color.setHex(coneCol); }
    if (dxc * dxc + dzc * dzc < 120 * 120) this.driver.update(d);
    if (this.spotCd > 0) this.spotCd -= d;

    const p = this.game.player.position;
    const nearTruck = (p.x - TX) ** 2 + (p.z - TZ) ** 2 < 1600;
    if (this.active && nearTruck) {
      this.seeT -= d;
      if (this.seeT <= 0) {
        this.seeT = 0.1; // 10 Hz sight check, near the truck only
        this.alert = this.inCone() ? 1 : 0;
        if (this.alert && (p.x - TX) ** 2 + (p.z - TZ) ** 2 < 64) this.spotted();
      }
      this.timeLeft -= d;
      const turningRight = this.phase === 3 && this.cycle % 2 === 1;
      this.setHud(turningRight ? `HE IS TURNING RIGHT - MOVE!  ${this.loaded}/${NEED}` : `BLIND SPOT ${this.loaded}/${NEED} - ${Math.ceil(this.timeLeft)}s - stay right`);
      if (this.timeLeft <= 0) this.end(false);
      this.game.frameBlips.push(this.blip);
      if (!this.game.player.vehicle && !this.game.dead && !turningRight && (p.x - BX) ** 2 + (p.z - BZ) ** 2 < 20.25) {
        (this.game as any).interact?.offer({
          id: 'convoy-blind-spot-load', x: BX, y: 1, z: BZ, r: 4.5, priority: 3, hold: 0.8,
          label: `Load crate ${this.loaded + 1}/${NEED} - blind spot`,
          act: () => this.loadCrate(),
        });
      }
    } else if (this.active) {
      this.setHud(`BLIND SPOT ${this.loaded}/${NEED} - ${Math.ceil(this.timeLeft)}s`);
      this.timeLeft -= d;
      if (this.timeLeft <= 0) this.end(false);
    } else {
      this.setHud('');
      if (this.inHours() && !this.game.player.vehicle && !this.game.dead && (p.x - SX) ** 2 + (p.z - SZ) ** 2 < 36) {
        (this.game as any).interact?.offer({
          id: 'convoy-blind-spot-start', x: SX, y: 1, z: SZ, r: 6, priority: 3, hold: 1.2,
          label: `Load the blind spot - ${PAY.heist} dollars`,
          act: () => this.startHeist(),
        });
      }
    }
    if (!this.active && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 900) this.game.frameBlips.push(this.blip);
  }

  debug() {
    return { active: this.active, visible: this.group.visible, loaded: this.loaded, timeLeft: Math.round(this.timeLeft), driverYaw: Math.round(this.yaw * 100) / 100, phase: this.phase, hours: this.inHours(), truck: !!this.truck, fallback: !!this.fallbackTruck };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    if (this.truck && this.game.player?.vehicle === this.truck) { try { this.game.player.exit(); } catch { /* already out */ } }
    if (this.truck && !this.truck.destroyed && this.game.player.vehicle !== this.truck) { try { this.game.removeVehicle(this.truck); } catch { /* already gone */ } }
    this.truck = null;
    this.game.gfx.scene.remove(this.group);
    this.freePropGeos();
    for (const g of this.geoToDispose) g.dispose();
    this.geoToDispose.length = 0;
    this.cone.geometry.dispose();
    this.coneMat.dispose();
    this.ring?.remove();
    this.crates?.dispose();
    this.hud?.remove();
    this.hud = null;
    delete (this.game as any).convoyBlindSpotHeist;
  }
}

/**
 * S2116 - Frozen Lake Load: shift the weight, not the truck.
 * The fun is ice that cracks under weight: the load shifts the cracking point,
 * so you move the load to the thick side before you cross a thin patch, and
 * crossing thin with the load on the wrong side opens the ice. Centre load is
 * a thin miss (-10 s); wrong side cracks (-10 s) but you get through.
 * Verified: game.spawnVehicle / game.removeVehicle / game.vehicles (core/Game.ts),
 * game.hud.region, Vehicle.position / .yaw / .speed, city.heightAt. If spawning
 * fails, a local merged truck mesh stands in (R1). Hours 09:00-17:00 on the
 * north frozen lake at (670, -1513), y from city.heightAt. One interact.offer
 * (vehicleOk) dressed with a gantry, crates and an ICE neon. Cross 4 thin
 * patches in 5 minutes pays PAY.gig. Perf: 1 truck, 1 crack batch (R3),
 * 1 blip, crack check 10 Hz only in the truck, camera > 300 m returns early.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';

const CX = 670, CZ = -1513;
const NEAR = 300, OPEN_H = 9, CLOSE_H = 17, TOTAL_S = 300;
const SHEET_X0 = 676, SHEET_X1 = 786, SHEET_D = 24;
const PATCH_X = [700, 722, 744, 766];
const PATCH_REQ = [-1, 1, -1, 1]; // thick side: -1 = north (z-), +1 = south (z+)
const PATCH_HALF = 5;

const _q = new THREE.Quaternion();
const _up = new THREE.Vector3(0, 1, 0);
const _fwd = new THREE.Vector3();

function coloured(geo: THREE.BufferGeometry, color: number): THREE.BufferGeometry {
  const c = new THREE.Color(color);
  const n = geo.attributes.position.count;
  const a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  geo.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return geo;
}
const sideName = (s: number) => (s < 0 ? 'NORTH' : s > 0 ? 'SOUTH' : 'CENTRE');

interface Patch { x: number; req: number; y: number; resolved: boolean; cracked: boolean; ring: InstHandle; arrow: InstHandle; }

export class FrozenLakeLoad implements System {
  static anchor = { x: CX, z: CZ, r: 150 };
  private group = new THREE.Group();
  private patches: Patch[] = [];
  private cracks: InstBatch | null = null;
  private crackNext = 0;
  private loadMesh: THREE.Mesh | null = null;
  private truck: Vehicle | null = null;
  private fallbackTruck: THREE.Mesh | null = null;
  private blip: Blip = { x: CX, z: CZ, color: '#7fd8ff', size: 9 };
  private myGeos: THREE.BufferGeometry[] = [];
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private left = TOTAL_S;
  private resolved = 0; private cracksOpen = 0; private misses = 0;
  private shift = 0; // -1 north, 0 centre, +1 south
  private checkAcc = 0; private inside = -1;
  private wins = 0;

  constructor(private game: Game) {
    (game as any).frozenLakeLoad = this;
    this.group.name = 'frozen-lake-load';
    this.group.userData.noBatch = true;
    this.game.gfx.scene.add(this.group);
    this.buildSheet();
    this.buildDressing();
    this.buildLoad();
    for (let i = 0; i < PATCH_X.length; i++) {
      const y = this.heightAt(PATCH_X[i], CZ);
      const ring = inst.add('ringThin', { x: PATCH_X[i], y: y + 0.07, z: CZ, scale: 7.5, color: 0x7fd8ff, owner: this.group });
      const arrow = inst.add('arrow', { x: PATCH_X[i], y: y + 2.6, z: CZ + PATCH_REQ[i] * 4.5, scale: 1.4, color: 0x3cdc5a, owner: this.group });
      this.patches.push({ x: PATCH_X[i], req: PATCH_REQ[i], y, resolved: false, cracked: false, ring, arrow });
    }
    this.cracks = inst.batch('ring', 16, { owner: this.group, base: new THREE.Matrix4().makeScale(1.6, 1.6, 1.6) });
    for (let i = 0; i < 16; i++) this.cracks.handles[i].setVisible(false);
    this.ensureTruck();
    if (this.game.hud?.region) {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#cfeaff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      this.game.hud.region('bc').appendChild(this.hud);
    }
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.stop(); });
  }

  busy(): boolean { return this.active; }
  debug() {
    return { active: this.active, visible: this.group.visible, resolved: this.resolved, cracks: this.cracksOpen, misses: this.misses, shift: this.shift, timeLeft: Math.max(0, Math.ceil(this.left)), truck: !!this.truck, open: this.open(), wins: this.wins };
  }

  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= OPEN_H && h < CLOSE_H; }
  private heightAt(x: number, z: number): number {
    try { const y = this.game.city?.heightAt?.(x, z); if (typeof y === 'number' && Number.isFinite(y)) return y; } catch { /* flat */ }
    return 0;
  }
  private truckKind(): string {
    for (const k of ['truck', 'delivery', 'van', 'suv']) if (k in VEHICLE_SPECS) return k;
    return Object.keys(VEHICLE_SPECS)[0] ?? 'sedan';
  }

  private buildSheet() {
    const parts: THREE.BufferGeometry[] = [];
    const put = (geo: THREE.BufferGeometry, color: number, x: number, y: number, z: number) => { parts.push(coloured(geo.toNonIndexed(), color).translate(x, y, z)); };
    for (let x = SHEET_X0; x < SHEET_X1; x += 10) {
      put(new THREE.BoxGeometry(10.4, 0.12, SHEET_D), 0x9fd4e8, x + 5, this.heightAt(x + 5, CZ) + 0.06, CZ);
      put(new THREE.BoxGeometry(10.4, 0.05, 1.1), 0xdff4ff, x + 5, this.heightAt(x + 5, CZ) + 0.13, CZ);
    }
    put(new THREE.BoxGeometry(14, 0.14, 22), 0xbfe0ee, CX, this.heightAt(CX, CZ) + 0.07, CZ); // shore apron
    const merged = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!merged) return;
    this.myGeos.push(merged);
    const sheet = new THREE.Mesh(merged, mats.std({ vertexColors: true, roughness: 0.25, metalness: 0.1 }));
    sheet.name = 'frozen-lake-sheet'; sheet.receiveShadow = true; sheet.castShadow = false; sheet.userData.hero = true;
    this.group.add(sheet);
  }

  private buildDressing() {
    props.add(this.group, 'gantry', { x: 682, z: CZ, rotY: Math.PI / 2, text: 'FROZEN LAKE LOAD', color: 0x35b6ff });
    props.add(this.group, 'neon', { x: 690, y: this.heightAt(690, CZ) + 4.2, z: CZ, rotY: -Math.PI / 2, text: 'ICE', color: 0x35b6ff });
    props.add(this.group, 'crates', { x: 678, z: CZ - 8, rotY: 0.2 });
    props.add(this.group, 'crates', { x: 678, z: CZ + 8, rotY: -0.25 });
    props.add(this.group, 'barrels', { x: 674, z: CZ - 8, rotY: 0.3, color: 0x35b6ff });
    props.add(this.group, 'lamp', { x: 674, z: CZ + 8 });
    props.add(this.group, 'floodlight', { x: 682, z: CZ - 8, rotY: Math.PI });
  }

  private buildLoad() {
    const parts: THREE.BufferGeometry[] = [];
    const put = (geo: THREE.BufferGeometry, color: number, x: number, y: number, z: number) => { parts.push(coloured(geo.toNonIndexed(), color).translate(x, y, z)); };
    put(new THREE.BoxGeometry(2.6, 1.1, 1.9), 0x8a5a3a, 0, 0.55, 0);
    put(new THREE.BoxGeometry(1.5, 0.7, 1.5), 0xc9a86a, -0.4, 1.45, 0);
    put(new THREE.BoxGeometry(2.8, 0.12, 2.1), 0xffd23f, 0, 1.82, 0);
    const merged = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!merged) return;
    this.myGeos.push(merged);
    this.loadMesh = new THREE.Mesh(merged, mats.std({ vertexColors: true, roughness: 0.6, metalness: 0.15 }));
    this.loadMesh.name = 'frozen-lake-load-crates'; this.loadMesh.castShadow = false;
    this.group.add(this.loadMesh);
  }

  private makeFallbackTruck(): THREE.Mesh {
    const parts: THREE.BufferGeometry[] = [];
    const put = (geo: THREE.BufferGeometry, color: number, x: number, y: number, z: number) => { parts.push(coloured(geo.toNonIndexed(), color).translate(x, y, z)); };
    put(new THREE.BoxGeometry(4.6, 1.1, 2.2), 0x2a6fd8, 0, 0.75, 0);
    put(new THREE.BoxGeometry(1.4, 0.9, 2.0), 0x1c2229, -1.6, 1.5, 0);
    for (const [wx, wz] of [[-1.7, 1.05], [-1.7, -1.05], [1.7, 1.05], [1.7, -1.05]] as const)
      put(new THREE.CylinderGeometry(0.42, 0.42, 0.3, 10).rotateX(Math.PI / 2), 0x14181c, wx, 0.42, wz);
    const merged = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    const mesh = new THREE.Mesh(merged ?? new THREE.BoxGeometry(4.6, 1.1, 2.2), mats.std({ vertexColors: true, roughness: 0.5, metalness: 0.3 }));
    if (merged) this.myGeos.push(merged);
    mesh.name = 'frozen-lake-truck-fallback'; mesh.castShadow = false;
    mesh.position.set(CX, this.heightAt(CX, CZ), CZ); mesh.rotation.y = Math.PI / 2;
    this.group.add(mesh);
    return mesh;
  }

  private ensureTruck() {
    if (this.truck && !this.truck.destroyed) return;
    try {
      if (typeof this.game.spawnVehicle === 'function') {
        this.truck = this.game.spawnVehicle(this.truckKind(), new THREE.Vector3(CX, this.heightAt(CX, CZ) + 0.9, CZ), Math.PI / 2, 0x35b6ff);
        this.truck.input.handbrake = true; this.truck.input.throttle = 0; this.truck.input.steer = 0;
        return;
      }
    } catch { this.truck = null; }
    if (!this.fallbackTruck) this.fallbackTruck = this.makeFallbackTruck();
  }

  private resetTruck() {
    const t = this.truck;
    if (!t || t.destroyed || this.game.player?.vehicle === t) return;
    try {
      t.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
      t.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
      _q.setFromAxisAngle(_up, Math.PI / 2);
      t.body.setRotation({ x: _q.x, y: _q.y, z: _q.z, w: _q.w }, true);
      t.body.setTranslation({ x: CX, y: this.heightAt(CX, CZ) + 0.9, z: CZ }, true);
      t.input.handbrake = true; t.input.throttle = 0; t.input.steer = 0;
    } catch { /* physics gone */ }
  }

  start() {
    if (this.active || this.disposed || this.game.dead || !this.open()) return;
    this.ensureTruck();
    this.resetTruck();
    this.active = true; this.left = TOTAL_S; this.resolved = 0; this.cracksOpen = 0; this.misses = 0;
    this.shift = 0; this.checkAcc = 0; this.inside = -1;
    for (const p of this.patches) { p.resolved = false; p.cracked = false; p.ring.setColor(0x7fd8ff); p.arrow.setVisible(true); }
    this.game.bus.emit('mission', { kind: 'start', id: 'frozen-lake-load', text: 'Shift the load to the thick side - cross 4 thin patches' });
    this.game.hud.toast('FROZEN LAKE LOAD', `4 thin patches, ${TOTAL_S} s - pays ${PAY.gig} dollars`);
  }

  stop() {
    if (!this.active) return;
    this.active = false; this.setHud('');
    this.game.bus.emit('mission', { kind: 'fail', id: 'frozen-lake-load', text: 'Load pulled off the ice' });
    this.game.hud.toast('LOAD STOPPED', 'The ice holds - for now');
  }

  private finish(won: boolean) {
    const was = this.active; this.active = false; this.setHud('');
    if (!was) return;
    if (won) {
      this.wins++;
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'frozen lake load' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'frozen-lake-load', text: `4 thin patches crossed - ${this.cracksOpen} cracks, ${this.misses} misses` });
      this.game.hud.toast('ICE SHUT!', `4 patches crossed - +${PAY.gig} dollars`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'frozen-lake-load', text: 'Out of time on the ice' });
      this.game.hud.toast('TOO SLOW', `${this.resolved}/4 patches - the lake keeps the load`);
    }
  }

  private shiftLoad() {
    this.shift = this.shift >= 1 ? -1 : this.shift + 1;
    const next = this.patches.find((p) => !p.resolved);
    this.game.hud.toast('LOAD SHIFTED', next ? `Load ${sideName(this.shift)} - thick side ${sideName(next.req)}` : `Load ${sideName(this.shift)}`);
  }

  private crackBurst(x: number, z: number) {
    if (!this.cracks) return;
    const y = this.heightAt(x, z) + 0.08;
    for (let k = 0; k < 4; k++) {
      const i = this.crackNext; this.crackNext = (this.crackNext + 1) % 16;
      const ox = ((k * 37) % 11) - 5, oz = ((k * 53) % 9) - 4;
      const h = this.cracks.handles[i];
      h.set(x + ox, y, z + oz, 1 + (k % 3) * 0.7);
      h.setColor(k % 2 ? 0xff5533 : 0xffc833);
      h.setVisible(true);
    }
  }

  private checkPatches(px: number, pz: number) {
    let idx = -1;
    for (let i = 0; i < this.patches.length; i++) {
      const p = this.patches[i];
      if (Math.abs(px - p.x) <= PATCH_HALF && Math.abs(pz - CZ) <= 8) { idx = i; break; }
    }
    if (idx === this.inside) return;
    this.inside = idx;
    if (idx < 0) return;
    const p = this.patches[idx];
    if (p.resolved) return;
    if (this.shift === p.req) {
      p.resolved = true; this.resolved++;
      p.ring.setColor(0x3cdc5a); p.arrow.setVisible(false);
      this.game.hud.toast('THICK SIDE - ICE HOLDS', `${this.resolved}/4 patches crossed`);
    } else if (this.shift === -p.req) {
      p.resolved = true; p.cracked = true; this.resolved++; this.cracksOpen++;
      this.left = Math.max(0, this.left - 10);
      p.ring.setColor(0xff5533); p.arrow.setVisible(false);
      this.crackBurst(px, pz);
      this.game.hud.toast('ICE CRACKED!', 'Load on the thin side -10 s');
    } else {
      this.misses++;
      this.left = Math.max(0, this.left - 10);
      this.game.hud.toast('THIN MISS!', `Centre load - shift ${sideName(p.req)} and cross again -10 s`);
    }
    if (this.resolved >= this.patches.length) this.finish(true);
  }

  private updateLoadMesh() {
    if (!this.loadMesh) return;
    let px = CX, pz = CZ, yaw = Math.PI / 2;
    if (this.truck && !this.truck.destroyed) { const v = this.truck.position; px = v.x; pz = v.z; yaw = this.truck.yaw; }
    else if (this.active) { px = this.game.player.position.x; pz = this.game.player.position.z; yaw = this.game.player.facing ?? yaw; }
    else { this.loadMesh.visible = false; return; }
    this.loadMesh.visible = true;
    _fwd.set(Math.sin(yaw), 0, Math.cos(yaw));
    const off = this.shift * 0.8;
    this.loadMesh.position.set(px + -_fwd.z * off, this.truck && !this.truck.destroyed ? this.truck.position.y + 1.35 : this.heightAt(px, pz) + 1.35, pz + _fwd.x * off);
    this.loadMesh.rotation.y = yaw;
  }

  update(dt: number) {
    if (this.disposed) return;
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const camFar = Math.hypot(cam.x - CX, cam.z - CZ) > NEAR;
    this.group.visible = !camFar;
    if (camFar && !this.active) { this.setHud(''); return; }
    for (const p of this.patches) p.arrow.setVisible(!p.resolved && (this.active || this.open()));
    if (!this.active) {
      if (this.open() && !this.game.dead && this.game.player) {
        const p = this.game.player.position;
        if (Math.hypot(p.x - CX, p.z - CZ) < 16) {
          (this.game as any).interact?.offer({
            id: 'frozen-lake-load', x: CX, y: this.heightAt(CX, CZ) + 1, z: CZ, r: 16, priority: 4, vehicleOk: true,
            label: `Cross 4 thin patches on the frozen lake - pays ${PAY.gig} dollars`,
            act: () => this.start(),
          });
          this.setHud('FROZEN LAKE - shift the load to the thick side');
          this.updateLoadMesh();
          return;
        }
      }
      this.setHud('');
      this.updateLoadMesh();
      return;
    }
    this.left -= d;
    if (this.left <= 0) { this.finish(false); return; }
    if (this.game.dead) { this.stop(); return; }
    const inTruck = !!this.truck && !this.truck.destroyed && this.game.player?.vehicle === this.truck;
    if (inTruck) {
      const tp = this.truck!.position;
      (this.game as any).interact?.offer({
        id: 'frozen-lake-load', x: tp.x, y: tp.y + 1, z: tp.z, r: 6, priority: 4, vehicleOk: true,
        label: `Shift load - now ${sideName(this.shift)}`,
        act: () => this.shiftLoad(),
      });
      this.checkAcc += d;
      if (this.checkAcc >= 0.1) { this.checkAcc = 0; this.checkPatches(tp.x, tp.z); }
      if (!this.active) return;
    }
    this.updateLoadMesh();
    const next = this.patches.find((p) => !p.resolved);
    if (next) { this.blip.x = next.x; this.blip.z = CZ; this.game.frameBlips.push(this.blip); }
    this.setHud(`LOAD ${sideName(this.shift)} - THICK ${next ? sideName(next.req) : 'DONE'} - ${this.resolved}/4 - ${Math.ceil(this.left)}s`);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  dispose() {
    this.disposed = true; this.active = false;
    if (this.truck && !this.truck.destroyed && this.game.player?.vehicle !== this.truck) {
      try { this.game.removeVehicle(this.truck); } catch { /* gone */ }
    }
    this.truck = null;
    if (this.fallbackTruck) { this.group.remove(this.fallbackTruck); this.fallbackTruck = null; }
    for (const p of this.patches) { p.ring.remove(); p.arrow.remove(); }
    this.patches.length = 0;
    this.cracks?.dispose(); this.cracks = null;
    this.loadMesh = null;
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    this.myGeos.length = 0;
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).frozenLakeLoad;
  }
}

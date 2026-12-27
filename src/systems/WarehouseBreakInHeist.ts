import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = 468, CZ = -104; // park depot, NE corner of the park around 451,-123
const NEAR = 300;
const RUN_SECS = 240;
const WORK_HOLD = 1.5;
const SPOT_R = 4;
const SPOT_PENALTY = 10;
const DROP_SPEED = 15;

interface PalletSpot { x: number; z: number; done: boolean; lost: boolean; }
function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count, c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
const flat = (g: THREE.BufferGeometry) => { const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n; };
function part(g: THREE.BufferGeometry, x: number, y: number, z: number, ry = 0, hex = 0xffffff): THREE.BufferGeometry {
  g.rotateY(ry); g.translate(x, y, z);
  return tint(flat(g), hex);
}
function isOpen(h: number) { return h >= 20 || h < 2; }

export class WarehouseBreakInHeist implements System {
  static anchor = { x: CX, z: CZ, r: 40 };
  private group = new THREE.Group();
  private runGroup = new THREE.Group(); // crates only: hidden until a run starts
  private pallets: PalletSpot[] = [];
  private palletMeshes: THREE.Mesh[] = [];
  private rings: InstHandle[] = [];
  private stackMeshes: THREE.Mesh[] = [];
  private beaconMat = mats.uniqueBasic({ color: 0xffd23f });
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 10 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private base = 0;
  private active = false;
  private idx = 0;
  private stacked = 0;
  private timeLeft = 0;
  private spotCd = 0;
  private spotted = 0;
  private elapsed = 0;
  private forklift: Vehicle | null = null;
  private guard: CharacterModel | null = null;
  private guardIdx = 0;
  private waypoints: { x: number; z: number }[] = [];

  constructor(private game: Game) {
    (game as any).warehouseBreakInHeist = this;
    this.group.name = 'warehouse-break-in-heist';
    try { const y = game.city.heightAt(CX, CZ); if (Number.isFinite(y)) this.base = y; } catch { /* flat fallback */ }
    this.pallets = [
      { x: CX - 20, z: CZ - 14, done: false, lost: false },
      { x: CX + 10, z: CZ - 14, done: false, lost: false },
      { x: CX - 20, z: CZ + 10, done: false, lost: false },
      { x: CX + 10, z: CZ + 10, done: false, lost: false },
    ];
    this.waypoints = [
      { x: CX - 22, z: CZ - 18 }, { x: CX + 12, z: CZ - 18 }, { x: CX + 12, z: CZ + 14 },
      { x: CX - 22, z: CZ + 14 }, { x: CX - 22, z: CZ }, { x: CX + 12, z: CZ },
    ];
    this.runGroup.visible = false;
    this.group.add(this.runGroup);
    this.buildYard();
    this.buildPallets();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    const phone = (game as any).phone;
    if (phone && typeof phone.registerApp === 'function') phone.registerApp({
      key: 'warehouse-breakin', name: 'WAREHOUSE', glyph: 'W', bg: '#8a4a1a',
      rows: () => [
        { t: 'Park depot', s: this.active ? `Pallet ${this.idx + 1}/4 - ${Math.ceil(this.timeLeft)}s left` : 'Open 20:00-02:00', c: '#ffd23f' },
        { t: 'Start break-in', s: `4 pallets - finish ${PAY.big} dollars`, act: () => this.start() },
      ],
    });
  }

  private buildYard() {
    const parts: THREE.BufferGeometry[] = [];
    // Park depot: 14 x 8 m, 4 m high, brick with a dark roof, at the park corner.
    parts.push(part(new THREE.BoxGeometry(14, 4, 8), CX - 6, this.base + 2, CZ - 8, 0, 0x9a5a44));
    parts.push(part(new THREE.BoxGeometry(15, 0.35, 9), CX - 6, this.base + 4.18, CZ - 8, 0, 0x3a3230));
    parts.push(part(new THREE.BoxGeometry(2.4, 2.6, 0.3), CX - 8, this.base + 1.3, CZ - 3.9, 0, 0x2a2f36));
    parts.push(part(new THREE.BoxGeometry(2, 1.4, 0.3), CX - 3, this.base + 2.2, CZ - 3.9, 0, 0x33424e));
    parts.push(part(new THREE.BoxGeometry(2, 1.4, 0.3), CX - 9, this.base + 2.2, CZ - 12.1, 0, 0x33424e));
    parts.push(part(new THREE.BoxGeometry(3, 1.6, 0.25), CX - 3, this.base + 0.8, CZ - 12.1, 0, 0x5a4632));
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.9 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    const beacon = new THREE.Mesh(new THREE.CylinderGeometry(2.2, 2.2, 0.18, 20), this.beaconMat);
    beacon.position.set(CX, this.base + 0.09, CZ + 6);
    beacon.userData.noBatch = true;
    this.group.add(beacon);
    this.game.gfx.scene.add(this.group);
  }

  private buildPallets() {
    for (const p of this.pallets) {
      const parts: THREE.BufferGeometry[] = [];
      parts.push(part(new THREE.BoxGeometry(2.2, 0.18, 2.2), 0, 0.09, 0, 0, 0x9a6a3a));
      parts.push(part(new THREE.BoxGeometry(2, 1, 2), 0, 0.68, 0, 0, 0xc8a86a));
      parts.push(part(new THREE.BoxGeometry(1.6, 0.5, 1.6), 0, 1.43, 0, 0, 0x7a9ab0));
      const geo = mergeGeometries(parts, false);
      parts.forEach((g) => g.dispose());
      if (!geo) continue;
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.9 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.position.set(p.x, this.base, p.z);
      mesh.userData.noBatch = true;
      this.runGroup.add(mesh);
      this.palletMeshes.push(mesh);
      this.rings.push(inst.add('ring', { x: p.x, y: this.base + 0.06, z: p.z, scale: 3, color: 0x888888, owner: this.group }));
    }
  }

  private forkliftKind(): string {
    for (const k of ['truck', 'truck-flat', 'delivery-flat', 'delivery', 'van']) if (k in VEHICLE_SPECS) return k;
    return 'sedan';
  }

  private start() {
    if (this.active || this.disposed || !isOpen(this.game.gfx.timeOfDay) || this.game.dead) return;
    this.active = true; this.idx = 0; this.stacked = 0; this.timeLeft = RUN_SECS;
    this.spotCd = 0; this.spotted = 0;
    this.runGroup.visible = true;
    for (const p of this.pallets) { p.done = false; p.lost = false; }
    for (const [i, m] of this.palletMeshes.entries()) {
      m.visible = true; m.position.set(this.pallets[i].x, this.base, this.pallets[i].z); m.rotation.y = 0;
    }
    this.forklift = this.game.spawnVehicle(this.forkliftKind(), new THREE.Vector3(CX - 8, this.base + 0.9, CZ + 8), Math.PI * 0.25, 0xd8a020);
    this.forklift.input.handbrake = true;
    this.spawnGuard();
    try { this.game.wanted?.addHeat?.(50); } catch { /* wanted optional */ }
    this.game.bus.emit('mission', { kind: 'start', id: 'warehouse-break-in-heist', text: 'Stack 4 pallets in the yard before dawn' });
    this.game.bus.emit('crime', { kind: 'warehouse-break-in', heat: 0, position: new THREE.Vector3(CX, this.base + 1, CZ) });
    this.game.hud.toast('WAREHOUSE BREAK-IN', 'Steal the forklift - stack 4 pallets in order');
    this.syncRings();
  }

  private spawnGuard() {
    if (this.guard) return;
    const m = new CharacterModel(MODELS.man);
    m.applyLook(randomLook('worker', false, () => 0.47));
    m.object.position.set(this.waypoints[0].x, this.base, this.waypoints[0].z);
    m.whenReady.then(() => m.play('walk', 0)).catch(() => {});
    this.group.add(m.object);
    this.guard = m;
  }

  private removeGuard() {
    if (!this.guard) return;
    this.group.remove(this.guard.object);
    this.guard = null;
  }

  private syncRings() {
    for (let i = 0; i < this.pallets.length; i++) {
      const p = this.pallets[i], h = this.rings[i];
      if (!h) continue;
      if (p.done || !this.active) { h.setVisible(i === 0 && !this.active ? true : false); if (!this.active && i === 0) h.setColor(0x888888); continue; }
      h.setVisible(true);
      h.setColor(i === this.idx ? 0xffd23f : 0x888888);
    }
  }

  private stackPallet(i: number) {
    if (!this.active || i !== this.idx) return;
    const speed = this.forklift && !this.forklift.destroyed ? Math.abs(this.forklift.speed) : 0;
    if (speed > DROP_SPEED) {
      this.pallets[i].done = true; this.pallets[i].lost = true;
      this.rings[i]?.setVisible(false);
      this.game.hud.toast('PALLET DROPPED!', `Over ${DROP_SPEED} m/s - that pallet is wrecked`);
      try { this.game.wanted?.addHeat?.(60); } catch { /* wanted optional */ }
      this.finish(false);
      return;
    }
    const p = this.pallets[i];
    p.done = true; this.stacked++;
    const mesh = this.palletMeshes[i];
    if (mesh) {
      mesh.position.set(CX, this.base + this.stacked * 1.9, CZ + 6);
      mesh.rotation.y = 0.15 * this.stacked;
    }
    this.rings[i]?.setVisible(false);
    this.game.bus.emit('cash', { amount: PAY.petty, reason: 'pallet stacked' });
    this.game.hud.toast(`PALLET STACKED ${this.stacked}/4`, `+${PAY.petty} dollars`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.45, position: new THREE.Vector3(p.x, this.base + 2, p.z) });
    this.idx++;
    if (this.idx >= this.pallets.length) this.finish(this.stacked >= 4);
    else this.syncRings();
  }

  private finish(ok: boolean) {
    if (!this.active) return;
    this.active = false;
    this.runGroup.visible = false;
    this.removeGuard();
    if (this.forklift && !this.forklift.destroyed && this.game.player.vehicle !== this.forklift) {
      this.game.removeVehicle(this.forklift);
    }
    this.forklift = null;
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.big, reason: 'warehouse heist complete' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'warehouse-break-in-heist' });
      this.game.hud.toast('HEIST BANKED', `+${PAY.big} dollars - 4 pallets stacked`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'warehouse-break-in-heist' });
      this.game.hud.toast('HEIST BUSTED', 'The yard keeps its pallets tonight');
    }
    this.setHud('');
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  busy(): boolean { return this.active; }

  debug() {
    return { active: this.active, visible: this.group.visible, idx: this.idx, stacked: this.stacked, timeLeft: Math.max(0, Math.ceil(this.timeLeft)), spotted: this.spotted, guard: !!this.guard, forklift: !!this.forklift, open: isOpen(this.game.gfx.timeOfDay) };
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) return;
    this.elapsed += dt;
    if (!this.active) {
      if (isOpen(this.game.gfx.timeOfDay) && !this.game.dead) {
        const p = this.game.player.position;
        if ((p.x - CX) ** 2 + (p.z - CZ) ** 2 < 36) {
          (this.game as any).interact?.offer({
            id: 'warehouse-breakin-start', x: CX, y: 1, z: CZ, r: 6, priority: 5, hold: 1, vehicleOk: true,
            label: `Start warehouse break-in - 4 pallets, finish ${PAY.big} dollars`,
            act: () => this.start(),
          });
        }
        this.blip.x = CX; this.blip.z = CZ;
        this.game.frameBlips.push(this.blip);
        this.setHud(`Warehouse yard: hold to start the break-in - finish pays ${PAY.big} dollars`);
      } else {
        this.setHud('Warehouse yard opens 20:00-02:00 - forklifts parked inside');
      }
      this.syncRings();
      return;
    }
    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.finish(false); return; }
    if (this.spotCd > 0) this.spotCd -= dt;
    if (this.forklift?.destroyed) { this.finish(false); return; }
    const cur = this.pallets[this.idx];
    if (cur) {
      this.blip.x = cur.x; this.blip.z = cur.z;
      this.game.frameBlips.push(this.blip);
      this.rings[this.idx]?.set(cur.x, this.base + 0.06, cur.z, 3 + Math.sin(this.elapsed * 5) * 0.3);
      const p = this.game.player.position;
      if (!this.game.dead && this.forklift && this.game.player.vehicle === this.forklift && (p.x - cur.x) ** 2 + (p.z - cur.z) ** 2 < 16) {
        (this.game as any).interact?.offer({
          id: `warehouse-breakin-pallet-${this.idx}`, x: cur.x, y: 1.2, z: cur.z, r: 4, priority: 7, hold: WORK_HOLD, vehicleOk: true,
          label: `Stack pallet ${this.idx + 1}/4 - hold to work (+${PAY.petty} dollars)`,
          act: () => this.stackPallet(this.idx),
        });
      }
    }
    const mins = Math.floor(this.timeLeft / 60), secs = Math.floor(this.timeLeft % 60);
    this.setHud(`WAREHOUSE ${this.stacked}/4 STACKED  ·  ${mins}:${String(secs).padStart(2, '0')} left  ·  guard patrols - stay clear`);
    if (this.guard) {
      const g = this.guard, target = this.waypoints[this.guardIdx % this.waypoints.length];
      const gx = target.x - g.object.position.x, gz = target.z - g.object.position.z;
      const dist = Math.hypot(gx, gz);
      if (dist < 1.2) this.guardIdx = (this.guardIdx + 1) % this.waypoints.length;
      else {
        const step = Math.min(dist, 2.1 * dt);
        g.object.position.x += (gx / dist) * step;
        g.object.position.z += (gz / dist) * step;
        g.object.position.y = this.base;
        g.object.rotation.y = Math.atan2(gx, gz);
      }
      g.update(dt);
      if (this.spotCd <= 0 && !this.game.dead) {
        const pp = this.game.player.position;
        if (Math.hypot(pp.x - g.object.position.x, pp.z - g.object.position.z) < SPOT_R) {
          this.spotted++;
          this.spotCd = 5;
          this.timeLeft = Math.max(1, this.timeLeft - SPOT_PENALTY);
          try { this.game.wanted?.addHeat?.(30); } catch { /* wanted optional */ }
          this.game.hud.toast('SPOTTED BY GUARD!', `-${SPOT_PENALTY} seconds - heat rising`);
        }
      }
    }
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.removeGuard();
    if (this.forklift && !this.forklift.destroyed && this.game.player.vehicle !== this.forklift) {
      try { this.game.removeVehicle(this.forklift); } catch { /* already gone */ }
    }
    this.forklift = null;
    for (const h of this.rings) h.remove();
    this.rings.length = 0;
    this.beaconMat.dispose();
    this.hud?.remove();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh) m.geometry.dispose();
    });
    delete (this.game as any).warehouseBreakInHeist;
  }
}

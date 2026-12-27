import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { carouselRoof } from '../world/CarouselModel';

const CX = 648, CZ = 196;
const NEAR = 300;
const RUN_SECS = 240;
const WORK_HOLD = 1.5;
const SPOT_R = 4;
const SPOT_PENALTY = 10;
const SPOT_CD = 5;

interface CrateSpot { x: number; z: number; done: boolean; }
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
function isOpen(h: number) { return h >= 19 && h < 24; }

export class CircusTentHeist implements System {
  static anchor = { x: CX, z: CZ, r: 80 };
  private group = new THREE.Group();
  private crates: CrateSpot[] = [];
  private crateMeshes: THREE.Mesh[] = [];
  private rings: InstHandle[] = [];
  private beaconMat = mats.uniqueBasic({ color: 0xffd23f });
  private blip: Blip = { x: CX, z: CZ, color: '#ff5a5a', size: 10 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private base = 0;
  private active = false;
  private idx = 0;
  private pried = 0;
  private timeLeft = 0;
  private spotCd = 0;
  private spotted = 0;
  private elapsed = 0;
  private ringmaster: CharacterModel | null = null;
  private wpIdx = 0;
  private waypoints: { x: number; z: number }[] = [];
  private entrance: InstHandle | null = null;

  constructor(private game: Game) {
    (game as any).circusTentHeist = this;
    this.group.name = 'circus-tent-heist';
    try { const y = game.city.heightAt(CX, CZ); if (Number.isFinite(y)) this.base = y; } catch { /* flat fallback */ }
    this.crates = [
      { x: CX - 19, z: CZ - 14, done: false },
      { x: CX + 19, z: CZ - 16, done: false },
      { x: CX - 19, z: CZ + 16, done: false },
      { x: CX + 19, z: CZ + 14, done: false },
    ];
    this.waypoints = [
      { x: CX - 23, z: CZ - 23 }, { x: CX + 23, z: CZ - 23 }, { x: CX + 23, z: CZ + 23 },
      { x: CX, z: CZ + 23 }, { x: CX - 23, z: CZ + 23 }, { x: CX - 23, z: CZ },
    ];
    this.buildGrounds();
    this.buildCrates();
    this.entrance = inst.add('ring', { x: CX, y: this.base + 0.06, z: CZ + 24, scale: 4, color: 0xffd23f, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    const phone = (game as any).phone;
    if (phone && typeof phone.registerApp === 'function') phone.registerApp({
      key: 'circus-heist', name: 'BIG TOP', glyph: 'C', bg: '#8a2f22',
      rows: () => [
        { t: 'Tent heist', s: this.active ? `Crate ${this.idx + 1}/4 - ${Math.ceil(this.timeLeft)}s left` : 'Open 19:00-24:00', c: '#ffd23f' },
        { t: 'Start heist', s: `Pry 4 crates - finish ${PAY.score} dollars`, act: () => this.start() },
      ],
    });
  }

  private buildGrounds() {
    const b = this.base, parts: THREE.BufferGeometry[] = [];
    // No slab: the old 52 x 52 m pad had no colliders, so it is gone. The
    // big top now stands on a round sawdust floor, 20 m across, 3 cm high.
    parts.push(part(new THREE.CylinderGeometry(10, 10, 0.03, 36), CX, b + 0.015, CZ, 0, 0xc9a876));
    // Posts carry the roof at 3.4 m; canvas side walls leave the south
    // entrance (theta near +z) open. Cylinder theta runs from +z.
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2 + 0.39; // posts clear of the entrance gap
      parts.push(part(new THREE.CylinderGeometry(0.14, 0.16, 3.4, 8), CX + Math.sin(a) * 9.6, b + 1.7, CZ + Math.cos(a) * 9.6, 0, 0x8a6a3a));
    }
    const wall = new THREE.CylinderGeometry(10, 10, 3.4, 28, 1, true, 0.55, Math.PI * 2 - 1.1);
    parts.push(part(wall, CX, b + 1.7, CZ, 0, 0xf2ead6));
    parts.push(part(new THREE.TorusGeometry(10, 0.09, 6, 32).rotateX(Math.PI / 2), CX, b + 3.4, CZ, 0, 0xd8402f));
    parts.push(part(new THREE.TorusGeometry(10, 0.06, 6, 32).rotateX(Math.PI / 2), CX, b + 0.25, CZ, 0, 0x8a2f22));
    // side tents
    for (const [sx, sz] of [[-19, -16], [19, -17], [-19, 17], [19, 18]] as const) {
      parts.push(part(new THREE.ConeGeometry(6, 4.5, 10), CX + sx, b + 2.25, CZ + sz, 0, 0x26c6d9));
      parts.push(part(new THREE.CylinderGeometry(0.18, 0.18, 4.5, 6), CX + sx, b + 2.25, CZ + sz, 0, 0x8a6a3a));
    }
    // gate posts + fence + ticket booth
    parts.push(part(new THREE.BoxGeometry(1.2, 5, 1.2), CX - 4, b + 2.5, CZ + 24, 0, 0xf2b705));
    parts.push(part(new THREE.BoxGeometry(1.2, 5, 1.2), CX + 4, b + 2.5, CZ + 24, 0, 0xf2b705));
    parts.push(part(new THREE.BoxGeometry(9, 0.8, 0.8), CX, b + 5.2, CZ + 24, 0, 0xd8402f));
    parts.push(part(new THREE.BoxGeometry(6, 3, 4), CX - 12, b + 1.5, CZ + 21, 0.2, 0x8a2f22));
    parts.push(part(new THREE.ConeGeometry(4.6, 2, 4), CX - 12, b + 4, CZ + 21, 0.2, 0xf2ead6));
    for (let i = 0; i < 8; i++) {
      parts.push(part(new THREE.BoxGeometry(0.25, 1.6, 0.25), CX - 25 + i * 7.1, b + 0.8, CZ - 25, 0, 0x6a4a2a));
      parts.push(part(new THREE.BoxGeometry(0.25, 1.6, 0.25), CX - 25 + i * 7.1, b + 0.8, CZ + 25, 0, 0x6a4a2a));
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    // Striped tent roof (radius 10, height 5) on the 3.4 m posts.
    const roofParts = carouselRoof(10, 5);
    for (const g of roofParts) g.translate(CX, b + 3.4, CZ);
    const roofGeo = mergeGeometries(roofParts, false);
    roofParts.forEach((g) => g.dispose());
    if (roofGeo) {
      const roof = new THREE.Mesh(roofGeo, mats.std({ vertexColors: true, roughness: 0.85 }));
      roof.castShadow = false; roof.receiveShadow = true;
      roof.matrixAutoUpdate = false; roof.updateMatrix();
      this.group.add(roof);
    }
    const beacon = new THREE.Mesh(new THREE.CylinderGeometry(2.2, 2.2, 0.18, 20), this.beaconMat);
    beacon.position.set(CX, b + 0.09, CZ + 24);
    beacon.userData.noBatch = true;
    this.group.add(beacon);
    this.game.gfx.scene.add(this.group);
  }

  private buildCrates() {
    for (const c of this.crates) {
      const parts: THREE.BufferGeometry[] = [];
      parts.push(part(new THREE.BoxGeometry(2.2, 0.18, 2.2), 0, 0.09, 0, 0, 0x9a6a3a));
      parts.push(part(new THREE.BoxGeometry(2, 1.1, 2), 0, 0.73, 0, 0, 0xc8a86a));
      parts.push(part(new THREE.BoxGeometry(2.05, 0.16, 2.05), 0, 1.36, 0, 0, 0x8a2f22));
      parts.push(part(new THREE.BoxGeometry(1.4, 0.5, 1.4), 0, 1.68, 0, 0, 0xd8b98a));
      const geo = mergeGeometries(parts, false);
      parts.forEach((g) => g.dispose());
      if (!geo) continue;
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.9 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.position.set(c.x, this.base, c.z);
      mesh.userData.noBatch = true;
      this.group.add(mesh);
      this.crateMeshes.push(mesh);
      this.rings.push(inst.add('ring', { x: c.x, y: this.base + 0.06, z: c.z, scale: 3, color: 0x888888, owner: this.group }));
    }
  }

  private start() {
    if (this.active || this.disposed || !isOpen(this.game.gfx.timeOfDay) || this.game.dead) return;
    // Circus feature is optional on phones: fall back to the (648, 196) grounds above.
    const circus = this.game.feature?.('Circus');
    void circus;
    this.active = true; this.idx = 0; this.pried = 0; this.timeLeft = RUN_SECS;
    this.spotCd = 0; this.spotted = 0; this.wpIdx = 0;
    for (const c of this.crates) c.done = false;
    for (const [i, m] of this.crateMeshes.entries()) { m.visible = true; m.position.set(this.crates[i].x, this.base, this.crates[i].z); m.rotation.y = 0; }
    this.spawnRingmaster();
    try { this.game.wanted?.addHeat?.(30); } catch { /* wanted optional */ }
    this.game.bus.emit('mission', { kind: 'start', id: 'circus-tent-heist', text: 'Pry 4 tent crates before midnight' });
    this.game.bus.emit('crime', { kind: 'circus-tent-heist', heat: 0, position: new THREE.Vector3(CX, this.base + 1, CZ) });
    this.game.hud.toast('BIG TOP HEIST', 'Pry 4 crates in order - dodge the ringmaster');
    this.syncRings();
  }

  private spawnRingmaster() {
    if (this.ringmaster) return;
    const m = new CharacterModel(MODELS.man);
    m.applyLook(randomLook('business', false, () => 0.63));
    m.object.position.set(this.waypoints[0].x, this.base, this.waypoints[0].z);
    m.whenReady.then(() => m.play('walk', 0)).catch(() => {});
    this.group.add(m.object);
    this.ringmaster = m;
  }

  private removeRingmaster() {
    if (!this.ringmaster) return;
    this.group.remove(this.ringmaster.object);
    this.ringmaster = null;
  }

  private syncRings() {
    for (let i = 0; i < this.crates.length; i++) {
      const h = this.rings[i]; if (!h) continue;
      if (this.crates[i].done || !this.active) { h.setVisible(false); continue; }
      h.setVisible(true);
      h.setColor(i === this.idx ? 0xffd23f : 0x888888);
    }
    if (this.entrance) this.entrance.setVisible(!this.active);
  }

  private pryCrate(i: number) {
    if (!this.active || i !== this.idx) return;
    const c = this.crates[i];
    c.done = true; this.pried++;
    const mesh = this.crateMeshes[i];
    if (mesh) { mesh.position.y = this.base + 2.2; mesh.rotation.y = 0.5; }
    this.rings[i]?.setVisible(false);
    const clean = this.game.wanted?.level ?? 0;
    const gain = clean < 2 ? Math.round(PAY.petty * 1.25) : PAY.petty;
    this.game.bus.emit('cash', { amount: gain, reason: 'tent crate pried' });
    this.game.hud.toast(`CRATE PRYED ${this.pried}/4`, `+${gain} dollars${clean < 2 ? ' - clean hands bonus' : ''}`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.45, position: new THREE.Vector3(c.x, this.base + 2, c.z) });
    this.idx++;
    if (this.idx >= this.crates.length) this.finish(true);
    else this.syncRings();
  }

  private finish(ok: boolean) {
    if (!this.active) return;
    this.active = false;
    this.removeRingmaster();
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.score, reason: 'circus tent heist complete' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'circus-tent-heist' });
      this.game.hud.toast('HEIST BANKED', `+${PAY.score} dollars - slip the gate, thief`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'circus-tent-heist' });
      this.game.hud.toast('HEIST BUSTED', 'The big top keeps its loot tonight');
    }
    this.syncRings();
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
    return { active: this.active, visible: this.group.visible, idx: this.idx, pried: this.pried, timeLeft: Math.max(0, Math.ceil(this.timeLeft)), spotted: this.spotted, ringmaster: !!this.ringmaster, open: isOpen(this.game.gfx.timeOfDay) };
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
        if (!this.game.player.vehicle && (p.x - CX) ** 2 + (p.z - (CZ + 24)) ** 2 < 49) {
          (this.game as any).interact?.offer({
            id: 'circus-tent-heist-start', x: CX, y: 1, z: CZ + 24, r: 7, priority: 5, hold: 1,
            label: `Start tent heist - 4 crates, finish ${PAY.score} dollars`,
            act: () => this.start(),
          });
        }
        this.blip.x = CX; this.blip.z = CZ + 24;
        this.game.frameBlips.push(this.blip);
        this.setHud(`Big top gate: hold to start the heist - finish pays ${PAY.score} dollars`);
      } else {
        this.setHud('Circus grounds open 19:00-24:00 - tents lit after dark');
      }
      this.syncRings();
      return;
    }
    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.finish(false); return; }
    if (this.spotCd > 0) this.spotCd -= dt;
    const cur = this.crates[this.idx];
    if (cur) {
      this.blip.x = cur.x; this.blip.z = cur.z;
      this.game.frameBlips.push(this.blip);
      this.rings[this.idx]?.set(cur.x, this.base + 0.06, cur.z, 3 + Math.sin(this.elapsed * 5) * 0.3);
      const p = this.game.player.position;
      if (!this.game.dead && !this.game.player.vehicle && (p.x - cur.x) ** 2 + (p.z - cur.z) ** 2 < 16) {
        (this.game as any).interact?.offer({
          id: `circus-tent-heist-crate-${this.idx}`, x: cur.x, y: 1.2, z: cur.z, r: 4, priority: 7, hold: WORK_HOLD,
          label: `Pry tent crate ${this.idx + 1}/4 - hold to work (+${PAY.petty} dollars)`,
          act: () => this.pryCrate(this.idx),
        });
      }
    }
    const mins = Math.floor(this.timeLeft / 60), secs = Math.floor(this.timeLeft % 60);
    this.setHud(`BIG TOP ${this.pried}/4 PRYED  ·  ${mins}:${String(secs).padStart(2, '0')} left  ·  ringmaster patrols - stay clear`);
    if (this.ringmaster) {
      const g = this.ringmaster, target = this.waypoints[this.wpIdx % this.waypoints.length];
      const gx = target.x - g.object.position.x, gz = target.z - g.object.position.z;
      const dist = Math.hypot(gx, gz);
      if (dist < 1.2) this.wpIdx = (this.wpIdx + 1) % this.waypoints.length;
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
          this.spotCd = SPOT_CD;
          this.timeLeft = Math.max(1, this.timeLeft - SPOT_PENALTY);
          try { this.game.wanted?.addHeat?.(30); } catch { /* wanted optional */ }
          this.game.hud.toast('SPOTTED BY THE RINGMASTER!', `-${SPOT_PENALTY} seconds - heat rising`);
        }
      }
    }
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.removeRingmaster();
    for (const h of this.rings) h.remove();
    this.rings.length = 0;
    this.entrance?.remove(); this.entrance = null;
    this.beaconMat.dispose();
    this.hud?.remove();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh) m.geometry.dispose();
    });
    delete (this.game as any).circusTentHeist;
  }
}

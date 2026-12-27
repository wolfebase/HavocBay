import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from '../systems/Bank';
import { charge } from '../core/Wallet';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { los } from '../ai/Cover';

const CX = 2000, CZ = -1800;
const NEAR = 300, VIEW = 13, HALF = 0.55, RUN_TIME = 240, KEY = 'havocbay-bell-heist';
const _eye = new THREE.Vector3(), _you = new THREE.Vector3(), _v = new THREE.Vector3();

interface Watcher {
  model: CharacterModel;
  cone: THREE.Mesh;
  mat: THREE.MeshBasicMaterial;
  x: number; z: number; yaw: number; alert: number; seeT: number; sees: boolean;
  phase: number; speed: number;
}

function tint(geo: THREE.BufferGeometry, color: number): THREE.BufferGeometry {
  const c = new THREE.Color(color);
  const n = geo.attributes.position.count;
  const arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  geo.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return geo;
}
function part(geo: THREE.BufferGeometry, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0, color = 0x8a8f96): THREE.BufferGeometry {
  const g = geo.clone();
  if (rx || ry || rz) g.applyMatrix4(new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(rx, ry, rz)));
  g.translate(x, y, z);
  return tint(g.toNonIndexed(), color);
}

export class BellHeist implements System {
  static anchor = { x: CX, z: CZ, r: 80 };
  private group = new THREE.Group();
  private gy = 76.2;
  private disposed = false;
  private active = false;
  private timeLeft = 0;
  private rings = 0;
  private ringCd = 0;
  private chestOpen = false;
  private paid = false;
  private bellSwing = 0;
  private bellMat = mats.unique({ color: 0xc9a227, metalness: 0.85, roughness: 0.35, emissive: 0x443300, emissiveIntensity: 0.4 });
  private bell: THREE.Mesh | null = null;
  private rope: THREE.Mesh | null = null;
  private lid = new THREE.Group();
  private chestGlow = mats.uniqueBasic({ color: 0xffd23f, transparent: true, opacity: 0.85 });
  private watchers: Watcher[] = [];
  private ringHandle: InstHandle;
  private doorRing: InstHandle;
  private chestRing: InstHandle;
  private blip: Blip = { x: CX, z: CZ + 6, color: '#ffd23f', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private unlockedUntil = 0;
  private loudest = 0;
  private anySeen = false;
  private geo: THREE.BufferGeometry[] = [];
  private mat: THREE.Material[] = [this.bellMat, this.chestGlow];

  constructor(private game: Game) {
    (game as any).bellHeist = this;
    try { const y = game.city.heightAt(CX, CZ); if (Number.isFinite(y)) this.gy = y; } catch { /* fallback 76.2 */ }
    this.group.name = 'bell-heist';
    game.gfx.scene.add(this.group);
    this.load();
    this.build();
    this.makeWatchers();
    this.ringHandle = inst.add('ring', { x: CX + 2.4, y: this.gy + 0.06, z: CZ + 3.2, scale: 1.6, color: 0xffd23f, owner: this.group });
    this.doorRing = inst.add('ring', { x: CX, y: this.gy + 0.06, z: CZ + 4.2, scale: 2.2, color: this.unlocked() ? 0x66ff99 : 0xffd23f, owner: this.group });
    this.chestRing = inst.add('ring', { x: CX + 1.6, y: this.gy + 0.06, z: CZ + 3.4, scale: 1.4, color: 0x35e0ff, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(false); });
    this.applyMemory();
  }

  private load() {
    try {
      const s = JSON.parse(localStorage.getItem(KEY) ?? '{}');
      this.unlockedUntil = Number(s.unlockedUntil) || 0;
      this.loudest = Number(s.loudest) || 0;
    } catch { /* first run */ }
  }
  private save() {
    try { localStorage.setItem(KEY, JSON.stringify({ unlockedUntil: this.unlockedUntil, loudest: this.loudest })); } catch { /* private mode */ }
  }
  private unlocked() { return Date.now() < this.unlockedUntil; }
  private open() { const h = this.game.gfx.timeOfDay; return h >= 18 && h < 24; }
  private applyMemory() {
    this.bellMat.emissiveIntensity = 0.3 + Math.min(1, this.loudest / 5) * 1.2;
    this.bellMat.emissive.setHex(this.loudest >= 3 ? 0xcc8800 : 0x443300);
  }

  private build() {
    const gy = this.gy;
    const parts: THREE.BufferGeometry[] = [];
    // stone base platform + 4 posts + cross beams (one merged mesh)
    parts.push(part(new THREE.BoxGeometry(7, 0.6, 7), CX, gy + 0.3, CZ, 0, 0, 0, 0x6b6f75));
    for (const [px, pz] of [[-2.6, -2.6], [2.6, -2.6], [-2.6, 2.6], [2.6, 2.6]] as const)
      parts.push(part(new THREE.BoxGeometry(0.7, 7, 0.7), CX + px, gy + 0.6 + 3.5, CZ + pz, 0, 0, 0, 0x8a6f4d));
    parts.push(part(new THREE.BoxGeometry(6.4, 0.5, 6.4), CX, gy + 7.6, CZ, 0, 0, 0, 0x5d4a33));
    parts.push(part(new THREE.BoxGeometry(6.8, 0.4, 6.8), CX, gy + 3.4, CZ, 0, 0, 0, 0x7a5f3d));
    // roof: 4-sided pyramid + finial
    parts.push(part(new THREE.ConeGeometry(4.9, 2.4, 4), CX, gy + 8.9, CZ, 0, Math.PI / 4, 0, 0x3d5a2a));
    parts.push(part(new THREE.BoxGeometry(0.25, 0.8, 0.25), CX, gy + 10.4, CZ, 0, 0, 0, 0xc9a227));
    // door frame on +z face
    parts.push(part(new THREE.BoxGeometry(1.8, 2.6, 0.25), CX, gy + 1.9, CZ + 3.55, 0, 0, 0, 0x2e2a26));
    parts.push(part(new THREE.BoxGeometry(1.3, 2.2, 0.15), CX, gy + 1.8, CZ + 3.68, 0, 0, 0, 0x5a3a1e));
    // bell support beam (bell + rope hang from it, animated separately)
    parts.push(part(new THREE.BoxGeometry(3.2, 0.35, 0.35), CX, gy + 7.1, CZ, 0, 0, 0, 0x4a3826));
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85 }));
      mesh.receiveShadow = true; mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.geo.push(geo);
      this.group.add(mesh);
    }
    // bell (swing pivot at beam)
    const bellGeo = new THREE.CylinderGeometry(0.45, 0.75, 1.1, 12);
    const bell = new THREE.Mesh(bellGeo, this.bellMat);
    bell.position.set(CX, gy + 6.5, CZ);
    bell.castShadow = false;
    this.bell = bell; this.geo.push(bellGeo);
    this.group.add(bell);
    // rope from beam to ground beside tower
    const ropeGeo = new THREE.CylinderGeometry(0.045, 0.045, 6.4, 6);
    const rope = new THREE.Mesh(ropeGeo, mats.std({ color: 0xb09060, roughness: 0.95 }));
    rope.position.set(CX + 2.4, gy + 3.8, CZ + 3.2);
    this.rope = rope; this.geo.push(ropeGeo);
    this.group.add(rope);
    // chest under tower (+x side), lid on a pivot
    const chestGeo = new THREE.BoxGeometry(1.3, 0.7, 0.8);
    const chest = new THREE.Mesh(chestGeo, mats.std({ color: 0x6b3f1d, roughness: 0.8 }));
    chest.position.set(CX + 1.6, gy + 0.35, CZ + 3.4);
    this.geo.push(chestGeo); this.group.add(chest);
    const lidGeo = new THREE.BoxGeometry(1.3, 0.18, 0.8);
    const lidMesh = new THREE.Mesh(lidGeo, mats.std({ color: 0x8a5a2a, roughness: 0.7, metalness: 0.3 }));
    lidMesh.position.set(0, 0.09, 0.4);
    this.lid.position.set(CX + 1.6, gy + 0.7, CZ + 3.0);
    this.lid.add(lidMesh);
    this.geo.push(lidGeo); this.group.add(this.lid);
    const glow = new THREE.Mesh(new THREE.PlaneGeometry(1.0, 0.5), this.chestGlow);
    glow.rotation.x = -Math.PI / 2;
    glow.position.set(CX + 1.6, gy + 0.72, CZ + 3.4);
    glow.visible = false;
    this.geo.push(glow.geometry);
    this.group.add(glow);
    (this as any)._glow = glow;
    // dressing: gantry over clearing entrance, crates, neon, floodlight (all PropKit)
    props.add(this.group, 'gantry', { x: CX, y: gy, z: CZ + 14, rotY: 0, text: 'BELL HEIST', color: 0xffd23f });
    props.add(this.group, 'crates', { x: CX - 7, y: gy, z: CZ + 6, rotY: 0.3, color: 0x8a6a3a });
    props.add(this.group, 'crates', { x: CX + 7.5, y: gy, z: CZ - 5, rotY: -0.2, color: 0x6a7a4a });
    props.add(this.group, 'neon', { x: CX - 4.6, y: gy + 3.2, z: CZ + 3.6, rotY: Math.PI, text: 'RING LOUD', color: 0xffb02e });
    props.add(this.group, 'floodlight', { x: CX - 8, y: gy, z: CZ + 8, rotY: 0.6, color: 0xfff2b0 });
    props.add(this.group, 'barrels', { x: CX + 9, y: gy, z: CZ + 9, rotY: 0.4, color: 0xb03a2a });
  }

  private makeWatchers() {
    const defs = [
      { x: CX - 8, z: CZ + 2, phase: 0, speed: 0.55, female: false },
      { x: CX + 8, z: CZ - 8, phase: Math.PI, speed: -0.5, female: true },
    ];
    defs.forEach((d, i) => {
      const model = new CharacterModel(MODELS[i % 2 ? 'woman' : 'man']);
      model.applyLook(randomLook('gang', d.female, () => 0.3 + i * 0.11));
      model.whenReady.then(() => model.play('idle', 0)).catch(() => {});
      this.group.add(model.object);
      const mat = mats.uniqueBasic({ color: 0x66ff99, transparent: true, opacity: 0.22, depthWrite: false });
      const cone = new THREE.Mesh(new THREE.CircleGeometry(VIEW, 14, -Math.PI / 2 - HALF, HALF * 2).rotateX(-Math.PI / 2), mat);
      cone.position.set(d.x, this.gy + 0.08, d.z);
      this.group.add(cone);
      this.mat.push(mat);
      this.geo.push(cone.geometry);
      this.watchers.push({ model, cone, mat, x: d.x, z: d.z, yaw: 0, alert: 0, seeT: 0, sees: false, phase: d.phase, speed: d.speed });
    });
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }
  busy() { return this.active; }

  start() {
    if (this.active || this.disposed) return;
    if (!this.unlocked()) {
      if (!charge(this.game, PAY.petty, 'bell heist entry')) {
        this.game.hud.toast('ENTRY ON THE HOUSE', `Tower remembers loud players - entry waived`);
      }
    }
    this.active = true; this.timeLeft = RUN_TIME; this.rings = 0; this.ringCd = 0;
    this.chestOpen = false; this.paid = false;
    this.lid.rotation.x = 0;
    (this as any)._glow && ((this as any)._glow.visible = false);
    this.game.bus.emit('mission', { kind: 'start', id: 'bell-heist', text: 'Ring the bell, crack the chest unseen' });
    this.game.hud.toast('BELL HEIST', `Ring for loot, crack the chest unseen - ${RUN_TIME / 60} minutes`);
  }

  stop(pay = true) {
    if (!this.active) return;
    this.active = false;
    this.setHud('');
    this.finish(pay);
  }
  cancel() { this.stop(false); }
  abort() { this.stop(false); }

  private finish(pay: boolean) {
    if (this.chestOpen && !this.paid && pay) {
      const loud = this.game.wanted.level >= 2;
      const amount = loud ? Math.floor(PAY.heist / 2) : PAY.heist;
      this.game.bus.emit('cash', { amount, reason: loud ? 'bell heist, loud getaway' : 'bell heist, clean getaway' });
      this.game.hud.toast(loud ? 'LOUD GETAWAY' : 'CLEAN GETAWAY', `Chest +${amount} dollars${loud ? ' - pay halved' : ''}`);
      this.paid = true;
    } else if (this.chestOpen && !this.paid) {
      this.paid = true;
    }
    if (this.rings > 0 && this.game.wanted.level >= 2) {
      this.unlockedUntil = Date.now() + 24 * 3600 * 1000;
      this.game.hud.toast('TOWER UNLOCKED', 'Loud ring - free entry for a day');
    }
    if (this.rings > this.loudest) this.loudest = this.rings;
    this.save(); this.applyMemory();
    if (this.chestOpen) this.game.bus.emit('mission', { kind: 'pass', id: 'bell-heist', text: `Bell heist - ${this.rings} rings` });
    else this.game.bus.emit('mission', { kind: 'fail', id: 'bell-heist', text: 'Bell heist ended without the chest' });
    this.resetWatchers();
  }

  private resetWatchers() {
    for (const w of this.watchers) { w.alert = 0; w.sees = false; w.seeT = 0; }
  }

  private ringBell() {
    if (this.ringCd > 0 || !this.active) return;
    this.ringCd = 3;
    this.rings++;
    this.bellSwing = 1;
    this.game.wanted.addHeat(30);
    this.game.bus.emit('cash', { amount: PAY.petty, reason: 'bell heist loose loot' });
    this.game.hud.toast('BONG!', `Loose loot +${PAY.petty} dollars - heat rises`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.7, position: new THREE.Vector3(CX, this.gy + 6.5, CZ) });
    for (const w of this.watchers) {
      w.alert = Math.max(w.alert, 0.75);
      w.yaw = Math.atan2(this.game.player.position.x - w.x, this.game.player.position.z - w.z);
    }
    if (this.rings > this.loudest) { this.loudest = this.rings; this.save(); this.applyMemory(); }
  }

  private crackChest() {
    if (!this.active || this.chestOpen) return;
    if (this.anySeen) {
      this.game.wanted.addHeat(20);
      this.game.hud.toast('SPOTTED!', 'A watcher saw you - break line of sight');
      return;
    }
    this.chestOpen = true;
    this.lid.rotation.x = -1.9;
    (this as any)._glow && ((this as any)._glow.visible = true);
    this.game.hud.toast('CHEST CRACKED!', 'Loot stashed - leave before 2 stars for full pay');
    this.game.bus.emit('mission', { kind: 'objective', id: 'bell-heist', text: 'Leave before 2 stars' });
  }

  private stepWatcher(w: Watcher, d: number) {
    // patrol a slow circle around the tower, wake toward player when alerted
    if (w.alert > 0.05) {
      w.alert = Math.max(0, w.alert - d * 0.12);
      if (this.active) {
        const p = this.game.player.position;
        w.x += (p.x - w.x) * 0.25 * d;
        w.z += (p.z - w.z) * 0.25 * d;
        w.yaw = Math.atan2(p.x - w.x, p.z - w.z);
      }
    } else {
      w.phase += d * w.speed * 0.35;
      const nx = CX + Math.cos(w.phase) * 9;
      const nz = CZ + Math.sin(w.phase) * 9;
      w.yaw = Math.atan2(nx - w.x, nz - w.z);
      w.x = nx; w.z = nz;
    }
    const p = this.game.player.position;
    const dx = p.x - w.x, dz = p.z - w.z;
    const dist = Math.hypot(dx, dz);
    w.seeT -= d;
    if (w.seeT <= 0) {
      w.seeT = 0.2;
      const off = Math.atan2(dx, dz) - w.yaw;
      const inCone = dist < VIEW && Math.abs(Math.atan2(Math.sin(off), Math.cos(off))) < HALF;
      w.sees = inCone && los(this.game, _eye.set(w.x, this.gy + 1.6, w.z), _you.set(p.x, p.y + 0.6, p.z));
    }
    const rate = w.sees ? (this.game.player.crouch ? 0.5 : 1.3) * (1.3 - dist / VIEW) : -0.45;
    w.alert = Math.max(0, Math.min(1, w.alert + rate * d));
    w.mat.color.setHex(w.alert > 0.6 ? 0xff4433 : w.alert > 0.05 ? 0xffc833 : 0x66ff99);
    w.cone.position.set(w.x, this.gy + 0.08, w.z);
    w.cone.rotation.y = w.yaw;
    w.model.object.position.set(w.x, this.gy, w.z);
    w.model.object.rotation.y = w.yaw;
    w.model.update(d);
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dxc = cam.x - CX, dzc = cam.z - CZ;
    const near = dxc * dxc + dzc * dzc < NEAR * NEAR;
    this.group.visible = near;
    if (!near) return;
    const d = Math.min(dt, 0.05);
    this.ringCd = Math.max(0, this.ringCd - d);
    if (this.bellSwing > 0) {
      this.bellSwing = Math.max(0, this.bellSwing - d * 1.4);
      if (this.bell) this.bell.rotation.z = Math.sin(this.game.time * 9) * 0.35 * this.bellSwing;
      if (this.rope) this.rope.rotation.z = Math.sin(this.game.time * 9) * 0.06 * this.bellSwing;
    }
    // watchers always patrol so cones are readable from the Show spot
    for (const w of this.watchers) this.stepWatcher(w, d);
    this.anySeen = this.watchers.some((w) => w.sees);
    const p = this.game.player.position;
    const pd2 = (p.x - CX) ** 2 + (p.z - CZ) ** 2;
    const onFoot = !this.game.player.vehicle && !this.game.dead;
    const isOpen = this.open();

    if (this.active) {
      this.timeLeft -= d;
      const secs = Math.max(0, Math.ceil(this.timeLeft));
      const mins = Math.floor(secs / 60), ss = String(secs % 60).padStart(2, '0');
      this.setHud(this.anySeen ? `BELL HEIST - SPOTTED - ${mins}:${ss} left` : this.chestOpen ? `CHEST STASHED - leave now - ${mins}:${ss} left` : `BELL ${this.rings} rings - ${this.game.wanted.level} stars - ${mins}:${ss} left`);
      if (this.timeLeft <= 0) { this.stop(true); return; }
      if (pd2 > 30 * 30) { this.stop(true); return; }
      if (onFoot && pd2 < 6 * 6) {
        (this.game as any).interact?.offer({
          id: 'bell-heist-rope', x: CX + 2.4, y: this.gy + 1, z: CZ + 3.2, r: 3.5, priority: 4, hold: 1,
          label: `Ring the bell - +${PAY.petty} dollars, +30 heat`,
          act: () => this.ringBell(),
        });
      }
      if (onFoot && !this.chestOpen && (p.x - (CX + 1.6)) ** 2 + (p.z - (CZ + 3.4)) ** 2 < 9) {
        (this.game as any).interact?.offer({
          id: 'bell-heist-chest', x: CX + 1.6, y: this.gy + 1, z: CZ + 3.4, r: 3, priority: 5, hold: 2,
          label: this.anySeen ? 'Chest - a watcher is looking!' : `Crack the chest - ${PAY.heist} dollars unseen`,
          act: () => this.crackChest(),
        });
      }
      if (this.chestOpen && onFoot && pd2 < 25 * 25 && pd2 > 16) {
        (this.game as any).interact?.offer({
          id: 'bell-heist-leave', x: p.x, y: p.y, z: p.z, r: 3, priority: 1,
          label: this.game.wanted.level >= 2 ? 'Leave loud - pay halved, tower unlocked a day' : 'Leave clean - full pay',
          act: () => this.stop(true),
        });
      }
    } else if (onFoot && isOpen && pd2 < 30) {
      (this.game as any).interact?.offer({
        id: 'bell-heist-door', x: CX, y: this.gy + 1, z: CZ + 4.2, r: 4, priority: 3,
        label: this.unlocked() ? 'Enter the bell tower - free (unlocked)' : `Enter the bell tower - ${PAY.petty} dollars entry`,
        act: () => this.start(),
      });
    } else if (onFoot && !isOpen && pd2 < 30) {
      (this.game as any).interact?.offer({
        id: 'bell-heist-closed', x: CX, y: this.gy + 1, z: CZ + 4.2, r: 4, priority: 1,
        label: 'Bell tower closed - opens 18:00-24:00',
        act: () => this.game.hud.toast('BELL TOWER CLOSED', 'Opens 18:00-24:00'),
      });
    } else {
      this.setHud('');
    }
    if (pd2 < 900) this.game.frameBlips.push(this.blip);
  }

  debug() {
    return { active: this.active, visible: this.group.visible, rings: this.rings, chestOpen: this.chestOpen, anySeen: this.anySeen, unlocked: this.unlocked(), loudest: this.loudest, hour: Math.round(this.game.gfx.timeOfDay * 10) / 10 };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.setHud('');
    this.game.gfx.scene.remove(this.group);
    for (const g of this.geo) g.dispose();
    for (const m of this.mat) m.dispose();
    this.ringHandle?.remove(); this.doorRing?.remove(); this.chestRing?.remove();
    this.hud?.remove();
    delete (this.game as any).bellHeist;
  }
}

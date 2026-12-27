/**
 * S1058 Comic Vault Heist - first editions, first to the vault.
 * The real comic shop room (RoomComicShop) sits at (123, -287), far from this
 * anchor, so the heist runs on a merged fallback rack vault at (-300, 41),
 * 10:00-19:00. On foot, hold at the vault to start a 4-minute heist: 4 blipped
 * first-edition crates in order, hold 1.5 s at each to crack one (PAY.petty
 * each, +25% while wanted), finishing pays PAY.big. A shop alarm rings every
 * 30 s - a crack mid-ring costs 10 s - and a shopkeeper ped patrols the racks:
 * being caught within 3 m costs 10 s.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = -300, CZ = 41;
const NEAR = 350;
const DURATION = 240;
const HOLD_S = 1.5;
const START_R = 5;
const CRATE_R = 3.5;
const CATCH_R = 3;
const PENALTY = 10;
const OPEN_H = 10, CLOSE_H = 19;
const COOLDOWN = 30;
const ALARM_PERIOD = 30;
const ALARM_DUR = 6;
const CATCH_CD = 4;

const CRATES: readonly (readonly [number, number])[] = [
  [CX - 11, CZ - 9], [CX + 11, CZ - 9], [CX - 11, CZ + 9], [CX + 11, CZ + 9],
];
const PATROL: readonly (readonly [number, number])[] = [
  [CX - 12, CZ - 8], [CX + 12, CZ - 8], [CX + 12, CZ + 8], [CX - 12, CZ + 8],
];
const COVER_COLS = [0xb93a2e, 0x3a6db0, 0x2a7a72, 0xd99a2b, 0xd86a9a, 0xf5c542, 0x4a9a52, 0x7a4a9a, 0x5ab0d8];

export class ComicVaultHeist implements System {
  static anchor = { x: CX, z: CZ, r: 80 };

  private group = new THREE.Group();
  private dynGroup = new THREE.Group();
  private ring: InstHandle;
  private alarmBeam: InstHandle;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ffd97a', size: 10 };
  private crateMeshes: THREE.Mesh[] = [];
  private crateGeo: THREE.BufferGeometry | null = null;
  private kitGeo: THREE.BufferGeometry | null = null;
  private coverGeo: THREE.BufferGeometry | null = null;
  private keeper: CharacterModel | null = null;
  private state: 'idle' | 'active' = 'idle';
  private idx = 0;
  private timeLeft = 0;
  private cooldown = 0;
  private pollT = 0;
  private realShopSeen = false;
  private disposed = false;
  private alarmTimer = ALARM_PERIOD;
  private alarmLeft = 0;
  private patrolIdx = 0;
  private catchCd = 0;
  private elapsed = 0;

  constructor(private game: Game) {
    (game as any).comicVaultHeist = this;
    this.group.name = 'comic-vault-heist';
    this.dynGroup.name = 'comic-vault-heist-dyn';
    this.dynGroup.visible = false;
    this.buildKit();
    this.buildCrates();
    game.gfx.scene.add(this.group);
    game.gfx.scene.add(this.dynGroup);
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 4, color: 0xffd97a, owner: this.dynGroup, visible: false });
    this.alarmBeam = inst.add('beam', { x: CX, y: 0, z: CZ, sx: 1.2, sy: 14, sz: 1.2, color: 0xff4040, owner: this.dynGroup, visible: false });
    if (game.hud?.region) {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#ffe9b8;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      game.hud.region('bc').appendChild(this.hud);
    }
  }

  busy(): boolean { return this.state === 'active'; }

  debug() {
    return {
      active: this.state === 'active',
      visible: this.group.visible || this.dynGroup.visible,
      state: this.state,
      cracked: this.idx,
      timeLeft: this.state === 'active' ? Math.ceil(this.timeLeft) : 0,
      hoursOpen: this.hoursOpen(),
      alarmRinging: this.alarmLeft > 0,
      alarmIn: Math.ceil(Math.max(0, this.alarmTimer)),
      realShopSeen: this.realShopSeen,
      shopkeeper: !!this.keeper,
    };
  }

  private hoursOpen() {
    const h = this.game.gfx.timeOfDay;
    return h >= OPEN_H && h < CLOSE_H;
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private tintedBox(w: number, h: number, d: number, x: number, y: number, z: number, color: number, out: THREE.BufferGeometry[]): void {
    const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
    const n = (g.attributes.position.count) * 3;
    const arr = new Float32Array(n);
    const c = new THREE.Color(color);
    for (let i = 0; i < n; i += 3) { arr[i] = c.r; arr[i + 1] = c.g; arr[i + 2] = c.b; }
    g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
    g.translate(x, y, z);
    out.push(g);
  }

  private buildKit() {
    const parts: THREE.BufferGeometry[] = [];
    const box = (w: number, h: number, d: number, x: number, y: number, z: number, yaw = 0) => {
      const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
      if (yaw) g.rotateY(yaw);
      g.translate(x, y, z);
      parts.push(g);
    };
    const pole = (x: number, y: number, z: number, h: number) => {
      const g = new THREE.CylinderGeometry(0.14, 0.14, h, 8).toNonIndexed();
      g.translate(x, y, z);
      parts.push(g);
    };
    box(28, 0.18, 24, CX, 0.09, CZ); // vault apron slab
    for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
      pole(CX + sx * 14, 1.1, CZ + sz * 12, 2.2);
      box(0.2, 0.15, 24.4, CX + sx * 14, 2.1, CZ);
    }
    box(28.4, 0.15, 0.2, CX, 2.1, CZ - 12); box(28.4, 0.15, 0.2, CX, 2.1, CZ + 12);
    // Comic racks along both long walls: 3 shelves each.
    for (const sx of [-1, 1]) {
      for (let s = 0; s < 3; s++) box(0.35, 0.08, 22, CX + sx * 13.2, 0.55 + s * 0.55, CZ);
      for (let i = 0; i < 8; i++) box(0.15, 1.9, 0.15, CX + sx * 13.2, 0.95, CZ - 10.5 + i * 3);
      box(0.35, 1.9, 0.12, CX + sx * 13.2, 0.95, CZ - 11);
      box(0.35, 1.9, 0.12, CX + sx * 13.2, 0.95, CZ + 11);
    }
    // Central vault counter / till, and a display case.
    box(5, 0.9, 1.4, CX, 0.45, CZ + 4); box(5.2, 0.08, 1.5, CX, 0.94, CZ + 4);
    box(1.1, 0.4, 0.8, CX - 1.2, 1.18, CZ + 4, 0.4); box(1.1, 0.4, 0.8, CX + 1.2, 1.18, CZ + 4, -0.3);
    box(3.2, 0.85, 1.1, CX, 0.43, CZ - 4); box(3.4, 0.08, 1.2, CX, 0.89, CZ - 4);
    box(7, 0.1, 0.2, CX, 3.2, CZ - 12.1); // sign board
    box(0.15, 1.1, 0.15, CX - 3.2, 2.65, CZ - 12.1); box(0.15, 1.1, 0.15, CX + 3.2, 2.65, CZ - 12.1);
    // Gold vault door on the north wall.
    box(2.2, 2.2, 0.18, CX, 1.1, CZ - 11.9); box(2.5, 0.18, 0.24, CX, 2.3, CZ - 11.9);
    const merged = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!merged) return;
    this.kitGeo = merged;
    const mesh = new THREE.Mesh(merged, mats.std({ color: 0x8a6238, roughness: 0.85 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
    // Comic covers: one merged vertex-coloured mesh on the rack shelves.
    const covers: THREE.BufferGeometry[] = [];
    for (const sx of [-1, 1]) for (let s = 0; s < 3; s++) {
      for (let i = 0; i < 14; i++) {
        this.tintedBox(0.28, 0.42, 0.06, CX + sx * 13.2, 0.78 + s * 0.55, CZ - 10 + i * 1.45, COVER_COLS[(i + s * 3 + (sx > 0 ? 4 : 0)) % COVER_COLS.length], covers);
      }
    }
    const coverMerged = mergeGeometries(covers, false);
    covers.forEach((g) => g.dispose());
    if (!coverMerged) return;
    this.coverGeo = coverMerged;
    const coverMesh = new THREE.Mesh(coverMerged, mats.std({ vertexColors: true, roughness: 0.6 }));
    coverMesh.castShadow = false; coverMesh.receiveShadow = true;
    coverMesh.matrixAutoUpdate = false; coverMesh.updateMatrix();
    this.group.add(coverMesh);
  }

  private buildCrates() {
    const parts: THREE.BufferGeometry[] = [];
    const base = new THREE.BoxGeometry(1.3, 0.9, 1.3).toNonIndexed(); base.translate(0, 0.45, 0); parts.push(base);
    const lid = new THREE.BoxGeometry(1.45, 0.16, 1.45).toNonIndexed(); lid.translate(0, 0.98, 0); parts.push(lid);
    const band = new THREE.BoxGeometry(1.36, 0.14, 1.36).toNonIndexed(); band.translate(0, 0.72, 0); parts.push(band);
    const top = new THREE.BoxGeometry(0.5, 0.12, 0.5).toNonIndexed(); top.translate(0, 1.12, 0); parts.push(top);
    const merged = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!merged) return;
    this.crateGeo = merged;
    const mat = mats.std({ color: 0x6b4a28, roughness: 0.7, emissive: 0xd99a2b, emissiveIntensity: 0.35 });
    for (const [x, z] of CRATES) {
      const m = new THREE.Mesh(merged, mat);
      m.position.set(x, 0.18, z);
      m.castShadow = false; m.visible = false;
      this.dynGroup.add(m);
      this.crateMeshes.push(m);
    }
  }

  private startHeist() {
    if (this.state === 'active' || this.cooldown > 0 || !this.hoursOpen()) return;
    this.state = 'active';
    this.idx = 0;
    this.timeLeft = DURATION;
    this.elapsed = 0;
    this.alarmTimer = ALARM_PERIOD;
    this.alarmLeft = 0;
    this.patrolIdx = 0;
    this.catchCd = 0;
    this.dynGroup.visible = true;
    this.crateMeshes.forEach((m) => { m.visible = true; });
    this.spawnKeeper();
    this.markCrate();
    this.game.bus.emit('crime', { kind: 'comic-vault-heist', heat: 60, position: this.game.player.position.clone() });
    try { this.game.wanted?.addHeat?.(40); } catch { /* wanted optional */ }
    this.game.bus.emit('mission', { kind: 'start', id: 'comic-vault-heist', text: 'Crack 4 first-edition crates before the alarm silences' });
    this.game.hud.toast('COMIC VAULT HEIST', 'Crack 4 first-edition crates in 4 minutes - mind the alarm and the shopkeeper');
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
  }

  private spawnKeeper() {
    if (this.keeper) return;
    try {
      const m = new CharacterModel(MODELS.woman);
      m.applyLook(randomLook('casual', true, () => 0.53));
      m.object.position.set(CX, 0.18, CZ - 10);
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.dynGroup.add(m.object);
      this.keeper = m;
    } catch { this.keeper = null; }
  }

  private markCrate() {
    const [x, z] = CRATES[this.idx];
    this.ring.set(x, 0.24, z, 3);
    this.ring.setVisible(true);
    this.blip.x = x; this.blip.z = z;
  }

  private crackCrate() {
    if (this.state !== 'active') return;
    const wanted = (this.game.wanted?.level ?? 0) > 0;
    const pay = wanted ? Math.round(PAY.petty * 1.25) : PAY.petty;
    const midRing = this.alarmLeft > 0;
    this.crateMeshes[this.idx].visible = false;
    this.idx++;
    if (midRing) {
      this.timeLeft = Math.max(0, this.timeLeft - PENALTY);
      this.game.hud.toast(`FIRST EDITION ${this.idx}/4 CRACKED`, `Alarm ringing! -${PENALTY} seconds - +${pay} dollars`);
    } else {
      this.game.hud.toast(`FIRST EDITION ${this.idx}/4 CRACKED`, wanted ? `Wanted bonus - +${pay} dollars` : `+${pay} dollars`);
    }
    this.game.bus.emit('cash', { amount: pay, reason: 'comic vault first edition' });
    this.game.bus.emit('crime', { kind: 'comic-vault-heist', heat: 15, position: this.game.player.position.clone() });
    try { this.game.wanted?.addHeat?.(10); } catch { /* wanted optional */ }
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/success_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    if (this.idx >= CRATES.length) this.finish(true);
    else this.markCrate();
  }

  private finish(ok: boolean, why = '') {
    if (this.state !== 'active') return;
    this.state = 'idle';
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.big, reason: 'comic vault heist complete' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'comic-vault-heist' });
      this.game.hud.toast('VAULT GUTTED', `All 4 first editions - bonus +${PAY.big} dollars`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'comic-vault-heist' });
      this.game.hud.toast('HEIST FAILED', why || 'Out of time');
    }
    this.clearRun();
    this.cooldown = COOLDOWN;
    this.setHud('');
  }

  private clearRun() {
    if (this.keeper) { this.dynGroup.remove(this.keeper.object); this.keeper = null; }
    this.crateMeshes.forEach((m) => { m.visible = false; });
    this.dynGroup.visible = false;
    this.ring.setVisible(false);
    this.alarmBeam.setVisible(false);
  }

  private updateAlarm(dt: number) {
    if (this.alarmLeft > 0) {
      this.alarmLeft -= dt;
      this.alarmBeam.set(CX, 0, CZ, 1.2 + Math.sin(this.elapsed * 14) * 0.3);
      this.alarmBeam.setVisible(true);
      if (this.alarmLeft <= 0) this.alarmBeam.setVisible(false);
      return;
    }
    this.alarmTimer -= dt;
    if (this.alarmTimer <= 0) {
      this.alarmTimer = ALARM_PERIOD;
      this.alarmLeft = ALARM_DUR;
      this.game.hud.toast('SHOP ALARM!', `Ringing for ${ALARM_DUR} s - a crack now costs ${PENALTY} s`);
      try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.6 }); } catch { /* optional */ }
    }
  }

  private updateKeeper(dt: number) {
    const k = this.keeper;
    if (!k) return;
    const o = k.object;
    if (this.catchCd > 0) this.catchCd -= dt;
    else if (!this.game.player.vehicle) {
      const p = this.game.player.position;
      if (Math.hypot(p.x - o.position.x, p.z - o.position.z) < CATCH_R) {
        this.catchCd = CATCH_CD;
        this.timeLeft = Math.max(0, this.timeLeft - PENALTY);
        try { this.game.wanted?.addHeat?.(25); } catch { /* wanted optional */ }
        this.game.hud.toast('CAUGHT BY THE SHOPKEEPER', `Spotted within ${CATCH_R} m - -${PENALTY} seconds`);
        try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
      }
    }
    const [tx, tz] = PATROL[this.patrolIdx];
    const dx = tx - o.position.x, dz = tz - o.position.z;
    const dist = Math.hypot(dx, dz);
    if (dist < 1.2) {
      this.patrolIdx = (this.patrolIdx + 1) % PATROL.length;
      try { k.play('idle', 0); } catch { /* clip loading */ }
      return;
    }
    const speed = 1.8;
    o.position.x += (dx / dist) * speed * dt;
    o.position.z += (dz / dist) * speed * dt;
    o.rotation.y = Math.atan2(dx, dz);
    try { k.play('walk', 0); } catch { /* clip loading */ }
  }

  update(dt: number) {
    if (this.disposed) return;
    if (this.cooldown > 0) this.cooldown -= dt;
    const p = this.game.player?.position;
    if (!p || this.game.dead) {
      if (this.state === 'active') this.finish(false, 'Run over');
      this.setHud('');
      return;
    }
    this.pollT -= dt;
    if (this.pollT <= 0) {
      this.pollT = 0.25;
      // Real shop room lives elsewhere; this heist is its fallback vault.
      this.realShopSeen = !!this.game.feature('RoomComicShop');
    }
    const cam = this.game.gfx.camera.position;
    const camFar = Math.hypot(cam.x - CX, cam.z - CZ) > NEAR;

    if (this.state === 'active') {
      this.elapsed += dt;
      this.timeLeft -= dt;
      if (this.timeLeft <= 0) { this.finish(false, 'Out of time - the alarm silenced the shop'); return; }
      const [lx, lz] = CRATES[this.idx];
      const wanted = (this.game.wanted?.level ?? 0) > 0;
      this.updateAlarm(dt);
      this.blip.x = lx; this.blip.z = lz;
      this.game.frameBlips.push(this.blip);
      const ringWarn = this.alarmLeft > 0 ? ` - ALARM ${Math.ceil(this.alarmLeft)}s!` : ` - alarm in ${Math.ceil(this.alarmTimer)}s`;
      this.setHud(`COMIC HEIST ${this.idx + 1}/4 - ${Math.ceil(this.timeLeft)}s left${wanted ? ' - wanted +25%' : ''}${ringWarn}`);
      if (!camFar) {
        this.updateKeeper(dt);
        if (this.keeper) this.keeper.update(dt);
        if (!this.game.player.vehicle && Math.hypot(p.x - lx, p.z - lz) < CRATE_R) {
          const inter = (this.game as any).interact;
          if (inter) inter.offer({
            id: 'comic-vault-heist-crack', x: lx, y: 1, z: lz, r: CRATE_R, priority: 8, hold: HOLD_S,
            label: `Hold to crack crate ${this.idx + 1}/4 - ${wanted ? Math.round(PAY.petty * 1.25) : PAY.petty} dollars${this.alarmLeft > 0 ? ' (ALARM!)' : ''}`,
            act: () => this.crackCrate(),
          });
        }
      }
      return;
    }

    if (camFar) { this.group.visible = false; this.setHud(''); return; }
    this.group.visible = true;
    if (!this.hoursOpen()) {
      this.setHud(`COMIC VAULT HEIST - ${OPEN_H}:00-${CLOSE_H}:00`);
      return;
    }
    if (this.cooldown > 0) {
      this.setHud(`COMIC VAULT - restocking (${Math.ceil(this.cooldown)}s)`);
      return;
    }
    this.setHud(`COMIC VAULT HEIST - 4 crates, each ${PAY.petty} dollars, finish ${PAY.big} dollars`);
    const inter = (this.game as any).interact;
    if (inter && !this.game.player.vehicle && Math.hypot(p.x - CX, p.z - CZ) < START_R) {
      inter.offer({
        id: 'comic-vault-heist-start', x: CX, y: 1, z: CZ, r: START_R, priority: 6, hold: 1,
        label: `Start comic vault heist - 4 crates, ${PAY.big} dollars`,
        act: () => this.startHeist(),
      });
    }
  }

  dispose() {
    this.disposed = true;
    this.clearRun();
    this.game.gfx.scene.remove(this.group);
    this.game.gfx.scene.remove(this.dynGroup);
    this.kitGeo?.dispose();
    this.coverGeo?.dispose();
    this.crateGeo?.dispose();
    this.ring.remove();
    this.alarmBeam.remove();
    this.hud?.remove();
    delete (this.game as any).comicVaultHeist;
  }
}

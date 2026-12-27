/**
 * S1149 Excavator Vault Dig - dig the vaults, beat the collapse.
 * At (205, -369), 19:00-03:00, on foot: start a 4-minute dig at the digger.
 * 4 blipped buried vaults in order, hold 2 s at each to dig it out
 * (PAY.petty each, +25% while wanted), finishing pays PAY.heist.
 * The face collapses every 30 s (a player mid-dig at a vault loses 10 s)
 * and a site guard ped patrols the pit (caught within 3 m costs 10 s).
 * ConstructionSite at (451, 123) exposes no digger API, so this builds
 * its own merged digger kit at the pit fallback and polls ConstructionSite
 * only to know the yard is alive.
 * Idle view: a muted-yellow digger with its boom down and one lamp at (205, -369);
 * slab gone, fence, floodlight poles, mound, vaults and cones show only during a run.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';import { prop } from '../render/PropInst';
import { props } from '../render/PropKit';

import { PAY } from './Bank';
import { Getaway } from './Getaway';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = 205, CZ = -369;
const NEAR = 350;
const DURATION = 240;
const HOLD_S = 2;
const DIG_R = 4;
const START_R = 5;
const COLLAPSE_EVERY = 30;
const COLLAPSE_COST = 10;
const SPOT_R = 3;
const SPOT_COST = 10;
const OPEN_H = 19, CLOSE_H = 3;
const COOLDOWN = 30;

const VAULTS: readonly (readonly [number, number])[] = [
  [192, -358], [218, -358], [192, -380], [218, -380],
];
const GUARD_WP: readonly (readonly [number, number])[] = [
  [190, -356], [220, -356], [220, -382], [190, -382],
];

export class ExcavatorVaultDig implements System {
  static anchor = { x: CX, z: CZ, r: 90 };

  private group = new THREE.Group();
  private dyn = new THREE.Group();
  private ring: InstHandle;
  private coneHandles: InstHandle[] = [];
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 10 };
  private vaultMeshes: THREE.Mesh[] = [];
  private geos: THREE.BufferGeometry[] = [];
  private boom: THREE.Group;
  private mound: THREE.Mesh;
  private collapseFlash = 0;
  private guard: CharacterModel | null = null;
  private guardWp = 0;
  private spotCd = 0;
  private state: 'idle' | 'active' = 'idle';
  private idx = 0;
  private timeLeft = 0;
  private collapseT = COLLAPSE_EVERY;
  private collapses = 0;
  private cooldown = 0;
  private pollT = 0;
  private siteSeen = false;
  private boomPhase = 0;
  private disposed = false;
  private getaway: Getaway;

  constructor(private game: Game) {
    this.getaway = new Getaway(game, [[123, -399, 'the violin shop'], [93, -287, "the barber's stairs"], [153, -218, 'the pantry window']], 120, 'vault boxes');
    (game as any).excavatorVaultDig = this;
    this.group.name = 'excavator-vault-dig';
    this.dyn.name = 'excavator-vault-dig-dyn';
    this.dyn.visible = false;
    this.boom = new THREE.Group();
    this.mound = new THREE.Mesh(new THREE.ConeGeometry(3.2, 2.2, 12), mats.std({ color: 0x6b543a, roughness: 1 }));
    this.mound.position.set(CX, 1.1, CZ + 14);
    this.mound.castShadow = false;
    this.mound.visible = false;
    this.dyn.add(this.mound);
    this.buildKit();
    props.add(this.group, 'lamp', { x: CX + 5, z: CZ + 3.5 });
    this.buildVaults();
    game.gfx.scene.add(this.group);
    game.gfx.scene.add(this.dyn);
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 3, color: 0xffd23f, owner: this.dyn, visible: false });
    for (const [x, z] of [[CX - 18, CZ - 12], [CX + 18, CZ - 12], [CX - 18, CZ + 12], [CX + 18, CZ + 12]]) {
      const h = inst.add(prop('cone'), { x, y: 0, z, owner: this.dyn, visible: false });
      this.coneHandles.push(h);
    }
    if (game.hud?.region) {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      game.hud.region('bc').appendChild(this.hud);
    }
    game.bus.on('playerDied', () => { if (!this.disposed && this.state === 'active') this.finish(false, 'Run over'); });
  }

  busy(): boolean { return this.state === 'active'; }

  debug() {
    return {
      active: this.state === 'active',
      visible: this.group.visible || this.dyn.visible,
      state: this.state,
      dug: this.idx,
      timeLeft: this.state === 'active' ? Math.ceil(this.timeLeft) : 0,
      collapseIn: this.state === 'active' ? Math.ceil(this.collapseT) : 0,
      collapses: this.collapses,
      hoursOpen: this.hoursOpen(),
      siteSeen: this.siteSeen,
    };
  }

  private hoursOpen() {
    const h = this.game.gfx.timeOfDay;
    return h >= OPEN_H || h < CLOSE_H;
  }

  private buildKit() {
    const parts: THREE.BufferGeometry[] = [];
    const box = (w: number, h: number, d: number, x: number, y: number, z: number, yaw = 0) => {
      const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
      if (yaw) g.rotateY(yaw);
      g.translate(x, y, z); parts.push(g);
    };
    const cyl = (r: number, h: number, x: number, y: number, z: number) => {
      const g = new THREE.CylinderGeometry(r, r, h, 12).toNonIndexed();
      g.translate(x, y, z); parts.push(g);
    };
    // Fence posts and floodlight poles (no real lights): run only, in dyn.
    const fenceParts: THREE.BufferGeometry[] = [];
    const fbox = (w: number, h: number, d: number, x: number, y: number, z: number) => {
      const g = new THREE.BoxGeometry(w, h, d).toNonIndexed(); g.translate(x, y, z); fenceParts.push(g);
    };
    const fcyl = (r: number, h: number, x: number, y: number, z: number) => {
      const g = new THREE.CylinderGeometry(r, r, h, 10).toNonIndexed(); g.translate(x, y, z); fenceParts.push(g);
    };
    for (let i = -2; i <= 2; i++) {
      fbox(0.25, 2.6, 0.25, CX + i * 9, 1.3, CZ - 15);
      fbox(0.25, 2.6, 0.25, CX + i * 9, 1.3, CZ + 15);
      fbox(0.25, 2.6, 0.25, CX - 20, 1.3, CZ + i * 6);
      fbox(0.25, 2.6, 0.25, CX + 20, 1.3, CZ + i * 6);
    }
    fcyl(0.15, 5, CX - 17, 2.5, CZ - 13); fcyl(0.15, 5, CX + 17, 2.5, CZ - 13);
    fbox(1.2, 0.5, 0.6, CX - 17, 5.1, CZ - 13); fbox(1.2, 0.5, 0.6, CX + 17, 5.1, CZ - 13);
    const fenceGeo = mergeGeometries(fenceParts, false);
    fenceParts.forEach((g) => g.dispose());
    if (fenceGeo) {
      this.geos.push(fenceGeo);
      const fence = new THREE.Mesh(fenceGeo, mats.std({ color: 0x8a8578, roughness: 0.8, metalness: 0.3 }));
      fence.castShadow = false; fence.matrixAutoUpdate = false; fence.updateMatrix();
      this.dyn.add(fence);
    }
    // Digger body (always visible): tracks, hull, cab, counterweight, beacon base.
    const dx = CX, dz = CZ;
    box(3.8, 0.8, 0.7, dx, 0.4, dz - 1.1); box(3.8, 0.8, 0.7, dx, 0.4, dz + 1.1);
    box(3.4, 1.1, 2.2, dx, 1.35, dz);
    box(1.3, 1.1, 1.9, dx - 0.7, 2.35, dz);
    box(0.9, 0.9, 1.9, dx + 1.6, 1.35, dz);
    cyl(0.28, 0.3, dx - 0.7, 3.1, dz);
    const merged = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (merged) {
      this.geos.push(merged);
      const mesh = new THREE.Mesh(merged, mats.std({ color: 0xa8923a, roughness: 0.6, metalness: 0.3 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    // Boom: one merged geometry in its own pivot group, animated while digging.
    const bp: THREE.BufferGeometry[] = [];
    const bbox = (w: number, h: number, d: number, x: number, y: number, z: number) => {
      const g = new THREE.BoxGeometry(w, h, d).toNonIndexed(); g.translate(x, y, z); bp.push(g);
    };
    bbox(5.2, 0.45, 0.45, 2.6, 0, 0);
    bbox(3.2, 0.35, 0.35, 4.6, -1.1, 0);
    bbox(1.3, 0.9, 1.2, 6.0, -2.3, 0);
    const bgeo = mergeGeometries(bp, false);
    bp.forEach((g) => g.dispose());
    if (bgeo) {
      this.geos.push(bgeo);
      const boomMesh = new THREE.Mesh(bgeo, mats.std({ color: 0x8a7a2e, roughness: 0.55, metalness: 0.35 }));
      boomMesh.castShadow = false;
      this.boom.add(boomMesh);
    }
    this.boom.position.set(dx + 1.4, 1.9, dz);
    this.group.add(this.boom);
  }

  private buildVaults() {
    VAULTS.forEach(([x, z], i) => {
      const geo = new THREE.BoxGeometry(2.6, 1.4, 2);
      this.geos.push(geo);
      const m = new THREE.Mesh(geo, mats.std({ color: i % 2 ? 0x7d8590 : 0x9aa2ad, roughness: 0.35, metalness: 0.7 }));
      m.position.set(x, 0.45, z);
      m.castShadow = false;
      m.visible = false;
      this.dyn.add(m);
      this.vaultMeshes.push(m);
    });
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private start() {
    if (this.state === 'active' || this.cooldown > 0 || !this.hoursOpen()) return;
    this.state = 'active';
    this.idx = 0;
    this.timeLeft = DURATION;
    this.collapseT = COLLAPSE_EVERY;
    this.collapses = 0;
    this.spotCd = 0;
    this.dyn.visible = true;
    for (const h of this.coneHandles) h.setVisible(true);
    this.mound.visible = true;
    this.vaultMeshes.forEach((m) => { m.visible = true; m.position.y = 0.45; });
    this.spawnGuard();
    this.markVault();
    this.game.bus.emit('crime', { kind: 'excavator-vault-dig', heat: 60, position: this.game.player.position.clone() });
    this.game.wanted.addHeat(40);
    this.game.bus.emit('mission', { kind: 'start', id: 'excavator-vault-dig', text: 'Dig 4 buried vaults before the face collapses, then get away' });
    this.game.hud.toast('VAULT DIG STARTED', '4 vaults, 4 minutes - watch the collapse clock');
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
  }

  private spawnGuard() {
    if (this.guard) return;
    try {
      const m = new CharacterModel(MODELS.man);
      m.applyLook(randomLook('worker', false, () => 0.53));
      m.object.position.set(GUARD_WP[0][0], 0, GUARD_WP[0][1]);
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.dyn.add(m.object);
      this.guard = m;
    } catch { this.guard = null; }
  }

  private markVault() {
    const [x, z] = VAULTS[this.idx];
    this.ring.set(x, 0.06, z, 3.5);
    this.ring.setVisible(true);
    this.blip.x = x; this.blip.z = z;
  }

  private digVault() {
    if (this.state !== 'active') return;
    const wanted = this.game.wanted.level > 0;
    const pay = wanted ? Math.round(PAY.petty * 1.25) : PAY.petty;
    const m = this.vaultMeshes[this.idx];
    if (m) { m.position.y = 1.6; }
    this.idx++;
    this.game.bus.emit('cash', { amount: pay, reason: 'excavator vault dug' });
    this.game.bus.emit('crime', { kind: 'excavator-vault-dig', heat: 15, position: this.game.player.position.clone() });
    this.game.wanted.addHeat(10);
    this.game.hud.toast(`VAULT ${this.idx}/4 DUG`, wanted ? `Wanted bonus - +${pay} dollars` : `+${pay} dollars`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    if (this.idx >= VAULTS.length) {
      if (!this.getaway.on) { this.ring.setVisible(false); this.setHud(''); this.getaway.start(() => this.finish(true), () => this.finish(false)); }
    } else this.markVault();
  }

  private doCollapse() {
    this.collapses++;
    this.collapseFlash = 1;
    this.game.shake = Math.max(this.game.shake, 0.04);
    try { (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/impactMining_000.ogg', { volume: 0.6 }); } catch { /* optional */ }
    const [x, z] = VAULTS[this.idx];
    const p = this.game.player.position;
    if (Math.hypot(p.x - x, p.z - z) < DIG_R) {
      this.timeLeft = Math.max(0, this.timeLeft - COLLAPSE_COST);
      this.game.hud.toast('FACE COLLAPSED ON YOU', `-${COLLAPSE_COST} seconds - move off the dig face`);
    } else {
      this.game.hud.toast('FACE COLLAPSED', 'The pit wall gave way - dig faster');
    }
  }

  private finish(ok: boolean, why = '') {
    if (this.state !== 'active') return;
    this.state = 'idle';
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.heist, reason: 'excavator vault dig complete' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'excavator-vault-dig' });
      this.game.hud.toast('VAULT HEIST BANKED', `All 4 vaults - bonus +${PAY.heist} dollars`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'excavator-vault-dig' });
      this.game.hud.toast('VAULT DIG FAILED', why || 'Out of time');
    }
    this.clearRun();
    this.cooldown = COOLDOWN;
    this.setHud('');
  }

  private clearRun() {
    if (this.guard) { this.dyn.remove(this.guard.object); this.guard = null; }
    this.vaultMeshes.forEach((m) => { m.visible = false; });
    this.mound.visible = false;
    for (const h of this.coneHandles) h.setVisible(false);
    this.dyn.visible = false;
    this.ring.setVisible(false);
  }

  private updateGuard(dt: number) {
    const g = this.guard;
    if (!g) return;
    const [tx, tz] = GUARD_WP[this.guardWp];
    const o = g.object;
    const dx = tx - o.position.x, dz = tz - o.position.z;
    const dist = Math.hypot(dx, dz);
    if (dist >= 1.2) {
      const speed = 1.6;
      o.position.x += (dx / dist) * speed * dt;
      o.position.z += (dz / dist) * speed * dt;
      o.rotation.y = Math.atan2(dx, dz);
      try { g.play('walk', 0); } catch { /* clip loading */ }
    } else {
      this.guardWp = (this.guardWp + 1) % GUARD_WP.length;
      try { g.play('idle', 0); } catch { /* clip loading */ }
    }
    if (this.spotCd > 0) return;
    const p = this.game.player.position;
    if (Math.hypot(p.x - o.position.x, p.z - o.position.z) < SPOT_R) {
      this.spotCd = 3;
      this.timeLeft = Math.max(0, this.timeLeft - SPOT_COST);
      this.game.wanted.addHeat(25);
      this.game.hud.toast('CAUGHT BY SITE GUARD', `-${SPOT_COST} seconds`);
      try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    }
  }

  update(dt: number) {
    if (this.getaway.tick(dt)) return;
    if (this.disposed) return;
    if (this.cooldown > 0) this.cooldown -= dt;
    if (this.spotCd > 0) this.spotCd -= dt;
    const p = this.game.player?.position;
    if (!p || this.game.dead) {
      if (this.state === 'active') this.finish(false, 'Run over');
      this.setHud('');
      return;
    }
    this.pollT -= dt;
    if (this.pollT <= 0) {
      this.pollT = 0.5;
      this.siteSeen = !!this.game.feature('ConstructionSite');
    }
    const cam = this.game.gfx.camera.position;
    const camFar = Math.hypot(cam.x - CX, cam.z - CZ) > NEAR;

    if (this.state === 'active') {
      this.timeLeft -= dt;
      if (this.timeLeft <= 0) { this.finish(false, 'Out of time - the pit was sealed'); return; }
      this.collapseT -= dt;
      if (this.collapseT <= 0) {
        this.collapseT = COLLAPSE_EVERY;
        this.doCollapse();
        if (this.timeLeft <= 0) { this.finish(false, 'Buried by the collapse'); return; }
      }
      if (this.collapseFlash > 0) this.collapseFlash = Math.max(0, this.collapseFlash - dt * 2);
      this.mound.scale.y = 1 - this.collapseFlash * 0.45;
      this.boomPhase += dt * 2.4;
      this.boom.rotation.z = -0.35 + Math.sin(this.boomPhase) * 0.22;
      this.boom.rotation.y = Math.sin(this.boomPhase * 0.4) * 0.2;
      const [lx, lz] = VAULTS[this.idx];
      const wanted = this.game.wanted.level > 0;
      this.setHud(`VAULT ${this.idx + 1}/4 - ${Math.ceil(this.timeLeft)}s left - collapse in ${Math.ceil(this.collapseT)}s${wanted ? ' - wanted +25%' : ''}`);
      this.blip.x = lx; this.blip.z = lz;
      if (!camFar) {
        this.game.frameBlips.push(this.blip);
        this.updateGuard(dt);
        const inter = (this.game as any).interact;
        if (inter && !this.game.player.vehicle && Math.hypot(p.x - lx, p.z - lz) < DIG_R) {
          inter.offer({
            id: 'excavator-vault-dig', x: lx, y: 1, z: lz, r: DIG_R, priority: 8, hold: HOLD_S,
            label: `Hold to dig vault ${this.idx + 1}/4 - ${wanted ? Math.round(PAY.petty * 1.25) : PAY.petty} dollars`,
            act: () => this.digVault(),
          });
        }
      }
      return;
    }

    if (camFar) { this.group.visible = false; this.setHud(''); return; }
    this.group.visible = true;
    this.boom.rotation.z = -0.3;
    const open = this.hoursOpen();
    this.setHud(open
      ? (this.cooldown > 0 ? `VAULT PIT - next dig in ${Math.ceil(this.cooldown)}s` : `VAULT PIT - dig 4 vaults, then get away, bank ${PAY.heist} dollars`)
      : `VAULT DIGS ${OPEN_H}:00-${CLOSE_H}:00`);
    const inter = (this.game as any).interact;
    if (!inter || this.game.player.vehicle || Math.hypot(p.x - CX, p.z - CZ) >= START_R) return;
    if (open && this.cooldown <= 0) {
      inter.offer({
        id: 'excavator-vault-start', x: CX, y: 1, z: CZ, r: START_R, priority: 5, hold: 1,
        label: `Start vault dig - 4 vaults, then get away, bank ${PAY.heist} dollars`,
        act: () => this.start(),
      });
    } else {
      inter.offer({
        id: 'excavator-vault-closed', x: CX, y: 1, z: CZ, r: START_R, priority: 3,
        label: open ? 'Next dig is restocking' : `Vault digs ${OPEN_H}:00-${CLOSE_H}:00`,
        act: () => this.game.hud.toast('VAULT PIT CLOSED', `Vault digs run ${OPEN_H}:00-${CLOSE_H}:00`),
      });
    }
  }

  stop() {
    if (this.getaway.on) this.getaway.stop();
    if (this.state === 'active') this.finish(false, 'Stopped');
  }

  dispose() {
    this.getaway.dispose();
    this.disposed = true;
    this.clearRun();
    this.game.gfx.scene.remove(this.group);
    this.game.gfx.scene.remove(this.dyn);
    for (const g of this.geos) g.dispose();
    this.mound.geometry.dispose();
    this.ring.remove();
    for (const h of this.coneHandles) h.remove();
    this.hud?.remove();
    delete (this.game as any).excavatorVaultDig;
  }
}

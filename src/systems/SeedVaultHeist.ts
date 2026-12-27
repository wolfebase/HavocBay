/**
 * S1044 Seed Vault Heist - the vault grows back, steal it anyway.
 * The real seed vault room (RoomSeedVault) sits at (-369, 451), far from this
 * anchor, so the heist runs on merged fallback vault pods at (-369, -230),
 * 09:00-18:00. On foot, hold at the vault to start a 4-minute heist: 4 blipped
 * seed pods in order, hold 1.5 s at each to crack one (PAY.petty each, +25%
 * while wanted), finishing pays PAY.big. Each pod sprouts every 30 s - a crack
 * mid-sprout costs 10 s - and a botanist ped waters one pod per minute; being
 * caught within 3 m while she waters costs 10 s.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { Getaway } from './Getaway';

const CX = -369, CZ = -230;
const NEAR = 350;
const DURATION = 240;
const HOLD_S = 1.5;
const START_R = 5;
const POD_R = 3.5;
const SPOT_R = 3;
const SPOT_COST = 10;
const OPEN_H = 9, CLOSE_H = 18;
const COOLDOWN = 30;
const SPROUT_PERIOD = 30;
const SPROUT_DUR = 6;
const WATER_PERIOD = 60;

const PODS: readonly (readonly [number, number])[] = [
  [CX - 9, CZ - 6], [CX + 9, CZ - 6], [CX - 9, CZ + 6], [CX + 9, CZ + 6],
];

export class SeedVaultHeist implements System {
  static anchor = { x: CX, z: CZ, r: 80 };

  private group = new THREE.Group();
  private dynGroup = new THREE.Group();
  private ring: InstHandle;
  private sprouts: InstHandle[] = [];
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#8ae8a0', size: 10 };
  private podMeshes: THREE.Mesh[] = [];
  private podGeo: THREE.BufferGeometry | null = null;
  private kitGeo: THREE.BufferGeometry | null = null;
  private botanist: CharacterModel | null = null;
  private state: 'idle' | 'active' = 'idle';
  private idx = 0;
  private timeLeft = 0;
  private cooldown = 0;
  private pollT = 0;
  private realVaultSeen = false;
  private disposed = false;
  private sproutTimer: number[] = [30, 23, 16, 9];
  private sproutLeft: number[] = [0, 0, 0, 0];
  private sprouting: boolean[] = [false, false, false, false];
  private waterTimer = WATER_PERIOD;
  private waterIdx = 0;
  private wateringT = 0;
  private spotCd = 0;
  private getaway: Getaway;

  constructor(private game: Game) {
    this.getaway = new Getaway(game, [[-317, -300, 'the coal hatch'], [-399, -300, 'the laundry door'], [-339, -356, 'the ice cellar']], 120, 'seed pods');
    (game as any).seedVaultHeist = this;
    this.group.name = 'seed-vault-heist';
    this.dynGroup.name = 'seed-vault-heist-dyn';
    this.dynGroup.visible = false;
    this.buildKit();
    this.buildPods();
    game.gfx.scene.add(this.group);
    game.gfx.scene.add(this.dynGroup);
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 4, color: 0x8ae8a0, owner: this.dynGroup, visible: false });
    for (const [x, z] of PODS) {
      this.sprouts.push(inst.add('orb', { x, y: 1.6, z, scale: 0.01, color: 0x4ade5a, owner: this.dynGroup, visible: false }));
    }
    if (game.hud?.region) {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#b8f4c8;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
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
      realVaultSeen: this.realVaultSeen,
      botanist: !!this.botanist,
      sprouting: this.sprouting.slice(),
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

  private buildKit() {
    const parts: THREE.BufferGeometry[] = [];
    const box = (w: number, h: number, d: number, x: number, y: number, z: number, yaw = 0) => {
      const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
      if (yaw) g.rotateY(yaw);
      g.translate(x, y, z);
      parts.push(g);
    };
    const cyl = (r: number, h: number, x: number, y: number, z: number, seg = 12) => {
      const g = new THREE.CylinderGeometry(r, r, h, seg).toNonIndexed();
      g.translate(x, y, z);
      parts.push(g);
    };
    box(20, 0.18, 12, CX, 0.09, CZ); // vault apron slab
    for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
      box(0.25, 2.2, 0.25, CX + sx * 9.5, 1.1, CZ + sz * 5.5);
      box(0.2, 0.15, 12.4, CX + sx * 9.5, 2.1, CZ);
    }
    box(20.4, 0.15, 0.2, CX, 2.1, CZ - 5.5); box(20.4, 0.15, 0.2, CX, 2.1, CZ + 5.5);
    cyl(1.1, 3, CX - 8.5, 1.5, CZ - 4.5); cyl(1.1, 3, CX + 8.5, 1.5, CZ - 4.5);
    cyl(0.9, 2.4, CX - 8.5, 1.2, CZ + 4.5); cyl(0.9, 2.4, CX + 8.5, 1.2, CZ + 4.5);
    box(4.4, 0.9, 1.2, CX, 0.45, CZ + 3.5); // germination bench
    box(4.6, 0.08, 1.35, CX, 0.93, CZ + 3.5);
    box(6, 0.1, 0.2, CX, 3.2, CZ - 5.6); // sign board
    box(0.15, 1.1, 0.15, CX - 2.8, 2.65, CZ - 5.6); box(0.15, 1.1, 0.15, CX + 2.8, 2.65, CZ - 5.6);
    const merged = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!merged) return;
    this.kitGeo = merged;
    const mesh = new THREE.Mesh(merged, mats.std({ color: 0x7a8a6a, roughness: 0.85 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
  }

  private buildPods() {
    const parts: THREE.BufferGeometry[] = [];
    const base = new THREE.CylinderGeometry(0.75, 0.9, 0.35, 12).toNonIndexed(); base.translate(0, 0.18, 0); parts.push(base);
    const body = new THREE.CylinderGeometry(0.55, 0.55, 1.5, 12).toNonIndexed(); body.translate(0, 1.1, 0); parts.push(body);
    const lid = new THREE.CylinderGeometry(0.62, 0.62, 0.18, 12).toNonIndexed(); lid.translate(0, 1.93, 0); parts.push(lid);
    const handle = new THREE.BoxGeometry(0.9, 0.12, 0.12).toNonIndexed(); handle.translate(0, 2.12, 0); parts.push(handle);
    const merged = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!merged) return;
    this.podGeo = merged;
    const mat = mats.std({ color: 0x9fd4e8, roughness: 0.25, metalness: 0.55, emissive: 0x2f6e33, emissiveIntensity: 0.25 });
    for (const [x, z] of PODS) {
      const m = new THREE.Mesh(merged, mat);
      m.position.set(x, 0.18, z);
      m.castShadow = false; m.visible = false;
      this.dynGroup.add(m);
      this.podMeshes.push(m);
    }
  }

  private startHeist() {
    if (this.state === 'active' || this.cooldown > 0 || !this.hoursOpen()) return;
    this.state = 'active';
    this.idx = 0;
    this.timeLeft = DURATION;
    this.sproutTimer = [30, 23, 16, 9];
    this.sproutLeft = [0, 0, 0, 0];
    this.sprouting = [false, false, false, false];
    this.waterTimer = WATER_PERIOD;
    this.waterIdx = 0;
    this.wateringT = 0;
    this.spotCd = 0;
    this.dynGroup.visible = true;
    this.podMeshes.forEach((m) => { m.visible = true; });
    this.spawnBotanist();
    this.markPod();
    this.game.bus.emit('crime', { kind: 'seed-vault-heist', heat: 60, position: this.game.player.position.clone() });
    try { this.game.wanted?.addHeat?.(40); } catch { /* wanted optional */ }
    this.game.bus.emit('mission', { kind: 'start', id: 'seed-vault-heist', text: 'Crack 4 seed pods before they sprout, then get away' });
    this.game.hud.toast('SEED VAULT HEIST', 'Crack 4 pods in 4 minutes - watch for sprouts and the botanist');
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
  }

  private spawnBotanist() {
    if (this.botanist) return;
    try {
      const m = new CharacterModel(MODELS.woman);
      m.applyLook(randomLook('worker', true, () => 0.37));
      m.object.position.set(CX, 0.18, CZ - 6);
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.dynGroup.add(m.object);
      this.botanist = m;
    } catch { this.botanist = null; }
  }

  private markPod() {
    const [x, z] = PODS[this.idx];
    this.ring.set(x, 0.24, z, 3);
    this.ring.setVisible(true);
    this.blip.x = x; this.blip.z = z;
  }

  private crackPod() {
    if (this.state !== 'active') return;
    const wanted = (this.game.wanted?.level ?? 0) > 0;
    const pay = wanted ? Math.round(PAY.petty * 1.25) : PAY.petty;
    const wasSprouting = this.sprouting[this.idx];
    this.podMeshes[this.idx].visible = false;
    this.sprouts[this.idx].setVisible(false);
    this.idx++;
    if (wasSprouting) {
      this.timeLeft = Math.max(0, this.timeLeft - SPOT_COST);
      this.game.hud.toast(`POD ${this.idx}/4 CRACKED`, `Mid-sprout! -${SPOT_COST} seconds - +${pay} dollars`);
    } else {
      this.game.hud.toast(`POD ${this.idx}/4 CRACKED`, wanted ? `Wanted bonus - +${pay} dollars` : `+${pay} dollars`);
    }
    this.game.bus.emit('cash', { amount: pay, reason: 'seed vault pod' });
    this.game.bus.emit('crime', { kind: 'seed-vault-heist', heat: 15, position: this.game.player.position.clone() });
    try { this.game.wanted?.addHeat?.(10); } catch { /* optional */ }
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/success_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    if (this.idx >= PODS.length) {
      if (!this.getaway.on) {
        this.ring.setVisible(false);
        this.setHud('');
        this.getaway.start(() => this.finish(true), () => this.finish(false, 'The getaway failed'));
      }
    } else this.markPod();
  }

  private finish(ok: boolean, why = '') {
    if (this.state !== 'active') return;
    this.getaway.stop();
    this.state = 'idle';
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.big, reason: 'seed vault heist complete' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'seed-vault-heist' });
      this.game.hud.toast('VAULT GUTTED', `All 4 pods - bonus +${PAY.big} dollars`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'seed-vault-heist' });
      this.game.hud.toast('HEIST FAILED', why || 'Out of time');
    }
    this.clearRun();
    this.cooldown = COOLDOWN;
    this.setHud('');
  }

  private clearRun() {
    if (this.botanist) { this.dynGroup.remove(this.botanist.object); this.botanist = null; }
    this.podMeshes.forEach((m) => { m.visible = false; });
    this.sprouts.forEach((s) => s.setVisible(false));
    this.dynGroup.visible = false;
    this.ring.setVisible(false);
  }

  private updateSprouts(dt: number) {
    for (let i = 0; i < PODS.length; i++) {
      if (i < this.idx) continue;
      if (this.sprouting[i]) {
        this.sproutLeft[i] -= dt;
        const grow = 0.3 + 0.7 * Math.max(0, 1 - this.sproutLeft[i] / SPROUT_DUR);
        this.sprouts[i].set(PODS[i][0], 1.6, PODS[i][1], grow);
        this.sprouts[i].setVisible(true);
        if (this.sproutLeft[i] <= 0) {
          this.sprouting[i] = false;
          this.sproutTimer[i] = SPROUT_PERIOD;
          this.sprouts[i].setVisible(false);
        }
      } else {
        this.sproutTimer[i] -= dt;
        if (this.sproutTimer[i] <= 0) {
          this.sprouting[i] = true;
          this.sproutLeft[i] = SPROUT_DUR;
          if (i === this.idx) this.game.hud.toast('SPROUTING!', `Pod ${i + 1} is sprouting - a crack now costs ${SPOT_COST} seconds`);
        }
      }
    }
  }

  private updateBotanist(dt: number) {
    const b = this.botanist;
    if (!b) return;
    const o = b.object;
    if (this.wateringT > 0) {
      this.wateringT -= dt;
      try { b.play('idle', 0); } catch { /* clip loading */ }
      if (this.spotCd > 0) this.spotCd -= dt;
      else {
        const p = this.game.player.position;
        if (Math.hypot(p.x - o.position.x, p.z - o.position.z) < SPOT_R) {
          this.spotCd = 4;
          this.timeLeft = Math.max(0, this.timeLeft - SPOT_COST);
          try { this.game.wanted?.addHeat?.(25); } catch { /* optional */ }
          this.game.hud.toast('CAUGHT WATERING', `Botanist spotted you - -${SPOT_COST} seconds`);
          try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
        }
      }
      if (this.wateringT <= 0) {
        this.waterTimer = WATER_PERIOD;
        this.waterIdx = (this.waterIdx + 1) % PODS.length;
      }
      return;
    }
    if (this.spotCd > 0) this.spotCd -= dt;
    if (this.waterTimer > 0) this.waterTimer -= dt;
    const target = this.waterTimer <= 0 ? PODS[this.waterIdx] : [CX, CZ - 6] as const;
    const dx = target[0] - o.position.x, dz = target[1] - o.position.z;
    const dist = Math.hypot(dx, dz);
    if (dist < 1.2) {
      if (this.waterTimer <= 0) {
        this.wateringT = 3;
        this.game.hud.toast('BOTANIST WATERING', `Pod ${this.waterIdx + 1} - stay ${SPOT_R} m away!`);
      } else {
        try { b.play('idle', 0); } catch { /* clip loading */ }
      }
      return;
    }
    const speed = 1.6;
    o.position.x += (dx / dist) * speed * dt;
    o.position.z += (dz / dist) * speed * dt;
    o.rotation.y = Math.atan2(dx, dz);
    try { b.play('walk', 0); } catch { /* clip loading */ }
  }

  update(dt: number) {
    if (this.getaway.tick(dt)) return;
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
      this.realVaultSeen = !!this.game.feature('RoomSeedVault');
    }
    const cam = this.game.gfx.camera.position;
    const camFar = Math.hypot(cam.x - CX, cam.z - CZ) > NEAR;

    if (this.state === 'active') {
      this.timeLeft -= dt;
      if (this.timeLeft <= 0) { this.finish(false, 'Out of time - the pods regrew'); return; }
      const [lx, lz] = PODS[this.idx];
      const wanted = (this.game.wanted?.level ?? 0) > 0;
      this.updateSprouts(dt);
      this.blip.x = lx; this.blip.z = lz;
      this.game.frameBlips.push(this.blip);
      const sproutWarn = this.sprouting[this.idx] ? ` - SPROUTING (${Math.ceil(this.sproutLeft[this.idx])}s)` : '';
      const waterWarn = this.wateringT > 0 ? ` - botanist watering pod ${this.waterIdx + 1}` : '';
      this.setHud(`SEED HEIST ${this.idx + 1}/4 - ${Math.ceil(this.timeLeft)}s left${wanted ? ' - wanted +25%' : ''}${sproutWarn}${waterWarn}`);
      if (!camFar) {
        this.updateBotanist(dt);
        if (this.botanist) this.botanist.update(dt);
        if (!this.game.player.vehicle && Math.hypot(p.x - lx, p.z - lz) < POD_R) {
          const inter = (this.game as any).interact;
          if (inter) inter.offer({
            id: 'seed-vault-heist-crack', x: lx, y: 1, z: lz, r: POD_R, priority: 8, hold: HOLD_S,
            label: `Hold to crack pod ${this.idx + 1}/4 - ${wanted ? Math.round(PAY.petty * 1.25) : PAY.petty} dollars${this.sprouting[this.idx] ? ' (sprouting!)' : ''}`,
            act: () => this.crackPod(),
          });
        }
      }
      return;
    }

    if (camFar) { this.group.visible = false; this.setHud(''); return; }
    this.group.visible = true;
    if (!this.hoursOpen()) {
      this.setHud(`SEED VAULT HEIST - ${OPEN_H}:00-${CLOSE_H}:00`);
      return;
    }
    if (this.cooldown > 0) {
      this.setHud(`SEED VAULT - regrowing (${Math.ceil(this.cooldown)}s)`);
      return;
    }
    this.setHud(`SEED VAULT HEIST - 4 pods, each ${PAY.petty} dollars, finish ${PAY.big} dollars`);
    const inter = (this.game as any).interact;
    if (inter && !this.game.player.vehicle && Math.hypot(p.x - CX, p.z - CZ) < START_R) {
      inter.offer({
        id: 'seed-vault-heist-start', x: CX, y: 1, z: CZ, r: START_R, priority: 6, hold: 1,
        label: `Start seed vault heist - 4 pods, ${PAY.big} dollars`,
        act: () => this.startHeist(),
      });
    }
  }

  dispose() {
    this.getaway.dispose();
    this.disposed = true;
    this.clearRun();
    this.game.gfx.scene.remove(this.group);
    this.game.gfx.scene.remove(this.dynGroup);
    this.kitGeo?.dispose();
    this.podGeo?.dispose();
    this.ring.remove();
    this.sprouts.forEach((s) => s.remove());
    this.hud?.remove();
    delete (this.game as any).seedVaultHeist;
  }
}

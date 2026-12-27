import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { PAY } from './Bank';

const CX = -151, CZ = -198; // vault on the sidewalk, 13 m east of the x = -164 road, 34 m north of z = -164
const ROAD_X = -164;
const NEAR = 300;
const RUN_S = 240;
const LOUD_AT = 65;
const DECAY = 7; // silence per second, hands-free
const PANELS: { x: number; z: number }[] = [ // four panels along the 8 m vault wall
  { x: CX, z: CZ - 3 }, { x: CX, z: CZ - 1 }, { x: CX, z: CZ + 1 }, { x: CX, z: CZ + 3 },
];
const _m = new THREE.Matrix4();
const _c = new THREE.Color();

interface Guard { model: CharacterModel; x: number; z: number; yaw: number; lookT: number; lookYaw: number; homeX: number; homeZ: number; }

export class QuietVaultHeist implements System {
  static anchor = { x: CX, z: CZ, r: 140 };
  private group = new THREE.Group();
  private disposed = false;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#7dffa8', size: 9 };
  private panels!: InstBatch;
  private ring!: ReturnType<typeof inst.add>;
  private bodyGeos: THREE.BufferGeometry[] = [];
  private guards: Guard[] = [];
  private running = false;
  private timeLeft = 0;
  private idx = 0;
  private opened = 0;
  private silent = 0;
  private noise = 0;
  private lastNoiseShown = -1;
  private pulseT = 0;
  private pulseOn = false;
  private checkAcc = 0;

  constructor(private game: Game) {
    (game as any).quietVaultHeist = this;
    this.group.name = 'quiet-vault-heist';
    this.game.gfx.scene.add(this.group);
    this.build();
    this.makePanels();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#a8ffd0;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(false); });
  }

  private build() {
    this.buildVault();
    this.ring = inst.add('ring', { x: CX, y: 0.05, z: CZ, scale: 2.2, color: 0x35e07a, owner: this.group });
    this.ring.setVisible(false);
  }

  private buildVault() {
    const steel: THREE.BufferGeometry[] = [];
    const trim: THREE.BufferGeometry[] = [];
    const box = (arr: THREE.BufferGeometry[], w: number, h: number, d: number, x: number, y: number, z: number, ry = 0) => {
      const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
      if (ry) g.rotateY(ry);
      g.translate(x, y, z);
      arr.push(g);
    };
    box(steel, 1.2, 3.4, 8, CX, 1.7, CZ); // vault slab 8 m long, facing the road
    box(steel, 2.2, 0.35, 8.6, CX + 0.5, 3.5, CZ); // roof lip
    box(steel, 2.2, 0.35, 8.6, CX + 0.5, 0.18, CZ); // foot
    box(trim, 0.12, 3.1, 0.5, CX - 0.62, 1.7, CZ - 3.9);
    box(trim, 0.12, 3.1, 0.5, CX - 0.62, 1.7, CZ + 3.9);
    const geo = mergeGeometries(steel, false);
    if (geo) {
      this.bodyGeos.push(geo);
      const mesh = new THREE.Mesh(geo, mats.std({ color: 0x4a5258, roughness: 0.45, metalness: 0.85 }));
      mesh.castShadow = false; mesh.receiveShadow = true; mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    steel.forEach((g) => g.dispose());
    const tgeo = mergeGeometries(trim, false);
    if (tgeo) {
      this.bodyGeos.push(tgeo);
      const mesh = new THREE.Mesh(tgeo, mats.basic({ color: 0x35e07a }));
      mesh.castShadow = false; mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    trim.forEach((g) => g.dispose());
    // One vault door in the wall face.
    const doorGeo = new THREE.BoxGeometry(0.25, 2.6, 2.4);
    this.bodyGeos.push(doorGeo);
    const door = new THREE.Mesh(doorGeo, mats.std({ color: 0x2c343c, roughness: 0.35, metalness: 0.9 }));
    door.position.set(CX - 0.72, 1.3, CZ); door.castShadow = false; door.matrixAutoUpdate = false; door.updateMatrix();
    this.group.add(door);
    const wheelGeo = new THREE.BoxGeometry(0.18, 0.9, 0.9);
    this.bodyGeos.push(wheelGeo);
    const wheel = new THREE.Mesh(wheelGeo, mats.std({ color: 0xc9a24a, roughness: 0.4, metalness: 0.8 }));
    wheel.position.set(CX - 0.88, 1.3, CZ); wheel.castShadow = false; wheel.matrixAutoUpdate = false; wheel.updateMatrix();
    this.group.add(wheel);
  }

  private makePanels() {
    this.panels = inst.batch('box', 4, { owner: this.group, base: new THREE.Matrix4().makeScale(1.6, 2.2, 0.35), color: 0xffd23f });
    this.refreshPanels();
  }

  private refreshPanels() {
    for (let i = 0; i < 4; i++) {
      const p = PANELS[i];
      _m.makeTranslation(p.x - 0.7, 1.1, p.z);
      this.panels.setMatrixAt(i, _m);
      const open = i < this.idx;
      this.panels.setColorAt(i, _c.setHex(open ? 0x2a8f57 : i === this.idx && this.running ? (this.pulseOn ? 0xffd23f : 0x35e07a) : 0xffd23f));
      this.panels.handles[i].setVisible(true);
    }
  }

  private dropGuards() {
    for (const g of this.guards) this.group.remove(g.model.object);
    this.guards.length = 0;
  }

  private makeGuards() { // run only: spawned on start, dropped on stop
    const spots = [
      { x: CX - 3, z: CZ - 4 }, { x: CX + 3, z: CZ }, { x: CX - 3, z: CZ + 4 },
    ];
    spots.forEach((s, i) => {
      const m = new CharacterModel(MODELS[i % 2 ? 'woman' : 'man']);
      m.applyLook(randomLook('police', i % 2 === 1, () => 0.11 + i * 0.19));
      m.object.position.set(s.x, 0, s.z);
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.group.add(m.object);
      this.guards.push({ model: m, x: s.x, z: s.z, yaw: i % 2 ? Math.PI : 0, lookT: 0, lookYaw: 0, homeX: s.x, homeZ: s.z });
    });
  }

  private openNow(): boolean { const h = this.game.gfx.timeOfDay; return h >= 22 || h < 3; }
  start() { this.startHeist(); }
  busy() { return this.running; }

  private startHeist() {
    if (this.running) return;
    this.running = true;
    this.timeLeft = RUN_S; this.idx = 0; this.opened = 0; this.silent = 0; this.noise = 0;
    this.pulseOn = true;
    this.makeGuards();
    this.refreshPanels();
    this.showRing();
    this.blip.x = PANELS[0].x; this.blip.z = PANELS[0].z;
    this.game.bus.emit('mission', { kind: 'start', id: 'quiet-vault-heist', text: 'Open 4 vault panels in silence' });
    this.game.hud.toast('QUIET VAULT', 'Each creak spends silence - let the meter fall before the next panel');
    (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5 });
  }

  stop(pass: boolean) {
    if (!this.running) return;
    this.running = false;
    this.dropGuards();
    this.ring.setVisible(false);
    this.refreshPanels();
    this.setHud('');
    this.game.bus.emit('mission', { kind: pass ? 'pass' : 'fail', id: 'quiet-vault-heist' });
  }

  private showRing() {
    const p = PANELS[this.idx];
    if (!p) { this.ring.setVisible(false); return; }
    this.ring.set(p.x - 0.7, 0.06, p.z, 2.2);
    this.ring.setVisible(true);
    this.blip.x = p.x; this.blip.z = p.z;
  }

  private nearestGuardDist(x: number, z: number): number {
    let best = 1e9;
    for (const g of this.guards) best = Math.min(best, Math.hypot(g.x - x, g.z - z));
    const peds: { position?: { x: number; z: number } }[] = (this.game as any).pedestrians?.peds ?? [];
    for (let i = 0; i < peds.length; i++) {
      const p = peds[i].position;
      if (p) best = Math.min(best, Math.hypot(p.x - x, p.z - z));
    }
    return best;
  }

  private openPanel() {
    if (!this.running || this.idx >= 4) return;
    const p = PANELS[this.idx];
    const player = this.game.player;
    const gd = this.nearestGuardDist(p.x, p.z);
    let creak = 24 + Math.random() * 6;
    if (gd < 10) creak += 14;
    if (!player.vehicle && player.moveSpeed > 3.2) creak += 8;
    this.noise = Math.min(100, this.noise + creak);
    this.opened++; this.idx++;
    const loud = this.noise >= LOUD_AT;
    if (loud) {
      this.timeLeft = Math.max(0, this.timeLeft - 10);
      try { this.game.wanted?.addHeat?.(25); } catch { /* wanted optional */ }
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'loud vault panel' });
      this.game.hud.toast(`PANEL ${this.opened}/4 LOUD`, `+${PAY.petty} dollars, -10 seconds, +25 heat`);
      for (const g of this.guards) if (Math.hypot(g.x - p.x, g.z - p.z) < 14) { g.lookT = 3; g.lookYaw = Math.atan2(p.x - g.x, p.z - g.z); }
    } else {
      this.silent++;
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'silent vault panel' });
      this.game.hud.toast(`PANEL ${this.opened}/4 SILENT`, `+${PAY.job} dollars - noise ${Math.round(this.noise)}%`);
    }
    (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: loud ? 0.8 : 0.4 });
    if (this.noise >= 100) {
      this.game.hud.toast('THE STREET WOKE UP', 'Noise meter full - heist blown');
      this.stop(false);
      return;
    }
    if (this.idx >= 4) {
      if (this.silent === 4) {
        this.game.bus.emit('cash', { amount: PAY.heist, reason: 'quiet vault heist' });
        this.game.hud.toast('QUIET VAULT BANKED', `All 4 silent - bonus +${PAY.heist} dollars`);
      } else {
        this.game.hud.toast('VAULT DONE', `${this.silent} of 4 silent - no heist bonus`);
      }
      this.stop(true);
      return;
    }
    this.refreshPanels();
    this.showRing();
  }

  private stepGuard(g: Guard, dt: number, distToCam: number) {
    let speed = 0;
    if (g.lookT > 0) {
      g.lookT -= dt;
      g.yaw += Math.atan2(Math.sin(g.lookYaw - g.yaw), Math.cos(g.lookYaw - g.yaw)) * Math.min(1, dt * 5);
    } else {
      const lo = CX - 8, hi = CX + 8;
      const target = g.x > g.homeX ? lo : hi;
      const dx = target - g.x;
      if (Math.abs(dx) < 0.8) g.homeX = g.homeX === lo ? hi : lo;
      else {
        const want = dx > 0 ? Math.PI / 2 : -Math.PI / 2;
        g.yaw += Math.atan2(Math.sin(want - g.yaw), Math.cos(want - g.yaw)) * Math.min(1, dt * 5);
        g.x += Math.sin(g.yaw) * 1.5 * dt;
        speed = 1.5;
      }
    }
    if (distToCam < 120) {
      g.model.object.position.set(g.x, 0, g.z);
      g.model.object.rotation.y = g.yaw;
      g.model.locomote(speed);
      g.model.update(dt);
    }
  }

  private offer() {
    const p = this.game.player.position;
    if (this.game.dead || this.game.player.vehicle) return;
    const near = (x: number, z: number, r: number) => (p.x - x) ** 2 + (p.z - z) ** 2 < r * r;
    if (this.running) {
      const panel = PANELS[this.idx];
      if (panel && near(panel.x, panel.z, 3.5)) {
        (this.game as any).interact?.offer({
          id: 'quiet-vault-panel', x: panel.x, y: 1, z: panel.z, r: 3.5, priority: 5,
          label: this.noise >= LOUD_AT - 24 ? `Creak panel - noise ${Math.round(this.noise)}% (wait?)` : `Creak panel ${this.idx + 1} of 4`,
          act: () => this.openPanel(),
        });
      }
      return;
    }
    if (!near(CX, CZ, 10) && !near(ROAD_X + 14, CZ, 10)) return;
    if (!this.openNow()) {
      this.setHud('QUIET VAULT  22:00-03:00');
      (this.game as any).interact?.offer({
        id: 'quiet-vault-closed', x: CX, y: 1, z: CZ, r: 9, priority: 3,
        label: 'Quiet Vault - closed, opens 22:00',
        act: () => this.game.hud.toast('CLOSED', 'Quiet Vault runs 22:00-03:00'),
      });
      return;
    }
    this.setHud('');
    (this.game as any).interact?.offer({
      id: 'quiet-vault-start', x: CX, y: 1, z: CZ, r: 9, priority: 5,
      label: `Quiet Vault Heist - 4 panels, up to ${PAY.heist} dollars`,
      act: () => this.startHeist(),
    });
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const distSq = dx * dx + dz * dz;
    this.group.visible = distSq < NEAR * NEAR;
    if (!this.group.visible) return;
    const camDist = Math.sqrt(distSq);
    if (this.running) this.game.frameBlips.push(this.blip);
    this.offer();
    for (const g of this.guards) this.stepGuard(g, dt, camDist);
    if (!this.running) return;
    this.timeLeft -= dt;
    if (this.timeLeft <= 0) {
      this.timeLeft = 0;
      this.game.hud.toast('TIME UP', `${this.opened} of 4 panels opened`);
      this.stop(false);
      return;
    }
    this.noise = Math.max(0, this.noise - DECAY * dt);
    this.checkAcc += dt;
    if (this.checkAcc >= 1) { this.checkAcc = 0; this.lastNoiseShown = -1; }
    this.pulseT -= dt;
    if (this.pulseT <= 0) { this.pulseT = 0.4; this.pulseOn = !this.pulseOn; this.refreshPanels(); }
    const shown = Math.round(this.noise);
    if (shown !== this.lastNoiseShown) {
      this.lastNoiseShown = shown;
      this.setHud(`QUIET VAULT  Panel ${Math.min(this.idx + 1, 4)}/4  ${Math.ceil(this.timeLeft)}s  NOISE ${shown}%${shown >= LOUD_AT ? ' LOUD' : ''}  Silent ${this.silent}`);
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  debug() {
    return {
      active: this.running, visible: this.group.visible, idx: this.idx, opened: this.opened,
      silent: this.silent, noise: Math.round(this.noise), timeLeft: Math.round(this.timeLeft),
      guards: this.guards.length, open: this.openNow(),
    };
  }

  dispose() {
    this.disposed = true;
    this.stop(false);
    this.dropGuards();
    this.panels?.dispose();
    this.ring.remove();
    for (const g of this.bodyGeos) g.dispose();
    this.game.gfx.scene.remove(this.group);
    this.guards.length = 0;
    this.hud?.remove();
    delete (this.game as any).quietVaultHeist;
  }
}

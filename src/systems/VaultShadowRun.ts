import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from '../systems/Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { los } from '../ai/Cover';

// Vault Shadow Run: guards sweep light cones along the sidewalk at (-153, 205).
// Doorway shadows break line of sight, so cross between shadows instead of sprinting past a cone.
const CX = -164, CZ = 205;
const SX = -153; // sidewalk, 11 m east of the road centre at x = -164
const START_Z = 205;
const VAULT_Z = 176; // 12 m north of the road centre at z = 164
const VIEW = 13, HALF = 0.55, RUN_S = 240, NEAR = 300;
const _eye = new THREE.Vector3(), _you = new THREE.Vector3();

interface Guard {
  model: CharacterModel;
  cone: THREE.Mesh;
  mat: THREE.MeshBasicMaterial;
  x0: number; z0: number; x1: number; z1: number;
  t: number; dir: number; speed: number; pause: number; phase: number;
  alert: number; sees: boolean; grazeCd: number;
}

export class VaultShadowRun implements System {
  static anchor = { x: CX, z: CZ, r: 130 };
  private group = new THREE.Group();
  private dyn = new THREE.Group();
  private guards: Guard[] = [];
  private coneGeo: THREE.BufferGeometry | null = null;
  private coneMats: THREE.Material[] = [];
  private myGeos: THREE.BufferGeometry[] = [];
  private handles: InstHandle[] = [];
  private blip: Blip = { x: SX, z: VAULT_Z, color: '#ff3b8d', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private timeLeft = RUN_S;
  private grazes = 0;
  private fullHits = 0;
  private checkT = 0;
  private vaultOpen = false;
  private vaultDoor: THREE.Group | null = null;
  private vaultGlow: THREE.MeshBasicMaterial | null = null;
  private shadowZones: { x: number; z: number }[] = [];
  private runs = 0;

  constructor(private game: Game) {
    (game as any).vaultShadowRun = this;
    void (game as any).pedestrians?.peds; // city peds checked first; local guards below are the guarantee
    void game.wanted; void (game as any).missions;
    this.group.name = 'vault-shadow-run';
    this.dyn.name = 'vault-shadow-run-dyn';
    this.group.add(this.dyn);
    game.gfx.scene.add(this.group);
    this.build();
    this.makeGuards();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.fail('You went down'); });
  }

  busy(): boolean { return this.active; }
  debug() {
    return {
      active: this.active, visible: this.group.visible, guards: this.guards.length,
      timeLeft: Math.max(0, Math.round(this.timeLeft)), grazes: this.grazes, fullHits: this.fullHits,
      vaultOpen: this.vaultOpen, runs: this.runs, open: this.open(),
      pedestrians: !!(this.game as any).pedestrians, wanted: !!this.game.wanted, missions: !!(this.game as any).missions,
    };
  }

  private open(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= 22 || h < 3;
  }

  private build() {
    props.add(this.group, 'stall', { x: SX, z: START_Z, rotY: -Math.PI / 2, text: 'VAULT KEY', color: 0xff3b8d });
    props.add(this.group, 'lamp', { x: SX + 1.5, z: START_Z + 4, color: 0xf0b01c });
    props.add(this.group, 'neon', { x: SX + 1, y: 4.2, z: START_Z, rotY: -Math.PI / 2, text: 'VAULT', color: 0x35e0ff });
    props.add(this.group, 'crates', { x: SX + 4.5, z: START_Z + 3, rotY: 0.3 });
    props.add(this.group, 'barrels', { x: SX + 4.5, z: START_Z - 3, rotY: -0.2 });
    props.add(this.group, 'cones', { x: SX - 1.2, z: START_Z + 6, rotY: Math.PI / 2 });
    this.shadowZones = [213, 204, 195, 186, 178].map((z) => ({ x: SX, z }));
    const walls: THREE.BufferGeometry[] = [], trims: THREE.BufferGeometry[] = [];
    const box = (parts: THREE.BufferGeometry[], w: number, h: number, d: number, x: number, y: number, z: number) => {
      const g = new THREE.BoxGeometry(w, h, d).toNonIndexed(); g.translate(x, y, z); parts.push(g);
    };
    for (const s of this.shadowZones) {
      box(walls, 0.3, 3.4, 3.4, SX + 2.5, 1.7, s.z); // recess wall (building face)
      box(walls, 0.6, 3.4, 0.5, SX + 2.2, 1.7, s.z - 1.6);
      box(walls, 0.6, 3.4, 0.5, SX + 2.2, 1.7, s.z + 1.6);
      box(walls, 0.6, 0.4, 3.7, SX + 2.2, 3.2, s.z);
      box(trims, 0.1, 0.18, 3.7, SX + 1.85, 3.0, s.z);
      box(trims, 0.1, 3.0, 0.18, SX + 1.85, 1.5, s.z - 1.6);
      box(trims, 0.1, 3.0, 0.18, SX + 1.85, 1.5, s.z + 1.6);
      this.handles.push(inst.add('shadow', { x: SX - 0.5, y: 0.06, z: s.z, scale: 2.4, color: 0x000000, owner: this.group }));
    }
    this.mergeInto(walls, mats.std({ color: 0x23262e, roughness: 0.9 }));
    this.mergeInto(trims, mats.basic({ color: 0xffc833 }));
    // Vault cell: steel door in the wall at the end of the sidewalk.
    const frame: THREE.BufferGeometry[] = [], steel: THREE.BufferGeometry[] = [];
    box(frame, 0.4, 3.6, 3.6, SX + 2.5, 1.8, VAULT_Z);
    box(frame, 0.7, 0.5, 3.8, SX + 2.2, 3.55, VAULT_Z);
    box(steel, 0.35, 2.9, 2.3, SX + 2.15, 1.45, VAULT_Z);
    box(steel, 0.1, 2.5, 0.2, SX + 1.92, 1.45, VAULT_Z - 0.7);
    box(steel, 0.1, 2.5, 0.2, SX + 1.92, 1.45, VAULT_Z + 0.7);
    this.mergeInto(frame, mats.std({ color: 0x3a3f4a, roughness: 0.6, metalness: 0.6 }));
    this.mergeInto(steel, mats.std({ color: 0x5a6472, roughness: 0.35, metalness: 0.85 }));
    this.vaultGlow = mats.uniqueBasic({ color: 0xff3b8d, transparent: true, opacity: 0.9 });
    const strip = new THREE.Mesh(new THREE.PlaneGeometry(2.0, 0.25), this.vaultGlow);
    strip.position.set(SX + 1.9, 2.95, VAULT_Z); strip.rotation.y = -Math.PI / 2;
    this.vaultDoor = new THREE.Group(); this.vaultDoor.add(strip); this.group.add(this.vaultDoor);
    this.handles.push(inst.add('ring', { x: SX, y: 0.05, z: VAULT_Z, scale: 2.2, color: 0xff3b8d, owner: this.group }));
    this.handles.push(inst.add('ring', { x: SX, y: 0.05, z: START_Z, scale: 2.2, color: 0x35e0ff, owner: this.group }));
    this.handles.push(inst.add('beam', { x: SX, y: 0, z: VAULT_Z, sx: 1.4, sy: 12, sz: 1.4, color: 0xff3b8d, owner: this.group, visible: false }));
  }

  private mergeInto(parts: THREE.BufferGeometry[], mat: THREE.Material) {
    if (!parts.length) return;
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.myGeos.push(geo);
    const mesh = new THREE.Mesh(geo, mat);
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
  }

  private makeGuards() {
    const defs: [number, number, number, number, number][] = [
      [SX + 2, 212, SX + 2, 198, 1.3],
      [SX - 2, 200, SX - 2, 188, 1.1],
      [SX + 1.5, 192, SX + 1.5, 180, 1.2],
      [SX - 1.5, 208, SX - 1.5, 184, 0.9],
    ];
    this.coneGeo = new THREE.CircleGeometry(VIEW, 16, -Math.PI / 2 - HALF, HALF * 2).rotateX(-Math.PI / 2);
    this.myGeos.push(this.coneGeo);
    defs.forEach((d, i) => {
      const m = new CharacterModel(i % 2 ? MODELS.woman : MODELS.man);
      m.applyLook(randomLook('police', i % 2 === 1, () => 0.2 + i * 0.13));
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      const mat = mats.uniqueBasic({ color: 0x66ff99, transparent: true, opacity: 0.22, depthWrite: false });
      this.coneMats.push(mat);
      const cone = new THREE.Mesh(this.coneGeo!, mat);
      cone.renderOrder = 2; cone.castShadow = false;
      this.dyn.add(cone);
      this.dyn.add(m.object);
      this.guards.push({
        model: m, cone, mat, x0: d[0], z0: d[1], x1: d[2], z1: d[3],
        t: Math.random() * 0.5, dir: 1, speed: d[4], pause: 0, phase: i * 1.7,
        alert: 0, sees: false, grazeCd: 0,
      });
    });
  }

  private start() {
    if (this.active) return;
    if (!this.open()) { this.game.hud.toast('VAULT CLOSED', 'Shadow runs run 22:00 to 03:00'); return; }
    if (this.game.player.vehicle) { this.game.hud.toast('ON FOOT', 'Park up and slip in on foot'); return; }
    this.active = true; this.runs++; this.timeLeft = RUN_S;
    this.grazes = 0; this.fullHits = 0; this.checkT = 0; this.vaultOpen = false;
    for (const g of this.guards) { g.alert = 0; g.sees = false; g.grazeCd = 0; }
    this.game.bus.emit('mission', { kind: 'start', id: 'vault-shadow-run', text: 'Slip between the shadows - reach the vault cell' });
    this.game.hud.toast('SHADOW RUN', 'Shadows break the cone. Full hit = 20 heat.');
    try { (this.game as any).missions?.bark?.('vex', 'Cross between the shadows. Do not stand in the light.'); } catch { /* optional */ }
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
  }

  private finish(ok: boolean, why: string) {
    if (!this.active) return;
    this.active = false;
    if (ok && !this.vaultOpen) this.vaultOpen = true;
    this.game.bus.emit('mission', { kind: ok ? 'pass' : 'fail', id: 'vault-shadow-run', text: why });
    if (ok) {
      const pay = this.fullHits === 0 ? PAY.heist : PAY.big;
      this.game.bus.emit('cash', { amount: pay, reason: 'vault shadow run' });
      this.game.hud.toast(this.fullHits === 0 ? 'CLEAN RUN' : 'VAULT OPEN', `+${pay} dollars - ${this.grazes} grazes`);
    } else this.game.hud.toast('RUN FAILED', why);
    if (this.vaultGlow) this.vaultGlow.color.setHex(ok ? 0x3cdc5a : 0xff3b8d);
    this.setHud('');
  }

  private fail(why: string) { this.finish(false, why); }

  stop() { if (this.active) this.fail('Run abandoned'); }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private inShadow(x: number, z: number): boolean {
    for (const s of this.shadowZones) {
      const dx = x - s.x, dz = z - s.z;
      if (dx * dx + dz * dz < 2.6 * 2.6) return true;
    }
    return false;
  }

  private stepGuard(g: Guard, dt: number) {
    if (g.pause > 0) {
      g.pause -= dt;
      g.model.locomote(0);
    } else {
      const len = Math.hypot(g.x1 - g.x0, g.z1 - g.z0) || 1;
      g.t += g.dir * g.speed * dt / len;
      if (g.t > 1) { g.t = 1; g.dir = -1; g.pause = 1.6 + (Math.sin(this.game.time * 0.7 + g.phase) * 0.5 + 0.5); }
      if (g.t < 0) { g.t = 0; g.dir = 1; g.pause = 1.6 + (Math.sin(this.game.time * 0.7 + g.phase) * 0.5 + 0.5); }
      g.model.locomote(g.speed);
    }
    const x = g.x0 + (g.x1 - g.x0) * g.t, z = g.z0 + (g.z1 - g.z0) * g.t;
    const moving = g.pause <= 0 && (g.z1 !== g.z0);
    let yaw: number;
    if (moving) {
      yaw = Math.atan2((g.x1 - g.x0) * g.dir, (g.z1 - g.z0) * g.dir);
      yaw += Math.sin(this.game.time * 0.9 + g.phase) * 0.35;
    } else {
      yaw = (g.phase % 2 < 1 ? 0 : Math.PI) + Math.sin(this.game.time * 1.1 + g.phase) * 0.85;
    }
    g.model.object.position.set(x, 0, z);
    g.model.object.rotation.y = yaw;
    g.cone.position.set(x, 0.08, z);
    g.cone.rotation.y = yaw;
    g.model.update(dt);
    return { x, z, yaw };
  }

  private checkCones() {
    const p = this.game.player.position;
    if (this.game.player.vehicle || this.game.dead) return;
    const px = p.x, pz = p.z;
    for (const g of this.guards) {
      const dx = px - g.cone.position.x, dz = pz - g.cone.position.z;
      const dist = Math.hypot(dx, dz);
      const off = Math.atan2(dx, dz) - g.cone.rotation.y;
      const ang = Math.abs(Math.atan2(Math.sin(off), Math.cos(off)));
      const inCone = dist < VIEW && ang < HALF;
      const shadow = this.inShadow(px, pz);
      let sees = false;
      if (inCone && !shadow && dist < 90) {
        try { sees = los(this.game, _eye.set(g.cone.position.x, 1.6, g.cone.position.z), _you.set(px, p.y + 0.6, pz)); } catch { sees = true; }
      }
      const was = g.sees;
      g.sees = sees;
      const rate = sees ? (this.game.player.crouch ? 0.6 : 1.15) * (1.35 - dist / VIEW) : -0.55;
      g.alert = Math.max(0, Math.min(1, g.alert + rate * 0.1));
      if (sees && !was && dist < 4) g.alert = Math.min(1, g.alert + 0.3);
      if (was && !sees && g.alert > 0.3 && g.grazeCd <= 0) {
        g.grazeCd = 2.5; this.grazes++; this.timeLeft -= 10;
        this.game.hud.toast('CONE GRAZE', '10 seconds lost - find a shadow');
      }
      if (g.alert >= 1) {
        g.alert = 0; this.fullHits++;
        try { this.game.wanted.addHeat(20); } catch { /* wanted optional */ }
        this.game.bus.emit('crime', { kind: 'vault-shadow-spotted', heat: 20, position: p.clone() });
        this.game.hud.toast('FULL CONE HIT', '+20 heat - shadows break the line');
        try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.4 }); } catch { /* optional */ }
      }
      g.mat.color.setHex(g.alert > 0.6 ? 0xff4433 : g.alert > 0.05 ? 0xffc833 : 0x66ff99);
      g.mat.opacity = g.alert > 0.05 ? 0.35 : 0.2;
    }
  }

  update(dt: number) {
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { this.setHud(''); return; }
    const p = this.game.player.position;
    const distToStart = Math.hypot(p.x - SX, p.z - START_Z);
    const distToVault = Math.hypot(p.x - SX, p.z - VAULT_Z);
    const interact = (this.game as any).interact;
    if (!this.active && !this.game.player.vehicle && !this.game.dead && distToStart < 5 && this.open()) {
      interact?.offer({
        id: 'vault-shadow-start', x: SX, y: 1, z: START_Z, r: 4, priority: 4,
        label: `Shadow run - ${RUN_S / 60} minutes - clean run +${PAY.heist} dollars`,
        act: () => this.start(),
      });
    }
    if (this.active && !this.game.player.vehicle && !this.game.dead && distToVault < 3.5) {
      interact?.offer({
        id: 'vault-shadow-open', x: SX, y: 1, z: VAULT_Z, r: 3.5, priority: 5, hold: 1.5,
        label: 'Open the vault cell', act: () => this.finish(true, 'Vault cell opened'),
      });
    }
    for (const g of this.guards) {
      if (g.grazeCd > 0) g.grazeCd -= d;
      this.stepGuard(g, d);
    }
    if (this.active) {
      this.timeLeft -= d;
      if (this.timeLeft <= 0) { this.fail('Out of time'); }
      else {
        this.checkT -= d;
        if (this.checkT <= 0) { this.checkT = 0.1; this.checkCones(); }
        const worst = this.guards.reduce((m, g) => Math.max(m, g.alert), 0);
        const secs = Math.max(0, Math.ceil(this.timeLeft));
        this.setHud(`VAULT ${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')} - grazes ${this.grazes} - hits ${this.fullHits}${worst > 0.05 ? ` - CONE ${Math.round(worst * 100)}%` : ''}${this.inShadow(p.x, p.z) ? ' - IN SHADOW' : ''}`);
        if (this.handles.length) this.handles[this.handles.length - 1].setVisible(true);
        this.game.frameBlips.push(this.blip);
      }
    } else {
      this.setHud(distToStart < 8 ? (this.open() ? 'VAULT RUN - slip between the shadows' : 'Vault runs 22:00-03:00') : '');
      if (this.handles.length) this.handles[this.handles.length - 1].setVisible(false);
    }
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.group.visible = false;
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    for (const m of this.coneMats) m.dispose();
    if (this.vaultGlow) this.vaultGlow.dispose();
    for (const h of this.handles) h.remove();
    this.hud?.remove();
    delete (this.game as any).vaultShadowRun;
  }
}

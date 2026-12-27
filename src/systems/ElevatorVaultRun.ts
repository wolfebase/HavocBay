import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import RAPIER from '@dimforge/rapier3d-compat';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { props } from '../render/PropKit';
import type { Vehicle } from '../entities/Vehicle';

// S2880: OLD (41,41) block centre (inside a building) -> NEW (-348, 196) beach park;
// shaft front faces the z = 410 street, SHOW SPOT (-104,2,396), 12 m away.
const CX = -348, CZ = 196;
const SX = CX, SZ = CZ;            // glass shaft centre
const TOP_Y = 9;                   // shaft height
const CAGE_TOP = 8;                // cage floor when hoisted
const CAGE_BOTTOM = 0.6;
const CAGE_SPEED = 1.6;
const DOOR_X = CX, DOOR_Z = CZ + 5;   // vault door, south face of the vault block
const GUARD_X = CX, GUARD_Z = CZ + 3.5;
const ENTRY_X = CX, ENTRY_Z = CZ - 3.8;
const NEAR = 350;
const RUN_LIMIT = 90;
const DOOR_LOOK = 3;               // seconds the guard stares at the door (cage blind spot)
const SCAN_LOOK = 3;               // seconds the guard looks away (cage holds, vault crackable)
const VIEW = 11;

export class ElevatorVaultRun implements System {
  static anchor = { x: CX, z: CZ, r: 90 };
  private group = new THREE.Group();
  private cage = new THREE.Group();
  private disposed = false;
  private active = false;
  private phase: 'idle' | 'descend' | 'vault' = 'idle';
  private cageY = CAGE_TOP;
  private timeLeft = RUN_LIMIT;
  private guardTick = 0;           // 1 Hz accumulator, run only
  private guardState: 'door' | 'scan' = 'door';
  private guardPhaseT = DOOR_LOOK;
  private guard: CharacterModel | null = null;
  private van: Vehicle | null = null;
  private ring!: InstHandle;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: ENTRY_X, z: ENTRY_Z, color: '#3cdc5a', size: 9 };
  private myGeos: THREE.BufferGeometry[] = [];
  private myMats: THREE.Material[] = [];
  private cols: RAPIER.Collider[] = [];
  private best = 0;
  private door: THREE.Group | null = null;
  private doorOpenT = 0;
  private cone: THREE.Mesh | null = null;
  private coneMat: THREE.MeshBasicMaterial | null = null;
  private glassMat: THREE.MeshBasicMaterial | null = null;

  constructor(private game: Game) {
    (game as any).elevatorVaultRun = this;
    this.group.name = 'elevator-vault-run';
    this.game.gfx.scene.add(this.group);
    try { this.best = Number(JSON.parse(localStorage.getItem('havocbay-elevator-vault') ?? '{}').best) || 0; } catch { this.best = 0; }
    this.buildShaft();
    this.buildCage();
    this.buildVaultDoor();
    this.buildGuard();
    this.buildDressing();
    this.ensureVan();
    this.ring = inst.add('ring', { x: ENTRY_X, y: 0.06, z: ENTRY_Z, scale: 2, color: 0x3cdc5a, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.fail('You went down - the cage sealed'); });
    const phone = (game as any).phone;
    if (phone && typeof phone.registerApp === 'function') phone.registerApp({
      key: 'elevator-vault', name: 'VAULT LIFT', glyph: 'V', bg: '#1f7a3d',
      rows: () => [
        { t: 'Glass cage vault run', s: this.active ? `Cage ${this.phase === 'descend' ? 'descending' : 'at vault'} - ${Math.max(0, Math.ceil(this.timeLeft))}s` : 'Ride the glass cage in the guard blind spot', c: '#3cdc5a' },
        { t: 'Start at the plaza shaft', s: `${PAY.heist} dollars - watch the guard`, act: () => this.start() },
      ],
    });
  }

  private solid(x: number, y: number, z: number, hx: number, hy: number, hz: number) {
    try { this.cols.push(this.game.world.createCollider(RAPIER.ColliderDesc.cuboid(hx, hy, hz).setTranslation(x, y + hy, z).setFriction(0.9))); } catch { /* no collider */ }
  }

  private box(parts: THREE.BufferGeometry[], w: number, h: number, d: number, x: number, y: number, z: number) {
    const g = new THREE.BoxGeometry(w, h, d);
    g.translate(x, y, z);
    parts.push(g.toNonIndexed());
  }

  private buildShaft() {
    // Steel frame + glass panels: one merged frame mesh, one shared glass mesh.
    const frame: THREE.BufferGeometry[] = [];
    const H = TOP_Y + 0.4;
    for (const sx of [-2, 2]) for (const sz of [-2, 2]) this.box(frame, 0.22, H, 0.22, SX + sx, H / 2, SZ + sz);
    for (let y = 0; y <= TOP_Y + 0.01; y += 3) {
      this.box(frame, 4.3, 0.16, 0.16, SX, y, SZ - 2); this.box(frame, 4.3, 0.16, 0.16, SX, y, SZ + 2);
      this.box(frame, 0.16, 0.16, 4.3, SX - 2, y, SZ); this.box(frame, 0.16, 0.16, 4.3, SX + 2, y, SZ);
    }
    this.box(frame, 4.6, 0.3, 4.6, SX, TOP_Y + 0.25, SZ);           // cap
    this.box(frame, 1.6, 0.5, 1.6, SX, TOP_Y + 0.6, SZ);            // pulley house
    this.box(frame, 5.2, 0.25, 5.2, SX, 0.12, SZ);                  // base plinth
    this.box(frame, 0.18, TOP_Y, 0.18, SX - 2.35, TOP_Y / 2, SZ - 2.35); // guide rails
    this.box(frame, 0.18, TOP_Y, 0.18, SX + 2.35, TOP_Y / 2, SZ + 2.35);
    const merged = mergeGeometries(frame, false);
    frame.forEach((g) => g.dispose());
    if (merged) {
      this.myGeos.push(merged);
      const m = new THREE.Mesh(merged, mats.std({ color: 0x3f4a55, roughness: 0.45, metalness: 0.75 }));
      m.receiveShadow = true; m.matrixAutoUpdate = false; m.updateMatrix();
      this.group.add(m);
    }
    const glassMat = mats.uniqueBasic({ color: 0x9fd8ff, transparent: true, opacity: 0.16, depthWrite: false, side: THREE.DoubleSide });
    this.glassMat = glassMat; this.myMats.push(glassMat);
    const glass = new THREE.Mesh(new THREE.BoxGeometry(3.9, TOP_Y, 3.9), glassMat);
    glass.position.set(SX, TOP_Y / 2, SZ); glass.castShadow = false; glass.userData.noBatch = true;
    this.myGeos.push(glass.geometry);
    this.group.add(glass);
    // Vault block south of the shaft, door on its north face.
    const block: THREE.BufferGeometry[] = [];
    this.box(block, 6.5, 3.2, 2.2, DOOR_X, 1.6, DOOR_Z + 1.3);
    this.box(block, 7.1, 0.3, 2.8, DOOR_X, 3.35, DOOR_Z + 1.3);
    this.box(block, 4.6, 0.25, 1.4, DOOR_X, 0.12, DOOR_Z + 0.4);
    const bm = mergeGeometries(block, false); block.forEach((g) => g.dispose());
    if (bm) {
      this.myGeos.push(bm);
      const m = new THREE.Mesh(bm, mats.std({ color: 0x5a5f66, roughness: 0.8, metalness: 0.4 }));
      m.receiveShadow = true; m.matrixAutoUpdate = false; m.updateMatrix();
      this.group.add(m);
    }
    this.solid(DOOR_X, 0, DOOR_Z + 1.3, 3.2, 1.6, 1.1);
    this.solid(SX, 0, SZ, 2.1, 1.5, 2.1);
  }

  private buildCage() {
    const frame: THREE.BufferGeometry[] = [];
    const w = 1.7, h = 2.3;
    for (const sx of [-w / 2, w / 2]) for (const sz of [-w / 2, w / 2]) this.box(frame, 0.1, h, 0.1, sx, h / 2, sz);
    this.box(frame, w, 0.12, w, 0, 0.06, 0);               // floor
    this.box(frame, w, 0.12, w, 0, h + 0.06, 0);          // roof
    this.box(frame, w + 0.1, 0.1, 0.1, 0, h, -w / 2); this.box(frame, w + 0.1, 0.1, 0.1, 0, h, w / 2);
    this.box(frame, 0.1, 0.1, w + 0.1, -w / 2, h, 0); this.box(frame, 0.1, 0.1, w + 0.1, w / 2, h, 0);
    const merged = mergeGeometries(frame, false); frame.forEach((g) => g.dispose());
    if (merged) {
      this.myGeos.push(merged);
      const m = new THREE.Mesh(merged, mats.std({ color: 0xd8a91e, roughness: 0.4, metalness: 0.6 }));
      m.castShadow = false; m.userData.noBatch = true;
      this.cage.add(m);
    }
    const glassMat = mats.uniqueBasic({ color: 0xbfe6ff, transparent: true, opacity: 0.22, depthWrite: false, side: THREE.DoubleSide });
    this.myMats.push(glassMat);
    const glass = new THREE.Mesh(new THREE.BoxGeometry(w - 0.06, h - 0.1, w - 0.06), glassMat);
    glass.position.y = h / 2; glass.castShadow = false; glass.userData.noBatch = true;
    this.myGeos.push(glass.geometry);
    this.cage.add(glass);
    const lamp = new THREE.Mesh(new THREE.BoxGeometry(0.7, 0.05, 0.7), mats.std({ color: 0xfff4d0, emissive: 0xffd9a0, emissiveIntensity: 1.2 }));
    lamp.position.y = h + 0.12; lamp.userData.noBatch = true;
    this.cage.add(lamp);
    this.cage.position.set(SX, CAGE_TOP, SZ);
    this.group.add(this.cage);
  }

  private buildVaultDoor() {
    const door = new THREE.Group();
    const mat = mats.unique({ color: 0x2f6f4a, roughness: 0.45, metalness: 0.7, emissive: 0x2aff5a, emissiveIntensity: 0.15 });
    this.myMats.push(mat);
    const slabGeo = new THREE.BoxGeometry(2.6, 2.6, 0.28);
    this.myGeos.push(slabGeo);
    const slab = new THREE.Mesh(slabGeo, mat);
    slab.position.set(1.3, 1.3, 0); slab.castShadow = false; slab.userData.noBatch = true;
    door.add(slab);
    const wheelGeo = new THREE.TorusGeometry(0.5, 0.09, 8, 16);
    this.myGeos.push(wheelGeo);
    const wheel = new THREE.Mesh(wheelGeo, mats.std({ color: 0xc9a227, roughness: 0.35, metalness: 0.8 }));
    wheel.position.set(1.3, 1.3, -0.2); wheel.userData.noBatch = true;
    door.add(wheel);
    const glow = new THREE.Mesh(new THREE.PlaneGeometry(2.2, 2.2), mats.uniqueBasic({ color: 0xffd23f, transparent: true, opacity: 0 }));
    (glow.material as THREE.MeshBasicMaterial).transparent = true;
    this.myMats.push(glow.material);
    glow.position.set(1.3, 1.3, 0.2); glow.rotation.y = Math.PI;
    door.add(glow);
    door.position.set(DOOR_X - 1.3, 0, DOOR_Z - 0.1);
    this.group.add(door);
    this.door = door;
    this.door.userData.glow = glow;
  }

  private buildGuard() {
    const m = new CharacterModel(MODELS.man);
    m.applyLook(randomLook('gang', false, () => 0.53));
    m.object.position.set(GUARD_X, 0, GUARD_Z);
    m.object.rotation.y = 0; // faces +z, at the vault door
    m.whenReady.then(() => { if (!this.disposed) m.play('idle', 0); }).catch(() => {});
    this.group.add(m.object);
    this.guard = m;
    // Sight cone: green while he watches the door, red while he scans the cage side.
    const geo = new THREE.CircleGeometry(VIEW, 16, -Math.PI / 2 - 0.55, 1.1).rotateX(-Math.PI / 2);
    this.myGeos.push(geo);
    this.coneMat = mats.uniqueBasic({ color: 0x3cdc5a, transparent: true, opacity: 0.22, depthWrite: false });
    this.myMats.push(this.coneMat);
    this.cone = new THREE.Mesh(geo, this.coneMat);
    this.cone.position.set(GUARD_X, 0.07, GUARD_Z);
    this.cone.rotation.y = 0;
    this.cone.renderOrder = 1;
    this.group.add(this.cone);
  }

  private buildDressing() {
    props.add(this.group, 'neon', { x: SX + 2.35, y: 4.6, z: SZ, rotY: Math.PI / 2, text: 'VAULT', color: 0x2aff5a });
    props.add(this.group, 'floodlight', { x: CX + 7, z: CZ + 4, rotY: -Math.PI / 2, color: 0x2aff5a });
    props.add(this.group, 'lamp', { x: CX - 7, z: CZ + 6 });
    props.add(this.group, 'lamp', { x: CX + 6, z: CZ - 7 });
    props.add(this.group, 'crates', { x: CX - 6.5, z: CZ - 5.5, rotY: 0.3 });
    props.add(this.group, 'barrels', { x: CX + 6.5, z: CZ - 5, rotY: 0.2 });
    props.add(this.group, 'pallets', { x: CX - 6, z: CZ + 6.5, rotY: -0.2 });
    props.add(this.group, 'bench', { x: CX - 6, z: CZ - 1, rotY: Math.PI / 2 });
    props.add(this.group, 'cones', { x: CX + 5, z: CZ - 6, rotY: Math.PI / 2 });
  }

  private ensureVan() {
    if (this.van && !this.van.destroyed) return;
    try {
      const v = this.game.spawnVehicle('van', new THREE.Vector3(CX - 9.5, 0.9, CZ - 2), -Math.PI / 2, 0x2a6f3a); // van west
      v.input.handbrake = true;
      this.van = v;
    } catch { this.van = null; }
  }

  private start() {
    if (this.active) return;
    const p = this.game.player.position;
    if (p.y > 2.5 || this.game.player.vehicle) return;
    this.active = true;
    this.phase = 'descend';
    this.cageY = CAGE_TOP;
    this.timeLeft = RUN_LIMIT;
    this.guardTick = 0;
    this.guardState = 'door';
    this.guardPhaseT = DOOR_LOOK;
    this.doorOpenT = 0;
    if (this.door) { this.door.rotation.y = 0; const g = this.door.userData.glow as THREE.Mesh | undefined; if (g) (g.material as THREE.MeshBasicMaterial).opacity = 0; }
    if (this.guard) { this.guard.object.visible = true; this.guard.object.position.set(GUARD_X, 0, GUARD_Z); }
    this.cage.position.set(SX, this.cageY, SZ);
    this.game.player.frozen = true;
    this.game.player.teleport(new THREE.Vector3(SX, this.cageY, SZ));
    this.game.bus.emit('mission', { kind: 'start', id: 'elevator-vault-run', text: 'Ride the glass cage down while the guard watches the door' });
    this.game.hud.toast('GLASS CAGE', 'Descend while the guard watches the door - hold when he looks away');
    this.playSound('/assets/audio/kenney-interface-sounds/bong_001.ogg', 0.5);
  }

  // 1 Hz only, and only while a run is active: flip door/scan, aim the guard, colour the cone.
  private guardTickStep() {
    this.guardPhaseT -= 1;
    if (this.guardPhaseT <= 0) {
      this.guardState = this.guardState === 'door' ? 'scan' : 'door';
      this.guardPhaseT = this.guardState === 'door' ? DOOR_LOOK : SCAN_LOOK;
    }
    const yaw = this.guardState === 'door' ? 0 : Math.PI; // door: face +z at the door; scan: face the cage
    if (this.guard) { this.guard.object.rotation.y = yaw; this.guard.play('idle', 0.1); }
    if (this.cone) this.cone.rotation.y = yaw;
    if (this.coneMat) this.coneMat.color.setHex(this.guardState === 'door' ? 0x3cdc5a : 0xff5544);
  }

  private crack() {
    if (!this.active || this.phase !== 'vault') return;
    if (this.guardState === 'door') {
      this.game.hud.toast('GUARD IS WATCHING THE DOOR', 'Wait until he looks away');
      this.playSound('/assets/audio/kenney-interface-sounds/back_001.ogg', 0.4);
      return;
    }
    this.finish();
  }

  private finish() {
    this.active = false;
    this.phase = 'idle';
    this.game.player.frozen = false;
    this.doorOpenT = 1;
    if (this.door) this.door.rotation.y = -1.25;
    const glow = this.door?.userData.glow as THREE.Mesh | undefined;
    if (glow) (glow.material as THREE.MeshBasicMaterial).opacity = 0.85;
    this.ring.setVisible(true);
    this.game.bus.emit('cash', { amount: PAY.heist, reason: 'elevator vault run complete' });
    try { this.game.wanted?.addHeat(100); } catch { /* heat optional */ }
    this.game.bus.emit('mission', { kind: 'pass', id: 'elevator-vault-run' });
    this.game.hud.toast('VAULT CRACKED', `+${PAY.heist} dollars - get out of the plaza`);
    this.playSound('/assets/audio/kenney-interface-sounds/bong_001.ogg', 0.6);
    this.best = Math.max(this.best, 1);
    try { localStorage.setItem('havocbay-elevator-vault', JSON.stringify({ best: this.best })); } catch { /* private mode */ }
  }

  private fail(why: string) {
    if (!this.active) return;
    this.active = false;
    this.phase = 'idle';
    this.game.player.frozen = false;
    this.game.bus.emit('mission', { kind: 'fail', id: 'elevator-vault-run' });
    this.game.hud.toast('VAULT RUN FAILED', why);
    if (this.door) this.door.rotation.y = 0;
    const glow = this.door?.userData.glow as THREE.Mesh | undefined;
    if (glow) (glow.material as THREE.MeshBasicMaterial).opacity = 0;
  }

  private playSound(path: string, volume: number) {
    try { (this.game as any).audio?.play(path, { volume }); } catch { /* no audio yet */ }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const near = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { this.setHud(''); return; }
    const d = Math.min(dt, 0.05);
    if (this.guard) { if (cam.x * cam.x + cam.z * cam.z < 1e9 && Math.hypot(cam.x - GUARD_X, cam.z - GUARD_Z) < 120) this.guard.update(d); }
    if (!this.active) {
      this.ensureVan();
      this.cage.position.set(SX, CAGE_TOP, SZ);
      if (this.doorOpenT > 0 && this.door && this.door.rotation.y > -1.25) this.door.rotation.y = Math.max(-1.25, this.door.rotation.y - d * 0.6);
      const p = this.game.player.position;
      const nearEntry = (p.x - ENTRY_X) ** 2 + (p.z - ENTRY_Z) ** 2 < 49;
      this.setHud(nearEntry ? (this.best ? `GLASS CAGE VAULT - best cracked - ride the blind spot` : 'GLASS CAGE VAULT - ride it while the guard watches the door') : '');
      this.ring.set(ENTRY_X, 0.06, ENTRY_Z, 2 + Math.sin(this.game.time * 3) * 0.3);
      this.ring.setVisible(true);
      if (this.blip.x !== ENTRY_X || this.blip.z !== ENTRY_Z) { this.blip.x = ENTRY_X; this.blip.z = ENTRY_Z; this.blip.color = '#3cdc5a'; }
      this.game.frameBlips.push(this.blip);
      if (!this.game.player.vehicle && !this.game.dead && Math.abs(p.y) < 2.5 && (p.x - ENTRY_X) ** 2 + (p.z - ENTRY_Z) ** 2 < 36) {
        (this.game as any).interact?.offer({ id: 'elevator-vault-start', x: ENTRY_X, y: 1, z: ENTRY_Z, r: 4, priority: 5, hold: 1, label: `Ride glass cage - ${PAY.heist} dollars`, act: () => this.start() });
      }
      return;
    }
    // Run: 1 Hz guard check, timer, phase logic.
    this.timeLeft -= d;
    this.guardTick += d;
    if (this.guardTick >= 1) { this.guardTick = 0; this.guardTickStep(); }
    const blind = this.guardState === 'door'; // guard on the door = blind to the cage
    if (this.phase === 'descend') {
      if (blind) {
        this.cageY = Math.max(CAGE_BOTTOM, this.cageY - CAGE_SPEED * d);
        this.cage.position.set(SX, this.cageY, SZ);
        this.game.player.teleport(new THREE.Vector3(SX, this.cageY, SZ));
        if (this.cageY <= CAGE_BOTTOM + 0.001) {
          this.phase = 'vault';
          this.game.player.frozen = false;
          this.game.player.teleport(new THREE.Vector3(ENTRY_X, 0, ENTRY_Z));
          this.game.hud.toast('CAGE DOWN', 'Crack the vault door while the guard looks away');
        }
      }
      this.setHud(blind ? `GLASS CAGE DESCENDING - ${Math.ceil(this.timeLeft)}s` : `GUARD SCANNING - CAGE HOLDING - ${Math.ceil(this.timeLeft)}s`);
      this.blip.x = SX; this.blip.z = SZ; this.blip.color = '#ff5a3c';
      this.game.frameBlips.push(this.blip);
    } else {
      this.blip.x = DOOR_X; this.blip.z = DOOR_Z; this.blip.color = '#ffd23f';
      this.game.frameBlips.push(this.blip);
      this.ring.set(DOOR_X, 0.06, DOOR_Z - 1.2, 2.2 + Math.sin(this.game.time * 4) * 0.3);
      this.ring.setVisible(true);
      const p = this.game.player.position;
      this.setHud(blind ? `VAULT DOOR - GUARD WATCHING - ${Math.ceil(this.timeLeft)}s` : `VAULT DOOR - HE IS LOOKING AWAY - ${Math.ceil(this.timeLeft)}s`);
      if (!this.game.player.vehicle && !this.game.dead && Math.abs(p.y) < 2.5 && (p.x - DOOR_X) ** 2 + (p.z - DOOR_Z) ** 2 < 20) {
        (this.game as any).interact?.offer({ id: 'elevator-vault-crack', x: DOOR_X, y: 1, z: DOOR_Z, r: 4, priority: 6, hold: 1.5, label: `Hold to crack vault - ${PAY.heist} dollars`, act: () => this.crack() });
      }
    }
    if (this.active && this.timeLeft <= 0) this.fail('Out of time - the cage sealed');
  }

  busy(): boolean { return this.active; }

  debug() {
    return {
      active: this.active,
      visible: this.group.visible,
      phase: this.phase,
      cageY: Math.round(this.cageY * 10) / 10,
      guardState: this.guardState,
      timeLeft: Math.max(0, Math.ceil(this.timeLeft)),
      hasGuard: !!this.guard,
      hasVan: !!this.van && !this.van.destroyed,
    };
  }

  dispose() {
    this.disposed = true;
    this.game.player.frozen = false;
    if (this.van && !this.van.destroyed && this.game.player.vehicle !== this.van) { try { this.game.removeVehicle(this.van); } catch { /* already gone */ } }
    this.van = null;
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    for (const m of this.myMats) m.dispose();
    for (const c of this.cols) { try { this.game.world.removeCollider(c, false); } catch { /* already gone */ } }
    this.cols.length = 0;
    this.ring?.remove();
    this.hud?.remove();
    delete (this.game as any).elevatorVaultRun;
  }
}

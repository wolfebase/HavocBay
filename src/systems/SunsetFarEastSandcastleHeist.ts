/**
 * S4310 - The Sunset Far East Sandcastle Heist.
 * The filling moat is the key: the sandcastle vault only opens while its
 * moat is still filling, so you rob on the fill and never on a dry moat.
 * Pay PAY.petty to start a 3-minute heist on the dry sand at (850, 528).
 * Tap to crack the vault: on a filling moat it pays PAY.petty; on a full,
 * draining or dry moat it costs 10 s and 25 heat. Six clean cracks unlock
 * the getaway car - reach it for PAY.gig and 25 heat cleared.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import type { Vehicle } from '../entities/Vehicle';

const CX = 850, CZ = 528;
const VAULT_X = CX, VAULT_Z = CZ - 2; // vault front, facing the show camera
const CAR_X = 864, CAR_Z = CZ;
const TIME_LIMIT = 180, CRACKS_NEEDED = 6, CRACK_CD = 1.0;
const DRY_COST = 10, DRY_HEAT = 25, GETAWAY_CLEAR = 25;
const NEAR = 300;

type Phase = 'fill' | 'full' | 'drain' | 'dry';
const PHASE_LEN: Record<Phase, number> = { fill: 12, full: 8, drain: 9, dry: 7 };
const NEXT_PHASE: Record<Phase, Phase> = { fill: 'full', full: 'drain', drain: 'dry', dry: 'fill' };
const SAND = 0xe8c98a, SAND_DARK = 0xcfa96a, CORAL = 0xff6b5e, TURQ = 0x2fd8c8;

function flat(g: THREE.BufferGeometry): THREE.BufferGeometry {
  const n = g.index ? g.toNonIndexed() : g;
  n.deleteAttribute('uv');
  return n;
}
function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count, c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
function box(parts: THREE.BufferGeometry[], x: number, y: number, z: number, sx: number, sy: number, sz: number, hex: number, ry = 0) {
  const g = new THREE.BoxGeometry(sx, sy, sz);
  if (ry) g.rotateY(ry);
  g.translate(x, y, z);
  parts.push(tint(flat(g), hex));
}
function cyl(parts: THREE.BufferGeometry[], x: number, y: number, z: number, r: number, h: number, hex: number, seg = 12, rt?: number) {
  const g = new THREE.CylinderGeometry(rt ?? r, r, h, seg);
  g.translate(x, y, z);
  parts.push(tint(flat(g), hex));
}
function cone(parts: THREE.BufferGeometry[], x: number, y: number, z: number, r: number, h: number, hex: number) {
  const g = new THREE.ConeGeometry(r, h, 12);
  g.translate(x, y, z);
  parts.push(tint(flat(g), hex));
}

export class SunsetFarEastSandcastleHeist implements System {
  static anchor = { x: 850, z: 520, r: 55 };
  private group = new THREE.Group();
  private kit = new THREE.Group();
  private homeRing!: InstHandle;
  private vaultRing!: InstHandle;
  private carRing!: InstHandle;
  private blip: Blip = { x: VAULT_X, z: VAULT_Z, color: '#2fd8c8', size: 10 };
  private lampMat = mats.unique({ color: 0x3a2a12, roughness: 0.5, emissive: 0xffb347, emissiveIntensity: 0.8 });
  private doorMat = mats.unique({ color: 0x2f6f6a, roughness: 0.35, metalness: 0.7, emissive: 0x2fd8c8, emissiveIntensity: 0.25 });
  private waterMat = mats.uniqueBasic({ color: TURQ, transparent: true, opacity: 0.85 });
  private water: THREE.Mesh | null = null;
  private door: THREE.Mesh | null = null;
  private myGeos: THREE.BufferGeometry[] = [];
  private guard: CharacterModel | null = null;
  private gx = CX + 6; private gz = CZ + 4; private gYaw = 0; private gPhase = 0;
  private car: Vehicle | null = null;
  private active = false;
  private getaway = false;
  private cracks = 0;
  private left = 0;
  private phase: Phase = 'fill';
  private phaseT = 0;
  private fill = 0; // 0 dry .. 1 full
  private fillAcc = 0; // 10 Hz fill check
  private crackCd = 0;
  private guardCd = 0;
  private disposed = false;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private wins = 0;

  constructor(private game: Game) {
    (game as any).sunsetFarEastSandcastleHeist = this;
    this.group.name = 'sunset-far-east-sandcastle-heist';
    this.kit.name = 'sandcastle-kit';
    this.buildCastle();
    this.buildProps();
    this.homeRing = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 6, color: 0xffd23f, owner: this.group });
    this.vaultRing = inst.add('ring', { x: VAULT_X, y: 0.06, z: VAULT_Z, scale: 3, color: TURQ, owner: this.group });
    this.vaultRing.setVisible(false);
    this.carRing = inst.add('ring', { x: CAR_X, y: 0.06, z: CAR_Z, scale: 3.5, color: 0x3cdc5a, owner: this.group });
    this.carRing.setVisible(false);
    this.kit.visible = false;
    this.group.add(this.kit);
    this.game.gfx.scene.add(this.group);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#aef2e6;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.stop(false); });
  }

  private buildCastle() {
    const parts: THREE.BufferGeometry[] = [];
    // Moat basin: shallow turquoise-lined ring basin around the castle.
    cyl(parts, CX, 0.07, CZ, 8.6, 0.14, 0x3fa8a0, 20);
    cyl(parts, CX, 0.1, CZ, 7.4, 0.08, 0x2f8f86, 20);
    // Dry sand castle front: platform, walls, two towers, coral caps.
    box(parts, CX, 0.3, CZ, 9, 0.6, 7, SAND);
    box(parts, CX, 0.85, CZ, 7.6, 0.5, 5.6, SAND_DARK);
    box(parts, CX - 3.6, 1.6, CZ, 1.2, 2.2, 5.6, SAND);
    box(parts, CX + 3.6, 1.6, CZ, 1.2, 2.2, 5.6, SAND);
    box(parts, CX, 2.3, CZ - 2.6, 7.6, 0.9, 1.2, SAND);
    box(parts, CX, 2.3, CZ + 2.6, 7.6, 0.9, 1.2, SAND);
    for (let i = -2; i <= 2; i++) box(parts, CX + i * 1.5, 2.95, CZ - 2.6, 0.7, 0.7, 1.3, SAND_DARK);
    cyl(parts, CX - 4.6, 1.7, CZ, 1.15, 3.4, SAND, 14);
    cyl(parts, CX + 4.6, 1.7, CZ, 1.15, 3.4, SAND, 14);
    cone(parts, CX - 4.6, 4.1, CZ, 1.5, 1.5, CORAL);
    cone(parts, CX + 4.6, 4.1, CZ, 1.5, 1.5, CORAL);
    cyl(parts, CX - 4.6, 3.55, CZ, 0.9, 0.35, SAND_DARK, 12);
    cyl(parts, CX + 4.6, 3.55, CZ, 0.9, 0.35, SAND_DARK, 12);
    // Shell flags and coral trim on the front wall.
    box(parts, CX - 1.8, 2.05, CZ - 3.25, 0.8, 0.6, 0.15, CORAL);
    box(parts, CX + 1.8, 2.05, CZ - 3.25, 0.8, 0.6, 0.15, CORAL);
    box(parts, CX, 3.35, CZ - 2.6, 0.15, 0.9, 0.15, CORAL);
    box(parts, CX - 0.35, 3.85, CZ - 2.6, 0.7, 0.45, 0.12, CORAL);
    box(parts, CX + 0.35, 3.85, CZ - 2.6, 0.7, 0.45, 0.12, CORAL);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      this.myGeos.push(geo);
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.95, metalness: 0.0 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.kit.add(mesh);
    }
    // Vault door on the front wall (its own emissive material).
    const doorGeo = new THREE.BoxGeometry(1.7, 2.1, 0.2);
    this.myGeos.push(doorGeo);
    this.door = new THREE.Mesh(doorGeo, this.doorMat);
    this.door.position.set(CX, 1.25, CZ - 3.15);
    this.door.castShadow = false;
    this.kit.add(this.door);
    // Water disc in the basin; scaled up as the moat fills.
    const waterGeo = new THREE.CircleGeometry(7.1, 24).rotateX(-Math.PI / 2);
    this.myGeos.push(waterGeo);
    this.water = new THREE.Mesh(waterGeo, this.waterMat);
    this.water.position.set(CX, 0.17, CZ);
    this.water.castShadow = false;
    this.water.visible = false;
    this.kit.add(this.water);
    // Heist lamp: one unique emissive material, always up so the spot reads at night.
    const lampGeo = new THREE.CylinderGeometry(0.35, 0.5, 0.5, 10);
    this.myGeos.push(lampGeo);
    const lamp = new THREE.Mesh(lampGeo, this.lampMat);
    lamp.position.set(CX - 5.2, 0.25, CZ - 4.2);
    lamp.castShadow = false;
    this.group.add(lamp);
  }

  private buildProps() {
    // PropKit dressing, only on show while a heist is live (kit is hidden idle).
    props.add(this.kit, 'neon', { x: CX, y: 4.4, z: CZ - 3.4, text: 'VAULT', color: TURQ });
    props.add(this.kit, 'lamp', { x: CX + 5.4, z: CZ - 4.4, color: CORAL });
    props.add(this.kit, 'floodlight', { x: CX - 5.6, z: CZ + 4.6, rotY: Math.PI, color: 0xfff2c8 });
    props.add(this.kit, 'crates', { x: CX - 6.2, z: CZ + 3.4, rotY: 0.3, color: SAND_DARK });
    props.add(this.kit, 'barrier', { x: CX + 5.8, z: CZ + 4.2, rotY: -0.4, color: CORAL });
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private start() {
    if (this.active || this.disposed) return;
    if (!charge(this.game, PAY.petty, 'sandcastle heist')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars needed to start`);
      return;
    }
    this.active = true; this.getaway = false;
    this.cracks = 0; this.left = TIME_LIMIT;
    this.phase = 'fill'; this.phaseT = 0; this.fill = 0;
    this.crackCd = 0; this.guardCd = 0;
    this.doorMat.emissive.setHex(TURQ); this.doorMat.emissiveIntensity = 0.3;
    this.spawnGuard();
    this.spawnCar();
    this.kit.visible = true;
    this.vaultRing.setVisible(true);
    this.game.bus.emit('crime', { kind: 'sandcastle-heist', heat: 20, position: this.game.player.position.clone() });
    this.game.bus.emit('mission', { kind: 'start', id: 'sunset-far-east-sandcastle-heist', text: 'Crack the vault on the moat fill - 6 cracks' });
    this.game.hud.toast('SANDCASTLE HEIST', `Crack on the fill - ${TIME_LIMIT / 60} minutes`);
    (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5 });
  }

  private spawnGuard() {
    this.clearGuard();
    const m = new CharacterModel(MODELS.man ?? MODELS[Object.keys(MODELS)[0]]);
    m.applyLook(randomLook('gang', false, () => 0.41));
    m.whenReady.then(() => { if (!this.disposed && this.guard === m) m.play('idle', 0); }).catch(() => {});
    this.gx = CX + 6; this.gz = CZ + 4; this.gYaw = Math.PI; this.gPhase = 0;
    m.object.position.set(this.gx, 0, this.gz);
    m.object.rotation.y = this.gYaw;
    this.group.add(m.object);
    this.guard = m;
  }

  private clearGuard() {
    if (this.guard) { this.group.remove(this.guard.object); this.guard = null; }
  }

  private spawnCar() {
    this.removeCar();
    const v = this.game.spawnVehicle('sedan', new THREE.Vector3(CAR_X, 0.9, CAR_Z), -Math.PI / 2, 0x2fd8c8);
    v.input.handbrake = true;
    this.car = v;
  }

  private removeCar() {
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) this.game.removeVehicle(this.car);
    this.car = null;
  }

  private crack() {
    if (!this.active || this.getaway || this.crackCd > 0) return;
    this.crackCd = CRACK_CD;
    if (this.phase === 'fill') {
      this.cracks++;
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'sandcastle vault cracked' });
      this.game.hud.toast(`VAULT CRACKED ${this.cracks}/${CRACKS_NEEDED}`, `+${PAY.petty} dollars - moat filling`);
      (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5 });
      this.doorMat.emissive.setHex(0x3cdc5a); this.doorMat.emissiveIntensity = 1.1;
      if (this.cracks >= CRACKS_NEEDED) this.beginGetaway();
    } else {
      this.left -= DRY_COST;
      this.game.wanted.addHeat(DRY_HEAT);
      this.game.bus.emit('crime', { kind: 'dry-moat-crack', heat: DRY_HEAT, position: this.game.player.position.clone() });
      this.game.hud.toast('DRY MOAT!', `-${DRY_COST}s and +${DRY_HEAT} heat - wait for the fill`);
      (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5 });
      this.doorMat.emissive.setHex(0xff4433); this.doorMat.emissiveIntensity = 1.0;
      if (this.left <= 0) this.stop(false);
    }
  }

  private beginGetaway() {
    this.getaway = true;
    this.vaultRing.setVisible(false);
    this.carRing.setVisible(true);
    this.game.hud.toast('VAULT OPEN', 'Get to the getaway car - clean escape clears heat');
    (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5 });
  }

  private finishGetaway() {
    if (!this.active || !this.getaway) return;
    this.game.bus.emit('cash', { amount: PAY.gig, reason: 'sandcastle heist banked' });
    const w = this.game.wanted;
    w.heat = Math.max(0, w.heat - GETAWAY_CLEAR);
    this.wins++;
    this.game.hud.toast('HEIST BANKED', `+${PAY.gig} dollars - clean getaway, -${GETAWAY_CLEAR} heat`);
    this.stop(true);
  }

  private stop(_ok: boolean) {
    if (!this.active) return;
    this.active = false; this.getaway = false;
    this.game.bus.emit('mission', { kind: _ok ? 'pass' : 'fail', id: 'sunset-far-east-sandcastle-heist' });
    if (!_ok) this.game.hud.toast('HEIST BUSTED', `${this.cracks}/${CRACKS_NEEDED} cracks banked`);
    this.cleanupRun();
  }

  private cleanupRun() {
    this.kit.visible = false;
    this.vaultRing.setVisible(false);
    this.carRing.setVisible(false);
    this.clearGuard();
    this.removeCar();
    if (this.water) this.water.visible = false;
    this.doorMat.emissive.setHex(TURQ); this.doorMat.emissiveIntensity = 0.3;
    this.setHud('');
  }

  private stepFill(d: number) {
    // 10 Hz only, and only while live: advance phase, then water level.
    this.fillAcc += d;
    if (this.fillAcc < 0.1) return;
    const step = Math.min(this.fillAcc, 0.2);
    this.fillAcc = 0;
    this.phaseT += step;
    if (this.phaseT >= PHASE_LEN[this.phase]) {
      this.phase = NEXT_PHASE[this.phase];
      this.phaseT = 0;
    }
    const t = Math.min(1, this.phaseT / PHASE_LEN[this.phase]);
    if (this.phase === 'fill') this.fill = t;
    else if (this.phase === 'full') this.fill = 1;
    else if (this.phase === 'drain') this.fill = 1 - t;
    else this.fill = 0;
    if (this.water) {
      this.water.visible = this.fill > 0.02;
      const s = 0.25 + this.fill * 0.75;
      this.water.scale.set(s, 1, s);
    }
    this.waterMat.opacity = 0.45 + this.fill * 0.4;
  }

  private stepGuard(d: number) {
    if (!this.guard) return;
    this.gPhase += d * 0.25;
    const tx = CX + Math.cos(this.gPhase) * 7;
    const tz = CZ + Math.sin(this.gPhase) * 4.5;
    const dx = tx - this.gx, dz = tz - this.gz, dist = Math.hypot(dx, dz);
    if (dist > 0.1) {
      const sp = 2.2;
      this.gx += (dx / dist) * Math.min(sp * d, dist);
      this.gz += (dz / dist) * Math.min(sp * d, dist);
      this.gYaw = Math.atan2(dx, dz);
    }
    this.guard.object.position.set(this.gx, 0, this.gz);
    this.guard.object.rotation.y = this.gYaw;
    this.guard.update(d);
    const p = this.game.player.position;
    this.guardCd -= d;
    if (!this.game.player.vehicle && Math.hypot(p.x - this.gx, p.z - this.gz) < 2.5 && this.guardCd <= 0) {
      this.guardCd = 3;
      this.left -= 10;
      this.game.wanted.addHeat(15);
      this.game.hud.toast('GUARD SPOTTED YOU', '-10s - keep away from the guard');
      this.gx += (this.gx - p.x) * 0.6; this.gz += (this.gz - p.z) * 0.6;
      if (this.left <= 0) this.stop(false);
    }
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const camFar = Math.hypot(cam.x - CX, cam.z - CZ) > NEAR;
    if (camFar) { this.group.visible = false; return; }
    this.group.visible = true;
    const d = Math.min(dt, 0.05);
    this.crackCd = Math.max(0, this.crackCd - d);
    this.lampMat.emissiveIntensity = this.active
      ? 1.2 + Math.sin(this.game.time * 6) * 0.5
      : 0.6 + Math.sin(this.game.time * 2) * 0.2;
    const p = this.game.player.position;
    const inter = (this.game as any).interact as { offer?: (o: Record<string, unknown>) => void } | undefined;

    if (!this.active) {
      this.kit.visible = false;
      if (inter && !this.game.player.vehicle && !this.game.dead && Math.hypot(p.x - CX, p.z - CZ) < 9) {
        this.setHud(`SANDCASTLE HEIST - ${PAY.petty} dollars in, ${PAY.gig} dollars out`);
        inter.offer?.({
          id: 'sandcastle-heist-start', x: CX, y: 1, z: CZ, r: 9, priority: 6,
          label: `Start sandcastle heist - ${PAY.petty} dollars`,
          act: () => this.start(),
        });
      } else this.setHud('');
      return;
    }

    this.left -= d;
    if (this.left <= 0) { this.stop(false); return; }
    this.stepFill(d);
    if (!this.getaway) this.stepGuard(d);

    const mins = Math.floor(Math.max(0, this.left) / 60);
    const secs = Math.ceil(Math.max(0, this.left) % 60);
    if (this.getaway) {
      this.blip.x = CAR_X; this.blip.z = CAR_Z; this.blip.color = '#3cdc5a';
      this.game.frameBlips.push(this.blip);
      this.setHud(`GETAWAY - reach the car - ${mins}:${String(secs).padStart(2, '0')} left`);
      if (inter && !this.game.player.vehicle && !this.game.dead && Math.hypot(p.x - CAR_X, p.z - CAR_Z) < 5) {
        inter.offer?.({
          id: 'sandcastle-getaway', x: CAR_X, y: 1, z: CAR_Z, r: 5, priority: 8,
          label: `Clean getaway - bank ${PAY.gig} dollars`,
          act: () => this.finishGetaway(),
        });
      }
      return;
    }

    const filling = this.phase === 'fill';
    this.blip.x = VAULT_X; this.blip.z = VAULT_Z; this.blip.color = filling ? '#2fd8c8' : '#ff4433';
    this.game.frameBlips.push(this.blip);
    this.setHud(`CRACK ${this.cracks}/${CRACKS_NEEDED} - ${filling ? 'MOAT FILLING - CRACK NOW' : 'MOAT ' + this.phase.toUpperCase() + ' - WAIT'} - ${mins}:${String(secs).padStart(2, '0')}`);
    if (inter && !this.game.player.vehicle && !this.game.dead && Math.hypot(p.x - VAULT_X, p.z - VAULT_Z) < 5) {
      inter.offer?.({
        id: 'sandcastle-crack', x: VAULT_X, y: 1, z: VAULT_Z, r: 5, priority: 8,
        label: filling ? `Crack vault - ${PAY.petty} dollars` : `Crack vault - moat ${this.phase}, costs 10s and heat`,
        act: () => this.crack(),
      });
    }
  }

  busy(): boolean { return this.active; }

  debug() {
    const cam = this.game.gfx.camera.position;
    return {
      active: this.active, visible: this.group.visible && Math.hypot(cam.x - CX, cam.z - CZ) <= NEAR,
      getaway: this.getaway, cracks: this.cracks, phase: this.phase,
      filling: this.phase === 'fill', fill: Math.round(this.fill * 100) / 100,
      left: Math.max(0, Math.ceil(this.left)), guard: !!this.guard, car: !!this.car, wins: this.wins,
    };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.cleanupRun();
    this.homeRing.remove();
    this.vaultRing.remove();
    this.carRing.remove();
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    this.lampMat.dispose();
    this.doorMat.dispose();
    this.waterMat.dispose();
    this.hud?.remove();
    delete (this.game as any).sunsetFarEastSandcastleHeist;
  }
}

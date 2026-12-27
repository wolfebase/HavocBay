import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { prop } from '../render/PropInst';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { Getaway } from './Getaway';

const CX = -164, CZ = 41, NEAR = 400;
const HOURS: [number, number] = [11, 19];
const HEIST_TIME = 240, HOLD = 1.5, SHIFT_EVERY = 30, SHIFT_WINDOW = 5, SHIFT_COST = 10, SPOT_COST = 10;
const LOCKS: { x: number; z: number }[] = [
  { x: -164, z: 41 }, { x: -164, z: 56 }, { x: -164, z: 71 }, { x: -164, z: 86 },
];

function box(parts: THREE.BufferGeometry[], w: number, h: number, d: number, x: number, y: number, z: number, ry = 0) {
  const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
  if (ry) g.rotateY(ry);
  g.translate(x, y, z);
  parts.push(g);
  return g;
}

export class CanalLockHeist implements System {
  static anchor = { x: CX, z: CZ, r: 90 };
  private group = new THREE.Group();
  private readonly set = new THREE.Group();
  private geos: THREE.BufferGeometry[] = [];
  private myMats: THREE.Material[] = [];
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private ring: InstHandle | null = null;
  private blip: Blip = { x: CX, z: CZ, color: '#3fd8ff', size: 9 };
  private boat: THREE.Group | null = null;
  private gates: THREE.Mesh[] = [];
  private crates: InstHandle[] = [];
  private water: THREE.Mesh | null = null;
  private waterMat: THREE.Material | null = null;
  private keeper: CharacterModel | null = null;
  private keeperPos = new THREE.Vector3(CX + 4, 0, CZ);
  private disposed = false;
  private active = false;
  private idx = 0;
  private timeLeft = 0;
  private shiftT = 0;
  private shiftLevel = 0;
  private keeperDir = 1;
  private spotCd = 0;
  private elapsed = 0;
  private lifted = 0;
  private hasCanalBoats = false;
  private getaway: Getaway;

  constructor(private game: Game) {
    this.getaway = new Getaway(game, [[-257, 54, 'the coal hatch'], [-257, -28, 'the laundry door'], [-257, -110, 'the ice cellar']], 120, 'lock parts');
    (game as any).canalLockHeist = this;
    this.group.name = 'canal-lock-heist';
    this.set.name = 'canal-lock-heist-set';
    this.group.add(this.set);
    game.gfx.scene.add(this.group);
    this.build();
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 3, color: 0x3fd8ff, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#9fe8ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    try {
      this.keeper = new CharacterModel(MODELS.man);
      this.keeper.applyLook(randomLook('worker', false, () => 0.35));
      this.keeper.object.position.copy(this.keeperPos);
      this.keeper.whenReady.then(() => this.keeper?.play('walk', 0)).catch(() => {});
      this.group.add(this.keeper.object);
    } catch { this.keeper = null; }
    const phone = (game as any).phone;
    if (phone && typeof phone.registerApp === 'function') {
      try {
        phone.registerApp({
          key: 'canallock', name: 'CANAL LOCK', glyph: 'C', bg: '#146080',
          rows: () => [
            { t: 'Canal Lock Heist', s: this.active ? `Lock ${this.idx + 1} of 4 - ${Math.ceil(this.timeLeft)}s left` : `Open ${HOURS[0]}:00-${HOURS[1]}:00 - ${PAY.big} dollars`, c: '#9fe8ff' },
            { t: 'Go to the lock', s: 'Hold to float each lock and lift its crate', act: () => { /* travel: the lock blips on the minimap */ } },
          ],
        });
      } catch {}
    }
    this.set.visible = false;
  }

  private open(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= HOURS[0] && h < HOURS[1];
  }

  private mergedMesh(parts: THREE.BufferGeometry[], mat: THREE.Material, yOff = 0): THREE.Mesh | null {
    if (!parts.length) return null;
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return null;
    this.geos.push(geo);
    const mesh = new THREE.Mesh(geo, mat);
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.position.y = yOff;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.set.add(mesh);
    return mesh;
  }

  private build() {
    const stone = mats.std({ color: 0x8d939b, roughness: 0.9 });
    const dark = mats.std({ color: 0x3a4148, roughness: 0.7, metalness: 0.4 });
    const rust = mats.std({ color: 0xb5532a, roughness: 0.75, metalness: 0.3 });
    const staticParts: THREE.BufferGeometry[] = [];
    for (const l of LOCKS) {
      box(staticParts, 14, 1.2, 3, l.x - 6.5, 0.6, l.z - 6.5);
      box(staticParts, 14, 1.2, 3, l.x + 6.5, 0.6, l.z - 6.5);
      box(staticParts, 3, 1.2, 14, l.x - 6.5, 0.6, l.z);
      box(staticParts, 3, 1.2, 14, l.x + 6.5, 0.6, l.z);
      box(staticParts, 1, 3.4, 1, l.x - 4.6, 1.7, l.z - 6.2);
      box(staticParts, 1, 3.4, 1, l.x + 4.6, 1.7, l.z - 6.2);
      box(staticParts, 1, 3.4, 1, l.x - 4.6, 1.7, l.z + 6.2);
      box(staticParts, 1, 3.4, 1, l.x + 4.6, 1.7, l.z + 6.2);
      box(staticParts, 0.6, 1.1, 12, l.x - 5.4, 2.6, l.z - 6.2);
      box(staticParts, 0.6, 1.1, 12, l.x + 5.4, 1.6, l.z - 6.2);
      box(staticParts, 2.4, 1.6, 2.4, l.x + 8.6, 0.8, l.z - 4.5);
      box(staticParts, 1.2, 2.6, 1.2, l.x + 8.6, 2.6, l.z - 4.5);
      box(staticParts, 4, 0.5, 4, l.x, 0.15, l.z - 8.4);
    }
    this.mergedMesh(staticParts, stone);
    const gateParts: THREE.BufferGeometry[] = [];
    for (const l of LOCKS) {
      box(gateParts, 0.5, 2.6, 10.5, l.x - 4.6, 1.3, l.z, 0.06);
      box(gateParts, 0.5, 2.6, 10.5, l.x + 4.6, 1.3, l.z, -0.06);
    }
    this.mergedMesh(gateParts, rust);
    for (let i = 0; i < LOCKS.length; i++) {
      const l = LOCKS[i];
      const gate = new THREE.Mesh(new THREE.BoxGeometry(0.45, 2.8, 11), dark);
      this.geos.push(gate.geometry);
      gate.position.set(l.x - (i % 2 === 0 ? 4.6 : -4.6), 1.3, l.z);
      gate.rotation.y = 0.12;
      gate.userData.baseY = 1.3;
      gate.castShadow = false;
      this.set.add(gate);
      this.gates.push(gate);
      // real prop('crate') 1.8 m, foot on the ground (old box was centred at y 0.9)
      this.crates.push(inst.add(prop('crate'), { x: l.x, y: 0, z: l.z, scale: 1.8, owner: this.set }));
    }
    const waterGeo = new THREE.PlaneGeometry(15, 16);
    this.geos.push(waterGeo);
    this.waterMat = mats.unique({ color: 0x1d7fa6, roughness: 0.25, metalness: 0.1, transparent: true, opacity: 0.82 });
    this.myMats.push(this.waterMat);
    this.water = new THREE.Mesh(waterGeo, this.waterMat);
    this.water.rotation.x = -Math.PI / 2;
    this.water.position.set(CX, -0.35, CZ + 22.5);
    this.water.receiveShadow = true;
    this.set.add(this.water);
    const boatParts: THREE.BufferGeometry[] = [];
    box(boatParts, 2.2, 0.7, 6.5, 0, 0.45, 0);
    box(boatParts, 2.4, 0.5, 1, 0, 0.85, -3);
    box(boatParts, 2.4, 0.5, 1, 0, 0.85, 3);
    box(boatParts, 1.8, 0.6, 3, 0, 1.05, 0.6);
    box(boatParts, 0.15, 1.1, 0.15, -0.7, 1.5, -1.4);
    box(boatParts, 0.15, 1.1, 0.15, 0.7, 1.5, -1.4);
    const boatGeo = mergeGeometries(boatParts, false);
    boatParts.forEach((g) => g.dispose());
    if (boatGeo) {
      this.geos.push(boatGeo);
      this.boat = new THREE.Group();
      const hull = new THREE.Mesh(boatGeo, rust);
      hull.castShadow = false;
      this.boat.add(hull);
      this.boat.position.set(CX - 3, 0, CZ - 8);
      this.set.add(this.boat);
    }
  }

  private start() {
    if (this.active || !this.open()) return;
    this.set.visible = true;
    this.hasCanalBoats = this.game.feature('CanalBoats') !== undefined;
    this.active = true; this.idx = 0; this.timeLeft = HEIST_TIME;
    this.shiftT = 0; this.elapsed = 0; this.lifted = 0; this.spotCd = 0;
    this.crates.forEach((c, i) => { c.setVisible(true); c.set(LOCKS[i].x, 0, LOCKS[i].z, 1.8); });
    this.gates.forEach((g) => { g.position.y = 1.3; g.rotation.y = 0.12; });
    this.game.bus.emit('mission', { kind: 'start', id: 'canal-lock-heist', text: 'Float 4 locks, lift every crate, then get away' });
    this.game.bus.emit('crime', { kind: 'canal-lock-heist', heat: 50, position: this.game.player.position.clone() });
    this.game.hud.toast('CANAL LOCK HEIST', this.hasCanalBoats ? 'CanalBoats mooring - 4 locks, 4 minutes' : 'Fallback lock kit - 4 locks, 4 minutes');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5 });
  }

  private floatLock() {
    if (!this.active) return;
    const l = LOCKS[this.idx];
    const shifting = this.shiftT < SHIFT_WINDOW;
    const pay = this.game.wanted.level > 0 ? Math.round(PAY.petty * 1.25) : PAY.petty;
    this.game.bus.emit('cash', { amount: pay, reason: 'canal lock crate' });
    this.game.wanted.addHeat(25);
    const crate = this.crates[this.idx];
    if (crate) crate.set(LOCKS[this.idx].x, 3.4 - 1.035, LOCKS[this.idx].z, 2.07); // lifted: old centre y 3.4, scale 1.15 -> foot 2.365, size 2.07
    const gate = this.gates[this.idx];
    if (gate) gate.rotation.y = 0.9;
    this.lifted++;
    this.idx++;
    if (shifting) {
      this.timeLeft = Math.max(0, this.timeLeft - SHIFT_COST);
      this.game.hud.toast('WATER SHIFTING', `-${SHIFT_COST} seconds - lock floated mid-shift`);
    } else {
      this.game.hud.toast('LOCK FLOATED', `Crate lifted +${pay} dollars (${this.lifted} of 4)`);
    }
    (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/impactMetal_light_003.ogg', { volume: 0.4, position: new THREE.Vector3(l.x, 1, l.z) });
    if (this.idx >= LOCKS.length) {
      this.set.visible = false;
      this.ring?.setVisible(false);
      this.setHud('');
      this.getaway.start(() => this.finish(true), () => this.finish(false));
    }
  }

  private finish(ok: boolean) {
    this.set.visible = false;
    if (!this.active) return;
    this.getaway.stop();
    this.active = false;
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.big, reason: 'canal lock heist' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'canal-lock-heist' });
      this.game.hud.toast('HEIST COMPLETE', `All 4 crates banked - +${PAY.big} dollars`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'canal-lock-heist' });
      this.game.hud.toast('HEIST FAILED', 'Out of time - the locks settle back');
    }
    this.setHud('');
  }

  busy() { return this.active; }

  update(dt: number) {
    if (this.getaway.tick(dt)) return;
    const cam = this.game.gfx.camera.position;
    const near = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < NEAR * NEAR;
    const open = this.open();
    this.group.visible = near;
    if (!near) { this.setHud(''); return; }
    if (!open && !this.active) {
      this.setHud(`CANAL LOCK HEIST - open ${HOURS[0]}:00 to ${HOURS[1]}:00`);
      return;
    }
    const p = this.game.player.position;
    const interact = (this.game as any).interact;
    if (!this.active) {
      if (!this.game.player.vehicle && !this.game.dead && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 49) {
        interact?.offer({
          id: 'canal-lock-board', x: CX, y: 1, z: CZ, r: 7, priority: 4,
          label: `Board the boat - float 4 locks (${PAY.big} dollars)`,
          act: () => this.start(),
        });
      }
      if (this.ring && this.group.visible) this.ring.set(CX, 0.06, CZ, 3);
      return;
    }
    this.elapsed += dt;
    this.timeLeft -= dt;
    this.shiftT += dt;
    if (this.shiftT >= SHIFT_EVERY) { this.shiftT = 0; this.shiftLevel = this.shiftLevel > 0 ? -1 : 1; }
    const waterY = this.shiftLevel > 0 ? 0.35 : -0.35;
    if (this.water) this.water.position.y += (waterY - this.water.position.y) * Math.min(1, dt * 1.2);
    if (this.waterMat && this.shiftT < SHIFT_WINDOW) {
      const m = this.waterMat as THREE.MeshStandardMaterial;
      m.emissive.setHex(0x0a5a80); m.emissiveIntensity = 0.6 + Math.sin(this.elapsed * 8) * 0.3;
    } else if (this.waterMat) {
      const m = this.waterMat as THREE.MeshStandardMaterial;
      m.emissive.setHex(0x000000); m.emissiveIntensity = 0;
    }
    const cur = LOCKS[this.idx];
    if (cur) {
      this.blip.x = cur.x; this.blip.z = cur.z;
      this.game.frameBlips.push(this.blip);
      if (!this.game.player.vehicle && !this.game.dead && (p.x - cur.x) ** 2 + (p.z - cur.z) ** 2 < 25) {
        interact?.offer({
          id: `canal-lock-float-${this.idx}`, x: cur.x, y: 1, z: cur.z, r: 5, priority: 6, hold: HOLD,
          label: `Float lock ${this.idx + 1} of 4 - lift crate (${PAY.petty} dollars)`,
          act: () => this.floatLock(),
        });
      }
    }
    if (this.boat) {
      this.boat.position.x += (p.x - 3 - this.boat.position.x) * Math.min(1, dt * 2.2);
      this.boat.position.z += (p.z - 3 - this.boat.position.z) * Math.min(1, dt * 2.2);
      this.boat.position.y = Math.sin(this.elapsed * 1.6) * 0.12;
      this.boat.rotation.y = Math.atan2(p.x - this.boat.position.x, p.z - this.boat.position.z);
    }
    if (this.keeper) {
      this.keeperPos.z += this.keeperDir * dt * 2.4;
      if (this.keeperPos.z > CZ + 46) this.keeperDir = -1;
      if (this.keeperPos.z < CZ - 2) this.keeperDir = 1;
      this.keeper.object.position.set(this.keeperPos.x, 0, this.keeperPos.z);
      this.keeper.object.rotation.y = this.keeperDir > 0 ? Math.PI : 0;
      if (cam.x - this.keeperPos.x < 120 && Math.abs(cam.z - this.keeperPos.z) < 120) this.keeper.update(dt);
      this.spotCd = Math.max(0, this.spotCd - dt);
      if (this.spotCd <= 0 && (p.x - this.keeperPos.x) ** 2 + (p.z - this.keeperPos.z) ** 2 < 9) {
        this.spotCd = 5;
        this.timeLeft = Math.max(0, this.timeLeft - SPOT_COST);
        this.game.wanted.addHeat(35);
        this.game.hud.toast('LOCK KEEPER SPOTTED YOU', `-${SPOT_COST} seconds - break line of sight`);
      }
    }
    const shiftWarn = this.shiftT < SHIFT_WINDOW ? '  WATER SHIFTING' : '';
    this.setHud(`CANAL LOCK HEIST - lock ${Math.min(4, this.idx + 1)}/4 - ${Math.ceil(this.timeLeft)}s${shiftWarn}`);
    if (this.timeLeft <= 0) this.finish(false);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  debug() {
    return { active: this.active, visible: this.group.visible, idx: this.idx, lifted: this.lifted, timeLeft: Math.ceil(this.timeLeft) };
  }

  dispose() {
    this.getaway.dispose();
    this.disposed = true;
    this.active = false;
    this.set.visible = false;
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh && !this.geos.includes(m.geometry)) m.geometry.dispose(); });
    for (const g of this.geos) g.dispose();
    for (const m of this.myMats) m.dispose();
    for (const c of this.crates) c.remove();
    this.crates.length = 0;
    this.ring?.remove();
    this.hud?.remove();
    delete (this.game as any).canalLockHeist;
  }
}

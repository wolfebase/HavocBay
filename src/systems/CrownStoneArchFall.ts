import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import type { Vehicle } from '../entities/Vehicle';

// At rest only one ARCH sign (9.5 m along the pavement) and one 2.5 m ring
// show; arch, rail, hook, rigger and car are live-only and hidden on end.

const CX = 70, CZ = -30;
const RAIL_X = 66, RAIL_Y = 6.2;
const RUN_TIME = 180, GOAL = 6, GOOD_H = 3.4, NEAR = 300;
const STONE = 0xb8a888, STONE_DARK = 0x8d7d60, GOLD = 0xd9a52b, GREEN = 0x2f8f5b, STEEL = 0x5a6470;

function tinted(g: THREE.BufferGeometry, hex: number, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0): THREE.BufferGeometry {
  const geo = g.toNonIndexed();
  geo.rotateX(rx); geo.rotateY(ry); geo.rotateZ(rz);
  geo.translate(x, y, z);
  const n = geo.attributes.position.count;
  const col = new Float32Array(n * 3);
  const c = new THREE.Color(hex);
  for (let i = 0; i < n; i++) { col[i * 3] = c.r; col[i * 3 + 1] = c.g; col[i * 3 + 2] = c.b; }
  geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
  return geo;
}

export class CrownStoneArchFall implements System {
  static anchor = { x: CX, z: CZ, r: 55 };
  private group = new THREE.Group();
  private liveGroup = new THREE.Group();
  private hook = new THREE.Group();
  private cable!: THREE.Mesh;
  private hookBlock!: THREE.Mesh;
  private lampMat = mats.unique({ color: 0x332200, emissive: 0x2fd86a, emissiveIntensity: 1.4, roughness: 0.4 });
  private lampMesh!: THREE.Mesh;
  private fallBlock!: THREE.Mesh;
  private ring!: InstHandle;
  private ped: CharacterModel | null = null;
  private car: Vehicle | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private myGeos: THREE.BufferGeometry[] = [];
  private disposed = false;

  private live = false;
  private timeLeft = 0;
  private clean = 0;
  private drops = 0;
  private hookGood = false;
  private hookY = 3;
  private hookZ = CZ;
  private checkAcc = 0;
  private falling = false;
  private fallY = 0;
  private fallV = 0;
  private fallZ = CZ;
  private landT = 0;
  private lastLampGood: boolean | null = null;
  private blip = { x: CX, z: CZ, color: '#ffd23f', size: 8 };

  constructor(private game: Game) {
    (game as any).crownStoneArchFall = this;
    this.group.name = 'crown-stone-arch-fall';
    this.liveGroup.name = 'crown-stone-arch-fall-live';
    this.liveGroup.visible = false;
    game.gfx.scene.add(this.group);
    this.group.add(this.liveGroup);
    this.build();
    this.spawnPed();
    // At rest only this front: one ARCH sign 9.5 m along the pavement from one 2.5 m ring.
    props.add(this.group, 'sign', { x: CX, z: CZ + 9.5, rotY: Math.PI / 2, text: 'ARCH', color: GREEN });
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 2.5, color: 0xffd23f, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
  }

  private build() {
    const parts: THREE.BufferGeometry[] = [];
    // Stone arch front: two pillars + top beam + keystone, facing the road (+x).
    parts.push(tinted(new THREE.BoxGeometry(1.4, 3.2, 1.1), STONE, 70, 1.6, CZ - 2.4));
    parts.push(tinted(new THREE.BoxGeometry(1.4, 3.2, 1.1), STONE, 70, 1.6, CZ + 2.4));
    parts.push(tinted(new THREE.BoxGeometry(1.5, 1.1, 6.2), STONE, 70, 3.7, CZ));
    parts.push(tinted(new THREE.BoxGeometry(1.6, 0.9, 1.2), GOLD, 70, 4.55, CZ));
    parts.push(tinted(new THREE.BoxGeometry(1.6, 0.35, 1.3), STONE_DARK, 70, 0.18, CZ - 2.4));
    parts.push(tinted(new THREE.BoxGeometry(1.6, 0.35, 1.3), STONE_DARK, 70, 0.18, CZ + 2.4));
    // Crane hook rail: two posts on the pavement + beam along z at RAIL_X.
    parts.push(tinted(new THREE.BoxGeometry(0.7, RAIL_Y, 0.7), STEEL, RAIL_X, RAIL_Y / 2, CZ - 8));
    parts.push(tinted(new THREE.BoxGeometry(0.7, RAIL_Y, 0.7), STEEL, RAIL_X, RAIL_Y / 2, CZ + 8));
    parts.push(tinted(new THREE.BoxGeometry(0.7, 0.7, 17), STEEL, RAIL_X, RAIL_Y, CZ));
    parts.push(tinted(new THREE.BoxGeometry(1.4, 0.25, 17.4), GREEN, RAIL_X, RAIL_Y - 0.55, CZ));
    parts.push(tinted(new THREE.BoxGeometry(0.5, 0.5, 0.5), GOLD, RAIL_X, 0.25, CZ - 8));
    parts.push(tinted(new THREE.BoxGeometry(0.5, 0.5, 0.5), GOLD, RAIL_X, 0.25, CZ + 8));
    const merged = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (merged) {
      this.myGeos.push(merged);
      const mesh = new THREE.Mesh(merged, mats.std({ vertexColors: true, roughness: 0.85 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.liveGroup.add(mesh);
    }
    // Hook trolley, cable and hook block move as one small group.
    const trolleyGeo = new THREE.BoxGeometry(1.1, 0.6, 1.4).toNonIndexed();
    this.myGeos.push(trolleyGeo);
    const trolley = new THREE.Mesh(trolleyGeo, mats.std({ color: STEEL, roughness: 0.5, metalness: 0.6 }));
    trolley.position.set(RAIL_X, RAIL_Y - 0.45, CZ);
    this.hook.add(trolley);
    const cableGeo = new THREE.BoxGeometry(0.09, 1, 0.09).toNonIndexed();
    this.myGeos.push(cableGeo);
    this.cable = new THREE.Mesh(cableGeo, mats.std({ color: 0x222222, roughness: 0.6, metalness: 0.7 }));
    this.hook.add(this.cable);
    const blockGeo = new THREE.BoxGeometry(0.9, 0.7, 0.9).toNonIndexed();
    this.myGeos.push(blockGeo);
    this.hookBlock = new THREE.Mesh(blockGeo, mats.std({ color: GOLD, roughness: 0.45, metalness: 0.6 }));
    this.hook.add(this.hookBlock);
    const lampGeo = new THREE.BoxGeometry(0.34, 0.34, 0.34).toNonIndexed();
    this.myGeos.push(lampGeo);
    this.lampMesh = new THREE.Mesh(lampGeo, this.lampMat);
    this.hook.add(this.lampMesh);
    this.liveGroup.add(this.hook);
    // The stone block that drops on the pavement.
    const fallGeo = new THREE.BoxGeometry(1.2, 0.9, 1.2).toNonIndexed();
    this.myGeos.push(fallGeo);
    this.fallBlock = new THREE.Mesh(fallGeo, mats.std({ color: STONE, roughness: 0.9 }));
    this.fallBlock.visible = false;
    this.liveGroup.add(this.fallBlock);
    // PropKit dressing: at most 6 props, on the pavement, never in the lanes.
    props.add(this.liveGroup, 'neon', { x: 67.5, y: 4.2, z: -35.5, rotY: Math.PI / 2, text: 'ARCH', color: GOLD });
    props.add(this.liveGroup, 'lamp', { x: 72, z: -34.5, color: GREEN });
    props.add(this.liveGroup, 'floodlight', { x: 66.5, z: -24.5, rotY: Math.PI / 2, color: GOLD });
    props.add(this.liveGroup, 'cones', { x: 67.5, z: -23.5, rotY: Math.PI / 2, color: GREEN });
  }

  private spawnPed() {
    this.ped = new CharacterModel(MODELS.man);
    this.ped.applyLook(randomLook('worker', false, () => 0.37));
    this.ped.object.position.set(68.5, 0, -27);
    this.ped.object.rotation.y = Math.PI / 2;
    this.ped.whenReady.then(() => { if (!this.disposed) this.ped?.play('idle', 0); }).catch(() => {});
    this.liveGroup.add(this.ped.object);
  }

  private spawnCar() {
    if (this.car && !this.car.destroyed) return;
    try {
      const v = this.game.spawnVehicle('sedan', new THREE.Vector3(75.5, 0.9, -22), 0, GREEN);
      v.input.handbrake = true;
      this.car = v;
    } catch { this.car = null; }
  }

  private removeCar() {
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) this.game.removeVehicle(this.car);
    this.car = null;
  }

  start() { if (!this.live) this.startRun(true); }

  private startRun(free = false) {
    if (this.live || this.disposed) return;
    if (!free && !charge(this.game, PAY.petty, 'stone arch fall')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars needed`);
      return;
    }
    this.live = true; this.liveGroupVisible(); this.timeLeft = RUN_TIME; this.clean = 0; this.drops = 0;
    this.falling = false; this.fallBlock.visible = false;
    this.spawnCar();
    this.game.bus.emit('mission', { kind: 'start', id: 'crown-stone-arch-fall', text: 'Drop the arch on the hook' });
    this.game.hud.toast('ARCH FALL', `Drop ${GOAL} stones on the hook - ${RUN_TIME}s`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.4, position: new THREE.Vector3(CX, 2, CZ) });
  }

  stop() {
    if (!this.live) return;
    this.live = false; this.liveGroupVisible(); this.removeCar();
    this.falling = false; this.fallBlock.visible = false;
    this.setHud('');
    this.game.bus.emit('mission', { kind: 'abandon', id: 'crown-stone-arch-fall' });
  }

  private liveGroupVisible() { this.liveGroup.visible = this.live; }

  private drop() {
    if (!this.live || this.falling) return;
    this.drops++;
    const clean = this.hookGood;
    this.falling = true; this.landT = 0;
    this.fallY = this.hookY; this.fallV = 0; this.fallZ = this.hookZ;
    this.fallBlock.position.set(RAIL_X, this.fallY, this.fallZ);
    this.fallBlock.visible = true;
    if (clean) {
      this.clean++;
      this.game.hud.toast('CLEAN DROP', `${this.clean} of ${GOAL} - hook held`);
      (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/impactBell_heavy_002.ogg', { volume: 0.45, position: new THREE.Vector3(RAIL_X, 1, this.fallZ) });
      if (this.clean >= GOAL) this.finish(true);
    } else {
      this.timeLeft = Math.max(0, this.timeLeft - 10);
      this.game.hud.toast('LOW HOOK', 'Hook was below the kerb - 10 seconds lost');
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.45, position: new THREE.Vector3(RAIL_X, 1, this.fallZ) });
    }
  }

  private finish(won: boolean) {
    this.live = false; this.liveGroupVisible(); this.removeCar();
    this.falling = false; this.fallBlock.visible = false;
    this.setHud('');
    if (won) {
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'stone arch fall' });
      try { this.game.wanted.addHeat(-25); } catch { /* wanted optional */ }
      this.game.hud.toast('ARCH FALL COMPLETE', `+${PAY.gig} dollars - 25 heat cleared`);
      this.game.bus.emit('mission', { kind: 'pass', id: 'crown-stone-arch-fall' });
    } else {
      this.game.hud.toast('TIME UP', `${this.clean} of ${GOAL} clean drops`);
      this.game.bus.emit('mission', { kind: 'fail', id: 'crown-stone-arch-fall' });
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  busy() { return this.live; }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) return;
    // Hook, rail and rigger only exist while a fall is live.
    if (this.live) {
      const t = this.game.time;
      this.hookZ = CZ + Math.sin(t * 0.45) * 4.5;
      this.hookY = 2.2 + 2.0 * (0.5 + 0.5 * Math.sin(t * 1.9 + 1.2));
      const good = this.hookY >= GOOD_H;
      if (good !== this.lastLampGood) {
        this.lastLampGood = good;
        this.lampMat.emissive.setHex(good ? 0x2fd86a : 0xffb020);
      }
      this.hookBlock.position.set(RAIL_X, this.hookY, this.hookZ);
      this.lampMesh.position.set(RAIL_X, this.hookY + 0.55, this.hookZ);
      const cableLen = Math.max(0.3, RAIL_Y - 0.75 - this.hookY);
      this.cable.scale.set(1, cableLen, 1);
      this.cable.position.set(RAIL_X, RAIL_Y - 0.75 - cableLen / 2, this.hookZ);
      if (dx * dx + dz * dz < 200 * 200) this.game.frameBlips.push(this.blip);
      this.checkAcc += dt;
      if (this.checkAcc >= 0.1) { this.checkAcc = 0; this.hookGood = good; }
      this.timeLeft -= dt;
      if (this.timeLeft <= 0) { this.timeLeft = 0; this.finish(this.clean >= GOAL); }
    }
    // Falling block physics (no allocation).
    if (this.falling) {
      if (this.landT > 0) {
        this.landT -= dt;
        if (this.landT <= 0) { this.falling = false; this.fallBlock.visible = false; }
      } else {
        this.fallV -= 22 * dt;
        this.fallY += this.fallV * dt;
        if (this.fallY <= 0.45) {
          this.fallY = 0.45; this.fallBlock.position.set(RAIL_X, 0.45, this.fallZ);
          this.landT = 0.8;
          (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/impactSoft_heavy_001.ogg', { volume: 0.5, position: new THREE.Vector3(RAIL_X, 0.5, this.fallZ) });
        } else {
          this.fallBlock.position.y = this.fallY;
        }
      }
    }
    if (this.live && this.ped && dx * dx + dz * dz < 120 * 120) this.ped.update(dt);
    const p = this.game.player.position;
    const pd2 = (p.x - CX) * (p.x - CX) + (p.z - CZ) * (p.z - CZ);
    const onFoot = !this.game.player.vehicle && !this.game.dead;
    if (!this.live) {
      if (onFoot && pd2 < 49) this.setHud(`Stone arch fall - ${PAY.petty} dollars entry`);
      else this.setHud('');
      if (onFoot && pd2 < 36) {
        (this.game as any).interact?.offer({
          id: 'crown-stone-arch-fall-start', x: CX, y: 1, z: CZ, r: 6, priority: 3,
          label: `Start the arch fall - ${PAY.petty} dollars`,
          act: () => this.startRun(),
        });
      }
    } else {
      this.setHud(`ARCH FALL ${this.clean}/${GOAL} - ${Math.ceil(this.timeLeft)}s - hook ${this.hookGood ? 'HIGH' : 'LOW'}`);
      if (onFoot && pd2 < 49) {
        (this.game as any).interact?.offer({
          id: 'crown-stone-arch-fall-drop', x: CX, y: 1, z: CZ, r: 7, priority: 4,
          label: this.hookGood ? 'Drop the stone - hook is high' : 'Drop the stone - hook is LOW',
          act: () => this.drop(),
        });
      }
    }
  }

  debug() {
    return { active: this.live, visible: this.group.visible, clean: this.clean, drops: this.drops, timeLeft: Math.ceil(this.timeLeft), hookGood: this.hookGood, hookY: Math.round(this.hookY * 10) / 10 };
  }

  dispose() {
    this.disposed = true;
    this.stop();
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) this.game.removeVehicle(this.car);
    this.car = null;
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    this.myGeos.length = 0;
    this.lampMat.dispose();
    this.ring.remove();
    this.hud?.remove();
    delete (this.game as any).crownStoneArchFall;
  }
}

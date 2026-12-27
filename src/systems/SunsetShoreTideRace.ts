import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';

const CX = 12, CZ = 520, GY = 0.1;
const NEAR = 300;
const NEED = 6;
const DURATION = 150;
const CYCLE = 10;
const RETREAT = 5.5; // seconds per cycle the tide line runs up the sand; after that it holds still
const TIDE_SEA_Z = CZ - 7;
const TIDE_TOP_Z = CZ + 7;
const FRONT_X = 13.5;
const START_X = 13.5, START_Z = 526;
const SURF_Z = CZ - 6;
const CAR_KIND = 'sports' in VEHICLE_SPECS ? 'sports' : 'sedan';

function tinted(geo: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const g = geo.toNonIndexed();
  const c = new THREE.Color(hex);
  const n = g.attributes.position.count;
  const arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return g;
}

export class SunsetShoreTideRace implements System {
  static anchor = { x: CX, z: CZ, r: 40 };
  private group = new THREE.Group();
  private ring: InstHandle;
  private lampMat = mats.unique({ color: 0x2a1410, roughness: 0.4, emissive: 0xff9a3d, emissiveIntensity: 1 });
  private frontMesh: THREE.Mesh | null = null;
  private tideMesh: THREE.Mesh | null = null;
  private lampMesh: THREE.Mesh | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private parkedCar: Vehicle | null = null;
  private disposed = false;
  private live = false;
  private sprints = 0;
  private tLeft = 0;
  private tideT = 0;
  private tideAmt = 0.15;
  private runCd = 0;
  private surfCd = 0;
  private blip = { x: CX, z: CZ, color: '#ff6f61', size: 8 };

  constructor(private game: Game) {
    (game as any).sunsetShoreTideRace = this;
    this.group.name = 'sunset-shore-tide-race';
    this.game.gfx.scene.add(this.group);
    this.build();
    props.add(this.group, 'neon', { x: FRONT_X, y: GY + 4.6, z: CZ + 0.55, text: 'TIDE', color: 0x2fe8d8 });
    props.add(this.group, 'lamp', { x: 11, z: CZ + 7, color: 0xffd27a });
    props.add(this.group, 'floodlight', { x: 22, z: CZ + 3, rotY: Math.PI, color: 0x2fe8d8 });
    props.add(this.group, 'stall', { x: 20.5, z: CZ + 8.5, rotY: -0.3, text: 'SURF SHACK', color: 0xff6f61 });
    props.add(this.group, 'barrier', { x: 11, z: CZ + 3, rotY: 0.4, color: 0x2fe8d8 });
    props.add(this.group, 'cones', { x: 18, z: CZ + 6.5, color: 0xff6f61 });
    this.ring = inst.add('ring', { x: START_X, y: GY + 0.06, z: START_Z, scale: 1.5, color: 0xffd23f, owner: this.group });
    try {
      this.parkedCar = this.game.spawnVehicle(CAR_KIND, new THREE.Vector3(24.5, GY + 0.9, 524), Math.PI / 2, 0xff6f61);
      this.parkedCar.input.handbrake = true;
    } catch { this.parkedCar = null; }
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
  }

  private build() {
    const parts: THREE.BufferGeometry[] = [];
    const add = (geo: THREE.BufferGeometry, hex: number, x: number, y: number, z: number, rotX = 0, rotY = 0) => {
      const g = tinted(geo, hex);
      if (rotX) g.rotateX(rotX);
      if (rotY) g.rotateY(rotY);
      g.translate(x, y, z);
      parts.push(g);
    };
    const coral = 0xff6f61, turq = 0x19d3c5, steel = 0x2b3a4a, sand = 0xf2e8d0, wood = 0x8a5a3a;
    // Coral race front: posts, beam, trim, feet.
    for (const px of [FRONT_X - 3, FRONT_X + 3]) {
      add(new THREE.BoxGeometry(0.55, 5.2, 0.55), steel, px, GY + 2.6, CZ);
      add(new THREE.BoxGeometry(1.3, 0.35, 1.3), sand, px, GY + 0.18, CZ);
      add(new THREE.BoxGeometry(0.85, 0.35, 0.85), coral, px, GY + 5.35, CZ);
    }
    add(new THREE.BoxGeometry(6.6, 0.7, 0.6), coral, FRONT_X, GY + 4.9, CZ);
    add(new THREE.BoxGeometry(6.6, 0.18, 0.66), turq, FRONT_X, GY + 4.5, CZ);
    add(new THREE.BoxGeometry(6.6, 0.18, 0.66), turq, FRONT_X, GY + 5.3, CZ);
    // Tide rail: low rail the tide front runs along, north of the front.
    for (let i = 0; i < 5; i++) {
      const x = FRONT_X - 4 + i * 2;
      add(new THREE.CylinderGeometry(0.07, 0.07, 1.1, 8), steel, x, GY + 0.55, CZ - 4);
      add(new THREE.BoxGeometry(0.3, 0.12, 0.3), sand, x, GY + 0.06, CZ - 4);
    }
    add(new THREE.BoxGeometry(8.6, 0.16, 0.16), turq, FRONT_X, GY + 1.12, CZ - 4);
    add(new THREE.BoxGeometry(8.6, 0.1, 0.5), sand, FRONT_X, GY + 0.05, CZ - 4);
    // Runner lane: two turquoise lines running up the sand, coral finish ticks,
    // small posts every few metres. The tide front chases along this lane.
    for (const lx of [FRONT_X - 1.4, FRONT_X + 1.4]) {
      add(new THREE.BoxGeometry(0.22, 0.08, 14), turq, lx, GY + 0.05, CZ + 0.5);
      for (let i = 0; i < 4; i++) add(new THREE.BoxGeometry(0.28, 0.5, 0.28), steel, lx, GY + 0.25, CZ - 5.5 + i * 3.8);
    }
    add(new THREE.BoxGeometry(3.4, 0.1, 0.5), coral, FRONT_X, GY + 0.06, TIDE_TOP_Z - 0.4);
    add(new THREE.BoxGeometry(3.4, 0.1, 0.5), coral, FRONT_X, GY + 0.06, TIDE_SEA_Z + 0.4);
    // Start board: tilted board on two feet, facing the show camera.
    add(new THREE.BoxGeometry(2.6, 1.15, 0.14), wood, START_X, GY + 0.85, START_Z, -0.18);
    add(new THREE.BoxGeometry(2.6, 0.16, 0.16), coral, START_X, GY + 1.5, START_Z - 0.12, -0.18);
    add(new THREE.BoxGeometry(0.24, 0.5, 0.24), steel, START_X - 1, GY + 0.25, START_Z + 0.15);
    add(new THREE.BoxGeometry(0.24, 0.5, 0.24), steel, START_X + 1, GY + 0.25, START_Z + 0.15);
    add(new THREE.BoxGeometry(0.24, 0.5, 0.24), turq, START_X - 1, GY + 0.25, START_Z + 0.15);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      this.frontMesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.7, metalness: 0.25 }));
      this.frontMesh.castShadow = false; this.frontMesh.receiveShadow = true;
      this.frontMesh.matrixAutoUpdate = false; this.frontMesh.updateMatrix();
      this.group.add(this.frontMesh);
    }
    // Front lamp on the beam: the one pulsing unique-emissive material.
    const lampGeo = new THREE.SphereGeometry(0.22, 10, 8);
    const lamp = new THREE.Mesh(lampGeo, this.lampMat);
    lamp.position.set(FRONT_X, GY + 4.9, CZ + 0.45);
    lamp.castShadow = false; lamp.matrixAutoUpdate = false; lamp.updateMatrix();
    this.lampMesh = lamp;
    this.group.add(lamp);
    // Tide front: one merged coral/turquoise crest the update() runs up the sand, then holds.
    const tide: THREE.BufferGeometry[] = [];
    const sAdd = (g: THREE.BufferGeometry, hex: number, x: number, y: number, z: number) => {
      const t = tinted(g, hex); t.translate(x, y, z); tide.push(t);
    };
    sAdd(new THREE.BoxGeometry(11, 0.22, 1.1), 0x2fb9b0, 0, 0.11, 0);
    for (let i = 0; i < 5; i++) {
      const h = 0.55 + (i % 2 === 0 ? 0.55 : 0.3);
      sAdd(new THREE.BoxGeometry(1.5, h, 1.0), i % 2 === 0 ? turq : coral, -4.4 + i * 2.2, 0.22 + h / 2, 0);
    }
    const tGeo = mergeGeometries(tide, false);
    tide.forEach((g) => g.dispose());
    if (tGeo) {
      this.tideMesh = new THREE.Mesh(tGeo, mats.std({ vertexColors: true, roughness: 0.5, metalness: 0.1 }));
      this.tideMesh.castShadow = false; this.tideMesh.receiveShadow = true;
      this.tideMesh.position.set(FRONT_X, GY, TIDE_SEA_Z);
      this.group.add(this.tideMesh);
    }
  }

  busy() { return this.live; }

  get tideRetreating() { return this.tideT % CYCLE < RETREAT; }

  private startRun() {
    if (this.live || this.disposed) return;
    if (!charge(this.game, PAY.petty, 'retreat sprint entry')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars entry needed`);
      return;
    }
    this.live = true; this.sprints = 0; this.tLeft = DURATION;
    this.runCd = 0; this.surfCd = 0;
    this.game.bus.emit('mission', { kind: 'start', id: 'sunset-shore-tide-race', text: 'Sprint 6 times while the tide retreats' });
    this.game.hud.toast('RETREAT SPRINT - 150s', `6 clean sprints pay ${PAY.job} dollars`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/whoosh_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
  }

  private sprintTide() {
    if (!this.live || this.runCd > 0) return;
    this.runCd = 0.8;
    if (!this.tideRetreating) {
      this.tLeft = Math.max(0, this.tLeft - 10);
      this.ring.setColor(0xff4444);
      this.game.hud.toast('TIDE STILL!', 'Sprint only while the tide retreats - lost 10 seconds');
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
      if (this.tLeft <= 0) this.end(false);
      return;
    }
    this.sprints++;
    this.ring.setColor(0x3cdc5a);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/splash_001.ogg', { volume: 0.55, position: new THREE.Vector3(CX, 1, CZ) });
    if (this.sprints >= NEED) { this.end(true); return; }
    this.game.hud.toast(`RETREAT SPRINT ${this.sprints}/${NEED}`, 'Wait for the next retreat');
  }

  stop() { this.end(false); }

  private end(won: boolean) {
    if (!this.live) return;
    this.live = false;
    this.ring.setColor(0xffd23f);
    this.setHud('');
    if (won) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'retreat sprint' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'sunset-shore-tide-race' });
      this.game.hud.toast('RETREAT BANKED', `+${PAY.job} dollars - 6 clean sprints`);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'sunset-shore-tide-race' });
      this.game.hud.toast('TIDE RACE LOST', `${this.sprints}/${NEED} sprints - next entry ${PAY.petty} dollars`);
    }
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    if ((cam.x - CX) ** 2 + (cam.z - CZ) ** 2 > NEAR * NEAR) {
      if (this.group.visible) this.group.visible = false;
      return;
    }
    if (!this.group.visible) this.group.visible = true;
    const d = Math.min(dt, 0.05);
    this.tideT += d;
    const retreating = this.tideRetreating;
    let target = retreating ? 1 : 0.45;
    const wind = (this.game as any).weather?.wind as THREE.Vector3 | undefined;
    if (wind) target = retreating ? Math.min(1, 0.85 + Math.hypot(wind.x, wind.z) * 0.04) : Math.max(0.35, 0.5 - Math.hypot(wind.x, wind.z) * 0.02);
    this.tideAmt += (target - this.tideAmt) * Math.min(1, d * 1.6);
    if (this.tideMesh) {
      // One moving thing: the tide front runs up the sand during RETREAT, then holds at the top.
      const phase = this.tideT % CYCLE;
      this.tideMesh.position.z = phase < RETREAT ? TIDE_SEA_Z + (phase / RETREAT) * (TIDE_TOP_Z - TIDE_SEA_Z) : TIDE_TOP_Z;
      this.tideMesh.scale.y = 0.35 + this.tideAmt * 0.65;
      this.tideMesh.scale.x = 0.8 + this.tideAmt * 0.2;
    }
    this.lampMat.emissiveIntensity = retreating ? 1.6 + Math.sin(this.tideT * 10) * 1.0 : 0.45 + Math.sin(this.tideT * 2) * 0.15;
    if (!this.live) {
      this.runCd = 0; this.surfCd = 0;
      this.setHud('');
      const p = this.game.player.position;
      if (!this.game.player.vehicle && !this.game.dead && (p.x - START_X) ** 2 + (p.z - START_Z) ** 2 < 42) {
        (this.game as any).interact?.offer({
          id: 'sunset-shore-tide-race-start', x: START_X, y: GY + 1, z: START_Z, r: 6.5, priority: 6,
          label: `Start Retreat Sprint - ${PAY.petty} dollars entry, ${PAY.job} to win`,
          act: () => this.startRun(),
        });
      }
      this.game.frameBlips.push(this.blip);
      return;
    }
    this.game.frameBlips.push(this.blip);
    this.tLeft -= d;
    this.runCd = Math.max(0, this.runCd - d);
    this.surfCd = Math.max(0, this.surfCd - d);
    if (this.tLeft <= 0) { this.end(false); return; }
    const p = this.game.player.position;
    if (!this.game.player.vehicle && !this.game.dead && (p.x - START_X) ** 2 + (p.z - START_Z) ** 2 < 42) {
      (this.game as any).interact?.offer({
        id: 'sunset-shore-tide-race-run', x: START_X, y: GY + 1, z: START_Z, r: 6.5, priority: 6,
        label: retreating ? `Sprint with the tide - ${this.sprints}/${NEED}` : `Tide still - wait - ${this.sprints}/${NEED}`,
        act: () => this.sprintTide(),
      });
    }
    if (p.z < SURF_Z && p.x > 9 && p.x < 25 && this.surfCd <= 0) {
      this.surfCd = 8;
      try { this.game.wanted.addHeat(25); } catch { /* heat optional */ }
      this.game.hud.toast('SURF LINE', 'Board in the surf - +25 heat');
    }
    this.setHud(`RETREAT ${retreating ? 'RUNNING' : 'STILL'} - ${this.sprints}/${NEED} sprints - ${Math.ceil(this.tLeft)}s`);
  }

  debug() {
    return { active: this.live, visible: this.group.visible, sprints: this.sprints, tideRetreating: this.tideRetreating, tLeft: Math.ceil(this.tLeft) };
  }

  dispose() {
    this.disposed = true;
    if (this.parkedCar && !this.parkedCar.destroyed && this.game.player.vehicle !== this.parkedCar) {
      try { this.game.removeVehicle(this.parkedCar); } catch { /* already gone */ }
    }
    this.parkedCar = null;
    this.ring.remove();
    this.lampMat.dispose();
    if (this.frontMesh) this.frontMesh.geometry.dispose();
    if (this.tideMesh) this.tideMesh.geometry.dispose();
    if (this.lampMesh) this.lampMesh.geometry.dispose();
    this.game.gfx.scene.remove(this.group);
    this.hud?.remove();
    delete (this.game as any).sunsetShoreTideRace;
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }
}

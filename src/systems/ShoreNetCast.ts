import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import { mats } from '../render/Mats';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';

// Isla Fortuna east beach: dry sand at (-120, 1840), open water to the east (+x) from about -100.
// The chain of six nets runs from the casting platform (-110, 1840) out to (-68, 1840).
const CX = -120, CZ = 1840;
const PLATFORM_X = CX + 10;
const NET_X = -68, NET_Z = 1840;
const NEAR = 300;
const DURATION = 150;
const GOAL = 6;
const SPREAD_DUR = 7;
const BUNCH_DUR = 7;
const SNAG_COST = 10;
const SNAG_HEAT = 45;
const _m4 = new THREE.Matrix4();
const _cCyan = new THREE.Color(0x35e0ff);
const _cGold = new THREE.Color(0xffd23f);
const _cRed = new THREE.Color(0xff5544);

export class ShoreNetCast implements System {
  static anchor = { x: CX, z: CZ, r: 150 };
  private group = new THREE.Group();
  private liveGroup = new THREE.Group();
  private nets!: InstBatch;
  private restRing!: InstHandle;
  private lampMat: THREE.MeshStandardMaterial | null = null;
  private myGeos: THREE.BufferGeometry[] = [];
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#35e0ff', size: 9 };
  private active = false;
  private disposed = false;
  private timeLeft = 0;
  private pulls = 0;
  private phase: 'spread' | 'bunched' = 'spread';
  private cycleT = 0;
  private bunch = 0;
  private gy = 0.6;
  private waterY = -0.6;
  private car: Vehicle | null = null;

  constructor(private game: Game) {
    (game as any).shoreNetCast = this;
    this.group.name = 'shore-net-cast';
    this.liveGroup.name = 'shore-net-cast-live';
    this.liveGroup.visible = false;
    this.group.add(this.liveGroup);
    game.gfx.scene.add(this.group);
    this.gy = this.yAt(CX, CZ);
    this.waterY = this.waterAt(NET_X, NET_Z);
    // At rest: only the NET sign and one ring (radius 2.6 m) on the sand.
    // Everything else (platform, coral, lamps, car, nets) is live-only.
    props.add(this.group, 'sign', { x: CX + 5.5, y: this.gy, z: CZ, rotY: Math.PI / 2, text: 'NET', color: 0x35e0ff });
    this.buildDressing();
    this.buildNets();
    this.restRing = inst.add('ring', { x: CX, y: this.gy + 0.08, z: CZ, scale: 2.6, color: 0xffd23f, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.stop(false); });
  }

  private yAt(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* flat fallback */ }
    return 0.6;
  }

  private waterAt(x: number, z: number): number {
    try { const y = this.game.city.waterLevel(x, z); if (y !== null && Number.isFinite(y)) return y; } catch { /* sea fallback */ }
    return -0.6;
  }

  private part(list: THREE.BufferGeometry[], w: number, h: number, d: number, x: number, y: number, z: number, hex: number) {
    const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
    g.translate(x, y, z);
    const n = g.attributes.position.count;
    const col = new Float32Array(n * 3);
    const c = new THREE.Color(hex);
    for (let i = 0; i < n; i++) { col[i * 3] = c.r; col[i * 3 + 1] = c.g; col[i * 3 + 2] = c.b; }
    g.setAttribute('color', new THREE.BufferAttribute(col, 3));
    list.push(g);
  }

  private buildDressing() {
    props.add(this.liveGroup, 'stall', { x: CX, y: this.gy, z: CZ, rotY: Math.PI / 2, text: 'NET CAST', color: 0x35e0ff });
    props.add(this.liveGroup, 'neon', { x: CX + 4, y: this.yAt(CX + 4, CZ) + 4.2, z: CZ, rotY: Math.PI / 2, text: 'NET', color: 0x35e0ff });
    props.add(this.liveGroup, 'lamp', { x: CX + 4, y: this.yAt(CX + 4, CZ - 6), z: CZ - 6 });
    props.add(this.liveGroup, 'floodlight', { x: CX - 5, y: this.yAt(CX - 5, CZ + 7), z: CZ + 7, rotY: Math.PI / 2 });
    props.add(this.liveGroup, 'desk', { x: CX - 5, y: this.yAt(CX - 5, CZ - 6), z: CZ - 6, rotY: Math.PI / 2, text: 'HAULS', color: 0x35e0ff });
    props.add(this.liveGroup, 'cones', { x: CX + 2, y: this.yAt(CX + 2, CZ + 6), z: CZ + 6, rotY: Math.PI / 2 });

    // Casting platform + net rail + coral shore front, merged into one vertex-coloured mesh.
    const parts: THREE.BufferGeometry[] = [];
    const py = this.yAt(PLATFORM_X, CZ);
    this.part(parts, 2.4, 0.18, 5, PLATFORM_X, py + 0.09, CZ, 0x9a6a3a);
    for (const dx of [-1, 1]) for (const dz of [-2.2, 2.2]) {
      this.part(parts, 0.22, 1.1, 0.22, PLATFORM_X + dx, py - 0.35, CZ + dz, 0x6e4a26);
    }
    this.part(parts, 0.14, 0.14, 5, PLATFORM_X, py + 1.15, CZ, 0x2f8f9f);
    this.part(parts, 0.14, 0.14, 5, PLATFORM_X + 1.2, py + 1.15, CZ, 0x2f8f9f);
    const coral = [0xff7a6b, 0xff9a5a, 0xff6a8a, 0xffb06a, 0xe86a5a];
    for (let i = 0; i < 5; i++) {
      const cz = CZ - 4 + i * 2;
      this.part(parts, 1.6, 0.55 + (i % 2) * 0.25, 1.5, CX + 6, this.yAt(CX + 6, cz) + 0.3, cz, coral[i]);
    }
    this.part(parts, 0.3, 0.3, 0.3, PLATFORM_X, py + 1.3, CZ, 0x35e0ff);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      this.myGeos.push(geo);
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.liveGroup.add(mesh);
    }
    // Cast lamp: the one moving light, pulsing on its own unique emissive material.
    this.lampMat = mats.unique({ color: 0x223333, emissive: 0x35e0ff, emissiveIntensity: 0.6, roughness: 0.4 }) as THREE.MeshStandardMaterial;
    const lampGeo = new THREE.SphereGeometry(0.22, 10, 8);
    this.myGeos.push(lampGeo);
    const lamp = new THREE.Mesh(lampGeo, this.lampMat);
    lamp.position.set(PLATFORM_X, py + 1.3, CZ);
    this.liveGroup.add(lamp);

    // The parked car appears only while a run is live (spawnCar, in start()).
  }

  private buildNets() {
    // One SharedInst batch for the whole chain: six rings, one per net tied to the chain.
    this.nets = inst.batch('ring', GOAL, { owner: this.group });
    this.nets.visible = false;
    for (let i = 0; i < GOAL; i++) this.nets.setColorAt(i, _cCyan);
  }

  private placeNets() {
    const waterY = this.waterY + 0.25;
    for (let i = 0; i < GOAL; i++) {
      const t = i / (GOAL - 1);
      const x = PLATFORM_X + 3 + t * (NET_X - PLATFORM_X - 3) - this.bunch * 7;
      const zOff = Math.sin(i * 2.1) * (1 - this.bunch) * 6.5;
      _m4.makeScale(2.2 + this.bunch * 0.5, 1, 2.2 + this.bunch * 0.5);
      _m4.setPosition(x, waterY + Math.sin(this.game.time * 1.6 + i) * 0.05, NET_Z + zOff);
      this.nets.setMatrixAt(i, _m4);
      this.nets.setColorAt(i, this.bunch > 0.6 ? _cGold : _cCyan);
    }
  }

  start() {
    if (this.active || this.disposed) return;
    if (!charge(this.game, PAY.petty, 'net cast entry')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars entry`);
      return;
    }
    this.active = true;
    this.timeLeft = DURATION;
    this.pulls = 0;
    this.phase = 'spread';
    this.cycleT = 0;
    this.bunch = 0;
    this.liveGroup.visible = true;
    if (!this.car || this.car.destroyed) {
      try {
        this.car = this.game.spawnVehicle('sedan', new THREE.Vector3(CX - 9, this.yAt(CX - 9, CZ + 9) + 0.9, CZ + 9), Math.PI / 2, 0x35e0ff);
        this.car.input.handbrake = true;
      } catch { this.car = null; }
    }
    this.nets.visible = true;
    this.restRing.setVisible(false);
    this.placeNets();
    this.game.hud.toast('CHAIN CAST OUT', `6 pulls in ${DURATION} seconds - haul only when the shoal bunches`);
    this.game.bus.emit('mission', { kind: 'start', id: 'shore-net-cast', text: 'Haul 6 chain pulls while the shoal bunches' });
  }

  stop(win = false) {
    if (!this.active) return;
    this.active = false;
    this.liveGroup.visible = false;
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) this.game.removeVehicle(this.car);
    this.car = null;
    this.nets.visible = false;
    this.restRing.setVisible(true);
    this.setHud('');
    if (win) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'six chain pulls banked' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'shore-net-cast' });
      this.game.hud.toast('WHOLE SHOAL BANKED', `+${PAY.job} dollars`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'shore-net-cast' });
      this.game.hud.toast('CHAIN IN', `${this.pulls} of ${GOAL} pulls`);
    }
  }

  private haul() {
    if (!this.active) return;
    if (this.phase === 'bunched' && this.bunch > 0.6) {
      this.pulls++;
      this.phase = 'spread';
      this.cycleT = 0;
      this.game.hud.toast('CHAIN PULL', `${this.pulls} of ${GOAL} - the whole chain came in`);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/drop_002.ogg', { volume: 0.5, position: new THREE.Vector3(PLATFORM_X, 1, CZ) });
      if (this.pulls >= GOAL) this.stop(true);
      return;
    }
    // Spread haul: the chain snags on a stall / desk / cone and costs time and heat.
    this.timeLeft -= SNAG_COST;
    this.phase = 'spread';
    this.cycleT = 0;
    this.game.wanted.addHeat(SNAG_HEAT);
    this.game.hud.toast('NET SNAGGED', `Snagged on a prop - ${SNAG_COST} seconds lost`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5, position: new THREE.Vector3(PLATFORM_X, 1, CZ) });
    if (this.timeLeft <= 0) this.stop(false);
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    if (dx * dx + dz * dz >= NEAR * NEAR) { this.group.visible = false; return; }
    this.group.visible = true;
    if (this.lampMat) this.lampMat.emissiveIntensity = this.active ? 1.3 + Math.sin(this.game.time * 6) * 0.9 : 0.6;
    const p = this.game.player?.position;
    if (!p || this.game.dead) return;
    this.game.frameBlips.push(this.blip);

    if (this.active) {
      this.timeLeft -= dt;
      if (this.timeLeft <= 0) { this.stop(false); return; }
      this.cycleT += dt;
      if (this.phase === 'spread') {
        this.bunch = Math.max(0, this.bunch - dt * 1.5);
        if (this.cycleT >= SPREAD_DUR) { this.phase = 'bunched'; this.cycleT = 0; }
      } else {
        this.bunch = Math.min(1, this.bunch + dt / 1.5);
        if (this.cycleT >= BUNCH_DUR) { this.phase = 'spread'; this.cycleT = 0; }
      }
      this.placeNets();
      const bunched = this.phase === 'bunched' && this.bunch > 0.6;
      this.setHud(`CHAIN ${this.pulls}/${GOAL} - ${Math.ceil(this.timeLeft)}s - ${bunched ? 'SHOAL BUNCHED - HAUL!' : 'SHOAL SPREAD'}`);
      if (!this.game.player.vehicle && Math.hypot(p.x - PLATFORM_X, p.z - CZ) < 6) {
        (this.game as any).interact?.offer({
          id: 'shore-net-cast-haul', x: PLATFORM_X, y: this.gy + 1, z: CZ, r: 6, priority: 3,
          label: bunched ? 'Haul the chain - shoal bunched' : 'Haul the chain - shoal spread (risky)',
          act: () => this.haul(),
        });
      }
      return;
    }

    this.setHud('');
    if (!this.game.player.vehicle && Math.hypot(p.x - CX, p.z - CZ) < 6) {
      (this.game as any).interact?.offer({
        id: 'shore-net-cast-start', x: CX, y: this.gy + 1, z: CZ, r: 6, priority: 3,
        label: `Cast the chain - ${PAY.petty} dollars, 6 pulls for ${PAY.job} dollars`,
        act: () => this.start(),
      });
    }
  }

  busy(): boolean { return this.active; }

  debug() {
    return { active: this.active, visible: this.group.visible, pulls: this.pulls, timeLeft: Math.max(0, Math.ceil(this.timeLeft)), phase: this.phase, bunch: this.bunch };
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) this.game.removeVehicle(this.car);
    this.car = null;
    this.nets?.dispose();
    this.restRing?.remove();
    this.hud?.remove();
    this.game.gfx.scene.remove(this.group);
    this.lampMat?.dispose();
    this.lampMat = null;
    for (const g of this.myGeos) g.dispose();
    this.myGeos.length = 0;
    delete (this.game as any).shoreNetCast;
  }
}

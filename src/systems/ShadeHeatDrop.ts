// clearing: 24
import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import { inst, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge, takeUpTo } from '../core/Wallet';
import type { Vehicle } from '../entities/Vehicle';

const CX = 384, CZ = -1382, GY = 38.8;
const NEAR = 300;
const RUN_TIME = 300;
const SHADE_R = 3.4;
const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _s = new THREE.Vector3();
const _p = new THREE.Vector3();
const _c = new THREE.Color();

interface Patch { bx: number; bz: number; orbit: number; speed: number; phase: number; x: number; z: number; }

export class ShadeHeatDrop implements System {
  static anchor = { x: CX, z: CZ, r: 90 };
  private group = new THREE.Group();
  private patches: InstBatch;
  private rings: InstBatch;
  private pad: ReturnType<typeof inst.add>;
  private stallRing: ReturnType<typeof inst.add>;
  private cars: Vehicle[] = [];
  private carWp = [0, 1, 2, 3];
  private disposed = false;
  private running = false;
  private elapsed = 0;
  private shadeT = 0;
  private sunT = 0;
  private sunExposed = false;
  private starsDropped = 0;
  private inShade = false;
  private open = false;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#2fd8ff', size: 8 };
  private patchData: Patch[] = [
    { bx: CX - 13, bz: CZ - 8, orbit: 5.5, speed: 0.11, phase: 0.0, x: CX - 13, z: CZ - 8 },
    { bx: CX + 12, bz: CZ - 10, orbit: 6.0, speed: -0.09, phase: 1.7, x: CX + 12, z: CZ - 10 },
    { bx: CX - 11, bz: CZ + 11, orbit: 5.0, speed: -0.12, phase: 3.1, x: CX - 11, z: CZ + 11 },
    { bx: CX + 13, bz: CZ + 9, orbit: 5.8, speed: 0.10, phase: 4.6, x: CX + 13, z: CZ + 9 },
  ];

  constructor(private game: Game) {
    (game as any).shadeHeatDrop = this;
    this.group.name = 'shade-heat-drop';
    game.gfx.scene.add(this.group);
    this.build();
    this.patches = inst.batch('shadow', 4, { owner: this.group, color: 0x1a3a55 });
    this.rings = inst.batch('ring', 4, { owner: this.group, color: 0x35e0ff });
    this.pad = inst.add('disc', { x: CX, y: GY + 0.03, z: CZ, scale: 22, color: 0x3f7a4a, owner: this.group });
    this.stallRing = inst.add('ring', { x: CX, y: GY + 0.06, z: CZ - 14, scale: 3.2, color: 0xffd23f, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#aef2ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.running) this.stop(false); });
    this.refreshPatches(0);
  }

  private build() {
    props.add(this.group, 'stall', { x: CX, y: GY, z: CZ - 14, rotY: 0, text: 'SHADE\nHEAT', color: 0x2f8f8f });
    props.add(this.group, 'lamp', { x: CX - 4, y: GY, z: CZ - 13.5, color: 0xffd98a });
    props.add(this.group, 'floodlight', { x: CX + 5, y: GY, z: CZ - 13, rotY: -0.4, color: 0x35e0ff });
    props.add(this.group, 'crates', { x: CX - 5.5, y: GY, z: CZ - 12, rotY: 0.3, color: 0xc9a86a });
    props.add(this.group, 'barrels', { x: CX + 6, y: GY, z: CZ - 11.5, rotY: -0.2, color: 0x2a6fd8 });
    props.add(this.group, 'bench', { x: CX - 3, y: GY, z: CZ + 3, rotY: 0.5, color: 0x8a5a3a });
    props.add(this.group, 'cones', { x: CX + 4, y: GY, z: CZ + 5, rotY: -0.3, color: 0xff7722 });
  }

  private refreshPatches(t: number) {
    for (let i = 0; i < 4; i++) {
      const p = this.patchData[i];
      p.x = p.bx + Math.cos(t * p.speed + p.phase) * p.orbit;
      p.z = p.bz + Math.sin(t * p.speed * 0.83 + p.phase * 1.3) * p.orbit * 0.8;
      _m.compose(_p.set(p.x, GY + 0.07, p.z), _q.identity(), _s.set(SHADE_R, 1, SHADE_R));
      this.patches.setMatrixAt(i, _m);
      _m.compose(_p.set(p.x, GY + 0.09, p.z), _q.identity(), _s.set(SHADE_R + 0.35, 1, SHADE_R + 0.35));
      this.rings.setMatrixAt(i, _m);
      this.rings.setColorAt(i, _c.setHex(this.running && this.inShade && this.nearPatch(i) ? 0x3cdc5a : 0x35e0ff));
    }
    this.patches.instanceMatrix.needsUpdate = true;
    this.rings.instanceMatrix.needsUpdate = true;
  }

  private nearPatch(i: number): boolean {
    const p = this.game.player.position, d = this.patchData[i];
    return (p.x - d.x) ** 2 + (p.z - d.z) ** 2 < SHADE_R * SHADE_R;
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private start() {
    if (this.running || this.disposed) return;
    if (!this.open) { this.game.hud.toast('SHADE HEAT CLOSED', 'Open 11:00 to 16:00'); return; }
    if (!charge(this.game, PAY.petty, 'shade heat entry')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars entry fee`);
      return;
    }
    this.running = true;
    this.elapsed = 0; this.shadeT = 0; this.sunT = 0;
    this.sunExposed = false; this.starsDropped = 0; this.inShade = false;
    this.game.wanted.addHeat(300);
    this.game.bus.emit('mission', { kind: 'start', id: 'shade-heat-drop', text: 'Stay in the shade - cool your heat' });
    this.game.hud.toast('SHADE HEAT', 'Stay in the drifting shade - 10 s drops a star');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: this.game.player.position });
  }

  private stop(win: boolean) {
    if (!this.running) return;
    this.running = false;
    this.shadeT = 0; this.sunT = 0;
    if (win) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'shade heat clear' });
      if (!this.sunExposed) {
        this.game.bus.emit('cash', { amount: PAY.score, reason: 'shade heat no sun' });
        this.game.hud.toast('CLEAN COOL-DOWN', `+${PAY.job + PAY.score} dollars - never hit the sun`);
      } else {
        this.game.hud.toast('HEAT COOLED', `+${PAY.job} dollars`);
      }
      this.game.bus.emit('mission', { kind: 'pass', id: 'shade-heat-drop' });
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'shade-heat-drop' });
    }
    this.setHud('');
  }

  busy() { return this.running; }

  private ensureCars() {
    if (this.cars.length) return;
    const spots: Array<[number, number, number]> = [
      [CX - 18, CZ + 16, 0], [CX + 18, CZ + 15, Math.PI],
    ];
    for (const [x, z, yaw] of spots) {
      const v = this.game.spawnVehicle('police', new THREE.Vector3(x, GY + 1, z), yaw, 0x2244aa);
      v.input.handbrake = true;
      this.cars.push(v);
    }
  }

  private dropCars() {
    for (const c of this.cars) if (!c.destroyed && this.game.player.vehicle !== c) this.game.removeVehicle(c);
    this.cars.length = 0;
  }

  private patrolCars(d: number) {
    const wps: Array<[number, number]> = [[CX - 18, CZ + 16], [CX + 18, CZ + 16], [CX + 18, CZ - 16], [CX - 18, CZ - 16]];
    for (let i = 0; i < this.cars.length; i++) {
      const c = this.cars[i];
      if (c.destroyed || this.game.player.vehicle === c) continue;
      const wp = wps[this.carWp[i] % 4];
      const dx = wp[0] - c.position.x, dz = wp[1] - c.position.z;
      const dist = Math.hypot(dx, dz);
      if (dist < 3) { this.carWp[i] = (this.carWp[i] + 1) % 4; continue; }
      const f = c.forward(); f.y = 0;
      const ang = Math.atan2(f.z * dx - f.x * dz, f.x * dx + f.z * dz);
      c.input.handbrake = false;
      c.input.steer = THREE.MathUtils.clamp(-ang * 2.2, -1, 1);
      c.input.throttle = Math.abs(ang) > 1.9 ? -0.7 : Math.abs(ang) > 0.7 ? 0.35 : 0.8;
    }
  }

  update(dt: number) {
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { this.setHud(''); return; }
    this.open = this.game.gfx.timeOfDay >= 11 && this.game.gfx.timeOfDay < 16;
    this.refreshPatches(this.game.time);
    if (this.open && !this.running) {
      const p = this.game.player.position;
      if (!this.game.player.vehicle && !this.game.dead && (p.x - CX) ** 2 + (p.z - (CZ - 14)) ** 2 < 36) {
        (this.game as any).interact?.offer({
          id: 'shade-heat-drop', x: CX, y: GY + 1, z: CZ - 14, r: 6, priority: 3,
          label: `Cool your heat - ${PAY.petty} dollars entry`,
          act: () => this.start(),
        });
        this.game.frameBlips.push(this.blip);
      }
    }
    if (this.open) this.ensureCars(); else this.dropCars();
    if (this.cars.length) this.patrolCars(d);
    if (!this.running) return;
    this.elapsed += d;
    const p = this.game.player.position;
    const onFoot = !this.game.player.vehicle && !this.game.dead;
    this.inShade = onFoot && this.patchData.some((_, i) => this.nearPatch(i));
    if (this.inShade) {
      this.sunT = Math.max(0, this.sunT - d * 0.5);
      this.shadeT += d;
      if (this.shadeT >= 10) {
        this.shadeT = 0;
        this.starsDropped++;
        this.game.wanted.addHeat(-100);
        if (this.game.wanted.heat < 0) this.game.wanted.heat = 0;
        this.game.hud.toast('COOLING', `Star dropped - ${this.starsDropped} dropped`);
        (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.4, position: p });
      }
    } else if (onFoot) {
      this.shadeT = Math.max(0, this.shadeT - d * 0.5);
      this.sunT += d;
      if (this.sunT >= 10) {
        this.sunT = 0;
        this.sunExposed = true;
        takeUpTo(this.game, PAY.petty, 'sun exposure');
        this.game.wanted.addHeat(20);
        this.game.hud.toast('SUN HIT', `${PAY.petty} dollars fine - plus 20 heat`);
      }
    }
    const left = Math.max(0, Math.ceil(RUN_TIME - this.elapsed));
    const state = this.inShade ? `IN SHADE ${Math.floor(this.shadeT)}/10s` : `SUN ${Math.floor(this.sunT)}/10s`;
    this.setHud(`${state} - ${this.game.wanted.level} stars - ${left}s left`);
    if (this.game.wanted.level === 0 && this.elapsed > 2) this.stop(true);
    else if (this.elapsed >= RUN_TIME) this.stop(false);
  }

  debug() {
    return {
      active: this.running,
      visible: this.group.visible,
      open: this.open,
      inShade: this.inShade,
      starsDropped: this.starsDropped,
      shadeT: Math.round(this.shadeT * 10) / 10,
      sunT: Math.round(this.sunT * 10) / 10,
      elapsed: Math.round(this.elapsed),
      cars: this.cars.length,
      patches: this.patchData.map((p) => [Math.round(p.x), Math.round(p.z)]),
    };
  }

  dispose() {
    this.disposed = true;
    this.running = false;
    this.dropCars();
    this.patches?.dispose();
    this.rings?.dispose();
    this.pad?.remove();
    this.stallRing?.remove();
    this.hud?.remove();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    delete (this.game as any).shadeHeatDrop;
  }
}

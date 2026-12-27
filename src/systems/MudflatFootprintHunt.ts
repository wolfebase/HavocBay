import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';

const CX = -540, CZ = 1826;
const NEAR = 300;
const GOAL = 6;
const TIME_LIMIT = 120;
const SHINE_PERIOD = 6.5;
const SHINE_DRY = 3.2;
const SHINE_WET = 4.4;
const DULL_COST = 10;

const _m = new THREE.Matrix4();
const _c = new THREE.Color();

export class MudflatFootprintHunt implements System {
  static anchor = { x: CX, z: CZ, r: 70 };
  private group = new THREE.Group();
  private runGroup = new THREE.Group();
  private restRing: ReturnType<typeof inst.add> | null = null;
  private targetRing: ReturnType<typeof inst.add> | null = null;
  private shineStrip: InstBatch | null = null;
  private prints: InstBatch | null = null;
  private geos: THREE.BufferGeometry[] = [];
  private glowMat: THREE.MeshStandardMaterial | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private blip: Blip = { x: CX, z: CZ, color: '#35e8ff', size: 9 };
  private baseY = 5.4;
  private running = false;
  private reads = 0;
  private left = TIME_LIMIT;
  private shineT = 0;
  private shineDur = SHINE_DRY;
  private wasShining = false;
  private fx = CX;
  private fz = CZ - 4;
  private car: Vehicle | null = null;
  private weatherAcc = 0;

  constructor(private game: Game) {
    (game as any).mudflatFootprintHunt = this;
    this.group.name = 'mudflat-footprint-hunt';
    this.group.userData.hero = true;
    this.baseY = this.ground(CX, CZ);
    this.runGroup.name = 'mudflat-footprint-hunt-run';
    this.runGroup.visible = false;
    this.group.add(this.runGroup);
    game.gfx.scene.add(this.group);
    this.build();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#aef3ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    try { game.hud.region('bc').appendChild(this.hud); } catch { /* hud not ready */ }
    game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
  }

  private ground(x: number, z: number): number {
    try { const y = (this.game as any).city?.heightAt?.(x, z); if (typeof y === 'number' && Number.isFinite(y)) return y; } catch { /* fallback */ }
    return 5.4 + (z - CZ) * 0.015;
  }

  private build(): void {
    // Rest front only: turquoise MUD sign + one ring (scale 1.5 = 3 m across) on the dry edge.
    props.add(this.group, 'sign', { x: CX, y: this.baseY + 1.7, z: CZ + 3, text: 'MUD\nHUNT', color: 0x35b6d9 });
    this.restRing = inst.add('ring', { x: CX, y: this.baseY + 0.06, z: CZ, scale: 1.5, color: 0x35b6d9, owner: this.group });

    // Run front: coral mudflat + six PropKit props on the dry edge (z > CZ + 10).
    const ez = CZ + 14;
    const gy = (x: number, z: number) => this.ground(x, z);
    props.add(this.runGroup, 'neon', { x: CX - 10, y: gy(CX - 10, ez) + 3.4, z: ez, text: 'MUD', color: 0x35e0ff });
    props.add(this.runGroup, 'lamp', { x: CX - 4, y: gy(CX - 4, ez), z: ez, color: 0xffd27a });
    props.add(this.runGroup, 'floodlight', { x: CX + 6, y: gy(CX + 6, ez), z: ez, color: 0x35e0ff });
    props.add(this.runGroup, 'stall', { x: CX + 13, y: gy(CX + 13, ez), z: ez, text: 'SHINE READS', color: 0x35b6d9 });
    props.add(this.runGroup, 'desk', { x: CX + 20, y: gy(CX + 20, ez + 1), z: ez + 1, rotY: -0.4, text: 'TIDE' });
    props.add(this.runGroup, 'cones', { x: CX - 16, y: gy(CX - 16, ez), z: ez, color: 0xff8a3a });

    // Mud slab: 6 merged boxes across the flat, gentle slope by ground height.
    const mud: THREE.BufferGeometry[] = [];
    for (let i = 0; i < 6; i++) {
      const x = CX - 22.5 + i * 9;
      const g = new THREE.BoxGeometry(9.4, 0.14, 26).toNonIndexed();
      g.translate(x, this.ground(x, CZ - 2) + 0.03, CZ - 2);
      mud.push(g);
    }
    const mudGeo = mergeGeometries(mud, false);
    mud.forEach((g) => g.dispose());
    if (mudGeo) {
      this.geos.push(mudGeo);
      const mesh = new THREE.Mesh(mudGeo, mats.std({ color: 0x8a6f52, roughness: 0.95 }));
      mesh.receiveShadow = true; mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.runGroup.add(mesh);
    }

    // Coral shells + sand flecks: 14 merged lumps.
    const shells: THREE.BufferGeometry[] = [];
    for (let i = 0; i < 14; i++) {
      const x = CX - 21 + ((i * 29) % 42), z = CZ - 11 + ((i * 11) % 20);
      const g = new THREE.BoxGeometry(0.55, 0.2, 0.42).toNonIndexed();
      g.rotateY(i * 0.7);
      g.translate(x, this.ground(x, z) + 0.1, z);
      shells.push(g);
    }
    const shellGeo = mergeGeometries(shells, false);
    shells.forEach((g) => g.dispose());
    if (shellGeo) {
      this.geos.push(shellGeo);
      const mesh = new THREE.Mesh(shellGeo, mats.std({ color: 0xff8a7a, roughness: 0.8 }));
      mesh.castShadow = false; mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.runGroup.add(mesh);
    }

    // One unique emissive material drives both the shine sheet and the trail-lamp bulb.
    this.glowMat = mats.unique({ color: 0x0a3a44, emissive: 0x35e8ff, emissiveIntensity: 0.1, transparent: true, opacity: 0.12, depthWrite: false });
    const sheetGeo = new THREE.PlaneGeometry(46, 26).rotateX(-Math.PI / 2);
    this.geos.push(sheetGeo);
    const sheet = new THREE.Mesh(sheetGeo, this.glowMat);
    sheet.position.set(CX, this.ground(CX, CZ - 2) + 0.1, CZ - 2);
    sheet.renderOrder = 2;
    this.runGroup.add(sheet);

    // Trail lamp: coral pole + glowing bulb on the same unique material.
    const poleGeo = new THREE.CylinderGeometry(0.09, 0.12, 3.2, 8);
    this.geos.push(poleGeo);
    const pole = new THREE.Mesh(poleGeo, mats.std({ color: 0xff8a7a, roughness: 0.7 }));
    pole.position.set(CX - 24, this.ground(CX - 24, CZ + 8) + 1.6, CZ + 8);
    pole.castShadow = false;
    this.runGroup.add(pole);
    const bulbGeo = new THREE.SphereGeometry(0.28, 12, 8);
    this.geos.push(bulbGeo);
    const bulb = new THREE.Mesh(bulbGeo, this.glowMat);
    bulb.position.set(CX - 24, this.ground(CX - 24, CZ + 8) + 3.3, CZ + 8);
    this.runGroup.add(bulb);

    // Shine strip: one SharedInst batch of discs along the wet line.
    this.shineStrip = inst.batch('disc', 12, { owner: this.runGroup, base: new THREE.Matrix4().makeScale(3.4, 1, 1.5), color: 0x2a6a7a });
    this.shineStrip.visible = false;
    this.shineStrip.count = 12;
    for (let i = 0; i < 12; i++) {
      const x = CX - 22 + i * 4;
      _m.makeTranslation(x, this.ground(x, CZ - 2) + 0.12, CZ - 2);
      this.shineStrip.setMatrixAt(i, _m);
      this.shineStrip.setColorAt(i, _c.setHex(0x2a6a7a));
    }
    // Footprint trail: 5 discs ending at the read spot.
    this.prints = inst.batch('disc', 5, { owner: this.runGroup, base: new THREE.Matrix4().makeScale(0.5, 1, 0.36), color: 0x9a8a6a });
    this.prints.visible = false;
    this.targetRing = inst.add('ring', { x: CX, y: 1, z: CZ, scale: 1.2, color: 0x35e8ff, owner: this.runGroup, visible: false });
  }

  busy(): boolean { return this.running; }

  private shining(): boolean { return this.shineT < this.shineDur; }

  private playSound(): void {
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.45, position: new THREE.Vector3(CX, 1, CZ) }); } catch { /* no audio */ }
  }

  private start(): void {
    if (this.running) return;
    if (!charge(this.game, PAY.petty, 'mudflat shine hunt')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars needed`);
      return;
    }
    this.running = true; this.runGroup.visible = true;
    this.reads = 0; this.left = TIME_LIMIT; this.shineT = 0; this.wasShining = false;
    this.game.bus.emit('mission', { kind: 'start', id: 'mudflat-footprint-hunt', text: 'Read 6 footprints while the mud shines' });
    this.game.hud.toast('SHINE HUNT', `Read on the shine - 6 reads pay ${PAY.job} dollars`);
    this.spawnCar();
    this.spawnPrint();
    this.playSound();
  }

  private spawnCar(): void {
    if (this.car) return;
    try {
      const v = this.game.spawnVehicle('sedan', new THREE.Vector3(CX + 14, this.ground(CX + 14, CZ + 16) + 0.6, CZ + 16), -0.3, 0xff7a5a);
      if (v.input) v.input.handbrake = true;
      this.car = v;
    } catch { this.car = null; }
  }

  private removeCar(): void {
    const v = this.car; this.car = null;
    if (v && !v.destroyed && this.game.player.vehicle !== v) {
      try { this.game.removeVehicle(v); } catch { /* already gone */ }
    }
  }

  private spawnPrint(): void {
    this.fx = CX - 20 + Math.random() * 40;
    this.fz = CZ - 11 + Math.random() * 19;
    const fy = this.ground(this.fx, this.fz) + 0.14;
    if (this.prints) {
      this.prints.visible = true;
      for (let i = 0; i < 5; i++) {
        const t = i / 4;
        const x = this.fx - 3.4 * (1 - t), z = this.fz - 1.6 * (1 - t);
        _m.makeTranslation(x, this.ground(x, z) + 0.14, z);
        this.prints.setMatrixAt(i, _m);
      }
      this.prints.count = 5;
    }
    this.targetRing?.set(this.fx, fy, this.fz, 1.2);
    this.targetRing?.setVisible(true);
    this.blip.x = this.fx; this.blip.z = this.fz;
  }

  private read(): void {
    if (!this.running) return;
    if (this.shining()) {
      this.reads++;
      this.playSound();
      this.game.hud.toast('READ ON THE SHINE', `${this.reads} of ${GOAL} reads`);
      if (this.prints) this.prints.visible = false;
      this.targetRing?.setVisible(false);
      if (this.reads >= GOAL) { this.win(); return; }
      this.spawnPrint();
    } else {
      this.left = Math.max(0, this.left - DULL_COST);
      this.game.hud.toast('DULL READ', `- ${DULL_COST} seconds - wait for the shine`);
      if (this.left <= 0) this.fail();
    }
  }

  private win(): void {
    this.running = false;
    this.hideRun();
    this.game.bus.emit('cash', { amount: PAY.job, reason: 'mudflat shine hunt' });
    this.game.bus.emit('mission', { kind: 'pass', id: 'mudflat-footprint-hunt' });
    this.game.hud.toast('SHINE HUNT DONE', `+${PAY.job} dollars`);
    this.setHud('');
  }

  private fail(): void {
    if (!this.running) return;
    this.running = false;
    this.hideRun();
    this.game.bus.emit('mission', { kind: 'fail', id: 'mudflat-footprint-hunt' });
    this.game.hud.toast('TIDE TOOK THE SHINE', 'Start again at the MUD sign');
    this.setHud('');
  }

  private hideRun(): void {
    this.runGroup.visible = false;
    if (this.prints) this.prints.visible = false;
    this.targetRing?.setVisible(false);
    if (this.shineStrip) this.shineStrip.visible = false;
    this.removeCar();
  }

  stop(): void {
    if (!this.running) return;
    this.running = false;
    this.hideRun();
    this.setHud('');
  }

  private setHud(s: string): void {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private weatherCheck(): void {
    try {
      const wet = (this.game as any).weather?.wet;
      this.shineDur = typeof wet === 'number' && wet > 0.35 ? SHINE_WET : SHINE_DRY;
    } catch { this.shineDur = SHINE_DRY; }
  }

  update(dt: number): void {
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    this.group.visible = dx * dx + dz * dz < NEAR * NEAR;
    if (!this.group.visible) return;

    const p = this.game.player?.position;
    if (!p || this.game.dead) {
      this.setHud(this.running ? `SHINE READS ${this.reads}/${GOAL} - ${Math.ceil(this.left)}s` : '');
      return;
    }

    if (!this.running) {
      if (!this.game.player.vehicle && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 49) {
        (this.game as any).interact?.offer({
          id: 'mudflat-footprint-hunt', x: CX, y: this.baseY + 1, z: CZ, r: 6, priority: 3,
          label: `Shine hunt - ${PAY.petty} dollars, 6 reads pay ${PAY.job} dollars`,
          act: () => this.start(),
        });
        this.setHud('SHINE HUNT - read footprints while the mud shines');
      } else {
        this.setHud('');
      }
      return;
    }

    this.left -= d;
    if (this.left <= 0) { this.fail(); return; }
    this.shineT += d;
    if (this.shineT >= SHINE_PERIOD) this.shineT -= SHINE_PERIOD;
    this.weatherAcc += d;
    if (this.weatherAcc >= 1) { this.weatherAcc = 0; this.weatherCheck(); }

    const shine = this.shining();
    if (shine !== this.wasShining) {
      this.wasShining = shine;
      if (this.shineStrip) this.shineStrip.visible = true;
      if (this.shineStrip) {
        const col = shine ? 0x35e8ff : 0x2a6a7a;
        for (let i = 0; i < 12; i++) this.shineStrip.setColorAt(i, _c.setHex(col));
      }
      if (this.prints) {
        const pc = shine ? 0xffe9a0 : 0x9a8a6a;
        for (let i = 0; i < 5; i++) this.prints.setColorAt(i, _c.setHex(pc));
      }
      this.targetRing?.setColor(shine ? 0x35e8ff : 0x9a8a6a);
      this.game.frameBlips.push(this.blip);
    }
    if (this.glowMat) {
      const target = shine ? 2.2 + Math.sin(this.shineT * 6) * 0.5 : 0.1;
      this.glowMat.emissiveIntensity = target;
      this.glowMat.opacity = shine ? 0.35 : 0.1;
    }
    this.game.frameBlips.push(this.blip);

    if (!this.game.player.vehicle && (p.x - this.fx) ** 2 + (p.z - this.fz) ** 2 < 16) {
      (this.game as any).interact?.offer({
        id: 'mudflat-footprint-read', x: this.fx, y: 1, z: this.fz, r: 4, priority: 4,
        label: shine ? 'Read footprint - mud shining' : `Read footprint - dull, -${DULL_COST}s`,
        act: () => this.read(),
      });
    }
    this.setHud(`SHINE READS ${this.reads}/${GOAL} - ${Math.ceil(this.left)}s - ${shine ? 'mud shining' : 'dull - wait for the wave'}`);
  }

  debug() {
    return { active: this.running, visible: this.group.visible, reads: this.reads, left: Math.ceil(this.left), shining: this.shining(), fx: this.fx, fz: this.fz };
  }

  dispose(): void {
    this.disposed = true;
    this.running = false;
    this.removeCar();
    this.prints?.dispose(); this.prints = null;
    this.shineStrip?.dispose(); this.shineStrip = null;
    this.targetRing?.remove(); this.targetRing = null;
    this.restRing?.remove(); this.restRing = null;
    this.hud?.remove(); this.hud = null;
    this.game.gfx.scene.remove(this.group);
    for (const g of this.geos) g.dispose();
    this.geos.length = 0;
    this.glowMat?.dispose();
    this.glowMat = null;
    delete (this.game as any).mudflatFootprintHunt;
  }
}

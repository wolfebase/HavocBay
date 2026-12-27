/**
 * S3784 Sunset East Chase, rebuilt around the cutback: the quarry reacts.
 * Pay PAY.petty at the ring to start a 120 s chase down the x=492 road.
 * While the quarry runs toward the road, hold the cutback offer for 1 s to
 * force it back toward the road; call while it runs away and lose 10 s.
 * Six cutbacks bank PAY.job and raise heat. The quarry also cuts back on
 * its own when the cop closes in, so no two chases take the same corners.
 * At rest only the turquoise CHASE sign and one ring (3 m across) show; the
 * coral front, dune wall, props and kerb car appear while a chase runs.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { Driver } from '../ai/Driver';
import type { Vehicle } from '../entities/Vehicle';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';
import { mats } from '../render/Mats';
import { props } from '../render/PropKit';
import { inst, type InstHandle } from '../render/SharedInst';

const CX = 480, CZ = 396; // pavement, 12 m west of the x=492 road line
const ROAD_X = 492;
const NEAR = 300;
const RING_R = 4.5;
const DURATION = 120;
const NEED = 6;
const JUKE_DIST = 35;
const JUKE_EVERY = 6;

// Road-line goals only (x or z a multiple of 82) so the Drivers stay on lanes.
const GOALS: ReadonlyArray<readonly [number, number]> = [
  [ROAD_X, 328], [ROAD_X, 492], [574, 410], [574, 328], [410, 410], [410, 328],
];
const ROAD_ZS = [328, 410, 492];

export class SunsetEastChase implements System {
  static anchor = { x: CX, z: CZ, r: 40 };
  private group = new THREE.Group();
  private dress = new THREE.Group(); // chase front + props + kerb car: only while running
  private ring!: InstHandle;
  private blip: Blip = { x: CX, z: CZ, color: '#2fe0d0', size: 9, job: true };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private quarry: Vehicle | null = null;
  private cop: Vehicle | null = null;
  private showCar: Vehicle | null = null;
  private quarryDriver: Driver | null = null;
  private copDriver: Driver | null = null;
  private goal = new THREE.Vector3(ROAD_X, 0, 328);
  private copGoal = new THREE.Vector3(ROAD_X, 0, 360);
  private duration = 0;
  private successes = 0;
  private jukeT = 0;
  private callCd = 0;
  private tickAcc = 0;
  private heatAcc = 0;
  private flashT = 0;
  private prevQ = new THREE.Vector3();
  private qvX = 0;
  private towardRoad = false;
  private sirenLamp: THREE.Mesh | null = null;
  private sirenMat = mats.unique({ color: 0x330000, emissive: 0xff2222, emissiveIntensity: 2.5 });
  private sirenGeo = new THREE.BoxGeometry(0.55, 0.18, 0.32);
  private myGeos: THREE.BufferGeometry[] = [];

  constructor(private game: Game) {
    (game as any).sunsetEastChase = this;
    this.group.name = 'sunset-east-chase';
    this.dress.name = 'sunset-east-dress';
    this.group.add(this.dress);
    this.game.gfx.scene.add(this.group);
    // At rest: only the turquoise CHASE sign and the ring.
    props.add(this.group, 'neon', { x: 482, y: 4.2, z: 390, rotY: Math.PI / 2, text: 'CHASE', color: 0x2fe0d0 });
    this.ring = inst.add('ring', { x: CX, y: 0.05, z: CZ, scale: 1.5, color: 0x2fe0d0, owner: this.group });
    this.buildDress();
    if (game.hud?.region) {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#8ff5e8;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      this.hud.style.display = 'none';
      game.hud.region('bc').appendChild(this.hud);
    }
    this.registerPhone();
  }

  private merged(parts: THREE.BufferGeometry[], mat: THREE.Material) {
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.myGeos.push(geo);
    const mesh = new THREE.Mesh(geo, mat);
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.dress.add(mesh);
  }

  private buildDress() {
    this.dress.visible = false;
    // Dune wall: low sand mounds along the west edge of the pavement.
    const dunes: THREE.BufferGeometry[] = [];
    for (let i = 0; i < 5; i++) {
      const g = new THREE.BoxGeometry(2.6, 1.1 + (i % 2) * 0.4, 3.4).toNonIndexed();
      g.rotateY((i % 2 ? -1 : 1) * 0.12);
      g.translate(474.5, 0.6 + (i % 2) * 0.2, 388 + i * 4.4);
      dunes.push(g);
    }
    this.merged(dunes, mats.std({ color: 0xd9a86a, roughness: 1 }));
    // Coral chase front: a low wall facing the road, with a darker foot.
    const front: THREE.BufferGeometry[] = [];
    for (let i = 0; i < 4; i++) {
      const g = new THREE.BoxGeometry(1.2, 1.05, 3.6).toNonIndexed();
      g.translate(480, 0.55, 390 + i * 4.2);
      front.push(g);
      const foot = new THREE.BoxGeometry(1.5, 0.25, 3.9).toNonIndexed();
      foot.translate(480, 0.12, 390 + i * 4.2);
      front.push(foot);
    }
    this.merged(front, mats.std({ color: 0xff5a4e, roughness: 0.7 }));
    // Six PropKit props, all west of the kerb (x <= 482).
    props.add(this.dress, 'lamp', { x: 477, z: 402 });
    props.add(this.dress, 'floodlight', { x: 476, z: 388, rotY: Math.PI / 2 });
    props.add(this.dress, 'stall', { x: 479, z: 392, rotY: Math.PI / 2, text: 'CUTBACK', color: 0x2fe0d0 });
    props.add(this.dress, 'cones', { x: 480, z: 400, rotY: 0.4 });
    props.add(this.dress, 'barrier', { x: 480, z: 399, rotY: Math.PI / 2 });
    props.add(this.dress, 'neon', { x: 482, y: 4.2, z: 404, rotY: Math.PI / 2, text: 'CUTBACK', color: 0xff5a4e });
  }

  private spawnShowCar() {
    if (this.showCar && !this.showCar.destroyed) return;
    try {
      // West kerb bay (6.5 m west of the road line), not in a driving lane.
      const v = this.game.spawnVehicle('sports', new THREE.Vector3(ROAD_X - 6.5, 0.9, 412), 0, 0xff5a4e);
      v.input.handbrake = true;
      this.showCar = v;
    } catch { this.showCar = null; }
  }

  private removeShowCar() {
    if (this.showCar && !this.showCar.destroyed && this.game.player.vehicle !== this.showCar) {
      try { this.game.removeVehicle(this.showCar); } catch { /* gone */ }
    }
    this.showCar = null;
  }

  busy() { return this.active; }

  private registerPhone() {
    try {
      const phone = (this.game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'sunset-east-chase', name: 'SUNSET CHASE', glyph: 'C', bg: '#8f1f2e',
        rows: () => [
          { t: this.active ? 'Chase on the east pavement' : 'Sunset Shore chase', s: this.active ? `Cutbacks ${this.successes}/${NEED} - hold the prompt at the ring` : `Pay ${PAY.petty} dollars at the ring to start`, c: '#2fe0d0' },
          { t: 'Call a chase now', s: `${NEED} cutbacks pay ${PAY.job} dollars`, act: () => this.start() },
        ],
      });
    } catch { /* phone optional */ }
  }

  start() {
    if (this.disposed || this.active) return;
    // Spawn first: never take the entry fee when no chase can run.
    const quarry = this.safeSpawn('sports', new THREE.Vector3(ROAD_X + 2.2, 0.9, 352), 0, 0xd8322a);
    const cop = this.safeSpawn('police', new THREE.Vector3(ROAD_X + 2.2, 0.9, 334), 0, 0x1a2a4a);
    this.quarry = quarry; this.cop = cop;
    if (!quarry || !cop) { this.clearCars(); return; }
    if (!charge(this.game, PAY.petty, 'sunset east chase')) {
      this.clearCars();
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars to start the chase`);
      return;
    }
    quarry.driver = 'ai'; cop.driver = 'ai'; cop.siren = true;
    this.quarryDriver = new Driver(quarry);
    this.quarryDriver.lane = 2.2; this.quarryDriver.cruise = 26; this.quarryDriver.aggression = 0.7; this.quarryDriver.express = true;
    this.copDriver = new Driver(cop);
    this.copDriver.lane = 2.2; this.copDriver.cruise = 28; this.copDriver.aggression = 0.6; this.copDriver.express = true;
    this.sirenLamp = new THREE.Mesh(this.sirenGeo, this.sirenMat);
    this.sirenLamp.position.set(0, 1.35, 0);
    this.sirenLamp.castShadow = false;
    quarry.mesh.add(this.sirenLamp);
    this.prevQ.copy(quarry.position); this.qvX = 0; this.towardRoad = false;
    this.pickGoal();
    this.active = true;
    this.duration = DURATION; this.successes = 0;
    this.jukeT = 1.5; this.callCd = 0; this.tickAcc = 0; this.heatAcc = 0; this.flashT = 0;
    this.ring.setColor(0x2fe0d0);
    this.dress.visible = true;
    this.spawnShowCar();
    this.game.hud.toast('CHASE ON SUNSET SHORE', 'Hold the cutback at the ring while the quarry runs toward the road');
    (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
    try { (this.game as any).music?.setMood?.('chase'); } catch { /* optional */ }
  }

  private safeSpawn(kind: string, pos: THREE.Vector3, yaw: number, color?: number): Vehicle | null {
    try { return this.game.spawnVehicle(kind, pos, yaw, color); } catch { return null; }
  }

  private pickGoal(cutback = false) {
    if (cutback && this.quarry) {
      // Cut back: nearest road point on the x=492 road, so it runs toward the road.
      let bz = ROAD_ZS[0], bd = Infinity;
      for (const z of ROAD_ZS) { const d = Math.abs(z - this.quarry.position.z); if (d < bd) { bd = d; bz = z; } }
      this.goal.set(ROAD_X, 0, bz);
    } else {
      const cp = this.cop?.position;
      let best: readonly [number, number] | null = null, bestD = -1;
      for (const g of GOALS) {
        if (!cp) { best = g; break; }
        const d = (g[0] - cp.x) ** 2 + (g[1] - cp.z) ** 2;
        if (d > bestD) { bestD = d; best = g; }
      }
      if (best) this.goal.set(best[0], 0, best[1]);
    }
    if (this.quarryDriver) this.quarryDriver.goal = this.goal;
  }

  private callCutback() {
    if (!this.active || this.callCd > 0 || !this.quarry) return;
    this.callCd = 3;
    this.flashT = 0.6;
    if (this.towardRoad) {
      this.successes++;
      this.flashT = 0.6;
      this.ring.setColor(0xff5a4e);
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'sunset east cutback' });
      try { this.game.wanted.addHeat(12); } catch { /* wanted not ready */ }
      this.game.hud.toast('CUTBACK!', `+${PAY.petty} dollars - ${this.successes}/${NEED} - the quarry runs back`);
      (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
      this.pickGoal(true);
      if (this.successes >= NEED) {
        this.game.bus.emit('cash', { amount: PAY.job, reason: 'sunset east chase banked' });
        try { this.game.wanted.addHeat(20); } catch { /* wanted not ready */ }
        this.game.hud.toast('CHASE BANKED', `Six cutbacks - +${PAY.job} dollars`);
        this.stop();
      }
    } else {
      this.duration = Math.max(0, this.duration - 10);
      this.game.hud.toast('CHASE-AWAY CALL', '-10 seconds - wait until the quarry runs toward the road');
      (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
    }
  }

  private end() {
    const good = this.successes > 0;
    this.stop();
    this.game.hud.toast(good ? 'CHASE OVER' : 'THE QUARRY GOT AWAY', good ? `${this.successes} cutbacks called` : 'The cop loses it on the east pavement');
  }

  stop() {
    this.active = false;
    this.clearCars();
    this.dress.visible = false;
    this.removeShowCar();
    this.setHud('');
  }

  private clearCars() {
    if (this.sirenLamp && this.quarry) this.quarry.mesh.remove(this.sirenLamp);
    this.sirenLamp = null;
    if (this.quarry && !this.quarry.destroyed && this.game.player.vehicle !== this.quarry) {
      try { this.game.removeVehicle(this.quarry); } catch { /* gone */ }
    }
    if (this.cop && !this.cop.destroyed && this.game.player.vehicle !== this.cop) {
      try { this.game.removeVehicle(this.cop); } catch { /* gone */ }
    }
    this.quarry = null; this.cop = null;
    this.quarryDriver = null; this.copDriver = null;
    try { this.ring?.setColor(0x2fe0d0); } catch { /* not built yet */ }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    if (this.disposed) return;
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const camD2 = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2;
    this.group.visible = camD2 < NEAR * NEAR;
    if (camD2 >= NEAR * NEAR) return; // far: no work at all
    if (this.callCd > 0) this.callCd -= d;
    if (this.flashT > 0) {
      this.flashT -= d;
      if (this.flashT <= 0) this.ring.setColor(0x2fe0d0);
    }
    const p = this.game.player.position;
    const inRing = (p.x - CX) ** 2 + (p.z - CZ) ** 2 < RING_R * RING_R;
    if (!this.active) {
      if (!this.game.dead && !this.game.player.vehicle && inRing) {
        (this.game as any).interact?.offer({
          id: 'sunset-east-chase-start', x: CX, y: 1, z: CZ, r: RING_R, priority: 4,
          label: `Start the chase - ${PAY.petty} dollars`,
          act: () => this.start(),
        });
      }
      this.setHud('');
      return;
    }
    this.duration -= d;
    // Quarry heading (east = toward the road) from position delta, no allocations.
    if (this.quarry) {
      const q = this.quarry.position;
      this.qvX = d > 0 ? (q.x - this.prevQ.x) / d : 0;
      this.prevQ.copy(q);
      this.towardRoad = this.qvX > 0.8;
      this.sirenMat.emissive.setHex(Math.floor(this.game.time * 4) % 2 ? 0xff2222 : 0x2266ff);
    }
    // Heat climbs while the chase runs (1 Hz).
    this.heatAcc += d;
    if (this.heatAcc >= 1) {
      this.heatAcc = 0;
      try { this.game.wanted.addHeat(2); } catch { /* wanted not ready */ }
    }
    this.tickAcc += d;
    if (this.tickAcc >= 0.1) {
      this.tickAcc = 0;
      if (this.quarry && this.cop) {
        const dx = this.quarry.position.x - this.cop.position.x, dz = this.quarry.position.z - this.cop.position.z;
        if (dx * dx + dz * dz < JUKE_DIST * JUKE_DIST) {
          this.jukeT -= 0.1;
          if (this.jukeT <= 0) {
            this.jukeT = JUKE_EVERY;
            this.pickGoal();
            this.game.hud.toast('QUARRY CUTS BACK!', 'The getaway car changes direction');
          }
        }
        if (this.copDriver) { this.copGoal.copy(this.quarry.position); this.copGoal.y = 0; this.copDriver.goal = this.copGoal; }
      }
    }
    if (this.duration <= 0) { this.end(); return; }
    this.blip.x = this.quarry?.position.x ?? CX;
    this.blip.z = this.quarry?.position.z ?? CZ;
    this.game.frameBlips.push(this.blip);
    if (!this.game.dead && !this.game.player.vehicle && inRing) {
      (this.game as any).interact?.offer({
        id: 'sunset-east-cutback', x: CX, y: 1, z: CZ, r: RING_R, priority: 4, hold: 1,
        label: this.towardRoad ? `Call cutback - hold - ${this.successes}/${NEED} - toward the road!` : `Call cutback - hold - ${this.successes}/${NEED} - chase-away costs 10s`,
        act: () => this.callCutback(),
      });
    }
    this.setHud(`CHASE ${Math.max(0, Math.ceil(this.duration))}s - cutbacks ${this.successes}/${NEED}${this.towardRoad ? ' - toward the road!' : ' - hold for the cutback'}`);
  }

  fixedUpdate(dt: number) {
    if (this.disposed || !this.active) return;
    const cam = this.game.gfx.camera.position;
    if ((cam.x - CX) ** 2 + (cam.z - CZ) ** 2 >= NEAR * NEAR) return;
    const d = Math.min(dt, 0.05);
    if (this.quarryDriver && this.quarry && !this.quarry.destroyed) this.quarryDriver.update(d, this.game.vehicles);
    if (this.copDriver && this.cop && !this.cop.destroyed) this.copDriver.update(d, this.game.vehicles);
  }

  debug() {
    return { active: this.active, visible: this.group.visible, duration: Math.max(0, Math.ceil(this.duration)), cutbacks: this.successes, towardRoad: this.towardRoad, quarry: !!this.quarry, cop: !!this.cop, busy: this.busy() };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.clearCars();
    this.removeShowCar();
    this.game.gfx.scene.remove(this.group);
    this.myGeos.forEach((g) => g.dispose());
    this.myGeos.length = 0;
    this.sirenGeo.dispose();
    this.sirenMat.dispose();
    this.ring?.remove();
    this.hud?.remove();
    delete (this.game as any).sunsetEastChase;
  }
}

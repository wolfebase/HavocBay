import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from '../systems/Bank';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = -152, CZ = -480;
const NEAR = 300;
const OPEN = 10, CLOSE = 20;
const NEED = 6;
const ROLL_LEN = 2.8, CYCLE = 4.2; // roll 2.8 s, then the queue stops 1.4 s
const STREET_X = -164;
const _c = new THREE.Color();

function addBox(parts: THREE.BufferGeometry[], hex: number, x: number, y: number, z: number, w: number, h: number, d: number) {
  const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
  g.translate(x, y, z);
  _c.set(hex);
  const n = g.attributes.position.count;
  const cols = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { cols[i * 3] = _c.r; cols[i * 3 + 1] = _c.g; cols[i * 3 + 2] = _c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(cols, 3));
  parts.push(g);
}

function buildTrucks(): THREE.BufferGeometry | null {
  const parts: THREE.BufferGeometry[] = [];
  const colours = [0xb03a26, 0x2a6f6a, 0xd8a02a];
  for (let t = 0; t < 3; t++) {
    const z = (t - 1) * 7;
    const col = colours[t];
    addBox(parts, col, 0, 1.55, z - 0.6, 2.2, 2.3, 4.2); // cargo box
    addBox(parts, 0x23262b, 0, 1.15, z + 1.9, 2.0, 1.5, 1.6); // cab
    addBox(parts, 0x9fc8d8, 0, 1.55, z + 2.72, 1.7, 0.7, 0.1); // windshield
    addBox(parts, 0x8a6a3a, 0, 2.55, z + 1.9, 2.0, 0.12, 1.6); // cab trim
    addBox(parts, col, 0, 2.8, z - 0.6, 2.3, 0.18, 4.3); // roof trim
    addBox(parts, 0x15171a, -0.95, 0.45, z + 1.9, 0.4, 0.9, 0.9); // wheels
    addBox(parts, 0x15171a, 0.95, 0.45, z + 1.9, 0.4, 0.9, 0.9);
    addBox(parts, 0x15171a, -0.95, 0.45, z - 1.6, 0.4, 0.9, 0.9);
    addBox(parts, 0x15171a, 0.95, 0.45, z - 1.6, 0.4, 0.9, 0.9);
    addBox(parts, 0xffd23f, 0, 0.7, z + 2.78, 1.8, 0.18, 0.06); // bumper light bar
  }
  addBox(parts, 0x777d84, 0, 0.65, -3.5, 0.16, 0.16, 1.4); // tow line between trucks
  addBox(parts, 0x777d84, 0, 0.65, 3.5, 0.16, 0.16, 1.4);
  const geo = mergeGeometries(parts, false);
  parts.forEach((g) => g.dispose());
  return geo;
}

export class DocksYardTowChain implements System {
  static anchor = { x: CX, z: CZ, r: 40 };
  private group = new THREE.Group(); // at rest: CHAIN sign + one ring only
  private live = new THREE.Group(); // trucks, lamp, ped, props (only while a chain runs)
  private ring: InstHandle;
  private lampMat = mats.unique({ color: 0x332211, emissive: 0x35e0ff, emissiveIntensity: 2.4 });
  private trucks!: THREE.Mesh;
  private lampHead: THREE.Mesh | null = null;
  private myGeos: THREE.BufferGeometry[] = [];
  private disposed = false;
  private active = false;
  private rolling = false;
  private links = 0;
  private timeLeft = 0;
  private elapsed = 0;
  private checkAcc = 0;
  private chainZ = CZ;
  private dir = 1;
  private nextAuto: number;
  private car: Vehicle | null = null;
  private ped: CharacterModel | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#35e0ff', size: 9 };

  constructor(private game: Game) {
    (game as any).docksYardTowChain = this;
    this.group.name = 'docks-yard-tow-chain';
    this.live.name = 'docks-yard-tow-chain-live';
    this.group.userData.noBatch = true;
    this.live.userData.noBatch = true;
    game.gfx.scene.add(this.group);
    game.gfx.scene.add(this.live);
    props.add(this.group, 'neon', { x: CX, y: 3.6, z: CZ - 6, rotY: Math.PI / 2, text: 'CHAIN', color: 0x35e0ff });
    this.ring = inst.add('ring', { x: CX, y: 0.05, z: CZ, scale: 3, color: 0x35e0ff, owner: this.group });
    this.buildLive();
    try {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      game.hud.region('bc').appendChild(this.hud);
    } catch { this.hud = null; }
    this.nextAuto = game.time + 120;
    this.live.visible = false;
  }

  private buildLive() {
    const geo = buildTrucks();
    if (geo) {
      this.myGeos.push(geo);
      this.trucks = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.7, metalness: 0.35 }));
      this.trucks.castShadow = false; this.trucks.receiveShadow = true;
      this.trucks.position.set(STREET_X, 0, CZ);
      this.live.add(this.trucks);
    } else {
      this.trucks = new THREE.Mesh(new THREE.BoxGeometry(2, 2, 6), mats.std({ color: 0xb03a26, roughness: 0.7 }));
      this.myGeos.push(this.trucks.geometry as THREE.BufferGeometry);
      this.trucks.position.set(STREET_X, 1, CZ);
      this.live.add(this.trucks);
    }
    // One chain lamp: pole (shared material) + head (one unique emissive material).
    const poleGeo = new THREE.CylinderGeometry(0.07, 0.09, 2.4, 8);
    this.myGeos.push(poleGeo);
    const pole = new THREE.Mesh(poleGeo, mats.std({ color: 0x3a3d42, roughness: 0.6, metalness: 0.6 }));
    pole.position.set(CX, 1.2, CZ);
    pole.castShadow = false;
    this.live.add(pole);
    const headGeo = new THREE.BoxGeometry(0.7, 0.45, 0.7);
    this.myGeos.push(headGeo);
    this.lampHead = new THREE.Mesh(headGeo, this.lampMat);
    this.lampHead.position.set(CX, 2.6, CZ);
    this.lampHead.castShadow = false;
    this.live.add(this.lampHead);
    // One driver ped, watching the street.
    this.ped = new CharacterModel(MODELS.man);
    this.ped.applyLook(randomLook('worker', false, () => 0.43));
    this.ped.object.position.set(CX + 2, 0, CZ + 2);
    this.ped.object.rotation.y = -Math.PI / 2;
    this.ped.whenReady.then(() => this.ped?.play('idle', 0)).catch(() => {});
    this.live.add(this.ped.object);
    // Dressing, only while a chain runs. All on the pavement (x > -155).
    props.add(this.live, 'lamp', { x: CX + 4, z: CZ });
    props.add(this.live, 'floodlight', { x: CX + 4, z: CZ + 8, rotY: Math.PI });
    props.add(this.live, 'cones', { x: CX + 2, z: CZ + 4, rotY: 0.3 });
  }

  busy(): boolean { return this.active; }

  start() {
    if (this.active || this.disposed) return;
    this.active = true;
    this.links = 0;
    this.elapsed = 0;
    this.checkAcc = 0;
    this.rolling = true;
    this.chainZ = CZ;
    this.dir = 1;
    this.timeLeft = 60 + Math.floor(Math.random() * 31);
    this.live.visible = true;
    this.trucks.visible = true;
    this.trucks.position.set(STREET_X, 0, CZ);
    try {
      const kind = 'van' in VEHICLE_SPECS ? 'van' : 'sedan';
      this.car = this.game.spawnVehicle(kind, new THREE.Vector3(CX + 3, 0.9, CZ + 13), Math.PI / 2, 0x2a6fd8);
      this.car.input.handbrake = true;
    } catch { this.car = null; }
    this.game.bus.emit('mission', { kind: 'start', id: 'docks-yard-tow-chain', text: 'Link only while the next truck is rolling' });
    this.game.hud.toast('TOW CHAIN', 'Link only while the next truck rolls');
  }

  stop() {
    if (!this.active) return;
    this.active = false;
    this.rolling = false;
    this.live.visible = false;
    if (this.trucks) this.trucks.visible = false;
    this.setHud('');
    if (this.car && !this.car.destroyed && this.game.player?.vehicle !== this.car) {
      try { this.game.removeVehicle(this.car); } catch { /* gone */ }
    }
    this.car = null;
    this.nextAuto = this.game.time + 360;
  }

  private link() {
    if (!this.active) return;
    if (this.rolling) {
      this.links++;
      this.lampMat.emissive.setHex(0x35e0ff);
      this.lampMat.emissiveIntensity = 2.6;
      (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/impactSoft_heavy_001.ogg', { volume: 0.5, position: this.game.player.position });
      if (this.links >= NEED) {
        this.game.bus.emit('cash', { amount: PAY.job, reason: 'tow chain' });
        this.game.bus.emit('mission', { kind: 'pass', id: 'docks-yard-tow-chain' });
        this.game.hud.toast('CHAIN BANKED', `+${PAY.job} dollars - 6 clean links`);
        this.stop();
      } else {
        this.game.hud.toast(`CLEAN LINK ${this.links}/${NEED}`, 'On the roll - next truck, keep rolling');
      }
    } else {
      this.timeLeft -= 10;
      this.lampMat.emissive.setHex(0xff4433);
      this.lampMat.emissiveIntensity = 0.8;
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5, position: this.game.player.position });
      this.game.hud.toast('STOPPED LINK', '10 seconds lost - wait for the roll');
      if (this.timeLeft <= 0) this.drop();
    }
  }

  private drop() {
    this.game.bus.emit('mission', { kind: 'fail', id: 'docks-yard-tow-chain' });
    try { this.game.wanted.addHeat(10); } catch { /* wanted offline */ }
    this.game.hud.toast('CHAIN BROKE', `+10 heat - ${this.links} of ${NEED} clean links`);
    this.stop();
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) return;
    const d = Math.min(dt, 0.05);
    if (!this.active && this.game.time >= this.nextAuto) {
      const h = this.game.gfx.timeOfDay;
      if (h >= OPEN && h < CLOSE) this.start();
      else this.nextAuto = this.game.time + 60;
    }
    const p = this.game.player?.position;
    if (!this.active) {
      if (p && !this.game.dead && !this.game.player.vehicle && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 144) {
        (this.game as any).interact?.offer({
          id: 'docks-tow-chain-join', x: CX, y: 1, z: CZ, r: 12, priority: 4,
          label: `Join the tow chain - ${PAY.job} dollars`,
          act: () => this.start(),
        });
      }
      return;
    }
    this.elapsed += d;
    this.timeLeft -= d;
    if (this.timeLeft <= 0) { this.drop(); return; }
    this.game.frameBlips.push(this.blip);
    if (p && !this.game.dead && !this.game.player.vehicle && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 144) {
      (this.game as any).interact?.offer({
        id: 'docks-tow-chain-link', x: CX, y: 1, z: CZ, r: 12, priority: 5,
        label: this.rolling ? `Link the next truck - ${this.links}/${NEED} (ROLLING)` : `Link the next truck - ${this.links}/${NEED} (stopped - wait)`,
        act: () => this.link(),
      });
    }
    // Roll check: 10 Hz only while live. The roll is the chain.
    this.checkAcc += d;
    if (this.checkAcc >= 0.1) {
      this.checkAcc = 0;
      const ph = this.elapsed % CYCLE;
      this.rolling = ph < ROLL_LEN;
      this.lampMat.emissive.setHex(this.rolling ? 0x35e0ff : 0xff4433);
      this.lampMat.emissiveIntensity = this.rolling ? 2.4 : 0.8;
      this.ring.setColor(this.rolling ? 0x35e0ff : 0xff4433);
    }
    if (this.rolling) {
      this.chainZ += this.dir * 5.5 * d;
      if (this.chainZ > CZ + 45) { this.chainZ = CZ + 45; this.dir = -1; }
      if (this.chainZ < CZ - 45) { this.chainZ = CZ - 45; this.dir = 1; }
      this.trucks.position.z = this.chainZ;
    }
    if (this.ped) this.ped.update(d);
    this.setHud(`TOW CHAIN ${this.links}/${NEED} - ${Math.max(0, Math.ceil(this.timeLeft))}s - ${this.rolling ? 'ROLLING - link!' : 'STOPPED - wait'}`);
  }

  debug() {
    return {
      active: this.active, visible: this.group.visible, busy: this.active,
      rolling: this.rolling, links: this.links, timeLeft: Math.max(0, Math.round(this.timeLeft)),
      hasCar: !!this.car, ped: !!this.ped,
    };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    if (this.car && !this.car.destroyed && this.game.player?.vehicle !== this.car) {
      try { this.game.removeVehicle(this.car); } catch { /* gone */ }
    }
    this.car = null;
    this.ring?.remove();
    this.hud?.remove();
    this.hud = null;
    this.game.gfx.scene.remove(this.group);
    this.game.gfx.scene.remove(this.live);
    this.lampMat.dispose();
    for (const g of this.myGeos) g.dispose();
    this.myGeos.length = 0;
    delete (this.game as any).docksYardTowChain;
  }
}

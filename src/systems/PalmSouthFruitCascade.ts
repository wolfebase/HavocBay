/**
 * S4104 - Palm South Fruit Cascade, greed rebuild. A coral fruit front on the
 * x = 410 pavement at (422, -380) with a turquoise FRUIT sign. One offer starts
 * a 150 s cascade for PAY.petty. While the fruit pours, each pick grows the pot
 * (15, 20, 25, 30, 35, 40); a pick on a dry rail costs 10 s. The fifth pick
 * calls the rival vendor for 10 s and adds 15 heat - a sixth pick before he
 * arrives banks PAY.job plus the pot. At rest only the sign, one ring and the
 * parked kerb car show.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = 422, CZ = -380;
const NEAR = 300;
const RUN_TIME = 150;
const POUR_ON = 5, POUR_CYCLE = 7.5;
const PICK_R = [15, 20, 25, 30, 35, 40];
const NEED = 6;
const RIVAL_TIME = 10, RIVAL_HEAT = 15;
const FRUIT = [0xe23d3d, 0xf2a03d, 0xf2d23d, 0x7ac74f, 0xd84a8a, 0xff7a3d, 0xc94f2e, 0x8fd14f];

const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _p = new THREE.Vector3();
const _s = new THREE.Vector3(1, 1, 1);
const _c = new THREE.Color();

function flat(g: THREE.BufferGeometry): THREE.BufferGeometry {
  const n = g.index ? g.toNonIndexed() : g;
  n.deleteAttribute('uv');
  return n;
}
function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count;
  const c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
function part(p: THREE.BufferGeometry[], g: THREE.BufferGeometry, hex: number, x: number, y: number, z: number, ry = 0, rz = 0) {
  if (ry) g.rotateY(ry);
  if (rz) g.rotateZ(rz);
  g.translate(x, y, z);
  p.push(tint(flat(g), hex));
}

export class PalmSouthFruitCascade implements System {
  static anchor = { x: CX, z: CZ, r: 40 };

  private group = new THREE.Group();
  private liveGroup = new THREE.Group();
  private ring: InstHandle;
  private fruit: InstBatch;
  private blip: Blip = { x: CX, z: CZ, color: '#ff6a5e', size: 10 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private standGeo: THREE.BufferGeometry | null = null;
  private lampMat: THREE.MeshStandardMaterial;
  private car: Vehicle | null = null;
  private rival: CharacterModel | null = null;
  private rivalX = 417;

  private live = false;
  private left = 0;
  private picks = 0;
  private pot = 0;
  private pourT = 0;
  private rivalT = -1;

  constructor(private game: Game) {
    (game as any).palmSouthFruitCascade = this;
    this.group.name = 'palm-south-fruit-cascade';
    this.liveGroup.name = 'palm-south-fruit-cascade-live';
    this.liveGroup.visible = false;
    game.gfx.scene.add(this.group, this.liveGroup);
    this.lampMat = mats.unique({ color: 0x2a2a2e, emissive: 0x2fd8ff, emissiveIntensity: 0.6, roughness: 0.4 });
    this.build();
    this.ring = inst.add('ring', { x: CX, y: 0.05, z: CZ, scale: 1.4, color: 0x2fd8ff, owner: this.group });
    this.fruit = inst.batch('sphere', 24, { owner: this.liveGroup, base: new THREE.Matrix4().makeScale(0.16, 0.16, 0.16) });
    this.fruit.visible = false;
    for (let i = 0; i < 24; i++) this.fruit.setColorAt(i, _c.setHex(FRUIT[i % FRUIT.length]));
    const kind = 'sedan' in VEHICLE_SPECS ? 'sedan' : 'van';
    this.car = game.spawnVehicle(kind, new THREE.Vector3(416.5, 0.9, CZ), Math.PI / 2, 0xe85d4a);
    this.car.input.handbrake = true;
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed) this.end(false); });
  }

  private build() {
    props.add(this.group, 'neon', { x: CX, y: 3.4, z: CZ + 0.8, rotY: -Math.PI / 2, text: 'FRUIT', color: 0x2fd8ff });
    props.add(this.liveGroup, 'lamp', { x: 424, z: -387, color: 0x2fd8ff });
    props.add(this.liveGroup, 'floodlight', { x: 425, z: -373.5, rotY: -Math.PI / 2, color: 0xff6a5e });
    props.add(this.liveGroup, 'stall', { x: 424.5, z: -374, rotY: -Math.PI / 2, text: 'FRESH FRUIT', color: 0xff6a5e });
    props.add(this.liveGroup, 'desk', { x: 424.5, z: -386, rotY: -Math.PI / 2, text: 'PICK' });
    props.add(this.liveGroup, 'cones', { x: 420.5, z: -387.5, rotY: -Math.PI / 2, color: 0xff6a5e });
    // One merged shape: coral fruit front, turquoise trim, chute and pick rail.
    const parts: THREE.BufferGeometry[] = [];
    part(parts, new THREE.BoxGeometry(0.18, 2.1, 8.4), 0xff6a5e, -1.15, 1.05, 0);
    part(parts, new THREE.BoxGeometry(0.12, 0.28, 8.4), 0x2fd8ff, -1.28, 2.2, 0);
    part(parts, new THREE.BoxGeometry(0.12, 0.18, 8.4), 0x2fd8ff, -1.28, 0.32, 0);
    part(parts, new THREE.BoxGeometry(2.7, 0.14, 8.4), 0x8a5a3a, 0.2, 0.95, 0);
    for (const sz of [-4.05, 4.05]) part(parts, new THREE.BoxGeometry(2.7, 1.0, 0.14), 0xa06a42, 0.2, 0.5, sz);
    for (const sz of [-4.05, 4.05]) part(parts, new THREE.BoxGeometry(0.14, 1.0, 0.14), 0x6b4630, -1.1, 0.5, sz);
    part(parts, new THREE.BoxGeometry(3.1, 0.12, 9.0), 0xff6a5e, 0.2, 2.55, 0);
    for (const sx of [-1.1, 1.4]) for (const sz of [-4.2, 4.2]) part(parts, new THREE.BoxGeometry(0.1, 1.5, 0.1), 0x6b4630, sx, 1.8, sz);
    part(parts, new THREE.BoxGeometry(0.9, 0.08, 1.4), 0x2fd8ff, 0.9, 2.2, 0, 0, 0.7);
    part(parts, new THREE.BoxGeometry(0.16, 0.16, 8.4), 0xc9ced6, -0.9, 0.88, 0);
    for (let i = 0; i < 8; i++) part(parts, new THREE.BoxGeometry(0.5, 0.45, 0.5), FRUIT[i], -0.7, 1.25, -3.4 + i * 0.97);
    for (let i = 0; i < 5; i++) part(parts, new THREE.BoxGeometry(0.7, 0.6, 0.7), 0xb07a44, 1.35, 0.3 + (i % 2) * 0.62, -2.8 + i * 1.4);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      this.standGeo = geo;
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.8 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.position.set(CX, 0, CZ);
      this.liveGroup.add(mesh);
    }
    const lamp = new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.24, 0.24), this.lampMat);
    lamp.position.set(CX - 1.35, 1.7, CZ);
    this.liveGroup.add(lamp);
    const m = new CharacterModel(MODELS.man);
    m.applyLook(randomLook('gang', true, () => 0.41));
    m.object.position.set(417, 0, CZ);
    m.object.rotation.y = Math.PI / 2;
    m.object.visible = false;
    m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
    this.liveGroup.add(m.object);
    this.rival = m;
  }

  start() { if (!this.disposed && !this.live) this.begin(); }
  stop() { this.end(false); }
  busy(): boolean { return this.live; }

  private begin() {
    if (!charge(this.game, PAY.petty, 'fruit cascade')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars to start the cascade`);
      return;
    }
    this.live = true;
    this.left = RUN_TIME;
    this.picks = 0; this.pot = 0; this.pourT = 0; this.rivalT = -1;
    this.rivalX = 417;
    if (this.rival) { this.rival.object.visible = false; this.rival.object.position.set(417, 0, CZ); }
    this.liveGroup.visible = true;
    this.game.hud.toast('FRUIT CASCADE!', `Pick while it pours - fifth pick calls the rival`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
  }

  private end(banked: boolean) {
    if (!this.live) return;
    this.live = false; this.rivalT = -1;
    if (this.rival) this.rival.object.visible = false;
    this.fruit.visible = false;
    this.liveGroup.visible = false;
    this.lampMat.emissiveIntensity = 0.6;
    if (!banked) this.setHud('');
  }

  private pouring(): boolean { return (this.pourT % POUR_CYCLE) < POUR_ON; }

  private pick() {
    if (!this.live || this.game.dead) return;
    if (!this.pouring()) {
      this.left = Math.max(0, this.left - 10);
      this.game.hud.toast('DRY PICK!', 'The rail is dry - 10 s off the cascade');
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
      if (this.left <= 0) this.end(false);
      return;
    }
    this.picks++;
    this.pot += PICK_R[this.picks - 1];
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/drop_002.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
    if (this.picks >= NEED) {
      const total = PAY.job + this.pot;
      this.game.bus.emit('cash', { amount: total, reason: 'fruit cascade banked' });
      this.game.hud.toast('CASCADE BANKED!', `+${total} dollars - six picks, rival beaten`);
      this.end(true);
      return;
    }
    if (this.picks === 5) {
      this.rivalT = RIVAL_TIME;
      this.game.wanted.addHeat(RIVAL_HEAT);
      if (this.rival) { this.rival.object.visible = true; this.rival.object.position.set(this.rivalX, 0, CZ); }
      this.game.hud.toast('RIVAL COMING!', `10 s - make the sixth pick! +${RIVAL_HEAT} heat`);
    } else {
      this.game.hud.toast('FRUIT PICKED!', `+${PICK_R[this.picks - 1]} dollars to the pot - ${this.picks}/6`);
    }
  }

  private syncFruit() {
    for (let i = 0; i < 24; i++) {
      const t = (this.pourT * 0.55 + i / 24) % 1;
      let x: number, y: number, z: number;
      if (t < 0.4) { const u = t / 0.4; x = 423.1 - u * 1.6; y = 2.15 - u * u * 1.25; z = CZ - 3.6 + u * 0.4; }
      else { const u = (t - 0.4) / 0.6; x = 421.5; y = 0.92; z = CZ - 3.2 + u * 6.4; }
      _m.compose(_p.set(x, y, z), _q.identity(), _s);
      this.fruit.setMatrixAt(i, _m);
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    if (this.disposed) return;
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const near = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 <= NEAR * NEAR;
    this.group.visible = near;
    if (!this.live) {
      this.liveGroup.visible = false;
      this.lampMat.emissiveIntensity = 0.6 + Math.sin(this.game.time * 2.2) * 0.25;
      if (!near) return;
      const p = this.game.player.position;
      if ((p.x - CX) ** 2 + (p.z - CZ) ** 2 < 36 && !this.game.player.vehicle && !this.game.dead) {
        (this.game as any).interact?.offer({
          id: 'palm-south-fruit-start', x: CX, y: 1, z: CZ, r: 4, priority: 4,
          label: `Start the fruit cascade - ${PAY.petty} dollars`, act: () => this.start(),
        });
        this.setHud('FRUIT CASCADE - start for 40 dollars, pick while it pours');
      } else this.setHud('');
      return;
    }
    this.liveGroup.visible = near;
    if (!near) return;
    this.left -= d;
    this.pourT += d;
    this.lampMat.emissiveIntensity = 1.4 + Math.sin(this.game.time * 6) * 0.9;
    if (this.rivalT >= 0) {
      this.rivalT -= d;
      this.rivalX = Math.min(421.2, this.rivalX + 0.45 * d);
      if (this.rival) {
        this.rival.object.position.set(this.rivalX, 0, CZ);
        this.rival.locomote(0.45); this.rival.update(d);
      }
      if (this.rivalT <= 0) {
        this.game.hud.toast('RIVAL TOOK THE STALL!', `Pot of ${this.pot} dollars lost`);
        this.end(false);
        return;
      }
    }
    if (this.left <= 0) {
      this.game.hud.toast('TIME UP!', `Pot of ${this.pot} dollars lost`);
      this.end(false);
      return;
    }
    this.fruit.visible = this.pouring();
    if (this.pouring()) this.syncFruit();
    this.game.frameBlips.push(this.blip);
    const p = this.game.player.position;
    if ((p.x - CX) ** 2 + (p.z - CZ) ** 2 < 20.25 && !this.game.player.vehicle && !this.game.dead) {
      (this.game as any).interact?.offer({
        id: 'palm-south-fruit-pick', x: CX, y: 1, z: CZ, r: 4.5, priority: 6,
        label: this.pouring() ? `Pick fruit - pot ${this.pot} dollars (${this.picks}/6)` : 'Dry rail - pick costs 10 s',
        act: () => this.pick(),
      });
    }
    this.setHud(this.rivalT >= 0
      ? `RIVAL ${Math.ceil(this.rivalT)}s - pick now! pot ${this.pot} dollars`
      : `FRUIT ${this.picks}/6 - pot ${this.pot} dollars - ${Math.ceil(this.left)} s`);
  }

  debug() {
    return {
      active: this.live, visible: this.group.visible,
      picks: this.picks, pot: this.pot, pouring: this.live && this.pouring(),
      rival: this.rivalT >= 0, left: Math.max(0, Math.round(this.left)),
    };
  }

  dispose() {
    this.disposed = true;
    this.live = false;
    this.hud?.remove();
    this.ring.remove();
    this.fruit.dispose();
    this.standGeo?.dispose();
    this.lampMat.dispose();
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) this.game.removeVehicle(this.car);
    this.car = null;
    this.game.gfx.scene.remove(this.group, this.liveGroup);
    delete (this.game as any).palmSouthFruitCascade;
  }
}

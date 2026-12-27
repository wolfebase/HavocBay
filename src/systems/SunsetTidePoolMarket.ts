import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import { VEHICLE_SPECS } from '../entities/Vehicle';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { PAY } from './Bank';

const CX = 500, CZ = 580, GY = -0.5;
const NEAR = 300;
const NEED = 6;
const MARKET_S = 150;
const BUBBLE = 6, CALM = 6; // one tide cycle: 12 s, sellable only while the pool bubbles
const CYCLE = BUBBLE + CALM;
const BUBBLES = 12;
const STALL_X = 505, STALL_Z = 577;
const POOL_X = 508.5, POOL_Z = 584;

export class SunsetTidePoolMarket implements System {
  static anchor = { x: CX, z: CZ, r: 40 };
  private group = new THREE.Group();
  private rest = new THREE.Group(); // everything but the sign and the ring: only while the market runs
  private disposed = false;
  private live = false;
  private deals = 0;
  private left = 0;
  private phase = 0; // seconds into the current tide cycle
  private level = 0; // 0 flat .. 1 peak bubble
  private ring!: InstHandle;
  private bubbles: InstHandle[] = [];
  private bubbleOff: { x: number; z: number; r: number; sp: number }[] = [];
  private bubbleMat = mats.unique({ color: 0x1fb8d8, roughness: 0.3, emissive: 0x35d8ff, emissiveIntensity: 0.6 });
  private waterGeo: THREE.BufferGeometry | null = null;
  private lampGeo: THREE.BufferGeometry | null = null;
  private water: THREE.Mesh | null = null;
  private frontGeo: THREE.BufferGeometry | null = null;
  private trimGeo: THREE.BufferGeometry | null = null;
  private vendor: CharacterModel | null = null;
  private car: Vehicle | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip = { x: CX, z: CZ, color: '#35d8ff', size: 8 };

  constructor(private game: Game) {
    (game as any).sunsetTidePoolMarket = this;
    this.group.name = 'sunset-tide-pool-market';
    this.group.userData.noBatch = true;
    this.rest.name = 'sunset-tide-pool-market-rest';
    game.gfx.scene.add(this.group);
    this.group.add(this.rest);
    this.build();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#aef2ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
  }

  private build() {
    // At rest: only the turquoise POOL sign and one ring (3 m).
    props.add(this.group, 'neon', { x: CX, y: GY + 3.4, z: CZ - 2, rotY: Math.PI, text: 'POOL', color: 0x35d8ff });
    this.ring = inst.add('ring', { x: CX, y: GY + 0.06, z: CZ, scale: 3, color: 0x35d8ff, owner: this.group });
    this.rest.visible = false;
    // One merged coral mesh: market front, pool rim, stall rail, platform.
    const parts: THREE.BufferGeometry[] = [];
    const box = (w: number, h: number, d: number, x: number, y: number, z: number) => {
      const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
      g.translate(x, y, z);
      parts.push(g);
    };
    box(15, 0.3, 4.5, 508.5, GY + 0.15, 589.5); // platform
    box(15, 2.8, 0.6, 508.5, GY + 1.7, 591.2); // back wall
    box(15.6, 0.7, 1.0, 508.5, GY + 3.5, 590.6); // roof beam
    box(0.7, 2.8, 0.7, 502, GY + 1.7, 589.2); // pillars
    box(0.7, 2.8, 0.7, 515, GY + 1.7, 589.2);
    box(6, 0.9, 0.18, STALL_X, GY + 0.45, STALL_Z - 2.2); // stall rail
    box(0.18, 0.9, 0.18, STALL_X - 3, GY + 0.45, STALL_Z - 2.2);
    box(0.18, 0.9, 0.18, STALL_X + 3, GY + 0.45, STALL_Z - 2.2);
    const rim = new THREE.TorusGeometry(2.6, 0.18, 8, 28).toNonIndexed();
    rim.rotateX(Math.PI / 2);
    rim.translate(POOL_X, GY + 0.18, POOL_Z);
    parts.push(rim);
    this.frontGeo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (this.frontGeo) {
      const front = new THREE.Mesh(this.frontGeo, mats.std({ color: 0xff7a6b, roughness: 0.85 }));
      front.castShadow = false;
      front.matrixAutoUpdate = false;
      front.updateMatrix();
      this.rest.add(front);
    }
    // Turquoise trim: one merged mesh (roof edge, rail caps).
    const trim: THREE.BufferGeometry[] = [];
    const tbox = (w: number, h: number, d: number, x: number, y: number, z: number) => {
      const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
      g.translate(x, y, z);
      trim.push(g);
    };
    tbox(15.8, 0.22, 1.2, 508.5, GY + 3.95, 590.6);
    tbox(6.2, 0.16, 0.3, STALL_X, GY + 0.95, STALL_Z - 2.2);
    this.trimGeo = mergeGeometries(trim, false);
    trim.forEach((g) => g.dispose());
    if (this.trimGeo) {
      const t = new THREE.Mesh(this.trimGeo, mats.std({ color: 0x35d8ff, roughness: 0.4, emissive: 0x35d8ff, emissiveIntensity: 0.25 }));
      t.castShadow = false;
      t.matrixAutoUpdate = false;
      t.updateMatrix();
      this.rest.add(t);
    }
    // Tide pool: one disc on the bubble material, lamp head shares it (pulses with the pool).
    this.waterGeo = new THREE.CircleGeometry(2.4, 28);
    this.water = new THREE.Mesh(this.waterGeo, this.bubbleMat);
    this.water.rotation.x = -Math.PI / 2;
    this.water.position.set(POOL_X, GY + 0.07, POOL_Z);
    this.water.castShadow = false;
    this.rest.add(this.water);
    this.lampGeo = new THREE.SphereGeometry(0.22, 10, 8);
    const lampHead = new THREE.Mesh(this.lampGeo, this.bubbleMat);
    lampHead.position.set(502.5, GY + 3.7, 573);
    lampHead.castShadow = false;
    this.rest.add(lampHead);
    // Bubbles: 12 shared orbs rising over the pool, only while it bubbles.
    for (let i = 0; i < BUBBLES; i++) {
      const a = (i / BUBBLES) * Math.PI * 2;
      this.bubbleOff.push({ x: Math.cos(a) * (0.5 + (i % 3) * 0.55), z: Math.sin(a) * (0.5 + (i % 3) * 0.55), r: 0.09 + (i % 4) * 0.03, sp: 0.55 + (i % 5) * 0.12 });
      const h = inst.add('orb', { x: POOL_X, y: GY + 0.2, z: POOL_Z, scale: 0.1, color: 0x9ff2ff, owner: this.rest, visible: false });
      this.bubbles.push(h);
    }
    // Six PropKit props: neon POOL above, plus stall, lamp, floodlight, cones, barrier.
    props.add(this.rest, 'stall', { x: STALL_X, z: STALL_Z, rotY: Math.PI, text: 'BUBBLE\nDEALS', color: 0xff7a6b });
    props.add(this.rest, 'lamp', { x: 502.5, z: 573, rotY: 0.4 });
    props.add(this.rest, 'floodlight', { x: 514, z: 573, rotY: -0.3 });
    props.add(this.rest, 'cones', { x: 508, z: 570, rotY: 0 });
    props.add(this.rest, 'barrier', { x: 511, z: 570, rotY: Math.PI / 2 });
    const v = new CharacterModel(MODELS.woman);
    v.applyLook(randomLook('beach', true, () => 0.31));
    v.object.position.set(STALL_X - 1.5, GY, STALL_Z + 1.5);
    v.object.rotation.y = Math.PI;
    v.whenReady.then(() => v.play('idle', 0)).catch(() => {});
    this.rest.add(v.object);
    this.vendor = v;
  }

  private spawnCar() {
    if (this.car && !this.car.destroyed) return;
    const kind = 'sedan' in VEHICLE_SPECS ? 'sedan' : Object.keys(VEHICLE_SPECS)[0];
    this.car = this.game.spawnVehicle(kind, new THREE.Vector3(503.5, 0.9, 566), Math.PI / 2, 0x35d8ff);
    this.car.input.handbrake = true;
  }

  private dropCar() {
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) this.game.removeVehicle(this.car);
    else if (this.car?.destroyed) this.car = null;
  }

  start() {
    if (this.live || this.disposed) return;
    this.live = true;
    this.deals = 0;
    this.left = MARKET_S;
    this.rest.visible = true;
    this.spawnCar();
    this.game.bus.emit('mission', { kind: 'start', id: 'sunset-tide-pool-market', text: 'Sell 6 bubble deals before the market closes' });
    this.game.hud.toast('TIDE MARKET OPEN', `${MARKET_S} seconds - sell only while the pool bubbles`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5 });
  }

  stop() {
    if (!this.live) return;
    this.end(false, true);
  }

  private end(win: boolean, quiet = false) {
    this.live = false;
    this.rest.visible = false;
    this.dropCar();
    this.setHud('');
    if (win) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'bubble market banked' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'sunset-tide-pool-market' });
      this.game.hud.toast('MARKET BANKED', `+${PAY.job} dollars - six bubble deals`);
    } else if (!quiet) {
      this.game.bus.emit('mission', { kind: 'fail', id: 'sunset-tide-pool-market' });
      this.game.hud.toast('MARKET OVER', `${this.deals} of ${NEED} bubble deals sold`);
    }
  }

  private sell() {
    if (!this.live) return;
    if (this.phase < BUBBLE) { // bubbling: the deal bites
      this.deals++;
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'bubble deal' });
      this.game.hud.toast('SOLD ON THE BUBBLE', `+${PAY.petty} dollars, ${this.deals}/${NEED}`);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/drop_002.ogg', { volume: 0.5 });
      if (this.deals >= NEED) this.end(true);
    } else { // flat pool: the deal flakes
      this.left -= 10;
      this.game.hud.toast('DEAL FLAKED', 'Sold on a flat pool - 10 seconds gone');
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5 });
      if (this.left <= 0) this.end(false);
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  busy(): boolean { return this.live; }

  update(dt: number) {
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    if (dx * dx + dz * dz >= NEAR * NEAR) { this.group.visible = false; return; }
    this.group.visible = true;
    // The bubble cycle runs all the time so the pool is bubbling when the market opens.
    this.phase = (this.phase + d) % CYCLE;
    const bubbling = this.phase < BUBBLE;
    // Peak mid-bubble, flat when calm.
    this.level = bubbling ? (this.phase < BUBBLE / 2 ? this.phase / (BUBBLE / 2) : 1 - (this.phase - BUBBLE / 2) / (BUBBLE / 2)) : 0;
    if (this.water) {
      this.water.position.y = GY + 0.05 + this.level * 0.12;
      const s = 0.7 + this.level * 0.45;
      this.water.scale.set(s, s, 1);
    }
    this.bubbleMat.emissiveIntensity = 0.25 + this.level * 1.9;
    // Bubbles rise and pop over the pool, only while it bubbles.
    for (let i = 0; i < this.bubbles.length; i++) {
      const b = this.bubbles[i], o = this.bubbleOff[i];
      if (!bubbling || !this.live) { b.setVisible(false); continue; }
      const f = (this.phase * o.sp + i * 0.37) % 1; // 0..1 rise
      b.setVisible(true).set(POOL_X + o.x, GY + 0.15 + f * 1.1, POOL_Z + o.z, o.r * (0.6 + f * 1.1));
    }
    if (this.live) this.game.frameBlips.push(this.blip);
    if (this.live) {
      this.left -= d;
      if (this.left <= 0) { this.end(false); return; }
    }
    if (this.live && dx * dx + dz * dz < 120 * 120) this.vendor?.update(d);
    const pl = this.game.player.position;
    const inReach = (pl.x - STALL_X) ** 2 + (pl.z - STALL_Z) ** 2 < 100 * 100;
    if (!inReach || this.game.player.vehicle || this.game.dead) { if (!this.live) this.setHud(''); return; }
    if (!this.live) {
      this.setHud('');
      (this.game as any).interact?.offer({
        id: 'tide-market-open', x: STALL_X, y: GY + 1, z: STALL_Z, r: 5, priority: 4,
        label: `Open the tide market - 6 bubble deals, +${PAY.job} dollars`,
        act: () => this.start(),
      });
      return;
    }
    const sellBubbling = this.phase < BUBBLE;
    (this.game as any).interact?.offer({
      id: 'tide-market-sell', x: POOL_X, y: GY + 1, z: POOL_Z, r: 4.5, priority: 6,
      label: sellBubbling ? `Sell on the bubble - +${PAY.petty} dollars` : 'Wait - the pool is flat',
      act: () => this.sell(),
    });
    this.setHud(sellBubbling
      ? `BUBBLING - SELL NOW ${this.deals}/${NEED} - ${Math.ceil(this.left)}s`
      : `FLAT POOL - WAIT ${this.deals}/${NEED} - ${Math.ceil(this.left)}s`);
  }

  debug() {
    return { active: this.live, visible: this.group.visible, deals: this.deals, left: Math.round(this.left), bubbling: this.phase < BUBBLE, level: Math.round(this.level * 100) / 100 };
  }

  dispose() {
    this.disposed = true;
    this.live = false;
    this.setHud('');
    this.hud?.remove();
    this.ring?.remove();
    this.dropCar();
    this.waterGeo?.dispose();
    this.lampGeo?.dispose();
    this.frontGeo?.dispose();
    this.trimGeo?.dispose();
    for (const b of this.bubbles) b.remove();
    this.bubbleMat.dispose();
    this.game.gfx.scene.remove(this.group);
    delete (this.game as any).sunsetTidePoolMarket;
  }
}

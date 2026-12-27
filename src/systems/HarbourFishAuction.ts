import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';

const CX = -517, CZ = 100;          // Rust Docks front (east strip x -529..-505, ground y 0)
const FRONT_X = -513;               // action point, east face of the stalls
const NEAR = 300;
const DURATION = 120;
const BASE_PRICE = 30;
const _m4 = new THREE.Matrix4();
const _cIce = new THREE.Color(0xbfeef5), _cWood = new THREE.Color(0x8a6a40);

function box(w: number, h: number, d: number, x: number, y: number, z: number, ry = 0): THREE.BufferGeometry {
  const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
  if (ry) g.rotateY(ry);
  g.translate(x, y, z);
  return g;
}

export class HarbourFishAuction implements System {
  static anchor = { x: CX, z: CZ, r: 50 };
  private group = new THREE.Group();
  private runGroup = new THREE.Group();
  private ring!: InstHandle;
  private crates!: InstBatch;
  private glow = mats.unique({ color: 0x201608, emissive: 0xffb020, emissiveIntensity: 1 });
  private beam = new THREE.Group();
  private beamMesh!: THREE.Mesh;
  private myGeos: THREE.BufferGeometry[] = [];
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: FRONT_X, z: CZ, color: '#35e0ff', size: 9 };
  private active = false;
  private disposed = false;
  private timeLeft = 0;
  private price = BASE_PRICE;
  private stays = 0;               // consecutive stay-ins on the current lot
  private lots = 0;
  private peds: CharacterModel[] = [];
  private car: import('../entities/Vehicle').Vehicle | null = null;

  constructor(private game: Game) {
    (game as any).harbourFishAuction = this;
    this.group.name = 'harbour-fish-auction';
    game.gfx.scene.add(this.group);
    this.runGroup.visible = false;
    this.group.add(this.runGroup);
    this.buildStrip();
    props.add(this.runGroup, 'neon', { x: FRONT_X + 1, y: 4.4, z: CZ, rotY: -Math.PI / 2, text: 'FISH', color: 0x35e0ff });
    for (let i = 0; i < 3; i++) props.add(this.runGroup, 'stall', { x: CX - 1, z: CZ - 6 + i * 6, rotY: -Math.PI / 2, text: i === 1 ? 'FRESH CATCH' : 'FISH', color: 0x35e0ff });
    props.add(this.runGroup, 'lamp', { x: CX - 10, z: CZ - 8 });
    props.add(this.runGroup, 'floodlight', { x: CX - 10, z: CZ + 8, rotY: Math.PI / 2 });
    // At rest: only an AUCTION sign + one ring at (-517, 100); stalls, crates,
    // bidders and the van appear only while an auction run is live.
    props.add(this.group, 'neon', { x: CX, y: 4.4, z: CZ + 2, text: 'AUCTION', color: 0x35e0ff });
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 2.5, color: 0x35e0ff, owner: this.group });
    this.buildCrates();
    this.spawnBidders();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.stop(false); });
  }

  private merged(parts: THREE.BufferGeometry[], mat: THREE.Material, parent: THREE.Object3D) {
    const geo = mergeGeometries(parts, false);
    parts.forEach((p) => p.dispose());
    if (!geo) return;
    this.myGeos.push(geo);
    const mesh = new THREE.Mesh(geo, mat);
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    parent.add(mesh);
  }

  private buildStrip() {
    const rust = mats.std({ color: 0x7a3b22, roughness: 0.85, metalness: 0.25 });
    const teal = mats.std({ color: 0x1f7f86, roughness: 0.6, metalness: 0.2 });
    const brass = mats.std({ color: 0xc9a227, roughness: 0.35, metalness: 0.85 });
    const r: THREE.BufferGeometry[] = [box(24, 0.18, 16, -517, 0.09, CZ)];
    for (let i = 0; i < 5; i++) { r.push(box(0.35, 1.6, 0.35, -527, -0.7, CZ - 6 + i * 3)); r.push(box(0.35, 1.6, 0.35, -507, -0.7, CZ - 6 + i * 3)); }
    for (let i = 0; i < 3; i++) r.push(box(1.6, 0.9, 0.6, CX - 1, 0.45, CZ - 6 + i * 6)); // stall counters
    const t: THREE.BufferGeometry[] = [box(24, 0.1, 0.5, -517, 0.2, CZ - 8), box(24, 0.1, 0.5, -517, 0.2, CZ + 8)];
    // ice blocks in front of each stall
    for (let i = 0; i < 3; i++) { t.push(box(1.2, 0.5, 0.8, FRONT_X - 1, 0.3, CZ - 6 + i * 6)); t.push(box(0.8, 0.4, 0.6, FRONT_X - 1.6, 0.25, CZ - 5 + i * 6)); }
    // price board: teal back, rust frame, hanging from two posts
    t.push(box(0.25, 3.2, 0.25, -512, 1.6, CZ - 1.6)); t.push(box(0.25, 3.2, 0.25, -512, 1.6, CZ + 1.6));
    t.push(box(0.18, 2.4, 4.4, -511.7, 2.9, CZ));
    const b: THREE.BufferGeometry[] = [];
    for (let i = 0; i < 3; i++) { // brass scales on each stall
      b.push(box(0.18, 1.5, 0.18, FRONT_X - 2, 0.75, CZ - 6 + i * 6));
      b.push(box(0.8, 0.08, 0.8, FRONT_X - 2, 1.55, CZ - 6 + i * 6));
      b.push(box(0.5, 0.06, 0.5, FRONT_X - 2, 1.62, CZ - 6 + i * 6));
    }
    // hanging catch board
    b.push(box(0.15, 1.4, 2.6, -515, 2.6, CZ + 5.5)); b.push(box(0.1, 1.3, 0.1, -515, 2.6, CZ + 4.4)); b.push(box(0.1, 1.3, 0.1, -515, 2.6, CZ + 6.6));
    this.merged(r, rust, this.runGroup);
    this.merged(t, teal, this.runGroup);
    this.merged(b, brass, this.runGroup);
    // price-board lamp + scale beam share one unique emissive material
    const lamp = new THREE.Mesh(new THREE.BoxGeometry(0.4, 0.25, 0.4), this.glow);
    this.myGeos.push(lamp.geometry); lamp.position.set(-511.2, 3.3, CZ); lamp.matrixAutoUpdate = false; lamp.updateMatrix();
    this.runGroup.add(lamp);
    this.beam.position.set(-511.7, 2.9, CZ);
    this.beamMesh = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.12, 4.2), this.glow);
    this.myGeos.push(this.beamMesh.geometry);
    this.beamMesh.position.z = 0; this.beam.add(this.beamMesh);
    this.beam.rotation.x = 0.25;
    this.runGroup.add(this.beam);
  }

  private buildCrates() {
    this.crates = inst.batch('box', 6, { owner: this.runGroup, base: _m4.clone().makeScale(1.1, 1.1, 1.1) });
    const spots: ReadonlyArray<readonly [number, number]> = [[-514, CZ - 3], [-514, CZ + 3], [-510, CZ - 2], [-510, CZ + 2], [-515, CZ], [-509, CZ]];
    spots.forEach(([x, z], i) => {
      _m4.makeTranslation(x, 0.6, z);
      this.crates.setMatrixAt(i, _m4);
      this.crates.setColorAt(i, i === 5 ? _cIce : _cWood);
    });
    this.crates.visible = false;
  }

  private spawnBidders() {
    for (let i = 0; i < 4; i++) {
      try {
        const m = new CharacterModel(MODELS[i % 2 ? 'woman' : 'man']);
        m.applyLook(randomLook('worker', i % 2 === 1, () => 0.15 + i * 0.12));
        m.object.position.set(FRONT_X + 1.5, 0, CZ - 4.5 + i * 3);
        m.object.rotation.y = Math.PI / 2;
        m.object.visible = false;
        m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
        this.runGroup.add(m.object);
        this.peds.push(m);
      } catch { /* stall and crates still stand */ }
    }
  }

  private spawnCar() {
    if (this.car) return;
    try {
      const v = this.game.spawnVehicle('van', new THREE.Vector3(-504, 0.9, 88), Math.PI / 2, 0x2a6fd8);
      v.input.handbrake = true;
      this.car = v;
    } catch { /* no parked car, stalls still read */ }
  }

  private removeCar() {
    const v = this.car; this.car = null;
    if (v && !v.destroyed && this.game.player.vehicle !== v) { try { this.game.removeVehicle(v); } catch { /* already gone */ } }
  }

  start() {
    if (this.active || this.disposed) return;
    if (!charge(this.game, PAY.petty, 'fish auction entry')) { this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars to enter`); return; }
    this.active = true;
    this.runGroup.visible = true;
    this.spawnCar();
    this.crates.visible = true;
    for (const m of this.peds) m.object.visible = true;
    this.timeLeft = DURATION; this.price = BASE_PRICE; this.stays = 0; this.lots = 0;
    this.game.hud.toast('FISH AUCTION', 'Stay in to climb the price - cash out before it goes sour');
    this.game.bus.emit('mission', { kind: 'start', id: 'harbour-fish-auction', text: 'Stay in the lot, then cash out rising' });
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.4, position: new THREE.Vector3(FRONT_X, 1, CZ) });
  }

  private stayIn() {
    if (!this.active) return;
    this.stays++;
    this.price += 18 + (this.stays - 1) * 6;
    const sour = this.stays >= 5 || (this.stays >= 2 && Math.random() < 0.18);
    if (sour) {
      this.timeLeft = Math.max(0, this.timeLeft - 10);
      this.game.hud.toast('SOUR LOT!', `The catch spoiled - 10 seconds lost, price reset to ${BASE_PRICE}`);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.4, position: new THREE.Vector3(FRONT_X, 1, CZ) });
      this.stays = 0; this.price = BASE_PRICE;
      if (this.timeLeft <= 0) { this.stop(false); return; }
      return;
    }
    this.game.hud.toast('STAYING IN', `Price ${this.price} dollars - stay again or cash out`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.35, position: new THREE.Vector3(FRONT_X, 1, CZ) });
  }

  private cashOut() {
    if (!this.active) return;
    if (this.stays >= 2) {
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'fish auction rising lot' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'harbour-fish-auction' });
      this.game.hud.toast('CASHED OUT RISING!', `+${PAY.gig} dollars at ${this.price} dollars`);
      this.stop(true);
    } else if (this.stays >= 1) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'fish auction walked-away lot' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'harbour-fish-auction' });
      this.game.hud.toast('WALKED AWAY', `+${PAY.job} dollars - the lot kept climbing`);
      this.stop(true);
    } else {
      this.game.hud.toast('NO STAYS YET', 'Stay in once before cashing out');
    }
  }

  stop(win: boolean) {
    if (!this.active) return;
    this.active = false;
    this.runGroup.visible = false;
    this.removeCar();
    this.crates.visible = false;
    for (const m of this.peds) m.object.visible = false;
    this.glow.emissiveIntensity = 1;
    this.setHud('');
    if (!win) {
      this.game.bus.emit('mission', { kind: 'fail', id: 'harbour-fish-auction' });
      this.game.hud.toast('AUCTION OVER', 'Time ran out on the lot');
    }
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    if (dx * dx + dz * dz >= NEAR * NEAR) { this.group.visible = false; return; }
    this.group.visible = true;
    this.game.frameBlips.push(this.blip);
    const target = this.active ? 0.25 + Math.min(0.9, this.stays * 0.18) : 0.25;
    this.beam.rotation.x = target + Math.sin(this.game.time * 2.2) * 0.06;
    this.glow.emissiveIntensity = this.active ? 1.6 + Math.sin(this.game.time * 5) * 0.7 : 1;
    const p = this.game.player?.position;
    if (!p || this.game.dead) return;
    const nearFront = Math.hypot(p.x - FRONT_X, p.z - CZ) < 6;
    if (this.active && !this.game.player?.vehicle) {
      this.timeLeft -= dt;
      if (this.timeLeft <= 0) { this.stop(false); return; }
      for (const m of this.peds) m.update(dt);
      this.setHud(`FISH ${this.stays} stays - ${this.price} dollars - ${Math.ceil(this.timeLeft)}s - stay or cash out`);
      if (nearFront) {
        (this.game as any).interact?.offer({
          id: 'harbour-fish-stay', x: FRONT_X, y: 1, z: CZ, r: 6, priority: 3, hold: 1,
          label: `Stay in - hold 1s, price ${this.price} dollars`,
          act: () => this.stayIn(),
        });
        (this.game as any).interact?.offer({
          id: 'harbour-fish-cashout', x: FRONT_X, y: 1, z: CZ + 2, r: 6, priority: 2,
          label: this.stays >= 2 ? `Cash out rising - +${PAY.gig} dollars` : `Cash out - +${PAY.job} dollars`,
          act: () => this.cashOut(),
        });
      }
      return;
    }
    if (this.active) { this.setHud(`FISH ${this.stays} stays - ${this.price} dollars - ${Math.ceil(this.timeLeft)}s`); return; }
    this.setHud('');
    if (nearFront && !this.game.player?.vehicle) {
      (this.game as any).interact?.offer({
        id: 'harbour-fish-start', x: FRONT_X, y: 1, z: CZ, r: 6, priority: 3,
        label: `Start fish auction - ${PAY.petty} dollars, stay in to climb`,
        act: () => this.start(),
      });
    }
  }

  busy(): boolean { return this.active; }

  debug() {
    return { active: this.active, visible: this.group.visible, price: this.price, stays: this.stays, lots: this.lots, timeLeft: Math.max(0, Math.ceil(this.timeLeft)) };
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
    this.crates?.dispose();
    this.ring?.remove();
    this.hud?.remove();
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) this.game.removeVehicle(this.car);
    this.car = null;
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    this.myGeos.length = 0;
    this.glow.dispose();
    delete (this.game as any).harbourFishAuction;
  }
}

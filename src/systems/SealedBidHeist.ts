/**
 * S4078 - Sealed Bid Heist: the Nerve Bid. Stone auction front on the
 * pavement east of street x=82 at (94, -136), facing the street. One
 * interact offer starts a 120-second auction for PAY.petty. Each raise
 * (+25 dollars on the lot) pushes the auctioneer closer to his nerve:
 * while he is calm a raise is free, but once the nerve passes 70 a raise
 * costs 10 seconds and adds heat, and at 100 he calls the guards. After
 * two raises you can stop and bank PAY.job (plus 20 per extra raise)
 * before the room turns. Any time of day; the BID neon and the front
 * lamp stay on so the place reads on stream.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import { mats } from '../render/Mats';
import { inst } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from '../systems/Bank';
import { charge } from '../core/Wallet';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { VEHICLE_SPECS } from '../entities/Vehicle';

const CX = 94, CZ = -136; // 12 m east of street x=82, flat pavement, ground y 0
const NEAR = 300;
const DURATION = 120;
const CALM = 70;
const NERVE_RAISE = 18;
const NERVE_HOT = 8;
const BID_STEP = 25;

export class SealedBidHeist implements System {
  static anchor = { x: CX, z: CZ, r: 120 };
  private group = new THREE.Group();
  private ring: ReturnType<typeof inst.add>;
  private lampMat = mats.unique({ color: 0x3a2c10, emissive: 0xffc23f, emissiveIntensity: 1.2, roughness: 0.4 });
  private auctioneer: CharacterModel;
  private car: Vehicle | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#d8a838', size: 10 };
  private active = false;
  private disposed = false;
  private raises = 0;
  private nerve = 0;
  private held = 0;
  private endsAt = 0;
  private wins = 0;
  private poundT = 0;

  constructor(private game: Game) {
    (game as any).sealedBidHeist = this;
    this.group.name = 'sealed-bid-heist';
    game.gfx.scene.add(this.group);
    this.build();
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 3, color: 0xd8a838, owner: this.group });
    this.auctioneer = new CharacterModel(MODELS.man);
    this.auctioneer.applyLook(randomLook('gang', false, () => 0.42));
    this.auctioneer.object.position.set(93.3, 0, CZ);
    this.auctioneer.object.rotation.y = Math.PI / 2; // faces the street / the desk
    this.auctioneer.whenReady.then(() => this.auctioneer.play('idle', 0)).catch(() => {});
    this.group.add(this.auctioneer.object);
    this.spawnCar();
    props.add(this.group, 'neon', { x: 92.2, y: 3.2, z: CZ, rotY: -Math.PI / 2, text: 'BID', color: 0x2fd84a });
    props.add(this.group, 'lamp', { x: 93, z: CZ + 4.5 });
    props.add(this.group, 'floodlight', { x: 93, z: CZ - 4.5, rotY: -Math.PI / 2, color: 0xffc23f });
    props.add(this.group, 'stall', { x: 96.5, z: CZ + 4.5, rotY: -Math.PI / 2, text: 'BID DESK', color: 0x2f8f5b });
    props.add(this.group, 'sign', { x: 96.5, z: CZ - 4.5, rotY: -Math.PI / 2, text: 'VAULT', color: 0xd8a838 });
    props.add(this.group, 'cones', { x: 95.5, z: CZ + 3, rotY: Math.PI / 2, color: 0xff8c1a });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    const phone = (game as any).phone;
    if (phone && typeof phone.registerApp === 'function') {
      phone.registerApp({
        key: 'sealedbid', name: 'SEALED BID', glyph: 'S', bg: '#1e5a2e',
        rows: () => [
          { t: 'Nerve Bid', s: this.active ? `${Math.max(0, Math.ceil(this.endsAt - this.game.time))}s left - nerve ${Math.round(this.nerve)}${this.nerve < CALM ? ' calm' : ' HOT'}` : `120 seconds, ${PAY.petty} entry, bank ${PAY.job} after 2 raises`, c: '#ffd98a' },
          { t: this.active ? `Raise +${BID_STEP} dollars` : 'Open the auction', s: this.active ? `Raises ${this.raises} - past the nerve costs 10s and heat` : 'Raise while the auctioneer is calm', act: () => this.active ? this.raise() : this.start() },
          { t: 'Stop and bank', s: this.active && this.raises >= 2 ? `Bank ${this.payout()} dollars before he calls the guards` : 'Need 2 raises first', act: () => this.bank(), dim: !this.active || this.raises < 2 },
          { t: 'Withdraw', s: this.active ? 'End now - entry refunded' : 'No auction running', act: () => this.stop(), dim: !this.active },
        ],
      });
    }
  }

  busy() { return this.active; }

  private spawnCar() {
    try {
      const kind = 'sedan' in VEHICLE_SPECS ? 'sedan' : 'hatchback';
      this.car = this.game.spawnVehicle(kind, new THREE.Vector3(88.8, 0.9, CZ - 6), 0, 0x1f7a44);
      this.car.input.handbrake = true;
    } catch { this.car = null; }
  }

  private build() {
    // One merged stone front (west face), bid desk and vault rail east of it.
    const stone: THREE.BufferGeometry[] = [];
    const gold: THREE.BufferGeometry[] = [];
    const wood: THREE.BufferGeometry[] = [];
    const box = (list: THREE.BufferGeometry[], x: number, y: number, z: number, sx: number, sy: number, sz: number) => {
      const g = new THREE.BoxGeometry(sx, sy, sz).toNonIndexed();
      g.translate(x, y, z); list.push(g);
    };
    box(stone, 92.6, 2.1, CZ, 0.7, 4.2, 10); // front wall, face toward the street
    box(stone, 92.6, 4.35, CZ, 1.1, 0.3, 10.6); // cornice
    box(stone, 92.3, 0.25, CZ, 1.3, 0.5, 10.6); // step
    for (const dz of [-4.2, 0, 4.2]) box(stone, 92.45, 2.1, CZ + dz, 0.35, 4.2, 0.7); // pilasters
    box(stone, 92.6, 1.0, CZ + 2.4, 0.8, 2.0, 1.6); // stone plinth by the desk
    box(wood, 94.4, 1.05, CZ, 2.6, 0.12, 1.6); // bid desk top
    box(wood, 94.4, 0.55, CZ, 2.4, 1.0, 1.4); // bid desk body
    box(wood, 94.4, 0.95, CZ, 2.4, 0.08, 1.4); // desk drawer line
    box(wood, 94.6, 1.3, CZ - 0.5, 0.5, 0.3, 0.4); // gavel block
    box(wood, 95.2, 0.45, CZ + 1.8, 0.5, 0.9, 0.5); // bidder stool
    box(gold, 94.4, 1.12, CZ, 2.6, 0.04, 0.12); // desk trim
    box(gold, 92.15, 2.6, CZ, 0.06, 0.12, 9.2); // front lamp rail
    for (const dz of [-4.6, -3.1, -1.6, 0, 1.6, 3.1, 4.6]) box(gold, 95.6, 0.5, CZ + dz, 0.12, 1.0, 0.12); // vault rail posts
    box(gold, 95.6, 1.05, CZ, 0.12, 0.12, 10); // vault rail bar
    const vault = new THREE.CylinderGeometry(1.1, 1.1, 0.5, 20).toNonIndexed();
    vault.rotateZ(Math.PI / 2); vault.translate(96.8, 1.5, CZ); gold.push(vault); // vault door, axis east-west
    const hub = new THREE.CylinderGeometry(0.3, 0.3, 0.6, 12).toNonIndexed();
    hub.rotateZ(Math.PI / 2); hub.translate(96.55, 1.5, CZ); gold.push(hub);
    const lamp = new THREE.BoxGeometry(0.15, 0.3, 0.3).toNonIndexed();
    lamp.translate(92.1, 2.6, CZ); this.group.add(new THREE.Mesh(lamp, this.lampMat));
    const matsList: [THREE.BufferGeometry[], THREE.Material][] = [
      [stone, mats.std({ color: 0x4a5a50, roughness: 0.85 })],
      [gold, mats.std({ color: 0xd8a838, roughness: 0.35, metalness: 0.85 })],
      [wood, mats.std({ color: 0x2f5a3a, roughness: 0.75 })],
    ];
    for (const [list, mat] of matsList) {
      const geo = mergeGeometries(list, false);
      list.forEach((g) => g.dispose());
      if (!geo) continue;
      const mesh = new THREE.Mesh(geo, mat);
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
  }

  start() {
    if (this.disposed || this.active) return;
    if (!charge(this.game, PAY.petty, 'nerve bid entry')) {
      this.game.bus.emit('toast', { big: 'NOT ENOUGH CASH', small: `${PAY.petty} dollars entry needed` });
      return;
    }
    this.active = true;
    this.raises = 0; this.nerve = 0; this.held = 0;
    this.endsAt = this.game.time + DURATION;
    this.game.bus.emit('mission', { kind: 'start', id: 'sealed-bid-heist', text: 'Nerve Bid: raise while he is calm' });
    this.game.bus.emit('toast', { big: 'AUCTION OPEN', small: `120 seconds - ${PAY.petty} entry - bank ${PAY.job} after 2 calm raises` });
    this.playSound();
  }

  private payout() { return PAY.job + Math.max(0, this.raises - 2) * 20; }

  raise() {
    if (this.disposed || !this.active) return;
    this.raises++;
    this.held += BID_STEP;
    if (this.nerve < CALM) {
      this.nerve += NERVE_RAISE;
      this.game.bus.emit('toast', { big: `RAISE ${this.held}`, small: `Calm - nerve ${Math.round(this.nerve)} of 100` });
    } else {
      this.nerve += NERVE_HOT;
      this.endsAt -= 10;
      try { this.game.wanted.addHeat(25); } catch { /* heat optional */ }
      this.game.bus.emit('toast', { big: 'PAST HIS NERVE', small: '-10 seconds and +25 heat - bank now or he calls the guards' });
    }
    this.playSound();
    if (this.nerve >= 100) this.guards();
  }

  bank() {
    if (!this.active) return;
    if (this.raises < 2) {
      this.game.bus.emit('toast', { big: 'RAISE TWICE FIRST', small: 'Two raises unlock the vault key' });
      return;
    }
    const pay = this.payout();
    this.active = false;
    this.wins++;
    this.setHud('');
    this.game.bus.emit('cash', { amount: pay, reason: 'nerve bid heist' });
    this.game.bus.emit('mission', { kind: 'pass', id: 'sealed-bid-heist' });
    this.game.bus.emit('toast', { big: 'HEIST BANKED', small: `${pay} dollars - you stopped before the guards` });
    try { this.game.wanted.addHeat(20); } catch { /* heat optional */ }
    this.playSound();
  }

  private guards() {
    if (!this.active) return;
    this.active = false;
    this.setHud('');
    try { this.game.wanted.addHeat(50); } catch { /* heat optional */ }
    this.game.bus.emit('mission', { kind: 'fail', id: 'sealed-bid-heist' });
    this.game.bus.emit('toast', { big: 'GUARDS CALLED', small: 'He blew past his nerve - entry gone' });
    this.playSound();
  }

  stop() {
    if (!this.active) return;
    this.active = false;
    this.setHud('');
    this.game.bus.emit('cash', { amount: PAY.petty, reason: 'nerve bid withdraw' });
    this.game.bus.emit('mission', { kind: 'fail', id: 'sealed-bid-heist' });
    this.game.bus.emit('toast', { big: 'WITHDREW', small: `${PAY.petty} dollars entry refunded` });
  }

  private playSound() {
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const camDist2 = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2;
    this.group.visible = camDist2 < NEAR * NEAR;
    if (!this.group.visible) return;
    this.lampMat.emissiveIntensity = this.active ? 1.6 + Math.sin(this.game.time * 6) * 1.1 : 1.2;
    const p = this.game.player.position;
    const onFoot = !this.game.player.vehicle && !this.game.dead;
    const dist2 = (p.x - CX) ** 2 + (p.z - CZ) ** 2;

    if (!this.active) {
      this.setHud(dist2 < 49 ? `NERVE BID - ${PAY.petty} entry, bank ${PAY.job}` : '');
      if (onFoot && dist2 < 36) {
        (this.game as any).interact?.offer({
          id: 'sealed-bid-open', x: CX, y: 1, z: CZ, r: 6, priority: 4,
          label: `Open the Nerve Bid - ${PAY.petty} entry, bank ${PAY.job}`,
          act: () => this.start(),
        });
      }
      if (camDist2 < 14400) this.auctioneer.update(dt);
      return;
    }

    if (this.raises > 0) this.nerve = Math.min(100, this.nerve + dt * 1.0);
    if (this.nerve >= 100) { this.guards(); return; }
    if (this.game.time >= this.endsAt) {
      if (this.raises >= 2) this.bank(); else { this.active = false; this.setHud(''); this.game.bus.emit('cash', { amount: PAY.petty, reason: 'nerve bid timeout refund' }); this.game.bus.emit('mission', { kind: 'fail', id: 'sealed-bid-heist' }); this.game.bus.emit('toast', { big: 'TIME UP', small: 'Too few raises - entry refunded' }); }
      return;
    }
    this.poundT += dt;
    const pound = this.poundT < 0.35 ? Math.sin(this.poundT * 18) * 0.06 : 0;
    this.auctioneer.object.position.y = pound;
    const left = Math.ceil(this.endsAt - this.game.time);
    this.setHud(`NERVE BID ${left}s - nerve ${Math.round(this.nerve)} ${this.nerve < CALM ? 'CALM' : 'HOT'} - raises ${this.raises} - stop for ${this.payout()}`);
    if (onFoot && dist2 < 36) {
      (this.game as any).interact?.offer({
        id: 'sealed-bid-raise', x: CX, y: 1, z: CZ, r: 6, priority: 6,
        label: `Raise +${BID_STEP} - nerve ${Math.round(this.nerve)}${this.nerve < CALM ? ' calm' : ' HOT -10s and heat'}`,
        act: () => this.raise(),
      });
      if (this.raises >= 2) {
        (this.game as any).interact?.offer({
          id: 'sealed-bid-bank', x: CX, y: 1, z: CZ, r: 6, priority: 6,
          label: `Stop and bank ${this.payout()} dollars`,
          act: () => this.bank(),
        });
      }
    }
    if (camDist2 < 14400) this.auctioneer.update(dt);
    this.ring.setColor(this.nerve < CALM ? 0x3cdc5a : 0xff4433);
    this.ring.set(CX, 0.06, CZ, 3);
  }

  debug() {
    return { active: this.active, visible: this.group.visible, raises: this.raises, nerve: Math.round(this.nerve), calm: this.nerve < CALM, held: this.held, wins: this.wins, left: this.active ? Math.max(0, Math.ceil(this.endsAt - this.game.time)) : 0 };
  }

  dispose() {
    this.disposed = true;
    if (this.active) { this.active = false; this.setHud(''); }
    this.hud?.remove();
    this.hud = null;
    this.ring.remove();
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) this.game.removeVehicle(this.car);
    this.car = null;
    if (this.auctioneer.object.parent) this.auctioneer.object.parent.remove(this.auctioneer.object);
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh) m.geometry?.dispose();
    });
    this.lampMat.dispose();
    delete (this.game as any).sealedBidHeist;
  }
}
